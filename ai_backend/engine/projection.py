"""
The projection cone and the risk ruler (spec Section 78).

A forecast drawn on a chart is the most persuasive object a trading tool can produce, so the
shape matters more than the numbers.

A CONE, NEVER A PATH. A single predicted price line implies Rāma knows the path. It does not know
the path even with a good model, and no model here has cleared the gate — a line would be the
chart-shaped version of the failure Section 76 exists to prevent.

THE WIDTH OF THE CONE IS MEASURED. THE TILT OF ITS CENTRE IS EARNED. That split is the whole
design. Width comes from realised volatility over stored bars, which is a fact. The centre stays
flat unless something measured is entitled to tilt it, and a gate-refused source tilts it by
nothing at all while the payload says so. Since Section 242 (master's P-2) two sources may earn
it: a model that cleared the acceptance gate, or the flow reader's indicator combination when it
cleared the holdout gate — over the bars it was measured on, and no further. How far the cone
reaches, and where its bars sit on the exchange clock, is projection_path.py's (P-1).

THE RISK RULER is the part worth more than the cone. Once ordinary volatility is known:
  - a stop inside one bar's normal range will be hit by noise rather than by being wrong
  - a target inside 1σ of the horizon is a move needing no edge at all
Both are arithmetic over stored bars, so both are actionable today with no model involved.
"""

import datetime as _dt
import logging
import math
from typing import Optional

import numpy as np
import pandas as pd

from . import store
from . import projection_path as _pp

logger = logging.getLogger("stockmind.projection")

# Enough returns for a standard deviation to mean something, without reaching so far back that
# it averages across regimes that no longer exist.
DEFAULT_LOOKBACK = 120
MIN_LOOKBACK = 30

# sqrt(h) growth means a 200-bar cone says only "anything can happen" — true and useless. That holds
# for daily bars, so they keep this ceiling. Intraday the ceiling is two sessions of bars, because the
# projection must reach the close of the next whole session (Section 242, P-1); the rule and its numbers
# live in projection_path.py, stdlib and tested.
MAX_BARS_AHEAD = _pp.BASE_MAX_BARS_AHEAD

# The flow reader (Section 223.13) is judged on this many of the newest stored bars: enough to split a
# search window from a holdout on any interval, few enough that a chart request stays quick.
FLOW_LOOKBACK_BARS = 1500

# A stop closer than this many one-bar sigmas is inside ordinary noise.
STOP_NOISE_SIGMAS = 1.0

# Sigma multiples the cone draws.
BANDS = (1.0, 2.0)


def _now() -> str:
    return _dt.datetime.now().isoformat(timespec="seconds")


