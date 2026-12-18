"""
projection_path.py - how far the projection reaches, where its bars sit in time, and what moves its centre
(Section 242; master's approved P-1, P-2 and P-5 of Section 238).

Master: "strategy needs to be uphold by code; preojection is not a simple thing it should atleast project
the flow if market a min of next session ... worst presentation of projection." Three defects sat behind
that sentence, and this module is the fix for each:

  1. THE HORIZON WAS FIVE BARS. Five 5-minute bars is twenty-five minutes, which is not "the next session".
     The floor is now one whole session of bars (P-1): 75 on 5m, 25 on 15m, 7 on 1h, and five sessions on
     daily bars. On the exchange clock the floor reaches the close of the next WHOLE session, so a
     projection anchored mid-session covers the rest of today and all of tomorrow. The ceiling was a flat
     40 bars, which cannot hold a session of 5m bars; intraday it is now two sessions, and a daily cone
     still stops at 40.
  2. THE CLOCK RAN THROUGH THE NIGHT. Projected intraday bars were placed at the observed bar spacing with
     no session, so 75 bars ahead of 15:00 ran to 21:15 IST. On NSE and BSE the bars now follow the
     exchange session (09:15 to 15:30 IST, weekdays) and the projection says where each session closes.
  3. THE CENTRE WAS FLAT EVEN WHEN SOMETHING WAS MEASURED. Only a gate-cleared MODEL could tilt it, and no
     model has cleared. The flow reader (flow.py, Section 223.13) measures which indicator combination
     tracks this instrument's near flow on a holdout the search never saw. When that combination CLEARED
     the deflated-Sharpe gate, its current lean now tilts the centre (P-2), by an amount its own holdout
     measured, over the horizon it was measured on, and no further. When it did not clear, the centre stays
     flat and says "no measured edge".

WHAT THE TILT IS, IN NUMBERS. The flow reader judges positions held for k bars (k = its horizon). Its
holdout per-bar Sharpe S is mean over standard deviation of those k-bar position returns, so the expected
k-bar move of a full position is S times the k-bar sigma, and a lean L in [-1, +1] is a fraction of a
position. The centre therefore moves L * S * sigma_bar * sqrt(k) in log price over the first k bars, and
holds after: beyond the measured horizon no direction was measured, so none is drawn. |L * S| is capped
at 1, so the centre can never leave its own 1-sigma band.

STDLIB ONLY, like signal_math.py, so every branch is tested on a machine with no scientific stack.
projection.py (pandas) calls it.
"""
from __future__ import annotations

import datetime as _dt
import math
from typing import Optional

SESSION_MINUTES = 375                    # NSE/BSE cash session, 09:15 to 15:30 IST
SESSION_OPEN_UTC = (3, 45)               # 09:15 IST; stored intraday stamps are naive UTC (Section 73)
SESSION_CLOSE_UTC = (10, 0)              # 15:30 IST
SESSION_AWARE_EXCHANGES = ("NSE", "BSE")
BASE_MAX_BARS_AHEAD = 40                 # the old ceiling, kept for daily and coarser bars
FLOOR_SESSIONS_INTRADAY = 1              # P-1: at least the whole next session
FLOOR_SESSIONS_DAILY = 5                 # P-1: five sessions on daily bars
MAX_CENTRE_SIGMAS = 1.0                  # the centre never leaves its own 1-sigma band

# Minutes one bar spans. Daily and coarser are counted in sessions, as store.INTERVAL_SESSIONS does.
INTRADAY_MINUTES = {"1m": 1, "2m": 2, "3m": 3, "5m": 5, "10m": 10, "15m": 15, "30m": 30,
                    "60m": 60, "1h": 60, "90m": 90, "4h": 240}
COARSE_SESSIONS = {"1d": 1, "5d": 5, "1wk": 5, "1mo": 21, "3mo": 63}


def _iv(interval: str) -> str:
    return str(interval or "").strip().lower()


