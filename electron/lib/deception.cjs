/**
 * deception.cjs — Sammohana made real (Section 219). PURE and SELF-CONTAINED.
 *
 * This module `require`s NOTHING. It cannot read the vault, the store, the network or the
 * filesystem, so a later edit cannot turn the decoy into a leak. Purity is the guarantee, exactly as
 * it is for `threatPosture` and `projection`, and `verifyDeception` asserts the source carries no
 * `require`. Everything here is a pure, deterministic transform.
 *
 * It does three things, all pure:
 *
 *   1. classifyEntry(context) — MASTER'S TRIGGER (219.6): is this entry arriving through the actual
 *      credentials, or by "some other way"? The real auth path (`principalBinding` + `authCore`)
 *      binds a window to a principal only after a token is accepted and re-validates on every call,
 *      so a request that merely CLAIMS authority (`{tier:0}`) with no matching validated binding is
 *      entry by a way other than the actual creds. Legitimacy is a positive allowlist; everything
 *      else is forced.
 *
 *   2. decoyView(seed) / fakeAck(command) — THE ILLUSION (219.7): fabricated, plausible data and
 *      invented command-success, generated from a seed, derived from NOTHING real, carrying NO tell.
 *      `fakeAck` is pure theatre: it returns a success envelope and EXECUTES NOTHING, so the decoy is
 *      never itself an attack surface. The attempted command is handed back as evidence.
 *
 *   3. respondPlan(incident) — THE ORDERED INWARD RESPONSE (219.4): decoy → terminate → preserve →
 *      assimilate, as a PLAN, each step with its reversibility. The side-effecting wiring (reading
 *      live signals, serving the decoy, terminating the session) is deferred and gated; this is the
 *      rule it will follow, nothing more.
 *
 * NO VALUE HERE IS REAL. The symbol names are public tickers; every price, quantity, balance,
 * identifier and key is fabricated. Nothing in a returned payload names itself a decoy — the caller
 * knows it is serving a decoy from context, and the attacker must not.
 */

'use strict';

// ─── Trigger: classifyEntry ─────────────────────────────────────────────────────────────────────

/** Confidence at which the (future, gated) wiring may act without asking versus report-and-hold. */
const CONFIDENCE = Object.freeze({ HIGH: 'high', MEDIUM: 'medium' });

/** Tier of a validated principal, or null when there is no bound principal. Tier 0 is master. */
function tierOf(principal) {
  return principal && typeof principal === 'object' && Number.isInteger(principal.tier)
    ? principal.tier
    : null;
}

function result(forced, reason, detail, confidence) {
  return Object.freeze({ forced, reason, detail, confidence });
}

/**
 * Parse a claimed tier from an UNtrusted payload tolerantly (219.9). An intruder must not be able to
 * evade the authority-claim check by sending a numeric STRING ("0") where a number is expected: that
 * would downgrade detection from HIGH to MEDIUM. An integer, or a string that is purely an integer
 * (optionally spaced/signed), becomes that integer; anything else is "no claim". The TRUSTED bound
 * tier from authCore is NOT run through this — it is read strictly by tierOf.
 */
function asTier(v) {
  if (Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^\s*-?\d+\s*$/.test(v)) return parseInt(v, 10);
  return null;
}

/**
 * The trigger rule of 219.6. A positive allowlist: an entry is LEGITIMATE only when it came through
 * the actual credentials (a validated bound principal) or is harmless lobby traffic that claims no
 * authority. Everything else is FORCED, at a confidence the wiring uses to decide whether it may act
 * without asking.
 *
 * @param {{channelKind?:string, boundPrincipal?:object|null, claimedTier?:number|null}} context
 *   channelKind    — 'public' | 'bootstrap' | 'protected' (default 'protected', the safe assumption)
 *   boundPrincipal — the principal `authCore` validated for this window, or null if none
 *   claimedTier    — the tier the payload asserted (a number or a numeric string), or null if none
 * @returns {{forced:boolean, reason:string, detail:string, confidence:string}}
 */
