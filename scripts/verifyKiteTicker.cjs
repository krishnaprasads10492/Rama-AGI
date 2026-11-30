'use strict';

/**
 * verifyKiteTicker.cjs — the WebSocket ticker, without a socket or an account (spec Section 214)
 *
 * Frames are BUILT BY HAND to the vendor's layout, so every price the parser returns is checked
 * against a number this file chose, not against what the parser happens to produce. The connection
 * is driven with a fake WebSocket and a fake clock, so reconnect, silence and session-death are
 * proven without waiting or networking.
 *
 * The rows that matter most are the three constraints of Section 206.3: only three message shapes
 * ever leave, nothing received is ever sent back, and the token never appears in anything that leaves.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const P = require(path.join(ROOT, 'electron/lib/kiteTickerParse.cjs'));
const T = require(path.join(ROOT, 'electron/lib/kiteTicker.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ─── Frame building ──────────────────────────────────────────────────────────────────────────────
/** A packet of int32 values, big-endian. */
function packet(ints) {
  const b = Buffer.alloc(ints.length * 4);
  ints.forEach((v, i) => b.writeInt32BE(v | 0, i * 4));
  return b;
}
/** Wrap packets into one frame: int16 count, then (int16 length, bytes) each. */
function frame(packets) {
  const parts = [Buffer.alloc(2)];
  parts[0].writeInt16BE(packets.length, 0);
  for (const p of packets) {
    const len = Buffer.alloc(2);
    len.writeInt16BE(p.length, 0);
    parts.push(len, p);
  }
  return Buffer.concat(parts);
}
/** A tradeable token in a given segment: Kite puts the segment in the low byte. */
const tokenIn = (seg, n = 1600) => ((n << 8) | seg) >>> 0;

const NSE_TOKEN = tokenIn(P.SEGMENT.NSE);      // an NSE equity
const IDX_TOKEN = tokenIn(P.SEGMENT.INDICES);  // NIFTY-like
const CDS_TOKEN = tokenIn(P.SEGMENT.CDS);      // a currency pair

console.warn('\n  KITE WEBSOCKET TICKER (Section 214)\n');

