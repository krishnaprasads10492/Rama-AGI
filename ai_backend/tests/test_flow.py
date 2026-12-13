"""
test_flow.py - does the flow reader distil one honest read, and refuse to invent one? (Section 223.13)

The reader must: find the indicators that track THIS flow, present a single direction with a FEW drivers
(never a pool dump), charge the trial count for its parameter search, and - the part that keeps it honest -
read "flat/none" rather than manufacture a signal when nothing tracks the flow out of sample.

Series are planted: a drifting uptrend (trend indicators should lean up and track it), a flat series
(nothing to find), and a drifting downtrend. Stdlib only.
Run:  python -m tests.test_flow   (from ai_backend/)
"""
from __future__ import annotations

import math
import pathlib
import sys

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
sys.path.insert(0, str(_HERE))

import flow as F            # noqa: E402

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


def series(n: int, drift: float, amp: float = 0.005) -> list:
    """A trend with a deterministic wiggle, so forward returns vary (a sharpe exists) but the trend wins."""
    bars = []
    c = 100.0
    for i in range(n):
        c *= (1.0 + drift)
        px = c * (1.0 + amp * math.sin(i / 3.0))
        hi = px * 1.004
        lo = px * 0.996
        bars.append({"date": f"2026-01-{(i % 28) + 1:02d}", "open": px, "high": hi, "low": lo,
                     "close": px, "volume": 100000})
    return bars


def flat(n: int) -> list:
    return [{"date": "2026-01-01", "open": 100.0, "high": 100.0, "low": 100.0, "close": 100.0,
             "volume": 100000} for _ in range(n)]


print("\nflow - the best indicators for THIS flow, distilled, honest about what it cannot see\n")

# ─── a drifting uptrend: the reader leans up and names a few drivers ──────────────────────────────
print("--- a drifting uptrend reads 'up', distilled to a few drivers ---")
up = F.read(series(160, 0.004), horizon=5)
check("the reader succeeds", up["ok"] is True, str(up.get("note")))
check("it reads the flow as up", up["direction"] == "up", f"{up['direction']} lean={up['lean']}")
check("the lean is positive and within [-1, 1]", 0.0 < up["lean"] <= 1.0, str(up["lean"]))
check("the horizon is carried through", up["horizonBars"] == 5)
check("the confidence is a value in the ladder", up["confidence"] in ("none", "low", "medium", "high"))
check("the drivers are distilled to at most four", isinstance(up["drivers"], list) and len(up["drivers"]) <= 4,
      str(len(up["drivers"])))
check("every driver names its indicator, parameters and measured share",
      all(("id" in d and "label" in d and "params" in d and "share" in d) for d in up["drivers"]))
check("the trial count is charged (at least the pool it searched)", up["trialsCharged"] >= 1, str(up["trialsCharged"]))

# ─── distil, don't dump: no whole-pool and no forward-probability promise ─────────────────────────
print("--- it distils rather than dumps, and promises no probability of the future ---")
_DUMP = ("signals", "pool", "allSignals", "votes", "indicators")
check("the output does not dump the whole indicator pool", not any(k in up for k in _DUMP),
      ", ".join(k for k in _DUMP if k in up))
_PROMISE = ("probability", "winProbability", "forwardProbability", "chance")
check("the output makes no forward-probability promise", not any(k in up for k in _PROMISE))
check("the note explains what the reading is", isinstance(up["note"], str) and len(up["note"]) > 0)

# ─── a flat series: it invents nothing ────────────────────────────────────────────────────────────
print("--- a flat series: read 'flat' with no confidence, never a manufactured signal ---")
fl = F.read(flat(120), horizon=5)
check("the reader succeeds on a flat series too", fl["ok"] is True, str(fl.get("note")))
check("a flat series reads flat", fl["direction"] == "flat", f"{fl['direction']} lean={fl['lean']}")
check("the lean is ~0", abs(fl["lean"]) <= F._FLAT_EPS, str(fl["lean"]))
check("confidence is none when nothing tracks the flow", fl["confidence"] == "none", fl["confidence"])
check("and it names no drivers rather than inventing them", fl["drivers"] == [], str(fl["drivers"]))

# ─── a drifting downtrend ───────────────────────────────────────────────────────────────────────
print("--- a drifting downtrend reads 'down' ---")
dn = F.read(series(160, -0.004), horizon=5)
check("a downtrend reads down", dn["direction"] == "down", f"{dn['direction']} lean={dn['lean']}")
check("the lean is negative", dn["lean"] < 0.0, str(dn["lean"]))

# ─── too little history is an honest refusal ──────────────────────────────────────────────────────
print("--- too little history is refused, not guessed ---")
few = F.read(series(40, 0.004), horizon=5)
check("too few bars is ok:False with a reason", few["ok"] is False and "80" in few["note"], str(few.get("note")))

# ─── news is annotated as a live tilt, never folded into the measured drivers ─────────────────────
print("--- news is shown beside the flow, not mixed into it ---")
with_news = F.read(series(160, 0.004), horizon=5, news={"impact": 0.5, "note": "earnings beat"})
check("a news tilt is annotated separately", isinstance(with_news.get("news"), dict))
check("it is marked as not backtested", "not backtested" in with_news["news"]["appliedAs"])
check("and it agrees with an up flow", with_news["news"]["agreesWithFlow"] is True)
check("the drivers are unchanged by news (news is not a driver)",
      all(d["id"] != "news" for d in with_news["drivers"]))

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
