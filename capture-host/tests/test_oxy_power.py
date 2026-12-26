# tepna-capture — tests/test_oxy_power.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The power axis (`oxy_power.py`) — O2RING-POWER-AWARE-BLE-LIFECYCLE §23's adversarial set.

Every test is a claim the brief makes, phrased as the thing that must NOT happen: a connect-fail
loop, a harvest preempting live capture, a battery read as a reason to connect, a flicker of the
worn bit re-arming the idle sync, an illegal edge killing the daemon. The clock is injected, so
every deadline here is exact.
"""

from __future__ import annotations

import errno
import json

import pytest

import oxy_lifecycle
import oxy_power as P
import oxy_presence
from cpap_acq import FailureClass as F

S = P.PowerState
L = oxy_lifecycle.OxyState
ADDR = "AA:BB:CC:DD:E0:10"


def _pw(**kw):
    clock = {"t": 0.0}
    pw = P.RingPower(ADDR, mono=lambda: clock["t"], wall=lambda: "2026-09-05T00:00:00", **kw)
    return pw, clock


def _detected(pw, now=1.0):
    pw.note_scan_window(10.0, sightings=1)
    pw.note_presence("pres_present", now)
    assert pw.state is S.DEVICE_DETECTED
    return pw


def _fail(pw, now, failure=F.TIMEOUT, trigger="charger"):
    assert pw.attempt_allowed(now).allowed
    pw.attempt_started(trigger, now)
    return pw.attempt_finished(now + 1.0, ok=False, failure=failure)


# ── the machine itself ────────────────────────────────────────────────────────────────────────────
def test_every_state_is_reachable_and_every_legal_edge_names_real_states():
    reachable = {S.RADIO_IDLE}
    frontier = [S.RADIO_IDLE]
    while frontier:
        s = frontier.pop()
        for a, b in P.LEGAL_TRANSITIONS:
            if a is s and b not in reachable:
                reachable.add(b)
                frontier.append(b)
    assert reachable == set(S), set(S) - reachable


def test_radio_idle_cannot_jump_straight_to_harvesting_or_active_capture():
    pw, _ = _pw()
    for bad in (S.HARVESTING, S.ACTIVE_CAPTURE, S.CONNECTED_IDLE, S.DISCONNECTING):
        assert not pw.can(bad)
        with pytest.raises(P.InvalidTransition) as ei:
            pw.to(bad, "x")
        assert ei.value.frm is S.RADIO_IDLE and ei.value.to is bad
    assert pw.state is S.RADIO_IDLE and pw.counters.transitions == 0


def test_cooldown_and_backoff_never_lead_directly_into_connecting():
    """§12 — the connect-fail loop is an ILLEGAL EDGE, not a discouraged one."""
    assert (S.COOLDOWN, S.CONNECTING) not in P.LEGAL_TRANSITIONS
    assert (S.RESOURCE_WAIT, S.CONNECTING) not in P.LEGAL_TRANSITIONS
    # ERROR_BACKOFF → CONNECTING IS legal (a strike, not a cooldown) — but only through attempt_allowed


def test_guarded_edge_is_skipped_and_counted_never_raised():
    pw, _ = _pw()
    assert pw._try(S.HARVESTING, "impossible") is False
    assert pw.state is S.RADIO_IDLE
    assert pw.counters.illegal_skipped == 1
    assert pw.drain() == []


def test_self_edge_is_a_silent_noop_not_an_illegal_skip():
    pw, _ = _pw()
    assert pw._try(S.RADIO_IDLE, "again") is False
    assert pw.counters.illegal_skipped == 0 and pw.counters.transitions == 0


def test_transition_rows_are_power_axis_and_write_through_the_existing_row_format():
    pw, clock = _pw(device_id="ring-1", session_id="sess")
    clock["t"] = 12.5
    pw.to(S.PASSIVE_SCAN, "window")
    (row,) = pw.drain()
    assert isinstance(row, oxy_lifecycle.Transition)
    assert row.axis == P.AXIS == "power"
    text = row.as_row()
    # Cell 8, not the tail: `closed_at_duration` is appended tenth, and a power row never carries one.
    assert text.split(";")[8] == "power" and text.endswith(";power;")
    assert "pw_radio_idle;pw_passive_scan;window;ring-1;sess" in text
    assert pw.drain() == [], "drain hands each row over exactly once"


def test_radio_on_set_is_small_and_excludes_every_waiting_state():
    for s in (S.RADIO_IDLE, S.DEVICE_DETECTED, S.HARVEST_CANDIDATE, S.COOLDOWN, S.RESOURCE_WAIT, S.ERROR_BACKOFF):
        assert s not in P.RADIO_ON
    assert P.LINK_HELD < P.RADIO_ON


# ── §3/§7 scan policy ─────────────────────────────────────────────────────────────────────────────
def test_no_scan_policy_is_active_and_low_is_the_default():
    for pol in (P.SCAN_LOW, P.SCAN_MODERATE, P.SCAN_RESPONSIVE):
        assert pol.active is False
    assert P.scan_policy_for(S.RADIO_IDLE) is P.SCAN_LOW
    assert P.scan_policy_for(S.PASSIVE_SCAN) is P.SCAN_LOW
    assert P.scan_policy_for(S.COOLDOWN) is P.SCAN_LOW


def test_scan_duty_cycles_are_ordered_and_responsive_equals_todays_fifty_percent():
    assert P.SCAN_LOW.duty < P.SCAN_MODERATE.duty < P.SCAN_RESPONSIVE.duty
    assert P.SCAN_RESPONSIVE.duty == pytest.approx(0.5)
    assert P.SCAN_LOW.duty < 0.1


def test_scan_policy_escalates_with_state_and_sync_expectation():
    assert P.scan_policy_for(S.DEVICE_DETECTED) is P.SCAN_MODERATE
    assert P.scan_policy_for(S.HARVEST_CANDIDATE) is P.SCAN_RESPONSIVE
    assert P.scan_policy_for(S.RADIO_IDLE, sync_expected=True) is P.SCAN_RESPONSIVE


# ── §4/§5/§6 presence → power ─────────────────────────────────────────────────────────────────────
def test_presence_unknown_changes_nothing():
    pw, _ = _pw()
    pw.note_scan_window(10.0, sightings=0)
    pw.note_presence("pres_unknown", 5.0)
    assert pw.state is S.PASSIVE_SCAN
    assert pw.cache.first_seen is None and pw.cache.generation == 0


def test_presence_present_is_detected_not_ready_and_starts_no_link():
    pw, _ = _pw()
    _detected(pw)
    assert pw.state is S.DEVICE_DETECTED
    assert pw.cache.owner is None, "presence alone owns no radio"
    assert pw.counters.connect_attempts == 0 and pw.counters.harvest_attempts == 0


def test_repeated_presence_ticks_do_not_bump_generation_but_absence_and_return_do():
    pw, _ = _pw()
    _detected(pw, 1.0)
    for t in (2.0, 3.0, 4.0):
        pw.note_presence("pres_present", t)
    assert pw.cache.generation == 1 and pw.cache.last_seen == 4.0 and pw.cache.first_seen == 1.0
    pw.note_presence("pres_absent", 5.0)
    assert pw.state is S.PASSIVE_SCAN
    pw.note_presence("pres_present", 6.0)
    assert pw.cache.generation == 2 and pw.state is S.DEVICE_DETECTED


def test_sighting_inside_a_backoff_does_not_reset_strikes():
    """§12 — 'visible again' is not 'a new opportunity' while a strike is being served."""
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0)
    assert pw.state is S.ERROR_BACKOFF and pw.cache.retry_count == 1
    pw.note_presence("pres_present", 12.0)
    assert pw.cache.retry_count == 1 and pw.cache.generation == 1
    assert pw.state is S.ERROR_BACKOFF


def _retry_later(pw, now):
    """Past any backoff: the gate allows again, and the strikes are kept."""
    assert pw.attempt_allowed(now).allowed and pw.state is S.RADIO_IDLE


def _live_drop(pw, now):
    pw.note_link(L.CONNECTING, "live connect", now)
    pw.note_link(L.DISCONNECTED, "live drop", now)


@pytest.mark.parametrize("between", [_retry_later, _live_drop])
def test_a_ring_that_never_left_keeps_its_strikes_between_failures(between):
    """Board #19180. An ended backoff and a live drop leave the ring undetected, and it is no new ring."""
    pw, _ = _pw()
    _detected(pw)
    cooldowns, now = 0, 10.0
    for _ in range(12):
        _fail(pw, now)
        cooldowns += pw.state is S.COOLDOWN
        now += 100_000.0
        between(pw, now)
        pw.note_presence("pres_present", now)
    assert cooldowns == 4 and pw.cache.generation == 1


