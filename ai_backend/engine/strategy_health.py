"""
strategy_health.py - a kept strategy's vital signs, each one measured, never one score (Section 235.4).

Master: "health of strategy, upgrade/upliftment of strategy, operate/modify strategy for better results".
A strategy's health is read the way a doctor reads one: several vital signs, each against its own normal,
each with the number behind it. There is deliberately no single health score. A composite grade built from
accepted validation measures separated lucky backtests from real ones on synthetic data and then showed no
forward relationship on real markets (MinervaScore, arXiv 2608.23808), and claimGate refuses a bare score.

Every vital compares what the strategy did on bars AFTER it was kept with what its backtest promised:
  - edge       forward expectancy after costs against the backtest's;
  - accuracy   forward hit rate against the backtest's;
  - drawdown   the forward worst run against the backtest's;
  - activity   forward trades against what the backtest's own rate implies - a strategy that stops
               trading is often one whose market has changed;
  - freshness  whether it has been measured recently;
  - sample     how many forward trades the reading rests on.

Status, worst first: sick, watch, unread, healthy. Unread is never healthy (N4): under the forward sample a
strategy is "not yet measured", unless a vital that needs no sample (activity, freshness) already says watch.

PROPOSES, NEVER ACTS. A sick strategy gets a proposal (retire it, or evolve again for a descendant that must
pay on newer bars before it joins, Section 233). Retiring is master's act; evolving is his request.

STDLIB ONLY and pure: it reads one book entry and writes nothing.
"""
from __future__ import annotations

from typing import Optional

STATUSES = ("sick", "watch", "unread", "healthy")          # worst first
MIN_FORWARD_TRADES = 10                                   # equals strategy_book.MIN_FORWARD_TRADES; the suite pins it
EDGE_WATCH_FRACTION = 0.5                                 # forward edge under half the backtest's
ACCURACY_WATCH_POINTS = 10.0                              # strategy_rank.LARGE_GAP_POINTS
DRAWDOWN_WATCH = 1.0                                      # forward worst run deeper than the backtest's
DRAWDOWN_SICK = 1.5                                       # half as deep again
ACTIVITY_MIN_EXPECTED = 6                                 # below this the expected count is too small to judge
ACTIVITY_WATCH_FRACTION = 0.5


def _num(x) -> Optional[float]:
    try:
        v = float(x)
        return v if v == v else None
    except (TypeError, ValueError):
        return None


def _vital(vid: str, label: str, verdict: str, why: str, now=None, then=None) -> dict:
    return {"id": vid, "label": label, "verdict": verdict, "why": why, "now": now, "then": then}


