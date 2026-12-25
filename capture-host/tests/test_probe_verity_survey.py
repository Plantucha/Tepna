# tepna-capture — tests/test_probe_verity_survey.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The whole-device survey. It writes to the device, so what is pinned first is the SAFETY, and then the
# specific mistakes this module already made once against real hardware:
#
#   * 0x08/0x09 are never sent — an armed trigger persists across power cycles and makes the device
#     record by itself on every boot. `_check` guards every write, including the ones built elsewhere.
#   * NOTHING IS LEFT RUNNING. The `finally` stop is not trusted on its own; `stop_everything` re-reads
#     status on its own links and reports honestly when it could not verify.
#   * VERIFY BY CONSEQUENCE, NOT BY THE ACK. `start returned ok` is not `it is recording` — only status
#     (0x05) says that, and a recording asked to stop has been measured running on for another 26 s.
#   * A CODE BUG IS NOT A FLAKY LINK. `_with_link` must abort on AttributeError/TypeError/… rather than
#     burn three BLE windows re-running the same broken frame.
#   * The `.REC` decoders re-earn the two corrections that cost the most: TLVs start at 0x26 (reading
#     from 0x22 yields interleaved ids-as-values that look like real settings), and a frame search must
#     be constrained to the recording's own window (an unconstrained scan found 6 frames of 49 and
#     reported a span ending in 2034).

import asyncio
import datetime as _dt
import json
import os
import struct
import types as _types

import polar_pmd as pmd
import probe_verity_survey as psv

PPG, ACC = pmd.PPG, pmd.ACC
POLAR_EPOCH = _dt.datetime(2000, 1, 1)

# A COMPLETE enumeration, for a stub standing in for `polar_psftp.list_recordings_ex` in a test
# whose subject is not the walk. The four keys are that function's published shape.
_COMPLETE = {"truncated_dirs": [], "unreadable_dirs": [], "unlisted": 0, "complete": True}


def _run(c):
    return asyncio.run(c)


import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _fast_settle(monkeypatch):
    """The real 6 s inter-attempt settle is a hardware fact, not a test fact — and so are the 6 s reply
    timeout and the 0.25 s pacing. The fixture shortened only the settle, so every op a fake left
    unanswered waited the full 6 s (three tests at ~7.7 s each). All three are read at call time; the
    hardware values are pinned with the fixture undone (`test_the_HARDWARE_timing_values`)."""
    monkeypatch.setattr(psv, "SETTLE_SEC", 0.001)
    monkeypatch.setattr(psv, "CP_REPLY_TIMEOUT_S", 0.01)
    monkeypatch.setattr(psv, "CP_PACE_S", 0.0)
    # NO TEST MAY WAIT WITHOUT A BOUND (the same guard as test_probe_opcode_sweeps.py). Every real wait passes a
    # number; a `None` timeout can only come from a defect or a mutant that drops it, and against a fake that
    # never answers it waits FOREVER — recorded by the mutation gate as UNDECIDED, never as a kill.
    _real_wait_for = asyncio.wait_for

    async def _bounded_wait_for(aw, timeout):
        if timeout is None:
            if hasattr(aw, "close"):
                aw.close()
            raise AssertionError("an unbounded wait: wait_for(..., timeout=None)")
        return await _real_wait_for(aw, timeout)

    monkeypatch.setattr(psv.asyncio, "wait_for", _bounded_wait_for)


# ── a Verity that keeps state ───────────────────────────────────────────────────────────────────────

SETTINGS_TLV = (
    bytes([0x00, 0x01]) + struct.pack("<H", 55) + bytes([0x01, 0x01]) + struct.pack("<H", 22) + bytes([0x04, 0x01, 4])
)

DIS_VALUES = {
    "manufacturer": b"Polar Electro Oy",
    "model": b"INW4J",
    "serial": b"C1B2A3",
    "hardware_rev": b"1.0.0",
    "firmware_rev": b"2.2.1",
    "software_rev": b"2.2.1",
}


class _Verity:
    """A fake control point with REAL state: START sets it, STOP clears it, 0x05 reports what is set.

    That matters because every claim the survey makes is supposed to be a re-read of the device — a fake
    that just acks would let `recording_confirmed_by_device` pass while proving nothing."""

    def __init__(self, features=b"\x0f\x02", start_status=0x00, silent=(), dis=None, write_fails=(), stop_works=True):
        self.features, self.start_status = features, start_status
        self.silent, self.write_fails, self.stop_works = set(silent), set(write_fails), stop_works
        self.dis = DIS_VALUES if dis is None else dis
        self.active, self.writes, self._cb = {}, [], None
        self.is_connected, self.services = True, ["gatt"]

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def start_notify(self, _uuid, cb):
        self._cb = cb

    async def read_gatt_char(self, uuid):
        if uuid == pmd.PMD_CONTROL:
            return bytearray(self.features)
        if uuid == psv.BATTERY:
            return bytearray([87])
        for name, u in psv.DIS.items():
            if u == uuid:
                if name not in self.dis:
                    raise RuntimeError(f"no such characteristic {name}")
                return bytearray(self.dis[name])
        raise RuntimeError("unknown characteristic")

    async def write_gatt_char(self, _uuid, data, response=False):
        data = bytes(data)
        self.writes.append(data)
        if data[0] in self.write_fails:
            raise RuntimeError("GATT Protocol Error: Unlikely Error")
        r = self._answer(data)
        if r is not None and self._cb:
            self._cb(0, bytearray(r))

    def _status_reply(self):
        # [0xF0, op, meas, status, moreFlag, <payload>] — the status (0x00 = SUCCESS) and the moreFlag
        # were both missing here, so the payload started two bytes early. It passed only because
        # parse_status_response began reading at the status byte; see polar_pmd.
        return bytes([0xF0, 0x05, 0xFF, 0x00, 0x00]) + bytes((st << 6) | m for m, st in sorted(self.active.items()))

    def _answer(self, data):
        op = data[0]
        if op in self.silent:
            return None
        if op == 0x05:
            return self._status_reply()
        if op in (0x01, 0x04):
            return bytes([0xF0, op, data[1], 0x00, 0x00]) + SETTINGS_TLV
        if op == 0x02:
            if self.start_status == 0x00:
                self.active[data[1] & 0x7F] = pmd.OFFLINE_ACTIVE if data[1] & 0x80 else pmd.ONLINE_ACTIVE
            return bytes([0xF0, 0x02, data[1], self.start_status, 0x00])
        if op == 0x03:
            if self.stop_works:
                self.active.pop(data[1] & 0x7F, None)
            return bytes([0xF0, 0x03, data[1], 0x00])
        return bytes([0xF0, op, 0xFF, 0x00])


def _patch_link(monkeypatch, client, found=True):
    async def find(_a, timeout=0):
        return object() if found else None

    monkeypatch.setattr(psv.BleakScanner, "find_device_by_address", find)
    monkeypatch.setattr(psv, "BleakClient", lambda dev, **kw: client)


# ══ the guard ════════════════════════════════════════════════════════════════════════════════════════


def test_the_persistent_trigger_writes_are_refused_at_the_choke_point():
    for op, name in psv.FORBIDDEN.items():
        with pytest.raises(ValueError) as e:
            psv._check(bytes([op, 0x01]))
        assert name in str(e.value) and "persists across power cycles" in str(e.value)


def test_an_empty_command_is_refused():
    with pytest.raises(ValueError):
        psv._check(b"")


def test_a_permitted_command_passes_through_unchanged():
    assert psv._check(b"\x05") == b"\x05"


def test_the_report_says_what_it_refused_to_send(monkeypatch):
    monkeypatch.setattr(psv, "daemon_holds_link", lambda: True)
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, True))
    assert set(out["not_sent"]) == {"0x08", "0x09"}


# ══ Control ══════════════════════════════════════════════════════════════════════════════════════════


def test_a_refused_write_is_recorded_as_a_measurement_and_then_raised():
    c = _Verity(write_fails={0x05})
    cp = psv.Control(c)
    _run(cp.start())
    with pytest.raises(RuntimeError):
        _run(cp.send(b"\x05"))
    assert "refused" in cp.log[-1] and cp.log[-1]["sent"] == "05"


def test_a_silent_command_times_out_to_none_rather_than_hanging():
    c = _Verity(silent={0x07})
    cp = psv.Control(c)
    _run(cp.start())
    assert _run(cp.send(b"\x07", timeout=0.05)) is None
    assert cp.log[-1]["reply"] is None


def test_a_stale_reply_is_drained_so_answers_are_not_attributed_to_the_wrong_command():
    """Replies are paired by ARRIVAL ORDER — a leftover from a timed-out command would otherwise be
    returned as the next opcode's answer."""
    c = _Verity()
    cp = psv.Control(c)
    _run(cp.start())
    cp.q.put_nowait(b"\xde\xad")
    assert _run(cp.send(b"\x05"))[0] == 0xF0


# ══ the link ═════════════════════════════════════════════════════════════════════════════════════════


def test_find_gives_up_after_its_attempts(monkeypatch):
    n = {"i": 0}

    async def find(_a, timeout=0):
        n["i"] += 1
        return None

    monkeypatch.setattr(psv.BleakScanner, "find_device_by_address", find)
    assert _run(psv._find("AA:BB", attempts=3)) is None
    assert n["i"] == 3


def test_find_returns_the_first_hit(monkeypatch):
    sentinel = object()

    async def find(_a, timeout=0):
        return sentinel

    monkeypatch.setattr(psv.BleakScanner, "find_device_by_address", find)
    assert _run(psv._find("AA:BB")) is sentinel