def test_a_ring_that_went_away_and_came_back_is_new_and_starts_with_no_strike():
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0)
    pw.note_presence("pres_absent", 5_000.0)
    assert pw.state is S.ERROR_BACKOFF and pw.cache.retry_count == 1, "an absence pardons nothing by itself"
    _retry_later(pw, 10_000.0)
    pw.note_presence("pres_present", 10_001.0)
    assert pw.cache.generation == 2 and pw.cache.retry_count == 0
    # One absence is one appearance.
    _fail(pw, 10_010.0)
    _retry_later(pw, 20_000.0)
    pw.note_presence("pres_present", 20_001.0)
    assert pw.cache.generation == 2 and pw.cache.retry_count == 1


@pytest.mark.parametrize("quiet_s, generation", [(89.0, 1), (90.0, 2)])
@pytest.mark.parametrize("held", [(), (L.CONNECTED,), (L.CONNECTED, L.LIVE)])
def test_the_silence_of_a_link_is_no_absence_until_a_full_window_after_it(held, quiet_s, generation):
    """A linked ring does not advertise, so the presence axis reads ABSENT through a long link."""
    pw, clock = _pw()
    _detected(pw)
    for link in (L.CONNECTING, *held):
        pw.note_link(link, "s", 10.0)
    pw.note_presence("pres_absent", 500.0)
    assert pw.state in P.LINKED
    clock["t"] = 1_000.0
    pw.note_link(L.DISCONNECTED, "drop", 1_000.0)
    clock["t"] = 1_050.0  # a later step that leaves no link does not move the end of the link
    pw.note_link(L.SHUTTING_DOWN, "s", 1_050.0)
    pw.note_presence("pres_absent", 1_000.0 + quiet_s)
    pw.note_presence("pres_present", 2_000.0)
    assert pw.cache.generation == generation


def test_the_first_sighting_pardons_no_strike_from_before_it():
    """A ring that was never seen has not gone away, so its first sighting is no return."""
    pw, _ = _pw()
    pw.cache.retry_count = 2
    pw.note_presence("pres_present", 10.0)
    assert pw.cache.generation == 1 and pw.cache.retry_count == 2


def test_each_presence_step_states_its_reason_and_the_machine_counts_and_dates_it():
    pw, clock = _pw()
    assert pw.cache.address == ADDR
    clock["t"] = 7.0
    pw.note_presence("pres_present", 7.0)
    assert pw.counters.transitions == 2 and pw.cache.last_state_change == 7.0
    clock["t"] = 200.0
    pw.note_presence("pres_absent", 200.0)
    assert pw.counters.transitions == 3 and pw.cache.last_state_change == 200.0
    assert [(t.new, t.reason) for t in pw.drain()] == [
        (S.PASSIVE_SCAN, "presence observer window"),
        (S.DEVICE_DETECTED, "ring present (generation 1)"),
        (S.PASSIVE_SCAN, "ring absent"),
    ]


def test_a_harvest_is_a_link_too():
    pw, _ = _pw()
    _detected(pw)
    pw.attempt_started("charger", 10.0)
    assert pw.state in P.LINKED
    pw.note_presence("pres_absent", 500.0)
    pw.attempt_finished(600.0, ok=False, failure=F.TIMEOUT)
    _retry_later(pw, 100_000.0)
    pw.note_presence("pres_present", 100_001.0)
    assert pw.cache.generation == 1 and pw.cache.retry_count == 1


def test_presence_without_a_prior_scan_window_still_walks_idle_scan_detected():
    """A presence observation arriving in RADIO_IDLE (the fold ran before the window was noted) must
    not be an illegal edge — it passes through PASSIVE_SCAN."""
    pw, _ = _pw()
    pw.note_presence("pres_present", 1.0)
    assert [r.new for r in pw.drain()] == [S.PASSIVE_SCAN, S.DEVICE_DETECTED]
    assert pw.counters.illegal_skipped == 0


def test_absence_while_idle_or_in_a_link_changes_nothing():
    pw, _ = _pw()
    pw.note_presence("pres_absent", 1.0)
    assert pw.state is S.RADIO_IDLE and pw.counters.transitions == 0
    pw.note_link(L.CONNECTING, "s", 2.0)
    pw.note_presence("pres_absent", 3.0)
    assert pw.state is S.CONNECTING


def test_scan_window_counters_are_sightings_not_adverts_and_never_negative():
    pw, _ = _pw()
    pw.note_scan_window(10.0, sightings=3)
    pw.note_scan_window(-4.0, sightings=-1)
    c = pw.counters.as_dict()
    assert c["scan_windows"] == 2 and c["scan_seconds"] == 10.0 and c["sightings"] == 3
    assert "adverts" not in c


# ── §18 battery ───────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "pct,band",
    [
        (None, P.BatteryBand.UNKNOWN),
        ("80", P.BatteryBand.UNKNOWN),
        (True, P.BatteryBand.UNKNOWN),
        (-1, P.BatteryBand.UNKNOWN),
        (101, P.BatteryBand.UNKNOWN),
        (float("nan"), P.BatteryBand.UNKNOWN),
        (0, P.BatteryBand.CRITICAL),
        (10, P.BatteryBand.CRITICAL),
        (11, P.BatteryBand.LOW),
        (20, P.BatteryBand.LOW),
        (21, P.BatteryBand.NORMAL),
        (100, P.BatteryBand.NORMAL),
    ],
)
def test_battery_band_unknown_is_first_class_and_edges_are_inclusive(pct, band):
    assert P.battery_band(pct) is band


def test_battery_never_causes_a_connection_or_a_transition():
    pw, _ = _pw()
    _detected(pw)
    n = pw.counters.transitions
    assert pw.note_battery(3) is P.BatteryBand.CRITICAL
    assert pw.state is S.DEVICE_DETECTED and pw.counters.transitions == n
    assert pw.counters.connect_attempts == 0
    assert pw.snapshot()["cache"]["battery"] == "critical"


# ── §16 the one hard rule ─────────────────────────────────────────────────────────────────────────
def test_harvest_is_deferred_while_live_capture_runs_regardless_of_worn_flag():
    pw, _ = _pw()
    for worn in (True, False, None):
        d = pw.harvest_request(link_state="live", worn=worn)
        assert not d.allowed and "LIVE CAPTURE ACTIVE" in d.reason
    assert pw.counters.deferrals_live == 3