def volatility(symbol: str, exchange: str = "NSE", interval: str = "1d",
               lookback: int = DEFAULT_LOOKBACK) -> dict:
    """
    Realised volatility of the stored bars, measured on the interval being projected.

    SIGMA IS MEASURED ON THE SAME INTERVAL. Scaling a daily sigma down to hours by dividing by
    √7 would assume intraday variance is spread evenly across the session, which is false — the
    open and the close carry most of it. Measuring directly makes that a non-issue.

    Both sigma (log returns) and ATR are returned. Sigma is the right input for √h scaling; ATR
    is what a trader reads a stop against. They are allowed to disagree, and the disagreement is
    informative: ATR much larger than sigma means wide intraday ranges that close near the open.
    """
    out = {"symbol": str(symbol or "").upper(), "interval": interval,
           "sigmaPct": None, "sigmaAbs": None, "atrPct": None, "atrAbs": None,
           "lastClose": None, "asOf": None, "rows": 0, "lookback": lookback,
           "ok": False, "reason": None}
    try:
        df = store.load(symbol, exchange, interval)
    except Exception as e:
        out["reason"] = f"could not read stored bars: {type(e).__name__}: {e}"
        return out
    if df is None or "close" not in df.columns:
        out["reason"] = f"no stored {interval} bars for {symbol} — sync first"
        return out

    d = df.dropna(subset=["close"]).copy()
    out["rows"] = int(len(d))
    if len(d) < MIN_LOOKBACK + 1:
        out["reason"] = (f"need at least {MIN_LOOKBACK + 1} {interval} bars to measure "
                         f"volatility, have {len(d)}")
        return out

    tail = d.tail(max(MIN_LOOKBACK, lookback) + 1)
    close = tail["close"].astype(float)
    out["lastClose"] = float(close.iloc[-1])
    out["asOf"] = str(tail["date"].iloc[-1])

    logret = np.diff(np.log(close.to_numpy()))
    logret = logret[np.isfinite(logret)]
    if len(logret) < MIN_LOOKBACK:
        out["reason"] = f"only {len(logret)} usable returns"
        return out

    sigma = float(np.std(logret, ddof=1))
    out["sigmaPct"] = round(sigma * 100, 4)
    out["sigmaAbs"] = round(sigma * out["lastClose"], 4)
    out["returnsUsed"] = int(len(logret))

    if {"high", "low"}.issubset(tail.columns):
        hi = tail["high"].astype(float).to_numpy()
        lo = tail["low"].astype(float).to_numpy()
        pc = close.shift(1).to_numpy()
        tr = np.nanmax(np.vstack([hi - lo, np.abs(hi - pc), np.abs(lo - pc)]), axis=0)
        tr = tr[np.isfinite(tr)]
        if len(tr) >= 14:
            atr = float(np.mean(tr[-14:]))
            out["atrAbs"] = round(atr, 4)
            out["atrPct"] = round(atr / out["lastClose"] * 100, 4)

    out["ok"] = True
    return out


def _forward_times(dates: pd.Series, n: int, interval: str) -> list[str]:
    """
    Where the projected bars sit in time.

    FROM THE OBSERVED BAR SPACING, not a calendar assumption. Hardcoding "one day" would put a
    daily cone on Saturdays and an hourly cone in the middle of the night. The median gap between
    recent stored bars reproduces whatever rhythm the series actually has.
    """
    try:
        ts = pd.to_datetime(dates.astype(str), errors="coerce").dropna()
    except Exception:
        return []
    if len(ts) < 3:
        return []
    deltas = ts.diff().dropna()
    if len(deltas) == 0:
        return []
    # Median over recent gaps, ignoring the weekend-sized outliers that would inflate a mean.
    step = deltas.tail(40).median()
    if pd.isna(step) or step <= pd.Timedelta(0):
        step = pd.Timedelta(days=1)

    intraday = store.is_intraday(interval)
    last = ts.iloc[-1]
    out = []
    cursor = last
    for _ in range(n):
        cursor = cursor + step
        if not intraday:
            # Daily bars: keep the cone on business days.
            while cursor.weekday() >= 5:
                cursor = cursor + pd.Timedelta(days=1)
            out.append(cursor.strftime("%Y-%m-%d"))
        else:
            out.append(cursor.strftime("%Y-%m-%d %H:%M:%S"))
    return out


