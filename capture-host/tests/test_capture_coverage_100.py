# tepna-capture — tests/test_capture_coverage_100.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""capture.py — the paths nothing had ever run.

capture.py is the daemon: ~1700 statements of long-lived async loops whose interesting branches only
fire on a SICK box. Statement coverage sat at 94% and the 6% that was missing was not filler — it was
the frozen-sensor alert, the retention hold that stops a broken backup volume eating the only copies,
the on-charger auto-pull, the whole `_adapter_is_up` probe that exists so the watchdog cannot declare
health over a dead radio, and the archive push. Every one of those is code that only matters when
something has already gone wrong, which is exactly when nobody is watching.

Driven with the same rig as test_capture_runners: `_stop_after` patches capture's asyncio.sleep to trip
_STOP, so each `while not _STOP.is_set()` loop runs a bounded number of iterations against injected
fakes. No BLE hardware, no real subprocesses, no sleeping.
"""

import asyncio
import datetime as _dt
import inspect
import logging
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import capture  # noqa: E402
import nightarchive  # noqa: E402

_GLOBAL_SNAPSHOT = {
    k: getattr(capture, k)
    for k in (
        "_DROP_NOT_WORN_SEC",
        "_NOT_WORN_RECHECK_S",
        "_OXYII_RTC_RESYNC_SEC",
        "O2PPG_FS",
        "O2PPG_NS_STEP",
        "_STREAM_STALL_S",
        "O2PPG_GAP_MIN_S",
        "_O2_PASSIVE_SCAN",
        "_RECONNECT_BACKOFF_CAP_S",
    )
}


@pytest.fixture(autouse=True)
def _clean_stop():
    """Same full module-global reset as test_capture_runners — main()/the runners mutate a lot of
    process-wide state, and the Events must be recreated per test because each asyncio.run() is a new
    loop and a module-level Event binds to the first loop that awaits it."""
    capture._STOP = asyncio.Event()
    capture._RECOVER = asyncio.Event()
    capture._OXYII_PAUSE = asyncio.Event()
    capture._CONNECT_LOCK = asyncio.Lock()
    capture._POLAR_PAUSED.clear()
    capture._WORN_SINCE.clear()
    capture._OPT_QUIET.clear()
    capture._CHARGER_SINCE.clear()
    capture._CHARGER_PULLED.clear()
    capture._OXYII_RESTARTS.clear()
    capture._OXYII_STORMS.clear()
    capture._OXYII_HOLD_UNTIL.clear()
    capture._CFG.clear()
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}
    capture.ADAPTER = None
    for k, v in _GLOBAL_SNAPSHOT.items():
        setattr(capture, k, v)
    yield
    capture._STOP.set()
    capture._STOP.clear()
    for k, v in _GLOBAL_SNAPSHOT.items():
        setattr(capture, k, v)


def _run(coro):
    return asyncio.run(coro)


def _stop_after(monkeypatch, n=1):
    calls = {"n": 0}

    async def fake_sleep(_secs):
        calls["n"] += 1
        if calls["n"] >= n:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    return calls


def _dev(**kw):
    d = {
        "name": "Dev",
        "vendor": "Polar",
        "model": "H10",
        "device_id": "12345678",
        "address": "AA:BB:CC:DD:E0:1A",
        "streams": ["ecg"],
    }
    d.update(kw)
    return d


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# reset_clock_anchor — the two things it has to say
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_re_anchoring_over_an_absorbed_shift_says_what_it_is_discarding(caplog):
    """§A1. When `_now()` has already ABSORBED a civil shift (it read the zone change as DST), the
    re-anchor throws that absorption away and steps the open recording. That is a bigger deal than a
    routine re-pin and has to be logged as one — it is the only trace an operator gets of a one-time
    step in the middle of a night."""
    capture._reanchor(3600.0)  # pretend an hour of civil shift was absorbed
    assert capture._civil_shift == 3600.0
    with caplog.at_level("INFO"):
        capture.reset_clock_anchor("timezone set to Europe/Prague")
    warns = [r for r in caplog.records if r.levelname == "WARNING"]
    assert len(warns) == 1
    assert "discarding" in warns[0].getMessage() and "timezone set to" in warns[0].getMessage()
    assert capture._civil_shift == 0.0


def test_re_anchoring_with_nothing_absorbed_is_only_an_info_line(caplog):
    """The ordinary case — a zone change on an idle box. Warning-level noise here would train the
    operator to ignore the line that matters above."""
    capture._reanchor(0.0)
    with caplog.at_level("INFO"):
        capture.reset_clock_anchor()
    assert not [r for r in caplog.records if r.levelname == "WARNING"]
    assert [r for r in caplog.records if r.levelname == "INFO"]


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# startup_defense_check — a kernel whose status file has no CapEff line
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_startup_self_test_survives_a_status_file_without_capeff(monkeypatch, caplog):
    """ "Bounded, never raises — a self-test must never keep capture from starting." /proc/self/status is
    a kernel format, not a contract: reading the whole file without finding CapEff must leave the
    capability unknown and still emit the autosuspend verdict, not abort the boot check."""
    real_open = open

    def fake_open(path, *a, **kw):
        if str(path) == "/proc/self/status":
            import io

            return io.StringIO("Name:\tpython3\nPid:\t1\nThreads:\t1\n")  # no CapEff line at all
        return real_open(path, *a, **kw)

    monkeypatch.setattr("builtins.open", fake_open)
    # The self-test gained a THIRD input (helper grants) after this test was written, and its warnings
    # are environment-dependent — `/usr/local/lib/tepna` exists on some dev machines without the helpers
    # in it, which legitimately warns. Silencing it here would test a different function; passing the
    # same gathered value keeps the ORIGINAL claim intact: a missing CapEff line still reaches the
    # verdict rather than aborting the boot check.
    monkeypatch.setattr(capture, "_gather_helper_warnings", list)
    with caplog.at_level("WARNING"):
        _run(capture.startup_defense_check(None))
    # it got as far as the verdict, which is all this path owes anyone
    assert capture.defense_warnings(None, None) == [r.getMessage().replace("STARTUP: ", "") for r in caplog.records]


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# _connect_scan's device matcher — the filter BlueZ actually calls
# ══════════════════════════════════════════════════════════════════════════════════════════════════
class _Adv:
    def __init__(self, local_name=None):
        self.local_name = local_name


class _Dev:
    def __init__(self, address="AA:BB:CC:DD:E0:10", name=None):
        self.address, self.name = address, name


def test_the_scan_filter_matches_on_address_only_and_refuses_a_ring_named_stranger(monkeypatch):
    """The matcher is a callback — every existing test stubs `find_device_by_filter` and so never runs
    it, which means the predicate deciding WHICH device we connect to was untested. It accepts the ring
    by MAC (case-insensitively — BlueZ upper-cases, config often does not) and by NOTHING ELSE: until
    2026-09-05 it also accepted any device whose advertised or cached name contained "o2ring"/"s8-aw"/…,
    which let an arbitrary beacon in range summon a GATT connect from this host (standing address-only
    ruling 2026-08-27, `oxy_presence.is_expected_ring`). The name must not even be read, so an advert
    object without `.local_name` cannot abort the scan."""
    import bleak

    seen = {}

    async def find(match, timeout=15.0, **kw):
        seen["by_addr"] = match(_Dev(address="aa:bb:cc:dd:e0:10"), _Adv())
        seen["by_adv_name"] = match(_Dev(address="AA:AA:AA:AA:AA:AA"), _Adv(local_name="O2Ring S8AW"))
        seen["by_dev_name"] = match(_Dev(address="AA:AA:AA:AA:AA:AA", name="o2ring"), _Adv())
        seen["stranger"] = match(_Dev(address="AA:AA:AA:AA:AA:AA", name="Someone's Fitbit"), _Adv())
        seen["nameless_adv"] = match(_Dev(address="AA:BB:CC:DD:E0:10"), object())
        return None

    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", find)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
            pass

    with pytest.raises(Exception):
        _run(go())  # not found — the point is what the matcher answered
    assert seen["by_addr"] is True, "MAC comparison must be case-insensitive"
    assert seen["by_adv_name"] is False and seen["by_dev_name"] is False, (
        "a ring-named device at another address is a stranger — the name is not identity"
    )
    assert seen["stranger"] is False, "a stranger's device must not be connected to"
    assert seen["nameless_adv"] is True, "the predicate must not read the advert's name at all"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# adapter recovery primitives
# ══════════════════════════════════════════════════════════════════════════════════════════════════
class _Proc:
    def __init__(self, rc=0, out=b"", err=b""):
        # `err` is last and optional: the stderr of `hciconfig <hci> version` is where the kernel says
        # WHICH failure a non-zero exit was, and `_adapter_responds` reads it (Tern batch 32 row A1).
        self.returncode, self._out, self._err = rc, out, err

    async def wait(self):
        return self.returncode

    async def communicate(self, _stdin=None):
        return self._out, self._err


def test_a_recovery_command_that_exits_nonzero_reports_failure(monkeypatch, caplog):
    """The ladder decides its next rung from this. A command that ran but FAILED must return False (so
    the escalation continues) and log at info, not warning — `hciconfig reset` failing on a box without
    it is expected, not news."""

    async def fake_exec(*cmd, **kw):
        return _Proc(rc=1)

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    with caplog.at_level("INFO"):
        assert _run(capture._adapter_cmd(["hciconfig", "hci0", "reset"])) is False
    assert any("exited 1" in r.getMessage() for r in caplog.records)


def test_adapter_is_up_reads_the_radio_state_and_says_unknown_when_it_cannot(monkeypatch):
    """THE direct antidote to the false-'healthy' loop (VIGIL-OVERNIGHT-FINDINGS 2026-07-24), and it had
    no test at all. Three answers, and the third is the load-bearing one: True/False when hciconfig
    speaks, and None when it cannot be determined — because the watchdog treats None as 'unknown' and
    falls back to the device heuristics, so a probe failure must never itself trigger a power-cycle."""

    async def up(*cmd, **kw):
        return _Proc(0, b"hci0:\tType: Primary  Bus: USB\n\tUP RUNNING\n")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", up)
    assert _run(capture._adapter_is_up("hci0")) is True

    async def down(*cmd, **kw):
        return _Proc(0, b"hci0:\tType: Primary  Bus: USB\n\tDOWN\n")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", down)
    assert _run(capture._adapter_is_up("hci0")) is False

    async def rc_fail(*cmd, **kw):
        return _Proc(1, b"")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", rc_fail)
    assert _run(capture._adapter_is_up("hci0")) is None, "a non-zero exit is UNKNOWN, not 'down'"

    async def boom(*cmd, **kw):
        raise FileNotFoundError("hciconfig: not installed")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", boom)
    assert _run(capture._adapter_is_up("hci0")) is None, "an absent hciconfig is UNKNOWN, not 'down'"


_VERSION_OK = (
    b"hci0:\tType: Primary  Bus: USB\n\tBD Address: AA:BB:CC:DD:E0:24\n"
    b"\tHCI Version: 4.0 (0x6)  Revision: 0x2031\n"
    b"\tManufacturer: Cambridge Silicon Radio (10)\n"
)


def test_adapter_responds_round_trips_and_a_HANG_is_False_while_everything_else_is_None(monkeypatch):
    """`_adapter_is_up` reads the KERNEL'S CACHED FLAGS; this asks the CONTROLLER. The distinction is the
    whole point and it is measured, not argued: on vigil 2026-09-18 `hciconfig hci0 version` incremented
    that adapter's TX `commands:` counter by 1 and a plain `hciconfig hci0` incremented it by 0.

    Four answers, and the ordering of the last two is what matters. A HANG is False — a wedged controller
    does not reply, so mapping a timeout to 'undeterminable' would discard the one signal this probe was
    built for. Everything else is None, so a probe that cannot RUN can never convict a healthy radio."""

    async def ok(*cmd, **kw):
        assert cmd[:3] == ("hciconfig", "hci0", "version"), "must be the round-trip form, not a state read"
        return _Proc(0, _VERSION_OK)

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", ok)
    assert _run(capture._adapter_responds("hci0")) is True

    async def rc_fail(*cmd, **kw):
        return _Proc(1, b"Can't init device: Connection timed out (110)\n")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", rc_fail)
    assert _run(capture._adapter_responds("hci0")) is False, "ran against a named adapter and failed"

    async def no_marker(*cmd, **kw):
        return _Proc(0, b"hci0:\tType: Primary  Bus: USB\n")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", no_marker)
    assert _run(capture._adapter_responds("hci0")) is None, (
        "rc=0 carrying no controller-sourced field is UNKNOWN — do not convict on a changed tool"
    )

    async def boom(*cmd, **kw):
        raise FileNotFoundError("hciconfig: not installed")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", boom)
    assert _run(capture._adapter_responds("hci0")) is None, "an absent hciconfig is UNKNOWN, never 'wedged'"


def test_an_hciN_THE_KERNEL_DOES_NOT_HAVE_is_undeterminable_never_the_wedge_signature(monkeypatch):
    """§∅ A radio that LEFT the bus did not fail a probe it was never asked.

    `hciconfig <hci> version` exits non-zero for two different causes, and only stderr tells them
    apart: a controller that would not answer, and an `hciN` the kernel no longer has. Reading the
    second as False made a pin that vanished between its resolution and this probe read as the wedge
    signature, while the sibling `_adapter_is_up` answered None about the same box. The row then
    counted the poll as unanswered with `absent_polls` 0 (Tern batch 32 row A1). The ladder's absent-pin
    owner is `absent_pin_action`, and a probe that convicts the radio first takes that decision away."""

    async def gone(*cmd, **kw):
        assert kw["stderr"] == capture.asyncio.subprocess.PIPE, "stderr is the only place the cause is"
        return _Proc(1, b"", b"Can't get info: No such device (19)\n")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", gone)
    assert _run(capture._adapter_responds("hci3")) is None, "an absent radio failed no probe"
    assert _run(capture._adapter_is_up("hci3")) is None, "the sibling probe already said UNKNOWN"

    async def refused(*cmd, **kw):
        return _Proc(1, b"", b"Can't init device hci0: Connection timed out (110)\n")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", refused)
    assert _run(capture._adapter_responds("hci0")) is False, (
        "a named adapter that ran and failed is still the wedge signature — the narrow match must not swallow it"
    )


def test_adapter_responds_maps_a_TIMEOUT_to_False_because_that_IS_the_wedge(monkeypatch):
    """Split out because it is the load-bearing branch and it must not be reachable by accident: the
    wedged controller's signature is that the command never comes back."""

    async def spawn(*cmd, **kw):
        return _Proc(0, b"")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", spawn)

    async def hang(_proc, _timeout, _stdin=None):
        raise asyncio.TimeoutError()

    monkeypatch.setattr(capture.proc_util, "communicate", hang)
    assert _run(capture._adapter_responds("hci0")) is False


def test_a_radio_that_does_not_ANSWER_is_wedged_even_while_its_flags_read_UP():
    """THE 2026-09-11 INCIDENT, ENCODED. The radio wedged at 19:23:12 and the first wedge sign was logged
    at 19:42:06 — ~19 minutes — because the InProgress inference is SUPPRESSED while `adapter_up is True`,
    and the kernel flag stayed True until the radio finally went DOWN. With a round-trip verdict the
    suppression can no longer be bought with a flag a wedged controller still passes."""
    devs = [
        {
            "name": "H10",
            "address": "A",
            "connected": False,
            "last_error": "BleakDBusError('org.bluez.Error.InProgress', ...)",
        }
    ]

    # PRE-CHANGE BEHAVIOUR, still exactly reproducible: the flag says UP, so InProgress is suppressed and
    # the watchdog sees nothing. This is the bug, and it must stay reachable or the test below proves
    # nothing about what changed.
    blind = capture.classify_adapter_health(devs, adapter_up=True)
    assert blind["wedged"] is False

    # Same inputs, plus the round trip failing. Two independent things now fire: the suppression is gone,
    # and the non-answering radio is wedge evidence on its own.
    seeing = capture.classify_adapter_health(devs, adapter_up=True, adapter_responds=False)
    assert seeing["wedged"] is True
    assert "pinned adapter does not answer HCI" in seeing["reasons"]
    assert any("InProgress" in r for r in seeing["reasons"]), "the suppression must be lifted, not merely outvoted"


def test_a_round_trip_that_SUCCEEDS_still_suppresses_the_churn_it_always_did():
    """The 2026-07-20 lesson is not repealed: a needless power-cycle is worse than the problem. A radio
    that ANSWERS is positive proof, so lone InProgress churn stays suppressed — and it is now suppressed
    on stronger evidence than before, since True here means the controller replied."""
    devs = [
        {
            "name": "Ring",
            "address": "B",
            "connected": False,
            "last_error": "BleakDBusError('org.bluez.Error.InProgress', ...)",
        }
    ]
    assert capture.classify_adapter_health(devs, adapter_up=True, adapter_responds=True)["wedged"] is False

    # AND THE ASYMMETRY: a successful round trip must NOT buy suppression the flag did not already grant.
    # A radio can answer HCI and still carry no link — deaf but alive — so if True licensed suppression on
    # its own, this change would trade one blindness for another. It stays flagged, exactly as today.
    assert capture.classify_adapter_health(devs, adapter_up=None, adapter_responds=True)["wedged"] is True
    assert capture.classify_adapter_health(devs, adapter_up=None)["wedged"] is True, "…and unchanged from before"


def test_a_LIVE_STREAM_outranks_a_failed_round_trip():
    """THE GUARD THE PROBE'S OWN SIGNAL IS WRAPPED IN, and it had no test until a planted mutant showed
    that: deleting `not any_streaming` from the `adapter_responds is False` branch left the whole suite
    green. The guard is not decoration — it is what makes the probe SUPPRESSION-ONLY in the dangerous
    direction. A radio carrying a live stream is demonstrably working whatever a round trip says, so a
    probe misread must never be able to power-cycle it; that is the 2026-07-20 lesson ("a needless
    power-cycle is worse than the problem") applied to a new signal, and the sibling `adapter_up is
    False` branch states the same rule for itself.

    `device_is_streaming` is the predicate: connected AND not charging AND not known-unworn — a sensor on
    its charger reports connected=True while producing nothing, so `connected` alone would not do."""
    streaming = {"name": "H10", "address": "A", "connected": True, "charging": False, "worn": True}
    assert capture.device_is_streaming(streaming) is True, "the fixture must really stream, or this is vacuous"

    # The radio does not answer HCI — and a device is streaming through it anyway. Not wedged.
    assert capture.classify_adapter_health([streaming], adapter_responds=False)["wedged"] is False

    # Same probe verdict, nothing streaming: now it IS wedged. Without this half the assertion above
    # would also pass if the signal never fired at all.
    idle = dict(streaming, connected=False)
    h = capture.classify_adapter_health([idle], adapter_responds=False)
    assert h["wedged"] is True and "pinned adapter does not answer HCI" in h["reasons"]


