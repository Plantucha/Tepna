# tepna-capture — tests/test_probe_oxyii_opcodes_absence.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Six absences in `probe_oxyii_opcodes.py` (Rook read #24340, Tern ruling #24345):
#
#   P1 · a blind detector sent no opcode and `main` exited 0. It now exits 2: the tool could not look.
#   P2 · `Ring.send` took the first frame after the write as the reply. A frame of another opcode, such
#        as a late reply to the op before, made a silent op a responder. A reply now decodes with the
#        op asked for; any other frame is recorded as foreign, and the effect is still checked.
#   P3 · a short or foreign snapshot let `_changed` skip the positions it lacked and read them as
#        unmoved. A snapshot now counts only as a valid LIVE frame of the baseline length.
#   P4 · an exception after a reply replaced the op's record, so the reply and the responder were lost.
#   P5 · a ring that sent no live frame was reported as "every byte moves on its own".
#   P6 · a silent control snapshot still convicts, and the reason no longer claims a fact nobody saw.
#
# All frames are made up and built with `oxyii.encode`; the doubles are the sweep suite's own.

import asyncio
import datetime
import json
import types

import pytest

import probe_oxyii_opcodes as oxs
from test_probe_opcode_sweeps import _patch_ring, _RingClient, _run, _Script

enc = oxs.oxyii.encode
LIVE = oxs.oxyii.OP_LIVE


# The longest wait a test here ever asks for. A wait with no bound, or past this one, is a defect: it fails
# at once rather than hangs, so a mutant that unbounds `exchange` is killed and never times out (#8842).
WAIT_CAP_S = 5.0


@pytest.fixture(autouse=True)
def _bounded_waits(monkeypatch):
    real = asyncio.wait_for

    async def bounded(aw, timeout):
        if timeout is None or timeout > WAIT_CAP_S:
            if hasattr(aw, "close"):
                aw.close()
            raise AssertionError(f"an unbounded wait: wait_for(..., timeout={timeout})")
        return await real(aw, timeout)

    monkeypatch.setattr(asyncio, "wait_for", bounded)


def _fast(monkeypatch):
    monkeypatch.setattr(oxs, "BASELINE_GAP_S", 0.0)
    monkeypatch.setattr(oxs, "REPLY_TIMEOUT_S", 0.01)


# ── P1 · the exit code of a sweep that could not look ───────────────────────────────────────────────
class _NoLive(_RingClient):
    async def write_gatt_char(self, _c, data, response=False):
        self.writes.append(data[1])


def test_a_blind_detector_exits_2_and_sends_no_opcode(monkeypatch, tmp_path):
    _fast(monkeypatch)
    c = _NoLive()
    _patch_ring(monkeypatch, c)
    monkeypatch.setattr(oxs, "require_free_link", lambda: None)
    p = str(tmp_path / "r.json")
    rc = oxs.main(["--address", "AA:BB", "--i-accept-the-risk", "--from", "0x20", "--to", "0x22", "--json", p])
    assert rc == 2, "no opcode was sent: neither a pass (0) nor a finding (1)"
    assert "detector_blind" in json.load(open(p))
    assert not set(c.writes) & {0x20, 0x21, 0x22}


def test_a_blind_detector_outranks_an_error_key_for_the_exit_code(monkeypatch):
    async def fake(*a, **k):
        return {"detector_blind": "x", "aborted_at": "0x20"}

    monkeypatch.setattr(oxs, "run", fake)
    monkeypatch.setattr(oxs, "require_free_link", lambda: None)
    assert oxs.main(["--address", "AA:BB", "--i-accept-the-risk"]) == 2


# ── P5 · two causes of a blind detector, named apart ────────────────────────────────────────────────
def test_the_churn_reason_is_given_when_a_frame_came_back_and_nothing_held(monkeypatch):
    _fast(monkeypatch)
    _patch_ring(monkeypatch, _RingClient())

    async def frame_but_no_stable(r, n=oxs.BASELINE_N, gap=None):
        return enc(LIVE, b"\x11\x22"), []

    monkeypatch.setattr(oxs, "learn_baseline", frame_but_no_stable)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert res["live_before"] == enc(LIVE, b"\x11\x22").hex()
    assert res["detector_blind"] == (
        "every byte of the live frame moves on its own, so a state "
        "change cannot be attributed to any opcode — refusing to sweep"
    )
    assert res["opcodes"] == {}