def project(symbol: str, exchange: str = "NSE", interval: str = "1d",
            bars_ahead: Optional[int] = None, probability: Optional[float] = None,
            entitled: bool = False, lookback: int = DEFAULT_LOOKBACK,
            flow_reading: Optional[dict] = None) -> dict:
    """
    The forward cone.

    WHAT MAY MOVE THE CENTRE, in order (Section 242): a model that cleared the acceptance gate
    (`probability` with `entitled`); otherwise the flow reader's lean, ONLY when its indicator
    combination cleared the holdout gate (P-2); otherwise nothing, and the centre is flat with "no
    measured edge". `centre` carries which it was and the sentence that says so (P-5). The WIDTH is
    measured volatility whatever moved the centre.

    HOW FAR: at least to the close of the next whole session (P-1), on the exchange's own clock where
    it is known. `bars_ahead` below that is raised and above the ceiling is clamped, and both are said.
    """
    vol = volatility(symbol, exchange, interval, lookback)
    hz = _pp.horizon(bars_ahead, interval, vol.get("asOf") if vol["ok"] else None, exchange)
    n = hz["bars"]
    out = {"symbol": vol["symbol"], "interval": interval, "barsAhead": n,
           "requestedBars": hz["requested"], "floorBars": hz["floor"],
           "raisedToSession": hz["raisedToSession"], "capped": hz["capped"],
           "maxBarsAhead": hz["ceiling"],
           "volatility": vol, "points": [], "anchor": None,
           "tilted": False, "tiltReason": None, "probability": probability,
           "centre": None, "direction": "flat", "sessionEnds": [], "clock": None,
           "bands": list(BANDS), "ok": False, "reason": None,
           "generatedAt": _now()}
    if not vol["ok"]:
        out["reason"] = vol["reason"]
        return out

    df = store.load(symbol, exchange, interval)
    d = df.dropna(subset=["close"])
    clock = _pp.forward_times(str(d["date"].iloc[-1]), n, interval, exchange)
    if clock:
        times = clock["times"]
        out["sessionEnds"] = clock["sessionEnds"]
        out["clock"] = {"kind": clock["clock"], "note": clock["note"]}
    else:
        times = _forward_times(d["date"], n, interval)
        out["clock"] = {"kind": "bar-spacing",
                        "note": "placed at the observed spacing of recent bars; no exchange session is modelled for this series"}
    if not times:
        out["reason"] = "could not place the projection in time from the stored bar spacing"
        return out

    last = vol["lastClose"]
    sigma = vol["sigmaPct"] / 100.0
    out["anchor"] = {"time": str(d["date"].iloc[-1]), "price": round(last, 4)}

    centre = _pp.model_centre(probability, entitled, sigma, n) or _pp.flow_centre(flow_reading, sigma, n)
    out["centre"] = centre
    out["tilted"] = bool(centre["tilted"])
    out["direction"] = centre["direction"]
    out["tiltReason"] = centre["text"]
    if probability is not None and not entitled:
        out["modelNote"] = ("this horizon's model has not cleared the gate, so its direction is not "
                            "allowed to move the projection")
    out["points"] = _pp.path_points(last, sigma, times, centre, BANDS)

    final = out["points"][-1]
    out["summary"] = {
        "horizonSigmaPct": final["sigmaPct"],
        "ordinaryRange": [final["lower1"], final["upper1"]],
        "wideRange": [final["lower2"], final["upper2"]],
        "centre": final["mid"],
        "text": (f"Over {n} {interval} bars, ordinary movement for this instrument spans "
                 f"{final['lower1']:,.2f} to {final['upper1']:,.2f} "
                 f"(±1σ = {final['sigmaPct']:.2f}%). Two thirds of outcomes historically land "
                 f"inside that."),
    }
    out["ok"] = True
    return out


