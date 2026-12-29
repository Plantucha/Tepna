# tepna-capture — tests/test_mutation_exclusions.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE DECLARED EXCLUSION, and the gate that keeps it from becoming an excuse (owner ruling 2026-10-03).
#
# An exclusion is the one mechanism in this gate that can make a red run green, so the tests here are
# written adversarially: every assertion below is about something the exclusion must REFUSE to do. The
# safety property is asserted in both directions — a declaration must clear an unmeasurable refusal, and
# must NEVER clear a survivor — because a one-directional test would pass on a function that always
# returns NOT_APPLICABLE.
import json
import pathlib

import pytest

import mutation_diff as M
from _srcscan import module_source

HERE = pathlib.Path(__file__).resolve().parent.parent
EXCLUSIONS = HERE / "tools" / M.EXCLUSIONS_FILE
UNMEASURED = HERE / "tools" / "mutate-unmeasured.json"


def _exclusions_doc():
    return json.loads(EXCLUSIONS.read_text(encoding="utf-8"))


def _entry(**over):
    e = {
        "reason": "measured",
        "declaredAt": "2026-10-03",
        "cost": {"provenance": "run", "source": "run 1 job 2", "scope": "function"},
    }
    e.update(over)
    return e


_MOD_COST = {
    "scope": "module",
    "provenance": "run",
    "source": "run 1 job 2",
    "generatedBytes": 562427047,
    "statsPassSec": 7556,
}


def _MOD(**over):
    e = {"reason": "a module-level fact", "declaredAt": "2026-10-03", "cost": dict(_MOD_COST)}
    e.update(over)
    return e


def _doc(exclusions=None, **over):
    d = {"schema": M.EXCLUSIONS_SCHEMA, "exclusions": exclusions if exclusions is not None else {}}
    d.update(over)
    return json.dumps(d)


# ── THE GROWTH GATE ─────────────────────────────────────────────────────────────────────────────────
# The ratchet is the committed census. It may only go UP in a commit that says why, exactly like
# `tests/test_equivalence_ledger.py`'s — and unlike that one, the bound lives in the source
# (`EXCLUSION_BOUND`), so the two must agree or the bound is decoration.
RATCHET_DECLARED = 2  # 2026-10-11: webmon.py, owner-authorized (see the census test)
RATCHET_UNMEASURED_ROWS = 4


def test_the_declared_set_is_exactly_the_committed_census():
    got = sorted(M.parse_exclusions(EXCLUSIONS.read_text(encoding="utf-8")))
    assert got == ["capture.py", "webmon.py"], (
        f"the declared exclusions changed: {got}. TWO module-level declarations are authorized and both "
        "are named — capture.py (owner 2026-10-03, bound by the traced stats pass) and webmon.py (owner "
        "2026-10-11, bound by mutant generation not finishing: `make_app` is one 1,791-line factory with "
        "57 nested handlers). A third is a policy change, not an entry; adding anything here is a "
        "deliberate edit — say why in the commit."
    )
    assert len(got) == RATCHET_DECLARED


def test_the_BOUND_equals_what_is_declared_so_the_next_one_costs_a_raise():
    """Headroom would make the bound decoration: the point is that the next exclusion is a decision."""
    assert M.EXCLUSION_BOUND == RATCHET_DECLARED, (
        f"EXCLUSION_BOUND={M.EXCLUSION_BOUND} but {RATCHET_DECLARED} are declared. The bound is not a "
        "budget to spend — raise it in the same commit that measures and declares the new function."
    )


def test_the_unmeasured_ledger_does_not_grow_silently():
    rows = json.loads(UNMEASURED.read_text(encoding="utf-8"))["rows"]
    assert len(rows) == RATCHET_UNMEASURED_ROWS, (
        f"the unmeasured ledger moved to {len(rows)} rows. Growth means the gate refused a function it "
        "had not refused before — read the new row before raising this number."
    )
    assert len({r["key"] for r in rows}) == len(rows), "duplicate keys in the unmeasured ledger"


def test_every_declared_row_in_the_ledger_is_actually_declared():
    """A `declared` row whose key is not in the exclusion file would claim a measurement nobody made."""
    declared = M.parse_exclusions(EXCLUSIONS.read_text(encoding="utf-8"))
    rows = json.loads(UNMEASURED.read_text(encoding="utf-8"))["rows"]
    bad = [r["key"] for r in rows if r["state"] == "declared" and r["key"] not in declared]
    assert not bad, f"rows marked `declared` with no entry in {M.EXCLUSIONS_FILE}: {bad}"
    for r in rows:
        assert r["state"] in ("declared", "undeclared"), f"{r['key']}: unknown state {r['state']!r}"