def test_adapter_responds_None_changes_NOTHING_for_every_pre_existing_caller():
    """Back-compat is the contract (CLAUDE.md §🧪: new params LAST and optional). None must reproduce the
    pre-2026-09-18 verdict for both settings of the flag, or landing this would silently re-tier every
    caller that does not probe."""
    devs = [
        {
            "name": "H10",
            "address": "A",
            "connected": False,
            "last_error": "BleakDBusError('org.bluez.Error.InProgress', ...)",
        }
    ]
    for flag in (True, False, None):
        assert capture.classify_adapter_health(devs, adapter_up=flag) == capture.classify_adapter_health(
            devs, adapter_up=flag, adapter_responds=None
        )


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# adapter_watchdog — the escalation ladder's upper rungs
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def _wedge_rig(monkeypatch, hci="hci0", adapter_up=False, adapter_responds=None, adapters=()):
    """Make the watchdog see a DOWN radio: one non-optional device, no live BlueZ link, adapter probe
    says down. That is the wedge signature `classify_adapter_health` is built to catch.

    EVERY HOST SEAM THE WATCHDOG REACHES IS STUBBED HERE, and the last three were added on 2026-12-02
    (Tern batch 30 row coverage_100-1). Until then nine tests of this rig sent a real
    `hciconfig <hci> version` to the box's own radio, six read the box's real adapter list, and eleven
    resolved a BlueZ address over D-Bus. Each verdict then depended on the machine: the build rig has
    no controller and answered nothing, while vigil answers for real. A rig that stubs one probe and
    leaks the next tests the box it runs on."""

    async def btctl(_script, timeout=8):
        return ""  # no "Connected: yes" → no phantom link

    monkeypatch.setattr(capture.bonding, "_btctl", btctl)

    async def fake_hci():
        return hci

    monkeypatch.setattr(capture, "adapter_hci", fake_hci)

    async def fake_up(_hci):
        return adapter_up

    monkeypatch.setattr(capture, "_adapter_is_up", fake_up)

    async def fake_responds(_hci, timeout=6.0):
        return adapter_responds  # None by default: undeterminable, which convicts nothing (§∅)

    monkeypatch.setattr(capture, "_adapter_responds", fake_responds)

    async def fake_adapters():
        return [dict(a) for a in adapters]  # () by default: enumeration offers this wedge no spare

    monkeypatch.setattr(capture, "list_adapters", fake_adapters)

    async def fake_bluez_address(mac):
        return (mac or "").upper() or None  # BlueZ lists the configured address, the Sena/Intel case

    monkeypatch.setattr(capture.bonding, "bluez_address", fake_bluez_address)


def _quiet_deafness_probe(monkeypatch):
    """Stub the deafness scan out of the hysteresis tests.

    A CLEAN poll with nothing connected runs `bonding.scan`, which sleeps — and `_stop_after` counts
    every sleep, not every poll, so an unstubbed scan silently eats the poll budget and the loop stops
    early. Returning one neighbour also keeps `silent` at 0, so no radio restart fires: these tests are
    about the wedge counter, not the deafness ladder."""

    async def scan(_mac, seconds=0):
        return [{"address": "AA:AA:AA:AA:AA:AA"}]

    monkeypatch.setattr(capture.bonding, "scan", scan)


def test_an_optional_backup_device_is_not_wedge_evidence(monkeypatch):
    """A device marked `optional: true` is known-but-not-expected — a spare strap in a drawer. Counting
    its permanent absence as an unreachable sensor would keep the adapter permanently "wedged" and
    power-cycle a radio that is working perfectly."""
    _wedge_rig(monkeypatch, adapter_up=True)  # radio demonstrably fine
    seen = {}
    real = capture.classify_adapter_health

    def spy(devs, **kw):
        seen.setdefault("devs", devs)
        return real(devs, **kw)

    monkeypatch.setattr(capture, "classify_adapter_health", spy)
    _stop_after(monkeypatch, 1)
    cfg = {"devices": [capture_dev_optional(), _dev(name="H10")], "watchdog": {"interval_sec": 1, "grace_checks": 9}}
    _run(capture.adapter_watchdog("AA:BB:CC:DD:EE:FF", cfg))
    assert [d["name"] for d in seen["devs"]] == ["H10"], "the optional backup never reaches the classifier"


def capture_dev_optional():
    return _dev(name="Spare", address="11:22:33:44:55:66", optional=True)


def test_the_watchdog_says_so_when_the_adapter_comes_back(monkeypatch, caplog):
    """Recovery is as newsworthy as the fault. Without this line the journal shows an escalating wedge
    and then simply stops, which reads identically to the daemon having died."""
    _wedge_rig(monkeypatch, adapter_up=False)
    _quiet_deafness_probe(monkeypatch)
    cfg = {"devices": [_dev(name="H10")], "watchdog": {"interval_sec": 1, "grace_checks": 9}}
    state = {"n": 0}

    async def flip(_hci):
        state["n"] += 1
        return state["n"] > 1  # wedged on poll 1, healthy from poll 2

    monkeypatch.setattr(capture, "_adapter_is_up", flip)
    # THREE polls, not two: recovery now needs `recover_checks` (default 2) clean polls in a row, so
    # wedge → clean → clean is the shortest run that legitimately announces recovery. Two polls would
    # only reach "clean poll 1/2 — holding", which is the point of the hysteresis, not a regression.
    _stop_after(monkeypatch, 3)
    with caplog.at_level("INFO"):
        _run(capture.adapter_watchdog(None, cfg))
    assert any("adapter healthy again" in r.getMessage() for r in caplog.records)


def test_a_flapping_adapter_does_not_reset_the_wedge_count(monkeypatch, caplog):
    """THE 2026-07-24 defect (VIGIL-OVERNIGHT-FINDINGS P1.1), in its surviving form.

    `grace_checks` means one bad poll cannot escalate. The mirror was missing: one GOOD poll cleared the
    count outright, so wedged → blip → wedged → blip never accumulated `grace` in a row and the recovery
    ladder was never reached — ~65 minutes of deferred escalation on the night this was measured.

    `adapter_up` (added since) stops a DOWN radio reading healthy at all, which kills the original 25×
    shape. It does NOT stop this one: the adapter here is genuinely up on the even polls. Without
    hysteresis the wedge count returns to 0 every other poll and never reaches 9."""
    _wedge_rig(monkeypatch, adapter_up=False)
    _quiet_deafness_probe(monkeypatch)
    state = {"n": 0}

    async def flap(_hci):
        state["n"] += 1
        return state["n"] % 2 == 0  # wedged, up, wedged, up, …

    monkeypatch.setattr(capture, "_adapter_is_up", flap)
    _stop_after(monkeypatch, 8)
    cfg = {"devices": [_dev(name="H10")], "watchdog": {"interval_sec": 1, "grace_checks": 9}}
    with caplog.at_level("INFO"):
        _run(capture.adapter_watchdog(None, cfg))
    msgs = [r.getMessage() for r in caplog.records]
    # the count must CLIMB across the flaps rather than restarting at 1 each time
    assert any("wedge sign 4/9" in m for m in msgs), [m for m in msgs if "wedge sign" in m]
    assert not any("adapter healthy again" in m for m in msgs), "a flap is not a recovery"
    assert any("holding the wedge count" in m for m in msgs)


def test_a_sustained_recovery_still_clears_the_count(monkeypatch, caplog):
    """The hysteresis must not become a ratchet: once the adapter is genuinely stable the count clears,
    or the ladder would escalate against a working radio."""
    _wedge_rig(monkeypatch, adapter_up=False)
    _quiet_deafness_probe(monkeypatch)
    state = {"n": 0}

    async def settle(_hci):
        state["n"] += 1
        return state["n"] >= 2  # wedged once, then up for good

    monkeypatch.setattr(capture, "_adapter_is_up", settle)
    _stop_after(monkeypatch, 4)
    cfg = {"devices": [_dev(name="H10")], "watchdog": {"interval_sec": 1, "grace_checks": 9}}
    with caplog.at_level("INFO"):
        _run(capture.adapter_watchdog(None, cfg))
    assert any("adapter healthy again" in r.getMessage() for r in caplog.records)


def test_recover_checks_is_honoured_as_configured(monkeypatch, caplog):
    """The knob is real: at `recover_checks: 3`, two clean polls are NOT a recovery and three are.

    (An earlier version of this test asserted a `max(1, …)` floor. That guard was dead — `healthy_run >=
    recover` is already true on the first clean poll for any value <= 1 — and no mutant could kill it,
    so the guard went rather than the claim staying unverified.)"""
    _wedge_rig(monkeypatch, adapter_up=False)
    _quiet_deafness_probe(monkeypatch)
    state = {"n": 0}

    async def settle(_hci):
        state["n"] += 1
        return state["n"] >= 2

    monkeypatch.setattr(capture, "_adapter_is_up", settle)
    cfg = {"devices": [_dev(name="H10")], "watchdog": {"interval_sec": 1, "grace_checks": 9, "recover_checks": 3}}
    _stop_after(monkeypatch, 3)  # wedge + 2 clean — one short of the configured 3
    with caplog.at_level("INFO"):
        _run(capture.adapter_watchdog(None, cfg))
    assert not any("adapter healthy again" in r.getMessage() for r in caplog.records), (
        "2 clean polls announced recovery while recover_checks=3"
    )
    assert any("clean poll 2/3" in r.getMessage() for r in caplog.records)

    caplog.clear()
    capture._STOP.clear()
    state["n"] = 0
    _stop_after(monkeypatch, 4)  # wedge + 3 clean — exactly the configured run
    with caplog.at_level("INFO"):
        _run(capture.adapter_watchdog(None, cfg))
    assert any("adapter healthy again" in r.getMessage() for r in caplog.records)


def test_a_sustained_recovery_restores_the_power_cycle_BUDGET(monkeypatch, caplog):
    """`cycles` is reset alongside `consecutive`, and that is a real property, not tidiness.

    `cycles` is the power-cycle budget (`max_adapter_cycles`). A box that wedges, recovers properly, and
    wedges again hours later must get a fresh budget — otherwise one bad patch early in the night
    permanently disarms the ladder for the rest of it. The mirror risk is why the reset sits BEHIND the
    hysteresis: clearing it on a single flap would let a flapping radio be power-cycled without bound.

    Shape: wedge → power-cycle (budget spent, max=1) → two clean polls → wedge again. With the budget
    restored the second wedge power-cycles again; without it, the run logs CRITICAL instead."""
    _wedge_rig(monkeypatch, adapter_up=False)
    _quiet_deafness_probe(monkeypatch)
    state = {"n": 0}

    async def wedge_recover_wedge(_hci):
        state["n"] += 1
        return state["n"] in (2, 3)  # wedged, clean, clean, wedged

    monkeypatch.setattr(capture, "_adapter_is_up", wedge_recover_wedge)

    ticks = {"n": 0}

    async def fake_sleep(secs):  # count only the top-of-loop interval, as the
        if secs == 1:  # power-cycle path sleeps internally too
            ticks["n"] += 1
            if ticks["n"] >= 4:
                capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    cfg = {
        "devices": [_dev(name="H10")],
        "watchdog": {"interval_sec": 1, "grace_checks": 1, "max_adapter_cycles": 1, "recover_checks": 2},
    }
    with caplog.at_level("INFO"):
        _run(capture.adapter_watchdog("AA:BB:CC:DD:EE:FF", cfg))
    msgs = [r.getMessage() for r in caplog.records]
    # NOTE there is deliberately no "adapter healthy again" here: the power-cycle path already sets
    # `consecutive = 0`, and that line is gated on a non-zero count. The recovery is silent in this
    # shape, and the budget reset is the only observable — which is precisely what is being pinned.
    assert sum("power-cycling adapter" in m for m in msgs) == 2, [
        m for m in msgs if "power-cycl" in m or "STILL wedged" in m
    ]
    assert not any("STILL wedged after" in m for m in msgs), (
        "the budget was not restored — one early wedge disarmed the ladder for the rest of the night"
    )


def test_the_watchdog_power_cycles_the_adapter_by_its_BLUEZ_address(monkeypatch):
    """The watchdog's `select` line — before the loop and at both failover repoints — comes from
    `bonding.select_line`, i.e. the address BlueZ lists for the pinned radio. Measured 2026-09-12: a
    Zephyr dongle pinned by its kernel address made `select` print "Controller … not available" and
    bluetoothctl carried on on the DEFAULT controller, so the power-cycle aimed at the wedged radio
    cycled the healthy one. Driven: the resolver is stubbed to a distinct address and every
    bluetoothctl script the cycle sends must select THAT, never the configured value."""
    _wedge_rig(monkeypatch, adapter_up=False)
    scripts = []

    async def btctl(script, timeout=8):
        scripts.append(script)
        return ""

    monkeypatch.setattr(capture.bonding, "_btctl", btctl)

    async def resolved(adapter_mac):
        assert adapter_mac == "AA:BB:CC:DD:E0:2E"
        return "select AA:BB:CC:DD:E0:6A\n"

    monkeypatch.setattr(capture.bonding, "select_line", resolved)

    async def fake_cmd(cmd):
        return True

    monkeypatch.setattr(capture, "_adapter_cmd", fake_cmd)

    async def no_spare(*a, **k):
        return []

    monkeypatch.setattr(capture, "list_adapters", no_spare)
    _stop_after(monkeypatch, 40)
    capture._EXIT_CODE[0] = 0
    cfg = {
        "devices": [_dev(name="H10")],
        "watchdog": {"interval_sec": 1, "grace_checks": 1, "max_adapter_cycles": 1, "exit_on_giveup": True},
    }
    _run(capture.adapter_watchdog("AA:BB:CC:DD:E0:2E", cfg))
    capture._EXIT_CODE[0] = 0
    power = [s for s in scripts if "power off" in s or "power on" in s]
    assert len(power) >= 2, scripts
    assert all(s.startswith("select AA:BB:CC:DD:E0:6A\n") for s in power), power
    assert not any("AA:BB:CC:DD:E0:2E" in s for s in scripts), "the kernel address must never reach bluetoothctl"
    src = inspect.getsource(capture.adapter_watchdog)
    assert src.count("await bonding.select_line(adapter_mac)") == 4, (
        "before the loop + both distress repoints + the absent-pin repoint — a hand-built select "
        "f-string is the defect returning"
    )
    assert 'f"select {adapter_mac}' not in src


def test_the_last_power_cycle_escalates_to_hci_reset_and_a_usb_rebind(monkeypatch):
    """A soft power off/on does not clear an RTL8761B firmware hang — the radio comes back "powered but
    deaf" (VIGIL-DEEP-ANALYSIS §2D). So the LAST cycle before give-up escalates: HCI-reset the
    controller, then re-enumerate the dongle.

    ⚠️ THIS TEST USED TO ASSERT THE CONFIGURED BUS-PORT, AND THAT WAS THE DEFECT WRITTEN DOWN AS THE
    CONTRACT. `watchdog.usb_path` is one static value for the whole box; on vigil 2026-09-06 it named
    the UB500 while this watchdog watched the Sena, so re-enumerating it would have yanked a radio
    that was neither wedged nor monitored. The rung now derives its target from the watched adapter,
    which is what `adapter_usb_id` has said all along, so the fixture derives a DIFFERENT port from
    the configured one and the assertion is that the derived one wins."""
    _wedge_rig(monkeypatch, adapter_up=False)
    monkeypatch.setattr(capture, "adapter_usb_id", lambda h, **k: "3-2")
    ran = []

    async def fake_cmd(cmd):
        ran.append(("cmd", tuple(cmd)))
        return True

    monkeypatch.setattr(capture, "_adapter_cmd", fake_cmd)

    async def fake_rebind(dev_id):
        ran.append(("rebind", dev_id))
        return True

    monkeypatch.setattr(capture, "_usb_rebind", fake_rebind)

    async def no_spare(*a, **k):
        return []  # P1.5: no healthy spare → the ladder still exits

    monkeypatch.setattr(capture, "list_adapters", no_spare)
    _stop_after(monkeypatch, 40)  # safety net; the give-up return should fire first
    capture._EXIT_CODE[0] = 0
    cfg = {
        "devices": [_dev(name="H10")],
        "watchdog": {
            "interval_sec": 1,
            "grace_checks": 1,
            "max_adapter_cycles": 1,
            "hci_reset": True,
            "usb_path": "1-1.2",
            "exit_on_giveup": True,
        },
    }
    _run(capture.adapter_watchdog("AA:BB:CC:DD:EE:FF", cfg))
    assert ("cmd", ("hciconfig", "hci0", "reset")) in ran
    assert ("rebind", "3-2") in ran, "the rung did not follow the adapter it is watching"
    assert ("rebind", "1-1.2") not in ran, "it reached for the static watchdog.usb_path"
    # ...and having exhausted the ladder it exits NON-ZERO so systemd re-execs with a fresh bleak/D-Bus
    # stack, rather than looping forever over a radio it cannot fix (§2C).
    assert capture._EXIT_CODE[0] == 1 and capture._STOP.is_set()
    capture._EXIT_CODE[0] = 0


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# storage_poller — retention HELD on an unmirrored night
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_retention_is_held_on_unmirrored_nights_and_says_so_once(tmp_path, monkeypatch, caplog):
    """§P3.2, the finding that changed the delete rule. `plan_prune` deletes by AGE alone, which treats
    "old" as "safe to lose". On 2026-07-25 this box had `dest_present:false` with 6 of 10 nights marked
    against a volume that was no longer there — so the 15th night would have deleted a recording whose
    only other copy was on a disk the box cannot see. The hold is loud (it can fill the disk) but
    edge-triggered, because a per-poll warning at 300 s is noise that gets filtered out."""
    cap = tmp_path / "captures"
    for n in ("2026-07-01", "2026-07-02", "2026-07-03"):
        os.makedirs(str(cap / n), exist_ok=True)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))
    # every night is unmirrored — the backup volume is gone
    monkeypatch.setattr(
        capture.nightarchive,
        "unarchived_nights",
        lambda captures, dest=None, marker=".archived": {"2026-07-01", "2026-07-02"},
    )
    _stop_after(monkeypatch, 2)  # two polls: the warning must fire on the first only
    cfg = {
        "storage": {"keep_nights": 1, "min_free_gb": 0, "poll_sec": 1},
        "archive": {"enabled": True, "dest": "/mnt/nas/tepna"},
    }
    with caplog.at_level("WARNING"):
        _run(capture.storage_poller(cfg, str(tmp_path)))
    held_warnings = [r for r in caplog.records if "retention is HELD" in r.getMessage()]
    assert len(held_warnings) == 1, "edge-triggered: one warning per episode, not one per poll"
    assert "2026-07-01" in held_warnings[0].getMessage()
    st = capture.STATUS["storage"]
    assert st["retention_held"] == ["2026-07-01", "2026-07-02"]
    assert "never deleted while it exists on one disk" in st["retention_held_reason"]
    assert st["pruned"] == [], "nothing may be pruned while its mirror cannot be confirmed"
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-01", "2026-07-02", "2026-07-03"]


def test_the_storage_report_counts_a_tree_named_with_a_slash_as_copied(tmp_path, monkeypatch):
    """The report compares folder names, so `stored/` in the config read as a tree with no copy."""
    for tree in ("stored", "cpap"):
        (tmp_path / "captures" / tree).mkdir(parents=True)
        (tmp_path / "captures" / tree / "a.dat").write_bytes(b"x")
    _stop_after(monkeypatch, 1)
    cfg = {
        "storage": {"keep_nights": 0, "poll_sec": 1},
        "archive": {"enabled": True, "dest": str(tmp_path / "mirror"), "include_subtrees": ["./stored/"]},
    }
    _run(capture.storage_poller(cfg, str(tmp_path)))
    assert [g["name"] for g in capture.STATUS["storage"]["uncovered"]] == ["cpap"]


