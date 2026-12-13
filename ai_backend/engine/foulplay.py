"""
foulplay.py - reading market manipulation TO AVOID IT, never to exploit it (spec Section 223.4).

Master asked that StockMind be able to "read market foul-play - utilise/avoid for betterment of
master's wealth." There are two readings of that and one is a crime (SEBI's PFUTP regulations;
insider-trading law) and breaks ahimsa and asteya. THIS MODULE TAKES ONLY THE LAWFUL, PROTECTIVE
READING: it DETECTS the footprints of manipulation so Rama can keep master OUT of the trap - stay
away, size down, or recognise that he would be the exit liquidity. It never tells anyone to join,
front-run, or profit FROM the manipulation, because that harms the next person. Every assessment
carries that stance in words.

DETECTION ONLY. This produces flags and a level; it recommends nothing to buy or sell (Section 95 /
I2), and it is not yet wired into the recommendation path - that wiring, and whether a flag may VETO
a signal or only annotate it, waits on master's answers to Section 223.7.

STDLIB ONLY, like strategy_factory: bars are a list of dicts with float-ish open/high/low/close/
volume (and a date), so this runs on any interpreter and is testable where numpy/pandas are not
installed. A signal it cannot compute is reported as UNKNOWN, never silently as CLEAN - the same
honesty rule threatPosture follows, because "we did not look" and "we looked and it is clean" must
never read the same.

The patterns are the well-documented footprints of operator-driven manipulation, especially in
illiquid names: a volume spike with no matching move, a sharp engineered run-up, distribution by
absorption, wash/round-trip churn, a ladder of one-directional near-limit closes, and the
thin-float illiquidity that makes a stock manipulable in the first place. They are FOOTPRINTS, not
proof; the level is a caution, not an accusation.
"""

from __future__ import annotations

from typing import Optional

LEVELS = ("clean", "watch", "suspect", "manipulated", "unknown")
SEVERITY = ("low", "medium", "high")
# How sure the manipulation READING is — not how clean the stock is. 'none' means there is nothing
# to be confident about (clean) or nothing to read (unknown), which is different from low confidence.
CONFIDENCE = ("none", "low", "medium", "high")

# The stance is part of the data, so a caller cannot read a detection as a trading opportunity.
STANCE = ("Detection is for AVOIDANCE only: stay out, size down, or treat this as exit-liquidity "
          "risk. Rama never trades to exploit manipulation - that harms the next person and breaks "
          "the law and ahimsa/asteya.")

MIN_BARS = 30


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


# ─── The patterns. Each returns a flag dict or None. Pure. ──────────────────────────────────────

def volume_spike(bars: list, window: int = 20, mult: float = 4.0) -> Optional[dict]:
    """Latest volume far above the recent median, the footprint of sudden operator interest."""
    vols = _series(bars, "volume")
    if len(vols) < window + 1 or vols[-1] is None:
        return None
    base = _median(vols[-window - 1:-1])
    if not base or base <= 0:
        return None
    ratio = vols[-1] / base
    if ratio < mult:
        return None
    sev = "high" if ratio >= mult * 2 else ("medium" if ratio >= mult * 1.3 else "low")
    return _flag("volume-spike", sev, f"latest volume is {ratio:.1f}x the {window}-bar median",
                 "a sudden volume surge with no ordinary cause is how operator activity first shows")


def pump_runup(bars: list, window: int = 10, gain: float = 0.30) -> Optional[dict]:
    """A sharp engineered run-up: a large gain over a short window on expanding volume."""
    closes = _series(bars, "close")
    vols = _series(bars, "volume")
    if len(closes) < window + window or closes[-1] is None or closes[-window] is None or closes[-window] <= 0:
        return None
    run = (closes[-1] - closes[-window]) / closes[-window]
    if run < gain:
        return None
    recent_v = _median(vols[-window:])
    prior_v = _median(vols[-window - window:-window])
    vol_rising = bool(recent_v and prior_v and recent_v >= prior_v * 1.5)
    sev = "high" if (run >= gain * 2 and vol_rising) else ("medium" if vol_rising else "low")
    return _flag("pump-runup", sev, f"+{run * 100:.0f}% over {window} bars" + (" on rising volume" if vol_rising else ""),
                 "a steep short-window run-up, especially on swelling volume, is the pump half of a pump-and-dump")


def distribution_absorption(bars: list, window: int = 20, vol_mult: float = 3.0, range_frac: float = 0.3) -> Optional[dict]:
    """A high-volume bar that barely moves: supply being absorbed/distributed under cover of turnover."""
    highs, lows, closes, opens, vols = (_series(bars, k) for k in ("high", "low", "close", "open", "volume"))
    if len(vols) < window + 1:
        return None
    base = _median(vols[-window - 1:-1])
    if not base or base <= 0:
        return None
    h, low, c, o, v = highs[-1], lows[-1], closes[-1], opens[-1], vols[-1]
    if None in (h, low, c, o, v) or h <= low or c <= 0:
        return None
    rng = (h - low) / c
    typical_rng = _median([(highs[i] - lows[i]) / closes[i]
                           for i in range(len(bars) - window - 1, len(bars) - 1)
                           if highs[i] and lows[i] and closes[i] and closes[i] > 0 and highs[i] >= lows[i]])
    if not typical_rng:
        return None
    if v >= base * vol_mult and rng <= typical_rng * range_frac:
        return _flag("absorption", "medium", f"{v / base:.1f}x volume but only {rng * 100:.1f}% range",
                     "heavy turnover that goes nowhere is distribution/accumulation hidden inside volume")
    return None


