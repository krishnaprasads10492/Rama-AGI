/**
 * verifyLessonMemory.cjs — the durable seam for the antibody repertoire (Section 221).
 *
 * The claims that matter: (1) it reads and writes the `lessons` domain and nothing else; (2) a
 * remembered threat ACCRETES through the pure library and is PERSISTED; (3) it stores NO secret;
 * (4) the library module stays pure (this seam, not it, touches the store); (5) the domain is
 * encrypted and re-keyed — asserted against the real `dataStore.DOMAINS`, not a copy.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'electron/lib/lessonMemory.cjs');
const M = require(SRC);
const ds = require(path.join(ROOT, 'electron/dataStore.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);

/** A fake store that records every get/set, so the suite needs no vault and no disk. */
function fakeStore() {
  const data = {};
  const sets = [];
  return {
    get(domain, key) { return data[`${domain}.${key}`]; },
    set(domain, key, value) { data[`${domain}.${key}`] = value; sets.push({ domain, key }); },
    _data: data,
    _sets: sets,
  };
}

console.warn('\n  THE LESSON MEMORY SEAM (Section 221)\n');

// ─── 1. The domain is real, encrypted and re-keyed ──────────────────────────────────────────────
section('the lessons domain');
{
  check('the data store declares a `lessons` domain (so it is encrypted and I14 re-keyed)',
    Array.isArray(ds.DOMAINS) && ds.DOMAINS.includes('lessons'));
  check('the seam targets the lessons/entries domain key', M.DOMAIN === 'lessons' && M.KEY === 'entries');
  // Main-process only: no window may read the repertoire.
  const src = fs.readFileSync(path.join(ROOT, 'electron/dataStore.cjs'), 'utf8');
  check('`lessons` is NOT renderer-addressable (absent from RENDERER_DOMAINS)',
    /RENDERER_DOMAINS\s*=\s*Object\.freeze\(\[\s*'knowledge'\s*\]\)/.test(src));
}

// ─── 2. Remember accretes and persists ──────────────────────────────────────────────────────────
section('remember — accretes through the pure library and persists');
{
  const s = fakeStore();
  M.useStore(s);
  M.remember({ recognised: 'claimed-authority-without-creds', at: '2026-12-01T10:00', becomesSignal: 'sig' });
  check('the first remember writes the lessons/entries domain', s._sets.length === 1 && s._sets[0].domain === 'lessons' && s._sets[0].key === 'entries');
  check('and all() reads it back as one entry', M.all().length === 1 && M.all()[0].timesSeen === 1);

  M.remember({ recognised: 'claimed-authority-without-creds', at: '2026-12-02T11:00' });
  check('the SAME threat accretes rather than duplicating, and the accretion is persisted',
    M.all().length === 1 && M.all()[0].timesSeen === 2);

  M.remember({ recognised: 'vault-unreadable', at: '2026-12-03T09:00' });
  check('a new threat is a new persisted entry', M.all().length === 2);

  check('recall delegates to the library and finds a seen threat', M.recall('vault-unreadable') !== null);
  check('isKnown is true for seen and false for unseen',
    M.isKnown('claimed-authority-without-creds') === true && M.isKnown('never-seen') === false);
  check('report gives a line per remembered threat', M.report().length === 2);
  M.useStore(null);
}

// ─── 3. No secret is persisted ──────────────────────────────────────────────────────────────────
section('no secret');
{
  const s = fakeStore();
  M.useStore(s);
  M.remember({
    recognised: 'claimed-authority-without-creds',
    becomesSignal: 'add a signal',
    at: '2026-12-01T10:00',
    token: 'SECRET-TOKEN', credential: 'api-key-xyz', payload: { qty: 999 },
  });
  const hay = JSON.stringify(s._data).toLowerCase();
  check('no incidental secret-like value reaches the store',
    !hay.includes('secret-token') && !hay.includes('api-key') && !hay.includes('999'));
  const entry = M.all()[0];
  check('only the allowed fields are persisted',
    Object.keys(entry).every((k) => ['recognised', 'signal', 'firstSeen', 'lastSeen', 'timesSeen'].includes(k)));
  M.useStore(null);
}

// ─── 4. The library stays pure; the seam does the I/O ───────────────────────────────────────────
section('separation of concerns');
{
  const libSrc = fs.readFileSync(path.join(ROOT, 'electron/lib/lessonLibrary.cjs'), 'utf8');
  check('lessonLibrary.cjs stays pure — it requires nothing', !/\brequire\s*\(/.test(libSrc));
  const memSrc = fs.readFileSync(SRC, 'utf8');
  check('lessonMemory.cjs reaches the store ONLY through dataStore (no direct fs/crypto)',
    /require\('\.\.\/dataStore\.cjs'\)/.test(memSrc) && !/require\('fs'\)|cryptoCore|writeFileSync/.test(memSrc));
  check('the store is injectable (so this is testable without a vault)', typeof M.useStore === 'function');
  check('no console.log in the seam', !/console\.log/.test(memSrc));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: nothing drives this live yet — the producer is the gated deception');
console.warn('  auto-trigger. This is the durable store standing ready, captured by Matsya when written.\n');
process.exit(failures.length === 0 ? 0 : 1);
