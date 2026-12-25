# tepna-capture — tests/test_ring_config.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# `ring_config` — the gated SET_CONFIG operator tool. The contract under test is the READ-BACK PROOF:
# a write is reported applied only if the expected byte moved to the expected value and nothing else
# moved. The fake ring below is the DEVICE model — it holds a 40-byte config struct and applies each
# whitelisted write at the read-side offset — so the tests exercise the real oxyii encode/decode path
# end to end, including the write-field→read-offset remapping (write 9 → byte 7 for brightness).

import asyncio

import oxyii
import pytest
import ring_config as rc
from _srcscan import module_source
from ring_config import judge_write, struct_diff


def _run(coro):
    return asyncio.run(coro)


# write-field index → read-side byte offset, the mapping a REAL ring implements in firmware
_APPLY = {2: 1, 4: 2, 5: 3, 6: 4, 8: 6, 9: 7, 10: 8}


class _Ring:
    """A 40-byte settings struct; GET_CONFIG returns it, SET_CONFIG mutates it (unless `ignores`)."""

    def __init__(self, ignores=False, collateral=None, switch_byte=None):
        self.cfg = bytearray(40)
        self.cfg[1], self.cfg[2], self.cfg[3] = 88, 50, 120
        self.cfg[4], self.cfg[7], self.cfg[8] = 60, 0, 1
        self.ignores = ignores
        self.collateral = collateral  # an extra offset the (buggy) ring also moves
        self.switch_byte = switch_byte  # where a switch write lands (bitfield model)
        self.notify = None

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def start_notify(self, _c, cb):
        self.notify = cb

    async def write_gatt_char(self, _c, frame, response=False):
        op = frame[1]
        if op == oxyii.OP_GET_CONFIG and self.notify is not None:
            await self.notify(0, oxyii.encode(op, bytes(self.cfg), frame[4]))
        elif op == oxyii.OP_SET_CONFIG and not self.ignores:
            field_idx, value = frame[7], frame[11]
            if field_idx in _APPLY:
                self.cfg[_APPLY[field_idx]] = value
            elif self.switch_byte is not None:
                self.cfg[self.switch_byte] ^= 0x01
            if self.collateral is not None:
                self.cfg[self.collateral] ^= 0xFF


def _install(monkeypatch, ring):
    monkeypatch.setattr(rc, "BleakClient", lambda addr, **kw: ring)

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(rc.asyncio, "sleep", no_sleep)


# ── the pure judges ─────────────────────────────────────────────────────────────────────────────────
def test_struct_diff_lists_every_moved_byte():
    assert struct_diff(b"\x00\x01\x02", b"\x00\xff\x02") == [(1, 1, 255)]
    assert struct_diff(b"abc", b"abc") == []


def test_struct_diff_compares_only_the_common_prefix():
    """The documented blindness, pinned. The helper walks the shorter length, so a tail either side
    holds is never compared and an empty list does not prove that nothing moved. `judge_write` refuses
    a length mismatch before it reads this list, which is what makes an empty list mean anything."""
    assert struct_diff(b"ab", b"a") == []
    assert struct_diff(b"a", b"ab") == []


def test_judge_accepts_exactly_the_asked_change():
    before = bytes(40)
    after = bytearray(40)
    after[7] = 2  # brightness read-offset
    ok, detail = judge_write("brightness", 2, before, bytes(after))
    assert ok and "byte[7] 0 → 2" in detail  # the OLD value too: it is the undo the operator needs


def test_judge_rejects_a_write_that_did_not_land():
    ok, detail = judge_write("brightness", 2, bytes(40), bytes(40))
    assert not ok and "did not land" in detail
    assert "read-back brightness=0, wanted 2" in detail  # the field it read, and what it found there


def test_judge_rejects_collateral_byte_movement():
    """The whole reason for the full-struct diff: a 'successful' write that ALSO moved another byte is
    not a success — it is an undocumented side effect and must be surfaced, not absorbed."""
    before = bytes(40)
    after = bytearray(40)
    after[7] = 2
    after[13] = 9  # collateral
    ok, detail = judge_write("brightness", 2, before, bytes(after))
    assert not ok and "2 bytes moved" in detail


