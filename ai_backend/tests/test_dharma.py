"""
test_dharma.py - does the dharma layer INFORM without ever vetoing or altering the decision? (Section 223.11)

The one thing this layer must never do is change what master decided or impose a will of its own
(Section 223.9). So the tests assert the negative first: the decision fields come back untouched, the
input is not mutated, and there is no veto. Then each principle is shown firing on its own planted
fixture - a manipulated name on ahimsa, an over-cap position on aparigraha, a thin reward on nishkama,
a suppressed signal on satya - and the master's caps are shown overriding the defaults.

Stdlib only. Run:  python -m tests.test_dharma   (from ai_backend/)
"""
from __future__ import annotations

import pathlib
import sys

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
sys.path.insert(0, str(_HERE))

import dharma as D            # noqa: E402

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


def base_signal() -> dict:
    """A clean, healthy signal: good probability, reward covers risk, not suppressed."""
    return {
        "rank": 1, "id": "deadbeef", "type": "long", "entryPrice": 100.0, "stopLoss": 95.0,
        "t1Price": 110.0, "probability": 62, "grade": "B", "riskRewardRatio": 2.0,
        "maxRisk": 1000, "suppressed": False, "suppressReason": None, "uncertainty": 0.1,
    }


def prin(block: dict, pid: str) -> dict:
    return next((p for p in block["principles"] if p["id"] == pid), {})


def raises_typeerror() -> bool:
    try:
        D.annotate("not a dict")
        return False
    except TypeError:
        return True
    except Exception:
        return False


print("\ndharma - the principles inform, they do not decide\n")

# ─── the decision is never touched, and there is no veto ─────────────────────────────────────────
print("--- the layer annotates; it never alters the decision or vetoes it ---")
sig = base_signal()
orig = dict(sig)
out = D.annotate(sig, {"capital": 100_000, "positionValue": 10_000})
check("the input signal is not mutated", sig == orig and "dharma" not in sig)
check("every decision field comes back unchanged",
      all(out[k] == orig[k] for k in orig), "a decision field changed")
check("a dharma block is attached", isinstance(out.get("dharma"), dict))
block = out["dharma"]
check("there is NO veto field anywhere in the block", "veto" not in block and "suppress" not in block)
check("the stance says in words that it does not veto", "does not veto" in block["stance"].lower())
check("it carries exactly the four principles", len(block["principles"]) == 4
      and {p["id"] for p in block["principles"]} == {"satya", "aparigraha", "ahimsa-asteya", "nishkama-karma"})
check("a healthy signal within bounds reads as 'ok'", block["concern"] == "ok", block["concern"])
check("and the counsel still hands the decision to master", "master" in block["counsel"].lower())

# ─── ahimsa + asteya: a manipulated name is counselled for avoidance (the bright line) ───────────
print("--- ahimsa/asteya: a manipulated name reads HIGH, still without vetoing ---")
manip = D.annotate(base_signal(), {"foulplay": {"level": "manipulated",
                                                "intel": {"scheme": "pump-and-dump"}}})
aa = prin(manip["dharma"], "ahimsa-asteya")
check("the manipulated name raises ahimsa/asteya to high", aa["concern"] == "high", str(aa))
check("the reason counsels avoidance and names the harm", "avoidance" in aa["reason"]
      and "loss" in aa["reason"], aa["reason"])
check("the overall concern rolls up to high", manip["dharma"]["concern"] == "high")
check("the counsel flags HIGH but still leaves the decision to master",
      "HIGH" in manip["dharma"]["counsel"] and "master" in manip["dharma"]["counsel"].lower())
check("even at high concern the decision fields are untouched",
      manip["type"] == "long" and manip["entryPrice"] == 100.0 and "veto" not in manip["dharma"])
susp = D.annotate(base_signal(), {"foulplay": {"level": "suspect", "intel": {"scheme": "operator-ladder"}}})
check("a suspect name is a caution, not a high", prin(susp["dharma"], "ahimsa-asteya")["concern"] == "caution")

# ─── aparigraha: concentration past the cap, and a master override ───────────────────────────────
print("--- aparigraha: over-concentration is named; master's caps override the default ---")
heavy = D.annotate(base_signal(), {"capital": 100_000, "positionValue": 30_000})
ap = prin(heavy["dharma"], "aparigraha")
check("30% of capital in one name trips the 15% cap", ap["concern"] == "high", str(ap))
check("the reason shows the number and the cap", "30%" in ap["reason"] and "15% moderation cap" in ap["reason"])
relaxed = D.annotate(base_signal(), {"capital": 100_000, "positionValue": 30_000,
                                     "caps": {"maxConcentrationPct": 90.0}})
check("master's own cap overrides the default and the same size is fine",
      prin(relaxed["dharma"], "aparigraha")["concern"] == "ok", str(prin(relaxed["dharma"], "aparigraha")))
check("and the caps report their source as master-adjusted", relaxed["dharma"]["caps"]["source"] == "master-adjusted")
check("with no size given, concentration is honestly reported as unchecked, not ok-by-default",
      "not checked" in prin(D.annotate(base_signal(), {})["dharma"], "aparigraha")["reason"])

# ─── nishkama karma: a reward that does not cover the risk is a skip ──────────────────────────────
print("--- nishkama karma: a thin reward is a skip, not a chase ---")
thin_rr = D.annotate({**base_signal(), "riskRewardRatio": 0.5}, {})
nk = prin(thin_rr["dharma"], "nishkama-karma")
check("RR below the floor raises a caution", nk["concern"] == "caution", str(nk))
check("and the reason says skip rather than chase", "skip" in nk["reason"] and "chase" in nk["reason"])

# ─── satya: suppression and a slim probability are surfaced as honesty, not hidden ────────────────
print("--- satya: the engine's own suppression and a slim edge are surfaced ---")
supp = D.annotate({**base_signal(), "suppressed": True, "suppressReason": "regime mismatch"}, {})
check("a suppressed signal makes satya a caution", prin(supp["dharma"], "satya")["concern"] == "caution")
check("the reason carries the engine's own suppress reason", "regime mismatch" in prin(supp["dharma"], "satya")["reason"])
slim = D.annotate({**base_signal(), "probability": 41}, {})
check("a below-even-chance probability makes satya a caution", prin(slim["dharma"], "satya")["concern"] == "caution")
check("and it quotes the number", "41%" in prin(slim["dharma"], "satya")["reason"])

# ─── shape: every principle is well formed ────────────────────────────────────────────────────────
print("--- every principle is well formed ---")
allp = (manip["dharma"]["principles"] + heavy["dharma"]["principles"]
        + thin_rr["dharma"]["principles"] + supp["dharma"]["principles"])
check("every principle has an id, a name, a concern in the ladder, and a reason",
      all(p.get("id") and p.get("name") and p.get("concern") in D.CONCERN and p.get("reason") for p in allp))
check("a non-dict signal is refused rather than silently mis-read", raises_typeerror())

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
