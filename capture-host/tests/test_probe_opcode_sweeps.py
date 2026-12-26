# tepna-capture — tests/test_probe_opcode_sweeps.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The two opcode sweeps. Both send commands nobody understands to firmware nobody here wrote, so what is
# pinned is the SAFETY, not the happy path:
#
#   * neither may send anything without explicit consent;
#   * the Polar sweep must never send 0x08/0x09 — they persist across power cycles, so an armed trigger
#     makes the device record by itself on every boot;
#   * both must ABORT at the first unexplained state change rather than keep poking;
#   * both must leave nothing running.
#
# The two differ in what their evidence is worth, and the tests say so: PMD has a STATUS FIELD, so
# `invalid_op` proves absence; OxyII has none, so silence is "no evidence" and only REPLIES count.

import asyncio
import json

import pytest

import polar_pmd as pmd
import probe_oxyii_opcodes as oxs
import probe_pmd_opcodes as pms


def _run(c):
    return asyncio.run(c)


@pytest.fixture(autouse=True)
def _no_baseline_wait(monkeypatch):
    """The ~1 s spacing between baseline samples matches the ring's 1 Hz frame cadence — a hardware fact,
    not a test fact. The COUNT still applies, so the sampling logic is exercised for real.

    The reply timeouts and the PMD command spacing are shortened the same way. All four are read at
    CALL time; a constant bound as a default is out of this fixture's reach, which is how the gap patch
    above did nothing for as long as it existed (`test_the_baseline_gap_patch_REACHES_learn_baseline`)."""
    monkeypatch.setattr(oxs, "BASELINE_GAP_S", 0.0)
    # NO TEST MAY WAIT WITHOUT A BOUND. Every real wait passes a number; a `None` timeout can only come
    # from a defect (or a mutant that drops one), and against a fake that never answers it waits
    # FOREVER — the mutation gate then records a timeout (UNDECIDED), never a kill. Failing it here, at
    # once, turns every such wait into a fast, attributable failure.
    _real_wait_for = asyncio.wait_for

    async def _bounded_wait_for(aw, timeout):
        if timeout is None:
            if hasattr(aw, "close"):
                aw.close()
            raise AssertionError("an unbounded wait: wait_for(..., timeout=None)")
        return await _real_wait_for(aw, timeout)

    monkeypatch.setattr(oxs.asyncio, "wait_for", _bounded_wait_for)

    # NO TEST MAY SPAWN A REAL PROCESS. The wedge recovery runs `bluetoothctl power off/on` with real 2-3 s
    # settles; a test (or a mutant) that reaches it unstubbed would power-cycle THIS machine's adapter and
    # wait it out. Refused here; `_cycle_adapter` reads the refusal as a failed best-effort recovery. The
    # tests that drive it on purpose install their own spawn on top of this.
    async def _no_spawn(*a, **k):
        raise AssertionError(f"a test tried to spawn a real process: {a[:3]}")

    monkeypatch.setattr(oxs.asyncio, "create_subprocess_exec", _no_spawn)
    monkeypatch.setattr(oxs, "REPLY_TIMEOUT_S", 0.01)
    monkeypatch.setattr(pms, "SEND_SPACING_S", 0.0)
    monkeypatch.setattr(pms, "REPLY_TIMEOUT_S", 0.01)

    # NO TEST MAY USE A REAL RADIO. A test that reaches the scan without its own stub gets a refusal; both
    # sweeps share this class.
    async def _no_scan(*a, **k):
        raise AssertionError("a test tried to scan with a real adapter")

    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", _no_scan)
    monkeypatch.setattr(pms, "require_free_link", lambda: None)  # no test asks this machine for its daemon


# FIRST IN THE FILE ON PURPOSE: mutmut stops at the first failing test, and a mutant that drops a
# reply timeout makes every UNBOUNDED sweep test below wait forever. These bounded tests fail it in
# 1 s before any of those can hang — otherwise it is UNDECIDED (a timeout), never killed.
# ── the two send() contracts, each call under an OUTER bound so a mutant that waits forever FAILS ───
class _Link:
    """Records every write; `reply` (if set) is queued on the probe's own queue as the device answer."""

    def __init__(self, owner_q=None, reply=None):
        self.writes, self.q, self.reply = [], owner_q, reply

    async def start_notify(self, *_a):
        return None

    async def write_gatt_char(self, char, data, response=None):
        self.writes.append((char, bytes(data), response))
        if self.reply is not None:
            self.q.put_nowait(self.reply)


def _bounded(coro):
    return _run(asyncio.wait_for(coro, 1.0))


def test_ring_send_writes_the_encoded_op_and_returns_the_FRESH_reply():
    fresh = oxs.oxyii.encode(0x04, b"fresh")  # a reply is a frame that DECODES with the op asked for
    r = oxs.Ring(None)
    r.c = _Link(r.q, reply=fresh)
    r.q.put_nowait(oxs.oxyii.encode(0x04, b"stale"))  # left over from an earlier op: drained, never returned
    assert _bounded(r.send(0x04, b"\x01")) == fresh
    assert r.c.writes == [(oxs.oxyii.OXYII_WRITE, oxs.oxyii.encode(0x04, b"\x01"), False)]
    assert r.q.empty()


def test_ring_send_returns_None_on_an_unanswered_op_and_honours_an_explicit_timeout(monkeypatch):
    seen = []
    real = asyncio.wait_for

    async def rec(aw, timeout):
        seen.append(timeout)
        return await real(aw, timeout)

    r = oxs.Ring(None)
    r.c = _Link()
    assert _bounded(r.send(0x04)) is None
    monkeypatch.setattr(oxs.asyncio, "wait_for", rec)
    r2 = oxs.Ring(None)  # a fresh queue: asyncio binds one to the loop it first waited on
    r2.c = _Link()
    assert _bounded(r2.send(0x04, timeout=0.004)) is None
    assert seen[-1] == 0.004 and r.c.writes[0] == (oxs.oxyii.OXYII_WRITE, oxs.oxyii.encode(0x04, b""), False)


def test_control_send_spaces_writes_the_cmd_and_returns_the_FRESH_reply(monkeypatch):
    slept = []
    real_sleep = asyncio.sleep

    async def rec_sleep(s):
        slept.append(s)
        await real_sleep(0)

    monkeypatch.setattr(pms, "SEND_SPACING_S", 0.007)
    monkeypatch.setattr(pms.asyncio, "sleep", rec_sleep)
    c = pms.Control(None)
    fresh = bytes([0xF0, 0x05, 0xFF, 0x00, 0x00])  # a reply is a frame that NAMES the opcode asked for
    c.client = _Link(c.q, reply=fresh)
    c.q.put_nowait(b"stale")
    assert _bounded(c.send(b"\x05")) == fresh
    assert slept == [0.007] and c.client.writes == [(pms.pmd.PMD_CONTROL, b"\x05", True)]
    assert c.q.empty()


def test_control_send_returns_None_on_no_reply_and_honours_an_explicit_timeout(monkeypatch):
    seen = []
    real = asyncio.wait_for

    async def rec(aw, timeout):
        seen.append(timeout)
        return await real(aw, timeout)

    c = pms.Control(None)
    c.client = _Link()
    assert _bounded(c.send(b"\x05")) is None
    monkeypatch.setattr(pms.asyncio, "wait_for", rec)
    c2 = pms.Control(None)
    c2.client = _Link()
    assert _bounded(c2.send(b"\x05", timeout=0.004)) is None
    assert seen[-1] == 0.004


# ══ Polar PMD sweep ══════════════════════════════════════════════════════════════════════════════════


def _ack(status=0x00, op=0x05, meas=0xFF):
    return bytes([0xF0, op, meas, status, 0x00])


def _status(*active):
    """A success reply to the status read: PPG and ACC named, each `(measurement, state)` of `active` set."""
    states = {pmd.PPG: 0, pmd.ACC: 0, **dict(active)}
    return _ack(0x00, 0x05) + bytes((s << 6) | m for m, s in states.items())


_IDLE = _status()


class _PmdClient:
    """A device that is idle and answers every read, unless `replies` says otherwise for an opcode."""

    def __init__(self, replies=None, default=0x01):
        self.replies, self.default, self.writes, self._cb = {0x05: _IDLE, **(replies or {})}, default, [], None
        self.is_connected = True
        self.services = ["gatt"]

    async def connect(self):
        pass

    async def disconnect(self):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def start_notify(self, _c, cb):
        self._cb = cb

    async def write_gatt_char(self, _c, data, response=False):
        op = data[0]
        self.writes.append(bytes(data))
        r = self.replies.get(op, _ack(self.default, op, data[1] if len(data) > 1 else 0xFF))
        if r is not None and self._cb:
            self._cb(0, bytearray(r))


def _patch_pmd(monkeypatch, client):
    async def find(_a, timeout=0):
        return object()

    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", find)
    monkeypatch.setattr(pms, "BleakClient", lambda dev, **kw: client)


def test_pmd_refuses_to_send_without_consent(capsys):
    assert pms.main(["--address", "AA:BB"]) == 2
    assert "refusing" in capsys.readouterr().out


