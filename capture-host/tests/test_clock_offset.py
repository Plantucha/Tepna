# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`clock_offset` — offset and skew from one-sided delay measurements.

The estimators are published ones (Moon et al.'s LP, Paxson's minimum-of-subsets), so these tests are
about the two things a paper does not give you: that the implementation actually recovers a PLANTED
answer, and that the certificate refuses the cases where each estimator is known to break.
"""

from __future__ import annotations

import random

import clock_offset as co
import pytest
from writers import PmdArrivalLogWriter


def _plant(off_ms, ppm, n=4000, span=28800.0, jitter_ms=30.0, quant_ms=None, seed=7, outlier=None):
    """A one-sided delay cloud around a known line, exactly as the physics produces it.

    The noise is EXPONENTIAL, never symmetric: a packet can be late and cannot be early, and an
    estimator tuned against symmetric noise would look fine here and fail on the real thing.
    """
    rng = random.Random(seed)
    pts = []
    for i in range(n):
        t = span * i / (n - 1)
        d = off_ms + ppm * 1e-6 * 1000.0 * t + rng.expovariate(1.0 / jitter_ms)
        if quant_ms:  # a whole-second device counter: reported <= true, so delay >= true
            d += (quant_ms - (t * 1000.0) % quant_ms) % quant_ms
        pts.append((t, d))
    if outlier is not None:
        pts[n // 3] = (pts[n // 3][0], outlier)
    return pts


def _truth(off_ms, ppm, pts):
    """The planted line evaluated where the estimator quotes it — the centroid of t."""
    return off_ms + ppm * 1e-6 * 1000.0 * (sum(t for t, _ in pts) / len(pts))


# ─── recovery: the planted answer comes back ────────────────────────────────────────────────────


def test_recovers_a_planted_offset_and_skew():
    pts = _plant(400.0, 20.0)
    r = co.estimate(pts)
    assert r["ok"] and r["certified"]
    assert r["slope_ppm"] == pytest.approx(20.0, abs=0.1)
    assert r["offset_ms"] == pytest.approx(_truth(400.0, 20.0, pts), abs=1.0)


def test_offset_is_quoted_at_the_centroid_not_at_zero():
    """A centroid value read as a t=0 offset is wrong by the whole span's drift — 288 ms here.

    So `t_ref_sec` must ship alongside it. This is the field that stops a consumer reconstructing the
    wrong line, and it is exactly the misreading the module's own first cut invited.
    """
    pts = _plant(400.0, 20.0)
    r = co.estimate(pts)
    assert r["t_ref_sec"] == pytest.approx(14400.0, abs=60.0)
    assert r["offset_ms"] == pytest.approx(688.0, abs=1.0)  # 400 + 20 ppm * 14400 s
    assert r["offset_ms"] - 400.0 > 250.0, "the drift term must not have been silently dropped"


def test_recovers_the_offset_through_a_one_second_quantised_counter():
    """THE RING CASE, and the reason this module exists.

    `PAT-PACKET-ARRIVAL` §6 says the ring's offset "must be FITTED, not min-filtered" because a minimum
    over a quantised counter returns the quantum. Quantisation is one-sided POSITIVE just like
    buffering, so the lower envelope is that fit and needs no ring-specific code path.
    """
    pts = _plant(250.0, 40.0, quant_ms=1000.0, jitter_ms=5.0)
    r = co.estimate(pts)
    assert r["ok"] and r["certified"]
    assert r["offset_ms"] == pytest.approx(_truth(250.0, 40.0, pts), abs=10.0)
    assert r["slope_ppm"] == pytest.approx(40.0, abs=0.5)


def test_the_quantum_alone_does_not_contaminate_a_minimum():
    """⚠️ PINS A CORRECTION TO `PAT-PACKET-ARRIVAL` §6, which said the ring must be fitted because "a
    minimum over a quantised counter returns the quantum". IT DOES NOT.

    Quantisation shifts each delay up by a residual that depends on where the frame lands between ticks,
    and across a recording that residual comes near enough to 0 that the minimum still finds the edge.
    Measured over 270 zero-skew configurations (n, span and jitter varied, non-degenerate phase), the
    WORST error was 31.5 ms — 3.2% of the 1000 ms quantum, not the quantum. So quantisation is not the
    reason to fit, and this test exists so nobody restores that reasoning.
    """
    pts = _plant(250.0, 0.0, quant_ms=1000.0, jitter_ms=5.0)
    est, _ = PmdArrivalLogWriter.floor_ms([d for _, d in pts])
    assert est - 250.0 < 100.0, f"a quantum-sized error would be ~1000 ms; got {est - 250.0:.1f}"


def test_the_real_reason_to_fit_the_ring_is_skew_not_quantisation():
    """`PAT-PACKET-ARRIVAL` §6 measures the ring's counter at 1-55 ppm against the host. Over an 8 h
    night 55 ppm is 1.6 s of drift, so a single flat number is wrong by roughly half of it whatever
    the quantisation does — measured here at -705 ms, against PAT's 10 ms budget."""
    pts = _plant(250.0, 55.0, quant_ms=1000.0, jitter_ms=5.0)
    tr = _truth(250.0, 55.0, pts)
    flat, _ = PmdArrivalLogWriter.floor_ms([d for _, d in pts])
    assert abs(flat - tr) > 500.0, f"a flat estimate should be far out on a 55 ppm night, got {flat}"
    assert co.estimate(pts)["offset_ms"] == pytest.approx(tr, abs=10.0)


