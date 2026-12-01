/**
 * verifyLessonLibrary.cjs — the antibody repertoire (Section 220): accretion, bounds, no secrets.
 *
 * The claims that matter: (1) PURITY — the module requires nothing and holds no store; (2) ACCRETION
 * — the same threat seen again strengthens one entry rather than duplicating it, and the input is
 * never mutated; (3) BOUNDED and ORDERED — it cannot grow without limit and the most-recent threat
 * is first; (4) NO SECRET — a lesson's incidental fields never enter the library; (5) INTEROP —
 * proven end to end from a deception response through assimilate into the library.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'electron/lib/lessonLibrary.cjs');
const L = require(SRC);
const A = require(path.join(ROOT, 'electron/lib/astraDoctrine.cjs'));
const D = require(path.join(ROOT, 'electron/lib/deception.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);
const ALLOWED_KEYS = ['recognised', 'signal', 'firstSeen', 'lastSeen', 'timesSeen'];

console.warn('\n  THE LESSON LIBRARY (Section 220)\n');

// ─── 1. Purity ──────────────────────────────────────────────────────────────────────────────────
section('purity');
{
  const src = fs.readFileSync(SRC, 'utf8');
  check('the module source contains no require()', !/\brequire\s*\(/.test(src));
  check('and no import statement', !/^\s*import\s/m.test(src));
  check('and uses no ambient leak vector (fetch, process.env, dynamic import, XHR, child_process)',
    !/fetch\s*\(|process\.env|XMLHttpRequest|\bimport\s*\(|child_process/.test(src));
  check('no console.log in shipped code', !/console\.log/.test(src));
  check('exports learn, recall, isKnown, summarise', ['learn', 'recall', 'isKnown', 'summarise'].every((k) => typeof L[k] === 'function'));
}

// ─── 2. Accretion ───────────────────────────────────────────────────────────────────────────────
section('learn — accretion, not duplication');
{
  let lib = [];
  lib = L.learn(lib, { recognised: 'claimed-authority-without-creds', at: '2026-12-01T10:00', becomesSignal: 's1' });
  check('a first lesson becomes one entry with timesSeen 1', lib.length === 1 && lib[0].timesSeen === 1);
  const first = lib[0].firstSeen;

  lib = L.learn(lib, { recognised: 'claimed-authority-without-creds', at: '2026-12-02T11:00' });
  check('the SAME threat accretes rather than duplicating', lib.length === 1 && lib[0].timesSeen === 2);
  check('firstSeen is kept across accretion', lib[0].firstSeen === first);
  check('lastSeen is refreshed to the newer sighting', lib[0].lastSeen === '2026-12-02T11:00');

  lib = L.learn(lib, { recognised: 'CLAIMED-Authority-Without-Creds', at: '2026-12-03T09:00' });
  check('the threat key is case- and space-insensitive (still one entry)', lib.length === 1 && lib[0].timesSeen === 3);

  lib = L.learn(lib, { recognised: 'vault-unreadable', at: '2026-12-04T09:00' });
  check('a new threat identity is a new entry', lib.length === 2);

  const before = L.learn([], { recognised: 'x', at: 't1' });
  const after = L.learn(before, { recognised: 'x', at: 't2' });
  check('the input library is never mutated', before.length === 1 && before[0].timesSeen === 1 && after[0].timesSeen === 2);
  check('every entry is frozen', lib.every((e) => Object.isFrozen(e)));
  check('the returned library is frozen', Object.isFrozen(lib));
}

// ─── 3. Bounded and ordered ─────────────────────────────────────────────────────────────────────
section('bounded and ordered');
{
  let lib = [];
  for (let i = 1; i <= 250; i += 1) {
    lib = L.learn(lib, { recognised: `threat-${String(i).padStart(3, '0')}`, at: `2026-12-01T${String(i % 24).padStart(2, '0')}:00:${String(i % 60).padStart(2, '0')}` }, { max: 200 });
  }
  check('the library is capped at max (200), never growing without limit', lib.length === 200);
  check('entries are ordered most-recently-seen first',
    lib.every((e, i) => i === 0 || (lib[i - 1].lastSeen || '') >= (e.lastSeen || '')));

  const small = L.learn(L.learn([], { recognised: 'a', at: 't1' }), { recognised: 'b', at: 't2' }, { max: 1 });
  check('max 1 keeps only the most recent', small.length === 1 && small[0].recognised === 'b');
}

// ─── 4. No secret is ever stored ────────────────────────────────────────────────────────────────
section('no secret');
{
  const lib = L.learn([], {
    recognised: 'claimed-authority-without-creds',
    becomesSignal: 'add a signal',
    at: '2026-12-01T10:00',
    // Incidental fields a careless caller might attach — none may enter the library.
    token: 'SECRET-TOKEN-VALUE',
    credential: 'api-key-xyz',
    payload: { order: 'place', qty: 999 },
  });
  const keys = Object.keys(lib[0]);
  check('only the allowed fields are kept', keys.every((k) => ALLOWED_KEYS.includes(k)));
  const hay = JSON.stringify(lib).toLowerCase();
  check('no incidental secret-like value is carried in', !hay.includes('secret-token') && !hay.includes('api-key') && !hay.includes('999'));
}

// ─── 5. recall / isKnown / summarise ────────────────────────────────────────────────────────────
section('recall, isKnown, summarise');
{
  let lib = [];
  lib = L.learn(lib, { recognised: 'vault-unreadable', at: '2026-12-01T10:00' });
  check('recall returns what is known about a seen threat', L.recall(lib, 'vault-unreadable').timesSeen === 1);
  check('recall is case-insensitive', L.recall(lib, 'VAULT-UNREADABLE') !== null);
  check('recall of an unseen threat is null', L.recall(lib, 'never-seen') === null);
  check('isKnown is true for a seen threat and false for an unseen one',
    L.isKnown(lib, 'vault-unreadable') === true && L.isKnown(lib, 'never-seen') === false);
  const lines = L.summarise(lib);
  check('summarise gives one report line per entry, with the count', lines.length === 1 && /seen 1/.test(lines[0]));
  check('summarise leaks no secret', !/token|credential|secret/i.test(JSON.stringify(lines)));
}

// ─── 6. Interop: a real deception response flows all the way into the library ───────────────────
section('interop — respondPlan → assimilate → learn');
{
  const entry = D.classifyEntry({ channelKind: 'protected', claimedTier: 0 });
  const plan = D.respondPlan({ recognised: entry.reason, confidence: entry.confidence, at: '2026-12-01T10:00' });
  const lesson = A.assimilate(plan.assimilation);
  const lib = L.learn([], lesson);
  check('the threat realised by the deception core becomes a remembered lesson', L.isKnown(lib, 'claimed-authority-without-creds'));
  check('and recall carries the recommended detection signal', /detection signal/i.test(L.recall(lib, 'claimed-authority-without-creds').signal));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: the library is not persisted — the read/write-to-store layer is the next,');
console.warn('  gated step, kept separate so this merge logic is proven before any file is touched.\n');
process.exit(failures.length === 0 ? 0 : 1);
