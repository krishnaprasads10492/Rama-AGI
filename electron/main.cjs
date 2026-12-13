'use strict';

// ─── Crash guard — FIRST, before anything else can throw ─────────────────────
// This must precede every other require. The installed app once died on
// `Cannot find module 'debug'` thrown from a module-scope require below, and
// Electron showed its own raw stack dialog because nothing had claimed the
// exception — every one of Rāma's diagnostics is registered inside
// app.whenReady(), hundreds of lines downstream of the throw. A guard installed
// after the require that fails protects nothing. See spec Section 49.
const crashGuard = require('./lib/crashGuard.cjs');
crashGuard.install();

const { safeRequire, loadFailures, isStub, retryFailures, ensureRepairPath, useRequire } = require('./lib/safeRequire.cjs');
// Hand safeRequire this file's `require`, so './ipc/x.cjs' resolves from `electron/`
// where the caller lives, not from `electron/lib/` where safeRequire lives. Without
// this every guarded require failed and every engine became a silent stub — see
// spec Section 63.
useRequire(require);

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, dialog, Notification } = require('electron');
const path = require('path');
const fs   = require('fs');

// WHO IS ON THE OTHER END OF AN IPC CALL is decided by main, not by the payload (Section 150.1, D6).
// Installed on `ipcMain` itself and BEFORE anything registers, because the recorder further down says it
// "is not a policy layer" and many modules register on `ipcMain` directly. This is a plain `require`,
// not `safeRequire`, on purpose: a stub that degrades to "trust the renderer again" would be the exact
// defect this removes, and a loud failure to start is the safe direction.
const principalBinding = require('./lib/principalBinding.cjs');
principalBinding.install(ipcMain);

/*
 * AND THE POLICY GATE ON TOP OF IT (Section 196.4).
 *
 * `principalBinding` answers "who is calling". This answers "may they". They are separate because
 * the first is an identity question with one correct answer and the second is a policy question with
 * a declared table, and Section 184.4's reading of SRP is that a module's reason to change is what
 * defines it: the binding changes when authentication changes, the policy changes when a capability
 * is tightened.
 *
 * ORDER MATTERS AND IT IS NOT ARBITRARY. `principalBinding` is installed first, so its wrapper sits
 * OUTSIDE this one and has already replaced any renderer-supplied `user` by the time a handler runs.
 * This gate never reads the payload anyway — it is handed `principalBinding.getPrincipal` and
 * refuses to install without it — so neither order could let the renderer decide its own tier. The
 * ordering is recorded because a later reader would otherwise have to re-derive it.
 *
 * Day one this enforces the SENDER check and nothing else: every channel is `self`, `bootstrap`,
 * `public` or `observe`, so the app behaves exactly as before. See lib/ipcPolicy.cjs.
 */
const ipcGuard = require('./lib/ipcGuard.cjs');
const ipcPolicyTable = require('./lib/ipcPolicy.cjs');
const externalUrl = require('./lib/externalUrl.cjs');
const ipcGate = ipcGuard.install({
  ipcMain,
  policy: ipcPolicyTable.POLICY,
  can: require('./lib/capability.cjs').can,
  isOurSender: ipcGuard.senderCheck({ BrowserWindow }),
  principal: (event) => principalBinding.getPrincipal(event),
});

// electron-updater is NOT required here. It was, at module scope, and its
// dependency chain (builder-util-runtime -> debug) is what killed the installed
// app. setupAutoUpdater() guards its *invocation* with `if (isDev) return`, but
// that check sits ~550 lines further down — far too late to prevent a require
// from throwing. It is now loaded lazily, inside the function that uses it.

// ─── IPC Handlers ───────────────────────────────────────────────────────────
// Loaded through safeRequire: a subsystem that cannot load degrades to an inert
// stub that reports its own absence, instead of aborting startup for the other
// thirty capabilities that are perfectly intact. This is invariant I11 applied at
// the loading boundary — the engines already had internal fallbacks, but a fatal
// require meant those fallbacks never got the chance to run.
const systemIPC    = safeRequire('./ipc/system.cjs',            'System sensing');
const fsIPC        = safeRequire('./ipc/filesystem.cjs',        'Filesystem');
const gitIPC       = safeRequire('./ipc/git.cjs',               'Version control');
const terminalIPC  = safeRequire('./ipc/terminal.cjs',          'Terminal');
const appsIPC      = safeRequire('./ipc/appAssimilation.cjs',   'App assimilation');
const aiIPC        = safeRequire('./ipc/aiProcess.cjs',         'AI backend process');
const marketIPC    = safeRequire('./ipc/marketIntel.cjs',       'Market intelligence');
const browserIPC   = safeRequire('./ipc/browserEngine.cjs',     'Browser engine');
const vaultIPC     = safeRequire('./ipc/credentialVault.cjs',   'Credential vault');
const brokersIPC   = safeRequire('./ipc/brokers.cjs',           'Broker connectors');
const brokerAccountsIPC = safeRequire('./ipc/brokerAccounts.cjs', 'Broker accounts');
const engineSetupIPC = safeRequire('./ipc/engineSetup.cjs', 'Engine setup');
const kiteSessionIPC = safeRequire('./ipc/kiteSession.cjs', 'Kite data session');
const matsyaIPC = safeRequire('./ipc/matsya.cjs', 'Matsya backup');
const varahaIPC = safeRequire('./ipc/varaha.cjs', 'Restore (Varaha)');
const gitAuthIPC = safeRequire('./ipc/gitAuth.cjs', 'Git credential');
const modelIPC     = safeRequire('./ipc/modelRouter.cjs',       'Model router');
const agentIPC         = safeRequire('./ipc/agentOrchestrator.cjs',    'Agent orchestrator');
const intelligenceIPC  = safeRequire('./ipc/intelligenceEngine.cjs',   'Intelligence engine');
const evolutionIPC         = safeRequire('./ipc/evolutionEngine.cjs',  'Evolution engine');
const resourceResearchIPC  = safeRequire('./ipc/resourceResearchEngine.cjs', 'Resource research');
const resourceOrchestrator = safeRequire('./resourceOrchestrator.cjs', 'Resource orchestrator');
// ─── Upgrade layer (additive — wraps existing, never replaces) ───────────────
const vectorMemoryIPC  = safeRequire('./ipc/vectorMemory.cjs',   'Vector memory');
const trackingIPC  = safeRequire('./ipc/tracking.cjs',           'Function tracking');
const sandboxIPC       = safeRequire('./ipc/sandboxEngine.cjs',  'Execution sandbox');
const graphIPC         = safeRequire('./ipc/graphReasoner.cjs',  'Graph planner');
const selfCareIPC      = safeRequire('./ipc/selfCare.cjs',       'Self-care monitor');
const autonomyControlIPC = safeRequire('./ipc/autonomyControl.cjs', 'Autonomy control');
// ─── Neural Lattice Nexus + Code Intelligence ─────────────────────────────────
const eventBus         = safeRequire('./ramaEventBus.cjs',       'Event bus');
const astIPC           = safeRequire('./ipc/astEngine.cjs',      'Code comprehension');
const codeRegenIPC     = safeRequire('./ipc/codeRegenEngine.cjs','Self-modification');
// ─── Immutable Encryption Foundry ────────────────────────────────────────────
// These two are load-bearing for identity and encryption. They are still loaded
// through safeRequire so the failure is *reported* rather than silent, but the
// startup doctor treats their absence as fatal rather than degraded.
const nucleusSealer    = safeRequire('./nucleusSealer.cjs',      'Nucleus (identity)');
const ipcEncryption    = safeRequire('./ipcEncryption.cjs',      'IPC encryption');
// ─── Shared foundations (one HTTP client, one approval ledger) ────────────────
const proposalLedger   = safeRequire('./lib/proposals.cjs',      'Approval ledger');
// The autonomy fence. `proposals.cjs` is protected, so the policy and the stop are consulted at the two
// seams that exist: the ledger's IPC registration, and a registered applier. See SELF_UPGRADE.md §E.1/§E.2
// and docs/research/self-upgrade-build.md.
const autonomyGate     = safeRequire('./lib/autonomyGate.cjs',   'Autonomy gate');
const upgradeApplier   = safeRequire('./lib/upgradeApplier.cjs', 'Upgrade applier');
// ─── Genome / Instance layer (holonic architecture) ───────────────────────────
const genomeIPC        = safeRequire('./genome.cjs',             'Genome');
const genomeApplier    = safeRequire('./lib/genomeApplier.cjs',  'Genome applier');
const releaseChannel   = safeRequire('./lib/releaseChannel.cjs', 'Release channel');
const localUpdateEngine = safeRequire('./lib/localUpdateEngine.cjs', 'Local self-update');
const publishProposal  = safeRequire('./lib/publishProposal.cjs','Proposal publishing');
const authIPC          = safeRequire('./ipc/authEngine.cjs',     'Authentication');
const instanceIPC      = safeRequire('./ipc/instanceManager.cjs','Instance lifecycle');
const metaCognitionIPC = safeRequire('./ipc/metaCognition.cjs',  'Meta-cognition');
const timelineIPC      = safeRequire('./ipc/timeline.cjs',       'Timeline');
const voiceIPC         = safeRequire('./ipc/voiceEngine.cjs',    'Voice');
const sessionMgr   = safeRequire('./sessionManager.cjs',         'Session manager');
const dataStore    = safeRequire('./dataStore.cjs',              'Encrypted store');
// ─── Floating status badge (always-on-top presence indicator) ────────────────
const badgeWindow  = safeRequire('./badgeWindow.cjs',            'Status badge');
const badgeState   = safeRequire('./lib/badgeState.cjs',         'Badge state');

// ─── Appearance (persisted zoom + first-run fit to the display) ──────────────
const appearanceState = require('./lib/appearanceState.cjs');

// ─── Constants ──────────────────────────────────────────────────────────────
const isDev    = !app.isPackaged;
const isHidden = process.argv.includes('--hidden');   // Launched by auto-start
// The launcher may move the dev server if 5173 is taken, so honour its choice
const VITE_PORT = Number(process.env.RAMA_VITE_PORT) || 5173;
const VITE_URL  = `http://localhost:${VITE_PORT}`;
const BUILD_INDEX = path.join(__dirname, '..', 'build', 'index.html');

let mainWindow = null;
let tray       = null;
// Filled by the startup doctor inside whenReady, and exposed to the renderer over
// `health:startup` so the UI can show what degraded instead of leaving master to
// discover it feature by feature.
let startupHealth = null;
// The resolved electron-updater instance, or null when it could not be loaded or
// this is a dev run. Row 70 moved the require inside setupAutoUpdater() so a broken
// dependency chain could not kill startup — but two module-scope call sites (the
// tray's "Check for Updates" and the updater:install-now handler) kept referring to
// the function-local name, so clicking either threw a ReferenceError. Since
// crashGuard treats uncaughtException as always fatal, that killed a working app.
// The lazy require stays; this is where its result is kept. See spec Section 60.
let updater = null;
// What the repair pass obtained and what stayed out of reach, exposed alongside
// the diagnosis so master sees the fix and not only the fault.
let startupRepair = null;
// Subsystems whose register() threw. Every channel they own is absent, so anything
// touching one gets "No handler registered" — this is what turns that into a named
// cause instead of a guess. Surfaced through `health:startup`.
const registrationFailures = [];
// Every channel actually created, recorded as it is created. Electron offers no way
// to ask "is this channel registered", and without that a missing handler can only
// be discovered by a renderer calling it and failing.
const registeredChannels = new Set();
// What the passcode screen needs before it can do anything. If any of these are
// absent, master is looking at a dead gate and no in-app panel can tell him why.
const BOOT_CRITICAL_CHANNELS = [
  'session:is-first-run',
  'session:unlock',
  'session:status',
  'store:get',
];

// ─── Auto Updater ────────────────────────────────────────────────────────────
/** A short notice to master, wherever he can currently see one. */
function notifyUpdater(title, body) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:notice', { title, body, ts: Date.now() });
    }
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch { /* no window, no notifier — the console line at the call site stands */ }
}

/**
 * Master asking for an update check by hand, from the tray.
 *
 * Kept separate from `setupAutoUpdater`'s automatic check because the answers differ:
 * an automatic check that finds nothing should stay quiet, whereas master clicking
 * the item deserves a reply either way. Until a release is tagged the honest reply
 * is "there is no newer version yet", which per master's release policy (Section 60)
 * is the expected state and not a fault.
 */
/**
 * The one implementation of "is there a newer version". Returns a structured answer AND notifies,
 * so the tray item and the Settings button cannot drift into two different verdicts (Section 90).
 *
 * @returns {Promise<{ok:boolean, state:string, title:string, body:string, version?:string}>}
 *   `state` is one of: `dev` | `unavailable` | `up-to-date` | `none-published` | `available` |
 *   `failed`. The caller decides how to present it; this decides what is true.
 */
