# tepna-capture — tests/test_cpap_live.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`cpap_live` — is therapy running now, and has it ended long enough to harvest?

Both answers come from the shadow detector's `fg_state`, and both have the same trap: `therapy` is
None (not False) whenever the detector cannot see the machine — which is the COMMON case, since the
poll defers for the whole of a live stream."""

import pytest

import cpap_live as L

MIN = 60_000


# ── freshness: the age is a fact, not an assumption ─────────────────────────────────────────────


def test_the_stale_threshold_is_DERIVED_from_the_detector_poll_interval():
    """Not a felt number: three consecutive missed polls, so "unknown" means "older than the
    mechanism's own promise". Move the poll interval and the threshold moves with it."""
    assert L.stale_after_s(30.0) == 90.0
    assert L.stale_after_s(10.0) == 30.0
    assert L.stale_after_s(30.0, multiple=2) == 60.0
    # a nonsensical interval falls back rather than producing a zero/negative window
    for bad in (0, -5, None, "x"):
        assert L.stale_after_s(bad) == 90.0


def test_age_is_computed_from_ONE_clock_domain_and_never_reads_from_the_future():
    """Both operands are the box's own clock; a browser aging a foreign stamp subtracts two clocks.
    A clock step between publish and serve yields 0, not a negative duration."""
    assert L.detector_age_s(100_000, 40_000) == 60.0
    # A stamp from the "future" (a clock step between publish and serve) is an age NOBODY can state —
    # None, not 0: 0 read as "published this instant" and showed the reading as fresh (3326a41788d9).
    assert L.detector_age_s(100_000, 140_000) is None
    assert L.detector_age_s(100_000, 100_000) == 0.0  # the boundary: a reading of THIS instant is age 0
    assert L.detector_age_s(100_000, None) is None
    assert L.detector_age_s(None, 40_000) is None
    assert L.detector_age_s(100_000, "nope") is None


def test_a_FRESH_reading_reports_the_state_and_its_age():
    v = L.live_view({"fg_state": "Therapy", "therapy": True, "detector_host_ms": 100_000}, 130_000, 30.0)
    assert v["state"] == "Therapy" and v["therapy"] is True
    assert v["age_s"] == 30.0 and v["fresh"] is True
    assert v["stale_after_s"] == 90.0


def test_a_STALE_reading_degrades_to_unknown_and_STILL_reports_its_age():
    """🔴 The anti-fabrication requirement. A reading older than the detector's promise is not
    evidence about NOW, so the state is "unknown" — not the last value frozen in place. And the age is
    returned either way, so the page shows freshness as a fact the reader sees rather than an
    assumption the layout implies."""
    v = L.live_view({"fg_state": "Therapy", "therapy": True, "detector_host_ms": 0}, 200_000, 30.0)
    assert v["state"] == "unknown", "a 200 s old reading was reported as current"
    assert v["therapy"] is None, "a stale True must not survive as True"
    assert v["age_s"] == 200.0, "the age must be reported even when stale"
    assert v["fresh"] is False


def test_an_UNREACHABLE_detector_is_unknown_not_standby():
    """§2.6: `therapy` is None when the machine cannot be seen, and None must never render as "not in
    therapy". The stream deferral makes this the common case, not an edge one."""
    v = L.live_view({"fg_state": None, "therapy": None, "detector_host_ms": 100_000}, 110_000, 30.0)
    assert v["state"] == "unknown" and v["therapy"] is None
    assert v["age_s"] == 10.0, "the reading is recent even though its content is 'cannot see'"


def test_standby_is_reported_as_standby_when_fresh():
    v = L.live_view({"fg_state": "Standby", "therapy": False, "detector_host_ms": 100_000}, 110_000, 30.0)
    assert v["state"] == "Standby" and v["therapy"] is False and v["fresh"] is True


def test_a_missing_or_malformed_cpap_block_is_unknown_not_a_crash():
    for c in (None, {}, "not a dict", {"therapy": True}):
        v = L.live_view(c, 100_000, 30.0)
        assert v["state"] == "unknown" and v["age_s"] is None and v["fresh"] is False


def test_a_SUB_SECOND_poll_keeps_its_own_window_and_is_not_rounded_up_to_the_fallback():
    """The `p > 0` guard rejects a nonsensical interval, not a short one. A half-second poll is a
    legitimate configuration, and replacing its 1.5 s window with the 90 s fallback would call a
    reading 60× older than the mechanism's promise fresh."""
    assert L.stale_after_s(0.5) == 1.5
    assert L.stale_after_s(0.001) == 0.003


