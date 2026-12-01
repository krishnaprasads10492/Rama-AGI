'use strict';

/**
 * brokerConnectors.cjs — the broker data connectors, DECLARED, and checked against their own docs.
 *
 * Master: *"Rama should be able to verify documents online to update the API structure and update
 * itself to give the fields to actually add URLs and creds to utilise them."*
 *
 * WHY A SCRAPER DOES NOT AUTHOR THIS, which is the whole design decision. Reading a vendor's HTML and
 * generating the field list is the `row.target` failure class this project already paid for: a
 * generator that is confidently wrong produces fields that do not exist, and the first time anyone
 * notices is when master pastes a credential into a box for a parameter the broker never had. So the
 * structure is DECLARED DATA — the same shape `autonomyPolicy.cjs` and `repairContract.cjs` use — and
 * the docs are used to VERIFY the declaration and report DRIFT.
 *
 * Declare, verify, propose. Never scrape and trust.
 *
 * AND IT PROPOSES, IT DOES NOT SELF-APPLY. I6 and I17 are intact: `driftReport()` returns findings and
 * writes nothing. "Update itself" means Rama notices the doc moved and tells master exactly what
 * changed; it does not rewrite its own connector table, because a connector silently re-shaped from a
 * page that could have changed for any reason is a credential pointed somewhere new.
 *
 * DATA ONLY, AND THE REASON IS A PROMISE ALREADY MADE. `verifyGlossary.mjs` asserts no order channel
 * exists, and the help screen tells master Rama never places orders. A broker credential puts order
 * placement one function call away from that promise. So every connector here is `dataOnly`, every
 * declared path is checked against `ORDER_PATH` before it is accepted, and the suite fails if any
 * connector ever declares one. No broker here splits the credential: every one of them issues a
 * single token that could place orders, so the narrowing to read-only happens in the declared path
 * allowlist rather than in the credential, and `splitNote` records that fact per broker.
 *
 * CREDENTIALS ARE NAMED HERE AND STORED NOWHERE. This file declares WHICH fields a broker needs; the
 * values belong to `credentialVault.cjs`. No secret is ever a property of a connector, and
 * `fieldsFor()` returns a form description, never a value. A field is additionally marked `secret` so
 * a renderer can mask it and the egress boundary can refuse to let it leave.
 */

/** A path that places, modifies or cancels an order. Declared so the refusal is data, not vigilance. */
const ORDER_PATH = /(^|\/)(orders?|place|trade|gtt|basket|cancel|modify|exit|squareoff|square-off)(\/|$)/i;

/** What a connector field may be. A free-text `kind` is how a form becomes unvalidatable. */
const FIELD_KINDS = Object.freeze(['url', 'text', 'secret']);

/**
 * THE DECLARED CONNECTORS.
 *
 * `docsUrl` and `docsCheckedAt` are PROVENANCE, not decoration: every field below was read from that
 * page on that date, and `driftReport()` exists because a page read months ago is a claim, not a
 * fact. Pricing is the vendor's own and is recorded as a claim with its date, never as a current
 * quote.
 */