def test_judge_switch_fields_accept_only_alarm_bitfield_bytes():
    before = bytes(40)
    for off in (0, 4, 5):  # alarm_flags, motor, buzzer — each one allowed for a switch
        inb = bytearray(40)
        inb[off] = 1
        ok, detail = judge_write("spo2_switch", 1, before, bytes(inb))
        assert ok, f"offset {off} is an alarm bitfield byte, and the judge refused it: {detail}"
    out = bytearray(40)
    out[13] = 1  # not an alarm byte
    ok, detail = judge_write("spo2_switch", 1, before, bytes(out))
    assert not ok and "outside" in detail
    ok, detail = judge_write("spo2_switch", 1, before, before)
    assert not ok and "ignored" in detail


def test_judge_refuses_a_shorter_readback_it_could_still_decode():
    """`parse_config` only refuses under 20 bytes, so a 25-byte read-back decodes, the asked byte reads
    back correctly, and the 15 bytes behind it are simply unexamined. The old judge called that a
    success on the strength of a diff that never looked at them."""
    after = bytearray(25)
    after[7] = 2  # the brightness read-offset DID move to the asked value
    ok, detail = judge_write("brightness", 2, bytes(40), bytes(after))
    assert not ok
    assert "read-back is 25 bytes and the read before the write was 40" in detail
    assert "15-byte tail is uncompared" in detail  # 40 - 25, the span nobody looked at


def test_judge_refuses_a_short_switch_readback_instead_of_blaming_the_ring():
    """A switch field reads no byte back, so a short read-back used to diff to [] and report "no byte
    moved — the ring ignored the write". The run never observed the ring ignoring anything: it observed
    a truncated reply. Naming the wrong cause sends the operator after the device."""
    ok, detail = judge_write("spo2_switch", 1, bytes(40), bytes(30))
    assert not ok
    assert "10-byte tail is uncompared" in detail  # 40 - 30
    assert "the ring ignored the write" not in detail


# ── end to end against the fake ring ────────────────────────────────────────────────────────────────
def test_set_brightness_round_trips(monkeypatch, capsys):
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(rc.run_set("MAC", "brightness", 1)) == 0
    out = capsys.readouterr().out
    assert "✓ brightness = 1" in out
    assert "restore with: --set brightness 0" in out  # the before-value is the undo
    assert ring.cfg[7] == 1


def test_set_motor_round_trips(monkeypatch, capsys):
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(rc.run_set("MAC", "motor", 80)) == 0
    assert "restore with: --set motor 60" in capsys.readouterr().out
    assert ring.cfg[4] == 80


def test_a_ring_that_ignores_the_write_exits_nonzero(monkeypatch, capsys):
    _install(monkeypatch, _Ring(ignores=True))
    assert _run(rc.run_set("MAC", "brightness", 1)) == 1
    assert "NOT verified" in capsys.readouterr().out


def test_a_ring_with_a_side_effect_exits_nonzero(monkeypatch, capsys):
    _install(monkeypatch, _Ring(collateral=20))
    assert _run(rc.run_set("MAC", "brightness", 1)) == 1
    assert "NOT verified" in capsys.readouterr().out


def test_a_bad_field_raises_before_any_radio_work(monkeypatch):
    """The ValueError must fire BEFORE connect — a bad request never touches the device."""
    import pytest

    class _Boom:
        def __init__(self, *a, **k):
            raise AssertionError("radio touched")

    monkeypatch.setattr(rc, "BleakClient", _Boom)
    with pytest.raises(ValueError):
        _run(rc.run_set("MAC", "factory_reset", 1))


def test_get_dumps_the_struct(monkeypatch, capsys):
    _install(monkeypatch, _Ring())
    assert _run(rc.run_get("MAC")) == 0
    out = capsys.readouterr().out
    assert "spo2_low" in out and "88" in out and "raw:" in out


def test_get_no_reply_exits_nonzero(monkeypatch, capsys):
    class _Dead(_Ring):
        async def write_gatt_char(self, _c, frame, response=False):
            return None  # never answers anything

    _install(monkeypatch, _Dead())

    _real_wait_for = asyncio.wait_for

    async def quick(coro, _t):
        return await _real_wait_for(coro, 0.02)

    monkeypatch.setattr(rc.asyncio, "wait_for", quick)
    assert _run(rc.run_get("MAC")) == 1
    assert "NO REPLY" in capsys.readouterr().out