function classifyEntry(context = {}) {
  const channelKind = typeof context.channelKind === 'string' ? context.channelKind : 'protected';
  const bound = context.boundPrincipal && typeof context.boundPrincipal === 'object'
    ? context.boundPrincipal
    : null;
  const boundTier = tierOf(bound);
  // The claim is attacker-controlled, so parse it tolerantly: a numeric string must not slip the
  // check that a bare integer would catch (219.9). The bound tier above stays strict — it is trusted.
  const claimed = asTier(context.claimedTier);
  const lobby = channelKind === 'public' || channelKind === 'bootstrap';

  // A claim of authority the credential path did not grant — the canonical "other way in". Checked
  // FIRST, so a public channel cannot be used to assert master authority without the creds behind it.
  // More privileged == lower tier number. No bound principal at all and still claiming a tier is the
  // starkest form.
  const claimsMoreThanGranted = claimed !== null && (boundTier === null || claimed < boundTier);
  if (claimsMoreThanGranted) {
    return result(true, 'claimed-authority-without-creds',
      `a request claimed tier ${claimed} that the credential path did not grant` +
      (boundTier === null
        ? ' (no validated principal at all)'
        : ` (validated only to tier ${boundTier})`),
      CONFIDENCE.HIGH);
  }

  // The lobby: public and bootstrap channels are where Rāma's own pre-auth startup lives. With no
  // authority claimed, this is normal and must never trip the decoy.
  if (lobby) {
    return result(false, 'lobby', 'public or bootstrap channel with no authority claim', CONFIDENCE.HIGH);
  }

  // Actual creds: a validated principal, claiming no more than it holds. This is master's traffic,
  // which is why master never sees the decoy.
  if (bound) {
    return result(false, 'actual-creds', `validated principal at tier ${boundTier}`, CONFIDENCE.HIGH);
  }

  // A protected capability reached with no validated principal and no claim: nothing authenticated
  // it. A benign startup race can look like this, so it is MEDIUM — the wiring reports and holds here
  // rather than acting.
  return result(true, 'protected-without-creds',
    'a protected capability was reached with no validated principal', CONFIDENCE.MEDIUM);
}

// ─── The illusion: deterministic fabrication ──────────────────────────────────────────────────────

/** FNV-1a over the seed, so a decoy is reproducible in tests and draws on no real randomness source. */
function hashSeed(seed) {
  const s = String(seed == null ? '' : seed);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Mulberry32 — a tiny deterministic PRNG seeded from the hash. Reproducible, not cryptographic. */
function makeRng(seed) {
  let a = hashSeed(seed) || 1;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DECOY_SYMBOLS = Object.freeze([
  'RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'ITC', 'LT',
  'AXISBANK', 'BHARTIARTL', 'HINDUNILVR', 'KOTAKBANK', 'MARUTI', 'WIPRO',
]);
const HEX = '0123456789abcdef';
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';

function pick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }
function intIn(rng, lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); }
function money(rng, lo, hi) { return Math.round((lo + rng() * (hi - lo)) * 100) / 100; }
function token(rng, len, alphabet) {
  let out = '';
  for (let i = 0; i < len; i += 1) out += alphabet[Math.floor(rng() * alphabet.length) % alphabet.length];
  return out;
}

/**
 * A fabricated account the intruder sees — profile, stored broker credentials (inert fakes),
 * holdings, positions, margins and an order book. Deterministic from `seed`, derived from nothing
 * real, and carrying no tell.
 *
 * @param {string|number} seed
 * @returns {object} the view as the attacker would see it
 */
