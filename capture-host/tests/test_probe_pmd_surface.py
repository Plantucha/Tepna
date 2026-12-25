# tepna-capture — tests/test_probe_pmd_surface.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The command-surface sweep. It talks to a device that cannot be brought into CI, so what is pinned here
# is everything that does NOT need one — and specifically the properties that were learned the expensive
# way, one BLE window each:
#
#   * the ALLOWLIST refuses trigger writes and unknown opcodes. This is the safety property: op 0x08/0x09
#     persist across power cycles, so a probe that sent one would arm a recording that starts by itself
#     on every boot and removes the live stream the nightly capture depends on.
#   * a REFUSED command is recorded and the sweep continues. The device answers some writes with a
#     GATT-layer error; letting that propagate cost a window at reply 8 of 20.
#   * the plan is RESUMABLE across links, and one-shot queries come FIRST. A run that ordered the
#     plentiful queries first completed 23/28 commands and missed all four unique ones.
#   * the clock experiment RESTORES the device clock even when the run fails. Left on local civil time,
#     every device stamp the following night is off by the UTC offset — and looks plausible.
#   * `clock_verdict` distinguishes "the clock it reports" from "the clock it stamps". That distinction
#     IS the finding (brief §3); collapsing them is how a tool reports success having verified nothing.

import contextlib
import asyncio
import datetime as _dt
import json

import pytest

import polar_pmd as pmd
import probe_pmd_surface as probe


def _run(coro):
    return asyncio.run(coro)


# ── the allowlist: the safety property ───────────────────────────────────────────────────────────────


def test_trigger_writes_are_refused_by_name_and_reason():
    """0x08/0x09 persist across power cycles — the refusal must say so, not just 'denied'."""
    for op in (0x08, 0x09):
        with pytest.raises(ValueError) as e:
            probe.sweep_cmd(op)
        assert "persists across power cycles" in str(e.value)
        assert "TRIGGER" in str(e.value)


def test_an_unknown_opcode_is_assumed_to_write():
    with pytest.raises(ValueError, match="assumed to write"):
        probe.sweep_cmd(0x0B)


def test_a_known_write_op_is_refused_too():
    """START (0x02) is a real op with a real name — and still not this probe's business."""
    with pytest.raises(ValueError, match="allowlist"):
        probe.sweep_cmd(0x02, pmd.ACC)


def test_an_empty_command_is_rejected_rather_than_indexed():
    with pytest.raises(ValueError, match="empty"):
        probe._check_allowed(b"")


def test_the_offline_bit_is_what_selects_the_offline_menu():
    assert probe.sweep_cmd(0x01, pmd.ACC) == b"\x01\x02"
    assert probe.sweep_cmd(0x01, pmd.ACC, offline=True) == b"\x01\x82"
    assert probe.sweep_cmd(0x05) == b"\x05"


# ── the plan ─────────────────────────────────────────────────────────────────────────────────────────


def test_the_scarce_one_shot_queries_are_planned_first():
    """Ordering the per-measurement queries first cost all four unique answers in one window."""
    plan = probe.plan_sweep([pmd.PPG, pmd.ACC])
    assert [cmd.hex() for _, _, _, cmd in plan[:4]] == ["05", "06", "07", "0a"]


def test_every_measurement_is_asked_both_ways():
    plan = probe.plan_sweep([pmd.ACC])
    modes = [(n, m) for n, lbl, m, _ in plan if lbl == "acc"]
    assert ("GET_MEASUREMENT_SETTINGS", "online") in modes
    assert ("GET_MEASUREMENT_SETTINGS", "offline") in modes


def test_an_undocumented_type_is_labelled_by_number_not_crashed_on():
    plan = probe.plan_sweep([0x0E])
    assert any(lbl == "0x0e" for _, lbl, _, _ in plan)


def test_fold_replies_nests_per_measurement_and_decodes_status():
    rows = [
        (
            "GET_MEASUREMENT_SETTINGS",
            "acc",
            "offline",
            bytes.fromhex("f00102000000030d001a0034000101100002010800040103"),
        ),
        ("GET_MEASUREMENT_STATUS", "", "", bytes.fromhex("f005ff000002050601030e")),
        ("GET_SDK_MODE_STATUS", "", "", None),
    ]
    out = probe.fold_replies(rows)
    assert out["GET_MEASUREMENT_SETTINGS"]["acc"]["offline"]["settings"]["rate_hz"] == [13, 26, 52]
    assert out["GET_MEASUREMENT_STATUS"]["active"]["acc"] == "none"
    assert out["GET_SDK_MODE_STATUS"] == {"raw": None}


def test_a_status_reply_that_never_arrived_is_not_decoded_as_all_inactive():
    """`None` must stay None. Folding a missing reply into 'everything is off' would be a fabricated
    observation about the device."""
    out = probe.fold_replies([("GET_MEASUREMENT_STATUS", "", "", None)])
    assert "active" not in out["GET_MEASUREMENT_STATUS"]


def test_decode_settings_names_ids_and_keeps_unknown_ones():
    assert probe.decode_settings(None) == {}
    got = probe.decode_settings(bytes.fromhex("f0010100000001370001011600040104"))
    assert got == {"rate_hz": [55], "resolution_bits": [22], "channels": [4]}


def test_an_unnamed_setting_axis_is_kept_under_its_number(monkeypatch):
    monkeypatch.setattr(probe.pmd, "parse_settings_response", lambda _v: {0x77: [1]})
    assert probe.decode_settings(b"\xf0") == {"setting_0x77": [1]}


# ── the clock: the distinction that is the whole finding ─────────────────────────────────────────────


def test_device_time_converts_from_the_polar_epoch():
    assert probe.device_time(0) == _dt.datetime(2000, 1, 1)


_LOCAL = _dt.datetime(2026, 8, 2, 20, 10, 0)
_UTC = _dt.datetime(2026, 8, 3, 0, 10, 0)


def test_a_device_that_stamps_utc_is_named_as_stamping_utc():
    assert "STAMPS UTC" in probe.clock_verdict(_UTC, _UTC, _LOCAL, _UTC)


def test_a_device_that_stamps_local_is_named_as_stamping_local():
    assert "STAMPS LOCAL" in probe.clock_verdict(_LOCAL, _LOCAL, _LOCAL, _UTC)


def test_the_clock_it_reports_disagreeing_with_the_clock_it_stamps_is_called_out():
    """The measured behaviour: SET_LOCAL_TIME lands, GET_LOCAL_TIME echoes it, samples stay UTC."""
    v = probe.clock_verdict(_LOCAL, _UTC, _LOCAL, _UTC)
    assert "DISAGREES" in v and "proves nothing" in v


def test_no_sample_stamp_is_inconclusive_rather_than_a_verdict():
    assert "cannot say" in probe.clock_verdict(_UTC, None, _LOCAL, _UTC)


def test_a_host_already_on_utc_is_reported_as_indistinguishable_not_as_proof():
    v = probe.clock_verdict(None, _UTC, _UTC, _UTC)
    assert "indistinguishable" in v


def test_a_device_agreeing_with_neither_host_clock_is_named_unsynced():
    stray = _dt.datetime(2019, 1, 1)
    assert "unsynced" in probe.clock_verdict(None, stray, _LOCAL, _UTC)


def test_a_refused_write_concludes_the_clock_is_not_settable():
    out = {"set_local_time_ack": "REFUSED: PsFtpError: PS-FTP error 201"}
    assert "not settable" in probe._clock_conclusion(out)


def test_no_stamp_after_the_write_is_inconclusive_not_a_negative():
    out = {"set_local_time_ack": "accepted", "before": {"device_stamps": "x"}, "after": {"device_stamps": None}}
    assert "inconclusive" in probe._clock_conclusion(out)


def test_the_measured_case_concludes_the_sample_clock_did_not_follow():
    out = {
        "set_local_time_ack": "accepted",
        "before": {"device_stamps": "2026-08-03T00:09:56"},
        "after": {
            "device_stamps": "2026-08-03T00:10:19",
            "device_reports": "2026-08-02T20:10:05",
            "verdict": "device STAMPS UTC — and GET_LOCAL_TIME DISAGREES with the stamps",
        },
    }
    assert "does not follow" in probe._clock_conclusion(out)


