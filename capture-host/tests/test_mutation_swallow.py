# tepna-capture — tests/test_mutation_swallow.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`mutation_swallow` + `tools/mutate_swallow` — residue `2026-09-20-fake-accepts-and-drops-is-suite-wide`.

The instrument that separates CANDIDATES (fakes that swallow — the grep-shaped population) from
survivors ATTRIBUTABLE to a swallowed argument (the intersection, the only defect-shaped number).
Every branch is driven; every plant is a control that the positive cannot pass vacuously."""

from __future__ import annotations

import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))

import mutation_swallow as M  # noqa: E402
import mutate_swallow as T  # noqa: E402

FAKES = (
    "import asyncio\n"
    "print('a plain call before any fake')\n"  # a non-setattr call first: `break` here loses every fake below
    "monkeypatch.setattr(mod, 'early', _later)\n"  # setattr BEFORE the def it binds
    "monkeypatch.setattr(mod, 'reader', _reader)\n"  # a bound def that READS its parameter — not a swallower
    "obj.reads2 = lambda x: x + 1\n"  # an assigned lambda that reads — not a swallower
    "d['k'] = lambda *a: 1\n"  # a subscript target has no name to report
    "def test_x(monkeypatch):\n"
    "    monkeypatch.setattr(mod, 'BleakClient', lambda addr, **kw: FakeClient())\n"
    "    monkeypatch.setattr(asyncio, 'sleep', _nosleep)\n"
    "    setattr(mod, 'plain', lambda *a: 1)\n"
    "    monkeypatch.setattr(mod, 'reads', lambda x: x + 1)\n"
    "    monkeypatch.setattr(mod, 'notafake', 42)\n"
    "    monkeypatch.setattr(mod, 'unknown_name', somewhere_else)\n"
    "    monkeypatch.setattr(mod, 'short')\n"
    "    monkeypatch.setattr(mod, 3, lambda *a: 1)\n"
    "    obj.method = lambda *a, **k: None\n"
    "    sleepfake = lambda *a, **k: None\n"  # a bare-NAME target — the branch the Attribute case does not reach
    "    a, b = lambda: 1, 2\n"
    "async def _nosleep(secs):\n"
    "    return None\n"
    "def _later(*a):\n"
    "    return 1\n"
    "def _reader(n):\n"
    "    return n\n"
    "class FakeFh:\n"
    "    def seek(self, *a, **k):\n"
    "        return 0\n"
    "    def write(self, data, /, *, flush=False):\n"
    "        self.buf.append(data); return flush\n"
)


def test_parse_key_shapes():
    assert M.parse_key("-a | +b") == ("a", "b")
    assert M.parse_key("no separator") is None
    assert M.parse_key("+a | -b") is None
    assert M.parse_key("-a | -b") is None and M.parse_key("+a | +b") is None
    # a BEFORE line that itself contains ` | ` (a bitwise or) must not be cut at the wrong bar
    assert M.parse_key("-x = a | b | +x = a | c") == ("x = a | b", "x = a | c")
    # …and the FIRST ` | +` is the cut, pinned: the after side may carry one, the before side cannot
    assert M.parse_key("-a | +b | +c") == ("a", "b | +c")


def test_call_argument_of_every_branch():
    assert M.call_argument_of("client = C(addr, timeout=20.0)", "client = C(addr, timeout=21.0)") == {
        "callee": "C",
        "kind": "kw",
        "which": "timeout",
    }
    assert M.call_argument_of("    _t.seek(-1, 2)", "    _t.seek(+1, 2)") == {
        "callee": "seek",
        "kind": "pos",
        "which": 0,
    }
    assert M.call_argument_of("return int(x, 10)", "return int(x, 11)") == {"callee": "int", "kind": "pos", "which": 1}
    assert M.call_argument_of("elif f(1):", "elif f(2):") == {"callee": "f", "kind": "pos", "which": 0}
    assert M.call_argument_of("await g(0.5)", "await g(1.5)") == {"callee": "g", "kind": "pos", "which": 0}
    assert M.call_argument_of("fh.write(data)", "fh.write(None)") == {"callee": "write", "kind": "pos", "which": 0}
    assert M.call_argument_of("f(**kw)", "f(**kz)") == {"callee": "f", "kind": "kw", "which": "**"}
    assert M.call_argument_of("f(a=1, b=2)", "f(a=1, b=3)") == {"callee": "f", "kind": "kw", "which": "b"}
    # innermost wins: the changed argument belongs to `inner`, not `outer`
    assert M.call_argument_of("outer(inner(1))", "outer(inner(2))") == {"callee": "inner", "kind": "pos", "which": 0}
    # an OUTER callee rename must not stop the walk before the inner argument mutation is seen
    assert M.call_argument_of("g(f(1))", "h(f(2))") == {"callee": "f", "kind": "pos", "which": 0}
    # an identical FIRST call must not stop the walk before the differing second one
    assert M.call_argument_of("f(1) + g(2)", "f(1) + g(3)") == {"callee": "g", "kind": "pos", "which": 0}
    assert M.call_argument_of("if f(1):   ", "if f(2):   ") == {
        "callee": "f",
        "kind": "pos",
        "which": 0,
    }  # trailing blanks on a header line
    assert M.call_argument_of("x = f(1)", "x = g(1)") is None  # callee changed
    assert M.call_argument_of("if a > b:", "if a >= b:") is None  # no call at all
    assert M.call_argument_of("f(1)", "f(1, 2)") is None  # shape changed → None, not a guess
    assert M.call_argument_of("f(1)", "def (:") is None  # unparseable
    assert M.call_argument_of("f(1)", "f(1)") is None  # identical
    assert M.call_argument_of("fs[0](1)", "fs[0](2)") is None  # a subscript callee has no name
    # …and a nameless callee must not stop the walk before a NAMED inner call's mutation
    assert M.call_argument_of("fs[0](g(1))", "fs[0](g(2))") == {"callee": "g", "kind": "pos", "which": 0}
    assert M.call_argument_of("f(1)", "g()(1)") is None  # call count differs


def test_swallowing_fakes_every_shape():
    fakes = {(f["name"], f["shape"], tuple(f["unused"])) for f in M.swallowing_fakes(FAKES)}
    assert ("BleakClient", "setattr-lambda", ("addr", "kw")) in fakes
    assert ("sleep", "setattr-def", ("secs",)) in fakes
    assert ("early", "setattr-def", ("a",)) in fakes  # bound before its def — two-pass
    assert ("plain", "setattr-lambda", ("a",)) in fakes  # bare setattr()
    assert ("method", "lambda", ("a", "k")) in fakes  # attribute-target lambda
    assert ("sleepfake", "lambda", ("a", "k")) in fakes  # name-target lambda
    assert ("seek", "def", ("a", "k")) in fakes
    # THE LINE OF A LAMBDA-SHAPED FAKE. `mutate_swallow.report` prints `f["line"]` so an operator can
    # open the fake, and two renames of that key survived (Shrike, 2026-12-01) because the triples above
    # never read it. FAKES is a line-indexed fixture: `obj.method` is its 16th line, `sleepfake` the 17th.
    lines = {(f["name"], f["line"]) for f in M.swallowing_fakes(FAKES)}
    assert ("method", 16) in lines and ("sleepfake", 17) in lines
    assert ("BleakClient", 8) in lines  # and a setattr-lambda reports the setattr call's own line
    names = {f["name"] for f in M.swallowing_fakes(FAKES)}
    assert "write" not in names, "a method that reads every parameter is not a swallower"
    assert "reads" not in names
    assert "test_x" not in names
    assert "_nosleep" not in names and "_later" not in names, (
        "a def bound by setattr is reported once, under the callee"
    )
    assert "notafake" not in names and "unknown_name" not in names
    assert "reader" not in names and "reads2" not in names and "_reader" not in names
    assert None not in names, "a lambda assigned to a subscript has no name and must not be reported"
    assert M.swallowing_fakes("def (:") == []
    # the private helpers, driven at their own seams so a boundary mutation is visible
    import ast

    assert M._setattr_target(ast.parse("setattr(a, 'b')").body[0].value) == "b"  # 2 args: the name is still read
    assert M._setattr_target(ast.parse("setattr(a)").body[0].value) is None
    assert M._setattr_target(ast.parse("f(a, 'b', c)").body[0].value) is None
    assert M._unused(["a", "b"], ast.parse("a").body) == ["b"]  # a list body (a def)
    assert M._unused(["a", "b"], ast.parse("b").body[0].value) == ["a"]  # an expr body (a lambda)
    assert M._callee_name(ast.parse("fs[0]").body[0].value) is None


def test_attribute_intersection_and_controls():
    surv = [
        {"module": "mod.py", "key": "-c = BleakClient(a, timeout=20.0) | +c = BleakClient(a, timeout=21.0)"},
        {"module": "mod.py", "key": "-await asyncio.sleep(0.5) | +await asyncio.sleep(1.5)"},
        {"module": "mod.py", "key": "-fh.write(data) | +fh.write(None)"},
        {"module": "mod.py", "key": "-if a > b: | +if a >= b:"},
        {"module": "mod.py", "key": "malformed"},
        {"module": "other.py", "key": "-c = BleakClient(a, timeout=20.0) | +c = BleakClient(a, timeout=21.0)"},
        {"module": "mod.py", "key": "-c = BleakClient(a, timeout=20.0) | +c = BleakClient(a, timeout=21.0)"},
        {"no": "module"},
        {"module": "mod.py", "key": None},  # a record with a module but no key
        {"module": "ghost.py", "key": "-x = int(v, 10) | +x = int(v, 11)"},  # a module with NO selection at all
    ]
    r = M.attribute(surv, {"mod.py": {"tests/test_mod.py": FAKES}, "other.py": {}})
    assert (
        r["survivors"] == 7
    )  # the duplicate collapses; the malformed key is a record (read, then rejected); the module-less row is not
    assert r["call_argument"] == 5
    assert r["attributable"] == 2
    assert {row["callee"] for row in r["rows"]} == {"BleakClient", "sleep"}
    # THE ROW'S `key` IS THE SURVIVOR IT ATTRIBUTES, and nothing read it: two renames of that field
    # survived Shrike's sweep (2026-12-01), so the instrument could pair the right callee with the wrong
    # survivor and its own report would look identical. `tools/mutate_swallow.py` prints module, callee
    # and arg, never the key, so this suite is the only reader there is.
    assert {row["key"] for row in r["rows"]} == {
        "-c = BleakClient(a, timeout=20.0) | +c = BleakClient(a, timeout=21.0)",
        "-await asyncio.sleep(0.5) | +await asyncio.sleep(1.5)",
    }
    assert {row["arg"] for row in r["rows"]} == {"kw:timeout", "pos:0"}
    assert r["rows"][0]["fakes"][0]["test"] == "tests/test_mod.py"
    assert r["candidates"] == {"tests/test_mod.py": 7}
    # a fake outside the module's selection cannot have let the mutant survive
    r2 = M.attribute(surv[:1], {"mod.py": {}, "zzz.py": {"tests/test_zzz.py": FAKES}})
    assert r2["attributable"] == 0 and r2["call_argument"] == 1
    # the same test file feeding two modules is parsed once (cache) and counted once
    r3 = M.attribute(surv[:1], {"mod.py": {"tests/t.py": FAKES}, "other.py": {"tests/t.py": FAKES}})
    assert r3["candidates"] == {"tests/t.py": 7}


def test_tool_loads_selects_reports(tmp_path, capsys):
    d = tmp_path / "arts"
    (d / "deep").mkdir(parents=True)
    (d / "deep" / "a.json").write_text(
        json.dumps({"survivors": [{"module": "o2ring.py", "key": "-x = int(v, 10) | +x = int(v, 11)"}, "not-a-dict"]}),
        encoding="utf-8",
    )
    (d / "b.json").write_text("{not json", encoding="utf-8")
    (d / "c.json").write_text(json.dumps([1, 2]), encoding="utf-8")
    (d / "d.json").write_text(json.dumps({"survivors": "nope"}), encoding="utf-8")
    single = tmp_path / "one.json"
    single.write_text(
        json.dumps({"survivors": [{"module": "o2ring.py", "key": "-if a > b: | +if a >= b:"}]}), encoding="utf-8"
    )
    surv, unread = T.load_survivors([str(d), str(single)])
    assert [s["key"] for s in surv] == ["-x = int(v, 10) | +x = int(v, 11)", "-if a > b: | +if a >= b:"]
    assert unread == [
        (str(d / "b.json"), "not JSON", False),
        (str(d / "c.json"), "no survivors[] list", False),
        (str(d / "d.json"), "no survivors[] list", False),
    ]
    sel = T.selections({"o2ring.py"}, T.HERE / "tests")
    assert "tests/test_o2ring.py" in sel["o2ring.py"], "the gate's own selection puts the module's test first"
    # report with rows and without
    r = M.attribute(surv, {"o2ring.py": {"tests/test_x.py": "def int(*a):\n    return 0\n"}})
    text = T.report(r)
    assert "1 ATTRIBUTABLE" in text and "o2ring.py → int()" in text and "tests/test_x.py:1 (def) swallows a" in text
    assert "no survivor attributable" in T.report(M.attribute([], {}))
    # main: text, json, selftest, and the no-argument refusal
    assert T.main([str(single)]) == 0
    assert "mutate-swallow:" in capsys.readouterr().out
    assert T.main([str(single), "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["survivors"] == 1 and out["call_argument"] == 0
    assert T.main(["--selftest"]) == 0
    assert "all 22 selftests passed" in capsys.readouterr().out
    with pytest.raises(SystemExit):
        T.main([])


def test_selftest_reports_a_planted_failure(monkeypatch, capsys):
    """The selftest's failure path is itself driven: break one check and the tool must say so and exit 1."""
    monkeypatch.setattr(M, "parse_key", lambda k: ("x", "y"))
    assert T.selftest() == 1
    out = capsys.readouterr().out
    assert "✗ parse_key rejects a malformed key" in out and "failed of 22" in out


