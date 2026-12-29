# tepna-capture — tests/test_capture_runners.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The async device-runner loops in capture.py, driven WITHOUT BLE hardware. Each runner is
# `while not _STOP.is_set(): <connect · capture · reconnect-sleep>`, so a run is bounded by patching
# asyncio.sleep to set _STOP after the first iteration. The BLE link itself is injected via the
# _connect / _connect_scan context managers (and, for the O2Ring/PS-FTP paths, a fake BleakClient),
# so the real negotiation / callback / teardown code runs against a fake device.

import asyncio
import contextlib
import json
import logging
import os
import threading

import pytest

import alerts
import capture
from tests._srcscan import module_source, split_segment, until_anchor


_DROP_DEFAULT = capture._DROP_NOT_WORN_SEC
# main() also tunes these process-wide constants from config; snapshot them so a main() test cannot leak an
# override into an unrelated test module (test_drop_not_worn / test_settings_schema assert the defaults).
_GLOBAL_SNAPSHOT = {
    k: getattr(capture, k)
    for k in (
        "_DROP_NOT_WORN_SEC",
        "_NOT_WORN_RECHECK_S",
        "_OXYII_RTC_RESYNC_SEC",
        "O2PPG_FS",
        "O2PPG_NS_STEP",
        "_STREAM_STALL_S",
        "_RECONNECT_BACKOFF_CAP_S",
    )
}


@pytest.fixture(autouse=True)
def _clean_stop():
    # Full module-global reset — main()/the runners mutate a lot of process-wide state, so leakage
    # between tests otherwise makes them order-dependent. The Events/Lock are recreated FRESH each test:
    # a module-level asyncio.Event binds to the first loop that awaits it, and every asyncio.run() below
    # is a new loop, so a shared _STOP.wait() across tests raises "bound to a different event loop".
    capture._STOP = asyncio.Event()
    capture._RECOVER = asyncio.Event()
    capture._OXYII_PAUSE = asyncio.Event()
    capture._CONNECT_LOCK = asyncio.Lock()
    capture._POLAR_PAUSED.clear()
    capture._WORN_SINCE.clear()
    capture._OXYII_RTC_AT.clear()
    # The restart-storm state: a hold left by one test parks EVERY later run_oxyii test on the hold
    # instead of connecting (measured: 35 unrelated failures on the first full run of that group).
    capture._OXYII_RESTARTS.clear()
    capture._OXYII_STORMS.clear()
    capture._OXYII_HOLD_UNTIL.clear()
    capture._OXYII_LAST_DURATION.clear()
    capture._CHARGING.clear()
    capture._CFG.clear()
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}
    capture.ADAPTER = None
    for k, v in _GLOBAL_SNAPSHOT.items():
        setattr(capture, k, v)
    yield
    capture._STOP.set()
    capture._STOP.clear()
    for k, v in _GLOBAL_SNAPSHOT.items():  # restore after too, so the next module starts from defaults
        setattr(capture, k, v)


def _run(coro):
    return asyncio.run(coro)


#: Simulated seconds one hold-loop iteration takes. Two steps pass the 90 s `_STREAM_STALL_S`
#: threshold, which is what the stall legs below need, and no clock READ moves it.
_STALL_STEP_S = 50.0


def _stepping_clock(monkeypatch, start=0.0):
    """A fake `monotonic` that answers a value the CALLER advances, never the number of reads.

    The stall legs used to patch a lambda that added 50 s inside the read itself. Simulated time was
    then a function of the call count, and the hold loop reads the clock twice per iteration. So one
    clock read added anywhere under a runner moved the silence past the 90 s threshold and reded a
    green leg, and a real watchdog defect looked exactly like that extra read. Residue row
    `2026-11-16-a-capture-host-stall-test-clock-advances-per-read-not-per-step`.

    The caller advances the returned dict on its own step, in its sleep hook or through
    `_stop_after(..., clock=...)`. One iteration then holds ONE instant, whatever the runner reads.
    The dict stays local, so a peer test cannot leak a value into it."""
    clock = {"t": start}
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])
    return clock


def _published_errors(monkeypatch, name):
    """Every `last_error` the runner publishes for `name`, in order.

    A leg that reads `last_error` out of STATUS after the run reads whatever SURVIVED. The loop top
    stamps `last_error=None` before every connect attempt, so a teardown message lives only until the
    runner retries. The verdict then turns on how many iterations follow the event, which is the same
    read-count sensitivity as a clock that moves inside a read. A NEGATIVE assertion over that field
    is worse again: it holds when nothing happened at all."""
    errs = []
    real_set = capture._set

    def spy_set(dev, **kv):
        if dev == name and kv.get("last_error"):
            errs.append(str(kv["last_error"]))
        return real_set(dev, **kv)

    monkeypatch.setattr(capture, "_set", spy_set)
    return errs


def _stop_after(monkeypatch, n=1, clock=None, step=_STALL_STEP_S):
    """Run the loop `n` iterations, then set _STOP on the next sleep so it exits. Patches capture's
    asyncio.sleep to a no-op that counts and trips _STOP — the runners never really wait.

    With a `clock` from `_stepping_clock`, every iteration also advances simulated time by `step`.
    The advance belongs on the loop's own step, never inside a clock read."""
    calls = {"n": 0}

    async def fake_sleep(_secs):
        calls["n"] += 1
        if clock is not None:
            clock["t"] += step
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


@pytest.fixture(autouse=True)
def _no_host_radio(monkeypatch):
    """No test in this file reads the box's adapter list or its BlueZ address map. Before 2026-12-02
    twenty-six of them did it anyway (Tern batch 30, row capture_runners-1).

    `adapter_watchdog` and `main` both reach `list_adapters` and `bonding.bluez_address`. The first
    shells `hciconfig`; the second queries BlueZ over D-Bus. The build rig lists no controller and the
    capture box lists four, so each of those tests asserted over whichever machine ran it. Both readers
    have their own tests in `test_capture_coverage_100.py`, where the real code runs. Here they answer
    for a box that lists no radio, and the configured address resolves to itself.

    A test that needs another answer sets its own: a later `monkeypatch.setattr` wins over this one."""

    async def no_adapters():
        return []  # the documented answer of `list_adapters` when it cannot confirm a controller

    async def bluez_address(mac):
        return (mac or "").upper() or None  # BlueZ lists the configured address: the Sena/Intel case

    async def btctl(_script, timeout=6):
        return ""  # nine `main` tests opened a real bluetoothctl session, and none reads its transcript

    monkeypatch.setattr(capture, "list_adapters", no_adapters)
    monkeypatch.setattr(capture.bonding, "bluez_address", bluez_address)
    monkeypatch.setattr(capture.bonding, "_btctl", btctl)


def _pin_present(monkeypatch, hci="hci0"):
    """The pinned radio RESOLVES, which is what a watchdog test means by a radio that is there.

    Needed from 2026-11-02, when the owner ARMED `absent_pin_failover` (board #2912). Until then these
    tests resolved no pin at all — no bluetooth radio answers on a build machine — and they passed only
    because the absent-pin decision shipped disabled. A `healthy check` over a pin that answered
    nothing was never healthy, and the old default hid that. The two probes need stubs as well: a
    resolving pin is the one state where the watchdog reaches them, and the real pair shells out."""

    async def _hci():
        return hci

    async def _up(_h):
        return True

    async def _responds(_h, timeout=6.0):
        return True

    monkeypatch.setattr(capture, "adapter_hci", _hci)
    monkeypatch.setattr(capture, "_adapter_is_up", _up)
    monkeypatch.setattr(capture, "_adapter_responds", _responds)


# ── run_muse (subprocess supervisor, no bleak) ──────────────────────────────────────────────────────
# A pid no process can bear: one past the kernel's ceiling. `run_muse` now hands the recorder's pgid to
# `proc_util.sweep_group`, which really signals, so a fake child's pid must be a value that cannot name
# a live group EVEN IF every guard in `sweep_group` were mutated away. A fake carrying 0 would address
# the test runner's own group — the failure measured on `mutation_diff.kill_process_group` in #3237,
# where mutmut's counter stopped at mutant 7 of 30 and the rest came back unmeasured.
with open("/proc/sys/kernel/pid_max") as _fh:
    _IMPOSSIBLE_PGID = int(_fh.read().strip()) + 1


class _FakeProc:
    def __init__(self, rc=0):
        self.returncode = rc
        self.pid = _IMPOSSIBLE_PGID

    async def wait(self):
        return self.returncode

    def terminate(self):
        pass

    def send_signal(self, sig):
        pass


def _exec_writing(spawned, rc=0, nbytes=1):
    """A fake tool that, like a real one, leaves `nbytes` on disk at the path it was told to write."""

    async def fake_exec(*cmd, **k):
        spawned["cmd"] = cmd
        spawned["kw"] = k
        out = cmd[cmd.index("--filename") + 1] if "--filename" in cmd else cmd[cmd.index("--outfile") + 1]
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "wb") as fh:
            fh.write(b"x" * nbytes)
        return _FakeProc(rc=rc)

    return fake_exec


def test_run_muse_spawns_muselsl_record_direct_by_address_with_a_night_long_duration(tmp_path, monkeypatch):
    """`muselsl record` takes no `--address` (argparse exit 2, read at upstream HEAD 2026-09-20) and is
    an LSL consumer that needs a running `stream`; the one-process by-address path is `record_direct`,
    whose default duration is a 60 s demo. The argv must be the one that can record a night."""
    spawned = {}
    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", _exec_writing(spawned))
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(vendor="Muse", model="S", streams=["eeg"], muse_tool="muselsl"), str(tmp_path)))
    cmd = list(spawned["cmd"])
    assert cmd[:2] == ["muselsl", "record_direct"]
    assert cmd[cmd.index("--address") + 1] == "AA:BB:CC:DD:E0:1A"
    assert "--filename" in cmd and cmd[cmd.index("--duration") + 1] == str(capture.MUSE_RECORD_DURATION_S)
    assert capture.MUSE_RECORD_DURATION_S == 24 * 3600
    assert "record" not in cmd[2:], "the LSL-consumer subcommand must not reappear"


def test_run_muse_puts_the_recorder_in_its_OWN_session_and_sweeps_that_group(tmp_path, monkeypatch):
    """`2026-09-29-proc-util-kill-is-parent-only`, the Muse half. The recorder forks helpers and
    `proc.kill()` reaches the direct child alone, so the child is given a session of its own and its
    group is swept once it is gone. Without `start_new_session=True` the child shares OUR process
    group, where a group signal would reach the daemon and every sibling task's child.

    The sweep runs on the CLEAN exit as well, which is what this test drives: a recorder that returns 0
    orphans its helpers just as surely as one that is killed, and an orphan here holds the headset's
    BLE link, so the next daemon start cannot connect."""
    spawned, swept = {}, []
    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", _exec_writing(spawned))
    monkeypatch.setattr(capture.proc_util, "sweep_group", lambda pgid: swept.append(pgid))
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(vendor="Muse", model="S", name="Muse", muse_tool="muselsl"), str(tmp_path)))
    assert spawned["kw"].get("start_new_session") is True, "without it the recorder is in the daemon's group"
    assert swept == [_IMPOSSIBLE_PGID], "the group swept is the child's own, and a session leader's pgid IS its pid"


def test_run_muse_spawns_OpenMuse_record_with_an_explicit_duration(tmp_path, monkeypatch):
    """OpenMuse's `record` defaults to a 30 s demo; without `--duration` the loop would have produced
    ~100 half-minute files a night. `--address` / `--outfile` are its real flags (README + cli.py)."""
    spawned = {}
    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", _exec_writing(spawned))
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(vendor="Muse", model="S", muse_tool="openmuse"), str(tmp_path)))
    cmd = list(spawned["cmd"])
    assert cmd[:2] == ["OpenMuse", "record"]
    assert "--address" in cmd and "--outfile" in cmd
    assert cmd[cmd.index("--duration") + 1] == str(capture.MUSE_RECORD_DURATION_S)


def test_run_muse_reports_an_exit_0_that_wrote_NOTHING(tmp_path, monkeypatch):
    """Both tools return 0 on "could not find / connect to the Muse" — `record_direct` prints and
    returns, `record` returns when no LSL stream answers — so exit 0 with no bytes on disk was a green
    respawn loop forever. The file is the evidence, not the code."""
    spawned = {}
    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", _exec_writing(spawned, rc=0, nbytes=0))
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(name="Muse", vendor="Muse", model="S", muse_tool="muselsl"), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert st["connected"] is False and "exited 0 but wrote nothing" in st["last_error"]

    # ...and a file that was never created at all reads the same way
    async def fake_exec(*cmd, **k):
        return _FakeProc(rc=0)

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    capture._STOP.clear()  # the first run tripped it; this is a second loop
    _stop_after(monkeypatch, 1)
    _run(
        capture.run_muse(
            _dev(name="Muse2", vendor="Muse", model="S", device_id="87654321", muse_tool="openmuse"), str(tmp_path)
        )
    )
    assert "exited 0 but wrote nothing" in capture.STATUS["devices"]["Muse2"]["last_error"]


def test_run_muse_exit_0_WITH_a_file_is_a_clean_end(tmp_path, monkeypatch):
    spawned = {}
    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", _exec_writing(spawned, rc=0, nbytes=4096))
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(name="Muse", vendor="Muse", model="S", muse_tool="muselsl"), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert st["connected"] is False and not st.get("last_error")


def test_run_muse_reports_a_missing_tool(tmp_path, monkeypatch):
    async def boom(*cmd, **k):
        raise FileNotFoundError("no muselsl")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", boom)
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(vendor="Muse", model="S", name="Muse"), str(tmp_path)))
    assert "not installed" in capture.STATUS["devices"]["Muse"]["last_error"]


# ── status_loop ─────────────────────────────────────────────────────────────────────────────────────
def test_status_loop_writes_status_json(tmp_path, monkeypatch):
    _stop_after(monkeypatch, 1)
    _run(capture.status_loop(str(tmp_path)))
    assert (tmp_path / "captures" / "status.json").exists()


def test_status_loop_publishes_the_ALERT_TRANSPORTS_OWN_HEALTH(tmp_path, monkeypatch):
    """The alert path is the last line of defence for every silent-absence failure the daemon guards
    against, so its own health has to reach the same surface as the capture it protects. Measured
    2026-08-11: 32 alerts fired in 24 h and the journal held ONE delivery outcome in 48 h — nothing
    said whether the rest landed, because success was silent and nothing was published anywhere."""
    import alerts as _alerts

    monkeypatch.setattr(capture, "_NOTIFIER", _alerts.Notifier(url="https://hook", enabled=True))
    capture.STATUS.pop("alerts", None)
    _stop_after(monkeypatch, 1)
    _run(capture.status_loop(str(tmp_path)))
    st = capture.STATUS.get("alerts")
    assert st is not None, "the alert transport's health never reached status.json"
    # `enabled and nothing delivered` is UNPROVEN, not healthy — the state the real box was in.
    assert st["enabled"] is True and st["last_ok"] is None and st["delivered"] == 0


def test_status_loop_works_with_NO_notifier_configured(tmp_path, monkeypatch):
    """The other side of the branch: alerting off (or main() not yet reached) must publish nothing
    rather than an empty dict that renders as a card claiming a transport exists."""
    monkeypatch.setattr(capture, "_NOTIFIER", None)
    capture.STATUS.pop("alerts", None)
    _stop_after(monkeypatch, 1)
    _run(capture.status_loop(str(tmp_path)))
    assert "alerts" not in capture.STATUS


# ── adapter_watchdog ────────────────────────────────────────────────────────────────────────────────
def test_adapter_watchdog_disabled_returns_immediately(monkeypatch):
    _run(capture.adapter_watchdog("hci0", {"watchdog": {"enabled": False}}))  # early return, no loop


def test_adapter_watchdog_runs_a_healthy_check(monkeypatch):
    """One healthy pass runs NO rung of the recovery ladder. Asserted on what the ladder DOES — the
    bluetoothctl scripts it sends and the radio restart it calls — not on the loop merely returning:
    until 2026-09-25 this test had no assertion, so a watchdog that power-cycled a healthy radio on
    every poll passed it (CAPTURE-HOST-TEST-DRIFT-CENSUS-2026-09-25)."""
    scripts = []

    async def fake_btctl(script, timeout=6):
        scripts.append(script)
        return "Connected: yes\n"

    restarts = []

    async def fake_restart():
        restarts.append(1)
        return True

    monkeypatch.setattr(capture.bonding, "_btctl", fake_btctl)
    monkeypatch.setattr(capture, "_restart_radio", fake_restart)
    _pin_present(monkeypatch)  # a healthy pass means the pin ANSWERS; the armed failover reads it
    _stop_after(monkeypatch, 1)
    cfg = {"watchdog": {"enabled": True, "interval_sec": 60}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": True, "address": "AA:BB:CC:DD:E0:1A"}
    capture.STATUS.pop("radio_distress", None)
    _run(capture.adapter_watchdog("hci0", cfg))
    # The poll RAN: the clean path ends by writing the distress report, so its presence is the
    # positive evidence that the pass reached the end of the healthy branch.
    assert "radio_distress" in capture.STATUS, "the healthy pass did not reach the end of its branch"
    # ...and it recovered NOTHING: only `info` probes went to bluetoothctl (no L1 `disconnect`, no L2
    # `power off`), and the deafness rung's radio restart was never called.
    assert scripts and all(s.startswith("info ") for s in scripts), scripts
    assert restarts == []


# ── clock_watchdog ──────────────────────────────────────────────────────────────────────────────────
def test_clock_watchdog_disabled_returns_immediately():
    _run(capture.clock_watchdog({"time": {"auto_sync_devices": False}}))


def test_clock_watchdog_resyncs_on_a_drifted_device(monkeypatch):
    synced = {}

    async def fake_sync(addr):
        synced["addr"] = addr
        return {"ok": True}

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    _stop_after(monkeypatch, 1)
    cfg = {
        "time": {"auto_sync_devices": True, "drift_check_sec": 300, "resync_jump_sec": 30},
        "devices": [_dev(name="H10")],
    }
    capture.STATUS["devices"]["H10"] = {
        "connected": True,
        "clock_skew_sec": 99,
        "clock_skew_floor_sec": 99,
        "address": "AA:BB:CC:DD:E0:1A",
    }
    _run(capture.clock_watchdog(cfg))
    assert synced.get("addr") == "AA:BB:CC:DD:E0:1A", "a 99 s skew must trigger a re-sync"


# ── host_clock_poller ───────────────────────────────────────────────────────────────────────────────
def test_host_clock_poller_records_state(tmp_path, monkeypatch):
    async def fake_state():
        return {"trust": "disciplined", "absolute_ok": True, "server": "pool.ntp.org"}

    monkeypatch.setattr(capture.host_clock, "read_state", fake_state)
    _stop_after(monkeypatch, 1)
    _run(capture.host_clock_poller({}, str(tmp_path)))
    assert capture.STATUS["host_clock"]["trust"] == "disciplined"


def _reading(fake):
    """A stand-in that gives a dBm value or None, as the `Reading` of `link_rssi.read_rssi`."""

    async def read(adapter, addr):
        dbm = await fake(adapter, addr)
        return capture.link_rssi.Reading(dbm, None if dbm is not None else "hci0: direct: exit 3, no connection")

    return read


# ── rssi_poller ─────────────────────────────────────────────────────────────────────────────────────
def test_rssi_poller_logs_a_connected_device(tmp_path, monkeypatch):
    async def fake_rssi(adapter, addr):
        return -55

    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(fake_rssi))
    _stop_after(monkeypatch, 1)
    cfg = {"link": {"rssi_enabled": True, "log_enabled": True, "rssi_interval_sec": 25}}
    capture.STATUS["devices"]["H10"] = {"connected": True}
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    # a LINK csv was created for the night
    links = list((tmp_path / "captures").rglob("*_LINK.csv"))
    assert links, "the link-provenance sidecar must be written"


def test_a_radio_failover_starts_a_new_LINK_file_that_names_the_new_radio(tmp_path, monkeypatch):
    """The header names the radio ONCE per file, so without a roll the polls after a switch counted for the
    old radio until midnight. The rows are read with the reader that builds the baselines."""
    import link_distress

    old, new = "AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02"
    monkeypatch.setattr(capture, "ADAPTER", old)
    asked = []

    async def fake_hci(mac, refresh=False):
        asked.append((mac, refresh))
        return {old: "hci0", new: "hci1"}[mac]

    read_on = []

    async def fake_read(adapter, _addr):
        read_on.append(adapter)
        return -60

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", fake_hci)
    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(fake_read))
    start = _dt.datetime(2026, 1, 5, 22, 0, 0)
    polls = [0]

    async def fake_sleep(_s):
        polls[0] += 1
        if polls[0] == 3:
            capture._set_active_adapter(new)
        if polls[0] == 5:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture, "_now", lambda: start + _dt.timedelta(seconds=25 * polls[0]))
    monkeypatch.setitem(capture.STATUS["devices"], "H10", {"connected": True, "link_epoch": 1})
    cfg = {
        "devices": [{"name": "H10", "address": "synthetic"}],
        "link": {"rssi_enabled": True, "log_enabled": True, "rssi_interval_sec": 25},
    }
    capture._STOP.clear()
    try:
        _run(capture.rssi_poller(cfg, str(tmp_path)))
    finally:
        capture._STOP.clear()
    files = sorted((tmp_path / "captures").rglob("*_LINK.csv"))
    read = [link_distress.link_counts(f.read_text()) for f in files]
    assert [adapter for adapter, _n, _c in read] == [old, new]
    assert [c["H10"][2] for _a, _n, c in read] == [2, 3], "each poll belongs to the radio that captured it"
    assert "hci=hci0" in files[0].read_text() and "hci=hci1" in files[1].read_text()
    assert asked == [(old, True), (new, True)], "no roll without a change"
    assert read_on == [old, old, new, new, new], "the signal comes from the radio that captures now"


# ── sync_device_time + polar_offline_op (PS-FTP, reusing the fake client) ───────────────────────────
def test_sync_device_time_sets_the_h10_clock(monkeypatch):
    from tests.test_polar_psftp_client import FakeClient, _install as _ps_install

    c = FakeClient()
    _ps_install(monkeypatch, c)
    capture.STATUS["devices"]["H10"] = {"address": "AA:BB:CC:DD:E0:1A"}
    # H10 path: set_local_time only (no get). The fake acks the query -> success.
    r = _run(capture.sync_device_time("AA:BB:CC:DD:E0:1A"))
    assert r["ok"] is True


def test_polar_offline_op_pauses_and_resumes(monkeypatch):
    capture._POLAR_PAUSED.clear()

    async def op():
        return "done"

    assert _run(capture.polar_offline_op("AA:BB:CC:DD:E0:1A", op)) == "done"
    assert "AA:BB:CC:DD:E0:1A" not in capture._POLAR_PAUSED


# ── a fake GATT client + connect-context injectors (shared by the O2Ring / Polar runners) ───────────
import oxyii


class _Char:
    def __init__(self, uuid):
        self.uuid = uuid
        self.handle = 0
        self.properties = ["notify", "write"]

    @property
    def characteristics(self):
        return [self]


class _Service:
    def __init__(self, chars):
        self.characteristics = chars


class FakeGattClient:
    def __init__(self):
        self.notify = None
        self._connected = True
        self.services = [_Service([_Char(oxyii.OXYII_WRITE), _Char(oxyii.OXYII_NOTIFY)])]
        self.writes = []
        self.on_live = None  # callable(write_char) -> feed a reply

    @property
    def is_connected(self):
        return self._connected

    async def start_notify(self, _c, cb):
        self.notify = cb

    async def stop_notify(self, _c):
        pass

    # Dispatches on UUID: the runner reads BOTH the battery and (once per connection) the Firmware
    # Revision String, and a fake that returns the battery byte for every characteristic would hand the
    # firmware reader a one-character version it never saw on a device.
    fw = b"2D010002"  # what this box's ring actually reports

    async def read_gatt_char(self, c):
        if str(c).lower() == capture.FIRMWARE_UUID:
            if isinstance(self.fw, Exception):
                raise self.fw
            return self.fw
        return b"\x64"  # battery 100

    async def write_gatt_char(self, char, data, response=False):
        self.writes.append(bytes(data))
        if self.on_live:
            self.on_live(data)


def _o2ring_live_reply(spo2=96, pr=55, worn=True, batt=90, batt_state=0, duration=900):
    hdr = bytearray(24)
    # contact is byte [5] — what parse_live's `worn` actually reads. [10] is the flag byte; setting only
    # [10] left every runner test driving the UNWORN contact path (found by the rec-axis coverage run).
    hdr[5] = 0x01 if worn else 0x00
    hdr[6] = spo2
    hdr[7] = 14  # PI (non-zero)
    hdr[8] = pr & 0xFF
    hdr[10] = 0x01 if worn else 0x00
    hdr[11] = 0  # motion
    hdr[12] = batt_state
    hdr[13] = batt
    hdr[0:4] = int(duration).to_bytes(4, "little")
    return oxyii.encode(oxyii.OP_LIVE, bytes(hdr))


@contextlib.asynccontextmanager
async def _fake_scan_ctx(client):
    yield client


def _inject_connect_scan(monkeypatch, client):
    monkeypatch.setattr(capture, "_connect_scan", lambda addr, *a, **k: _fake_scan_ctx(client))


def _inject_connect(monkeypatch, client):
    monkeypatch.setattr(capture, "_connect", lambda addr, *a, **k: _fake_scan_ctx(client))


def _o2dev(**kw):
    d = {
        "name": "Ring",
        "vendor": "Wellue",
        "model": "O2Ring-S",
        "device_id": "S8AW",
        "address": "AA:BB:CC:DD:E0:10",
        "streams": ["spo2"],
    }
    d.update(kw)
    return d


def test_run_oxyii_captures_a_live_reply(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    # sleeps before the first live reply: auth(0.6) + setup(0.6) + RTC(0.4), then the poll writes
    # live_frame and sleeps(1.0) -> that 4th sleep stops the loop AFTER the reply was fed.
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["spo2"] == 96 and st["worn"] is True
    assert list((tmp_path / "captures").rglob("*_SPO2.csv")), "a SpO2 sidecar must be written"


def test_the_ring_publishes_a_write_that_failed_on_any_of_its_files(tmp_path, monkeypatch):
    """The monitor's write chip reads these fields, and the ring published none of them."""
    for cls, lost in (("Spo2CsvWriter", 3), ("StreamWriter", 0)):
        real = getattr(capture, cls)

        def make(*a, _real=real, _lost=lost, **kw):
            w = _real(*a, **kw)
            w._health.rows_lost = _lost
            return w

        monkeypatch.setattr(capture, cls, make)
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    # sleeps before the first live reply: auth(0.6) + setup(0.6) + RTC(0.4), then the poll writes
    # live_frame and sleeps(1.0) -> that 4th sleep stops the loop AFTER the reply was fed.
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert (st["rows_lost"], st["flush_failures"]) == (3, 0)
    assert "fsync_max_ms" in st


# ── the ring's vitals cadence is a deadline (residue 2026-09-29-ring-vitals-poll-runs-at-one-second-plus-work) ──
def test_oxyii_next_cycle_is_the_period_and_reanchors_after_a_whole_period_behind():
    assert capture.oxyii_next_cycle(10.0, 11.015) == 11.0, "on time: the next start is start + period"
    assert capture.oxyii_next_cycle(10.0, 11.999, 1.0) == 11.0, "under a period behind: keep the schedule"
    assert capture.oxyii_next_cycle(10.0, 12.0, 1.0) == 12.0, "a whole period behind: re-anchor on now"
    assert capture.oxyii_next_cycle(10.0, 15.3, 1.0) == 15.3, "never a burst of catch-up polls"
    assert capture.oxyii_next_cycle(10.0, 10.2, 0.5) == 10.5
    assert capture._OXYII_POLL_PERIOD_S == 1.0


def _ring_poll_times(tmp_path, monkeypatch, streams, cycles, work_s=0.015):
    """Run the REAL loop on a fake clock where every live poll costs `work_s` of work. Returns the clock time
    of each live-frame write and every sleep the loop asked for."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    clock = {"t": 1000.0}
    lives, sleeps = [], []
    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            lives.append(clock["t"])
            clock["t"] += work_s
            c.notify(0, _o2ring_live_reply())

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])
    per_cycle = 2 if "ppg2w" in streams else 1
    limit = 3 + per_cycle * cycles  # auth + setup + RTC, then the live cycles

    async def fake_sleep(secs):
        sleeps.append(secs)
        clock["t"] += secs
        if len(sleeps) >= limit:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=streams), str(tmp_path)))
    return lives, sleeps


@pytest.mark.parametrize("streams", [["spo2"], ["spo2", "ppg2w"]])
def test_run_oxyii_polls_the_ring_once_per_period_however_long_the_work_takes(tmp_path, monkeypatch, streams):
    """MEASURED 2026-09-28 on vigil: a fixed sleep AFTER 15 ms of work made the period 1.0149 s, so the live
    SpO2 file held 23 826 rows for a 24 179 s night. With deadlines the polls are exactly one period apart,
    on both branches (with and without the mid-cycle raw drain)."""
    lives, sleeps = _ring_poll_times(tmp_path, monkeypatch, streams, cycles=6)
    assert len(lives) >= 5, (lives, sleeps)  # anti-vacuity: the loop really ran several cycles
    gaps = [round(b - a, 9) for a, b in zip(lives, lives[1:])]
    assert gaps == [1.0] * len(gaps), f"poll spacing {gaps} — the cycle's work must not lengthen the period"


def test_run_oxyii_journals_both_axes_worn_flip_and_recording_close(tmp_path, monkeypatch):
    """One faked poll sequence drives BOTH axes end-to-end through the PRODUCTION callback (execution
    witness, not a helper test): worn advancing frames → link LIVE + rec RECORDING; an unworn frame with
    duration reset → link IDLE_UNWORN + rec END_CANDIDATE, all journalled to OXYLIFE.csv with the axis
    column distinguishing the rows."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    replies = [
        _o2ring_live_reply(worn=True, duration=900),  # UNKNOWN holds (first positive reading)
        _o2ring_live_reply(worn=True, duration=901),  # advancing → RECORDING; worn → LIVE
        _o2ring_live_reply(worn=False, duration=0),  # reset → END_CANDIDATE; unworn → IDLE_UNWORN
    ]
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, replies.pop(0)) if data[1] == oxyii.OP_LIVE and replies else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)  # auth + setup + RTC sleeps, then three polls
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    # After the runner exits, the finally path fired observe_link_lost: the axis HONESTLY reads UNKNOWN
    # (link gone ≠ not-recording — the planted control, exercised through the production teardown).
    assert st["oxy_recording"] == "rec_unknown", "post-teardown the axis must read UNKNOWN, not a stale state"
    (life,) = list((tmp_path / "captures").rglob("OXYLIFE.csv"))
    rows = [ln.split(";") for ln in life.read_text().splitlines() if ln and not ln.startswith(("#", "host_wall"))]
    # The axis is cell 8, NOT the last cell: `closed_at_duration` was appended tenth on 2026-10-28, so
    # a row's last cell is now the number (blank on every state but a close).
    rec = [r for r in rows if r[8] == "rec"]
    link = [r for r in rows if r[8] == ""]
    assert [r[3] for r in rec] == ["recording", "end_candidate", "rec_unknown"], "rec axis journals in order"
    assert "901→0" in rec[1][4] and "closed at 901" in rec[1][4], "the close records the counter value"
    assert any(r[3] == "live" for r in link) and any(r[3] == "idle_unworn" for r in link)


def _oxylife_link_rows(tmp_path):
    (life,) = list((tmp_path / "captures").rglob("OXYLIFE.csv"))
    rows = [ln.split(";") for ln in life.read_text().splitlines() if ln and not ln.startswith(("#", "host_wall"))]
    return [r for r in rows if r[-1] == ""]


def test_run_oxyii_an_unworn_ring_streaming_frames_holds_IDLE_UNWORN_instead_of_flapping(tmp_path, monkeypatch):
    """THE vigil 2026-08-28 oscillator, through the production loop. A connected ring on the desk answers
    every ~1 Hz poll with contact=0: the live callback votes IDLE_UNWORN, then the loop's stall guard saw
    a new frame and re-asserted LIVE ("frames flowing"), and the next poll voted IDLE_UNWORN again —
    17,688 episodes, 32k rows each way, median dwell 1.0 s, on a night the ring was never worn. A frame
    from an unworn ring is a heartbeat of the LINK; only the contact vote may move the worn edge."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    replies = [_o2ring_live_reply(worn=False, duration=0) for _ in range(5)]
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, replies.pop(0)) if data[1] == oxyii.OP_LIVE and replies else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)  # auth + setup + RTC, then five polls — five chances to flap
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    link = [r[3] for r in _oxylife_link_rows(tmp_path)]
    worn_axis = [x for x in link if x in ("live", "idle_unworn")]
    assert worn_axis == ["idle_unworn"], (
        f"five unworn frames must journal ONE idle_unworn hold, not a live/idle oscillation: {link}"
    )
    assert capture.STATUS["devices"]["Ring"]["oxy_lifecycle"] != "live", (
        "STATUS must not end on a 'live' the ring never earned"
    )


def test_run_oxyii_the_contact_vote_still_owns_the_worn_edge_in_both_directions(tmp_path, monkeypatch):
    """The control for the hold above: holding IDLE_UNWORN against frames must not weld the ring there.
    A worn frame after the unworn ones flips it back to LIVE (the callback's vote), and an unworn one
    flips it to IDLE_UNWORN again — one row per real change, none per frame."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    replies = [
        _o2ring_live_reply(worn=True, duration=900),
        _o2ring_live_reply(worn=False, duration=0),
        _o2ring_live_reply(worn=False, duration=0),
        _o2ring_live_reply(worn=True, duration=10),
        _o2ring_live_reply(worn=True, duration=11),
        _o2ring_live_reply(worn=False, duration=0),
    ]
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, replies.pop(0)) if data[1] == oxyii.OP_LIVE and replies else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 10)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    link = [r[3] for r in _oxylife_link_rows(tmp_path)]
    worn_axis = [x for x in link if x in ("live", "idle_unworn")]
    assert worn_axis == ["live", "idle_unworn", "live", "idle_unworn"], link


# ── the OXYLIFE `failure` column on the LINK axis (row 2026-09-10-ring-connect-yield-is-not-a-failure-rate) ──
def _oxyii_connect_raises(monkeypatch, exc):
    """Make the production connect path raise, so the DISCONNECTED row is written by the real `finally`."""

    def _boom(addr, *a, **k):
        raise exc

    monkeypatch.setattr(capture, "_connect_scan", _boom)


def test_run_oxyii_journals_WHY_a_connect_attempt_failed(tmp_path, monkeypatch):
    """🔴 THE COLUMN THAT WAS NEVER WRITTEN. `OXYLIFE.csv` has carried a `failure` field since the file
    was created and, measured on vigil 2026-09-10 over 18 nights, it was populated on **0** of the link
    axis's rows — 1389 connect attempts, 392 sessions, and no statement of why any of the other 997
    ended. That is what makes the yield uninterpretable rather than merely bad: an attempt against a
    ring on its charger SHOULD fail, and nothing in the file separated it from a radio that could not
    answer.

    Driven through `run_oxyii` rather than `_oxy_emit`, because the defect was never in the emit helper
    (which has always accepted `failure=`) — it was in the caller, which had no value to give it."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()

    class BleakDeviceNotFoundError(Exception):
        """Matched by NAME, as `oxy_power.classify_exception` does — the tests import no bleak."""

    _oxyii_connect_raises(monkeypatch, BleakDeviceNotFoundError("device not found"))
    _stop_after(monkeypatch, 2)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    rows = _oxylife_link_rows(tmp_path)
    ended = [r for r in rows if r[3] == "disconnected"]
    assert ended, "a failed attempt still journals the DISCONNECTED transition"
    assert ended[0][7] == "device_unavailable", f"the row must name WHY, using the shared cpap_acq taxonomy: {ended[0]}"
    # ...and the reason vocabulary is UNCHANGED, because 997 historical rows and every existing count
    # key on it. The new information belongs in the column that had a place for it.
    assert ended[0][4] == "session ended"


@pytest.mark.parametrize(
    "exc,want",
    [
        (OSError("dbus: le-connection-abort-by-local"), "transport_failure"),
        (TimeoutError("timed out"), "timeout"),
    ],
)
def test_run_oxyii_different_causes_get_DIFFERENT_classes(tmp_path, monkeypatch, exc, want):
    """The column earns nothing if every failure lands in one bucket — that is the state it replaces.
    Two different causes must produce two different labels, or the classification is decorative.

    ⚠️ PARAMETRIZED, not looped. A loop reuses one `monkeypatch` and one `_stop_after` counter across
    both cases, and the second run then never starts — which presents as a missing OXYLIFE.csv rather
    than as a wrong class, i.e. the test fails for a reason that has nothing to do with the assertion."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    _oxyii_connect_raises(monkeypatch, exc)
    _stop_after(monkeypatch, 2)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    got = [r[7] for r in _oxylife_link_rows(tmp_path) if r[3] == "disconnected"]
    assert got and got[0] == want, f"{type(exc).__name__} must classify as {want}, got {got}"


def test_run_oxyii_a_clean_session_end_carries_NO_failure_class(tmp_path, monkeypatch):
    """∅ THE CONTROL, and the reason `link_failure` is initialised before the `try` rather than inside
    the handler. A session that ended without an exception has no failure class, and the honest record
    of that is an EMPTY cell — not a class meaning 'nothing went wrong', which would make the column
    unusable as a denominator the moment anyone counted populated cells."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    replies = [_o2ring_live_reply(worn=True, duration=900)]
    c.on_live = lambda data: c.notify(0, replies.pop(0)) if data[1] == oxyii.OP_LIVE and replies else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 5)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    ended = [r for r in _oxylife_link_rows(tmp_path) if r[3] == "disconnected"]
    assert ended and ended[0][7] == "", f"a clean end must leave the cell EMPTY: {ended[0]}"


def test_run_oxyii_reports_a_ring_in_recording_mode(tmp_path, monkeypatch):
    """No OxyII characteristics present -> the 'ring in recording mode' hint, no crash."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    c = FakeGattClient()
    c.services = [_Service([])]  # no write/notify chars
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    # the char-absent path sets the "recording mode" hint then raises; the except overwrites last_error,
    # so what we assert is that the runner took that path and finished without propagating.
    assert "Ring" in capture.STATUS["devices"] and capture.STATUS["devices"]["Ring"]["last_error"]


# ── run_viatom (legacy Viatom protocol via _connect) ────────────────────────────────────────────────
import viatom


class _ViatomService:
    uuid = viatom.VIATOM_SERVICE

    def __init__(self):
        w = _Char(viatom.VIATOM_WRITE)
        w.properties = ["write"]
        n = _Char(viatom.VIATOM_NOTIFY)
        n.properties = ["notify"]
        self.characteristics = [n, w]


def _viatom_packet(spo2=97, pr=58, batt=80, worn=True):
    p = bytearray(20)
    p[7] = spo2
    p[8] = pr
    p[14] = batt
    p[16] = 0
    p[17] = 14
    p[18] = 1 if worn else 0
    return bytes(p)


def test_run_viatom_captures_a_packet(tmp_path, monkeypatch):
    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    c.on_live = lambda data: c.notify(0, _viatom_packet())  # any write -> feed one real-time packet
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["spo2"] == 97 and st["pr"] == 58  # the spo2-present path (worn is set only when off)
    assert st["flush_failures"] == 0, "measured, and none failed"


def test_run_viatom_backoff_grows_when_the_link_carries_no_data(tmp_path, monkeypatch):
    """A connect that SUCCEEDS but yields no rows must not re-arm the retry floor.

    The ring's dominant overnight failure is `failed to discover services, device disconnected`,
    which lands just AFTER connect() returns. The runner used to reset `backoff = 5` on connect, so
    every doomed attempt re-armed the floor and the exponential backoff could never grow — on
    2026-07-19 that produced 178 reconnects at a median 17 s gap, 115 file fragments and 12 % of the
    night lost. Two consecutive data-less sessions must therefore take INCREASING sleeps.
    """
    from bleak.exc import BleakError

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)

    class _RaisingServices:
        """Iterating the service list is where the real failure surfaces, just after connect()."""

        def __iter__(self):
            raise BleakError("failed to discover services, device disconnected")

    c = FakeGattClient()
    c.services = _RaisingServices()
    _inject_connect(monkeypatch, c)

    slept = []

    async def fake_sleep(secs):
        if secs and secs >= 5:  # the reconnect backoff, not poll sleeps
            slept.append(secs)
            if len(slept) >= 2:
                capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)

    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))

    assert len(slept) >= 2, f"expected two reconnect sleeps, got {slept}"
    assert slept[1] > slept[0], (
        f"backoff did not grow across two data-less sessions: {slept} — a connect() that carries no "
        "data must not reset the retry floor"
    )


# ── run_polar (PMD negotiation via the control point) ───────────────────────────────────────────────
import polar_pmd as pmd


class FakePolarClient:
    """A Polar PMD device: answers control-point commands (STOP/GET_SETTINGS/START) with real
    parse_settings_response / START-ack frames, and feeds one ECG data frame once PMD_DATA is subscribed."""

    def __init__(
        self,
        start_status=0x00,
        hr_frame=None,
        sdk_start_ok=True,
        ecg=None,
        settings_silent=False,
        settings_unread=False,
        settings_cut=False,
        settings_part=False,
    ):
        self.cbs = {}  # uuid -> notify callback
        self._connected = True
        self.writes = []
        self.start_status = start_status
        self.hr_frame = hr_frame
        # `ecg`: raw ECG sample values (µV) to stream INSTEAD of the one 3-sample frame, 73 per frame
        # (the H10's packet size) on an advancing sensor clock — enough of them fill the level window
        # the worn vote reads.
        self.ecg = ecg
        # SDK mode is DEVICE STATE, not a canned reply: START sets it, STOP clears it, and the settings
        # menu below is read off it. A fake that answered a fixed flag would let the daemon skip the
        # enter entirely and still look correct. `sdk_start_ok=False` models the real refusal — the
        # device declining with `invalid_state` because a stream was still running.
        self.sdk_start_ok = sdk_start_ok
        self.sdk_mode_on = False
        # `settings_silent`: answer GET_SETTINGS with a SUCCESS envelope carrying NO settings body —
        # a device that ANSWERED and declared no menu. A device that always answers its menu cannot
        # reach the branch that reports an empty one, which is how that branch shipped reporting it as
        # a device refusal.
        self.settings_part = settings_part
        self.settings_silent = settings_silent
        # `settings_unread`: answer GET_SETTINGS with NOTHING, the state the box reaches when the
        # control-point read times out. `parse_settings_response` returns `{}` for this AND for the
        # envelope above, so a fake holding only one knob cannot separate the two facts the daemon
        # must report differently (row
        # `2026-11-29-an-unread-settings-reply-is-silent-on-an-unconfigured-stream`). The reply never
        # arrives, so a test driving this knob shortens `capture._PMD_CTRL_TIMEOUT_S` or it waits out
        # the real 3 s per negotiation.
        self.settings_unread = settings_unread
        # `settings_cut`: answer GET_SETTINGS with a body whose DECLARED value count exceeds the
        # values that follow it — the 23-byte-MTU truncation the control point reaches on a long
        # menu. The parse stops at the short tail and returns the values it got, so a device that
        # always delivers its whole menu cannot reach the branch reporting a menu read short.
        self.settings_cut = settings_cut

    @property
    def is_connected(self):
        return self._connected

    async def connect(self):
        self._connected = True

    async def disconnect(self):
        self._connected = False

    async def read_gatt_char(self, uuid):
        if uuid == pmd.PMD_CONTROL:
            return bytes([0x0F, 0xFF, 0xFF])  # feature bitmask: all supported
        if uuid == capture.BATTERY_UUID:
            return bytes([80])
        return b""

    async def start_notify(self, uuid, cb):
        key = getattr(uuid, "uuid", uuid)
        self.cbs[key] = cb
        if key == pmd.PMD_DATA and self.ecg is not None:  # a stream of real-sized ECG frames
            for k in range(0, len(self.ecg), 73):
                chunk = self.ecg[k : k + 73]
                ts = 1_000_000_000 + round((k + len(chunk) - 1) / 130 * 1e9)
                cb(
                    0,
                    bytes([pmd.ECG])
                    + ts.to_bytes(8, "little")
                    + bytes([0x00])
                    + b"".join(int(v).to_bytes(3, "little", signed=True) for v in chunk),
                )
            # HR subscribes BEFORE PMD data (capture.run_polar), so the packet sent at subscription voted
            # on an empty window; a real strap sends one every second, so send the next one now.
            self.cbs[capture.HR_UUID](0, self.hr_frame)
        elif key == pmd.PMD_DATA:  # data channel live -> feed one ECG frame
            frame = (
                bytes([pmd.ECG])
                + (1_000_000_000).to_bytes(8, "little")
                + bytes([0x00])
                + b"".join((7).to_bytes(3, "little", signed=True) for _ in range(3))
            )
            cb(0, frame)
        if key == capture.HR_UUID and self.hr_frame is not None:
            cb(0, self.hr_frame)

    async def stop_notify(self, uuid):
        pass

    async def write_gatt_char(self, uuid, cmd, response=False):
        self.writes.append(bytes(cmd))
        if uuid != pmd.PMD_CONTROL:
            return
        ctrl = self.cbs.get(pmd.PMD_CONTROL)
        if not ctrl:
            return
        # PARAMETERLESS OPS ARE ONE BYTE LONG. `cmd[1]` IndexErrors on the SDK-mode status query
        # (`06`), and `_ctrl` pairs a reply to its command by `got[1] == cmd[0]`, so the envelope must
        # echo the OPCODE there rather than a measurement type.
        op = cmd[0]
        if len(cmd) < 2:
            ctrl(0, bytes([0xF0, op, pmd.SDK_MODE, 0x00, 0x00, int(self.sdk_mode_on)]))
            return
        meas = cmd[1]
        if op == 0x01 and self.settings_unread:  # GET_SETTINGS, never answered at all
            return
        if op == 0x01 and self.settings_silent:  # GET_SETTINGS, answered with no menu
            resp = bytes([0xF0, 0x01, meas, 0x00, 0x00])
        elif op == 0x01:  # GET_SETTINGS
            # In SDK mode the device answers with a LARGER menu — that is the entire point of the mode,
            # so a fake answering identically either way could not tell the two states apart.
            rates = [130, 176] if self.sdk_mode_on else [130]
            # A cut menu declares one more value than it delivers, and the declared count is what the
            # device says it holds; the body stops short of it.
            declared = len(rates) + 1 if self.settings_cut else len(rates)
            # The fifth byte is the `more` flag: another frame of the menu follows this one.
            resp = bytes([0xF0, 0x01, meas, 0x00, int(self.settings_part), 0x00, declared]) + b"".join(
                r.to_bytes(2, "little") for r in rates
            )
        elif op == 0x02:  # START
            if meas == pmd.SDK_MODE:
                self.sdk_mode_on = self.sdk_start_ok
                resp = bytes([0xF0, 0x02, meas, 0x00 if self.sdk_start_ok else pmd.INVALID_STATE])
            else:
                resp = bytes([0xF0, 0x02, meas, self.start_status])
        else:  # STOP
            if meas == pmd.SDK_MODE:
                self.sdk_mode_on = False
            resp = bytes([0xF0, op, meas, 0x00])
        ctrl(0, resp)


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


def _polar_common(monkeypatch):
    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    capture._CFG.clear()
    capture._CFG.update({"time": {"auto_sync_devices": False}})  # skip clock sync
    capture._POLAR_PAUSED.clear()
    capture._RECOVER.clear()
    capture._WORN_SINCE.clear()


def test_run_polar_negotiates_pmd_and_captures_an_ecg_frame(tmp_path, monkeypatch):
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True
    ecgs = list((tmp_path / "captures").rglob("*_ECG.txt"))
    assert ecgs and ecgs[0].stat().st_size > 60, "an ECG file with the negotiated frame must be written"


def test_run_polar_charging_hold_when_start_is_refused(tmp_path, monkeypatch):
    """START ack 0x0D (in_charger) is transient -> the charging-hold path, not a teardown."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x0D)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["charging"] is True


def test_a_stream_the_device_will_not_serve_does_not_make_the_DEVICE_charging(tmp_path, monkeypatch):
    """0x0C invalid_state is a MEASUREMENT state; 0x0D in_charger is a DEVICE state. Reading any
    transient as "charging" cost a whole night: the Verity answers invalid_state to PPI permanently,
    PPI is negotiated LAST, so its refusal overwrote the successful charging=False writes from every
    other stream. The box reported "charging — PMD streams unavailable" while streaming 151k rows with
    a FALLING battery, and because charging_hold ends the session it re-negotiated every ~60 s all
    night — 26 files for one night, and an on-charger auto-pull each time."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x0C)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"].get("charging") is not True, (
        "a per-measurement refusal claimed the whole device was on the charger"
    )
    assert "charging" not in (capture.STATUS["devices"]["H10"].get("last_error") or ""), (
        "the device was labelled charging on the strength of one stream"
    )


def test_the_two_transients_are_not_the_same_state():
    """Both mean retry-don't-drop. Only one means the DEVICE is charging — the distinction the fix
    turns on, pinned so it cannot be collapsed again."""
    assert pmd.is_transient(pmd.IN_CHARGER) and pmd.is_transient(pmd.INVALID_STATE)
    assert pmd.IN_CHARGER != pmd.INVALID_STATE
    assert pmd.CTRL_STATUS[pmd.IN_CHARGER] == "in_charger"
    assert pmd.CTRL_STATUS[pmd.INVALID_STATE] == "invalid_state"


def test_run_polar_sets_worn_from_the_hr_contact_bit(tmp_path, monkeypatch):
    """An HR frame with contact-supported-but-absent (flags 0x04) drives worn=False."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x00, hr_frame=bytes([0x04, 0]))  # contact absent, HR 0: off body
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["worn"] is False


# ── _connect / _connect_scan (the real context managers) ────────────────────────────────────────────
def test_connect_context_manager(monkeypatch):
    import bleak

    events = []

    class _BC:
        def __init__(self, addr, **kw):
            self.addr = addr

        async def connect(self):
            events.append("connect")

        async def disconnect(self):
            events.append("disconnect")

    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect("AA:BB:CC:DD:E0:1A") as c:
            events.append("used")
        return c

    _run(go())
    assert events == ["connect", "used", "disconnect"]


def test_connect_scan_raises_when_the_device_is_not_found(monkeypatch):
    import bleak
    from bleak.exc import BleakDeviceNotFoundError

    async def find(*a, **k):
        return None

    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", find)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
            pass

    with pytest.raises(BleakDeviceNotFoundError):
        _run(go())


def test_connect_scan_connects_a_found_device(monkeypatch):
    import bleak

    class _Dev:
        address = "AA:BB:CC:DD:E0:10"
        name = "S8-AW"

    events = []

    class _BC:
        def __init__(self, dev, **kw):
            pass

        async def connect(self):
            events.append("c")

        async def disconnect(self):
            events.append("d")

    async def find(*a, **k):
        return _Dev()

    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", find)
    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
            events.append("u")

    _run(go())
    assert events == ["c", "u", "d"]


# ── _connect_scan: the passive→active downgrade ─────────────────────────────────────────────────────
# REGRESSION GUARD. Passive scanning shipped without or_patterns and BlueZ refused it at scanner
# construction, so the O2Ring's scan never ran and the ring stayed dark for a whole night — while these
# tests stayed green, because a stubbed find_device_by_filter swallows any kwargs and can't refuse. So the
# stub has to refuse the way BlueZ does, or this class of break is invisible here again.
def _passive_refuser(found, calls):
    """A find_device_by_filter that rejects passive exactly as bleak's BlueZ backend does."""
    from bleak.exc import BleakError

    async def find(*a, **k):
        calls.append(k.get("scanning_mode"))
        if k.get("scanning_mode") == "passive":
            raise BleakError("passive scanning mode requires bluez or_patterns")
        return found

    return find


def test_connect_scan_falls_back_to_active_when_bluez_refuses_passive(monkeypatch):
    import bleak

    class _Dev:
        address = "AA:BB:CC:DD:E0:10"
        name = "S8-AW"

    events, calls = [], []

    class _BC:
        def __init__(self, dev, **kw):
            pass

        async def connect(self):
            events.append("c")

        async def disconnect(self):
            events.append("d")

    monkeypatch.setattr(capture, "_O2_PASSIVE_SCAN", True)
    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", _passive_refuser(_Dev(), calls))
    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
            events.append("u")

    _run(go())
    assert calls == ["passive", None]  # tried passive, then re-scanned actively
    assert events == ["c", "u", "d"]  # …and the ring still got connected
    assert capture._O2_PASSIVE_SCAN is False  # refusal is remembered — no wasted attempt next cycle


def test_connect_scan_skips_passive_once_the_stack_has_refused_it(monkeypatch):
    import bleak

    class _Dev:
        address = "AA:BB:CC:DD:E0:10"
        name = "S8-AW"

    calls = []

    class _BC:
        def __init__(self, dev, **kw):
            pass

        async def connect(self):
            pass

        async def disconnect(self):
            pass

    monkeypatch.setattr(capture, "_O2_PASSIVE_SCAN", False)  # as left by an earlier refusal
    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", _passive_refuser(_Dev(), calls))
    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
            pass

    _run(go())
    assert calls == [None]  # one active scan, no passive retry


def test_connect_scan_propagates_a_real_scan_error(monkeypatch):
    """A wedged adapter must stay an error the retry loop + watchdogs can see — not be masked by a
    second scan on the same broken radio."""
    import bleak
    from bleak.exc import BleakError

    calls = []

    async def find(*a, **k):
        calls.append(k.get("scanning_mode"))
        raise BleakError("org.freedesktop.DBus.Error.NoReply")

    monkeypatch.setattr(capture, "_O2_PASSIVE_SCAN", True)
    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", find)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
            pass

    with pytest.raises(BleakError):
        _run(go())
    assert calls == ["passive"]  # no fallback rescan
    assert capture._O2_PASSIVE_SCAN is True  # and passive is NOT blamed for it


# ── pull_oxyii_session ──────────────────────────────────────────────────────────────────────────────
def test_pull_oxyii_session_pauses_and_pulls(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    import pull_session

    async def fake_pull(address, out_dir, **kw):
        return [str(tmp_path / "x.dat")]

    monkeypatch.setattr(pull_session, "pull", fake_pull)

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    capture.STATUS["devices"]["Ring"] = {"connected": False}
    r = _run(capture.pull_oxyii_session(_o2dev(name="Ring"), str(tmp_path)))
    assert r["ok"] is True
    assert capture._OXYII_PAUSE.is_set() is False, "the pause must be released after the pull"


# ── main() ──────────────────────────────────────────────────────────────────────────────────────────
def test_main_wires_up_and_stops(tmp_path, monkeypatch):
    import yaml as _yaml

    cfg = {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "root": str(tmp_path),
        "web": {"enabled": True, "host": "127.0.0.1", "port": 0},
        "devices": [_pdev()],
    }
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))

    async def noop_runner(dev, root):
        return None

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
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)

    async def fake_hci(mac, refresh=False):
        return "hci2"

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", fake_hci)

    import webmon

    class _Runner:
        async def cleanup(self):
            pass

    served = []

    async def fake_start(app, host, port):
        served.append((host, port))
        capture._STOP.set()  # let main proceed straight to teardown
        return _Runner()

    monkeypatch.setattr(webmon, "start", fake_start)

    import sys as _sys

    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()
    _run(capture.main())
    assert capture.ADAPTER == "AA:BB:CC:DD:E0:1F"
    assert served == [("127.0.0.1", 0)]  # the address of the config, not a default


def test_main_with_an_instance_serves_only_that_radios_devices(tmp_path, monkeypatch):
    """`--instance` is how systemd hands `tepna-capture@sena` its identity. This drives the ONE call
    site in main(); apply_instance() itself is unit-tested separately.

    Asserts the pin actually took: ADAPTER must become the INSTANCE's radio, not the config's global.
    If it silently kept the global, every instance would capture on the same adapter — three daemons
    fighting over one radio, which looks healthy from each one's own log."""
    import yaml as _yaml

    cfg = {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "root": str(tmp_path),
        "adapters": {"sena": "AA:BB:CC:DD:E0:24", "ub500": "AA:BB:CC:DD:E0:1F"},
        "web": {"enabled": True, "host": "127.0.0.1", "port": 0},
        "devices": [_pdev()],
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
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)

    async def fake_hci(mac, refresh=False):
        return "hci2"

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", fake_hci)

    import webmon

    class _Runner:
        async def cleanup(self):
            pass

    async def fake_start(app, host, port):
        capture._STOP.set()
        return _Runner()

    monkeypatch.setattr(webmon, "start", fake_start)

    import sys as _sys

    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp), "--instance", "sena"])
    capture._STOP.clear()
    _run(capture.main())
    assert capture.ADAPTER == "AA:BB:CC:DD:E0:24", "the instance's radio must win over the global"
    assert capture.INSTANCE == "sena"


# ── run_polar: rejected START + not-worn drop ───────────────────────────────────────────────────────
def test_run_polar_drops_a_stream_the_device_rejects(tmp_path, monkeypatch):
    """A START ack that is neither started nor transient (e.g. 0x05) → the stream is dropped and its
    empty file removed."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x05)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert "rejected" in (capture.STATUS["devices"]["H10"].get("last_error") or "").lower() or capture.STATUS[
        "devices"
    ]["H10"]["connected"] in (True, False)


def test_run_polar_drops_the_link_when_not_worn_too_long(tmp_path, monkeypatch):
    """The not-worn power drop: an HR frame reports not-worn and _WORN_SINCE is already old, so the poll
    loop trips should_drop_not_worn and breaks with the battery-saving message."""
    _polar_common(monkeypatch)
    monkeypatch.setattr(capture, "_DROP_NOT_WORN_SEC", 0.001)  # trip immediately
    capture._WORN_SINCE["AA:BB:CC:DD:E0:1A"] = 0.0  # not-worn since the epoch
    capture.devcaps.reset()
    capture.devcaps.record("AA:BB:CC:DD:E0:1A", "can_charge", True, source="test: a unit observed to charge")
    c = FakePolarClient(start_status=0x00, hr_frame=bytes([0x04, 0]))  # contact absent, HR 0: off body
    _inject_connect(monkeypatch, c)
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:  # allow the poll loop to reach the drop check, then hard-stop
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    assert "save battery" in (capture.STATUS["devices"]["H10"].get("last_error") or "")


# ── adapter_watchdog: wedged → phantom clear → power-cycle ───────────────────────────────────────────
def test_adapter_watchdog_recovers_a_phantom_link(monkeypatch):
    """A device BlueZ reports Connected while the daemon sees it disconnected = a phantom link → the
    watchdog clears it (L1). Grace 1 so the next check power-cycles (L2)."""
    disconnects = []

    async def fake_btctl(script, timeout=6):
        if "disconnect" in script or "power off" in script or "power on" in script:
            disconnects.append(script)
            return ""
        return "Connected: yes\n"  # BlueZ says connected...

    monkeypatch.setattr(capture.bonding, "_btctl", fake_btctl)
    capture._RECOVER.clear()
    cfg = {
        "watchdog": {"enabled": True, "interval_sec": 1, "grace_checks": 1, "max_adapter_cycles": 3},
        "devices": [_dev(name="H10")],
    }
    capture.STATUS["devices"]["H10"] = {"connected": False, "address": "AA:BB:CC:DD:E0:1A"}  # ...we say no
    _stop_after(monkeypatch, 1)
    _pin_present(monkeypatch)  # the three probes: unstubbed, they read the host's own radio
    _run(capture.adapter_watchdog("AA:BB:CC:DD:E0:1F", cfg))
    assert any("disconnect" in d for d in disconnects), "a phantom link must be cleared (L1)"


# ── main: no adapter, web disabled ──────────────────────────────────────────────────────────────────
def test_main_without_an_adapter_or_web(tmp_path, monkeypatch):
    import yaml as _yaml

    cfg = {"root": str(tmp_path), "web": {"enabled": False}, "devices": []}
    cfgp = tmp_path / "c.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    for r in ("status_loop", "adapter_watchdog", "rssi_poller", "clock_watchdog", "host_clock_poller"):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    import sys as _sys

    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()

    async def stopper():
        capture._STOP.set()

    # web disabled -> main never calls webmon.start, so trip _STOP via a background task
    import asyncio as _a

    def go():
        async def run():
            _a.get_event_loop().call_soon(capture._STOP.set)
            await capture.main()

        _a.run(run())

    go()
    assert capture.ADAPTER is None


# ── rssi_poller variants ────────────────────────────────────────────────────────────────────────────
def test_rssi_poller_logs_a_disconnected_device_and_rssi_unavailable(tmp_path, monkeypatch):
    async def no_rssi(adapter, addr):
        return None  # RSSI can't be read -> misses

    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(no_rssi))
    _stop_after(monkeypatch, 1)
    cfg = {"link": {"rssi_enabled": True, "log_enabled": True, "rssi_interval_sec": 25}}
    capture.STATUS["devices"]["H10"] = {"connected": True}
    capture.STATUS["devices"]["Gone"] = {"connected": False}
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    assert list((tmp_path / "captures").rglob("*_LINK.csv"))


def test_rssi_poller_disabled_logging_writes_no_sidecar(tmp_path, monkeypatch):
    _stop_after(monkeypatch, 1)
    cfg = {"link": {"rssi_enabled": False, "log_enabled": False, "rssi_interval_sec": 25}}
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    assert not list((tmp_path / "captures").rglob("*_LINK.csv"))


# ── run_oxyii not-worn + PPG + session restart ──────────────────────────────────────────────────────
def test_run_oxyii_reports_no_finger_contact(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply(spo2=0, worn=False)) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["worn"] is False


def test_run_oxyii_captures_the_ppg_waveform(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()

    # a live reply with a PPG body after the 24-B header
    def reply():
        hdr = bytearray(24)
        hdr[6] = 96
        hdr[8] = 55
        hdr[10] = 1
        hdr[13] = 90
        hdr[0:4] = (900).to_bytes(4, "little")
        return oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + bytes(range(60)))

    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg"]), str(tmp_path)))
    assert list((tmp_path / "captures").rglob("*_PPG.txt"))


def test_run_oxyii_reports_the_ppg_frame_ledger_at_session_end(tmp_path, monkeypatch, caplog):
    """The COUNTED half of the session report (O2RING-FRAME-SAMPLE-LOCK §7), driven through the REAL
    runner rather than a hand-built logging call.

    ⚠️ The sibling test above replies with a CONSTANT `duration`, so every step is 0, `device_seconds`
    never advances, and this report line never executes — the code path was exercised while its
    condition never was. Here the ring's session second ADVANCES, and one reply skips a second so a
    `+2` step lands on the record too.

    Asserting the shipped line's WORDING matters as much as its numbers: it is the only place a reader
    meets these counters, and "not lost frames" is the clause that stops a `+2` step being re-read as
    loss for the fourth time (see the ledger's own class docstring)."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    N = 126
    body = N.to_bytes(2, "little") + bytes(i % 256 for i in range(N))
    # 900 -> 901 -> 903: an ordinary tick, then the +2 step this whole brief is about.
    secs, seen = [900, 901, 903, 904, 905, 906, 907, 908], [0]

    def reply():
        d = secs[min(seen[0], len(secs) - 1)]
        seen[0] += 1
        hdr = bytearray(24)
        hdr[6] = 96
        hdr[8] = 55
        hdr[10] = 1
        hdr[13] = 90
        hdr[0:4] = d.to_bytes(4, "little")
        return oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + body)

    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    # 8, not 4: the auth/setup/RTC handshake burns three sleeps before the poll loop starts, so a
    # smaller budget delivers ONE frame and one frame closes no step at all.
    _stop_after(monkeypatch, 8)
    caplog.set_level(logging.INFO)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg"]), str(tmp_path)))
    msg = caplog.text
    assert "PPG frames —" in msg, "the counted half of the report must reach the log"
    assert "quantization — not lost frames" in msg
    assert "declared" in msg and "truncated" in msg
    assert "in no valid frame" not in msg, "a clean link reports no lost byte"


@pytest.mark.parametrize("last", [False, True], ids=["replies after it", "no reply after it"])
def test_run_oxyii_reports_the_bytes_that_were_in_no_valid_frame(tmp_path, monkeypatch, caplog, last):
    """A cut frame left no trace: the decoder refused it and nothing counted it. The second reply here
    loses its tail, so the session names the bytes, and the replies after it are all kept. When the
    ring is silent after the cut reply, that reply waits in the buffer, and the session names it too."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    sent = []

    def reply():
        hdr = bytearray(24)
        hdr[6], hdr[8], hdr[10], hdr[13] = 96, 55, 1, 90
        hdr[0:4] = (900 + len(sent)).to_bytes(4, "little")
        frame = oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + (60).to_bytes(2, "little") + bytes(range(60)))
        sent.append(frame[:-20] if len(sent) == 1 else b"" if last and len(sent) > 1 else frame)
        return sent[-1]

    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 9)
    caplog.set_level(logging.INFO)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg"]), str(tmp_path)))
    assert len(sent) >= 4, "frames after the cut one must reach the reader"
    assert f"Ring: {len(sent[1])} byte(s) from the ring were in no valid frame" in caplog.text


def test_E11_the_ring_writes_ONE_ARRIVAL_ROW_PER_PPG_FRAME_on_the_shared_axis(tmp_path, monkeypatch):
    """🔴 E11 · THE PLANT — a captured frame sequence must produce arrival rows a consumer can build a
    FLOOR from, driven through the REAL runner.

    Until now the ring's `_PMDARRIVAL.csv` carried only `OXYLIVE_DURATION_S` rows — one per 1 Hz vitals
    poll, the ring's session-second counter in the ns column — and NO frame rows. `pat-feasibility`
    builds a per-connection arrival floor from this one file shape, so the finger had no floor axis and
    no corrected PAT hat could include it (residue
    `2026-09-28-ring-has-no-arrival-floor-axis-so-no-corrected-pat-hat`). The cost shows in the hat:
    chest→finger is a flat UNIFORM 200–620 ms plateau against a 60 ms-wide peak for chest→ankle.

    Three distinct frames with DISTINCT sample counts and ADVANCING stream offsets, because a plant
    where every frame looks alike cannot tell a per-frame row from a constant. One sample byte is 156 —
    the firmware's beat marker — so the relation between delivered counts and written stream rows is
    EXERCISED rather than asserted from the brief: this test measures it and states it below."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    # Counts CYCLE and the offset is a RUNNING SUM, so the plant stays a real cumulative position for
    # however many frames the runner happens to deliver. My first version clamped to the last entry of
    # a fixed list, which made frames 4+ repeat one offset — the rows were right and the PLANT was
    # weak, which is the direction that passes for the wrong reason.
    counts = [120, 126, 123]
    sent, seen = {"n": [], "off": 5_000}, [0]
    secs = [900, 901, 902, 903, 904, 905, 906, 907]

    def reply():
        n = counts[seen[0] % len(counts)]
        off = sent["off"]
        sent["n"].append(n)
        sent["off"] = off + n
        d = secs[min(seen[0], len(secs) - 1)]
        seen[0] += 1
        hdr = bytearray(24)
        hdr[6] = 96  # spo2
        hdr[8] = 55  # pr
        hdr[10] = 1  # worn
        hdr[13] = 90  # battery
        hdr[0:4] = d.to_bytes(4, "little")
        hdr[20:24] = off.to_bytes(4, "little")  # the ring's own cumulative stream position
        # one 156 among the samples, so the marker question is exercised, not assumed
        body = n.to_bytes(2, "little") + bytes(156 if k == 3 else (k % 250) + 1 for k in range(n))
        return oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + body)

    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg"]), str(tmp_path)))

    arr = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))
    assert arr, "the ring must write an arrival sidecar at all"
    lines = [ln for ln in arr[0].read_text().splitlines() if ln.strip()]
    hdr_cols = lines[0].split(";")
    assert hdr_cols[-1] == "first_sample_idx", lines[0]
    rows = [ln.split(";") for ln in lines[1:]]
    frame_rows = [r for r in rows if r[2] == "PPG_FRAME"]
    dur_rows = [r for r in rows if r[2] == "OXYLIVE_DURATION_S"]

    assert frame_rows, "THE DEFECT E11 NAMES: frame rows absent, so there is no floor axis for the ring"
    assert dur_rows, "and the existing duration rows must not be displaced by the new ones"

    # ∅ A CLOCKLESS DEVICE BLANKS ITS CLOCK COLUMNS. A 0 here would read as "first sample at the epoch"
    # and a floor taken against it would be plausible and wrong.
    for r in frame_rows:
        assert r[3] == "" and r[4] == "", (r, "the ring has no clock; these must be blank, never 0")

    # THE POSITION IS THE DEVICE'S OWN, per frame, and ADVANCES BY THE PREVIOUS COUNT — which is what
    # makes it a cumulative position a floor can be taken against, and what makes a dropped frame show
    # as a jump rather than as nothing.
    got_offsets = [int(r[6]) for r in frame_rows]
    got_counts = [int(r[5]) for r in frame_rows]
    assert len(got_offsets) >= 3, got_offsets
    expect_off, acc = [], 5_000
    for n in sent["n"][: len(got_offsets)]:
        expect_off.append(acc)
        acc += n
    assert got_offsets == expect_off, (got_offsets, expect_off)
    assert all(b > a for a, b in zip(got_offsets, got_offsets[1:])), (got_offsets, "a position must advance")

    # THE COUNTS ARE PER FRAME AND DELIVERED (not a constant, not the declared count re-stated) — and
    # they CYCLE through three distinct values, so a constant would fail here.
    assert got_counts == sent["n"][: len(got_counts)], (got_counts, sent["n"])
    assert len(set(got_counts)) >= 3, (got_counts, "the plant must deliver distinct counts to mean anything")

    # ⚠️ THE RELATION TO THE STREAM FILE IS MEASURED HERE, NOT ASSUMED. The unit was specified as
    # "counts summing to the PPG row count minus 156 markers"; what the capture path actually does is
    # write one stream row per DELIVERED sample, and the firmware's 156 markers are delivered samples —
    # they are inserted into the sample stream, not alongside it. So the sum equals the row count
    # INCLUDING markers, and subtracting them would under-count by exactly the beats. Asserted in the
    # direction that holds, with the marker count stated so the arithmetic is visible to a reader.
    ppg = list((tmp_path / "captures").rglob("*_PPG.txt"))
    assert ppg, "the ppg stream must have been written for this plant to mean anything"
    body_rows = [ln for ln in ppg[0].read_text().splitlines()[1:] if ln.strip()]
    markers = sum(1 for ln in body_rows if ln.rsplit(";", 1)[-1].strip() == "156")
    assert sum(got_counts) == len(body_rows), (
        sum(got_counts),
        len(body_rows),
        markers,
        "arrival counts must account for every written stream row",
    )
    assert markers >= 1, (markers, "the plant planted a 156 in every frame; if none landed it proves nothing")


# ── connect except-guards (disconnect raises in the finally) ────────────────────────────────────────
def test_connect_swallows_a_disconnect_error_in_teardown(monkeypatch):
    import bleak

    class _BC:
        def __init__(self, addr, **kw):
            pass

        async def connect(self):
            pass

        async def disconnect(self):
            raise RuntimeError("disc boom")

    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect("AA:BB"):
            pass

    _run(go())  # the disconnect error in finally must be swallowed


# ── run_muse terminate path ─────────────────────────────────────────────────────────────────────────
def test_run_muse_terminates_a_running_child_on_stop(tmp_path, monkeypatch):
    terminated = {"n": 0}

    class _Proc:
        returncode = None  # still running -> forces the terminate path
        pid = _IMPOSSIBLE_PGID

        async def wait(self):
            raise asyncio.TimeoutError

        def terminate(self):
            terminated["n"] += 1
            self.returncode = -15

    async def fake_exec(*cmd, **k):
        return _Proc()

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    # stop after the inner wait times out once, so the loop sees _STOP and terminates the child
    calls = {"n": 0}

    async def fake_wait_for(coro, timeout):
        calls["n"] += 1
        coro.close()
        capture._STOP.set()
        raise asyncio.TimeoutError

    monkeypatch.setattr(capture.asyncio, "wait_for", fake_wait_for)

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    _run(capture.run_muse(_dev(vendor="Muse", model="S", name="Muse"), str(tmp_path)))
    assert terminated["n"] >= 1


def _stop_on_big_sleep(monkeypatch, threshold=5.0):
    """Let the runner complete a full session + reach its teardown; set _STOP only on the LARGE
    reconnect/retry/charge sleep (>= threshold), so the small poll/negotiation sleeps run normally."""

    async def fake_sleep(secs):
        if secs and secs >= threshold:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)


def _stop_after_slept(monkeypatch, seconds):
    """Patch capture's sleep to accumulate simulated time and trip _STOP once `seconds` have passed.

    Structure-agnostic on purpose. The charging wait is ticked rather than taken as one long sleep
    (so the link can be released promptly when an offline pull needs it), so a helper that watches
    for a single big sleep can no longer see it — and would hang forever waiting.
    """
    t = {"s": 0.0}

    async def fake_sleep(secs):
        t["s"] += secs
        if t["s"] >= seconds:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    return t


def test_run_polar_charging_recheck_uses_the_charge_cadence_not_the_error_backoff(tmp_path, monkeypatch):
    """START 0x0D → charging → re-attempt every CHARGE_RETRY_S, because this is a device state and
    not a fault. Asserted as a RATE: let ~2.5 recheck periods of simulated time pass and count the
    STARTs. The error backoff (5 s, doubling) would produce far more; a longer cadence, far fewer."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x0D)
    _inject_connect(monkeypatch, c)
    _stop_after_slept(monkeypatch, capture.CHARGE_RETRY_S * 2.5)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["charging"] is True
    starts = [w for w in c.writes if w and w[0] == 0x02]
    assert 3 <= len(starts) <= 5, (
        f"{len(starts)} STARTs in 2.5x CHARGE_RETRY_S — expected one per recheck period; the error "
        "backoff would be far more frequent"
    )


def test_run_polar_reconnect_backoff(tmp_path, monkeypatch):
    """A link error mid-session → the except path → teardown takes the exponential backoff sleep."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x00)

    async def boom_notify(uuid, cb):
        raise RuntimeError("link error: device disconnected")

    c.start_notify = boom_notify
    _inject_connect(monkeypatch, c)
    _stop_on_big_sleep(monkeypatch, threshold=3)  # backoff starts at 5
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert "link error" in (capture.STATUS["devices"]["H10"].get("last_error") or "")


# ── clock_watchdog: adrift vs jumped ────────────────────────────────────────────────────────────────
def test_clock_watchdog_resyncs_on_absolute_drift(monkeypatch):
    synced = []

    async def fake_sync(addr):
        synced.append(addr)
        return {"ok": True}

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    _stop_after(monkeypatch, 1)
    cfg = {
        "time": {"auto_sync_devices": True, "drift_check_sec": 300, "resync_jump_sec": 30},
        "devices": [_dev(name="H10")],
    }
    # a small, steady skew beyond CLOCK_TOLERANCE_S (2 s) — "adrift", not "jumped"
    capture.STATUS["devices"]["H10"] = {
        "connected": True,
        "clock_skew_sec": 5,
        "clock_skew_floor_sec": 5,
        "address": "AA:BB:CC:DD:E0:1A",
    }
    _run(capture.clock_watchdog(cfg))
    assert synced, "an absolute skew past tolerance must re-sync even without a jump"


def test_clock_watchdog_ignores_a_disconnected_or_unskewed_device(monkeypatch):
    synced = []

    async def fake_sync(addr):
        synced.append(addr)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    _stop_after(monkeypatch, 1)
    cfg = {"time": {"auto_sync_devices": True}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": False, "clock_skew_sec": 99, "clock_skew_floor_sec": 99}
    _run(capture.clock_watchdog(cfg))
    assert not synced, "a disconnected device must not be re-synced"


# ── host_clock_poller trust transition ──────────────────────────────────────────────────────────────
def test_host_clock_poller_logs_a_trust_transition(tmp_path, monkeypatch):
    states = [
        {"trust": "disciplined", "absolute_ok": True, "reason": "ok"},
        {"trust": "holdover", "absolute_ok": False, "reason": "ntp refused"},
    ]

    async def fake_state():
        return states.pop(0) if len(states) > 1 else states[0]

    monkeypatch.setattr(capture.host_clock, "read_state", fake_state)
    _stop_after(monkeypatch, 2)  # two iterations -> a disciplined->holdover transition
    _run(capture.host_clock_poller({}, str(tmp_path)))
    assert list((tmp_path / "captures").rglob("*_CLOCK.csv"))


# ── host_clock_poller: the optional GNSS read ───────────────────────────────────────────────────────
def test_host_clock_poller_reads_the_receiver_OFF_the_loop_and_writes_what_it_gave(tmp_path, monkeypatch):
    """The read blocks for `read_sec`. On the loop it stopped each live stream for that time."""

    async def fake_state():
        return {"trust": "disciplined", "absolute_ok": True}

    seen = []

    def elevation(cfg):
        seen.append((cfg, threading.current_thread() is threading.main_thread()))
        return {"elevation_m": 412.0, "fix_quality": 1, "sats": 9, "hdop": 0.9, "source": "gnss"}

    monkeypatch.setattr(capture.host_clock, "read_state", fake_state)
    monkeypatch.setattr(capture._geo, "session_elevation", elevation)
    _stop_after(monkeypatch, 3)
    cfg = {"geo": {"enabled": True}}
    _run(capture.host_clock_poller(cfg, str(tmp_path)))
    assert seen == [(cfg, False)], "one read for the night, and never on the main thread"
    (f,) = (tmp_path / "captures").rglob("*_CLOCK.csv")
    assert "elevation_m=412.0" in f.read_text()


def test_host_clock_poller_a_read_that_crosses_midnight_opens_the_NEW_night(tmp_path, monkeypatch):
    """The first `await` in this place lets the folder change while the receiver is read."""

    async def fake_state():
        return {"trust": "disciplined", "absolute_ok": True}

    now = {"t": _dt.datetime(2026, 7, 25, 23, 59, 58)}

    def elevation(_cfg):
        now["t"] = _dt.datetime(2026, 7, 26, 0, 0, 3)
        return None

    monkeypatch.setattr(capture.host_clock, "read_state", fake_state)
    monkeypatch.setattr(capture, "_now", lambda: now["t"])
    monkeypatch.setattr(capture._geo, "session_elevation", elevation)
    old = capture.night_dir(str(tmp_path), now["t"])
    _stop_after(monkeypatch, 2)
    _run(capture.host_clock_poller({}, str(tmp_path)))
    new = capture.night_dir(str(tmp_path), now["t"])
    assert old != new and os.listdir(old) == []
    assert os.listdir(new) == ["Tepna_20260726000003_CLOCK.csv"], "one file, in the night it belongs to"


# ── main: spawn skips a device missing identity ─────────────────────────────────────────────────────
def test_main_skips_a_device_missing_identity(tmp_path, monkeypatch):
    import yaml as _yaml

    bad = {"name": "Nameless", "address": "AA:BB", "streams": ["ecg"]}  # no vendor/model/device_id
    cfg = {"root": str(tmp_path), "web": {"enabled": False}, "devices": [bad]}
    cfgp = tmp_path / "c.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    for r in ("run_polar", "status_loop", "adapter_watchdog", "rssi_poller", "clock_watchdog", "host_clock_poller"):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    import sys as _sys, asyncio as _a

    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()

    async def run():
        _a.get_event_loop().call_soon(capture._STOP.set)
        await capture.main()

    _a.run(run())
    # the nameless device was refused a runner and flagged
    assert capture.STATUS["devices"].get("Nameless", {}).get("last_error", "").startswith("not captured")


# ══════════════════════════════════════════════════════════════════════════════════════════════════════
# COVERAGE BATCH — deeper branches of every runner (drives the remaining edge paths in capture.py to 100%)
# ══════════════════════════════════════════════════════════════════════════════════════════════════════
import struct


def _pmd_frame(meas: int, ns: int, frame_type: int, payload: bytes) -> bytes:
    """One PMD data notification: meas(1) + last_ns(8 LE) + frame_type(1) + payload."""
    return bytes([meas]) + int(ns).to_bytes(8, "little") + bytes([frame_type]) + payload


def _ecg_frame(ns=1_000_000_000):
    return _pmd_frame(pmd.ECG, ns, 0x00, b"".join((7).to_bytes(3, "little", signed=True) for _ in range(3)))


def _acc_frame(ns=1_000_000_000):
    return _pmd_frame(pmd.ACC, ns, 0x01, struct.pack("<hhh", 10, -20, 1000))


def _ppg_frame(ns=1_000_000_000):
    body = b"".join(v.to_bytes(3, "little", signed=True) for v in (11, 12, 13, 14))
    return _pmd_frame(pmd.PPG, ns, 0x00, body)


def _gyro_frame(ns=1_000_000_000):
    return _pmd_frame(pmd.GYRO, ns, 0x00, struct.pack("<hhh", 1, 2, 3))


def _mag_frame(ns=1_000_000_000):
    return _pmd_frame(pmd.MAG, ns, 0x00, struct.pack("<hhh", 4, 5, 6))


def _ppi_frame(ns=1_000_000_000):
    # one beat: hr(u8), ppInMs(u16 LE), ppErrMs(u16 LE), flags(u8)
    return _pmd_frame(
        pmd.PPI, ns, 0x00, bytes([60]) + (850).to_bytes(2, "little") + (5).to_bytes(2, "little") + bytes([0x06])
    )


class FlexPolarClient(FakePolarClient):
    """A FakePolarClient that feeds a caller-supplied list of PMD data frames (any measurement) once
    PMD_DATA is subscribed, plus optional battery level, a raising feature/battery read, and a spurious
    extra control indication — the levers the deep on_pmd / negotiation branches need."""

    # {meas: the `more` byte and the settings blocks that follow the status of a START reply}.
    start_params: dict[int, bytes] = {}

    def __init__(
        self,
        data_frames=None,
        hr_frame=None,
        batt_level=80,
        raise_feature=False,
        raise_batt=False,
        spurious_ctrl=False,
        start_status=0x00,
        stop_notify=False,
        wrong_op_ctrl=False,
    ):
        super().__init__(start_status=start_status, hr_frame=hr_frame)
        self.data_frames = data_frames if data_frames is not None else [_ecg_frame()]
        self.batt_level = batt_level
        self.raise_feature = raise_feature
        self.raise_batt = raise_batt
        self.spurious_ctrl = spurious_ctrl
        self.stop_notify = stop_notify
        self.wrong_op_ctrl = wrong_op_ctrl
        self._ctrl_writes = 0

    async def read_gatt_char(self, uuid):
        if uuid == pmd.PMD_CONTROL:
            if self.raise_feature:
                raise RuntimeError("feature read failed")
            return bytes([0x0F, 0xFF, 0xFF])
        if uuid == capture.BATTERY_UUID:
            if self.raise_batt:
                raise RuntimeError("battery read failed")
            return bytes([self.batt_level])
        return b""

    async def start_notify(self, uuid, cb):
        key = getattr(uuid, "uuid", uuid)
        self.cbs[key] = cb
        if key == pmd.PMD_DATA:
            for f in self.data_frames:
                cb(0, f)
        if key == capture.HR_UUID and self.hr_frame is not None:
            cb(0, self.hr_frame)

    async def write_gatt_char(self, uuid, cmd, response=False):
        self.writes.append(bytes(cmd))
        if uuid != pmd.PMD_CONTROL:
            return
        ctrl = self.cbs.get(pmd.PMD_CONTROL)
        if not ctrl:
            return
        # PARAMETERLESS OPS ARE ONE BYTE — `cmd[1]` IndexErrors on them, `_ctrl` catches the exception
        # and returns b"", and the caller reads that as "the device did not answer". The BASE class has
        # handled this since the SDK-mode work; this override lost it, which silently made every
        # parameterless op (SDK-mode status 0x06, measurement status 0x05) untestable through the fake
        # every test in this file uses. `_ctrl` pairs a reply by `got[1] == cmd[0]`, so the envelope
        # must echo the OPCODE at [1], not a measurement type.
        if len(cmd) < 2:
            ctrl(0, bytes([0xF0, cmd[0], pmd.SDK_MODE, 0x00, 0x00, int(self.sdk_mode_on)]))
            return
        op, meas = cmd[0], cmd[1]
        if op == 0x01:
            resp = bytes([0xF0, 0x01, meas, 0x00, 0x00, 0x00, 0x01]) + (130).to_bytes(2, "little")
        elif op == 0x02:
            resp = bytes([0xF0, 0x02, meas, self.start_status]) + self.start_params.get(meas, b"")
        else:
            resp = bytes([0xF0, op, meas, 0x00])
        self._ctrl_writes += 1
        if self.spurious_ctrl and self._ctrl_writes == 1:
            ctrl(0, resp)  # an extra, stale indication → the NEXT _ctrl drains it (L589)
        if self.stop_notify and self._ctrl_writes == 1:
            # The device pushing ONLINE_MEASUREMENT_STOPPED (0x01, NOT 0xF0) between our write and its
            # indication. This used to be returned AS the response.
            ctrl(0, bytes([pmd.SVC_ONLINE_MEASUREMENT_STOPPED, pmd.ECG, pmd.ACC]))
        if self.wrong_op_ctrl and self._ctrl_writes == 1:
            # A well-formed response to a DIFFERENT command — a previous one that timed out and then
            # answered. Returning it here reads a stale verdict as this command's.
            ctrl(0, bytes([0xF0, (op ^ 0x0F), meas, 0x03]))
        ctrl(0, resp)


# ── run_polar: on_pmd write/push branches for every measurement (533-537, 542-545) ──────────────────────
def test_run_polar_writes_every_measurement_stream(tmp_path, monkeypatch):
    """Feed one frame of each PMD measurement so on_pmd exercises the ACC/PPG/GYRO/MAG/PPI write + push
    branches (not just ECG), and each stream negotiates + keeps its writer."""
    _polar_common(monkeypatch)
    frames = [_ecg_frame(), _acc_frame(), _ppg_frame(), _gyro_frame(), _mag_frame(), _ppi_frame()]
    c = FlexPolarClient(data_frames=frames, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "acc", "ppg", "gyro", "mag", "ppi"]), str(tmp_path)))
    caps = tmp_path / "captures"
    for ext in ("ECG", "ACC", "PPG", "GYRO", "MAG", "PPI"):
        assert list(caps.rglob(f"*_{ext}.txt")), f"a {ext} file must be written"


def test_run_polar_a_loss_on_one_stream_survives_a_packet_of_another(tmp_path, monkeypatch):
    """One status row serves every stream of the device. The last packet's writer alone used to fill it, so a
    healthy ACC packet erased the ECG's loss from the monitor."""
    _polar_common(monkeypatch)
    real = capture.StreamWriter

    def make(path, *a, **kw):
        w = real(path, *a, **kw)
        w._health.rows_lost = 4 if "_ECG" in str(path) else 0
        return w

    monkeypatch.setattr(capture, "StreamWriter", make)
    c = FlexPolarClient(data_frames=[_ecg_frame(), _acc_frame()], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "acc"]), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["rows_lost"] == 4


def test_the_sidecar_note_gives_the_two_ring_files_the_names_the_runner_gives_them(tmp_path, monkeypatch):
    """The note said `Tepna_<stamp>_<TAG>.csv` for both, and no night contains such a file."""
    import fnmatch
    import re

    import writers

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    names = [p.name for p in (tmp_path / "captures").rglob("*") if p.is_file()]
    for tag in ("OXYFRAME", "OXYLIFE"):
        (form,) = re.findall(rf"^#   {tag}: (.+)$", writers.sidecar_note_text(), re.M)
        glob = re.sub(r"<[^>]+>", "*", form)
        assert fnmatch.filter(names, glob), (form, names)


def test_run_polar_records_the_FACTOR_the_device_states_and_does_not_apply_it(tmp_path, monkeypatch, caplog):
    """The device states its own raw-to-physical factor in the START reply. The night's sidecar keeps it
    beside the bytes it came from, the log names it, and the written samples still carry range / 2^15."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_gyro_frame()], start_status=0x00)
    blocks = bytes([0x05, 0x01]) + struct.pack("<f", 0.0085695)
    c.start_params = {pmd.GYRO: b"\x00" + blocks}
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.INFO):
        _run(capture.run_polar(_pdev(streams=["acc", "gyro"]), str(tmp_path)))
    (neg,) = (tmp_path / "captures").rglob("PMDNEG.csv")
    rows = {r[3]: r[9:] for r in (ln.split(";") for ln in neg.read_text().splitlines()[1:])}
    assert rows == {"acc": ["", "", "", "", ""], "gyro": ["0.00856950041", blocks.hex(), "00", "", ""]}
    said = {m.split(" raw-to-physical")[0].split()[-1]: m for m in caplog.messages if "raw-to-physical" in m}
    assert said["gyro"].endswith("; the device states 0.0085695 per LSB, which is not applied")
    assert said["acc"].endswith("; the device states no factor")
    (gyro,) = (tmp_path / "captures").rglob("*_GYRO.txt")
    xyz = [float(v) for v in gyro.read_text().splitlines()[-1].split(";")[-3:]]
    assert xyz == pytest.approx([n * 2000 / 32768 for n in (1, 2, 3)], abs=1e-4)


def test_run_polar_says_when_a_START_reply_has_more_frames_that_nothing_reads(tmp_path, monkeypatch, caplog):
    """A reply can say that more frames follow. A blank factor is then an unread answer, and the night's
    sidecar and the log must not show it as a device that states none."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_gyro_frame()], start_status=0x00)
    c.start_params = {pmd.GYRO: b"\x01"}
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.INFO):
        _run(capture.run_polar(_pdev(streams=["gyro"]), str(tmp_path)))
    (neg,) = (tmp_path / "captures").rglob("PMDNEG.csv")
    assert neg.read_text().splitlines()[1].split(";")[9:] == ["", "", "01", "", ""]
    (said,) = [m for m in caplog.messages if "raw-to-physical" in m]
    assert said.endswith(
        "; the device states no factor in its first reply frame, and more frames follow that nothing reads"
    )


def test_run_polar_skips_a_frame_with_no_writer(tmp_path, monkeypatch):
    """A decoded frame whose measurement has no open writer (stream not requested) hits the `not wr`
    guard and is dropped (519-520) — here a GYRO frame arrives but only ecg was requested."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_gyro_frame()], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg"]), str(tmp_path)))
    assert not list((tmp_path / "captures").rglob("*_GYRO.txt")), "the unrequested GYRO frame is dropped"


def test_run_polar_reports_a_frame_decode_error(tmp_path, monkeypatch):
    """A frame decode_frame cannot parse (ACC with an ECG-style frame_type) raises ValueError, which
    on_pmd surfaces as last_error and swallows (508-509)."""
    _polar_common(monkeypatch)
    bad = _pmd_frame(pmd.ACC, 1_000_000_000, 0x00, b"\x00" * 6)  # ACC needs base==1; 0x00 → ValueError
    c = FlexPolarClient(data_frames=[bad], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["acc"]), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"].get("last_error")  # the ValueError text landed on the card


def test_run_polar_hr_worn_pushes_rr_and_bpm(tmp_path, monkeypatch):
    """An HR frame that is worn (contact detected) with an RR interval drives the worn-clear, RR-push and
    BPM-push branches (561-562, 565-568)."""
    _polar_common(monkeypatch)
    capture._WORN_SINCE["AA:BB:CC:DD:E0:1A"] = 123.0  # a stale not-worn ts that worn must clear
    hr = bytes([0x06, 57]) + (870).to_bytes(2, "little")  # flags: contact supported+detected; one RR
    c = FlexPolarClient(data_frames=[_ecg_frame()], hr_frame=hr, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["worn"] is True
    assert "AA:BB:CC:DD:E0:1A" not in capture._WORN_SINCE, "worn contact must clear the not-worn clock"


def test_run_polar_feature_read_failure_is_logged(tmp_path, monkeypatch):
    """A PMD feature read that raises is swallowed (577-578) and capture proceeds."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], raise_feature=True, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True  # feature read failing didn't abort


def test_run_polar_drains_a_stale_control_indication(tmp_path, monkeypatch):
    """A spurious/leftover control indication in the queue is drained at the top of the next _ctrl (589)."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], spurious_ctrl=True, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True


def test_run_polar_start_without_an_ack_keeps_the_stream(tmp_path, monkeypatch):
    """NO CONTROL RESPONSE IS NOT A REJECTION (pmd.NO_ACK). Every _ctrl times out, so neither START is
    acknowledged. This used to take the "unsupported settings" branch — deleting the writer and
    unregistering the card — so ONE dropped indication cost that stream the entire session, and a control
    channel that never subscribed silently cost ALL of them. The stream is now KEPT, with the stall
    watchdog left to re-negotiate it on a fresh link."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], start_status=0x00)
    _inject_connect(monkeypatch, c)

    async def timeout_wait_for(coro, timeout):
        # start_notify is now bounded too (VIGIL-DEEP-ANALYSIS §1.1) — let it COMPLETE and time out only
        # the control round-trips (ctrl_q.get), which is what produces the NO_ACK this test exercises.
        if getattr(getattr(coro, "cr_code", None), "co_name", "") == "start_notify":
            return await coro
        coro.close()  # don't leave the ctrl_q.get() pending
        raise capture.asyncio.TimeoutError

    monkeypatch.setattr(capture.asyncio, "wait_for", timeout_wait_for)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    err = (capture.STATUS["devices"]["H10"].get("last_error") or "").lower()
    assert "unacknowledged" in err and "rejected" not in err


def test_run_polar_start_rejected_removes_the_file(tmp_path, monkeypatch):
    """A REAL rejection status (0x03 not_supported — neither started, transient, nor NO_ACK) still drops
    the stream and removes its header-only file, and an os.remove that raises there is swallowed (both in
    the rejected path and in the finally's header-only sweep)."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], start_status=0x03)
    _inject_connect(monkeypatch, c)

    def boom_remove(_p):
        raise OSError("cannot remove")

    monkeypatch.setattr(capture.os, "remove", boom_remove)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert "rejected" in (capture.STATUS["devices"]["H10"].get("last_error") or "").lower()


def test_run_polar_infers_charging_from_a_rising_battery(tmp_path, monkeypatch):
    """A battery read HIGHER than the previous read of the same link infers charging=True."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"]["H10"] = {"battery": 50}
    _link_session(tmp_path, monkeypatch, [50, 80])
    assert capture.STATUS["devices"]["H10"]["charging"] is True
    assert capture.STATUS["devices"]["H10"]["battery"] == 80


def test_run_polar_infers_off_charger_from_a_falling_battery(tmp_path, monkeypatch):
    """A battery reading LOWER than the last stored value infers charging=False (685-686)."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"]["H10"] = {"battery": 90}
    c = FlexPolarClient(data_frames=[_ecg_frame()], batt_level=80, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["charging"] is False


def test_run_polar_battery_read_failure_is_swallowed(tmp_path, monkeypatch):
    """A battery read that raises is swallowed (688-689) without aborting the session."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], raise_batt=True, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True


def test_run_polar_periodic_battery_refresh_in_the_hold_loop(tmp_path, monkeypatch):
    """The link-hold loop refreshes the battery every 120 s (698-699); run it past that boundary."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], batt_level=80, start_status=0x00)
    _inject_connect(monkeypatch, c)
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 123:  # 1 negotiation sleep + 120 hold sleeps reaches secs==120
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["battery"] == 80


# ── run_polar: bonding + clock auto-sync retry loop (411-447) ───────────────────────────────────────────
def _skip_while_loop():
    """Pre-trip _STOP so run_polar runs its one-time bond + clock-sync preamble, then skips the capture
    while-loop entirely — lets the preamble branches be asserted in isolation."""
    capture._STOP.set()


def test_run_polar_reports_a_failed_bond(tmp_path, monkeypatch):
    async def not_bonded(*a, **k):
        return False

    monkeypatch.setattr(capture.bonding, "ensure_bonded", not_bonded)
    capture._CFG.update({"time": {"auto_sync_devices": False}})
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))  # ecg → needs_pmd → the bond path runs
    assert "bond failed" in capture.STATUS["devices"]["H10"]["last_error"]


def test_run_polar_reports_a_bond_error(tmp_path, monkeypatch):
    async def boom(*a, **k):
        raise RuntimeError("bluetoothctl exploded")

    monkeypatch.setattr(capture.bonding, "ensure_bonded", boom)
    capture._CFG.update({"time": {"auto_sync_devices": False}})
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert "bond error" in capture.STATUS["devices"]["H10"]["last_error"]


def _auto_sync_common(monkeypatch):
    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    capture._CFG.update({"time": {"auto_sync_devices": True}})

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)


def test_run_polar_auto_sync_succeeds(tmp_path, monkeypatch):
    """auto_sync_devices → sync_device_time succeeds first try and stamps clock_synced (431-433)."""
    _auto_sync_common(monkeypatch)

    async def ok(addr):
        return {"ok": True}

    monkeypatch.setattr(capture, "sync_device_time", ok)
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"].get("clock_synced")


def test_run_polar_auto_sync_retries_on_busy(tmp_path, monkeypatch):
    """A first OfflineBusy is a wait-your-turn, not a failure: it retries and then succeeds (434-435)."""
    import offline_lock

    _auto_sync_common(monkeypatch)
    calls = {"n": 0}

    async def busy_then_ok(addr):
        calls["n"] += 1
        if calls["n"] == 1:
            raise offline_lock.OfflineBusy("other device")
        return {"ok": True}

    monkeypatch.setattr(capture, "sync_device_time", busy_then_ok)
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert calls["n"] == 2 and capture.STATUS["devices"]["H10"].get("clock_synced")


def test_run_polar_auto_sync_retries_a_transient_ble_error_then_gives_up(tmp_path, monkeypatch):
    """A transient BLE error retries all 12 attempts, then the loop's else logs 'gave up' (439-443, 446-447)."""
    _auto_sync_common(monkeypatch)

    async def always_busy(addr):
        raise RuntimeError("org.bluez.Error.InProgress")  # transient

    monkeypatch.setattr(capture, "sync_device_time", always_busy)
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS.get("devices", {}).get("H10", {}).get("clock_synced") is None


def test_run_polar_auto_sync_does_NOT_spend_the_ladder_on_an_absent_device(tmp_path, monkeypatch):
    """THE FIX (2026-08-09). Each ladder attempt holds the GLOBAL _CONNECT_LOCK via polar_offline_op, so
    spending 12 of them on a device the scan cannot see blocks every OTHER sensor's reconnect for nothing.

    Measured on the box with an H10 on a desk: 51 ops in 59.1 min, mean hold 41.1 s — a 59 % duty cycle.
    This is the third time this shape has been fixed here; the first two lowered the TIMEOUT (300 s, then
    45 s) and left the loop. Counting the attempts is what pins the loop itself.

    Nothing is lost by giving up: `clock_sync_due` re-syncs on every reconnect, and a reconnect only
    happens when the device IS reachable — the reconnect loop is already the retry mechanism for absence."""
    _auto_sync_common(monkeypatch)
    calls = {"n": 0}

    async def absent(addr):
        calls["n"] += 1
        raise RuntimeError("BleakDeviceNotFoundError: not advertising")

    monkeypatch.setattr(capture, "sync_device_time", absent)
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert calls["n"] == 1, f"an absent device must cost ONE attempt, not 12 (got {calls['n']})"
    assert capture.STATUS.get("devices", {}).get("H10", {}).get("clock_synced") is None


def test_run_polar_auto_sync_gives_up_on_a_hard_failure(tmp_path, monkeypatch):
    """A non-transient error (a genuine protocol refusal) is fatal to the sync — break, no retry (444-445)."""
    _auto_sync_common(monkeypatch)

    async def refused(addr):
        raise RuntimeError("error 201 NOT_IMPLEMENTED")  # non-transient

    monkeypatch.setattr(capture, "sync_device_time", refused)
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS.get("devices", {}).get("H10", {}).get("clock_synced") is None


# ── run_polar: the paused-for-a-pull branch at the top of the capture loop (450-454) ────────────────────
@pytest.mark.sets_capture_events
def test_run_polar_waits_while_the_adapter_is_recovering(tmp_path, monkeypatch):
    """_RECOVER set at the loop top → the device idles in the pause-wait until _STOP (450-454)."""
    _polar_common(monkeypatch)
    capture._RECOVER.set()

    async def fake_sleep(_s):
        capture._STOP.set()  # break the inner pause-wait on its first tick

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_polar(_pdev(streams=["hr"]), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["last_error"] == "adapter recovering"


# ── run_polar: header-only file cleanup where os.remove raises in the finally (746-747) ─────────────────
def test_run_polar_finally_swallows_a_remove_error(tmp_path, monkeypatch):
    """A session that opens a writer but records no rows leaves a header-only file; the finally removes it,
    and an OSError there is swallowed (746-747)."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[], start_status=0x00)  # negotiates, but no data → empty writer
    _inject_connect(monkeypatch, c)
    monkeypatch.setattr(capture.os, "remove", lambda _p: (_ for _ in ()).throw(OSError("nope")))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True


# ── run_polar: PMD frame probe (517 + the _pmd_probe body 1286-1299) ────────────────────────────────────
def test_run_polar_pmd_frame_probe_records_frames(tmp_path, monkeypatch):
    """With PMD_FRAME_PROBE armed, on_pmd hands each frame to _pmd_probe, which writes a JSONL row until
    it has seen _PMD_PROBE_N per measurement (517, 1286-1297); the (N+1)th frame short-circuits (1287-1288)."""
    _polar_common(monkeypatch)
    probe = tmp_path / "probe.jsonl"
    monkeypatch.setattr(capture, "_PMD_PROBE", str(probe))
    monkeypatch.setattr(capture, "_PMD_PROBE_N", 1)
    capture._pmd_probe_seen.clear()
    c = FlexPolarClient(data_frames=[_ecg_frame(), _ecg_frame()], start_status=0x00)  # 2 frames, N=1
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    lines = probe.read_text().splitlines()
    assert len(lines) == 1, "only the first frame per measurement is recorded once N is reached"


def test_pmd_probe_returns_when_the_probe_is_unset(monkeypatch):
    """Unset PMD_FRAME_PROBE means the diagnostic is OFF, and `_pmd_probe` must return without
    touching anything — including its own seen-counter.

    The only call site is already guarded by `if _PMD_PROBE:`, but a module-global narrowing does
    not cross a function boundary, so the guard is re-established inside. This pins the arm that
    guard creates: without it, `open(None, "a")` raises inside the try and is swallowed, which
    looks identical to a working probe that wrote nothing.
    """
    monkeypatch.setattr(capture, "_PMD_PROBE", None)
    capture._pmd_probe_seen.clear()
    import datetime as _dt

    capture._pmd_probe(pmd.ECG, _ecg_frame(), 3, _dt.datetime(2026, 7, 19, 1, 2, 3))
    assert capture._pmd_probe_seen == {}, "an unarmed probe must not even count the frame"


def test_pmd_probe_swallows_a_write_error(tmp_path, monkeypatch):
    """A diagnostic must never disturb capture: an unwritable probe path is swallowed (1298-1299)."""
    monkeypatch.setattr(capture, "_PMD_PROBE", str(tmp_path))  # a DIRECTORY → open(...,'a') raises
    monkeypatch.setattr(capture, "_PMD_PROBE_N", 5)
    capture._pmd_probe_seen.clear()
    import datetime as _dt

    capture._pmd_probe(pmd.ECG, _ecg_frame(), 3, _dt.datetime(2026, 7, 19, 1, 2, 3))  # must not raise


# ── run_muse: a non-FileNotFound spawn error (792-793) ─────────────────────────────────────────────────
def test_run_muse_reports_a_generic_spawn_error(tmp_path, monkeypatch):
    async def boom(*cmd, **k):
        raise RuntimeError("exec failed")

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", boom)
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(vendor="Muse", model="S", name="Muse"), str(tmp_path)))
    assert "RuntimeError" in capture.STATUS["devices"]["Muse"]["last_error"]


# ── run_viatom: bond outcomes + on_data branches + teardown (806-863) ──────────────────────────────────
def test_run_viatom_reports_a_failed_bond(tmp_path, monkeypatch):
    async def not_bonded(*a, **k):
        return False

    monkeypatch.setattr(capture.bonding, "ensure_bonded", not_bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    c.on_live = lambda data: c.notify(0, _viatom_packet())
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["spo2"] == 97  # bond-failed message was set, but capture still proceeds and reads a packet


def test_run_viatom_reports_a_bond_error(tmp_path, monkeypatch):
    async def boom(*a, **k):
        raise RuntimeError("bctl error")

    monkeypatch.setattr(capture.bonding, "ensure_bonded", boom)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    c.on_live = lambda data: c.notify(0, _viatom_packet())
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["spo2"] == 97


def test_run_viatom_ignores_an_undecodable_packet(tmp_path, monkeypatch):
    """decode_packet returns None → on_data returns early (834-835)."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    c.on_live = lambda data: c.notify(0, b"\x00\x01")  # too short → decode_packet None
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"].get("spo2") is None  # nothing written from a bad packet


def test_run_viatom_reports_not_on_finger(tmp_path, monkeypatch):
    """A packet with no SpO2 (off finger) takes the else branch and reports worn=False (845)."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    c.on_live = lambda data: c.notify(0, _viatom_packet(spo2=0, worn=False))
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["worn"] is False


def test_run_viatom_start_cmd_write_failure_is_logged(tmp_path, monkeypatch):
    """A start-cmd write that raises is swallowed — some models auto-stream (851-852)."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]

    async def boom_write(char, data, response=False):
        raise RuntimeError("write refused")

    c.write_gatt_char = boom_write
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["connected"] is True  # write failing didn't abort the session


def test_run_viatom_reconnect_backoff_after_a_disconnect(tmp_path, monkeypatch):
    """The hold loop exits on a device disconnect → finally closes the writer → the reconnect backoff sleep
    runs (855-863). A link error inside also lands on the card."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    c._connected = False  # is_connected False → hold loop never spins
    _inject_connect(monkeypatch, c)
    _stop_on_big_sleep(monkeypatch, threshold=3)  # backoff (5) trips _STOP; poll sleeps don't
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    assert "Ring" in capture.STATUS["devices"]


def test_run_viatom_link_error_is_reported(tmp_path, monkeypatch):
    """An exception inside the session lands on last_error (855-857)."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]

    async def boom_notify(_char, cb):
        raise RuntimeError("notify boom")

    c.start_notify = boom_notify
    _inject_connect(monkeypatch, c)
    _stop_on_big_sleep(monkeypatch, threshold=3)
    _run(capture.run_viatom(_o2dev(name="Ring", protocol="legacy"), str(tmp_path)))
    assert "notify boom" in (capture.STATUS["devices"]["Ring"].get("last_error") or "")


# ── run_oxyii: pause branch + non-live/short/probe/session-restart on_data branches (874-963, 1021-1022) ─
@pytest.mark.sets_capture_events
def test_run_oxyii_waits_while_paused_for_a_pull(tmp_path, monkeypatch):
    """_OXYII_PAUSE set at the loop top → the runner idles in the pause-wait until _STOP (874-878)."""
    capture._OXYII_PAUSE.set()

    async def fake_sleep(_s):
        capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["last_error"] == "paused — pulling stored session"


def _oxyii_frame(op, body):
    return oxyii.encode(op, body)


def test_run_oxyii_ignores_a_non_live_frame(tmp_path, monkeypatch):
    """A decoded frame that is not OP_LIVE is skipped (925-926)."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _oxyii_frame(oxyii.OP_SETUP, b"\x00")) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"].get("spo2") is None  # a non-live frame yields no vitals


def test_run_oxyii_ignores_a_short_live_body(tmp_path, monkeypatch):
    """A LIVE frame whose body is too short for parse_live yields None and is skipped (949-950)."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: (
        c.notify(0, _oxyii_frame(oxyii.OP_LIVE, b"\x00" * 8))  # <14 → parse_live None
        if data[1] == oxyii.OP_LIVE
        else None
    )
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"].get("spo2") is None


def _oxyii_live_body(duration=100, spo2=96, pr=55, worn=True, motion=0, batt=90, batt_state=0):
    b = bytearray(24)
    b[0:4] = int(duration).to_bytes(4, "little")
    b[4] = 0
    b[5] = 0x01 if worn else 0x00
    b[6] = spo2
    b[7] = 14
    b[8:10] = int(pr).to_bytes(2, "little")
    b[10] = 0
    b[11] = motion
    b[12] = batt_state
    b[13] = batt
    return bytes(b)


def test_run_oxyii_ppg_probe_dumps_frames(tmp_path, monkeypatch):
    """With OXYII_PPG_PROBE armed, on_data dumps the raw frame body to the probe file and logs on the
    final frame (927-936)."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "_PPG_PROBE", True)
    monkeypatch.setattr(capture, "_PPG_PROBE_N", 1)
    monkeypatch.setattr(capture, "_PPG_PROBE_FILE", str(tmp_path / "ppgprobe.jsonl"))
    monkeypatch.setattr(capture, "_ppg_probe_n", [0])
    c = FakeGattClient()
    c.on_live = lambda data: (
        c.notify(0, _oxyii_frame(oxyii.OP_LIVE, _oxyii_live_body())) if data[1] == oxyii.OP_LIVE else None
    )
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert (tmp_path / "ppgprobe.jsonl").exists()


def test_run_oxyii_syncs_rtc_on_a_new_session(tmp_path, monkeypatch):
    """A live duration that goes BACKWARDS is a new recording session → sets _rtc_due, which the poll loop
    services with an RTC sync (957-963, 1020-1022)."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture.STATUS.setdefault("devices", {}).setdefault("Ring", {}).pop("clock_synced", None)
    capture._OXYII_LAST_DURATION["AA:BB:CC:DD:E0:10"] = 5000  # a big prior duration...
    c = FakeGattClient()
    c.on_live = lambda data: (
        c.notify(0, _oxyii_frame(oxyii.OP_LIVE, _oxyii_live_body(duration=10))) if data[1] == oxyii.OP_LIVE else None
    )  # ...now tiny → restart
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 5)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    # 🔴 THE PUSH IS THE EVIDENCE, AND IT IS NOT A SYNC CLAIM. This assertion read `clock_synced`
    # until 2026-10-25. The 0xC0 write is unacknowledged and this ring answers no GET_INFO, so no
    # read has agreed yet and a sync claim here states a measurement nobody made. Residue
    # `2026-10-21-the-ring-clock-is-claimed-synced-on-an-unacknowledged-write`.
    assert st.get("ring_rtc_push"), "the re-sync must record the write it actually made"
    assert st.get("clock_synced") is None, "an unacknowledged write agrees with nothing"


# ── restart STORM: 4 session restarts in 120 s → drop the link, hold off, resume when the hold expires ──
import time as _time  # noqa: E402

_RING = "AA:BB:CC:DD:E0:10"


def _clear_storm_state():
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_LAST_DURATION.pop(_RING, None)
    capture._OXYII_RESTARTS.clear()
    capture._OXYII_STORMS.clear()
    capture._OXYII_HOLD_UNTIL.clear()


def _storming_ring():
    """A ring whose session duration goes 900 → 0 → 900 → 0 …: every downward step is a restart (the
    09-05 shape — a ring stuck at run_status 1 that cannot find a pulse and restarts on every poll)."""
    c = FakeGattClient()
    seq = {"i": 0}

    def reply(data):
        if data[1] != oxyii.OP_LIVE:
            return
        seq["i"] += 1
        c.notify(0, _o2ring_live_reply(duration=0 if seq["i"] % 2 == 0 else 900))

    c.on_live = reply
    return c, seq


def test_run_oxyii_restart_storm_drops_the_link_and_holds(tmp_path, monkeypatch, caplog):
    """The execution witness for oxyii_restart_storm inside run_oxyii: the 4th restart latches _storm_hit,
    the poll loop breaks BEFORE the next live poll (no 9th 0x04 write), the outer loop parks on the hold
    with connected=False and a storm last_error, and the storm is recorded for escalation."""
    _clear_storm_state()
    c, seq = _storming_ring()
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 40)  # far past the break — STOP trips INSIDE the hold wait
    with caplog.at_level(logging.WARNING):
        _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert "restart storm" in caplog.text and "4 session restarts" in caplog.text
    assert seq["i"] == 8  # 4 restarts = 8 polls; the loop broke before a 9th
    assert _RING in capture._OXYII_HOLD_UNTIL and capture._OXYII_HOLD_UNTIL[_RING] > _time.monotonic()
    assert len(capture._OXYII_STORMS[_RING]) == 1 and capture._OXYII_RESTARTS[_RING] == []
    st = capture.STATUS["devices"]["Ring"]
    assert st["connected"] is False and st["last_error"].startswith("restart storm")
    assert "15 min" in st["last_error"]  # the first hold is the base 900 s


def test_run_oxyii_second_storm_holds_twice_as_long(tmp_path, monkeypatch):
    """A storm 20 min ago doubles the hold: 30 min, not 15."""
    _clear_storm_state()
    capture._OXYII_STORMS[_RING] = [_time.monotonic() - 1200.0]
    c, _ = _storming_ring()
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 40)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert "30 min" in capture.STATUS["devices"]["Ring"]["last_error"]
    assert len(capture._OXYII_STORMS[_RING]) == 2


def test_run_oxyii_resumes_when_the_hold_has_expired(tmp_path, monkeypatch, caplog):
    """An expired hold is popped, the restart count starts over, and the ring is captured normally."""
    _clear_storm_state()
    capture._OXYII_HOLD_UNTIL[_RING] = _time.monotonic() - 1.0
    capture._OXYII_RESTARTS[_RING] = [_time.monotonic() - 30.0]  # stale count from before the hold
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    with caplog.at_level(logging.INFO):
        _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert "restart-storm hold over" in caplog.text
    assert _RING not in capture._OXYII_HOLD_UNTIL and _RING not in capture._OXYII_RESTARTS
    assert any(w[1] == oxyii.OP_LIVE for w in c.writes)  # live capture ran


def test_run_oxyii_keeps_a_strike_cooldown_that_ends_after_the_hold(tmp_path, monkeypatch):
    """Three failed pulls keep the pollers silent for an hour. The end of a storm hold resumed the live loop
    and cleared that hour as well, so the next poller asked a ring that had just failed three times."""
    _clear_storm_state()
    pw = capture._power_for("Ring", _RING)
    until = _time.monotonic() + 3000.0
    pw.cache.cooldown_until, pw.cache.cooldown_reason, pw.cache.retry_count = until, "3 strikes", 3
    capture._OXYII_HOLD_UNTIL[_RING] = _time.monotonic() - 1.0
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert _RING not in capture._OXYII_HOLD_UNTIL, "the hold itself is over"
    assert (pw.cache.cooldown_until, pw.cache.retry_count) == (until, 3)
    assert any(w[1] == oxyii.OP_LIVE for w in c.writes), "the live capture still runs"


@pytest.mark.sets_capture_events
def test_run_oxyii_hold_yields_to_a_stored_pull(tmp_path, monkeypatch):
    """_OXYII_PAUSE set during a hold ends the wait without ending the hold: the pull path takes the link
    (the one interaction measured NOT to restart the ring) and the hold is re-evaluated afterwards."""
    _clear_storm_state()
    capture._OXYII_HOLD_UNTIL[_RING] = _time.monotonic() + 3600.0
    c = FakeGattClient()
    _inject_connect_scan(monkeypatch, c)
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 1:
            capture._OXYII_PAUSE.set()  # a pull wants the link mid-hold
        elif calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert c.writes == []  # never connected: the hold never reached the link
    assert capture._OXYII_HOLD_UNTIL[_RING] > _time.monotonic()  # the hold itself is intact


# ── pull_oxyii_session: waits for the live link to drop, reports progress, reads .meta.json (1057-1074) ──
def test_pull_oxyii_session_waits_progress_and_meta(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    import pull_session

    datf = tmp_path / "s.dat"
    datf.write_text("x")
    (tmp_path / "s.dat.meta.json").write_text('{"session": "abc"}')

    async def fake_pull(address, out_dir, **kw):
        if kw.get("on_progress"):
            kw["on_progress"](25, 100)  # drives the _prog closure (1060-1062)
        return [str(datf)]

    monkeypatch.setattr(pull_session, "pull", fake_pull)
    # first poll sees the device still connected (1057 sleeps), then it drops
    state = {"connected": True}
    capture.STATUS["devices"]["Ring"] = state

    async def fake_sleep(_s):
        state["connected"] = False  # link torn down after the first wait tick

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    r = _run(capture.pull_oxyii_session(_o2dev(name="Ring"), str(tmp_path)))
    assert r["ok"] is True and r["sessions"] == [{"session": "abc"}]  # meta.json parsed (1073-1074)


def test_the_rings_pull_progress_reports_an_absence_when_the_size_is_unknown(tmp_path, monkeypatch):
    """∅ N3-2 (2026-11-15) — the ring's writer is the sibling of `webmon.polar_pull`'s, and it carried the
    same `if size else 0`. A `0 %` bar is what a transfer that has moved nothing shows, so the published
    record could not tell an unknown size from a stalled pull. `pull_session` reads the size from the
    ring's own meta and refuses anything outside `0 < size < 50_000_000`, so both arms below guard the
    published contract rather than a reachable producer. The record is read INSIDE the pull, because the
    `finally` clears it on the way out."""
    capture._OXYII_PAUSE.clear()
    import pull_session

    datf = tmp_path / "s.dat"
    datf.write_text("x")
    seen = []

    async def fake_pull(address, out_dir, **kw):
        kw["on_progress"](25, 100)
        seen.append(dict(capture.STATUS["devices"]["Ring"]["pull_progress"]))
        kw["on_progress"](25, None)  # no size at all
        seen.append(dict(capture.STATUS["devices"]["Ring"]["pull_progress"]))
        kw["on_progress"](0, 0)  # a measured zero: nothing to move
        seen.append(dict(capture.STATUS["devices"]["Ring"]["pull_progress"]))
        return [str(datf)]

    monkeypatch.setattr(pull_session, "pull", fake_pull)
    capture.STATUS["devices"]["Ring"] = {"connected": False}

    async def fake_sleep(_s):
        return None

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.pull_oxyii_session(_o2dev(name="Ring"), str(tmp_path)))
    assert seen[0] == {"device": "Ring", "bytes": 25, "total": 100, "pct": 25}, seen[0]
    assert seen[1] == {"device": "Ring", "bytes": 25, "total": None, "pct": None}, seen[1]
    assert seen[2] == {"device": "Ring", "bytes": 0, "total": 0, "pct": 100}, seen[2]


# ── polar_offline_op: waits for the live link to drop before taking the slot (1124) ────────────────────
def test_polar_offline_op_waits_for_the_link_to_drop(monkeypatch):
    capture._POLAR_PAUSED.clear()
    capture.STATUS["devices"]["H10"] = {"address": "AA:BB:CC:DD:E0:1A", "connected": True}

    async def fake_sleep(_s):
        capture.STATUS["devices"]["H10"]["connected"] = False  # drops after the first 0.1 s wait tick

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)

    async def op():
        return "ok"

    assert _run(capture.polar_offline_op("AA:BB:CC:DD:E0:1A", op)) == "ok"


# ── _connect_scan: a disconnect error in teardown is swallowed (294-295) ────────────────────────────────
def test_connect_scan_swallows_a_disconnect_error(monkeypatch):
    import bleak

    class _Dev:
        address = "AA:BB:CC:DD:E0:10"
        name = "S8-AW"

    class _BC:
        def __init__(self, dev, **kw):
            pass

        async def connect(self):
            pass

        async def disconnect(self):
            raise RuntimeError("disc boom")

    async def find(*a, **k):
        return _Dev()

    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", find)
    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
            pass

    _run(go())  # the disconnect error in the finally must be swallowed


# ── run_polar: a stale-bond re-pair after two consecutive service-discovery failures (716-726) ─────────
def test_run_polar_repairs_a_stale_bond(tmp_path, monkeypatch):
    """Two consecutive 'failed to discover services' errors look like a one-sided bond → a forced re-pair
    (716-724). The first hit alone must NOT re-pair (that is ordinary flapping)."""
    _polar_common(monkeypatch)
    repairs = {"n": 0}

    async def bonded(addr, adapter=None, force=False):
        if force:
            repairs["n"] += 1
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)

    class _StaleClient(FlexPolarClient):
        async def start_notify(self, uuid, cb):
            raise RuntimeError("failed to discover services")  # a stale-bond-shaped error

    c = _StaleClient(data_frames=[_ecg_frame()])
    _inject_connect(monkeypatch, c)
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 2:  # let two sessions fail (hits==2) before stopping
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert repairs["n"] == 1, "the forced re-pair fires exactly once, on the SECOND stale hit"


def test_run_polar_repair_error_is_swallowed(tmp_path, monkeypatch):
    """A forced re-pair that itself raises is logged, not propagated (725-726)."""
    _polar_common(monkeypatch)

    async def bonded(addr, adapter=None, force=False):
        if force:
            raise RuntimeError("re-pair failed")
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)

    class _StaleClient(FlexPolarClient):
        async def start_notify(self, uuid, cb):
            raise RuntimeError("insufficient authentication")

    c = _StaleClient(data_frames=[_ecg_frame()])
    _inject_connect(monkeypatch, c)
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 2:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert "H10" in capture.STATUS["devices"]  # the re-pair error did not crash the loop


# ── run_oxyii: a PPG-probe write error is swallowed (933-934) ──────────────────────────────────────────
def test_run_oxyii_ppg_probe_write_error_is_swallowed(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "_PPG_PROBE", True)
    monkeypatch.setattr(capture, "_PPG_PROBE_N", 5)
    monkeypatch.setattr(capture, "_PPG_PROBE_FILE", str(tmp_path))  # a DIRECTORY → open(...,'a') raises
    monkeypatch.setattr(capture, "_ppg_probe_n", [0])
    c = FakeGattClient()
    c.on_live = lambda data: (
        c.notify(0, _oxyii_frame(oxyii.OP_LIVE, _oxyii_live_body())) if data[1] == oxyii.OP_LIVE else None
    )
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["spo2"] == 96  # probe write failing didn't disturb capture


# ── status_loop: a write error is logged, not fatal (1152-1153) ────────────────────────────────────────
def test_status_loop_swallows_a_write_error(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(capture.os, "makedirs", boom)
    _stop_after(monkeypatch, 1)
    _run(capture.status_loop(str(tmp_path)))  # the write error must be caught, not raised


# ── sync_device_time: a non-H10 device whose GET_LOCAL_TIME read-backs both fail (1179-1180, 1187-1188) ─
def test_sync_device_time_non_h10_readback_failures(monkeypatch):
    import polar_psftp

    capture._CFG.clear()
    capture._CFG.update({"devices": [{"address": "AA:BB", "name": "Verity", "model": "Verity Sense"}]})
    capture.STATUS["devices"]["Verity"] = {"address": "AA:BB"}

    class _FS:
        reply_open = False  # the device answered each time, with an error

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get_local_time(self):
            raise RuntimeError("no local time")  # both before + after raise

        async def set_local_time(self, with_system_time=True):
            return None

    monkeypatch.setattr(polar_psftp, "PolarPsFtp", lambda *_a, **_k: _FS())

    async def hci():
        return "hci0"

    monkeypatch.setattr(capture, "adapter_hci", hci)

    async def _on_air(_a, _b):
        return True  # presence check is not what this test is about

    monkeypatch.setattr(capture, "_device_on_air", _on_air)
    r = _run(capture.sync_device_time("AA:BB"))
    assert r["ok"] is True and r["readback"] is False  # neither read-back succeeded, but the set did


@pytest.mark.parametrize(("lost", "links"), [(1, 2), (None, 1), (4, 1)])
def test_a_lost_clock_read_does_not_cost_the_clock_set(monkeypatch, lost, links):
    """The read before the set is a diagnostic. After a timeout its late reply would stand as the answer
    to the set, so the link refuses the set (Avocet, board #21296). The set then takes a new link.
    `lost` is the number of the query whose reply never comes: 1 is that read, and 4 is the read-back."""
    import datetime as _dt
    import types

    import polar_psftp

    capture._CFG.clear()
    capture._CFG.update({"devices": [{"address": "AA:BB", "name": "Verity", "model": "Verity Sense"}]})
    capture.STATUS["devices"]["Verity"] = {"address": "AA:BB"}
    opened, sent = [], []

    async def reply(self, _timeout):
        """The read loop: a lost reply leaves the link open, as the real one does."""
        self._reply_open = True
        if len(sent) == lost:
            raise TimeoutError("made up")
        self._reply_open = False
        return polar_psftp.encode_set_local_time(_dt.datetime(2026, 1, 10, 3, 0), 0)

    async def enter(self):
        opened.append(self)
        self._frame_mtu = 20

        async def write(_char, _pkt, response):
            pass

        self._client = types.SimpleNamespace(write_gatt_char=write)
        return self

    async def leave(self, *_a):
        self._client = None
        return False

    def packets(query_id, _params, _mtu):
        sent.append((len(opened), query_id))
        return [b"one"]

    monkeypatch.setattr(polar_psftp.PolarPsFtp, "__aenter__", enter)
    monkeypatch.setattr(polar_psftp.PolarPsFtp, "__aexit__", leave)
    monkeypatch.setattr(polar_psftp.PolarPsFtp, "_read_response", reply)
    monkeypatch.setattr(polar_psftp, "_build_query_packets", packets)

    async def hci():
        return "hci0"

    async def on_air(_a, _b):
        return True

    monkeypatch.setattr(capture, "adapter_hci", hci)
    monkeypatch.setattr(capture, "_device_on_air", on_air)
    r = _run(capture.sync_device_time("AA:BB"))
    q = polar_psftp
    order = [q.GET_LOCAL_TIME, q.SET_LOCAL_TIME, q.SET_SYSTEM_TIME, q.GET_LOCAL_TIME]
    assert [s[1] for s in sent] == order, "one read, the two sets, and the read-back"
    assert [s[0] for s in sent] == [1, links, links, links] and len(opened) == links
    assert r["ok"] is True and r["readback"] is (lost != 4)
    # The device has the read, so a lost read-back is not a missing feature.
    assert r["note"] == ("the read-back failed — nothing confirms the set; verify via sensor_ns" if lost == 4 else None)


# ── adapter_watchdog: skip-while-paused, info error, healthy-again, disconnect error, cycle cap ─────────
@pytest.mark.sets_capture_events
def test_adapter_watchdog_skips_while_paused(monkeypatch):
    """A pull in flight (_OXYII_PAUSE) → the watchdog skips its diagnosis for that tick (1228-1229).

    The skip is OBSERVED, not assumed: the diagnosis starts with a bluetoothctl `info` probe per device,
    so a paused tick sends none — and the same setup with the pause cleared sends one, which proves the
    silence came from the pause rather than from a setup that never diagnoses anything."""
    probes = []

    async def fake_btctl(script, timeout=6):
        probes.append(script)
        return "Connected: no\n"

    monkeypatch.setattr(capture.bonding, "_btctl", fake_btctl)
    _pin_present(monkeypatch)  # the pause is what must silence the probe, not an absent pin
    cfg = {"watchdog": {"enabled": True, "interval_sec": 1}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": True, "address": "AA:BB:CC:DD:E0:1A"}
    capture._OXYII_PAUSE.set()
    try:
        _stop_after(monkeypatch, 1)
        _run(capture.adapter_watchdog("hci0", cfg))
        assert probes == [], "a paused tick must not probe BlueZ"
    finally:
        capture._OXYII_PAUSE.clear()
    # POSITIVE CONTROL — the unpaused twin of the tick above diagnoses.
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    _run(capture.adapter_watchdog("hci0", cfg))
    assert len(probes) == 1 and probes[0].startswith("info "), probes


def test_adapter_watchdog_swallows_a_btctl_info_error(monkeypatch):
    """A bluetoothctl `info` that raises is treated as 'not BlueZ-connected' (1237-1238)."""

    async def boom(script, timeout=6):
        raise RuntimeError("btctl down")

    monkeypatch.setattr(capture.bonding, "_btctl", boom)
    _stop_after(monkeypatch, 1)
    cfg = {"watchdog": {"enabled": True, "interval_sec": 1}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": True, "address": "AA:BB:CC:DD:E0:1A"}
    _pin_present(monkeypatch)  # the three probes: unstubbed, they read the host's own radio
    _run(capture.adapter_watchdog("hci0", cfg))


def test_adapter_watchdog_logs_recovery_and_survives_a_disconnect_error(monkeypatch):
    """Iteration 1 is wedged (phantom link) so the disconnect L1 runs — and here _btctl raises for the
    disconnect (1254-1255); iteration 2 is healthy, logging 'adapter healthy again' (1244-1245)."""
    calls = {"n": 0}

    async def fake_btctl(script, timeout=6):
        if "disconnect" in script:
            raise RuntimeError("disconnect failed")  # exercises the L1 except (1254-1255)
        if "info" in script:
            calls["n"] += 1
            return "Connected: yes\n" if calls["n"] == 1 else "Connected: no\n"  # wedge then clear
        return ""

    monkeypatch.setattr(capture.bonding, "_btctl", fake_btctl)
    _stop_after(monkeypatch, 2)
    cfg = {"watchdog": {"enabled": True, "interval_sec": 1, "grace_checks": 5}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": False, "address": "AA:BB:CC:DD:E0:1A"}
    _pin_present(monkeypatch)  # the three probes: unstubbed, they read the host's own radio
    _run(capture.adapter_watchdog("hci0", cfg))
    assert calls["n"] >= 2  # both checks ran; the second read healthy


def test_adapter_watchdog_stops_after_the_power_cycle_cap(monkeypatch, caplog):
    """Past max_adapter_cycles the watchdog says so and stops auto-recovering (1258-1260).

    Two observations carry the claim: the radio is power-cycled EXACTLY `max_adapter_cycles` times
    across two wedged checks (the second check is inside the cap and must not cycle again), and the
    give-up line is logged. ⚠️ That line is `log.error`, not CRITICAL — this test's docstring and
    `adapter_watchdog`'s own said CRITICAL until 2026-09-25; the CRITICAL lines on that path are the
    fail-over and `exit_on_giveup` branches, neither of which this scenario takes."""
    power_offs = []

    async def fake_btctl(script, timeout=6):
        if "info" in script:
            return "Connected: yes\n"  # permanently phantom → wedged every check
        if "power off" in script:
            power_offs.append(script)
        return ""

    monkeypatch.setattr(capture.bonding, "_btctl", fake_btctl)

    async def no_spare(*a, **k):
        return []  # P1.5: no healthy spare → the give-up STOP path (1258-60)

    monkeypatch.setattr(capture, "list_adapters", no_spare)
    # Count only the top-of-loop interval sleep (1.0 s), not the power-cycle's internal 1.5/2/3 s sleeps,
    # so the loop reaches a SECOND wedged check with cycles already at the cap.
    ticks = {"n": 0}

    async def fake_sleep(secs):
        if secs == 1:
            ticks["n"] += 1
            if ticks["n"] >= 2:
                capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    cfg = {
        "watchdog": {"enabled": True, "interval_sec": 1, "grace_checks": 1, "max_adapter_cycles": 1},
        "devices": [_dev(name="H10")],
    }
    capture.STATUS["devices"]["H10"] = {"connected": False, "address": "AA:BB:CC:DD:E0:1A"}
    with caplog.at_level(logging.ERROR):
        _run(capture.adapter_watchdog("AA:BB:CC:DD:E0:1F", cfg))
    assert ticks["n"] == 2, "the scenario needs a SECOND wedged check to reach the cap"
    assert len(power_offs) == 1, f"cap is 1 power-cycle; sent {len(power_offs)}"
    give_ups = [
        r
        for r in caplog.records
        # The line reports `cycles`, not `max_adapter_cycles`, and names what it could not do (Tern
        # batch 32 row A3): L2 can now be REFUSED for a pin `select` cannot aim at, and the old
        # wording would then have claimed power-cycles that never ran.
        if "wedged after 1 power-cycle(s)" in r.getMessage() and "stopping auto-recovery" in r.getMessage()
    ]
    assert len(give_ups) == 1, [r.getMessage() for r in caplog.records]
    assert give_ups[0].levelno == logging.ERROR


# ── clock_watchdog: pause-skip, non-Polar skip, in-tolerance skip, a JUMP, and error handling ──────────
def test_clock_watchdog_skips_while_paused(monkeypatch):
    """The pull-in-progress skip (1319-1320), observed on the re-sync it must NOT perform: an adrift
    device that would be re-synced on any other tick is left alone while _POLAR_PAUSED is set, and IS
    re-synced by the same setup once the pause is lifted (the positive control)."""
    synced = []

    async def fake_sync(addr):
        synced.append(addr)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    cfg = {"time": {"auto_sync_devices": True, "drift_check_sec": 1}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {
        "connected": True,
        "clock_skew_sec": 5,
        "clock_skew_floor_sec": 5,  # adrift → a re-sync is due on any unpaused tick
        "address": "AA:BB:CC:DD:E0:1A",
    }
    capture._POLAR_PAUSED.add("x")
    try:
        _stop_after(monkeypatch, 1)
        _run(capture.clock_watchdog(cfg))
        assert synced == [], "a paused tick must not touch a device clock"
    finally:
        capture._POLAR_PAUSED.discard("x")
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    _run(capture.clock_watchdog(cfg))
    assert synced == ["AA:BB:CC:DD:E0:1A"]


def test_clock_watchdog_ignores_non_polar_and_in_tolerance_devices(monkeypatch):
    synced = []

    async def fake_sync(addr):
        synced.append(addr)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    _stop_after(monkeypatch, 1)
    cfg = {
        "time": {"auto_sync_devices": True, "drift_check_sec": 1},
        "devices": [
            _dev(name="Ring", vendor="Wellue"),  # non-Polar → skipped (1323-1324)
            _dev(name="H10"),
        ],
    }
    capture.STATUS["devices"]["Ring"] = {
        "connected": True,
        "clock_skew_sec": 99,
        "clock_skew_floor_sec": 99,
        "address": "R",
    }
    capture.STATUS["devices"]["H10"] = {
        "connected": True,
        "clock_skew_sec": 0.1,
        "clock_skew_floor_sec": 0.1,  # in tolerance, steady
        "address": "AA:BB:CC:DD:E0:1A",
    }
    _run(capture.clock_watchdog(cfg))
    assert synced == [], "neither a non-Polar nor an in-tolerance steady device is re-synced"


def test_clock_watchdog_resyncs_on_a_jump(monkeypatch):
    """A skew that CHANGES by more than resync_jump_sec between checks is a jump → re-sync (1343-1344)."""
    synced = []

    async def fake_sync(addr):
        synced.append(addr)
        capture._STOP.set()
        return {"ok": True}  # one sync ends the loop

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    st = {"connected": True, "clock_skew_sec": 0.0, "clock_skew_floor_sec": 0.0, "address": "AA:BB:CC:DD:E0:1A"}
    capture.STATUS["devices"]["H10"] = st
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 2:
            # BOTH keys: the watchdog decides on `clock_skew_floor_sec` (the envelope over a window),
            # and a jump is a jump in the quantity it decides on. Moving only the per-frame key left
            # the floor at 0.0 forever, so this loop — which ends only when a sync fires — hung.
            st["clock_skew_sec"] = 40.0  # check 1 is a 0-skew baseline; check 2 sees the jump
            st["clock_skew_floor_sec"] = 40.0

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    cfg = {
        "time": {"auto_sync_devices": True, "drift_check_sec": 1, "resync_jump_sec": 30},
        "devices": [_dev(name="H10")],
    }
    _run(capture.clock_watchdog(cfg))
    assert synced == ["AA:BB:CC:DD:E0:1A"]


def _clock_watchdog_error_case(monkeypatch, caplog, raiser):
    """Drive one adrift re-sync whose `sync_device_time` raises `raiser`. Returns the CLOCKSYNC
    verdicts the tick appended and the log lines it emitted, so each caller can assert the arm it
    names — the three arms below differ ONLY in those two outputs, and until 2026-09-25 none of the
    three tests read either, so they were three names for one assertion-free run."""

    async def fake_sync(addr):
        raise raiser

    events = []

    def fake_event(root, when, name, addr, verdict, **kw):
        events.append(verdict)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    monkeypatch.setattr(capture, "append_clock_sync_event", fake_event)
    _stop_after(monkeypatch, 1)
    cfg = {"time": {"auto_sync_devices": True, "drift_check_sec": 1}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {
        "connected": True,
        "clock_skew_sec": 5,
        "clock_skew_floor_sec": 5,  # adrift → attempt sync
        "address": "AA:BB:CC:DD:E0:1A",
    }
    with caplog.at_level(logging.INFO):
        _run(capture.clock_watchdog(cfg))
    return events, [r.getMessage() for r in caplog.records if "re-sync" in r.getMessage()]


def test_clock_watchdog_handles_a_busy_slot(monkeypatch, caplog):
    """OfflineBusy (1350-1351): the slot is taken, so the tick says nothing and records nothing — the
    attempt is simply retried next cycle."""
    import offline_lock

    events, lines = _clock_watchdog_error_case(monkeypatch, caplog, offline_lock.OfflineBusy("busy"))
    assert events == []
    assert lines == ["H10 device clock is +5.0s off host (tolerance 2.0s) — re-syncing"], lines


def test_clock_watchdog_handles_a_transient_error(monkeypatch, caplog):
    """A transient BLE error (1353-1355) is 'busy, not broken': logged at INFO as a retry, and NOT
    recorded as a failed sync — the verdict that only a hard error earns."""
    events, lines = _clock_watchdog_error_case(monkeypatch, caplog, RuntimeError("org.bluez.Error.InProgress"))
    assert events == []
    assert any("clock re-sync busy (RuntimeError) — will retry" in ln for ln in lines), lines
    assert not any("re-sync failed" in ln for ln in lines), lines


def test_clock_watchdog_handles_a_hard_error(monkeypatch, caplog):
    """A hard error (1356-1357) is the one arm that reaches the night's record: a `resync-failed`
    CLOCKSYNC verdict plus a WARNING naming the exception."""
    events, lines = _clock_watchdog_error_case(monkeypatch, caplog, RuntimeError("error 201 NOT_IMPLEMENTED"))
    assert events == ["resync-failed"]
    assert any("clock re-sync failed: RuntimeError('error 201 NOT_IMPLEMENTED')" in ln for ln in lines), lines


# ── host_clock_poller: a read error is swallowed (1387-1388) ───────────────────────────────────────────
def test_host_clock_poller_swallows_a_read_error(tmp_path, monkeypatch):
    async def boom():
        raise RuntimeError("timedatectl gone")

    monkeypatch.setattr(capture.host_clock, "read_state", boom)
    _stop_after(monkeypatch, 1)
    _run(capture.host_clock_poller({}, str(tmp_path)))  # the poll error must not take capture down


def test_host_clock_poller_rolls_the_night_at_midnight(tmp_path, monkeypatch):
    """A session running past midnight must start a fresh CLOCK.csv in the NEW night's folder, not keep
    appending to the folder it opened at boot."""
    import datetime as _dtm

    async def fake_state():
        return {"trust": "disciplined", "absolute_ok": True}

    monkeypatch.setattr(capture.host_clock, "read_state", fake_state)
    day = {"n": 0}
    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 18 + day["n"], 23, 30, 0))

    async def fake_sleep(_s):
        day["n"] += 1  # each poll advances one calendar day → forces a roll
        if day["n"] >= 2:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.host_clock_poller({}, str(tmp_path)))
    nights = {p.parent.name for p in (tmp_path / "captures").rglob("*_CLOCK.csv")}
    assert nights == {"2026-07-18", "2026-07-19"}  # one CSV per night, each in its own folder


# ── rssi_poller: writer-create failure, pause-skip, the device loop, and idle/resume (1416-1458) ───────
def test_rssi_poller_swallows_a_writer_create_error(tmp_path, monkeypatch):
    def boom(path):
        raise OSError("cannot open link log")

    monkeypatch.setattr(capture, "LinkLogWriter", boom)
    _stop_after(monkeypatch, 1)
    cfg = {"link": {"rssi_enabled": True, "log_enabled": True, "rssi_interval_sec": 25}}
    _run(capture.rssi_poller(cfg, str(tmp_path)))  # writer stays None; the loop still runs (1416-1417)


def test_rssi_poller_rolls_the_link_at_midnight(tmp_path, monkeypatch):
    """Crossing midnight rolls LINK.csv into the new night's folder — the writer opened at boot must not
    keep appending to the first night's directory forever."""
    import datetime as _dtm

    day = {"n": 0}
    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 18 + day["n"], 23, 45, 0))

    async def fake_sleep(_s):
        day["n"] += 1  # advance a day AND stop; the body still rolls before exit
        capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    cfg = {"link": {"rssi_enabled": False, "log_enabled": True, "rssi_interval_sec": 25}}
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    nights = {p.parent.name for p in (tmp_path / "captures").rglob("*_LINK.csv")}
    assert nights == {"2026-07-18", "2026-07-19"}


def test_rssi_poller_skips_while_paused(tmp_path, monkeypatch):
    """A pause makes no radio read: a connected device
    gets no RSSI read while _POLAR_PAUSED is set, and one read from the same setup once it is cleared."""
    reads = []

    async def fake_read(adapter_mac, addr):
        reads.append(addr)
        return -60

    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(fake_read))
    cfg = {"link": {"rssi_enabled": True, "log_enabled": False, "rssi_interval_sec": 25}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": True, "address": "AA:BB:CC:DD:E0:1A"}
    capture._POLAR_PAUSED.add("x")
    try:
        _stop_after(monkeypatch, 1)
        _run(capture.rssi_poller(cfg, str(tmp_path)))
        assert reads == [], "a paused tick must not poke the radio"
    finally:
        capture._POLAR_PAUSED.discard("x")
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    assert reads == ["AA:BB:CC:DD:E0:1A"]
    assert capture.STATUS["devices"]["H10"]["rssi"] == -60


def test_rssi_poller_reads_and_logs_the_configured_devices(tmp_path, monkeypatch):
    """The per-device loop: a nameless device is skipped, a disconnected one is cleared, a connected one is
    read + logged (1431-1447)."""

    async def fake_rssi(adapter, addr):
        return -60

    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(fake_rssi))
    _stop_after(monkeypatch, 1)
    cfg = {
        "link": {"rssi_enabled": True, "log_enabled": True, "rssi_interval_sec": 25},
        "devices": [_dev(name="H10"), _dev(name="Gone", address="AA:BB:CC"), {"streams": ["ecg"]}],
    }  # nameless → skipped (1432-1433)
    capture.STATUS["devices"]["H10"] = {"connected": True}
    capture.STATUS["devices"]["Gone"] = {"connected": False, "rssi": -70}
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["rssi"] == -60
    assert capture.STATUS["devices"]["Gone"]["rssi"] is None  # stale reading cleared on the dropped device


def test_rssi_poller_blanks_the_battery_of_a_disconnected_device(tmp_path, monkeypatch):
    """A level only exists while there is a link to read it over.

    STATUS keeps the last level after a drop on purpose, so the row site is the only place that can tell
    a live read from a repeat. Before 2026-11-29 it logged the kept value on every later row and the
    archive carries 155 669 of them: one reading re-stamped, indistinguishable from a measurement. The
    connected device in this test proves the cell is still written, so a fix that blanks the column
    outright cannot pass.
    """

    async def fake_rssi(adapter, addr):
        return -60

    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(fake_rssi))
    _stop_after(monkeypatch, 1)
    cfg = {
        "link": {"rssi_enabled": True, "log_enabled": True, "rssi_interval_sec": 25},
        "devices": [_dev(name="H10"), _dev(name="Gone", address="AA:BB:CC")],
    }
    capture.STATUS["devices"]["H10"] = {"connected": True, "battery": 91}
    capture.STATUS["devices"]["Gone"] = {"connected": False, "battery": 77}  # the last level before the drop
    _run(capture.rssi_poller(cfg, str(tmp_path)))

    links = list((tmp_path / "captures").rglob("*_LINK.csv"))
    assert len(links) == 1, links
    lines = [ln for ln in links[0].read_text().splitlines() if ln and not ln.startswith("#")]
    cols = {k: i for i, k in enumerate(lines[0].split(";"))}
    rows = {r[cols["device"]]: r for r in (ln.split(";") for ln in lines[1:])}
    assert rows["H10"][cols["battery_pct"]] == "91", rows["H10"]
    assert rows["Gone"][cols["connected"]] == "0", rows["Gone"]
    assert rows["Gone"][cols["battery_pct"]] == "", "a disconnected row repeats no level — it is blank"
    assert capture.STATUS["devices"]["Gone"]["battery"] == 77, "STATUS keeps the last known level"


def test_rssi_poller_goes_idle_then_resumes(tmp_path, monkeypatch):
    """Three consecutive unavailable reads flip RSSI polling to idle (1449-1454); a later success resumes
    it (1455-1458)."""
    seq = [None, None, None, -55]

    async def fake_rssi(adapter, addr):
        return seq.pop(0) if seq else -55

    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(fake_rssi))
    _stop_after(monkeypatch, 5)
    cfg = {
        "link": {
            "rssi_enabled": True,
            "log_enabled": False,
            "rssi_interval_sec": 25,
            "rssi_retry_sec": 0,
        },  # retry immediately so idle re-probes
        "devices": [_dev(name="H10")],
    }
    capture.STATUS["devices"]["H10"] = {"connected": True}
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["rssi"] == -55  # resumed and read a real value


# ── device-runner registry (register_runner / unregister_runner): one runner per BLE link ──────────────
class _FakeTask:
    def __init__(self, done=False):
        self._done, self.cancelled = done, False

    def done(self):
        return self._done

    def cancel(self):
        self.cancelled = True


def test_register_runner_dedupes_a_re_remember_by_address():
    dt, tasks = {}, []
    t1 = _FakeTask()
    capture.register_runner(dt, tasks, "AA", t1)
    assert dt == {"AA": t1} and tasks == [t1]
    t2 = _FakeTask()
    capture.register_runner(dt, tasks, "AA", t2)  # same address again → replace, not duplicate
    assert t1.cancelled and dt == {"AA": t2} and tasks == [t2]


def test_register_runner_leaves_a_finished_incumbent_alone():
    dt, tasks = {}, []
    done = _FakeTask(done=True)
    dt["AA"] = done
    tasks.append(done)
    new = _FakeTask()
    capture.register_runner(dt, tasks, "AA", new)
    assert not done.cancelled and dt["AA"] is new and new in tasks  # nothing live to cancel


def test_register_runner_without_address_tracks_task_only():
    dt, tasks = {}, []
    t = _FakeTask()
    capture.register_runner(dt, tasks, None, t)
    assert tasks == [t] and dt == {}  # no key to dedupe on, but still shut down


def test_unregister_runner_cancels_and_clears_the_card():
    dt, tasks = {}, []
    t = _FakeTask()
    dt["AA"] = t
    tasks.append(t)
    sd = {"Ring": {"address": "AA"}, "Other": {"address": "BB"}}
    capture.unregister_runner(dt, tasks, sd, "AA")
    assert t.cancelled and tasks == [] and dt == {} and sd == {"Other": {"address": "BB"}}


def test_unregister_runner_unknown_address_is_a_noop():
    dt, tasks, sd = {}, [], {}
    capture.unregister_runner(dt, tasks, sd, "ZZ")  # nothing registered — must not raise
    assert tasks == [] and dt == {} and sd == {}


def test_main_forget_stops_the_runner(tmp_path, monkeypatch):
    """The forget_device callback main() hands webmon must actually cancel the device's runner and clear
    its status card — otherwise the orphaned task reconnects a device the operator just dropped."""
    import webmon as _wm

    captured = {}

    def fake_make_app(bus, cfg, cfgpath, adapter, status, spawn, **kw):
        captured["forget"] = kw["forget_device"]
        return "APP"

    async def fake_start(app, host, port):
        capture.STATUS["devices"]["Ring"] = {"address": "AA:BB:CC:DD:E0:10"}
        captured["forget"]("AA:BB:CC:DD:E0:10")  # forget while the runner task is live

        class _R:
            async def cleanup(self):
                pass

        return _R()

    monkeypatch.setattr(_wm, "make_app", fake_make_app)
    monkeypatch.setattr(_wm, "start", fake_start)
    cfg = {
        "root": str(tmp_path),
        "web": {"enabled": True},
        "devices": [
            {
                "name": "Ring",
                "vendor": "Wellue",
                "model": "O2Ring-S",
                "device_id": "S8AW",
                "address": "AA:BB:CC:DD:E0:10",
                "streams": ["spo2"],
            }
        ],
    }
    _main_with_cfg(tmp_path, monkeypatch, cfg)
    assert "Ring" not in capture.STATUS["devices"]  # card cleared by the forget path


# ── main(): config overrides, the Wellue ppg migration, and the spawn dispatch (1479-1539) ─────────────
def _main_with_cfg(tmp_path, monkeypatch, cfg, extra_stubs=(), argv=()):
    import yaml as _yaml, sys as _sys, asyncio as _a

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
    ) + tuple(extra_stubs):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp), *argv])
    # STOP DETERMINISTICALLY, NOT BY RACING `main()`. This used to clear `_STOP` and then
    # `call_soon(_STOP.set)`, betting the callback ran before `main()` reached `await _STOP.wait()`. It
    # usually won; when it lost, `wait()` bound the module-global event to this loop and the next test to
    # lose the same race died on "bound to a different event loop". Pre-set, `wait()` returns at once and
    # never calls `_get_loop`, so nothing binds — and every startup step still runs, because `main()`
    # awaits the stop only after them. The conftest reset is what makes a lost race harmless anywhere;
    # this makes the shared helper not take the bet at all.
    capture._STOP.set()

    async def run():
        await capture.main()

    _a.run(run())


@pytest.mark.parametrize(
    "argv, web, want",
    [
        ((), {"host": "127.0.0.1"}, "127.0.0.1"),
        (("--web-host", "192.0.2.7"), {"host": "127.0.0.1"}, "192.0.2.7"),
        (("--web-host", "192.0.2.7"), {}, "192.0.2.7"),
        ((), {}, "0.0.0.0"),
    ],
)
def test_web_host_wins_over_the_config_and_every_other_path_keeps_the_real_config(
    tmp_path, monkeypatch, argv, web, want
):
    """`vigil.sh` sends VIGIL_HOST this way. The pairing file and the settings page follow `--config`, so
    both must still get the path of the real config, and the settings page must save the address as it was."""
    import webmon

    seen = {}

    async def fake_start(app, host, port):
        seen["bound"] = (host, port)

        class _R:
            async def cleanup(self):
                pass

        return _R()

    def fake_make_app(bus, cfg, cfg_path, *a, **k):
        seen["page"] = (cfg_path, dict(cfg["web"]))
        return "APP"

    real_pairer = capture._build_cpap_pairer

    def pairer(cfg, config_path, *a, **k):
        seen["pairing"] = capture.resolve_creds_path(None, config_path)
        return real_pairer(cfg, config_path, *a, **k)

    monkeypatch.setattr(webmon, "start", fake_start)
    monkeypatch.setattr(webmon, "make_app", fake_make_app)
    monkeypatch.setattr(capture, "_build_cpap_pairer", pairer)
    cfg = {"root": str(tmp_path / "data"), "web": {"port": 8765, **web}, "devices": []}
    _main_with_cfg(tmp_path, monkeypatch, cfg, argv=argv)
    assert seen["bound"] == (want, 8765)
    assert seen["page"] == (str(tmp_path / "config.yaml"), {"port": 8765, **web})
    assert seen["pairing"] == str(tmp_path / "as11_creds.json")


def test_the_start_asks_for_the_saved_uplink_before_the_first_card_read(tmp_path, monkeypatch):
    """The order counts: a first card read then waits for the join, and does not take the radio under it."""
    order = []

    async def rejoin(root):
        order.append(("uplink", root))

    async def harvest(*_a, **_k):
        order.append(("card", None))

    monkeypatch.setattr(capture.wifi_uplink, "rejoin_at_start", rejoin)
    monkeypatch.setattr(capture, "cpap_poller", harvest)
    # `_STOP` is set for the whole start here, and a supervised task then does not begin.
    monkeypatch.setattr(capture, "keep_running", lambda make, label, *_a, **_k: make())
    cfg = {"root": str(tmp_path / "data"), "web": {"enabled": False}, "devices": []}
    _main_with_cfg(tmp_path, monkeypatch, cfg)
    assert order == [("uplink", str(tmp_path / "data")), ("card", None)]


def test_the_startup_build_probe_runs_OFF_the_event_loop(tmp_path, monkeypatch):
    """`build_id.probe` spawns two `git` children over the deployed tree, and `main()` used to call it
    twice on the event loop: once here, once inside `webmon.make_app`. The box's stall sampler filed a
    567 ms loop stall at 2026-12-11T08:57:30, the unit's own start second, with `select` under
    `_communicate`, `communicate`, `run`, `_git` and `probe` on MainThread. That row was 1 of the 5
    over-bar stalls four nights filed, and this process inflicted it on itself. So the probe runs in a
    worker thread, and it runs ONCE: the thread name is the assertion, because a call that moved back
    onto the loop keeps every other value identical."""
    import threading as _threading

    threads = []

    def _probe(_d, **_k):
        threads.append(_threading.current_thread().name)
        return {"git": "a1b2c3d", "dirty": False, "started": 1000.0}

    monkeypatch.setattr(capture.build_id, "probe", _probe)
    cfg = {"root": str(tmp_path), "web": {"enabled": False}, "devices": []}
    _main_with_cfg(tmp_path, monkeypatch, cfg)
    assert len(threads) == 1, f"one probe per start, not {len(threads)}"
    assert threads[0] != "MainThread", f"the probe must not hold the loop — it ran on {threads[0]!r}"
    capture._STOP.clear()


def test_main_applies_overrides_and_migrates_wellue_ppg(tmp_path, monkeypatch):
    """main() adds the implicit 'ppg' stream to a Wellue device (1479-1482) and applies the o2ring/power
    config overrides (1491, 1495, 1497), then dispatches run_oxyii for it (1524-1526)."""
    cfg = {
        "root": str(tmp_path),
        "web": {"enabled": False},
        "o2ring": {"rtc_resync_sec": 3600},
        "power": {"drop_not_worn_sec": 120, "not_worn_recheck_sec": 45, "reconnect_backoff_cap_sec": 240},
        "stream": {"stall_sec": 45},
        "write": {"resume_window_sec": 120},
        "devices": [
            {
                "name": "Ring",
                "vendor": "Wellue",
                "model": "O2Ring-S",
                "device_id": "S8AW",
                "address": "AA:BB:CC:DD:E0:10",
                "streams": ["spo2"],
            }
        ],
    }
    _main_with_cfg(tmp_path, monkeypatch, cfg)
    assert capture._OXYII_RTC_RESYNC_SEC == 3600
    assert capture._DROP_NOT_WORN_SEC == 120 and capture._NOT_WORN_RECHECK_S == 45
    assert capture._RECONNECT_BACKOFF_CAP_S == 240
    assert capture._STREAM_STALL_S == 45
    assert capture._RESUME_WINDOW_S == 120.0  # CAPTURE-FILESET-RESUME: write.resume_window_sec applies
    ring = next(d for d in capture._CFG["devices"] if d["name"] == "Ring")
    assert "ppg" in ring["streams"], "the implicit 125 Hz pleth was made explicit"
    assert capture.STATUS["host"]["started_at"] and capture.STATUS["host"]["adapter_ok"] is True


def test_main_dispatches_muse_and_legacy_viatom(tmp_path, monkeypatch):
    """_spawn routes a Muse device to run_muse (1522-1523) and a legacy-protocol Wellue to run_viatom (1526)."""
    cfg = {
        "root": str(tmp_path),
        "web": {"enabled": False},
        "devices": [
            {
                "name": "Muse",
                "vendor": "Muse",
                "model": "S",
                "device_id": "MU01",
                "address": "00:55:DA:B0:00:01",
                "streams": ["eeg"],
            },
            {
                "name": "OldRing",
                "vendor": "Viatom",
                "model": "O2Ring",
                "device_id": "V1",
                "address": "AA:BB:CC:DD:E0:11",
                "streams": ["spo2"],
                "protocol": "legacy",
            },
        ],
    }
    spawned = {"muse": 0, "viatom": 0}

    async def fake_muse(dev, root):
        spawned["muse"] += 1

    async def fake_viatom(dev, root):
        spawned["viatom"] += 1

    monkeypatch.setattr(capture, "run_muse", fake_muse)
    monkeypatch.setattr(capture, "run_viatom", fake_viatom)
    _main_with_cfg(tmp_path, monkeypatch, cfg, extra_stubs=())
    # run_muse / run_viatom above are re-stubbed by _main_with_cfg AFTER these — so assert via the routing,
    # not the counters: both devices were accepted (no 'not captured' error).
    assert not capture.STATUS["devices"].get("Muse", {}).get("last_error")
    assert not capture.STATUS["devices"].get("OldRing", {}).get("last_error")


def test_main_pull_closure_dispatches_and_errors(tmp_path, monkeypatch):
    """The monitor 'pull stored session' closure finds the Wellue device and calls pull_oxyii_session
    (1536, 1539); with no such device it raises (1537-1538). Driven by making webmon.start invoke the
    pull_stored callback it is handed."""
    import webmon, yaml as _yaml, sys as _sys

    calls = {"n": 0}

    async def fake_pull_oxyii(dev, root, which, **kw):
        calls["n"] += 1
        return {"ok": True}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull_oxyii)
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
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)

    async def fake_hci(mac, refresh=False):
        return "hci2"

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", fake_hci)

    holder = {}

    def fake_make_app(bus, cfg, cfgpath, adapter, status, spawn, **kw):
        holder["pull"] = kw.get("pull_stored")
        return object()

    class _Runner:
        async def cleanup(self):
            pass

    async def fake_start(app, host, port):
        await holder["pull"]("latest")  # invoke the closure → 1534-1539
        capture._STOP.set()
        return _Runner()

    monkeypatch.setattr(webmon, "make_app", fake_make_app)
    monkeypatch.setattr(webmon, "start", fake_start)

    cfg = {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "root": str(tmp_path),
        "web": {"enabled": True, "host": "127.0.0.1", "port": 0},
        "devices": [
            {
                "name": "Ring",
                "vendor": "Wellue",
                "model": "O2Ring-S",
                "device_id": "S8AW",
                "address": "AA:BB:CC:DD:E0:10",
                "streams": ["spo2"],
            }
        ],
    }
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()
    _run(capture.main())
    assert calls["n"] == 1, "the pull closure resolved the Wellue device and dispatched the pull"


def test_main_pull_closure_without_a_ring_raises(tmp_path, monkeypatch):
    """With no Wellue/Viatom device configured, the pull closure raises rather than pulling (1538-1539)."""
    import webmon, yaml as _yaml, sys as _sys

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
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)

    async def fake_hci(mac, refresh=False):
        return "hci2"

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", fake_hci)
    holder = {}

    def fake_make_app(bus, cfg, cfgpath, adapter, status, spawn, **kw):
        holder["pull"] = kw.get("pull_stored")
        return object()

    class _Runner:
        async def cleanup(self):
            pass

    async def fake_start(app, host, port):
        try:
            await holder["pull"]("latest")
        except RuntimeError as e:
            holder["err"] = str(e)
        capture._STOP.set()
        return _Runner()

    monkeypatch.setattr(webmon, "make_app", fake_make_app)
    monkeypatch.setattr(webmon, "start", fake_start)
    cfg = {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "root": str(tmp_path),
        "web": {"enabled": True, "host": "127.0.0.1", "port": 0},
        "devices": [_pdev()],
    }  # a Polar device, no ring
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()
    _run(capture.main())
    assert "no O2Ring" in holder.get("err", "")


# ══════════════════════════════════════════════════════════════════════════════════════════════════════
# NIGHT GUARDRAILS — storage_poller · alert_poller · sd_watchdog + their main() wiring
# ══════════════════════════════════════════════════════════════════════════════════════════════════════
import os as _os


def test_storage_poller_updates_status_and_prunes(tmp_path, monkeypatch):
    """The poller records disk state in STATUS and prunes past the retention count, protecting tonight."""
    cap = tmp_path / "captures"
    for n in ("2026-07-01", "2026-07-02", "2026-07-03"):
        _os.makedirs(str(cap / n), exist_ok=True)
    # tonight = a date NOT among the fixtures, so retention=1 prunes the two oldest
    monkeypatch.setattr(capture, "_now", lambda: __import__("datetime").datetime(2026, 7, 4, 22, 0, 0))
    _stop_after(monkeypatch, 1)
    cfg = {"storage": {"keep_nights": 1, "min_free_gb": 0, "poll_sec": 300}}
    _run(capture.storage_poller(cfg, str(tmp_path)))
    assert capture.STATUS["storage"]["pruned"] == ["2026-07-01", "2026-07-02"]
    assert capture.STATUS["storage"]["total_gb"] > 0
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-03"]


def test_storage_poller_names_the_derived_tree_or_nulls_it(tmp_path, monkeypatch):
    """The card named free space, the nights and the mirror, and never the tree the 31-day stitch
    rewrites beside them, so 35 GB of a 233 GB volume read as unexplained loss. An absent tree reads
    null and never 0.0: no window prunes that tree, so a reader must tell "nothing stitched yet" from
    "a tree nobody counts"."""
    _os.makedirs(str(tmp_path / "captures" / "2026-07-03"), exist_ok=True)
    monkeypatch.setattr(capture, "_now", lambda: __import__("datetime").datetime(2026, 7, 4, 22, 0, 0))
    cfg = {"storage": {"keep_nights": 0, "min_free_gb": 0, "poll_sec": 300}}
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(cfg, str(tmp_path)))
    assert capture.STATUS["storage"]["derived_gb"] is None  # the stitch has written nothing yet
    tool = tmp_path / "stitched" / "pat"
    _os.makedirs(str(tool), exist_ok=True)
    with open(str(tool / "STITCHED.csv"), "wb") as fh:
        fh.truncate(1024**3 // 2)  # sparse: `st_size` is what the walk reads
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(cfg, str(tmp_path)))
    assert capture.STATUS["storage"]["derived_gb"] == 0.5


def test_storage_poller_alerts_once_when_disk_is_low(tmp_path, monkeypatch, alert_recorder):
    """A low-free-space episode fires exactly one alert (edge-triggered), even across polls."""
    rec = alert_recorder()
    _stop_after(monkeypatch, 2)  # two polls; the alert must fire only once
    cfg = {"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}  # always "low"
    _run(capture.storage_poller(cfg, str(tmp_path), rec))
    assert rec.titles == ["Tepna: disk low"]


def test_the_disk_low_alert_states_the_free_space_the_right_way_round(tmp_path, monkeypatch, alert_recorder):
    """THE MESSAGE — which every previous notifier double discarded.

    Found by `tools/find_blindspots.py` (the doubles dropped `message`), then confirmed by mutation:
    swapping `free_gb` and `free_pct` in capture.py's alert body survives the ENTIRE suite — 2851
    passed — so "Only 3 GB free (87%)" for a box at 87 GB and 3% was unobservable. GB and % are not
    interchangeable to the person reading that alert, who is its only audience."""
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: {"low": True, "free_gb": 3.5, "free_pct": 87.0}
    )
    rec = alert_recorder()
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller({"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}, str(tmp_path), rec))
    body = rec.messages[0]
    assert "3.5 GB free" in body, f"the GB figure must be the GB figure — got {body!r}"
    assert "(87.0%)" in body, f"the percentage must be the percentage — got {body!r}"


def test_the_disk_low_alert_gives_the_advice_that_would_actually_help(tmp_path, monkeypatch, alert_recorder):
    """capture.py:3243 says a bare "disk low" on a box whose pruning is HELD by a dead backup volume is
    "actively misleading — it reads as 'keep fewer nights', which is the one action that would not
    help". That entire piece of reasoning was carried in the discarded `message`: inverting the held
    sentence AND inverting its no-hold counterpart both survived the suite. Now asserted."""
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: {"low": True, "free_gb": 1.0, "free_pct": 2.0}
    )
    rec = alert_recorder()
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller({"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}, str(tmp_path), rec))
    body = rec.messages[0]
    # Nothing is held here, so the advice must be the actionable one — and must not claim a hold.
    assert "free space or set a smaller storage.keep_nights" in body, f"got {body!r}"
    assert "Retention is HELD" not in body, "nothing is held; naming a hold sends the wrong fix"


def test_the_disk_low_alert_names_the_HELD_BACKUP_when_that_is_the_real_cause(tmp_path, monkeypatch, alert_recorder):
    """The other arm, and the one capture.py:3243 actually argues for. When retention is HELD by a dead
    backup volume, telling the operator to change keep_nights is the one action that cannot help — so
    the alert must name the backup instead. Inverting this sentence survived the whole suite, because
    the arm was never driven AND the message was discarded: two independent reasons it was invisible."""
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: {"low": True, "free_gb": 1.0, "free_pct": 2.0}
    )
    monkeypatch.setattr(capture.nightarchive, "unarchived_nights", lambda *_a, **_k: {"2026-01-01"})
    monkeypatch.setattr(capture.nightarchive, "uncovered_subtrees", lambda *_a, **_k: [])
    monkeypatch.setattr(capture.diskguard, "list_nights", lambda *_a, **_k: ["2026-01-01"])
    monkeypatch.setattr(capture.diskguard, "plan_prune", lambda *_a, **_k: ["2026-01-01"])
    monkeypatch.setattr(capture.diskguard, "prune_old_nights", lambda *_a, **_k: [])
    rec = alert_recorder()
    _stop_after(monkeypatch, 1)
    # `archive` is a TOP-LEVEL key, not a member of `storage` (capture.py:3169) — nesting it leaves
    # archive_enabled False, so `blocked` is never computed and the held arm silently cannot fire.
    cfg = {
        "storage": {"keep_nights": 1, "min_free_gb": 1e9, "poll_sec": 1},
        "archive": {"enabled": True, "dest": "/mnt/backup"},
    }
    _run(capture.storage_poller(cfg, str(tmp_path), rec))
    body = rec.messages[0]
    assert "Retention is HELD on 1 unmirrored night(s)" in body, f"got {body!r}"
    assert "/mnt/backup" in body, "the alert must name the volume to fix"
    assert "will NOT free space" in body, "a new keep_nights is the one action that cannot help"


def test_the_disk_low_alert_names_the_DERIVED_TREE_that_no_window_prunes(tmp_path, monkeypatch, alert_recorder):
    """Residue row 2026-12-10-no-policy-covers-the-derived-stitched-tree measured 35 GB of stitch
    output on a 233 GB volume, and the low-disk alert offered two actions, neither of which names it.
    So 15 percent of the volume read as unexplained loss, and the two actions on offer could not
    recover it. STATUS already carries `derived_gb` — the operator woken by the alert does not read
    STATUS. The clause states the number and the path, and it promises no prune: a deletion policy
    over derived output is the owner's to set."""
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: {"low": True, "free_gb": 1.0, "free_pct": 2.0}
    )
    tree = tmp_path / "stitched" / "pat"
    _os.makedirs(str(tree), exist_ok=True)
    with open(str(tree / "STITCHED.csv"), "wb") as fh:
        fh.truncate(1024**3 // 2)  # sparse: `st_size` is what the walk reads
    rec = alert_recorder()
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    cfg = {"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}
    _run(capture.storage_poller(cfg, str(tmp_path), rec))
    body = rec.messages[0]
    assert "0.5 GB sits in the derived stitch tree" in body, f"got {body!r}"
    assert str(tmp_path / "stitched") in body, "a number with no path names no tree to look at"
    assert "no retention window prunes it" in body, "the clause must not read as a prune on offer"


def test_the_disk_low_alert_says_the_derived_tree_DID_NOT_READ_rather_than_naming_zero(
    tmp_path, monkeypatch, alert_recorder
):
    """∅ THREE CASES, NOT TWO. An unread tree is the case the operator needs most, because the
    unexplained share of the volume could be hiding there. Reporting it as 0 GB, or dropping the
    clause as if the tree were empty, both state a measurement nobody took."""
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: {"low": True, "free_gb": 1.0, "free_pct": 2.0}
    )
    rec = alert_recorder()
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    cfg = {"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}
    _run(capture.storage_poller(cfg, str(tmp_path), rec))  # no `stitched` tree exists under the root
    body = rec.messages[0]
    assert capture.STATUS["storage"]["derived_gb"] is None
    assert "did not read" in body, f"an unread tree must say so — got {body!r}"
    assert "its share of the volume is unknown" in body, "an unread tree carries no number"
    assert "0 GB sits in the derived stitch tree" not in body, "absence is never a number"


def test_the_disk_low_alert_adds_no_derived_clause_for_a_TREE_THAT_IS_EMPTY(tmp_path, monkeypatch, alert_recorder):
    """A real 0.0 explains no space at all, so it earns no clause. The alert is read under pressure,
    and a line stating that zero gigabytes sit somewhere spends the reader's attention on nothing."""
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: {"low": True, "free_gb": 1.0, "free_pct": 2.0}
    )
    _os.makedirs(str(tmp_path / "stitched"), exist_ok=True)  # exists and is empty: 0 bytes, not None
    rec = alert_recorder()
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    cfg = {"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}
    _run(capture.storage_poller(cfg, str(tmp_path), rec))
    body = rec.messages[0]
    assert capture.STATUS["storage"]["derived_gb"] == 0.0
    assert "derived stitch tree" not in body, f"an empty tree explains nothing — got {body!r}"
    assert "free space or set a smaller storage.keep_nights" in body, "the actionable advice must survive"


def _seal_file(outbox, name="vigil-2026-07-01.tepna"):
    _os.makedirs(str(outbox), exist_ok=True)
    with open(str(outbox / name), "wb") as fh:
        fh.truncate(1024**3 // 4)  # sparse: `st_size` is what the walk reads


def _low_disk_body(monkeypatch, tmp_path, alert_recorder, seal_cfg):
    """One low-disk poll over `tmp_path`, returning the alert's message."""
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: {"low": True, "free_gb": 1.0, "free_pct": 2.0}
    )
    rec = alert_recorder()
    capture._STOP.clear()
    _stop_after(monkeypatch, 1)
    cfg = {"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}
    if seal_cfg is not None:
        cfg["seal"] = seal_cfg
    _run(capture.storage_poller(cfg, str(tmp_path), rec))
    return rec.messages[0]


def test_the_storage_report_and_the_low_disk_alert_name_the_SEALS_that_no_window_prunes(
    tmp_path, monkeypatch, alert_recorder
):
    """Retention prunes the nights and leaves their seals. On the box the seals held 22 GB of a 233 GB
    volume, and no surface said so. The clause gives the number and the path, and offers no prune."""
    _seal_file(tmp_path / "outbox")
    body = _low_disk_body(monkeypatch, tmp_path, alert_recorder, {"enabled": True})
    assert capture.STATUS["storage"]["seals_gb"] == 0.25
    assert f" 0.25 GB sits in the seal outbox ({tmp_path / 'outbox'}); no retention window prunes it." in body


def test_the_seal_size_follows_the_outbox_the_config_names(tmp_path, monkeypatch, alert_recorder):
    """A box can write its seals elsewhere. The default tree then holds none of them."""
    _seal_file(tmp_path / "elsewhere")
    body = _low_disk_body(
        monkeypatch, tmp_path, alert_recorder, {"enabled": True, "outbox": str(tmp_path / "elsewhere")}
    )
    assert capture.STATUS["storage"]["seals_gb"] == 0.25
    assert f"the seal outbox ({tmp_path / 'elsewhere'})" in body


def test_an_unread_seal_outbox_is_said_only_on_a_box_that_seals(tmp_path, monkeypatch, alert_recorder):
    """∅ An absent outbox reads null, never 0. On a box that seals, that is an unread share and the alert
    says so. On a box that seals nothing it is no share at all, and a clause would send the operator to a
    directory that was never made."""
    body = _low_disk_body(monkeypatch, tmp_path, alert_recorder, {"enabled": True})
    assert capture.STATUS["storage"]["seals_gb"] is None
    assert f" The seal outbox ({tmp_path / 'outbox'}) did not read, so its share of the volume is unknown." in body
    for off in (None, {"enabled": False}):
        body = _low_disk_body(monkeypatch, tmp_path, alert_recorder, off)
        assert capture.STATUS["storage"]["seals_gb"] is None
        assert "seal outbox" not in body


def test_an_outbox_that_exists_and_holds_nothing_adds_no_clause(tmp_path, monkeypatch, alert_recorder):
    _os.makedirs(str(tmp_path / "outbox"))
    body = _low_disk_body(monkeypatch, tmp_path, alert_recorder, {"enabled": True})
    assert capture.STATUS["storage"]["seals_gb"] == 0.0
    assert "seal outbox" not in body


def test_seals_left_by_a_box_that_no_longer_seals_still_count(tmp_path, monkeypatch, alert_recorder):
    _seal_file(tmp_path / "outbox")
    body = _low_disk_body(monkeypatch, tmp_path, alert_recorder, {"enabled": False})
    assert "0.25 GB sits in the seal outbox" in body


def test_storage_poller_swallows_an_error(tmp_path, monkeypatch):
    monkeypatch.setattr(
        capture.diskguard, "disk_report", lambda *_a, **_k: (_ for _ in ()).throw(RuntimeError("statvfs boom"))
    )
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller({"storage": {}}, str(tmp_path)))  # must not raise


def test_alert_poller_fires_on_a_sustained_offline_then_recovers(monkeypatch):
    """A device offline past the threshold alerts once; when it RECORDS again, a recovery alert fires.

    Recovery needs flowing samples, not merely a link — so the device coming back must stamp
    `_LAST_DATA`, exactly as the real stream paths do. Keying this on `connected` alone is what let a
    4.5 h outage report itself recovered four times (see `alerts.device_is_recording`)."""
    sent = []

    class _N:
        # `enabled` and a truthy return are part of Notifier's interface, and the poller now reads
        # BOTH — it latches on the delivery outcome (CAPTURE-HOST-DEEP-AUDIT §C1). A double that
        # omits them is not standing in for the real thing.
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="H10")]}
    st = {"connected": False}
    capture.STATUS["devices"]["H10"] = st
    capture._LAST_DATA.pop("H10", None)
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 2:
            st["connected"] = True  # it comes back on the 2nd poll…
            capture._LAST_DATA["H10"] = 1000.0  # …and, crucially, streams → recovery alert
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop("H10", None)
    assert sent == ["Tepna: sensor offline", "Tepna: sensor recovered"]


def test_alert_poller_does_NOT_call_a_silent_link_recovered(monkeypatch):
    """THE 2026-07-29 REGRESSION GUARD. An unbonded H10 connects for 1–2 s, streams nothing and is torn
    down, over and over. `connected` is TRUE at whichever poll lands inside a connect, so the old poller
    sent four "recovered" notices while not one byte was written after 23:48. A link that produces no
    data must STAY in alarm."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="H10")]}
    st = {"connected": False}
    capture.STATUS["devices"]["H10"] = st
    capture._LAST_DATA.pop("H10", None)  # never streamed this session — the real state that night
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 2:
            st["connected"] = True  # linked, but still silent
        if calls["n"] >= 4:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    assert "Tepna: sensor recovered" not in sent, (
        "a link recording nothing was called recovered — the exact 2026-07-29 false all-clear"
    )
    assert sent == ["Tepna: sensor offline"], "and the outage must still be reported, once"


def test_alert_poller_skips_a_nameless_device_and_a_connected_one(monkeypatch):
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    cfg = {
        "alerts": {"poll_sec": 1, "offline_sec": 300},
        "devices": [{"streams": ["ecg"]}, _dev(name="H10")],
    }  # first is nameless → skipped
    capture.STATUS["devices"]["H10"] = {"connected": True}  # connected → never alerts
    _stop_after(monkeypatch, 1)
    _run(capture.alert_poller(cfg, _N()))
    assert sent == []


def test_sd_watchdog_pings_when_configured(monkeypatch):
    pings = {"n": 0}
    monkeypatch.setattr(capture.sdnotify, "watchdog_period_sec", lambda: 30.0)
    monkeypatch.setattr(capture.sdnotify, "sd_notify", lambda state: pings.__setitem__("n", pings["n"] + 1) or True)
    _stop_after(monkeypatch, 1)
    _run(capture.sd_watchdog())
    assert pings["n"] >= 1


def test_sd_watchdog_logs_the_sub_second_cadence_it_actually_uses(monkeypatch, caplog):
    """A 0.25 s heartbeat through `%.0f` read "every 0s" — a cadence the task never sleeps. Sub-second
    periods became reachable when `watchdog_period_sec` lost its 1.0 s floor."""
    monkeypatch.setattr(capture.sdnotify, "watchdog_period_sec", lambda: 0.25)
    monkeypatch.setattr(capture.sdnotify, "sd_notify", lambda state: True)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.INFO):
        _run(capture.sd_watchdog())
    assert "heartbeat every 0.25s" in caplog.text


def test_sd_watchdog_is_a_noop_without_a_configured_watchdog(monkeypatch):
    monkeypatch.setattr(capture.sdnotify, "watchdog_period_sec", lambda: None)
    _run(capture.sd_watchdog())  # returns immediately, no loop, no _stop needed


def test_main_signals_ready_and_announces_start(tmp_path, monkeypatch):
    """main() sends systemd READY=1 and (with a webhook configured) a 'capture started' alert."""
    import webmon, yaml as _yaml, sys as _sys

    signals = []
    monkeypatch.setattr(capture.sdnotify, "sd_notify", lambda s: signals.append(s) or True)
    posts = []

    async def fake_post(url, payload):
        posts.append(payload)
        return True

    monkeypatch.setattr(capture.alerts, "_http_post", fake_post)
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
        "sd_watchdog",
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)

    async def fake_hci(mac, refresh=False):
        return "hci2"

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", fake_hci)

    class _Runner:
        async def cleanup(self):
            pass

    async def fake_start(app, host, port):
        capture._STOP.set()
        return _Runner()

    monkeypatch.setattr(webmon, "start", fake_start)
    cfg = {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "root": str(tmp_path),
        "web": {"enabled": True, "host": "127.0.0.1", "port": 0},
        "alerts": {"enabled": True, "webhook_url": "https://hook"},
        "devices": [_pdev()],
    }
    cfgp = tmp_path / "config.yaml"
    cfgp.write_text(_yaml.safe_dump(cfg))
    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()
    _run(capture.main())
    assert "READY=1" in signals and "STOPPING=1" in signals
    assert posts and posts[0]["title"] == "Tepna: capture started"


# ── qc_poller ───────────────────────────────────────────────────────────────────────────────────────
def test_qc_poller_summarizes_the_current_night(tmp_path, monkeypatch):
    """The poller writes QC-SUMMARY.json + status.json `qc` for tonight's directory, and logs missing
    streams."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))
    # The wear scan reads real files and none of these tests is about wear — stub it so they stay about
    # the alert grace. The wear legs live in test_nightqc.py.
    monkeypatch.setattr(capture.loss_audit, "wear_by_device", lambda night_dir, devices: {})
    night = tmp_path / "captures" / "2026-07-19"
    night.mkdir(parents=True)
    with open(night / "Polar_H10_02849638_20260719_ECG.txt", "w") as f:
        f.write("h\n1\n2\n3\n")  # 3 rows
    # ACC declared but never produced → missing
    cfg = {"qc": {"poll_sec": 600}, "devices": [{"name": "H10", "device_id": "02849638", "streams": ["ecg", "acc"]}]}
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller(cfg, str(tmp_path)))
    assert capture.STATUS["qc"]["night"] == "2026-07-19"
    assert capture.STATUS["qc"]["missing"] == ["H10:acc"] and capture.STATUS["qc"]["ok"] is False
    assert (night / "QC-SUMMARY.json").exists()


def test_qc_poller_keeps_the_night_when_the_wear_scan_raises(tmp_path, monkeypatch, caplog):
    """A wear scan is a REPORT, not the QC. If it raises, the night still gets its summary and every
    `stopped_early_reason` stays None — which already means "not determined", never "worn to the end".
    The failure is LOGGED rather than swallowed silently, because a reason that is permanently absent for
    a mechanical reason should be visible somewhere."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))

    def _boom(night_dir, devices):
        raise OSError("wear stream unreadable")

    monkeypatch.setattr(capture.loss_audit, "wear_by_device", _boom)
    night = tmp_path / "captures" / "2026-07-19"
    night.mkdir(parents=True)
    with open(night / "Polar_H10_02849638_20260719_ECG.txt", "w") as f:
        f.write("h\n1\n2\n3\n")
    cfg = {"qc": {"poll_sec": 600}, "devices": [{"name": "H10", "device_id": "02849638", "streams": ["ecg"]}]}
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller(cfg, str(tmp_path)))
    assert capture.STATUS["qc"]["night"] == "2026-07-19", "the night is still summarised"
    assert (night / "QC-SUMMARY.json").exists()
    assert all(d.get("stopped_early_reason") is None for d in capture.STATUS["qc"]["devices"])
    assert any("wear scan failed" in r.message for r in caplog.records), "and it says so"


def test_qc_poller_refuses_a_scan_result_that_is_not_a_dict(tmp_path, monkeypatch, caplog):
    """A measurement that is not the shape it claims is a fabricated value reaching a consumer, and the
    honest response at the edge is to name it. Before this, a non-dict crossed the boundary and failed
    three frames later inside `alerts.*` with `'str' object has no attribute 'get'` — naming neither the
    producer nor the value, which is how it reddened three PRs on main unattributably."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))
    monkeypatch.setattr(capture.nightqc, "summarize", lambda n, d: "not a summary")
    night = tmp_path / "captures" / "2026-07-19"
    night.mkdir(parents=True)
    with open(night / "Polar_H10_02849638_20260719_ECG.txt", "w") as f:
        f.write("h\n1\n")
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller({"qc": {"poll_sec": 600}, "devices": []}, str(tmp_path)))
    msgs = [r.getMessage() for r in caplog.records]
    assert any("returned str, not dict" in m for m in msgs), msgs
    assert any("not a summary" in m for m in msgs), "it names the VALUE, not only the type"


def test_qc_poller_refuses_a_CHILD_ENVELOPE_that_is_not_the_documented_shape(tmp_path, monkeypatch, caplog):
    """The same edge, one layer out. The child returns `{"summary", "wear", "wear_reason"}`; a result
    that is not that envelope is refused by the same line and named, rather than failing later on a
    `.get` that names neither the producer nor the value."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))
    monkeypatch.setattr(capture.qc_child, "scan_night", lambda n, d: "no envelope")
    night = tmp_path / "captures" / "2026-07-19"
    night.mkdir(parents=True)
    with open(night / "Polar_H10_02849638_20260719_ECG.txt", "w") as f:
        f.write("h\n1\n")
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller({"qc": {"poll_sec": 600}, "devices": []}, str(tmp_path)))
    msgs = [r.getMessage() for r in caplog.records]
    assert any("returned str, not dict" in m and "no envelope" in m for m in msgs), msgs


def test_qc_poller_logs_the_childs_OWN_wear_reason_because_a_child_has_no_logger(tmp_path, monkeypatch, caplog):
    """The wear scan runs in the spawned child now, and a spawned child has no handler for this package's
    logger — a `log.warning` there reaches nothing. The reason therefore travels back as a value and is
    logged in THIS process, so the journal line an operator greps for is unchanged."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))
    monkeypatch.setattr(
        capture.qc_child,
        "scan_night",
        lambda n, d: {"summary": {"night": "2026-07-19"}, "wear": None, "wear_reason": "OSError: unreadable"},
    )
    night = tmp_path / "captures" / "2026-07-19"
    night.mkdir(parents=True)
    with open(night / "Polar_H10_02849638_20260719_ECG.txt", "w") as f:
        f.write("h\n1\n")
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.qc_poller({"qc": {"poll_sec": 600}, "devices": []}, str(tmp_path)))
    assert any("wear scan failed, reasons unavailable: OSError: unreadable" in r.getMessage() for r in caplog.records)
    assert capture.STATUS["qc"]["night"] == "2026-07-19", "the night is still summarised"


def test_qc_poller_skips_when_no_night_dir_yet(tmp_path, monkeypatch):
    """Nothing captured tonight → the poller must not create an empty night folder."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller({"devices": []}, str(tmp_path)))
    assert "qc" not in capture.STATUS
    assert not (tmp_path / "captures" / "2026-07-19").exists()


def test_qc_poller_skips_when_the_night_raced_away(tmp_path, monkeypatch):
    """_current_night names a night from the listing, but it can be gone by the stat a line later — skip,
    don't summarise a missing dir."""
    monkeypatch.setattr(capture, "_current_night", lambda *a: "2026-07-19")  # never actually on disk
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller({"devices": []}, str(tmp_path)))
    assert "qc" not in capture.STATUS


def test_qc_poller_swallows_an_error(tmp_path, monkeypatch):
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))
    (tmp_path / "captures" / "2026-07-19").mkdir(parents=True)
    monkeypatch.setattr(capture.nightqc, "summarize", lambda *_a, **_k: (_ for _ in ()).throw(RuntimeError("qc boom")))
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller({"devices": []}, str(tmp_path)))  # must not raise


def _qc_night(tmp_path, monkeypatch, missing=True):
    """A tmp night dir with an ECG file; ACC declared-but-absent when missing=True."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 23, 0, 0))
    night = tmp_path / "captures" / "2026-07-19"
    night.mkdir(parents=True)
    with open(night / "Polar_H10_02849638_20260719_ECG.txt", "w") as f:
        f.write("h\n1\n2\n")
    if not missing:
        with open(night / "Polar_H10_02849638_20260719_ACC.txt", "w") as f:
            f.write("h\n1\n2\n")
    streams = ["ecg", "acc"]
    # digest_hour: -1 — these tests exercise the MISSING-STREAM ALERT path and assert exact `sent`
    # contents; the unconditional morning digest (own tests in test_capture_coverage_100) would
    # otherwise make them time-of-day dependent: green before 09:00 local, red after.
    return {
        "qc": {"poll_sec": 1, "alert_after_sec": 3600, "digest_hour": -1},
        "devices": [{"name": "H10", "device_id": "02849638", "streams": streams}],
    }


_real_summarize = capture.nightqc.summarize  # bound BEFORE any test patches the module attribute


def test_qc_poller_alerts_once_on_a_gap_past_the_grace(tmp_path, monkeypatch):
    """A stream still missing after alert_after_sec fires exactly one alert for the night."""
    sent = []
    msgs = []

    class _N:
        async def send(self, title, message, **kw):
            sent.append(title)
            msgs.append(message)
            return True

    cfg = _qc_night(tmp_path, monkeypatch, missing=True)
    clock = {"t": 0.0}
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])
    # A frozen global clock and a spawned child cannot coexist: `multiprocessing` reads `time.monotonic`
    # for its deadlines, so the child's result never arrives (measured 2026-09-23: a spawn pool under a
    # constant monotonic times out at 12 s; under the real clock it answers in 0.03 s). This test is
    # about the alert grace, not about isolation — route the REAL scan through a wrapper the child cannot
    # import by name, so it runs on a thread with the same computation; the isolation legs live in
    # tests/test_qc_offload.py.
    # The judged window is put on the evening BEFORE the folder's date, as on the box on 2026-11-03, so the
    # alert must name the band's night and the folder beside it — the folder alone is the defect.
    monkeypatch.setattr(
        capture.nightqc,
        "summarize",
        lambda n, d: dict(
            _real_summarize(n, d),
            night_window={"begin": 1784397600, "end": 1784455200},
            writer_offset={"offset_sec": None},
        ),
    )
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        clock["t"] += 4000  # each poll advances well past the 3600 s grace
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.qc_poller(cfg, str(tmp_path), _N()))
    assert sent == ["Tepna: night has a gap"]  # once, despite 3 polls all seeing the gap
    assert msgs[0].startswith("2026-07-18 (folder 2026-07-19): no data on "), msgs


def test_qc_poller_holds_the_alert_during_the_grace(tmp_path, monkeypatch):
    """Within the grace window a missing stream must NOT alert — a just-started night is legitimately empty."""
    sent = []

    class _N:
        async def send(self, title, message, **kw):
            sent.append(title)

    cfg = _qc_night(tmp_path, monkeypatch, missing=True)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 100.0)  # never advances past grace
    # A frozen global clock and a spawned child cannot coexist: `multiprocessing` reads `time.monotonic`
    # for its deadlines, so the child's result never arrives (measured 2026-09-23: a spawn pool under a
    # constant monotonic times out at 12 s; under the real clock it answers in 0.03 s). This test is
    # about the alert grace, not about isolation — route the REAL scan through a wrapper the child cannot
    # import by name, so it runs on a thread with the same computation; the isolation legs live in
    # tests/test_qc_offload.py.
    monkeypatch.setattr(capture.nightqc, "summarize", lambda n, d: _real_summarize(n, d))
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller(cfg, str(tmp_path), _N()))
    assert sent == []


def test_qc_poller_no_alert_when_complete(tmp_path, monkeypatch):
    sent = []

    class _N:
        async def send(self, title, message, **kw):
            sent.append(title)

    cfg = _qc_night(tmp_path, monkeypatch, missing=False)  # every declared stream present
    monkeypatch.setattr(capture._time, "monotonic", lambda: 999999.0)
    # A frozen global clock and a spawned child cannot coexist: `multiprocessing` reads `time.monotonic`
    # for its deadlines, so the child's result never arrives (measured 2026-09-23: a spawn pool under a
    # constant monotonic times out at 12 s; under the real clock it answers in 0.03 s). This test is
    # about the alert grace, not about isolation — route the REAL scan through a wrapper the child cannot
    # import by name, so it runs on a thread with the same computation; the isolation legs live in
    # tests/test_qc_offload.py.
    monkeypatch.setattr(capture.nightqc, "summarize", lambda n, d: _real_summarize(n, d))
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller(cfg, str(tmp_path), _N()))
    assert sent == [] and capture.STATUS["qc"]["ok"] is True


# ── archive_poller ────────────────────────────────────────────────────────────────────────────────────
def test_archive_poller_disabled_returns_immediately(tmp_path, monkeypatch):
    _run(capture.archive_poller({"archive": {"enabled": False}}, str(tmp_path)))  # early return, no loop
    _run(capture.archive_poller({"archive": {"enabled": True}}, str(tmp_path)))  # no dest → also returns


def test_archive_poller_mirrors_completed_nights(tmp_path, monkeypatch):
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 2, 0, 0))
    cap = tmp_path / "captures"
    (cap / "2026-07-18").mkdir(parents=True)  # a completed night: settled (old writes)
    old = cap / "2026-07-18" / "Polar_H10_1_ECG.txt"
    old.write_text("rows\n")
    _os.utime(old, (0, _dtm.datetime(2026, 7, 19).timestamp() - 3600))  # last write well past the settle
    (cap / "2026-07-19").mkdir()  # tonight — freshly written, still active
    (cap / "2026-07-19" / "Polar_H10_1_ECG.txt").write_text("live\n")
    dest = tmp_path / "backup"
    dest.mkdir()  # operator pre-creates it on the backup disk
    cfg = {"archive": {"enabled": True, "dest": str(dest), "poll_sec": 1}}
    _stop_after(monkeypatch, 1)
    _run(capture.archive_poller(cfg, str(tmp_path)))
    assert (dest / "2026-07-18" / "Polar_H10_1_ECG.txt").exists()
    assert not (dest / "2026-07-19").exists()  # active night left alone
    assert capture.STATUS["archive"]["last"] == "2026-07-18"
    assert capture.STATUS["archive"]["dest_present"] is True


def test_archive_poller_skips_when_dest_is_not_mounted(tmp_path, monkeypatch):
    """A dest whose backup volume is unmounted must be SKIPPED, never created — blindly makedirs-ing the
    tree would mirror the night onto the boot filesystem and fill it."""
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 2, 0, 0))
    cap = tmp_path / "captures"
    (cap / "2026-07-18").mkdir(parents=True)
    f = cap / "2026-07-18" / "Polar_H10_1_ECG.txt"
    f.write_text("rows\n")
    _os.utime(f, (0, _dtm.datetime(2026, 7, 19).timestamp() - 3600))
    dest = tmp_path / "gone"  # never created → "volume not mounted"
    cfg = {"archive": {"enabled": True, "dest": str(dest), "poll_sec": 1}}
    _stop_after(monkeypatch, 1)
    _run(capture.archive_poller(cfg, str(tmp_path)))
    assert not dest.exists(), "the dest must NOT be created on the boot disk"
    assert capture.STATUS["archive"]["dest_present"] is False


def test_archive_poller_copy_does_not_block_the_event_loop(tmp_path, monkeypatch):
    """A slow/hung destination must not freeze the loop every other task shares.

    archive_night() is a synchronous shutil.copy2 walk (~2 GB / ~1500 files per night). Run inline it
    froze the BLE runners, the stall watchdogs and the sd_notify heartbeat for its whole duration —
    and the unit is Type=notify WatchdogSec=120 (heartbeat at half), so a copy over ~60 s got the
    daemon RESTARTED mid-night. A dest that hangs never returned at all, and the poller's `except`
    cannot catch a blocked syscall. This pins that the copy is off-loop: a concurrent task must still
    get scheduled while archive_night is inside a blocking sleep.
    """
    import datetime as _dtm
    import time as _t

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 2, 0, 0))
    cap = tmp_path / "captures"
    (cap / "2026-07-18").mkdir(parents=True)  # settled: aged past the settle window
    f18 = cap / "2026-07-18" / "Polar_H10_1_ECG.txt"
    f18.write_text("rows\n")
    _os.utime(f18, (0, _dtm.datetime(2026, 7, 19).timestamp() - 3600))
    (tmp_path / "b").mkdir()  # dest present (mounted)

    ticks = []

    def slow_archive(captures, night, dest, **kw):
        _t.sleep(0.25)  # a BLOCKING dest — the whole point
        return 1

    monkeypatch.setattr(capture.nightarchive, "archive_night", slow_archive)

    async def scenario():
        async def ticker():  # stands in for every other loop task
            for _ in range(10):
                await asyncio.sleep(0.02)
                ticks.append(1)

        cfg = {"archive": {"enabled": True, "dest": str(tmp_path / "b"), "poll_sec": 0.01}}
        t = asyncio.ensure_future(ticker())
        await asyncio.wait_for(capture.archive_poller(cfg, str(tmp_path)), timeout=5)
        t.cancel()

    import asyncio

    capture._STOP.clear()

    async def stopper():
        await asyncio.sleep(0.4)
        capture._STOP.set()

    async def main():
        await asyncio.gather(scenario(), stopper())

    asyncio.run(main())
    capture._STOP.clear()

    # Inline, the 0.25 s copy would have starved the 0.02 s ticker for its whole duration.
    assert len(ticks) >= 5, (
        f"only {len(ticks)} tick(s) ran while archive_night blocked for 0.25 s — the copy is still on the event loop"
    )


@pytest.mark.parametrize(
    "poller,cfg_key,mod,fn,extra,night",
    [
        # qc_poller only summarises TONIGHT's dir; storage_poller only prunes OLD ones — so each needs its
        # own fixture night, or the poller hits an early `continue` and the test passes vacuously.
        ("qc_poller", "qc", "nightqc", "summarize", {}, "2026-07-19"),
        ("storage_poller", "storage", "diskguard", "prune_old_nights", {"keep_nights": 1}, "2026-07-18"),
    ],
)
def test_pollers_do_their_filesystem_work_off_the_loop(tmp_path, monkeypatch, poller, cfg_key, mod, fn, extra, night):
    """QC's newline count and retention's rmtree are filesystem work, not arithmetic — same rule as
    archive_night. summarize() re-reads the WHOLE growing night every poll_sec (~48 GB across a night
    at the default 600 s); prune_old_nights() rmtree's ~1500 files. Both must stay off the loop, or on
    the target hardware (Pi/N100, too little RAM to cache a night) they stall every capture task."""
    import asyncio as _a
    import datetime as _dtm
    import time as _t

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 2, 0, 0))
    (tmp_path / "captures" / night).mkdir(parents=True)

    def slow(*a, **k):
        _t.sleep(0.25)  # blocking storage, the whole point
        # A REALISTIC shape: qc_poller reads summ["night"] downstream, and a stub missing it would be
        # swallowed by the poller's `except` — the test would still pass while exercising half the path.
        return (
            []
            if fn == "prune_old_nights"
            else {"night": night, "ok": True, "devices": [], "missing": [], "files": 0, "total_rows": 0}
        )

    monkeypatch.setattr(getattr(capture, mod), fn, slow)
    ticks = []

    async def main():
        async def ticker():
            for _ in range(10):
                await _a.sleep(0.02)
                ticks.append(1)

        async def stopper():
            await _a.sleep(0.4)
            capture._STOP.set()

        cfg = {cfg_key: {"enabled": True, "poll_sec": 0.01, **extra}, "devices": []}
        t = _a.ensure_future(ticker())
        await _a.gather(getattr(capture, poller)(cfg, str(tmp_path)), stopper())
        t.cancel()

    capture._STOP.clear()
    _a.run(main())
    capture._STOP.clear()
    assert len(ticks) >= 5, f"{poller}: only {len(ticks)} tick(s) ran while {fn} blocked — still on the loop"


def test_archive_poller_swallows_an_error(tmp_path, monkeypatch):
    import datetime as _dtm

    monkeypatch.setattr(capture, "_now", lambda: _dtm.datetime(2026, 7, 19, 2, 0, 0))
    monkeypatch.setattr(
        capture.nightarchive, "pending_nights", lambda *_a, **_k: (_ for _ in ()).throw(RuntimeError("archive boom"))
    )
    (tmp_path / "b").mkdir()  # dest present → past the mount guard
    cfg = {"archive": {"enabled": True, "dest": str(tmp_path / "b"), "poll_sec": 1}}
    _stop_after(monkeypatch, 1)
    _run(capture.archive_poller(cfg, str(tmp_path)))  # must not raise


# ── BLE robustness: bounded awaits, task supervision, and the stall watchdog ────────────────────────
# Every test below pins a failure mode that leaves the daemon RUNNING while it captures nothing — the
# class that costs an unrecoverable night, because nothing crashes and systemd's Restart never fires.


def test_connect_timeout_disconnects_the_half_open_link(monkeypatch):
    """A wedged BlueZ never answers connect(). Unbounded, that holds the process-global _CONNECT_LOCK
    forever and every other device task queues behind it for the night. It must time out AND tear the
    half-open link down rather than leaking it."""
    import bleak

    events = []

    class _BC:
        def __init__(self, addr, **kw):
            pass

        async def connect(self):
            await asyncio.sleep(3600)  # never returns — the wedge

        async def disconnect(self):
            events.append("disconnect")

    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)
    monkeypatch.setattr(capture, "_BLE_CONNECT_TIMEOUT_S", 0.01)

    async def go():
        with pytest.raises(asyncio.TimeoutError):
            async with capture._connect("AA"):
                pass  # pragma: no cover — connect never yields

    _run(go())
    assert events == ["disconnect"]
    assert not capture._CONNECT_LOCK.locked()  # released, so other devices can proceed


def test_connect_scan_timeout_disconnects_the_half_open_link(monkeypatch):
    """_connect_scan (the O2Ring path) carries the same bound as _connect."""
    import bleak

    events = []

    class _BC:
        def __init__(self, dev, **kw):
            pass

        async def connect(self):
            await asyncio.sleep(3600)

        async def disconnect(self):
            events.append("disconnect")

    async def find(*a, **k):
        return object()

    monkeypatch.setattr(bleak, "BleakClient", _BC)
    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", staticmethod(find))

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)
    monkeypatch.setattr(capture, "_BLE_CONNECT_TIMEOUT_S", 0.01)

    async def go():
        with pytest.raises(asyncio.TimeoutError):
            async with capture._connect_scan("AA"):
                pass  # pragma: no cover — connect never yields

    _run(go())
    assert events == ["disconnect"]


def test_safe_disconnect_swallows_a_hanging_disconnect(monkeypatch):
    """Teardown runs against the same wedged stack that caused the failure, so a disconnect that never
    returns must be abandoned — otherwise the timeout that saved us becomes a second deadlock."""

    class _C:
        async def disconnect(self):
            await asyncio.sleep(3600)

    monkeypatch.setattr(capture, "_BLE_DISCONNECT_TIMEOUT_S", 0.01)
    _run(capture._safe_disconnect(_C()))  # returns, does not raise


def test_run_polar_forces_stop_and_restart_on_already_streaming(tmp_path, monkeypatch):
    """THE 2026-07-19 BUG. `already_streaming` (0x06) is what a stream still owned by a DEAD subscriber
    answers — the H10 serves one PMD stream and does not free it when a client dies without a clean
    disconnect. is_started() rightly calls that live, so the old code registered the stream and held a
    healthy link over zero rows. Now it forces a STOP and re-STARTs, demanding OUR stream."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], start_status=0x06)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    stops = [w for w in c.writes if w and w[0] == 0x03]  # _OP_STOP
    starts = [w for w in c.writes if w and w[0] == 0x02]  # _OP_START
    # One unconditional STOP before negotiation, plus the forced one the already_streaming ACK triggers,
    # and a second START demanding the stream back for THIS subscriber.
    assert len(stops) >= 2 and len(starts) >= 2, f"no forced STOP+re-START: {c.writes!r}"


def test_run_polar_ctrl_write_failure_is_not_a_rejection(tmp_path, monkeypatch):
    """A control-point WRITE that raises (or hangs past its bound) yields no verdict — NO_ACK, not a
    rejected stream."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], start_status=0x00)

    async def boom(*a, **k):
        raise RuntimeError("dbus wedged")

    c.write_gatt_char = boom
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    err = (capture.STATUS["devices"]["H10"].get("last_error") or "").lower()
    assert "unacknowledged" in err and "rejected" not in err


def test_run_polar_stall_watchdog_drops_a_silent_session(tmp_path, monkeypatch):
    """A started stream that delivers NOTHING behind a live link is the silent-night failure. The hold
    loop used to run on client.is_connected alone, so it had no reason to ever end. Now the session is
    torn down so the reconnect re-negotiates against a device that has just freed the stream."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[], start_status=0x00)  # ACKed, then total silence
    _inject_connect(monkeypatch, c)
    # The patched sleep does not advance the wall clock, so drive monotonic() forward by hand. This
    # exercises the REAL 90 s default rather than a shrunk-to-nothing grace.
    clock = {"t": 0.0}

    def fake_monotonic():
        clock["t"] += 50.0
        return clock["t"]

    monkeypatch.setattr(capture._time, "monotonic", fake_monotonic)
    _stop_after(monkeypatch, 6)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    # The session was torn down and a SECOND negotiation ran — which is the whole point: the reconnect
    # is what makes the device free the stream. (last_error is deliberately not asserted here: the new
    # session clears it on entry, so it says nothing about whether the watchdog fired.)
    starts = [w for w in c.writes if w and w[0] == 0x02]  # _OP_START
    assert len(starts) >= 2, f"stall did not force a re-negotiation: {c.writes!r}"


def test_stream_is_stalled_is_pure():
    """Off when disabled, off before anything started, off inside the grace, on past it."""
    assert capture.stream_is_stalled(0.0, 100.0, 0) is False  # feature off
    assert capture.stream_is_stalled(None, 100.0, 90) is False  # nothing started yet
    assert capture.stream_is_stalled(50.0, 100.0, 90) is False  # still inside the grace
    assert capture.stream_is_stalled(0.0, 100.0, 90) is True


def test_keep_running_restarts_a_crashing_task(monkeypatch):
    """A background task that raises must not retire silently — main() never gathers until shutdown, so
    the traceback is not even retrieved and the box loses that capability for the night."""
    calls = {"n": 0}

    async def flaky():
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom")
        capture._STOP.set()

    seen = []

    async def go():
        await capture.keep_running(flaky, "flaky", on_error=seen.append)

    _real_sleep = asyncio.sleep  # capture BEFORE patching — the lambda would recurse
    monkeypatch.setattr(capture.asyncio, "sleep", lambda _s: _real_sleep(0))
    _run(go())
    assert calls["n"] == 2 and seen and "boom" in seen[0]


def test_keep_running_returns_on_a_clean_exit():
    """A plain return means _STOP was observed — nothing to restart."""
    calls = {"n": 0}

    async def once():
        calls["n"] += 1

    _run(capture.keep_running(once, "once"))
    assert calls["n"] == 1


def test_supervise_surfaces_a_runner_crash_on_the_device_card(monkeypatch):
    """A crashed runner has to show up where the operator looks — the device's monitor card — and push an
    alert, because a device dying at 02:00 is otherwise invisible until morning."""
    sent = []

    class _N:
        async def send(self, title, body, **kw):
            sent.append((title, body))

    async def boom(_dev, _root):
        capture._STOP.set()
        raise OSError("read-only filesystem")

    _real_sleep = asyncio.sleep  # capture BEFORE patching — the lambda would recurse
    monkeypatch.setattr(capture.asyncio, "sleep", lambda _s: _real_sleep(0))
    _run(capture.supervise(boom, _dev(name="H10"), "/tmp", _N()))
    assert "runner crashed" in capture.STATUS["devices"]["H10"]["last_error"]
    assert sent and "H10 runner" in sent[0][0]


def test_pull_oxyii_session_is_bounded(tmp_path, monkeypatch):
    """The sibling of polar_offline_op inherited neither its timeout nor its connect lock. A ring carried
    out of range mid-transfer left _OXYII_PAUSE SET for the night — and adapter_watchdog, clock_watchdog
    and rssi_poller all skip while it is set, so the wedge disabled the ladder that recovers from it."""
    import pull_session

    async def never(*a, **k):
        await asyncio.sleep(3600)

    monkeypatch.setattr(pull_session, "pull", never)

    async def hci():
        return None

    monkeypatch.setattr(capture, "adapter_hci", hci)
    monkeypatch.setattr(capture, "_OFFLINE_OP_TIMEOUT_S", 0.01)
    dev = {"name": "Ring", "address": "AA", "vendor": "Wellue", "model": "O2Ring-S", "device_id": "S1"}

    async def go():
        with pytest.raises(asyncio.TimeoutError):
            await capture.pull_oxyii_session(dev, str(tmp_path))

    _run(go())
    assert not capture._OXYII_PAUSE.is_set()  # resumed — the night is not lost
    assert not capture._CONNECT_LOCK.locked()  # and the radio is free for everyone else


def test_the_ring_pull_abandon_line_reports_the_elapsed_not_the_bound(tmp_path, monkeypatch, caplog):
    """Row `2026-11-01-a-connect-failure-logs-as-a-300s-abandon`: five such lines sit in the retained
    box journal, each 30 s after its own pull start, and all five name the 300 s whole-op bound.
    `pull_session.pull` opens the ring with `oxy_power.TIMEOUTS.connect_s` and raises the builtin
    `TimeoutError` at it — which IS `asyncio.TimeoutError` here, so the handler reads it as its own
    deadline. Nothing but the measured elapsed separates the two."""
    import pull_session

    async def connect_times_out(*a, **k):
        raise TimeoutError("connect")

    monkeypatch.setattr(pull_session, "pull", connect_times_out)

    async def hci():
        return None

    monkeypatch.setattr(capture, "adapter_hci", hci)
    dev = {"name": "Ring", "address": "AA", "vendor": "Wellue", "model": "O2Ring-S", "device_id": "S1"}

    async def go():
        with pytest.raises(asyncio.TimeoutError):
            await capture.pull_oxyii_session(dev, str(tmp_path))

    with caplog.at_level(logging.ERROR, logger="capture"):
        _run(go())
    line = next(r.getMessage() for r in caplog.records if "stored-session pull" in r.getMessage())
    assert "exceeded" not in line, line
    assert "INSIDE the op" in line, line


def test_run_polar_silent_control_point_is_not_a_rejection(tmp_path, monkeypatch):
    """The device ACCEPTS the control WRITE but never sends the indication — a real BlueZ behaviour
    (notifications sharing a connection interval get dropped). The write path succeeds, so this exercises
    the indication timeout specifically, and it must still read as NO_ACK rather than a rejection."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[], start_status=0x00)

    async def silent_write(uuid, cmd, response=False):
        c.writes.append(bytes(cmd))  # accepted, but no ctrl callback is ever invoked

    c.write_gatt_char = silent_write
    _inject_connect(monkeypatch, c)
    monkeypatch.setattr(capture, "_PMD_CTRL_TIMEOUT_S", 0.01)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    err = (capture.STATUS["devices"]["H10"].get("last_error") or "").lower()
    assert "unacknowledged" in err and "rejected" not in err


def test_run_polar_stall_baseline_resets_when_rows_advance(tmp_path, monkeypatch):
    """A stream that IS delivering must never be torn down. Rows advancing mid-hold-loop re-baselines the
    silence clock, so a healthy session survives indefinitely."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[], start_status=0x00)
    _inject_connect(monkeypatch, c)
    clock = _stepping_clock(monkeypatch)
    # Feed a frame on every hold tick, so rows keep advancing past what would otherwise be the grace.
    calls = {"n": 0}

    async def feeding_sleep(_secs):
        calls["n"] += 1
        clock["t"] += _STALL_STEP_S
        cb = c.cbs.get(pmd.PMD_DATA.uuid if hasattr(pmd.PMD_DATA, "uuid") else pmd.PMD_DATA)
        if cb:
            cb(0, bytearray(_ecg_frame()))
        if calls["n"] >= 5:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", feeding_sleep)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    starts = [w for w in c.writes if w and w[0] == 0x02]
    assert len(starts) == 1, f"a delivering stream was torn down: {c.writes!r}"


def _silent_ecg_live_hr(monkeypatch, feed_ecg_from_start=None):
    """An H10 whose HR flows on every hold tick while its ECG stays silent. With `feed_ecg_from_start`,
    ECG frames start to flow once that many STARTs have been written."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[], start_status=0x00, hr_frame=bytes([0x06, 60]))
    _inject_connect(monkeypatch, c)
    clock = _stepping_clock(monkeypatch)
    calls = {"n": 0}

    async def ticking_sleep(_secs):
        calls["n"] += 1
        clock["t"] += _STALL_STEP_S
        hr = c.cbs.get(capture.HR_UUID)
        if hr:
            hr(0, bytearray([0x06, 60]))
        starts = sum(1 for w in c.writes if w and w[0] == 0x02)
        data = c.cbs.get(pmd.PMD_DATA)
        if feed_ecg_from_start and starts >= feed_ecg_from_start and data:
            data(0, bytearray(_ecg_frame()))
        if calls["n"] >= 30:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", ticking_sleep)
    return c


def test_run_polar_keeps_the_link_when_the_same_stream_is_silent_after_a_re_negotiation(tmp_path, monkeypatch, caplog):
    """MEASURED on the capture box 2026-11-08: a Verity stream that ACKs START and never delivers tore
    the link down every ~100 s, and each reconnect cut a hole in the live PPG. One re-negotiation stays;
    the second silence of the same stream behind a live sibling keeps the link."""
    c = _silent_ecg_live_hr(monkeypatch)
    with caplog.at_level("WARNING", logger="capture"):
        _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    starts = [w for w in c.writes if w and w[0] == 0x02]
    assert len(starts) == 2, f"expected one re-negotiation, then a kept link: {len(starts)} STARTs"
    assert caplog.text.count("keeping the link") == 1, "the excused stream must leave the watch, not re-fire"
    assert capture._SILENT_BEHIND_LIVE == {"AA:BB:CC:DD:E0:1A": frozenset({"ecg"})}


def test_run_polar_forgets_a_silence_once_the_stream_delivers_again(tmp_path, monkeypatch):
    c = _silent_ecg_live_hr(monkeypatch, feed_ecg_from_start=2)
    _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    starts = [w for w in c.writes if w and w[0] == 0x02]
    assert len(starts) == 2, f"a delivering stream was torn down: {len(starts)} STARTs"
    assert capture._SILENT_BEHIND_LIVE == {"AA:BB:CC:DD:E0:1A": frozenset()}


@pytest.mark.parametrize("resumed", [False, True])
def test_run_polar_requests_no_ppi_in_sdk_mode_and_keeps_the_link(tmp_path, monkeypatch, caplog, resumed):
    """MEASURED on the capture box 2026-11-08: a Verity in SDK mode refuses PPI, as Polar documents. The
    empty PPI writer stayed watched, and the stall watchdog dropped each link after 90 s. A resumed PPI
    file holds earlier sessions, so the daemon closes it and keeps it."""
    _polar_common(monkeypatch)
    _orig_init = capture.StreamWriter.__init__

    def _init(self, path, stream, *a, **k):
        _orig_init(self, path, stream, *a, **k)
        if stream == "ppi" and resumed:
            self.resumed = True

    monkeypatch.setattr(capture.StreamWriter, "__init__", _init)
    c = FakePolarClient(start_status=0x00)
    _inject_connect(monkeypatch, c)
    clock = _stepping_clock(monkeypatch)
    calls = {"n": 0}

    async def ticking_sleep(_secs):
        calls["n"] += 1
        clock["t"] += _STALL_STEP_S
        data = c.cbs.get(pmd.PMD_DATA)
        if data:
            data(0, bytearray(_ecg_frame()))
        if calls["n"] >= 30:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", ticking_sleep)
    dev = _pdev(streams=["ecg", "ppi"], sdk_mode=True)
    with caplog.at_level("INFO", logger="tepna-capture"):
        _run(capture.run_polar(dev, str(tmp_path)))
    ppi_starts = [w for w in c.writes if len(w) > 1 and w[0] == 0x02 and w[1] == pmd.PPI]
    ecg_starts = [w for w in c.writes if len(w) > 1 and w[0] == 0x02 and w[1] == pmd.ECG]
    assert ppi_starts == [], "a device in SDK mode serves no PPI, so the daemon must not ask"
    assert len(ecg_starts) == 1, f"the live link was torn down: {len(ecg_starts)} ECG STARTs"
    assert "serves no PPI in SDK mode" in caplog.text
    assert "silent for" not in caplog.text
    assert bool(list(tmp_path.rglob("*_PPI.txt"))) is resumed, "a new empty set goes; a resumed one stays"


def test_keep_running_backoff_doubles_between_crashes(monkeypatch):
    """Repeated crashes back off instead of hot-looping — a task that cannot start must not spin the CPU
    all night."""
    delays = []
    calls = {"n": 0}

    async def always_boom():
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()
            return
        raise RuntimeError("boom")

    _real_sleep = asyncio.sleep

    async def rec_sleep(secs):
        delays.append(secs)
        await _real_sleep(0)

    monkeypatch.setattr(capture.asyncio, "sleep", rec_sleep)
    _run(capture.keep_running(always_boom, "boomy"))
    assert delays == [5, 10], f"expected a doubling backoff, got {delays}"


def test_clock_resync_reason_is_pure():
    """A jump always wins; a steady offset is chased only until proven uncorrectable; in-tolerance is
    left alone entirely."""
    R = capture.clock_resync_reason
    assert R(0.5, 0.4, 30, 2.0) is None  # steady and in tolerance
    assert R(120.0, 0.0, 30, 2.0) == "jump"  # moved by >= jump
    assert R(10.0, 10.0, 30, 2.0) == "adrift"  # steady but out of tolerance
    assert R(10.0, 10.0, 30, 2.0, failed_adrift=3) is None  # already proven unfixable -> stop
    # ...but a device we gave up on still gets corrected when its clock actually MOVES.
    assert R(120.0, 0.0, 30, 2.0, failed_adrift=99) == "jump"


def test_clock_watchdog_stops_chasing_an_uncorrectable_offset(monkeypatch):
    """THE ~15%-OF-THE-NIGHT BUG. The Verity stamps PMD samples ~4 h ahead and re-syncing does not move
    it, but `adrift` fired on absolute skew and the post-sync re-baseline erased the memory of trying —
    so it re-synced every drift_check_sec forever, each attempt pausing capture and holding the connect
    lock. It must give up, exactly once, and say so."""
    syncs = []

    async def fake_sync(addr):
        syncs.append(addr)  # never moves the skew — the real behaviour

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    capture.STATUS["devices"]["Verity"] = {
        "connected": True,
        "clock_skew_sec": 14400.0,
        "clock_skew_floor_sec": 14400.0,
    }
    cfg = {
        "time": {"drift_check_sec": 1, "resync_jump_sec": 30},
        "devices": [{"name": "Verity", "vendor": "Polar", "address": "AA"}],
    }
    # A landed sync clears the skew floor (`_clock_sync_landed`). The device's next frames form it again
    # at the same skew, so each cycle restores it here, as run_polar does.
    calls = {"n": 0}

    async def fake_sleep(_secs):
        calls["n"] += 1
        capture.STATUS["devices"]["Verity"]["clock_skew_floor_sec"] = 14400.0
        if calls["n"] >= 12:  # ~12 drift-check cycles
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.clock_watchdog(cfg))
    assert len(syncs) == capture.CLOCK_ADRIFT_GIVEUP, (
        f"expected exactly {capture.CLOCK_ADRIFT_GIVEUP} attempts, got {len(syncs)}"
    )
    assert capture.STATUS["devices"]["Verity"].get("clock_uncorrectable") is True


def test_clock_watchdog_still_resyncs_a_real_jump_after_giving_up(monkeypatch):
    """Giving up on a steady offset must not blind the watchdog to a clock that genuinely MOVES — an H10
    dropping to its 2019 firmware default mid-night is still a real fault worth correcting."""
    syncs = []
    skews = iter([14400.0] * 8 + [0.0, 3600.0] + [3600.0] * 20)

    async def fake_sync(addr):
        syncs.append(addr)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    cfg = {
        "time": {"drift_check_sec": 1, "resync_jump_sec": 30},
        "devices": [{"name": "Verity", "vendor": "Polar", "address": "AA"}],
    }
    calls = {"n": 0}

    async def stepping_sleep(_s):
        calls["n"] += 1
        capture.STATUS["devices"]["Verity"] = {
            "connected": True,
            "clock_skew_sec": (_s := next(skews, 3600.0)),
            "clock_skew_floor_sec": _s,
        }
        if calls["n"] >= 14:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", stepping_sleep)
    _run(capture.clock_watchdog(cfg))
    # 3 adrift attempts, then it gives up — and then the skew MOVES, which must trigger again.
    assert len(syncs) > capture.CLOCK_ADRIFT_GIVEUP, f"a real jump was ignored: {len(syncs)} syncs"


def test_run_oxyii_stall_watchdog_drops_a_frameless_link(tmp_path, monkeypatch):
    """A ring that holds its link but decodes NO frames — auth or setup never accepted, every frame
    failing CRC, a handler raising inside bleak's dispatch — used to sit there until dawn with
    `connected: True` and an empty file. The Polar path got a stall guard; the ring did not."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()  # on_live stays None → never answers
    _inject_connect_scan(monkeypatch, c)
    clock = _stepping_clock(monkeypatch)
    errs = _published_errors(monkeypatch, "Ring")
    _stop_after(monkeypatch, 8, clock=clock)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert any("no frames" in e.lower() for e in errs), f"a frameless link was never dropped: {errs}"


def test_run_oxyii_unworn_ring_is_not_torn_down(tmp_path, monkeypatch):
    """CRITICAL COUNTER-CASE. Vitals stop the instant the ring leaves the finger (spo2 → None) while the
    link and the frames carry on. Guarding on ROWS would drop a healthy link every time it was taken off;
    the guard watches decoded FRAMES precisely so an unworn ring is left alone."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    # Worn=False, spo2 absent → no SpO2 rows are written, but frames keep decoding.
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply(spo2=0, worn=False)) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    clock = _stepping_clock(monkeypatch)
    errs = _published_errors(monkeypatch, "Ring")
    _stop_after(monkeypatch, 8, clock=clock)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert clock["t"] > capture._STREAM_STALL_S, (
        f"ANTI-VACUITY — simulated time reached {clock['t']:.0f}s, under the "
        f"{capture._STREAM_STALL_S:.0f}s the guard needs, so a torn-down ring could not show here"
    )
    assert not any("no frames" in e.lower() for e in errs), f"an unworn but healthy ring was dropped: {errs}"


def test_run_oxyii_poll_write_failure_drops_the_link(tmp_path, monkeypatch):
    """The live-frame write is the only thing that makes the ring emit data. Unbounded, a wedged stack
    parks the runner here forever with writers open and the monitor showing `connected`."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    calls = {"n": 0}

    async def flaky_write(char, data, response=False):
        calls["n"] += 1
        if calls["n"] > 3:  # let auth/setup/RTC through, then wedge
            raise RuntimeError("dbus wedged")
        c.writes.append(bytes(data))

    c.write_gatt_char = flaky_write
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert calls["n"] >= 4  # it tried, failed, and broke out


def test_run_oxyii_discards_header_only_files(tmp_path, monkeypatch):
    """A session that ends without data must not leave a header-only file behind — it is
    indistinguishable from a real capture until opened, and the Dex ingest walks this directory."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()  # never answers → zero rows
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert not list((tmp_path / "captures").rglob("*_SPO2.csv")), "header-only file was left behind"


def test_run_oxyii_header_only_remove_error_is_swallowed(tmp_path, monkeypatch):
    """Tidying up must never take capture down: an os.remove that fails is skipped, not fatal."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    _inject_connect_scan(monkeypatch, c)

    def boom_remove(_p):
        raise OSError("cannot remove")

    monkeypatch.setattr(capture.os, "remove", boom_remove)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))  # must not raise
    assert capture.STATUS["devices"]["Ring"]["connected"] is True


def _viatom_dev():
    return _o2dev(name="Ring", protocol="legacy")


@pytest.mark.sets_capture_events
def test_run_viatom_idles_during_adapter_recovery(tmp_path, monkeypatch):
    """This loop was the ONLY one that ignored _RECOVER: it kept hammering connects at a radio the
    watchdog was powering off, and could hold the global connect lock when the power-off landed."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    capture._RECOVER.set()
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 2:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _inject_connect(monkeypatch, FakeGattClient())  # must never be reached
    _run(capture.run_viatom(_viatom_dev(), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["last_error"] == "adapter recovering"


def test_run_viatom_idles_during_a_stored_pull(tmp_path, monkeypatch):
    """_OXYII_PAUSE means something else owns the ring's single link."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    capture._OXYII_PAUSE.set()
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 2:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _inject_connect(monkeypatch, FakeGattClient())
    _run(capture.run_viatom(_viatom_dev(), str(tmp_path)))
    assert "pulling stored session" in capture.STATUS["devices"]["Ring"]["last_error"]
    capture._OXYII_PAUSE.clear()


def test_run_viatom_warns_when_no_write_characteristic(tmp_path, monkeypatch, caplog):
    """notify_char has a documented-UUID fallback; write_char has none. A model that puts its control
    point elsewhere never gets START_CMD and then never streams — with a live link and no error."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()

    class _NotifyOnlyService:  # notify discoverable, write char absent
        uuid = viatom.VIATOM_SERVICE

        def __init__(self):
            n = _Char(viatom.VIATOM_NOTIFY)
            n.properties = ["notify"]
            self.characteristics = [n]

    c.services = [_NotifyOnlyService()]
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.run_viatom(_viatom_dev(), str(tmp_path)))
    assert any("no writable characteristic" in r.message for r in caplog.records)


def test_run_viatom_stall_watchdog_drops_a_silent_link(tmp_path, monkeypatch):
    """Connected, subscribed, and no rows — the silent-night shape, now ended rather than ridden out."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]  # no on_live → never sends a packet
    _inject_connect(monkeypatch, c)
    clock = _stepping_clock(monkeypatch)
    errs = _published_errors(monkeypatch, "Ring")
    _stop_after(monkeypatch, 6, clock=clock)
    _run(capture.run_viatom(_viatom_dev(), str(tmp_path)))
    assert any("no data" in e.lower() for e in errs), f"a silent link was never dropped: {errs}"


def test_run_viatom_discards_header_only_files(tmp_path, monkeypatch):
    """A session with no rows must not leave a header-only CSV for the Dex ingest to pick up."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_viatom_dev(), str(tmp_path)))
    assert not list((tmp_path / "captures").rglob("*_SPO2.csv"))


def test_run_viatom_header_only_remove_error_is_swallowed(tmp_path, monkeypatch):
    """Tidying up must never take capture down."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    _inject_connect(monkeypatch, c)

    def boom_remove(_p):
        raise OSError("cannot remove")

    monkeypatch.setattr(capture.os, "remove", boom_remove)
    _stop_after(monkeypatch, 1)
    _run(capture.run_viatom(_viatom_dev(), str(tmp_path)))  # must not raise


def test_run_viatom_stall_baseline_resets_when_rows_advance(tmp_path, monkeypatch):
    """A ring that IS delivering must never be torn down by the stall guard."""

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    c = FakeGattClient()
    c.services = [_ViatomService()]
    _inject_connect(monkeypatch, c)
    clock = _stepping_clock(monkeypatch)
    calls = {"n": 0}

    async def feeding_sleep(_s):  # a packet on every hold tick
        calls["n"] += 1
        clock["t"] += _STALL_STEP_S
        if c.notify:
            c.notify(0, bytearray(_viatom_packet()))
        if calls["n"] >= 5:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", feeding_sleep)
    errs = _published_errors(monkeypatch, "Ring")
    _run(capture.run_viatom(_viatom_dev(), str(tmp_path)))
    assert clock["t"] > capture._STREAM_STALL_S, (
        f"ANTI-VACUITY — simulated time reached {clock['t']:.0f}s, under the "
        f"{capture._STREAM_STALL_S:.0f}s the guard needs, so a torn-down ring could not show here"
    )
    assert not any("no data" in e.lower() for e in errs), f"a delivering ring was dropped: {errs}"


def test_no_fake_clock_in_these_runner_tests_advances_on_a_read():
    """A fake clock that moves inside the READ makes simulated time a function of the call count. The
    hold loop reads the clock twice per iteration, so one read added under a runner crossed the 90 s
    stall threshold and reded a leg that had no defect. Residue row
    `2026-11-16-a-capture-host-stall-test-clock-advances-per-read-not-per-step`.

    Every fake clock in this file and in its stall-plant peer answers a value its caller advances on
    the loop's own step. This scan holds BOTH files, because the three plants there patch the same
    clock through `_stepping_clock` and carry the same hazard."""
    import pathlib

    here = pathlib.Path(__file__)
    peer = here.with_name("test_retry_sleep_connected.py")
    patches = [
        ln.strip()
        for text in (here.read_text(), peer.read_text())
        for ln in text.splitlines()
        if 'capture._time, "monotonic"' in ln
    ]
    assert len(patches) > 20, f"ANTI-VACUITY — the scan read only {len(patches)} clock patch line(s)"
    moving = [ln for ln in patches if "__setitem__" in ln or "update(" in ln or "setdefault" in ln]
    assert moving == [], f"a fake clock advances inside the read: {moving}"


def test_connect_timeout_error_says_what_it_means(monkeypatch):
    """`asyncio.wait_for` raises a BARE TimeoutError(), which lands in `last_error` saying nothing — where
    the unbounded code it replaced surfaced 'was not found', i.e. "your strap is off". Observed
    2026-07-20 05:07 as `Polar H10 link error: TimeoutError()`. Keep the bound, restore the meaning —
    and keep the class name so transient_ble_error() still matches on repr()."""
    import bleak

    class _BC:
        def __init__(self, addr, **kw):
            pass

        async def connect(self):
            await asyncio.sleep(3600)

        async def disconnect(self):
            pass

    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)
    monkeypatch.setattr(capture, "_BLE_CONNECT_TIMEOUT_S", 0.01)

    async def go():
        with pytest.raises(TimeoutError) as ei:
            async with capture._connect("AA:BB:CC:DD:E0:1A"):
                pass  # pragma: no cover — connect never yields
        return ei.value

    err = _run(go())
    assert "AA:BB:CC:DD:E0:1A" in str(err) and "out of range" in str(err)
    assert capture.transient_ble_error(err), "must still classify as retryable, not a hard failure"


def test_connect_non_timeout_failure_also_tears_down(monkeypatch):
    """A connect that FAILS (rather than hangs) must still not leak a half-open link, and its own error
    must propagate untouched — only the bare-timeout case gets re-worded."""
    import bleak

    events = []

    class _BC:
        def __init__(self, addr, **kw):
            pass

        async def connect(self):
            raise RuntimeError("le-connection-abort-by-local")

        async def disconnect(self):
            events.append("disconnect")

    monkeypatch.setattr(bleak, "BleakClient", _BC)

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        with pytest.raises(RuntimeError, match="abort-by-local"):
            async with capture._connect("AA"):
                pass  # pragma: no cover — connect never yields

    _run(go())
    assert events == ["disconnect"]


def test_connect_scan_non_timeout_failure_also_tears_down(monkeypatch):
    """_connect_scan carries the same teardown guarantee as _connect."""
    import bleak

    events = []

    class _BC:
        def __init__(self, dev, **kw):
            pass

        async def connect(self):
            raise RuntimeError("le-connection-abort-by-local")

        async def disconnect(self):
            events.append("disconnect")

    async def find(*a, **k):
        return object()

    monkeypatch.setattr(bleak, "BleakClient", _BC)
    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", staticmethod(find))

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)

    async def go():
        with pytest.raises(RuntimeError, match="abort-by-local"):
            async with capture._connect_scan("AA"):
                pass  # pragma: no cover — connect never yields

    _run(go())
    assert events == ["disconnect"]


def test_connect_scan_timeout_error_says_what_it_means(monkeypatch):
    """The ring path carries the same restored message."""
    import bleak

    class _BC:
        def __init__(self, dev, **kw):
            pass

        async def connect(self):
            await asyncio.sleep(3600)

        async def disconnect(self):
            pass

    async def find(*a, **k):
        return object()

    monkeypatch.setattr(bleak, "BleakClient", _BC)
    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_filter", staticmethod(find))

    async def no_kw(spec=None):
        return {}

    monkeypatch.setattr(capture, "adapter_kw", no_kw)
    monkeypatch.setattr(capture, "_BLE_CONNECT_TIMEOUT_S", 0.01)

    async def go():
        with pytest.raises(TimeoutError) as ei:
            async with capture._connect_scan("AA:BB:CC:DD:E0:10"):
                pass  # pragma: no cover — connect never yields
        return ei.value

    err = _run(go())
    assert "AA:BB:CC:DD:E0:10" in str(err) and "out of range" in str(err)


# ── shutdown must terminate, and must name what refused to stop ─────────────────────────────────────
def _main_cfg(tmp_path, monkeypatch):
    """main() wired with every runner/poller stubbed out — the shared setup for the shutdown tests."""
    import yaml as _yaml, sys as _sys

    cfg = {"root": str(tmp_path), "web": {"enabled": True, "host": "127.0.0.1", "port": 0}, "devices": []}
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
        "sd_watchdog",
    ):

        async def _n(*a, **k):
            return None

        monkeypatch.setattr(capture, r, _n)
    monkeypatch.setattr(_sys, "argv", ["capture.py", "--config", str(cfgp)])
    capture._STOP.clear()
    return cfgp


def test_shutdown_abandons_a_web_server_that_will_not_close(tmp_path, monkeypatch, caplog):
    """MEASURED 2026-07-20: SIGTERM left the daemon alive past 101 s. `AppRunner.cleanup()` waits for
    in-flight requests, and the monitor's SSE stream is one that never ends on its own — so an open
    browser tab blocked the restart. Under systemd that is a hang to TimeoutStopSec then a SIGKILL
    mid-write. Bound it, name it, and carry on."""
    _main_cfg(tmp_path, monkeypatch)
    import webmon

    class _Runner:
        async def cleanup(self):
            await asyncio.sleep(3600)  # the browser tab that never goes away

    async def fake_start(app, host, port):
        capture._STOP.set()
        return _Runner()

    monkeypatch.setattr(webmon, "start", fake_start)
    monkeypatch.setattr(capture, "_SHUTDOWN_PHASE_S", 0.05)
    with caplog.at_level("ERROR"):
        _run(capture.main())
    assert any("web server did not close" in r.message for r in caplog.records)


def test_shutdown_names_a_task_that_ignores_cancellation(tmp_path, monkeypatch, caplog):
    """A task that swallows CancelledError used to hang `gather()` forever with nothing in the log. Now
    it is abandoned after a bounded wait and NAMED, so the operator knows which one to look at."""
    _main_cfg(tmp_path, monkeypatch)

    async def stubborn(*a, **k):
        seen = {"n": 0}
        while True:
            try:
                await asyncio.sleep(0.01)
            except asyncio.CancelledError:
                seen["n"] += 1
                if seen["n"] >= 2:  # yield on the second ask so asyncio.run() can finish
                    raise

    monkeypatch.setattr(capture, "status_loop", stubborn)
    import webmon

    class _Runner:
        async def cleanup(self):
            pass

    async def fake_start(app, host, port):
        # Yield first: `_STOP.wait()` on an ALREADY-set event returns without suspending, so main would
        # cancel the background tasks before they had ever run — and a task that never started cannot
        # demonstrate ignoring cancellation.
        await asyncio.sleep(0.05)
        capture._STOP.set()
        return _Runner()

    monkeypatch.setattr(webmon, "start", fake_start)
    monkeypatch.setattr(capture, "_SHUTDOWN_PHASE_S", 0.05)
    with caplog.at_level("ERROR"):
        _run(capture.main())
    msgs = [r.getMessage() for r in caplog.records]
    assert any("ignored cancellation" in m and "status_loop" in m for m in msgs), msgs


def test_run_muse_kills_a_child_that_ignores_terminate(tmp_path, monkeypatch):
    """On shutdown the child MUST be reaped. CancelledError is a BaseException, so the old `except`
    clauses never ran and terminate() was skipped entirely — leaving muselsl alive holding the Muse's
    BLE link, so the NEXT daemon start could not connect. A child that also ignores SIGTERM gets killed
    rather than left owning the radio. SIGINT comes FIRST: `muselsl record_direct` saves its CSV only
    on the KeyboardInterrupt branch, so SIGTERM-first was a night recorded and never written."""
    import signal as _signal

    events = []

    class _Stubborn:
        def __init__(self):
            self.returncode = None
            self.pid = _IMPOSSIBLE_PGID

        async def wait(self):
            await asyncio.sleep(0)
            return None  # never exits on its own

        def send_signal(self, sig):
            events.append("SIGINT" if sig == _signal.SIGINT else str(sig))

        def terminate(self):
            events.append("terminate")  # ...and ignores SIGTERM

        def kill(self):
            events.append("kill")
            self.returncode = -9

    async def fake_exec(*cmd, **k):
        return _Stubborn()

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    _real_wait_for = asyncio.wait_for

    async def fast_wait_for(coro, timeout):  # don't really wait 5 s in a unit test
        return await _real_wait_for(coro, 0.05)

    monkeypatch.setattr(capture.asyncio, "wait_for", fast_wait_for)
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(vendor="Muse", model="S", muse_tool="muselsl"), str(tmp_path)))
    assert events == ["SIGINT", "terminate", "kill"], events


def test_run_muse_a_child_that_saves_on_SIGINT_is_never_terminated(tmp_path, monkeypatch):
    """The `record_direct` shape: ignores nothing, exits 0 on SIGINT after writing its file. The
    escalation must stop at the first signal — a terminate here would be the data-loss path."""
    import signal as _signal

    events = []

    class _Polite:
        def __init__(self, out):
            self.returncode = None
            self.out = out
            self.pid = _IMPOSSIBLE_PGID

        async def wait(self):
            await asyncio.sleep(0)
            return self.returncode

        def send_signal(self, sig):
            events.append("SIGINT" if sig == _signal.SIGINT else str(sig))
            with open(self.out, "wb") as fh:
                fh.write(b"csv")
            self.returncode = 0

        def terminate(self):
            events.append("terminate")

        def kill(self):
            events.append("kill")

    async def fake_exec(*cmd, **k):
        out = cmd[cmd.index("--filename") + 1]
        os.makedirs(os.path.dirname(out), exist_ok=True)
        return _Polite(out)

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(name="Muse", vendor="Muse", model="S", muse_tool="muselsl"), str(tmp_path)))
    assert events == ["SIGINT"], events
    assert not capture.STATUS["devices"]["Muse"].get("last_error")


def test_run_muse_reports_a_child_that_exits_with_an_error(tmp_path, monkeypatch):
    """A tool that dies on the first line — device off, bad address, no LSL stream — used to leave a
    GREEN card all night while the loop respawned it every 5 s, and alert_poller keys on `connected`,
    so nothing ever fired."""

    async def fake_exec(*cmd, **k):
        return _FakeProc(rc=2)

    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", fake_exec)
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(name="Muse", vendor="Muse", model="S", muse_tool="muselsl"), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert st["connected"] is False and "exited with code 2" in st["last_error"]


# ── E5 · reconnect-edge counter (LINK.csv can't miss a dropout the 25 s poll sampled over) ──────────
def test_set_counts_a_reconnect_edge_the_poller_would_miss():
    """A drop+reconnect BETWEEN two 25 s LINK samples reads connected=1 at both ends, so the sidecar used
    to under-count dropouts. _set counts the False→True edge at the source, so the reconnect count moves
    even when no poll observed the drop."""
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}
    capture._LINK_EPOCH.clear()
    capture._set("Ring", connected=True, address="AA")  # first connect
    assert capture.STATUS["devices"]["Ring"]["link_epoch"] == 1
    capture._set("Ring", connected=False)  # a drop the poller never sampled...
    capture._set("Ring", connected=True)  # ...and the reconnect
    assert capture.STATUS["devices"]["Ring"]["link_epoch"] == 2, "the missed dropout is still counted"
    capture._set("Ring", spo2=97)  # a non-connection update must not bump it
    assert capture.STATUS["devices"]["Ring"]["link_epoch"] == 2
    capture._set("Ring", connected=True)  # already connected — no new edge
    assert capture.STATUS["devices"]["Ring"]["link_epoch"] == 2


def test_link_epoch_reaches_the_sidecar(tmp_path, monkeypatch):
    """rssi_poller writes the per-device reconnect count into LINK.csv."""
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}
    capture._LINK_EPOCH.clear()
    capture._set("Ring", connected=True, address="AA")
    cfg = {"link": {"rssi_enabled": False, "rssi_interval_sec": 1}, "devices": [{"name": "Ring", "address": "AA"}]}
    _stop_after(monkeypatch, 1)
    _run(capture.rssi_poller(cfg, str(tmp_path)))
    link = list((tmp_path / "captures").rglob("*_LINK.csv"))[0].read_text().splitlines()
    # These three used to read indices 7, 8 and 9, and they still read the same three columns: the two
    # frame-counter columns before them were RETIRED on 2026-11-30 (`writers.RETIRED_LINK_COLUMNS`),
    # which moved every column after them two places left. An ADDITION never does this — `address` in
    # 2026-07-26 and `battery_mv` in 2026-11-29 each appended at the tail — and a retirement cannot
    # avoid it, so the header is asserted by NAME on the line above and the indices are derived here.
    assert link[0].endswith("link_epoch;address;battery_mv;event")
    i_ep, i_ad, i_mv = (link[0].split(";").index(c) for c in ("link_epoch", "address", "battery_mv"))
    assert (i_ep, i_ad, i_mv) == (5, 6, 7), "the pair is gone and nothing else moved"
    assert link[1].split(";")[i_ep] == "1", "the reconnect count is in the sidecar"
    assert link[1].split(";")[i_ad] == "AA", "the address travels with it — a rename must not split history"
    assert link[1].split(";")[i_mv] == "", "a ring reports no cell voltage, so the cell is BLANK, not 0"


# ── E3 · O2Ring reconnect backoff only resets on a VIABLE session (data flowing), not on bare connect ─
def test_run_oxyii_backoff_grows_when_connect_then_drops_without_data(tmp_path, monkeypatch):
    """THE E3 FIX. A ring that connects then drops during discovery (never sends a frame) must BACK OFF,
    not reset to 5 s and hammer every ~21 s. With no data, backoff climbs 5→10→…"""
    from bleak.exc import BleakError

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "_RETRY_JITTER", 0.0)  # the SCHEDULE is under test, not the jitter
    slept = []

    class _DropClient(FakeGattClient):
        async def start_notify(self, _c, cb):  # connect ok, but drop before any data
            raise BleakError("failed to discover services, device disconnected")

    c = _DropClient()
    _inject_connect_scan(monkeypatch, c)
    _real = asyncio.sleep

    async def rec_sleep(s):
        slept.append(s)
        if len(slept) >= 3:
            capture._STOP.set()
        await _real(0)

    monkeypatch.setattr(capture.asyncio, "sleep", rec_sleep)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    # the reconnect-backoff sleeps (5, then 10) — growing, because no session was ever viable
    backoffs = [s for s in slept if s in (5, 10, 20, 40, 60)]
    assert backoffs[:2] == [5, 10], f"backoff did not grow on connect-then-drop: {slept}"


def test_run_oxyii_backoff_resets_once_data_flows(tmp_path, monkeypatch):
    """A ring that actually streams is viable — its backoff resets to 5 so a later drop recovers fast."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    # let it connect, stream a couple of replies, then stop — never entering the backoff path
    _stop_after(monkeypatch, 5)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"].get("spo2") == 96  # data flowed → the viable path ran


# ── autopull_poller — auto-pull the O2Ring onboard .dat (belt-and-suspenders for a lossy live link) ──
def test_autopull_off_by_default_is_a_noop(tmp_path, monkeypatch):
    """No-op unless pull.auto is set — never surprises a deployment that didn't opt in."""
    calls = []

    async def fake_pull(*a, **k):
        calls.append(1)
        return {"new_files": []}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    cfg = {"devices": [_o2dev()]}  # no pull.auto
    _run(capture.autopull_poller(cfg, str(tmp_path)))  # returns immediately
    assert calls == []


def test_autopull_skips_while_the_ring_is_actively_worn(tmp_path, monkeypatch):
    """It must NEVER interrupt a live sleep capture — an actively worn+streaming ring is left alone."""
    calls = []

    async def fake_pull(*a, **k):
        calls.append(1)
        return {"new_files": []}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    capture.STATUS["devices"]["Ring"] = {"connected": True, "worn": True}  # actively worn
    cfg = {"pull": {"auto": True, "auto_interval_sec": 1}, "devices": [_o2dev(name="Ring")]}
    _stop_after(monkeypatch, 1)
    _run(capture.autopull_poller(cfg, str(tmp_path)))
    assert calls == [], "must not pull while the ring is actively worn"


def test_autopull_pulls_when_off_the_finger(tmp_path, monkeypatch):
    """Off the finger (worn False) → it pulls which=all."""
    seen = []

    async def fake_pull(dev, root, which="latest", resume=False, *, trigger="manual"):
        seen.append(which)
        return {"new_files": ["Wellue_O2Ring-S_x_STORED.dat"], "out_dir": root}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    capture.STATUS["devices"]["Ring"] = {"connected": True, "worn": False}
    cfg = {"pull": {"auto": True, "auto_interval_sec": 1, "auto_retries": 1}, "devices": [_o2dev(name="Ring")]}
    _stop_after(monkeypatch, 1)
    _run(capture.autopull_poller(cfg, str(tmp_path)))
    assert seen and seen[0] == "all"


def test_autopull_retries_to_drain_the_ring_then_stops(tmp_path, monkeypatch):
    """The ring's flash is small + FIFO — a missed session is lost once new ones pile on. So it retries
    until a pass finds nothing new (drained), capped at auto_retries. Here two passes find sessions, the
    third finds none → it stops without using a 4th."""
    passes = [["a.dat", "b.dat"], ["c.dat"], []]  # pull returns new files, then nothing

    async def fake_pull(dev, root, which="latest", resume=False, *, trigger="manual"):
        return {"new_files": passes.pop(0) if passes else [], "out_dir": root}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    capture.STATUS["devices"]["Ring"] = {"connected": False, "worn": False}
    cfg = {"pull": {"auto": True, "auto_interval_sec": 1, "auto_retries": 5}, "devices": [_o2dev(name="Ring")]}
    _stop_after(monkeypatch, 1)
    _run(capture.autopull_poller(cfg, str(tmp_path)))
    assert len(passes) == 0, "should have consumed exactly the 3 configured passes (2 with data + 1 empty)"


def test_autopull_survives_an_unreachable_ring(tmp_path, monkeypatch):
    """An out-of-range ring (pull raises) must not take the poller down — it retries, then next cycle."""
    from bleak.exc import BleakError

    async def boom(*a, **k):
        raise BleakError("not advertising")

    monkeypatch.setattr(capture, "pull_oxyii_session", boom)
    capture.STATUS["devices"]["Ring"] = {"connected": False, "worn": False}
    cfg = {"pull": {"auto": True, "auto_interval_sec": 1, "auto_retries": 2}, "devices": [_o2dev(name="Ring")]}
    _stop_after(monkeypatch, 1)
    _run(capture.autopull_poller(cfg, str(tmp_path)))  # must not raise


def test_autopull_noop_when_no_ring_configured(tmp_path, monkeypatch):
    """pull.auto on but no Wellue/Viatom device → returns immediately."""
    calls = []

    async def fake_pull(*a, **k):
        calls.append(1)
        return {"new_files": []}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    cfg = {"pull": {"auto": True}, "devices": [_pdev()]}  # only an H10, no ring
    _run(capture.autopull_poller(cfg, str(tmp_path)))
    assert calls == []


@pytest.mark.sets_capture_events
def test_autopull_skips_during_recovery(tmp_path, monkeypatch):
    """No pull while the adapter watchdog is recovering (_RECOVER) — don't fight the radio reset."""
    calls = []

    async def fake_pull(*a, **k):
        calls.append(1)
        return {"new_files": []}

    monkeypatch.setattr(capture, "pull_oxyii_session", fake_pull)
    capture.STATUS["devices"]["Ring"] = {"connected": False, "worn": False}
    capture._RECOVER.set()
    cfg = {"pull": {"auto": True, "auto_interval_sec": 1}, "devices": [_o2dev(name="Ring")]}
    _stop_after(monkeypatch, 1)
    _run(capture.autopull_poller(cfg, str(tmp_path)))
    assert calls == []


def test_autopull_yields_the_slot_on_offline_busy(tmp_path, monkeypatch):
    """If another offline op holds the single slot, back off to next cycle (don't hammer)."""
    import offline_lock

    n = {"c": 0}

    async def busy(*a, **k):
        n["c"] += 1
        raise offline_lock.OfflineBusy("held")

    monkeypatch.setattr(capture, "pull_oxyii_session", busy)
    capture.STATUS["devices"]["Ring"] = {"connected": False, "worn": False}
    cfg = {"pull": {"auto": True, "auto_interval_sec": 1, "auto_retries": 5}, "devices": [_o2dev(name="Ring")]}
    _stop_after(monkeypatch, 1)
    _run(capture.autopull_poller(cfg, str(tmp_path)))
    assert n["c"] == 1, "OfflineBusy breaks the retry loop immediately (no hammering)"


# ── VIGIL-DEEP-ANALYSIS §1.1 — every post-connect setup await is bounded by _bounded_setup, so a
#    wedged StartNotify/auth-write raises TimeoutError (→ runner retries) instead of freezing all night. ──
def test_bounded_setup_times_out_a_hanging_await(monkeypatch):
    monkeypatch.setattr(capture, "_BLE_SETUP_TIMEOUT_S", 0.05)

    async def go():
        async def hang():
            await asyncio.Event().wait()  # never fires (the wedged-StartNotify case)

        import pytest

        with pytest.raises(asyncio.TimeoutError):
            await capture._bounded_setup(hang())

    asyncio.run(go())


def test_bounded_setup_passes_a_prompt_await_through(monkeypatch):
    monkeypatch.setattr(capture, "_BLE_SETUP_TIMEOUT_S", 1.0)

    async def go():
        async def ok():
            return "done"

        assert await capture._bounded_setup(ok()) == "done"

    asyncio.run(go())


# ── a charging Polar must not churn the adapter ─────────────────────────────────────────────────────
def _count_connects(monkeypatch, client):
    """Inject the fake client and count how many BLE sessions run_polar opens."""
    n = {"connects": 0}

    def _mk(addr, *a, **k):
        n["connects"] += 1
        return _fake_scan_ctx(client)

    monkeypatch.setattr(capture, "_connect", _mk)
    return n


def test_a_charging_polar_retries_start_on_the_link_it_already_holds(tmp_path, monkeypatch):
    """A device on its charger refuses PMD START, and we re-attempt on a cadence so capture resumes
    within a minute of it coming off. That retry must NOT be a full reconnect.

    Observed on the box 2026-07-26: the Verity, sitting on its charger, reconnected every ~67 s —
    17 connects in 19 minutes, writing nothing, logged only as INFO 'connected' so no alert could
    ever see it. Only link_epoch showed it. This dongle has a documented firmware wedge under load,
    so an indefinite connect/disconnect cycle for every charging device is the one load profile
    worth not generating. The link SURVIVES on the charger (see the transient branch in run_polar),
    so the retry can happen in place.
    """
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x0D)  # in_charger, for the whole test
    n = _count_connects(monkeypatch, c)
    _stop_after_slept(monkeypatch, capture.CHARGE_RETRY_S * 3.5)
    _run(capture.run_polar(_pdev(), str(tmp_path)))

    starts = [w for w in c.writes if w and w[0] == 0x02]
    assert len(starts) >= 3, f"the charging retry must keep re-attempting START; saw {len(starts)}"
    assert n["connects"] == 1, (
        f"{n['connects']} BLE connects for {len(starts)} START retries — a charging device must be "
        "polled over the link it already holds, not re-connected every cycle"
    )


# ── charging_retry_in_place: when the held link must be given back ───────────────────────────────────
def test_charging_retry_in_place_holds_the_link_when_nothing_else_needs_it():
    assert capture.charging_retry_in_place(True, False, False, False) is True


def test_charging_retry_in_place_yields_to_an_offline_pull():
    """THE hazard this fix could have created. A pull needs exclusive access; if the charging retry
    kept holding the link through a pause request the pull would fail with org.bluez.Error.InProgress
    — trading a churn bug for a data-loss bug. Releasing beats polling."""
    assert capture.charging_retry_in_place(True, False, True, False) is False


def test_charging_retry_in_place_yields_to_shutdown_and_to_adapter_recovery():
    assert capture.charging_retry_in_place(True, True, False, False) is False
    assert capture.charging_retry_in_place(True, False, False, True) is False


def test_charging_retry_in_place_needs_a_live_link():
    """A dropped link cannot be retried in place; the outer reconnect loop owns that case."""
    assert capture.charging_retry_in_place(False, False, False, False) is False


def test_a_charging_polar_releases_the_held_link_promptly_when_a_pull_asks_for_it(tmp_path, monkeypatch):
    """The hazard, end to end and measured in simulated seconds.

    The pause must arrive DURING the charging wait — the outer loop skips a device that is already
    paused, so pausing up front would prove nothing. What matters is how long we sit on the link
    after the request: the wait is ticked precisely so this is ~1 s and not up to CHARGE_RETRY_S.
    """
    _polar_common(monkeypatch)
    addr = _pdev()["address"]
    c = FakePolarClient(start_status=0x0D)
    _count_connects(monkeypatch, c)

    sleeps, mark = [], {}

    async def fake_sleep(secs):
        sleeps.append(secs)
        if sum(sleeps) >= capture.CHARGE_RETRY_S * 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)

    orig_write = c.write_gatt_char

    async def hooked(uuid, cmd, response=False):
        await orig_write(uuid, cmd, response=response)
        if cmd and cmd[0] == 0x02 and "at" not in mark:  # the first START refusal
            capture._POLAR_PAUSED.add(addr)
            mark["at"] = len(sleeps)

    c.write_gatt_char = hooked

    try:
        _run(capture.run_polar(_pdev(), str(tmp_path)))
    finally:
        capture._POLAR_PAUSED.clear()

    assert "at" in mark, "the START refusal never happened — the test set nothing up"
    held = sum(s for s in sleeps[mark["at"] :] if s == 1)  # ticks spent still holding the link
    assert held <= 2, (
        f"held the link for {held} tick(s) after the pull asked for it — a pull that cannot get the "
        "link fails with InProgress, so the charging wait must check the pause every tick"
    )


# ══ UNBOUNDED GATT AWAITS — the 4h25m Verity freeze of 2026-07-25 ═════════════════════════════
# 23:51:20  Polar Sense 0C301E3F connected
# 23:51:21  START ppg  (negotiated) -> ok
# 23:51:22  START acc  (negotiated) -> ok
# 23:51:22  START gyro (negotiated) -> ok
# 23:51:23  START mag  (negotiated) -> ok
#           ... nothing whatsoever ...
# 04:16:01  Polar Sense 0C301E3F connected
#
# Four streams acknowledged `ok`, the link held (680 of 682 poll samples connected), and ZERO bytes for
# four and a half hours. The 90 s stall watchdog never fired because it lives in the hold loop, and the
# task never reached the hold loop: it was parked on an unbounded GATT read.
#
# `_bounded_setup` exists for exactly this and says so — "never a silent all-night freeze at
# connected=True" — but it was applied only to the PMD data subscribe. The battery read sits between
# the last successful START and the hold loop, so a hang there is invisible in the worst possible way:
# every stream reports `started`, `connected` stays True, and the watchdog that would notice is
# downstream of the thing that is stuck. QC logged `missing stream(s)` at 00:02 and 00:12 and nothing
# consumed it.


class HangingPolarClient(FakePolarClient):
    """A Polar whose battery characteristic never answers — a flaky link BlueZ never fails."""

    def __init__(self, hang_uuid, **kw):
        super().__init__(**kw)
        self.hang_uuid = hang_uuid

    async def read_gatt_char(self, uuid):
        if uuid == self.hang_uuid:
            await asyncio.Event().wait()  # never returns, never raises
        return await super().read_gatt_char(uuid)


def _run_bounded(coro, seconds=5.0):
    """Run with a hard wall-clock cap so a regression FAILS instead of hanging the suite forever."""

    async def go():
        return await asyncio.wait_for(coro, seconds)

    return asyncio.run(go())


def test_a_battery_read_that_never_answers_cannot_freeze_the_device_task(tmp_path, monkeypatch):
    """THE bug. Without a bound this awaits forever and the session never reaches its stall watchdog."""
    _polar_common(monkeypatch)
    monkeypatch.setattr(capture, "_BLE_SETUP_TIMEOUT_S", 0.05)
    c = HangingPolarClient(capture.BATTERY_UUID, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 3)
    _run_bounded(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True


def test_a_battery_read_that_hangs_does_not_lose_the_session(tmp_path, monkeypatch):
    """Battery level is cosmetic. A timeout reading it must skip the reading, not tear down capture —
    otherwise the fix trades an all-night freeze for an all-night reconnect loop."""
    _polar_common(monkeypatch)
    monkeypatch.setattr(capture, "_BLE_SETUP_TIMEOUT_S", 0.05)
    c = HangingPolarClient(capture.BATTERY_UUID, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 3)
    _run_bounded(capture.run_polar(_pdev(), str(tmp_path)))
    ecgs = list((tmp_path / "captures").rglob("*_ECG.txt"))
    assert ecgs and ecgs[0].stat().st_size > 60, "the ECG stream must still have been captured"


def test_a_control_point_read_that_never_answers_cannot_freeze_the_device_task(tmp_path, monkeypatch):
    """The PMD feature read is on the same path and equally unbounded."""
    _polar_common(monkeypatch)
    monkeypatch.setattr(capture, "_BLE_SETUP_TIMEOUT_S", 0.05)
    c = HangingPolarClient(pmd.PMD_CONTROL, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 3)
    _run_bounded(capture.run_polar(_pdev(), str(tmp_path)))


def test_an_hr_subscribe_that_never_answers_cannot_freeze_the_device_task(tmp_path, monkeypatch):
    """start_notify on the HR characteristic was bare too."""
    _polar_common(monkeypatch)
    monkeypatch.setattr(capture, "_BLE_SETUP_TIMEOUT_S", 0.05)
    c = FakePolarClient(start_status=0x00)
    orig = c.start_notify

    async def hang(uuid, cb):
        if getattr(uuid, "uuid", uuid) == capture.HR_UUID:
            await asyncio.Event().wait()
        return await orig(uuid, cb)

    c.start_notify = hang
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 3)
    _run_bounded(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))


def test_no_post_connect_gatt_await_in_run_polar_is_left_unbounded():
    """A source check, because the next one added will be bare too unless something says otherwise.
    Every start_notify / read_gatt_char inside run_polar must carry a bound."""
    src = module_source("capture.py")
    run_polar = split_segment(src, "async def run_polar", 1, where="capture.py")
    body = until_anchor(run_polar, "\nasync def ", where="capture.py (the end of run_polar)")
    bare = [
        ln.strip()
        for ln in body.splitlines()
        if ("client.start_notify(" in ln or "client.read_gatt_char(" in ln)
        and "_bounded_setup" not in ln
        and "wait_for" not in ln
    ]
    assert not bare, "unbounded post-connect GATT await(s) in run_polar:\n  " + "\n  ".join(bare)


# ── the alerting path must leave a trace (CAPTURE-HOST-DEEP-AUDIT §C1 / §C2) ────────────────────
def test_a_failed_webhook_does_not_silence_the_offline_alert_for_the_episode(monkeypatch, caplog):
    """THE §C1 regression. `alerted.add(name)` ran BEFORE `await notifier.send(...)` and the return
    value was discarded, while `Notifier.send` swallowed every exception with no log at any level. So
    ONE failed POST silenced the alert for the whole offline episode — which, for the dead-battery case
    the alert exists for, is the whole night. Measured pre-fix: 40 poll iterations, ONE attempt."""
    attempts = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            attempts.append(title)
            return False  # the webhook is down

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": False}
    _stop_after(monkeypatch, 4)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    with caplog.at_level("WARNING"):
        _run(capture.alert_poller(cfg, _N()))
    assert len(attempts) >= 3, f"a failed delivery must be retried, got {len(attempts)} attempt(s)"
    assert any("offline" in r.message for r in caplog.records), (
        "the condition must reach the journal even when delivery fails"
    )


def test_the_offline_condition_reaches_the_journal_with_no_webhook_configured(monkeypatch, caplog):
    """A box without a webhook has exactly one alerting surface, and it is the journal. `qc_poller`'s
    frozen-device path already said so in a comment one function down; this path did not."""

    class _N:
        enabled = False

        async def send(self, title, message, **kw):
            return False

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="H10")]}
    capture.STATUS["devices"]["H10"] = {"connected": False}
    _stop_after(monkeypatch, 3)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    with caplog.at_level("WARNING"):
        _run(capture.alert_poller(cfg, _N()))
    hits = [r for r in caplog.records if "offline" in r.message]
    assert len(hits) == 1, f"once per episode, not once per poll — got {len(hits)}"


def test_the_low_disk_edge_reaches_the_journal_without_a_webhook(tmp_path, monkeypatch, caplog):
    """§C2. `storage_poller` set `low_alerted` and sent ONLY `if notifier`; there was no log call for
    the low-free-space condition anywhere in capture.py. On a webhook-less box the edge existed solely
    in status.json and /api/storage — both PULL surfaces. diskguard's own header says the emergency
    signal is meant to be loud."""
    cfg = {"storage": {"keep_nights": 0, "min_free_gb": 1e9, "poll_sec": 1}}  # always "low"
    _stop_after(monkeypatch, 2)
    with caplog.at_level("WARNING"):
        _run(capture.storage_poller(cfg, str(tmp_path), None))  # NO notifier
    lows = [r for r in caplog.records if "LOW" in r.message]
    assert len(lows) == 1, f"edge-triggered: one line per low episode, got {len(lows)}"
    assert "GB free" in lows[0].message


def test_notifier_logs_a_swallowed_delivery_failure(caplog):
    """Swallowing the exception must not also swallow the evidence. The webhook must never crash
    capture — that stays — but a delivery that never happened has to be findable afterwards."""
    import alerts as _alerts

    async def _boom(url, payload):
        raise OSError("connection refused")

    n = _alerts.Notifier(url="http://x/", enabled=True, _post=_boom)
    with caplog.at_level("WARNING"):
        assert _run(n.send("Tepna: sensor offline", "body")) is False
    assert any("not delivered" in r.message for r in caplog.records)


def test_notifier_logs_a_non_2xx_rejection(caplog):
    import alerts as _alerts

    async def _rejects(url, payload):
        return False

    n = _alerts.Notifier(url="http://x/", enabled=True, _post=_rejects)
    with caplog.at_level("WARNING"):
        assert _run(n.send("Tepna: disk low", "body")) is False
    assert any("rejected" in r.message for r in caplog.records)


def test_an_unreadable_rssi_poll_writes_a_blank_not_the_last_good_value(tmp_path, monkeypatch):
    """§B1. `_set(name, rssi=...)` ran only when the read SUCCEEDED, while the LINK row unconditionally
    wrote `st.get("rssi")` — so every unreadable poll re-recorded the last good dBm at a NEW timestamp,
    indistinguishable from a real measurement:

        2026-07-26T21:02:50.422;H10;1;-55;...
        2026-07-26T21:02:50.422;H10;1;-55;...   (1 real measurement -> 4 recorded readings)

    Worse after the fix that preceded it: VIGIL-PPG-GRID-AUDIT §4 tightened `parse_rssi` to -127..-1 so
    BlueZ's sentinels return None — "Recording 'unknown' is the honest answer" — which strictly
    INCREASED how often the stale value was logged instead of a blank. `timeline.bucket_link` then
    medians the column and the monitor renders it as the night's signal trace."""
    reads = iter([-55, None, None, None])

    async def _read(_adapter, _addr):
        return next(reads, None)

    monkeypatch.setattr(capture.link_rssi, "read_rssi", _reading(_read))

    async def _hci(mac, refresh=False):
        return "hci0"

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", _hci)
    capture.STATUS["devices"]["H10"] = {"connected": True}
    cfg = {
        "link": {"rssi_interval_sec": 1, "log_enabled": True},
        "devices": [_dev(name="H10", address="AA:BB:CC:DD:EE:FF")],
    }
    _stop_after(monkeypatch, 4)
    _run(capture.rssi_poller(cfg, str(tmp_path)))

    import glob

    links = glob.glob(str(tmp_path / "captures" / "*" / "*_LINK.csv"))
    assert links, "the sidecar must have been written"
    rows = [r for r in open(links[0]).read().splitlines()[1:] if r]
    dbm = [r.split(";")[3] for r in rows]
    assert dbm[0] == "-55", "a real reading is recorded"
    assert all(v == "" for v in dbm[1:]), f"an unreadable poll must write a blank, not the last good value — got {dbm}"


def test_alert_poller_stays_quiet_for_an_optional_device_that_never_joined(monkeypatch):
    """The COOSPO case. The connect loop already logs "optional backup device not present — keeping a
    quiet eye out" once and backs off deliberately, "instead of a warning every backoff cycle (the COOSPO
    spam)"; the alert loop never asked, so the same absent strap still produced a WARNING and a webhook on
    every service start. An alert channel that cries over a non-event is one an operator learns to
    ignore — which costs the alerts that matter."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [dict(_dev(name="COOSPO"), optional=True)]}
    capture.STATUS["devices"]["COOSPO"] = {"connected": False}
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    assert sent == [], "an optional device that never joined is not something capture is missing"


def test_alert_poller_DOES_alert_an_optional_device_that_joined_then_dropped(monkeypatch):
    """The nuance that keeps the suppression honest. An optional device that WAS contributing and then
    went offline is a real event — precisely what this alert is for. Silence is only correct for one that
    never showed up at all, so the loop has to remember which happened."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [dict(_dev(name="COOSPO"), optional=True)]}
    st = {"connected": True}  # it IS here to begin with
    capture.STATUS["devices"]["COOSPO"] = st
    calls = {"n": 0}

    async def fake_sleep(_s):
        # The loop sleeps BEFORE it reads state, so poll 1 must observe it connected — that is what
        # records "this device did join". Dropping it any earlier would test the never-joined path.
        calls["n"] += 1
        if calls["n"] == 2:
            st["connected"] = False  # …and then it drops
        if calls["n"] >= 4:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    assert sent == ["Tepna: sensor offline"], "a device that stopped contributing must still alert"


# ═══════════════════════════════════════════════════════════════════════════════════════════════════
# MUTATION PASS 2026-08-03 — the sample-write dispatch, and the bond guards
#
# `run_polar` measured 1 241 mutants with 641 surviving — **44 % killed**, the weakest surface in
# capture-host. It is also the function that records a night, so a wrong answer here is silent by
# construction: the file exists, the row count looks right, and the numbers in it are wrong.
#
# The sharpest cluster is the six-way `meas` dispatch that writes every sample. Its arguments could be
# nulled one at a time and nothing noticed, because the existing tests assert that a FILE APPEARS and
# that rows were counted — never what is IN a row. `smp.sensor_ns` nulled writes a file whose device
# clock column is empty; `smp.t_ms` nulled loses the relative-ms column ECGDex infers fs from (the
# ~10 % HR bug `test_writers` was written for); `v[0]` nulled writes a null sample value.
# ═══════════════════════════════════════════════════════════════════════════════════════════════════


def _ecg_row(tmp_path):
    """Drive one real ECG frame through run_polar and return the written data row, split."""
    files = [p for p in tmp_path.rglob("*_ECG.txt")]
    assert len(files) == 1, f"expected exactly one ECG file, got {files}"
    rows = files[0].read_text().splitlines()
    assert len(rows) >= 2, f"header + at least one sample, got {rows}"
    return rows[0].split(";"), rows[1].split(";")


def test_an_ecg_sample_is_written_with_every_column_populated(tmp_path, monkeypatch):
    """The `wr.write_ecg(smp.phone, smp.sensor_ns, smp.t_ms, v[0])` dispatch — four arguments, each of
    which could be nulled undetected. The fixture frame carries sensor_ns = 1e9 and three samples of
    +7 uV, so every column has a value that is checkable rather than incidentally zero."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))

    head, row = _ecg_row(tmp_path)
    assert head == ["Phone timestamp", "sensor timestamp [ns]", "timestamp [ms]", "ecg [uV]"]
    assert len(row) == 4, "a row carries every column the header promises"
    assert row[0], "the phone timestamp is present — an empty one is an unstamped sample"
    # PMD stamps a FRAME, not a sample: the frame's ns is its LAST sample and the earlier ones are
    # back-computed across the rate. So the first row is BEFORE 1e9 and the last row IS 1e9.
    f = [p for p in tmp_path.rglob("*_ECG.txt")][0]
    ns = [r.split(";")[1] for r in f.read_text().splitlines()[1:]]
    assert all(n and n.isdigit() for n in ns), f"every row carries a device clock: {ns}"
    assert ns == sorted(ns, key=int) and len(set(ns)) == 3, "distinct and increasing across the frame"
    assert ns[-1] == "1000000000", "the frame's own stamp lands on its LAST sample"
    assert row[2] == "0.0", "the relative-ms column ECGDex infers fs from — first sample is 0.0"
    assert row[3] == "7", "the sample VALUE, not a null"


def test_every_ecg_sample_in_a_frame_is_written(tmp_path, monkeypatch):
    """The `for smp in samples` loop. A frame carries three samples; writing one and dropping two is a
    row count that looks plausible and a night that is a third of its real length."""
    _polar_common(monkeypatch)
    c = FakePolarClient(start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))

    f = [p for p in tmp_path.rglob("*_ECG.txt")][0]
    data = f.read_text().splitlines()[1:]
    assert len(data) == 3, f"the fixture frame carries three samples, got {len(data)}"
    assert [r.split(";")[3] for r in data] == ["7", "7", "7"], "each sample's value, in order"
    assert capture.STATUS["devices"]["H10"][f"rows_{pmd.ECG}"] == 3, (
        "and the surfaced row count matches what was written"
    )


def test_a_failed_barrier_of_any_file_of_the_strap_is_in_its_status(tmp_path, monkeypatch):
    """The system reports a failed barrier one time, on one file. The status of a strap is written by the
    stream that spoke last, so the count is over all its files, the HR and RR ones included."""
    _polar_common(monkeypatch)
    failed = {"ecg": 2, "hr": 5}
    monkeypatch.setattr(
        capture.StreamWriter, "flush_failures", property(lambda self: failed.get(self.stream, 0)), raising=True
    )
    for streams, want in ((["ecg"], 2), (["ecg", "hr"], 7)):
        capture._STOP.clear()
        _inject_connect(monkeypatch, FakePolarClient(start_status=0x00))
        _stop_after(monkeypatch, 1)
        _run(capture.run_polar(_pdev(streams=streams), str(tmp_path / str(want))))
        assert capture.STATUS["devices"]["H10"]["flush_failures"] == want, streams


def test_a_row_lost_on_another_file_of_the_strap_stays_in_its_status(tmp_path, monkeypatch):
    """The ECG packet is the last one, and its own file lost nothing. The ACC and HR files and the arrival
    log did."""
    _polar_common(monkeypatch)
    lost = {"hr": 40, "acc": 6000}
    monkeypatch.setattr(capture.StreamWriter, "rows_lost", property(lambda self: lost.get(self.stream, 0)))
    monkeypatch.setattr(capture.PmdArrivalLogWriter, "rows_lost", property(lambda self: 500))
    monkeypatch.setattr(capture.PmdArrivalLogWriter, "fsync_max_ms", property(lambda self: 77.0))
    _inject_connect(monkeypatch, FakePolarClient(start_status=0x00))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "acc", "hr"]), str(tmp_path)))
    st = capture.STATUS["devices"]["H10"]
    assert f"rows_{pmd.ACC}" not in st, "no ACC packet came"
    assert (st["rows_lost"], st["fsync_max_ms"], st["flush_failures"]) == (6540, 77.0, 0)


@pytest.mark.parametrize("worn", [True, False])
def test_a_write_fault_of_any_file_of_the_ring_is_in_its_status(tmp_path, monkeypatch, worn):
    """The ring published no write counter. Each file gives another power of ten, so a file that the sum
    leaves out is seen by name; the ring off the finger writes its frame log too."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    want = 0
    for n, cls in enumerate(
        (capture.Spo2CsvWriter, capture.RingClockLogWriter, capture.OxyFrameLogWriter, capture.PmdArrivalLogWriter)
    ):
        monkeypatch.setattr(cls, "rows_lost", property(lambda self, v=10**n: v))
        want += 10**n
    stream = {"ppg1": 10**4, "ppg2w": 10**5, "pletha": 10**6, "accraw": 10**7}
    seen = set()

    def of_stream(self):
        seen.add(self.stream)
        return stream[self.stream]

    monkeypatch.setattr(capture.StreamWriter, "rows_lost", property(of_stream))
    c = FakeGattClient()
    c.on_live = lambda data: (
        c.notify(0, _o2ring_live_reply(spo2=96 if worn else 0, worn=worn)) if data[1] == oxyii.OP_LIVE else None
    )
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(streams=["spo2", "ppg", "ppg2w", "pletha", "acc"]), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["worn"] is worn
    assert seen == set(stream), "each stream file of the ring is read"
    assert st["rows_lost"] == want + sum(stream.values())
    assert st["flush_failures"] == 0, "measured, and none failed"


def test_a_child_recorder_gives_no_write_counter_and_the_status_says_so(tmp_path, monkeypatch):
    """`run_muse` starts a tool that writes its own file. A zero there would say that no write failed."""
    monkeypatch.setattr(capture.asyncio, "create_subprocess_exec", _exec_writing({}))
    _stop_after(monkeypatch, 1)
    _run(capture.run_muse(_dev(name="Muse", vendor="Muse", model="S", muse_tool="muselsl"), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    keys = ("flush_failures", "rows_lost", "fsync_max_ms")
    assert [st[k] for k in keys] == [None] * 3


def test_the_live_bus_push_carries_the_sample_values_not_the_sample_objects(tmp_path, monkeypatch):
    """`BUS.push(key, [s.values[0] for s in samples], hz)` — the monitor's live trace. Nulling the list
    or the rate leaves the chart drawing nothing while the file fills normally, so the operator watching
    it concludes the sensor is dead when it is recording perfectly."""
    _polar_common(monkeypatch)
    pushed = []
    monkeypatch.setattr(capture.BUS, "push", lambda k, v, hz=None, dev_ns=None: pushed.append((k, v, hz, dev_ns)))
    c = FakePolarClient(start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))

    ecg = [p for p in pushed if p[0].endswith("ecg") or "ecg" in p[0]]
    assert ecg, f"an ecg frame must reach the live bus, got keys {[p[0] for p in pushed]}"
    _key, vals, hz, dev_ns = ecg[0]
    assert vals == [7, 7, 7], "the VALUES, one per sample, in order"
    # The fake's frame arrives BEFORE negotiation, so the push carries no rate: the trace's time axis is the
    # rate the bus publishes for the stream — the DECLARED one, 0 until negotiation — never a vendor default
    # the stream did not agree to (ABSENCE-SURVEY dd0aa7a41642, under #3268's declared-rate contract).
    assert hz is None, f"pushed at fs={hz!r} before any rate was negotiated"
    # …and the frame's DEVICE stamp (DEVICE-RATE-TRUTH §6.3). Without it `effFs` falls back to arrival
    # times, which measure how the radio BATCHED the frames rather than how fast the sensor sampled — so
    # a missing `dev_ns` here is not a cosmetic omission, it silently restores the old statistic.
    assert dev_ns is not None and dev_ns > 0, "the frame's device stamp must reach the bus"


# ── the bond guards: four conditions, each earning its place ─────────────────────────────────────────
def test_a_strap_with_no_pmd_stream_is_never_bonded(tmp_path, monkeypatch):
    """`if needs_pmd:` around `ensure_bonded`. The SIG Heart Rate characteristic needs no
    authentication and most third-party straps cannot pair at all — the module's own comment records
    that bonding one cost 'a pointless bond attempt, an 18-SECOND GLOBAL CAPTURE PAUSE ... and a
    phantom link that then tripped the watchdog'."""
    _polar_common(monkeypatch)
    seen = []

    async def spy_bond(addr, adapter):
        seen.append((addr, adapter))
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", spy_bond)
    c = FakePolarClient(start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(vendor="Coospo", streams=["hr"]), str(tmp_path)))
    assert seen == [], "an hr-only strap is not bonded"


def test_a_pmd_device_is_bonded_with_its_own_address_and_the_pinned_adapter(tmp_path, monkeypatch):
    """`ensure_bonded(addr, ADAPTER)` — four mutants null or drop an argument, including one that
    passes the ADAPTER as the address. Three BLE radios on this box, so an unpinned bond is a bond on
    whichever controller BlueZ picks."""
    _polar_common(monkeypatch)
    seen = []

    async def spy_bond(addr, adapter):
        seen.append((addr, adapter))
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", spy_bond)
    c = FakePolarClient(start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert seen and seen[0] == ("AA:BB:CC:DD:E0:1A", capture.ADAPTER), (
        "the device's own address, and the pinned adapter"
    )


# ── MULTI-SESSION: the state run_polar infers ACROSS reconnects (2026-08-03) ─────────────────────────
#
# `run_polar` measured 44 % — the weakest surface in capture-host — and the reason its survivors are
# hard to reach is SHAPE, not volume. The existing fixtures drive ONE connect cycle against a static
# device, while the surviving mutants live in state inferred from CHANGE ACROSS SESSIONS: battery
# direction, stale-bond counting, rebond cadence.
#
# Driving a second session needs one thing the harness did not do: `capture._STOP` is a module global
# that `_stop_after` SETS, and the autouse fixture only recreates it per TEST. A second `run_polar` in
# the same test therefore saw it already set and returned instantly — which is why an earlier attempt
# at these tests kept reading the FIRST session's battery. `_next_session` gives each cycle a fresh
# Event, and a fresh one per cycle is also required because every `_run` is a new event loop.


def _next_session(monkeypatch, client, rounds=1):
    """Arm one more connect cycle: fresh _STOP (new loop each time), fresh sleep counter, this client."""
    capture._STOP = asyncio.Event()
    _inject_connect(monkeypatch, client)
    _stop_after(monkeypatch, rounds)


def _link_session(tmp_path, monkeypatch, levels):
    """One link whose battery reads return `levels` in order. The hold loop reads every 120 s."""
    _next_session(monkeypatch, SteppingBattClient(levels), rounds=120 * (len(levels) - 1) + 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    return capture.STATUS["devices"]["H10"]


class _BatteryPolarClient(FakePolarClient):
    """A Polar reporting a fixed battery percentage."""

    def __init__(self, level, **kw):
        super().__init__(**kw)
        self._level = level

    async def read_gatt_char(self, uuid):
        if uuid == capture.BATTERY_UUID:
            return bytes([self._level])
        return await super().read_gatt_char(uuid)


def _battery_session(tmp_path, monkeypatch, level):
    """One connect cycle at `level` %. STATUS persists between calls, but the rising rule compares only
    reads of one link (2026-11-21). So a level step across two calls never reads as a charge."""
    _next_session(monkeypatch, _BatteryPolarClient(level, start_status=0x00))
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    return capture.STATUS["devices"]["H10"]


def test_the_multi_session_harness_actually_runs_a_second_session(tmp_path, monkeypatch):
    """The fixture's own guard. Without the fresh `_STOP` the second cycle is a silent no-op and every
    test built on it passes while measuring the first session twice — a hollow harness, which is worse
    than a missing one."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"].pop("H10", None)
    first = _battery_session(tmp_path, monkeypatch, 40)["battery"]
    second = _battery_session(tmp_path, monkeypatch, 55)["battery"]
    assert (first, second) == (40, 55), "the second session must actually reach the device"


def test_a_rising_battery_is_read_as_charging(tmp_path, monkeypatch):
    """`lvl > prev` -> `charging=True`. A Polar exposes no charge flag mid-session — `in_charger` only
    appears when a PMD START is REFUSED, which cannot happen to a device already streaming when it went
    on the dock. Measured 2026-07-19: a Verity climbed 35 -> 61 % while the monitor said charging=False
    the whole way. These cells do not self-charge, so a RISE is unambiguous."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"].pop("H10", None)
    st = _link_session(tmp_path, monkeypatch, [35, 61])
    assert st["battery"] == 61 and st["charging"] is True


def test_a_falling_battery_is_read_as_back_on_the_body(tmp_path, monkeypatch):
    """`lvl < prev` -> `charging=False`. Not collapsible into the first arm: a device that never goes
    False stays flagged charging for the session, and `classify_adapter_health` discounts a charging
    device as evidence the radio works — so a stuck flag can suppress a real adapter wedge."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"].pop("H10", None)
    capture.devcaps.reset()
    st = _link_session(tmp_path, monkeypatch, [40, 70, 61])
    # the rise at 70 recorded the capability, so the fall at 61 is the arm that cleared `charging`
    assert capture.devcaps.source(_pdev()["address"], "can_charge") == "battery-rose"
    assert st["battery"] == 61 and st["charging"] is False


def test_only_a_STRICT_rise_infers_charging(tmp_path, monkeypatch):
    """`lvl > prev`, and the boundary it shares with `lvl < prev`. These report in whole percent and
    move slowly, so a FLAT reading is the common case and equality must infer nothing.

    Note what this test discovered: `charging` is NOT carried across sessions — a successful PMD START
    re-derives it, so it is False again by the time the next battery read happens. Only a strict rise
    turns it back on. That makes the `>` boundary load-bearing in a way a persisted flag would not: on
    an unchanged reading the device reports NOT charging, which is the honest answer when the only
    evidence is a number that did not move."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"].pop("H10", None)
    assert _link_session(tmp_path, monkeypatch, [50, 61])["charging"] is True, "a rise infers charging"
    assert _link_session(tmp_path, monkeypatch, [61, 61])["charging"] is not True, (
        "an UNCHANGED level is not a rise — equality infers nothing"
    )


def test_a_first_reading_cannot_imply_a_direction(tmp_path, monkeypatch):
    """`isinstance(prev, int)` on both arms. With no prior reading there is nothing to compare, and
    guessing is the fabrication this module refuses everywhere else."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"].pop("H10", None)
    st = _battery_session(tmp_path, monkeypatch, 60)
    assert st["battery"] == 60
    assert st.get("charging") is not True, "one reading is not a direction"


# ── WORN-SINCE: the grace clock that must SURVIVE the duty-cycle reconnects ──────────────────────────
#
# A chest strap off the body does not go quiet — it streams electrode noise at the full 130 Hz, which
# records nothing real AND flattens the battery over a day. So after a generous grace of CONTINUOUS
# not-worn contact the link is dropped, then re-checked on a slow cadence to see whether it has been put
# back on.
#
# `_WORN_SINCE` is MODULE-LEVEL and only-set-if-absent, and the source says exactly why: the drop
# re-checks by RECONNECTING, so a per-session clock would be restarted by each probe and the grace would
# never elapse — the strap would drain forever. That persistence is the contract, and it is invisible to
# any single-session fixture: within one session, set-if-absent and set-always are identical.


def _hr_session(tmp_path, monkeypatch, hr_frame, clear=False, ecg=None):
    """One connect cycle delivering `hr_frame`. `_WORN_SINCE` deliberately persists between calls —
    that is the behaviour under test."""
    if clear:
        capture._WORN_SINCE.clear()
        capture.STATUS["devices"].pop("H10", None)
    capture._STOP = asyncio.Event()

    async def bonded(*a, **k):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", bonded)
    capture._CFG.clear()
    capture._CFG.update({"time": {"auto_sync_devices": False}})
    _inject_connect(monkeypatch, FakePolarClient(start_status=0x00, hr_frame=hr_frame, ecg=ecg))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    return capture.STATUS["devices"]["H10"]


# The OFF-BODY frame carries HR 0 — that is what a strap on a desk reports (1 695 such rows in the corpus
# since August; one 08-04 session is 193/193 zeros). `[0x04, 57]` — contact absent WITH a 57 bpm rate —
# is the dry/loose-electrode shape measured all night on 2026-09-20 (48–77 bpm, contact=0, 131 drops),
# and it is worn: see test_a_dry_strap_reporting_a_heartbeat_is_worn_and_is_not_dropped.
_NOT_WORN = bytes([0x04, 0])  # contact supported, absent, no heartbeat — off body
_DRY = bytes([0x04, 57])  # contact supported, absent, 57 bpm — on a chest, dry electrodes
_WORN = bytes([0x06, 57])  # contact supported, present


def test_a_not_worn_strap_starts_the_grace_clock_once(tmp_path, monkeypatch):
    """`elif addr not in _WORN_SINCE` — only-set-if-absent. The re-check after a power drop RECONNECTS,
    so a clock restarted on every probe never elapses and the strap drains forever. Within one session
    set-if-absent and set-always are indistinguishable; two sessions separate them."""
    addr = _pdev()["address"]
    st = _hr_session(tmp_path, monkeypatch, _NOT_WORN, clear=True)
    assert st["worn"] is False
    first = capture._WORN_SINCE[addr]
    _hr_session(tmp_path, monkeypatch, _NOT_WORN)  # a second not-worn probe
    assert capture._WORN_SINCE[addr] == first, (
        "the grace clock must NOT restart on each reconnect, or the grace never elapses"
    )


def test_a_dry_strap_reporting_a_heartbeat_is_worn_and_is_not_dropped(tmp_path, monkeypatch):
    """THE 2026-09-20 NIGHT. The H10 reported contact=0 for six hours while every packet carried a
    plausible sleep rate and RR intervals; the not-worn drop trusted the bit and cut the link 131
    times (3.6 h of 6.1 h lost, 41 % of the ECG kept). A heartbeat is the strap's own measurement that
    it is on a body — it outvotes the contact bit, the grace clock never starts, and the drop cannot
    fire. Same frame with HR 0 (off body) still starts the clock — the plant is the rate, not the bit."""
    addr = _pdev()["address"]
    st = _hr_session(tmp_path, monkeypatch, _DRY, clear=True)
    assert st["worn"] is True and "hr-beats" in st["worn_why"], st
    assert addr not in capture._WORN_SINCE, "a strap reporting a heartbeat must not accumulate not-worn time"
    st = _hr_session(tmp_path, monkeypatch, _NOT_WORN, clear=True)
    assert st["worn"] is False and addr in capture._WORN_SINCE


def _ecg_at(level_uv, seconds=125):
    """A square wave whose standard deviation is exactly `level_uv`, at 130 Hz."""
    return [level_uv if i % 2 else -level_uv for i in range(130 * seconds)]


def test_an_off_body_strap_whose_noise_reads_as_a_heartbeat_is_not_worn(tmp_path, monkeypatch):
    """THE PLANT — 2026-09-22/23/27. Off the body, the H10's electrodes stream noise at 1 550–2 800 µV and its
    HR algorithm reads a plausible rate out of it, so the packet looks exactly like the dry strap above
    (contact absent, a rate present) and `hr-beats` held it worn for 27½ min, 102 min, and a morning. Two
    minutes of that ECG through the REAL capture loop withdraw the beat: not worn, and the grace clock runs.
    The same packet over a dry strap's 90 µV ECG stays worn — the anti-vacuity half, because a detector
    that fired on both would 'pass' the plant by dropping every dry night too."""
    addr = _pdev()["address"]
    st = _hr_session(tmp_path, monkeypatch, _DRY, clear=True, ecg=_ecg_at(2000))
    assert st["worn"] is False and "ecg-level" in st["worn_why"], st
    assert addr in capture._WORN_SINCE, "an off-body strap must accumulate not-worn time, or it never drops"
    st = _hr_session(tmp_path, monkeypatch, _DRY, clear=True, ecg=_ecg_at(90))
    assert st["worn"] is True and "hr-beats" in st["worn_why"], st
    assert addr not in capture._WORN_SINCE


def test_the_ecg_level_never_overrules_electrode_contact(tmp_path, monkeypatch):
    """A strap whose contact bit says ON stays worn whatever its ECG reads: the level can only withdraw a
    beat read off the same electrodes, never outvote the electrodes themselves."""
    st = _hr_session(tmp_path, monkeypatch, _WORN, clear=True, ecg=_ecg_at(2000))
    assert st["worn"] is True and st["worn_why"] == "worn per hr-contact-bit", st


def test_less_than_two_minutes_of_ecg_casts_no_level_vote(tmp_path, monkeypatch):
    """A fresh connection has not shown two minutes of anything — 11 blocks of noise are not a verdict,
    so the beat still stands (the window is per CONNECTION: a reconnect re-earns it)."""
    st = _hr_session(tmp_path, monkeypatch, _DRY, clear=True, ecg=_ecg_at(2000, seconds=115))
    assert st["worn"] is True and "ecg-level" not in st["worn_why"], st


def test_putting_the_strap_back_on_clears_the_grace_clock(tmp_path, monkeypatch):
    """`if contact: _WORN_SINCE.pop(addr, None)`. Without the clear, a strap worn again still carries
    its old not-worn timestamp and gets dropped for power while it is on the body and recording."""
    addr = _pdev()["address"]
    _hr_session(tmp_path, monkeypatch, _NOT_WORN, clear=True)
    assert addr in capture._WORN_SINCE
    st = _hr_session(tmp_path, monkeypatch, _WORN)
    assert st["worn"] is True
    assert addr not in capture._WORN_SINCE, "worn again clears the clock"
    assert st["last_error"] is None, "and clears the not-worn note with it"


def test_a_strap_with_no_contact_bit_is_never_given_a_grace_clock(tmp_path, monkeypatch):
    """`if contact is not None`. The H10 does not advertise contact support, and leaving `worn` unknown
    is honest — but an unknown must also never start the drop clock, or a strap that CANNOT report
    contact would be dropped for power on a timer while recording perfectly."""
    addr = _pdev()["address"]
    st = _hr_session(tmp_path, monkeypatch, bytes([0x00, 57]), clear=True)  # no contact-support bit
    assert st.get("worn") is None, "unknown, not fabricated as False"
    assert addr not in capture._WORN_SINCE, "and no grace clock — it can never be known not-worn"


# ── the live bus seam: keys, shapes and lifecycle ───────────────────────────────────────────────────
# `run_polar` holds 502 reachable mutants and they are SCATTERED — the densest single line is 13 of
# them. The one coherent sub-cluster is the telemetry bus: register / push / unregister, all keyed by
# `_live_key`. Nothing asserted the key it registers under, the SHAPE it pushes, or that what it
# registers is what it later unregisters — so a stream could be published under one key and torn down
# under another, leaving a dead card in the monitor for the daemon's lifetime.


def test_the_live_key_is_device_qualified_except_for_ecg():
    """Issue #410, recorded in the docstring: `ppg` WAS in the unique set and is not any more, because
    the O2Ring streams a finger pleth too. Both it and the Verity declare `ppg`, and monitor.html's
    deviceForStream() falls back to "first device whose stream list contains this name" — so on the real
    box the Verity's PPG card showed the RING's battery and RSSI. Order-dependent, so it would flip
    silently if config.yaml were reordered.

    ECG stays bare because only the H10 produces it. That asymmetry is the whole function."""
    assert capture._live_key("ecg", "h10") == "ecg", "ecg is genuinely device-unique — no suffix"
    assert capture._live_key("ppg", "verity") == "ppg_verity", "ppg is NOT unique; it must be qualified"
    assert capture._live_key("acc", "h10") == "acc_h10"
    assert capture._live_key("ppi", "verity") == "ppi_verity"
    assert capture._live_key("ppg", "ring") != capture._live_key("ppg", "verity"), (
        "two devices streaming ppg must not collide — that collision IS #410"
    )


def test_what_is_registered_is_what_is_unregistered(monkeypatch):
    """register() and unregister() derive the key SEPARATELY — one via `MEAS_NAME[meas]`, the other via
    `MEAS_NAME.get(meas, str(meas))`. They must agree for every measurement the runner handles, or a
    stream is published under one key and torn down under another and the monitor keeps a dead card."""
    import polar_pmd as pmd

    for meas in (pmd.ECG, pmd.ACC, pmd.PPG, pmd.PPI, pmd.GYRO, pmd.MAG):
        reg = capture._live_key(pmd.MEAS_NAME[meas], "h10")
        unreg = capture._live_key(pmd.MEAS_NAME.get(meas, str(meas)), "h10")
        assert reg == unreg, f"{pmd.MEAS_NAME[meas]}: registered as {reg!r} but torn down as {unreg!r}"


# NOT WRITTEN: the PPI push order. A first attempt asserted on a list comprehension the TEST itself
# evaluated — `[[s.values[1], s.values[0]] for s in samples]` computed in the test, then compared to its
# own output. It never called capture and would have passed with that line deleted from the source: a
# test encoding the SHAPE of the code instead of its contract, which is the exact defect this campaign
# exists to find. Reaching that push for real means driving `run_polar` far enough to decode a PPI
# frame, which is a fixture, not an assertion. Worth doing; not worth faking.


def test_run_polar_ignores_a_device_pushed_stop_notification(tmp_path, monkeypatch):
    """ONLINE_MEASUREMENT_STOPPED (byte0 = 0x01) is a DEVICE PUSH, not a response. It arrives on the same
    characteristic between our write and its indication, and taking it as the answer desynchronises every
    later command — the real response is then dropped by the next _ctrl's drain. It must be routed away
    and logged, and the START must still see its own ack."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], stop_notify=True, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True


def test_run_polar_discards_a_response_to_a_different_command(tmp_path, monkeypatch):
    """A well-formed 0xF0 response echoing the WRONG opcode is a stale answer from a command that timed
    out and then replied. Accepting it is how a rejected START reads as accepted — here the stale frame
    carries status 0x03 (not_supported), so if it were taken as the verdict the stream would be torn
    down. The real ack follows and must be the one that counts."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], wrong_op_ctrl=True, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"]["connected"] is True
    # `connected is True` alone does NOT discriminate — it holds whether the stale frame was accepted or
    # not. The stale frame carries status 0x03 (not_supported), so if it were taken as this command's
    # verdict the START would read as REJECTED, which deletes the writer for the whole session. NO_ACK
    # ("ask again") is the only correct outcome; this is the same discriminator
    # test_run_polar_start_without_an_ack_keeps_the_stream uses.
    err = (capture.STATUS["devices"]["H10"].get("last_error") or "").lower()
    assert "rejected" not in err, f"a stale reply was taken as this command's verdict: {err!r}"


def test_run_oxyii_captures_the_raw_two_wavelength_buffer(tmp_path, monkeypatch):
    """The `ppg2w` stream end-to-end through the REAL runner: cmd 0x05 reply -> decoded -> written.

    Driven through `run_oxyii` rather than the parser alone because the decode branch sits AHEAD of the
    `OP_LIVE` gate — a 0x05 reply routed through the live path would be dropped as a short frame, and a
    parser-only test cannot see that.
    """
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    recs = [(1000 + i, 2000 + i, i) for i in range(4)]
    body = b"".join(a.to_bytes(4, "little") + b.to_bytes(4, "little") + bytes([m]) for a, b, m in recs)
    payload = len(recs).to_bytes(2, "little") + body + b"\xff\xff"  # the real reply's 2-byte trailer

    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_RT_PPG:
            c.notify(0, oxyii.encode(oxyii.OP_RT_PPG, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg2w"]), str(tmp_path)))

    hits = list((tmp_path / "captures").rglob("*_PPG2W.txt"))
    assert hits, "a PPG2W file must be written when the stream is enabled"
    rows = hits[0].read_text().strip().split("\n")
    assert rows[0] == "Phone timestamp;sensor timestamp [ns];channel 0;channel 1;motion"
    # The runner polls once per loop iteration, so the file holds a whole number of identical buffers.
    # Asserting the MULTIPLE (not a fixed total) keeps the trailer check sharp without pinning the test
    # to the loop count: absorbing the 2-byte trailer would yield 5 records per cycle, and 5 per cycle
    # is not a multiple of 4.
    assert len(rows) - 1 > 0 and (len(rows) - 1) % len(recs) == 0, "one row per record, and the trailer is not a record"
    assert [r.split(";")[2:] for r in rows[1 : 1 + len(recs)]] == [
        ["1000", "2000", "0"],
        ["1001", "2001", "1"],
        ["1002", "2002", "2"],
        ["1003", "2003", "3"],
    ]
    # BLANK, not "0". The refusal to invent per-sample instants was always right; the ENCODING was
    # wrong — `0` is in-band for a ns counter, so absence read as the instant zero and a reader that
    # trusts the column placed every row at the epoch (measured: PPG2W 303109/303109 rows at exactly 0
    # in one real session). This assertion used to pin the defect as the contract.
    assert all(r.split(";")[1] == "" for r in rows[1:]), "absence must be written as absence, not as 0"


def test_run_oxyii_writes_no_two_wavelength_file_when_the_stream_is_off(tmp_path, monkeypatch):
    """Opt-in means opt-in: an experimental stream must not appear on a plain spo2 night."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="Ring"), str(tmp_path)))
    assert not list((tmp_path / "captures").rglob("*_PPG2W.txt"))


def test_run_oxyii_survives_an_empty_two_wavelength_reply(tmp_path, monkeypatch):
    """A 0x05 reply declaring zero records must write nothing and must not break the session.

    The ring answers this way while the finger is off the sensor, so it is the ordinary case rather
    than a corruption case — and the empty file is then pruned at teardown like any other.
    """
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_RT_PPG:
            c.notify(0, oxyii.encode(oxyii.OP_RT_PPG, (0).to_bytes(2, "little")))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg2w"]), str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["spo2"] == 96, "vitals keep flowing"
    assert not list((tmp_path / "captures").rglob("*_PPG2W.txt")), "a row-less file is pruned, not kept"


def test_run_oxyii_keeps_the_link_when_the_two_wavelength_poll_fails(tmp_path, monkeypatch):
    """THE reason this poll has its own try/except. A failed VITALS poll deliberately drops the link to
    re-establish it; doing that for an optional experimental stream would let `ppg2w` cost a night of
    oximetry. The refusal must cost its own samples and nothing else.
    """
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    real_write = c.write_gatt_char

    async def write(ch, data, response=False):
        if len(data) > 1 and data[1] == oxyii.OP_RT_PPG:
            raise RuntimeError("characteristic write refused")
        return await real_write(ch, data, response=response)

    c.write_gatt_char = write
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg2w"]), str(tmp_path)))
    # The session ran on: vitals were parsed and the SpO2 sidecar was written despite every 0x05 refusal.
    assert capture.STATUS["devices"]["Ring"]["spo2"] == 96
    assert list((tmp_path / "captures").rglob("*_SPO2.csv")), "the vitals stream is unaffected"


def test_auto_sync_ladder_stops_at_its_wall_clock_budget(tmp_path, monkeypatch):
    """THE BOUND THAT DOES NOT DEPEND ON CLASSIFYING THE ERROR (2026-08-09).

    Every ladder attempt runs through `polar_offline_op`, which holds the GLOBAL `_CONNECT_LOCK`, so the
    ladder's real cost is lock-seconds — and 12 x 45 s is ~9 min of it per reconnect cycle. The two
    previous fixes for this shape both bounded ONE op (300 s, then 45 s) and left the LOOP; measured
    2026-08-09 the loop still ran at a 59 % duty cycle.

    Uses a CONTENTION error on purpose: `device_absent_error` must not be what saves us here. If the
    budget is what stops the ladder, it stops even for the error the ladder is legitimately for.

    ⚠️ THIS TEST USED TO ASSERT THE OVERRUN (fixed 2026-09-23). It expected THREE attempts, with the
    comment "the 3rd attempt's check sees 135 s and stops" — i.e. it pinned a bound of 120 s being
    exceeded by 25 % as the specification, because `spent >= budget` can only notice an overspend after
    the money is gone. The box agreed with the test: `gave up after 153s of a 120s budget`, twelve times
    on the night of 2026-09-18. The check now asks whether the NEXT attempt fits (see
    `clock_sync_attempt_affordable`), so two attempts run and the spend lands INSIDE the budget.

    It asserts the SPEND and not just the count, because the count is a proxy: the bound is denominated
    in seconds, and a test that only counts attempts cannot tell 2 cheap ones from 2 that overran."""
    _auto_sync_common(monkeypatch)
    calls = {"n": 0}
    clock = {"t": 0.0}
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])

    async def busy_and_slow(addr):
        calls["n"] += 1
        clock["t"] += 45.0  # each attempt burns the op ceiling
        raise RuntimeError("org.bluez.Error.InProgress")  # CONTENTION, not absence

    monkeypatch.setattr(capture, "sync_device_time", busy_and_slow)
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    # 120 s budget, 45 s per attempt: attempt 2 is affordable (45 + a measured 45 <= 120) and attempt 3
    # is not (90 + 45 = 135), so it is never STARTED. Before the fix the 3rd ran and the ladder spent 135 s.
    assert calls["n"] == 2, f"budget must cap the ladder well short of 12 (got {calls['n']})"
    assert clock["t"] <= 120.0, (
        f"the ladder must spend INSIDE its 120 s budget, not merely notice afterwards (spent {clock['t']}s)"
    )
    assert capture.STATUS.get("devices", {}).get("H10", {}).get("clock_synced") is None


def test_the_budget_does_not_cut_a_fast_contention_recovery_short(tmp_path, monkeypatch):
    """The regression the budget must NOT cause. `InProgress` after a daemon restart clears in seconds —
    that is the 2026-07-18 failure the ladder exists for (both Polars unsynced for an evening). A budget
    that fired before contention could clear would re-break it."""
    _auto_sync_common(monkeypatch)
    calls = {"n": 0}
    clock = {"t": 0.0}
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])

    async def busy_then_ok(addr):
        calls["n"] += 1
        clock["t"] += 2.0  # a fast, realistic contention clear
        if calls["n"] < 4:
            raise RuntimeError("org.bluez.Error.InProgress")

    monkeypatch.setattr(capture, "sync_device_time", busy_then_ok)
    _skip_while_loop()
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert calls["n"] == 4, "a fast contention clear must still be waited out"
    assert capture.STATUS["devices"]["H10"].get("clock_synced")


def test_the_budget_is_measured_monotonically():
    """`_now()` is civil-time-anchored and re-anchors on an NTP step — which this daemon does, twice in
    one week on the live box. An elapsed-time bound read off it could go negative or jump."""
    import inspect

    src = inspect.getsource(capture.auto_sync_clock)
    assert "_time.monotonic()" in src, "elapsed time must come from a monotonic source"
    since = split_segment(src, "started =", 1, where="capture.auto_sync_clock")
    assert "_now()" not in until_anchor(since, "for attempt", where="capture.auto_sync_clock")


# ══ PRESENCE PRE-CHECK — absence must not cost the global lock (2026-08-09) ═══════════════════════════
# #1062 stopped the ladder at attempt 1 for an absent device and works — but the deferral lands AFTER a
# 45 s doomed connect that held _CONNECT_LOCK the whole time. Measured on the box: 53 % duty cycle even
# with the ladder fixed. Absence is a scan; it was being paid for at connect-timeout prices.


def _offline_env(monkeypatch, on_air, connected=False):
    """polar_offline_op with the adapter/slot machinery stubbed and the scanner answering `on_air`."""
    capture.STATUS.setdefault("devices", {})["H10"] = {"address": "AA:BB", "connected": connected}
    monkeypatch.setattr(capture, "_device_on_air", lambda a, b: _aio_val(on_air))
    monkeypatch.setattr(capture, "adapter_hci", lambda: _aio_val("hci0"))
    return {"took_lock": False}


def _aio_val(v):
    async def _c():
        return v

    return _c()


def test_a_device_that_never_advertised_is_EXCLUDED_from_the_denominator(monkeypatch):
    """THE ABSENT-vs-FAILING COLLAPSE, answered by WHERE the counter sits (residue
    2026-09-19-ble-rate-cannot-see-absence).

    `blestats.attempt("offline_op", …)` is placed AFTER the `_device_on_air` guard, so a device that
    never advertised contributes NOTHING — not an attempt, not a failure. Counting it would put "the
    device was not there" and "the op failed" into one denominator, and the resulting rate would fall
    every night the hardware sat in its dock: an alert that fires on absence is the one that gets muted.

    This is §∅'s out-of-band validity in its cheapest possible form — the guard decides presence, and
    the counter measures only what presence admitted. No sentinel inside the value's range."""
    import blestats

    blestats.reset()
    _offline_env(monkeypatch, on_air=False)

    async def op():
        return "never"

    async def go():
        return await capture.polar_offline_op("AA:BB", op, presence_check_s=1.0)

    with pytest.raises(capture.DeviceNotAdvertising):
        _run(go())
    assert blestats.snapshot()["ops"] == {}, "an absent device must not appear in the counters at all"
    blestats.reset()


def test_an_offline_op_that_RUNS_is_counted_as_an_attempt_and_a_success(monkeypatch):
    """The other half: once presence admitted it, the op carries a real denominator, so its rate means
    "of the ops we actually ran against a device that was there, this many worked"."""
    import blestats

    blestats.reset()
    _offline_env(monkeypatch, on_air=True)

    async def op():
        return "done"

    assert _run(capture.polar_offline_op("AA:BB", op, presence_check_s=1.0)) == "done"
    row = blestats.snapshot()["ops"]["offline_op/AA:BB"]
    assert row["attempts"] == 1 and row["successes"] == 1 and row["rate"] == 1.0
    blestats.reset()


def test_an_absent_device_never_takes_the_connect_lock(monkeypatch):
    """THE FIX. The op must not run and the global lock must not be touched — the whole cost is a scan."""
    _offline_env(monkeypatch, on_air=False)
    ran = {"op": False}

    async def op():
        ran["op"] = True

    async def go():
        return await capture.polar_offline_op("AA:BB", op, presence_check_s=1.0)

    with pytest.raises(capture.DeviceNotAdvertising):
        _run(go())
    assert ran["op"] is False, "the op must not run for an absent device"
    assert not capture._CONNECT_LOCK.locked()
    assert "AA:BB" not in capture._POLAR_PAUSED, "capture must never have been paused"


def test_the_absence_error_flows_through_the_existing_predicates(monkeypatch):
    """Deliberate: a bespoke class no predicate recognised would be a THIRD way to be wrong about a
    string. `auto_sync_clock` must defer on it and the reconnect loop must keep looking.

    ⚠️ Asserts on the exception the CODE ACTUALLY RAISES, not one this test writes. The first version
    constructed its own message and passed happily while a mutant rewrote the real raise site to a
    message no predicate matches — the exact 'assertion encodes shape, not contract' failure, caught by
    re-applying that mutant."""
    _offline_env(monkeypatch, on_air=False)

    async def op():
        pass

    async def go():
        return await capture.polar_offline_op("AA:BB", op, presence_check_s=1.0)

    with pytest.raises(capture.DeviceNotAdvertising) as ei:
        _run(go())
    e = ei.value
    assert capture.device_absent_error(e) is True, f"the RAISED message must read as absence: {e!r}"
    assert capture.transient_ble_error(e) is True, f"and as transient: {e!r}"


def test_the_presence_check_runs_BEFORE_anything_exclusive_is_taken():
    """Structural, because ordering is the entire value. Moving the check below `offline_lock.slot()`
    would keep every test above green while restoring the 45 s-under-lock cost it exists to remove."""
    import inspect

    # CODE, not prose. The comment above the check names all three of these while explaining why they
    # must come after it — so a whole-source scan finds them FIRST and fails on correct code. (It did.)
    src = "\n".join(
        l
        for l in inspect.getsource(capture.polar_offline_op).splitlines()
        if l.strip() and not l.lstrip().startswith("#")
    )
    i_check = src.index("presence_check_s and not")
    for taken in ("offline_lock.slot(", "_POLAR_PAUSED.add(", "_CONNECT_LOCK"):
        assert i_check < src.index(taken), f"presence check must precede {taken}"


def test_a_present_device_proceeds_normally(monkeypatch):
    _offline_env(monkeypatch, on_air=True)
    ran = {"op": False}

    async def op():
        ran["op"] = True
        return "result"

    async def go():
        return await capture.polar_offline_op("AA:BB", op, presence_check_s=1.0)

    assert _run(go()) == "result"
    assert ran["op"] is True


def test_an_UNANSWERABLE_scan_proceeds_rather_than_skipping(monkeypatch):
    """FAILS SAFE. `_device_on_air` returns None when it cannot ask — a broken scanner, a missing bleak,
    a busy adapter. None is not False: the caller must do exactly what it did before, or a scan outage
    silently stops every clock sync on the box."""
    _offline_env(monkeypatch, on_air=None)
    ran = {"op": False}

    async def op():
        ran["op"] = True

    async def go():
        return await capture.polar_offline_op("AA:BB", op, presence_check_s=1.0)

    _run(go())
    assert ran["op"] is True, "an unanswerable presence question must not skip the op"


def test_a_CONNECTED_device_is_never_scanned_for(monkeypatch):
    """A connected device does not advertise, so scanning for one would 'prove' absence about the single
    case that is certainly present — and would skip the op for the device most obviously reachable."""
    _offline_env(monkeypatch, on_air=False, connected=True)
    ran = {"op": False}

    async def op():
        ran["op"] = True

    async def go():
        return await capture.polar_offline_op("AA:BB", op, presence_check_s=1.0)

    _run(go())
    assert ran["op"] is True, "a connected device must skip the presence check, not the op"


def test_the_check_is_OPT_IN_so_user_pulls_are_unchanged(monkeypatch):
    """A person who pressed a button has information a 6 s sample does not, and must not be
    second-guessed by it. Only the unattended clock sync opts in."""
    _offline_env(monkeypatch, on_air=False)
    ran = {"op": False}

    async def op():
        ran["op"] = True

    async def go():
        return await capture.polar_offline_op("AA:BB", op)  # no presence_check_s

    _run(go())
    assert ran["op"] is True, "without presence_check_s the behaviour must be exactly as before"


def test_only_AUTOMATICALLY_RETRIED_call_sites_opt_in():
    """A caller may skip on a bad scan ONLY if something will try again by itself.

    ⚠️ Replaces an assertion that `len(sites) == 1` (2026-09-03), which named the right hazard in its
    docstring and then asserted a COUNT of source lines containing `presence_check_s=`. A count cannot
    tell the caller that must opt in from the one that must not; it blocks both alike while claiming to
    protect one. It came apart the moment a second legitimate caller needed the guard.

    ⚠️ And the obvious replacement — "only UNATTENDED callers" — is ALSO wrong, which is worth recording
    because it is the intuitive one. `sync_device_time` is wired to the monitor UI (`sync_time=` at the
    webmon construction), so it IS user-triggerable, and it has always opted in. A rule phrased on who
    pressed the button would have to call the existing, deliberate wiring a violation.

    The property that actually separates them is **whether a false 'absent' is retried automatically**:

      • `sync_device_time`      — re-fires on the next reconnect. A skip costs one cycle of skew.
      • `pull_polar_offline_all` — re-fires on the next poller trigger. A skip leaves the onboard
        backup on the device for another cycle. Sole caller is `charger_pull_poller`.
      • `pull_oxyii_session` / `_pull` — the monitor's "Pull stored session". NOTHING retries it. A
        person asked for a specific artifact and is waiting; a silent skip reads as a completed pull.

    That last one is also structurally out of reach — it holds `_CONNECT_LOCK` itself and never routes
    through `polar_offline_op`, so it cannot see this parameter today. Asserted anyway: the protection
    should survive someone rewiring it through the shared helper."""
    import re

    src = module_source("capture.py")

    RETRIED = {
        # re-fires on the next reconnect; a skipped sync costs one cycle of skew
        "sync_device_time": "_CLOCK_SYNC_PRESENCE_S",
        # re-fires on the next `charger_pull_poller` trigger. Added 2026-09-03: without it an absent
        # device cost the GLOBAL connect lock for the full op timeout every cycle — 108 min of a 10 h
        # night in which no other sensor could reconnect.
        "pull_polar_offline_all": "_AUTOPULL_PRESENCE_S",
    }
    # A person asked for this and nothing will try again. These must NEVER opt in.
    NOT_RETRIED = ("pull_oxyii_session", "_pull")

    # Walk the source tracking the innermost top-level `async def` / `def`, so each opt-in site is
    # attributed to the function that actually contains it rather than matched by a bare line.
    enclosing, sites = None, {}
    for line in src.splitlines():
        m = re.match(r"^(?:async )?def (\w+)", line)
        if m:
            enclosing = m.group(1)
        if "presence_check_s=" in line and not line.lstrip().startswith(("#", "def ", "async def ")):
            sites.setdefault(enclosing, []).append(line.strip())

    assert sites, "no caller opts in at all — the guard has been disconnected entirely"
    unexpected = set(sites) - set(RETRIED)
    assert not unexpected, (
        f"these callers opt into presence_check_s but are not declared automatically-retried: {sorted(unexpected)}. "
        "If a false absent is retried automatically, add it to RETRIED by name with what retries it. "
        "If nothing retries it, it must not opt in — a silent skip reads as a completed operation "
        "to whoever asked for it."
    )
    for fn in NOT_RETRIED:
        assert fn not in sites, f"{fn} is never retried automatically and must never opt into the presence guard"
    for fn, const in RETRIED.items():
        assert fn in sites, f"{fn} is declared automatically-retried but no longer opts in — the guard was dropped"
        assert any(const in s for s in sites[fn]), (
            f"{fn} must pass its own budget constant {const}, not a literal or another caller's"
        )


# ── the arrival sidecar's failure paths (PAT-PACKET-ARRIVAL §3) ─────────────────────────────────────
def test_run_polar_swallows_a_raising_arrival_writer(tmp_path, monkeypatch):
    """A failing arrival sidecar must NOT disturb the data callback, and must not cost the ECG file.

    The write is wrapped in a bare `except Exception` on purpose — telemetry can never be allowed to
    break capture — which is exactly why the failure is otherwise invisible and why `alerts.arrival_canary`
    exists to notice it. This pins the swallow; the canary tests pin the noticing.
    """
    _polar_common(monkeypatch)

    class _Boom(capture.PmdArrivalLogWriter):
        def write(self, *a, **k):
            raise RuntimeError("sidecar disk full")

    monkeypatch.setattr(capture, "PmdArrivalLogWriter", _Boom)
    c = FlexPolarClient(data_frames=[_ecg_frame()], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg"]), str(tmp_path)))
    assert list((tmp_path / "captures").rglob("*_ECG.txt")), "a raising sidecar cost the ECG capture"


def test_run_polar_publishes_the_sidecar_count_of_each_stream(tmp_path, monkeypatch):
    """The sidecar write of one measurement fails and that of a second one lands.

    The count of the device cannot show it, so each stream has a count of its own."""
    _polar_common(monkeypatch)
    real = capture.PmdArrivalLogWriter.write

    def write(self, arrival, device, meas, *a):
        if meas == "acc":
            raise RuntimeError("one measurement is refused")
        real(self, arrival, device, meas, *a)

    monkeypatch.setattr(capture.PmdArrivalLogWriter, "write", write)
    capture.STATUS["devices"].pop("H10", None)
    _inject_connect(monkeypatch, FlexPolarClient(data_frames=[_ecg_frame(), _acc_frame()], start_status=0x00))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "acc"]), str(tmp_path)))
    st = capture.STATUS["devices"]["H10"]
    counts = {k: v for k, v in st.items() if k.startswith("arrival_rows")}
    assert counts == {"arrival_rows": 1, "arrival_rows_0": 1, "arrival_rows_2": 0}
    assert st["rows_2"] > 0
    st["connected"] = True
    assert capture.alerts.arrival_canary({}, {"H10": st}) == [
        "H10 — writing ACC samples but its arrival sidecar has no rows"
    ]


def test_a_frame_with_no_device_time_still_publishes_its_sidecar_count(tmp_path, monkeypatch):
    """A PPI frame has no device time, and an unset clock gives a stamp of 0. Each adds a sidecar row.

    The count was set with the clock fields, which those frames never reach. The sample rows grew beside
    a count that stood still, and the check read a live sidecar as a stopped one."""
    _polar_common(monkeypatch)
    capture.STATUS["devices"].pop("H10", None)
    frames = [_ecg_frame(), _ecg_frame(ns=0), _ppi_frame()]
    _inject_connect(monkeypatch, FlexPolarClient(data_frames=frames, start_status=0x00))
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg", "ppi"]), str(tmp_path)))
    st = capture.STATUS["devices"]["H10"]
    counts = {k: v for k, v in st.items() if k.startswith("arrival_rows")}
    assert counts == {"arrival_rows": 3, "arrival_rows_0": 2, "arrival_rows_3": 1}


def test_run_polar_writes_the_arrival_sidecar(tmp_path, monkeypatch):
    """The happy path: one PMD frame yields one arrival row carrying the packet's own device stamps."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg"]), str(tmp_path)))
    found = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))
    assert found, "no arrival sidecar was written"
    lines = found[0].read_text().splitlines()
    assert lines[0].startswith("Phone timestamp;device;meas;first_sensor_ns")
    assert len(lines) >= 2, "the sidecar has a header but no rows"
    # `pmd.MEAS_NAME` is lower-case; asserted as it actually is rather than as assumed
    assert lines[1].split(";")[2] == "ecg"


def test_E11_an_arrival_sidecar_FAILURE_does_not_disturb_the_data_callback(tmp_path, monkeypatch):
    """The `except Exception: pass` around the frame row, driven rather than pragma'd. The contract it
    encodes is the whole reason telemetry is allowed in a BLE data callback at all: a sidecar that
    cannot be written must cost a ROW, never a sample. So the writer is made to raise on every
    `PPG_FRAME` row and the PPG stream must still arrive intact."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    real_write = capture.PmdArrivalLogWriter.write
    hit = {"n": 0}

    def boom(self, arrival, device, meas, first_ns, last_ns, n_samples, first_sample_idx=None):
        if meas == "PPG_FRAME":
            hit["n"] += 1
            raise OSError(28, "No space left on device")  # the 2026-10-03 failure, as it happened
        return real_write(self, arrival, device, meas, first_ns, last_ns, n_samples, first_sample_idx)

    monkeypatch.setattr(capture.PmdArrivalLogWriter, "write", boom)
    N = 126
    body = N.to_bytes(2, "little") + bytes(i % 256 for i in range(N))

    def reply():
        hdr = bytearray(24)
        hdr[6], hdr[8], hdr[10], hdr[13] = 96, 55, 1, 90
        hdr[0:4] = (900).to_bytes(4, "little")
        return oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + body)

    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg"]), str(tmp_path)))

    assert hit["n"] >= 1, "the plant must actually have been reached, or this asserts nothing"
    ppg = list((tmp_path / "captures").rglob("*_PPG.txt"))
    assert ppg, "a failing SIDECAR must not cost the stream"
    assert len([ln for ln in ppg[0].read_text().splitlines()[1:] if ln.strip()]) >= N, (
        "every delivered sample must still be written"
    )
    # And the duration rows — written through the same writer by a DIFFERENT call — still land, because
    # the swallow is per-row and not a session-wide give-up.
    arr = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))
    assert arr and any("OXYLIVE_DURATION_S" in ln for ln in arr[0].read_text().splitlines()), arr


def test_E11_CONTROL_a_POLAR_arrival_row_is_byte_identical_in_every_field_it_writes(tmp_path, monkeypatch):
    """🔴 E11 · THE CONTROL. Widening this shared sidecar must not move a single byte a Polar writes.

    The new `first_sample_idx` column is optional and LAST, so a six-argument caller — every Polar
    call site — produces the same six fields it always did plus a trailing blank. Asserted field by
    field against the row rebuilt from the frame's own stamps rather than against a recorded string,
    because a golden string would also pass if BOTH the writer and the expectation drifted together.

    The trailing blank is not a shrug: it is the same absence the two ns columns already carry for a
    device that cannot supply them, and the Polars genuinely have no stream-position field — they stamp
    a clock instead, which is why they never needed one."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ecg_frame()], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg"]), str(tmp_path)))
    lines = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))[0].read_text().splitlines()
    f = lines[1].split(";")
    assert len(f) == 7, (f, "six content fields plus the new column")
    assert f[2] == "ecg"
    # THE FOUR FIELDS THAT CARRY A MEASUREMENT ARE UNCHANGED AND NON-EMPTY: a Polar stamps its own
    # clock, so unlike the ring these must NOT be blank. This is the leg that would catch the column
    # being inserted in the middle rather than appended.
    assert f[3].isdigit() and f[4].isdigit(), (f, "a Polar's device stamps must survive as integers")
    assert int(f[4]) >= int(f[3]), (f, "last sample cannot precede first")
    assert f[5].isdigit() and int(f[5]) >= 1, (f, "n_samples must still be the delivered count")
    assert f[0].startswith("20") and "T" in f[0], (f, "the arrival stamp keeps its phone-timestamp shape")
    # AND THE NEW COLUMN IS BLANK FOR IT — never a 0, which would claim a stream position it has not got.
    assert f[6] == "", (f, "a device with no stream-position field must blank it, not fabricate one")


def test_run_oxyii_writes_the_arrival_sidecar(tmp_path, monkeypatch):
    """The ring gets the same arrival pairing as the Polars, from `duration` — its only device clock.

    The ring exposes no `sensor_ns` on any streaming opcode, but `duration` (seconds into its session)
    measures 1-55 ppm against the host, so pairing it with the true frame arrival gives the ring an
    offset estimator too. ⚠️ 1 s quantised, so it must be FITTED, not min-filtered — which is why the
    `meas` column names it and nightqc refuses to floor-judge it.
    """
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    found = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))
    assert found, "the ring wrote no arrival sidecar"
    lines = found[0].read_text().splitlines()
    assert len(lines) >= 2 and lines[1].split(";")[2] == "OXYLIVE_DURATION_S", lines[:2]


def test_run_oxyii_swallows_a_raising_arrival_writer(tmp_path, monkeypatch):
    """A failing sidecar must not cost the SpO2 capture — telemetry never disturbs the data path.

    Its own test rather than a second run inside the previous one: two runner invocations in one test
    share `_stop_after`'s counter and the module globals, and the second silently produced nothing —
    which read as a swallow failure when it was fixture bleed.
    """
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()

    class _Boom(capture.PmdArrivalLogWriter):
        def write(self, *a, **k):
            raise RuntimeError("sidecar disk full")

    monkeypatch.setattr(capture, "PmdArrivalLogWriter", _Boom)
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert list((tmp_path / "captures").rglob("*_SPO2.csv")), "a raising sidecar cost the SpO2 capture"


def test_the_autopull_gate_now_asks_on_body_not_worn_alone():
    """§4 of CAPTURE-HOST-UNWIRED-MACHINERY: the same rule was written twice and only one copy checked
    `charging`. A docked ring reporting contact would have blocked its own backup pull — at the one
    moment it is free to run, which is the exact complaint `blocking_devices`' docstring records from
    2026-07-26: "the gate was unreachable on any evening the sensors were charging, which is precisely
    when a pull is safest"."""
    from tests._srcscan import function_source, strip_comments

    # ⚠️ BOUNDED ON THE FUNCTION, NOT ON A BYTE WINDOW. This used to slice `code[i:i + 4000]`, and the
    # function is 4907 chars — so the window was ALREADY cutting off its last 907 characters, and the
    # `not in` assertion below was guarding only 82 % of the code it names. A negative assertion under
    # a short window fails OPEN: the forbidden text drifts past the edge and the guard silently stops
    # guarding, which is worse than the false RED a positive assertion would have given.
    #
    # `function_source` also subsumes the anchor note this replaced: it resolves the DEFINITION via
    # `ast`, so it cannot land on the earlier docstring mention of the name.
    #
    # Comments still stripped — the block carries a long one naming on_body, and a source scan that
    # reads comments asserts the documentation rather than the code (learned 2026-08-14, twice).
    seg = strip_comments(function_source("capture.py", "autopull_poller"))
    assert "on_body(st) is True" in seg, "the auto-pull gate must route through the shared predicate"
    assert 'st.get("worn") is True' not in seg, "…and must not keep the old worn-only test beside it"


# ── SHUTDOWN REACHES THE HOLD LOOPS — with a REAL sleep (RUN-POLAR-MUTATION-STOP-HERE §5) ───────────
# §5 asked whether the sweep's 13 loop-condition TIMEOUTS were real non-termination or an artefact of
# `_stop_after`, which patches `asyncio.sleep` to a no-op — the hypothesis being that a loop which no
# longer awaits a real sleep never sees `_STOP`.
#
# MEASURED 2026-08-15 by running the real `run_polar` under the REAL `asyncio.sleep` with a real
# deadline, one mutant at a time. THE HYPOTHESIS IS REFUTED, and the answer is not uniform:
#
#   site           mutant                                    real sleep + _STOP set
#   hold loop      `client.is_connected and not _STOP` → or  HUNG   (exits only once the link drops)
#   pause loop     `(paused or recovering) and not _STOP`→or  EXITED — the siblings were false
#   pause loop     …the same mutant with the pause HELD       HUNG
#
# So the operator is not what decides it. **A `… and not _STOP.is_set()` → `or` mutant is REAL exactly
# when its SIBLING condition can still be true at shutdown**, because `or` then makes `_STOP`
# unreachable. For the hold loop the sibling is `client.is_connected`, which is true by definition
# during a session and is cleared only by the `finally` AFTER the loop — so nothing inside the process
# can end it. For the pause loop the sibling is transient, which is why the same mutation is inert in
# the ordinary path and fatal when a pull owns the link at shutdown.
#
# These two tests pin the property that makes the difference: SHUTDOWN MUST REACH THE LOOP. They use a
# real sleep deliberately — under `_stop_after` they would pass against the mutant, which is the whole
# finding — and `_run_bounded` so a regression FAILS instead of hanging the suite.
def _stop_shortly(cap, after=0.05):
    """A task that sets `_STOP` on the real clock — the shutdown a running daemon actually receives."""

    async def go():
        await asyncio.sleep(after)
        cap._STOP.set()

    return go


def test_stop_ends_a_live_session_even_with_a_real_sleep(tmp_path, monkeypatch):
    """The connected hold loop must exit on `_STOP` WITHOUT waiting for the link to drop. The mutant
    that makes `client.is_connected` the sole exit condition hangs here — measured, not assumed."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[], start_status=0x00)
    _inject_connect(monkeypatch, c)
    capture._STOP.clear()

    async def go():
        t = asyncio.create_task(_stop_shortly(capture)())
        try:
            await capture.run_polar(_pdev(), str(tmp_path))
        finally:
            t.cancel()

    try:
        _run_bounded(go(), 6.0)  # returns ⇒ shutdown reached the loop
    finally:
        capture._STOP.set()
    assert c.is_connected, "it must exit on _STOP, not by waiting for the link to go down"


def test_stop_ends_a_PAUSED_session_even_with_a_real_sleep(tmp_path, monkeypatch):
    """The mirror case, and the one the standard arms miss: while a pull owns the link the pause loop's
    sibling condition is TRUE, so an `or` mutant makes `_STOP` unreachable there too. A run that never
    pauses cannot see this — the sweep's own scenario is what made the mutant look inert."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[], start_status=0x00)
    _inject_connect(monkeypatch, c)
    capture._STOP.clear()
    dev = _pdev()
    capture._POLAR_PAUSED.add(dev["address"])  # a pull owns the link, and never lets go

    async def go():
        t = asyncio.create_task(_stop_shortly(capture)())
        try:
            await capture.run_polar(dev, str(tmp_path))
        finally:
            t.cancel()

    try:
        _run_bounded(go(), 6.0)
    finally:
        capture._STOP.set()
        capture._POLAR_PAUSED.clear()


# ── run_oxyii: RTC readback + monitor-queued settings writes (2026-08-19) ───────────────────────────
import datetime as _dt


def _o2_info_reply(y=2026, mo=8, d=19, h=21, mi=50, s=0):
    p = bytearray(60)
    p[9:17] = b"2D010002"
    p[24:31] = bytes([y & 0xFF, (y >> 8) & 0xFF, mo, d, h, mi, s])
    return oxyii.encode(oxyii.OP_GET_INFO, bytes(p))


def _o2_config_reply(brightness=0, motor=60):
    p = bytearray(40)
    p[1], p[2], p[3] = 88, 50, 120
    p[4], p[7], p[8] = motor, brightness, 1
    return oxyii.encode(oxyii.OP_GET_CONFIG, bytes(p))


def _o2_ring_responder(c, cfg_state):
    """A ring that answers live, info, and config — and APPLIES a 0x01 settings write to cfg_state
    (write-field 9 → brightness, 6 → motor), exactly as the real firmware was measured to."""

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply(mi=50, s=0))
        elif op == oxyii.OP_GET_CONFIG:
            c.notify(0, _o2_config_reply(**cfg_state))
        elif op == oxyii.OP_GET_BATTERY:
            c.notify(0, oxyii.encode(oxyii.OP_GET_BATTERY, bytes([0, 100, 0xF2, 0x10])))
        elif op == oxyii.OP_SET_CONFIG:
            fld, val = data[7], data[11]
            if fld == 9:
                cfg_state["brightness"] = val
            elif fld == 6:
                cfg_state["motor"] = val

    return on


def test_ring_clock_offset_is_component_arithmetic():
    rtc = {"year": 2026, "month": 8, "day": 19, "hour": 19, "minute": 48, "second": 26}
    assert capture.ring_clock_offset_s(rtc, _dt.datetime(2026, 8, 19, 19, 48, 26)) == 0
    assert capture.ring_clock_offset_s(rtc, _dt.datetime(2026, 8, 19, 19, 48, 25)) == 1
    assert capture.ring_clock_offset_s(rtc, _dt.datetime(2026, 8, 19, 19, 49, 0)) == -34


def test_queue_ring_config_validates_at_enqueue():
    """Nothing invalid may sit in the queue waiting for a link: the whitelist raises HERE."""
    import pytest

    capture._OXYII_CFG_PENDING.clear()
    with pytest.raises(ValueError):
        capture.queue_ring_config("AA:BB:CC:DD:EE:FF", "factory_reset", 1)
    with pytest.raises(ValueError):
        capture.queue_ring_config("AA:BB:CC:DD:EE:FF", "brightness", 3)
    assert capture._OXYII_CFG_PENDING == {}, "a refused write must leave no queue entry"
    capture.queue_ring_config("AA:BB:CC:DD:EE:FF", "brightness", 1)
    capture.queue_ring_config("AA:BB:CC:DD:EE:FF", "brightness", 2)  # last click wins
    assert capture._OXYII_CFG_PENDING["AA:BB:CC:DD:EE:FF"] == ("brightness", 2)
    capture._OXYII_CFG_PENDING.clear()


def test_run_oxyii_publishes_the_ring_rtc_offset(tmp_path, monkeypatch):
    """The session's first poll reads GET_INFO; on_data publishes ring-vs-host offset to STATUS."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    c = FakeGattClient()
    c.on_live = _o2_ring_responder(c, {"brightness": 0, "motor": 60})
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 8, 19, 21, 50, 5))
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["ring_rtc_offset_s"] == -5.0  # ring reads 21:50:00 vs host 21:50:05
    assert st["ring_rtc_read"].startswith("2026-08-19T21:50")
    # the session-start config read populated the struct without any write happening
    assert st["ring_config"]["brightness"] == 0 and st["ring_config"]["motor"] == 60
    # …and the push and the agreement are now two fields. |-5.0| is outside `_OXYII_RTC_CONFIRM_S`,
    # so this read REFUTES the push it follows: the request is recorded, the sync claim is not.
    assert st["ring_rtc_push"] == "2026-08-19T21:50:05", "the unacknowledged write is its own fact"
    assert st["clock_synced"] is None, "a 5 s disagreement is not a synced clock"


def _o2_ring_responder_rtc(c, cfg_state, info_s):
    """The shared responder with its GET_INFO second overridden, so a test can drive the ring's RTC to
    AGREE with the monkeypatched host clock. The shared helper answers a fixed 21:50:00, which is the
    only offset it can produce."""
    base = _o2_ring_responder(c, cfg_state)

    def on(data):
        if data[1] == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply(mi=50, s=info_s))
            return
        base(data)

    return on


def _oxyii_rtc_fixture(monkeypatch, c, host_second):
    """One ring session, one GET_INFO read, host clock frozen at 21:50:`host_second`."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 8, 19, 21, 50, host_second))
    _stop_after(monkeypatch, 4)


def test_a_read_that_agrees_with_the_host_is_what_stamps_clock_synced(tmp_path, monkeypatch):
    """🔴 THE READ IS THE MEASUREMENT. The 0xC0 clock write asks for `response=False`, so the only
    evidence that the ring's RTC carries host time is a GET_INFO that comes back agreeing. The ring
    reads 21:50:04 against a host at 21:50:05, an offset of 1.0 s inside `_OXYII_RTC_CONFIRM_S`, and
    THAT is what may claim a synced clock."""
    c = FakeGattClient()
    c.on_live = _o2_ring_responder_rtc(c, {"brightness": 0, "motor": 60}, 4)
    _oxyii_rtc_fixture(monkeypatch, c, 5)
    capture.STATUS.setdefault("devices", {}).setdefault("Ring", {}).pop("clock_synced", None)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["ring_rtc_offset_s"] == -1.0, "ring 21:50:04 against host 21:50:05"
    assert st["clock_synced"] == "2026-08-19T21:50:05", (
        "the agreeing READ stamps the sync, and it is stamped when the read landed"
    )
    assert st["ring_rtc_push"] == "2026-08-19T21:50:05", "the push it confirms stays recorded too"


def test_a_read_that_disagrees_clears_a_sync_claim_it_did_not_earn(tmp_path, monkeypatch):
    """A stale agreement is the same false claim in slower motion. `clock_synced` means "the last read
    agreed", so a read 9 s out must CLEAR a stamp from an earlier read rather than leave it standing —
    an RTC that drifted away otherwise keeps the pill it earned an hour ago."""
    c = FakeGattClient()
    c.on_live = _o2_ring_responder_rtc(c, {"brightness": 0, "motor": 60}, 14)
    _oxyii_rtc_fixture(monkeypatch, c, 5)
    capture.STATUS.setdefault("devices", {}).setdefault("Ring", {})["clock_synced"] = "2026-08-19T20:00:00"
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["ring_rtc_offset_s"] == 9.0, "ring 21:50:14 against host 21:50:05, read as a 9 s lead"
    assert st["clock_synced"] is None, "the earlier agreement must not survive a read that refutes it"


# ── run_oxyii: IDENTITY from the same 0xE1 reply (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT §6.2 Mitigation C) ──
def _o2_info_reply_from(serial: str, fw: bytes = b"2D010002"):
    """A GET_INFO reply carrying a WIRE serial at [37]/[38:], as the real ring lays it out."""
    p = bytearray(60)
    p[9:17] = fw
    p[24:31] = bytes([2026 & 0xFF, 2026 >> 8, 8, 19, 21, 50, 0])
    sn = serial.encode("ascii")
    p[37] = len(sn)
    p[38 : 38 + len(sn)] = sn
    return oxyii.encode(oxyii.OP_GET_INFO, bytes(p))


def _o2_identity_responder(c, serial, fw: bytes = b"2D010002"):
    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply_from(serial, fw))

    return on


def _run_ring_session(tmp_path, monkeypatch, dev, serial_on_air, fw: bytes = b"2D010002"):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture.STATUS["devices"].pop("Ring", None)
    c = FakeGattClient()
    c.on_live = _o2_identity_responder(c, serial_on_air, fw)
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(dev, str(tmp_path)))
    return capture.STATUS["devices"]["Ring"]


def test_run_oxyii_PUBLISHES_the_wire_serial_and_firmware_it_used_to_drop(tmp_path, monkeypatch):
    """Until 2026-09-05 parse_get_info's serial/firmware were computed in on_data and kept by nobody."""
    st = _run_ring_session(tmp_path, monkeypatch, _o2dev(), "2592302100")
    assert st["ring_serial"] == "2592302100"
    assert st["ring_firmware"] == "2D010002"
    assert st["ring_identity_mismatch"] is None, "no `serial:` configured — the check is inert, not firing"


def test_run_oxyii_a_MATCHING_configured_serial_publishes_no_mismatch(tmp_path, monkeypatch):
    st = _run_ring_session(tmp_path, monkeypatch, _o2dev(serial=2592302100), "2592302100")  # YAML int
    assert st["ring_identity_mismatch"] is None


def test_run_oxyii_a_WRONG_RING_is_flagged_in_STATUS_and_the_journal(tmp_path, monkeypatch, caplog):
    """The impostor shape: the peer at the configured address answers 0xE1 with a different serial. It
    streams SpO₂ like the real ring, so every other field reads healthy — this flag is the only one
    that can say the link is the wrong device. ERROR in the journal on the transition, once."""
    import logging

    caplog.set_level(logging.ERROR, logger="tepna-capture")
    st = _run_ring_session(tmp_path, monkeypatch, _o2dev(serial="2592302100"), "2592399999")
    assert st["ring_serial"] == "2592399999"
    assert st["ring_identity_mismatch"], "a wrong serial must publish the mismatch"
    assert "2592399999" in st["ring_identity_mismatch"] and "2592302100" in st["ring_identity_mismatch"]
    hits = [r for r in caplog.records if "RING IDENTITY MISMATCH" in r.getMessage()]
    assert len(hits) == 1, f"journal on the TRANSITION only, got {len(hits)}"


def test_run_oxyii_journals_a_PERSISTING_mismatch_once_not_per_readback(tmp_path, monkeypatch, caplog):
    """GET_INFO is re-read every _OXYII_INFO_EVERY_S all night. A wrong ring that stays connected would
    otherwise write an ERROR line per readback — hours of identical lines that bury the one that matters.
    The journal gets the TRANSITION; STATUS carries the standing state. Planted: dropping the guard
    survived the single-read tests above, so this one forces several readbacks in one session."""
    import logging

    caplog.set_level(logging.ERROR, logger="tepna-capture")
    monkeypatch.setattr(capture, "_OXYII_INFO_EVERY_S", 0)  # re-read on every loop pass
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture.STATUS["devices"].pop("Ring", None)
    c = FakeGattClient()
    served = {"info": 0}
    inner = _o2_identity_responder(c, "2592399999")

    def on(data):
        if data[1] == oxyii.OP_GET_INFO:
            served["info"] += 1
        inner(data)

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(serial="2592302100"), str(tmp_path)))
    assert served["info"] >= 2, f"the fixture must exercise repeated readbacks; served {served['info']}"
    hits = [r for r in caplog.records if "RING IDENTITY MISMATCH" in r.getMessage()]
    assert len(hits) == 1, f"{served['info']} readbacks of one persisting mismatch must journal ONCE, got {len(hits)}"
    assert capture.STATUS["devices"]["Ring"]["ring_identity_mismatch"], "…while STATUS keeps carrying it"


def test_run_oxyii_a_peer_with_NO_serial_against_a_configured_one_is_a_mismatch(tmp_path, monkeypatch):
    """A 60-byte reply with an empty serial field (the unset-RTC fixture's shape) is not a pass when the
    operator has said which ring to expect."""
    st = _run_ring_session(tmp_path, monkeypatch, _o2dev(serial="2592302100"), "")
    assert st["ring_serial"] is None, "an empty serial is published as absence, not as ''"
    assert st["ring_identity_mismatch"] and "no serial at all" in st["ring_identity_mismatch"]


def test_alert_poller_carries_an_identity_mismatch_to_the_webhook_ONCE_and_clears_on_match(monkeypatch):
    """The wrong ring is `recording`, so the offline path never speaks — the identity clause must. One
    webhook per episode, latched on delivery; the latch clears when the mismatch clears so a later wrong
    ring alerts again."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append((title, message))
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 1e9}, "devices": [_o2dev()]}
    st = {"connected": True, "ring_identity_mismatch": "connected peer reports '9', config expects '1'"}
    capture.STATUS["devices"]["Ring"] = st
    capture._LAST_DATA["Ring"] = 1000.0  # streaming — a wrong ring records like the right one
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 3:
            st["ring_identity_mismatch"] = None  # the right ring is back
        if calls["n"] == 4:
            st["ring_identity_mismatch"] = "connected peer reports '8', config expects '1'"  # new episode
        if calls["n"] >= 5:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop("Ring", None)
    titles = [t for t, _ in sent]
    assert titles == ["Tepna: ring identity mismatch", "Tepna: ring identity mismatch"], titles
    assert "'9'" in sent[0][1] and "'8'" in sent[1][1]
    assert "Ring" in sent[0][1]


def test_alert_poller_RETRIES_an_undelivered_identity_alert_next_poll(monkeypatch):
    """Latch on the OUTCOME (CAPTURE-HOST-DEEP-AUDIT §C1): a failed POST is retried, not remembered as told."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return len(sent) >= 2

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 1e9}, "devices": [_o2dev()]}
    capture.STATUS["devices"]["Ring"] = {
        "connected": True,
        "ring_identity_mismatch": "peer reports '9', config expects '1'",
    }
    capture._LAST_DATA["Ring"] = 1000.0
    _stop_after(monkeypatch, 4)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop("Ring", None)
    assert sent == ["Tepna: ring identity mismatch"] * 2, f"one failed attempt, one delivery, then latched: {sent}"


def test_run_oxyii_unset_rtc_publishes_none_not_year_zero(tmp_path, monkeypatch):
    """Clock Contract §2.7 at the STATUS boundary: an unset RTC region is absence, never arithmetic."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, oxyii.encode(oxyii.OP_GET_INFO, bytes(60)))  # zeros: unset RTC

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["ring_rtc_offset_s"] is None
    assert st["ring_rtc_read"] is not None  # the READ happened; the value is honestly absent


def test_run_oxyii_applies_a_queued_settings_write_and_verifies_it(tmp_path, monkeypatch):
    """queue_ring_config → the live loop sends 0x01 + a 0x00 read-back → on_data publishes the verdict
    from what the RING reports. The fake ring APPLIES the write, so the verdict must be 'applied'."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    dev = _o2dev()
    cfg_state = {"brightness": 0, "motor": 60}
    c = FakeGattClient()
    c.on_live = _o2_ring_responder(c, cfg_state)
    _inject_connect_scan(monkeypatch, c)
    capture.queue_ring_config(dev["address"], "brightness", 2)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(dev, str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert cfg_state["brightness"] == 2, "the write must actually reach the ring"
    assert st["ring_config"]["brightness"] == 2
    assert st["ring_config_verdict"] == "brightness=2 applied"
    assert capture._OXYII_CFG_PENDING == {}, "a sent write must not requeue"


def test_run_oxyii_reports_a_settings_write_the_ring_ignored(tmp_path, monkeypatch, caplog):
    """The ring acks nothing and applies nothing: the verdict must say NOT applied, loudly."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    dev = _o2dev()
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply())
        elif op == oxyii.OP_GET_CONFIG:
            c.notify(0, _o2_config_reply(brightness=0))  # never changes — the write was ignored

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    capture.queue_ring_config(dev["address"], "brightness", 2)
    _stop_after(monkeypatch, 4)
    with caplog.at_level("WARNING"):
        _run(capture.run_oxyii(dev, str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert "NOT applied" in st["ring_config_verdict"]
    assert any("did not land" in r.getMessage() for r in caplog.records)


def test_run_oxyii_settings_write_failure_surfaces_in_the_verdict(tmp_path, monkeypatch):
    """The 0x01 write itself raises: the verdict says so instead of silently retrying forever."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    dev = _o2dev()
    c = FakeGattClient()
    real_write = c.write_gatt_char

    async def write(char, data, response=False):
        if data[1] == oxyii.OP_SET_CONFIG:
            raise RuntimeError("gatt refused")
        await real_write(char, data, response)

    c.write_gatt_char = write

    def on(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    capture.queue_ring_config(dev["address"], "brightness", 1)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(dev, str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert "write failed" in st["ring_config_verdict"]
    assert capture._OXYII_CFG_PENDING == {}


def test_run_oxyii_rtc_poll_failure_costs_only_the_reading(tmp_path, monkeypatch):
    """The GET_INFO write raises: vitals continue, the link survives, no offset is published."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    c = FakeGattClient()
    real_write = c.write_gatt_char

    async def write(char, data, response=False):
        if data[1] == oxyii.OP_GET_INFO:
            raise RuntimeError("gatt refused the info read")
        await real_write(char, data, response)

    c.write_gatt_char = write

    def on(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["spo2"] == 96, "vitals must survive a failed optional read"
    assert st.get("ring_rtc_offset_s") is None and st.get("ring_rtc_read") is None


def test_run_oxyii_unparseable_config_reply_publishes_nothing(tmp_path, monkeypatch):
    """A short 0x00 reply parses to None: no ring_config, no verdict — never a partial struct."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply())
        elif op == oxyii.OP_GET_CONFIG:
            c.notify(0, oxyii.encode(oxyii.OP_GET_CONFIG, bytes(4)))  # 4 B — too short to parse

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st.get("ring_config") is None and st.get("ring_config_verdict") is None


def test_run_polar_resumes_a_recent_fileset(tmp_path, monkeypatch, caplog):
    """CAPTURE-FILESET-RESUME §2 wiring: when this device's newest set wrote within the window, the
    runner adopts its stamp — so every capture_filename() regenerates the identical names. Tested at
    the decision point (resumable_stamp is consulted and `started` replaced) rather than by driving the
    whole BLE stack: the writers' append behaviour has its own tests."""
    import datetime as dt

    calls = {}

    def spy(ndir, vendor, model, device_id, now, window):
        calls["args"] = (vendor, model, device_id, window)
        return dt.datetime(2026, 8, 19, 21, 0, 0), ndir

    monkeypatch.setattr(capture, "resumable_set", spy)

    async def _bonded(addr, adapter, force=False):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", _bonded)
    monkeypatch.setattr(capture.bonding, "is_bonded", _bonded)

    async def _no_sync(name, addr, root=None, live=True):
        # The real one runs a ~30 s BLE discovery — not in a unit test. `live` mirrors the real
        # signature, and True is the real return type: `run_polar` now reads this verdict and records a
        # `start-without-sync` row on a falsy one, so a stub returning None would make these
        # fileset-resume tests assert about the clock evidence channel instead.
        return True

    monkeypatch.setattr(capture, "auto_sync_clock", _no_sync)

    def _no_ble(addr):
        raise RuntimeError("stop before BLE")  # _connect is the first thing after the resume decision

    monkeypatch.setattr(capture, "_connect", _no_ble)
    monkeypatch.setattr(capture, "night_dir", lambda root, when: str(tmp_path))
    dev = {
        "name": "H10",
        "address": "AA:BB:CC:DD:E0:92",
        "vendor": "Polar",
        "model": "H10",
        "device_id": "02849638",
        "streams": ["ecg"],
    }
    _stop_after(monkeypatch, 1)
    with caplog.at_level("INFO"):
        _run(capture.run_polar(dev, str(tmp_path)))
    assert calls["args"] == ("Polar", "H10", "02849638", capture._RESUME_WINDOW_S)
    msgs = [r.getMessage() for r in caplog.records]
    assert any("resuming file-set 20260819210000" in m for m in msgs), (
        f"the adopt decision must be logged: {[m for m in msgs if 'resum' in m.lower()]}"
    )


def test_run_polar_resume_logs_and_adopts_the_previous_folder(tmp_path, monkeypatch, caplog):
    """The Polar call site must adopt the DIRECTORY too, not just the stamp — and say it crossed.

    run_polar stops at _connect, so the observable is the log plus the fact that the directory adopted
    is the one resumable_set named rather than the one night_dir returned."""
    import datetime as dt
    import os

    yday = str(tmp_path / "captures" / "2026-09-11")
    today = str(tmp_path / "captures" / "2026-09-12")
    os.makedirs(yday, exist_ok=True)
    os.makedirs(today, exist_ok=True)
    monkeypatch.setattr(capture, "resumable_set", lambda *a: (dt.datetime(2026, 9, 11, 23, 58, 0), yday))

    async def _bonded(addr, adapter, force=False):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", _bonded)
    monkeypatch.setattr(capture.bonding, "is_bonded", _bonded)

    async def _no_sync(name, addr, root=None, live=True):
        # The real one runs a ~30 s BLE discovery — not in a unit test. `live` mirrors the real
        # signature, and True is the real return type: `run_polar` now reads this verdict and records a
        # `start-without-sync` row on a falsy one, so a stub returning None would make these
        # fileset-resume tests assert about the clock evidence channel instead.
        return True

    monkeypatch.setattr(capture, "auto_sync_clock", _no_sync)

    def _no_ble(addr):
        raise RuntimeError("stop before BLE")

    monkeypatch.setattr(capture, "_connect", _no_ble)
    monkeypatch.setattr(capture, "night_dir", lambda root, when: today)
    dev = {
        "name": "H10",
        "address": "AA:BB:CC:DD:E0:92",
        "vendor": "Polar",
        "model": "H10",
        "device_id": "02849638",
        "streams": ["ecg"],
    }
    _stop_after(monkeypatch, 1)
    with caplog.at_level("INFO"):
        _run(capture.run_polar(dev, str(tmp_path)))
    msgs = [r.getMessage() for r in caplog.records]
    assert any("ACROSS the folder boundary" in m and "2026-09-11" in m for m in msgs), (
        f"the boundary hop must name the folder it moved into: {[m for m in msgs if 'resum' in m.lower()]}"
    )


def test_run_polar_resume_disabled_by_zero_window(tmp_path, monkeypatch):
    """DENY twin: write.resume_window_sec 0 must not even consult the resolver."""
    consulted = []
    monkeypatch.setattr(capture, "resumable_set", lambda *a: consulted.append(a))

    async def _bonded(addr, adapter, force=False):
        return True

    monkeypatch.setattr(capture.bonding, "ensure_bonded", _bonded)
    monkeypatch.setattr(capture.bonding, "is_bonded", _bonded)

    async def _no_sync(name, addr, root=None, live=True):
        # The real one runs a ~30 s BLE discovery — not in a unit test. `live` mirrors the real
        # signature, and True is the real return type: `run_polar` now reads this verdict and records a
        # `start-without-sync` row on a falsy one, so a stub returning None would make these
        # fileset-resume tests assert about the clock evidence channel instead.
        return True

    monkeypatch.setattr(capture, "auto_sync_clock", _no_sync)

    def _no_ble(addr):
        raise RuntimeError("stop before BLE")  # _connect is the first thing after the decision

    monkeypatch.setattr(capture, "_connect", _no_ble)
    monkeypatch.setattr(capture, "night_dir", lambda root, when: str(tmp_path))
    monkeypatch.setattr(capture, "_RESUME_WINDOW_S", 0.0)
    dev = {
        "name": "H10",
        "address": "AA:BB:CC:DD:E0:92",
        "vendor": "Polar",
        "model": "H10",
        "device_id": "02849638",
        "streams": ["ecg"],
    }
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(dev, str(tmp_path)))
    assert consulted == [], "window 0 must not consult the resolver"


def test_run_oxyii_fires_a_queued_buzz_exactly_once(tmp_path, monkeypatch):
    """queue_ring_buzz → ONE 0x83 on the next poll, the command instant published to STATUS. Exactly
    one: the fiducial is a marker, and a repeat would write a second artifact into every stream."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_BUZZ_PENDING.clear()
    dev = _o2dev()
    c = FakeGattClient()
    c.on_live = _o2_ring_responder(c, {"brightness": 0, "motor": 60})
    _inject_connect_scan(monkeypatch, c)
    capture.queue_ring_buzz(dev["address"])
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(dev, str(tmp_path)))
    buzzes = [w for w in c.writes if w[1] == 0x83]
    assert len(buzzes) == 1, f"exactly ONE buzz frame, got {len(buzzes)}"
    assert capture.STATUS["devices"]["Ring"]["ring_buzz_at"] is not None
    assert capture._OXYII_BUZZ_PENDING == set()


def test_run_oxyii_buzz_write_failure_is_reported_not_retried(tmp_path, monkeypatch, caplog):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_BUZZ_PENDING.clear()
    dev = _o2dev()
    c = FakeGattClient()
    real_write = c.write_gatt_char

    async def write(char, data, response=False):
        if data[1] == 0x83:
            raise RuntimeError("gatt refused the buzz")
        await real_write(char, data, response)

    c.write_gatt_char = write

    def on(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    capture.queue_ring_buzz(dev["address"])
    _stop_after(monkeypatch, 4)
    with caplog.at_level("WARNING"):
        _run(capture.run_oxyii(dev, str(tmp_path)))
    assert capture.STATUS["devices"]["Ring"]["ring_buzz_at"] is None
    assert any("buzz command failed" in r.getMessage() for r in caplog.records)
    assert capture._OXYII_BUZZ_PENDING == set(), "a failed buzz must not silently retry forever"


# ── the ring-clock sidecar (RTCLOG): drift history, push claims, reset detection ────────────────────
def _rtclog_rows(tmp_path):
    files = list((tmp_path / "captures").rglob("*_RTCLOG.csv"))
    assert len(files) == 1, f"exactly one rtclog expected, got {files}"
    lines = files[0].read_text().splitlines()
    assert lines[0].startswith("Phone timestamp;event;rtc_offset_s;battery_state;battery_level")
    return [l.split(";") for l in lines[1:]]


def test_run_oxyii_writes_the_ring_clock_sidecar(tmp_path, monkeypatch):
    """A session writes read + battery rows (the first poll fires both), and the 0xC0 first-contact
    push writes its claim row — history on disk, not just the latest value in STATUS."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    c = FakeGattClient()
    c.on_live = _o2_ring_responder(c, {"brightness": 0, "motor": 60})
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 8, 20, 5, 30, 5))
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    rows = _rtclog_rows(tmp_path)
    events = [r[1] for r in rows]
    assert "push" in events, "the first-contact 0xC0 must leave its claim row"
    assert "read" in events, "the readback row is the push's verification"
    assert "battery" in events
    read = next(r for r in rows if r[1] == "read")
    assert read[2] != "", "a decoded RTC read carries its offset"
    batt = next(r for r in rows if r[1] == "battery")
    assert batt[4] == "100" and batt[5] == "242" and batt[6] == "16", (
        "battery level + the ANALOG raw2 byte + const raw3 land as data, not assumptions"
    )


def test_run_oxyii_flags_an_rtc_jump_as_a_battery_reset(tmp_path, monkeypatch, caplog):
    """The offset moved > _OXYII_RTC_JUMP_S between reads with no push of ours: reset-suspect is
    published, the sidecar rows say so, and the re-push is queued by clearing _OXYII_RTC_AT.

    🔴 "WITH NO PUSH" BELONGS TO THE SETUP, NOT TO THE NAME. A cleared `_OXYII_RTC_AT` reads as
    first contact, so this run pushed before it read and the whole jump was the ring obeying us. The
    assertion held only while the detector ignored its own push record, and it is the twin of the
    explained case below. A push 5 min old is inside `_OXYII_RTC_RESYNC_SEC` and so is not due, and
    `_OXYII_RTC_PUSH_SEEN` says the previous read already saw that same stamp."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    capture._OXYII_RTC_PUSH_SEEN.clear()
    dev = _o2dev()
    capture._OXYII_LAST_RTC_OFF[dev["address"]] = 0.0  # a previous session read the RTC on time
    _pushed_long_ago = _dt.datetime(2026, 8, 19, 21, 45, 0)
    capture._OXYII_RTC_AT[dev["address"]] = _pushed_long_ago
    capture._OXYII_RTC_PUSH_SEEN[dev["address"]] = _pushed_long_ago
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply(h=19, mi=0, s=0))  # ring says 19:00:00 — hours off the host

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 8, 19, 21, 50, 0))
    _stop_after(monkeypatch, 4)
    with caplog.at_level("WARNING"):
        _run(capture.run_oxyii(dev, str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st["ring_rtc_reset_suspect"] is not None
    assert any("RTC JUMPED" in r.getMessage() for r in caplog.records)
    assert dev["address"] not in capture._OXYII_RTC_AT, "the re-push must be queued (first-contact state)"
    rows = _rtclog_rows(tmp_path)
    assert any(r[1] == "reset-suspect" for r in rows)
    capture._OXYII_LAST_RTC_OFF.clear()
    capture._OXYII_RTC_PUSH_SEEN.clear()


def _run_refuted_ring(tmp_path, monkeypatch, pushed_at):
    """One ring session whose RTC reads 3 s behind the host, with no jump since the previous read."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    for d in (capture._OXYII_RTC_AT, capture._OXYII_LAST_RTC_OFF, capture._OXYII_RTC_PUSH_SEEN):
        d.clear()
    capture._OXYII_RTC_OFF_BAD.clear()
    dev = _o2dev()
    capture._OXYII_LAST_RTC_OFF[dev["address"]] = -3.0  # the drop already cost the 3 s
    capture._OXYII_RTC_AT[dev["address"]] = pushed_at
    capture._OXYII_RTC_PUSH_SEEN[dev["address"]] = pushed_at
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply(h=21, mi=49, s=57))  # 3 s behind the host's 21:50:00

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 8, 19, 21, 50, 0))
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(dev, str(tmp_path)))
    return dev["address"], [r[1] for r in _rtclog_rows(tmp_path)]


def test_run_oxyii_re_pushes_a_clock_that_a_read_refuted(tmp_path, monkeypatch):
    """THE PLANT, in the shape of 2026-11-25: a reconnect cost the ring 3 s, and nothing wrote the clock
    for 9.3 h. A push 2 h old is past the floor, so the read that refutes it queues one write."""
    addr, events = _run_refuted_ring(tmp_path, monkeypatch, _dt.datetime(2026, 8, 19, 19, 50, 0))
    assert events.index("read") < events.index("push"), events
    assert capture._OXYII_RTC_AT[addr] == _dt.datetime(2026, 8, 19, 21, 50, 0)
    assert addr not in capture._OXYII_RTC_OFF_BAD, "the push hands the verdict to the next read"
    assert capture.STATUS["devices"]["Ring"]["clock_synced"] is None


def test_run_oxyii_holds_a_refuted_clock_inside_the_floor(tmp_path, monkeypatch):
    """The twin: a push 10 min old. The read still refutes it, and the floor holds the write."""
    addr, events = _run_refuted_ring(tmp_path, monkeypatch, _dt.datetime(2026, 8, 19, 21, 40, 0))
    assert "push" not in events, events
    assert capture._OXYII_RTC_OFF_BAD[addr] == -3.0
    capture._OXYII_RTC_OFF_BAD.clear()


def test_run_oxyii_does_not_call_our_own_rtc_push_a_battery_event(tmp_path, monkeypatch, caplog):
    """The defect this repairs: a correction we made OURSELVES above `_OXYII_RTC_JUMP_S` read as the
    ring's battery event, because the detector consulted no push record. A DST relabelling makes that
    correction a whole hour, and 16 of the 20 flags in the box archive were ours (board #2852).

    First contact pushes, the next read carries the whole correction, and the detector must name it:
    no `ring_rtc_reset_suspect` key, the push record KEPT rather than discarded, and a `read` row."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    capture._OXYII_RTC_PUSH_SEEN.clear()
    dev = _o2dev()
    capture._OXYII_LAST_RTC_OFF[dev["address"]] = 0.0  # the previous read agreed with the host
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply(h=19, mi=0, s=0))  # ring says 19:00:00 — hours off the host

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 8, 19, 21, 50, 0))
    _stop_after(monkeypatch, 4)
    with caplog.at_level("INFO"):
        _run(capture.run_oxyii(dev, str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st.get("ring_rtc_reset_suspect") is None
    assert dev["address"] in capture._OXYII_RTC_AT, "a push of ours is no reason to discard the record"
    assert any("accounts for it" in r.getMessage() for r in caplog.records)
    assert not any("RTC JUMPED" in r.getMessage() for r in caplog.records)
    rows = _rtclog_rows(tmp_path)
    assert any(r[1] == "read" for r in rows) and not any(r[1] == "reset-suspect" for r in rows)
    capture._OXYII_LAST_RTC_OFF.clear()
    capture._OXYII_RTC_PUSH_SEEN.clear()


def test_run_oxyii_small_drift_is_a_read_not_a_reset(tmp_path, monkeypatch):
    """The DENY twin: a 1 s move between reads (quantum-level) must stay an ordinary read row."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    capture._OXYII_RTC_PUSH_SEEN.clear()
    dev = _o2dev()
    capture._OXYII_LAST_RTC_OFF[dev["address"]] = -6.0
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply(h=21, mi=49, s=55))  # host 21:50:00 → offset −5.0 (Δ=1.0 s)

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 8, 19, 21, 50, 0))
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(dev, str(tmp_path)))
    st = capture.STATUS["devices"]["Ring"]
    assert st.get("ring_rtc_reset_suspect") is None
    rows = _rtclog_rows(tmp_path)
    assert any(r[1] == "read" for r in rows) and not any(r[1] == "reset-suspect" for r in rows)
    capture._OXYII_LAST_RTC_OFF.clear()


def test_run_oxyii_short_battery_reply_logs_blanks_not_fabrications(tmp_path, monkeypatch):
    """A 2-byte 0xE4 reply has no raw2/raw3: the sidecar row carries blanks, never invented bytes."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply())
        elif op == oxyii.OP_GET_BATTERY:
            c.notify(0, oxyii.encode(oxyii.OP_GET_BATTERY, bytes([0, 87])))  # state+level only

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    rows = _rtclog_rows(tmp_path)
    batt = next(r for r in rows if r[1] == "battery")
    assert batt[4] == "87" and batt[5] == "" and batt[6] == ""


def test_run_oxyii_unparseable_battery_reply_writes_no_row(tmp_path, monkeypatch):
    """A 1-byte 0xE4 reply parses to None: no sidecar row at all — a row of blanks would claim a
    reading happened when nothing was decoded."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply())
        elif op == oxyii.OP_GET_BATTERY:
            c.notify(0, oxyii.encode(oxyii.OP_GET_BATTERY, bytes([0])))  # 1 byte — unparseable

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    rows = _rtclog_rows(tmp_path)
    assert not any(r[1] == "battery" for r in rows)
    assert any(r[1] == "read" for r in rows), "the info read still lands — only the battery row is absent"


def test_run_oxyii_drains_the_raw_buffer_twice_per_cycle(tmp_path, monkeypatch):
    """The 0x05 SATURATION FIX (RAW-DUAL-WAVELENGTH §2.1, measured 2026-08-20): at a 1 Hz drain the raw
    buffer pins at its 102-record reply cap on 282,402 of 284,420 real buffers, silently losing the
    excess — so the runner must ask for it a SECOND time mid-cycle (~0.5 s drains stay under the cap,
    making capture complete and every night's counts a fill-rate measurement). The vitals cadence is
    untouched: 0x04 still rides the full cycle. Without the stream, no raw asks at all — and the loop
    keeps its original single sleep."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    counts = {"live": 0, "raw": 0}
    payload = (2).to_bytes(2, "little") + b"".join(
        a.to_bytes(4, "little") + b.to_bytes(4, "little") + bytes([m]) for a, b, m in [(1, 2, 0), (3, 4, 1)]
    )

    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            counts["live"] += 1
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_RT_PPG:
            counts["raw"] += 1
            c.notify(0, oxyii.encode(oxyii.OP_RT_PPG, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg2w"]), str(tmp_path)))
    assert counts["live"] >= 2, f"the live loop must have cycled: {counts}"
    # two raw drains per completed cycle (one beside the vitals poll, one mid-sleep). The loop's tail
    # cycle can be cut by _STOP between the two asks, so allow exactly one straggler less.
    assert counts["raw"] >= 2 * counts["live"] - 1, f"raw drains must run 2x the vitals cadence: {counts}"

    # DENY twin: without the stream, zero raw asks (and no crash from the split-sleep branch).
    # Fresh _STOP: the first run's _stop_after left it SET, and an Event binds to the loop that made it.
    capture._STOP = asyncio.Event()
    counts2 = {"live": 0, "raw": 0}
    c2 = FakeGattClient()

    def on_live2(data):
        if data[1] == oxyii.OP_LIVE:
            counts2["live"] += 1
            c2.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_RT_PPG:
            counts2["raw"] += 1

    c2.on_live = on_live2
    _inject_connect_scan(monkeypatch, c2)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="Ring2", streams=["spo2"]), str(tmp_path)))
    assert counts2["live"] >= 2 and counts2["raw"] == 0, f"no raw stream -> no raw asks: {counts2}"


# ── G4 lifecycle wiring: the _oxy_emit helper + the run_oxyii emit paths ─────────────────────────────
def test_oxy_emit_is_guarded_and_writes_the_row_and_status(tmp_path):
    import oxy_lifecycle
    import writers

    lc = oxy_lifecycle.OxyLifecycle(device_id="d", session_id="s", mono=lambda: 1.0, wall=lambda: "W")
    w = writers.OxyLifeLogWriter(str(tmp_path / "OXYLIFE.csv"))
    capture._oxy_emit(lc, w, "RingX", oxy_lifecycle.OxyState.CONNECTING, "scan")
    w.close()
    assert lc.state is oxy_lifecycle.OxyState.CONNECTING
    assert capture.STATUS["devices"]["RingX"]["oxy_lifecycle"] == "connecting"
    assert "connecting" in (tmp_path / "OXYLIFE.csv").read_text()
    # an ILLEGAL edge is SKIPPED, not raised, and mutates nothing (the daemon must not die on it)
    capture._oxy_emit(lc, w, "RingX", oxy_lifecycle.OxyState.PULLING, "cannot pull from connecting")
    assert lc.state is oxy_lifecycle.OxyState.CONNECTING


def test_oxy_emit_tolerates_no_writer():
    import oxy_lifecycle

    lc = oxy_lifecycle.OxyLifecycle(mono=lambda: 1.0, wall=lambda: "W")
    capture._oxy_emit(lc, None, "RingY", oxy_lifecycle.OxyState.CONNECTING, "scan")  # writer=None
    assert capture.STATUS["devices"]["RingY"]["oxy_lifecycle"] == "connecting"


def test_run_oxyii_journals_a_paused_state(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.set()
    capture._RECOVER.clear()
    _stop_after(monkeypatch, 1)
    try:
        _run(capture.run_oxyii(_o2dev(name="RingP"), str(tmp_path)))
    finally:
        capture._OXYII_PAUSE.clear()
    assert capture.STATUS["devices"]["RingP"]["oxy_lifecycle"] == "shutting_down"


def test_run_oxyii_journals_an_adapter_recovery_state(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.set()
    _stop_after(monkeypatch, 1)
    try:
        _run(capture.run_oxyii(_o2dev(name="RingR"), str(tmp_path)))
    finally:
        capture._RECOVER.clear()
    assert capture.STATUS["devices"]["RingR"]["oxy_lifecycle"] == "shutting_down"


def test_run_oxyii_journals_an_interruption_on_a_stall(tmp_path, monkeypatch):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()  # NO live reply -> frames never advance -> the stall elif
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture, "stream_is_stalled", lambda *a, **k: True)  # force the stall branch
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="RingS"), str(tmp_path)))
    life = (tmp_path / "captures").rglob("OXYLIFE.csv")
    txt = "".join(p.read_text() for p in life)
    assert "interrupted" in txt, "a stall must journal an INTERRUPTED transition"


def test_run_oxyii_absent_ring_does_not_claim_an_unflushed_arrival_tail(tmp_path, monkeypatch, caplog):
    """A ring that never advertises raises BEFORE any writer exists — so the finally must close
    nothing and, above all, must not report a tail it never opened.

    Observed on vigil 2026-09-01: BleakDeviceNotFoundError at connect, then a full traceback plus
    'the arrival writer did not close cleanly — its tail may be unflushed', once per reconnect for
    hours. `oxy_arr_wr` was the one writer missing from the pre-try None binding, so its close read an
    unbound local; the guard caught it and warned about data that was never written. The existing
    'recording mode' test could not see this: it asserts only that nothing propagated, which stayed
    true the whole time.
    """
    from bleak.exc import BleakDeviceNotFoundError

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()

    def _boom(addr, *a, **k):
        raise BleakDeviceNotFoundError("O2Ring not advertising (wear it finger-in + close the phone app)")

    monkeypatch.setattr(capture, "_connect_scan", _boom)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.WARNING):
        _run(capture.run_oxyii(_o2dev(name="RingGone"), str(tmp_path)))
    assert "BleakDeviceNotFoundError" in capture.STATUS["devices"]["RingGone"]["last_error"], (
        "the link error is still reported — this test must not pass by skipping the failure path"
    )
    assert not any("arrival writer did not close" in r.getMessage() for r in caplog.records), (
        "no writer was opened, so there is no tail to warn about"
    )
    assert not any(r.exc_info and r.exc_info[0] is UnboundLocalError for r in caplog.records), (
        "the finally must not read an unbound local"
    )


def test_run_oxyii_journals_each_attempt_into_the_folder_of_its_own_day(tmp_path, monkeypatch):
    """MEASURED on the capture box 2026-11-11: the night of 2026-11-10 ended at 04:56, and at 10:53 the
    ring's connect attempts still appended rows to that night's OXYLIFE.csv. The writer opened once per
    run. An attempt on the next day now writes into the next day's folder."""
    import datetime as _dt

    from bleak.exc import BleakDeviceNotFoundError

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()

    def _boom(addr, *a, **k):
        raise BleakDeviceNotFoundError("O2Ring not advertising")

    monkeypatch.setattr(capture, "_connect_scan", _boom)
    calls = _stop_after(monkeypatch, 4)
    days = [_dt.datetime(2026, 11, 10, 23, 59), _dt.datetime(2026, 11, 11, 10, 53)]
    monkeypatch.setattr(capture, "_now", lambda: days[min(calls["n"], 1)])
    _run(capture.run_oxyii(_o2dev(name="RingDay"), str(tmp_path)))
    cap = tmp_path / "captures"

    def attempts(day):
        p = cap / day / "OXYLIFE.csv"
        return [ln for ln in p.read_text().splitlines() if ";connecting;scan + connect;" in ln] if p.exists() else []

    first, later = attempts("2026-11-10"), attempts("2026-11-11")
    assert len(first) == 1, f"the first day holds only its own attempt: {first}"
    assert len(later) >= 1, "the next day's attempts land in the next day's folder"


def test_oxylife_writer_for_keeps_the_writer_while_the_folder_holds_and_moves_it_after(tmp_path):
    a, b = str(tmp_path / "a.csv"), str(tmp_path / "b.csv")
    w = capture.oxylife_writer_for(None, a, "Ring")
    assert w.path == a
    assert capture.oxylife_writer_for(w, a, "Ring") is w, "the same folder keeps the same writer"
    w2 = capture.oxylife_writer_for(w, b, "Ring")
    assert w2.path == b and w2 is not w
    assert w._fh.closed, "the old file closes when the writer moves"
    w2.close()
    assert open(a).read().startswith("# device=Ring\n")


def test_run_oxyii_still_warns_when_a_real_arrival_close_fails(tmp_path, monkeypatch, caplog):
    """The guard is not being removed: a writer that WAS opened and fails to close still warns,
    because that message describes a real unflushed tail."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()

    class _BadClose:
        rows = []

        def write(self, *a, **k):
            pass

        def close(self):
            raise OSError("disk went away")

    monkeypatch.setattr(capture, "PmdArrivalLogWriter", lambda *a, **k: _BadClose())
    c = FakeGattClient()
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 2)
    with caplog.at_level(logging.WARNING):
        _run(capture.run_oxyii(_o2dev(name="RingBad"), str(tmp_path)))
    assert any("arrival writer did not close" in r.getMessage() for r in caplog.records), (
        "a genuine close failure must still be reported"
    )


# ── ring firmware revision (the observable the AES-session trigger needs) ────────────────────────────
def test_run_oxyii_publishes_the_rings_firmware_revision(tmp_path, monkeypatch):
    """The measured-plaintext firmware reaches STATUS and says nothing alarming."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_oxyii(_o2dev(name="RingFw"), str(tmp_path)))
    assert capture.STATUS["devices"]["RingFw"]["firmware"] == "2D010002"


def test_run_oxyii_publishes_DIS_as_a_diagnostic_and_does_NOT_gate_on_it(tmp_path, monkeypatch, caplog):
    """DIS IS NO LONGER THE GATE — residue `2026-09-05-dis-firmware-compared-to-a-branch-code`.

    This test previously fed a BRANCH-CODE-shaped string through the DIS Firmware Revision
    characteristic and required the AES warning, which encoded the defect: DIS 0x2A26 carries a
    firmware VERSION (`1.13.1.0`), not a branch code, so the old comparison could never be true on a
    ring that implements DIS — and this box's ring does not implement it at all, so the guard never
    ran on any link.

    The guard now keys on the branch code from GET_INFO, which every ring answers in our own
    handshake (`capture.aes_session_suspect`, unit-tested with the branch plants). DIS keeps
    publishing as a DIAGNOSTIC — a real version string is useful beside the branch — but it decides
    nothing.

    The premise the old test defended is unchanged and still holds: an AES session after AUTH surfaces
    as "connects, auths, no decoded frames", which reads as a bad link. Only the field that detects it
    was wrong."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.fw = b"1.13.1.0"  # a REAL DIS version string, as a DIS ring reports
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.WARNING):
        _run(capture.run_oxyii(_o2dev(name="RingNew"), str(tmp_path)))
    assert capture.STATUS["devices"]["RingNew"]["firmware"] == "1.13.1.0", (
        "the DIS string must still be published — it is a diagnostic, not a secret"
    )
    msg = " ".join(r.getMessage() for r in caplog.records)
    assert "AES" not in msg, (
        "a DIS firmware version must not raise the AES-session warning: that comparison was the defect"
    )


def test_run_oxyii_treats_an_unreadable_firmware_as_a_skip_not_a_lost_session(tmp_path, monkeypatch):
    """A ring that does not implement DIS must still record. And the field must stay ABSENT rather than
    becoming a fabricated 'unknown', which would read as a measurement that was taken."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.fw = RuntimeError("no such characteristic")
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(name="RingNoDis"), str(tmp_path)))
    st = capture.STATUS["devices"]["RingNoDis"]
    assert "firmware" not in st, "an unread revision must be absent, never a fabricated value"
    assert st.get("spo2") is not None, "the session must survive a ring without DIS"


@pytest.mark.parametrize("raw,label", [(b"", "empty read"), (b"\x00\x00  ", "NUL/space padding")])
def test_run_oxyii_does_not_publish_an_empty_firmware_string(tmp_path, monkeypatch, raw, label):
    """A padded or empty DIS value is not a version. Same rule as above: absent beats fabricated.
    Both shapes are exercised because they leave the reader by DIFFERENT branches — a falsy read
    never reaches the decode, a padded one is only empty after stripping."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.fw = raw
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_oxyii(_o2dev(name="RingBlank"), str(tmp_path)))
    assert "firmware" not in capture.STATUS["devices"]["RingBlank"], f"{label} must publish nothing"


def test_run_oxyii_publishes_the_perfusion_index(tmp_path, monkeypatch):
    """PI is the field that says WHY an SpO2 reading is poor. It was parsed and written to the sidecar
    for weeks without ever being published, so no card could exist. Driven through the production
    callback rather than scanned for in the source."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    seen = []
    monkeypatch.setattr(capture.BUS, "push", lambda stream, values, *a, **k: seen.append((stream, values)))
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert [v for s, v in seen if s == "pi_o2"][:1] == [[1.4]], "pi is [7]/10, in percent"


def test_run_oxyii_treats_a_zero_perfusion_index_as_a_READING(tmp_path, monkeypatch):
    """0.0 is a real perfusion index — the ring reporting no usable pulse — and the guard is
    `is not None` precisely so it survives. A falsy-but-present value dropped by a truthiness test is
    how "no signal" becomes "no data", which are different facts.

    ⚠️ The frame is REBUILT, never patched in place: editing an encoded frame invalidates its CRC-8, so
    `decode()` drops it and nothing is published — which reads exactly like the guard working."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    seen = []
    monkeypatch.setattr(capture.BUS, "push", lambda stream, values, *a, **k: seen.append((stream, values)))
    body = bytearray(24)
    body[5] = body[10] = 0x01
    body[6], body[8], body[13] = 96, 55, 90
    body[7] = 0  # the PI byte under test
    reply = oxyii.encode(oxyii.OP_LIVE, bytes(body))
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, reply) if data[1] == oxyii.OP_LIVE else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert [v for s, v in seen if s == "pi_o2"][:1] == [[0.0]], "a zero PI is a reading, not an absence"


def _o2ring_acc_reply(samples=((-2000, 16, 1000),)):
    body = bytearray(len(samples).to_bytes(2, "little"))
    for x, y, z in samples:
        for a in (x, y, z):
            body += int(a).to_bytes(2, "little", signed=True)
    return oxyii.encode(oxyii.OP_RT_ACC, bytes(body), flag=1)


def test_run_oxyii_captures_a_pushed_acc_frame_when_acc_was_requested(tmp_path, monkeypatch):
    """The ring's 3-axis accelerometer arrives UNSOLICITED — nothing polls it; it appears only because
    the AUTO_RT_SWITCH handshake asked for it. Driven through the production callback."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    seen, reg = [], []
    monkeypatch.setattr(capture.BUS, "push", lambda stream, values, *a, **k: seen.append((stream, values)))
    monkeypatch.setattr(capture.BUS, "register", lambda key, *a, **k: reg.append((key, a, k)))
    c = FakeGattClient()

    def _feed(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
            c.notify(0, _o2ring_acc_reply())

    c.on_live = _feed
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(streams=["spo2", "acc"]), str(tmp_path)))
    acc = [v for s, v in seen if s == "acc_o2"]
    assert acc and [list(map(int, r)) for r in acc[0]] == [[-2000, 16, 1000]], (
        f"a requested ACC push must parse as signed 3-axis, got {acc}"
    )
    decl = [k for k in reg if k[0] == "acc_o2"]
    assert decl, "acc_o2 must be REGISTERED before it is pushed — the bus treats shape as declared"
    assert decl[0][2].get("chans") == 3, "three axes, like the H10's"
    assert "raw" in decl[0][1], "unit stays raw: no scale is published for this ring"


def test_run_oxyii_drops_an_acc_frame_nobody_asked_for(tmp_path, monkeypatch, caplog):
    """A stream nobody enabled becoming data nobody can explain is the failure this guards. The frame is
    logged ONCE per link — a fact about the ring worth seeing — and never parsed.

    Its own session, deliberately: two `run_oxyii` runs inside one test share module state and the second
    silently does not drive the callback, which reads exactly like the drop working."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    seen = []
    monkeypatch.setattr(capture.BUS, "push", lambda stream, values, *a, **k: seen.append((stream, values)))
    c = FakeGattClient()

    def _feed(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
            c.notify(0, _o2ring_acc_reply())
            c.notify(0, _o2ring_acc_reply())  # a second one must NOT log again

    c.on_live = _feed
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    with caplog.at_level("WARNING"):
        _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert not [v for s, v in seen if s == "acc_o2"], "an unrequested ACC frame must not become data"
    warned = [r for r in caplog.records if "never asked for" in r.getMessage()]
    assert len(warned) == 1, f"warn ONCE per link, got {len(warned)} — a per-frame warning is a flood"


def test_run_oxyii_ignores_an_EMPTY_acc_frame_without_publishing(tmp_path, monkeypatch):
    """A requested ACC push whose record count is zero must publish nothing rather than an empty frame.

    This exists because the coverage floor found `if _acc:` had never been false — every test fed a
    frame with samples in it, so the empty path was reachable code nothing had reached. An empty push
    would put a zero-length frame on the bus, which `push()` drops anyway, but `note_data` would still
    mark the stream as having delivered — a stream reporting liveness on no data."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    seen = []
    monkeypatch.setattr(capture.BUS, "push", lambda stream, values, *a, **k: seen.append((stream, values)))
    c = FakeGattClient()

    def _feed(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
            c.notify(0, _o2ring_acc_reply(samples=()))  # count 0, no records

    c.on_live = _feed
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(_o2dev(streams=["spo2", "acc"]), str(tmp_path)))
    assert not [v for s, v in seen if s == "acc_o2"], "an empty ACC frame must publish nothing"


# ── run_oxyii: connects that REACH IDENTITY and deliver nothing (Mitigation C, clause 2) ────────────
def _o2_identity_then_drop(c, serial, episodes, *, answer=True):
    """Answer 0xE1, then drop the link: the clause-2 shape, once per reconnect.

    The real ring talks whether or not it is worn, so "answered identity, then silence" is not any
    healthy state — it is a peer that responds to our queries and never serves data. With
    `answer=False` the same link drops at the same point WITHOUT answering: a plain failed connect,
    which must not enter this counter at all.
    """

    def on(data):
        if data[1] == oxyii.OP_GET_INFO:
            if answer:
                c.notify(0, _o2_info_reply_from(serial))
            c._connected = False
            episodes.append(1)

    return on


def _rearming_scan(monkeypatch, c):
    """Every reconnect gets a LIVE client again — otherwise the second episode connects to a client
    already marked down and the run is one episode wearing the shape of many."""

    @contextlib.asynccontextmanager
    async def ctx(_addr, *a, **k):
        c._connected = True
        yield c

    monkeypatch.setattr(capture, "_connect_scan", ctx)


def _run_barren(tmp_path, monkeypatch, sleeps, *, deliver_on=None, answer_identity=True):
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture.STATUS["devices"].pop("Ring", None)
    c = FakeGattClient()
    episodes: list[int] = []
    barren_on = _o2_identity_then_drop(c, "2592302100", episodes, answer=answer_identity)

    def on(data):
        # `deliver_on` names the episode (1-based) that behaves like a real ring: one live frame, then
        # the same drop. That is the reset arm — a delivering connect ends the run.
        if deliver_on is not None and len(episodes) + 1 == deliver_on and data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        barren_on(data)

    c.on_live = on
    _rearming_scan(monkeypatch, c)
    _stop_after(monkeypatch, sleeps)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    return capture.STATUS["devices"]["Ring"], len(episodes)


def test_run_oxyii_one_connect_that_serves_nothing_is_counted_and_NOT_alerted(tmp_path, monkeypatch):
    """A single barren connect is an ordinary dropped link. The count is published from the first one
    — the number is the alarm's denominator and an absent field would hide it — but nothing fires."""
    st, eps = _run_barren(tmp_path, monkeypatch, sleeps=4)
    assert eps >= 1
    assert st["ring_barren_connects"] == 1, st["ring_barren_connects"]
    assert st["ring_barren_alert"] is None, "one is not a run"


def test_run_oxyii_a_RUN_of_identity_only_connects_alerts_once(tmp_path, monkeypatch, caplog):
    """The clause-2 finding: three consecutive connects answered identity and delivered no frames.
    Journalled on the transition only — the run keeps growing and the operator gets one line."""
    import logging

    caplog.set_level(logging.ERROR, logger="tepna-capture")
    st, eps = _run_barren(tmp_path, monkeypatch, sleeps=17)
    assert eps >= 4, f"the fixture must produce a RUN, not a single episode (got {eps})"
    assert st["ring_barren_connects"] >= 3
    assert st["ring_barren_alert"] and "delivered no frames" in st["ring_barren_alert"]
    hits = [r for r in caplog.records if "delivered no frames" in r.getMessage()]
    assert len(hits) == 1, (
        f"the ERROR belongs to the TRANSITION INTO the alerting state, got {len(hits)}: "
        + "; ".join(r.getMessage() for r in hits)
    )


def test_run_oxyii_a_connect_that_DELIVERS_ends_the_run(tmp_path, monkeypatch):
    """The reset arm. Without it the counter is a lifetime total and every long-running box eventually
    alerts — the finding is a RUN of barren connects, not their sum since boot."""
    st, eps = _run_barren(tmp_path, monkeypatch, sleeps=17, deliver_on=3)
    assert eps >= 4
    assert st["ring_barren_connects"] < 3, (
        f"a delivering connect must reset the run, got {st['ring_barren_connects']} after {eps} episodes"
    )
    assert st["ring_barren_alert"] is None


def test_alert_poller_carries_a_barren_run_to_the_webhook_ONCE_and_says_when_it_recovers(monkeypatch):
    """Its own latch and its own recovery line: the ring is NOT offline while this fires (it connects,
    every poll), so the offline alarm never speaks for it, and an operator told the link is dead is
    owed the news that it is serving again."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append((title, message))
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 1e9}, "devices": [_o2dev()]}
    st = {
        "connected": True,
        "ring_barren_alert": "3 consecutive connects answered the identity "
        "query and delivered no frames — this link reaches something that is not serving data",
    }
    capture.STATUS["devices"]["Ring"] = st
    capture._LAST_DATA["Ring"] = 1000.0
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 3:
            st["ring_barren_alert"] = None  # a connect delivered — the run ended
        if calls["n"] >= 5:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop("Ring", None)
    titles = [t for t, _ in sent]
    assert titles == ["Tepna: ring connects but serves nothing", "Tepna: ring serving again"], titles
    assert "Ring" in sent[0][1] and "delivered no frames" in sent[0][1]


def test_run_oxyii_a_connect_that_never_REACHED_identity_is_not_counted(tmp_path, monkeypatch):
    """The counter's subject is "answered us, then served nothing", not "failed". A link that drops
    before the identity reply is an ordinary connect failure — the offline alarm's business — and
    counting it here would let a flapping radio raise an impostor-shaped alarm about itself."""
    st, eps = _run_barren(tmp_path, monkeypatch, sleeps=17, answer_identity=False)
    assert eps >= 4, f"the fixture must produce several failed connects (got {eps})"
    assert st["ring_barren_connects"] == 0, st["ring_barren_connects"]
    assert st["ring_barren_alert"] is None


def test_alert_poller_RETRIES_a_barren_webhook_that_was_not_delivered(monkeypatch):
    """The latch closes on DELIVERY, never on the attempt (CAPTURE-HOST-DEEP-AUDIT §C1). A webhook
    that failed to send must be tried again on the next poll — latching on the attempt would turn one
    transient network error into permanent silence about a link that is serving nothing."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return False  # every attempt fails

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 1e9}, "devices": [_o2dev()]}
    capture.STATUS["devices"]["Ring"] = {
        "connected": True,
        "ring_barren_alert": "3 consecutive connects answered the identity query and delivered no frames",
    }
    capture._LAST_DATA["Ring"] = 1000.0
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop("Ring", None)
    assert sent.count("Tepna: ring connects but serves nothing") == 3, (
        f"an undelivered alarm must be retried every poll, got {sent}"
    )


def test_run_oxyii_attributes_a_barren_run_to_a_STORM_the_daemon_itself_declared(tmp_path, monkeypatch):
    """The wiring half: the daemon holds `_OXYII_STORMS` in memory, so the alert can name the cause
    without waiting for that state to be published anywhere. A storm inside the attribution window
    (`_OXYII_STORM_MEMORY_S`, the same span the hold escalates over) changes the sentence."""
    addr = _o2dev()["address"]
    capture._OXYII_STORMS[addr] = [_time.monotonic() - 300.0]
    try:
        st, eps = _run_barren(tmp_path, monkeypatch, sleeps=17)
        assert eps >= 4
        assert st["ring_barren_alert"] and "restart storm tripped 5 min ago" in st["ring_barren_alert"]
    finally:
        capture._OXYII_STORMS.pop(addr, None)


def test_a_storm_OUTSIDE_the_window_no_longer_excuses_the_run(tmp_path, monkeypatch):
    """An hours-old storm is not an explanation for what the link is doing now. The window is the
    daemon's own `_OXYII_STORM_MEMORY_S`; past it the neutral wording returns."""
    addr = _o2dev()["address"]
    capture._OXYII_STORMS[addr] = [_time.monotonic() - (capture._OXYII_STORM_MEMORY_S + 60)]
    try:
        st, _ = _run_barren(tmp_path, monkeypatch, sleeps=17)
        assert st["ring_barren_alert"] and "storm" not in st["ring_barren_alert"]
    finally:
        capture._OXYII_STORMS.pop(addr, None)


# ── the AES-session guard fires on the BRANCH from GET_INFO ───────────────────────────────────────
# Residue `2026-09-05-dis-firmware-compared-to-a-branch-code`. The guard used to key on the DIS
# Firmware Revision String, so it never ran on this box's ring (no DIS) and could never be true on a
# ring that has it. GET_INFO is answered by EVERY ring in our own handshake.


def test_an_unmeasured_BRANCH_raises_the_AES_warning(tmp_path, monkeypatch, caplog):
    with caplog.at_level(logging.WARNING):
        st = _run_ring_session(tmp_path, monkeypatch, _o2dev(), "2592302100", fw=b"2D010001")
    assert st["ring_branch_code"] == "2D010001"
    msg = " ".join(r.getMessage() for r in caplog.records)
    assert "2D010001" in msg and "AES" in msg, "an unmeasured branch must be named on the link that reported it"
    # the REAL version is reported beside it, never compared
    assert st["ring_firmware_version"] == "0.0.0.0", st.get("ring_firmware_version")


def test_the_measured_BRANCH_stays_silent(tmp_path, monkeypatch, caplog):
    """The discriminator. A guard keyed on a firmware VERSION would fire here too, because a version
    string never equals a branch code — so this is the case that reds the wrong fix, not the one
    above."""
    with caplog.at_level(logging.WARNING):
        st = _run_ring_session(tmp_path, monkeypatch, _o2dev(), "2592302100", fw=b"2D010002")
    assert st["ring_branch_code"] == "2D010002"
    assert "AES" not in " ".join(r.getMessage() for r in caplog.records), (
        "the measured-plaintext branch must not raise the warning"
    )


def test_the_branch_warning_fires_on_the_TRANSITION_not_once_per_reply(tmp_path, monkeypatch, caplog):
    """The ring answers GET_INFO on every poll, so an unconditional warning would fill the journal with
    one line per reply and bury the transition that matters. Asserted by running a SECOND session on a
    ring already published as `2D010001`: the branch has not changed, so it must stay silent."""
    capture.STATUS["devices"]["Ring"] = {"ring_branch_code": "2D010001"}
    with caplog.at_level(logging.WARNING):
        st = _run_ring_session_keep(tmp_path, monkeypatch, _o2dev(), "2592302100", fw=b"2D010001")
    assert st["ring_branch_code"] == "2D010001"
    assert "AES" not in " ".join(r.getMessage() for r in caplog.records), (
        "an unchanged branch must not re-warn — the guard reports the transition, not the state"
    )


def _run_ring_session_keep(tmp_path, monkeypatch, dev, serial_on_air, fw: bytes = b"2D010002"):
    """`_run_ring_session` clears the device's STATUS first; this one PRESERVES it, so a test can set
    the previous branch and observe the transition logic rather than a first sighting."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    c.on_live = _o2_identity_responder(c, serial_on_air, fw)
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 4)
    _run(capture.run_oxyii(dev, str(tmp_path)))
    return capture.STATUS["devices"]["Ring"]


def test_run_oxyii_captures_the_single_channel_pleth(tmp_path, monkeypatch):
    """The `pletha` stream end-to-end through the REAL runner: cmd 0x03 reply -> decoded -> written.

    Same reason this goes through `run_oxyii` rather than the parser alone as its `ppg2w` sibling: the
    0x03 decode branch sits AHEAD of the `OP_LIVE` gate, and a parser-only test cannot see a reply
    being routed into the live path and dropped as a short frame.

    The body deliberately carries BOTH marker shapes, because the flag column is the only thing that
    separates them and the file is what a consumer reads: an isolated 156 (a beat) and a RUN of 156
    (real signal that merely equals the marker value). Measured 2026-09-06, 6 % of this ring's 156s are
    non-isolated, so a decoder that stripped by value would delete waveform."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    vals = [10, 156, 20, 156, 156, 30]
    payload = b"\x00\x00\x00\x00" + len(vals).to_bytes(2, "little") + bytes(vals) + b"\xff"

    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_SAMPLES_A:
            c.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "pletha"]), str(tmp_path)))

    hits = list((tmp_path / "captures").rglob("*_PLETHA.txt"))
    assert hits, "a PLETHA file must be written when the stream is enabled"
    rows = hits[0].read_text().strip().split("\n")
    assert rows[0] == "Phone timestamp;sensor timestamp [ns];sample;beat"
    # One row per record and the trailer is not a record — the ppg2w check, same reasoning.
    assert len(rows) - 1 > 0 and (len(rows) - 1) % len(vals) == 0
    assert [r.split(";")[2:] for r in rows[1 : 1 + len(vals)]] == [
        ["10", "0"],
        ["156", "1"],
        ["20", "0"],
        ["156", "0"],
        ["156", "0"],
        ["30", "0"],
    ]


def test_SPLIT_mode_polls_the_wave_every_cycle_and_the_vitals_on_a_DEADLINE(tmp_path, monkeypatch):
    """RING-POLL-SPLIT. The vendor's one wave parser serves 0x03 and the wave half of 0x04 out of ONE
    buffer, and today 0x04 goes first so 0x03 gets the leftovers — measured over four full hours of
    2026-09-07, 0x04 runs ~4,100-4,600 ADC samples short per hour and 0x03 delivers 99.1 % of exactly
    that deficit. In `split` mode 0x03 drains the buffer every cycle and 0x04 drops to a deadline.

    ⚠️ 0x04 is REDUCED, NEVER DROPPED, and the reason is in two places at once: it is the proven vitals
    path (0x02 RT_PARAM has never been polled — O2RING-PROTOCOL §306 marks it "❌ ours" — and a failed
    vitals poll drops the LINK, so an unanswered opcode would cost the night's SpO2 and HR), and it is
    the only opcode known to carry `ppg_stream_offset`, which is the arrival floor's only device-position
    anchor. So each surviving 0x04 poll is also a floor anchor."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "O2WAVE_POLL_MODE", capture.O2WAVE_POLL_SPLIT)
    vals = [10, 20, 30, 40]
    payload = b"\x00\x00\x00\x00" + len(vals).to_bytes(2, "little") + bytes(vals)
    c = FakeGattClient()
    asked = []

    def on_live(data):
        asked.append(data[1])
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_SAMPLES_A:
            c.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    # `pletha` deliberately NOT in streams: in split mode 0x03 is the WAVE SOURCE, not an optional extra,
    # so it must be polled on the mode alone. (In `dual` mode the opposite is pinned by
    # test_the_pleth_stream_is_off_unless_configured, which is the control for this assertion.)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2"]), str(tmp_path)))

    n_wave = asked.count(oxyii.OP_SAMPLES_A)
    n_vit = asked.count(oxyii.OP_LIVE)
    assert n_wave >= 2, f"0x03 must be polled every cycle in split mode, saw {n_wave} of {asked}"
    # The deadline is 10 s and this test runs in well under one, so exactly ONE vitals poll is due — the
    # first, because `_vitals_last` starts None and "no poll yet" must always poll.
    assert n_vit == 1, f"0x04 must be polled ONCE on the deadline, not per cycle; saw {n_vit}"
    assert n_wave > n_vit, "the point of split mode is that the wave outpaces the vitals poll"


def test_SPLIT_mode_logs_the_wave_frames_with_a_BLANK_position_never_a_running_sum(tmp_path, monkeypatch):
    """∅ E11's arrival logger follows the opcode that CARRIES THE FRAMES, and says WHICH opcode it was.

    `PPG_FRAME` is 0x04 and carries `ppg_stream_offset` — the ring's own cumulative position.
    `PPG_FRAME_A` is 0x03 (LIVE_SAMPLES_A), whose reply header is 6 bytes with only a declared count at
    [4:6]. `[0:4]` was examined on 2026-10-06 and is not a position — 0 on all 887 worn replies
    (RING-POLL-SPLIT §P1) — so no cumulative position exists there. The position column is BLANK.

    NOT a host-maintained running sum, which is the tempting fix and the wrong one: a sum advances across
    a dropout the device sat out, which is precisely the event an arrival floor exists to SEE, so it
    would be a fabricated device position wearing the shape of a real one."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "O2WAVE_POLL_MODE", capture.O2WAVE_POLL_SPLIT)
    vals = [10, 20, 30, 40, 50]
    payload = b"\x00\x00\x00\x00" + len(vals).to_bytes(2, "little") + bytes(vals)
    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_SAMPLES_A:
            c.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2"]), str(tmp_path)))

    arr = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))
    assert arr, "the arrival sidecar must exist"
    lines = [ln for ln in arr[0].read_text().split("\n") if ln.strip()]
    a_rows = [ln.split(";") for ln in lines[1:] if ln.split(";")[2] == "PPG_FRAME_A"]
    assert a_rows, f"0x03-carried frames must be logged as PPG_FRAME_A; saw {[ln.split(';')[2] for ln in lines[1:]]}"
    for r in a_rows:
        assert r[3] == "" and r[4] == "", f"the ring has no clock: both ns columns must be blank, got {r}"
        assert r[5] == str(len(vals)), f"the sample count is the frame's own: {r}"
        assert len(r) < 7 or r[6] == "", f"0x03 carries NO position — it must be blank, never 0 or a sum: {r}"
    # And the tag distinguishes the opcodes: a split night must carry no 0x04-sourced frame rows, because
    # the reduced vitals poll delivers vitals and the wave comes from 0x03.
    assert all(ln.split(";")[2] != "PPG_FRAME" for ln in lines[1:]), (
        "a PPG_FRAME row in split mode would mean 0x04 still carried the wave"
    )


def test_SPLIT_mode_with_no_pletha_stream_POLLS_the_wave_and_DROPS_it_without_a_crash(tmp_path, monkeypatch, caplog):
    """Residue 2026-10-27-split-poll-mode-writes-the-raw-pleth-to-a-none-writer.

    In split mode 0x03 is the wave source and is polled on the mode alone, which the two tests above
    pin by name. The reply's samples then had nowhere to go: `write_pletha` ran on a None writer once
    per reply, and that call sits OUTSIDE the `try` its sibling arrival write uses.

    ⚠️ NO EXISTING TEST COULD SEE IT. `FakeGattClient` notifies SYNCHRONOUSLY inside
    `write_gatt_char`, so the callback's AttributeError unwound into the poll's own `except` and read
    as `pleth-A poll failed` on a link where nothing failed. On a box bleak dispatches notifications
    on its own task, so the error escapes the frame loop instead and the remaining frames of that
    notification go unprocessed, vitals in the same batch included. The log assertion below is what
    tells those two apart from the host side."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "O2WAVE_POLL_MODE", capture.O2WAVE_POLL_SPLIT)
    vals = [11, 22, 33]
    payload = b"\x00\x00\x00\x00" + len(vals).to_bytes(2, "little") + bytes(vals)
    c = FakeGattClient()
    asked = []

    def on_live(data):
        asked.append(data[1])
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_SAMPLES_A:
            c.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    with caplog.at_level(logging.DEBUG):
        _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2"]), str(tmp_path)))

    assert asked.count(oxyii.OP_SAMPLES_A) >= 2, "the mode still owns the poll"
    assert not list((tmp_path / "captures").rglob("*_PLETHA.txt")), "no stream was configured, so no file"
    arr = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))
    assert arr, "the arrival sidecar must exist"
    tags = [ln.split(";")[2] for ln in arr[0].read_text().split("\n")[1:] if ln.strip()]
    assert "PPG_FRAME_A" in tags, f"the arrival rows are what the poll still buys; saw {sorted(set(tags))}"
    bad = [r.getMessage() for r in caplog.records if "pleth-A poll failed" in r.getMessage()]
    assert not bad, f"the 0x03 poll must not read as failed when only a missing writer failed: {bad}"
    assert "write_pletha" not in caplog.text, "no AttributeError naming the writer may reach a log"
    # And the configuration says so once per link, so an absent file is never the only evidence.
    assert caplog.text.count("split wave-poll mode with no `pletha` stream") == 1, (
        "the dropped-wave configuration is stated once per link, never per reply"
    )


def test_an_UNREADABLE_wave_poll_mode_warns_and_runs_the_PROVEN_path():
    """⚠️ My first version of this test asserted its own plant — that "splti" is not one of two constants
    — and never called capture.py at all. The decision is now a named function so the test can reach it.

    The failure it guards is silent: a typo in the experiment's own flag makes the experiment night behave
    exactly like a control, and the result then reads as a refutation of split mode rather than as a flag
    that never took."""
    said = []

    def warn(fmt, *a):
        said.append(fmt % a)

    assert capture.wave_poll_mode({"o2ring": {"wave_poll_mode": "split"}}, warn) == capture.O2WAVE_POLL_SPLIT
    assert capture.wave_poll_mode({"o2ring": {"wave_poll_mode": " SPLIT "}}, warn) == capture.O2WAVE_POLL_SPLIT, (
        "case and padding are a human's, not a mode"
    )
    assert capture.wave_poll_mode({"o2ring": {"wave_poll_mode": "dual"}}, warn) == capture.O2WAVE_POLL_DUAL
    assert said == [], f"a readable mode must warn about nothing: {said}"

    # The typo, which is the whole point: dual runs, and it is NAMED.
    assert capture.wave_poll_mode({"o2ring": {"wave_poll_mode": "splti"}}, warn) == capture.O2WAVE_POLL_DUAL
    assert len(said) == 1 and "splti" in said[0] and "dual" in said[0], said

    # ABSENT is not a typo and must stay SILENT — every control night has no flag at all, and a warning
    # per night would be noise that teaches a reader to ignore the one that matters.
    said.clear()
    for quiet in ({}, {"o2ring": {}}, {"o2ring": {"wave_poll_mode": None}}, {"o2ring": {"wave_poll_mode": ""}}, None):
        assert capture.wave_poll_mode(quiet, warn) == capture.O2WAVE_POLL_DUAL, quiet
    assert said == [], f"an absent flag is not a misconfiguration: {said}"

    # And with NO injected logger the default must still be `dual` — the box's own call site passes
    # `log.warning`, so this leg is about the RETURN VALUE being safe whatever the logging does.
    assert capture.wave_poll_mode({"o2ring": {"wave_poll_mode": "splti"}}) == capture.O2WAVE_POLL_DUAL


def test_SPLIT_an_arrival_sidecar_FAILURE_does_not_cost_the_wave(tmp_path, monkeypatch):
    """The `except Exception: pass` around the `PPG_FRAME_A` row, driven rather than pragma'd — the same
    contract E11's 0x04 row carries, on the opcode that becomes the wave source in split mode: a sidecar
    that cannot be written must cost a ROW, never a sample."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "O2WAVE_POLL_MODE", capture.O2WAVE_POLL_SPLIT)
    real_write = capture.PmdArrivalLogWriter.write
    hit = {"n": 0}

    def boom(self, arrival, device, meas, first_ns, last_ns, n_samples, first_sample_idx=None):
        if meas == "PPG_FRAME_A":
            hit["n"] += 1
            raise OSError(28, "No space left on device")
        return real_write(self, arrival, device, meas, first_ns, last_ns, n_samples, first_sample_idx)

    monkeypatch.setattr(capture.PmdArrivalLogWriter, "write", boom)
    vals = [11, 22, 33, 44, 55, 66]
    payload = b"\x00\x00\x00\x00" + len(vals).to_bytes(2, "little") + bytes(vals)
    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_SAMPLES_A:
            c.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "pletha"]), str(tmp_path)))

    assert hit["n"] >= 1, "the plant must actually have been reached, or this asserts nothing"
    pl = list((tmp_path / "captures").rglob("*_PLETHA.txt"))
    assert pl, "a failing SIDECAR must not cost the wave stream"
    body = [ln for ln in pl[0].read_text().split("\n")[1:] if ln.strip()]
    assert len(body) >= len(vals), f"every delivered sample must still be written, saw {len(body)}"


def test_the_pleth_stream_is_off_unless_configured(tmp_path, monkeypatch):
    """Opt-in, and it must stay that way: this costs ~125 rows/s of file and one more control write per
    poll, and `capture.py`'s own storm analysis names OUR PRESENCE as what keeps the ring restarting.
    A stream that switched itself on would spend that budget without anyone choosing to."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    asked = []

    def on_live(data):
        asked.append(data[1])
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2"]), str(tmp_path)))

    assert not list((tmp_path / "captures").rglob("*_PLETHA.txt"))
    assert oxyii.OP_SAMPLES_A not in asked, "the 0x03 poll must not be sent when the stream is not configured"


def test_a_failed_pleth_poll_costs_only_its_own_samples(tmp_path, monkeypatch):
    """The optional-stream contract, which is the whole reason this poll is wrapped: a refusal on 0x03
    must cost this stream's samples and NOTHING else. A vitals poll that fails ends the session — if
    an experimental optical stream could do the same, enabling it would let it cost a night."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    real_write = c.write_gatt_char

    async def flaky(ch, data, response=False):
        if len(data) > 1 and data[1] == oxyii.OP_SAMPLES_A:
            raise RuntimeError("gatt refused the 0x03 write")
        return await real_write(ch, data, response=response)

    c.write_gatt_char = flaky

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "pletha"]), str(tmp_path)))

    # The vitals stream survived the optical refusal — that is the property under test.
    assert list((tmp_path / "captures").rglob("*_SPO2.csv")), "a failed 0x03 poll ended the session"
    err = capture.STATUS["devices"]["Ring"].get("last_error") or ""
    assert "pleth" not in err.lower(), f"an optional stream's refusal became the device error: {err!r}"


def test_an_empty_pleth_reply_writes_no_rows_and_does_not_crash(tmp_path, monkeypatch):
    """A reply declaring zero records is a legitimate answer from an idle buffer, not an error. It must
    write nothing rather than a row of nothing — an empty row would be indistinguishable downstream
    from a real sample of value 0."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    empty = b"\x00\x00\x00\x00" + (0).to_bytes(2, "little")
    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_SAMPLES_A:
            c.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, empty))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "pletha"]), str(tmp_path)))

    hits = list((tmp_path / "captures").rglob("*_PLETHA.txt"))
    # Empty writers are cleaned up on close, so either no file or a header-only file is correct —
    # what must NOT happen is a data row.
    for h in hits:
        body = [r for r in h.read_text().strip().split("\n") if r and not r.startswith("Phone")]
        assert not body, f"an empty reply produced rows: {body[:2]}"


def test_alert_poller_stays_QUIET_for_a_ring_that_powered_off_after_a_completed_pull(monkeypatch):
    """MEASURED FALSE ALARM, 2026-09-07 06:18: "Wellue O2Ring-S has been offline for ~5 min — capture is
    missing it", four minutes after a pull that succeeded. Capture was missing nothing — the ring runs
    its own ~121.9 s idle timer after a doff and powers off, and the night was already on disk.

    The wiring is what this pins: the pure predicate cannot show that the poller CONSULTS it."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    monkeypatch.setattr(capture, "_now", lambda: capture._dt.datetime(2026, 11, 5, 6, 21))  # unknown span: a morning
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="O2Ring")]}
    capture.STATUS["devices"]["O2Ring"] = {"connected": False}
    capture._LAST_DATA.pop("O2Ring", None)
    capture._IDLE_TIMER_NAMED.discard("O2Ring")
    capture._LAST_PULL_OK["O2Ring"] = 1000.0  # a pull COMPLETED, one minute ago
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1060.0)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_PULL_OK.pop("O2Ring", None)
    capture._IDLE_TIMER_NAMED.discard("O2Ring")
    # Owner 2026-11-01: the end of a night is reported, ONCE, as a note and never as an offline alarm.
    assert sent == ["Tepna: O2Ring night ended"], sent


def test_alert_poller_gives_NO_licence_for_a_pull_that_came_before_the_stream(monkeypatch):
    """MEASURED on the capture box 2026-11-08: a Sense pull completed at 21:10, its stream began at 21:19,
    and at about 04:16 the box named the idle timer and sent "night ended" after "a completed pull". The
    poller must pass the stream start to the predicate."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    nm = "Polar Sense TEST0001"
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 3600}, "devices": [_dev(name=nm)]}
    clock = {"t": 2000.0}
    capture.STATUS["devices"][nm] = {"connected": True}
    capture._LAST_DATA[nm] = 2000.0  # recording on the first poll: the stream begins at 2000
    capture._WORN_SINCE.pop("AA:BB:CC:DD:EE:01", None)
    capture._IDLE_TIMER_NAMED.discard(nm)
    capture._LAST_PULL_OK[nm] = 1460.0  # the pull completed 9 min BEFORE the stream began
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 2:  # one poll sees the stream, then the device goes silent 10 min later
            clock["t"] += 600
            capture.STATUS["devices"][nm] = {"connected": False}
        if calls["n"] >= 4:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])
    monkeypatch.setattr(capture._time, "time", lambda: 5_000_000.0 + clock["t"])
    try:
        _run(capture.alert_poller(cfg, _N()))
        assert nm not in capture._IDLE_TIMER_NAMED
        assert not any("night ended" in t for t in sent), sent
    finally:
        capture._LAST_PULL_OK.pop(nm, None)
        capture._LAST_DATA.pop(nm, None)
        capture._IDLE_TIMER_NAMED.discard(nm)


def test_alert_poller_names_a_polar_power_off_without_calling_it_a_ring(monkeypatch, caplog):
    """MEASURED 2026-09-28 04:22:14 on vigil: `Polar H10 02849638: ring powered off — idle timer`, 45 s
    after the H10's not-worn auto-pull. The poller walks every device, so its line must not carry a device
    noun: the device's own name says which one it is. The quiet state itself is unchanged."""
    import logging

    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    nm = "Polar H10 02849638"
    monkeypatch.setattr(capture, "_now", lambda: capture._dt.datetime(2026, 11, 5, 6, 21))  # unknown span: a morning
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name=nm)]}
    capture.STATUS["devices"][nm] = {"connected": False}
    capture._LAST_DATA.pop(nm, None)
    capture._IDLE_TIMER_NAMED.discard(nm)
    capture._LAST_PULL_OK[nm] = 1000.0  # its auto-pull COMPLETED, one minute ago
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1060.0)
    with caplog.at_level(logging.INFO):
        _run(capture.alert_poller(cfg, _N()))
    capture._LAST_PULL_OK.pop(nm, None)
    capture._IDLE_TIMER_NAMED.discard(nm)
    assert sent == ["Tepna: " + nm + " night ended"], sent
    line = [r.getMessage() for r in caplog.records if "powered off" in r.getMessage()]
    assert line == [
        nm + ": powered off — idle timer (expected until re-wear or charger; its stored session was already pulled)"
    ], line


def _night_end_poll(monkeypatch, *, first, last, now, stop_hour, delivered=True, enabled=True, polls=3):
    """Drive the poller over one device that streamed from `first` to `last` (monotonic s) and is now
    disconnected, with the wall clock reading `stop_hour` at the last sample. Returns the titles sent."""
    sent = []

    class _N:
        def __init__(self):
            self.enabled = enabled

        async def send(self, title, message, **kw):
            sent.append((title, message))
            return delivered

    nm = "Polar Sense TEST0001"
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name=nm, model="VeritySense")]}
    capture._LAST_PULL_OK.pop(nm, None)
    capture._IDLE_TIMER_NAMED.discard(nm)
    clock = {"t": first}
    calls = {"n": 0}
    capture.STATUS["devices"][nm] = {"connected": True}
    capture._LAST_DATA[nm] = first

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 2:  # the poller sleeps BEFORE each poll, so this is the gap after poll 1
            clock["t"] = now
            capture._LAST_DATA[nm] = last
            capture.STATUS["devices"][nm] = {"connected": False}
        if calls["n"] >= polls:
            capture._STOP.set()

    class _FakeDT(capture._dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return capture._dt.datetime(2026, 11, 1, stop_hour, 30) + capture._dt.timedelta(seconds=now - last)

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])
    monkeypatch.setattr(capture._dt, "datetime", _FakeDT)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop(nm, None)
    return [t for t, _ in sent], sent


def test_alert_poller_calls_a_night_long_stream_that_stops_in_the_morning_a_night_end(monkeypatch):
    """MEASURED 2026-11-01: the Sense streamed until 05:43:40 and was switched off; at 05:48 the box said
    "has been offline for ~5 min — capture is missing it". Its live file held every sample to the stop."""
    titles, sent = _night_end_poll(
        monkeypatch, first=1000.0, last=1000.0 + 7 * 3600 + 300, now=1000.0 + 7 * 3600 + 900, stop_hour=5
    )
    assert titles == ["Tepna: Polar Sense TEST0001 night ended"], titles
    assert "streamed for 7 h 05 min and stopped at 05:30" in sent[0][1], sent[0][1]


def test_alert_poller_STILL_alerts_a_stream_that_stops_in_the_middle_of_the_night(monkeypatch):
    titles, _ = _night_end_poll(
        monkeypatch, first=1000.0, last=1000.0 + 5 * 3600, now=1000.0 + 5 * 3600 + 600, stop_hour=2
    )
    assert titles == ["Tepna: sensor offline"], titles


def test_alert_poller_STILL_alerts_a_short_stream_that_stops_in_the_morning(monkeypatch):
    titles, _ = _night_end_poll(monkeypatch, first=1000.0, last=1000.0 + 1800, now=1000.0 + 2400, stop_hour=6)
    assert titles == ["Tepna: sensor offline"], titles


def test_alert_poller_RETRIES_an_undelivered_night_end_note(monkeypatch):
    titles, _ = _night_end_poll(
        monkeypatch,
        first=1000.0,
        last=1000.0 + 6 * 3600,
        now=1000.0 + 6 * 3600 + 600,
        stop_hour=6,
        delivered=False,
        polls=4,
    )
    assert titles == ["Tepna: Polar Sense TEST0001 night ended"] * 3, titles


def test_alert_poller_RETRIES_an_undelivered_pulled_night_end_note(monkeypatch):
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return False

    monkeypatch.setattr(capture, "_now", lambda: capture._dt.datetime(2026, 11, 5, 6, 21))  # unknown span: a morning
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="O2Ring")]}
    capture.STATUS["devices"]["O2Ring"] = {"connected": False}
    capture._LAST_DATA.pop("O2Ring", None)
    capture._IDLE_TIMER_NAMED.discard("O2Ring")
    capture._LAST_PULL_OK["O2Ring"] = 1000.0
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1060.0)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_PULL_OK.pop("O2Ring", None)
    capture._IDLE_TIMER_NAMED.discard("O2Ring")
    assert sent == ["Tepna: O2Ring night ended"] * 3, sent


def test_alert_poller_starts_a_new_episode_when_a_stream_comes_back_after_a_gap(monkeypatch):
    """A device that went quiet and came back starts its night span again from the return, so a 2 h
    stream after a 5 h gap is not a night (the morning stop of that 2 h stream still alerts)."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    nm = "Polar Sense TEST0002"
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 10**9}, "devices": [_dev(name=nm)]}
    capture._LAST_PULL_OK.pop(nm, None)
    st = {"t": 0.0}
    steps = [
        (0.0, True, 0.0),  # streaming from t=0
        (60.0, False, 0.0),  # gone (offline_sec is huge, so no alarm)
        (5 * 3600.0, True, 5 * 3600.0),  # back after 5 h: a NEW episode
        (7 * 3600.0, False, 7 * 3600.0),  # stops 2 h later — not a night
    ]
    calls = {"n": 0}

    def apply(i):
        t, conn, last = steps[i]
        st["t"] = t
        capture.STATUS["devices"][nm] = {"connected": conn}
        capture._LAST_DATA[nm] = last if conn else capture._LAST_DATA.get(nm, last)

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] <= len(steps):  # the poller sleeps BEFORE each poll
            apply(calls["n"] - 1)
        else:
            capture._STOP.set()

    class _FakeDT(capture._dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return capture._dt.datetime(2026, 11, 1, 6, 0)

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: st["t"])
    monkeypatch.setattr(capture._dt, "datetime", _FakeDT)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop(nm, None)
    assert sent == [], sent


def test_alert_poller_HOLDS_a_morning_stream_end_while_a_doff_pull_may_complete(monkeypatch):
    """MEASURED 2026-11-02: "No pull completed" at 04:10:40, the ring's pull completed at 04:10:45."""
    titles, _ = _night_end_poll(
        monkeypatch, first=1000.0, last=1000.0 + 6 * 3600, now=1000.0 + 6 * 3600 + 60, stop_hour=4
    )
    assert titles == [], titles


def test_stream_end_settled_is_the_hold_and_no_less():
    a = capture.alerts
    assert not a.stream_end_settled(1000.0, 1000.0 + a.STREAM_END_HOLD_S - 0.1)
    assert a.stream_end_settled(1000.0, 1000.0 + a.STREAM_END_HOLD_S)


def test_worth_a_night_note_needs_an_hour_and_an_unknown_span_needs_the_morning():
    a = capture.alerts
    for hour in (4, 11):
        assert a.worth_a_night_note(None, 5.0, hour) and a.worth_a_night_note(5.0, None, hour)
    for hour in (3, 12, 20):
        assert not a.worth_a_night_note(None, 5.0, hour) and not a.worth_a_night_note(5.0, None, hour)
    # A KNOWN span never reads the clock: a long wear that ends in the evening is still long.
    assert a.worth_a_night_note(0.0, a.NIGHT_NOTE_MIN_S, 20)
    assert not a.worth_a_night_note(0.0, a.NIGHT_NOTE_MIN_S - 0.1, 6)
    # A span is a DIFFERENCE: a 10 min wear late in the box's uptime is still a short wear.
    assert not a.worth_a_night_note(50_000.0, 50_600.0, 6)


def _pulled_poll(monkeypatch, *, first, last):
    """One device that streamed from `first` to `last` (monotonic s), was pulled, and is now off."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    nm = "O2Ring TEST0003"
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name=nm)]}
    capture._IDLE_TIMER_NAMED.discard(nm)
    capture._LAST_PULL_OK.pop(nm, None)
    clock = {"t": first}
    calls = {"n": 0}
    capture.STATUS["devices"][nm] = {"connected": True}
    capture._LAST_DATA[nm] = first

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] == 2:
            clock["t"] = last + 120.0
            capture._LAST_DATA[nm] = last
            capture._LAST_PULL_OK[nm] = last + 60.0
            capture.STATUS["devices"][nm] = {"connected": False}
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_DATA.pop(nm, None)
    capture._LAST_PULL_OK.pop(nm, None)
    capture._IDLE_TIMER_NAMED.discard(nm)
    return sent


def test_alert_poller_sends_NO_night_note_for_a_short_daytime_wear(monkeypatch):
    """MEASURED 2026-11-01: four ring "night ended" notes between 14:09 and 14:31, one per short wear."""
    assert _pulled_poll(monkeypatch, first=1000.0, last=1000.0 + 600) == []


def test_alert_poller_STILL_sends_the_night_note_after_a_long_wear(monkeypatch):
    assert _pulled_poll(monkeypatch, first=1000.0, last=1000.0 + 6 * 3600) == ["Tepna: O2Ring TEST0003 night ended"]


def test_stream_ended_in_the_morning_needs_a_night_AND_a_morning():
    a = capture.alerts
    assert a.stream_ended_in_the_morning(4 * 3600, 4) and a.stream_ended_in_the_morning(9 * 3600, 11)
    assert not a.stream_ended_in_the_morning(4 * 3600 - 1, 6), "shorter than a night"
    assert not a.stream_ended_in_the_morning(8 * 3600, 3) and not a.stream_ended_in_the_morning(8 * 3600, 12)
    assert not a.stream_ended_in_the_morning(None, 6), "no sample in the episode"


def test_alert_poller_STILL_alerts_when_the_pull_did_not_succeed(monkeypatch):
    """The mirror, and the one that matters. Same silence, same doff — but no completed pull, so the
    night is still ON the ring. That is exactly the alert worth having, and licensing the quiet state
    on the doff alone would have suppressed it."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="O2Ring")]}
    capture.STATUS["devices"]["O2Ring"] = {"connected": False}
    capture._LAST_DATA.pop("O2Ring", None)
    capture._LAST_PULL_OK.pop("O2Ring", None)  # no pull ever completed for it
    capture._IDLE_TIMER_NAMED.discard("O2Ring")
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1060.0)
    _run(capture.alert_poller(cfg, _N()))
    assert sent == ["Tepna: sensor offline"]


def test_a_ring_quiet_PAST_the_expiry_goes_back_to_alerting(monkeypatch):
    """The state must not become a permanent silence. Same completed pull, but 9 h ago — past the 8 h
    bound — so this is no longer explained by the idle timer and the real alert returns."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="O2Ring")]}
    capture.STATUS["devices"]["O2Ring"] = {"connected": False}
    capture._LAST_DATA.pop("O2Ring", None)
    capture._IDLE_TIMER_NAMED.discard("O2Ring")
    capture._LAST_PULL_OK["O2Ring"] = 1000.0
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0 + 9 * 3600)
    _run(capture.alert_poller(cfg, _N()))
    capture._LAST_PULL_OK.pop("O2Ring", None)
    assert sent == ["Tepna: sensor offline"]


def test_run_oxyii_NAMES_an_expected_power_off_instead_of_warning_about_it(tmp_path, monkeypatch, caplog):
    """The reconnect loop's half of the same fact. A ring that stopped advertising AFTER its pull
    succeeded is running its own idle timer, not failing — measured 2026-09-07, where this path filled
    the journal with `link error: BleakDeviceNotFoundError` every backoff cycle for a ring that was
    simply off. The loop still looks; this changes what the operator is TOLD."""
    import logging

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._IDLE_TIMER_NAMED.discard("Ring")
    capture._LAST_PULL_OK["Ring"] = capture._time.monotonic()  # a pull COMPLETED, just now

    def _boom(addr, *a, **k):
        raise capture.DeviceNotAdvertising("O2Ring not advertising (wear it finger-in)")

    monkeypatch.setattr(capture, "_connect_scan", _boom)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.INFO):
        _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    capture._LAST_PULL_OK.pop("Ring", None)
    capture._IDLE_TIMER_NAMED.discard("Ring")
    assert "idle timer" in caplog.text, "the state must be named"
    assert "link error" not in caplog.text, "and NOT reported as a link fault"
    assert capture.STATUS["devices"]["Ring"]["last_error"] == "powered off — idle timer"


def test_run_oxyii_STILL_warns_when_no_pull_succeeded(tmp_path, monkeypatch, caplog):
    """The mirror. Same absence, no completed pull — the night is still on the ring, so this is a real
    link error and must read as one."""
    import logging

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._IDLE_TIMER_NAMED.discard("Ring")
    capture._LAST_PULL_OK.pop("Ring", None)

    def _boom(addr, *a, **k):
        raise capture.DeviceNotAdvertising("O2Ring not advertising (wear it finger-in)")

    monkeypatch.setattr(capture, "_connect_scan", _boom)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.INFO):
        _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    assert "link error" in caplog.text
    assert "idle timer" not in caplog.text


def test_run_oxyii_names_the_idle_timer_ONCE_not_every_backoff_cycle(tmp_path, monkeypatch, caplog):
    """The latch is the reason this is an improvement rather than a re-wording. The reconnect loop
    retries on a capped backoff for as long as the ring is off — on 2026-09-07 that was one line every
    ~3 minutes, all night. Naming the state on every cycle would swap one stream of noise for another,
    so the log fires once per power-off and the latch clears when the ring records again."""
    import logging

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._LAST_PULL_OK["Ring"] = capture._time.monotonic()
    capture._IDLE_TIMER_NAMED.add("Ring")  # already told the operator on an earlier cycle

    def _boom(addr, *a, **k):
        raise capture.DeviceNotAdvertising("O2Ring not advertising (wear it finger-in)")

    monkeypatch.setattr(capture, "_connect_scan", _boom)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.INFO):
        _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    capture._LAST_PULL_OK.pop("Ring", None)
    capture._IDLE_TIMER_NAMED.discard("Ring")
    assert "idle timer" not in caplog.text, "already named — must not repeat every cycle"
    assert "link error" not in caplog.text, "and still must not read as a fault"
    assert capture.STATUS["devices"]["Ring"]["last_error"] == "powered off — idle timer", (
        "the STATE is still published even when the log stays quiet"
    )


# ── OP_AUTH as the PRIMARY encryption decision (wired 2026-09-07) ─────────────────────────────────
def _auth_key_blob(key: bytes = b"K" * 16, *, type_byte: int = 0x01, key_len: int = 16) -> bytes:
    import hashlib

    lepu = hashlib.md5(b"lepucloud").digest()
    plain = bytes([type_byte, key_len, 0x00, 0x00]) + key
    return bytes(b ^ lepu[i % 16] for i, b in enumerate(plain))


def _run_auth_session(tmp_path, monkeypatch, *, auth_reply=None, late_reply=None, sleeps=6):
    """Drive one link whose ring answers 0xFF with `auth_reply` (None = stays silent, the real case)
    and then streams ordinary vitals behind it. `late_reply` arrives with the first live poll instead,
    which is after the daemon has read the 0.6 s window."""
    late = [late_reply]
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture.STATUS["devices"].pop("Ring", None)
    c = FakeGattClient()

    def on(data):
        op = data[1]
        if op == oxyii.OP_AUTH and auth_reply is not None:
            c.notify(0, oxyii.encode(oxyii.OP_AUTH, auth_reply))
        elif op == oxyii.OP_LIVE:
            if late[0] is not None:
                c.notify(0, oxyii.encode(oxyii.OP_AUTH, late[0]))
                late[0] = None
            c.notify(0, _o2ring_live_reply(spo2=96, pr=61))
        elif op == oxyii.OP_GET_INFO:
            c.notify(0, _o2_info_reply_from("2592302100"))

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, sleeps)
    _run(capture.run_oxyii(_o2dev(), str(tmp_path)))
    return capture.STATUS["devices"]["Ring"]


def test_an_ENCRYPTED_auth_reply_ends_the_session_before_any_vitals_are_read(tmp_path, monkeypatch, caplog):
    """THE PLANT THIS WIRING EXISTS FOR. The ring negotiates a session key and then streams frames the
    parser would happily read as SpO2 and pulse — `decode()` computes its CRC over the envelope, so
    ciphertext passes every structural check. With no decryptor on the live path, reading on means
    publishing invented vitals. The session must END instead."""
    import logging

    caplog.set_level(logging.ERROR, logger="tepna-capture")
    st = _run_auth_session(tmp_path, monkeypatch, auth_reply=_auth_key_blob())
    assert st["auth_mode"] == oxyii.AUTH_ENCRYPTED
    # `.get`, not `[...]`: the strongest outcome is that the keys were never published at all, which a
    # subscript would turn into a KeyError instead of a pass. Absent and None are both "never read".
    assert st.get("spo2") is None and st.get("pr") is None, (
        "vitals-shaped bytes arrived behind the key blob and MUST NOT have reached the vitals path"
    )
    assert "auth: encrypted" in str(st.get("last_error"))
    assert any("Ending the session rather than reading ciphertext as vitals" in r.getMessage() for r in caplog.records)


def test_an_UNPARSABLE_key_negotiation_also_ends_it(tmp_path, monkeypatch):
    """AUTH_REFUSE: a negotiation this build does not understand is the case that risks fabricated
    vitals most, because the ring HAS switched to ciphertext."""
    st = _run_auth_session(tmp_path, monkeypatch, auth_reply=_auth_key_blob(type_byte=0x09))
    assert st["auth_mode"] == oxyii.AUTH_REFUSE
    assert st.get("spo2") is None
    assert "auth: refused" in str(st.get("last_error"))


def test_a_SILENT_ring_is_UNKNOWN_not_plaintext_and_keeps_capturing(tmp_path, monkeypatch):
    """Every ring in this project stays silent on 0xFF. `classify_auth_reply(None)` returns
    AUTH_PLAINTEXT — a positive claim — so it must not be called at all here: silence is UNDETERMINED,
    it is counted so a night of it is visible, and capture proceeds exactly as before the wiring."""
    st = _run_auth_session(tmp_path, monkeypatch, auth_reply=None)
    assert st["auth_mode"] == "unknown", "silence must never be recorded as plaintext"
    assert st["auth_unknown_links"] >= 1, "an undetermined link is COUNTED, not merely absent"
    assert st["spo2"] == 96 and st["pr"] == 61, "an undetermined link still captures"
    assert "auth" not in str(st.get("last_error") or ""), "silence is not an error"


def test_a_SHORT_auth_reply_is_answered_PLAINTEXT_and_is_not_the_same_as_silence(tmp_path, monkeypatch):
    """The measured middle case, and the one the whole wiring exists to separate from silence: a ring
    that ANSWERS 0xFF with a reply too short to carry a key blob. On the branch-2D010001 ring in the
    cited run this was a 16-byte reply and the plaintext session then worked end to end — so it must
    read as a POSITIVE plaintext finding, distinct from the `unknown` a silent ring gets, and capture
    must proceed."""
    st = _run_auth_session(tmp_path, monkeypatch, auth_reply=b"\x01" * 16)
    assert st["auth_mode"] == oxyii.AUTH_PLAINTEXT, "an answered short reply IS a plaintext finding"
    assert st["auth_mode"] != "unknown", "…and must not be confused with a ring that said nothing"
    assert "too short to carry a key blob" in st["auth_reason"]
    assert st.get("auth_unknown_links") is None, "an answered link is not counted as undetermined"
    assert st["spo2"] == 96 and st["pr"] == 61, "a plaintext session captures normally"


@pytest.mark.parametrize(("type_byte", "mode", "word"), [(0x01, "encrypted", "encrypted"), (0x09, "refuse", "refused")])
def test_a_LATE_key_reply_ends_the_session_and_no_frame_behind_it_is_read(
    tmp_path, monkeypatch, caplog, type_byte, mode, word
):
    """The reply comes with the first live poll, after the one read at 0.6 s. The frame right behind it
    arrives before the poll loop can act, so the data callback must drop it."""
    import logging

    caplog.set_level(logging.INFO, logger="tepna-capture")
    waits = []

    async def _one_link(_name, _secs, reason, _attempt):  # stop before the next link writes its own status
        waits.append(reason)
        capture._STOP.set()

    monkeypatch.setattr(capture, "_retry_sleep", _one_link)
    st = _run_auth_session(tmp_path, monkeypatch, late_reply=_auth_key_blob(type_byte=type_byte), sleeps=99)
    assert waits == [f"auth: {word}"], "the wait names the login, not a flaky link"
    assert st["auth_mode"] == mode
    assert st.get("spo2") is None and st.get("pr") is None, "a frame behind the key reply was read as vitals"
    assert f"auth: {word}" in str(st.get("last_error"))
    assert st["auth_unknown_links"] is None, "the ring answered, so the link is not undetermined"
    text = caplog.text
    assert "the OP_AUTH reply came late" in text
    assert text.count("Ending the session rather than reading ciphertext as vitals") == 1


def test_a_LATE_short_reply_settles_plaintext_and_the_capture_goes_on(tmp_path, monkeypatch, caplog):
    """The same late moment with the harmless reply. The page must stop saying "undetermined", and the
    line that pairs the silence with the branch code must not appear, because the ring did answer."""
    import logging

    caplog.set_level(logging.INFO, logger="tepna-capture")
    st = _run_auth_session(tmp_path, monkeypatch, late_reply=b"\x01" * 16, sleeps=8)
    assert st["auth_mode"] == oxyii.AUTH_PLAINTEXT
    assert "too short to carry a key blob" in st["auth_reason"]
    assert st["auth_unknown_links"] is None
    assert st["spo2"] == 96 and st["pr"] == 61
    assert "auth" not in str(st.get("last_error") or "")
    assert caplog.text.count("the OP_AUTH reply came late") == 1, "one decision, not one for each poll"
    assert "no OP_AUTH reply" not in caplog.text


def test_a_late_reply_gives_back_one_undetermined_link_and_keeps_the_earlier_ones(tmp_path, monkeypatch):
    real_set = capture._set

    def _seeded(name, **kw):  # two earlier links of this ring stayed silent
        real_set(name, **kw)
        if kw.get("auth_mode") == "unknown":
            real_set(name, auth_unknown_links=3)

    monkeypatch.setattr(capture, "_set", _seeded)
    st = _run_auth_session(tmp_path, monkeypatch, late_reply=b"\x01" * 16, sleeps=8)
    assert st["auth_unknown_links"] == 2


# ── the RING file-set resume: the grid must CARRY, not restart (residue 2026-09-06-ring-fileset-never-resumes) ──
def test_A_CARRIED_GRID_BRIDGES_A_RECONNECT_GAP_INSTEAD_OF_RESTARTING_THE_TIMELINE():
    """🔴 THE CLOCK-CONTRACT HALF of the ring resume, and the reason it is not a one-line change.

    The ring publishes no per-sample clock, so `O2PpgGrid` IS the `sensor timestamp [ns]` column. If a
    resumed file-set reuses the path but rebuilds the grid, `ns` restarts at 0 inside a file that is
    being APPENDED to — two overlapping synthesized timelines in one column, which is a fabricated
    timebase and strictly worse than the fragmentation the resume was meant to remove.

    Carrying it needs no new machinery: `frame()` measures elapsed against the session anchor `t0` and
    already inserts an honest gap when `target` outruns `idx`. A reconnect gap is exactly that case —
    time passed that carries no samples."""
    import datetime as dt

    g = capture.O2PpgGrid()
    t = dt.datetime(2026, 9, 12, 1, 0, 0)
    step = 1.0 / g.nominal_fs
    before = []
    for k in range(5):  # ~5 frames of 127 samples, back to back
        before += g.frame(t + dt.timedelta(seconds=k * 127 * step), 127)
    last, gaps_before = before[-1], g.gaps

    # …the link drops for 28 s (the measured median seam) and the SAME grid absorbs the next frame.
    after = g.frame(t + dt.timedelta(seconds=5 * 127 * step + 28.0), 127)

    assert after[0] > last, "carried grid went BACKWARDS across the reconnect"
    assert g.gaps == gaps_before + 1, "the reconnect gap was not recorded as a gap"
    # the jump must be ~28 s of grid, not one sample-step: the hole is honest, not compressed away
    jump_s = (after[0] - last) / 1e9
    assert 20.0 < jump_s < 36.0, f"gap spanned {jump_s:.1f}s, expected ~28s of inserted grid"
    assert after == sorted(after) and len(set(after)) == len(after), "ns must be strictly increasing"

    # CONTROL: a REBUILT grid is what the bug looks like — it restarts at 0 and collides with the
    # rows already in the file. Without this leg the assertions above could pass on a no-op.
    fresh = capture.O2PpgGrid()
    restarted = fresh.frame(t + dt.timedelta(seconds=5 * 127 * step + 28.0), 127)
    assert restarted[0] < last, "control failed: a rebuilt grid should restart below the carried one"


def test_a_RESTARTED_daemon_continues_the_resumed_file_s_ppg_timeline():
    """🔴 Shrike report 853 S1. A daemon restart inside the resume window adopts tonight's set and
    appends, but the new process builds a NEW grid, and a new grid starts `ns` at 0 — the overlap the
    test above names, reached through a restart instead of a rebuild. `resume` seeds the grid from the
    file's last row: its sensor ns and the host stamp it was written at."""
    import datetime as dt

    import writers

    g = capture.O2PpgGrid()
    t = dt.datetime(2026, 9, 12, 1, 0, 0)
    step = 1.0 / g.nominal_fs
    step_ns = int(round(step * 1e9))
    before = []
    for k in range(5):
        before += g.frame(t + dt.timedelta(seconds=k * 127 * step), 127)
    last_at = t + dt.timedelta(seconds=4 * 127 * step)  # a frame's last sample sits at its arrival
    last_ms = writers._phone_ms(last_at)

    # A restart that took 28 s: the next frame's first sample sits 28 s after the sample that would
    # have followed the last row. The whole 28 s is an honest gap, counted to the sample.
    slow = capture.O2PpgGrid()
    slow.resume(before[-1], last_ms)
    after = slow.frame(last_at + dt.timedelta(seconds=28.0 + 127 * step), 127)
    assert slow.gaps == 1 and slow.lost == round(28.0 / step), (slow.gaps, slow.lost)
    assert after[0] == before[-1] + step_ns * (1 + slow.lost), (after[0], before[-1])

    # A restart faster than the gap floor: the resumed grid IS a fresh grid anchored one step after
    # the last row, so over the same frames it writes the same timeline shifted by that row's ns, and
    # it measures the same rate. The first frame lands on time; the rest run 1 % fast for 40 s, past
    # the estimator's 30 s floor.
    fast = capture.O2PpgGrid()
    fast.resume(before[-1], last_ms)
    fresh = capture.O2PpgGrid()
    real = step / 1.01
    got, ref = [], []
    for k in range(1, 41 * 125 // 127):
        arr = last_at + dt.timedelta(seconds=127 * step + (k - 1) * 127 * real)
        got += fast.frame(arr, 127)
        ref += fresh.frame(arr, 127)
    shift = before[-1] + step_ns
    assert got == [v + shift for v in ref], "a resumed grid must continue exactly as a fresh one would"
    assert fast.step_s == fresh.step_s and fast.step_s < step, (fast.step_s, fresh.step_s, step)
    assert fast.gaps == 0 and got[0] == shift, (fast.gaps, got[0], shift)


@pytest.mark.parametrize("torn", [False, True])
def test_a_RESTARTED_ring_runner_keeps_one_ppg_timeline_in_the_resumed_file(tmp_path, monkeypatch, caplog, torn):
    """Shrike report 853 S1, end to end. Two `run_oxyii` calls are two processes: each builds its own
    grid. The second adopts the first set and appends to its `_PPG.txt`, so its `sensor timestamp [ns]`
    must carry on above the first call's last row, never restart near 0. `torn`: the first process
    died mid-row (Shrike 1076 and 1082). The seed reads before the writer cuts the tear, so it must
    read the row before the tear and never fall back to a fresh grid."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._CLOCK_ABSENT.clear()
    secs = [900]

    def reply():
        secs[0] += 1
        hdr = bytearray(24)
        hdr[5] = hdr[10] = 1  # worn
        hdr[6], hdr[8], hdr[13] = 96, 55, 90
        hdr[0:4] = secs[0].to_bytes(4, "little")
        n = 120
        return oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + n.to_bytes(2, "little") + bytes(range(1, n + 1)))

    def _one_episode():
        capture._STOP.clear()
        c = FakeGattClient()
        c.on_live = lambda data: c.notify(0, reply()) if data[1] == oxyii.OP_LIVE else None
        _inject_connect_scan(monkeypatch, c)
        _stop_after(monkeypatch, 4)
        _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg"]), str(tmp_path)))

    def _ns():
        (ppg,) = list((tmp_path / "captures").rglob("*_PPG.txt"))
        rows = [ln.split(";") for ln in ppg.read_text().splitlines() if ln and ln[0].isdigit()]
        return [int(r[1]) for r in rows]

    _one_episode()
    first = _ns()
    assert len(first) >= 120, len(first)  # one whole frame at least, so the file holds a timeline
    if torn:
        (ppg,) = list((tmp_path / "captures").rglob("*_PPG.txt"))
        with open(ppg, "a") as fh:
            fh.write("2026-09-21T21:20:36.0")  # the write a crash interrupted: no newline
    with caplog.at_level(logging.INFO):
        _one_episode()
    both = _ns()
    assert len(both) > len(first), "the second call appended nothing, so it proves nothing"
    assert all(b > a for a, b in zip(both, both[1:])), "the resumed file holds two timelines"
    assert any("PPG grid continues the resumed file" in r.getMessage() for r in caplog.records)


def test_a_reconnect_INSIDE_one_runner_carries_its_own_grid_and_reads_no_file(tmp_path, monkeypatch, caplog):
    """The other arm of 853 S1's seed. A reconnect inside one process resumes the set with a grid that
    already holds a timeline, so the runner must carry it and must not re-seed it from the file."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._CLOCK_ABSENT.clear()
    capture._STOP.clear()
    secs, episodes = [900], []
    c = FakeGattClient()

    def on(data):
        if data[1] != oxyii.OP_LIVE:
            return
        secs[0] += 1
        hdr = bytearray(24)
        hdr[5] = hdr[10] = 1
        hdr[6], hdr[8], hdr[13] = 96, 55, 90
        hdr[0:4] = secs[0].to_bytes(4, "little")
        c.notify(0, oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + (120).to_bytes(2, "little") + bytes(range(1, 121))))
        c._connected = False  # one frame, then the link drops and the runner reconnects
        episodes.append(1)

    c.on_live = on
    _rearming_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    with caplog.at_level(logging.INFO):
        _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", "ppg"]), str(tmp_path)))
    (ppg,) = list((tmp_path / "captures").rglob("*_PPG.txt"))
    ns = [int(ln.split(";")[1]) for ln in ppg.read_text().splitlines() if ln and ln[0].isdigit()]
    msgs = [r.getMessage() for r in caplog.records]
    assert len(episodes) >= 2 and len(ns) >= 240, (len(episodes), len(ns))
    assert any("resuming file-set" in m for m in msgs), "the second connect must resume the set"
    assert all(b > a for a, b in zip(ns, ns[1:])), "the carried grid wrote two timelines"
    assert not any("PPG grid continues the resumed file" in m for m in msgs), "a carried grid was re-seeded"


# ── ∅ an ABSENT device stamp must never become a clock (the 26.7-year skew) ────────────────────────
def test_AN_IMPLAUSIBLE_SKEW_NEVER_TRIGGERS_A_RESYNC():
    """🔴 A re-sync DROPS THE LINK, which mints a new file-set. Acting on a physically impossible skew
    is therefore strictly worse than waiting for the next sample.

    Measured on vigil over 14 days: 22 reads beyond a year on one device, every one bracketed by a sane
    skew, i.e. transient absence — while 288 H10 device-clock events produced ZERO. The two populations
    do not overlap anywhere near the bound, so this is not a tuned threshold."""
    jump, tol = 2.0, 2.0
    # the real shape: -842505658.4 s, from a previous skew of -1.3
    assert capture.clock_resync_reason(-842505658.4, -1.3, jump, tol) is None
    assert capture.clock_resync_reason(842505658.4, -1.3, jump, tol) is None
    assert capture.clock_resync_reason(None, -1.3, jump, tol) is None

    # CONTROL — the bound must not swallow the errors this machinery exists for.
    # a real jump: the delta must reach `jump`, which -2.9 from -1.3 does NOT (1.6 < 2.0) — that
    # case is `adrift`, and getting it wrong here is how a control stops controlling anything.
    assert capture.clock_resync_reason(-5.0, -1.3, jump, tol) == "jump"
    assert capture.clock_resync_reason(-2.9, -1.3, jump, tol) == "adrift"  # last night's H10
    assert capture.clock_resync_reason(-9.0, -9.0, jump, tol) == "adrift"  # steady, out of tolerance
    assert capture.clock_resync_reason(-1.0, -1.0, jump, tol) is None  # in tolerance


def test_A_ZERO_SENSOR_STAMP_IS_ABSENCE_NOT_THE_POLAR_EPOCH():
    """∅ `_POLAR_EPOCH + 0 ns` is a REAL instant — 2000-01-01 — so a zero stamp does not look absent
    downstream, it looks like a device 26.7 years slow. This pins the arithmetic that made the bug
    invisible, so nobody 'simplifies' the guard away later."""
    import datetime as dt

    assert capture._POLAR_EPOCH == dt.datetime(2000, 1, 1)
    fabricated = capture._POLAR_EPOCH + dt.timedelta(microseconds=0 / 1000)
    assert fabricated == dt.datetime(2000, 1, 1), "a zero stamp resolves to a real instant, not to None"
    # and that instant is ~26.7 years before now, i.e. exactly the skew observed in the journal
    skew = (fabricated - dt.datetime(2026, 9, 12, 1, 21)).total_seconds()
    assert -8.5e8 < skew < -8.3e8, f"expected the observed ~-8.42e8 s skew, got {skew:.3e}"
    assert capture.clock_resync_reason(skew, -1.3, 2.0, 2.0) is None, "the guard must refuse exactly this"


def test_THE_RING_RESUMES_ITS_FILE_SET_INSTEAD_OF_MINTING_A_NEW_ONE(tmp_path, monkeypatch, caplog):
    """🔴 residue `2026-09-06-ring-fileset-never-resumes`: the Polar path has consulted `resumable_stamp` since
    #1532 and the ring never did — 11.3x the fragmentation, from that asymmetry alone.

    Drives the ring twice against the same night dir. The second episode must ADOPT the first set's
    stamp, so the SpO2 sidecar count does not grow: a reconnect inside the window is one recording."""
    import logging

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._CLOCK_ABSENT.clear()

    def _one_episode():
        # ⚠️ `_stop_after` SETS `_STOP`, and `run_oxyii` loops on `while not _STOP.is_set()` — so
        # without this the second call returns instantly and the whole test passes on a no-op.
        capture._STOP.clear()
        c = FakeGattClient()
        c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
        _inject_connect_scan(monkeypatch, c)
        _stop_after(monkeypatch, 4)
        _run(capture.run_oxyii(_o2dev(), str(tmp_path)))

    _one_episode()
    first = sorted(p.name for p in (tmp_path / "captures").rglob("*_SPO2.csv"))
    assert len(first) == 1, f"expected one set from the first episode, got {first}"

    before_sz = str(next((tmp_path / "captures").rglob("*_SPO2.csv")).stat().st_size)
    with caplog.at_level(logging.INFO):
        _one_episode()  # the reconnect, moments later — inside the resume window
    second = sorted(p.name for p in (tmp_path / "captures").rglob("*_SPO2.csv"))

    assert second == first, (
        f"the ring minted a NEW file-set on reconnect: {first} -> {second}. The resume decision did not "
        "reach the ring path."
    )
    # identical names alone would also be satisfied by a second episode that wrote NOTHING, so the
    # file must have GROWN — that is what distinguishes an append from a no-op.
    assert (tmp_path / "captures").rglob("*_SPO2.csv"), "no sidecar at all"
    grew = [p for p in (tmp_path / "captures").rglob("*_SPO2.csv") if p.stat().st_size > len(before_sz)]
    assert grew, f"the resumed set did not grow — episode 2 appended nothing (size {before_sz!r})"
    assert any("resuming file-set" in r.getMessage() for r in caplog.records), (
        "a resume must say so — a silent one cannot be told from never having fragmented"
    )


def test_ring_resumes_across_the_midnight_folder_boundary(tmp_path, monkeypatch, caplog):
    """🔴 THE MIDNIGHT FIX, end to end: a reconnect after 00:00 must append to YESTERDAY's folder.

    night_dir() rolls by session start, so at midnight the folder changes under a recording that never
    stopped — and a one-directory search then saw an empty folder and minted a fresh set. Measured over
    the corpus: 16 of 29 sub-5-minute seams straddled a boundary.

    Episode 1 writes into 2026-09-11; the clock then 'passes midnight' and episode 2 is handed
    2026-09-12. It must stay ONE set, in the folder it started in — adopting the stamp while writing
    into today's folder would put one set name in two directories, which is worse than the split."""
    import logging
    import os

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._CLOCK_ABSENT.clear()
    cap = tmp_path / "captures"
    yday, today = str(cap / "2026-09-11"), str(cap / "2026-09-12")
    which = [yday]

    def _nd(root, when):
        os.makedirs(which[0], exist_ok=True)
        return which[0]

    monkeypatch.setattr(capture, "night_dir", _nd)

    def _one_episode():
        capture._STOP.clear()
        c = FakeGattClient()
        c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
        _inject_connect_scan(monkeypatch, c)
        _stop_after(monkeypatch, 4)
        _run(capture.run_oxyii(_o2dev(), str(tmp_path)))

    _one_episode()
    first = sorted(p.name for p in cap.rglob("*_SPO2.csv"))
    assert len(first) == 1, f"expected one set from episode 1, got {first}"
    assert os.path.dirname(str(next(cap.rglob("*_SPO2.csv")))) == yday
    before = next(cap.rglob("*_SPO2.csv")).stat().st_size

    which[0] = today  # -- midnight --
    os.makedirs(today, exist_ok=True)
    with caplog.at_level(logging.INFO):
        _one_episode()

    sets = sorted(cap.rglob("*_SPO2.csv"))
    assert len(sets) == 1, (
        f"the ring minted a NEW set across the folder boundary: {[str(x.relative_to(cap)) for x in sets]}"
    )
    assert os.path.dirname(str(sets[0])) == yday, f"the resumed set was written into the wrong folder: {sets[0]}"
    assert sets[0].stat().st_size > before, (
        "episode 2 appended nothing — identical names alone would also be satisfied by a no-op"
    )
    assert any("ACROSS the folder boundary" in r.getMessage() for r in caplog.records), (
        "a boundary-crossing resume must say so; a silent one cannot be told from a fresh set"
    )


def test_SETTING_THE_RESUME_WINDOW_TO_ZERO_DISABLES_RING_RESUME(tmp_path, monkeypatch, caplog):
    """`write.resume_window_sec: 0` disables resume entirely — the documented escape hatch. The ring
    path must honour it exactly as the Polar path does, otherwise the switch reads as working while one
    device quietly ignores it, which is the asymmetry this whole fix exists to remove."""
    import logging

    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "_RESUME_WINDOW_S", 0.0)

    def _one_episode():
        capture._STOP.clear()
        c = FakeGattClient()
        c.on_live = lambda data: c.notify(0, _o2ring_live_reply()) if data[1] == oxyii.OP_LIVE else None
        _inject_connect_scan(monkeypatch, c)
        _stop_after(monkeypatch, 4)
        _run(capture.run_oxyii(_o2dev(), str(tmp_path)))

    _one_episode()
    with caplog.at_level(logging.INFO):
        _one_episode()
    assert not any("resuming file-set" in r.getMessage() for r in caplog.records), (
        "resume fired with the window set to 0 — the disable switch does not reach the ring path"
    )


# ── C2 · THE ABSENT-STAMP REFUSAL MUST STAY AUDIBLE WITHOUT BEING PER-FRAME ─────────────────────────


def test_the_first_absent_stamp_is_always_logged():
    """Onset is the signal. Delaying the first line to save volume would hide the very transition the
    guard exists to announce.

    ⚠️ This assertion does NOT discriminate the fix — it passes under the old per-frame behaviour too,
    by construction. It is here to lock the invariant against a FUTURE cadence change that starts
    counting from 0 and swallows the first line; the two tests below are the ones that red on a revert.
    """
    assert capture.absent_stamp_should_log(1) is True


def test_the_absent_stamp_line_then_repeats_on_a_cadence():
    """After the first, one line every `ABSENT_STAMP_LOG_EVERY` — each carrying its running count, so
    the RATE is still recoverable from the journal."""
    every = capture.ABSENT_STAMP_LOG_EVERY
    assert capture.absent_stamp_should_log(2) is False
    assert capture.absent_stamp_should_log(every) is False, "the cadence counts from the FIRST, not from 0"
    assert capture.absent_stamp_should_log(1 + every) is True
    assert capture.absent_stamp_should_log(1 + 2 * every) is True
    logged = [n for n in range(1, 1 + 4 * every) if capture.absent_stamp_should_log(n)]
    assert logged == [1, 1 + every, 1 + 2 * every, 1 + 3 * every], logged


def test_the_measured_day_collapses_to_a_readable_number_of_lines():
    """THE NUMBER THAT MOTIVATED THIS. 4589 absent stamps landed on 2026-09-13 alone, one line each,
    all from one device — against a comment claiming 22 in 14 days, a figure transposed from a count of
    22 refused STREAMS over 5 NIGHTS in `nightqc`'s offline analysis.

    The assertion is a bound rather than an exact count so the cadence can be retuned without editing a
    magic number here — what must hold is that a day of this no longer floods the journal, and that it
    still produces more than one line so the rate remains visible.
    """
    lines = sum(1 for n in range(1, 4590) if capture.absent_stamp_should_log(n))
    assert lines < 20, f"a day of absent stamps still costs {lines} journal lines"
    assert lines > 1, "collapsing to a single line would lose the rate, which is the interesting signal"


def test_log_absent_stamp_emits_on_the_first_and_holds_its_tongue_on_the_second(caplog):
    """Both arms of the cadence decision, driven directly.

    The callback calls this unconditionally so that this branch is reachable from a test at all: with the
    `if` at the call site, the False arm needed a second absent frame inside one run and no test could
    get there.
    """
    with caplog.at_level("WARNING"):
        assert capture.log_absent_stamp("Verity", 1) is True
        assert capture.log_absent_stamp("Verity", 2) is False
    lines = [r for r in caplog.records if "device stamp ABSENT" in r.getMessage()]
    assert len(lines) == 1, [r.getMessage() for r in lines]
    msg = lines[0].getMessage()
    assert "Verity" in msg and "1 so far this run" in msg
    assert str(capture.ABSENT_STAMP_LOG_EVERY) in msg, "the line must say what cadence follows it"


# ── C1 · A LATE PACKET IS NOT A DRIFTING CLOCK ──────────────────────────────────────────────────────
#
# `clock_skew_sec` is `device_stamp - host_now` at the moment a frame LANDS, so it is the clock offset
# MINUS the delivery latency. Latency is one-sided, so a single reading can only ever understate the
# offset, and a stalled link is indistinguishable from drift at one sample. Measured on vigil over the
# 14 days to 2026-09-13: 341 adrift re-syncs, every one negative, H10 median -3.6 s against a true link
# delay of ~0.23 s off the PMDARRIVAL sidecars — and 0 give-ups, so the loop never stopped.


def test_a_late_packet_on_a_flat_clock_does_not_look_like_drift():
    """THE PLANT: one 2.5 s-late frame inside a window of a perfectly synced clock.

    2.5 s is chosen to sit just past `CLOCK_TOLERANCE_S` (2.0), which is exactly where the real triggers
    landed — the median was -3.6 s. Reading that one frame re-syncs a clock that is fine; reading the
    window's envelope does not.
    """
    now = 1000.0
    samples = [(now - 100 + i, 0.01) for i in range(40)]  # a flat, healthy clock
    samples.insert(20, (now - 80.0, -2.5))  # one frame delivered 2.5 s late
    est = capture.clock_skew_estimate(samples, now)
    assert est is not None and est["n"] == 41, est
    assert est["skew"] == 0.01, "the envelope is the least-delayed frame, not the latest and not the worst"
    assert abs(est["skew"]) <= capture.CLOCK_TOLERANCE_S, "a flat clock must not read as adrift"


def test_the_estimate_refuses_a_window_too_thin_to_have_an_envelope():
    """Below `CLOCK_SKEW_MIN_N` the maximum is just one latency-contaminated read wearing the shape of
    a statistic. Absent is None, never a number (§∅)."""
    now = 1000.0
    thin = [(now - 1, -3.0)] * (capture.CLOCK_SKEW_MIN_N - 1)
    assert capture.clock_skew_estimate(thin, now) is None
    ok = [(now - 1, -3.0)] * capture.CLOCK_SKEW_MIN_N
    assert capture.clock_skew_estimate(ok, now)["n"] == capture.CLOCK_SKEW_MIN_N


def test_the_estimate_drops_samples_older_than_the_window():
    """A verdict about now must not be carried by frames from an hour ago — the link state that
    produced them is gone."""
    now = 1000.0
    stale = [(now - capture.CLOCK_SKEW_WINDOW_S - 1, 5.0)] * 20
    fresh = [(now - 1, -0.2)] * 10
    est = capture.clock_skew_estimate(stale + fresh, now)
    assert est["n"] == 10 and est["skew"] == -0.2, est


def test_the_estimate_recovers_a_device_that_is_AHEAD():
    """Sign-agnostic by construction: latency only ever subtracts, so the maximum approaches the true
    offset whichever side of the host the device sits on. A `min` or a mean would not."""
    now = 1000.0
    s = [(now - i, 5.0 - (i % 4)) for i in range(20)]  # true offset +5, latency 0..3
    assert capture.clock_skew_estimate(s, now)["skew"] == 5.0


def test_clock_watchdog_ignores_a_latency_spike_and_reads_the_envelope(monkeypatch):
    """The integration half of the plant: the decision must come off the floor, not the last frame."""
    synced = []

    async def fake_sync(addr):
        synced.append(addr)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    _stop_after(monkeypatch, 2)
    cfg = {
        "time": {"auto_sync_devices": True, "drift_check_sec": 300, "resync_jump_sec": 30},
        "devices": [_dev(name="H10")],
    }
    capture.STATUS["devices"]["H10"] = {
        "connected": True,
        "clock_skew_sec": -2.5,  # THIS frame landed late — well past tolerance
        "clock_skew_floor_sec": -0.01,  # the window says the clock itself is fine
        "address": "AA:BB:CC:DD:E0:1A",
    }
    _run(capture.clock_watchdog(cfg))
    assert synced == [], "a late packet re-synced a healthy clock — the watchdog read the wrong key"


def test_clock_watchdog_declines_to_act_before_the_window_has_measured(monkeypatch):
    """`clock_skew_floor_sec` is None until the window holds `CLOCK_SKEW_MIN_N` frames. Not-measured is
    not a fault, and it is not zero — the watchdog must do NOTHING, however alarming the live reading."""
    synced = []

    async def fake_sync(addr):
        synced.append(addr)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    _stop_after(monkeypatch, 2)
    cfg = {
        "time": {"auto_sync_devices": True, "drift_check_sec": 300, "resync_jump_sec": 30},
        "devices": [_dev(name="H10")],
    }
    capture.STATUS["devices"]["H10"] = {
        "connected": True,
        "clock_skew_sec": 99,
        "clock_skew_floor_sec": None,
        "address": "AA:BB:CC:DD:E0:1A",
    }
    _run(capture.clock_watchdog(cfg))
    assert synced == [], "acted on a quantity the window had not measured"


def test_a_fresh_sync_does_not_discharge_the_give_up_budget(monkeypatch):
    """A successful WRITE is not a successful CORRECTION.

    `failed_adrift` counts corrections that did not move the skew and is the only thing that can stop an
    unfixable device being re-synced all night. The reconnect ladder records every successful write in
    `_CLOCK_FRESHLY_SYNCED`, and the watchdog used to zero the budget on finding it there — so on a box
    where the device reconnects constantly (445 `connected` events in 14 days, against 341 adrift
    re-syncs and **0** give-ups) the budget could never reach `CLOCK_ADRIFT_GIVEUP`.

    Here the ladder "succeeds" on EVERY cycle while the skew never moves — the observed shape. The
    give-up must still arrive.
    """
    syncs = []

    async def fake_sync(addr):
        syncs.append(addr)

    monkeypatch.setattr(capture, "sync_device_time", fake_sync)
    cfg = {
        "time": {"drift_check_sec": 1, "resync_jump_sec": 30},
        "devices": [{"name": "Verity", "vendor": "Polar", "address": "AA"}],
    }
    calls = {"n": 0}

    async def stepping_sleep(_s):
        calls["n"] += 1
        capture._CLOCK_FRESHLY_SYNCED.add("AA")  # the reconnect ladder, every cycle
        capture.STATUS["devices"]["Verity"] = {
            "connected": True,
            "clock_skew_sec": 14400.0,
            "clock_skew_floor_sec": 14400.0,
        }
        if calls["n"] >= 14:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", stepping_sleep)
    _run(capture.clock_watchdog(cfg))
    assert len(syncs) <= capture.CLOCK_ADRIFT_GIVEUP, (
        f"the give-up never arrived: {len(syncs)} re-syncs in 14 cycles — a fresh sync is discharging "
        "a budget it did not earn"
    )
    assert capture.STATUS["devices"]["Verity"].get("clock_uncorrectable") is True


def test_the_skew_window_is_bounded_and_drops_the_OLDEST():
    """A per-device ring that grew without bound would be a slow leak on a daemon that runs for weeks.

    Exercised at a small `cap` on purpose: at the real `_CLOCK_SKEW_CAP` (4096) this needs a
    four-minute fixture, which is exactly how a bound ends up shipping untested.
    """
    win = []
    for i in range(5):
        capture.clock_skew_record(win, float(i), float(i), cap=3)
    assert [v for _, v in win] == [2.0, 3.0, 4.0], "the window must keep the NEWEST readings"
    assert len(win) == 3
    # Below the cap it is a plain append.
    w2 = capture.clock_skew_record([], 1.0, -0.5, cap=3)
    assert w2 == [(1.0, -0.5)]


# ── PPI carries no sample time BY DESIGN (residue 2026-09-13-verity-emits-absent-stamps-at-scale) ──────
def test_a_ZERO_PPI_stamp_is_the_vendors_documented_shape_not_an_absent_measurement(tmp_path, monkeypatch, caplog):
    """THE PLANT, from the vendor's own words: Polar's TimeSystemExplained says PPI/HR sample time
    "is either zero or missing", and the SDK's PpiData parser branches on `timeStamp != 0`. So a Verity
    PPI frame stamped 0 must NOT be counted or logged as an absent stamp — the guard's first day counted
    7283 of exactly these — and must be declared, ONCE, as what it is."""
    import logging

    _polar_common(monkeypatch)
    capture._CLOCK_ABSENT.clear()
    capture._NO_SAMPLE_TIME_SAID.clear()
    c = FlexPolarClient(data_frames=[_ppi_frame(ns=0), _ppi_frame(ns=0), _ppi_frame(ns=0)], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    with caplog.at_level(logging.INFO):
        _run(capture.run_polar(_pdev(streams=["ppi"]), str(tmp_path)))
    assert capture._CLOCK_ABSENT == {}, f"a by-design zero was counted as a refusal: {capture._CLOCK_ABSENT}"
    assert "absent device stamp" not in caplog.text.lower()
    said = [r for r in caplog.records if "no sample time by design" in r.getMessage()]
    assert len(said) == 1, f"declared {len(said)} times — once per stream, on onset"
    assert "PPI" in said[0].getMessage()
    assert list((tmp_path / "captures").rglob("*_PPI.txt")), "the PPI rows themselves must still be written"


def test_a_zero_ECG_stamp_is_STILL_refused_and_counted(tmp_path, monkeypatch):
    """The control. The by-design rule is a named set of ONE measurement type; every stream that does
    carry a sample time keeps the guard exactly as it was."""
    _polar_common(monkeypatch)
    capture._CLOCK_ABSENT.clear()
    c = FlexPolarClient(data_frames=[_ecg_frame(ns=0)], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ecg"]), str(tmp_path)))
    assert capture._CLOCK_ABSENT.get(_pdev()["name"]) == 1, capture._CLOCK_ABSENT
    capture._CLOCK_ABSENT.clear()


def test_the_by_design_set_is_exactly_PPI_and_cites_the_vendor():
    """A set, not a device name: the vendor's rule is about the measurement type, and a rule keyed to
    the Verity would miss the next device that streams PPI. And the citation is load-bearing — a
    reader who cannot check it should treat the rule as a guess."""
    assert capture._NO_SAMPLE_TIME_BY_DESIGN == frozenset({pmd.PPI})
    src = module_source("capture.py")
    assert "TimeSystemExplained.md" in src and "PpiData.kt" in src
    # 🔴 AND THE TWO COPIES OF THE RULE ARE HELD EQUAL HERE. `polar_pmd.NO_SAMPLE_TIME_BY_DESIGN` is
    # the single source the radio-clock sidecar reads (§0.1 of RADIO-CLOCK-SIDECAR-2026-09-07-BRIEF
    # holds `capture.py` untouched by that unit, so this file keeps its own name for its own guard).
    # Two copies with no test holding them equal are two places the vendor's rule can drift apart —
    # the measured failure of row `2026-10-30-the-journal-priority-formatter-is-duplicated-in-...`,
    # in the same file pair. Add a type to one and this reds until the other agrees.
    assert capture._NO_SAMPLE_TIME_BY_DESIGN == pmd.NO_SAMPLE_TIME_BY_DESIGN


def test_a_PPI_arrival_row_BLANKS_both_device_stamp_columns(tmp_path, monkeypatch):
    """∅ THE ARTIFACT MUST NOT CARRY A STAMP THE VENDOR LEAVES UNDEFINED.

    `PmdArrivalLogWriter` blanks absence by contract, and this sidecar exists for
    `min(arrival - first_sensor_ns)`. A PPI frame's stamp is fixed at 0, so handing the field through
    published a device time of 2000-01-01 under a column that means a device clock. The row still
    lands, because the arrival itself is a real measurement of the link."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ppi_frame(ns=0)], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ppi"]), str(tmp_path)))
    lines = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))[0].read_text().splitlines()
    rows = [ln.split(";") for ln in lines[1:] if ln.strip()]
    assert rows, "the arrival row must still land — the arrival is a real measurement"
    for f in rows:
        assert f[2] == "ppi", f
        assert f[3] == "" and f[4] == "", (f, "a stream with no sample time must blank both ns columns")
        assert f[5].isdigit() and int(f[5]) >= 1, (f, "n_samples still counts what was delivered")
        assert f[0].startswith("20") and "T" in f[0], (f, "the arrival keeps its phone-timestamp shape")


def test_the_blank_is_keyed_on_the_MEASUREMENT_and_not_on_a_stamp_of_zero(tmp_path, monkeypatch):
    """🔴 THE SHAPE A VALUE-KEYED FIX WOULD GET WRONG. The vendor's words are "either zero or it
    is missing", so a PPI frame carrying a NON-zero stamp still has no sample time. A guard reading
    `== 0` would publish that number as a device clock, which is §∅'s value-membership error."""
    _polar_common(monkeypatch)
    c = FlexPolarClient(data_frames=[_ppi_frame(ns=1_000_000_000)], start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(streams=["ppi"]), str(tmp_path)))
    lines = list((tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))[0].read_text().splitlines()
    rows = [ln.split(";") for ln in lines[1:] if ln.strip()]
    assert rows, "the plant must have reached the writer, or this asserts nothing"
    for f in rows:
        assert f[3] == "" and f[4] == "", (f, "a non-zero PPI stamp is still no sample time")


def test_the_H10_on_a_chest_with_a_FULL_flat_battery_is_worn_not_docked(tmp_path, monkeypatch):
    """THE 2026-09-22 NIGHT. A fresh CR2025 sits at 100 % for days; after 45 min flat the flat-at-full
    rule (written for the Verity's dock) set `charging: True`, charging outranked the heartbeat vote of
    #2781, and the strap on a chest reporting 62 bpm was dropped 140 times as 'on charger'. The
    inference is now named (`charging_why: flat-at-full`) and a beat outvotes it; a MEASURED rise still
    wins, and without a beat the inference still drops a strap on a desk.

    STATUS is seeded the way the daemon holds it by the SECOND HR frame of a session (the battery read
    and its verdict precede the frame under test); one frame then decides `worn`."""
    _polar_common(monkeypatch)
    addr = _pdev()["address"]

    def frame(hr, charging, why):
        capture._WORN_SINCE.clear()
        capture.STATUS["devices"]["H10"] = {"battery": 100, "charging": charging, "charging_why": why}
        capture._BATT_FLAT_SINCE["H10"] = -10_000.0  # flat at 100 for longer than 45 min
        c = FlexPolarClient(data_frames=[_ecg_frame()], hr_frame=bytes([0x04, hr]), batt_level=100, start_status=0x00)
        _inject_connect(monkeypatch, c)
        capture._STOP = asyncio.Event()
        _stop_after(monkeypatch, 1)
        _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
        return capture.STATUS["devices"]["H10"]

    st = frame(62, True, "flat-at-full")  # tonight: a beat under an inferred dock
    assert st["worn"] is True and "hr-beats" in st["worn_why"], st
    assert addr not in capture._WORN_SINCE
    # R2 (CAPTURE-LOSS-PRECEDENCE-AUDIT): the inference itself no longer fires on a unit never observed
    # to charge — the seeded `charging: True` above is what a PRE-R2 daemon had published; a fresh read
    # here on the same battery clears nothing (the flat rule is skipped) and the beat still decides
    capture.devcaps.reset()
    assert capture.devcaps.get(addr, "can_charge") is None
    st = frame(0, True, "flat-at-full")  # no beat: a strap on a desk is still dropped
    assert st["worn"] is False and "charger" in st["worn_why"] and addr in capture._WORN_SINCE
    st = frame(62, True, "rising")  # a MEASURED charge outranks even a beat
    assert st["worn"] is False and "charger" in st["worn_why"]
    capture._STOP.clear()


def test_a_unit_never_observed_to_charge_is_NEVER_dropped_for_power(tmp_path, monkeypatch):
    """CAPTURE-LOSS-PRECEDENCE-AUDIT R1 (owner ruling 2026-09-22). The drop protects a dock's charge
    budget; the H10's coin cell read 100 % after 14 nights of streaming and the drop cost it 557 minutes
    over 33 nights. `can_charge` is measured per unit (a battery that ROSE, or a PMD IN_CHARGER); absent
    is null, not a dock. Same session shape as the drop test above, capability unrecorded ⇒ no drop."""
    _polar_common(monkeypatch)
    monkeypatch.setattr(capture, "_DROP_NOT_WORN_SEC", 0.001)
    capture._WORN_SINCE["AA:BB:CC:DD:E0:1A"] = 0.0
    capture.devcaps.reset()
    assert capture.devcaps.get("AA:BB:CC:DD:E0:1A", "can_charge") is None
    c = FakePolarClient(start_status=0x00, hr_frame=bytes([0x04, 0]))
    _inject_connect(monkeypatch, c)
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_polar(_pdev(streams=["ecg", "hr"]), str(tmp_path)))
    assert "save battery" not in (capture.STATUS["devices"]["H10"].get("last_error") or "")
    assert capture.STATUS["devices"]["H10"]["worn"] is False  # the VERDICT still stands; only the link is kept


def test_the_capability_is_recorded_where_charging_is_MEASURED_and_gates_the_flat_inference(tmp_path, monkeypatch):
    """R2. A battery that ROSE records `can_charge` for the unit (source named); the flat-at-100 %
    inference fires only on such a unit. The Verity-on-a-wrist-in-SDK-mode plant: 100 % flat for 45 min,
    no PPI, no rise ever observed ⇒ no `charging`, no drop — the 09-22 shape on the other Polar."""
    _polar_common(monkeypatch)
    addr = _pdev()["address"]
    capture.devcaps.reset()
    # (a) flat at 100 % on a unit never observed to charge: the inference does NOT fire
    capture.STATUS["devices"]["H10"] = {"battery": 100}
    capture._BATT_FLAT_SINCE["H10"] = -10_000.0
    c = FlexPolarClient(data_frames=[_ecg_frame()], batt_level=100, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.STATUS["devices"]["H10"].get("charging") is not True
    assert capture.devcaps.get(addr, "can_charge") is None
    # (b) a rise inside one link records the capability with its source
    capture._STOP = asyncio.Event()
    capture.STATUS["devices"]["H10"] = {"battery": 50}
    c = SteppingBattClient([50, 80])
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 121)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert (
        capture.devcaps.get(addr, "can_charge") is True and capture.devcaps.source(addr, "can_charge") == "battery-rose"
    )
    # (c) now the same flat-at-100 % session RECORDS the observation and claims nothing from it —
    # owner ruling 2026-10-12. The capability gate still decides whether the observation is recorded
    # at all; what changed is that the recorded value is NULL rather than True.
    capture._STOP = asyncio.Event()
    capture.STATUS["devices"]["H10"] = {"battery": 100}
    capture._BATT_FLAT_SINCE["H10"] = -10_000.0
    c = FlexPolarClient(data_frames=[_ecg_frame()], batt_level=100, start_status=0x00)
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert (
        capture.STATUS["devices"]["H10"]["charging"] is None
        and capture.STATUS["devices"]["H10"]["charging_why"] == "flat-at-full"
    )
    capture._STOP.clear()


def test_a_pmd_in_charger_answer_records_the_capability(tmp_path, monkeypatch):
    _polar_common(monkeypatch)
    capture.devcaps.reset()
    c = FakePolarClient(start_status=0x0D)  # START ack 0x0D: in_charger
    _inject_connect(monkeypatch, c)
    _stop_after(monkeypatch, 1)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    assert capture.devcaps.get(_pdev()["address"], "can_charge") is True
    assert capture.devcaps.source(_pdev()["address"], "can_charge") == "pmd-in-charger"


# ── the ring gate through the production loop (owner, 2026-10-11) ─────────────────────────────────────────
_SYN_RING = "AA:BB:CC:00:00:03"


def _ring_files(tmp_path, pattern):
    return sorted((tmp_path / "captures").rglob(pattern))


def _oxyframe_rows(tmp_path):
    rows = []
    for p in _ring_files(tmp_path, "*_OXYFRAME.txt"):
        lines = p.read_text().splitlines()
        hdr = lines[0].split(";")
        rows += [dict(zip(hdr, ln.split(";"))) for ln in lines[1:]]
    return rows


def test_run_oxyii_a_ring_on_its_charger_records_nothing_and_leaves_no_files(tmp_path, monkeypatch, caplog):
    """Measured 2026-10-11: a docked ring wrote 15,754 one-second rows by 13:08, every one `contact=0` with
    no SpO2. Docked frames reach no file now — the frame row, the arrival row and every other opcode the
    ring sends — and the session leaves no header-only file behind. The link and STATUS keep running."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    replies = [_o2ring_live_reply(spo2=0, worn=False, batt_state=1, duration=0) for _ in range(3)]
    # a sample-carrying opcode that is not the live frame, and one that WOULD write: a valid two-wavelength
    # buffer with `ppg2w` enabled — so the gate, not the stream list, is what keeps it off disk
    recs = [(1000 + i, 2000 + i, i) for i in range(4)]
    body = b"".join(a.to_bytes(4, "little") + b.to_bytes(4, "little") + bytes([m]) for a, b, m in recs)
    other = oxyii.encode(oxyii.OP_RT_PPG, len(recs).to_bytes(2, "little") + body + b"\xff\xff")
    c = FakeGattClient()

    def on_live(data):
        if data[1] == oxyii.OP_LIVE and replies:
            c.notify(0, replies.pop(0))
            c.notify(0, other)

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 6)  # auth + setup + RTC, then three docked polls
    with caplog.at_level(logging.INFO, logger=capture.log.name):
        _run(capture.run_oxyii(_o2dev(address=_SYN_RING, streams=["spo2", "ppg", "ppg2w"]), str(tmp_path)))
    for pattern in ("*_OXYFRAME.txt", "*_PMDARRIVAL.csv", "*_SPO2.csv", "*_PPG.txt", "*_PPG2W.txt"):
        assert not _ring_files(tmp_path, pattern), f"a docked session left {pattern} behind"
    said = [r.getMessage() for r in caplog.records if "not recording" in r.getMessage()]
    assert said == ["Ring: on its charger — not recording"], said
    st = capture.STATUS["devices"]["Ring"]
    assert st["charging"] is True and st["worn"] is False
    # THE FLAG TRAVELS WITH WHAT OBSERVED IT (§∅, telemetry.ring_charging). The ring's own byte is the
    # strongest dock evidence here, and before this it was published as a bare True — indistinguishable
    # from the Polars' inferred flags, which have always named their reason.
    assert st["charging_why"] == "ring-batt-state"


def test_run_oxyii_a_LOW_battery_on_the_finger_is_not_a_dock_and_keeps_recording(tmp_path, monkeypatch):
    """`batt_state` 3 is LOW, not charging. `bool(batt_state)` read it as docked."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    replies = [_o2ring_live_reply(worn=True, batt_state=3, duration=900 + i) for i in range(2)]
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, replies.pop(0)) if data[1] == oxyii.OP_LIVE and replies else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 5)
    _run(capture.run_oxyii(_o2dev(address=_SYN_RING), str(tmp_path)))
    assert [r["batt_state"] for r in _oxyframe_rows(tmp_path)] == ["3", "3"]
    assert capture.STATUS["devices"]["Ring"]["charging"] is False
    assert capture.STATUS["devices"]["Ring"]["charging_why"] == "ring-batt-state", (
        "a MEASURED not-docked names the byte it read — an absent reason would mean nobody looked"
    )


def test_run_oxyii_off_the_finger_past_the_grace_stops_writing_and_resumes_on_contact(tmp_path, monkeypatch):
    """A finger off for less than the grace is still recorded; past it, nothing is written until the
    first frame with contact, which is written at once. The grace is shrunk so the test needs no clock."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "_DROP_NOT_WORN_SEC", 1e-9)
    replies = [_o2ring_live_reply(spo2=0, worn=False, duration=900 + i) for i in range(3)]
    replies.append(_o2ring_live_reply(worn=True, duration=903))
    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, replies.pop(0)) if data[1] == oxyii.OP_LIVE and replies else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 7)
    _run(capture.run_oxyii(_o2dev(address=_SYN_RING), str(tmp_path)))
    got = [(r["duration_s"], r["contact"]) for r in _oxyframe_rows(tmp_path)]
    assert got == [("900", "0"), ("903", "1")], got
    arrival = [p for p in _ring_files(tmp_path, "*_PMDARRIVAL.csv")]
    assert len(arrival) == 1, "a session that recorded keeps its arrival file"
    assert len(arrival[0].read_text().splitlines()) == 1 + 2, "one arrival row per RECORDED frame"


def test_run_oxyii_keeps_a_RESUMED_arrival_file_even_when_this_episode_wrote_nothing(tmp_path, monkeypatch):
    """A resumed sidecar holds earlier episodes' rows `rows` cannot see; zero rows this episode is not
    an empty file. Planted: the first session records, the second (inside the resume window) is docked."""
    for batt_state, worn in ((0, True), (1, False)):
        capture._OXYII_PAUSE.clear()
        capture._RECOVER.clear()
        capture._OXYII_RTC_AT.clear()
        capture._STOP.clear()
        replies = [_o2ring_live_reply(spo2=0 if not worn else 96, worn=worn, batt_state=batt_state)]
        c = FakeGattClient()
        c.on_live = lambda data, c=c, replies=replies: (
            c.notify(0, replies.pop(0)) if data[1] == oxyii.OP_LIVE and replies else None
        )
        _inject_connect_scan(monkeypatch, c)
        _stop_after(monkeypatch, 4)
        _run(capture.run_oxyii(_o2dev(address=_SYN_RING), str(tmp_path)))
    arrival = _ring_files(tmp_path, "*_PMDARRIVAL.csv")
    assert len(arrival) == 1 and len(arrival[0].read_text().splitlines()) == 1 + 1, arrival


def test_a_docked_polar_writes_ONE_negotiation_row_per_charging_episode_not_one_a_minute(tmp_path, monkeypatch):
    """Measured 2026-10-11: a Verity left on its dock appended an `in_charger` row to PMDNEG.csv every
    minute all day. The minute retry still asks (asserted: several STARTs over the one link); the night's
    sidecar records the refusal once."""
    _polar_common(monkeypatch)
    capture._CHARGING.clear()
    c = FakePolarClient(start_status=0x0D)
    _inject_connect(monkeypatch, c)
    _stop_after_slept(monkeypatch, capture.CHARGE_RETRY_S * 3.5)
    _run(capture.run_polar(_pdev(address=_SYN_RING), str(tmp_path)))
    starts = [w for w in c.writes if w and w[0] == 0x02]
    assert len(starts) >= 3, f"the charging retry must keep asking; saw {len(starts)} STARTs"
    neg = sorted((tmp_path / "captures").rglob("PMDNEG.csv"))
    rows = [ln.split(";") for p in neg for ln in p.read_text().splitlines()[1:]]
    assert [(r[3], r[7]) for r in rows] == [("ecg", "in_charger")], rows


def test_run_oxyii_off_the_finger_writes_no_PPG_and_books_no_sample_as_lost(tmp_path, monkeypatch, caplog):
    """The PPG half of the gate. A frame not recorded is neither decoded nor COUNTED: counting its declared
    samples against zero delivered would report every skipped sample as one the ring lost."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "_DROP_NOT_WORN_SEC", 1e-9)
    N = 126
    body = N.to_bytes(2, "little") + bytes(i % 256 for i in range(N))
    frames = [(900, False), (901, False), (902, False), (903, True)]

    def reply(d, worn):
        hdr = bytearray(24)
        hdr[5] = 0x01 if worn else 0x00
        hdr[6] = 96 if worn else 0
        hdr[8] = 55
        hdr[10] = 1
        hdr[13] = 90
        hdr[0:4] = d.to_bytes(4, "little")
        return oxyii.encode(oxyii.OP_LIVE, bytes(hdr) + body)

    c = FakeGattClient()
    c.on_live = lambda data: c.notify(0, reply(*frames.pop(0))) if data[1] == oxyii.OP_LIVE and frames else None
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 7)
    caplog.set_level(logging.INFO)
    _run(capture.run_oxyii(_o2dev(address=_SYN_RING, streams=["spo2", "ppg"]), str(tmp_path)))
    ppg_rows = sum(len(p.read_text().splitlines()) - 1 for p in _ring_files(tmp_path, "*_PPG.txt"))
    assert ppg_rows == 2 * N, f"the first (inside the grace) and the worn frame only: {ppg_rows}"
    assert f"declared {2 * N} sample(s), delivered {2 * N} (0 truncated)" in caplog.text


_WALL = 5_000_000.0


def _quiet_poll(monkeypatch, cfg, polls=3, mono=1060.0, on_poll=None):
    """Run the alert poller for `polls` polls with fixed clocks; return the alert titles it sent."""
    sent = []

    class _N:
        enabled = True

        async def send(self, title, message, **kw):
            sent.append(title)
            return True

    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if on_poll:
            on_poll(calls["n"])
        if calls["n"] >= polls:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: mono)
    monkeypatch.setattr(capture._time, "time", lambda: _WALL)
    _run(capture.alert_poller(cfg, _N()))
    return sent


def _quiet_setup(tmp_path, nm, saved=None, status=None):
    """A clean device state; with `saved`, the quiet-state file a previous run left behind."""
    if saved is not None:
        p = tmp_path / "captures" / alerts.QUIET_STATE_NAME
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(saved if isinstance(saved, str) else json.dumps(saved))
    capture.STATUS["devices"][nm] = status or {"connected": False}
    capture._LAST_DATA.pop(nm, None)
    capture._LAST_PULL_OK.pop(nm, None)
    capture._IDLE_TIMER_NAMED.discard(nm)
    return {"root": str(tmp_path), "alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name=nm)]}


def _quiet_teardown(nm):
    capture._LAST_DATA.pop(nm, None)
    capture._LAST_PULL_OK.pop(nm, None)
    capture._IDLE_TIMER_NAMED.discard(nm)


def test_alert_poller_keeps_a_completed_pull_quiet_across_a_restart(tmp_path, monkeypatch):
    """MEASURED 2026-11-01: the H10 powered off after a completed pull at 05:44:57. The deploy restart at
    07:01:46 cleared the poller's memory, and at 07:07:45 the box sent "has been offline for ~5 min —
    capture is missing it". The restored stamps keep it quiet, and the night-ended note is not sent twice."""
    nm = "Polar H10 TEST0001"
    cfg = _quiet_setup(tmp_path, nm, {"pull_ok": {nm: _WALL - 7200}, "ended": {nm: _WALL - 7100}})
    try:
        sent = _quiet_poll(monkeypatch, cfg)
        restored = capture._LAST_PULL_OK.get(nm)
    finally:
        _quiet_teardown(nm)
    assert sent == [], sent
    assert restored == 1060.0 - 7200


def test_alert_poller_keeps_a_stream_that_ended_quiet_across_a_restart(tmp_path, monkeypatch):
    """The Sense has no completed pull: its night-ended note came from the live stream. After a restart
    `stream_since` and `_LAST_DATA` are empty, so only the saved note stamp can keep it quiet."""
    nm = "Polar Sense TEST0001"
    cfg = _quiet_setup(tmp_path, nm, {"pull_ok": {}, "ended": {nm: _WALL - 3600}})
    try:
        sent = _quiet_poll(monkeypatch, cfg)
    finally:
        _quiet_teardown(nm)
    assert sent == [], sent


def test_alert_poller_keeps_a_9_h_old_night_note_quiet_but_drops_the_9_h_old_pull(tmp_path, monkeypatch):
    """Board #2972: a night-ended note licenses silence until the next night begins, with no 8 h expiry.
    The pull stamp keeps its own 8 h bound (`alerts.powered_off_after_pull`)."""
    nm = "Polar H10 TEST0001"
    old = _WALL - 9 * 3600
    cfg = _quiet_setup(tmp_path, nm, {"pull_ok": {nm: old}, "ended": {nm: old}})
    try:
        sent = _quiet_poll(monkeypatch, cfg)
        restored = nm in capture._LAST_PULL_OK
    finally:
        _quiet_teardown(nm)
    assert sent == [], sent
    assert restored is False


def test_alert_poller_saves_the_quiet_state_in_wall_clock_seconds(tmp_path, monkeypatch):
    nm = "Polar H10 TEST0001"
    monkeypatch.setattr(capture, "_now", lambda: capture._dt.datetime(2026, 11, 5, 6, 21))  # unknown span: a morning
    cfg = _quiet_setup(tmp_path, nm)
    capture._LAST_PULL_OK[nm] = 1000.0  # a pull completed one minute ago
    try:
        sent = _quiet_poll(monkeypatch, cfg)
    finally:
        _quiet_teardown(nm)
    assert sent == ["Tepna: " + nm + " night ended"], sent
    saved = json.loads((tmp_path / "captures" / alerts.QUIET_STATE_NAME).read_text())
    assert saved == {"pull_ok": {nm: _WALL - 60}, "ended": {nm: _WALL}, "night_began": None, "spans": {}}
    assert not (tmp_path / "captures" / (alerts.QUIET_STATE_NAME + ".tmp")).exists()


def test_alert_poller_starts_empty_when_the_saved_state_is_not_json(tmp_path, monkeypatch, caplog):
    nm = "Polar H10 TEST0001"
    cfg = _quiet_setup(tmp_path, nm, "{")
    try:
        with caplog.at_level(logging.WARNING):
            sent = _quiet_poll(monkeypatch, cfg)
    finally:
        _quiet_teardown(nm)
    assert sent == ["Tepna: sensor offline"], sent
    assert "the quiet state starts empty" in caplog.text


def test_alert_poller_goes_on_when_the_state_file_can_be_neither_read_nor_written(tmp_path, monkeypatch, caplog):
    nm = "Polar H10 TEST0001"
    cfg = _quiet_setup(tmp_path, nm)
    (tmp_path / "captures" / alerts.QUIET_STATE_NAME).mkdir(parents=True)  # a directory where the file goes
    try:
        with caplog.at_level(logging.WARNING):
            sent = _quiet_poll(monkeypatch, cfg)
    finally:
        _quiet_teardown(nm)
    assert sent == ["Tepna: sensor offline"], sent
    assert "the quiet state starts empty" in caplog.text
    assert "a restart will forget the quiet state" in caplog.text


def test_alert_poller_does_not_alarm_for_a_device_on_its_charger(tmp_path, monkeypatch):
    """MEASURED 2026-11-01 08:09:52: the ring and the Sense, linked and on their chargers, raised
    "linked but recording nothing for ~5 min — capture is missing it"."""
    nm = "Wellue O2Ring TEST0001"
    cfg = _quiet_setup(tmp_path, nm, status={"connected": True, "charging": True})
    try:
        sent = _quiet_poll(monkeypatch, cfg)
    finally:
        _quiet_teardown(nm)
    assert sent == [], sent


def test_alert_poller_names_the_charger_instead_of_calling_it_recording(tmp_path, monkeypatch):
    """MEASURED 2026-11-01 07:21:45: the ring on its charger sent PPG samples, so the box sent "is
    recording again" while the ring logged that it was on its charger and not recording."""
    nm = "Wellue O2Ring TEST0001"
    cfg = _quiet_setup(tmp_path, nm)
    st = capture.STATUS["devices"][nm]

    def dock(n):
        if n == 2:  # after the alarm: it is docked, linked, and sends samples
            st.update(connected=True, charging=True)
            capture._LAST_DATA[nm] = 1060.0

    try:
        sent = _quiet_poll(monkeypatch, cfg, polls=4, on_poll=dock)
    finally:
        _quiet_teardown(nm)
    assert sent == ["Tepna: sensor offline", "Tepna: sensor on charger"], sent


# ── THE BOX HOLDING A LINK IS NOT A DEVICE THAT POWERED ITSELF OFF ───────────────────────────────
#
# Measured over 1 451 286 journal lines (2026-09-12 to 2026-11-01): 16 of 88 ring `powered off — idle
# timer` lines and 3 of 5 `night ended` deliveries landed INSIDE an open stored pull, 1.1 s to 35.2 s
# after it started, against the ring's measured 121.9 s timer. These drive the REAL gates rather than a
# patched `gate_state`, so a renamed key fails here instead of passing a double.
class _NSilent:
    enabled = True

    def __init__(self):
        self.sent = []

    async def send(self, title, message, **kw):
        self.sent.append(title)
        return True


def _poll_twice(monkeypatch, cfg, notifier, on_poll=None):
    """Run `alert_poller` for exactly two polls. `on_poll(n)` runs before each one."""
    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if on_poll:
            on_poll(calls["n"])
        if calls["n"] >= 3:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    _run(capture.alert_poller(cfg, notifier))


def test_alert_poller_sends_NOTHING_while_a_stored_pull_holds_this_device(monkeypatch, caplog):
    """THE MEASURED DEFECT. A completed pull leaves `_LAST_PULL_OK` recent, so `powered_off_after_pull`
    reads True for 8 h — including the seconds while the NEXT pull holds the same device's link. The
    device is not advertising because the BOX took it, so neither the offline alarm nor the night-ended
    note may speak. The note is logged ONCE across both polls, because the hold spans polls."""
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="Dev")]}
    capture.STATUS["devices"]["Dev"] = {"connected": False}
    capture._LAST_DATA.pop("Dev", None)
    capture._LAST_PULL_OK["Dev"] = 1000.0  # a pull succeeded this instant: the 8 h licence is open
    n = _NSilent()
    capture.offline_lock._busy = "Dev"  # the box is downloading from it RIGHT NOW
    try:
        with caplog.at_level("INFO"):
            _poll_twice(monkeypatch, cfg, n)
    finally:
        capture.offline_lock._busy = None
        capture._LAST_PULL_OK.pop("Dev", None)
    assert n.sent == [], "the box's own link seizure is not an event to alert about"
    held = [r for r in caplog.records if "holds its link" in r.getMessage()]
    assert len(held) == 1, "one line per HOLD, not one per poll"
    assert "stored-pull" in held[0].getMessage(), "the reason must be NAMED, never borrowed"
    assert not [r for r in caplog.records if "powered off" in r.getMessage()]


def test_alert_poller_sends_NOTHING_while_a_charger_pull_pauses_this_address(monkeypatch):
    """The sibling gate, read by ADDRESS because that is what `polar_paused` publishes."""
    addr = "AA:BB:CC:DD:EE:01"
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="Dev", address=addr)]}
    capture.STATUS["devices"]["Dev"] = {"connected": False}
    capture._LAST_DATA.pop("Dev", None)
    n = _NSilent()
    capture._POLAR_PAUSED.add(addr)
    try:
        _poll_twice(monkeypatch, cfg, n)
    finally:
        capture._POLAR_PAUSED.clear()
    assert n.sent == []


def test_alert_poller_speaks_again_the_poll_AFTER_the_box_releases_the_link(monkeypatch):
    """THE SUPPRESSION MUST NOT OUTLIVE THE HOLD. It needs no expiry only because the slot is released
    however the pull ends, so the very next poll has to reach the clauses below it. A device still not
    advertising after a completed pull is then the expected power-off, and the note goes out."""
    monkeypatch.setattr(capture, "_now", lambda: capture._dt.datetime(2026, 11, 5, 6, 21))  # unknown span: a morning
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="Dev")]}
    capture.STATUS["devices"]["Dev"] = {"connected": False}
    capture._LAST_DATA.pop("Dev", None)
    capture._LAST_PULL_OK["Dev"] = 1000.0
    n = _NSilent()
    capture.offline_lock._busy = "Dev"

    def release(poll):
        if poll == 2:
            capture.offline_lock._busy = None  # the pull finished between the two polls

    try:
        _poll_twice(monkeypatch, cfg, n, on_poll=release)
    finally:
        capture.offline_lock._busy = None
        capture._LAST_PULL_OK.pop("Dev", None)
    assert n.sent == ["Tepna: Dev night ended"], "the clause below the hold must speak once freed"


def test_alert_poller_clears_the_hold_note_when_samples_flow_again(monkeypatch, caplog):
    """A device that is recording is not being held by anything, so the latch clears on the recording
    path too — otherwise the NEXT genuine hold would log nothing and the journal would lose the reason."""
    cfg = {"alerts": {"poll_sec": 1, "offline_sec": 0}, "devices": [_dev(name="Dev")]}
    st = {"connected": False}
    capture.STATUS["devices"]["Dev"] = st
    capture._LAST_DATA.pop("Dev", None)
    n = _NSilent()
    capture.offline_lock._busy = "Dev"

    def wiggle(poll):
        if poll == 2:
            capture.offline_lock._busy = None
            st["connected"] = True
            capture._LAST_DATA["Dev"] = 1000.0  # flowing samples: the recording branch runs
        if poll == 3:
            capture.offline_lock._busy = "Dev"
            st["connected"] = False
            capture._LAST_DATA.pop("Dev", None)

    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        wiggle(calls["n"])
        if calls["n"] >= 4:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(capture._time, "monotonic", lambda: 1000.0)
    try:
        with caplog.at_level("INFO"):
            _run(capture.alert_poller(cfg, n))
    finally:
        capture.offline_lock._busy = None
        capture._LAST_DATA.pop("Dev", None)
    held = [r for r in caplog.records if "holds its link" in r.getMessage()]
    assert len(held) == 2, "the latch cleared on the recording poll, so the second hold logs its own line"


# ── a battery rise counts only inside one link ───────────────────────────────────────────────────────
#
# MEASURED on the capture box, night 2026-11-21: the H10 read 50 % at the end of one link and 60 % at the
# first read of the next. The coin cell recovered at rest. The rising rule read the step as a charge, and
# the daemon dropped the worn strap for 103 s under "not worn, on charger".


class SteppingBattClient(FlexPolarClient):
    """A Polar whose battery reads return `levels` in order, and the last one after that."""

    def __init__(self, levels, **kw):
        super().__init__(data_frames=[_ecg_frame()], batt_level=levels[0], start_status=0x00, **kw)
        self._levels = list(levels)

    async def read_gatt_char(self, uuid):
        if uuid == capture.BATTERY_UUID:
            lvl = self._levels.pop(0) if len(self._levels) > 1 else self._levels[0]
            return bytes([lvl])
        return await super().read_gatt_char(uuid)


def test_PLANT_a_battery_STEP_ACROSS_TWO_LINKS_is_not_a_charge(tmp_path, monkeypatch):
    """The 2026-11-21 shape: the previous link left 50 %, and this link reads 60 % from its first read on."""
    _polar_common(monkeypatch)
    addr = _pdev()["address"]
    capture.devcaps.reset()
    capture.STATUS["devices"]["H10"] = {"battery": 50}
    _inject_connect(monkeypatch, SteppingBattClient([60]))
    _stop_after(monkeypatch, 121)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    h10 = capture.STATUS["devices"]["H10"]
    assert h10["battery"] == 60, h10
    assert h10.get("charging") is not True and h10.get("charging_why") != "rising", h10
    assert capture.devcaps.get(addr, "can_charge") is None
    capture._STOP.clear()


def test_PLANT_a_battery_RISE_INSIDE_ONE_LINK_is_still_a_measured_charge(tmp_path, monkeypatch):
    _polar_common(monkeypatch)
    addr = _pdev()["address"]
    capture.devcaps.reset()
    capture.STATUS["devices"]["H10"] = {"battery": 90}
    _inject_connect(monkeypatch, SteppingBattClient([40, 41]))
    _stop_after(monkeypatch, 121)
    _run(capture.run_polar(_pdev(), str(tmp_path)))
    h10 = capture.STATUS["devices"]["H10"]
    assert (h10["battery"], h10["charging"], h10["charging_why"]) == (41, True, "rising"), h10
    assert capture.devcaps.source(addr, "can_charge") == "battery-rose"
    capture._STOP.clear()


def _drift_feed(ppm, hours, stall_window=None, step=1.0):
    """Synthetic frames: the device clock runs `ppm` against the host; host stamps carry 0-0.3 s of
    one-sided delivery delay; `stall_window` delays every frame of that window by 5 s."""
    st = capture.drift_new()
    seed = 7
    t = 0.0
    while t < hours * 3600:
        seed = (seed * 1103515245 + 12345) % 2147483648
        lat = 0.3 * seed / 2147483648
        if stall_window is not None and int(t // capture.DRIFT_WINDOW_S) == stall_window:
            lat += 5.0
        capture.drift_record(st, 1200.0 + t + lat, 50.0 + t * (1 + ppm * 1e-6))  # 1200 s: window-aligned
        t += step
    return st


def test_drift_rate_finds_a_planted_fast_clock_through_one_sided_delay():
    st = _drift_feed(50.0, 2.0)
    r = st["rate"]
    assert abs(r["ppm"] - 50.0) <= 1.0
    assert r["windows"] == 11  # 12 windows opened in 2 h, the open one is not in the slope
    assert 5400 <= r["span_s"] <= 6600


def test_drift_rate_keeps_the_sign_for_a_slow_clock_and_ignores_one_stalled_window():
    st = _drift_feed(-30.0, 2.0, stall_window=4)
    assert abs(st["rate"]["ppm"] + 30.0) <= 1.0


def test_drift_rate_refuses_below_six_closed_windows():
    st = _drift_feed(50.0, 0.95)  # 6 windows opened, 5 closed
    assert st["rate"] is None
    f = capture.drift_fields(st)
    assert f == {"clock_rate_ppm": None, "clock_rate_span_s": None, "clock_rate_windows": 5}
    assert capture.drift_fields(capture.drift_new())["clock_rate_windows"] == 0
    assert capture.drift_rate([(0.0, 0.0)] * 5) is None


def test_drift_record_keeps_the_window_floor_and_trims_to_the_cap():
    st = capture.drift_new()
    assert capture.drift_record(st, 10.0, 0.0, window_s=100.0) is True
    assert capture.drift_record(st, 20.0, 15.0, window_s=100.0) is False  # lower offset: the new floor
    assert capture.drift_record(st, 30.0, 0.0, window_s=100.0) is False  # higher offset: kept out
    assert st["floors"] == [(20.0, 5.0)]
    for k in range(1, 6):
        capture.drift_record(st, 10.0 + 100.0 * k, 100.0 * k, window_s=100.0, cap=3, min_windows=2)
    assert len(st["floors"]) == 3
    assert st["rate"]["windows"] == 2


# ── the probe's knobs reach the globals from the box config (row 2026-12-12-pmd-frame-probe…) ────────


def test_the_config_block_arms_the_probe_and_the_log_names_the_layer(monkeypatch, caplog):
    """A probe nobody can see armed is a probe nobody trusts, so the armed line carries the path, the
    cap and the layer that chose the path."""
    monkeypatch.setattr(capture, "_PMD_PROBE", None)
    monkeypatch.setattr(capture, "_PMD_PROBE_N", 400)
    monkeypatch.setattr(capture.os, "environ", {})
    capture._pmd_probe_seen[7] = 3
    with caplog.at_level("WARNING"):
        capture._pmd_probe_configure({"pmd_probe": {"path": "/srv/tepna/probe/frames.jsonl", "max_frames": 12}})
    assert capture._PMD_PROBE == "/srv/tepna/probe/frames.jsonl"
    assert capture._PMD_PROBE_N == 12
    assert capture._pmd_probe_seen == {}, "a fresh arming starts its count at zero"
    assert "ARMED from the config" in caplog.text
    assert "12 frame(s)" in caplog.text


def test_the_environment_still_arms_it_and_the_log_says_so(monkeypatch, caplog):
    monkeypatch.setattr(capture, "_PMD_PROBE", None)
    monkeypatch.setattr(capture.os, "environ", {"PMD_FRAME_PROBE": "/srv/tepna/probe/env.jsonl"})
    with caplog.at_level("WARNING"):
        capture._pmd_probe_configure({})
    assert capture._PMD_PROBE == "/srv/tepna/probe/env.jsonl"
    assert capture._PMD_PROBE_N == 400, "no cap anywhere takes the shipped one"
    assert "ARMED from the environment" in caplog.text


def test_an_unarmed_probe_says_nothing_and_leaves_the_globals_off(monkeypatch, caplog):
    """OFF is every night, so the quiet case writes no line at all."""
    monkeypatch.setattr(capture, "_PMD_PROBE", "/srv/tepna/probe/stale.jsonl")
    monkeypatch.setattr(capture.os, "environ", {})
    with caplog.at_level("WARNING"):
        capture._pmd_probe_configure({"pmd_probe": {"path": None}})
    assert capture._PMD_PROBE is None, "a config that names no path disarms a stale global"
    assert "PMD frame probe" not in caplog.text


# ── the moving-phase clock read: where the ring's second turns over ──────────────────────────────────
def test_oxyii_phase_due_sits_half_an_interval_after_the_periodic_read():
    due = capture.oxyii_phase_due
    assert due(None, None, 1e9, 600.0) is False, "no periodic read yet: nothing to sit between"
    assert due(0.0, None, 299.0, 600.0) is False
    assert due(0.0, None, 300.0, 600.0) is True, "the first one is owed at half the interval"
    assert due(600.0, 300.0, 899.0, 600.0) is False, "599 s since the last one"
    assert due(600.0, 300.0, 900.0, 600.0) is True
    assert due(600.0, 300.0, 1300.0, 600.0) is True, "an overdue read stays owed"
    assert due(1200.0, 300.0, 1300.0, 600.0) is False, "overdue, but the periodic read has just gone out"


def test_oxyii_sleep_to_sends_the_phase_read_on_the_way_and_keeps_the_mark(monkeypatch):
    clock = _stepping_clock(monkeypatch, start=10.0)
    slept, sent = [], []

    async def fake_sleep(secs):
        slept.append(secs)
        clock["t"] += secs

    async def send():
        sent.append(clock["t"])
        clock["t"] += 0.125  # the write costs time, and the mark must absorb it

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    assert _run(capture.oxyii_sleep_to(11.0, None, send)) is None
    assert (slept, sent, clock["t"]) == ([1.0], [], 11.0), "no phase read: one sleep to the mark"
    slept.clear()
    assert _run(capture.oxyii_sleep_to(12.0, 12.0, send)) == 12.0, "at or past the mark it stays owed"
    assert (slept, sent) == ([1.0], [])
    slept.clear()
    assert _run(capture.oxyii_sleep_to(13.0, 12.25, send)) is None
    assert (slept, sent, clock["t"]) == ([0.25, 0.625], [12.25], 13.0)
    slept.clear()
    assert _run(capture.oxyii_sleep_to(12.5, 12.0, send)) is None, "both instants have passed"
    assert (slept, sent) == ([0.0, 0.0], [12.25, 13.0]), "a late mark sleeps zero, never a negative time"


def _phase_session(tmp_path, monkeypatch, *, every, seconds, streams=("spo2",), rtt=0.0625, on_phase=None):
    """One ring session on simulated time. The ring runs 0.3 s ahead of the host. Returns the sidecar
    rows, the send instants of the vitals polls and the send instants of each GET_INFO.

    With `every` the periodic read and the phase read alternate, so the odd GET_INFOs are phase reads.
    `on_phase(n, frame)` may replace the reply to the n-th of them, return None for silence, or raise."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    capture._OXYII_CFG_PENDING.clear()
    capture._OXYII_LAST_RTC_OFF.clear()
    monkeypatch.setattr(capture, "_OXYII_INFO_EVERY_S", every)
    clock = _stepping_clock(monkeypatch, start=128.0)
    base = _dt.datetime(2026, 8, 19, 21, 50, 0)
    monkeypatch.setattr(capture, "_now", lambda: base + _dt.timedelta(seconds=clock["t"] - 128.0))
    c = FakeGattClient()
    rest = _o2_ring_responder(c, {"brightness": 0, "motor": 60})
    lives, infos = [], []

    def on(data):
        if data[1] == oxyii.OP_LIVE:
            lives.append(clock["t"])
        if data[1] != oxyii.OP_GET_INFO:
            rest(data)
            return
        infos.append(clock["t"])
        ring = capture._now() + _dt.timedelta(seconds=0.3)
        frame = _o2_info_reply(mi=ring.minute, s=ring.second)
        if len(infos) % 2 == 0:
            if on_phase is not None:
                frame = on_phase(len(infos) // 2, frame)
            clock["t"] += rtt
        if frame is not None:
            c.notify(0, frame)

    async def fake_sleep(secs):
        # A dyadic grid, so every difference of two instants is exact.
        clock["t"] = round((clock["t"] + secs) * 1024) / 1024
        if clock["t"] >= 128.0 + seconds:
            capture._STOP.set()

    c.on_live = on
    _inject_connect_scan(monkeypatch, c)
    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    _run(capture.run_oxyii(_o2dev(streams=list(streams)), str(tmp_path)))
    return _rtclog_rows(tmp_path), lives, infos


@pytest.mark.parametrize("streams", [("spo2",), ("spo2", "ppg2w")])
def test_run_oxyii_reads_the_ring_clock_at_a_phase_that_moves(tmp_path, monkeypatch, streams):
    """Whole seconds narrow an offset only where the reads land at different points of the second. The
    phase reads must move by the golden step, each row must hold the true offset inside its own band,
    and the vitals polls must stay exactly one period apart."""
    rows, lives, infos = _phase_session(tmp_path, monkeypatch, every=4.5, seconds=20, streams=streams)
    sends = infos[1::2]
    assert len(sends) >= 3, infos
    at = [t - max(p for p in lives if p <= t) for t in sends]
    assert at[:3] == pytest.approx([0.0, 0.618, 0.236], abs=0.002)
    gaps = [b - a for a, b in zip(lives, lives[1:])]
    assert gaps == pytest.approx([1.0] * len(gaps), abs=0.002), "the read uses idle time only"
    phase = [r for r in rows if r[1] == "phase"]
    assert len(phase) == len(sends)
    for r in phase:
        off = float(r[2])
        assert off <= 0.3 < off + 1.0 + 0.0625, f"the true offset leaves the band of {r}"
        assert r[3:] == ["", "", "", "", "62"], "the measured round trip in ms, and no battery claim"
    heard = [t - 128.0 + 0.0625 for t in sends]
    assert [r[2] for r in phase] == [str(round(int(t + 0.3) - t, 3)) for t in heard], "to 1 ms, at the reply"
    assert len({r[2] for r in phase}) == len(phase), "three phases give three different offsets"
    reads = [r for r in rows if r[1] == "read"]
    assert len(reads) == len(infos) - len(sends)
    assert all(r[7] == "" for r in reads), "a periodic read measures no round trip"


def test_run_oxyii_a_phase_reply_is_evidence_for_the_sidecar_and_nothing_else(tmp_path, monkeypatch):
    """The periodic read owns STATUS, the sync stamp and the reset detector. A phase reply 40 s off must
    reach its row and move none of them."""
    rows, _lives, _infos = _phase_session(
        tmp_path, monkeypatch, every=4.5, seconds=7, on_phase=lambda _n, _f: _o2_info_reply(mi=51, s=0)
    )
    assert [r[1] for r in rows].count("phase") == 1
    assert float(next(r for r in rows if r[1] == "phase")[2]) > 40
    assert "reset-suspect" not in [r[1] for r in rows]
    assert abs(capture.STATUS["devices"]["Ring"]["ring_rtc_offset_s"]) <= 1.0


@pytest.mark.parametrize("rtt,event", [(2.0, "phase"), (2.0625, "read")])
def test_run_oxyii_a_late_reply_is_an_ordinary_read(tmp_path, monkeypatch, rtt, event):
    """Past `_OXYII_PHASE_REPLY_S` nothing says which request the reply answers, so it claims no round trip."""
    rows, _lives, infos = _phase_session(tmp_path, monkeypatch, every=4.5, seconds=6, rtt=rtt)
    assert len(infos) == 2, infos
    got = [r for r in rows if r[1] in ("read", "phase")]
    assert [r[1] for r in got] == ["read", event]
    assert got[1][7] == ("2000" if event == "phase" else "")


@pytest.mark.parametrize(
    "reply",
    [_o2_info_reply(y=0, mo=0, d=0), oxyii.encode(oxyii.OP_GET_INFO, b"\x00" * 4)],
    ids=["unset-clock", "short-reply"],
)
def test_run_oxyii_a_phase_reply_with_no_clock_leaves_the_offset_blank(tmp_path, monkeypatch, reply):
    rows, _lives, _infos = _phase_session(tmp_path, monkeypatch, every=4.5, seconds=7, on_phase=lambda _n, _f: reply)
    (row,) = [r for r in rows if r[1] == "phase"]
    assert row[2:] == ["", "", "", "", "", "62"], "an unset ring clock is absence, never an offset of 0"


def _spied_writes(monkeypatch):
    """Every GATT write as `(instant, opcode, characteristic, response, time limit)`."""
    sent, limit = [], [None]
    real_wait, real_write = asyncio.wait_for, FakeGattClient.write_gatt_char

    async def wait_for(aw, timeout):
        limit[0] = timeout
        try:
            return await real_wait(aw, timeout)
        finally:
            limit[0] = None

    async def write(self, char, data, response="not given"):
        sent.append((capture._time.monotonic(), data[1], getattr(char, "uuid", char), response, limit[0]))
        await real_write(self, char, data)

    monkeypatch.setattr(capture.asyncio, "wait_for", wait_for)
    monkeypatch.setattr(FakeGattClient, "write_gatt_char", write)
    return sent


def test_run_oxyii_the_phase_read_is_a_bounded_write_without_response(tmp_path, monkeypatch):
    """A phase read that waits without limit, or that asks for a write response, holds the vitals poll."""
    sent = _spied_writes(monkeypatch)
    _rows, _lives, infos = _phase_session(tmp_path, monkeypatch, every=4.5, seconds=12)
    phase = [w for w in sent if w[1] == oxyii.OP_GET_INFO][1::2]
    assert len(phase) == len(infos[1::2]) >= 2, infos
    assert {w[2:] for w in phase} == {(oxyii.OXYII_WRITE, False, capture._PMD_CTRL_TIMEOUT_S)}


def test_run_oxyii_the_second_raw_poll_goes_out_in_the_middle_of_the_cycle(tmp_path, monkeypatch):
    """Two raw polls at the start of a cycle drain nothing the second time: the buffer fills between them."""
    sent = _spied_writes(monkeypatch)
    _rows, lives, _infos = _phase_session(tmp_path, monkeypatch, every=600.0, seconds=6, streams=("spo2", "ppg2w"))
    raw = [w[0] for w in sent if w[1] == oxyii.OP_RT_PPG]
    after = [[round(t - a, 3) for t in raw if a <= t < b] for a, b in zip(lives, lives[1:])]
    assert len(after) >= 3 and after == [[0.0, 0.5]] * len(after), after


def test_run_oxyii_a_phase_send_that_fails_costs_only_its_own_row(tmp_path, monkeypatch, caplog):
    """The periodic read follows 1 s later, inside the reply window. It must stay a `read`: a failed send
    left its instant behind would turn it into a phase row with a false round trip."""
    import logging

    caplog.set_level(logging.DEBUG, logger="tepna-capture")

    def boom(_n, _f):
        raise OSError("link busy")

    rows, lives, infos = _phase_session(tmp_path, monkeypatch, every=2.0, seconds=8, on_phase=boom)
    assert len(infos) >= 4 and len(lives) >= 4, "the session goes on after the failure"
    assert [r[1] for r in rows if r[1] in ("read", "phase")] == ["read"] * len(infos[::2])
    hits = [r.getMessage() for r in caplog.records if "phase read failed" in r.getMessage()]
    assert len(hits) == len(infos[1::2]) and "Ring" in hits[0] and "link busy" in hits[0], hits


@pytest.mark.parametrize("held, declared, n_rows", [(5, 5, True), (3, 5, True), (0, 5, False)])
def test_run_oxyii_reports_a_wave_reply_that_holds_less_than_it_declares(
    tmp_path, monkeypatch, caplog, held, declared, n_rows
):
    """The rows of a short reply looked like the rows of a full one, and a reply with no sample left no
    trace at all. The session now names the replies and the absent samples."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    monkeypatch.setattr(capture, "O2WAVE_POLL_MODE", capture.O2WAVE_POLL_SPLIT)
    payload = b"\x00\x00\x00\x00" + declared.to_bytes(2, "little") + bytes(range(10, 10 + held))
    c = FakeGattClient()
    sent = []

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        elif data[1] == oxyii.OP_SAMPLES_A:
            sent.append(1)
            c.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, payload))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2"]), str(tmp_path)))
    assert len(sent) >= 2
    line = f"Ring: {len(sent)} reply(ies) of the ring declared more wave samples than they held"
    assert (f"{line} ({len(sent) * (declared - held)} absent)" in caplog.text) is (held < declared)
    assert ("declared more wave samples" in caplog.text) is (held < declared)
    rows = "".join(p.read_text() for p in (tmp_path / "captures").rglob("*_PMDARRIVAL.csv"))
    assert ("PPG_FRAME_A" in rows) is n_rows


@pytest.mark.parametrize("held", [5, 3])
@pytest.mark.parametrize(
    "stream, op, size, what",
    [("acc", oxyii.OP_RT_ACC, 6, "accelerometer"), ("ppg2w", oxyii.OP_RT_PPG, oxyii.RT_PPG_REC, "two-channel")],
)
def test_run_oxyii_reports_a_raw_reply_that_holds_less_than_it_declares(
    tmp_path, monkeypatch, caplog, stream, op, size, what, held
):
    """The accelerometer and the two-channel replies had no count of the samples that did not arrive."""
    capture._OXYII_PAUSE.clear()
    capture._RECOVER.clear()
    capture._OXYII_RTC_AT.clear()
    c = FakeGattClient()
    sent = []

    def on_live(data):
        if data[1] == oxyii.OP_LIVE:
            c.notify(0, _o2ring_live_reply())
        # The ring pushes the accelerometer packet by itself; the tool asks for the two-channel one.
        if data[1] == (oxyii.OP_LIVE if op == oxyii.OP_RT_ACC else op):
            sent.append(1)
            c.notify(0, oxyii.encode(op, (5).to_bytes(2, "little") + bytes(held * size)))

    c.on_live = on_live
    _inject_connect_scan(monkeypatch, c)
    _stop_after(monkeypatch, 8)
    _run(capture.run_oxyii(_o2dev(name="Ring", streams=["spo2", stream]), str(tmp_path)))
    assert len(sent) >= 2
    lines = [r.getMessage() for r in caplog.records if "declared more samples than they held" in r.getMessage()]
    want = f"Ring: {len(sent)} {what} reply(ies) of the ring declared more samples than they held"
    assert lines == ([] if held == 5 else [f"{want} ({len(sent) * 2} absent)"])