def test_a_sample_clock_that_did_move_is_reported_as_settable():
    out = {
        "set_local_time_ack": "accepted",
        "before": {"device_stamps": "2026-08-03T00:09:56", "host_utc": "2026-08-03T00:09:56"},
        "after": {
            "device_stamps": "2026-08-02T20:10:19",
            "host_utc": "2026-08-03T00:10:19",
            "device_reports": None,
            "verdict": "device STAMPS LOCAL CIVIL time",
        },
    }
    assert "settable" in probe._clock_conclusion(out)


def test_an_unmoved_clock_falls_through_to_the_observed_verdict():
    out = {
        "set_local_time_ack": "accepted",
        "before": {"device_stamps": "2026-08-03T00:10:19", "host_utc": "2026-08-03T00:10:19"},
        "after": {
            "device_stamps": "2026-08-03T00:10:19",
            "host_utc": "2026-08-03T00:10:19",
            "device_reports": None,
            "verdict": "device STAMPS UTC",
        },
    }
    got = probe._clock_conclusion(out)
    assert "unchanged" in got and "STAMPS UTC" in got


# ── the control point ────────────────────────────────────────────────────────────────────────────────


class _FakeClient:
    """A control point that answers from a queue. `refuse_after` reproduces the device going deaf.

    IT RECORDS WHICH CHARACTERISTIC AND WHICH WRITE MODE IT WAS HANDED, and that is not bookkeeping —
    it is the difference between a test and a shape. The first version ignored both, so mutating
    `write_gatt_char(pmd.PMD_CONTROL, cmd, response=True)` into `write_gatt_char(None, cmd,
    response=False)` left all 73 tests green: a probe writing every command to the wrong
    characteristic, unacknowledged, would have passed. Mutation found it; coverage never could."""

    def __init__(self, replies=(), refuse_after=None, reads=None):
        self.replies, self.writes, self._cb = list(replies), [], None
        self.refuse_after, self.reads = refuse_after, reads or {}
        self.is_connected, self.disconnected = True, False
        self.notified, self.stopped_notify, self.write_calls = [], [], []

    async def start_notify(self, char, cb):
        self.notified.append(char)
        self._cb = cb

    async def stop_notify(self, char):
        self.stopped_notify.append(char)

    async def connect(self):
        pass

    async def disconnect(self):
        self.disconnected = True

    async def read_gatt_char(self, uuid):
        val = self.reads.get(uuid)
        if isinstance(val, Exception):
            raise val
        if val is None:
            raise RuntimeError("no such characteristic")
        return bytearray(val)

    async def write_gatt_char(self, char, data, response=False):
        self.write_calls.append((char, bytes(data), response))
        if self.refuse_after is not None and len(self.writes) >= self.refuse_after:
            raise RuntimeError("GATT Protocol Error: Unlikely Error")
        self.writes.append(bytes(data))
        reply = self.replies.pop(0) if self.replies else None
        if reply is not None and self._cb:
            self._cb(0, bytearray(reply))


@pytest.fixture(autouse=True)
def _no_pacing_delay(monkeypatch):
    """The 0.25 s inter-command gap is real behaviour, not something to sit through 40 times."""
    real = asyncio.sleep

    async def quick(d):
        await real(0)

    monkeypatch.setattr(probe.asyncio, "sleep", quick)


@pytest.fixture(autouse=True)
def _short_reply_wait(monkeypatch):
    """A fake with no more answers makes `send` wait its real 6 s. A mutant that sends commands again meets
    that wait many times, so mutmut called it a timeout and no test judged it."""
    real = asyncio.wait_for

    async def short(aw, timeout):
        return await real(aw, min(timeout, 0.02))

    monkeypatch.setattr(probe.asyncio, "wait_for", short)


def test_a_reply_is_paired_with_its_command():
    c = _FakeClient([b"\xf0\x05\x00"])
    cp = probe.Control(c)
    _run(cp.start())
    assert _run(cp.send(b"\x05")) == b"\xf0\x05\x00"
    assert cp.transcript == [{"sent": "05", "reply": "f00500"}]


def test_a_refused_write_is_recorded_and_does_not_raise():
    """The property that turned a dead window into a usable transcript."""
    c = _FakeClient(refuse_after=0)
    cp = probe.Control(c)
    _run(cp.start())
    assert _run(cp.send(b"\x05")) is None
    assert cp.errors == ["05"]
    assert "Unlikely Error" in cp.transcript[0]["refused"]


def test_a_timeout_yields_none_rather_than_hanging():
    cp = probe.Control(_FakeClient())
    _run(cp.start())
    assert _run(cp.send(b"\x05", timeout=0.01)) is None
    assert cp.transcript[0]["reply"] is None


def test_a_stale_reply_is_not_returned_as_the_next_commands_answer():
    c = _FakeClient([b"\xf0\x05\x00"])
    cp = probe.Control(c)
    _run(cp.start())
    cp.q.put_nowait(b"\xff\xff")  # leftover from a timed-out command
    assert _run(cp.send(b"\x05")) == b"\xf0\x05\x00"


# ── link handling ────────────────────────────────────────────────────────────────────────────────────


def _settings_unanswered(monkeypatch):
    """`Control.send` returns None IMMEDIATELY instead of after its 6.0 s timeout — the same outcome the
    wait already produced, reached without the wait.

    MEASURED 2026-10-05: three `sample_stamp` tests cost 6.00, 6.01 and 6.01 s of this file's 18.06 s, and
    none of them was waiting on the frame. `sample_stamp` asks for settings first
    (`cp.send(sweep_cmd(OP_GET_SETTINGS, meas))`, no explicit timeout → `Control.send`'s default 6.0), the
    fake client queues no reply, and the call times out and returns None — after which
    `pmd.build_start(meas, None-ish) or pmd.START.get(meas)` takes the fallback and the test proceeds.

    ⚠️ THE PATH IS UNCHANGED, WHICH IS THE WHOLE POINT. `send` returned None before and returns None now,
    so the settings-unavailable fallback is still the branch under test — this removes 18 s of waiting for
    an answer the fixture was never going to give, and removes nothing else. `Control.send`'s own timeout
    behaviour keeps its dedicated tests (`test_a_timeout_yields_none_rather_than_hanging` and siblings,
    0.01 s each), which is where it belongs: a test about a sample stamp should not be paying to re-prove
    a control timeout."""

    async def send(_self, _cmd, timeout=0.0):
        return None

    monkeypatch.setattr(probe.Control, "send", send)


def _patch_scan(monkeypatch, results):
    """results: a list consumed one per scan; an item of None means 'not seen this time'."""
    seq = list(results)

    async def find(_addr, timeout=0):
        return seq.pop(0) if seq else None

    monkeypatch.setattr(probe.BleakScanner, "find_device_by_address", find)


def test_a_scan_retries_before_declaring_the_device_absent(monkeypatch):
    _patch_scan(monkeypatch, [None, None, "dev"])
    assert _run(probe._find("AA:BB")) == "dev"


def test_a_device_that_never_advertises_is_reported_absent(monkeypatch):
    _patch_scan(monkeypatch, [None, None, None])
    assert _run(probe._find("AA:BB")) is None


def test_a_link_that_connects_but_is_already_down_is_retried(monkeypatch):
    """Measured: `async with BleakClient(...)` entered and the next call raised 'Not connected'."""
    dead, live = _FakeClient(), _FakeClient()
    dead.is_connected = False
    made = iter([dead, live])
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: next(made))

    async def use():
        async with probe._client("dev", None) as c:
            return c

    assert _run(use()) is live
    assert dead.disconnected


def test_a_connect_that_raises_is_retried_then_reported(monkeypatch):
    class _Boom(_FakeClient):
        async def connect(self):
            raise RuntimeError("le-connection-abort-by-local")

    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _Boom())

    async def use():
        async with probe._client("dev", None):
            pass  # pragma: no cover — the connect never succeeds

    with pytest.raises(RuntimeError, match="could not hold a link"):
        _run(use())


