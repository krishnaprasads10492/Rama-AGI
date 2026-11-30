'use strict';

/**
 * kiteTickerParse.cjs — Kite's binary market-data frames, as numbers (spec Section 214)
 *
 * PURE. No socket, no clock, no state. It takes the bytes of one WebSocket frame and returns ticks,
 * which is what lets the format be proven against hand-built frames with no account and no network.
 * Its only reason to change is the vendor's packet layout; the connection lives in kiteTicker.cjs.
 *
 * THE FORMAT (vendor page, and Zerodha's own JS ticker, read 2026-11-30):
 *   frame    = int16 packetCount, then packetCount × (int16 length, `length` bytes)
 *   length 8      LTP mode               token, last price
 *   length 28/32  INDEX quote/full       token, ltp, high, low, open, close, change[, exchange ts]
 *   length 44/184 TRADEABLE quote/full   token, ltp, last qty, avg price, volume, buy qty, sell qty,
 *                                        open, high, low, close[, last trade ts, OI, OI high, OI low,
 *                                        exchange ts, 10 depth entries of 12 bytes]
 *   All big-endian int32. Prices are integers in paise, so they are divided by 100 — EXCEPT the
 *   currency segments, where the divisor is 10,000,000 to carry four decimal places.
 *   The SEGMENT is `token & 0xff`; 9 is indices.
 *
 * WHAT IT REFUSES TO GUESS. A packet whose length is none of the five above is reported as
 * `unknown` and skipped, never parsed at a best-guess offset: a price read from the wrong four bytes
 * is a confident wrong number, which is worse than a missing one.
 */

const SEGMENT = Object.freeze({
  NSE: 1, NFO: 2, CDS: 3, BSE: 4, BFO: 5, BCD: 6, MCX: 7, MCXSX: 8, INDICES: 9,
});

/** Segments whose prices carry four decimals. Zerodha's JS ticker names CDS; BCD is the BSE twin. */
const CURRENCY_SEGMENTS = Object.freeze([SEGMENT.CDS, SEGMENT.BCD]);

const LENGTHS = Object.freeze({ LTP: 8, INDEX_QUOTE: 28, INDEX_FULL: 32, QUOTE: 44, FULL: 184 });

/** The most packets one frame may claim. The vendor caps a connection at 3,000 instruments. */
const MAX_PACKETS = 3000;

const segmentOf = (token) => token & 0xff;
const divisorFor = (token) => (CURRENCY_SEGMENTS.includes(segmentOf(token)) ? 1e7 : 100);

/** A Kite timestamp is seconds since the epoch; 0 means "not supplied", never 1970. */
function stamp(sec) {
  return sec > 0 ? new Date(sec * 1000).toISOString() : null;
}

/** Five bid and five offer levels, 12 bytes each from offset 64. */
function depth(view, at, divisor) {
  const level = (o) => ({
    quantity: view.getInt32(o, false),
    price: view.getInt32(o + 4, false) / divisor,
    orders: view.getInt16(o + 8, false),
  });
  const buy = [];
  const sell = [];
  for (let i = 0; i < 5; i += 1) buy.push(level(at + 64 + i * 12));
  for (let i = 0; i < 5; i += 1) sell.push(level(at + 124 + i * 12));
  return { buy, sell };
}

/**
 * One packet, at byte offset `at` of `view`, `len` bytes long.
 * @returns {object} a tick, or `{ kind: 'unknown', length }` for a length it will not guess at
 */
