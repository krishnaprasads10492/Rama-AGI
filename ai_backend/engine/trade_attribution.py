"""
trade_attribution.py - master's real trades, the strategy behind each, and the day against its goal (Section 237).

Master: "recording transactions which are done based on strategy, keep tracking of it", and "A MIN PROFIT
OF 2K after deducting the charges etc should be the goal for the day". Decisions 234.4 D-a to D-d apply:
the loss limit mirrors the goal at Rs 2,000 and only counsels; Rama PROPOSES which strategy a fill belongs
to and master confirms; the records live in Electron's encrypted store; capital comes from Kite funds.

STATELESS ARITHMETIC. The fills arrive with the request and nothing is stored here: the record is kept,
encrypted, by the Electron side. This module turns Kite fills into round trips, prices every fill with
`costs.order_charges` at the rates in force ON ITS DATE (one cost table, Section 115), and reads the day
against the goal. It is stdlib only, like costs.py, so it runs and tests anywhere.

NO TRADE IS SUGGESTED TO REACH A GOAL. A goal not yet met is reported as the distance to it, never as a
reason to add risk: chasing a daily figure after a loss is the post-loss escalation the behaviour monitor
exists to catch (227.4). The words buy, sell and order appear in field values only, because Kite and the
charge table use them; no sentence this module writes contains them.
"""
from __future__ import annotations

import datetime as _dt
from typing import Optional

try:                                    # pragma: no cover - import shape, not logic
    from . import costs as _costs
except Exception:                       # pragma: no cover
    import costs as _costs

DAILY_GOAL_INR = 2000.0                  # D-a / master's directive
DAILY_LOSS_LIMIT_INR = 2000.0            # D-a: the mirror of the goal, master-tunable, counsel only
SESSIONS_PER_YEAR = 250
LINK_WINDOW_SESSIONS = 3                 # a fill within this many sessions of a signal's bar can be its entry
MIN_REALISED_TRIPS = 5                   # below this a strategy's realised record is not judged


def _num(x) -> Optional[float]:
    try:
        v = float(x)
        return v if v == v else None
    except (TypeError, ValueError):
        return None


def instrument_of(fill: dict) -> str:
    """Kite's product and symbol, mapped to the charge table's instrument."""
    sym = str(fill.get("tradingsymbol") or fill.get("symbol") or "").upper()
    exch = str(fill.get("exchange") or "").upper()
    product = str(fill.get("product") or "").upper()
    if exch in ("NFO", "BFO", "MCX", "CDS"):
        return _costs.OPTIONS if sym.endswith(("CE", "PE")) else _costs.FUTURES
    return _costs.EQUITY_INTRADAY if product == "MIS" else _costs.EQUITY_DELIVERY


def normalise(raw: dict) -> Optional[dict]:
    """One Kite trade as a fill. A fill missing its price, quantity, side or time is refused, not guessed."""
    side = str(raw.get("transaction_type") or raw.get("side") or "").lower()
    price = _num(raw.get("average_price", raw.get("price")))
    qty = _num(raw.get("quantity"))
    at = str(raw.get("fill_timestamp") or raw.get("exchange_timestamp") or raw.get("at") or "").strip()
    if side not in ("buy", "sell") or not price or price <= 0 or not qty or qty <= 0 or len(at) < 10:
        return None
    return {"id": str(raw.get("trade_id") or raw.get("id") or ""), "orderId": str(raw.get("order_id") or ""),
            "symbol": str(raw.get("tradingsymbol") or raw.get("symbol") or "").upper(),
            "exchange": str(raw.get("exchange") or "NSE").upper(), "side": side, "price": price, "quantity": qty,
            "at": at, "day": at[:10], "instrument": instrument_of(raw)}


def charges_of(fill: dict) -> dict:
    """Every charge on one fill, at the rates in force on its date."""
    c = _costs.order_charges(fill["instrument"], fill["side"], fill["price"], fill["quantity"], on_date=fill["day"])
    return {"ok": bool(c.get("ok")), "total": round(float(c.get("total") or 0.0), 2) if c.get("ok") else None,
            "reason": c.get("reason")}


# ── Which strategy a fill belongs to: proposed, never decided (D-b) ────────────

def _sessions_between(a: str, b: str) -> Optional[int]:
    try:
        d0, d1 = _dt.date.fromisoformat(a[:10]), _dt.date.fromisoformat(b[:10])
    except ValueError:
        return None
    days, n, step = 0, 0, _dt.timedelta(days=1)
    lo, hi = (d0, d1) if d0 <= d1 else (d1, d0)
    while lo < hi:
        lo += step
        if lo.weekday() < 5:
            n += 1
    return n if d0 <= d1 else -n