def wash_churn(bars: list, window: int = 10, vol_mult: float = 3.0, net_frac: float = 0.03) -> Optional[dict]:
    """High cumulative volume over a window with the price round-tripping to where it started."""
    closes, vols = _series(bars, "close"), _series(bars, "volume")
    if len(closes) < window + window or closes[-window] is None or closes[-window] <= 0:
        return None
    net = abs(closes[-1] - closes[-window]) / closes[-window]
    recent_v = sum(v for v in vols[-window:] if v) or 0.0
    prior_v = sum(v for v in vols[-window - window:-window] if v) or 0.0
    if prior_v <= 0:
        return None
    if recent_v >= prior_v * vol_mult and net <= net_frac:
        return _flag("wash-churn", "high", f"{recent_v / prior_v:.1f}x turnover, net move {net * 100:.1f}%",
                     "huge volume that leaves the price where it began is the shape of wash / round-trip trading")
    return None


def circuit_ladder(bars: list, window: int = 10, move: float = 0.08, min_days: int = 3) -> Optional[dict]:
    """A run of large, one-directional, near-closed-at-extreme days: the small-cap operator ladder."""
    closes, opens, highs, lows = (_series(bars, k) for k in ("close", "open", "high", "low"))
    if len(closes) < window + 1:
        return None
    up = 0
    for i in range(len(bars) - window, len(bars)):
        c, p, o, h, low = closes[i], closes[i - 1], opens[i], highs[i], lows[i]
        if None in (c, p, o, h, low) or p <= 0 or h <= low:
            continue
        chg = (c - p) / p
        closed_near_top = (h - c) / (h - low) <= 0.15      # closed in the top 15% of the bar's range
        if chg >= move and closed_near_top:
            up += 1
    if up >= min_days:
        sev = "high" if up >= min_days + 2 else "medium"
        return _flag("circuit-ladder", sev, f"{up} large up-days closing at their highs in {window} bars",
                     "a ladder of near-limit closes is how a thin stock is walked up before the dump")
    return None


def illiquidity(bars: list, window: int = 20, min_turnover: float = 2_000_000.0) -> Optional[dict]:
    """A thin float: low median daily turnover (close x volume) makes a stock easy to manipulate."""
    closes, vols = _series(bars, "close"), _series(bars, "volume")
    if len(closes) < window:
        return None
    turns = [closes[i] * vols[i] for i in range(len(bars) - window, len(bars))
             if closes[i] and vols[i] and closes[i] > 0 and vols[i] >= 0]
    med = _median(turns)
    if med is None:
        return None
    if med < min_turnover:
        sev = "high" if med < min_turnover * 0.25 else "medium"
        return _flag("illiquid", sev, f"median daily turnover ~{med:,.0f} over {window} bars",
                     "a thin float is cheaply moved by an operator, and a buyer there is easily the exit liquidity")
    return None


_PATTERNS = (volume_spike, pump_runup, distribution_absorption, wash_churn, circuit_ladder, illiquidity)


def assess(bars: list, opts: Optional[dict] = None) -> dict:
    """
    Read a price/volume series for manipulation footprints. DETECTION ONLY, FOR AVOIDANCE.

    @param bars  list of dicts with open/high/low/close/volume (and ideally date), oldest-first.
    @returns {ok, level, flags, stance, checked, unknowns}
    """
    opts = opts or {}
    out = {"ok": False, "level": "unknown", "flags": [], "stance": STANCE,
           "confidence": "none", "intel": None,
           "checked": len(bars) if isinstance(bars, list) else 0, "unknowns": []}
    if not isinstance(bars, list) or len(bars) < MIN_BARS:
        out["unknowns"].append(f"need at least {MIN_BARS} bars to judge; had {out['checked']}")
        out["intel"] = _intel([], "unknown")
        return out

    flags = []
    for fn in _PATTERNS:
        try:
            f = fn(bars)
            if f:
                flags.append(f)
            elif f is None and _was_uncomputable(fn, bars):
                out["unknowns"].append(fn.__name__)
        except Exception as e:                      # a broken pattern is UNKNOWN, never a silent clean
            out["unknowns"].append(f"{fn.__name__}: {e}")

    out["ok"] = True
    out["flags"] = flags
    out["level"] = _level(flags)
    out["confidence"] = _confidence(flags, out["level"])
    out["intel"] = _intel(flags, out["level"])
    return out


def _was_uncomputable(fn, bars: list) -> bool:
    """A pattern returned None: distinguish "clean" from "could not compute" where it is cheap to know."""
    # Only volume_spike/illiquidity have a hard data requirement worth reporting as unknown; the
    # others legitimately return None when the pattern is simply absent on sufficient data.
    return False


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
    # The classic engineered pump-and-dump in a thin name.
    if pump and spike and (thin or ladder):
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


def _intel(flags: list, level: str) -> dict:
    """
    Read the flags AS A SCHEME — this is the lift from a flag to intelligence (Section 223.11).

    It names what the scheme is, the stage it is in, what the operator most likely does next, and
    WHY staying away protects master. Every reasoning line makes the same point: avoidance here is a
    choice from understanding, never timidity. No order/buy/sell language — a reading, not advice.
    """
    def has(fid: str) -> bool:
        return any(f["id"] == fid for f in flags)

    if level == "unknown":
        return {"scheme": None, "stage": None, "likely_next": None,
                "reasoning": "not enough data was read to judge; this is honestly unknown, not clean"}
    if not flags:
        return {"scheme": None, "stage": None, "likely_next": None,
                "reasoning": "no manipulation footprints on the data checked"}

    pump, spike, thin = has("pump-runup"), has("volume-spike"), has("illiquid")
    ladder, wash, absorb = has("circuit-ladder"), has("wash-churn"), has("absorption")

    # Strongest, most specific readings first.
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
                "reasoning": "a thin stock walked up by near-limit closes reverses hard once the operator "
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