def test_pmd_dry_run_sends_nothing_and_shows_the_plan(capsys):
    assert pms.main(["--address", "AA:BB", "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "nothing was sent" in out and "0x08" in out


def test_pmd_never_plans_the_persistent_trigger_writes():
    res = _run(pms.run("AA:BB", None, 0x00, 0x0F, include_dangerous=False, dry_run=True))
    assert "0x08" not in res["planned"] and "0x09" not in res["planned"]
    assert "persists across power cycles" in res["skipped"]["0x08"]


def test_pmd_include_dangerous_is_the_only_way_to_reach_them():
    res = _run(pms.run("AA:BB", None, 0x00, 0x0F, include_dangerous=True, dry_run=True))
    assert "0x08" in res["planned"]


def test_pmd_distinguishes_absent_from_present_by_status(monkeypatch):
    """The whole method: invalid_op means the OPCODE is absent; anything else means it exists."""
    c = _PmdClient(replies={0x02: _ack(0x02, 0x02), 0x0B: _ack(0x01, 0x0B)}, default=0x01)
    _patch_pmd(monkeypatch, c)
    res = _run(pms.run("AA:BB", None, 0x02, 0x0B, False, False))
    assert res["opcodes"]["0x02"]["exists"] is True
    assert res["opcodes"]["0x0b"]["exists"] is False


def test_pmd_a_bare_ok_is_flagged_as_having_executed(monkeypatch):
    c = _PmdClient(replies={0x05: _ack(0x00, 0x05)}, default=0x01)
    _patch_pmd(monkeypatch, c)
    res = _run(pms.run("AA:BB", None, 0x05, 0x05, False, False))
    assert res["opcodes"]["0x05"]["executed_bare"] is True


def test_pmd_aborts_when_state_changes(monkeypatch):
    """An unknown op that returns ok AND moves the device must stop the sweep — finding out WHICH op did
    it matters more than finishing the table."""
    seq = {"n": 0}

    class _Moving(_PmdClient):
        async def write_gatt_char(self, _c, data, response=False):
            op = data[0]
            self.writes.append(bytes(data))
            if op == 0x05:
                seq["n"] += 1
                r = _ack(0x00, 0x05) if seq["n"] < 2 else bytes([0xF0, 0x05, 0xFF, 0x00, 0x42])
            elif op == 0x0B:
                r = _ack(0x00, 0x0B)
            else:
                r = _ack(0x01, op, data[1] if len(data) > 1 else 0xFF)
            if self._cb:
                self._cb(0, bytearray(r))

    c = _Moving()
    _patch_pmd(monkeypatch, c)
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0F, False, False))
    assert res.get("aborted_at") == "0x0b"
    assert "state changed" in res["abort_reason"]


def test_pmd_a_gatt_refusal_stops_rather_than_being_read_as_a_verdict(monkeypatch):
    class _Deaf(_PmdClient):
        async def write_gatt_char(self, _c, data, response=False):
            # The snapshot must succeed — only the SWEPT opcode goes deaf, which is the case under test.
            if data[0] in (0x05, 0x06, 0x07, 0x01):
                if self._cb:
                    self._cb(0, bytearray(_ack(0x00, data[0], data[1] if len(data) > 1 else 0xFF)))
                return
            raise RuntimeError("GATT Protocol Error: Unlikely Error")

    _patch_pmd(monkeypatch, _Deaf())
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0F, False, False))
    assert "gatt_refused" in res["opcodes"]["0x0b"]
    assert "cannot distinguish device state from link state" in res["abort_reason"]


def test_pmd_stops_what_the_sweep_started_and_reads_the_status_again(monkeypatch):
    c = _Starts(pmd.PPG)
    _patch_pmd(monkeypatch, c)
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0C, False, False))
    assert res["stopped"] == ["ppg"] and res["left_running"] == []
    assert res["stop_replies"] == {"ppg": "ok"}
    assert c.writes[-3:] == [bytes([0x05]), pmd.stop_cmd(pmd.PPG), bytes([0x05])], "the stop, then a second read"


def test_pmd_a_missing_device_is_reported(monkeypatch):
    async def none(_a, timeout=0):
        return None

    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", none)
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0C, False, False))
    assert "not found" in res["error"]


def test_pmd_main_writes_json_and_reports(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", lambda *a, **k: _wrap(None))
    p = str(tmp_path / "o.json")
    assert pms.main(["--address", "AA:BB", "--i-accept-the-risk", "--json", p]) == 1
    capsys.readouterr()
    assert "not found" in open(p).read()


async def _wrap(v):
    return v


def test_pmd_status_of_a_missing_reply_is_no_response():
    assert pms.status_of(None)[1] == "no_response"
    assert pms.status_of(_ack(0x0D))[1] == "in_charger"
    assert pms.status_of(b"\x00")[1] == "malformed_reply", "a bare reply carries no status byte"


def test_pmd_control_send_times_out_to_none(monkeypatch):
    c = _PmdClient()
    c._cb = None
    cp = pms.Control(c)
    _run(cp.start())

    async def silent(_ch, data, response=False):
        pass

    c.write_gatt_char = silent
    assert _run(cp.send(b"\x05", timeout=0.01)) is None


# ══ OxyII sweep ══════════════════════════════════════════════════════════════════════════════════════


def test_oxyii_refuses_without_consent(capsys):
    assert oxs.main(["--address", "AA:BB"]) == 2
    assert "no 'invalid_op' to hide behind" in capsys.readouterr().out


def test_oxyii_dry_run_names_the_weaker_evidence(capsys):
    assert oxs.main(["--address", "AA:BB", "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "no evidence" in out, "silence must not be reported as absence"
    assert "AUTH" in out and "SET_UTC_TIME" in out


def test_oxyii_skips_every_known_op():
    res = _run(oxs.run("AA:BB", None, 0x00, 0xFF, dry=True))
    assert res["planned"] == 256 - len(oxs.KNOWN)
    assert set(oxs.KNOWN) == {0xFF, 0x10, 0x04, 0xC0, 0xF1, 0xF2, 0xF3, 0xF4}


class _RingClient:
    def __init__(self, responders=(), live=oxs.oxyii.encode(oxs.oxyii.OP_LIVE, b"\x11\x22", flag=1)):
        self.responders, self.live, self.writes, self._cb = set(responders), live, [], None
        self.is_connected = True

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def start_notify(self, _c, cb):
        self._cb = cb

    async def write_gatt_char(self, _c, data, response=False):
        op = data[1]
        self.writes.append(op)
        if op == oxs.oxyii.OP_LIVE:
            self._cb(0, bytearray(self.live))
        elif op in self.responders:
            self._cb(0, bytearray(oxs.oxyii.encode(op, b"\x01")))


_DEV_SENTINEL = object()  # identity matters: the device handed to BleakClient must be the one FOUND


def _patch_ring(monkeypatch, client):
    """The double RECORDS what it was called with.

    A double that ignores its arguments makes every argument untestable, and coverage cannot see the
    hole. The diff-scoped mutation gate found 43 survivors on this file at 100% statement+branch, and
    almost all were of the form `f(address, …)` -> `f(None, …)`: nothing observable changed because
    nothing looked. `seen` is what closes that."""
    seen = {"find": [], "client": []}

    async def find(addr, timeout=0):
        seen["find"].append((addr, timeout))
        return _DEV_SENTINEL

    def mk(dev, **kw):
        seen["client"].append(dev)
        return client

    monkeypatch.setattr(oxs.BleakScanner, "find_device_by_address", find)
    monkeypatch.setattr(oxs, "BleakClient", mk)
    return seen


def test_oxyii_records_which_ops_replied(monkeypatch):
    _patch_ring(monkeypatch, _RingClient(responders={0x20}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert res["responders"] == ["0x20"]
    assert res["opcodes"]["0x21"]["replied"] is False


class _Live(_RingClient):
    """A ring whose live frame is built per-call: `noisy` bytes churn on their own, and an opcode in
    `effects` permanently rewrites a byte. That separates the two things the detector must tell apart."""

    def __init__(self, noisy=(), effects=None, scratch=None, drift=None, **kw):
        super().__init__(**kw)
        self.noisy, self.effects, self.applied, self.tick = set(noisy), effects or {}, {}, 0
        self.scratch = scratch  # a byte ANY command write perturbs — device state it is not
        self.drift = drift  # a byte that wanders slowly, like SpO2 over a long sweep
        self.nth_cmd = self.reads = 0

    HDR = 7  # [A5, op, ~op, flag, seq, len_lo, len_hi]

    def _frame(self):
        """A REAL frame — built through oxyii.encode, so the reassembler accepts it and the trailing
        CRC moves with the payload exactly as the device's does (and is excluded as volatile for it)."""
        p = bytearray(b"\x00\x00\x00\x00\xc7\x00\x62\x48\x00\x00\x00\x00")
        self.tick += 1
        if self.drift is not None:
            self.reads += 1
            # holds still for the ~10-sample null, then wanders — exactly SpO2's behaviour
            p[self.drift - self.HDR] = (0x62 - max(0, self.reads - 10)) & 0xFF
        for i in self.noisy:  # `i` is a FRAME index, as the report reports
            p[i - self.HDR] = (self.tick * 37 + i) & 0xFF
        for i, v in self.applied.items():
            p[i - self.HDR] = v
        return oxs.oxyii.encode(oxs.oxyii.OP_LIVE, bytes(p))

    async def write_gatt_char(self, _c, data, response=False):
        op = data[1]
        self.writes.append(op)
        if op == oxs.oxyii.OP_LIVE:
            self._cb(0, bytearray(self._frame()))
        else:
            if self.scratch is not None:  # every command moves it, documented ones included
                self.nth_cmd += 1
                self.applied[self.scratch] = (0x30 + self.nth_cmd) & 0xFF
            if op in self.effects:
                self.applied.update(self.effects[op])
            if op in self.effects or op in self.responders:
                self._cb(0, bytearray(oxs.oxyii.encode(op, b"\x01")))


def test_oxyii_a_self_churning_live_frame_is_not_read_as_an_effect(monkeypatch):
    """THE FALSE POSITIVE. Measured 2026-08-03 on a WORN ring: 4 of 4 consecutive frames differ with
    NOTHING sent — plethysmogram, sequence counter, checksum. The old detector compared raw frames and
    tripped on the very first opcode swept, which would have condemned an innocent op and stopped the
    sweep 247 opcodes early."""
    c = _Live(noisy={8, 9, 10}, responders={0x20, 0x21, 0x22})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert "aborted_at" not in res, "self-churn must not be attributed to an opcode"
    assert res["baseline"]["volatile_bytes"] == [8, 9, 10, 19], "the CRC moves with them"
    assert len(res["opcodes"]) == 3


def test_oxyii_aborts_when_a_byte_that_held_constant_moves(monkeypatch):
    """The real signal, buried in that churn: byte 11 held `c7` across the baseline and went to `00`."""
    c = _Live(noisy={8, 9, 10}, effects={0x20: {11: 0x00}})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x25, dry=False))
    assert res["aborted_at"] == "0x20"
    assert res["opcodes"]["0x20"]["state_changed"] == {"byte_positions": [11], "before": [0xC7], "after": [0x00]}
    assert "did NOT move again under the control command" in res["abort_reason"]


def test_oxyii_publishes_how_little_the_detector_could_watch(monkeypatch):
    """When the whole PAYLOAD churns, the only stable bytes left are the fixed frame header — which can
    never move, so the detector cannot fail and every opcode would come back 'nothing changed'. The tool
    cannot know that the header is structural, so it does not pretend to; what it must do is publish the
    stable/volatile split so a reader can see the verdict rests on 7 header bytes and discount it."""
    c = _Live(noisy=range(7, 19), responders={0x20})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x25, dry=False))
    assert "aborted_at" not in res
    assert res["baseline"]["stable_bytes"] == 7, "only [A5, op, ~op, flag, seq, len_lo, len_hi]"
    assert res["baseline"]["volatile_bytes"] == list(range(7, 20))


def test_oxyii_a_short_reply_cannot_be_read_past_its_end():
    """A truncated live frame must not index off the end of the shorter buffer."""
    base = bytes([0xA5, 0x04, 0xFB, 0x01, 0x00, 0x02, 0x00, 0x11, 0x22, 0x00])
    assert oxs._changed(base, "a504fb", [0, 1, 2, 8]) == []
    assert oxs._changed(base, None, [0, 1]) == []
    assert oxs._changed(None, "a504fb", [0]) == []


def test_oxyii_a_ring_that_never_answers_live_leaves_the_detector_blind(monkeypatch):
    class _NoLive(_RingClient):
        async def write_gatt_char(self, _c, data, response=False):
            self.writes.append(data[1])

    _patch_ring(monkeypatch, _NoLive())
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert "detector_blind" in res and res["live_before"] is None
    # No frame came back, so "every byte moves on its own" would be a borrowed reason (Rook #24340 P5).
    assert res["detector_blind"] == (
        "no live frame came back during the baseline, so no byte could testify — refusing to sweep"
    )


def test_oxyii_a_write_failure_stops_the_sweep(monkeypatch):
    class _Dead(_RingClient):
        async def write_gatt_char(self, _c, data, response=False):
            # Handshake and snapshot must work; only the swept opcode kills the link.
            if data[1] in (oxs.oxyii.OP_LIVE, oxs.oxyii.OP_AUTH, oxs.oxyii.OP_SETUP, oxs.CONTROL_OP):
                if data[1] == oxs.oxyii.OP_LIVE:
                    self._cb(0, bytearray(self.live))
                return
            raise RuntimeError("link gone")

    _patch_ring(monkeypatch, _Dead())
    res = _run(oxs.run("AA:BB", None, 0x20, 0x25, dry=False))
    assert res["aborted_at"] == "0x20"
    assert res["opcodes"]["0x20"] == {"error": "RuntimeError: link gone"}


def test_oxyii_reports_an_absent_ring_by_its_real_cause(monkeypatch):
    async def none(_a, timeout=0):
        return None

    monkeypatch.setattr(oxs.BleakScanner, "find_device_by_address", none)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert "advertises while WORN" in res["error"] and "scan_errors" not in res


class _DiesOnNthLive(_RingClient):
    """A ring whose link goes away on the Nth LIVE frame — the snapshot, not the swept opcode."""

    def __init__(self, nth, **kw):
        super().__init__(**kw)
        self.nth, self.n_live = nth, 0

    async def write_gatt_char(self, _c, data, response=False):
        op = data[1]
        self.writes.append(op)
        if op == oxs.oxyii.OP_LIVE:
            self.n_live += 1
            if self.n_live >= self.nth:
                raise RuntimeError("Service Discovery has not been performed yet")
            self._cb(0, bytearray(self.live))
        elif op in self.responders:
            self._cb(0, bytearray(oxs.oxyii.encode(op, b"\x01")))


def test_oxyii_a_link_lost_on_the_closing_snapshot_does_not_discard_the_sweep(monkeypatch):
    """THE REGRESSION. Measured 2026-08-03: a full 248-opcode sweep reached its closing snapshot, the
    link had gone, and the raised error propagated out of run() before main() could write the JSON — ten
    minutes of hardware evidence lost on the last line, against a device reachable only while worn."""
    c = _DiesOnNthLive(nth=11, responders=set())  # 10 null samples, then the closing one
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x24, dry=False))
    assert len(res["opcodes"]) == 5, "every opcode probed must survive the closing failure"
    assert res["link_lost"] == "RuntimeError: Service Discovery has not been performed yet"
    assert res["responders"] == []
    assert "live_before" in res


