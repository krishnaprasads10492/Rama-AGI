/**
 * lessonLibrary.cjs — the antibody repertoire (Section 220, membrane doctrine 217.2). PURE.
 *
 * This module `require`s NOTHING, so it holds no connection to a store, a network or the filesystem;
 * `verifyLessonLibrary` asserts the source carries no `require`. It is detect-and-learn, never act,
 * so I6 is not engaged.
 *
 * `astraDoctrine.assimilate` and `deception.respondPlan` already turn an incident into a lesson whose
 * point is a NEW DETECTION SIGNAL — but each lesson evaporates, so the same threat is realised no
 * sooner the second time. This folds lessons into a growing library so that repeated exposure
 * STRENGTHENS a signal (a threat seen many times is known faster and more confidently), which is
 * exactly what "keeping experience and wisdom for future" means.
 *
 * IT STORES NO SECRET. A library entry carries only the threat's identity (`recognised`), the
 * recommended signal (`becomesSignal`), timestamps and a count — never a credential and never an
 * attacker payload.
 */

'use strict';

const DEFAULT_MAX = 200;

/** A stable key for a threat's identity — trimmed, lower-cased, never empty. */
function keyOf(recognised) {
  const s = (typeof recognised === 'string' ? recognised : '').trim().toLowerCase();
  return s || 'unspecified';
}

/** A library as it arrives from a caller may be anything; reduce it to the entries we trust. */
function sane(library) {
  if (!Array.isArray(library)) return [];
  return library.filter((e) => e && typeof e === 'object' && typeof e.recognised === 'string');
}

/** Order most-recently-seen first; ties broken by the more-often-seen, then by key for stability. */
function order(a, b) {
  const la = a.lastSeen || '';
  const lb = b.lastSeen || '';
  if (la !== lb) return la < lb ? 1 : -1;
  if (a.timesSeen !== b.timesSeen) return b.timesSeen - a.timesSeen;
  return a.recognised < b.recognised ? -1 : (a.recognised > b.recognised ? 1 : 0);
}

/**
 * Fold a lesson into the library. An existing threat identity ACCRETES (its count grows, its
 * lastSeen refreshes, its firstSeen is kept); a new identity becomes a new entry. The result is
 * bounded and ordered, and is a fresh frozen array — the input is never mutated.
 *
 * @param {Array<object>} library  the current repertoire
 * @param {{recognised?:string, becomesSignal?:string, at?:string}} lesson  from assimilate()/respondPlan()
 * @param {{max?:number}} [opts]
 * @returns {Array<object>} the new repertoire
 */
function learn(library, lesson = {}, opts = {}) {
  const max = Number.isInteger(opts.max) && opts.max > 0 ? opts.max : DEFAULT_MAX;
  const key = keyOf(lesson.recognised);
  const at = typeof lesson.at === 'string' && lesson.at ? lesson.at : null;
  const signal = typeof lesson.becomesSignal === 'string' && lesson.becomesSignal
    ? lesson.becomesSignal
    : `Add a detection signal for "${key}" so realisation is earlier next time.`;

  const entries = sane(library).map((e) => ({
    recognised: e.recognised,
    signal: typeof e.signal === 'string' ? e.signal : '',
    firstSeen: e.firstSeen || null,
    lastSeen: e.lastSeen || null,
    timesSeen: Number.isInteger(e.timesSeen) && e.timesSeen > 0 ? e.timesSeen : 1,
  }));

  const existing = entries.find((e) => keyOf(e.recognised) === key);
  if (existing) {
    existing.timesSeen += 1;
    existing.lastSeen = at || existing.lastSeen;
    existing.signal = signal || existing.signal;
    if (!existing.firstSeen) existing.firstSeen = at;
  } else {
    entries.push({ recognised: key, signal, firstSeen: at, lastSeen: at, timesSeen: 1 });
  }

  entries.sort(order);
  const capped = entries.slice(0, max).map((e) => Object.freeze({ ...e }));
  return Object.freeze(capped);
}

/** What the library knows about a threat identity, or null if it has never been seen. */
function recall(library, recognised) {
  const key = keyOf(recognised);
  const hit = sane(library).find((e) => keyOf(e.recognised) === key);
  return hit ? Object.freeze({ ...hit }) : null;
}

/** Whether this threat has been seen before — so realisation can be earlier and more confident. */
function isKnown(library, recognised) {
  return recall(library, recognised) !== null;
}

/** One report line per entry, for a later SecurityPanel or --diagnose surface. Never a secret. */
function summarise(library) {
  return sane(library)
    .slice()
    .sort(order)
    .map((e) => `${e.recognised} — seen ${e.timesSeen}× (first ${e.firstSeen || 'unknown'}, last ${e.lastSeen || 'unknown'})`);
}

module.exports = { DEFAULT_MAX, learn, recall, isKnown, summarise };
