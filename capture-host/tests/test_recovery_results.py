"""Tern batch 32 R3 — each recovery step reads its OWN result (A2, A5; B1 lives in test_bonding).

Shrike faked every shell-out, so a step that dropped its answer still passed. Each test here makes the
fake say nothing, then watches what the watchdog does about it."""

import pytest

import bluez_wedge
import capture
from tests.test_capture_coverage_100 import _dev, _run, _stop_after, _wedge_rig

# `_stop_after` ends each scenario by setting `_STOP`; that IS the scenario, not a leak.
pytestmark = pytest.mark.sets_capture_events


def _power_rig(monkeypatch, *, answer):
    """A wedged radio whose bluetoothctl answers every script with `answer(script)`."""
    _wedge_rig(monkeypatch, adapter_up=False)
    scripts = []

    async def btctl(script, timeout=8):
        scripts.append(script)
        return answer(script)

    async def select(_mac):
        return "select AA:BB:CC:DD:E0:6A\n"

    async def fake_cmd(cmd):
        return True

    async def no_spare(*a, **k):
        return []

    monkeypatch.setattr(capture.bonding, "_btctl", btctl)
    monkeypatch.setattr(capture.bonding, "select_line", select)
    monkeypatch.setattr(capture, "_adapter_cmd", fake_cmd)
    monkeypatch.setattr(capture, "list_adapters", no_spare)
    _stop_after(monkeypatch, 80)
    capture._EXIT_CODE[0] = 0
    return scripts


def _run_cycles(max_cycles):
    cfg = {
        "devices": [_dev(name="H10")],
        "watchdog": {"interval_sec": 1, "grace_checks": 1, "max_adapter_cycles": max_cycles, "exit_on_giveup": True},
    }
    _run(capture.adapter_watchdog("AA:BB:CC:DD:E0:2E", cfg))
    capture._EXIT_CODE[0] = 0


def _offs(scripts):
    return [s for s in scripts if "power off" in s]


def test_an_answered_power_cycle_counts_and_the_ladder_gives_up_after_max_cycles(monkeypatch):
    """The control: every cycle answered, so exactly `max_adapter_cycles` of them run."""
    scripts = _power_rig(monkeypatch, answer=lambda s: "")
    _run_cycles(2)
    assert len(_offs(scripts)) == 2


def test_an_unanswered_power_off_is_refunded_so_the_ladder_still_has_its_cycles(monkeypatch):
    """A `None` from `_btctl` means the radio was never power-cycled. Counting it spent the whole
    budget on cycles that did nothing. Refunded up to `max_cycles` times, then it counts: 2 refunds,
    then 2 counted cycles = 4 attempts, against the 2 an unrefunded ladder makes."""
    scripts = _power_rig(monkeypatch, answer=lambda s: None if "power off" in s else "")
    _run_cycles(2)
    assert len(_offs(scripts)) == 4


def test_an_unanswered_power_on_is_refunded_too(monkeypatch):
    """Both halves are read: a power off that landed and a power on that did not is not a done cycle."""
    scripts = _power_rig(monkeypatch, answer=lambda s: None if "power on" in s else "")
    _run_cycles(2)
    assert len(_offs(scripts)) == 4


def test_a_bluetoothctl_that_never_answers_still_reaches_give_up(monkeypatch):
    """The refund is capped: a dead bluetoothctl must not hold the ladder below its give-up rung."""
    scripts = _power_rig(monkeypatch, answer=lambda s: None)
    _run_cycles(3)
    assert len(_offs(scripts)) == 6
    assert capture._EXIT_CODE[0] == 0  # reset by _run_cycles; the loop returned rather than hanging


_UNSET = object()


def _deaf_rig(monkeypatch, *, scan_result, restart_result, then=_UNSET):
    """`then` is the answer from the third scan on: a failed restart leaves `silent` up, so it is the
    probe that follows that decides whether another restart fires."""
    _wedge_rig(monkeypatch, adapter_up=True)
    events = []

    async def scan(_adapter=None, seconds=8.0):
        events.append("scan")
        return scan_result if then is _UNSET or events.count("scan") < 3 else then

    async def restart():
        events.append("restart")
        return restart_result

    monkeypatch.setattr(capture.bonding, "scan", scan)
    monkeypatch.setattr(capture, "_restart_radio", restart)
    _stop_after(monkeypatch, 14)
    capture.STATUS["devices"]["H10"] = {"connected": False, "last_error": "TimeoutError('connect timed out')"}
    cfg = {
        "devices": [_dev(name="H10")],
        "watchdog": {"interval_sec": 1, "grace_checks": 9, "deaf_rounds": 2, "deaf_scan_sec": 0.1},
    }
    _run(capture.adapter_watchdog("AA:BB:CC:DD:EE:FF", cfg))
    return events


def test_a_restart_that_succeeds_resets_the_silence_count(monkeypatch):
    """The control: after a restart that came back, two quiet scans are needed before the next."""
    ev = _deaf_rig(monkeypatch, scan_result=capture.bonding.ScanList(), restart_result=True)
    first = ev.index("restart")
    assert ev[first + 1 : first + 4] == ["scan", "scan", "restart"]


def test_a_restart_that_did_not_come_back_keeps_the_radio_marked_deaf(monkeypatch):
    """`_restart_radio` returns False when bluetooth did not return. The rung ignored that and reset
    `silent` as for a cure; now the very next quiet scan fires again."""
    ev = _deaf_rig(monkeypatch, scan_result=capture.bonding.ScanList(), restart_result=False)
    first = ev.index("restart")
    assert ev[first + 1 : first + 3] == ["scan", "restart"]


def test_deafness_restarts_are_capped_per_day(monkeypatch):
    ev = _deaf_rig(monkeypatch, scan_result=capture.bonding.ScanList(), restart_result=False)
    assert ev.count("restart") == bluez_wedge.MAX_RESTARTS_PER_DAY
    assert ev.count("scan") > ev.count("restart"), "the probe keeps running after the budget is spent"


def test_a_scan_that_read_nothing_never_restarts_the_radio(monkeypatch):
    """∅ `None` is a probe that did not look. It is not `heard nothing`, so it never counts toward
    the silence that restarts bluetooth, however many times it repeats."""
    ev = _deaf_rig(monkeypatch, scan_result=None, restart_result=True)
    assert ev.count("scan") >= 4 and "restart" not in ev


def test_a_scan_that_read_nothing_after_a_failed_restart_does_not_fire_another(monkeypatch):
    """After a restart that failed `silent` stays at the threshold. A probe that then READ NOTHING must
    not tip it over: `radio_looks_deaf` is only asked about a scan that looked."""
    ev = _deaf_rig(monkeypatch, scan_result=capture.bonding.ScanList(), restart_result=False, then=None)
    assert ev.count("restart") == 1


@pytest.mark.parametrize("n", [1])
def test_the_budget_resets_on_a_new_day(monkeypatch, n):
    import datetime

    days = iter([datetime.date(2026, 1, 1)] * 4 + [datetime.date(2026, 1, 2)] * 40)

    class _D(datetime.date):
        @classmethod
        def today(cls):
            return next(days)

    monkeypatch.setattr(capture._dt, "date", _D)
    ev = _deaf_rig(monkeypatch, scan_result=capture.bonding.ScanList(), restart_result=False)
    assert ev.count("restart") > bluez_wedge.MAX_RESTARTS_PER_DAY