def test_an_adapter_is_passed_the_supported_way_not_the_deprecated_one(monkeypatch):
    """`adapter=` is deprecated AND ignored; passing it silently used the wrong radio."""
    seen = {}

    def make(dev, **kw):
        seen.update(kw)
        return _FakeClient()

    monkeypatch.setattr(probe, "BleakClient", make)

    async def use():
        async with probe._client("dev", "hci2"):
            pass

    _run(use())
    assert seen == {"bluez": {"adapter": "hci2"}}


def test_a_teardown_failure_does_not_mask_the_result(monkeypatch):
    class _BadExit(_FakeClient):
        async def disconnect(self):
            raise RuntimeError("already gone")

    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _BadExit())

    async def use():
        async with probe._client("dev", None) as c:
            return c

    assert _run(use()) is not None


# ── identity / features ──────────────────────────────────────────────────────────────────────────────


def test_identity_reports_a_missing_characteristic_rather_than_failing_the_run():
    c = _FakeClient(reads={probe.DIS["model"]: b"INW4J\x00"})
    got = _run(probe.read_identity(c))
    assert got["model"] == "INW4J"
    assert "unavailable" in got["manufacturer"]
    assert "unavailable" in got["battery_pct"]


def test_a_non_text_characteristic_is_reported_as_hex():
    c = _FakeClient(reads={probe.DIS["serial"]: b"\xff\xfe"})
    assert _run(probe.read_identity(c))["serial"] == "fffe"


def test_the_battery_level_is_read_as_a_number():
    c = _FakeClient(reads={probe.BATTERY: bytes([96])})
    assert _run(probe.read_identity(c))["battery_pct"] == 96


def test_the_feature_bitmask_names_known_types_and_numbers_unknown_ones():
    c = _FakeClient(reads={pmd.PMD_CONTROL: bytes.fromhex("0f6e620000")})
    got = _run(probe.read_features(c))
    assert got["supported_ids"] == [1, 2, 3, 5, 6, 9, 13, 14]
    assert "ppg" in got["supported"] and "type_0x0e" in got["supported"]


def test_an_unreadable_feature_bitmask_is_an_error_field_not_an_exception():
    assert "unavailable" in _run(probe.read_features(_FakeClient()))["error"]


# ── execute_plan: resumability ───────────────────────────────────────────────────────────────────────


def test_a_sweep_resumes_on_a_fresh_link_at_the_command_that_failed(monkeypatch):
    """The property the whole design exists for: a dead link costs one command, not the whole run."""
    first, second = _FakeClient([b"\xf0\x05\x00"], refuse_after=1), _FakeClient([b"\xf0\x06\x00"] * 9)
    made = iter([first, second])
    _patch_scan(monkeypatch, ["dev", "dev", "dev"])
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: next(made))
    out: dict = {}
    plan = probe.plan_sweep([])  # the four one-shot queries only
    rows = _run(probe.execute_plan("AA:BB", None, plan, out))
    assert len(rows) == len(plan), "the sweep did not finish on the second link"
    assert out["links_used"] == 2
    assert out["commands_completed"] == "4/4"
    assert out["gatt_refused"], "the refusal must still be recorded, not silently retried away"


def test_a_device_that_stops_advertising_mid_sweep_says_how_far_it_got(monkeypatch):
    _patch_scan(monkeypatch, [None, None, None])
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert "0/4" in out["sweep_note"]


def test_identity_is_read_on_its_own_link_after_the_sweep(monkeypatch):
    sweep_c = _FakeClient([b"\xf0\x05\x00"] * 9)
    id_c = _FakeClient(reads={probe.DIS["model"]: b"INW4J"})
    made = iter([sweep_c, id_c])
    _patch_scan(monkeypatch, ["dev", "dev"])
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: next(made))
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert out["identity"]["model"] == "INW4J"
    assert sweep_c is not id_c


def test_a_failed_identity_link_does_not_discard_the_sweep(monkeypatch):
    made = iter([_FakeClient([b"\xf0\x05\x00"] * 9)])

    def make(dev, **kw):
        try:
            return next(made)
        except StopIteration:
            raise RuntimeError("link gone") from None

    _patch_scan(monkeypatch, ["dev", "dev"])
    monkeypatch.setattr(probe, "BleakClient", make)
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert out["commands_completed"] == "4/4"
    assert "error" in out["identity"]


def test_identity_is_skipped_when_the_device_has_gone(monkeypatch):
    _patch_scan(monkeypatch, ["dev"] + [None] * 6)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _FakeClient([b"\xf0\x05\x00"] * 9))
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert "identity" not in out


# ── the sample stamp ─────────────────────────────────────────────────────────────────────────────────


def _acc_frame(sensor_ns: int, n: int = 1) -> bytes:
    """One type-1 ACC frame. `sensor_ns` is the stamp of its LAST sample — the PMD header carries the
    frame's tail and `decode_frame` back-times the rest — so `n > 1` is what makes the frame's first
    and last sample two different instants, and the only way a test can see which one is read."""
    import struct

    body = b"".join(struct.pack("<hhh", i, 0, 1000) for i in range(n))
    return bytes([pmd.ACC]) + struct.pack("<Q", sensor_ns) + b"\x01" + body


def test_a_sample_stamp_comes_from_the_device_clock_not_the_host(monkeypatch):
    ns = 835_228_200_000_000_000
    c = _FakeClient([bytes.fromhex("f001020000000134000101100002010800040103")])
    _patch_scan(monkeypatch, ["dev"])
    _settings_unanswered(monkeypatch)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)

    async def notify(char, cb):
        if char == pmd.PMD_DATA:
            asyncio.get_running_loop().call_soon(cb, 0, bytearray(_acc_frame(ns)))

    monkeypatch.setattr(c, "start_notify", notify)
    assert _run(probe.sample_stamp("AA:BB", None)) == probe.device_time(ns)


def test_a_missing_device_yields_no_stamp(monkeypatch):
    _patch_scan(monkeypatch, [None, None, None])
    assert _run(probe.sample_stamp("AA:BB", None)) is None


def test_no_start_command_yields_no_stamp(monkeypatch):
    c = _FakeClient([b"\xf0\x01\x02\x00\x00"])
    _patch_scan(monkeypatch, ["dev"])
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)
    monkeypatch.setattr(probe.pmd, "build_start", lambda *a, **k: None)
    monkeypatch.setattr(probe.pmd, "START", {})
    assert _run(probe.sample_stamp("AA:BB", None)) is None


def test_a_stream_that_never_delivers_yields_no_stamp_and_still_stops(monkeypatch):
    c = _FakeClient([bytes.fromhex("f0010200000001340001011000020108000401 03".replace(" ", ""))])
    _patch_scan(monkeypatch, ["dev"])
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)
    assert _run(probe.sample_stamp("AA:BB", None, timeout=0.01)) is None
    assert any(w == pmd.stop_cmd(pmd.ACC) for w in c.writes), "the stream was left running"


def test_an_empty_frame_yields_no_stamp(monkeypatch):
    c = _FakeClient([bytes.fromhex("f001020000000134000101100002010800040103")])
    _patch_scan(monkeypatch, ["dev"])
    _settings_unanswered(monkeypatch)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)

    async def notify(char, cb):
        if char == pmd.PMD_DATA:
            asyncio.get_running_loop().call_soon(cb, 0, bytearray(_acc_frame(0)))

    monkeypatch.setattr(c, "start_notify", notify)
    monkeypatch.setattr(probe.pmd, "decode_frame", lambda *a, **k: (pmd.ACC, []))
    assert _run(probe.sample_stamp("AA:BB", None)) is None


# ── the clock experiment: the restore is the point ───────────────────────────────────────────────────


class _FakeFs:
    """A PS-FTP session standing in for PolarPsFtp — it owns its own link, so it is patched wholesale."""

    calls: list = []

    def __init__(self, reported=None, set_raises=None, restore_raises=None):
        self.reported, self.set_raises, self.restore_raises = reported, set_raises, restore_raises

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get_local_time(self):
        return self.reported

    async def set_local_time(self, when=None, tz_offset_min=None):
        _FakeFs.calls.append((when, tz_offset_min))
        if when is None and self.restore_raises:
            raise self.restore_raises
        if when is not None and self.set_raises:
            raise self.set_raises


