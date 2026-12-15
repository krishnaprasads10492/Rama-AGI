"""
strategy_candidates.py - real candidate generation: survivors seed new strategies (Section 223.12).

Master asked that StockMind EVOLVE, not only select from a static library. This module breeds new
candidate strategies from existing ones by MUTATION and RECOMBINATION, so the search space grows.

THE ONE RULE THAT KEEPS THIS HONEST. A generator that could add candidates for free would manufacture
false winners - the multiple-comparisons trap. It cannot here: `strategy_eval` already deflates each
candidate's Sharpe by its trial count, and `strategy_rank`'s selection-noise ceiling compares the best
candidate against the best of N random tries where N is the FAMILY trial total. So every extra candidate
this proposes RAISES the bar every candidate must clear. This module therefore PROPOSES ONLY - it
attaches no score and marks every candidate `evidence: "unproven"`; it never evaluates or ranks. Evolution
widens the search; it never lowers the standard of proof.

Every candidate is re-validated through `strategy_spec.validate_spec`, so a mutation that breaks a block
rule (fast >= slow), drops the exit, or introduces a non-backtestable block is discarded, not emitted.
Generation is deterministic under a seed (reproducibility is what lets the trial count mean anything) and
deduped by `specHash`. Parentage is recorded, so a survivor's lineage is auditable.

STDLIB ONLY, like strategy_spec/strategy_library, so it is verifiable on a machine with no scientific
stack - including this one.
"""

from __future__ import annotations

import copy
import hashlib
import json
import random
from typing import Optional

# Loaded as `engine.strategy_candidates` in production and as top-level `strategy_candidates` by its own
# suite; the package __init__ pulls in numpy, which the stdlib-only tests must avoid. Same shape as
# strategy_spec's own costs import.
try:                                    # pragma: no cover - import shape, not logic
    from engine import strategy_spec as _ss
except Exception:                       # pragma: no cover
    import strategy_spec as _ss

MAX_BLOCKS = 4                          # a candidate past this stops being legible
DEFAULT_MAX_CANDIDATES = 24
_FLOAT_FACTORS = (0.8, 0.9, 1.1, 1.25)


def _usable(spec: dict) -> Optional[dict]:
    """Validate a spec and return its clean form only if it is OK and fully backtestable."""
    v = _ss.validate_spec(spec)
    if v.get("ok") and not v.get("blocked"):
        return {"spec": v["spec"], "hash": v["specHash"]}
    return None


def _param_spec(block_id: str, name: str) -> Optional[dict]:
    return (_ss.BLOCKS.get(block_id, {}).get("params", {}) or {}).get(name)


def _perturb(block_id: str, name: str, value, rng: random.Random):
    """A new, in-bounds value for one parameter, different from the old one where the range allows."""
    pspec = _param_spec(block_id, name)
    if not pspec:
        return value
    t = pspec["type"]
    if t == "int":
        lo, hi = int(pspec["min"]), int(pspec["max"])
        step = max(1, round((hi - lo) * 0.1))
        choices = [v for v in (value - step, value - 1, value + 1, value + step)
                   if lo <= v <= hi and v != value]
        if not choices:
            choices = [v for v in range(lo, hi + 1) if v != value]
        return rng.choice(choices) if choices else value
    if t == "float":
        lo, hi = float(pspec["min"]), float(pspec["max"])
        nv = round(min(hi, max(lo, value * rng.choice(_FLOAT_FACTORS))), 4)
        return nv
    if t == "enum":
        others = [o for o in pspec["options"] if o != value]
        return rng.choice(others) if others else value
    if t == "intset":
        lo, hi = int(pspec["min"]), int(pspec["max"])
        day = rng.randint(lo, hi)
        cur = set(value if isinstance(value, (list, tuple, set)) else [value])
        cur.symmetric_difference_update({day})
        return sorted(cur) or list(value)
    return value


def _mutate(clean: dict, rng: random.Random):
    """One mutation of a validated spec. Returns (raw_spec, change_description) or (None, None)."""
    sc = copy.deepcopy(clean)
    sc["sweep"] = {}                                # a generated candidate is concrete: one trial
    blocks = sc.get("entry", {}).get("blocks", [])
    # Decide between mutating an entry parameter and scaling the exit. Prefer the entry when it has a
    # mutable parameter, because that is where the strategy's behaviour actually lives.
    mutable = [(i, n) for i, b in enumerate(blocks) for n in b.get("params", {})]
    scale_exit = (not mutable) or rng.random() < 0.3
    if scale_exit:
        ex = sc.get("exit", {})
        key = rng.choice([k for k in ("stopPct", "targetPct") if ex.get(k)] or ["stopPct"])
        if not ex.get(key):
            return (None, None)
        factor = rng.choice(_FLOAT_FACTORS)
        old = ex[key]
        ex[key] = round(old * factor, 4)
        return (sc, f"exit {key} {old}->{ex[key]}")
    i, name = rng.choice(mutable)
    blk = blocks[i]
    old = blk["params"][name]
    new = _perturb(blk["id"], name, old, rng)
    blk["params"][name] = new
    return (sc, f"{blk['id']}.{name} {old}->{new}")