def test_every_declared_key_names_a_function_that_EXISTS():
    """A stale key is worse than no key: it reads as a live declaration and grants nothing, so the next
    reader believes a function is excluded when the gate has never matched it."""
    import ast

    for key in M.parse_exclusions(EXCLUSIONS.read_text(encoding="utf-8")):
        if "::" not in key:
            assert (HERE / key).is_file(), f"{key} names no module in the tree"
            continue
        mod, func = key.split("::")
        # via `module_source`, never `read_text`: a raw read of a mutatable module makes mutmut report
        # "failed to collect stats" and takes the WHOLE module to unmeasured. `test_mutation_hygiene`
        # enforces it, and it caught this file — the second time I have made this exact mistake.
        src = module_source(mod)
        names = {n.name for n in ast.walk(ast.parse(src)) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
        assert func in names, f"{key} names no function in {mod} — a stale exclusion declares nothing"


def test_the_file_names_what_RETIRES_it():
    """Property 4 of the owner's ruling: the exclusion is dated debt and must name its own end.

    ⚠️ ASSERTED STRUCTURALLY, ON PURPOSE. Naming the brief's full path here — or reading it — adds a
    REPO-ROOT read to a suite whose root reads are a pinned equality
    (`test_mutation_scratch_reuse.py::test_the_REAL_suite_has_exactly_the_root_reads_we_know_about`),
    because every root path a capture-host test so much as mentions is copied into the mutation
    scratch. That the brief EXISTS is the Node lane's job: `docs-ledger` reds a dead link and an
    unindexed brief, which is the same property enforced where the file lives.
    """
    doc = _exclusions_doc()
    retired = doc["retiredBy"]
    assert retired.startswith("briefs/") and retired.endswith("-BRIEF.md"), retired
    assert "MUTATION-SCOPED" in retired, f"{retired} is not the scoped-generation brief"
    assert doc.get("retiredWhen"), "`retiredWhen` must say what changes, not only which brief"


@pytest.mark.parametrize("path", [EXCLUSIONS, UNMEASURED])
def test_both_ledgers_are_byte_canonical(path):
    """So a hand edit and a tool write produce the same bytes and the diff stays reviewable."""
    raw = path.read_bytes()
    want = (json.dumps(json.loads(raw.decode()), indent=2, ensure_ascii=False) + "\n").encode()
    assert raw == want, f"{path.name} is not `json.dumps(indent=2, ensure_ascii=False) + newline`"


# ── parse_exclusions REFUSES ────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "text, fragment",
    [
        (json.dumps({"schema": "other", "exclusions": {}}), "not a tepna.mutation-exclusions/1"),
        (json.dumps([1, 2]), "not a tepna.mutation-exclusions/1"),
        (_doc(exclusions=None) if False else json.dumps({"schema": M.EXCLUSIONS_SCHEMA}), "must be an object"),
        (_doc({"capture.py::*": _entry()}), "may not contain a glob"),
        (_doc({"capture.py::a::b": _entry()}), "not an exact key"),
        # a BARE key is now legal — but only as a MODULE key, and only with a module-level cost
        (_doc({"capture.py": _entry()}), "module key but declares `cost.scope`"),
        (
            _doc({"capture.py::f": _entry(cost={"provenance": "run", "source": "x", "scope": "module"})}),
            "function key but declares `cost.scope`",
        ),
        (_doc({"capture.py::f": _entry(cost={"provenance": "run", "source": "x"})}), "cost.scope"),
        (_doc({"capture.py::f": _entry(cost={"provenance": "run", "source": "x", "scope": "vibes"})}), "cost.scope"),
        (_doc({"notapy": _MOD()}), "neither a `module.py::function` key nor a `module.py` module"),
        (_doc({"capture.py": _MOD(cost=dict(_MOD_COST, generatedBytes=0))}), "cost.generatedBytes"),
        (
            _doc({"capture.py": _MOD(cost={k: v for k, v in _MOD_COST.items() if k != "statsPassSec"})}),
            "cost.statsPassSec",
        ),
        (_doc({"capture.txt::f": _entry()}), "must name a `.py` module"),
        (_doc({"capture.py::": _entry()}), "must name a `.py` module"),
        (_doc({"capture.py::f": "nope"}), "must be an object"),
        (_doc({"capture.py::f": _entry(reason="")}), "missing `reason`"),
        (_doc({"capture.py::f": _entry(declaredAt=None)}), "missing `declaredAt`"),
        (_doc({"capture.py::f": _entry(cost={"provenance": "vibes", "source": "x"})}), "cost.provenance"),
        (_doc({"capture.py::f": _entry(cost="7556s")}), "cost.provenance"),
        (_doc({"capture.py::f": _entry(cost={"provenance": "run"})}), "cost.source"),
    ],
)
def test_parse_exclusions_refuses_every_shape_that_would_widen_it(text, fragment):
    with pytest.raises(ValueError, match=fragment):
        M.parse_exclusions(text)


def test_parse_exclusions_refuses_more_entries_than_the_BOUND():
    many = {f"capture.py::f{i}": _entry() for i in range(M.EXCLUSION_BOUND + 1)}
    with pytest.raises(ValueError, match="exceeds EXCLUSION_BOUND"):
        M.parse_exclusions(_doc(many))


def test_parse_exclusions_accepts_a_well_formed_entry():
    got = M.parse_exclusions(_doc({"capture.py::f": _entry()}))
    assert list(got) == ["capture.py::f"]


# ── the refusal-line decoders ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "line, want",
    [
        ("timeline.build: budget exhausted", "timeline.py::build"),
        ("timeline._stamp_ms: budget exhausted", "timeline.py::_stamp_ms"),
        # ⚠️ REGRESSION: mutmut encodes `_placed` as `x_` + `_placed` = `x__placed`, so a
        # `removeprefix("x__")` yields `placed` and names a DIFFERENT function. Caught while writing
        # this unit; `source_function_of_glob` is the one decoder and this pins the delegation.
        ("timeline.x__placed__mutmut_*: partial counts only", "timeline.py::_placed"),
        ("capture.x__cpap_stream_watch_row__mutmut_*: budget", "capture.py::_cpap_stream_watch_row"),
        # FAIL CLOSED: a method glob decodes to a BARE name that could match a module-level function.
        ("cpap_ingest.xǁGapCountersǁtotal_lost__mutmut_*: budget", ""),
        ("no separator at all", ""),
        ("   : leading colon only", ""),
        ("nodot: budget", ""),
        ("a.b.c: budget", ""),
    ],
)
def test_exclusion_key_of_decodes_or_fails_closed(line, want):
    assert M.exclusion_key_of(line) == want


def test_refused_key_returns_empty_without_a_separator():
    assert M.refused_key("timeline.build: why") == "timeline.build"
    assert M.refused_key("no separator") == ""
    assert M.refused_key("") == ""


# ── declared_exclusion_status: the safety property, both directions ─────────────────────────────────
DECL = {"capture.py::_cpap_stream_watch_row": _entry()}
REFUSED = ["capture.x__cpap_stream_watch_row__mutmut_*: the 7200s gate budget was exhausted"]


def test_a_declared_refusal_becomes_NOT_APPLICABLE():
    got = M.declared_exclusion_status("UNKNOWN", refused=REFUSED, declared=DECL, blocking=0)
    assert got is not None
    status, reason = got
    assert status == "NOT_APPLICABLE"
    assert "capture.py::_cpap_stream_watch_row" in reason
    assert "MUTATION-SCOPED-GENERATION" in reason, "the reason must name what retires the exclusion"


@pytest.mark.parametrize("status", ["FAIL", "PASS", "SHORTFALL", "UNDERPOWERED", "NOT_APPLICABLE"])
def test_it_never_rewrites_a_FAIL_or_any_settled_status(status):
    """🔴 THIS TEST USED TO LIST `NOT_RUN` AMONG THESE, AND THAT ASSERTED A DEFECT AS A CONTRACT.

    `budget_exhaustion_verdict` answers NOT_RUN when `decided == 0` and UNKNOWN only when `decided > 0`,
    so a diff whose entire scope is one declared function — the canonical case — produced NOT_RUN and
    the substitution never fired. #3238 was the first PR to exercise it and it stayed red. I had built
    and tested only the MIXED case, and this test then froze the gap: 60 passing tests, a clean mutation
    run and 100 % coverage all agreed with me.

    What belongs here is the statuses that are SETTLED — a verdict already reached about mutants that
    actually ran. FAIL above all: a declaration describes what was not measured, and may never speak
    about what was."""
    assert M.declared_exclusion_status(status, refused=REFUSED, declared=DECL, blocking=0) is None


def test_it_DOES_act_on_NOT_RUN_because_that_is_the_canonical_case():
    """The regression for the defect above. A scope of exactly one declared function decides nothing,
    so the status is NOT_RUN — and that is precisely when the declaration should speak."""
    got = M.declared_exclusion_status("NOT_RUN", refused=REFUSED, declared=DECL, blocking=0)
    assert got is not None and got[0] == "NOT_APPLICABLE"


def test_a_blocking_survivor_outranks_a_declaration_on_NOT_RUN_too():
    """Widening the status set must not widen the escape hatch."""
    assert M.declared_exclusion_status("NOT_RUN", refused=REFUSED, declared=DECL, blocking=1) is None


