'use strict';

/**
 * marketIntel.cjs — IPC surface for the absorbed StockMind prediction engine.
 *
 * WHAT THIS IS: the renderer-facing bridge to the Python FastAPI backend in
 * `ai_backend/` (absorbed from StockMind AI — see RAMA_AGI_MASTER_SPEC.md
 * Section 39: "absorb the engine, not the app"). This file adds no new HTTP
 * client (invariant I9 — `lib/http.cjs` is the one main-process client) and
 * no new process-spawn mechanism (`aiProcess.cjs`, built ahead of this task,
 * already owns starting/stopping the Python process).
 *
 * Every handler here:
 *   1. gates on `stockmind.*` from shared/capabilities.json via capability.cjs
 *      (deny-by-default — an unknown/missing user is refused, matching
 *      releaseChannel.cjs's pattern),
 *   2. ensures the backend is running (auto-starts it on first use so master
 *      never has to remember a separate "start backend" step),
 *   3. calls it through lib/http.cjs's postJson/getJson — the same client
 *      every other engine in this project uses.
 *
 * This process has no auth of its own (it is a pure function of
 * (symbol, OHLCV, capital, risk%) -> signals), so it is not a second
 * identity system — invariants I1-I5 are untouched by this file.
 */

const net        = require('../lib/http.cjs');
const capability = require('../lib/capability.cjs');
const aiProcess  = require('./aiProcess.cjs');

const PYTHON_PORT = process.env.STOCKMIND_PYTHON_PORT || '8001';
const BASE_URL    = `http://127.0.0.1:${PYTHON_PORT}`;

// ─── Backend lifecycle ────────────────────────────────────────────────────────
/**
 * Ensure the Python backend is up before calling it. Auto-starts it on first
 * use rather than requiring a separate action from master. Polls /health for
 * up to ~8s after spawning, since uvicorn needs a moment to bind the port.
 */
async function ensureBackendRunning() {
  const status = await aiProcess.getRunningStatus?.();
  const alreadyRunning = status?.python?.running;

  if (!alreadyRunning) {
    const started = await aiProcess.startPythonBackendPublic?.();
    if (started && started.ok === false) {
      // A start that failed outright is the clearest signal there is — report it immediately rather
      // than polling a port for 8s that nothing is listening on (Section 106).
      return {
        ok: false,
        error: `StockMind's engine could not be started: ${started.error || 'unknown reason'}`,
        diagnosis: { reason: started.error || 'the engine could not be started', remedy: '' },
        stderrTail: [],
      };
    }
  }

  // Poll /health — covers both "just spawned" and "already running but not
  // yet answering" (e.g. still importing the ensemble models).
  // 30 s, not 8: a warm start measured 4.5-5 s and the first import after an install 14 s, because the engine
  // imports scikit-learn, lightgbm and xgboost before it can answer (Section 154). The wait ends early once the
  // process is gone, since polling a port that nothing will ever listen on only delays the real diagnosis.
  const startedAt = Date.now();
  const deadline = startedAt + 30000;
  let lastError = 'Backend did not respond to /health';
  while (Date.now() < deadline) {
    const res = await net.getJson(`${BASE_URL}/health`, { timeout: 1500, retries: 0 });
    if (!res.error) return { ok: true };
    lastError = res.error;
    const live = await aiProcess.getRunningStatus?.();
    if (live && live.python && live.python.running === false && Date.now() - startedAt > 1500) break;
    await net.delay(400);
  }
  /**
   * Report WHY, not just that (spec Section 99).
   *
   * `lastError` here is a connection refusal — it describes the symptom and says nothing about the
   * cause. The cause was on the engine's stderr, which `aiProcess` used to broadcast and discard, so
   * "Backend not reachable" was undiagnosable: an ImportError from missing packages and a wrong Python
   * version produced exactly the same sentence.
   */
  /**
   * THE URL IS NEVER THE HEADLINE ANY MORE (spec Section 106).
   *
   * Master's report: *"engine is not running, showing the IP and the above message."* That was this
   * fallback firing, and it fired because `getRunningStatus` returned `diagnosis: null` for every
   * SILENT failure — it gated the diagnosis behind `lastExit || lastStderr.length`, so the branch
   * `diagnoseFailure` contains for the no-output case could not be reached. Section 99 removed the
   * undiagnosable message from the cases that produce output and left it in the case that does not.
   *
   * `diagnoseFailure` is total: every input yields a sentence, silence included. So it is called
   * directly here when the status object has nothing, and `http://127.0.0.1:8001` is demoted to a
   * detail field the ENGINE tab can show. A URL tells master where Rāma knocked; it never tells him
   * why nobody answered.
   */
  let diagnosis = null;
  let tail = [];
  let detail = `no answer from ${BASE_URL} after 8s: ${lastError}`;
  try {
    const st = await aiProcess.getRunningStatus?.();
    const py = st?.python || {};
    tail = Array.isArray(py.lastStderr) ? py.lastStderr.slice(-4) : [];
    // A live-but-silent engine reports under `notAnswering`, because at the moment the status is read
    // it is not yet a failure — it becomes one here, where we know /health never answered.
    diagnosis = py.diagnosis || py.notAnswering || null;
    if (!diagnosis && typeof aiProcess.diagnoseFailure === 'function') {
      diagnosis = aiProcess.diagnoseFailure({
        stderr: py.lastStderr || [],
        exit: py.lastExit || null,
        running: !!py.running,
        interpreter: py.interpreter || null,
        backendDir: py.backendDir || null,
      });
    }
    if (py.interpreter) detail += ` · interpreter ${py.interpreter}`;
    if (py.backendDir) detail += ` · engine dir ${py.backendDir}`;
  } catch { /* a diagnosis is still produced below */ }

  // Last resort, and it must still not be a bare URL. Reaching here means `aiProcess` itself could not
  // be questioned, which is a different fault again.
  if (!diagnosis) {
    diagnosis = {
      reason: 'the engine is not answering and its process could not be questioned',
      remedy: 'Run Rama.bat option 2 to check the Python runtime, then option 3 to create the engine '
        + 'environment and install its packages.',
    };
  }

  return {
    ok: false,
    error: `StockMind's engine is not running: ${diagnosis.reason}.`
      + (diagnosis.remedy ? ` ${diagnosis.remedy}` : ''),
    // Kept separate from the message so the UI can show the raw output without burying the remedy.
    diagnosis,
    detail,
    stderrTail: tail,
  };
}

