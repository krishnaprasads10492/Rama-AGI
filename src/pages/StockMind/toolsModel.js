/**
 * toolsModel.js — StockMind's instrument bar and TOOLS drawer, in words (Section 241).
 *
 * Master: "keep things in UI unclustered and un congested." The request form was one card of three
 * numbered groups and fourteen controls, above every chart. What changes on nearly every visit is the
 * instrument, so the instrument stays in view with its live price and the one primary act. Money, data
 * and news move into TOOLS, a drawer beside the content, closed by default (238.3), so the chart gets
 * the width. Nothing is removed (I11).
 *
 * WHAT IS IN EFFECT STAYS VISIBLE. A closed drawer must not hide the money a signal will be sized
 * against, so the bar carries one line saying it, and the line says what is missing when nothing is.
 *
 * PURE: no React, so the suite reads the same words the page shows.
 */

export const TOOLS_OPEN_BY_DEFAULT = false;

export const TOOLS_LABEL = Object.freeze({ closed: '⚙ TOOLS', open: '✕ CLOSE TOOLS' });

export const TOOLS_HINT = 'Money, data and news for this instrument. The drawer sits beside the content, so the chart narrows while it is open and widens when it closes.';

/** The drawer's sections, in order. The words are the headings the page shows. */
export const TOOLS_SECTIONS = Object.freeze([
  Object.freeze({ id: 'money', label: 'MONEY', hint: 'What a signal is sized against' }),
  Object.freeze({ id: 'data', label: 'DATA FOR THIS CHART', hint: 'Where the candles come from, and whether they are kept' }),
  Object.freeze({ id: 'news', label: 'NEWS', hint: 'Headlines for this instrument, shown under STRATEGIES → WHY' }),
]);

const amount = (v) => (typeof v === 'number' && Number.isFinite(v)
  ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : null);

/**
 * The one line beside TOOLS: the money in effect, or what is missing.
 * @param {object} budget `riskBudget(...)` from positionMath.js
 */
export function toolsSummary(budget) {
  const b = budget && typeof budget === 'object' ? budget : {};
  if (!b.ok) return { tone: 'warn', text: b.reason || 'Set the capital and the risk in TOOLS.' };
  const at = amount(b.amount);
  const cap = amount(b.capital);
  if (at === null || cap === null || !(typeof b.pct === 'number' && Number.isFinite(b.pct))) {
    return { tone: 'warn', text: 'Set the capital and the risk in TOOLS.' };
  }
  return { tone: 'muted', text: `${at} at risk: ${b.pct}% of ${cap}` };
}