def assess_levels(symbol: str, exchange: str = "NSE", interval: str = "1d",
                  stop: Optional[float] = None, target: Optional[float] = None,
                  bars_ahead: int = 5, entry: Optional[float] = None,
                  lookback: int = DEFAULT_LOOKBACK) -> dict:
    """
    THE RISK RULER. Are master's own levels inside ordinary noise?

    A stop within one bar's ordinary range will be hit by noise rather than by the thesis being
    wrong. A target within 1σ of the horizon is a move the instrument makes anyway, so the thesis
    is not what would produce the profit even if the trade works.

    Arithmetic over stored bars — no model, so this is usable today.
    """
    vol = volatility(symbol, exchange, interval, lookback)
    out = {"symbol": vol["symbol"], "interval": interval, "ok": False, "reason": None,
           "volatility": vol, "stop": None, "target": None, "rewardRisk": None,
           "notes": [], "generatedAt": _now()}
    if not vol["ok"]:
        out["reason"] = vol["reason"]
        return out

    n = max(1, min(int(bars_ahead or 1), _pp.max_bars_ahead(interval)))
    ref = float(entry) if entry else vol["lastClose"]
    sigma_bar = vol["sigmaPct"] / 100.0 * ref
    sigma_h = sigma_bar * math.sqrt(n)
    out["referencePrice"] = round(ref, 4)
    out["sigmaOneBar"] = round(sigma_bar, 4)
    out["sigmaHorizon"] = round(sigma_h, 4)

    if stop is not None:
        try:
            dist = abs(ref - float(stop))
            bars_of_noise = dist / sigma_bar if sigma_bar > 0 else None
            inside = bars_of_noise is not None and bars_of_noise < STOP_NOISE_SIGMAS
            out["stop"] = {
                "price": round(float(stop), 4),
                "distance": round(dist, 4),
                "distancePct": round(dist / ref * 100, 3),
                "barsOfNoise": round(bars_of_noise, 3) if bars_of_noise is not None else None,
                "insideNoise": bool(inside),
                "verdict": (
                    f"This stop is {bars_of_noise:.2f} of one bar's ordinary movement away. "
                    "A single normal session can take it out, so it will most likely be hit "
                    "because the market moved, not because your thesis was wrong."
                    if inside else
                    f"This stop is {bars_of_noise:.2f} ordinary bar-moves away, so it sits "
                    "outside single-session noise."
                ) if bars_of_noise is not None else "volatility could not be measured",
            }
            if inside:
                out["notes"].append("stop is inside one bar of ordinary noise")
        except (TypeError, ValueError):
            pass

    if target is not None:
        try:
            dist = abs(float(target) - ref)
            in_sigmas = dist / sigma_h if sigma_h > 0 else None
            unremarkable = in_sigmas is not None and in_sigmas <= 1.0
            out["target"] = {
                "price": round(float(target), 4),
                "distance": round(dist, 4),
                "distancePct": round(dist / ref * 100, 3),
                "horizonSigmas": round(in_sigmas, 3) if in_sigmas is not None else None,
                "insideNoise": bool(unremarkable),
                "verdict": (
                    f"This target is {in_sigmas:.2f} horizon-sigmas away — inside what this "
                    "instrument does anyway over that span. Reaching it needs no edge, so the "
                    "thesis is not what would be producing the gain."
                    if unremarkable else
                    f"This target is {in_sigmas:.2f} horizon-sigmas away, so it requires a move "
                    "larger than ordinary volatility supplies."
                ) if in_sigmas is not None else "volatility could not be measured",
            }
            if unremarkable:
                out["notes"].append("target is inside ordinary volatility for the horizon")
        except (TypeError, ValueError):
            pass

    if out["stop"] and out["target"] and out["stop"]["distance"] > 0:
        rr = out["target"]["distance"] / out["stop"]["distance"]
        out["rewardRisk"] = round(rr, 3)
        out["notes"].append(
            f"reward-to-risk {rr:.2f}:1 against your own levels"
            + ("" if rr >= 1.5 else " — under 1.5:1 the win rate has to be high to profit"))

    out["ok"] = True
    return out