// ─── Capability gate ──────────────────────────────────────────────────────────
function denyUnless(user, cap) {
  if (!user || !capability.can(user, cap)) {
    const who = capability.TIER_LABELS[String(user?.tier)] ?? 'unauthenticated';
    return { ok: false, error: `Access denied: "${cap}" is not available to ${who}` };
  }
  return null;
}

// ─── Requests ─────────────────────────────────────────────────────────────────
async function predict(body) {
  const gate = await ensureBackendRunning();
  if (!gate.ok) return gate;
  const res = await net.postJson(`${BASE_URL}/predict`, body);
  return res.error ? { ok: false, error: res.error, raw: res.raw } : { ok: true, data: res };
}

async function backtest(body) {
  const gate = await ensureBackendRunning();
  if (!gate.ok) return gate;
  const res = await net.postJson(`${BASE_URL}/backtest`, body);
  return res.error ? { ok: false, error: res.error, raw: res.raw } : { ok: true, data: res };
}

async function backtestPresets() {
  const gate = await ensureBackendRunning();
  if (!gate.ok) return gate;
  const res = await net.getJson(`${BASE_URL}/backtest/presets`);
  return res.error ? { ok: false, error: res.error } : { ok: true, data: res };
}

async function strategyScore(body) {
  const gate = await ensureBackendRunning();
  if (!gate.ok) return gate;
  const res = await net.postJson(`${BASE_URL}/strategy/score`, body);
  return res.error ? { ok: false, error: res.error, raw: res.raw } : { ok: true, data: res };
}

async function health() {
  const res = await net.getJson(`${BASE_URL}/health`, { timeout: 2000, retries: 0 });
  return res.error ? { ok: false, error: res.error } : { ok: true, data: res };
}

// ─── Read-only surfaces added for the chart and the panels (Section 71) ────────
//
// One helper rather than five near-identical functions. Every one of these is a GET that
// starts the backend if needed and normalises the response the same way, and five copies of
// that would drift — the same reasoning as the single feature builder in Section 69.
//
// `encodeURIComponent` on every path segment is not decoration: the symbol comes from a text
// input the master types, and `^NSEI` or a stray slash would otherwise change which route is
// hit.
async function getPath(path, { timeout = 20000 } = {}) {
  const gate = await ensureBackendRunning();
  if (!gate.ok) return gate;
  const res = await net.getJson(`${BASE_URL}${path}`, { timeout });
  return res.error ? { ok: false, error: res.error } : { ok: true, data: res };
}

async function postPath(path, body, { timeout = 120000 } = {}) {
  const gate = await ensureBackendRunning();
  if (!gate.ok) return gate;
  const res = await net.postJson(`${BASE_URL}${path}`, body || {}, { timeout });
  return res.error ? { ok: false, error: res.error, raw: res.raw } : { ok: true, data: res };
}

const sym = (s) => encodeURIComponent(String(s || '').trim().toUpperCase());

async function ohlcv({ symbol, exchange = 'NSE', interval = '1d', limit = 240, sync = false,
  fromDate = null, toDate = null, persist = true } = {}) {
  // Dates are optional and validated by shape here rather than trusted: they are interpolated into a
  // query string, and a malformed value should reach the engine as nothing rather than as garbage
  // (Section 105).
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const f = ymd(fromDate);
  const t = ymd(toDate);
  return getPath(`/ohlcv/${sym(symbol)}?exchange=${encodeURIComponent(exchange)}`
    + `&interval=${encodeURIComponent(interval)}&limit=${Number(limit) || 240}`
    + (f ? `&fromDate=${f}` : '')
    + (t ? `&toDate=${t}` : '')
    // A sync reaches out to the provider chain, so it needs a longer budget than a read.
    + `&sync=${sync ? 'true' : 'false'}`
    // Only the boolean false asks for a view-only fetch (Section 153). Anything else, "false" the
    // string included, leaves the parameter off so the engine keeps its default and every existing
    // caller behaves as before.
    + (persist === false ? '&persist=false' : ''), { timeout: sync ? 90000 : 20000 });
}

async function inventory() {
  return getPath('/store/inventory');
}

// ── Composable strategies (spec Section 103) ─────────────────────────────────
//
// `strategyBlocks` and `strategyValidate` are READS — a catalogue and a pure check, both on
// `stockmind.view`. `strategyBacktest` and `strategyCode` sit on `stockmind.request` below, beside
// `predict`: a backtest spends real engine time and produces something master may act on.

async function strategyBlocks() {
  return getPath('/strategy/blocks');
}

async function strategyValidate({ spec } = {}) {
  return postPath('/strategy/validate', { spec: spec || {} });
}