def test_a_device_that_never_advertises_is_named_as_such(monkeypatch):
    _patch_link(monkeypatch, _Verity(), found=False)

    async def body(_c, _cp):
        raise AssertionError("must not be reached")

    with pytest.raises(RuntimeError) as e:
        _run(psv._with_link("AA:BB", None, body))
    assert "device not advertising" in str(e.value)


def test_a_code_bug_aborts_instead_of_burning_three_ble_windows(monkeypatch):
    """AttributeError/TypeError/… mean the survey is broken, not the radio. Retrying spends the scarce
    resource re-running the same wrong frame."""
    calls = {"n": 0}
    _patch_link(monkeypatch, _Verity())

    async def body(_c, _cp):
        calls["n"] += 1
        raise AttributeError("'NoneType' object has no attribute 'hex'")

    with pytest.raises(AttributeError):
        _run(psv._with_link("AA:BB", None, body))
    assert calls["n"] == 1


def test_a_link_failure_retries_and_keeps_the_traceback(monkeypatch):
    """Collapsing the failure to `type: message` cost four rounds of guessing — the message names
    BlueZ's state, the frame names the call."""
    calls = {"n": 0}
    _patch_link(monkeypatch, _Verity())

    async def body(_c, _cp):
        calls["n"] += 1
        raise RuntimeError("Service Discovery has not been performed yet")

    with pytest.raises(RuntimeError) as e:
        _run(psv._with_link("AA:BB", None, body, attempts=2))
    assert calls["n"] == 2
    assert "test_probe_verity_survey.py" in str(e.value), "the traceback frame must survive"


def test_a_working_link_returns_the_body_result(monkeypatch, capsys):
    _patch_link(monkeypatch, _Verity())

    async def body(_c, cp):
        return (await cp.send(b"\x05")).hex()

    assert _run(psv._with_link("AA:BB", None, body)).startswith("f005")
    capsys.readouterr()


# ══ the daemon precondition ══════════════════════════════════════════════════════════════════════════


def test_an_active_daemon_holds_the_link(monkeypatch):
    class _R:
        stdout = "active\n"

    import subprocess

    monkeypatch.setattr(subprocess, "run", lambda *a, **k: _R())
    assert psv.daemon_holds_link() is True


def test_no_systemd_is_not_a_held_link(monkeypatch):
    import subprocess

    def boom(*a, **k):
        raise FileNotFoundError("systemctl")

    monkeypatch.setattr(subprocess, "run", boom)
    assert psv.daemon_holds_link() is False


def test_an_unanswered_systemctl_is_UNKNOWN_here_too(monkeypatch):
    """This predicate is now one line that DELEGATES to `link_guard.daemon_holds_link`. It used to be
    a second copy with the same absence defect, and fixing it twice would let the two drift apart."""
    import subprocess

    def boom(*a, **k):
        raise subprocess.TimeoutExpired(cmd="systemctl", timeout=10)

    monkeypatch.setattr(subprocess, "run", boom)
    assert psv.daemon_holds_link() is None


def test_the_predicate_is_the_canonical_one_not_a_copy(monkeypatch):
    """Pinned so a future edit cannot quietly reintroduce the duplicate: the answer must come from
    `link_guard`, and the caller's unit must reach it."""
    import link_guard

    seen = {}
    monkeypatch.setattr(link_guard, "daemon_holds_link", lambda unit: (seen.update(unit=unit), True)[1])
    assert psv.daemon_holds_link("other.service") is True
    assert seen["unit"] == "other.service"


def test_the_survey_stops_when_it_CANNOT_TELL_whether_the_link_is_held(monkeypatch):
    """An unasked question is not a "no". Running the phases here would spend the BLE window and then
    report about BlueZ, which is the failure the precondition exists to stop."""
    monkeypatch.setattr(psv, "daemon_holds_link", lambda: None)
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, True))
    assert "could not determine" in out["precondition"]
    assert "not a report that the link is free" in out["precondition"].lower()
    assert "is ACTIVE" not in out["precondition"], "it must not borrow the held-link wording"
    assert "identity" not in out, "nothing may be attempted while the link's state is unknown"


def test_the_survey_stops_at_the_precondition_and_names_the_fix(monkeypatch):
    """Four survey runs were lost to this: every phase fails with an error that describes BlueZ's state
    and not its cause, so the report must say the cause instead of collecting six copies of the symptom."""
    monkeypatch.setattr(psv, "daemon_holds_link", lambda: True)
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, True))
    assert "tepna-restart.sh stop" in out["precondition"]
    assert "identity" not in out, "nothing may be attempted once the link is known to be held"


# ══ the adapter cycle ════════════════════════════════════════════════════════════════════════════════


class _AsyncioShim:
    def __init__(self, **over):
        self._over = over

    def __getattr__(self, name):
        return self._over[name] if name in self._over else getattr(asyncio, name)


def test_the_adapter_cycle_is_best_effort_and_says_so(monkeypatch):
    seen = []

    async def spawn(*cmd, **kw):
        seen.append(cmd)

        class _P:
            async def wait(self):
                return 0

        return _P()

    async def nosleep(_s):
        return None

    monkeypatch.setattr(psv, "asyncio", _AsyncioShim(create_subprocess_exec=spawn, sleep=nosleep))
    assert _run(psv._cycle_adapter()) is True
    assert [c[2] for c in seen] == ["off", "on"], "power off then on — bonding survives it"


def test_a_failed_adapter_cycle_reports_false_rather_than_raising(monkeypatch):
    async def boom(*a, **k):
        raise FileNotFoundError("bluetoothctl")

    monkeypatch.setattr(psv, "asyncio", _AsyncioShim(create_subprocess_exec=boom))
    assert _run(psv._cycle_adapter()) is False


# ══ phase 1 · identity ═══════════════════════════════════════════════════════════════════════════════


def test_identity_reads_the_device_and_cross_checks_the_fcc_id(monkeypatch):
    """Polar puts the FCC ID in the model field, so comparing them ties the report to a public filing
    and catches a swapped unit for free."""
    _patch_link(monkeypatch, _Verity())
    out = {}
    _run(psv.phase_identity("AA:BB", None, out))
    assert out["identity"]["firmware_rev"] == "2.2.1"
    assert out["identity"]["battery_pct"] == 87
    assert out["identity"]["fcc_id_matches_model"] is True
    assert out["identity"]["fcc_id_expected"] == psv.EXPECTED_FCC_ID


def test_identity_strips_the_nul_padding_and_no_letter(monkeypatch):
    _patch_link(monkeypatch, _Verity(dis={"model": b"XW4X\x00\x00"}))
    out = {}
    _run(psv.phase_identity("AA:BB", None, out))
    assert out["identity"]["model"] == "XW4X"


def test_a_missing_characteristic_is_recorded_not_fatal(monkeypatch):
    _patch_link(monkeypatch, _Verity(dis={"model": b"INW4J"}))
    out = {}
    _run(psv.phase_identity("AA:BB", None, out))
    assert out["identity"]["serial"] == "unavailable (RuntimeError)"
    assert out["identity"]["fcc_id_matches_model"] is True


def test_an_unreadable_battery_does_not_cost_the_identity(monkeypatch):
    class _NoBattery(_Verity):
        async def read_gatt_char(self, uuid):
            if uuid == psv.BATTERY:
                raise RuntimeError("not permitted")
            return await _Verity.read_gatt_char(self, uuid)

    _patch_link(monkeypatch, _NoBattery())
    out = {}
    _run(psv.phase_identity("AA:BB", None, out))
    assert out["identity"]["battery_pct"] == "unavailable (RuntimeError)"
    assert out["identity"]["model"] == "INW4J"


# ══ phase 2 · capability ═════════════════════════════════════════════════════════════════════════════


def test_capability_names_the_mode_bits_separately_from_the_streams(monkeypatch):
    """The feature bitmask mixes MEASUREMENTS and MODES. Naming SDK_MODE in pmd.MEAS_NAME would make
    webmon offer three modes to the user as capturable streams, so they are named here instead."""
    _patch_link(monkeypatch, _Verity(features=b"\x0f\x02\x20"))  # PPG + bit 0x0D
    out = {}
    _run(psv.phase_capability("AA:BB", None, out))
    cap = out["capability"]
    assert cap["measurements"] == ["ppg"]
    assert cap["flag_bits"] == {"0x0d": "OFFLINE_RECORDING"}
    assert set(cap["settings_menus"]) == {"ppg"}
    assert cap["settings_menus"]["ppg"]["offline"]["rate_hz"] == [55]
    assert cap["measurement_status"]["active"] == {}
    assert cap["control_transcript"], "every exchange is written down"


def test_an_unrecognised_flag_bit_is_labelled_rather_than_dropped(monkeypatch):
    _patch_link(monkeypatch, _Verity(features=b"\x0f\x02\x80"))  # bit 15, nothing known
    out = {}
    _run(psv.phase_capability("AA:BB", None, out))
    assert out["capability"]["flag_bits"] == {"0x0f": "unrecognised"}


def test_a_silent_read_op_is_reported_as_no_reply(monkeypatch):
    _patch_link(monkeypatch, _Verity(features=b"\x0f\x02", silent={0x07}))
    out = {}
    _run(psv.phase_capability("AA:BB", None, out))
    assert out["capability"]["offline_trigger_status"]["raw"] is None


def test_a_failed_feature_read_falls_back_to_sweeping_every_known_type(monkeypatch):
    """A GATT READ OF THE CONTROL POINT COSTS THE LINK FOR SUBSEQUENT WRITES, so this phase gives the
    read its own link — and when the read fails anyway the menu sweep must still happen."""

    class _NoFeatures(_Verity):
        async def read_gatt_char(self, uuid):
            if uuid == pmd.PMD_CONTROL:
                raise RuntimeError("Service Discovery has not been performed yet")
            return await _Verity.read_gatt_char(self, uuid)

    _patch_link(monkeypatch, _NoFeatures())
    out = {}
    _run(psv.phase_capability("AA:BB", None, out))
    assert "unavailable" in out["capability"]["feature_bitmask"]
    assert set(out["capability"]["settings_menus"]) == set(pmd.MEAS_NAME.values())


