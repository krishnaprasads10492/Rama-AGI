/**
 * varahaService.cjs — the seam a restore panel (or a bootstrap command) calls (Section 221.7).
 *
 * It turns a TYPED recovery phrase into a working inspect-and-restore, composing the proven `varaha`
 * core with the real `matsyaKey.parsePhrase` and `cryptoCore`. Two operations:
 *   inspect  — NON-DESTRUCTIVE: marker + the dry-run plan (what a restore would create/overwrite/miss).
 *   restore  — GUARDED: the actual restore, only with `confirm`, never the live data dir by default,
 *              never overwriting without `allowOverwrite`.
 *
 * THE PHRASE IS NEVER STORED. It arrives, `parsePhrase` turns it into a secret, the secret derives
 * the per-blob keys, and nothing holds it after the call — the same discipline as `matsya:finish`.
 *
 * NOT REGISTERED YET, DELIBERATELY. The primary use case — restoring onto a machine that has never
 * run Rāma — is PRE-AUTH, so the tier-0 gate every other channel uses cannot apply and the recovery
 * phrase is the only credential that exists. That authority-model choice is master's (221.7), so this
 * service is proven and idle until he makes it; the decision is about wiring, not about untested code.
 *
 * Everything that touches the world (fs, paths, digest, the live-dir location) is injected, so the
 * suite drives it with a fake filesystem and the REAL crypto.
 */

'use strict';

const path = require('path');

const varaha = require('./varaha.cjs');
const snapshot = require('./matsyaSnapshot.cjs');
const matsyaKey = require('./matsyaKey.cjs');

const join = (...parts) => parts.join('/');

function defaults() {
  const fs = require('fs');
  const core = require('../cryptoCore.cjs');
  return {
    read: (p) => fs.readFileSync(p),
    write: (p, b) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, b); },
    exists: (p) => fs.existsSync(p),
    digest: (b) => require('crypto').createHash('sha256').update(b).digest('hex'),
    liveDataDir: () => require('../dataStore.cjs').getDataDir(),
    // The crypto primitives a restore decrypt needs. None requires the vault to be unlocked, which is
    // the whole point: a fresh machine has no unlocked vault, only the phrase.
    prims: () => ({ saltOf: core.saltOf, deriveKeys: matsyaKey.deriveKeys, decryptBuffer: core.decryptBuffer }),
  };
}

/** Parse the phrase and build the decrypt; shared by inspect and restore. */
function opened(d, phrase) {
  const parsed = matsyaKey.parsePhrase(phrase);
  if (!parsed || parsed.ok !== true) {
    return { ok: false, error: (parsed && parsed.error) || 'The recovery phrase could not be read.' };
  }
  // The secret lives only for as long as this call; it is never returned or stored.
  const decrypt = varaha.decryptorFrom(parsed.secret, d.prims());
  return { ok: true, decrypt };
}

/** Read the plaintext marker, so a location can be confirmed to be a snapshot before anything else. */
function marker(d, from) {
  let raw;
  try { raw = d.read(join(from, snapshot.MARKER)); }
  catch { return { ok: false, error: 'No Rāma snapshot was found at that location.' }; }
  let obj;
  try { obj = JSON.parse(raw.toString('utf8')); }
  catch { return { ok: false, error: 'That location does not hold a readable Rāma snapshot.' }; }
  if (!varaha.isMarker(obj)) return { ok: false, error: 'That location does not hold a Rāma snapshot.' };
  return { ok: true, marker: obj };
}

/**
 * NON-DESTRUCTIVE. Confirm the snapshot, open the manifest with the phrase, and report the dry-run
 * plan against a chosen target. Writes nothing.
 */
function inspect(d, body = {}) {
  const from = typeof body.from === 'string' && body.from ? body.from : '.';
  const mk = marker(d, from);
  if (!mk.ok) return mk;

  const o = opened(d, body.phrase);
  if (!o.ok) return o;

  const rm = snapshot.readManifest({ read: (p) => d.read(p), decrypt: o.decrypt, from });
  if (!rm.ok) {
    return { ok: false, error: 'The phrase did not open this snapshot — check the phrase on your paper.' };
  }
  const into = typeof body.into === 'string' && body.into ? body.into : join(from, '__restore_preview__');
  const plan = varaha.plan({ manifest: rm.manifest, exists: d.exists, from, blobsFrom: body.blobsFrom || from, into });
  return { ok: true, marker: mk.marker, plan };
}

/**
 * GUARDED RESTORE. Requires a destination and `confirm`, refuses the live data directory unless
 * `allowOverwrite`, then hands off to the proven `varaha.restore`, whose own guards refuse to
 * overwrite any existing path without `allowOverwrite`.
 */
function restore(d, body = {}) {
  const from = typeof body.from === 'string' && body.from ? body.from : '.';
  const into = typeof body.into === 'string' && body.into ? body.into : null;
  if (!into) return { ok: false, error: 'Choose a destination folder for the restore.' };

  const allowOverwrite = body.allowOverwrite === true;
  if (sameDir(into, d.liveDataDir()) && !allowOverwrite) {
    return { ok: false, error: 'That is the live data directory. Restore into a fresh folder, or pass allowOverwrite to replace the live store deliberately.' };
  }

  const o = opened(d, body.phrase);
  if (!o.ok) return o;

  const rm = snapshot.readManifest({ read: (p) => d.read(p), decrypt: o.decrypt, from });
  if (!rm.ok) {
    return { ok: false, error: 'The phrase did not open this snapshot — check the phrase on your paper.' };
  }
  return varaha.restore({
    manifest: rm.manifest,
    read: (p) => d.read(p),
    write: d.write,
    decrypt: o.decrypt,
    digest: d.digest,
    exists: d.exists,
    from,
    blobsFrom: body.blobsFrom || from,
    into,
    confirm: body.confirm === true,
    allowOverwrite,
  });
}

/** Two paths naming the same directory, compared after resolution. */
function sameDir(a, b) {
  try { return path.resolve(String(a)) === path.resolve(String(b)); }
  catch { return false; }
}

/** Build a service bound to its injected world (real by default, fakes in the suite). */
function make(io = {}) {
  const d = { ...defaults(), ...io };
  return {
    inspect: (body) => inspect(d, body || {}),
    restore: (body) => restore(d, body || {}),
  };
}

module.exports = { make, inspect, restore, defaults };