def test_set_refuses_to_write_blind(monkeypatch, capsys):
    """No before-read → no write. Writing blind would make the read-back diff meaningless."""

    class _Deaf(_Ring):
        async def write_gatt_char(self, _c, frame, response=False):
            if frame[1] == oxyii.OP_SET_CONFIG:
                raise AssertionError("wrote despite no before-read")

    _install(monkeypatch, _Deaf(ignores=True))

    _real_wait_for = asyncio.wait_for

    async def quick(coro, _t):
        return await _real_wait_for(coro, 0.02)

    monkeypatch.setattr(rc.asyncio, "wait_for", quick)
    # _Deaf answers nothing (its GET_CONFIG branch is unreachable: parent method overridden entirely)
    assert _run(rc.run_set("MAC", "brightness", 1)) == 1
    assert "refusing to write blind" in capsys.readouterr().out


def test_module_has_a_cli_guard():
    src = module_source("ring_config.py")
    assert 'if __name__ == "__main__":' in src
    assert "require_free_link()" in src


# ── the remaining arcs, each a real behaviour ───────────────────────────────────────────────────────
def test_judge_unparseable_readback_is_a_failure():
    """A read-back too short to decode must fail as 'unparseable', not crash or pass. BOTH buffers are
    short here: with equal lengths the length refusal does not fire, so this arc stays reachable and
    keeps testing what it names."""
    ok, detail = judge_write("brightness", 2, bytes(10), bytes(10))
    assert not ok and "unparseable" in detail


def test_a_get_reply_too_short_to_decode_shows_its_bytes_and_exits_1(monkeypatch, capsys):
    """It printed "(unparseable)", dropped the bytes and exited 0, so a run that read no config succeeded."""
    ring = _Ring()
    ring.cfg = bytearray(range(1, 20))
    _install(monkeypatch, ring)
    assert _run(rc.run_get("MAC")) == 1
    assert capsys.readouterr().out == (
        "  GET_CONFIG: 19 bytes, too short to decode\n  raw: 0102030405060708090a0b0c0d0e0f10111213\n"
    )


def test_ask_skips_a_decoy_frame(monkeypatch, capsys):
    """A stray reply for a different opcode must not satisfy the config read."""

    class _Noisy(_Ring):
        async def write_gatt_char(self, _c, frame, response=False):
            if frame[1] == oxyii.OP_GET_CONFIG and self.notify is not None:
                await self.notify(0, oxyii.encode(oxyii.OP_LIVE, b"\x00", frame[4]))  # decoy first
            await super().write_gatt_char(_c, frame, response)

    _install(monkeypatch, _Noisy())
    assert _run(rc.run_get("MAC")) == 0
    assert "spo2_low" in capsys.readouterr().out


def test_after_read_silence_reports_unknown_state(monkeypatch, capsys):
    """The write went out but the read-back never came: the state is UNKNOWN, and saying so (exit 1)
    beats claiming either success or failure."""

    class _DiesAfterWrite(_Ring):
        async def write_gatt_char(self, _c, frame, response=False):
            if frame[1] == oxyii.OP_SET_CONFIG:
                self.replies_left = 0
                return
            if getattr(self, "replies_left", 1) == 0:
                return
            await super().write_gatt_char(_c, frame, response)

    _install(monkeypatch, _DiesAfterWrite())

    _real_wait_for = asyncio.wait_for

    async def quick(coro, _t):
        return await _real_wait_for(coro, 0.02)

    monkeypatch.setattr(rc.asyncio, "wait_for", quick)
    assert _run(rc.run_set("MAC", "brightness", 1)) == 1
    assert "UNKNOWN" in capsys.readouterr().out


def test_switch_field_happy_path_has_no_restore_hint(monkeypatch, capsys):
    """A switch write lands in a bitfield (readback None): verified via the alarm-byte rule, and no
    single restore value can be printed — the operator eyeballs the reported bit change instead."""
    _install(monkeypatch, _Ring(switch_byte=0))
    assert _run(rc.run_set("MAC", "spo2_switch", 1)) == 0
    out = capsys.readouterr().out
    assert "bitfield change" in out
    assert "restore with" not in out


# ── ask_ack: the SET_CONFIG ack is read instead of silently drained ────────────────────────────────
# Residue `2026-09-02-oxyii-acks-unparsed`. `0x01` SET_CONFIG is ack-only and its reply was never read,
# so a REJECTED write looked exactly like an accepted one.


def test_ask_ack_reads_a_success_ack():
    ch = rc.Chan(None)
    ch.q.put_nowait(oxyii.encode(oxyii.OP_SET_CONFIG, b"", flag=1))
    assert _run(ch.ask_ack(oxyii.OP_SET_CONFIG)) is oxyii.AckResult.OK