def _patch_clock(monkeypatch, fs, stamps):
    _FakeFs.calls = []
    monkeypatch.setattr(probe.psftp, "PolarPsFtp", lambda addr, adapter=None: fs)
    seq = list(stamps)

    async def stamp(*a, **k):
        return seq.pop(0) if seq else None

    monkeypatch.setattr(probe, "sample_stamp", stamp)


def test_the_measured_result_the_write_lands_and_the_sample_clock_ignores_it(monkeypatch):
    fs = _FakeFs(reported=_LOCAL)
    _patch_clock(monkeypatch, fs, [_UTC, _UTC])
    out = _run(probe.clock_experiment("AA:BB", None))
    assert out["set_local_time_ack"] == "accepted"
    assert "does not follow" in out["conclusion"]
    assert out["restored"].startswith("device returned")
    assert _FakeFs.calls[-1] == (None, None), "the restore must use the daemon's UTC default"


def test_the_true_offset_is_written_not_zero(monkeypatch):
    """capture.py writes tz_offset=0 with a UTC value on purpose; the EXPERIMENT must not copy that,
    or it tests nothing."""
    _patch_clock(monkeypatch, _FakeFs(reported=_LOCAL), [_UTC, _UTC])
    out = _run(probe.clock_experiment("AA:BB", None))
    expect = _dt.datetime.now().astimezone().utcoffset()
    assert out["wrote"]["tz_offset_min"] == int(expect.total_seconds() // 60)


def test_a_refused_write_is_reported_as_refused_not_as_a_negative_result(monkeypatch):
    _patch_clock(monkeypatch, _FakeFs(reported=None, set_raises=probe.psftp.PsFtpError(201)), [_UTC, _UTC])
    out = _run(probe.clock_experiment("AA:BB", None))
    assert out["set_local_time_ack"].startswith("REFUSED")
    assert "not settable" in out["conclusion"]


def test_the_device_is_restored_even_when_the_run_fails_after_the_write(monkeypatch):
    """The property that matters most here. A probe that wanders off and leaves the armband on local
    civil time shifts every device stamp the following night by the UTC offset — plausibly."""
    fs = _FakeFs(reported=_LOCAL)
    _FakeFs.calls = []
    monkeypatch.setattr(probe.psftp, "PolarPsFtp", lambda addr, adapter=None: fs)
    calls = {"n": 0}

    async def stamp(*a, **k):
        calls["n"] += 1
        if calls["n"] > 1:
            raise RuntimeError("link dropped after the write")
        return _UTC

    monkeypatch.setattr(probe, "sample_stamp", stamp)
    with pytest.raises(RuntimeError):
        _run(probe.clock_experiment("AA:BB", None))
    assert (None, None) in _FakeFs.calls, "no restore after the failure"


def test_a_failed_restore_says_so_loudly(monkeypatch):
    _patch_clock(monkeypatch, _FakeFs(reported=_LOCAL, restore_raises=RuntimeError("gone")), [_UTC, _UTC])
    out = _run(probe.clock_experiment("AA:BB", None))
    assert "RESTORE FAILED" in out["restored"]
    assert "re-run the daemon's clock sync" in out["restored"]


def test_the_psftp_wrappers_use_their_own_session(monkeypatch):
    fs = _FakeFs(reported=_LOCAL)
    _FakeFs.calls = []
    monkeypatch.setattr(probe.psftp, "PolarPsFtp", lambda addr, adapter=None: fs)
    assert _run(probe._get_local_time("AA:BB", None)) == _LOCAL
    _run(probe._set_local_time("AA:BB", None, _LOCAL, -240))
    assert _FakeFs.calls == [(_LOCAL, -240)]


# ── run() and the CLI ────────────────────────────────────────────────────────────────────────────────


def test_a_missing_device_is_reported_rather_than_crashing(monkeypatch):
    _patch_scan(monkeypatch, [None] * 9)
    out = _run(probe.run("AA:BB", None, False))
    assert "not found" in out["error"]


def test_the_trigger_ops_are_named_in_every_report_as_not_sent(monkeypatch):
    _patch_scan(monkeypatch, [None] * 9)
    out = _run(probe.run("AA:BB", None, False))
    assert set(out["not_sent"]) == {"0x08", "0x09"}


def test_a_sweep_failure_does_not_cancel_the_clock_experiment(monkeypatch):
    async def boom(*a, **k):
        raise RuntimeError("device wandered off")

    async def clock(*a, **k):
        return {"conclusion": "measured anyway"}

    monkeypatch.setattr(probe, "_sweep_phase", boom)
    monkeypatch.setattr(probe, "clock_experiment", clock)
    out = _run(probe.run("AA:BB", None, True))
    assert "wandered off" in out["sweep_error"]
    assert out["clock_experiment"]["conclusion"] == "measured anyway"


def test_a_clock_failure_is_recorded_rather_than_raised(monkeypatch):
    async def ok(*a, **k):
        return None

    async def boom(*a, **k):
        raise RuntimeError("no link")

    monkeypatch.setattr(probe, "_sweep_phase", ok)
    monkeypatch.setattr(probe, "clock_experiment", boom)
    out = _run(probe.run("AA:BB", None, True))
    assert "no link" in out["clock_experiment"]["error"]


def test_clock_only_does_not_spend_the_window_on_the_sweep(monkeypatch):
    """Three windows in a row were lost to the sweep's timeout before the clock leg was reached."""
    called = {"sweep": False}

    async def sweep(*a, **k):
        called["sweep"] = True  # pragma: no cover — must not run

    async def clock(*a, **k):
        return {"conclusion": "x"}

    monkeypatch.setattr(probe, "_sweep_phase", sweep)
    monkeypatch.setattr(probe, "clock_experiment", clock)
    _run(probe.run("AA:BB", None, True, do_sweep=False))
    assert called["sweep"] is False


def test_the_feature_read_is_retried_because_the_plan_is_built_from_it(monkeypatch):
    """One lost feature read silently demoted a sweep to the fallback type list — the one list that
    cannot contain a type we do not already know about."""
    bad, good = _FakeClient(), _FakeClient(reads={pmd.PMD_CONTROL: bytes.fromhex("0f6e620000")})
    made = iter([bad, good])
    _patch_scan(monkeypatch, ["dev"] * 6)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: next(made))

    async def noop(*a, **k):
        return []

    monkeypatch.setattr(probe, "execute_plan", noop)
    out: dict = {}
    _run(probe._sweep_phase("AA:BB", None, out, False))
    assert set(out["flag_bits"]) == {"0x09", "0x0d", "0x0e"}


def test_a_lost_feature_read_falls_back_and_says_that_it_did(monkeypatch):
    _patch_scan(monkeypatch, ["dev"] * 6)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _FakeClient())

    async def noop(*a, **k):
        return []

    monkeypatch.setattr(probe, "execute_plan", noop)
    out: dict = {}
    _run(probe._sweep_phase("AA:BB", None, out, False))
    assert "feature bitmask unavailable" in out["features"]["note"]
    assert out["measurement_types_swept"] == [pmd.MEAS_NAME[m] for m in sorted(pmd.MEAS_NAME)]


def test_flag_bits_are_named_by_what_they_are_not_left_as_a_mystery(monkeypatch):
    """0x09/0x0D/0x0E are MODES, not measurements — webmon.py:606 knew this before the sweep did, and a
    test already pinned it. The probe reporting them as unknown turned settled knowledge back into an
    open question, which is worse than not having asked."""
    _patch_scan(monkeypatch, ["dev"] * 6)
    monkeypatch.setattr(
        probe, "BleakClient", lambda dev, **kw: _FakeClient(reads={pmd.PMD_CONTROL: bytes.fromhex("0f6e620000")})
    )

    async def noop(*a, **k):
        return []

    monkeypatch.setattr(probe, "execute_plan", noop)
    out: dict = {}
    _run(probe._sweep_phase("AA:BB", None, out, False))
    assert out["flag_bits"] == {"0x09": "SDK_MODE", "0x0d": "OFFLINE_RECORDING", "0x0e": "OFFLINE_HR"}


