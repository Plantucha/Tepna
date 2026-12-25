# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`allan` — clock stability as a curve.

Known-answer tests against SYNTHESISED series whose noise type is known by construction, because the
whole value of this module is that the slope names a mechanism. A test that only checked "it returns a
number" would pass against a classifier that cannot tell drift from jitter — which is the one thing it
exists to do, so the separation is asserted explicitly.
"""

from __future__ import annotations

import pytest
import random

import allan

N = 20000
TAU0 = 1.0


def _white_pm(seed=7):
    """Phase itself is white → ADEV ~ tau^-1."""
    rng = random.Random(seed)
    return [rng.gauss(0, 1) for _ in range(N)]


def _white_fm(seed=7):
    """White FREQUENCY → phase is its integral, a random walk → ADEV ~ tau^-1/2."""
    rng = random.Random(seed)
    x = [0.0]
    for _ in range(N):
        x.append(x[-1] + rng.gauss(0, 1))
    return x


def _rw_fm(seed=7):
    """Frequency is itself a random walk → phase is a double integral → ADEV ~ tau^+1/2."""
    rng = random.Random(seed)
    f, x = 0.0, [0.0]
    for _ in range(N):
        f += rng.gauss(0, 0.01)
        x.append(x[-1] + f)
    return x


def _drift():
    """A constant frequency ramp → quadratic phase → ADEV ~ tau^+1."""
    return [0.5 * 1e-4 * (i**2) for i in range(N)]


def test_each_noise_type_recovers_its_own_slope():
    """The four canonical exponents, each within 0.1 of theory. Measured: -1.000 / -0.545 / +0.462 /
    +1.000 against -1 / -0.5 / +0.5 / +1."""
    for series, want in ((_white_pm(), -1.0), (_white_fm(), -0.5), (_rw_fm(), 0.5), (_drift(), 1.0)):
        sl = allan.slope(allan.adev(series, TAU0))
        assert abs(sl - want) < 0.1, f"slope {sl} for an expected {want}"


def test_the_classifier_separates_all_four():
    """ANTI-VACUITY. A classifier that returned one label for everything would satisfy any single-series
    test; what matters is that the four map to four DIFFERENT names."""
    names = [
        allan.classify(allan.slope(allan.adev(s, TAU0)))["noise"]
        for s in (_white_pm(), _white_fm(), _rw_fm(), _drift())
    ]
    assert len(set(names)) == 4, names
    assert names == ["white/flicker-phase", "white-frequency", "random-walk-frequency", "drift"]


def test_a_constant_offset_and_a_constant_rate_are_invisible():
    """The second difference kills both by construction, and that is the point: the 875.7 ms inter-device
    constant and the -20.86 ppm rate are separately measured and removable, so ADEV must measure only
    what is LEFT. If a rate leaked in here it would masquerade as drift."""
    base = _white_fm()
    offset = [v + 875.7 for v in base]
    ramp = [base[i] + 0.02086 * i for i in range(len(base))]  # a pure rate, in the same units
    a = allan.adev(base, TAU0)
    for variant in (offset, ramp):
        b = allan.adev(variant, TAU0)
        assert len(a) == len(b)
        for p, q in zip(a, b):
            assert abs(p["adev"] - q["adev"]) < 1e-6 * max(1.0, p["adev"]), (p, q)


def test_optimal_tau_is_the_longest_when_noise_falls_and_the_shortest_when_it_rises():
    """`optimal_tau` is the averaging window a measurement should use, so its direction must follow the
    slope: falling noise (white PM/FM) rewards long averaging, rising noise (random walk, drift) punishes
    it. Getting this backwards would recommend averaging straight through a drift."""
    fall = allan.stability(_white_fm(), TAU0)
    rise = allan.stability(_drift(), TAU0)
    assert fall["optimal_tau"] == fall["tau_max"], fall
    assert rise["optimal_tau"] == rise["tau_min"], rise


def test_refusals_return_no_curve_rather_than_a_thin_one():
    """A tau with a handful of terms has a confidence interval wider than the answer — reporting it is
    the failure this module exists to stop."""
    assert allan.adev([], 1.0) == []
    assert allan.adev([1.0, 2.0], 1.0) == []
    assert allan.adev([1.0] * 100, 0) == []
    assert allan.adev([1.0] * 100, -1) == []
    assert allan.slope([]) is None
    assert allan.slope([{"tau": 1, "adev": 1}, {"tau": 2, "adev": 1}]) is None, "two points are not a slope"
    assert allan.classify(None) is None
    r = allan.stability([1.0] * 30, 1.0)
    assert r["ok"] is False and r["reason"] == "too-few-taus"


def test_slope_needs_spread_in_tau():
    """All taus equal ⇒ no slope is defined; the denominator would be zero."""
    assert allan.slope([{"tau": 4, "adev": 1}, {"tau": 4, "adev": 2}, {"tau": 4, "adev": 3}]) is None


def test_non_finite_samples_are_dropped_not_defaulted():
    """A fabricated 0 in a phase series would read as a large excursion and inflate every tau."""
    good = _white_fm()
    dirty = good[:100] + [float("nan"), float("inf"), None] + good[100:]
    assert len(allan.adev(dirty, TAU0)) == len(allan.adev(good, TAU0))


def test_stability_reports_the_curve_and_the_classification_together():
    """A slope without the curve cannot be argued with, and the curve is what a later threshold would be
    set from — so both ship."""
    r = allan.stability(_white_fm(), TAU0)
    assert r["ok"] and r["taus"] >= 3
    assert r["tau_min"] < r["tau_max"]
    assert len(r["curve"]) == r["taus"]
    assert r["classification"]["noise"] == "white-frequency"
    assert all(p["n"] >= 8 for p in r["curve"]), "a tau with too few terms must not be reported"


def test_explicit_taus_are_honoured_and_impossible_ones_skipped():
    """A caller may name its own averaging times — but a tau below one sample interval, or one so long
    the series cannot supply `_MIN_TERMS` second differences, is DROPPED rather than reported thin. A
    thin tau is a number with a confidence interval wider than itself."""
    series = _white_fm()
    pts = allan.adev(series, TAU0, taus=[0.4, 1.0, 4.0, 1e9])
    got = [p["tau"] for p in pts]
    assert 0.4 not in got, "a tau below one sample interval rounds to m=0 and must be skipped"
    assert 1e9 not in got, "a tau longer than the series must be skipped, not reported"
    assert got == [1.0, 4.0], got
    assert all(p["n"] >= 8 for p in pts)


# ─── EXACT pins. The tolerance-based tests above assert the SHAPE of the answer; 39 arithmetic
#     mutations survived them (terms = n-3m, t = m/tau0, /1001.0, len(pairs)-2, …) because a slope
#     within 0.1 of theory is unchanged by a small arithmetic slip. These pin the VALUE, against a
#     second implementation written straight from the definition — the one thing a mutated copy of
#     the first cannot agree with.


def _reference_adev(x, tau0, m):
    """Overlapping ADEV at one m, written directly from the textbook formula and nothing else:
        sigma_y(tau) = sqrt( 1/(2(N-2m)tau^2) * SUM (x[i+2m] - 2x[i+m] + x[i])^2 ),  tau = m*tau0
    Deliberately independent of `allan.py` — same definition, different code."""
    n = len(x)
    terms = n - 2 * m
    acc = 0.0
    for i in range(terms):
        d = x[i + 2 * m] - 2.0 * x[i + m] + x[i]
        acc += d * d
    tau = m * tau0
    return (acc / (2.0 * terms)) ** 0.5 / tau


def test_adev_matches_an_independent_implementation_exactly():
    """Every tau, to 1e-12. Kills the arithmetic: a wrong `terms`, a `m/tau0` for `m*tau0`, a shifted
    second difference — each moves this and none of them moves a slope by 0.1."""
    x = _white_fm()
    pts = allan.adev(x, TAU0)
    assert len(pts) >= 5
    for p in pts:
        m = int(round(p["tau"] / TAU0))
        assert p["n"] == len(x) - 2 * m, f"terms wrong at m={m}: {p['n']}"
        assert p["tau"] == m * TAU0
        assert abs(p["adev"] - _reference_adev(x, TAU0, m)) < 1e-12 * max(1.0, p["adev"]), p


def test_adev_scales_exactly_with_tau0():
    """tau0 enters as a DIVISOR of the phase difference, so halving it doubles every sigma_y and the
    taus halve. A `m/tau0` or a dropped tau0 breaks this identity; a tolerance never sees it."""
    x = _white_fm()
    a = allan.adev(x, 1.0)
    b = allan.adev(x, 0.5)
    assert len(a) == len(b)
    for p, q in zip(a, b):
        assert abs(q["tau"] - p["tau"] / 2) < 1e-12
        assert abs(q["adev"] - p["adev"] * 2) < 1e-9 * p["adev"]


def test_octave_taus_are_exactly_powers_of_two_and_stop_where_the_series_does():
    """The ladder is 1,2,4,8,… tau0 — pinned exactly, since `m = 2`, `m *= 3` and an off-by-one in the
    stop condition all survive a test that only checks 'some taus came back'."""
    x = [0.0] * 1000
    x = _white_fm()[:1000]
    pts = allan.adev(x, 3.0)
    ms = [round(p["tau"] / 3.0) for p in pts]
    assert ms == [2**i for i in range(len(ms))], ms
    assert ms[0] == 1, "the ladder must start at one sample interval"
    # the stop is m <= n / (2 * _MIN_SPAN_MULTIPLE): with n=1000 that is m <= 125, so the last is 64
    assert ms[-1] == 64, ms
    assert all(p["n"] >= 8 for p in pts)


def test_slope_is_exact_on_a_log_linear_curve():
    """A curve that IS a power law has an exactly known slope, so the regression is pinned to 1e-12 —
    which catches `sum(ys) * k`, `(xs[i] + mx)`, `(ys[i] + my)` and `den <= 1`."""
    for want in (-1.0, -0.5, 0.0, 0.5, 1.0, 2.75):
        pts = [{"tau": t, "adev": 3.0 * t**want} for t in (1.0, 2.0, 4.0, 8.0, 16.0)]
        assert abs(allan.slope(pts) - want) < 1e-12, (want, allan.slope(pts))


def test_classify_boundaries_are_half_open_at_the_named_edges():
    """The edges are -0.75/-0.25/0.25/0.75 and the comparison is STRICT `<`, so a slope sitting exactly
    on an edge belongs to the HIGHER class. `<=` would silently move every boundary case."""
    assert allan.classify(-0.75)["noise"] == "white-frequency", "exactly on an edge goes up, not down"
    assert allan.classify(-0.7501)["noise"] == "white/flicker-phase"
    assert allan.classify(0.75)["noise"] == "drift"
    assert allan.classify(0.7499)["noise"] == "random-walk-frequency"
    assert allan.classify(-0.25)["noise"] == "flicker-frequency"
    assert allan.classify(0.25)["noise"] == "random-walk-frequency"


def test_adev_needs_three_samples_not_four_and_rejects_a_zero_tau0():
    """The guard is `n < 3` and `tau0 <= 0`, both exactly. A series of exactly 3 with a valid tau0 is
    ADMITTED (it yields no tau, but the guard is not what stops it), and tau0 = 0 is rejected while a
    tiny positive tau0 is not."""
    assert allan.adev([1.0, 2.0], 1.0) == []
    assert allan.adev([1.0, 2.0, 3.0], 1.0) == [], "3 samples pass the guard but support no tau"
    assert allan.adev(_white_fm(), 1e-9) != [], "a tiny POSITIVE tau0 is valid"
    assert allan.adev(_white_fm(), 0.0) == []
    assert allan.adev(_white_fm(), -1.0) == []


def test_adev_skips_a_too_long_tau_and_keeps_going():
    """`continue`, not `break`: an unsupportable tau in the middle of an explicit list must not
    truncate the ones after it."""
    pts = allan.adev(_white_fm(), TAU0, taus=[1.0, 1e9, 4.0])
    assert [p["tau"] for p in pts] == [1.0, 4.0], pts


def test_stability_needs_three_taus_exactly():
    """`len(pts) < 3` — a two-tau curve has no slope, a three-tau curve does."""
    x = _white_fm()
    assert (
        allan.stability(
            x,
            TAU0,
        )["ok"]
        is True
    )
    two = allan.adev(x, TAU0, taus=[1.0, 2.0])
    assert len(two) == 2 and allan.slope(two) is None


# ── the boundary refusal (2026-08-13) ──────────────────────────────────────────────────────────────
# `classify` named a noise type from a strict `<` against a POINT ESTIMATE, and rounded the slope in
# the returned record. So -0.7501 and -0.7500 printed identically with OPPOSITE types, and `meaning`
# flipped between "averages away" and "helps as sqrt(N)" — the field a caller branches on. Found while
# promoting the JS twin into clock.js; fixed in both lanes in one changeset so they cannot drift.


def test_boundary_slopes_differ_by_a_digit_the_output_used_to_hide():
    """Without an SE the two sides of an edge classify oppositely — the defect, kept as the control."""
    a = allan.classify(-0.7501)
    b = allan.classify(-0.7500)
    assert a["noise"] == "white/flicker-phase"
    assert b["noise"] == "white-frequency"
    # and the deciding digit is now VISIBLE, because slope is no longer rounded in the data
    assert a["slope"] == -0.7501 and b["slope"] == -0.75


def test_an_edge_inside_1_96_se_refuses_to_name_a_type():
    """The fix: an unsupportable distinction yields None, not a coin flip."""
    c = allan.classify(-0.75, 0.02)
    assert c["noise"] is None, c
    assert c["candidates"] == ["white/flicker-phase", "white-frequency"], c
    assert "not supported" in c["meaning"]


def test_noise_is_None_and_never_a_truthy_sentinel():
    """`'ambiguous'` would pass `if c["noise"]:` — the guard callers actually write — and so would
    reintroduce the bug inside its own fix."""
    c = allan.classify(-0.75, 0.02)
    assert c["noise"] is None
    assert not c["noise"]


def test_a_confident_slope_is_still_named():
    """The refusal must DISCRIMINATE. -1.007 with SE 0.003 is ~90 SEs from the nearest edge; a rule
    that refused here would be useless rather than cautious."""
    c = allan.classify(-1.007, 0.003)
    assert c["noise"] == "white/flicker-phase"
    assert c["candidates"] is None  # present-and-None on success, matching the JS twin


def test_slope_se_is_published_even_when_classification_succeeds():
    """A caller with a wider tolerance must be able to decide for itself, which requires the SE on the
    success path too — not only when the module already gave up."""
    st = allan.stability(_white_pm(), TAU0)
    assert st["slope_se"] is not None and st["slope_se"] > 0
    assert st["classification"]["noise"] is not None
    assert st["classification"]["slope_se"] == st["slope_se"]


def test_slope_is_unrounded_in_the_data():
    """Rounding in the DATA is the root cause: two records printing -0.75 with opposite labels. Round
    at display instead."""
    st = allan.stability(_white_pm(), TAU0)
    assert st["classification"]["slope"] == allan.slope(allan.adev(_white_pm(), TAU0))


def test_slope_se_needs_three_taus():
    """Two points fit any line, so their residual is identically zero and an SE from them would read as
    perfect confidence — the opposite of the truth. None, like `slope`."""
    assert allan.slope_se([{"tau": 1.0, "adev": 1.0}, {"tau": 2.0, "adev": 0.5}]) is None
    assert allan.slope_se([]) is None


def test_slope_se_refuses_a_degenerate_x_spread():
    """All taus equal ⇒ sxx == 0 ⇒ the slope is undefined, not infinite. Reachable only by hand: adev()
    never emits duplicate taus, which is exactly why the guard needs its own test rather than a
    fixture."""
    same = [{"tau": 4.0, "adev": 1.0}, {"tau": 4.0, "adev": 2.0}, {"tau": 4.0, "adev": 3.0}]
    assert allan.slope_se(same) is None


def test_a_straddle_of_the_TOP_edge_offers_drift_as_a_candidate():
    """The +0.75 edge is the open-ended one — drift sits ABOVE the table rather than in it, so the
    candidate list has to reach outside `_NOISE` to name it. A slope just under +0.75 with a wide SE
    cannot be separated from deterministic drift, and saying 'random-walk' there would be a guess."""
    c = allan.classify(0.74, 0.02)
    assert c["noise"] is None, c
    assert "drift" in c["candidates"], c


def test_se_zero_and_se_none_are_a_DECISION_not_a_fall_through():
    """Both skip the refusal, for OPPOSITE reasons, and the record keeps them apart.

    `None` means no SE was supplied — the caller gets the pre-SE contract. `0.0` means the log-log
    points fall exactly on a line, which a noiseless tau^-1 series really does produce; that is the one
    case where the exponent is known exactly, so refusing there would refuse the best-determined input
    there is. Pinned because they are one `if half:` apart and a later reader would otherwise have to
    guess whether the equality was intended.
    """
    a = allan.classify(-0.75, None)
    b = allan.classify(-0.75, 0.0)
    assert a["noise"] == b["noise"] == "white-frequency"
    # …and a reader can still tell which input produced it
    assert a["slope_se"] is None and b["slope_se"] == 0.0


def test_a_perfect_power_law_really_does_yield_zero_se():
    """The reachability that makes the case above worth pinning rather than dismissing."""
    pts = [{"tau": 2**k, "adev": 1.0 / (2**k)} for k in range(6)]
    assert allan.slope(pts) == -1.0
    assert allan.slope_se(pts) == 0.0


def test_n_tau_travels_with_the_classification():
    """A perfect fit on 3 taus and one on 12 both yield se 0.0 and are very different evidence — the SE
    divides by k-2, so three points lie on a line far more easily than twelve. `stability()` publishes
    `taus` at its own level, but a consumer holding only the classification dict could not tell them
    apart. Same shape as the rename problem, one FIELD short rather than one LAYER short."""
    st = allan.stability(_white_pm(), TAU0)
    assert st["classification"]["n_tau"] == st["taus"]
    assert allan.classify(-1.0, 0.0, 3)["n_tau"] == 3
    assert allan.classify(-1.0, 0.0)["n_tau"] is None


def test_the_1_96_multiplier_itself_is_pinned():
    """The whole refusal rests on 1.96, and nothing pinned it — a `2.96` mutant SURVIVED CI.

    The killing case has to sit in the band the two multipliers disagree about. Edge at -0.75, se 0.01:
    1.96*se = 0.0196 and 2.96*se = 0.0296, so a slope 0.025 away is OUTSIDE the real band and INSIDE
    the inflated one. Naming the type here is therefore only correct at 1.96.
    """
    c = allan.classify(-0.775, 0.01)
    assert c["noise"] == "white/flicker-phase", c  # 2.96 would have refused
    # …and the band is real: move just inside it and the refusal fires
    assert allan.classify(-0.765, 0.01)["noise"] is None


# ── the arithmetic itself, not just its shape (mutation survivors, 2026-08-13) ──────────────────────
# The diff-scoped mutation gate killed a dozen mutants in the code above that every existing test
# survived: `k - 2` -> `k + 2`, `len < 3` -> `< 4`, `sxx <= 0` -> `<= 1`, `_NOISE[-1]` -> `_NOISE[-2]`,
# and every `<` -> `<=` on the straddle test. The common gap: the tests asserted that a refusal happened
# and that an SE was positive, never WHICH NUMBER came out. A property that survives rescaling or an
# off-by-one cannot pin arithmetic — the same lesson the three-cornered-hat coefficient taught.


def test_slope_se_is_the_exact_OLS_value_not_merely_positive():
    """Pins `ss / (k - 2) / sxx`. `k + 2` and `k - 3` both survived "se > 0"; only the value kills them
    (and `k - 3` at k=3 divides by zero, which is its own signal)."""
    p3 = [{"tau": 1.0, "adev": 1.0}, {"tau": 2.0, "adev": 0.4}, {"tau": 4.0, "adev": 0.3}]
    assert allan.slope(p3) == pytest.approx(-0.8684827971, abs=1e-9)
    assert allan.slope_se(p3) == pytest.approx(0.2617967648, abs=1e-9)


def test_exactly_three_taus_is_ENOUGH_not_too_few():
    """`len(pts) < 3` -> `<= 3` / `< 4` both survived, because every test used either 2 (refused) or
    many (accepted) and none sat ON the minimum. Three is the least that can show curvature."""
    p3 = [{"tau": 1.0, "adev": 1.0}, {"tau": 2.0, "adev": 0.4}, {"tau": 4.0, "adev": 0.3}]
    assert allan.slope_se(p3) is not None
    assert allan.slope(p3) is not None


def test_a_small_but_nonzero_x_spread_is_still_usable():
    """`sxx <= 0` -> `sxx <= 1` survived: every fixture had a decade-wide tau ladder, so sxx > 1 always.
    A narrow ladder is unusual, not invalid — refusing it would discard a real curve."""
    tiny = [{"tau": 1.0, "adev": 1.0}, {"tau": 1.2, "adev": 0.9}, {"tau": 1.5, "adev": 0.8}]
    se = allan.slope_se(tiny)
    assert se is not None and se == pytest.approx(0.01425291409, abs=1e-9)


def test_drift_is_offered_only_from_the_TOP_edge():
    """`_NOISE[-1]` -> `_NOISE[-2]` / `_NOISE[+1]` survived: they change WHICH edge admits drift as a
    candidate. A CI reaching past +0.25 but not +0.75 must NOT offer drift."""
    c = allan.classify(0.2, 0.02)  # CI [0.16, 0.24] — clears +0.25, nowhere near +0.75
    assert c["noise"] is not None, c  # straddles nothing
    mid = allan.classify(0.24, 0.01)  # CI [0.2204, 0.2596] — straddles +0.25 only
    assert mid["noise"] is None
    assert "drift" not in mid["candidates"], mid
    top = allan.classify(0.74, 0.02)  # CI [0.7008, 0.7792] — straddles +0.75
    assert "drift" in top["candidates"], top


def test_a_CI_ENDING_exactly_on_an_edge_does_not_straddle_it():
    """Every `<` -> `<=` mutant on the straddle test survived, because no fixture landed a CI endpoint
    EXACTLY on a category edge. It is constructible: 1.96 * (0.25/1.96) is exactly 0.25, so a slope of
    0.0 puts both endpoints precisely on -0.25 and +0.25.

    The convention this pins is half-open — touching an edge is not crossing it. That is a real
    decision, not an accident: a CI that merely reaches a boundary has not shown the slope could be on
    the other side of it, and refusing there would refuse every fit whose error happens to end flush.
    """
    se = 0.25 / 1.96  # -> half == 0.25 exactly
    assert 1.96 * se == 0.25
    c = allan.classify(0.0, se)  # CI is exactly [-0.25, +0.25]
    assert c["noise"] is not None, c  # `<=` on either side would refuse here
    # …and a hair wider DOES straddle, so the boundary is where it claims to be
    assert allan.classify(0.0, se * 1.0001)["noise"] is None


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE REST OF THE FAMILY — MDEV / TDEV / HDEV.
#
# The point of each is a SEPARATION the incumbent cannot make, so each is tested by the separation and
# not by "returns a number": MDEV splits white from flicker phase noise where ADEV maps both to tau^-1,
# and HDEV is blind to the linear drift that ADEV reports. A test asserting only shape would pass
# against an implementation that computed ADEV three times.
# ══════════════════════════════════════════════════════════════════════════════════════════════════

import math


def test_mdev_splits_white_phase_from_flicker_where_adev_reports_one_arm():
    """THE headline capability. On white PM, ADEV gives tau^-1 and MDEV gives tau^-3/2 — the gap IS
    the discrimination, and it is why a second curve is computed at all."""
    x = _white_pm()
    assert allan.slope(allan.adev(x, TAU0)) == pytest.approx(-1.0, abs=0.05)
    assert allan.slope(allan.mdev(x, TAU0), "mdev") == pytest.approx(-1.5, abs=0.08)


def test_mdev_and_adev_agree_where_no_split_exists():
    """White FM is tau^-1/2 for BOTH. If MDEV disagreed here it would be measuring something else."""
    x = _white_fm()
    a = allan.slope(allan.adev(x, TAU0))
    m = allan.slope(allan.mdev(x, TAU0), "mdev")
    assert a == pytest.approx(-0.5, abs=0.12)
    assert m == pytest.approx(a, abs=0.12)


def test_hdev_is_blind_to_the_linear_drift_that_adev_reports():
    """HDEV's third difference annihilates a linear frequency drift; ADEV's second difference does
    not. On a PURE drift series ADEV must read +1 while HDEV must not — otherwise HDEV buys nothing
    over ADEV and the O2Ring's -3035 ppm ramp would keep masking the noise underneath it."""
    x = _drift()
    assert allan.slope(allan.adev(x, TAU0)) == pytest.approx(1.0, abs=0.05)
    assert allan.slope(allan.hdev(x, TAU0), "hdev") < 0.0


