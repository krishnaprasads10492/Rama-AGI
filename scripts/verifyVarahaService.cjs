/**
 * verifyVarahaService.cjs — the restore seam (Section 221.7): a TYPED phrase restores, end to end.
 *
 * The claims that matter: (1) a phrase STRING master types drives inspect and restore through the
 * real crypto; (2) a wrong phrase is refused with a message, not a crash, and writes nothing; (3) the
 * service refuses to target the live data directory unless allowOverwrite; (4) confirm and the
 * overwrite guard are honoured; (5) NO phrase or secret appears in any returned value.
 */

const crypto = require('crypto');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const svc = require(path.join(ROOT, 'electron/lib/varahaService.cjs'));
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

console.warn('\n  VARAHA RESTORE SERVICE (Section 221.7)\n');

// A real phrase, and a snapshot taken with the backup cipher under its secret.
const gen = mk.generatePhrase();
const salt = crypto.randomBytes(32);
const keys = { ...mk.deriveKeys(gen.secret, salt), salt };
const src = {
  'data/knowledge/note.md': Buffer.from('the material worth moving to a new machine'),
  'data/users.enc': Buffer.from('already-vault-encrypted-copied-as-is'),
};
const store = {};
snapshot.snapshot({
  files: Object.keys(src),
  read: (rel) => src[rel],
  write: (p, b) => { store[p] = b; },
  encrypt: (buf) => core.encryptBuffer(buf, '', keys),
  digest: sha,
  out: 'snap',
  blobsOut: 'snap',
});

// A fake world: `store` holds the snapshot; `target` is where a restore writes.
const LIVE = '/live/data';
function world(target) {
  return {
    read: (p) => { if (p in store) return store[p]; if (p in target) return target[p]; throw new Error(`no ${p}`); },
    write: (p, b) => { target[p] = b; },
    exists: (p) => (p in store) || (p in target),
    digest: sha,
    liveDataDir: () => LIVE,
  };
}

// ─── 1. inspect: a typed phrase opens the snapshot and plans, writing nothing ───────────────────
section('inspect — non-destructive, from the typed phrase');
{
  const target = {};
  const s = svc.make(world(target));
  const r = s.inspect({ phrase: gen.phrase, from: 'snap', into: 'restored' });
  check('inspect succeeds with the typed phrase', r.ok === true);
  check('it returns the plaintext marker', r.marker && r.marker.count === 2);
  check('it returns a dry-run plan of both files as creates', r.plan && r.plan.create.length === 2 && r.plan.overwrite.length === 0);
  check('inspect wrote NOTHING', Object.keys(target).length === 0);

  const bad = s.inspect({ phrase: 'TOO-SHORT', from: 'snap' });
  check('a malformed phrase is refused with a message, not a crash', bad.ok === false && typeof bad.error === 'string');

  const wrong = svc.make(world({})).inspect({ phrase: mk.generatePhrase().phrase, from: 'snap' });
  check('a VALID but WRONG phrase cannot open the snapshot', wrong.ok === false && /did not open/.test(wrong.error));

  const nowhere = s.inspect({ phrase: gen.phrase, from: 'does-not-exist' });
  check('a location with no snapshot is reported clearly', nowhere.ok === false && /no rāma snapshot|not hold/i.test(nowhere.error));
}

// ─── 2. restore: the typed phrase brings the bytes back ─────────────────────────────────────────
section('restore — the typed phrase round trip');
{
  const target = {};
  const s = svc.make(world(target));
  const r = s.restore({ phrase: gen.phrase, from: 'snap', into: 'restored', confirm: true });
  check('restore succeeds with the typed phrase and confirm', r.ok === true && r.restored === 2);
  check('an encrypt-class file is decrypted back to its original', target['restored/data/knowledge/note.md'] && target['restored/data/knowledge/note.md'].equals(src['data/knowledge/note.md']));
  check('a ciphertext-class file comes back byte-identical', target['restored/data/users.enc'] && target['restored/data/users.enc'].equals(src['data/users.enc']));
}

// ─── 3. the guards ──────────────────────────────────────────────────────────────────────────────
section('guards — confirm, the live data dir, and overwrite');
{
  const target = {};
  const s = svc.make(world(target));
  const noConfirm = s.restore({ phrase: gen.phrase, from: 'snap', into: 'restored' });
  check('restore without confirm refuses and writes nothing', noConfirm.ok === false && Object.keys(target).length === 0);

  const noDest = s.restore({ phrase: gen.phrase, from: 'snap', confirm: true });
  check('restore with no destination is refused', noDest.ok === false && /destination/i.test(noDest.error));

  const live = s.restore({ phrase: gen.phrase, from: 'snap', into: LIVE, confirm: true });
  check('restore REFUSES the live data directory by default', live.ok === false && /live data/i.test(live.error) && Object.keys(target).length === 0);

  // Pre-occupy a path and confirm the core's overwrite guard still bites through the service.
  const busy = { 'restored/data/users.enc': Buffer.from('a live file already here') };
  const s2 = svc.make(world(busy));
  const blocked = s2.restore({ phrase: gen.phrase, from: 'snap', into: 'restored', confirm: true });
  check('an existing target path is not overwritten without allowOverwrite', blocked.ok === false && blocked.wouldOverwrite && blocked.wouldOverwrite.includes('data/users.enc'));
  const allowed = s2.restore({ phrase: gen.phrase, from: 'snap', into: 'restored', confirm: true, allowOverwrite: true });
  check('with allowOverwrite the restore proceeds', allowed.ok === true);
}

// ─── 4. no phrase or secret ever leaves in a return value ───────────────────────────────────────
section('no phrase or secret in any output');
{
  const s = svc.make(world({}));
  const r1 = s.inspect({ phrase: gen.phrase, from: 'snap' });
  const target = {};
  const r2 = svc.make(world(target)).restore({ phrase: gen.phrase, from: 'snap', into: 'restored', confirm: true });
  const hay = (JSON.stringify(r1) + JSON.stringify(r2)).toUpperCase();
  const phraseChars = gen.phrase.toUpperCase().replace(/[^0-9A-Z]/g, '');
  check('neither return value contains the phrase', !hay.replace(/[^0-9A-Z]/g, '').includes(phraseChars));
  check('and neither leaks the secret bytes (hex)', !hay.includes(gen.secret.toString('hex').toUpperCase()));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: the service is not registered to any IPC channel or preload entry — the');
console.warn('  fresh-machine authority model (phrase-as-credential, pre-auth) is master\u2019s decision (221.7).\n');
process.exit(failures.length === 0 ? 0 : 1);
