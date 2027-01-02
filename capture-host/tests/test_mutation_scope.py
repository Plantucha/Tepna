# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""Scoped mutant GENERATION: `tools/mutmut_scoped.py` and the helpers in `mutation_diff` that drive it.

`mutmut run <glob>` applies the glob when it runs mutants and never when it generates them. These tests
hold the three claims that a scoped run rests on: the filter writes the same mutants that a whole
generation writes for that function, it writes no mutant of any other function, and a run that did not
scope says so and does not pass for a fast one."""

import ast
import importlib.util
import json
import os
import subprocess
import sys
import types
from pathlib import Path

import mutation_diff as M
import pytest
import re

HERE = Path(__file__).resolve().parent.parent
DRIVER = HERE / "tools" / "mutmut_scoped.py"


def _driver():
    spec = importlib.util.spec_from_file_location("mutmut_scoped_under_test", DRIVER)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ---- the helpers -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("glob", "fn"),
    [
        ("capture.x_alert_poller__mutmut_*", "x_alert_poller"),
        ("capture.xǁRingǁpoll__mutmut_*", "xǁRingǁpoll"),
        ("capture.x_*", None),
        ("capture.x_a*__mutmut_*", None),
        ("capture.x_a__mutmut_3", None),
        ("capture.y_a__mutmut_*", None),
        ("", None),
        (None, None),
    ],
)
def test_a_glob_names_one_function_or_it_names_none(glob, fn):
    assert M.scoped_function_of_glob(glob) == fn


def test_the_scratch_name_carries_the_scope():
    """A scratch of one scope holds no mutant of another function, so two scopes never share one."""
    whole = M.scratch_name("capture.py", "abc123")
    one = M.scratch_name("capture.py", "abc123", frozenset({"x_a"}))
    two = M.scratch_name("capture.py", "abc123", frozenset({"x_b", "x_a"}))
    assert whole == "mut-capture-abc123"
    assert M.scratch_name("capture.py", "abc123", frozenset()) == whole
    assert one == "mut-capture-abc123.s9067dcf2"
    assert two == "mut-capture-abc123.s533c1b38"
    # `prune_scratches` finds both by the stem, and `mutate_triage` takes the module off the same way.
    assert {n[4:].rsplit("-", 1)[0] for n in (whole, one, two)} == {"capture"}


def test_the_scratch_name_carries_the_lines():
    """The same scope over other lines holds other mutants, so their scratches are two."""
    scope = frozenset({"x_a"})
    names = {M.scratch_name("capture.py", "abc123", scope, at) for at in (None, {3}, {4}, {3, 4})}
    assert len(names) == 4
    assert M.scratch_name("capture.py", "abc123", scope, {4, 3}) in names  # the order of a set is no key
    assert {n[4:].rsplit("-", 1)[0] for n in names} == {"capture"}


def test_line_ranges_go_to_the_driver_and_come_back():
    for lines, text in (({9, 3, 4, 5}, "3-5,9"), ({7}, "7"), ({1, 3}, "1,3"), (set(), "")):
        assert M.line_ranges(lines) == text
        if lines:
            assert _driver().lines_of_ranges(text) == lines


def test_a_scratch_of_another_mutmut_version_is_another_scratch():
    """A pin move must not reuse the mutants of the old generator (3.10.0 over 3.9.0, 2027-01-02)."""
    old = M.scratch_name("capture.py", "abc123", generator="3.9.0")
    new = M.scratch_name("capture.py", "abc123", generator="3.10.0")
    assert (old, new) == ("mut-capture-abc123.g3.9.0", "mut-capture-abc123.g3.10.0")
    assert M.scratch_name("capture.py", "abc123") not in (old, new)
    assert new.rsplit("-", 1)[0] == "mut-capture"  # `rank_all` takes the module off before the last hyphen
    # The version stands AFTER the scope and the lines. In their place, two functions would share a scratch.
    narrow = M.scratch_name("capture.py", "abc123", frozenset({"x_a"}), {3, 4})
    assert M.scratch_name("capture.py", "abc123", frozenset({"x_a"}), {3, 4}, "3.10.0") == f"{narrow}.g3.10.0"


# It runs in a child: `tools/mutate.py` is in no coverage scope, and an import here would put it in one.
_UP_TO_THE_SCRATCH = """
import importlib.util, json, sys, tempfile
from pathlib import Path
path, folder, version = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
sys.path.insert(0, str(Path(path).parent))
spec = importlib.util.spec_from_file_location("mutate_under_test", path)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
tempfile.tempdir = folder
def stop(word, name):
    print(word, Path(name).name)
    sys.exit(0)