def test_a_named_artifact_that_does_not_load_refuses(tmp_path, capsys):
    """A named file that did not load used to drop with no word, so a typo read as a smaller corpus."""
    good = tmp_path / "good.json"
    good.write_text(json.dumps({"survivors": [{"module": "o2ring.py", "key": "-if a: | +if b:"}]}), encoding="utf-8")
    absent = tmp_path / "absent.json"
    _, unread = T.load_survivors([str(absent)])
    assert unread == [(str(absent), "unreadable (FileNotFoundError)", True)]
    assert T.main([str(good), str(absent)]) == 2
    err = capsys.readouterr().err
    assert f"mutate-swallow: refused {absent}: unreadable (FileNotFoundError)" in err
    assert "a named artifact did not load — refusing" in err
    bad = tmp_path / "bad.json"
    bad.write_text("{not json", encoding="utf-8")
    assert T.main([str(good), str(bad)]) == 2
    assert f"refused {bad}: not JSON" in capsys.readouterr().err
    # one scanned file skipped beside one named file refused: the named one still refuses the run
    d = tmp_path / "arts"
    d.mkdir()
    (d / "z.json").write_text("[]", encoding="utf-8")
    assert T.main([str(d), str(good), str(absent)]) == 2
    err = capsys.readouterr().err
    assert f"skipped {d / 'z.json'}" in err and f"refused {absent}" in err