def test_harvest_is_deferred_when_connected_and_worn_but_allowed_when_connected_and_unworn():
    pw, _ = _pw()
    assert not pw.harvest_request(link_state="connected", worn=True).allowed
    assert pw.harvest_request(link_state="connected", worn=False).allowed
    assert pw.harvest_request(link_state="idle_unworn", worn=False).allowed


def test_harvest_on_unknown_link_and_unknown_worn_is_allowed():
    """Refusing on UNKNOWN would lose the only backup of a lossy night — same asymmetry as on_body()."""
    pw, _ = _pw()
    d = pw.harvest_request(link_state=None, worn=None)
    assert d.allowed and pw.counters.deferrals_live == 0


# ── §10/§11/§12 strikes, backoff, cooldown ────────────────────────────────────────────────────────
def test_three_strikes_then_cooldown_and_no_fourth_attempt_until_it_expires():
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0)
    assert pw.state is S.ERROR_BACKOFF and not pw.attempt_allowed(11.0).allowed
    t2 = 10.0 + 1.0 + P.backoff_for(F.TIMEOUT, 1)
    _fail(pw, t2)
    t3 = t2 + 1.0 + P.backoff_for(F.TIMEOUT, 2)
    a3 = _fail(pw, t3)
    assert a3.ok is False and pw.state is S.COOLDOWN
    assert pw.cache.cooldown_until == pytest.approx(t3 + 1.0 + P.STRIKE_COOLDOWN_S)
    assert pw.counters.cooldowns == 1 and pw.counters.harvest_attempts == 3 and pw.counters.retries == 2
    for t in (t3 + 2, t3 + 900, pw.cache.cooldown_until - 0.01):
        assert not pw.attempt_allowed(t).allowed
    assert pw.counters.harvest_attempts == 3, "no attempt was recorded during the cooldown"


def test_cooldown_expiry_resets_strikes_and_returns_to_radio_idle():
    pw, _ = _pw()
    _detected(pw)
    for _ in range(3):
        pw.cache.backoff_until = None
        _fail(pw, 100.0)
    assert pw.state is S.COOLDOWN
    d = pw.attempt_allowed(pw.cache.cooldown_until)
    assert d.allowed and "attempt 1 of 3" in d.reason
    assert pw.state is S.RADIO_IDLE and pw.cache.retry_count == 0 and pw.cache.cooldown_until is None


def test_backoff_expiry_keeps_the_strike_count():
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0, F.TRANSPORT_FAILURE)
    until = pw.cache.backoff_until
    assert until == pytest.approx(11.0 + 60.0)
    assert not pw.attempt_allowed(until - 1).allowed
    d = pw.attempt_allowed(until)
    assert d.allowed and "attempt 2 of 3" in d.reason and pw.cache.retry_count == 1


def test_backoff_is_failure_typed_and_doubles_per_strike_but_never_exceeds_the_cooldown():
    assert P.backoff_for(F.TRANSPORT_FAILURE, 1) < P.backoff_for(F.TIMEOUT, 1) < P.backoff_for(F.DEVICE_UNAVAILABLE, 1)
    assert P.backoff_for(F.AUTHENTICATION_FAILURE, 1) > P.backoff_for(F.DEVICE_UNAVAILABLE, 1)
    assert P.backoff_for(F.TIMEOUT, 2) == 2 * P.backoff_for(F.TIMEOUT, 1)
    assert P.backoff_for(F.PROTOCOL_FAILURE, 3) == P.STRIKE_COOLDOWN_S
    assert P.backoff_for(None, 1) == P._DEFAULT_BACKOFF_S
    assert P.backoff_for(F.TIMEOUT, 0) == P.backoff_for(F.TIMEOUT, 1)
    assert set(P.BACKOFF_S) == set(F), "every FailureClass has an explicit backoff"


def test_success_resets_strikes_marks_synced_and_releases_the_radio():
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0)
    pw.cache.backoff_until = None
    pw.attempt_started("charger", 200.0)
    assert pw.cache.owner is not None and pw.cache.owner.reason is P.RadioReason.O2RING_HARVEST
    a = pw.attempt_finished(230.0, ok=True, files=2, bytes=4096)
    assert a.duration_s == 30.0 and a.files == 2
    assert pw.state is S.RADIO_IDLE and pw.cache.owner is None
    assert pw.cache.retry_count == 0 and pw.cache.synced_this_idle is True and pw.cache.last_success_at == 230.0
    c = pw.counters.as_dict()
    assert c["harvests_ok"] == 1 and c["files"] == 2 and c["bytes"] == 4096 and c["harvest_avg_s"] == 30.0


def test_attempt_finished_without_a_start_still_records_a_closed_attempt():
    pw, _ = _pw()
    a = pw.attempt_finished(5.0, ok=False, failure=F.PROTOCOL_FAILURE)
    assert a.trigger == "?" and a.duration_s is None and pw.cache.retry_count == 1


def test_externally_declared_cooldown_is_idempotent_on_its_deadline():
    """The live loop re-enters the storm-hold branch every second; it must count ONE cooldown."""
    pw, _ = _pw()
    assert pw.note_cooldown(900.0, "restart storm") is True
    for _ in range(50):
        assert pw.note_cooldown(900.0, "restart storm") is False
    assert pw.counters.cooldowns == 1 and pw.state is S.COOLDOWN
    assert not pw.attempt_allowed(899.0).allowed
    assert pw.cooldown_over(900.0) is True, "the hold ends at its own deadline, not after it"
    assert pw.state is S.RADIO_IDLE and pw.cache.cooldown_until is None


def test_the_same_hold_again_does_not_pull_the_state_back_to_COOLDOWN():
    pw, _ = _pw()
    pw.note_cooldown(900.0, "restart storm")
    pw._try(S.RADIO_IDLE, "live capture")
    pw.drain()
    assert pw.note_cooldown(900.0, "restart storm") is False
    assert pw.state is S.RADIO_IDLE and pw.drain() == []


def test_a_longer_hold_replaces_a_shorter_one_and_counts_again():
    pw, _ = _pw()
    pw.note_cooldown(900.0, "storm")
    assert pw.note_cooldown(7200.0, "storm ×2") is True
    assert pw.counters.cooldowns == 2 and pw.cache.cooldown_until == 7200.0


def test_a_shorter_hold_never_ends_a_strike_cooldown_sooner():
    """Three failed pulls keep the pollers silent for the strike cooldown. A storm hold that ends before it
    wrote its own deadline over that one, and the end of the hold then cleared the deadline and the strikes."""
    pw, _ = _pw()
    _detected(pw)
    for t in (100.0, 110.0, 120.0):
        pw.cache.backoff_until = None
        _fail(pw, t)
    until, reason = pw.cache.cooldown_until, pw.cache.cooldown_reason
    assert until > 1200.0 and pw.counters.cooldowns == 1
    # The live loop connects while the pollers are silent, and its ring then restarts in a storm.
    pw._try(S.RADIO_IDLE, "live capture")
    pw.drain()
    assert pw.note_cooldown(1000.0, "restart storm") is False
    assert (pw.cache.cooldown_until, pw.cache.cooldown_reason, pw.counters.cooldowns) == (until, reason, 1)
    assert pw.state is S.COOLDOWN, "the ring is left alone during the hold"
    assert [r.reason for r in pw.drain()] == [f"restart storm — later cooldown kept ({reason})"]
    assert pw.note_cooldown(1000.0, "restart storm") is False
    assert pw.drain() == [], "the live loop comes back to the hold, and the journal gets one row"
    # The end of the hold: the live loop goes on, and the pollers stay silent to the later deadline.
    assert pw.cooldown_over(1000.0) is False
    assert pw.state is S.RADIO_IDLE
    assert [r.reason for r in pw.drain()] == [f"hold over — cooldown kept ({reason})"]
    assert (pw.cache.cooldown_until, pw.cache.cooldown_reason, pw.cache.retry_count) == (until, reason, P.MAX_ATTEMPTS)
    assert not pw.attempt_allowed(until - 1.0).allowed
    assert pw.attempt_allowed(until).allowed and pw.cache.retry_count == 0