function parsePacket(view, at, len) {
  const i32 = (o) => view.getInt32(at + o, false);
  const token = i32(0) >>> 0;
  const seg = segmentOf(token);
  const div = divisorFor(token);
  const base = { token, segment: seg, tradable: seg !== SEGMENT.INDICES };

  if (len === LENGTHS.LTP) {
    return { ...base, kind: 'tick', mode: 'ltp', lastPrice: i32(4) / div };
  }

  if (len === LENGTHS.INDEX_QUOTE || len === LENGTHS.INDEX_FULL) {
    const t = {
      ...base, kind: 'tick', mode: len === LENGTHS.INDEX_FULL ? 'full' : 'quote',
      lastPrice: i32(4) / div,
      ohlc: { high: i32(8) / div, low: i32(12) / div, open: i32(16) / div, close: i32(20) / div },
    };
    // The vendor's `change` field is not used: Zerodha's own client recomputes it from close, and a
    // percentage is what a person reads. A zero close leaves it null rather than dividing by zero.
    t.changePct = t.ohlc.close ? ((t.lastPrice - t.ohlc.close) * 100) / t.ohlc.close : null;
    if (len === LENGTHS.INDEX_FULL) t.exchangeTime = stamp(i32(28));
    return t;
  }

  if (len === LENGTHS.QUOTE || len === LENGTHS.FULL) {
    const t = {
      ...base, kind: 'tick', mode: len === LENGTHS.FULL ? 'full' : 'quote',
      lastPrice: i32(4) / div,
      lastQuantity: i32(8),
      averagePrice: i32(12) / div,
      volume: i32(16),
      buyQuantity: i32(20),
      sellQuantity: i32(24),
      ohlc: { open: i32(28) / div, high: i32(32) / div, low: i32(36) / div, close: i32(40) / div },
    };
    t.changePct = t.ohlc.close ? ((t.lastPrice - t.ohlc.close) * 100) / t.ohlc.close : null;
    if (len === LENGTHS.FULL) {
      t.lastTradeTime = stamp(i32(44));
      t.oi = i32(48);
      t.oiDayHigh = i32(52);
      t.oiDayLow = i32(56);
      t.exchangeTime = stamp(i32(60));
      t.depth = depth(view, at, div);
    }
    return t;
  }

  return { kind: 'unknown', length: len, token };
}

/**
 * Parse one binary frame.
 *
 * @param {ArrayBuffer|Buffer|Uint8Array} bytes
 * @returns {{ ok: boolean, heartbeat?: boolean, ticks: object[], skipped: number, error?: string }}
 *
 * NEVER THROWS. A malformed frame from the network is an `ok: false` result with a reason, because
 * a parser that throws inside a socket handler takes the connection down with it, and the frame
 * that caused it would be impossible to inspect afterwards.
 */
function parseFrame(bytes) {
  let u8;
  if (bytes instanceof ArrayBuffer) u8 = new Uint8Array(bytes);
  else if (ArrayBuffer.isView(bytes)) u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  else return { ok: false, ticks: [], skipped: 0, error: 'the frame is not binary' };

  // The vendor's keep-alive. Recognised, not an error, and carries nothing.
  if (u8.byteLength === 1) return { ok: true, heartbeat: true, ticks: [], skipped: 0 };
  if (u8.byteLength < 2) return { ok: false, ticks: [], skipped: 0, error: 'the frame is empty' };

  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const count = view.getInt16(0, false);
  if (count < 0 || count > MAX_PACKETS) {
    return { ok: false, ticks: [], skipped: 0, error: `the frame claims ${count} packets` };
  }

  const ticks = [];
  let skipped = 0;
  let at = 2;
  for (let n = 0; n < count; n += 1) {
    if (at + 2 > u8.byteLength) {
      return { ok: false, ticks, skipped, error: `the frame ended before packet ${n + 1} of ${count}` };
    }
    const len = view.getInt16(at, false);
    at += 2;
    // A length that runs past the frame is truncation, not a short packet to be read anyway.
    if (len <= 0 || at + len > u8.byteLength) {
      return { ok: false, ticks, skipped, error: `packet ${n + 1} claims ${len} bytes past the end of the frame` };
    }
    // Every recognised layout starts with a 4-byte token; anything shorter cannot be one.
    const p = len >= 4 ? parsePacket(view, at, len) : { kind: 'unknown', length: len };
    if (p.kind === 'tick') ticks.push(p); else skipped += 1;
    at += len;
  }
  return { ok: true, ticks, skipped };
}

/**
 * Parse one TEXT frame.
 *
 * INBOUND FRAMES ARE DATA, NEVER INSTRUCTIONS (Section 214.3). Only `error` and `message` are
 * surfaced, as plain strings with a length cap; an `order` postback is ignored because Rāma places
 * no orders; anything else is ignored. Nothing this returns is a command, and nothing that reads it
 * may treat it as one.
 *
 * @returns {{ type: 'error'|'message'|'ignored', text?: string }}
 */
function parseText(raw) {
  let data;
  try { data = JSON.parse(String(raw)); } catch { return { type: 'ignored' }; }
  if (!data || typeof data !== 'object') return { type: 'ignored' };
  if (data.type !== 'error' && data.type !== 'message') return { type: 'ignored' };
  const text = typeof data.data === 'string' ? data.data : JSON.stringify(data.data ?? '');
  return { type: data.type, text: text.slice(0, 300) };
}

module.exports = {
  parseFrame, parseText, parsePacket, segmentOf, divisorFor,
  SEGMENT, CURRENCY_SEGMENTS, LENGTHS, MAX_PACKETS,
};
