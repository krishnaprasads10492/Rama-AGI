"""
test_strategy_health.py - are a kept strategy's vital signs read honestly? (Section 235.4)

Each vital is driven with a planted entry whose truth is known: an edge that turned negative, an edge
that halved, a hit rate that fell, a drawdown that deepened, a strategy that stopped trading, and one
too new to judge. Then the book's own refresh is shown to journal a change of health, and the book view
to carry each strategy's health and its last journal events.

Stdlib only. Run:  python -m tests.test_strategy_health   (from ai_backend/)
"""
from __future__ import annotations

import json
import pathlib
import shutil
import sys
import tempfile

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
sys.path.insert(0, str(_HERE))

import strategy_book as B          # noqa: E402
import strategy_health as H        # noqa: E402
import strategy_journal as J       # noqa: E402
import strategy_rank as R          # noqa: E402
import strategy_service as SV      # noqa: E402
import strategy_spec as SS         # noqa: E402
import strategy_library as LIB     # noqa: E402
import synthetic_bars as SB        # noqa: E402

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


def entry(fwd=None, *, base_exp=1.0, base_hit=0.55, base_dd=10.0, base_trades=80, base_bars=1000,
          n=20, fbars=250) -> dict:
    cur = None
    if fwd is not None:
        cur = {"measuredOn": "2026-12-14T00:00:00+00:00", "forwardTrades": n, "forwardBars": fbars,
               "verdict": {"expectancy_pct": fwd.get("exp", 0.9), "win_rate": fwd.get("hit", 0.54),
                           "max_drawdown": fwd.get("dd", 8.0), "trades": n}}
    return {"id": "s1", "name": "S1", "status": "watch", "current": cur,
            "baseline": {"bars": base_bars, "outOfSample": {"expectancy_pct": base_exp, "win_rate": base_hit,
                                                            "max_drawdown": base_dd, "trades": base_trades}}}


def v(h: dict, vid: str) -> dict:
    return next(x for x in h["vitals"] if x["id"] == vid)


print("\nstrategy_health - vital signs, each measured, never one score\n")

print("--- the constants agree with the modules they mirror ---")
check("the forward sample equals the book's", H.MIN_FORWARD_TRADES == B.MIN_FORWARD_TRADES)
check("the accuracy gap equals the ranking's large-gap line", H.ACCURACY_WATCH_POINTS == R.LARGE_GAP_POINTS)

print("--- a strategy behaving like its backtest is healthy ---")
ok = H.assess(entry({"exp": 0.9, "hit": 0.54, "dd": 8.0}))
check("every vital is ok and the status is healthy", ok["status"] == "healthy"
      and all(x["verdict"] == "ok" for x in ok["vitals"]), json.dumps([(x["id"], x["verdict"]) for x in ok["vitals"]]))
check("a healthy strategy carries no proposal", ok["proposal"] is None)
check("there is no single score anywhere in the reading",
      not any(k in json.dumps(ok).lower() for k in ('"score"', '"grade"', '"health_score"', '"composite')))

print("--- each vital fires on its own planted case ---")
neg = H.assess(entry({"exp": -0.4}))
check("an edge that does not pay after costs is sick, with both numbers",
      v(neg, "edge")["verdict"] == "sick" and "-0.40%" in v(neg, "edge")["why"] and "+1.00%" in v(neg, "edge")["why"]
      and neg["status"] == "sick", v(neg, "edge")["why"])
half = H.assess(entry({"exp": 0.45}))
check("an edge under half the backtest's is watch", v(half, "edge")["verdict"] == "watch" and half["status"] == "watch")
check("exactly half is not yet watch (the boundary)", v(H.assess(entry({"exp": 0.5})), "edge")["verdict"] == "ok")
hit = H.assess(entry({"hit": 0.44}))
check("a hit rate 11 points under the backtest's is watch", v(hit, "accuracy")["verdict"] == "watch", v(hit, "accuracy")["why"])
check("9 points under is not", v(H.assess(entry({"hit": 0.46})), "accuracy")["verdict"] == "ok")
dd = H.assess(entry({"dd": 16.0}))
check("a forward worst run 1.6x the backtest's is sick", v(dd, "drawdown")["verdict"] == "sick" and dd["status"] == "sick")
check("1.2x is watch", v(H.assess(entry({"dd": 12.0})), "drawdown")["verdict"] == "watch")
check("a drawdown sign convention does not change the reading",
      v(H.assess(entry({"dd": -16.0}, base_dd=-10.0)), "drawdown")["verdict"] == "sick")
