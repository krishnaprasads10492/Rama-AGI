import React, { useCallback, useEffect, useState } from 'react';
import { FS, LH } from '@config/type.js';
import { can } from '@services/accessControl.js';
import Tabs from '@components/Tabs.jsx';
import { visibleTo, mayWrite, pickKiteAccount, sessionStatus } from '../Models/brokerAccountsModel.js';
import { ACCOUNT_TABS, isAccountKey, shape, rupees, pct, tone, emptyNote } from './kiteAccountModel.js';

/**
 * KiteAccount — master's own Zerodha account, READ ONLY (spec Section 213).
 *
 * WHAT THIS IS NOT. There is no button here that places, modifies or cancels anything, and that is
 * not a UI choice: `kiteClient`'s mutation guard refuses every non-GET on these paths and
 * `verifyKite` asserts it with two independent layers. This panel can only ever show.
 *
 * Shown only to an account holding `brokers.accounts.write` (SuperAdmin) and only when a Zerodha
 * account is registered — everyone else sees nothing, and the main process refuses regardless, so
 * the check here is courtesy and the gate is the other side.
 *
 * NOTHING LOADS BY ITSELF. Each tab fetches when selected and on an explicit refresh; there is no
 * poll, because a panel quietly hitting a broker API every few seconds is how a rate limit is
 * discovered the hard way.
 */
const inBridge = typeof window !== 'undefined' && !!window.rama?.kiteSession && !!window.rama?.brokerAccounts;
const TONE = { good: 'var(--green)', bad: 'var(--red)', muted: 'var(--muted)' };

const Cell = ({ children, align = 'left', color }) => (
  <td style={{ padding: '3px 8px', textAlign: align, color: color || 'var(--text)', fontSize: FS.dense, whiteSpace: 'nowrap' }}>
    {children}
  </td>
);
const Head = ({ children, align = 'left' }) => (
  <th scope="col" style={{ padding: '3px 8px', textAlign: align, color: 'var(--muted)', fontSize: FS.dense, fontWeight: 500, whiteSpace: 'nowrap' }}>
    {children}
  </th>
);

