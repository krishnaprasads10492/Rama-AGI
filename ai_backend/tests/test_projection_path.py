"""
test_projection_path.py - the projection's horizon, clock and centre (Section 242; P-1, P-2, P-5)

  P-1  the floor is one whole session (75 on 5m, 25 on 15m, 7 on 1h, five sessions on 1d); the ceiling
       fits it; a short request is raised and a long one clamped, each said
  the clock: NSE/BSE intraday bars follow 09:15-15:30 IST on weekdays and the session closes are named;
       daily bars skip weekends; anything else is handed back rather than guessed
  P-2  only a flow combination that CLEARED the holdout moves the centre, by its own measured amount,
       over its own measured horizon, never outside its 1-sigma band
  P-5  every centre carries the sentence that names its source

Stdlib only. Run:  python -m tests.test_projection_path   (from ai_backend/)
"""
from __future__ import annotations
import datetime as dt
import math
import pathlib
import random
import sys

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent / "engine"))
import projection_path as P        # noqa: E402
import flow                        # noqa: E402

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


print("--- P-1: the floor is the next session, and the ceiling fits it ---")
floors = {iv: P.floor_bars(iv) for iv in ("1m", "2m", "5m", "15m", "30m", "60m", "1h", "1d", "1wk", "1mo")}
check("75 on 5m, 25 on 15m, 7 on 1h, five sessions on 1d (master's P-1)",
      floors["5m"] == 75 and floors["15m"] == 25 and floors["60m"] == 7 and floors["1h"] == 7 and floors["1d"] == 5, str(floors))
check("and the rest follow the same rule: 375 on 1m, 13 on 30m, one bar on weekly and monthly",
      floors["1m"] == 375 and floors["2m"] == 188 and floors["30m"] == 13 and floors["1wk"] == 1 and floors["1mo"] == 1, str(floors))
check("an interval it does not know has no floor rather than a guessed one", P.floor_bars("7m") is None and P.bar_minutes("x") is None)
check("the intraday ceiling is two sessions, so the rest of today and all of tomorrow fit: 750 on 1m, 150 on 5m, 50 on 15m",
      P.max_bars_ahead("1m") == 750 and P.max_bars_ahead("5m") == 150 and P.max_bars_ahead("15m") == 50)
check("and stays 40 where 40 already held that: 30m, 1h, 1d", all(P.max_bars_ahead(i) == 40 for i in ("30m", "60m", "1d")))
check("anchored on the session's last bar, the floor is exactly one session", P.session_floor("2026-12-15 09:55:00", "5m", "NSE") == 75)
check("anchored after the close, the same", P.session_floor("2026-12-15 10:30:00", "5m", "NSE") == 75)
check("anchored at 11:30 IST, the rest of today (47 bars) and all of tomorrow (75)",
      P.session_floor("2026-12-15 06:00:00", "5m", "NSE") == 122, str(P.session_floor("2026-12-15 06:00:00", "5m", "NSE")))
check("daily bars, and series with no known clock, keep the plain floor",
      P.session_floor("2026-12-15", "1d", "NSE") == 5 and P.session_floor("2026-12-15 15:00:00", "5m", "NASDAQ") == 75)
hs = P.horizon(None, "5m", "2026-12-15 06:00:00", "NSE")
check("the horizon uses that floor when it knows the last bar", hs["bars"] == 122 and hs["floor"] == 122 and hs["ceiling"] == 150)
h = P.horizon(None, "5m")
check("no request means the floor", h["bars"] == 75 and h["requested"] is None and not h["raisedToSession"] and not h["capped"])
h = P.horizon(5, "5m")
check("five bars on 5m is raised to the session, and says so", h["bars"] == 75 and h["raisedToSession"] and h["requested"] == 5)
h = P.horizon(500, "1d")
check("a request past the ceiling is clamped, and says so", h["bars"] == 40 and h["capped"] and not h["raisedToSession"])
check("a request inside the range is kept", P.horizon(30, "15m")["bars"] == 30 and not P.horizon(30, "15m")["capped"])
check("a request that is not a number is the floor, not an error", P.horizon("lots", "1d")["bars"] == 5 and P.horizon(-3, "1d")["bars"] == 5)

