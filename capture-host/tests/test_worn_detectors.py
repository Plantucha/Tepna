# tepna-capture — tests/test_worn_detectors.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THREE worn detectors and one combiner, because ONE detector with ONE calibration domain left the
rate this box actually runs with no verdict at all — and, worse, no way to tell.

WHY IT EXISTS. `optical_worn` thresholds the ambient LEVEL and correctly refuses outside 55 Hz
(#1171). The box then moved to 176 Hz, so the refusal fired on every negotiation and the detector
went permanently silent. Silence was not the damage. `_set` only ever UPDATES, so the caller's
`if _worn is not None:` left the LAST verdict standing: measured 2026-08-13, the card read
`worn: True` for TEN HOURS while the armband streamed 496 MB into a desk, and the not-worn power drop
— armed at 180 s — could never fire because nothing ever said False.

THE PEGGING INVERTS BETWEEN THE TWO RATES, which is why this is two detectors and not one widened
threshold:

     55 Hz   worn = DARK (|median| ~1e2)    unworn = pegged bright ~3e5, and pegged is QUIET
    176 Hz   worn = PEGGED ~6.5e5 and QUIET unworn = unpegged room light, and that is NOISY

Measured 2026-08-13 over 90 windows of 30 s from 15 real 176 Hz Verity files: ambient SD 32.0–36.7
worn (n=54) against 141.4–30 399.3 desk (n=36). A clean 3.9x gap; the threshold is its geometric
midpoint (72.1 → 72), the same rule that produced the 5000.

⚠️ A THIRD DETECTOR — CARDIAC-BAND POWER — WAS TRIED AND REFUTED. It is the attractive idea
(periodicity is rate-independent, and unlike amplitude it does not conflate "not worn" with "worn
badly"), and on two hand-picked windows it showed a 94x separation. Over 474 corpus windows at 55 Hz,
468 fall in the overlap: worn median 0.026 against unworn 0.013, and the unworn MAXIMUM (1.088)
exceeds the worn maximum (0.882). Even at 176 Hz worn reaches 0.00089 while desk reaches 0.02234.
Do not re-derive it. The refutation is recorded here so the next person spends no corpus time on it.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import telemetry  # noqa: E402
from _srcscan import module_source  # noqa: E402

WORN_SD = [1000.0 + (i % 3) * 8.0 for i in range(400)]  # SD ~3.3 — deep under 72
DESK_SD = [1000.0 + (i % 7) * 900.0 for i in range(400)]  # SD ~2200 — far above 72


# ── sd_calibrated_for ───────────────────────────────────────────────────────────────────────────────


def test_an_unknown_rate_is_OUT_of_domain_here_unlike_the_level_detector():
    """The asymmetry is the point and it is deliberate. `calibrated_for` admits `None` because callers
    older than that parameter would otherwise lose worn detection entirely; this detector has no such
    callers, so admitting an unknown rate could only ever run it where it was never measured."""
    assert telemetry.sd_calibrated_for(None) is False
    assert telemetry.calibrated_for(None) is True, "the level detector's concession must not change"


def test_the_calibrated_rate_is_in_domain_and_a_neighbouring_rate_is_not():
    assert telemetry.sd_calibrated_for(176.0) is True
    assert telemetry.sd_calibrated_for(55.0) is False, "55 Hz is the LEVEL detector's domain, not this one"
    assert telemetry.sd_calibrated_for(135.0) is False


def test_the_tolerance_is_inclusive_at_its_edge_and_excludes_just_past_it():
    """Files measure 175.4–176.6, so the tolerance is a measurement wobble, not a rate menu."""
    assert telemetry.sd_calibrated_for(176.0 - telemetry._WORN_SD_FS_TOL_HZ) is True
    assert telemetry.sd_calibrated_for(176.0 + telemetry._WORN_SD_FS_TOL_HZ) is True
    assert telemetry.sd_calibrated_for(176.0 + telemetry._WORN_SD_FS_TOL_HZ + 0.01) is False


# ── ambient_stability_worn ──────────────────────────────────────────────────────────────────────────


def test_a_still_ambient_channel_reads_worn_and_a_noisy_one_reads_not_worn():
    assert telemetry.ambient_stability_worn(WORN_SD, fs=176.0) is True
    assert telemetry.ambient_stability_worn(DESK_SD, fs=176.0) is False


def test_it_REFUSES_rather_than_guesses_outside_its_domain():
    """`None` is not `False`. False drops the link for power; None changes nothing."""
    assert telemetry.ambient_stability_worn(WORN_SD, fs=55.0) is None
    assert telemetry.ambient_stability_worn(WORN_SD, fs=None) is None


def test_too_few_samples_is_no_verdict_not_a_verdict_of_not_worn():
    """A stream that has just opened must not be dropped for having said little."""
    assert telemetry.ambient_stability_worn(WORN_SD[:10], fs=176.0) is None
    assert telemetry.ambient_stability_worn([], fs=176.0) is None


def test_EXACTLY_min_samples_is_ENOUGH_and_one_fewer_is_not():
    """The guard is `< min_samples`, so exactly `min_samples` IS a measurement. Both edges asserted,
    because a test that only feeds 400 samples proves the guard exists and says nothing about where
    it sits — `<` and `<=` are then indistinguishable, and mutating one to the other survives the
    whole suite. Found by the diff-scoped mutation gate on this very branch."""
    n = telemetry._WORN_SD_MIN_SAMPLES
    at_the_edge = [1000.0 + (i % 3) * 8.0 for i in range(n)]
    assert telemetry.ambient_stability_worn(at_the_edge, fs=176.0) is True, (
        f"exactly {n} samples must yield a verdict — the guard refuses FEWER than min_samples"
    )
    assert telemetry.ambient_stability_worn(at_the_edge[:-1], fs=176.0) is None, (
        f"{n - 1} samples must not, or the boundary is off by one in the other direction"
    )


def test_the_FLOOR_of_two_is_the_binding_term_when_a_caller_asks_for_less():
    """`max(2, min_samples)` — two is the floor because a "spread" of one sample is not a spread. A
    caller passing `min_samples=2` must therefore get a verdict from exactly two samples; if the floor
    were 3 it would not. Nothing else in this file distinguishes those, since the default 256 makes
    `max(2, 256)` and `max(3, 256)` the same number."""
    assert telemetry.ambient_stability_worn([1000.0, 1000.0], fs=176.0, min_samples=2) is True
    assert telemetry.ambient_stability_worn([1000.0], fs=176.0, min_samples=1) is None, (
        "one sample can never be a spread, whatever the caller asks for"
    )


def test_None_and_NaN_samples_are_dropped_rather_than_poisoning_the_spread():
    dirty = ([None] * 5) + [float("nan")] * 5 + WORN_SD
    assert telemetry.ambient_stability_worn(dirty, fs=176.0) is True


def test_the_threshold_is_measured_and_the_boundary_is_STRICTLY_below():
    """Pins the constant against silent drift, and the comparison against an off-by-one flip. A value
    exactly AT the threshold is not 'under skin' — the gap it sits in is empty, so the edge is free."""
    assert telemetry._WORN_AMBIENT_SD_MAX == 72.0
    n = telemetry._WORN_SD_MIN_SAMPLES * 2
    at = [0.0 if i % 2 else 144.0 for i in range(n)]  # population SD exactly 72.0
    assert telemetry.ambient_stability_worn(at, fs=176.0) is False
    just_under = [0.0 if i % 2 else 143.9 for i in range(n)]
    assert telemetry.ambient_stability_worn(just_under, fs=176.0) is True


def test_it_uses_the_SPREAD_and_not_the_LEVEL_which_is_the_whole_reason_it_exists():
    """The canary. At 176 Hz a WORN armband's ambient pegs at ~650 000 — squarely inside the 55 Hz
    'unworn' cluster — so any implementation that looked at the magnitude would call it not worn. An
    implementation returning a constant, or reading the level, fails here and passes little else."""
    pegged_and_still = [-650_749.0 + (i % 3) * 8.0 for i in range(400)]
    assert telemetry.ambient_stability_worn(pegged_and_still, fs=176.0) is True
    assert telemetry.optical_worn(pegged_and_still, fs=55.0) is False, (
        "the LEVEL detector calls this same worn armband not-worn — the two regimes are opposite, "
        "which is why both detectors exist"
    )


# ── worn_verdict — the combiner ─────────────────────────────────────────────────────────────────────


def test_no_available_detector_yields_None_and_SAYS_SO():
    verdict, why = telemetry.worn_verdict()
    assert verdict is None
    assert "rate unknown" in why


def test_an_out_of_domain_rate_names_the_rate_so_the_operator_can_act():
    verdict, why = telemetry.worn_verdict(ambient=WORN_SD, fs=135.0)
    assert verdict is None
    assert "135 Hz" in why


def test_each_optical_detector_carries_its_own_rate_and_is_named_in_the_reason():
    v176, why176 = telemetry.worn_verdict(ambient=WORN_SD, fs=176.0)
    assert (v176, "ambient-stability" in why176) == (True, True)
    # The 55 Hz level detector REFUTES only, so a dark buffer gets no verdict — and the reason still
    # has to name the detector that abstained, which is the half this test owns.
    v55, why55 = telemetry.worn_verdict(ambient=[140.0] * 400, fs=55.0)
    assert (v55, "ambient-level" in why55) == (None, True)
    vbright, whybright = telemetry.worn_verdict(ambient=[9e5] * 400, fs=55.0)
    assert (vbright, "ambient-level" in whybright) == (False, True)


def test_the_device_s_own_contact_bit_votes_and_needs_no_ambient_at_all():
    """PPI contact is a measurement rather than an inference — desk 0/31877, worn 1/20957 on this
    hardware. It is unavailable exactly when SDK mode is on, which is what made the rest necessary."""
    assert telemetry.worn_verdict(ppi_flags=0x06)[0] is True
    assert telemetry.worn_verdict(ppi_flags=0x04)[0] is False
    assert telemetry.worn_verdict(ppi_flags=0x02)[0] is None, "unsupported bit reads 0 — not a verdict"


def test_WORN_WINS_a_disagreement_because_the_two_errors_do_not_cost_the_same():
    """A false NOT-WORN drops a live link mid-night and costs a recording; a false WORN costs a
    charge. So any single 'worn' vote carries. Today the optical domains are disjoint and cannot
    disagree — this pins the rule for the moment a rate calibrates both."""
    verdict, why = telemetry.worn_verdict(ppi_flags=0x06, ambient=DESK_SD, fs=176.0)
    assert verdict is True
    assert "ppi-contact" in why


def test_NOT_WORN_needs_every_opinion_to_agree():
    verdict, why = telemetry.worn_verdict(ppi_flags=0x04, ambient=DESK_SD, fs=176.0)
    assert verdict is False
    assert "ppi-contact" in why and "ambient-stability" in why


def test_an_abstaining_detector_does_not_veto_one_that_can_still_speak():
    """Ambient out of domain plus a live contact bit must still produce a verdict, not None."""
    verdict, why = telemetry.worn_verdict(ppi_flags=0x06, ambient=WORN_SD, fs=135.0)
    assert verdict is True
    assert "ambient" not in why


def test_the_LEVEL_detector_s_DOMAIN_travels_with_the_CALL_not_just_with_the_detector():
    """`optical_worn` refuses outside 55 Hz, so `worn_verdict` must hand it the rate it was given.

    A mutant that passes `fs=None` instead reads an UNKNOWN rate, which `calibrated_for` admits by
    design for callers older than the parameter — so a bright buffer at 135 Hz would vote NOT WORN
    at a rate nothing was measured at, and a not-worn vote drops a live link mid-night. 135 Hz is
    calibrated for neither optical detector, which is what makes the omission visible here."""
    assert telemetry.calibrated_for(None) is True, "an unknown rate is in domain — that is the hazard"
    verdict, why = telemetry.worn_verdict(ambient=[9e5] * 400, fs=135.0)
    assert (verdict, why) == (None, "no worn detector is available and in domain at 135 Hz")


def test_an_ABSTENTION_IS_NAMED_BESIDE_A_DECIDED_VERDICT_and_not_only_when_nothing_decided():
    """The no-verdict path names its abstention; this is the other half, on the DECIDED path.

    A dark 55 Hz buffer abstains because dark reads alike on skin and in a dark room, while the PPI
    contact bit decides. The operator acts on the reason, so the abstention has to survive the
    verdict: a reason that drops it reports a lone contact bit as the whole of the evidence."""
    verdict, why = telemetry.worn_verdict(ambient=[140.0] * 400, fs=55.0, ppi_flags=0x06)
    assert verdict is True
    assert why == "worn per ppi-contact; ambient-level abstains: dark reads alike on skin and in a dark room"


# ── CHARGING AT FULL — the hole the rising rule cannot reach ────────────────────────────────────────


def test_a_FULL_battery_that_has_not_moved_for_45_min_CLOSES_THE_FLAT_WINDOW():
    """`capture._read_batt` infers charging from a RISING battery, which is unambiguous and works
    everywhere it can fire. It cannot fire at 100 %: a full cell has nowhere to rise to. Measured
    2026-08-14 — the Verity streamed 80 min at 176 Hz with `battery` pinned at 100 and `charging`
    False throughout, so nothing downstream could tell a dock from a wrist.

    Streaming drains this hardware ~9 %/h (2026-08-10: 100 → 74 % in 3 h at 55 Hz, and 176 Hz costs
    more), so 45 min at full with no movement is ~7 points that did not happen.

    What closes is the WINDOW, not the question. The owner ruled on 2026-10-12 that flatness proves no
    charger — a fresh coin cell is flat too — so this `True` says only that the observation now spans
    long enough to be worth publishing, and `capture.py` publishes `charging: null` beside it."""
    assert telemetry.flat_window_closed(100, telemetry._BATT_FLAT_CHARGING_S) is True
    assert telemetry.flat_window_closed(100, telemetry._BATT_FLAT_CHARGING_S + 600) is True


def test_a_SHORT_flat_stretch_claims_NOTHING_rather_than_claiming_discharge():
    """Never False. Ten minutes of a steady reading has not proved the device is draining, and
    inventing that verdict would be the mirror of the bug being fixed."""
    assert telemetry.flat_window_closed(100, 600) is None
    assert telemetry.flat_window_closed(100, telemetry._BATT_FLAT_CHARGING_S - 1) is None


def test_it_claims_nothing_BELOW_full_because_the_rising_rule_owns_that_range():
    """Deliberately narrow. Flatness lower down is weak — a slow drain and a coarse reporting step look
    identical — and it does not need to work there: a battery below 100 that goes on charge RISES, and
    the existing rule catches it (measured 2026-07-19, Verity 35 → 61 %)."""
    assert telemetry.flat_window_closed(99, 7200) is None
    assert telemetry.flat_window_closed(35, 86400) is None


def test_junk_readings_are_refused_not_coerced():
    assert telemetry.flat_window_closed(None, 9999) is None
    assert telemetry.flat_window_closed(100, None) is None
    assert telemetry.flat_window_closed("full", 9999) is None
    assert telemetry.flat_window_closed(100, "ages") is None


def test_CHARGING_OVERRULES_a_contact_bit_that_says_worn():
    """⚠️ THE ONE INVERSION OF THE ASYMMETRY, and the reason is that the expensive error is not
    available here. Everywhere else "worn wins" because a false not-worn drops a live link and costs a
    night. A device in a dock is not on a wrist, so that error cannot be made — and on 2026-08-14 the
    contact bit said `worn` for 80 minutes while the strap sat on a charger."""
    verdict, why = telemetry.worn_verdict(ppi_flags=0x06, charging=True)
    assert verdict is False
    assert "charger" in why
    # …and with charging absent or false, the contact bit keeps the decision exactly as before.
    assert telemetry.worn_verdict(ppi_flags=0x06, charging=False)[0] is True
    assert telemetry.worn_verdict(ppi_flags=0x06)[0] is True


def test_charging_decides_even_when_no_other_detector_has_an_opinion():
    """It must not need a quorum: on the charger there may be no ambient window and no contact bit."""
    assert telemetry.worn_verdict(charging=True)[0] is False


# ── pulse prominence — the detector a dock cannot fool ──────────────────────────────────────────────
def _pulse(n=telemetry._PULSE_MIN_SAMPLES, fs=176.0, hz=1.0, amp=100.0, noise=5.0, seed=7):
    import math
    import random

    r = random.Random(seed)
    return [amp * math.sin(2 * math.pi * hz * i / fs) + r.gauss(0, noise) for i in range(n)]


def _noise(n=telemetry._PULSE_MIN_SAMPLES, sd=100.0, seed=11):
    import random

    r = random.Random(seed)
    return [r.gauss(0, sd) for _ in range(n)]


def test_a_clean_pulse_is_worn():
    assert telemetry.pulse_prominence_worn(_pulse(), fs=176.0) is True


def test_pure_noise_is_not_worn():
    assert telemetry.pulse_prominence_worn(_noise(), fs=176.0) is False


def test_prominence_separates_the_two_by_orders_of_magnitude():
    """The threshold is the geometric midpoint of measured populations; this pins the gap it sits in."""
    p = telemetry.pulse_prominence(_pulse(), fs=176.0)
    q = telemetry.pulse_prominence(_noise(), fs=176.0)
    assert p > 100 * q


def test_an_unknown_rate_is_out_of_domain():
    assert telemetry.pulse_prominence_worn(_pulse(), fs=None) is None


def test_below_nyquist_for_the_reference_band_is_refused():
    """Under ~30 Hz the 6-12 Hz reference band folds, so the ratio would compare a band to its own alias."""
    assert telemetry.pulse_prominence_worn(_pulse(), fs=20.0) is None


def test_too_few_samples_is_no_claim():
    assert telemetry.pulse_prominence_worn(_pulse(n=100), fs=176.0) is None


def test_a_flat_signal_yields_no_claim_rather_than_a_division_by_zero():
    assert telemetry.pulse_prominence([5.0] * telemetry._PULSE_MIN_SAMPLES, fs=176.0) is None
    assert telemetry.pulse_prominence_worn([5.0] * telemetry._PULSE_MIN_SAMPLES, fs=176.0) is None


def test_nones_and_nans_are_dropped_not_counted():
    vals = _pulse(n=telemetry._PULSE_MIN_SAMPLES) + [None, float("nan")]
    assert telemetry.pulse_prominence_worn(vals, fs=176.0) is True


def test_it_works_at_BOTH_measured_rates_which_is_why_it_has_no_rate_menu():
    """`sd_calibrated_for` pins ambient-stability to 176 Hz. This detector is rate-independent by
    construction and was measured at 55 and 176 Hz, so an exact-rate gate would reject data it handles."""
    assert telemetry.pulse_prominence_worn(_pulse(fs=55.0, hz=0.9), fs=55.0) is True
    assert telemetry.pulse_prominence_worn(_pulse(fs=176.0, hz=0.9), fs=176.0) is True


# ── the override, and its limit ─────────────────────────────────────────────────────────────────────
def test_a_pulse_OVERRULES_the_ambient_proxies():
    """A dock gives stable ambient (proxy says worn) and no pulse (direct measurement says not).
    The direct one wins — this is the case that streamed noise for 30 min on 2026-08-15."""
    v, why = telemetry.worn_verdict(ambient=WORN_SD, fs=176.0, ppg=_noise())
    assert v is False, why
    assert "pulse-prominence" in why and "ambient" not in why


def test_but_it_may_NOT_overrule_a_contact_bit():
    """A cold, poorly-perfused wrist can genuinely show no pulse, and a false not-worn costs a night.
    `worn_optical` does not own the drop; the contact bit does."""
    v, why = telemetry.worn_verdict(contact=True, ambient=WORN_SD, fs=176.0, ppg=_noise())
    assert v is True, why


def test_without_ppg_the_ambient_votes_stand_unchanged():
    before = telemetry.worn_verdict(ambient=WORN_SD, fs=176.0)
    after = telemetry.worn_verdict(ambient=WORN_SD, fs=176.0, ppg=None)
    assert before == after


def test_an_out_of_domain_pulse_vote_leaves_the_ambient_votes_alone():
    """Abstention must not silently delete the votes it was going to replace."""
    v, why = telemetry.worn_verdict(ambient=WORN_SD, fs=176.0, ppg=_pulse(n=100))
    assert "ambient" in why


# ─── §4.2 evidence-source independence ──────────────────────────────────────────────────────────


def test_every_detector_name_the_combiner_can_emit_is_mapped_to_a_source():
    """THE test that will actually fire. An unmapped detector silently counts as its OWN source, which
    OVER-states independence — the wrong direction. This pins the map to the combiner: add a detector
    without a source and CI says so, rather than an operator reading a reason string that implies two
    pieces of evidence where there is one."""
    import re

    src = module_source("telemetry.py")
    body = src[src.index("def worn_verdict(") :]
    body = body[: body.index("\ndef ", 1)]
    emitted = set(re.findall(r'votes\.append\(\("([a-z-]+)"', body))
    assert emitted, "the combiner appends no named votes — the scrape is wrong, not the code"
    unmapped = emitted - set(telemetry._WORN_SOURCE)
    assert not unmapped, f"detectors with no evidence source: {sorted(unmapped)}"


def test_detectors_sharing_a_signal_count_as_ONE_source():
    """`ambient-level` and `ambient-stability` are two statistics of one series; `hr-contact-bit` and
    `ppi-contact` are two characteristics of one physical sensor. Agreement between them is not
    corroboration (INTERDISCIPLINARY-LITERATURE-DIAGNOSIS §4.2)."""
    assert telemetry.independent_sources(["ambient-level", "ambient-stability"]) == ["optical-ambient"]
    assert telemetry.independent_sources(["hr-contact-bit", "ppi-contact"]) == ["device-contact"]
    assert telemetry.independent_sources(["ppi-contact", "ambient-level"]) == ["device-contact", "optical-ambient"]
    assert telemetry.independent_sources([]) == []


def test_an_unknown_detector_becomes_its_own_source_rather_than_vanishing():
    """Fails toward over-counting independence, which is why the mapping test above exists — but it must
    not silently DROP an unknown name, or the count would under-state the evidence instead."""
    assert telemetry.independent_sources(["ambient-level", "brand-new"]) == ["brand-new", "optical-ambient"]


def test_the_reason_string_is_unchanged_when_there_is_nothing_to_disambiguate():
    """The common case is one detector. Appending a qualifier there would be noise, and every existing
    consumer of `worn_why` reads that wording."""
    v, why = telemetry.worn_verdict(contact=True)
    assert (v, why) == (True, "worn per hr-contact-bit")


def test_correlated_agreement_is_REPORTED_as_one_source_when_it_occurs():
    """⚠️ NOT REACHABLE FROM PRODUCTION TODAY — capture.py's two call sites are disjoint (one passes
    ppi_flags/ambient/ppg, the other passes contact), so these two never vote together. That makes the
    current safety an ACCIDENT OF CALL-SITE SEPARATION rather than a property. This pins the behaviour
    for the day someone passes both."""
    sup, con = telemetry._PPI_CONTACT_SUPPORTED, telemetry._PPI_CONTACT
    v, why = telemetry.worn_verdict(contact=True, ppi_flags=sup | con)
    assert v is True
    assert "hr-contact-bit, ppi-contact" in why
    assert "1 independent source(s): device-contact" in why


# ── A HEARTBEAT OUTVOTES A NOT-WORN CONTACT BIT, one direction only ─────────────────────────────────


def test_a_heartbeat_outvotes_a_contact_bit_that_says_not_worn():
    """2026-09-20: contact=0 all night, 48–77 bpm in the same packets, 131 link drops. The rate is the
    thing itself; the bit is a proxy for electrode contact quality."""
    assert telemetry.worn_verdict(contact=False, beats=True) == (True, "worn per hr-beats")


def test_no_heartbeat_is_not_a_vote():
    """An absent beat can be a cold start or a bad second; the contact bit already speaks for the desk.
    So beats=False changes nothing — the drop can only ever be PREVENTED by this signal, never caused."""
    assert telemetry.worn_verdict(contact=False, beats=False) == telemetry.worn_verdict(contact=False)
    assert telemetry.worn_verdict(contact=None, beats=False)[0] is None


def test_a_MEASURED_charge_still_outranks_a_heartbeat_but_an_INFERRED_dock_does_not():
    """2026-09-22 04:00 on vigil: the H10 on a chest at 62 bpm, `charging: True` from the flat-at-100 %
    rule (a fresh CR2025 sits at 100 % for days), 140 link drops under 'not worn — on charger'. The
    inference was written for the Verity's dock and cannot tell a dock from a coin cell; the strap's
    own heartbeat can. A rising cell or the PMD's IN_CHARGER is a measurement and still wins."""
    for why in ("rising", "pmd-in-charger", None):
        v, reason = telemetry.worn_verdict(contact=False, beats=True, charging=True, charging_why=why)
        assert v is False and "charger" in reason, why
    v, reason = telemetry.worn_verdict(contact=False, beats=True, charging=True, charging_why="flat-at-full")
    assert (v, reason) == (True, "worn per hr-beats")
    # without a beat the inference still decides — the H10 on a desk at 100 % is dropped as before
    v, reason = telemetry.worn_verdict(contact=False, beats=False, charging=True, charging_why="flat-at-full")
    assert v is False and "charger" in reason


def test_hr_beats_reads_the_packet_not_the_bit():
    assert telemetry.hr_beats(57, 0) is True
    assert telemetry.hr_beats(0, 2) is True  # RR intervals alone are beats
    assert telemetry.hr_beats(0, 0) is False  # the off-body shape
    assert telemetry.hr_beats(None, 0) is None  # no measurement, no vote
    assert telemetry.hr_beats(300, 0) is False  # not a human rate
    assert telemetry.hr_beats(29, 0) is False and telemetry.hr_beats(30, 0) is True


# ── ecg_offbody — the H10's off-body noise, which its own HR algorithm reads as a heartbeat ─────────────
def test_ecg_block_level_is_the_block_standard_deviation():
    assert telemetry.ecg_block_level([100, -100] * 650) == 100.0
    assert telemetry.ecg_block_level([5.0]) is None and telemetry.ecg_block_level([]) is None


def test_ecg_offbody_separates_the_measured_populations():
    """Corpus 2026-09-27 (147 sessions): sustained worn max 176 µV, settled off-body min 567 µV."""
    assert telemetry.ecg_offbody([176.0] * 12) is None
    assert telemetry.ecg_offbody([567.0] * 12) is True
    assert telemetry.ecg_offbody([90.0] * 12) is None, "a dry strap is QUIET — the case hr_beats exists for"


def test_ecg_offbody_threshold_is_strict_and_is_the_stated_constant():
    t = telemetry._ECG_OFFBODY_UV
    assert t == 320.0
    assert telemetry.ecg_offbody([t] * 12) is None
    assert telemetry.ecg_offbody([t + 0.1] * 12) is True
    assert telemetry.ecg_offbody([1000.0] * 12, threshold=2000.0) is None


def test_ecg_offbody_needs_seven_of_twelve_loud_blocks():
    """The worn run on record (2026-09-13 21:35) is six loud 10-s epochs. `median` would average the 6th
    and 7th and could cross; `median_low` cannot."""
    six = [5000.0] * 6 + [100.0] * 6
    assert telemetry.ecg_offbody(six) is None
    assert telemetry.ecg_offbody([5000.0] * 7 + [100.0] * 5) is True
    assert telemetry.ecg_offbody([700.0] * 6 + [100.0] * 6) is None  # `median` gives 400 here


def test_ecg_offbody_reads_only_the_last_window_and_never_counts_a_gap_as_quiet():
    assert telemetry.ecg_offbody([5000.0] * 8 + [100.0] * 12) is None, "the removal is over; the strap is back on"
    assert telemetry.ecg_offbody([100.0] * 8 + [5000.0] * 12) is True
    assert telemetry.ecg_offbody([5000.0] * 11) is None, "under two minutes is no verdict"
    assert telemetry.ecg_offbody([5000.0] * 11 + [None]) is None, "an unmeasured block is dropped, not quiet"
    assert telemetry.ecg_offbody(None) is None and telemetry.ecg_offbody([]) is None
    assert telemetry.ecg_offbody([5000.0] * 4, n_blocks=4) is True


def test_a_beat_read_off_noise_is_withdrawn_and_the_strap_is_not_worn():
    """THE PLANT, at the combiner: contact absent + a rate in the packet — the dry-strap shape — over an ECG
    that is electrode noise."""
    assert telemetry.worn_verdict(contact=False, beats=True, ecg_noise=True) == (
        False,
        "not worn per hr-contact-bit, ecg-level",
    )
    # anti-vacuity: the identical packet without the ECG evidence is the 2026-09-20 dry strap, and stays worn
    assert telemetry.worn_verdict(contact=False, beats=True, ecg_noise=None) == (True, "worn per hr-beats")
    assert telemetry.worn_verdict(beats=True, ecg_noise=True) == (False, "not worn per ecg-level")


def test_the_ecg_level_cannot_outvote_the_contact_bit():
    assert telemetry.worn_verdict(contact=True, beats=True, ecg_noise=True) == (True, "worn per hr-contact-bit")


def test_a_beat_read_off_noise_does_not_rescue_an_inferred_dock():
    """The beat is withdrawn before BOTH of its uses: an H10 at a flat 100 % on a desk is not held off the
    charger verdict by the noise rate its HR algorithm reads."""
    kw = dict(contact=False, beats=True, charging=True, charging_why="flat-at-full")
    assert telemetry.worn_verdict(**kw)[0] is True
    assert telemetry.worn_verdict(**kw, ecg_noise=True)[0] is False


# ── the survivors the mutation gate found on the functions this unit touched (2026-09-27) ───────────────
def test_ecg_block_level_measures_from_two_samples():
    """Two samples ARE a spread; the refusal is for fewer."""
    assert telemetry.ecg_block_level([3.0, -3.0]) == 3.0


def test_hr_beats_220_bpm_is_the_last_plausible_rate():
    assert telemetry.hr_beats(220, 0) is True
    assert telemetry.hr_beats(221, 0) is False


def test_each_reason_names_its_detector_exactly():
    """EQUALITY, not `in`: a reason reading "XXpulse-prominenceXX" CONTAINS "pulse-prominence", so a
    substring check passed a mangled vote name. The reason string is what the worn record persists and
    what an operator reads."""
    assert telemetry.worn_verdict(ambient=[140.0] * 400, fs=55.0) == (
        None,
        "no verdict — ambient-level abstains: dark reads alike on skin and in a dark room",
    )
    assert telemetry.worn_verdict(ambient=[9e5] * 400, fs=55.0) == (False, "not worn per ambient-level")
    assert telemetry.worn_verdict(ppg=_pulse(), fs=176.0) == (True, "worn per pulse-prominence")
    assert telemetry.worn_verdict(charging=True) == (False, "not worn — on charger (a docked device is not on a wrist)")
    assert telemetry.worn_verdict() == (None, "no worn detector is available and in domain (PPG rate unknown)")


def test_a_worn_reason_counts_the_sources_of_the_WORN_votes_only():
    """A dissenting vote from the same source must not reach the independence note: contact worn + PPI
    not-worn is one worn source named once, with no qualifier."""
    assert telemetry.worn_verdict(contact=True, ppi_flags=0x04) == (True, "worn per hr-contact-bit")
    assert telemetry.worn_verdict(contact=True, ppi_flags=0x06, beats=True) == (
        True,
        "worn per hr-contact-bit, hr-beats, ppi-contact (2 independent source(s): device-contact, device-heartbeat)",
    )


# ── THE MUSE S ATHENA OFF THE HEAD (board #16229, #16266) ─────────────────────────────────────────────
# Synthetic blocks only. An electrode alternates ±sd around 8000 counts, so its block spread is `sd`; an
# optical channel holds `mean`. The thresholds and the specimen they came from are in telemetry.py.


def _muse_block(w, loud=0, sd_loud=5000.0, sd_quiet=100.0, mean=120000.0, n_eeg=512, n_opt=128):
    for i in range(n_eeg):
        sign = 1 if i % 2 else -1
        w.add_eeg([8000 + sign * (sd_loud if c < loud else sd_quiet) for c in range(4)] + [0, 0, 0, 0])
    for _ in range(n_opt):
        w.add_optics([mean] * 4)
    return w.close_block()


def _muse_verdict(w):
    return telemetry.worn_verdict(muse_votes=w.votes())


def test_muse_a_band_on_the_head_reads_worn_from_both_sensors():
    w = telemetry.MuseWearWindow()
    assert _muse_block(w) == (0, False)
    assert w.votes() == [("muse-electrodes", True, None), ("muse-light-level", True, None)]
    worn, why = _muse_verdict(w)
    assert worn is True and "muse-electrodes" in why and "muse-light-level" in why


def test_muse_a_removal_reads_not_worn_only_after_the_full_twelve_blocks():
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS - 1):
        assert _muse_block(w, loud=4, mean=13000.0) == (4, True)
    worn, why = _muse_verdict(w)
    assert worn is None, why
    assert "off in 11 of the 12 blocks" in why and "dark in 11 of the 12 blocks" in why
    _muse_block(w, loud=4, mean=13000.0)
    assert w.votes() == [("muse-electrodes", False, None), ("muse-light-level", False, None)]
    assert _muse_verdict(w)[0] is False


def test_muse_one_worn_block_resets_the_removal():
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS):
        _muse_block(w, loud=4, mean=13000.0)
    _muse_block(w)
    assert _muse_verdict(w)[0] is True
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS - 1):
        _muse_block(w, loud=4, mean=13000.0)
    assert _muse_verdict(w)[0] is None