# ══ phase 3 · the recording ══════════════════════════════════════════════════════════════════════════


def test_a_recording_is_confirmed_by_the_device_not_by_the_ack(monkeypatch):
    dev = _Verity()
    _patch_link(monkeypatch, dev)
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    rec = out["record"]
    assert rec["start_ack"] == "ok"
    assert rec["recording_confirmed_by_device"] is True
    assert rec["status_during"]["ppg"] == "offline"
    assert rec["stopped_confirmed_by_device"] is True
    assert rec["status_after"] == {}
    assert rec["negotiated"] == {"rate_hz": [55], "resolution_bits": [22], "channels": [4]}
    assert psv.pmd.is_offline_cmd(bytes.fromhex(rec["start_cmd"])), "the offline bit is the whole trick"


def test_the_stop_is_sent_bare_never_with_the_offline_bit(monkeypatch):
    """START carries the recording-type bit; STOP does not. `03 82` on real hardware is refused at the
    GATT layer with Unlikely Error — the symmetry was an inference and the device disproved it."""
    dev = _Verity()
    _patch_link(monkeypatch, dev)
    _run(psv.phase_record("AA:BB", None, ACC, 0.01, {}))
    stops = [w for w in dev.writes if w[0] == 0x03]
    assert stops and all(w[1] == ACC for w in stops), f"a stop carried the offline bit: {stops}"


def test_a_device_that_lies_about_stopping_is_reported(monkeypatch):
    """Measured: a recording asked to stop after 20 s ran on to 46 s. The ACK is not the evidence."""
    _patch_link(monkeypatch, _Verity(stop_works=False))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["stopped_confirmed_by_device"] is False


def test_an_in_charger_refusal_is_recorded_and_never_generalised(monkeypatch):
    """One observation each way exists (wall charger at 12% accepted; USB at 100% refused), and the
    variables were not held fixed. The report records the refusal; it does not conclude from it."""
    _patch_link(monkeypatch, _Verity(start_status=pmd.IN_CHARGER))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    rec = out["record"]
    assert rec["in_charger_refusal"] is True
    assert rec["start_ack"] == "in_charger"
    assert "status_during" not in rec, "nothing was recording, so nothing is claimed about it"
    assert rec["stopped_confirmed_by_device"] is True, "the finally-stop still runs"


def test_a_lost_ack_is_no_response_not_a_rejection(monkeypatch):
    """NO ANSWER IS NOT A REJECTION — BlueZ drops indications that share a connection interval."""
    _patch_link(monkeypatch, _Verity(silent={0x02}))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["start_ack"] == "no_response"


def test_a_measurement_with_no_start_command_says_so_rather_than_guessing(monkeypatch):
    _patch_link(monkeypatch, _Verity())
    monkeypatch.setattr(psv.pmd, "START", {})
    monkeypatch.setattr(psv.pmd, "build_start", lambda *a, **k: None)
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert "no START for ppg" in out["record"]["error"]


def test_the_start_tlv_decoder_stops_at_a_truncated_value():
    """A count of 2 with one value's worth of bytes left: keep the complete value, stop at the stub."""
    assert psv._settings_from_start(bytes([0x02, 0x01, 0x00, 0x02, 0x37, 0x00, 0x16])) == {"rate_hz": [55]}


def test_an_unknown_setting_id_is_still_reported_by_number():
    got = psv._settings_from_start(bytes([0x02, 0x01, 0x7F, 0x01, 0x09, 0x00]))
    assert got == {"setting_0x7f": [9]}


# ══ phase 4 · the flash ══════════════════════════════════════════════════════════════════════════════


def _patch_psftp(monkeypatch, recs=None, listing_error=None, pull_error=None, enumeration=None):
    # Both stubs record every argument they were handed. Seven mutants drop one of those arguments,
    # and a stub that keeps none of them cannot see any of the seven.
    seen = {"list": [], "pull": []}

    async def lst(_a, _ad):
        seen["list"].append((_a, _ad))
        if listing_error:
            raise RuntimeError(listing_error)
        return recs or [], (enumeration or _COMPLETE)

    async def pull(_a, session, dest, _ad):
        seen["pull"].append((_a, session, dest, _ad))
        if pull_error:
            raise RuntimeError(pull_error)
        os.makedirs(dest, exist_ok=True)
        return {"files": [{"name": "PPG.REC", "bytes": 77434, "ok": True, "extra": "dropped"}]}

    monkeypatch.setattr(psv.psftp, "list_recordings_ex", lst)
    monkeypatch.setattr(psv.psftp, "pull_recording", pull)
    return seen


def test_the_flash_listing_is_reported_without_a_pull_dir(monkeypatch):
    _patch_psftp(monkeypatch, recs=[{"path": "/U/0/20260803/R/120000/"}])
    out = {}
    _run(psv.phase_flash("AA:BB", None, None, out))
    assert out["flash"]["n_recordings"] == 1 and "pulled" not in out["flash"]


def test_the_flash_listing_publishes_its_own_POPULATION(monkeypatch):
    """§∅ RESIDUE row `2026-11-07-list-recordings-publishes-a-partial-list-as-ok`. `n_recordings`
    alone read as the device's total, and a reader quoted exactly such a short list as the device's
    filesystem for a week (VERITY-OFFLINE-VS-STREAMING §1). A survey publishes its population."""
    cut = {"truncated_dirs": ["/U/0/"], "unreadable_dirs": [], "unlisted": 1, "complete": False}
    _patch_psftp(monkeypatch, recs=[{"path": "/U/0/20260803/R/120000/"}], enumeration=cut)
    out = {}
    _run(psv.phase_flash("AA:BB", None, None, out))
    assert out["flash"]["n_recordings"] == 1, "what DID arrive is still counted"
    assert out["flash"]["recordings_complete"] is False, "and the count says it is a floor"
    assert out["flash"]["enumeration"] == cut


def test_a_CLEAN_flash_listing_reports_a_complete_population(monkeypatch):
    """The positive control — an always-false flag is no signal."""
    _patch_psftp(monkeypatch, recs=[{"path": "/U/0/20260803/R/120000/"}])
    out = {}
    _run(psv.phase_flash("AA:BB", None, None, out))
    assert out["flash"]["recordings_complete"] is True
    assert out["flash"]["enumeration"]["unlisted"] == 0


def test_a_failed_listing_is_an_error_on_the_phase_not_a_crash(monkeypatch):
    _patch_psftp(monkeypatch, listing_error="link wedged")
    out = {}
    _run(psv.phase_flash("AA:BB", None, "/tmp/nope", out))
    assert "link wedged" in out["flash"]["error"]


def test_each_session_lands_in_its_own_flattened_directory(monkeypatch, tmp_path):
    _patch_psftp(monkeypatch, recs=[{"path": "/U/0/20260803/R/120000/"}])
    out = {}
    _run(psv.phase_flash("AA:BB", None, str(tmp_path / "pull"), out))
    p = out["flash"]["pulled"][0]
    assert p["dir"].endswith("U_0_20260803_R_120000")
    assert p["files"] == [{"name": "PPG.REC", "bytes": 77434, "ok": True}]


def test_the_FLASH_PHASE_CARRIES_EVERY_ARGUMENT_IT_WAS_GIVEN(monkeypatch, tmp_path):
    """Seven mutants drop an argument on the way to the device and the suite stayed green.

    They drop the address or the adapter from the listing call, the address, the session path or the
    adapter from each pull, `pull_dir` itself from the destination, and the rows from the published
    record. A box runs three radios, so an unpinned adapter surveys the wrong device. A destination
    with no `pull_dir` writes every session into the process working directory. `endswith` on the
    flattened session name cannot see that one, because the prefix is the part that moved."""
    seen = _patch_psftp(monkeypatch, recs=[{"path": "/U/0/20260803/R/120000/"}])
    out = {}
    pull_dir = str(tmp_path / "pull")
    _run(psv.phase_flash("AA:BB", "hci1", pull_dir, out))

    dest = os.path.join(pull_dir, "U_0_20260803_R_120000")
    assert seen["list"] == [("AA:BB", "hci1")], "the listing call carries the address and the adapter"
    assert seen["pull"] == [("AA:BB", "/U/0/20260803/R/120000/", dest, "hci1")]
    assert out["flash"]["pulled"][0]["dir"] == dest, "the destination keeps its parent directory"
    assert out["flash"]["listing"] == [{"path": "/U/0/20260803/R/120000/"}], "the rows reach the record"


def test_a_FAILED_PHASE_NAMES_THE_EXCEPTION_CLASS_not_NoneType(monkeypatch, tmp_path):
    """Two mutants swap `type(exc).__name__` for `type(None).__name__`, so every failure in this phase
    reports itself as `NoneType`.

    The message survived both mutants and the class did not. The class is what tells a BLE timeout
    from a protocol refusal, and this phase runs unattended against a device that is often half
    reachable."""
    _patch_psftp(monkeypatch, listing_error="link wedged")
    out = {}
    _run(psv.phase_flash("AA:BB", None, None, out))
    assert out["flash"]["error"] == "list failed: RuntimeError: link wedged"

    _patch_psftp(monkeypatch, recs=[{"path": "/U/0/20260803/R/120000/"}], pull_error="disconnected")
    out = {}
    _run(psv.phase_flash("AA:BB", None, str(tmp_path), out))
    assert out["flash"]["pulled"][0]["error"] == "RuntimeError: disconnected"


