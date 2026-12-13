'use strict';

/**
 * verifyMatsyaRun.cjs — the unattended snapshot, and the skip/failure distinction (spec Section 208)
 *
 * WHAT THIS SUITE IS FOR. The orchestration has no maths and no cryptography of its own, so the
 * interesting claims are all about WHICH OUTCOME a situation produces. The one that matters most is
 * negative and invisible: a locked vault must report ok:true, because `refreshScheduler` multiplies
 * the interval by `2 ** failures` and a failure here would let the period in which no backup is
 * possible set the delay for when backups resume.
 *
 * The round trip is run for real against an in-memory filesystem with a real cipher, because the only
 * check that answers "would this bring master's data back" is restoring it and comparing bytes.
 */

const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const run = require(path.join(ROOT, 'electron/lib/matsyaRun.cjs'));
const snapshotter = require(path.join(ROOT, 'electron/lib/matsyaSnapshot.cjs'));

let passed = 0;
const failures = [];

function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

// ─── A filesystem that lives in a Map, so nothing touches a disk ───────────────────────────────────
function fakeFs(seed = {}) {
  const files = new Map(Object.entries(seed).map(([k, v]) => [k, Buffer.from(v)]));
  const links = new Set();
  const norm = (p) => String(p).replace(/\\/g, '/');
  return {
    files, links,
    read: (p) => {
      const b = files.get(norm(p));
      if (!b) throw new Error(`ENOENT ${norm(p)}`);
      return b;
    },
    write: (p, b) => { files.set(norm(p), Buffer.from(b)); },
    readDir: (p) => {
      const dir = norm(p).replace(/\/$/, '');
      const out = new Set();
      for (const key of [...files.keys(), ...links]) {
        if (!key.startsWith(`${dir}/`)) continue;
        out.add(key.slice(dir.length + 1).split('/')[0]);
      }
      if (out.size === 0 && ![...files.keys(), ...links].some((k) => k.startsWith(dir))) {
        throw new Error(`ENOENT ${dir}`);
      }
      return [...out];
    },
    lstat: (p) => {
      const key = norm(p);
      const isLink = links.has(key);
      const isFile = files.has(key);
      const isDir = !isFile && !isLink
        && [...files.keys(), ...links].some((k) => k.startsWith(`${key}/`));
      if (!isFile && !isDir && !isLink) throw new Error(`ENOENT ${key}`);
      return {
        isSymbolicLink: () => isLink,
        isDirectory: () => isDir,
        /**
         * A LINK ALSO REPORTS AS A FILE HERE, ON PURPOSE.
         *
         * A real `lstat` of a symlink says `isFile() === false`, which means a fake modelling
         * `lstat` makes a link INVISIBLE to the walk — and then "links are not followed" passes
         * because the link was never a candidate, not because the check rejected it. A mutation
         * deleting the `isSymbolicLink` guard survived exactly that way.
         *
         * The guard's real job is to be the backstop when a caller injects `stat` instead of
         * `lstat`, because `stat` FOLLOWS the link and reports the target: `isFile() === true`.
         * So that is what this models, and the check is what must reject it.
         */
        isFile: () => isFile || isLink,
      };
    },
  };
}

const SECRET = Buffer.alloc(20, 7);
const digest = (b) => crypto.createHash('sha256').update(b).digest('hex');
const keysFrom = (secret) => ({ enc: crypto.createHash('sha256').update(secret).digest() });
// A real cipher, not a stub: AES-256-GCM with the IV and tag in the envelope.
const encrypt = (buf, keys) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keys.enc, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
};
const decrypt = (buf, keys) => {
  const dc = crypto.createDecipheriv('aes-256-gcm', keys.enc, buf.subarray(0, 12));
  dc.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([dc.update(buf.subarray(28)), dc.final()]);
};