def test_muse_a_slip_of_two_electrodes_stays_worn_however_long():
    """The owner's case: a short electrode slip is not a removal. Two loud electrodes vote worn."""
    w = telemetry.MuseWearWindow()
    for _ in range(3 * telemetry.MUSE_OFFHEAD_BLOCKS):
        _muse_block(w, loud=2)
    assert w.votes()[0] == ("muse-electrodes", True, None)
    assert _muse_verdict(w)[0] is True


def test_muse_three_loud_electrodes_abstain_with_the_count():
    w = telemetry.MuseWearWindow()
    _muse_block(w, loud=3)
    v = w.votes()[0]
    assert v[:2] == ("muse-electrodes", None) and "3 of 4 electrodes loud" in v[2] and "off in 0 of the 12" in v[2]


def test_muse_no_single_sensor_calls_a_removal():
    """All four electrodes loud with the LED light still returned: the electrodes say not worn, the
    optics say worn, and the combiner keeps worn. Dark optics with quiet electrodes: the same."""
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS):
        _muse_block(w, loud=4)
    assert w.votes() == [("muse-electrodes", False, None), ("muse-light-level", True, None)]
    assert _muse_verdict(w)[0] is True
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS):
        _muse_block(w, mean=13000.0)
    assert w.votes() == [("muse-electrodes", True, None), ("muse-light-level", False, None)]
    assert _muse_verdict(w)[0] is True