def vitals(entry: dict, *, stale: bool = False) -> list:
    """Each vital sign with its verdict (ok, watch, sick, unread) and the numbers behind it."""
    e = entry or {}
    base = e.get("baseline") or {}
    bo = base.get("outOfSample") or {}
    cur = e.get("current") or None
    fv = (cur or {}).get("verdict") or {}
    n = int(_num((cur or {}).get("forwardTrades")) or 0)
    fbars = int(_num((cur or {}).get("forwardBars")) or 0)
    out = []

    # sample
    if cur is None:
        out.append(_vital("sample", "forward sample", "unread", "not yet measured on bars after it was kept", 0, MIN_FORWARD_TRADES))
    elif n < MIN_FORWARD_TRADES:
        out.append(_vital("sample", "forward sample", "unread",
                          f"{n} of the {MIN_FORWARD_TRADES} forward trades needed before it can be judged", n, MIN_FORWARD_TRADES))
    else:
        out.append(_vital("sample", "forward sample", "ok", f"{n} forward trades", n, MIN_FORWARD_TRADES))
    judged = cur is not None and n >= MIN_FORWARD_TRADES

    # edge
    fexp, bexp = _num(fv.get("expectancy_pct")), _num(bo.get("expectancy_pct"))
    if not judged or fexp is None:
        out.append(_vital("edge", "edge after costs", "unread", "needs the forward sample", fexp, bexp))
    elif fexp <= 0:
        out.append(_vital("edge", "edge after costs", "sick",
                          f"does not pay after costs on newer bars: {fexp:+.2f}% a trade"
                          + (f" (backtest {bexp:+.2f}%)" if bexp is not None else ""), fexp, bexp))
    elif bexp is not None and bexp > 0 and fexp < bexp * EDGE_WATCH_FRACTION:
        out.append(_vital("edge", "edge after costs", "watch",
                          f"pays {fexp:+.2f}% a trade, under half the backtest's {bexp:+.2f}%", fexp, bexp))
    else:
        out.append(_vital("edge", "edge after costs", "ok", f"pays {fexp:+.2f}% a trade after costs", fexp, bexp))

    # accuracy
    fhit, bhit = _num(fv.get("win_rate")), _num(bo.get("win_rate"))
    if not judged or fhit is None or bhit is None:
        out.append(_vital("accuracy", "hit rate", "unread", "needs the forward sample and a backtest hit rate", fhit, bhit))
    elif (bhit - fhit) * 100.0 >= ACCURACY_WATCH_POINTS:
        out.append(_vital("accuracy", "hit rate", "watch",
                          f"wins {fhit * 100:.0f}% of trades, {(bhit - fhit) * 100:.0f} points under the backtest's {bhit * 100:.0f}%",
                          fhit, bhit))
    else:
        out.append(_vital("accuracy", "hit rate", "ok", f"wins {fhit * 100:.0f}% (backtest {bhit * 100:.0f}%)", fhit, bhit))

    # drawdown
    fdd, bdd = _num(fv.get("max_drawdown")), _num(bo.get("max_drawdown"))
    if not judged or fdd is None or bdd is None or abs(bdd) == 0:
        out.append(_vital("drawdown", "worst run", "unread", "needs the forward sample and a backtest drawdown", fdd, bdd))
    else:
        ratio = abs(fdd) / abs(bdd)
        verdict = "sick" if ratio > DRAWDOWN_SICK else "watch" if ratio > DRAWDOWN_WATCH else "ok"
        out.append(_vital("drawdown", "worst run", verdict,
                          f"worst forward run is {ratio:.1f}x the backtest's", fdd, bdd))

    # activity: a lower bound, because the backtest's out-of-sample trades are spread over all its bars
    btrades, bbars = _num(bo.get("trades")), _num(base.get("bars"))
    if cur is None or not btrades or not bbars or fbars <= 0:
        out.append(_vital("activity", "trading activity", "unread", "needs forward bars and the backtest's trade rate", n, None))
    else:
        expected = btrades / bbars * fbars
        if expected >= ACTIVITY_MIN_EXPECTED and n < expected * ACTIVITY_WATCH_FRACTION:
            out.append(_vital("activity", "trading activity", "watch",
                              f"made {n} trades in {fbars} bars where its backtest rate gives at least {expected:.0f}: "
                              "the market it was built for may have changed", n, round(expected, 1)))
        else:
            out.append(_vital("activity", "trading activity", "ok",
                              f"{n} trades in {fbars} bars (backtest rate: at least {expected:.0f})", n, round(expected, 1)))

    # freshness
    out.append(_vital("freshness", "last measured", "watch" if stale else "ok",
                      "not measured on the newest bars; refresh it" if stale else "measured on recent bars",
                      (cur or {}).get("measuredOn"), None))
    return out


def status_of(vs: list) -> str:
    verdicts = {v["verdict"] for v in vs}
    if "sick" in verdicts:
        return "sick"
    if "watch" in verdicts:
        return "watch"
    if "unread" in verdicts:
        return "unread"
    return "healthy"


PROPOSALS = {
    "sick": ("Rama proposes retiring it, or evolving again for a descendant; a descendant joins only after it "
             "pays on bars newer than this one (Section 233). Both are your decision."),
    "watch": "Measure it again when newer bars arrive. If it stays on watch, evolve again to look for a stronger descendant.",
    "unread": "Not enough forward evidence yet; it is judged once the forward sample is reached.",
    "healthy": None,
}


def assess(entry: dict, *, stale: bool = False) -> dict:
    """{status, vitals, proposal, basis}. Pure; writes nothing."""
    vs = vitals(entry, stale=stale)
    status = status_of(vs)
    return {"status": status, "vitals": vs, "proposal": PROPOSALS[status],
            "basis": "measured on bars after it was kept, against its own backtest"}
