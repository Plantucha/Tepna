# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The two loops of `mutate_diff.py` that tie each mutant to the text of its own diff.

The first loop gives each generated mutant its key, and a kill refutes the claim with that key. The
second loop gives each survivor its key, and a recorded claim excuses it. No test drove them, so a
loop that gave each mutant the key of the first one stayed green. Here mutmut makes a real folder and
the real `main` reads it. `main` runs in a child process, because an import of the tool puts the whole
file into the coverage count.

Found by Lark, board #29996, 2026-12-28.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import mutation_diff as M  # noqa: E402

TOOL = Path(__file__).resolve().parents[1] / "tools" / "mutate_diff.py"

BASE = """\
def grade(n):
    return n
"""
MODULE = """\
def grade(n):
    a = n + 1
    b = n * 3
    if n > 3:
        return a - b
    return b
"""
# No test asks n = 3 or n = 4, so the two mutants of the comparison live and all others die.
TESTS = """\
import mod


def test_grade():
    assert mod.grade(9) == -17
    assert mod.grade(1) == 3
"""
CONFIG = """\
[tool.pytest.ini_options]
testpaths = ["tests"]
[tool.mutmut]
source_paths = ["mod.py"]
also_copy = ["tests"]
pytest_add_cli_args_test_selection = ["tests/test_mod.py"]
"""
# The part of `tools/mutate.py` that `main` calls. The folder is made before, by the real mutmut.
STUB = """\
import pathlib

HERE = pathlib.Path(__file__).resolve().parent.parent


def tests_for(module):
    return ["tests/test_mod.py"]


def clean_run_seconds(tests, cap_sec=None):
    return 0.1, True


def run_one(module, **kwargs):
    return {"module": module, "work": str(HERE), "results": (HERE / "results.txt").read_text(encoding="utf-8")}
"""
RUNNER = r"""
import importlib.util, json, pathlib, sys

tool, root, claims, lose, out = sys.argv[1:]
spec = importlib.util.spec_from_file_location("mutate_diff_under_test", tool)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.HERE = pathlib.Path(root)
mod.VENV_PY = pathlib.Path(sys.executable)
mod._PY_PATH = mod.VENV_PY
mod.changed_lines = lambda base: {"mod.py": {2, 3, 4, 5, 6}}
mod.load_equivalence = lambda *a, **k: {"mod.py": json.loads(claims)}
real = mod.mutant_shows
mod.mutant_shows = lambda *a: {n: t for n, t in real(*a).items() if n != lose}
raise SystemExit(mod.main(["--base", "HEAD", "--json", out]))
"""


def _env() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if not k.startswith(("MUTANT", "PYTEST", "COV", "GIT_"))}


@pytest.fixture(scope="module")
def project(tmp_path_factory):
    """A repository whose working copy changes `grade`, with the folder that mutmut made for it."""
    pytest.importorskip("mutmut")
    root = tmp_path_factory.mktemp("loops") / "capture-host"
    (root / "tests").mkdir(parents=True)
    (root / "tools").mkdir()
    files = {"tests/test_mod.py": TESTS, "pyproject.toml": CONFIG, "tools/mutate.py": STUB, "mod.py": BASE}
    for name, text in files.items():
        (root / name).write_text(text, encoding="utf-8")
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
    for args in (["init", "-q"], ["add", "capture-host"], ["commit", "-q", "--no-verify", "-m", "base"]):
        subprocess.run([*git, *args], cwd=root.parent, env=_env(), check=True, capture_output=True)
    (root / "mod.py").write_text(MODULE, encoding="utf-8")
    mutmut = [sys.executable, "-m", "mutmut"]
    subprocess.run([*mutmut, "run"], cwd=root, env=_env(), capture_output=True, timeout=100)
    results = subprocess.run([*mutmut, "results"], cwd=root, env=_env(), capture_output=True, text=True, check=True)
    (root / "results.txt").write_text(results.stdout, encoding="utf-8")
    return root


@pytest.fixture(scope="module")
def mutants(project):
    """`{name: (key, exit code)}`, with each key from the real `mutmut show`."""
    meta = json.loads((project / "mutants" / "mod.py.meta").read_text(encoding="utf-8"))["exit_code_by_key"]
    show = [sys.executable, "-m", "mutmut", "show"]
    texts = {n: subprocess.run([*show, n], cwd=project, capture_output=True, text=True).stdout for n in meta}
    return {n: (M.diff_key(texts[n]), code) for n, code in meta.items()}