async function strategyBacktest({ spec, holdoutFrac = 0.3, minBars = 200 } = {}) {
  // A wide sweep over a deep series is minutes of work, not seconds. The timeout is generous for the
  // same reason the trial count is shown up front: master chose to search that widely.
  return postPath('/strategy/backtest',
    { spec: spec || {}, holdoutFrac, minBars }, { timeout: 300000 });
}

async function strategyCode({ spec, verdict = null, trials = 1 } = {}) {
  return postPath('/strategy/code', { spec: spec || {}, verdict, trials });
}

// The literature and the charge model (Section 113). All three are READS on `stockmind.view`: a
// catalogue, a template completed into a spec, and arithmetic over published rates. None spends engine
// time and none produces a verdict — `strategyBacktest` remains the only way to get one, so a library
// template is judged by exactly the same harness as a hand-built strategy.

async function strategyInstruments() {
  return getPath('/strategy/instruments');
}

async function strategyLibrary() {
  return getPath('/strategy/library');
}

async function strategyTemplate({ id, symbol, exchange = 'NSE', interval = '1d',
                                  capital = 100000, riskPct = 1, includeSweep = true } = {}) {
  if (!id || !symbol) return { ok: false, reason: 'a template id and a symbol are both required' };
  const q = new URLSearchParams({
    symbol, exchange, interval,
    capital: String(capital), riskPct: String(riskPct), includeSweep: String(!!includeSweep),
  });
  return getPath(`/strategy/library/${encodeURIComponent(id)}?${q}`);
}

// ─── The strategy book (Section 151) ─────────────────────────────────────────────
//
// Evolve, keep, refresh, retire, restore and remove change CPU time or stored state, so they sit on
// `stockmind.request`. Listing the book and reading what each stored rule says now are reads on
// `stockmind.view`. Nothing here places an order, and nothing runs on a timer: the renderer calls these
// when master opens the tab or presses a button (Section 151.5).
//
// Only the fields the backend route declares are forwarded. A request that carries anything else is not
// passed through, so the channel cannot be used to reach a route parameter it was never meant to set.

const EVOLVE_FIELDS = ['symbol', 'exchange', 'interval', 'capital', 'riskPct', 'instrument', 'lotSize',
  'side', 'horizon', 'explore', 'templates', 'folds'];

function pickFields(src, fields) {
  const out = {};
  for (const k of fields) {
    if (src && src[k] !== undefined && src[k] !== null && src[k] !== '') out[k] = src[k];
  }
  return out;
}

async function strategyEvolve(body = {}) {
  const b = pickFields(body, EVOLVE_FIELDS);
  if (!b.symbol) return { ok: false, reason: 'a symbol is required to evolve strategies for' };
  // Judging nine templates over a deep series, each across several folds, is minutes of work.
  return postPath('/strategy/evolve', b, { timeout: 1800000 });
}

async function bookKeep(body = {}) {
  if (!body.runId) return { ok: false, reason: 'a run id is required: keep rows of an evolve run' };
  return postPath('/strategy/book/keep', {
    runId: String(body.runId),
    ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
    demonstrated: body.demonstrated === true,
  }, { timeout: 30000 });
}

async function bookList({ includeRetired = false } = {}) {
  return getPath(`/strategy/book?includeRetired=${includeRetired === true ? 'true' : 'false'}`);
}

async function bookRefresh(body = {}) {
  return postPath('/strategy/book/refresh', {
    ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
    onlyStale: body.onlyStale !== false,
  }, { timeout: 600000 });
}

async function bookSignals() {
  return getPath('/strategy/book/signals', { timeout: 120000 });
}

function bookAct(path) {
  return async (body = {}) => {
    if (!body.id) return { ok: false, reason: 'a strategy id is required' };
    return postPath(path, { id: String(body.id), reason: String(body.reason || '').slice(0, 300) }, { timeout: 30000 });
  };
}
const bookRetire = bookAct('/strategy/book/retire');
const bookRestore = bookAct('/strategy/book/restore');
const bookRemove = bookAct('/strategy/book/remove');

async function costsRegistry() {
  return getPath('/costs/registry');
}

// The dated rate history (Section 116). A read: it reaches no network and writes nothing.
async function costsRates({ on = null } = {}) {
  return getPath(`/costs/rates${on ? `?on=${encodeURIComponent(on)}` : ''}`);
}

/**
 * Has the news changed trading charges? Master's trigger rather than a schedule.
 *
 * Returns a PROPOSAL. Nothing here applies a rate — `applied` is always false — so this is safe to call
 * whenever a news batch arrives. Gated on `stockmind.request` below because `fetch` reaches the network.
 */
async function costsWatch({ items = null, query = undefined, fetch = false } = {}) {
  return postPath('/costs/watch', { items, ...(query ? { query } : {}), fetch },
    { timeout: 120000 });
}

async function costsQuote({ instrument, entryPrice, exitPrice = null, quantity,
                            side = 'long', trades = 1 } = {}) {
  return postPath('/costs/quote', { instrument, entryPrice, exitPrice, quantity, side, trades });
}

// ─── Today: the session against the goal (Section 240) ───────────────────────────
//
// The window sends the rows Kite's trades endpoint returned. Only the fields the engine reads are
// forwarded, and at most MAX_DAY_FILLS of them, so this channel cannot carry anything else to the engine.
// The engine prices each fill with the same cost table as `/costs/quote` and stores nothing; keeping a
// record of fills is the trade store's job (238.6 step 4). A read on `stockmind.view`: it reaches no
// network and writes nothing.