def test_a_BLOCKING_survivor_outranks_every_declaration():
    """The whole safety argument. A declaration describes what was NOT measured; a survivor is what WAS."""
    assert M.declared_exclusion_status("UNKNOWN", refused=REFUSED, declared=DECL, blocking=1) is None


def test_it_never_returns_PASS_under_any_input():
    for blocking in (0, 1):
        for status in M.VERDICT_STATUSES:
            got = M.declared_exclusion_status(status, refused=REFUSED, declared=DECL, blocking=blocking)
            assert got is None or got[0] == "NOT_APPLICABLE"


def test_ONE_undeclared_refusal_keeps_the_whole_run_UNKNOWN():
    refused = REFUSED + ["timeline.build: the 7200s gate budget was exhausted"]
    assert M.declared_exclusion_status("UNKNOWN", refused=refused, declared=DECL, blocking=0) is None


def test_an_UNREADABLE_refusal_line_keeps_the_run_UNKNOWN():
    """An unparsed refusal must never be matched against a declaration — a false match IS the hatch."""
    assert M.declared_exclusion_status("UNKNOWN", refused=["garbled"], declared=DECL, blocking=0) is None


def test_no_refusals_at_all_is_not_an_exclusion():
    assert M.declared_exclusion_status("UNKNOWN", refused=[], declared=DECL, blocking=0) is None


# ── the ledger rows and their merge ─────────────────────────────────────────────────────────────────
def test_unmeasured_rows_separates_declared_from_undeclared():
    rows = M.unmeasured_rows(REFUSED + ["timeline.build: budget exhausted", "garbled"], DECL, "2026-10-03T00:00:00Z")
    assert [r["key"] for r in rows] == ["capture.py::_cpap_stream_watch_row", "timeline.py::build"]
    assert [r["state"] for r in rows] == ["declared", "undeclared"]
    assert rows[0]["why"] == "the 7200s gate budget was exhausted"
    assert rows[0]["observedAt"] == "2026-10-03T00:00:00Z"


def test_unmeasured_rows_drops_a_refusal_with_no_separator():
    """`refused_key` answers "" without a `": "`, and `unmeasured_rows` FAILS CLOSED on that key: an
    unparsed refusal is never matched against a declaration. The old test asserted `rows == [] or
    rows[0]["why"]`, and the first disjunct always held, so it read nothing (Shrike 952 S1)."""
    assert M.unmeasured_rows(["timeline.build no-colon-why"], {}, "t") == []


def test_unmeasured_rows_keeps_the_whole_why_after_the_first_separator():
    rows = M.unmeasured_rows(["timeline.build: the budget ran out: after 7200s"], {}, "t")
    assert [r["why"] for r in rows] == ["the budget ran out: after 7200s"]


def test_merge_keeps_the_FIRST_observation_date_and_the_NEWEST_state():
    doc = {"rows": [{"key": "a.py::f", "state": "undeclared", "observedAt": "2026-09-28"}]}
    out = M.merge_unmeasured(doc, [{"key": "a.py::f", "state": "declared", "observedAt": "2026-10-03"}])
    assert out["rows"] == [{"key": "a.py::f", "state": "declared", "observedAt": "2026-09-28"}]
    assert out["schema"] == M.UNMEASURED_SCHEMA


def test_merge_appends_sorted_and_drops_an_unkeyed_row():
    """⚠️ The unkeyed rows sit in the MIDDLE deliberately. Kills `x_merge_unmeasured__mutmut_27`
    (`continue` -> `break`): with them last, the two are indistinguishable and a `break` silently
    drops every row after the first unkeyed one. This is the SAME defect the sibling
    `unmeasured_rows` test had — I fixed the pattern in one loop and left it in the other, which is
    why the gate found it here after the first round of kills."""
    out = M.merge_unmeasured(
        {"rows": [{"key": "b.py::f"}]},
        [{"state": "x"}, {"key": "a.py::f"}, {"key": ""}, {"key": "c.py::f"}],
    )
    assert [r["key"] for r in out["rows"]] == ["a.py::f", "b.py::f", "c.py::f"]


def test_merge_takes_a_new_key_with_no_prior_date():
    out = M.merge_unmeasured({}, [{"key": "a.py::f", "state": "undeclared"}])
    assert out["rows"] == [{"key": "a.py::f", "state": "undeclared"}]


def test_merge_takes_the_NEW_date_when_the_existing_row_carries_none():
    """An existing row with no `observedAt` has no first observation to preserve, so the incoming one
    is the only date there is — the alternative is a row that is permanently undated."""
    out = M.merge_unmeasured(
        {"rows": [{"key": "a.py::f", "state": "undeclared"}]},
        [{"key": "a.py::f", "state": "declared", "observedAt": "2026-10-03"}],
    )
    assert out["rows"] == [{"key": "a.py::f", "state": "declared", "observedAt": "2026-10-03"}]


# ── GAPS THE MUTATION GATE FOUND (19 survivors on the first real run of #3258) ─────────────────────
# Each test below exists because a mutant survived, and each names the mutant. The gate ran for the
# first time here: on the earlier attempts `stage_root_reads` clobbered the staged ledger so the clean
# pass died and NOTHING was tested — an empty survivor list that meant "not checked", not "all killed".
def test_a_head_carrying_its_own_colon_is_cut_at_it():
    """Kills `x_exclusion_key_of__mutmut_6` — `partition(":")` -> a whitespace split. Every refusal I
    had tested held no colon inside the head, so the line that strips one was never observed."""
    assert M.exclusion_key_of("timeline.build:extra: budget exhausted") == "timeline.py::build"


def test_a_head_that_STARTS_with_a_dot_has_no_module_and_is_refused():
    """Kills `x_exclusion_key_of__mutmut_41` — `not mod or not func` -> `and`. With `and`, a head like
    `.build` yields mod="" and func="build", one empty and one not, and the function returned
    `.py::build` — a key naming no module at all."""
    assert M.exclusion_key_of(".build: budget exhausted") == ""
    assert M.exclusion_key_of("timeline.: budget exhausted") == ""


def test_an_unreadable_refusal_in_the_MIDDLE_does_not_drop_the_ones_after_it():
    """Kills `x_unmeasured_rows__mutmut_5` — `continue` -> `break`. My first test put the unreadable
    line LAST, where continue and break are indistinguishable. With `break`, every refusal after the
    first unreadable one vanishes from the ledger silently — the exact loss this ledger exists to
    prevent, and invisible unless a readable row follows an unreadable one."""
    rows = M.unmeasured_rows(
        ["garbled", "timeline.build: budget exhausted", "nosep", "capture._f: budget exhausted"],
        {},
        "t",
    )
    assert [r["key"] for r in rows] == ["timeline.py::build", "capture.py::_f"]


def test_a_refusal_whose_why_contains_a_SECOND_separator_keeps_the_whole_why():
    """Kills `x_refused_key__mutmut_6` — `split(": ", 1)` -> `rsplit`. A refusal sentence readily
    carries a second `": "`, and rsplit then takes the LAST one, so the head swallows the message."""
    entry = "timeline.build: hit the budget: 7213s of 7200"
    assert M.refused_key(entry) == "timeline.build"
    assert M.unmeasured_rows([entry], {}, "t")[0]["why"] == "hit the budget: 7213s of 7200"


