'use strict';
/**
 * verifyEngineFeed.cjs - the engine feed: who runs it, what it may touch, what travels (spec Section 236)
 *
 *   - the mode defaults to ship (master's directive), and anything unrecognised fails closed to local;
 *   - the interpreter is one that already exists, never a system one and never installed;
 *   - it runs at most once a day under --auto;
 *   - a machine with no engine reports "not set up" and no suite as a pass;
 *   - what travels is redacted by shipLog's own redact, through shipLog's own transport;
 *   - the launcher starts it detached, after the window, and honours --no-feed;
 *   - the reader names every status and never renders an absent report as a pass.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EF = require(path.join(ROOT, 'scripts', 'engineFeed.cjs'));
const RF = require(path.join(ROOT, 'scripts', 'readFieldFeed.cjs'));
const { redact } = require(path.join(ROOT, 'scripts', 'shipLog.cjs'));

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.warn(`  PASS  ${label}`); } else { fail += 1; console.warn(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`); }
}
const code = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length)).replace(/(^|[^:])\/\/[^\r\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));

console.warn('\nengine feed - the installed app verifies its engine and sends the result home\n');

console.warn('--- the mode ---');
check('no setting means ship, by master\'s directive', EF.feedMode({}) === 'ship' && EF.feedMode({ RAMA_ENGINE_FEED: '  ' }) === 'ship');
check('off and local are honoured, in any case', EF.feedMode({ RAMA_ENGINE_FEED: 'OFF' }) === 'off' && EF.feedMode({ RAMA_ENGINE_FEED: ' Local ' }) === 'local');
check('an unrecognised value fails closed to local: nothing travels', EF.feedMode({ RAMA_ENGINE_FEED: 'yes' }) === 'local'
  && EF.feedMode({ RAMA_ENGINE_FEED: 'shipp' }) === 'local');

console.warn('--- the interpreter: one that exists, never installed ---');
const winEnv = { APPDATA: 'C:\\U\\AppData\\Roaming', USERPROFILE: 'C:\\U' };
const c1 = EF.pythonCandidates({ env: winEnv, platform: 'win32' });
check('the engine venv under userData is a candidate', c1.includes(path.join('C:\\U\\AppData\\Roaming', 'rama-agi', 'python-env', 'Scripts', 'python.exe')), JSON.stringify(c1));
check('RAMA_PYTHON, the manual escape hatch, comes first', EF.pythonCandidates({ env: { ...winEnv, RAMA_PYTHON: 'D:\\py\\python.exe' }, platform: 'win32' })[0] === 'D:\\py\\python.exe');
check('no candidate is a bare system interpreter', c1.every((p) => path.isAbsolute(p) && /python-env/.test(p)));
const src = code('scripts/engineFeed.cjs');
check('the feed installs nothing: no pip, winget, npm install or ensurepip in its code',
  !/\bpip\b|winget|ensurepip|npm\s+i(nstall)?\b|installPython|engineBootstrap/.test(src));
check('it opens no network of its own: no http, https or net module', !/require\(['"](https?|net|dgram|tls)['"]\)/.test(src));
check('it ships through shipLog (one transport, one redaction), to field-reports/ only',
  /require\(path\.join\(ROOT, 'scripts', 'shipLog\.cjs'\)\)/.test(src) && /commitViaPlumbing\(/.test(src)
  && EF.DEST_DIR === 'field-reports' && /destPath: `\$\{DEST_DIR\}\//.test(src));
check('every byte it writes or ships has passed redact first',
  /const \{ text \} = redact\(/.test(src) && !/writeFileSync\([^)]*JSON\.stringify/.test(src));

console.warn('--- once a day, and honest when there is no engine ---');
const now = new Date('2026-12-15T09:00:00Z');
check('a report from today means --auto does not run again', EF.ranToday(['engine-2026-12-15T03-00-00-000Z.json'], now) === true);
check('yesterday\'s does not', EF.ranToday(['engine-2026-12-14T23-59-00-000Z.json', 'notes.txt'], now) === false);
const none = EF.buildReport({ run: null, engine: { state: 'not-set-up', reason: 'no engine interpreter' }, facts: { version: '1' }, now });
check('no engine is reported as not set up, with no suite and no total', none.engine.state === 'not-set-up'
  && none.suites.length === 0 && Object.keys(none.totals).length === 0 && none.rows === null);
check('the file name sorts by time', EF.stamp(now) === '2026-12-15T09-00-00-000Z');

console.warn('--- what travels ---');
const home = os.homedir();
const user = os.userInfo().username;
const leaky = JSON.stringify(EF.buildReport({ run: { suites: [{ suite: 'test_x', status: 'fail', failing: [`wrote ${home}\\data`] }], totals: { fail: 1 }, rows: { passed: 0, failed: 1 }, python: '3.12.10', packages: {} },
  engine: { state: 'ran' }, facts: { version: '1' }, now }));
const { text } = redact(leaky);
check('the home directory and the username are redacted before anything travels',
  !text.includes(home) && !(user.length > 3 && text.includes(user)), text.slice(0, 160));

console.warn('--- the launcher starts it, after the window, detached ---');
const start = code('start.cjs');
check('stage 5 starts the feed right after opening the window',
  /shell = startElectron\(uiMode\);\s*startEngineFeed\(\);/.test(start));
check('detached, unref\'d, no shell, with --auto', /spawn\(process\.execPath, \[script, '--auto'\], \{[^}]*detached: true[^}]*shell: false[^}]*\}\)\.unref\(\)/.test(start));
check('--no-feed skips it for one launch', /if \(has\('--no-feed'\)\) return;/.test(start));

console.warn('--- the reader names every status and never shows an absent report as a pass ---');
check('no report reads as no report', RF.summarise(null, null)[0] === 'Engine feed: no report has arrived from the installed app yet.');
const notSet = RF.summarise(none, null).join('\n');
check('an installed app with no engine says no suite ran, and why', /No suite ran: no engine interpreter/.test(notSet) && !/pass/.test(notSet), notSet);
const cur = { at: 'T2', app: { version: '1.2', commit: 'abcdef123456' }, engine: { state: 'ran' }, python: '3.12.10',
  packages: { numpy: '1.26.4', pandas: null }, totals: { pass: 2, fail: 1, 'not-runnable': 1 }, rows: { passed: 50, failed: 2 },
  suites: [{ suite: 'test_ok', status: 'pass' }, { suite: 'test_sig', status: 'pass', notRun: ['dispatcher rows'] },
    { suite: 'test_bad', status: 'fail', failingTotal: 2, failing: ['row one', 'row two'] },
    { suite: 'test_needs', status: 'not-runnable', missing: 'pandas' }] };
const prev = { suites: [{ suite: 'test_ok', status: 'pass' }, { suite: 'test_bad', status: 'pass' }] };
const s = RF.summarise(cur, prev).join('\n');
check('the header names the report, the app, its commit and the engine', /newest report T2 from app 1\.2 \(commit abcdef12\), engine ran\./.test(s), s);
check('an absent package is said to be absent', /pandas absent/.test(s));
check('a failing suite lists its failing rows', /test_bad: fail; 2 failing: row one \| row two/.test(s));
check('a not-runnable suite names the missing module', /test_needs: not-runnable; missing pandas/.test(s));
check('a passing suite that skipped rows says so', /test_sig: pass; NOT RUN: dispatcher rows/.test(s));
check('a clean passing suite is not listed line by line', !/test_ok:/.test(s.split('\n').slice(3).join('\n').replace(/Since the previous report.*/, '')));
check('what changed since the previous report is named', /test_bad: pass -> fail/.test(s) && /test_sig: new \(pass\)/.test(s));
check('the reader writes nothing: no writeFileSync, no push', !/writeFileSync|'push'/.test(code('scripts/readFieldFeed.cjs')));

console.warn(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
