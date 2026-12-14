"""
dharma.py - the sages' principles laid over a recommendation as an ANNOTATION, never a veto (Section 223.11).

Master's doctrine (Section 223.9): the app is a will-less tool of maximum capability; MASTER holds the
will and decides the utilisation. So this layer INFORMS and never overrules. It takes one signal from
the engine's own contract, reads it against four principles drawn from the Indian traditions, and
returns the signal UNCHANGED with a `dharma` block attached. There is no veto field, and no decision
field is touched - the doctrine enforced in code rather than merely written down.

The principles, each a CONCRETE reading rather than a sentiment:
  - SATYA (truth) - is the edge honestly measured? It surfaces the engine's OWN suppression and a
    below-even-chance probability, and it cites the resolved-outcome evidence that exists for this
    measurement key - or says the edge is unmeasured (Section 232.1, D-8).
  - APARIGRAHA (non-greed) - concentration and leverage measured against conservative, master-tunable
    caps, so a bet that could ruin is named as such even when it would be "optimal".
  - AHIMSA + ASTEYA (non-harm, non-stealing) - the bright line of 223.4: a name that reads as a trap
    pattern is counselled for avoidance, because profiting there needs the next person's loss.
  - NISHKAMA KARMA (Gita 2.47 - action unattached to the fruit) - follow the plan by rule; reward that
    does not cover risk is a skip, not a chase.

UNREAD IS NEVER CLEAN (Section 232.1, N4). A principle whose input is missing reads `unread`, which
ranks above `ok`, and the counsel names it. "Within dharmic bounds" is said only when every principle
was read.

CONSERVATIVE DEFAULT CAPS, provisional and master-tunable (223.9 d): the numbers below are what the
annotation MEASURES AGAINST and reports, not limits it enforces. Master sets the real values from
studied inputs via `context["caps"]`.

STDLIB ONLY, like foulplay/strategy_factory, so it runs and tests where numpy/pandas are not installed.
It operates on the plain signal dict, so it is decoupled from the engine runtime and the wire-in (into
`dispatcher.generate_signals`) is a thin additive call that lands on an engine-capable machine.
"""

from __future__ import annotations

from typing import Optional

# Ordered: `unread` ranks above `ok` and below `caution`.
CONCERN = ("ok", "unread", "caution", "high")

# Conservative DEFAULTS, provisional and master-tunable (Section 223.9 d). Measured against and
# reported, never enforced; master sets the real numbers via context["caps"].
DEFAULT_CAPS = {
    "maxConcentrationPct": 15.0,   # aparigraha: no more than this share of capital in one name
    "maxLeverage": 1.0,            # aparigraha / yukta: no leverage by default
    "minRiskReward": 1.0,          # nishkama karma: reward should at least cover risk
}

# Below this many scored outcomes the edge is unmeasured. Equal to outcomes.MIN_SAMPLES_FOR_CALIBRATION,
# which this module cannot import (outcomes needs numpy); the suite pins the two together.
MIN_SCORED = 20
# A Brier score of 0.25 is what always forecasting 50% earns: no better than an even guess.
COIN_BRIER = 0.25

STANCE = ("Rama annotates with the principles; it informs, it does not veto. The will and the "
          "decision are master's (Section 223.9).")


def _num(x) -> Optional[float]:
    try:
        v = float(x)
        return v if v == v else None              # NaN -> None
    except (TypeError, ValueError):
        return None


def _worst(concerns: list) -> str:
    rank = {c: i for i, c in enumerate(CONCERN)}
    return max(concerns, key=lambda c: rank.get(c, rank["unread"])) if concerns else "unread"


def _principle(pid: str, name: str, concern: str, reason: str) -> dict:
    return {"id": pid, "name": name,
            "concern": concern if concern in CONCERN else "unread", "reason": reason}


def _satya(signal: dict, ctx: dict) -> dict:
    """Is the edge honestly measured? Suppression, a slim probability, then the evidence that exists."""
    name = "truth"
    if signal.get("suppressed") is True:
        why = signal.get("suppressReason") or "no reason given"
        return _principle("satya", name, "caution",
                          f"the engine suppressed this signal ({why}); its edge is not honestly actionable")
    prob = _num(signal.get("probability"))
    if prob is None:
        return _principle("satya", name, "unread", "the signal carries no probability to weigh")
    if prob < 50:
        return _principle("satya", name, "caution",
                          f"the measured probability is {int(prob)}%, below an even chance")
    ev = ctx.get("evidence")
    if not isinstance(ev, dict):
        return _principle("satya", name, "unread",
                          f"no resolved-outcome evidence was supplied, so {int(prob)}% is the model's "
                          "claim, not a measured one")
    want = ctx.get("key") or signal.get("key")
    if ev.get("key") and want and ev.get("key") != want:
        return _principle("satya", name, "unread",
                          f"the evidence supplied is for {ev.get('key')}, not {want}")
    n = int(_num(ev.get("scored")) or 0)
    brier = _num(ev.get("brierScore"))
    hit = _num(ev.get("winRatePct"))
    if n < MIN_SCORED or brier is None:
        return _principle("satya", name, "unread",
                          f"unmeasured: {n} scored outcomes for this key, fewer than the {MIN_SCORED} "
                          "calibration needs")
    hit_txt = f", hit rate {hit:.0f}%" if hit is not None else ""
    if brier >= COIN_BRIER:
        return _principle("satya", name, "caution",
                          f"measured on {n} scored outcomes: Brier {brier:.3f}{hit_txt}, no better than "
                          "always saying 50%")
    return _principle("satya", name, "ok", f"measured on {n} scored outcomes: Brier {brier:.3f}{hit_txt}")


