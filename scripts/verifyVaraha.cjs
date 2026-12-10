/**
 * verifyVaraha.cjs — the restore flow (Section 221.6): the real round trip, and the two guards.
 *
 * The claims that matter: (1) THE CRYPTO CHAIN MIRRORS THE BACKUP — a tree snapshotted with the
 * backup cipher is restorable from the phrase secret ALONE, proven end to end through the real
 * cryptoCore and matsyaKey, for both an `encrypt`-class file (decrypted) and a `ciphertext`-class
 * file (copied as-is); (2) the DRY-RUN writes nothing and classifies create/overwrite/missing; (3)
 * restore REFUSES without confirm, and REFUSES to overwrite unless allowed — so it can never silently
 * clobber a live tree.
 */

const crypto = require('crypto');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const V = require(path.join(ROOT, 'electron/lib/varaha.cjs'));
const snapshot = require(path.join(ROOT, 'electron/lib/matsyaSnapshot.cjs'));
const core = require(path.join(ROOT, 'electron/cryptoCore.cjs'));
const mk = require(path.join(ROOT, 'electron/lib/matsyaKey.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

console.warn('\n  VARAHA — THE RESTORE FLOW (Section 221.6)\n');

// Shared fixture: the 20-byte phrase secret, and the backup cipher that mirrors main.cjs.
const secret = crypto.randomBytes(20);
const salt = crypto.randomBytes(32);
const keys = { ...mk.deriveKeys(secret, salt), salt };           // computed ONCE, as the backup does
const encrypt = (buf) => core.encryptBuffer(buf, '', keys);      // aad='' — the backup's exact call

// A fake source tree: one `encrypt`-class file and one `ciphertext`-class file.
const src = {
  'data/knowledge/note.md': Buffer.from('master private notes — the point of a backup'),
  'data/users.enc': Buffer.from('already-vault-encrypted-bytes-copied-as-is'),
};
const store = {};                                                 // the snapshot destination
const snapResult = snapshot.snapshot({
  files: Object.keys(src),
  read: (rel) => src[rel],
  write: (p, b) => { store[p] = b; },
  encrypt,
  digest: sha,
  out: 'out',
  blobsOut: 'out',
});

// ─── 1. The snapshot was taken over both classes ────────────────────────────────────────────────
section('the snapshot');
{
  check('the snapshot succeeded over both files', snapResult.ok === true && snapResult.written === 2);
  check('a plaintext marker was written and is identifiable without the key',
    V.isMarker(JSON.parse(store['out/SNAPSHOT.json'].toString('utf8'))));
  check('a non-marker object is rejected', V.isMarker({ format: 999 }) === false);
}

// ─── 2. The phrase alone reads the manifest back ────────────────────────────────────────────────
section('decryptorFrom — the phrase opens the encrypted manifest');
const decrypt = V.decryptorFrom(secret, { saltOf: core.saltOf, deriveKeys: mk.deriveKeys, decryptBuffer: core.decryptBuffer });
let manifest = null;
{
  check('decryptorFrom demands all three crypto primitives', (() => {
    try { V.decryptorFrom(secret, {}); return false; } catch { return true; }
  })());
  const recovered = snapshot.readManifest({ read: (p) => store[p], decrypt, from: 'out' });
  check('the encrypted manifest is read back with ONLY the phrase secret', recovered.ok === true);
  manifest = recovered.manifest;
  check('and it lists both files', manifest && Array.isArray(manifest.entries) && manifest.entries.length === 2);
  check('a wrong secret cannot read the manifest (HMAC/tag rejects it)', (() => {
    const bad = V.decryptorFrom(crypto.randomBytes(20), { saltOf: core.saltOf, deriveKeys: mk.deriveKeys, decryptBuffer: core.decryptBuffer });
    return snapshot.readManifest({ read: (p) => store[p], decrypt: bad, from: 'out' }).ok === false;
  })());
}

// ─── 3. The dry-run writes nothing and classifies ───────────────────────────────────────────────
section('plan — the non-destructive dry-run');
{
  const existsFresh = (p) => Object.prototype.hasOwnProperty.call(store, p); // only the snapshot store; target empty
  const p = V.plan({ manifest, exists: existsFresh, from: 'out', blobsFrom: 'out', into: 'restored' });
  check('every file is a CREATE into an empty target', p.create.length === 2 && p.overwrite.length === 0);
  check('no blob is missing from the snapshot', p.missingBlobs.length === 0 && p.ok === true);
  check('willOverwrite is false for a fresh target', p.willOverwrite === false);

  const existsBusy = (pth) => existsFresh(pth) || pth === 'restored/data/users.enc';
  const p2 = V.plan({ manifest, exists: existsBusy, from: 'out', blobsFrom: 'out', into: 'restored' });
  check('an existing target path is reported as an OVERWRITE', p2.overwrite.includes('data/users.enc') && p2.willOverwrite === true);

  const miss = V.plan({ manifest, exists: () => false, from: 'out', blobsFrom: 'out', into: 'restored' });
  check('a snapshot with no blobs reports every file as missing', miss.missingBlobs.length === 2 && miss.ok === false);
}

// ─── 4. The full round trip restores exact bytes ────────────────────────────────────────────────
section('restore — the round trip, both classes');
{
  const target = {};
  const read = (p) => (p in store ? store[p] : target[p]);
  const write = (p, b) => { target[p] = b; };
  const exists = (p) => (p in store) || (p in target);
  const res = V.restore({ manifest, read, write, decrypt, digest: sha, exists, from: 'out', blobsFrom: 'out', into: 'restored', confirm: true });
  check('the restore succeeded over both files', res.ok === true && res.restored === 2);
  check('an ENCRYPT-class file comes back as its ORIGINAL plaintext',
    target['restored/data/knowledge/note.md'] && target['restored/data/knowledge/note.md'].equals(src['data/knowledge/note.md']));
  check('a CIPHERTEXT-class file comes back byte-identical (copied as-is, still vault-sealed)',
    target['restored/data/users.enc'] && target['restored/data/users.enc'].equals(src['data/users.enc']));
}

// ─── 5. The two guards ──────────────────────────────────────────────────────────────────────────
section('the guards — confirm, and no silent overwrite');
{
  const target = {};
  const read = (p) => (p in store ? store[p] : target[p]);
  const write = (p, b) => { target[p] = b; };
  const exists = (p) => (p in store) || (p in target);

  const noConfirm = V.restore({ manifest, read, write, decrypt, digest: sha, exists, from: 'out', blobsFrom: 'out', into: 'restored' });
  check('restore WITHOUT confirm refuses and writes nothing', noConfirm.ok === false && /confirm/.test(noConfirm.error) && Object.keys(target).length === 0);

  // Pre-occupy a target path, then try to restore without allowOverwrite.
  target['restored/data/users.enc'] = Buffer.from('a DIFFERENT live file already here');
  const keep = Buffer.from(target['restored/data/users.enc']);
  const blocked = V.restore({ manifest, read, write, decrypt, digest: sha, exists, from: 'out', blobsFrom: 'out', into: 'restored', confirm: true });
  check('restore REFUSES to overwrite an existing path by default', blocked.ok === false && blocked.wouldOverwrite.includes('data/users.enc'));
  check('and the existing file was left untouched', target['restored/data/users.enc'].equals(keep));

  const allowed = V.restore({ manifest, read, write, decrypt, digest: sha, exists, from: 'out', blobsFrom: 'out', into: 'restored', confirm: true, allowOverwrite: true });
  check('with allowOverwrite:true the restore proceeds and replaces it', allowed.ok === true && target['restored/data/users.enc'].equals(src['data/users.enc']));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: no IPC channel or panel calls Varaha yet — the "restore onto this');
console.warn('  machine" flow (phrase prompt, snapshot picker, dry-run, confirmed restore) is the next step.\n');
process.exit(failures.length === 0 ? 0 : 1);