print("--- the clock ---")
UTC_OPEN, UTC_CLOSE = dt.time(3, 45), dt.time(10, 0)


def parse(t):
    return dt.datetime.strptime(t, "%Y-%m-%d %H:%M:%S")


def in_session(t):
    d = parse(t)
    return d.weekday() < 5 and UTC_OPEN <= d.time() < UTC_CLOSE


ft = P.forward_times("2026-12-15 09:50:00", 75, "5m", "NSE")      # Tuesday 15:20 IST
check("from 15:20 IST the next 5m bar is 15:25 IST, the last of the session", ft["times"][0] == "2026-12-15 09:55:00", ft["times"][:2])
check("then the next session opens at 09:15 IST", ft["times"][1] == "2026-12-16 03:45:00")
check("75 bars, every one inside a weekday session", len(ft["times"]) == 75 and all(in_session(t) for t in ft["times"]))
check("on the session's own five-minute grid", all((parse(t).minute - 45) % 5 == 0 for t in ft["times"]))
check("the session closes inside the projection are named", ft["sessionEnds"][0] == "2026-12-15 09:55:00"
      and ft["clock"] == "exchange-session")
full = P.forward_times("2026-12-15 09:50:00", P.horizon(None, "5m", "2026-12-15 09:50:00")["bars"], "5m", "NSE")
check("with the session floor, the projection ends exactly at the next session's close",
      len(full["times"]) == 76 and full["times"][-1] == "2026-12-16 09:55:00" and full["sessionEnds"][-1] == full["times"][-1])
check("and holidays are said not to be modelled", "holidays are not modelled" in ft["note"])
fri = P.forward_times("2026-12-18 09:55:00", 3, "5m", "BSE")       # Friday's last bar
check("after Friday's last bar comes Monday's open, on BSE too", fri["times"][0] == "2026-12-21 03:45:00", fri["times"])
sat = P.forward_times("2026-12-19 05:00:00", 2, "15m", "NSE")
check("a stamp on a Saturday rolls to Monday's open", sat["times"][0] == "2026-12-21 03:45:00")
pre = P.forward_times("2026-12-15 02:00:00", 1, "15m", "NSE")
check("a stamp before the open starts at the open", pre["times"][0] == "2026-12-15 03:45:00")
odd = P.forward_times("2026-12-15 05:52:00", 2, "5m", "NSE")
check("a stamp off the grid moves to the next grid bar", odd["times"][0] == "2026-12-15 06:00:00", odd["times"])
hr = P.forward_times("2026-12-15 09:45:00", 8, "60m", "NSE")
check("hourly bars: 15:15 IST is the last, and the next day runs 09:15, 10:15 ... 15:15 IST",
      hr["times"][0] == "2026-12-16 03:45:00" and hr["times"][6] == "2026-12-16 09:45:00" and hr["times"][7] == "2026-12-17 03:45:00",
      hr["times"])
check("seven hourly bars make one session, and its close is named", "2026-12-16 09:45:00" in hr["sessionEnds"])
iso = P.forward_times("2026-12-15T09:50:00Z", 1, "5m", "NSE")
check("an ISO stamp with a Z reads the same", iso and iso["times"][0] == "2026-12-15 09:55:00")
d1 = P.forward_times("2026-12-18", 5, "1d", "NSE")
check("daily bars after Friday: Monday to Friday, no weekend", d1["times"] == ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]
      and d1["sessionEnds"] == [] and d1["clock"] == "weekdays", str(d1))
check("a US intraday series is handed back, not given an Indian session", P.forward_times("2026-12-15 15:00:00", 5, "5m", "NASDAQ") is None)
check("weekly bars are left to the observed spacing", P.forward_times("2026-12-15", 3, "1wk", "NSE") is None)
check("an unreadable stamp, or nothing to place, is handed back", P.forward_times("soon", 3, "5m", "NSE") is None
      and P.forward_times("2026-12-15 05:00:00", 0, "5m", "NSE") is None)

