/**
 * upstoxClient.cjs — Upstox API v2, READ ONLY market data (spec Section 222).
 *
 * The Upstox Analytics Token (see `brokerConnectors` → upstox) is vendor-stated as unable to place,
 * modify or cancel orders — the strongest read-only credential of the three connectors (Section
 * 213.5). This client does NOT rely on that promise: read-only is enforced STRUCTURALLY. Every call
 * goes through `call()`, which refuses anything that is not a GET on a short market-data allowlist,
 * so even if a full-access token were supplied by mistake, no order could be placed through here, and
 * `verifyUpstox` fails if any mutating path is ever accepted — the same guarantee `kiteClient` carries.
 *
 * NOT WIRED TO THE ENGINE YET. This is the client core; the IPC/session wiring and the broker picker
 * come in the same tranche as actually USING it, so a credential is never stored for a capability
 * that does not exist (the discipline Section 213.4 set).
 *
 * WHAT IS NOT VERIFIED AGAINST A LIVE API (this environment has no Upstox account). The candle shape
 * used — `data.candles` as `[timestamp, open, high, low, close, volume, open_interest]`, newest-first,
 * the timestamp an ISO-8601 string carrying +05:30 — is the documented v2 shape (upstox.com developer
 * docs and the upstox/upstox-java client, read 2026-12-01) and is identical to Kite's array order, so
 * the same parse logic applies. The vendor doc page did not fully render in this environment, so the
 * array order and the per-request day limits must be confirmed against a live response before the data
 * is trusted in production; day spans are handled defensively meanwhile. The HTTP client is injected,
 * so everything below is driven in tests with no network and no account.
 */

'use strict';

const API_BASE = 'https://api.upstox.com/v2';
const IST_MS = 5.5 * 3600 * 1000;

// ─── Intervals ─────────────────────────────────────────────────────────────────────────────────
// Upstox v2 historical candles come only in these. Rāma's 3m/5m/10m/15m/60m have NO Upstox
// equivalent, so they are refused with an honest message rather than silently approximated into
// something the vendor never returned.
const UPSTOX_INTERVALS = Object.freeze(['1minute', '30minute', 'day', 'week', 'month']);
const INTERVAL_MAP = Object.freeze({ '1m': '1minute', '30m': '30minute', '1d': 'day' });
const toUpstoxInterval = (ramaInterval) => INTERVAL_MAP[String(ramaInterval || '').toLowerCase()] || null;

// An Upstox instrument key is EXCHANGE_SEGMENT|ISIN, e.g. "NSE_EQ|INE848E01016". Declared as a
// bounded pattern so a key cannot smuggle a traversal or an unbounded blob into a URL path.
const INSTRUMENT_KEY = /^[A-Z]{2,6}_[A-Z]{1,4}\|[A-Z0-9]{6,20}$/;

// ─── The allowlist: GET market-data paths only ───────────────────────────────────────────────────
// The instrument key is URL-encoded in the path (the "|" becomes "%7C"), so the encoded segment is
// matched as a bounded set of URL-safe characters; the RAW key is validated separately by
// INSTRUMENT_KEY before any path is built, so both the structure and the content are checked.
const KEY_SEG = '[A-Z0-9_%|]{6,40}';
const IVAL = UPSTOX_INTERVALS.join('|');
const YMD = '\\d{4}-\\d{2}-\\d{2}';
const ALLOWED = Object.freeze([
  { method: 'GET', re: new RegExp(`^/historical-candle/${KEY_SEG}/(${IVAL})/${YMD}/${YMD}$`) },
  { method: 'GET', re: new RegExp(`^/historical-candle/intraday/${KEY_SEG}/(${IVAL})$`) },
  { method: 'GET', re: /^\/market-quote\/ohlc$/ },
  { method: 'GET', re: /^\/market-quote\/quotes$/ },
  { method: 'GET', re: /^\/market-quote\/ltp$/ },
]);

// Defence in depth, independent of the allowlist: anything that looks like it changes an account is
// refused outright, so a future edit that loosened the allowlist still could not place an order.
const ORDER_LIKE = /(^|\/)(order|trade|place|modify|cancel|gtt|basket|exit|squareoff|square-off|position|holding|funds|profile)s?(\/|$)/i;

/** Is this method+path a read Rāma is allowed to make? Both conditions are checked, each alone enough. */
function isAllowed(method, path) {
  const m = String(method || '').toUpperCase();
  const p = String(path || '');
  if (m !== 'GET') return false;                 // read-only: nothing but GET ever leaves
  if (ORDER_LIKE.test(p)) return false;          // and never an account-changing shape
  return ALLOWED.some((a) => a.method === m && a.re.test(p));
}

// ─── Candle → bar (identical array order to Kite, so identical parsing) ──────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const ymdOf = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };

/** "2023-11-13T00:00:00+05:30" -> epoch ms, or NaN. A bare stamp is read as IST, as Upstox sends +0530. */
function parseStamp(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(String(s || ''));
  if (!m) return NaN;
  let off = 0;
  if (m[7] && m[7] !== 'Z') {
    const sign = m[7][0] === '-' ? -1 : 1;
    const digits = m[7].slice(1).replace(':', '');
    off = sign * (+digits.slice(0, 2) * 60 + +digits.slice(2, 4)) * 60000;
  } else if (!m[7]) {
    off = IST_MS;
  }
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - off;
}

/**
 * One Upstox candle as a Rāma bar. Intraday: UTC, no zone (Section 73). Daily: the IST calendar date.
 * Returns null for a candle that is malformed or physically impossible, so bad data is dropped rather
 * than stored.
 */