def test_a_multiple_of_ONE_is_honoured_and_the_floor_only_catches_a_nonsense_multiple():
    """`max(1, …)` exists so a zero or negative multiple cannot produce a window that is always
    expired. One missed poll is a real policy, so the floor must sit at 1 and not above it."""
    assert L.stale_after_s(10.0, multiple=1) == 10.0
    assert L.stale_after_s(10.0, multiple=0) == 10.0, "the floor"
    assert L.stale_after_s(10.0, multiple=-4) == 10.0, "the floor"


def test_the_window_live_view_USES_is_the_one_derived_from_ITS_OWN_poll_interval():
    """The interval reaches `stale_after_s` from the caller, so a view that substituted the fallback
    would report a 90 s window to the page while judging freshness by the same wrong number. Asserted
    at an interval that is NOT 30 s, because the fallback IS 30 s."""
    v = L.live_view({"fg_state": "Therapy", "therapy": True, "detector_host_ms": 100_000}, 110_000, 10.0)
    assert v["stale_after_s"] == 30.0 and v["fresh"] is True


def test_a_reading_EXACTLY_at_the_window_is_still_evidence():
    """The window is "older than the mechanism's own promise", so the promise itself is inside it.
    Excluding the boundary would make the third poll's own reading unknown at the instant it arrives."""
    v = L.live_view({"fg_state": "Therapy", "therapy": True, "detector_host_ms": 100_000}, 130_000, 10.0)
    assert v["age_s"] == 30.0 and v["age_s"] == v["stale_after_s"]
    assert v["fresh"] is True and v["state"] == "Therapy", "the boundary reading was discarded"


def test_the_DEVICES_OWN_WORD_is_shown_and_never_re_derived_from_the_therapy_flag():
    """`fg_state` carries states the boolean cannot express — a ramp is therapy, and a reader told
    "Therapy" while the machine says "Ramp" has been given a summary, not the reading."""
    v = L.live_view({"fg_state": "Ramp", "therapy": True, "detector_host_ms": 100_000}, 110_000, 30.0)
    assert v["state"] == "Ramp", "the detector's own word was replaced by a derived one"


def test_with_NO_fg_state_the_boolean_decides_BOTH_ways():
    """An older detector reading carries `therapy` and no `fg_state`, so the fallback must answer
    both ways round. A fallback fixed at either word would read as a measurement of the machine."""
    base = {"therapy": True, "detector_host_ms": 100_000}
    assert L.live_view(base, 110_000, 30.0)["state"] == "Therapy"
    assert L.live_view({**base, "therapy": False}, 110_000, 30.0)["state"] == "Standby"
    # an empty string is a reading that says nothing, so it takes the same fallback
    assert L.live_view({**base, "fg_state": ""}, 110_000, 30.0)["state"] == "Therapy"


def test_the_age_is_published_to_a_TENTH_of_a_second_and_stays_a_float():
    """A whole-second age reads as a precision the subtraction does not have at one end and hides a
    real sub-second difference at the other. One decimal is the published contract."""
    v = L.live_view({"fg_state": "Therapy", "therapy": True, "detector_host_ms": 100_000}, 101_234, 30.0)
    assert v["age_s"] == 1.2, "the age must be rounded to one decimal, not to a second and not to two"
    assert isinstance(v["age_s"], float)


# ── the therapy-end trigger ─────────────────────────────────────────────────────────────────────


def test_None_IS_NOT_AN_END_and_cannot_start_the_clock():
    """🔴 THE DEFECT THIS GUARDS. The detector defers for the whole of a live stream, so `therapy` is
    None throughout. If None started the end clock, a harvest would fire in the MIDDLE of therapy —
    a 2.4 GHz transfer beside a sleeping body, the exact contention the daily window exists to avoid."""
    w = L.observe(L.EndWatch(), True, 0)  # in therapy
    for t in range(1, 40):  # ...then 39 unreachable polls
        w = L.observe(w, None, t * MIN)
    assert w.ended_at_ms is None, "ignorance started the end clock"
    assert L.harvest_due(w, 40 * MIN)[0] is False


def test_None_DOES_NOT_CANCEL_an_end_clock_already_running():
    """The mirror case: once a real `therapy=False` has started the clock, going unreachable must not
    reset it, or a detector that drops out mid-debounce would postpone the harvest forever."""
    w = L.observe(L.observe(L.EndWatch(), True, 0), False, MIN)
    started = w.ended_at_ms
    w = L.observe(w, None, 3 * MIN)
    assert w.ended_at_ms == started
    assert L.harvest_due(w, 12 * MIN, debounce_s=600)[0] is True


