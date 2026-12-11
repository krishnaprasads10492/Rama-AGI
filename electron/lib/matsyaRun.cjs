'use strict';

/**
 * matsyaRun.cjs — take one snapshot, unattended (spec Section 208)
 *
 * WHAT THIS IS AND IS NOT. Every piece of Matsya already existed: `matsya.classify` decides what may
 * leave, `matsyaSnapshot.snapshot` performs the act, `matsyaDestination.choose` picks where,
 * `matsyaKeyStore.unwrap` releases the operating key after unlock. NOTHING JOINED THEM. This joins
 * them and adds no policy of its own — every judgement below belongs to one of those modules, and
 * this file is the order in which they are asked.
 *
 * THE DISTINCTION THIS MODULE EXISTS TO MAKE (208.2): a SKIP is not a FAILURE.
 * `refreshScheduler` multiplies the interval by `2 ** failures`, capped at 32. A locked vault is the
 * ordinary state of a machine nobody has signed into, so reporting it as a failure would let the very
 * period in which no backup is possible set the delay for when backups resume — five locked ticks and
 * the next attempt is a month away, with nothing broken and nothing warned. So "I could not, and that
 * is normal" returns ok:true with a reason, and only a genuine fault backs off.
 *
 * EVERYTHING IS INJECTED, including the clock and the whole filesystem, so the orchestration is
 * driven in tests with no vault, no disk and no key. The cipher has NO DEFAULT, the same rule as
 * Section 193 and 205.5: this module must not be able to acquire a key of its own.
 */

const path = require('path');

const snapshotter = require('./matsyaSnapshot.cjs');

/** Reasons a run correctly did nothing. Each is a state master can see and fix; none is a fault. */
const SKIP = Object.freeze({
  LOCKED: 'vault-locked',
  NO_PHRASE: 'no-phrase',
  NO_STORED_KEY: 'no-stored-key',
});

const SKIP_NOTE = Object.freeze({
  [SKIP.LOCKED]: 'skipped — the vault is locked, so the backup key cannot be released',
  [SKIP.NO_PHRASE]: 'skipped — no recovery phrase has been generated yet',
  [SKIP.NO_STORED_KEY]: 'skipped — the backup key has not been stored for unattended use yet',
});

/**
 * A folder name per run, sortable and legal on every filesystem.
 *
 * The colons in an ISO timestamp are illegal on Windows and the dots read as an extension, so both
 * are replaced. Kept lexicographically sortable because that is what makes "the newest" obvious to a
 * human listing the folder, which is the only tool available on a machine that has lost Rāma.
 */
function runFolder(iso) {
  return String(iso).replace(/[:.]/g, '-');
}

const skip = (reason) => ({ ok: true, skipped: reason, note: SKIP_NOTE[reason] || reason, written: 0 });

/**
 * Walk a directory into repository-relative POSIX paths.
 *
 * SYMLINKS ARE NOT FOLLOWED (208.5). A link inside `data/` pointing elsewhere would hand a foreign
 * path to the classifier, and a permissive rule match would copy a file from outside the data
 * directory into the backup. `stat` is the LINK's own, so a link is seen as a link and skipped —
 * a classifier cannot protect you from a bad input list.
 *
 * Nothing above `root` is ever enumerated: descent only happens into names found under it.
 *
 * @param {object} io
 * @param {string} io.root       absolute directory to walk
 * @param {string} io.prefix     path prefix the classifier expects, e.g. 'data'
 * @param {(p:string)=>string[]} io.readDir
 * @param {(p:string)=>{isDirectory:Function, isSymbolicLink:Function, isFile:Function}} io.lstat
 * @returns {{files:string[], unreadable:string[]}}
 */
