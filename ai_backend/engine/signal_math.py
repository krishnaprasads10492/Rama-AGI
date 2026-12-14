"""
signal_math.py - the arithmetic of one signal, with no numpy (spec Section 231).

The ensemble answers one question, P(up). A trade asks a different one: will price reach the
target before the stop, in THIS trade's direction. A SHORT used to be graded with P(up) as its
edge, so a short the ensemble favoured 70 to 30 was issued at 24% (grade D) instead of 63%
(grade B) (Section 224.2, D-2). Every conversion from the first question to the second is here,
stdlib only, so the planted-short test runs on any Python, including one with no numpy.

Where the flip happens matters (231.1). Options and the derivative recommender blend P(up)
with a term that has no direction, or one already in the trade's frame, so only the P(up)
term may be flipped. Flipping the finished blend inverts the other term as well.
"""
from __future__ import annotations

LONG = "LONG"
SHORT = "SHORT"

# Version of the rule that produced a signal's edge. A stored SHORT without it was issued
# from P(up) and is not a claim that may be scored (Section 231.1).
EDGE_RULE = 1

GRADE_ORDER = {"A+": 4, "A": 3, "B": 2, "C": 1, "D": 0}


def _clip(x: float, lo: float, hi: float) -> float:
    """numpy.clip for one float, NaN passed through as numpy does."""
    x = float(x)
    if x != x:
        return x
    return lo if x < lo else hi if x > hi else x


def trade_edge(p_up: float, direction: str) -> float:
    """The probability that the trade's direction is right, from the ensemble's P(up)."""
    if direction == LONG:
        return float(p_up)
    if direction == SHORT:
        return 1.0 - float(p_up)
    raise ValueError(f"unknown trade direction {direction!r}; expected {LONG!r} or {SHORT!r}")


def blended_edge(p_up: float, direction: str, other: float,
                 own_weight: float, other_weight: float,
                 lo: float = 0.10, hi: float = 0.95) -> float:
    """
    own_weight * edge + other_weight * other, clipped.

    `other` must already be in the trade's frame or have no direction (the chance of reaching
    breakeven, a put's |delta|). Only the P(up) term is turned into the trade's edge.
    """
    return _clip(own_weight * trade_edge(p_up, direction) + other_weight * float(other), lo, hi)


def barrier_probability(directional_prob: float, reward: float, risk: float) -> float:
    """
    Probability of reaching the target before the stop, given the directional edge and
    the geometry of the two barriers.

    P = (p * b) / (p * b + (1 - p) * a),  where a = reward distance, b = risk distance

    Chosen because it behaves correctly at every limit:
      - p = 0.5      -> b / (a + b), the classic driftless first-passage result
      - a = b        -> p, so symmetric barriers just return the directional edge
      - p -> 1 or 0  -> 1 or 0
      - a up with b fixed -> probability falls, as a farther target must

    `directional_prob` is the TRADE'S edge (`trade_edge`), never P(up) for a short.
    It is an approximation: it assumes the edge is constant over the horizon and ignores
    volatility clustering, and it is labelled as such wherever it reaches master (Section 64).
    """
    p = _clip(directional_prob, 1e-6, 1 - 1e-6)
    a = max(float(reward), 1e-9)
    b = max(float(risk), 1e-9)
    return _clip((p * b) / (p * b + (1.0 - p) * a), 0.01, 0.99)


def grade_for(prob: float) -> str:
    return ("A+" if prob >= 0.80 else "A" if prob >= 0.70 else
            "B"  if prob >= 0.60 else "C" if prob >= 0.50 else "D")


def scorable_claim(rec: dict) -> bool:
    """
    May this stored claim be scored? Every LONG may. A SHORT only when an edge rule produced
    it: before that its probability was computed from P(up) (D-2), and a claim that was
    never the model's must not move calibration or the adaptive weight.
    """
    if (rec.get("direction") or "").upper() != SHORT:
        return True
    return int(rec.get("edgeRule") or 0) >= EDGE_RULE
