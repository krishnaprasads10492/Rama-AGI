/**
 * kiteLiveModel.js — what the LIVE control shows and when it may start (spec Section 214).
 *
 * PURE. The component asks this what to say; nothing here touches the bridge. Formatting reuses the
 * account panel's money helpers so a price reads the same in both places, dash-for-missing included.
 */
import { rupees, pct, tone } from './kiteAccountModel.js';

/** The ticker's own states, and the words a person reads for each. */
export const STATE_LABEL = Object.freeze({
  idle: 'OFF',
  connecting: 'CONNECTING…',
  live: 'LIVE',
  reconnecting: 'RECONNECTING…',
  stopped: 'STOPPED',
});

/** Why LIVE cannot start right now, or null when it can. Mirrors whyCannotKiteFetch. */
export function whyCannotGoLive({ account, symbol, busy }) {
  if (busy) return 'Starting…';
  if (!account) return 'Add a Zerodha account in Models → Broker accounts first.';
  if (!account.session || account.session.state !== 'live') return 'Log in to Kite first — live prices need a session.';
  if (!symbol || !String(symbol).trim()) return 'Choose an instrument first.';
  return null;
}

/**
 * The one line the control shows for a tick.
 *
 * `null` in, dashes out: a live price that has not arrived yet must not read as ₹0.00.
 */
export function liveLine(tick) {
  if (!tick) return { price: '—', change: '—', tone: 'muted' };
  return { price: rupees(tick.lastPrice), change: pct(tick.changePct), tone: tone(tick.changePct) };
}

/** Is this tick about the instrument on screen? Matched on the resolved key, never on a guess. */
export function isFor(tick, symbol, exchange) {
  if (!tick || !tick.key) return false;
  return tick.key === `${String(exchange || 'NSE').toUpperCase()}:${String(symbol || '').toUpperCase()}`;
}

/** How stale the last frame is, for the tooltip. Null when nothing has arrived. */
export function ageText(lastFrameAt, now = Date.now()) {
  if (!lastFrameAt) return null;
  const s = Math.max(0, Math.round((now - lastFrameAt) / 1000));
  return s < 2 ? 'just now' : `${s}s ago`;
}
