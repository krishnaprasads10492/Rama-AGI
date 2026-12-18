"""
test_trade_attribution.py - master's real fills, the strategy behind each, and the day against its goal (Section 237)

Planted Kite fills with known outcomes: a long round trip, a short one, a partial close, a fill on each
instrument class, fills that should and should not link to a kept strategy, and days that meet the goal,
hit the loss limit, or fall between. Every charge is checked against costs.order_charges at the fill's
own date, because there is one cost table.

Stdlib only. Run:  python -m tests.test_trade_attribution   (from ai_backend/)
"""
from __future__ import annotations

import json
import pathlib
import sys

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
sys.path.insert(0, str(_HERE))

import costs as C                  # noqa: E402
import trade_attribution as T      # noqa: E402

_pass = 0
_fail = 0


def check(label: str, ok: bool, detail: str = "") -> None:
    global _pass, _fail
    if ok:
        _pass += 1
        print(f"  PASS  {label}")
    else:
        _fail += 1
        print(f"  FAIL  {label}" + (f" - {detail}" if detail else ""))


def kite(tid, side, qty, price, at, sym="INFY", exch="NSE", product="MIS"):
    return {"trade_id": tid, "order_id": f"o{tid}", "tradingsymbol": sym, "exchange": exch, "product": product,
            "transaction_type": side, "quantity": qty, "average_price": price, "fill_timestamp": at}


def fill(*a, **k):
    return T.normalise(kite(*a, **k))


def ch(f):
    return round(C.order_charges(f["instrument"], f["side"], f["price"], f["quantity"], on_date=f["day"])["total"], 2)


print("\ntrade_attribution - real fills, their strategy, and the day's goal\n")

print("--- a Kite trade becomes a fill, or is refused ---")
f1 = fill("1", "BUY", 10, 1500.0, "2026-12-15 09:20:05")
check("the fields are carried and the side is normalised", f1 and f1["side"] == "buy" and f1["quantity"] == 10
      and f1["price"] == 1500.0 and f1["day"] == "2026-12-15" and f1["symbol"] == "INFY", str(f1))
check("a fill with no price, quantity, side or time is refused, not guessed",
      all(T.normalise(dict(kite("x", "BUY", 1, 1.0, "2026-12-15 09:00:00"), **bad)) is None
          for bad in ({"average_price": None}, {"quantity": 0}, {"transaction_type": "HOLD"}, {"fill_timestamp": ""})))
check("MIS on NSE is intraday equity, CNC is delivery",
      fill("a", "BUY", 1, 10.0, "2026-12-15 09:00:00")["instrument"] == C.EQUITY_INTRADAY
      and fill("b", "BUY", 1, 10.0, "2026-12-15 09:00:00", product="CNC")["instrument"] == C.EQUITY_DELIVERY)
check("NFO futures and options are told apart by the symbol",
      fill("c", "BUY", 50, 22000.0, "2026-12-15 09:00:00", sym="NIFTY26DECFUT", exch="NFO", product="NRML")["instrument"] == C.FUTURES
      and fill("d", "BUY", 50, 120.0, "2026-12-15 09:00:00", sym="NIFTY26DEC22000CE", exch="NFO", product="NRML")["instrument"] == C.OPTIONS)

print("--- every fill is priced by the one cost table, at its own date ---")
check("a fill's charges equal costs.order_charges on the fill's date", T.charges_of(f1)["total"] == ch(f1))
old_opt = fill("o1", "SELL", 75, 120.0, "2024-10-15 10:00:00", sym="NIFTY24OCT25000CE", exch="NFO", product="NRML")
today_rate = round(C.order_charges(C.OPTIONS, "sell", 120.0, 75)["total"], 2)
check("an option sold in October 2024 is charged at that month's rates, not today's",
      T.charges_of(old_opt)["total"] == ch(old_opt) and ch(old_opt) != today_rate, f"{T.charges_of(old_opt)} vs today {today_rate}")

print("--- round trips: long, short, partial, open ---")
f2 = fill("2", "SELL", 10, 1530.0, "2026-12-15 14:10:00")
rt = T.round_trips([f2, f1])
t = rt["trips"][0] if rt["trips"] else {}
check("a long round trip is matched in time order, whatever order the fills arrive in",
      len(rt["trips"]) == 1 and t["direction"] == "long" and t["gross"] == 300.0, str(rt))
check("its charges are both fills' charges, and net is gross minus them",
      abs(t["charges"] - (ch(f1) + ch(f2))) < 0.02 and abs(t["net"] - (300.0 - t["charges"])) < 0.01, str(t))
