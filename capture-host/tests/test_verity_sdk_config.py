# tepna-capture — tests/test_verity_sdk_config.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The decisions behind the one-night Verity SDK trial: which block, which keys, what moved.

THE DEFECT UNDER TEST. The trial writes two keys into the live config, and the operator reads a diff
to decide whether to run it. Three things can be silently wrong: the edit can land on the wrong
device block, it can move a third value the diff does not make obvious, and the rate can read 176
while the capture runs at 55. The proof `only_two_keys_moved` is the one that must not report success
about something it never examined, so its negative controls are here: a third moved value, a parsed
file with no Verity device, and a file with two of them.

A refusal is a `Refusal`, never an exit, so every refusal below is asserted on its reason text.
"""

from __future__ import annotations

import copy
import importlib.util
import os
import re
import stat
import sys

import polar_pmd as pmd
import pytest
import verity_sdk_config as VT
import yaml

LOAD = yaml.safe_load

BASE = """root: /data/tepna
devices:
  - name: VERITY-01
    address: AA:BB:CC:DD:EE:FF
    streams: [ppg, acc, ppi, hr]
    rates:
      ppg: 55
      acc: 52
  - name: H10-01
    address: 11:22:33:44:55:66
    streams: [ecg, acc]
pull:
  enabled: true