# ── P2 · a reply decodes with the op asked for ──────────────────────────────────────────────────────
class _Link:
    def __init__(self, q, replies):
        self.q, self.replies, self.writes = q, list(replies), []

    async def write_gatt_char(self, char, data, response=None):
        self.writes.append(bytes(data))
        for fr in self.replies:
            self.q.put_nowait(fr)


def test_exchange_skips_a_foreign_and_a_broken_frame_and_returns_the_real_reply():
    r = oxs.Ring(None)
    foreign, broken, real = enc(LIVE, b"\x01"), b"\xa5\x21\x00", enc(0x21, b"\x02")
    r.c = _Link(r.q, [foreign, broken, real])
    got, other = _run(r.exchange(0x21, timeout=0.5))
    assert got == real
    assert other == [foreign, broken], "the frames that were not the reply are kept, in order"
    assert oxs._foreign_record(other) == [
        {"op": "0x04", "frame": foreign.hex()},
        {"op": None, "frame": broken.hex()},
    ]


def test_exchange_gives_no_reply_when_only_foreign_frames_come():
    r = oxs.Ring(None)
    late = enc(0xF1, b"")
    r.c = _Link(r.q, [late])
    assert _run(r.exchange(0x21, timeout=0.02)) == (None, [late])
    r2 = oxs.Ring(None)
    r2.c = _Link(r2.q, [late])
    assert _run(r2.send(0x21, timeout=0.02)) is None


def test_the_foreign_record_cuts_a_long_frame_to_80_hex_digits():
    long = enc(LIVE, bytes(range(60)))
    assert oxs._foreign_record([long]) == [{"op": "0x04", "frame": long.hex()[:80]}]


class _AnswersWithLive(_RingClient):
    """Op 0x21 is answered by a LIVE frame: a late or foreign frame, not 0x21's own reply."""

    async def write_gatt_char(self, _c, data, response=False):
        op = data[1]
        self.writes.append(op)
        if op in (LIVE, 0x21):
            self._cb(0, bytearray(self.live))


def test_a_frame_of_another_opcode_is_not_a_reply_but_its_effect_is_checked(monkeypatch):
    _fast(monkeypatch)
    c = _AnswersWithLive()
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    e = res["opcodes"]["0x21"]
    assert e["replied"] is False and e["frame"] is None
    assert e["foreign_frames"] == [{"op": "0x04", "frame": c.live.hex()}]
    assert res["responders"] == []
    after_21 = c.writes[c.writes.index(0x21) + 1]
    assert after_21 == LIVE, "a foreign frame still gets its verification snapshot"
    assert "foreign_frames" not in res["opcodes"]["0x20"], "a silent op records no foreign frame"


def test_a_silent_op_takes_no_snapshot(monkeypatch):
    _fast(monkeypatch)
    c = _RingClient()
    _patch_ring(monkeypatch, c)
    _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    i = c.writes.index(0x20)
    assert c.writes[i + 1 :] == [LIVE], "only the closing snapshot follows a silent op"


# ── P3 · a snapshot is a valid LIVE frame of the baseline length ────────────────────────────────────
def test_snapshot_refuses_a_frame_of_another_length_and_takes_one_of_the_same():
    good = enc(LIVE, b"\x11\x22")
    r = oxs.Ring(None)
    r.c = _Link(r.q, [good])
    assert _run(r.send(LIVE, timeout=0.5)) == good
    for width, want in ((len(good), good.hex()), (len(good) + 1, None), (None, good.hex())):
        r = oxs.Ring(None)
        r.c = _Link(r.q, [good])
        assert _run(oxs.snapshot(r, width)) == want, width