def bar_minutes(interval: str) -> Optional[int]:
    """Trading minutes one bar spans, or None for an interval this module does not know."""
    iv = _iv(interval)
    if iv in INTRADAY_MINUTES:
        return INTRADAY_MINUTES[iv]
    if iv in COARSE_SESSIONS:
        return COARSE_SESSIONS[iv] * SESSION_MINUTES
    return None


def is_intraday(interval: str) -> bool:
    return _iv(interval) in INTRADAY_MINUTES


def floor_bars(interval: str) -> Optional[int]:
    """P-1: the fewest bars a projection may cover on this interval - a whole session, or five on daily."""
    span = bar_minutes(interval)
    if not span:
        return None
    sessions = FLOOR_SESSIONS_INTRADAY if is_intraday(interval) else FLOOR_SESSIONS_DAILY
    return max(1, math.ceil(sessions * SESSION_MINUTES / span))


def max_bars_ahead(interval: str) -> int:
    """
    The ceiling. Intraday it is two sessions of bars, because a projection anchored mid-session must reach
    the close of the NEXT whole session (the rest of today plus all of tomorrow, at most two sessions less
    a bar). Daily and coarser keep the old 40, which already holds five sessions.
    """
    base = floor_bars(interval) or 0
    return max(BASE_MAX_BARS_AHEAD, 2 * base if is_intraday(interval) else base)


def session_floor(last_stamp: str, interval: str, exchange: str = "NSE") -> Optional[int]:
    """
    P-1 on the exchange clock: the bars from the last stored bar to the close of the next WHOLE session.

    Anchored on the session's last bar (or after the close) that is exactly one session. Anchored mid-session
    it is the rest of today plus all of the next session, so the projection always ends at a session close
    and the close marker is the projection's own end. Where the clock is not known, one session of bars.
    """
    base = floor_bars(interval)
    if not base or not is_intraday(interval):
        return base
    ft = forward_times(last_stamp, 2 * base + 1, interval, exchange)
    if not ft or not ft["sessionEnds"]:
        return base
    times, ends = ft["times"], ft["sessionEnds"]
    opens_a_session = times[0][11:16] == "%02d:%02d" % SESSION_OPEN_UTC
    target = ends[0] if opens_a_session else (ends[1] if len(ends) > 1 else None)
    return times.index(target) + 1 if target in times else base


def horizon(requested, interval: str, last_stamp: Optional[str] = None, exchange: str = "NSE") -> dict:
    """
    The bar count a projection will cover, and what was done to the request to get there.

    A request below the floor is RAISED to it and says so; a request above the ceiling is CLAMPED and says
    so. No request means the floor. Nothing is changed silently. With the last stored bar's stamp, the
    floor reaches the close of the next whole session (`session_floor`).
    """
    floor = (session_floor(last_stamp, interval, exchange) if last_stamp else None) or floor_bars(interval) or 1
    ceiling = max(max_bars_ahead(interval), floor)
    try:
        req = int(requested) if requested not in (None, "", 0) else None
    except (TypeError, ValueError):
        req = None
    asked = req if req is not None and req > 0 else floor
    bars = min(max(asked, floor), ceiling)
    return {"bars": bars, "requested": req, "floor": floor, "ceiling": ceiling,
            "raisedToSession": req is not None and 0 < req < floor, "capped": asked > ceiling}


# ─── The clock: where projected bars sit in time ──────────────────────────────

def _parse(stamp: str) -> Optional[_dt.datetime]:
    s = str(stamp or "").strip().replace("T", " ")
    if s.endswith("Z"):
        s = s[:-1]
    if len(s) > 19 and s[19] in "+-":
        s = s[:19]                       # an offset on a stamp the store keeps as naive UTC is dropped, not applied
    for fmt, width in (("%Y-%m-%d %H:%M:%S", 19), ("%Y-%m-%d %H:%M", 16), ("%Y-%m-%d", 10)):
        try:
            return _dt.datetime.strptime(s[:width], fmt)
        except ValueError:
            continue
    return None


