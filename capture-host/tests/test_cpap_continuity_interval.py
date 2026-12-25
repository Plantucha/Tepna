# tepna-capture — tests/test_cpap_continuity_interval.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`ContinuityTracker.note_frame` — an interval or a count that is not a finite real number.

The interval comes from the device frame with no check before it. All frames here are made up.
"""

from __future__ import annotations

import cpap_continuity as cc
import pytest

T0 = "2026-01-02T01:00:00.000Z"
T5 = "2026-01-02T01:00:05.000Z"
HOUR = "2026-01-02T02:00:00.000Z"

BAD = [float("inf"), float("-inf"), float("nan"), "inf", "nan", "1000", True, None, 10**400, [1000]]
IDS = ["inf", "-inf", "nan", "text-inf", "text-nan", "text-1000", "true", "none", "huge-int", "list"]


def _after_a_drop(last_interval, first_stamp, last_n=5):
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, last_n, last_interval)
    t.note_end(clean=False)
    t.note_start()
    t.note_frame(first_stamp, 5, 1000)
    return t


def test_the_control_measures_the_hole_and_the_join():
    assert _after_a_drop(1000, HOUR).snapshot() == {
        "continuity_status": "verified-gap",
        "continuity_gap_ms": 3595000,
    }
    assert _after_a_drop(1000, T5).snapshot() == {
        "continuity_status": "verified-continuous",
        "continuity_gap_ms": 0,
    }


@pytest.mark.parametrize("bad", BAD, ids=IDS)
def test_an_unreadable_interval_before_a_drop_leaves_the_resume_unverified(bad):
    """An hour is absent after the drop. No owed sample exists, so nothing says continuous or gap."""
    t = _after_a_drop(bad, HOUR)
    assert t.snapshot() == {"continuity_status": "resumed-unverified", "continuity_gap_ms": None}
    assert t._armed is False  # the one comparison was spent, as with each other unusable span


@pytest.mark.parametrize("bad", BAD, ids=IDS)
def test_an_unreadable_interval_clears_the_owed_time(bad):
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 5, 1000)
    assert t._expected_next_ms is not None
    t.note_frame(T5, 5, bad)
    assert t._expected_next_ms is None
    assert t._interval_ms == 1000.0  # the unit of the tolerance stays the last readable one


@pytest.mark.parametrize("bad", BAD, ids=IDS)
def test_an_unreadable_interval_in_a_session_counts_no_zero_over_the_next_hole(bad):
    """After the bad frame no comparison is possible, so `stalls` stays absent: not 0, not 1."""
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 5, bad)
    t.note_frame(HOUR, 5, 1000)
    assert t.stalls is None
    t.note_frame("2026-01-02T04:00:00.000Z", 5, 1000)  # the clock is readable again: a real hole
    assert t.stalls == 1


@pytest.mark.parametrize("bad", [float("inf"), float("nan"), "5", True, None, 10**400], ids=str)
def test_an_unreadable_sample_count_clears_the_owed_time(bad):
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 5, 1000)
    t.note_frame(T5, bad, 1000)
    assert t._expected_next_ms is None


def test_a_real_number_in_each_legal_form_still_advances_the_owed_time():
    base = cc.parse_device_stamp_ms(T0)
    for n, iv, owed in ((5, 1000, 5000.0), (5, 1000.0, 5000.0), (5.0, 250, 1250.0), (5.9, 1000, 5000.0), (0, 40, 0.0)):
        t = cc.ContinuityTracker()
        t.note_start()
        t.note_frame(T0, n, iv)
        assert t._expected_next_ms == base + owed, (n, iv)
        assert t._interval_ms == float(iv)


@pytest.mark.parametrize("iv", [0, 0.0, -1000, -0.5])
def test_an_interval_at_or_below_zero_still_clears_the_owed_time(iv):
    t = cc.ContinuityTracker()
    t.note_start()
    t.note_frame(T0, 5, 1000)
    t.note_frame(T5, 5, iv)
    assert t._expected_next_ms is None


def test_finite_real_names_what_it_refuses():
    assert cc._finite_real(3) == 3.0 and isinstance(cc._finite_real(3), float)
    assert cc._finite_real(2.5) == 2.5
    assert cc._finite_real(-2.5) == -2.5
    assert cc._finite_real(0) == 0.0
    for bad in (True, False, None, "3", float("inf"), float("-inf"), float("nan"), 10**400, -(10**400)):
        assert cc._finite_real(bad) is None, bad