def test_the_why_is_cut_at_the_separator_not_at_the_first_space():
    """Kills `x_unmeasured_rows__mutmut_24` — `partition(": ")` -> a whitespace split. The two agree on
    every single-spaced message, so only an extra space after the colon distinguishes them."""
    assert M.unmeasured_rows(["timeline.build:  two spaces follow"], {}, "t")[0]["why"] == " two spaces follow"


@pytest.mark.parametrize(
    "text, must_name",
    [
        (json.dumps({"schema": "tepna.something-else/9", "exclusions": {}}), "tepna.something-else/9"),
        (json.dumps([1, 2]), "list"),
    ],
)
def test_the_schema_refusal_NAMES_what_it_actually_found(text, must_name):
    """Kills `x_parse_exclusions__mutmut_10 / _12 / _14 / _15` — all four rewrite the `schema=` detail
    inside the refusal message (`doc.get(None)`, `doc.get('SCHEMA')`, `type(None).__name__`, and an
    `and False` that forces the else branch). Asserting only the prefix left the whole diagnostic
    unobserved, and a refusal that cannot say what it found is the thing §4c warns about."""
    with pytest.raises(ValueError) as exc:
        M.parse_exclusions(text)
    assert must_name in str(exc.value)


def test_parse_returns_the_ENTRY_not_merely_the_key():
    """Kills `x_parse_exclusions__mutmut_77` — `out[key] = e` -> `out[key] = None`. Every assertion I
    had read only the KEYS, so a parser that returned the right set of keys mapped to nothing passed.
    The callers read `cost` and `reason` out of these values."""
    got = M.parse_exclusions(_doc({"capture.py::f": _entry(reason="because measured")}))
    assert got["capture.py::f"]["reason"] == "because measured"
    assert got["capture.py::f"]["cost"]["provenance"] == "run"


# ── THE MODULE-LEVEL DECLARATION (owner ruling 2026-10-03) ──────────────────────────────────────────
def test_a_MODULE_key_must_be_ONE_THE_OWNER_NAMED():
    """🔴 REWRITTEN 2026-10-11 WITH THE RULING IT ENCODES, and the old name is gone because it named a
    count. This was `test_only_ONE_module_key_may_exist`, matching "more than one MODULE key", which was
    the right fence while exactly one module-level declaration existed (`capture.py`, owner 2026-10-03).
    The owner authorized a SECOND on 2026-10-11 (`webmon.py`), and the fence is NOT "now two": a bound of
    two says *two modules are declarable* and hands the second slot to whichever module asks first —
    the general permission neither ruling gave, arriving by arithmetic instead of by decision.

    So the limit is the NAMES (`MODULE_KEYS_AUTHORIZED`). A module key for anything unnamed refuses even
    as the ONLY entry in the file, which a count could never express."""
    # a THIRD module key
    with pytest.raises(ValueError, match="no owner ruling names") as caught:
        M.parse_exclusions(_doc({"capture.py": _MOD(), "webmon.py": _MOD(), "timeline.py": _MOD()}))
    # 🔴 THE MESSAGE MUST NAME THE FENCE, which is contract and not decoration: the whole reason this
    # rule is an allowlist rather than a count is that the authorized modules are NAMED, so a refusal
    # that will not say which two they are sends the reader to the source to find out what they may do
    # — and `_named = None` (the mutant that survived the gate here) renders "the authorized set is
    # None", which is a refusal that teaches nothing.
    msg = str(caught.value)
    for named in ("capture.py", "2026-10-03", "webmon.py", "2026-10-11"):
        assert named in msg, f"the refusal must name {named!r} and its ruling date: {msg}"
    # and an unnamed one ALONE — the case a count of two would have waved through
    with pytest.raises(ValueError, match="no owner ruling names"):
        M.parse_exclusions(_doc({"timeline.py": _MOD()}))
    # both named ones together are fine, and that is the authorized set, not a coincidence
    both = M.parse_exclusions(_doc({"capture.py": _MOD(), "webmon.py": _MOD()}))
    assert sorted(both) == ["capture.py", "webmon.py"]
    assert sorted(M.MODULE_KEYS_AUTHORIZED) == ["capture.py", "webmon.py"], (
        "the allowlist IS the policy — a module added here without an owner ruling is the drift this "
        "test exists to catch: " + str(sorted(M.MODULE_KEYS_AUTHORIZED))
    )


def test_a_module_key_must_say_WHICH_PHASE_its_time_number_measures():
    """`statsPassSec` was the only accepted time field because `capture.py` is bound by the traced stats
    pass — generation finishes in under a second there. `webmon.py` fails EARLIER: mutant generation does
    not finish, so it has no stats pass at all and never will until generation completes once.

    ⚠️ FILING THE GENERATION CAP AS `statsPassSec` WOULD BE ONE PHASE'S MEASUREMENT UNDER ANOTHER'S
    NAME — real number, false field, which §∅ counts as absence (a value not measured, and "not
    measured" includes "measured about something else"). Either phase satisfies the rule; neither being
    present does not, because a cost with no time in it is an assertion."""
    gen = _MOD()
    gen["cost"] = dict(gen["cost"])
    gen["cost"].pop("statsPassSec", None)
    gen["cost"]["generationCapSec"] = 3496
    assert "webmon.py" in M.parse_exclusions(_doc({"webmon.py": gen}))
    none_at_all = _MOD()
    none_at_all["cost"] = {k: v for k, v in none_at_all["cost"].items() if k != "statsPassSec"}
    with pytest.raises(ValueError, match="has to be the measured one"):
        M.parse_exclusions(_doc({"webmon.py": none_at_all}))


def test_a_module_key_matches_the_module_and_a_function_key_never_does():
    """`declared_module` must not read a function key as a module declaration — that is exactly how a
    statement about ONE function would come to excuse 290 of them."""
    mod_only = M.parse_exclusions(_doc({"capture.py": _MOD()}))
    assert M.declared_module(mod_only, "capture.py") is not None
    assert M.declared_module(mod_only, "timeline.py") is None
    fn_only = M.parse_exclusions(_doc({"capture.py::f": _entry()}))
    assert M.declared_module(fn_only, "capture.py") is None, "a function key was read as a module-level declaration"


def test_the_committed_module_entry_carries_BOTH_measurements_and_says_it_is_module_level():
    entry = M.parse_exclusions(EXCLUSIONS.read_text(encoding="utf-8"))["capture.py"]
    cost = entry["cost"]
    assert cost["scope"] == "module"
    assert cost["statsPassSec"] >= 7556 and cost["statsPassIsLowerBound"] is True
    assert cost["generatedBytes"] == 562427047
    assert cost["workerRssBytes"] > 8 * 1024**3, "the memory measurement is the second, independent one"
    assert "MODULE-LEVEL FACT" in entry["reason"].upper(), (
        "the reason must say the cost is module-level, so no reader mistakes it for a per-function one"
    )
    assert "_cpap_stream_watch_row" in entry["reason"], "the superseded function keys' evidence is cited"