tool._generator_of = lambda python: version if python == tool.VENV_PY else "another"
tool.scratch_generation_reusable = lambda scratch, module: stop("reuse", scratch)
tool.tempfile.mkdtemp = lambda prefix: stop("new", prefix)
tool.run_one("allan.py", tests_override=["tests/test_allan.py"], timeout=60, clean=(1.0, True))
"""


def _scratch_the_tool_takes(tmp_path, version):
    """Run the real `tools/mutate.py` up to its scratch, and answer the folder that it takes."""
    tool = str(Path(DRIVER).parent / "mutate.py")
    argv = [sys.executable, "-c", _UP_TO_THE_SCRATCH, tool, str(tmp_path), json.dumps(version)]
    r = subprocess.run(argv, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip().splitlines()[-1]


def test_the_tool_names_its_scratch_after_the_mutmut_version_it_runs(tmp_path):
    """The name function is not enough: the tool must GIVE it the version (Tern, board #34171)."""
    taken = {v: _scratch_the_tool_takes(tmp_path, v) for v in ("3.9.0", "3.10.0")}
    assert all(re.fullmatch(rf"reuse mut-allan-[0-9a-f]{{12}}\.g{re.escape(v)}", s) for v, s in taken.items()), taken


def test_an_unreadable_mutmut_version_gets_a_new_scratch(tmp_path):
    """Two unknown versions are not the same version, so neither may take the mutants of the other."""
    assert _scratch_the_tool_takes(tmp_path, None) == "new mut-allan-"


def test_the_line_tag_stands_beside_the_scope_tag_and_has_its_length():
    """A line tag that REPLACED the scope tag would let two functions with the same line numbers share."""
    name = M.scratch_name("capture.py", "abc123", frozenset({"x_a"}), {3, 4})
    assert re.fullmatch(r"mut-capture-abc123\.s9067dcf2\.l[0-9a-f]{8}", name), name


def test_the_command_line_carries_the_lines_beside_the_scope():
    assert M.mutmut_run_argv("py", "d", {"x_a"}, 1, "g", {4, 3})[:6] == ["py", "d", "--scope", "x_a", "--lines", "3-4"]


def test_the_command_line_goes_through_the_driver_only_under_a_scope():
    assert M.mutmut_run_argv("py", "/t/mutmut_scoped.py", None, 3, "m.x_a__mutmut_*") == [
        "py",
        "-m",
        "mutmut",
        "run",
        "--max-children",
        "3",
        "m.x_a__mutmut_*",
    ]
    assert M.mutmut_run_argv("py", Path("/t/mutmut_scoped.py"), {"x_b", "x_a"}, 4, "g") == [
        "py",
        "/t/mutmut_scoped.py",
        "--scope",
        "x_a,x_b",
        "--",
        "run",
        "--max-children",
        "4",
        "g",
    ]


def test_a_generation_that_left_the_scope_is_named():
    text = (
        "def x_a__mutmut_orig():\n    pass\ndef x_a__mutmut_1():\n    pass\n"
        "    def xǁCǁm__mutmut_orig(self):\n        pass\n    async def xǁCǁm__mutmut_12(self):\n        pass\n"
    )
    assert M.scope_violation(text, {"x_a", "xǁCǁm"}) is None
    assert M.scope_violation(text, {"x_a"}) == "1 function(s) outside the scope carry mutants: xǁCǁm"
    # The original alone is no mutant, and a scoped function with no variant is judged by the caller.
    assert M.scope_violation("def x_b__mutmut_orig():\n    pass\n", {"x_a"}) is None
    five = "".join(f"def x_{c}__mutmut_1():\n    pass\n" for c in "edcba")
    assert M.scope_violation(five, {"x_z"}) == ("5 function(s) outside the scope carry mutants: x_a, x_b, x_c, x_d")


# ---- the driver --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "argv", [[], ["--scope", "x_a", "--"], ["run", "x_a", "--", "run"], ["--scope", "x_a", "run", "g"]]
)
def test_the_driver_refuses_a_malformed_command_line(argv, capsys):
    assert _driver().main(argv) == 2
    assert capsys.readouterr().err.startswith("usage: mutmut_scoped.py --scope ")