async function runUpdateCheck() {
  if (isDev) {
    const r = {
      ok: true, state: 'dev',
      title: 'Not available in development',
      body: 'Updates apply to an installed build.',
    };
    notifyUpdater(r.title, r.body);
    return r;
  }
  if (!updater) {
    const r = {
      ok: false, state: 'unavailable',
      title: 'Updater unavailable',
      body: 'Rāma could not load its update component in this run.',
    };
    notifyUpdater(r.title, r.body);
    return r;
  }

  try {
    const res = await updater.checkForUpdates();
    const version = res?.updateInfo?.version ?? null;

    // `checkForUpdates` resolves with the CURRENT version when nothing is newer, so a truthy
    // updateInfo is not by itself an available update — comparing against our own version is what
    // distinguishes "found a release" from "found the release we already are".
    if (version && version !== app.getVersion()) {
      const r = {
        ok: true, state: 'available', version,
        title: `Version ${version} is available`,
        body: 'It downloads in the background. You will be told when it is ready to install.',
      };
      notifyUpdater(r.title, r.body);
      return r;
    }

    const r = {
      ok: true, state: 'up-to-date',
      title: 'Rāma is up to date',
      body: `This build (${app.getVersion()}) is the newest published.`,
    };
    notifyUpdater(r.title, r.body);
    return r;
  } catch (err) {
    const msg = String(err?.message ?? err);

    // Expected until master tags a release (Section 60). Reporting it as an error would train
    // master to ignore updater messages, so it is stated as information.
    if (/no published versions/i.test(msg)) {
      console.warn('[Updater] no release published yet — expected until master tags one');
      const r = {
        ok: true, state: 'none-published',
        title: 'No releases published yet',
        body: 'This build is the current one. Nothing to update to.',
      };
      notifyUpdater(r.title, r.body);
      return r;
    }

    console.error(`[Updater] check failed: ${msg}`);
    const r = { ok: false, state: 'failed', title: 'Update check failed', body: msg };
    notifyUpdater(r.title, r.body);
    return r;
  }
}

/**
 * Master asking for an update check by hand, from the tray.
 *
 * Kept separate from `setupAutoUpdater`'s automatic check because the answers differ:
 * an automatic check that finds nothing should stay quiet, whereas master clicking
 * the item deserves a reply either way.
 */
function checkForUpdatesOnDemand() {
  runUpdateCheck().catch(() => { /* runUpdateCheck already reported */ });
}

function setupAutoUpdater() {
  if (isDev) return;

  // Lazily required, and guarded. For an installed app the updater is the ONLY
  // real repair channel — a corrected build can replace a broken one — so losing
  // it is a genuine degradation worth reporting. But it must never be the reason
  // the app cannot start, which is exactly what happened when this was a
  // module-scope require.
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (err) {
    console.warn(`[Updater] unavailable (${err.message}) — Rāma cannot self-update this install`);
    return;
  }
  if (!autoUpdater) return;
  updater = autoUpdater;   // the one reference the rest of the process may use

  autoUpdater.autoDownload    = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', (info) => {
    if (mainWindow) {
      mainWindow.webContents.send('updater:update-available', info);
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    if (mainWindow) {
      mainWindow.webContents.send('updater:update-downloaded', info);
    }
  });

  autoUpdater.on('error', (err) => {
    console.error('[Updater] Error:', err.message);
  });

  // `checkForUpdatesAndNotify()` returns a promise, and the 'error' event above
  // does NOT catch its rejection — both fire. Without this .catch() the rejection
  // was unhandled, and once crashGuard started claiming unhandledRejection it
  // became fatal for an app that had already started successfully.
  //
  // "No published versions on GitHub" is the EXPECTED state here, not a fault:
  // ledger row 53 records that no release has ever been tagged, so the releases
  // feed is legitimately empty. Reporting that as an error would train master to
  // ignore updater messages, so it is stated as information instead.
  autoUpdater.checkForUpdatesAndNotify().catch((err) => {
    const msg = String(err?.message ?? err);
    if (/no published versions/i.test(msg)) {
      console.warn('[Updater] No release has been published yet — nothing to update to. This is expected until a version is tagged.');
      return;
    }
    // Anything else is a real failure of the update channel. Worth saying, and
    // never worth killing a running app over — self-update is a capability, not a
    // prerequisite.
    console.error(`[Updater] Update check failed: ${msg}`);
  });
}

// ─── Content Security Policy ─────────────────────────────────────────────────
/**
 * CSP is applied as a response header rather than a meta tag in index.html.
 *
 * Two reasons (spec section 29):
 *   1. A header cannot be weakened by injected markup, so it is strictly stronger.
 *   2. Dev needs the Vite origin and ws: for HMR; production must not have them.
 *      One static meta tag cannot be correct for both, and the version that
 *      "works everywhere" is the loosened one.
 *
 * The Monaco CDN allowance that used to be here has been removed — the editor is
 * bundled now (Section 82), so the remote origin was dead policy surface.
 */
// MONACO_CDN IS GONE (spec Section 82). The editor is bundled locally now, so allowing a remote
// script origin bought nothing and widened the policy for no reason. Removing an unused allowance
// is a tightening, not a feature change: `script-src` is back to 'self' plus inline.
const FONTS_CSS  = 'https://fonts.googleapis.com';
const FONTS_FILE = 'https://fonts.gstatic.com';

function buildCsp() {
  const local = "'self'";
  const api   = 'http://localhost:4097 http://localhost:8001';

  // Dev additionally needs the Vite origin and its HMR websocket
  const viteOrigin = isDev ? `${VITE_URL} ws://localhost:${VITE_PORT}` : '';

  return [
    `default-src ${local}`,
    `script-src ${local} 'unsafe-inline'`,
    // Monaco's base editor worker is inlined as a blob so it can start from a file:// document.
    `worker-src ${local} blob:`,
    `style-src ${local} 'unsafe-inline' ${FONTS_CSS}`,
    `font-src ${local} ${FONTS_FILE} data:`,
    `img-src ${local} data: blob:`,
    `connect-src ${local} ${api} ${viteOrigin}`.trim(),
    `object-src 'none'`,
    `base-uri ${local}`,
    `form-action 'none'`,
  ].join('; ');
}

/**
 * Permission policy. Electron's default handler approves most requests, which is
 * more than Rāma needs. Only the microphone is required (push-to-talk voice), and
 * only for our own renderer — everything else is denied.
 */
function applyPermissions() {
  const { session } = require('electron');

  const allowed = new Set(['media', 'clipboard-sanitized-write']);

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const granted = allowed.has(permission);
    if (!granted) console.warn(`[main] Denied permission request: ${permission}`);
    callback(granted);
  });

  // Same policy for synchronous checks (getUserMedia consults this)
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));

  // Never allow a renderer to open arbitrary new windows
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });

    /*
     * AND NEVER LET THE EXISTING WINDOW NAVIGATE AWAY (Section 196.3).
     *
     * `setWindowOpenHandler` covers `window.open`. It does NOT cover `location =`, a form post or a
     * link that replaces the current document — and a renderer that navigates to a remote origin
     * keeps this preload, so every IPC channel would then be reachable from that page. Nothing in
     * this app navigates away from its own document: the UI is a single React tree under `file://`
     * in production and the Vite origin in development. So denying it costs no functionality and
     * removes the one way a renderer could change what "our own window" means.
     *
     * The allowed origins are derived from what the window was actually loaded with rather than
     * listed again here, because a second list is a second thing to forget to update.
     */
    contents.on('will-navigate', (event, url) => {
      const current = contents.getURL();
      const sameDocument = (a, b) => {
        try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
      };
      // `file://` has a null origin in the URL sense, so compare by scheme for it.
      const bothFile = url.startsWith('file://') && String(current).startsWith('file://');
      if (bothFile || sameDocument(url, current)) return;
      event.preventDefault();
      console.warn(`[main] Blocked navigation to ${url}`);
      shell.openExternal(url).catch(() => {});
    });

    // No <webview> is used anywhere in this app, so an attempt to attach one is either a mistake or
    // someone else's idea. Refusing it is free.
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
      console.warn('[main] Blocked <webview> attachment');
    });
  });
}