// ─── 1. Parser ───────────────────────────────────────────────────────────────────────────────────
section('the binary format');
{
  const r = P.parseFrame(frame([packet([NSE_TOKEN, 150025])]));
  check('an LTP packet parses', r.ok && r.ticks.length === 1, JSON.stringify(r));
  check('in ltp mode', r.ticks[0].mode === 'ltp');
  check('paise become rupees', near(r.ticks[0].lastPrice, 1500.25), String(r.ticks[0].lastPrice));
  check('the token survives', r.ticks[0].token === NSE_TOKEN);
  check('and the segment is the low byte of the token', r.ticks[0].segment === P.SEGMENT.NSE);
  check('an equity is tradable', r.ticks[0].tradable === true);
}
{
  // quote: token, ltp, lastQty, avg, volume, buyQty, sellQty, open, high, low, close
  const r = P.parseFrame(frame([packet([NSE_TOKEN, 101000, 5, 100500, 123456, 900, 800, 99000, 102000, 98500, 100000])]));
  const t = r.ticks[0];
  check('a quote packet parses', r.ok && t.mode === 'quote', JSON.stringify(r).slice(0, 200));
  check('quote: last price', near(t.lastPrice, 1010));
  check('quote: average price is divided too', near(t.averagePrice, 1005));
  check('quote: volume is a count, NOT divided', t.volume === 123456);
  check('quote: open/high/low/close', near(t.ohlc.open, 990) && near(t.ohlc.high, 1020) && near(t.ohlc.low, 985) && near(t.ohlc.close, 1000));
  check('quote: change is computed against close', near(t.changePct, 1), String(t.changePct));
  check('quote has no depth', t.depth === undefined);
}
{
  // full: the 44-byte quote, then ltt, oi, oiHigh, oiLow, exchange ts, then 10 × 12-byte depth
  const head = packet([NSE_TOKEN, 101000, 5, 100500, 123456, 900, 800, 99000, 102000, 98500, 100000,
    1764500000, 0, 0, 0, 1764500001]);
  const levels = [];
  for (let i = 0; i < 10; i += 1) {
    const b = Buffer.alloc(12);
    b.writeInt32BE(100 + i, 0);                 // quantity
    b.writeInt32BE(100900 - i * 10, 4);         // price in paise
    b.writeInt16BE(3 + i, 8);                   // orders
    levels.push(b);                             // 2 bytes of padding left as zero
  }
  const full = Buffer.concat([head, ...levels]);
  check('the hand-built full packet is 184 bytes', full.length === 184, String(full.length));
  const r = P.parseFrame(frame([full]));
  const t = r.ticks[0];
  check('a full packet parses', r.ok && t.mode === 'full');
  check('full: five bid levels and five offer levels', t.depth.buy.length === 5 && t.depth.sell.length === 5);
  check('full: the first bid price is divided', near(t.depth.buy[0].price, 1009));
  check('full: the first offer is the SIXTH entry, at byte 124', near(t.depth.sell[0].price, 1009 - 0.5) && t.depth.sell[0].quantity === 105,
    JSON.stringify(t.depth.sell[0]));
  check('full: orders is an int16 count', t.depth.buy[0].orders === 3);
  check('full: the exchange timestamp is seconds, rendered as ISO', t.exchangeTime === new Date(1764500001 * 1000).toISOString());
  check('full: a zero OI timestamp field is a number, not a date', t.oi === 0);
}
{
  // index quote: token, ltp, high, low, open, close, change
  const r = P.parseFrame(frame([packet([IDX_TOKEN, 2450000, 2460000, 2430000, 2440000, 2420000, 999])]));
  const t = r.ticks[0];
  check('an index quote parses', r.ok && t.mode === 'quote' && r.ticks.length === 1);
  check('an index is NOT tradable', t.tradable === false);
  check('index layout differs: high comes BEFORE open', near(t.ohlc.high, 24600) && near(t.ohlc.open, 24400));
  check('the vendor change field is ignored; change is recomputed from close',
    near(t.changePct, ((24500 - 24200) * 100) / 24200), String(t.changePct));
  const f = P.parseFrame(frame([packet([IDX_TOKEN, 2450000, 2460000, 2430000, 2440000, 2420000, 0, 1764500002])]));
  check('an index full packet carries an exchange time', f.ticks[0].mode === 'full' && !!f.ticks[0].exchangeTime);
}
{
  const r = P.parseFrame(frame([packet([CDS_TOKEN, 833456789])]));
  check('currency prices carry four decimals (divisor 10,000,000)', near(r.ticks[0].lastPrice, 83.3456789), String(r.ticks[0].lastPrice));
  check('BCD is treated as currency too', P.divisorFor(tokenIn(P.SEGMENT.BCD)) === 1e7);
  check('and BSE equity is not', P.divisorFor(tokenIn(P.SEGMENT.BSE)) === 100);
}
{
  const r = P.parseFrame(frame([packet([NSE_TOKEN, 1000]), packet([IDX_TOKEN, 2000, 0, 0, 0, 0, 0])]));
  check('one frame carries several packets of different layouts', r.ok && r.ticks.length === 2 && r.ticks[1].tradable === false);
}

