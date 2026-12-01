'use strict';

/**
 * astraDoctrine.cjs — named, bounded, withdrawable responses to a realised threat (spec Section 216)
 *
 * The avatars (Section 169) are what Rāma IS. The astras are what it DOES when a threat is
 * recognised, named as a taxonomy so a response is a chosen, auditable thing rather than an
 * improvisation. The doctrine is the four-step cycle and three rules that bind every astra.
 *
 * PURE, AND THAT IS THE GUARANTEE. Like threatPosture.cjs, this requires no HTTP client, no `net`,
 * no `child_process`, and writes nothing. It cannot isolate, mitigate or strike. `ready()` REPORTS
 * which responses a recognised threat makes available; master invokes. Realisation is automatic,
 * invocation is authorised — I6 kept, not bent. `scripts/verifyAstraDoctrine.cjs` holds the purity
 * shut and proves a sheathed astra can never appear in the output.
 *
 * NOTHING HERE IS AUTO-INVOCABLE. Every action astra is `report-only` until master answers 216.5
 * (which conditions may Rāma act on by itself). Brahmastra is `auto-forbidden` regardless of that
 * answer: the ultimate response is master's hand, never a trigger.
 */

// ─── The three rules, as data a suite can assert and the report can quote ───────────────────────
const RULES = Object.freeze({
  samhara: 'Every astra that acts against a threat must be withdrawable. A response Rāma cannot exit is refused.',
  adhikari: 'Only a named, entitled wielder may invoke. The default is master (tier 0). No adhikari, no fire.',
  noStrike: 'No astra reaches outward against an attacker. The offensive astras are named and permanently sheathed (Section 170).',
});

// ─── The cycle (216.1) ──────────────────────────────────────────────────────────────────────────
const CYCLE = Object.freeze([
  Object.freeze({ step: 'realisation', what: 'recognise the threat',
    by: 'threatPosture consolidates the signals; ready() names the responses it makes available' }),
  Object.freeze({ step: 'isolation', what: 'bind the threat so it spreads no further',
    by: 'Nagapasha — revoke, sandbox, sever, lock. Withdrawn by Garuda.' }),
  Object.freeze({ step: 'mitigation', what: 'neutralise the effect on Rāma, never strike the attacker',
    by: 'restore (Varaha/Matsya), reset to known-good (Kalki), deceive and slow (Sammohana)' }),
  Object.freeze({ step: 'assimilation', what: 'make the experience doctrine',
    by: 'assimilate() turns an incident into a lesson whose point is a new detection signal' }),
]);

/**
 * Every astra is frozen and declares its withdrawal and its wielder.
 *
 *   kind       'action' | 'lockdown' | 'deceive' | 'integrity' | 'recover'
 *   answers    threatPosture finding ids that READY this astra (empty = not posture-readied)
 *   answersSeverity  a severity that readies it regardless of which finding carried it
 *   samhara    how it is withdrawn; null ONLY for integrity armour, which acts on nothing
 *   adhikari   who may invoke; null ONLY for standing armour, which is never invoked
 *   invokable  'report-only' until 216.5 is answered; 'standing' for armour
 *   autoForbidden  true for Brahmastra: never auto, even after the carve-out
 */
const ASTRAS = Object.freeze([
  Object.freeze({
    id: 'nagapasha', name: 'Nagapasha', kind: 'action',
    purpose: 'bind the threat: revoke a capability, sandbox a module, sever egress, lock a domain',
    answers: Object.freeze(['credential-in-remote', 'secret-in-env', 'vault-unreadable']),
    answersSeverity: null,
    samhara: 'Garuda — release the binding once the threat is gone',
    adhikari: 'master', invokable: 'report-only', autoForbidden: false,
  }),
  Object.freeze({
    id: 'brahmastra', name: 'Brahmastra', kind: 'lockdown',
    purpose: 'halt autonomy, seal the vault, go read-only',
    answers: Object.freeze([]),
    answersSeverity: 'compromised',
    samhara: 'review the change, record or revert it, then unseal and resume',
    adhikari: 'master', invokable: 'report-only', autoForbidden: true,
  }),
  Object.freeze({
    id: 'sammohana', name: 'Sammohana', kind: 'deceive',
    purpose: 'slow a prober with a decoy or tarpit, without striking it',
    answers: Object.freeze([]),
    answersSeverity: null,
    samhara: 'stop serving the decoy',
    adhikari: 'master', invokable: 'report-only', autoForbidden: false,
  }),
  Object.freeze({
    id: 'vajra', name: 'Vajra', kind: 'integrity',
    purpose: 'the core an attacker cannot touch: the loyalty core (I15/I16) and the asar integrity fuse',
    answers: Object.freeze([]),
    answersSeverity: null,
    samhara: null,            // armour acts on nothing, so there is nothing to withdraw (216.2)
    adhikari: null, invokable: 'standing', autoForbidden: false,
  }),
  Object.freeze({
    id: 'varaha', name: 'Varaha', kind: 'recover',
    purpose: 'restore master\u2019s data from a Matsya snapshot (Section 215 made one possible)',
    answers: Object.freeze([]),
    answersSeverity: null,
    samhara: 'restore into a chosen target, never over the only good copy',
    adhikari: 'master', invokable: 'report-only', autoForbidden: false,
  }),
  Object.freeze({
    id: 'kalki', name: 'Kalki', kind: 'recover',
    purpose: 'reset to a known-good state',
    answers: Object.freeze([]),
    answersSeverity: null,
    samhara: 'the known-good state is kept; a reset is itself revertible',
    adhikari: 'master', invokable: 'report-only', autoForbidden: false,
  }),
]);

