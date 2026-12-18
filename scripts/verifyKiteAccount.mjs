/**
 * verifyKiteAccount.mjs — the read-only account panel's model (spec Section 213)
 *
 * The model has no network and no authority, so the claims worth testing are about MONEY SHOWN
 * CORRECTLY: Indian digit grouping, P&L derived rather than trusted, and above all that a MISSING
 * figure never renders as a confident zero. That last one is the defect class this project keeps
 * finding, and on a screen showing someone's money it is not cosmetic.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const m = await import(new URL('../src/pages/StockMind/kiteAccountModel.js', import.meta.url).href);

let passed = 0;
const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
};

console.warn('\n  KITE ACCOUNT PANEL MODEL (Section 213)\n');

// ─── Money formatting ────────────────────────────────────────────────────────────────────────────
console.warn('  -- rupees, in Indian grouping --');
check('a small figure has no separator', m.rupees(950) === '₹950.00', m.rupees(950));
check('thousands group by three first', m.rupees(1234.5) === '₹1,234.50', m.rupees(1234.5));
check('then lakhs group by two (Indian system, not western)', m.rupees(123456.78) === '₹1,23,456.78', m.rupees(123456.78));
check('crores keep grouping by two', m.rupees(12345678.9) === '₹1,23,45,678.90', m.rupees(12345678.9));
check('a negative keeps its sign ahead of the symbol', m.rupees(-2500) === '-₹2,500.00', m.rupees(-2500));
check('decimals can be dropped', m.rupees(1500, { decimals: 0 }) === '₹1,500', m.rupees(1500, { decimals: 0 }));
check('a numeric string is accepted, since vendor JSON varies', m.rupees('1000') === '₹1,000.00', m.rupees('1000'));

console.warn('\n  -- a missing figure is a dash, never a zero --');
for (const v of [null, undefined, NaN, 'abc', '', {}]) {
  check(`rupees(${JSON.stringify(v) ?? String(v)}) is a dash`, m.rupees(v) === '—', m.rupees(v));
}
check('but a genuine zero is still a zero', m.rupees(0) === '₹0.00', m.rupees(0));
check('pct of a missing figure is a dash', m.pct(null) === '—');
check('pct carries an explicit plus', m.pct(4.5) === '+4.50%', m.pct(4.5));
check('and a minus', m.pct(-1.234) === '-1.23%', m.pct(-1.234));
check('tone: up is good, down is bad, zero and unknown are muted',
  m.tone(1) === 'good' && m.tone(-1) === 'bad' && m.tone(0) === 'muted' && m.tone(null) === 'muted');

// ─── Holdings ────────────────────────────────────────────────────────────────────────────────────
console.warn('\n  -- holdings: P&L derived, not trusted --');
const holdings = m.holdingRows([
  { tradingsymbol: 'INFY', exchange: 'NSE', quantity: 10, average_price: 1500, last_price: 1650, pnl: 999999, day_change_percentage: 1.2 },
  { tradingsymbol: 'TCS', exchange: 'NSE', quantity: 2, average_price: 4000, last_price: 3800 },
  { tradingsymbol: 'NEWIPO', exchange: 'NSE', quantity: 5, average_price: 100, last_price: null },
]);
check('three rows come back', holdings.length === 3);
check('P&L is computed from price and quantity', holdings[0].pnl === 1500, String(holdings[0].pnl));
check('the vendor pnl field is IGNORED, so a bad one cannot reach the screen', holdings[0].pnl !== 999999);
check('the percentage is P&L over invested', Math.abs(holdings[0].pnlPct - 10) < 1e-9, String(holdings[0].pnlPct));
check('a loss is negative', holdings[1].pnl === -400, String(holdings[1].pnl));
check('a holding with NO PRICE has no value, not zero value',
  holdings[2].value === null && holdings[2].pnl === null && holdings[2].pnlPct === null, JSON.stringify(holdings[2]));
check('but its invested amount is still known', holdings[2].invested === 500);

const totals = m.holdingTotals(holdings);
check('totals sum only the rows that could be valued', totals.invested === 23000, String(totals.invested));
check('total value', totals.value === 24100, String(totals.value));
check('total P&L', totals.pnl === 1100, String(totals.pnl));
check('the unpriced row is COUNTED AS SKIPPED, so the total says it is partial',
  totals.counted === 2 && totals.skipped === 1, JSON.stringify(totals));
const none = m.holdingTotals(m.holdingRows([{ tradingsymbol: 'X', quantity: 1, average_price: null, last_price: null }]));
check('when nothing can be valued, totals are null rather than zero', none.invested === null && none.pnl === null, JSON.stringify(none));
check('an empty account has empty holdings, not an error', m.holdingRows([]).length === 0 && m.holdingRows(null).length === 0);

// ─── Funds ───────────────────────────────────────────────────────────────────────────────────────
console.warn('\n  -- funds --');
const funds = m.fundRows({
  equity: { enabled: true, net: 99725.05, available: { cash: 245431.6, opening_balance: 245431.6, live_balance: 99725.05, collateral: 0 }, utilised: { debits: 145706.55, m2m_realised: 761.7, m2m_unrealised: 0 } },
  commodity: { enabled: false, net: 0, available: {}, utilised: {} },
});
check('both segments are read', funds.length === 2, String(funds.length));
check('net and cash come through', funds[0].net === 99725.05 && funds[0].cash === 245431.6);
check('a DISABLED segment is reported as disabled rather than hidden', funds[1].enabled === false);
check('a missing nested field is null, not zero', funds[1].cash === null, String(funds[1].cash));
check('no funds payload gives no rows', m.fundRows(null).length === 0);

// ─── Positions, orders, trades ───────────────────────────────────────────────────────────────────
console.warn('\n  -- positions, orders, trades --');
const pos = m.positionRows({ net: [{ tradingsymbol: 'SBIN', product: 'MIS', quantity: 3, pnl: -12.5 }], day: [{ tradingsymbol: 'IGNORED' }] });
check('positions read the NET book, not the day book', pos.length === 1 && pos[0].symbol === 'SBIN');
check('a position P&L carries its sign', pos[0].pnl === -12.5);

const orders = m.orderRows([
  { order_id: '1', order_timestamp: '2026-11-30 09:15:00', tradingsymbol: 'A', status: 'COMPLETE', quantity: 1, filled_quantity: 1 },
  { order_id: '2', order_timestamp: '2026-11-30 11:00:00', tradingsymbol: 'B', status: 'REJECTED', status_message: 'Insufficient funds. Required margin is 9000.' },
]);
check('orders come back newest first', orders[0].orderId === '2', orders.map((o) => o.orderId).join());
check('the vendor status is carried verbatim', orders[0].status === 'REJECTED');
check('and so is the rejection reason, never paraphrased', orders[0].message === 'Insufficient funds. Required margin is 9000.');
const trades = m.tradeRows([
  { trade_id: 't1', fill_timestamp: '2026-11-30 09:16:00' },
  { trade_id: 't2', fill_timestamp: '2026-11-30 14:00:00' },
]);
check('trades come back newest first', trades[0].tradeId === 't2');

// ─── Profile: the token can never reach the screen ───────────────────────────────────────────────
console.warn('\n  -- profile --');
const prof = m.profileRow({
  user_id: 'AB1234', user_name: 'Test', email: 'x@y.z', broker: 'ZERODHA', exchanges: ['NSE', 'BSE'],
  // The TOKEN EXCHANGE reply shares this shape. If a caller passed it by mistake, none of these may show.
  access_token: 'SECRET-ACCESS', public_token: 'SECRET-PUBLIC', enctoken: 'SECRET-ENC', api_key: 'SECRET-KEY',
});
check('the profile shows the client id', prof.userId === 'AB1234');
check('exchanges are joined for display', prof.exchanges === 'NSE, BSE');
check('NO token field survives, even when the wrong object is passed in',
  !JSON.stringify(prof).includes('SECRET'), JSON.stringify(prof));

// ─── Dispatch and keys ───────────────────────────────────────────────────────────────────────────
console.warn('\n  -- dispatch --');
check('six tabs', m.ACCOUNT_TABS.length === 6);
check('the tab keys are exactly what the main process accepts',
  [...m.TAB_KEYS].sort().join(',') === 'funds,holdings,orders,positions,profile,trades', [...m.TAB_KEYS].sort().join(','));
check('isAccountKey refuses a path', m.isAccountKey('/orders/regular') === false && m.isAccountKey('orders') === true);
check('shape routes holdings with totals', m.shape('holdings', []).totals !== undefined);
check('an unknown kind does not throw', m.shape('nonsense', {}).kind === 'unknown');
check('each tab has an empty-state sentence', m.TAB_KEYS.filter((k) => k !== 'profile').every((k) => m.emptyNote(k).length > 10));

// ─── The component: the claims it makes about itself ─────────────────────────────────────────────
console.warn('\n  -- the panel cannot act --');
const jsx = fs.readFileSync(path.join(ROOT, 'src/pages/StockMind/KiteAccount.jsx'), 'utf8');
const code = jsx.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');
check('the panel calls only the read channel', /window\.rama\.kiteSession\.account\(/.test(code));
check('and never names an order-placing word in code',
  !/placeOrder|cancelOrder|modifyOrder|\/orders\/regular|transaction_type\s*:/.test(code));
check('nothing polls: no interval in the component', !/setInterval\s*\(/.test(code));
check('it is gated on the same capability as the other broker panels',
  /visibleTo\(can, currentUser\) && mayWrite\(can, currentUser\)/.test(code));
check('it uses the shared Tabs component rather than a hand-rolled strip',
  /import Tabs from '@components\/Tabs\.jsx'/.test(code) && /<Tabs\b/.test(code));
check('no console.log', !/console\.log/.test(jsx + fs.readFileSync(path.join(ROOT, 'src/pages/StockMind/kiteAccountModel.js'), 'utf8')));
const sm = fs.readFileSync(path.join(ROOT, 'src/pages/StockMind/StockMind.jsx'), 'utf8');
check('StockMind mounts the panel on the TRADES workspace (Section 240)', /tab === 'trades' && <KiteAccount currentUser=\{currentUser\} \/>/.test(sm));

// ─── The LIVE control (Section 214) ──────────────────────────────────────────────────────────────
// Kept in this suite because it SHARES the money helpers: a live price must read exactly as the
// account panel's does, dash-for-missing included, and testing them apart would let them drift.
console.warn('\n  -- the LIVE control --');
const L = await import(new URL('../src/pages/StockMind/kiteLiveModel.js', import.meta.url).href);
check('no account: says where to add one', /Broker accounts/.test(L.whyCannotGoLive({ account: null, symbol: 'X' })));
check('no session: says to log in', /Log in/.test(L.whyCannotGoLive({ account: { session: { state: 'none' } }, symbol: 'X' })));
check('an EXPIRED session is not live either', /Log in/.test(L.whyCannotGoLive({ account: { session: { state: 'expired' } }, symbol: 'X' })));
check('no symbol: says to choose one', /Choose an instrument/.test(L.whyCannotGoLive({ account: { session: { state: 'live' } }, symbol: '  ' })));
check('everything present: no reason, so it may start', L.whyCannotGoLive({ account: { session: { state: 'live' } }, symbol: 'INFY' }) === null);
const empty = L.liveLine(null);
check('a price that has not arrived is a DASH, never ₹0.00', empty.price === '—' && empty.change === '—', JSON.stringify(empty));
const up = L.liveLine({ lastPrice: 2500.5, changePct: 1.25 });
check('a live price uses the same formatting as the account panel', up.price === m.rupees(2500.5) && up.change === '+1.25%' && up.tone === 'good');
check('a tick with no change percentage shows a dash for it', L.liveLine({ lastPrice: 10, changePct: null }).change === '—');
check('a tick matches its instrument by resolved key', L.isFor({ key: 'NSE:INFY' }, 'infy', 'nse') === true);
check('and never another instrument', L.isFor({ key: 'NSE:INFY' }, 'TCS', 'NSE') === false);
check('nor the same symbol on another exchange', L.isFor({ key: 'NSE:INFY' }, 'INFY', 'BSE') === false);
check('a tick with no key matches nothing', L.isFor({ lastPrice: 1 }, 'INFY', 'NSE') === false);
check('frame age: nothing yet is null', L.ageText(null) === null);
check('frame age in seconds', L.ageText(1000, 11000) === '10s ago' && L.ageText(1000, 1500) === 'just now');
check('every ticker state has a label', ['idle', 'connecting', 'live', 'reconnecting', 'stopped'].every((s) => !!L.STATE_LABEL[s]));

const liveJsx = fs.readFileSync(path.join(ROOT, 'src/pages/StockMind/KiteLive.jsx'), 'utf8');
const liveCode = liveJsx.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');
check('LIVE starts only from a click — no start call outside the toggle handler',
  (liveCode.match(/tickerStart\(/g) || []).length === 1 && /const toggle = async/.test(liveCode));
check('it stops the ticker when the instrument changes or the page closes',
  /useEffect\(\(\) => \(\) => \{[\s\S]{0,300}tickerStop\(\)[\s\S]{0,40}\}, \[symbol, exchange, allowed\]\)/.test(liveCode));
check('it unsubscribes its listener', /return window\.rama\.kiteSession\.onTicks\(/.test(liveCode));
check('on mount it ASKS whether a ticker is already running rather than assuming OFF',
  /await window\.rama\.kiteSession\.tickerStatus\(\)/.test(liveCode));
check('it never names an order action', !/placeOrder|cancelOrder|\/orders\/regular|transaction_type/.test(liveCode));
check('StockMind mounts LIVE beside Kite fetch', /<KiteLive currentUser=\{currentUser\} symbol=\{sym\} exchange=\{exchange\} \/>/.test(sm));

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: no real Kite reply has been rendered; field names are the vendor\'s');
console.warn('  documented ones, and a live account is the only proof they match.\n');
process.exit(failures.length === 0 ? 0 : 1);