def test_a_failed_pull_does_not_lose_the_listing(monkeypatch, tmp_path):
    _patch_psftp(monkeypatch, recs=[{"path": "/U/0/20260803/R/120000/"}], pull_error="disconnected")
    out = {}
    _run(psv.phase_flash("AA:BB", None, str(tmp_path), out))
    assert "disconnected" in out["flash"]["pulled"][0]["error"]
    assert out["flash"]["n_recordings"] == 1


# ══ phase 5 · the .REC container ═════════════════════════════════════════════════════════════════════

STAMP = "2026-08-03 12:01:20"


def _rec_header(stamp=STAMP, tlv=SETTINGS_TLV):
    b = bytearray(b"\x00\x2b\x4c\x7c\x3d\x01" + b"\x00" * 7 + b"\x75\xba\x6d\xf9")
    b += stamp.encode("ascii")
    b += b"\x00\x0b"
    assert len(b) == 0x26, len(b)
    return bytes(b) + tlv


def _ns(dt):
    return int((dt - POLAR_EPOCH).total_seconds() * 1e9)


def _frame(meas, ns, payload=b"\x00" * 40):
    return bytes([meas]) + struct.pack("<Q", ns) + b"\x01" + payload


def _rec_file(tmp_path, stamp=STAMP, n=3, gap_ms=944, meas=PPG, name="PPG.REC"):
    t0 = _dt.datetime.fromisoformat(stamp) + _dt.timedelta(seconds=1)
    b = bytearray(_rec_header(stamp))
    for k in range(n):
        b += _frame(meas, _ns(t0 + _dt.timedelta(milliseconds=gap_ms * k)))
    p = tmp_path / name
    p.write_bytes(bytes(b))
    return str(p)


def test_the_settings_tlvs_are_read_from_0x26_and_are_the_ones_the_start_carried():
    """Reading from 0x22 instead — reusing the START parser, which skips a 2-byte [op, meas] prefix —
    misaligns everything and yields rate_hz: [256, 55, 257, 22, ...]: the ids and values interleaved.
    Plausible-looking garbage, no error, which is why the offset is pinned."""
    assert psv.parse_rec_tlv(_rec_header()) == {"rate_hz": [55], "resolution_bits": [22], "channels": [4]}


def test_tlv_parsing_stops_at_the_first_thing_it_does_not_recognise():
    assert psv.parse_rec_tlv(_rec_header(tlv=bytes([0x7F, 0x01, 0x00, 0x00]))) == {}
    assert psv.parse_rec_tlv(_rec_header(tlv=bytes([0x00, 0x00]))) == {}, "a zero count is not a setting"
    assert psv.parse_rec_tlv(_rec_header(tlv=bytes([0x00, 0x09]))) == {}, "nor an implausible one"


def test_a_tlv_truncated_mid_value_stops_rather_than_reading_past_the_end():
    assert psv.parse_rec_tlv(_rec_header(tlv=bytes([0x00, 0x02, 0x37, 0x00, 0x16]))) == {"rate_hz": [55]}


def test_no_anchor_means_no_frame_search_at_all():
    """An unconstrained scan over delta-compressed payload matches by chance — the first version found
    6 frames where there were 49 and reported a span ending in 2034."""
    assert psv.find_rec_frames(b"\x01" + b"\x00" * 200, None) == []


def test_frames_are_found_and_confined_to_the_recordings_own_window(tmp_path):
    path = _rec_file(tmp_path)
    got = psv.decode_rec(path)
    assert got["n_frames"] == 3 and got["stream"] == "ppg"
    assert got["median_frame_gap_ms"] == 944.0
    assert got["span_sec"] == 1.89
    assert got["frame_types"] == [1]
    assert got["stride_bytes"] == 50
    assert abs(got["header_vs_first_frame_sec"] - 1.0) < 0.01


def test_a_frame_outside_the_window_is_rejected(tmp_path):
    b = bytearray(open(_rec_file(tmp_path, n=2), "rb").read())
    b += _frame(PPG, _ns(_dt.datetime(2034, 1, 1)))
    p = tmp_path / "spur.REC"
    p.write_bytes(bytes(b))
    assert psv.decode_rec(str(p))["n_frames"] == 2


def test_a_backwards_frame_is_rejected(tmp_path):
    b = bytearray(open(_rec_file(tmp_path, n=2), "rb").read())
    b += _frame(PPG, _ns(_dt.datetime.fromisoformat(STAMP) - _dt.timedelta(seconds=30)))
    p = tmp_path / "back.REC"
    p.write_bytes(bytes(b))
    assert psv.decode_rec(str(p))["n_frames"] == 2


def test_a_single_frame_file_reports_no_cadence(tmp_path):
    got = psv.decode_rec(_rec_file(tmp_path, n=1))
    assert got["n_frames"] == 1 and "median_frame_gap_ms" not in got


def test_an_unreadable_stamp_yields_no_frames_rather_than_a_wild_scan(tmp_path):
    b = bytearray(open(_rec_file(tmp_path), "rb").read())
    b[0x11 : 0x11 + 6] = b"\xff\xfe\xfd\xfc\xfb\xfa"
    p = tmp_path / "bad.REC"
    p.write_bytes(bytes(b))
    got = psv.decode_rec(str(p))
    assert got["header_stamp"] is None and got["n_frames"] == 0


def test_the_timebase_verdict_needs_this_runs_own_host_clock(tmp_path):
    """Passing `expected_start_utc` for an OLD file compares a stamp to an unrelated `now` — the first
    version called a 13.6 h-old ACC file 'local civil' on exactly that error."""
    path = _rec_file(tmp_path)
    host = _dt.datetime.fromisoformat(STAMP)
    assert psv.decode_rec(path, host)["timebase"] == "UTC"
    off = psv.decode_rec(path, host - _dt.timedelta(hours=2))
    assert "NOT host UTC" in off["timebase"] and off["stamp_minus_host_utc_sec"] == 7200.0


def test_the_median_of_nothing_is_none():
    assert psv._median([]) is None


# ── phase_decode ────────────────────────────────────────────────────────────────────────────────────


def test_decode_skips_a_missing_pull_dir():
    out = {}
    psv.phase_decode(out, "/nonexistent/path")
    psv.phase_decode(out, None)
    assert out == {}


def _ours_dir(tmp_path, when):
    d = tmp_path / f"U_0_{when.strftime('%Y%m%d')}_R_{when.strftime('%H%M%S')}"
    d.mkdir()
    return d


def test_only_the_session_this_run_created_gets_the_host_clock_comparison(tmp_path):
    """The unrelated session is placed at THIS RUN'S TIME-OF-DAY, on an earlier date.

    It used to be a fixed `U_0_20260701_R_030000`, so it only collided with `now` for about six
    minutes a day — and on 2026-08-09 CI ran at 02:59:35 UTC, landed inside the 180 s window, and went
    red. That red was correct: `_session_matches` was reading the trailing HHMMSS and pasting the RUN'S
    date onto it, so any past session at the same clock-minute was judged "ours". Pinning the collision
    makes the test exercise that every run instead of by luck of the clock.
    """
    now = _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None, microsecond=0)
    stamp = now.strftime("%Y-%m-%d %H:%M:%S")
    ours = _ours_dir(tmp_path, now)
    _rec_file(ours, stamp=stamp, name="PPG.REC")
    # same H:M:S as this run, 39 days earlier — the adversarial case, deterministically
    then = now - _dt.timedelta(days=39)
    old = tmp_path / f"U_0_{then.strftime('%Y%m%d')}_R_{then.strftime('%H%M%S')}"
    old.mkdir()
    _rec_file(old, name="ACC.REC")
    (old / "notes.txt").write_text("ignored")
    out = {"record": {"host_utc_start": now.isoformat()}}
    psv.phase_decode(out, str(tmp_path))
    by = {d["file"]: d for d in out["decoded"]}
    assert by["PPG.REC"]["timebase"] == "UTC"
    assert "timebase" not in by["ACC.REC"], "an unrelated file must not be judged against `now`"
    assert set(by) == {"PPG.REC", "ACC.REC"}


def test_decode_without_a_recording_phase_judges_nothing(tmp_path):
    _rec_file(tmp_path, name="PPG.REC")
    out = {}
    psv.phase_decode(out, str(tmp_path))
    assert "timebase" not in out["decoded"][0]


def test_an_undecodable_file_is_reported_against_its_name(tmp_path, monkeypatch):
    _rec_file(tmp_path, name="PPG.REC")

    def boom(*a, **k):
        raise ValueError("not a container")

    monkeypatch.setattr(psv, "decode_rec", boom)
    out = {}
    psv.phase_decode(out, str(tmp_path))
    assert "not a container" in out["decoded"][0]["error"]


def test_a_directory_that_is_not_a_session_is_not_ours():
    e = _dt.datetime(2026, 8, 3, 12, 0, 0)
    assert psv._session_matches("/pull/whatever", e) is False
    assert psv._session_matches("/pull/U_0_R_9999XX", e) is False
    assert psv._session_matches("/pull/U_0_R_995959", e) is False, "6 digits that are not a time"
    assert psv._session_matches("/pull/U_0_R_030000", e) is False, "the right shape, the wrong time"
    assert psv._session_matches("/pull/U_0_R_120059/", e) is True
    # WITH a date, the date is part of the comparison — same clock-minute, wrong day, not ours.
    assert psv._session_matches("/pull/U_0_20260803_R_120059", e) is True
    assert psv._session_matches("/pull/U_0_20260701_R_120059", e) is False, "right time, earlier day"
    assert psv._session_matches("/pull/U_0_20260804_R_120059", e) is False, "right time, next day"
    assert psv._session_matches("/pull/U_0_99999999_R_120059", e) is False, "8 digits that are not a date"
    # …and the midnight case the old same-day paste got backwards: 23:59:50 on 08-02 for a run that
    # started 00:00:05 on 08-03 is 15 s apart, and ours.
    midnight = _dt.datetime(2026, 8, 3, 0, 0, 5)
    assert psv._session_matches("/pull/U_0_20260802_R_235950", midnight) is True