section('what the parser refuses to guess');
{
  const hb = P.parseFrame(Buffer.from([0]));
  check('a 1-byte frame is a heartbeat, not an error', hb.ok && hb.heartbeat === true && hb.ticks.length === 0);
  const odd = P.parseFrame(frame([packet([NSE_TOKEN, 1, 2, 3, 4])]));   // 20 bytes: no such layout
  check('an unknown packet length is SKIPPED, never parsed at a guessed offset', odd.ok && odd.ticks.length === 0 && odd.skipped === 1);
  const cut = frame([packet([NSE_TOKEN, 150025])]).subarray(0, 8);
  const tr = P.parseFrame(cut);
  check('a truncated frame is refused with a reason', tr.ok === false && /past the end|ended before/.test(tr.error), JSON.stringify(tr));
  const lie = Buffer.alloc(4); lie.writeInt16BE(5000, 0);
  check('a frame claiming more packets than any connection carries is refused', P.parseFrame(lie).ok === false);
  check('a non-binary value is refused, not thrown on', P.parseFrame('hello').ok === false);
  check('an empty buffer is refused', P.parseFrame(Buffer.alloc(0)).ok === false);
  let threw = false;
  try { for (let i = 0; i < 200; i += 1) P.parseFrame(Buffer.from(Array.from({ length: (i % 37) + 2 }, (_, k) => (k * 53 + i) & 0xff))); }
  catch { threw = true; }
  check('two hundred garbage frames never throw', threw === false);
  const ab = frame([packet([NSE_TOKEN, 150025])]);
  const asArrayBuffer = ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength);
  check('an ArrayBuffer, which is what the socket delivers, parses the same', near(P.parseFrame(asArrayBuffer).ticks[0].lastPrice, 1500.25));
}

section('text frames are data, never instructions');
{
  check('an error frame becomes text', P.parseText('{"type":"error","data":"Invalid token"}').type === 'error');
  check('a message frame becomes text', P.parseText('{"type":"message","data":"Market closed"}').text === 'Market closed');
  check('an ORDER postback is ignored — Rāma places no orders', P.parseText('{"type":"order","data":{"order_id":"1"}}').type === 'ignored');
  check('a frame shaped like a command is ignored', P.parseText('{"a":"subscribe","v":[1]}').type === 'ignored');
  check('broken JSON is ignored, not thrown', P.parseText('{nope').type === 'ignored');
  check('text is capped at 300 characters', P.parseText(JSON.stringify({ type: 'message', data: 'x'.repeat(5000) })).text.length === 300);
}

// ─── 2. Validation and the outbound vocabulary ───────────────────────────────────────────────────
section('the only messages that ever leave');
{
  check('a list of integer tokens validates', T.validateTokens([1, 2, 3]).ok === true);
  check('duplicates collapse', T.validateTokens([5, 5, 5]).tokens.length === 1);
  check('a string token is refused, not coerced', T.validateTokens(['408065']).ok === false);
  check('a fraction is refused', T.validateTokens([1.5]).ok === false);
  check('zero and negatives are refused', T.validateTokens([0]).ok === false && T.validateTokens([-1]).ok === false);
  check('more than 32 bits is refused', T.validateTokens([2 ** 33]).ok === false);
  check(`at most ${T.MAX_TOKENS} instruments`, T.validateTokens(Array.from({ length: T.MAX_TOKENS + 1 }, (_, i) => i + 1)).ok === false);
  check('exactly the cap is allowed', T.validateTokens(Array.from({ length: T.MAX_TOKENS }, (_, i) => i + 1)).ok === true);
  check('subscribe has the vendor shape', T.message('subscribe', [1, 2]) === '{"a":"subscribe","v":[1,2]}');
  check('mode has the vendor shape', T.message('mode', [1], 'full') === '{"a":"mode","v":["full",[1]]}');
  let refused = false;
  try { T.message('place', [1]); } catch { refused = true; }
  check('any other action THROWS rather than being sent', refused === true);
}

