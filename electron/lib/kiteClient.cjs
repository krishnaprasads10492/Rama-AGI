'use strict';

/**
 * kiteClient.cjs - Zerodha Kite Connect, READ ONLY (spec Sections 156 and 213)
 *
 * Every call Rāma ever makes to Kite goes through `call()` here, and `call()` refuses anything that is not on a
 * short allowlist: the token exchange, logout, a last-price lookup (used only to learn an instrument token),
 * historical candles, and — since Section 213 — READS of master's own account: profile, funds, holdings,
 * positions, the order book and the trade book. Zerodha issues no read-only key, so a key that could place an
 * order is in the vault; THE ALLOWLIST AND THE MUTATION GUARD ARE WHAT KEEP IT FROM EVER DOING SO (Section 95).
 * Both are checked before a request is built, both are independent of what any caller asks for, and
 * `verifyKite.cjs` fails if any MUTATING path is ever accepted.
 *
 * "READ ONLY" IS NOW THE PRECISE WORD AND "DATA ONLY" WAS THE OLD ONE. The file used to refuse every path
 * mentioning orders or portfolio, which also refused reading master's own account — a stricter rule than
 * Section 95 needed, and strict in the wrong dimension. What Section 95 forbids is CHANGING anything; reading
 * what master already owns is not that. The guard now splits on the METHOD, which is where the distinction
 * actually lives.
 *
 * PURE WHERE IT CAN BE. The HTTP client is injected (`lib/http.cjs` in production), so the login URL, the
 * checksum, the redirect parsing, the token expiry, the chunk plan and the candle conversion are all driven in
 * tests with no network and no account.
 *
 * WHAT IS NOT VERIFIED AGAINST THE VENDOR: the maximum days per historical request and the request rate limit
 * are not on the pages read (2026-10-18). They are handled defensively: conservative spans, halved on a
 * "max limit" reply, and at most two requests a second.
 */

const crypto = require('crypto');

const API_BASE = 'https://api.kite.trade';
const LOGIN_BASE = 'https://kite.zerodha.com/connect/login';
const IST_MS = 5.5 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const MAX_REQUESTS = 300;
const MIN_GAP_MS = 500;            // historical candles: the vendor allows 3 a second; this is 2
const QUOTE_GAP_MS = 1100;         // the quote endpoints: the vendor allows 1 a second, so a little under it

// ─── The allowlist ───────────────────────────────────────────────────────────────────────────────
const KITE_INTERVALS = ['minute', '3minute', '5minute', '10minute', '15minute', '30minute', '60minute', 'day'];
// A Kite order id is a digit string in practice; kept alphanumeric and bounded so a path segment
// cannot smuggle a traversal or an unbounded blob into the URL.
const ORDER_ID = '[A-Za-z0-9]{6,32}';
const ALLOWED = [
  { method: 'POST', re: /^\/session\/token$/ },
  { method: 'DELETE', re: /^\/session\/token$/ },
  { method: 'GET', re: /^\/quote\/ltp$/ },
  { method: 'GET', re: new RegExp(`^/instruments/historical/\\d{1,12}/(${KITE_INTERVALS.join('|')})$`) },
  // ─── Own-account READS, added in Section 213 on master's D1/D2 ───────────────────────────────
  // Every one is a GET, and the mutation guard refuses any other method on these same paths.
  { method: 'GET', re: /^\/user\/profile$/ },
  { method: 'GET', re: /^\/user\/margins$/ },
  { method: 'GET', re: /^\/user\/margins\/(equity|commodity)$/ },
  { method: 'GET', re: /^\/portfolio\/holdings$/ },
  { method: 'GET', re: /^\/portfolio\/positions$/ },
  { method: 'GET', re: /^\/orders$/ },
  { method: 'GET', re: new RegExp(`^/orders/${ORDER_ID}$`) },
  { method: 'GET', re: new RegExp(`^/orders/${ORDER_ID}/trades$`) },
  { method: 'GET', re: /^\/trades$/ },
];
/**
 * ─── Layer 2: the mutation guard (Section 213) ───────────────────────────────────────────────────
 *
 * WHAT CHANGED AND WHY IT IS STILL TWO LAYERS. Until Section 213 a single `ORDER_LIKE` pattern
 * refused anything whose path mentioned orders, trades, portfolio, positions, holdings or margins —
 * which also refused READING master's own account, because the pattern could not tell
 * `GET /orders` (what did I trade today) from `POST /orders/regular` (trade now).
 *
 * THE DISTINCTION IS THE METHOD, and it is the whole of this change. The guard now refuses:
 *
 *   1. paths that exist ONLY to mutate — regardless of method, because a GET on them is not
 *      something Rāma needs and the shortest path to never placing an order is never addressing the
 *      endpoints that place one; and
 *   2. ANY non-GET on an account path — which is what catches `POST /orders/:variety`,
 *      `PUT /orders/:variety/:id`, `DELETE /orders/:variety/:id` and, less obviously,
 *      `PUT /portfolio/positions`, which CONVERTS a position's product type and is a mutation
 *      wearing a read's path.
 *
 * The claim `verifyKite` asserts is therefore narrowed and re-asserted rather than removed: it was
 * "no order path, ever" and is now "NO MUTATING PATH, EVER", still with each layer sufficient on its
 * own. Nothing here can place, modify or cancel anything; what it newly permits is reading.
 */
