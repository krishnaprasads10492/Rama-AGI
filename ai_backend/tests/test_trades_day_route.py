"""
test_trades_day_route.py - POST /trades/day, the route behind StockMind's TODAY card (spec Section 240)

`test_trade_attribution` proves the arithmetic (`trade_attribution.today`) with the stdlib alone. This proves the
route around it: the schema refuses what the bridge refuses (more than 1,000 fills, a day that is not a date, a
capital that is not positive), and a valid request comes back as the day reading, stored nowhere.

Needs fastapi's test client and the engine's own imports; without them this prints SKIP and exits 0, and the
engine feed (Section 236) reports it from a machine where they exist.
Run:  python -m tests.test_trades_day_route   (from ai_backend/)
"""
from __future__ import annotations
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_TMP = tempfile.mkdtemp(prefix="rama-tradesday-test-")
os.environ["STOCKMIND_DATA_DIR"] = os.path.join(_TMP, "history")
os.environ["STOCKMIND_MODELS_DIR"] = os.path.join(_TMP, "models")
try:
    from fastapi.testclient import TestClient
    import main as app_main
    client = TestClient(app_main.app)
except Exception as _exc:                                           # pragma: no cover - environment dependent
    print(f"SKIP  test_trades_day_route: the engine's web stack is not installed here ({type(_exc).__name__}: {_exc}). Nothing was checked.")
    sys.exit(0)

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


D = "2026-12-15"


def kite(tid, side, qty, price, at):
    return {"trade_id": tid, "order_id": f"o{tid}", "tradingsymbol": "INFY", "exchange": "NSE", "product": "MIS",
            "transaction_type": side, "quantity": qty, "average_price": price, "fill_timestamp": at}


print("\n--- POST /trades/day ---")
before = sorted(os.listdir(_TMP))
r = client.post("/trades/day", json={"fills": [kite("1", "BUY", 10, 1500.0, f"{D} 09:20:00"),
                                               kite("2", "SELL", 10, 1530.0, f"{D} 14:00:00")], "day": D, "capital": 500000})
body = r.json() if r.status_code == 200 else {}
check("a valid session comes back as the day reading", r.status_code == 200 and body.get("ok") is True
      and body["day"]["day"] == D and body["day"]["realised"] == 300.0 and body["fills"] == 2, str(body)[:300])
check("with its scope sentence and what is still open", isinstance(body.get("scope"), str) and body["day"]["open"] == {})
check("and no proposal or record: linking waits for the trade store", "proposals" not in body and "record" not in body)
check("an empty session is no trades, not an error",
      client.post("/trades/day", json={"fills": [], "day": D}).json()["day"]["status"] == "no-trades")
check("more than 1,000 fills is refused by the schema (422)",
      client.post("/trades/day", json={"fills": [{}] * 1001, "day": D}).status_code == 422)
check("exactly 1,000 is read", client.post("/trades/day", json={"fills": [{}] * 1000, "day": D}).status_code == 200)
for what, payload in (("no day", {"fills": []}), ("a day that is not a date", {"fills": [], "day": "15/12/2026"}),
                      ("a day with more after it", {"fills": [], "day": f"{D}x"}),
                      ("a zero capital", {"fills": [], "day": D, "capital": 0}),
                      ("a negative capital", {"fills": [], "day": D, "capital": -1})):
    check(f"{what} is refused by the schema (422)", client.post("/trades/day", json=payload).status_code == 422)
check("nothing was written by any of it", sorted(os.listdir(_TMP)) == before, f"{before} -> {sorted(os.listdir(_TMP))}")

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
