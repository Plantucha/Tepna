# tepna-capture — tests/test_mutation_pure.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`mutation_pure.harvest_text` — which mutants get tested at all.

Both directions of a mistake here are SILENT and both corrupt the measurement: under-harvest and a
mutant is never tested and never counted (a higher kill rate over a smaller total, with nothing saying
one went missing); over-harvest and the ORIGINAL is tested as a mutant, surviving by construction and
fabricating a test gap. That is why the scan belongs inside the coverage floor."""

import os
import sys
import types

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import mutation_pure as P  # noqa: E402


def _marked(fn, *marks):
    """Attaches marks the way `@pytest.mark.parametrize` does, and returns the function."""
    fn.pytestmark = list(marks)
    return fn


def _gen(*defs):
    """A generated-mutants file, in mutmut's actual layout."""
    return "".join(f"def {n}():\n{body}\n" for n, body in defs)


def test_the_ORIGINAL_is_skipped_and_REPORTED_never_silently_dropped():
    """🔴 Over-harvest is the dangerous direction. `__mutmut_orig` IS the unmutated function, so it
    passes every test by construction and would be reported as SURVIVED — a fabricated test gap
    sending someone to write an assertion that already exists. It is excluded AND returned, because an
    exclusion the caller cannot see is one nobody can audit."""
    txt = _gen(("x_foo__mutmut_orig", "    return 1"), ("x_foo__mutmut_1", "    return 2"))
    harvested, skipped = P.harvest_text(txt, ["foo"])
    assert [n for n, _ in harvested["foo"]] == ["x_foo__mutmut_1"]
    assert skipped == ["x_foo__mutmut_orig"]


def test_a_mutant_body_ends_at_the_DEDENT_not_at_a_blank_line():
    """Under-harvest, the quiet direction. A blank line has no indentation; treating it as the end of
    the body would truncate every function with a paragraph break, and the exec'd mutant would then
    be a different function than mutmut generated — silently."""
    body = "    a = 1\n\n    return a + 1"
    txt = _gen(("x_foo__mutmut_1", body), ("x_foo__mutmut_2", "    return 9"))
    harvested, _ = P.harvest_text(txt, ["foo"])
    src = dict(harvested["foo"])["x_foo__mutmut_1"]
    assert "return a + 1" in src, "the body was cut at the blank line"
    assert "x_foo__mutmut_2" not in src, "the body ran past its own dedent into the next mutant"


def test_a_function_NOT_asked_for_is_not_harvested():
    txt = _gen(("x_foo__mutmut_1", "    return 1"), ("x_bar__mutmut_1", "    return 2"))
    harvested, _ = P.harvest_text(txt, ["foo"])
    assert [n for n, _ in harvested["foo"]] == ["x_foo__mutmut_1"]
    assert "bar" not in harvested


def test_several_requested_functions_are_kept_apart():
    txt = _gen(
        ("x_foo__mutmut_1", "    return 1"), ("x_bar__mutmut_1", "    return 2"), ("x_bar__mutmut_2", "    return 3")
    )
    harvested, _ = P.harvest_text(txt, ["foo", "bar"])
    assert [n for n, _ in harvested["foo"]] == ["x_foo__mutmut_1"]
    assert [n for n, _ in harvested["bar"]] == ["x_bar__mutmut_1", "x_bar__mutmut_2"]


def test_an_ASYNC_mutant_is_harvested_like_any_other():
    """`DEF` accepts `async def`; mutmut generates those for async functions and dropping them would
    be a silent under-harvest confined to exactly the async code."""
    txt = "async def x_foo__mutmut_1():\n    return 1\n"
    harvested, _ = P.harvest_text(txt, ["foo"])
    assert [n for n, _ in harvested["foo"]] == ["x_foo__mutmut_1"]


def test_an_INDENTED_mutant_definition_is_harvested_and_bounded_by_its_own_indent():
    """mutmut writes at module level, but the scan is indent-relative rather than column-zero, and
    that is load-bearing: it is what lets a body end at its own dedent instead of at column 0."""
    txt = "class C:\n    def x_foo__mutmut_1(self):\n        return 1\n    def other(self):\n        return 2\n"
    harvested, _ = P.harvest_text(txt, ["foo"])
    src = dict(harvested["foo"])["x_foo__mutmut_1"]
    assert "return 1" in src and "other" not in src


def test_an_empty_file_and_an_absent_function_yield_empty_not_an_error():
    assert P.harvest_text("", ["foo"]) == ({"foo": []}, [])
    assert P.harvest_text(_gen(("x_bar__mutmut_1", "    return 1")), ["foo"]) == ({"foo": []}, [])


