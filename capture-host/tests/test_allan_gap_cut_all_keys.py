# tepna-capture — tests/test_allan_gap_cut_all_keys.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`allan.stability` cuts a series at each hole for EVERY key, not only for the ADEV curve.

The record says `segments` and `pooled` one time. Before, only the ADEV curve used the runs. The MDEV
behind `phase_noise`, the TDEV, `lag1_noise` and the MTIE read the series with each hole closed. A step
across a hole of one hour was then a step in one sample interval to them (board #23178 G1).

All series here are made up: seeded white phase noise, a ramp, a random walk.
"""

import math
import os
import random
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import allan  # noqa: E402

N, HALF, HOLE_S, SIGMA_MS = 4000, 2000, 3600.0, 5.0


def _white_pm(n=N, sigma=SIGMA_MS, seed=21):
    rng = random.Random(seed)
    return [rng.gauss(0.0, sigma) for _ in range(n)]


def _with_hole(step_ms, at=HALF, n=N):
    """White phase noise of 5 ms at 1 s. One hole of 3,600 s is at `at`, with a step across it."""
    ph = [v + (step_ms if i >= at else 0.0) for i, v in enumerate(_white_pm(n))]
    ts = [float(i) + (HOLE_S if i >= at else 0.0) for i in range(n)]
    return ph, ts


# ── the table of the finding: the step across the hole is in no key ─────────────────────────────────
@pytest.mark.parametrize("step_ms", [0.0, 100.0, 500.0])
def test_a_step_across_a_hole_changes_no_key_of_the_record(step_ms):
    """The second run is the same noise plus a constant, and each estimator ignores a constant. The
    record with the step must thus be the record without it, to the float residue of the sums."""
    ph0, ts = _with_hole(0.0)
    ph, _ = _with_hole(step_ms)
    base = allan.stability(ph0, 1.0, 60.0, sample_times=ts)
    got = allan.stability(ph, 1.0, 60.0, sample_times=ts)
    assert got["pooled"] is True and got["segments"] == 2
    assert got["tdev"]["tau"] == 60.0 and got["tdev"]["n"] == base["tdev"]["n"]
    assert got["tdev"]["tdev"] == pytest.approx(base["tdev"]["tdev"], rel=1e-9)
    assert got["tdev"]["tdev"] < 1.5, "white phase noise of 5 ms gives a TDEV below 1.5 ms at 60 s"
    assert got["phase_noise"] == "white-phase"
    assert got["mdev_classification"]["noise"] == "white-phase"
    assert got["mdev_classification"]["slope"] == pytest.approx(base["mdev_classification"]["slope"], rel=1e-6)
    assert got["lag1_noise"]["noise"] == base["lag1_noise"]["noise"] == "white-phase"
    assert got["mtie"]["ms"] == pytest.approx(base["mtie"]["ms"], abs=0.002)
    assert got["mtie"]["ms"] < 60.0, "the step of the hole is not in a window that stays in one run"


def test_without_sample_instants_the_hole_is_closed_and_the_record_says_so():
    """The other side of the same fact, so that the test above cannot pass on a series with no effect:
    the same samples with no instants give one run, `pooled: False`, and the step is in each key."""
    ph, ts = _with_hole(500.0)
    cut = allan.stability(ph, 1.0, 60.0, sample_times=ts)
    closed = allan.stability(ph, 1.0, 60.0)
    assert closed["pooled"] is False and closed["segments"] == 1
    assert closed["tdev"]["tdev"] > 10 * cut["tdev"]["tdev"]
    assert closed["phase_noise"] is None
    assert closed["mtie"]["ms"] > 500.0 > cut["mtie"]["ms"]


# ── each pooled value against the two runs, computed directly ───────────────────────────────────────
def test_the_pooled_tdev_is_the_n_weighted_mean_square_of_the_runs():
    ph, ts = _with_hole(500.0, at=1500)  # two runs of DIFFERENT length, so that the weights count
    a, b = ph[:1500], ph[1500:]
    (ta,), (tb,) = allan.tdev(a, 1.0, [60.0]), allan.tdev(b, 1.0, [60.0])
    assert ta["n"] != tb["n"]
    want = math.sqrt((ta["tdev"] ** 2 * ta["n"] + tb["tdev"] ** 2 * tb["n"]) / (ta["n"] + tb["n"]))
    got = allan.stability(ph, 1.0, 60.0, sample_times=ts)["tdev"]
    assert got == {"tau": 60.0, "tdev": pytest.approx(want, rel=1e-12), "n": ta["n"] + tb["n"]}


def test_pooled_gives_each_tau_that_a_run_can_hold_in_order_and_no_other():
    ph, _ = _with_hole(0.0, at=1500)
    runs = [(0, 1500), (1500, N)]
    got = allan._pooled(allan.mdev, "mdev", ph, 1.0, runs)
    short, long_ = allan.mdev(ph[:1500], 1.0), allan.mdev(ph[1500:], 1.0)
    assert [p["tau"] for p in got] == sorted({p["tau"] for p in short + long_})
    assert len(long_) > len(short), "the fixture needs a tau that only the longer run can hold"
    top = got[-1]
    assert top == {"tau": long_[-1]["tau"], "mdev": pytest.approx(long_[-1]["mdev"], rel=1e-12), "n": long_[-1]["n"]}
    first = got[0]
    assert first["n"] == short[0]["n"] + long_[0]["n"]
    want = math.sqrt((short[0]["mdev"] ** 2 * short[0]["n"] + long_[0]["mdev"] ** 2 * long_[0]["n"]) / first["n"])
    assert first["mdev"] == pytest.approx(want, rel=1e-12)


def test_the_phase_type_comes_from_the_pooled_mdev_curve():
    ph, ts = _with_hole(500.0, at=1500)
    pooled = allan._pooled(allan.mdev, "mdev", ph, 1.0, [(0, 1500), (1500, N)])
    want = allan.classify_mdev(allan.slope(pooled, "mdev"), allan.slope_se(pooled, "mdev"), len(pooled))
    got = allan.stability(ph, 1.0, sample_times=ts)
    assert got["mdev_classification"] == want


def test_identify_uses_an_mdev_curve_that_the_caller_gives():
    ph = _white_pm()
    plain = allan.identify(ph, 1.0)
    assert plain["phase_noise"] == "white-phase"
    flicker_like = [{"tau": float(2**k), "mdev": 1.0 / 2**k, "n": 100} for k in range(8)]  # slope −1
    got = allan.identify(ph, 1.0, None, flicker_like)
    assert got["taus"]["mdev"] == 8 and got["mdev"]["noise"] == "flicker-phase"
    assert got["phase_noise"] == "flicker-phase"
    assert got["adev"] == plain["adev"]


def test_the_mtie_is_the_largest_of_the_runs_and_the_longest_window_is_of_the_longest_run():
    rng = random.Random(4)
    quiet = [rng.gauss(0.0, 1.0) for _ in range(1500)]
    loud = [rng.gauss(0.0, 9.0) + 300.0 for _ in range(600)]  # the SHORT run holds the large spread
    ph = quiet + loud
    runs = [(0, 1500), (1500, 2100)]
    got = allan._mtie_within_runs(ph, 1.0, runs)
    mq, ml = allan.mtie(quiet, 1.0), allan.mtie(loud, 1.0)
    assert len(mq) > len(ml)
    assert [p["tau"] for p in got] == [p["tau"] for p in mq]
    assert got[0] == {"tau": 1.0, "mtie": max(mq[0]["mtie"], ml[0]["mtie"]), "n": mq[0]["n"] + ml[0]["n"]}
    assert got[0]["mtie"] == ml[0]["mtie"] > mq[0]["mtie"]
    assert got[-1] == mq[-1], "only the long run has a window of this length"
    ts = [float(i) + (HOLE_S if i >= 1500 else 0.0) for i in range(2100)]
    s = allan.stability(ph, 1.0, sample_times=ts)
    assert s["mtie"] == allan._mtie_summary(got)
    assert s["mtie"]["ms"] < 100.0, "the 300 ms step of the hole is in no window"


def test_lag1_noise_is_that_of_the_longest_run():
    rng = random.Random(8)
    white = [rng.gauss(0.0, 1.0) for _ in range(900)]
    walk = [0.0]
    for _ in range(2999):
        walk.append(walk[-1] + rng.gauss(0.0, 1.0))
    assert allan.noise_id(white)["noise"] != allan.noise_id(walk)["noise"]
    for ph, at, longest in ((white + walk, 900, walk), (walk + white, 3000, walk)):
        ts = [float(i) + (HOLE_S if i >= at else 0.0) for i in range(len(ph))]
        s = allan.stability(ph, 1.0, sample_times=ts)
        assert s["segments"] == 2
        assert s["lag1_noise"] == allan.noise_id(longest)


def test_with_two_runs_of_one_length_lag1_noise_is_that_of_the_first():
    rng = random.Random(9)
    white = [rng.gauss(0.0, 1.0) for _ in range(1500)]
    walk = [0.0]
    for _ in range(1499):
        walk.append(walk[-1] + rng.gauss(0.0, 1.0))
    ts = [float(i) + (HOLE_S if i >= 1500 else 0.0) for i in range(3000)]
    assert allan.stability(white + walk, 1.0, sample_times=ts)["lag1_noise"] == allan.noise_id(white)
    assert allan.stability(walk + white, 1.0, sample_times=ts)["lag1_noise"] == allan.noise_id(walk)


def test_a_tdev_tau_that_no_run_can_hold_gives_none_and_not_the_value_of_the_closed_series():
    ph, ts = _with_hole(500.0)
    assert allan.tdev(ph, 1.0, [1000.0]), "the closed series can hold this tau"
    assert allan.tdev(ph[:HALF], 1.0, [1000.0]) == []
    assert allan.stability(ph, 1.0, 1000.0, sample_times=ts)["tdev"] is None


# ── the control: no hole, each value stays ──────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "times",
    [
        None,
        [float(i) for i in range(N)],  # instants with no hole
        [float(i) for i in range(N - 1)],  # a count that is not the count of the samples
    ],
)
def test_a_series_with_no_hole_keeps_each_value(times):
    ph = [v + (500.0 if i >= HALF else 0.0) for i, v in enumerate(_white_pm())]
    got = allan.stability(ph, 1.0, 60.0, sample_times=times)
    assert got["segments"] == 1 and got["pooled"] is False
    ident = allan.identify(ph, 1.0, allan.adev(ph, 1.0))
    assert got["tdev"] == allan.tdev(ph, 1.0, [60.0])[0]
    assert got["lag1_noise"] == allan.noise_id(ph)
    assert got["mtie"] == allan._mtie_summary(allan.mtie(ph, 1.0))
    assert got["phase_noise"] == ident["phase_noise"] and got["mdev_classification"] == ident["mdev"]
    assert got["curve"] == [{"tau": round(p["tau"], 4), "adev": p["adev"], "n": p["n"]} for p in allan.adev(ph, 1.0)]


def test_the_runs_are_those_of_the_adev_cut():
    ph, ts = _with_hole(0.0)
    assert allan._gap_runs(ph, ts, 4.0) == allan.segments_by_gap(ts, 4.0) == [(0, HALF), (HALF, N)]
    assert allan._gap_runs(ph, ts, 4000.0) == [(0, N)], "the caller's k is used"
    assert allan._gap_runs(ph, None, 4.0) == [(0, N)]
    assert allan._gap_runs(ph, ts[:-1], 4.0) == [(0, N)]
    assert allan._gap_runs([], [], 4.0) == [(0, 0)]


def test_the_version_changed_with_the_meaning_of_the_keys():
    assert allan.STABILITY_VERSION == "2026-12-24-pooled-all"