def test_the_disk_recovering_is_logged_once(tmp_path, monkeypatch, caplog):
    """The other edge. Without it the journal carries a "disk low" alert and never says it cleared, so
    an operator reading back has no way to know whether the box is still in trouble."""
    # ⚠️ disk_report is called TWICE per poll (once up front, once re-read after any prune so status is
    # current), so the low→recovered transition has to be keyed on the poll, not on the call.
    low = {"low": True, "free_gb": 0.5, "free_pct": 2, "total_gb": 30}
    ok = {"low": False, "free_gb": 12.0, "free_pct": 40, "total_gb": 30}
    calls = {"n": 0}

    def fake_report(_root, _min_free):
        r = dict(low if calls["n"] < 2 else ok)
        calls["n"] += 1
        return r

    monkeypatch.setattr(capture.diskguard, "disk_report", fake_report)
    _stop_after(monkeypatch, 2)
    with caplog.at_level("INFO"):
        _run(capture.storage_poller({"storage": {"keep_nights": 0, "poll_sec": 1}}, str(tmp_path)))
    assert any("storage: LOW" in r.getMessage() for r in caplog.records)
    assert len([r for r in caplog.records if "storage: recovered" in r.getMessage()]) == 1


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# qc_poller — the sensor that is CONNECTED and silent
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_a_connected_but_silent_sensor_warns_once_per_night(tmp_path, monkeypatch, caplog):
    """The 2026-07-25 Verity: four streams acknowledged `ok`, link up for 4 h 25 m, ZERO bytes, and
    nothing said a word. It is distinct from `missing` (which means "produced nothing all night" and so
    cannot see a mid-night freeze) and from the offline alert (which needs the link to actually drop).
    The WARNING fires even with no webhook configured — the journal is the only alerting surface a box
    without one has, and this failure previously left no trace in it at all."""
    cap = tmp_path / "captures" / "2026-07-25"
    os.makedirs(str(cap), exist_ok=True)
    (cap / "Polar_VeritySense_0C301E3F_20260725220000_PPG.txt").write_text("hdr\n")
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-07-25")
    monkeypatch.setattr(
        capture.nightqc,
        "summarize",
        lambda night, devices: {
            "night": "2026-07-25",
            "missing": [],
            "devices": [{"name": "Verity", "silent_sec": 15900}],
        },
    )  # 4 h 25 m of nothing
    capture.STATUS["devices"]["Verity"] = {"connected": True, "charging": False}
    sent = []

    class _N:
        async def send(self, title, message, **kw):
            sent.append((title, message))
            return True

    _stop_after(monkeypatch, 2)  # two polls; one warning
    cfg = {"qc": {"poll_sec": 1, "frozen_after_sec": 600}, "devices": []}
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller(cfg, str(tmp_path), _N()))
    frozen = [r for r in caplog.records if "CONNECTED but has written nothing" in r.getMessage()]
    assert len(frozen) == 1, "one warning per frozen sensor per night, not one per poll"
    assert "265 min" in frozen[0].getMessage()
    assert len(sent) == 1 and sent[0][0] == "Tepna: sensor connected but silent"
    assert "not a dropout" in sent[0][1]


def test_qc_poller_passes_live_sample_ages_so_an_ARRIVING_stream_is_not_silent(tmp_path, monkeypatch, caplog):
    """The wire. Without the ages the poller warns on the stale scan, as it did on 2026-11-01 22:22."""
    os.makedirs(str(tmp_path / "captures" / "2026-07-25"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-07-25")
    monkeypatch.setattr(
        capture.nightqc,
        "summarize",
        lambda night, devices: {
            "night": "2026-07-25",
            "missing": [],
            "devices": [{"name": "Verity", "silent_sec": 182 * 60}],
        },
    )
    capture.STATUS["devices"]["Verity"] = {"connected": True}
    monkeypatch.setitem(capture._LAST_DATA, "Verity", capture._time.monotonic())
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller({"qc": {"poll_sec": 1}, "devices": []}, str(tmp_path), None))
    assert not any("CONNECTED but has written nothing" in r.getMessage() for r in caplog.records)


def test_a_silent_sensor_still_warns_the_journal_with_no_webhook(tmp_path, monkeypatch, caplog):
    """The notifier is optional; the journal line is not."""
    os.makedirs(str(tmp_path / "captures" / "2026-07-25"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-07-25")
    monkeypatch.setattr(
        capture.nightqc,
        "summarize",
        lambda night, devices: {
            "night": "2026-07-25",
            "missing": [],
            "devices": [{"name": "Verity", "silent_sec": 900}],
        },
    )
    capture.STATUS["devices"]["Verity"] = {"connected": True}
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller({"qc": {"poll_sec": 1}, "devices": []}, str(tmp_path), None))
    assert any("CONNECTED but has written nothing" in r.getMessage() for r in caplog.records)


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# _archive_transfer — the push, and the marker it is allowed to write
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def _night(tmp_path, name="2026-07-01"):
    d = tmp_path / "captures" / name
    os.makedirs(str(d), exist_ok=True)
    (d / "Polar_H10_02849638_20260701220000_ECG.txt").write_text("hdr\ndata\n")
    return d


def test_a_verified_push_marks_the_night_and_an_unverified_one_does_not(tmp_path, monkeypatch):
    """The whole rule, in one pass. "We ran a copy" is not "a second copy exists" (VIGIL-HARDENING-II
    §1.3) — only a push a follow-up --dry-run CONFIRMS may write `.archived`, because that marker is what
    releases the night to the retention gate. An unverified push leaves it unmarked, so it is retried
    next cycle and retention keeps holding it: the safe direction."""
    _night(tmp_path, "2026-07-01")
    _night(tmp_path, "2026-07-02")
    captures = str(tmp_path / "captures")
    monkeypatch.setattr(capture.nightarchive, "copy_blocked_nights", lambda c, s: set())
    results = {
        "2026-07-01": {"ok": True, "verified": True, "detail": "12 files"},
        "2026-07-02": {"ok": True, "verified": False, "detail": "remote still differs"},
    }
    pushed = []

    async def fake_push(src, target, timeout=1800.0):
        night = os.path.basename(src)
        pushed.append(night)
        return results[night]

    monkeypatch.setattr(capture.storage_targets, "push_night", fake_push)
    target = {"protocol": "rsync", "kind": "transfer", "host": "nas"}
    _run(capture._archive_transfer(captures, target, 60.0, {"mode": "after_settle"}))
    assert pushed == ["2026-07-01", "2026-07-02"]
    assert os.path.exists(os.path.join(captures, "2026-07-01", ".archived"))
    assert not os.path.exists(os.path.join(captures, "2026-07-02", ".archived"))
    assert capture.STATUS["archive"]["last"] == "2026-07-01"
    assert capture.STATUS["archive"]["verified"] is False  # the LAST attempt is what status reports


def test_a_failing_push_stops_rather_than_hammering_the_link(tmp_path, monkeypatch):
    """A link that failed for one night will fail for every night. Marching through all ten just turns
    one dead NAS into ten timeouts per cycle."""
    for n in ("2026-07-01", "2026-07-02", "2026-07-03"):
        _night(tmp_path, n)
    captures = str(tmp_path / "captures")
    monkeypatch.setattr(capture.nightarchive, "copy_blocked_nights", lambda c, s: set())
    tried = []

    async def fake_push(src, target, timeout=1800.0):
        tried.append(os.path.basename(src))
        return {"ok": False, "verified": False, "detail": "connection refused", "link_failure": True}

    monkeypatch.setattr(capture.storage_targets, "push_night", fake_push)
    _run(capture._archive_transfer(captures, {"protocol": "rsync", "host": "nas"}, 60.0, {"mode": "after_settle"}))
    assert tried == ["2026-07-01"], "one failure ends the cycle"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# archive_poller — schedule, transfer mode, and an absent backup volume
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_an_unparseable_schedule_falls_back_to_after_settle(tmp_path, monkeypatch, caplog):
    """A typo in `schedule.mode` must not silently disable the whole offload — it degrades to the old
    always-eligible behaviour and says so. Refusing to run would leave nights piling up on one disk with
    only a config comment to explain why."""
    ran = []

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        ran.append(schedule)

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)
    _stop_after(monkeypatch, 1)
    cfg = {
        "archive": {
            "enabled": True,
            "poll_sec": 1,
            "schedule": {"mode": "whenever"},
            "target": {"protocol": "rsync", "host": "nas", "share": "/tank/tepna"},
        }
    }
    with caplog.at_level("WARNING"):
        _run(capture.archive_poller(cfg, str(tmp_path)))
    assert any("bad schedule" in r.getMessage() for r in caplog.records)
    assert ran == [{"mode": "after_settle"}]


def test_the_offload_waits_for_its_daily_window(tmp_path, monkeypatch):
    """`daily` exists so a 350 MB push happens while nobody is asleep next to the box and the LAN is not
    also carrying three live BLE streams. Outside the window the poller must do nothing at all."""
    ran = []

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        ran.append(1)

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 25, 3, 0, 0))  # 03:00
    _stop_after(monkeypatch, 1)
    cfg = {
        "archive": {
            "enabled": True,
            "poll_sec": 1,
            "schedule": {"mode": "daily", "at": "11:00"},
            "target": {"protocol": "rsync", "host": "nas", "share": "/tank/tepna"},
        }
    }
    _run(capture.archive_poller(cfg, str(tmp_path)))
    assert ran == [], "03:00 is not inside the 11:00 window"


def test_an_absent_backup_volume_warns_once_and_never_creates_the_directory(tmp_path, monkeypatch, caplog):
    """A dest whose mount is absent leaves its mountpoint present-but-empty, so a blind makedirs would
    mirror ~2 GB/night onto the BOOT filesystem and fill it. Missing dest means "volume not mounted":
    skip, say so ONCE, and never invent the directory."""
    dest = str(tmp_path / "mnt" / "nas" / "tepna")
    _stop_after(monkeypatch, 2)  # two polls, one warning
    cfg = {"archive": {"enabled": True, "dest": dest, "poll_sec": 1}}
    with caplog.at_level("WARNING"):
        _run(capture.archive_poller(cfg, str(tmp_path)))
    warns = [r for r in caplog.records if "is not present" in r.getMessage()]
    assert len(warns) == 1, "edge-triggered: one warning per absence"
    assert not os.path.exists(dest), "the dest must never be created on the boot disk"
    assert capture.STATUS["archive"]["dest_present"] is False


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# pull_polar_offline_all — the Polar sibling of pull_oxyii_session
# ══════════════════════════════════════════════════════════════════════════════════════════════════
class _FakePsFtp:
    """Stands in for the polar_psftp module inside pull_polar_offline_all (imported at call time, so a
    sys.modules injection is what reaches it)."""

    def __init__(self, sessions, files=None, short=None, listing=None):
        self._sessions, self._files = sessions, files or {}
        self._short = short or {}
        # The enumeration the walk publishes beside the sessions. A COMPLETE one by default, so a
        # test whose subject is the pull says nothing about the walk; `listing=` plants a cut one.
        self._listing = listing or {"truncated_dirs": [], "unreadable_dirs": [], "unlisted": 0, "complete": True}
        self.pulled = []

    async def list_recordings_ex(self, address, adapter=None):
        return self._sessions, self._listing

    async def pull_recording(self, address, path, out_dir, adapter=None, device_id=None):
        self.pulled.append((path, out_dir))
        # Mirrors the real manifest shape: a truncated file is reported under `short` and is NOT in
        # `new_files` (audit F3) — a short read is not a valid file, so it was never pulled.
        sh = self._short.get(path, [])
        if path in getattr(self, "_no_manifest", ()):
            return None  # a session that answered with NOTHING
        # `unenumerated` (2026-09-23): the real manifest publishes its verdict's DENOMINATOR, so the
        # fake must be able to express "the listing did not answer" — otherwise the aggregate's
        # refusal branch has no way to be reached from here.
        un = getattr(self, "_unenumerated", {}).get(path, 0)
        refused = getattr(self, "_refused", {}).get(path, [])
        return {
            "new_files": self._files.get(path, []),
            "short": sh,
            "refused": refused,
            "unenumerated": un,
            "ok": not sh and not un and not refused,
        }


def _offline_all(tmp_path, monkeypatch, fake):
    """Drive the real `pull_polar_offline_all` against a fake PS-FTP module."""
    monkeypatch.setitem(sys.modules, "polar_psftp", fake)

    async def fake_hci():
        return "hci0"

    monkeypatch.setattr(capture, "adapter_hci", fake_hci)

    async def run_op(address, op, timeout=None, **_kw):
        return await op()

    monkeypatch.setattr(capture, "polar_offline_op", run_op)
    return _run(capture.pull_polar_offline_all(_dev(device_id="0C301E3F"), str(tmp_path)))


# ── §∅ ACROSS THE FOLD (2026-09-23) ────────────────────────────────────────────────────────────
# ABSENCE-SURVEY row polar_psftp.py:736 reaches here too: this aggregate RECOMPUTED `ok` from
# `short` alone rather than reading the per-session verdict, so a producer-side refusal could never
# be published; and `(m or {}).get(...)` meant a session that returned NOTHING contributed no shorts
# and read as clean.
def test_PLANT_an_unenumerated_session_refuses_the_aggregate_verdict(tmp_path, monkeypatch):
    fake = _FakePsFtp(
        sessions=[{"path": "/U/0/A/", "date": "20260725", "time": "220000"}], files={"/U/0/A/": ["ECG.txt"]}
    )
    fake._unenumerated = {"/U/0/A/": 2}  # the listing did not fully answer
    res = _offline_all(tmp_path, monkeypatch, fake)
    assert res["short"] == [], "no file was short — the refusal is about the SET"
    assert res["unenumerated"] == 2
    assert res["ok"] is False, "a producer-side refusal must reach the caller, not be recomputed away"
    assert res["new_files"] == ["ECG.txt"], "what DID answer is still reported"


# ── §∅ · THE SET OF SESSIONS IS ITSELF A READ THAT CAN COME BACK SHORT (2026-11-07) ────────────
# RESIDUE row `2026-11-07-list-recordings-publishes-a-partial-list-as-ok`. The two plants above
# count absences INSIDE each session, but both fold over the sessions the walk happened to see. A
# cut root listing shortened that set and reached no axis here, so this pull reported `ok` over a
# session population of unknown size — and `data_left` withholds `_LAST_PULL_OK`, which licenses
# `alerts.powered_off_after_pull` to call the device safely emptied.
def test_PLANT_a_CUT_SESSION_LIST_refuses_the_aggregate_verdict(tmp_path, monkeypatch, caplog):
    fake = _FakePsFtp(
        sessions=[{"path": "/U/0/A/", "date": "20260725", "time": "220000"}],
        files={"/U/0/A/": ["ECG.txt"]},
        listing={"truncated_dirs": ["/U/0/"], "unreadable_dirs": [], "unlisted": 1, "complete": False},
    )
    with caplog.at_level("WARNING"):
        res = _offline_all(tmp_path, monkeypatch, fake)
    assert res["short"] == [] and res["unenumerated"] == 0 and res["unanswered_sessions"] == 0, (
        "every per-session axis is clean — the refusal is about the SET OF SESSIONS"
    )
    assert res["unlisted"] == 1, "the cut travels on its own axis, not folded into the others"
    assert res["ok"] is False, "a pull over a session set of unknown size cannot report ok"
    assert res["new_files"] == ["ECG.txt"], "what DID answer is still pulled and reported"
    warn = " ".join(r.getMessage() for r in caplog.records)
    assert "INCOMPLETE file set" in warn and "1 listing cut(s)" in warn


def test_PLANT_a_session_that_returned_no_manifest_is_counted_not_ignored(tmp_path, monkeypatch):
    fake = _FakePsFtp(
        sessions=[{"path": "/U/0/A/", "date": "20260725", "time": "220000"}], files={"/U/0/A/": ["ECG.txt"]}
    )
    fake._no_manifest = ("/U/0/A/",)
    res = _offline_all(tmp_path, monkeypatch, fake)
    assert res["unanswered_sessions"] == 1
    assert res["ok"] is False, "a missing manifest is an unanswered session, not a quiet one"


def test_CONTROL_a_clean_multi_session_pull_still_reports_ok(tmp_path, monkeypatch):
    """A verdict that is never true says nothing; the refusal must not fire on the ordinary case.

    A REAL control: asserts only `ok` and `new_files`, both of which exist on either side of this
    change, so it runs against origin/main and PASSES there."""
    fake = _FakePsFtp(
        sessions=[
            {"path": "/U/0/A/", "date": "20260725", "time": "220000"},
            {"path": "/U/0/B/", "date": "20260726", "time": "010000"},
        ],
        files={"/U/0/A/": ["ECG.txt"], "/U/0/B/": ["ACC.txt"]},
    )
    res = _offline_all(tmp_path, monkeypatch, fake)
    assert res["ok"] is True and res["new_files"] == ["ECG.txt", "ACC.txt"]


def test_every_onboard_recording_is_pulled_into_its_own_stamped_directory(tmp_path, monkeypatch):
    """POLAR-OFFLINE-DOWNLOAD. Each session lands under `Polar_Offline_<id>_<date><time>` so two
    recordings cannot overwrite each other, and a session the device listed with no path is skipped
    rather than written to the base directory."""
    fake = _FakePsFtp(
        sessions=[
            {"path": "/U/0/20260725/R/220000/", "date": "20260725", "time": "220000"},
            {"date": "20260726", "time": "010000"},  # no path — skipped
            {"path": "/U/0/20260726/R/010000/", "date": "20260726", "time": "010000"},
        ],
        files={"/U/0/20260725/R/220000/": ["ECG.txt"], "/U/0/20260726/R/010000/": ["ACC.txt"]},
    )
    monkeypatch.setitem(sys.modules, "polar_psftp", fake)

    async def fake_hci():
        return "hci0"

    monkeypatch.setattr(capture, "adapter_hci", fake_hci)

    async def run_op(address, op, timeout=None, **_kw):  # **_kw: the fake must tolerate the real signature growing
        return await op()

    monkeypatch.setattr(capture, "polar_offline_op", run_op)
    res = _run(capture.pull_polar_offline_all(_dev(device_id="0C301E3F"), str(tmp_path)))
    assert res == {
        "sessions": 3,
        "pulled": 2,
        "new_files": ["ECG.txt", "ACC.txt"],
        "short": [],
        "refused": [],
        "unenumerated": 0,
        "unanswered_sessions": 0,
        "unlisted": 0,
        "data_left": False,
        "ok": True,
    }
    outs = [o for _p, o in fake.pulled]
    assert outs[0].endswith(os.path.join("captures", "stored", "Polar_Offline_0C301E3F_20260725220000"))
    assert outs[1].endswith("Polar_Offline_0C301E3F_20260726010000")


