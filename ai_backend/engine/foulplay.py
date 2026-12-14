"""
foulplay.py - reading market manipulation TO AVOID IT, never to exploit it (spec Section 223.4).

Master asked that StockMind be able to "read market foul-play - utilise/avoid for betterment of
master's wealth." There are two readings of that and one is a crime (SEBI's PFUTP regulations;
insider-trading law) and breaks ahimsa and asteya. THIS MODULE TAKES ONLY THE LAWFUL, PROTECTIVE
READING: it DETECTS the footprints of manipulation so Rama can keep master OUT of the trap - stay
away, size down, or recognise that he would be the exit liquidity. It never tells anyone to join,
front-run, or profit FROM the manipulation, because that harms the next person. Every assessment
carries that stance in words.

DETECTION ONLY. This produces flags and a level; it recommends nothing to buy or sell (Section 95).
It is not yet wired into the recommendation path. Master decided that a reading annotates and never
vetoes (Section 223.9); dharma.py carries it.

STDLIB ONLY, like strategy_factory: bars are a list of dicts with float-ish open/high/low/close/
volume (and a date), so this runs on any interpreter and is testable where numpy/pandas are not
installed.

UNREAD IS NEVER CLEAN (Section 232.1, N4). Every pattern answers one of three things: flagged,
clear, or unread with a reason. A level of `clean` needs every applicable pattern read; "we did not
look" and "we looked and it is clean" must never read the same. A pattern that does not apply to
the bar interval (a daily price-band ladder on 5-minute bars) says so, and that is not missing data.

The patterns are the well-documented footprints of operator-driven manipulation, especially in
illiquid names: a volume spike with no matching move, a sharp engineered run-up, distribution by
absorption, wash/round-trip churn, a ladder of closes at the price-band limit or locked circuits,
the collapse after a pump, and the thin-float illiquidity that makes a stock manipulable in the
first place. They are FOOTPRINTS, not proof; the level is a caution, not an accusation, and the
display label says so.
"""

from __future__ import annotations

import re
from typing import Optional

LEVELS = ("clean", "watch", "suspect", "manipulated", "unknown")
SEVERITY = ("low", "medium", "high")
# How sure the manipulation READING is — not how clean the stock is. 'none' means there is nothing
# to be confident about (clean) or nothing to read (unknown), which is different from low confidence.
CONFIDENCE = ("none", "low", "medium", "high")

# `level` keeps its strings for compatibility; every rendered or exported text uses the label,
# because the module reads footprints and does not accuse (Section 232.1, D-14).
LABELS = {
    "clean": "no footprints found on the data read",
    "watch": "watch",
    "suspect": "suspect",
    "manipulated": "trap pattern, consistent with manipulation",
    "unknown": "not read",
}

# The stance is part of the data, so a caller cannot read a detection as a trading opportunity.
STANCE = ("Detection is for AVOIDANCE only: stay out, size down, or treat this as exit-liquidity "
          "risk. Rama never trades to exploit manipulation - that harms the next person and breaks "
          "the law and ahimsa/asteya.")

MIN_BARS = 30

# NSE price bands, and the tick a close may sit within of the band limit.
STANDARD_BANDS_PCT = (2.0, 5.0, 10.0, 20.0)
DEFAULT_TICK = 0.05

# Intraday baselines: the same time of day on earlier sessions.
BUCKET_SESSIONS = 20
MIN_BUCKET_SESSIONS = 5

_TIME_RE = re.compile(r"(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})")
_DATE_RE = re.compile(r"(\d{4}-\d{2}-\d{2})")
_INTRADAY_RE = re.compile(r"\d+\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)")
_DAILY = ("1d", "d", "day", "1day", "daily")


def _f(x) -> Optional[float]:
    try:
        v = float(x)
        return v if v == v else None          # NaN -> None
    except (TypeError, ValueError):
        return None


def _median(xs: list) -> Optional[float]:
    s = sorted(v for v in xs if v is not None)
    n = len(s)
    if n == 0:
        return None
    m = n // 2
    return s[m] if n % 2 else (s[m - 1] + s[m]) / 2.0


def _series(bars: list, key: str) -> list:
    return [_f(b.get(key)) for b in bars]


def _flag(fid: str, severity: str, what: str, why: str) -> dict:
    return {"id": fid, "severity": severity, "what": what, "why": why}


