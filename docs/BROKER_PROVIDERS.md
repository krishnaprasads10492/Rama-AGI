# Broker providers — what Rāma supports, what it doesn't yet, and why

The three brokers Rāma knows about, compared on the dimensions that decide whether it is safe to
connect them. Written against each vendor's own documentation and against Rāma's code.

- **Vendor pages checked:** 2026-11-30
- **Code measured:** `electron/lib/brokerConnectors.cjs`, `electron/lib/kiteClient.cjs`,
  `src/pages/Models/BrokerAccounts.jsx`, `electron/lib/brokerAccounts.cjs`
- **Spec sections:** 152 (accounts and IPs), 156 (Kite client), 206 (REST vs WebSocket), 212
  (order placement design), 213 (account reads and this audit)

---

## 1. Status, honestly

| Broker | Declared in `brokerConnectors` | Client module | Login in Rāma | Candles in Rāma | Account reads | Add from UI |
|---|---|---|---|---|---|---|
| **Zerodha Kite** | yes | `kiteClient.cjs` | **yes** | **yes** | **yes** (Section 213) | **yes** |
| **DhanHQ** | yes | **none** | no | no | no | **no** |
| **Upstox** | yes | **none** | no | no | no | **no** |

**Only Zerodha is actually connected.** Dhan and Upstox are *declared* — their fields, paths, cost
and provenance are recorded and checked for drift — but no client exists for either, so nothing in
Rāma can log in to them or read from them.

### The screen gap, found by measuring rather than assuming

The main process **accepts** a Dhan or Upstox account: `brokerAccounts.validateAccount` checks the
broker id against `brokerConnectors.ids()`, which returns all three. But **the form cannot create
one.** `src/pages/Models/BrokerAccounts.jsx` has no broker picker, its fields are labelled for Zerodha
("Zerodha client ID"), and `blankDraft` hard-codes `brokerId: 'kite'`.

**That is deliberate, and I have left it that way.** Adding a picker today would let you store Dhan
or Upstox credentials in the vault that **nothing would ever use** — a screen promising a capability
that does not exist, which is the defect this project has paid for more often than any other. The
picker belongs in the same tranche as the client that makes it mean something.

---

## 2. The comparison that matters: what can each credential do?

The question is not which broker is best. It is **how narrow a credential each one can issue**,
because a key that *cannot* place an order beats a promise not to.

| | Zerodha Kite | DhanHQ | Upstox |
|---|---|---|---|
| **Narrowest credential** | none — the only plan with market data also trades | Data API alongside the Trading API | **Analytics Token: read-only by the vendor** |
| **Can that credential place an order?** | **yes** — refused only by Rāma's code | **not established** — see below | **no**, vendor-stated |
| **Token lifetime** | until **06:00 IST** next day | **24 hours** | **1 year** (Analytics); OAuth token to **03:30 IST** next day |
| **Login flow** | browser + paste redirect, **daily** | token generated in Dhan Web | **none** for the Analytics Token |
| **Market data cost** | ₹500/month per key (paid Connect) | ₹499 + taxes/month (Data API) | **free** (Analytics Token) |
| **Static IP for market data** | no | no | no |
| **Static IP for account reads** | no | — | **yes**, vendor-stated |
| **Static IP for orders** | **yes**, mandatory | **yes**, mandatory | **yes**, mandatory |