def test_muse_the_thresholds_are_strict_at_their_edges():
    w = telemetry.MuseWearWindow(n_blocks=1)
    assert _muse_block(w, loud=4, sd_loud=telemetry.MUSE_EEG_LOUD, mean=telemetry.MUSE_OPTICS_DARK) == (0, False)
    assert _muse_block(w, loud=4, sd_loud=telemetry.MUSE_EEG_LOUD + 1, mean=telemetry.MUSE_OPTICS_DARK - 1) == (4, True)
    assert _muse_verdict(w)[0] is False


def test_muse_one_bright_channel_keeps_the_block_lit():
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_EEG_MIN_N):
        w.add_eeg([8000.0] * 4)
    for _ in range(telemetry.MUSE_OPTICS_MIN_N):
        w.add_optics([13000.0, 13000.0, 13000.0, 90000.0])
    assert w.close_block() == (0, False)


def test_muse_a_thin_block_abstains_and_says_why():
    w = telemetry.MuseWearWindow()
    assert _muse_block(w, n_eeg=telemetry.MUSE_EEG_MIN_N - 1, n_opt=telemetry.MUSE_OPTICS_MIN_N - 1) == (None, None)
    worn, why = _muse_verdict(w)
    assert worn is None
    assert f"under {telemetry.MUSE_EEG_MIN_N} samples" in why and f"under {telemetry.MUSE_OPTICS_MIN_N} optical" in why
    assert _muse_block(w, n_eeg=telemetry.MUSE_EEG_MIN_N, n_opt=telemetry.MUSE_OPTICS_MIN_N) == (0, False)