const MUTATION_ONLY = /(^|\/)(place|cancel|modify|exit|squareoff|square-off|gtt|basket|mf)(\/|$)/i;
const ACCOUNT_LIKE = /(^|\/)(orders?|trades?|portfolio|positions|holdings|margins)(\/|$)/i;

/**
 * KEPT, AND NO LONGER THE GUARD. `ORDER_LIKE` is exported and a suite pins it; it is retained as the
 * union of both patterns so an existing caller or test referring to it still gets a true answer
 * about "is this path order-shaped". The ENFORCEMENT is `assertAllowed` below. Keeping it costs
 * nothing and removing it would break callers for no gain (I11).
 */
const ORDER_LIKE = new RegExp(`${MUTATION_ONLY.source}|${ACCOUNT_LIKE.source}`, 'i');

/** @returns {{ok:boolean, error?:string}} */
function assertAllowed(method, pathname) {
  const m = String(method || '').toUpperCase();
  const p = String(pathname || '');
  if (MUTATION_ONLY.test(p)) {
    return { ok: false, error: `Rāma never calls order-placing endpoints: ${p} is refused.` };
  }
  if (ACCOUNT_LIKE.test(p) && m !== 'GET') {
    return { ok: false, error: `Rāma reads the account but never changes it: ${m} ${p} is refused.` };
  }
  if (!ALLOWED.some((a) => a.method === m && a.re.test(p))) return { ok: false, error: `${m} ${p} is not on the Kite allowlist.` };
  return { ok: true };
}

// ─── Login ───────────────────────────────────────────────────────────────────────────────────────
/** The page master logs in on. `state` rides through `redirect_params` and comes back unchanged. */
function loginUrl(apiKey, state) {
  const u = new URL(LOGIN_BASE);
  u.searchParams.set('v', '3');
  u.searchParams.set('api_key', String(apiKey || ''));
  if (state) u.searchParams.set('redirect_params', `state=${state}`);
  return u.toString();
}

/** SHA-256 of api_key + request_token + api_secret, as the token API requires. */
function checksum(apiKey, requestToken, secret) {
  return crypto.createHash('sha256').update(`${apiKey}${requestToken}${secret}`).digest('hex');
}

/**
 * What master pastes after logging in: the address Kite redirected the browser to (or just its query string).
 * @returns {{ok:boolean, requestToken?:string, state?:string|null, error?:string}}
 */
