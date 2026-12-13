"""
flow.py - the best indicator / parameter / combination for THIS instrument's near flow, distilled (Section 223.13).

Master's directive: the predictor and projector already read history and news; the capability StockMind
must BRING is understanding the FLOW - which indicators, at which parameter values, in which combination,
actually track the near-term flow - and hand master ONE distilled read with the few drivers behind it,
"instead of bringing too much info to master". StockMind searches; master sees the conclusion.

This does exactly two things and reuses everything else:
  - a SIGNAL FACTORY that turns bars into directional votes in [-1, +1] across indicators and parameter
    values, reusing strategy_spec's proven indicator math (no second implementation to drift);
  - a DISTILLER that calls `indicator_attribution.attribute` (the honest search + holdout + trial-count
    judge, Section 172) and reduces its record to a single direction, a strength, a confidence, and at
    most four drivers.

THE TRAP IT MUST AVOID is the same p-hack as candidate generation: search enough indicator/parameter
combinations and one fits by luck. The defence is already built into `attribute` - it judges on a holdout
the search never saw and deflates by the trial count - and this module feeds the trap honestly by
DECLARING its parameter search as `extra_trials`, so choosing these parameterisations is charged to the
deflation. "Max flow prediction" is never allowed to become "max overfit".

STDLIB ONLY (strategy_spec, indicator_attribution, strategy_eval are all stdlib), so it runs and tests on
a machine with no scientific stack - including this one. The projector that would carry this to master
(projection.py) needs numpy, so that wire-in is deferred to an engine-capable machine.
"""

from __future__ import annotations

from typing import Optional

try:                                    # pragma: no cover - import shape, not logic
    from engine import strategy_spec as _ss
    from engine import indicator_attribution as _ia
    from engine import strategy_eval as _se
except Exception:                       # pragma: no cover
    import strategy_spec as _ss
    import indicator_attribution as _ia
    import strategy_eval as _se

DEFAULT_HORIZON = 5                      # "near" flow: the next five bars
MIN_BARS = 80                           # enough to split into a search window and a holdout and still judge
_FLAT_EPS = 0.05                        # a lean this small is flat, not a direction

# The pool: various indicators AND various parameter values. Narrow and theory-driven, not a grid - a
# wider pool only raises the trial count the deflation charges (satya), it does not buy a better answer.
_SMA_PERIODS = (20, 50, 200)
_EMA_PAIRS = ((12, 26), (9, 21), (20, 50))
_RSI_PERIODS = (7, 14, 21)
_BOLLINGER = (20, 2.0)


def _sign(x: float) -> float:
    return 1.0 if x > 0 else (-1.0 if x < 0 else 0.0)


def _clamp(x: float) -> float:
    return max(-1.0, min(1.0, x))


def _closes(bars: list) -> list:
    return [float(b["close"]) for b in bars]


# ─── the signal factory: bars -> directional votes, by indicator and parameter ───────────────────────

def _votes_price_vs_sma(bars: list, period: int) -> list:
    closes = _closes(bars)
    ma = _ss._sma(closes, period)
    return [None if ma[i] is None else _sign(closes[i] - ma[i]) for i in range(len(bars))]


def _votes_ema_trend(bars: list, fast: int, slow: int) -> list:
    closes = _closes(bars)
    f, s = _ss._ema(closes, fast), _ss._ema(closes, slow)
    return [None if (f[i] is None or s[i] is None) else _sign(f[i] - s[i]) for i in range(len(bars))]


def _votes_rsi(bars: list, period: int) -> list:
    r = _ss._rsi(_closes(bars), period)
    return [None if r[i] is None else _clamp((r[i] - 50.0) / 50.0) for i in range(len(bars))]


def _votes_bollinger(bars: list, period: int, mult: float) -> list:
    closes = _closes(bars)
    mid, sd = _ss._sma(closes, period), _ss._stdev(closes, period)
    out = []
    for i in range(len(bars)):
        if mid[i] is None or sd[i] is None or sd[i] <= 0:
            out.append(None)
        else:
            out.append(_clamp((closes[i] - mid[i]) / (mult * sd[i])))
    return out


def build_pool(bars: list) -> dict:
    """
    Every candidate indicator signal for this series, keyed by a legible id.

    @returns {id: {"votes": list, "label": str, "block": str, "params": dict}}
    """
    pool: dict = {}
    for p in _SMA_PERIODS:
        pool[f"price_vs_sma({p})"] = {"votes": _votes_price_vs_sma(bars, p),
                                      "label": f"Price vs {p}-SMA", "block": "price_vs_sma",
                                      "params": {"period": p}}
    for fast, slow in _EMA_PAIRS:
        pool[f"ema_trend({fast},{slow})"] = {"votes": _votes_ema_trend(bars, fast, slow),
                                             "label": f"EMA {fast}/{slow} trend", "block": "ema_cross",
                                             "params": {"fast": fast, "slow": slow}}
    for p in _RSI_PERIODS:
        pool[f"rsi({p})"] = {"votes": _votes_rsi(bars, p),
                             "label": f"RSI {p} lean", "block": "rsi_band", "params": {"period": p}}
    bp, bm = _BOLLINGER
    pool[f"bollinger({bp},{bm})"] = {"votes": _votes_bollinger(bars, bp, bm),
                                     "label": f"Bollinger {bp} position", "block": "bollinger_touch",
                                     "params": {"period": bp, "mult": bm}}
    return pool