def test_a_flag_bit_we_cannot_name_is_still_reported(monkeypatch):
    """A future firmware may set a bit this table does not know. Dropping it would hide exactly the
    thing worth noticing."""
    _patch_scan(monkeypatch, ["dev"] * 6)
    monkeypatch.setattr(
        probe, "BleakClient", lambda dev, **kw: _FakeClient(reads={pmd.PMD_CONTROL: bytes.fromhex("0f0080")})
    )

    async def noop(*a, **k):
        return []

    monkeypatch.setattr(probe, "execute_plan", noop)
    out: dict = {}
    _run(probe._sweep_phase("AA:BB", None, out, False))
    assert out["flag_bits"] == {"0x0f": "unrecognised"}


def test_the_flag_names_must_not_leak_into_MEAS_NAME():
    """webmon decides what is capturable with `not startswith('0x')`, so naming these in pmd.MEAS_NAME
    would offer three MODES to the user as capturable streams. The separate table IS the safeguard."""
    for bit in probe.FLAG_NAME:
        assert bit not in pmd.MEAS_NAME, f"{bit:#04x} became a measurement name — webmon will offer it"


def test_undocumented_types_are_only_swept_when_asked_for(monkeypatch):
    _patch_scan(monkeypatch, ["dev"] * 6)
    monkeypatch.setattr(
        probe, "BleakClient", lambda dev, **kw: _FakeClient(reads={pmd.PMD_CONTROL: bytes.fromhex("0f6e620000")})
    )

    async def noop(*a, **k):
        return []

    monkeypatch.setattr(probe, "execute_plan", noop)
    off: dict = {}
    _run(probe._sweep_phase("AA:BB", None, off, False))
    assert "0x0e" not in off["measurement_types_swept"]
    on: dict = {}
    _run(probe._sweep_phase("AA:BB", None, on, True))
    assert "0x0e" in on["measurement_types_swept"]


def test_a_device_that_never_appears_stops_the_sweep_phase(monkeypatch):
    _patch_scan(monkeypatch, [None] * 9)
    out: dict = {}
    _run(probe._sweep_phase("AA:BB", None, out, False))
    assert "not found" in out["error"]


def test_main_writes_the_json_and_reports_success(monkeypatch, capsys, tmp_path):
    async def fake(*a, **k):
        return {"control_point": {}}

    monkeypatch.setattr(probe, "run", fake)
    path = tmp_path / "out.json"
    assert probe.main(["--address", "AA:BB", "--json", str(path)]) == 0
    assert "control_point" in path.read_text()
    assert "control_point" in capsys.readouterr().out


@pytest.mark.parametrize("partial", ["error", "sweep_error", "sweep_note"])
def test_a_partial_sweep_exits_nonzero(monkeypatch, capsys, partial):
    """`sweep_error` used to leave the status at 0 — a run that collected nothing reported success to
    the shell, which is the one signal an operator actually reads."""

    async def fake(*a, **k):
        return {partial: "link died"}

    monkeypatch.setattr(probe, "run", fake)
    assert probe.main(["--address", "AA:BB"]) == 1
    capsys.readouterr()


def test_a_crash_still_hands_over_what_it_collected(monkeypatch, capsys):
    """Getting the link at all costs a daemon stop; dying at reply 30 of 40 must not throw away 29."""
    probe.PARTIAL.clear()
    probe.PARTIAL["transcript"] = [{"sent": "05", "reply": "f00500"}]

    async def boom(*a, **k):
        raise RuntimeError("link died")

    monkeypatch.setattr(probe, "run", boom)
    assert probe.main(["--address", "AA:BB"]) == 1
    assert "f00500" in capsys.readouterr().out


def _record_run(monkeypatch, result=None):
    """Replace `run` with a fake that keeps the exact call. `main` is the only reader of the flags, so a
    flag that it drops or swaps shows only in this call."""
    calls: list = []

    async def fake(*a, **k):
        calls.append((a, k))
        return result if result is not None else {}

    monkeypatch.setattr(probe, "run", fake)
    return calls


@pytest.mark.parametrize(
    "flags, call",
    [
        ([], (("AA:BB", None, False, False), {"do_sweep": True})),
        (["--adapter", "hci1"], (("AA:BB", "hci1", False, False), {"do_sweep": True})),
        (["--clock-experiment"], (("AA:BB", None, True, False), {"do_sweep": True})),
        (["--clock-only"], (("AA:BB", None, True, False), {"do_sweep": False})),
        (["--include-flag-bits"], (("AA:BB", None, False, True), {"do_sweep": True})),
    ],
)
def test_each_flag_reaches_the_run_it_names(monkeypatch, capsys, flags, call):
    calls = _record_run(monkeypatch)
    assert probe.main(["--address", "AA:BB", *flags]) == 0
    capsys.readouterr()
    assert calls == [call]


def test_a_run_with_no_address_is_refused_before_any_link(monkeypatch, capsys):
    calls = _record_run(monkeypatch)
    with pytest.raises(SystemExit) as stop:
        probe.main([])
    assert stop.value.code == 2
    assert "--address" in capsys.readouterr().err
    assert calls == []


def test_the_help_names_what_each_flag_does_to_the_device(capsys):
    """`--clock-experiment` WRITES to the device. The help is where an operator learns that first."""
    with pytest.raises(SystemExit) as stop:
        probe.main(["--help"])
    assert stop.value.code == 0
    text = " ".join(capsys.readouterr().out.split())
    for part in (
        "Sweep the documented Polar PMD command surface (read-only)",
        "WRITES the device clock (and restores it)",
        "also ask the documented READ ops",
        "skip the sweep and run ONLY the clock experiment",
        "also write the full record here",
    ):
        assert part in text


def test_the_record_is_written_as_printed_and_keeps_a_value_json_cannot_hold(monkeypatch, capsys, tmp_path):
    result = {"reply": {"raw": b"\xf0"}}
    _record_run(monkeypatch, result)
    path = tmp_path / "record.json"
    assert probe.main(["--address", "AA:BB", "--json", str(path)]) == 0
    text = '{\n  "reply": {\n    "raw": "b\'\\\\xf0\'"\n  }\n}\n'
    assert capsys.readouterr().out == text
    assert path.read_text() == text


def test_a_crash_record_names_the_exception_and_the_partial_replies(monkeypatch, capsys):
    probe.PARTIAL.clear()
    probe.PARTIAL["transcript"] = [{"sent": "05"}]

    async def boom(*a, **k):
        raise RuntimeError("link died")

    monkeypatch.setattr(probe, "run", boom)
    assert probe.main(["--address", "AA:BB"]) == 1
    record = json.loads(capsys.readouterr().out)
    assert record == {"error": "RuntimeError: link died", "partial": {"transcript": [{"sent": "05"}]}}


def test_a_device_that_refuses_every_link_costs_six_sweep_links_and_no_more(monkeypatch):
    """Each link costs a daemon stop some of its window, so the default budget is a promise.
    The last link of the seven is the identity read, which takes its own link after the sweep."""
    links: list = []

    def client(dev, **kw):
        links.append(dev)
        return _FakeClient(refuse_after=0)

    _patch_scan(monkeypatch, ["dev"] * 20)
    monkeypatch.setattr(probe, "BleakClient", client)
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), {}))
    assert len(links) == 6 + 1


# ── the last three arms: exhaustion, a doubly-failed teardown, a second frame ────────────────────────


def test_a_link_that_is_down_and_will_not_close_is_still_retried(monkeypatch):
    """Both halves fail: the client reports itself disconnected AND refuses to disconnect. Neither may
    abort the retry — the teardown of a link we already know is dead cannot be the thing that stops us
    taking a new one."""

    class _Zombie(_FakeClient):
        def __init__(self):
            super().__init__()
            self.is_connected = False

        async def disconnect(self):
            raise RuntimeError("already gone")

    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _Zombie())

    async def use():
        async with probe._client("dev", None, attempts=2):
            pass  # pragma: no cover — never connects

    with pytest.raises(RuntimeError, match="already down"):
        _run(use())