def propose_link(fill: dict, strategies: list) -> dict:
    """
    The strategy this fill most likely belongs to, and why; or none, and why not.

    A strategy is a candidate when it trades this symbol on this exchange and its side admits the fill's
    direction. It is a STRONG candidate when its rule said "conditions met" on a bar at most three sessions
    before the fill (an entry), or it is in a trade (an exit). Exactly one strong candidate is proposed;
    two or more are listed as ambiguous, because guessing between them would put a trade on the wrong record.
    """
    cands, strong = [], []
    for s in strategies or []:
        if str(s.get("symbol") or "").upper() != fill["symbol"] or str(s.get("exchange") or "NSE").upper() != fill["exchange"]:
            continue
        side = s.get("side") or "both"
        if side not in ("long", "short", "both"):
            continue
        cands.append(s["id"])
        sig = s.get("signal") or {}
        state, bar = sig.get("state"), str(sig.get("lastBar") or "")
        gap = _sessions_between(bar, fill["day"]) if bar else None
        if state == "conditions-met" and gap is not None and 0 <= gap <= LINK_WINDOW_SESSIONS:
            strong.append((s["id"], f"its rule met its conditions on {bar[:10]}, {gap} session(s) before this fill"))
        elif state == "in-trade":
            strong.append((s["id"], "its rule was in a trade on this symbol"))
    if len(strong) == 1:
        return {"strategyId": strong[0][0], "basis": "strong", "why": strong[0][1], "candidates": cands}
    if len(strong) > 1:
        return {"strategyId": None, "basis": "ambiguous", "why": f"{len(strong)} kept strategies fit this fill; you choose",
                "candidates": [x[0] for x in strong]}
    if cands:
        return {"strategyId": None, "basis": "weak", "why": "a kept strategy trades this symbol, but no rule of its fired near this fill",
                "candidates": cands}
    return {"strategyId": None, "basis": "none", "why": "no kept strategy trades this symbol", "candidates": []}


# ── Round trips and realised results ──────────────────────────────────────────

def round_trips(fills: list) -> dict:
    """
    FIFO round trips per symbol, long or short. Every fill carries its own charges.
    @returns {trips: [...], open: {symbol: signed quantity}, refused: [fill ids that could not be priced]}
    """
    trips, open_lots, refused = [], {}, []
    for f in sorted(fills, key=lambda x: x["at"]):
        ch = charges_of(f)
        if not ch["ok"]:
            refused.append({"id": f["id"], "reason": ch["reason"]})
            continue
        lots = open_lots.setdefault(f["symbol"], [])
        sign = 1 if f["side"] == "buy" else -1
        qty, per_unit_charge = f["quantity"], ch["total"] / f["quantity"]
        while qty > 0 and lots and (lots[0]["sign"] != sign):
            lot = lots[0]
            take = min(qty, lot["qty"])
            gross = (f["price"] - lot["price"]) * take * lot["sign"]
            trips.append({"symbol": f["symbol"], "direction": "long" if lot["sign"] > 0 else "short",
                          "quantity": take, "entry": lot["price"], "exit": f["price"],
                          "opened": lot["at"], "closed": f["at"], "day": f["day"],
                          "gross": round(gross, 2), "charges": round(take * (lot["charge"] + per_unit_charge), 2)})
            trips[-1]["net"] = round(trips[-1]["gross"] - trips[-1]["charges"], 2)
            trips[-1]["netPct"] = round(trips[-1]["net"] / (lot["price"] * take) * 100.0, 4)
            lot["qty"] -= take
            qty -= take
            if lot["qty"] <= 1e-9:
                lots.pop(0)
        if qty > 0:
            lots.append({"sign": sign, "qty": qty, "price": f["price"], "at": f["at"], "charge": per_unit_charge})
    open_qty = {s: round(sum(l["qty"] * l["sign"] for l in ls), 6) for s, ls in open_lots.items() if ls}
    return {"trips": trips, "open": open_qty, "refused": refused}


def strategy_record(fills: list, links: dict) -> dict:
    """Per confirmed strategy: its round trips and realised result after charges. Unlinked fills are counted apart."""
    by: dict = {}
    unlinked = 0
    for f in fills:
        sid = (links or {}).get(f["id"])
        if not sid:
            unlinked += 1
            continue
        by.setdefault(sid, []).append(f)
    out = {}
    for sid, fs in by.items():
        rt = round_trips(fs)
        trips = rt["trips"]
        out[sid] = {"trips": len(trips), "gross": round(sum(t["gross"] for t in trips), 2),
                    "charges": round(sum(t["charges"] for t in trips), 2), "net": round(sum(t["net"] for t in trips), 2),
                    "avgNetPct": round(sum(t["netPct"] for t in trips) / len(trips), 4) if trips else None,
                    "open": rt["open"], "refused": rt["refused"]}
    return {"strategies": out, "unlinkedFills": unlinked}