export default function KiteAccount({ currentUser }) {
  const allowed = visibleTo(can, currentUser) && mayWrite(can, currentUser);
  const [account, setAccount] = useState(null);
  const [what, setWhat] = useState('funds');
  const [payload, setPayload] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [fetchedAt, setFetchedAt] = useState(null);

  const loadAccount = useCallback(async () => {
    const res = await window.rama.brokerAccounts.list();
    if (res?.ok === false) { setAccount(null); return; }
    setAccount(pickKiteAccount(res.data));
  }, []);

  useEffect(() => { if (allowed && inBridge) loadAccount(); }, [allowed, loadAccount, currentUser]);

  const read = useCallback(async (key) => {
    if (!account || !isAccountKey(key)) return;
    setBusy(true);
    setError(null);
    const res = await window.rama.kiteSession.account(account.id, key);
    setBusy(false);
    if (res?.ok === false) { setPayload(null); setError(res.error || 'That could not be read.'); return; }
    setPayload(shape(key, res.data));
    setFetchedAt(new Date().toISOString().replace('T', ' ').slice(0, 19));
  }, [account]);

  // Fetch on tab change, which is also the first load. Deliberately not an interval.
  useEffect(() => { if (allowed && inBridge && account) read(what); }, [allowed, account, what, read]);

  if (!allowed) return null;
  if (!inBridge) return <div style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>The Kite account needs the Rāma desktop app.</div>;
  if (!account) return null;

  const session = sessionStatus(account);
  const live = session.state === 'live';

  return (
    <div className="hud-card" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}
         aria-label="Zerodha account, read only">
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <div className="section-label">ZERODHA ACCOUNT — READ ONLY</div>
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: FS.dense, color: TONE[session.tone] || 'var(--muted)' }}>{session.label}</span>
        {live && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => read(what)}>
            {busy ? 'READING…' : 'REFRESH'}
          </button>
        )}
      </div>

      <div style={{ fontSize: FS.dense, color: 'var(--muted)', lineHeight: LH.chrome }}>
        Rāma can read this account and cannot change it: no order can be placed, modified or
        cancelled from here, and the refusal is enforced in the main process rather than by hiding a
        button.
      </div>

      {!live && <div role="status" style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>{session.text}</div>}

      {live && (
        <>
          {/* The shared component from Section 198, so this strip inherits its ARIA and its
              roving tabindex rather than growing a fourth hand-rolled tab bar. */}
          <Tabs
            items={ACCOUNT_TABS.map((t) => ({ id: t.key, label: t.label }))}
            value={what}
            onChange={setWhat}
            label="Account sections"
            id="kite-account"
          />

          {error && <div role="alert" style={{ color: 'var(--red)', fontSize: FS.denseLg, lineHeight: LH.body }}>{error}</div>}

          {!error && payload && <Body payload={payload} what={what} />}

          {fetchedAt && !error && (
            <div style={{ fontSize: FS.dense, color: 'var(--muted)' }}>
              Read at {fetchedAt}. Nothing refreshes on its own.
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Body({ payload, what }) {
  const { kind } = payload;

  if (kind === 'profile') {
    const r = payload.row;
    return (
      <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 12px', margin: 0, fontSize: FS.dense }}>
        {[['Client ID', r.userId], ['Name', r.name], ['Email', r.email], ['Broker', r.broker],
          ['Type', r.userType], ['Exchanges', r.exchanges], ['Products', r.products], ['Order types', r.orderTypes]]
          .filter(([, v]) => v).map(([k, v]) => (
            <React.Fragment key={k}>
              <dt style={{ color: 'var(--muted)' }}>{k}</dt>
              <dd style={{ margin: 0, color: 'var(--text)' }}>{v}</dd>
            </React.Fragment>
          ))}
      </dl>
    );
  }

  if (kind === 'funds') {
    if (payload.rows.length === 0) return <Empty what={what} />;
    return (
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead><tr>
          <Head>SEGMENT</Head><Head align="right">NET</Head><Head align="right">CASH</Head>
          <Head align="right">USED</Head><Head align="right">M2M</Head>
        </tr></thead>
        <tbody>
          {payload.rows.map((f) => (
            <tr key={f.segment}>
              <Cell>{f.segment}{f.enabled ? '' : ' (not enabled)'}</Cell>
              <Cell align="right">{rupees(f.net)}</Cell>
              <Cell align="right">{rupees(f.cash)}</Cell>
              <Cell align="right">{rupees(f.used)}</Cell>
              <Cell align="right" color={TONE[tone(f.m2mUnrealised)]}>{rupees(f.m2mUnrealised)}</Cell>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'holdings') {
    if (payload.rows.length === 0) return <Empty what={what} />;
    const t = payload.totals;
    return (
      <>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead><tr>
            <Head>SYMBOL</Head><Head align="right">QTY</Head><Head align="right">AVG</Head>
            <Head align="right">LTP</Head><Head align="right">VALUE</Head><Head align="right">P&amp;L</Head><Head align="right">%</Head>
          </tr></thead>
          <tbody>
            {payload.rows.map((h) => (
              <tr key={`${h.exchange}:${h.symbol}`}>
                <Cell>{h.symbol}</Cell>
                <Cell align="right">{h.qty}</Cell>
                <Cell align="right">{rupees(h.avg)}</Cell>
                <Cell align="right">{rupees(h.ltp)}</Cell>
                <Cell align="right">{rupees(h.value)}</Cell>
                <Cell align="right" color={TONE[tone(h.pnl)]}>{rupees(h.pnl)}</Cell>
                <Cell align="right" color={TONE[tone(h.pnlPct)]}>{pct(h.pnlPct)}</Cell>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ fontSize: FS.dense, color: 'var(--muted)' }}>
          Invested {rupees(t.invested)} · Value {rupees(t.value)} ·{' '}
          <span style={{ color: TONE[tone(t.pnl)] }}>P&amp;L {rupees(t.pnl)} ({pct(t.pnlPct)})</span>
          {/* Said rather than hidden: a total over a subset is not a total. */}
          {t.skipped > 0 && ` · ${t.skipped} row(s) had no price and are not in the total`}
        </div>
      </>
    );
  }

  if (kind === 'positions') {
    if (payload.rows.length === 0) return <Empty what={what} />;
    return (
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead><tr>
          <Head>SYMBOL</Head><Head>PRODUCT</Head><Head align="right">QTY</Head>
          <Head align="right">AVG</Head><Head align="right">LTP</Head><Head align="right">P&amp;L</Head>
        </tr></thead>
        <tbody>
          {payload.rows.map((p, i) => (
            <tr key={`${p.exchange}:${p.symbol}:${p.product}:${i}`}>
              <Cell>{p.symbol}</Cell><Cell>{p.product}</Cell>
              <Cell align="right">{p.qty}</Cell>
              <Cell align="right">{rupees(p.avg)}</Cell>
              <Cell align="right">{rupees(p.ltp)}</Cell>
              <Cell align="right" color={TONE[tone(p.pnl)]}>{rupees(p.pnl)}</Cell>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'orders') {
    if (payload.rows.length === 0) return <Empty what={what} />;
    return (
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead><tr>
          <Head>TIME</Head><Head>SYMBOL</Head><Head>SIDE</Head><Head>TYPE</Head>
          <Head align="right">QTY</Head><Head align="right">PRICE</Head><Head>STATUS</Head>
        </tr></thead>
        <tbody>
          {payload.rows.map((o) => (
            <tr key={o.orderId}>
              <Cell>{o.time}</Cell><Cell>{o.symbol}</Cell>
              <Cell color={o.side === 'BUY' ? TONE.good : TONE.bad}>{o.side}</Cell>
              <Cell>{o.type}</Cell>
              <Cell align="right">{o.filled}/{o.qty}</Cell>
              <Cell align="right">{rupees(o.avgPrice ?? o.price)}</Cell>
              {/* The vendor's own word, and its message verbatim where there is one. */}
              <Cell title={o.message || undefined}>{o.status}</Cell>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'trades') {
    if (payload.rows.length === 0) return <Empty what={what} />;
    return (
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead><tr>
          <Head>TIME</Head><Head>SYMBOL</Head><Head>SIDE</Head>
          <Head align="right">QTY</Head><Head align="right">PRICE</Head>
        </tr></thead>
        <tbody>
          {payload.rows.map((t) => (
            <tr key={t.tradeId}>
              <Cell>{t.time}</Cell><Cell>{t.symbol}</Cell>
              <Cell color={t.side === 'BUY' ? TONE.good : TONE.bad}>{t.side}</Cell>
              <Cell align="right">{t.qty}</Cell>
              <Cell align="right">{rupees(t.price)}</Cell>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return <Empty what={what} />;
}

const Empty = ({ what }) => (
  <div role="status" style={{ fontSize: FS.denseLg, color: 'var(--muted)', lineHeight: LH.body }}>
    {emptyNote(what)}
  </div>
);