def test_the_driver_refuses_an_empty_scope(capsys):
    """An empty scope would otherwise generate nothing, and a run over nothing looks fast and clean."""
    assert _driver().main(["--scope", ",", "--", "run", "g"]) == 2
    assert capsys.readouterr().err == "mutmut-scoped: REFUSING — the scope is empty\n"


@pytest.mark.parametrize("text", ["", "x", "5-3", "1,5-3", "3,,4", "3-"])
def test_the_driver_refuses_a_line_scope_it_cannot_read(text, capsys):
    """An unread line scope must not fall back to the whole function, which is a wider run."""
    assert _driver().main(["--scope", "x_a", "--lines", text, "--", "run", "g"]) == 2
    assert capsys.readouterr().err == "mutmut-scoped: REFUSING — the line scope names no line\n"


def _fake_mutmut(monkeypatch, **generator):
    """The two libraries the filter reads, as small stand-ins.

    The `test` jobs of CI install no mutmut, so a test on the real one SKIPS there. These keep each branch
    of the filter examined on every push. The known-answer tests below hold it against the real one."""
    cst = types.ModuleType("libcst")
    for name in ("FunctionDef", "ClassDef", "IndentedBlock"):
        setattr(cst, name, type(name, (types.SimpleNamespace,), {}))
    fm = types.ModuleType("mutmut.mutation.file_mutation")
    for name, value in generator.items():
        setattr(fm, name, value)
    top, sub = types.ModuleType("mutmut"), types.ModuleType("mutmut.mutation")
    top.mutation, sub.file_mutation = sub, fm
    for mod in (cst, fm, top, sub):
        monkeypatch.setitem(sys.modules, mod.__name__, mod)
    return cst, fm


def _mangle(name, class_name):
    return f"xǁ{class_name}ǁ{name}" if class_name else f"x_{name}"


@pytest.mark.parametrize("absent", ["create_mutations", "mangle_function_name"])
def test_the_driver_refuses_a_generator_that_moved(monkeypatch, capsys, absent):
    parts = {"create_mutations": lambda: None, "mangle_function_name": _mangle}
    del parts[absent]
    _fake_mutmut(monkeypatch, **parts)
    assert _driver().main(["--scope", "x_a", "--", "run", "g"]) == 2
    assert capsys.readouterr().err == (
        "mutmut-scoped: REFUSING — this mutmut has no create_mutations/mangle_function_name — its generator moved\n"
    )


def test_the_driver_refuses_a_pool_that_would_drop_the_filter(monkeypatch):
    def create():
        raise AssertionError("not called")

    _, fm = _fake_mutmut(monkeypatch, create_mutations=create, mangle_function_name=_mangle)
    mod = _driver()
    monkeypatch.setattr(mod.multiprocessing, "get_start_method", lambda: "spawn")
    assert mod.install(frozenset({"x_a"})) == "the process pool starts by 'spawn', which drops the filter"
    assert fm.create_mutations is create


