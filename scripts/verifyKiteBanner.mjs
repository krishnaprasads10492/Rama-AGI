/**
 * verifyKiteBanner.mjs — the Zerodha connection line on TODAY and SETUP (spec Section 240)
 *
 * The model decides what the line says and which act it offers; the component lays it out, reads the
 * local account list once, and performs the act: the in-app login, or opening Models → Brokers. TODAY
 * shows it only when something needs doing; SETUP always shows it. Read as source for what a render
 * cannot show.
 */
import fs from 'fs';
import { kiteBanner, kiteStatus, BROKERS_ROUTE } from '../src/pages/StockMind/kiteBannerModel.js';

let pass = 0;
let fail = 0;
const check = (label, ok, detail) => {
  if (ok) { pass += 1; console.log(`  PASS  ${label}`); } else { fail += 1; console.log(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`); }
};
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length)).replace(/(^|[^:])\/\/[^\r\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));

console.log('\nkite banner - one line, with an act that works in every state\n');
const live = { id: 'k1', hasSecret: true, session: { state: 'live', userId: 'AB1234' } };
check('a user who may not log in sees nothing, in either place',
  kiteBanner(live, false) === null && kiteBanner(null, false) === null && kiteStatus(live, false) === null && kiteStatus(null, false) === null);
check('TODAY: a live session shows nothing', kiteBanner(live, true) === null);
const lv = kiteStatus(live, true);
check('SETUP: a live session is shown, with who and until when, and no act', lv && lv.state === 'live' && lv.tone === 'good'
  && lv.action === null && /AB1234/.test(lv.text) && /6 AM IST/.test(lv.text), JSON.stringify(lv));
const none = kiteBanner({ id: 'k1', hasSecret: true, session: null }, true);
check('no session offers the in-app login', none && none.action === 'login' && none.actionLabel === 'LOG IN TO KITE' && /Not logged in to Zerodha/.test(none.text));
const exp = kiteBanner({ id: 'k1', hasSecret: true, session: { state: 'expired' } }, true);
check('an ended session says when sessions end and offers the login', exp && exp.action === 'login' && /6 AM IST/.test(exp.text) && exp.tone === 'warn');
const noAcct = kiteBanner(null, true);
check('no Kite app yet offers to open Models → Brokers, where the app is added once',
  noAcct && noAcct.action === 'setup' && noAcct.actionLabel === 'OPEN BROKERS' && /Models → Brokers/.test(noAcct.text));
const noSecret = kiteBanner({ id: 'k1', hasSecret: false }, true);
check('an app with no secret says what is missing and offers the same place', noSecret && noSecret.action === 'setup'
  && noSecret.actionLabel === 'OPEN BROKERS' && /API secret/.test(noSecret.text));
check('the two places agree: TODAY is SETUP with the live state left out',
  [null, { id: 'k1', hasSecret: false }, { id: 'k1', hasSecret: true, session: { state: 'expired' } }]
    .every((a) => JSON.stringify(kiteBanner(a, true)) === JSON.stringify(kiteStatus(a, true))));
check('Models → Brokers is reached by its route and the tab Models reads on arrival',
  BROKERS_ROUTE.path === '/models' && BROKERS_ROUTE.state.tab === 'brokers' && Object.isFrozen(BROKERS_ROUTE));
check('no sentence says buy, sell or order, or prints undefined',
  [none, exp, noAcct, noSecret, lv].every((v) => !/\b(buy|sell|order)\b|undefined|null/i.test(v.text)));

const comp = strip(fs.readFileSync(new URL('../src/pages/StockMind/KiteConnectBanner.jsx', import.meta.url), 'utf8'));
check('the component uses the model and composes no sentence of its own',
  /kiteStatus\(account, allowed\)/.test(comp) && /kiteBanner\(account, allowed\)/.test(comp) && /\{view\.text\}/.test(comp)
  && !/Not logged in|LOG IN TO KITE|OPEN BROKERS|Models → Brokers/.test(comp));
check('`always` chooses the SETUP view, and only `always` does', /always \? kiteStatus\(account, allowed\) : kiteBanner\(account, allowed\)/.test(comp)
  && /always = false/.test(comp));
check('its login button starts the in-app login', /loginStart\(account\.id, \{ inApp: true \}\)/.test(comp));
check('a finished login re-reads the account and tells the page', /if \(res\?\.ok\) \{ await load\(\); onLive\?\.\(\); \}/.test(comp));
check('its setup button opens Models → Brokers through the router, not a URL',
  /navigate\(BROKERS_ROUTE\.path, \{ state: BROKERS_ROUTE\.state \}\)/.test(comp) && /view\.action === 'setup'[\s\S]{0,120}onClick=\{openBrokers\}/.test(comp));
check('it reads only the local account list, on mount, with no timer', /brokerAccounts\.list\(\)/.test(comp) && !/setInterval|setTimeout/.test(comp));
check('no console.log', !/console\.log/.test(comp));

const sm = strip(fs.readFileSync(new URL('../src/pages/StockMind/StockMind.jsx', import.meta.url), 'utf8'));
const today = strip(fs.readFileSync(new URL('../src/pages/StockMind/TodayPanel.jsx', import.meta.url), 'utf8'));
check('SETUP mounts it once, always shown', (sm.match(/<KiteConnectBanner /g) || []).length === 1
  && /tab === 'setup' && <KiteConnectBanner currentUser=\{currentUser\} always \/>/.test(sm));
check('TODAY mounts it once as the banner, and a login there re-reads the day',
  (today.match(/<KiteConnectBanner /g) || []).length === 1 && /<KiteConnectBanner currentUser=\{currentUser\} onLive=\{readDay\} \/>/.test(today));
check('no other workspace carries it: the banner is not above every tab any more',
  !/<KiteConnectBanner currentUser=\{currentUser\} \/>/.test(sm));

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