function parseRedirect(input) {
  const raw = String(input || '').trim();
  if (!raw) return { ok: false, error: 'Paste the address the browser went to after you logged in.' };
  if (raw.length > 2000) return { ok: false, error: 'That is too long to be a redirect address.' };
  let q;
  try {
    q = raw.includes('://') ? new URL(raw).searchParams : new URLSearchParams(raw.replace(/^[^?]*\?/, ''));
  } catch { return { ok: false, error: 'That is not a web address.' }; }
  const status = q.get('status');
  const token = q.get('request_token');
  if (status && status !== 'success') return { ok: false, error: `Kite reported "${status}" instead of success. Log in again.` };
  if (!token) return { ok: false, error: 'The address has no request_token. Copy it from the address bar right after logging in.' };
  if (!/^[A-Za-z0-9]{8,64}$/.test(token)) return { ok: false, error: 'The request_token in that address looks malformed.' };
  return { ok: true, requestToken: token, state: q.get('state') };
}

/** A Kite access token dies at 06:00 IST the next morning. The next 06:00 IST strictly after `issuedMs`. */
function tokenExpiry(issuedMs) {
  const ist = new Date(issuedMs + IST_MS);
  const dayStartIst = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  let expiryIst = dayStartIst + 6 * 3600 * 1000;
  if (expiryIst <= ist.getTime()) expiryIst += DAY_MS;
  return expiryIst - IST_MS;
}

/** @returns {'none'|'live'|'expired'} */
function sessionState(session, now = Date.now()) {
  if (!session || !session.accessToken) return 'none';
  const issued = Number(session.issuedAt);
  if (!Number.isFinite(issued)) return 'expired';
  return now < tokenExpiry(issued) ? 'live' : 'expired';
}

const authHeader = (apiKey, accessToken) => `token ${apiKey}:${accessToken}`;

// ─── Instruments, intervals and candles ──────────────────────────────────────────────────────────
const INTERVAL_MAP = { '1m': 'minute', '3m': '3minute', '5m': '5minute', '10m': '10minute', '15m': '15minute', '30m': '30minute', '60m': '60minute', '1h': '60minute', '1d': 'day' };
const toKiteInterval = (ramaInterval) => INTERVAL_MAP[String(ramaInterval || '').toLowerCase()] || null;

// Conservative spans (days). Not the vendor's limits; see the header.
const CHUNK_DAYS = { minute: 30, '3minute': 60, '5minute': 60, '10minute': 60, '15minute': 90, '30minute': 90, '60minute': 180, day: 1000 };

/** Rāma's index names are not Kite's trading symbols. */
const INDEX_SYMBOLS = {
  NIFTY50: ['NSE', 'NIFTY 50'], NIFTY: ['NSE', 'NIFTY 50'], BANKNIFTY: ['NSE', 'NIFTY BANK'], NIFTYBANK: ['NSE', 'NIFTY BANK'],
  FINNIFTY: ['NSE', 'NIFTY FIN SERVICE'], NIFTYNEXT50: ['NSE', 'NIFTY NEXT 50'], NIFTYIT: ['NSE', 'NIFTY IT'],
  MIDCPNIFTY: ['NSE', 'NIFTY MID SELECT'], SENSEX: ['BSE', 'SENSEX'],
};

/** `EXCHANGE:TRADINGSYMBOL`, the key the quote API takes. */
function instrumentKey(symbol, exchange) {
  const s = String(symbol || '').toUpperCase().trim();
  if (!s || !/^[A-Z0-9&_.\- ]{1,40}$/.test(s)) return { ok: false, error: `"${String(symbol || '').slice(0, 20)}" is not a symbol Kite can look up.` };
  if (INDEX_SYMBOLS[s]) return { ok: true, key: `${INDEX_SYMBOLS[s][0]}:${INDEX_SYMBOLS[s][1]}` };
  const ex = String(exchange || 'NSE').toUpperCase();
  if (!['NSE', 'BSE'].includes(ex)) return { ok: false, error: `Kite fetch supports NSE and BSE cash instruments, not ${ex}.` };
  return { ok: true, key: `${ex}:${s}` };
}