def test_tdev_is_exactly_mdev_scaled_by_tau_over_sqrt_three():
    x = _white_pm()
    m = allan.mdev(x, TAU0)
    t = allan.tdev(x, TAU0)
    assert [p["tau"] for p in t] == [p["tau"] for p in m]
    assert [p["n"] for p in t] == [p["n"] for p in m]
    for tp, mp in zip(t, m):
        assert tp["tdev"] == pytest.approx(mp["tau"] * mp["mdev"] / math.sqrt(3.0), rel=1e-12)


def test_tdev_of_an_unusable_series_is_empty_not_an_exception():
    assert allan.tdev([1.0, 2.0], TAU0) == []


def _reference_mdev(x, tau0, m):
    """Direct O(N*m) transcription of the definition — deliberately NOT the sliding window, so a
    windowing error cannot hide behind a test that reuses it."""
    n = len(x)
    terms = n - 3 * m + 1
    acc = 0.0
    for j in range(terms):
        s = 0.0
        for i in range(j, j + m):
            s += x[i + 2 * m] - 2.0 * x[i + m] + x[i]
        acc += s * s
    t = m * tau0
    return math.sqrt(acc / (2.0 * terms)) / (m * t)


def _reference_hdev(x, tau0, m):
    n = len(x)
    terms = n - 3 * m
    acc = 0.0
    for i in range(terms):
        d = x[i + 3 * m] - 3.0 * x[i + 2 * m] + 3.0 * x[i + m] - x[i]
        acc += d * d
    t = m * tau0
    return math.sqrt(acc / (6.0 * terms)) / t


