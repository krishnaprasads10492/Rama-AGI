"""
test_foulplay.py - does Rama read manipulation footprints, and refuse to read them into clean data? (Section 223.4)

The thing a manipulation detector can do wrong is cry wolf on an ordinary rising stock, or miss the
engineered pump in a thin name. So the tests run it on series whose truth is planted:

    a clean liquid uptrend     -> no flags, level 'clean'
    an illiquid pump-and-dump  -> volume-spike + pump-runup + illiquid, level 'manipulated'
    wash / round-trip churn    -> wash-churn, level 'manipulated'
    absorption (vol, no move)  -> absorption flag
    a near-limit ladder        -> circuit-ladder flag
    a thin float               -> illiquid flag, not 'clean'
    too few bars               -> 'unknown', never a silent 'clean'

And the stance is asserted: detection is for AVOIDANCE, and there is no buy/sell/order language.
Stdlib only; the series are built here. Run:  python -m tests.test_foulplay   (from ai_backend/)
"""
from __future__ import annotations

import pathlib
import sys

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
sys.path.insert(0, str(_HERE))

import foulplay as FP          # noqa: E402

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


def mk(c: float, v: float, rng: float = 0.01, close_at_high: bool = False, low_frac: float = None) -> dict:
    """One bar at close `c`, volume `v`, with a range around it."""
    if close_at_high:
        return {"date": "d", "open": c * (1 - (low_frac or 0.04)), "high": c, "low": c * (1 - (low_frac or 0.04)),
                "close": c, "volume": v}
    return {"date": "d", "open": c, "high": c * (1 + rng), "low": c * (1 - rng), "close": c, "volume": v}


def has(flags: list, fid: str) -> bool:
    return any(f["id"] == fid for f in flags)


print("\nfoulplay - reading manipulation TO AVOID IT\n")

# ─── clean, liquid uptrend: nothing to flag ─────────────────────────────────────────────────────
print("--- a clean liquid uptrend is left alone ---")
clean = []
c = 100.0
for _ in range(60):
    c *= 1.003
    clean.append(mk(c, 100_000))          # turnover ~ 100 * 100k = 10M, liquid; steady volume
a = FP.assess(clean)
check("a clean series is judged", a["ok"] is True)
check("a clean liquid uptrend raises no flags", a["flags"] == [], str(a["flags"]))
check("and its level is 'clean'", a["level"] == "clean", a["level"])

# ─── illiquid pump-and-dump: the signature ──────────────────────────────────────────────────────
print("--- an illiquid pump-and-dump is caught ---")
pump = [mk(50.0, 5_000) for _ in range(30)]       # thin, flat baseline: turnover 50*5000 = 250k
c = 50.0
for i in range(9):
    c *= 1.07                                      # nine run-up bars on elevated volume
    pump.append(mk(c, 20_000))
pump.append(mk(c * 1.07, 100_000))                 # final blow-off volume spike
p = FP.assess(pump)
check("the pump-and-dump is judged", p["ok"] is True)
check("a volume spike is flagged", has(p["flags"], "volume-spike"), str(p["flags"]))
check("the engineered run-up is flagged", has(p["flags"], "pump-runup"), str(p["flags"]))
check("the thin float is flagged", has(p["flags"], "illiquid"), str(p["flags"]))
check("and the level is 'manipulated'", p["level"] == "manipulated", p["level"])

# ─── wash / round-trip churn ────────────────────────────────────────────────────────────────────
print("--- wash / round-trip churn ---")
wash = [mk(100.0, 5_000) for _ in range(20)]
osc = [100.0, 106.0, 99.0, 105.0, 100.0, 107.0, 98.0, 104.0, 100.5, 100.0]   # ends where it began
for px in osc:
    wash.append(mk(px, 60_000))                    # huge turnover, net ~0
w = FP.assess(wash)
check("wash/round-trip churn is flagged", has(w["flags"], "wash-churn"), str(w["flags"]))
check("and a high-severity wash reads as 'manipulated'", w["level"] == "manipulated", w["level"])