def _forward_returns(bars: list, k: int) -> list:
    """The near flow: the k-bar forward return (percent) at each bar it can be computed for."""
    closes = _closes(bars)
    out = []
    for i in range(len(bars) - k):
        c0 = closes[i]
        out.append(((closes[i + k] - c0) / c0) * 100.0 if c0 else 0.0)
    return out


def _strength(lean: float) -> str:
    a = abs(lean)
    if a >= 0.66:
        return "strong"
    if a >= 0.33:
        return "moderate"
    return "weak"


def _confidence_from(verdict: dict) -> str:
    """Confidence in the FLOW READING, from the holdout verdict - not a promise about the future."""
    if not verdict:
        return "none"
    if verdict.get("passed"):
        return "high" if verdict.get("confidence") == "measured" else "medium"
    return "low"


def read(bars: list, *, horizon: int = DEFAULT_HORIZON, cost: Optional["_se.CostModel"] = None,
         seed: int = 0, news: Optional[dict] = None) -> dict:
    """
    Read the near flow for this series: one distilled direction, a confidence, and the few drivers.

    @param bars     OHLCV dicts, oldest first.
    @param horizon  the near-flow look-ahead, in bars.
    @param news     optional {"impact": float in [-1,1], "note": str} - annotated as a LIVE tilt, never
                    mixed into the measured drivers (no backtestable history).
    @returns {ok, direction, strength, lean, horizonBars, confidence, drivers[], trialsCharged,
             verdict{passed, deflated, perBarSharpe}, note, (news)} - DISTILLED, never a pool dump.
    """
    k = max(1, int(horizon))
    out = {"ok": False, "direction": "unknown", "strength": "weak", "lean": 0.0,
           "horizonBars": k, "confidence": "none", "drivers": [], "trialsCharged": 0,
           "verdict": None, "note": ""}
    if not isinstance(bars, list) or len(bars) < MIN_BARS:
        out["note"] = f"need at least {MIN_BARS} bars to split a search window from a holdout; had {len(bars) if isinstance(bars, list) else 0}"
        return out
    if len(bars) <= k + 1:
        out["note"] = "not enough bars beyond the horizon to form a forward return"
        return out

    pool = build_pool(bars)
    meta = {sid: {"label": v["label"], "block": v["block"], "params": v["params"]} for sid, v in pool.items()}
    full_signals = {sid: v["votes"] for sid, v in pool.items()}

    fwd = _forward_returns(bars, k)
    m = len(fwd)
    search_signals = {sid: col[:m] for sid, col in full_signals.items()}

    # The parameter search (which periods/pairs to even offer) is DECLARED, so the deflation is charged
    # for it - choosing these parameterisations is part of the search, not free (Section 172 / 223.13).
    res = _ia.attribute(search_signals, fwd, cost=cost, seed=seed, extra_trials=len(pool))

    measured = bool(res.get("ok") and res.get("selected"))
    if measured:
        ids = res["selected"]
        weights = res.get("weights")
        verdict = res.get("verdict") or {}
        confidence = _confidence_from(verdict)
        importance = res.get("importance") or {}
        drivers = []
        for sid in ids:
            share = (importance.get(sid) or {}).get("share") if importance else None
            drivers.append({"id": sid, "label": meta[sid]["label"], "params": meta[sid]["params"],
                            "share": share})
        out["verdict"] = {"passed": bool(verdict.get("passed")), "deflated": verdict.get("deflated"),
                          "perBarSharpe": res.get("holdout", {}).get("perBarSharpeEqual")}
        out["trialsCharged"] = res.get("trialsCharged", 0)
        note = "the combination that best tracked this flow out of sample; " + (
            "it cleared the deflated-Sharpe gate" if verdict.get("passed")
            else "it did NOT clear the deflated-Sharpe gate, so treat the direction as weak evidence")
    else:
        # Nothing was measurable out of sample. Do NOT invent a signal: report the current consensus of
        # the whole pool, explicitly unproven, so master sees a reading without a false confidence.
        ids = list(full_signals.keys())
        weights = None
        confidence = "none"
        drivers = []
        out["trialsCharged"] = res.get("trialsCharged", res.get("trials", 0)) or 0
        note = ("no indicator combination tracked this flow out of sample; this is only the current "
                "indicator consensus, and it is unproven")

    lean = _ia.blend(full_signals, ids, weights)
    latest = lean[-1] if lean else 0.0
    direction = "up" if latest > _FLAT_EPS else ("down" if latest < -_FLAT_EPS else "flat")

    out.update({"ok": True, "direction": direction, "strength": _strength(latest),
                "lean": round(latest, 4), "confidence": confidence, "drivers": drivers, "note": note})

    if isinstance(news, dict) and news.get("impact") is not None:
        try:
            impact = _clamp(float(news["impact"]))
        except (TypeError, ValueError):
            impact = 0.0
        agrees = (impact > 0 and latest > 0) or (impact < 0 and latest < 0) or (impact == 0)
        out["news"] = {"impact": round(impact, 4), "appliedAs": "live tilt, not backtested",
                       "agreesWithFlow": bool(agrees),
                       "note": news.get("note") or "news has no backtestable history; shown beside the flow, not folded into it"}
    return out
