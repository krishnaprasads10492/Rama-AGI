'use strict';
/**
 * verifyKiteLoginWindow.cjs - Rāma's own Kite login window (spec Section 238.4)
 *
 * Driven with a fake BrowserWindow that emits the events Electron emits, so nothing is opened:
 *   - the window is sandboxed, isolated, Node-free, devtools-free, in its own in-memory session;
 *   - it only ever loads Kite's own https page, and stops every other navigation;
 *   - Kite's redirect back is captured BEFORE it loads, once, and the window closes;
 *   - pop-ups are denied; closing the window or waiting too long ends the login with a reason.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const W = require(path.join(ROOT, 'electron', 'lib', 'kiteLoginWindow.cjs'));

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.warn(`  PASS  ${label}`); } else { fail += 1; console.warn(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`); }
}

const made = [];
class FakeWin {
  constructor(opts) {
    this.opts = opts; this.handlers = {}; this.wcHandlers = {}; this.closed = false; this.loaded = null; this.openHandler = null;
    const self = this;
    this.webContents = {
      setWindowOpenHandler(fn) { self.openHandler = fn; },
      on(ev, fn) { (self.wcHandlers[ev] = self.wcHandlers[ev] || []).push(fn); },
    };
    made.push(this);
  }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
  loadURL(u) { this.loaded = u; return Promise.resolve(); }
  isDestroyed() { return this.closed; }
  close() { if (this.closed) return; this.closed = true; (this.handlers.closed || []).forEach((f) => f()); }
  nav(ev, url) { let prevented = false; (this.wcHandlers[ev] || []).forEach((f) => f({ preventDefault() { prevented = true; } }, url)); return prevented; }
}
const KITE = 'https://kite.zerodha.com/connect/login?v=3&api_key=k&redirect_params=state%3Dabc';
const timers = [];
const fakeTimer = (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
const clearFake = (t) => { if (t) t.cleared = true; };

(async () => {
  console.warn('\nkite login window - Kite\'s own page, the redirect captured, nothing else allowed\n');

  console.warn('--- what the window may be ---');
  const wp = W.WINDOW_OPTIONS.webPreferences;
  check('sandboxed, isolated, no Node, no devtools, no <webview>',
    wp.sandbox === true && wp.contextIsolation === true && wp.nodeIntegration === false && wp.nodeIntegrationInSubFrames === false
    && wp.devTools === false && wp.webviewTag === false);
  check('no preload, so no Rāma channel is reachable from Kite\'s page', !('preload' in wp));
  check('its own in-memory session, not the app\'s and not persisted', wp.partition === 'kite-login' && !/^persist:/.test(wp.partition));

  console.warn('--- where it may go ---');
  check('Kite\'s own https page may load', W.mayNavigate(KITE) && W.mayNavigate('https://kite.zerodha.com/connect/finish'));
  check('http Kite, a look-alike host and another site may not',
    !W.mayNavigate('http://kite.zerodha.com/') && !W.mayNavigate('https://kite.zerodha.com.evil.example/') && !W.mayNavigate('https://evil.example/'));
  check('the redirect back is recognised by request_token or status, off Kite',
    W.isRedirectBack('https://my.example/cb?request_token=t&status=success') && W.isRedirectBack('https://127.0.0.1/?status=cancelled')
    && !W.isRedirectBack('https://kite.zerodha.com/connect/finish?request_token=t') && !W.isRedirectBack('https://my.example/plain')
    && !W.isRedirectBack('javascript:alert(1)?request_token=t'));

  console.warn('--- a login, driven ---');
  const refused = await W.open({ BrowserWindow: FakeWin, url: 'https://evil.example/login' });
  check('anything but Kite\'s page is refused before a window exists', refused.ok === false && made.length === 0);
  const p1 = W.open({ BrowserWindow: FakeWin, url: KITE, setTimer: fakeTimer, clearTimer: clearFake });
  const w1 = made[0];
  check('it loads Kite\'s page in a window built from those options', w1.loaded === KITE && w1.opts.webPreferences.sandbox === true);
  check('pop-ups are denied', w1.openHandler && w1.openHandler({ url: 'https://evil.example/' }).action === 'deny');
  check('a navigation inside Kite is allowed', w1.nav('will-navigate', 'https://kite.zerodha.com/connect/twofa') === false);
  check('a navigation off Kite that is not the redirect is stopped', w1.nav('will-navigate', 'https://evil.example/') === true);
  const stopped = w1.nav('will-redirect', 'https://my.example/cb?request_token=REQ&status=success&state=abc');
  const r1 = await p1;
  check('Kite\'s redirect back is stopped before it loads', stopped === true);
  check('and handed back once, with the window closed and the timer cleared',
    r1.ok === true && r1.redirect === 'https://my.example/cb?request_token=REQ&status=success&state=abc' && w1.closed && timers[0].cleared);

  const p2 = W.open({ BrowserWindow: FakeWin, url: KITE, setTimer: fakeTimer, clearTimer: clearFake });
  made[1].close();
  const r2 = await p2;
  check('closing the window ends the login with a reason', r2.ok === false && /closed before Kite finished/.test(r2.error));

  const p3 = W.open({ BrowserWindow: FakeWin, url: KITE, setTimer: fakeTimer, clearTimer: clearFake });
  timers[timers.length - 1].fn();
  const r3 = await p3;
  check('waiting past the limit ends it and closes the window', r3.ok === false && /ten minutes/.test(r3.error) && made[2].closed);
  check('the limit is the same ten minutes the pasted login allows', W.DEFAULT_TIMEOUT_MS === 10 * 60 * 1000);

  console.warn(`\n  ${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
})();