# ─── absorption: heavy volume, tiny range ───────────────────────────────────────────────────────
print("--- distribution by absorption ---")
absb = [mk(100.0, 5_000, rng=0.02) for _ in range(30)]
absb.append(mk(100.0, 25_000, rng=0.002))          # 5x volume, one-tenth the usual range
ab = FP.assess(absb)
check("absorption (volume with no move) is flagged", has(ab["flags"], "absorption"), str(ab["flags"]))

# ─── near-limit ladder ──────────────────────────────────────────────────────────────────────────
print("--- a near-limit operator ladder ---")
ladder = [mk(20.0, 8_000) for _ in range(30)]
c = 20.0
for _ in range(4):
    c *= 1.10
    ladder.append(mk(c, 30_000, close_at_high=True))   # +10% closing at the high, four times
ld = FP.assess(ladder)
check("a ladder of near-limit up-closes is flagged", has(ld["flags"], "circuit-ladder"), str(ld["flags"]))

# ─── a thin float on its own ─────────────────────────────────────────────────────────────────────
print("--- a thin float is a caution, not 'clean' ---")
thin = [mk(50.0, 1_000) for _ in range(40)]        # turnover 50k, far below the floor
t = FP.assess(thin)
check("the thin float is flagged illiquid", has(t["flags"], "illiquid"), str(t["flags"]))
check("and it is not read as 'clean'", t["level"] != "clean", t["level"])

# ─── too few bars: unknown, never a silent clean ─────────────────────────────────────────────────
print("--- honesty: too little data is UNKNOWN, not CLEAN ---")
u = FP.assess([mk(100.0, 10_000) for _ in range(10)])
check("too few bars is 'unknown'", u["level"] == "unknown", u["level"])
check("and it says so rather than passing", u["ok"] is False and len(u["unknowns"]) >= 1)

# ─── the stance, and no order language ───────────────────────────────────────────────────────────
print("--- the stance: avoidance only, never exploit (Section 95 / 223.4) ---")
blob = (str(p) + str(w) + str(a)).lower()
check("every assessment carries the avoidance stance", "avoidance" in a["stance"].lower())
check("the stance forbids exploiting manipulation", "exploit" in a["stance"].lower() and "never" in a["stance"].lower())
check("NO order/buy/sell language anywhere in the output",
      not any(x in blob for x in ('"buy', ' buy ', 'sell', 'order', 'place ')), blob[:160])
check("every flag has an id, a severity in the ladder, and a reason",
      all(f.get("id") and f.get("severity") in FP.SEVERITY and f.get("why") for f in (p["flags"] + w["flags"] + ab["flags"])))

# ─── intelligence: the flags read as a scheme, not just a flag (Section 223.11) ──────────────────
print("--- the detector reads as intelligence: scheme, stage, next move, why avoidance protects ---")
check("confidence is always a value in the ladder",
      all(x["confidence"] in FP.CONFIDENCE for x in (a, p, w, u, t, ld, ab)))
check("the pump-and-dump is named as a scheme", p["intel"]["scheme"] == "pump-and-dump", str(p["intel"]))
check("its stage is read as markup", p["intel"]["stage"] == "markup", str(p["intel"]))
check("it says WHY avoidance protects — master would be the exit liquidity",
      "exit liquidity" in p["intel"]["reasoning"], p["intel"]["reasoning"])
check("and the manipulated reading is high confidence", p["confidence"] == "high", p["confidence"])
check("the wash scheme is named", w["intel"]["scheme"] == "wash/round-trip trading", str(w["intel"]))
check("a clean series has no scheme and nothing to be confident about",
      a["intel"]["scheme"] is None and a["confidence"] == "none", str(a["intel"]) + " " + a["confidence"])
check("too little data reads unknown with a reason, never a silent clean",
      u["intel"]["scheme"] is None and "unknown" in u["intel"]["reasoning"] and u["confidence"] == "none",
      str(u["intel"]) + " " + u["confidence"])
check("every named scheme carries a likely-next move and a reason",
      all(x["intel"]["likely_next"] and x["intel"]["reasoning"] for x in (p, w, ld, ab) if x["intel"]["scheme"]))
