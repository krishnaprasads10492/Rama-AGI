# Zerodha Kite Connect — setup for Rāma

What to put in Zerodha's **Create a new app** form, what to leave empty, and why. Written against the
vendor's documentation and against Rāma's own code, both checked on the date below.

- **Vendor pages checked:** 2026-11-30
- **Code checked:** `electron/lib/kiteClient.cjs`, `electron/ipc/kiteSession.cjs`,
  `src/pages/Models/brokerAccountsModel.js`, `server/index.cjs`
- **Spec sections:** 156 (the enforced path allowlist), 206 (REST vs WebSocket, the plan split, the
  static IP answer)

---

## 1. Which plan — **Connect**, and it is the only one that works

The form offers three types. Two of them cannot serve Rāma at all:

| Type | Cost | Verdict |
|---|---|---|
| **Connect** | paid (the form shows *500 credits for 30 days*) | **Choose this.** Includes historical chart data and live quotes/ticks. |
| Personal | free | **Unusable.** The form itself says *no historical chart data APIs* and *no live market quotes and WebSockets*. |
| Publisher | free | **Unusable.** *No API access* — it is HTML/JS order buttons only. |

StockMind predicts from **historical OHLCV candles** plus the occasional last-traded price. Historical
candles are exactly what the free Personal plan withholds, so the paid plan is not a preference here,
it is the requirement.

