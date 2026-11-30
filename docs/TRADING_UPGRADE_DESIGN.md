# Order placement and account data — design, and the decisions it needs

Master: *"how about upgrading stockmind to have the capability to place orders and everything like
zerodha trading app / fetching data of the user through the api provided … which can be on/off using
toggle"*

**Nothing in this document is built.** It is the design and the decision table, written before
implementation as the resume protocol requires, because this is the first change that would give Rāma
an **actuator** — something that moves real money.

- **Vendor docs checked:** 2026-11-30 — [Kite orders API](https://kite.trade/docs/connect/v3/orders/)
- **Regulation checked:** SEBI circular `SEBI/HO/MIRSD/MIRSD-PoD/P/CIR/2025/0000013` (4 Feb 2025),
  retail algo framework, broker-mandatory from **1 April 2026**
- **Code measured:** `electron/lib/kiteClient.cjs`, `scripts/verifyKite.cjs`,
  `electron/lib/autonomyStop.cjs`, `electron/lib/refreshScheduler.cjs`

---

## 1. The request is three capabilities, not one

This is the central point. They differ by orders of magnitude in risk, and **one toggle cannot
honestly govern all three.**

| | Capability | Actuator? | Static IP? | SEBI algo? | Risk |
|---|---|---|---|---|---|
| **A** | **Read the user's account** — holdings, positions, order book, trade book, funds/margins, profile | No | No | No | **Low** |
| **B** | **Place/modify/cancel orders when master presses a button** | **Yes** | **Mandatory** | **Yes** | **High, bounded by a human per order** |
| **C** | **Place orders on Rāma's own initiative** from StockMind signals | **Yes** | **Mandatory** | **Yes** | **Highest — a different kind of thing** |

**A is most of what "like the Zerodha trading app" looks like on screen** — your holdings, your P&L,
your positions, your order history — and it needs no actuator at all.

**B and C are not degrees of the same capability.** "I may place an order when you tell me to" and
"I may decide to place orders" are different in kind. Collapsing them into one switch is how a
position-sizing bug becomes an account-sizing event. **They get separate switches, or I do not build
C.**

---

## 2. The blocker that makes B and C impossible today, regardless of code

**Zerodha will refuse API orders from this machine.** Order placement requires a **static IP
registered in the developer console**, effective 1 April 2026, and your connection is dynamic
residential — the thing a home ISP changes on every reconnect.

This is not a code problem and I cannot solve it:

| Option | Reality |
|---|---|
| Static IP from your ISP | A business add-on in most Indian residential plans. The clean answer. |
| VPS / cloud host | Gives a static IP, but then **Rāma runs on a server**, which is a separate architectural decision — the vault, the passcode and the whole single-machine trust model assume your desk. |
| VPN with a dedicated IP | Shared-IP services are explicitly a problem: brokers tie each IP to one trader, and a shared one can be rejected because another customer already registered it. |

Also: **one IP change per calendar week** by exchange rule, and registering it is a declaration that
the connection is used only by you and your immediate family.

**Consequence for sequencing:** A is buildable now and useful now. B and C are blocked on
infrastructure you have to arrange first. Building B before the static IP exists means shipping a
feature whose only observable behaviour is a rejection from Zerodha.

---

## 3. What C collides with, raised rather than decided

C is autonomous trading. It runs into three standing positions, and **I am not treating this request
as permission to relax any of them** — that is master's to do explicitly.

- **I6 — auto-report, never auto-act.** C is precisely auto-act, with money. This is the most direct
  collision in the project's history: every other feature reports and waits.
- **Section 95 / `verifyKite`** — "Rāma places no orders" is not a preference, it is **two independent
  enforcement layers** with a suite asserting *each one alone* refuses every order path.
- **Section 167.3 D1 — still unanswered.** Whether loyalty outranks a life-safety floor on *action*
  was deferred with the reasoning: *"it costs nothing to answer now, because Rāma has no actuators; it
  costs a great deal to answer after MCP gives it some."* **C is that actuator arriving.** The
  question is now due, and it is cheaper to answer before the first order than after.

**My recommendation on C:** do not build it yet, and not because it is technically hard. Build A, then
B with a human per order, then run **C in paper mode for a full quarter** against real signals and
real prices with no money attached, and compare its paper ledger to what you would have done. If the
paper record is not convincing, the live version was never going to be. StockMind's engine **already
has a ledger** (`/ledger/open`, `/ledger/fill`, `/ledger/close`, `/ledger/positions`,
`/ledger/portfolio`), so paper mode is largely infrastructure that exists.

---

## 4. The toggle, designed properly

A toggle that anything can flip is not a safety control. What the switch must actually be:

### 4.1 Default off, and *off* means unreachable

Off must mean **the order path is refused at the chokepoint**, not that the UI hides a button. Today
`kiteClient.assertAllowed` has two layers: a four-entry `ALLOWED` allowlist and an `ORDER_LIKE`
pattern that refuses anything order-shaped. **The design keeps both.** Order paths move into a
*separate* allowlist consulted **only** when the toggle is on, so the existing claim survives in a
stronger, still-testable form:

> *No order path is reachable while trading is off* — asserted by a suite, with each layer sufficient
> alone, exactly as `verifyKite` does today.

### 4.2 Who may flip it, and what flipping costs

- **Tier 0 only** — master. Not "SuperAdmin-ish"; the lowest tier number in `capabilities.json`.
- **Vault must be unlocked**, and flipping it **re-prompts for the passcode**. A toggle you can flip
  from an already-open session is a toggle an unattended laptop can flip.
- Every flip is **recorded in the timeline** with who, when and the resulting state. A control whose
  history is invisible cannot be audited after a bad day.

### 4.3 The brake outranks the toggle

`autonomyStop.isHalted()` already exists and `refreshScheduler` consults it on every scheduled tick.
**Orders must consult it per order, not at toggle time** — otherwise a halt issued mid-session leaves
an already-enabled path running. Section 201 added the `signed-in` verdict specifically so *any*
signed-in account can reach the brake; that must cover orders too, which means **anyone can stop
trading even if only master can start it.** That asymmetry is deliberate.

### 4.4 Limits that are not casually toggleable away

The toggle is binary; the damage is not. These are part of the design, not configuration to be
discovered later:

| Limit | Why |
|---|---|
| Max value per order, and max total per day | The difference between a bug and a disaster is a number. |
| Max orders per day, and **rate well under 10/second** | 10/s per exchange is the SEBI threshold above which exchange registration and an algo ID are required. Staying an order of magnitude under it keeps us out of that regime by construction. |
| Instrument allowlist | NSE/BSE equity only to begin. No F&O, no commodity. |
| Product restrictions | **Refuse `MTF` and refuse `CO`** — leverage and cover orders turn a sizing error into a margin call. `CNC` and `MIS` only. |
| `order_type` restrictions | **`LIMIT` only at first.** A `MARKET` order with a wrong quantity executes instantly at any price; a `LIMIT` order that is wrong usually just sits there. |
| Market hours only; **no AMO** | An after-market order executes when nobody is watching. |
| Live-run confirmation | For B, the order is shown fully resolved — symbol, side, quantity, price, product, estimated value — and master confirms *that*, not an intention. |

### 4.5 "Placed" is not "executed", and the design must not pretend otherwise

The vendor is explicit: a successful `POST` returns an `order_id` and **does not mean the order was
executed**; status depends on market hours, funds and risk checks. So:

- Placing an order returns **"submitted, status unknown"** — never "done".
- Status is reconciled by polling `GET /orders/:order_id`, because we have **no postback URL** (and
  per the setup doc, shouldn't — it needs a public endpoint Rāma doesn't have).
- **Never retry a placement on a timeout.** A timed-out POST may well have been accepted; retrying is
  how one intended order becomes two real ones. Reconcile against the order book instead.

---

## 5. What A actually involves

The modest, useful, safe part — and the only one I would build without further answers.

**New read paths:** `GET /portfolio/holdings`, `GET /portfolio/positions`, `GET /orders`,
`GET /trades`, `GET /user/margins`, `GET /user/profile`.

**One honest complication:** `ORDER_LIKE` currently refuses `portfolio|positions|holdings|margins` as
well as orders, and `verifyKite` asserts it. So **A is not purely additive** — it narrows a
deliberate guard. The guard was written when "data only" meant *market* data; reading your own account
is still read-only, but the rule as written does not distinguish them. That distinction has to be made
explicitly, with the suite updated to assert the new, narrower claim: **reads of the user's own
account are permitted; anything that mutates is not.**

That is a real weakening of a tripwire and it is why even A needs your word rather than my judgement.

---

## 6. Decisions needed

| # | Question | My recommendation |
|---|---|---|
| **D1** | Build **A** (read-only account data) now? | **Yes.** Genuinely useful, no actuator, and it needs no static IP. |
| **D2** | Accept that A narrows `ORDER_LIKE` to permit own-account **reads**, with the suite re-asserting the narrower claim? | **Yes**, with the mutation/read line drawn in code and tested. |
| **D3** | Do you have, or will you get, a **static IP**? | Required before B or C is worth writing. Until then they are unbuildable, not merely unbuilt. |
| **D4** | Build **B** (orders behind a per-order human confirmation)? | **Yes, after D3**, with every limit in 4.4 in place from the first commit. |
| **D5** | Build **C** (autonomous order placement)? | **Not yet.** Paper mode for a quarter first (§3). |
| **D6** | **Section 167.3 D1** — loyalty versus a life-safety floor on *action* | Answer it **before** C, not after. C is the actuator that made it urgent. |
| **D7** | One toggle or three? | **Three** — A, B, C independently switchable, each default off. One switch for three capabilities is the error in §1. |
| **D8** | `order_type`: `LIMIT` only at first, or `MARKET` too? | **`LIMIT` only.** Revisit after a quarter of real B usage. |

---

## 7. What I will not do without being told twice

- Place a live order as part of testing. Paper mode and a recorded HTTP client only.
- Remove the `verifyKite` order-path assertions. They get **narrowed and re-asserted**, never deleted.
- Enable any of the three toggles by default, or leave one enabled after a test.
- Build C before D5 and D6 are answered in writing.