# ── mutants the diff-scoped gate found alive on harvest_text ────────────────────────────────────
# Nine survived, and the root cause was one habit of mine: the assertions above use `in` rather than
# `==`. A body with its newlines stripped, or one sliced from line 0 instead of the def, still
# CONTAINS the substring — so the fixture answered for the code again. These pin the exact text, with
# a target that is neither the first nor the last definition in the file.

_MULTI = (
    "def x_foo__mutmut_1():\n    return 1\n"
    "def x_bar__mutmut_1():\n    a = 1\n\n    return a\n"
    "def x_foo__mutmut_2():\n    return 2\n"
    "# trailing module content that belongs to no mutant\n"
)


def test_a_harvested_body_is_EXACTLY_its_own_source_newlines_included():
    """Kills `splitlines(keepends=True)` -> `False`/`None` and `start = n` -> `None`.

    `bar` is deliberately the MIDDLE definition: slicing from line 0 would swallow `foo`'s first
    mutant, and an `in` assertion could not tell. Dropping the line endings joins the body into one
    line, which an `in` assertion also cannot tell. Exact equality sees both."""
    harvested, _ = P.harvest_text(_MULTI, ["bar"])
    assert dict(harvested["bar"])["x_bar__mutmut_1"] == "def x_bar__mutmut_1():\n    a = 1\n\n    return a\n"


def test_the_LAST_definition_stops_at_its_own_dedent_not_at_end_of_file():
    """Kills `close(len(lines))` -> `close(None)`. `lines[start:None]` runs to EOF, which is identical
    unless something follows the last mutant — so the fixture carries a trailing module-level line."""
    harvested, _ = P.harvest_text(_MULTI, ["foo"])
    last = dict(harvested["foo"])["x_foo__mutmut_2"]
    assert last == "def x_foo__mutmut_2():\n    return 2\n"
    assert "trailing module content" not in last


def test_every_harvested_mutant_of_a_function_is_exact_and_in_file_order():
    """Kills the `cur`/`indent` sentinel swaps (`None` -> `""`, `0` -> `1`, `1` -> `2`): each corrupts
    either which lines are collected or where a body ends, and all of them survive an `in` check."""
    harvested, _ = P.harvest_text(_MULTI, ["foo"])
    assert [n for n, _ in harvested["foo"]] == ["x_foo__mutmut_1", "x_foo__mutmut_2"]
    assert [s for _, s in harvested["foo"]] == [
        "def x_foo__mutmut_1():\n    return 1\n",
        "def x_foo__mutmut_2():\n    return 2\n",
    ]


def test_a_body_indented_by_a_SINGLE_space_is_still_a_body():
    """Kills `" " * (indent + 1)` -> `(indent + 2)`. One-space indentation is legal Python and rare
    enough that no fixture had it; under the mutant the body ends immediately and the mutant source
    collapses to its `def` line, which every earlier assertion would have accepted."""
    src = "def x_foo__mutmut_1():\n return 1\n# tail\n"
    harvested, _ = P.harvest_text(src, ["foo"])
    assert dict(harvested["foo"])["x_foo__mutmut_1"] == "def x_foo__mutmut_1():\n return 1\n"


# ── plan_cases — WHICH TESTS RUN AT ALL ───────────────────────────────────────────────────────────
# The mirror of the harvest hazard. A test wrongly skipped removes a verdict, so the mutant it would
# have killed reads SURVIVED; a test wrongly admitted runs without its conftest's autouse fixtures and
# can fail for a reason unrelated to the mutant. Neither direction raises.


def _mark(*args):
    """A stand-in for `pytest.mark.parametrize(...)` — only `.name` and `.args` are read."""
    return types.SimpleNamespace(name="parametrize", args=args)


def test_a_zero_fixture_test_becomes_a_case_with_NO_bound_arguments():
    def test_plain():
        pass

    plans, skipped = P.plan_cases("m", [("test_plain", test_plain)])
    assert plans == [("m::test_plain", test_plain, {})]
    assert skipped == []


def test_a_test_that_needs_an_UNSYNTHESISABLE_fixture_is_skipped_WITH_ITS_REASON():
    """🔴 The skip is the understatement risk, so the reason has to travel. `capsys` cannot be faked
    outside pytest; reporting `(needs capsys)` is what tells a reader the mutant was never offered to
    this test, rather than offered and survived."""

    def test_needs(capsys):
        pass

    plans, skipped = P.plan_cases("m", [("test_needs", test_needs)])
    assert plans == []
    assert skipped == ["m::test_needs (needs capsys)"]


