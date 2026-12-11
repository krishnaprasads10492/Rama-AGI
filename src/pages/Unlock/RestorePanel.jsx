import { useState } from 'react';
import { FS, LH } from '@config/type.js';

/**
 * RestorePanel — "Restore from a backup", reachable from the Unlock screen (spec Section 221.10).
 *
 * PRE-AUTH BY DESIGN. The whole point is a machine that has never run Rāma — no vault, no account, no
 * master signed in — so the recovery phrase is the only credential. The channels it calls
 * (`varaha:inspect`, `varaha:restore`) are `bootstrap`: callable with nobody signed in, protected by
 * the phrase, which must decrypt the snapshot's manifest or nothing happens.
 *
 * THE PHRASE IS NEVER STORED. It lives in this component's state while master types it and is passed
 * to the main process, which parses it to a key, uses it, and discards it. Nothing here writes it
 * anywhere, and there is no copy affordance.
 *
 * SAFE BY STEPS. Inspect first — a dry-run that writes nothing and shows what a restore WOULD do.
 * Restore only on an explicit click, and never replaces files that already exist unless master ticks
 * "replace existing". The destination defaults to this installation; master types no path.
 */
const inBridge = typeof window !== 'undefined' && !!window.rama?.varaha;

export default function RestorePanel({ onClose }) {
  const [phrase, setPhrase] = useState('');
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [marker, setMarker] = useState(null);
  const [plan, setPlan] = useState(null);
  const [allowOverwrite, setAllowOverwrite] = useState(false);
  const [done, setDone] = useState(null);

  const canCheck = phrase.trim().length > 0 && from.trim().length > 0 && !busy;

  const inspect = async () => {
    if (!inBridge) { setError('Restore needs the Rāma desktop app.'); return; }
    setBusy(true); setError(''); setMarker(null); setPlan(null); setDone(null); setAllowOverwrite(false);
    try {
      const res = await window.rama.varaha.inspect({ phrase: phrase.trim(), from: from.trim() });
      if (!res || res.ok === false) { setError((res && res.error) || 'The backup could not be read.'); return; }
      setMarker(res.marker || null);
      setPlan(res.plan || null);
    } catch (err) {
      setError(err.message || 'The backup could not be read.');
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!inBridge) { setError('Restore needs the Rāma desktop app.'); return; }
    setBusy(true); setError('');
    try {
      const res = await window.rama.varaha.restore({ phrase: phrase.trim(), from: from.trim(), confirm: true, allowOverwrite });
      if (!res || res.ok === false) {
        setError((res && res.error) || 'The restore did not complete.');
        return;
      }
      setDone(res);
    } catch (err) {
      setError(err.message || 'The restore did not complete.');
    } finally {
      setBusy(false);
    }
  };

  const willOverwrite = !!(plan && plan.overwrite && plan.overwrite.length > 0);
  const missing = (plan && plan.missingBlobs && plan.missingBlobs.length) || 0;

  return (
    <div style={{ height: '100vh', width: '100vw',
      background: 'radial-gradient(ellipse 80% 60% at 50% -10%, rgba(0,100,180,0.15), transparent 60%), var(--bg)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'auto' }}
      className="grid-bg"
    >
      <div className="neural-card fade-in" style={{
        width: '460px', maxWidth: '92vw', padding: '36px', display: 'flex',
        flexDirection: 'column', gap: '20px', position: 'relative', zIndex: 1,
      }}>
        <div style={{ textAlign: 'center' }}>
          <div className="title-glow" style={{ fontSize: '20px' }}>RESTORE FROM A BACKUP</div>
          <div style={{ fontSize: FS.chrome, lineHeight: LH.chrome, color: 'var(--text-dim)', marginTop: '8px', letterSpacing: '0.05em' }}>
            Bring a Rāma installation to this machine with your recovery phrase.
          </div>
        </div>

        {done ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ color: 'var(--green)', fontSize: FS.denseLg, lineHeight: '1.6',
              background: 'rgba(0,200,120,0.08)', border: '1px solid rgba(0,200,120,0.25)',
              borderRadius: 'var(--radius)', padding: '12px 14px' }}>
              Restored {done.restored} file{done.restored === 1 ? '' : 's'}.
              {done.missingBlobs && done.missingBlobs.length ? ` ${done.missingBlobs.length} were missing from the snapshot.` : ''}
              {'\n'}Now unlock with your passcode — your data, including broker credentials, is back.
            </div>
            <button className="btn btn-primary" onClick={onClose}
              style={{ justifyContent: 'center', padding: '12px', fontFamily: 'var(--font-display)' }}>
              ⚡ Continue to unlock
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div>
              <div className="section-label" style={{ marginBottom: '6px' }}>RECOVERY PHRASE</div>
              <textarea
                className="input"
                rows={3}
                placeholder="The words you wrote on paper when you set up backups"
                value={phrase}
                onChange={e => { setPhrase(e.target.value); setError(''); }}
                style={{ fontFamily: 'var(--font)', resize: 'vertical', letterSpacing: '0.04em' }}
              />
            </div>

            <div>
              <div className="section-label" style={{ marginBottom: '6px' }}>SNAPSHOT FOLDER</div>
              <input
                className="input"
                placeholder="Path to the backup folder you copied over"
                value={from}
                onChange={e => { setFrom(e.target.value); setError(''); }}
                style={{ fontFamily: 'var(--font)' }}
              />
            </div>

            <button className="btn" disabled={!canCheck} onClick={inspect}
              style={{ justifyContent: 'center', padding: '10px', fontFamily: 'var(--font-display)',
                borderColor: 'rgba(0,200,255,0.4)', color: 'var(--accent)' }}>
              {busy && !plan ? '⬢ Reading…' : '🔍 Check this backup'}
            </button>

            {marker && plan && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px',
                background: 'rgba(0,200,255,0.05)', border: '1px solid rgba(0,200,255,0.15)',
                borderRadius: 'var(--radius)', padding: '12px 14px', fontSize: FS.dense, lineHeight: '1.6' }}>
                <div style={{ color: 'var(--text-dim)' }}>
                  Snapshot from <b style={{ color: 'var(--text)' }}>{marker.at || 'unknown date'}</b>, {marker.count} file{marker.count === 1 ? '' : 's'}.
                </div>
                <div style={{ color: 'var(--text-dim)' }}>
                  {plan.create.length} file{plan.create.length === 1 ? '' : 's'} will be restored into this installation.
                </div>
                {missing > 0 && (
                  <div style={{ color: 'var(--gold)' }}>
                    {missing} file{missing === 1 ? ' is' : 's are'} missing from this snapshot and cannot be restored.
                  </div>
                )}
                {willOverwrite && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', color: 'var(--red)', cursor: 'pointer' }}>
                    <input type="checkbox" checked={allowOverwrite} onChange={e => setAllowOverwrite(e.target.checked)} style={{ marginTop: '3px' }} />
                    <span>{plan.overwrite.length} file{plan.overwrite.length === 1 ? '' : 's'} already exist here. Replace them — this overwrites existing data and cannot be undone.</span>
                  </label>
                )}
                <button className="btn btn-primary" disabled={busy || (willOverwrite && !allowOverwrite)} onClick={restore}
                  style={{ justifyContent: 'center', padding: '10px', fontFamily: 'var(--font-display)' }}>
                  {busy ? '⬢ Restoring…' : '⬇ Restore to this machine'}
                </button>
              </div>
            )}
          </div>
        )}

        {error && (
          <div style={{ color: 'var(--red)', fontSize: FS.chrome, lineHeight: LH.chrome, padding: '8px 10px',
            background: 'rgba(255,0,60,0.08)', border: '1px solid rgba(255,0,60,0.25)', borderRadius: 'var(--radius)' }}>
            {error}
          </div>
        )}

        <button type="button" onClick={onClose}
          style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer',
            fontSize: FS.chrome, lineHeight: LH.chrome, letterSpacing: '0.08em', textAlign: 'center' }}>
          ← Back to unlock
        </button>
      </div>
    </div>
  );
}