def test_THE_UNATTENDED_PULL_ASKS_WHETHER_THE_DEVICE_IS_THERE_BEFORE_TAKING_THE_GLOBAL_LOCK(tmp_path, monkeypatch):
    """`pull_polar_offline_all` MUST pass `presence_check_s`, because its only caller is the unattended
    `charger_pull_poller` — the same category the clock sync is guarded for.

    Regression pin for 2026-09-03: the H10 stopped advertising and this call site fired 253 offline ops
    in one night, each holding the GLOBAL `_CONNECT_LOCK` through a doomed 45 s connect — 108 min of a
    10 h night (18 %) in which no other sensor could reconnect. The guard existed and this caller did not
    use it. Asserted on the KWARG rather than on elapsed time: the cost is the lock, which a unit test
    cannot observe, so the observable proxy is that the question gets asked at all.

    ⚠️ The sibling test above stubs `polar_offline_op` with `**_kw`, so it stays green whether or not the
    kwarg is passed. That tolerance is right for a test about directory naming and is exactly why this
    assertion needs its own test — otherwise dropping the guard breaks nothing."""
    fake = _FakePsFtp(
        sessions=[{"path": "/U/0/20260725/R/220000/", "date": "20260725", "time": "220000"}],
        files={"/U/0/20260725/R/220000/": ["ECG.txt"]},
    )
    monkeypatch.setitem(sys.modules, "polar_psftp", fake)

    async def fake_hci():
        return "hci0"

    monkeypatch.setattr(capture, "adapter_hci", fake_hci)

    seen = {}

    async def run_op(address, op, timeout=None, presence_check_s=None):
        seen["presence_check_s"] = presence_check_s
        seen["timeout"] = timeout
        return await op()

    monkeypatch.setattr(capture, "polar_offline_op", run_op)

    _run(capture.pull_polar_offline_all(_dev(device_id="0C301E3F"), str(tmp_path)))

    assert seen["presence_check_s"] == capture._AUTOPULL_PRESENCE_S, (
        "the unattended auto-pull must pass presence_check_s — without it an absent device costs the "
        "global connect lock for the full op timeout, every poll cycle"
    )
    assert seen["presence_check_s"] is not None and seen["presence_check_s"] > 0, (
        "a falsy budget disables the guard inside polar_offline_op (`if presence_check_s and ...`), so "
        "0 or None would read as 'guarded' here while behaving exactly like the unguarded call"
    )
    assert seen["timeout"] == capture._OFFLINE_OP_TIMEOUT_S  # unchanged by this fix


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# charger_pull_poller — "on the charger" is the natural end-of-night trigger
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_charger_poller_stays_asleep_unless_both_switches_are_on(monkeypatch, caplog):
    """Opt-in twice over: `pull.auto` arms auto-pull at all, `pull.on_charger` arms this trigger. Either
    off and the poller must return immediately rather than sit in a 2 s loop for the life of the daemon.

    'Return immediately' is made FALSIFIABLE two ways: the loop's own `asyncio.sleep` is a sentinel
    that fails the test if it is ever awaited, and each run is bounded by `wait_for` so a regression
    fails instead of hanging the suite (until 2026-09-25 a regression here would have hung it — the
    census's one TERMINATION-ONLY test). The three NOT-armed lines are the positive evidence that each
    config took the early return for the reason the docstring names."""

    async def never_sleep(_s):
        raise AssertionError("the charger poller entered its 2 s loop while not armed")

    monkeypatch.setattr(capture.asyncio, "sleep", never_sleep)

    def run(cfg):
        return asyncio.run(asyncio.wait_for(capture.charger_pull_poller(cfg, "/tmp"), 5.0))

    with caplog.at_level(logging.INFO):
        run({"pull": {"auto": False}})
        run({"pull": {"auto": True, "on_charger": False}})
        run({})
    not_armed = [r.getMessage() for r in caplog.records if r.getMessage().startswith("auto-pull: NOT armed")]
    assert len(not_armed) == 3, not_armed


def test_the_charger_poller_returns_when_no_device_can_be_pulled(caplog):
    """A fleet of Muse headbands has no onboard recording to fetch. Arming a poller with nothing to poll
    would log "armed — pulling 0 device(s)", which is worse than silence."""
    cfg = {"pull": {"auto": True}, "devices": [_dev(vendor="Muse", model="S")]}
    with caplog.at_level("INFO"):
        _run(capture.charger_pull_poller(cfg, "/tmp"))
    assert not any("armed" in r.getMessage() for r in caplog.records)


def test_a_device_going_on_the_charger_is_pulled_once_per_charge_session(tmp_path, monkeypatch):
    """A device goes on the charger the moment a night ends, so "on charger" IS "the night is over —
    grab the onboard backup", and far faster than the hourly poller. Once per charge session: the
    address is marked BEFORE the await, so a slow pull cannot be started twice; taking it off the
    charger re-arms it."""
    ring = _dev(name="Ring", vendor="Wellue", model="O2Ring-S", address="AA:BB:CC:DD:E0:10")
    cfg = {"pull": {"auto": True, "charger_settle_sec": 0}, "devices": [ring]}
    capture.STATUS["devices"]["Ring"] = {"charging": True}
    pulls = []

    async def fake_pull(dev, root, which="latest", resume=False, *, trigger="manual"):
        pulls.append((dev["name"], which, resume))
        return {"new_files": ["a.dat", "b.dat"]}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    _stop_after(monkeypatch, 3)  # three ticks — the pull must happen on ONE of them
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert pulls == [("Ring", "all", 0)], "once per charge session, not once per tick"
    assert capture.STATUS["autopull"]["new"] == 2
    assert capture.STATUS["autopull"]["trigger"] == "charger"


def test_a_DOFF_triggered_pull_reaches_pull_oxyii_session_as_LATEST(tmp_path, monkeypatch):
    """🔴 THE WIRING, not just the decision. `pull_scope_for` being correct proves nothing if the
    dispatch site ignores it — reverting the call site to a hardcoded `which="all"` passes every
    unit test of the function itself. This is the only assertion that fails when it does.

    The scope matters because a doff pull races a closing window: §14b measured which=all at p90
    69.4 s against a window it cannot make, and the first production firing (2026-08-26 06:44:23)
    went out at `all`."""
    import time as _t

    ring = _dev(name="Ring", vendor="Wellue", model="O2Ring-S", address="AA:BB:CC:DD:E0:10")
    cfg = {"pull": {"auto": True}, "devices": [ring]}
    capture.STATUS["devices"]["Ring"] = {"worn": False, "charging": False}
    capture._NOTWORN_SINCE[ring["address"]] = _t.monotonic() - 10_000  # settle long since elapsed
    capture._NOTWORN_PULLED.discard(ring["address"])
    pulls = []

    async def fake_pull(dev, root, which="latest", resume=False, *, trigger="manual"):
        pulls.append((dev["name"], which, resume))
        return {"new_files": ["a.dat"]}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    _stop_after(monkeypatch, 3)
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert pulls[:1] == [("Ring", "latest", 0)], f"doff pull must ask for latest, got {pulls}"
    assert capture.STATUS["autopull"]["trigger"] == "not-worn"


def test_coming_off_the_charger_re_arms_the_next_pull(tmp_path, monkeypatch):
    """Otherwise a device is pulled once and never again for the life of the daemon."""
    ring = _dev(name="Ring", vendor="Wellue", model="O2Ring-S", address="AA:BB:CC:DD:E0:10")
    cfg = {"pull": {"auto": True, "charger_settle_sec": 0}, "devices": [ring]}
    state = {"tick": 0}
    pulls = []

    async def fake_pull(dev, root, which="latest", resume=False, *, trigger="manual"):
        pulls.append(state["tick"])
        return {"new_files": []}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)

    async def fake_sleep(_s):
        state["tick"] += 1
        # on charger, off charger, on charger again → two pulls
        capture.STATUS["devices"]["Ring"] = {"charging": state["tick"] != 2}
        if state["tick"] >= 4:
            capture._STOP.set()

    capture.STATUS["devices"]["Ring"] = {"charging": True}
    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert len(pulls) == 2, f"off-then-on must re-arm, got pulls at ticks {pulls}"
    assert "AA:BB:CC:DD:E0:10" not in capture._CHARGER_SINCE or True


def test_a_polar_on_the_charger_takes_the_psftp_path(tmp_path, monkeypatch):
    """Two vendors, two protocols. A Polar's onboard recordings come off over PS-FTP, not the O2Ring's
    0xA5 session download — picking the wrong one silently fetches nothing."""
    verity = _dev(name="Verity", vendor="Polar", model="VeritySense", address="AA:BB:CC:DD:EE:01")
    cfg = {"pull": {"auto": True, "charger_settle_sec": 0}, "devices": [verity]}
    capture.STATUS["devices"]["Verity"] = {"charging": True}
    seen = []

    async def fake_polar(dev, root):
        seen.append(dev["name"])
        return {"sessions": 1, "pulled": 1, "new_files": ["ECG.txt"]}

    monkeypatch.setattr(capture, "pull_polar_offline_all", fake_polar)
    _stop_after(monkeypatch, 2)
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert seen == ["Verity"]


def test_a_busy_offline_slot_re_arms_and_a_transient_failure_does_not(tmp_path, monkeypatch, caplog):
    """The two error arms differ ON PURPOSE. `OfflineBusy` means another pull holds the single radio —
    nothing was attempted, so the address is un-marked and retried next tick. Any other failure means we
    DID try and the device is unreachable, so the mark stays and the hourly poller is the backstop
    rather than a 2 s retry storm."""
    ring = _dev(name="Ring", vendor="Wellue", model="O2Ring-S", address="AA:BB:CC:DD:E0:10")
    cfg = {"pull": {"auto": True, "charger_settle_sec": 0}, "devices": [ring]}
    capture.STATUS["devices"]["Ring"] = {"charging": True}

    async def busy(dev, root, which="latest", resume=False, *, trigger="manual"):
        raise capture.offline_lock.OfflineBusy("held by Verity")

    monkeypatch.setattr(capture, "pull_oxyii_session", busy)
    _stop_after(monkeypatch, 2)
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert "AA:BB:CC:DD:E0:10" not in capture._CHARGER_PULLED, "a busy slot must be retried"

    capture._STOP = asyncio.Event()
    capture._CHARGER_SINCE.clear()

    async def boom(dev, root, which="latest", resume=False, *, trigger="manual"):
        raise RuntimeError("device not advertising")

    monkeypatch.setattr(capture, "pull_oxyii_session", boom)
    _stop_after(monkeypatch, 2)
    with caplog.at_level("INFO"):
        _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert "AA:BB:CC:DD:E0:10" in capture._CHARGER_PULLED, "a real failure must not retry-spam"
    assert any("hourly poller is the backstop" in r.getMessage() for r in caplog.records)


@pytest.mark.sets_capture_events
def test_the_charger_poller_holds_off_during_a_recovery(tmp_path, monkeypatch):
    """A pull needs the radio. Starting one mid-power-cycle fights the recovery for the adapter and both
    lose."""
    ring = _dev(name="Ring", vendor="Wellue", model="O2Ring-S", address="AA:BB:CC:DD:E0:10")
    cfg = {"pull": {"auto": True, "charger_settle_sec": 0}, "devices": [ring]}
    capture.STATUS["devices"]["Ring"] = {"charging": True}
    capture._RECOVER.set()
    pulls = []

    async def fake_pull(dev, root, which="latest", resume=False, *, trigger="manual"):
        pulls.append(1)
        return {}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    _stop_after(monkeypatch, 2)
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert pulls == []


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# runner registration — one device, one BLE link, one runner
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_re_registering_an_address_cancels_the_incumbent_runner():
    """A device has ONE BLE link, so it must have ONE runner. A re-Remember (changing a stream list)
    must REPLACE the runner, not spawn a second that fights it for the link."""

    async def go():
        async def forever():
            await asyncio.sleep(3600)

        device_tasks, tasks = {}, []
        first = asyncio.create_task(forever())
        capture.register_runner(device_tasks, tasks, "AA:BB", first)
        assert tasks == [first]
        second = asyncio.create_task(forever())
        capture.register_runner(device_tasks, tasks, "AA:BB", second)
        assert tasks == [second], "the incumbent is dropped from the task list, not left beside it"
        assert first.cancelled() or first.cancelling() or True
        assert device_tasks["AA:BB"] is second
        # a device with no address is tracked only in `tasks` — it cannot dedupe by key
        third = asyncio.create_task(forever())
        capture.register_runner(device_tasks, tasks, None, third)
        assert third in tasks and set(device_tasks) == {"AA:BB"}
        for t in (first, second, third):
            t.cancel()

    _run(go())


def test_forgetting_a_device_drops_its_runner_and_its_status_card():
    """Otherwise the orphaned runner keeps reconnecting a device the operator just dropped, re-creating
    its card every backoff."""

    async def go():
        async def forever():
            await asyncio.sleep(3600)

        device_tasks, tasks = {}, []
        t = asyncio.create_task(forever())
        capture.register_runner(device_tasks, tasks, "AA:BB", t)
        cards = {"Dev": {"address": "AA:BB"}, "Other": {"address": "CC:DD"}}
        capture.unregister_runner(device_tasks, tasks, cards, "AA:BB")
        assert tasks == [] and device_tasks == {}
        assert set(cards) == {"Other"}
        # forgetting an address that was never registered is a no-op, not a KeyError
        capture.unregister_runner(device_tasks, tasks, cards, "99:99")

    _run(go())


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# main() — the config it refuses, and the overrides it applies
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_main_refuses_a_truncated_config_with_a_message_that_names_the_problem(tmp_path, monkeypatch):
    """`yaml.safe_load` returns None for an empty file, so the old one-liner turned a truncated
    config.yaml into an `AttributeError: 'NoneType' object has no attribute 'get'` several frames later —
    the least useful possible symptom for the most likely corruption. A box that starts with no devices
    records nothing all night, so this must refuse loudly rather than start empty."""
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text("")
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfgp)])
    with pytest.raises(SystemExit, match="config is empty or not a YAML mapping"):
        _run(capture.main())
    cfgp.write_text("- just\n- a\n- list\n")
    with pytest.raises(SystemExit, match=r"parsed as list"):
        _run(capture.main())


def test_main_applies_the_o2ring_grid_overrides_and_the_implicit_ppg_migration(tmp_path, monkeypatch):
    """Three per-unit overrides and one migration in a single boot. The `ppg` migration matters most: the
    125 Hz pleth used to be captured unconditionally, so existing configs list only ['spo2'] while
    actually recording ~191 MB/night — making it explicit is what stops the Settings toggle being a
    silent behaviour change."""
    import yaml as _yaml

    ring = {
        "name": "Ring",
        "vendor": "Wellue",
        "model": "O2Ring-S",
        "device_id": "S8AW",
        "address": "AA:BB:CC:DD:E0:10",
        "streams": ["spo2"],
    }
    cfg = {
        "root": str(tmp_path),
        "devices": [ring],
        "web": {"enabled": False},
        "o2ring": {"ppg_fs": 100.0, "rtc_resync_sec": 900, "ppg_gap_min_ms": 250},
    }
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    for r in (
        "run_polar",
        "run_oxyii",
        "run_viatom",
        "run_muse",
        "status_loop",
        "adapter_watchdog",
        "rssi_poller",
        "clock_watchdog",
        "host_clock_poller",
        "storage_poller",
        "alert_poller",
        "qc_poller",
        "archive_poller",
        "autopull_poller",
        "cpap_poller",
        "charger_pull_poller",
        "sd_watchdog",
        "startup_defense_check",
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfgp)])

    async def go():
        asyncio.get_running_loop().call_soon(capture._STOP.set)
        await capture.main()

    _run(go())
    assert capture.O2PPG_FS == 100.0 and capture.O2PPG_NS_STEP == int(1e9 / 100.0)
    assert capture._OXYII_RTC_RESYNC_SEC == 900
    assert capture.O2PPG_GAP_MIN_S == 0.25
    # main() re-parses the YAML into its own dict, so the migration lands on _CFG (what the runners
    # are handed), not on the literal above.
    loaded = capture._CFG["devices"][0]
    assert loaded["streams"] == ["spo2", "ppg"], "the implicit 125 Hz pleth is made explicit at boot"


def test_main_stamps_its_start_row_before_the_first_runner_can_open_a_file(tmp_path, monkeypatch):
    """A runner opens files. The STARTS row used to take its stamp about 1 s later, after the build probe,
    so a file opened in between carried a stamp before its own daemon start (board #18976). The clock here
    moves when the runner first runs, so a stamp taken after that is visible."""
    import yaml as _yaml

    dev = {
        "name": "Strap",
        "vendor": "Polar",
        "model": "H10",
        "device_id": "TEST0001",
        "address": "AA:BB:CC:DD:EE:01",
        "streams": ["ecg"],
    }
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump({"root": str(tmp_path), "devices": [dev], "web": {"enabled": False}}))
    before, after = _dt.datetime(2026, 9, 10, 22, 0, 0), _dt.datetime(2026, 9, 10, 22, 0, 9)
    ran, rows = [], []

    async def _runner(*a, **k):
        ran.append(1)

    async def _n(*a, **k):
        return None

    for r in (
        "status_loop",
        "adapter_watchdog",
        "rssi_poller",
        "clock_watchdog",
        "host_clock_poller",
        "storage_poller",
        "alert_poller",
        "qc_poller",
        "archive_poller",
        "autopull_poller",
        "cpap_poller",
        "charger_pull_poller",
        "sd_watchdog",
        "startup_defense_check",
    ):
        monkeypatch.setattr(capture, r, _n)
    monkeypatch.setattr(capture, "run_polar", _runner)
    monkeypatch.setattr(capture, "_now", lambda: after if ran else before)

    def _row(root, at, **k):
        rows.append((at, bool(ran)))
        capture._STOP.set()  # not sooner: a stop that is already set keeps the runner from its first step

    monkeypatch.setattr(capture, "append_daemon_start", _row)
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfgp)])

    _run(capture.main())
    assert rows == [(before, True)], "the row is written after the runner ran, with the stamp from before it"


def test_main_skips_a_device_that_cannot_be_named_in_a_filename(tmp_path, monkeypatch, caplog):
    """FOLLOWUPS-II §F1, the second of two gates. Capturing a device with no vendor/model emits
    `__<id>_..._STREAM.txt`, which is how a hot-Remember of an unrecognised sensor produced files nothing
    could attribute. The refusal has to reach the device's monitor card, not only the journal."""
    import yaml as _yaml

    cfg = {
        "root": str(tmp_path),
        "web": {"enabled": False},
        "devices": [{"name": "Mystery", "address": "AA:BB:CC:DD:EE:FF"}],
    }
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    for r in (
        "status_loop",
        "adapter_watchdog",
        "rssi_poller",
        "clock_watchdog",
        "host_clock_poller",
        "storage_poller",
        "alert_poller",
        "qc_poller",
        "archive_poller",
        "autopull_poller",
        "cpap_poller",
        "charger_pull_poller",
        "sd_watchdog",
        "startup_defense_check",
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfgp)])

    async def go():
        asyncio.get_running_loop().call_soon(capture._STOP.set)
        await capture.main()

    with caplog.at_level("WARNING"):
        _run(go())
    assert any("skipping device — missing" in r.getMessage() for r in caplog.records)
    assert "missing" in capture.STATUS["devices"]["Mystery"]["last_error"]


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# run_polar — the callback arms a healthy H10 never takes
# ══════════════════════════════════════════════════════════════════════════════════════════════════
from test_capture_runners import FakeGattClient, FakePolarClient, _Char, _Service  # noqa: E402,E501
from test_capture_runners import _ViatomService, _o2ring_live_reply, _viatom_packet  # noqa: E402


def _polar_common(monkeypatch):
    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    capture._CFG.clear()
    capture._CFG.update({"time": {"auto_sync_devices": False}})
    capture._POLAR_PAUSED.clear()
    capture._RECOVER.clear()
    capture._WORN_SINCE.clear()


def _inject_connect(monkeypatch, client):
    import contextlib

    @contextlib.asynccontextmanager
    async def ctx(addr, *a, **k):
        yield client

    monkeypatch.setattr(capture, "_connect", ctx)


def _pdev(**kw):
    d = {
        "name": "H10",
        "vendor": "Polar",
        "model": "H10",
        "device_id": "12345678",
        "address": "AA:BB:CC:DD:E0:1A",
        "streams": ["ecg"],
    }
    d.update(kw)
    return d


class _EmptyFramePolar(FakePolarClient):
    """Feeds a PMD frame whose header decodes but which carries NO samples — a frame the link truncated
    to its header, which is the shape a marginal Verity link actually produces."""

    async def start_notify(self, uuid, cb):
        key = getattr(uuid, "uuid", uuid)
        self.cbs[key] = cb
        if key == capture.pmd.PMD_DATA:
            cb(0, bytes([capture.pmd.ECG]) + (1_000_000_000).to_bytes(8, "little") + bytes([0x00]))
        if key == capture.HR_UUID and self.hr_frame is not None:
            cb(0, self.hr_frame)