def test_muse_a_preset_with_no_optics_leaves_the_electrodes_to_vote_alone():
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS):
        _muse_block(w, loud=4, n_opt=0)
    worn, why = _muse_verdict(w)
    assert worn is False and "muse-light-level abstains: no optical sample this session" in why


def test_muse_the_electrodes_wait_while_the_light_vote_is_one_block_short():
    """Heron #16278 case 1: one lit block, then 11 dark ones, all four electrodes loud throughout."""
    w = telemetry.MuseWearWindow()
    _muse_block(w, loud=4)
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS - 1):
        _muse_block(w, loud=4, mean=13000.0)
    worn, why = _muse_verdict(w)
    assert worn is None and "held back because the light vote abstains" in why and "dark in 11 of the 12" in why
    _muse_block(w, loud=4, mean=13000.0)
    assert _muse_verdict(w)[0] is False


def test_muse_an_optical_stall_beside_loud_electrodes_is_no_removal():
    """Heron #16278 case 2: twelve dark blocks, four loud electrodes, and a last block with 10 optical
    samples. The light vote abstains, so the electrodes hold their not-worn back."""
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS - 1):
        _muse_block(w, loud=4, mean=13000.0)
    _muse_block(w, loud=4, mean=13000.0, n_opt=10)
    worn, why = _muse_verdict(w)
    assert worn is None and "held back" in why and "optical samples a channel" in why


