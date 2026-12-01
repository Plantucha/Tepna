# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`witness_run` — the one process whose exit code and failing tests a refutation may trust.

Residue `2026-11-30-a-refutation-reads-its-second-vote-from-the-first-sweeps-file`: the corroboration
step used to call `mut.run_one(..., reuse=True)` and then read `exit_code_by_key` out of the REUSED
work tree's `.meta`, a file the FIRST sweep wrote. A re-run that died before pytest recorded anything
left the first sweep's exit code answering as the second vote, and the gate printed `corroborated`.
Measured on #6328: 8 of 8 claimed keys, every re-run dead of pytest exit 4.

These tests assert the CALL LIST and the environment, not a return value a stub chose. The evidence is
first-hand because of WHICH process produced it and WHAT the gate asked it, so that is what they pin.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import mutation_diff as M  # noqa: E402


def test_the_witness_run_asks_pytest_itself_and_activates_the_mutant_from_the_environment(monkeypatch):
    """The mutant arrives as `MUTANT_UNDER_TEST`, which mutmut's trampoline reads.

    That is what removes the second generation pass AND the stale file: the run needs no mutmut
    invocation, so there is no `.meta` for anyone to re-read."""
    seen: dict = {}

    def fake_run(argv, **kw):
        seen["argv"] = argv
        seen.update(kw)
        return subprocess.CompletedProcess(argv, 1, stdout="FAILED tests/a.py::t1 - boom\n", stderr="")

    monkeypatch.setattr(M.subprocess, "run", fake_run)
    rc, ids = M.witness_run(Path("/tmp/work-x"), ["tests/a.py", "tests/b.py"], "mod.x__mutmut_7")

    assert (rc, ids) == (1, ["tests/a.py::t1"])
    assert seen["argv"][:3] == [sys.executable, "-m", "pytest"]
    assert seen["argv"][3:5] == ["tests/a.py", "tests/b.py"]
    assert seen["env"]["MUTANT_UNDER_TEST"] == "mod.x__mutmut_7"
    # A stale .pyc answers for the mutant otherwise — the hand-measurement trap, here by construction.
    assert seen["env"]["PYTHONDONTWRITEBYTECODE"] == "1"
    assert seen["cwd"] == "/tmp/work-x"
    assert seen["capture_output"] is True
    # `text=True` decodes the pipes. Without it `stdout` arrives as bytes, `failing_node_ids` is
    # handed a `bytes` and `splitlines()` yields `bytes` lines, so `startswith("FAILED ")` raises
    # TypeError inside the corroboration arm — a crash where the contract promises a witness list.
    assert seen["text"] is True
    assert seen["timeout"] == M.WITNESS_TIMEOUT_SEC


def test_the_witness_run_disables_the_coverage_floor_it_would_otherwise_trip(monkeypatch):
    """`--no-cov` is load-bearing, not tidiness.

    The repo configuration carries `--cov-fail-under=100`. Evaluated over a one-mutant SELECTION it
    fails for coverage, so pytest exits 1 and names no test — a non-detection that would read as a
    second vote on exit code alone. The flag removes the whole question."""
    seen: dict = {}
    monkeypatch.setattr(
        M.subprocess,
        "run",
        lambda argv, **kw: seen.update(argv=argv) or subprocess.CompletedProcess(argv, 0, stdout="", stderr=""),
    )
    M.witness_run(Path("/tmp/w"), ["tests/a.py"], "m")
    assert "--no-cov" in seen["argv"]
    # `-rfE` is load-bearing too: without it `-q` prints no short summary, so a real kill would
    # name no test and this instrument would refuse every refutation it was built to evidence.
    assert "-rfE" in seen["argv"]
    assert "no:cacheprovider" in seen["argv"]


def test_a_witness_run_that_times_out_reports_NO_exit_code_and_no_witness(monkeypatch):
    """`None`, never 0. A run that did not finish is not a survival, and §∅ forbids the sentinel."""

    def fake_run(argv, **kw):
        raise subprocess.TimeoutExpired(argv, kw["timeout"])

    monkeypatch.setattr(M.subprocess, "run", fake_run)
    assert M.witness_run(Path("/tmp/w"), ["tests/a.py"], "m") == (None, [])


def test_a_witness_run_that_cannot_START_reports_NO_exit_code_and_no_witness(monkeypatch):
    """An absent interpreter or an unreadable work tree is an absence, not a verdict."""

    def fake_run(argv, **kw):
        raise OSError("no such work tree")

    monkeypatch.setattr(M.subprocess, "run", fake_run)
    assert M.witness_run(Path("/tmp/gone"), ["tests/a.py"], "m") == (None, [])


def test_a_collection_error_on_STDERR_is_still_a_witness(monkeypatch):
    """Reading stdout alone would drop the witness for the failures hardest to attribute."""
    monkeypatch.setattr(
        M.subprocess,
        "run",
        lambda argv, **kw: subprocess.CompletedProcess(argv, 2, stdout="", stderr="ERROR tests/c.py::t3 - import\n"),
    )
    assert M.witness_run(Path("/tmp/w"), ["tests/c.py"], "m") == (2, ["tests/c.py::t3"])


def test_the_timeout_is_a_constant_and_not_derived_from_a_value_that_can_be_absent():
    """Deriving it from the caller's clean time adds a branch over an optional value for nothing."""
    assert M.WITNESS_TIMEOUT_SEC == 3600