"""


def lines(text: str) -> list[str]:
    return text.splitlines(keepends=True)


# ── redaction and the small readers ────────────────────────────────────────────────────────────────


def test_a_mac_never_reaches_the_output():
    assert VT.redact("address: AA:BB:CC:DD:EE:FF") == "address: <MAC>"
    assert VT.redact("no address here") == "no address here"


def test_value_of_takes_the_text_after_the_first_colon():
    assert VT.value_of("    address: AA:BB:CC:DD:EE:FF\n") == "AA:BB:CC:DD:EE:FF"


def test_a_value_is_read_past_its_measured_comment():
    """The live config documents findings on these very lines, so a comment is not part of a value."""
    assert VT.value_of("      ppg: 55        # the device offers 55 only without SDK mode\n") == "55"
    assert VT.value_of("root: /srv/tepna  # the capture root\n") == "/srv/tepna"
    assert VT.split_comment("ppg: 55") == ("ppg: 55", "")
    assert VT.comment_of("      ppg: 55   # measured\n") == "   # measured"
    assert VT.comment_of("      ppg: 55\n") == ""


def test_a_rewritten_line_carries_its_comment_forward():
    """A text edit exists to keep the comments a YAML dump would drop, including on the edited line."""
    text = (
        "devices:\n  - name: VERITY-01\n    sdk_mode: false  # off since 2026-09-22\n"
        "    rates:\n      ppg: 55   # the device offers 55 only without SDK mode\n"
    )
    out, notes = VT.edit(lines(text), 176)
    assert notes == ["sdk_mode: false -> true", "rates.ppg: 55 -> 176"]
    assert out[2] == "    sdk_mode: true  # off since 2026-09-22\n"
    assert out[4] == "      ppg: 176   # the device offers 55 only without SDK mode\n"


def test_indent_of_counts_the_leading_spaces():
    assert VT.indent_of("    ppg: 55\n") == 4
    assert VT.indent_of("ppg: 55\n") == 0


def test_key_line_returns_the_index_or_the_absence():
    ls = lines(BASE)
    assert VT.value_of(ls[VT.key_line(ls, 0, len(ls), "root")]) == "/data/tepna"
    assert VT.key_line(ls, 0, len(ls), "sdk_mode") is None


def test_config_root_answers_NONE_when_the_config_NAMES_NO_ROOT():
    """§∅. It answered `/` here, and the trial's free-space line stat'd that path and printed the
    number as the capture root's headroom. A default that reads like a measurement sent an operator
    a figure about the wrong filesystem before the 176 Hz trial."""
    assert VT.config_root(lines(BASE)) == "/data/tepna"
    assert VT.config_root(lines("devices: []\n")) is None


# ── the block scan ────────────────────────────────────────────────────────────────────────────────


def test_device_blocks_names_both_items_and_ends_the_list_at_the_next_top_level_key():
    blocks = VT.device_blocks(lines(BASE))
    assert [b[2] for b in blocks] == ["VERITY-01", "H10-01"]
    lo, hi, _ = blocks[1]
    assert "".join(lines(BASE)[lo:hi]).endswith("streams: [ecg, acc]\n")


def test_a_device_list_that_runs_to_the_end_of_the_file_still_closes():
    text = "devices:\n  - name: VERITY-01\n    rates:\n      ppg: 55\n"
    blocks = VT.device_blocks(lines(text))
    assert blocks == [(1, 4, "VERITY-01")]


def test_an_empty_device_list_ends_with_no_block_open():
    assert VT.device_blocks(lines("devices:\n\npull:\n  enabled: true\n")) == []


def test_find_verity_refuses_an_absent_and_a_duplicated_block():
    with pytest.raises(VT.Refusal, match="no device block"):
        VT.find_verity(lines("devices:\n  - name: H10-01\n    streams: [ecg]\n"))
    twice = "devices:\n  - name: VERITY-01\n    streams: [ppg]\n  - name: verity-02\n    streams: [ppg]\n"
    with pytest.raises(VT.Refusal, match="2 Verity device blocks"):
        VT.find_verity(lines(twice))


def test_find_verity_returns_the_one_block_it_found():
    lo, hi, name = VT.find_verity(lines(BASE))
    assert name == "VERITY-01"
    assert lines(BASE)[lo].strip() == "- name: VERITY-01"
    assert lines(BASE)[hi].strip() == "- name: H10-01"


def test_rates_span_covers_the_nested_keys_and_a_blank_line():
    text = BASE.replace("      ppg: 55\n", "      ppg: 55\n\n")
    ls = lines(text)
    lo, hi, _ = VT.find_verity(ls)
    r0, r1 = VT.rates_span(ls, lo, hi)
    assert ls[r0].strip() == "rates:"
    assert "".join(ls[r0:r1]).count("acc: 52") == 1


def test_rates_span_reads_an_absent_key_as_absent_not_as_an_empty_span():
    ls = lines("devices:\n  - name: VERITY-01\n    streams: [ppg]\n")
    lo, hi, _ = VT.find_verity(ls)
    assert VT.rates_span(ls, lo, hi) is None


def test_rates_span_stops_at_the_end_of_the_block():
    ls = lines("devices:\n  - name: VERITY-01\n    rates:\n      ppg: 55\n")
    lo, hi, _ = VT.find_verity(ls)
    assert VT.rates_span(ls, lo, hi) == (2, 4)


def test_body_indent_refuses_a_block_with_no_body_keys():
    ls = lines("devices:\n  - name: VERITY-01\n")
    lo, hi, _ = VT.find_verity(ls)
    with pytest.raises(VT.Refusal, match="no body keys"):
        VT.body_indent_of(ls, lo, hi)


# ── the edit ──────────────────────────────────────────────────────────────────────────────────────


def test_the_edit_inserts_sdk_mode_before_streams_and_moves_the_rate():
    out, notes = VT.edit(lines(BASE), 176)
    assert notes == ["sdk_mode: ABSENT -> true (inserted)", "rates.ppg: 55 -> 176"]
    text = "".join(out)
    assert "    sdk_mode: true\n" in text
    assert text.index("address: AA") < text.index("sdk_mode") < text.index("streams: [ppg")
    assert "      ppg: 176\n" in text
    assert "      acc: 52\n" in text  # the sibling rate never moves
    assert yaml.safe_load(text)["devices"][1]["name"] == "H10-01"


def test_the_new_key_stands_directly_above_streams_and_not_below_address():
    text = BASE.replace("    streams: [ppg", "    enabled: true\n    streams: [ppg")
    out, _ = VT.edit(lines(text), 176)
    at = next(i for i, x in enumerate(out) if "streams: [ppg" in x)
    assert out[at - 2 : at] == ["    enabled: true\n", "    sdk_mode: true\n"]


def test_the_edit_anchors_on_address_when_streams_is_absent():
    text = "devices:\n  - name: VERITY-01\n    address: AA:BB:CC:DD:EE:FF\n    rates:\n      ppg: 55\n"
    out, _ = VT.edit(lines(text), 176)
    assert out[3] == "    sdk_mode: true\n"


def test_the_edit_anchors_on_the_item_line_when_neither_key_is_present():
    out, _ = VT.edit(lines("devices:\n  - name: VERITY-01\n    rates:\n      ppg: 55\n"), 176)
    assert out[2] == "    sdk_mode: true\n"


def test_an_already_true_sdk_mode_and_an_already_set_rate_are_reported_unchanged():
    text = BASE.replace("    streams: [ppg", "    sdk_mode: true\n    streams: [ppg").replace("ppg: 55", "ppg: 176")
    out, notes = VT.edit(lines(text), 176)
    assert notes == ["sdk_mode: already true (unchanged)", "rates.ppg: already 176 (unchanged)"]
    assert out == lines(text)


def test_a_false_sdk_mode_is_overwritten_in_place():
    text = BASE.replace("    streams: [ppg", "    sdk_mode: false\n    streams: [ppg")
    out, notes = VT.edit(lines(text), 176)
    assert notes[0] == "sdk_mode: false -> true"
    assert "sdk_mode: false" not in "".join(out)


def test_an_absent_rates_block_is_inserted_under_sdk_mode():
    text = "devices:\n  - name: VERITY-01\n    sdk_mode: true\n    streams: [ppg]\n"
    out, notes = VT.edit(lines(text), 176)
    assert notes == ["sdk_mode: already true (unchanged)", "rates: ABSENT -> rates.ppg = 176 (inserted)"]
    assert yaml.safe_load("".join(out))["devices"][0]["rates"] == {"ppg": 176}


def test_an_absent_ppg_joins_an_existing_rates_block():
    text = "devices:\n  - name: VERITY-01\n    sdk_mode: true\n    rates:\n      acc: 52\n"
    out, notes = VT.edit(lines(text), 176)
    assert notes[1] == "rates.ppg: ABSENT -> 176 (inserted)"
    assert yaml.safe_load("".join(out))["devices"][0]["rates"] == {"ppg": 176, "acc": 52}


def test_the_edit_refuses_a_config_with_no_verity_block():
    with pytest.raises(VT.Refusal, match="no device block"):
        VT.edit(lines("devices:\n  - name: H10-01\n    streams: [ecg]\n"), 176)


# ── the proof ─────────────────────────────────────────────────────────────────────────────────────


def test_the_proof_passes_the_edit_it_is_meant_to_pass():
    after, _ = VT.edit(lines(BASE), 176)
    assert VT.only_two_keys_moved(BASE, "".join(after), 176, LOAD) == []


def test_the_proof_passes_when_the_disk_already_held_both_keys():
    text = BASE.replace("    streams: [ppg", "    sdk_mode: false\n    streams: [ppg")
    after, _ = VT.edit(lines(text), 176)
    assert VT.only_two_keys_moved(text, "".join(after), 176, LOAD) == []


def test_the_proof_passes_when_the_disk_held_a_rates_block_without_ppg():
    text = "devices:\n  - name: VERITY-01\n    sdk_mode: true\n    rates:\n      acc: 52\n"
    after, _ = VT.edit(lines(text), 176)
    assert VT.only_two_keys_moved(text, "".join(after), 176, LOAD) == []


def test_the_proof_passes_when_the_disk_held_no_rates_block_at_all():
    text = "devices:\n  - name: VERITY-01\n    sdk_mode: true\n    streams: [ppg]\n"
    after, _ = VT.edit(lines(text), 176)
    assert VT.only_two_keys_moved(text, "".join(after), 176, LOAD) == []


def test_a_third_moved_value_is_the_finding_the_proof_exists_for():
    after, _ = VT.edit(lines(BASE), 176)
    tampered = "".join(after).replace("      acc: 52", "      acc: 26")
    assert VT.only_two_keys_moved(BASE, tampered, 176, LOAD) == [
        "a third value moved — the write changes more than the two keys"
    ]


def test_the_proof_reports_a_written_file_holding_the_wrong_number_of_verity_devices():
    assert VT.only_two_keys_moved(BASE, "devices: []\n", 176, LOAD) == ["the written file holds 0 Verity devices"]
    two = BASE.replace("  - name: H10-01", "  - name: VERITY-02")
    assert VT.only_two_keys_moved(BASE, two, 176, LOAD) == ["the written file holds 2 Verity devices"]


def test_the_proof_reports_a_disk_file_with_nothing_to_compare_against():
    after, _ = VT.edit(lines(BASE), 176)
    assert VT.only_two_keys_moved("devices:\n  - name: H10-01\n", "".join(after), 176, LOAD) == [
        "the file on disk holds no Verity device, so there is nothing to compare against"
    ]


def test_the_proof_reads_a_missing_devices_key_and_an_empty_document():
    assert VT.only_two_keys_moved(BASE, "pull:\n  enabled: true\n", 176, LOAD) == [
        "the written file holds 0 Verity devices"
    ]
    assert VT.only_two_keys_moved(BASE, "", 176, LOAD) == ["the written file holds 0 Verity devices"]


def test_the_proof_names_both_keys_when_neither_landed():
    after = BASE.replace("    streams: [ppg", "    sdk_mode: false\n    streams: [ppg")
    problems = VT.only_two_keys_moved(BASE, after, 176, LOAD)
    assert problems[0] == "sdk_mode reads False, not True"
    assert problems[1] == "rates.ppg reads 55, not 176"


def test_the_proof_names_the_rate_when_the_rates_block_is_absent_entirely():
    before = "devices:\n  - name: VERITY-01\n    streams: [ppg]\n"
    after = "devices:\n  - name: VERITY-01\n    sdk_mode: true\n    streams: [ppg]\n"
    assert VT.only_two_keys_moved(before, after, 176, LOAD) == ["rates.ppg reads None, not 176"]


# ── what the operator reads ───────────────────────────────────────────────────────────────────────


def test_the_warnings_name_the_streams_sdk_mode_silences():
    w = VT.warn_about(lines(BASE), LOAD)
    assert "SDK mode disables ppi + hr" in w[0]
    assert any("8.60 %/h" in x for x in w)
    assert any("PMD START" in x for x in w)
    assert any("44-55 Hz" in x for x in w)


@pytest.mark.parametrize(
    "listed",
    [
        "\n      - ppg\n      - ppi  # a note\n      - gyro",
        "\n    - ppg\n    - ppi\n    - gyro",
        " [ppg,\n      ppi, gyro]",
        " [ppg, ppi, gyro]",
    ],
)
def test_the_warnings_read_a_streams_list_in_each_form_yaml_allows(listed):
    text = BASE.replace(" [ppg, acc, ppi, hr]", listed)
    w = VT.warn_about(lines(text), LOAD)
    assert "SDK mode disables ppi on a Verity" in w[0]
    assert w[1].startswith("`gyro` is in `streams`")
    assert len(w) == 5


@pytest.mark.parametrize(
    "listed", ["\n      - ppg\n      - hr", "\n    - ppg\n    - hr", " [ppg,\n      hr]", " [ppg, hr]"]
)
def test_the_edit_keeps_a_streams_list_in_each_form_yaml_allows(listed):
    text = BASE.replace(" [ppg, acc, ppi, hr]", listed)
    after, _ = VT.edit(lines(text), 176)
    assert VT.only_two_keys_moved(text, "".join(after), 176, LOAD) == []
    assert VT.verity_streams("".join(after), LOAD) == ["ppg", "hr"]


def test_the_streams_come_from_the_verity_device_only():
    two = "devices:\n  - name: H10-01\n    streams: [ecg, hr]\n  - name: VERITY-01\n    streams: [ppg]\n"
    assert VT.verity_streams(two, LOAD) == ["ppg"]


def test_the_streams_of_two_verity_devices_are_all_kept():
    two = "devices:\n  - name: VERITY-01\n    streams: [ppg, hr]\n  - name: VERITY-02\n    streams: [acc]\n"
    assert VT.verity_streams(two, LOAD) == ["ppg", "hr", "acc"]


def test_one_bare_stream_name_is_one_stream():
    assert VT.verity_streams("devices:\n  - name: VERITY-01\n    streams: ppi\n", LOAD) == ["ppi"]


def test_the_warnings_refuse_a_config_with_no_verity_block():
    with pytest.raises(VT.Refusal, match="no device block"):
        VT.warn_about(lines("devices:\n  - name: H10-01\n"), LOAD)


def test_the_warnings_name_gyro_and_mag_when_the_config_asks_for_them():
    text = BASE.replace("[ppg, acc, ppi, hr]", "[ppg, acc, gyro, mag]")
    w = VT.warn_about(lines(text), LOAD)
    assert [x for x in w if "`gyro`" in x] and [x for x in w if "`mag`" in x]
    assert not [x for x in w if "SDK mode disables" in x]


def test_the_warnings_still_carry_the_measured_costs_with_no_streams_key():
    w = VT.warn_about(lines("devices:\n  - name: VERITY-01\n    rates:\n      ppg: 55\n"), LOAD)
    assert len(w) == 3
    assert not [x for x in w if "SDK mode disables" in x]


def test_the_block_is_shown_with_the_address_redacted():
    shown = VT.show_block(lines(BASE))
    assert shown.startswith("  - name: VERITY-01")
    assert "<MAC>" in shown and "AA:BB" not in shown
    assert "H10-01" not in shown


def test_the_diff_is_redacted_and_empty_when_nothing_changes():
    before = lines(BASE)
    after, _ = VT.edit(before, 176)
    d = VT.diff_text(before, after)
    assert "+      ppg: 176" in d and "AA:BB" not in d
    assert VT.diff_text(before, before) == ""


def test_the_module_pins_the_rate_menu_sdk_mode_unlocks():
    assert VT.WANT_PPG == 176
    assert VT.SDK_RATES == (28, 44, 55, 135, 176)


def test_the_headers_conclusion_is_held_against_chosen_rate_not_against_a_sentence():
    """The header claims 176 Hz WITH SDK mode and 55 Hz without it. Both are claims about
    `polar_pmd.chosen_rate`, and this module holds only the two constants.

    Nothing held the constants against the function, so the header stated a rule the function does
    not use: the HIGHEST rate the device offers at or under the request. Measured over the SDK menu
    for every integer target from 1 to 200, the two rules answer differently on 71 targets and the
    stated rule has no answer on 27 more. They agree at 176 for one reason only — an exact match
    returns before any fallback runs — so a constant moving off the menu would break the conclusion
    while the sentence still read true.
    """
    sdk_menu = {0x00: list(VT.SDK_RATES)}
    assert pmd.chosen_rate(pmd.PPG, sdk_menu, VT.WANT_PPG) == VT.WANT_PPG
    assert pmd.chosen_rate(pmd.PPG, {0x00: [55]}, VT.WANT_PPG) == 55

    # The two rules diverge here: NEAREST gives 135, and the old sentence gave 55.
    assert pmd.chosen_rate(pmd.PPG, sdk_menu, 100) == 135
    # A tie goes to the LOWER rate. The old sentence agrees by accident, so this is not a control.
    assert pmd.chosen_rate(pmd.PPG, sdk_menu, 90) == 55
    # Below the lowest offered rate the stated rule has no answer at all.
    assert pmd.chosen_rate(pmd.PPG, sdk_menu, 10) == min(VT.SDK_RATES)


# ── WHAT A SURVIVING MUTANT SAID ABOUT THE TESTS ABOVE ────────────────────────────────────────────
# The diff-scoped mutation gate reded this file's first version with 25 survivors over 17 functions,
# at 100 % line and branch coverage. Every one of them says the same thing: a test ran the line and
# then asserted nothing that could tell the line's result from a wrong one. The assertions below are
# the killers, one property each, and the comment on each names the change it refuses.


def test_body_indent_reads_the_block_it_was_given_not_an_earlier_one():
    """`range(lo, hi)` narrowed to `range(hi)` reads the first indented key in the WHOLE file.

    The bound is the whole point of the argument: an inserted key must line up with the keys of ITS
    block, and a file's first device block is almost never the one being edited.
    """
    L = lines("devices:\n  - name: A\n    address: x\n  - name: B\n        ppg: 1\n")
    assert VT.body_indent_of(L, 3, 5) == 8


def test_key_line_never_looks_before_the_lower_bound():
    """Same narrowing, and here it returns an index OUTSIDE the span the caller asked about."""
    L = lines("    ppg: 9\ndevices:\n    rates:\n      ppg: 176\n")
    assert VT.key_line(L, 2, 4, "ppg") == 3


def test_rates_span_starts_below_the_rates_key_itself():
    """`j = i + 1` moved to `i + 2` skips the first body line, so an EMPTY block reads as one deep.

    `rates:` with no body is the case that separates them, and it is the case the edit must get
    right: the span decides whether `ppg` is inserted or rewritten.
    """
    L = lines("    rates:\n    other: 2\n    ppg: 3\n")
    assert VT.rates_span(L, 0, 3) == (0, 1)


def test_rates_span_ends_at_a_sibling_at_the_same_indent():
    """`indent_of(...) > base` weakened to `>=` swallows the next sibling key into the block."""
    L = lines("    rates:\n      ppg: 1\n    other: 2\n")
    assert VT.rates_span(L, 0, 3) == (0, 2)


def test_a_comment_keeps_the_trailing_spaces_it_was_written_with():
    """`rstrip("\n")` widened to `rstrip()` eats trailing spaces, so a rewritten line loses them.

    The comments on these lines are measured findings. A rewrite carries the comment forward BYTE
    for byte, or the diff the operator reads shows a change nobody made.
    """
    assert VT.comment_of("    sdk_mode: true  # measured 2026-10-20  \n") == "  # measured 2026-10-20  "


def test_the_strip_before_a_comment_is_trailing_not_leading():
    """`rstrip("\n")` turned into `lstrip("\n")`. Two trailing newlines are what separate them:
    the comment regex anchors on `$`, which reaches past ONE trailing newline and no further."""
    assert VT.comment_of("    sdk_mode: true  # m\n\n") == "  # m"


def test_value_of_strips_every_trailing_newline_not_a_leading_one():
    """The same swap inside `value_of`, where it returns the comment as part of the VALUE."""
    assert VT.value_of("    ppg: 176  # m\n\n") == "176"


def test_value_of_splits_on_the_colon_not_on_whitespace():
    """`split(":", 1)` turned into `split(None, 1)` agrees on every spaced line and raises here.

    The docstring says "the text after the first colon", so a line with no space after the colon is
    the contract, not an edge case.
    """
    assert VT.value_of("root:/data/tepna\n") == "/data/tepna"


def test_device_blocks_ignores_an_item_before_the_devices_key():
    """`in_devices = False` flipped to `True` at the top makes every leading item a device."""
    L = lines("  - name: Ghost\ndevices:\n  - name: VERITY-01\n    address: x\n")
    assert VT.device_blocks(L) == [(2, 4, "VERITY-01")]


def test_device_blocks_ignores_an_item_after_a_top_level_key_closed_the_list():
    """The same flip where the list CLOSES. A later `- name:` under another key is not a device."""
    L = lines("devices:\n  - name: VERITY-01\npull:\n  - name: Ghost\n")
    assert VT.device_blocks(L) == [(1, 2, "VERITY-01")]


def test_device_blocks_reads_a_second_devices_section():
    """`continue` turned into `break` stops the scan at the first top-level key after the list.

    Nothing in YAML forbids a second `devices:` section, and a scanner that stops early reports an
    absence it never looked for.
    """
    L = lines("devices:\n  - name: VERITY-01\npull:\n  enabled: true\ndevices:\n  - name: H10-01\n")
    assert VT.device_blocks(L) == [(1, 2, "VERITY-01"), (5, 6, "H10-01")]


def test_the_diff_header_names_both_sides():
    """Dropping either filename leaves the operator reading a diff whose sides are unlabelled."""
    d = VT.diff_text(lines("a: 1\n"), lines("a: 2\n"))
    assert "--- config.yaml\n" in d
    assert "+++ config.yaml (trial)\n" in d


def test_the_diff_is_stripped_at_its_end_not_its_start():
    """`rstrip()` turned into `lstrip()`. The header must survive and the trailing newline must not."""
    d = VT.diff_text(lines("a: 1\n"), lines("a: 2\n"))
    assert d.startswith("--- config.yaml")
    assert not d.endswith("\n")


def test_the_rate_is_inserted_as_the_first_key_under_rates():
    """`out.insert(r0 + 1, ...)` moved to `r0 + 2` puts the key one line too low — under a sibling,
    or past the end of a one-line block, which is a different document."""
    L = lines("devices:\n  - name: VERITY-01\n    streams: [ppg]\n    sdk_mode: true\n    rates:\n      acc: 52\n")
    out, _ = VT.edit(L, 176)
    i = next(k for k, s in enumerate(out) if s.strip() == "rates:")
    assert out[i + 1].strip() == "ppg: 176"


def test_the_rate_search_starts_below_the_rates_key():
    """`key_line(out, r0 + 1, r1, "ppg")` moved to `r0 - 1` reads a key ABOVE `rates:` as the rate.

    A scalar `ppg` beside `rates:` is a plausible hand edit, and rewriting it would move a third
    value while the note claims only two changed.
    """
    L = lines(
        "devices:\n  - name: VERITY-01\n    streams: [ppg]\n    sdk_mode: true\n    ppg: 9\n    rates:\n      acc: 52\n"
    )
    out, notes = VT.edit(L, 176)
    assert "rates.ppg: ABSENT -> 176 (inserted)" in notes
    assert "    ppg: 9\n" in out


def test_the_proof_does_not_alter_the_document_it_was_handed():
    """`copy.deepcopy(now)` weakened to `copy.copy(now)` restores the two keys ON THE CALLER'S doc.

    The verdict is identical either way, which is why no assertion on the return value sees it. The
    proof's whole job is to leave the parsed file alone and compare, so the side effect IS the
    defect: a shallow probe silently edits the document the caller may still read.
    """
    before_doc = {"devices": [{"name": "VERITY-01", "rates": {"ppg": 55, "acc": 52}}]}
    after_doc = {"devices": [{"name": "VERITY-01", "sdk_mode": True, "rates": {"ppg": 176, "acc": 52}}]}
    snapshot = copy.deepcopy(after_doc)

    def load(text):
        return before_doc if text == "BEFORE" else after_doc

    assert VT.only_two_keys_moved("BEFORE", "AFTER", 176, load) == []
    assert after_doc == snapshot


def test_the_proof_reports_an_unwritten_sdk_mode_instead_of_raising():
    """`pd.pop("sdk_mode", None)` with the default dropped raises when the key was never written.

    That is exactly the failure the proof exists to REPORT, so a crash there replaces a named
    problem with a traceback.
    """
    before_doc = {"devices": [{"name": "VERITY-01", "rates": {"ppg": 55}}]}
    after_doc = {"devices": [{"name": "VERITY-01", "rates": {"ppg": 176}}]}

    def load(text):
        return before_doc if text == "BEFORE" else after_doc

    problems = VT.only_two_keys_moved("BEFORE", "AFTER", 176, load)
    assert any("sdk_mode" in p for p in problems)


def test_the_proof_reports_an_unwritten_rate_instead_of_raising():
    """The same dropped default on `pd["rates"].pop("ppg", None)`, reached when the file carried a
    `rates:` block with other keys and the write never landed."""
    before_doc = {"devices": [{"name": "VERITY-01", "sdk_mode": True, "rates": {"acc": 52}}]}
    after_doc = {"devices": [{"name": "VERITY-01", "sdk_mode": True, "rates": {"acc": 52}}]}

    def load(text):
        return before_doc if text == "BEFORE" else after_doc

    problems = VT.only_two_keys_moved("BEFORE", "AFTER", 176, load)
    assert any("rates.ppg" in p for p in problems)


# ── the read-back: the proof over the two files as they stand on disk after the write ─────────────


def test_the_read_back_passes_a_clean_write():
    after = "".join(VT.edit(lines(BASE), 176)[0])
    assert VT.read_back_problems(after, after, BASE, 176, LOAD) == []


def test_the_read_back_names_a_disk_that_differs_even_when_the_proof_still_passes():
    after = "".join(VT.edit(lines(BASE), 176)[0])
    # A trailing comment parses to the same tree, so only the byte comparison can see it.
    assert VT.read_back_problems(after, after + "# appended\n", BASE, 176, LOAD) == [
        "the config on disk differs from the text this run wrote"
    ]


def test_the_read_back_names_both_a_short_write_and_what_the_proof_then_finds():
    after = "".join(VT.edit(lines(BASE), 176)[0])
    short = "devices: []\n"
    assert VT.read_back_problems(after, short, BASE, 176, LOAD) == [
        "the config on disk differs from the text this run wrote",
        "the written file holds 0 Verity devices",
    ]


def test_the_read_back_proves_against_the_backup_not_the_strings_in_memory():
    after = "".join(VT.edit(lines(BASE), 176)[0])
    other = BASE.replace("root: /data/tepna", "root: /elsewhere")
    assert other != BASE
    assert VT.read_back_problems(after, after, other, 176, LOAD) == [
        "a third value moved — the write changes more than the two keys"
    ]


def test_the_read_back_names_a_backup_with_no_verity_device():
    after = "".join(VT.edit(lines(BASE), 176)[0])
    assert VT.read_back_problems(after, after, "devices: []\n", 176, LOAD) == [
        "the file on disk holds no Verity device, so there is nothing to compare against"
    ]


# ── read 49 · the shapes of the box, and the writes ───────────────────────────────────────────────

# One stream on each line: the shape of the config on the box.
BOX = """root: /data/tepna
devices:
  - name: VERITY-01
    address: AA:BB:CC:DD:EE:FF
    streams:
      - ppg
      - ppi
    rates:
      ppg: 55  # measured 2026-10-20
