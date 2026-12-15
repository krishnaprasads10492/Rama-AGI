"""
test_strategy_journal.py - is every strategy change recorded, with what changed and why? (Section 234.5)

Master asked for a record of strategies "created and modified, modified date, modification, any
strategy losing value ... upgradation/decline or change of strategy from the on date due reason".
The book keeps the current state; the journal keeps every change. So these tests drive the BOOK's own
writers (keep, re-evolve, refresh, retire, restore, remove) and the replacement act, and read what
they left in the journal: the kind, the field-level change, the reason with its numbers, and that a
line once written is never rewritten.

Stdlib only. Run:  python -m tests.test_strategy_journal   (from ai_backend/)
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import sys
import tempfile

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
sys.path.insert(0, str(_HERE))

import strategy_book as B          # noqa: E402
import strategy_journal as J       # noqa: E402
import strategy_service as SV      # noqa: E402
import strategy_spec as SS         # noqa: E402
import strategy_library as LIB     # noqa: E402
import synthetic_bars as SB        # noqa: E402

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


def spec_of(tid: str, stop=None) -> dict:
    s = LIB.build(tid, symbol="TEST", interval="1d", capital=200000, risk_pct=1.0, include_sweep=False)
    if stop is not None:
        s["exit"]["stopPct"] = stop
    return SS.validate_spec(s)["spec"]


def row(spec: dict, name: str, klass: str = "unproven", trades: int = 40, hit: float = 0.55) -> dict:
    return {"id": name, "template": name, "name": name, "verdictClass": klass, "stored": spec,
            "measurement": {"trades": trades, "hitRate": hit, "expectancyPct": 0.4, "nTrials": 3},
            "candidatesCompared": 12}


def kinds(root: str, sid: str) -> list:
    return [e["kind"] for e in J.read(root, sid)[0]]


print("\nstrategy_journal - every strategy change, and why\n")

# ─── what changed, field by field ─────────────────────────────────────────────────────────────────
print("--- spec_changes names the modification itself ---")
a = spec_of("livermore_breakout")
b = json.loads(json.dumps(a))
b["exit"]["stopPct"] = 4.5
b["entry"]["blocks"][0]["params"]["lookback"] = 30
ch = {c["field"]: (c["from"], c["to"]) for c in J.spec_changes(a, b)}
check("a parameter change inside a block is named with its old and new value",
      ch.get("entry.block.breakout.lookback") == (20, 30), str(ch))
check("an exit change is named", ch.get("exit.stopPct") == (3.0, 4.5), str(ch))
check("nothing else is reported", len(ch) == 2, str(ch))
c2 = json.loads(json.dumps(a))
c2["entry"]["blocks"] = list(reversed(c2["entry"]["blocks"]))
check("reordering the blocks is not a change", J.spec_changes(a, c2) == [])
c3 = json.loads(json.dumps(a))
c3["entry"]["blocks"].append({"id": "rsi_band", "params": {"period": 14, "level": 30, "side": "below"}})
added = [c for c in J.spec_changes(a, c3) if c["field"] == "entry.block.rsi_band"]
check("an added indicator is named as added", len(added) == 1 and added[0]["from"] is None and added[0]["to"]["period"] == 14)
check("the sweep and the display name are not modifications",
      J.spec_changes(a, dict(a, name="renamed", sweep={"x": [1, 2]})) == [])

# ─── what it is made of ───────────────────────────────────────────────────────────────────────────
print("--- the composition card names the ingredients and invents no weight ---")
comp = J.composition(a)
check("each indicator is named with its label and parameters",
      [x["id"] for x in comp["blocks"]] == ["breakout", "higher_structure"]
      and comp["blocks"][0]["label"] == SS.BLOCKS["breakout"]["label"] and comp["blocks"][0]["params"]["lookback"] == 20,
      str(comp["blocks"]))
check("every contribution reads 'not measured' until it is measured",
      all(x["contribution"] == "not measured" for x in comp["blocks"]) and comp["news"] == "not measured")
check("no percentage or weight field appears anywhere on the card",
      "weight" not in json.dumps(comp).lower() and "%" not in json.dumps(comp))
check("the instrument, side, interval and exits are on the card",
      comp["instrument"] == "equity_delivery" and comp["side"] == "long" and comp["interval"] == "1d"
      and comp["exit"]["stopPct"] == 3.0 and comp["entryRule"] == "every condition", str(comp))

# ─── the book's own writers journal what they did ─────────────────────────────────────────────────
ROOT = tempfile.mkdtemp(prefix="rama-journal-")
try:
    print("--- keep writes 'created'; a child of a kept strategy also writes 'descended' ---")
    parent = B.upsert_from_evolution(ROOT, row(a, "PARENT"), symbol="TEST", exchange="NSE", interval="1d",
                                     bars=1500, last_bar="2020-06-01",
                                     lineage={"root": None, "parents": [], "generation": 0, "trials": 40, "compared": 12})
    pid = parent["id"]
    check("keeping a strategy records 'created'", kinds(ROOT, pid) == ["created"], str(kinds(ROOT, pid)))
    created = J.read(ROOT, pid)[0][0]
    check("the created event carries the composition card as it was when kept",
          created["composition"]["blocks"][0]["id"] == "breakout")
    check("and the measurement key, the reason and the state",
          created["key"] == "NSE:TEST@1d" and created["reason"]["by"] == "master" and created["state"]["status"] == "watch")
    child = B.upsert_from_evolution(ROOT, row(b, "CHILD"), symbol="TEST", exchange="NSE", interval="1d",
                                    bars=1500, last_bar="2020-09-01",
                                    lineage={"root": pid, "parents": [pid], "generation": 1, "trials": 540, "compared": 72},
                                    origin_change="breakout.lookback 20->30; stopPct x1.5")
    cid = child["id"]
    check("a child records 'created' then 'descended'", kinds(ROOT, cid) == ["created", "descended"], str(kinds(ROOT, cid)))
    desc = J.read(ROOT, cid)[0][1]
    dch = {c["field"]: (c["from"], c["to"]) for c in desc["changes"]}
    check("'descended' names what changed from its parent, field by field",
          dch.get("entry.block.breakout.lookback") == (20, 30) and dch.get("exit.stopPct") == (3.0, 4.5), str(dch))
    check("and why: the generator's own description, with the generation and the parent",
          desc["reason"]["text"] == "breakout.lookback 20->30; stopPct x1.5"
          and desc["reason"]["numbers"] == {"generation": 1, "parent": pid}, str(desc["reason"]))

    print("--- re-evolving records what moved; the same figures record nothing ---")
    B.upsert_from_evolution(ROOT, row(a, "PARENT", trades=52, hit=0.58), symbol="TEST", exchange="NSE", interval="1d",
                            bars=1600, last_bar="2020-07-01")
    rm = [e for e in J.read(ROOT, pid)[0] if e["kind"] == "re-measured"]
    rch = {c["field"]: (c["from"], c["to"]) for c in rm[0]["changes"]} if rm else {}
    check("a re-evolve of the same strategy records 're-measured' with the figures that moved",
          len(rm) == 1 and rch.get("outOfSample.trades") == (40, 52) and rch.get("outOfSample.winRate") == (0.55, 0.58)
          and rch.get("lastBar") == ("2020-06-01", "2020-07-01"), str(rch))
    B.upsert_from_evolution(ROOT, row(a, "PARENT", trades=52, hit=0.58), symbol="TEST", exchange="NSE", interval="1d",
                            bars=1600, last_bar="2020-07-01")
    check("re-evolving to identical figures adds no event", kinds(ROOT, pid).count("re-measured") == 1)

    print("--- a forward test that moves is recorded; a decline is named with its numbers ---")
    bars = SB.trend_series(1500, seed=1)
    loser = spec_of("bollinger_reversion")
    lk = B.upsert_from_evolution(ROOT, row(loser, "LOSER"), symbol="TEST", exchange="NSE", interval="1d",
                                 bars=1500, last_bar=bars[300]["date"])
    cost, _ = SV.cost_for(loser, bars)
    r1 = B.refresh(ROOT, lk["id"], bars, cost)
    lev = J.read(ROOT, lk["id"])[0]
    check("the refresh itself succeeded and did not report a journal error",
          r1["ok"] and "journalError" not in r1 and r1["status"] == B.DECAYING, str(r1))
    check("the forward test is recorded with its trades and expectancy",
          any(e["kind"] == "forward-test" and e["reason"]["numbers"]["forwardTrades"] >= 10 for e in lev),
          str([e["kind"] for e in lev]))
    dec = [e for e in lev if e["kind"] == "declined"]
    check("watch -> decaying is recorded as 'declined', the strategy losing value",
          len(dec) == 1 and dec[0]["changes"] == [{"field": "status", "from": "watch", "to": "decaying"}], str(dec))
    check("and the decline says why, with the numbers that moved it",
          bool(dec) and "does not pay after costs" in dec[0]["reason"]["text"]
          and dec[0]["reason"]["numbers"]["expectancyPct"] < 0, str(dec[0]["reason"] if dec else None))
    n_before = len(lev)
    B.refresh(ROOT, lk["id"], bars, cost)
    check("refreshing on the same bars, where nothing moved, writes nothing", len(J.read(ROOT, lk["id"])[0]) == n_before)

    up_entry = {"id": "x", "name": "X", "symbol": "TEST", "exchange": "NSE", "interval": "1d", "status": "holding",
                "current": {"forwardTrades": 14, "verdict": {"expectancy_pct": 0.9}}, "baseline": {}}
    ups = J.on_forward(ROOT, up_entry, "watch", 9, 0.2)
    check("watch -> holding is recorded as 'upgraded'", [e["kind"] for e in ups] == ["forward-test", "upgraded"],
          str([e["kind"] for e in ups]))
    check("holding -> watch is a decline, not an upgrade",
          [e["kind"] for e in J.on_forward(ROOT, dict(up_entry, status="watch"), "holding", 14, 0.9)][-1] == "declined")

    print("--- master's acts are his, in his words ---")
    rt = B.retire(ROOT, cid, "the lookback change stopped working after the budget")
    ret = [e for e in J.read(ROOT, cid)[0] if e["kind"] == "retired"]
    check("retiring is recorded with master's own reason",
          rt["ok"] and len(ret) == 1 and ret[0]["reason"] == {"by": "master", "text": "the lookback change stopped working after the budget", "numbers": {}},
          str(ret))
    B.restore(ROOT, cid)
    check("restoring is recorded", kinds(ROOT, cid)[-1] == "restored")
    B.remove(ROOT, cid)
    check("deleting a strategy from the book is recorded, and its journal is kept",
          B.get(ROOT, cid) is None and kinds(ROOT, cid) == ["created", "descended", "retired", "restored", "removed"],
          str(kinds(ROOT, cid)))

    print("--- replacing one strategy with another from a date, for a reason ---")
    check("a replacement without a reason is refused", SV.replace(ROOT, pid, lk["id"], reason="  ")["ok"] is False)
    check("a strategy cannot replace itself", SV.replace(ROOT, pid, pid, reason="x")["ok"] is False)
    check("a date that is not a date is refused", "not a date" in SV.replace(ROOT, pid, lk["id"], reason="x", from_date="soon")["reason"])
    check("both strategies must be in the book", SV.replace(ROOT, pid, "nope", reason="x")["ok"] is False)
    status_before = B.get(ROOT, pid)["status"]
    rp = SV.replace(ROOT, lk["id"], pid, reason="bollinger reversion decays in this trend; use the breakout", from_date="2026-12-15")
    old_ev = [e for e in J.read(ROOT, lk["id"])[0] if e["kind"] == "replaced"]
    new_ev = [e for e in J.read(ROOT, pid)[0] if e["kind"] == "replaces"]
    check("the replacement is recorded on both strategies, from the date, with the reason",
          rp["ok"] and old_ev and new_ev and old_ev[0]["replacedBy"] == pid and new_ev[0]["replaces"] == lk["id"]
          and old_ev[0]["fromDate"] == "2026-12-15" and new_ev[0]["reason"]["text"].startswith("bollinger reversion decays"),
          str(rp))
    check("and it retires nothing: that stays a separate decision",
          B.get(ROOT, lk["id"])["status"] == B.DECAYING and B.get(ROOT, pid)["status"] == status_before)

    print("--- the file is append-only, readable when torn, and a failure is visible ---")
    raw = open(J.path(ROOT), "rb").read()
    B.retire(ROOT, pid, "testing append-only")
    after = open(J.path(ROOT), "rb").read()
    check("a new event leaves every earlier line exactly as it was", after.startswith(raw) and len(after) > len(raw))
    with open(J.path(ROOT), "a", encoding="utf-8") as fh:
        fh.write('{"id": "torn", "kind": "creat')
    tl = SV.journal_view(ROOT)
    check("a torn last line is counted as unreadable, and the rest still reads", tl["ok"] and tl["unreadable"] == 1 and tl["total"] > 10, str(tl.get("unreadable")))
    check("the timeline is newest first", tl["events"][0]["at"] >= tl["events"][-1]["at"])
    check("and can be read for one strategy", all(e["strategyId"] == pid for e in SV.journal_view(ROOT, strategy_id=pid)["events"]))
    try:
        J.append(ROOT, {"id": "x"}, "vanished", summary="s", reason={"by": "rule", "text": "t"})
        unknown_refused = False
    except ValueError:
        unknown_refused = True
    check("an event of an unknown kind is refused, not written", unknown_refused)
    try:
        J.append(ROOT, {"id": "x"}, "retired", summary="s", reason={"by": "master", "text": ""})
        no_reason_refused = False
    except ValueError:
        no_reason_refused = True
    check("an event with no reason is refused: a change is never recorded as if it had one", no_reason_refused)

    os.remove(J.path(ROOT))
    os.makedirs(J.path(ROOT))                       # a directory where the file should be: every append fails
    fail = B.restore(ROOT, pid)
    check("when the journal cannot be written, the book's own change still lands",
          fail["ok"] and B.get(ROOT, pid)["status"] == B.WATCH)
    check("and the result says the journal was not written, rather than staying silent",
          "journalError" in fail, str(fail))
finally:
    shutil.rmtree(ROOT, ignore_errors=True)

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