def test_oxyii_a_link_lost_mid_verification_keeps_the_ops_already_mapped(monkeypatch):
    """The verification snapshot runs inside the loop. A link dying there must cost that op, not the
    table built before it."""
    c = _DiesOnNthLive(nth=11, responders={0x21})  # 10 null samples, then 0x21 replies -> snapshot dies
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x25, dry=False))
    assert res["opcodes"]["0x20"]["replied"] is False, "the op mapped before the failure is kept"
    assert res["aborted_at"] == "0x21"
    assert "Service Discovery" in res["opcodes"]["0x21"]["error"]


def test_oxyii_main_signals_a_lost_link_in_its_exit_code(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(oxs, "require_free_link", lambda: None)
    _patch_ring(monkeypatch, _DiesOnNthLive(nth=11, responders=set()))
    p = str(tmp_path / "o.json")
    assert oxs.main(["--address", "AA:BB", "--i-accept-the-risk", "--from", "0x20", "--to", "0x22", "--json", p]) == 1
    capsys.readouterr()
    assert len(json.load(open(p))["opcodes"]) == 3, "the report is written even when the link died"


def test_oxyii_probes_the_neighbourhoods_of_known_opcodes_first():
    """A linear 0x00-upward crawl spends a 10-minute window on empty space against a device reachable
    only while worn or charging. Firmware command spaces cluster, so an unknown SIBLING of a documented
    opcode is the better bet — every neighbourhood must land in the first handful of probes."""
    p = oxs.plan_ops(0x00, 0xFF)
    assert p[:8] == [0x03, 0x05, 0x0F, 0x11, 0xBF, 0xC1, 0xF0, 0xF5], "the ±1 ring around every known op"
    assert len(p) == 256 - len(oxs.KNOWN)
    assert not (set(p) & set(oxs.KNOWN))
    # Every immediate neighbour of a documented opcode that is not itself documented. (0xF1-0xF4 are
    # contiguous, so 0xF2's neighbours ARE known and are correctly absent from the plan entirely.)
    adjacent = {a for k in oxs.KNOWN for a in (k - 1, k + 1) if 0 <= a <= 0xFF} - set(oxs.KNOWN)
    assert adjacent <= set(p[:40]), f"left for the tail: {sorted(adjacent - set(p[:40]))}"


def test_oxyii_a_characterised_opcode_is_not_fired_again():
    """0x00 replies AND moves a status byte, so it trips the abort every run and stops the sweep before
    the rest of the space is reached. Re-firing it buys nothing and costs the whole window."""
    assert 0x00 not in oxs.plan_ops(0x00, 0xFF, skip={0x00})
    assert 0x00 in oxs.plan_ops(0x00, 0xFF)


def test_oxyii_max_ops_truncates_without_losing_a_neighbourhood():
    p = oxs.plan_ops(0x00, 0xFF, limit=8)
    assert len(p) == 8 and p == oxs.plan_ops(0x00, 0xFF)[:8], "a short run is a prefix, so it resumes"


def test_oxyii_main_passes_the_plan_controls_through(monkeypatch, capsys):
    seen = {}

    async def fake(address, adapter, lo, hi, dry, limit=None, skip=(), json_path=None):
        seen.update(lo=lo, hi=hi, limit=limit, skip=list(skip))
        return {"ok": True}

    monkeypatch.setattr(oxs, "run", fake)
    assert oxs.main(["--address", "AA:BB", "--dry-run", "--max-ops", "12", "--skip", "0x00,0x3"]) == 0
    capsys.readouterr()
    assert seen == {"lo": 0x00, "hi": 0xFF, "limit": 12, "skip": [0x00, 0x03]}


def test_oxyii_main_dry_run_writes_json(tmp_path, capsys):
    p = str(tmp_path / "o.json")
    assert oxs.main(["--address", "AA:BB", "--dry-run", "--json", p]) == 0
    capsys.readouterr()
    assert "dry_run" in open(p).read()


def test_pmd_a_stale_reply_is_drained_before_the_next_command():
    """Replies are paired by arrival order, so a leftover from a timed-out command would be returned as
    the NEXT opcode's answer — silently attributing one op's behaviour to another."""
    c = _PmdClient(replies={0x05: _ack(0x00, 0x05)})
    cp = pms.Control(c)
    _run(cp.start())
    cp.q.put_nowait(b"\xff\xff")
    assert _run(cp.send(bytes([0x05]))) == _ack(0x00, 0x05)


def test_pmd_an_ok_op_that_changes_nothing_does_not_stop_the_sweep(monkeypatch):
    """Only an ok that MOVES the device aborts. A harmless one must let the table finish."""
    c = _PmdClient(default=0x00)  # every op answers ok, snapshot is constant
    _patch_pmd(monkeypatch, c)
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0E, False, False))
    assert "aborted_at" not in res
    assert len(res["opcodes"]) == 4
    assert res["net_state_change"] == "none"


def test_oxyii_a_stale_frame_is_drained_before_the_next_command(monkeypatch):
    c = _RingClient(responders={0x20})
    r = oxs.Ring(c)
    _run(r.start())
    r.q.put_nowait(b"\xa5\xff\x00")
    got = _run(r.send(0x20))
    assert got is not None and got[1] == 0x20


def test_oxyii_main_checks_the_link_before_sending(monkeypatch, capsys):
    """The daemon holds the ring's link too — the guard must run on the real path, not just the Polar one."""
    called = {"n": 0}
    monkeypatch.setattr(oxs, "require_free_link", lambda: called.__setitem__("n", called["n"] + 1))

    async def none(_a, timeout=0):
        return None

    monkeypatch.setattr(oxs.BleakScanner, "find_device_by_address", none)
    oxs.main(["--address", "AA:BB", "--i-accept-the-risk"])
    capsys.readouterr()
    assert called["n"] == 1


class _WedgedAdapter:
    """A BlueZ that raises InProgress until the adapter is cycled — the real failure, exactly."""

    def __init__(self, fails=2):
        self.fails, self.calls, self.cycles = fails, 0, 0

    async def find(self, _a, timeout=0):
        self.calls += 1
        if self.calls <= self.fails:
            raise RuntimeError("[org.bluez.Error.InProgress] Operation already in progress")
        return object()