# ─── the certificate: it exists because each estimator breaks somewhere ──────────────────────────


def test_one_early_outlier_drags_the_envelope_and_the_certificate_catches_it():
    """The envelope constrains the line below EVERY point, so a single early packet redefines it.

    Paxson's median-of-minima does not move. That disagreement is the whole reason both are computed,
    and `offset_ms` must come back None rather than handing over the dragged number.
    """
    pts = _plant(400.0, 20.0, outlier=-500.0)
    tr = _truth(400.0, 20.0, pts)
    r = co.estimate(pts)
    assert r["ok"] is True, "an outlier is a bad estimate, not a bad input"
    assert r["certified"] is False
    assert r["offset_ms"] is None, "an uncertified night must not publish a plausible-looking float"
    assert abs(r["offset_envelope_ms"] - tr) > 100.0, "the envelope should have been dragged"
    assert abs(r["offset_paxson_ms"] - tr) < 10.0, "Paxson should have held"


def test_both_estimators_stay_visible_when_uncertified():
    """Diagnosis needs the pair. Publishing only the certified number would hide WHY it failed."""
    r = co.estimate(_plant(400.0, 20.0, outlier=-500.0))
    assert isinstance(r["offset_envelope_ms"], float) and isinstance(r["offset_paxson_ms"], float)
    assert r["agree_ms"] > co.AGREE_MAX_MS


def test_a_clean_night_is_certified():
    assert co.estimate(_plant(400.0, 20.0))["certified"] is True


# ─── refusals: no estimate, never a silent zero ─────────────────────────────────────────────────


def test_refuses_too_few_points():
    r = co.estimate([(float(i), 1.0) for i in range(co.MIN_POINTS - 1)])
    assert r == {"ok": False, "reason": "too-few", "n": co.MIN_POINTS - 1}
    assert "offset_ms" not in r, "a refusal must not carry a readable offset"


def test_refuses_when_every_point_shares_one_t():
    r = co.estimate([(0.0, float(i)) for i in range(200)])
    assert r == {"ok": False, "reason": "no-span", "n": 200}


def test_refuses_an_implausible_skew():
    """Past 5% these two columns are not the two clocks we think they are — a misparse, a unit
    mismatch, a shifted column. Correcting by that much fabricates a timebase (Clock Contract §7)."""
    r = co.estimate([(t / 10.0, t * 1000.0) for t in range(200)])
    assert r["ok"] is False and r["reason"] == "implausible-skew" and r["n"] == 200
    assert abs(r["slope_ppm"]) > co.MAX_PPM


def test_refuses_when_no_two_subset_minima_have_distinct_t():
    """Paxson can fail while the envelope succeeds: if every subset's minimum lands on the same t
    there is no slope to take a median of. The pair must refuse together, not half-report."""
    pts = [(0.0, 0.0)] * 99 + [(100.0, 1e6)]  # the lone late point is never a subset minimum
    r = co.estimate(pts)
    assert r["ok"] is False and r["reason"] == "no-span"


def test_drops_non_finite_and_unparseable_pairs_rather_than_defaulting():
    """A fabricated 0 here would sit at the bottom of the cloud and silently BECOME the envelope.

    The junk is INTERLEAVED, not appended. With it all at the end, `continue` and `break` behave
    identically and the mutant that stops cleaning at the first bad pair survives — which it did.
    """
    good = _plant(400.0, 0.0, n=200, span=3000.0)
    junk = [
        (float("nan"), 1.0),
        (1.0, float("nan")),
        (float("inf"), 1.0),
        (1.0, float("-inf")),
        ("x", 1.0),
        (None, 1.0),
        (1.0, object()),
    ]
    mixed = []
    for i, p in enumerate(good):
        mixed.append(p)
        if i < len(junk):
            mixed.append(junk[i])  # a bad pair between two good ones, seven times over
    r = co.estimate(mixed)
    assert r["n"] == 200, f"junk leaked in, or cleaning stopped early: n={r['n']}"
    assert r["offset_ms"] == pytest.approx(400.0, abs=5.0)