def test_a_sweep_that_never_progresses_gives_up_after_its_link_budget(monkeypatch):
    """Every write refused on every link. The run must END — bounded by max_links — and still report
    exactly how far it got, rather than looping on a device that will not answer."""
    _patch_scan(monkeypatch, ["dev"] * 12)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _FakeClient(refuse_after=0))
    out: dict = {}
    rows = _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out, max_links=3))
    assert rows == []
    assert out["commands_completed"] == "0/4"
    assert out["links_used"] == 3
    assert out["sweep_note"] == "3 links used, 4 commands with no verdict"
    assert out["commands_refused"] == []


def test_only_the_first_frame_is_kept_as_the_sample_stamp(monkeypatch):
    """A stream delivers frames continuously; the experiment wants ONE. Taking the latest instead would
    make the stamp depend on how long teardown happened to take."""
    first, second = 835_228_200_000_000_000, 835_228_299_000_000_000
    c = _FakeClient([bytes.fromhex("f001020000000134000101100002010800040103")])
    _patch_scan(monkeypatch, ["dev"])
    _settings_unanswered(monkeypatch)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)

    async def notify(char, cb):
        if char == pmd.PMD_DATA:
            loop = asyncio.get_running_loop()
            loop.call_soon(cb, 0, bytearray(_acc_frame(first)))
            loop.call_soon(cb, 0, bytearray(_acc_frame(second)))

    monkeypatch.setattr(c, "start_notify", notify)
    assert _run(probe.sample_stamp("AA:BB", None)) == probe.device_time(first)


# ── what the fakes are handed: the family mutation exposed ───────────────────────────────────────────
#
# Every test below exists because a mutant survived 73 green tests at 100% statement+branch coverage.
# The shared defect was that the doubles accepted anything, so substituting an argument for `None`,
# dropping it, or flipping a write from acknowledged to fire-and-forget changed nothing any assertion
# could see. Coverage cannot find this; only mutation can.


def test_every_control_command_is_written_to_the_control_point_with_acknowledgement():
    """`response=True` is not decoration: an unacknowledged control-point write can be dropped by the
    stack, and the probe would then wait its full timeout for a reply to a command never delivered."""
    c = _FakeClient([b"\xf0\x05\x00"])
    cp = probe.Control(c)
    _run(cp.start())
    _run(cp.send(b"\x05"))
    assert c.notified == [pmd.PMD_CONTROL], "the control point was not the subscribed characteristic"
    assert c.write_calls == [(pmd.PMD_CONTROL, b"\x05", True)]


def test_the_sweep_writes_only_to_the_control_point(monkeypatch):
    _patch_scan(monkeypatch, ["dev"] * 8)
    c = _FakeClient([b"\xf0\x05\x00"] * 9)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), {}))
    assert {ch for ch, _, _ in c.write_calls} == {pmd.PMD_CONTROL}
    assert all(resp is True for _, _, resp in c.write_calls)


def test_the_sample_stamp_is_the_LAST_sample_IN_the_frame_not_the_first(monkeypatch):
    """WHICH SAMPLE, not which frame. `test_only_the_first_frame_is_kept_as_the_sample_stamp` next door
    pins the frame and its name reads as though it pinned both — and every fake frame in this file
    carried exactly ONE sample, so `samples[-1]` → `samples[0]` survived the whole module (measured
    2026-10-05: planted, 85 passed).

    The choice is not arbitrary. A PMD frame's header stamp IS its last sample, and the last sample is
    the instant closest to the frame leaving the device, which is the quantity the clock experiment
    compares against the host. Reading the first would shift every device stamp by the frame's own
    span — at 52 Hz and 9 samples, ~173 ms — as a CONSTANT offset, the shape least likely to look
    wrong in a result and most likely to be read as a real device-versus-host divergence."""
    ns = 835_228_200_000_000_000
    frame = _acc_frame(ns, n=4)
    c = _FakeClient([bytes.fromhex("f001020000000134000101100002010800040103")])
    _patch_scan(monkeypatch, ["dev"])
    _settings_unanswered(monkeypatch)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)

    async def notify(char, cb):
        if char == pmd.PMD_DATA:
            asyncio.get_running_loop().call_soon(cb, 0, bytearray(frame))

    monkeypatch.setattr(c, "start_notify", notify)
    got = _run(probe.sample_stamp("AA:BB", None))
    assert got == probe.device_time(ns)
    # NOT VACUOUS, asserted rather than assumed: the frame has to decode to four samples spanning two
    # distinct instants, or the line above would pass against a stamp read from either end.
    _m, samples = pmd.decode_frame(frame, _dt.datetime.now())
    assert len(samples) == 4
    assert samples[0].sensor_ns != samples[-1].sensor_ns
    assert got != probe.device_time(samples[0].sensor_ns), "reading the frame's FIRST sample shifts every stamp"


def test_the_sample_stamp_subscribes_to_the_DATA_characteristic_and_unsubscribes(monkeypatch):
    """Commands go to the control point; samples arrive on PMD_DATA. Confusing the two is a whole class
    of silent failure, and `stop_notify` on the wrong one leaves a stream feeding a dead callback."""
    c = _FakeClient([bytes.fromhex("f001020000000134000101100002010800040103")])
    _patch_scan(monkeypatch, ["dev"])
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)
    _run(probe.sample_stamp("AA:BB", None, timeout=0.01))
    assert pmd.PMD_CONTROL in c.notified and pmd.PMD_DATA in c.notified
    assert c.stopped_notify == [pmd.PMD_DATA]
    assert {ch for ch, _, _ in c.write_calls} == {pmd.PMD_CONTROL}


def test_the_stream_is_stopped_before_it_is_started_and_again_afterwards(monkeypatch):
    """Both stops matter, for different reasons: the first clears a stale stream that would answer
    `already_streaming` and deliver nothing; the second is the teardown."""
    c = _FakeClient([bytes.fromhex("f001020000000134000101100002010800040103")])
    _patch_scan(monkeypatch, ["dev"])
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: c)
    _run(probe.sample_stamp("AA:BB", None, timeout=0.01))
    stops = [i for i, w in enumerate(c.writes) if w == pmd.stop_cmd(pmd.ACC)]
    starts = [i for i, w in enumerate(c.writes) if w and w[0] == 0x02]
    assert len(stops) == 2, f"expected a stop either side of the start, got {c.writes}"
    assert starts and stops[0] < starts[0] < stops[1]


def test_the_clock_leg_addresses_the_device_it_was_asked_about(monkeypatch):
    """Each step opens its own link. Passing the wrong address — or dropping the adapter — would probe a
    different device, or the wrong radio, and still produce a confident verdict."""
    seen = {"psftp": [], "stamp": []}
    fs = _FakeFs(reported=_LOCAL)
    _FakeFs.calls = []

    def make_fs(addr, adapter=None):
        seen["psftp"].append((addr, adapter))
        return fs

    monkeypatch.setattr(probe.psftp, "PolarPsFtp", make_fs)

    async def stamp(address, adapter, meas=pmd.ACC, timeout=10.0):
        seen["stamp"].append((address, adapter, meas))
        return _UTC

    monkeypatch.setattr(probe, "sample_stamp", stamp)
    _run(probe.clock_experiment("AA:BB", "hci7"))
    assert seen["psftp"], "no PS-FTP session was opened"
    assert set(seen["psftp"]) == {("AA:BB", "hci7")}
    assert set(seen["stamp"]) == {("AA:BB", "hci7", pmd.ACC)}


def test_the_psftp_wrappers_pass_through_the_address_and_adapter(monkeypatch):
    seen = []
    fs = _FakeFs(reported=_LOCAL)
    _FakeFs.calls = []
    monkeypatch.setattr(probe.psftp, "PolarPsFtp", lambda addr, adapter=None: (seen.append((addr, adapter)), fs)[1])
    _run(probe._get_local_time("AA:BB", "hci3"))
    _run(probe._set_local_time("AA:BB", "hci3", _LOCAL, -240))
    assert seen == [("AA:BB", "hci3"), ("AA:BB", "hci3")]
    assert _FakeFs.calls == [(_LOCAL, -240)]