/** A deps object where everything works, so each test can break exactly one thing. */
function deps(over = {}) {
  const fs = over.fs || fakeFs({
    'C:/data/knowledge/notes.md': 'master notes',
    'C:/data/system/config.json': '{"a":1}',
  });
  return {
    fs,
    d: {
      // `read` receives a CLASSIFIER-RELATIVE path ('data/knowledge/notes.md') and resolves it,
      // which is the caller's job and is asserted below as its own row.
      read: (rel) => fs.read(`C:/${rel}`),
      unlocked: () => true,
      phraseRecord: () => ({ format: 1, fingerprint: 'abc' }),
      // The SAME fingerprint as the phrase record: the run now refuses a key that is not the phrase on
      // record (Section 215.1, defect 3), so a fixture without one would fail every row past the skips.
      storedKey: () => ({ format: 1, fingerprint: 'abc', wrapped: 'xx' }),
      unwrap: () => ({ ok: true, secret: SECRET }),
      keysFrom,
      destination: () => ({ ok: true, path: 'D:/Rama-Backups' }),
      dataDir: 'C:/data',
      readDir: fs.readDir,
      lstat: fs.lstat,
      write: fs.write,
      encrypt,
      digest,
      now: () => '2026-11-25T10:30:00.000Z',
      ...over.d,
    },
  };
}

console.warn('\n  MATSYA: THE UNATTENDED SNAPSHOT (Section 208)\n');

// ─── 1. The skips. Every one of these must be ok:true ──────────────────────────────────────────────
console.warn('  -- a skip is a success, because a failure would set the backoff --');
{
  const { d } = deps({ d: { unlocked: () => false } });
  const r = run.run(d);
  check('a locked vault reports ok:true, not a failure', r.ok === true, JSON.stringify(r));
  check('and names the skip as vault-locked', r.skipped === run.SKIP.LOCKED, r.skipped);
  check('and says why in words master can act on', /vault is locked/i.test(r.note || ''), r.note);
  check('and writes nothing', r.written === 0);
}
{
  const { d } = deps({ d: { phraseRecord: () => null } });
  const r = run.run(d);
  check('no phrase on record is a skip, not a failure', r.ok === true && r.skipped === run.SKIP.NO_PHRASE, JSON.stringify(r));
}
{
  const { d } = deps({ d: { storedKey: () => null } });
  const r = run.run(d);
  check('no stored operating key is a skip, not a failure', r.ok === true && r.skipped === run.SKIP.NO_STORED_KEY, JSON.stringify(r));
}
{
  const { d } = deps({ d: { unlocked: () => false, unwrap: () => { throw new Error('unwrap must not be reached'); } } });
  const r = run.run(d);
  check('a locked vault is checked BEFORE the key is touched', r.ok === true && r.skipped === run.SKIP.LOCKED);
}
{
  // The distinction only has teeth if the three skips are distinguishable from each other.
  const reasons = new Set(Object.values(run.SKIP));
  check('the three skip reasons are distinct values', reasons.size === 3, [...reasons].join());
  check('every skip reason has a note', Object.values(run.SKIP).every((r) => !!run.SKIP_NOTE[r]));
}

// ─── 2. Real faults must fail, or the backoff protects nothing ─────────────────────────────────────
console.warn('\n  -- the stored key must be the phrase on paper (Section 215) --');
{
  // The quiet disaster of 205.4: a key that decrypts perfectly, is self-consistent, and is NOT the
  // phrase on record. unwrap alone cannot see it, because it compares the key with itself.
  let unwrapped = false;
  const { fs, d } = deps({ d: {
    storedKey: () => ({ format: 1, fingerprint: 'OLD-PHRASE', wrapped: 'xx' }),
    unwrap: () => { unwrapped = true; return { ok: true, secret: SECRET }; },
  } });
  const r = run.run(d);
  check('a stored key from a different phrase is a FAILURE', r.ok === false && !r.skipped, JSON.stringify(r));
  check('naming both fingerprints', /OLD-PHRASE/.test(r.error || '') && /abc/.test(r.error || ''), r.error);
  check('and saying where to repair it', /System → Backup/.test(r.error || ''), r.error);
  check('refused BEFORE the key is unwrapped', unwrapped === false);
  check('and nothing was written', ![...fs.files.keys()].some((k) => k.startsWith('D:/')));
}
{
  const { d } = deps({ d: { storedKey: () => ({ format: 1, wrapped: 'xx' }) } });
  check('a stored key with NO fingerprint is refused too, not waved through', run.run(d).ok === false);
}

