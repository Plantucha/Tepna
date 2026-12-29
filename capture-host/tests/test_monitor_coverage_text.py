# tepna-capture — tests/test_monitor_coverage_text.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""WHAT THE COVERAGE LINE ON A STREAM CARD SAYS — taken from the shipped page and run for real.

The defect this file exists for was visible only as text: `ACC (O2Ring)` reading LIVE and
`0.0 % captured` in the same pill row (owner, 2026-09-27 05:52). The percentage was a division by an
absent denominator — `_expected_hz` is None for the ring's three raw-buffer opcodes, and those files
carry no device clock either — so `timeline.py` now publishes `coverage_pct: null` with a reason where
nothing could be measured, and this is the half that decides what a reader sees.

The real zero is the case worth naming twice: a declared stream with NO files genuinely captured
nothing, that IS a measurement, and it must not read the same as one that cannot be measured — or a
dead sensor hides behind the words meant for a missing denominator.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from typing import Any

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _srcscan import split_segment, until_anchor  # noqa: E402
from test_monitor_device_cards import _extract  # noqa: E402

CASES: dict[str, dict[str, Any]] = {
    "no_basis": {"coverage_pct": None, "coverage_reason": "no-duration-basis", "coverage_unmeasured": 1},
    "no_id": {"coverage_pct": None, "coverage_reason": "no-device-id", "coverage_unmeasured": 0},
    "unmeasurable": {"coverage_pct": None, "coverage_reason": None, "coverage_unmeasured": 0},
    "measured": {"coverage_pct": 30.6, "coverage_reason": None, "coverage_unmeasured": 0},
    "partial_one": {"coverage_pct": 30.6, "coverage_reason": None, "coverage_unmeasured": 1},
    "partial_many": {"coverage_pct": 30.6, "coverage_reason": None, "coverage_unmeasured": 3},
    "real_zero": {"coverage_pct": 0.0, "coverage_reason": None, "coverage_unmeasured": 0},
    "whole": {"coverage_pct": 100.0, "coverage_reason": None, "coverage_unmeasured": 0},
}
# The rows inside the span (Tern TL-1, #27555). `_ROWS` is a stream whose rate the file states.
_ROWS: dict[str, Any] = {
    **CASES["whole"],
    "row_share_reason": None,
    "row_rate_basis": "measured",
    "row_rate_expected_hz": 130,
}
CASES |= {
    "hole": {**_ROWS, "row_share_pct": 33.3, "row_rate_hz": 129.9},
    "other_rate": {**_ROWS, "row_share_pct": 100.0, "row_rate_hz": 12.9},
    "marker_rows": {**_ROWS, "row_share_pct": 100.6, "row_rate_hz": 125, "row_rate_basis": "expected"},
    "edge_of_the_tolerance": {**_ROWS, "row_share_pct": 100.0, "row_rate_hz": 143.0},
    "assumed": {**_ROWS, "row_share_pct": 33.3, "row_rate_hz": 130, "row_rate_basis": "expected"},
    "no_expected_rate": {**_ROWS, "row_share_pct": 98.0, "row_rate_hz": 50.0, "row_rate_expected_hz": None},
    "partial_rows": {**_ROWS, "row_share_pct": 98.0, "row_rate_hz": 130.0, "coverage_unmeasured": 1},
    "event": {**_ROWS, "row_share_pct": None, "row_share_reason": "event-stream", "row_rate_hz": None},
    "short": {**_ROWS, "row_share_pct": None, "row_share_reason": "span-too-short", "row_rate_hz": 130},
    "no_rows": {**CASES["real_zero"], "row_share_pct": None, "row_share_reason": "no-rows", "row_rate_hz": 130},
    "no_offset": {**_ROWS, "coverage_pct": None, "row_share_pct": 33.3, "row_rate_hz": 130.0},
    "holes_read": {**_ROWS, "row_share_pct": 98.0, "row_rate_hz": 130.0, "hole_sec": 9, "holes_unread": {}},
    "holes_unread": {**_ROWS, "row_share_pct": 98.0, "row_rate_hz": 130.0, "holes_unread": {"clock-seam": 1}},
    "holes_unread_no_offset": {**CASES["no_basis"], "holes_unread": {"clock-seam": 2, "unreadable": 1}},
    "nothing": {**CASES["no_basis"], "row_share_pct": None, "row_share_reason": "no-rate", "row_rate_hz": None},
}


def _render():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    prog = (
        "const CASES = "
        + json.dumps(CASES)
        + ";\n"
        + _extract("rowShareText")
        + "\n"
        + _extract("holesText")
        + "\n"
        + _extract("coverageText")
        + "\n"
        "const out = {};\n"
        # Each case is evaluated on its OWN, so a case that THROWS is recorded rather than killing
        # the program and failing every assertion in this file alike. Without this, restoring the
        # old `coverage_pct.toFixed(1)` render fails even the real-zero control — which that render
        # got right — and the arm check would have read as three defects where there is one.
        "for (const k in CASES) { try { out[k] = coverageText(CASES[k]); }\n"
        "  catch (e) { out[k] = 'THREW: ' + e.message; } }\n"
        "console.log(JSON.stringify(out));\n"
    )
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as fh:
        fh.write(prog)
        path = fh.name
    try:
        r = subprocess.run([node, path], capture_output=True, text=True, timeout=30)
    finally:
        os.unlink(path)
    assert r.returncode == 0, r.stderr[:2000]
    return json.loads(r.stdout)