def test_the_session_match_boundaries_the_mutation_gate_found_open():
    """Five surviving mutants in `_session_matches`, all in the date arm this branch added.

    The diff-scoped mutation gate on #1090 reported them; the tests written with that fix pinned the
    BEHAVIOUR (wrong day rejected, midnight accepted) and left the arm's own edges unexamined, so a
    weakened predicate still passed. Each assertion below is tied to the mutant it kills, verified by
    re-applying that mutant — a kill claimed from reading the code is the failure mode this repo keeps
    rediscovering.
    """
    e = _dt.datetime(2026, 8, 3, 12, 0, 0)

    # mutmut_27 (`len(parts) >= 3` -> `> 3`) and mutmut_28 (`-> >= 4`). A THREE-part name is the
    # shortest that still carries a date; the existing fixtures all have five parts, so both mutants
    # read identically. The date must also DIFFER from the run's, or falling back to `expect.date()`
    # lands on the same answer and the mutant survives anyway.
    assert psv._session_matches("/pull/20260803_R_120059", e) is True, "a three-part name still carries its date"
    assert psv._session_matches("/pull/20260701_R_120059", e) is False, "…and that date is still checked"

    # mutmut_32 (`parts[-3].isdigit()` -> `parts[-4].isdigit()`). Every existing fixture has a DIGIT at
    # [-4] ("U_0_…"), so the two indices agree and the mutant is invisible. A non-digit there separates
    # them.
    assert psv._session_matches("/pull/U_x_20260701_R_120059", e) is False, "the date is read from [-3], not [-4]"

    # mutmut_51 (`< 180` -> `<= 180`) and mutmut_52 (`-> < 181`). The window is EXCLUSIVE at 180 s.
    assert psv._session_matches("/pull/U_0_20260803_R_120300", e) is False, "exactly 180 s is outside the window"
    assert psv._session_matches("/pull/U_0_20260803_R_120259", e) is True, "…and 179 s is inside it"
    assert psv._session_matches("/pull/U_0_20260803_R_115700", e) is False, (
        "the window is symmetric — 180 s early is out too"
    )
    assert psv._session_matches("/pull/U_0_20260803_R_115701", e) is True, "…and 179 s early is in"


def test_the_local_clock_helper_is_a_real_epoch():
    assert abs(psv._now_epoch() - _dt.datetime.now().timestamp()) < 5


# ══ the safety net ═══════════════════════════════════════════════════════════════════════════════════


def test_whatever_is_running_gets_stopped_and_verified(monkeypatch):
    dev = _Verity()
    dev.active = {PPG: pmd.OFFLINE_ACTIVE, ACC: pmd.ONLINE_ACTIVE}
    _patch_link(monkeypatch, dev)
    out = {}
    _run(psv.stop_everything("AA:BB", None, out))
    assert sorted(out["left_clean"]["was_active"]) == ["acc", "ppg"]
    assert out["left_clean"]["still_active"] == []


def test_a_stop_that_cannot_be_verified_says_so_loudly(monkeypatch):
    """The stop write can be refused by the same deafness that broke the run, so the guard cannot fire.
    Silence here would read as 'clean'."""
    _patch_link(monkeypatch, _Verity(), found=False)
    out = {}
    _run(psv.stop_everything("AA:BB", None, out))
    assert "COULD NOT VERIFY" in out["left_clean"]["error"]
    assert "--no-write" in out["left_clean"]["action"]


# ══ the driver ═══════════════════════════════════════════════════════════════════════════════════════


def _stub_phases(monkeypatch, failing=()):
    """Returns `seen`: the positional arguments each stubbed phase was CALLED WITH.

    The stubs used to take `*a` and throw it away, which left every argument of every phase call in
    `survey` invisible — 26 mutants that replaced an address, an adapter, a measurement or a duration
    with None, or dropped one entirely, all survived a suite that asserted only that the phase ran.
    `survey` is the one place those arguments are assembled, and a phase handed the wrong one fails
    inside BLE code with a message about the device."""
    seen: dict[str, tuple] = {}

    async def mk(name):
        if name in failing:
            raise RuntimeError(f"{name} died")

    for name in ("identity", "capability", "record", "flash"):

        def make(n):
            async def fn(*a, **k):
                seen[n] = a
                a[-1][n] = "ran"
                await mk(n)

            return fn

        monkeypatch.setattr(psv, f"phase_{name}", make(name))
    monkeypatch.setattr(psv, "daemon_holds_link", lambda: False)

    def decode(*a, **k):
        seen["decode"] = a

    monkeypatch.setattr(psv, "phase_decode", decode)

    async def stop(*a, **k):
        seen["stop"] = a
        a[-1]["left_clean"] = {"was_active": []}

    monkeypatch.setattr(psv, "stop_everything", stop)
    return seen


def test_one_dead_phase_does_not_cost_the_others(monkeypatch):
    """Each phase writes its findings into the report as it goes, so a crash at phase 3 still hands over
    phases 1-2 — the link is the scarce resource, not the analysis."""
    _stub_phases(monkeypatch, failing={"capability"})
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, True))
    assert out["identity"] == "ran" and out["record"] == "ran" and out["flash"] == "ran"
    assert "capability died" in out["phase_errors"]["capability"]
    assert out["left_clean"] == {"was_active": []}


def test_no_write_skips_the_recording_and_the_stop(monkeypatch):
    _stub_phases(monkeypatch)
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, False))
    assert "record" not in out
    assert "left_clean" not in out, "nothing was started, so there is nothing to stand down"


def test_main_writes_the_report_and_signals_a_partial_run(monkeypatch, tmp_path, capsys):
    async def fake(*a, **k):
        return {"address": a[0], "phase_errors": {"flash": "boom"}}

    monkeypatch.setattr(psv, "survey", fake)
    p = str(tmp_path / "survey.json")
    assert psv.main(["--address", "AA:BB", "--json", p, "--meas", "acc"]) == 1
    capsys.readouterr()
    assert json.load(open(p))["address"] == "AA:BB"


def test_main_returns_zero_on_a_clean_run(monkeypatch, capsys):
    seen = {}

    async def fake(address, adapter, meas, seconds, pull_dir, do_write):
        seen.update(meas=meas, do_write=do_write, seconds=seconds)
        return {"ok": True}

    monkeypatch.setattr(psv, "survey", fake)
    assert psv.main(["--address", "AA:BB", "--no-write", "--record-seconds", "9"]) == 0
    assert "ok" in capsys.readouterr().out
    assert seen == {"meas": PPG, "do_write": False, "seconds": 9.0}


# ══ §∅ · A CONFIRMATION MAY NOT BE DRAWN FROM SILENCE (2026-09-24) ═══════════════════════════════
# ABSENCE-SURVEY row probe_verity_survey.py:335 (F1). Every status read was
# `parse_status_response(await cp.send(...) or b"")`, so an unanswered read parsed to `{}` — and
# `is_recording({}, meas)` is False by construction. The SAME silence therefore gave a safe-looking
# false NEGATIVE on one line and a fabricated POSITIVE on the next: `stopped_confirmed_by_device =
# not False = True`, i.e. the device "confirmed" a stop on a read it never answered.
_OP_STATUS_CODE = psv.pmd._OP_STATUS


def test_PLANT_a_silent_status_read_does_not_CONFIRM_the_stop(monkeypatch):
    """The dangerous half. `not is_recording({})` is True, so silence used to publish the stop."""
    dev = _Verity(silent={_OP_STATUS_CODE})
    monkeypatch.setattr(psv, "CP_REPLY_TIMEOUT_S", 0.05)  # else 6 s x every retry
    _patch_link(monkeypatch, dev)
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    rec = out["record"]
    assert rec["status_after_answered"] is False, "the device never answered the status read"
    assert rec["stopped_confirmed_by_device"] is None, (
        f"a stop the device never confirmed must not read as confirmed: got {rec['stopped_confirmed_by_device']!r}"
    )


def test_PLANT_a_silent_status_read_does_not_deny_the_recording_either(monkeypatch):
    """The other half. False here is ALSO a claim about the device, from the same silence."""
    dev = _Verity(silent={_OP_STATUS_CODE})
    monkeypatch.setattr(psv, "CP_REPLY_TIMEOUT_S", 0.05)  # else 6 s x every retry
    _patch_link(monkeypatch, dev)
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    rec = out["record"]
    assert rec["status_during_answered"] is False
    assert rec["recording_confirmed_by_device"] is None, (
        f"unanswered is not 'not recording': got {rec['recording_confirmed_by_device']!r}"
    )


def test_PLANT_left_clean_is_not_claimed_from_a_silent_re_read(monkeypatch):
    """`still_active: []` is the positive claim the backstop exists to make — not from silence."""
    dev = _Verity(silent={_OP_STATUS_CODE})
    monkeypatch.setattr(psv, "CP_REPLY_TIMEOUT_S", 0.05)  # else 6 s x every retry
    _patch_link(monkeypatch, dev)
    out = {}
    _run(psv.stop_everything("AA:BB", None, out))
    clean = out["left_clean"]
    assert clean.get("status_answered") == {"before": False, "after": False}
    assert clean["still_active"] is None, f"'left clean' from silence: {clean!r}"
    assert clean["was_active"] is None, "and which streams were active is equally unmeasured"


