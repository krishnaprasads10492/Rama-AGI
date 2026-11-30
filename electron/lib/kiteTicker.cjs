'use strict';

/**
 * kiteTicker.cjs — the Kite WebSocket connection, receive-only (spec Section 214)
 *
 * WHAT THIS IS. One socket to `wss://ws.kite.trade`, kept alive, that turns the vendor's binary
 * frames into ticks for a watchlist of at most MAX_TOKENS instruments. The parsing is
 * kiteTickerParse.cjs; this file only keeps a connection healthy and decides what leaves it.
 *
 * THE THREE CONSTRAINTS OF SECTION 206.3, AND WHERE EACH IS ENFORCED
 *
 *   1. A SECOND OUTWARD CHANNEL HAS ITS OWN DECLARED CONTROL. Exactly three message shapes ever
 *      leave: `subscribe`, `unsubscribe` and `mode`, each built by `message()` below from a
 *      validated list of integer tokens. The socket never leaves this closure, so no caller can
 *      send anything else through it.
 *   2. INBOUND FRAMES ARE DATA, NEVER INSTRUCTIONS. Binary becomes numbers; text is reduced by
 *      parseText to `error` or `message` strings or ignored. No code path here sends in response
 *      to something received.
 *   3. THE TOKEN IS IN THE URL. A WebSocket handshake cannot carry custom headers, so `api_key`
 *      and `access_token` ride in the query string. Every string that leaves this module passes
 *      through `redact()`, which removes both.
 *
 * EVERYTHING EXTERNAL IS INJECTED — the WebSocket constructor, the clock, the timers, and the
 * question "is the session still live" — so the reconnect and silence logic are driven in a suite
 * with a fake socket, no account and no waiting.
 */

const parse = require('./kiteTickerParse.cjs');

/** The one host. It appears in this file and no other (Section 214.2; asserted by the suite). */
const TICKER_URL = 'wss://ws.kite.trade';

/** A watchlist, not a scanner. The vendor allows 3,000 per connection (Section 214.5). */
const MAX_TOKENS = 50;
const MODES = Object.freeze(['ltp', 'quote', 'full']);

const BACKOFF_START_MS = 2000;
const BACKOFF_MAX_MS = 60000;
const MAX_FAILURES = 10;
/** The vendor heartbeats every couple of seconds when idle, so this much silence means dead. */
const SILENCE_MS = 30000;
const WATCHDOG_MS = 10000;
/** At most four pushes a second to the renderer (Section 214.5). */
const FLUSH_MS = 250;

/**
 * Validate a watchlist. Tokens are unsigned 32-bit integers; anything else is refused rather than
 * coerced, because a coerced token subscribes to an instrument nobody chose.
 * @returns {{ok:true, tokens:number[]} | {ok:false, error:string}}
 */
function validateTokens(list) {
  if (!Array.isArray(list)) return { ok: false, error: 'The watchlist must be a list.' };
  const seen = new Set();
  for (const t of list) {
    if (!Number.isInteger(t) || t <= 0 || t > 0xffffffff) {
      return { ok: false, error: `"${String(t).slice(0, 20)}" is not an instrument token.` };
    }
    seen.add(t);
  }
  if (seen.size > MAX_TOKENS) {
    return { ok: false, error: `At most ${MAX_TOKENS} instruments can be watched at once.` };
  }
  return { ok: true, tokens: [...seen] };
}

/**
 * The ONLY messages this module ever sends (constraint 1).
 * @param {'subscribe'|'unsubscribe'|'mode'} action
 */
function message(action, tokens, mode) {
  if (action === 'mode') return JSON.stringify({ a: 'mode', v: [mode, tokens] });
  if (action === 'subscribe' || action === 'unsubscribe') return JSON.stringify({ a: action, v: tokens });
  throw new Error(`kiteTicker: "${action}" is not a message this module sends`);
}

