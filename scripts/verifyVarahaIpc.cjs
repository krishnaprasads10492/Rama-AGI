/**
 * verifyVarahaIpc.cjs — the restore flow's channels (Section 221.10).
 *
 * The claims that matter: (1) both channels are registered and are BOOTSTRAP in the policy (callable
 * with nobody signed in, protected by the phrase); (2) each delegates to the service and contains an
 * error rather than throwing an unhandled rejection at a renderer; (3) a TYPED phrase drives the
 * whole chain through the handler end to end, over a fake filesystem and the real crypto; (4) the
 * handler holds nothing between calls and leaks no phrase.
 */

const crypto = require('crypto');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ipc = require(path.join(ROOT, 'electron/ipc/varaha.cjs'));
const { POLICY } = require(path.join(ROOT, 'electron/lib/ipcPolicy.cjs'));
const snapshot = require(path.join(ROOT, 'electron/lib/matsyaSnapshot.cjs'));
const core = require(path.join(ROOT, 'electron/cryptoCore.cjs'));
const mk = require(path.join(ROOT, 'electron/lib/matsyaKey.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** A fake ipcMain that captures the registered handlers. */
function fakeMain() {
  const h = {};
  return { handle: (channel, fn) => { h[channel] = fn; }, handlers: h };
}

console.warn('\n  VARAHA IPC — THE RESTORE CHANNELS (Section 221.10)\n');

// ─── 1. Registration and policy ─────────────────────────────────────────────────────────────────
section('the two channels, and their bootstrap verdict');
{
  const m = fakeMain();
  ipc.register(m, { service: { inspect: () => ({ ok: true }), restore: () => ({ ok: true }) } });
  check('varaha:inspect is registered', typeof m.handlers['varaha:inspect'] === 'function');
  check('varaha:restore is registered', typeof m.handlers['varaha:restore'] === 'function');
  check('exactly these two channels are registered', Object.keys(m.handlers).length === 2);
  check('varaha:inspect is classified bootstrap (callable with nobody signed in)', POLICY['varaha:inspect'] === 'bootstrap');
  check('varaha:restore is classified bootstrap', POLICY['varaha:restore'] === 'bootstrap');
}

// ─── 2. Delegation and error containment ────────────────────────────────────────────────────────
section('delegation to the service, and contained errors');
{
  const calls = [];
  const stub = {
    inspect: (body) => { calls.push(['inspect', body]); return { ok: true, plan: { create: [] } }; },
    restore: (body) => { calls.push(['restore', body]); return { ok: true, restored: 1 }; },
  };
  const m = fakeMain();
  ipc.register(m, { service: stub, installRoot: () => '/install' });

  return (async () => {
    const r1 = await m.handlers['varaha:inspect']({}, { phrase: 'P', from: 'snap' });
    check('inspect delegates to the service and returns its result', r1.ok === true && calls[0][0] === 'inspect' && calls[0][1].from === 'snap');
    const r2 = await m.handlers['varaha:restore']({}, { phrase: 'P', from: 'snap', into: 'x', confirm: true });
    check('restore delegates to the service and returns its result', r2.ok === true && r2.restored === 1 && calls[1][0] === 'restore');

    // A throwing service must be contained into a refusal, never an unhandled rejection.
    const throwing = { inspect: () => { throw new Error('boom'); }, restore: () => { throw new Error('bang'); } };
    const m2 = fakeMain();
    ipc.register(m2, { service: throwing, installRoot: () => '/install' });
    const e1 = await m2.handlers['varaha:inspect']({}, {});
    check('a throwing inspect is contained as ok:false with a reason', e1.ok === false && /inspect/i.test(e1.error));
    const e2 = await m2.handlers['varaha:restore']({}, {});
    check('a throwing restore is contained as ok:false with a reason', e2.ok === false && typeof e2.error === 'string');

    // ─── 3. End to end through the handler, from a typed phrase ─────────────────────────────────
    section('end to end — a typed phrase restores through the channel');
    const gen = mk.generatePhrase();
    const salt = crypto.randomBytes(32);
    const keys = { ...mk.deriveKeys(gen.secret, salt), salt };
    const src = {
      'data/knowledge/note.md': Buffer.from('material to move'),
      'data/users.enc': Buffer.from('vault-ciphertext-as-is'),
    };
    const store = {};
    snapshot.snapshot({
      files: Object.keys(src), read: (rel) => src[rel], write: (p, b) => { store[p] = b; },
      encrypt: (buf) => core.encryptBuffer(buf, '', keys), digest: sha, out: 'snap', blobsOut: 'snap',
    });
    const target = {};
    const io = {
      read: (p) => { if (p in store) return store[p]; if (p in target) return target[p]; throw new Error(`no ${p}`); },
      write: (p, b) => { target[p] = b; },
      exists: (p) => (p in store) || (p in target),
      digest: sha,
      liveDataDir: () => '/live/data',
    };
    const m3 = fakeMain();
    ipc.register(m3, { io });

    const inspected = await m3.handlers['varaha:inspect']({}, { phrase: gen.phrase, from: 'snap', into: 'restored' });
    check('inspect through the channel returns the marker and a dry-run plan', inspected.ok === true && inspected.marker.count === 2 && inspected.plan.create.length === 2);

    const restored = await m3.handlers['varaha:restore']({}, { phrase: gen.phrase, from: 'snap', into: 'restored', confirm: true });
    check('restore through the channel brings the bytes back', restored.ok === true && restored.restored === 2);
    check('the encrypt-class file is decrypted to its original', target['restored/data/knowledge/note.md'].equals(src['data/knowledge/note.md']));

    // ─── 4. No phrase leaks, confirm still required ─────────────────────────────────────────────
    section('no phrase leaks, and confirm is still required through the channel');
    const noConfirm = await m3.handlers['varaha:restore']({}, { phrase: gen.phrase, from: 'snap', into: 'restored2' });
    check('restore through the channel still refuses without confirm', noConfirm.ok === false);
    const hay = (JSON.stringify(inspected) + JSON.stringify(restored)).toUpperCase();
    check('no return value carries the phrase', !hay.replace(/[^0-9A-Z]/g, '').includes(gen.phrase.toUpperCase().replace(/[^0-9A-Z]/g, '')));

    // ─── 5. The restore target defaults to this installation ────────────────────────────────────
    section('the restore target defaults to this installation, explicit wins');
    const seen = [];
    const recorder = {
      inspect: (b) => { seen.push(['inspect', b]); return { ok: true }; },
      restore: (b) => { seen.push(['restore', b]); return { ok: true }; },
    };
    const m4 = fakeMain();
    ipc.register(m4, { service: recorder, installRoot: () => '/the/install/root' });
    await m4.handlers['varaha:restore']({}, { phrase: 'P', from: 'snap', confirm: true });
    check('restore with no target defaults `into` to the install root', seen.find((x) => x[0] === 'restore')[1].into === '/the/install/root');
    await m4.handlers['varaha:inspect']({}, { phrase: 'P', from: 'snap' });
    check('inspect also plans against the install root by default', seen.find((x) => x[0] === 'inspect')[1].into === '/the/install/root');
    await m4.handlers['varaha:restore']({}, { phrase: 'P', from: 'snap', into: '/chosen', confirm: true });
    check('an explicit target is respected over the default', seen[seen.length - 1][1].into === '/chosen');

    console.warn(`\n${'='.repeat(62)}`);
    if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
    else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
    console.warn(`${'='.repeat(62)}\n`);
    console.warn('  NOT VERIFIED: the preload bridge and the Unlock-screen UI are the next step; node_modules');
    console.warn('  is not installed here, so a Vite build and a render cannot be verified in this workspace.\n');
    process.exit(failures.length === 0 ? 0 : 1);
  })();
}
