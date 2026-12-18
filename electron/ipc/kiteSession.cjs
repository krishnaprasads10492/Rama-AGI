'use strict';

/**
 * kiteSession.cjs (IPC) - log in to Kite and pull candles into the store, DATA ONLY (spec Section 156)
 *
 * Every channel needs `brokers.accounts.write` (SuperAdmin; Master also passes), decided on the principal main
 * validated and never on a `user` the window sent. Nothing here can place an order: every Kite call goes through
 * `kiteClient.call`, whose allowlist has no order path.
 *
 *   kiteSession:login-start     returns the Kite login address (and opens it in the system browser)
 *   kiteSession:login-complete  takes the address master pasted back, checks its `state`, swaps the one-time
 *                               request_token for an access token, stores it encrypted
 *   kiteSession:logout          invalidates the token at Kite (best effort) and forgets it
 *   kiteSession:fetch-bars      candles for one instrument into the working store, through /store/import
 *
 * The access token and the API secret are used inside this module and never appear in a reply.
 */

const crypto = require('crypto');
const capability = require('../lib/capability.cjs');
const principalBinding = require('../lib/principalBinding.cjs');
const ipcGate = require('../lib/ipcGate.cjs');
const accounts = require('../lib/brokerAccounts.cjs');
const kite = require('../lib/kiteClient.cjs');
const kiteTicker = require('../lib/kiteTicker.cjs');

const PENDING_TTL_MS = 10 * 60 * 1000;
const CAP = 'brokers.accounts.write';

// How far back to go when master gives no start date. Short for fine intervals: a minute series is huge.
const DEFAULT_DAYS = { minute: 30, '3minute': 60, '5minute': 60, '10minute': 60, '15minute': 180, '30minute': 180, '60minute': 365, day: 3650 };

function defaults() {
  return {
    store: require('../dataStore.cjs'),
    http: require('../lib/http.cjs'),
    unlocked: () => require('../cryptoCore.cjs').isUnlocked(),
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    self: () => {
      let info = {};
      try { info = require('../lib/authCore.cjs').instanceInfo() || {}; } catch { info = {}; }
      return { id: info.instanceId || 'this-installation', label: info.instanceName || 'This installation', createdAt: info.provisionedAt || null };
    },
    openExternal: async (url) => { await require('electron').shell.openExternal(url); },
    openLoginWindow: ({ url, parentContents }) => {
      const { BrowserWindow } = require('electron');
      const parent = parentContents ? BrowserWindow.fromWebContents(parentContents) : null;
      return require('../lib/kiteLoginWindow.cjs').open({ BrowserWindow, url, parent });
    },
    importBars: (body) => require('./marketIntel.cjs').postPath('/store/import', body, { timeout: 180000 }),
    // The runtime's own WebSocket (Section 214.1): Electron 44 runs Node 24, which has it built in.
    // Injected so the suite can drive the channel with a fake and no network.
    WebSocket: globalThis.WebSocket,
  };
}

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

