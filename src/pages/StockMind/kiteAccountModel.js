/**
 * kiteAccountModel.js — shaping Kite's account replies for display (spec Section 213).
 *
 * PURE, AND SEPARATE FROM THE COMPONENT for the reason Section 203.3 gives: the judgements worth
 * testing should live where a suite can call them. Everything here takes a vendor reply and returns
 * something renderable; nothing here fetches, and nothing here decides what may be read — that is
 * `kiteClient`'s allowlist and mutation guard.
 */

/** The six reads, in the order a person would want to see them. `key` is what the bridge accepts. */
export const ACCOUNT_TABS = Object.freeze([
  Object.freeze({ key: 'funds', label: 'FUNDS' }),
  Object.freeze({ key: 'holdings', label: 'HOLDINGS' }),
  Object.freeze({ key: 'positions', label: 'POSITIONS' }),
  Object.freeze({ key: 'orders', label: 'ORDERS' }),
  Object.freeze({ key: 'trades', label: 'TRADES' }),
  Object.freeze({ key: 'profile', label: 'PROFILE' }),
]);

export const TAB_KEYS = Object.freeze(ACCOUNT_TABS.map((t) => t.key));

/** Is this a key the bridge will accept? Guards a stale saved tab, not security. */
export const isAccountKey = (k) => TAB_KEYS.includes(String(k));

/**
 * A number, or null when there is no number.
 *
 * THE FIRST VERSION WAS `Number.isFinite(Number(v)) ? Number(v) : null`, AND IT WAS WRONG IN THE
 * WORST WAY FOR THIS SCREEN. `Number(null)` and `Number('')` are both `0`, so a holding whose
 * `last_price` was missing — a fresh listing, a suspended scrip, a T+1 row — got a price of zero, a
 * value of zero, and a P&L of MINUS ONE HUNDRED PERCENT. The suite caught it on its first run. Null,
 * undefined, empty and blank strings are now absence, explicitly, before any coercion happens.
 */
const num = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Indian-format money. `null` becomes an em dash rather than `0`, because a missing figure and a
 * zero balance are different facts and showing one as the other is the kind of quiet lie this
 * project keeps finding.
 */
