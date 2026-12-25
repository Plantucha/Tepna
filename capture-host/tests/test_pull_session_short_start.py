# tepna-capture — tests/test_pull_session_short_start.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Two absences in `pull_session._pull_once` (Rook read #24166, Tern ruling #24191):
#
#   R1 · a FILE_START reply shorter than its 4-byte size field. `meta[:4]` read the bytes it had as a
#        smaller number, so a 2-byte reply of a 392-byte file read as 92 B, passed the plausibility
#        band, and the second pass committed 92 bytes as the session. Now such a reply refuses the
#        session: a FAILED row with a null reported size. The same holds for the START of a resume,
#        and for the START that re-serves from 0 when the resume seek gets no answer.
#   R2 · the COMMIT-recovery row wrote the DISK size as the size the ring reported. It now carries the
#        reported size of the ledger row that verified the file, and null when that row has none.
#
# All input is made up. The ring is `FakeRing` with the START reply cut to a set length.

import asyncio
import builtins

import pytest

import oxy_inventory as inv
import oxyii
import pull_session

from test_oxyii import _fmt_a_file
from test_pull_session import DEV, FakeRing, _install, _run, _seed

ADDR = "AA:BB:CC:DD:E0:10"
TS = "20260720010000"
TS2 = "20260721010000"


class CutStartRing(FakeRing):
    """A FakeRing whose n-th FILE_START reply is cut to `cuts[n]` bytes (None or past the end: whole)."""

    def __init__(self, *a, cuts=(), **kw):
        super().__init__(*a, **kw)
        self.cuts = list(cuts)
        self.starts = 0

    def _reply(self, op, payload):
        if op == oxyii.OP_FILE_START:
            n, self.starts = self.starts, self.starts + 1
            cut = self.cuts[n] if n < len(self.cuts) else None
            if cut is not None:
                payload = payload[:cut]
        super()._reply(op, payload)


def _blob(n=900):
    return _fmt_a_file([(96, 50 + (i % 7), i % 3) for i in range(n)])


def _rows(tmp_path):
    return inv.load_rows(str(tmp_path / "inventory.jsonl"))


def _state_rows(tmp_path, ts, state):
    return [r for r in _rows(tmp_path) if r["session"] == ts and r["state"] == state]


def _dat(tmp_path, ts=TS):
    return tmp_path / f"Wellue_O2Ring-S_{ts}_STORED.dat"


def _bound_data_waits(monkeypatch, limit=12):
    """A FILE_DATA wait past `limit` raises: a mutant that never advances must fail, not hang."""
    real_wait = pull_session._wait
    seen = {"n": 0}

    async def bounded(q, op, timeout=20.0):
        if op == oxyii.OP_FILE_DATA:
            seen["n"] += 1
            if seen["n"] > limit:
                raise asyncio.TimeoutError("FILE_DATA wait bound reached")
        return await real_wait(q, op, timeout=timeout)

    monkeypatch.setattr(pull_session, "_wait", bounded)


def _spy_prints(monkeypatch):
    calls = []
    monkeypatch.setattr(builtins, "print", lambda *a, **k: calls.append((a, k)))
    return calls


def _data_writes(ring):
    return [w for w in ring.writes if w[1] == oxyii.OP_FILE_DATA]


def test_the_start_reply_size_reads_four_bytes_and_none_below():
    assert pull_session.START_SIZE_BYTES == 4
    for n in range(4):
        assert pull_session._start_reply_size(b"\x5c\x01\x00\x00"[:n]) is None, n
    assert pull_session._start_reply_size(b"\x88\x01\x00\x00") == 392
    assert pull_session._start_reply_size(b"\x88\x01\x00\x00\xab\xcd") == 392, "bytes past the size are not read"
    assert pull_session._start_reply_size(b"\x00\x00\x00\x01") == 1 << 24, "the size is little-endian"