const CONNECTORS = Object.freeze([
  Object.freeze({
    id: 'kite',
    label: 'Zerodha Kite Connect',
    docsUrl: 'https://kite.trade/docs/connect/v3/',
    // RE-DATED in Section 213, after Section 206.7 found both claims below had drifted.
    docsCheckedAt: '2026-11-30',
    dataOnly: true,
    // VENDOR claim, dated. Not a quote and not re-verified at use time.
    costNote: 'vendor-stated 500 INR per month per API key for the paid Connect plan, live and '
      + 'historical data included (checked 2026-11-30)',
    // CORRECTED. This used to say the data subscription was "an add-on"; it is not. There are two
    // plans and the free one (Personal) places orders but carries NO market or historical data, so
    // the only plan that serves Rāma is the paid one, which necessarily grants order permission too.
    splitNote: 'Kite Connect is one key with no data-only tier: the free Personal plan has no market '
      + 'data, and the paid plan that does also carries order permission, so the narrowing to '
      + 'read-only happens in kiteClient.cjs rather than in the credential.',
    fields: Object.freeze([
      Object.freeze({ key: 'baseUrl', kind: 'url', label: 'API base URL', secret: false,
        declared: 'https://api.kite.trade' }),
      Object.freeze({ key: 'apiKey', kind: 'text', label: 'API key', secret: false }),
      Object.freeze({ key: 'apiSecret', kind: 'secret', label: 'API secret', secret: true }),
      Object.freeze({ key: 'accessToken', kind: 'secret', label: 'Access token (per session)', secret: true }),
    ]),
    // Only read paths. Anything that could place an order is absent BY DECLARATION.
    // What Rāma actually calls (kiteClient.cjs holds the enforced allowlist; Section 156): the token exchange, a
    // last-price lookup used only to learn an instrument token, and historical candles.
    paths: Object.freeze(['/session/token', '/quote/ltp', '/instruments/historical']),
    /**
     * Own-account READS (Section 213), declared WITH THEIR METHOD and kept apart from `paths`.
     *
     * They cannot go in `paths`: `ORDER_PATH` matches `/orders` and `/trades` whatever the method,
     * because a path list has no method to look at. Putting `GET /orders` there would make
     * `declaresOrderPath` report an order path that is in fact a read, and the only way to pass
     * would be to weaken the pattern that guards every other connector. So the method travels with
     * the path, and `declaresMutation` checks both: every entry must be a GET and none may be an
     * order-placing endpoint. Mirrors `kiteClient.ACCOUNT_READS`, and the suite asserts they match.
     */
    accountReads: Object.freeze([
      Object.freeze({ method: 'GET', path: '/user/profile' }),
      Object.freeze({ method: 'GET', path: '/user/margins' }),
      Object.freeze({ method: 'GET', path: '/portfolio/holdings' }),
      Object.freeze({ method: 'GET', path: '/portfolio/positions' }),
      Object.freeze({ method: 'GET', path: '/orders' }),
      Object.freeze({ method: 'GET', path: '/trades' }),
    ]),
  }),
  Object.freeze({
    id: 'dhan',
    label: 'DhanHQ Data API',
    docsUrl: 'https://dhanhq.co/docs/v2/',
    docsCheckedAt: '2026-11-30',
    dataOnly: true,
    costNote: 'vendor-stated 499 INR plus taxes per month for the Data API entitlement (checked 2026-11-30)',
    // CORRECTED in Section 218. This used to claim Dhan issued a separate DATA-ONLY token that could
    // not place orders. The vendor's own v2 docs show ONE access_token used by the same DhanContext
    // for both place_order and market data; the "Data API" is a paid entitlement (499 INR/mo) on that
    // same token, not a second order-forbidding credential. So Dhan is like Kite: the key can trade,
    // and the narrowing to read-only lives in the `paths` allowlist below, not in the credential.
    splitNote: 'Dhan is one access_token with no data-only tier: the same token places orders and '
      + 'reads market data, and the Data API is a paid entitlement on it rather than a separate '
      + 'read-only credential, so the narrowing to read-only happens in the declared path allowlist.',
    fields: Object.freeze([
      Object.freeze({ key: 'baseUrl', kind: 'url', label: 'API base URL', secret: false,
        declared: 'https://api.dhan.co' }),
      Object.freeze({ key: 'clientId', kind: 'text', label: 'Client ID', secret: false }),
      Object.freeze({ key: 'accessToken', kind: 'secret', label: 'Access token (per session)', secret: true }),
    ]),
    paths: Object.freeze(['/marketfeed/ltp', '/marketfeed/quote', '/marketfeed/depth',
      '/charts/historical', '/instruments']),
  }),
  Object.freeze({
    id: 'upstox',
    label: 'Upstox API',
    docsUrl: 'https://upstox.com/developer/api-documentation/',
    // RE-DATED in Section 213. The note below used to say no data-only key existed; the vendor now
    // documents one, which makes this the strongest read-only credential of the three connectors.
    docsCheckedAt: '2026-11-30',
    dataOnly: true,
    costNote: 'vendor-stated: the Analytics Token is free (checked 2026-11-30)',
    splitNote: 'Upstox issues a read-only ANALYTICS TOKEN for market data and history: vendor-stated '
      + 'as unable to place, modify or cancel orders, valid one year, generated from the Developer '
      + 'Apps page with no OAuth flow, one active per account. Prefer it over the OAuth token, which '
      + 'can trade. Portfolio and funds reads need a whitelisted static IP; market data does not.',
    fields: Object.freeze([
      Object.freeze({ key: 'baseUrl', kind: 'url', label: 'API base URL', secret: false,
        declared: 'https://api.upstox.com' }),
      Object.freeze({ key: 'apiKey', kind: 'text', label: 'API key', secret: false }),
      Object.freeze({ key: 'apiSecret', kind: 'secret', label: 'API secret', secret: true }),
      Object.freeze({ key: 'accessToken', kind: 'secret', label: 'Analytics token (read-only, preferred)', secret: true }),
    ]),
    paths: Object.freeze(['/market-quote/quotes', '/historical-candle', '/instruments']),
  }),
]);

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');