def _run(project, tmp_path, claims, lose=""):
    runner, out = tmp_path / "run.py", tmp_path / "verdict.json"
    runner.write_text(RUNNER, encoding="utf-8")
    argv = [sys.executable, str(runner), str(TOOL), str(project), json.dumps(claims), lose, str(out)]
    proc = subprocess.run(argv, env=_env(), capture_output=True, text=True, timeout=100)
    assert "Traceback" not in proc.stderr, proc.stderr
    printed = re.search(r"^VERDICT \(tepna\.verdict/1\): (.*)$", proc.stdout, re.M)
    assert printed, proc.stdout
    return proc, json.loads(printed[1]) | {"survivors": json.loads(out.read_text(encoding="utf-8"))["survivors"]}


def _claim(key):
    return {"key": key, "class": "no-distinguishing-input", "function": "grade", "why": "w", "probe": "p"}


def _names(mutants, code):
    return [n for n, (_key, exit_code) in mutants.items() if exit_code == code]


def _again(proc) -> list[str]:
    """The mutants that the gate ran a second time, because their kill refutes a claim."""
    return re.findall(r"re-running (\S+) alone to corroborate", proc.stdout)


def test_the_made_up_module_has_the_mutants_that_the_other_tests_need(mutants):
    keys = [key for key, _code in mutants.values()]
    assert all(keys) and len(set(keys)) == len(keys)
    assert len(_names(mutants, 1)) >= 3 and len(_names(mutants, 0)) == 2


def test_a_kill_refutes_the_claim_with_its_own_key_and_no_other(project, mutants, tmp_path):
    """The two claims differ in their key only. One mutant died and one lives."""
    dead, live = _names(mutants, 1)[-1], _names(mutants, 0)[-1]
    proc, verdict = _run(project, tmp_path, [_claim(mutants[dead][0]), _claim(mutants[live][0])])
    assert _again(proc) == [dead]
    assert f"  ── mod.py  {mutants[dead][0]}\n" in proc.stdout
    assert verdict["result"]["refuted"] == 1
    assert proc.returncode == 1


def test_each_kill_reaches_the_claim_of_its_own_mutant(project, mutants, tmp_path):
    dead = _names(mutants, 1)
    proc, verdict = _run(project, tmp_path, [_claim(mutants[n][0]) for n in dead])
    assert sorted(_again(proc)) == sorted(dead)
    assert verdict["result"]["refuted"] == len(dead)


def test_each_survivor_carries_the_key_and_the_text_of_its_own_mutant(project, mutants, tmp_path):
    proc, verdict = _run(project, tmp_path, [])
    live = _names(mutants, 0)
    assert [(s["mutant"], s["key"]) for s in verdict["survivors"]] == [(n, mutants[n][0]) for n in live]
    assert [s["diff"].splitlines()[0] for s in verdict["survivors"]] == [f"# {n}: survived" for n in live]
    assert (verdict["status"], verdict["result"]["survived"], proc.returncode) == ("FAIL", 2, 1)


def test_a_claim_on_each_survivor_excuses_them_all(project, mutants, tmp_path):
    proc, verdict = _run(project, tmp_path, [_claim(mutants[n][0]) for n in _names(mutants, 0)])
    assert (verdict["status"], verdict["result"]["excused"], proc.returncode) == ("PASS", 2, 0)
    assert _again(proc) == []


def test_a_survivor_whose_text_is_lost_stays_required(project, mutants, tmp_path):
    """The claims cover both survivors. The one with no text has no key, so its claim excuses nothing."""
    live = _names(mutants, 0)
    proc, verdict = _run(project, tmp_path, [_claim(mutants[n][0]) for n in live], lose=live[-1])
    assert [(s["mutant"], s["key"]) for s in verdict["survivors"]] == [(live[0], mutants[live[0]][0]), (live[-1], "")]
    assert (verdict["status"], verdict["result"]["excused"], proc.returncode) == ("FAIL", 1, 1)


def test_a_kill_whose_text_is_lost_refutes_nothing(project, mutants, tmp_path):
    dead = _names(mutants, 1)
    proc, verdict = _run(project, tmp_path, [_claim(mutants[n][0]) for n in dead], lose=dead[0])
    assert sorted(_again(proc)) == sorted(dead[1:])
    assert verdict["result"]["refuted"] == len(dead) - 1