function applyCsp() {
  const { session } = require('electron');
  const csp = buildCsp();
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

// ─── Renderer resolution ─────────────────────────────────────────────────────
/**
 * Is the Vite dev server actually serving the app? Answering the socket is not
 * the same as serving the entry — a dev server with a missing index.html returns
 * 404 on every request while looking perfectly alive to a port check.
 */
async function probeVite(timeoutMs = 1500) {
  // Routed through lib/http.cjs (invariant I9 — one main-process HTTP
  // client) rather than a raw require('http').get. maxSize keeps this cheap
  // even if the dev server ever answered with something huge.
  const net = require('./lib/http.cjs');
  const res = await net.get(`http://localhost:${VITE_PORT}/`, {
    timeout: timeoutMs, retries: 0, maxSize: 16384,
  });
  if (!res.ok || res.status !== 200) return false;
  return (res.body || '').includes('id="root"');
}

/**
 * A blank window is never an acceptable outcome. If neither the dev server nor a
 * production build can be loaded, render a diagnostic page that says what was
 * tried, what failed, and the command that fixes it. It is a data URL, so it
 * needs no bundle and cannot itself fail to load.
 */
function bootFailurePage(attempts) {
  const rows = attempts.map(a =>
    `<li><span class="${a.ok ? 'ok' : 'no'}">${a.ok ? '✓' : '✕'}</span> ${a.what}<em>${a.detail}</em></li>`
  ).join('');

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Rāma AGI — startup</title>
<style>
  :root{--bg:#030810;--fg:#c9d6e2;--dim:#6d8296;--cyan:#00c8ff;--gold:#d4a940;--red:#ff3b5c}
  *{box-sizing:border-box}
  body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
       background:radial-gradient(ellipse 80% 60% at 50% -10%,rgba(0,120,200,.18),transparent 60%),var(--bg);
       color:var(--fg);font:13px/1.7 "JetBrains Mono",Consolas,monospace}
  .card{width:640px;max-width:92vw;padding:34px;border:1px solid rgba(0,200,255,.22);border-radius:10px;
        background:rgba(8,16,28,.72)}
  h1{margin:0 0 4px;font-size:17px;letter-spacing:.14em;color:var(--cyan)}
  .sub{color:var(--dim);font-size:11px;margin-bottom:22px}
  ul{list-style:none;padding:0;margin:0 0 22px}
  li{padding:7px 0;border-bottom:1px solid rgba(255,255,255,.06)}
  li em{display:block;color:var(--dim);font-style:normal;font-size:11px;margin-left:22px}
  .ok{color:#28d17c;margin-right:8px}.no{color:var(--red);margin-right:8px}
  .fix{padding:13px 15px;border:1px solid rgba(212,169,64,.3);background:rgba(212,169,64,.07);
       border-radius:6px;color:var(--gold);font-size:12px}
  code{display:block;margin-top:7px;color:var(--fg);user-select:all}
  button{margin-top:22px;width:100%;padding:11px;cursor:pointer;font:inherit;letter-spacing:.1em;
         color:var(--cyan);background:rgba(0,200,255,.09);border:1px solid rgba(0,200,255,.4);border-radius:6px}
  button:hover{background:rgba(0,200,255,.16)}
</style></head><body><div class="card">
  <h1>RĀMA AGI</h1>
  <div class="sub">The interface could not be loaded. Rāma's engines are running — only the window is empty.</div>
  <ul>${rows}</ul>
  <div class="fix">Build the interface, then reopen:<code>npm install &amp;&amp; npm run build &amp;&amp; node start.cjs --prod</code></div>
  <button onclick="location.reload()">Retry</button>
</div></body></html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Resolve what to load, in order of preference, and always end up with something
 * on screen. `RAMA_UI_MODE=build` lets the launcher force the built files after
 * it has decided the dev server is not viable.
 */
async function loadRenderer(win) {
  const attempts = [];
  const forceBuild = process.env.RAMA_UI_MODE === 'build';

  if (isDev && !forceBuild) {
    if (await probeVite()) {
      attempts.push({ ok: true, what: 'Vite dev server', detail: VITE_URL });
      await win.loadURL(VITE_URL);
      win.webContents.openDevTools({ mode: 'detach' });
      return { source: 'vite', attempts };
    }
    attempts.push({
      ok: false,
      what: 'Vite dev server',
      detail: 'not serving the app entry on :5173 — falling back to the build',
    });
  } else if (forceBuild) {
    attempts.push({ ok: true, what: 'Mode', detail: 'launcher selected the production build' });
  }

  if (fs.existsSync(BUILD_INDEX)) {
    attempts.push({ ok: true, what: 'Production build', detail: BUILD_INDEX });
    await win.loadFile(BUILD_INDEX);
    return { source: 'build', attempts };
  }

  attempts.push({ ok: false, what: 'Production build', detail: `not found at ${BUILD_INDEX}` });
  console.error('[main] No renderer available — showing the startup diagnostic page');
  await win.loadURL(bootFailurePage(attempts));
  return { source: 'diagnostic', attempts };
}

// ─── Appearance ──────────────────────────────────────────────────────────────
/**
 * Whole-surface scaling. The interface is built from hundreds of inline
 * `fontSize` values, which no CSS rule can raise — `setZoomFactor` is the only
 * mechanism that scales every pixel including inline styles, which is exactly the
 * problem it exists for. See spec section 35.
 *
 * Bounds are deliberate: below 0.6 the chrome becomes unusable, above 2.0 the
 * fixed-height titlebar clips. The value is clamped rather than rejected so a
 * voice or chat command can never render Rāma unusable.
 */
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2.0;

function clampZoom(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n));
}

// ─── Local self-update (master's own git repo → install → build → apply) ────
/**
 * Master-triggered local CI/CD: pull the configured repo, install/build only
 * what changed, and apply the result to THIS running instance. No external
 * pipeline — see RAMA_AGI_MASTER_SPEC.md Section 40. Gated by tier, not by
 * proposals.cjs (I6 governs Rāma authoring its own changes; this is master
 * fetching commits that already exist in their own git history).
 */
/**
 * Workspace registry + project scaffolding (spec Section 86).
 *
 * The registry is the shared context every page reads instead of asking master to re-select the
 * same folder. Reads sit on `git.read` (tier 3) because a list of folder paths master already chose
 * is not privileged; creating a project WRITES FILES, so that needs `os.filesystem-write`.
 */
/**
 * `self:describe` — the subject Rāma's capabilities belong to (Section 88).
 *
 * Master: *"without any 'self' how would all capabilities get a meaning"*. Self-knowledge sat in
 * five modules that never composed; this composes them, from real probes, and reports its own
 * LIMITS alongside its abilities.
 *
 * GATE: `self.describe` (tier 3 — any signed-in account) for identity, ability and limits, plus a
 * SEPARATE `mind.view` (tier 0 — master) check for the experience section (Section 89).
 *
 * Why not gate the whole thing on `mind.view`: a non-master would then see nothing about what Rāma
 * can and cannot do, and THE LIMITS ARE WHAT AN ORDINARY USER NEEDS MOST — they say where the tool
 * will not help and where the user's own judgement is still required. Hiding them produces exactly
 * the false confidence this whole feature was written against.
 *
 * Why the experience section is separate: the recorded counts, failures and reflex rate ARE the
 * experiential dataset, which existing policy makes master-only. It is OMITTED rather than zeroed —
 * zeros would be a measured-looking claim that Rāma has done nothing.
 *
 * Every probe is wrapped so an absent or broken subsystem becomes an unmeasured field rather than
 * a failed call — the whole point is that this answers even on a degraded install.
 */
/**
 * The background schedule, and the daily upgrade review it drives (Section 96).
 *
 * Master: *"Online search is a regular thing at a set interval to keep RAMA up to date… it applies to
 * existing ones and also future ones"*, and *"for this RAMA needs to verify every day online"*.
 *
 * Two tasks are registered here, and later modules register the same way rather than growing their
 * own timers. Nothing scheduled ever CHANGES anything: the catalogue task refreshes a cache and the
 * dependency task files a proposal for master. Both are reads.
 */
function registerRefresh(ipcMain) {
  const capability = require('./lib/capability.cjs');
  const sched = safeRequire('./lib/refreshScheduler.cjs', 'Refresh scheduler');
  if (!sched) return;

  try { sched.useStore(require('./dataStore.cjs')); } catch { /* lazy fallback inside the module */ }

  const DAY = 24 * 60 * 60 * 1000;

  // ── Task: keep Ollama's library and retirement schedule current (Section 93) ──
  sched.register({
    name: 'ollama-catalog',
    label: 'Ollama model library and retirement schedule',
    intervalMs: DAY,
    capability: 'models.add-key',
    run: async () => {
      const net = require('./lib/http.cjs');
      return require('./lib/ollamaLibrary.cjs').refresh({
        fetchText: (url) => net.get(url).then(r => (typeof r === 'string' ? r : r?.body ?? '')),
      });
    },
  });

  // ── Task: the daily dependency review master asked for ───────────────────────
  sched.register({
    name: 'dependency-review',
    label: 'Daily dependency upgrade review',
    intervalMs: DAY,
    capability: 'self-modify.view',
    run: async () => runDependencyReview({ file: true }),
  });

  // ── Task: Matsya — one snapshot a day, unattended (Section 208) ───────────────
  //
  // `capability: null` IS DELIBERATE AND IS NOT AN OMISSION (208.3). There is no backup capability
  // in shared/capabilities.json, inventing one means editing master's protected file, and the
  // scheduler holds no user so nothing could be evaluated against it anyway. The real condition is
  // stronger: the key cannot be released without the vault, and the vault cannot be opened without
  // master's passcode — a possession of his, not an assertion about him.
  //
  // DAILY, which is below matsyaReadiness.STALE_AFTER_DAYS of 7, so six consecutive misses are
  // tolerated before the health panel calls the backup stale (208.4).
  sched.register({
    name: 'matsya-snapshot',
    label: 'Daily encrypted backup',
    intervalMs: DAY,
    capability: null,
    run: async () => runMatsyaSnapshot(),
  });

  /**
   * Take one snapshot, or report honestly that it correctly did not.
   *
   * A SKIP RETURNS ok:true (208.2). The scheduler multiplies the interval by `2 ** failures` capped
   * at 32, so reporting a locked vault as a failure would let the period in which no backup is
   * possible set the delay for when backups resume. Five locked ticks and the next attempt is a
   * month away, with nothing broken and nothing warned.
   */
  async function runMatsyaSnapshot() {
    const matsyaRun = safeRequire('./lib/matsyaRun.cjs', 'Matsya snapshot');
    // BOTH ARE SKIPS, NOT FAILURES, for the 208.2 reason: a module that would not load is a broken
    // installation, and letting it drive the backoff would then delay backups once it is repaired.
    if (!matsyaRun) return { ok: true, note: 'skipped — the backup module could not be loaded' };
    if (!dataStore || typeof dataStore.getDataDir !== 'function') {
      return { ok: true, note: 'skipped — the encrypted store is not available' };
    }

    const nodeCrypto = require('crypto');
    const core = require('./cryptoCore.cjs');
    const keyStore = require('./lib/matsyaKeyStore.cjs');
    const matsyaKey = require('./lib/matsyaKey.cjs');
    const matsyaRules = require('./lib/matsya.cjs');
    const state = require('./lib/matsyaState.cjs');

    const userData = app.getPath('userData');
    // The SAME paths the startup diagnosis already uses (see the matsyaState.gather call below in
    // this file): the app's data root IS userData, and the phrase record sits under `system/`.
    const phraseRecordPath = path.join(userData, 'system', 'matsya-phrase.json');
    const storedKeyPath = path.join(userData, 'system', 'matsya-key.json');

    /**
     * THE WALK ROOT IS `<userData>/data`, NOT userData, AND THE DIFFERENCE IS NOT COSMETIC (208.7).
     *
     * `userData` is Electron's profile directory. On this machine it holds Cache, Code Cache,
     * GPUCache, ShaderCache, blob_storage, Network, Local Storage, Session Storage — and
     * `python-env`, the StockMind virtualenv, which is hundreds of megabytes. Walking it with the
     * `data/` prefix would hand every one of those to the classifier, whose `data/` catch-all would
     * claim them as `encrypt`, and the daily backup would copy a Chromium cache and a Python
     * installation forever, on a destination that may never be pruned.
     *
     * `dataStore.getDataDir()` is `<userData>/data` and holds `<domain>.enc` for each of the eleven
     * domains. Every one is `.enc`, which `matsya.classify` calls `ciphertext` and copies as-is —
     * so the stored bytes are STABLE, the digest is stable, and the shared blob store deduplicates
     * them exactly as 208.1 intended. The real backup is cheap for a reason I did not design: the
     * store was already encrypted at rest.
     *
     * The emitted paths are `data/users.enc`, so they resolve against userData WITHOUT stripping.
     */
    // From `dataStore` itself, not recomputed: one source of truth for where the store lives, so a
    // future change to the layout cannot leave the backup reading a directory that moved.
    const dataDir = dataStore.getDataDir();
    const resolveIn = (rel) => path.join(userData, rel);

    const facts = state.gather({
      dataDir,
      phraseRecordPath,
      storedKeyPath,
      exists: (p) => fs.existsSync(p),
      statfs: (p) => fs.statfsSync(p),
      readDir: (p) => fs.readdirSync(p),
      readText: (p) => fs.readFileSync(p, 'utf8'),
    });

    const readStoredKey = () => {
      // NOTHING WRITES THIS FILE YET. The operating copy is created in the Backup panel (205.7
      // item 2), because wrapping the secret needs the vault open, which no CLI can do. Until then
      // this returns null and the task SKIPS — which is why the skip had to be a success (208.2),
      // or the schedule would back off to a month before the feature ever shipped.
      try {
        if (!fs.existsSync(storedKeyPath)) return null;
        return JSON.parse(fs.readFileSync(storedKeyPath, 'utf8'));
      } catch { return null; }
    };

    /**
     * STOCKMIND'S EVOLUTION, NAMED SO IT TRAVELS (Section 223.10).
     *
     * The engine's learned state lives at `<userData>/stockmind`, a sibling of `<userData>/data`,
     * so the data/ walk never reaches it and a backup captured master's records but not the
     * evolution. It is named here the way the vault is, but SELECTIVELY: only the LEARNED state is
     * carried — the trained model artifacts under `stockmind/models/`, and the derived/learned
     * directories under `stockmind/history/` (`_strategies`, `_outcomes`, `_ledger`,
     * `_derivatives`). The raw OHLCV bars under `stockmind/history/<EXCHANGE>/` are DROPPED: they are
     * large and re-fetchable, and the meta-learner evolves from resolved outcomes (which travel), not
     * from re-reading raw bars, so excluding them loses no capability. The classifier only says HOW a
     * carried path may leave; this selection says WHICH, beside the vault selection, because it is a
     * policy about size and re-fetchability, not about secrecy. The WHICH predicate lives beside the
     * classifier in matsya.cjs (`isLearnedStatePath`) so it is pure and directly tested.
     */
    const stockmindFiles = (() => {
      try {
        const root = path.join(userData, 'stockmind');
        if (!fs.existsSync(root)) return [];
        return matsyaRun.walk({
          root,
          prefix: 'stockmind',
          readDir: (p) => fs.readdirSync(p),
          lstat: (p) => fs.lstatSync(p),
        }).files.filter(matsyaRules.isLearnedStatePath);
      } catch { return []; }
    })();

    return matsyaRun.run({
      unlocked: () => core.isUnlocked(),
      phraseRecord: () => (facts.phraseRecorded ? { fingerprint: facts.phraseFingerprint } : null),
      storedKey: readStoredKey,
      unwrap: (record) => keyStore.unwrap({
        record,
        decrypt: (buf) => core.decryptBuffer(buf),
        fingerprintOf: matsyaKey.fingerprint,
      }),
      /**
       * A FRESH SALT PER SNAPSHOT, and it is what makes the backup restorable elsewhere.
       *
       * `cryptoCore.encryptBuffer` demands `{ encKey:32, hmacKey:64, salt:32 }` and writes the salt
       * into the blob header; `cryptoCore.saltOf` reads it back without a key. So a replacement
       * machine recovers the salt from the blob, re-derives from the phrase on paper, and decrypts.
       * `matsyaKey.deriveKeys` returns only the two keys, so the salt is attached here.
       */
      keysFrom: (secret) => {
        const salt = nodeCrypto.randomBytes(32);
        return { ...matsyaKey.deriveKeys(secret, salt), salt };
      },
      destination: () => facts.destination,
      dataDir,
      readDir: (p) => fs.readdirSync(p),
      lstat: (p) => fs.lstatSync(p),
      read: (rel) => fs.readFileSync(resolveIn(rel)),
      // The credential vault and its salt live at the userData ROOT, not under data/, so the walk
      // never reaches them (Section 221.9). Name them for the backup; matsyaRun includes them only if
      // readable, so a machine with no vault yet is unaffected. `rama_vault.enc` is copied as-is
      // ciphertext; `rama_vault.salt` travels re-encrypted, exactly as rama.salt already does.
      // `stockmindFiles` carries the engine's learned state so evolution rides Road 2 (Section 223.10).
      extraFiles: ['rama_vault.enc', 'rama_vault.salt', ...stockmindFiles],
      write: (p, bytes) => {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, bytes);
      },
      encrypt: (buf, keys) => core.encryptBuffer(buf, '', keys),
      digest: (buf) => nodeCrypto.createHash('sha256').update(buf).digest('hex'),
    });
  }

  /**
   * Gather registry facts, assess them, and file ONE proposal when there is anything to say.
   *
   * SCHEDULED PATH ONLY. The on-demand reader master clicks lives in `ipc/system.cjs` now
   * (Section 182.0) — it adds the tree-wide scan and the triage this one has no access to. `file`
   * stays a parameter because a review that filed on every glance would make the approval queue
   * grow every time master looked at it, and the distinction is the reason the split is safe:
   * nothing reachable from a screen can add to the queue.
   */
  async function runDependencyReview({ file = false } = {}) {
    const net = require('./lib/http.cjs');
    const sources = require('./lib/registrySources.cjs');
    const advisor = require('./lib/dependencyAdvisor.cjs');

    let pinned = {};
    try {
      const pkg = require(path.join(app.getAppPath(), 'package.json'));
      pinned = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    } catch (err) {
      return { ok: false, error: `could not read package.json: ${err.message}` };
    }

    const { rows, failures } = await sources.collect({
      pinned,
      getJson: (url) => net.getJson(url),
      postJson: (url, body) => net.postJson(url, body),
    });

    const review = advisor.review(rows);

    // Only file when there is an action to approve. A proposal saying "nothing to do" is noise in a
    // queue whose whole value is that everything in it needs a decision.
    let filed = null;
    if (file && review.actionable.length > 0) {
      try {
        filed = proposalLedger.create(advisor.toProposal(review));
      } catch (err) {
        filed = { ok: false, error: err.message };
      }
    }

    return {
      ok: true,
      summary: review.summary,
      actionable: review.actionable.length,
      // Reported rather than swallowed: a review that could not reach the registry for ten packages
      // is a different thing from one that found them all healthy.
      lookupFailures: failures,
      filed,
      note: failures.length
        ? `${failures.length} package(s) could not be checked`
        : null,
    };
  }

  // ── IPC ─────────────────────────────────────────────────────────────────────
  ipcMain.handle('refresh:status', async (_e, { user } = {}) => {
    const denied = capability.deny(user, 'git.read');
    if (denied) return denied;
    return { ok: true, data: sched.status() };
  });

  /** Run one task by hand. Master-only: it reaches the network and may file a proposal. */
  ipcMain.handle('refresh:run', async (_e, { user, name } = {}) => {
    if (!capability.can(user, 'self-modify.view')) {
      return { ok: false, error: 'Access denied: "self-modify.view" required' };
    }
    return sched.runNow(name);
  });

  // `deps:review` WAS REGISTERED HERE, AND THAT IS WHY THE DAILY SCHEDULE STOPPED (Section 182.0).
  //
  // Section 180 added a second, richer handler for the same channel in `ipc/system.cjs`, on the
  // false premise that nothing answered it. `ipcMain.handle` THROWS on a duplicate channel, and
  // 'System sensing' registers before 'Refresh schedule', so this line threw — and the throw landed
  // in the REGISTRATIONS catch, which abandoned the rest of this function. The rest of this
  // function is `sched.start()`. So from that commit until this one, no background task ran at all:
  // not the Ollama catalogue refresh, not the daily dependency review. The handler was the visible
  // change; the silent schedule was the cost, and nothing was positioned to notice it.
  //
  // The reader now lives in `ipc/system.cjs` (one channel, one handler), and the recorder in
  // `startApp` reports a collision by name instead of letting it cost a subsystem its remaining
  // registrations.

  // Started after registration so the first pass sees every task and can spread them.
  sched.start();
}