def test_mdev_sliding_window_equals_the_direct_definition():
    """The O(N) inner sum is an optimisation, and an optimisation that changes the answer is a bug."""
    rng = random.Random(11)
    x = [rng.gauss(0, 1) for _ in range(400)]
    for m in (1, 2, 4, 8, 16):
        got = allan.mdev(x, TAU0, [m * TAU0])
        assert got[0]["mdev"] == pytest.approx(_reference_mdev(x, TAU0, m), rel=1e-9)


def test_hdev_matches_the_direct_definition():
    rng = random.Random(11)
    x = [rng.gauss(0, 1) for _ in range(400)]
    for m in (1, 2, 4, 8, 16):
        got = allan.hdev(x, TAU0, [m * TAU0])
        assert got[0]["hdev"] == pytest.approx(_reference_hdev(x, TAU0, m), rel=1e-12)


def test_each_estimator_reports_its_OWN_term_count():
    """MDEV needs N-3m+1 terms and HDEV N-3m, against ADEV's N-2m. Reusing ADEV's count would offer
    averaging times the other two cannot support — the thin estimate this module refuses to publish."""
    rng = random.Random(3)
    x = [rng.gauss(0, 1) for _ in range(200)]
    n, m = len(x), 8
    assert allan.adev(x, TAU0, [m * TAU0])[0]["n"] == n - 2 * m
    assert allan.mdev(x, TAU0, [m * TAU0])[0]["n"] == n - 3 * m + 1
    assert allan.hdev(x, TAU0, [m * TAU0])[0]["n"] == n - 3 * m


def test_mdev_and_hdev_stop_earlier_than_adev_on_a_short_series():
    """The consequence of the counts above: at a length where ADEV can still report a tau, the two
    third-difference estimators must decline it rather than report one built on too few terms."""
    rng = random.Random(5)
    x = [rng.gauss(0, 1) for _ in range(30)]
    long_tau = [11 * TAU0]
    assert allan.adev(x, TAU0, long_tau) != []
    assert allan.mdev(x, TAU0, long_tau) == []
    assert allan.hdev(x, TAU0, long_tau) == []


@pytest.mark.parametrize("fn", [allan.mdev, allan.hdev])
def test_short_series_and_bad_tau0_return_no_curve(fn):
    rng = random.Random(2)
    x = [rng.gauss(0, 1) for _ in range(64)]
    assert fn([1.0, 2.0, 3.0], TAU0) == []
    assert fn(x, 0) == []
    assert fn(x, -1.0) == []


@pytest.mark.parametrize("fn", [allan.mdev, allan.hdev])
def test_explicit_taus_below_one_sample_are_skipped_not_crashed(fn):
    rng = random.Random(4)
    x = [rng.gauss(0, 1) for _ in range(200)]
    assert fn(x, TAU0, [0.4 * TAU0]) == []
    assert len(fn(x, TAU0, [0.4 * TAU0, 2 * TAU0])) == 1


def test_non_finite_samples_are_dropped_by_every_estimator():
    rng = random.Random(9)
    clean = [rng.gauss(0, 1) for _ in range(200)]
    dirty = list(clean)
    dirty.insert(50, float("nan"))
    dirty.insert(120, None)
    for fn, key in ((allan.mdev, "mdev"), (allan.hdev, "hdev")):
        assert fn(dirty, TAU0, [4 * TAU0])[0][key] == pytest.approx(fn(clean, TAU0, [4 * TAU0])[0][key])


def test_classify_mdev_uses_the_mdev_table_and_reaches_a_DIFFERENT_verdict():
    """-1.4 is white PHASE under MDEV's exponents and the ambiguous phase arm under ADEV's. If the
    tables were shared, an MDEV curve would be labelled flicker phase every time."""
    assert allan.classify_mdev(-1.4)["noise"] == "white-phase"
    assert allan.classify(-1.4)["noise"] == "white/flicker-phase"
    assert allan.classify_mdev(-0.9)["noise"] == "flicker-phase"


def test_classify_mdev_still_names_drift_from_the_open_top():
    assert allan.classify_mdev(1.2)["noise"] == "drift"


def test_identify_resolves_the_arm_adev_cannot_split():
    r = allan.identify(_white_pm(), TAU0)
    assert r["adev"]["noise"] == "white/flicker-phase"
    assert r["mdev"]["noise"] == "white-phase"
    assert r["phase_noise"] == "white-phase"
    assert r["taus"]["adev"] > 0 and r["taus"]["mdev"] > 0


def test_identify_publishes_None_when_the_pair_licenses_no_split():
    """White FM is not on the ambiguous arm at all, so there is nothing to resolve — and the answer
    must be None rather than a truthy sentinel, for the reason `classify` documents."""
    r = allan.identify(_white_fm(), TAU0)
    assert r["adev"]["noise"] != "white/flicker-phase"
    assert r["phase_noise"] is None


def test_identify_on_a_series_too_short_to_classify_refuses_rather_than_guesses():
    r = allan.identify([1.0, 2.0, 3.0, 4.0], TAU0)
    assert r["adev"] is None
    assert r["mdev"] is None
    assert r["phase_noise"] is None
    assert r["taus"] == {"adev": 0, "mdev": 0}


def test_slope_reads_the_requested_key_and_defaults_to_adev():
    pts = [
        {"tau": 1.0, "adev": 1.0, "mdev": 2.0},
        {"tau": 2.0, "adev": 0.5, "mdev": 2.0},
        {"tau": 4.0, "adev": 0.25, "mdev": 2.0},
    ]
    assert allan.slope(pts) == pytest.approx(-1.0)
    assert allan.slope(pts, "mdev") == pytest.approx(0.0, abs=1e-12)
    assert allan.slope_se(pts, "mdev") == pytest.approx(0.0, abs=1e-12)


# ── MUTATION-DRIVEN additions. Each of these kills a mutant that the diff-scoped gate found alive on
# the lines above, i.e. a line whose edit NO existing assertion could observe. Written after the gate
# named them, not before — which is the honest order to record.


@pytest.mark.parametrize("fn,key", [(allan.mdev, "mdev"), (allan.hdev, "hdev")])
def test_mdev_and_hdev_scale_exactly_with_tau0(fn, key):
    """Every assertion above used tau0 = 1.0, where `tau/tau0` and `tau*tau0` are the SAME NUMBER and
    so are `m*tau0` and `m/tau0`. Two mutants lived in that blind spot. A deviation is a rate, so
    stretching the sample interval by k divides it by k at the corresponding tau."""
    rng = random.Random(21)
    x = [rng.gauss(0, 1) for _ in range(300)]
    base = fn(x, 1.0, [4.0])[0]
    for k in (0.5, 2.0, 10.0):
        got = fn(x, k, [4.0 * k])[0]
        assert got["tau"] == pytest.approx(4.0 * k)
        assert got["n"] == base["n"]
        assert got[key] == pytest.approx(base[key] / k, rel=1e-12)


def test_hdev_includes_a_tau_with_EXACTLY_the_minimum_terms():
    """`terms < _MIN_TERMS` vs `<=` differ on exactly one input: terms == _MIN_TERMS. n=11, m=1 gives
    n-3m = 8. Inclusive is correct — the constant is the minimum that IS acceptable."""
    rng = random.Random(31)
    x = [rng.gauss(0, 1) for _ in range(11)]
    got = allan.hdev(x, TAU0, [TAU0])
    assert len(got) == 1
    assert got[0]["n"] == allan._MIN_TERMS


def test_hdev_SKIPS_an_unsupportable_tau_and_keeps_going():
    """`continue` vs `break`: an unsupported tau must not abandon the rest of the ladder. Ordered
    worst-first so a `break` would return nothing at all."""
    rng = random.Random(32)
    x = [rng.gauss(0, 1) for _ in range(30)]
    got = allan.hdev(x, TAU0, [9 * TAU0, TAU0])
    assert [p["tau"] for p in got] == [TAU0]


def test_classify_mdev_forwards_the_se_and_so_can_still_REFUSE():
    """`classify_mdev` dropping `se` was invisible because no test passed one. Without the SE a slope
    on an MDEV edge is named; with it, the refusal must survive the delegation."""
    named = allan.classify_mdev(-1.25)
    assert named["noise"] is not None
    refused = allan.classify_mdev(-1.25, 0.20, 6)
    assert refused["noise"] is None
    assert refused["candidates"]


def test_classify_mdev_forwards_n_tau():
    assert allan.classify_mdev(-0.9, None, 7)["n_tau"] == 7