s1, s2 = fill("3", "SELL", 5, 800.0, "2026-12-15 09:30:00", sym="TCS"), fill("4", "BUY", 5, 790.0, "2026-12-15 11:00:00", sym="TCS")
st = T.round_trips([s1, s2])["trips"]
check("a short round trip makes money when the price falls", len(st) == 1 and st[0]["direction"] == "short" and st[0]["gross"] == 50.0, str(st))
p = T.round_trips([fill("5", "BUY", 10, 100.0, "2026-12-15 09:15:00", sym="X"), fill("6", "SELL", 4, 105.0, "2026-12-15 10:00:00", sym="X"),
                   fill("7", "SELL", 6, 95.0, "2026-12-15 11:00:00", sym="X")])
check("a partial close makes two trips, each with its own result",
      [x["gross"] for x in p["trips"]] == [20.0, -30.0] and [x["quantity"] for x in p["trips"]] == [4, 6], str(p["trips"]))
o = T.round_trips([fill("8", "BUY", 10, 100.0, "2026-12-15 09:15:00", sym="Y"), fill("9", "SELL", 4, 101.0, "2026-12-15 10:00:00", sym="Y")])
check("what is still held is reported as open, not as a result", o["open"] == {"Y": 6} and len(o["trips"]) == 1, str(o))

print("--- which strategy a fill belongs to: proposed, never decided (D-b) ---")
FRI, MON = "2026-12-11", "2026-12-14"
S_A = {"id": "A", "symbol": "INFY", "exchange": "NSE", "side": "long", "signal": {"state": "conditions-met", "lastBar": FRI}}
S_B = {"id": "B", "symbol": "INFY", "exchange": "NSE", "side": "long", "signal": {"state": "flat", "lastBar": MON}}
S_C = {"id": "C", "symbol": "TCS", "exchange": "NSE", "side": "short", "signal": {"state": "in-trade", "lastBar": MON}}
mon = fill("10", "BUY", 10, 1500.0, f"{MON} 09:20:00")
pr = T.propose_link(mon, [S_A, S_B, S_C])
check("one rule that fired a session before the fill is proposed, with why",
      pr["strategyId"] == "A" and pr["basis"] == "strong" and "1 session" in pr["why"], str(pr))
check("a weekend is not counted as sessions", T._sessions_between(FRI, MON) == 1)
check("both strategies on the symbol are listed as candidates", sorted(pr["candidates"]) == ["A", "B"])
two = T.propose_link(mon, [S_A, dict(S_A, id="A2")])
check("two rules that both fit are ambiguous: master chooses", two["strategyId"] is None and two["basis"] == "ambiguous"
      and sorted(two["candidates"]) == ["A", "A2"], str(two))
weak = T.propose_link(mon, [S_B])
check("a strategy on the symbol whose rule did not fire is only a weak candidate, not proposed",
      weak["strategyId"] is None and weak["basis"] == "weak" and weak["candidates"] == ["B"], str(weak))
late = T.propose_link(fill("11", "BUY", 1, 1500.0, "2026-12-18 09:20:00"), [S_A])
check("a fill five sessions after the rule fired is not linked to it", late["strategyId"] is None, str(late))
check("no strategy on the symbol: none, and it says so", T.propose_link(fill("12", "BUY", 1, 10.0, f"{MON} 09:00:00", sym="ZZZ"), [S_A])["basis"] == "none")

print("--- a strategy's real record, and the seventh vital ---")
rec = T.strategy_record([f1, f2, s1, s2], {"1": "A", "2": "A", "3": "C"})
check("confirmed fills build each strategy's record; unconfirmed ones are counted apart",
      rec["strategies"]["A"]["trips"] == 1 and rec["unlinkedFills"] == 1, json.dumps(rec)[:200])
check("a strategy holding an unmatched fill shows it as open", rec["strategies"]["C"]["open"] == {"TCS": -5})
check("under five completed real trades the realised vital is not judged",
      T.realised_vital({"trips": 4, "avgNetPct": 2.0}, 1.0)["verdict"] == "unread")
check("real trades that lose after charges are sick", T.realised_vital({"trips": 6, "avgNetPct": -0.2}, 1.0)["verdict"] == "sick")
check("real trades earning under half the backtest are watch", T.realised_vital({"trips": 6, "avgNetPct": 0.3}, 1.0)["verdict"] == "watch")
check("real trades near the backtest are ok", T.realised_vital({"trips": 6, "avgNetPct": 0.8}, 1.0)["verdict"] == "ok")

print("--- the day against the goal and the loss limit (D-a) ---")
D = "2026-12-15"
big = [fill("20", "BUY", 100, 1500.0, f"{D} 09:20:00", sym="R"), fill("21", "SELL", 100, 1530.0, f"{D} 14:00:00", sym="R")]
won = T.day_reading(big, D, capital=500000)
check("a day that clears Rs 2,000 after charges meets the goal", won["status"] == "goal-met" and won["net"] >= 2000, str(won))
check("and the counsel does not invite more risk", "choice, not the plan" in won["counsel"])
lost = T.day_reading([fill("22", "BUY", 100, 1500.0, f"{D} 09:20:00", sym="R"), fill("23", "SELL", 100, 1475.0, f"{D} 14:00:00", sym="R")], D)
check("a day losing Rs 2,000 or more after charges reaches the loss limit", lost["status"] == "loss-limit" and lost["net"] <= -2000, str(lost))
check("and Rama counsels stopping, leaving the decision to master",
      "stopping for the day" in lost["counsel"] and "decision is yours" in lost["counsel"])
