# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One child process reads the diffs of all mutants, and each text is the one that `mutmut show` prints.

The gate started one `mutmut show` for each mutant, at about 0.5 s each. The comparison here is against
the real command over a folder that mutmut really made, so a change of its text in a new release reds.

Found by Heron, board #29725, 2026-12-27.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))

import mutate_diff as gate  # noqa: E402
import mutation_diff as M  # noqa: E402

MODULE = """\
def grade(n):
    if n > 3:
        return "high"
    return "low"


class Box:
    # a comment that belongs to the method
    def size(self, n):
        return n + 1
"""
TESTS = """\
import mod


def test_grade():
    assert mod.grade(9) == "high"
"""
CONFIG = """\
[tool.pytest.ini_options]
testpaths = ["tests"]
[tool.mutmut]
source_paths = ["mod.py"]
also_copy = ["tests"]
pytest_add_cli_args_test_selection = ["tests/test_mod.py"]
"""


@pytest.fixture(scope="module")
def work(tmp_path_factory):
    pytest.importorskip("mutmut")
    root = tmp_path_factory.mktemp("shows")
    (root / "tests").mkdir()
    (root / "mod.py").write_text(MODULE, encoding="utf-8")
    (root / "tests" / "test_mod.py").write_text(TESTS, encoding="utf-8")
    (root / "pyproject.toml").write_text(CONFIG, encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("MUTANT", "PYTEST", "COV"))}
    subprocess.run([sys.executable, "-m", "mutmut", "run"], cwd=root, env=env, capture_output=True, timeout=100)
    return root


@pytest.fixture
def here(monkeypatch):
    """The interpreter of this test, because the gate picks one of a checkout that can be absent here."""
    monkeypatch.setattr(gate, "VENV_PY", sys.executable)


def _names(work: Path) -> list[str]:
    return list(json.loads((work / "mutants" / "mod.py.meta").read_text(encoding="utf-8"))["exit_code_by_key"])


def test_each_text_is_the_text_of_mutmut_show_for_killed_and_live_mutants_and_for_a_method(work, here):
    names = _names(work)
    shows = gate.mutant_shows(work, names)
    assert list(shows) == names and len(names) >= 6
    for name in names:
        real = subprocess.run(
            [sys.executable, "-m", "mutmut", "show", name], cwd=work, capture_output=True, text=True, check=True
        ).stdout
        assert shows[name] == real
    heads = {text.splitlines()[0].rpartition(": ")[2] for text in shows.values()}
    assert "killed" in heads and len(heads) >= 2
    assert any("Box" in name for name in names)
    assert all(M.diff_key(text) for text in shows.values())


def test_an_unknown_mutant_has_no_entry_and_the_run_says_so(work, here, capsys):
    names = _names(work)
    ask = [names[0], "mod.x_gone__mutmut_1", names[1]]
    assert list(gate.mutant_shows(work, ask)) == [names[0], names[1]]
    out = capsys.readouterr().out
    assert "1 of 3 mutant diff(s) could not be read, first mod.x_gone__mutmut_1: " in out
    assert "KeyError" in out


@pytest.mark.parametrize("cut", ['["b", "+', '["b", "+y[0]', "[1, 2, 3]", "[[], 2]", "7", '["other", "+z"]'])
def test_a_line_that_is_no_text_is_passed_over_and_its_mutant_is_lost(monkeypatch, capsys, tmp_path, cut):
    done = types.SimpleNamespace(stdout='["a", "+x"]\n' + cut, stderr="", returncode=-9)
    monkeypatch.setattr(gate.subprocess, "run", lambda *a, **k: done)
    assert gate.mutant_shows(tmp_path, ["a", "b", "c"]) == {"a": "+x"}
    assert "2 of 3 mutant diff(s) could not be read, first b: exit -9" in capsys.readouterr().out


def test_no_name_starts_no_process_and_many_names_start_one(monkeypatch, capsys, tmp_path):
    runs = []

    def run(argv, **k):
        runs.append((argv[0], k["cwd"], json.loads(k["input"])))
        return types.SimpleNamespace(
            stdout="".join(json.dumps([n, "+x"]) + "\n" for n in runs[-1][2]), stderr="", returncode=0
        )

    monkeypatch.setattr(gate.subprocess, "run", run)
    assert gate.mutant_shows(tmp_path, []) == {} and runs == []
    names = [f"m.x_f__mutmut_{i}" for i in range(500)]
    assert list(gate.mutant_shows(tmp_path, names)) == names
    assert runs == [(str(gate.VENV_PY), tmp_path, names)]
    assert capsys.readouterr().out == ""


def test_a_survivor_with_no_text_stays_required():
    """What the caller reads for a lost show: no key, and no reason to put the mutant aside."""
    assert M.diff_key("") == ""
    assert M.string_only_verdict("")[0] == M.REQUIRED