def test_an_absent_denominator_is_NAMED_and_never_rendered_as_a_percentage():
    """THE PLANT. `null` must not reach `.toFixed` — which would throw and blank the line — and must not
    be coerced to 0.0 either, which is what the previous `coverage_pct.toFixed(1)` would have printed
    had the producer simply defaulted. The reason travels to the reader."""
    got = _render()
    assert not got["no_basis"].startswith("THREW"), ("null reached .toFixed", got)
    assert got["no_basis"] == "no rate to measure against", got
    assert "%" not in got["no_basis"], got
    assert got["unmeasurable"] == "coverage not measurable", got


def test_a_device_with_no_id_says_so_and_not_zero_percent():
    assert _render()["no_id"] == "no device id, so no file can be matched"


def test_a_REAL_zero_still_reads_as_a_measurement():
    """THE CONTROL that keeps the fix from swallowing the honest zero: a stream with no files captured
    nothing, and that must stay a number. If this ever reads like the refusal above, a sensor that never
    recorded is indistinguishable from one nothing could be measured on."""
    got = _render()
    assert got["real_zero"] == "spans 0.0%", got
    assert got["real_zero"] != got["unmeasurable"], got


def test_a_measured_percentage_is_unchanged_and_a_partial_one_says_so():
    """The other control — every stream that could be measured reads exactly as before — plus the §∅
    annotation: reduced coverage annotates, so a percentage built from only some of the stream's files
    carries the count of those it could not use, and pluralises like a sentence."""
    got = _render()
    assert got["measured"] == "spans 30.6%", got
    assert got["whole"] == "spans 100.0%", got
    assert got["partial_one"] == "spans 30.6% (1 file unmeasured)", got
    assert got["partial_many"] == "spans 30.6% (3 files unmeasured)", got


def test_a_hole_inside_a_file_shows_beside_the_span():
    """An hour with no row for 40 minutes read "100.0% captured". The span is no capture (Tern TL-1)."""
    got = _render()
    assert got["hole"] == "spans 100.0% · 33.3% of rows", got
    assert got["partial_rows"] == "spans 100.0% (1 file unmeasured) · 98.0% of rows", got
    assert got["no_offset"] == "coverage not measurable · 33.3% of rows", got
    assert not [k for k, text in got.items() if "captured" in text], got


def test_the_row_share_names_the_rate_it_does_not_share_with_the_configuration():
    """One row in ten is 100 % of a tenth of the rate, so the line names the two rates. An assumed rate
    says so, as the night's QC says it."""
    got = _render()
    assert got["other_rate"] == "spans 100.0% · 100.0% of rows at 13 Hz, expected 130", got
    assert got["edge_of_the_tolerance"] == "spans 100.0% · 100.0% of rows", got
    assert got["assumed"] == "spans 100.0% · 33.3% of rows (rate assumed)", got
    assert got["marker_rows"] == "spans 100.0% · 100.6% of rows (more rows than the rate gives) (rate assumed)", got
    assert got["no_expected_rate"] == "spans 100.0% · 98.0% of rows", got


def test_a_row_share_that_is_absent_says_so_and_a_stream_with_no_rows_adds_nothing():
    got = _render()
    assert got["event"] == "spans 100.0% · one row per beat, no row share", got
    assert got["short"] == "spans 100.0% · row share not measurable", got
    assert got["no_rows"] == "spans 0.0%", got
    assert got["nothing"] == "no rate to measure against", got


def test_a_strip_that_could_not_read_the_holes_says_so():
    """Such a file keeps its whole bar, and a whole bar would say that no hole is there (Tern TL-1 step 2)."""
    got = _render()
    assert got["holes_read"] == "spans 100.0% · 98.0% of rows", got
    assert got["holes_unread"] == "spans 100.0% · 98.0% of rows · holes unknown (clock-seam)", got
    assert got["holes_unread_no_offset"] == "no rate to measure against · holes unknown (clock-seam, unreadable)", got


def test_the_strip_has_a_colour_and_a_height_for_each_state():
    """An unknown state is drawn as `idle`, and "not recording" is the wrong answer for a hole."""
    page = open(os.path.join(os.path.dirname(__file__), "..", "monitor.html"), encoding="utf-8").read()
    table = until_anchor(split_segment(page, "const TL_STATE = {", 1, where="monitor.html"), "};", where="TL_STATE")
    rows = [line.split(":", 1) for line in table.strip().splitlines()]
    assert [k.strip() for k, _ in rows] == ["captured", "degraded", "nosignal", "wedged", "gap", "idle"]
    assert len({v.split("c:'")[1][:7] for _, v in rows}) == 6
