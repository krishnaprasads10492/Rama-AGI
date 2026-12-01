'use strict';

/**
 * matsyaSetup.cjs — generate the recovery phrase in-app, and enable automatic backups (spec Section 215)
 *
 * WHAT THIS DECIDES, AND WHAT IT NEVER HOLDS. It decides whether a phrase may be generated, whether
 * a typed phrase is the one shown, and whether a typed phrase is the one on record. It returns what
 * should be WRITTEN — a record text and a wrapped key — and writes nothing itself; the IPC module
 * does the disk. It never keeps the secret: `begin` destroys it before returning, and `finish`
 * recovers it from what master TYPES BACK, which is the whole design of Section 215.2.
 *
 * WHY TYPING IT BACK IS THE MECHANISM, NOT A CONFIRMATION DIALOG. The paper is the only copy that
 * matters. Making master type the phrase back from the paper proves the paper is right AT THE ONLY
 * MOMENT CATCHING A MISTAKE IS FREE — before any snapshot depends on it — and it supplies the secret,
 * so nothing has to hold it in memory between "here is your phrase" and "it is written down".
 *
 * Everything external is injected: the generator, the clock, the cipher. The cipher has NO DEFAULT,
 * for the reason 193 and 205.5 give: this module must not be able to acquire a key of its own.
 */

const mk = require('./matsyaKey.cjs');
const recMod = require('./matsyaPhraseRecord.cjs');
const keyStore = require('./matsyaKeyStore.cjs');

/** How long a shown phrase may wait to be typed back. Long enough to write carefully on paper. */
const PENDING_TTL_MS = 15 * 60 * 1000;
/** Typos are expected; endless guessing is not a use case. After this, generate again. */
const MAX_ATTEMPTS = 5;

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

const LOCKED = 'Rāma is locked. Unlock it first — the backup key is protected with the same '
  + 'passcode as everything else, so it can only be set up while that is open.';

/**
 * Step 1: generate a phrase to show once.
 *
 * @param {object} d
 * @param {object|null} d.record   readRecord() result for the existing phrase record
 * @param {boolean} d.unlocked
 * @param {Function} [d.generate]  injected generator; defaults to matsyaKey.generatePhrase
 * @param {Function} [d.now]
 * @returns {{ok:true, phrase:string, fingerprint:string, pending:object} | {ok:false, error:string}}
 */
function begin({ record = null, unlocked = false, generate = mk.generatePhrase, now = Date.now } = {}) {
  if (unlocked !== true) return fail(LOCKED);
  // NEVER A SECOND PHRASE FROM HERE (215.3). judgeNew allows only an absent record without the
  // explicit confirmation flag, and this module never passes that flag: replacing a phrase orphans
  // every snapshot made with the old one, and that act stays on the CLI behind its own flag.
  const judged = recMod.judgeNew(record, { confirmed: false });
  if (!judged.allow) {
    return fail(record && record.error
      ? judged.reason
      : 'A recovery phrase already exists. Use "Enable automatic backups" and type that phrase instead. '
        + 'Replacing it would make every backup taken with it unopenable.', { existing: true });
  }
  const g = generate();
  if (!g || typeof g.phrase !== 'string' || typeof g.fingerprint !== 'string' || !Buffer.isBuffer(g.secret)) {
    return fail('The phrase could not be generated.');
  }
  // DESTROYED HERE. The phrase travels to the window once; the secret is not kept anywhere.
  g.secret.fill(0);
  return {
    ok: true,
    phrase: g.phrase,
    fingerprint: g.fingerprint,
    pending: { fingerprint: g.fingerprint, expiresAt: now() + PENDING_TTL_MS, attempts: 0 },
  };
}

/**
 * Wrap a recovered secret with the injected cipher, then destroy the plaintext copy.
 * @returns {object} the key record matsyaKeyStore.wrap produces
 */
function wrapAndForget(secret, fingerprint, encrypt, now) {
  try {
    return keyStore.wrap({ secret, fingerprint, encrypt, now: () => new Date(now()).toISOString() });
  } finally {
    secret.fill(0);
  }
}

/**
 * Step 2: master typed the phrase back from his paper.
 *
 * @param {object} d
 * @param {string} d.typed
 * @param {object|null} d.pending    from begin(); the caller must store it and pass it back
 * @param {object|null} d.record     the record as it is NOW, re-read, in case the CLI ran meanwhile
 * @param {boolean} d.unlocked
 * @param {Function} d.encrypt       the vault's own cipher; no default
 * @returns {{ok:true, recordText:string, keyRecord:object, fingerprint:string, pending:null}
 *         | {ok:false, error:string, pending:object|null}}
 *
 * `pending` in the reply is what the caller must store next: the same object with one more attempt
 * counted, or null when it is spent. Returned rather than mutated, so the caller owns the state.
 */