# ── R1 · the first START ────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("cut", [0, 1, 2, 3])
def test_a_start_reply_with_no_size_refuses_the_session_with_a_null_reported_size(tmp_path, monkeypatch, cut):
    blob = _blob()
    ring = CutStartRing([TS], blob, cuts=[cut])
    _install(monkeypatch, ring)
    _bound_data_waits(monkeypatch)
    sleeps = []
    real_sleep = asyncio.sleep

    async def spy_sleep(s):
        sleeps.append(s)
        await real_sleep(0)

    monkeypatch.setattr(pull_session.asyncio, "sleep", spy_sleep)
    calls = _spy_prints(monkeypatch)

    got = _run(pull_session._pull_once(ADDR, str(tmp_path), "latest", 0, None, "0000"))

    assert got == []
    (failed,) = _state_rows(tmp_path, TS, inv.FAILED)
    assert failed["id"] == inv.identity(DEV, TS) and failed["device_id"] == DEV, failed
    assert failed["reason"] == f"START reply too short: {cut} of 4 size bytes", failed
    assert failed["reported_size"] is None, "the ring reported no size; null, never a number"
    assert failed["failure"] == "short_start_reply", failed
    assert failed["size"] is None and failed["path"] is None, failed
    assert not _state_rows(tmp_path, TS, inv.DOWNLOADING), "nothing was downloaded"
    assert _data_writes(ring) == [], "no FILE_DATA is asked for a file of unknown size"
    assert ring.writes[-1] == oxyii.file_end_frame(), "the refused file is closed with FILE_END"
    assert sleeps[-1] == 0.3, sleeps
    assert not _dat(tmp_path).exists() and not (tmp_path / (_dat(tmp_path).name + ".part")).exists()
    warn = [c for c in calls if c[0] and "too short for the 4-byte size" in str(c[0][0])]
    assert warn == [
        (
            (f"  ⚠ START reply holds {cut} byte(s), too short for the 4-byte size; skipping this session.",),
            {"flush": True},
        )
    ], warn


def test_the_short_reply_of_r1_no_longer_commits_a_cut_recording(tmp_path, monkeypatch):
    """The read #24166 case: a 2-byte reply of a longer file read as size 92 and committed on pass 2."""
    blob = b"\x01\x03" + b"z" * 90 + b"q" * 300
    for _ in range(2):
        ring = CutStartRing([TS], blob, declared=92 + 0x10000, cuts=[2])
        _install(monkeypatch, ring)
        _bound_data_waits(monkeypatch)
        assert _run(pull_session._pull_once(ADDR, str(tmp_path), "latest", 0, None, "0000")) == []
    assert not _dat(tmp_path).exists()
    assert not _state_rows(tmp_path, TS, inv.COMMITTED)
    assert len(_state_rows(tmp_path, TS, inv.FAILED)) == 2


def test_a_four_byte_start_reply_is_a_size_and_the_pull_goes_on(tmp_path, monkeypatch):
    blob = _blob()
    ring = CutStartRing([TS], blob, cuts=[4])
    _install(monkeypatch, ring)
    _bound_data_waits(monkeypatch)
    got = _run(pull_session._pull_once(ADDR, str(tmp_path), "latest", 0, None, "0000"))
    assert len(got) == 1 and _dat(tmp_path).read_bytes() == blob
    assert not _state_rows(tmp_path, TS, inv.FAILED)


def test_a_refused_session_does_not_abandon_the_next_one(tmp_path, monkeypatch):
    blob = _blob()
    ring = CutStartRing([TS, TS2], blob, cuts=[1])
    _install(monkeypatch, ring)
    _bound_data_waits(monkeypatch)
    got = _run(pull_session._pull_once(ADDR, str(tmp_path), "all", 0, None, "0000"))
    assert [p.rsplit("/", 1)[-1] for p in got] == [_dat(tmp_path, TS2).name], got
    assert _dat(tmp_path, TS2).read_bytes() == blob
    assert _state_rows(tmp_path, TS, inv.FAILED) and not _state_rows(tmp_path, TS2, inv.FAILED)


# ── R1 · the START of a resume ──────────────────────────────────────────────────────────────────────
def _resume_setup(tmp_path, monkeypatch, cuts):
    blob = _blob()
    part = tmp_path / (_dat(tmp_path).name + ".part")
    part.write_bytes(blob[:1024])
    ring = CutStartRing([TS], blob, cuts=cuts)
    _install(monkeypatch, ring)
    _bound_data_waits(monkeypatch)
    return blob, part, ring


