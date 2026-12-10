/**
 * varaha.cjs — the restore flow (Section 221.3/221.6). The avatar that lifts what was saved back onto
 * dry land.
 *
 * The restore ENGINE (`matsyaSnapshot.restore`) and the crypto (`cryptoCore`, `matsyaKey`) already
 * exist. This module is the ORCHESTRATION and the GUARDS that make a restore safe to run from the
 * recovery phrase on a machine that has never seen this one: build the phrase-derived decrypt, show a
 * non-destructive DRY-RUN first, and refuse to overwrite existing data unless master confirms it.
 *
 * EVERYTHING IS INJECTED — the crypto primitives and the filesystem — the same discipline as
 * `matsyaSnapshot`. It is what lets the round trip be proven without a vault or a disk, and it keeps
 * this module from quietly choosing a key.
 *
 * THE CRYPTO CHAIN MIRRORS THE BACKUP EXACTLY (confirmed against `main.cjs` `runMatsyaSnapshot`, not
 * assumed): a backup derives `{encKey,hmacKey}` from the 20-byte phrase secret and a FRESH 32-byte
 * salt, writes that salt into every blob header, and encrypts with `aad=''`. So a restore reads the
 * salt back out of the header (`cryptoCore.saltOf`), re-derives from the phrase on paper
 * (`matsyaKey.deriveKeys`), and decrypts with `aad=''`. `ciphertext`-class blobs (the vault,
 * `data/*.enc`) were never backup-encrypted — they are copied back as-is and stay sealed by master's
 * passcode, so a restored machine still needs the passcode to open the vault.
 */

'use strict';

const snapshot = require('./matsyaSnapshot.cjs');

/** POSIX join, matching the manifest paths `matsyaSnapshot` writes. */
const join = (...parts) => parts.join('/');

/**
 * Build the decrypt a restore needs, from the 20-byte phrase secret and the injected crypto
 * primitives. The salt is read from each ciphertext header, so one decrypt serves every blob.
 *
 * @param {Buffer} secret                    20 bytes from `matsyaKey.parsePhrase`
 * @param {{saltOf:Function, deriveKeys:Function, decryptBuffer:Function}} prims
 * @returns {(cipherBuf:Buffer)=>Buffer}
 */
function decryptorFrom(secret, { saltOf, deriveKeys, decryptBuffer } = {}) {
  if (typeof saltOf !== 'function' || typeof deriveKeys !== 'function' || typeof decryptBuffer !== 'function') {
    throw new Error('varaha: saltOf, deriveKeys and decryptBuffer are all required');
  }
  return function decrypt(cipherBuf) {
    const salt = saltOf(cipherBuf);
    if (!salt) throw new Error('varaha: ciphertext too short to contain a salt');
    const { encKey, hmacKey } = deriveKeys(secret, salt);
    // aad='' MATCHES THE BACKUP. A non-empty aad here would fail every GCM tag and read as tamper.
    return decryptBuffer(cipherBuf, '', { encKey, hmacKey });
  };
}

/** Validate a plaintext `SNAPSHOT.json` marker, so a destination can be identified without the key. */
function isMarker(obj) {
  return !!obj && obj.format === snapshot.FORMAT
    && typeof obj.count === 'number' && typeof obj.at === 'string';
}

/**
 * THE DRY-RUN. Say exactly what a restore would do, writing NOTHING. For each manifest entry: whether
 * its blob exists in the snapshot (restorable at all), and whether the target path already exists
 * (would be OVERWRITTEN) or not (would be CREATED). This is what master runs first.
 *
 * @param {{manifest:object, exists:Function, from?:string, blobsFrom?:string, into?:string}} io
 */
function plan({ manifest, exists, from = '.', blobsFrom = null, into = '.' } = {}) {
  if (typeof exists !== 'function') {
    return { ok: false, error: 'varaha: `exists` is required for a dry-run', total: 0, create: [], overwrite: [], missingBlobs: [], willOverwrite: false };
  }
  const rows = manifest && Array.isArray(manifest.entries) ? manifest.entries : null;
  if (!rows) {
    return { ok: false, error: 'varaha: no manifest to plan against', total: 0, create: [], overwrite: [], missingBlobs: [], willOverwrite: false };
  }
  const blobRoot = blobsFrom || from;
  const create = [];
  const overwrite = [];
  const missingBlobs = [];
  for (const row of rows) {
    const blob = join(blobRoot, snapshot.BLOBS, `${row.digest}.blob`);
    if (!exists(blob)) missingBlobs.push(row.path);
    const target = join(into, row.path);
    if (exists(target)) overwrite.push(row.path);
    else create.push(row.path);
  }
  return {
    ok: missingBlobs.length === 0,
    total: rows.length,
    create,
    overwrite,
    missingBlobs,
    willOverwrite: overwrite.length > 0,
    error: missingBlobs.length ? `${missingBlobs.length} file(s) have no blob in this snapshot` : null,
  };
}

/**
 * THE GUARDED RESTORE. Writes only when `confirm === true`, and refuses to overwrite an existing path
 * unless `allowOverwrite === true` — so the default target is a fresh/empty one and a restore can
 * never silently clobber a live tree. The writing itself is the already-proven
 * `matsyaSnapshot.restore`; this adds the pre-flight plan and the two guards, and carries the
 * snapshot's missing-blob note through.
 *
 * @param {object} io  manifest, read, write, decrypt, digest, exists, from, blobsFrom, into,
 *                     confirm, allowOverwrite
 */
function restore(io = {}) {
  const { manifest, read, write, decrypt, digest, exists,
    from = '.', blobsFrom = null, into = '.', confirm = false, allowOverwrite = false } = io;

  if (confirm !== true) {
    return { ok: false, restored: 0, error: 'varaha: restore writes to disk and requires confirm:true; run plan() first' };
  }
  const pre = plan({ manifest, exists, from, blobsFrom, into });
  if (pre.create.length === 0 && pre.overwrite.length === 0) {
    return { ok: false, restored: 0, error: pre.error || 'varaha: nothing to restore' };
  }
  if (pre.willOverwrite && allowOverwrite !== true) {
    return {
      ok: false,
      restored: 0,
      error: `varaha: ${pre.overwrite.length} path(s) already exist at the target; restore refused. `
        + 'Restore into an empty target, or pass allowOverwrite:true to replace them.',
      wouldOverwrite: pre.overwrite,
    };
  }
  const result = snapshot.restore({ manifest, read, write, decrypt, digest, from, blobsFrom, into });
  return { ...result, missingBlobs: pre.missingBlobs };
}

module.exports = { decryptorFrom, isMarker, plan, restore };