def test_muse_before_the_first_block_both_votes_abstain_with_a_name():
    worn, why = _muse_verdict(telemetry.MuseWearWindow())
    assert worn is None and why.count("no block has closed yet") == 2


def test_muse_the_block_resets_after_it_closes():
    w = telemetry.MuseWearWindow()
    _muse_block(w, loud=4, mean=13000.0)
    assert w.close_block() == (None, None)


def test_muse_a_long_removal_stays_not_worn():
    """The window holds the last 12 blocks, not every block: 30 off blocks still read not worn."""
    w = telemetry.MuseWearWindow()
    for _ in range(30):
        _muse_block(w, loud=4, mean=13000.0)
    assert w.votes() == [("muse-electrodes", False, None), ("muse-light-level", False, None)]


def test_muse_the_reasons_join_with_a_semicolon():
    """Each abstention stands as its own clause in `worn_why`, for no verdict and beside a not-worn."""
    a, b = ("muse-electrodes", None, "A abstains"), ("muse-light-level", None, "B abstains")
    assert telemetry.worn_verdict(muse_votes=[a, b]) == (None, "no verdict — A abstains; B abstains")
    worn, why = telemetry.worn_verdict(muse_votes=[("muse-electrodes", False, None), a, b])
    assert worn is False and why.endswith("; A abstains; B abstains"), why