print("--- P-2: only a cleared flow moves the centre ---")
SIG = 0.01


def reading(passed=True, lean=0.5, sharpe=0.2, direction="up", k=5, drivers=("EMA 9/21 trend", "RSI 14 lean")):
    return {"ok": True, "direction": direction, "strength": "moderate", "lean": lean, "horizonBars": k,
            "confidence": "high" if passed else "low", "trialsCharged": 23,
            "drivers": [{"label": d} for d in drivers],
            "verdict": {"passed": passed, "deflated": 0.7, "perBarSharpe": sharpe}}


c = P.flow_centre(reading(), SIG, 75)
check("a cleared combination tilts the centre in its direction", c["kind"] == "flow" and c["tilted"] and c["direction"] == "up")
check("by lean x Sharpe x one bar's sigma x sqrt(its horizon)", abs(c["driftLog"] - 0.5 * 0.2 * SIG * math.sqrt(5)) < 1e-12, str(c["driftLog"]))
check("over the five bars it was measured on, not the 75 drawn", c["driftBars"] == 5)
check("its sentence names the drivers, the gate, the trials and the Sharpe, and that it holds after",
      all(s in c["text"] for s in ("EMA 9/21 trend, RSI 14 lean", "cleared the holdout gate", "23 trials", "0.200", "then held")), c["text"])
dn = P.flow_centre(reading(lean=-0.4, direction="down"), SIG, 75)
check("a downward lean tilts down", dn["direction"] == "down" and dn["driftLog"] < 0)
big = P.flow_centre(reading(lean=1.0, sharpe=3.0), SIG, 75)
check("the tilt never leaves the 1-sigma band of its own horizon", abs(big["driftLog"] - SIG * math.sqrt(5)) < 1e-12)
nope = P.flow_centre(reading(passed=False), SIG, 75)
check("a combination that did NOT clear the gate leaves the centre flat, saying no measured edge",
      nope["kind"] == "none" and not nope["tilted"] and nope["driftLog"] == 0 and nope["text"].startswith("no measured edge"))
check("and still names what it read", nope["drivers"] == ["EMA 9/21 trend", "RSI 14 lean"])
check("a cleared combination leaning neither way is flat", P.flow_centre(reading(lean=0.0, direction="flat"), SIG, 75)["tilted"] is False)
check("a non-positive or missing Sharpe is flat", not P.flow_centre(reading(sharpe=0.0), SIG, 75)["tilted"]
      and not P.flow_centre(reading(sharpe=None), SIG, 75)["tilted"])
check("no reading, or one that failed, is flat and says why", not P.flow_centre(None, SIG, 75)["tilted"]
      and "need at least" in P.flow_centre({"ok": False, "note": "need at least 80 bars"}, SIG, 75)["text"])
short = P.flow_centre(reading(k=5), SIG, 3)
check("a horizon shorter than the measured one is not held, and does not say it is", short["driftBars"] == 3 and "then held" not in short["text"])
m = P.model_centre(0.6, True, SIG, 40)
check("an entitled model still tilts by its edge over even money", m["kind"] == "model" and abs(m["driftLog"] - 0.2 * SIG * math.sqrt(40)) < 1e-12
      and m["driftBars"] == 40)
check("an unentitled model does not", P.model_centre(0.9, False, SIG, 40) is None and P.model_centre(None, True, SIG, 40) is None)
texts = [c["text"], dn["text"], nope["text"], big["text"], m["text"], P.flow_centre(None, SIG, 5)["text"]]
check("no sentence says buy, sell or order", not any(w in " ".join(texts).lower() for w in ("buy", "sell", "order")))

