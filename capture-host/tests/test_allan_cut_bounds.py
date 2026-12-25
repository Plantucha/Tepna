# tepna-capture — tests/test_allan_cut_bounds.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The bounds of the gap cut in `allan.py`, each one at the value where it changes the answer.

The mutation run of PR #8819 named these lines: a change to each one left the suite green. All
series here are made up.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import allan  # noqa: E402


# ── segments_by_gap ─────────────────────────────────────────────────────────────────────────────────
def test_the_default_k_is_4_so_an_interval_of_4_5_medians_is_a_hole():
    assert allan.segments_by_gap([0, 1, 2, 3, 4, 5, 9.5, 10.5, 11.5]) == [(0, 6), (6, 9)]


def test_an_interval_of_exactly_k_medians_is_not_a_hole():
    assert allan.segments_by_gap([0, 1, 2, 3, 7]) == [(0, 5)]
    assert allan.segments_by_gap([0, 1, 2, 3, 7.5]) == [(0, 4), (4, 5)]


def test_an_interval_of_0_is_not_in_the_median():
    """Five equal times give four intervals of 0. With them in the median the median is 0, and then
    each interval above 0 is a hole."""
    assert allan.segments_by_gap([0, 0, 0, 0, 0, 1, 2, 10]) == [(0, 7), (7, 8)]


def test_the_median_of_an_even_count_is_the_upper_middle_interval():
    """Intervals 1, 1, 1, 5, 5, 5: the median is 5, so an interval of 5 is no hole. With the lower
    value 1 as the median, each interval of 5 is a hole."""
    assert allan.segments_by_gap([0, 1, 2, 3, 8, 13, 18]) == [(0, 7)]


def test_two_forward_intervals_are_enough_for_a_median():
    """Intervals 1 and 2 with k = 0.5: the median is 2, and only the interval of 2 is above 1."""
    assert allan.segments_by_gap([0, 1, 3], 0.5) == [(0, 2), (2, 3)]


# ── _mtie_within_runs, _mtie_summary ────────────────────────────────────────────────────────────────
def test_the_largest_excursion_of_the_runs_can_be_below_1():
    x = [0.01 * (i % 2) for i in range(80)]
    got = allan._mtie_within_runs(x, 1.0, [(0, 40), (40, 80)])
    assert got[0] == {"tau": 1.0, "mtie": 0.01, "n": 78}
    assert [p["mtie"] for p in got] == [0.01] * len(got)


def test_a_worst_case_between_0_and_1_has_a_flat_verdict():
    one = {"tau": 1.0, "mtie": 0.5, "n": 4}
    assert allan._mtie_summary([one, {"tau": 2.0, "mtie": 0.5, "n": 3}])["flat"] is True
    assert allan._mtie_summary([{"tau": 1.0, "mtie": 0.1, "n": 4}, {"tau": 2.0, "mtie": 0.5, "n": 3}])["flat"] is False
    assert allan._mtie_summary([one, {"tau": 2.0, "mtie": 1.0, "n": 3}])["flat"] is False


# ── noise_id ────────────────────────────────────────────────────────────────────────────────────────
def test_a_correlated_series_too_short_to_difference_gives_its_rho():
    x = [float(i * i) for i in range(32)]
    r1 = allan._lag1_acf(x)
    got = allan.noise_id(x)
    assert got["reason"] == "too-few-samples-left-while-correlated"
    assert got["differences"] == 0
    assert got["rho"] == round(r1 / (1.0 + r1), 4) == 0.4743


# ── stability with ONE run ──────────────────────────────────────────────────────────────────────────
def _series(seed, n):
    out, s = [], seed
    for _ in range(n):
        s = (s * 1103515245 + 12345) % 2147483648
        out.append((s % 2001 - 1000) / 100.0)
    return out


def test_one_run_gives_the_TDEV_of_the_full_series_bit_for_bit():
    """With one run `stability` does not pool. The pool of one run is the same value in exact
    arithmetic, but `sqrt(v * v * n / n)` is not `v` in each float: for this series it differs in the
    last place. So an equal value here shows that the one-run arm did the work."""
    x = _series(5, 64)
    direct = allan.tdev(x, 1.0, [4.0])
    assert allan._pooled(allan.tdev, "tdev", x, 1.0, [(0, 64)], [4.0]) != direct, "the series must separate the arms"
    for times in (None, [float(i) for i in range(64)]):
        rec = allan.stability(x, 1.0, tdev_tau=4.0, sample_times=times)
        assert rec["segments"] == 1
        assert rec["tdev"] == direct[0]