def test_each_refused_attempt_states_its_reason_and_counts_once():
    """The poller logs the reason, and it is the only trace of a pull that did not start."""
    pw, _ = _pw()
    _detected(pw)
    pw.note_cooldown(900.0, "restart storm")
    hold = P.Decision(P.DEFER, "cooldown (restart storm) until +200s")
    assert [pw.attempt_allowed(700.0) for _ in range(2)] == [hold] * 2
    assert pw.counters.deferrals_policy == 2
    pw.drain()
    assert pw.attempt_allowed(900.0).allowed
    assert [r.reason for r in pw.drain()] == ["cooldown over"]

    pw.cache.backoff_until, pw.cache.retry_count = 1000.0, 2
    pause = P.Decision(P.DEFER, "backoff after strike 2 until +40s")
    assert [pw.attempt_allowed(960.0) for _ in range(2)] == [pause] * 2
    assert pw.counters.deferrals_policy == 4

    pw.cache.backoff_until, pw.cache.retry_count = None, P.MAX_ATTEMPTS
    assert [pw.attempt_allowed(1000.0) for _ in range(2)] == [P.Decision(P.DEFER, "strikes exhausted")] * 2
    assert pw.counters.deferrals_policy == 6


def test_the_end_of_a_hold_that_nobody_noted_still_clears_the_strikes():
    """The live loop can find an expired hold with no deadline on the power axis, after a restart."""
    pw, _ = _pw()
    pw.cache.retry_count = 2
    assert pw.cooldown_over(5.0) is True
    assert (pw.cache.cooldown_until, pw.cache.cooldown_reason, pw.cache.retry_count) == (None, None, 0)


# ── §17 ownership / RESOURCE_WAIT ────────────────────────────────────────────────────────────────
def test_busy_slot_is_a_deferral_with_a_holder_not_a_failure_strike():
    pw, _ = _pw()
    _detected(pw)
    pw.note_busy(5.0, holder="polar offline pull")
    assert pw.state is S.RESOURCE_WAIT
    assert pw.counters.deferrals_busy == 1 and pw.cache.retry_count == 0
    (row,) = [r for r in pw.drain() if r.new is S.RESOURCE_WAIT]
    assert "polar offline pull" in row.reason


def test_owner_record_carries_who_why_since_until_and_is_released():
    pw, clock = _pw()
    clock["t"] = 42.0
    o = pw.take("run_oxyii", P.RadioReason.LIVE_O2RING_CAPTURE, until=99.0)
    assert (o.owner, o.reason, o.since, o.until) == ("run_oxyii", P.RadioReason.LIVE_O2RING_CAPTURE, 42.0, 99.0)
    snap = pw.snapshot()["cache"]["owner"]
    assert snap == {"owner": "run_oxyii", "reason": "live_o2ring_capture", "since": 42.0, "until": 99.0}
    pw.release()
    assert pw.snapshot()["cache"]["owner"] is None


# ── §19 the re-arm chain ──────────────────────────────────────────────────────────────────────────
def test_synced_idle_blocks_a_second_harvest_until_worn_recording_removed():
    pw, _ = _pw()
    pw.cache.synced_this_idle = True
    assert not pw.harvest_request(link_state="disconnected", worn=False).allowed
    assert pw.note_worn_rec(True, "not_recording") is False  # worn, no session yet
    assert pw.note_worn_rec(False, "not_recording") is False  # taken off again — chain broken
    assert pw.cache.synced_this_idle is True and pw.cache.rearm_stage == "idle"
    assert pw.note_worn_rec(True, "not_recording") is False
    assert pw.note_worn_rec(True, "recording") is False
    assert pw.note_worn_rec(True, "recording") is False
    assert pw.note_worn_rec(False, "end_candidate") is True  # REMOVED after RECORDING after WORN
    assert pw.cache.synced_this_idle is False
    assert pw.harvest_request(link_state="disconnected", worn=False).allowed


def test_unknown_worn_never_advances_or_breaks_the_chain():
    pw, _ = _pw()
    pw.cache.synced_this_idle = True
    pw.note_worn_rec(True, "recording")
    assert pw.cache.rearm_stage == "recording"
    assert pw.note_worn_rec(None, None) is False
    assert pw.cache.rearm_stage == "recording" and pw.cache.synced_this_idle is True


def test_recording_without_worn_first_does_not_start_the_chain():
    pw, _ = _pw()
    assert pw.note_worn_rec(False, "recording") is False
    assert pw.cache.rearm_stage == "idle"


# ── the LINK axis folds in ────────────────────────────────────────────────────────────────────────
def test_live_loop_link_transitions_map_onto_power_states_and_count_connection_seconds():
    pw, _ = _pw()
    seq = [
        (L.CONNECTING, S.CONNECTING, 0.0),
        (L.CONNECTED, S.CONNECTED_IDLE, 5.0),
        (L.LIVE, S.ACTIVE_CAPTURE, 6.0),
        (L.IDLE_UNWORN, S.CONNECTED_IDLE, 3000.0),
        (L.LIVE, S.ACTIVE_CAPTURE, 3010.0),
        (L.INTERRUPTED, S.DISCONNECTING, 3605.0),
        (L.DISCONNECTED, S.DISCONNECTING, 3606.0),
        (L.SHUTTING_DOWN, S.RADIO_IDLE, 3607.0),
    ]
    for link, power, t in seq:
        pw.note_link(link, link.value, t)
        assert pw.state is power, (link, pw.state)
    c = pw.counters.as_dict()
    assert c["connect_attempts"] == 1 and c["connect_successes"] == 1 and c["connect_failures"] == 0
    assert c["connection_seconds"] == 3600.0
    assert c["illegal_skipped"] == 0, "the real loop's sequence has no modelling gap"
    assert pw.cache.owner is None


def test_connect_failure_is_counted_when_the_link_drops_from_connecting():
    pw, _ = _pw()
    pw.note_link(L.CONNECTING, "scan", 0.0)
    assert pw.cache.owner.reason is P.RadioReason.LIVE_O2RING_CAPTURE
    pw.note_link(L.DISCONNECTED, "session ended", 30.0, failure=F.TIMEOUT)
    assert pw.counters.connect_failures == 1 and pw.counters.connection_seconds == 0.0
    assert pw.state is S.DISCONNECTING and pw.cache.owner is None
    row = pw.drain()[-1]
    assert row.failure is F.TIMEOUT


def test_link_drop_while_the_radio_is_already_off_is_not_an_illegal_edge():
    pw, _ = _pw()
    pw.note_link(L.ERROR, "classify me", 1.0, failure=F.FATAL_ERROR)
    assert pw.state is S.RADIO_IDLE and pw.counters.illegal_skipped == 0 and pw.counters.connect_failures == 0


def test_pull_side_link_states_are_ignored_by_the_link_fold():
    pw, _ = _pw()
    pw.note_link(L.PAUSED_FOR_PULL, "pull", 1.0)
    pw.note_link(L.PULLING, "pull", 2.0)
    assert pw.state is S.RADIO_IDLE and pw.counters.transitions == 0