def test_the_filter_keeps_the_scoped_functions_and_passes_the_rest_of_the_answer_through(monkeypatch):
    held = {}

    def create(filename, code, covered_lines=None):
        held["args"] = (filename, code, covered_lines)
        return held["module"], held["mutations"], {"ignored class"}, {"ignored function"}

    cst, fm = _fake_mutmut(monkeypatch, create_mutations=create, mangle_function_name=_mangle)

    def named(kind, name, **more):
        return kind(name=types.SimpleNamespace(value=name), **more)

    f, g = named(cst.FunctionDef, "f"), named(cst.FunctionDef, "g")
    m, n = named(cst.FunctionDef, "m"), named(cst.FunctionDef, "n")
    one_line = named(cst.ClassDef, "D", body=object())  # `class D: pass` has no indented block
    cls = named(cst.ClassDef, "C", body=cst.IndentedBlock(body=[object(), m, n]))
    held["module"] = types.SimpleNamespace(body=[object(), f, one_line, cls, g])
    held["mutations"] = [
        types.SimpleNamespace(contained_by_top_level_function=at, n=i) for i, at in enumerate([f, None, m, g, f, n])
    ]
    mod = _driver()
    monkeypatch.setattr(mod.multiprocessing, "get_start_method", lambda: "fork")
    assert mod.install(frozenset({"x_f", "xǁCǁn"})) is None
    module, kept, *rest = fm.create_mutations("m.py", "src", covered_lines={1})
    assert module is held["module"] and held["args"] == ("m.py", "src", {1})
    assert [k.n for k in kept] == [0, 4, 5]
    assert rest == [{"ignored class"}, {"ignored function"}]
    # A line scope takes the place of the caller's own lines, wherever the caller wrote them.
    fm.create_mutations = create
    assert mod.install(frozenset({"x_f"}), frozenset({7, 8})) is None
    for call in (lambda: fm.create_mutations("m.py", "src", {1}), lambda: fm.create_mutations("m.py", code="src")):
        _, kept, *_ = call()
        assert held["args"] == ("m.py", "src", {7, 8}) and [k.n for k in kept] == [0, 4]


def test_the_driver_refuses_a_generator_with_no_line_filter(monkeypatch):
    def create(filename, code):
        raise AssertionError("never called")

    _, fm = _fake_mutmut(monkeypatch, create_mutations=create, mangle_function_name=_mangle)
    mod = _driver()
    monkeypatch.setattr(mod.multiprocessing, "get_start_method", lambda: "fork")
    assert "its line filter moved" in mod.install(frozenset({"x_a"}), frozenset({1}))
    assert fm.create_mutations is create


def test_the_driver_hands_mutmut_its_own_arguments_after_the_filter_is_in(monkeypatch):
    seen = []
    mod = _driver()
    monkeypatch.setattr(mod, "install", lambda *at: seen.append(at))
    fake = types.SimpleNamespace(cli=lambda args, prog_name: seen.append((args, prog_name)))
    monkeypatch.setitem(sys.modules, "mutmut.__main__", fake)
    assert mod.main(["--scope", "x_b,x_a", "--", "run", "--max-children", "2", "g"]) == 0
    assert mod.main(["--scope", "x_a", "--lines", "3-4,9", "--", "run"]) == 0
    assert seen == [
        (frozenset({"x_a", "x_b"}), None),
        (["run", "--max-children", "2", "g"], "mutmut"),
        (frozenset({"x_a"}), frozenset({3, 4, 9})),
        (["run"], "mutmut"),
    ]


MODULE = (
    "class C:\n    def m(self, a):\n        return a + 1\n\n    def n(self, a):\n        return a - 1\n\n\n"
    "def f(a):\n    if a > 2:\n        return a * 3\n    return 0\n\n\n"
    "def g(a):\n    return a < 5\n"
)
TESTS = (
    "import m\n\n\ndef test_f():\n    assert m.f(3) == 9\n    assert m.f(1) == 0\n\n\n"
    "def test_rest():\n    assert m.g(1)\n    assert m.C().m(1) == 2\n    assert m.C().n(1) == 0\n"
)


def _child_env():
    """The gate runs this file UNDER mutmut, and its marker must not reach the inner run."""
    return {k: v for k, v in os.environ.items() if not k.startswith(("MUTANT_", "COV_", "PYTEST_"))}


