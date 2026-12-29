# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`acq_evidence_o2ring` — completeness against the trailer's own count, and a live span over a seam.

All rows, trailers and stamps here are made up. No file is read.
"""

from __future__ import annotations

import acq_evidence as ae
import acq_evidence_o2ring as o2
import pytest

DECLARED = 3600
_TRAILER = {"finalized": True, "total_seconds": DECLARED, "start_t_ms": 1.7e12}


def _row(records=DECLARED, **kw):
    base = {"device_id": "ring-x", "session": "s1", "state": "COMMITTED", "sha256": "ab", "path": "/x/a.dat"}
    base["size"] = 10 + 48 + 3 * records if records is not None else None
    base.update(kw)
    return base


# ── A1: the bytes on disk against the trailer's own count ──────────────────────────────────────────
def test_a_finalised_trailer_over_fewer_records_is_PARTIAL():
    ev = o2.assemble_dat(_row(records=1200), trailer=_TRAILER)
    assert ev.sample_count == 1200 and ev.expected_sample_count == DECLARED
    assert ev.completeness == ae.PARTIAL
    assert ev.validation == ae.VALID, "the two axes stay apart: these bytes were still classified clean"


def test_the_exact_count_is_COMPLETE_and_one_record_less_is_PARTIAL():
    assert o2.assemble_dat(_row(records=DECLARED), trailer=_TRAILER).completeness == ae.COMPLETE
    assert o2.assemble_dat(_row(records=DECLARED - 1), trailer=_TRAILER).completeness == ae.PARTIAL


def test_one_byte_below_the_declared_body_is_PARTIAL_with_no_sample_count():
    """A body with no whole grid has no `sample_count`, so the test is on the bytes."""
    ev = o2.assemble_dat(_row(size=10 + 48 + 3 * DECLARED - 1), trailer=_TRAILER)
    assert ev.sample_count is None and ev.completeness == ae.PARTIAL


def test_a_header_and_a_trailer_with_no_record_is_PARTIAL_under_a_trailer_that_declares_records():
    ev = o2.assemble_dat(_row(records=0), trailer=_TRAILER)
    assert ev.sample_count is None and ev.completeness == ae.PARTIAL


def test_more_bytes_than_declared_is_not_called_PARTIAL():
    """PARTIAL says that a part is absent. A longer body is a different disagreement, and both counts
    stay in the envelope for the reader."""
    ev = o2.assemble_dat(_row(records=DECLARED + 5), trailer=_TRAILER)
    assert ev.completeness == ae.COMPLETE
    assert ev.sample_count == DECLARED + 5 and ev.expected_sample_count == DECLARED


@pytest.mark.parametrize("declared", [None, True, 3600.0])
def test_a_declared_count_that_is_not_a_whole_number_decides_nothing(declared):
    ev = o2.assemble_dat(_row(records=1200), trailer=dict(_TRAILER, total_seconds=declared))
    assert ev.completeness == ae.COMPLETE
    assert ev.expected_sample_count == ae.UNKNOWN


def test_a_size_that_is_a_flag_decides_nothing():
    ev = o2.assemble_dat(_row(size=True), trailer=_TRAILER)
    assert ev.completeness == ae.COMPLETE


def test_a_trailer_that_declares_no_record_over_an_empty_body_is_COMPLETE():
    ev = o2.assemble_dat(_row(records=0), trailer=dict(_TRAILER, total_seconds=0))
    assert ev.completeness == ae.COMPLETE


def test_the_observed_duration_still_decides_first():
    ev = o2.assemble_dat(_row(), trailer=_TRAILER, observed_duration_s=DECLARED + 600)
    assert ev.completeness == ae.PARTIAL and ev.duration_check.agrees is False


@pytest.mark.parametrize(
    "longer_s, word, agrees",
    [
        (600, ae.COMPLETE, False),
        (2, ae.COMPLETE, False),
        (1, ae.COMPLETE, True),
        (-1, ae.COMPLETE, True),
        (-2, ae.PARTIAL, False),
    ],
)
def test_only_a_file_SHORTER_than_the_observed_session_is_partial(longer_s, word, agrees):
    """A file that is longer lost nothing: the live path saw only a part of the session. The difference and
    its sign stay in `duration_check`."""
    ev = o2.assemble_dat(_row(), trailer=_TRAILER, observed_duration_s=DECLARED - longer_s)
    assert (ev.completeness, ev.duration_check.agrees, ev.duration_check.delta_s) == (word, agrees, longer_s)


# ── A2: no trailer was read ────────────────────────────────────────────────────────────────────────
def test_no_trailer_over_a_whole_size_is_UNKNOWN_not_PARTIAL():
    ev = o2.assemble_dat(_row(), trailer=None)
    assert ev.completeness == ae.UNKNOWN
    assert ev.expected_sample_count == ae.UNKNOWN and ev.sample_count == DECLARED


def test_the_default_trailer_is_the_same_absence():
    assert o2.assemble_dat(_row()).completeness == ae.UNKNOWN


@pytest.mark.parametrize("key", ["state", "classified"])
def test_no_trailer_keeps_the_PARTIAL_word_of_the_inventory_row(key):
    assert o2.assemble_dat(_row(**{key: "PARTIAL"}), trailer=None).completeness == ae.PARTIAL


def test_the_PARTIAL_word_of_the_row_needs_bytes():
    assert o2.assemble_dat(_row(records=None, state="PARTIAL"), trailer=None).completeness == ae.UNKNOWN
    assert o2.assemble_dat(_row(size=0, state="PARTIAL"), trailer=None).completeness == ae.UNKNOWN


@pytest.mark.parametrize("word", ["partial", "PARTIAL ", "FAILED", "VERIFIED", None])
def test_another_word_of_the_row_is_not_PARTIAL(word):
    assert o2.assemble_dat(_row(state=word, classified=word), trailer=None).completeness == ae.UNKNOWN


def test_a_trailer_that_was_read_and_is_not_finalised_stays_PARTIAL():
    assert o2.assemble_dat(_row(), trailer={"finalized": False}).completeness == ae.PARTIAL
    assert o2.assemble_dat(_row(), trailer={}).completeness == ae.PARTIAL
    assert o2.assemble_dat(_row(records=None), trailer={"finalized": False}).completeness == ae.UNKNOWN


# ── A4: the live span over a step back of the host clock ───────────────────────────────────────────
def _live(**kw):
    return o2.assemble_live(device_id="ring-x", session_id="s1", artifact_path="/x/a.csv", artifact_rows=10, **kw)


def test_a_last_row_before_the_first_row_gives_no_end_and_no_duration():
    ev = _live(start_time_ms=10_000_000.0, last_row_ms=4_000_000.0)
    assert ev.start_time_ms == 10_000_000.0, "the first row's stamp is still what the writer recorded"
    assert ev.end_time_ms is None
    assert ev.duration_check == ae.DurationCheck.build(None, None)
    assert ev.duration_check.source == ae.UNKNOWN and ev.duration_check.observed_s is None
    assert ev.provenance["span_refused"] == "clock-seam" == o2.SPAN_REFUSED_CLOCK_SEAM


def test_one_millisecond_back_is_a_seam_and_the_same_stamp_is_one_row():
    back = _live(start_time_ms=4_000_000.0, last_row_ms=3_999_999.0)
    assert back.end_time_ms is None and back.provenance["span_refused"] == "clock-seam"
    one = _live(start_time_ms=4_000_000.0, last_row_ms=4_000_000.0)
    assert one.end_time_ms == 4_001_000.0 and one.duration_check.observed_s == 1
    assert one.provenance["span_refused"] is None


def test_a_span_in_order_is_unchanged_and_names_no_refusal():
    ev = _live(start_time_ms=4_000_000.0, last_row_ms=4_009_000.0)
    assert (ev.end_time_ms, ev.duration_check.observed_s, ev.duration_check.source) == (4_010_000.0, 10, "observed")
    assert ev.provenance["span_refused"] is None


@pytest.mark.parametrize("kw", [{"start_time_ms": 4_000_000.0}, {"last_row_ms": 4_000_000.0}, {}])
def test_an_absent_stamp_is_an_absence_and_not_a_seam(kw):
    ev = _live(**kw)
    assert ev.end_time_ms is None and ev.provenance["span_refused"] is None


def test_a_resumed_file_has_no_start_so_it_names_no_seam():
    ev = _live(start_time_ms=10_000_000.0, last_row_ms=4_000_000.0, resumed=True)
    assert ev.start_time_ms is None and ev.end_time_ms is None and ev.provenance["span_refused"] is None