def test_recovery_takes_the_radio_as_recovery_and_lands_in_error_backoff():
    pw, _ = _pw()
    pw.note_link(L.RECOVERING, "adapter reset", 1.0)
    assert pw.state is S.ERROR_BACKOFF and pw.cache.owner.reason is P.RadioReason.RECOVERY
    pw.note_link(L.SHUTTING_DOWN, "daemon stop", 2.0)
    assert pw.state is S.RADIO_IDLE and pw.cache.owner is None


def test_shutdown_from_a_live_link_passes_through_disconnecting_and_closes_the_seconds():
    pw, _ = _pw()
    pw.note_link(L.CONNECTING, "s", 0.0)
    pw.note_link(L.CONNECTED, "a", 10.0)
    pw.note_link(L.SHUTTING_DOWN, "daemon stop", 70.0)
    states = [r.new for r in pw.drain()]
    assert states[-2:] == [S.DISCONNECTING, S.RADIO_IDLE]
    assert pw.counters.connection_seconds == 60.0


def test_shutdown_after_the_link_already_dropped_does_not_double_count_or_repeat_disconnecting():
    pw, _ = _pw()
    pw.note_link(L.CONNECTING, "s", 0.0)
    pw.note_link(L.CONNECTED, "a", 10.0)
    pw.note_link(L.DISCONNECTED, "ended", 40.0)
    pw.note_link(L.SHUTTING_DOWN, "daemon stop", 70.0)
    assert [r.new for r in pw.drain()][-2:] == [S.DISCONNECTING, S.RADIO_IDLE]
    assert pw.counters.connection_seconds == 30.0 and pw.counters.illegal_skipped == 0


# ── §9 timeouts, classification, snapshot ────────────────────────────────────────────────────────
def test_seven_distinct_timeouts_are_named_and_positive():
    t = P.TIMEOUTS
    names = (
        "discovery_s",
        "connect_s",
        "auth_s",
        "service_discovery_s",
        "inventory_s",
        "transfer_chunk_s",
        "disconnect_s",
    )
    assert len(names) == 7 and all(getattr(t, n) > 0 for n in names)
    assert t.connect_s == 30.0, "the value bleak applied implicitly, now explicit"
    assert t.discovery_s == 25.0, "pull_session's find_device_by_filter bound"


def test_classify_exception_maps_onto_the_shared_taxonomy():
    class BleakDeviceNotFoundError(Exception):
        pass

    class BleakDBusError(Exception):
        pass

    assert P.classify_exception(TimeoutError()) is F.TIMEOUT
    assert P.classify_exception(BleakDeviceNotFoundError("x")) is F.DEVICE_UNAVAILABLE
    assert P.classify_exception(RuntimeError("Device with address D1:.. was not found")) is F.DEVICE_UNAVAILABLE
    assert P.classify_exception(BleakDBusError("org.bluez.Error.Failed")) is F.TRANSPORT_FAILURE
    assert P.classify_exception(OSError(19, "No such device")) is F.TRANSPORT_FAILURE
    assert P.classify_exception(RuntimeError("Error 201 not_implemented")) is F.PROTOCOL_FAILURE
    assert P.classify_exception(RuntimeError("auth frame rejected")) is F.AUTHENTICATION_FAILURE
    assert P.classify_exception(ValueError("short trailer")) is F.RECOVERABLE_ERROR


def test_snapshot_is_json_serialisable_and_carries_state_policy_counters_and_last_attempt():
    pw, _ = _pw()
    assert pw.snapshot()["last_attempt"] is None
    _detected(pw)
    _fail(pw, 10.0, F.DEVICE_UNAVAILABLE)
    snap = json.loads(json.dumps(pw.snapshot()))
    assert snap["state"] == "pw_error_backoff" and snap["radio_on"] is False
    assert snap["scan_policy"] == "low"
    assert snap["cache"]["last_failure"] == "device_unavailable" and snap["cache"]["generation"] == 1
    assert snap["last_attempt"] == {
        "trigger": "charger",
        "ok": False,
        "failure": "device_unavailable",
        "duration_s": 1.0,
        "files": 0,
        "bytes": 0,
    }
    assert snap["counters"]["harvest_avg_s"] is None


def test_default_clock_is_real_monotonic_and_wall_matches_the_link_axis():
    pw = P.RingPower(ADDR)
    t = pw.to(S.PASSIVE_SCAN, "w")
    assert t.host_monotonic > 0 and isinstance(t.host_wall, str) and "T" in t.host_wall


def test_a_finish_with_NO_OPEN_ATTEMPT_has_an_unknown_duration_and_stays_out_of_the_average():
    """API sweep, 2026-12-13 — `oxy_power.attempt_finished`. With no attempt open, the start used to be
    invented as `now`, so the attempt reported a measured 0.0 s and a success added that zero to
    `harvest_seconds` while `harvests_ok` rose — the average was divided over an attempt nobody timed."""
    pw, _ = _pw()
    pw.attempt_started("charger", 200.0)
    pw.attempt_finished(230.0, ok=True)
    a = pw.attempt_finished(500.0, ok=True)  # nothing is open
    assert a.started is None and a.duration_s is None, a
    assert pw.snapshot()["last_attempt"]["duration_s"] is None
    c = pw.counters.as_dict()
    assert c["harvests_ok"] == 2 and c["harvests_untimed"] == 1, c
    assert c["harvest_seconds"] == 30.0 and c["harvest_avg_s"] == 30.0, c
    only, _ = _pw()
    only.attempt_finished(5.0, ok=True)
    c = only.counters.as_dict()
    assert c["harvests_ok"] == 1 and c["harvest_avg_s"] is None, "no timed success: the average is unknown"


def _log(pw):
    return [(t.prev, t.new, t.reason, t.failure) for t in pw.drain()]


def test_each_finish_writes_its_edges_with_their_reasons_and_failure_class():
    """API sweep, 2026-12-13 — `oxy_power.attempt_finished`. The journal reads each edge, so the reason
    text and the failure class on every edge are data; a strike with no class names `unknown`."""
    pw, _ = _pw()
    _detected(pw)
    pw.attempt_started("charger", 200.0)
    pw.drain()
    pw.attempt_finished(230.0, ok=True)
    assert _log(pw) == [
        (S.CONNECTING, S.HARVESTING, "link taken", None),
        (S.HARVESTING, S.DISCONNECTING, "harvest finished", None),
        (S.DISCONNECTING, S.RADIO_IDLE, "harvest committed — radio released", None),
    ]
    assert pw._open_attempt is None
    backoff = P.backoff_for(None, 1)
    pw.attempt_started("charger", 300.0)
    pw.drain()
    pw.attempt_finished(301.0, ok=False)
    assert _log(pw) == [
        (S.CONNECTING, S.HARVESTING, "link taken", None),
        (S.HARVESTING, S.DISCONNECTING, "harvest failed", None),
        (S.DISCONNECTING, S.ERROR_BACKOFF, f"strike 1: unknown — back off {backoff:.0f}s", None),
    ]
    for n, failure in ((2, F.TIMEOUT), (3, None)):
        pw.cache.backoff_until = None
        pw.attempt_started("charger", 300.0 + 100 * n)
        pw.drain()
        pw.attempt_finished(301.0 + 100 * n, ok=False, failure=failure)
        edges = _log(pw)
        tail = edges[-1]
        if n == 2:
            want = f"strike 2: {F.TIMEOUT.label} — back off {P.backoff_for(F.TIMEOUT, 2):.0f}s"
            assert edges[1:] == [
                (S.HARVESTING, S.DISCONNECTING, "harvest failed", F.TIMEOUT),
                (S.DISCONNECTING, S.ERROR_BACKOFF, want, F.TIMEOUT),
            ]
        else:
            assert tail == (S.DISCONNECTING, S.COOLDOWN, f"{P.MAX_ATTEMPTS} strikes (unknown)", None)