def _unread(reason: str) -> dict:
    return {"unread": reason}


def _na(reason: str) -> dict:
    return {"na": reason}


def _has_volume(vols: list) -> bool:
    return any(v is not None and v > 0 for v in vols)


def _no_volume_reason(n: int) -> str:
    return (f"the last {n} bars carry no volume (absent or zero throughout): either the feed "
            "carries none or the name did not trade")


def measurement_key(symbol, exchange="NSE", interval="1d") -> Optional[str]:
    """The same key indicatorSignals.measurementKey builds: EXCHANGE:SYMBOL@interval."""
    sym = str(symbol or "").strip().upper()
    exc = str(exchange or "NSE").strip().upper()
    itv = str(interval or "").strip()
    if not sym or not itv:
        return None
    return f"{exc}:{sym}@{itv}"


def _context(opts: dict) -> dict:
    interval = str(opts.get("interval") or "1d").strip()
    low = interval.lower()
    band = _f(opts.get("priceBandPct"))
    tick = _f(opts.get("tickSize"))
    return {
        "interval": interval,
        "daily": low in _DAILY,
        "intraday": bool(_INTRADAY_RE.fullmatch(low)),
        "band": band if band and band > 0 else None,
        "tick": tick if tick and tick > 0 else DEFAULT_TICK,
    }


def _stamp(bar: dict) -> tuple:
    """(session date, time of day) from a bar's date, either part None when absent."""
    raw = str(bar.get("date") or bar.get("datetime") or bar.get("time") or "")
    m = _TIME_RE.search(raw)
    if m:
        return m.group(1), m.group(2)
    d = _DATE_RE.search(raw)
    return (d.group(1) if d else None), None


def _bucket_median(bars: list, vols: list, idx: int) -> tuple:
    """
    Median volume at bar `idx`'s time of day over up to BUCKET_SESSIONS earlier sessions.
    @returns (median or None, sessions used, reason when None)
    """
    day, tod = _stamp(bars[idx])
    if day is None or tod is None:
        return None, 0, "intraday bars carry no time of day, so the same-time baseline cannot be built"
    seen = {}
    for i in range(idx - 1, -1, -1):
        d, t = _stamp(bars[i])
        if t == tod and d is not None and d < day and d not in seen and vols[i] is not None:
            seen[d] = vols[i]
            if len(seen) >= BUCKET_SESSIONS:
                break
    if len(seen) < MIN_BUCKET_SESSIONS:
        return None, len(seen), (f"only {len(seen)} earlier sessions have a {tod} bar; the same-time "
                                 f"baseline needs {MIN_BUCKET_SESSIONS}")
    return _median(list(seen.values())), len(seen), ""


def _volume_baseline(bars: list, vols: list, ctx: dict, window: int) -> tuple:
    """(baseline, description, unread reason). Intraday compares with the same time of day."""
    if not _has_volume(vols[-window - 1:]):
        return None, "", _no_volume_reason(window + 1)
    if vols[-1] is None:
        return None, "", "the latest bar has no volume"
    if ctx["intraday"]:
        base, n, why = _bucket_median(bars, vols, len(bars) - 1)
        if base is None:
            return None, "", why
        if base <= 0:
            return None, "", "earlier sessions carry no volume at this time of day"
        return base, f"the median at this time of day over {n} earlier sessions", ""
    base = _median(vols[-window - 1:-1])
    if not base or base <= 0:
        return None, "", f"the {window} bars before the latest carry no volume"
    return base, f"the {window}-bar median", ""


# ─── The patterns. Each returns a flag dict, None (clear), _unread(reason) or _na(reason). ───────

def volume_spike(bars: list, ctx: dict, window: int = 20, mult: float = 4.0):
    """Latest volume far above its baseline, the footprint of sudden operator interest."""
    vols = _series(bars, "volume")
    if len(vols) < window + 1:
        return _unread(f"needs {window + 1} bars")
    base, what, why = _volume_baseline(bars, vols, ctx, window)
    if base is None:
        return _unread(why)
    ratio = vols[-1] / base
    if ratio < mult:
        return None
    sev = "high" if ratio >= mult * 2 else ("medium" if ratio >= mult * 1.3 else "low")
    return _flag("volume-spike", sev, f"latest volume is {ratio:.1f}x {what}",
                 "a sudden volume surge with no ordinary cause is how operator activity first shows")