def test_the_restore_targets_the_same_device_as_the_write(monkeypatch):
    """A restore aimed at the wrong device leaves THIS one on local civil time — the exact failure the
    `finally` exists to prevent, made invisible."""
    seen = []
    fs = _FakeFs(reported=_LOCAL)
    _FakeFs.calls = []
    monkeypatch.setattr(probe.psftp, "PolarPsFtp", lambda addr, adapter=None: (seen.append(addr), fs)[1])

    async def stamp(*a, **k):
        return _UTC

    monkeypatch.setattr(probe, "sample_stamp", stamp)
    _run(probe.clock_experiment("AA:BB", None))
    assert set(seen) == {"AA:BB"}
    assert _FakeFs.calls[-1] == (None, None)


def test_the_sweep_phase_probes_the_address_it_was_given(monkeypatch):
    seen = []

    async def find(addr, attempts=3, timeout=12.0):
        seen.append(addr)
        return "dev"

    monkeypatch.setattr(probe, "_find", find)
    monkeypatch.setattr(
        probe, "BleakClient", lambda dev, **kw: _FakeClient(reads={pmd.PMD_CONTROL: bytes.fromhex("0f6e620000")})
    )
    captured = {}

    async def plan_exec(address, adapter, plan, out, **kw):
        captured["address"], captured["adapter"] = address, adapter
        return []

    monkeypatch.setattr(probe, "execute_plan", plan_exec)
    _run(probe._sweep_phase("CC:DD", "hci5", {}, False))
    assert set(seen) == {"CC:DD"}
    assert captured == {"address": "CC:DD", "adapter": "hci5"}


def test_run_hands_the_clock_leg_the_same_target_it_swept(monkeypatch):
    seen = {}

    async def sweep(address, adapter, out, extra):
        seen["sweep"] = (address, adapter)

    async def clock(address, adapter, out):
        seen["clock"] = (address, adapter)
        return {}

    monkeypatch.setattr(probe, "_sweep_phase", sweep)
    monkeypatch.setattr(probe, "clock_experiment", clock)
    _run(probe.run("EE:FF", "hci9", True))
    assert seen["sweep"] == seen["clock"] == ("EE:FF", "hci9")


def test_no_stamp_BEFORE_the_write_is_inconclusive_never_unchanged():
    """ABSENCE-SURVEY afc88001716a: an AFTER stamp alone compares against nothing."""
    out = {
        "set_local_time_ack": "accepted",
        "before": {"device_stamps": None},
        "after": {"device_stamps": "0123456789abcdef0123", "verdict": "agrees"},
    }
    got = probe._clock_conclusion(out)
    assert "inconclusive" in got and "BEFORE" in got and "unchanged" not in got


def test_a_MISSING_before_or_after_block_reads_as_empty_not_a_crash():
    assert "no sample stamp came back" in probe._clock_conclusion({})
    assert "BEFORE" in probe._clock_conclusion({"after": {"device_stamps": [1]}})


def test_a_device_that_AGREES_does_not_reach_the_disagreement_sentence():
    got = probe._clock_conclusion({"after": {"device_stamps": [1], "device_reports": True, "verdict": "AGREES"}})
    assert "BEFORE" in got and "does not follow" not in got


# ── U35-1: the clock conclusion compares the error of the stamp, not the stamp ─────────────────────────
def _clock_obs(stamp_shift_s, host_shift_s):
    """A device right at 00:09:50, read again `host_shift_s` later with its stamp moved by `stamp_shift_s`."""
    t0 = _dt.datetime(2026, 8, 3, 0, 9, 50)
    host = t0 + _dt.timedelta(seconds=host_shift_s)
    stamp = host + _dt.timedelta(seconds=stamp_shift_s)
    return {
        "set_local_time_ack": "accepted",
        "before": {"device_stamps": t0.isoformat(), "host_utc": t0.isoformat()},
        "after": {"device_stamps": stamp.isoformat(), "host_utc": host.isoformat(), "verdict": "v"},
    }


@pytest.mark.parametrize("host_shift_s", [5, 30, 300])
def test_U35_1_PLANT_a_minute_that_rolls_over_is_not_a_clock_that_moved(host_shift_s):
    assert probe._clock_conclusion(_clock_obs(0, host_shift_s)) == (
        "SET_LOCAL_TIME accepted; sample clock unchanged within 90 s. v"
    )


@pytest.mark.parametrize("shift,moved", [(7200, True), (-7200, True), (90.5, True), (-90.5, True), (90, False)])
def test_U35_1_a_set_that_moves_the_stamp_against_the_host_is_settable(shift, moved):
    assert ("settable" in probe._clock_conclusion(_clock_obs(shift, 30))) is moved


def test_U35_1_a_constant_error_of_a_minute_is_not_a_clock_that_moved():
    obs = _clock_obs(60, 30)
    obs["before"]["device_stamps"] = obs["before"]["device_stamps"].replace("00:09:50", "00:10:50")
    assert "unchanged" in probe._clock_conclusion(obs)


# ── U35-2: a command that is refused on two links in succession does not stop the sweep ────────────────
class _Picky(_FakeClient):
    """Refuses some commands on every link and then goes deaf on that link; answers each other command."""

    def __init__(self, bad):
        super().__init__([b"\xf0\x05\x00"] * 9)
        self.bad = bad

    async def write_gatt_char(self, char, data, response=False):
        if bytes(data) in self.bad:
            self.refuse_after = 0
        await super().write_gatt_char(char, data, response)


@pytest.mark.parametrize("bad", [(0,), (1,), (3,), (0, 1), (1, 3)])
def test_U35_2_PLANT_a_refused_command_does_not_cost_the_later_ones(monkeypatch, bad):
    plan = probe.plan_sweep([])
    _patch_scan(monkeypatch, ["dev"] * 12)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _Picky([plan[i][3] for i in bad]))
    out: dict = {}
    rows = _run(probe.execute_plan("AA:BB", None, plan, out))
    assert [r[0] for r in rows] == [p[0] for i, p in enumerate(plan) if i not in bad]
    assert out["commands_refused"] == [
        {"name": plan[i][0], "label": plan[i][1], "mode": plan[i][2], "cmd": plan[i][3].hex()} for i in bad
    ]
    assert out["commands_completed"] == f"{4 - len(bad)}/4"
    assert "sweep_note" not in out


def test_U35_2_a_command_refused_on_one_link_only_is_not_called_refused(monkeypatch):
    made = iter([_FakeClient([b"\xf0\x05\x00"], refuse_after=1), _FakeClient([b"\xf0\x06\x00"] * 9)])
    _patch_scan(monkeypatch, ["dev"] * 3)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: next(made))
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert (out["commands_refused"], out["commands_completed"]) == ([], "4/4")


@pytest.mark.parametrize("answers", [[2, 0, 99], [0, 0, 99], [0, 2, 0, 99], [2, 0, 0, 99]])
def test_U35_2_PLANT_a_dead_link_does_not_make_a_valid_command_refused(monkeypatch, answers):
    """Each command is valid. A link that takes no command says nothing about the command it refuses."""
    plan = probe.plan_sweep([0, 1, 2])
    clients = [_FakeClient([b"\xf0\x05\x00"] * 40, refuse_after=n) for n in answers]
    _links(monkeypatch, [*clients, _FakeClient()])
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, plan, out))
    assert (out["commands_refused"], out["commands_completed"]) == ([], f"{len(plan)}/{len(plan)}")
    assert out["links_used"] == len(answers)


def test_U35_2_a_refusal_on_a_dead_link_does_not_count_toward_the_second_one(monkeypatch):
    # Link 1 is dead at the first command. Link 2 takes the other three and goes deaf as that one returns.
    links = [_FakeClient([b"\xf0\x05\x00"] * 9, refuse_after=n) for n in (0, 3, 9)]
    _links(monkeypatch, [*links, _FakeClient()])
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert (out["commands_refused"], out["commands_completed"], out["links_used"]) == ([], "4/4", 3)