mid = T.day_reading([fill("24", "BUY", 10, 1500.0, f"{D} 09:20:00", sym="R"), fill("25", "SELL", 10, 1510.0, f"{D} 14:00:00", sym="R")], D)
check("a day between the two is in progress, and says the shortfall is not a reason to add risk",
      mid["status"] == "in-progress" and "not a reason to add risk" in mid["counsel"], str(mid))
check("a day with no trades says so", T.day_reading(big, "2026-12-16")["status"] == "no-trades")
carry = [fill("26", "BUY", 10, 1500.0, "2026-12-14 15:00:00", sym="R"), fill("27", "SELL", 10, 1520.0, f"{D} 10:00:00", sym="R")]
cr = T.day_reading(carry, D)
check("charges count on the day they are paid: today's charge is the closing fill's alone",
      abs(cr["charges"] - ch(carry[1])) < 0.01 and cr["realised"] == 200.0, str(cr))
check("Rs 2,000 a day on Rs 5 lakh is 100% a year, and the reading says so",
      won["goalImpliesPctPerYear"] == 100.0 and "100.0% a year" in won["goalBasis"])
check("without capital the implied return is said to be unknown", lost["goalImpliesPctPerYear"] is None and "unknown" in lost["goalBasis"])

print("--- the whole request, and the words it never writes ---")
raw = [kite("30", "BUY", 10, 1500.0, f"{MON} 09:20:00"), kite("31", "SELL", 10, 1530.0, f"{MON} 14:00:00"), {"junk": True}]
a = T.assess(raw, strategies=[S_A], links={"31": "A"}, capital=500000)
check("bad Kite rows are counted, not crashed on", a["ok"] and a["fills"] == 2 and a["refusedFills"] == 1)
check("only unconfirmed fills get a proposal", set(a["proposals"]) == {"30"} and a["proposals"]["30"]["strategyId"] == "A")
texts = [x["counsel"] for x in (won, lost, mid, cr)] + [x["goalBasis"] for x in (won, lost)] + \
        [T.propose_link(mon, s)["why"] for s in ([S_A], [S_B], [S_A, dict(S_A, id="Z")], [])] + \
        [T.realised_vital({"trips": 6, "avgNetPct": v}, 1.0)["why"] for v in (-1, 0.3, 0.8)]
check("no sentence it writes says buy, sell or order",
      not any(w in " ".join(texts).lower() for w in ("buy", "sell", "order")), " | ".join(texts)[:200])

print("--- StockMind's Today card: one session, what is still open, and its scope (Section 240) ---")
check("a closed day carries nothing open", won["open"] == {} and T.day_reading(big, "2026-12-16")["open"] == {})
half = T.day_reading([fill("40", "BUY", 10, 1500.0, f"{D} 09:20:00", sym="R"), fill("41", "SELL", 4, 1510.0, f"{D} 11:00:00", sym="R"),
                      fill("42", "SELL", 3, 900.0, f"{D} 12:00:00", sym="Q")], D)
check("a part-closed long and an opening short are both carried as still open, signed",
      half["open"] == {"R": 6, "Q": -3}, str(half["open"]))
check("and only the closed part is realised", half["realised"] == 40.0, str(half))
td = T.today([kite("43", "BUY", 10, 1500.0, f"{D} 09:20:00"), kite("44", "SELL", 10, 1530.0, f"{D} 14:00:00"),
              kite("45", "BUY", 5, 1400.0, "2026-12-14 10:00:00"), {"junk": 1}], day=D, capital=500000)
check("Today reads the named session only: an earlier day's fill is not in its figure",
      td["ok"] and td["day"]["day"] == D and td["day"]["realised"] == 300.0 and td["day"]["open"] == {}
      and td["fills"] == 2 and td["otherDays"] == 1 and td["refusedFills"] == 1, str(td)[:300])
check("Today proposes no strategy and carries no record: linking waits for the trade store",
      "proposals" not in td and "record" not in td)
check("Today states its scope: one session, so a position opened earlier and closed today is not counted",
      td["scope"] == T.SAME_DAY_ONLY and "earlier day" in td["scope"] and "not in this figure" in td["scope"])
check("Today's capital reaches the goal's implied return", td["day"]["goalImpliesPctPerYear"] == 100.0)
check("an empty session reads as no trades, not as a failure", T.today([], day=D)["day"]["status"] == "no-trades")
check("the scope sentence says no buy, sell or order", not any(w in T.SAME_DAY_ONLY.lower() for w in ("buy", "sell", "order")))

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
