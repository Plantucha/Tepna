# tepna-capture — tests/test_allan_reasons_and_cuts.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Five absence faults of `allan.py` (board #23224 findings 2 to 6, ruling #23247).

2. A sample time that goes back, or that is `None` or not finite, is a cut.
3. A series with no finite sample says `no-finite-sample`, not `too-few-taus`.
4. A `None` classification has a reason beside it, for ADEV and for MDEV.
5. `mtie.flat` is `None` when the ratio is 0/0.
6. `noise_id` gives a reason for each cause, never a bare `None`.

Each part has a leg that failed before and a control. The last test holds a clean series: each of its
values is the value from before. All series are made up.
"""

import os
import random
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import allan  # noqa: E402

N, HALF = 4000, 2000
NAN, INF = float("nan"), float("inf")


def _white_pm(n=N, sigma=1.0, seed=21):
    rng = random.Random(seed)
    return [rng.gauss(0.0, sigma) for _ in range(n)]


def _stepped(step=500.0):
    return [v + (step if i >= HALF else 0.0) for i, v in enumerate(_white_pm())]


def _forward_hole():
    return [float(i) + (600.0 if i >= HALF else 0.0) for i in range(N)]


def _refusal(reason, differences=0, rho=None):
    return {
        "alpha": None,
        "noise": None,
        "ok": False,
        "reason": reason,
        "raw_alpha": None,
        "differences": differences,
        "rho": rho,
    }


# ── 2 · a time that goes back, or that is absent, is a cut ──────────────────────────────────────────


def test_a_time_that_goes_back_is_a_cut():
    ts = [float(i) - (600.0 if i >= HALF else 0.0) for i in range(N)]
    assert allan.segments_by_gap(ts) == [(0, HALF), (HALF, N)]


def test_a_step_back_gives_the_record_of_the_same_series_with_a_forward_hole():
    """The phase has a step of 500 at sample 2,000. With the times going back there, the record said
    `pooled: false` and read the step as noise: ADEV named `white-frequency`."""
    ph = _stepped()
    back = allan.stability(ph, 1.0, 64.0, [float(i) - (600.0 if i >= HALF else 0.0) for i in range(N)])
    fwd = allan.stability(ph, 1.0, 64.0, _forward_hole())
    assert (back["pooled"], back["segments"], back["dropped_intervals"]) == (True, 2, 1)
    assert back == fwd
    assert back["classification"]["noise"] == "white/flicker-phase"


@pytest.mark.parametrize("bad", [None, NAN, INF, -INF])
def test_an_absent_time_is_a_cut_on_each_side_of_it(bad):
    ts = [float(i) for i in range(100)]
    ts[40] = bad
    assert allan.segments_by_gap(ts) == [(0, 40), (40, 41), (41, 100)]


@pytest.mark.parametrize("bad", [None, NAN])
def test_an_absent_time_at_a_step_keeps_the_step_out_of_the_record(bad):
    ph = _stepped()
    ts = [float(i) for i in range(N)]
    ts[HALF] = bad
    got = allan.stability(ph, 1.0, 64.0, ts)
    assert (got["pooled"], got["segments"], got["dropped_intervals"]) == (True, 3, 2)
    assert got["classification"]["noise"] == "white/flicker-phase"
    assert got["mtie"]["ms"] < 20.0, "the step of 500 is in no window"


def test_an_absent_time_at_the_first_and_the_last_place_is_a_cut():
    ts = [None] + [float(i) for i in range(1, 49)] + [NAN]
    assert allan.segments_by_gap(ts) == [(0, 1), (1, 49), (49, 50)]


def test_times_that_are_all_absent_are_each_a_run_of_their_own():
    assert allan.segments_by_gap([None] * 5) == [(i, i + 1) for i in range(5)]


def test_a_step_back_is_cut_also_with_too_few_forward_intervals_for_a_median():
    # one forward interval only: no median, and the step back is cut all the same
    assert allan.segments_by_gap([10.0, 11.0, 5.0]) == [(0, 2), (2, 3)]
    # a forward interval of any size is NOT cut with no median to compare it with
    assert allan.segments_by_gap([10.0, 10.0, 500.0]) == [(0, 3)]


def test_controls_an_interval_of_zero_and_a_regular_axis_are_one_run():
    assert allan.segments_by_gap([float(i) for i in range(50)]) == [(0, 50)]
    ts = [float(i) for i in range(50)]
    ts[20] = ts[19]  # the same instant two times: not a step back
    assert allan.segments_by_gap(ts) == [(0, 50)]
    assert allan.segments_by_gap(_forward_hole()) == [(0, HALF), (HALF, N)]
    assert allan.segments_by_gap([1.0, None]) == [(0, 2)], "under 3 samples the answer is one run, as before"


# ── 3 · no finite sample has its own reason ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("phase", [[], None, [None] * 4000, [NAN] * 50, [INF, -INF, None, NAN]])
def test_a_series_with_no_finite_sample_says_so(phase):
    got = allan.stability(phase, 1.0)
    assert got == {
        "ok": False,
        "reason": "no-finite-sample",
        "taus": 0,
        "segments": 1,
        "dropped_intervals": 0,
        "pooled": False,
    }


def test_controls_a_short_series_and_the_two_tau0_causes_keep_their_reasons():
    assert allan.stability([1.0, 2.0, 4.0], 1.0)["reason"] == "too-few-taus"
    assert allan.stability([1.0], 1.0)["reason"] == "too-few-taus", "one finite sample is a short series"
    assert allan.stability([], None)["reason"] == "no-tau0"
    assert allan.stability([], 0)["reason"] == "zero-extent-axis"
    assert allan.stability(_white_pm(400), None)["reason"] == "no-tau0"


# ── 4 · a null classification carries a reason ──────────────────────────────────────────────────────


def test_a_series_of_two_levels_has_a_reason_beside_each_null_classification():
    """0, 1, 0, 1 …: ADEV is above 0 at tau 1 and exactly 0 at each longer tau. `slope` needs 3 taus
    above 0, so both classifications are `None`. Nothing said why."""
    got = allan.stability([float(i % 2) for i in range(N)], 1.0)
    assert got["ok"] is True and got["taus"] >= 3
    assert got["classification"] is None and got["mdev_classification"] is None
    assert got["classification_reason"] == "fewer-than-3-taus-above-zero"
    assert got["mdev_classification_reason"] == "fewer-than-3-taus-above-zero"


def test_a_period_of_four_has_the_same_reason():
    got = allan.stability([float((0, 1, 0, -1)[i % 4]) for i in range(N)], 1.0)
    assert got["classification"] is None
    assert got["classification_reason"] == "fewer-than-3-taus-above-zero"


def test_a_constant_series_keeps_its_flat_record_and_has_no_adev_reason():
    got = allan.stability([3.0] * 400, 1.0)
    assert got["classification"]["noise"] is None and got["classification"]["slope"] is None
    assert got["classification_reason"] is None, "the flat record is a classification"
    assert got["mdev_classification"] is None
    assert got["mdev_classification_reason"] == "fewer-than-3-taus-above-zero"


def test_identify_names_a_short_curve_and_a_curve_of_zeros_apart():
    short = [{"tau": 1.0, "adev": 2.0, "n": 9}, {"tau": 2.0, "adev": 1.0, "n": 9}]
    zeros = [{"tau": float(t), "mdev": 0.0, "n": 9} for t in (1, 2, 4, 8)]
    got = allan.identify([], 1.0, short, zeros)
    assert got["adev"] is None and got["mdev"] is None
    assert got["reasons"] == {"adev": "fewer-than-3-taus", "mdev": "fewer-than-3-taus-above-zero"}
    assert allan._unclassified([], "adev") == "fewer-than-3-taus"
    assert allan._unclassified(zeros[:3], "mdev") == "fewer-than-3-taus-above-zero"
    assert allan._unclassified(zeros[:2], "mdev") == "fewer-than-3-taus"


def test_control_a_clean_series_has_two_classifications_and_no_reason():
    got = allan.stability(_white_pm(), 1.0)
    assert got["classification"]["noise"] == "white/flicker-phase"
    assert got["mdev_classification"]["noise"] == "white-phase"
    assert got["classification_reason"] is None and got["mdev_classification_reason"] is None
    assert allan.identify(_white_pm(), 1.0)["reasons"] == {"adev": None, "mdev": None}


# ── 5 · mtie.flat is null on 0/0 ────────────────────────────────────────────────────────────────────


def test_a_constant_series_has_no_flat_answer():
    got = allan.stability([3.0] * 400, 1.0)["mtie"]
    assert got["ms"] == 0.0 and got["ms_short"] == 0.0
    assert got["flat"] is None


def test_mtie_summary_is_null_on_zero_over_zero_and_a_bool_on_each_other_curve():
    def curve(lo, hi):
        return [{"tau": 1.0, "mtie": lo, "n": 9}, {"tau": 8.0, "mtie": hi, "n": 9}]

    assert allan._mtie_summary(curve(0.0, 0.0))["flat"] is None
    assert allan._mtie_summary(curve(0.0, 5.0))["flat"] is False, "0 over 5 is a ratio: it grows with tau"
    assert allan._mtie_summary(curve(4.0, 5.0))["flat"] is False
    assert allan._mtie_summary(curve(4.6, 5.0))["flat"] is True
    assert allan._mtie_summary(curve(4.5, 5.0))["flat"] is False, "0.9 exactly is not above 0.9"
    assert allan._mtie_summary([]) is None


# ── 6 · noise_id gives a reason for each cause ──────────────────────────────────────────────────────


@pytest.mark.parametrize("phase", [[], [None] * 40, [NAN] * 33, [INF, None]])
def test_noise_id_with_no_finite_sample_says_so(phase):
    assert allan.noise_id(phase) == _refusal("no-finite-sample")


@pytest.mark.parametrize("n", [1, 20, 31])
def test_noise_id_on_a_short_series_says_too_few_samples(n):
    assert allan.noise_id(_white_pm(n)) == _refusal("too-few-samples")
    assert allan.noise_id(_white_pm(n) + [None, NAN]) == _refusal("too-few-samples"), "the count is of finite samples"


def test_noise_id_that_runs_out_of_samples_says_where_it_stopped():
    """A cubic of 34 samples is correlated through two differences: 34, 33, 32, and the next would
    be 31. It stopped at the second difference with a rho of 0.25 or more."""
    got = allan.noise_id([float(i) ** 3 for i in range(34)], dmax=99)
    assert got["reason"] == "too-few-samples-left-while-correlated"
    assert got["differences"] == 2 and got["rho"] >= 0.25
    assert got == _refusal("too-few-samples-left-while-correlated", 2, got["rho"])
    assert got["rho"] == round(got["rho"], 4)


def test_a_short_correlated_series_in_stability_has_a_lag1_reason():
    """33 samples of noise that was summed two times: correlated at 33 and at 32 samples, and the
    second difference would leave 31. `stability` has 3 taus there, so the record is `ok`."""
    rng = random.Random(5)
    x, rate, acc = [], 0.0, 0.0
    for _ in range(33):
        rate += rng.gauss(0.0, 1.0)
        acc += rate
        x.append(acc)
    got = allan.stability(x, 1.0)
    assert got["ok"] is True
    lag1 = got["lag1_noise"]
    assert lag1["noise"] is None and lag1["ok"] is False
    assert lag1["reason"] == "too-few-samples-left-while-correlated" and lag1["differences"] == 1


def test_controls_the_two_older_refusals_and_a_good_answer_keep_their_shape():
    assert allan.noise_id([2.0] * 64)["reason"] == "no-variance-in-the-phase-series"
    assert allan.noise_id([float(i) ** 4 for i in range(600)])["reason"] == "alpha-outside-the-named-power-laws"
    got = allan.noise_id(_white_pm())
    assert got == {"alpha": 2, "noise": "white-phase", "differences": 0, "rho": got["rho"]}


# ── a clean series keeps each value ─────────────────────────────────────────────────────────────────

# `stability(_white_pm(), 1.0, 64.0, <regular times>)` at ba855d4f8, before these five additions.
_BEFORE = {
    "ok": True,
    "tau0": 1.0,
    "n": 4000,
    "span_s": 3999.0,
    "estimator": "overlapping-adev",
    "min_terms": 8,
    "span_multiple": 4.0,
    "version": "2026-12-24-pooled-all",
    "segments": 1,
    "dropped_intervals": 0,
    "pooled": False,
    "taus": 9,
    "tau_min": 1.0,
    "tau_max": 256.0,
    "adev_min": 0.0069175845823607664,
    "optimal_tau": 256.0,
    "at_longest": 0.0069175845823607664,
    "classification": {
        "slope": -0.9977056196198807,
        "slope_se": 0.002043231617948934,
        "n_tau": 9,
        "noise": "white/flicker-phase",
        "candidates": None,
        "meaning": "jitter — averages away fast",
    },
    "lag1_noise": {"alpha": 2, "noise": "white-phase", "differences": 0, "rho": 0.0017},
    "mtie": {"tau": 256.0, "ms": 6.239, "tau_short": 1.0, "ms_short": 5.452, "flat": False},
    "phase_noise": "white-phase",
    "mdev_classification": {
        "slope": -1.5125009875325017,
        "slope_se": 0.0065109641753423285,
        "n_tau": 9,
        "noise": "white-phase",
        "candidates": None,
        "meaning": "jitter, uncorrelated sample to sample — averages away fastest",
    },
    "tdev": {"tau": 64.0, "tdev": 0.11913824586610919, "n": 3809},
    "slope_se": 0.002043231617948934,
}


def test_a_clean_series_keeps_each_value_from_before():
    got = allan.stability(_white_pm(), 1.0, 64.0, [float(i) for i in range(N)])
    new = {"classification_reason": None, "mdev_classification_reason": None}
    assert {k: got[k] for k in new} == new
    assert {k: v for k, v in got.items() if k not in new and k != "curve"} == _BEFORE
    assert got == allan.stability(_white_pm(), 1.0, 64.0), "and the times of a regular axis change nothing"