def realised_vital(record: Optional[dict], backtest_expectancy_pct: Optional[float]) -> dict:
    """The seventh health vital (Section 235.6): what the strategy really made, against what it promised."""
    if not record or (record.get("trips") or 0) < MIN_REALISED_TRIPS or record.get("avgNetPct") is None:
        n = (record or {}).get("trips") or 0
        return {"id": "realised", "label": "your real trades", "verdict": "unread",
                "why": f"{n} of the {MIN_REALISED_TRIPS} completed real trades needed", "now": n, "then": MIN_REALISED_TRIPS}
    got, promised = record["avgNetPct"], _num(backtest_expectancy_pct)
    if got <= 0:
        verdict, why = "sick", f"your real trades on it lost {got:+.2f}% each after charges"
    elif promised is not None and promised > 0 and got < promised * 0.5:
        verdict, why = "watch", f"your real trades made {got:+.2f}% each, under half the backtest's {promised:+.2f}%"
    else:
        verdict, why = "ok", f"your real trades made {got:+.2f}% each after charges"
    return {"id": "realised", "label": "your real trades", "verdict": verdict, "why": why, "now": got, "then": promised}


# ── The day against its goal ──────────────────────────────────────────────────

def day_reading(fills: list, day: str, *, capital: Optional[float] = None, goal: float = DAILY_GOAL_INR,
                loss_limit: float = DAILY_LOSS_LIMIT_INR) -> dict:
    """
    One session: realised result after every charge paid that day, against the goal and the loss limit.

    Charges are counted on the day they are paid, so an opening fill's charges count against the day it
    was made even if the position closes later. That is how a contract note reads.
    """
    todays = [f for f in fills if f["day"] == day]
    open_now: dict = {}
    if not todays:
        status, counsel = "no-trades", "No trades today."
        realised = charges = net = 0.0
    else:
        rt = round_trips([f for f in fills if f["day"] <= day])
        # STILL OPEN IS NOT REALISED (Section 240). A position opened today and not yet closed is
        # carried here so the reading can say what it does not count, rather than read as complete.
        open_now = {s: q for s, q in rt["open"].items() if q}
        realised = round(sum(t["gross"] for t in rt["trips"] if t["day"] == day), 2)
        charges = round(sum((charges_of(f)["total"] or 0.0) for f in todays), 2)
        net = round(realised - charges, 2)
        if net <= -abs(loss_limit):
            status = "loss-limit"
            counsel = (f"The day's loss limit of Rs {abs(loss_limit):,.0f} is reached. Rama counsels stopping for "
                       "the day; the decision is yours.")
        elif net >= goal:
            status = "goal-met"
            counsel = (f"The goal of Rs {goal:,.0f} after charges is met. Taking more risk to pass it is a choice, "
                       "not the plan.")
        else:
            status = "in-progress"
            counsel = (f"Rs {goal - net:,.0f} short of the goal after charges. A goal not yet met is not a reason "
                       "to add risk.")
    cap = _num(capital)
    implied = None
    if cap and cap > 0:
        implied = round(goal * SESSIONS_PER_YEAR / cap * 100.0, 1)
    return {"day": day, "status": status, "realised": realised, "charges": charges, "net": net,
            "goal": goal, "lossLimit": abs(loss_limit), "counsel": counsel, "open": open_now,
            "goalImpliesPctPerYear": implied,
            "goalBasis": (f"Rs {goal:,.0f} a day over {SESSIONS_PER_YEAR} sessions is {implied}% a year on Rs {cap:,.0f}"
                          if implied is not None else "capital not read, so the return the goal implies is unknown")}


def assess(raw_fills: list, *, day: Optional[str] = None, strategies: Optional[list] = None,
           links: Optional[dict] = None, capital: Optional[float] = None,
           goal: float = DAILY_GOAL_INR, loss_limit: float = DAILY_LOSS_LIMIT_INR) -> dict:
    """The whole reading for one request. Stores nothing."""
    fills, refused = [], 0
    for r in raw_fills or []:
        f = normalise(r)
        if f:
            fills.append(f)
        else:
            refused += 1
    d = day or (max(f["day"] for f in fills) if fills else _dt.date.today().isoformat())
    proposals = {f["id"]: propose_link(f, strategies or []) for f in fills if not (links or {}).get(f["id"])}
    return {"ok": True, "fills": len(fills), "refusedFills": refused, "day": day_reading(fills, d, capital=capital,
            goal=goal, loss_limit=loss_limit), "record": strategy_record(fills, links or {}), "proposals": proposals}


SAME_DAY_ONLY = ("Read from Kite's trades for today only. A position opened on an earlier day and closed today "
                 "has no entry here, so its result is not in this figure.")


def today(raw_fills: list, *, day: str, capital: Optional[float] = None) -> dict:
    """
    StockMind's Today card (Section 240): the session against the goal and the loss limit, and nothing else.

    Kite's trades endpoint returns the current session only, so the reading is always of one day and says
    so. No strategy is proposed for a fill here: without the kept record of earlier fills a proposal would
    rest on half the evidence, so linking waits for the trade store (238.6 step 4).
    """
    fills, refused, other_days = [], 0, 0
    for r in raw_fills or []:
        f = normalise(r)
        if f is None:
            refused += 1
        elif f["day"] != day:
            other_days += 1          # counted and left out, so "one session" is true by construction
        else:
            fills.append(f)
    return {"ok": True, "fills": len(fills), "refusedFills": refused, "otherDays": other_days,
            "day": day_reading(fills, day, capital=capital), "scope": SAME_DAY_ONLY}