# The no-order-language rule covers the intelligence text too, across every fixture.
intel_blob = "".join(str(x["intel"]) for x in (a, p, w, u, t, ld, ab)).lower()
check("no order/buy/sell language in any intel reading",
      not any(z in intel_blob for z in ('"buy', ' buy ', 'sell', 'order', 'place ')), intel_blob[:160])

# ─── v1.1: unread is never clean (Section 232.1, D-3, N4) ─────────────────────────────────────────
print("--- v1.1: removing an input turns the verdict into unread, never clean ---")
no_vol = FP.assess([{k: v for k, v in b.items() if k != "volume"} for b in clean])
check("the clean series is complete when volume is present", a["complete"] is True and a["unknowns"] == [])
check("the same series with no volume field is 'unknown', not 'clean'", no_vol["level"] == "unknown", no_vol["level"])
check("and it names every volume pattern it could not read",
      all(any(u.startswith(pid + ":") for u in no_vol["unknowns"])
          for pid in ("volume-spike", "absorption", "wash-churn", "illiquid")), str(no_vol["unknowns"]))
check("an unread series is judged (ok) but not complete", no_vol["ok"] is True and no_vol["complete"] is False)
zero_vol = FP.assess([{**b, "volume": 0} for b in clean])
check("volume zero throughout is also 'unknown', not 'clean'", zero_vol["level"] == "unknown", zero_vol["level"])
check("the intel says what was not read", "volume-spike:" in no_vol["intel"]["reasoning"]
      and "not clean" in no_vol["intel"]["reasoning"], no_vol["intel"]["reasoning"])
check("the placeholder that always said 'computable' is gone", not hasattr(FP, "_was_uncomputable"))
pump_nv = FP.assess([{k: v for k, v in b.items() if k != "volume"} for b in pump])
check("a price footprint is still reported when volume is missing",
      has(pump_nv["flags"], "pump-runup") and pump_nv["level"] != "clean", str(pump_nv["flags"]))
check("and the flag says volume was not read",
      "volume not read" in next(f["what"] for f in pump_nv["flags"] if f["id"] == "pump-runup"))

# ─── v1.1: price bands and locked circuits (D-4) ──────────────────────────────────────────────────
print("--- v1.1: locked circuits and band-limit closes are the ladder ---")
lock = [mk(100.0, 50_000) for _ in range(30)]
c = 100.0
for _ in range(6):
    c = round(c * 1.05, 2)
    lock.append({"date": "d", "open": c, "high": c, "low": c, "close": c, "volume": 10_000})
lk = FP.assess(lock)
lf = next((f for f in lk["flags"] if f["id"] == "circuit-ladder"), None)
check("six locked 5% upper circuits are a ladder", lf is not None, str(lk["flags"]))
check("locked circuits are the strongest ladder evidence: high", lf is not None and lf["severity"] == "high", str(lf))
check("and the flag counts them as locked", lf is not None and "(6 locked)" in lf["what"], str(lf))
check("the level is at least suspect, not 'watch'", lk["level"] in ("suspect", "manipulated"), lk["level"])


def band_series(step_pct: float) -> list:
    s = [mk(200.0, 50_000) for _ in range(30)]
    px = 200.0
    for _ in range(4):
        p0 = px
        px = round(px * (1 + step_pct / 100.0) / 0.05) * 0.05
        s.append({"date": "d", "open": p0, "high": px, "low": p0 * 0.995, "close": px, "volume": 60_000})
    return s


two = band_series(2.0)
check("four +2% closes at the high in a 2% band are a ladder",
      has(FP.assess(two, {"priceBandPct": 2})["flags"], "circuit-ladder"))
inf = next((f for f in FP.assess(two)["flags"] if f["id"] == "circuit-ladder"), None)
check("without a band the 2% limit is inferred, and the flag says so",
      inf is not None and "band inferred" in inf["what"], str(inf))
check("in a 20% band the same +2% closes are not at the limit",
      not has(FP.assess(two, {"priceBandPct": 20})["flags"], "circuit-ladder"))

# ─── v1.1: interval awareness (D-5) ───────────────────────────────────────────────────────────────
print("--- v1.1: intraday bars are read against the same time of day ---")
TIMES = ("09:15", "09:20", "09:25", "09:30", "09:35", "09:40")


