/**
 * lessonMemory.cjs — the durable home of the antibody repertoire (Section 221).
 *
 * This is the THIN seam between the pure merge logic (`lessonLibrary.cjs`, which requires nothing and
 * stays pure) and the encrypted data store (`dataStore.cjs`). Keeping them apart matters: the library
 * can be tested without a vault or a disk, and this module can be tested with an injected fake store.
 *
 * The repertoire lives in the `lessons` store domain, which is the reason it is PORTABLE (Section
 * 221): a domain is encrypted at rest, re-keyed with the vault on a passcode change (I14), and
 * captured by a Matsya snapshot because `data/lessons.enc` is classified as ciphertext — so anything
 * remembered here rides Road 2 to a new machine with no new backup rule. It holds NO secret: only a
 * threat's identity, the recommended detection signal, timestamps and a count.
 *
 * Nothing drives this live yet — the producer is the (gated) deception auto-trigger. This is the
 * durable store standing ready, exactly as the deception core preceded its wiring.
 */

'use strict';

const lessonLibrary = require('./lessonLibrary.cjs');

const DOMAIN = 'lessons';
const KEY = 'entries';

// The store is injectable so the suite can drive this with no vault and no disk. Defaults to the real
// data store, loaded lazily so requiring this module never forces the store to load.
let injected = null;
function useStore(s) { injected = s || null; }
function store() {
  if (injected) return injected;
  return require('../dataStore.cjs');
}

/** The current repertoire as a plain array, or empty if the domain has nothing yet. */
function all() {
  const entries = store().get(DOMAIN, KEY);
  return Array.isArray(entries) ? entries : [];
}

/**
 * Fold one lesson into the repertoire AND persist it. Returns the new repertoire. The merge is the
 * pure `lessonLibrary.learn`; this only reads the domain, delegates, and writes it back.
 *
 * @param {{recognised?:string, becomesSignal?:string, at?:string}} lesson  from assimilate()/respondPlan()
 * @param {{max?:number}} [opts]
 * @returns {Array<object>} the new repertoire
 */
function remember(lesson, opts = {}) {
  const next = lessonLibrary.learn(all(), lesson, opts);
  store().set(DOMAIN, KEY, next);
  return next;
}

/** What is known about a threat identity, or null. So realisation is earlier next time. */
function recall(recognised) {
  return lessonLibrary.recall(all(), recognised);
}

/** Whether this threat has been seen before. */
function isKnown(recognised) {
  return lessonLibrary.isKnown(all(), recognised);
}

/** One report line per remembered threat, for a later SecurityPanel or --diagnose surface. */
function report() {
  return lessonLibrary.summarise(all());
}

module.exports = { DOMAIN, KEY, useStore, all, remember, recall, isKnown, report };