const DAY_FILL_FIELDS = Object.freeze(['trade_id', 'order_id', 'tradingsymbol', 'exchange', 'product',
  'transaction_type', 'quantity', 'average_price', 'fill_timestamp', 'exchange_timestamp']);
const MAX_DAY_FILLS = 1000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

async function tradesDay({ fills = [], day = '', capital = null } = {}) {
  if (!Array.isArray(fills)) return { ok: false, reason: 'the fills must be a list of Kite trades' };
  if (fills.length > MAX_DAY_FILLS) return { ok: false, reason: `more than ${MAX_DAY_FILLS} fills in one session; not read` };
  if (typeof day !== 'string' || !ISO_DAY.test(day)) return { ok: false, reason: 'the session day must be a date (YYYY-MM-DD)' };
  const cap = Number(capital);
  return postPath('/trades/day', {
    fills: fills.map((f) => pickFields(f, DAY_FILL_FIELDS)),
    day,
    ...(capital !== null && Number.isFinite(cap) && cap > 0 ? { capital: cap } : {}),
  }, { timeout: 30000 });
}

// Named candle snapshots (Section 153). Listing and loading are reads on `stockmind.view`; saving and
// deleting change stored state, so they sit on `stockmind.request`. The window never sends bars: the
// engine rebuilds the snapshot from the same data the chart shows, so only parameters travel here.
// The name grammar is checked in this process as well as in the engine, so a malformed name is refused
// before it is placed in a URL path or a request body.
const DATASET_NAME = /^[A-Z0-9_-]{1,20}\.[A-Z0-9_-]{1,12}\.[a-z0-9_-]{1,8}\.[0-9]{8}\.[A-Za-z0-9_-]{1,40}$/;
const DATASET_LABEL = /^[A-Za-z0-9_-]{1,40}$/;
const DATASET_SAVE_FIELDS = ['symbol', 'exchange', 'interval', 'label', 'name', 'fromDate', 'toDate', 'limit', 'note'];

async function datasetList() {
  return getPath('/dataset/list');
}

async function datasetLoad({ name } = {}) {
  if (typeof name !== 'string' || !DATASET_NAME.test(name)) return { ok: false, reason: 'that is not a dataset name' };
  return getPath(`/dataset/${encodeURIComponent(name)}`, { timeout: 30000 });
}

async function datasetSave(body = {}) {
  const b = pickFields(body, DATASET_SAVE_FIELDS);
  if (!b.symbol) return { ok: false, reason: 'a symbol is required to save a dataset' };
  if (b.name !== undefined && (typeof b.name !== 'string' || !DATASET_NAME.test(b.name))) {
    return { ok: false, reason: 'that is not a dataset name' };
  }
  if (b.name === undefined && (typeof b.label !== 'string' || !DATASET_LABEL.test(b.label))) {
    return { ok: false, reason: 'a label is 1-40 letters, digits, - or _' };
  }
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : undefined);
  const out = { ...b, fromDate: ymd(b.fromDate), toDate: ymd(b.toDate) };
  if (out.fromDate === undefined) delete out.fromDate;
  if (out.toDate === undefined) delete out.toDate;
  if (out.note !== undefined) out.note = String(out.note).slice(0, 300);
  if (out.limit !== undefined) out.limit = Math.min(20000, Math.max(10, Number(out.limit) || 20000));
  // Booleans are true only for the boolean true, so a string from a form can never overwrite a dataset.
  out.overwrite = body.overwrite === true;
  out.sync = body.sync === true;
  if (Number.isInteger(body.expectBars) && body.expectBars >= 0) out.expectBars = body.expectBars;
  // A view-only re-read can reach the provider chain, so it gets the same budget as a fetch.
  return postPath('/dataset/save', out, { timeout: out.sync ? 120000 : 60000 });
}

async function datasetDelete({ name } = {}) {
  if (typeof name !== 'string' || !DATASET_NAME.test(name)) return { ok: false, reason: 'that is not a dataset name' };
  return postPath('/dataset/delete', { name }, { timeout: 30000 });
}

// Macro transmission (Section 114). `registry` and `measure` are reads on `stockmind.view`; `sync`
// reaches the network for a dozen series and sits on `stockmind.request` beside the other fetches.

async function macroRegistry() {
  return getPath('/macro/registry');
}

async function macroMeasure({ only = null } = {}) {
  const q = only ? `?only=${encodeURIComponent(Array.isArray(only) ? only.join(',') : only)}` : '';
  return getPath(`/macro/measure${q}`);
}

async function macroSync({ keys = null, years = 12 } = {}) {
  const q = new URLSearchParams({ years: String(years) });
  if (keys) q.set('keys', Array.isArray(keys) ? keys.join(',') : keys);
  // A dozen series of twelve years each is a slow call, so the timeout matches `strategyBacktest`
  // rather than the default read timeout.
  return postPath(`/macro/sync?${q}`, {}, { timeout: 300000 });
}

/**
 * Search the provider for an instrument (spec Section 102).
 *
 * A SHORT TIMEOUT ON PURPOSE. This runs on every few keystrokes, so a slow answer is worse than no
 * answer: the renderer falls back to its own offline list, and an 8s hang would leave master typing
 * into a box that shows nothing. Gated on `stockmind.view` like every other read.
 */
async function symbolSearch({ query, limit = 12 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 1) return { ok: true, data: { ok: true, results: [] } };
  return getPath(`/symbols/search?q=${encodeURIComponent(q)}&limit=${Number(limit) || 12}`,
    { timeout: 6000 });
}