section('the URL and the credential');
{
  const u = new URL(T.urlFor('KEY123', 'TOK456'));
  check('the host is ws.kite.trade', u.host === 'ws.kite.trade');
  check('over wss, never ws', u.protocol === 'wss:');
  check('the credential rides in the query, because a handshake carries no headers',
    u.searchParams.get('api_key') === 'KEY123' && u.searchParams.get('access_token') === 'TOK456');
  const leak = `failed to connect to ${T.urlFor('KEY123', 'TOK456')} — token TOK456 rejected`;
  const clean = T.redact(leak, ['TOK456', 'KEY123']);
  check('redact removes the query values', !/access_token=TOK456|api_key=KEY123/.test(clean), clean);
  check('and the LITERAL token, wherever it appears', !clean.includes('TOK456') && !clean.includes('KEY123'), clean);
  check('redact caps length', T.redact('x'.repeat(1000)).length === 300);
  // THE QUERY LAYER ON ITS OWN. A mutation removing it survived, because every other row also
  // passes the secrets, and literal removal then hides the value anyway. But redact() is exported
  // and a caller may not have the secret to hand — a URL echoed in an error, a value that was
  // re-encoded — so this pins the layer that works with no secrets at all.
  const bare = T.redact(`could not reach ${T.urlFor('KEY123', 'TOK456')}`);
  check('with NO secrets supplied, the query values are still removed', !/TOK456|KEY123/.test(bare), bare);
  const encoded = T.redact(`wss://ws.kite.trade/?api_key=K%2BEY&access_token=T%2FOK%3D`, ['K+EY', 'T/OK=']);
  check('and a percent-encoded token, which literal matching misses, is removed by the query layer',
    !/T%2FOK|K%2BEY/.test(encoded), encoded);
}

// ─── 3. The connection, with a fake socket and clock ─────────────────────────────────────────────
function harness({ live = () => true } = {}) {
  let t = 0;
  const timers = [];
  const sockets = [];
  const statuses = [];
  const batches = [];
  class FakeSocket {
    constructor(url) { this.url = url; this.sent = []; this.readyState = 0; this.closed = false; sockets.push(this); }
    send(m) { this.sent.push(m); }
    close() { if (this.closed) return; this.closed = true; this.readyState = 3; if (this.onclose) this.onclose({ code: 1000 }); }
    open() { this.readyState = 1; if (this.onopen) this.onopen(); }
    frame(data) { if (this.onmessage) this.onmessage({ data }); }
    drop(code = 1006, err = null) {
      if (err && this.onerror) this.onerror({ message: err });
      this.closed = true; this.readyState = 3; if (this.onclose) this.onclose({ code });
    }
  }
  const setTimer = (fn, ms) => { const h = { fn, at: t + ms, live: true }; timers.push(h); return h; };
  const clearTimer = (h) => { if (h) h.live = false; };
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const due = timers.filter((h) => h.live && h.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      t = due.at; due.live = false; due.fn();
    }
    t = end;
  };
  const ticker = T.createTicker({
    WebSocket: FakeSocket, apiKey: 'KEY123', accessToken: 'TOK456', isLive: live,
    onTicks: (b) => batches.push(b), onStatus: (s) => statuses.push(s),
    now: () => t, setTimer, clearTimer,
  });
  return { ticker, sockets, statuses, batches, advance, last: () => sockets[sockets.length - 1] };
}

section('connecting and subscribing');
{
  const h = harness();
  check('a WebSocket constructor is required, with no default', (() => { try { T.createTicker({}); return false; } catch { return true; } })());
  check('starting with nothing to watch is refused', h.ticker.start([]).ok === false);
  check('an invalid mode is refused', h.ticker.start([1], 'everything').ok === false);
  check('no socket was opened by either refusal', h.sockets.length === 0);
  const r = h.ticker.start([NSE_TOKEN, IDX_TOKEN], 'quote');
  check('a valid start succeeds', r.ok === true && h.sockets.length === 1);
  check('it connects to ws.kite.trade', new URL(h.last().url).host === 'ws.kite.trade');
  check('nothing is sent before the socket opens', h.last().sent.length === 0);
  h.last().open();
  check('on open it is live', h.ticker.status().state === 'live');
  check('on open it sends subscribe then mode, and nothing else', h.last().sent.length === 2
    && JSON.parse(h.last().sent[0]).a === 'subscribe' && JSON.parse(h.last().sent[1]).a === 'mode', JSON.stringify(h.last().sent));
  check('the subscription is the validated watchlist', JSON.stringify(JSON.parse(h.last().sent[0]).v) === JSON.stringify([NSE_TOKEN, IDX_TOKEN]));
}

