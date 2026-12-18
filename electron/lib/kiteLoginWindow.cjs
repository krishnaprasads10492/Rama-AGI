'use strict';
/**
 * kiteLoginWindow.cjs - Kite's own login page in a sandboxed window; the redirect is captured, not pasted
 * (spec Section 238.4).
 *
 * THE DEFECT. Master logged in on Kite's page in his browser, which then went to his redirect address
 * (often an error page), and he had to copy that address back into Rāma. He could not get through it.
 *
 * THE FIX. Rāma opens Kite's login page in a window of its own and watches where Kite sends it. When the
 * redirect back arrives, carrying `request_token`, the window stops it BEFORE it loads, closes, and hands
 * the address to the same completion path the paste used. So any https redirect address master owns
 * works, and nothing has to be running at it.
 *
 * WHAT THE WINDOW MAY DO:
 *   - sandboxed, no preload, no Node, context isolation on, no devtools, no <webview>;
 *   - its own in-memory session (`partition: 'kite-login'`), so Kite's cookies never mix with the app's
 *     and are gone when Rāma exits, and the app's CSP is not imposed on Kite's page;
 *   - navigation only within https://kite.zerodha.com; anything else is stopped, and pop-ups are denied;
 *   - master types his credentials and TOTP into Kite's own page. Nothing here reads the page.
 */
const KITE_HOST = 'kite.zerodha.com';
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;          // the same ten minutes the pasted login allowed

const WINDOW_OPTIONS = Object.freeze({
  width: 480, height: 760, show: true, autoHideMenuBar: true, title: 'Log in to Zerodha Kite',
  webPreferences: Object.freeze({
    sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
    webviewTag: false, devTools: false, spellcheck: false, partition: 'kite-login',
  }),
});

function parse(url) {
  try { return new URL(String(url)); } catch { return null; }
}

/** May the login window go here? Only Kite's own https pages. */
function mayNavigate(url) {
  const u = parse(url);
  return !!u && u.protocol === 'https:' && u.hostname.toLowerCase() === KITE_HOST;
}

/** Is this Kite sending the browser back with the outcome? Any address off Kite carrying `request_token` or `status`. */
function isRedirectBack(url) {
  const u = parse(url);
  if (!u || u.hostname.toLowerCase() === KITE_HOST) return false;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  return u.searchParams.has('request_token') || u.searchParams.has('status');
}

/**
 * Open the window at Kite's login URL and resolve with the redirect address, once.
 * @param {{BrowserWindow: Function, url: string, parent?: object, timeoutMs?: number, setTimer?: Function}} opts
 * @returns {Promise<{ok: true, redirect: string} | {ok: false, error: string}>}
 */
function open({ BrowserWindow, url, parent = null, timeoutMs = DEFAULT_TIMEOUT_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (!mayNavigate(url)) return Promise.resolve({ ok: false, error: 'Only Kite\'s own https login page may be opened here.' });
  if (typeof BrowserWindow !== 'function') return Promise.resolve({ ok: false, error: 'No window can be opened in this process.' });
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const win = new BrowserWindow({ ...WINDOW_OPTIONS, parent: parent || undefined, webPreferences: { ...WINDOW_OPTIONS.webPreferences } });
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimer(timer);
      try { if (!win.isDestroyed()) win.close(); } catch { /* already gone */ }
      resolve(result);
    };
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const watch = (event, target) => {
      if (isRedirectBack(target)) { event.preventDefault(); finish({ ok: true, redirect: String(target) }); return; }
      if (!mayNavigate(target)) event.preventDefault();
    };
    wc.on('will-navigate', watch);
    wc.on('will-redirect', watch);
    win.on('closed', () => finish({ ok: false, error: 'The login window was closed before Kite finished.' }));
    timer = setTimer(() => finish({ ok: false, error: 'The login took longer than ten minutes. Start it again.' }), timeoutMs);
    Promise.resolve(win.loadURL(url)).catch(() => { /* a redirect stopped mid-load rejects; the watcher already decided */ });
  });
}

module.exports = { open, mayNavigate, isRedirectBack, WINDOW_OPTIONS, KITE_HOST, DEFAULT_TIMEOUT_MS };