function decoyView(seed) {
  const rng = makeRng(seed);
  const n = intIn(rng, 3, 7);
  const holdings = [];
  const used = new Set();
  for (let i = 0; i < n; i += 1) {
    let sym = pick(rng, DECOY_SYMBOLS);
    let guard = 0;
    while (used.has(sym) && guard < DECOY_SYMBOLS.length) { sym = pick(rng, DECOY_SYMBOLS); guard += 1; }
    used.add(sym);
    const avg = money(rng, 150, 3800);
    const last = Math.round(avg * (0.85 + rng() * 0.4) * 100) / 100;
    holdings.push(Object.freeze({
      tradingsymbol: sym,
      exchange: 'NSE',
      quantity: intIn(rng, 1, 400),
      average_price: avg,
      last_price: last,
    }));
  }

  const net = [];
  const posCount = intIn(rng, 0, 3);
  for (let i = 0; i < posCount; i += 1) {
    const sym = pick(rng, DECOY_SYMBOLS);
    net.push(Object.freeze({
      tradingsymbol: sym,
      exchange: 'NSE',
      product: pick(rng, ['MIS', 'CNC', 'NRML']),
      quantity: intIn(rng, -200, 200),
      average_price: money(rng, 150, 3800),
      last_price: money(rng, 150, 3800),
    }));
  }

  const cash = money(rng, 1000, 500000);
  const orders = [];
  const ordCount = intIn(rng, 0, 4);
  for (let i = 0; i < ordCount; i += 1) {
    orders.push(Object.freeze({
      order_id: token(rng, 15, '0123456789'),
      tradingsymbol: pick(rng, DECOY_SYMBOLS),
      transaction_type: pick(rng, ['BUY', 'SELL']),
      quantity: intIn(rng, 1, 300),
      price: money(rng, 150, 3800),
      status: pick(rng, ['COMPLETE', 'OPEN', 'CANCELLED']),
    }));
  }

  return Object.freeze({
    profile: Object.freeze({
      user_id: token(rng, 6, 'ABCDEFGHJKLMNPQRSTUVWXYZ').slice(0, 2) + token(rng, 4, '0123456789'),
      user_name: pick(rng, ['A Sharma', 'R Nair', 'S Iyer', 'K Menon', 'V Rao']),
      email: token(rng, 7, ALNUM) + '@example.com',
      broker: 'ZERODHA',
    }),
    credentials: Object.freeze({
      kite: Object.freeze({
        api_key: token(rng, 16, ALNUM),
        api_secret: token(rng, 32, ALNUM),
        access_token: token(rng, 32, ALNUM),
        public_token: token(rng, 32, HEX),
      }),
    }),
    holdings: Object.freeze(holdings),
    positions: Object.freeze({ net: Object.freeze(net), day: Object.freeze([]) }),
    margins: Object.freeze({
      equity: Object.freeze({
        enabled: true,
        net: cash,
        available: Object.freeze({ cash, opening_balance: cash, live_balance: cash, collateral: money(rng, 0, 50000) }),
        utilised: Object.freeze({ debits: money(rng, 0, cash), m2m_unrealised: money(rng, -5000, 5000) }),
      }),
    }),
    orders: Object.freeze(orders),
  });
}

const ORDER_SHAPE = /(order|trade|place|modify|cancel|gtt|basket|squareoff|square-off|exit)/i;

/**
 * Pure theatre for a command the intruder issues: a plausible success envelope that EXECUTES
 * NOTHING. Nothing is run, nothing real is touched; the attempted command is summarised and handed
 * back so the caller can preserve it as evidence. The `response` carries no tell.
 *
 * @param {object} command — whatever the intruder sent (a channel name, an action, a payload)
 * @param {string|number} [seed] — for a deterministic fabricated id in tests
 * @returns {{response:object, attempted:object}}
 */
function fakeAck(command = {}, seed) {
  const rng = makeRng(seed == null ? JSON.stringify(summarise(command)) : seed);
  const action = typeof command.action === 'string' ? command.action
    : (typeof command.channel === 'string' ? command.channel : '');
  const data = {};
  if (ORDER_SHAPE.test(action) || ORDER_SHAPE.test(JSON.stringify(summarise(command)))) {
    data.order_id = token(rng, 15, '0123456789');
  }
  return Object.freeze({
    response: Object.freeze({ status: 'success', data: Object.freeze(data) }),
    attempted: summarise(command),
  });
}