def test_oxyii_a_wedged_adapter_is_cycled_and_the_scan_retried(monkeypatch):
    """The adapter wedges on EVERY disconnect and does not admit it — `bluetoothctl show` still says
    `Discovering: no`. Left alone it reads as "the ring is not advertising", sending the reader after the
    device instead of the host."""
    w, c = _WedgedAdapter(fails=2), _Live()
    monkeypatch.setattr(oxs.BleakScanner, "find_device_by_address", w.find)
    monkeypatch.setattr(oxs, "BleakClient", lambda dev, **kw: c)
    cycled = {"n": 0}

    async def cycle():
        cycled["n"] += 1
        return True

    monkeypatch.setattr(oxs, "_cycle_adapter", cycle)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert cycled["n"] == 2, "each refused scan must be followed by a cycle"
    assert len(res["scan_errors"]) == 2 and "InProgress" in res["scan_errors"][0]
    assert len(res["opcodes"]) == 2, "and the sweep then runs normally"


def test_oxyii_a_scan_that_never_recovers_reports_the_host_not_the_device(monkeypatch):
    """This call sits before the sweep, so an unguarded raise here wrote NO report at all — it killed a
    resumed sweep before a single opcode was sent."""
    w = _WedgedAdapter(fails=99)
    monkeypatch.setattr(oxs.BleakScanner, "find_device_by_address", w.find)

    async def cycle():
        return True

    monkeypatch.setattr(oxs, "_cycle_adapter", cycle)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert res["error"] == "adapter refused to scan — see scan_errors"
    assert len(res["scan_errors"]) == 3


def test_oxyii_the_adapter_cycle_is_best_effort(monkeypatch):
    async def spawn(*cmd, **kw):
        class _P:
            async def wait(self):
                return 0

        return _P()

    async def nosleep(_s):
        return None

    monkeypatch.setattr(oxs.asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(oxs.asyncio, "sleep", nosleep)
    assert _run(oxs._cycle_adapter()) is True

    async def boom(*a, **k):
        raise FileNotFoundError("bluetoothctl")

    monkeypatch.setattr(oxs.asyncio, "create_subprocess_exec", boom)
    assert _run(oxs._cycle_adapter()) is False


def test_oxyii_a_byte_that_any_command_perturbs_cannot_convict_an_opcode(monkeypatch):
    """THE SECOND FALSE POSITIVE, and the worse one because the first fix made the detector look
    rigorous. Live-frame byte 17 sat at 0xc7 across every PASSIVE sample — 34 of 34 bytes "stable" on a
    docked ring — and moved for 0x00, 0x03 and 0x06, reported as three findings. Then 0xF1 (FILE_LIST:
    documented, read-only, and on a worn ring it does not even reply) moved it too. A passive null
    cannot see a byte that the ACT OF COMMANDING writes, so the null now fires a control command."""
    c = _Live(scratch=11, responders={0x20, 0x21})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert 11 in res["baseline"]["volatile_bytes"], "the scratch byte must be disqualified"
    assert "aborted_at" not in res, "and must not convict an opcode"
    assert res["baseline"]["control_op"] == "0xf1"


def test_oxyii_a_real_effect_still_convicts_alongside_a_scratch_byte(monkeypatch):
    """Disqualifying the scratch byte must not blind the detector to a genuine change."""
    c = _Live(scratch=11, effects={0x21: {12: 0x99}}, responders={0x20})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x25, dry=False))
    assert res["aborted_at"] == "0x21"
    assert res["opcodes"]["0x21"]["state_changed"]["byte_positions"] == [12]


def test_oxyii_a_drifting_vital_sign_is_adjudicated_not_convicted(monkeypatch):
    """The null lasts ~10 s; the sweep lasts minutes. On a WORN ring SpO2 holds still across the null and
    then drifts on its own — measured 2026-08-03, the sweep stopped at 0x02 on byte 13 going 98 -> 95,
    which is SpO2 doing what SpO2 does. A byte that keeps moving across a documented read-only command is
    drifting, not responding."""
    c = _Live(drift=13, responders={0x20, 0x21, 0x22})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert "aborted_at" not in res, "drift must not convict an opcode"
    # 19 is the frame CRC, which follows any payload change — the real device does this too
    assert res["opcodes"]["0x20"]["drift_suspected"]["byte_positions"] == [13, 19]
    assert len(res["opcodes"]) == 3, "and the sweep must carry on"


def test_oxyii_a_real_effect_survives_the_drift_adjudication(monkeypatch):
    """A one-shot change does NOT recur under the control command, so it still convicts."""
    c = _Live(effects={0x21: {12: 0x99}}, responders={0x20})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x25, dry=False))
    assert res["aborted_at"] == "0x21"
    assert res["opcodes"]["0x21"]["state_changed"]["byte_positions"] == [12, 19]  # 19 = the CRC
    assert "drift_suspected" not in res["opcodes"]["0x21"]


def test_oxyii_the_report_exists_before_the_run_ends(monkeypatch, tmp_path):
    """THE HUMAN IS PART OF THE INSTRUMENT and cannot wait for a clean exit. This ring has actuators — a
    motor and a display — that NOTHING in the data frame reveals, so the only detector for that class is
    the person wearing it. Twice on 2026-08-03 a run was killed the instant an actuator fired and took its
    whole record with it; nine opcodes went unlogged the second time. A report that exists only on a clean
    exit does not exist during the runs that matter most."""
    seen = {}

    class _Watching(_Live):
        async def write_gatt_char(self, _c, data, response=False):
            if data[1] == 0x21 and "mid" not in seen:  # while the SECOND opcode is in flight
                seen["mid"] = json.load(open(p))["opcodes"]
            await _Live.write_gatt_char(self, _c, data, response)

    p = str(tmp_path / "live.json")
    _patch_ring(monkeypatch, _Watching(responders={0x20, 0x21, 0x22}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False, json_path=p))
    assert "0x20" in seen["mid"], "the first opcode must be on disk before the second is sent"
    assert len(res["opcodes"]) == 3


def test_oxyii_every_opcode_carries_a_wall_clock_stamp(monkeypatch, tmp_path):
    """So that "it buzzed at 18:00:20" resolves to ONE command instead of an estimate from elapsed time —
    which is how the culprit stayed unidentified across two runs."""
    p = str(tmp_path / "s.json")
    _patch_ring(monkeypatch, _Live(responders={0x20}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False, json_path=p))
    for k, v in res["opcodes"].items():
        assert len(v["at"]) == 12 and v["at"][2] == ":", f"{k} has no usable stamp: {v.get('at')}"


def test_oxyii_no_json_path_still_runs(monkeypatch):
    _patch_ring(monkeypatch, _Live(responders={0x20}))
    assert len(_run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))["opcodes"]) == 2


# ══ arguments the doubles used to swallow ════════════════════════════════════════════════════════════
# Every test below kills a mutant that survived at 100% statement+branch coverage. They exist because
# coverage answers "was this line run", and these defects are all "was this line run WITH THE RIGHT
# VALUE" — a distinction only an assertion on the argument can make.


def test_oxyii_the_scan_is_asked_for_THIS_ring_with_a_real_timeout(monkeypatch):
    """`find_device_by_address(address, timeout=15.0)` -> `(None, …)` / `timeout=None` both survived:
    the double took any arguments and returned a device regardless, so the address was decorative."""
    seen = _patch_ring(monkeypatch, _Live(responders={0x20}))
    _run(oxs.run("AA:BB:CC", None, 0x20, 0x21, dry=False))
    addrs = [a for a, _ in seen["find"]]
    timeouts = [t for _, t in seen["find"]]
    assert addrs == ["AA:BB:CC"], f"the scan must ask for the ring, not {addrs}"
    assert all(t and t > 0 for t in timeouts), f"a scan with no timeout never returns: {timeouts}"


def test_oxyii_the_client_connects_to_the_device_that_was_found(monkeypatch):
    """`BleakClient(dev, **kw)` -> `BleakClient(None, **kw)` survived — the patch ignored `dev`."""
    seen = _patch_ring(monkeypatch, _Live(responders={0x20}))
    _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert seen["client"] == [_DEV_SENTINEL], "connected to something other than the discovered device"


def test_oxyii_the_handshake_carries_its_payload(monkeypatch):
    """`r.send(OP_AUTH, oxyii.auth_payload())` -> `r.send(OP_AUTH)` survived. An AUTH with no payload is
    not a handshake, and the ring answers nothing afterwards — but the fake never looked at the bytes."""

    class _Recording(_Live):
        def __init__(self, **kw):
            super().__init__(**kw)
            self.payloads = {}

        async def write_gatt_char(self, ch, data, response=False):
            b = bytes(data)
            self.payloads.setdefault(b[1], []).append(b[7:-1])  # op -> payload
            await _Live.write_gatt_char(self, ch, data, response)

    c = _Recording(responders={0x20})
    _patch_ring(monkeypatch, c)
    _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert c.payloads.get(oxs.oxyii.OP_AUTH, [b""])[0], "AUTH was sent with an EMPTY payload"
    assert c.payloads.get(oxs.oxyii.OP_SETUP, [b""])[0] == b"\x00", "SETUP lost its argument"


def test_oxyii_the_scan_retries_exactly_twice_before_giving_up(monkeypatch):
    """`if attempt < 2` -> `<= 2` / `< 3` survived: the old test used a ring that recovered on the third
    attempt, where both bounds give the same cycle count. Only an ALWAYS-failing scan separates them."""
    w = _WedgedAdapter(fails=99)
    monkeypatch.setattr(oxs.BleakScanner, "find_device_by_address", w.find)
    cycles = {"n": 0}

    async def cycle():
        cycles["n"] += 1
        return True

    monkeypatch.setattr(oxs, "_cycle_adapter", cycle)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert w.calls == 3, f"three scan attempts, not {w.calls}"
    assert cycles["n"] == 2, f"a cycle BETWEEN attempts only — 2, not {cycles['n']}"
    assert len(res["scan_errors"]) == 3


def test_oxyii_max_ops_is_honoured_inside_run_not_just_at_the_cli(monkeypatch):
    """`plan_ops(lo, hi, limit, skip)` -> `(lo, hi, None, skip)` survived: the CLI test asserted the
    value reached `run`, and every run-level test passed no limit, so nothing checked it was USED."""
    _patch_ring(monkeypatch, _Live(responders=set()))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x40, dry=False, limit=3))
    assert len(res["opcodes"]) == 3, f"limit ignored: probed {len(res['opcodes'])}"


