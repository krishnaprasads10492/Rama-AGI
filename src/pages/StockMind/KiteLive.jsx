import React, { useCallback, useEffect, useState } from 'react';
import { FS } from '@config/type.js';
import { can } from '@services/accessControl.js';
import { visibleTo, mayWrite, pickKiteAccount } from '../Models/brokerAccountsModel.js';
import { STATE_LABEL, whyCannotGoLive, liveLine, isFor, ageText } from './kiteLiveModel.js';

/**
 * KiteLive — the live price of the instrument on screen, from Zerodha's WebSocket (spec Section 214).
 *
 * A CLICK, NEVER AUTOMATIC. Live prices start when master presses LIVE and stop when he presses it
 * again, changes instrument, or leaves the page. The socket is receive-only: nothing here can place
 * an order, and the main process sends only subscribe/unsubscribe/mode messages.
 *
 * A VIEW, NOT DATA. Ticks are not stored. Strategy and training read only the candle store, so a
 * running ticker changes nothing about any strategy's evidence.
 *
 * Shown only to an account holding brokers.accounts.write with a registered Zerodha account, the same
 * gate as Kite fetch; the main process refuses regardless.
 */
const inBridge = typeof window !== 'undefined' && !!window.rama?.kiteSession?.tickerStart && !!window.rama?.brokerAccounts;
const TONE = { good: 'var(--green)', bad: 'var(--red)', muted: 'var(--muted)' };

export default function KiteLive({ currentUser, symbol, exchange }) {
  const allowed = visibleTo(can, currentUser) && mayWrite(can, currentUser);
  const [account, setAccount] = useState(null);
  const [status, setStatus] = useState({ state: 'idle' });
  const [tick, setTick] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    const res = await window.rama.brokerAccounts.list();
    if (res?.ok === false) { setAccount(null); return; }
    setAccount(pickKiteAccount(res.data));
    // ASK, DO NOT ASSUME. The ticker lives in the main process and outlives this component, so a
    // control that mounts while one is running would otherwise read OFF while a stream is open.
    const st = await window.rama.kiteSession.tickerStatus();
    if (st?.ok && st.status) setStatus(st.status);
  }, []);
  useEffect(() => { if (allowed && inBridge) load(); }, [allowed, load, currentUser]);

  // One subscription for the component's life; the listener filters to the instrument on screen.
  useEffect(() => {
    if (!allowed || !inBridge) return undefined;
    return window.rama.kiteSession.onTicks((evt) => {
      if (evt.type === 'status') { setStatus(evt.data || { state: 'idle' }); return; }
      const mine = (evt.data || []).filter((t) => isFor(t, symbol, exchange));
      if (mine.length) setTick(mine[mine.length - 1]);
    });
  }, [allowed, symbol, exchange]);

  const running = status.state === 'live' || status.state === 'connecting' || status.state === 'reconnecting';

  // Changing instrument or leaving the page stops the ticker: a stream nobody is looking at is
  // traffic and a held credential for nothing.
  useEffect(() => () => {
    // Gated on `allowed` too: a viewer who never saw the control must not send a stop, which the
    // main process would refuse anyway — it is traffic for nothing.
    if (inBridge && allowed) window.rama.kiteSession.tickerStop().catch(() => {});
  }, [symbol, exchange, allowed]);
  useEffect(() => { setTick(null); }, [symbol, exchange]);

  if (!allowed || !inBridge || !account) return null;

  const why = running ? null : whyCannotGoLive({ account, symbol, busy });

  const toggle = async () => {
    setError(null);
    if (running) {
      await window.rama.kiteSession.tickerStop();
      setStatus({ state: 'idle' });
      return;
    }
    setBusy(true);
    const res = await window.rama.kiteSession.tickerStart(account.id, [{ symbol, exchange: exchange || 'NSE' }], 'quote');
    setBusy(false);
    if (res?.ok === false) { setError(res.error || 'Live prices could not start.'); return; }
    if (res?.status) setStatus(res.status);
  };

  const line = liveLine(tick);
  const age = ageText(status.lastFrameAt);
  const title = error
    || status.reason
    || why
    || (running ? `Live from Zerodha${age ? ` · last frame ${age}` : ''}. Press to stop.` : 'Stream this instrument\'s price live from Zerodha.');

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }} aria-live="polite">
      <button type="button" className="btn" disabled={!running && !!why} onClick={toggle} title={title}
              aria-pressed={running}>
        {running ? STATE_LABEL[status.state] || 'LIVE' : 'LIVE'}
      </button>
      {running && (
        <span style={{ fontSize: FS.dense, color: 'var(--text)', whiteSpace: 'nowrap' }} title={title}>
          {line.price} <span style={{ color: TONE[line.tone] }}>{line.change}</span>
        </span>
      )}
      {(error || status.state === 'stopped') && (
        <span role="status" style={{ fontSize: FS.dense, color: 'var(--red)', maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={error || status.reason || ''}>
          {error || status.reason}
        </span>
      )}
    </span>
  );
}
