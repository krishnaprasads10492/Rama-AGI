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

## 4. Known gap today: the credential vault does **not** travel yet

This is the one thing to be aware of, and it is recorded in the spec as Section 221.8.

The backup walk covers the data directory (`<userData>/data`). The **credential vault**
(`rama_vault.enc`) and its salt (`rama_vault.salt`) live one level up, at the `<userData>` root — so
the walk does not reach them, and they are **not in the snapshot**. The classifier has a rule that
*intends* to copy the vault, but that rule never runs because the file is outside the walked folder.

**What this means in practice:** a restore today brings back the store, the knowledge base and the
lesson repertoire, but you will have to **re-enter your broker credentials and git tokens** on the
new machine. Everything else returns; the credentials do not.

**Being fixed, pending one decision:** whether the vault should travel in backups is a security
trade-off (it is encrypted, but including it means a stolen backup plus a cracked passcode would also
expose the credentials, not just the store). That decision is the master's. If the answer is yes, the
fix is small — present the two root-level files to the snapshot; `rama_vault.enc` is already
classified as copy-as-is ciphertext, and the vault salt travels the same way the nucleus salt already
does.

---

## 5. Restoring on the new machine

The restore engine is **Varaha** (`electron/lib/varahaService.cjs`), and it is built to be safe:

1. **Inspect first (reads nothing destructive).** Point it at the snapshot folder and type your
   recovery phrase. It confirms the snapshot is readable with your phrase and shows a **dry-run
   plan** — exactly what it would create, what it would overwrite, and whether any file is missing.
   It writes nothing.
2. **Restore (deliberate).** Only after you confirm. By default it restores into a **fresh/empty
   folder** and **refuses to overwrite** an existing data directory unless you explicitly allow it —
   so a restore can never silently clobber a running installation.
3. **Unlock.** Start Rāma and unlock with your **passcode**. The restored salt plus your passcode
   derive the same keys, so the vault and store open exactly as they did on the old machine. (Until
   the gap in §4 is closed, re-add your broker credentials and git tokens here.)

> The entry point for running a restore (an in-app screen versus a command for a brand-new machine) is
> being finalised — see §6. The service and its guards are built and tested; only the button that
> calls them is pending a decision, because a fresh machine has no signed-in master to gate it, so the
> recovery phrase itself is the only credential that exists there.

---

## 6. Two decisions still open (for the master)

1. **Should the credential vault travel in backups?** (§4 / spec 221.8.) Yes → the small egress fix is
   applied with tests. No → credentials are re-entered on each new machine, by design, and this guide
   stands as written.
2. **How is a restore invoked?** (spec 221.7.) On a brand-new machine there is no vault, no account
   and no signed-in master, so the normal tier-0 gate cannot apply and the recovery phrase is the
   only credential. Options: (a) phrase-as-authority, from a first-run screen or a
   `start.cjs --restore` command; (b) a tier-0 in-app restore for a *running* machine only; (c) both.

Once these are settled, this runbook's §5 gets a concrete, click-by-click entry point.
