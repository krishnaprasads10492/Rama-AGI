"""
test_strategy_service.py - the glue between the routes and the strategy book (spec Section 151.4)

The routes in `main.py` are thin adapters over `strategy_service`, and the bar loader is injected, so this runs
the whole evolve -> keep -> refresh -> read-out path without pandas, FastAPI or stored data. What it guards:

    one cost definition   evolve, refresh and the backtest route price a trade the same way
    evolve stores nothing keeping is a separate act, from a CACHED run, never from the request
    the book survives     a corrupt file is reported, one bad strategy does not stop the others
    master's acts only    nothing here retires, restores or deletes by itself

Run:  python -m tests.test_strategy_service   (from ai_backend/)
"""

from __future__ import annotations

import datetime as _dt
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
import strategy_eval as SE         # noqa: E402
import strategy_factory as F       # noqa: E402
import strategy_service as SV      # noqa: E402
import strategy_spec as SS         # noqa: E402
import strategy_library as LIB     # noqa: E402
import costs as COSTS              # noqa: E402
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


print("\nstrategy_service - evolve, keep, refresh, read out\n")

# ═══ the cost, defined once ═══════════════════════════════════════════════════════════════════════
print("--- cost_for: one definition of what a trade costs ---")
bars_small = SB.trend_series(300, seed=1)
spec = SS.validate_spec(LIB.build("livermore_breakout", symbol="TEST", interval="1d", capital=200000, risk_pct=1.0))["spec"]
model, basis = SV.cost_for(spec, bars_small)
check("an equity strategy is priced on real charges", basis["source"] == "measured", str(basis))
qty = (SS.position_size(spec, bars_small[-1]["close"]) // max(1, int(spec.get("lotSize") or 1))) * max(1, int(spec.get("lotSize") or 1))
eff = COSTS.effective_round_trip_pct(spec["instrument"], bars_small[-1]["close"], qty)
check("the commission term is the charge model's round trip, halved (round trip = 2 x commission + 2 x slippage + spread)",
      abs(model.commission_pct - eff["pct"] / 2.0) < 1e-12, f"{model.commission_pct} vs {eff['pct'] / 2.0}")
check("slippage and spread stay master's own estimates",
      model.slippage_pct == spec["costs"]["slippagePct"] and model.spread_pct == spec["costs"]["spreadPct"])
check("it reports the quantity and notional it priced, so the percentage is not mistaken for universal",
      basis["assumedQuantity"] == qty and basis["assumedNotional"] > 0)

opt = dict(spec, instrument="options")
check("options stay on the flat percentages, and say why", SV.cost_for(opt, bars_small)[1]["source"] == "flat" and "premium" in SV.cost_for(opt, bars_small)[1]["why"])
broke = dict(spec, sizing=dict(spec["sizing"], capital=100, riskPct=0.01))
check("a risk budget that sizes below one unit has no quantity to price, and says so",
      SV.cost_for(broke, bars_small)[1]["source"] == "flat")
check("no bars at all is not a crash", SV.cost_for(spec, [])[1]["source"] == "flat")

# A flat rupee brokerage makes the percentage depend on size, so a run is priced under the HIGHEST among its candidates.
small = dict(spec, sizing=dict(spec["sizing"], capital=20000))
big = dict(spec, sizing=dict(spec["sizing"], capital=2000000))
mp, bp = SV._conservative_cost([small, big], bars_small)
pcts = sorted([SV.cost_for(small, bars_small)[0].round_trip_pct(), SV.cost_for(big, bars_small)[0].round_trip_pct()])
check("a run is judged under the highest round-trip cost among its candidates (can only look worse, never better)",
      abs(mp.round_trip_pct() - pcts[-1]) < 1e-12, f"{mp.round_trip_pct()} vs {pcts}")
check("and the range it chose from is reported", bp["candidateRoundTripRange"] == [pcts[0], pcts[1]])
check("no candidates is not a crash", SV._conservative_cost([], bars_small)[0] is None)

# ═══ evolve: stores nothing ═══════════════════════════════════════════════════════════════════════
print("\n--- evolve: it generates and judges, and stores NOTHING ---")
ROOT = tempfile.mkdtemp(prefix="rama-svc-")
try:
    full = SB.trend_series(5000, seed=1)
    world = {"bars": full[:3500]}
    calls = []

    def loader(symbol, exchange, interval):
        calls.append((symbol, exchange, interval))
        return world["bars"] if symbol == "TEST" else None

    short = SV.run_evolve(lambda s, e, i: SB.trend_series(100, seed=1), symbol="TEST")
    check("too few bars is refused with how many it has and how many it needs",
          short["ok"] is False and short["storedBars"] == 100 and short["needBars"] == F.MIN_BARS and "Fetch more history" in short["reason"])
    nodata = SV.run_evolve(lambda s, e, i: None, symbol="TEST")
    check("no stored bars is the same refusal with zero", nodata["ok"] is False and nodata["storedBars"] == 0)
    check("a bad side is refused before any work", SV.run_evolve(loader, symbol="TEST", side="sideways")["ok"] is False)
    check("a template that does not exist is refused with its name",
          SV.run_evolve(loader, symbol="TEST", templates=["nope"])["ok"] is False)
    check("a refused run is not cached, so it cannot be kept", len(SV._runs) == 0)

    SV.clear_runs()
    run = SV.run_evolve(loader, symbol="TEST", capital=200000, risk_pct=1.0)
    check("an evolve over enough bars succeeds", run["ok"] is True, str(run.get("reason")))
    check("it carries a run id, the bars it used and what it was asked", bool(run["runId"]) and run["bars"] == 3500 and run["params"]["capital"] == 200000)
    check("the cost basis it was judged under is on the result", run["costBasis"]["source"] in ("measured", "flat") and "runRoundTripPct" in run["costBasis"])
    check("nothing is in the book: EVOLVING STORES NOTHING", B.list_all(ROOT) == [] and not os.path.exists(os.path.join(ROOT, "_strategies")))
    check("every ranked row says what it may be called", all(r["verdictClass"] in (F.DEMONSTRATED, F.UNPROVEN) for r in run["ranked"]))
    check("the refused templates travel with the result, not silently dropped", isinstance(run["refused"], list))
    ranked_ids = [r["id"] for r in run["ranked"]]
    check("the run is cached for keeping", run["runId"] in SV._runs)

    # ═══ keep ═════════════════════════════════════════════════════════════════════════════════════
    print("\n--- keep: master's act, from the cached run ---")
    check("a run id that does not exist says the run is gone and to evolve again",
          SV.keep(ROOT, "nope", demonstrated=True)["gone"] is True)
    check("keeping nothing named keeps nothing", SV.keep(ROOT, run["runId"], ids=[])["kept"] == [])
    spoof = SV.keep(ROOT, run["runId"], ids=["not_a_template", "../../etc"])
    check("a name that is not a ranked row of that run is skipped with a reason, not stored",
          spoof["kept"] == [] and len(spoof["skipped"]) == 2 and B.list_all(ROOT) == [])
    not_ranked = [x["id"] for k in ("insufficient", "unvalidated", "excluded") for x in run[k]]
    if not_ranked:
        check("a row that was NOT ranked cannot be kept even by name", SV.keep(ROOT, run["runId"], ids=[not_ranked[0]])["kept"] == [])
    demo = [r["id"] for r in run["ranked"] if r["verdictClass"] == F.DEMONSTRATED]
    unproven = [r["id"] for r in run["ranked"] if r["verdictClass"] == F.UNPROVEN]
    k1 = SV.keep(ROOT, run["runId"], demonstrated=True)
    check("`keep demonstrated` keeps exactly the demonstrated rows of the run",
          sorted(x["template"] for x in k1["kept"]) == sorted(demo)
          and all(e["baseline"]["verdictClass"] == F.DEMONSTRATED for e in B.list_all(ROOT)))
    check("something was stored", len(B.list_all(ROOT)) >= 1, "this series should demonstrate at least one template")
    again = SV.keep(ROOT, run["runId"], demonstrated=True)
    check("keeping the same rows again updates them instead of duplicating",
          all(x["action"] == "updated" for x in again["kept"]) and len(B.list_all(ROOT)) == len(set(x["id"] for x in B.list_all(ROOT))))

    stored = B.list_all(ROOT)[0]
    check("a stored strategy remembers where it was stored: the symbol, the interval and the LAST bar of the run",
          stored["symbol"] == "TEST" and stored["interval"] == "1d" and stored["storedOnBar"] == full[3499]["date"])

    # The cache is bounded.
    # Unproven vs demonstrated, deterministically: a cached run holding one of each, built from a real stored row.
    SV.clear_runs()
    donor = next(r for r in run["ranked"] if r.get("stored"))
    mk_row = lambda rid, klass, tid: dict(donor, id=tid, template=tid, name=tid, verdictClass=klass)
    # distinct frozen specs so they are distinct records
    spec_a, spec_b = json.loads(json.dumps(donor["stored"])), json.loads(json.dumps(donor["stored"]))
    spec_b["exit"]["stopPct"] = round((spec_b["exit"].get("stopPct") or 5.0) + 1.25, 4)
    SV._runs["mix"] = dict(run, ranked=[dict(mk_row("a", F.DEMONSTRATED, "tpl_a"), stored=spec_a),
                                         dict(mk_row("b", F.UNPROVEN, "tpl_b"), stored=spec_b)])
    MIX = tempfile.mkdtemp(prefix="rama-svc-mix-")
    try:
        got = SV.keep(MIX, "mix", demonstrated=True)
        check("`keep demonstrated` keeps the demonstrated row and NOT the unproven one",
              [x["template"] for x in got["kept"]] == ["tpl_a"] and len(B.list_all(MIX)) == 1)
        got2 = SV.keep(MIX, "mix", ids=["tpl_b"])
        check("the unproven row is kept only when NAMED, and is stored as unproven",
              len(got2["kept"]) == 1 and len(B.list_all(MIX)) == 2 and
              sorted(e["baseline"]["verdictClass"] for e in B.list_all(MIX)) == [F.DEMONSTRATED, F.UNPROVEN])
    finally:
        shutil.rmtree(MIX, ignore_errors=True)

    # The cache is bounded: evolve more times than it holds, with one cheap template.
    SV.clear_runs()
    first_id = None
    for i in range(SV.RUN_CACHE_SIZE + 2):
        rr = SV.run_evolve(loader, symbol="TEST", capital=200000, templates=["dow_primary_trend"])
        first_id = first_id or rr["runId"]
    check("only the last few runs are held (bounded memory)", len(SV._runs) == SV.RUN_CACHE_SIZE and first_id not in SV._runs)
    check("and a dropped run says it is gone rather than guessing", SV.keep(ROOT, first_id, demonstrated=True)["gone"] is True)

    # ═══ the book, refresh, signals ═══════════════════════════════════════════════════════════════
    print("\n--- the book: staleness, refresh, read-out ---")
    now_day = _dt.datetime.now(_dt.timezone.utc).date()
    view = SV.book_view(ROOT)
    check("the book view lists each strategy with its status and counts", view["ok"] and view["counts"]["watch"] == len(view["strategies"]))
    check("a strategy stored just now is not stale", view["staleIds"] == [])
    check("it is stale two days later", len(SV.book_view(ROOT, today=now_day + _dt.timedelta(days=2))["staleIds"]) == len(view["strategies"]))

    world["bars"] = full                                   # the market moved on: 1500 new bars
    calls.clear()
    fresh = SV.refresh(ROOT, loader)
    check("refreshing when nothing is stale does no work and loads no bars", fresh["refreshed"] == 0 and calls == [])
    r1 = SV.refresh(ROOT, loader, only_stale=False)
    check("a forced refresh forward-tests every stored strategy", r1["refreshed"] == len(B.list_all(ROOT)))
    check("each result carries the cost basis it was priced under", all("costBasis" in x for x in r1["results"]))
    check("every forward test saw only bars AFTER the one it was stored on",
          all(x["forward"]["forwardBars"] == 1500 for x in r1["results"]))
    check("the book now has a `current` column; the baseline is untouched",
          all(e["current"] and e["baseline"]["measuredOn"] and e["current"]["forwardBars"] == 1500 for e in B.list_all(ROOT)))
    check("a refresh never retires anything", all(e["status"] != B.RETIRED for e in B.list_all(ROOT)))
    check("stale ones refresh by default when due",
          SV.refresh(ROOT, loader, today=now_day + _dt.timedelta(days=3))["refreshed"] == len(B.list_all(ROOT)))

    sid = B.list_all(ROOT)[0]["id"]
    named = SV.refresh(ROOT, loader, ids=[sid], only_stale=False)
    check("naming one refreshes only that one", named["refreshed"] == 1 and named["results"][0]["id"] == sid)

    # One strategy whose bars are gone must not stop the others.
    book = B.load(ROOT)
    ghost = json.loads(json.dumps(book["strategies"][0]))
    ghost["id"], ghost["symbol"] = "ghost0000000", "GONE"
    book["strategies"].append(ghost)
    B._save(ROOT, book)
    mixed = SV.refresh(ROOT, loader, only_stale=False)
    bad = [x for x in mixed["results"] if x["id"] == "ghost0000000"][0]
    check("a strategy with no stored bars reports that, and the others still refresh",
          bad["ok"] is False and "no stored" in bad["reason"] and mixed["refreshed"] == len(B.list_all(ROOT)) - 1)

    def exploding(symbol, exchange, interval):
        if symbol == "GONE":
            raise RuntimeError("disk fell off")
        return world["bars"]
    boom = SV.refresh(ROOT, exploding, only_stale=False)
    check("a loader that RAISES for one strategy is contained to that strategy",
          [x for x in boom["results"] if x["id"] == "ghost0000000"][0]["ok"] is False and boom["refreshed"] == len(B.list_all(ROOT)) - 1)
    B.remove(ROOT, "ghost0000000")

    sig = SV.signals(ROOT, loader, today=_dt.date.fromisoformat(full[-1]["date"]) + _dt.timedelta(days=3))
    check("signals give one reading per live strategy", sig["ok"] and len(sig["signals"]) == len(B.list_all(ROOT)))
    check("every reading is flat / conditions-met / in-trade", all(x["state"] in (B.FLAT, B.CONDITIONS_MET, B.IN_TRADE) for x in sig["signals"]))
    check("every reading says how old its last bar is", all(x["barAgeDays"] == 3 for x in sig["signals"]))
    blob = json.dumps(sig).lower()
    check("NO ORDER LANGUAGE in a reading: no 'buy', 'sell' or 'order'", not any(w in blob for w in ("buy", "sell", "order")))
    noload = SV.signals(ROOT, lambda s, e, i: None)
    check("a strategy whose bars are gone reads flat with the reason, not a crash",
          all(x["state"] == B.FLAT and "no stored" in x["reason"] for x in noload["signals"]))

    # ═══ master's acts ════════════════════════════════════════════════════════════════════════════
    print("\n--- retire, restore, remove: only when asked ---")
    check("retiring is master's act and works", SV.retire(ROOT, sid, "no longer wanted")["status"] == B.RETIRED)
    check("a retired strategy leaves the default view but is kept", sid not in [e["id"] for e in SV.book_view(ROOT)["strategies"]]
          and sid in [e["id"] for e in SV.book_view(ROOT, include_retired=True)["strategies"]])
    check("a retired strategy is not refreshed or read", all(x["id"] != sid for x in SV.refresh(ROOT, loader, only_stale=False)["results"])
          and all(x["id"] != sid for x in SV.signals(ROOT, loader)["signals"]))
    check("restoring puts it back on watch", SV.restore(ROOT, sid)["status"] == B.WATCH)
    check("removing deletes it", SV.remove(ROOT, sid)["ok"] and B.get(ROOT, sid) is None)
    check("removing something that is not there says so", SV.remove(ROOT, sid)["ok"] is False)

    # ═══ a corrupt book ═══════════════════════════════════════════════════════════════════════════
    print("\n--- a corrupt book is reported by every entry point and never overwritten ---")
    p = os.path.join(ROOT, "_strategies", "book.json")
    good = open(p, "rb").read()
    open(p, "w").write("{ nope")
    outs = [SV.book_view(ROOT), SV.refresh(ROOT, loader), SV.signals(ROOT, loader), SV.retire(ROOT, "x"),
            SV.restore(ROOT, "x"), SV.remove(ROOT, "x")]
    SV.clear_runs()
    SV._runs["live"] = {"ranked": [{"id": "livermore_breakout", "verdictClass": F.DEMONSTRATED, "stored": spec, "name": "x"}],
                        "symbol": "TEST", "exchange": "NSE", "interval": "1d", "bars": 1, "lastBar": "2020-01-01", "measuredOn": "2020-01-01T00:00:00Z"}
    outs.append(SV.keep(ROOT, "live", demonstrated=True))
    check("every entry point reports it as corrupt (or a gone run) instead of raising",
          all(o.get("ok") is False and o.get("corrupt") is True for o in outs), str([o.get("reason") for o in outs if not o.get("corrupt")]))
    check("and the file on disk is exactly as it was", open(p, "rb").read() == b"{ nope")
    open(p, "wb").write(good)
finally:
    shutil.rmtree(ROOT, ignore_errors=True)

# ═══ survivor-seeding: evolving breeds from the book's stored winners (Section 223.15) ═════════════
print("\n--- run_evolve(explore='evolved', root=...) breeds from the book's survivors ---")
SURV_ROOT = tempfile.mkdtemp(prefix="rama-svc-surv-")
try:
    survivor = SS.validate_spec({
        "name": "SURVIVOR-X", "symbol": "TEST", "exchange": "NSE", "interval": "1d", "side": "long",
        "entry": {"op": "all", "blocks": [{"id": "rsi_band", "params": {"period": 10, "level": 35, "side": "below"}}]},
        "exit": {"stopPct": 2.5, "targetPct": 8.0, "maxBars": 30}, "sizing": {"capital": 200000, "riskPct": 1.0},
    })["spec"]
    sid = B.strategy_id(survivor)
    book = {"schema": B.SCHEMA, "updatedAt": None, "strategies": [
        {"id": sid, "template": "survivor", "name": "SURVIVOR-X", "symbol": "TEST", "exchange": "NSE",
         "interval": "1d", "spec": B._frozen(survivor), "claim": None, "baseline": None, "current": None,
         "status": B.WATCH, "storedAt": None, "storedOnBar": None, "updatedAt": None, "history": [], "notes": ""}]}
    B._save(SURV_ROOT, book)
    loader = lambda s, e, i: SB.trend_series(1500, seed=1)

    SV.clear_runs()
    seeded = SV.run_evolve(loader, symbol="TEST", capital=200000, explore="evolved", root=SURV_ROOT)
    SV.clear_runs()
    plain = SV.run_evolve(loader, symbol="TEST", capital=200000, explore="evolved", root=None)
    check("evolving with a book root reads the stored survivor as a seed", seeded.get("survivorsSeeded") == 1,
          str(seeded.get("survivorsSeeded")))
    check("evolving without a root seeds no survivor", plain.get("survivorsSeeded") == 0)

    def _ev(r):
        return {x["id"] for k in ("ranked", "insufficient", "unvalidated", "excluded")
                for x in r[k] if x["id"].startswith("evolved:")}
    check("the survivor changes which candidates are bred - each version breeds from what worked",
          _ev(seeded) != _ev(plain))

    SV.clear_runs()
    empty_root = tempfile.mkdtemp(prefix="rama-empty-")
    missing = SV.run_evolve(loader, symbol="TEST", capital=200000, explore="evolved", root=empty_root)
    check("a missing or empty book does not block evolving (breeds from the library alone)",
          missing["ok"] is True and missing.get("survivorsSeeded") == 0, str(missing.get("reason")))
    shutil.rmtree(empty_root, ignore_errors=True)
finally:
    SV.clear_runs()
    shutil.rmtree(SURV_ROOT, ignore_errors=True)


# ═══ evolution v2: who seeds, how many per line, what a child is charged, when it may join (233) ═══
print("\n--- evolution v2: a lineage pays for its ancestors, and only the future admits a child ---")
B15 = SB.trend_series(1500, seed=1)
load15 = lambda s, e, i: B15


def lib_spec(tid, stop=None):
    s = LIB.build(tid, symbol="TEST", interval="1d", capital=200000, risk_pct=1.0, include_sweep=False)
    if stop is not None:
        s["exit"]["stopPct"] = stop
    return SS.validate_spec(s)["spec"]


def mk_entry(spec, status, *, stored_at, stored_on_bar, lineage=None, compared=7, n_trials=3):
    e = {"id": B.strategy_id(spec), "template": "t", "name": spec.get("name"), "symbol": "TEST", "exchange": "NSE",
         "interval": "1d", "spec": B._frozen(spec), "claim": None,
         "baseline": {"candidatesCompared": compared, "outOfSample": {"n_trials": n_trials}},
         "current": None, "status": status, "storedAt": stored_at, "storedOnBar": stored_on_bar,
         "updatedAt": None, "history": [], "notes": ""}
    if lineage:
        e["lineage"] = lineage
    return e


def hash_of(spec):
    return SS.validate_spec(spec)["specHash"]


LIN = tempfile.mkdtemp(prefix="rama-svc-lin-")
try:
    # ── lineage_of: a legacy entry is its own root, counted as a lower bound ──
    legacy = mk_entry(lib_spec("livermore_breakout"), B.WATCH, stored_at="2026-01-01", stored_on_bar="2020-01-01")
    ll = B.lineage_of(legacy)
    check("an entry kept before lineage is its own root, generation 0",
          ll["root"] == legacy["id"] and ll["generation"] == 0 and ll["parents"] == [], str(ll))
    check("its trials are the larger of its stored n_trials and comparisons, flagged as a lower bound",
          ll["trials"] == 7 and ll["compared"] == 7 and ll["lowerBound"] is True, str(ll))
    with_lin = dict(legacy, lineage={"root": "R", "parents": ["P"], "generation": 3, "trials": 900, "compared": 70})
    check("a recorded lineage is returned as recorded", B.lineage_of(with_lin)["trials"] == 900)

    # ── who seeds: watch and holding, never decaying ──
    sp_w, sp_h, sp_d = lib_spec("livermore_breakout"), lib_spec("wyckoff_volume_breakout"), lib_spec("dow_primary_trend")
    B._save(LIN, {"schema": B.SCHEMA, "updatedAt": None, "strategies": [
        mk_entry(sp_w, B.WATCH, stored_at="2026-01-01", stored_on_bar="2020-01-01"),
        mk_entry(sp_h, B.HOLDING, stored_at="2026-01-02", stored_on_bar="2020-01-01"),
        mk_entry(sp_d, B.DECAYING, stored_at="2026-01-03", stored_on_bar="2020-01-01")]})
    seeds, anc = SV._survivor_seeds(LIN, "TEST", "NSE", "1d")
    check("watch and holding strategies seed the next generation", len(seeds or []) == 2
          and hash_of(sp_w) in anc and hash_of(sp_h) in anc, str(len(seeds or [])))
    check("a decaying strategy does not breed", hash_of(sp_d) not in anc)
    check("each seed's lineage travels with it, legacy flagged as a lower bound",
          anc[hash_of(sp_w)]["lowerBound"] is True and anc[hash_of(sp_w)]["trials"] == 7
          and anc[hash_of(sp_w)]["storedOnBar"] == "2020-01-01", str(anc[hash_of(sp_w)]))

    # ── at most two seeds from one line ──
    line = {"root": "R1", "parents": ["R1"], "generation": 1, "trials": 100, "compared": 20}
    l_old_h = lib_spec("livermore_breakout", stop=3.0)
    l_new, l_mid, l_oldest = (lib_spec("livermore_breakout", stop=s) for s in (3.5, 4.0, 4.5))
    B._save(LIN, {"schema": B.SCHEMA, "updatedAt": None, "strategies": [
        mk_entry(l_oldest, B.WATCH, stored_at="2026-01-01", stored_on_bar="2020-01-01", lineage=line),
        mk_entry(l_old_h, B.HOLDING, stored_at="2026-01-02", stored_on_bar="2020-01-01", lineage=line),
        mk_entry(l_mid, B.WATCH, stored_at="2026-01-03", stored_on_bar="2020-01-01", lineage=line),
        mk_entry(l_new, B.WATCH, stored_at="2026-01-04", stored_on_bar="2020-01-01", lineage=line),
        mk_entry(sp_h, B.WATCH, stored_at="2026-01-05", stored_on_bar="2020-01-01")]})
    seeds2, anc2 = SV._survivor_seeds(LIN, "TEST", "NSE", "1d")
    r1 = {h for h, a in anc2.items() if a["root"] == "R1"}
    check(f"one line seeds at most {SV.MAX_SEEDS_PER_LINEAGE}", len(r1) == SV.MAX_SEEDS_PER_LINEAGE, str(len(r1)))
    check("within a line, holding first, then the most recently kept",
          r1 == {hash_of(l_old_h), hash_of(l_new)}, str(sorted(a["id"][:8] for a in anc2.values())))
    check("another line still seeds alongside it", hash_of(sp_h) in anc2 and len(seeds2) == 3)

    # ── run_evolve charges a child of a kept strategy its lineage ──
    parent = lib_spec("wyckoff_volume_breakout")
    B._save(LIN, {"schema": B.SCHEMA, "updatedAt": None, "strategies": [
        mk_entry(parent, B.HOLDING, stored_at="2026-01-01", stored_on_bar=B15[300]["date"],
                 lineage={"root": "W", "parents": [], "generation": 0, "trials": 500, "compared": 60})]})
    SV.clear_runs()
    ev = SV.run_evolve(load15, symbol="TEST", capital=200000, explore="evolved", root=LIN, templates=["livermore_breakout"])
    rows_all = [x for k in ("ranked", "insufficient", "unvalidated", "excluded") for x in ev[k]]
    heirs = [x for x in rows_all if x.get("ancestry")]
    check("the run reports one line seeded", ev.get("lineagesSeeded") == 1 and ev.get("survivorsSeeded") == 1)
    check("children of the kept strategy are bred and carry its ancestry", len(heirs) >= 1, str(len(heirs)))
    check("each is charged the kept line's 500 trials and 60 comparisons, one generation down",
          all(h["ancestry"]["ancestorTrials"] == 500 and h["ancestry"]["ancestorCompared"] == 60
              and h["ancestry"]["generation"] == 1 for h in heirs))
    check("each child's comparison count is the run's plus the line's",
          all(h["candidatesCompared"] == ev["candidatesCompared"] + 60 for h in heirs)
          and all(x["candidatesCompared"] == ev["candidatesCompared"] for x in rows_all if not x.get("ancestry")))
    measured_heirs = [h for h in heirs if (h.get("measurement") or h.get("outOfSample") or {}).get("nTrials")]
    check("a measured child's deflation counts at least the line's 500 trials plus its own",
          all((h.get("measurement") or h.get("outOfSample"))["nTrials"] >= 501 for h in measured_heirs),
          str([(h.get("measurement") or h.get("outOfSample"))["nTrials"] for h in measured_heirs][:3]))

    # ── keep: a child joins only on bars its parent never saw ──
    def row(tid, spec, ancestry, compared=70):
        return {"id": tid, "template": tid, "name": tid, "verdictClass": F.UNPROVEN, "stored": spec,
                "measurement": {"trades": 40, "nTrials": 3}, "candidatesCompared": compared, "ancestry": ancestry}

    A = {"parents": ["W"], "root": "W", "generation": 1, "ancestorTrials": 500, "ancestorCompared": 60,
         "lowerBound": False, "parentStoredOnBar": B15[300]["date"]}
    pays, loses = lib_spec("livermore_breakout"), lib_spec("bollinger_reversion")
    too_new, no_bar = lib_spec("livermore_breakout", stop=3.25), lib_spec("livermore_breakout", stop=3.75)
    founder = lib_spec("schabacker_trendline")
    SV._runs["lin"] = {"symbol": "TEST", "exchange": "NSE", "interval": "1d", "bars": len(B15),
                       "lastBar": B15[-1]["date"], "measuredOn": "2026-12-14T00:00:00", "familyTrials": 40,
                       "ranked": [row("pays", pays, A), row("loses", loses, A),
                                  row("too-new", too_new, dict(A, parentStoredOnBar=B15[-1]["date"])),
                                  row("no-bar", no_bar, dict(A, parentStoredOnBar=None)),
                                  row("founder", founder, None, compared=12)]}
    KEEP = tempfile.mkdtemp(prefix="rama-svc-keep-")
    try:
        blind = SV.keep(KEEP, "lin", ids=["pays"])
        check("without a bar loader a child is skipped, with the reason, and nothing is stored",
              blind["kept"] == [] and "no bars could be loaded" in blind["skipped"][0]["reason"] and B.list_all(KEEP) == [],
              str(blind))
        got = SV.keep(KEEP, "lin", ids=["pays", "loses", "too-new", "no-bar", "founder"], load_bars=load15)
        kept = {k["template"] for k in got["kept"]}
        why = {s["id"]: s["reason"] for s in got["skipped"]}
        check("a child that pays on the bars after its parent was kept joins the book", "pays" in kept, str(why))
        check("a child that does not pay after costs on those bars is skipped, with the number",
              "loses" not in kept and "expectancy" in why.get("loses", "") and "at least 10" in why.get("loses", ""),
              why.get("loses"))
        check("a child whose parent was kept on the last bar has no fresh bars and is skipped",
              "too-new" not in kept and why.get("too-new", "").startswith("0 trades on the bars after its parent"),
              why.get("too-new"))
        check("a parent with no recorded bar cannot vouch for a child", "no-bar" not in kept
              and "not recorded" in why.get("no-bar", ""), why.get("no-bar"))
        check("a row with no kept ancestor is kept as before", "founder" in kept)
        by_t = {e["template"]: e for e in B.list_all(KEEP)}
        lc = (by_t.get("pays") or {}).get("lineage") or {}
        check("the child's lineage: one generation down, its parent named, the line's root kept",
              lc.get("generation") == 1 and lc.get("parents") == ["W"] and lc.get("root") == "W", str(lc))
        check("its trials are the run's 40 plus the line's 500; its comparisons the row's 70",
              lc.get("trials") == 540 and lc.get("compared") == 70, str(lc))
        check("and it records the forward evidence it entered on",
              (lc.get("enteredOn") or {}).get("forwardTrades", 0) >= 10
              and (lc.get("enteredOn") or {}).get("expectancyPct", 0) > 0
              and (lc.get("enteredOn") or {}).get("afterParentBar") == B15[300]["date"], str(lc.get("enteredOn")))
        lf = (by_t.get("founder") or {}).get("lineage") or {}
        check("a founder starts its own line: its own id as root, generation 0, the run's trials",
              lf.get("root") == by_t["founder"]["id"] and lf.get("generation") == 0 and lf.get("trials") == 40
              and lf.get("compared") == 12 and lf.get("lowerBound") is False, str(lf))
        check("a newly kept child still enters as watch: holding needs bars after its own keep",
              by_t["pays"]["status"] == B.WATCH)
    finally:
        shutil.rmtree(KEEP, ignore_errors=True)
finally:
    SV.clear_runs()
    shutil.rmtree(LIN, ignore_errors=True)
print(f"\n  {_pass} passed, {_fail} failed")
sys.exit(1 if _fail else 0)