def _next_weekday(d: _dt.date) -> _dt.date:
    d = d + _dt.timedelta(days=1)
    while d.weekday() >= 5:
        d = d + _dt.timedelta(days=1)
    return d


def forward_times(last_stamp: str, n: int, interval: str, exchange: str = "NSE") -> Optional[dict]:
    """
    Where the next n bars sit, on the exchange's own clock, or None when this module cannot say.

    Intraday on NSE and BSE: bars start at the session open (09:15 IST) every `span` minutes, the last one
    starting before the close (15:30 IST), weekdays only. Daily and coarser: weekdays (one bar per session),
    and for weekly and monthly bars the observed spacing is left to projection.py. Exchange holidays are
    not modelled, and the reply says so.

    @returns {times: [...], sessionEnds: [...], clock: str, note: str} or None (the caller falls back to
             the observed bar spacing, and says that instead)
    """
    n = max(0, int(n or 0))
    last = _parse(last_stamp)
    iv = _iv(interval)
    if last is None or n == 0:
        return None
    exch = str(exchange or "").strip().upper()
    if iv == "1d":
        out, d = [], last.date()
        for _ in range(n):
            d = _next_weekday(d)
            out.append(d.strftime("%Y-%m-%d"))
        return {"times": out, "sessionEnds": [], "clock": "weekdays",
                "note": "one bar per weekday; exchange holidays are not modelled"}
    if iv not in INTRADAY_MINUTES or exch not in SESSION_AWARE_EXCHANGES:
        return None
    span = INTRADAY_MINUTES[iv]
    o_h, o_m = SESSION_OPEN_UTC
    c_h, c_m = SESSION_CLOSE_UTC

    def open_of(day: _dt.date) -> _dt.datetime:
        return _dt.datetime(day.year, day.month, day.day, o_h, o_m)

    def close_of(day: _dt.date) -> _dt.datetime:
        return _dt.datetime(day.year, day.month, day.day, c_h, c_m)

    times, ends = [], []
    cursor = last + _dt.timedelta(minutes=span)
    day = cursor.date()
    if cursor.weekday() >= 5 or cursor >= close_of(day):
        cursor = open_of(_next_weekday(cursor.date()))
    elif cursor < open_of(day):
        cursor = open_of(day)
    else:
        # Keep the session's own grid: bars start at the open plus a whole number of spans.
        k = math.ceil((cursor - open_of(day)).total_seconds() / 60.0 / span)
        cursor = open_of(day) + _dt.timedelta(minutes=k * span)
        if cursor >= close_of(day):
            day = _next_weekday(day)
            cursor = open_of(day)
    while len(times) < n:
        times.append(cursor.strftime("%Y-%m-%d %H:%M:%S"))
        nxt = cursor + _dt.timedelta(minutes=span)
        if nxt >= close_of(cursor.date()):
            ends.append(times[-1])
            day = _next_weekday(cursor.date())
            nxt = open_of(day)
        cursor = nxt
    return {"times": times, "sessionEnds": ends, "clock": "exchange-session",
            "note": f"{exch} session, 09:15 to 15:30 IST on weekdays; exchange holidays are not modelled"}


# ─── The centre: what is allowed to move it ───────────────────────────────────

def _flat(text: str, **extra) -> dict:
    return {"kind": "none", "direction": "flat", "tilted": False, "driftLog": 0.0, "driftBars": 0,
            "text": text, **extra}


def model_centre(probability, entitled: bool, sigma_bar: float, n: int) -> Optional[dict]:
    """A gate-cleared model's tilt (Section 78), unchanged in meaning: edge over even money times one horizon sigma."""
    if probability is None or not entitled:
        return None
    try:
        edge = max(-1.0, min(1.0, (float(probability) - 0.5) * 2.0))
    except (TypeError, ValueError):
        return None
    drift = edge * sigma_bar * math.sqrt(n)
    direction = "up" if drift > 0 else ("down" if drift < 0 else "flat")
    return {"kind": "model", "direction": direction, "tilted": drift != 0, "driftLog": drift, "driftBars": n,
            "text": (f"centre from a model that cleared the acceptance gate, tilted by its edge over even money "
                     f"({edge:+.3f}) scaled by one horizon-sigma")}


