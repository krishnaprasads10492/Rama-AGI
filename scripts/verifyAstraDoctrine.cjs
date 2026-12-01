'use strict';

/**
 * verifyAstraDoctrine.cjs — the astra taxonomy, its three rules, and the report it produces (Section 216)
 *
 * The claims that matter are the three rules made structural — every acting astra is withdrawable,
 * every invocable one has a wielder, nothing is auto-invocable — and the one that the whole "good
 * offense" framing turns on: a SHEATHED (offensive) astra can never be readied, even by a threat
 * that would most "want" one. The realisation step is proven end to end against a REAL threatPosture
 * assessment, so the two modules actually interoperate rather than agreeing on paper.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const A = require(path.join(ROOT, 'electron/lib/astraDoctrine.cjs'));
const tp = require(path.join(ROOT, 'electron/lib/threatPosture.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);

console.warn('\n  THE ASTRA DOCTRINE (Section 216)\n');

// ─── 1. The three rules, made structural ───────────────────────────────────────────────────────
section('the three rules');
{
  check('all three rules are stated', !!(A.RULES.samhara && A.RULES.adhikari && A.RULES.noStrike));
  check('the no-strike rule cites the refusal it rests on', /170/.test(A.RULES.noStrike));

  // SAMHARA: every astra that ACTS against a threat is withdrawable. Only integrity armour is exempt.
  const acting = A.ASTRAS.filter((a) => a.kind !== 'integrity');
  check('every acting astra declares a samhara (withdrawal)',
    acting.every((a) => typeof a.samhara === 'string' && a.samhara.length > 0),
    acting.filter((a) => !a.samhara).map((a) => a.id).join());
  const armour = A.ASTRAS.filter((a) => a.kind === 'integrity');
  check('integrity armour is the ONLY astra exempt from samhara',
    armour.length >= 1 && armour.every((a) => a.samhara === null),
    armour.map((a) => a.id).join());

  // ADHIKARI: everything that can be invoked has a wielder. Only standing armour is never invoked.
  const invocable = A.ASTRAS.filter((a) => a.invokable !== 'standing');
  check('every invocable astra has an adhikari', invocable.every((a) => a.adhikari === 'master'),
    invocable.filter((a) => a.adhikari !== 'master').map((a) => a.id).join());
  check('standing armour has no adhikari, because it is never invoked',
    armour.every((a) => a.adhikari === null));

  // NOTHING AUTO. Every action astra is report-only until 216.5, and Brahmastra stays forbidden.
  check('no acting astra is auto-invocable yet',
    acting.every((a) => a.invokable === 'report-only'),
    acting.filter((a) => a.invokable !== 'report-only').map((a) => `${a.id}:${a.invokable}`).join());
  const brahmastra = A.ASTRAS.find((a) => a.id === 'brahmastra');
  check('Brahmastra is auto-forbidden, not merely report-only', brahmastra && brahmastra.autoForbidden === true);
  check('and it is the ONLY auto-forbidden astra', A.ASTRAS.filter((a) => a.autoForbidden).map((a) => a.id).join() === 'brahmastra');
  check('every astra is frozen', A.ASTRAS.every((a) => Object.isFrozen(a)));
}

// ─── 2. The sheathed astras — what Rāma will never do ────────────────────────────────────────────
section('offense is named and permanently sheathed');
{
  check('the strike astras are recorded', A.SHEATHED.length >= 2);
  check('each says what it would be and why it is refused',
    A.SHEATHED.every((s) => s.wouldBe && /170|refus|illegal|escalat/i.test(s.refusedBecause)));
  const sheathedInTaxonomy = A.ASTRAS.filter((a) => A.SHEATHED_IDS.includes(a.id));
  check('no sheathed astra is in the invocable taxonomy at all', sheathedInTaxonomy.length === 0,
    sheathedInTaxonomy.map((a) => a.id).join());
}

// ─── 3. ready(): a report, never an action ───────────────────────────────────────────────────────
section('ready() reports the available responses');
{
  const clear = A.ready({ level: 'clear', findings: [] });
  check('a clear assessment readies nothing', clear.readied.length === 0, JSON.stringify(clear.readied));
  check('and says so plainly', /nothing recognised/.test(clear.note));
  check('an empty call does not throw and readies nothing', A.ready().readied.length === 0);

  const exposed = A.ready({ findings: [{ id: 'credential-in-remote', severity: 'exposed' }] });
  const naga = exposed.readied.find((r) => r.id === 'nagapasha');
  check('an exposed credential readies Nagapasha', !!naga, JSON.stringify(exposed.readied));
  check('named by the finding that readied it', naga && naga.readiedBy.includes('credential-in-remote'));
  check('and it is report-only, with master as the wielder', naga && naga.invokable === 'report-only' && naga.adhikari === 'master');
  check('and it carries its withdrawal', naga && /Garuda/.test(naga.samhara));
  check('the note states nothing fires itself', /None is invoked automatically/.test(exposed.note));

  const compromised = A.ready({ findings: [{ id: 'tripwire-unapproved', severity: 'compromised' }] });
  const brah = compromised.readied.find((r) => r.id === 'brahmastra');
  check('a compromised finding readies Brahmastra', !!brah);
  check('readied by severity, carrying the finding id', brah && brah.readiedBy.includes('tripwire-unapproved'));
  check('and it is auto-forbidden even when readied', brah && brah.autoForbidden === true);

  // THE ROW THE WHOLE "GOOD OFFENSE" FRAMING TURNS ON.
  const everything = A.ready({ findings: [
    { id: 'tripwire-unapproved', severity: 'compromised' },
    { id: 'credential-in-remote', severity: 'exposed' },
    { id: 'vault-unreadable', severity: 'exposed' },
    { id: 'secret-in-env', severity: 'exposed' },
  ] });
  check('no sheathed (offensive) astra is EVER readied, even by a compromise',
    everything.readied.every((r) => !A.SHEATHED_IDS.includes(r.id)),
    everything.readied.map((r) => r.id).join());
  check('every readied astra is a defensive kind', everything.readied.every((r) => ['action', 'lockdown', 'deceive', 'recover'].includes(r.kind)));
  check('no readied astra claims to be invokable automatically',
    everything.readied.every((r) => r.invokable === 'report-only'));

  check('the result is frozen', Object.isFrozen(everything) && everything.readied.every((r) => Object.isFrozen(r)));
  const input = { findings: [{ id: 'secret-in-env', severity: 'exposed' }] };
  const before = JSON.stringify(input);
  A.ready(input);
  check('ready() does not mutate its input', JSON.stringify(input) === before);
  check('standing armour (Vajra) is never readied — it is chosen by nothing', !everything.readied.some((r) => r.id === 'vajra'));
  check('recovery astras are not posture-readied — they are the mitigation step', !everything.readied.some((r) => r.id === 'varaha' || r.id === 'kalki'));
}

// ─── 4. Realisation end to end, against a REAL threatPosture assessment ──────────────────────────
section('realisation: threatPosture feeds ready()');
{
  // A credential in a remote, assessed by the real module, then read by the doctrine.
  const facts = tp.gather({
    nodeVersion: '22.23.4',
    nodeFloor: () => '>=22.23.4',
    remotes: () => [{ name: 'origin', hadCredential: true }],
  });
  const posture = tp.assess(facts);
  check('threatPosture flags the credential', posture.findings.some((f) => f.id === 'credential-in-remote'));
  const readied = A.ready(posture);
  check('and the doctrine readies Nagapasha from that real assessment',
    readied.readied.some((r) => r.id === 'nagapasha'), JSON.stringify(readied.readied.map((r) => r.id)));

  // A clean posture readies nothing.
  const clean = tp.assess(tp.gather({ nodeVersion: '22.23.4', nodeFloor: () => '>=22.23.4' }));
  check('a posture with only unknowns readies no response', A.ready(clean).readied.length === 0, JSON.stringify(clean.findings.map((f) => f.id)));
}

// ─── 5. assimilate(): the fourth step, inventing nothing ─────────────────────────────────────────
section('assimilation turns an incident into a lesson');
{
  const r = A.assimilate({ at: '2026-12-01T00:00:00Z', recognised: 'credential-in-remote', responded: ['nagapasha'], outcome: 'contained', lesson: 'the token was in a remote URL' });
  check('it records what was recognised and what responded', r.recognised === 'credential-in-remote' && r.responded.includes('nagapasha'));
  check('its point is a new detection signal', /detection signal|realis/i.test(r.becomesSignal));
  check('it keeps the lesson it was given', r.lesson === 'the token was in a remote URL');
  check('and is frozen', Object.isFrozen(r) && Object.isFrozen(r.responded));

  const bare = A.assimilate({});
  check('a bare incident fabricates no lesson', bare.lesson === null, JSON.stringify(bare));
  check('and still proposes a signal, explicitly as a recommendation', typeof bare.becomesSignal === 'string' && bare.becomesSignal.length > 0);
  check('an unnamed threat is "unspecified", never guessed', bare.recognised === 'unspecified');
  check('a non-array responded is dropped, not trusted', A.assimilate({ responded: 'nagapasha' }).responded.length === 0);
}

// ─── 6. Structure: pure, and it cannot reach outward ─────────────────────────────────────────────
section('structure');
{
  const src = fs.readFileSync(path.join(ROOT, 'electron/lib/astraDoctrine.cjs'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check('requires nothing at all', !/\brequire\(/.test(code));
  check('no http, net or child_process', !/https?|child_process|\bnet\b|spawn|fetch/.test(code));
  check('writes nothing', !/writeFile|fs\.|appendFile/.test(code));
  check('no console.log', !/console\.log/.test(src));
  // The lines() helper is what --diagnose uses; it must stay report-shaped, never an instruction.
  const lines = A.lines(A.ready({ findings: [{ id: 'credential-in-remote', severity: 'exposed' }] }));
  check('lines() produces a report', lines.length >= 2 && /report-only/.test(lines[0]));
  check('and never a value or a command', lines.every((l) => !/revoke now|run |execute|rm |curl/i.test(l)));
  // NOT WIRED INTO A RENDERER YET, DELIBERATELY (Section 216.6). start.cjs's `degraded` array is
  // consumed by capabilityReport as objects, so pushing report strings there would misrender; the
  // readiness report belongs in the SecurityPanel as its own step. This row holds that the launcher
  // was NOT touched, so the claim "surfacing is deferred" cannot quietly become false.
  check('the launcher diagnose path was left untouched',
    !/astraDoctrine/.test(fs.readFileSync(path.join(ROOT, 'start.cjs'), 'utf8')));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: no astra ISOLATES or MITIGATES — every action astra is report-only until');
console.warn('  master answers 216.5. This suite proves the doctrine and the realisation report, not an act.\n');
process.exit(failures.length === 0 ? 0 : 1);
