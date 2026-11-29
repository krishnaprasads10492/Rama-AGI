'use strict';

/**
 * matsyaKeyStore.cjs — how Rāma takes a backup without asking for the phrase (Section 205).
 *
 * ── THE PROBLEM THE SCHEDULE EXPOSED ──────────────────────────────────────
 *
 * 192.5 put the backup key on paper, and 204 moved every other decision to Rāma. Those two collide
 * the moment a snapshot is supposed to happen on a timer: a key that exists ONLY on paper has to be
 * typed in before each backup, and "type thirty-four characters every day" is a larger chore than
 * the one master objected to.
 *
 * ── THE ANSWER: TWO COPIES, TWO JOBS ──────────────────────────────────────
 *
 * The phrase is the RECOVERY key. It lives on paper, it is never stored, and it is what opens a
 * snapshot on a replacement machine — the case Matsya exists for.
 *
 * This module adds an OPERATING copy: the same 20-byte secret, encrypted with the vault. After
 * master unlocks Rāma — which he already does, with a passcode he already types — the secret can be
 * unwrapped and snapshots run unattended.
 *
 * ── WHY THIS DOES NOT UNDO 192.5 ──────────────────────────────────────────
 *
 * 192.5 rejected a machine key because "a dead machine takes the key with it". That objection is
 * about RECOVERY, and it still holds: this copy dies with the machine, and it is not what recovery
 * depends on. The paper is. What dies with the machine is only the ability to take NEW backups on it,
 * which is moot, because the machine is dead.
 *
 * ── WHAT IT COSTS, SAID PLAINLY ───────────────────────────────────────────
 *
 * Anyone who can unlock the vault on this machine can decrypt its backups. That is a real change from
 * "only the paper opens them", and it is worth stating rather than discovering. It adds no exposure
 * beyond what the vault already holds — the vault contains the broker credentials and the git tokens,
 * so an attacker who can open it has already won — and it is the price of backups that happen without
 * master. A backup that requires a ritual is a backup that stops happening.
 *
 * Master can decline: with no wrapped copy, everything still works and snapshots are manual.
 *
 * ── THE CIPHER IS INJECTED ────────────────────────────────────────────────
 *
 * `encrypt` and `decrypt` are parameters with NO defaults, the same rule `matsyaSnapshot` follows
 * (193), so this module cannot quietly acquire a key of its own. In the app they are
 * `cryptoCore.encryptBuffer` / `decryptBuffer`, which means the wrapped copy is protected by the same
 * audited AES-256-GCM-plus-HMAC envelope as everything else in the vault.
 */

const FORMAT = 'rama.matsya.key.v1';
const SECRET_BYTES = 20;

/**
 * Wrap the secret for storage.
 *
 * The fingerprint travels WITH it, in the clear, for a specific reason: on unwrap it proves the bytes
 * that came back are the phrase master wrote down, and not some other secret a restore or a bad merge
 * left behind. It reveals nothing — it is an independent HKDF output (202.2).
 *
 * @param {object} args
 * @param {Buffer} args.secret   20 bytes from matsyaKey
 * @param {string} args.fingerprint
 * @param {(b:Buffer)=>Buffer} args.encrypt
 * @returns {{format:string, fingerprint:string, wrapped:string, at:string}}
 */
function wrap({ secret, fingerprint, encrypt, now = () => new Date().toISOString() } = {}) {
  if (typeof encrypt !== 'function') {
    throw new Error('matsyaKeyStore: encrypt is required — this module will not acquire a cipher');
  }
  if (!Buffer.isBuffer(secret) || secret.length !== SECRET_BYTES) {
    throw new Error(`matsyaKeyStore: a ${SECRET_BYTES}-byte secret is required`);
  }
  if (typeof fingerprint !== 'string' || fingerprint === '') {
    throw new Error('matsyaKeyStore: a fingerprint is required');
  }
  const wrapped = encrypt(secret);
  if (!Buffer.isBuffer(wrapped) || wrapped.length === 0) {
    throw new Error('matsyaKeyStore: the cipher returned nothing');
  }
  // REFUSED IF THE SECRET SURVIVES INTO THE OUTPUT. A cipher that is really a no-op would otherwise
  // produce a file that looks encrypted and is not, and nothing downstream would notice.
  if (wrapped.includes(secret)) {
    throw new Error('matsyaKeyStore: the cipher did not encrypt — the secret is still readable');
  }
  return { format: FORMAT, fingerprint, wrapped: wrapped.toString('base64'), at: now() };
}

/**
 * Unwrap it again.
 *
 * @returns {{ok:true, secret:Buffer} | {ok:false, error:string}}
 */
function unwrap({ record, decrypt, fingerprintOf } = {}) {
  if (typeof decrypt !== 'function') {
    throw new Error('matsyaKeyStore: decrypt is required');
  }
  if (!record || typeof record !== 'object') return { ok: false, error: 'There is no stored key.' };
  if (record.format !== FORMAT) {
    return { ok: false, error: `Unknown stored-key format "${record.format}".` };
  }
  if (typeof record.wrapped !== 'string' || record.wrapped === '') {
    return { ok: false, error: 'The stored key is empty.' };
  }

  let secret;
  try {
    secret = decrypt(Buffer.from(record.wrapped, 'base64'));
  } catch (err) {
    // The vault's envelope fails closed on a wrong key or a tampered blob, and that distinction is
    // not ours to make — both mean "this cannot be used", which is what the caller needs to know.
    return { ok: false, error: `The stored key could not be opened: ${err.message}` };
  }
  if (!Buffer.isBuffer(secret) || secret.length !== SECRET_BYTES) {
    return { ok: false, error: 'The stored key is the wrong size.' };
  }

  /*
   * THE FINGERPRINT IS CHECKED, and this is the row that catches the quiet disaster.
   *
   * A restore, a bad merge or a half-finished re-generation can leave a stored key that opens
   * perfectly and is the WRONG key. Snapshots would then be taken with a secret master never wrote
   * down — readable by this machine, unrecoverable without it, and indistinguishable from working
   * until the machine is gone.
   */
  if (typeof fingerprintOf === 'function') {
    const actual = fingerprintOf(secret);
    if (actual !== record.fingerprint) {
      return {
        ok: false,
        error: `The stored key does not match the recorded phrase (${record.fingerprint} expected, `
          + `${actual} found). Backups would be made with a key that is not on your paper.`,
      };
    }
  }
  return { ok: true, secret };
}

module.exports = { wrap, unwrap, FORMAT, SECRET_BYTES };