def test_ask_ack_reads_a_rejection_as_REJECTED_not_as_silence():
    """The distinction the row exists for: a rejected write must not read like an accepted one, and
    must not read like a missing one either."""
    ch = rc.Chan(None)
    ch.q.put_nowait(oxyii.encode(oxyii.OP_SET_CONFIG, b"", flag=0))
    got = _run(ch.ask_ack(oxyii.OP_SET_CONFIG))
    assert got is oxyii.AckResult.REJECTED
    assert got is not oxyii.AckResult.NO_REPLY


def test_ask_ack_times_out_to_NO_REPLY():
    """Absence is observed HERE, at the wait — `parse_ack` cannot see a frame that never arrived. The
    timeout is short so the test costs nothing; the production default is 2 s."""
    ch = rc.Chan(None)
    assert _run(ch.ask_ack(oxyii.OP_SET_CONFIG, timeout=0.01)) is oxyii.AckResult.NO_REPLY


def test_ask_ack_skips_frames_for_other_opcodes_until_its_own():
    """It drains the same frames the following `ask()` would have drained, so the flow is unchanged —
    but it must not mistake another opcode's success for its own."""
    ch = rc.Chan(None)
    ch.q.put_nowait(oxyii.encode(oxyii.OP_GET_CONFIG, b"\x00" * 4, flag=1))
    ch.q.put_nowait(oxyii.encode(oxyii.OP_SET_CONFIG, b"", flag=0))
    assert _run(ch.ask_ack(oxyii.OP_SET_CONFIG, timeout=0.2)) is oxyii.AckResult.REJECTED


def test_ask_ack_ignores_a_corrupt_frame_and_keeps_waiting():
    """A frame failing CRC/magic decodes to None and must not be read as an ack of any kind."""
    ch = rc.Chan(None)
    ch.q.put_nowait(b"\xa5\x01\xfe\x00\x00\x00\x00\x00")  # bad CRC
    ch.q.put_nowait(oxyii.encode(oxyii.OP_SET_CONFIG, b"", flag=1))
    assert _run(ch.ask_ack(oxyii.OP_SET_CONFIG, timeout=0.2)) is oxyii.AckResult.OK


class _ShortBeforeRing(_Ring):
    """The first GET_CONFIG reply is cut to `n` bytes; every later reply is whole."""

    def __init__(self, n):
        super().__init__()
        self.n, self.asks, self.writes = n, 0, 0

    async def write_gatt_char(self, _c, frame, response=False):
        op = frame[1]
        if op == oxyii.OP_SET_CONFIG:
            self.writes += 1
        if op == oxyii.OP_GET_CONFIG and self.notify is not None:
            self.asks += 1
            body = bytes(self.cfg)[: self.n] if self.asks == 1 else bytes(self.cfg)
            await self.notify(0, oxyii.encode(op, body, frame[4]))
            return
        await super().write_gatt_char(_c, frame, response)


def test_a_before_read_too_short_to_decode_refuses_before_any_write(monkeypatch, capsys):
    """A 19-byte reply decodes to nothing, so no before-image exists. The config frame must never go out."""
    ring = _ShortBeforeRing(19)
    _install(monkeypatch, ring)
    assert _run(rc.run_set("MAC", "brightness", 1)) == 1
    assert ring.writes == 0 and ring.cfg[7] == 0
    out = capsys.readouterr().out
    assert "  GET_CONFIG (before): 19 bytes, too short to decode — refusing to write blind" in out


def test_an_unverified_write_still_prints_the_undo_it_holds(monkeypatch, capsys):
    """A 25-byte before-image decodes, so the before-value is in hand. The judge then refuses on the
    length mismatch, but the write may have landed, so the restore command must still print."""
    ring = _ShortBeforeRing(25)
    _install(monkeypatch, ring)
    assert _run(rc.run_set("MAC", "brightness", 1)) == 1
    out = capsys.readouterr().out
    assert ring.writes == 1
    assert "  ✗ brightness = 1 NOT verified: read-back is 40 bytes" in out
    assert "  restore with: --set brightness 0" in out


# ── the whole radio conversation of one write, call by call ────────────────────────────────────────
_UNSET = object()


