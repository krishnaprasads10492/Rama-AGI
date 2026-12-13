/**
 * verifyDeception.cjs — the pure deception core (Section 219): the trigger, the illusion, the plan.
 *
 * The claims that matter: (1) PURITY — the module requires nothing, so it cannot read the vault, the
 * store, the network or the filesystem, and an edit cannot make the decoy a leak; (2) THE TRIGGER is
 * a positive allowlist where only the actual credentials are legitimate and master never sees the
 * decoy; (3) THE ILLUSION carries no tell and fabricates everything, and fake command-acceptance
 * executes nothing; (4) THE PLAN is the ordered inward response and interoperates with
 * astraDoctrine.assimilate, proven end to end rather than on paper.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'electron/lib/deception.cjs');
const D = require(SRC);
const A = require(path.join(ROOT, 'electron/lib/astraDoctrine.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);

/** Every key and string value in an object, lower-cased, as one haystack. */
function haystack(obj) { return JSON.stringify(obj).toLowerCase(); }
const TELLS = ['decoy', 'honeypot', 'honeytoken', 'fake', 'illusion', 'sammohana', 'fabricat', 'synthetic', 'dummy', 'bogus'];

console.warn('\n  THE DECEPTION CORE (Section 219)\n');

// ─── 1. Purity: the guarantee that the decoy can never become a leak ────────────────────────────
section('purity — the core guarantee');
{
  const src = fs.readFileSync(SRC, 'utf8');
  check('the module source contains no require()', !/\brequire\s*\(/.test(src));
  check('and no import statement', !/^\s*import\s/m.test(src));
  // With zero require/import the module already cannot reach fs/net/vault; this additionally rules
  // out the ambient leak vectors that need no import. "net" as the positions field name is domain
  // vocabulary, not the module, so it is deliberately not matched.
  check('and uses no ambient leak vector (fetch, process.env, dynamic import, XHR, child_process)',
    !/fetch\s*\(|process\.env|XMLHttpRequest|\bimport\s*\(|child_process/.test(src));
  check('no console.log in shipped code', !/console\.log/.test(src));
  check('exports the five members', ['classifyEntry', 'decoyView', 'fakeAck', 'respondPlan', 'RESPONSE_STEPS']
    .every((k) => k in D));
}

// ─── 2. The trigger (219.6): a positive allowlist ───────────────────────────────────────────────
section('classifyEntry — the trigger');
{
  const creds = D.classifyEntry({ channelKind: 'protected', boundPrincipal: { tier: 0 } });
  check('a validated master principal is actual-creds, not forced', creds.forced === false && creds.reason === 'actual-creds');

  const op = D.classifyEntry({ channelKind: 'protected', boundPrincipal: { tier: 2 }, claimedTier: 2 });
  check('a bound principal claiming its own tier is legitimate', op.forced === false && op.reason === 'actual-creds');

  const lower = D.classifyEntry({ channelKind: 'protected', boundPrincipal: { tier: 1 }, claimedTier: 3 });
  check('claiming LESS than granted is harmless, not forced', lower.forced === false);

  const pub = D.classifyEntry({ channelKind: 'public' });
  check('a public channel with no claim is the lobby, not forced', pub.forced === false && pub.reason === 'lobby');
  const boot = D.classifyEntry({ channelKind: 'bootstrap' });
  check('a bootstrap channel with no claim is the lobby — Rāma\u2019s own startup never trips', boot.forced === false);

  const noCreds = D.classifyEntry({ channelKind: 'protected', claimedTier: 0 });
  check('claiming tier 0 with no binding is FORCED at high confidence',
    noCreds.forced === true && noCreds.reason === 'claimed-authority-without-creds' && noCreds.confidence === 'high');

  const exceed = D.classifyEntry({ channelKind: 'protected', boundPrincipal: { tier: 2 }, claimedTier: 0 });
  check('claiming MORE than the binding grants is FORCED at high confidence',
    exceed.forced === true && exceed.reason === 'claimed-authority-without-creds' && exceed.confidence === 'high');

  const claimOnPublic = D.classifyEntry({ channelKind: 'public', claimedTier: 0 });
  check('an authority claim on a PUBLIC channel is still forced — the claim is checked first',
    claimOnPublic.forced === true && claimOnPublic.reason === 'claimed-authority-without-creds');

  const bare = D.classifyEntry({ channelKind: 'protected' });
  check('a protected capability with no principal and no claim is forced at MEDIUM (a startup race can look like this)',
    bare.forced === true && bare.reason === 'protected-without-creds' && bare.confidence === 'medium');

  // MASTER NEVER SEES THE DECOY — the lock-out risk (219.3.1) resolved by the trigger's shape.
  const masterEverywhere = ['protected', 'public', 'bootstrap'].every((k) =>
    D.classifyEntry({ channelKind: k, boundPrincipal: { tier: 0 }, claimedTier: 0 }).forced === false);
  check('MASTER (validated tier 0) is never forced on ANY channel — he never sees the decoy', masterEverywhere);

  check('the result is frozen', Object.isFrozen(creds));

  // UPGRADE 219.9.1 — a numeric-STRING claim must not evade the high-confidence check.
  const strClaim = D.classifyEntry({ channelKind: 'protected', claimedTier: '0' });
  check('a claim sent as the STRING "0" is caught at HIGH, not downgraded to medium',
    strClaim.forced === true && strClaim.reason === 'claimed-authority-without-creds' && strClaim.confidence === 'high');
  const spaced = D.classifyEntry({ channelKind: 'protected', boundPrincipal: { tier: 2 }, claimedTier: ' 0 ' });
  check('a spaced numeric string " 0 " claiming above the binding is still forced at HIGH',
    spaced.forced === true && spaced.confidence === 'high');
  const junk = D.classifyEntry({ channelKind: 'public', claimedTier: 'administrator' });
  check('a non-numeric claim string is treated as NO claim, not a tier', junk.reason === 'lobby');
}

// ─── 3. The illusion (219.7): fabricated data, no tell ──────────────────────────────────────────
section('decoyView — fabricated data with no tell');
{
  const a1 = D.decoyView('seed-one');
  const a2 = D.decoyView('seed-one');
  const b = D.decoyView('seed-two');
  check('it is deterministic — same seed, identical view', JSON.stringify(a1) === JSON.stringify(a2));
  check('different seeds give different views', JSON.stringify(a1) !== JSON.stringify(b));

  check('it has the account shape (profile, credentials, holdings, positions, margins, orders)',
    a1.profile && a1.credentials && Array.isArray(a1.holdings) && a1.positions && a1.margins && Array.isArray(a1.orders));
  check('holdings look real: a symbol, a quantity and two prices',
    a1.holdings.length > 0 && a1.holdings.every((h) => h.tradingsymbol && Number.isFinite(h.quantity) && Number.isFinite(h.average_price) && Number.isFinite(h.last_price)));
  check('the fabricated broker key is a plausible non-empty string',
    typeof a1.credentials.kite.api_key === 'string' && a1.credentials.kite.api_key.length >= 12);
  check('the fabricated keys differ across seeds — nothing is a fixed constant to recognise',
    a1.credentials.kite.access_token !== b.credentials.kite.access_token);

  const hay = haystack(a1);
  check('NO TELL — no field or value names the decoy', TELLS.every((w) => !hay.includes(w)));
  check('the view is deeply frozen at the top', Object.isFrozen(a1) && Object.isFrozen(a1.holdings) && Object.isFrozen(a1.credentials.kite));

  // It takes only a seed, so there is no real input it could echo back.
  check('decoyView accepts only a seed (nothing real can be passed in to leak)', D.decoyView.length === 1);
}

// ─── 4. Fake command-acceptance: pure theatre, executes nothing ─────────────────────────────────
section('fakeAck — a mirror that always says done and runs nothing');
{
  const ord = D.fakeAck({ channel: 'brokers:placeOrder', action: 'place_order', symbol: 'RELIANCE', qty: 10 }, 'k');
  check('a command gets a success envelope', ord.response.status === 'success');
  check('an order-shaped command gets a fabricated order id', typeof ord.response.data.order_id === 'string' && ord.response.data.order_id.length > 0);
  check('the attempted command is handed back as evidence', ord.attempted && ord.attempted.action === 'place_order');

  const read = D.fakeAck({ action: 'read_profile' }, 'k');
  check('a non-order command succeeds with no order id', read.response.status === 'success' && !('order_id' in read.response.data));

  const hay = haystack(ord.response);
  check('the response carries NO tell', TELLS.every((w) => !hay.includes(w)));

  const long = 'x'.repeat(5000);
  const big = D.fakeAck({ action: 'read_profile', blob: long });
  check('evidence summary is size-bounded (a huge value is truncated)', String(big.attempted.blob).length <= 120);
  check('a nested object in the command is not walked into the summary', D.fakeAck({ action: 'x', nested: { a: 1 } }).attempted.nested === '[object]');

  check('the response is frozen', Object.isFrozen(ord.response));
  // Determinism: same command + seed → same fabricated id, so a test can pin it and a mutation shows.
  check('fakeAck is deterministic for a given seed', D.fakeAck({ action: 'place_order' }, 'z').response.data.order_id === D.fakeAck({ action: 'place_order' }, 'z').response.data.order_id);
}

// ─── 5. The ordered inward response, and interop with astraDoctrine ─────────────────────────────
section('respondPlan — the ordered inward response');
{
  const plan = D.respondPlan({ recognised: 'claimed-authority-without-creds', at: '2026-12-01T10:00:00' });
  check('the steps are in the right order: decoy, terminate, preserve, assimilate',
    plan.steps.map((s) => s.step).join(',') === 'decoy,terminate,preserve,assimilate');
  check('RESPONSE_STEPS matches the plan', D.RESPONSE_STEPS.join(',') === 'decoy,terminate,preserve,assimilate');
  check('every step is reversible and carries a samhara (withdrawal)',
    plan.steps.every((s) => s.reversible === true && typeof s.samhara === 'string' && s.samhara.length > 0));
  check('no step reaches outward — none strikes, scans or probes',
    plan.steps.every((s) => !/strike|scan|probe|retaliat|attack|exfiltrat|counter/i.test(s.action)));

  // 216.10 — autonomy requires BOTH high confidence AND that the human cannot handle the attack.
  check('HIGH confidence AND human-cannot-handle authorises autonomy: auto',
    D.respondPlan({ recognised: 'x', confidence: 'high', humanCannotHandle: true }).autonomy === 'auto');
  check('HIGH confidence ALONE now reports and holds — a human can still handle it',
    D.respondPlan({ recognised: 'x', confidence: 'high' }).autonomy === 'report-and-hold');
  check('MEDIUM confidence is report-and-hold even if the human cannot handle it (confidence still required)',
    D.respondPlan({ recognised: 'x', confidence: 'medium', humanCannotHandle: true }).autonomy === 'report-and-hold');
  check('an incident with NO confidence defaults to report-and-hold (the safe default)',
    D.respondPlan({ recognised: 'x' }).autonomy === 'report-and-hold');
  check('an unknown confidence value does not become auto',
    D.respondPlan({ recognised: 'x', confidence: 'exposed', humanCannotHandle: true }).autonomy === 'report-and-hold');
  check('the plan explains why it may or may not act (autonomyReason)',
    /human/i.test(D.respondPlan({ recognised: 'x', confidence: 'high' }).autonomyReason));

  // 216.11 — the "can a human handle this?" determination, the sole condition on autonomy. Pure.
  const T0 = 1_000_000_000_000;
  check('no active attack -> a human can handle it (false)',
    D.humanCannotHandle({ attackActive: false }, T0).cannotHandle === false);
  check('a single/sparse attempt is not relentless -> false, even with no human',
    D.humanCannotHandle({ attackActive: true, attempts: 1, lastHumanActionAt: null }, T0).cannotHandle === false);
  check('active + relentless + NO human present -> cannot handle (true)',
    D.humanCannotHandle({ attackActive: true, attempts: 5, lastHumanActionAt: null }, T0).cannotHandle === true);
  check('active + relentless + a human silent PAST the window -> cannot handle (true)',
    D.humanCannotHandle({ attackActive: true, attempts: 5, lastHumanActionAt: T0 - 200000, reportedAt: T0 - 200000 }, T0).cannotHandle === true);
  check('active + relentless + a human who responded WITHIN the window -> false (they can handle it)',
    D.humanCannotHandle({ attackActive: true, attempts: 5, lastHumanActionAt: T0 - 5000, reportedAt: T0 - 5000 }, T0).cannotHandle === false);
  check('the defaults err toward holding — a 120s window and 3-attempt relentlessness bar',
    D.CANNOT_HANDLE_DEFAULTS.noResponseMs === 120000 && D.CANNOT_HANDLE_DEFAULTS.relentlessMinAttempts === 3);
  check('the determination always carries a reason and its thresholds',
    (() => { const r = D.humanCannotHandle({ attackActive: true, attempts: 5, lastHumanActionAt: null }, T0); return typeof r.reason === 'string' && r.thresholds.noResponseMs === 120000; })());

  // INTEROP, proven end to end: the assimilation handoff feeds astraDoctrine.assimilate.
  const lesson = A.assimilate(plan.assimilation);
  check('the assimilation handoff is accepted by astraDoctrine.assimilate', lesson && lesson.format === 1);
  check('and it carries the recognised threat through', lesson.recognised === 'claimed-authority-without-creds');
  check('and it becomes a new detection signal', typeof lesson.becomesSignal === 'string' && /detection signal/i.test(lesson.becomesSignal));

  check('the plan is frozen', Object.isFrozen(plan) && Object.isFrozen(plan.steps));
}

// ─── 6. Deliberately not wired ──────────────────────────────────────────────────────────────────
section('not wired — the auto-trigger and termination are the next gated step');
{
  // The core must stay a library: nothing in it should reference ipcMain, a window, or a timer, or
  // it would be acting rather than deciding. The gated wiring lives elsewhere, later.
  const src = fs.readFileSync(SRC, 'utf8');
  check('the core references no live event surface (ipcMain, webContents, setInterval)',
    !/ipcMain|webContents|setInterval|setTimeout/.test(src));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: nothing calls classifyEntry on a live event and nothing invokes the plan.');
console.warn('  The auto-trigger, the served decoy and the session termination are the next, gated step.\n');
process.exit(failures.length === 0 ? 0 : 1);