def _recombine(a: dict, b: dict, rng: random.Random):
    """Union the entry blocks of two specs (deduped, capped), with one parent's exit. (raw, desc)."""
    sc = copy.deepcopy(a)
    sc["sweep"] = {}
    seen = set()
    merged = []
    for blk in (a.get("entry", {}).get("blocks", []) + b.get("entry", {}).get("blocks", [])):
        if blk["id"] in seen:
            continue
        seen.add(blk["id"])
        merged.append(copy.deepcopy(blk))
        if len(merged) >= MAX_BLOCKS:
            break
    sc["entry"]["blocks"] = merged
    sc["entry"]["op"] = rng.choice(["all", "any"])
    if rng.random() < 0.5:
        sc["exit"] = copy.deepcopy(b.get("exit", sc.get("exit", {})))
    sc["name"] = f"{a.get('name', 'A')} + {b.get('name', 'B')}"
    return (sc, f"recombine [{', '.join(sorted(seen))}] op={sc['entry']['op']}")


def _short(h: str) -> str:
    return (h or "")[:8]


def _meta(name: str, side: str, origin: dict) -> dict:
    """What a generated candidate needs for the later evolve wire-in, and its honest provenance."""
    return {
        "name": name,
        "side": side,
        "evidence": "unproven",                     # NEVER "measured" until it clears the gates
        "claim": {"author": "evolved candidate", "work": "bred from the library by mutation/recombination",
                  "year": None,
                  "text": "no published provenance; to be judged on walk-forward evidence alone"},
        "origin": origin,
    }


def _seed_from(usable: list) -> int:
    h = hashlib.sha256("|".join(sorted(u["hash"] for u in usable)).encode("utf-8")).hexdigest()
    return int(h[:8], 16)


def generate(seeds: list, *, seed: Optional[int] = None,
             max_candidates: int = DEFAULT_MAX_CANDIDATES,
             max_attempts: Optional[int] = None) -> dict:
    """
    Breed new candidate strategies from `seeds`, PROPOSING ONLY.

    @param seeds  specs (raw or already-clean) to mutate and recombine. Invalid or non-backtestable
                  seeds are skipped, not an error.
    @param seed   RNG seed; defaults to a hash of the usable seeds, so results are reproducible.
    @returns {ok, candidates, seeds, attempts, note}. Each candidate:
             {id, spec, specHash, origin, meta, warnings} - no score, evidence 'unproven'.
    """
    usable = []
    for s in (seeds or []):
        u = _usable(s)
        if u:
            usable.append(u)
    if not usable:
        return {"ok": False, "reason": "no usable, backtestable seed strategy was supplied",
                "candidates": [], "seeds": 0}

    rng = random.Random(seed if seed is not None else _seed_from(usable))
    known = {u["hash"] for u in usable}
    attempts_cap = max_attempts if max_attempts is not None else max(40, max_candidates * 8)

    candidates = []
    attempts = 0
    while len(candidates) < max_candidates and attempts < attempts_cap:
        attempts += 1
        if len(usable) >= 2 and rng.random() < 0.4:
            a, b = rng.sample(usable, 2)
            raw, desc = _recombine(a["spec"], b["spec"], rng)
            op, parents = "recombine", [a["spec"].get("name"), b["spec"].get("name")]
            parent_hashes = [a["hash"], b["hash"]]
        else:
            parent = rng.choice(usable)
            raw, desc = _mutate(parent["spec"], rng)
            op, parents = "mutate", [parent["spec"].get("name")]
            parent_hashes = [parent["hash"]]
        if raw is None:
            continue
        v = _ss.validate_spec(raw)
        if not v.get("ok") or v.get("blocked"):
            continue                                # a broken breed is discarded, never emitted
        h = v["specHash"]
        if h in known:
            continue                                # genuinely new, or nothing
        known.add(h)
        clean = v["spec"]
        # Names are not unique; the parents' spec hashes are, so a kept parent's lineage can be charged
        # to the child (Section 233.1).
        origin = {"op": op, "parents": parents, "parentHashes": parent_hashes, "change": desc}
        candidates.append({
            "id": f"evolved:{_short(h)}",
            "spec": clean,
            "specHash": h,
            "origin": origin,
            "meta": _meta(clean.get("name") or "evolved", clean.get("side") or "long", origin),
            "warnings": v.get("warnings", []),
        })

    return {
        "ok": True,
        "candidates": candidates,
        "seeds": len(usable),
        "attempts": attempts,
        "note": ("proposals only - each is unproven and must clear the same gates; adding them raises "
                 "the family trial count and so the bar every candidate must beat (Section 223.12)"),
    }