def test_a_scanned_file_that_does_not_load_is_named_and_the_run_goes_on(tmp_path, capsys):
    d = tmp_path / "arts"
    d.mkdir()
    (d / "a.json").write_text(
        json.dumps({"survivors": [{"module": "o2ring.py", "key": "-if a: | +if b:"}]}), encoding="utf-8"
    )
    (d / "z.json").write_text("[]", encoding="utf-8")
    assert T.main([str(d)]) == 0
    captured = capsys.readouterr()
    assert f"mutate-swallow: skipped {d / 'z.json'}: no survivors[] list" in captured.err
    assert "mutate-swallow: 1 unique survivor(s) read" in captured.out


def test_zero_survivors_refuse(tmp_path, capsys):
    """A run over no survivor attributed nothing and used to exit 0."""
    empty = tmp_path / "empty.json"
    empty.write_text(json.dumps({"survivors": []}), encoding="utf-8")
    assert T.main([str(empty)]) == 2
    assert "read 0 survivors — nothing to attribute, refusing" in capsys.readouterr().err
    d = tmp_path / "nothing"
    d.mkdir()
    assert T.main([str(d)]) == 2


# Built at run time: `select_tests` selects a test file whose TEXT names the stem, so a literal here
# would make this file select itself.
NO_TEST = "zz_no_test" + "_names_me"