quiet = H.assess(entry({"exp": 0.9}, n=3, fbars=250))
check("a strategy that stopped trading is watch even before the forward sample is reached",
      v(quiet, "activity")["verdict"] == "watch" and quiet["status"] == "watch"
      and "may have changed" in v(quiet, "activity")["why"], v(quiet, "activity")["why"])
check("few trades over few bars is not flagged: the expected count is too small to judge",
      v(H.assess(entry({"exp": 0.9}, n=1, fbars=40)), "activity")["verdict"] == "ok")
check("a stale strategy is watch on freshness", v(H.assess(entry({"exp": 0.9}), stale=True), "freshness")["verdict"] == "watch")

print("--- unread is never healthy (N4) ---")
new = H.assess(entry(None))
check("a strategy never measured forward is unread, not healthy", new["status"] == "unread", new["status"])
young = H.assess(entry({"exp": 2.0}, n=4, fbars=40))
check("under 10 forward trades the edge is not judged, however good it looks",
      v(young, "edge")["verdict"] == "unread" and young["status"] == "unread", young["status"])
check("and the sample vital says how many more are needed", "4 of the 10" in v(young, "sample")["why"])
check("the order of statuses is sick, watch, unread, healthy", H.STATUSES == ("sick", "watch", "unread", "healthy"))
check("a vital outside the known verdicts never makes a strategy healthy",
      H.status_of([{"verdict": "ok"}, {"verdict": "unread"}]) == "unread")

print("--- proposals, never acts, and never order language ---")
check("a sick strategy is proposed for retirement or a descendant, as master's decision",
      "retiring" in neg["proposal"] and "descendant" in neg["proposal"] and "your decision" in neg["proposal"])
blob = json.dumps([H.assess(entry(x)) for x in (None, {"exp": -1}, {"exp": 0.3}, {"dd": 30}, {"hit": 0.2})]).lower()
check("no buy, sell or order language in any reading",
      not any(w in blob for w in ('"buy', ' buy ', 'sell', 'order', 'place ')), blob[:120])

# ─── the book journals a change of health; the view carries health and recent events ─────────────
ROOT = tempfile.mkdtemp(prefix="rama-health-")
try:
    print("--- refresh journals a change of health, with the vitals that moved it ---")
    bars = SB.trend_series(1500, seed=1)
    spec = SS.validate_spec(LIB.build("bollinger_reversion", symbol="TEST", interval="1d", capital=200000,
                                      risk_pct=1.0, include_sweep=False))["spec"]
    kept = B.upsert_from_evolution(ROOT, {"id": "BR", "template": "BR", "name": "BR", "verdictClass": "unproven",
                                          "stored": spec, "measurement": {"trades": 40, "hitRate": 0.6,
                                                                          "expectancyPct": 0.5, "maxDrawdown": 6.0}},
                                   symbol="TEST", exchange="NSE", interval="1d", bars=1500, last_bar=bars[300]["date"])
    cost, _ = SV.cost_for(spec, bars)
    res = B.refresh(ROOT, kept["id"], bars, cost)
    check("the refresh reports the strategy's health", res.get("health") == "sick", str(res))
    hc = [e for e in J.read(ROOT, kept["id"])[0] if e["kind"] == "health-changed"]
    check("a change of health is journalled: unread -> sick", len(hc) == 1
          and hc[0]["changes"] == [{"field": "health", "from": "unread", "to": "sick"}], str(hc))
    check("with the reason: which vital, and why", bool(hc) and "edge after costs: does not pay after costs" in hc[0]["reason"]["text"],
          hc[0]["reason"]["text"] if hc else None)
    B.refresh(ROOT, kept["id"], bars, cost)
    check("the same health again journals nothing", len([e for e in J.read(ROOT, kept["id"])[0] if e["kind"] == "health-changed"]) == 1)

    print("--- the book view carries each strategy's health and its recent journal ---")
    view = SV.book_view(ROOT)
    row = view["strategies"][0]
    check("each row carries its health with vitals", row["health"]["status"] == "sick" and len(row["health"]["vitals"]) == 6)
    check("and its most recent journal events, newest first, at most 5",
          0 < len(row["recent"]) <= SV.RECENT_EVENTS and row["recent"][0]["at"] >= row["recent"][-1]["at"]
          and {e["kind"] for e in row["recent"]} >= {"health-changed", "declined"}, str([e["kind"] for e in row["recent"]]))
    check("the view reports unreadable journal lines (none here)", view["journalUnreadable"] == 0)
finally:
    shutil.rmtree(ROOT, ignore_errors=True)

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