export function rupees(v, { decimals = 2 } = {}) {
  const n = num(v);
  if (n === null) return '—';
  const neg = n < 0;
  const [whole, frac] = Math.abs(n).toFixed(decimals).split('.');
  // Indian grouping: last three digits, then pairs.
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${neg ? '-' : ''}₹${grouped}${decimals > 0 ? `.${frac}` : ''}`;
}

/** A signed percentage, or an em dash. */
export function pct(v) {
  const n = num(v);
  if (n === null) return '—';
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
}

/** 'good' above zero, 'bad' below, 'muted' at zero or unknown — for colouring a P&L figure. */
export function tone(v) {
  const n = num(v);
  if (n === null || n === 0) return 'muted';
  return n > 0 ? 'good' : 'bad';
}

/**
 * Funds: the two segments, each with the figures worth seeing.
 *
 * `GET /user/margins` returns `{ equity, commodity }`. A segment the account does not have comes
 * back with `enabled: false`, which is reported rather than hidden — "you have no commodity segment"
 * is a different statement from "your commodity balance is zero".
 */
export function fundRows(data) {
  const out = [];
  for (const seg of ['equity', 'commodity']) {
    const s = data && data[seg];
    if (!s) continue;
    out.push({
      segment: seg,
      enabled: s.enabled !== false,
      net: num(s.net),
      cash: num(s.available && s.available.cash),
      opening: num(s.available && s.available.opening_balance),
      live: num(s.available && s.available.live_balance),
      collateral: num(s.available && s.available.collateral),
      used: num(s.utilised && s.utilised.debits),
      m2mRealised: num(s.utilised && s.utilised.m2m_realised),
      m2mUnrealised: num(s.utilised && s.utilised.m2m_unrealised),
    });
  }
  return out;
}

/**
 * Holdings, with the one derived figure a person actually looks for.
 *
 * Kite gives `average_price`, `last_price` and `quantity`; the unrealised P&L and its percentage are
 * computed here rather than trusted from `pnl`, because the vendor's field is occasionally absent on
 * T+1 rows and a missing number must not render as a confident zero.
 */
export function holdingRows(data) {
  const rows = Array.isArray(data) ? data : [];
  return rows.map((h) => {
    const qty = num(h.quantity) ?? 0;
    const avg = num(h.average_price);
    const ltp = num(h.last_price);
    const invested = avg === null ? null : avg * qty;
    const value = ltp === null ? null : ltp * qty;
    const pnl = invested === null || value === null ? null : value - invested;
    return {
      symbol: String(h.tradingsymbol || ''),
      exchange: String(h.exchange || ''),
      qty,
      avg,
      ltp,
      invested,
      value,
      pnl,
      pnlPct: pnl === null || !invested ? null : (pnl / invested) * 100,
      dayChangePct: num(h.day_change_percentage),
    };
  });
}

/** Totals across holdings. Returns nulls rather than zeros when nothing could be computed. */
export function holdingTotals(rows) {
  const usable = rows.filter((r) => r.invested !== null && r.value !== null);
  if (usable.length === 0) return { invested: null, value: null, pnl: null, pnlPct: null, counted: 0 };
  const invested = usable.reduce((a, r) => a + r.invested, 0);
  const value = usable.reduce((a, r) => a + r.value, 0);
  const pnl = value - invested;
  return {
    invested, value, pnl,
    pnlPct: invested ? (pnl / invested) * 100 : null,
    // REPORTED, so a partial total cannot read as a complete one.
    counted: usable.length,
    skipped: rows.length - usable.length,
  };
}

/** Positions: `GET /portfolio/positions` returns `{ net, day }`. `net` is what a person means. */
export function positionRows(data) {
  const rows = (data && Array.isArray(data.net) ? data.net : Array.isArray(data) ? data : []);
  return rows.map((p) => ({
    symbol: String(p.tradingsymbol || ''),
    exchange: String(p.exchange || ''),
    product: String(p.product || ''),
    qty: num(p.quantity) ?? 0,
    avg: num(p.average_price),
    ltp: num(p.last_price),
    pnl: num(p.pnl),
    m2m: num(p.m2m),
  }));
}

/** The order book, newest first. `status` is the vendor's own word, never reinterpreted. */
export function orderRows(data) {
  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((o) => ({
      orderId: String(o.order_id || ''),
      time: String(o.order_timestamp || '').slice(0, 19),
      symbol: String(o.tradingsymbol || ''),
      exchange: String(o.exchange || ''),
      side: String(o.transaction_type || ''),
      type: String(o.order_type || ''),
      product: String(o.product || ''),
      qty: num(o.quantity) ?? 0,
      filled: num(o.filled_quantity) ?? 0,
      price: num(o.price),
      avgPrice: num(o.average_price),
      status: String(o.status || ''),
      // Carried verbatim: a rejection reason paraphrased is a rejection reason lost.
      message: String(o.status_message || o.status_message_raw || '').slice(0, 300),
    }))
    .sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

/** Executed trades, newest first. */
export function tradeRows(data) {
  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((t) => ({
      tradeId: String(t.trade_id || ''),
      orderId: String(t.order_id || ''),
      time: String(t.fill_timestamp || t.exchange_timestamp || '').slice(0, 19),
      symbol: String(t.tradingsymbol || ''),
      exchange: String(t.exchange || ''),
      side: String(t.transaction_type || ''),
      product: String(t.product || ''),
      qty: num(t.quantity) ?? 0,
      price: num(t.average_price),
    }))
    .sort((a, b) => String(b.time).localeCompare(String(a.time)));
}

/**
 * Profile, reduced to what is safe and useful to show.
 *
 * NO TOKEN FIELD IS CARRIED. `GET /user/profile` does not return tokens, but the token exchange
 * reply shares much of this shape, so an explicit allowlist of fields here means a future caller
 * passing the wrong object cannot put an access token on screen.
 */
export function profileRow(data) {
  const d = data || {};
  return {
    userId: String(d.user_id || ''),
    name: String(d.user_name || ''),
    email: String(d.email || ''),
    broker: String(d.broker || ''),
    userType: String(d.user_type || ''),
    exchanges: Array.isArray(d.exchanges) ? d.exchanges.join(', ') : '',
    products: Array.isArray(d.products) ? d.products.join(', ') : '',
    orderTypes: Array.isArray(d.order_types) ? d.order_types.join(', ') : '',
  };
}

/** One entry point, so the component does not carry a switch. */
export function shape(what, data) {
  switch (what) {
    case 'funds': return { kind: 'funds', rows: fundRows(data) };
    case 'holdings': {
      const rows = holdingRows(data);
      return { kind: 'holdings', rows, totals: holdingTotals(rows) };
    }
    case 'positions': return { kind: 'positions', rows: positionRows(data) };
    case 'orders': return { kind: 'orders', rows: orderRows(data) };
    case 'trades': return { kind: 'trades', rows: tradeRows(data) };
    case 'profile': return { kind: 'profile', row: profileRow(data) };
    default: return { kind: 'unknown', rows: [] };
  }
}

/**
 * What to say when there is nothing to show — distinguishing "nothing here" from "not asked yet".
 * An empty holdings list is a real answer; it is not an error and must not read as one.
 */
export function emptyNote(what) {
  switch (what) {
    case 'holdings': return 'No holdings. Nothing is held in the demat account.';
    case 'positions': return 'No open positions today.';
    case 'orders': return 'No orders today. The order book covers the current trading day only.';
    case 'trades': return 'No executed trades today.';
    case 'funds': return 'Kite returned no fund segments.';
    default: return 'Nothing to show.';
  }
}