class _RecordingRing(_Ring):
    """Records each GATT write with its EXACT `response` argument, and acks SET_CONFIG as accepted."""

    def __init__(self):
        super().__init__()
        self.writes = []

    async def write_gatt_char(self, char, frame, response=_UNSET):
        self.writes.append((char, bytes(frame), response))
        await super().write_gatt_char(char, frame)
        if frame[1] == oxyii.OP_SET_CONFIG:
            await self.notify(0, oxyii.encode(oxyii.OP_SET_CONFIG, b"", frame[4], flag=1))


def test_a_write_runs_EXACTLY_this_conversation_with_the_ring(monkeypatch, capsys):
    """Address and timeout, the auth frame, both config reads, the write, the ack line and both pauses."""
    ring = _RecordingRing()
    opened, slept = [], []

    def client(addr, **kw):
        opened.append((addr, kw))
        return ring

    async def sleep(s):
        slept.append(s)

    monkeypatch.setattr(rc, "BleakClient", client)
    monkeypatch.setattr(rc.asyncio, "sleep", sleep)
    assert _run(rc.run_set("AA:BB", "brightness", 1)) == 0
    assert opened == [("AA:BB", {"timeout": 25.0, "bluez": {}})]
    w = oxyii.OXYII_WRITE
    assert ring.writes == [
        (w, oxyii.encode(oxyii.OP_AUTH, b"", 0), False),
        (w, oxyii.config_frame(1), False),
        (w, oxyii.set_config_frame("brightness", 1), False),
        (w, oxyii.config_frame(2), False),
    ]
    assert slept == [0.5, 0.6], "a pause after auth, and one before the read-back"
    assert "  SET_CONFIG ack: ok\n" in capsys.readouterr().out


# ── the byte that moved is the byte of the field ───────────────────────────────────────────────────
@pytest.mark.parametrize("field, at", [("spo2_low", 1), ("hr_low", 2), ("hr_high", 3), ("motor", 4), ("interval", 8)])
def test_the_judge_knows_the_byte_of_each_field(field, at):
    after = bytearray(40)
    after[at] = 9
    assert judge_write(field, 9, bytes(40), bytes(after)) == (True, f"byte[{at}] 0 → 9")


def test_a_ring_that_already_has_the_value_and_moves_another_byte_is_not_a_success():
    before = bytearray(40)
    before[7] = 2
    after = bytearray(before)
    after[13] = 9
    ok, detail = judge_write("brightness", 2, bytes(before), bytes(after))
    assert not ok and "expected byte[7] only" in detail and "(13, '0x0', '0x9')" in detail


def test_a_ring_that_already_has_the_value_is_verified(monkeypatch, capsys):
    before = bytearray(40)
    before[7] = 2
    ok, detail = judge_write("brightness", 2, bytes(before), bytes(before))
    assert ok and detail == "byte[7] already had the value 0x2 — no change was necessary"
    ring = _Ring()
    ring.cfg[7] = 2
    _install(monkeypatch, ring)
    assert _run(rc.run_set("MAC", "brightness", 2)) == 0


def test_the_undo_prints_when_the_read_after_the_write_gets_no_reply(monkeypatch, capsys):
    """The write landed and the ring then said nothing. The before-value is on the screen all the same."""

    class Silent(_Ring):
        async def write_gatt_char(self, c, frame, response=False):
            if frame == oxyii.config_frame(2):
                return
            await super().write_gatt_char(c, frame, response)

    ring = Silent()
    _install(monkeypatch, ring)

    real = asyncio.wait_for
    monkeypatch.setattr(rc.asyncio, "wait_for", lambda aw, _t: real(aw, 0.05))
    assert _run(rc.run_set("MAC", "brightness", 1)) == 1
    out = capsys.readouterr().out
    assert ring.cfg[7] == 1 and "write state UNKNOWN" in out
    assert out.count("  restore with: --set brightness 0\n") == 1


def test_the_undo_is_flushed_before_the_write(monkeypatch):
    """The write can end the link and the run with it, so the before-value must be out of the buffer first."""
    ring = _Ring()
    _install(monkeypatch, ring)
    printed = []

    def spy(*a, **kw):
        printed.append((a, kw, bytes(ring.cfg)))

    before = bytes(ring.cfg)
    monkeypatch.setattr(rc, "print", spy, raising=False)
    assert _run(rc.run_set("MAC", "motor", 80)) == 0
    (line,) = [p for p in printed if p[0] and str(p[0][0]).startswith("  restore with")]
    assert line == (("  restore with: --set motor 60",), {"flush": True}, before)