def test_every_unmet_fixture_is_NAMED_not_just_counted():
    def test_two(capsys, caplog):
        pass

    _, skipped = P.plan_cases("m", [("test_two", test_two)])
    assert skipped == ["m::test_two (needs capsys, caplog)"]


def test_a_fixture_the_caller_CAN_synthesise_is_admitted_not_skipped():
    """`synth` is the caller's promise that it will bind these. Empty today, because synthesising was
    tried and reverted — but the admission has to key off the ARGUMENT, not off a constant here."""

    def test_patches(monkeypatch):
        pass

    plans, skipped = P.plan_cases("m", [("test_patches", test_patches)], {"monkeypatch"})
    assert plans == [("m::test_patches", test_patches, {})]
    assert skipped == []


def test_a_non_test_name_and_a_non_callable_are_neither_planned_nor_skipped():
    """A module's `vars()` carries its imports and constants. They are not tests, so they must not
    reach the skip list either — a skip list padded with module globals hides the real shortfall."""

    def helper():
        pass

    def test_real():
        pass

    plans, skipped = P.plan_cases("m", [("helper", helper), ("test_CONST", 7), ("test_real", test_real)])
    assert [c for c, _, _ in plans] == ["m::test_real"]
    assert skipped == []


def test_a_parametrized_test_yields_ONE_CASE_PER_ROW_each_bound_by_name():
    def test_p(a, b):
        pass

    plans, skipped = P.plan_cases("m", [("test_p", _marked(test_p, _mark("a,b", [(1, 2), (3, 4)])))])
    assert plans == [
        ("m::test_p[(1, 2)]", test_p, {"a": 1, "b": 2}),
        ("m::test_p[(3, 4)]", test_p, {"a": 3, "b": 4}),
    ]
    assert skipped == []


def test_a_SCALAR_parametrize_row_is_wrapped_before_it_is_zipped():
    """`parametrize("a", [1, 2])` gives bare values, not 1-tuples. Zipping a bare `1` against the name
    list would iterate the value instead of pairing it — `dict(zip(["a"], 1))` raises on an int and
    silently pairs CHARACTERS on a string, binding `a="h"` for `"hello"`."""

    def test_one(a):
        pass

    plans, _ = P.plan_cases("m", [("test_one", _marked(test_one, _mark("a", ["hello", 2])))])
    assert plans == [
        ("m::test_one[('hello',)]", test_one, {"a": "hello"}),
        ("m::test_one[(2,)]", test_one, {"a": 2}),
    ]


def test_argnames_are_SPLIT_AND_STRIPPED_so_a_spaced_list_still_binds():
    def test_sp(alpha, beta):
        pass

    plans, _ = P.plan_cases("m", [("test_sp", _marked(test_sp, _mark("alpha , beta", [(1, 2)])))])
    assert plans[0][2] == {"alpha": 1, "beta": 2}


def test_STACKED_parametrize_is_REFUSED_never_guessed():
    """Two marks are a cartesian product whose order and ids pytest owns. Reproducing it by hand would
    invent case ids naming the wrong values — a wrong answer instead of a loud refusal."""

    def test_st(a, b):
        pass

    plans, skipped = P.plan_cases("m", [("test_st", _marked(test_st, _mark("a", [1]), _mark("b", [2])))])
    assert plans == []
    assert skipped == ["m::test_st (stacked parametrize)"]


def test_a_parametrized_test_that_ALSO_needs_a_fixture_is_skipped_with_only_the_FIXTURE_named():
    """The parametrized names are bound, so they are not missing. Listing them as `needs` would send a
    reader hunting for a fixture called `a`."""

    def test_mixed(a, capsys):
        pass

    plans, skipped = P.plan_cases("m", [("test_mixed", _marked(test_mixed, _mark("a", [1])))])
    assert plans == []
    assert skipped == ["m::test_mixed (needs capsys)"]


def test_a_mark_that_is_not_parametrize_is_IGNORED_not_treated_as_one():
    """`@pytest.mark.slow` carries no `args`; reading it as a parametrize would raise, or worse bind
    from the wrong mark."""

    def test_slow():
        pass

    test_slow.pytestmark = [types.SimpleNamespace(name="slow", args=())]
    plans, skipped = P.plan_cases("m", [("test_slow", test_slow)])
    assert plans == [("m::test_slow", test_slow, {})]
    assert skipped == []


def test_no_members_gives_two_empty_lists_not_an_error():
    assert P.plan_cases("m", []) == ([], [])


# ── first_failing — THE KILL DECISION ─────────────────────────────────────────────────────────────