Sources: [Zerodha signup](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/how-do-i-sign-up-for-kite-connect),
[Zerodha static IP](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/static-ip),
[Dhan subscription plans](https://dhan.co/support/platforms/dhanhq-api/what-are-the-available-api-subscription-plans-and-how-can-i-subscribe-to-them/),
[Dhan token validity](https://dhan.co/support/platforms/dhanhq-api/what-is-the-maximum-validity-of-an-api-access-token-in-dhan-apis/),
[Upstox Analytics Token](https://upstox.com/developer/api-documentation/announcements/analytics-token/),
[Upstox token expiry](https://upstox.com/developer/api-documentation/get-token/),
[Upstox API overview](https://upstox.com/developer/api-documentation/api-overview/).
Content was rephrased for compliance with licensing restrictions.

### What this changes

**Upstox's Analytics Token is the strongest read-only credential of the three**, and the connector
table said the opposite until this audit. `brokerConnectors.cjs` recorded *"No separate data-only key
is recorded. Treat as a full-access credential until verified otherwise"* — written on 2026-10-09,
before the vendor documented the token. It is corrected and re-dated.

Three properties make it unusually good for Rāma specifically:

1. **It cannot trade.** The safety of the Kite integration rests on Rāma's own allowlist and mutation
   guard. With the Analytics Token it rests on **the vendor** as well — two parties enforcing it, not
   one.
2. **No daily ritual.** Kite needs a browser login every trading day because the token dies at
   06:00 IST. An Analytics Token lasts a year and needs no OAuth flow at all.
3. **No static IP for market data**, and free.

The one limit: **portfolio and funds reads need a whitelisted static IP** with Upstox, which Kite does
not require. So Upstox is the better provider for **market data**, and Kite remains the only one that
can show your account from a home connection.

---

## 3. Corrections made to the connector table in this audit

Both were found by reading the vendor page, which is what `docsCheckedAt` exists to prompt.

| Connector | Was | Now |
|---|---|---|
| **kite** `splitNote` | the data subscription is "an add-on" to the key | there is no data-only tier; the paid plan with data also trades, so narrowing happens in `kiteClient.cjs` |
| **kite** `costNote` | ₹500/month "for the data subscription" | ₹500/month per key for the paid plan, live and historical included |
| **upstox** `splitNote` | no data-only key exists; treat as full access | the Analytics Token is read-only, one year, no OAuth; prefer it |
| **upstox** `costNote` | free for API access; data entitlement *not verified* | Analytics Token stated as free |
| **upstox** field label | "Access token" | "Analytics token (read-only, preferred)" |
| **both** `docsCheckedAt` | 2026-10-09 | 2026-11-30 |

**Dhan was not re-dated, and one of its claims is now in doubt.** The ₹499/month Data API and the
24-hour token were consistent with the pages read. But the connector's `splitNote` says *"Dhan issues
the Data API separately from the trading API, so a DATA-ONLY token is possible"* — and Dhan's own
support page describes generating **an** access token in Dhan Web, with **separate tabs** for the
Trading APIs and the Data APIs. That reads as one token reaching both, which would make the claim
wrong. Its subscription page rendered only boilerplate, so I could not settle it.

**I have not changed the Dhan note on a reading I could not confirm**, because replacing one
unverified claim with another is not a correction. It is flagged here instead, and it matters: the
whole reason `brokerConnectors` *preferred* Dhan was that data-only token. If it does not exist, that
preference has no basis — and Upstox's Analytics Token is the one that actually delivers what Dhan
was believed to.

---

## 4. Recommendation: which to build next

**Upstox, with the Analytics Token, for market data.** It is the only provider where the read-only
promise is made by the vendor as well as by Rāma, it removes the daily login, and it costs nothing.
Building it means:

- an `upstoxClient.cjs` with its own allowlist and **no order path** — the same two-layer shape as
  `kiteClient`, asserted by its own suite;
- the broker picker in the Broker accounts form, **in the same tranche**, so the screen and the
  capability arrive together;
- **no account reads** at first — they need a static IP with Upstox, and Kite already serves that.

**Dhan after that, or not at all.** It is paid, its token lasts 24 hours, and nothing it offers
exceeds what Kite and Upstox together already cover.

**This is a recommendation, not a decision.** Building a second broker client is a new outward
channel and a new credential in the vault, and that is master's call.

---

## 5. What Section 213 built for Zerodha, for reference

**StockMind → YOUR BOOK** now shows a read-only **ZERODHA ACCOUNT** panel above Rāma's own ledger,
with six tabs: funds, holdings, positions, orders, trades and profile. It needs a SuperAdmin, a
registered Zerodha account (Models → Broker accounts), and a live Kite session.

- **It reads and cannot change anything.** The refusal is in the main process, not a hidden button:
  `kiteClient`'s mutation guard refuses every non-GET on account paths, and `verifyKite` asserts two
  independent layers each refuse every mutation.
- **Nothing refreshes on its own.** Each tab fetches when selected and on REFRESH; there is no poll.
- **A missing figure shows as a dash, never a zero.** A holding with no price shows no value rather
  than a −100% loss, and a total over a partial set says how many rows it left out.
- **Rāma's ledger and Zerodha's record sit side by side on purpose.** A gap between them is something
  you should be able to see rather than reconcile blind.
