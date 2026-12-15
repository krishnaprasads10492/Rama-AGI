"""
strategy_journal.py - the permanent record of every strategy master keeps (spec Section 234.5).

Master: "we need to have record of various strategies created and modified, modified date,
modification, any strategy losing value ... strategy upgradation/decline or change of strategy from
the on date due reason". The book (`strategy_book`) holds each strategy's CURRENT state and a short
history capped at 40 entries. This holds the rest: every change, when, what changed field by field,
and why, for as long as the record exists.

APPEND-ONLY. An event is never edited or removed. A strategy deleted from the book keeps its journal,
because what was tried and dropped is part of what has been learned.

WHY IS ALWAYS PART OF THE EVENT. A rule's verdict carries the figures it used (`reason.numbers`), and
master's own act carries his words (`reason.by = "master"`). A change with no reason is not recorded
as if it had one.

NO WEIGHT IS INVENTED. The composition card names each indicator and its parameters; its contribution
reads "not measured" until a measurement exists (N4, and claimGate refuses an unmeasured percentage).

STDLIB ONLY, like the book, so it runs and tests on any interpreter.
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import uuid
from typing import Optional

try:                                    # pragma: no cover - import shape, not logic
    from . import strategy_spec as _ss
except Exception:                       # pragma: no cover
    import strategy_spec as _ss

FILE = "journal.jsonl"
KINDS = ("created", "descended", "re-measured", "forward-test", "upgraded", "declined",
         "retired", "restored", "removed", "replaced", "replaces", "health-changed")
BY = ("rule", "master")
# Status order for upgraded/declined: a move up this list is an upgrade, down it a decline.
STATUS_ORDER = ("decaying", "watch", "holding")
MAX_REASON = 500
NOT_MEASURED = "not measured"


def _now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat()


def path(root: str) -> str:
    return os.path.join(root, "_strategies", FILE)


def key_of(entry: dict) -> Optional[str]:
    """EXCHANGE:SYMBOL@interval, the measurement key every other StockMind record uses."""
    sym = str(entry.get("symbol") or "").strip().upper()
    itv = str(entry.get("interval") or "").strip()
    if not sym or not itv:
        return None
    return f"{str(entry.get('exchange') or 'NSE').strip().upper()}:{sym}@{itv}"


def state_of(entry: dict) -> dict:
    cur = entry.get("current") or {}
    v = cur.get("verdict") or {}
    b = entry.get("baseline") or {}
    return {"status": entry.get("status"), "verdictClass": b.get("verdictClass"),
            "forwardTrades": cur.get("forwardTrades"), "expectancyPct": v.get("expectancy_pct")}


# ── What changed ──────────────────────────────────────────────────────────────

def _flat(prefix: str, value, out: dict) -> None:
    if isinstance(value, dict):
        for k in sorted(value):
            _flat(f"{prefix}.{k}" if prefix else str(k), value[k], out)
    else:
        out[prefix] = value


def spec_changes(before: Optional[dict], after: Optional[dict]) -> list:
    """
    Field-level differences between two strategy specs, as `{field, from, to}`.

    Entry blocks are matched by id, not by position, so reordering is not a change and a block added
    or removed is named as such. The sweep is ignored: a kept strategy is one frozen variant.
    """
    a, b = before or {}, after or {}
    changes = []

    def blocks(spec):
        return {blk.get("id"): blk.get("params") or {} for blk in ((spec.get("entry") or {}).get("blocks") or [])}

    ba, bb = blocks(a), blocks(b)
    for bid in sorted(set(ba) | set(bb)):
        if bid not in ba:
            changes.append({"field": f"entry.block.{bid}", "from": None, "to": bb[bid]})
        elif bid not in bb:
            changes.append({"field": f"entry.block.{bid}", "from": ba[bid], "to": None})
        else:
            for p in sorted(set(ba[bid]) | set(bb[bid])):
                if ba[bid].get(p) != bb[bid].get(p):
                    changes.append({"field": f"entry.block.{bid}.{p}", "from": ba[bid].get(p), "to": bb[bid].get(p)})
    fa, fb = {}, {}
    for spec, out in ((a, fa), (b, fb)):
        _flat("", {k: v for k, v in spec.items() if k not in ("entry", "sweep", "name")}, out)
        _flat("entry", {k: v for k, v in (spec.get("entry") or {}).items() if k != "blocks"}, out)
    for f in sorted(set(fa) | set(fb)):
        if fa.get(f) != fb.get(f):
            changes.append({"field": f, "from": fa.get(f), "to": fb.get(f)})
    return changes


def measurement_changes(before: Optional[dict], after: Optional[dict]) -> list:
    """What moved between two baselines of the same strategy (a re-evolve)."""
    def pick(b):
        b = b or {}
        o = b.get("outOfSample") or {}
        return {"verdictClass": b.get("verdictClass"), "outOfSample.trades": o.get("trades"),
                "outOfSample.winRate": o.get("win_rate"), "outOfSample.expectancyPct": o.get("expectancy_pct"),
                "lastBar": b.get("lastBar")}
    pa, pb = pick(before), pick(after)
    return [{"field": k, "from": pa[k], "to": pb[k]} for k in pa if pa[k] != pb[k]]


# ── What it is made of ────────────────────────────────────────────────────────

def composition(spec: Optional[dict]) -> dict:
    """The strategy's ingredients, named. Contribution is 'not measured' until it is."""
    s = spec or {}
    entry = s.get("entry") or {}
    out_blocks = []
    for blk in entry.get("blocks") or []:
        meta = _ss.BLOCKS.get(blk.get("id")) or {}
        out_blocks.append({"id": blk.get("id"), "label": meta.get("label") or blk.get("id"),
                           "group": meta.get("group"), "params": dict(blk.get("params") or {}),
                           "contribution": NOT_MEASURED})
    ex = s.get("exit") or {}
    rule = {"all": "every condition", "any": "any condition"}.get(entry.get("op"), entry.get("op"))
    return {
        "entryRule": rule, "blocks": out_blocks,
        "exit": {k: ex.get(k) for k in ("stopPct", "targetPct", "maxBars") if ex.get(k) is not None},
        "side": s.get("side"), "interval": s.get("interval"), "instrument": s.get("instrument"),
        "sizing": dict(s.get("sizing") or {}),
        "news": NOT_MEASURED,      # no kept strategy reads news today; said, not implied (Section 70)
    }