def test_a_third_strike_with_a_class_names_that_class_on_the_cooldown_edge():
    pw, _ = _pw()
    _detected(pw)
    for n in range(P.MAX_ATTEMPTS):
        pw.cache.backoff_until = None
        _fail(pw, 10.0 + 100 * n, failure=F.TIMEOUT)
    tail = _log(pw)[-1]
    assert tail == (S.DISCONNECTING, S.COOLDOWN, f"{P.MAX_ATTEMPTS} strikes ({F.TIMEOUT.label})", F.TIMEOUT)


def test_a_finish_outside_CONNECTING_takes_no_link_edge():
    pw, _ = _pw()
    _detected(pw)
    pw.attempt_started("charger", 200.0)
    pw.to(S.HARVESTING, "link up")
    pw.drain()
    pw.attempt_finished(230.0, ok=True)
    assert [t[:3] for t in _log(pw)] == [
        (S.HARVESTING, S.DISCONNECTING, "harvest finished"),
        (S.DISCONNECTING, S.RADIO_IDLE, "harvest committed — radio released"),
    ]
    assert pw.counters.illegal_skipped == 0


def test_the_counters_ADD_over_every_success_and_the_average_divides_the_timed_seconds():
    pw, _ = _pw()
    for start, end, files, size in ((200.0, 230.0, 2, 4096), (300.0, 350.0, 3, 1000)):
        pw.attempt_started("charger", start)
        pw.attempt_finished(end, ok=True, files=files, bytes=size)
    pw.attempt_finished(400.0, ok=True)
    pw.attempt_finished(500.0, ok=True)
    c = pw.counters.as_dict()
    assert (c["harvests_ok"], c["harvests_untimed"], c["files"], c["bytes"]) == (4, 2, 5, 5096), c
    assert c["harvest_seconds"] == 80.0 and c["harvest_avg_s"] == 40.0, c


# ── §24 "manual pull during cooldown → runs" with "illegal_skipped == 0 over the night" ─────────────
def test_an_attempt_started_inside_a_cooldown_leaves_through_radio_idle_and_skips_no_edge():
    """The operator's pull is ungated (§3.2), so it can start inside a cooldown. COOLDOWN → CONNECTING is
    illegal by design (§2), and the engine skipped the attempt's edges: it counted illegal transitions and
    showed the radio OFF for a pull that held it. The attempt now leaves through RADIO_IDLE. The deadline
    stays: an operator's pull overrides the cooldown, it does not end it."""
    pw, _ = _pw()
    _detected(pw)
    for _ in range(3):
        pw.cache.backoff_until = None
        _fail(pw, 100.0)
    assert pw.state is S.COOLDOWN
    until = pw.cache.cooldown_until
    pw.drain()
    pw.attempt_started("manual", 200.0)
    assert pw.state is S.CONNECTING and pw.state in P.RADIO_ON
    pw.attempt_finished(230.0, ok=False, failure=F.TIMEOUT)
    assert pw.counters.illegal_skipped == 0
    assert [t.new for t in pw.drain()] == [S.RADIO_IDLE, S.CONNECTING, S.HARVESTING, S.DISCONNECTING, S.COOLDOWN]
    assert pw.counters.cooldowns == 2 and pw.cache.cooldown_until == pytest.approx(230.0 + P.STRIKE_COOLDOWN_S)
    assert until is not None and not pw.attempt_allowed(231.0).allowed


def test_an_attempt_records_its_owner_and_names_each_edge_it_takes():
    """The attempt takes the radio for its caller and records why it moved each edge. A detected ring
    goes through HARVEST_CANDIDATE to CONNECTING, and each row names the trigger. Inside a cooldown the
    first row says the cooldown stays."""
    pw, _ = _pw()
    _detected(pw)
    pw.drain()
    pw.attempt_started("advert", 50.0, owner="operator")
    o = pw.cache.owner
    assert o is not None and o.owner == "operator" and o.reason is P.RadioReason.O2RING_HARVEST
    assert [(t.new, t.reason) for t in pw.drain()] == [
        (S.HARVEST_CANDIDATE, "harvest trigger: advert"),
        (S.CONNECTING, "harvest connect (advert)"),
    ]
    pw.attempt_finished(60.0, ok=False, failure=F.TIMEOUT)
    for _ in range(2):
        pw.cache.backoff_until = None
        _fail(pw, 100.0)
    assert pw.state is S.COOLDOWN
    pw.drain()
    pw.attempt_started("manual", 200.0)
    assert [(t.new, t.reason) for t in pw.drain()] == [
        (S.RADIO_IDLE, "cooldown kept — attempt started anyway (manual)"),
        (S.CONNECTING, "harvest connect (manual)"),
    ]


def test_a_failed_manual_pull_never_ends_a_longer_hold_sooner():
    """A storm hold can reach past the strike cooldown. A failed pull inside it wrote its own deadline over
    the hold, so the automatic pollers could wake inside the time that the hold declared silent."""
    pw, _ = _pw()
    _detected(pw)
    for _ in range(2):
        pw.cache.backoff_until = None
        _fail(pw, 100.0)
    pw.note_cooldown(9000.0, "restart storm")
    pw.attempt_started("manual", 200.0)
    pw.attempt_finished(230.0, ok=False, failure=F.TIMEOUT)
    assert pw.state is S.COOLDOWN
    assert pw.counters.cooldowns == 2, "the hold and the strike count one each, and the deadline stays"
    assert (pw.cache.cooldown_until, pw.cache.cooldown_reason) == (9000.0, "restart storm")
    assert not pw.attempt_allowed(8999.0).allowed
    # A hold that ends before the strike cooldown gives way to it.
    pw.cache.cooldown_until, pw.cache.cooldown_reason = 300.0, "restart storm"
    pw.attempt_started("manual", 240.0)
    pw.attempt_finished(250.0, ok=False, failure=F.TIMEOUT)
    assert pw.cache.cooldown_until == pytest.approx(250.0 + P.STRIKE_COOLDOWN_S)
    assert "strikes" in pw.cache.cooldown_reason
    # A hold with no reason keeps its deadline and takes the words of the strike.
    pw.cache.cooldown_until, pw.cache.cooldown_reason = 9000.0, None
    pw.attempt_started("manual", 260.0)
    pw.attempt_finished(270.0, ok=False, failure=F.TIMEOUT)
    assert pw.cache.cooldown_until == 9000.0 and "strikes" in pw.cache.cooldown_reason
    # Two equal deadlines: nothing outlasts the strike, so the strike is the reason.
    pw.cache.cooldown_until, pw.cache.cooldown_reason = 300.0 + P.STRIKE_COOLDOWN_S, "restart storm"
    pw.attempt_started("manual", 280.0)
    pw.attempt_finished(300.0, ok=False, failure=F.TIMEOUT)
    assert pw.cache.cooldown_until == 300.0 + P.STRIKE_COOLDOWN_S and "strikes" in pw.cache.cooldown_reason


# ── a pull that starts from a held link, and the live loop inside a hold (board #23573) ───────────
def _held(pw, now=2.0):
    """The live loop holds a link to a ring that nobody wears."""
    _detected(pw)
    pw.note_link(L.CONNECTING, "connecting", now)
    pw.note_link(L.CONNECTED, "connected", now + 1.0)
    pw.note_link(L.IDLE_UNWORN, "not worn", now + 2.0)
    assert pw.state is S.CONNECTED_IDLE
    return pw