def test_identify_forwards_the_se_and_the_tau_COUNT_into_both_records():
    """Four mutants dropped `slope_se(a)` or `len(a)` from identify's classify calls and no assertion
    noticed, because only `noise` was ever read. The published record must carry both, or a caller
    cannot tell a confident classification from a bare one."""
    r = allan.identify(_white_pm(), TAU0)
    for lane in ("adev", "mdev"):
        assert r[lane]["slope_se"] is not None, lane
        assert r[lane]["slope_se"] > 0, lane
        assert r[lane]["n_tau"] == r["taus"][lane], lane


# ── SECOND mutation pass. The gate went 28 -> 16; these close the rest. Three of them kill mutants the
# module's own comment called "not worth a constructed double-exact fixture" — a short search over
# (slope, se) found exact-float killers for all three, so the fixture is three lines, not a project.


def test_mdev_includes_a_tau_with_EXACTLY_the_minimum_terms():
    """The mdev twin of the hdev case above — killed there, missed here on the first pass.
    mdev terms = n-3m+1, so n=10, m=1 gives exactly 8."""
    rng = random.Random(43)
    x = [rng.gauss(0, 1) for _ in range(10)]
    got = allan.mdev(x, TAU0, [TAU0])
    assert len(got) == 1
    assert got[0]["n"] == allan._MIN_TERMS


def test_mdev_SKIPS_an_unsupportable_tau_and_keeps_going():
    rng = random.Random(44)
    x = [rng.gauss(0, 1) for _ in range(30)]
    got = allan.mdev(x, TAU0, [9 * TAU0, TAU0])
    assert [p["tau"] for p in got] == [TAU0]


def test_the_ladder_INCLUDES_the_m_whose_term_count_is_exactly_the_minimum():
    """`>= _MIN_TERMS` vs `>`: at n=10, m=1 the ADEV term count is exactly 8. Inclusive is correct —
    _MIN_TERMS is the smallest count that IS acceptable, not the first that is not."""
    assert allan._octave_taus(10, 1.0) == [1.0]
    rng = random.Random(45)
    x = [rng.gauss(0, 1) for _ in range(10)]
    assert len(allan.adev(x, 1.0)) == 1


def test_the_ladder_INCLUDES_the_m_sitting_exactly_ON_the_span_cap():
    """`m <= n/(2*_MIN_SPAN_MULTIPLE)` vs `<`, and the 2.0 itself. At n=16 the cap is exactly 2, so
    m=2 must be included; tightening either the comparison or the constant drops it."""
    assert allan._octave_taus(16, 1.0) == [1.0, 2.0]
    rng = random.Random(46)
    x = [rng.gauss(0, 1) for _ in range(16)]
    assert [p["tau"] for p in allan.adev(x, 1.0)] == [1.0, 2.0]


def test_a_CI_ending_EXACTLY_on_the_top_edge_does_not_offer_drift():
    """`sl + half > _NOISE[-1][0]` vs `>=`. Constructed so the interval genuinely straddles an inner
    edge (so the refusal path is entered) AND its upper end lands exactly on the top edge."""
    sl, se = 0.4952, 0.13
    assert sl + 1.96 * se == allan._NOISE[-1][0]  # the fixture's premise, asserted not assumed
    c = allan.classify(sl, se, 5)
    assert c["noise"] is None
    assert allan._DRIFT[0] not in c["candidates"]


def test_a_candidate_edge_touched_EXACTLY_from_below_is_not_listed():
    """`sl - half < e` vs `<=`: an edge sitting exactly at the interval's lower end is NOT inside it."""
    c = allan.classify(-0.499904, 0.1276, 5)
    assert c["noise"] is None
    assert c["candidates"] == ["white-frequency", "flicker-frequency"]


def test_a_candidate_band_touched_EXACTLY_from_above_is_not_listed():
    """`sl + half > lo` vs `>=`: a band whose lower bound equals the interval's upper end is empty."""
    c = allan.classify(-0.500096, 0.1276, 5)
    assert c["noise"] is None
    assert c["candidates"] == ["white/flicker-phase", "white-frequency"]


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# WIRING — the resolution has to reach the ONE consumer that runs.
#
# `identify()` and `tdev()` were correct, tested and changelogged while having ZERO production call
# sites: `stability()` is what `nightqc` calls, and it used ADEV alone. So every real night recorded
# `white/flicker-phase` — one label whose two halves mean opposite things for how much a longer window
# buys — even though the module could already split it. These assert the join, not the estimators.
# ══════════════════════════════════════════════════════════════════════════════════════════════════


def _flicker_pm(seed=11, rows=16):
    """Voss-McCartney pink noise placed directly in PHASE → flicker PM: ADEV ~ tau^-1 (the SAME arm as
    white PM) but MDEV ~ tau^-1, where white PM is tau^-3/2. This is the series the suite lacked."""
    rng = random.Random(seed)
    vals = [rng.gauss(0, 1) for _ in range(rows)]
    out = []
    for i in range(N):
        for k in range(rows):
            if i % (1 << k) == 0:
                vals[k] = rng.gauss(0, 1)
        out.append(sum(vals))
    return out


def test_identify_names_FLICKER_phase_too_and_not_only_white():
    """ANTI-VACUITY for the split itself. Every existing `identify` test uses white PM, so an
    implementation that answered "white-phase" for anything on the ambiguous arm would pass all of
    them. Flicker PM must land on the same ADEV arm and come back with the OTHER name."""
    r = allan.identify(_flicker_pm(), TAU0)
    assert r["adev"]["noise"] == "white/flicker-phase"  # ADEV cannot tell it from white PM
    assert r["phase_noise"] == "flicker-phase"  # …MDEV can
    assert allan.identify(_white_pm(), TAU0)["phase_noise"] == "white-phase"


def test_stability_publishes_the_resolved_phase_type_not_only_the_ambiguous_one():
    """THE WIRING. `classification` still reports ADEV's joint arm; `phase_noise` resolves it."""
    s = allan.stability(_white_pm(), TAU0)
    assert s["classification"]["noise"] == "white/flicker-phase"
    assert s["phase_noise"] == "white-phase"
    assert s["mdev_classification"]["noise"] == "white-phase"


def test_stability_resolves_the_two_arms_to_DIFFERENT_names():
    """The separation, asserted through the production entry point rather than through `identify`."""
    assert allan.stability(_white_pm(), TAU0)["phase_noise"] == "white-phase"
    assert allan.stability(_flicker_pm(), TAU0)["phase_noise"] == "flicker-phase"


def test_stability_publishes_no_phase_type_when_adev_is_not_on_the_ambiguous_arm():
    s = allan.stability(_white_fm(), TAU0)
    assert s["classification"]["noise"] == "white-frequency"
    assert s["phase_noise"] is None


def test_stability_reports_no_tdev_unless_a_tau_is_NAMED():
    """There is deliberately no default tau: reading each stream at its own optimal tau inverted the
    real-corpus ordering, so an unnamed tau must yield None rather than a per-stream number."""
    assert allan.stability(_white_pm(), TAU0)["tdev"] is None


def test_stability_reports_tdev_at_exactly_the_tau_it_was_asked_for():
    s = allan.stability(_white_pm(), TAU0, 300.0)
    assert s["tdev"]["tau"] == 300.0
    assert s["tdev"]["tdev"] > 0 and s["tdev"]["n"] > 0
    # …and it is TDEV, not MDEV: sigma_x = tau/sqrt(3) * Mod sigma_y
    md = allan.mdev(_white_pm(), TAU0, [300.0])[0]["mdev"]
    assert s["tdev"]["tdev"] == pytest.approx(300.0 * md / math.sqrt(3.0), rel=1e-12)


def test_stability_reports_no_tdev_when_the_series_cannot_SUPPORT_the_named_tau():
    """A tau the data cannot carry yields None — never a thin estimate, and never a zero that would
    read as "the time error is zero"."""
    s = allan.stability(_white_pm(), TAU0, 1e9)
    assert s["tdev"] is None


def test_stability_keeps_every_key_it_published_before():
    """Back-compat: the new fields are ADDITIVE. A consumer written against the old record still works."""
    s = allan.stability(_white_pm(), TAU0)
    for k in (
        "ok",
        "taus",
        "tau_min",
        "tau_max",
        "adev_min",
        "optimal_tau",
        "at_longest",
        "classification",
        "slope_se",
        "curve",
    ):
        assert k in s, k


def test_identify_reuses_a_supplied_adev_curve_instead_of_recomputing_it():
    """`stability` already holds the ADEV curve, so it hands it on: one MDEV pass, not a second ADEV.
    The supplied and recomputed forms must agree exactly, or the saving would change the answer."""
    x = _white_pm()
    pts = allan.adev(x, TAU0)
    assert allan.identify(x, TAU0, pts) == allan.identify(x, TAU0)


def test_a_too_short_series_still_refuses_before_reaching_the_new_fields():
    s = allan.stability([1.0, 2.0, 3.0, 4.0], TAU0, 300.0)
    assert s["ok"] is False and s["reason"] == "too-few-taus"
    assert "phase_noise" not in s and "tdev" not in s


def test_an_axis_with_no_extent_names_its_refusal_instead_of_borrowing_too_few_taus():
    """§∅, row `2026-11-22-a-zero-extent-host-axis-refuses-as-too-few-taus`. `adev` refuses on
    `not tau0 or tau0 <= 0` as well as on a short series, so both causes landed in one branch and both
    reported `too-few-taus`. A frozen host-stamp column computes tau0 as exactly 0.0 over any number of
    packets, so the record described a 400-sample series as short. Shrike read the line first, board
    #7850."""
    long_series = [float(i % 7) for i in range(400)]

    # A FLAT AXIS OVER A LONG SERIES. The series is not short, so the reason must not say it is.
    flat = allan.stability(long_series, 0.0, 300.0, sample_times=[0.0] * 400)
    assert flat["ok"] is False
    assert flat["reason"] == "zero-extent-axis"
    assert flat["taus"] == 0

    # CONTROL: the same series on a real tau0 answers, which proves the length never caused the refusal.
    answered = allan.stability(long_series, TAU0, 300.0)
    assert answered["ok"] is True

    # An UNMEASURED interval is absence, not a measured zero. The two carry different remedies, so the
    # reasons differ: more packets against `no-tau0`, the host clock against `zero-extent-axis`.
    assert allan.stability(long_series, None)["reason"] == "no-tau0"
    # A negative is no sample interval either, so it reads as no extent rather than as a short run.
    assert allan.stability(long_series, -TAU0)["reason"] == "zero-extent-axis"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# GROSLAMBERT COVARIANCE — measuring the instrument noise instead of inheriting it.
#
# Every ADEV/TDEV this module reports on an `arrival - device` series is an UPPER BOUND, because the
# series carries BLE transport on top of the oscillator and squaring one series cannot separate them.
# GCov multiplies two series: the shared clock survives, independent per-channel noise averages away.
# So these tests are about a SEPARATION, not a number — the headline one plants a known clock under
# known independent noise and asserts ADEV is fooled where GCov is not.
# ══════════════════════════════════════════════════════════════════════════════════════════════════


def _shared_clock_two_channels(seed=5, noise=3.0):
    """One white-FM clock observed twice, each observation carrying INDEPENDENT white measurement
    noise — the structure of two streams captured from one device over one link."""
    rng = random.Random(seed)
    clock, v = [0.0], 0.0
    for _ in range(N - 1):
        v += rng.gauss(0, 1.0)
        clock.append(v)
    ch1 = [c + rng.gauss(0, noise) for c in clock]
    ch2 = [c + rng.gauss(0, noise) for c in clock]
    return clock, ch1, ch2