def test_CONTROL_an_answered_device_still_confirms_exactly_as_before(monkeypatch):
    """The refusal must not fire on the ordinary case. Asserts only keys that exist on BOTH sides of
    this change, so it runs against origin/main and passes there."""
    dev = _Verity()
    _patch_link(monkeypatch, dev)
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    rec = out["record"]
    assert rec["recording_confirmed_by_device"] is True
    assert rec["stopped_confirmed_by_device"] is True
    out2 = {}
    _run(psv.stop_everything("AA:BB", None, out2))
    assert out2["left_clean"]["still_active"] == []


def test_an_UNANSWERED_settings_query_is_None_not_an_empty_menu():
    """ABSENCE-SURVEY dc5852859e57: {} means "this mode has no settings"; a timed-out query says nothing."""
    assert psv._settings(None) is None
    assert psv._settings(b"") == {}


def test_an_UNNAMED_setting_id_is_named_by_its_hex_code():
    # 0x09 has no name and no listed width, so it takes the default of two bytes. 0x03 is four bytes wide.
    assert psv._settings(b"\xf0\x01\x01\x00\x00\x09\x01\x07\x00") == {"setting_0x09": [7]}
    assert psv._settings(b"\xf0\x01\x01\x00\x00\x03\x01\x07\x00\x00\x00") == {"setting_0x03": [7]}


def test_the_HARDWARE_timing_values(monkeypatch):
    """The fixture shortens them for speed; these are what the probe uses on a real link."""
    monkeypatch.undo()
    assert (psv.SETTLE_SEC, psv.CP_REPLY_TIMEOUT_S, psv.CP_PACE_S) == (6.0, 6.0, 0.25)


def test_the_pacing_is_read_at_CALL_time(monkeypatch):
    slept = []

    async def rec(s):
        slept.append(s)

    class _C:
        async def write_gatt_char(self, *_a, **_k):
            return None

    monkeypatch.setattr(psv, "CP_PACE_S", 0.007)
    monkeypatch.setattr(psv.asyncio, "sleep", rec)
    cp = psv.Control(_C())
    assert _run(cp.send(psv.pmd.status_cmd(), timeout=0.001)) is None
    assert slept == [0.007]


# ── Control.send: survivors through the Codex reader, each verified against the original ───────────
class _StrictCP:
    """Records every write; answers ONLY a write to the PMD control point with response=True, as the real
    characteristic does, and can refuse."""

    def __init__(self, q, reply=b"\xf0\x05", refuse=None):
        self.q, self.reply, self.refuse, self.writes = q, reply, refuse, []

    async def write_gatt_char(self, uuid, data, response=False):
        self.writes.append((uuid, bytes(data), response))
        if self.refuse:
            raise self.refuse
        if uuid == psv.pmd.PMD_CONTROL and response is True:
            self.q.put_nowait(self.reply)


def _cp(**kw):
    cp = psv.Control(None)
    cp.client = _StrictCP(cp.q, **kw)
    return cp


def test_send_writes_the_CONTROL_POINT_with_a_confirmed_write_and_logs_the_reply():
    cp = _cp()
    assert _run(cp.send(b"\x05")) == b"\xf0\x05"
    assert cp.client.writes == [(psv.pmd.PMD_CONTROL, b"\x05", True)]
    assert cp.log == [{"sent": "05", "reply": "f005"}]


def test_a_refused_write_is_logged_with_the_exception_name_and_re_raised():
    cp = _cp(refuse=ValueError("denied"))
    with pytest.raises(ValueError):
        _run(cp.send(b"\x05"))
    assert cp.log == [{"sent": "05", "refused": "ValueError: denied"}]


def test_an_EXPLICIT_timeout_overrides_the_default_one(monkeypatch):
    """The limit that `send` hands to `wait_for` is read, and no reply is raced against it: a late reply inside an
    explicit 50 ms failed on a loaded rig (board #26103). An explicit 0 is a limit too, and not an absent one."""
    asked = []

    async def _record(aw, timeout):
        asked.append(timeout)
        return await aw  # the reply is in the queue already

    monkeypatch.setattr(psv.asyncio, "wait_for", _record)
    cp = _cp()
    for given in ({"timeout": 0.05}, {"timeout": 0}, {}):
        assert _run(cp.send(b"\x05", **given)) == b"\xf0\x05"
    assert asked == [0.05, 0, psv.CP_REPLY_TIMEOUT_S]


def test_every_phase_is_HANDED_the_device_the_job_and_the_one_report(tmp_path, monkeypatch):
    """`survey` is where the address, the adapter, the measurement, the duration and the pull
    directory are assembled and distributed. A phase handed the wrong one — or handed None — fails
    deep inside BLE or filesystem code with a message about THAT, which is the three-frames-deep
    report this module exists to avoid. Nothing observed any of it: the stubs took `*a`."""
    seen = _stub_phases(monkeypatch)
    pull = str(tmp_path / "pull")
    out = _run(psv.survey("AA:BB", "hci1", PPG, 2.5, pull, True))
    assert seen["identity"] == ("AA:BB", "hci1", out)
    assert seen["capability"] == ("AA:BB", "hci1", out)
    assert seen["record"] == ("AA:BB", "hci1", PPG, 2.5, out), "the measurement AND its duration"
    assert seen["flash"] == ("AA:BB", "hci1", pull, out), "flash alone takes the pull directory"
    assert seen["decode"] == (out, pull), "decode reads the report it is given, and the files beside it"
    assert seen["stop"] == ("AA:BB", "hci1", out), "and the stand-down addresses the same device"


def test_the_start_stamp_is_taken_in_UTC_not_in_the_boxs_local_time(monkeypatch):
    """`started_utc` names its own zone, and every consumer rebuilds a wall-clock from it (the Clock
    Contract). `datetime.now()` with no zone gives local civil time, which on this box is five hours
    from what the field claims — and on a UTC runner the two are identical, so no comparison of the
    VALUE can see the difference. What is asserted is therefore the zone that was asked for."""
    asked = []

    class _Rec:
        @classmethod
        def now(cls, tz=None):
            asked.append(tz)
            return _dt.datetime(2026, 11, 29, 3, 0, 0, tzinfo=_dt.timezone.utc)

    monkeypatch.setattr(psv, "daemon_holds_link", lambda: True)
    monkeypatch.setattr(psv, "_dt", _types.SimpleNamespace(datetime=_Rec, timezone=_dt.timezone))
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, True))
    assert asked == [_dt.timezone.utc], f"the stamp must be taken in UTC; asked for {asked}"
    assert out["started_utc"] == "2026-11-29T03:00:00", "and stored naive, as the contract requires"


def test_a_dead_phase_is_recorded_with_the_EXCEPTION_TYPE_not_just_its_message(monkeypatch):
    """The type is half the entry. A `TimeoutError` and a `BleakDBusError` carrying the same words
    mean different next actions, and the message alone sends the reader to the traceback this report
    exists to replace."""
    _stub_phases(monkeypatch, failing={"capability"})
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, True))
    assert out["phase_errors"]["capability"] == "RuntimeError: capability died"


# ══ Tern batch 15 unit 3 (board #10966) · S1, S2, S3, S4, S6, S7 and the TLV tokenizer ═════════════


def test_the_start_tlv_tokenizer_reads_a_one_byte_setting_and_a_zero_count():
    """Setting 0x04 is one byte wide; every other id is two. A zero count still names its setting."""
    cmd = bytes([0x02, 0x01, 0x04, 0x02, 0x16, 0x20, 0x00, 0x00])
    assert psv._settings_from_start(cmd) == {"channels": [0x16, 0x20], "rate_hz": []}


def test_the_start_tlv_tokenizer_drops_a_lone_trailing_id_and_keeps_the_rest():
    """An id with no count byte after it is a stub: the complete setting before it survives."""
    assert psv._settings_from_start(bytes([0x02, 0x01, 0x00, 0x01, 0x37, 0x00, 0x04])) == {"rate_hz": [55]}


def test_the_start_tlv_tokenizer_keeps_a_value_whose_high_byte_is_present():
    assert psv._settings_from_start(bytes([0x02, 0x01, 0x00, 0x01, 0x01, 0x01])) == {"rate_hz": [257]}


def test_address_is_required(capsys):
    """S1: a survey with no address would scan for nothing and write to whatever it found."""
    with pytest.raises(SystemExit) as e:
        psv.main([])
    assert e.value.code == 2
    assert "--address" in capsys.readouterr().err


def test_the_default_recording_is_twenty_five_seconds(monkeypatch, capsys):
    """S2: the default is a number nobody passed, so nothing observed it."""
    seen = {}

    async def fake(address, adapter, meas, seconds, pull_dir, do_write):
        seen["seconds"] = seconds
        return {"left_clean": {"still_active": []}}

    monkeypatch.setattr(psv, "survey", fake)
    assert psv.main(["--address", "AA:BB"]) == 0
    capsys.readouterr()
    assert seen["seconds"] == 25.0


def _capture_bleak(monkeypatch, client):
    seen = {}

    async def find(_a, timeout=0):
        return object()

    def make(dev, **kw):
        seen.update(kw)
        return client

    monkeypatch.setattr(psv.BleakScanner, "find_device_by_address", find)
    monkeypatch.setattr(psv, "BleakClient", make)
    return seen


def test_the_link_names_the_adapter_to_bluez_only_when_one_was_given(monkeypatch):
    """S3: the call shape that is known to work. A named adapter travels as bluez={"adapter": …}; no
    adapter passes an empty dict, never None and never a bare string."""
    seen = _capture_bleak(monkeypatch, _Verity())
    _run(psv.phase_identity("AA:BB", "hci1", {}))
    assert seen == {"bluez": {"adapter": "hci1"}}
    seen = _capture_bleak(monkeypatch, _Verity())
    _run(psv.phase_identity("AA:BB", None, {}))
    assert seen == {"bluez": {}}


