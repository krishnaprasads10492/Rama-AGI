'use strict';
/**
 * engineFeed.cjs - the installed app verifies its own engine and sends the result home (spec Section 236)
 *
 * Master: "the current machine is office machine which cannot be utilised to install without triggering
 * policy issues. so create a process to track the actual installed app sending feed so that you can
 * analyze from the repo". The engine's numpy/pandas suites can only run where the engine is set up:
 * master's own machine. This runs them THERE, with the engine's own interpreter, and ships one shape-only
 * report to the `build-logs` branch, where a development session reads it (`scripts/readFieldFeed.cjs`,
 * wired as a SessionStart hook).
 *
 * RĀMA BEHAVIOUR, NOT A COMMAND (memory: deliver capabilities as behaviour). `start.cjs` starts this in the
 * background on every normal launch; `--auto` runs at most once a day and waits two minutes so the app
 * starts first. Nothing for master to remember.
 *
 * IT NEVER INSTALLS ANYTHING (I18). It looks for an engine interpreter that already exists - RAMA_PYTHON,
 * then `<userData>/python-env` - and if there is none it reports "not set up" and stops.
 *
 * WHAT TRAVELS. Suite names, statuses, counts, failing-row labels, the interpreter and package versions,
 * the app version and commit. No trading data, no personal data, no paths: everything passes `redact`
 * from shipLog first, because the branch is public. Shipping is on by master's directive above;
 * RAMA_ENGINE_FEED=local keeps the report on disk only, =off stops the feed, and anything unrecognised
 * fails closed to `local`.
 *
 * Usage:  node scripts/engineFeed.cjs [--auto] [--now] [--no-ship] [--dry-run] [--python <exe>]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const FIELD_DIR = path.join(ROOT, 'data', 'logs', 'field');
const DEST_DIR = 'field-reports';
const RUN_TIMEOUT_MS = 60 * 60 * 1000;
const AUTO_DELAY_MS = 2 * 60 * 1000;
const MODES = Object.freeze(['ship', 'local', 'off']);

/** ship (default, master's directive), local, off. Unrecognised fails closed to local: nothing travels. */
function feedMode(env = process.env) {
  const raw = env && typeof env.RAMA_ENGINE_FEED === 'string' ? env.RAMA_ENGINE_FEED.trim().toLowerCase() : '';
  if (!raw) return 'ship';
  return MODES.includes(raw) ? raw : 'local';
}

/** Where an engine interpreter may already be. RAMA_PYTHON first (aiProcess's escape hatch). Never a system install. */
function pythonCandidates({ env = process.env, platform = process.platform } = {}) {
  const out = [];
  if (env.RAMA_PYTHON) out.push(env.RAMA_PYTHON);
  const roots = [];
  if (env.APPDATA) roots.push(path.join(env.APPDATA, 'rama-agi'), path.join(env.APPDATA, 'Rama AGI'));
  const home = env.USERPROFILE || env.HOME;
  if (home) roots.push(path.join(home, 'AppData', 'Roaming', 'rama-agi'), path.join(home, '.rama-agi'));
  for (const r of roots) {
    out.push(platform === 'win32' ? path.join(r, 'python-env', 'Scripts', 'python.exe') : path.join(r, 'python-env', 'bin', 'python'));
  }
  return [...new Set(out)];
}

function stamp(now = new Date()) {
  return now.toISOString().replace(/[:.]/g, '-');
}

/** Has a report already been written today (UTC)? `--auto` runs at most once a day. */
function ranToday(files, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  return (files || []).some((f) => typeof f === 'string' && f.startsWith(`engine-${day}`));
}

/** The one report object. `run` is run_all.py's JSON, or null with `engine.state` saying why. */
function buildReport({ run, engine, facts, now = new Date() }) {
  return {
    schema: 1, kind: 'engine-feed', at: now.toISOString(),
    app: facts || {}, engine: engine || { state: run ? 'ran' : 'not-set-up' },
    suites: run ? run.suites : [], totals: run ? run.totals : {}, rows: run ? run.rows : null,
    python: run ? run.python : null, packages: run ? run.packages : null,
  };
}

function appFacts() {
  let version = null;
  try { version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || null; } catch { /* unknown */ }
  let commit = null;
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* not a checkout */ }
  return { version, commit, node: process.version, platform: process.platform, checkout: fs.existsSync(path.join(ROOT, '.git')) };
}

function main(argv = process.argv.slice(2)) {
  const has = (f) => argv.includes(f);
  const valueOf = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const mode = feedMode();
  if (mode === 'off') { console.warn('engine feed: off (RAMA_ENGINE_FEED=off)'); return 0; }
  fs.mkdirSync(FIELD_DIR, { recursive: true });
  const now = new Date();
  if (has('--auto') && !has('--now') && ranToday(fs.readdirSync(FIELD_DIR), now)) return 0;

  const python = valueOf('--python') || pythonCandidates().find((p) => fs.existsSync(p));
  let run = null;
  let engine = null;
  if (!python) {
    engine = { state: 'not-set-up', reason: 'no engine interpreter exists yet (RAMA_PYTHON or <userData>/python-env); nothing was installed' };
  } else {
    const tmp = path.join(os.tmpdir(), `rama-engine-${process.pid}.json`);
    try {
      execFileSync(python, ['-B', path.join(ROOT, 'ai_backend', 'tests', 'run_all.py'), '--json', tmp], {
        cwd: ROOT, stdio: 'ignore', timeout: RUN_TIMEOUT_MS, windowsHide: true,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      });
      run = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      engine = { state: 'ran' };
    } catch (e) {
      engine = { state: 'run-failed', reason: String(e && e.message ? e.message : e).split('\n')[0].slice(0, 200) };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* never written */ }
    }
  }
  const { redact, commitViaPlumbing, writeOutbox, BRANCH } = require(path.join(ROOT, 'scripts', 'shipLog.cjs'));
  const name = `engine-${stamp(now)}.json`;
  const { text } = redact(JSON.stringify(buildReport({ run, engine, facts: appFacts(), now }), null, 2));
  if (has('--dry-run')) { process.stdout.write(`${text}\n`); return 0; }
  fs.writeFileSync(path.join(FIELD_DIR, name), text, 'utf8');
  if (mode !== 'ship' || has('--no-ship')) return 0;
  const entries = [{ destPath: `${DEST_DIR}/${name}`, content: text }];
  const committed = commitViaPlumbing(entries, 'chore(field): engine verification from an installed build');
  if (!committed.ok) { writeOutbox(entries); return 0; }
  try {
    execFileSync('git', ['push', 'origin', `refs/heads/${BRANCH}:refs/heads/${BRANCH}`], { cwd: ROOT, stdio: 'ignore', timeout: 120000, windowsHide: true });
  } catch {
    writeOutbox(entries);                 // committed locally; the next push carries it
  }
  return 0;
}

if (require.main === module) {
  const go = () => { try { process.exitCode = main(); } catch (e) { console.error(`engine feed: ${e.message}`); process.exitCode = 0; } };
  if (process.argv.includes('--auto') && !process.argv.includes('--now')) setTimeout(go, AUTO_DELAY_MS);
  else go();
}

module.exports = { feedMode, pythonCandidates, ranToday, buildReport, stamp, DEST_DIR, MODES };