def test_records_with_no_gate_fields_refuse_and_never_read_as_zero_survivors(tmp_path, capsys):
    """Tern HXT-29: records that carry no `module` and `key` printed "0 unique survivors read", exit 0."""
    art = tmp_path / "a.json"
    art.write_text(
        json.dumps({"survivors": [{"name": "x"}, {"module": "o2ring.py"}, {"module": 3, "key": "k"}]}),
        encoding="utf-8",
    )
    assert T.main([str(art)]) == 2
    captured = capsys.readouterr()
    assert "none of 3 survivor record(s) carries the gate's module and key — refusing" in captured.err
    assert captured.out == ""


def test_a_run_that_selected_no_test_refuses(tmp_path, capsys):
    """Tern HXT-29: a module no test names selected no test, read no fake, and still exited 0."""
    art = tmp_path / "a.json"
    art.write_text(
        json.dumps({"survivors": [{"module": f"{NO_TEST}.py", "key": "-if a: | +if b:"}]}),
        encoding="utf-8",
    )
    assert T.main([str(art)]) == 2
    captured = capsys.readouterr()
    assert f"selected no test for {NO_TEST}.py" in captured.err
    assert "selected 0 tests for every module — refusing" in captured.err
    assert captured.out == ""


def test_one_module_with_no_test_is_named_and_the_others_still_report(tmp_path, capsys):
    art = tmp_path / "a.json"
    art.write_text(
        json.dumps(
            {
                "survivors": [
                    {"module": f"{NO_TEST}.py", "key": "-if a: | +if b:"},
                    {"module": "o2ring.py", "key": "-if a: | +if b:"},
                    {"key": "-if a: | +if b:"},
                ]
            }
        ),
        encoding="utf-8",
    )
    assert T.main([str(art), "--json"]) == 0
    captured = capsys.readouterr()
    assert f"selected no test for {NO_TEST}.py" in captured.err
    assert "o2ring.py" not in captured.err
    assert "refusing" not in captured.err
    assert json.loads(captured.out)["survivors"] == 2