# ─── the boundaries, each pinned with an EXACTLY-on-the-line fixture ─────────────────────────────


def test_span_is_measured_across_the_whole_recording():
    """`pts[-1] - pts[0]`, not an endpoint one sample in, and DIFFERENCED rather than summed.

    The axis is deliberately offset off zero. Every other fixture here starts at t = 0, where
    `pts[-1] - pts[0]` and `pts[-1] + pts[0]` are the same number — so a summed span survived every
    one of them, exactly as a zero-origin hull fixture hid the sign in the turn test. A fixture whose
    origin is 0 cannot see an error in a term multiplied by that origin.

    Pinned exactly: `span_sec` is what `skew_quotable` is decided on, and a near-miss span reads as a
    perfectly good number.
    """
    base = _plant(400.0, 20.0, n=4000, span=28800.0)
    r = co.estimate([(t + 5000.0, d) for t, d in base])
    assert r["span_sec"] == 28800.0
    assert r["t_ref_sec"] == pytest.approx(19400.0, abs=1.0)


def test_the_slope_is_reported_in_ppm_not_a_number_near_it():
    """A 0.1 % error in the ms/s -> ppm conversion is invisible against a loose tolerance, and ppm is
    quoted to two decimals. Planted at 200 ppm so a 0.1 % slip is 0.2 — far outside this bound."""
    r = co.estimate(_plant(400.0, 200.0))
    assert r["slope_ppm"] == pytest.approx(200.0, abs=0.05)


def test_a_skew_of_exactly_max_ppm_is_accepted_not_refused():
    """`MAX_PPM` is an EXCLUSIVE bound: 5 % is the largest rate still believed, not the first refused.

    A perfectly linear 50 ms/s ramp is exactly 50000 ppm, so `>` accepts and `>=` refuses — and a
    silently-shifted bound would make the refusal fire one crystal earlier than documented.
    """
    r = co.estimate([(float(t), 50.0 * t) for t in range(200)])
    assert r["ok"] is True and r["slope_ppm"] == 50000.0


def test_agreement_of_exactly_the_budget_still_certifies():
    """`AGREE_MAX_MS` is INCLUSIVE: agreement AT the budget passes, since the budget is the
    requirement rather than the first failure.

    Constructed to land on it exactly. A flat cloud with one deep point at t=0: Paxson's
    median-of-minima ignores a single outlier among 20 subset minima, so its line is exactly d = 0,
    while the envelope is dragged onto the lone hull edge (0,-20) -> (T,0), whose value at the
    centroid is exactly -10. `agree` is then bit-exactly 10.0 (verified at n = 100, 200 and 400).
    """
    pts = [(0.0, -20.0)] + [(float(t), 0.0) for t in range(1, 200)]
    r = co.estimate(pts)
    assert r["agree_ms"] == 10.0
    assert r["certified"] is True, "agreement exactly at the budget must certify"


# ─── the span gate: the offset still ships, only the RATE is withheld ────────────────────────────


def test_short_span_withholds_the_rate_but_keeps_the_offset():
    """A ppm off too short a baseline is the error the Clock Contract calls out by name — the same H10
    reads -20.3 ppm over 373 min and -65.8 over 10.9. But the offset is what the envelope measured and
    stays usable, so `skew_quotable` is separate from `ok` rather than sinking the whole estimate."""
    r = co.estimate(_plant(400.0, 20.0, n=500, span=600.0))
    assert r["ok"] and r["skew_quotable"] is False
    assert r["offset_ms"] == pytest.approx(406.0, abs=5.0)


def test_long_span_quotes_the_rate():
    assert co.estimate(_plant(400.0, 20.0))["skew_quotable"] is True