def test_a_pull_from_a_HELD_link_owns_the_radio_when_the_live_loop_lets_go():
    pw, _ = _pw()
    _held(pw)
    pw.drain()
    pw.attempt_started("charger", 10.0)
    assert pw.state is S.CONNECTED_IDLE, "the live link is still up"
    assert pw.counters.illegal_skipped == 0
    pw.note_link(L.INTERRUPTED, "paused for a pull", 11.0)
    pw.note_link(L.DISCONNECTED, "link closed", 12.0)
    assert pw.state is S.CONNECTING
    assert pw.cache.owner is not None and pw.cache.owner.owner == "pull_oxyii_session"
    assert [(t.prev, t.new, t.reason) for t in pw.drain()] == [
        (S.CONNECTED_IDLE, S.DISCONNECTING, "paused for a pull"),
        (S.DISCONNECTING, S.CONNECTING, "harvest connect (charger)"),
    ]
    assert pw.counters.connect_failures == 0, "the live link worked"
    assert pw.counters.connection_seconds == pytest.approx(8.0)
    pw.attempt_finished(40.0, ok=True, files=1, bytes=10)
    assert pw.state is S.RADIO_IDLE and pw.cache.owner is None
    assert pw.counters.illegal_skipped == 0


def test_a_live_connect_that_fails_under_a_pull_counts_once_and_the_pull_keeps_the_radio():
    pw, _ = _pw()
    _detected(pw)
    pw.note_link(L.CONNECTING, "connecting", 2.0)
    pw.attempt_started("manual", 3.0)
    assert pw.state is S.CONNECTING
    pw.note_link(L.ERROR, "connect failed", 4.0, failure=F.TIMEOUT)
    pw.note_link(L.DISCONNECTED, "link closed", 5.0)
    assert pw.counters.connect_failures == 1
    assert pw.state is S.CONNECTING and pw.cache.owner.owner == "pull_oxyii_session"
    # The failure class goes on the edge that ends the live connect.
    assert [t.failure for t in pw.drain()][-2:] == [F.TIMEOUT, None]


def test_the_live_loop_does_not_take_the_radio_from_a_pull_in_flight():
    pw, _ = _pw()
    _detected(pw)
    pw.attempt_started("charger", 2.0)
    pw.note_link(L.CONNECTING, "connecting", 3.0)
    assert pw.cache.owner.owner == "pull_oxyii_session"


def test_a_silent_ring_during_a_pull_is_no_absence_and_pardons_no_strike():
    pw, _ = _pw()
    _held(pw)
    pw.attempt_started("charger", 10.0)
    pw.note_link(L.INTERRUPTED, "paused for a pull", 11.0)
    # The state is not a link state here, so the open pull alone carries the rule.
    pw.to(S.DISCONNECTING, "pull closes its link")
    pw.note_presence("pres_absent", 11.0 + 10 * oxy_presence.ABSENT_AFTER_S)
    pw.attempt_finished(4000.0, ok=False, failure=F.TIMEOUT)
    pw.note_backoff_over()
    pw.note_presence("pres_present", 4300.0)
    assert (pw.cache.generation, pw.cache.retry_count) == (1, 1)


@pytest.mark.parametrize("hold", ["cooldown", "busy"])
def test_live_capture_inside_a_hold_is_on_the_radio_and_the_hold_stays(hold):
    pw, _ = _pw()
    _detected(pw)
    if hold == "cooldown":
        pw.note_cooldown(1800.0, "3 strikes (timeout)")
        value = "pw_cooldown"
    else:
        pw.note_busy(2.0, "another ring")
        value = "pw_resource_wait"
    assert pw.state.value == value
    pw.drain()
    pw.note_link(L.CONNECTING, "connecting", 5.0)
    pw.note_link(L.CONNECTED, "connected", 6.0)
    pw.note_link(L.LIVE, "streaming", 7.0)
    assert pw.state is S.ACTIVE_CAPTURE and pw.snapshot()["radio_on"] is True
    assert pw.counters.illegal_skipped == 0
    first = pw.drain()[0]
    assert first.new is S.RADIO_IDLE
    assert first.reason == f"live capture connects — the hold on pulls stays ({value})"
    if hold == "cooldown":
        assert pw.cache.cooldown_until == 1800.0 and not pw.attempt_allowed(1799.0).allowed


def test_a_shutdown_forgets_the_live_link_so_a_later_pull_shows_its_connect():
    pw, _ = _pw()
    _held(pw)
    pw.note_link(L.SHUTTING_DOWN, "shutdown", 10.0)
    pw.attempt_started("manual", 11.0)
    assert pw.state is S.CONNECTING


# ── the disk of the box is not the ring ───────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "exc, want",
    [
        (OSError(errno.ENOSPC, "No space left on device"), F.STORAGE_FAILURE),
        (OSError(errno.EDQUOT, "Disk quota exceeded"), F.STORAGE_FAILURE),
        (OSError(errno.EROFS, "Read-only file system"), F.STORAGE_FAILURE),
        (OSError(errno.ENOENT, "No such file or directory", "x.dat"), F.STORAGE_FAILURE),
        (OSError(errno.EACCES, "Permission denied", "author/x.dat"), F.STORAGE_FAILURE),
        (OSError(errno.EIO, "Input/output error", "x.dat"), F.STORAGE_FAILURE),
        # The D-Bus socket gives the same three, and it names no file.
        (OSError(errno.ENOENT, "No such file or directory"), F.TRANSPORT_FAILURE),
        (OSError(errno.EACCES, "Permission denied"), F.TRANSPORT_FAILURE),
        (OSError(errno.EIO, "Input/output error"), F.TRANSPORT_FAILURE),
        # A file name does not make each errno a storage failure.
        (OSError(errno.ENODEV, "No such device", "hci0"), F.TRANSPORT_FAILURE),
        (RuntimeError("Characteristic 1234 was not found!"), F.RECOVERABLE_ERROR),
        (RuntimeError("Service 1234 not found"), F.RECOVERABLE_ERROR),
        (RuntimeError("device not found"), F.DEVICE_UNAVAILABLE),
        (RuntimeError("auth: no reply"), F.AUTHENTICATION_FAILURE),
        (RuntimeError("Authentication Failed"), F.AUTHENTICATION_FAILURE),
        (RuntimeError("Insufficient Authorization"), F.AUTHENTICATION_FAILURE),
        (RuntimeError("the author field is short"), F.RECOVERABLE_ERROR),
    ],
)
def test_a_disk_error_is_a_storage_failure_and_a_link_error_is_not(exc, want):
    assert P.classify_exception(exc) is want


def test_storage_failures_take_no_strike_and_each_pause_doubles_to_the_limit():
    pw, _ = _pw()
    _detected(pw)
    now, pauses = 10.0, []
    for _i in range(5):
        _fail(pw, now, F.STORAGE_FAILURE)
        assert pw.state is S.ERROR_BACKOFF
        end = now + 1.0
        pauses.append(pw.cache.backoff_until - end)
        held = pw.attempt_allowed(pw.cache.backoff_until - 1.0)
        assert not held.allowed and "a storage failure" in held.reason
        now = pw.cache.backoff_until
    assert pauses == [600.0, 1200.0, 1800.0, 1800.0, 1800.0]
    assert pw.cache.retry_count == 0 and pw.counters.cooldowns == 0
    pw.cache.storage_failures = 5000  # half a year of a full disk: the power has a bound
    _fail(pw, now, F.STORAGE_FAILURE)
    assert pw.cache.backoff_until == now + 1.0 + P.STRIKE_COOLDOWN_S