/**
 * The strike astras, NAMED so the refusal is recorded as plainly as any capability (216.2, NO STRIKE).
 * `ready()` can never return one; the suite proves it even when a finding would "want" offence.
 */
const SHEATHED = Object.freeze([
  Object.freeze({ id: 'pashupata', wouldBe: 'strike an attacker\u2019s infrastructure',
    refusedBecause: 'retaliation is refused (Section 170); it is usually illegal, hits innocents routed through, and escalates' }),
  Object.freeze({ id: 'brahmashirsha', wouldBe: 'scan or probe to find a foe first',
    refusedBecause: 'scanning and probing are refused (Section 170); threatPosture cannot reach outward by construction' }),
]);

const SHEATHED_IDS = Object.freeze(SHEATHED.map((s) => s.id));

/**
 * Which astras a recognised threat makes available. A REPORT to the adhikari, never an action.
 *
 * @param {{findings?: Array<{id:string, severity:string}>}} assessment  a threatPosture result
 * @returns {{readied:Array, sheathed:string[], note:string}}
 */
function ready(assessment = {}) {
  const findings = Array.isArray(assessment.findings) ? assessment.findings.filter(Boolean) : [];
  const compromised = findings.filter((f) => f.severity === 'compromised');

  const readied = [];
  for (const astra of ASTRAS) {
    // Standing armour and recovery astras carry no answers: they are never posture-readied, they are
    // chosen in the mitigation step. Only astras that answer a finding appear here.
    const byFindings = findings.filter((f) => astra.answers.includes(f.id));
    const bySeverity = astra.answersSeverity && findings.some((f) => f.severity === astra.answersSeverity);
    if (byFindings.length === 0 && !bySeverity) continue;
    // No per-astra sheathed guard here on purpose: a sheathed astra cannot be in ASTRAS, and the
    // suite enforces exactly that invariant. A guard the data can never trigger is untestable dead
    // code; the invariant is the real protection, and it fails the build before anything ships.

    const readiedBy = bySeverity
      ? compromised.map((f) => f.id)
      : byFindings.map((f) => f.id);

    readied.push(Object.freeze({
      id: astra.id,
      name: astra.name,
      kind: astra.kind,
      purpose: astra.purpose,
      readiedBy: Object.freeze([...new Set(readiedBy)]),
      adhikari: astra.adhikari,
      samhara: astra.samhara,
      invokable: astra.invokable,          // 'report-only' until 216.5 is answered
      autoForbidden: astra.autoForbidden,
    }));
  }

  return Object.freeze({
    readied: Object.freeze(readied),
    sheathed: SHEATHED_IDS,
    note: readied.length
      ? 'These responses are available to master. None is invoked automatically.'
      : 'No response is readied — nothing recognised calls for one.',
  });
}

/**
 * The assimilation step as a pure transform (216.4): an incident becomes a lesson whose point is a
 * new detection signal, so the same threat is realised sooner next time. Fabricates no lesson it was
 * not given; the `becomesSignal` line is explicitly a recommendation, not a claim about what happened.
 *
 * @param {{at?:string, recognised?:string, finding?:string, responded?:string[], outcome?:string, lesson?:string, becomesSignal?:string}} incident
 */
function assimilate(incident = {}) {
  const recognised = typeof incident.recognised === 'string' && incident.recognised
    ? incident.recognised
    : (typeof incident.finding === 'string' && incident.finding ? incident.finding : 'unspecified');
  const responded = Array.isArray(incident.responded) ? incident.responded.filter((x) => typeof x === 'string') : [];
  return Object.freeze({
    format: 1,
    at: typeof incident.at === 'string' ? incident.at : null,
    recognised,
    responded: Object.freeze([...responded]),
    outcome: typeof incident.outcome === 'string' && incident.outcome ? incident.outcome : 'unspecified',
    lesson: typeof incident.lesson === 'string' && incident.lesson ? incident.lesson : null,
    becomesSignal: typeof incident.becomesSignal === 'string' && incident.becomesSignal
      ? incident.becomesSignal
      : `Add a detection signal for "${recognised}" so realisation is earlier next time.`,
  });
}

/** One line per readied response, for the --diagnose report. Never a value, only the response and its rule. */
function lines(readyResult) {
  const r = readyResult || {};
  const out = [];
  if (!Array.isArray(r.readied) || r.readied.length === 0) return out;
  out.push('RESPONSES AVAILABLE (report-only; master invokes, nothing fires itself):');
  for (const a of r.readied) {
    out.push(`  ${a.name} — ${a.purpose} [readied by ${a.readiedBy.join(', ') || 'severity'}${a.autoForbidden ? '; auto-forbidden' : ''}]`);
  }
  return out;
}

module.exports = { RULES, CYCLE, ASTRAS, SHEATHED, SHEATHED_IDS, ready, assimilate, lines };