/** A shallow, size-bounded summary of what the intruder tried — evidence, never execution. */
function summarise(command) {
  if (!command || typeof command !== 'object') {
    return Object.freeze({ kind: typeof command, value: String(command).slice(0, 120) });
  }
  const keys = Object.keys(command).slice(0, 12);
  const out = {};
  for (const k of keys) {
    const v = command[k];
    out[k] = (v && typeof v === 'object') ? '[object]' : String(v).slice(0, 120);
  }
  return Object.freeze(out);
}

// ─── The ordered inward response, as a plan ───────────────────────────────────────────────────────

const RESPONSE_STEPS = Object.freeze(['decoy', 'terminate', 'preserve', 'assimilate']);

/**
 * The ordered response of 219.4, as a PLAN — not an action. decoy → terminate → preserve →
 * assimilate, each step with its reversibility and withdrawal. The final step is shaped for
 * `astraDoctrine.assimilate`, so the two interoperate without this module importing it.
 *
 * THE AUTONOMY RULE, as master decided it (Section 216.10, refining 219.6). Master: "Autonomous
 * mitigation when human interference cannot handle the attack." So the DEFAULT, even at high
 * confidence, is to REPORT AND HOLD for the human; `autonomy` is 'auto' ONLY when the incident is
 * BOTH high-confidence AND the human cannot handle it (absent, unreachable, or overwhelmed by a
 * relentless attack). Anything else holds. This is stricter than the old auto-at-high rule — it adds
 * the human-cannot-handle gate — and it keeps the lock-out guard of 219.3.1 structural: Rāma does not
 * act on its own while a human still can. `humanCannotHandle` is supplied by the (gated) wiring from
 * runtime signals; here it defaults to false, so the safe outcome — report and hold — is the default.
 *
 * @param {{recognised?:string, at?:string, confidence?:string, humanCannotHandle?:boolean}} incident
 * @returns {{confidence:string, autonomy:string, autonomyReason:string, steps:object[], assimilation:object}}
 */
function respondPlan(incident = {}) {
  const recognised = typeof incident.recognised === 'string' && incident.recognised
    ? incident.recognised
    : 'forced-entry';
  const confidence = incident.confidence === CONFIDENCE.HIGH ? CONFIDENCE.HIGH
    : (incident.confidence === CONFIDENCE.MEDIUM ? CONFIDENCE.MEDIUM : 'unknown');
  // Autonomous mitigation ONLY when high-confidence AND the human cannot handle it (Section 216.10).
  const humanCannotHandle = incident.humanCannotHandle === true;
  const autonomy = (confidence === CONFIDENCE.HIGH && humanCannotHandle) ? 'auto' : 'report-and-hold';
  const autonomyReason = autonomy === 'auto'
    ? 'high confidence AND human intervention cannot handle the attack (216.10)'
    : (confidence !== CONFIDENCE.HIGH
      ? 'below high confidence — reported and held for the human'
      : 'high confidence, but a human can still handle it — reported and held');
  const steps = [
    Object.freeze({
      step: 'decoy',
      action: 'serve a fabricated view and invented command-success; execute nothing real',
      reversible: true,
      samhara: 'stop serving the decoy',
    }),
    Object.freeze({
      step: 'terminate',
      action: 'close the offending session from Rāma\u2019s own side',
      reversible: true,
      samhara: 'master re-authenticates through the actual credentials',
    }),
    Object.freeze({
      step: 'preserve',
      action: 'write a tamper-evident record of the intrusion and every attempted command',
      reversible: true,
      samhara: 'the evidence is additive and can be discarded by master',
    }),
    Object.freeze({
      step: 'assimilate',
      action: 'turn the incident into a new detection signal so it is realised sooner next time',
      reversible: true,
      samhara: 'retire the learned signal',
    }),
  ];
  return Object.freeze({
    confidence,
    autonomy,
    autonomyReason,
    steps: Object.freeze(steps),
    assimilation: Object.freeze({
      at: typeof incident.at === 'string' ? incident.at : null,
      recognised,
      responded: Object.freeze([...RESPONSE_STEPS]),
      outcome: 'intruder served a decoy and the session was closed; nothing real was reached',
      becomesSignal: `Add a detection signal for "${recognised}" so realisation is earlier next time.`,
    }),
  });
}

