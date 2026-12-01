/**
 * backupModel.js — what the Backup tab says at each step (spec Section 215).
 *
 * PURE. The panel asks this what to show; nothing here touches the bridge, and nothing here ever
 * sees the secret — only the phrase, which the main process sends once for display.
 */

/** Who may use the panel. Mirrors the main process, which refuses regardless (tier 0, vault.write). */
export const mayManage = (can, user) => !!user && can(user, 'vault.write');

/** The heading and one sentence for each step the main process reports. */
export const STEPS = Object.freeze({
  generate: Object.freeze({
    title: 'Set up backups',
    text: 'Backups are encrypted with a recovery phrase that exists only on paper. Generate it, '
      + 'write it down, and type it back to prove the paper is right. It is shown once.',
  }),
  confirm: Object.freeze({
    title: 'Write it down, then type it back',
    text: 'Copy every group onto paper. Nothing has been saved yet: typing it back is what saves it.',
  }),
  enable: Object.freeze({
    title: 'Enable automatic backups',
    text: 'A recovery phrase is on record, but daily backups are not running because Rāma does not '
      + 'have its working copy of the key. Type the phrase from your paper once to enable them.',
  }),
  mismatch: Object.freeze({
    title: 'The backup key does not match your phrase',
    text: 'The stored key is not the phrase on record, so no backup is taken with it. Type the phrase '
      + 'from your paper to replace the key with the right one.',
  }),
  ready: Object.freeze({
    title: 'Backups are on',
    text: 'Rāma takes an encrypted backup every day. Only the phrase on your paper can open one on '
      + 'another machine.',
  }),
});

/** Which action the typed-phrase box performs at a step, or null when there is no box. */
export const typedAction = (step) => (step === 'confirm' ? 'finish' : (step === 'enable' || step === 'mismatch') ? 'enable' : null);

/**
 * The phrase in rows for reading aloud onto paper: groups of four, four groups a row.
 * Purely visual; the value sent back is whatever master types.
 */
export function phraseRows(phrase) {
  const groups = String(phrase || '').split('-').filter(Boolean);
  const rows = [];
  for (let i = 0; i < groups.length; i += 4) rows.push(groups.slice(i, i + 4));
  return rows;
}

/** Minutes and seconds left on a shown phrase, or null when it has expired. */
export function timeLeft(expiresAt, now = Date.now()) {
  const ms = Number(expiresAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The last backup, said plainly. "Never" when there has not been one, never a made-up date. */
export function lastBackupText(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return 'Never.';
  const days = Math.floor((now - t) / 86400000);
  const day = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return `${day} (${new Date(t).toISOString().replace('T', ' ').slice(0, 16)} UTC)`;
}

/** What a manual backup's result means, in words. A skip is not a failure and is not shown as one. */
export function resultText(result) {
  if (!result) return null;
  if (result.ok === false) return { tone: 'bad', text: `The backup failed: ${result.error || 'unknown reason'}` };
  if (result.note) return { tone: 'muted', text: `Not taken — ${result.note}` };
  return { tone: 'good', text: 'Backup taken.' };
}
