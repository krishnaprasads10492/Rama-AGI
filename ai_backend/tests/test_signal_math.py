"""
test_signal_math.py - is a SHORT graded on its own edge? (Section 231, D-2)

The planted short is the worked example of Section 224.2: P(up) = 0.30 is a short the ensemble
favours 70 to 30. With the balanced geometry (stop 1.3 ATR, T1 1.8 ATR) it must be issued at
63%, grade B. Graded with P(up) as its edge it came out at 24%, grade D.

The blend rows prove the flip sits on the P(up) term only: a put's chance of reaching breakeven
has no direction, and flipping the finished blend inverts it too.

Part one is stdlib only and runs anywhere. Part two drives dispatcher.py itself with a stubbed
ensemble, and needs numpy and pandas; where they are absent it says NOT RUN and counts nothing.
Run:  python -m tests.test_signal_math   (from ai_backend/)
"""
from __future__ import annotations

import math
import pathlib
import sys

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))

import signal_math as SM       # noqa: E402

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


def pct(x: float) -> int:
    return int(round(x * 100))


def raises_value_error(fn) -> str:
    try:
        fn()
    except ValueError as e:
        return str(e)
    return ""


# Balanced geometry from dispatcher.RISK_VARIANTS, in ATR units.
SL, T1 = 1.3, 1.8

# ─── the planted short ────────────────────────────────────────────────────────────────────────
print("--- the planted short: P(up) = 0.30 is a favoured short ---")
edge = SM.trade_edge(0.30, SM.SHORT)
p1 = SM.barrier_probability(edge, T1, SL)
check("the short's edge is P(down) = 0.70", abs(edge - 0.70) < 1e-12, str(edge))
check("T1 is issued at 63%, not 24%", pct(p1) == 63, str(pct(p1)))
check("and graded B, not D", SM.grade_for(p1) == "B", SM.grade_for(p1))
wrong = SM.barrier_probability(0.30, T1, SL)
check("the defect's own number reproduces: P(up) as the edge gives 24%, grade D",
      pct(wrong) == 24 and SM.grade_for(wrong) == "D", f"{pct(wrong)} {SM.grade_for(wrong)}")

print("--- a LONG is untouched ---")
check("a long's edge is P(up) itself", SM.trade_edge(0.62, SM.LONG) == 0.62)
check("a long at P(up) 0.70 grades exactly as the favoured short does",
      SM.barrier_probability(SM.trade_edge(0.70, SM.LONG), T1, SL) == p1)

print("--- mirror: a SHORT at p is a LONG at 1 - p, everywhere ---")
grid = [0.05, 0.2, 0.3, 0.45, 0.5, 0.55, 0.7, 0.85, 0.97]
mirror = [(p, SM.barrier_probability(SM.trade_edge(p, SM.SHORT), T1, SL),
           SM.barrier_probability(SM.trade_edge(1 - p, SM.LONG), T1, SL)) for p in grid]
check("barrier probability matches its mirror on every grid point",
      all(abs(s - l) < 1e-12 for _, s, l in mirror), str([m for m in mirror if abs(m[1] - m[2]) >= 1e-12]))
check("a short grows MORE likely as P(up) falls",
      all(a[1] < b[1] for a, b in zip(mirror[1:], mirror[:-1])))

print("--- an unknown direction is refused, not read as long ---")
msg = raises_value_error(lambda: SM.trade_edge(0.4, "short"))
check("lower-case 'short' is refused and named", "'short'" in msg, msg)
msg = raises_value_error(lambda: SM.trade_edge(0.4, None))
check("no direction is refused", "unknown trade direction" in msg, msg)

# ─── blends: only the P(up) term flips ────────────────────────────────────────────────────────
print("--- options: a put flips P(up), never the chance of reaching breakeven ---")
put = SM.blended_edge(0.30, SM.SHORT, 0.80, 0.6, 0.4)
check("put edge = 0.6 x 0.70 + 0.4 x 0.80 = 0.74", abs(put - 0.74) < 1e-12, str(put))
check("flipping the finished blend would have given 0.50", abs((1 - (0.6 * 0.30 + 0.4 * 0.80)) - 0.50) < 1e-12)
check("a better chance of breakeven raises the put's edge, it does not lower it",
      SM.blended_edge(0.30, SM.SHORT, 0.85, 0.6, 0.4) > put)

print("--- a CALL's blend is bit-identical to the formula it replaced ---")
def old_clip(x, lo, hi):
    return max(lo, min(hi, x))
same_opt = all(SM.blended_edge(p, SM.LONG, r, 0.6, 0.4) == old_clip(p * 0.6 + r * 0.4, 0.10, 0.95)
               for p in grid for r in (0.1, 0.33, 0.5, 0.9))
same_der = all(SM.blended_edge(p, SM.LONG, d, 0.7, 0.3) == old_clip(p * 0.7 + d * 0.3, 0.10, 0.95)
               for p in grid for d in (0.05, 0.4, 0.5, 0.95))