# ── Writing and reading ───────────────────────────────────────────────────────

def _reason(by: str, text: str, numbers: Optional[dict] = None) -> dict:
    if by not in BY:
        raise ValueError(f"reason.by must be one of {BY}")
    return {"by": by, "text": str(text or "").strip()[:MAX_REASON], "numbers": dict(numbers or {})}


def append(root: str, entry: dict, kind: str, *, summary: str, reason: dict,
           changes: Optional[list] = None, extra: Optional[dict] = None, at: Optional[str] = None) -> dict:
    """Write one event. Never rewrites the file: an append is one line, and a line once written stays."""
    if kind not in KINDS:
        raise ValueError(f"unknown journal kind {kind!r}")
    if not isinstance(reason, dict) or reason.get("by") not in BY or not reason.get("text"):
        raise ValueError("every journal event needs a reason with `by` and `text`")
    ev = {"id": uuid.uuid4().hex[:16], "at": at or _now_iso(), "strategyId": entry.get("id"),
          "name": entry.get("name"), "kind": kind, "summary": summary, "changes": list(changes or []),
          "reason": reason, "state": state_of(entry), "key": key_of(entry)}
    if extra:
        ev.update({k: v for k, v in extra.items() if k not in ev})
    os.makedirs(os.path.dirname(path(root)), exist_ok=True)
    with open(path(root), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(ev, ensure_ascii=False, default=str) + "\n")
    return ev