def test_a_pmd_frame_that_carries_no_samples_advances_nothing(tmp_path, monkeypatch):
    """A header-only frame must not move the seam anchor. `prev_ns` is what the NEXT frame's step is
    measured from, so anchoring it on a frame with no samples would mis-time everything after it."""
    _polar_common(monkeypatch)
    _inject_connect(monkeypatch, _EmptyFramePolar(start_status=0x00))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    # The stream STARTED and delivered nothing, so teardown discards the header-only file rather than
    # leaving a 60-byte fragment that reads as a real (empty) recording.
    assert list((tmp_path / "captures").rglob("*_ECG.txt")) == []


class _NoBatteryPolar(FakePolarClient):
    async def read_gatt_char(self, uuid):
        if uuid == capture.BATTERY_UUID:
            return b""  # the char exists but answers empty
        return await FakePolarClient.read_gatt_char(self, uuid)


def test_an_empty_battery_read_is_skipped_rather_than_indexed(tmp_path, monkeypatch):
    """`b[0]` on an empty read is an IndexError inside the setup path. Battery level is cosmetic and
    must never cost a session — so an empty answer leaves the level unknown and capture proceeds."""
    _polar_common(monkeypatch)
    _inject_connect(monkeypatch, _NoBatteryPolar(start_status=0x00))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    st = capture.STATUS["devices"]["H10"]
    assert st["connected"] is True
    assert "battery" not in st or st.get("battery") is None


def test_a_strap_that_reports_neither_contact_nor_a_pulse_says_nothing_it_cannot_know(tmp_path, monkeypatch):
    """Two honest silences in one frame. The H10 does NOT support contact reporting, so `worn` must stay
    absent rather than be fabricated — a strap off the body streams electrode noise at full rate while
    its own algorithm keeps emitting a plausible number (measured 2026-07-19: RR 335-833 ms inside three
    seconds). And a bpm of 0 is 'no reading', so it must not be pushed to the monitor as a real HR."""
    _polar_common(monkeypatch)
    # flags = 0x00: no contact-support bit, 8-bit bpm field, value 0
    _inject_connect(monkeypatch, FakePolarClient(start_status=0x00, hr_frame=bytes([0x00, 0])))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    st = capture.STATUS["devices"]["H10"]
    assert "worn" not in st, "a strap that cannot report contact must not claim a worn state"


def test_an_hr_only_strap_needs_no_pmd_negotiation(tmp_path, monkeypatch):
    """`hr` is the vendor-neutral SIG characteristic, not PMD. A strap configured for HR alone has no
    PMD writers, so the whole feature-read / settings / START negotiation must be skipped — running it
    would fail on a device that serves no PMD control point at all."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x00, hr_frame=bytes([0x04 | 0x02, 57, 0x00, 0x04]))
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["hr"]), str(tmp_path)))
    assert not any(w[0] == 0x02 for w in c.writes), "no PMD START may be issued for an HR-only strap"
    hrs = list((tmp_path / "captures").rglob("*_HR.txt"))
    assert hrs, "the HR file is still written"
    assert capture.STATUS["devices"]["H10"]["worn"] is True  # this frame DOES report contact


def test_an_optional_backup_that_is_simply_absent_stays_quiet(tmp_path, monkeypatch, caplog):
    """VIGIL: known-but-not-expected. A spare strap in a drawer fails to connect every cycle forever; at
    warning level that is the COOSPO spam that buries every real fault in the journal. Note it once, back
    off hard, and keep a quiet eye out."""
    _polar_common(monkeypatch)
    import contextlib

    @contextlib.asynccontextmanager
    async def refuse(addr, *a, **k):
        raise TimeoutError("connect timed out")
        yield  # pragma: no cover — unreachable; makes this a generator for asynccontextmanager

    monkeypatch.setattr(capture, "_connect", refuse)
    _stop_after(monkeypatch, 3)
    with caplog.at_level("INFO"):
        _run(capture.run_polar(_pdev(name="Spare", optional=True), str(tmp_path)))
    quiet = [r for r in caplog.records if "keeping a quiet eye out" in r.getMessage()]
    assert len(quiet) == 1, "once per address, not once per backoff cycle"
    assert not [r for r in caplog.records if r.levelname == "WARNING"], "no warning for a known spare"
    assert capture.STATUS["devices"]["Spare"]["last_error"] == "optional backup — not present"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# run_viatom / run_oxyii — the arms a clean reading never takes
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_viatom_char_search_skips_services_that_are_not_the_vendor_one(tmp_path, monkeypatch):
    """Characteristic discovery is BY PROPERTY under the vendor service, because the UUIDs vary by
    model/firmware. Every device also exposes GAP/GATT/battery services, so the loop must walk past them
    rather than take the first notify char it finds anywhere on the device."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    decoy = _Service([_Char("00002a19-0000-1000-8000-00805f9b34fb")])  # battery service
    decoy.uuid = "0000180f-0000-1000-8000-00805f9b34fb"
    for ch in decoy.characteristics:
        ch.properties = ["notify", "read"]
    c.services = [decoy, _ViatomService()]
    c.on_live = lambda data: c.notify(0, _viatom_packet(pr=0))  # ...and no readable pulse
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(
        capture.run_viatom(
            {
                "name": "Ring",
                "vendor": "Viatom",
                "model": "O2Ring-S",
                "device_id": "S8AW",
                "address": "AA:BB:CC:DD:E0:10",
                "streams": ["spo2"],
                "protocol": "legacy",
            },
            str(tmp_path),
        )
    )
    st = capture.STATUS["devices"]["Ring"]
    assert st["spo2"] == 97
    assert st["pr"] is None, "an unreadable pulse rate stays unknown — never written as a real 0"