# ── A REMOVED ARGUMENT (board #27085 point 1, ruling #27088 point 4) ─────────────────────────────────
# The mutator removes each argument of a call that has more than one. The pairwise compare stopped at
# the shorter list, so a removal at the END of a call read as "no argument changed".


def test_call_argument_of_locates_a_removed_positional_argument_at_each_position():
    pos = lambda callee, i: {"callee": callee, "kind": "pos", "which": i}  # noqa: E731
    assert M.call_argument_of("link.send(a, b)", "link.send(a,)") == pos("send", 1)  # the end: was None
    assert M.call_argument_of("link.send(a, b)", "link.send(b)") == pos("send", 0)  # the answer of before
    assert M.call_argument_of("f(a, b, c)", "f(b, c)") == pos("f", 0)
    assert M.call_argument_of("f(a, b, c)", "f(a, c)") == pos("f", 1)
    assert M.call_argument_of("f(a, b, c)", "f(a, b)") == pos("f", 2)
    # the keywords stay where they are when a positional argument goes
    assert M.call_argument_of("f(x, y, t=1)", "f(x, t=1)") == pos("f", 1)
    # two equal arguments: the two removals are one mutant text, and the first position names it
    assert M.call_argument_of("f(a, a)", "f(a)") == pos("f", 0)
    # the removed argument can hold a call of its own
    assert M.call_argument_of("send(a, g(b))", "send(a)") == pos("send", 1)


def test_call_argument_of_locates_a_removed_keyword_argument_at_each_position():
    kw = lambda callee, name: {"callee": callee, "kind": "kw", "which": name}  # noqa: E731
    assert M.call_argument_of("C(addr, timeout=5)", "C(addr)") == kw("C", "timeout")  # was None
    assert M.call_argument_of("f(a=1, b=2)", "f(a=1)") == kw("f", "b")  # the last of two: was None
    assert M.call_argument_of("f(a=1, b=2)", "f(b=2)") == kw("f", "a")
    assert M.call_argument_of("f(a=1, b=2, c=3)", "f(a=1, c=3)") == kw("f", "b")
    assert M.call_argument_of("f(a=1, b=2, c=3)", "f(b=2, c=3)") == kw("f", "a")  # the pairwise compare says "b"
    assert M.call_argument_of("f(x, **kw)", "f(x)") == kw("f", "**")


def test_call_argument_of_names_the_call_that_lost_the_argument():
    # the inner call lost it, not the outer one that holds the inner call
    assert M.call_argument_of("outer(inner(a, b))", "outer(inner(a))") == {"callee": "inner", "kind": "pos", "which": 1}
    assert M.call_argument_of("outer(x, inner(a, b))", "outer(inner(a, b))") == {
        "callee": "outer",
        "kind": "pos",
        "which": 0,
    }
    # an earlier call that does not fit is put back whole before the next one is tried
    assert M.call_argument_of("f(a, b) + g(c, d)", "f(a, b) + g(c)") == {"callee": "g", "kind": "pos", "which": 1}
    assert M.call_argument_of("f(p=1, q=2) + g(c, d)", "f(p=1, q=2) + g(c)") == {
        "callee": "g",
        "kind": "pos",
        "which": 1,
    }
    assert M.call_argument_of("f(p=1, q=2) + g(r=1, s=2)", "f(p=1, q=2) + g(r=1)") == {
        "callee": "g",
        "kind": "kw",
        "which": "s",
    }
    # a callee with no name gives no result, and the search continues behind it
    assert M.call_argument_of("fs[0](a, b)", "fs[0](a)") is None
    assert M.call_argument_of("fs[0](a, b) + g(c, d)", "fs[0](a, b) + g(c)") == {
        "callee": "g",
        "kind": "pos",
        "which": 1,
    }


