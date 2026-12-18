import React, { useCallback, useEffect, useState } from 'react';
import { FS, LH } from '@config/type.js';
import { can } from '@services/accessControl.js';
import { visibleTo, mayWrite, pickKiteAccount } from '../Models/brokerAccountsModel.js';
import KiteConnectBanner from './KiteConnectBanner.jsx';
import {
  sessionDay, whyNoDay, dayRequest, dayView, engineLine, attentionView, strategiesToday,
} from './todayModel.js';

/**
 * TodayPanel — StockMind's TODAY workspace (spec Section 240).
 *
 * At most four cards, each with one act: what needs setting up (only when something does), the day
 * against its goal, the alerts that may be acted on (only when there are any), and the kept strategies.
 * Every sentence and figure is `todayModel.js`'s; the day's arithmetic is the engine's.
 *
 * WHAT IT READS, AND WHEN: once on opening, and again when master presses READ AGAIN or a Zerodha login
 * completes. No timer. Kite's trades and funds are read-only GETs on master's own account; the engine
 * prices them and stores nothing. Nothing here can place anything with a broker.
 */
const inBridge = typeof window !== 'undefined' && !!window.rama?.marketIntel
  && !!window.rama?.kiteSession && !!window.rama?.brokerAccounts;
const TONE = { good: 'var(--green)', warn: 'var(--gold)', bad: 'var(--red)', muted: 'var(--muted)' };
const SEV = { high: 'var(--red)', medium: 'var(--amber)', low: 'var(--muted)' };