async function news({ symbol, limit = 30 } = {}) {
  return getPath(`/news/${sym(symbol)}?limit=${Number(limit) || 30}`, { timeout: 45000 });
}

async function newsCoverage({ symbol, exchange = 'NSE' } = {}) {
  return getPath(`/news/coverage/${sym(symbol)}?exchange=${encodeURIComponent(exchange)}`);
}

async function newsBackfill(body) {
  // Nine years is eighteen paced GDELT calls, so this needs a much longer budget than a read.
  // It persists per year, so a timeout here still leaves whatever it managed to fetch.
  return postPath('/news/backfill', body, { timeout: 1800000 });
}

async function derivatives({ symbol, exchange = 'NSE', history = 0 } = {}) {
  return getPath(`/derivatives/${sym(symbol)}?exchange=${encodeURIComponent(exchange)}`
    + `&history=${Number(history) || 0}`);
}

async function optionChain({ symbol, expiry = null } = {}) {
  return getPath(`/derivatives/chain/${sym(symbol)}`
    + (expiry ? `?expiry=${encodeURIComponent(expiry)}` : ''), { timeout: 45000 });
}

async function outcomeStats({ symbol = null } = {}) {
  return getPath(`/outcomes/stats${symbol ? `?symbol=${sym(symbol)}` : ''}`);
}

async function modelsStatus() {
  return getPath('/models');
}

// ── Multi-horizon (Section 73) ────────────────────────────────────────────────

async function horizonsList() {
  return getPath('/horizons');
}

async function predictMulti({ symbol, exchange = 'NSE', horizons = null, sync = false } = {}) {
  const q = [`exchange=${encodeURIComponent(exchange)}`];
  if (horizons) q.push(`horizons=${encodeURIComponent(horizons)}`);
  if (sync) q.push('sync=true');
  // A sync may fetch two years of hourly bars, so it needs a longer budget than a read.
  return getPath(`/predict/multi/${sym(symbol)}?${q.join('&')}`,
    { timeout: sync ? 120000 : 30000 });
}

async function trainHorizons(body) {
  // Up to three horizons, each fitting several models over thousands of rows.
  return postPath('/train/horizons', body, { timeout: 1800000 });
}

// ─── Position ledger (Section 74) ────────────────────────────────────────────
//
// Reads are cheap local file reads plus a mark-to-market against stored bars. Writes are
// master asserting a fact about his own capital, which is why they carry `stockmind.config`
// below rather than the viewer or request gate.

async function ledgerPositions({ status = null, symbol = null, interval = '1d' } = {}) {
  const q = [`interval=${encodeURIComponent(interval)}`];
  if (status) q.push(`status=${encodeURIComponent(status)}`);
  if (symbol) q.push(`symbol=${encodeURIComponent(symbol)}`);
  return getPath(`/ledger/positions?${q.join('&')}`);
}

async function ledgerPortfolio({ interval = '1d' } = {}) {
  return getPath(`/ledger/portfolio?interval=${encodeURIComponent(interval)}`);
}

async function ledgerPosition({ positionId, interval = '1d' } = {}) {
  return getPath(`/ledger/position/${encodeURIComponent(String(positionId || ''))}`
    + `?interval=${encodeURIComponent(interval)}`);
}

// 30s, not the 120s default: these are local file writes, so a long hang means something is
// wrong rather than something is slow, and master should be told quickly.
async function ledgerOpen(body)        { return postPath('/ledger/open', body, { timeout: 30000 }); }
async function ledgerFill(body)        { return postPath('/ledger/fill', body, { timeout: 30000 }); }
async function ledgerClose(body)       { return postPath('/ledger/close', body, { timeout: 30000 }); }
async function ledgerRemoveFill(body)  { return postPath('/ledger/fill/remove', body, { timeout: 30000 }); }
async function ledgerSetThesis(body)   { return postPath('/ledger/thesis', body, { timeout: 30000 }); }
async function ledgerNote(body)        { return postPath('/ledger/note', body, { timeout: 30000 }); }

// ─── Alerts (Section 75) ─────────────────────────────────────────────────────
//
// `stockmind.view`, deliberately the LOWEST StockMind gate. Reading a warning about one's own
// position is not a privileged action, and putting capital protection behind a higher tier
// than the ability to request a signal would be exactly the wrong way round.

async function alertsFor({ symbol = null, includePrediction = false, interval = '1d' } = {}) {
  const q = [`interval=${encodeURIComponent(interval)}`];
  if (symbol) q.push(`symbol=${encodeURIComponent(symbol)}`);
  if (includePrediction) q.push('includePrediction=true');
  // With predictions it runs the models for every held symbol, so it needs a real budget.
  return getPath(`/alerts?${q.join('&')}`, { timeout: includePrediction ? 120000 : 30000 });
}

async function alertEntitlement() { return getPath('/alerts/entitlement'); }

// ─── Justification and warnings (Section 76) ─────────────────────────────────
//
// Also `stockmind.view`: understanding WHY must not cost a higher tier than being told WHAT.

async function explain({ symbol, exchange = 'NSE', includePrediction = true,
  includeLive = false, interval = '1d', includePositions = true } = {}) {
  const q = [`exchange=${encodeURIComponent(exchange)}`,
    `interval=${encodeURIComponent(interval)}`,
    `includePrediction=${includePrediction ? 'true' : 'false'}`,
    `includePositions=${includePositions ? 'true' : 'false'}`];
  if (includeLive) q.push('includeLive=true');
  // The live path fetches the delivery report and headlines, so it needs a real budget.
  return getPath(`/explain/${sym(symbol)}?${q.join('&')}`,
    { timeout: includeLive ? 120000 : 45000 });
}