function walk({ root, prefix = '', readDir, lstat }) {
  const files = [];
  const unreadable = [];

  const visit = (absDir, relDir) => {
    let names;
    try { names = readDir(absDir); }
    catch (err) { unreadable.push(`${relDir || prefix}: ${err.message}`); return; }
    for (const name of names) {
      const abs = path.join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      let st;
      try { st = lstat(abs); }
      catch (err) { unreadable.push(`${rel}: ${err.message}`); continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { visit(abs, rel); continue; }
      if (st.isFile()) files.push(rel);
    }
  };

  visit(root, prefix);
  return { files, unreadable };
}

/**
 * Take one snapshot, or say why it correctly did not.
 *
 * @param {object} d
 * @param {()=>boolean} d.unlocked              is the vault open
 * @param {()=>object|null} d.phraseRecord      the phrase on record, or null
 * @param {()=>object|null} d.storedKey          the wrapped operating key record, or null
 * @param {(rec:object)=>{ok:boolean, secret?:Buffer, error?:string}} d.unwrap
 * @param {(secret:Buffer, salt:Buffer|null)=>object} d.keysFrom   secret → cipher keys
 * @param {()=>{ok:boolean, path?:string, error?:string, limitation?:string}} d.destination
 * @param {string} d.dataDir
 * @param {(p:string)=>string[]} d.readDir
 * @param {(p:string)=>object} d.lstat
 * @param {string[]} [d.extraFiles]  classifier-relative paths OUTSIDE the data/ walk to include if
 *   readable (Section 221.9: the userData-root vault files). Resolved by `read` like any other path.
 * @param {(p:string)=>Buffer} d.read     receives a CLASSIFIER-RELATIVE path and must resolve it
 * @param {(p:string,b:Buffer)=>void} d.write  receives a DESTINATION-ABSOLUTE path
 *
 * THE TWO PATH SPACES ARE NOT THE SAME, and mixing them is the obvious way to wire this wrongly.
 * `matsya.classify` matches on paths like `data/knowledge/notes.md`, so that is what the walk
 * produces and what `snapshot` passes to `read` — the caller resolves it against the parent of
 * `dataDir`. `write`, by contrast, is handed a full destination path already joined by `snapshot`.
 * @param {(b:Buffer, keys:object)=>Buffer} d.encrypt
 * @param {(b:Buffer)=>string} d.digest
 * @param {()=>string} [d.now]
 */
function run(d = {}) {
  for (const name of ['unwrap', 'keysFrom', 'encrypt', 'digest', 'read', 'write', 'readDir', 'lstat']) {
    // NO DEFAULTS, for the reason Section 193 gives: a missing cipher must never degrade into
    // writing master's data in the clear.
    if (typeof d[name] !== 'function') {
      return { ok: false, error: `matsyaRun: ${name} is required`, written: 0 };
    }
  }
  const now = typeof d.now === 'function' ? d.now : () => new Date().toISOString();

  // ── The three honest skips, in the order master would fix them ────────────────────────────────
  if (d.unlocked && d.unlocked() !== true) return skip(SKIP.LOCKED);
  const phrase = typeof d.phraseRecord === 'function' ? d.phraseRecord() : null;
  if (typeof d.phraseRecord === 'function' && !phrase) return skip(SKIP.NO_PHRASE);

  const keyRecord = typeof d.storedKey === 'function' ? d.storedKey() : null;
  if (!keyRecord) return skip(SKIP.NO_STORED_KEY);

  // ── From here, anything wrong is a real fault and should back off ─────────────────────────────

  /**
   * THE STORED KEY MUST BE THE ONE ON PAPER (Section 215.1, defect 3).
   *
   * `matsyaKeyStore.unwrap` checks the decrypted secret against the fingerprint stored IN THE KEY
   * RECORD — which the same `wrap` call wrote, so a key left over from an older phrase is perfectly
   * self-consistent and passes. Section 205.4 promised the comparison with the PHRASE RECORD, and
   * nothing made it. This is that comparison, and it is a FAILURE rather than a skip: backing up with
   * a key master never wrote down is the one outcome worse than not backing up, because it looks like
   * success until the machine is gone.
   */
  if (phrase && phrase.fingerprint && keyRecord.fingerprint !== phrase.fingerprint) {
    return {
      ok: false, written: 0,
      error: `the stored backup key (${keyRecord.fingerprint || 'no fingerprint'}) is not the phrase on `
        + `record (${phrase.fingerprint}); no backup was taken. Open System → Backup and enable `
        + 'automatic backups with the phrase on your paper.',
    };
  }
  const opened = d.unwrap(keyRecord);
  if (!opened || opened.ok !== true || !Buffer.isBuffer(opened.secret)) {
    return { ok: false, written: 0, error: `the backup key could not be released: ${opened?.error || 'unknown reason'}` };
  }

  const where = typeof d.destination === 'function' ? d.destination() : null;
  if (!where || where.ok !== true || !where.path) {
    return { ok: false, written: 0, error: `no usable backup destination: ${where?.error || 'none was chosen'}` };
  }

  const found = walk({ root: d.dataDir, prefix: 'data', readDir: d.readDir, lstat: d.lstat });

  // FILES OUTSIDE THE data/ WALK THAT MUST STILL TRAVEL (Section 221.9). The credential vault and its
  // salt live at the userData ROOT, not under data/, so the walk — rooted at `dataDir` since 208.7 to
  // skip the Chromium caches above it — never reaches them, and the classifier's rule for the vault
  // never fired. The caller names them (classifier-relative, so `read` resolves them the same way as
  // a walked path); they are included BEST-EFFORT — a name that cannot be read is skipped, not a
  // failure, so a machine with no vault yet still backs up its store.
  const extra = (Array.isArray(d.extraFiles) ? d.extraFiles : [])
    .filter((p) => typeof p === 'string' && p)
    .filter((rel) => { try { return Buffer.isBuffer(d.read(rel)); } catch { return false; } });
  const files = [...found.files, ...extra];

  if (files.length === 0) {
    // NOT a success. A snapshot of nothing writes a valid-looking marker and a valid-looking empty
    // manifest, and `lastSnapshotAt` would then report a FRESH BACKUP THAT CONTAINS NOTHING — the
    // precise shape of failure this project keeps finding, so it is refused outright.
    return { ok: false, written: 0, error: 'there are no files to back up, so no snapshot was written', unreadable: found.unreadable };
  }

  const at = now();
  const folder = runFolder(at);
  const keys = d.keysFrom(opened.secret, null);

  const result = snapshotter.snapshot({
    files,
    read: d.read,
    write: d.write,
    encrypt: (buf) => d.encrypt(buf, keys),
    digest: d.digest,
    // Manifest and marker per run, blobs SHARED (208.1). The marker must land at
    // `<dest>/<folder>/SNAPSHOT.json`, because that is exactly where `matsyaState.lastSnapshotAt`
    // already looks — Section 204 chose a layout that expected repetition before anything repeated.
    out: `${where.path}/${folder}`,
    blobsOut: where.path,
    now: () => at,
  });

  return {
    ok: result.ok,
    written: result.written,
    refused: result.refused.length,
    folder,
    at,
    destination: where.path,
    limitation: where.limitation || null,
    unreadable: found.unreadable,
    error: result.error,
  };
}

module.exports = { run, walk, runFolder, SKIP, SKIP_NOTE };