def _aparigraha(signal: dict, ctx: dict, caps: dict) -> dict:
    """Concentration and leverage against the caps. A bet that could ruin is named, not enabled."""
    cap_pct = _num(caps.get("maxConcentrationPct"))
    max_lev = _num(caps.get("maxLeverage"))
    capital = _num(ctx.get("capital"))
    pos = _num(ctx.get("positionValue"))
    existing = _num(ctx.get("existingExposureValue")) or 0.0
    gross = _num(ctx.get("grossExposure"))
    concern = "ok"
    notes = []

    if capital and capital > 0 and pos is not None:
        pct = (pos + existing) / capital * 100.0
        if cap_pct is not None and pct > cap_pct:
            concern = "high"
            notes.append(f"this would put {pct:.0f}% of capital in one name, past the "
                         f"{cap_pct:.0f}% moderation cap")
        elif cap_pct is not None:
            notes.append(f"{pct:.0f}% of capital in this name, within the {cap_pct:.0f}% cap")
        else:
            notes.append(f"{pct:.0f}% of capital in this name")
    else:
        concern = "unread"
        notes.append("position size not provided, so concentration was not checked")

    if capital and capital > 0 and gross is not None and max_lev is not None:
        lev = gross / capital
        if lev > max_lev:
            concern = "high"
            notes.append(f"gross exposure is {lev:.2f}x capital, past the {max_lev:.2f}x ceiling")

    return _principle("aparigraha", "non-greed", concern, "; ".join(notes))


def _ahimsa_asteya(ctx: dict) -> dict:
    """The bright line of 223.4, read off the foulplay assessment if one was supplied."""
    name = "non-harm, non-stealing"
    fp = ctx.get("foulplay")
    if not isinstance(fp, dict):
        return _principle("ahimsa-asteya", name, "unread",
                          "no foul-play reading was supplied for this name, so it was not read")
    level = fp.get("level")
    scheme = (fp.get("intel") or {}).get("scheme")
    tag = f" ({scheme})" if scheme else ""
    if level == "manipulated":
        label = fp.get("label") or "trap pattern, consistent with manipulation"
        return _principle("ahimsa-asteya", name, "high",
                          f"this name reads as a {label}{tag}; dharma counsels avoidance - "
                          "profiting here would require the next person's loss")
    if level == "suspect":
        return _principle("ahimsa-asteya", name, "caution",
                          f"this name shows possible manipulation footprints{tag}; treat it with caution")
    if level == "watch":
        return _principle("ahimsa-asteya", name, "ok",
                          "only watch-level footprints on this name, nothing conclusive")
    if level == "clean":
        return _principle("ahimsa-asteya", name, "ok", "no foul-play footprints on the data read")
    unread = "; ".join(fp.get("unknowns") or []) or "insufficient data"
    return _principle("ahimsa-asteya", name, "unread", f"foul-play could not be read here: {unread}")


def _nishkama(signal: dict, caps: dict) -> dict:
    """Process over outcome: a reward that does not cover the risk is a skip, not a chase."""
    name = "action without attachment to the fruit"
    rr = _num(signal.get("riskRewardRatio"))
    min_rr = _num(caps.get("minRiskReward"))
    if rr is None:
        return _principle("nishkama-karma", name, "unread",
                          "the signal carries no risk-reward, so reward against risk was not checked")
    if min_rr is not None and rr < min_rr:
        return _principle("nishkama-karma", name, "caution",
                          f"reward does not cover risk (RR {rr:.2f} < {min_rr:.2f}); by rule this is "
                          "a skip, not a chase")
    return _principle("nishkama-karma", name, "ok",
                      "follow the plan - the stop and targets are rules to hold by discipline, not to "
                      "abandon on a wiggle")


def annotate(signal: dict, context: Optional[dict] = None) -> dict:
    """
    Lay the principles over one signal as an ANNOTATION.

    Returns the signal UNCHANGED plus a `dharma` block. The input is not mutated, no decision field is
    touched, and there is no veto - the 223.9 doctrine in code (the tool informs; master decides).

    @param signal   one dict from the engine's signal contract (dispatcher._build_signal).
    @param context  optional: {capital, positionValue, existingExposureValue, grossExposure,
                    foulplay (a foulplay.assess result), evidence (an outcomes.stats result for this
                    key), key, caps (master's overrides)}.
    @returns a shallow copy of `signal` with `signal["dharma"]` attached.
    """
    if not isinstance(signal, dict):
        raise TypeError("dharma.annotate expects a signal dict")
    ctx = context or {}
    overrides = ctx.get("caps") or {}
    caps = {**DEFAULT_CAPS, **overrides}

    principles = [
        _satya(signal, ctx),
        _aparigraha(signal, ctx, caps),
        _ahimsa_asteya(ctx),
        _nishkama(signal, caps),
    ]
    concern = _worst([p["concern"] for p in principles])
    highs = [p["name"] for p in principles if p["concern"] == "high"]
    cautions = [p["name"] for p in principles if p["concern"] == "caution"]
    unread = [p["name"] for p in principles if p["concern"] == "unread"]
    parts = []
    if highs:
        parts.append("Dharma raises a HIGH concern on " + ", ".join(highs) + ".")
    elif cautions:
        parts.append("Dharma notes caution on " + ", ".join(cautions) + ".")
    if unread:
        parts.append("Not read: " + ", ".join(unread) + ".")
    if not parts:
        parts.append("Within dharmic bounds.")
    counsel = " ".join(parts) + " The decision remains master's."

    out = dict(signal)                              # shallow copy: the input is never mutated
    out["dharma"] = {
        "principles": principles,
        "concern": concern,
        "counsel": counsel,
        "caps": {**caps, "source": "master-adjusted" if overrides else "default"},
        "stance": STANCE,
    }
    return out