def test_the_covered_function_count_is_MEASURED_from_the_ast_not_quoted():
    """A module-level exclusion retires every function in the module, so the size of the blind spot is
    the number that matters — and it drifts. MUTATION-SCOPED-GENERATION cites 226 (2026-09-28); the
    module has grown. `count_functions` recomputes it, which is why the gate prints it per run."""
    n = M.count_functions(module_source("capture.py"))
    assert n > 226, f"count_functions says {n}; the brief's 226 is stale, which is the point"
    # 290 → 292 on 2026-10-04: E16 added `retry_rate_per_hour` and `retry_budget_alert` to capture.py
    # (#3252). ⚠️ The declaration's own `cost.moduleFunctionsAtDeclaration` is NOT moved with it — that
    # field is named for what it is, the count MEASURED when the cost was measured on 2026-10-03, and
    # rewriting it would falsify the record of what the 7556 s and 562 MB were paid on. The live count
    # is what `count_functions` recomputes and the gate prints per run; this pin is the deliberate-update
    # tripwire on it, which is exactly what caught these two.
    # 293 → 294 on 2026-10-04 (#3241): E9 adds `_solid_pending`, on top of main's 293. The pin rises
    # on each rebase because the module keeps growing under it; the declaration's
    # `moduleFunctionsAtDeclaration` does NOT, for the reason the note above gives — it records the
    # count the measured COST was paid on, and rewriting it would falsify that record. I had edited
    # it before reading that note; reverted.
    # 294 → 295 on 2026-10-04 (RING-POLL-SPLIT): `wave_poll_mode(cfg, log_warn)`, which exists as a named
    # function precisely so a test can reach the decision — an unrecognised `o2ring.wave_poll_mode` must
    # warn by name and run the proven path, because a typo in the experiment's own flag would make the
    # experiment night behave like a control and read as a refutation. `moduleFunctionsAtDeclaration`
    # stays where it is, per the note above: it records the count the measured 7556 s / 562 MB was paid
    # on, and moving it would falsify that record.
    # 295 → 298 on 2026-10-06 (the AS11 link mutex): THREE nested `_open()` closures, one each in the
    # live-stream controller's `connect`, the pairer's `connect` and the shadow's `connect_factory`. Each
    # exists so the body that actually opens the link can be handed to `as11_link_guard.hold` as a
    # callable while the surrounding closure keeps its signature — the spool path needed no fourth
    # because its connect is a single expression and goes in as a `lambda`. +3, which is the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 298 → 303 on 2026-10-10 (AS11 pairing in the documented order): `_as11_pairing_reads` (the pre-notify
    # reads), the PURE `_as11_scan_hits` and `_pair_radios` (each tested directly), and the pairer's two new
    # bleak/hciconfig edges `scan` and `radios`, closures beside its `connect` like the `_open` ones above.
    # +5, which is the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 303 → 313 on 2026-10-13 (daemon-RSS part A): the memory instruments, +10 and that is the whole
    # delta. Two resolvers and two readers for the two glibc views — `_resolve_mallinfo2` / `mallinfo2`
    # for the MAIN arena and `_resolve_malloc_info` / `malloc_info_xml` / `malloc_arenas` for every
    # arena, which `mallinfo2` cannot report at all (man mallinfo, BUGS) — the PURE `parse_malloc_info`
    # and the PURE `_kb` nested in `mem_log_line`, each a named function so a test can reach it without
    # a libc, plus `gc_counters`, `mem_snapshot` and `mem_log_line` themselves.
    # 313 → 314 on 2026-10-13 (QC-SPAWN-CHILD): `_solid_night` leaves, and `_publish_loss` plus
    # `_publish_solid` arrive in its place — the composition itself moved to `qc_child.py`, which this
    # module-level exclusion does not cover, so those three functions ARE mutated. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 314 → 315 on 2026-10-18 (spool pull after therapy): the PURE `_post_therapy_pull_due`, tested
    # directly. +1, the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 315 → 318 on 2026-10-18 (the stall sampler, O2RING-FREEZE-SURVIVAL §4 step 1): `_stall_sink` with
    # its nested `_sink` — the sink is a closure so the night resolves PER ROW, which a path captured at
    # arm time cannot do — and the `stall_sampler_watch` task itself. +3, the whole delta. The episode
    # machine and the frame rendering live in `stallsampler.py` rather than here, so they add nothing to
    # this count and are mutated under their own module. `moduleFunctionsAtDeclaration` stays where it
    # is, per the note above.
    # 318 → 320 on 2026-10-19 (the post-drop tail's drop instant): `_on_disconnect`, the callback bleak
    # calls when the peripheral goes away, and `link_down`, the predicate the pull loop reads at each
    # frame boundary. +2, the whole delta. Both are closures over one dict inside `_cpap_ble_connect`,
    # which is where the drop instant is visible and nowhere else; the counting itself lives in
    # `cpap_ingest.note_link_down_frame` and is mutated under that module.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 320 → 322 on 2026-10-19 (residue vmhwm-is-per-process): `hwm_since_last_kb`, which reads `VmHWM`
    # and resets it through `clear_refs` so each `mem:` line carries the peak since the previous one, and
    # the PURE `qc_peak_line`, tested directly. +2, the whole delta. The child's own reader lives in
    # `qc_child.py` and adds nothing here. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 322 → 323 on 2026-10-20 (residue ble-counters-not-drawn): `retry_rate_report`, the PURE collector
    # that turns the per-device backoff stamps into a windowed rate carrying its own coverage, tested
    # directly. +1, the whole delta. The line it feeds is built in `blestats.log_line` and the drawing in
    # `monitor.html`, so neither adds to this count. `moduleFunctionsAtDeclaration` stays where it is,
    # per the note above.
    # 323 → 324 on 2026-10-21 (residue polar-streams-carry-no-acquisition-evidence):
    # `_emit_polar_live_evidence`, which writes the live Polar acquisition envelope beside the stream
    # artifact it describes. It exists as a named function for the reason `_emit_oxy_live_evidence`
    # does — the teardown it is called from drives a BLE session, so the assembly is only testable
    # apart from it. +1, the whole delta: the assembler and the clock-word derivation live in
    # `acq_evidence_polar.py`, which this count does not cover.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 324 → 327 on 2026-10-21 (`handoffs/heron-device-clock-presync.md`, the pre-START clock sync):
    # the two PURE predicates the clock machinery was missing — `clock_decline_verdict`, which names WHY a
    # declined clock was declined and quotes the count of corrections that really ran, and
    # `clock_reads_reset`, the one-read firmware-default bound the reconnect rung needs — plus
    # `paid_a_pause`, the closure inside `auto_sync_clock` that replaced six copies of one pause
    # expression so a pre-START ladder can stand the pause-priced bounds down. +3, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 327 → 328 on 2026-10-25 (a Polar clock is set when the device comes up unsynced, 2026-10-24's battery
    # swap): `clock_sync_owed_on_connect`, the PURE predicate that decides if a link that just came up is
    # released before PMD START so the owed sync can run. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 328 → 329 on 2026-10-25 (residue 2026-10-21-the-solid-card-states-a-stale-night-until-the-rejudge-backlog-reaches-today):
    # `_seed_solid`, which puts the newest WRITTEN verdict on the status card at startup so the
    # never-backwards rule in `_publish_solid` has a floor. It is a named function because the poller
    # calls it once before its first sleep, and the card's six fields come from two levels of a file the
    # poller never reads otherwise. +1, the whole delta: the file read is `solid_night.newest_written`,
    # and this count does not cover that module.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 329 → 332 on 2026-10-27 (owner ruling: split `run_oxyii` so the ratchet can type it): the ring's
    # data callback leaves the closure as `_oxyii_nonlive_frame`, `_oxyii_live_frame` and the router
    # `_oxyii_on_data`. +3, the whole delta — the 567-line `on_data` stays as the two-line shim that
    # `start_notify` receives, and the context it is handed is a frozen dataclass, which this count
    # does not cover. The blind spot shrinks in SHAPE, not in size: the module is still excluded whole.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 332 → 333 on 2026-10-28 (O2RING-BOOT-RECOVERY §8, unit 121): `_oxy_rec_boot`, the file read the
    # seeded RECORDING axis needs at boot. +1, the whole delta — the decision it feeds is PURE and lives
    # in `oxy_lifecycle`, which this module-wide exclusion does not cover, so the blind spot gains one
    # file-reading function and no logic. `moduleFunctionsAtDeclaration` stays where it is, per the note
    # above.
    # 333 → 336 on 2026-10-28 (O2RING-BOOT-RECOVERY §9, unit 122): `_oxy_rec_journals` (the tail read
    # the boot and the confirmation now share), `_oxy_rec_confirm` and `_oxy_rec_confirm_pulled`. +3,
    # the whole delta — all three read files and write one journal row; the decisions they feed,
    # `boot_rec_state` and `confirm_end`, are PURE and live in `oxy_lifecycle`, which this module-wide
    # exclusion does not cover. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 336 → 334 on 2026-10-30 (row `2026-10-30-the-journal-priority-formatter-is-duplicated-in-radioclock`):
    # the FIRST fall in this list. `_PriorityFormatter.format` and `_install_logging` leave for
    # `journal_logging.py`, which `radioclock.py` imports too — it had copied the map, the formatter and the
    # installer, and nothing held the two equal. −2, which is the whole delta. A fall shrinks the blind spot
    # this pin measures, so it is updated the same deliberate way a rise is.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 334 → 336 on 2026-11-01 (the alert quiet state survives a restart): `_read_quiet_state` and
    # `_write_quiet_state`, the file a restarted poller reads back. +2, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 336 → 337 on 2026-11-01 (row `2026-11-01-the-ring-rtc-push-carries-the-absorbed-dst-shift`):
    # `device_clock_now`, the true civil clock a DEVICE RTC takes. It exists as a named function because
    # which clock the 0xC0 push reads is the whole content of the decision, and a bare expression at the
    # call site cannot be tested without re-implementing it in the test. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 337 → 339 on 2026-11-02 (the CPAP night-ended alert): `_cpap_notify`, which reads the daemon
    # notifier at call time, and `_cpap_night_ended_note`, which words the alert and logs a failed send.
    # +2, the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 339 → 340 on 2026-11-02 (board #2972, "capture started" says why): `_boot_id`, which reads the
    # kernel's boot id so the next start can tell a boot from a restart. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 340 → 341 on 2026-11-02 (row `2026-11-01-a-vanished-radio-reconnects-on-the-bluez-default`):
    # `absent_pin_action`, the NAMED answer the watchdog owes a pin that stopped resolving. It is a
    # function because the four outcomes ARE the decision, and the one that held is what a reader of
    # the journal needs at 03:00. A bare conjunction at the call site names none of them. +1, the
    # whole delta. Rebased onto the `_boot_id` rise above, so this one counts from 340.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 341 → 342 on 2026-11-02 (row `2026-11-01-an-rtc-correction-push-logs-as-a-battery-event-reset`):
    # `rtc_jump_is_our_push`, the premise the reset detector always claimed and never read. It is a
    # PURE function so the four push-record states can be tested without a radio, and so the ∅ case —
    # an absent stamp is a DISCARDED record, never a measurement of zero pushes — reads as a decision
    # rather than a truthiness test. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 342 → 343 on 2026-11-02 (row `2026-11-01-a-connect-failure-logs-as-a-300s-abandon`):
    # `_abandon_reason`, which decides whether the whole-op bound or a bound INSIDE the op fired. It is
    # a PURE function because the two abandon sites must give one answer and because the decision is
    # the measured elapsed against the bound — a comparison the two call sites cannot each own without
    # drifting apart. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 343 → 344 on 2026-11-03 (owner order, board thread 7): `_announce_solid`, the solid-night verdict
    # on ntfy and the prompt request for a non-PASS, latched per night and status. It is async because
    # it awaits the notifier; the pure parts live in alerts.py. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 344 → 345 on 2026-11-03 (the H10 firmware-default clock, 2026-11-01):
    # `clock_reads_firmware_default`, which asks whether ONE read places the device clock at its
    # firmware default. It is a PURE function because it is the discriminator two rungs consume — the
    # resync reason and the decline verdict must agree about which population a read belongs to, and a
    # predicate each of them owned would let them disagree. +1, the whole delta. Rebased onto the
    # `_announce_solid` rise above, so this one counts from 344.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 345 → 346 on 2026-11-05 (the QC report destination, decision #3178): `_report_dir`, which asks
    # which folder a night's OWN reports belong in. It is a named function so the QC poller and the CPAP
    # reconciler ask ONE question — a destination each of them computed would let them file one night's
    # summary and its CPAP field in two different folders. +1, the whole delta.
    # 346 → 347 on 2026-11-05 (owner, battery ageing alert): `_battery_health_step`, which reads the
    # state, runs `battery_health.update` off the loop, sends each due alert and latches only a
    # delivered one. It is async because it awaits the notifier; the rules live in battery_health.py.
    # +1, the whole delta. Merged onto `_report_dir` above, so this one counts from 346.
    # 347 → 348 on 2026-11-08 (owner, "Fix it" on the Verity stall loop): `stall_verdict`, which judges
    # a stall as ok, excuse or teardown. It is pure, so the 8 tests in test_capture.py judge it without a
    # link. The hold loop in run_polar acts on its answer. +1, the whole delta.
    # 348 → 349 on 2026-11-09 (owner, "Fix all things you found this morning"): `_clock_sync_landed`,
    # which records a landed sync from the ladder or the watchdog and drops the skew floor of the old
    # clock. The watchdog tests in test_clock_presync.py judge it. +1, the whole delta.
    # 349 → 350 on 2026-11-11 (OXYLIFE follows the attempt): `oxylife_writer_for`, which gives each ring
    # connect attempt the writer for the folder of its own day. The runner tests judge it. +1, the whole
    # delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 350 → 354 on 2026-11-15 (Muse S Athena native recorder, Kestrel order): `run_muse_athena` and its
    # three closures `_path`, `on_data` and `on_ctrl`. The closures hold the per-session writers, as in
    # run_polar. test_muse_athena_runner.py judges all four. +4, the whole delta.
    # 354 → 358 on 2026-11-26 (owner, a live drift badge for every device): `drift_new`, `drift_rate`,
    # `drift_record` and `drift_fields`, the per-session device-clock rate. All four are pure, and
    # test_capture_runners.py judges them without a link. +4, the whole delta.
    # 358 → 360 on 2026-11-28 (board #9602, the CPAP clock companion): `_cpap_harvest_complete`, the
    # harvest's `on_complete` consumer, and `_cpap_clock_companions`, which calls the writer and never
    # raises. test_cpap_clock_companion.py judges both. +2, the whole delta.
    # 360 → 362 on 2026-12-02 (Tern batch 32, unit R2): `_reservation_holds`, the one reservation
    # matcher, and `_hci_of`. Both are pure, and test_adapter_enumeration.py judges both. +2, the whole delta.
    # 362 → 363 on 2026-12-04 (row 2026-12-02-the-absorbed-shift-reaches-only-a-poll-cadence-sidecar):
    # `absorbed_shift_since`, which names the first capture stamp an absorbed civil shift applies to. The
    # size alone cannot place the step, because the host-clock sidecar writes one row per poll. It is pure,
    # and test_capture_clock.py judges each road, including the two re-anchors that differ on purpose. +1,
    # the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 363 → 364 on 2026-12-08 (row
    # 2026-12-07-the-non-edf-stall-residual-localises-and-the-max-is-the-memory-probe): `_arena_totals`,
    # the one body both roads of `parse_malloc_info` run. The probe slices the summary tail after the last
    # `</heap>`, and the slice answers only when it finds the root `<system type="current">`; anything else
    # goes to the same reader whole. test_daemon_mem.py judges both roads. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 364 → 366 on 2026-12-09 (row 2026-12-07-the-non-edf-loop-stall-residual-names-no-single-holder):
    # `callback_source` and `_source_clause`. asyncio's `_get_function_source` tests `inspect.isfunction`
    # ALONE, so a bound method — which proxies a perfectly good `__code__` — reads with no location at all,
    # and the box's worst holder on 2026-12-08 was a `partial` over one. The first function reads the code
    # object directly; the second renders it, or renders the reason there is none (§∅).
    # test_slow_callback_watch.py judges all five callback shapes. +2, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 366 → 367 on 2026-12-11 (PER-DEVICE-ADAPTER-PINNING-2026-08-26 §5, item 1): `resolve_adapter`,
    # the one adapter resolver. `adapter_hci` and `_resolve_cpap_adapter` stay as the two call shapes and
    # now hold no rules, so the count rises by the shared body rather than by a path. The two of them
    # disagreed about a bare `hciN` name, which is the defect one resolver removes; tests/test_adapter_pin.py
    # judges every road, including the call list of both wrappers. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 367 → 368 on 2026-12-11 (PER-DEVICE-ADAPTER-PINNING-2026-08-26 §5, items 1 and 2):
    # `device_adapter`, the adapter ONE device bonds and connects on. Per-device `adapter:` was parsed
    # only inside `instance_devices`, the withdrawn partition machinery, so the key reached no connect and
    # every device task read the process-wide `ADAPTER`. Nine sites now ask the new function instead, so
    # the count rises by the answer rather than by a site; tests/test_adapter_pin.py judges inheritance,
    # a failover repoint, an explicit pin, an unresolvable spec and the nine sites. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 368 → 373 on 2026-12-11 (PER-DEVICE-ADAPTER-PINNING-2026-08-26 §3.5 and §3.4): the two surfaces a
    # per-device pin owes. `device_adapter_pinned` answers which radio CONFIG asked for, the companion of
    # `device_adapter`'s "which one is it on now", and the pair exists because a failover moves one and
    # not the other. `device_adapter_pin_spec` names a spec that resolved to nothing, so a typo in
    # `adapters:` cannot read as a deliberate inherit. `device_bonds` holds the warning population, since
    # a device that never bonds reads unbonded forever. `publish_device_adapters` writes both facts into
    # STATUS at startup and after every failover. `warn_unbonded_pins` names a pinned device holding no
    # bond on its pinned radio, the re-bond cost §3.4 asks the daemon to say out loud.
    # tests/test_device_adapter_status.py and tests/test_monitor_radio_chip.py judge all five. +5, the
    # whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 373 → 374 on 2026-12-12 (row `2026-12-12-pmd-frame-probe-reads-the-environment-alone`):
    # `_pmd_probe_configure` re-reads the PMD frame probe's two knobs at startup, where the box config
    # is loaded. The probe read `os.environ` at import alone, so arming a one-night census cost a
    # tracked unit edit, a merge and a deploy wait, and a session owns the config file on the box. The
    # pure decision sits in `polar_pmd.probe_knobs`, which the mutation gate judges; this function sets
    # the two globals, clears the seen-counter and names the arming layer in the log.
    # tests/test_capture_runners.py judges the config layer, the environment fallback and the quiet
    # unarmed case. +1, the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note
    # above.
    # 374 → 375 on 2026-12-13 (Shrike report 853 S1): `O2PpgGrid.resume` seeds the ring's synthesized
    # PPG grid from the last row of a file a daemon restart resumes, so `sensor timestamp [ns]` carries
    # on instead of starting again near 0. tests/test_capture_runners.py judges it at the grid and
    # through two runner calls. +1, the whole delta. `moduleFunctionsAtDeclaration` stays where it is,
    # per the note above.
    # 375 → 376 on 2026-12-14 (API sweep, the four AS11 actors): `_cpap_radio_spec` reads the CPAP radio
    # from config as the configured value or None, never the literal `hci1` each actor used to default
    # to. tests/test_cpap_pair_wire.py judges it directly and through the pairing refusal. +1, the whole
    # delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 376 → 377 on 2026-12-16 (board #16266, the Muse worn verdict): `_wear_tick` in `run_muse_athena`
    # closes the Muse wear block and publishes its verdict. tests/test_muse_athena_runner.py judges it
    # through the runner. +1, the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the
    # note above.
    # 377 → 378 on 2026-12-16 (row `2026-12-16-fold-window-stalls-open-with-the-daemon-out-of-swap`):
    # `_write_status_file` writes `status.json` in a thread, because the rename on the loop thread held
    # the event loop for 520 to 707 ms inside fold window 5. tests/test_status_write_off_loop.py judges
    # it directly and through `status_loop`. +1, the whole delta. `moduleFunctionsAtDeclaration` stays
    # where it is, per the note above.
    # 378 → 379 on 2026-12-17 (board #9699, cpap-spool-caller-absence): `spool_device` gives a spool
    # ledger row the AS11 serial, or `None` where `resolve_cpap_serial` answers "UNKNOWN".
    # tests/test_cpap_spool_wire.py judges it. +1, the whole delta. `moduleFunctionsAtDeclaration`
    # stays where it is, per the note above.
    # 379 → 380 on 2026-12-19 (board #17388): `drop_clock` counts the not-worn grace from the start of a
    # link until that link has judged. tests/test_drop_clock_per_link.py judges it directly and through
    # `run_polar`. +1, the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 380 → 383 on 2026-12-19 (the moving-phase ring clock read): the PURE `oxyii_phase_due`, the helper
    # `oxyii_sleep_to` that sends the read inside a cycle's idle time, and `_send_phase`, a closure beside
    # `_rtc_sync` in `run_oxyii`. tests/test_capture_runners.py judges the first two directly and the third
    # through the runner, with 13 hand plants, because no mutation run covers this module. +3, the whole
    # delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 383 → 384 on 2026-12-20 (the ring grid stays on the host clock): `_re_estimate` leaves `O2PpgGrid`,
    # and `_measure` and `_track` arrive in its place. `tests/test_o2ring_ppg_gap.py` drives both.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 384 → 385 on 2026-12-21 (the 0x05 reply is back-timed from the previous reply): the PURE
    # `_ppg2w_stamps`, which `tests/test_ppg2w_stamps.py` drives directly and through the handler. +1, the
    # whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 385 → 386 on 2026-12-22 (a window pull waits after a therapy end, board #19406 U23): the PURE
    # `_window_pull_too_early`, which `tests/test_cpap_spool_wire.py` drives. +1, the whole delta.
    # `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 386 → 387 on 2026-12-23 (an hour that is no hour turns its own job off, board #20137): the PURE
    # `_qc_hour`, which `tests/test_capture_coverage_100.py` drives directly and through `qc_poller`. +1,
    # the whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 387 → 388 on 2026-12-23 (a lost clock read does not cost the clock set, board #21296): the closure
    # `_set_and_read` in `sync_device_time`, because two links can now run it. +1, the whole delta.
    # `tests/test_capture_runners.py` drives both. `moduleFunctionsAtDeclaration` stays where it is.
    # 388 → 391 on 2026-12-23 (the heap probe ends itself at the third capture stall, board #21406):
    # `stalled_waits`, `heap_stall_stop` and `_write_heap_report`, which `tests/test_heap_probe.py` drives
    # directly and through the probe. +3, the whole delta. `moduleFunctionsAtDeclaration` stays where it
    # is, per the note above.
    # 391 → 392 on 2026-12-24 (does the last recovery rung accept the radio in use? board #23333):
    # `usb_reset_refusal`, which `tests/test_capture_defense_gaps.py` drives with the real helper. +1, the
    # whole delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    # 392 → 394 on 2026-12-24 (an Unpair reaches the key in memory, board #23192): `_as11_forget_creds` empties
    # the dict of each running AS11 consumer, and `_note_cpap_no_key` clears each claim about a machine that
    # nothing polls. +2, which is the whole delta.
    # 394 → 395 on 2026-12-24 (a failed card read waits, board #23170): `_cpap_fail_job` puts the reason on the
    # job row and names the wait. +1, which is the whole delta.
    # 395 → 396 on 2026-12-24 (a stop by hand goes on record before and after the stop, board #24367):
    # +`_cpap_note_hand_stop`.
    # 396 → 398 on 2026-12-25: `_queue_link_event` and `_write_link_events`, the LINK rows of each connect and
    # disconnect. Both have their own tests in test_link_event_rows.py, with each fault planted by hand.
    # 398 → 400 on 2026-12-26: `_dest_blocker` and `_mirror_unconfirmed`, the question to the storage target
    # before each copy and in the retention gate. Their tests are in test_storage_target_second_pass.py.
    # 400 → 401 on 2026-12-24 (each night has its own stall cap, board #23630): `_stall_night` names the night
    # that the sampler counts by. +1, which is the whole delta.
    # 401 → 403 on 2026-12-27 (a new runner waits for the old one, board #29211): `start_in_turn` and
    # `_note_ending`. Their tests are in test_runner_in_turn.py, with faults planted by hand. +2, the whole delta.
    # 403 → 404 on 2026-12-27 (a config with no `web.host`, board #29204): `web_address`, which says so at the
    # start. Its tests are in test_web_address.py, and the call in `main()` has its own. +1, the whole delta.
    # 404 → 405 on 2026-12-24 (a failed 31-day stitch is seen, board #23726 P1): `_publish_stitch` puts the
    # stitch of a poll in the journal and in the status. +1, which is the whole delta.
    # 405 → 407 on 2026-12-25 (a free spare goes before the BlueZ default, owner, board #25469):
    # `_cpap_free_radio` names the radio and `_cpap_pin_is_gone` reads both views of the box.
    # tests/test_ble_discovery.py judges both. +2, which is the whole delta.
    # 407 → 408 on 2026-12-24 (the poller cut a manual pull, board #24204): the closure `_radio_down` in
    # `cpap_poller`, because two calls share it and `tests/test_cpap_poller.py` drives both. +1, the whole
    # delta. `moduleFunctionsAtDeclaration` stays where it is, per the note above.
    assert n == 408, f"capture.py now defines {n} functions — update the declaration's note deliberately"


