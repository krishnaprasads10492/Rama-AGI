"""
test_strategy_candidates.py - does generation widen the search WITHOUT lowering the standard? (Section 223.12)

The generator's one job is to propose new, valid, genuinely-new candidate strategies and NOTHING else -
no score, no evidence, no ranking. So the tests assert: every candidate validates and is backtestable,
mutation stays within the block bounds, recombination mixes both parents and respects the block cap,
output is deterministic under a seed and deduped, and the generator attaches no performance claim (every
candidate is 'unproven'). Seeds are built from the real library so the shapes are realistic.

Stdlib only. Run:  python -m tests.test_strategy_candidates   (from ai_backend/)
"""
from __future__ import annotations

import pathlib
import sys

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
sys.path.insert(0, str(_HERE))

import strategy_spec as SS            # noqa: E402
import strategy_library as LIB        # noqa: E402
import strategy_candidates as GEN     # noqa: E402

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


def seed_spec(tid: str) -> dict:
    raw = LIB.build(tid, symbol="RELIANCE", exchange="NSE", interval="1d",
                    capital=100000.0, risk_pct=1.0, include_sweep=False)
    v = SS.validate_spec(raw)
    assert v["ok"] and not v["blocked"], f"seed {tid} is not usable: {v['errors']} {v['blocked']}"
    return v["spec"]


def within_bounds(spec: dict) -> bool:
    for blk in spec.get("entry", {}).get("blocks", []):
        pspecs = SS.BLOCKS.get(blk["id"], {}).get("params", {})
        for name, val in blk.get("params", {}).items():
            ps = pspecs.get(name)
            if not ps:
                continue
            if ps["type"] in ("int", "float") and not (ps["min"] <= val <= ps["max"]):
                return False
            if ps["type"] == "enum" and val not in ps["options"]:
                return False
    return True


print("\nstrategy_candidates - evolution widens the search, never lowers the bar\n")

seedA = seed_spec("livermore_breakout")
seedB = seed_spec("wyckoff_volume_breakout")
seeds = [seedA, seedB]
seed_hashes = {SS.validate_spec(s)["specHash"] for s in seeds}

# ─── it generates valid, backtestable, genuinely-new candidates ──────────────────────────────────
print("--- every candidate is valid, backtestable, and new ---")
res = GEN.generate(seeds, seed=7, max_candidates=24)
check("generation succeeds and proposes candidates", res["ok"] and len(res["candidates"]) >= 8,
      str(res.get("reason") or len(res["candidates"])))
cands = res["candidates"]
check("every candidate re-validates as OK", all(SS.validate_spec(c["spec"])["ok"] for c in cands))
check("every candidate is fully backtestable (no refused block)",
      all(not SS.validate_spec(c["spec"])["blocked"] for c in cands))
check("every candidate stays within the block parameter bounds", all(within_bounds(c["spec"]) for c in cands))
check("no candidate duplicates a seed", all(c["specHash"] not in seed_hashes for c in cands))
check("no two candidates are identical", len({c["specHash"] for c in cands}) == len(cands))
check("every candidate keeps the block count legible (<= MAX_BLOCKS)",
      all(len(c["spec"]["entry"]["blocks"]) <= GEN.MAX_BLOCKS for c in cands))
check("every candidate is concrete - no sweep, so it adds exactly one trial",
      all(not c["spec"].get("sweep") for c in cands))

# ─── proposes only: no score, no evidence, marked unproven (the honesty rule) ─────────────────────
print("--- the generator proposes only: no score, nothing claimed as measured ---")
_BANNED = ("sharpe", "score", "winRate", "payoff", "oos", "inSample", "outOfSample", "ranked")
check("no candidate spec carries a performance field",
      all(not any(k in c["spec"] for k in _BANNED) for c in cands))
check("every candidate is marked evidence 'unproven', never 'measured'",
      all(c["meta"]["evidence"] == "unproven" for c in cands))
check("the claim is honest about having no published provenance",
      all("no published provenance" in c["meta"]["claim"]["text"] for c in cands))
check("every candidate records its parentage for audit",
      all(c["origin"]["op"] in ("mutate", "recombine") and c["origin"]["parents"] and c["origin"]["change"]
          for c in cands))
check("the result note names the honesty property", "raises the" in res["note"] and "bar" in res["note"])

