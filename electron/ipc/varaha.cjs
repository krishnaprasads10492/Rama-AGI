/**
 * ipc/varaha.cjs — the restore flow's channels (Section 221.10).
 *
 *   varaha:inspect   bootstrap   non-destructive: a typed phrase + a snapshot folder -> the marker
 *                                and the dry-run plan. Writes nothing.
 *   varaha:restore   bootstrap   guarded: the same, then the actual restore, only with confirm,
 *                                never the live data dir by default, never overwriting without
 *                                allowOverwrite.
 *
 * BOOTSTRAP, AND WHY (Section 221.10). These must be callable with NOBODY SIGNED IN, because the
 * whole point is restoring onto a machine that has never run Rāma — no vault, no account, no master.
 * `ipcPolicy.cjs` classifies them `bootstrap`: protected by the PASSPHRASE, not by a capability. A
 * wrong phrase cannot decrypt the manifest, so an unauthenticated caller without the phrase on paper
 * can do nothing; the service and core guards bound what a caller WITH the phrase can do (confirm
 * required, fresh target by default, no silent overwrite of the live store).
 *
 * THE PHRASE IS NEVER STORED. It arrives in the call body, `varahaService` parses it to a secret,
 * uses it, and discards it — the same discipline as the `auth:login` password path. This handler
 * holds nothing between calls and logs no body.
 *
 * The service is injected, so the suite drives both channels with a fake service and, separately,
 * with the real service over a fake filesystem.
 */

'use strict';

const serviceMod = require('../lib/varahaService.cjs');

function register(ipcMain, injected = {}) {
  // The real service by default; the suite injects a fake, or a real service bound to a fake fs.
  const svc = injected.service || serviceMod.make(injected.io || {});

  ipcMain.handle('varaha:inspect', async (_event, body = {}) => {
    try {
      return svc.inspect(body || {});
    } catch (err) {
      // Contained, not thrown: a renderer must get a reason, never an unhandled rejection.
      return { ok: false, error: `Could not inspect the snapshot: ${err.message}` };
    }
  });

  ipcMain.handle('varaha:restore', async (_event, body = {}) => {
    try {
      return svc.restore(body || {});
    } catch (err) {
      return { ok: false, error: `The restore could not run: ${err.message}` };
    }
  });
}

module.exports = { register };
