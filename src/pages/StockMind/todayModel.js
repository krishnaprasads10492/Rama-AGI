/**
 * todayModel.js — StockMind's TODAY workspace in words (Section 240).
 *
 * TODAY answers what master opens StockMind to learn: how the day stands against its goal (master: "A MIN
 * PROFIT OF 2K after deducting the charges etc should be the goal for the day"), what needs him, and how
 * his kept strategies are. A setup problem is said once, here, with the act that fixes it (238.3).
 *
 * THE DAY IS THE ENGINE'S ARITHMETIC. Kite's trades for the session go to `/trades/day`, which prices
 * every fill with the one cost table and reads the net against the goal and the loss limit. This module
 * only lays the reply out; it never adds, subtracts or judges a figure of its own.
 *
 * A GOAL NOT YET MET IS NEVER A REASON TO ADD RISK (237, 227.4). No sentence here invites a trade, and
 * the words buy, sell and order do not appear.
 *
 * PURE: replies in, views out. Shared with `evolveModel.js` (the kept strategies) and
 * `kiteAccountModel.js` (money), so a strategy or a rupee reads the same on every workspace.
 */
import { istParts } from './marketClock.js';
import { rupees } from './kiteAccountModel.js';
import { bookEntryView } from './evolveModel.js';

export const MAX_STRATEGY_ROWS = 5;
export const MAX_ATTENTION_ROWS = 3;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** The trading session's date as the exchange reads it, or null when the clock cannot be read. */
export function sessionDay(now = new Date()) {
  const p = istParts(now);
  return p ? p.ymd : null;
}

// ─── The day against the goal ────────────────────────────────────────────────

/** Why the day cannot be read yet, as the one sentence the card shows; null when it can. */
export function whyNoDay({ allowed, inBridge, account, canView }) {
  if (!inBridge) return 'The day is read in the Rāma desktop app.';
  if (!canView) return 'Your account cannot read StockMind.';
  if (!allowed) return 'The day is read from your Zerodha trades, which this account cannot open.';
  if (!account) return 'The day is read from your Zerodha trades. Connect Zerodha above first.';
  if (!account.session || account.session.state !== 'live') return 'The day is read from your Zerodha trades. Log in above to read it.';
  return null;
}

/**
 * The request for the day reading, from Kite's trades and funds replies, or the one reason it cannot be
 * made. Capital is Kite's equity net (D-d); without it the goal's implied return is said to be unknown.
 */
export function dayRequest({ trades, funds, day }) {
  if (!day) return { ok: false, reason: 'The session date could not be read from the clock.' };
  if (!Array.isArray(trades)) return { ok: false, reason: 'Kite did not return a list of trades.' };
  const net = Number(funds && funds.equity && funds.equity.net);
  return { ok: true, body: { fills: trades, day, capital: Number.isFinite(net) && net > 0 ? net : null } };
}

const DAY_TONE = { 'goal-met': 'good', 'loss-limit': 'bad', 'in-progress': 'muted', 'no-trades': 'muted' };

/**
 * The engine's day reading as the card shows it.
 *
 * `position` is where the net sits between the loss limit (0) and the goal (1), clamped, for the one bar
 * on the card; `zeroAt` is where nothing made or lost sits on that bar. Both are layout, not judgement.
 */
export function dayView(reply) {
  const r = reply && typeof reply === 'object' ? reply : null;
  const d = r && r.day && typeof r.day === 'object' ? r.day : null;
  if (!r || r.ok === false || !d || !DAY_TONE[d.status]) {
    const why = (r && (r.reason || r.error)) || 'the engine sent no reading';
    return { ok: false, text: `The day could not be read: ${why}.` };
  }
  const net = finite(d.net) ? d.net : 0;
  const goal = finite(d.goal) && d.goal > 0 ? d.goal : null;
  const limit = finite(d.lossLimit) && d.lossLimit > 0 ? d.lossLimit : null;
  const fills = finite(r.fills) ? r.fills : 0;
  const open = Object.entries(d.open && typeof d.open === 'object' ? d.open : {})
    .filter(([, q]) => finite(q) && q !== 0)
    .map(([s, q]) => `${s} ${q > 0 ? '+' : '−'}${Math.abs(q)}`);
  const details = [
    typeof r.scope === 'string' ? r.scope : null,
    typeof d.goalBasis === 'string' ? `${d.goalBasis}.` : null,
    r.refusedFills > 0 ? `${r.refusedFills} Kite ${r.refusedFills === 1 ? 'row' : 'rows'} could not be read and ${r.refusedFills === 1 ? 'is' : 'are'} not counted.` : null,
    r.otherDays > 0 ? `${r.otherDays} ${r.otherDays === 1 ? 'fill is' : 'fills are'} from another day and not counted.` : null,
  ].filter(Boolean);
  return {
    ok: true,
    status: d.status,
    tone: d.status === 'in-progress' && net < 0 ? 'warn' : DAY_TONE[d.status],
    headline: typeof d.counsel === 'string' ? d.counsel : '',
    net: rupees(net),
    figures: d.status === 'no-trades'
      ? null
      : `${rupees(d.realised)} realised, less ${rupees(d.charges)} in charges, from ${fills} ${fills === 1 ? 'fill' : 'fills'}.`,
    goalLine: goal && limit ? `Goal ${rupees(goal, { decimals: 0 })} after charges · loss limit ${rupees(limit, { decimals: 0 })}` : null,
    position: goal && limit ? Math.min(1, Math.max(0, (net + limit) / (goal + limit))) : null,
    zeroAt: goal && limit ? limit / (goal + limit) : null,
    openLine: open.length
      ? `Not paired today, so not in the figure: ${open.join(', ')}. Each is a position still open, or one opened before today.`
      : null,
    details,
  };
}