def test_U35_2_a_doubted_command_is_asked_again_only_after_a_control(monkeypatch):
    plan = probe.plan_sweep([])
    _patch_scan(monkeypatch, ["dev"] * 12)
    monkeypatch.setattr(probe, "BleakClient", lambda dev, **kw: _Picky([plan[3][3]]))
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, plan, out))
    # Link 1 takes three commands and refuses the fourth. Link 2 takes the control and refuses it again.
    assert [t["sent"] for t in out["transcript"]] == [plan[i][3].hex() for i in (0, 1, 2, 3, 0, 3)]
    assert (out["links_used"], len(out["commands_refused"])) == (2, 1)
    assert list(out["control_point"]) == [p[0] for p in plan[:3]]


def _links(monkeypatch, clients, found=None):
    """Hand `execute_plan` one client for each link, and record what it asks for."""
    asked, opened = [], []
    clients, found = iter(clients), iter(found or [f"dev{i}" for i in range(9)])

    async def find(address):
        asked.append(address)
        return next(found)

    @contextlib.asynccontextmanager
    async def client(dev, adapter):
        opened.append((dev, adapter))
        yield next(clients)

    monkeypatch.setattr(probe, "_find", find)
    monkeypatch.setattr(probe, "_client", client)
    return asked, opened


def test_the_sweep_takes_each_link_to_the_named_device_and_keeps_each_transcript(monkeypatch):
    first, second = _FakeClient([b"\xf0\x05\x00"], refuse_after=1), _FakeClient([b"\xf0\x06\x00"] * 9)
    asked, opened = _links(monkeypatch, [first, second, _FakeClient()])
    plan, out = probe.plan_sweep([]), {}
    _run(probe.execute_plan("AA:BB", "hci1", plan, out))
    assert asked == ["AA:BB"] * 3
    assert opened == [("dev0", "hci1"), ("dev1", "hci1"), ("dev2", "hci1")]
    # The second command goes out twice: refused on the first link, answered at the end of the second.
    assert [t["sent"] for t in out["transcript"]] == [plan[i][3].hex() for i in (0, 1, 2, 3, 1)]


def test_a_device_that_stops_advertising_still_gives_its_rows_and_its_identity(monkeypatch):
    _links(monkeypatch, [_FakeClient([b"\xf0\x05\x00"], refuse_after=1), _FakeClient()], ["dev", None, "dev"])
    out: dict = {}
    rows = _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert len(rows) == 1 and "stopped advertising after 1/4" in out["sweep_note"]
    assert "identity" in out


def test_an_identity_link_that_fails_names_its_error(monkeypatch):
    _links(monkeypatch, [_FakeClient([b"\xf0\x05\x00"] * 9), _FakeClient()])

    async def broken(_client):
        raise RuntimeError("link down")

    monkeypatch.setattr(probe, "read_identity", broken)
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, probe.plan_sweep([]), out))
    assert out["identity"] == {"error": "RuntimeError: link down"}


def test_the_sweep_takes_six_links_at_most_when_no_number_is_given(monkeypatch):
    # Thirteen commands, and each link takes two. Links 1 to 5 answer ten, and link 6 spends one on the control.
    plan = (probe.plan_sweep([]) * 4)[:13]
    _links(monkeypatch, [_FakeClient([b"\xf0\x05\x00"] * 2, refuse_after=2) for _ in range(9)])
    out: dict = {}
    _run(probe.execute_plan("AA:BB", None, plan, out))
    assert (out["links_used"], out["commands_completed"]) == (6, "11/13")


# ── the clock leg reaches the exit code, and only a refusal is a refusal ─────────────────────────────


@pytest.mark.parametrize(
    "code, refused", [(101, True), (106, True), (201, True), (102, False), (202, False), (7, False)]
)
def test_only_a_code_that_declines_the_operation_is_a_refusal(monkeypatch, code, refused):
    """A busy device, a value it does not accept and a code nobody knows are about this one try."""
    _patch_clock(monkeypatch, _FakeFs(set_raises=probe.psftp.PsFtpError(code)), [_UTC, _UTC])
    out = _run(probe.clock_experiment("AA:BB", None))
    assert out["set_local_time_ack"] == f"{'REFUSED' if refused else 'NOT ANSWERED'}: PsFtpError: PS-FTP error {code}"
    assert ("not settable" in out["conclusion"]) is refused
    assert ("gives no answer" in out["conclusion"]) is not refused


@pytest.mark.parametrize("exc", [RuntimeError("air packet lost"), asyncio.TimeoutError(), OSError("no link")])
def test_an_error_that_is_not_from_the_device_gives_no_answer_about_the_clock(monkeypatch, exc):
    _patch_clock(monkeypatch, _FakeFs(set_raises=exc), [_UTC, _UTC])
    out = _run(probe.clock_experiment("AA:BB", None))
    assert out["set_local_time_ack"].startswith("NOT ANSWERED: ")
    assert out["conclusion"] == (
        "SET_LOCAL_TIME got no usable answer from the device — this run gives no answer about whether the "
        "clock is settable"
    )
    assert out["restored"].startswith("device returned"), "the write can have landed, so the restore still runs"


def test_an_interrupt_during_the_write_still_restores_the_clock(monkeypatch):
    """The device can take the write before its answer arrives. The cancel then came before the restore."""
    fs = _FakeFs(set_raises=asyncio.CancelledError())
    _patch_clock(monkeypatch, fs, [_UTC])
    out: dict = {}
    with pytest.raises(asyncio.CancelledError):
        _run(probe.clock_experiment("AA:BB", None, out=out))
    assert _FakeFs.calls[-1] == (None, None)
    assert out["restored"].startswith("device returned")


def test_a_clock_leg_that_dies_after_the_write_keeps_the_result_of_the_restore(monkeypatch):
    fs = _FakeFs(reported=_LOCAL, restore_raises=RuntimeError("gone"))
    _patch_clock(monkeypatch, fs, [_UTC])
    calls = []

    async def stamp(*a, **k):
        calls.append(a)
        if len(calls) > 1:
            raise RuntimeError("link dropped")
        return _UTC

    monkeypatch.setattr(probe, "sample_stamp", stamp)
    clock = _run(probe.run("AA:BB", None, True, do_sweep=False))["clock_experiment"]
    assert clock["error"] == "RuntimeError: link dropped"
    assert clock["restored"].startswith("RESTORE FAILED"), "the one line the operator must act on"


@pytest.mark.parametrize(
    "result, code",
    [
        ({}, 0),
        ({"clock_experiment": {"restored": "device returned", "set_local_time_ack": "accepted"}}, 0),
        ({"clock_experiment": {"restored": "device returned", "set_local_time_ack": "REFUSED: x"}}, 0),
        ({"clock_experiment": {"restored": "device returned", "set_local_time_ack": "NOT ANSWERED: x"}}, 1),
        ({"clock_experiment": {"restored": "RESTORE FAILED (x)", "set_local_time_ack": "accepted"}}, 1),
        ({"clock_experiment": {"error": "RuntimeError: x"}}, 1),
        ({"error": "x"}, 1),
        ({"sweep_error": "x"}, 1),
        ({"sweep_note": "x"}, 1),
    ],
)
def test_the_exit_code_reads_the_clock_leg_too(monkeypatch, capsys, result, code):
    _record_run(monkeypatch, result)
    assert probe.main(["--address", "AA:BB", "--clock-only"]) == code
    capsys.readouterr()


def test_a_file_that_cannot_be_written_does_not_cost_the_report(monkeypatch, capsys, tmp_path):
    _record_run(monkeypatch, {"address": "AA:BB"})
    assert probe.main(["--address", "AA:BB", "--json", str(tmp_path)]) == 1
    got = capsys.readouterr()
    assert json.loads(got.out) == {"address": "AA:BB"}
    assert got.err.startswith(f"could not write {tmp_path}: ")


def test_an_interrupted_probe_prints_what_it_has(monkeypatch, capsys):
    async def stopped(*a, **k):
        probe.PARTIAL.clear()
        probe.PARTIAL["clock_experiment"] = {"restored": "RESTORE FAILED (x)"}
        raise KeyboardInterrupt

    monkeypatch.setattr(probe, "run", stopped)
    assert probe.main(["--address", "AA:BB", "--clock-only"]) == 1
    got = json.loads(capsys.readouterr().out)
    assert got["error"] == "KeyboardInterrupt: "
    assert got["partial"]["clock_experiment"]["restored"].startswith("RESTORE FAILED")
