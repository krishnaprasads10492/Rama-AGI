"""
run_all.py - run every engine suite on THIS machine and say what happened, shape only (spec Section 236).

The office machine this project is developed on cannot install the engine's numpy/pandas stack, so
every suite that needs it reads "NOT verified here". Master's own machine runs the installed app with
the engine. This runs every `tests/test_*.py` there, with the interpreter it is started with, and
writes one JSON summary that `scripts/engineFeed.cjs` ships to the `build-logs` branch, where a
development session reads it (`scripts/readFieldFeed.cjs`).

SHAPE ONLY. For each suite: its status, its pass and fail counts, the labels of failing rows (the
text before " - ", which is the test's own description), the rows that said NOT RUN, and the name of
a missing module. Never a traceback, never a row's detail text, never a path: the branch is public.

A suite that cannot import a module is `not-runnable`, never `fail`: "this machine lacks numpy" and
"the code is wrong" are different findings.

Run:  python ai_backend/tests/run_all.py --json <file>   (any working directory)
"""
from __future__ import annotations

import argparse
import importlib.metadata as _md
import json
import os
import pathlib
import platform
import re
import subprocess
import sys
import time

SCHEMA = 1
PACKAGES = ("numpy", "pandas", "scipy", "scikit-learn", "lightgbm", "xgboost", "torch", "joblib",
            "fastapi", "uvicorn", "httpx", "pydantic", "ta")
SUMMARY_RE = re.compile(r"(\d+)\s+passed,\s+(\d+)\s+failed")
FAIL_RE = re.compile(r"^\s*FAIL\s+(.+)$")
NOT_RUN_RE = re.compile(r"^\s*NOT RUN\s+(.+)$")
MISSING_RE = re.compile(r"No module named '([^']+)'")
MAX_LABELS = 20
MAX_LABEL_CHARS = 160
DEFAULT_TIMEOUT = 900


def discover(tests_dir: pathlib.Path) -> list:
    return sorted(p.stem for p in tests_dir.glob("test_*.py"))


def label_of(text: str) -> str:
    """The row's own description: everything before ' - ', where the detail begins."""
    head = text.split(" - ", 1)[0].strip()
    head = re.sub(r"[A-Za-z]:[\\/][^\s'\"]*", "<path>", head)       # never a path, even in a label
    return head[:MAX_LABEL_CHARS]


def parse(output: str, code, timed_out: bool) -> dict:
    lines = output.splitlines()
    m = None
    for line in lines:
        mm = SUMMARY_RE.search(line)
        if mm:
            m = mm
    failing = [label_of(x.group(1)) for x in (FAIL_RE.match(l) for l in lines) if x]
    not_run = [label_of(x.group(1)) for x in (NOT_RUN_RE.match(l) for l in lines) if x]
    missing = None
    mm = MISSING_RE.search(output)
    if mm:
        missing = mm.group(1).split(".")[0]
    out = {"passed": int(m.group(1)) if m else None, "failed": int(m.group(2)) if m else None,
           "failing": failing[:MAX_LABELS], "failingTotal": len(failing), "notRun": not_run[:MAX_LABELS],
           "missing": None, "exitCode": code}
    if timed_out:
        out["status"] = "timeout"
    elif m:
        out["status"] = "pass" if out["failed"] == 0 and code == 0 else "fail"
    elif missing:
        out["status"], out["missing"] = "not-runnable", missing
    else:
        out["status"] = "error"
    if out["status"] == "pass" and missing:
        out["missing"] = missing             # a suite that ran but skipped part of itself for a module
    return out


def run_suite(name: str, *, python: str, cwd: pathlib.Path, timeout: int) -> dict:
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONIOENCODING="utf-8")
    t0 = time.time()
    try:
        r = subprocess.run([python, "-B", "-m", f"tests.{name}"], cwd=str(cwd), env=env, capture_output=True,
                           timeout=timeout, text=True, encoding="utf-8", errors="replace")
        res = parse((r.stdout or "") + "\n" + (r.stderr or ""), r.returncode, False)
    except subprocess.TimeoutExpired as exc:
        partial = (exc.stdout or "") if isinstance(exc.stdout, str) else ""
        res = parse(partial, None, True)
    return dict(res, suite=name, seconds=round(time.time() - t0, 1))


def package_versions() -> dict:
    out = {}
    for p in PACKAGES:
        try:
            out[p] = _md.version(p)
        except Exception:
            out[p] = None
    return out


def report(tests_dir: pathlib.Path, *, python: str, timeout: int = DEFAULT_TIMEOUT, only=None) -> dict:
    names = [n for n in discover(tests_dir) if not only or n in only]
    suites = [run_suite(n, python=python, cwd=tests_dir.parent, timeout=timeout) for n in names]
    totals = {}
    for s in suites:
        totals[s["status"]] = totals.get(s["status"], 0) + 1
    return {"schema": SCHEMA, "kind": "engine-suites",
            "python": platform.python_version(), "implementation": platform.python_implementation(),
            "platform": sys.platform, "packages": package_versions(),
            "suites": suites, "totals": totals,
            "rows": {"passed": sum(s["passed"] or 0 for s in suites), "failed": sum(s["failed"] or 0 for s in suites)}}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", required=True)
    ap.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT)
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--tests-dir", default=str(pathlib.Path(__file__).resolve().parent))
    a = ap.parse_args(argv)
    rep = report(pathlib.Path(a.tests_dir), python=sys.executable, timeout=a.timeout, only=a.only)
    pathlib.Path(a.json).write_text(json.dumps(rep, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
