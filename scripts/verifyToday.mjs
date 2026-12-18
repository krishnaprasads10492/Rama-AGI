/**
 * verifyToday.mjs — StockMind's five workspaces and the TODAY workspace (spec Section 240)
 *
 *   - the five workspaces, their order, and the two quieter views kept beside them (I11)
 *   - the instrument form only where an instrument is being chosen
 *   - TODAY: the day against its goal as the engine read it, what needs master, the kept strategies
 *     health first, and the one setup problem it names itself
 *   - every panel the old tabs held is still mounted somewhere
 *   - no sentence invites a trade, and nothing here runs on a timer
 *
 * The models are run; the page and the panel are read as source for what a render cannot show.
 */
import fs from 'fs';
import {
  WORKSPACES, VIEWS, DEFAULT_WORKSPACE, showsInstrumentForm, isWorkspace,
} from '../src/pages/StockMind/workspacesModel.js';
import {
  sessionDay, whyNoDay, dayRequest, dayView, engineLine, attentionView, strategiesToday,
  MAX_STRATEGY_ROWS, MAX_ATTENTION_ROWS,
} from '../src/pages/StockMind/todayModel.js';

let pass = 0;
let fail = 0;
const check = (label, ok, detail) => {
  if (ok) { pass += 1; console.log(`  PASS  ${label}`); } else { fail += 1; console.log(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`); }
};
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length)).replace(/(^|[^:])\/\/[^\r\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const FORBIDDEN = /\b(buy|sell|order)\b/i;

console.log('\nStockMind - five workspaces, and TODAY\n');

console.log('--- the workspaces ---');
check('five workspaces, in the order master works: TODAY, CHART, STRATEGIES, TRADES, SETUP',
  WORKSPACES.map((w) => w.id).join() === 'today,chart,strategies,trades,setup'
  && WORKSPACES.map((w) => w.label).join() === 'TODAY,CHART,STRATEGIES,TRADES,SETUP');
check('the board and the help are kept, as two views apart from them (I11)', VIEWS.map((w) => w.id).join() === 'board,help');
check('every item has a hint and a unique id', [...WORKSPACES, ...VIEWS].every((w) => w.hint && w.hint.length > 10)
  && new Set([...WORKSPACES, ...VIEWS].map((w) => w.id)).size === 7);
check('StockMind opens on TODAY', DEFAULT_WORKSPACE === 'today' && isWorkspace(DEFAULT_WORKSPACE));
check('the instrument form shows on CHART, STRATEGIES and the board only',
  ['chart', 'strategies', 'board'].every(showsInstrumentForm) && !['today', 'trades', 'setup', 'help', 'nope'].some(showsInstrumentForm));
check('the old tab ids are gone', !['strategise', 'book', 'engine', 'workspace'].some(isWorkspace));
check('the lists cannot be changed at run time', Object.isFrozen(WORKSPACES) && Object.isFrozen(VIEWS) && Object.isFrozen(WORKSPACES[0]));

console.log('\n--- the session day ---');
check('the day is the exchange\'s: 20:00 UTC on the 15th is already the 16th in India',
  sessionDay(new Date('2026-12-15T20:00:00Z')) === '2026-12-16', sessionDay(new Date('2026-12-15T20:00:00Z')));
check('and 03:00 UTC is the same day', sessionDay(new Date('2026-12-15T03:00:00Z')) === '2026-12-15');
check('an unreadable clock gives no day rather than a wrong one', sessionDay('not a date') === null);

console.log('\n--- why the day cannot be read ---');
const liveAcct = { id: 'k1', session: { state: 'live' } };
const base = { allowed: true, inBridge: true, account: liveAcct, canView: true };
check('everything in place: no reason', whyNoDay(base) === null);
check('outside the app', /desktop app/.test(whyNoDay({ ...base, inBridge: false })));
check('no StockMind permission', /cannot read StockMind/.test(whyNoDay({ ...base, canView: false })));
check('no broker permission', /cannot open/.test(whyNoDay({ ...base, allowed: false })));
check('no Zerodha account points to the banner above', /Connect Zerodha above/.test(whyNoDay({ ...base, account: null })));
check('an ended session points to the login above', /Log in above/.test(whyNoDay({ ...base, account: { id: 'k1', session: { state: 'expired' } } })));

console.log('\n--- the request ---');
const trades = [{ trade_id: '1' }];
const rq = dayRequest({ trades, funds: { equity: { net: 512345.5 } }, day: '2026-12-15' });
check('Kite\'s trades go as they came, with the day and the equity net as capital (D-d)',
  rq.ok && rq.body.fills === trades && rq.body.day === '2026-12-15' && rq.body.capital === 512345.5);
check('no funds, zero or a negative net: capital is left unknown, not guessed',
  [null, { equity: { net: 0 } }, { equity: { net: -5 } }, { equity: {} }].every((funds) => dayRequest({ trades, funds, day: 'd' }).body.capital === null));
check('no day, or trades that are not a list, are refused with a reason',
  !dayRequest({ trades, funds: null, day: null }).ok && /clock/.test(dayRequest({ trades, day: null }).reason)
  && !dayRequest({ trades: { x: 1 }, day: 'd' }).ok);

console.log('\n--- the day as the engine read it ---');
const reading = (day, extra = {}) => ({ ok: true, fills: 4, refusedFills: 0, otherDays: 0,
  scope: "Read from Kite's trades for today only.", day: { goal: 2000, lossLimit: 2000, open: {}, goalBasis: 'Rs 2,000 a day over 250 sessions is 100.0% a year on Rs 5,00,000', ...day }, ...extra });
const met = dayView(reading({ status: 'goal-met', net: 2450.4, realised: 2600, charges: 149.6, counsel: 'The goal of Rs 2,000 after charges is met.' }));
check('a met goal: the engine\'s own sentence, the net in rupees, good', met.ok && met.tone === 'good'
  && met.headline === 'The goal of Rs 2,000 after charges is met.' && met.net === '₹2,450.40', JSON.stringify(met));
check('the figures say realised, less charges, from how many fills', met.figures === '₹2,600.00 realised, less ₹149.60 in charges, from 4 fills.');
check('the goal line names both limits', met.goalLine === 'Goal ₹2,000 after charges · loss limit ₹2,000');
check('the meter: nothing made or lost sits halfway when the goal and the limit are equal', met.zeroAt === 0.5);
check('and a net past the goal is clamped to the end, not drawn off the card', met.position === 1);
const hit = dayView(reading({ status: 'loss-limit', net: -2300, realised: -2200, charges: 100, counsel: 'The day\'s loss limit of Rs 2,000 is reached.' }));
check('the loss limit reached: bad, and the meter clamped at the start', hit.tone === 'bad' && hit.position === 0 && hit.net === '-₹2,300.00');
const down = dayView(reading({ status: 'in-progress', net: -500, realised: -420, charges: 80, counsel: 'Rs 2,500 short of the goal after charges.' }));
check('in progress below zero warns; the meter sits left of the zero tick', down.tone === 'warn' && Math.abs(down.position - 0.375) < 1e-9);
const up = dayView(reading({ status: 'in-progress', net: 1000, realised: 1100, charges: 100, counsel: 'x' }));
check('in progress above zero is plain, right of the zero tick', up.tone === 'muted' && Math.abs(up.position - 0.75) < 1e-9);
const quiet = dayView(reading({ status: 'no-trades', net: 0, realised: 0, charges: 0, counsel: 'No trades today.' }, { fills: 0 }));
check('no trades: the sentence, a zero net, and no figures line', quiet.ok && quiet.figures === null && quiet.net === '₹0.00' && quiet.headline === 'No trades today.');
check('one fill is "1 fill"', /from 1 fill\./.test(dayView(reading({ status: 'in-progress', net: -20, realised: 0, charges: 20, counsel: 'x' }, { fills: 1 })).figures));
const open = dayView(reading({ status: 'in-progress', net: 10, realised: 30, charges: 20, counsel: 'x', open: { RELIANCE: 6, INFY: -3, TCS: 0 } }));
check('what is still open is named with its sign, and said not to be in the figure',
  open.openLine === 'Not paired today, so not in the figure: RELIANCE +6, INFY −3. Each is a position still open, or one opened before today.', open.openLine);
check('nothing open: no line', met.openLine === null);
const det = dayView(reading({ status: 'in-progress', net: 10, realised: 30, charges: 20, counsel: 'x' }, { refusedFills: 2, otherDays: 1 }));
check('the details carry the scope, the goal basis, and what was not counted',
  det.details.length === 4 && /today only/.test(det.details[0]) && /100\.0% a year/.test(det.details[1])
  && det.details[2] === '2 Kite rows could not be read and are not counted.' && det.details[3] === '1 fill is from another day and not counted.', JSON.stringify(det.details));
check('a clean reading has only the scope and the basis', met.details.length === 2);
check('an engine refusal is shown with its reason', dayView({ ok: false, reason: 'engine down' }).text === 'The day could not be read: engine down.'
  && dayView({ ok: false, error: 'boom' }).ok === false);
check('a reply with no day, or a status the card does not know, is not shown as a day',
  dayView({ ok: true }).ok === false && dayView(reading({ status: 'great' })).ok === false && dayView(null).ok === false);
check('no limits on the reply: no goal line and no meter, rather than invented ones',
  (() => { const v = dayView(reading({ status: 'no-trades', net: 0, goal: null, lossLimit: null, counsel: 'x' })); return v.goalLine === null && v.position === null && v.zeroAt === null; })());

console.log('\n--- what needs master ---');
check('a running engine is not a problem', engineLine({ registry: {} }) === null && engineLine(null) === null);
const el = engineLine({ error: 'connect ECONNREFUSED' });
check('a stopped engine is said once, with the act that leads to SETUP', el && /not running/.test(el.text) && el.actionLabel === 'OPEN SETUP');
const alerts = { alerts: [
  { kind: 'stop', actionable: true, severity: 'high', action: 'REVIEW', headline: 'RELIANCE is below its stop', evidence: 'close 2890 < stop 2900' },
  { kind: 'model', actionable: false, severity: 'low', action: 'NOTE', headline: 'withheld' },
  { kind: 'hold', actionable: true, severity: 'medium', action: 'REVIEW', headline: 'INFY held past its period' },
  { kind: 'conc', actionable: true, severity: 'medium', action: 'REVIEW', headline: 'Too much in one sector' },
  { kind: 'dd', actionable: true, severity: 'high', action: 'REVIEW', headline: 'Drawdown' },
] };
const at = attentionView(alerts);
check('only the alerts that may be acted on are counted (Section 75)', at.title === 'NEEDS YOUR ATTENTION (4)');
check(`the first ${MAX_ATTENTION_ROWS} are shown, and where the rest are`, at.rows.length === MAX_ATTENTION_ROWS && at.more === '1 more under TRADES.');
check('a row joins the headline and its evidence', at.rows[0].text === 'RELIANCE is below its stop · close 2890 < stop 2900' && at.rows[0].severity === 'high');
check('nothing actionable: no card at all', attentionView({ alerts: [alerts.alerts[1]] }) === null && attentionView(null) === null);

console.log('\n--- the kept strategies, health first ---');
const strat = (id, health, status = 'watch') => ({ id, name: `S${id}`, symbol: 'INFY', exchange: 'NSE', interval: '1d', status,
  baseline: {}, health: health ? { status: health, vitals: health === 'healthy' ? [] : [{ label: 'edge', verdict: health === 'sick' ? 'sick' : 'watch', why: `why ${id}` }] } : null });
check('an empty book says what to do, under which workspace', (() => { const v = strategiesToday({ strategies: [] }, {}); return v.empty && /STRATEGIES/.test(v.summary) && v.rows.length === 0; })());
check('no book at all reads as empty, not as a crash', strategiesToday(null, null).empty === true);
const book = { strategies: [strat('a', 'healthy'), strat('b', 'sick'), strat('c', null), strat('d', 'watch'), strat('e', 'healthy'), strat('r', 'sick', 'retired')] };
const sigs = { e: { state: 'conditions-met', barAgeDays: 1, lastBar: '2026-12-14' }, a: { state: 'flat', barAgeDays: 1, lastBar: '2026-12-14' } };
const st = strategiesToday(book, sigs);
check('retired strategies are left out', st.rows.every((r) => r.id !== 'r') && /^5 kept strategies/.test(st.summary));
check('the summary counts by health, worst first', st.summary === '5 kept strategies: 1 sick, 1 weakening, 1 not yet measured, 2 healthy.', st.summary);
check('the rows put sick first, then weakening, then not measured, then healthy', st.rows.map((r) => r.id).slice(0, 3).join() === 'b,d,c');
check('within one health, a rule whose conditions are met comes before a flat one', st.rows.map((r) => r.id).slice(3).join() === 'e,a', st.rows.map((r) => r.id).join());
check('each row is the book\'s own view: the same health label and rule words as STRATEGIES',
  st.rows[0].health === 'SICK' && st.rows[1].health === 'WEAKENING' && st.rows[2].health === 'NOT YET MEASURED'
  && st.rows[3].says === 'CONDITIONS MET' && st.rows[4].says === 'FLAT');
check('a row carries the first vital that is not ok', st.rows[0].why === 'edge (sick): why b' && st.rows[3].why === null);
const many = { strategies: Array.from({ length: 8 }, (_, i) => strat(String(i), 'healthy')) };
const mv = strategiesToday(many, {});
check(`at most ${MAX_STRATEGY_ROWS} rows, and where the rest are`, mv.rows.length === MAX_STRATEGY_ROWS && mv.more === '3 more under STRATEGIES → EVOLVE.');
check('one strategy is "1 kept strategy"', /^1 kept strategy:/.test(strategiesToday({ strategies: [strat('x', 'healthy')] }, {}).summary));

console.log('\n--- no sentence invites a trade ---');
const sentences = [
  ...['', { ...base, inBridge: false }, { ...base, canView: false }, { ...base, allowed: false }, { ...base, account: null },
    { ...base, account: { session: { state: 'none' } } }].map((x) => (x ? whyNoDay(x) : null)),
  el.text, met.headline, met.figures, met.goalLine, open.openLine, ...det.details, at.title, at.more,
  st.summary, mv.more, strategiesToday(null).summary, dayView({ ok: false, reason: 'r' }).text,
  dayRequest({ trades, day: null }).reason, dayRequest({ trades: 1, day: 'd' }).reason,
].filter(Boolean);
check('none of them says buy, sell or order, or prints undefined or NaN',
  sentences.every((s) => !FORBIDDEN.test(s) && !/undefined|NaN/.test(s)), sentences.find((s) => FORBIDDEN.test(s) || /undefined|NaN/.test(s)));

console.log('\n--- the TODAY panel ---');
const panel = strip(read('src/pages/StockMind/TodayPanel.jsx'));
check('every sentence and figure comes from the model', /dayView\(/.test(panel) && /strategiesToday\(book, signals\)/.test(panel)
  && /attentionView\(alerts\)/.test(panel) && /engineLine\(engine\)/.test(panel) && /whyNoDay\(/.test(panel)
  && !/Not paired today|NEEDS YOUR ATTENTION|kept strateg(y|ies):|after charges ·/.test(panel));
check('Kite is read for the two keys the day needs, and nothing else',
  (panel.match(/kiteSession\.account\(/g) || []).length === 2 && /account\(acct\.id, 'trades'\)/.test(panel) && /account\(acct\.id, 'funds'\)/.test(panel));
check('only a live session is read', /acct\.session\?\.state !== 'live'/.test(panel));
check('the day is the engine\'s arithmetic, asked for with the session day', /marketIntel\.tradesDay\(\{ user: currentUser, \.\.\.req\.body \}\)/.test(panel)
  && /dayRequest\(\{ trades: t\.data, funds: f\?\.ok \? f\.data : null, day: sessionDay\(\) \}\)/.test(panel));
check('the book, its signals and the alerts are the existing reads', /bookList\(\{ user: currentUser, includeRetired: false \}\)/.test(panel)
  && /bookSignals\(\{ user: currentUser \}\)/.test(panel) && /marketIntel\.alerts\(\{ user: currentUser \}\)/.test(panel));
check('it reads on opening and on READ AGAIN, with no timer', /useEffect\(\(\) => \{ readDay\(\); readBook\(\); \}/.test(panel)
  && /onClick=\{readDay\}/.test(panel) && !/setInterval|setTimeout/.test(panel));
check('it can log nobody in and place nothing: no login call, no broker write', !/loginStart|placeOrder|kiteSession\.(?!account)/.test(panel));
check('each card leads somewhere with one act', /onOpen\('setup'\)/.test(panel) && /onOpen\('trades'\)/.test(panel) && /onOpen\('strategies'\)/.test(panel));
check('type comes from the scale, no numeric font sizes', !/fontSize:\s*['"]?\d/.test(panel) && !/console\.log/.test(panel));

console.log('\n--- the page ---');
const sm = strip(read('src/pages/StockMind/StockMind.jsx'));
check('the page opens on the default workspace', /useState\(DEFAULT_WORKSPACE\)/.test(sm));
check('the strip is the model\'s list', /\[\.\.\.WORKSPACES, \.\.\.VIEWS\]\.map\(/.test(sm));
check('no old tab id is left', !/'strategise'|tab === 'book'|tab === 'engine'|tab === 'workspace'/.test(sm));
const iForm = sm.indexOf('showsInstrumentForm(tab) && (<>');
const iClose = sm.indexOf('</>)}', iForm);
check('the instrument form and the signal error sit inside the one condition',
  iForm > 0 && iForm < sm.indexOf('<label htmlFor="stockmind-symbol">INSTRUMENT</label>') && sm.indexOf("status === 'error' && error") < iClose
  && iClose < sm.indexOf("tab === 'board' && ("));
check('TODAY is mounted with the engine state and a way to open the others',
  /tab === 'today' && \(\s*<TodayPanel currentUser=\{currentUser\} canView=\{canView\} engine=\{engine\} onOpen=\{setTab\} \/>/.test(sm));
const mounts = [
  [/tab === 'trades' && <KiteAccount /, 'TRADES: the Zerodha account'],
  [/tab === 'trades' && \(\s*<BookPanel /, 'TRADES: the book Rāma records'],
  [/tab === 'strategies' && strat === 'build' && \(\s*<StrategyBuilder /, 'STRATEGIES: build and test'],
  [/tab === 'strategies' && strat === 'evolve' && \(\s*<EvolvePanel /, 'STRATEGIES: evolve and keep'],
  [/tab === 'strategies' && strat === 'why' && \(\s*<WhyPanel /, 'STRATEGIES: why'],
  [/tab === 'strategies' && strat === 'projection' && \(/, 'STRATEGIES: the projection'],
  [/tab === 'strategies' && strat === 'now' && result && \(/, 'STRATEGIES: signals now'],
  [/tab === 'strategies' && strat === 'why' && latestDeriv && \(/, 'STRATEGIES → WHY: derivatives'],
  [/tab === 'strategies' && strat === 'why' && news && \(/, 'STRATEGIES → WHY: news'],
  [/tab === 'setup' && <EngineSetup canConfig=\{canConfig\} \/>/, 'SETUP: the engine environment'],
  [/tab === 'setup' && \(\s*<div className="hud-card"[^>]*>\s*<div className="section-label"[^>]*>ENGINE</, 'SETUP: the engine and its models'],
  [/tab === 'help' && <HelpPanel /, 'HELP'],
  [/tab === 'board' && \(/, 'the board'],
  [/tab === 'chart' && \(/, 'CHART'],
];
for (const [re, what] of mounts) check(`still mounted (I11): ${what}`, re.test(sm));

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