def pump_runup(bars: list, ctx: dict, window: int = 10, gain: float = 0.30):
    """A sharp engineered run-up: a large gain over a short window, worse on expanding volume."""
    closes = _series(bars, "close")
    vols = _series(bars, "volume")
    if len(closes) < window + window:
        return _unread(f"needs {window + window} bars")
    if closes[-1] is None or closes[-window] is None or closes[-window] <= 0:
        return _unread("the closes that bound the run-up window are missing")
    run = (closes[-1] - closes[-window]) / closes[-window]
    if run < gain:
        return None
    volume_read = _has_volume(vols[-window - window:])
    recent_v = _median(vols[-window:])
    prior_v = _median(vols[-window - window:-window])
    vol_rising = bool(recent_v and prior_v and recent_v >= prior_v * 1.5)
    sev = "high" if (run >= gain * 2 and vol_rising) else ("medium" if vol_rising else "low")
    note = " on rising volume" if vol_rising else ("" if volume_read else " (volume not read)")
    return _flag("pump-runup", sev, f"+{run * 100:.0f}% over {window} bars{note}",
                 "a steep short-window run-up, especially on swelling volume, is the pump half of a pump-and-dump")


def distribution_absorption(bars: list, ctx: dict, window: int = 20, vol_mult: float = 3.0,
                            range_frac: float = 0.3):
    """A high-volume bar that barely moves: supply being absorbed/distributed under cover of turnover."""
    highs, lows, closes, opens, vols = (_series(bars, k) for k in ("high", "low", "close", "open", "volume"))
    if len(vols) < window + 1:
        return _unread(f"needs {window + 1} bars")
    base, _what, why = _volume_baseline(bars, vols, ctx, window)
    if base is None:
        return _unread(why)
    h, low, c, o, v = highs[-1], lows[-1], closes[-1], opens[-1], vols[-1]
    if None in (h, low, c, o) or c <= 0:
        return _unread("the latest bar has no complete open/high/low/close")
    if h <= low:
        return _unread("the latest bar trades at one price (a circuit lock?), so absorption cannot be told apart")
    rng = (h - low) / c
    typical_rng = _median([(highs[i] - lows[i]) / closes[i]
                           for i in range(len(bars) - window - 1, len(bars) - 1)
                           if highs[i] and lows[i] and closes[i] and closes[i] > 0 and highs[i] >= lows[i]])
    if not typical_rng:
        return _unread(f"the {window} bars before the latest have no usable range")
    if v >= base * vol_mult and rng <= typical_rng * range_frac:
        return _flag("absorption", "medium", f"{v / base:.1f}x volume but only {rng * 100:.1f}% range",
                     "heavy turnover that goes nowhere is distribution/accumulation hidden inside volume")
    return None


def wash_churn(bars: list, ctx: dict, window: int = 10, vol_mult: float = 3.0, net_frac: float = 0.03):
    """High cumulative volume over a window with the price round-tripping to where it started."""
    if ctx["intraday"]:
        return _na("calibrated on daily bars; read it on the daily series")
    closes, vols = _series(bars, "close"), _series(bars, "volume")
    if len(closes) < window + window:
        return _unread(f"needs {window + window} bars")
    if closes[-1] is None or closes[-window] is None or closes[-window] <= 0:
        return _unread("the closes that bound the churn window are missing")
    if not _has_volume(vols[-window - window:]):
        return _unread(_no_volume_reason(window + window))
    net = abs(closes[-1] - closes[-window]) / closes[-window]
    recent_v = sum(v for v in vols[-window:] if v) or 0.0
    prior_v = sum(v for v in vols[-window - window:-window] if v) or 0.0
    if prior_v <= 0:
        return _unread(f"the earlier {window} bars carry no volume to compare against")
    if recent_v >= prior_v * vol_mult and net <= net_frac:
        return _flag("wash-churn", "high", f"{recent_v / prior_v:.1f}x turnover, net move {net * 100:.1f}%",
                     "huge volume that leaves the price where it began is the shape of wash / round-trip trading")
    return None