async function explainCorrelations({ symbol, exchange = 'NSE', against = null,
  lookback = 120 } = {}) {
  const q = [`exchange=${encodeURIComponent(exchange)}`, `lookback=${Number(lookback) || 120}`];
  if (against) q.push(`against=${encodeURIComponent(against)}`);
  return getPath(`/explain/${sym(symbol)}/correlations?${q.join('&')}`);
}

// ─── Projection cone and risk ruler (Section 78) ─────────────────────────────

/**
 * `interval` asks for the cone on the bars the chart is actually showing (Section 117).
 *
 * Without it the horizon decided the interval, and only `60m` mapped to an intraday horizon — so a
 * 30m chart received a cone measured on DAILY bars, whose date-string times cannot share a chart with
 * 30m epoch-second times. Section 110 made 30m the default, which turned that into a projection that
 * always failed.
 */
async function forecast({ symbol, exchange = 'NSE', horizon = 'swing', probability = null,
  stop = null, target = null, entry = null, lookback = 120,
  interval = null, bars = null } = {}) {
  const q = [`exchange=${encodeURIComponent(exchange)}`,
    `horizon=${encodeURIComponent(horizon)}`, `lookback=${Number(lookback) || 120}`];
  if (interval) q.push(`interval=${encodeURIComponent(interval)}`);
  if (Number.isFinite(Number(bars)) && Number(bars) > 0) q.push(`bars=${Number(bars)}`);
  for (const [k, v] of Object.entries({ probability, stop, target, entry })) {
    if (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) {
      q.push(`${k}=${encodeURIComponent(Number(v))}`);
    }
  }
  return getPath(`/forecast/${sym(symbol)}?${q.join('&')}`);
}

async function volatility({ symbol, exchange = 'NSE', interval = '1d', lookback = 120 } = {}) {
  return getPath(`/volatility/${sym(symbol)}?exchange=${encodeURIComponent(exchange)}`
    + `&interval=${encodeURIComponent(interval)}&lookback=${Number(lookback) || 120}`);
}

async function ledgerSetStyle(body) { return postPath('/ledger/style', body, { timeout: 30000 }); }