def test_gcov_of_a_series_with_itself_is_EXACTLY_adev_squared():
    """The estimator's own regression test: same normalisation, one factor replaced by the series
    itself. Exact to floating point, not approximate — anything else is an arithmetic error."""
    rng = random.Random(3)
    x = [rng.gauss(0, 1) for _ in range(4000)]
    a = allan.adev(x, TAU0)
    g = allan.gcov(x, x, TAU0)
    assert [p["tau"] for p in a] == [p["tau"] for p in g]
    for pa, pg in zip(a, g):
        assert pg["gcov"] == pytest.approx(pa["adev"] ** 2, rel=1e-12)


def test_gcov_rejects_the_measurement_noise_that_adev_CANNOT():
    """THE headline capability, and the reason this is worth having.

    One channel's ADEV sees clock + its own noise and cannot separate them; at short tau the noise
    dominates completely. GCov of the two channels recovers the clock. Measured: at tau0 the single
    channel reads ~5.4x the true clock while GCov lands within a few percent.
    """
    clock, ch1, ch2 = _shared_clock_two_channels()
    true = allan.adev(clock, TAU0)[0]["adev"]
    one = allan.adev(ch1, TAU0)[0]["adev"]
    g = allan.gcov(ch1, ch2, TAU0)[0]["gdev"]
    assert one > 3.0 * true, f"ADEV should be badly inflated by the planted noise, got {one} vs {true}"
    assert g == pytest.approx(true, rel=0.10), f"GCov should recover the clock, got {g} vs {true}"


def test_gcov_of_two_INDEPENDENT_series_collapses_toward_zero():
    """ANTI-VACUITY. If GCov returned something like a variance regardless of its second argument, the
    test above would pass for the wrong reason. Two series sharing NOTHING must give ~0, not ~ADEV."""
    rng = random.Random(9)
    a = [rng.gauss(0, 1) for _ in range(N)]
    b = [rng.gauss(0, 1) for _ in range(N)]
    g = allan.gcov(a, b, TAU0)[0]
    solo = allan.adev(a, TAU0)[0]["adev"]
    assert abs(g["gdev"]) < 0.2 * solo, f"{g['gdev']} is not small against {solo}"


def test_gcov_may_be_NEGATIVE_and_is_returned_unclamped():
    """A covariance is not a variance. Vernotte & Lantz measure P(estimate < 0) as high as 47.5 % when a
    clock is masked by less-stable partners, so negative is an ordinary outcome meaning "below the noise
    of this comparison" — clamping it to zero would report a floor that was never measured."""
    rng = random.Random(4)
    x = [rng.gauss(0, 1) for _ in range(4000)]
    anti = [-v for v in x]
    g = allan.gcov(x, anti, TAU0)[0]
    a = allan.adev(x, TAU0)[0]["adev"]
    assert g["gcov"] == pytest.approx(-(a**2), rel=1e-12)
    assert g["gcov"] < 0 and g["gdev"] < 0


def test_gdev_is_the_SIGNED_root_so_it_can_share_an_axis_with_adev():
    clock, ch1, ch2 = _shared_clock_two_channels()
    for p in allan.gcov(ch1, ch2, TAU0):
        assert p["gdev"] == pytest.approx(math.copysign(math.sqrt(abs(p["gcov"])), p["gcov"]), rel=1e-12)


def test_gcov_REFUSES_unequal_lengths_rather_than_zipping_to_the_shorter():
    """Two streams of different length are not on one grid. Truncating would compare different instants
    while returning a perfectly well-formed number."""
    rng = random.Random(2)
    a = [rng.gauss(0, 1) for _ in range(4000)]
    assert allan.gcov(a, a[:-1], TAU0) == []


def test_a_nan_in_ONE_series_cannot_misalign_the_pair():
    """The trap `_clean_pair` exists for. Cleaning separately drops index i from one series only, which
    shifts every later sample of that series against the other by one — a covariance between different
    instants, with nothing raised. Dropping the position from BOTH is the only correct answer, and the
    result must equal simply omitting that position from both up front."""
    rng = random.Random(6)
    a = [rng.gauss(0, 1) for _ in range(4000)]
    b = [rng.gauss(0, 1) for _ in range(4000)]
    holed = list(a)
    holed[1500] = float("nan")
    expect = allan.gcov(a[:1500] + a[1501:], b[:1500] + b[1501:], TAU0)
    assert allan.gcov(holed, b, TAU0) == expect
    # …and that is NOT what cleaning the two separately would have produced
    assert allan.gcov(holed, b, TAU0) != allan.gcov(a, b, TAU0)


def test_gcov_refuses_a_series_too_short_or_a_zero_tau0():
    assert allan.gcov([1.0, 2.0], [1.0, 2.0], TAU0) == []
    assert allan.gcov([1.0, 2.0, 3.0, 4.0], [1.0, 2.0, 3.0, 4.0], 0) == []


def test_gcov_honours_explicit_taus_and_skips_impossible_ones():
    rng = random.Random(8)
    a = [rng.gauss(0, 1) for _ in range(4000)]
    b = [rng.gauss(0, 1) for _ in range(4000)]
    got = allan.gcov(a, b, TAU0, [2.0, 0.4, 1e9])
    assert [p["tau"] for p in got] == [2.0]


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# LAG-1 NOISE IDENTIFICATION (Riley & Greenhall 2004) — a second opinion that fits no slope.
# `classify` reads a fitted log-log slope, so near a boundary it must REFUSE. This identifies the power
# law analytically from the lag-1 autocorrelation, so it has no boundary to sit near.
# ══════════════════════════════════════════════════════════════════════════════════════════════════


def _flicker_fm(seed=13):
    """Flicker FM: integrate pink noise. alpha = -1."""
    p, v, out = _flicker_pm(seed), 0.0, []
    for q in p:
        v += q
        out.append(v)
    return out


def test_lag1_recovers_the_WHOLE_power_law_family():
    """THE known-answer test, and the reason this is worth having: `allan.py` had no external reference
    for its noise naming. AllanTools implements the same identification, so these five are checkable
    rather than re-derived. Each series is synthesised to a known alpha and must come back as it."""
    cases = (
        (_white_pm(), 2, "white-phase"),
        (_flicker_pm(), 1, "flicker-phase"),
        (_white_fm(), 0, "white-frequency"),
        (_flicker_fm(), -1, "flicker-frequency"),
        (_rw_fm(), -2, "random-walk-frequency"),
    )
    for series, alpha, name in cases:
        got = allan.noise_id(series)
        assert got is not None, name
        assert got["alpha"] == alpha, f"{name}: expected alpha {alpha}, got {got}"
        assert got["noise"] == name, got


def test_lag1_ANSWERS_where_the_slope_classifier_must_refuse():
    """The operational payoff. `classify` refuses when 1.96*se straddles a boundary — correctly, because
    a fitted slope cannot support the call there. An estimator that fits no slope has no boundary, so it
    still answers. Both are published; disagreement is information."""
    refused = allan.classify(-0.75, 0.02)  # dead on an edge, CI straddling it
    assert refused["noise"] is None, refused  # the incumbent declines, by design
    got = allan.noise_id(_white_pm())
    assert got["noise"] == "white-phase"  # the lag-1 identifier does not have to


def test_the_two_opinions_AGREE_on_an_unambiguous_series():
    """ANTI-VACUITY. An identifier that answered something unrelated to the slope classifier would be
    a second number, not a second opinion."""
    for series, expect in ((_white_fm(), "white-frequency"), (_rw_fm(), "random-walk-frequency")):
        st = allan.stability(series, TAU0)
        assert st["classification"]["noise"] == expect
        assert st["lag1_noise"]["noise"] == expect


def test_stability_publishes_the_second_opinion_beside_the_first():
    st = allan.stability(_white_pm(), TAU0)
    assert "classification" in st and "lag1_noise" in st
    assert st["lag1_noise"]["noise"] == "white-phase"
    # ADEV maps white PM and flicker PM to one arm; the lag-1 identifier separates them without MDEV.
    assert st["classification"]["noise"] == "white/flicker-phase"


def test_a_series_too_short_to_identify_returns_None_rather_than_a_guess():
    # a refusal with its cause, and no noise name (a bare None before 2026-12-24, board #23224)
    assert allan.noise_id([1.0, 2.0, 3.0])["noise"] is None
    assert allan.noise_id([1.0, 2.0, 3.0])["reason"] == "too-few-samples"
    assert allan.noise_id([])["noise"] is None and allan.noise_id([])["reason"] == "no-finite-sample"


def test_it_gives_up_rather_than_differencing_a_series_into_nothing():
    """Each difference eats a sample. A short, strongly correlated series would decorrelate only after
    more differences than it has samples for — None, not an answer from four points."""
    # A cubic stays correlated through two differences: 34 -> 33 -> 32 (still a linear ramp, rho ~ 0.5)
    # -> 31, below the 32-sample floor. So it runs out before it decorrelates, and must say so.
    cubic = [float(i) ** 3 for i in range(34)]
    ran_out = allan.noise_id(cubic, dmax=99)
    assert ran_out["noise"] is None and ran_out["reason"] == "too-few-samples-left-while-correlated"
    # …while the same shape with room to spare does not run out of samples.
    assert allan.noise_id([float(i) ** 3 for i in range(4096)], dmax=99)["differences"] == 3


def test_alpha_is_clamped_to_the_five_named_laws():
    """Outside [-2, +2] the series is not one of the five this names; inventing a sixth label would be
    naming something it did not measure."""
    for series in (_white_pm(), _flicker_pm(), _white_fm(), _flicker_fm(), _rw_fm(), _drift()):
        got = allan.noise_id(series)
        if got is not None:
            assert -2 <= got["alpha"] <= 2, got
            assert got["noise"] in allan._ALPHA_NAMES.values()


def test_the_slope_classifier_and_its_TABLE_are_untouched_by_this_addition():
    """The three-lane parity gate (#1334) holds `_NOISE` equal across clock.js / ppgdex-dsp.js / here.
    This addition must not move it, or the lanes would be running different algorithms."""
    assert allan._NOISE[0][1] == "white/flicker-phase"
    assert [e[0] for e in allan._NOISE] == [-0.75, -0.25, 0.25, 0.75]
    assert allan.classify(-1.0)["noise"] == "white/flicker-phase"


def test_a_constant_series_REFUSES_rather_than_naming_white_phase():
    """§∅ — the lag-1 autocorrelation of a constant series is 0/0, not 0. Returning 0 named it
    `white-phase`, and `stability` published that beside a `classification` that says the series has no
    measurable instability. One record answered one input twice."""
    got = allan.noise_id([5.0] * 64)
    assert got["ok"] is False, got
    assert got["reason"] == "no-variance-in-the-phase-series", got
    assert got["alpha"] is None and got["noise"] is None, got
    assert got["rho"] is None and got["raw_alpha"] is None, got


def test_stability_does_not_name_a_power_law_beside_no_measurable_instability():
    st = allan.stability([5.0] * 64, TAU0)
    assert st["lag1_noise"]["ok"] is False, st["lag1_noise"]
    assert st["lag1_noise"]["noise"] is None
    assert st["classification"]["noise"] is None
    assert "no measurable instability" in st["classification"]["meaning"]


def test_a_varying_series_still_names_the_same_law():
    """CONTROL — the refusal must not swallow the identification it replaced."""
    got = allan.noise_id(_white_pm())
    assert got["noise"] == "white-phase", got


def test_the_refusal_is_pinned_to_the_VARIANCE_not_the_length():
    """A linear ramp is 64 samples long and differences down to a constant in ONE step. A guard on
    length would answer it; the guard is on the variance, so it refuses at d=1 with the reason."""
    ramp = [float(i) for i in range(64)]
    got = allan.noise_id(ramp)
    assert got["ok"] is False, got
    assert got["reason"] == "no-variance-in-the-phase-series", got
    assert got["differences"] == 1, got


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# MTIE — the PEAK counterpart to TDEV's RMS (ITU-T G.810). Needed because `timing_uncertainty`
# summarised delivery jitter as IQR/1.349, which assumes a Gaussian tail, and the corpus has excess
# kurtosis +1901. At that shape there is no stable variance to summarise; MTIE needs no distribution.
# ══════════════════════════════════════════════════════════════════════════════════════════════════