def circuit_ladder(bars: list, ctx: dict, window: int = 10, move: float = 0.08, min_days: int = 3):
    """
    A run of one-directional days closing at the price-band limit, or locked there: the small-cap
    operator ladder. NSE bands are 2/5/10/20%, so the old 8%-day rule alone never saw the 2% and 5%
    names that get walked up (Section 232.1, D-4); it stays for everything else.
    """
    if not ctx["daily"]:
        return _na("price bands are daily limits; a ladder is read on daily bars")
    closes, opens, highs, lows = (_series(bars, k) for k in ("close", "open", "high", "low"))
    if len(closes) < window + 1:
        return _unread(f"needs {window + 1} bars")
    tick, band = ctx["tick"], ctx["band"]
    days = locked = read = 0
    inferred = False
    for i in range(len(bars) - window, len(bars)):
        c, p, o, h, low = closes[i], closes[i - 1], opens[i], highs[i], lows[i]
        if None in (c, p, h, low) or p <= 0:
            continue
        read += 1
        if c <= p:
            continue
        at_high = (h - c) <= tick
        if (h - low) <= tick / 2:
            locked += 1
            days += 1
            continue
        if band is not None:
            if c >= p * (1 + band / 100.0) - tick and at_high:
                days += 1
                continue
        elif at_high and any(abs(c - p * (1 + b / 100.0)) <= tick for b in STANDARD_BANDS_PCT):
            days += 1
            inferred = True
            continue
        if h > low and (c - p) / p >= move and (h - c) / (h - low) <= 0.15:
            days += 1
    if read == 0:
        return _unread(f"none of the last {window} bars has a close and a previous close")
    if days >= min_days:
        sev = "high" if (locked >= min_days or days >= min_days + 2) else "medium"
        basis = f"band {band:g}%" if band is not None else ("band inferred" if inferred else "band not given")
        return _flag("circuit-ladder", sev,
                     f"{days} up-days at a band limit or locked ({locked} locked) in {window} bars, {basis}",
                     "a ladder of limit closes is how a thin stock is walked up before the dump; a locked "
                     "circuit is the strongest form of it")
    return None


def post_pump_collapse(bars: list, ctx: dict, lookback: int = 20, window: int = 10, gain: float = 0.30,
                       drop: float = 0.20, min_bars_down: int = 2):
    """
    The dump after the pump: a peak reached by a steep run-up, then a fall from it. This is exactly
    where an 'oversold' or mean-reversion read invites master to catch the fall (Section 232.1, D-6).
    """
    closes, vols = _series(bars, "close"), _series(bars, "volume")
    n = len(closes)
    if n < lookback + window:
        return _unread(f"needs {lookback + window} bars")
    if closes[-1] is None:
        return _unread("the latest close is missing")
    cands = [i for i in range(max(window, n - lookback), n - min_bars_down) if closes[i] is not None]
    if not cands:
        return _unread(f"no close in the last {lookback} bars to measure a peak from")
    peak = max(cands, key=lambda i: closes[i])
    base = closes[peak - window]
    if base is None or base <= 0:
        return _unread("the close before the run-up is missing")
    run = closes[peak] / base - 1.0
    fall = 1.0 - closes[-1] / closes[peak]
    if run < gain or fall < drop:
        return None
    since = _median(vols[peak + 1:])
    before = _median(vols[max(0, peak - window - window):peak - window])
    volume_read = since is not None and before is not None and before > 0
    heavy = volume_read and since >= before * 1.5
    sev = "high" if heavy else "medium"
    note = " on heavy volume" if heavy else ("" if volume_read else " (volume not read)")
    return _flag("post-pump-collapse", sev,
                 f"+{run * 100:.0f}% into a peak {n - 1 - peak} bars ago, then -{fall * 100:.0f}%{note}",
                 "a fall from an engineered peak is the dump half: the late buyers carry it, and an "
                 "'oversold' reading here is the trap's last stage")