def forecast(symbol: str, exchange: str = "NSE", horizon: str = "swing",
             probability: Optional[float] = None, stop: Optional[float] = None,
             target: Optional[float] = None, entry: Optional[float] = None,
             lookback: int = DEFAULT_LOOKBACK, interval: Optional[str] = None,
             bars: Optional[int] = None) -> dict:
    """
    The composed call the chart uses: cone plus risk ruler.

    Entitlement is read from the training record, not assumed — the same source Section 75 uses,
    so the chart and the alerts cannot disagree about whether a model may speak.

    `interval` OVERRIDES THE HORIZON'S OWN INTERVAL, and it exists because of a real defect
    (Section 117). Only two intervals are fitted — 60m and 1d — but the chart can display any of
    nine. The caller used to map ONLY `60m` to the intraday horizon and everything else to swing,
    so a 30m chart got a cone measured on DAILY bars: the daily cone carries date strings while
    30m candles carry UTC epoch seconds, and one chart cannot hold both time types. Section 110
    made 30m the default interval, which turned that latent mismatch into a projection that always
    failed.

    ENTITLEMENT IS PER FITTED HORIZON, so an interval no horizon was fitted on cannot tilt the
    centre — reported rather than silently borrowed from a horizon that was fitted on different
    bars. The WIDTH is still measured on the interval asked for, and that remains a fact.
    """
    from .alerts import model_entitlement
    from . import horizons as _h

    h = _h.get(horizon)
    if h is None:
        return {"ok": False, "reason": f"unknown horizon {horizon!r}",
                "horizons": list(_h.HORIZONS)}

    use_interval = str(interval or h.interval).strip() or h.interval
    # No bar count asked for means the floor: the close of the next whole session (Section 242, P-1).
    # The horizon's own bar count used to be the default, which on 5m bars was twenty-five minutes.
    use_bars = int(bars) if bars else None
    fitted = use_interval == h.interval

    ent = model_entitlement(h.name)
    if not fitted:
        # Only `entitled` is overridden, and the rest of the record is preserved rather than
        # rebuilt — its shape belongs to `alerts`, and a second construction of it here would be a
        # second definition free to drift.
        ent = {
            **ent,
            "entitled": False,
            "intervalMismatch": {
                "asked": use_interval,
                "fittedOn": h.interval,
                "why": (f"No model is fitted on {use_interval} bars — the fitted horizons use "
                        f"{', '.join(sorted({x.interval for x in _h.HORIZONS.values()}))} — so the "
                        f"centre line stays flat. The cone's WIDTH is measured from {use_interval} "
                        f"bars and is unaffected."),
            },
        }

    # P-2: with no entitled model, the flow reader is asked. Its lean moves the centre only when its
    # combination cleared the holdout gate; `project` and projection_path decide that, not this call.
    flow_reading = None if ent.get("entitled") else _flow_reading(symbol, exchange, use_interval)

    cone = project(symbol, exchange, use_interval, use_bars, probability,
                   bool(ent.get("entitled")), lookback, flow_reading)
    cone_bars = cone.get("barsAhead") or use_bars
    ruler = assess_levels(symbol, exchange, use_interval, stop, target, cone_bars, entry, lookback)
    kind = (cone.get("centre") or {}).get("kind")

    return {
        "symbol": str(symbol or "").upper(), "exchange": exchange,
        # The horizon as asked, plus what was ACTUALLY measured. Reporting only the horizon would
        # describe 1d bars while the numbers came from 30m ones.
        "horizon": {**h.describe(), "measuredInterval": use_interval,
                    "measuredBars": cone_bars, "fittedOnThisInterval": fitted},
        "entitlement": ent,
        "flow": flow_reading,
        "cone": cone, "risk": ruler,
        "caveat": (
            "The width of this cone is measured volatility. Its centre is tilted by a model that "
            "cleared the gate, which is evidence but not certainty."
            if kind == "model" else
            "The width of this cone is measured volatility. Its centre follows the flow reader's "
            "current lean, from an indicator combination that cleared the holdout gate, over the bars "
            "that lean was measured on. That is evidence, not certainty."
            if kind == "flow" else
            "The WIDTH of this cone is measured from this instrument's own volatility and is a "
            "fact. Its centre is flat because nothing measured has earned the right to move it: no "
            "model has cleared the gate and no indicator combination cleared the holdout."
        ),
        "generatedAt": _now(),
    }


def _flow_reading(symbol: str, exchange: str, interval: str) -> dict:
    """The flow reader on the newest stored bars, or a failed reading that says why. Never raises."""
    try:
        from . import flow as _flow
        df = store.load(symbol, exchange, interval)
        if df is None or "close" not in df.columns:
            return {"ok": False, "note": f"no stored {interval} bars"}
        d = df.dropna(subset=["close"]).tail(FLOW_LOOKBACK_BARS)
        cols = [c for c in ("open", "high", "low", "close", "volume") if c in d.columns]
        bars = [{c: float(r[c]) for c in cols} for r in d[cols].to_dict("records")]
        return _flow.read(bars)
    except Exception as e:                                  # pragma: no cover - environment dependent
        logger.warning(f"flow reading failed for {symbol} {interval}: {e}")
        return {"ok": False, "note": f"the flow reader failed: {type(e).__name__}: {e}"}