def test_call_argument_of_refuses_what_is_not_one_removal():
    assert M.call_argument_of("f(a, b, c)", "f(a)") is None  # two arguments went
    assert M.call_argument_of("f(a)", "f(a, b)") is None  # an argument came: not this mutator
    assert M.call_argument_of("f(a, b)", "g(a)") is None  # the callee changed as well
    assert M.call_argument_of("f(a, t=1)", "f(a, u=1)") == {"callee": "f", "kind": "kw", "which": "t"}  # a change


def test_attribute_counts_a_survivor_whose_last_argument_was_removed():
    tests = {"mod.py": {"tests/test_mod.py": "def send(payload, *rest):\n    return len(payload)\n"}}
    r = M.attribute([{"module": "mod.py", "key": "-link.send(frame, flags) | +link.send(frame,)"}], tests)
    assert (r["call_argument"], r["attributable"]) == (1, 1)
    assert r["rows"][0]["arg"] == "pos:1" and r["rows"][0]["fakes"][0]["unused"] == ["rest"]


# ── THE DEF IN SCOPE AT THE SETATTR (board #27085 point 2) ───────────────────────────────────────────
# One table for the whole file kept the LAST def of each name. A test file has a local `def fake` in
# each test, so one test's binding read the parameters of another test's def.

_SWALLOWS = "    def fake(*a, **k):\n        return 0\n"
_READS = "    def fake(pos, whence):\n        return pos + whence\n"


def _two_tests(first_body: str, first_callee: str, second_body: str, second_callee: str) -> str:
    return (
        "def test_one(monkeypatch):\n"
        + first_body
        + f"    monkeypatch.setattr(fh, '{first_callee}', fake)\n"
        + "def test_two(monkeypatch):\n"
        + second_body
        + f"    monkeypatch.setattr(fh, '{second_callee}', fake)\n"
    )


def test_swallowing_fakes_reads_the_def_of_the_same_test_in_both_orders():
    row = lambda text: [(f["name"], f["line"], f["shape"], f["unused"]) for f in M.swallowing_fakes(text)]  # noqa: E731
    # the swallower first: its row was LOST, because the last `def fake` reads its parameters
    assert row(_two_tests(_SWALLOWS, "seek", _READS, "tell")) == [("seek", 4, "setattr-def", ["a", "k"])]
    # the swallower last: `tell` got a FALSE row with the unused parameters of the other def
    assert row(_two_tests(_READS, "tell", _SWALLOWS, "seek")) == [("seek", 8, "setattr-def", ["a", "k"])]


def test_swallowing_fakes_looks_in_the_function_first_then_around_it_then_in_the_module():
    names = lambda text: sorted((f["name"], f["shape"]) for f in M.swallowing_fakes(text))  # noqa: E731
    # a local def that reads hides a module def that swallows: `tell` has no row, the module def keeps its own
    hidden = "def fake(*a):\n    return 0\ndef test_t(monkeypatch):\n" + _READS + "    setattr(fh, 'tell', fake)\n"
    assert names(hidden) == [("fake", "def")]
    # no local def: the module def is the one bound, and its bare row goes
    assert names("def fake(*a):\n    return 0\ndef test_t(monkeypatch):\n    setattr(fh, 'tell', fake)\n") == [
        ("tell", "setattr-def")
    ]
    # the def of an enclosing function is in scope of a function inside it
    nested = (
        "def test_t(monkeypatch):\n"
        + _SWALLOWS
        + "    def arm():\n        monkeypatch.setattr(fh, 'mid', fake)\n    arm()\n"
    )
    assert names(nested) == [("mid", "setattr-def")]
    # a method is not a name that a function can read: no binding, and the method keeps its bare row
    method = "class K:\n    def fake(self, *a):\n        return 0\ndef test_t(m):\n    m.setattr(fh, 'cls', fake)\n"
    assert names(method) == [("fake", "def")]
    assert M._scan_fakes(method)[1] == 0  # not found is not "two defs fit"
    # a setattr inside a method resolves around the class, in the module
    via = "def fake2(*a):\n    return 0\nclass K:\n    def m(self):\n        setattr(o, 'viaclass', fake2)\n"
    assert names(via) == [("viaclass", "setattr-def")]


_TWO_DEFS = (
    "def test_t(monkeypatch, flag):\n"
    "    if flag:\n"
    "        def fake(*a):\n"
    "            return 0\n"
    "    else:\n"
    "        def fake(x):\n"
    "            return x\n"
    "    monkeypatch.setattr(fh, 'seek', fake)\n"
)


