# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`tools/mutate_lines.py`: what it counts, and what it refuses to count.

The tool reads the changed lines of a module that the diff gate declares. Its two heavy parts, the mutmut
run and the gate's own helpers, stand in here as small modules, so each branch runs on every push in the
jobs that install no mutmut. `test_mutation_scope.py` holds the line filter against the real mutmut."""

import json
import sys
import types
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent.parent

MODULE = "def f(a):\n    if a > 2:\n        return a\n    return 0\n\n\ndef g(a):\n    return a < 5\n"
WORDS = '--- m.py\n+++ m.py\n@@ -1,3 +1,3 @@\n def f(a):\n-    log("a")\n+    log("XXaXX")\n'
LOGIC = "--- m.py\n+++ m.py\n@@ -1,4 +1,4 @@\n def f(a):\n-    if a > 2:\n+    if a >= 2:\n         return a\n"


class Rig:
    """The stand-ins, with the calls they saw."""

    def __init__(self, monkeypatch, tmp_path):
        self.runs, self.counts, self.run = [], {}, {"work": str(tmp_path), "results": ""}
        self.clean, self.tests, self.source, self.shows = (2.0, True), ["tests/test_m.py"], MODULE, {}
        self.changed = {}
        mut, gate = types.ModuleType("mutate"), types.ModuleType("mutate_diff")
        mut.tests_for = lambda module: self.tests
        mut.clean_run_seconds = lambda tests: self.clean
        mut.run_one = self._run_one
        gate.VENV_PY = "py"
        gate._read_source = lambda path: self.source
        gate.load_exclusions = lambda: {"m.py": {}}
        gate.changed_lines = lambda base: self.changed[base]
        gate._head_sha = lambda: "a" * 40
        gate._now_utc = lambda: "2026-12-20T00:00:00Z"
        monkeypatch.setitem(sys.modules, "mutate", mut)
        monkeypatch.setitem(sys.modules, "mutate_diff", gate)
        monkeypatch.setattr(sys, "path", [str(HERE / "tools"), *sys.path])
        monkeypatch.setitem(
            sys.modules, "mutate_lines", None
        )  # so the undo takes out the copy that holds the stand-ins
        del sys.modules["mutate_lines"]
        import mutate_lines

        self.tool = mutate_lines
        monkeypatch.setattr(self.tool, "declared_module", lambda declared, m: m in declared)
        monkeypatch.setattr(self.tool.mmeta, "generated_count", lambda w, m, g: self.counts[g][0])
        monkeypatch.setattr(self.tool.mmeta, "decision_count", lambda w, m, g: self.counts[g][1])
        monkeypatch.setattr(
            self.tool.subprocess, "run", lambda argv, **k: types.SimpleNamespace(stdout=self.shows[argv[-1]])
        )

    def _run_one(self, module, **kw):
        self.runs.append((module, kw))
        return self.run


@pytest.fixture
def rig(monkeypatch, tmp_path):
    return Rig(monkeypatch, tmp_path)


F, G = "m.x_f__mutmut_*", "m.x_g__mutmut_*"


def test_a_run_names_the_survivor_on_the_changed_line_and_puts_message_text_aside(rig):
    rig.counts = {F: (3, 2)}
    rig.run["results"] = "    m.x_f__mutmut_1: survived\n    m.x_f__mutmut_2: survived\n    m.x_f__mutmut_3: timeout\n"
    rig.shows = {"m.x_f__mutmut_1": LOGIC, "m.x_f__mutmut_2": WORDS}
    row = rig.tool.measure("m.py", {2}, 900)
    assert (row["unread"], row["generated"], row["decided"], row["notRequired"]) == (None, 3, 2, 1)
    assert [(s["mutant"], s["file_line"]) for s in row["survivors"]] == [("m.x_f__mutmut_1", 2)]
    assert "a >= 2" in row["survivors"][0]["key"]
    assert row["undecided"] == ["m.x_f__mutmut_3"] and row["functions"] == ["x_f"]
    ((module, kw),) = rig.runs
    assert module == "m.py" and kw["only"] == (F,) and kw["clean"] == (2.0, True)
    assert kw["scope"] == {"x_f"} and kw["lines"] == {2} and 0 < kw["timeout"] <= 900


def test_lines_of_two_functions_go_into_one_run(rig):
    rig.counts = {F: (2, 2), G: (1, 1)}
    row = rig.tool.measure("m.py", {2, 8}, 900)
    assert [kw["only"] for _, kw in rig.runs] == [(F, G)]
    assert (row["generated"], row["decided"], row["survivors"]) == (3, 3, [])


def test_a_changed_line_outside_each_function_needs_no_run(rig):
    row = rig.tool.measure("m.py", {5}, 900)
    assert row["unread"] is None and row["generated"] == 0 and rig.runs == []


def test_each_way_to_see_nothing_is_a_reason_and_not_a_zero(rig):
    measure = rig.tool.measure
    rig.source = "def f(:\n"
    assert "does not parse" in measure("m.py", {1}, 900)["unread"]
    rig.source = MODULE
    rig.clean = (4.0, False)
    assert measure("m.py", {2}, 900)["unread"]
    rig.tests, rig.clean = [], (2.0, True)
    assert measure("m.py", {2}, 900)["unread"]
    rig.tests = ["tests/test_m.py"]
    assert measure("m.py", {2}, 0)["unread"] == "the clean run took 2s, and the budget is 0s"
    assert rig.runs == []
    rig.run = {"timed_out": 12}
    assert measure("m.py", {2}, 900)["unread"] == "timed_out: 12"
    rig.run = {"work": "w", "results": ""}
    rig.counts = {F: (None, 0)}
    assert "could not be read back" in measure("m.py", {2}, 900)["unread"]


def _row(**kw):
    base = {"module": "m.py", "unread": None, "generated": 4, "decided": 4, "survivors": [], "notRequired": 0}
    return {**base, **kw}


@pytest.mark.parametrize(
    ("rows", "status", "population", "result"),
    [
        ([], "NOT_APPLICABLE", (0, 0, 0), None),
        ([_row(generated=0, decided=0)], "NOT_APPLICABLE", (0, 0, 0), None),
        ([_row(notRequired=2)], "PASS", (4, 4, 0), {"survivors": 0, "notRequired": 2}),
        ([_row(survivors=[{}])], "SHORTFALL", (4, 4, 0), {"survivors": 1, "notRequired": 0}),
        ([_row(decided=3)], "UNKNOWN", (3, 4, 1), {"survivors": 0, "notRequired": 0}),
        ([_row(generated=0, decided=0, unread="x")], "UNKNOWN", (0, 0, 0), None),
        (
            [_row(survivors=[{}]), _row(generated=0, decided=0, unread="x")],
            "UNKNOWN",
            (4, 4, 0),
            {"survivors": 1, "notRequired": 0},
        ),
    ],
)
def test_the_verdict_over_the_rows(rig, rows, status, population, result):
    got = rig.tool.judge(rows)
    p = got["population"]
    assert got["status"] == status and (p["checked"], p["eligible"], p["excluded"]) == population
    assert got["result"] == result
    assert (got["reason"] is None) == (status == "PASS")


def _verdict(out):
    (line,) = [x for x in out.splitlines() if x.startswith("VERDICT (tepna.verdict/1): ")]
    return json.loads(line.split(": ", 1)[1])


def test_the_tool_reads_only_the_declared_modules_and_a_survivor_blocks_nothing(rig, tmp_path, capsys):
    rig.changed = {"b": {"m.py": {2}, "other.py": {1}}}
    rig.counts = {F: (1, 1)}
    rig.run["results"], rig.shows = "    m.x_f__mutmut_1: survived\n", {"m.x_f__mutmut_1": LOGIC}
    assert rig.tool.main(["--base", "b", "--json", str(tmp_path / "o.json")]) == 0
    out = capsys.readouterr().out
    assert "  m.py: 1 changed line(s)\n" in out and "other.py" not in out
    assert "    1 mutant(s), 1 decided, 0 in message text\n" in out and "    ✗ m.py:2  " in out
    saved = json.loads((tmp_path / "o.json").read_text())
    assert saved["verdict"] == _verdict(out) and saved["verdict"]["status"] == "SHORTFALL"
    assert [r["module"] for r in saved["modules"]] == ["m.py"]


def test_a_survivor_with_no_line_still_has_its_module(rig, capsys):
    rig.changed = {"b": {"m.py": {2}}}
    rig.counts = {F: (1, 1)}
    rig.run["results"], rig.shows = "    m.x_f__mutmut_1: survived\n", {"m.x_f__mutmut_1": LOGIC}
    rig.tool.mutant_file_line = lambda *a: None
    assert rig.tool.main(["--base", "b"]) == 0
    assert "    ✗ m.py  " in capsys.readouterr().out


def test_a_run_that_could_not_look_exits_two(rig, capsys):
    rig.changed, rig.clean = {"b": {"m.py": {2}}}, (3.0, False)
    assert rig.tool.main(["--base", "b"]) == 2
    out = capsys.readouterr().out
    assert "    ⊘ " in out and _verdict(out)["status"] == "UNKNOWN"


def test_a_diff_with_no_declared_module_is_not_applicable(rig, capsys):
    rig.changed = {"origin/main": {"other.py": {1}}}
    assert rig.tool.main([]) == 0
    assert _verdict(capsys.readouterr().out)["status"] == "NOT_APPLICABLE"


def test_the_sample_is_the_object_alone(rig, capsys):
    assert rig.tool.main(["--verdict-sample"]) == 0
    assert json.loads(capsys.readouterr().out)["gate"] == "mutate-lines"