web:
  port: 8080
"""


def test_a_stream_list_with_one_item_on_each_line_still_warns():
    w = VT.warn_about(lines(BOX), LOAD)
    assert w[0].startswith("SDK mode disables ppi on a Verity.")


def test_the_warnings_refuse_a_config_that_does_not_parse():
    with pytest.raises(VT.Refusal) as e:
        VT.warn_about(lines(BOX + "  - : [\n"), LOAD)
    assert str(e.value) == "the config does not parse (ParserError)"


def test_sdk_mode_does_not_separate_a_stream_list_from_its_items():
    out, notes = VT.edit(lines(BOX), 176)
    assert notes[0] == "sdk_mode: ABSENT -> true (inserted)"
    assert out[4:6] == ["    sdk_mode: true\n", "    streams:\n"]
    assert VT.only_two_keys_moved(BOX, "".join(out), 176, LOAD) == []


@pytest.mark.parametrize(
    ("rates", "reason"),
    [
        (
            "    rates: {ppg: 55, acc: 52}\n",
            "`rates:` holds its values on the same line — write one rate on each line below it, then run again",
        ),
        ("    rates:\n      # ppg: 55\n", "`rates:` holds no rate — remove that line or give it one, then run again"),
        ("    rates:  # none yet\n", "`rates:` holds no rate — remove that line or give it one, then run again"),
    ],
)
def test_a_rates_key_of_another_shape_is_refused_with_its_own_reason(rates, reason):
    text = BOX.replace("    rates:\n      ppg: 55  # measured 2026-10-20\n", rates)
    with pytest.raises(VT.Refusal) as e:
        VT.edit(lines(text), 176)
    assert str(e.value) == reason


def test_a_rates_key_with_no_rate_does_not_borrow_the_key_after_it():
    text = "devices:\n  - name: VERITY-01\n    rates:\n    streams: [ppg]\n"
    with pytest.raises(VT.Refusal, match="holds no rate"):
        VT.edit(lines(text), 176)


def test_an_inserted_rate_lines_up_with_the_rates_beside_it():
    text = "devices:\n  - name: VERITY-01\n    rates:\n        # why\n        acc: 52\n"
    out, _ = VT.edit(lines(text), 176)
    assert yaml.safe_load("".join(out))["devices"][0]["rates"] == {"ppg": 176, "acc": 52}


def test_a_proof_that_cannot_read_a_text_is_a_problem_and_not_a_traceback():
    after = "".join(VT.edit(lines(BOX), 176)[0])
    assert VT.read_back_problems(after, "devices: [", BOX, 176, LOAD) == [
        "the config on disk differs from the text this run wrote",
        "the proof could not read the two texts (ParserError)",
    ]


def test_only_the_trial_between_the_two_files_lets_a_revert_through():
    for rate in (176, 135):  # `apply --ppg 135` is a trial too
        assert VT.revert_problem(lines(BOX), VT.edit(lines(BOX), rate)[0]) is None


@pytest.mark.parametrize(
    ("old", "new"),
    [("port: 8080", "port: 9090"), ("# measured 2026-10-20", "# measured 2026-12-01"), ("      - ppi\n", "")],
)
def test_a_change_after_the_apply_stops_the_revert_even_when_it_is_a_comment(old, new):
    now = "".join(VT.edit(lines(BOX), 176)[0]).replace(old, new)
    assert VT.revert_problem(lines(BOX), lines(now)) == (
        "the config of now differs from the backup by more than the trial"
    )


def test_a_revert_reads_the_rate_of_the_verity_and_refuses_a_config_without_one():
    said = "the config of now holds no PPG rate, so it is not the trial config"
    none = BOX.replace("    rates:\n      ppg: 55  # measured 2026-10-20\n", "")
    assert VT.revert_problem(lines(BOX), lines(none)) == said
    assert VT.revert_problem(lines(BOX), lines(BOX.replace("ppg: 55", "ppg: fast"))) == said
    # The rate of another device is not the rate of the Verity, before it or after it.
    other = "  - name: OTHER-01\n    rates:\n      ppg: 28\n"
    for kept in (BOX.replace("devices:\n", "devices:\n" + other), BOX.replace("web:\n", other + "web:\n")):
        assert VT.revert_problem(lines(kept), VT.edit(lines(kept), 176)[0]) is None
        assert VT.revert_problem(lines(kept), lines(kept.replace("      ppg: 55  # measured 2026-10-20\n", ""))) == said


def test_a_revert_names_a_backup_or_a_config_with_no_verity():
    said = "no device block whose name contains 'Verity'"
    trial = VT.edit(lines(BOX), 176)[0]
    assert VT.revert_problem(lines("devices:\n"), trial) == said
    assert VT.revert_problem(lines(BOX), lines("devices:\n")) == said


def test_a_write_keeps_the_mode_and_the_owner_of_its_model(tmp_path, monkeypatch):
    owner = []
    real = os.chown
    monkeypatch.setattr(os, "chown", lambda p, u, g: (owner.append((u, g)), real(p, u, g)))
    cfg = tmp_path / "config.yaml"
    cfg.write_text("old\n")
    for mode in (0o640, 0o600):
        cfg.chmod(mode)
        VT.write_like(str(tmp_path / "copy"), "naïve\r\n", str(cfg))
        VT.write_like(str(cfg), "naïve\r\n", str(cfg))
        for f in (cfg, tmp_path / "copy"):
            assert f.read_bytes() == "naïve\r\n".encode()
            assert stat.S_IMODE(f.stat().st_mode) == mode
    assert owner == [(cfg.stat().st_uid, cfg.stat().st_gid)] * 4
    assert sorted(os.listdir(tmp_path)) == ["config.yaml", "copy"]


def test_a_write_names_utf8_and_keeps_each_line_end_as_given(tmp_path, monkeypatch):
    """The open call decides the encoding and the line ends, and a UTF-8 Linux host hides both.

    Its default encoding is UTF-8 and its line end is `\\n`, so the bytes are the same with or without
    the two keywords. The test reads them off the call: a host with another locale would write other
    bytes, and a translated line end would change a config that holds CRLF."""
    seen = []
    real = os.fdopen

    def spy(fd, *args, **kw):
        seen.append((args, kw))
        return real(fd, *args, **kw)

    monkeypatch.setattr(os, "fdopen", spy)
    cfg = tmp_path / "config.yaml"
    cfg.write_text("old\n")
    VT.write_like(str(cfg), "naïve\r\n", str(cfg))
    assert seen == [(("w",), {"encoding": "utf-8", "newline": ""})]
    assert cfg.read_bytes() == "naïve\r\n".encode()


def test_a_write_through_a_link_keeps_the_link(tmp_path):
    (tmp_path / "real").mkdir()
    real = tmp_path / "real" / "config.yaml"
    real.write_text("old\n")
    link = tmp_path / "config.yaml"
    link.symlink_to(real)
    VT.write_like(str(link), "new\n", str(link))
    assert link.is_symlink() and real.read_text() == "new\n"


@pytest.mark.parametrize("step", ["fsync", "chown", "chmod", "replace"])
def test_a_write_that_fails_leaves_the_old_file_and_no_temporary_one(tmp_path, monkeypatch, step):
    cfg = tmp_path / "config.yaml"
    cfg.write_text("old\n")

    def full(*a, **k):
        beside = [n for n in os.listdir(tmp_path) if n != "config.yaml"]
        assert len(beside) == 1 and beside[0].startswith(".config.") and beside[0].endswith(".yaml.tmp")
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, step, full)
    with pytest.raises(OSError, match="No space left"):
        VT.write_like(str(cfg), "new\n", str(cfg))
    monkeypatch.undo()
    assert cfg.read_text() == "old\n" and os.listdir(tmp_path) == ["config.yaml"]


# ── the CLI, end to end on a made-up config ───────────────────────────────────────────────────────


@pytest.fixture
def cli(tmp_path, monkeypatch):
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    spec = importlib.util.spec_from_file_location("_trial_cli", os.path.join(here, "tools", "verity_sdk_trial.py"))
    mod = importlib.util.module_from_spec(spec)
    monkeypatch.setattr(sys, "path", list(sys.path))
    spec.loader.exec_module(mod)
    cfg = tmp_path / "config.yaml"
    cfg.write_text(BOX)
    cfg.chmod(0o600)
    monkeypatch.setattr(mod, "CONFIG", str(cfg))

    def go(*argv):
        monkeypatch.setattr(sys, "argv", ["verity_sdk_trial.py", *argv])
        return mod.main()

    mod.go, mod.cfg = go, cfg
    return mod


def test_apply_then_revert_gives_the_config_back_and_the_backup_is_private(cli, capsys):
    assert cli.go("apply") == 0
    assert "SDK mode disables ppi" in capsys.readouterr().out
    assert yaml.safe_load(cli.cfg.read_text())["devices"][0]["rates"] == {"ppg": 176}
    (bak,) = cli.backups()
    assert open(bak, encoding="utf-8").read() == BOX and stat.S_IMODE(os.stat(bak).st_mode) == 0o600
    assert cli.go("revert") == 0
    assert cli.cfg.read_text() == BOX and stat.S_IMODE(cli.cfg.stat().st_mode) == 0o600
    assert cli.go("revert") == 0
    assert "nothing to revert" in capsys.readouterr().out


def test_a_revert_keeps_a_later_change_and_names_the_backup(cli):
    cli.go("apply")
    later = cli.cfg.read_text().replace("port: 8080", "port: 9090")
    cli.cfg.write_text(later)
    with pytest.raises(SystemExit) as e:
        cli.go("revert")
    assert "differs from the backup by more than the trial" in str(e.value) and cli.backups()[0] in str(e.value)
    assert cli.cfg.read_text() == later


def test_a_revert_from_a_file_that_is_not_there_is_a_refusal(cli, tmp_path):
    with pytest.raises(SystemExit, match="REFUSING: FileNotFoundError"):
        cli.go("revert", "--from-backup", str(tmp_path / "none"))
    assert cli.cfg.read_text() == BOX


def test_a_full_disk_leaves_the_config_as_it_was(cli, monkeypatch):
    def full(*a):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "fsync", full)
    with pytest.raises(SystemExit, match="the write failed"):
        cli.go("apply")
    assert cli.cfg.read_text() == BOX and cli.backups() == []


@pytest.mark.parametrize("cut", ["devices: [", "devices:\n  - name: VERITY-01\n    sdk_mode: true\n", "word"])
def test_a_config_that_is_cut_after_the_write_is_restored(cli, monkeypatch, cut):
    """The check after the write raised on each of these, and the cut file stayed (read 49, V1)."""
    real, wrote = cli.VT.write_like, []

    def torn(path, text, model):
        wrote.append(path)
        real(path, cut if len(wrote) == 2 else text, model)

    monkeypatch.setattr(cli.VT, "write_like", torn)
    with pytest.raises(SystemExit, match="restored"):
        cli.go("apply")
    assert wrote[1:] == [str(cli.cfg)] * 2
    assert cli.cfg.read_text() == BOX and stat.S_IMODE(cli.cfg.stat().st_mode) == 0o600


def test_a_restore_that_fails_says_so_and_names_the_backup(cli, monkeypatch):
    real, n = cli.VT.write_like, []

    def torn(path, text, model):
        n.append(path)
        if len(n) == 3:
            raise OSError(28, "No space left on device")
        real(path, "word" if len(n) == 2 else text, model)

    monkeypatch.setattr(cli.VT, "write_like", torn)
    with pytest.raises(SystemExit) as e:
        cli.go("apply")
    assert "the restore failed" in str(e.value) and cli.backups()[0] in str(e.value)


def test_check_shows_the_change_and_writes_nothing(cli, tmp_path, capsys):
    cli.cfg.write_text(BOX.replace("/data/tepna", str(tmp_path)))
    was = cli.cfg.read_text()
    assert cli.go() == 0
    out = capsys.readouterr().out
    assert re.search(rf"disk: +{re.escape(str(tmp_path))}: \d+\.\d GB free", out)
    assert "+    sdk_mode: true" in out and "check only: nothing was written" in out
    assert cli.cfg.read_text() == was and cli.backups() == []


def test_the_free_space_line_says_when_the_config_names_no_root_or_one_it_cannot_read(cli, tmp_path):
    assert cli.free_space(["devices: []\n"]).startswith("root: not named in the config")
    gone = tmp_path / "gone"
    assert cli.free_space([f"root: {gone}\n"]) == f"{gone}: unreadable (FileNotFoundError)"


def test_a_second_apply_writes_nothing_and_makes_no_second_backup(cli, capsys):
    cli.go("apply")
    was, baks = cli.cfg.read_text(), cli.backups()
    assert cli.go("apply") == 0
    out = capsys.readouterr().out
    assert "nothing to write" in out and "(nothing to change)" in out
    assert cli.cfg.read_text() == was and cli.backups() == baks


def test_the_cli_refuses_with_no_backup_and_with_no_parser(cli, monkeypatch):
    with pytest.raises(SystemExit, match="to revert from"):
        cli.go("revert")
    monkeypatch.setitem(sys.modules, "yaml", None)
    with pytest.raises(SystemExit, match="PyYAML is not importable"):
        cli.go("apply")
    monkeypatch.undo()
    assert cli.cfg.read_text() == BOX and cli.backups() == []


def test_the_cli_refuses_a_config_that_is_absent_or_has_no_verity(cli):
    cli.cfg.write_text("root: /data/tepna\ndevices: []\n")
    with pytest.raises(SystemExit, match="^REFUSING: "):
        cli.go("apply")
    assert cli.backups() == []
    cli.cfg.unlink()
    with pytest.raises(SystemExit, match="does not exist"):
        cli.go("apply")
    assert cli.backups() == []


def test_a_problem_before_the_write_stops_the_write(cli, monkeypatch, capsys):
    monkeypatch.setattr(cli.VT, "read_back_problems", lambda *a: ["a third key moved"])
    with pytest.raises(SystemExit, match="REFUSING to write"):
        cli.go("apply")
    assert "✗ a third key moved" in capsys.readouterr().out
    assert cli.cfg.read_text() == BOX and cli.backups() == []


def test_a_written_file_that_does_not_decode_is_restored(cli, monkeypatch, capsys):
    real, n = cli.VT.write_like, []

    def torn(path, text, model):
        n.append(path)
        real(path, text, model)
        if len(n) == 2:
            cli.cfg.write_bytes(b"\xff\xfe")

    monkeypatch.setattr(cli.VT, "write_like", torn)
    with pytest.raises(SystemExit, match="restored"):
        cli.go("apply")
    assert "could not read a file (UnicodeDecodeError)" in capsys.readouterr().out
    assert cli.cfg.read_text() == BOX