/** The connection URL. Built here and only here, because it carries the credential. */
function urlFor(apiKey, accessToken) {
  const u = new URL(TICKER_URL);
  u.searchParams.set('api_key', String(apiKey || ''));
  u.searchParams.set('access_token', String(accessToken || ''));
  return u.toString();
}

/**
 * Remove the credential from any string (constraint 3).
 *
 * Both forms are removed: the query parameters, because a socket error commonly echoes the URL it
 * failed to reach, and the LITERAL values, because an error can carry the token on its own.
 */
function redact(text, secrets = []) {
  let s = String(text == null ? '' : text);
  s = s.replace(/(access_token|api_key)=[^&\s"']*/gi, '$1=***');
  for (const v of secrets) {
    if (typeof v === 'string' && v.length >= 4) s = s.split(v).join('***');
  }
  return s.slice(0, 300);
}

/**
 * Create one ticker.
 *
 * @param {object} d
 * @param {Function} d.WebSocket       constructor; injected, no default
 * @param {string}   d.apiKey
 * @param {string}   d.accessToken
 * @param {()=>boolean} d.isLive       is the Kite session still valid — asked before every reconnect
 * @param {(ticks:object[])=>void} d.onTicks
 * @param {(status:object)=>void}  d.onStatus
 */
function createTicker(d = {}) {
  if (typeof d.WebSocket !== 'function') throw new Error('kiteTicker: a WebSocket constructor is required');
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const setTimer = typeof d.setTimer === 'function' ? d.setTimer : setTimeout;
  const clearTimer = typeof d.clearTimer === 'function' ? d.clearTimer : clearTimeout;
  const onTicks = typeof d.onTicks === 'function' ? d.onTicks : () => {};
  const onStatus = typeof d.onStatus === 'function' ? d.onStatus : () => {};
  const isLive = typeof d.isLive === 'function' ? d.isLive : () => true;
  const secrets = [d.accessToken, d.apiKey];

  let socket = null;
  let tokens = [];
  let mode = 'quote';
  let state = 'idle';
  let reason = null;
  let failures = 0;
  let lastFrameAt = null;
  let stopped = true;
  let reconnectTimer = null;
  let watchdogTimer = null;
  let flushTimer = null;
  const pending = new Map();      // token -> latest tick, coalesced between flushes

  const unref = (h) => { if (h && typeof h.unref === 'function') h.unref(); return h; };

  function status() {
    return { state, tokens: tokens.slice(), mode, failures, lastFrameAt, reason };
  }

  function setState(next, why = null) {
    state = next;
    reason = why === null ? null : redact(why, secrets);
    onStatus(status());
  }

  function clearTimers() {
    for (const t of [reconnectTimer, watchdogTimer, flushTimer]) if (t) clearTimer(t);
    reconnectTimer = null; watchdogTimer = null; flushTimer = null;
  }

  function send(action) {
    if (!socket || socket.readyState !== 1 || tokens.length === 0) return;
    try {
      if (action === 'subscribe') {
        socket.send(message('subscribe', tokens));
        socket.send(message('mode', tokens, mode));
      }
    } catch (err) { setState(state, `sending to Kite failed: ${err.message}`); }
  }

  function flush() {
    flushTimer = null;
    if (pending.size === 0) return;
    const batch = [...pending.values()];
    pending.clear();
    try { onTicks(batch); } catch { /* a listener's failure must not reach the socket */ }
  }

  function receive(event) {
    lastFrameAt = now();
    const data = event && event.data;
    if (typeof data === 'string') {
      // Constraint 2: surfaced as text, never acted on.
      const t = parse.parseText(data);
      if (t.type === 'error' || t.type === 'message') setState(state, `Kite ${t.type}: ${t.text}`);
      return;
    }
    const r = parse.parseFrame(data);
    if (!r.ok || r.heartbeat) return;
    for (const tick of r.ticks) pending.set(tick.token, tick);
    if (!flushTimer && pending.size > 0) flushTimer = unref(setTimer(flush, FLUSH_MS));
  }

  function watchdog() {
    watchdogTimer = null;
    if (stopped) return;
    if (socket && lastFrameAt !== null && now() - lastFrameAt > SILENCE_MS) {
      // No frame and no heartbeat for this long: the connection is dead even without a close event.
      try { socket.close(); } catch { /* already closing */ }
      return;
    }
    watchdogTimer = unref(setTimer(watchdog, WATCHDOG_MS));
  }

  function scheduleReconnect(why) {
    if (stopped || reconnectTimer) return;
    socket = null;
    failures += 1;
    // `>=`, not `>`. The first version used `>` and opened ELEVEN sockets while reporting "gave up
    // after 10 failed connections" — the first connection plus ten retries is eleven failures, so the
    // message was false by one. The suite counted the sockets and caught it.
    if (failures >= MAX_FAILURES) { halt(`gave up after ${MAX_FAILURES} failed connections: ${why}`); return; }
    // A dead session is not retried: the token died at 06:00 IST and every attempt would fail.
    if (!isLive()) { halt('the Kite session ended; log in again to resume live prices'); return; }
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * (2 ** (failures - 1)));
    setState('reconnecting', why);
    reconnectTimer = unref(setTimer(() => { reconnectTimer = null; connect(); }, delay));
  }

  function connect() {
    if (stopped) return;
    setState('connecting');
    let ws;
    try {
      ws = new d.WebSocket(urlFor(d.apiKey, d.accessToken));
    } catch (err) {
      scheduleReconnect(`could not open the connection: ${err.message}`);
      return;
    }
    socket = ws;
    try { ws.binaryType = 'arraybuffer'; } catch { /* some fakes are read-only */ }
    ws.onopen = () => {
      if (socket !== ws) return;
      failures = 0;
      lastFrameAt = now();
      setState('live');
      send('subscribe');
      if (!watchdogTimer) watchdogTimer = unref(setTimer(watchdog, WATCHDOG_MS));
    };
    ws.onmessage = (event) => { if (socket === ws) receive(event); };
    // `error` is always followed by `close`, so only `close` schedules; `error` keeps the reason.
    let lastError = null;
    ws.onerror = (event) => { lastError = (event && (event.message || (event.error && event.error.message))) || 'connection error'; };
    ws.onclose = (event) => {
      if (socket !== ws) return;
      if (stopped) { socket = null; return; }
      const code = event && event.code;
      scheduleReconnect(lastError || `the connection closed${code ? ` (code ${code})` : ''}`);
    };
  }

  function halt(why) {
    stopped = true;
    clearTimers();
    pending.clear();
    const s = socket;
    socket = null;
    if (s) { try { s.close(); } catch { /* already gone */ } }
    setState('stopped', why);
  }

  return {
    /** Start watching. Replaces any previous watchlist. */
    start(list, wantMode = 'quote') {
      const v = validateTokens(list);
      if (!v.ok) return { ok: false, error: v.error };
      if (v.tokens.length === 0) return { ok: false, error: 'Choose at least one instrument to watch.' };
      if (!MODES.includes(wantMode)) return { ok: false, error: `"${wantMode}" is not a ticker mode.` };
      if (!stopped) halt(null);
      tokens = v.tokens;
      mode = wantMode;
      failures = 0;
      stopped = false;
      connect();
      return { ok: true, status: status() };
    },

    /** Stop for good. Reconnection is disabled BEFORE the socket closes (Section 214.4). */
    stop(why = 'stopped by master') {
      if (stopped && state === 'stopped') return { ok: true, status: status() };
      halt(why);
      return { ok: true, status: status() };
    },

    status,
  };
}

module.exports = {
  createTicker, validateTokens, message, urlFor, redact,
  TICKER_URL, MAX_TOKENS, MODES, BACKOFF_START_MS, BACKOFF_MAX_MS, MAX_FAILURES, SILENCE_MS, FLUSH_MS,
};
