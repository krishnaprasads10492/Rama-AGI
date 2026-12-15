'use strict';
/**
 * readFieldFeed.cjs - read what the installed app sent home (spec Section 236)
 *
 * The other half of `scripts/engineFeed.cjs`. It fetches the `build-logs` branch (public; no credential
 * is needed or used), takes the newest `field-reports/engine-*.json`, and prints what master's machine
 * found: which engine suites passed there, which failed and on which rows, which could not run and for
 * want of which module, and what changed since the report before it.
 *
 * Wired as a SessionStart hook, so every development session starts knowing what this office machine
 * cannot test. Read-only: it writes nothing but the remote-tracking ref `git fetch` updates.
 *
 * Usage:  node scripts/readFieldFeed.cjs [--json] [--no-fetch]
 */
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const REMOTE_URL = 'https://github.com/krishnaprasads10492/Rama-AGI.git';
const REF = 'refs/remotes/origin/build-logs';
const PREFIX = 'field-reports/engine-';

function git(args, timeout = 30000) {
  return execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], timeout, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }).toString('utf8');
}

/** What changed between two reports, suite by suite. */
function diff(prev, cur) {
  const before = new Map(((prev && prev.suites) || []).map((s) => [s.suite, s]));
  const out = [];
  for (const s of (cur && cur.suites) || []) {
    const b = before.get(s.suite);
    if (!b) out.push(`${s.suite}: new (${s.status})`);
    else if (b.status !== s.status) out.push(`${s.suite}: ${b.status} -> ${s.status}`);
  }
  return out;
}

/** The lines a session reads. Every status is named; nothing absent is rendered as a pass. */
function summarise(cur, prev) {
  if (!cur) return ['Engine feed: no report has arrived from the installed app yet.'];
  const lines = [`Engine feed: newest report ${cur.at || '?'} from app ${(cur.app && cur.app.version) || '?'}`
    + ` (commit ${((cur.app && cur.app.commit) || '?').slice(0, 8)}), engine ${(cur.engine && cur.engine.state) || '?'}.`];
  if (!cur.suites || cur.suites.length === 0) {
    lines.push(`  No suite ran: ${(cur.engine && cur.engine.reason) || 'no reason given'}.`);
    return lines;
  }
  const pk = cur.packages || {};
  lines.push(`  Python ${cur.python || '?'}; numpy ${pk.numpy || 'absent'}, pandas ${pk.pandas || 'absent'}.`);
  const t = cur.totals || {};
  lines.push(`  Suites: ${Object.keys(t).sort().map((k) => `${t[k]} ${k}`).join(', ')}; rows ${cur.rows ? `${cur.rows.passed} passed, ${cur.rows.failed} failed` : '?'}.`);
  for (const s of cur.suites) {
    if (s.status === 'pass' && !(s.notRun || []).length) continue;
    const bits = [`${s.suite}: ${s.status}`];
    if (s.missing) bits.push(`missing ${s.missing}`);
    if (s.failingTotal) bits.push(`${s.failingTotal} failing: ${(s.failing || []).slice(0, 3).join(' | ')}`);
    if ((s.notRun || []).length) bits.push(`NOT RUN: ${s.notRun.slice(0, 2).join(' | ')}`);
    lines.push(`  ${bits.join('; ')}`);
  }
  const d = diff(prev, cur);
  lines.push(d.length ? `  Since the previous report: ${d.join('; ')}.` : '  No suite changed status since the previous report.');
  return lines;
}

function main(argv = process.argv.slice(2)) {
  if (!argv.includes('--no-fetch')) {
    try { git(['-c', 'credential.helper=', 'fetch', '--quiet', REMOTE_URL, `+refs/heads/build-logs:${REF}`]); } catch { /* read what is already here */ }
  }
  let names = [];
  try { names = git(['ls-tree', '-r', '--name-only', REF]).split(/\r?\n/).filter((n) => n.startsWith(PREFIX)).sort(); } catch { names = []; }
  const read = (n) => { try { return JSON.parse(git(['show', `${REF}:${n}`])); } catch { return null; } };
  const cur = names.length ? read(names[names.length - 1]) : null;
  const prev = names.length > 1 ? read(names[names.length - 2]) : null;
  if (argv.includes('--json')) process.stdout.write(`${JSON.stringify({ reports: names.length, current: cur, previous: prev ? prev.at : null }, null, 2)}\n`);
  else process.stdout.write(`${summarise(cur, prev).join('\n')}\n`);
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(); } catch (e) { process.stdout.write(`Engine feed: could not be read (${e.message}).\n`); process.exitCode = 0; }
}

module.exports = { summarise, diff, PREFIX, REF };