const pad = (n) => String(n).padStart(2, '0');
const ymdOf = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const parseYmd = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; };

/**
 * Split [fromDate, toDate] (inclusive, yyyy-mm-dd) into spans of at most `chunkDays` days.
 * @returns {{ok:boolean, chunks?:Array<{from:string,to:string}>, error?:string}}
 */
function planChunks(fromDate, toDate, chunkDays) {
  const a = parseYmd(fromDate);
  const b = parseYmd(toDate);
  if (a === null || b === null) return { ok: false, error: 'Both dates must be yyyy-mm-dd.' };
  if (b < a) return { ok: false, error: 'The end date is before the start date.' };
  const span = Math.max(1, Math.floor(chunkDays || 1));
  const chunks = [];
  for (let start = a; start <= b; start += span * DAY_MS) {
    const end = Math.min(b, start + (span - 1) * DAY_MS);
    chunks.push({ from: `${ymdOf(start)} 00:00:00`, to: `${ymdOf(end)} 23:59:59` });
    if (chunks.length > 5000) return { ok: false, error: 'That range needs too many requests.' };
  }
  return { ok: true, chunks };
}

/** "2017-12-15T09:15:00+0530" -> epoch ms, or NaN. */
function parseStamp(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(String(s || ''));
  if (!m) return NaN;
  let off = 0;
  if (m[7] && m[7] !== 'Z') { const sign = m[7][0] === '-' ? -1 : 1; const digits = m[7].slice(1).replace(':', ''); off = sign * (+digits.slice(0, 2) * 60 + +digits.slice(2, 4)) * 60000; }
  else if (!m[7]) off = 5.5 * 3600 * 1000;       // Kite's own stamps carry +0530; a bare one is read as IST
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - off;
}

/**
 * One Kite candle as a Rāma bar. Intraday: UTC, no zone (Section 73). Daily: the IST calendar date.
 * @returns {object|null} null for a candle that is malformed or physically impossible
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

// ─── Requests ────────────────────────────────────────────────────────────────────────────────────
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Keeps at least `gapMs` between starts. */
function rateLimiter(gapMs = MIN_GAP_MS, sleep = defaultSleep, now = Date.now) {
  let last = 0;
  return async () => {
    const wait = last + gapMs - now();
    if (wait > 0) await sleep(wait);
    last = now();
  };
}

/** Map a Kite error reply to a kind the caller can act on. */
function classify(status, body) {
  const type = body && body.error_type;
  const msg = (body && body.message) || '';
  if (status === 429) return 'rate';
  if (type === 'TokenException' || (status === 403 && /token|session|login/i.test(msg))) return 'token';
  if (status === 502 || status === 503 || status === 504) return 'unavailable';
  if (type === 'PermissionException') return 'permission';
  if (type === 'InputException' && /interval|limit|days/i.test(msg)) return 'range';
  if (type === 'InputException') return 'input';
  if (status === 0) return 'network';
  return 'vendor';
}

/**
 * One allowlisted call.
 * @param {{request:Function}} http  lib/http.cjs
 * @returns {Promise<{ok:true, data:any} | {ok:false, kind:string, status:number, message:string}>}
 */
async function call(http, { method, path, query, headers, body }) {
  const allowed = assertAllowed(method, path);
  if (!allowed.ok) return { ok: false, kind: 'refused', status: 0, message: allowed.error };
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  let res;
  try {
    res = await http.request(`${API_BASE}${path}${qs}`, {
      method, body: body || null, retries: 1, timeout: 30000,
      // identity: the vendor says responses MAY be gzipped, and the shared client reads bodies as UTF-8 text.
      headers: { 'X-Kite-Version': '3', Accept: 'application/json', 'Accept-Encoding': 'identity', ...(headers || {}) },
    });
  } catch (err) { return { ok: false, kind: 'network', status: 0, message: err.message }; }
  let parsed = null;
  try { parsed = res && res.body ? JSON.parse(res.body) : null; } catch { parsed = null; }
  if (res && res.ok && parsed && parsed.status === 'success') return { ok: true, data: parsed.data };
  const status = (res && res.status) || 0;
  const message = (parsed && parsed.message) || (res && res.error) || `HTTP ${status}`;
  return { ok: false, kind: classify(status, parsed), status, message: String(message).slice(0, 300) };
}