def test_two_defs_of_the_name_in_one_scope_give_no_attribution_and_are_counted():
    fakes, ambiguous = M._scan_fakes(_TWO_DEFS)
    assert ambiguous == 1
    assert [(f["name"], f["shape"]) for f in fakes] == [("fake", "def")]  # no `seek` row; the bare def stays
    # the nearest scope decides: one def in the module does not settle two defs in the function
    assert M._scan_fakes("def fake(*a):\n    return 0\n" + _TWO_DEFS)[1] == 1
    # each binding is one case: two in one file are two
    assert M._scan_fakes(_TWO_DEFS + "    monkeypatch.setattr(fh, 'tell', fake)\n")[1] == 2
    assert M._scan_fakes("def (:") == ([], 0)
    assert M._scan_fakes(FAKES)[1] == 0
    surv = [{"module": "mod.py", "key": "-fh.seek(0, 2) | +fh.seek(1, 2)"}]
    r = M.attribute(surv, {"mod.py": {"tests/t.py": _TWO_DEFS}, "other.py": {"tests/t.py": _TWO_DEFS}})
    assert r["ambiguous"] == 1  # one file read once, counted once
    assert (r["call_argument"], r["attributable"]) == (1, 0)
    two = M.attribute(surv, {"mod.py": {"tests/t.py": _TWO_DEFS, "tests/u.py": _TWO_DEFS}})
    assert two["ambiguous"] == 2
    assert "two defs of the fake name in one scope (no attribution): 2" in T.report(two)
    assert M.attribute(surv, {"mod.py": {"tests/t.py": FAKES}})["ambiguous"] == 0


def test_a_setattr_of_a_name_with_no_def_does_not_stop_the_scan():
    # `imported` has no def in the file, so its binding gives no row. The binding after it still does.
    text = (
        "def test_t(monkeypatch):\n"
        "    def fake(*a):\n"
        "        return 0\n"
        "    monkeypatch.setattr(fh, 'tell', imported)\n"
        "    monkeypatch.setattr(fh, 'seek', fake)\n"
    )
    assert [(f["name"], f["shape"]) for f in M._scan_fakes(text)[0]] == [("seek", "setattr-def")]


def test_a_class_is_a_scope_of_its_own_keyed_by_its_node():
    import ast

    tree = ast.parse(
        "class K:\n    def m(self, x):\n        return 0\n\nclass L:\n    def n(self):\n        return 0\n"
    )
    defs, _chain = M._scopes(tree)
    k, l = tree.body
    assert sorted(defs) == sorted([id(k), id(l)])  # one scope for each class, and none for the module
    assert (list(defs[id(k)]), list(defs[id(l)])) == (["m"], ["n"])


_GET = "-v = d.get(k, 1) | +v = d.get(k, 2)"


def test_one_line_in_two_functions_is_two_survivors():
    """Row `2026-12-26-the-swallow-report-joins-two-survivors-and-matches-by-name-only`, first half."""
    two = [{"module": "m.py", "function": "f", "key": _GET}, {"module": "m.py", "function": "g", "key": _GET}]
    r = M.attribute(two, {"m.py": {"t.py": "class Store:\n    def get(self, *a):\n        return 0\n"}})
    assert (r["survivors"], r["call_argument"], r["attributable"]) == (2, 2, 2)
    assert [(row["module"], row["function"], row["key"]) for row in r["rows"]] == [
        ("m.py", "f", _GET),
        ("m.py", "g", _GET),
    ]
    # the mutant name gives the function where the record has no field for it, and a second run is no second survivor
    by_name = [
        {"module": "m.py", "mutant": f"m.x_{f}__mutmut_{n}", "key": _GET} for f, n in (("f", 1), ("g", 2), ("f", 9))
    ]
    assert M.attribute(by_name, {"m.py": {}})["survivors"] == 2


def test_a_record_with_no_function_adds_nothing_beside_a_named_one():
    named = {"module": "m.py", "function": "f", "key": _GET}
    old = {"module": "m.py", "key": _GET}
    for records in ([named, old], [old, named]):
        assert M.attribute(records, {"m.py": {}})["survivors"] == 1
    assert M.attribute([old, old], {"m.py": {}})["survivors"] == 1
    # CONTROL · an old record of another module or another line still counts
    more = [named, old, {"module": "n.py", "key": _GET}, {"module": "m.py", "key": "-f(1) | +f(2)"}]
    assert M.attribute(more, {})["survivors"] == 3