# ─── recombination mixes both parents ─────────────────────────────────────────────────────────────
print("--- recombination mixes both parents; mutation changes exactly one thing ---")
recs = [c for c in cands if c["origin"]["op"] == "recombine"]
muts = [c for c in cands if c["origin"]["op"] == "mutate"]
check("at least one recombination was produced", len(recs) >= 1, str(len(recs)))
if recs:
    r = recs[0]
    ids = {b["id"] for b in r["spec"]["entry"]["blocks"]}
    a_ids = {b["id"] for b in seedA["entry"]["blocks"]}
    b_ids = {b["id"] for b in seedB["entry"]["blocks"]}
    check("a recombination's blocks are drawn from the two parents", ids <= (a_ids | b_ids) and len(ids) >= 2, str(ids))
    check("and it names two parents", len(r["origin"]["parents"]) == 2)
check("at least one mutation was produced", len(muts) >= 1, str(len(muts)))

# ─── deterministic and seedable ───────────────────────────────────────────────────────────────────
print("--- generation is deterministic under a seed, and the seed changes the result ---")
again = GEN.generate(seeds, seed=7, max_candidates=24)
check("the same seed yields the same candidates",
      [c["specHash"] for c in again["candidates"]] == [c["specHash"] for c in cands])
other = GEN.generate(seeds, seed=99, max_candidates=24)
check("a different seed yields a different set",
      {c["specHash"] for c in other["candidates"]} != {c["specHash"] for c in cands})
default1 = GEN.generate(seeds, max_candidates=12)
default2 = GEN.generate(seeds, max_candidates=12)
check("with no seed, the default is still reproducible (hash of the seeds)",
      [c["specHash"] for c in default1["candidates"]] == [c["specHash"] for c in default2["candidates"]])

# ─── honest edges ───────────────────────────────────────────────────────────────────────────────
print("--- honest edges: no seeds, and an unusable seed ---")
empty = GEN.generate([])
check("no seeds is a clean refusal, not a crash", empty["ok"] is False and empty["candidates"] == [])
mixed = GEN.generate([seedA, {}, {"entry": {"blocks": []}}], seed=1, max_candidates=6)
check("an unusable seed is skipped, the good one is still used", mixed["ok"] and mixed["seeds"] == 1,
      str(mixed.get("seeds")))

# ─── survivors seed the generator: breeding from what worked (Section 223.15) ─────────────────────
print("--- a survivor can seed the generator, and parentage is tracked ---")
survivor = SS.validate_spec({
    "name": "SURVIVOR-X", "symbol": "RELIANCE", "exchange": "NSE", "interval": "1d", "side": "long",
    "entry": {"op": "all", "blocks": [{"id": "rsi_band", "params": {"period": 10, "level": 35, "side": "below"}}]},
    "exit": {"stopPct": 2.5, "targetPct": 8.0, "maxBars": 30}, "sizing": {"capital": 200000, "riskPct": 1.0},
})
check("the survivor fixture is a valid, backtestable spec", survivor["ok"] and not survivor["blocked"],
      str(survivor["errors"]) + str(survivor["blocked"]))
survivor = survivor["spec"]
only = GEN.generate([survivor], seed=1, max_candidates=10)
check("a single survivor seed is used (a seed pool of one)", only["ok"] and only["seeds"] == 1)
check("every candidate bred from one seed is a mutation of THAT survivor, named as its parent",
      all(c["origin"]["op"] == "mutate" and c["origin"]["parents"] == ["SURVIVOR-X"] for c in only["candidates"]),
      str([c["origin"]["parents"] for c in only["candidates"][:3]]))
check("adding a survivor to a library seed grows the seed pool",
      GEN.generate([seedA])["seeds"] == 1 and GEN.generate([seedA, survivor])["seeds"] == 2)

# ─── parents are traceable by hash, so a lineage can be charged (Section 233.1) ───────────────────
print("--- every candidate names its parents' spec hashes ---")
surv_hash = SS.validate_spec(survivor)["specHash"]
check("a mutation of the survivor carries exactly the survivor's spec hash",
      all(c["origin"]["parentHashes"] == [surv_hash] for c in only["candidates"]),
      str([c["origin"].get("parentHashes") for c in only["candidates"][:2]]))
seed_hashes = {SS.validate_spec(s)["specHash"] for s in seeds}
check("every candidate's parent hashes are hashes of the seeds it was bred from, one per named parent",
      all(len(c["origin"]["parentHashes"]) == len(c["origin"]["parents"])
          and set(c["origin"]["parentHashes"]) <= seed_hashes for c in cands))
check("a recombination names two distinct parent hashes",
      all(len(set(c["origin"]["parentHashes"])) == 2 for c in recs) if recs else False)

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