function finish({ typed, pending = null, record = null, unlocked = false, encrypt, now = Date.now } = {}) {
  if (typeof encrypt !== 'function') throw new Error('matsyaSetup: encrypt is required — this module will not acquire a cipher');
  if (unlocked !== true) return fail(LOCKED, { pending });
  if (!pending || typeof pending.fingerprint !== 'string') {
    return fail('No phrase is waiting to be confirmed. Press "Generate" first.', { pending: null });
  }
  if (now() > pending.expiresAt) {
    return fail('That phrase expired before it was typed back (15 minutes). Nothing was saved — '
      + 'generate a new one, and destroy the paper with the old one.', { pending: null });
  }
  // The CLI could have recorded a phrase in the meantime. Writing over it would orphan its snapshots.
  if (record && record.present === true) {
    return fail('A recovery phrase was recorded while this one was waiting, so this one was not saved. '
      + 'Destroy the paper with this phrase.', { pending: null });
  }

  const parsed = mk.parsePhrase(typed);
  const attempts = (pending.attempts || 0) + 1;
  const next = attempts >= MAX_ATTEMPTS ? null : { ...pending, attempts };
  if (!parsed.ok) {
    return fail(`${parsed.error}. Check the paper and try again.${next ? '' : ' Too many attempts — generate a new phrase.'}`,
      { pending: next });
  }
  const fp = mk.fingerprint(parsed.secret);
  if (fp !== pending.fingerprint) {
    parsed.secret.fill(0);
    // WHICH phrase it is, if any, is not said: only that it is not the one shown.
    return fail(`That is a valid phrase but not the one shown. Check the paper — every group matters.${next ? '' : ' Too many attempts — generate a new phrase.'}`,
      { pending: next });
  }

  const keyRecord = wrapAndForget(parsed.secret, fp, encrypt, now);
  return { ok: true, recordText: recMod.recordText(fp, () => new Date(now()).toISOString()), keyRecord, fingerprint: fp, pending: null };
}

/**
 * Enable automatic backups with a phrase that is ALREADY on record (from the CLI, or a setup that
 * stopped between writing the record and writing the key).
 *
 * @returns {{ok:true, keyRecord:object, fingerprint:string} | {ok:false, error:string}}
 */
function enable({ typed, record = null, unlocked = false, encrypt, now = Date.now } = {}) {
  if (typeof encrypt !== 'function') throw new Error('matsyaSetup: encrypt is required — this module will not acquire a cipher');
  if (unlocked !== true) return fail(LOCKED);
  if (!record || record.present !== true) return fail('There is no recovery phrase on record yet. Generate one first.');
  if (record.error) return fail(`The phrase record cannot be read (${record.error}), so nothing can be checked against it.`);

  const parsed = mk.parsePhrase(typed);
  if (!parsed.ok) return fail(`${parsed.error}. Check the paper and try again.`);
  const fp = mk.fingerprint(parsed.secret);
  const verdict = recMod.compare(record, fp);
  if (verdict.status !== 'match') {
    parsed.secret.fill(0);
    return fail(verdict.message);
  }
  return { ok: true, keyRecord: wrapAndForget(parsed.secret, fp, encrypt, now), fingerprint: fp };
}

/**
 * The state the panel shows, from facts the caller gathered. Pure.
 * @returns {{step:string, ...}}
 */
function view({ unlocked = false, phraseRecorded = false, phraseFingerprint = null, keyStored = false,
  keyFingerprint = null, lastSnapshotAt = null, destination = null, pending = null, now = Date.now } = {}) {
  const keyMatches = keyStored && !!phraseFingerprint && keyFingerprint === phraseFingerprint;
  let step;
  if (pending && now() <= pending.expiresAt) step = 'confirm';
  else if (!phraseRecorded) step = 'generate';
  else if (!keyStored) step = 'enable';
  else if (!keyMatches) step = 'mismatch';
  else step = 'ready';
  return {
    step,
    unlocked: unlocked === true,
    phraseFingerprint,
    keyStored,
    keyMatches,
    lastSnapshotAt,
    destination: destination && destination.ok
      ? { path: destination.path, sameVolume: !!destination.sameVolume, reason: destination.reason || null }
      : { path: null, sameVolume: false, reason: (destination && destination.reason) || 'No drive could be used.' },
    // The pending FINGERPRINT is safe to show; there is no phrase in this object to leak.
    pending: pending ? { fingerprint: pending.fingerprint, expiresAt: pending.expiresAt } : null,
  };
}

module.exports = { begin, finish, enable, view, PENDING_TTL_MS, MAX_ATTEMPTS };