/** @returns {object|null} the declared connector, or null. */
function connector(id) {
  const key = text(id).toLowerCase();
  return CONNECTORS.find((c) => c.id === key) || null;
}

/** Every declared id, for a chooser. */
function ids() {
  return CONNECTORS.map((c) => c.id);
}

/**
 * The form master fills in — "the fields to actually add URLs and creds".
 *
 * Returns a DESCRIPTION. No value, no secret, nothing read from the vault: a renderer gets what to
 * ask for and `credentialVault` keeps what was answered.
 *
 * @returns {{ok: boolean, id?: string, label?: string, docsUrl?: string, docsCheckedAt?: string,
 *   dataOnly?: boolean, costNote?: string, splitNote?: string, fields?: Array<object>, error?: string}}
 */
function fieldsFor(id) {
  const c = connector(id);
  if (!c) return { ok: false, error: `no connector is declared for ${JSON.stringify(id)}.` };
  return {
    ok: true,
    id: c.id,
    label: c.label,
    // CARRIED TO THE FORM DELIBERATELY: master should be able to see WHICH page these fields came
    // from and WHEN, beside the boxes he is about to paste a credential into.
    docsUrl: c.docsUrl,
    docsCheckedAt: c.docsCheckedAt,
    dataOnly: c.dataOnly,
    costNote: c.costNote,
    splitNote: c.splitNote,
    fields: c.fields.map((f) => ({
      key: f.key,
      kind: f.kind,
      label: f.label,
      secret: f.secret === true,
      // A suggested default, never a stored value.
      suggested: f.declared || null,
    })),
  };
}

/** Does any declared path look like an order path? Used as a self-check, not as a filter. */
function declaresOrderPath(c) {
  if (!c || !Array.isArray(c.paths)) return false;
  return c.paths.some((p) => ORDER_PATH.test(String(p)));
}

/** Endpoints that exist only to place or stage an order — refused under any method. */
const PLACING_PATH = /(^|\/)(place|cancel|modify|exit|squareoff|square-off|gtt|basket)(\/|$)/i;

/**
 * Does a connector declare anything that could CHANGE the account? (Section 213)
 *
 * `declaresOrderPath` judges `paths`, which carry no method. This judges `accountReads`, which do:
 * a declared read is a mutation if its method is anything but GET, or if its path is one that only
 * ever places or stages an order. A connector with no `accountReads` declares no mutation.
 */