console.warn('\n  -- a real fault fails, so it backs off --');
{
  const { d } = deps({ d: { unwrap: () => ({ ok: false, error: 'fingerprint mismatch' }) } });
  const r = run.run(d);
  check('a key that does not match the phrase is a FAILURE', r.ok === false, JSON.stringify(r));
  check('and the reason reaches the caller', /fingerprint mismatch/.test(r.error || ''), r.error);
}
{
  const { d } = deps({ d: { unwrap: () => ({ ok: true, secret: 'not-a-buffer' }) } });
  const r = run.run(d);
  check('an unwrap returning a non-Buffer secret is refused', r.ok === false, JSON.stringify(r));
}
{
  const { d } = deps({ d: { destination: () => ({ ok: false, error: 'no drive has room' }) } });
  const r = run.run(d);
  check('no usable destination is a FAILURE, not a skip', r.ok === false && !r.skipped, JSON.stringify(r));
  check('and says which problem it was', /no drive has room/.test(r.error || ''), r.error);
}
{
  const { d } = deps({ d: { write: () => { throw new Error('disk full'); } } });
  const r = run.run(d);
  check('a destination that cannot be written fails', r.ok === false, JSON.stringify(r));
}
{
  const fs = fakeFs({ 'C:/data/knowledge/notes.md': 'x' });
  const { d } = deps({ fs, d: { read: () => { throw new Error('locked by another process'); } } });
  const r = run.run(d);
  check('an unreadable file fails the run rather than being skipped quietly', r.ok === false, JSON.stringify(r));
}

// ─── 3. An empty snapshot is refused, because it looks exactly like a good one ──────────────────────
console.warn('\n  -- a fresh backup containing nothing is the dangerous success --');
{
  const fs = fakeFs({ 'C:/elsewhere/file.txt': 'x' });
  const { d } = deps({ fs });
  const r = run.run(d);
  check('an empty data directory produces a FAILURE, not an empty snapshot', r.ok === false, JSON.stringify(r));
  check('and says there was nothing to back up', /no files to back up/i.test(r.error || ''), r.error);
  check('and no marker was written, so lastSnapshotAt cannot read it as fresh',
    ![...fs.files.keys()].some((k) => k.endsWith('SNAPSHOT.json')), [...fs.files.keys()].join());
}

// ─── 4. The walk: links refused, nothing above the root enumerated ─────────────────────────────────
console.warn('\n  -- the walk --');
{
  const fs = fakeFs({ 'C:/data/a.md': '1', 'C:/data/sub/b.md': '2', 'C:/outside/secret.key': '3' });
  const w = run.walk({ root: 'C:/data', prefix: 'data', readDir: fs.readDir, lstat: fs.lstat });
  check('the walk returns prefixed, POSIX-separated relative paths',
    w.files.includes('data/a.md') && w.files.includes('data/sub/b.md'), w.files.join());
  check('nothing outside the root appears', !w.files.some((f) => f.includes('outside')), w.files.join());
  check('the paths are what the classifier expects', w.files.every((f) => f.startsWith('data/')), w.files.join());
}
{
  const fs = fakeFs({ 'C:/data/a.md': '1' });
  fs.links.add('C:/data/link-to-home');
  const w = run.walk({ root: 'C:/data', prefix: 'data', readDir: fs.readDir, lstat: fs.lstat });
  check('a symlink is refused even when it reports as a file, which is what a following stat does',
    !w.files.some((f) => f.includes('link-to-home')), w.files.join());
  check('and the real file is still collected', w.files.includes('data/a.md'), w.files.join());
}
{
  const fs = fakeFs({ 'C:/data/a.md': '1' });
  const w = run.walk({
    root: 'C:/data', prefix: 'data',
    readDir: (p) => { if (String(p).includes('bad')) throw new Error('EACCES'); return fs.readDir(p); },
    lstat: fs.lstat,
  });
  check('a readable walk still succeeds', w.files.length === 1);
}
{
  const fs = fakeFs({ 'C:/data/a.md': '1' });
  const w = run.walk({
    root: 'C:/data', prefix: 'data', readDir: fs.readDir,
    lstat: (p) => { if (String(p).endsWith('a.md')) throw new Error('EACCES'); return fs.lstat(p); },
  });
  check('a file that cannot be stat-ed is RECORDED as unreadable, not silently dropped',
    w.unreadable.length === 1 && /a\.md/.test(w.unreadable[0]), JSON.stringify(w.unreadable));
}

