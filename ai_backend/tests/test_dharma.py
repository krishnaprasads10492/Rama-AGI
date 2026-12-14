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
# This context supplies no foul-play reading and no outcome evidence. Before Section 232 it read
# 'ok' ("Within dharmic bounds"), which is D-7: unread passed for clean.
check("a signal read without foul-play or evidence is 'unread', not 'ok'", block["concern"] == "unread",
      block["concern"])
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

# ─── v1.1: unread is never clean (Section 232.1, D-7, N4) ─────────────────────────────────────────
print("--- unread ranks above ok and below caution, and is never reported as within bounds ---")
check("the ladder is ok < unread < caution < high, exactly",
      D.CONCERN == ("ok", "unread", "caution", "high"), str(D.CONCERN))
check("unread outranks ok when the two are rolled up", D._worst(["ok", "unread", "ok"]) == "unread")
check("caution outranks unread", D._worst(["unread", "caution"]) == "caution")
check("a concern outside the ladder is treated as unread, never as ok",
      D._principle("x", "x", "fine", "r")["concern"] == "unread")

GOOD_EVIDENCE = {"scored": 64, "brierScore": 0.198, "winRatePct": 57.8, "key": "NSE:TEST@1d"}
CLEAN_FP = {"level": "clean", "intel": {"scheme": None}, "unknowns": []}
FULL = {"capital": 100_000, "positionValue": 10_000, "foulplay": CLEAN_FP,
        "evidence": GOOD_EVIDENCE, "key": "NSE:TEST@1d"}

full = D.annotate(base_signal(), FULL)
check("a signal with every input read and nothing wrong reads 'ok'", full["dharma"]["concern"] == "ok",
      str([(p["id"], p["concern"]) for p in full["dharma"]["principles"]]))
check("and only then does the counsel say 'Within dharmic bounds'",
      full["dharma"]["counsel"].startswith("Within dharmic bounds."), full["dharma"]["counsel"])

no_fp = D.annotate(base_signal(), {**FULL, "foulplay": None})
check("no foul-play reading makes ahimsa-asteya unread, not ok",
      prin(no_fp["dharma"], "ahimsa-asteya")["concern"] == "unread", str(prin(no_fp["dharma"], "ahimsa-asteya")))
check("the counsel names what was not read and does not claim bounds",
      "Not read: non-harm, non-stealing." in no_fp["dharma"]["counsel"]
      and "Within dharmic bounds" not in no_fp["dharma"]["counsel"], no_fp["dharma"]["counsel"])
unk = D.annotate(base_signal(), {**FULL, "foulplay": {"level": "unknown",
                                                       "unknowns": ["volume-spike: no volume in the feed"]}})
ua = prin(unk["dharma"], "ahimsa-asteya")
check("an unknown foul-play reading is unread, and carries what was not read",
      ua["concern"] == "unread" and "volume-spike: no volume in the feed" in ua["reason"], str(ua))
check("a 'manipulated' reading uses the display label, not the accusation",
      "trap pattern, consistent with manipulation" in aa["reason"], aa["reason"])
no_size = D.annotate(base_signal(), {**FULL, "positionValue": None})
check("no position size makes aparigraha unread", prin(no_size["dharma"], "aparigraha")["concern"] == "unread")
no_rr = D.annotate({**base_signal(), "riskRewardRatio": None}, FULL)
check("no risk-reward makes nishkama unread", prin(no_rr["dharma"], "nishkama-karma")["concern"] == "unread")

# ─── v1.1: satya cites the evidence that exists (Section 232.1, D-8) ──────────────────────────────
print("--- satya: measured, unmeasured, or no better than a coin ---")
st = prin(full["dharma"], "satya")
check("with 64 scored outcomes satya is ok and cites n, Brier and hit rate",
      st["concern"] == "ok" and "64 scored outcomes" in st["reason"] and "Brier 0.198" in st["reason"]
      and "58%" in st["reason"], str(st))
check("satya no longer claims the signal passed the strategy honesty gates",
      all("honesty gates" not in prin(x["dharma"], "satya")["reason"] for x in (full, supp, slim, out)))
no_ev = prin(D.annotate(base_signal(), {**FULL, "evidence": None})["dharma"], "satya")
check("no evidence makes satya unread: the number is the model's claim",
      no_ev["concern"] == "unread" and "the model's claim" in no_ev["reason"], str(no_ev))
small = prin(D.annotate(base_signal(), {**FULL, "evidence": {**GOOD_EVIDENCE, "scored": 19}})["dharma"], "satya")
check("19 scored outcomes is unmeasured; 20 is the floor",
      small["concern"] == "unread" and "unmeasured" in small["reason"], str(small))
at_floor = prin(D.annotate(base_signal(), {**FULL, "evidence": {**GOOD_EVIDENCE, "scored": 20}})["dharma"], "satya")
check("exactly 20 scored outcomes is measured", at_floor["concern"] == "ok", str(at_floor))
coin = prin(D.annotate(base_signal(), {**FULL, "evidence": {**GOOD_EVIDENCE, "brierScore": 0.25}})["dharma"], "satya")
check("a Brier score of 0.25 is a caution: no better than always saying 50%",
      coin["concern"] == "caution" and "50%" in coin["reason"], str(coin))
other = prin(D.annotate(base_signal(), {**FULL, "evidence": {**GOOD_EVIDENCE, "key": "NSE:OTHER@1d"}})["dharma"], "satya")
check("evidence for another measurement key is not read as this one's",
      other["concern"] == "unread" and "NSE:OTHER@1d" in other["reason"], str(other))
_out_src = (_HERE.parent / "engine" / "outcomes.py").read_text(encoding="utf-8")
check("dharma's floor equals outcomes.MIN_SAMPLES_FOR_CALIBRATION",
      f"MIN_SAMPLES_FOR_CALIBRATION = {D.MIN_SCORED}\n" in _out_src.replace("\r\n", "\n"))
check("outcomes.stats reports the count dharma reads", 'out["scored"] = int(len(df))' in _out_src)

# ─── shape: every principle is well formed ────────────────────────────────────────────────────────
print("--- every principle is well formed ---")
allp = (manip["dharma"]["principles"] + heavy["dharma"]["principles"]
        + full["dharma"]["principles"] + no_fp["dharma"]["principles"] + unk["dharma"]["principles"]
        + thin_rr["dharma"]["principles"] + supp["dharma"]["principles"])
check("every principle has an id, a name, a concern in the ladder, and a reason",
      all(p.get("id") and p.get("name") and p.get("concern") in D.CONCERN and p.get("reason") for p in allp))
check("a non-dict signal is refused rather than silently mis-read", raises_typeerror())

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
