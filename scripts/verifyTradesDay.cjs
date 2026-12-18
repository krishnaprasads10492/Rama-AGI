/**
 * verifyTradesDay.cjs - the bridge between TODAY and the engine's day reading (spec Section 240)
 *
 * The Python half is `python -m tests.test_trade_attribution` (Today's card rows). This proves the bridge,
 * with the HTTP client and the process manager stubbed so nothing is started or contacted:
 *
 *   - `market:trades-day` is registered on `stockmind.view`, and an anonymous caller is refused before
 *     the engine is touched
 *   - only the Kite fields the engine reads are forwarded: a token, a key or anything else a reply might
 *     carry does not reach the engine
 *   - the size, the day and the capital are checked in the bridge
 *   - its one outward call is the engine's `/trades/day`; it reaches no broker
 *   - the preload exposes it on the same channel, and the engine route declares the same limits
 */

const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.warn(`  PASS  ${label}`); } else { fail += 1; console.warn(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`); }
}

const sent = [];
const httpStub = {
  getJson: async (url, opts) => { if (!/\/health$/.test(url)) sent.push({ method: 'GET', url, opts }); return { fake: true }; },
  postJson: async (url, body, opts) => { sent.push({ method: 'POST', url, body, opts }); return { fake: true }; },
  delay: async () => {},
};
const procStub = { getRunningStatus: async () => ({ python: { running: true } }), startPythonBackendPublic: async () => ({ ok: true }) };
const libHttp = require.resolve(path.join(ROOT, 'electron/lib/http.cjs'));
const proc = require.resolve(path.join(ROOT, 'electron/ipc/aiProcess.cjs'));
require.cache[libHttp] = { id: libHttp, filename: libHttp, loaded: true, exports: httpStub };
require.cache[proc] = { id: proc, filename: proc, loaded: true, exports: procStub };

const mi = require(path.join(ROOT, 'electron/ipc/marketIntel.cjs'));
const handlers = new Map();
mi.register({ handle: (ch, fn) => handlers.set(ch, fn), handleOnce: (ch, fn) => handlers.set(ch, fn) });

const VIEWER = { username: 'v', tier: 4 };       // stockmind.view
async function call(user, args) {
  sent.length = 0;
  const h = handlers.get('market:trades-day');
  return { res: await h({}, user === null ? { ...args } : { user, ...args }), sent: sent.slice() };
}

const kiteRow = (id) => ({
  trade_id: id, order_id: `o${id}`, exchange_order_id: 'x1', tradingsymbol: 'INFY', exchange: 'NSE', instrument_token: 408065,
  product: 'MIS', transaction_type: 'BUY', quantity: 10, average_price: 1500.5, fill_timestamp: '2026-12-15 09:20:00',
  exchange_timestamp: '2026-12-15 09:20:00', order_timestamp: '09:20:00',
  access_token: 'SECRET-TOKEN', api_key: 'KEY', user_id: 'AB1234', tag: 'note',
});

(async () => {
  console.warn('\ntoday - the bridge to the engine\'s day reading\n');

  check('the channel is registered', handlers.has('market:trades-day'));
  const anon = await call(null, { fills: [], day: '2026-12-15' });
  check('an anonymous caller is refused and the engine is not touched', anon.res.ok === false && anon.sent.length === 0);
  const ok = await call(VIEWER, { fills: [kiteRow('1'), kiteRow('2')], day: '2026-12-15', capital: 500000, user_id: 'AB1234', extra: 1 });
  check('a viewer may read: one POST to /trades/day', ok.res.ok === true && ok.sent.length === 1 && ok.sent[0].method === 'POST'
    && /\/trades\/day$/.test(ok.sent[0].url), JSON.stringify(ok.sent));
  const body = ok.sent[0].body;
  const keys = Object.keys(body.fills[0]).sort().join();
  check('each fill carries only the fields the engine reads',
    keys === ['average_price', 'exchange', 'exchange_timestamp', 'fill_timestamp', 'order_id', 'product', 'quantity', 'trade_id',
      'tradingsymbol', 'transaction_type'].sort().join(), keys);
  check('a token, a key or an account id in a row never reaches the engine',
    !JSON.stringify(body).includes('SECRET-TOKEN') && !JSON.stringify(body).includes('AB1234') && !JSON.stringify(body).includes('KEY"'));
  check('the request carries the fills, the day and the capital, and nothing else', Object.keys(body).sort().join() === 'capital,day,fills'
    && body.day === '2026-12-15' && body.capital === 500000 && body.fills.length === 2);
  check('a quick read: a 30-second timeout', ok.sent[0].opts && ok.sent[0].opts.timeout === 30000);

  const noCap = await call(VIEWER, { fills: [], day: '2026-12-15', capital: null });
  const badCap = await call(VIEWER, { fills: [], day: '2026-12-15', capital: -5 });
  const strCap = await call(VIEWER, { fills: [], day: '2026-12-15', capital: 'lots' });
  check('no capital, or a capital that is not a positive number, is left out rather than sent',
    !('capital' in noCap.sent[0].body) && !('capital' in badCap.sent[0].body) && !('capital' in strCap.sent[0].body));
  const big = await call(VIEWER, { fills: Array.from({ length: 1001 }, (_, i) => ({ trade_id: String(i) })), day: '2026-12-15' });
  check('more than 1,000 fills in one session is refused in the bridge', big.res.ok === false && big.sent.length === 0 && /1000/.test(big.res.reason));
  const at1000 = await call(VIEWER, { fills: Array.from({ length: 1000 }, (_, i) => ({ trade_id: String(i) })), day: '2026-12-15' });
  check('and exactly 1,000 is read', at1000.sent.length === 1);
  for (const [what, args] of [['fills that are not a list', { fills: { a: 1 }, day: '2026-12-15' }],
    ['no day', { fills: [] }], ['a day that is not a date', { fills: [], day: '15/12/2026' }], ['a day with a path in it', { fills: [], day: '2026-12-15/../x' }]]) {
    const r = await call(VIEWER, args);
    check(`${what} is refused and the engine is not touched`, r.res.ok === false && r.sent.length === 0, JSON.stringify(r.res));
  }
  const odd = await call(VIEWER, { fills: [null, 5, 'x', { trade_id: '' }], day: '2026-12-15' });
  check('rows that are not objects become empty rows, which the engine counts as unreadable', odd.sent.length === 1
    && odd.sent[0].body.fills.every((f) => f && typeof f === 'object' && Object.keys(f).length === 0));

  console.warn('\n--- what it can reach ---');
  const src = fs.readFileSync(path.join(ROOT, 'electron/ipc/marketIntel.cjs'), 'utf8');
  const a = src.indexOf('async function tradesDay');
  const fn = src.slice(a, src.indexOf('\n}\n', a) > 0 ? src.indexOf('\n}\n', a) : src.indexOf('\r\n}\r\n', a));
  check('its one outward call is the engine\'s /trades/day', (fn.match(/postPath\(|getPath\(/g) || []).length === 1 && /postPath\('\/trades\/day'/.test(fn));
  check('it names no broker, no Kite client and no timer', !/kite\.|brokerAccounts|kiteSession|fetch\(|https?:|setInterval|setTimeout/i.test(fn));
  check('the channel sits with the reads on stockmind.view', /const readOnly = \{[\s\S]*'market:trades-day':\s+tradesDay,[\s\S]*\};\s*for \(const \[channel, fn\] of Object\.entries\(readOnly\)\)/.test(src));

  const pre = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  check('preload tradesDay -> market:trades-day', /tradesDay:\s*\(opts\)\s*=>\s*ipcRenderer\.invoke\('market:trades-day', opts\)/.test(pre));

  const py = fs.readFileSync(path.join(ROOT, 'ai_backend/main.py'), 'utf8');
  check('the engine route declares the same limits: at most 1,000 fills, an ISO day, a positive capital',
    /class TradesDayRequest\(BaseModel\):\s*\n\s*fills:\s*list\[dict\] = Field\(default_factory=list, max_length=1000\)\s*\n\s*day:\s*str = Field\(\.\.\., pattern=r"\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$"\)\s*\n\s*capital: Optional\[float\] = Field\(default=None, gt=0\)/.test(py.replace(/\r\n/g, '\n')));
  check('and answers with trade_attribution.today, which stores nothing',
    /@app\.post\("\/trades\/day"\)\s*\ndef trades_day\(req: TradesDayRequest\):[\s\S]{0,300}trade_attribution\.today\(req\.fills, day=req\.day, capital=req\.capital\)/.test(py.replace(/\r\n/g, '\n')));

  console.warn(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