check("options CE: 0.6 P(up) + 0.4 reach, clipped to [0.10, 0.95]", same_opt)
check("derivative CE: 0.7 P(up) + 0.3 |delta|, clipped to [0.10, 0.95]", same_der)
check("the blend stays inside its clip", all(0.10 <= SM.blended_edge(p, d, r, 0.6, 0.4) <= 0.95
      for p in (0.0, 1.0) for d in (SM.LONG, SM.SHORT) for r in (0.0, 1.0)))

# ─── the barrier itself (also in test_defects, which needs numpy) ─────────────────────────────
print("--- barrier_probability keeps every limit ---")
check("symmetric barriers return the edge", abs(SM.barrier_probability(0.62, 1.0, 1.0) - 0.62) < 1e-9)
check("no edge gives b / (a + b)", abs(SM.barrier_probability(0.5, 3.0, 1.0) - 0.25) < 1e-9)
check("a farther target is less likely", SM.barrier_probability(0.6, 4.0, 1.0) < SM.barrier_probability(0.6, 2.0, 1.0))
check("a wider stop makes the target more likely",
      SM.barrier_probability(0.6, 2.0, 2.0) > SM.barrier_probability(0.6, 2.0, 1.0))
check("bounded away from 0 and 1", 0 < SM.barrier_probability(0.999, 100, 0.01) < 1
      and 0 < SM.barrier_probability(0.001, 0.01, 100) < 1)
check("NaN passes through, as numpy.clip did", math.isnan(SM.barrier_probability(float("nan"), 1.0, 1.0)))

print("--- the grade ladder ---")
check("0.80 A+, 0.70 A, 0.60 B, 0.50 C, below D",
      [SM.grade_for(x) for x in (0.80, 0.70, 0.60, 0.50, 0.4999)] == ["A+", "A", "B", "C", "D"])
check("GRADE_ORDER ranks the same ladder", sorted(SM.GRADE_ORDER, key=SM.GRADE_ORDER.get) == ["D", "C", "B", "A", "A+"])

# ─── stored claims ────────────────────────────────────────────────────────────────────────────
print("--- a SHORT stored before the edge rule is not scored ---")
check("a long with no rule is scorable", SM.scorable_claim({"direction": "LONG"}))
check("a short with no rule is NOT scorable", not SM.scorable_claim({"direction": "SHORT"}))
check("a short with edgeRule 0 is NOT scorable", not SM.scorable_claim({"direction": "SHORT", "edgeRule": 0}))
check("a short under edge rule 1 is scorable", SM.scorable_claim({"direction": "SHORT", "edgeRule": SM.EDGE_RULE}))
check("a lower-case short with no rule is NOT scorable", not SM.scorable_claim({"direction": "short"}))
check("a record with no direction is left to the other filters", SM.scorable_claim({}))

# ─── part two: dispatcher itself ──────────────────────────────────────────────────────────────
print("--- dispatcher with a stubbed ensemble (needs numpy and pandas) ---")
sys.path.insert(0, str(_HERE.parent))
try:
    from engine import dispatcher as DSP   # noqa: E402
    engine_reason = ""
except Exception as e:                      # ImportError, or a missing wheel underneath it
    DSP = None
    engine_reason = f"{type(e).__name__}: {e}"

if DSP is None:
    print(f"  NOT RUN  dispatcher rows: {engine_reason}")
else:
    class _Stub:
        def __init__(self, p): self.p = p
        def ensemble_predict(self, features, feature_map=None):
            return {"probability": self.p, "reasons": [], "model_probs": {}}

    def spot(p_up, direction="both", weight=0.8):
        DSP.MODEL_REGISTRY = _Stub(p_up)
        DSP.get_ohlcv = lambda params: (None, False)
        DSP.build_feature_map = lambda df, s, e: {"atr14_pct": 0.01}
        # An explicit weight other than 1.0 is used as given, so nothing reads the outcome log.
        params = {"symbol": "TEST", "basePrice": 100.0, "capital": 100000, "riskPct": 1,
                  "direction": direction, "predictionMode": "realworld", "adaptiveWeight": weight}
        return DSP._spot_signals(params, ctx={})

    s = DSP._build_signal(1, 0.70, SM.SHORT, 100.0, 101.3, 98.2, 97.0, 95.5, 100000, 1, [])
    check("_build_signal takes the edge as given: T1 63%, grade B", s["t1Probability"] == 63 and s["grade"] == "B",
          f'{s["t1Probability"]} {s["grade"]}')
    check("directionalProbability is the short's own view, 70", s["directionalProbability"] == 70)
    check("every signal carries edgeRule", s.get("edgeRule") == SM.EDGE_RULE)

    sigs = spot(0.30)
    check("P(up) 0.30 in mode 'both' issues shorts", sigs and all(x["type"] == SM.SHORT for x in sigs))
    check("the weight scales the short's edge: 0.70 x 0.8 = 56, not 1 - 0.24",
          all(x["directionalProbability"] == 56 for x in sigs), str([x["directionalProbability"] for x in sigs]))
    up = spot(0.55)
    check("P(up) 0.55 with weight 0.8 stays LONG (it used to read 0.44 and turn short)",
          up and all(x["type"] == SM.LONG for x in up), str([x["type"] for x in up]))
    check("and its edge is 0.55 x 0.8 = 44, unchanged for a long",
          all(x["directionalProbability"] == 44 for x in up))

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
