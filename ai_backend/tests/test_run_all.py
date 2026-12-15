"""
test_run_all.py - does the engine runner report each suite honestly, and shape only? (Section 236)

Planted fixture suites with known outcomes are run through the real runner: one that passes, one that
fails with a path in its detail, one that cannot import a module, one that runs past its timeout, and
one that passes but skips rows. The runner must name each status, keep only row labels, and never let
a path or a detail through, because its report travels to a public branch.

Stdlib only. Run:  python -m tests.test_run_all   (from ai_backend/)
"""
from __future__ import annotations

import json
import pathlib
import shutil
import sys
import tempfile

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE))
import run_all as RA                # noqa: E402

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


FIXTURES = {
    "test_ok": 'print("  PASS  a")\nprint("  PASS  b")\nprint("\\n  2 passed, 0 failed")\n',
    "test_bad": ('import sys\nprint("  PASS  a")\n'
                 'print("  FAIL  the edge is measured - C:\\\\Users\\\\someone\\\\secret.txt value 42")\n'
                 'print("\\n  1 passed, 1 failed")\nsys.exit(1)\n'),
    "test_needs": "import numpy_that_is_not_here\n",
    "test_slow": "import time\ntime.sleep(5)\nprint('  1 passed, 0 failed')\n",
    "test_partial": ('print("  PASS  pure row")\nprint("  NOT RUN  dispatcher rows: ModuleNotFoundError: No module named \'numpy\'")\n'
                     'print("\\n  1 passed, 0 failed")\n'),
}

print("\nrun_all - every engine suite, reported honestly and shape only\n")
TMP = pathlib.Path(tempfile.mkdtemp(prefix="rama-runall-"))
try:
    tests = TMP / "tests"
    tests.mkdir()
    (tests / "__init__.py").write_text("", encoding="utf-8")
    for name, body in FIXTURES.items():
        (tests / f"{name}.py").write_text(body, encoding="utf-8")
    (tests / "helper.py").write_text("x = 1\n", encoding="utf-8")
    rep = RA.report(tests, python=sys.executable, timeout=2)
    by = {s["suite"]: s for s in rep["suites"]}

    check("only test_*.py files are suites", sorted(by) == sorted(FIXTURES), str(sorted(by)))
    check("a passing suite is 'pass' with its counts", by["test_ok"]["status"] == "pass"
          and by["test_ok"]["passed"] == 2 and by["test_ok"]["failed"] == 0)
    bad = by["test_bad"]
    check("a failing suite is 'fail', with the label of the failing row", bad["status"] == "fail"
          and bad["failing"] == ["the edge is measured"] and bad["failingTotal"] == 1, str(bad))
    check("the row's detail, with its path and value, never leaves", "secret" not in json.dumps(rep)
          and "someone" not in json.dumps(rep) and "42" not in json.dumps(bad["failing"]))
    check("a suite that cannot import a module is 'not-runnable', never 'fail', and names the module",
          by["test_needs"]["status"] == "not-runnable" and by["test_needs"]["missing"] == "numpy_that_is_not_here",
          str(by["test_needs"]))
    check("a suite past its timeout is 'timeout'", by["test_slow"]["status"] == "timeout", str(by["test_slow"]))
    part = by["test_partial"]
    check("a suite that passes but skipped rows says which, and for want of which module",
          part["status"] == "pass" and part["notRun"] == ["dispatcher rows: ModuleNotFoundError: No module named 'numpy'"]
          and part["missing"] == "numpy", str(part))
    check("the totals count each status", rep["totals"] == {"pass": 2, "fail": 1, "not-runnable": 1, "timeout": 1},
          str(rep["totals"]))
    check("the report names the interpreter and the engine packages, present or not",
          rep["python"] and set(RA.PACKAGES) <= set(rep["packages"]) and "numpy" in rep["packages"])
    check("no traceback text is carried", "Traceback" not in json.dumps(rep))
    check("a label with a path in it has the path replaced",
          RA.label_of(r"wrote C:\Users\x\file.txt ok") == "wrote <path> ok")
    check("a label is cut at the detail separator", RA.label_of("row - detail") == "row")
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"\n  {_pass} passed, {_fail} failed\n")
sys.exit(1 if _fail else 0)
