/**
 * kiteBannerModel.js — the Zerodha connection in one sentence, and the one act that fixes it (Section 240).
 *
 * The login used to live only under Models → Brokers, where master did not find it (238.4). Two places
 * now say where it stands:
 *   - TODAY carries it as a banner, shown only when something needs doing and gone once a session is
 *     live. Sessions end at 6 AM IST, so it comes back each trading morning by itself.
 *   - SETUP always shows it, including the live state, because that is where master goes to check.
 * Every state has an act that works: log in here, or open Models → Brokers to add the Kite app once.
 *
 * PURE: an account summary in, a view out. The component lays it out and performs the act.
 */
import { sessionStatus } from '../Models/brokerAccountsModel.js';

/** Where the Kite app's key and secret are added. Models reads `state.tab` on arrival. */
export const BROKERS_ROUTE = Object.freeze({ path: '/models', state: Object.freeze({ tab: 'brokers' }) });

/**
 * @param {object|null} account `pickKiteAccount(...)` of the broker-accounts snapshot, or null
 * @param {boolean} allowed whether this user may log in (brokers.accounts.view and .write)
 * @returns {null | {state: string, tone: string, text: string, action: 'login'|'setup'|null, actionLabel: string|null}}
 */
export function kiteStatus(account, allowed) {
  if (!allowed) return null;
  if (!account || typeof account !== 'object') {
    return { state: 'no-account', tone: 'muted', action: 'setup', actionLabel: 'OPEN BROKERS',
      text: 'Zerodha is not connected. Add your Kite Connect app (API key and secret) once in Models → Brokers; after that, logging in happens here.' };
  }
  if (!account.hasSecret) {
    return { state: 'no-secret', tone: 'warn', action: 'setup', actionLabel: 'OPEN BROKERS',
      text: 'Your Kite app needs its API secret before it can log in. Add it in Models → Brokers.' };
  }
  const s = sessionStatus(account);
  if (s.state === 'live') return { state: 'live', tone: 'good', action: null, actionLabel: null, text: `Zerodha: ${s.text}` };
  return { state: s.state, tone: s.state === 'expired' ? 'warn' : 'muted', action: 'login', actionLabel: 'LOG IN TO KITE',
    text: s.state === 'expired'
      ? 'The Zerodha session ended (sessions last until 6 AM IST). Log in to bring back live prices and your account.'
      : 'Not logged in to Zerodha. Log in to see live prices, your funds and your trades.' };
}

/** The TODAY banner: the same view, or nothing while a session is live. */
export function kiteBanner(account, allowed) {
  const v = kiteStatus(account, allowed);
  return v && v.state !== 'live' ? v : null;
}