/** Exchange a request_token for a session. The secret is used here and nowhere else. */
async function exchangeToken(http, { apiKey, secret, requestToken, now = Date.now }) {
  const form = new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum: checksum(apiKey, requestToken, secret) }).toString();
  const r = await call(http, { method: 'POST', path: '/session/token', body: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  if (!r.ok) return r;
  const d = r.data || {};
  if (!d.access_token) return { ok: false, kind: 'vendor', status: 200, message: 'Kite answered without an access token.' };
  return { ok: true, session: { accessToken: String(d.access_token), userId: String(d.user_id || ''), userName: String(d.user_shortname || d.user_name || ''), issuedAt: now() } };
}

async function logout(http, { apiKey, accessToken }) {
  return call(http, { method: 'DELETE', path: '/session/token', query: { api_key: apiKey, access_token: accessToken } });
}

// Process-wide, because two fetches a second apart would otherwise each look innocent and together break the 1/s limit.
let lastQuoteAt = 0;
function resetQuoteGate() { lastQuoteAt = 0; }

/** Learn an instrument's token from its key, through the last-price API (no instruments dump needed). */
async function resolveToken(http, { apiKey, accessToken }, symbol, exchange, { sleep = defaultSleep, now = Date.now } = {}) {
  const k = instrumentKey(symbol, exchange);
  if (!k.ok) return { ok: false, kind: 'input', status: 0, message: k.error };
  const wait = lastQuoteAt + QUOTE_GAP_MS - now();
  if (lastQuoteAt && wait > 0) await sleep(wait);
  lastQuoteAt = now();
  const r = await call(http, { method: 'GET', path: '/quote/ltp', query: { i: k.key }, headers: { Authorization: authHeader(apiKey, accessToken) } });
  if (!r.ok) return r;
  const hit = r.data && r.data[k.key];
  if (!hit || !hit.instrument_token) return { ok: false, kind: 'input', status: 200, message: `Kite has no instrument ${k.key}.` };
  return { ok: true, instrumentToken: Number(hit.instrument_token), key: k.key };
}

// ─── Own-account reads (Section 213) ─────────────────────────────────────────────────────────────
//
// The six things that make up "my account" in the Zerodha app. Each is a GET the mutation guard
// would refuse under any other method, and each is named here rather than taking a caller-supplied
// path, so a bug in a caller cannot widen what is reachable.
const ACCOUNT_READS = Object.freeze({
  profile:   '/user/profile',
  funds:     '/user/margins',
  holdings:  '/portfolio/holdings',
  positions: '/portfolio/positions',
  orders:    '/orders',
  trades:    '/trades',
});

// A shared gate for account reads. The vendor's published limit for these endpoints was NOT on the
// pages read (2026-11-30), so this is defensive in the same way MIN_GAP_MS is: slow enough that a
// panel refreshing every field at once cannot look like abuse.
const ACCOUNT_GAP_MS = 400;
let lastAccountAt = 0;
function resetAccountGate() { lastAccountAt = 0; }

/**
 * Read one part of master's own account.
 *
 * @param {object} http    lib/http.cjs
 * @param {{apiKey:string, accessToken:string}} creds
 * @param {string} what    a key of ACCOUNT_READS — NOT a path
 * @returns {Promise<{ok:true, data:any} | {ok:false, kind:string, message:string}>}
 */
async function fetchAccount(http, { apiKey, accessToken }, what, { sleep = defaultSleep, now = Date.now } = {}) {
  const path = ACCOUNT_READS[String(what)];
  // A CALLER CANNOT NAME A PATH. An unknown key is refused here rather than passed through, so the
  // set of reachable account endpoints is this object and nothing else.
  if (!path) {
    return { ok: false, kind: 'input', status: 0, message: `Unknown account read "${what}".` };
  }
  const wait = lastAccountAt + ACCOUNT_GAP_MS - now();
  if (lastAccountAt && wait > 0) await sleep(wait);
  lastAccountAt = now();
  return call(http, { method: 'GET', path, headers: { Authorization: authHeader(apiKey, accessToken) } });
}

/**
 * Historical candles for a date range, chunked, throttled, and adaptive.
 * @returns {Promise<{ok:true, bars:object[], requests:number, skipped:number, chunkDays:number} | {ok:false, kind:string, message:string, bars?:object[]}>}
 */
async function fetchCandles(http, creds, { instrumentToken, interval, fromDate, toDate, sleep = defaultSleep, now = Date.now, onProgress }) {
  const kiteInterval = toKiteInterval(interval);
  if (!kiteInterval) return { ok: false, kind: 'input', message: `Kite has no ${interval} candles. Use 1m, 3m, 5m, 10m, 15m, 30m, 60m or 1d.` };
  let chunkDays = CHUNK_DAYS[kiteInterval];
  const plan = planChunks(fromDate, toDate, chunkDays);
  if (!plan.ok) return { ok: false, kind: 'input', message: plan.error };
  const wait = rateLimiter(MIN_GAP_MS, sleep, now);
  const intraday = kiteInterval !== 'day';
  const byDate = new Map();
  let requests = 0;
  let skipped = 0;
  let queue = plan.chunks.slice();

  while (queue.length) {
    if (requests >= MAX_REQUESTS) return { ok: false, kind: 'limit', message: `Stopped after ${MAX_REQUESTS} requests. Ask for a shorter range.`, bars: [...byDate.values()] };
    const ch = queue.shift();
    await wait();
    requests += 1;
    const r = await call(http, {
      method: 'GET', path: `/instruments/historical/${instrumentToken}/${kiteInterval}`,
      query: { from: ch.from, to: ch.to }, headers: { Authorization: authHeader(creds.apiKey, creds.accessToken) },
    });
    if (!r.ok) {
      if (r.kind === 'range' && chunkDays > 1) {
        chunkDays = Math.max(1, Math.floor(chunkDays / 2));
        const re = planChunks(ch.from.slice(0, 10), ch.to.slice(0, 10), chunkDays);
        queue = (re.ok ? re.chunks : []).concat(queue);
        continue;
      }
      if (r.kind === 'rate') { await sleep(2000); queue.unshift(ch); continue; }
      return { ok: false, kind: r.kind, message: r.message, bars: [...byDate.values()] };
    }
    for (const c of (r.data && r.data.candles) || []) {
      const bar = toBar(c, intraday);
      if (!bar) { skipped += 1; continue; }
      byDate.set(bar.date, bar);
    }
    if (onProgress) onProgress({ requests, bars: byDate.size, chunksLeft: queue.length });
  }
  const bars = [...byDate.values()].sort((x, y) => (x.date < y.date ? -1 : 1));
  return { ok: true, bars, requests, skipped, chunkDays };
}

module.exports = {
  API_BASE, LOGIN_BASE, MAX_REQUESTS, MIN_GAP_MS, QUOTE_GAP_MS, resetQuoteGate, KITE_INTERVALS, CHUNK_DAYS, INDEX_SYMBOLS,
  ALLOWED, ORDER_LIKE, MUTATION_ONLY, ACCOUNT_LIKE, assertAllowed, loginUrl, checksum, parseRedirect, tokenExpiry, sessionState, authHeader,
  toKiteInterval, instrumentKey, planChunks, parseStamp, toBar, rateLimiter, classify,
  call, exchangeToken, logout, resolveToken, fetchCandles,
  ACCOUNT_READS, ACCOUNT_GAP_MS, resetAccountGate, fetchAccount,
};