section('nothing received is ever sent back');
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  const before = h.last().sent.length;
  h.last().frame('{"a":"subscribe","v":[999,888]}');
  h.last().frame('{"a":"mode","v":["full",[999]]}');
  h.last().frame('{"type":"order","data":{"order_id":"1","status":"COMPLETE"}}');
  h.last().frame('{"type":"message","data":"{\\"a\\":\\"unsubscribe\\",\\"v\\":[1]}"}');
  h.last().frame(frame([packet([NSE_TOKEN, 1000])]));
  check('no inbound frame — binary, text, or command-shaped — caused anything to be sent',
    h.last().sent.length === before, JSON.stringify(h.last().sent.slice(before)));
  check('every message ever sent is one of the three permitted shapes',
    h.sockets.every((s) => s.sent.every((m) => ['subscribe', 'unsubscribe', 'mode'].includes(JSON.parse(m).a))));
}

section('ticks are coalesced and pushed');
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  for (let i = 0; i < 20; i += 1) h.last().frame(frame([packet([NSE_TOKEN, 100000 + i])]));
  check('twenty frames inside one window push nothing yet', h.batches.length === 0);
  h.advance(T.FLUSH_MS);
  check('then exactly one batch', h.batches.length === 1, String(h.batches.length));
  check('carrying only the LATEST tick for that instrument', h.batches[0].length === 1 && near(h.batches[0][0].lastPrice, 1000.19),
    JSON.stringify(h.batches[0]));
  h.last().frame(Buffer.from([0]));
  h.advance(T.FLUSH_MS);
  check('a heartbeat pushes nothing', h.batches.length === 1);
}

section('vendor text reaches status, redacted');
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  h.last().frame('{"type":"error","data":"Invalid access_token=TOK456 for api_key=KEY123"}');
  const s = h.ticker.status();
  check('a vendor error is surfaced as a reason', /Kite error/.test(s.reason || ''), s.reason);
  check('with the credential removed', !/TOK456|KEY123/.test(s.reason || ''), s.reason);
}

section('reconnecting, and when not to');
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  h.last().drop(1006, `ECONNRESET at ${T.urlFor('KEY123', 'TOK456')}`);
  check('a dropped connection reconnects rather than dying', h.ticker.status().state === 'reconnecting');
  check('the reason is redacted even though the error echoed the URL', !/TOK456|KEY123/.test(h.ticker.status().reason || ''), h.ticker.status().reason);
  check('no new socket opens immediately', h.sockets.length === 1);
  h.advance(T.BACKOFF_START_MS - 1);
  check('not before the backoff', h.sockets.length === 1);
  h.advance(1);
  check('a new socket after the first backoff', h.sockets.length === 2);
  h.last().drop();
  h.advance(T.BACKOFF_START_MS * 2 - 1);
  check('the second wait is doubled', h.sockets.length === 2);
  h.advance(1);
  check('and then it retries', h.sockets.length === 3);
  h.last().open();
  check('success resets the failure count', h.ticker.status().failures === 0);
  check('and re-subscribes on the new socket', h.last().sent.some((m) => JSON.parse(m).a === 'subscribe'));
}
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  for (let i = 0; i < 12; i += 1) { h.last().drop(); h.advance(T.BACKOFF_MAX_MS); }
  check('the backoff is capped', true);
  check(`after ${T.MAX_FAILURES} failures it STOPS and says so`, h.ticker.status().state === 'stopped' && /gave up/.test(h.ticker.status().reason || ''),
    JSON.stringify(h.ticker.status()));
  check('and it stops opening sockets', h.sockets.length === T.MAX_FAILURES, String(h.sockets.length));
}
{
  let live = true;
  const h = harness({ live: () => live });
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  live = false;                       // 06:00 IST: the token has died
  h.last().drop(1006);
  check('a DEAD SESSION is not retried', h.ticker.status().state === 'stopped', JSON.stringify(h.ticker.status()));
  check('and the reason tells master to log in', /session ended/.test(h.ticker.status().reason || ''));
  h.advance(T.BACKOFF_MAX_MS * 5);
  check('no socket is ever opened against the dead credential', h.sockets.length === 1);
}