def test_a_long_recording_is_slept_through_in_at_most_120_seconds(monkeypatch):
    """S7: the status-during read waits the requested time, capped at 120 s. A short request is slept
    in full, so the cap is not a constant 120."""
    slept = []

    async def fake_sleep(s):
        slept.append(s)

    monkeypatch.setattr(psv.asyncio, "sleep", fake_sleep)
    for seconds, want in ((500.0, 120.0), (7.0, 7.0)):
        _patch_link(monkeypatch, _Verity())
        slept.clear()
        _run(psv.phase_record("AA:BB", None, PPG, seconds, {}))
        assert want in slept and max(slept) <= 120.0, (seconds, slept)


def _frames_at(offsets_s):
    anchor = _dt.datetime.fromisoformat(STAMP)
    return anchor, [(_ns(anchor) + int(o * 1e9)) for o in offsets_s]


def _found(offset_s):
    anchor, (ns,) = _frames_at([offset_s])
    return psv.find_rec_frames(_rec_header(STAMP) + _frame(PPG, ns), anchor)


def test_the_frame_window_runs_from_sixty_seconds_before_the_stamp_for_24_hours():
    """S6: lo = stamp − 60 s and hi = lo + 24 h. Each edge is probed one second on each side."""
    assert _found(-59) and not _found(-61)
    hi = 24 * 3600 - 60
    assert _found(hi - 1) and not _found(hi + 1)


def test_a_session_tail_must_be_exactly_six_digits():
    """S4: `strptime` reads "12005" as 12:00:05, so only the length check refuses a five-digit tail."""
    e = _dt.datetime(2026, 8, 3, 12, 0, 5)
    assert psv._session_matches("/pull/U_0_R_120005", e) is True
    assert psv._session_matches("/pull/U_0_R_12005", e) is False, "five digits parse but are not a stamp"
    assert psv._session_matches("/pull/U_0_R_1200055", e) is False, "seven digits are not a stamp"


def test_the_start_tlv_tokenizer_ends_on_a_value_with_no_bytes_left_instead_of_raising():
    """A count that promises a value, then nothing: the setting stays, empty, and no StopIteration escapes."""
    assert psv._settings_from_start(bytes([0x02, 0x01, 0x00, 0x01])) == {"rate_hz": []}


def test_an_unanswered_settings_query_is_named_in_the_record(monkeypatch):
    """∅ An unanswered get_settings parsed to `{}` and the fixed START went out unnamed (Magpie #13758)."""
    _patch_link(monkeypatch, _Verity(silent={0x01}))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["start_source"] == "fixed table: the settings query got no reply"
    assert bytes.fromhex(out["record"]["start_cmd"]) == pmd.as_offline(pmd.START[PPG])


def test_an_answered_settings_query_is_named_as_negotiated(monkeypatch):
    _patch_link(monkeypatch, _Verity())
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["start_source"] == "negotiated from the settings the device answered"


def test_an_unanswered_status_read_is_none_never_nothing_active():
    assert psv._states(None) is None
    assert psv._states(bytes([0xF0, 0x05, 0xFF, 0x00, 0x00, (pmd.OFFLINE_ACTIVE << 6) | PPG])) == {"ppg": "offline"}


# ══ phase 3 · what the record publishes (mutation gate on #7435) ═══════════════════════════════════════


def test_the_record_names_its_measurement_its_hold_and_an_empty_status_before(monkeypatch):
    _patch_link(monkeypatch, _Verity())
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    rec = out["record"]
    assert (rec["measurement"], rec["requested_seconds"]) == ("ppg", 0.01)
    assert rec["status_before"] == {}, "an ANSWERED read with nothing active is {}, never None"


def test_a_state_outside_the_name_table_is_published_raw_never_dropped(monkeypatch):
    """`ACTIVE_NAME.get(s, s)`: a state the table cannot name is shown as its number, not as None."""
    monkeypatch.setattr(psv.pmd, "ACTIVE_NAME", {})
    assert psv._states(bytes([0xF0, 0x05, 0xFF, 0x00, 0x00, (pmd.OFFLINE_ACTIVE << 6) | PPG])) == {"ppg": 2}
    _patch_link(monkeypatch, _Verity(stop_works=False))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["status_during"] == {"ppg": 2}
    assert out["record"]["status_after"] == {"ppg": 2}


def test_a_state_the_table_names_is_published_by_its_name_after_the_stop(monkeypatch):
    _patch_link(monkeypatch, _Verity(stop_works=False))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["status_after"] == {"ppg": "offline"}


def test_the_start_stamp_is_read_on_the_UTC_clock(monkeypatch):
    seen = []

    class _Clock:
        @staticmethod
        def now(tz=None):
            seen.append(tz)
            return _dt.datetime(2026, 1, 2, 3, 4, 5, tzinfo=tz)

    monkeypatch.setattr(
        psv, "_dt", _types.SimpleNamespace(datetime=_Clock, timezone=_dt.timezone, timedelta=_dt.timedelta)
    )
    _patch_link(monkeypatch, _Verity())
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert seen == [_dt.timezone.utc], "the stamp is host UTC, never the local zone"
    assert out["record"]["host_utc_start"] == "2026-01-02T03:04:05"


class _StartReply(_Verity):
    def __init__(self, reply):
        super().__init__()
        self.start_reply = reply

    def _answer(self, data):
        if data[0] == 0x02:
            return self.start_reply
        return _Verity._answer(self, data)


def test_the_start_ack_status_is_byte_3_of_a_reply_of_at_least_4_bytes(monkeypatch):
    _patch_link(monkeypatch, _StartReply(bytes([0xF0, 0x02, PPG, 0x00])))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["start_ack"] == "ok", "four bytes carry the status at index 3"
    _patch_link(monkeypatch, _StartReply(bytes([0xF0, 0x02, PPG])))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["start_ack"] == "no_response", "three bytes carry no status"


def test_an_unknown_start_status_is_named_by_its_code(monkeypatch):
    _patch_link(monkeypatch, _Verity(start_status=0x7F))
    out = {}
    _run(psv.phase_record("AA:BB", None, PPG, 0.01, out))
    assert out["record"]["start_ack"] == "unknown_0x7f"


def test_the_recording_link_goes_to_the_asked_address_on_the_asked_adapter(monkeypatch):
    seen = {}
    dev = _Verity()

    async def find(a, timeout=0):
        seen.setdefault("addr", a)
        return object()

    def mk(_d, **kw):
        seen.setdefault("kw", kw)
        return dev

    monkeypatch.setattr(psv.BleakScanner, "find_device_by_address", find)
    monkeypatch.setattr(psv, "BleakClient", mk)
    _run(psv.phase_record("AA:BB", "hci1", PPG, 0.01, {}))
    assert seen == {"addr": "AA:BB", "kw": {"bluez": {"adapter": "hci1"}}}


@pytest.mark.parametrize("dis,match", [({}, None), ({"model": b""}, None), ({"model": b"INW9Z"}, False)])
def test_U35_3_PLANT_a_model_that_did_not_answer_is_not_a_different_unit(monkeypatch, dis, match):
    _patch_link(monkeypatch, _Verity(dis=dis))
    out = {}
    _run(psv.phase_identity("AA:BB", None, out))
    assert out["identity"]["fcc_id_matches_model"] is match


def test_the_identity_phase_looks_for_the_named_device(monkeypatch):
    asked = []

    async def link(address, adapter, _body):
        asked.append((address, adapter))
        return {}

    monkeypatch.setattr(psv, "_with_link", link)
    _run(psv.phase_identity("AA:BB", "hci1", {}))
    assert asked == [("AA:BB", "hci1")]


def _after(offsets_s, tail=b""):
    """The stamps left out behind a gap, for frames with no payload at these seconds, then `tail`."""
    anchor, stamps = _frames_at(offsets_s)
    b = _rec_header(STAMP) + b"".join(_frame(PPG, ns, payload=b"") for ns in stamps) + tail
    got = psv.frames_after_a_gap(b, anchor, psv.find_rec_frames(b, anchor))
    return [round((ns - _ns(anchor)) / 1e9, 3) for ns in got]


def test_a_recording_with_a_long_gap_counts_the_frames_that_follow_it(tmp_path):
    """The chain stops at a gap of 60 s or more, so a span with no word on it described half a file."""
    anchor, stamps = _frames_at([1, 2, 3, 124, 125])
    p = tmp_path / "PPG.REC"
    p.write_bytes(_rec_header(STAMP) + b"".join(_frame(PPG, ns) for ns in stamps))
    got = psv.decode_rec(str(p))
    assert (got["n_frames"], got["span_sec"]) == (3, 2.0)
    assert (got["frames_after_gap"], got["gap_sec"]) == (2, 121.0)


def test_a_recording_with_no_long_gap_says_that_it_left_out_no_frame(tmp_path):
    got = psv.decode_rec(_rec_file(tmp_path))
    assert got["frames_after_gap"] == 0
    assert "gap_sec" not in got


def test_a_frame_follows_a_gap_from_sixty_seconds_on():
    assert _after([1, 60.999]) == [], "the chain took it"
    assert _after([1, 61]) == [61.0]


def test_the_count_after_a_gap_keeps_the_24_hours_of_the_file_and_its_one_type():
    hi = 24 * 3600 - 60
    assert _after([1, hi - 1, hi]) == [hi - 1], "the edge itself is outside, as in the chain"
    anchor, (ns,) = _frames_at([200])
    assert _after([1], tail=_frame(ACC, ns, payload=b"")) == [], "another type is payload, not a frame"