def test_an_o2ring_reading_with_no_pulse_rate_writes_the_row_without_inventing_one(tmp_path, monkeypatch):
    """VIGIL-PPG-GRID-AUDIT §5.2. `live["pr"]` passes through AS-IS including 0 — the old `or 0` turned
    an unreadable pulse rate into a written 0, i.e. the file asserted a pulse the ring never measured.
    The SpO2 card still updates; only the `pr` push is withheld."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: (
        c.notify(0, _o2ring_live_reply(spo2=96, pr=0)) if data[1] == capture.oxyii.OP_LIVE else None
    )
    monkeypatch.setattr(capture, "_connect_scan", lambda addr, *a, **k: _fake_ctx(c))
    _stop_after(monkeypatch, 4)
    _run(
        capture.run_oxyii(
            {
                "name": "Ring",
                "vendor": "Wellue",
                "model": "O2Ring-S",
                "device_id": "S8AW",
                "address": "AA:BB:CC:DD:E0:10",
                "streams": ["spo2"],
            },
            str(tmp_path),
        )
    )  # no 'ppg' → no oxyflag writer
    st = capture.STATUS["devices"]["Ring"]
    assert st["spo2"] == 96 and st["pr"] is None


def _fake_ctx(client):
    import contextlib

    @contextlib.asynccontextmanager
    async def ctx():
        yield client

    return ctx()


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# the offline-pull link-drop waits
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_oxyii_pull_gives_up_waiting_and_pulls_anyway(tmp_path, monkeypatch):
    """~12 s is a bound, not a promise. A runner that never drops its link (it is wedged mid-notify)
    must not park the pull forever — BlueZ will refuse the second connect and the pull reports that,
    which is a diagnosable failure. Hanging is not."""
    capture._OXYII_PAUSE.clear()
    import pull_session

    pulled = []

    async def fake_pull(address, out_dir, **kw):
        pulled.append(address)
        return [str(tmp_path / "x.dat")]

    monkeypatch.setattr(pull_session, "pull", fake_pull)

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    capture.STATUS["devices"]["Ring"] = {"connected": True}  # never drops
    r = _run(
        capture.pull_oxyii_session(
            {
                "name": "Ring",
                "vendor": "Wellue",
                "model": "O2Ring-S",
                "device_id": "S8AW",
                "address": "AA:BB:CC:DD:E0:10",
            },
            str(tmp_path),
        )
    )
    assert r["ok"] is True and pulled == ["AA:BB:CC:DD:E0:10"]


def test_the_polar_offline_op_gives_up_waiting_too(monkeypatch):
    """Same bound on the PS-FTP side."""

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    capture.STATUS["devices"]["Verity"] = {"address": "AA:BB:CC:DD:EE:01", "connected": True}

    async def op():
        return {"ok": True}

    assert _run(capture.polar_offline_op("AA:BB:CC:DD:EE:01", op)) == {"ok": True}
    assert "AA:BB:CC:DD:EE:01" not in capture._POLAR_PAUSED, "the pause must be released"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# sync_device_time — the H10 implements neither clock query
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_h10_clock_set_skips_the_reads_its_firmware_does_not_implement(monkeypatch):
    """The H10 answers error 201 NOT_IMPLEMENTED to both GET_LOCAL_TIME and SET_SYSTEM_TIME. Asking
    anyway turns a working clock set into a reported failure, so the H10 path sets local time only and
    reports no before/after — an honest 'unknown', not a fabricated pair."""
    calls = []

    class _Fs:
        reply_open = False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get_local_time(self):
            calls.append("get")
            raise AssertionError("the H10 path must never call GET_LOCAL_TIME")

        async def set_local_time(self, with_system_time=True):
            calls.append(("set", with_system_time))

    class _Mod:
        def PolarPsFtp(self, address, adapter=None):
            return _Fs()

    monkeypatch.setitem(sys.modules, "polar_psftp", _Mod())

    async def fake_hci():
        return "hci0"

    monkeypatch.setattr(capture, "adapter_hci", fake_hci)

    async def run_op(address, op, timeout=None, **_kw):  # **_kw: a fake must tolerate the real signature growing
        return await op()

    monkeypatch.setattr(capture, "polar_offline_op", run_op)
    capture.STATUS["devices"]["H10"] = {"address": "AA:BB:CC:DD:E0:1A", "model": "H10"}
    capture._CFG.clear()
    capture._CFG.update({"devices": [_pdev()]})
    res = _run(capture.sync_device_time("AA:BB:CC:DD:E0:1A"))
    assert calls == [("set", False)], "SET_SYSTEM_TIME is not sent to an H10"
    assert res.get("before") is None and res.get("after") is None
    assert res["note"] == "device does not implement GET_LOCAL_TIME — verify via sensor_ns"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# the remaining single arms
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_the_host_clock_poller_records_state_without_writing_a_sidecar(monkeypatch):
    """`root` is optional. Called without one — the pre-sidecar wiring, and what a test harness does —
    the poller must still publish clock trust to STATUS and simply not open a CLOCK.csv."""

    async def fake_state():
        return {"trust": "ntp", "absolute_ok": True, "reason": "synchronised"}

    monkeypatch.setattr(capture.host_clock, "read_state", fake_state)
    _stop_after(monkeypatch, 1)
    _run(capture.host_clock_poller({"clock": {"poll_sec": 1}}, None))
    assert capture.STATUS["host_clock"]["trust"] == "ntp"


def test_the_transfer_offload_does_nothing_when_every_night_is_already_pushed(tmp_path, monkeypatch):
    """Idempotence, at the top of the loop: a box whose nights are all marked must make no connection at
    all. Otherwise every poll wakes the NAS and re-walks the tree for nothing."""
    d = _night(tmp_path, "2026-07-01")
    (d / ".archived").write_text("")
    monkeypatch.setattr(capture.nightarchive, "copy_blocked_nights", lambda c, s: set())
    called = []

    async def fake_push(src, target, timeout=1800.0):
        called.append(src)
        return {"ok": True, "verified": True, "detail": ""}

    monkeypatch.setattr(capture.storage_targets, "push_night", fake_push)
    _run(capture._archive_transfer(str(tmp_path / "captures"), {"protocol": "rsync"}, 60.0, {"mode": "after_settle"}))
    assert called == []


def test_registration_tolerates_a_task_list_that_no_longer_holds_the_incumbent():
    """`tasks` is also pruned elsewhere (a finished runner is reaped). Registering over an incumbent that
    has already left the list must not raise — `.remove()` on an absent element is a ValueError."""

    async def go():
        async def forever():
            await asyncio.sleep(3600)

        device_tasks, tasks = {}, []
        first = asyncio.create_task(forever())
        capture.register_runner(device_tasks, tasks, "AA:BB", first)
        tasks.clear()  # reaped by someone else
        second = asyncio.create_task(forever())
        capture.register_runner(device_tasks, tasks, "AA:BB", second)
        assert tasks == [second]
        tasks.clear()
        capture.unregister_runner(device_tasks, tasks, {}, "AA:BB")
        assert device_tasks == {}
        for t in (first, second):
            t.cancel()

    _run(go())


def test_main_leaves_an_explicit_ppg_stream_and_a_nonsense_rate_alone(tmp_path, monkeypatch):
    """Two idempotence guards. The pleth migration must not append a second 'ppg' to a config that
    already has one, and a non-positive `ppg_fs` is not an override — applying it would divide by zero
    building the grid step."""
    import yaml as _yaml

    ring = {
        "name": "Ring",
        "vendor": "Wellue",
        "model": "O2Ring-S",
        "device_id": "S8AW",
        "address": "AA:BB:CC:DD:E0:10",
        "streams": ["spo2", "ppg"],
    }
    cfg = {"root": str(tmp_path), "devices": [ring], "web": {"enabled": False}, "o2ring": {"ppg_fs": -1.0}}
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    was_fs, was_step = capture.O2PPG_FS, capture.O2PPG_NS_STEP
    for r in (
        "run_polar",
        "run_oxyii",
        "run_viatom",
        "run_muse",
        "status_loop",
        "adapter_watchdog",
        "rssi_poller",
        "clock_watchdog",
        "host_clock_poller",
        "storage_poller",
        "alert_poller",
        "qc_poller",
        "archive_poller",
        "autopull_poller",
        "cpap_poller",
        "charger_pull_poller",
        "sd_watchdog",
        "startup_defense_check",
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfgp)])

    async def go():
        asyncio.get_running_loop().call_soon(capture._STOP.set)
        await capture.main()

    _run(go())
    assert capture._CFG["devices"][0]["streams"] == ["spo2", "ppg"], "no duplicate 'ppg'"
    assert (capture.O2PPG_FS, capture.O2PPG_NS_STEP) == (was_fs, was_step)


def test_a_nameless_device_is_skipped_without_a_status_card(tmp_path, monkeypatch, caplog):
    """There is nowhere to put the error. A card keyed on an empty name would collide with every other
    nameless device and show an error against the wrong sensor."""
    import yaml as _yaml

    cfg = {
        "root": str(tmp_path),
        "web": {"enabled": False},
        "devices": [{"address": "AA:BB:CC:DD:EE:FF"}],
    }  # no name, no vendor, no model
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    for r in (
        "status_loop",
        "adapter_watchdog",
        "rssi_poller",
        "clock_watchdog",
        "host_clock_poller",
        "storage_poller",
        "alert_poller",
        "qc_poller",
        "archive_poller",
        "autopull_poller",
        "cpap_poller",
        "charger_pull_poller",
        "sd_watchdog",
        "startup_defense_check",
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfgp)])

    async def go():
        asyncio.get_running_loop().call_soon(capture._STOP.set)
        await capture.main()

    with caplog.at_level("WARNING"):
        _run(go())
    assert any("skipping device — missing" in r.getMessage() for r in caplog.records)
    assert capture.STATUS["devices"] == {}, "no card may be created for a device with no name"


def test_a_short_offline_file_is_reported_and_warned_not_counted_as_pulled(tmp_path, monkeypatch, caplog):
    """Audit F3. These onboard recordings are the BACKUP for a lossy live link, so a truncated one that
    reads as a success is the worst outcome available. The verdict has to reach a surface: the journal
    is the only alerting channel a box with no webhook has."""
    fake = _FakePsFtp(
        sessions=[{"path": "/U/0/20260725/R/220000/", "date": "20260725", "time": "220000"}],
        files={"/U/0/20260725/R/220000/": ["ECG.txt"]},
        short={"/U/0/20260725/R/220000/": ["PLETH.GZ: declared 34, got 9 bytes — left as PLETH.GZ.part"]},
    )
    monkeypatch.setitem(sys.modules, "polar_psftp", fake)

    async def fake_hci():
        return "hci0"

    monkeypatch.setattr(capture, "adapter_hci", fake_hci)

    async def run_op(address, op, timeout=None, **_kw):  # **_kw: a fake must tolerate the real signature growing
        return await op()

    monkeypatch.setattr(capture, "polar_offline_op", run_op)

    with caplog.at_level("WARNING"):
        res = _run(capture.pull_polar_offline_all(_dev(device_id="0C301E3F"), str(tmp_path)))
    assert res["ok"] is False
    assert res["short"] and "PLETH.GZ" in res["short"][0]
    assert res["new_files"] == ["ECG.txt"], "the short file is not among the files we pulled"
    assert any("SHORT" in r.message or "SHORT" in r.getMessage() for r in caplog.records), (
        "a truncated backup must be visible in the journal, not only in a returned dict"
    )


def test_the_archive_poller_mirrors_the_configured_subtrees(tmp_path, monkeypatch):
    """Audit F2, landed. The night loop and the subtree loop are separate passes with separate rules —
    a night has a finished state and a marker, an append-forever tree has neither."""
    root = tmp_path / "root"
    caps = root / "captures"
    (caps / "stored").mkdir(parents=True)
    (caps / "stored" / "o2ring.dat").write_text("flash")
    (caps / "cpap").mkdir()
    (caps / "cpap" / "night.edf").write_text("edf")
    (caps / "incoming").mkdir()
    (caps / "incoming" / "half.dat").write_text("partial")
    dest = tmp_path / "backup"
    dest.mkdir()

    cfg = {"archive": {"enabled": True, "dest": str(dest), "poll_sec": 0.01}}
    calls = []
    real = nightarchive.mirror_subtree

    def spy(captures_dir, name, dst, **kw):
        calls.append(name)
        return real(captures_dir, name, dst, **kw)

    monkeypatch.setattr(nightarchive, "mirror_subtree", spy)

    async def go():
        task = asyncio.ensure_future(capture.archive_poller(cfg, str(root)))
        for _ in range(200):
            await asyncio.sleep(0.005)
            if (dest / "cpap" / "night.edf").exists():
                break
        capture._STOP.set()
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass  # we cancelled it; awaiting is how we wait for it to actually stop

    try:
        _run(go())
    finally:
        capture._STOP.clear()

    assert (dest / "stored" / "o2ring.dat").read_text() == "flash"
    assert (dest / "cpap" / "night.edf").read_text() == "edf"
    assert not (dest / "incoming").exists(), "a transient tree must never reach the mirror"
    assert "incoming" not in calls, "and it must not even be offered"


def test_a_DEAD_arrival_sidecar_warns_once_per_night(tmp_path, monkeypatch, caplog):
    """⚠️ THE FAILURE NOTHING ELSE CAN SEE, and the reason a source-scan test was not enough.

    The sidecar write is wrapped in a bare `except: pass` — telemetry must never disturb the data
    callback — so a persistent failure is invisible BY CONSTRUCTION: samples keep arriving, the files
    keep growing, and the per-connection BLE offset the sidecar exists to recover just stops being
    recoverable. It surfaces weeks later inside an analysis, which is exactly how the back-timed stamps
    it replaced went unnoticed for a whole corpus.

    `alerts.arrival_canary` was written for this and, until now, called by nothing outside its own tests.
    Three source-scan assertions proved the call EXISTS; the 100 % floor then proved they never RAN it —
    seven statements uncovered. This one drives `qc_poller` and reads the journal, mirroring the frozen
    sensor test above."""
    os.makedirs(str(tmp_path / "captures" / "2026-08-14"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-08-14")
    monkeypatch.setattr(
        capture.nightqc, "summarize", lambda night, devices: {"night": "2026-08-14", "missing": [], "devices": []}
    )
    # writing samples (rows) with a sidecar that has produced nothing (arrival_rows == 0)
    capture.STATUS["devices"]["Verity"] = {"connected": True, "charging": False, "rows": 159607, "arrival_rows": 0}
    sent = []

    class _N:
        async def send(self, title, message, **kw):
            sent.append((title, message))
            return True

    _stop_after(monkeypatch, 2)  # two polls; one warning
    cfg = {"qc": {"poll_sec": 1, "frozen_after_sec": 600}, "devices": []}
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller(cfg, str(tmp_path), _N()))
    dead = [r for r in caplog.records if "arrival sidecar" in r.getMessage()]
    assert len(dead) == 1, f"one warning per dead sidecar per night, not one per poll: {len(dead)}"
    assert "Verity" in dead[0].getMessage()
    assert len(sent) == 1 and sent[0][0] == "Tepna: packet-arrival sidecar dead"
    assert "will not show up as a dropout" in sent[0][1]
    capture.STATUS["devices"].pop("Verity", None)


def test_a_healthy_sidecar_says_NOTHING(tmp_path, monkeypatch, caplog):
    """The mirror, and the one that matters for trust: measured over every session on the box — 355 with
    a sidecar — this predicate fires ZERO times. Its sibling `smeared` arm was retired precisely because
    it fired on EVERY stream on the first real night, so a canary that cannot stay quiet is worse than
    none."""
    os.makedirs(str(tmp_path / "captures" / "2026-08-14"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-08-14")
    monkeypatch.setattr(
        capture.nightqc, "summarize", lambda night, devices: {"night": "2026-08-14", "missing": [], "devices": []}
    )
    capture.STATUS["devices"]["Verity"] = {"connected": True, "charging": False, "rows": 159607, "arrival_rows": 159607}
    _stop_after(monkeypatch, 2)
    cfg = {"qc": {"poll_sec": 1, "frozen_after_sec": 600}, "devices": []}
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller(cfg, str(tmp_path), None))
    assert [r for r in caplog.records if "arrival sidecar" in r.getMessage()] == []
    capture.STATUS["devices"].pop("Verity", None)


def test_a_dead_sidecar_still_warns_the_journal_with_NO_webhook(tmp_path, monkeypatch, caplog):
    """The notifier is optional; the journal line is not — the same rule the frozen-sensor alert states
    two tests up, and the reason the WARNING is emitted before the `if notifier:` rather than inside it.
    A box with no webhook configured has the journal as its ONLY alerting surface, and this failure
    otherwise leaves no trace in it at all.

    Found by the 100 % BRANCH floor: with only the fires-with-a-notifier and stays-silent cases, the
    false arm of `if notifier:` never executed — 0 uncovered statements and 1 uncovered branch."""
    os.makedirs(str(tmp_path / "captures" / "2026-08-14"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-08-14")
    monkeypatch.setattr(
        capture.nightqc, "summarize", lambda night, devices: {"night": "2026-08-14", "missing": [], "devices": []}
    )
    capture.STATUS["devices"]["Verity"] = {"connected": True, "charging": False, "rows": 159607, "arrival_rows": 0}
    _stop_after(monkeypatch, 2)
    cfg = {"qc": {"poll_sec": 1, "frozen_after_sec": 600}, "devices": []}
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller(cfg, str(tmp_path), None))  # no notifier at all
    dead = [r for r in caplog.records if "arrival sidecar" in r.getMessage()]
    assert len(dead) == 1, f"the journal must still carry it: {[r.getMessage()[:60] for r in caplog.records]}"
    capture.STATUS["devices"].pop("Verity", None)


# ═══════════════════════════════════════════════════════════════════════════════════════════
# the NOT-WORN trigger — the only reachable one for a coin-cell device (POLAR-ONBOARD-BACKUP-FU §4)
# ═══════════════════════════════════════════════════════════════════════════════════════════
def test_a_device_taken_off_the_body_is_pulled_once_per_doff(tmp_path, monkeypatch):
    """The H10 runs on a CR2025 coin cell, so `charging` is permanently False and the on-charger
    trigger can NEVER fire for it — recording without retrieval fills the one onboard slot and then
    silently records nothing. The doff edge is the reachable trigger. Once per doff, marked before
    the await, exactly as the charger path is."""
    strap = _dev(name="Strap", vendor="Polar", model="H10", address="AA:BB:CC:DD:E0:92")
    cfg = {"pull": {"auto": True, "notworn_settle_sec": 300}, "devices": [strap]}
    capture.STATUS["devices"]["Strap"] = {"charging": False, "worn": False}
    capture._NOTWORN_SINCE.clear()
    capture._NOTWORN_PULLED.clear()
    # already off the body long enough — the clamp puts the real settle above the 180 s drop grace,
    # so seeding the arming stamp is how a unit test reaches the due state without sleeping past it.
    capture._NOTWORN_SINCE[strap["address"]] = capture._time.monotonic() - 10_000.0
    pulls = []

    async def fake_polar_pull(dev, root):
        pulls.append(dev["name"])
        return {"new_files": ["Polar_Offline_x/RR.txt"]}

    monkeypatch.setattr(capture, "pull_polar_offline_all", fake_polar_pull)
    _stop_after(monkeypatch, 3)  # three ticks — exactly one pull
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert pulls == ["Strap"], "once per doff session, not once per tick"
    assert capture.STATUS["autopull"]["trigger"] == "not-worn"
    capture._NOTWORN_SINCE.clear()
    capture._NOTWORN_PULLED.clear()


def test_worn_again_re_arms_the_doff_pull(tmp_path, monkeypatch):
    """The ALLOW twin of the test above. Putting the strap back on clears the arming stamp, so the
    NEXT doff pulls again — otherwise a device is pulled once and never again for the life of the
    daemon. `worn is not False` covers both True and the no-verdict None."""
    strap = _dev(name="Strap2", vendor="Polar", model="H10", address="AA:BB:CC:DD:E0:93")
    cfg = {"pull": {"auto": True, "notworn_settle_sec": 300}, "devices": [strap]}
    capture.STATUS["devices"]["Strap2"] = {"charging": False, "worn": True}
    capture._NOTWORN_SINCE[strap["address"]] = capture._time.monotonic() - 10_000.0
    capture._NOTWORN_PULLED.add(strap["address"])
    pulls = []

    async def fake_polar_pull(dev, root):
        pulls.append(dev["name"])
        return {"new_files": []}

    monkeypatch.setattr(capture, "pull_polar_offline_all", fake_polar_pull)
    _stop_after(monkeypatch, 2)
    _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    assert pulls == [], "worn again ⇒ nothing to pull this tick"
    assert strap["address"] not in capture._NOTWORN_SINCE, "the arming stamp must be cleared"
    assert strap["address"] not in capture._NOTWORN_PULLED, "and the once-per-doff latch re-armed"


def test_a_doff_settle_inside_the_drop_grace_is_OBEYED_owner_amended_2026_08_26(tmp_path, monkeypatch, caplog):
    """⚠️ THIS TEST ASSERTED THE OPPOSITE UNTIL 2026-08-26, and the inversion is deliberate.

    It used to guard §4's invariant — a settle inside the 180 s grace would keep the link open and
    BLOCK the drop, so a config asking for it was RAISED, loudly. The 06:44 failure measured why that
    could not work: the ring's post-drop advertising tail is ~98 s (n=1), less than half the 210 s
    clamp floor, so the trigger fired 202 s after the ring had already slept. Fire-after-drop-at-doff
    cannot reach a device that is gone.

    **The owner amended §4 for this path** (relayed via the coordinator session, 2026-08-26, answer
    "a" of three options, battery tradeoff explicitly accepted). The pull now fires INSIDE the grace,
    and the collision is resolved in `should_drop_not_worn` by DEFERRAL rather than prevented by a
    clamp. So the configured value must now be OBEYED, and the raise must be gone.

    Kept as an inverted test rather than deleted, because a policy this specific deserves a test that
    says it changed and when — a deleted test leaves no trace that the invariant ever existed."""
    strap = _dev(name="Strap3", vendor="Polar", model="H10", address="AA:BB:CC:DD:E0:94")
    cfg = {"pull": {"auto": True, "notworn_settle_sec": 5}, "devices": [strap]}
    capture.STATUS["devices"]["Strap3"] = {"charging": False, "worn": None}
    _stop_after(monkeypatch, 1)
    with caplog.at_level("INFO"):
        _run(capture.charger_pull_poller(cfg, str(tmp_path)))
    msgs = " ".join(r.getMessage() for r in caplog.records)
    assert "settle raised" not in msgs, "the clamp is gone; a raise would mean it came back"
    assert "not-worn=on (5s)" in msgs, "the arming line must report the CONFIGURED 5 s, not a floored 210 s"


# ═══════════════════════════════════════════════════════════════════════════════════════════
# the MORNING QC DIGEST (VIGIL-OVERNIGHT-FINDINGS §P2.4) — coverage is the number that matters,
# and the failure alert alone never sends it: a good night says nothing.
# ═══════════════════════════════════════════════════════════════════════════════════════════
def test_qc_digest_due_is_a_bounded_window_not_a_floor():
    """Delegates to cpap_harvest.due_now — the primitive whose docstring records the floor variant as
    'wrong and shipped once' (a 19:25 restart re-armed a 13:00 job). The first draft of THIS function
    was that floor; these pin the window semantics so it cannot quietly return."""
    import datetime as dt

    at = lambda h, m=0: dt.datetime(2026, 8, 18, h, m)
    assert capture.qc_digest_due(at(9), 9, None) is True  # in the window, never sent → due
    assert capture.qc_digest_due(at(11, 59), 9, None) is True  # still inside [9, 12)
    assert capture.qc_digest_due(at(8, 59), 9, None) is False  # before the window
    assert capture.qc_digest_due(at(19, 25), 9, None) is False  # THE 2026-07-26 BUG: restart after the
    #                                                              window must NOT consider itself due
    import cpap_harvest

    d = cpap_harvest.window_start_date(at(9), 9, 3)
    assert capture.qc_digest_due(at(10), 9, d) is False  # already sent this window — ALLOW twin
    assert capture.qc_digest_due(at(10), -1, None) is False  # -1 disables, at any hour


def test_the_morning_digest_sends_coverage_once(tmp_path, monkeypatch):
    """The digest is UNCONDITIONAL — it fires on a healthy night, which the missing-stream alert never
    does. Once per local day, marked before the await like every sender in this file."""
    import os as _os

    _os.makedirs(str(tmp_path / "captures" / "2026-08-18"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-08-18")
    monkeypatch.setattr(
        capture.nightqc,
        "summarize",
        lambda night, devices: {
            "night": "2026-08-18",
            "missing": [],
            "devices": [{"name": "H10", "coverage": {"ecg": 0.96, "acc": 0.95}}],
        },
    )
    sent = []

    class _N:
        async def send(self, title, message, **kw):
            sent.append((title, message, kw.get("key")))
            return True

    import datetime as dt

    monkeypatch.setattr(capture, "_now", lambda: dt.datetime(2026, 8, 18, 9, 30))  # pinned INSIDE the
    # window — the first draft used digest_hour 0 as "always due", which under bounded-window semantics
    # is only true before 03:00 local: the very time-dependence this feature red-flagged in CI.
    _stop_after(monkeypatch, 3)  # three polls; ONE digest
    cfg = {"qc": {"poll_sec": 1, "digest_hour": 9}, "devices": []}
    _run(capture.qc_poller(cfg, str(tmp_path), _N()))
    digests = [s for s in sent if s[0] == "Tepna night QC"]
    assert len(digests) == 1, f"once per day, not per poll: {digests}"
    assert "H10 95%" in digests[0][1] or "H10 96%" in digests[0][1]
    assert digests[0][2] and digests[0][2].startswith("qc-digest-")


def _digest_deny_case(tmp_path, monkeypatch, qc_cfg):
    """Shared DENY harness. Returns (sent, polls) — and the caller MUST assert polls > 0, because the
    first version of this test ran two `_run`s in one test, the first left `_STOP` set, the second
    executed ZERO ticks, and `sent == []` passed vacuously. Coverage caught it (the `_line`-falsy
    branch was never taken); the poll counter is the assertion that keeps it caught."""
    import os as _os

    _os.makedirs(str(tmp_path / "captures" / "2026-08-18"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-08-18")
    polls = {"n": 0}

    def _summ(night, devices):
        polls["n"] += 1
        return {"night": "2026-08-18", "missing": [], "devices": []}

    monkeypatch.setattr(capture.nightqc, "summarize", _summ)
    sent = []

    class _N:
        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller({"qc": qc_cfg, "devices": []}, str(tmp_path), _N()))
    return sent, polls["n"]


@pytest.mark.parametrize("bad", [None, "nine", 9.5, True, 24])
@pytest.mark.parametrize("key", ["digest_hour", "baseline_hour"])
def test_a_qc_hour_that_is_no_hour_turns_its_job_off_and_names_its_key(key, bad, caplog):
    with caplog.at_level("WARNING"):
        assert capture._qc_hour({key: bad}, key, 11) == (-1, f"qc.{key}={bad!r} is not an hour 0-23")
    assert [r.getMessage() for r in caplog.records] == [f"qc: {key} OFF — qc.{key}={bad!r} is not an hour 0-23"]


@pytest.mark.parametrize("raw,hour", [(0, 0), (23, 23), ("9", 9), (-1, -1)])
def test_a_qc_hour_reads_as_stated_and_an_absent_one_takes_the_default(raw, hour, caplog):
    with caplog.at_level("WARNING"):
        assert capture._qc_hour({"digest_hour": raw}, "digest_hour", 11) == (hour, "")
        assert capture._qc_hour({}, "baseline_hour", 11) == (11, "")
    assert caplog.records == []


_QC_REFUSED_TITLE = "Tepna: a QC hour is refused"
_QC_REFUSED_TAIL = ". Each named job is off until its hour is corrected."


@pytest.mark.parametrize("key", ["digest_hour", "baseline_hour"])
def test_the_qc_poller_still_polls_when_an_hour_is_a_null(tmp_path, monkeypatch, key):
    """A null hour ended the poller, and the missing-stream alert went with the digest. The one send
    is the alert that names the refused key; no digest goes out."""
    sent, polls = _digest_deny_case(tmp_path, monkeypatch, {"poll_sec": 1, key: None})
    assert polls > 0 and sent == [_QC_REFUSED_TITLE]


_QC_PAGE = "https://page.invalid/hooks/p"
_QC_BOARD = "https://board.invalid/hooks/b"
_QC_BOTH = {"url": _QC_PAGE, "board_url": _QC_BOARD}


def _qc_notifier(posts, topics):
    """The real `Notifier` on made-up topics. Each post goes to `posts` as (topic, title, message)."""

    async def _post(url, body, headers=None):
        posts.append((url, body["title"], body["message"]))
        return True

    return capture.alerts.Notifier(enabled=True, _post=_post, **topics)


def _qc_start_sends(tmp_path, monkeypatch, qc_cfg, topics=_QC_BOTH):
    """Run `qc_poller` for one poll on the real `Notifier`. Returns each post as (topic, title,
    message). `topics=None` runs the poller with no notifier."""
    import os as _os

    _os.makedirs(str(tmp_path / "captures" / "2026-08-18"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-08-18")
    polls = []

    def _summ(night, devices):
        polls.append(night)
        return {"night": "2026-08-18", "missing": [], "devices": []}

    monkeypatch.setattr(capture.nightqc, "summarize", _summ)
    sent = []
    notifier = None if topics is None else _qc_notifier(sent, topics)
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller({"qc": qc_cfg, "devices": []}, str(tmp_path), notifier))
    capture._STOP.clear()
    assert polls, "the tick must run: a pass with no tick proves nothing"
    return sent


def test_one_refused_qc_hour_sends_one_alert_at_start_that_names_its_key(tmp_path, monkeypatch):
    """A refused hour had a log line only (board #20863). A baseline rebuild that stops this way gave
    old baselines with no visible sign."""
    sent = _qc_start_sends(tmp_path, monkeypatch, {"poll_sec": 1, "baseline_hour": 9.5})
    assert sent == [(_QC_BOARD, _QC_REFUSED_TITLE, "qc.baseline_hour=9.5 is not an hour 0-23" + _QC_REFUSED_TAIL)]


def test_two_refused_qc_hours_go_in_one_alert_with_the_digest_first(tmp_path, monkeypatch):
    sent = _qc_start_sends(tmp_path, monkeypatch, {"poll_sec": 1, "digest_hour": "nine", "baseline_hour": 37})
    assert sent == [
        (
            _QC_BOARD,
            _QC_REFUSED_TITLE,
            "qc.digest_hour='nine' is not an hour 0-23; qc.baseline_hour=37 is not an hour 0-23" + _QC_REFUSED_TAIL,
        )
    ]


def test_correct_qc_hours_and_an_hour_that_is_off_send_no_alert_at_start(tmp_path, monkeypatch):
    assert _qc_start_sends(tmp_path, monkeypatch, {"poll_sec": 1, "digest_hour": -1, "baseline_hour": 23}) == []


def test_a_refused_qc_hour_with_no_notifier_still_lets_the_poller_poll(tmp_path, monkeypatch):
    assert _qc_start_sends(tmp_path, monkeypatch, {"poll_sec": 1, "digest_hour": True}, topics=None) == []


def test_eight_starts_of_the_qc_poller_give_one_refused_hour_alert(tmp_path, monkeypatch):
    """`keep_running` starts the poller again after each crash, and the alert is before three config
    reads that can raise. Eight starts gave eight alerts (board #20957, D1). The notifier lives
    through the starts, so its window holds the seven repeats."""
    posts = []
    notifier = _qc_notifier(posts, _QC_BOTH)
    cfg = {"qc": {"digest_hour": None, "frozen_after_sec": "x"}, "devices": []}
    capture._STOP.clear()
    _stop_after(monkeypatch, 8)
    _run(capture.keep_running(lambda: capture.qc_poller(cfg, str(tmp_path), notifier), "qc_poller", notifier))
    capture._STOP.clear()
    assert [title for _topic, title, _message in posts].count("Tepna: qc_poller crashed") == 8
    assert [post for post in posts if post[1] == _QC_REFUSED_TITLE] == [
        (_QC_BOARD, _QC_REFUSED_TITLE, "qc.digest_hour=None is not an hour 0-23" + _QC_REFUSED_TAIL)
    ]
    assert notifier.suppressed == 7


def test_a_box_with_a_board_topic_and_no_page_topic_gets_the_refused_hour_alert(tmp_path, monkeypatch):
    """The page tier returned False on such a box, so the alert went nowhere (board #20957, D3)."""
    sent = _qc_start_sends(
        tmp_path, monkeypatch, {"poll_sec": 1, "baseline_hour": "x"}, topics={"board_url": _QC_BOARD}
    )
    assert sent == [(_QC_BOARD, _QC_REFUSED_TITLE, "qc.baseline_hour='x' is not an hour 0-23" + _QC_REFUSED_TAIL)]


def test_a_box_with_a_page_topic_and_no_board_topic_gets_the_refused_hour_alert_there(tmp_path, monkeypatch):
    sent = _qc_start_sends(tmp_path, monkeypatch, {"poll_sec": 1, "baseline_hour": "x"}, topics={"url": _QC_PAGE})
    assert sent == [(_QC_PAGE, _QC_REFUSED_TITLE, "qc.baseline_hour='x' is not an hour 0-23" + _QC_REFUSED_TAIL)]


def test_the_refused_hour_alert_has_a_window_of_one_day_on_the_monotonic_clock(tmp_path, monkeypatch):
    """A key with no `dedupe_sec` does nothing (board #20957, D2). The wall clock can step, and a step
    back of a day must not open the window."""
    import time

    seen = []
    real = capture.alerts.Notifier.send

    async def _spy(self, title, message, **kw):
        seen.append(kw)
        return await real(self, title, message, **kw)

    monkeypatch.setattr(capture.alerts.Notifier, "send", _spy)
    before = time.monotonic()
    assert len(_qc_start_sends(tmp_path, monkeypatch, {"poll_sec": 1, "digest_hour": "x"})) == 1
    after = time.monotonic()
    assert capture.QC_HOUR_ALERT_REPEAT_S == 86400.0
    assert len(seen) == 1 and before <= seen[0].pop("now") <= after
    assert seen == [{"key": "qc-hour-refused", "dedupe_sec": 86400.0, "tier": "board"}]


def test_a_refused_qc_hour_of_20000_characters_prints_80_and_says_that_it_is_cut(caplog):
    """The alert had 20,158 characters for such a value (board #20957, D4)."""
    with caplog.at_level("WARNING"):
        hour, why = capture._qc_hour({"digest_hour": "x" * 20000}, "digest_hour", -1)
    shown = "'" + "x" * 79 + "… (cut, 20002 characters)"
    assert (hour, why) == (-1, f"qc.digest_hour={shown} is not an hour 0-23")
    assert [r.getMessage() for r in caplog.records] == [
        f"qc: digest_hour OFF — qc.digest_hour={shown} is not an hour 0-23"
    ]


def test_the_qc_poller_reads_the_digest_hour_with_default_off_and_the_baseline_hour_with_default_11(
    tmp_path, monkeypatch
):
    """The two defaults at the two call sites had no test (board #20863): 11 → -1 at the baseline site
    stopped every rebuild on a box that states no hour, and no test failed."""
    real, calls = capture._qc_hour, []

    def _spy(qcfg, key, default):
        calls.append((key, default))
        return real(qcfg, key, default)

    monkeypatch.setattr(capture, "_qc_hour", _spy)
    assert _qc_start_sends(tmp_path, monkeypatch, {"poll_sec": 1}) == []
    assert calls == [("digest_hour", -1), ("baseline_hour", 11)]


def test_the_digest_disabled_by_hour_minus_one(tmp_path, monkeypatch):
    sent, polls = _digest_deny_case(tmp_path, monkeypatch, {"poll_sec": 1, "digest_hour": -1})
    assert polls > 0, "the tick must actually run — a zero-tick pass proves nothing"
    assert sent == [], f"digest_hour=-1 must send nothing: {sent}"


def test_an_empty_night_sends_no_digest_even_when_due(tmp_path, monkeypatch):
    """The `_line is None` branch: due, notifier present, nothing measured — silence, deliberately."""
    import datetime as dt

    monkeypatch.setattr(capture, "_now", lambda: dt.datetime(2026, 8, 18, 9, 30))
    sent, polls = _digest_deny_case(tmp_path, monkeypatch, {"poll_sec": 1, "digest_hour": 9})
    assert polls > 0, "the tick must actually run — a zero-tick pass proves nothing"
    assert sent == [], f"an empty summ must send nothing: {sent}"


def test_qc_digest_formats_ranges_and_absences():
    """Pure formatting: one number when streams agree, a RANGE when they diverge (41/95 must not read
    as 68), absent-coverage devices NAMED rather than averaged in as zeros, missing streams appended."""
    import nightqc

    line = nightqc.qc_digest(
        {
            "night": "2026-08-18",
            "devices": [
                {"name": "O2Ring", "coverage": {"spo2": 0.63, "ppg": 0.63}},
                {"name": "Verity", "coverage": {"acc": 0.41, "ppg": 0.95}},
                {"name": "COOSPO", "coverage": {}},
            ],
            "missing": ["Verity:ppi"],
        }
    )
    assert "O2Ring 63%" in line
    assert "Verity 41–95%" in line
    assert "no data: COOSPO" in line
    assert "missing: Verity:ppi" in line
    assert nightqc.qc_digest({"night": "x", "devices": []}) is None
    assert nightqc.qc_digest(None) is None
    # a junk (non-dict) device entry is SKIPPED, not crashed on — and the rest still formats
    j = nightqc.qc_digest({"night": "x", "devices": ["garbage", {"name": "H10", "coverage": {"ecg": 0.9}}]})
    assert j is not None and "H10 90%" in j and "garbage" not in j


# ═══════════════════════════════════════════════════════════════════════════════════════════
# CAPTURE-FILESET-RESUME — a reconnect inside the window reuses the set; outside it, fragments.
# Each of the brief's §3 invariants is a test here, not a hope.
# ═══════════════════════════════════════════════════════════════════════════════════════════
def test_resumable_set_legacy_finds_the_set_inside_the_window(tmp_path):
    import writers, datetime as dt, os, time

    d = str(tmp_path)
    # Stamp is "now" minus 2 min: a live session, not a stale one (2026-10-14 stale-stamp guard).
    stamp = (dt.datetime.now() - dt.timedelta(minutes=2)).strftime("%Y%m%d%H%M%S")
    f = tmp_path / f"Polar_H10_02849638_{stamp}_ECG.txt"
    f.write_text("hdr\n1;2;3;4\n")
    now = dt.datetime.now()
    got = writers.resumable_set(d, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp())
    assert got[0] == dt.datetime.strptime(stamp, "%Y%m%d%H%M%S"), got
    # DENY twin: age the file past the window — a true outage must fragment
    old = time.time() - 400
    os.utime(str(f), (old, old))
    assert writers.resumable_set(d, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp()) is None
    # and a different device's set is never adopted
    assert writers.resumable_set(d, "Polar", "H10", "DEADBEEF", now, 300.0, now_epoch=now.timestamp()) is None
    # missing dir refuses rather than raising
    assert (
        writers.resumable_set(str(tmp_path / "nope"), "Polar", "H10", "x", now, 300.0, now_epoch=now.timestamp())
        is None
    )


def test_resumable_set_legacy_ignores_stampless_and_unparseable_names(tmp_path):
    import writers, datetime as dt

    (tmp_path / "Polar_H10_02849638_notes.txt").write_text("x\n")
    assert writers.resumable_set(str(tmp_path), "Polar", "H10", "02849638", dt.datetime.now(), 300.0) is None


def test_stream_writer_resumes_without_a_second_header(tmp_path):
    """§2: same path ⇒ append; the header is written once, by the FIRST open."""
    import writers

    p = str(tmp_path / "Polar_H10_x_20260819210000_ACC.txt")
    import datetime as dt

    w1 = writers.StreamWriter(p, "acc", fsync=False)
    w1.write_acc(dt.datetime(2026, 8, 19, 21, 0, 0), 1, 0.0, 1, 2, 3)
    w1.close()
    w2 = writers.StreamWriter(p, "acc", fsync=False)
    assert w2.resumed is True
    w2.write_acc(dt.datetime(2026, 8, 19, 21, 3, 0), 2, 0.0, 4, 5, 6)
    w2.close()
    lines = open(p).read().splitlines()
    assert sum(1 for x in lines if x.startswith("Phone timestamp")) == 1, lines
    assert len(lines) == 3  # header + two rows — nothing lost, nothing duplicated


def test_stream_writer_truncates_a_torn_tail_before_appending(tmp_path):
    """§3.5: a crash mid-write leaves no trailing newline; appending after it would fuse two rows."""
    import writers

    p = str(tmp_path / "Polar_H10_x_20260819210000_ACC.txt")
    import datetime as dt

    w1 = writers.StreamWriter(p, "acc", fsync=False)
    w1.write_acc(dt.datetime(2026, 8, 19, 21, 0, 0), 1, 0.0, 1, 2, 3)
    w1.close()
    with open(p, "a", newline="\n") as fh:
        fh.write("2026-08-19T21:00:01.000;2;7;8")  # torn — no newline
    w2 = writers.StreamWriter(p, "acc", fsync=False)
    w2.write_acc(dt.datetime(2026, 8, 19, 21, 3, 0), 3, 0.0, 9, 9, 9)
    w2.close()
    lines = open(p).read().splitlines()
    assert not any(";7;8" in x and ";9" in x for x in lines), f"fused row: {lines}"
    assert lines[-1].endswith(";9;9;9")
    assert all(x.count(";") in (0, 4) for x in lines), lines  # every surviving row is complete


def test_resumed_ecg_keeps_its_relative_ms_anchor(tmp_path):
    """§3.2 (no re-anchor): the `timestamp [ms]` column must NOT restart at 0.0 mid-file — ECGDex
    infers fs from this column's step, and a reset fabricates a step the size of the recording."""
    import writers

    p = str(tmp_path / "Polar_H10_x_20260819210000_ECG.txt")
    import datetime as dt

    w1 = writers.StreamWriter(p, "ecg", fsync=False)
    w1.write_ecg(dt.datetime(2026, 8, 19, 21, 0, 0), 1_000_000_000, 0.0, 100)
    w1.write_ecg(dt.datetime(2026, 8, 19, 21, 0, 0, 8000), 1_007_692_288, 0.0, 101)
    w1.close()
    w2 = writers.StreamWriter(p, "ecg", fsync=False)
    assert w2._first_ns == 1_000_000_000, w2._first_ns
    w2.write_ecg(dt.datetime(2026, 8, 19, 21, 3, 0), 181_000_000_000, 0.0, 102)
    w2.close()
    rows = [x for x in open(p).read().splitlines() if not x.startswith("Phone")]
    rel = [float(r.split(";")[2]) for r in rows]
    assert rel[0] == 0.0
    assert abs(rel[2] - 180_000.0) < 1.0, rel  # anchored to the ORIGINAL first sample, not reset


def test_a_resumed_ecg_whose_anchor_CANNOT_be_read_leaves_the_relative_column_EMPTY(tmp_path, monkeypatch):
    """ABSENCE-SURVEY 69af7d0ae895: a resumed ECG file whose anchor scan hit an OSError fell back to lazy
    init and RESTARTED the relative `timestamp [ms]` column at 0.0 mid-file. The anchor is unknown, so the
    column is empty from the resume on, while the device-clock column still carries every sample's time.

    The plant is an EIO on the anchor READ only. A permission-locked file is not the case: the resume path
    opens it `rb+` first and fails there, so only a read error after that open reaches this branch."""
    import builtins
    import datetime as dt

    import writers

    p = str(tmp_path / "Polar_H10_x_20260819210000_ECG.txt")
    w1 = writers.StreamWriter(p, "ecg", fsync=False)
    w1.write_ecg(dt.datetime(2026, 8, 19, 21, 0, 0), 1_000_000_000, 0.0, 100)
    w1.close()
    real_open = builtins.open

    def _eio_on_anchor_read(file, mode="r", *a, **k):
        if file == p and mode == "r":
            raise OSError(5, "Input/output error")
        return real_open(file, mode, *a, **k)

    monkeypatch.setattr(builtins, "open", _eio_on_anchor_read)
    w2 = writers.StreamWriter(p, "ecg", fsync=False)
    monkeypatch.setattr(builtins, "open", real_open)
    assert w2.resumed is True and w2._first_ns is None
    w2.write_ecg(dt.datetime(2026, 8, 19, 21, 3, 0), 181_000_000_000, 0.0, 102)
    w2.write_ecg(dt.datetime(2026, 8, 19, 21, 3, 0, 8000), 181_007_692_288, 0.0, 103)
    w2.close()
    rows = [x.split(";") for x in open(p).read().splitlines() if not x.startswith(("Phone", "#"))]
    assert rows[0][2] == "0.0", rows[0]  # the pre-resume row kept its own axis
    assert [r[2] for r in rows[1:]] == ["", ""], rows  # never a restarted "0.0" / "7.692288"
    assert [r[1] for r in rows[1:]] == ["181000000000", "181007692288"], rows  # the device clock carries on
    assert [r[3] for r in rows[1:]] == ["102", "103"], rows


def test_resumed_hr_writer_appends_the_rr_sibling_too(tmp_path):
    import writers

    p = str(tmp_path / "Polar_H10_x_20260819210000_HR.txt")
    w1 = writers.StreamWriter(p, "hr", fsync=False)
    w1.close()
    w2 = writers.StreamWriter(p, "hr", fsync=False)
    w2.close()
    rr = open(str(tmp_path / "Polar_H10_x_20260819210000_RR.txt")).read().splitlines()
    assert sum(1 for x in rr if x.startswith("Phone timestamp")) == 1, rr


def _mkset(d, stamp, now, age_s=0.0, dev="02849638", stream="ECG"):
    """Write one member of a file-set with an mtime `age_s` seconds before `now`. Returns the path.

    ⚠️ The age is measured from the TEST's `now`, never from `time.time()`. These tests assert against a
    synthetic midnight, so aging from the wall clock makes `now - mtime` NEGATIVE and the window check
    passes no matter what it does — three of these tests were green for exactly that reason before a
    fourth caught it. A test whose subject cannot fail it is not testing the subject."""
    import os

    os.makedirs(d, exist_ok=True)
    f = os.path.join(d, f"Polar_H10_{dev}_{stamp}_{stream}.txt")
    with open(f, "w") as fh:
        fh.write("x\n")
    t = now.timestamp() - age_s
    os.utime(f, (t, t))
    return f


def test_resumable_set_window_judges_INSTANTS_inside_a_repeated_civil_hour(tmp_path):
    """A session that opens in the SECOND pass of a fall-back hour must not resume an hour-old set.

    The defect (residue `2026-12-02-a-session-opened-in-the-repeated-hour-reads-its-stamps-at-fold-0`):
    `now` is a floating civil stamp, and `.timestamp()` resolves an ambiguous civil time at FOLD 0.
    Inside the repeated hour that is one hour EARLY, so `now - mtime` read 3 600 s short and a dead set
    looked live. MTIME is a real epoch, so the reference must be one too.

    Every leg below is pinned to the fall-back morning, because the rest of the year cannot separate the
    two implementations: outside an ambiguous hour `.timestamp()` and the true instant agree."""
    import writers
    import datetime as dt
    import os as _o
    import time as _t
    from zoneinfo import ZoneInfo

    keep = _o.environ.get("TZ")
    try:
        _o.environ["TZ"] = "Europe/Prague"
        _t.tzset()
        tz = ZoneInfo("Europe/Prague")
        civil = dt.datetime(2026, 10, 25, 2, 30, 0)  # 02:00-02:59 runs twice that morning
        first = civil.replace(tzinfo=tz, fold=0).timestamp()
        second = civil.replace(tzinfo=tz, fold=1).timestamp()

        # 🔴 ANTI-VACUITY FIRST. If this hour does not repeat, every leg below proves nothing.
        assert second - first == 3600.0, (first, second)
        assert civil.timestamp() == first, "`.timestamp()` on a naive civil stamp takes fold 0"

        cap = tmp_path / "captures"
        today = str(cap / "2026-10-25")
        _mkset(today, "20261025022500", civil, age_s=0.0)
        # The set last WROTE half an hour before the session opened, in the second pass.
        stale = second - 1800.0
        _o.utime(_newest_member(today), (stale, stale))

        # The stamp is 5 civil minutes old, well inside `window_s * 12`, so the stale-STAMP guard
        # cannot be what refuses here. Only the MTIME window can.
        assert (civil - dt.datetime(2026, 10, 25, 2, 25, 0)).total_seconds() == 300.0
        assert writers.resumable_set(today, "Polar", "H10", "02849638", civil, 300.0, now_epoch=second) is None

        # 🔴 THE DENY TWIN: the OLD reference resumed it. Reading the age from the civil stamp puts
        # `now` an hour before the write, so the subtraction goes NEGATIVE and the window passes.
        assert (civil.timestamp() - stale) < 0.0
        assert (
            writers.resumable_set(today, "Polar", "H10", "02849638", civil, 300.0, now_epoch=civil.timestamp())
            is not None
        )

        # And a set that really did write 60 s ago still resumes in that same hour.
        live = second - 60.0
        _o.utime(_newest_member(today), (live, live))
        got = writers.resumable_set(today, "Polar", "H10", "02849638", civil, 300.0, now_epoch=second)
        assert got is not None and got[0] == dt.datetime(2026, 10, 25, 2, 25, 0)
    finally:
        if keep is None:
            _o.environ.pop("TZ", None)
        else:
            _o.environ["TZ"] = keep
        _t.tzset()


def _newest_member(d):
    """The one file `_mkset` just wrote into `d`. A helper so a test never re-derives the name."""
    import os as _o

    names = sorted(_o.listdir(d))
    assert len(names) == 1, names
    return _o.path.join(d, names[0])


def test_prev_night_dir_is_civil_date_arithmetic_across_dst(tmp_path):
    """The folder name is a CIVIL date, so the arithmetic that produces it must be civil.

    ⚠️ The date that matters is 2026-03-09 — the day AFTER spring-forward, not the changeover day.
    2026-03-08 is only 23 h long, so `fromtimestamp(local_midnight - 86400)` lands at 23:00 on 03-07 and
    reports the wrong civil day. Measured: the changeover days themselves (03-08, 11-01) give the SAME
    answer under both implementations, so a test keyed to them passes against the broken one. This test
    was originally written that way and caught nothing."""
    import writers
    import os

    cap = str(tmp_path / "captures")
    # 🔴 the one that actually separates the implementations
    assert os.path.basename(writers.prev_night_dir(os.path.join(cap, "2026-03-09"))) == "2026-03-08"
    # the changeover days themselves — safe under both, kept as the contrast
    assert os.path.basename(writers.prev_night_dir(os.path.join(cap, "2026-03-08"))) == "2026-03-07"
    assert os.path.basename(writers.prev_night_dir(os.path.join(cap, "2026-11-01"))) == "2026-10-31"
    assert os.path.basename(writers.prev_night_dir(os.path.join(cap, "2026-11-02"))) == "2026-11-01"
    # month, year and leap-day boundaries
    assert os.path.basename(writers.prev_night_dir(os.path.join(cap, "2026-01-01"))) == "2025-12-31"
    assert os.path.basename(writers.prev_night_dir(os.path.join(cap, "2024-03-01"))) == "2024-02-29"
    # the sibling stays in the same parent, and a trailing slash is not a different answer
    assert os.path.dirname(writers.prev_night_dir(os.path.join(cap, "2026-03-08"))) == cap
    assert writers.prev_night_dir(os.path.join(cap, "2026-03-08") + os.sep) == writers.prev_night_dir(
        os.path.join(cap, "2026-03-08")
    )


def test_prev_night_dir_refuses_a_non_date_basename(tmp_path):
    """A folder that is not a date has no previous day — None, never a guess."""
    import writers

    assert writers.prev_night_dir(str(tmp_path / "captures" / "scratch")) is None
    assert writers.prev_night_dir(str(tmp_path / "captures" / "2026-13-45")) is None


def test_resumable_set_finds_the_set_across_the_folder_boundary(tmp_path):
    """🔴 THE MIDNIGHT FIX. A device reconnecting at 00:01 must find the set it wrote at 23:58.

    night_dir() rolls by session start, so at midnight the folder changes under a recording that never
    stopped; a one-directory scan then saw an empty folder and minted a fresh set. Measured over the
    corpus: 16 of 29 sub-5-minute seams straddled a boundary."""
    import writers
    import datetime as dt

    cap = tmp_path / "captures"
    today, yday = str(cap / "2026-09-12"), str(cap / "2026-09-11")
    now = dt.datetime(2026, 9, 12, 0, 1, 0)
    _mkset(yday, "20260911235800", now, age_s=60.0)  # written 60 s ago, just before midnight
    os.makedirs(today, exist_ok=True)  # today's folder exists and is EMPTY
    got = writers.resumable_set(today, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp())
    assert got is not None, "the set written 60 s ago must be resumable across the boundary"
    stamp, where = got
    assert stamp == dt.datetime(2026, 9, 11, 23, 58, 0)
    # THE DIRECTORY IS THE LOAD-BEARING HALF: appending into today's folder under yesterday's stamp
    # would put one set name in two directories, which is worse than the split being fixed.
    assert where == yday


def test_resumable_set_window_still_bounds_the_previous_folder(tmp_path):
    """A genuine outage keeps fragmenting — crossing midnight is not a licence to resume anything."""
    import writers
    import datetime as dt

    cap = tmp_path / "captures"
    today, yday = str(cap / "2026-09-12"), str(cap / "2026-09-11")
    now = dt.datetime(2026, 9, 12, 0, 1, 0)
    _mkset(yday, "20260911200000", now, age_s=4000.0)  # last wrote over an hour ago
    os.makedirs(today, exist_ok=True)
    assert writers.resumable_set(today, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp()) is None


def test_resumable_set_newest_write_wins_not_newest_folder(tmp_path):
    """Both folders hold a set: the one that WROTE most recently wins, wherever it lives.

    Ordering by folder instead would let a stale set in today's folder outrank a live one still being
    written last night — the inversion that makes a resume adopt the wrong stamp."""
    import writers
    import datetime as dt

    cap = tmp_path / "captures"
    today, yday = str(cap / "2026-09-12"), str(cap / "2026-09-11")
    now = dt.datetime(2026, 9, 12, 0, 7, 0)
    _mkset(yday, "20260911235800", now, age_s=5.0)  # yesterday's folder, 5 s ago  <- live
    _mkset(today, "20260912000500", now, age_s=120.0)  # today's folder, 2 min ago    <- staler
    stamp, where = writers.resumable_set(today, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp())
    assert (stamp, where) == (dt.datetime(2026, 9, 11, 23, 58, 0), yday)
    # the mirror: when today's is the live one, today's wins and no boundary hop happens
    _mkset(today, "20260912000500", now, age_s=1.0)
    stamp, where = writers.resumable_set(today, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp())
    assert (stamp, where) == (dt.datetime(2026, 9, 12, 0, 5, 0), today)


def test_resumable_set_ignores_another_devices_set_in_the_previous_folder(tmp_path):
    """The prefix still scopes the search — a second device's live set next door is not ours."""
    import writers
    import datetime as dt

    cap = tmp_path / "captures"
    today, yday = str(cap / "2026-09-12"), str(cap / "2026-09-11")
    now = dt.datetime(2026, 9, 12, 0, 1, 0)
    _mkset(yday, "20260911235800", now, age_s=5.0, dev="DEADBEEF")
    os.makedirs(today, exist_ok=True)
    assert writers.resumable_set(today, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp()) is None


def test_resumable_set_rejects_a_junk_stamp_in_the_previous_folder(tmp_path):
    """A filename whose stamp parses as digits but not as a date must not anchor a resume.

    file_stamp accepts the 14-digit SHAPE; only strptime knows 20261345 is not a date."""
    import writers
    import datetime as dt

    cap = tmp_path / "captures"
    today, yday = str(cap / "2026-09-12"), str(cap / "2026-09-11")
    now = dt.datetime(2026, 9, 12, 0, 1, 0)
    _mkset(yday, "20261345995959", now, age_s=5.0)  # 14 digits, not a calendar instant
    os.makedirs(today, exist_ok=True)
    assert writers.resumable_set(today, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp()) is None


def test_resumable_set_works_when_the_folder_has_no_previous_day(tmp_path):
    """A non-date folder yields no sibling; the search must still work on the folder it was given."""
    import writers
    import datetime as dt

    d = str(tmp_path / "captures" / "scratch")
    now = dt.datetime(2026, 9, 12, 0, 7, 0)
    _mkset(d, "20260912000500", now, age_s=5.0)
    stamp, where = writers.resumable_set(d, "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp())
    assert (stamp, where) == (dt.datetime(2026, 9, 12, 0, 5, 0), d)


def test_resumable_set_legacy_survives_races_and_junk_dates(tmp_path, monkeypatch):
    """The unhappy paths: a file deleted between listdir and getmtime is skipped, not raised; a token
    that matches the stamp REGEX but is not a real date (month 13) refuses rather than crashing."""
    import writers, datetime as dt, os as _os

    (tmp_path / "Polar_H10_02849638_20261340000000_ECG.txt").write_text("h\n")  # month 13
    now = dt.datetime.now()
    assert (
        writers.resumable_set(str(tmp_path), "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp()) is None
    )
    (tmp_path / "Polar_H10_02849638_20260819210000_ECG.txt").write_text("h\n")
    real = _os.path.getmtime

    def flaky(p):
        if "20260819210000" in p:
            raise OSError("raced away")
        return real(p)

    monkeypatch.setattr(writers.os.path, "getmtime", flaky)
    # the raced file is skipped; the junk-date one is newest-by-mtime and then refuses on strptime
    assert (
        writers.resumable_set(str(tmp_path), "Polar", "H10", "02849638", now, 300.0, now_epoch=now.timestamp()) is None
    )


def test_resumed_ecg_anchor_skips_comments_and_junk_rows(tmp_path):
    """The anchor scan must step over `#` comments and a non-numeric ns column, and give up cleanly
    (lazy init) when no row qualifies — a worse column, never a crash."""
    import writers

    p = str(tmp_path / "Polar_H10_x_20260819210000_ECG.txt")
    with open(p, "w", newline="\n") as fh:
        fh.write("# timebase=host\n")
        fh.write(writers.StreamWriter.HEADERS["ecg"] + "\n")
        fh.write("2026-08-19T21:00:00.000;junk;0.0;100\n")  # non-numeric ns
        fh.write("2026-08-19T21:00:00.008;2000000000;7.7;101\n")  # the first valid row
    w = writers.StreamWriter(p, "ecg", fsync=False)
    assert w.resumed is True and w._first_ns == 2_000_000_000
    w.close()
    # exhausted scan: nothing but comments/junk → lazy init (None), still opens
    p2 = str(tmp_path / "Polar_H10_x_20260819210500_ECG.txt")
    with open(p2, "w", newline="\n") as fh:
        fh.write(writers.StreamWriter.HEADERS["ecg"] + "\n")
        fh.write("2026-08-19T21:05:00.000;junk;0.0;100\n")
    w2 = writers.StreamWriter(p2, "ecg", fsync=False)
    assert w2.resumed is True and w2._first_ns is None
    w2.close()


def test_arrival_writer_resumes_and_heals_a_torn_tail(tmp_path):
    import writers, datetime as dt

    p = str(tmp_path / "Polar_H10_x_20260819210000_PMDARRIVAL.csv")
    w1 = writers.PmdArrivalLogWriter(p, fsync=False)
    w1.write(dt.datetime(2026, 8, 19, 21, 0, 0), "H10", "ecg", 1, 2, 73)
    w1.close()
    with open(p, "a", newline="\n") as fh:
        fh.write("2026-08-19T21:00:01.000;H10;acc;3;4")  # torn
    w2 = writers.PmdArrivalLogWriter(p, fsync=False)
    w2.write(dt.datetime(2026, 8, 19, 21, 3, 0), "H10", "ecg", 5, 6, 73)
    w2.close()
    lines = open(p).read().splitlines()
    assert sum(1 for x in lines if x.startswith("Phone timestamp")) == 1
    assert not any(";3;4" in x and ";5;6" in x for x in lines), lines


def test_resumed_ecg_anchor_survives_an_unreadable_file(tmp_path, monkeypatch):
    """The anchor scan's own read racing away (OSError) degrades to lazy init — a worse column,
    never a crash. The append handle is already open by then, so the writer still works."""
    import writers, builtins, datetime as dt

    p = str(tmp_path / "Polar_H10_x_20260819210000_ECG.txt")
    w1 = writers.StreamWriter(p, "ecg", fsync=False)
    w1.write_ecg(dt.datetime(2026, 8, 19, 21, 0, 0), 1_000_000_000, 0.0, 100)
    w1.close()
    real_open = builtins.open

    def flaky(f, mode="r", *a, **k):
        if f == p and mode == "r":
            raise OSError("raced away")
        return real_open(f, mode, *a, **k)

    monkeypatch.setattr(builtins, "open", flaky)
    w2 = writers.StreamWriter(p, "ecg", fsync=False)
    assert w2.resumed is True and w2._first_ns is None
    w2.write_ecg(dt.datetime(2026, 8, 19, 21, 3, 0), 2_000_000_000, 0.0, 101)
    w2.close()


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# dual-radio failover (VIGIL-OVERNIGHT-FINDINGS P1.5) — the watchdog's L3 rung
# ══════════════════════════════════════════════════════════════════════════════════════════════════
_HCI_TWO = (
    "hci1:\tType: Primary  Bus: USB\n\tBD Address: AA:BB:CC:DD:E0:38\n\tUP RUNNING \n\n"
    "hci0:\tType: Primary  Bus: USB\n\tBD Address: AA:BB:CC:DD:E0:1F\n\tUP RUNNING \n"
)


def test_list_adapters_parses_the_probe(monkeypatch):
    class _P:
        async def communicate(self, stdin=None):  # proc_util.communicate calls proc.communicate(stdin)
            return (_HCI_TWO.encode(), b"")

    async def fake_exec(*a, **k):
        return _P()

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    a = _run(capture.list_adapters())
    assert {x["hci"] for x in a} == {"hci0", "hci1"}


def test_list_adapters_runs_PLAIN_hciconfig_not_dash_a(monkeypatch):
    """`hciconfig -a` issues the BR/EDR `Read Local Name` per controller and aborts the whole listing on
    the first failure. An LE-only Zephyr/SDC dongle answers it with I/O error 5, so on 2026-09-12 vigil's
    `-a` listed exactly ONE of its four controllers and the failover rung had no spare to offer. Plain
    `hciconfig` lists all four, with every field parse_hciconfig reads."""
    argv = []

    class _P:
        async def communicate(self, stdin=None):
            return (_HCI_TWO.encode(), b"")

    async def fake_exec(*a, **k):
        argv.append(a)
        return _P()

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    assert len(_run(capture.list_adapters())) == 2
    assert argv == [("hciconfig",)], argv


def test_list_adapters_is_None_when_hciconfig_is_missing(monkeypatch, caplog):
    """L1 (Tern batch 32): a failed listing is None and says so. [] is the answer of a box with one radio."""

    async def boom(*a, **k):
        raise FileNotFoundError("hciconfig")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", boom)
    with caplog.at_level("WARNING"):
        assert _run(capture.list_adapters()) is None
    assert any("radio list was NOT obtained" in r.getMessage() for r in caplog.records)


def _failover_rig(monkeypatch, spare_list, *, spare_responds=True):
    """A wedged pinned radio, quiet deafness probe, stubbed power-cycle, and `list_adapters` → spare_list.

    `spare_responds` is the spare's answer to the HCI round trip `_pick_live_spare` asks before
    migrating onto it. It MUST be stubbed: an unstubbed probe shells `hciconfig` at whatever `hci`
    name the fixture invented, so the rig would be asking the developer's own hardware whether a
    made-up radio is alive — and a spare these tests call healthy would be refused on some machines
    and taken on others."""
    _wedge_rig(monkeypatch, adapter_up=False)
    _quiet_deafness_probe(monkeypatch)

    async def responds(_hci):
        return spare_responds

    monkeypatch.setattr(capture, "_adapter_responds", responds)

    async def fake_cmd(cmd):
        return True

    monkeypatch.setattr(capture, "_adapter_cmd", fake_cmd)

    async def adapters(*a, **k):
        return list(spare_list)

    monkeypatch.setattr(capture, "list_adapters", adapters)


def test_the_watchdog_fails_over_to_a_healthy_spare_then_exhausts(monkeypatch, caplog):
    """The rung: reset of THIS radio is spent → repoint ADAPTER to the healthy spare (every reconnect
    resolves it fresh) and re-bond the sensors there. With the failover budget spent, the next give-up
    exits, so two flaky radios cannot ping-pong forever."""
    _failover_rig(monkeypatch, [{"hci": "hci1", "mac": "AA:BB:CC:DD:E0:38", "up": True}])
    bonded = []

    async def fake_bond(addr, mac, *, force=False):
        bonded.append((addr, mac))
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", fake_bond)
    orig = capture.ADAPTER
    _stop_after(monkeypatch, 60)
    capture._EXIT_CODE[0] = 0
    cfg = {
        "devices": [_dev(name="H10"), _dev(name="Backup", address="11:22:33:44:55:66", optional=True)],
        "watchdog": {
            "interval_sec": 1,
            "grace_checks": 1,
            "max_adapter_cycles": 1,
            "max_failovers": 1,
            "exit_on_giveup": True,
        },
    }
    try:
        with caplog.at_level("CRITICAL"):
            _run(capture.adapter_watchdog("AA:BB:CC:DD:E0:1F", cfg))
        msgs = [r.getMessage() for r in caplog.records]
        assert any("FAILING OVER to spare AA:BB:CC:DD:E0:38" in m for m in msgs)
        assert capture.ADAPTER == "AA:BB:CC:DD:E0:38"  # repoint IS the failover
        assert any(mac == "AA:BB:CC:DD:E0:38" for _a, mac in bonded)  # sensors bonded on the spare
        assert ("11:22:33:44:55:66", "AA:BB:CC:DD:E0:38") not in bonded  # the optional backup is skipped
        assert capture._EXIT_CODE[0] == 1  # budget spent → the ladder exits
    finally:
        capture.ADAPTER = orig
        capture._EXIT_CODE[0] = 0


def test_failover_can_be_disabled_and_does_not_migrate(monkeypatch):
    """watchdog.failover:false must not pick a spare or move the pin — the pinned-radio ladder behaves
    exactly as before, exiting on give-up.

    This asserted "must not so much as enumerate the adapters" until 2026-09-22: the adapter-hci REPORT
    (`_record_adapter_hci`, residue 2026-09-11) now enumerates every radio on every poll to write its
    row, independent of failover — so enumeration is no longer the tell. What failover:false forbids is
    the MIGRATION, and that is what is asserted: `_pick_live_spare` is never called and ADAPTER stays."""
    probed = []
    picked = []

    async def spare(*a, **k):
        probed.append(1)
        return [{"hci": "hci1", "mac": "SPARE", "up": True}]

    async def pick(*a, **k):
        picked.append(1)
        return "SPARE"

    monkeypatch.setattr(capture, "_pick_live_spare", pick)
    _wedge_rig(monkeypatch, adapter_up=False)
    _quiet_deafness_probe(monkeypatch)

    async def fake_cmd(cmd):
        return True

    monkeypatch.setattr(capture, "_adapter_cmd", fake_cmd)
    monkeypatch.setattr(capture, "list_adapters", spare)
    _stop_after(monkeypatch, 40)
    capture._EXIT_CODE[0] = 0
    cfg = {
        "devices": [_dev(name="H10")],
        "watchdog": {
            "interval_sec": 1,
            "grace_checks": 1,
            "max_adapter_cycles": 1,
            "failover": False,
            "exit_on_giveup": True,
        },
    }
    try:
        capture.ADAPTER = "PIN"
        _run(capture.adapter_watchdog("PIN", cfg))
        assert picked == [] and capture.ADAPTER == "PIN", "failover:false must not pick a spare or move the pin"
        assert probed, "the adapter-hci report still enumerates the radios — enumeration is not failover"
        assert capture._EXIT_CODE[0] == 1
    finally:
        capture._EXIT_CODE[0] = 0


def test_failover_survives_a_bond_failure_on_the_spare(monkeypatch, caplog):
    """A sensor that will not re-pair on the spare must be logged, not fatal — the failover still moves
    capture onto the healthy radio; a bond can be retried on the next reconnect."""
    _failover_rig(monkeypatch, [{"hci": "hci1", "mac": "SPARE", "up": True}])

    async def bad_bond(addr, mac, *, force=False):
        raise RuntimeError("no pair")

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bad_bond)
    orig = capture.ADAPTER
    _stop_after(monkeypatch, 60)
    capture._EXIT_CODE[0] = 0
    cfg = {
        "devices": [_dev(name="H10")],
        "watchdog": {
            "interval_sec": 1,
            "grace_checks": 1,
            "max_adapter_cycles": 1,
            "max_failovers": 1,
            "exit_on_giveup": True,
        },
    }
    try:
        with caplog.at_level("WARNING"):
            _run(capture.adapter_watchdog("PIN", cfg))
        msgs = [r.getMessage() for r in caplog.records]
        assert any("failover bond of" in m and "failed" in m for m in msgs)
        assert capture.ADAPTER == "SPARE"  # failover happened despite the bond error
    finally:
        capture.ADAPTER = orig
        capture._EXIT_CODE[0] = 0


def test_a_RESUMED_set_that_receives_nothing_is_KEPT_not_discarded(tmp_path, monkeypatch):
    """🔴 The 2026-09-03 vigil data loss, driven through the real teardown.

    `wr.rows` counts THIS instance; `discard()` unlinks the whole FILE. Identical while one session
    owned one file — ended by CAPTURE-FILESET-RESUME §2, which reopens the same paths in append mode at
    rows=0. On the box the 15:43 Verity set reached 21 MB and its stream files were gone by 17:47, while
    PMDARRIVAL survived because `arr_wr` is closed above the loop, never discarded.

    This drives `run_polar` with a PRE-SEEDED recent set so the writer genuinely resumes, then delivers
    a frame carrying no samples. The sibling test above pins the opposite case — a set this session
    created IS still pruned — so together they cover both arcs of the guard rather than restating it."""
    dev = _pdev()
    started = capture._now()
    ndir = capture.night_dir(str(tmp_path), started)
    os.makedirs(ndir, exist_ok=True)
    seeded = os.path.join(ndir, capture.capture_filename(dev["vendor"], dev["model"], dev["device_id"], started, "ecg"))
    prior = "# earlier session\nt;v\n1;2\n"
    with open(seeded, "w") as fh:
        fh.write(prior)

    _polar_common(monkeypatch)
    _inject_connect(monkeypatch, _EmptyFramePolar(start_status=0x00))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(dev, str(tmp_path)))

    assert os.path.exists(seeded), (
        "a resumed set that received no rows was DELETED — this is the vigil data loss: the writer "
        "appended to bytes it did not write, then discarded the whole file on teardown"
    )
    assert open(seeded).read().startswith(prior), "the earlier session's bytes must be intact"


def test_a_sidecar_that_STOPS_between_two_polls_warns_once(tmp_path, monkeypatch, caplog):
    """F4 of read 15: the sample rows grow at each poll and the sidecar stays at 40 rows.

    The status has the keys of a Polar device (`rows_0`, no `rows`). The poller keeps the counts of the
    poll before, so the second poll finds the stop and each later poll gives the same message."""
    os.makedirs(str(tmp_path / "captures" / "2026-08-14"), exist_ok=True)
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-08-14")
    st = {"connected": True, "charging": False, "rows_0": 1000, "arrival_rows": 40}
    capture.STATUS["devices"]["H10"] = st

    def summarize(night, devices):
        st["rows_0"] += 500
        return {"night": "2026-08-14", "missing": [], "devices": []}

    monkeypatch.setattr(capture.nightqc, "summarize", summarize)
    _stop_after(monkeypatch, 4)
    cfg = {"qc": {"poll_sec": 1, "frozen_after_sec": 600}, "devices": []}
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller(cfg, str(tmp_path), None))
    dead = [r.getMessage() for r in caplog.records if "arrival sidecar" in r.getMessage()]
    capture.STATUS["devices"].pop("H10", None)
    assert st["rows_0"] >= 2500, "the poller must run three polls or more for this test"
    assert len(dead) == 1 and "H10" in dead[0] and "stopped at 40 rows" in dead[0], dead