def test_the_disputed_band_is_not_quotable():
    """THE BOUNDARY NOBODY TESTED. The fixtures above bracket 600 s (False) and 8 h (True); nothing
    exercised the 2400-3600 s band, which is exactly where the two lanes disagreed — `clock_offset`
    called a 40-minute rate quotable while `tools/dual-clock-rate.mjs:118` refused the same quantity
    under 60 min as "not a rate". An untested boundary is how one number came to answer two questions.

    3000 s sits inside that band. It is NOT quotable: §517 answers resolvability under 1 h with `no`.
    The OFFSET stays usable at that span — that is the point of `skew_quotable` being separate from
    `ok`, and it is asserted here so a future tightening cannot quietly sink the whole estimate."""
    r = co.estimate(_plant(400.0, 20.0, n=2000, span=3000.0))
    assert r["ok"] is True, r
    assert r["skew_quotable"] is False, r
    # DERIVED, not copied. The envelope reports the offset at the span CENTROID, so a 20 ppm drift
    # contributes ppm x (span/2): 400 + 20e-6 x 1500 s x 1000 = 430 ms here, and 406 ms for the 600 s
    # fixture above. Carrying that fixture's 406.0 over to this one fails by 24 ms — the number is a
    # function of the span, and the first draft of this test copied it as if it were a constant.
    assert r["offset_ms"] == pytest.approx(400.0 + 20e-6 * (3000.0 / 2) * 1000.0, abs=5.0)


def test_the_floor_is_the_resolvability_one_not_the_correction_one():
    """Pins WHICH question the constant answers, not just its value. A later reader tempted to
    re-borrow `ecgdex-dsp.js`'s 2400 (a correction-application threshold, measured net-beneficial
    where it stands) would pass a value check and fail this one."""
    assert co.SPAN_MIN_SEC == 3600.0
    assert co.estimate(_plant(400.0, 20.0, n=2000, span=2400.0))["skew_quotable"] is False
    assert co.estimate(_plant(400.0, 20.0, n=3000, span=3700.0))["skew_quotable"] is True