print("--- the path ---")
pts = P.path_points(100.0, SIG, [f"t{i}" for i in range(1, 11)], c)
check("one point per time, numbered from 1", len(pts) == 10 and pts[0]["bar"] == 1 and pts[-1]["time"] == "t10")
check("the centre moves over the measured bars and holds after", pts[4]["mid"] == pts[9]["mid"] and pts[0]["mid"] < pts[4]["mid"]
      and abs(pts[4]["mid"] - round(100.0 * math.exp(c["driftLog"]), 4)) < 1e-9)
check("the bands are measured volatility: sigma x sqrt(i) around the centre",
      all(abs(p["sigmaPct"] - round(SIG * math.sqrt(p["bar"]) * 100, 4)) < 1e-9 for p in pts)
      and abs(pts[9]["upper2"] - pts[9]["mid"] * math.exp(2 * SIG * math.sqrt(10))) < 1e-3)
flat = P.path_points(100.0, SIG, ["a", "b", "c"], nope)
check("a flat centre is the last price extended", all(p["mid"] == 100.0 for p in flat))
check("each band is wider than the one inside it", all(p["lower2"] < p["lower1"] < p["mid"] < p["upper1"] < p["upper2"] for p in pts))

print("--- the pieces together, with a real flow reading ---")
rnd = random.Random(7)
bars, px = [], 100.0
for i in range(400):
    px *= math.exp(0.0008 + rnd.gauss(0, 0.01))
    bars.append({"open": px, "high": px * 1.004, "low": px * 0.996, "close": px, "volume": 1000})
real = flow.read(bars)
rc = P.flow_centre(real, SIG, 75)
check("flow.read's reply is read without error, whatever it concluded", rc["kind"] in ("flow", "none") and isinstance(rc["text"], str)
      and (rc["kind"] == "none") == (not (real.get("verdict") or {}).get("passed")), f"{rc['kind']} / {real.get('verdict')}")
hz = P.horizon(None, "5m", "2026-12-15 06:00:00", "NSE")
fw = P.forward_times("2026-12-15 06:00:00", hz["bars"], "5m", "NSE")
whole = P.path_points(100.0, SIG, fw["times"], rc)
check("from 11:30 IST on 5m: 122 points on the exchange clock, ending at the next session's close",
      len(whole) == 122 and all(in_session(p["time"]) for p in whole) and whole[-1]["time"] == "2026-12-16 09:55:00")

print("--- projection.py uses all of it (read as source: it needs pandas, which this machine may lack) ---")
src = (_HERE.parent / "engine" / "projection.py").read_text(encoding="utf-8")
check("the horizon is this module's, anchored on the last stored bar",
      '_pp.horizon(bars_ahead, interval, vol.get("asOf") if vol["ok"] else None, exchange)' in src)
check("the exchange clock places the bars, with the old spacing only as the fallback",
      "_pp.forward_times(str(d[\"date\"].iloc[-1]), n, interval, exchange)" in src and "_forward_times(d[\"date\"], n, interval)" in src)
check("an entitled model outranks the flow, and nothing else moves the centre",
      "_pp.model_centre(probability, entitled, sigma, n) or _pp.flow_centre(flow_reading, sigma, n)" in src)
check("the points are this module's path", "_pp.path_points(last, sigma, times, centre, BANDS)" in src)
check("forecast asks the flow reader only when no model is entitled, and hands it to the cone",
      'flow_reading = None if ent.get("entitled") else _flow_reading(symbol, exchange, use_interval)' in src
      and 'bool(ent.get("entitled")), lookback, flow_reading)' in src)
check("no request means the session floor, not the horizon's own bar count", "use_bars = int(bars) if bars else None" in src
      and "int(bars or h.bars)" not in src)
check("the risk ruler measures over the same bars the cone drew", "cone_bars = cone.get(\"barsAhead\") or use_bars" in src
      and "_pp.max_bars_ahead(interval)" in src)
check("the ceiling is one number, this module's", "MAX_BARS_AHEAD = _pp.BASE_MAX_BARS_AHEAD" in src)

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