function toBar(candle, intraday) {
  if (!Array.isArray(candle) || candle.length < 5) return null;
  const ms = parseStamp(candle[0]);
  const [o, h, l, c] = [candle[1], candle[2], candle[3], candle[4]].map(Number);
  const v = Number(candle[5] ?? 0);
  if (!Number.isFinite(ms) || ![o, h, l, c].every(Number.isFinite)) return null;
  if (o <= 0 || h <= 0 || l <= 0 || c <= 0 || h < l || h < Math.max(o, c) * (1 - 1e-6) || l > Math.min(o, c) * (1 + 1e-6)) return null;
  const date = intraday ? new Date(ms).toISOString().slice(0, 19).replace('T', ' ') : ymdOf(ms + IST_MS);
  return { date, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) && v > 0 ? v : 0 };
}

/**
 * The candles out of an Upstox response body, as Rāma bars in ascending time order. Upstox returns
 * them newest-first; the engine wants oldest-first, so they are sorted. Malformed candles are dropped
 * and counted, never stored.
 */
function parseCandles(body, intraday) {
  const raw = body && body.data && Array.isArray(body.data.candles) ? body.data.candles : null;
  if (!raw) return { ok: false, bars: [], dropped: 0, error: 'no candles in the response' };
  const bars = [];
  let dropped = 0;
  for (const candle of raw) {
    const bar = toBar(candle, intraday);
    if (bar) bars.push(bar); else dropped += 1;
  }
  bars.sort((a, b) => (a.date < b.date ? -1 : (a.date > b.date ? 1 : 0)));
  return { ok: true, bars, dropped, error: null };
}

// ─── Error classification ────────────────────────────────────────────────────────────────────────
/** Map an HTTP status + Upstox error body to a kind Rāma acts on. */
function classify(status, body) {
  const errs = body && Array.isArray(body.errors) ? body.errors : [];
  const code = (errs[0] && (errs[0].errorCode || errs[0].error_code)) || '';
  const msg = (errs[0] && errs[0].message) || (body && body.message) || '';
  if (status === 429) return 'rate';
  if (status === 401 || status === 403 || /token|unauthori[sz]ed|expired/i.test(`${code} ${msg}`)) return 'token';
  if (status === 502 || status === 503 || status === 504) return 'unavailable';
  if (status === 400 && /interval|date|from|to|range/i.test(`${code} ${msg}`)) return 'range';
  if (status === 400 || status === 422) return 'input';
  if (status >= 500) return 'vendor';
  return 'vendor';
}

// ─── The one way out: call() ─────────────────────────────────────────────────────────────────────
/** The Authorization header Upstox wants: a Bearer access token. The token never goes in a URL. */
function authHeaders(creds) {
  const token = creds && typeof creds.accessToken === 'string' ? creds.accessToken : '';
  return { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };
}

/**
 * Every Upstox request Rāma makes passes through here. Refuses anything not on the read-only
 * allowlist BEFORE a request is built, so the refusal is independent of what any caller asks for.
 * @param {(req:object)=>Promise<{status:number,body:object}>} http  injected
 */
async function call(http, creds, { method = 'GET', path = '', query = null } = {}) {
  if (!isAllowed(method, path)) {
    return { ok: false, kind: 'refused', message: `Upstox: ${method} ${path} is not a read this client allows.` };
  }
  if (typeof http !== 'function') return { ok: false, kind: 'input', message: 'no http client' };
  let res;
  try {
    res = await http({ method: 'GET', url: `${API_BASE}${path}`, query: query || undefined, headers: authHeaders(creds) });
  } catch (err) {
    return { ok: false, kind: 'network', message: err && err.message ? err.message : 'network error' };
  }
  const status = res && Number.isFinite(res.status) ? res.status : 0;
  const body = (res && res.body) || {};
  if (status === 0) return { ok: false, kind: 'network', message: 'no response' };
  if (status >= 200 && status < 300 && body && (body.status === 'success' || body.data)) {
    return { ok: true, status, body };
  }
  return { ok: false, kind: classify(status, body), status, message: (body && body.message) || `HTTP ${status}` };
}

// ─── Historical candles, the read StockMind needs ─────────────────────────────────────────────────
/**
 * @param {{accessToken:string}} creds
 * @param {{instrumentKey:string, interval:string, fromDate:string, toDate:string}} opts  yyyy-mm-dd dates
 */
async function fetchCandles(http, creds, { instrumentKey, interval, fromDate, toDate } = {}) {
  const key = String(instrumentKey || '').toUpperCase().trim();
  if (!INSTRUMENT_KEY.test(key)) {
    return { ok: false, kind: 'input', message: `"${String(instrumentKey || '').slice(0, 24)}" is not an Upstox instrument key (EXCHANGE_SEGMENT|ISIN).` };
  }
  const upInterval = toUpstoxInterval(interval);
  if (!upInterval) {
    return { ok: false, kind: 'input', message: `Upstox provides 1m, 30m or 1d candles, not ${interval}.` };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fromDate)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(toDate))) {
    return { ok: false, kind: 'input', message: 'from and to dates must be yyyy-mm-dd.' };
  }
  const encKey = encodeURIComponent(key);
  const path = `/historical-candle/${encKey}/${upInterval}/${toDate}/${fromDate}`;
  const res = await call(http, creds, { method: 'GET', path });
  if (!res.ok) return res;
  const parsed = parseCandles(res.body, upInterval !== 'day');
  return parsed.ok
    ? { ok: true, bars: parsed.bars, dropped: parsed.dropped }
    : { ok: false, kind: 'vendor', message: parsed.error };
}

module.exports = {
  API_BASE, UPSTOX_INTERVALS, INTERVAL_MAP, INSTRUMENT_KEY, ALLOWED, ORDER_LIKE,
  toUpstoxInterval, isAllowed, parseStamp, toBar, ymdOf, parseCandles, classify, authHeaders, call, fetchCandles,
};