def _generate(tmp_path, scope):
    child = (
        "import sys, json, importlib.util\n"
        f"spec = importlib.util.spec_from_file_location('d', {str(DRIVER)!r})\n"
        "d = importlib.util.module_from_spec(spec); spec.loader.exec_module(d)\n"
        "scope = frozenset(json.loads(sys.argv[1]))\n"
        "assert not scope or d.install(scope) is None\n"
        "import mutmut.mutation.file_mutation as fm\n"
        "r = fm.mutate_file_contents('m.py', open('m.py').read())\n"
        "print(json.dumps([r.code, list(r.mutant_names)]))\n"
    )
    r = subprocess.run(
        [sys.executable, "-c", child, json.dumps(sorted(scope))],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=120,
        env=_child_env(),
    )
    assert r.returncode == 0, r.stderr[-600:]
    return json.loads(r.stdout.strip().splitlines()[-1])


def _defs(code):
    """Every function of a generated file, by name, as source text."""
    return {
        n.name: ast.get_source_segment(code, n)
        for n in ast.walk(ast.parse(code))
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
    }


@pytest.mark.parametrize("scope", [{"x_f"}, {"xǁCǁm"}, {"x_g", "xǁCǁn"}])
def test_a_scoped_generation_writes_the_same_mutants_for_its_functions_and_no_others(tmp_path, scope):
    """THE KNOWN ANSWER. Run it first after any mutmut upgrade: the filter stands on mutmut internals."""
    pytest.importorskip("mutmut")
    (tmp_path / "m.py").write_text(MODULE)
    (tmp_path / "setup.cfg").write_text("[mutmut]\nsource_paths=m.py\n")
    whole, whole_names = _generate(tmp_path, set())
    part, part_names = _generate(tmp_path, scope)

    def of(names):
        return {n for n in names if n.rsplit("__mutmut_", 1)[0] in scope}

    assert of(whole_names) and set(part_names) == of(whole_names) < set(whole_names)
    a, b = _defs(whole), _defs(part)
    variants = {n for n in a if n.rsplit("__mutmut_", 1)[0] in scope}
    assert len(variants) > len(scope)
    assert {n: a[n] for n in variants} == {n: b[n] for n in variants}
    assert M.scope_violation(part, scope) is None
    assert M.scope_violation(whole, scope) is not None


def _verdicts(root, argv):
    root.mkdir()
    (root / "m.py").write_text(MODULE)
    (root / "tests").mkdir()
    (root / "tests" / "test_m.py").write_text(TESTS)
    (root / "setup.cfg").write_text("[mutmut]\nsource_paths=m.py\npytest_add_cli_args_test_selection=tests/\n")
    r = subprocess.run(argv, cwd=root, capture_output=True, text=True, timeout=180, env=_child_env())
    meta = root / "mutants" / "m.py.meta"
    assert meta.exists(), (r.stdout + r.stderr)[-1200:]
    codes = json.loads(meta.read_text())["exit_code_by_key"]
    return {k: v for k, v in codes.items() if "x_f__mutmut_" in k}, codes


def test_a_line_run_holds_the_mutants_of_its_lines_with_the_same_verdicts(tmp_path):
    """The known answer for `--lines`. mutmut numbers the mutants again in a smaller set, so this compares
    what each mutant SAYS and how it ended, and not its name."""
    pytest.importorskip("mutmut")
    tail = ["--", "run", "--max-children", "1", "m.x_f__mutmut_*"]
    driver = [sys.executable, str(DRIVER), "--scope", "x_f"]
    whole, _ = _verdicts(tmp_path / "whole", [*driver, *tail])
    at = MODULE.splitlines().index("    if a > 2:") + 1
    part, _ = _verdicts(tmp_path / "part", [*driver, "--lines", str(at), *tail])

    def said(root, codes):
        d = _defs((root / "mutants" / "m.py").read_text())
        return sorted((d[n.split(".", 1)[1]].split("\n", 1)[1], code) for n, code in codes.items())

    a, b = said(tmp_path / "whole", whole), said(tmp_path / "part", part)
    assert 0 < len(b) < len(a)
    assert [x for x in b if x not in a] == []