def illiquidity(bars: list, ctx: dict, window: int = 20, min_turnover: float = 2_000_000.0):
    """A thin float: low median turnover per session (close x volume) makes a stock easy to manipulate."""
    closes, vols = _series(bars, "close"), _series(bars, "volume")
    if len(closes) < window:
        return _unread(f"needs {window} bars")
    if ctx["intraday"]:
        sessions = {}
        for b, c, v in zip(bars, closes, vols):
            day, _tod = _stamp(b)
            if day is None:
                return _unread("intraday bars carry no session date, so turnover cannot be summed per session")
            if c and v and c > 0 and v > 0:
                sessions[day] = sessions.get(day, 0.0) + c * v
        days = sorted(sessions)[-window:]
        if len(days) < MIN_BUCKET_SESSIONS:
            return _unread(f"only {len(days)} sessions with turnover; illiquidity needs {MIN_BUCKET_SESSIONS}")
        med, span = _median([sessions[d] for d in days]), f"{len(days)} sessions"
    else:
        if not _has_volume(vols[-window:]):
            return _unread(_no_volume_reason(window))
        turns = [closes[i] * vols[i] for i in range(len(bars) - window, len(bars))
                 if closes[i] and vols[i] and closes[i] > 0 and vols[i] > 0]
        med, span = _median(turns), f"{window} bars"
        if med is None:
            return _unread(f"no bar in the last {window} has both a close and a volume")
    if med < min_turnover:
        sev = "high" if med < min_turnover * 0.25 else "medium"
        return _flag("illiquid", sev, f"median daily turnover ~{med:,.0f} over {span}",
                     "a thin float is cheaply moved by an operator, and a buyer there is easily the exit liquidity")
    return None


_PATTERNS = (
    ("volume-spike", volume_spike),
    ("pump-runup", pump_runup),
    ("absorption", distribution_absorption),
    ("wash-churn", wash_churn),
    ("circuit-ladder", circuit_ladder),
    ("post-pump-collapse", post_pump_collapse),
    ("illiquid", illiquidity),
)


def assess(bars: list, opts: Optional[dict] = None) -> dict:
    """
    Read a price/volume series for manipulation footprints. DETECTION ONLY, FOR AVOIDANCE.

    @param bars  list of dicts with open/high/low/close/volume (and ideally date), oldest-first.
    @param opts  optional {symbol, exchange, interval ('1d' default), priceBandPct, tickSize}.
    @returns {ok, level, label, flags, stance, confidence, intel, checked, unknowns,
              notApplicable, complete, key, interval}
    """
    opts = opts or {}
    ctx = _context(opts)
    out = {"ok": False, "level": "unknown", "label": LABELS["unknown"], "flags": [], "stance": STANCE,
           "confidence": "none", "intel": None,
           "checked": len(bars) if isinstance(bars, list) else 0, "unknowns": [],
           "notApplicable": [], "complete": False,
           "key": measurement_key(opts.get("symbol"), opts.get("exchange") or "NSE", ctx["interval"]),
           "interval": ctx["interval"]}
    if not isinstance(bars, list) or len(bars) < MIN_BARS:
        out["unknowns"].append(f"need at least {MIN_BARS} bars to judge; had {out['checked']}")
        out["intel"] = _intel([], "unknown", out["unknowns"])
        return out

    flags = []
    for pid, fn in _PATTERNS:
        try:
            r = fn(bars, ctx)
        except Exception as e:                      # a broken pattern is UNREAD, never a silent clean
            out["unknowns"].append(f"{pid}: {type(e).__name__}: {e}")
            continue
        if r is None:
            continue
        if "unread" in r:
            out["unknowns"].append(f"{pid}: {r['unread']}")
        elif "na" in r:
            out["notApplicable"].append(f"{pid}: {r['na']}")
        else:
            flags.append(r)

    out["ok"] = True
    out["flags"] = flags
    out["complete"] = not out["unknowns"]
    out["level"] = _level(flags) if flags else ("clean" if out["complete"] else "unknown")
    out["label"] = LABELS[out["level"]]
    out["confidence"] = _confidence(flags, out["level"])
    out["intel"] = _intel(flags, out["level"], out["unknowns"])
    return out


def _has(flags: list, fid: str) -> Optional[dict]:
    for f in flags:
        if f["id"] == fid:
            return f
    return None