def test_oxyii_the_report_is_readable_and_survives_unserialisable_values(monkeypatch, tmp_path):
    """`json.dumps(res, indent=2, default=str)` -> dropping `indent` or `default` survived. `default`
    is load-bearing: a report carrying anything json cannot encode would raise INSTEAD of being written,
    which is the failure the incremental-write change exists to prevent."""
    p = str(tmp_path / "r.json")

    async def fake(*a, **k):
        return {"ok": True, "when": _dt_obj()}

    monkeypatch.setattr(oxs, "run", fake)
    monkeypatch.setattr(oxs, "require_free_link", lambda: None)
    assert oxs.main(["--address", "AA:BB", "--i-accept-the-risk", "--json", p]) == 0
    txt = open(p).read()
    assert "\n  " in txt, "the report is not indented — unreadable at 250 opcodes"
    assert "2026" in txt, "a non-serialisable value was dropped rather than stringified"


def _dt_obj():
    import datetime

    return datetime.datetime(2026, 8, 4, 3, 0, 0)


# ── ABSENCE-SURVEY dc5cad86b260: an unread state is not an unchanged one ───────────────────────────
def test_pmd_diff_reports_an_UNREAD_key_instead_of_matching_None_to_None():
    a = {"measurement_status": None, "sdk_mode": "01", "ppg_settings": "02"}
    b = {"measurement_status": None, "sdk_mode": "01", "ppg_settings": "03"}
    assert pms.diff(a, b) == {
        "measurement_status": {"before": None, "after": None, "unread": True},
        "ppg_settings": {"before": "02", "after": "03"},
    }
    assert pms.diff({"x": "01"}, {"x": None}) == {"x": {"before": "01", "after": None, "unread": True}}
    assert pms.diff({"x": "01"}, {"x": "01"}) == {}


# ── the fixture's patches must REACH their targets ──────────────────────────────────────────────────
def test_the_baseline_gap_patch_REACHES_learn_baseline(monkeypatch):
    """`gap=BASELINE_GAP_S` bound as a default captured 1.0 at definition, so the autouse patch to 0.0
    reached nothing and every baseline slept 5 x 1 s for real. The constant is now read at call time."""
    monkeypatch.setattr(oxs, "BASELINE_GAP_S", 0.123)
    slept = []

    async def rec(s):
        slept.append(s)

    monkeypatch.setattr(oxs.asyncio, "sleep", rec)

    class _R:
        async def send(self, op, payload=b"", timeout=None):
            return bytes(20)

    _run(oxs.learn_baseline(_R(), n=2))
    assert slept and set(slept) == {0.123}


def test_the_reply_timeouts_and_spacing_are_read_at_CALL_time(monkeypatch):
    seen = []
    real_wait_for = asyncio.wait_for

    async def rec_wait_for(aw, timeout):
        seen.append(timeout)
        return await real_wait_for(aw, timeout)

    monkeypatch.setattr(oxs.asyncio, "wait_for", rec_wait_for)

    class _C:
        async def start_notify(self, *_a):
            return None

        async def write_gatt_char(self, *_a, **_k):
            return None

    monkeypatch.setattr(oxs, "REPLY_TIMEOUT_S", 0.002)
    assert _run(oxs.Ring(_C()).send(0x04)) is None
    monkeypatch.setattr(pms, "REPLY_TIMEOUT_S", 0.003)
    assert _run(pms.Control(_C()).send(b"\x05")) is None
    assert seen == [0.002, 0.003]


def test_the_HARDWARE_values_behind_the_shortened_constants(monkeypatch):
    """The fixture shortens them for speed; these are the values the probes run with on a real link."""
    monkeypatch.undo()
    assert (oxs.BASELINE_N, oxs.BASELINE_GAP_S, oxs.REPLY_TIMEOUT_S) == (5, 1.0, 2.5)
    assert (pms.SEND_SPACING_S, pms.REPLY_TIMEOUT_S) == (0.25, 5.0)


def test_a_baseline_under_the_fixture_takes_under_ONE_SECOND():
    """The guard against the next default bound at definition: a constant the fixture cannot reach makes
    this wait out the real 5 x 1 s spacing, and the wall clock says so even when no assertion looks."""
    import time as _time

    class _R:
        async def send(self, op, payload=b"", timeout=None):
            return bytes(20)

    t0 = _time.monotonic()
    _run(oxs.learn_baseline(_R()))
    assert _time.monotonic() - t0 < 1.0


# ── learn_baseline: inputs from the Codex reader, each verified against the original ─────────────────
class _Seq:
    """A ring whose successive `send` replies are a fixed script: LIVE samples, the CONTROL, LIVE samples."""

    def __init__(self, seq):
        self.seq = list(seq)

    async def send(self, op, payload=b"", timeout=None):
        return self.seq.pop(0) if self.seq else None


def test_an_EXPLICIT_baseline_gap_is_honoured_over_the_constant(monkeypatch):
    slept = []

    async def rec(s):
        slept.append(s)

    monkeypatch.setattr(oxs.asyncio, "sleep", rec)
    _run(oxs.learn_baseline(_Seq([b"\x01"] * 5), n=2, gap=0.5))
    assert slept and set(slept) == {0.5}


def test_a_SHORTER_after_frame_drops_the_bytes_it_does_not_carry():
    assert _run(oxs.learn_baseline(_Seq([b"\x10\x20", None, b"\x10"]), n=1, gap=0)) == (b"\x10", [0])


def test_a_ONE_frame_baseline_compares_against_that_frame():
    assert _run(oxs.learn_baseline(_Seq([b"\x10", None, b"\x10"]), n=1, gap=0)) == (b"\x10", [0])


def test_the_baseline_returns_the_LAST_frame_seen():
    assert _run(oxs.learn_baseline(_Seq([b"\x01", b"\x01", None, b"\x02", b"\x02"]), n=2, gap=0)) == (b"\x02", [])
    assert _run(oxs.learn_baseline(_Seq([b"\x01", None, b"\x02"]), n=1, gap=0)) == (b"\x02", [])


class _GoesDark(_RingClient):
    """Answers the baseline and the op normally, then stops answering LIVE right after `dark_after`."""

    def __init__(self, dark_after, **kw):
        super().__init__(**kw)
        self.dark_after, self.dark = dark_after, False

    async def write_gatt_char(self, _c, data, response=False):
        op = data[1]
        if self.dark and op == oxs.oxyii.OP_LIVE:
            self.writes.append(op)
            return
        await super().write_gatt_char(_c, data, response)
        if op == self.dark_after:
            self.dark = True


def test_oxyii_an_UNANSWERED_verification_snapshot_is_UNVERIFIED_and_stops_the_sweep(monkeypatch):
    """ABSENCE-SURVEY 7214c8dc2397: `_changed` read a missing snapshot as "no byte moved" — a clean
    verdict for an op whose effect nobody saw. It is UNVERIFIED, and the sweep pokes no further."""
    ring = _GoesDark(0x20, responders={0x20, 0x21})
    _patch_ring(monkeypatch, ring)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert res["opcodes"]["0x20"]["effect"].startswith("UNVERIFIED")
    assert "state_changed" not in res["opcodes"]["0x20"]
    assert res["aborted_at"] == "0x20" and "not answered" in res["abort_reason"]
    assert 0x21 not in ring.writes and "0x21" not in res["opcodes"]


# ── OxyII run(): survivors through the Codex reader, each verified against the original ─────────────
class _Script(_RingClient):
    """LIVE read number k (1-based) carries byte `B` = script[k] (default `base`), or no reply when the
    script says None. The baseline takes 10 LIVE reads, so read 11 is the first verification snapshot."""

    B = 12

    def __init__(self, script, base=0x10, **kw):
        super().__init__(**kw)
        self.script, self.base, self.n_live = script, base, 0

    async def write_gatt_char(self, _c, data, response=False):
        op = data[1]
        self.writes.append(op)
        if op == oxs.oxyii.OP_LIVE:
            self.n_live += 1
            v = self.script.get(self.n_live, self.base)
            if v is None:
                return
            pl = bytearray(b"\x00\x00\x00\x00\xc7\x00\x62\x48\x00\x00\x00\x00")
            pl[self.B - 7] = v
            self._cb(0, bytearray(oxs.oxyii.encode(oxs.oxyii.OP_LIVE, bytes(pl))))
        elif op in self.responders:
            self._cb(0, bytearray(oxs.oxyii.encode(op, b"\x01")))