def test_a_stamp_that_goes_back_in_time_is_not_a_frame():
    assert _after([1, 2, 3, 500, 200]) == [200.0], "one against one: the earlier stamp"
    assert _after([1, 2, 3, 200, 500, 499]) == [200.0, 499.0]
    assert _after([1, 200, 200, 201]) == [200.0, 201.0], "the same stamp again is not a later one"


def test_one_late_stamp_does_not_hide_the_true_frames_behind_it():
    true = [500, 501, 502, 503, 504]
    assert _after([1, 80_000, *true]) == true
    assert _after([1, 500, 501, 80_000, 502, 503, 504]) == true
    assert _after([1, 80_000, 80_001, *true]) == true, "two of them do not outvote five"
    assert _after([1, *true, 80_000]) == [*true, 80_000], "behind the last frame nothing speaks against it"


def test_one_early_stamp_does_not_replace_the_run_before_it():
    assert _after([1, 500, 501, 502, 100, 503]) == [500.0, 501.0, 502.0, 503.0]


def test_a_cut_frame_at_the_end_of_the_file_is_not_counted():
    anchor, (ns,) = _frames_at([200])
    assert _after([1], tail=_frame(PPG, ns, payload=b"")[:-1]) == []


def _rec_at(tmp_path, seconds, payloads=()):
    """A file with one frame at each second after the header stamp, and its path."""
    anchor, stamps = _frames_at(seconds)
    b = _rec_header(STAMP)
    for k, ns in enumerate(stamps):
        b += _frame(PPG, ns, payload=payloads[k] if k < len(payloads) else b"\x00" * 40)
    p = tmp_path / "PPG.REC"
    p.write_bytes(b)
    return str(p), len(b), anchor


def test_the_whole_record_of_a_file_with_a_gap(tmp_path):
    """Each field by value. The fractions of a second sit where a divisor of 1e9 + 1 rounds the other way."""
    path, size, _ = _rec_at(tmp_path, [1.376, 61.375, 61.751, 137.126])
    assert psv.decode_rec(path) == {
        "file": "PPG.REC",
        "bytes": size,
        "header_stamp": "2026-08-03 12:01:20",
        "settings_tlv": {"rate_hz": [55], "resolution_bits": [22], "channels": [4]},
        "n_frames": 3,
        "stream": "ppg",
        "first_frame_utc": "2026-08-03T12:01:21.376000",
        "last_frame_utc": "2026-08-03T12:02:21.751000",
        "span_sec": 60.38,  # 60.375
        "frame_types": [1],
        "frames_after_gap": 1,
        "gap_sec": 75.38,  # 75.375
        "median_frame_gap_ms": 59999.0,
        "stride_bytes": 50,
        "header_vs_first_frame_sec": 1.38,  # 1.376
    }


def test_two_frames_are_enough_for_a_cadence(tmp_path):
    path, _, _ = _rec_at(tmp_path, [1, 2])
    assert psv.decode_rec(path)["median_frame_gap_ms"] == 1000.0


def test_a_file_with_a_stamp_and_no_frame_reports_no_span(tmp_path):
    path, size, _ = _rec_at(tmp_path, [])
    assert psv.decode_rec(path) == {
        "file": "PPG.REC",
        "bytes": size,
        "header_stamp": "2026-08-03 12:01:20",
        "settings_tlv": {"rate_hz": [55], "resolution_bits": [22], "channels": [4]},
        "n_frames": 0,
    }


@pytest.mark.parametrize(
    "ahead_s, minus, verdict",
    [
        (119.94, 119.9, "UTC"),
        (120.0, 120.0, "NOT host UTC — off by 0.03 h (local-civil would be the UTC offset)"),
        (72000.26, 72000.3, "NOT host UTC — off by 20.00 h (local-civil would be the UTC offset)"),
    ],
)
def test_the_timebase_verdict_by_value(tmp_path, ahead_s, minus, verdict):
    path, _, anchor = _rec_at(tmp_path, [1])
    got = psv.decode_rec(path, anchor - _dt.timedelta(seconds=ahead_s))
    assert (got["stamp_minus_host_utc_sec"], got["timebase"]) == (minus, verdict)


def test_the_edges_of_the_gap_search_hold_to_one_nanosecond():
    """A stamp of this century has float steps of 128 ns, so the limits are whole nanoseconds."""
    anchor, (first,) = _frames_at([1])
    end = _ns(anchor) + (24 * 3600 - 60) * 10**9
    stamps = [first + 60 * 10**9 - 1, first + 60 * 10**9, first + 60 * 10**9 + 1, end - 1, end]
    b = _rec_header(STAMP) + b"".join(_frame(PPG, ns, payload=b"") for ns in [first, *stamps])
    chain = [{"offset": len(_rec_header(STAMP)), "sensor_ns": first}]
    assert psv.frames_after_a_gap(b, anchor, chain) == stamps[1:4]


def test_a_late_stamp_inside_an_earlier_payload_is_not_a_frame_after_the_gap(tmp_path):
    anchor, (_, _, late) = _frames_at([1, 2, 500])
    hidden = b"\x00" * 31 + bytes([PPG]) + struct.pack("<Q", late)  # the last nine bytes before the last frame
    path, _, _ = _rec_at(tmp_path, [1, 2], payloads=[hidden])
    got = psv.decode_rec(path)
    assert (got["n_frames"], got["frames_after_gap"]) == (2, 0)


# ── the exit code says whether the sensor was left clean ─────────────────────────────────────────────

_CLEAN: dict = {"left_clean": {"was_active": [], "still_active": []}}


@pytest.mark.parametrize(
    "res, write, code",
    [
        (_CLEAN, True, 0),
        ({"left_clean": {"still_active": ["ppg"]}}, True, 1),
        ({"left_clean": {"still_active": None}}, True, 1),
        ({"left_clean": {"error": "COULD NOT VERIFY: x"}}, True, 1),
        ({}, True, 1),
        ({}, False, 0),
        ({"precondition": "the daemon holds the link"}, True, 2),
        ({"precondition": "the daemon holds the link"}, False, 2),
        ({**_CLEAN, "phase_errors": {"decode": "x"}}, True, 1),
        ({**_CLEAN, "error": "x"}, True, 1),
        ({**_CLEAN, "flash": {"error": "list failed: x"}}, True, 1),
        ({**_CLEAN, "flash": {"n_recordings": 0}}, True, 0),
        ({"flash": {"pulled": [{"session": "s", "error": "x"}]}}, False, 1),
        ({"flash": {"pulled": [{"files": [{"ok": True}, {"ok": False}]}]}}, False, 1),
        ({"flash": {"pulled": [{"files": [{"ok": True}]}]}}, False, 0),
    ],
)
def test_the_exit_code_of_the_survey(monkeypatch, capsys, res, write, code):
    async def fake(*a):
        return res

    monkeypatch.setattr(psv, "survey", fake)
    assert psv.main(["--address", "AA:BB", *([] if write else ["--no-write"])]) == code
    assert json.loads(capsys.readouterr().out) == res


def test_a_survey_cancelled_in_the_record_phase_still_stands_the_sensor_down(monkeypatch):
    """An interrupt arrives as a cancel, and `except Exception` does not catch a cancel."""
    seen = _stub_phases(monkeypatch)
    recording = asyncio.Event()

    async def record(*a):
        recording.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(psv, "phase_record", record)

    async def go():
        task = asyncio.create_task(psv.survey("AA:BB", "hci1", PPG, 1.0, None, True))
        await recording.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    _run(go())
    assert seen["stop"][:2] == ("AA:BB", "hci1")
    assert "flash" not in seen and "decode" not in seen
    assert psv.PARTIAL["identity"] == "ran" and psv.PARTIAL["left_clean"] == {"was_active": []}


def test_a_decode_that_raises_comes_after_the_stop_and_is_named(monkeypatch):
    seen = _stub_phases(monkeypatch)

    def decode(*a):
        assert "stop" in seen
        raise ValueError("bad bytes")

    monkeypatch.setattr(psv, "phase_decode", decode)
    out = _run(psv.survey("AA:BB", None, PPG, 1.0, None, True))
    assert out["phase_errors"] == {"decode": "ValueError: bad bytes"}


def test_a_second_survey_starts_with_an_empty_report(monkeypatch):
    _stub_phases(monkeypatch)
    psv.PARTIAL["left_clean"] = "of an earlier run"
    assert "left_clean" not in _run(psv.survey("AA:BB", None, PPG, 1.0, None, False))


@pytest.mark.parametrize("exc", [KeyboardInterrupt(), RuntimeError("bus gone")])
def test_an_interrupted_survey_prints_the_report_of_the_phases_that_ran(monkeypatch, capsys, exc):
    async def stopped(*a):
        psv.PARTIAL.clear()
        psv.PARTIAL.update(_CLEAN, identity="ran")
        raise exc

    monkeypatch.setattr(psv, "survey", stopped)
    assert psv.main(["--address", "AA:BB"]) == 1
    got = json.loads(capsys.readouterr().out)
    assert got == {**_CLEAN, "identity": "ran", "error": f"{type(exc).__name__}: {exc}"}


def test_a_file_that_cannot_be_written_does_not_cost_the_survey(monkeypatch, capsys, tmp_path):
    async def fake(*a):
        return _CLEAN

    monkeypatch.setattr(psv, "survey", fake)
    assert psv.main(["--address", "AA:BB", "--json", str(tmp_path)]) == 1
    got = capsys.readouterr()
    assert json.loads(got.out) == _CLEAN
    assert got.err.startswith(f"could not write {tmp_path}: ")
