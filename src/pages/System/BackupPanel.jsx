import React, { useCallback, useEffect, useState } from 'react';
import { FS, LH } from '@config/type.js';
import { can } from '@services/accessControl.js';
import { mayManage, STEPS, typedAction, phraseRows, timeLeft, lastBackupText, resultText } from './backupModel.js';

/**
 * BackupPanel — the System → Backup tab (spec Section 215).
 *
 * MASTER ONLY. The main process gates every channel on vault.read / vault.write (tier 0) and refuses
 * regardless of what renders here.
 *
 * THE PHRASE IS SHOWN ONCE AND KEPT NOWHERE. It arrives from `begin`, lives in this component's state
 * while master copies it, and is cleared on confirm, cancel or leaving the tab. There is no copy
 * button on purpose: clipboard history and clipboard sync would put it somewhere master never chose.
 * Typing it back is what saves it, so a wrongly copied paper is caught before anything depends on it.
 */
const inBridge = typeof window !== 'undefined' && !!window.rama?.matsya;
const TONE = { good: 'var(--green)', bad: 'var(--red)', muted: 'var(--muted)' };

export default function BackupPanel({ currentUser }) {
  const allowed = mayManage(can, currentUser);
  const [view, setView] = useState(null);
  const [phrase, setPhrase] = useState(null);
  const [written, setWritten] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [clock, setClock] = useState(Date.now());

  const load = useCallback(async () => {
    const res = await window.rama.matsya.status();
    if (res?.ok === false) { setError(res.error || 'Backup state could not be read.'); return; }
    setView(res.data);
  }, []);

  useEffect(() => { if (allowed && inBridge) load(); }, [allowed, load]);

  // Leaving the tab forgets a phrase that was shown and not confirmed — here and in the main process.
  useEffect(() => () => {
    if (inBridge && allowed) window.rama.matsya.cancel().catch(() => {});
  }, [allowed]);

  // A one-second tick only while a phrase is waiting, for the countdown. Nothing polls otherwise.
  useEffect(() => {
    if (!phrase) return undefined;
    const t = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phrase]);

  if (!allowed) {
    return <div style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>Only master can manage backups.</div>;
  }
  if (!inBridge) return <div style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>Backups need the Rāma desktop app.</div>;
  if (!view) return <div style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>{error || 'Reading backup state…'}</div>;

  const step = phrase ? 'confirm' : (view.step === 'confirm' ? 'generate' : view.step);
  const copy = STEPS[step] || STEPS.generate;
  const action = typedAction(step);

  const run = async (fn) => {
    setBusy(true); setError(null); setResult(null);
    const res = await fn();
    setBusy(false);
    if (res?.ok === false) { setError(res.error || 'That did not work.'); return res; }
    if (res?.data) setView(res.data);
    return res;
  };

  const generate = async () => {
    const res = await run(() => window.rama.matsya.begin());
    if (res?.ok && res.phrase) { setPhrase(res.phrase); setWritten(false); setTyped(''); }
  };
  const forget = async () => {
    setPhrase(null); setTyped(''); setWritten(false);
    await run(() => window.rama.matsya.cancel());
  };
  const submit = async () => {
    const res = await run(() => (action === 'finish' ? window.rama.matsya.finish(typed) : window.rama.matsya.enable(typed)));
    if (res?.ok) { setPhrase(null); setTyped(''); setWritten(false); }
  };
  const backupNow = async () => {
    const res = await run(() => window.rama.matsya.backupNow());
    if (res?.ok) setResult(res.result);
  };

  const outcome = resultText(result);
  const left = view.pending ? timeLeft(view.pending.expiresAt, clock) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: '760px' }} aria-label="Backups">
      <div className="hud-card" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div className="section-label">{copy.title.toUpperCase()}</div>
        <div style={{ fontSize: FS.denseLg, lineHeight: LH.body, color: 'var(--text-dim)' }}>{copy.text}</div>
        {!view.unlocked && (
          <div role="status" style={{ fontSize: FS.denseLg, color: 'var(--red)' }}>
            Rāma is locked. Unlock it to set up or change backups.
          </div>
        )}
      </div>

      {error && <div role="alert" style={{ color: 'var(--red)', fontSize: FS.denseLg, lineHeight: LH.body }}>{error}</div>}

      {step === 'generate' && (
        <div>
          <button type="button" className="btn btn-primary" disabled={busy || !view.unlocked} onClick={generate}>
            {busy ? 'GENERATING…' : 'GENERATE RECOVERY PHRASE'}
          </button>
        </div>
      )}

      {step === 'confirm' && phrase && (
        <div className="hud-card" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div aria-label="Recovery phrase" style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '22px', letterSpacing: '0.12em',
                       lineHeight: 1.6, color: 'var(--text)', userSelect: 'text' }}>
            {phraseRows(phrase).map((row) => <div key={row.join('-')}>{row.join('  ')}</div>)}
          </div>
          <div style={{ fontSize: FS.dense, color: 'var(--muted)', lineHeight: LH.body }}>
            Write it on paper, in pen, and keep it somewhere other than this computer. Letters that look
            alike are excluded, and the last two characters catch a copying mistake.
            {left ? ` Type it back within ${left}.` : ''}
          </div>
          <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: FS.denseLg, color: 'var(--text)' }}>
            <input type="checkbox" checked={written} onChange={(e) => setWritten(e.target.checked)} />
            I have written it on paper.
          </label>
          <div>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={forget}>CANCEL — FORGET THIS PHRASE</button>
          </div>
        </div>
      )}

      {action && (step !== 'confirm' || written) && (
        <div className="hud-card" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: FS.dense, color: 'var(--muted)' }}>
            {action === 'finish' ? 'Type the phrase back from your paper' : 'Type the phrase from your paper'}
            <input className="input" type="text" value={typed} onChange={(e) => setTyped(e.target.value)}
                   autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
                   placeholder="XXXX-XXXX-…  (case, spaces and dashes do not matter)"
                   style={{ fontFamily: 'var(--font-mono, monospace)', letterSpacing: '0.08em' }} />
          </label>
          <div>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !typed.trim() || !view.unlocked} onClick={submit}>
              {busy ? 'CHECKING…' : action === 'finish' ? 'CONFIRM AND SAVE' : 'ENABLE AUTOMATIC BACKUPS'}
            </button>
          </div>
        </div>
      )}

      <div className="hud-card" style={{ padding: '14px 18px', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 14px', fontSize: FS.denseLg }}>
        <span style={{ color: 'var(--muted)' }}>Phrase</span>
        <span>{view.phraseFingerprint ? `recorded · fingerprint ${view.phraseFingerprint}` : 'not generated'}</span>
        <span style={{ color: 'var(--muted)' }}>Automatic backups</span>
        <span style={{ color: view.keyMatches ? TONE.good : TONE.muted }}>
          {view.keyMatches ? 'on' : view.keyStored ? 'key does not match the phrase' : 'off'}
        </span>
        <span style={{ color: 'var(--muted)' }}>Destination</span>
        <span>
          {view.destination.path || view.destination.reason}
          {view.destination.sameVolume ? ' — same disk as the original, so it does not survive that disk failing' : ''}
        </span>
        <span style={{ color: 'var(--muted)' }}>Last backup</span>
        <span>{lastBackupText(view.lastSnapshotAt)}</span>
      </div>

      {step === 'ready' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-sm" disabled={busy || !view.unlocked} onClick={backupNow}>
            {busy ? 'BACKING UP…' : 'BACK UP NOW'}
          </button>
          {outcome && <span role="status" style={{ fontSize: FS.denseLg, color: TONE[outcome.tone] }}>{outcome.text}</span>}
        </div>
      )}
    </div>
  );
}