function declaresMutation(c) {
  if (!c) return false;
  if (declaresOrderPath(c)) return true;
  const reads = Array.isArray(c.accountReads) ? c.accountReads : [];
  return reads.some((r) => String(r && r.method).toUpperCase() !== 'GET' || PLACING_PATH.test(String(r && r.path)));
}

/**
 * Compare a DECLARED connector against the text of its own documentation.
 *
 * PURE: it takes the fetched text rather than fetching, so it is testable against a fixture and the
 * network is somebody else's problem. The caller fetches (Rama already has a web path) and hands the
 * text in.
 *
 * WHAT IT REPORTS, and what it refuses to do:
 *   - `missingFields` — a declared field name that no longer appears in the docs. **The most
 *     important finding, because that is the box master would be filling in for a parameter the
 *     broker has removed.**
 *   - `missingPaths` — a declared endpoint absent from the docs.
 *   - `orderPathsSeen` — order-placement paths present in the DOCS. Expected and harmless, recorded
 *     only so a reader can see the connector stayed on the read-only subset while the API offers
 *     more.
 *   - It NEVER returns a rewritten connector. There is no auto-apply, by design (I6/I17).
 *
 * An absent or too-short document is `inconclusive`, never "all clear" — a failed fetch that reads as
 * agreement is the quiet failure this whole function exists to avoid.
 *
 * @param {string} id
 * @param {string} docText
 * @returns {object}
 */
function driftReport(id, docText) {
  const c = connector(id);
  if (!c) return { ok: false, error: `no connector is declared for ${JSON.stringify(id)}.` };

  const body = typeof docText === 'string' ? docText : '';
  // A trivially short body is a failed fetch, a login wall or a redirect — not a document.
  if (body.trim().length < 200) {
    return {
      ok: true,
      id: c.id,
      inconclusive: true,
      reason: `the fetched document is ${body.trim().length} characters, which is too short to `
        + 'verify anything against. This is NOT agreement — treat the declaration as unchecked.',
      checkedAt: null,
      missingFields: [],
      missingPaths: [],
      orderPathsSeen: [],
      proposal: null,
    };
  }

  const hay = body.toLowerCase();
  const missingFields = c.fields
    .filter((f) => f.key !== 'baseUrl')
    .filter((f) => !hay.includes(f.key.toLowerCase()))
    .map((f) => f.key);
  const missingPaths = c.paths.filter((p) => !hay.includes(String(p).toLowerCase()));

  // Order paths the DOCS mention. Informational: it shows the API is wider than the connector.
  const orderPathsSeen = (body.match(/\/[a-z0-9/_-]{2,40}/gi) || [])
    .filter((p) => ORDER_PATH.test(p))
    .map((p) => p.toLowerCase())
    .filter((p, i, a) => a.indexOf(p) === i)
    .slice(0, 20);

  const drifted = missingFields.length > 0 || missingPaths.length > 0;

  return {
    ok: true,
    id: c.id,
    inconclusive: false,
    docsUrl: c.docsUrl,
    declaredAt: c.docsCheckedAt,
    drifted,
    missingFields,
    missingPaths,
    orderPathsSeen,
    // A PROPOSAL, in words, for master. Not a patch, not an edit, not a write.
    proposal: drifted
      ? `${c.label}'s documentation no longer mentions `
        + `${[...missingFields, ...missingPaths].join(', ')}. Re-read ${c.docsUrl} and update the `
        + 'declaration in electron/lib/brokerConnectors.cjs before entering or reusing a credential '
        + 'for it. Nothing has been changed automatically.'
      : null,
    note: drifted
      ? 'declared structure and documentation DISAGREE'
      : 'every declared field and path still appears in the documentation',
  };
}

module.exports = {
  CONNECTORS, ORDER_PATH, PLACING_PATH, FIELD_KINDS,
  connector, ids, fieldsFor, declaresOrderPath, declaresMutation, driftReport,
};
