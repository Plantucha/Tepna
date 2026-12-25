# tepna-capture — tests/test_link_distress_wire.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The daemon half of the radio-distress signal: the rate it observes, and the event a switch emits.

The decision lives in `link_distress` (pure, tested next door, bands pre-stated in
`briefs/RADIO-FAILOVER-DISTRESS-SIGNAL-2026-08-29-BRIEF.md`). What is tested HERE is what the daemon
feeds it and what it does with the answer.
"""

import json
import logging
import os

import pytest

import capture

BASE = {"AA:BB": {"ring": [0.20, 0.23, 0.31, 0.19]}}  # the ring's own four non-storm nights


@pytest.fixture(autouse=True)
def _reset():
    capture._LINK_DISTRESS_SEEN.clear()
    capture._LINK_DISTRESS_ABOVE.clear()
    capture._RADIO_EVENTS.clear()
    capture.STATUS.pop("radio_switches", None)
    capture.STATUS.pop("radio_distress", None)
    yield
    capture._LINK_DISTRESS_SEEN.clear()
    capture._LINK_DISTRESS_ABOVE.clear()
    capture._RADIO_EVENTS.clear()


def _scan(samples, baselines=BASE, every=False):
    """Feed `(now_s, link_epoch, connected)` samples of the ring; the last verdict, or all of them."""
    got = [
        capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": e, "connected": c}}, baselines, t).get("ring")
        for t, e, c in samples
    ]
    return got if every else got[-1]


def test_a_device_seen_ONCE_has_no_rate_and_is_not_reported_as_zero():
    """🔴 Reporting 0/h from a single sample would be a measured calm that nobody measured — and it
    is the reading a fresh daemon has for its whole first poll."""
    assert capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 1}}, BASE, 0.0) == {}


def test_the_rate_is_link_epoch_GROWTH_over_the_window():
    """`link_epoch` is the reconnect counter the 25 s sampling cannot miss (E5)."""
    got = _scan([(i * 257.0, 1 + i, True) for i in range(14)] + [(3600.0, 15, True)])
    assert got["state"] == capture.link_distress.DISTRESSED
    assert got["observed"] == 14.0 and got["band"] == 8.0


def test_a_QUIET_hour_on_the_same_baseline_is_OK():
    """The control: it must be the rate that decides, not the passage of time."""
    capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 1}}, BASE, 0.0)
    assert (
        capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 2}}, BASE, 3600.0)["ring"]["state"]
        == capture.link_distress.OK
    )


def test_NO_BASELINE_for_this_adapter_is_UNKNOWN_never_a_trigger():
    """The AX210 arrives with zero nights, and no box has a baseline file at all yet."""
    capture.link_distress_scan("NEW:MAC", {"ring": {"link_epoch": 1}}, BASE, 0.0)
    got = capture.link_distress_scan("NEW:MAC", {"ring": {"link_epoch": 99}}, BASE, 3600.0)["ring"]
    assert got["state"] == capture.link_distress.UNKNOWN


def test_a_device_with_NO_link_epoch_is_skipped_not_defaulted():
    assert capture.link_distress_scan("AA:BB", {"x": {}}, BASE, 0.0) == {}
    assert capture.link_distress_scan("AA:BB", {"x": None}, BASE, 0.0) == {}
    assert capture.link_distress_scan("AA:BB", None, BASE, 0.0) == {}


def test_history_OLDER_than_the_window_is_dropped():
    """This morning's storm must not be tonight's verdict."""
    capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 1}}, BASE, 0.0)
    capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 200}}, BASE, 100.0)
    # ...far beyond the window: the old samples age out, leaving too few to rate.
    assert (
        capture.link_distress_scan(
            "AA:BB", {"ring": {"link_epoch": 201}}, BASE, 100.0 + capture._LINK_DISTRESS_WINDOW_S + 10
        )
        == {}
    )


def test_a_counter_that_went_BACKWARDS_does_not_produce_a_negative_rate():
    """A daemon restart resets `link_epoch`. A negative rate would be refused downstream anyway, but
    it must not be manufactured here."""
    capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 50}}, BASE, 0.0)
    got = capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 1}}, BASE, 3600.0)["ring"]
    assert got["observed"] == 0.0 and got["state"] == capture.link_distress.OK


# ── baselines ──────────────────────────────────────────────────────────────────────────────────


def test_an_absent_or_corrupt_baseline_file_is_EMPTY_not_an_error(tmp_path):
    assert capture._link_baselines(str(tmp_path)) == {}
    p = capture._link_baseline_path(str(tmp_path))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    for bad in ("{oops", "[1,2]", "null", '"text"'):
        open(p, "w").write(bad)
        assert capture._link_baselines(str(tmp_path)) == {}, bad
    json.dump(BASE, open(p, "w"))
    assert capture._link_baselines(str(tmp_path)) == BASE


# ── the switch event ───────────────────────────────────────────────────────────────────────────


def test_the_switch_event_reaches_STATUS_not_only_the_log():
    """🔴 A `log.critical` is not a surface: it scrolls, it is not in /api/state, and nothing joins it
    to a night. Radio churn has to be visible to something that survives the night."""
    ev = capture.link_distress.switch_event(
        device="ring", from_mac="AA:BB", to_mac="CC:DD", cause="wedged", verdict={"detail": "ladder spent"}
    )
    capture._radio_switch_event(ev)
    assert capture.STATUS["radio_switches"][-1]["from"] == "AA:BB"
    assert capture.STATUS["radio_switches"][-1]["cause"] == "wedged"


def test_the_event_log_is_BOUNDED():
    """An event log that grows without limit is its own outage."""
    for i in range(120):
        capture._radio_switch_event({"from": f"m{i}", "to": "x", "cause": "wedged", "detail": None})
    assert len(capture.STATUS["radio_switches"]) == 50
    assert capture.STATUS["radio_switches"][-1]["from"] == "m119"


def test_a_reporting_FAILURE_does_not_undo_the_switch(monkeypatch):
    """The switch already happened. Failing to describe it must not raise into the watchdog."""
    monkeypatch.setattr(capture, "_RADIO_EVENTS", None)  # append() will raise
    capture._radio_switch_event({"from": "a", "to": "b"})  # must not raise


def test_two_samples_at_the_SAME_INSTANT_yield_no_rate():
    """A rate needs elapsed time. Two polls landing on one monotonic instant would divide by zero, and
    a guard that instead produced a huge number would fabricate a storm out of a scheduling artifact."""
    capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 1}}, BASE, 500.0)
    assert capture.link_distress_scan("AA:BB", {"ring": {"link_epoch": 99}}, BASE, 500.0) == {}


def test_a_FAILING_scan_does_not_cost_the_watchdog_its_poll(monkeypatch, caplog):
    """🔴 The distress scan is a REPORT. The watchdog's job is recovering a wedged radio, and a
    reporting bug must never be able to stop it — that would turn a diagnostic into an outage.

    'Does not cost it its poll' is asserted as a SECOND poll: the scan explodes on tick 1, and tick 2
    still probes BlueZ (the watchdog is alive and polling), with the failure logged each time rather
    than swallowed. Until 2026-09-25 this test ran one tick and asserted nothing, so a watchdog that
    died on the first explosion passed it."""
    from test_capture_runners import _dev, _pin_present, _run, _stop_after

    probes = []

    async def fake_btctl(script, timeout=6):
        probes.append(script)
        return "Connected: yes\n"

    explosions = []

    def boom(*a, **k):
        explosions.append(1)
        raise RuntimeError("scan exploded")

    monkeypatch.setattr(capture.bonding, "_btctl", fake_btctl)
    monkeypatch.setattr(capture, "link_distress_scan", boom)
    _pin_present(monkeypatch)  # the scan is what explodes here; an absent pin would move the radio
    capture._STOP.clear()
    _stop_after(monkeypatch, 2)
    cfg = {"watchdog": {"enabled": True, "interval_sec": 60}, "devices": [_dev(name="H10")]}
    # setitem, not a write into a key another test may have .clear()ed: under xdist the order varies and the
    # bare write raised KeyError: 'devices' (2026-09-26); setitem also restores the shared global afterwards
    monkeypatch.setitem(capture.STATUS, "devices", {"H10": {"connected": True, "address": "AA:BB:CC:DD:E0:1A"}})
    with caplog.at_level(logging.ERROR):
        _run(capture.adapter_watchdog("hci0", cfg))
    capture._STOP.clear()
    assert len(explosions) == 2, "the scan must have been reached on BOTH polls"
    assert len(probes) == 2, f"expected a BlueZ probe per poll (2), got {len(probes)}: the watchdog lost a poll"
    failures = [
        r for r in caplog.records if "radio distress scan failed; the watchdog itself is unaffected" in r.getMessage()
    ]
    assert len(failures) == 2, [r.getMessage() for r in caplog.records]


# ── a storm holds from the first sample above the band to the last reconnect (board #23121) ───────


def _calm(t0, t1, epoch, step=25.0, connected=True):
    return [(t0 + i * step, epoch, connected) for i in range(int((t1 - t0) // step) + 1)]


def _states(samples):
    return {v["state"] for v in _scan(samples, every=True) if v}


def test_NINE_reconnects_in_four_minutes_and_a_calm_hour_are_no_storm():
    """The rate stays above 8/h for most of the hour because it reads the hour. The storm held 4 minutes."""
    burst = [(3600.0 + i * 30.0, 1 + i, True) for i in range(1, 10)]
    samples = _calm(0.0, 3600.0, 1) + burst + _calm(3900.0, 3900.0 + 56 * 60.0, 10)
    got = [v for v in _scan(samples, every=True) if v]
    assert {v["state"] for v in got} == {capture.link_distress.OK}
    assert sum(v["observed"] > 8.0 for v in got) > 100, "precondition: the rate is above the band for long"
    assert max(v["sustained_s"] for v in got) < 240.0


def test_a_storm_of_TWENTY_minutes_is_distress():
    samples = _calm(0.0, 1200.0, 1) + [(1200.0 + i * 60.0, 1 + i, True) for i in range(1, 21)]
    got = _scan(samples)
    assert got["state"] == capture.link_distress.DISTRESSED and got["sustained_s"] >= 900.0


def test_THREE_reconnects_in_the_first_minutes_of_a_run_are_not():
    """A short history makes a high rate of a few reconnects. It holds no longer for that."""
    samples = _calm(0.0, 600.0, 1) + [(620.0, 2, True), (640.0, 3, True), (660.0, 4, True)] + _calm(685.0, 3600.0, 4)
    assert _states(samples) == {capture.link_distress.OK}


def test_a_rate_that_falls_to_the_band_starts_the_count_again():
    """Two short bursts 50 minutes apart. The first start must not reach the second burst."""
    first = [(i * 20.0, 1 + i, True) for i in range(4)]
    calm = _calm(80.0, 3000.0, 4)
    second = [(3000.0 + i * 20.0, 4 + i, True) for i in range(1, 9)]
    got = [v for v in _scan(first + calm + second, every=True) if v]
    assert got[-1]["observed"] > 8.0 and got[-1]["state"] == capture.link_distress.OK
    assert got[-1]["sustained_s"] < 200.0


def test_a_rate_EXACTLY_at_the_band_is_not_above_it():
    _scan([(0.0, 1, True), (3600.0, 9, True)])
    assert capture._LINK_DISTRESS_ABOVE == {}


def test_the_known_limit_one_late_reconnect_makes_a_short_burst_a_storm():
    burst = [(3600.0 + i * 25.0, 1 + i, True) for i in range(1, 11)]
    samples = _calm(0.0, 3600.0, 1) + burst + _calm(3875.0, 5050.0, 11) + [(5075.0, 12, True)]
    assert _scan(samples)["state"] == capture.link_distress.DISTRESSED


def test_an_hour_with_no_sample_forgets_the_start():
    _scan([(i * 60.0, 1 + i, True) for i in range(10)])
    assert capture._LINK_DISTRESS_ABOVE
    assert _scan([(9000.0, 30, True)]) is None
    assert capture._LINK_DISTRESS_ABOVE == {}


def test_the_start_belongs_to_ONE_link():
    for t in range(0, 1500, 60):
        capture.link_distress_scan(
            "AA:BB", {"ring": {"link_epoch": 1 + t // 60}, "strap": {"link_epoch": 1}}, {"AA:BB": {}}, float(t)
        )
    assert capture._LINK_DISTRESS_ABOVE == {}, "no baseline, no band, so nothing is above it"


# ── a link that is down has no rate ───────────────────────────────────────────────────────────────


def test_a_link_that_is_DOWN_all_the_time_is_unknown_and_not_rated():
    got = _scan(_calm(0.0, 7200.0, 3, connected=False))
    assert got["state"] == capture.link_distress.UNKNOWN and got["reason"] == "link-down"
    assert capture.link_distress.adapter_verdict({"ring": got})["state"] == capture.link_distress.UNKNOWN


def test_one_connected_sample_or_one_reconnect_or_no_flag_is_not_down():
    down = _calm(0.0, 1000.0, 3, connected=False)
    for more in ([(1025.0, 3, True)], [(1025.0, 4, False)], [(1025.0, 3, None)]):
        _reset_history()
        assert _scan(down + more)["state"] == capture.link_distress.OK, more


def _reset_history():
    capture._LINK_DISTRESS_SEEN.clear()
    capture._LINK_DISTRESS_ABOVE.clear()


def test_a_storm_with_DOWN_samples_stays_a_storm():
    samples = [(i * 60.0, 1 + i, i % 2 == 0) for i in range(30)]
    got = _scan(samples)
    assert got["state"] == capture.link_distress.DISTRESSED
    assert _scan([(30 * 60.0, 30, False)])["state"] == capture.link_distress.DISTRESSED


def test_a_counter_set_back_in_the_window_keeps_the_steps_on_both_sides():
    got = _scan([(0.0, 5, True), (600.0, 7, True), (1200.0, 1, True), (3600.0, 3, True)])
    assert got["observed"] == 4.0