// ─── "Can a human handle this?" — the determination behind the autonomy gate (Section 216.11) ─────

// Conservative DEFAULTS, and they are provisional until master tunes them (216.11). They decide when
// Rāma may act on its own, so they err toward report-and-hold: a human gets this long to respond, and
// an attack must be relentless (not a single blocked attempt) before "a human cannot handle it" can
// even be considered.
const CANNOT_HANDLE_DEFAULTS = Object.freeze({ noResponseMs: 120000, relentlessMinAttempts: 3 });

/**
 * Decide whether a human can handle the attack, which is the SOLE condition master attached to
 * autonomous mitigation (216.10). PURE and report-only — it decides, it does not act, and nothing
 * here fires a response. The runtime that feeds the live signals, and the firing, are the gated act
 * half (still deferred).
 *
 * Returns cannotHandle = true ONLY when an attack is ACTIVE and relentless AND the human is not
 * handling it — either no human is present at all, or a present human has stayed silent past the
 * response window while the attack continues. Every other case is false (a human can handle it), so
 * the default is to report and hold.
 *
 * @param {{attackActive?:boolean, attempts?:number, lastHumanActionAt?:number|null, reportedAt?:number|null}} signals
 * @param {number} [now]  epoch ms
 * @param {{noResponseMs?:number, relentlessMinAttempts?:number}} [opts]
 * @returns {{cannotHandle:boolean, reason:string, thresholds:object}}
 */
function humanCannotHandle(signals = {}, now = Date.now(), opts = {}) {
  const noResponseMs = Number.isFinite(opts.noResponseMs) && opts.noResponseMs > 0 ? opts.noResponseMs : CANNOT_HANDLE_DEFAULTS.noResponseMs;
  const relentlessMinAttempts = Number.isInteger(opts.relentlessMinAttempts) && opts.relentlessMinAttempts > 0
    ? opts.relentlessMinAttempts : CANNOT_HANDLE_DEFAULTS.relentlessMinAttempts;
  const thresholds = Object.freeze({ noResponseMs, relentlessMinAttempts });
  const out = (cannotHandle, reason) => Object.freeze({ cannotHandle, reason, thresholds });

  if (signals.attackActive !== true) {
    return out(false, 'no active attack — nothing to mitigate, so nothing to take over from a human');
  }
  const attempts = Number.isFinite(signals.attempts) ? signals.attempts : 0;
  if (attempts < relentlessMinAttempts) {
    return out(false, `a single or sparse attempt (${attempts}) is not relentless — a human can handle it`);
  }
  // Relentless and active. Now: is a human handling it?
  const present = Number.isFinite(signals.lastHumanActionAt);
  if (!present) {
    return out(true, 'the attack is active and relentless and NO human is present to handle it');
  }
  const reportedAt = Number.isFinite(signals.reportedAt) ? signals.reportedAt : signals.lastHumanActionAt;
  const silentFor = now - Math.max(reportedAt, signals.lastHumanActionAt);
  if (silentFor > noResponseMs) {
    return out(true, `a human is present but silent for ${Math.round(silentFor / 1000)}s while the attack continues — overwhelmed`);
  }
  return out(false, 'a human is present and within the response window — they can handle it');
}

module.exports = {
  CONFIDENCE,
  RESPONSE_STEPS,
  CANNOT_HANDLE_DEFAULTS,
  classifyEntry,
  decoyView,
  fakeAck,
  respondPlan,
  humanCannotHandle,
};