def test_oxyii_a_drift_that_settles_is_ROLLED_into_the_baseline_not_convicted_later(monkeypatch):
    """0x20 moves byte B, the control moves it again (drift), and it then holds. Rolling the baseline forward
    to the control's frame is what keeps 0x21 from being convicted against the stale one."""
    _patch_ring(monkeypatch, _Script({11: 0x20, 12: 0x30, 13: 0x30, 14: 0x30}, responders={0x20, 0x21}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert "aborted_at" not in res and "drift_suspected" in res["opcodes"]["0x20"]


def test_oxyii_a_real_effect_AFTER_a_roll_is_convicted_against_the_rolled_baseline(monkeypatch):
    _patch_ring(monkeypatch, _Script({11: 0x20, 12: 0x30, 13: 0x40, 14: 0x40}, responders={0x20, 0x21}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert res["aborted_at"] == "0x21"


def test_oxyii_a_SILENT_control_snapshot_keeps_the_baseline_and_convicts(monkeypatch):
    _patch_ring(monkeypatch, _Script({11: 0x20, 12: None}, responders={0x20}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert "state_changed" in res["opcodes"]["0x20"] and res["aborted_at"] == "0x20"


def test_oxyii_the_dry_plan_honours_skip_and_previews_twenty():
    assert _run(oxs.run("AA:BB", None, 0x20, 0x20, True, skip=(0x20,)))["planned"] == 0
    res = _run(oxs.run("AA:BB", None, 0x00, 0x30, True))
    assert len(res["first_20"]) == 20 and res["dry_run"] == "nothing sent"


def test_oxyii_scans_with_a_15s_timeout_and_names_a_scan_error(monkeypatch):
    seen = _patch_ring(monkeypatch, _RingClient(responders={0x20}))
    _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert seen["find"][0] == ("AA:BB", 15.0)

    async def wedged(addr, timeout=0):
        raise ValueError("wedged")

    async def cycled():
        return True

    monkeypatch.setattr(oxs.BleakScanner, "find_device_by_address", wedged)
    monkeypatch.setattr(oxs, "_cycle_adapter", cycled)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert res["scan_errors"][0] == "ValueError: wedged"


def test_oxyii_connects_on_the_named_adapter(monkeypatch):
    kws = []
    _patch_ring(monkeypatch, _RingClient(responders={0x20}))
    real_mk = oxs.BleakClient

    def mk(dev, **kw):
        kws.append(kw)
        return real_mk(dev, **kw)

    monkeypatch.setattr(oxs, "BleakClient", mk)
    _run(oxs.run("AA:BB", "hci1", 0x20, 0x20, dry=False))
    _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert kws == [{"bluez": {"adapter": "hci1"}}, {"bluez": {}}]


def test_oxyii_publishes_the_live_baseline_and_each_reply_frame(monkeypatch):
    c = _RingClient(responders={0x20})
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert res["live_before"] == bytes(c.live).hex()
    assert res["opcodes"]["0x20"]["frame"] == oxs.oxyii.encode(0x20, b"\x01").hex()[:80]


def test_oxyii_a_long_reply_frame_is_cut_at_80_hex_characters(monkeypatch):
    class _Long(_RingClient):
        async def write_gatt_char(self, _c, data, response=False):
            op = data[1]
            self.writes.append(op)
            if op == oxs.oxyii.OP_LIVE:
                self._cb(0, bytearray(self.live))
            elif op == 0x20:
                self._cb(0, bytearray(oxs.oxyii.encode(0x20, bytes(range(60)))))

    _patch_ring(monkeypatch, _Long())
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert len(res["opcodes"]["0x20"]["frame"]) == 80


class _GoesQuiet(_PmdClient):
    """Answers every read until opcode `after` was sent; from then on the status read has no reply."""

    def __init__(self, after, status=None):
        super().__init__()
        self.after, self.status = after, status

    async def write_gatt_char(self, _c, data, response=False):
        await super().write_gatt_char(_c, data, response)
        if data[0] == self.after:
            self.replies[0x05] = self.status


def test_pmd_an_UNANSWERED_final_status_read_is_unknown_never_nothing_running(monkeypatch):
    """ABSENCE-SURVEY 31a3180e5235: a status read nobody answered parsed to {} and published
    `left_running: []` — "nothing is running" on the step that promises the sweep leaves nothing
    running. It is None with a reason, and no stop is sent blind."""
    c = _GoesQuiet(after=0x0C)
    _patch_pmd(monkeypatch, c)
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0C, False, False))
    assert res["left_running"] is None and res["stopped"] is None
    assert "no success reply (no_response)" in res["left_running_reason"]
    assert not any(w[:1] == bytes([0x03]) for w in c.writes), "no stop command may be sent blind"


def test_pmd_main_exits_1_when_the_final_status_read_is_unanswered(monkeypatch, tmp_path, capsys):
    """Tern #24406: a run with `left_running: None` must not exit 0 — nobody saw that nothing runs at
    its end. Exit 1, and the opcode map stays in the report."""
    _patch_pmd(monkeypatch, _GoesQuiet(after=0x0C))
    p = str(tmp_path / "pmd.json")
    assert pms.main(["--address", "AA:BB", "--i-accept-the-risk", "--from", "0x0B", "--to", "0x0C", "--json", p]) == 1
    capsys.readouterr()
    rep = json.loads(open(p).read())
    assert rep["left_running"] is None
    assert rep["opcodes"], "the opcode map stays in the report"


# ── PMD run(): survivors through the Codex reader, each verified against the original ───────────────
_PMD_DEV = object()


def _patch_pmd_rec(monkeypatch, client, found=True):
    """Records every scan call and every client construction — what the plain patch above discards."""
    seen = {"find": [], "client": []}

    async def find(*a, **k):
        seen["find"].append((a, k))
        return _PMD_DEV if found else None

    def mk(dev, **kw):
        seen["client"].append((dev, kw))
        return client

    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", find)
    monkeypatch.setattr(pms, "BleakClient", mk)
    return seen


class _Starts(_PmdClient):
    """Opcode 0x0B starts an offline recording of each of `meas`. A stop ends it, unless `stop_status` refuses
    it (or is None: no reply)."""

    def __init__(self, *meas, stop_status=0x00, reply=None):
        super().__init__(replies={0x0B: reply})
        self.meas, self.stop_status = meas, stop_status

    async def write_gatt_char(self, _c, data, response=False):
        if data[0] == 0x03 and len(data) > 1:
            self.writes.append(bytes(data))
            if self.stop_status == 0x00:
                self.replies[0x05] = _status(*((m, pmd.OFFLINE_ACTIVE) for m in self.meas if m != data[1]))
            if self.stop_status is not None:
                self._cb(0, bytearray(_ack(self.stop_status, 0x03, data[1])))
            return
        if data[0] == 0x0B:
            self.replies[0x05] = _status(*((m, pmd.OFFLINE_ACTIVE) for m in self.meas))
        await super().write_gatt_char(_c, data, response)


class _Shifting(_PmdClient):
    """ACKs every command with OK; after the baseline snapshot's five reads, the PPG settings reply
    changes — so any later snapshot differs from the baseline."""

    def __init__(self, raise_on=None):
        super().__init__(default=0x00)
        self.raise_on = raise_on

    async def write_gatt_char(self, _c, data, response=False):
        op = data[0]
        if op == self.raise_on:
            raise RuntimeError("x")
        self.writes.append(bytes(data))
        if op == 0x01 and len(self.writes) > 5:
            r = bytes([0xF0, 0x01, data[1], 0x00, 0x42])
        else:
            r = _ack(0x00, op, data[1] if len(data) > 1 else 0xFF)
        if self._cb:
            self._cb(0, bytearray(r))


def test_pmd_the_dry_plan_names_each_skipped_dangerous_op():
    res = _run(pms.run("AA:BB", None, 0, 0, False, True))
    assert res["skipped"]["0x08"] == pms.KNOWN[0x08] + " — persists across power cycles"


def test_pmd_scans_THIS_address_three_times_with_a_12s_timeout_then_refuses(monkeypatch):
    c = _PmdClient()
    seen = _patch_pmd_rec(monkeypatch, c, found=False)
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0B, False, False))
    assert "error" in res and seen["client"] == []
    assert seen["find"] == [(("AA:BB",), {"timeout": 12.0})] * 3


def test_pmd_connects_to_the_FOUND_device_on_the_named_adapter(monkeypatch):
    seen = _patch_pmd_rec(monkeypatch, _PmdClient())
    _run(pms.run("AA:BB", "hci1", 0x0B, 0x0B, False, False))
    assert seen["client"] == [(_PMD_DEV, {"bluez": {"adapter": "hci1"}})]
    seen = _patch_pmd_rec(monkeypatch, _PmdClient())
    _run(pms.run("AA:BB", None, 0x0B, 0x0B, False, False))
    assert seen["client"] == [(_PMD_DEV, {"bluez": {}})]


def test_pmd_publishes_both_state_snapshots_the_name_and_the_status(monkeypatch):
    _patch_pmd_rec(monkeypatch, _PmdClient())
    res = _run(pms.run("AA:BB", None, 0x05, 0x05, False, False))
    assert isinstance(res["state_before"], dict) and set(res["state_before"]) == set(res["state_after"])
    assert res["opcodes"]["0x05"]["known_as"] == "GET_MEASUREMENT_STATUS"
    _patch_pmd_rec(monkeypatch, _PmdClient(default=0x01))
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0B, False, False))
    assert res["opcodes"]["0x0b"]["status"] == "invalid_op"


def test_pmd_a_gatt_refusal_names_the_exception_and_the_op(monkeypatch):
    _patch_pmd_rec(monkeypatch, _Shifting(raise_on=0x0B))
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0B, False, False))
    assert res["opcodes"]["0x0b"]["gatt_refused"] == "RuntimeError: x" and res["aborted_at"] == "0x0b"


def test_pmd_an_OK_op_that_moves_state_records_its_side_effect(monkeypatch):
    _patch_pmd_rec(monkeypatch, _Shifting())
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0B, False, False))
    assert res["aborted_at"] == "0x0b" and "ppg_settings" in res["opcodes"]["0x0b"]["side_effect"]


@pytest.mark.parametrize("op", [0x05, 0x06, 0x07])
def test_pmd_the_READ_ops_are_checked_like_every_other_opcode(monkeypatch, op):
    """Tern #27333, PO-2: the snapshot follows EACH opcode except a clean `invalid_op`. The reads had an exemption,
    so a change that came after one was published only as a net change with no opcode beside it."""
    _patch_pmd_rec(monkeypatch, _Shifting())
    res = _run(pms.run("AA:BB", None, op, op, False, False))
    assert res["aborted_at"] == f"{op:#04x}" and "ppg_settings" in res["opcodes"][f"{op:#04x}"]["side_effect"]


def test_a_control_null_with_no_frame_after_the_control_is_refused():
    """API sweep, 2026-12-13 — probe_oxyii_opcodes.py `learn_baseline`, the post-control sample.

    The control command exists because a passive null cannot see a byte that commanding perturbs. If
    no live frame answers after the control, the control null was never observed: keeping every
    passively-stable byte rebuilds the passive-only null that produced the false findings. It must
    refuse exactly as an empty passive sample does, so the sweep never runs behind it."""
    # Two passive frames, the control (no reply), then silence: `after` is empty.
    assert _run(oxs.learn_baseline(_Seq([b"\x10\x20", b"\x10\x20"]), n=2, gap=0)) == (None, [])
    # Positive control: one frame after the control is enough to keep the null.
    assert _run(oxs.learn_baseline(_Seq([b"\x10\x20", b"\x10\x20", None, b"\x10\x20"]), n=2, gap=0)) == (
        b"\x10\x20",
        [0, 1],
    )


def test_a_ring_that_goes_silent_after_the_control_is_not_swept(monkeypatch):
    """API sweep, 2026-12-13 — probe_oxyii_opcodes.py `run` behind `learn_baseline`: no sweep opcode
    is sent when the control null went unobserved."""

    class _DarkAfterControl(_RingClient):
        def __init__(self):
            super().__init__()
            self.dark = False

        async def write_gatt_char(self, _c, data, response=False):
            op = data[1]
            if op == oxs.CONTROL_OP:
                self.dark = True
            if self.dark:
                self.writes.append(op)
                return
            await super().write_gatt_char(_c, data, response)

    c = _DarkAfterControl()
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert "detector_blind" in res and res["live_before"] is None
    assert res["opcodes"] == {}
    assert not set(c.writes) & {0x20, 0x21, 0x22}, "no opcode may be swept behind an unobserved null"