// ─── What needs master ───────────────────────────────────────────────────────

/** The engine is the one setup problem Today names itself; the Zerodha one is the banner's. */
export function engineLine(engine) {
  if (!engine || !engine.error) return null;
  return {
    text: 'The engine is not running, so the day, your strategies and their signals cannot be read. SETUP shows why and starts it.',
    actionLabel: 'OPEN SETUP',
  };
}

/** The alerts that may be acted on (Section 75), the first few, with where the rest are. */
export function attentionView(reply) {
  const list = (reply && Array.isArray(reply.alerts) ? reply.alerts : []).filter((a) => a && a.actionable);
  if (list.length === 0) return null;
  return {
    title: `NEEDS YOUR ATTENTION (${list.length})`,
    rows: list.slice(0, MAX_ATTENTION_ROWS).map((a, i) => ({
      key: `${a.kind || 'alert'}-${i}`,
      severity: a.severity || null,
      action: typeof a.action === 'string' ? a.action : '',
      text: [a.headline, a.evidence].filter((x) => typeof x === 'string' && x).join(' · '),
    })),
    more: list.length > MAX_ATTENTION_ROWS ? `${list.length - MAX_ATTENTION_ROWS} more under TRADES.` : null,
  };
}

// ─── The kept strategies ─────────────────────────────────────────────────────

const HEALTH_ORDER = { sick: 0, watch: 1, unread: 2, healthy: 3 };
const HEALTH_WORD = { sick: 'sick', watch: 'weakening', unread: 'not yet measured', healthy: 'healthy' };
const SIGNAL_ORDER = { 'conditions-met': 0, 'in-trade': 1 };

/**
 * The kept strategies, the ones that need master first: sick, then weakening, then the rest; within a
 * health, a rule whose conditions are met before one in a trade before one that is flat. Each row is the
 * book's own view (`bookEntryView`), so Today and STRATEGIES cannot describe one strategy two ways.
 */
export function strategiesToday(book, signalsById) {
  const kept = (book && Array.isArray(book.strategies) ? book.strategies : []).filter((e) => e && e.status !== 'retired');
  if (kept.length === 0) {
    return { empty: true, summary: 'No kept strategies yet. Evolve some under STRATEGIES and keep the ones you want Rāma to follow.', rows: [], more: null };
  }
  const views = kept.map((e) => bookEntryView(e, (signalsById || {})[e.id]));
  const counts = {};
  for (const v of views) counts[v.health.status] = (counts[v.health.status] || 0) + 1;
  const parts = Object.keys(HEALTH_ORDER).filter((k) => counts[k]).map((k) => `${counts[k]} ${HEALTH_WORD[k]}`);
  const rank = (v) => (HEALTH_ORDER[v.health.status] ?? 2) * 10 + (SIGNAL_ORDER[v.signal.state] ?? 2);
  const rows = views.slice().sort((a, b) => rank(a) - rank(b)).slice(0, MAX_STRATEGY_ROWS).map((v) => ({
    id: v.id,
    name: v.name,
    where: v.where,
    health: v.health.label,
    healthTone: v.health.tone,
    says: v.signal.label,
    saysText: v.signal.text,
    stale: v.signal.stale,
    why: v.health.lines[0] || null,
  }));
  return {
    empty: false,
    summary: `${views.length} kept ${views.length === 1 ? 'strategy' : 'strategies'}: ${parts.join(', ')}.`,
    rows,
    more: views.length > MAX_STRATEGY_ROWS ? `${views.length - MAX_STRATEGY_ROWS} more under STRATEGIES → EVOLVE.` : null,
  };
}