def test_a_storage_pause_reasons_name_the_count_and_say_no_strike():
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0, F.STORAGE_FAILURE)
    last = pw.drain()[-1]
    assert last.reason == "storage failure 1 in a row, no strike — back off 600s"
    assert last.failure is F.STORAGE_FAILURE


@pytest.mark.parametrize("ender", ["success", "other failure"])
def test_a_success_or_another_failure_ends_the_row_of_storage_failures(ender):
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0, F.STORAGE_FAILURE)
    _fail(pw, 2000.0, F.STORAGE_FAILURE)
    assert pw.cache.storage_failures == 2
    if ender == "success":
        pw.attempt_started("manual", 5000.0)
        pw.attempt_finished(5010.0, ok=True)
    else:
        _fail(pw, 5000.0, F.TIMEOUT)
        assert "strike 1" in pw.attempt_allowed(5002.0).reason
    assert pw.cache.storage_failures == 0
    pw.cache.backoff_until = None
    _fail(pw, 9000.0, F.STORAGE_FAILURE)
    assert pw.cache.backoff_until == 9001.0 + 600.0


def test_a_storage_failure_ends_no_earlier_pause_and_no_cooldown_sooner():
    pw, _ = _pw()
    _detected(pw)
    pw.cache.backoff_until = 5000.0
    pw.attempt_started("manual", 10.0)
    pw.attempt_finished(11.0, ok=False, failure=F.STORAGE_FAILURE)
    assert pw.cache.backoff_until == 5000.0
    pw.cache.backoff_until = None
    pw.note_cooldown(9000.0, "restart storm")
    pw.attempt_started("manual", 20.0)
    pw.attempt_finished(21.0, ok=False, failure=F.STORAGE_FAILURE)
    assert pw.state is S.COOLDOWN
    assert (pw.cache.cooldown_until, pw.cache.cooldown_reason) == (9000.0, "restart storm")
    assert pw.counters.cooldowns == 1
    last = pw.drain()[-1]
    assert (last.reason, last.failure) == (
        "storage failure — cooldown kept (restart storm)",
        F.STORAGE_FAILURE,
    )
    # A cooldown that is over at the end of the pull holds nothing.
    pw.cache.cooldown_until = 30.0
    pw.attempt_started("manual", 25.0)
    pw.attempt_finished(30.0, ok=False, failure=F.STORAGE_FAILURE)
    assert pw.state is S.ERROR_BACKOFF


# ── a success ends the pause, and the list of attempts has a limit ────────────────────────────────
def test_a_success_ends_the_backoff_and_keeps_the_storm_hold():
    pw, _ = _pw()
    _detected(pw)
    _fail(pw, 10.0, F.PROTOCOL_FAILURE)
    assert pw.cache.backoff_until is not None
    pw.note_cooldown(9000.0, "restart storm")
    pw.attempt_started("manual", 20.0)
    pw.attempt_finished(30.0, ok=True)
    assert pw.cache.backoff_until is None
    assert pw.cache.cooldown_until == 9000.0
    held = pw.attempt_allowed(40.0)
    assert not held.allowed and "restart storm" in held.reason


def test_the_list_of_attempts_keeps_the_newest_only():
    pw, _ = _pw()
    for i in range(P.ATTEMPTS_KEPT + 5):
        pw.attempt_started(f"t{i}", float(i))
        pw.attempt_finished(i + 0.5, ok=True)
    assert len(pw.attempts) == P.ATTEMPTS_KEPT == 16
    assert pw.snapshot()["last_attempt"]["trigger"] == f"t{P.ATTEMPTS_KEPT + 4}"


# ── the live half: each counter adds, and each edge carries its own words ─────────────────────────
@pytest.mark.parametrize(
    "exc, want",
    [
        (type("ReadTimedOut", (TimeoutError,), {})("no reply"), F.TIMEOUT),
        (type("TimeoutError", (Exception,), {})("no reply"), F.TIMEOUT),
        (type("CancelledError", (Exception,), {})("stopped"), F.TIMEOUT),
        (RuntimeError("NOT_IMPLEMENTED"), F.PROTOCOL_FAILURE),
        (RuntimeError("error 201"), F.PROTOCOL_FAILURE),
        (RuntimeError("NotPermitted"), F.PROTOCOL_FAILURE),
        (type("BleakError", (Exception,), {})("boom"), F.TRANSPORT_FAILURE),
        (RuntimeError("org.freedesktop.DBus.Error"), F.TRANSPORT_FAILURE),
    ],
)
def test_each_name_and_each_word_selects_its_class_alone(exc, want):
    assert P.classify_exception(exc) is want


def test_the_live_counters_add_over_two_links_and_time_each_part_of_a_second():
    pw, _ = _pw()
    _detected(pw)
    for t in (10.0, 20.0):
        pw.note_link(L.CONNECTING, "connecting", t)
        assert pw.cache.owner.owner == "run_oxyii"
        pw.note_link(L.CONNECTED, "connected", t + 1.0)
        pw.note_link(L.DISCONNECTED, "link closed", t + 1.25)
    c = pw.counters
    assert (c.connect_attempts, c.connect_successes, c.connect_failures) == (2, 2, 0)
    assert c.connection_seconds == pytest.approx(0.5)
    for t in (30.0, 40.0):
        pw.note_link(L.CONNECTING, "connecting", t)
        pw.note_link(L.ERROR, "connect failed", t + 1.0, failure=F.TIMEOUT)
    assert (c.connect_attempts, c.connect_successes, c.connect_failures) == (4, 2, 2)
    assert c.connection_seconds == pytest.approx(0.5)


def test_a_recovery_names_its_owner_its_reason_and_its_failure():
    pw, _ = _pw()
    _held(pw)
    pw.note_link(L.ERROR, "link lost", 20.0, failure=F.TIMEOUT)
    pw.drain()
    pw.note_link(L.RECOVERING, "adapter reset", 21.0, failure=F.TRANSPORT_FAILURE)
    assert pw.cache.owner.owner == "adapter_watchdog"
    assert [(new, why, f) for _prev, new, why, f in _log(pw)] == [
        (S.ERROR_BACKOFF, "adapter reset", F.TRANSPORT_FAILURE)
    ]


def test_a_shutdown_adds_its_seconds_once_and_says_why_the_link_ends():
    pw, _ = _pw()
    _detected(pw)
    pw.note_link(L.CONNECTING, "connecting", 2.0)
    pw.note_link(L.CONNECTED, "connected", 3.0)
    pw.note_link(L.DISCONNECTED, "link closed", 7.0)
    pw.note_link(L.CONNECTING, "connecting", 8.0)
    pw.note_link(L.CONNECTED, "connected", 9.0)
    pw.drain()
    pw.note_link(L.SHUTTING_DOWN, "daemon stops", 9.5)
    assert pw.counters.connection_seconds == pytest.approx(4.5)
    assert [(new, why) for _prev, new, why, _f in _log(pw)] == [
        (S.DISCONNECTING, "daemon stops"),
        (S.RADIO_IDLE, "daemon stops"),
    ]
    pw.note_link(L.SHUTTING_DOWN, "daemon stops", 99.0)
    assert pw.counters.connection_seconds == pytest.approx(4.5), "the link ended at the first stop"
    assert _log(pw) == [] and pw.counters.illegal_skipped == 0, "an idle radio takes no step to a disconnect"