def test_the_MASK_OFF_FLAP_does_not_fire_a_harvest():
    """The machine drops to standby and returns as the mask is refitted. An edge-trigger would already
    have harvested; the debounce is what makes the trigger safe at all."""
    w = L.observe(L.EndWatch(), True, 0)
    w = L.observe(w, False, 1 * MIN)  # mask off
    assert L.harvest_due(w, 3 * MIN, debounce_s=600)[0] is False, "fired inside the debounce"
    w = L.observe(w, True, 4 * MIN)  # back on
    assert w.ended_at_ms is None, "a resumed therapy did not cancel the pending end"
    assert L.harvest_due(w, 30 * MIN, debounce_s=600)[0] is False


def test_a_REAL_end_fires_once_the_debounce_holds_and_only_ONCE():
    w = L.observe(L.EndWatch(), True, 0)
    w = L.observe(w, False, 10 * MIN)
    due, why = L.harvest_due(w, 21 * MIN, debounce_s=600)
    assert due is True and "held for" in why
    w.fired_for = w.ended_at_ms  # the caller records the fire
    assert L.harvest_due(w, 30 * MIN, debounce_s=600)[0] is False, "re-fired on the next poll"


def test_a_NEW_therapy_period_re_arms_the_trigger_after_a_previous_fire():
    w = L.EndWatch(seen_therapy=True, ended_at_ms=1000, fired_for=1000)
    w = L.observe(w, True, 2 * MIN)  # a second session starts
    w = L.observe(w, False, 20 * MIN)  # and ends
    assert w.ended_at_ms == 20 * MIN
    assert L.harvest_due(w, 31 * MIN, debounce_s=600)[0] is True


def test_a_box_that_BOOTS_INTO_STANDBY_has_not_ended_anything():
    """Without this, every restart outside a session would look like a therapy end and harvest."""
    w = L.EndWatch()
    for t in range(10):
        w = L.observe(w, False, t * MIN)
    assert w.ended_at_ms is None and L.harvest_due(w, 20 * MIN)[0] is False


def test_harvest_due_refuses_rather_than_guesses_on_unusable_stamps():
    w = L.EndWatch(seen_therapy=True, ended_at_ms="bad")
    due, why = L.harvest_due(w, 100)
    assert due is False and "unusable" in why
    assert L.harvest_due(L.EndWatch(), 100)[1] == "no therapy end observed"


def test_a_CONTINUING_non_therapy_run_keeps_its_original_start_not_the_latest_reading():
    """Kills the "restart the clock on every False" reading of `observe`. Each subsequent standby poll
    must leave `ended_at_ms` alone — otherwise the debounce never elapses, because the clock resets
    every 30 s and the harvest that this trigger exists to schedule would never fire at all."""
    w = L.observe(L.observe(L.EndWatch(), True, 0), False, 5 * MIN)
    assert w.ended_at_ms == 5 * MIN
    for t in (6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16):
        w = L.observe(w, False, t * MIN)
        assert w.ended_at_ms == 5 * MIN, f"the end clock restarted at minute {t}"
    assert L.harvest_due(w, 16 * MIN, debounce_s=600)[0] is True


# ── the therapy-end CHAIN: spool first, card second (WU9 step 2) ────────────────────────
# Both retrievals ride 2.4 GHz on one box, so the chain orders them. The pre-stated bound is 30 min
# from the therapy end, and a stalled spool must never hold the card.

END = 1_700_000_000_000.0


def test_the_card_waits_while_the_spool_has_not_committed():
    ready, why, row = L.harvest_after_spool(None, END, END + 60_000)
    assert ready is False and row is None
    assert why == "the spool has not committed; 60s of 1800s"


def test_a_pull_that_finished_after_the_therapy_end_releases_the_card_with_its_row():
    """The gap is TEN MINUTES on purpose: the reason line divides milliseconds by 1000, and a shorter
    gap lets a one-in-a-thousand divisor error round back to the same printed second."""
    row_in = {"spool_type": "Summary", "committed_cursor": "cursor-0002", "rounds_committed": 2}
    ready, why, row = L.harvest_after_spool({"done_ms": END + 600_000, "row": row_in}, END, END + 610_000)
    assert ready is True
    assert row == row_in
    assert why == "the spool finished 600s after the therapy end"