def _naive_mtie(x, m):
    """The definition, directly: worst peak-to-peak inside any window of m+1 samples."""
    w = m + 1
    return max(max(x[i : i + w]) - min(x[i : i + w]) for i in range(len(x) - w + 1))


def test_mtie_of_a_ramp_is_EXACTLY_slope_times_tau():
    """A steady rate walks the phase linearly, so the worst window is any window: slope * tau, exactly.
    This also pins the caveat that MTIE — unlike ADEV — is NOT blind to a constant frequency offset."""
    ramp = [3.0 * i for i in range(600)]
    for m in (1, 4, 16, 64):
        got = allan.mtie(ramp, TAU0, [float(m)])[0]["mtie"]
        assert got == pytest.approx(3.0 * m, abs=1e-9), f"tau={m}: {got}"


def test_a_planted_step_is_recovered_exactly():
    step = [0.0] * 300 + [42.0] * 300
    assert allan.mtie(step, TAU0, [8.0])[0]["mtie"] == pytest.approx(42.0, abs=1e-9)


def test_a_constant_series_has_no_time_interval_error():
    assert allan.mtie([7.0] * 500, TAU0, [16.0])[0]["mtie"] == 0.0


def test_the_BINARY_DECOMPOSITION_equals_the_definition():
    """Bregni & Maccabruni's fast form must give byte-identical answers to the O(N*W) definition, or the
    speed is bought with a different statistic. Seven taus, including non-powers-of-two."""
    rng = random.Random(5)
    x = [rng.gauss(0, 1) for _ in range(2000)]
    for m in (1, 3, 7, 16, 33, 64, 129):
        assert allan.mtie(x, TAU0, [float(m)])[0]["mtie"] == pytest.approx(_naive_mtie(x, m), abs=1e-12)


def test_mtie_is_monotonically_non_decreasing_in_tau():
    """A longer window CONTAINS every shorter one, so it cannot report less. That is what makes it a
    bound rather than an average, and a decreasing point would mean the window logic is wrong."""
    rng = random.Random(9)
    x = [rng.gauss(0, 1) for _ in range(2000)]
    curve = allan.mtie(x, TAU0)
    assert len(curve) >= 3
    for i in range(len(curve) - 1):
        assert curve[i]["mtie"] <= curve[i + 1]["mtie"] + 1e-12


def test_flat_separates_ONE_STALL_from_accumulating_drift():
    """The diagnostic that changes what you would do. A single excursion fills every window, so short
    and long agree; a random walk grows with tau. Measured: spike 500/500 flat, walk 3.7 -> 44.1."""
    spike = [0.0] * 1500 + [500.0] + [0.0] * 1499
    assert allan.stability(spike, TAU0)["mtie"]["flat"] is True
    rng = random.Random(3)
    v, walk = 0.0, []
    for _ in range(3000):
        v += rng.gauss(0, 1)
        walk.append(v)
    m = allan.stability(walk, TAU0)["mtie"]
    assert m["flat"] is False
    assert m["ms"] > m["ms_short"] * 5


def test_mtie_refuses_what_it_cannot_measure():
    assert allan.mtie([1.0], TAU0) == []
    assert allan.mtie([1.0, 2.0, 3.0], 0) == []
    assert allan.mtie([1.0, 2.0, 3.0], TAU0, [1e9]) == []
    assert allan._mtie_summary([]) is None


def test_stability_publishes_the_peak_view_beside_the_rms_one():
    """Both, never one: on the corpus they disagree by ~70x (85 ms RMS-style vs a 5757 ms worst case),
    and G.810 specifies both because they answer different questions."""
    st = allan.stability(_white_fm(), TAU0)
    assert st["mtie"] is not None and st["mtie"]["ms"] > 0
    assert "classification" in st and "curve" in st


# ── tau0_uniformity — is the input actually evenly spaced? ─────────────────────────────────────────
# Every estimator here is handed ONE tau0 and assumes the samples are spaced by it. Nothing checked
# that until now, and on the BLE arrival axis it is false: mean/median runs 0.87-1.16 on Verity ppg
# and 0.52 on ppi, against <=0.7 % on the device-counter axis the JS lane uses.


def test_tau0_uniformity_is_1_for_a_perfectly_even_series():
    u = allan.tau0_uniformity([0, 100, 200, 300, 400])
    assert u["ratio"] == 1.0
    assert u["median"] == 100
    assert u["max_gap"] == 1.0
    assert u["n"] == 5


def test_tau0_uniformity_reports_the_mean_INFLATED_by_a_gap():
    # The failure this exists to surface: one long stall drags the MEAN interval far above the spacing
    # the samples actually have, and tau0 is that mean — so the whole tau axis is relabelled.
    u = allan.tau0_uniformity([0, 100, 200, 5000])
    assert u["ratio"] > 10
    assert u["median"] == 100
    assert u["max_gap"] == 48.0


def test_tau0_uniformity_max_gap_sees_a_stall_that_ratio_nearly_hides():
    """Why BOTH numbers are published, not just the ratio.

    One long stall among many even intervals barely moves the MEAN — here to 1.2x the spacing, which a
    reader would shrug at — while `max_gap` shows the single interval was 4x. `ratio` answers "is the
    tau label roughly right"; `max_gap` answers "was there a hole", and a dead-time bias comes from the
    hole, not from the average (Barnes & Allan 1990).
    """
    even = allan.tau0_uniformity(list(range(0, 2500, 100)))
    one_stall = allan.tau0_uniformity([*range(0, 2000, 100), 2400])
    assert even["ratio"] == 1.0 and even["max_gap"] == 1.0
    assert one_stall["ratio"] == pytest.approx(1.2, abs=0.01)  # easy to overlook
    assert one_stall["max_gap"] == 5.0  # not easy to overlook


def test_tau0_uniformity_refuses_rather_than_claiming_perfect_uniformity():
    # Each of these has NO spacing to describe. Returning 1.0 would be the fabricated-agreement failure:
    # "perfectly uniform" is a claim about an axis that is not there.
    assert allan.tau0_uniformity(None) is None
    assert allan.tau0_uniformity([]) is None
    assert allan.tau0_uniformity([0, 100]) is None  # < 3 samples
    assert allan.tau0_uniformity([5, 5, 5, 5]) is None  # one instant -> ZERO positive deltas
    assert allan.tau0_uniformity([0, 0, 0, 500]) is None  # only ONE positive delta, nothing to compare


def test_tau0_uniformity_ignores_non_finite_samples_rather_than_propagating_nan():
    u = allan.tau0_uniformity([0, 100, float("nan"), 200, None, 300])
    assert u is not None and u["n"] == 4 and u["ratio"] == 1.0


def test_tau0_uniformity_is_order_independent():
    # It describes a series, not the order it arrived in; a shuffled sidecar must give the same answer.
    assert allan.tau0_uniformity([300, 0, 200, 100]) == allan.tau0_uniformity([0, 100, 200, 300])


def test_a_uniform_tau_rescale_leaves_the_SLOPE_invariant():
    """The bound on what tau0_uniformity's finding costs, asserted rather than argued.

    A wrong tau0 is a CONSTANT factor on tau, which in log-log is a horizontal shift — so `classify`'s
    noise type, the thing callers branch on, cannot move. What moves is WHERE a sigma is read. This is
    why the ratio is REPORTED and no estimator was changed.
    """
    phase = [((i * 7919) % 1000) / 1000.0 for i in range(400)]  # deterministic, no RNG
    a = allan.stability(phase, 1.0)
    b = allan.stability(phase, 3.0)  # same series, tau0 wrong by 3x
    assert a["classification"]["slope"] == pytest.approx(b["classification"]["slope"], abs=1e-9)
    assert a["classification"]["noise"] == b["classification"]["noise"]
    assert a["classification"]["candidates"] == b["classification"]["candidates"]
    # ...and what DOES move is the tau LABEL, exactly by the factor tau0 was wrong by. These are the
    # quantities a reader spends: `optimal_tau`, `tau_max`, and any comparison quoted at a FIXED tau
    # such as `_TDEV_TAU_S` — which exists to make nights comparable, and which a per-stream tau-label
    # error partially defeats. That is the concrete consequence of a non-uniform arrival axis.
    assert b["optimal_tau"] == pytest.approx(a["optimal_tau"] * 3.0, rel=1e-9)
    assert b["tau_max"] == pytest.approx(a["tau_max"] * 3.0, rel=1e-9)


# ── ALLAN-STABILITY-GAPS §2.5 — J (determinism) and A (degenerate input), pre-decided before written ──


def test_J_stability_is_deterministic_and_does_not_read_its_input_by_identity():
    """`stability(x, tau0)` twice, and on a COPY of x, is `==` — nothing in the pipeline reads a clock,
    an RNG, or the identity of its input. No test pinned this before the brief named it."""
    import copy

    x = [float(i % 7) * 0.01 + i * 1e-4 for i in range(3000)]
    a = allan.stability(x, 1.0, tdev_tau=8.0)
    b = allan.stability(x, 1.0, tdev_tau=8.0)
    c = allan.stability(copy.deepcopy(x), 1.0, tdev_tau=8.0)
    assert a == b == c
    assert a["ok"] is True and a["classification"] is not None


def test_A_a_constant_series_is_NO_MEASURABLE_INSTABILITY_not_an_unmade_fit():
    """Pre-decided outcome (§2.5 A): `ok: True`, every `adev == 0`, `classification.noise is None` with a
    `meaning` that says why. Before this the record carried `classification: None`, which is the shape
    of 'the slope fit could not be made' — a refusal reason wrong about why."""
    s = allan.stability([5.0] * 2000, 1.0)
    assert s["ok"] is True
    assert all(p["adev"] == 0 for p in s["curve"])
    assert s["adev_min"] == 0
    c = s["classification"]
    assert c is not None
    assert c["noise"] is None and c["candidates"] is None
    assert "no measurable instability" in c["meaning"]
    assert c["slope"] is None and c["n_tau"] == s["taus"]
    # and a series with real structure does NOT take this branch — the decoy for the flat rule
    d = allan.stability([float(i % 7) * 0.01 + i * 1e-4 for i in range(3000)], 1.0)
    assert d["classification"]["slope"] is not None


def test_stability_carries_its_own_provenance_tau0_n_span_estimator_version():
    """§2.3: a curve without its tau0 and n is a ppm without its span. Keys are ADDITIVE and derived
    from the call, never from the caller's memory of it."""
    x = [float(i % 7) * 0.01 + i * 1e-4 for i in range(3000)]
    s = allan.stability(x, 0.5)
    assert s["ok"] is True
    assert s["tau0"] == 0.5 and s["n"] == 3000
    assert s["span_s"] == pytest.approx((3000 - 1) * 0.5)
    assert s["estimator"] == "overlapping-adev"
    assert s["min_terms"] == allan._MIN_TERMS and s["span_multiple"] == allan._MIN_SPAN_MULTIPLE
    assert s["version"] == allan.STABILITY_VERSION and isinstance(s["version"], str) and s["version"]
    # the flat series carries them too — provenance is not conditional on the answer
    f = allan.stability([5.0] * 2000, 1.0)
    assert f["tau0"] == 1.0 and f["n"] == 2000 and f["version"] == allan.STABILITY_VERSION


# ── ALLAN-STABILITY-GAPS §2.2 step 2a — holes are CUT, not compacted ────────────────────────────


