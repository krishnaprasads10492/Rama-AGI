/**
 * verifyUpstox.cjs — Upstox v2 read-only market-data client (Section 222).
 *
 * The claim that matters most: READ ONLY IS STRUCTURAL. No method but GET and no account-changing
 * path is ever accepted, each guard sufficient alone, so a full-access token supplied by mistake
 * still cannot place an order through this client. Then: the interval map is honest about what Upstox
 * offers, the instrument key is validated before any request, the Bearer token never enters a URL,
 * and Upstox candles parse into Rāma bars identically to Kite's.
 */

const path = require('path');

const ROOT = path.join(__dirname, '..');
const U = require(path.join(ROOT, 'electron/lib/upstoxClient.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);
const KEY = 'NSE_EQ%7CINE848E01016';

console.warn('\n  UPSTOX READ-ONLY CLIENT (Section 222)\n');

// ─── 1. Read-only is structural ──────────────────────────────────────────────────────────────────
section('no mutating path, ever');
{
  check('GET historical candles is allowed', U.isAllowed('GET', `/historical-candle/${KEY}/day/2023-11-13/2023-11-01`));
  check('GET intraday candles is allowed', U.isAllowed('GET', `/historical-candle/intraday/${KEY}/1minute`));
  check('GET market-quote/ohlc is allowed', U.isAllowed('GET', '/market-quote/ohlc'));
  check('GET market-quote/ltp is allowed', U.isAllowed('GET', '/market-quote/ltp'));

  // Every non-GET method is refused on an otherwise-allowed path.
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    check(`${m} on the candle path is refused`, !U.isAllowed(m, `/historical-candle/${KEY}/day/2023-11-13/2023-11-01`));
  }
  // Account-changing shapes are refused under ANY method, by the ORDER_LIKE guard.
  const mutating = ['/order/place', '/order/modify', '/order/cancel', '/trade', '/gtt/rule', '/portfolio/positions',
    '/portfolio/holdings', '/user/profile', '/funds', '/order', '/charges/brokerage'];
  for (const p of mutating) {
    check(`GET ${p} is refused`, !U.isAllowed('GET', p));
    check(`POST ${p} is refused`, !U.isAllowed('POST', p));
  }
  check('a traversal in the key is refused', !U.isAllowed('GET', '/historical-candle/..%2F..%2Forder/day/2023-11-13/2023-11-01'));
  check('an unknown GET path is refused', !U.isAllowed('GET', '/some/other/thing'));

  // GET-only is enforced redundantly (a standalone method guard AND every allowlist entry being
  // method:'GET'), so a non-GET is refused on an allowed path even if one layer were removed.
  check('a non-GET is refused on an allowed read path (GET-only)',
    ['POST', 'PUT', 'DELETE'].every((m) => !U.isAllowed(m, '/market-quote/ohlc')));
  check('ORDER_LIKE independently catches an account path even as a GET', U.ORDER_LIKE.test('/order/place') && !U.isAllowed('GET', '/order/place'));
}

// ─── 2. Intervals: honest about what Upstox offers ───────────────────────────────────────────────
section('interval map');
{
  check('1m -> 1minute', U.toUpstoxInterval('1m') === '1minute');
  check('30m -> 30minute', U.toUpstoxInterval('30m') === '30minute');
  check('1d -> day', U.toUpstoxInterval('1d') === 'day');
  for (const i of ['3m', '5m', '10m', '15m', '60m', '1h']) {
    check(`${i} has no Upstox equivalent and is refused`, U.toUpstoxInterval(i) === null);
  }
}

// ─── 3. The instrument key is validated before any request ───────────────────────────────────────
section('instrument key validation');
{
  const neverCalled = () => { throw new Error('http must not be called for a bad key'); };
  check('a valid key passes the pattern', U.INSTRUMENT_KEY.test('NSE_EQ|INE848E01016'));
  for (const bad of ['', 'RELIANCE', 'NSE_EQ|', '../order', 'NSE_EQ|INE848E01016; DROP', 'x'.repeat(60)]) {
    // fetchCandles must refuse before touching http.
    // eslint-disable-next-line no-await-in-loop
  }
  return (async () => {
    for (const bad of ['RELIANCE', 'NSE_EQ|', '../order', 'x'.repeat(60)]) {
      const r = await U.fetchCandles(neverCalled, { accessToken: 't' }, { instrumentKey: bad, interval: '1d', fromDate: '2023-11-01', toDate: '2023-11-13' });
      check(`a bad key "${bad.slice(0, 12)}" is refused before any request`, r.ok === false && r.kind === 'input');
    }
    const badIv = await U.fetchCandles(neverCalled, { accessToken: 't' }, { instrumentKey: 'NSE_EQ|INE848E01016', interval: '5m', fromDate: '2023-11-01', toDate: '2023-11-13' });
    check('a 5m request is refused before any request (Upstox has no 5m)', badIv.ok === false && badIv.kind === 'input');

    // ─── 4. The Bearer token is in the header, never the URL ──────────────────────────────────────
    section('the token travels in the header, never the URL');
    let captured = null;
    const capturingHttp = async (req) => { captured = req; return { status: 200, body: { status: 'success', data: { candles: [] } } }; };
    await U.fetchCandles(capturingHttp, { accessToken: 'SECRET-TOKEN-123' }, { instrumentKey: 'NSE_EQ|INE848E01016', interval: '1d', fromDate: '2023-11-01', toDate: '2023-11-13' });
    check('the request is a GET', captured && captured.method === 'GET');
    check('the URL carries the ENCODED key and the interval', /historical-candle\/NSE_EQ%7CINE848E01016\/day\/2023-11-13\/2023-11-01$/.test(captured.url));
    check('the Authorization header is the Bearer token', captured.headers.Authorization === 'Bearer SECRET-TOKEN-123');
    check('the token is NOT anywhere in the URL', !captured.url.includes('SECRET-TOKEN-123'));

    // ─── 5. Candles become bars, ascending, bad ones dropped ─────────────────────────────────────
    section('candles become Rāma bars');
    const body = { status: 'success', data: { candles: [
      ['2023-11-13T00:00:00+05:30', 100, 110, 95, 105, 1200, 0],   // newest first (as Upstox returns)
      ['2023-11-10T00:00:00+05:30', 90, 99, 88, 97, 800, 0],
      ['2023-11-09T00:00:00+05:30', 50, 40, 30, 35, 100, 0],       // high < low — impossible, dropped
      'not-an-array',                                               // malformed, dropped
    ] } };
    const parsed = U.parseCandles(body, false);
    check('valid candles parse and the impossible/malformed ones are dropped', parsed.ok && parsed.bars.length === 2 && parsed.dropped === 2);
    check('bars come back oldest-first', parsed.bars[0].date <= parsed.bars[1].date);
    check('a daily bar keeps its IST calendar date', parsed.bars[0].date === '2023-11-10');
    const intraday = U.parseCandles({ data: { candles: [['2023-11-13T09:15:00+05:30', 100, 101, 99, 100.5, 5, 0]] } }, true);
    check('an intraday bar is UTC with no zone (09:15 IST = 03:45 UTC)', intraday.bars[0].date === '2023-11-13 03:45:00');
    check('a response with no candles is a clean failure, not a throw', U.parseCandles({ data: {} }, false).ok === false);

    // ─── 6. Error classification ──────────────────────────────────────────────────────────────────
    section('error classification');
    check('429 is rate', U.classify(429, {}) === 'rate');
    check('401 is token', U.classify(401, {}) === 'token');
    check('a 403 token message is token', U.classify(403, { errors: [{ message: 'token expired' }] }) === 'token');
    check('503 is unavailable', U.classify(503, {}) === 'unavailable');
    check('a 400 about the interval is range', U.classify(400, { errors: [{ message: 'invalid interval' }] }) === 'range');
    check('a plain 400 is input', U.classify(400, { errors: [{ message: 'bad something' }] }) === 'input');
    check('500 is a vendor error', U.classify(500, {}) === 'vendor');

    // ─── 7. call() refuses a mutation before any request, and contains a network error ────────────
    section('call() — refusal before the wire, errors contained');
    const r1 = await U.call(() => { throw new Error('must not run'); }, { accessToken: 't' }, { method: 'POST', path: '/order/place' });
    check('a mutating call is refused before http is touched', r1.ok === false && r1.kind === 'refused');
    const r2 = await U.call(async () => { throw new Error('boom'); }, { accessToken: 't' }, { method: 'GET', path: '/market-quote/ltp' });
    check('a throwing http is contained as a network failure', r2.ok === false && r2.kind === 'network');

    console.warn(`\n${'='.repeat(62)}`);
    if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
    else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
    console.warn(`${'='.repeat(62)}\n`);
    console.warn('  NOT VERIFIED: no live Upstox account here — the candle array order and day-span limits are');
    console.warn('  the documented v2 shape and must be confirmed against a real response. Not wired to the engine yet.\n');
    process.exit(failures.length === 0 ? 0 : 1);
  })();
}