def test_a_pull_that_finished_at_the_very_end_answers_it():
    """The spool's detector and the harvest's detector stamp ONE end up to a poll apart today
    (residue `2026-12-12-two-therapy-end-detectors-for-one-wu9-edge`), so the boundary itself counts."""
    ready, why, row = L.harvest_after_spool({"done_ms": END, "row": None}, END, END + 1_000)
    assert ready is True and row is None
    assert why == "the spool finished 0s after the therapy end"


def test_a_pull_from_before_the_therapy_end_belongs_to_an_earlier_night():
    stale = {"done_ms": END - 60_000, "row": {"spool_type": "Summary"}}
    assert L.harvest_after_spool(stale, END, END + 60_000) == (
        False,
        "the spool has not committed; 60s of 1800s",
        None,
    )


def test_the_bound_releases_the_card_at_thirty_minutes_and_names_the_incomplete_spool():
    # The DEFAULT bound, so this pins the 30 min the brief pre-stated.
    ready, why, row = L.harvest_after_spool(None, END, END + 1_800_000)
    assert ready is True and row is None
    assert why == "spool_incomplete_at_harvest: 1800s of 1800s"
    assert L.harvest_after_spool(None, END, END + 1_799_000)[0] is False, "one second early still waits"
    # A caller may shorten the bound, and the same boundary rule holds.
    assert L.harvest_after_spool(None, END, END + 60_000, bound_s=60.0)[1] == (
        "spool_incomplete_at_harvest: 60s of 60s"
    )


def test_an_order_nobody_can_decide_releases_the_card_rather_than_starving_it():
    ready, why, row = L.harvest_after_spool(None, None, END)
    assert ready is True and row is None
    assert why == "unusable timestamps; the chain cannot order the two pulls"


def test_an_unusable_spool_stamp_leaves_the_bound_in_charge():
    """The mailbox is the spool loop’s own, so a stamp it cannot write is a defect there. The chain
    must neither raise inside the harvest loop nor read the pull as finished."""
    mail = {"done_ms": "just now", "row": {"spool_type": "Summary"}}
    assert L.harvest_after_spool(mail, END, END + 60_000) == (
        False,
        "the spool has not committed; 60s of 1800s",
        None,
    )
    assert L.harvest_after_spool(mail, END, END + 1_800_000)[1].startswith("spool_incomplete_at_harvest")


# ── end_edge_mono: ONE detector, two axes (row 2026-12-12-two-therapy-end-detectors…) ──


def test_the_wall_edge_crosses_onto_the_monotonic_axis():
    """A session that ended 90 s before the reading maps to a monotonic stamp 90 s back."""
    assert L.end_edge_mono(1_700_000_000_000, 1_700_000_090_000, 500.0) == 410.0


def test_an_edge_read_in_the_same_instant_maps_to_the_reading():
    assert L.end_edge_mono(1_700_000_000_000, 1_700_000_000_000, 7.5) == 7.5


def test_an_edge_in_the_future_publishes_nothing():
    """A wall-clock step can date an edge AFTER the reading, and a pull on a night that never ended
    is worse than a late pull. So the answer is `None`, never a clamp to now."""
    assert L.end_edge_mono(1_700_000_001_000, 1_700_000_000_000, 7.5) is None


def test_an_unusable_stamp_publishes_nothing():
    assert L.end_edge_mono(None, 1_700_000_000_000, 7.5) is None
    assert L.end_edge_mono("never", 1_700_000_000_000, 7.5) is None
    assert L.end_edge_mono(1_700_000_000_000, None, 7.5) is None


# ── a value that is a float and not a time (row 2026-12-25-cpap-live-lets-a-stamp-…) ─────────────

NOT_A_TIME = (float("nan"), float("inf"), float("-inf"), "nan", True, False, 10**400, "word", None)


def test_finite_number_reads_a_number_and_refuses_each_value_that_is_not_one():
    assert L.finite_number("1787000000000") == 1787000000000.0
    assert L.finite_number(0) == 0.0 and L.finite_number(-1.5) == -1.5
    for v in NOT_A_TIME:
        with pytest.raises((TypeError, ValueError)):
            L.finite_number(v)
    for v, why in (
        (True, "a bool is not a number of seconds"),
        (10**400, "too large for a float"),
        (float("nan"), "not a finite number"),
    ):
        with pytest.raises(ValueError, match=f"^{why}$"):
            L.finite_number(v)