def _hit(call: str, test: str) -> tuple[int, int, int]:
    r = M.attribute(
        [{"module": "m.py", "function": "f", "key": f"-{call % 1} | +{call % 2}"}], {"m.py": {"t.py": test}}
    )
    assert r["call_argument"] == 1
    return r["attributable"], r["owner_named"], r["owner_other"]


@pytest.mark.parametrize(
    ("call", "test", "want"),
    [
        ("asyncio.sleep(%d)", "monkeypatch.setattr(M.asyncio, 'sleep', lambda s: 0)", (1, 1, 0)),
        ("asyncio.sleep(%d)", "def fake(s): pass\nmonkeypatch.setattr(asyncio, 'sleep', fake)", (1, 1, 0)),
        ("time.sleep(%d)", "monkeypatch.setattr(asyncio, 'sleep', lambda s: 0)", (0, 0, 1)),
        ("time.sleep(%d)", "asyncio.sleep = lambda s: 0", (0, 0, 1)),
        ("time.sleep(%d)", "time.sleep = lambda s: 0", (1, 1, 0)),
        # one fake of the other module beside one of the right module: the right one decides
        ("time.sleep(%d)", "asyncio.sleep = lambda s: 0\ntime.sleep = lambda s: 0", (1, 1, 0)),
        ("time.sleep(%d)", "time.sleep = lambda s: 0\nX.sleep = lambda s: 0", (1, 1, 0)),
        # the class of a fake names what it stands for
        ("self._client.get(%d)", "class FakeClient:\n    def get(self, k): pass", (1, 1, 0)),
        ("self._client.get(%d)", "class FakeClient:\n    get = lambda self, k: 0", (1, 1, 0)),
        # not decided by the text, so it counts, and not as a named owner
        ("d.get(%d)", "class Store:\n    def get(self, k): pass", (1, 0, 0)),
        ("d.get(%d)", "monkeypatch.setattr(os, 'get', lambda k: 0)", (1, 0, 0)),
        ("os.get(%d)", "monkeypatch.setattr(d, 'get', lambda k: 0)", (1, 0, 0)),
        ("get(%d)", "class Store:\n    def get(self, k): pass", (1, 0, 0)),
        ("d.get(%d)", "def get(k): pass", (1, 0, 0)),
        ("_.get(%d)", "class Fake:\n    def get(self, k): pass", (1, 0, 0)),
        ("time.sleep(%d)", "def other(s): pass", (0, 0, 0)),
    ],
)
def test_the_owner_of_the_call_is_compared_where_the_text_names_it(call, test, want):
    assert _hit(call, test) == want


def test_two_calls_whose_fakes_have_another_owner_are_two():
    """Each survivor counts one time, also when two fakes of another module take the same name."""
    fakes = "asyncio.sleep = lambda s: 0\nasyncio.sleep = lambda s: 1"
    recs = [{"module": "m.py", "function": f, "key": "-time.sleep(1) | +time.sleep(2)"} for f in ("f", "g")]
    r = M.attribute(recs, {"m.py": {"t.py": fakes}})
    assert (r["attributable"], r["owner_other"]) == (0, 2)


def test_the_owner_is_read_for_a_removed_argument_too():
    test = {"m.py": {"t.py": "asyncio.run = lambda s, debug: 0"}}
    for key in (
        "-time.run(a, 1) | +time.run(a, )",
        "-time.run(a, debug=1) | +time.run(a, )",
        "-time.run(debug=1) | +time.run(debug=2)",
    ):
        r = M.attribute([{"module": "m.py", "key": key}], test)
        assert (r["call_argument"], r["attributable"], r["owner_other"]) == (1, 0, 1), key


def test_a_row_carries_the_owner_and_the_report_states_the_three_counts():
    surv = [
        {"module": "m.py", "function": "f", "key": "-asyncio.sleep(1) | +asyncio.sleep(2)"},
        {"module": "m.py", "function": "f", "key": _GET},
        {"module": "m.py", "function": "f", "key": "-time.run(1) | +time.run(2)"},
    ]
    test = "asyncio.sleep = lambda s: 0\nasyncio.run = lambda s: 0\nclass Store:\n    def get(self, *a): pass"
    r = M.attribute(surv, {"m.py": {"t.py": test}})
    assert [(row["callee"], row["owner_named"], row["fakes"][0]["owner"]) for row in r["rows"]] == [
        ("sleep", True, "asyncio"),
        ("get", False, "Store"),
    ]
    text = T.report(r)
    assert "2 ATTRIBUTABLE" in text
    assert "of these, 1 on a fake whose owner the call names; for 1 the text does not name the owner" in text
    assert "on another standard module: 1" in text