def test_muse_votes_absent_leave_the_combiner_as_it_was():
    assert telemetry.worn_verdict(muse_votes=None) == telemetry.worn_verdict()
    assert telemetry.worn_verdict(muse_votes=[]) == telemetry.worn_verdict()


def test_muse_detectors_map_to_two_independent_sources():
    assert telemetry.independent_sources(["muse-electrodes", "muse-light-level"]) == ["device-eeg", "optical-level"]


# ── the light vote alone calls no Muse removal (board #19525, U32-2) ────────────────────────────────
def test_muse_the_light_waits_while_three_electrodes_are_loud():
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS):
        _muse_block(w, loud=3, mean=13000.0)
    assert [v[:2] for v in w.votes()] == [("muse-electrodes", None), ("muse-light-level", None)]
    worn, why = _muse_verdict(w)
    assert worn is None and "3 of 4 electrodes loud" in why
    assert "dark in all 12 blocks, held back because the electrode vote abstains" in why


def test_muse_the_light_waits_when_the_last_block_holds_too_few_electrode_samples():
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS - 1):
        _muse_block(w, loud=4, mean=13000.0)
    _muse_block(w, loud=4, mean=13000.0, n_eeg=telemetry.MUSE_EEG_MIN_N - 1)
    worn, why = _muse_verdict(w)
    assert worn is None and "held back because the electrode vote abstains" in why
    assert f"under {telemetry.MUSE_EEG_MIN_N} samples" in why
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS - 1):
        _muse_block(w, loud=4, mean=13000.0)
        assert _muse_verdict(w)[0] is None, "the thin block is still one of the last 12"
    _muse_block(w, loud=4, mean=13000.0)
    assert _muse_verdict(w)[0] is False


def test_muse_a_session_with_no_electrode_sample_leaves_the_light_to_vote_alone():
    w = telemetry.MuseWearWindow()
    for _ in range(telemetry.MUSE_OFFHEAD_BLOCKS):
        for _ in range(telemetry.MUSE_OPTICS_MIN_N):
            w.add_optics([13000.0] * 4)
        assert w.close_block() == (None, True)
    assert w.votes()[1] == ("muse-light-level", False, None)
    worn, why = _muse_verdict(w)
    assert worn is False and f"under {telemetry.MUSE_EEG_MIN_N} samples" in why


def test_a_new_window_has_seen_no_sample():
    """The two marks are booleans from the start: `False`, and not an absent value."""
    w = telemetry.MuseWearWindow()
    assert w._saw_eeg is False and w._saw_light is False