class _ShortAfter(_RingClient):
    """After 0x20 replies, every live frame is SHORTER than the baseline's."""

    def __init__(self, **kw):
        super().__init__(live=enc(LIVE, bytes(range(1, 21))), responders={0x20}, **kw)
        self.hit = False

    async def write_gatt_char(self, _c, data, response=False):
        if data[1] == 0x20:
            self.hit = True
        if data[1] == LIVE and self.hit:
            self.writes.append(LIVE)
            self._cb(0, bytearray(enc(LIVE, b"\x01")))
            return
        await super().write_gatt_char(_c, data, response)


def test_a_short_snapshot_is_UNVERIFIED_and_stops_the_sweep(monkeypatch):
    _fast(monkeypatch)
    c = _ShortAfter()
    _patch_ring(monkeypatch, c)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert res["aborted_at"] == "0x20"
    assert res["opcodes"]["0x20"]["effect"] == (
        "UNVERIFIED — no valid live frame of the baseline length came back after the op"
    )
    assert "state_changed" not in res["opcodes"]["0x20"]
    assert not {0x21, 0x22} & set(c.writes), "no opcode is sent past an unseen effect"
    assert res["live_after"] is None, "the closing snapshot is held to the same length"


# ── P4 · an error adds to the record and keeps the reply ────────────────────────────────────────────
class _RaisesOnSnapshot(_RingClient):
    def __init__(self, **kw):
        super().__init__(responders={0x20}, **kw)
        self.hit = False

    async def write_gatt_char(self, _c, data, response=False):
        if data[1] == 0x20:
            self.hit = True
        elif data[1] == LIVE and self.hit:
            raise RuntimeError("link gone")
        await super().write_gatt_char(_c, data, response)


def test_an_error_after_a_reply_keeps_the_reply_names_the_stop_and_writes_the_report(monkeypatch, tmp_path):
    _fast(monkeypatch)
    _patch_ring(monkeypatch, _RaisesOnSnapshot())
    p = str(tmp_path / "r.json")
    writes = []
    real_flush = oxs._flush

    def spy(path, out):
        writes.append(json.loads(json.dumps(out, default=str)))
        real_flush(path, out)

    monkeypatch.setattr(oxs, "_flush", spy)
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False, json_path=p))
    e = res["opcodes"]["0x20"]
    assert e["replied"] is True and e["frame"] == enc(0x20, b"\x01").hex()
    assert e["error"] == "RuntimeError: link gone"
    assert res["responders"] == ["0x20"], "the measured reply survives the error"
    assert res["aborted_at"] == "0x20"
    assert res["abort_reason"] == (
        "RuntimeError while sending or checking this op — stopping rather than poking further"
    )
    assert writes[-1]["opcodes"]["0x20"]["error"] == "RuntimeError: link gone", "the error is flushed at once"
    assert writes[-1]["abort_reason"] == res["abort_reason"]
    assert json.load(open(p))["opcodes"]["0x20"]["error"] == "RuntimeError: link gone"


class _RaisesOnSend(_RingClient):
    async def write_gatt_char(self, _c, data, response=False):
        if data[1] == 0x20:
            raise RuntimeError("write refused")
        await super().write_gatt_char(_c, data, response)


def test_an_error_before_any_reply_records_only_the_error(monkeypatch):
    _fast(monkeypatch)
    _patch_ring(monkeypatch, _RaisesOnSend())
    res = _run(oxs.run("AA:BB", None, 0x20, 0x22, dry=False))
    assert res["opcodes"]["0x20"] == {"error": "RuntimeError: write refused"}
    assert res["responders"] == [] and res["aborted_at"] == "0x20"