// ─── Register IPC ───────────────────────────────────────────────────────────
function register(ipcMain) {
  ipcMain.handle('market:predict', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await predict(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:backtest', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await backtest(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:backtest-presets', async (_e, { user } = {}) => {
    const denied = denyUnless(user, 'stockmind.view');
    if (denied) return denied;
    try { return await backtestPresets(); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:strategy-score', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await strategyScore(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // A backtest spends real engine time and produces something master may act on, so it sits on
  // `stockmind.request` beside `predict` rather than on the read gate (Section 103).
  ipcMain.handle('market:strategy-backtest', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await strategyBacktest(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });
  // Fetching a dozen twelve-year series reaches the network repeatedly, so it sits on the request gate
  // beside the other fetches rather than on the read gate the measurement uses (Section 114).
  // Reaches the news, and optionally the rate pages, so it is a request rather than a read. It still
  // cannot change a rate: the route returns a proposal with `applied: false` (Section 116).
  ipcMain.handle('market:costs-watch', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await costsWatch(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:macro-sync', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await macroSync(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // The strategy book (Section 151). Each of these spends engine time or changes stored state, so each is a
  // request. Retiring and removing are master's acts: nothing in the backend calls them on its own.
  const bookWrites = {
    'market:strategy-evolve': strategyEvolve,
    'market:book-keep':       bookKeep,
    'market:book-refresh':    bookRefresh,
    'market:book-retire':     bookRetire,
    'market:book-restore':    bookRestore,
    'market:book-remove':     bookRemove,
  };
  for (const [channel, fn] of Object.entries(bookWrites)) {
    ipcMain.handle(channel, async (_e, { user, ...body } = {}) => {
      const denied = denyUnless(user, 'stockmind.request');
      if (denied) return denied;
      try { return await fn(body); }
      catch (err) { return { ok: false, error: err.message }; }
    });
  }

  // Saving or deleting a named snapshot changes stored state, so each is a request (Section 153). The
  // snapshot never feeds the engine: loading one only draws it.
  ipcMain.handle('market:dataset-save', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await datasetSave(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:dataset-delete', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await datasetDelete(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:strategy-code', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await strategyCode(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('market:health', async (_e, { user } = {}) => {
    const denied = denyUnless(user, 'stockmind.view');
    if (denied) return denied;
    try { return await health(); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // ── Read-only surfaces (Section 71) ─────────────────────────────────────────
  //
  // All gated on `stockmind.view`, not `stockmind.request`: these read data that is already
  // held or already public, and none of them produce a trade signal. `market:ohlcv` with
  // `sync: true` is the one that reaches the network, and it still only fetches public price
  // history into the local store.
  //
  // CHANNEL PREFIX IS `market:`, NOT `stockmind:`. The `stockmind:` prefix is allowlisted in
  // preload.cjs and unused; adding it here would split one subsystem across two prefixes
  // while `marketIntel` remains the single bridge object. Ledger row 19 exists because
  // subsystems were once duplicated that way.
  const readOnly = {
    'market:ohlcv':           ohlcv,
    'market:inventory':       inventory,
    'market:symbol-search':   symbolSearch,
    'market:strategy-blocks': strategyBlocks,
    'market:strategy-validate': strategyValidate,
    'market:strategy-instruments': strategyInstruments,
    'market:strategy-library': strategyLibrary,
    'market:strategy-template': strategyTemplate,
    'market:book-list':       bookList,
    'market:book-signals':    bookSignals,
    'market:trades-day':      tradesDay,
    'market:dataset-list':    datasetList,
    'market:dataset-load':    datasetLoad,
    'market:costs-registry':  costsRegistry,
    'market:costs-rates':     costsRates,
    'market:costs-quote':     costsQuote,
    'market:macro-registry':  macroRegistry,
    'market:macro-measure':   macroMeasure,
    'market:news':            news,
    'market:news-coverage':   newsCoverage,
    'market:derivatives':     derivatives,
    'market:option-chain':    optionChain,
    'market:outcome-stats':   outcomeStats,
    'market:models':          modelsStatus,
    'market:horizons':        horizonsList,
    'market:predict-multi':   predictMulti,
    'market:ledger-positions': ledgerPositions,
    'market:ledger-portfolio': ledgerPortfolio,
    'market:ledger-position':  ledgerPosition,
    'market:alerts':           alertsFor,
    'market:alert-entitlement': alertEntitlement,
    'market:explain':          explain,
    'market:explain-correlations': explainCorrelations,
    'market:forecast':         forecast,
    'market:volatility':       volatility,
  };
  for (const [channel, fn] of Object.entries(readOnly)) {
    ipcMain.handle(channel, async (_e, { user, ...args } = {}) => {
      const denied = denyUnless(user, 'stockmind.view');
      if (denied) return denied;
      try { return await fn(args); }
      catch (err) { return { ok: false, error: err.message }; }
    });
  }

  // Writing actions keep the stricter gate: they cost quota, CPU, or change stored state.
  ipcMain.handle('market:news-sync', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await postPath('/news/sync', body, { timeout: 90000 }); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // A deep archive pull. `stockmind.config` rather than `request`: it runs for minutes,
  // hits a third-party API that throttles, and materially changes what the models train on.
  ipcMain.handle('market:news-backfill', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.config');
    if (denied) return denied;
    try { return await newsBackfill(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:resolve-outcomes', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await postPath('/outcomes/resolve', body, { timeout: 120000 }); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:derivatives-sync', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.request');
    if (denied) return denied;
    try { return await postPath('/derivatives/sync', body, { timeout: 300000 }); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // Training gets the STRICTEST existing StockMind gate — `stockmind.config` (tier 2), not
  // `stockmind.request` (tier 3). It rewrites the artifacts every prediction then loads, so a
  // bad retrain changes what the whole engine answers, which is a configuration change rather
  // than a request. No new capability is invented for it: I8 says the matrix is defined once
  // in shared/capabilities.json, and this fits an entry that is already there.
  ipcMain.handle('market:train', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.config');
    if (denied) return denied;
    try { return await postPath('/train', body, { timeout: 900000 }); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:train-horizons', async (_e, { user, ...body } = {}) => {
    const denied = denyUnless(user, 'stockmind.config');
    if (denied) return denied;
    try { return await trainHorizons(body); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('market:scheduler-status', async (_e, { user } = {}) => {
    const denied = denyUnless(user, 'stockmind.view');
    if (denied) return denied;
    try { return { ok: true, data: schedulerStatus() }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // ── Ledger writes (Section 74) ───────────────────────────────────────────────
  //
  // `stockmind.config`, the strictest StockMind gate, not `stockmind.request`. A write here is
  // master stating what he owns; it is the record his exit alerts will be computed from, so a
  // tier that may merely ask for a signal must not be able to edit it. Deliberately stricter
  // than the read side, which sits on `stockmind.view` above.
  const ledgerWrites = {
    'market:ledger-open':        ledgerOpen,
    'market:ledger-fill':        ledgerFill,
    'market:ledger-close':       ledgerClose,
    'market:ledger-remove-fill': ledgerRemoveFill,
    'market:ledger-thesis':      ledgerSetThesis,
    'market:ledger-note':        ledgerNote,
    'market:ledger-style':       ledgerSetStyle,
  };
  for (const [channel, fn] of Object.entries(ledgerWrites)) {
    ipcMain.handle(channel, async (_e, { user, ...body } = {}) => {
      const denied = denyUnless(user, 'stockmind.config');
      if (denied) return denied;
      try { return await fn(body); }
      catch (err) { return { ok: false, error: err.message }; }
    });
  }
}

// ─── The scheduler that makes the loops actually run (Section 71) ─────────────
//
// Sections 68 and 70 both end with the same outstanding item: `/outcomes/resolve` and
// `/news/sync` exist and nothing calls them. Without a schedule, the learning loop never
// resolves a claim and the news series never accumulates a second day — both features are
// built, neither functions. Master's standing instruction is that the installed app should
// take care of itself, so this closes it here.
//
// NO CAPABILITY GATE, DELIBERATELY, AND IT IS NOT A HOLE. `denyUnless` protects the RENDERER
// boundary: it stops a low-tier UI caller reaching a privileged action. This is main-process
// housekeeping with no session behind it, calling the same read-and-store endpoints. Passing
// a fabricated user object to satisfy a gate would be the actual hole — inventing an identity
// is exactly what `server/index.cjs` was corrected for in Section 59.
//
// What it will and will not do:
//   - It only calls endpoints that read public data into the local store, plus outcome
//     resolution, which is arithmetic over bars already held.
//   - It never trains, never predicts, and never touches money or credentials.
//   - It does not start the backend. `ensureBackendRunning` would spawn Python on a timer
//     even if master never opened StockMind, which is not housekeeping, it is a decision.
//     So each tick checks whether the backend is ALREADY up and returns quietly if not.

let timers = [];
let lastRun = { resolve: null, news: null };

const SCHEDULE = {
  // Outcomes first and more often: resolution is local arithmetic over stored bars, it costs
  // nothing external, and until a claim resolves nothing can be learned from it.
  resolveEveryMs: 6 * 60 * 60 * 1000,
  // Once a day is the right cadence for news: the series is keyed by date, so a second run
  // on the same day re-fetches the same headlines and merges into the same row.
  newsEveryMs:    24 * 60 * 60 * 1000,
  // Long enough after launch that startup is finished and master's first interaction is not
  // competing with a background fetch.
  firstDelayMs:   5 * 60 * 1000,
  newsSymbols:    ['NIFTY50', 'BANKNIFTY'],
};

async function backendAlreadyUp() {
  const status = await aiProcess.getRunningStatus?.();
  if (!status?.python?.running) return false;
  const res = await net.getJson(`${BASE_URL}/health`, { timeout: 1500, retries: 0 });
  return !res.error;
}

/**
 * Is autonomy explicitly halted? Consulted at the top of a SCHEDULED tick (Section 150.2).
 * If the stop module cannot be read the answer is "no": this is pre-existing work, and a stop that
 * cannot load must not silently disable it (Section 132's posture for the work that already ships).
 */
function autonomyHalted() {
  try { return require('../lib/autonomyStop.cjs').isHalted() === true; } catch { return false; }
}

async function tickResolveOutcomes() {
  if (autonomyHalted()) return { skipped: 'autonomy halted' };
  if (!await backendAlreadyUp()) return { skipped: 'backend not running' };
  const res = await net.postJson(`${BASE_URL}/outcomes/resolve`,
    { learn: true }, { timeout: 120000 });
  lastRun.resolve = new Date().toISOString();
  if (res.error) {
    console.warn(`[marketIntel] scheduled outcome resolution failed: ${res.error}`);
    return { error: res.error };
  }
  const r = res.resolve || {};
  const l = res.learn || {};
  if (r.resolved || l.learned) {
    console.warn(`[marketIntel] resolved ${r.resolved || 0} outcome(s), learned ${l.learned || 0}`);
  }
  return { resolved: r.resolved || 0, learned: l.learned || 0 };
}

async function tickSyncNews() {
  if (autonomyHalted()) return { skipped: 'autonomy halted' };
  if (!await backendAlreadyUp()) return { skipped: 'backend not running' };
  const out = [];
  for (const symbol of SCHEDULE.newsSymbols) {
    const res = await net.postJson(`${BASE_URL}/news/sync`, { symbol }, { timeout: 90000 });
    out.push(res.error ? { symbol, error: res.error } : { symbol, recorded: res.recorded });
    // Spaced so several symbols do not hit the same feeds simultaneously.
    await net.delay(2000);
  }
  lastRun.news = new Date().toISOString();
  return { symbols: out };
}

/**
 * Start the background loops. Idempotent — calling twice does not double the timers, which
 * would double every outcome's influence on the learned weights (Section 68's exactly-once
 * property protects the records, not the schedule).
 */
function startScheduler() {
  if (timers.length) return { ok: true, alreadyRunning: true };
  if (process.env.RAMA_DISABLE_MARKET_SCHEDULER === '1') {
    return { ok: true, disabled: 'RAMA_DISABLE_MARKET_SCHEDULER=1' };
  }

  const safely = (label, fn) => async () => {
    try { await fn(); }
    catch (err) { console.warn(`[marketIntel] scheduled ${label} threw: ${err.message}`); }
  };

  const kick = setTimeout(() => {
    safely('outcome resolution', tickResolveOutcomes)();
    safely('news sync', tickSyncNews)();
  }, SCHEDULE.firstDelayMs);
  // `unref` so a pending timer can never hold the app open on quit.
  kick.unref?.();

  const t1 = setInterval(safely('outcome resolution', tickResolveOutcomes), SCHEDULE.resolveEveryMs);
  const t2 = setInterval(safely('news sync', tickSyncNews), SCHEDULE.newsEveryMs);
  t1.unref?.();
  t2.unref?.();
  timers = [kick, t1, t2];

  console.warn(`[marketIntel] scheduler armed — outcomes every `
    + `${SCHEDULE.resolveEveryMs / 3600000}h, news every ${SCHEDULE.newsEveryMs / 3600000}h, `
    + `first run in ${SCHEDULE.firstDelayMs / 60000} min`);
  return { ok: true, schedule: SCHEDULE };
}

function stopScheduler() {
  for (const t of timers) { clearTimeout(t); clearInterval(t); }
  timers = [];
  return { ok: true };
}

function schedulerStatus() {
  return {
    running: timers.length > 0,
    disabled: process.env.RAMA_DISABLE_MARKET_SCHEDULER === '1',
    lastRun,
    schedule: SCHEDULE,
  };
}

module.exports = {
  postPath, getPath,
  register, predict, backtest, backtestPresets, strategyScore, health,
  ohlcv, inventory, symbolSearch, news, newsCoverage, newsBackfill, derivatives, optionChain,
  strategyBlocks, strategyValidate, strategyBacktest, strategyCode,
  strategyEvolve, bookKeep, bookList, bookRefresh, bookSignals, bookRetire, bookRestore, bookRemove,
  tradesDay,
  datasetList, datasetLoad, datasetSave, datasetDelete,
  outcomeStats, modelsStatus, horizonsList, predictMulti, trainHorizons,
  startScheduler, stopScheduler, schedulerStatus,
  tickResolveOutcomes, tickSyncNews,
};