def _level(flags: list) -> str:
    """Map the flags to a caution level. The illiquid pump-and-dump signature is the worst."""
    if not flags:
        return "clean"
    pump = _has(flags, "pump-runup")
    spike = _has(flags, "volume-spike")
    thin = _has(flags, "illiquid")
    ladder = _has(flags, "circuit-ladder")
    wash = _has(flags, "wash-churn")
    collapse = _has(flags, "post-pump-collapse")
    # The classic engineered pump-and-dump in a thin name, in its markup or its collapse.
    if pump and spike and (thin or ladder):
        return "manipulated"
    if collapse and (thin or spike or ladder):
        return "manipulated"
    if wash and wash["severity"] == "high":
        return "manipulated"
    highs = sum(1 for f in flags if f["severity"] == "high")
    mediums = sum(1 for f in flags if f["severity"] == "medium")
    if highs >= 1 or mediums >= 2:
        return "suspect"
    return "watch"


def _confidence(flags: list, level: str) -> str:
    """How sure the READING is. 'high' needs a high-severity flag behind a 'manipulated' level."""
    if level == "manipulated":
        return "high" if any(f["severity"] == "high" for f in flags) else "medium"
    if level == "suspect":
        return "medium"
    if level == "watch":
        return "low"
    return "none"                                   # clean or unknown: no manipulation reading to rate


def _intel(flags: list, level: str, unknowns: Optional[list] = None) -> dict:
    """
    Read the flags AS A SCHEME — this is the lift from a flag to intelligence (Section 223.11).

    It names what the scheme is, the stage it is in, what the operator most likely does next, and
    WHY staying away protects master. Every reasoning line makes the same point: avoidance here is a
    choice from understanding, never timidity. No order/buy/sell language — a reading, not advice.
    """
    def has(fid: str) -> bool:
        return any(f["id"] == fid for f in flags)

    if level == "unknown":
        unread = "; ".join(unknowns or []) or "the data"
        return {"scheme": None, "stage": None, "likely_next": None,
                "reasoning": f"not read: {unread}. This is honestly unknown, not clean"}
    if not flags:
        return {"scheme": None, "stage": None, "likely_next": None,
                "reasoning": "no manipulation footprints on the data checked"}

    pump, spike, thin = has("pump-runup"), has("volume-spike"), has("illiquid")
    ladder, wash, absorb = has("circuit-ladder"), has("wash-churn"), has("absorption")
    collapse = has("post-pump-collapse")

    # Strongest, most specific readings first.
    if collapse:
        return {"scheme": "pump-and-dump", "stage": "collapse",
                "likely_next": "the fall runs on as late holders rush for thin bids; a bounce here is "
                               "usually the operator's last exit",
                "reasoning": "the run-up has been distributed and the price is collapsing; an oversold or "
                             "mean-reversion reading invites catching the fall, so staying out protects master"}
    if pump and spike and (thin or ladder):
        return {"scheme": "pump-and-dump", "stage": "markup",
                "likely_next": "a sharp distribution onto the buyers the run-up attracted",
                "reasoning": "the stock is being walked up on manufactured volume; a buyer here is the "
                             "exit liquidity the scheme needs, so avoidance is protection, not timidity"}
    if wash and any(f["id"] == "wash-churn" and f["severity"] == "high" for f in flags):
        return {"scheme": "wash/round-trip trading", "stage": "manufacturing-volume",
                "likely_next": "the fake turnover lures momentum buyers before the operator steps away",
                "reasoning": "huge volume that leaves the price where it began is manufactured interest; "
                             "it exists to draw a buyer in, so staying out denies it its purpose"}
    if ladder:
        return {"scheme": "operator-ladder", "stage": "markup",
                "likely_next": "a continued walk-up until the operator unwinds, then a fast markdown",
                "reasoning": "a thin stock walked up by limit closes reverses hard once the operator "
                             "leaves, and the late buyer carries the fall"}
    if absorb:
        return {"scheme": "distribution-by-absorption", "stage": "distribution",
                "likely_next": "supply being unloaded under cover of turnover, a markdown may follow",
                "reasoning": "heavy volume that goes nowhere is stock changing hands quietly; buying into "
                             "distribution is buying what an informed holder is leaving behind"}
    if thin:
        return {"scheme": "illiquidity-trap", "stage": None,
                "likely_next": "any size moves the price, and an exit may find no bid",
                "reasoning": "a thin float is cheaply moved and easily trapped in; size down or stay out"}

    return {"scheme": "unclassified-footprints", "stage": None,
            "likely_next": "unclear, the footprints do not form one known scheme",
            "reasoning": "there are manipulation footprints without a single dominant pattern, so treat "
                         "the name with caution"}
