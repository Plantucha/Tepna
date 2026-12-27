# tepna-capture — tests/test_mutate_diff_claim_scope.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A RECORDED CLAIM BELONGS TO ONE MODULE, and a mutation key is the mutant's changed TEXT.
#
# `mutate-equivalence.json` is module-scoped: the entry sits under `nightqc.py`. The gate built its
# claim set as keys alone, so a claim filed under `nightqc.py` matched an identical-text mutant in any
# other module the diff put in scope — the corroborating re-run then ran a stranger's mutant, and its
# verdict was written against this claim. The ledger holds keys that several modules file (a bare
# `- continue | + break` is shared by construction), so the defect needs no exotic diff.
#
# The second half is the same §∅ question one level down: a second vote that died in pytest's own
# usage exit never collected a test. It did not disagree — it could not look. That is an UNCHECKED
# claim, and the uncorroborated-refutation bucket presumes a disagreement that never happened.
#
# Reported by Heron, board #10827, 2026-12-01.

import pathlib

import pytest

import mutation_diff as md
from tests._srcscan import split_segment

TOOL = pathlib.Path(__file__).resolve().parents[1] / "tools" / "mutate_diff.py"


def test_a_claim_carries_the_module_it_was_filed_under():
    pairs = md.claimed_pairs(
        [
            {"module": "nightqc.py", "key": "- continue | + break"},
            {"module": "solid_night_inputs.py", "key": "- continue | + break"},
        ]
    )
    assert pairs == {("nightqc.py", "- continue | + break"), ("solid_night_inputs.py", "- continue | + break")}


def test_an_entry_with_no_key_claims_NOTHING_rather_than_claiming_the_empty_key():
    """The seven JS entries in the ledger carry `before`/`after`/`line`/`op` and no `key` at all.
    `e.get("key", "")` put `""` in the claim set, which is an absence standing in as a value (§∅).

    The module below is a placeholder on purpose: a test that NAMES a real root file joins the
    mutation scratch's root-reads manifest (`tests/test_relevance_filter.py`)."""
    assert md.claimed_pairs([{"module": "placeholder-dsp.js", "before": "a", "after": "b"}]) == set()
    assert md.claimed_pairs([{"module": "nightqc.py", "key": ""}]) == set()
    assert md.claimed_pairs(None) == set()


def test_a_claim_filed_under_ANOTHER_module_does_not_answer_for_this_mutant():
    pairs = md.claimed_pairs([{"module": "nightqc.py", "key": "- continue | + break"}])
    assert md.claim_covers("- continue | + break", "nightqc.py", pairs) is True
    assert md.claim_covers("- continue | + break", "adapter_hci.py", pairs) is False


def test_a_mutant_whose_module_cannot_be_read_stays_in_scope_on_its_key():
    """FAILS CLOSED. An unlocatable mutant must reach the caller's loop, which buckets it as
    unlocatable; dropping it here would retire a claimed mutant unexamined."""
    pairs = md.claimed_pairs([{"module": "nightqc.py", "key": "- continue | + break"}])
    assert md.claim_covers("- continue | + break", None, pairs) is True
    assert md.claim_covers("- a | + b", None, pairs) is False


@pytest.mark.parametrize("exit_code", [4, 5])
def test_a_second_vote_that_died_in_pytests_usage_exit_says_it_could_not_look(exit_code):
    why = md.witness_could_not_look(exit_code)
    assert str(exit_code) in why and "could not look" in why


@pytest.mark.parametrize("exit_code", [0, 1, 3, 34, 36, None])
def test_a_second_vote_that_RAN_is_not_reported_as_blind(exit_code):
    """Exit 0 is a real disagreement — the mutant survived in isolation — and belongs in the
    uncorroborated bucket. Exit 1 is the corroboration itself."""
    assert md.witness_could_not_look(exit_code) == ""


def test_the_unchecked_bucket_carries_the_MEASURED_reason_and_still_takes_a_bare_set():
    entry = {"module": "nightqc.py", "key": "- continue | + break", "class": "equivalent"}
    cls = md.classify(
        [entry],
        [],
        set(),
        generated={"- continue | + break"},
        unchecked={"- continue | + break": "the corroborating re-run exited 4 before it ran a test"},
    )
    assert len(cls["claimed_unchecked"]) == 1
    assert cls["claimed_unchecked"][0]["why"] == "the corroborating re-run exited 4 before it ran a test"
    bare = md.classify([entry], [], set(), generated={"- continue | + break"}, unchecked={"- continue | + break"})
    assert len(bare["claimed_unchecked"]) == 1
    assert "no result after one isolated run" in bare["claimed_unchecked"][0]["why"]


def test_the_tool_hands_classify_the_generated_set_WITH_its_modules():
    """Reads the tool's own source. `generated` was a set of keys, so a key generated in one module
    sent an entry filed against another into `not_decided` and refused the run (#6484, board
    #10956). The classifier reads the pair. The bare set stays for the late-settle scan, which is
    already module-aware through `_work_of_mutant` and `claim_covers`."""
    src = TOOL.read_text(encoding="utf-8")
    assert "generated_pairs.add((module, k))" in src, "the generated set drops the module again"
    assert "generated=generated_pairs," in src, "classify reads the generated keys without modules again"
    assert "generated=generated_keys," not in src, "classify reads the module-less set again"


def test_a_LATE_settled_survivor_takes_the_module_its_OWN_isolated_run_ran_in():
    """Reads the tool's own source. The survivor read its module out of a map keyed on the diff
    text, which is last-write-wins, so a shared key labelled the survivor with the last module
    generated. `_mod` comes from `_work_of_mutant[_name]`, which the name makes unambiguous."""
    src = TOOL.read_text(encoding="utf-8")
    assert '"module": _mod_of_k,' in src, "the late survivor reads its module off the diff text again"
    assert "_settled_late[_k] = (_ec, _mod)" in src, "the late-settle map drops the module again"


def test_the_tool_matches_a_detected_kill_on_the_PAIR_and_never_on_the_key_alone():
    """Reads the tool's own source: the two loops live inside `main`, and the gate's suite runs the
    tool in a subprocess on purpose (see tests/test_mutate_diff_emit_scope.py)."""
    src = TOOL.read_text(encoding="utf-8")
    assert "if p[0] in _claimed_keys" not in src, "the corroboration loop matches on the key alone again"
    assert "_claimed_keys & generated_keys" in src, "the late-settle scan no longer reads the claimed keys"
    for anchor, decision in (
        ("alone to corroborate", "claims_to_corroborate("),
        ("alone to settle it", "claim_covers("),
    ):
        before = split_segment(src, anchor, 0, where="tools/mutate_diff.py")
        assert decision in before[-1200:], anchor


def test_a_blind_second_vote_is_routed_to_the_unchecked_bucket_in_the_tool():
    src = TOOL.read_text(encoding="utf-8")
    after = split_segment(src, "witness_could_not_look(_second)", 1, where="tools/mutate_diff.py")
    assert "_unchecked_after_isolation.append" in after[:400]
    # ORDER, because the `else` that follows this branch keeps the uncorroborated bucket for a second
    # vote that DID look: the first bucket after the blind test must be the unchecked one.
    assert after.index("_unchecked_after_isolation.append") < after.index("_uncorroborated.append"), (
        "a blind re-run is counted as a disagreement again"
    )
