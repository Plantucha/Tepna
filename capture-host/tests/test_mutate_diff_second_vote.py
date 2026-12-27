# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The second vote of the mutation gate, over a folder that mutmut really made.

The second run used to start one level too high, in the plain tree. The module there has no
trampoline, so `MUTANT_UNDER_TEST` did nothing and each real kill came back as exit 0. The gate then
printed "NOT refuted" over a dead claim. The older tests replaced the subprocess and asserted the
wrong folder, so they passed. Nothing is replaced here: mutmut makes the folder and pytest runs in it.

Found by Heron, board #28592, 2026-12-26.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import mutation_diff as M  # noqa: E402
from tests._srcscan import split_segment  # noqa: E402

TOOL = Path(__file__).resolve().parents[1] / "tools" / "mutate_diff.py"

MODULE = """\
def grade(n):
    if n > 3:
        return "high"
    return "low"


class Box:
    def size(self, n):
        return n + 1
"""
TESTS = """\
import mod


def test_grade():
    assert mod.grade(9) == "high"
    assert mod.grade(1) == "low"


def test_box():
    assert mod.Box().size(2) == 3
"""
CONFIG = """\
[tool.pytest.ini_options]
testpaths = ["tests"]
[tool.mutmut]
source_paths = ["mod.py"]
also_copy = ["tests"]
pytest_add_cli_args_test_selection = ["tests/test_mod.py"]
"""
SELECTION = ["tests/test_mod.py"]


@pytest.fixture(scope="module")
def work(tmp_path_factory):
    # The `test` legs of CI install no mutmut; the mutation lane installs the pinned one and runs these.
    pytest.importorskip("mutmut")
    root = tmp_path_factory.mktemp("second-vote")
    (root / "tests").mkdir()
    (root / "mod.py").write_text(MODULE, encoding="utf-8")
    (root / "tests" / "test_mod.py").write_text(TESTS, encoding="utf-8")
    (root / "pyproject.toml").write_text(CONFIG, encoding="utf-8")
    # The gate can run this file with a mutant of its own active; the small tree must not see it.
    env = {k: v for k, v in os.environ.items() if k != "MUTANT_UNDER_TEST"}
    subprocess.run([sys.executable, "-m", "mutmut", "run"], cwd=root, env=env, capture_output=True, timeout=100)
    assert (root / "mutants" / "mod.py").is_file(), "mutmut made no mutated copy, so nothing here was examined"
    return root


def _mutant(work, function: str, body: str) -> str:
    """The full name of the mutant of `function` whose text holds `body`."""
    text = (work / "mutants" / "mod.py").read_text(encoding="utf-8")
    for m in re.finditer(rf"def ({re.escape(function)}__mutmut_\d+)\(.*\n((?:[ ]+.*\n)+)", text):
        if body in split_segment(m[2] + "def ", "def ", 0, where="one mutant"):
            return f"mod.{m[1]}"
    raise AssertionError(f"no mutant of {function} holds {body!r}")


@pytest.mark.parametrize(
    ("function", "body", "witness"),
    [("x_grade", 'return "XXhighXX"', "test_grade"), ("xǁBoxǁsize", "n - 1", "test_box")],
)
def test_a_real_kill_is_killed_again_and_names_its_test(work, function, body, witness):
    name = _mutant(work, function, body)
    assert M.witness_has_no_mutant(work, "mod.py", name) == ""
    assert M.witness_run(work, SELECTION, name) == (1, [f"tests/test_mod.py::{witness}"])


def test_an_inert_mutant_passes_and_the_vote_disagrees(work):
    """`n >= 3` differs from `n > 3` at 3 only, and no test asks about 3."""
    name = _mutant(work, "x_grade", "n >= 3")
    code, witnesses = M.witness_run(work, SELECTION, name)
    assert (code, witnesses) == (0, [])
    assert M.witness_could_not_look(code) == ""
    assert M.refutation_witnessed(1, code, witnesses)[0] is False


def test_a_folder_with_no_mutant_in_it_is_refused_before_the_run(tmp_path):
    """It takes no `work`, so it also runs where mutmut is absent."""
    name = "mod.x_grade__mutmut_1"
    absent = M.witness_has_no_mutant(tmp_path, "mod.py", name)
    assert absent == "the mutated copy of mod.py could not be read, so the second run had no mutant to run"
    (tmp_path / "mutants").mkdir()
    (tmp_path / "mutants" / "mod.py").write_text(MODULE, encoding="utf-8")
    plain = M.witness_has_no_mutant(tmp_path, "mod.py", name)
    assert plain == (
        f"the copy of mod.py in the folder of the second run does not define {name[4:]}, so it had no mutant to run"
    )
    # Mutant 12 is not mutant 1.
    (tmp_path / "mutants" / "mod.py").write_text("def x_grade__mutmut_12(n):\n    return n\n", encoding="utf-8")
    assert M.witness_has_no_mutant(tmp_path, "mod.py", "mod.x_grade__mutmut_12") == ""
    assert M.witness_has_no_mutant(tmp_path, "mod.py", "mod.x_grade__mutmut_1") != ""


def test_a_copy_that_does_not_decode_is_an_absence_and_not_a_crash(tmp_path):
    (tmp_path / "mutants").mkdir()
    (tmp_path / "mutants" / "mod.py").write_bytes(b"\xff\xfe\xff")
    assert "could not be read" in M.witness_has_no_mutant(tmp_path, "mod.py", "mod.x_grade__mutmut_1")


