# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`clock_offset.estimate` — a rate is quotable only where the points cover the span.

`span_sec` is the last point minus the first point. One far point therefore gave a short recording a
long baseline, and the rate of that one point was quotable. All input here is made up.
"""

from __future__ import annotations

import random

import clock_offset as co
import pytest


def _even(n, span, floor_ms=5.0):
    """`n` points spread evenly over `span` seconds, on a flat floor. Each five points touch it."""
    return [(i * span / (n - 1), floor_ms + (i % 5)) for i in range(n)]


def _cluster(seed=3):
    r = random.Random(seed)
    return [(i * 1.0, 5.0 + abs(r.gauss(0, 4))) for i in range(999)]


@pytest.mark.parametrize("seed", [3, 4, 5])
def test_one_far_point_does_not_make_a_short_recording_quotable(seed):
    """999 points in 17 minutes at a true 0 ppm, and one point at 8 h that is 300 ms early."""
    r = co.estimate(_cluster(seed) + [(28800.0, -295.0)])
    assert r["ok"] and r["certified"] is True, r
    assert r["span_sec"] == 28800.0, r
    assert r["span_mid80_sec"] == 801.0, r
    assert r["slope_ppm"] == pytest.approx(-10.42, abs=0.05), r  # the rate of the one point
    assert r["skew_quotable"] is False, r
    assert r["offset_ms"] is not None, r  # the offset is still what the envelope measured


def test_the_short_recording_alone_was_never_quotable():
    r = co.estimate(_cluster())
    assert r["skew_quotable"] is False and r["span_mid80_sec"] == 800.0, r


@pytest.mark.parametrize("n", [100, 101, 1000, 3601])
def test_an_even_hour_of_points_stays_quotable(n):
    """The same share on both sides of the rule, so the floor of the span is still one even hour."""
    r = co.estimate(_even(n, 3600.0))
    assert r["certified"] is True and r["span_sec"] == 3600.0, r
    assert r["skew_quotable"] is True, r


def test_the_cover_is_exactly_the_share_at_101_even_points():
    """101 points give 100 steps, so the middle 80 % is 80 steps: 2880 s, the limit itself."""
    r = co.estimate(_even(101, 3600.0))
    assert r["span_mid80_sec"] == 2880.0 == co.SPAN_COVER_SHARE * co.SPAN_MIN_SEC, r
    assert r["skew_quotable"] is True, r


def test_the_cover_cuts_a_tenth_of_the_steps_at_each_end():
    """Points at whole seconds 0..1000 plus a far end: the cut is at index 100 and at index 901."""
    pts = [(float(i), 5.0 + (i % 5)) for i in range(1001)] + [(50000.0, 5.0)]
    r = co.estimate(pts)
    assert r["n"] == 1002 and r["span_mid80_sec"] == 801.0, r


def test_one_step_below_the_share_is_not_quotable():
    """An even hour, and the points of the last tenth moved into the middle: the cover is below 2880 s."""
    pts = _even(1000, 3600.0)
    short = sorted(pts[:890] + [(1800.0 + i * 0.001, 5.0 + (i % 5)) for i in range(109)] + [pts[-1]])
    r = co.estimate(short)
    assert r["certified"] is True and r["span_sec"] == 3600.0, r
    assert r["span_mid80_sec"] < co.SPAN_COVER_SHARE * co.SPAN_MIN_SEC, r
    assert r["skew_quotable"] is False, r


def test_a_good_cover_does_not_replace_the_span_floor():
    """The first and the last point are 3599 s apart and the middle covers 3094 s: still not a rate."""
    mid = [(100.0 + i * 3400.0 / 89, 5.0 + (i % 5)) for i in range(90)]
    pts = [(0.0 + i * 0.001, 5.0) for i in range(5)] + mid + [(3599.0 - i * 0.001, 5.0) for i in range(5)]
    r = co.estimate(sorted(pts))
    assert r["certified"] is True and r["span_sec"] == 3599.0, r
    assert r["span_mid80_sec"] >= co.SPAN_COVER_SHARE * co.SPAN_MIN_SEC, r
    assert r["skew_quotable"] is False, r


def test_two_groups_of_points_at_the_two_ends_stay_quotable():
    """Half of the points at each end of 8 h do measure a rate over 8 h, and the flag says so."""
    a = [(i * 1.0, 5.0 + (i % 5)) for i in range(500)]
    b = [(28300.0 + i * 1.0, 5.0 + (i % 5)) for i in range(500)]
    r = co.estimate(a + b)
    assert r["certified"] is True and r["span_mid80_sec"] == 28601.0, r
    assert r["skew_quotable"] is True, r


def test_an_uncertified_estimate_with_a_full_cover_is_not_quotable():
    pts = _even(1000, 28800.0)
    step = [(t, d + (2000.0 if i >= 500 else 0.0)) for i, (t, d) in enumerate(pts)]
    r = co.estimate(step)
    assert r["certified"] is False and r["span_mid80_sec"] >= 2880.0, r
    assert r["skew_quotable"] is False, r


def test_the_cover_is_given_to_a_tenth_of_a_second():
    """801 of 999 even steps over one hour: 2886.486 s, printed as 2886.5."""
    assert co.estimate(_even(1000, 3600.0))["span_mid80_sec"] == 2886.5
