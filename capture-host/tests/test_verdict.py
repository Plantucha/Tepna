# tepna-capture — tests/test_verdict.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`tepna.verdict/1` — the Python half of VERDICT-CONTRACT §1. Every rule that refuses the
examined-nothing shape is planted here, one per assertion: the object a machine reads must not be
able to carry a pass about nothing."""

import json
import os
import re
from pathlib import Path

import pytest

import verdict

CRIT = {"name": "x", "threshold": 1, "unit": "count", "direction": "lte"}
POP = {"checked": 3, "eligible": 4, "excluded": 1}


def _ok(**kw):
    base = dict(
        gate="g",
        status="PASS",
        population=POP,
        criterion=CRIT,
        result={"n": 0},
        evidence=["tools/x.py"],
        reason=None,
        tool="tools/x.py",
        commit="abc1234",
    )
    base.update(kw)
    return verdict.make(**base)


def test_a_well_formed_pass_round_trips_and_carries_the_provenance_fields():
    o = _ok()
    assert o["schema"] == "tepna.verdict/1" and o["scope"] == "internal"
    assert o["producedBy"] == {"tool": "tools/x.py", "commit": "abc1234"}
    assert o["at"].endswith("Z") and "T" in o["at"]
    verdict.validate(json.loads(json.dumps(o)))


@pytest.mark.parametrize(
    "kw, msg",
    [
        (dict(status="pass"), "not one of"),  # no case variants
        (dict(status="SKIPPED"), "not one of"),  # no eighth value
        (dict(population={"checked": 2, "eligible": 4, "excluded": 1}), "must equal"),  # an equality, not a floor
        (dict(population={"checked": 0, "eligible": 0, "excluded": 0}), "examined-nothing"),
        (dict(evidence=[]), "needs evidence"),
        (dict(reason="looks fine"), "reason: null"),
        (dict(result=None), "carries a result"),
        (dict(status="FAIL", reason=None), "requires a reason"),
        (dict(status="NOT_RUN", reason="absent"), "carries result: null"),  # result must be null there
        (dict(status="FAIL", reason="missed", result=None), "carries a result"),
        (dict(status="UNDERPOWERED", reason="too few"), "as numbers"),
        (dict(commit="xyz"), "hex sha"),
        (dict(criterion={"name": "x", "threshold": "1", "unit": "count", "direction": "lte"}), "finite number"),
        (dict(criterion={"name": "x", "threshold": 1, "unit": "count", "direction": "within"}), "pair"),
        (dict(result=[1]), "object of measured"),
        (dict(criterion={"name": "x", "threshold": 1, "unit": "count", "direction": "below"}), "direction"),
        (dict(criterion={"name": "x", "threshold": 1}), "criterion must hold"),
        (dict(population={"checked": True, "eligible": 1, "excluded": 0}), "non-negative integer"),
        (dict(evidence=["", "x"]), "non-empty strings"),
        (dict(gate=""), "gate must be"),
        (dict(criterion={"name": "", "threshold": 1, "unit": "count", "direction": "lte"}), "non-empty string"),
        (dict(criterion={"name": "x", "threshold": [0, "9"], "unit": "count", "direction": "within"}), "pair"),
        (dict(status="SHORTFALL", reason="tail", evidence=[]), "needs evidence"),
    ],
)
def test_every_examined_nothing_and_off_contract_shape_is_refused(kw, msg):
    with pytest.raises(ValueError, match=msg):
        _ok(**kw)


def test_a_within_criterion_takes_a_pair():
    o = _ok(criterion={"name": "x", "threshold": [0.5, 1.5], "unit": "ratio", "direction": "within"})
    assert o["criterion"]["threshold"] == [0.5, 1.5]


def test_not_run_and_not_applicable_are_distinct_values_both_with_a_reason():
    a = _ok(status="NOT_RUN", result=None, reason="input absent")
    b = _ok(status="NOT_APPLICABLE", result=None, reason="the rule does not bind here")
    assert a["status"] != b["status"]


def test_validate_refuses_a_non_utc_or_malformed_at_and_a_wrong_scope():
    o = _ok()
    o["at"] = "2026-09-21T18:40:12+02:00"
    with pytest.raises(ValueError, match="UTC"):
        verdict.validate(o)
    o = _ok()
    o["at"] = "yesterdayZ"
    with pytest.raises(ValueError):
        verdict.validate(o)
    o = _ok()
    o["scope"] = "public"
    with pytest.raises(ValueError, match="scope"):
        verdict.validate(o)
    o = _ok()
    o["producedBy"] = {"tool": "x"}
    with pytest.raises(ValueError, match="producedBy"):
        verdict.validate(o)
    o = _ok()
    o["producedBy"] = {"tool": "x", "commit": 7}
    with pytest.raises(ValueError, match="hex sha or null"):
        verdict.validate(o)
    o = _ok()
    o["producedBy"] = {"tool": "x", "commit": None}
    with pytest.raises(ValueError, match="commitReason"):
        verdict.validate(o)
    o = _ok()
    o["scope"] = "publishable"
    verdict.validate(o)  # the other legal scope
    with pytest.raises(ValueError, match="schema"):
        verdict.validate({"schema": "tepna.verdict/2"})
    o = _ok()
    o["population"] = [3, 4, 1]
    with pytest.raises(ValueError, match="population must hold"):
        verdict.validate(o)


def _with(**fields):
    """A legal object, then the named fields put over it: `make` refuses the shape before a test can see it."""
    return {**_ok(), **fields}


_FAILED = {"status": "FAIL", "reason": "missed by 2"}
_BAD_POPULATION = "population must hold {checked, eligible, excluded}"
_BAD_PRODUCER = "producedBy must be {tool, commit[, commitReason]}"


@pytest.mark.parametrize(
    "fields, message",
    [
        ({"gate": ""}, "gate must be a non-empty string"),
        ({"population": {k: v for k, v in POP.items() if k != "excluded"}}, _BAD_POPULATION),
        ({"population": None}, _BAD_POPULATION),
        ({"population": {**POP, "eligible": 5}}, "population: checked + excluded must equal eligible"),
        ({"criterion": {"name": "x"}}, "criterion must hold {name, threshold, unit, direction}"),
        (
            {"criterion": {**CRIT, "name": ""}},
            "criterion.name must be a non-empty string and criterion.unit a string",
        ),
        (
            {"criterion": {**CRIT, "direction": "within"}},
            "criterion.threshold for 'within' must be a finite [lo, hi] pair",
        ),
        ({"criterion": {**CRIT, "threshold": "1"}}, "criterion.threshold must be a finite number"),
        ({"result": [1]}, "result must be an object of measured quantities, or null"),
        ({"evidence": [""]}, "evidence must be a list of non-empty strings"),
        ({"reason": "why"}, "a PASS carries reason: null"),
        (
            {"population": {"checked": 0, "eligible": 1, "excluded": 1}},
            "a PASS over checked: 0 is the examined-nothing shape",
        ),
        ({"evidence": []}, "a PASS needs evidence"),
        ({"result": None}, "a PASS carries a result"),
        ({"status": "FAIL", "reason": 5}, "a FAIL requires a reason"),
        ({"status": "FAIL", "reason": ""}, "a FAIL requires a reason"),
        (
            {"status": "UNDERPOWERED", "reason": "too few"},
            "an UNDERPOWERED reason names the minimum and the count as numbers",
        ),
        ({"status": "NOT_RUN", "reason": "absent"}, "a NOT_RUN carries result: null"),
        ({"status": "NOT_APPLICABLE", "reason": "does not bind"}, "a NOT_APPLICABLE carries result: null"),
        ({"producedBy": {"tool": 5, "commit": "abcdef1"}}, _BAD_PRODUCER),
        ({"producedBy": {"tool": "", "commit": "abcdef1"}}, _BAD_PRODUCER),
        (
            {"producedBy": {"tool": "x", "commit": None}},
            "producedBy.commit is null without a commitReason (say why)",
        ),
        ({"producedBy": {"tool": "x", "commit": "main"}}, "producedBy.commit is a 7–40 hex sha or null"),
        ({"at": "2026-09-21T00:00:00+02:00"}, "at must be a real UTC instant, ISO-8601 with Z"),
        ({"at": "2026-09-21T10:60:00Z"}, "at must be a real UTC instant, ISO-8601 with Z"),
    ],
)
def test_each_refusal_says_which_rule_the_object_broke(fields, message):
    """The message is the only thing the refused gate gets back, so each one is held whole."""
    verdict.validate({**_ok(), **_FAILED})  # the status fields alone are legal
    with pytest.raises(ValueError) as refused:
        verdict.validate(_with(**fields))
    assert str(refused.value) == message


def test_a_verdict_made_without_a_commit_or_an_instant_takes_both_from_the_run(monkeypatch):
    monkeypatch.setattr(verdict, "commit_sha", lambda: "abcdef1")
    o = verdict.make(
        gate="g",
        status="PASS",
        population=POP,
        criterion=CRIT,
        result={"n": 0},
        evidence=["t"],
        reason=None,
        tool="t",
    )
    assert o["producedBy"] == {"tool": "t", "commit": "abcdef1"}
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", o["at"]), o["at"]


def test_unknown_names_the_exception_and_examines_nothing():
    o = verdict.unknown(gate="g", criterion=CRIT, evidence=["t"], tool="t", exc=RuntimeError("disk gone"))
    assert o["status"] == "UNKNOWN" and o["reason"] == "the gate raised RuntimeError: disk gone"
    assert o["population"] == {"checked": 0, "eligible": 0, "excluded": 0} and o["result"] is None


def test_write_is_atomic_and_validates_first(tmp_path):
    p = str(tmp_path / "V.json")
    verdict.write(p, _ok())
    assert json.load(open(p))["status"] == "PASS" and not os.path.exists(p + ".tmp")
    bad = _ok()
    bad["status"] = "MAYBE"
    with pytest.raises(ValueError):
        verdict.write(p, bad)
    assert json.load(open(p))["status"] == "PASS"  # the good file is untouched by the refused write


def test_commit_sha_is_probed_once_and_null_without_git(monkeypatch):
    calls = []
    monkeypatch.setattr(verdict, "_commit", False)
    monkeypatch.setattr(
        verdict.build_id, "probe", lambda d: calls.append(d) or {"git": None, "dirty": None, "started": 0.0}
    )
    assert verdict.commit_sha("/nowhere") is None
    assert verdict.commit_sha("/nowhere") is None and len(calls) == 1  # cached: one subprocess, ever
    o = verdict.make(
        gate="g",
        status="NOT_RUN",
        population={"checked": 0, "eligible": 0, "excluded": 0},
        criterion=CRIT,
        result=None,
        evidence=["t"],
        reason="absent",
        tool="t",
    )
    assert o["producedBy"]["commit"] is None  # null, never a placeholder
    assert o["producedBy"]["commitReason"] == verdict.NO_GIT_REASON  # and the null says why (∅)


# ── THE JS VALIDATOR IS THE CONTRACT; the Python half must agree with it ─────────────────────────────

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def js_validate(obj):
    """Run verdict.js (#2797) on an object under node. Skips when node is absent (the box has none)."""
    import shutil
    import subprocess

    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — verdict.js cannot run here")
    prog = (
        "const V=require(process.argv[1]); const o=JSON.parse(process.argv[2]);"
        "console.log(JSON.stringify(V.validate(o)));"
    )
    r = subprocess.run(
        [node, "-e", prog, os.path.join(ROOT, "verdict.js"), json.dumps(obj)],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


@pytest.mark.parametrize(
    "status, extra",
    [
        ("PASS", {}),
        ("FAIL", {"reason": "missed by 2"}),
        ("SHORTFALL", {"reason": "the tail missed"}),
        ("UNDERPOWERED", {"reason": "3 checked, minimum 10"}),
        ("NOT_RUN", {"reason": "absent", "result": None}),
        ("NOT_APPLICABLE", {"reason": "does not bind", "result": None}),
        ("UNKNOWN", {"reason": "the gate raised X"}),
    ],
)
def test_every_status_the_python_half_accepts_is_accepted_by_verdict_js(status, extra):
    o = _ok(status=status, **extra)
    v = js_validate(o)
    assert v["ok"], v["errors"]
    o2 = _ok(status=status, **extra)  # the no-checkout shape, with its reason
    o2["producedBy"] = {"tool": "t", "commit": None, "commitReason": verdict.NO_GIT_REASON}
    verdict.validate(o2)
    assert js_validate(o2)["ok"], js_validate(o2)["errors"]


def test_what_verdict_js_refuses_the_python_half_refuses_too():
    for bad in (
        {"status": "pass"},
        {"population": {"checked": 0, "eligible": 0, "excluded": 0}},
        {"evidence": []},
        {"reason": "fine"},
        {"commit": "xyz"},
    ):
        o = _ok()
        o.update(bad if "commit" not in bad else {"producedBy": {"tool": "t", "commit": "xyz"}})
        assert not js_validate(o)["ok"], bad
        with pytest.raises(ValueError):
            verdict.validate(o)


# ── withdrawing a published verdict (`2026-10-05-the-loss-audit-replaces-its-own-verdict-…`) ────────
def _published(tmp_path, obj):
    path = tmp_path / verdict_file()
    path.write_text(json.dumps(obj), encoding="utf-8")
    return str(path)


def verdict_file():
    return "A-VERDICT.json"


def _rec(tmp_path):
    return str(tmp_path / "A-VERDICT-WITHDRAWN.jsonl")


def test_a_FIRST_verdict_withdraws_nothing(tmp_path):
    """A night with no published claim has nothing to supersede, and an empty record file would be a
    withdrawal of a verdict that never existed."""
    entry = verdict.withdraw(str(tmp_path / verdict_file()), _rec(tmp_path), _ok(), reason="r")
    assert entry is None
    assert not os.path.exists(_rec(tmp_path))


def test_a_REPLACED_verdict_is_recorded_with_the_commit_from_producedBy(tmp_path):
    """🔴 `os.replace` IS ATOMIC AND LOSSY. Measured on the box 2026-10-04: six passes published over a
    night whose data had not arrived, and afterwards the night's artefacts held no evidence that any of
    the six existed. The commit is read from `producedBy`, where §🧾 puts it — a top-level read
    publishes `null` for every real verdict while passing against a synthetic dict."""
    prior = _ok(status="UNKNOWN", reason="data not in yet")
    prior["producedBy"] = {"tool": "t", "commit": "abc1234"}
    prior["at"] = "2026-10-04T19:37:00Z"
    new = _ok(status="FAIL", reason="two devices failed")
    new["producedBy"] = {"tool": "t", "commit": "def5678"}
    new["at"] = "2026-10-05T04:50:00Z"
    entry = verdict.withdraw(_published(tmp_path, prior), _rec(tmp_path), new, reason="re-judged")
    assert entry["recorded"] is True
    assert entry["withdrawn"] == {
        "status": "UNKNOWN",
        "reason": "data not in yet",
        "at": "2026-10-04T19:37:00Z",
        "commit": "abc1234",
    }
    assert entry["replaced_by"]["commit"] == "def5678" and entry["replaced_by"]["status"] == "FAIL"
    assert entry["reason"] == "re-judged" and entry["at"] == "2026-10-05T04:50:00Z"
    lines = [json.loads(ln) for ln in open(_rec(tmp_path), encoding="utf-8") if ln.strip()]
    assert len(lines) == 1 and lines[0]["withdrawn"]["status"] == "UNKNOWN"


def test_a_legacy_top_level_commit_is_the_fallback_not_the_first_read(tmp_path):
    prior = _ok(status="FAIL", reason="r")
    prior["commit"] = "0ddba11"
    prior.pop("producedBy", None)
    entry = verdict.withdraw(_published(tmp_path, prior), _rec(tmp_path), _ok(), reason="r")
    assert entry["withdrawn"]["commit"] == "0ddba11"


def test_the_record_is_APPEND_ONLY_and_keeps_the_cap(tmp_path):
    """Six passes judged 2026-10-04 before its data was in, so the cap is not one. It keeps the LAST
    `keep` records: a night that keeps being re-judged must not grow a file without bound, and the
    oldest claim is the one furthest from what the night turned out to be."""
    path = _published(tmp_path, _ok(status="FAIL", reason="r"))
    for i in range(5):
        new = _ok(status="PASS")
        new["at"] = f"2026-10-05T0{i}:00:00Z"
        verdict.withdraw(path, _rec(tmp_path), new, reason="r", keep=3)
    lines = [json.loads(ln) for ln in open(_rec(tmp_path), encoding="utf-8") if ln.strip()]
    assert [ln["at"] for ln in lines] == [
        "2026-10-05T02:00:00Z",
        "2026-10-05T03:00:00Z",
        "2026-10-05T04:00:00Z",
    ], "the cap keeps the LAST keep entries, oldest dropped"
    assert verdict.WITHDRAWN_KEEP == 32, "the default cap is the one #3292 measured against six passes"


def test_a_prior_file_that_is_not_a_verdict_OBJECT_withdraws_nothing(tmp_path):
    """Unreadable and not-an-object are not a published claim, and inventing a withdrawal for one would
    put a fabricated status into the record (§∅)."""
    p = tmp_path / verdict_file()
    for raw in ("{not json", "[1, 2]", "null"):
        p.write_text(raw, encoding="utf-8")
        assert verdict.withdraw(str(p), _rec(tmp_path), _ok(), reason="r") is None
    assert not os.path.exists(_rec(tmp_path))


def test_a_withdrawal_that_CANNOT_be_written_still_lets_the_verdict_through(tmp_path):
    """Losing the record of a superseded claim is bad; refusing to publish the true one is worse. So the
    failure is REPORTED in the return value — an unrecorded withdrawal that read as recorded would be
    the §∅ shape, an absence presented as a fact."""
    blocked = tmp_path / "blocked"
    blocked.mkdir()  # a directory cannot be opened for writing: IsADirectoryError, an OSError
    entry = verdict.withdraw(_published(tmp_path, _ok(status="FAIL", reason="r")), str(blocked), _ok(), reason="r")
    assert entry["recorded"] is False and entry["record_error"]
    assert entry["withdrawn"]["status"] == "FAIL", "the entry still says what was withdrawn"


# ── the optional `contributions` block (VERDICT-CONTRIBUTIONS-2026-10-04 §1) ────────────────────────
def _block(**kw):
    b = verdict.decomposition("n", "count", [("a", 3, None), ("b", -1, None), ("c", 0, None)])
    b.update(kw)
    return b


def test_a_decomposition_shares_the_magnitudes_and_names_the_largest():
    b = _block()
    assert b == {
        "of": "n",
        "unit": "count",
        "method": "decomposition",
        "inputs": [
            {"key": "a", "share": 0.75, "delta": 3},
            {"key": "b", "share": 0.25, "delta": -1},
            {"key": "c", "share": 0.0, "delta": 0},
        ],
        "dominant": "a",
    }
    o = _ok(contributions=b)
    assert o["contributions"] == b
    v = js_validate(o)
    assert v["ok"] and "contributions" in v["checked"], v


def test_one_input_has_no_block_and_the_key_is_then_absent():
    assert verdict.decomposition("n", "count", [("a", 3, None)]) is None
    assert verdict.decomposition("n", "count", []) is None
    assert "contributions" not in _ok()


def test_a_null_block_reads_as_absent_in_both_halves():
    o = {**_ok(), "contributions": None}
    verdict.validate(o)
    v = js_validate(o)
    assert v["ok"] and "contributions" not in v["checked"]


def test_one_unknown_input_makes_every_share_and_the_dominant_null():
    b = verdict.decomposition("n", "count", [("a", 3, None), ("b", None, "not read")])
    assert b["inputs"] == [
        {"key": "a", "share": None, "delta": 3},
        {"key": "b", "share": None, "delta": None, "reason": "not read"},
    ]
    assert b["dominant"] is None
    assert js_validate(_ok(contributions=b))["ok"]


def test_all_zero_inputs_have_no_share_because_zero_over_zero_is_not_zero():
    b = verdict.decomposition("n", "count", [("a", 0, None), ("b", 0, None)])
    assert [i["share"] for i in b["inputs"]] == [None, None] and b["dominant"] is None
    assert js_validate(_ok(contributions=b))["ok"]


def test_either_of_two_equal_largest_inputs_may_be_the_dominant_one():
    b = verdict.decomposition("n", "count", [("a", 1, None), ("b", -1, None), ("c", 0, None)])
    assert b["dominant"] == "a"
    for key, ok in (("a", True), ("b", True), ("c", False)):
        o = {**_ok(), "contributions": {**b, "dominant": key}}
        assert js_validate(o)["ok"] is ok
        if ok:
            verdict.validate(o)
        else:
            with pytest.raises(ValueError, match="largest"):
                verdict.validate(o)


def _inputs(**first):
    return [{"key": "a", "share": 0.75, "delta": 3, **first}, {"key": "b", "share": 0.25, "delta": -1}]


NULL_A = {"key": "a", "share": None, "delta": None, "reason": "not read"}
# The whole text of each refusal: a reader acts on it, so a test holds all of it and not one word.
SHAPE = "contributions must be {of, unit, method, inputs, dominant}, or absent"
OF_UNIT = "contributions.of must be a non-empty string and contributions.unit a string"
METHOD = "contributions.method 'guess' is not one of ('leave-one-out', 'analytic', 'decomposition')"
TWO = "contributions.inputs needs at least 2 inputs: one input has nothing to attribute"
TRIPLE = "every contributions input must be {key, share, delta}"
KEYS = "contributions input keys must be distinct non-empty strings"
NO_REASON = "contributions input 'a' carries delta: null with no reason"
FINITE = "contributions input 'a': delta must be a finite number, or null with a reason"
UNKNOWN_TOTAL = "contributions: an unknown or all-zero total makes every share and `dominant` null"
SHARE = "contributions input 'a': share must be |delta| / sum of |delta| (0.75)"
LARGEST = "contributions.dominant must be the key with the largest |delta|"


@pytest.mark.parametrize(
    "bad, why",
    [
        ([], SHAPE),
        ({k: v for k, v in _block().items() if k != "dominant"}, SHAPE),
        (_block(of=""), OF_UNIT),
        (_block(of=3), OF_UNIT),
        (_block(unit=None), OF_UNIT),
        (_block(method="guess"), METHOD),
        (_block(inputs="ab"), TWO),
        (_block(inputs=_inputs()[:1]), TWO),
        (_block(inputs=["a", "b"]), TRIPLE),
        (_block(inputs=[{"key": "a", "delta": 3}, _inputs()[1]]), TRIPLE),
        (_block(inputs=_inputs(key="")), KEYS),
        (_block(inputs=_inputs(key=7)), KEYS),
        (_block(inputs=_inputs(key="b")), KEYS),
        (_block(inputs=_inputs(share=None, delta=None)), NO_REASON),
        (_block(inputs=_inputs(share=None, delta=None, reason="")), NO_REASON),
        (_block(inputs=_inputs(delta="3")), FINITE),
        (_block(inputs=_inputs(delta=True)), FINITE),
        (_block(inputs=[NULL_A, _inputs()[1]], dominant=None), UNKNOWN_TOTAL),
        (_block(inputs=[NULL_A, {"key": "b", "share": None, "delta": -1}], dominant="b"), UNKNOWN_TOTAL),
        (_block(inputs=_inputs(share=0.7)), SHARE),
        (_block(inputs=_inputs(share=None)), SHARE),
        (_block(inputs=_inputs(share="0.75")), SHARE),
        (_block(inputs=_inputs(), dominant="b"), LARGEST),
        (_block(inputs=_inputs(), dominant=None), LARGEST),
    ],
)
def test_a_malformed_block_is_refused_by_both_halves(bad, why):
    o = {**_ok(), "contributions": bad}
    with pytest.raises(ValueError) as refused:
        verdict.validate(o)
    assert str(refused.value) == why
    assert not js_validate(o)["ok"], bad


def test_a_non_finite_delta_and_a_boolean_share_are_refused():
    """Not in the table above: JSON has no NaN, so `verdict.js` cannot be shown one."""
    with pytest.raises(ValueError, match="finite number"):
        verdict.validate({**_ok(), "contributions": _block(inputs=_inputs(delta=float("inf")))})
    with pytest.raises(ValueError, match="share must be"):
        verdict.validate(
            {
                **_ok(),
                "contributions": _block(
                    inputs=[{"key": "a", "share": True, "delta": 3}, {"key": "b", "share": 0.0, "delta": 0}]
                ),
            }
        )


def test_a_share_may_sit_one_tolerance_off_and_no_further():
    assert verdict.SHARE_TOL == 1e-9
    verdict.validate({**_ok(), "contributions": _block(inputs=_inputs(share=0.75 + 5e-10))})
    inside = [*_inputs(), {"key": "c", "share": 5e-10, "delta": 0}]
    verdict.validate({**_ok(), "contributions": _block(inputs=inside)})
    # Each share is inside the tolerance, and the sum is not (board #20995, cause b).
    on_the_bar = [*_inputs(share=0.75 + 7e-10), {"key": "c", "share": 7e-10, "delta": 0}]
    with pytest.raises(ValueError, match="shares sum to"):
        verdict.validate({**_ok(), "contributions": _block(inputs=on_the_bar)})
    with pytest.raises(ValueError, match="share must be"):
        verdict.validate({**_ok(), "contributions": _block(inputs=_inputs(share=0.75 + 5e-9))})


def test_a_share_exactly_one_tolerance_off_is_inside_it():
    """`verdict.js` refuses only a distance ABOVE the tolerance. A share of 1e-9 for a delta of 0 is the
    one distance that a float states exactly. The second share brings the sum back to the bar."""
    a, b = _inputs(share=0.75 - 5e-10)
    inputs = [a, b, {"key": "c", "share": verdict.SHARE_TOL, "delta": 0}]
    verdict.validate({**_ok(), "contributions": _block(inputs=inputs)})


# ── a null threshold is a stated absence, legal only where the status judges nothing ──
_NO_BAND = {"name": "x", "threshold": None, "thresholdReason": "no norm is cited", "unit": "count", "direction": "lte"}


@pytest.mark.parametrize("direction", ["lte", "within"])
@pytest.mark.parametrize("status", ["UNKNOWN", "NOT_RUN", "NOT_APPLICABLE"])
def test_a_null_threshold_with_a_reason_is_legal_where_nothing_is_judged(status, direction):
    crit = {**_NO_BAND, "direction": direction}
    o = _ok(status=status, reason="no band was pre-stated", result=None, criterion=crit)
    assert o["criterion"] == crit


def test_the_bandless_statuses_are_the_ones_of_the_js_contract():
    js = (Path(__file__).resolve().parents[2] / "verdict.js").read_text(encoding="utf-8")
    listed = re.search(r"var BANDLESS_STATUSES = \[([^\]]*)\];", js)
    assert listed, "verdict.js no longer states BANDLESS_STATUSES on one line"
    assert tuple(re.findall(r"'(\w+)'", listed[1])) == verdict.BANDLESS_STATUSES


@pytest.mark.parametrize("why", [None, "", "  ", 3])
def test_a_null_threshold_owes_its_reason(why):
    with pytest.raises(ValueError) as e:
        _ok(status="UNKNOWN", reason="r", criterion={**_NO_BAND, "thresholdReason": why})
    assert str(e.value) == "a null criterion.threshold must carry a non-empty criterion.thresholdReason"


def test_an_absent_threshold_reason_is_refused():
    crit = {k: v for k, v in _NO_BAND.items() if k != "thresholdReason"}
    with pytest.raises(ValueError, match="must carry a non-empty criterion.thresholdReason"):
        _ok(status="UNKNOWN", reason="r", criterion=crit)


@pytest.mark.parametrize("status, threshold", [("FAIL", None), ("UNKNOWN", 1)])
def test_a_threshold_reason_is_refused_beside_a_number_or_a_decided_status(status, threshold):
    with pytest.raises(ValueError) as e:
        _ok(status=status, reason="r", criterion={**_NO_BAND, "threshold": threshold})
    assert str(e.value) == (
        "criterion.thresholdReason explains a null threshold under ('UNKNOWN', 'NOT_RUN', 'NOT_APPLICABLE') only"
    )


def test_a_null_threshold_under_a_decided_status_is_no_number():
    with pytest.raises(ValueError, match="^criterion.threshold must be a finite number$"):
        _ok(status="FAIL", reason="r", criterion={**CRIT, "threshold": None})


# ── a number JSON cannot carry ───────────────────────────────────────────────────────────────────────

NON_FINITE = [float("nan"), float("inf"), float("-inf")]


@pytest.mark.parametrize("x", NON_FINITE)
def test_a_threshold_that_is_not_finite_is_refused(x):
    with pytest.raises(ValueError, match="^criterion.threshold must be a finite number$"):
        _ok(criterion={**CRIT, "threshold": x})
    for pair in ([x, 1], [0, x]):
        with pytest.raises(ValueError, match="'within' must be a finite"):
            _ok(criterion={**CRIT, "direction": "within", "threshold": pair})


@pytest.mark.parametrize("x", NON_FINITE)
def test_a_result_names_the_place_of_a_number_that_is_not_finite(x):
    for result, at in [
        ({"n": x}, "result.n"),
        ({"n": 1, "by": {"a": 0.5, "b": x}}, "result.by.b"),
        ({"rows": [1, {"v": x}]}, "result.rows.1.v"),
        ({"span": (0.0, x)}, "result.span.1"),
    ]:
        with pytest.raises(ValueError, match=f"^{re.escape(at)} is not a finite number"):
            _ok(result=result)


def test_a_finite_or_null_result_passes_at_every_depth():
    o = _ok(result={"n": None, "by": {"a": 0.5, "s": "NaN", "t": True}, "rows": [1, [2.5, None]]})
    assert json.loads(json.dumps(o, allow_nan=False)) == o


# ── reads 31 and 32 (#23724) · W1 and W2 ────────────────────────────────────────────────────────────
def _six_lines(tmp_path):
    """A record of six withdrawals, as bytes, and the path of a published verdict to withdraw."""
    path = _published(tmp_path, _ok(status="FAIL", reason="r"))
    for i in range(6):
        new = _ok(status="PASS")
        new["at"] = f"2026-10-05T0{i}:00:00Z"
        assert verdict.withdraw(path, _rec(tmp_path), new, reason="r")["recorded"] is True
    return path, Path(_rec(tmp_path)).read_bytes()


def test_a_withdrawal_that_cannot_be_written_keeps_each_earlier_line_of_the_record(tmp_path):
    """W1. The record was opened with mode `w`, so a write error left 0 of 6 lines."""
    path, before = _six_lines(tmp_path)
    assert before.count(b"\n") == 6
    os.mkdir(_rec(tmp_path) + ".tmp")  # the temporary file cannot be opened: IsADirectoryError
    entry = verdict.withdraw(path, _rec(tmp_path), _ok(), reason="r")
    assert entry["recorded"] is False and "Is a directory" in entry["record_error"]
    assert Path(_rec(tmp_path)).read_bytes() == before


def test_a_write_that_fails_part_way_keeps_the_record_and_removes_the_temporary_file(tmp_path, monkeypatch):
    path, before = _six_lines(tmp_path)
    real = open

    class Full:
        def __init__(self, fh):
            self.fh = fh

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.fh.close()

        def writelines(self, lines):
            self.fh.write(lines[0])
            raise OSError(28, "No space left on device")

    def fake(file, mode="r", *a, **kw):
        fh = real(file, mode, *a, **kw)
        return Full(fh) if str(file).endswith(".tmp") else fh

    monkeypatch.setattr("builtins.open", fake)
    entry = verdict.withdraw(path, _rec(tmp_path), _ok(), reason="r")
    monkeypatch.undo()
    assert entry["recorded"] is False and "No space left" in entry["record_error"]
    assert Path(_rec(tmp_path)).read_bytes() == before
    assert not os.path.exists(_rec(tmp_path) + ".tmp")


def test_a_replace_that_fails_keeps_the_record_and_removes_the_temporary_file(tmp_path, monkeypatch):
    path, before = _six_lines(tmp_path)

    def refuse(src, dst):
        raise OSError(30, "Read-only file system")

    monkeypatch.setattr(verdict.os, "replace", refuse)
    entry = verdict.withdraw(path, _rec(tmp_path), _ok(), reason="r")
    assert entry["recorded"] is False and "Read-only" in entry["record_error"]
    assert Path(_rec(tmp_path)).read_bytes() == before
    assert not os.path.exists(_rec(tmp_path) + ".tmp")


def test_the_record_is_read_as_bytes_and_only_the_temporary_file_is_opened_for_writing(tmp_path, monkeypatch):
    path, before = _six_lines(tmp_path)
    real, seen = open, []

    def spy(file, mode="r", *a, **kw):
        seen.append((os.path.basename(str(file)), mode))
        return real(file, mode, *a, **kw)

    monkeypatch.setattr("builtins.open", spy)
    entry = verdict.withdraw(path, _rec(tmp_path), _ok(), reason="r")
    monkeypatch.undo()
    assert entry["recorded"] is True
    assert seen == [
        ("A-VERDICT.json", "r"),
        ("A-VERDICT-WITHDRAWN.jsonl", "rb"),
        ("A-VERDICT-WITHDRAWN.jsonl.tmp", "wb"),
    ]
    after = Path(_rec(tmp_path)).read_bytes()
    assert after.startswith(before) and after.count(b"\n") == 7
    assert not os.path.exists(_rec(tmp_path) + ".tmp")


def test_a_record_with_a_byte_that_is_not_utf8_keeps_that_line_and_takes_the_new_entry(tmp_path):
    """W2. `UnicodeDecodeError` is not an `OSError`, so `withdraw` raised and the verdict was not written."""
    path = _published(tmp_path, _ok(status="FAIL", reason="r"))
    Path(_rec(tmp_path)).write_bytes(b'{"at": "\xff\xfe"}\n{"at": "good"}\n')
    new = _ok(status="PASS")
    new["at"] = "2026-10-05T04:50:00Z"
    entry = verdict.withdraw(path, _rec(tmp_path), new, reason="r")
    assert entry["recorded"] is True
    lines = Path(_rec(tmp_path)).read_bytes().split(b"\n")
    assert lines[:2] == [b'{"at": "\xff\xfe"}', b'{"at": "good"}'] and lines[3:] == [b""]
    assert json.loads(lines[2])["at"] == "2026-10-05T04:50:00Z"


def test_a_torn_last_line_and_a_crlf_line_each_end_in_one_newline_and_a_blank_line_goes(tmp_path):
    path = _published(tmp_path, _ok(status="FAIL", reason="r"))
    Path(_rec(tmp_path)).write_bytes(b'{"a": 1}\r\n \n\n{"torn')
    assert verdict.withdraw(path, _rec(tmp_path), _ok(), reason="r")["recorded"] is True
    lines = Path(_rec(tmp_path)).read_bytes().split(b"\n")
    assert lines[:2] == [b'{"a": 1}', b'{"torn'] and len(lines) == 4 and lines[3] == b""
    assert json.loads(lines[2])["reason"] == "r"


@pytest.mark.parametrize("produced", ["a tool name", ["t", "abc1234"], 7])
def test_a_producedBy_that_is_not_an_object_holds_no_commit_and_does_not_raise(tmp_path, produced):
    prior = _ok(status="FAIL", reason="r")
    prior["producedBy"] = produced
    new = _ok(status="PASS")
    new["producedBy"] = produced
    new["commit"] = "0ddba11"
    entry = verdict.withdraw(_published(tmp_path, prior), _rec(tmp_path), new, reason="r")
    assert entry["recorded"] is True
    assert entry["withdrawn"]["commit"] is None, "no commit was read, so none is stated"
    assert entry["replaced_by"]["commit"] == "0ddba11", "the top-level commit stays the fallback"


def test_an_absent_temporary_file_is_removed_quietly(tmp_path):
    verdict._remove_quietly(str(tmp_path / "absent.tmp"))
    there = tmp_path / "there.tmp"
    there.write_bytes(b"x")
    verdict._remove_quietly(str(there))
    assert not there.exists()


def test_an_earlier_line_keeps_the_spaces_and_the_tab_before_its_newline(tmp_path):
    """Only the line end is replaced. The function judges no earlier line, so each other byte of
    the line stays, a space or a tab at its end included."""
    path = _published(tmp_path, _ok(status="FAIL", reason="r"))
    Path(_rec(tmp_path)).write_bytes(b'{"a": 1} \t\r\n{"b": 2}  \n')
    assert verdict.withdraw(path, _rec(tmp_path), _ok(), reason="r")["recorded"] is True
    lines = Path(_rec(tmp_path)).read_bytes().split(b"\n")
    assert lines[:2] == [b'{"a": 1} \t', b'{"b": 2}  ']
    assert len(lines) == 4 and lines[3] == b""