def intraday(with_times: bool = True) -> list:
    bars = []
    for day in range(1, 9):
        for j, t in enumerate(TIMES):
            if day == 8 and j > 0:
                break
            v = 50_000 if j == 0 else 10_000            # every session opens on 5x volume
            stamp = f"2026-12-{day:02d}T{t}:00" if with_times else f"2026-12-{day:02d}"
            bars.append({"date": stamp, "open": 2000.0, "high": 2002.0, "low": 1998.0, "close": 2000.0, "volume": v})
    return bars


ib = intraday()
as_daily = FP.assess(ib)
as_5m = FP.assess(ib, {"interval": "5m", "symbol": "test"})
check("read with daily thresholds, an ordinary opening bar looks like a spike",
      has(as_daily["flags"], "volume-spike"), str(as_daily["flags"]))
check("read as 5-minute bars, the same opening bar is ordinary",
      not has(as_5m["flags"], "volume-spike"), str(as_5m["flags"]))
check("and with nothing flagged and every applicable pattern read, it is clean",
      as_5m["level"] == "clean", f'{as_5m["level"]} {as_5m["unknowns"]}')
check("the daily-only patterns say not applicable, and that does not block clean",
      sorted(x.split(":")[0] for x in as_5m["notApplicable"]) == ["circuit-ladder", "wash-churn"],
      str(as_5m["notApplicable"]))
check("intraday turnover is summed per session, so a liquid name is not 'illiquid'",
      not has(as_5m["flags"], "illiquid"))
check("the assessment carries the measurement key", as_5m["key"] == "NSE:TEST@5m", str(as_5m["key"]))
check("no symbol, no key", a["key"] is None)
nt = FP.assess(intraday(with_times=False), {"interval": "5m"})
check("intraday bars without a time of day leave the bucketed patterns unread",
      nt["level"] == "unknown" and any(u.startswith("volume-spike:") for u in nt["unknowns"]), str(nt["unknowns"]))

# ─── v1.1: the dump after the pump (D-6) ──────────────────────────────────────────────────────────
print("--- v1.1: the collapse after a pump is seen ---")
dump = [mk(50.0, 5_000) for _ in range(30)]
c = 50.0
for _ in range(9):
    c *= 1.07
    dump.append(mk(c, 20_000))
for _ in range(6):
    c *= 0.90
    dump.append(mk(c, 15_000))                      # 3x the pre-pump volume, falling 10% a bar
dp = FP.assess(dump)
cf = next((f for f in dp["flags"] if f["id"] == "post-pump-collapse"), None)
check("a +83% pump followed by six -10% bars is flagged as a collapse", cf is not None, str(dp["flags"]))
check("on heavy volume the collapse is high", cf is not None and cf["severity"] == "high", str(cf))
check("in a thin name the collapse reads as the trap pattern", dp["level"] == "manipulated", dp["level"])
check("the intel names the stage: collapse, not markup",
      dp["intel"]["scheme"] == "pump-and-dump" and dp["intel"]["stage"] == "collapse", str(dp["intel"]))
check("and it says why an oversold reading is the trap", "oversold" in dp["intel"]["reasoning"])
check("a pump still rising is not a collapse", not has(p["flags"], "post-pump-collapse"))

# ─── v1.1: the display label (D-14) ───────────────────────────────────────────────────────────────
print("--- v1.1: the label reads footprints, not an accusation ---")
check("every level has a label", set(FP.LABELS) == set(FP.LEVELS))
check("'manipulated' is shown as a trap pattern consistent with manipulation",
      p["label"] == "trap pattern, consistent with manipulation", p["label"])
check("an unknown reading is labelled 'not read'", no_vol["label"] == "not read")
check("no label uses the bare word 'manipulated'", all("manipulated" not in v for v in FP.LABELS.values()))

v11_blob = "".join(str(x) for x in (no_vol, zero_vol, pump_nv, lk, as_5m, as_daily, nt, dp)).lower()
check("no order/buy/sell language in any v1.1 output",
      not any(z in v11_blob for z in ('"buy', ' buy ', 'sell', 'order', 'place ')), v11_blob[:160])

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