@pytest.mark.parametrize("cut", [0, 3])
def test_a_resume_start_reply_with_no_size_refuses_and_keeps_the_part(tmp_path, monkeypatch, cut):
    blob, part, ring = _resume_setup(tmp_path, monkeypatch, [None, cut])
    calls = _spy_prints(monkeypatch)

    got = _run(pull_session._pull_once(ADDR, str(tmp_path), "all", True, None, "0000"))

    assert got == []
    (failed,) = _state_rows(tmp_path, TS, inv.FAILED)
    assert failed["reason"] == f"resume START reply too short: {cut} of 4 size bytes", failed
    assert failed["reported_size"] is None and failed["failure"] == "short_start_reply", failed
    assert part.read_bytes() == blob[:1024], "the good prefix stays for the next pass"
    assert _data_writes(ring) == [] and ring.writes[-1] == oxyii.file_end_frame()
    assert not _dat(tmp_path).exists()
    assert any("resume START reply holds" in str(c[0][0]) for c in calls if c[0]), calls


def test_a_whole_resume_start_reply_resumes(tmp_path, monkeypatch):
    blob, part, ring = _resume_setup(tmp_path, monkeypatch, [None, 4])
    got = _run(pull_session._pull_once(ADDR, str(tmp_path), "all", True, None, "0000"))
    assert len(got) == 1 and _dat(tmp_path).read_bytes() == blob
    assert not _state_rows(tmp_path, TS, inv.FAILED)


def test_the_restart_start_after_an_unanswered_seek_is_checked_too(tmp_path, monkeypatch):
    """The seek's reply is refused as a timeout; the re-serve START from 0 then reads a reply with no
    size. Both queued replies are cut, so whichever the re-serve wait takes, it holds no size."""
    blob, part, ring = _resume_setup(tmp_path, monkeypatch, [None, 1, 1])
    bounded, refused = pull_session._wait, []

    async def refuse_the_seek(q, op, timeout=20.0):
        if op == oxyii.OP_FILE_START and ring.starts == 2 and not refused:
            refused.append(op)
            raise asyncio.TimeoutError()
        return await bounded(q, op, timeout=timeout)

    monkeypatch.setattr(pull_session, "_wait", refuse_the_seek)
    got = _run(pull_session._pull_once(ADDR, str(tmp_path), "all", True, None, "0000"))
    assert refused, "the test never reached the unanswered-seek fallback"
    assert got == []
    (failed,) = _state_rows(tmp_path, TS, inv.FAILED)
    assert failed["reason"] == "resume START reply too short: 1 of 4 size bytes", failed
    assert part.read_bytes() == blob[:1024]
    assert _data_writes(ring) == []


# ── R2 · the COMMIT-recovery row ────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("reported", [None, 91])
def test_the_commit_recovery_row_carries_the_ring_reported_size_not_the_disk_size(tmp_path, monkeypatch, reported):
    ts = "20260721030000"
    blob = b"\x01\x03" + b"z" * 90
    final = tmp_path / f"Wellue_O2Ring-S_{ts}_STORED.dat"
    final.write_bytes(blob)
    _seed(
        tmp_path,
        inv.make_row(DEV, ts, inv.DISCOVERED, at=1.0),
        inv.make_row(DEV, ts, inv.VERIFIED, size=len(blob), reported_size=reported, at=2.0),
    )
    _install(monkeypatch, FakeRing([ts], blob))
    _run(pull_session._pull_once(ADDR, str(tmp_path), "latest", 0, None, "0000"))
    (committed,) = _state_rows(tmp_path, ts, inv.COMMITTED)
    assert committed["size"] == len(blob), committed
    assert committed["reported_size"] == reported, "the disk size must not stand in for the ring's"


def test_a_refused_resume_does_not_abandon_the_next_session(tmp_path, monkeypatch):
    blob = _blob()
    part = tmp_path / (_dat(tmp_path).name + ".part")
    part.write_bytes(blob[:1024])
    ring = CutStartRing([TS, TS2], blob, cuts=[None, 2])
    _install(monkeypatch, ring)
    _bound_data_waits(monkeypatch)
    got = _run(pull_session._pull_once(ADDR, str(tmp_path), "all", True, None, "0000"))
    assert [p.rsplit("/", 1)[-1] for p in got] == [_dat(tmp_path, TS2).name], got
    assert _dat(tmp_path, TS2).read_bytes() == blob
    assert part.read_bytes() == blob[:1024]