def test_a_rate_that_the_two_estimators_do_not_agree_on_is_NOT_quotable():
    """The span alone says that a rate is resolvable, not that it is the clock's. One early last point
    tilts the envelope by 17 ppm over 8 h and a 2 s step tilts it by 139, and the offsets disagree in
    both. The rate stays readable as `slope_ppm`; only the flag refuses."""
    clean = _plant(100.0, 20.0, jitter_ms=5.0)
    assert co.estimate(clean)["skew_quotable"] is True
    early = clean[:-1] + [(clean[-1][0], clean[-1][1] - 500.0)]
    step = [(t, d + (2000.0 if i >= len(clean) // 2 else 0.0)) for i, (t, d) in enumerate(clean)]
    for pts, wrong_by in ((early, 17.4), (step, 139.0)):
        r = co.estimate(pts)
        assert r["span_sec"] >= co.SPAN_MIN_SEC and r["certified"] is False, r
        assert abs(r["slope_ppm"] - 20.0) == pytest.approx(wrong_by, abs=1.0), r
        assert r["skew_quotable"] is False, r


# ─── the pieces, directly ───────────────────────────────────────────────────────────────────────


def test_the_answer_does_not_depend_on_where_the_caller_starts_t():
    """`lower_envelope` is only bounded for t >= 0, so `estimate` shifts rather than trusting the caller.

    Without the shift a negative-t axis still returns a line below all the points — it is just no longer
    the LP's optimum, and nothing says so. Same offset, same slope, from three different origins; only
    `t_ref_sec` moves, and it moves into whatever coordinates the caller used.
    """
    base = _plant(400.0, 20.0)
    got = [co.estimate([(t + shift, d) for t, d in base]) for shift in (0.0, 1.786e9, -30000.0)]
    for r in got[1:]:
        assert r["offset_ms"] == pytest.approx(got[0]["offset_ms"], abs=0.5)
        assert r["slope_ppm"] == pytest.approx(got[0]["slope_ppm"], abs=0.05)
    assert got[2]["t_ref_sec"] == pytest.approx(got[0]["t_ref_sec"] - 30000.0, abs=1.0)


def test_lower_hull_drops_points_above_the_hull():
    assert co._lower_hull([(0.0, 0.0), (1.0, 1.0), (2.0, 0.0)]) == [(0.0, 0.0), (2.0, 0.0)]
    assert co._lower_hull([(0.0, 0.0), (1.0, -1.0), (2.0, 0.0)]) == [(0.0, 0.0), (1.0, -1.0), (2.0, 0.0)]


# ─── the hull turn test, pinned at each of its three degrees of freedom ──────────────────────────
# Every one of these was a SURVIVING MUTANT under tests that already had 100% branch coverage. The
# turn test has a sign, a comparison and a threshold, and reaching the line proves none of them.


def test_hull_drops_collinear_interior_points():
    """`cross > 0` POPS a collinear point (cross == 0); `>=` would keep it.

    Not academic — a perfectly linear delay ramp is the noise-free case this estimator is built for,
    and the hull walk sees cross == 0 at every interior point of it.
    """
    assert co._lower_hull([(0.0, 0.0), (1.0, 1.0), (2.0, 2.0)]) == [(0.0, 0.0), (2.0, 2.0)]


def test_hull_keeps_a_turn_of_exactly_one():
    """Pins the THRESHOLD at 0 rather than at some small positive number.

    `(0,0) (1,0) (2,1)` has cross exactly 1, so `> 0` keeps the middle vertex and `> 1` drops it.
    """
    assert co._lower_hull([(0.0, 0.0), (1.0, 0.0), (2.0, 1.0)]) == [(0.0, 0.0), (1.0, 0.0), (2.0, 1.0)]


def test_hull_turn_test_is_measured_from_the_origin_vertex():
    """Pins the SIGN of the `p[0] - ox` term. The other hull fixtures all start at x == 0, where
    `p[0] - ox` and `p[0] + ox` are the same number — so they cannot see this at all."""
    assert co._lower_hull([(10.0, 0.0), (11.0, 1.0), (12.0, 0.0)]) == [(10.0, 0.0), (12.0, 0.0)]


def test_lower_envelope_accepts_a_two_vertex_hull():
    """Two vertices is the MINIMUM that determines a line, and the common case: a clean ramp hulls to
    its two endpoints. `len(hull) < 2` must admit it; `<= 2` or `< 3` would refuse every such night."""
    assert co.lower_envelope([(0.0, 0.0), (1.0, 1.0)]) == (1.0, 0.0)


def test_floor_by_t_keeps_the_minimum_at_each_t():
    assert co._floor_by_t([(0.0, 5.0), (0.0, 2.0), (0.0, 9.0), (1.0, 3.0)]) == [(0.0, 2.0), (1.0, 3.0)]


def test_duplicate_t_still_weights_the_objective():
    """Only the minimum at a t can be an active constraint, but the duplicates still WEIGHT that t in
    the LP objective. Dropping them would change which hull edge wins, so `n_total`/`sum_t` are taken
    over the original set — this pins that they are actually threaded through."""
    pts = sorted([(0.0, 0.0), (10.0, -1.0)] + [(20.0, 0.0)] * 50)
    weighted = co.lower_envelope(pts)  # sum_t dominated by the late point
    unweighted = co.lower_envelope(pts, n_total=3, sum_t=30.0)  # as if the duplicates were collapsed
    assert weighted != unweighted, "the duplicates did not reach the objective"


def test_lower_envelope_returns_none_without_two_distinct_t():
    assert co.lower_envelope([(1.0, 1.0), (1.0, 2.0)]) is None


def test_paxson_returns_none_when_it_cannot_form_a_slope():
    assert co.paxson([(1.0, 1.0)]) is None


def test_median_handles_both_parities():
    assert co._median([3.0, 1.0, 2.0]) == 2.0
    assert co._median([4.0, 1.0, 3.0, 2.0]) == 2.5


def _paxson_fixture():
    """20 subsets of 10, each with ONE unambiguous minimum, on a SAWTOOTH WITH DRIFT.

    The shape is load-bearing and three earlier ones were rejected for being blind, each in a way that
    looked fine until the mutant was applied:

    * a straight line makes every pairwise slope identical, so the pair set cannot matter;
    * a SYMMETRIC parabola puts the median at 0 for every pair set — the same blindness, new shape;
    * any MONOTONE curve leaves the subset minima unchanged when the partition window is widened,
      because min(subset i, subset i+1) is still subset i's minimum. That one silently hid the
      chunk-stride mutant, and a fixture that cannot see a mutant is not evidence about it.

    Non-monotone so widening the window picks a different minimum; drifting so the pair set matters.
    """
    pts = []
    for i in range(20):
        vmin = round(i * 0.6 + (0.0, -8.0, 4.0)[i % 3] + (10.0 if i > 13 else 0.0), 6)
        for k in range(10):
            pts.append((float(10 * i + k), vmin if k == 5 else vmin + 100.0))
    return pts


def test_paxson_partitions_by_count_and_takes_each_subset_minimum():
    """Known answer, pinned exactly — it fixes the CHUNKING (which points form each subset), the PAIR
    SET (which minima are differenced against which) and the slope ARITHMETIC in one assertion.

    Margins are real, not float noise: widening the chunk stride and dropping/adding adjacent pairs
    move the slope by 0.006-0.013 here, against a 1-ulp difference on the monotone fixture this
    replaced. A kill that rests on the last bit of a float is not a kill worth having.
    """
    a, b = co.paxson(_paxson_fixture())
    assert (a, b) == (0.10999999999999999, -2.8)


def test_paxson_slope_divides_by_the_time_difference():
    """Guards the two arithmetic confusions in the denominator — `t_j + t_i` for `t_j - t_i`, and a
    DELAY read where a time belongs. Both leave the code running and merely wrong: they move the
    slope to 0.044 and 0.063 against the true 0.110, which no tolerance on a fitted line would
    notice, because a wrong-but-plausible slope still produces a wrong-but-plausible offset."""
    a, _ = co.paxson(_paxson_fixture())
    assert a == pytest.approx(0.110, abs=1e-6)
    assert abs(a - 0.0442) > 0.01, "the denominator summed the times instead of differencing them"
    assert abs(a - 0.0634) > 0.01, "the denominator differenced a time against a delay"


def test_paxson_skips_a_pair_of_minima_that_share_a_timestamp():
    """The `mins[j][0] != mins[i][0]` guard exists to stop a zero denominator, and NOTHING ELSE reaches
    that divide — so reading either index off the wrong axis is an unguarded division by zero.

    Twenty points and twenty subsets means one point per subset, so every point is its own minimum;
    two of them share a t. The real guard skips that pair. Both index confusions raise here instead,
    which is why this is a crash test rather than a value test.
    """
    pts = (
        [(5.0, -1.0)]
        + [(float(i), 100.0) for i in range(1, 10)]
        + [(5.0, -2.0)]
        + [(float(i), 100.0) for i in range(11, 20)]
    )
    assert co.paxson(pts) == (0.0, 100.0)


def test_paxson_is_robust_where_least_squares_would_not_be():
    """The median-of-minima is the point of Paxson's estimator; a mean would follow the outlier."""
    pts = _plant(400.0, 0.0, outlier=-5000.0)
    a, b = co.paxson(pts)
    assert a * (sum(t for t, _ in pts) / len(pts)) + b == pytest.approx(400.0, abs=10.0)


# ─── the shipped alternative it is replacing ────────────────────────────────────────────────────


def test_floor_ms_has_no_time_model_and_a_skewed_night_exposes_it():
    """Measured on a real 8 h H10 capture, `floor_ms` sat 242 ms from the fitted value against PAT's
    10 ms budget — because it returns one number for a quantity that moved across the recording.
    This reproduces that gap on planted data so a regression cannot quietly restore the old behaviour."""
    pts = _plant(400.0, 20.0)
    fitted = co.estimate(pts)["offset_ms"]
    flat, _ = PmdArrivalLogWriter.floor_ms([d for _, d in pts])
    assert abs(fitted - flat) > 100.0, "the two must not agree on a skewed night"
    assert fitted == pytest.approx(_truth(400.0, 20.0, pts), abs=1.0), "and the fitted one is the right one"


def test_refuses_an_implausible_OFFSET_where_the_skew_is_perfectly_good():
    """🔴 THE SIBLING `implausible-skew` COULD NOT CATCH. A device on the wrong EPOCH adds a CONSTANT to
    every delay, which leaves the slope untouched — so the skew guard passes it and the offset is
    published. Measured on the corpus 2026-09-27: a night where the H10 sat on its 2019 firmware default
    published `offset_ms: 244174156601.746` with `"ok": true` — 7.74 years, certified. 192
    (night, device, stream) publications carried an offset beyond a year, every one ok=true."""
    pts = [(t * 10.0, 244174156601.7 + (t % 7) * 0.4) for t in range(400)]
    r = co.estimate(pts)
    assert r["ok"] is False and r["reason"] == "implausible-offset", r
    assert abs(r["slope_ppm"]) if "slope_ppm" in r else True  # the slope was never the problem
    assert "offset_ms" not in r, "a refusal carries no estimate — the hostAxis contract"


def test_the_offset_refusal_reads_the_ENVELOPE_not_the_certified_field():
    """The `_DURATION_S` shape, and why the bound is tested on the envelope. That pseudo-stream published
    `offset_ms: null` — uncertified, so the certified field was already silent — beside
    `offset_envelope_ms: 843790201937.193`, 26.7 years. A check on `offset_ms` alone would have left it
    standing, every night since 2026-09-13."""
    rnd = random.Random(11)
    # the two estimators disagree by more than AGREE_MAX_MS, so `offset_ms` would be None on success
    pts = [(t * 10.0, 843790201937.0 + (0.0 if t % 2 else 400.0) + rnd.uniform(0, 50)) for t in range(400)]
    r = co.estimate(pts)
    assert r["ok"] is False and r["reason"] == "implausible-offset", r
    assert abs(r["offset_envelope_ms"]) > co.CLOCK_IMPLAUSIBLE_S * 1000.0, r


def test_a_plausible_offset_is_untouched_by_the_new_bound():
    """The control: the bound must not reach a real link. 264 ms is the H10's own measured offset on a
    healthy night (2026-09-25, `offset_ms: -264.212`), and it must still certify."""
    rnd = random.Random(3)
    pts = [(t * 10.0, -264.2 + rnd.uniform(0, 4)) for t in range(400)]
    r = co.estimate(pts)
    assert r["ok"] is True and r["offset_ms"] is not None, r
    assert abs(r["offset_ms"] + 264.2) < 5.0, r


# ---------------------------------------------------------------------------------------------------
# THE BOUND'S OWN ARITHMETIC AND BOUNDARY.
#
# The tests above prove the refusal fires on the real `_DURATION_S` shape. These prove the three things
# that shape cannot see, because it is thirty years out and every variant of the bound refuses it: which
# unit the bound is in, which side of it is the last admitted reading, and that EITHER estimator alone
# is enough to trip it. A flat delay cloud puts both estimators on the same number by construction, so
# what an assertion here is about is the comparison and not the estimators' agreement.
# ---------------------------------------------------------------------------------------------------

_BOUND_MS = co.CLOCK_IMPLAUSIBLE_S * 1000.0


def _flat(delay_ms, n=120):
    """A delay cloud with no structure: the lower envelope and Paxson both land exactly on `delay_ms`."""
    return [(float(i), delay_ms) for i in range(n)]


def test_the_bound_is_a_year_in_MILLISECONDS():
    """A minute of offset is already absurd for a BLE link — and is still nine orders of magnitude from
    a wrong epoch, which is what this bound is for. The same constant divided rather than multiplied
    would put the line at 31.5 s and refuse this one, having measured nothing wrong with it."""
    r = co.estimate(_flat(60_000.0))
    assert r["ok"] is True and r["offset_ms"] is not None, r
    assert abs(r["offset_ms"] - 60_000.0) < 1.0, r


def test_exactly_a_year_out_is_the_last_reading_the_bound_ADMITS():
    """`>`, not `>=`. Which side the boundary falls on is a decision about a measurement that sits on
    it, not an accident of which comparison got typed; pinning it is how it stays one."""
    r = co.estimate(_flat(_BOUND_MS))
    assert r["ok"] is True, r
    assert r["offset_envelope_ms"] == _BOUND_MS, r


def test_half_a_part_per_thousand_past_the_year_refuses():
    """`* 1000.0` and not `* 1001.0`: the bound is a year, with no tolerance band bolted onto it."""
    r = co.estimate(_flat(co.CLOCK_IMPLAUSIBLE_S * 1000.5))
    assert r["ok"] is False and r["reason"] == "implausible-offset", r


def test_EITHER_estimator_alone_trips_the_refusal():
    """`or`, not `and` — and the asymmetry is the whole reason the refusal reads both.

    A shallow dip in the delay floor pulls the lower hull under the bound while Paxson's median of
    subset minima stays above it, so the two estimators straddle the line (31,535,999,000 ms vs
    31,536,001,000 ms) on one stream. `_DURATION_S` was the live case of exactly this: `offset_ms: null`
    — the certification already declining — beside an envelope 27 years out. A refusal that needed BOTH
    would have left it standing, which is the bug this pair of commits exists to close.
    """
    base, depth = _BOUND_MS + 1000.0, 2000.0
    pts = [(float(i), base - (depth if 50 <= i <= 70 else 0.0)) for i in range(120)]
    r = co.estimate(pts)
    assert r["ok"] is False and r["reason"] == "implausible-offset", r
    assert abs(r["offset_envelope_ms"]) < _BOUND_MS < abs(r["offset_paxson_ms"]), r


def test_the_refusal_PUBLISHES_both_estimators_to_the_microsecond():
    """A declined measurement is still a measurement: it carries the two numbers that caused it, at the
    same 3-decimal ms precision as a successful one, so a reader can tell a wrong epoch (years) from a
    misparsed column (hours) without re-running anything. `_DURATION_S`'s 843790201937.193 was legible
    for exactly this reason."""
    r = co.estimate(_flat(co.CLOCK_IMPLAUSIBLE_S * 1000.5 + 0.00125))
    assert r["offset_envelope_ms"] == 31551768000.001, r
    assert r["offset_paxson_ms"] == 31551768000.001, r


# ---------------------------------------------------------------------------------------------------
# THE PUBLISHED RECORD'S OWN PRECISION.
#
# Every field here is read by a consumer that does not re-run the estimate: `offset_ms` is spent as a
# correction, `agree_ms` decides whether to spend it, `slope_ppm` is quoted as a rate and `span_sec` is
# the baseline that makes the rate quotable. A digit added or dropped changes what those consumers see
# while every `ok`/`reason` assertion in this file stays green, so the precisions are pinned here.
# The point sets place each quantity's digits deliberately — a flat cloud puts both estimators on the
# same number, a dip separates them, a planted slope gives the rate its third decimal.
# ---------------------------------------------------------------------------------------------------

_T_GRID = [i * 30.0 for i in range(118)] + [3570.25]  # span .25, mean .2542 — two decimals each


def test_the_estimate_record_publishes_offsets_to_the_MICROSECOND_and_the_axis_to_a_tenth():
    """Offsets at 3 decimals of a millisecond because PAT's budget is 10 ms and a correction quoted
    coarser than a microsecond would round inside it; the time axis at a tenth of a second, which is
    all a span or a centroid means."""
    r = co.estimate([(t, 264.21237) for t in _T_GRID])
    assert r["span_sec"] == 3570.2 and r["t_ref_sec"] == 1770.3, r
    assert r["offset_ms"] == 264.212, r
    assert r["offset_envelope_ms"] == 264.212 and r["offset_paxson_ms"] == 264.212, r


def test_the_rate_is_published_to_a_HUNDREDTH_of_a_ppm():
    """0.01 ppm is 36 us/h — below anything this measurement can resolve and deliberately so: the
    figure is compared between nights and a coarser one would quantise the comparison itself."""
    r = co.estimate([(t, 264.21237 + 0.0123456 * t) for t in _T_GRID])
    assert r["slope_ppm"] == 12.35, r


def test_the_refused_skew_still_publishes_its_rate_to_a_TENTH_of_a_ppm():
    """A refusal reports the number that caused it: 5 % is far outside anything physical, so the reader
    is diagnosing a misparse or a unit mismatch and needs the magnitude, not precision."""
    r = co.estimate([(t, 100.0 + 60.00025 * t) for t in _T_GRID])
    assert r["ok"] is False and r["reason"] == "implausible-skew", r
    assert r["slope_ppm"] == 60000.2, r


def test_the_DISAGREEMENT_is_published_at_the_same_precision_as_the_offsets_it_compares():
    """`agree_ms` is what `certified` is decided on, against a 10 ms threshold, so it carries the same
    3 decimals as the two numbers it differences — and when it exceeds the threshold `offset_ms` is
    None while both per-estimator values stay readable, which is this record."""
    base, depth = 264.21237, 987.6543
    pts = [(i * 30.0, base + (0.0 if 50 <= i <= 70 else depth)) for i in range(120)]
    r = co.estimate(pts)
    assert r["agree_ms"] == 987.654, r
    assert r["offset_ms"] is None and r["certified"] is False, r
    assert r["offset_envelope_ms"] == 264.212 and r["offset_paxson_ms"] == 1251.867, r


def test_a_span_of_exactly_the_resolvability_floor_IS_quotable():
    """`>=`, not `>`: `SPAN_MIN_SEC` is the shortest baseline a rate may be quoted off, so a span of
    exactly that length is the first quotable one, not the last unquotable one. The offset ships either
    way — the flag is about the RATE, per the docstring and Clock Contract §7."""
    r = co.estimate([(i * (co.SPAN_MIN_SEC / 119.0), 264.2) for i in range(120)])
    assert r["span_sec"] == co.SPAN_MIN_SEC, r
    assert r["skew_quotable"] is True, r


def test_the_ENVELOPE_side_of_the_refusal_is_NOT_redundant():
    """Both disjuncts are load-bearing, and which one fires depends on the SIGN of the offset.

    The envelope is the lower of the two lines, so on a POSITIVE cloud Paxson is the larger magnitude
    and crosses the bound first — that is the case above. On a NEGATIVE one, which is the sign the H10
    actually has (its measured offset is -264 ms), the ordering inverts: the envelope is the larger
    magnitude and crosses first, while Paxson is still inside. Here the envelope sits 1000 ms past a
    bound of 31,536,000,000 ms and Paxson 1000 ms short of it, so only `abs(off_env)` can refuse it —
    and a bound widened on that side alone by a tenth of a percent would certify a device reading a
    year out.
    """
    base, depth = -(_BOUND_MS - 1000.0), 2000.0
    pts = [(i * 30.0, base - (depth if 50 <= i <= 70 else 0.0)) for i in range(120)]
    r = co.estimate(pts)
    assert r["ok"] is False and r["reason"] == "implausible-offset", r
    assert abs(r["offset_envelope_ms"]) > _BOUND_MS, r
    assert abs(r["offset_paxson_ms"]) < _BOUND_MS, (
        "Paxson must be INSIDE, or the other disjunct could carry the refusal on its own",
        r,
    )