function DayMeter({ position, zeroAt, tone }) {
  // From the loss limit (left edge) to the goal (right edge); the tick is where nothing is made or lost.
  const lo = Math.min(position, zeroAt);
  const hi = Math.max(position, zeroAt);
  return (
    <div aria-hidden="true" style={{ position: 'relative', height: '8px', borderRadius: '4px', background: 'var(--border)' }}>
      <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${lo * 100}%`, width: `${(hi - lo) * 100}%`,
        borderRadius: '4px', background: TONE[tone] || 'var(--muted)' }} />
      <div style={{ position: 'absolute', top: '-3px', bottom: '-3px', left: `${zeroAt * 100}%`, width: '2px', background: 'var(--text-dim)' }} />
    </div>
  );
}

export default function TodayPanel({ currentUser, canView, engine, onOpen }) {
  const allowed = visibleTo(can, currentUser) && mayWrite(can, currentUser);
  const [account, setAccount] = useState(null);
  const [day, setDay] = useState(null);
  const [dayBusy, setDayBusy] = useState(false);
  const [book, setBook] = useState(null);
  const [signals, setSignals] = useState({});
  const [bookNote, setBookNote] = useState(null);
  const [alerts, setAlerts] = useState(null);

  const readDay = useCallback(async () => {
    if (!inBridge || !canView || !allowed) return;
    setDayBusy(true);
    const list = await window.rama.brokerAccounts.list();
    const acct = list?.ok === false ? null : pickKiteAccount(list?.data);
    setAccount(acct);
    if (!acct || acct.session?.state !== 'live') { setDay(null); setDayBusy(false); return; }
    const [t, f] = await Promise.all([
      window.rama.kiteSession.account(acct.id, 'trades'),
      window.rama.kiteSession.account(acct.id, 'funds'),
    ]);
    if (!t?.ok) {
      setDay({ ok: false, text: `Kite did not return today's trades: ${t?.error || 'no answer'}.` });
      setDayBusy(false);
      return;
    }
    const req = dayRequest({ trades: t.data, funds: f?.ok ? f.data : null, day: sessionDay() });
    if (!req.ok) { setDay({ ok: false, text: req.reason }); setDayBusy(false); return; }
    const res = await window.rama.marketIntel.tradesDay({ user: currentUser, ...req.body });
    setDay(dayView(res?.ok === false ? res : res?.data));
    setDayBusy(false);
  }, [canView, allowed, currentUser]);

  const readBook = useCallback(async () => {
    if (!inBridge || !canView) return;
    const [b, a] = await Promise.all([
      window.rama.marketIntel.bookList({ user: currentUser, includeRetired: false }),
      window.rama.marketIntel.alerts({ user: currentUser }),
    ]);
    const view = b?.ok === false ? null : b?.data;
    setBookNote(b?.ok === false ? (b.error || 'The strategy book could not be read.') : view?.ok === false ? view.reason : null);
    setBook(view && view.ok !== false ? view : null);
    setAlerts(a?.ok === false ? null : a?.data || null);
    // What each kept rule says reads bars, so it lands after the book rather than holding it back.
    const sg = await window.rama.marketIntel.bookSignals({ user: currentUser });
    const map = {};
    for (const s of (sg?.data?.signals || [])) map[s.id] = s;
    setSignals(map);
  }, [canView, currentUser]);

  useEffect(() => { readDay(); readBook(); }, [readDay, readBook]);

  if (!inBridge) {
    return <div style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>TODAY needs the Rāma desktop app.</div>;
  }

  const noDay = whyNoDay({ allowed, inBridge, account, canView });
  const eng = engineLine(engine);
  const attention = attentionView(alerts);
  const kept = strategiesToday(book, signals);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '980px' }}>
      <KiteConnectBanner currentUser={currentUser} onLive={readDay} />
      {eng && (
        <div role="status" className="hud-card" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center',
          gap: '10px', flexWrap: 'wrap', borderLeft: '2px solid var(--red)' }}>
          <span style={{ fontSize: FS.denseLg, color: 'var(--text)', lineHeight: LH.body, flex: 1 }}>{eng.text}</span>
          <button type="button" className="btn btn-sm" onClick={() => onOpen('setup')}>{eng.actionLabel}</button>
        </div>
      )}

      {/* ── The day against its goal ─────────────────────────────────────── */}
      <div className="hud-card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div className="section-label">THE DAY</div>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn btn-sm" disabled={dayBusy || !!noDay} onClick={readDay}>
            {dayBusy ? 'Reading…' : 'READ AGAIN'}
          </button>
        </div>
        {noDay && <div style={{ fontSize: FS.denseLg, color: 'var(--muted)', lineHeight: LH.body }}>{noDay}</div>}
        {!noDay && !day && <div style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>Reading today&rsquo;s trades…</div>}
        {!noDay && day && day.ok === false && (
          <div style={{ fontSize: FS.denseLg, color: 'var(--amber)', lineHeight: LH.body }}>{day.text}</div>
        )}
        {!noDay && day && day.ok && (
          <>
            <div style={{ fontSize: FS.read, color: 'var(--text)', lineHeight: LH.read }}>{day.headline}</div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '12px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: FS.display, fontWeight: 700, lineHeight: LH.display, color: TONE[day.tone] }}>{day.net}</span>
              <span style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>net after charges</span>
            </div>
            {day.position !== null && <DayMeter position={day.position} zeroAt={day.zeroAt} tone={day.tone} />}
            {day.goalLine && <div style={{ fontSize: FS.dense, color: 'var(--muted)' }}>{day.goalLine}</div>}
            {day.figures && <div style={{ fontSize: FS.denseLg, color: 'var(--text-dim)' }}>{day.figures}</div>}
            {day.openLine && <div style={{ fontSize: FS.denseLg, color: 'var(--amber)', lineHeight: LH.body }}>{day.openLine}</div>}
            {day.details.length > 0 && (
              <details>
                <summary style={{ cursor: 'pointer', fontSize: FS.dense, color: 'var(--muted)' }}>how this is read</summary>
                <ul style={{ margin: '6px 0 0', paddingLeft: '18px', fontSize: FS.dense, color: 'var(--text-dim)', lineHeight: LH.body }}>
                  {day.details.map((t) => <li key={t}>{t}</li>)}
                </ul>
              </details>
            )}
          </>
        )}
      </div>

      {/* ── What may be acted on, only when there is something ─────────────── */}
      {attention && (
        <div className="hud-card" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div className="section-label">{attention.title}</div>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn btn-sm" onClick={() => onOpen('trades')}>OPEN TRADES</button>
          </div>
          {attention.rows.map((a) => (
            <div key={a.key} style={{ borderLeft: `3px solid ${SEV[a.severity] || 'var(--border)'}`, paddingLeft: '10px',
              fontSize: FS.denseLg, lineHeight: LH.body }}>
              <span style={{ fontWeight: 700, color: SEV[a.severity] || 'var(--muted)' }}>{a.action}</span>{' '}
              <span style={{ color: 'var(--text)' }}>{a.text}</span>
            </div>
          ))}
          {attention.more && <div style={{ fontSize: FS.dense, color: 'var(--muted)' }}>{attention.more}</div>}
        </div>
      )}

      {/* ── The kept strategies: health first, then what each rule says now ─── */}
      <div className="hud-card" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div className="section-label">YOUR KEPT STRATEGIES</div>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn btn-sm" onClick={() => onOpen('strategies')}>OPEN STRATEGIES</button>
        </div>
        {bookNote
          ? <div style={{ fontSize: FS.denseLg, color: 'var(--muted)' }}>{bookNote}</div>
          : <div style={{ fontSize: FS.denseLg, color: 'var(--text-dim)' }}>{kept.summary}</div>}
        {kept.rows.map((r) => (
          <div key={r.id} style={{ display: 'flex', flexDirection: 'column', gap: '2px', paddingTop: '6px',
            borderTop: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap', fontSize: FS.denseLg }}>
              <span style={{ fontWeight: 600, color: 'var(--text)' }}>{r.name}</span>
              <span style={{ color: 'var(--muted)' }}>{r.where}</span>
              <span style={{ flex: 1 }} />
              <span style={{ fontSize: FS.chip, fontWeight: 700, letterSpacing: '0.06em', color: TONE[r.healthTone] || 'var(--muted)' }}>{r.health}</span>
              <span style={{ fontSize: FS.chip, letterSpacing: '0.06em', color: 'var(--text-dim)' }}>{r.says}</span>
            </div>
            <div style={{ fontSize: FS.dense, color: r.stale ? 'var(--amber)' : 'var(--muted)', lineHeight: LH.body }}>{r.saysText}</div>
            {r.why && <div style={{ fontSize: FS.dense, color: 'var(--gold)', lineHeight: LH.body }}>{r.why}</div>}
          </div>
        ))}
        {kept.more && <div style={{ fontSize: FS.dense, color: 'var(--muted)' }}>{kept.more}</div>}
      </div>
    </div>
  );
}