Per [Zerodha's signup page](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/how-do-i-sign-up-for-kite-connect),
Connect is **₹500 per month per API key** and includes live **and** historical market data at no extra
charge. **There is no separate "historical data" add-on any more** — that was the older ₹2,000 + ₹2,000
structure. From November 2026 the vendor also states that generating ₹500 or more in brokerage in a
calendar month earns 500 Developer Credits, which covers the next month's renewal.

> **Worth knowing, not hiding:** the paid plan necessarily grants **order permissions Rāma will never
> use.** The credential is broader than the use, by the vendor's design. Rāma declines the extra reach
> structurally rather than by configuration — no order path is declared in `kiteClient.cjs`, and
> `scripts/verifyKite.cjs` fails if one ever appears. This is also why `brokerConnectors.cjs` prefers
> Dhan where a choice exists: Dhan issues a data-only token, and a key that *cannot* place an order
> beats a promise not to.

---

## 2. The form, field by field

| Field | Value | Notes |
|---|---|---|
| **Type** \* | `Connect` | Section 1 above. |
| **App name** \* | `Rama` | Shown to you on Zerodha's own login page every time you sign in, so pick something you recognise. |
| **Zerodha Client ID** \* | your trading account ID | The `AB1234`-shaped ID you log in to Kite with. |
| **App icon** | *skip* | Optional, cosmetic. |
| **Redirect URL** \* | `https://127.0.0.1:8000/rama-kite` | **https, always** — Section 3. |
| **Postback URL** | **leave empty** | Section 4. |
| **Description** \* | text in Section 5 | Mandatory free text. |

Also required once, before the app exists: **TOTP two-factor sign-in must be enabled** on the Zerodha
account, and you need a developer account at `developers.kite.trade/signup` with the paid plan active.

---

## 3. Redirect URL — why a dead address is the right answer

**Rāma has no callback listener, and does not need one.** Verified in the code:
`kiteClient.parseRedirect()` **never looks at the host**. It takes the string you paste, pulls
`request_token` and `state` out of the query string, validates their shape, and ignores everything
else. There is no HTTP route anywhere in the project that receives a Kite redirect.

So the redirect URL exists for one purpose: **to be a page you can read the address off.** Nothing
listening there is a feature — the browser shows a connection-error page, the full URL *including your
`request_token`* stays in the address bar, and you copy it into Rāma.

### Do not use a port Rāma occupies

If the redirect landed on something that answers, that something could consume or rewrite the URL and
the token would be lost. These are taken:

| Port | Used by |
|---|---|
| `4097` | Rāma's local Express server (`server/index.cjs`, bound to `127.0.0.1`) |
| `8001` | the StockMind Python engine |
| `5173` | the Vite dev server |

**`8000` is free**, and is the port in the vendor's own example for local testing — though their
example writes it as `http`, and we register `https` (see below). The path segment (`/rama-kite`) is
arbitrary and only makes the address recognisable in your browser history.

### The protocol is https, always

**Use `https://`, not `http://`** — the form prefills `https://` and that is the correct answer.

It costs nothing here. Nothing is listening on the port either way, so the browser fails to connect
and shows an error page with the full URL still in the address bar, which is the only thing this step
needs. An earlier draft of this document suggested `http://` on the grounds that a dead port makes the
scheme irrelevant. **That reasoning was wrong in the way defaults are usually wrong:** the scheme is
not irrelevant, it is *unexercised*, and a registered redirect is a durable setting that outlives the
reason it was chosen. If anything ever does listen on that address, `http` is already written down.

**The standing rule: every URL Rāma or its operator registers, stores or opens externally is https.**
The single exception is loopback to a process on this machine — `127.0.0.1:8001` for the StockMind
engine, `localhost:11434` for Ollama, `127.0.0.1:4097` for Rāma's own server — which cannot present a
certificate for a local address and is therefore plain HTTP by necessity, not by choice. A registered
redirect URL is **not** in that category: nothing of Rāma's serves it.

---

## 4. Postback URL — leave it empty

Postbacks are **order-update webhooks**: Zerodha pushes JSON to a public URL when an order is
modified or partially filled.

Two reasons to leave it blank:

1. **Rāma places no orders**, so there are no order events to receive.
2. **Rāma has no public endpoint.** Filling this in would advertise an inbound address that does not
   exist, which is worse than leaving it unset.

---

## 5. Description — paste this

```
Personal single-user desktop research tool. Read-only use of market data:
historical OHLCV candles and occasional last-traded-price lookups, used for
local technical analysis and forecasting. No order placement, no modification
or cancellation of orders, and no multi-user or client-facing distribution.
```

It is accurate, which matters more than it being short: it describes exactly the access the app
actually exercises.

---

## 6. IP whitelisting — **you do not need it**

**It is not on the create-app form.** It lives in the developer console under **Profile → IP
Whitelist**, and for Rāma it should stay **empty**.

From [Zerodha's static IP article](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/static-ip):
a static IP is required for **API-based order placement**, effective 1 April 2026, under NSE/SEBI
algorithmic-trading rules — and the **WebSocket market data stream and the other APIs, such as
orderbook and positions, remain reachable from any IP address.**

Rāma only reads market data. So a **dynamic home-broadband address that changes on every reconnect is
fine**, on a desktop or anywhere else. No VPS, no static IP from your ISP, no cloud host.

### Two reasons not to fill it in "just in case"

- **One modification per calendar week**, by exchange rule. A wrong entry costs you a week.
- Updating it is a **declaration that the address is used only by you and your immediate family.**

### The policy, recorded for the day an order path is ever wanted (it is not)

- At least one **primary** IP; up to **two** total, the second optional.
- Family accounts share **one developer account** with separate apps, each listing the relevant client
  IDs.

The Broker accounts panel in Rāma has primary/secondary IP fields. They are a **record**, not a
requirement — worth keeping accurate, never worth worrying about, because nothing Rāma does is refused
without them.

---

## 7. After the app is created — entering the credentials

Zerodha issues an **API key** and an **API secret**.

In Rāma: **Models → Broker accounts → Add account** (SuperAdmin only; the main process refuses
regardless of what the window shows).

| Field | Value |
|---|---|
| Label | anything memorable |
| Broker | `Zerodha Kite Connect` |
| Client ID | your trading ID |
| API key | from the developer console |
| API secret | from the developer console |
| Primary / secondary IP | optional, see Section 6 |

**The secret box is always empty by construction.** It is accepted once, stored encrypted, and never
displayed again — the list shows only *that* a secret is stored. There is no "show secret", by design.

The **Detect IP** button asks a public IP-echo service what address it sees, and says so in its own
tooltip: using it tells that service this machine's address. It is optional.

---

## 8. The daily login

A Kite access token **expires at 06:00 IST the following morning** — a regulatory requirement, not a
Rāma limitation — and also dies if you log in to Kite Web elsewhere. So this is a once-a-trading-day
ritual:

1. **Open Kite login.** Rāma opens Zerodha's page in your system browser, and only after checking the
   hostname is `kite.zerodha.com`. **Rāma never sees your password.**
2. **Log in** with your Zerodha credentials and TOTP. Kite redirects to the URL from Section 3, which
   shows an error page. **That is expected.**
3. **Copy the whole address** from the address bar, paste it into the box, and press **Complete
   login**.

What Rāma does with it: extracts the `request_token`, **checks the `state` nonce it generated** against
what came back, refuses an address belonging to a different login attempt, and exchanges the token
using the SHA-256 checksum of `api_key + request_token + api_secret`. The pending login is single-use
and expires after ten minutes.

The panel then reads **LOGGED IN / SESSION ENDED / NOT LOGGED IN** with the expiry in plain words.

Then **StockMind → Kite fetch** pulls candles at `1m, 3m, 5m, 10m, 15m, 30m, 60m, 1h, 1d` for **NSE and
BSE**, rate-gated below the vendor ceilings (one quote call per second; three historical calls per
second).

And **StockMind → YOUR BOOK** shows your own account, **read only**: funds, holdings, positions, the
day's orders and trades, and your profile (Section 213). Each tab loads when you open it and on
REFRESH; nothing polls. It sits above Rāma's own ledger so the broker's record and Rāma's can be
compared directly.

---

## 9. What this setup cannot do

- **It cannot place, modify or cancel an order.** Not by configuration — because no order path is
  declared, and `verifyKite` fails if one appears.
- **The daily login cannot be automated away.** The token lifetime is a regulatory requirement, and
  automating a password entry is not something Rāma will do.
- **There is no live tick stream.** Rāma uses REST, deliberately: a WebSocket ticker carries no
  history, which is what StockMind actually consumes. See Section 206.2 for the condition under which
  a ticker becomes the right tool (a sub-second live intraday view) and 206.3 for the constraints it
  would inherit.

---

## 10. If something goes wrong

| Symptom | Cause | Fix |
|---|---|---|
| *"The address has no request_token"* | the login did not complete, or the wrong URL was pasted | Copy the address immediately after logging in, the whole thing. |
| *"This address does not belong to the login Rāma started"* | the `state` nonce does not match — a stale or different attempt | Press **Open Kite login** again and use the fresh address. |
| *"That login timed out (10 minutes)"* | the pending login expired | Start the login again. |
| *"Kite refused the login"* | wrong API secret, or the plan is not active | Re-enter the secret; confirm the paid plan is current. |
| Candles return a permission error | the account is on the free **Personal** plan | Switch to **Connect** (Section 1). |
| Session ends overnight every day | correct and expected | Tokens die at 06:00 IST. Log in again. |
| Session ends mid-day | you logged in to Kite Web elsewhere | Log in to Rāma again. |

---

## Sources

- [Kite Connect — user and login flow](https://kite.trade/docs/connect/v3/user/)
- [Kite Connect — WebSocket streaming](https://kite.trade/docs/connect/v3/websocket/)
- [How to sign up for Kite Connect and get an API key](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/how-do-i-sign-up-for-kite-connect)
- [What is a static IP and how to add one to your developer account](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/static-ip)
- [Do I need to pay separately for historical and live market data](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/historical-data-and-live-market-data-payment-plan)

Vendor pricing and policy are **the vendor's claims read on the date at the top of this file**, and
they drift — the same kind of dated claim `brokerConnectors.cjs` records in `docsCheckedAt`.