def flow_centre(reading: Optional[dict], sigma_bar: float, n: int) -> dict:
    """
    P-2: the flow reader's lean moves the centre ONLY when its combination cleared the holdout gate.

    @param reading   flow.read(...)'s reply, or None when it could not run
    @param sigma_bar one bar's sigma as a fraction (0.01 is 1%)
    @param n         bars the projection covers
    """
    if not isinstance(reading, dict) or not reading.get("ok"):
        why = (reading or {}).get("note") if isinstance(reading, dict) else None
        return _flat("no measured edge: the flow reader could not read this series"
                     + (f" ({why})" if why else ""))
    verdict = reading.get("verdict") or {}
    drivers = [d.get("label") for d in (reading.get("drivers") or []) if isinstance(d, dict) and d.get("label")]
    common = {"drivers": drivers, "trialsCharged": reading.get("trialsCharged") or 0,
              "confidence": reading.get("confidence") or "none"}
    if not verdict.get("passed"):
        return _flat("no measured edge: no indicator combination cleared the holdout gate for this "
                     "instrument's near flow, so its lean does not move the centre", **common)
    try:
        sharpe = float(verdict.get("perBarSharpe"))
        lean = float(reading.get("lean") or 0.0)
    except (TypeError, ValueError):
        return _flat("no measured edge: the holdout reported no usable Sharpe", **common)
    if not (sharpe > 0) or not math.isfinite(sharpe) or not math.isfinite(lean):
        return _flat("no measured edge: the holdout Sharpe is not positive", **common)
    direction = reading.get("direction")
    if direction not in ("up", "down") or lean == 0:
        return _flat("the measured combination leans neither way on the last bar, so the centre stays flat",
                     **common)
    k = max(1, min(int(reading.get("horizonBars") or 1), int(n)))
    scale = max(-MAX_CENTRE_SIGMAS, min(MAX_CENTRE_SIGMAS, lean * sharpe))
    drift = scale * sigma_bar * math.sqrt(k)
    names = ", ".join(drivers) if drivers else "the measured combination"
    held = f", then held: the lean was measured over {k} bars and no further" if k < n else ""
    return {"kind": "flow", "direction": "up" if drift > 0 else "down", "tilted": True, "driftLog": drift,
            "driftBars": k, "lean": round(lean, 4), "perBarSharpe": round(sharpe, 4), **common,
            "text": (f"centre from the flow reader: {names} lean {reading.get('direction')} "
                     f"({reading.get('strength') or 'weak'}), a combination that cleared the holdout gate after "
                     f"{common['trialsCharged']} trials (per-bar Sharpe {sharpe:.3f}); it moves the centre over "
                     f"{k} bars{held}")}


def path_points(last: float, sigma_bar: float, times: list, centre: dict, bands=(1.0, 2.0)) -> list:
    """
    The projected points: a centre that moves only over the bars its source measured, and bands around it.
    Point i's bands use sigma_bar * sqrt(i), measured volatility, whatever moved the centre.
    """
    drift = float(centre.get("driftLog") or 0.0)
    k = max(1, int(centre.get("driftBars") or 1))
    out = []
    for i, t in enumerate(times, start=1):
        s = sigma_bar * math.sqrt(i)
        mid = last * math.exp(drift * min(i, k) / k)
        pt = {"time": t, "bar": i, "mid": round(mid, 4), "sigmaPct": round(s * 100, 4)}
        for b in bands:
            pt[f"upper{int(b)}"] = round(mid * math.exp(b * s), 4)
            pt[f"lower{int(b)}"] = round(mid * math.exp(-b * s), 4)
        out.append(pt)
    return out
