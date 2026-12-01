'use strict';

/**
 * ipc/matsya.cjs — the Backup panel's channels (spec Section 215)
 *
 *   matsya:status       vault.read   what exists, where backups go, when the last one was
 *   matsya:begin        vault.write  generate a phrase and show it ONCE
 *   matsya:finish       vault.write  master typed it back: write the record, then the operating key
 *   matsya:enable       vault.write  an existing phrase, typed once: write the operating key
 *   matsya:cancel       vault.write  forget a phrase that was shown and not confirmed
 *   matsya:backup-now   vault.write  run the scheduled backup task now
 *
 * TIER 0, AND NOTHING PROTECTED WAS EDITED. `vault.read` and `vault.write` already exist in
 * shared/capabilities.json at tier 0, so no new capability was invented (Section 215.4). Every mutating
 * channel also needs the vault UNLOCKED, because wrapping the secret uses the vault's key.
 *
 * WHAT THIS PROCESS HOLDS BETWEEN begin AND finish: a FINGERPRINT, an expiry and an attempt count.
 * Never the phrase and never the secret — `matsyaSetup.begin` destroys the secret before returning,
 * and finish recovers it from what master types back (Section 215.2).
 *
 * Paths, files, the cipher and the gate are injected, so the suite drives every channel with a fake
 * filesystem and no vault.
 */

const path = require('path');
const setup = require('../lib/matsyaSetup.cjs');
const ipcGate = require('../lib/ipcGate.cjs');
const recMod = require('../lib/matsyaPhraseRecord.cjs');

const READ_CAP = 'vault.read';
const WRITE_CAP = 'vault.write';
const TASK = 'matsya-snapshot';

function defaults() {
  const fs = require('fs');
  return {
    paths: () => {
      const userData = require('electron').app.getPath('userData');
      return {
        dataDir: require('../dataStore.cjs').getDataDir(),
        // The SAME two paths main.cjs reads in the diagnosis and in the scheduled run.
        phraseRecordPath: path.join(userData, 'system', 'matsya-phrase.json'),
        storedKeyPath: path.join(userData, 'system', 'matsya-key.json'),
      };
    },
    unlocked: () => require('../cryptoCore.cjs').isUnlocked(),
    encrypt: (buf) => require('../cryptoCore.cjs').encryptBuffer(buf),
    // Undefined in production: denyEvent then uses the validated principal binding (Section 150.1).
    gateOptions: undefined,
    runNow: (name) => require('../lib/refreshScheduler.cjs').runNow(name),
    gather: (opts) => require('../lib/matsyaState.cjs').gather(opts),
    exists: (p) => fs.existsSync(p),
    readText: (p) => fs.readFileSync(p, 'utf8'),
    readDir: (p) => fs.readdirSync(p),
    statfs: (p) => fs.statfsSync(p),
    mkdirp: (p) => fs.mkdirSync(p, { recursive: true }),
    // ATOMIC: a half-written record or key is worse than none, because it reads as "present".
    writeAtomic: (p, text) => {
      const tmp = `${p}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      fs.renameSync(tmp, p);
    },
    now: () => Date.now(),
  };
}

function register(ipcMain, injected = {}) {
  const d = { ...defaults(), ...injected };
  let pending = null;

  // The SHARED gate, called directly. A first draft called an injected `d.deny`, and verifyIpcPolicy
  // refused to count it: a check behind an injected function can be stubbed to do nothing, which is
  // the mistake 196.11 recorded three times. denyEvent's own `principal` and `can` options are what a
  // suite injects instead, so the decision itself is never replaceable.
  const gated = (cap, needsUnlock, fn) => async (e, body) => {
    const denied = ipcGate.denyEvent(e, cap, d.gateOptions);
    if (denied) return denied;
    if (needsUnlock && !d.unlocked()) {
      return { ok: false, error: 'Rāma is locked. Unlock it first — the backup key is protected with the same passcode as everything else.' };
    }
    try { return await fn(body || {}); }
    catch (err) { return { ok: false, error: err.message }; }
  };

  const readRecord = (p) => recMod.readRecord({ readText: () => (d.exists(p) ? d.readText(p) : null) });

  const facts = () => {
    const p = d.paths();
    const f = d.gather({
      dataDir: p.dataDir, phraseRecordPath: p.phraseRecordPath, storedKeyPath: p.storedKeyPath,
      exists: d.exists, statfs: d.statfs, readDir: d.readDir, readText: d.readText,
    });
    return { p, f };
  };

  const statusReply = () => {
    const { f } = facts();
    return { ok: true, data: setup.view({ ...f, unlocked: d.unlocked(), pending, now: d.now }) };
  };

  ipcMain.handle('matsya:status', gated(READ_CAP, false, async () => statusReply()));

  ipcMain.handle('matsya:begin', gated(WRITE_CAP, true, async () => {
    const { p } = facts();
    const r = setup.begin({ record: readRecord(p.phraseRecordPath), unlocked: d.unlocked(), now: d.now });
    if (!r.ok) return r;
    pending = r.pending;
    // The ONLY reply anywhere that carries the phrase, and it goes to the window that asked.
    return { ok: true, phrase: r.phrase, fingerprint: r.fingerprint, expiresInSec: Math.round(setup.PENDING_TTL_MS / 1000) };
  }));

  ipcMain.handle('matsya:finish', gated(WRITE_CAP, true, async (body) => {
    const { p } = facts();
    const r = setup.finish({
      typed: String(body.typed || ''), pending, record: readRecord(p.phraseRecordPath),
      unlocked: d.unlocked(), encrypt: d.encrypt, now: d.now,
    });
    pending = r.pending;
    if (!r.ok) return { ok: false, error: r.error };
    d.mkdirp(path.dirname(p.phraseRecordPath));
    // RECORD FIRST, THEN KEY (215.2). A crash between them leaves "phrase recorded, no key", which
    // readiness reports and "Enable" repairs. The other order leaves a key no screen explains.
    d.writeAtomic(p.phraseRecordPath, r.recordText);
    d.writeAtomic(p.storedKeyPath, `${JSON.stringify(r.keyRecord, null, 2)}\n`);
    return statusReply();
  }));

  ipcMain.handle('matsya:enable', gated(WRITE_CAP, true, async (body) => {
    const { p } = facts();
    const r = setup.enable({
      typed: String(body.typed || ''), record: readRecord(p.phraseRecordPath),
      unlocked: d.unlocked(), encrypt: d.encrypt, now: d.now,
    });
    if (!r.ok) return { ok: false, error: r.error };
    d.mkdirp(path.dirname(p.storedKeyPath));
    d.writeAtomic(p.storedKeyPath, `${JSON.stringify(r.keyRecord, null, 2)}\n`);
    return statusReply();
  }));

  ipcMain.handle('matsya:cancel', gated(WRITE_CAP, false, async () => {
    pending = null;
    return statusReply();
  }));

  // The SAME task the schedule runs, so a manual backup and a scheduled one share one code path and
  // one history (215.4). A skip comes back as ok:true with its reason, exactly as it does on a timer.
  ipcMain.handle('matsya:backup-now', gated(WRITE_CAP, true, async () => {
    const result = await d.runNow(TASK);
    return { ...statusReply(), result };
  }));
}

module.exports = { register, READ_CAP, WRITE_CAP, TASK };
