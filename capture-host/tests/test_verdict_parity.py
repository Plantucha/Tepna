# tepna-capture — tests/test_verdict_parity.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One list of made-up `tepna.verdict/1` objects holds `verdict.py` and `verdict.js` to the same answer.

`verdict.js` got four rules on 2026-12-23 that this module did not have, and no test could see it: each
validator had its own cases (board #20915, #20933). The list is `tests/vectors/verdict-cases.json`. This
file reads it for `verdict.py`, and `tests/verdict-parity-tests.mjs` in the repo root reads it for
`verdict.js`. Each case states `ok`, the one answer for the two. The list has no form for a case where
the two differ (Tern, board #21000): such a case is a defect in one validator."""

import copy
import json
import math
from pathlib import Path

import pytest

import verdict

DOC = json.loads((Path(__file__).parent / "vectors" / "verdict-cases.json").read_text(encoding="utf-8"))
CASES = DOC["cases"]


def build(case: dict):
    """The object of one case: its base, then each `set`, then each `drop`."""
    if "obj" in case:
        return case["obj"]
    obj = copy.deepcopy(DOC["bases"][case["base"]])

    def walk(path):
        *head, last = path.split(".")
        at = obj
        for key in head:
            at = at[key]
        return at, last

    for path, value in case.get("set", {}).items():
        at, key = walk(path)
        at[key] = value
    for path in case.get("drop", []):
        at, key = walk(path)
        del at[key]
    return obj


def answer(obj) -> tuple[bool, str]:
    """(valid, message). An error that is no ValueError is a fault of the validator, so it goes up."""
    try:
        verdict.validate(obj)
    except ValueError as exc:
        return False, str(exc)
    return True, ""


def _case(name: str) -> dict:
    (found,) = [c for c in CASES if c["name"] == name]
    return found


def test_the_list_has_its_floor_and_each_case_has_its_own_name():
    names = [c["name"] for c in CASES]
    assert len(names) >= 100 and len(set(names)) == len(names)


def test_each_case_states_one_answer_for_the_two_validators():
    for c in CASES:
        assert isinstance(c["ok"], bool) and set(c) <= {"name", "base", "set", "drop", "obj", "ok"}, c["name"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_verdict_py_gives_the_answer_that_the_list_states(case):
    valid, why = answer(build(case))
    assert valid is case["ok"], why or "verdict.py took an object that the list refuses"


def test_the_list_refuses_and_accepts_enough_to_hold_something():
    refused = sum(1 for c in CASES if not answer(build(c))[0])
    assert refused >= 60 and len(CASES) - refused >= 30


# The message of each rule that came from `verdict.js`. A rule that refuses for a different cause than
# the one its case names passes the answer test above, and this table is what sees it.
MESSAGES = {
    "a gate of blanks": "gate must be a non-empty string",
    "a verdict field that holds a status": "'verdict': 'PASS' is a second status — `status` is the only field that decides",
    "an Outcome field that holds a status in lower case": "'Outcome': 'fail' is a second status — `status` is the only field that decides",
    "a state field that holds a status between blanks": "'state': ' PASS ' is a second status — `status` is the only field that decides",
    "a Status field beside status": "'Status': 'PASS' is a second status — `status` is the only field that decides",
    "an overall field that holds UNKNOWN": "'overall': 'UNKNOWN' is a second status — `status` is the only field that decides",
    "a result_status field that holds FAIL": "'result_status': 'FAIL' is a second status — `status` is the only field that decides",
    "a criterion name of blanks": "criterion.name must be a non-empty string and criterion.unit a string",
    "a within pair with the low limit above the high limit": (
        "criterion.threshold for 'within' has its low limit 6 above its high limit 5, so no value can meet it"
    ),
    "a within pair that holds a string": "criterion.threshold for 'within' must be a finite [lo, hi] pair",
    "a null threshold with a reason of blanks": "a null criterion.threshold must carry a non-empty criterion.thresholdReason",
    "a PASS with an empty result": "a PASS carries an empty result — it names no measured quantity",
    "a FAIL with an empty result": "a FAIL carries an empty result — it names no measured quantity",
    "a SHORTFALL with an empty result": "a SHORTFALL carries an empty result — it names no measured quantity",
    "a FAIL with a reason of blanks": "a FAIL requires a reason",
    "an UNDERPOWERED reason whose only digit is not ASCII": "an UNDERPOWERED reason names the minimum and the count as numbers",
    "a PASS above an lte limit": "a PASS contradicts its own criterion: result.x is 2, and the rule is lte 1",
    "a PASS below a gte limit": "a PASS contradicts its own criterion: result.x is 0, and the rule is gte 1",
    "a PASS that is not equal under eq": "a PASS contradicts its own criterion: result.x is 0, and the rule is eq 1",
    "a PASS above a within pair": "a PASS contradicts its own criterion: result.x is 6, and the rule is within [0, 5]",
    "a PASS below a within pair": "a PASS contradicts its own criterion: result.x is -1, and the rule is within [0, 5]",
    "a PASS whose judged value is a string": "a PASS holds '0' at result.x — the judged quantity must be a finite number",
    "a PASS whose judged value is null": "a PASS holds None at result.x — the judged quantity must be a finite number",
    "a PASS whose judged value is a boolean": "a PASS holds True at result.x — the judged quantity must be a finite number",
    "an evidence entry of blanks": "evidence must be a list of non-empty strings",
    "a tool of blanks": "producedBy must be {tool, commit[, commitReason]}",
    "a threshold above the float range": "criterion.threshold must be a finite number",
    "a within pair with a limit above the float range": "criterion.threshold for 'within' must be a finite [lo, hi] pair",
    "a judged value above the float range": f"a PASS holds {10**400} at result.x — the judged quantity must be a finite number",
    "a delta above the float range": "contributions input 'a': delta must be a finite number, or null with a reason",
    "a share above the float range": "contributions input 'a': share must be |delta| / sum of |delta| (0.75)",
    "a population count above the float range": "population.checked must be a non-negative integer",
    "a population count of 1.5": "population.excluded must be a non-negative integer",
    "a negative population count written as a float": "population.excluded must be a non-negative integer",
    "each share inside the tolerance and the sum outside it": (
        f"contributions shares sum to {0.0 + 0.7500000007 + 0.2500000007}, not 1 ± 1e-09"
    ),
    "a second status behind a byte order mark": (
        f"'verdict': {chr(0xFEFF) + 'PASS'!r} is a second status — `status` is the only field that decides"
    ),
    "a gate that is one byte order mark": "gate must be a non-empty string",
    "a gate that is one no-break space": "gate must be a non-empty string",
    "a commit with a newline after it": "producedBy.commit is a 7–40 hex sha or null",
    "a null commit with a reason of blanks": "producedBy.commit is null without a commitReason (say why)",
    "no at": "at must be a real UTC instant, ISO-8601 with Z",
    "an at with no Z": "at must be a real UTC instant, ISO-8601 with Z",
    "an at in month 99": "at must be a real UTC instant, ISO-8601 with Z",
    "an at on 30 February": "at must be a real UTC instant, ISO-8601 with Z",
    "an at on 29 February of a common year": "at must be a real UTC instant, ISO-8601 with Z",
    "an at at hour 24": "at must be a real UTC instant, ISO-8601 with Z",
    "an at at second 60": "at must be a real UTC instant, ISO-8601 with Z",
    "an at with a blank in place of the T": "at must be a real UTC instant, ISO-8601 with Z",
    "an at that is a date and a Z": "at must be a real UTC instant, ISO-8601 with Z",
    "an at in the basic format": "at must be a real UTC instant, ISO-8601 with Z",
    "an at with no seconds": "at must be a real UTC instant, ISO-8601 with Z",
    "an at with a newline after it": "at must be a real UTC instant, ISO-8601 with Z",
    "an at with digits that are not ASCII": "at must be a real UTC instant, ISO-8601 with Z",
    "an at that is a number": "at must be a real UTC instant, ISO-8601 with Z",
    "an at in year 0000": "at must be a real UTC instant, ISO-8601 with Z",
    "an of that is blanks": "contributions.of must be a non-empty string and contributions.unit a string",
    "an unknown delta with a reason of blanks": "contributions input 'b' carries delta: null with no reason",
}


@pytest.mark.parametrize("name", sorted(MESSAGES))
def test_a_rule_from_verdict_js_refuses_for_its_own_cause(name):
    assert answer(build(_case(name))) == (False, MESSAGES[name])


# ── legs that JSON cannot hold: a number that is not finite, and a key that is no string ──
def _pass(**criterion):
    obj = copy.deepcopy(DOC["bases"]["pass"])
    obj["criterion"].update(criterion)
    return obj


@pytest.mark.parametrize("bad", [math.inf, -math.inf, math.nan])
def test_a_threshold_that_is_not_finite_is_no_threshold(bad):
    assert answer(_pass(threshold=bad)) == (False, "criterion.threshold must be a finite number")
    assert answer(_pass(direction="within", threshold=[0, bad])) == (
        False,
        "criterion.threshold for 'within' must be a finite [lo, hi] pair",
    )


@pytest.mark.parametrize("bad", [math.inf, math.nan])
def test_a_pass_whose_judged_value_is_not_finite_is_refused(bad):
    obj = _pass()
    obj["result"]["x"] = bad
    assert answer(obj) == (False, "result.x is not a finite number: an unmeasured quantity is null, with its reason")


def test_a_key_that_is_no_string_is_not_read_as_a_second_status():
    obj = _pass()
    obj[7] = "PASS"
    assert answer(obj) == (True, "")