def test_count_functions_counts_nested_and_methods_and_refuses_nothing():
    assert M.count_functions("def a():\n    def b():\n        pass\n") == 2
    assert M.count_functions("class C:\n    def m(self):\n        pass\n") == 1
    assert M.count_functions("async def a():\n    pass\n") == 1
    # a reporting count must never fail the gate: unparsable source is 0, not an exception
    assert M.count_functions("def (:\n") == 0
    assert M.count_functions("") == 0


def test_the_note_states_both_counts_so_the_blind_spot_is_recounted_per_run():
    note = M.module_exclusion_note("capture.py", ["_a", "_b"], 290)
    assert "2 function(s) in this diff" in note
    assert "290 in the module" in note
    assert "_a, _b" in note


def test_the_ledger_rows_for_a_declared_module_are_keyed_per_FUNCTION_and_marked_declared():
    """Moving the check to SELECTION removed the budget refusal, and `unmeasured_rows` reads that list —
    so without `declared_module_rows` the ledger would record NOTHING for the one module whose blind
    spot it exists to enumerate. Making the gate faster must not delete the record of what it stopped
    measuring (§∅: an absent row is not an absent gap)."""
    rows = M.declared_module_rows("capture.py", ["_b", "_a"], "2026-10-03T00:00:00Z")
    assert [r["key"] for r in rows] == ["capture.py::_a", "capture.py::_b"], "sorted, for a reviewable diff"
    assert {r["state"] for r in rows} == {"declared"}
    assert all("not attempted, not a verdict" in r["why"] for r in rows)
    assert all(r["observedAt"] == "2026-10-03T00:00:00Z" for r in rows)