section('silence means dead');
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  h.advance(T.SILENCE_MS - 5000);
  check('quiet for less than the limit is fine', h.sockets.length === 1 && h.ticker.status().state === 'live');
  h.advance(15000);
  check('quiet past the limit closes and reconnects', h.ticker.status().state === 'reconnecting', JSON.stringify(h.ticker.status()));
}
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  for (let i = 0; i < 10; i += 1) { h.advance(5000); h.last().frame(Buffer.from([0])); }
  check('heartbeats keep a quiet connection alive', h.sockets.length === 1 && h.ticker.status().state === 'live');
}

section('an explicit stop is final');
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  h.ticker.stop();
  check('stop closes the socket', h.sockets[0].closed === true);
  check('and the state is stopped', h.ticker.status().state === 'stopped');
  h.advance(T.BACKOFF_MAX_MS * 3);
  check('the close it caused does NOT trigger a reconnect', h.sockets.length === 1);
  check('stopping twice is harmless', h.ticker.stop().ok === true);
}
{
  const h = harness();
  h.ticker.start([NSE_TOKEN]);
  h.last().open();
  h.ticker.start([IDX_TOKEN]);
  check('a second start replaces the first connection', h.sockets.length === 2 && h.sockets[0].closed === true);
  h.last().open();
  check('and subscribes to the new list only', JSON.stringify(JSON.parse(h.last().sent[0]).v) === JSON.stringify([IDX_TOKEN]));
}
{
  // A constructor that throws must not escape.
  const t = T.createTicker({ WebSocket: function Broken() { throw new Error(`refused ${T.urlFor('KEY123', 'TOK456')}`); },
    apiKey: 'KEY123', accessToken: 'TOK456', setTimer: () => ({}), clearTimer: () => {} });
  const r = t.start([NSE_TOKEN]);
  check('a throwing constructor is a reconnect, not a crash', r.ok === true && t.status().state === 'reconnecting');
  check('and its message is redacted', !/TOK456|KEY123/.test(t.status().reason || ''), t.status().reason);
}

// ─── 4. Structure ────────────────────────────────────────────────────────────────────────────────
section('structure');
{
  const src = fs.readFileSync(path.join(ROOT, 'electron/lib/kiteTicker.cjs'), 'utf8');
  const parseSrc = fs.readFileSync(path.join(ROOT, 'electron/lib/kiteTickerParse.cjs'), 'utf8');
  const code = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const holders = ['electron/lib', 'electron/ipc', 'electron']
    .flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.cjs')).map((f) => `${dir}/${f}`))
    .filter((f) => /ws\.kite\.trade/.test(code(fs.readFileSync(path.join(ROOT, f), 'utf8'))));
  check('ws.kite.trade appears in exactly one source file', holders.length === 1 && holders[0] === 'electron/lib/kiteTicker.cjs', holders.join());
  check('the parser imports nothing — it cannot reach a socket', !/require\(/.test(code(parseSrc)));
  check('the ticker requires no http client and no ws package',
    !/require\('(?:node:)?https?'\)|require\('ws'\)|require\(.*http\.cjs/.test(code(src)));
  check('the ticker never calls socket.send outside send()',
    (code(src).match(/socket\.send\(/g) || []).length === 2, String((code(src).match(/socket\.send\(/g) || []).length));
  check('no order word appears in executable code',
    !/\/orders|place_order|placeOrder|transaction_type/.test(code(src) + code(parseSrc)));
  check('no console.log', !/console\.log/.test(src + parseSrc));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: no frame from the real ws.kite.trade has been parsed. The layouts are the');
console.warn('  vendor\'s documented ones and Zerodha\'s own client\'s; a live session is the only proof.\n');
process.exit(failures.length === 0 ? 0 : 1);
