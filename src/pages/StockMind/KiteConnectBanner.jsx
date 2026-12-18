import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FS, LH } from '@config/type.js';
import { can } from '@services/accessControl.js';
import { visibleTo, mayWrite, pickKiteAccount } from '../Models/brokerAccountsModel.js';
import { kiteBanner, kiteStatus, BROKERS_ROUTE } from './kiteBannerModel.js';

/**
 * KiteConnectBanner — where the Zerodha connection stands, in one line (spec Section 240).
 *
 * On TODAY it is a banner: it shows only when something needs doing. On SETUP (`always`) it also shows
 * the live session, because that is where master goes to check. The words and the decision are
 * `kiteBannerModel.js`'s; this lays them out and performs the one act: the in-app login (Section 239),
 * or opening Models → Brokers to add the Kite app. It reads the local account list once on mount,
 * which touches no broker. `onLive` lets the page re-read what a new session makes readable.
 */
const inBridge = typeof window !== 'undefined' && !!window.rama?.kiteSession && !!window.rama?.brokerAccounts;
const TONE = { good: 'var(--green)', warn: 'var(--gold)', muted: 'var(--muted)' };

export default function KiteConnectBanner({ currentUser, always = false, onLive }) {
  const navigate = useNavigate();
  const allowed = visibleTo(can, currentUser) && mayWrite(can, currentUser);
  const [account, setAccount] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const load = useCallback(async () => {
    const res = await window.rama.brokerAccounts.list();
    setAccount(res?.ok === false ? null : pickKiteAccount(res.data));
  }, []);
  useEffect(() => { if (allowed && inBridge) load(); }, [allowed, load, currentUser]);

  const login = useCallback(async () => {
    if (!account) return;
    setBusy(true);
    setMessage(null);
    const res = await window.rama.kiteSession.loginStart(account.id, { inApp: true });
    setBusy(false);
    if (res?.ok) { await load(); onLive?.(); }
    else setMessage(res?.error || 'The login did not finish.');
  }, [account, load, onLive]);

  const openBrokers = useCallback(() => navigate(BROKERS_ROUTE.path, { state: BROKERS_ROUTE.state }), [navigate]);

  const view = inBridge ? (always ? kiteStatus(account, allowed) : kiteBanner(account, allowed)) : null;
  if (!view) return null;
  return (
    <div role="status" className="hud-card" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: '10px',
      flexWrap: 'wrap', borderLeft: `2px solid ${TONE[view.tone] || 'var(--muted)'}` }}>
      <span style={{ fontSize: FS.denseLg, color: 'var(--text)', lineHeight: LH.body, flex: 1 }}>{view.text}</span>
      {view.action === 'login' && (
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={login}>{view.actionLabel}</button>
      )}
      {view.action === 'setup' && (
        <button type="button" className="btn btn-sm" onClick={openBrokers}>{view.actionLabel}</button>
      )}
      {message && <span role="alert" style={{ fontSize: FS.dense, color: 'var(--red)' }}>{message}</span>}
    </div>
  );
}