@pytest.mark.parametrize("name", ["x_grade__mutmut_1", "mod.x_grade__mutmut_1", "pkg.mod.x_grade__mutmut_1"])
def test_the_function_is_the_part_after_the_last_dot_of_the_mutant_name(tmp_path, name):
    (tmp_path / "mutants").mkdir()
    (tmp_path / "mutants" / "mod.py").write_text("def x_grade__mutmut_1(n):\n    return n\n", encoding="utf-8")
    assert M.witness_has_no_mutant(tmp_path, "mod.py", name) == ""


def test_the_copy_is_read_as_utf_8_and_not_in_the_locale_of_the_host(tmp_path, monkeypatch):
    """A UTF-8 host gives the same text without the keyword, so the test reads the call."""
    asked = []

    def read_text(path, *args, **kwargs):
        asked.append((path, args, kwargs))
        return "def x_grade__mutmut_1(n):\n    return n\n"

    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", read_text)
        answer = M.witness_has_no_mutant(tmp_path, "mod.py", "mod.x_grade__mutmut_1")
    assert answer == ""
    assert asked == [(tmp_path / "mutants" / "mod.py", (), {"encoding": "utf-8"})]


KEY = "- continue | + break"
IN_BUILD = "timeline.x_build__mutmut_4"
IN_LINKS = "timeline.x_apply_link_states__mutmut_9"


def _split(entries, *mutants, module="timeline.py"):
    return M.claims_to_corroborate({(KEY, m) for m in mutants}, lambda n: module, entries)


def test_a_claim_on_one_function_asks_for_no_second_run_of_a_mutant_in_another():
    claim = {"module": "timeline.py", "key": KEY, "function": "build"}
    assert _split([claim], IN_LINKS, IN_BUILD) == ([(KEY, IN_BUILD)], {(KEY, "apply_link_states")})


def test_a_claim_with_no_function_speaks_for_its_whole_module_and_for_no_other():
    claim = {"module": "timeline.py", "key": KEY}
    assert _split([claim], IN_LINKS, IN_BUILD) == ([(KEY, IN_LINKS), (KEY, IN_BUILD)], set())
    assert _split([claim], IN_BUILD, module="nightqc.py") == ([], {(KEY, "build")})


def test_each_kill_is_placed_in_the_module_of_its_own_mutant():
    claim = {"module": "timeline.py", "key": KEY, "function": "build"}
    twin = "nightqc.x_build__mutmut_4"
    placed = {IN_BUILD: "timeline.py", twin: "nightqc.py"}
    answer = M.claims_to_corroborate({(KEY, IN_BUILD), (KEY, twin)}, placed.get, [claim])
    assert answer == ([(KEY, IN_BUILD)], {(KEY, "build")})


def test_a_mutant_that_cannot_be_placed_keeps_the_claim_in_scope():
    """Neither an unread function nor an unread module may drop a claim unexamined."""
    claim = {"module": "timeline.py", "key": KEY, "function": "build"}
    assert _split([claim], "unreadable") == ([(KEY, "unreadable")], set())
    assert _split([claim], IN_BUILD, module=None) == ([(KEY, IN_BUILD)], set())


def test_a_kill_that_nobody_claims_is_in_neither_answer():
    assert _split([{"module": "timeline.py", "key": "- a | + b"}, {"module": "timeline.py"}], IN_BUILD) == ([], set())
    assert _split(None, IN_BUILD) == ([], set())


def test_a_claim_whose_key_died_in_another_function_does_not_refuse_the_run():
    claim = {"module": "timeline.py", "key": KEY, "function": "build", "class": "equivalent", "why": "w"}
    generated = {("timeline.py", KEY)}
    without = M.classify([claim], [], set(), generated=generated)
    assert len(without["not_decided"]) == 1
    told = M.classify([claim], [], set(), generated=generated, detected_elsewhere={(KEY, "apply_link_states")})
    assert told["not_decided"] == []
    assert len(told["orphaned"]) == 1
    # A kill in the claimed function itself is no answer from elsewhere.
    own = M.classify([claim], [], set(), generated=generated, detected_elsewhere={(KEY, "build")})
    assert len(own["not_decided"]) == 1


def test_the_survivor_report_prints_the_mutant_its_change_and_the_recorded_debt():
    sv = {"mutant": "mod.x_grade__mutmut_1", "diff": "--- a\n+++ b\n-    if n > 3:\n+    if n >= 3:\n"}
    debt = {"module": "mod.py", "key": "- a | + b" + "k" * 200, "why": "w" * 200}
    lines = M.survivor_report([sv], [debt])
    assert lines[0] == f"  ── {sv['mutant']}{M.survivor_location(sv)}"
    changed = [f"     {ln}" for ln in M.mutant_changed_lines(sv)]
    assert changed
    assert lines[1:-2] == changed
    assert lines[-2:] == [
        f"  ── mod.py  {debt['key'][:110]}",
        f"     recorded as real-gap — debt, not equivalence: {'w' * 140}",
    ]
    assert M.survivor_report([], []) == []
    assert M.survivor_report([], [{"module": "m.py", "key": "k"}])[-1].endswith("not equivalence: ")


def test_the_tool_checks_the_folder_first_and_prints_the_survivors_on_both_exits():
    """Reads the source, because both sites live inside `main`."""
    src = TOOL.read_text(encoding="utf-8")
    assert src.index("witness_has_no_mutant(_wk") < src.index("witness_run(_wk")
    blind = split_segment(src, "witness_has_no_mutant(_wk", 1, where="tools/mutate_diff.py")
    assert blind.index("_unchecked_after_isolation.append") < blind.index("continue") < blind.index("witness_run(")
    assert "witness_run(_wk, [*_tst, *deselect_args()], _name)" in src
    assert "detected_elsewhere=_detected_elsewhere," in src
    assert src.count('survivor_report(cls["unclassified"], cls["real_gap"])') == 2