// ─── 5. The run folder name ────────────────────────────────────────────────────────────────────────
console.warn('\n  -- the per-run folder --');
{
  const f = run.runFolder('2026-11-25T10:30:00.000Z');
  check('no colons, which are illegal in a Windows path', !f.includes(':'), f);
  check('no dots, which would read as a file extension', !f.includes('.'), f);
  check('still lexicographically sortable, so a human can find the newest',
    run.runFolder('2026-11-25T10:30:00.000Z') < run.runFolder('2026-11-25T10:31:00.000Z'));
  check('the timestamp is still legible', /2026-11-25/.test(f), f);
}

// ─── 6. The layout, which readiness already depends on ─────────────────────────────────────────────
console.warn('\n  -- the layout matsyaState.lastSnapshotAt already scans --');
let liveFs = null;
let liveResult = null;
{
  const { fs, d } = deps();
  liveResult = run.run(d);
  liveFs = fs;
  const keys = [...fs.files.keys()];
  check('the run reports success', liveResult.ok === true, JSON.stringify(liveResult));
  check('two files were written', liveResult.written === 2, String(liveResult.written));
  const folder = run.runFolder('2026-11-25T10:30:00.000Z');
  check('the marker lands at <dest>/<folder>/SNAPSHOT.json, where lastSnapshotAt looks',
    keys.includes(`D:/Rama-Backups/${folder}/SNAPSHOT.json`), keys.join(' '));
  check('the manifest is per run, beside its marker',
    keys.includes(`D:/Rama-Backups/${folder}/MANIFEST.enc`), keys.join(' '));
  check('blobs are in ONE shared store, not inside the run folder',
    keys.some((k) => k.startsWith('D:/Rama-Backups/blobs/'))
    && !keys.some((k) => k.includes(`${folder}/blobs/`)), keys.join(' '));
  check('no blob is named after a path, so the folder is not an inventory',
    !keys.filter((k) => k.includes('/blobs/')).some((k) => /notes|config|knowledge|system/.test(k)), keys.join(' '));
  check('the manifest is not readable without the key',
    !fs.files.get(`D:/Rama-Backups/${folder}/MANIFEST.enc`).toString('utf8').includes('notes.md'));
  check('the marker IS readable, so the folder is identifiable a year later',
    JSON.parse(fs.files.get(`D:/Rama-Backups/${folder}/SNAPSHOT.json`).toString('utf8')).count === 2);
  check('the marker carries no path and no hostname',
    !/notes|config|data\//.test(fs.files.get(`D:/Rama-Backups/${folder}/SNAPSHOT.json`).toString('utf8')));
}

// ─── 6b. The userData-root vault files travel via extraFiles (Section 221.9) ────────────────────────
console.warn('\n  -- the credential vault, outside the data/ walk, travels only when named --');
{
  // The vault and its salt live at the userData ROOT (C:/ here), OUTSIDE the C:/data walk, so the
  // walk never reaches them — that was the 221.8 gap.
  const seed = {
    'C:/data/knowledge/notes.md': 'master notes',
    'C:/data/system/config.json': '{"a":1}',
    'C:/rama_vault.enc': 'vault-ciphertext-bytes',
    'C:/rama_vault.salt': 'vault-salt-bytes-0123456789',
  };
  const without = run.run(deps({ fs: fakeFs(seed) }).d);
  check('without extraFiles the vault is NOT in the backup (reproduces the 221.8 gap)',
    without.ok === true && without.written === 2, String(without.written));

  const withVault = run.run(deps({ fs: fakeFs(seed), d: { extraFiles: ['rama_vault.enc', 'rama_vault.salt'] } }).d);
  check('with extraFiles the two root-level vault files travel too', withVault.ok === true && withVault.written === 4, String(withVault.written));

  // Best-effort: a named file that cannot be read is skipped, not a backup failure.
  const partial = run.run(deps({ fs: fakeFs(seed), d: { extraFiles: ['rama_vault.enc', 'does-not-exist.enc'] } }).d);
  check('a named-but-missing extra file is skipped, not a failure', partial.ok === true && partial.written === 3, String(partial.written));
}

// ─── 6c. StockMind's learned state travels when named; the classifier still governs (Section 223.10) ─
console.warn('\n  -- StockMind evolution rides the snapshot via extraFiles, raw bars left to the caller --');
{
  // The learned state lives at the userData ROOT under stockmind/, outside the C:/data walk, so
  // main.cjs selects it with matsya.isLearnedStatePath and names it here as pre-selected extraFiles.
  const seed = {
    'C:/data/system/store.enc': 'ciphertext-at-rest',
    'C:/stockmind/models/featureset.json': '{"v":1}',
    'C:/stockmind/history/_outcomes/meta-learner.json': '{"w":[0.3,0.7]}',
    'C:/stockmind/history/_strategies/book.json': '[{"id":"sma"}]',
  };
  const learned = [
    'stockmind/models/featureset.json',
    'stockmind/history/_outcomes/meta-learner.json',
    'stockmind/history/_strategies/book.json',
  ];
  const base = run.run(deps({ fs: fakeFs(seed) }).d);
  check('without the learned state named, only the data/ store travels (the gap)',
    base.ok === true && base.written === 1, String(base.written));

  const withLearned = run.run(deps({ fs: fakeFs(seed), d: { extraFiles: learned } }).d);
  check('with the learned state named, the three evolution artifacts travel too (1 + 3)',
    withLearned.ok === true && withLearned.written === 4, String(withLearned.written));

  // The classifier still governs what the caller names: a token-named file under stockmind/ is
  // readable, so it is NAMED, but `never`-classed, so the plan refuses it and it is never written.
  const guardedFs = fakeFs({ ...seed, 'C:/stockmind/models/access_token.json': 'nope' });
  const guarded = run.run(deps({
    fs: guardedFs,
    d: { extraFiles: [...learned, 'stockmind/models/access_token.json'] },
  }).d);
  check('a token-named stockmind file is named and readable but still not written',
    guarded.ok === true && guarded.written === 4, String(guarded.written));
  check('and the refused file\u2019s bytes never reach any blob',
    ![...guardedFs.files.keys()].some((k) => k.includes('/blobs/')
      && guardedFs.files.get(k).toString('utf8').includes('nope')), 'secret leaked into a blob');
}

// ─── 7. Repetition: the whole reason for 208.1 ─────────────────────────────────────────────────────
console.warn('\n  -- a second run must not invalidate the first --');
{
  const { fs, d } = deps();
  const first = run.run({ ...d, now: () => '2026-11-25T10:30:00.000Z' });
  const blobsAfterFirst = [...fs.files.keys()].filter((k) => k.includes('/blobs/')).length;
  const second = run.run({ ...d, now: () => '2026-11-26T10:30:00.000Z' });
  const keys = [...fs.files.keys()];
  const f1 = run.runFolder('2026-11-25T10:30:00.000Z');
  const f2 = run.runFolder('2026-11-26T10:30:00.000Z');
  check('both runs succeed', first.ok && second.ok);
  check('the FIRST run\'s manifest still exists after the second',
    keys.includes(`D:/Rama-Backups/${f1}/MANIFEST.enc`), keys.join(' '));
  check('and the first marker still exists, so lastSnapshotAt sees both',
    keys.includes(`D:/Rama-Backups/${f1}/SNAPSHOT.json`) && keys.includes(`D:/Rama-Backups/${f2}/SNAPSHOT.json`));
  check('the two runs are in different folders', f1 !== f2);

  /**
   * THE ROW THAT CORRECTED THE SPEC (208.6).
   *
   * Section 208.1 claimed a shared content-addressed store would make repetition "nearly free".
   * IT IS NOT, FOR THE FILES THAT MATTER MOST, and this row is what proved it. A blob is named by
   * the digest of its STORED bytes; `encrypt`-class files are re-encrypted on every run; and
   * AES-GCM requires a FRESH RANDOM IV each time, so identical plaintext produces different
   * ciphertext, a different digest, and therefore a new blob.
   *
   * The claim is asserted in its CORRECTED form rather than deleted, so a later session cannot
   * reintroduce the optimistic version without this failing.
   */
  const blobsAfterSecond = keys.filter((k) => k.includes('/blobs/')).length;
  check('an unchanged ENCRYPT-class file still writes a new blob, because the IV is random',
    blobsAfterSecond > blobsAfterFirst, `${blobsAfterFirst} then ${blobsAfterSecond}`);
}
{
  // The other half of the same truth: content-addressing DOES dedup what is copied as-is.
  const fs = fakeFs({ 'C:/data/system/store.enc': 'already-ciphertext-at-rest' });
  const { d } = deps({ fs });
  run.run({ ...d, now: () => '2026-11-25T10:30:00.000Z' });
  const before = [...fs.files.keys()].filter((k) => k.includes('/blobs/')).length;
  run.run({ ...d, now: () => '2026-11-26T10:30:00.000Z' });
  const after = [...fs.files.keys()].filter((k) => k.includes('/blobs/')).length;
  check('an unchanged CIPHERTEXT-class file adds NO blob, so dedup works where bytes are stable',
    before === 1 && after === 1, `${before} then ${after}`);
}
{
  // A changed file must add a blob, or any future dedup would be silently losing edits.
  const fs = fakeFs({ 'C:/data/system/store.enc': 'before' });
  const { d } = deps({ fs });
  run.run({ ...d, now: () => '2026-11-25T10:30:00.000Z' });
  const before = [...fs.files.keys()].filter((k) => k.includes('/blobs/')).length;
  fs.files.set('C:/data/system/store.enc', Buffer.from('after'));
  run.run({ ...d, now: () => '2026-11-26T10:30:00.000Z' });
  const after = [...fs.files.keys()].filter((k) => k.includes('/blobs/')).length;
  check('a CHANGED ciphertext file does add a blob, so dedup never loses an edit',
    after > before, `${before} then ${after}`);
}

// ─── 8. The round trip, which is the only check that answers the real question ─────────────────────
console.warn('\n  -- restore, byte for byte --');
{
  const source = { 'C:/data/knowledge/notes.md': 'master notes, the real thing', 'C:/data/system/config.json': '{"deep":{"a":[1,2,3]}}' };
  const fs = fakeFs(source);
  const { d } = deps({ fs });
  const r = run.run(d);
  check('the snapshot succeeded', r.ok === true, JSON.stringify(r));

  const keys = keysFrom(SECRET);
  const idx = snapshotter.readManifest({
    read: fs.read, decrypt: (b) => decrypt(b, keys), from: `D:/Rama-Backups/${r.folder}`,
  });
  check('the manifest reads back with the key', idx.ok === true, idx.error || '');
  check('and lists every file', idx.manifest.entries.length === 2, String(idx.manifest?.entries?.length));

  const back = snapshotter.restore({
    manifest: idx.manifest, read: fs.read, write: fs.write,
    decrypt: (b) => decrypt(b, keys), digest,
    from: `D:/Rama-Backups/${r.folder}`,
    blobsFrom: 'D:/Rama-Backups',
    into: 'R:/restored',
  });
  check('the restore reports success', back.ok === true, JSON.stringify(back));
  check('every file came back', back.restored === 2, String(back.restored));
  const same = Object.entries(source).every(([abs, text]) => {
    const rel = abs.replace('C:/', '');
    return fs.files.get(`R:/restored/${rel}`)?.toString('utf8') === text;
  });
  check('and the bytes are IDENTICAL, which is the only claim that matters', same);
}
{
  // Without blobsFrom the restore must fail rather than half-succeed, or the new layout would be a trap.
  const fs = fakeFs({ 'C:/data/knowledge/notes.md': 'x' });
  const { d } = deps({ fs });
  const r = run.run(d);
  const keys = keysFrom(SECRET);
  const idx = snapshotter.readManifest({ read: fs.read, decrypt: (b) => decrypt(b, keys), from: `D:/Rama-Backups/${r.folder}` });
  const back = snapshotter.restore({
    manifest: idx.manifest, read: fs.read, write: fs.write,
    decrypt: (b) => decrypt(b, keys), digest,
    from: `D:/Rama-Backups/${r.folder}`, into: 'R:/x',
  });
  check('a restore pointed at the wrong blob root reports MISSING rather than succeeding',
    back.ok === false && back.missing.length === 1, JSON.stringify(back));
}

// ─── 9. The module may not acquire a key, a disk or a clock of its own ─────────────────────────────
console.warn('\n  -- what the module is forbidden to have --');
{
  for (const name of ['unwrap', 'keysFrom', 'encrypt', 'digest', 'read', 'write', 'readDir', 'lstat']) {
    const { d } = deps();
    delete d[name];
    const r = run.run(d);
    check(`a missing ${name} is refused outright, never defaulted`, r.ok === false && new RegExp(name).test(r.error || ''), r.error);
  }
}
{
  const src = require('fs').readFileSync(path.join(ROOT, 'electron/lib/matsyaRun.cjs'), 'utf8');
  check('the module never requires cryptoCore, so it cannot acquire the vault key',
    !/require\(.*cryptoCore/.test(src));
  check('the module never requires fs, so it cannot read a disk it was not given',
    !/require\('fs'\)|require\("fs"\)/.test(src));
  check('the module never requires the data store', !/require\(.*dataStore/.test(src));
  check('no console.log', !/console\.log/.test(src));
  check('the cipher is called with the keys derived from the unwrapped secret, not module state',
    /encrypt\(buf, keys\)/.test(src));
}
{
  // A cipher that returns its input would produce a backup that LOOKS encrypted and is not.
  const fs = fakeFs({ 'C:/data/knowledge/notes.md': 'PLAINTEXT-MARKER' });
  const { d } = deps({ fs, d: { encrypt: (buf) => buf } });
  run.run(d);
  const leaked = [...fs.files.values()].some((b) => b.toString('utf8').includes('PLAINTEXT-MARKER'));
  check('a no-op cipher DOES leak, which is why Section 205.5 refuses one and this is asserted here',
    leaked === true);
}

// ─── 10. The classifier still governs what leaves ──────────────────────────────────────────────────
console.warn('\n  -- the policy is still matsya.cjs, not this module --');
{
  // `data/service.key` matches the private-key rule and is REFUSED. Note that `data/rama.salt`
  // is NOT refused — the `data/` catch-all claims it as `encrypt` — which is why this row names a
  // path the rules actually reject rather than one that merely looks sensitive.
  const fs = fakeFs({
    'C:/data/knowledge/notes.md': 'ok to back up',
    'C:/data/service.key': 'NEVER-LEAVES',
  });
  const { d } = deps({ fs });
  const r = run.run(d);
  const blobBytes = [...fs.files.entries()].filter(([k]) => k.includes('/blobs/')).map(([, v]) => v.toString('utf8')).join('|');
  check('a refused file is counted as refused', r.refused >= 1, String(r.refused));
  check('and its contents are nowhere in the destination', !blobBytes.includes('NEVER-LEAVES'));
}

// ─── Verdict ───────────────────────────────────────────────────────────────────────────────────────
console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) {
  console.warn(`  ${passed} passed, 0 failed`);
} else {
  console.error(`  ${passed} passed, ${failures.length} failed`);
  failures.forEach((f) => console.error(`    - ${f}`));
}
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: no snapshot of the real data/ directory has been taken, the scheduler');
console.warn('  registration is exercised separately, and nothing here proves a real drive stays');
console.warn('  mounted or that master wrote the phrase down.\n');
process.exit(failures.length === 0 ? 0 : 1);
