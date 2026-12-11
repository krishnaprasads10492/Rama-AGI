# Moving Rāma to a new machine — what travels, and how

How to carry a Rāma installation to another computer so that its code **and** everything it has
learned come with it. Written against Rāma's own code, checked on the date below. Read this as the
disaster-recovery and migration runbook.

- **Code checked:** `electron/main.cjs` (`runMatsyaSnapshot`), `electron/lib/matsyaRun.cjs`,
  `electron/lib/matsyaSnapshot.cjs`, `electron/lib/matsya.cjs` (the classifier),
  `electron/lib/matsyaKey.cjs`, `electron/lib/varahaService.cjs`, `electron/cryptoCore.cjs`,
  `electron/ipc/credentialVault.cjs`, `electron/dataStore.cjs`
- **Spec sections:** 220 (the lesson repertoire), 221 (the two-roads doctrine, Varaha restore, and
  the measured vault gap in 221.8)

---

## 1. The idea: two roads, never mixed

Rāma's "evolution" is of two different kinds, and each travels its own way. Keeping them separate is
deliberate: code does not belong in an encrypted state blob, and state does not belong in git.

| Kind | Examples | Road | How it travels |
|------|----------|------|----------------|
| **Code** | features, upgrades, Rāma's own code-level changes | **Road 1 — git + reinstall** | install the build, or clone the repo and build |
| **State** | the vault, knowledge base, strategies, instance records, the lesson repertoire | **Road 2 — Matsya snapshot + recovery phrase** | restore an encrypted snapshot with your phrase |

To move, you do **both**, in order: install the build (Road 1), then restore your latest snapshot
(Road 2).

---

## 2. What to carry

1. **The build** — the installer or the repo. This is Road 1; it carries all code.
2. **Your latest Matsya snapshot folder** — the encrypted backup Rāma writes (see the Backup panel
   for where it goes). This is Road 2's payload.
3. **Your recovery phrase, on paper** — the words you wrote down when you enabled backups. This is
   what opens the snapshot on a machine that has never seen this one. It is never stored anywhere
   digital, by design.
4. **Your passcode, in your head** — the one you unlock Rāma with. The snapshot does not contain it.

**Two secrets, two locks.** The recovery phrase opens the *snapshot envelope*; your passcode opens
the *vault inside it*. You need both, and Rāma holds neither for you.

---

## 3. What a snapshot does and does not contain

Rāma classifies every file before it is allowed into a backup (`electron/lib/matsya.cjs`). The rules,
as they stand today:

**Captured** (everything under the data directory):
- the nucleus salt (`rama.salt`) and the passcode verifier (`rama.verify`) — so your passcode still
  works on the new machine;
- every store domain (`data/<domain>.enc`) — users, conversations, knowledge, memory, world model,
  agents, config, instances, proposals, and the **lesson repertoire** (`lessons`, Section 220);
- the knowledge base, instance records, logs and system state.

**Never captured** (refused by name, before any other rule):
- `.env` files, private keys (`*.pem`, `*.key`, `id_rsa`, …), crash dumps, and anything whose name
  contains `token`, `secret`, `credential` or `password`.

---

## 4. The credential vault travels too (as of Section 221.9)

The vault was briefly a gap worth knowing about (recorded as Section 221.8): the backup walk covers
`<userData>/data`, but the **credential vault** (`rama_vault.enc`) and its salt (`rama_vault.salt`)
live one level up at the `<userData>` root, so the walk did not reach them and they were not in the
snapshot — even though the classifier intended to copy the vault.

**This is now fixed.** The backup explicitly names the two root-level files, so they travel:
`rama_vault.enc` is copied as-is (it is already encrypted, and stays sealed by your passcode), and
`rama_vault.salt` travels re-encrypted into the snapshot exactly as the nucleus salt does. A restore
returns them to the `<userData>` root, so **your broker credentials and git tokens come back with
everything else** — no re-entry needed.

**The trade-off, named honestly:** because the vault now travels, a stolen backup *plus* a cracked
passcode would expose the credentials, not only the store. The store already travelled under that
same passcode, so this widens that one scenario rather than creating a new one, and the mitigation is
unchanged: a strong passcode and Argon2. If you would rather the vault *not* travel (re-enter
credentials on each new machine), that is a one-line reversal — say so.

---

## 5. Restoring on the new machine

Restore is a screen on the **Unlock page** — the first thing Rāma shows on launch. You do not need to
be signed in (a fresh machine has no account yet); the recovery phrase is the credential.

1. **Install and launch** Rāma on the new machine (Road 1), and copy your snapshot folder onto it.
2. On the Unlock screen, click **"Moving from another machine? Restore from a backup."**
3. **Paste your recovery phrase and the snapshot folder path, then click "Check this backup."** This
   is a dry-run: it reads nothing destructive and shows the snapshot's date, how many files would be
   restored, and whether any are missing. A wrong phrase simply cannot open the snapshot.
4. **Click "Restore to this machine."** It restores into this installation by default, and **refuses
   to overwrite** files that already exist unless you tick "replace existing" — so a restore can
   never silently clobber a running installation. (On a brand-new machine there is nothing to
   overwrite.)
5. **Unlock with your passcode.** The restored salt plus your passcode derive the same keys, so the
   vault and store open exactly as they did on the old machine — including your broker credentials and
   git tokens (§4).

---

## 6. Status

Both earlier open questions are settled: the credential vault travels (§4), and restore is a UI flow
on the Unlock screen, gated by the recovery phrase (§5, spec 221.10–221.11). The whole path is built
and its wiring is verified; the one remaining check is a visual one — the restore screen must be run
once from a real build (`npm run build`) on a machine where dependencies are installed, to confirm it
draws and the flow completes against a real snapshot.