def _white_fm_with_hole(hole, step_sigma, sigma=1e-3, n=4000, tau0=1.0, seed=3):
    """White-FM phase (integrated white frequency noise) with a hole of `hole` samples planted at the
    midpoint, across which the clock kept running: the later half is shifted in time by the hole and in
    phase by `step_sigma` sigmas. Returns (phase, sample_times, phase_without_hole)."""
    import random

    random.seed(seed)
    ph = [0.0]
    for _ in range(n - 1):
        ph.append(ph[-1] + random.gauss(0, sigma) * tau0)
    ts = [i * tau0 for i in range(n)]
    ts2 = [t if i < n // 2 else t + hole for i, t in enumerate(ts)]
    ph2 = [p if i < n // 2 else p + step_sigma * sigma for i, p in enumerate(ph)]
    return ph2, ts2, ph


def test_F_a_compacted_hole_INFLATES_the_level_and_pooling_recovers_the_truth():
    """Test F, corrected before it was written. The brief predicted a compacted hole would read as
    tau^+1 ("drift"). Probed first: a single phase step has second-difference energy that falls as
    tau^-1/2 — the SAME slope as white FM — so the classifier does NOT move; what moves is the LEVEL,
    at every tau, by the step's size. So the honest F is: compacted ADEV(tau0) is inflated beyond the
    no-hole truth by far more than its SE; pooled equals the truth; both classify white FM. A test
    that asserted misclassification would have been asserting something the estimator cannot do."""
    ph2, ts2, truth_ph = _white_fm_with_hole(hole=50, step_sigma=500)
    compacted = allan.stability(ph2, 1.0)
    pooled = allan.stability(ph2, 1.0, sample_times=ts2)
    truth = allan.stability(truth_ph, 1.0)
    assert compacted["pooled"] is False and compacted["segments"] == 1
    assert pooled["pooled"] is True and pooled["segments"] == 2 and pooled["dropped_intervals"] == 1
    a0 = lambda s: s["curve"][0]["adev"]  # noqa: E731
    assert a0(compacted) > 5 * a0(truth), (a0(compacted), a0(truth))
    assert a0(pooled) == pytest.approx(a0(truth), rel=0.02)
    assert compacted["classification"]["noise"] == "white-frequency"
    assert pooled["classification"]["noise"] == "white-frequency"
    # the tau no segment can support is ABSENT from the pooled curve, not extrapolated
    assert pooled["taus"] < compacted["taus"]
    assert pooled["curve"][-1]["tau"] < compacted["curve"][-1]["tau"]


def test_F_decoy_without_a_hole_pooling_is_the_identity():
    """The same call with sample instants that carry NO gap must return the compacted curve exactly —
    otherwise the pooling path is changing numbers it has no business touching."""
    ph = [float(i % 7) * 0.01 + i * 1e-4 for i in range(3000)]
    a = allan.stability(ph, 1.0)
    b = allan.stability(ph, 1.0, sample_times=[i * 1.0 for i in range(3000)])
    assert b["pooled"] is False and b["segments"] == 1 and b["dropped_intervals"] == 0
    assert [p["adev"] for p in a["curve"]] == [p["adev"] for p in b["curve"]]


def test_segments_by_gap_cuts_at_k_times_the_median_and_only_there():
    ts = [0, 1, 2, 3, 4, 5, 20, 21, 22, 23, 24, 25]  # one 15 s hole in a 1 s cadence
    assert allan.segments_by_gap(ts, 4.0) == [(0, 6), (6, 12)]
    assert allan.segments_by_gap(ts, 20.0) == [(0, 12)]  # k above the hole: one run
    assert allan.segments_by_gap([0, 1], 4.0) == [(0, 2)]  # too few to have a median: one run
    assert allan.segments_by_gap([], 4.0) == [(0, 0)]
    assert allan.segments_by_gap([5, 5, 5, 5], 4.0) == [(0, 4)]  # no positive spacing at all: one run, no median


def test_adev_pooled_is_the_n_weighted_mean_of_sigma_squared():
    """Pooling is exact by construction; pin the arithmetic on two hand-made segments."""
    import random

    random.seed(11)
    x = [0.0]
    for _ in range(1999):
        x.append(x[-1] + random.gauss(0, 1e-3))
    ts = [i if i < 1000 else i + 100 for i in range(2000)]
    pts, meta = allan.adev_pooled(x, 1.0, ts, 4.0)
    assert meta == {"segments": 2, "dropped_intervals": 1, "pooled": True}
    left, right = allan.adev(x[:1000], 1.0), allan.adev(x[1000:], 1.0)
    by = {p["tau"]: p for p in pts}
    for l_ in left:
        r_ = next((p for p in right if p["tau"] == l_["tau"]), None)
        if r_ is None:
            assert by[l_["tau"]]["adev"] == l_["adev"]
            continue
        want = ((l_["adev"] ** 2 * l_["n"] + r_["adev"] ** 2 * r_["n"]) / (l_["n"] + r_["n"])) ** 0.5
        assert by[l_["tau"]]["adev"] == pytest.approx(want, rel=1e-12)
        assert by[l_["tau"]]["n"] == l_["n"] + r_["n"]
    # a series whose length does not match the instants is treated as compacted, never misaligned
    pts2, meta2 = allan.adev_pooled(x, 1.0, ts[:-1], 4.0)
    assert meta2["pooled"] is False and [p["adev"] for p in pts2] == [p["adev"] for p in allan.adev(x, 1.0)]


# ── §∅ · AN UNNAMEABLE POWER LAW IS A REFUSAL, NOT THE NEAREST LABEL (2026-09-23) ───────────────
# ABSENCE-SURVEY row allan.py:655. `alpha` was CLAMPED to [-2, +2], and the docstring justified it with
# the right argument for the wrong operation — "a sixth label would be invented rather than measured".
# Clamping does not decline to name it; it assigns the NEAREST of the five, so a series that is none of
# them was published as `random-walk-frequency` with no mark.
def _cubic(n=600):
    return [float(i) ** 3 for i in range(n)]


def _integrated3(seed=7, n=N):
    """A triple-integrated random walk: its THIRD difference is white noise, so the series still VARIES
    at the depth where `noise_id` stops (rho ≈ 0, raw ≈ -4). The cubic above becomes a CONSTANT there,
    which is a refusal for its own reason since the no-variance fix, so a test that must reach the
    NAME-TABLE bound uses this probe instead."""
    rng = random.Random(seed)
    f = 0.0
    v = 0.0
    x = [0.0]
    for _ in range(n):
        f += rng.gauss(0, 1)
        v += f
        x.append(x[-1] + v)
    return x


def test_PLANT_a_series_needing_THREE_differences_refuses_instead_of_reading_random_walk():
    """Not an edge case, which is what the clamp's framing hid. alpha = round(-2*(rho+d)+2) with
    rho >= 0, so inside [-2,+2] needs rho + d <= 2.25 — EVERY series at d = 3 is unnameable, and dmax
    DEFAULTS to 3. This cubic was reported random-walk FM. It reaches d = 3 as a CONSTANT (the third
    difference of i**3 is 6), so since the no-variance fix it refuses for the missing variance instead.
    The test below carries the d = 3 bound on a series that still varies there."""
    got = allan.noise_id(_cubic())
    # The cubic's THIRD difference is a constant, so the refusal now names the missing variance rather
    # than an alpha outside the table: the identification has no autocorrelation left to read, and
    # `rho`/`raw_alpha` are None because neither exists. Still a refusal, and still not random-walk FM.
    assert got["differences"] == 3 and got["rho"] is None, got
    assert got["ok"] is False and got["noise"] is None and got["alpha"] is None, got
    assert got["reason"] == "no-variance-in-the-phase-series"
    assert got["raw_alpha"] is None, "no slope exists at a zero denominator"


def test_the_d3_bound_still_refuses_a_series_that_VARIES_at_depth_three():
    """The no-variance refusal must not swallow the bound the PLANT above was written for. This probe
    is white noise at its THIRD difference, so it reaches d = 3 decorrelated and with a real slope —
    and alpha then lands outside the five named laws. Measured: renaming the reason string reds no
    test without this leg, because the PLANT above now stops one refusal earlier."""
    got = allan.noise_id(_integrated3())
    assert got["ok"] is False and got["noise"] is None and got["alpha"] is None, got
    assert got["reason"] == "alpha-outside-the-named-power-laws", got
    assert got["differences"] == 3, got
    assert got["raw_alpha"] == pytest.approx(-4.0, abs=0.05), "and it says HOW far outside"


def test_the_refusal_keeps_the_keys_a_reader_branches_on():
    """`stability` publishes this record as-is and the file's own convention is that a caller branches
    on `noise` being None. The refusal must therefore carry `alpha`/`noise`/`differences`/`rho`, not a
    different shape that a reader has to learn.

    ⚠️ NEITHER A PLANT NOR A CONTROL, and worth saying so: on origin/main this passes TRIVIALLY, because
    there is no refusal there and it ends up asserting the success record's keys. It means something
    only against the new code, where it pins the refusal to the reader's existing shape."""
    got = allan.noise_id(_cubic())
    assert set(got) >= {"alpha", "noise", "differences", "rho"}, got


def test_the_bound_is_keyed_on_the_NAME_TABLE_not_a_literal_range(monkeypatch):
    """A literal [-2, 2] can drift away from the labels it is about. Keyed on `_ALPHA_NAMES`, adding a
    law admits it with no second edit — and this is the test that would fail if someone re-introduced
    the literal."""
    monkeypatch.setitem(allan._ALPHA_NAMES, -4, "made-up-sixth-law")
    # The probe must still VARY at d=3: the cubic is a constant there, and since the no-variance fix
    # that input refuses before any alpha can be read. This series' third difference is white noise.
    got = allan.noise_id(_integrated3())
    assert got["alpha"] == -4 and got["noise"] == "made-up-sixth-law", got
    assert "ok" not in got, "an admitted law is an identification, not a refusal"


def test_CONTROL_the_five_known_answer_laws_still_identify():
    """The refusal must not fire on the cases the function exists for — a verdict that is never `ok`
    says nothing. Runs against origin/main unchanged, which is what makes it a control."""
    got = allan.noise_id(_white_pm())
    assert got["noise"] == "white-phase" and got.get("ok") is None, got
    assert got["alpha"] == 2


def test_adev_pooled_passes_the_CALLERS_k_through_and_never_its_own_default():
    """`k` is stated by the caller (ALLAN-STABILITY-GAPS §2.2). A pooled call that dropped it would
    fall back to `segments_by_gap`'s default 4.0 and cut a hole the caller chose to keep, so the
    segment count is asserted at a k on either side of the same 15 s hole."""
    import random

    random.seed(13)
    x = [0.0]
    for _ in range(999):
        x.append(x[-1] + random.gauss(0, 1e-3))
    ts = [i if i < 500 else i + 15 for i in range(1000)]  # one 16 s hole in a 1 s cadence
    _pts_cut, meta_cut = allan.adev_pooled(x, 1.0, ts, 4.0)
    assert meta_cut["segments"] == 2 and meta_cut["pooled"] is True
    _pts_kept, meta_kept = allan.adev_pooled(x, 1.0, ts, 20.0)
    assert meta_kept == {"segments": 1, "dropped_intervals": 0, "pooled": False}, "the caller's k was ignored"


# ── THE DIFF-SCOPED MUTATION GATE'S UNIT IS THE FUNCTION ──────────────────────────────────────────
# The refusal-reason change above edits two lines of `stability`, which puts the WHOLE function in the
# mutation gate's scope. The four legs below kill the inherited survivors that scope exposed: the
# `gap_k` default, the three-tau floor, the `pts[-1]` index and the 4-place tau rounding. Two further
# survivors on the `identify(phase, tau0, pts)` call carry no distinguishing input and are recorded in
# `tools/mutate-equivalence.json` with the probe that measured them.


def test_the_stability_gap_default_is_four_so_a_four_and_a_half_times_interval_still_splits():
    """`stability` owns its own `gap_k=4.0` default, and that number is what a caller who passes no k
    gets (ALLAN-STABILITY-GAPS §2.2). A larger default pools across a hole this curve must cut, so the
    series below carries one interval at 4.5x the cadence: two runs at 4.0, one run at 5.0."""
    rng = random.Random(13)
    x = [0.0]
    for _ in range(999):
        x.append(x[-1] + rng.gauss(0, 1e-3))
    ts = [i if i < 500 else i + 3.5 for i in range(1000)]  # one 4.5 s interval in a 1 s cadence
    assert allan.segments_by_gap(ts, 4.0) == [(0, 500), (500, 1000)]
    assert allan.segments_by_gap(ts, 5.0) == [(0, 1000)], "the interval must straddle the default"
    got = allan.stability(x, 1.0, sample_times=ts)
    assert got["ok"] is True, got.get("reason")
    assert got["segments"] == 2, "the default k pooled a hole it must cut"
    assert got["dropped_intervals"] == 1 and got["pooled"] is True


def test_three_taus_answer_and_two_refuse_so_the_floor_sits_exactly_at_three():
    """The refusal reads `len(pts) < 3`, and both neighbouring thresholds answer a boundary series
    differently. A white-PM run of 32 samples publishes exactly three taus, so `<= 3` and `< 4` would
    refuse a curve this module answers today."""
    rng = random.Random(7)
    got = allan.stability([rng.gauss(0, 1) for _ in range(32)], TAU0)
    assert got["ok"] is True, got.get("reason")
    assert [p["tau"] for p in got["curve"]] == [1.0, 2.0, 4.0]
    short = allan.stability([rng.gauss(0, 1) for _ in range(31)], TAU0)
    assert short["ok"] is False and short["taus"] == 2
    assert short["reason"] == "too-few-taus", "a short series is a short series, not a flat axis"


def test_at_longest_reads_the_last_curve_point_and_neither_neighbour_of_it():
    """`at_longest` names the ADEV at the LONGEST tau, so the index must be `pts[-1]`. A white-PM run
    of 20000 samples publishes 12 taus whose ADEV falls across three decades, which separates the last
    point from both `pts[+1]` and `pts[-2]` by far more than any estimator spread."""
    got = allan.stability(_white_pm(), TAU0)
    curve = got["curve"]
    assert len(curve) == 12, "the 12-tau curve is what separates the three indices"
    assert got["at_longest"] == curve[-1]["adev"]
    assert got["at_longest"] != curve[1]["adev"], "`pts[+1]` reads the second point"
    assert got["at_longest"] != curve[-2]["adev"], "`pts[-2]` reads the penultimate point"


def test_the_published_curve_rounds_tau_to_four_places_and_not_to_five_or_to_an_integer():
    """Each published tau rounds to 4 places. A tau0 of 1/3 makes the digit count visible: 4 places
    give 0.3333, 5 places give 0.33333, and a bare `round` gives 0 — which would publish a tau axis
    starting at zero seconds."""
    got = allan.stability(_white_pm(), 1.0 / 3.0)
    tau_first = got["curve"][0]["tau"]
    assert tau_first == 0.3333
    assert tau_first != round(1.0 / 3.0, 5), "5 places publish a digit the contract does not"
    assert tau_first != round(1.0 / 3.0), "a bare round publishes a zero-second tau"
    assert got["tau_min"] == pytest.approx(1.0 / 3.0), "the unrounded tau stays on the record"


# ── The two functions the refusal touched, mutation-pinned ────────────────────────────────────────
# The diff-scoped mutation gate scopes by FUNCTION, so `_lag1_acf` and `noise_id` entered scope whole
# and reported 28 survivors on lines the refusal never wrote. Each test below names the mutants it
# kills, because a survivor list is the only record of why the assertion is shaped this way.

# A 33-sample series whose lag-1 autocorrelation is EXACTLY 1/3, so rho is exactly 0.25. Three blocks
# of paired samples and three isolated ones, each block separated by a zero, give num = 2 and den = 6
# as exact integers. The mean is exactly 0, so no rounding enters before the ratio.
_QUARTER = [float(v) for v in ([1, 1, 0, -1, -1, 0, 1, 0, -1] + [0] * 24)]

# 32 samples, each non-zero sample isolated by a zero, so num is exactly 0 and the series identifies
# at depth 0. It is the shortest input the length guard admits.
_SHORTEST = [float(v) for v in ([1, 0, -1, 0] * 8)]

# A quartic stays correlated through three differences, so the DEPTH bound stops the loop rather than
# the correlation threshold. It is the input the `noise_id` docstring already names.
_QUARTIC = [float(i) ** 4 for i in range(600)]


def test_lag1_acf_pins_the_RATIO_and_not_only_its_sign():
    """Four mutants rewrite the numerator alone: either mean subtraction flipped to addition, the lag
    reversed to `x[i - 1]`, or one pair dropped from the sum. A sign assertion reads the same under
    all four, so the test pins the value. The series has a non-zero mean and no symmetry, which is
    what makes each of the four land somewhere else.

    Kills `_lag1_acf` mutants 15, 16, 17 and 21.
    """
    got = allan._lag1_acf([0.0, 1.0, 3.0, 2.0, 7.0, 4.0, 1.0, 9.0])
    assert got == pytest.approx(-0.11650268336314848, abs=1e-12)
    # The four mutants land at 0.2095, -0.6599, -0.1970 and 0.0747 — each outside the tolerance, and
    # two of them on the other side of zero.


def test_thirty_two_samples_identify_and_thirty_one_do_not():
    """`len(x) < 32` is the entry guard. Two mutants move it by one in each direction, so the test
    stands on the boundary itself: 32 samples identify, 31 refuse.

    Kills `noise_id` mutants 4 and 5.
    """
    got = allan.noise_id(_SHORTEST)
    assert got is not None, "32 samples are long enough"
    assert got["noise"] == "white-phase" and got["differences"] == 0
    short = allan.noise_id(_SHORTEST[:31])
    assert short["noise"] is None and short["reason"] == "too-few-samples", "31 samples are not"


def test_one_difference_leaves_exactly_thirty_two_samples_and_still_identifies():
    """The post-difference guard repeats the 32-sample floor, and the differencing itself consumes
    exactly one sample. A 33-sample input puts both on their boundary: the difference leaves 32, which
    the guard must admit. One mutant shortens the difference by a second sample and two move the floor,
    and all three turn this identification into `None`.

    Kills `noise_id` mutants 101, 102 and 103.
    """
    got = allan.noise_id(_QUARTER)
    assert got is not None, "one difference leaves exactly the 32 samples the floor admits"
    assert got["differences"] == 1 and got["noise"] == "white-frequency"


def test_rho_exactly_at_the_quarter_threshold_still_DIFFERENCES():
    """The loop differences while `rho >= 0.25`, so the threshold test is strict. One mutant relaxes
    it to `<=`, which stops the loop at depth 0 and names `white-phase`. The series reaches the
    threshold exactly: its lag-1 autocorrelation is the exact ratio 2/6, so rho is exactly 0.25.

    Kills `noise_id` mutant 41.
    """
    assert allan._lag1_acf(_QUARTER) == 1.0 / 3.0, "the construction is exact, not approximate"
    got = allan.noise_id(_QUARTER)
    assert got["differences"] == 1, "a rho sitting ON the threshold is not yet decorrelated"
    assert got["noise"] == "white-frequency", "stopping at depth 0 would name white-phase instead"


def test_the_depth_bound_stops_at_THREE_differences_by_default():
    """`dmax` defaults to 3 and the loop stops at `d >= dmax`. One mutant raises the default to 4 and
    one relaxes the comparison to `>`, and both let a fourth difference run. The quartic is the input
    that separates them: it stays correlated through three differences, so the DEPTH bound stops it
    rather than the correlation threshold.

    Kills `noise_id` mutants 1 and 43.
    """
    got = allan.noise_id(_QUARTIC)
    assert got["differences"] == 3, "the default admits three differences and no fourth"
    assert got["reason"] == "alpha-outside-the-named-power-laws"
    assert allan.noise_id(_QUARTIC, dmax=4)["differences"] == 4, "a fourth difference is reachable"


def test_the_refusal_rounds_raw_alpha_and_rho_to_four_places():
    """The refusal publishes both numbers at 4 places. Seven mutants rewrite those two calls: a bare
    `round` returning an integer, a dropped argument, a `None` precision, and 5 places. The quartic
    carries a fifth digit on each number, so an exact comparison separates every one of them.

    Kills `noise_id` mutants 69, 71, 72, 78, 79, 80 and 81.
    """
    got = allan.noise_id(_QUARTIC)
    assert got["raw_alpha"] == -4.9975
    assert got["rho"] == 0.4987
    assert got["raw_alpha"] != round(-4.997481108312343, 5), "5 places publish a digit the shape does not"
    assert got["rho"] != round(0.49874055415617125, 5), "and the same holds for rho"
    assert got["raw_alpha"] != round(-4.997481108312343), "a bare round publishes an integer alpha"
    assert got["rho"] != 4, "a dropped first argument rounds the PRECISION instead"


def test_the_successful_identification_rounds_rho_to_four_places():
    """The success return rounds rho on its own line, so it carries the same four mutants as the
    refusal and needs its own assertion. The 33-sample series identifies after one difference with a
    rho that carries a fifth digit.

    Kills `noise_id` mutants 91, 92, 93 and 94.
    """
    got = allan.noise_id(_QUARTER)
    assert got["rho"] == 0.1219
    assert got["rho"] != round(0.12193921496247077, 5), "5 places publish a digit the shape does not"
    assert got["rho"] != round(0.12193921496247077), "a bare round publishes a zero rho"
    assert got["rho"] != 4, "a dropped first argument rounds the PRECISION instead"


def test_an_autocorrelation_of_minus_one_takes_the_sentinel_rather_than_dividing_by_zero(monkeypatch):
    """`rho = r1 / (1 + r1)` divides by zero at `r1 == -1`, so the line guards that value and
    substitutes a sentinel. No series reaches it: the estimator bounds `|r1|` strictly below 1, since
    `num <= den - (y_first^2 + y_last^2) / 2` and a series with both ends on the mean has no variance
    left to correlate. The guard is therefore unreachable from any input, and only a stubbed
    autocorrelation can state what it does.

    Five mutants rewrite the guard: two make the division run and raise, and three change the
    sentinel. The stub makes all five observable.

    Kills `noise_id` mutants 31, 36, 37, 38 and 39.
    """
    monkeypatch.setattr(allan, "_lag1_acf", lambda x: -1.0)
    got = allan.noise_id([float(i) for i in range(40)])
    assert got["rho"] == -1e9, "the sentinel itself is the contract"
    assert got["raw_alpha"] == 2000000002.0, "and the slope the sentinel produces travels with it"
    assert got["differences"] == 0, "a positive sentinel would difference instead of stopping"
    assert got["reason"] == "alpha-outside-the-named-power-laws"


def test_the_provenance_count_and_span_cover_only_the_finite_samples():
    """API sweep, 2026-12-13, capture-host/allan.py:946. Every estimator drops a null, a NaN and an
    infinity, so `n` and `span_s` count the series the curve came from, not the raw list."""
    rng = random.Random(7)
    x = [rng.gauss(0, 1) for _ in range(400)]
    holed = x[:100] + [None, float("nan"), float("inf"), None] + x[100:]
    r = allan.stability(holed, 0.5)
    assert r["n"] == 400 and r["span_s"] == 399 * 0.5, (r["n"], r["span_s"])
    assert allan.stability(x, 0.5)["n"] == 400