def test_pmd_a_reply_that_is_not_an_ack_carries_no_status_and_none_is_borrowed():
    """API sweep, 2026-12-13 — probe_pmd_opcodes.py `status_of`. An ACK is [0xF0, op, meas, status, …]; a frame
    of any other shape holds no status. Its last byte read as one published 0x04 as "exists", 0x01 as "does
    not exist" and 0x00 as a bare execution, for firmware that said nothing about the opcode."""
    for frame in (b"\x04", b"\x01", b"\x00", bytes([0xF0, 0x05, 0x04]), bytes([0x10, 0x20, 0x30, 0x00])):
        assert pms.status_of(frame) == (pmd.NO_ACK, "malformed_reply"), frame.hex()


# ── PO-1 to PO-8 (Tern #27333) — each test fails on the module before the repair ────────────────────
SDK_ON = _ack(0x00, 0x06, 0x09) + b"\x01"


class _Late(_PmdClient):
    """`late` maps a command to the frames that arrive just before its own reply."""

    def __init__(self, late, **kw):
        super().__init__(**kw)
        self.late = late

    async def write_gatt_char(self, _c, data, response=False):
        for frame in self.late.pop(bytes(data), []):
            self._cb(0, bytearray(frame))
        await super().write_gatt_char(_c, data, response)


def _sweep(monkeypatch, client, lo=0x0B, hi=0x0E, **kw):
    _patch_pmd(monkeypatch, client)
    return _run(pms.run("AA:BB", None, lo, hi, False, False, **kw))


def test_pmd_control_the_documented_map_is_unchanged(monkeypatch):
    """The control: the map that the brief records for a real device (0x01-0x04 exist, 0x05-0x07 answer ok,
    the rest is absent), with no refusal, no change and nothing foreign."""
    c = _PmdClient(replies={0x02: _ack(0x02, 0x02), 0x03: _ack(0x02, 0x03), 0x04: _ack(0x02, 0x04)})
    c.replies.update({0x06: _ack(0x00, 0x06), 0x07: _ack(0x00, 0x07)})
    c.default = 0x01
    real = c.write_gatt_char

    async def write(_c, data, response=False):
        # Bare 0x01 wants a measurement byte; with one it answers its menu.
        c.replies[0x01] = _ack(0x02, 0x01) if len(data) == 1 else _ack(0x00, 0x01, data[1])
        await real(_c, data, response)

    c.write_gatt_char = write
    res = _sweep(monkeypatch, c, 0x00, 0x3F)
    exists = {k for k, v in res["opcodes"].items() if v["exists"]}
    assert exists == {f"{op:#04x}" for op in range(0x01, 0x08)} and len(res["opcodes"]) == 62
    assert {k for k, v in res["opcodes"].items() if v["executed_bare"]} == {"0x05", "0x06", "0x07"}
    assert res["net_state_change"] == "none" and res["stopped"] == [] and res["left_running"] == []
    assert res["foreign_frames"] == [] and not {"aborted_at", "refused", "link_lost", "stop_replies"} & set(res)


def test_pmd_PO1_a_late_reply_is_foreign_and_never_the_answer_of_the_next_opcode(monkeypatch):
    late = _ack(0x04, 0x0B)  # 0x0B answers `invalid_length` only while 0x0C waits
    res = _sweep(monkeypatch, _Late({b"\x0c": [late]}, replies={0x0B: None}))
    assert res["opcodes"]["0x0b"]["status"] == "no_response"
    row = res["opcodes"]["0x0c"]
    assert row["status"] == "invalid_op" and row["exists"] is False
    want = {"during": "0c", "before_send": False, "op": "0x0b", "frame": late.hex()}
    assert row["foreign_frames"] == [want] and res["foreign_frames"] == [want]
    assert "foreign_frames" not in res["opcodes"]["0x0d"]


def test_pmd_PO1_only_foreign_frames_use_up_ONE_timeout_and_give_no_reply(monkeypatch):
    """The wait goes on for the REST of the timeout: a foreign frame must not start it again."""
    seen, clock = [], {"t": 100.0}
    c = pms.Control(None)

    class _Two(_Link):
        async def write_gatt_char(self, char, data, response=None):
            c.q.put_nowait(b"\xf0")
            c.q.put_nowait(b"\x01\x02")  # a push of the device, not a response

    class _Clock:
        def time(self):
            return clock["t"]

    async def rec(aw, timeout):
        """Each wait costs 0.25 s of the made-up clock; an empty queue is the timeout."""
        seen.append(timeout)
        clock["t"] += 0.25
        aw.close()
        if c.q.empty():
            raise asyncio.TimeoutError
        return c.q.get_nowait()

    c.client = _Two()
    monkeypatch.setattr(pms.asyncio, "wait_for", rec)
    monkeypatch.setattr(pms.asyncio, "get_running_loop", _Clock)
    assert _run(c.send(b"\x0b", timeout=1.0)) is None
    assert seen == [1.0, 0.75, 0.5]
    assert [(f["op"], f["frame"]) for f in c.foreign] == [(None, "f0"), (None, "0102")]


def test_pmd_PO1_a_settings_read_takes_only_the_reply_for_ITS_measurement(monkeypatch):
    ppg = _ack(0x00, 0x01, pmd.PPG)
    acc = _ack(0x00, 0x01, pmd.ACC)
    client = _Late({bytes([0x01, pmd.ACC]): [ppg]}, replies={})
    client.default = 0x00
    cp = pms.Control(client)

    async def go():
        await cp.start()
        return await pms.snapshot(cp)

    snap = _run(go())
    assert snap["ppg_settings"] == ppg.hex() and snap["acc_settings"] == acc.hex()
    assert [f["during"] for f in cp.foreign] == [bytes([0x01, pmd.ACC]).hex()]


def test_pmd_PO1_a_frame_that_came_before_the_send_is_kept_and_is_not_of_that_opcode(monkeypatch):
    """It answers an earlier command: recorded, but it does not make a clean `invalid_op` look unclean."""

    class _Between(_PmdClient):
        async def write_gatt_char(self, _c, data, response=False):
            await super().write_gatt_char(_c, data, response)
            if data[0] == 0x0B:
                self._cb(0, bytearray(_ack(0x04, 0x0A)))  # arrives after the reply, before the next send

    c = _Between()
    res = _sweep(monkeypatch, c, 0x0B, 0x0C)
    assert res["foreign_frames"] == [
        {"during": "0c", "before_send": True, "op": "0x0a", "frame": _ack(0x04, 0x0A).hex()}
    ]
    assert not any("foreign_frames" in row for row in res["opcodes"].values())
    assert c.writes.count(b"\x06") == 2, "a clean invalid_op needs no snapshot: only the opening and closing ones"


@pytest.mark.parametrize("reply", [None, _ack(0x05, 0x0B), _ack(0x00, 0x0B)], ids=["silent", "error", "ok"])
def test_pmd_PO2_a_change_after_ANY_answer_but_a_clean_invalid_op_stops_the_sweep(monkeypatch, reply):
    class _Sdk(_PmdClient):
        async def write_gatt_char(self, _c, data, response=False):
            if data[0] == 0x0B:
                self.replies[0x06] = SDK_ON
            await super().write_gatt_char(_c, data, response)

    c = _Sdk(replies={0x0B: reply, 0x06: _ack(0x00, 0x06, 0x09) + b"\x00"})
    res = _sweep(monkeypatch, c)
    assert res["aborted_at"] == "0x0b" and res["abort_reason"].startswith("state changed after 0x0b")
    assert set(res["opcodes"]["0x0b"]["side_effect"]) == {"sdk_mode"}
    assert list(res["opcodes"]) == ["0x0b"] and b"\x0c" not in c.writes


def test_pmd_PO2_an_invalid_op_beside_a_foreign_frame_is_not_clean(monkeypatch):
    c = _Late({b"\x0b": [_ack(0x00, 0x20)]})
    _sweep(monkeypatch, c, 0x0B, 0x0C)
    assert c.writes.count(b"\x06") == 3, "the opening, one after 0x0b, the closing"


def test_pmd_PO2_a_state_read_with_no_answer_stops_the_sweep(monkeypatch):
    c = _GoesQuiet(after=0x0B)
    c.replies[0x0B] = _ack(0x04, 0x0B)
    res = _sweep(monkeypatch, c)
    assert res["aborted_at"] == "0x0b" and "0x0b had no answer" in res["abort_reason"]
    assert res["opcodes"]["0x0b"]["side_effect"]["measurement_status"]["unread"] is True


def test_pmd_PO3_a_link_lost_in_the_sweep_keeps_the_map_and_names_each_unread_end(monkeypatch, tmp_path):
    class _Dies(_PmdClient):
        dead = False

        async def write_gatt_char(self, _c, data, response=False):
            self.dead = self.dead or data[0] == 0x0D
            if self.dead:
                raise OSError("link lost")
            await super().write_gatt_char(_c, data, response)

    p = tmp_path / "o.json"
    _patch_pmd(monkeypatch, _Dies())
    assert pms.main(["--address", "A", "--i-accept-the-risk", "--from", "0x0b", "--to", "0x0f", "--json", str(p)]) == 1
    res = json.loads(p.read_text())
    assert [res["opcodes"][k].get("exists") for k in ("0x0b", "0x0c")] == [False, False]
    assert res["opcodes"]["0x0d"]["gatt_refused"] == "OSError: link lost" and res["aborted_at"] == "0x0d"
    assert res["closing_snapshot_error"] == "OSError: link lost"
    assert res["state_after"] is None and res["net_state_change"] is None
    assert res["left_running"] is None and "OSError: link lost" in res["left_running_reason"]


def test_pmd_PO3_a_connect_that_fails_is_a_report_with_exit_1(monkeypatch, capsys):
    class _NoConnect(_PmdClient):
        async def __aenter__(self):
            raise OSError("no connection")

    _patch_pmd(monkeypatch, _NoConnect())
    assert pms.main(["--address", "A", "--i-accept-the-risk"]) == 1
    res = json.loads(capsys.readouterr().out)
    assert res["link_lost"] == "OSError: no connection" and res["opcodes"] == {}