def test_the_FIRST_raising_case_is_returned_and_the_rest_are_not_run():
    ran = []

    def ok():
        ran.append("ok")

    def boom():
        ran.append("boom")
        raise AssertionError("killed it")

    def never():
        ran.append("never")

    assert P.first_failing([("ok", ok), ("boom", boom), ("never", never)]) == "boom"
    assert ran == ["ok", "boom"]


def test_a_BaseException_counts_as_a_kill_not_as_a_survivor():
    """🔴 `SystemExit` and `KeyboardInterrupt` do not derive from `Exception`. A mutant that trips one
    HAS been detected by that test; catching only `Exception` would let it escape the loop, and the
    tool would report the mutant as SURVIVED — a fabricated test gap."""

    def exits():
        raise SystemExit(3)

    assert P.first_failing([("exits", exits)]) == "exits"


def test_every_case_passing_returns_None_and_an_empty_run_is_not_a_kill():
    """`None` is the baseline-is-green answer the caller refuses to measure without. An empty case list
    must not look like a kill — it looks like nothing ran, which the caller checks separately."""
    assert P.first_failing([("ok", lambda: None)]) is None
    assert P.first_failing([]) is None


def test_argnames_given_as_a_SEQUENCE_bind_the_same_as_the_comma_string():
    """pytest accepts both forms. Reading only the string form raised `AttributeError: 'tuple' object
    has no attribute 'split'` on the first `parametrize(("a", "b"), ...)` in this corpus — and the
    raise escaped `load_cases`, so ONE unusual mark cost the whole run, not one case."""

    def test_seq(a, b):
        pass

    plans, skipped = P.plan_cases("m", [("test_seq", _marked(test_seq, _mark(("a", "b"), [(1, 2)])))])
    assert plans == [("m::test_seq[(1, 2)]", test_seq, {"a": 1, "b": 2})]
    assert skipped == []


def test_ONE_REJECTION_DOES_NOT_END_THE_SCAN_the_tests_after_it_are_still_planned():
    """🔴 Every arm that admits or rejects a test must CONTINUE the loop, never leave it. A `break` on
    any of them drops every test LATER in the module, silently and in the dangerous direction: the
    dropped tests contribute no verdict, so the mutants they would have killed read SURVIVED.

    This walks one module past all four arms in order — a plain admission, an unmet fixture, a stacked
    parametrize, a parametrized test needing a fixture — and the test at the END has to be there."""

    def test_plain():
        pass

    def test_unmet(capsys):
        pass

    def test_stacked(a, b):
        pass

    def test_other(a, capsys):
        pass

    def test_last():
        pass

    plans, skipped = P.plan_cases(
        "m",
        [
            ("test_plain", test_plain),
            ("test_unmet", test_unmet),
            ("test_stacked", _marked(test_stacked, _mark("a", [1]), _mark("b", [2]))),
            ("test_other", _marked(test_other, _mark("a", [1]))),
            ("test_last", test_last),
        ],
    )
    assert [c for c, _, _ in plans] == ["m::test_plain", "m::test_last"]
    assert skipped == [
        "m::test_unmet (needs capsys)",
        "m::test_stacked (stacked parametrize)",
        "m::test_other (needs capsys)",
    ]


# ── A MEASUREMENT OVER NOTHING REFUSES; A SKIPPED MUTANT IS NOT A SURVIVOR ──────────────────────────
def test_tally_counts_each_verdict_by_its_own_name():
    v = {"m.a": "killed", "m.b": "survived", "m.c": "skipped", "m.d": "killed"}
    assert P.tally(v) == {"killed": 2, "survived": 1, "skipped": 1}


def test_tally_never_counts_a_skipped_mutant_as_survived():
    """`survived = total - killed` counted a mutant that did not compile as a test gap."""
    assert P.tally({"m.a": "skipped", "m.b": "skipped"}) == {"killed": 0, "survived": 0, "skipped": 2}


def test_measure_refusal_names_a_function_no_case_reaches():
    why = P.measure_refusal(12, ["radio_looks_deaf", "clock_resync_reason"])
    assert why is not None and why.startswith("no case reaches radio_looks_deaf, clock_resync_reason")


def test_measure_refusal_refuses_zero_harvested_mutants():
    why = P.measure_refusal(0, [])
    assert why is not None and why.startswith("harvested 0 mutants")


def test_measure_refusal_passes_a_covered_nonempty_run():
    assert P.measure_refusal(1, []) is None


def test_self_check_exit_separates_disagreement_from_nothing_compared():
    assert P.self_check_exit(5, 1) == 1
    assert P.self_check_exit(0, 0) == 2
    assert P.self_check_exit(5, 0) == 0
    assert P.self_check_exit(1, 0) == 0