def test_a_scoped_run_gives_each_mutant_the_verdict_of_a_whole_run(tmp_path):
    """THE CONTROL. A faster gate is worth nothing if it decides a mutant in another way."""
    pytest.importorskip("mutmut")
    glob = "m.x_f__mutmut_*"
    whole, whole_all = _verdicts(tmp_path / "whole", M.mutmut_run_argv(sys.executable, DRIVER, None, 1, glob))
    part, part_all = _verdicts(tmp_path / "part", M.mutmut_run_argv(sys.executable, DRIVER, {"x_f"}, 1, glob))
    assert part == whole == part_all
    assert len(whole_all) > len(whole)
    # Both verdicts occur, or the equality would hold for a run that decided nothing.
    assert {0, 1} <= set(whole.values())


# ---- the wiring --------------------------------------------------------------------------------------


def _calls(path, name):
    tree = ast.parse((HERE / "tools" / path).read_text(encoding="utf-8"))
    return [
        n
        for n in ast.walk(tree)
        if isinstance(n, ast.Call) and (getattr(n.func, "id", None) or getattr(n.func, "attr", None)) == name
    ]


def test_every_run_of_the_diff_gate_generates_under_a_scope():
    """One call without it sends that run to a whole-module scratch, which is the cost this removes."""
    calls = _calls("mutate_diff.py", "run_one")
    assert len(calls) == 3
    assert [c.lineno for c in calls if "scope" not in {k.arg for k in c.keywords}] == []


def test_one_run_carries_every_function_of_a_module():
    """mutmut pays its fixed passes once per command line, so a run inside a per-function loop pays them
    once per function. That shape spent the CI budget with no survivor found."""
    tree = ast.parse((HERE / "tools" / "mutate_diff.py").read_text(encoding="utf-8"))
    per_function = [n for n in ast.walk(tree) if isinstance(n, ast.For) and ast.unparse(n.iter) == "globs"]
    assert len(per_function) == 3  # the exhausted-budget refusals, the printed names and the judgement
    inside = [
        n.lineno
        for loop in per_function
        for n in ast.walk(loop)
        if isinstance(n, ast.Call) and getattr(n.func, "attr", None) == "run_one"
    ]
    assert inside == []
    only = {ast.unparse(k.value) for c in _calls("mutate_diff.py", "run_one") for k in c.keywords if k.arg == "only"}
    assert {"tuple(globs)", "_slow"} < only  # the module's run, and its one retry over the functions that timed out


def test_the_command_line_carries_one_name_or_many():
    assert M.mutmut_run_argv("py", "d", None, 3, "a.*") == ["py", "-m", "mutmut", "run", "--max-children", "3", "a.*"]
    assert M.mutmut_run_argv("py", "d", {"x_b", "x_a"}, 3, ("m.x_a*", "m.x_b*")) == [
        "py",
        "d",
        "--scope",
        "x_a,x_b",
        "--",
        "run",
        "--max-children",
        "3",
        "m.x_a*",
        "m.x_b*",
    ]


def test_a_cut_run_credits_only_a_function_that_it_finished():
    def scan(matched, under):
        return {"matched": matched, "underGlob": under}

    assert M.cut_run_finished(scan(4, 4), False) is True
    assert M.cut_run_finished(scan(1, 1), False) is True
    assert M.cut_run_finished(scan(3, 4), False) is False
    # Zero mutants is no completion, and the codes of a reused scratch can be an earlier run's.
    assert M.cut_run_finished(scan(0, 0), False) is False
    assert M.cut_run_finished(scan(4, 4), True) is False


def test_the_runner_reads_the_generated_file_back():
    for name in ("scratch_name", "mutmut_run_argv", "scope_violation"):
        assert len(_calls("mutate.py", name)) == 1, name