def test_poll_reached_knows_two_answers_and_says_None_for_every_other_cell():
    assert [L.poll_reached(c) for c in ("True", " true ", "1", 1, True)] == [True] * 5
    assert [L.poll_reached(c) for c in ("False", " FALSE ", "0", 0, False)] == [False] * 5
    assert [L.poll_reached(c) for c in ("", " ", "no", "yes", "None", None, "10")] == [None] * 7


def test_a_poll_interval_that_is_not_a_time_falls_back_to_30_s_so_a_reading_can_become_stale():
    for v in NOT_A_TIME:
        assert L.stale_after_s(v) == 90.0, v


def test_an_age_from_a_stamp_that_is_not_a_time_is_unknown():
    for v in NOT_A_TIME:
        assert L.detector_age_s(v, 1_000) is None, v
        assert L.detector_age_s(5_000, v) is None, v
        assert L.end_edge_mono(v, 5_000, 10.0) is None, v
        assert L.end_edge_mono(1_000, v, 10.0) is None, v


def test_a_harvest_is_never_due_on_a_stamp_that_is_not_a_time():
    """The fault: `nan < debounce` is false, so the card was walked with no wait at all."""
    for v in NOT_A_TIME:
        assert L.harvest_due(L.EndWatch(True, 1_000, None), v, 600.0) == (False, "unusable timestamps"), v
        if v is not None:  # None is the ordinary "no end yet", with its own reason
            assert L.harvest_due(L.EndWatch(True, v, None), 10**7, 600.0) == (False, "unusable timestamps"), v


def test_the_card_does_not_wait_for_ever_on_a_stamp_that_is_not_a_time():
    """The fault: `nan >= bound` is false, so the bound that protects the card was never reached."""
    for v in NOT_A_TIME:
        for end, now in ((v, 5_000), (1_000, v)):
            ready, why, row = L.harvest_after_spool(None, end, now)
            assert ready is True and why.startswith("unusable timestamps") and row is None, v
        # A finished pull with such a stamp answers nothing, and the bound still decides.
        spool = {"done_ms": v, "row": {"n": 1}}
        assert L.harvest_after_spool(spool, 1_000, 2_000)[0] is False, v
        ready, why, row = L.harvest_after_spool(spool, 1_000, 1_000 + 1_800_000)
        assert ready is True and why.startswith("spool_incomplete_at_harvest") and row is None, v


def test_an_auto_start_and_its_verdict_refuse_a_stamp_that_is_not_a_time():
    for v in NOT_A_TIME:
        w = L.StartWatch(1_000, None, None, 0, None)
        assert L.autostart_due(w, v) == (False, "unusable timestamps"), v
        if v is not None:  # None has its own meaning in both fields: no session, no back-off
            assert L.autostart_due(L.StartWatch(v, None, None, 0, None), 5_000)[1] == "unusable timestamps", v
            assert L.autostart_due(L.StartWatch(1_000, None, None, 1, v), 5_000)[1] == "unusable timestamps", v
        for a, b in ((v, 5_000), (1_000, v)):
            discard, why = L.false_start_verdict(a, b, manual=False)
            assert discard is False and why.startswith("unusable timestamps"), v
    # The ordinary back-off still counts down to its stamp, and ends on it.
    w = L.StartWatch(1_000, None, None, 1, 65_000)
    assert L.autostart_due(w, 5_000) == (False, "backing off after 1 failed start(s); 60s to go")
    assert L.autostart_due(w, 65_000)[0] is True


def test_the_debounce_line_names_the_true_seconds():
    w = L.EndWatch(True, 0, None)
    assert L.harvest_due(w, 500_501) == (False, "therapy ended 501s ago; debounce is 600s")


def test_an_end_held_for_exactly_the_debounce_is_due():
    assert L.harvest_due(L.EndWatch(True, 0, None), 600_000) == (True, "therapy ended and held for 600s")


@pytest.mark.parametrize(
    "ended,want",
    [
        (
            0,
            (True, "stream lived 0s < 240s (retain 120s + auto-stop hold 120s) — therapy did not sustain; false start"),
        ),
        (
            400,
            (True, "stream lived 0s < 240s (retain 120s + auto-stop hold 120s) — therapy did not sustain; false start"),
        ),
        (240_000, (False, "stream lived 240s ≥ 240s — a real session")),
    ],
)
def test_the_false_start_verdict_at_its_two_limits_with_the_default_times(ended, want):
    assert L.false_start_verdict(0, ended, manual=False) == want