function register(ipcMain, injected = {}) {
  const d = { ...defaults(), ...injected };
  const pending = new Map();          // accountId -> { state, at }
  const busy = new Set();             // accountId with a fetch running

  // The event is passed as a SECOND argument, additively (Section 214): every existing handler takes
  // one parameter and ignores it, and the ticker needs it to push only to the window that asked.
  const gated = (fn) => async (e, body) => {
    const denied = ipcGate.denyEvent(e, CAP);
    if (denied) return denied;
    if (!d.unlocked()) return { ok: false, error: 'The store is locked. Sign in again.' };
    try { return await fn(body || {}, e); }
    catch (err) { return { ok: false, error: kiteTicker.redact(err.message) }; }
  };

  // ─── The live ticker (Section 214): one per installation, pushed to the window that started it ─
  let ticker = null;
  let tickerSymbols = new Map();      // token -> 'NSE:INFY', so the window can label what it sees
  const stopTicker = (why) => { if (ticker) { ticker.stop(why); ticker = null; } };

  const kiteAccount = (id) => {
    const c = accounts.credentialsFor(d.store, String(id || ''));
    if (!c) return { error: 'That account no longer exists.' };
    if (c.brokerId !== 'kite') return { error: 'That account is not a Zerodha Kite account.' };
    if (!c.apiKey || !c.secret) return { error: 'The account needs both its API key and its API secret before it can log in.' };
    return { creds: c };
  };

  const snapshot = () => accounts.snapshot(d.store, { self: d.self(), brokerIds: ['kite', 'dhan', 'upstox'], now: d.now() });

  ipcMain.handle('kiteSession:login-start', gated(async (body, e) => {
    const a = kiteAccount(body.accountId);
    if (a.error) return { ok: false, error: a.error };
    const state = crypto.randomBytes(12).toString('hex');
    pending.set(String(body.accountId), { state, at: d.now() });
    const url = kite.loginUrl(a.creds.apiKey, state);
    // IN-APP (Section 238.4): Kite's page in a sandboxed window, the redirect captured before it loads
    // and passed to the same completion the paste uses - the same state check, the same single use.
    if (body.inApp === true && typeof d.openLoginWindow === 'function') {
      const w = await d.openLoginWindow({ url, parentContents: e && e.sender });
      if (!w || !w.ok) { pending.delete(String(body.accountId)); return { ok: false, inApp: true, error: (w && w.error) || 'The login did not finish.' }; }
      return { ...(await complete(String(body.accountId), w.redirect)), inApp: true };
    }
    let opened = false;
    try {
      if (new URL(url).hostname === 'kite.zerodha.com') { await d.openExternal(url); opened = true; }
    } catch { opened = false; }
    return { ok: true, url, opened, expiresInSec: PENDING_TTL_MS / 1000 };
  }));

  ipcMain.handle('kiteSession:login-complete', gated(async (body) => complete(String(body.accountId || ''), body.redirect)));

  /** Finish a login from Kite's redirect address, pasted or captured. Single use, state-checked. */
  async function complete(id, redirect) {
    const a = kiteAccount(id);
    if (a.error) return { ok: false, error: a.error };
    const p = pending.get(id);
    if (!p) return { ok: false, error: 'No login is waiting for this account. Press "Open Kite login" first.' };
    if (d.now() - p.at > PENDING_TTL_MS) { pending.delete(id); return { ok: false, error: 'That login timed out (10 minutes). Start it again.' }; }
    const r = kite.parseRedirect(redirect);
    if (!r.ok) return { ok: false, error: r.error };
    if (!r.state || r.state !== p.state) {
      pending.delete(id);
      return { ok: false, error: 'This address does not belong to the login Rāma started, so it was refused. Start the login again.' };
    }
    pending.delete(id);                                                   // single use, whatever happens next
    const ex = await kite.exchangeToken(d.http, { apiKey: a.creds.apiKey, secret: a.creds.secret, requestToken: r.requestToken, now: d.now });
    if (!ex.ok) return { ok: false, error: `Kite refused the login: ${ex.message}` };
    accounts.saveSession(d.store, id, ex.session);
    return { ok: true, data: snapshot(), user: ex.session.userId };
  }

  /**
   * Read one part of master's own Kite account (Section 213, master's D1/D2).
   *
   * THE RENDERER NAMES A KEY, NEVER A PATH. `what` is matched against `kite.ACCOUNT_READS` inside
   * `fetchAccount`, so a compromised or buggy window cannot widen the set of reachable endpoints —
   * the same reason `resolveToken` takes a symbol rather than a URL. The mutation guard in
   * `kiteClient` refuses any non-GET on these paths regardless, so this channel cannot change
   * anything even if a caller tried.
   */
  ipcMain.handle('kiteSession:account', gated(async (body) => {
    const id = String(body.accountId || '');
    const a = kiteAccount(id);
    if (a.error) return { ok: false, error: a.error };
    const live = accounts.liveSession(d.store, id, d.now());
    if (!live) return { ok: false, error: 'The Kite session has ended. Log in again to read the account.' };
    const what = String(body.what || '');
    const r = await kite.fetchAccount(d.http, live, what);
    if (!r.ok) return { ok: false, error: r.message, kind: r.kind };
    return { ok: true, what, data: r.data };
  }));

  /**
   * Start live prices for a watchlist (Section 214).
   *
   * The window sends SYMBOLS, never instrument tokens: each is resolved here through the same
   * last-price lookup `fetch-bars` uses, so a window cannot subscribe to a token it was never shown
   * the name of. Ticks are pushed to `e.sender` only — the window that asked — never broadcast.
   */
  ipcMain.handle('kiteSession:ticker-start', gated(async (body, e) => {
    const id = String(body.accountId || '');
    const a = kiteAccount(id);
    if (a.error) return { ok: false, error: a.error };
    const live = accounts.liveSession(d.store, id, d.now());
    if (!live) return { ok: false, error: 'The Kite session has ended. Log in again to see live prices.' };
    if (typeof d.WebSocket !== 'function') return { ok: false, error: 'This runtime has no WebSocket support.' };

    const wanted = Array.isArray(body.instruments) ? body.instruments.slice(0, kiteTicker.MAX_TOKENS + 1) : [];
    if (wanted.length === 0) return { ok: false, error: 'Choose at least one instrument to watch.' };
    if (wanted.length > kiteTicker.MAX_TOKENS) return { ok: false, error: `At most ${kiteTicker.MAX_TOKENS} instruments can be watched at once.` };

    const symbols = new Map();
    for (const w of wanted) {
      const r = await kite.resolveToken(d.http, live, String(w && w.symbol || ''), String(w && w.exchange || 'NSE'), { sleep: d.sleep, now: d.now });
      if (!r.ok) return { ok: false, error: `${String(w && w.symbol || '').slice(0, 30)}: ${r.message}` };
      symbols.set(r.instrumentToken, r.key);
    }

    stopTicker('replaced by a new watchlist');
    const sender = e && e.sender;
    const push = (channel, payload) => {
      try { if (sender && !sender.isDestroyed()) sender.send(channel, payload); } catch { /* window gone */ }
    };
    tickerSymbols = symbols;
    ticker = kiteTicker.createTicker({
      WebSocket: d.WebSocket,
      apiKey: live.apiKey,
      accessToken: live.accessToken,
      // Asked before every reconnect, so a token that died at 06:00 IST stops the ticker.
      isLive: () => !!accounts.liveSession(d.store, id, d.now()),
      onTicks: (ticks) => push('kite:ticks', ticks.map((t) => ({ ...t, key: tickerSymbols.get(t.token) || null }))),
      onStatus: (s) => push('kite:ticker-status', s),
    });
    const mode = ['ltp', 'quote', 'full'].includes(body.mode) ? body.mode : 'quote';
    const started = ticker.start([...symbols.keys()], mode);
    if (!started.ok) { ticker = null; return started; }
    return { ok: true, status: started.status, instruments: [...symbols.entries()].map(([token, key]) => ({ token, key })) };
  }));

  ipcMain.handle('kiteSession:ticker-stop', gated(async () => {
    stopTicker('stopped by master');
    return { ok: true };
  }));

  ipcMain.handle('kiteSession:ticker-status', gated(async () => (
    { ok: true, status: ticker ? ticker.status() : { state: 'idle', tokens: [], mode: null, failures: 0, lastFrameAt: null, reason: null } }
  )));

  ipcMain.handle('kiteSession:logout', gated(async (body) => {
    const id = String(body.accountId || '');
    // Logging out invalidates the token the ticker is holding, so the ticker goes first rather than
    // discovering it on its next reconnect.
    stopTicker('logged out of Kite');
    const live = accounts.liveSession(d.store, id, d.now());
    let remote = 'not-needed';
    if (live) {
      const r = await kite.logout(d.http, live);
      remote = r.ok ? 'invalidated' : `not-confirmed: ${r.message}`;
    }
    const cleared = accounts.clearSession(d.store, id);
    if (!cleared.ok) return cleared;
    return { ok: true, remote, data: snapshot() };
  }));

  ipcMain.handle('kiteSession:fetch-bars', gated(async (body) => {
    const id = String(body.accountId || '');
    const a = kiteAccount(id);
    if (a.error) return { ok: false, error: a.error };
    const kInterval = kite.toKiteInterval(body.interval);
    if (!kInterval) return { ok: false, error: `Kite has no ${String(body.interval).slice(0, 8)} candles. Use 1m, 5m, 15m, 30m, 60m or 1d.` };
    const key = kite.instrumentKey(body.symbol, body.exchange);
    if (!key.ok) return { ok: false, error: key.error };
    const live = accounts.liveSession(d.store, id, d.now());
    if (!live) return { ok: false, needsLogin: true, error: 'There is no live Kite session for this account. Log in first (a session ends at 6 AM IST).' };
    if (busy.has(id)) return { ok: false, error: 'A Kite fetch is already running for this account.' };
    busy.add(id);
    try {
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(body.toDate || '')) ? body.toDate : ymd(d.now());
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(body.fromDate || '')) ? body.fromDate : ymd(d.now() - DEFAULT_DAYS[kInterval] * 86400000);

      const tok = await kite.resolveToken(d.http, live, body.symbol, body.exchange, { sleep: d.sleep, now: d.now });
      if (!tok.ok) return fail(tok);
      const got = await kite.fetchCandles(d.http, live, { instrumentToken: tok.instrumentToken, interval: body.interval, fromDate: from, toDate: to, sleep: d.sleep, now: d.now });
      if (!got.ok && !(got.bars && got.bars.length)) return fail(got);
      if (!got.bars.length) return { ok: false, error: `Kite returned no candles for ${key.key} between ${from} and ${to}.` };

      const imp = await d.importBars({
        symbol: String(body.symbol).toUpperCase(), exchange: String(body.exchange || 'NSE').toUpperCase(),
        interval: String(body.interval).toLowerCase(), source: 'kite', bars: got.bars,
      });
      if (!imp || imp.ok === false) return { ok: false, error: `Kite sent ${got.bars.length} candles but the engine did not store them: ${(imp && (imp.error || imp.reason)) || 'no answer'}` };
      const stored = imp.data || imp;
      return {
        ok: true, key: key.key, fetched: got.bars.length, skipped: got.skipped, requests: got.requests,
        from, to, partial: got.ok === false ? got.message : null, stored,
      };
    } finally { busy.delete(id); }

    function fail(r) {
      if (r.kind === 'token') accounts.clearSession(d.store, id);
      const hint = {
        token: 'Kite rejected the session. A session ends at 6 AM IST, and also when you log in to Kite somewhere else. Log in again.',
        unavailable: 'Kite or the broker backend is not answering (502, 503 or 504). Try again in a few minutes.',
        permission: 'This API key has no historical-data permission. The Kite Connect data subscription is separate from the key.',
        rate: 'Kite is rate limiting this key. Wait a minute and try a shorter range.',
        input: r.message, range: 'Kite refused the range even at one day per request.', limit: r.message,
      }[r.kind] || r.message;
      return { ok: false, kind: r.kind, error: hint, needsLogin: r.kind === 'token' };
    }
  }));
}

module.exports = { register, PENDING_TTL_MS, DEFAULT_DAYS };