def read(root: str, strategy_id: Optional[str] = None) -> tuple:
    """(events oldest first, count of unreadable lines). A torn last line is counted, never fatal."""
    p = path(root)
    if not os.path.exists(p):
        return [], 0
    events, bad = [], 0
    with open(p, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except Exception:
                bad += 1
                continue
            if strategy_id is None or ev.get("strategyId") == strategy_id:
                events.append(ev)
    return events, bad


def timeline(root: str, strategy_id: Optional[str] = None, limit: int = 200) -> dict:
    events, bad = read(root, strategy_id)
    events.sort(key=lambda e: str(e.get("at") or ""), reverse=True)
    n = max(1, min(int(limit or 200), 5000))
    return {"ok": True, "events": events[:n], "total": len(events), "unreadable": bad}


# ── The events the book writes ────────────────────────────────────────────────

def on_stored(root: str, entry: dict, parent: Optional[dict], origin_change: Optional[str] = None) -> list:
    """A newly kept strategy: `created`, and `descended` too when it was bred from a kept parent."""
    lin = entry.get("lineage") or {}
    trials = lin.get("trials")
    out = [append(root, entry, "created",
                  summary=f"kept: {entry.get('name') or entry.get('id')}",
                  reason=_reason("master", "kept from an evolve run",
                                 {"verdictClass": (entry.get("baseline") or {}).get("verdictClass"),
                                  "lineageTrials": trials}),
                  extra={"composition": composition(entry.get("spec"))})]
    if parent is not None:
        out.append(append(root, entry, "descended",
                          summary=f"bred from {parent.get('name') or parent.get('id')}",
                          reason=_reason("rule", origin_change or "bred by the generator",
                                         {"generation": lin.get("generation"), "parent": parent.get("id")}),
                          changes=spec_changes(parent.get("spec"), entry.get("spec"))))
    return out


def on_remeasured(root: str, entry: dict, before_baseline: Optional[dict]) -> Optional[dict]:
    changes = measurement_changes(before_baseline, entry.get("baseline"))
    if not changes:
        return None
    return append(root, entry, "re-measured", summary="evolved again on newer bars",
                  reason=_reason("rule", "the same frozen strategy was judged again", {}), changes=changes)


def _rank(status: Optional[str]) -> int:
    return STATUS_ORDER.index(status) if status in STATUS_ORDER else -1


def on_forward(root: str, entry: dict, prior_status: Optional[str], prior_trades, prior_exp) -> list:
    """A forward test: recorded only when something moved; an upgrade or decline is named."""
    st = state_of(entry)
    out = []
    moved = (st["status"] != prior_status or st["forwardTrades"] != prior_trades or st["expectancyPct"] != prior_exp)
    if not moved:
        return out
    nums = {"forwardTrades": st["forwardTrades"], "expectancyPct": st["expectancyPct"]}
    out.append(append(root, entry, "forward-test", summary="measured on bars after it was kept",
                      reason=_reason("rule", "forward test on bars it could not have been fitted to", nums),
                      changes=[{"field": f, "from": a, "to": b} for f, a, b in
                               (("forwardTrades", prior_trades, st["forwardTrades"]),
                                ("expectancyPct", prior_exp, st["expectancyPct"])) if a != b]))
    if st["status"] != prior_status and _rank(st["status"]) >= 0 and _rank(prior_status) >= 0:
        up = _rank(st["status"]) > _rank(prior_status)
        why = ("forward record now pays and is unlikely to be luck" if st["status"] == "holding" else
               "forward record does not pay after costs" if st["status"] == "decaying" else
               "forward record no longer meets the bar it met")
        out.append(append(root, entry, "upgraded" if up else "declined",
                          summary=f"{prior_status} -> {st['status']}",
                          reason=_reason("rule", why, nums),
                          changes=[{"field": "status", "from": prior_status, "to": st["status"]}]))
    return out


def on_health(root: str, entry: dict, before: Optional[dict], after: dict) -> Optional[dict]:
    """A change of health status (Section 235.4), with the vitals that are not ok and why."""
    was = (before or {}).get("status")
    if was == after.get("status"):
        return None
    flagged = [v for v in after.get("vitals") or [] if v.get("verdict") in ("sick", "watch")]
    text = "; ".join(f"{v['label']}: {v['why']}" for v in flagged) or "every vital read is within its normal"
    return append(root, entry, "health-changed", summary=f"health {was or 'unread'} -> {after.get('status')}",
                  reason=_reason("rule", text, {v["id"]: v.get("now") for v in flagged}),
                  changes=[{"field": "health", "from": was, "to": after.get("status")}])


def on_master_act(root: str, entry: dict, kind: str, text: str, changes: Optional[list] = None,
                  extra: Optional[dict] = None) -> dict:
    """retired / restored / removed / replaced / replaces: master's acts, in his words when he gave them."""
    if kind not in ("retired", "restored", "removed", "replaced", "replaces"):
        raise ValueError(f"{kind!r} is not one of master's acts")
    return append(root, entry, kind, summary=kind, reason=_reason("master", text or f"{kind} by master"),
                  changes=changes, extra=extra)