# ── P6 · a silent control convicts, and says so ─────────────────────────────────────────────────────
def test_a_silent_control_snapshot_convicts_and_says_the_control_gave_no_frame(monkeypatch):
    _fast(monkeypatch)
    _patch_ring(monkeypatch, _Script({11: 0x20, 12: None}, responders={0x20}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert res["aborted_at"] == "0x20" and "state_changed" in res["opcodes"]["0x20"]
    assert res["abort_reason"] == (
        "a byte that held constant across the baseline moved, and the control snapshot gave no frame, "
        "so drift was not ruled out — stopping rather than poking further"
    )
    assert "did NOT move again" not in res["abort_reason"]


def test_an_observed_control_keeps_the_did_not_move_again_reason(monkeypatch):
    _fast(monkeypatch)
    _patch_ring(monkeypatch, _Script({11: 0x20, 12: 0x20}, responders={0x20}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert res["aborted_at"] == "0x20"
    assert res["abort_reason"] == (
        "a byte that held constant across the baseline moved and did NOT move again under the control "
        "command — stopping rather than poking further"
    )


# ── #8842 · the survivors of the diff-scoped mutation gate ───────────────────────────────────────────
def test_exchange_keeps_the_rest_of_its_timeout_after_a_foreign_frame():
    """After a foreign frame, the wait goes on for what is LEFT of the timeout. It must stay bounded."""
    r = oxs.Ring(None)
    late = enc(0xF1, b"")
    r.c = _Link(r.q, [late, late])
    assert _run(r.exchange(0x21, timeout=0.05)) == (None, [late, late])


class _ShortControl(_Script):
    """LIVE read 12 is the control snapshot. It comes back two bytes short of the baseline."""

    async def write_gatt_char(self, _c, data, response=False):
        if data[1] == LIVE and self.n_live == 11:
            self.n_live += 1
            self.writes.append(data[1])
            self._cb(0, bytearray(enc(LIVE, b"\x00\x00\x00\x00\xc7\x00\x62\x48\x00\x00")))
            return
        await super().write_gatt_char(_c, data, response)


def test_a_control_snapshot_of_another_length_counts_as_no_frame(monkeypatch):
    _fast(monkeypatch)
    _patch_ring(monkeypatch, _ShortControl({11: 0x20}, responders={0x20}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x20, dry=False))
    assert res["aborted_at"] == "0x20"
    assert "the control snapshot gave no frame" in res["abort_reason"]


def test_each_opcode_stamp_is_the_wall_clock_to_the_millisecond(monkeypatch):
    at = datetime.datetime(2026, 12, 24, 18, 0, 20, 456789)
    monkeypatch.setattr(oxs, "_dt", types.SimpleNamespace(datetime=types.SimpleNamespace(now=lambda: at)))
    _fast(monkeypatch)
    _patch_ring(monkeypatch, _RingClient(responders={0x20}))
    res = _run(oxs.run("AA:BB", None, 0x20, 0x21, dry=False))
    assert {v["at"] for v in res["opcodes"].values()} == {"18:00:20.456"}


def _bare(text):
    """Text with all white space out: argparse wraps to the terminal width, and it breaks after a hyphen."""
    return "".join(text.split())


HELP_LINES = (
    "Map the OxyII command space, undocumented ops included",
    "comma-separated opcodes already characterised by hand",
    "stop after N opcodes (they are ordered nearest-known-first, so a short run still covers every neighbourhood)",
    "required to send: an unknown OxyII command has no status code to reject with, "
    "so an implemented one simply RUNS. Back up stored sessions first.",
)


@pytest.mark.parametrize("line", HELP_LINES)
def test_main_help_carries_the_description_and_every_help_line(capsys, line):
    with pytest.raises(SystemExit):
        oxs.main(["--help"])
    assert _bare(line) in _bare(capsys.readouterr().out)


def test_main_prints_and_writes_two_space_json_and_names_an_unencodable_value(monkeypatch, tmp_path, capsys):
    res = {"frame": b"\x01", "opcodes": {"0x20": {"replied": True}}}

    async def fake(*a, **k):
        return res

    monkeypatch.setattr(oxs, "run", fake)
    p = tmp_path / "o.json"
    assert oxs.main(["--address", "AA:BB", "--dry-run", "--json", str(p)]) == 0
    want = '{\n  "frame": "b\'\\\\x01\'",\n  "opcodes": {\n    "0x20": {\n      "replied": true\n    }\n  }\n}\n'
    assert capsys.readouterr().out == want
    assert p.read_text() == want