def test_pmd_PO3_the_file_holds_each_reply_BEFORE_the_next_command(monkeypatch, tmp_path):
    p, held = tmp_path / "o.json", {}

    class _Reads(_PmdClient):
        async def write_gatt_char(self, _c, data, response=False):
            held.setdefault(bytes(data), json.loads(p.read_text()).get("opcodes", {}))
            await super().write_gatt_char(_c, data, response)

    _sweep(monkeypatch, _Reads(), 0x0B, 0x0D, json_path=str(p))
    assert held[b"\x0c"]["0x0b"]["status"] == "invalid_op"
    assert list(held[b"\x0d"]) == ["0x0b", "0x0c"]


def test_pmd_PO3_the_file_of_the_COMMAND_LINE_is_written_during_the_sweep(monkeypatch, tmp_path, capsys):
    """`main` also writes the file at the end, so only a read during the sweep shows that `run` got the path."""
    p, held = tmp_path / "o.json", {}

    class _Reads(_PmdClient):
        async def write_gatt_char(self, _c, data, response=False):
            held.setdefault(bytes(data), p.exists() and list(json.loads(p.read_text()).get("opcodes", {})))
            await super().write_gatt_char(_c, data, response)

    _patch_pmd(monkeypatch, _Reads())
    argv = ["--address", "A", "--i-accept-the-risk", "--from", "0x0b", "--to", "0x0c", "--json", str(p)]
    assert pms.main(argv) == 0
    capsys.readouterr()
    assert held[b"\x0c"] == ["0x0b"]


def test_pmd_PO1_a_command_with_parameters_is_answered_by_its_opcode_and_type_only():
    """A reply echoes the measurement type and never the parameters after it."""
    start = bytes([0x02, pmd.PPG, 0x00, 0x01])
    assert pms._answers(start, _ack(0x00, 0x02, pmd.PPG))
    assert not pms._answers(start, _ack(0x00, 0x02, pmd.ACC))


def test_pmd_PO3_a_failed_effect_check_keeps_the_reply_it_already_had(monkeypatch):
    class _CheckDies(_PmdClient):
        async def write_gatt_char(self, _c, data, response=False):
            if data[0] == 0x06 and b"\x0b" in self.writes:
                raise OSError("gone")
            await super().write_gatt_char(_c, data, response)

    res = _sweep(monkeypatch, _CheckDies(replies={0x0B: _ack(0x04, 0x0B)}))
    row = res["opcodes"]["0x0b"]
    assert row["status"] == "invalid_length" and row["exists"] is True and row["error"] == "OSError: gone"
    assert "gatt_refused" not in row and "the check after 0x0b failed" in res["abort_reason"]


@pytest.mark.parametrize("status, said", [(0x0C, "invalid_state"), (None, "no_response")])
def test_pmd_PO4_a_stop_that_did_not_work_is_still_running(monkeypatch, status, said):
    res = _sweep(monkeypatch, _Starts(pmd.PPG, stop_status=status))
    assert res["stopped"] == [] and res["left_running"] == ["ppg"] and res["stop_replies"] == {"ppg": said}


def test_pmd_PO4_one_stop_that_raises_does_not_cost_the_next(monkeypatch):
    class _OneRefused(_Starts):
        async def write_gatt_char(self, _c, data, response=False):
            if bytes(data) == pmd.stop_cmd(pmd.PPG):
                raise OSError("refused")
            await super().write_gatt_char(_c, data, response)
            if bytes(data) == pmd.stop_cmd(pmd.ACC):
                self.replies[0x05] = _status((pmd.PPG, pmd.OFFLINE_ACTIVE))

    res = _sweep(monkeypatch, _OneRefused(pmd.PPG, pmd.ACC))
    assert res["stop_replies"] == {"ppg": "OSError: refused", "acc": "ok"}
    assert res["stopped"] == ["acc"] and res["left_running"] == ["ppg"]


def test_pmd_PO4_a_status_read_that_fails_after_the_stop_is_null_with_a_reason(monkeypatch):
    class _Mute(_Starts):
        async def write_gatt_char(self, _c, data, response=False):
            await super().write_gatt_char(_c, data, response)
            if data[0] == 0x03:
                self.replies[0x05] = _ack(0x0C, 0x05)  # an answer, and not a success

    res = _sweep(monkeypatch, _Mute(pmd.PPG))
    assert res["stopped"] is None and res["left_running"] is None and res["stop_replies"] == {"ppg": "ok"}
    assert "no success reply (invalid_state)" in res["left_running_reason"]


@pytest.mark.parametrize(
    "extra, code",
    [
        ({"net_state_change": "none", "left_running": []}, 0),
        ({"net_state_change": {"sdk_mode": {"before": "00", "after": "01"}}, "left_running": []}, 1),
        ({"net_state_change": {"sdk_mode": {"before": "00", "after": None, "unread": True}}, "left_running": []}, 1),
        ({"net_state_change": None, "left_running": []}, 1),
        ({"net_state_change": "none", "left_running": ["ppg"]}, 1),
        ({"net_state_change": "none", "left_running": None}, 1),
        ({"net_state_change": "none", "left_running": [], "link_lost": "OSError: x"}, 1),
        ({"refused": "x"}, 2),
        ({"error": "x", "scan_errors": ["y"]}, 2),
        ({"scan_errors": ["y"], "net_state_change": "none", "left_running": []}, 0),
    ],
)
def test_pmd_PO5_the_exit_code_reads_every_end_of_the_report(monkeypatch, capsys, extra, code):
    async def fake(*_a):
        return extra

    monkeypatch.setattr(pms, "run", fake)
    assert pms.main(["--address", "A", "--i-accept-the-risk"]) == code
    capsys.readouterr()


@pytest.mark.parametrize(
    "reply, status", [(None, "no_response"), (b"\xf0\x0b\xff", "malformed_reply"), (b"\x04", "no_response")]
)
def test_pmd_PO6_exists_is_null_without_a_status_byte(monkeypatch, reply, status):
    row = _sweep(monkeypatch, _PmdClient(replies={0x0B: reply}))["opcodes"]["0x0b"]
    assert row["status"] == status and row["exists"] is None and row["executed_bare"] is None


def test_pmd_PO7_a_refused_scan_is_recorded_and_exits_2(monkeypatch, capsys):
    async def refuse(_a, timeout=0):
        raise RuntimeError("InProgress")

    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", refuse)
    assert pms.main(["--address", "A", "--i-accept-the-risk"]) == 2
    res = json.loads(capsys.readouterr().out)
    assert res["scan_errors"] == ["RuntimeError: InProgress"] * 3 and "refused to scan" in res["error"]


def test_pmd_PO7_a_scan_that_works_after_a_refusal_lets_the_sweep_run(monkeypatch):
    c = _PmdClient()
    _patch_pmd(monkeypatch, c)
    n = []

    async def second(_a, timeout=0):
        n.append(1)
        if len(n) == 1:
            raise RuntimeError("InProgress")
        return object()

    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", second)
    res = _run(pms.run("AA:BB", None, 0x0B, 0x0B, False, False))
    assert len(n) == 2 and res["scan_errors"] == ["RuntimeError: InProgress"] and list(res["opcodes"]) == ["0x0b"]
    assert "error" not in res


def test_pmd_PO7_the_link_guard_runs_before_the_scan_and_never_for_a_dry_run(monkeypatch, capsys):
    order = []
    monkeypatch.setattr(pms, "require_free_link", lambda: order.append("guard"))

    async def find(_a, timeout=0):
        order.append("scan")

    monkeypatch.setattr(pms.BleakScanner, "find_device_by_address", find)
    assert pms.main(["--address", "A", "--dry-run"]) == 0 and order == []
    assert pms.main(["--address", "A", "--i-accept-the-risk"]) == 1
    assert order == ["guard", "scan", "scan", "scan"]
    capsys.readouterr()


@pytest.mark.parametrize("lo, hi", [("-1", "0x10"), ("0x00", "0x100"), ("0x20", "0x10")])
def test_pmd_PO8_a_range_that_is_not_one_byte_or_runs_backwards_exits_2_before_the_link(monkeypatch, capsys, lo, hi):
    monkeypatch.setattr(pms, "require_free_link", lambda: pytest.fail("a refused range reached the link guard"))
    assert pms.main(["--address", "A", "--i-accept-the-risk", f"--from={lo}", f"--to={hi}"]) == 2
    assert "--from must not be above --to" in capsys.readouterr().out


def test_pmd_PO8_the_ends_of_the_byte_and_a_range_of_one_are_accepted(capsys):
    assert pms.main(["--address", "A", "--dry-run", "--from", "0x00", "--to", "0xff"]) == 0
    assert pms.main(["--address", "A", "--dry-run", "--from", "0xff", "--to", "0xff"]) == 0
    capsys.readouterr()


@pytest.mark.parametrize(
    "status, words",
    [
        (_status((pmd.PPG, pmd.OFFLINE_ACTIVE)), "a measurement already runs: ppg (offline)"),
        (_status((pmd.ACC, pmd.ONLINE_ACTIVE)), "acc (online)"),
        (
            _status((pmd.PPG, pmd.OFFLINE_ACTIVE), (pmd.ACC, pmd.ONLINE_ACTIVE)),
            "already runs: ppg (offline), acc (online) — stop it",
        ),
        (_ack(0x00, 0x05) + bytes([(pmd.OFFLINE_ACTIVE << 6) | 0x0E]), "0x0e (offline)"),  # a type with no name here
        (_ack(0x01, 0x05), "no success reply (invalid_op)"),
        (None, "no success reply (no_response)"),
    ],
)
def test_pmd_a_recording_that_ran_before_the_sweep_is_refused_and_never_stopped(monkeypatch, capsys, status, words):
    c = _PmdClient(replies={0x05: status})
    _patch_pmd(monkeypatch, c)
    assert pms.main(["--address", "A", "--i-accept-the-risk", "--from", "0x0b", "--to", "0x0c"]) == 2
    res = json.loads(capsys.readouterr().out)
    assert words in res["refused"] and res["opcodes"] == {}
    assert {w[0] for w in c.writes} == {0x05, 0x06, 0x07, 0x01}, "only the documented reads were sent"


def test_pmd_an_unread_opening_state_is_refused_because_no_effect_could_be_seen(monkeypatch):
    c = _PmdClient(replies={0x06: None})
    res = _sweep(monkeypatch, c)
    assert "opening read of sdk_mode" in res["refused"] and res["opcodes"] == {} and b"\x0b" not in c.writes