function registerSelfModel(ipcMain) {
  const capability = require('./lib/capability.cjs');
  const selfModel = safeRequire('./lib/selfModel.cjs', 'Self-model');
  if (!selfModel) return;

  // `reflexSkills` and `voiceLevel` are supplied by the caller because they are genuinely only
  // known in the renderer — the tier-0 skill registry lives in `src/services/cognition.js` and the
  // voice ladder in `src/services/voiceEngine.js`. Absent, they report as unmeasured rather than 0.
  ipcMain.handle('self:describe', async (_e, { user, reflexSkills, voiceLevel } = {}) => {
    const denied = capability.deny(user, 'self.describe');
    if (denied) return denied;

    const probes = {
      app: () => ({
        name: app.getName(),
        version: app.getVersion(),
        packaged: app.isPackaged,
      }),

      // ATTESTATION ONLY. `isSealed()` is a boolean; the loyalty matrix is never touched (I16).
      nucleus: () => (nucleusSealer
        ? { sealed: !!nucleusSealer.isSealed(), verified: !!nucleusSealer.isSealed() }
        : undefined),

      // The one sanctioned identity field — a display name, not the matrix (Section 56).
      serves: () => require('./lib/loyaltyCore.cjs').displayIdentity(),

      // `role` stays null deliberately: a role is a lens over the genome and is recorded per
      // SPAWNED instance, not for the host process. Reporting 'prime' here would be a guess.
      instance: () => ({
        role: null,
        genesExpressed: null,
        totalGenes: require('./genome.cjs').GENES.length,
      }),

      // Measured, not assumed: 'available' for an ollama id means :11434 actually reported it.
      tiers: () => {
        const router = require('./ipc/modelRouter.cjs');
        const status = router.credentialStatus();
        const entries = Object.entries(status);
        const localUp = entries.some(([id, s]) => id.startsWith('ollama/') && s === 'available');
        const cloudUp = entries.some(([id, s]) => !id.startsWith('ollama/') && s === 'available');
        return {
          reflex: {
            available: true,
            skills: Number.isInteger(reflexSkills) ? reflexSkills : null,
          },
          local: localUp
            ? { available: true }
            : { available: false, reason: 'no local model detected on localhost:11434' },
          cloud: cloudUp
            ? { available: true }
            : { available: false, reason: 'no provider key available' },
          highest: cloudUp ? 2 : (localUp ? 1 : 0),
        };
      },

      capabilities: () => {
        const names = Object.keys(capability.MATRIX || {});
        if (!names.length) return undefined;
        return {
          total: names.length,
          forUser: user ? names.filter(n => capability.can(user, n)).length : null,
        };
      },

      engines: () => ({
        python: require('./ipc/aiProcess.cjs').getRunningStatus().python,
        voiceLevel: Number.isInteger(voiceLevel) ? voiceLevel : null,
        // `archiverBlocked` is deliberately ABSENT rather than false. Only
        // `scripts/buildInstaller.cjs` resolves the archiver, and only at build time, so the
        // running app knows neither answer — and `false` would assert "not blocked", which on this
        // machine happens to be untrue. An omitted field derives no limit and claims nothing.
      }),

      workspace: () => {
        const rows = require('./lib/workspaceRegistry.cjs').list();
        return { known: rows.length, pinned: rows.filter(r => r.pinned).length };
      },

      // The counts are master's own activity record (`mind.view`, tier 0). `promptTextRecorded` is
      // handed over regardless, because whether the request text is stored is a property of the
      // CODE rather than of master's activity — and it is the one limitation every user should see.
      experience: () => {
        const summary = require('./ipc/metaCognition.cjs').experienceSummary();
        if (capability.can(user, 'mind.view')) return summary;
        return {
          restricted: true,
          reason: 'requires "mind.view" — the activity record is master-only',
          promptTextRecorded: summary.promptTextRecorded,
        };
      },
    };

    try {
      return { ok: true, data: await selfModel.describe(probes) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

function registerWorkspace(ipcMain) {
  const capability = require('./lib/capability.cjs');
  const registry = safeRequire('./lib/workspaceRegistry.cjs', 'Workspace registry');
  const scaffold = safeRequire('./lib/projectScaffold.cjs', 'Project scaffold');
  if (!registry) return;

  // Inject the real store once, so the module itself never requires Electron and stays testable.
  try { registry.useStore(require('./dataStore.cjs')); } catch { /* falls back to lazy require */ }

  const readGate = (user) => capability.deny(user, 'git.read');

  ipcMain.handle('workspace:list', async (_e, { user } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    try { return { ok: true, data: registry.list() }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('workspace:preferred', async (_e, { user, requireGit } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    try { return { ok: true, data: registry.preferred({ requireGit: !!requireGit }) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('workspace:register', async (_e, { user, ...opts } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    try { return registry.register(opts); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('workspace:touch', async (_e, { user, path: p } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    try { return registry.touch(p); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('workspace:pin', async (_e, { user, path: p, pinned } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    try { return registry.pin(p, pinned !== false); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('workspace:forget', async (_e, { user, path: p } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    try { return registry.forget(p); }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('workspace:detect', async (_e, { user, path: p } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    try { return { ok: true, data: registry.detect(p) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  if (!scaffold) return;

  ipcMain.handle('workspace:templates', async (_e, { user } = {}) => {
    const denied = readGate(user);
    if (denied) return denied;
    return { ok: true, data: scaffold.templateList() };
  });

  // Writes files, so a stricter gate than merely remembering a path.
  ipcMain.handle('workspace:create', async (event, { user, ...opts } = {}) => {
    const denied = capability.deny(user, 'os.filesystem-write');
    if (denied) return denied;
    try {
      return scaffold.create({
        ...opts,
        onLog: (chunk) => event.sender.send('workspace:log', chunk),
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

function registerLocalUpdate(ipcMain) {
  const capability = require('./lib/capability.cjs');

  // `packaged` and `appPath` are INJECTED rather than read from `electron` inside the library, so
  // localUpdateEngine stays a pure unit testable without an Electron runtime (Section 80).
  const updateContext = () => ({
    packaged: app.isPackaged,
    appPath:  (() => { try { return app.getAppPath(); } catch { return null; } })(),
    // I18: the ONLY interpreter an update may install into is Rāma's own virtualenv. Injected for
    // the same reason as the two above — the library stays testable without an Electron runtime —
    // and `null` is a safe answer, because `pipInterpreter` then reports and skips rather than
    // falling back to master's system Python, which is what it used to do.
    venvPython: (() => {
      try {
        return require('./lib/engineBootstrap.cjs').layout({
          userData: app.getPath('userData'), backendPath: '', platform: process.platform,
        }).venvPython;
      } catch { return null; }
    })(),
  });

  ipcMain.handle('update:check', async (_e, { repoPath } = {}) => {
    return localUpdateEngine.checkForUpdates(repoPath, updateContext());
  });

  ipcMain.handle('update:pull-build', async (event, { user, repoPath, force } = {}) => {
    if (!capability.can(user, 'system.self-update')) {
      const who = capability.TIER_LABELS[String(user?.tier)] ?? 'This account';
      return { ok: false, error: `${who} may not trigger a local update (needs "system.self-update")` };
    }
    return localUpdateEngine.pullBuildApply({
      repoPath, force, ...updateContext(),
      onLog: (chunk) => event.sender.send('update:log', chunk),
    });
  });

  // Reload just the window — safe when only the renderer changed
  ipcMain.handle('update:reload-window', async (_e, { user } = {}) => {
    if (!capability.can(user, 'system.self-update')) return { ok: false, error: 'Not permitted' };
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'No window' };
    mainWindow.webContents.reloadIgnoringCache();
    return { ok: true };
  });

  // Full relaunch — needed when electron/server/deps changed. Uses Electron's
  // own relaunch, so this respects the same lifecycle a manual restart would
  // (session locks, tray cleanup via 'before-quit' handlers already wired).
  ipcMain.handle('update:restart-app', async (_e, { user } = {}) => {
    if (!capability.can(user, 'system.self-update')) return { ok: false, error: 'Not permitted' };
    app.relaunch();
    app.isQuiting = true;
    app.exit(0);
    return { ok: true };
  });

  // ── Update channel: a folder installs can update themselves from (Section 84) ──
  //
  // `userDataPath` is injected here rather than read inside the module, so `updateChannel.cjs`
  // stays testable under plain node — the same reason Section 80 injects `packaged`/`appPath`.
  const channelCtx = (override) => {
    const uc = safeRequire('./lib/updateChannel.cjs', 'Update channel');
    if (!uc) return { uc: null, dir: null };
    let userDataPath = null;
    try { userDataPath = app.getPath('userData'); } catch { /* very early */ }
    return { uc, dir: uc.channelDir({ userDataPath, override: override || null }) };
  };

  ipcMain.handle('update:channel-status', async (_e, { user, dir } = {}) => {
    if (!capability.can(user, 'stockmind.view') && !capability.can(user, 'system.self-update')) {
      // Reading whether an update exists is not privileged; writing or applying one is.
      return { ok: false, error: 'Not permitted' };
    }
    const { uc, dir: resolved } = channelCtx(dir);
    if (!uc) return { ok: false, error: 'Update channel unavailable' };
    let version = null;
    try { version = app.getVersion(); } catch { /* unknown */ }
    return { ok: true, data: uc.status({ dir: resolved, currentVersion: version }) };
  });

  ipcMain.handle('update:channel-publish', async (_e, { user, dir, repoPath, notes } = {}) => {
    if (!capability.can(user, 'system.self-update')) return { ok: false, error: 'Not permitted' };
    const { uc, dir: resolved } = channelCtx(dir);
    const pipeline = safeRequire('./lib/selfBuildPipeline.cjs', 'Self-build pipeline');
    if (!uc || !pipeline) return { ok: false, error: 'Update channel unavailable' };
    if (!repoPath) return { ok: false, error: 'repoPath is required to find the built artefact' };
    try {
      const fsx = require('fs');
      const pathx = require('path');
      const outDir = pathx.join(repoPath, pipeline.OUTPUT_DIR);
      if (!fsx.existsSync(outDir)) {
        return { ok: false, error: `${pipeline.OUTPUT_DIR}/ does not exist — build first` };
      }
      const entries = fsx.readdirSync(outDir).map((name) => {
        const st = fsx.statSync(pathx.join(outDir, name));
        return { name, size: st.size, mtimeMs: st.mtimeMs, isDirectory: st.isDirectory() };
      });
      // Same freshness rule as Section 83, with a grace window so "build then publish" works as
      // one action. Publishing a leftover artefact would push an OLDER build to every install.
      const scan = pipeline.classifyArtifacts(entries, Date.now() - 30 * 60 * 1000);
      const chosen = scan.installer || scan.portable;
      if (!chosen) {
        return { ok: false, error: 'no installer or archive from the last 30 minutes to publish' };
      }
      const pkg = JSON.parse(fsx.readFileSync(pathx.join(repoPath, 'package.json'), 'utf8'));
      return uc.publish({
        artefactPath: pathx.join(outDir, chosen.name),
        dir: resolved,
        version: pkg.version,
        product: pkg.build?.productName || pkg.name,
        notes: notes || null,
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // Runs an executable from the channel folder and closes Rāma. Master-only, never automatic.
  ipcMain.handle('update:channel-apply', async (_e, { user, dir } = {}) => {
    if (!capability.can(user, 'system.self-update')) return { ok: false, error: 'Not permitted' };
    const { uc, dir: resolved } = channelCtx(dir);
    if (!uc) return { ok: false, error: 'Update channel unavailable' };
    const res = uc.apply({ dir: resolved });
    if (!res.ok) return res;
    setTimeout(() => { app.isQuiting = true; app.quit(); }, 1500);
    return res;
  });

  // ── Self-build pipeline (Section 83) ──────────────────────────────────────
  //
  // Builds the next version from a source checkout and hands the installer to Windows. Master
  // installed from a setup file, and a packaged Windows app cannot overwrite its own running
  // executable — so this is the only honest route to "assimilate into the old build".
  ipcMain.handle('update:self-build', async (event, { user, repoPath, pull } = {}) => {
    if (!capability.can(user, 'system.self-update')) {
      const who = capability.TIER_LABELS[String(user?.tier)] ?? 'This account';
      return { ok: false, error: `${who} may not build a release (needs "system.self-update")` };
    }
    const pipeline = safeRequire('./lib/selfBuildPipeline.cjs', 'Self-build pipeline');
    if (!pipeline) return { ok: false, error: 'Self-build pipeline unavailable' };
    return pipeline.build({
      repoPath, pull: !!pull,
      onLog: (chunk) => event.sender.send('update:log', chunk),
    });
  });

  // ONE ACTION: bump → pull → build → verify → publish → prune (Section 87). The steps existed
  // separately; composing them here rather than in the renderer keeps the ordering and the failure
  // handling somewhere testable.
  ipcMain.handle('update:release', async (event, { user, ...opts } = {}) => {
    if (!capability.can(user, 'system.self-update')) {
      const who = capability.TIER_LABELS[String(user?.tier)] ?? 'This account';
      return { ok: false, error: `${who} may not cut a release (needs "system.self-update")` };
    }
    const pipeline = safeRequire('./lib/selfBuildPipeline.cjs', 'Self-build pipeline');
    if (!pipeline) return { ok: false, error: 'Self-build pipeline unavailable' };
    return pipeline.release({
      ...opts,
      onLog: (chunk) => event.sender.send('update:log', chunk),
    });
  });

  // DELIBERATELY A SEPARATE CALL. This closes Rāma. Bundling it into the build would mean one
  // click both compiles for minutes and then quits, with no moment in between for master to read
  // what was produced or change his mind.
  ipcMain.handle('update:install-build', async (_e, { user, repoPath, fileName } = {}) => {
    if (!capability.can(user, 'system.self-update')) {
      return { ok: false, error: 'Not permitted' };
    }
    const pipeline = safeRequire('./lib/selfBuildPipeline.cjs', 'Self-build pipeline');
    if (!pipeline) return { ok: false, error: 'Self-build pipeline unavailable' };
    const res = await pipeline.launchInstaller({ repoPath, fileName });
    if (!res.ok) return res;
    // Give the installer a moment to actually start before the window disappears, so a failure to
    // launch is visible rather than looking like Rāma simply closed.
    setTimeout(() => { app.isQuiting = true; app.quit(); }, 1500);
    return res;
  });

  // Respawn just the Python engine — needed when only ai_backend changed (Section 80). Kept
  // separate from `update:restart-app` because relaunching the whole application to pick up an
  // engine change is heavier than the change needs and loses master's window state.
  ipcMain.handle('update:restart-backend', async (_e, { user } = {}) => {
    if (!capability.can(user, 'system.self-update')) return { ok: false, error: 'Not permitted' };
    const aiProcess = safeRequire('./ipc/aiProcess.cjs', 'AI process');
    if (!aiProcess?.stopPythonBackendPublic) {
      return { ok: false, error: 'AI process controls unavailable' };
    }
    try {
      aiProcess.stopPythonBackendPublic();
      // The port needs a moment to free before the new process binds it.
      await new Promise(r => setTimeout(r, 700));
      const started = await aiProcess.startPythonBackendPublic();
      return started?.ok
        ? { ok: true, pid: started.pid ?? null, message: 'Python engine respawned' }
        : { ok: false, error: started?.error || 'the engine did not come back up' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

/**
 * Badge control — enable/disable (clickability), status is read-only from
 * the renderer's side (driven by actual main-process state above), and the
 * "bring everything to front" action voice/UI both call into. No capability
 * gate: same sensitivity class as window minimize/maximize (pure UI
 * visibility, not data or execution access) — any signed-in tier may do this
 * to their own visible instance.
 */
function registerBadgeIpc(ipcMain) {
  ipcMain.handle('badge:set-enabled', async (_e, enabled) => {
    badgeWindow.setEnabled(!!enabled);
    return { ok: true, enabled: !!enabled };
  });

  ipcMain.handle('badge:get-enabled', async () => {
    return { ok: true, enabled: badgeWindow.isEnabled() };
  });

  ipcMain.handle('badge:bring-to-front', async () => {
    bringToFront();
    return { ok: true };
  });

  ipcMain.handle('badge:set-hide-tray', async (_e, hide) => {
    const current = badgeState.load();
    badgeState.save({ ...current, hideTray: !!hide });
    if (hide && tray) { tray.destroy(); tray = null; }
    else if (!hide && !tray) { createTray(); }
    return { ok: true, hideTray: !!hide };
  });
}

/**
 * Apply the zoom this display deserves, once the renderer has loaded.
 *
 * Must run after load: `setZoomFactor` is per-webContents and is reset by a
 * navigation, so setting it at window-creation time would be silently undone by
 * `loadRenderer`. Called from `did-finish-load`, which fires for the dev server,
 * the built bundle and the diagnostic page alike.
 */
function applyResolvedZoom(reason = 'load') {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  try {
    const { screen } = require('electron');
    const display = screen.getPrimaryDisplay();
    const resolved = appearanceState.resolveZoom(display.workAreaSize, display.scaleFactor);
    mainWindow.webContents.setZoomFactor(resolved.zoom);
    if (resolved.fitted) {
      console.warn(
        `[appearance] fitted zoom ${resolved.zoom} to ${display.workAreaSize.width}x${display.workAreaSize.height} DIP `
        + `(scaleFactor ${display.scaleFactor}) — ${reason}`,
      );
    }
    return resolved;
  } catch (err) {
    console.warn('[appearance] could not resolve zoom:', err.message);
    return null;
  }
}

/**
 * Startup health, readable from the UI.
 *
 * No capability gate: this is the same sensitivity class as the aggregate CPU/RAM
 * numbers the Home dashboard already shows to any signed-in tier, and withholding
 * "your installation is incomplete" from the person looking at a broken feature
 * would be the opposite of useful. It reports absence, never contents.
 */
function registerHealthIpc(ipcMain) {
  ipcMain.handle('health:startup', async () => {
    if (!startupHealth) return { ok: false, error: 'Startup diagnosis has not run yet' };
    return {
      ok: true,
      data: {
        healthy:       startupHealth.ok,
        fatal:         startupHealth.fatal,
        degraded:      startupHealth.degraded,
        checks:        startupHealth.report,
        previousCrash: startupHealth.previousCrash,
        buildManifest: startupHealth.buildManifest,
        packaged:      app.isPackaged,
        // Subsystems whose IPC never registered. Without this, a missing channel is
        // only ever visible as "No handler registered" at the call site.
        registrationFailures,
        repair:        startupRepair && {
          attempted: startupRepair.attempted,
          repaired:  startupRepair.repaired,
          recovered: startupRepair.recoveredSubsystems,
          remaining: startupRepair.stillMissing,
          notes:     startupRepair.notes,
        },
      },
    };
  });

  // Repair on demand, for when master would rather not wait for a relaunch.
  ipcMain.handle('health:repair', async () => {
    if (!startupHealth) return { ok: false, error: 'Startup diagnosis has not run yet' };
    const doctor = require('./lib/startupDoctor.cjs');
    const outcome = await doctor.repair(startupHealth, {
      safeRequireFailures: loadFailures(),
      crashReports:        crashGuard.recentReports(3),
      appRoot:             path.join(__dirname, '..'),
      retryFailures,
    });
    startupRepair = outcome;
    if (outcome.rediagnosed) startupHealth = outcome.rediagnosed;
    return { ok: true, data: outcome };
  });

  // Past crashes, so a fault that killed a previous launch is visible now rather
  // than only in a file master would have to know to look for.
  ipcMain.handle('health:crash-reports', async (_e, limit) => {
    return { ok: true, data: crashGuard.recentReports(Number(limit) || 5) };
  });

  ipcMain.handle('health:crash-dir', async () => {
    return { ok: true, data: crashGuard.reportDir() };
  });
}

function registerAppearance(ipcMain) {
  // A zoom master sets by hand is remembered and stops the automatic fit from
  // ever overriding it again. Previously nothing was written down at all, so the
  // value reverted to 1.0 on the next launch and the setting looked broken.
  ipcMain.handle('appearance:set-zoom', async (_e, factor) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'No window' };
    const z = clampZoom(factor);
    mainWindow.webContents.setZoomFactor(z);
    appearanceState.rememberMasterZoom(z);
    return { ok: true, zoom: z, min: ZOOM_MIN, max: ZOOM_MAX, source: 'master' };
  });

  ipcMain.handle('appearance:get-zoom', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'No window' };
    const state = appearanceState.load();
    return {
      ok: true,
      zoom: mainWindow.webContents.getZoomFactor(),
      min: ZOOM_MIN, max: ZOOM_MAX,
      source: state.source,
      fittedFor: state.fittedFor,
    };
  });

  // Nudge by a step — what "make the text bigger" resolves to at tier 0
  ipcMain.handle('appearance:nudge-zoom', async (_e, delta) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'No window' };
    const current = mainWindow.webContents.getZoomFactor();
    const z = clampZoom(current + (Number(delta) || 0));
    mainWindow.webContents.setZoomFactor(z);
    appearanceState.rememberMasterZoom(z);
    return {
      ok: true, zoom: z, min: ZOOM_MIN, max: ZOOM_MAX, source: 'master',
      atLimit: z === ZOOM_MIN || z === ZOOM_MAX,
    };
  });

  // Hand control back to the automatic fit — the way out of a zoom master no
  // longer wants, without having to guess what this display's default was.
  ipcMain.handle('appearance:reset-zoom', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'No window' };
    appearanceState.clearMasterZoom();
    const resolved = applyResolvedZoom('reset');
    return {
      ok: true,
      zoom: resolved?.zoom ?? mainWindow.webContents.getZoomFactor(),
      min: ZOOM_MIN, max: ZOOM_MAX, source: 'auto',
    };
  });

  // What the fit would choose for the current display, without applying it.
  ipcMain.handle('appearance:display-info', async () => {
    try {
      const { screen } = require('electron');
      const d = screen.getPrimaryDisplay();
      return {
        ok: true,
        workArea: d.workAreaSize,
        scaleFactor: d.scaleFactor,
        suggestedZoom: appearanceState.fitZoomFor(d.workAreaSize),
        reference: { width: appearanceState.REF_WIDTH, height: appearanceState.REF_HEIGHT },
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

// ─── Live reload (build mode) ────────────────────────────────────────────────
/**
 * Reload the window when the launcher signals that a COMPLETE build is ready.
 *
 * The signal is a marker file the launcher writes *after* `vite build` exits
 * cleanly — deliberately not a watcher on `build/` itself, because Vite empties
 * that directory first and the window would reload onto a half-written bundle.
 *
 * `fs.watchFile` (polling) rather than `fs.watch`: on Windows a file replaced by
 * rename loses an `fs.watch` handle. One polled file every 500ms costs nothing.
 * Only installed when the window is actually loaded from the build — under Vite,
 * HMR already handles this. See spec section 34.
 */
let reloadWatcherActive = false;

function watchForRebuilds(win) {
  if (reloadWatcherActive) return;

  const marker = path.join(__dirname, '..', 'build', '.reload');
  let lastSeen = 0;

  try {
    if (fs.existsSync(marker)) lastSeen = fs.statSync(marker).mtimeMs;
  } catch { /* first run — no marker yet */ }

  fs.watchFile(marker, { interval: 500 }, (curr) => {
    if (!curr.mtimeMs || curr.mtimeMs === lastSeen) return;
    lastSeen = curr.mtimeMs;

    if (win.isDestroyed()) return;
    console.warn('[main] New build detected — reloading the window');
    // IgnoringCache so a same-named chunk cannot be served from memory
    win.webContents.reloadIgnoringCache();
  });

  reloadWatcherActive = true;
}

// ─── Main Window ─────────────────────────────────────────────────────────────
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width:           1400,
    height:          900,
    minWidth:        900,
    minHeight:       600,
    frame:           false,       // custom titlebar
    transparent:     false,
    backgroundColor: '#020408',   // --bg from design tokens
    show:            false,
    webPreferences: {
      preload:          path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration:  false,
      sandbox:          false,
    },
  });

  // Resolve the renderer: dev server → production build → diagnostic page.
  // Always ends with something on screen; never a blank window.
  loadRenderer(mainWindow).then(({ source }) => {
    console.warn(`[main] Renderer loaded from: ${source}`);
    // Under Vite, HMR already applies renderer changes; only the build path needs
    // an explicit reload signal.
    if (source === 'build' && isDev) watchForRebuilds(mainWindow);
  }).catch((err) => {
    console.error('[main] Renderer load failed:', err.message);
    mainWindow?.loadURL(bootFailurePage([
      { ok: false, what: 'Renderer', detail: err.message },
    ]));
  });

  // A load failure after this point (dev server dying mid-session, for example)
  // must also surface in the window rather than leaving it blank.
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;   // -3 = aborted, normal on navigation
    console.error(`[main] did-fail-load ${code} ${desc} ${url}`);
    mainWindow?.loadURL(bootFailurePage([
      { ok: false, what: 'Renderer', detail: `${desc} (${code}) — ${url}` },
    ]));
  });

  // Zoom is per-webContents and a navigation resets it, so it is applied after
  // every load rather than once at creation — otherwise loadRenderer's own
  // navigation would silently undo it.
  mainWindow.webContents.on('did-finish-load', () => applyResolvedZoom('did-finish-load'));

  // Show once ready to avoid white flash
  mainWindow.once('ready-to-show', () => {
    // If launched via auto-start (--hidden), start in tray only
    if (!isHidden) {
      mainWindow.show();
    }
    setupAutoUpdater();
  });

  // A broken bridge breaks everything downstream, and the renderer cannot report
  // it once window.rama is gone. Surface it in the terminal and in the window.
  ipcMain.removeAllListeners('app:preload-error');
  ipcMain.on('app:preload-error', (_e, failures) => {
    const list = Array.isArray(failures) ? failures : [String(failures)];
    console.error('[main] Preload bridge failed:', list.join(' | '));
    mainWindow?.loadURL(bootFailurePage([
      { ok: false, what: 'Preload bridge', detail: list.join(' — ') },
      { ok: true,  what: 'Engines',        detail: 'running; only the bridge to the UI is broken' },
    ]));
  });

  // Window controls via IPC
  ipcMain.on('window:minimize',     () => mainWindow?.minimize());
  ipcMain.on('window:maximize',     () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  ipcMain.on('window:close',        () => mainWindow?.close());
  ipcMain.on('window:is-maximized', (e) => {
    e.returnValue = mainWindow?.isMaximized() ?? false;
  });

  // Maximize state changes → notify renderer
  mainWindow.on('maximize',   () => mainWindow?.webContents.send('window:maximized',   true));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window:maximized', false));

  // Minimize to tray instead of taskbar close. The badge tracks this: full
  // window visible → 'live', minimized/hidden (badge is the only visible
  // presence) → 'paused'. It never goes fully invisible on its own — only
  // an explicit "disable badge" (click-through) or app quit changes that.
  mainWindow.on('minimize', () => {
    mainWindow.setSkipTaskbar(true);
    badgeWindow.setStatus('paused');
  });
  mainWindow.on('restore', () => {
    mainWindow.setSkipTaskbar(false);
    badgeWindow.setStatus('live');
  });
  mainWindow.on('show', () => {
    mainWindow.setSkipTaskbar(false);
    badgeWindow.setStatus('live');
  });
  mainWindow.on('hide', () => {
    mainWindow.setSkipTaskbar(true);
    badgeWindow.setStatus('paused');
  });

  // Closing hides to the tray, so reopening used to land on whatever page was open when master closed
  // it. He asked for Home instead — told on hide rather than on show, so the navigation has happened by
  // the time the window is visible and he never sees the old page flash (Section 110).
  mainWindow.on('hide', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    // Reuses the existing tray channel rather than adding one — `TrayNavListener` is already wired,
    // and a second channel for the same act would be a second thing to keep in step.
    mainWindow.webContents.send('nav:goto', '/');
  });

  mainWindow.on('close', (e) => {
    if (!app.isQuiting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  return mainWindow;
}

/**
 * Bring the whole app forward regardless of current visibility state — the
 * voice "come back"/"bring rama forward" action, and the badge's click
 * handler when enabled. Restores the tray icon too if it had been hidden,
 * since a hidden tray with a hidden window would otherwise leave no way
 * back in short of the badge itself.
 */
function bringToFront() {
  if (badgeState.load().hideTray && !tray) createTray();
  if (!mainWindow || mainWindow.isDestroyed()) { createMainWindow(); return; }
  mainWindow.setSkipTaskbar(false);
  mainWindow.show();
  mainWindow.focus();
  badgeWindow.setStatus('live');
}

// ─── System Tray ─────────────────────────────────────────────────────────────
function createTray() {
  /**
   * Resolve a tray icon that actually exists (spec Section 98).
   *
   * THE BUG THIS FIXES. It read `../public/icon.png`. `public/` is **not in `build.files`** — the
   * packaged app ships `build/`, `electron/`, `server/` and `shared/` — so in an installed Rāma that
   * path does not exist, `createFromPath` returned an EMPTY image, and `createEmpty()` is a perfectly
   * valid nativeImage. `new Tray(empty)` therefore succeeded with no error and produced an invisible
   * tray icon, which is exactly what master reported.
   *
   * `assets/` IS shipped, via `extraResources`, so candidates are tried in that order. A 16px source
   * is preferred over resizing a 512px one, which is what produced a muddy icon even when it loaded.
   *
   * Each candidate is checked with `isEmpty()` rather than by catching: the failure mode here is a
   * silent empty image, not a thrown error, so only the emptiness test detects it.
   */
  const iconCandidates = [
    path.join(process.resourcesPath || '', 'assets', 'icon-16.png'),
    path.join(process.resourcesPath || '', 'assets', 'icon-32.png'),
    path.join(__dirname, '..', 'assets', 'icon-16.png'),
    path.join(__dirname, '..', 'assets', 'icon-32.png'),
    path.join(__dirname, '..', 'assets', 'icon.png'),
    path.join(__dirname, '..', 'public', 'icon.png'),
  ];

  let icon = null;
  for (const candidate of iconCandidates) {
    try {
      if (!candidate || !fs.existsSync(candidate)) continue;
      const img = nativeImage.createFromPath(candidate);
      if (img.isEmpty()) continue;
      icon = img.getSize().width === 16 ? img : img.resize({ width: 16, height: 16 });
      break;
    } catch { /* try the next candidate */ }
  }

  if (!icon) {
    // Said out loud. An invisible tray icon with no log line is undiagnosable, and the previous
    // version failed exactly this way.
    console.warn('[tray] no usable icon found; the tray will appear blank. Looked in: '
      + iconCandidates.filter(Boolean).join(', '));
    icon = nativeImage.createEmpty();
  }

  tray = new Tray(icon);
  tray.setToolTip('Rāma AGI — Supreme Benevolent AGI');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '⚡ Open Rāma',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    { type: 'separator' },
    {
      label: '💬 New Conversation',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
        mainWindow?.webContents.send('nav:goto', '/');
      },
    },
    {
      label: '📊 System Status',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
        mainWindow?.webContents.send('nav:goto', '/system');
      },
    },
    {
      label: '🔄 Git Sync',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
        mainWindow?.webContents.send('nav:goto', '/git');
      },
    },
    { type: 'separator' },
    {
      label: '🔄 Check for Updates',
      click: () => { checkForUpdatesOnDemand(); },
    },
    { type: 'separator' },
    {
      label: '✕ Quit Rāma',
      click: () => {
        app.isQuiting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

// ─── IPC: Updater controls ───────────────────────────────────────────────────
/**
 * A real check that RETURNS its verdict (Section 90).
 *
 * Settings → About previously called `ipcRenderer.invoke('updater:install-now')`, which was wrong
 * twice: `updater:install-now` is registered with `ipcMain.on`, and `invoke` against a `send`-only
 * channel is rejected by Electron with "No handler registered" — with no `.catch` on the call, so
 * the button did nothing at all, silently. And the label said "Check Updates" while the channel it
 * targeted installs an already-downloaded update rather than checking for one.
 */
ipcMain.handle('updater:check', async () => runUpdateCheck());

ipcMain.on('updater:install-now', () => {
  if (!updater) {
    // Previously this threw a ReferenceError, which crashGuard turns into a fatal
    // dialog. There is nothing to install if the updater never loaded.
    console.warn('[Updater] install requested but the updater is not available in this run');
    notifyUpdater('Nothing to install', 'The updater is not available in this run.');
    return;
  }
  app.isQuiting = true;
  try { updater.quitAndInstall(); }
  catch (err) {
    app.isQuiting = false;
    console.error(`[Updater] install failed: ${err.message}`);
    notifyUpdater('Update could not be installed', err.message);
  }
});

// ─── IPC: Pop a panel out into its own OS window (Section 97) ────────────────
//
// Master asked for a "pop-out scenario of screens". This is a REAL second window, not a floating div:
// it can be moved to another monitor, which is the entire reason to want it — a chart on a second
// screen beside the main workspace is the ergonomic win, and an in-page overlay cannot do that.
//
// It loads the same renderer with `?panel=<id>`, so the React app renders that one panel standalone.
// A separate HTML entry point would mean a second build target and a second place for the CSP to
// drift out of step with the main one.
const popouts = new Map();   // panel id → BrowserWindow

const popoutGrant = require('./lib/popoutGrant.cjs');

// Which main-window webContents asked for a pop-out, so docking back can reach it.
let popoutOpener = null;

/**
 * Redeem a pop-out ticket for the opener's session (Section 109). Single use; the ticket is burned
 * whatever the outcome, and capabilities are still re-checked per call by each gated channel.
 */
ipcMain.handle('popout:redeem', async (e, { grant } = {}) => {
  const res = popoutGrant.redeem(grant, e.sender?.id);
  if (!res.ok) return { ok: false, error: res.reason };
  // The new window inherits the OPENER'S binding and nothing else. It is a different webContents, so it
  // has no binding of its own until this line gives it one; the ticket is burned either way.
  if (res.binding) principalBinding.bind(e.sender, res.binding.token, res.binding.fp);
  // The user handed back is rebuilt from the account NOW, not the snapshot taken when the ticket was
  // minted, so a tier change or a suspension in between is honoured.
  const user = principalBinding.getPrincipal(e);
  return user
    ? { ok: true, user, panel: res.panel }
    : { ok: false, error: 'the session behind this pop-out is no longer valid' };
});

/** Send a panel back to the workspace board and close its window. */
ipcMain.handle('popout:dock', async (e, { panel } = {}) => {
  const id = String(panel || '').trim();
  if (!id) return { ok: false, error: 'no panel' };
  popoutGrant.revokeForPanel(id);
  if (popoutOpener && !popoutOpener.isDestroyed()) popoutOpener.send('popout:docked', { panel: id });
  const win = popouts.get(id);
  if (win && !win.isDestroyed()) win.destroy();
  popouts.delete(id);
  return { ok: true };
});

ipcMain.handle('window:popout', async (_e, { panel, title, params = {} } = {}) => {
  const id = String(panel || '').trim();
  // An allowlist shape rather than free text: this value is concatenated into a URL, and a panel id
  // arriving from the renderer must not be able to steer where the window navigates.
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) {
    return { ok: false, error: 'invalid panel id' };
  }

  // A popped-out window is a SEPARATE renderer with its own React state, so it cannot read the main
  // window's loaded bars — it must fetch its own. These few values tell it what to load.
  //
  // Allowlisted by key AND by shape, because every one is interpolated into a URL. Passing the whole
  // object through would let a renderer bug put arbitrary text into the address the window opens.
  // A timeframe is the pair (interval, window), so `range` travels with the interval.
  const ALLOWED = {
    symbol: /^[A-Z0-9._-]{1,24}$/i, exchange: /^[A-Z]{2,8}$/i,
    interval: /^[0-9a-z]{1,6}$/i, range: /^[0-9A-Z]{1,4}$/i,
  };
  const query = { panel: id };
  for (const [k, re] of Object.entries(ALLOWED)) {
    const v = params[k];
    if (typeof v === 'string' && re.test(v)) query[k] = v;
  }

  // A single-use ticket so the new window can adopt this one's session (Section 109). The user it
  // carries is the OPENER'S principal as main validated it (Section 150.1), never `params.user`, which is
  // whatever the renderer said. An opener with no session gets no pop-out: a window with no session
  // would LOOK like a signed-in one and be nobody.
  const openerPrincipal = principalBinding.getPrincipal(_e);
  const openerBinding = principalBinding.bindingFor(_e?.sender?.id);
  if (!openerPrincipal || !openerBinding) {
    return { ok: false, error: 'Sign in before popping a panel out' };
  }
  const grant = popoutGrant.mint({ user: openerPrincipal, panel: id, binding: openerBinding });
  if (grant) query.grant = grant;
  popoutOpener = _e?.sender || popoutOpener;

  // Re-focus rather than opening a second copy of the same panel.
  const existing = popouts.get(id);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return { ok: true, reused: true };
  }

  const win = new BrowserWindow({
    width: 900,
    height: 620,
    minWidth: 420,
    minHeight: 260,
    frame: false,
    backgroundColor: '#020408',
    show: false,
    // Same parent-less lifetime as the main window: a popped-out chart should survive the main window
    // being minimised, but it must not outlive the app.
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setMenuBarVisibility(false);
  popouts.set(id, win);
  win.on('closed', () => {
    popouts.delete(id);
    // An unredeemed ticket must not outlive the window it was minted for.
    popoutGrant.revokeForPanel(id);
  });

  try {
    if (isDev) {
      await win.loadURL(`${VITE_URL}/?${new URLSearchParams(query).toString()}`);
    } else {
      // `loadFile` with a query, so the production `file://` origin and its CSP are unchanged.
      await win.loadFile(BUILD_INDEX, { query });
    }
    win.setTitle(`Rāma — ${title || id}`);
    win.show();
    return { ok: true, id };
  } catch (err) {
    // A pop-out that fails must not leave an invisible window holding a preload bridge.
    if (!win.isDestroyed()) win.destroy();
    popouts.delete(id);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('window:popouts', async () => ({
  ok: true,
  open: [...popouts.keys()].filter(k => !popouts.get(k)?.isDestroyed()),
}));

// ─── IPC: Open external links safely ─────────────────────────────────────────
ipcMain.handle('shell:open-external', async (_e, url) => {
  // THE JUDGEMENT IS IN `lib/externalUrl.cjs`, not here (Section 196.3). It used to be three lines
  // of prefix matching inline, which a suite could only check by looking for the right words — and
  // mutation testing showed that a prefix test passed every one of those checks. Moving the decision
  // somewhere callable is what makes it testable with hostile input; this is the act, and the act
  // should be too short to hide anything.
  const verdict = externalUrl.judge(url);
  if (!verdict.ok) return verdict;
  await shell.openExternal(verdict.url);
  return { ok: true };
});

// ─── IPC: Auto-start on login ─────────────────────────────────────────────────
ipcMain.handle('app:set-login-item', (_e, enabled) => {
  // `openAsHidden` IS REMOVED IN ELECTRON 44 and was macOS-12-and-below only, so on Windows it has
  // always been a no-op (Section 147). Dropping it loses nothing here: `args: ['--hidden']` is what
  // actually carries the intent on this platform, and the app's own argv handling reads it.
  app.setLoginItemSettings({
    openAtLogin: enabled,
    name: 'Rama AGI',
    args: ['--hidden'],
  });
  return { ok: true, enabled };
});

ipcMain.handle('app:get-login-item', () => {
  const settings = app.getLoginItemSettings();
  return { ok: true, openAtLogin: settings.openAtLogin };
});

ipcMain.handle('app:get-version', () => app.getVersion());

// ─── IPC: Native notification ─────────────────────────────────────────────────
ipcMain.handle('notify', async (_e, { title, body }) => {
  new Notification({ title, body }).show();
  return { ok: true };
});

// ─── App lifecycle ────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  // ── Self-diagnosis, in the app, before anything depends on it ──────────────
  // The packaged equivalent of start.cjs's diagnose stage, which does not ship.
  // Runs first so the findings are available to everything after it, and so a
  // fatally incomplete installation is reported by Rāma rather than discovered by
  // master when a feature silently does nothing. See spec Section 49.
  const doctor = require('./lib/startupDoctor.cjs');
  /*
   * WHAT RĀMA KNOWS ABOUT ITS OWN BACKUPS, gathered before the diagnosis so it can be reported in it
   * (Section 204). Total by construction — `gather` degrades every failure to "cannot tell" — so a
   * backup check can never be the reason the health report fails to appear.
   */
  let backupState = null;
  try {
    const matsyaState = require('./lib/matsyaState.cjs');
    const matsyaReadiness = require('./lib/matsyaReadiness.cjs');
    const facts = matsyaState.gather({
      dataDir:          path.join(app.getPath('userData')),
      phraseRecordPath: path.join(app.getPath('userData'), 'system', 'matsya-phrase.json'),
      // Section 215.1, defect 2: without this, readiness said "nothing to do" while every scheduled
      // run skipped for want of the operating key.
      storedKeyPath:    path.join(app.getPath('userData'), 'system', 'matsya-key.json'),
      exists:   (p) => fs.existsSync(p),
      statfs:   (p) => fs.statfsSync(p),
      readDir:  (p) => fs.readdirSync(p),
      readText: (p) => fs.readFileSync(p, 'utf8'),
    });
    backupState = matsyaReadiness.assess(facts);
    console.warn(`[matsya] ${matsyaReadiness.summary(backupState, facts.destination)}`);
  } catch (err) {
    console.warn(`[matsya] backup state could not be read: ${err.message}`);
  }

  startupHealth = doctor.diagnose({
    safeRequireFailures: loadFailures(),
    crashReports:        crashGuard.recentReports(3),
    appRoot:             path.join(__dirname, '..'),
    backup:              backupState,
  });

  console.warn(`[doctor] startup ${doctor.summarise(startupHealth)}`);
  for (const f of startupHealth.fatal)    console.error(`[doctor] FATAL: ${f.detail}`);
  for (const d of startupHealth.degraded) console.warn(`[doctor] degraded: ${d.detail}`);

  if (startupHealth.previousCrash) {
    console.warn(`[doctor] the previous run ended in a crash: ${startupHealth.previousCrash.message}`);
  }

  // ── Self-repair, deferred until after the window exists ────────────────────
  // Scheduled rather than awaited: fetching a package is network-bound, and an
  // app that shows nothing until the network answers looks broken in exactly the
  // way this is supposed to prevent. Master gets a usable window immediately and
  // the repair lands underneath it, then `health:startup` reports what changed.
  // See spec Section 53.
  if (!startupHealth.ok || startupHealth.degraded.some(d => !d.expected)) {
    setTimeout(() => {
      // Make anything repaired in a previous session resolvable. Done HERE, after
      // every engine has loaded — never during the require chain, which is what
      // cost a packaged build all of its engines (Section 62).
      ensureRepairPath();
      doctor.repair(startupHealth, {
        safeRequireFailures: loadFailures(),
        crashReports:        crashGuard.recentReports(3),
        appRoot:             path.join(__dirname, '..'),
        retryFailures,
      }).then((outcome) => {
        startupRepair = outcome;
        if (outcome.repaired.length > 0) {
          console.warn(`[repair] obtained ${outcome.repaired.join(', ')}`);
        }
        if (outcome.recoveredSubsystems.length > 0) {
          console.warn(`[repair] back online: ${outcome.recoveredSubsystems.join(', ')}`);
        }
        for (const n of outcome.notes) console.warn(`[repair] ${n}`);
        if (outcome.stillMissing.length > 0) {
          console.error(`[repair] beyond reach: ${outcome.stillMissing.join(', ')}`);
        }

        // The re-diagnosis is the current truth; keep it so the UI stops showing
        // faults that have since been fixed.
        if (outcome.rediagnosed) {
          startupHealth = outcome.rediagnosed;
          console.warn(`[doctor] after repair: ${doctor.summarise(startupHealth)}`);
        }

        // Tell the window, if it is listening, so master sees recovery happen
        // rather than having to reopen a panel to find out.
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('health:repaired', {
              repaired:  outcome.repaired,
              recovered: outcome.recoveredSubsystems,
              remaining: outcome.stillMissing,
            });
          }
        } catch { /* the window may not be ready; the IPC handler still has it */ }
      }).catch((e) => {
        console.error(`[repair] repair pass failed: ${e.message}`);
      });
    }, 2_000);
  }

  // Initialize session manager (check first-run, etc.)
  const dataDir = dataStore.getDataDir();
  await sessionMgr.init(dataDir);

  // ── Register all IPC handlers, each one independently ──────────────────────
  // WHY A LOOP AND NOT 40 BARE CALLS: these were 40 unguarded statements, so the
  // first one to throw abandoned every later `register()` — and `whenReady` has no
  // `.catch()`, so the window still opened with a silently incomplete IPC surface.
  // The symptom is "No handler registered for 'x'" on whichever channel master
  // happens to touch first, with nothing anywhere saying why. That is the same
  // failure shape `safeRequire` was built for at the *loading* boundary (Section
  // 49), left wide open at the *registration* boundary. `sessionMgr` is third from
  // last here, so a throw almost anywhere took the sign-in screen down with it.
  //
  // Every module receives this instead of `ipcMain`, so channel creation is
  // observable. It forwards to the real ipcMain and only records names — it is not
  // a policy layer and must not become one.
  // A SECOND HANDLER FOR THE SAME CHANNEL IS A THROW, and the throw is the expensive part.
  // Measured (Section 182.0): `deps:review` was registered in two subsystems, the later one threw,
  // and the catch below cost `registerRefresh` the `sched.start()` that followed it — every daily
  // background task, silently, for the price of one duplicated line. So a collision is recorded and
  // NAMED here, the first registration keeps the channel, and the subsystem keeps its remaining
  // ones. Same rule as `safeRequire` and as this loop itself: degraded and visible, never
  // unregistered and quiet (I11).
  const channelCollisions = [];
  const recordChannel = (ch, register) => {
    if (registeredChannels.has(ch)) {
      channelCollisions.push(ch);
      console.error(`[main] IPC channel "${ch}" is already registered — the second registration was `
        + 'IGNORED. Two subsystems claim this channel; the first one wins. Remove the duplicate.');
      return undefined;
    }
    registeredChannels.add(ch);
    return register();
  };
  const ipcRec = {
    handle: (ch, fn) => recordChannel(ch, () => ipcMain.handle(ch, fn)),
    handleOnce: (ch, fn) => recordChannel(ch, () => ipcMain.handleOnce(ch, fn)),
    removeHandler: (ch) => { registeredChannels.delete(ch); return ipcMain.removeHandler(ch); },
    on: (...a) => ipcMain.on(...a),
    once: (...a) => ipcMain.once(...a),
    off: (...a) => ipcMain.off(...a),
    removeListener: (...a) => ipcMain.removeListener(...a),
    removeAllListeners: (...a) => ipcMain.removeAllListeners(...a),
    emit: (...a) => ipcMain.emit(...a),
    listenerCount: (...a) => ipcMain.listenerCount(...a),
  };

  // Order is preserved exactly — several entries depend on it, noted inline.
  const REGISTRATIONS = [
    ['System sensing',        () => systemIPC.register(ipcRec)],
    ['Filesystem',            () => fsIPC.register(ipcRec)],
    ['Version control',       () => gitIPC.register(ipcRec)],
    ['Terminal',              () => terminalIPC.register(ipcRec, mainWindow)],
    ['App assimilation',      () => appsIPC.register(ipcRec)],
    ['AI backend process',    () => aiIPC.register(ipcRec)],
    ['Market intelligence',   () => marketIPC.register(ipcRec)],
    ['Browser engine',        () => browserIPC.register(ipcRec)],
    ['Credential vault',      () => vaultIPC.register(ipcRec)],
    // AFTER the vault, because the broker channels gate on `vault.read` and read the connector
    // declarations — registering them earlier would work, but the order says what depends on what.
    ['Broker connectors',     () => brokersIPC.register(ipcRec)],
  ['Broker accounts',       () => brokerAccountsIPC.register(ipcRec)],
  ['Engine setup',          () => engineSetupIPC.register(ipcRec)],
  ['Kite data session',     () => kiteSessionIPC.register(ipcRec)],
  ['Matsya backup',         () => matsyaIPC.register(ipcRec)],
  ['Restore (Varaha)',      () => varahaIPC.register(ipcRec)],
  ['Git credential',        () => gitAuthIPC.register(ipcRec)],
    ['Model router',          () => modelIPC.register(ipcRec)],
    ['Agent orchestrator',    () => agentIPC.register(ipcRec)],
    ['Intelligence engine',   () => intelligenceIPC.register(ipcRec)],
    ['Evolution engine',      () => evolutionIPC.register(ipcRec)],
    ['Resource research',     () => resourceResearchIPC.register(ipcRec)],
    ['Resource orchestrator', () => resourceOrchestrator.register(ipcRec)],
    // Function tracking's READ side (Section 138). Registered like every other subsystem so that a
    // throw here costs only this channel — the comment above records that one unguarded `register()`
    // once abandoned every later one.
    ['Function tracking',     () => trackingIPC.register(ipcRec)],
    // Upgrade layer
    ['Vector memory',         () => vectorMemoryIPC.register(ipcRec)],
    ['Execution sandbox',     () => sandboxIPC.register(ipcRec)],
    ['Graph planner',         () => graphIPC.register(ipcRec)],
    ['Self-care monitor',     () => selfCareIPC.register(ipcRec)],
    // The stop's command surface (Section 150.2). Registered early and on its own so a throw elsewhere
    // never costs master the one control he reaches for in an incident.
    ['Autonomy control',      () => autonomyControlIPC.register(ipcRec)],
    ['Event bus',             () => eventBus.register(ipcRec)],
    ['Code comprehension',    () => astIPC.register(ipcRec)],
    ['Self-modification',     () => codeRegenIPC.register(ipcRec)],
    ['Nucleus (identity)',    () => nucleusSealer.register(ipcRec)],
    ['IPC encryption',        () => ipcEncryption.register(ipcRec)],
    // The ledger's own `proposals:create` handler consults neither the autonomy policy nor the stop,
    // and `proposals.cjs` is protected. So the recorder it is given is wrapped: the create channel is
    // validated before it is reached, every other channel is forwarded verbatim. If the gate failed to
    // load, the ledger registers exactly as it did before — degraded, never unregistered (I11).
    ['Approval ledger',       () => proposalLedger.register(
      isStub(autonomyGate) ? ipcRec : autonomyGate.guardLedgerIpc(ipcRec))],
    // Entry validation for the one kind that writes Rāma's own source under this design. Registered
    // after the ledger so `registerApplier` exists, and it adds a kind rather than replacing one.
    ['Upgrade applier',       () => { if (!isStub(upgradeApplier)) upgradeApplier.register(proposalLedger); }],
    // Closes the gap where GENOME proposals could not be applied
    ['Genome applier',        () => genomeApplier.register()],
    // Dormant until master declares baseline and cuts a release — Sections 39, 60
    ['Release channel',       () => releaseChannel.register(ipcRec)],
    // local pull → install → build → apply — Section 40
    ['Local self-update',     () => registerLocalUpdate(ipcRec)],
    // shared workspace context + project scaffolding — Section 86
    ['Workspace registry',    () => registerWorkspace(ipcRec)],
    // the subject all those capabilities belong to — Section 88
    ['Self-model',            () => registerSelfModel(ipcRec)],
    // one background schedule for every module, and the daily upgrade review — Section 96
    ['Refresh schedule',      () => registerRefresh(ipcRec)],
    // applied self-modify proposals → a new branch, never dev/source directly
    ['Proposal publishing',   () => publishProposal.register(ipcRec)],
    ['Appearance',            () => registerAppearance(ipcRec)],
    // The loops from Sections 68 and 70 exist but nothing called them — resolution never
    // ran and the news series never gained a second day. Armed here; it declines to start
    // the Python backend itself, so it is silent until master has used StockMind at least
    // once. `RAMA_DISABLE_MARKET_SCHEDULER=1` turns it off.
    ['Market scheduler',      () => marketIPC.startScheduler?.()],
    // startup diagnosis + past crashes, readable from the UI
    ['Startup health',        () => registerHealthIpc(ipcRec)],
    // Genome layer — after the engines it describes, so verify() is honest
    ['Genome',                () => genomeIPC.register(ipcRec)],
    ['Instance lifecycle',    () => instanceIPC.register(ipcRec)],
    ['Meta-cognition',        () => metaCognitionIPC.register(ipcRec)],
    ['Timeline',              () => timelineIPC.register(ipcRec)],
    ['Voice',                 () => voiceIPC.register(ipcRec)],
    ['Session manager',       () => sessionMgr.register(ipcRec)],
    ['Encrypted store',       () => dataStore.register(ipcRec)],
    // Auth is registered after the store so its adapter can attach on unlock
    ['Authentication',        () => authIPC.register(ipcRec)],
  ];

  for (const [label, run] of REGISTRATIONS) {
    try {
      run();
    } catch (err) {
      registrationFailures.push({ label, error: err.message });
      // console.error, not a throw: one broken engine must not cost every later
      // engine its channels. Named explicitly so the cause is in the log rather
      // than inferred from a missing channel.
      console.error(`[main] IPC registration failed for ${label}: ${err.message}`);
    }
  }

  if (registrationFailures.length > 0) {
    console.error(`[main] ${registrationFailures.length} subsystem(s) did not register their IPC channels — features depending on them will report "No handler registered"`);
  }

  // Said once, plainly, after the loop: a collision means master is reaching a DIFFERENT handler
  // than whichever one he last read, which is worse to debug than an absent channel.
  if (channelCollisions.length > 0) {
    console.error(`[main] ${channelCollisions.length} IPC channel(s) were claimed twice and the `
      + `later registration ignored: ${channelCollisions.join(', ')}`);
  }

  // ── Did the channels the first screen needs actually appear? ────────────────
  // A subsystem that failed to *load* is replaced by an inert stub whose
  // `register()` is a silent no-op (safeRequire, Section 49). Nothing throws, so
  // the loop above reports nothing, and the only symptom is "No handler registered
  // for 'session:unlock'" on the passcode screen — with Rāma's own diagnostics
  // sitting behind the very gate that will not open. That is the same trap as
  // `bootFailurePage` being unreachable because every call site was downstream of
  // the failure (Section 49). So the boot path is checked here, and reported with a
  // native dialog, because at this point the renderer cannot be relied on.
  const missingBootChannels = BOOT_CRITICAL_CHANNELS.filter(c => !registeredChannels.has(c));
  const stubbedCritical = [
    ['Session manager',  sessionMgr],
    ['Encrypted store',  dataStore],
    ['Authentication',   authIPC],
  ].filter(([, mod]) => isStub(mod)).map(([name]) => name);

  if (missingBootChannels.length > 0 || stubbedCritical.length > 0) {
    const detail = [
      stubbedCritical.length ? `Did not load: ${stubbedCritical.join(', ')}` : null,
      missingBootChannels.length ? `Missing channels: ${missingBootChannels.join(', ')}` : null,
      registrationFailures.length ? `Registration errors: ${registrationFailures.map(f => `${f.label} (${f.error})`).join('; ')}` : null,
      ...loadFailures().map(f => `Load failure: ${f.name} — ${f.reason}`),
    ].filter(Boolean).join('\n');

    console.error(`[main] boot path incomplete\n${detail}`);
    try {
      crashGuard.record(
        new Error(`Boot path incomplete: ${missingBootChannels.join(', ') || stubbedCritical.join(', ')}`),
        {
          origin: 'boot-check',
          fatalKind: 'boot-incomplete',
          // The reasons travel with the report, so `ship-log` carries the actual
          // cause instead of only the symptom.
          details: {
            stubbed: stubbedCritical,
            missingChannels: missingBootChannels,
            registrationFailures,
            loadFailures: loadFailures().map(f => ({
              name: f.name, reason: f.reason, missing: f.missing,
              code: f.code, requireStack: f.requireStack,
            })),
            channelsRegistered: registeredChannels.size,
          },
        },
      );
    } catch { /* best effort */ }

    // A packaged app has no console, and a dialog cannot be copied out of. Write
    // the full untruncated reasons to a file and name it — see lib/bootReport.cjs.
    let reportPaths = [];
    try {
      reportPaths = require('./lib/bootReport.cjs').write({
        phase: 'boot-check',
        loadFailures: loadFailures(),
        registrationFailures,
        missingChannels: missingBootChannels,
        stubbed: stubbedCritical,
        registeredChannels,
      }).written;
    } catch (e) { console.error(`[main] could not write the boot report: ${e.message}`); }

    try {
      dialog.showMessageBox({
        type:    'error',
        title:   'Rāma cannot reach its own sign-in',
        message: 'Part of Rāma did not start, so the passcode screen has nothing to talk to.',
        detail:  `${detail}\n\nFull report written to:\n${reportPaths.join('\n') || '(could not write a report file)'}\n\nSend that file — it names every missing module and contains no secrets.`,
        buttons: ['Continue anyway', 'Open report', 'Quit'],
        defaultId: 1,
      }).then((res) => {
        if (res.response === 1 && reportPaths[0]) shell.openPath(reportPaths[0]).catch(() => {});
        if (res.response === 2) { app.isQuiting = true; app.quit(); }
      }).catch(() => { /* dialog unavailable */ });
    } catch { /* dialog unavailable */ }
  } else {
    console.warn(`[main] boot path ready — ${registeredChannels.size} IPC channels registered`);
  }

  /*
   * WHAT THE POLICY GATE SAW, reported where the channel count already is.
   *
   * A channel with no row in `lib/ipcPolicy.cjs` runs — the gate reports rather than blocks, because
   * a control that kills the app on an unclassified channel gets reverted (196.4). The consequence
   * is that the only way anyone learns a row is missing is if it is SAID, so it is said here, beside
   * the number it belongs next to, rather than left in a counter nobody reads.
   */
  if (ipcGate) {
    const missing = ipcGate.unclassified();
    console.warn(`[main] IPC policy gate active — ${Object.keys(ipcPolicyTable.POLICY).length} channels `
      + `classified${missing.length ? `, ${missing.length} with NO policy row: ${missing.join(', ')}` : ''}`);
  }

  // CSP and permission policy must be installed before the window makes requests
  applyCsp();
  applyPermissions();

  createMainWindow();

  // Tray is skippable — master can voice-disable it while keeping the app
  // running in the background; "come back" (bringToFront) restores it.
  if (!badgeState.load().hideTray) createTray();

  // The badge is the "always present from boot till close" piece — created
  // once here, independent of the main window's own show/hide lifecycle.
  badgeWindow.create({ onClick: bringToFront });
  registerBadgeIpc(ipcMain);
}).catch((err) => {
  // WHY THIS EXISTS: `whenReady` had no rejection handler at all, so anything
  // throwing in the ~150 lines above abandoned the rest of startup silently. The
  // window could still be open from an earlier line while every IPC channel after
  // the throw was missing, and the only visible symptom was "No handler registered
  // for 'session:unlock'" — a message that names the victim, never the cause.
  //
  // crashGuard is deliberately not asked to kill the app: a partly-started Rāma
  // that can still show master what went wrong is more useful than one that exits.
  // But it must never be silent, which is what it was.
  console.error(`[main] startup did not complete: ${err.message}`);
  console.error(err.stack);

  try { crashGuard.record(err, { origin: 'whenReady', fatalKind: 'startup-incomplete' }); }
  catch { /* recording is best-effort; the console lines above still stand */ }

  let paths = [];
  try {
    paths = require('./lib/bootReport.cjs').write({
      phase: 'whenReady',
      error: err,
      loadFailures: loadFailures(),
      registrationFailures,
      registeredChannels,
    }).written;
  } catch { /* best effort */ }

  try {
    const { dialog: d } = require('electron');
    d.showMessageBox({
      type:    'error',
      title:   'Rāma did not finish starting',
      message: 'Some of Rāma failed to start, so parts of the app will not respond.',
      detail:  `${err.message}\n\nWhat did not start: ${registrationFailures.map(f => f.label).join(', ') || 'startup stopped before IPC registration'}\n\nFull report written to:\n${paths.join('\n') || '(could not write a report file)'}`,
      buttons: ['Continue anyway', 'Open report', 'Quit'],
      defaultId: 1,
    }).then((res) => {
      if (res.response === 1 && paths[0]) shell.openPath(paths[0]).catch(() => {});
      if (res.response === 2) { app.isQuiting = true; app.quit(); }
    }).catch(() => { /* no dialog available */ });
  } catch { /* electron dialog unavailable */ }
});

app.on('window-all-closed', () => {
  // Keep alive in tray — only quit via tray menu
  if (process.platform !== 'darwin') {
    // intentionally do NOT call app.quit() here
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  } else {
    mainWindow?.show();
  }
});

app.on('before-quit', () => {
  app.isQuiting = true;
  sessionMgr.lockSession();   // zero all key material
  nucleusSealer.lock();        // zero nucleus key
  ipcEncryption.clearSession(); // zero IPC session key
  require('./lib/sysinfo.cjs').shutdown();   // release the persistent PowerShell session (Windows)
  aiIPC.stopAll();
  terminalIPC.destroyAll();
  browserIPC.closeBrowser();
  badgeWindow.destroy();       // the one case the badge actually goes away — real app exit
});
