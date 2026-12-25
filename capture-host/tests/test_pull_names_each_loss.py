# tepna-capture — tests/test_pull_names_each_loss.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A pull that lost something says so, and one lost session does not cost the others.

Ring side (`pull_session`): a START with no reply, a session list that arrived cut, the exit code.
Polar side (`polar_psftp`): a retry after a file landed, a name that leaves the folder, the exit code.
Then the readers: the capture daemon, the evidence envelope and the monitor page.

Every ring session and every device file here is made up."""

import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

import pytest

import acq_evidence_polar
import capture
import oxy_inventory
import oxy_power
import oxyii
import polar_psftp as ps
import pull_session
import test_polar_psftp_client as PT
from test_autopull_drain_and_evidence import _drive
from test_capture_coverage_100 import _FakePsFtp, _offline_all
from test_capture_runners import _o2dev
from test_pull_session import FakeRing, _fin, _install, _run

MON = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "monitor.html")
RING = "AA:BB:CC:DD:E0:10"
A, B, C, D = "20260717010000", "20260718010000", "20260719010000", "20260720010000"  # `new` goes oldest first
REC = "/U/0/20260719/E/034500/"


def _blob(n):
    """A finalised file whose length and bytes are its own, so a size taken from a neighbour shows."""
    return _fin(bytes([1, 3, 0, 0, 0, 0, 0, 0, 4, 0]) + bytes([90 + n, 50, 0]) * (200 + 40 * n) + bytes(48))


class MuteRing(FakeRing):
    """A ring that does not answer the START of some sessions. A name in `late` answers one START after."""

    def __init__(self, blobs, mute=(), late=(), sizes=None, no_seek=()):
        super().__init__(list(blobs))
        self.blobs, self.mute, self.late, self.no_seek = blobs, set(mute), set(late), set(no_seek)
        self.sizes = sizes or {}
        self.held = []
        self.starts = []

    def _reply(self, op, payload):
        if op != oxyii.OP_FILE_START:
            return super()._reply(op, payload)
        ts, off = self.starts[-1]
        if ts in self.late:
            self.late.discard(ts)
            self.held.append(payload)
            return None
        if ts in self.mute or (ts in self.no_seek and off):
            return None
        for old in self.held:
            super()._reply(op, old)
        self.held = []
        return super()._reply(op, payload)

    async def write_gatt_char(self, char, frame, response=None):
        if frame[1] == oxyii.OP_FILE_START:
            ts = frame[7:21].decode()
            self.starts.append((ts, int.from_bytes(frame[23:27], "little")))
            self.blob = self.blobs[ts]
            self.declared = self.sizes.get(ts, len(self.blob))
        await super().write_gatt_char(char, frame, response=response)


@pytest.fixture(autouse=True)
def _short_wait(monkeypatch):
    real = pull_session._wait

    async def wait(q, op, timeout=20.0):
        return await real(q, op, timeout=0.03)

    monkeypatch.setattr(pull_session, "_wait", wait)


def _pull(monkeypatch, tmp_path, ring, which="new", resume=0):
    _install(monkeypatch, ring)
    report = {}
    got = _run(pull_session._pull_once(RING, str(tmp_path), which, resume, None, "0000", report=report))
    return {os.path.basename(p): open(p, "rb").read() for p in got}, report["incomplete"]


def _rows(tmp_path):
    found = [os.path.join(d, f) for d, _s, fs in os.walk(tmp_path) for f in fs if f.endswith(".jsonl")]
    return [json.loads(x) for p in found for x in open(p, encoding="utf-8") if x.strip()]


def _holds(files, ts, blob):
    return [v for k, v in files.items() if ts in k] == [blob]


# ── the ring: a START that gets no reply ────────────────────────────────────────────────────────────
def test_A_MUTE_SESSION_COSTS_ITSELF_AND_NOT_THE_SESSIONS_AFTER_IT(tmp_path, monkeypatch):
    blobs = {A: _blob(1), B: _blob(2), C: _blob(3)}
    files, lost = _pull(monkeypatch, tmp_path, MuteRing(blobs, mute=[B]))
    assert _holds(files, A, blobs[A]) and _holds(files, C, blobs[C]) and len(files) == 2
    assert lost == [f"session {B}: no reply to START"]
    last = [r for r in _rows(tmp_path) if B in json.dumps(r)][-1]
    assert last["state"] == oxy_inventory.FAILED and last["failure"] == "start_unanswered", last
    assert oxy_inventory.undrained(_rows(tmp_path), [A, B, C]) == [B], "the next drain asks for it again"


def test_TWO_MUTE_SESSIONS_IN_A_ROW_STOP_THE_PASS_and_the_rest_are_COUNTED(tmp_path, monkeypatch):
    """A dead link must not cost one full wait for each session on the flash."""
    blobs = {A: _blob(1), B: _blob(2), C: _blob(3), D: _blob(4)}
    ring = MuteRing(blobs, mute=[A, B])
    with pytest.raises(asyncio.TimeoutError, match=f"no reply to START for session.*{A}, {B}"):
        _pull(monkeypatch, tmp_path, ring)
    assert [ts for ts, _ in ring.starts] == [A, B], "no START for the two sessions after the stop"
    # The same stop AFTER a file landed returns that file, and the report counts the ones not tried.
    ring = MuteRing(blobs, mute=[B, C])
    files, lost = _pull(monkeypatch, tmp_path / "two", ring)
    assert _holds(files, A, blobs[A]) and len(files) == 1
    assert lost[-1] == "the pass stopped after two mute sessions, with 1 session(s) not tried"
    assert D not in [ts for ts, _ in ring.starts]


def test_A_REPLY_BETWEEN_TWO_MUTE_SESSIONS_KEEPS_THE_PASS_GOING(tmp_path, monkeypatch):
    """`in a row` is the condition. A size that is not plausible is a bad answer, and still an answer."""
    blobs = {A: _blob(1), B: _blob(2), C: _blob(3), D: _blob(4)}
    files, lost = _pull(monkeypatch, tmp_path, MuteRing(blobs, mute=[A, C]))
    assert _holds(files, B, blobs[B]) and _holds(files, D, blobs[D]) and len(lost) == 2
    files, lost = _pull(monkeypatch, tmp_path / "two", MuteRing(blobs, mute=[A, C], sizes={B: 0}))
    assert _holds(files, D, blobs[D]) and len(files) == 1
    assert [x.split(":")[1].strip() for x in lost] == [
        "no reply to START",
        "implausible size 0",
        "no reply to START",
    ]


def test_A_LATE_START_REPLY_DOES_NOT_GIVE_ITS_SIZE_TO_THE_NEXT_SESSION(tmp_path, monkeypatch):
    """The replies carry no session id. The late one said the length of A, so B was cut to that length, and
    two passes that read the same cut then agree and commit it."""
    blobs = {A: _blob(1), B: _blob(4), C: _blob(2)}
    files, lost = _pull(monkeypatch, tmp_path, MuteRing(blobs, late=[A]))
    assert _holds(files, B, blobs[B]) and _holds(files, C, blobs[C]) and len(files) == 2
    assert lost == [f"session {A}: no reply to START"]


def test_A_RESUME_WHOSE_SECOND_START_IS_MUTE_ALSO_COSTS_ONLY_ITSELF(tmp_path, monkeypatch):
    blobs = {A: _blob(1), B: _blob(2)}
    _pull(monkeypatch, tmp_path, MuteRing(blobs), which=A)
    done = [os.path.join(d, f) for d, _s, fs in os.walk(tmp_path) for f in fs if A in f and f.endswith(".dat")]
    fresh = tmp_path / "fresh"
    part = os.path.join(str(fresh), os.path.relpath(done[0], tmp_path)) + ".part"
    os.makedirs(os.path.dirname(part))
    with open(part, "wb") as fh:
        fh.write(blobs[A][:300])

    class Turns(MuteRing):
        """Answers the size question, then neither the seek nor the START from 0."""

        def _reply(self, op, payload):
            if op == oxyii.OP_FILE_START and self.starts[-1][0] == A and len(self.starts) > 1:
                return None
            return super()._reply(op, payload)

    ring = Turns(blobs)
    files, lost = _pull(monkeypatch, fresh, ring, resume=1)
    assert ring.starts[:3] == [(A, 0), (A, 300), (A, 0)], "the control: this pass did try to resume"
    assert _holds(files, B, blobs[B]) and len(files) == 1
    assert lost == [f"session {A}: no reply to START"]
    assert open(part, "rb").read() == blobs[A][:300], "the part that a later pass can resume stays"


def test_a_clean_pass_reports_NOTHING_and_a_ring_that_never_appears_reports_THAT(tmp_path, monkeypatch):
    blobs = {A: _blob(1), B: _blob(2)}
    files, lost = _pull(monkeypatch, tmp_path, MuteRing(blobs))
    assert len(files) == 2 and lost == []

    async def nobody(*_a, **_k):
        return None

    monkeypatch.setattr(pull_session.BleakScanner, "find_device_by_filter", nobody)
    report = {"incomplete": ["left by an earlier call"], "left": ["mute"]}
    assert _run(pull_session.pull(RING, str(tmp_path), wait=0, report=report)) == []
    assert report == {"incomplete": ["the ring never appeared"], "left": ["absent"]}


# ── the ring: a session list that arrived cut ───────────────────────────────────────────────────────
class CutListRing(MuteRing):
    def __init__(self, blobs, payload):
        super().__init__(blobs)
        self.payload = payload

    def _reply(self, op, payload):
        super()._reply(op, self.payload if op == oxyii.OP_FILE_LIST else payload)


@pytest.mark.parametrize(
    "payload, declared, read",
    [
        (b"\x03" + A.encode() + b"\0\0" + B.encode() + b"\0\0" + C.encode()[:9], 3, 2),
        (b"\x02" + A.encode()[:5], 2, 0),
        (b"", None, 0),
    ],
)
def test_A_CUT_SESSION_LIST_NAMES_BOTH_COUNTS(tmp_path, monkeypatch, capsys, payload, declared, read):
    files, lost = _pull(monkeypatch, tmp_path, CutListRing({A: _blob(1), B: _blob(2), C: _blob(3)}, payload))
    assert len(files) == read
    want = f"the session list is cut: the ring declared {declared}, and {read} could be read"
    assert lost == [want] and capsys.readouterr().out.count(want) == 1


def test_a_list_that_declares_ZERO_sessions_is_whole(tmp_path, monkeypatch):
    assert _pull(monkeypatch, tmp_path, CutListRing({}, b"\x00")) == ({}, [])


# ── the kind of each loss (board #23525): does a later pass still find that data on the ring? ─────────
def _left(monkeypatch, out, ring, **kw):
    """`(kinds that leave data, texts)` of one pass."""
    os.makedirs(out, exist_ok=True)
    _install(monkeypatch, ring)
    report = {}
    _run(pull_session._pull_once(RING, str(out), kw.get("which", "new"), kw.get("resume", 0), None, "0", report=report))
    return report["left"], report["incomplete"]


def test_A_LOSS_THAT_THE_NEXT_PASS_CAN_BRING_IS_LEFT_ON_THE_RING(tmp_path, monkeypatch):
    blobs = {A: _blob(1), B: _blob(2), C: _blob(3), D: _blob(4)}
    left, _ = _left(monkeypatch, tmp_path / "1", MuteRing(blobs))
    assert left == [], "a clean pass leaves nothing"
    left, _ = _left(monkeypatch, tmp_path / "2", MuteRing(blobs, mute=[B, C]))
    assert left == ["mute", "mute", "untried"]
    left, lost = _left(monkeypatch, tmp_path / "3", MuteRing(blobs, sizes={B: len(blobs[B]) + 10}))
    assert left == ["short"] and f"{len(blobs[B])} of {len(blobs[B]) + 10} bytes" in lost[0]


def test_A_MUTE_SEEK_IS_FOLLOWED_BY_ONE_START_FROM_0(tmp_path, monkeypatch):
    """The size is known by then, so a late reply can only be to the seek of this same session."""
    blobs = {A: _blob(1)}
    (tmp_path / f"Wellue_O2Ring-S_{A}_STORED.dat.part").write_bytes(blobs[A][:300])
    ring = MuteRing(blobs, no_seek=[A])
    files, lost = _pull(monkeypatch, tmp_path, ring, resume=1)
    assert ring.starts == [(A, 0), (A, 300), (A, 0)]
    assert _holds(files, A, blobs[A]) and lost == []


class ShortStartRing(MuteRing):
    """A ring that cuts the reply to some STARTs to 2 bytes. `short` holds (session, is it a seek)."""

    def __init__(self, blobs, short=(), **kw):
        super().__init__(blobs, **kw)
        self.short = set(short)

    def _reply(self, op, payload):
        if op == oxyii.OP_FILE_START and (self.starts[-1][0], self.starts[-1][1] > 0) in self.short:
            payload = payload[:2]
        super()._reply(op, payload)


@pytest.mark.parametrize("seek, which", [(False, "START"), (True, "resume START")])
def test_A_START_REPLY_WITH_NO_SIZE_IS_A_LOSS_AND_NOT_A_MUTE_SESSION(tmp_path, monkeypatch, seek, which):
    """The ring still holds that session, so the pass names it and withholds the stamp of a whole pull.

    The reply is still an answer. The mute session before it and the one after it are not two in a row,
    so the pass goes on to the last session."""
    blobs = {A: _blob(1), B: _blob(2), C: _blob(3), D: _blob(4)}
    if seek:
        (tmp_path / f"Wellue_O2Ring-S_{B}_STORED.dat.part").write_bytes(blobs[B][:512])
    ring = ShortStartRing(blobs, short=[(B, seek)], mute=[A, C])
    left, lost = _left(monkeypatch, tmp_path, ring, resume=1)
    assert left == ["mute", "no-size", "mute"]
    assert lost[1] == f"session {B}: the {which} reply held no size"
    assert [r["session"] for r in _rows(tmp_path) if r["state"] == "COMMITTED"] == [D]


def test_A_RESUMED_FILE_THAT_WAS_REFUSED_IS_LEFT_ON_THE_RING(tmp_path, monkeypatch):
    part = tmp_path / f"Wellue_O2Ring-S_{A}_STORED.dat.part"
    part.write_bytes(b"\xff" * 512)
    left, lost = _left(monkeypatch, tmp_path, MuteRing({A: _blob(4)}), resume=1)
    assert left == ["short"] and "the resumed file was refused" in lost[0] and len(lost) == 1


def test_A_LOSS_THAT_REPEATS_ON_EACH_PASS_IS_NAMED_AND_NOT_LEFT(tmp_path, monkeypatch):
    """If one of these withheld the stamp of the last pull, the box would send a false alert each day."""
    blobs = {A: _blob(1), B: _blob(2)}
    left, lost = _left(monkeypatch, tmp_path / "1", MuteRing(blobs, sizes={A: 0}))
    assert left == [] and "implausible size 0" in lost[0]
    payload = b"\x03" + A.encode() + b"\0\0" + B.encode() + b"\0\0"
    left, lost = _left(monkeypatch, tmp_path / "2", CutListRing(blobs, payload))
    assert left == [] and "the session list is cut" in lost[0]
    for n, bad in enumerate(("../../x", "notastamp")):
        left, lost = _left(monkeypatch, tmp_path / f"id{n}", MuteRing(blobs), which=bad)
        assert left == [] and lost == [f"session id {bad!r} was refused"]
    headless = {A: _blob(1)[:-48] + bytes(48)}
    left, lost = _left(monkeypatch, tmp_path / "3", MuteRing(headless))
    assert left == [] and "no trailer" in lost[0]
    out = tmp_path / "4"
    _left(monkeypatch, out, MuteRing(blobs))
    done = [os.path.join(d, f) for d, _s, fs in os.walk(out) for f in fs if A in f and f.endswith(".dat")]
    with open(done[0], "ab") as fh:
        fh.write(b"drift")
    left, lost = _left(monkeypatch, out, MuteRing(blobs), which="all")
    assert left == [] and "its file changed after it was verified" in lost[0]


# ── the exit code of the ring CLI ───────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("lost", ([], ["session x: no reply to START"]))
def test_THE_RING_CLI_EXITS_1_ONLY_WHEN_THE_PASS_LOST_SOMETHING(tmp_path, monkeypatch, capsys, lost):
    async def pull(*_a, report=None, **_k):
        report["incomplete"].extend(lost)
        return ["landed.dat"]

    monkeypatch.setattr(pull_session, "pull", pull)
    monkeypatch.setattr(sys, "argv", ["pull_session.py", "--address", RING, "--out", str(tmp_path)])
    if not lost:
        assert pull_session.main() is None
        assert "INCOMPLETE" not in capsys.readouterr().out
        return
    with pytest.raises(SystemExit) as exc:
        pull_session.main()
    out = capsys.readouterr().out
    assert exc.value.code == 1 and "do not erase the ring" in out and lost[0] in out


# ── what the operator reads, and the row that the ledger keeps ──────────────────────────────────────
def _said(monkeypatch):
    """Each `print` of the module with its arguments. A line with no `flush` stays in a pipe until the end."""
    calls = []
    monkeypatch.setattr(pull_session, "print", lambda *a, **k: calls.append((a, k)), raising=False)
    return calls


def _line(text):
    return ((text,), {"flush": True})


def _paced(monkeypatch, tmp_path, ring, which="new", resume=0):
    """One pass, with each pause that it asked for."""
    _install(monkeypatch, ring)
    pauses, report = [], {}

    async def sleep(s):
        pauses.append(s)

    monkeypatch.setattr(pull_session.asyncio, "sleep", sleep)
    got = _run(pull_session._pull_once(RING, str(tmp_path), which, resume, None, "0000", report=report))
    return got, report["incomplete"], pauses


def test_A_MUTE_SESSION_IS_SAID_AT_ONCE_AND_ITS_ROW_IS_WHOLE(tmp_path, monkeypatch):
    said = _said(monkeypatch)
    blobs = {A: _blob(1), B: _blob(2)}
    _, _, pauses = _paced(monkeypatch, tmp_path, MuteRing(blobs, mute=[B]))
    assert _line(f"  ⚠ {B}: the ring gave no reply to START — skipping this session.") in said
    row = [r for r in _rows(tmp_path) if r["state"] == oxy_inventory.FAILED][-1]
    want = {"session": B, "reason": "no reply to START", "failure": "start_unanswered"}
    assert {k: row[k] for k in want} == want, row
    good = [r for r in _rows(tmp_path) if r["session"] == A][-1]
    assert row["device_id"] == good["device_id"] and row["device_id"], "the two rows are of one ring"
    assert row["path"] == str(tmp_path / f"Wellue_O2Ring-S_{B}_STORED.dat.part")
    assert [p for p in pauses if p != 0.5] == [0.3, 0.3], "one pause between two tries; 0.5 s is the link setup"


def test_THE_ROW_OF_A_MUTE_RESUME_NAMES_ITS_PART(tmp_path, monkeypatch):
    """The two callers of `_mute` each hand over the part. This is the caller after the seek."""
    blobs = {A: _blob(1), B: _blob(2)}
    part = tmp_path / f"Wellue_O2Ring-S_{A}_STORED.dat.part"
    part.write_bytes(blobs[A][:300])

    class Turns(MuteRing):
        def _reply(self, op, payload):
            if op == oxyii.OP_FILE_START and self.starts[-1][0] == A and len(self.starts) > 1:
                return None
            return super()._reply(op, payload)

    _, lost, _ = _paced(monkeypatch, tmp_path, Turns(blobs), resume=1)
    assert lost == [f"session {A}: no reply to START"]
    row = [r for r in _rows(tmp_path) if r["state"] == oxy_inventory.FAILED][-1]
    assert row["session"] == A and row["path"] == str(part)


def test_EACH_START_THAT_NO_REPLY_ANSWERED_IS_ASKED_ONE_MORE_TIME(tmp_path, monkeypatch):
    """The count adds up over the connection. One mute session costs one more START, and two cost two."""
    blobs = {A: _blob(1), B: _blob(2), C: _blob(3), D: _blob(4)}
    ring = MuteRing(blobs, mute=[A, C])
    files, _ = _pull(monkeypatch, tmp_path, ring)
    assert [ts for ts, _ in ring.starts] == [A] + [B] * 2 + [C] + [D] * 3 and len(files) == 2


def test_EACH_SESSION_AFTER_THE_STOP_IS_COUNTED_AND_SAID(tmp_path, monkeypatch):
    said = _said(monkeypatch)
    e, f = "20260721010000", "20260722010000"
    blobs = {ts: _blob(n) for n, ts in enumerate((A, B, C, D, e, f), 1)}
    _, lost = _pull(monkeypatch, tmp_path, MuteRing(blobs, mute=[B, C]))
    assert lost[-1] == "the pass stopped after two mute sessions, with 3 session(s) not tried"
    assert _line("  ⚠ two sessions in a row gave no reply — 3 session(s) not tried.") in said


def test_A_CUT_LIST_IS_SAID_AT_ONCE(tmp_path, monkeypatch):
    said = _said(monkeypatch)
    _pull(monkeypatch, tmp_path, CutListRing({A: _blob(1)}, b"\x02" + A.encode()[:5]))
    assert _line("  ⚠ the session list is cut: the ring declared 2, and 0 could be read") in said


def test_AN_ID_THAT_LEAVES_THE_FOLDER_IS_NAMED(tmp_path, monkeypatch):
    said = _said(monkeypatch)
    bad = "/../../x"
    _, lost = _pull(monkeypatch, tmp_path, MuteRing({A: _blob(1)}), which=bad)
    assert lost == [f"session id {bad!r} was refused"]
    assert any("escapes the output dir" in a[0] for a, _k in said), "the control: this is the first of the two guards"


def test_A_RING_THAT_DOES_NOT_APPEAR_IS_SCANNED_FOR_UNTIL_THE_DEADLINE(tmp_path, monkeypatch):
    """Each pause moves the made-up clock. At exactly the deadline the call stops."""
    said, pauses = _said(monkeypatch), []

    class Loop:
        now = 100.0

        def time(self):
            return self.now

    loop = Loop()

    async def nobody(*_a, **_k):
        raise pull_session.BleakDeviceNotFoundError(RING)

    async def sleep(s):
        pauses.append(s)
        loop.now += s

    monkeypatch.setattr(pull_session, "_pull_once", nobody)
    monkeypatch.setattr(pull_session.asyncio, "get_running_loop", lambda: loop)
    monkeypatch.setattr(pull_session.asyncio, "sleep", sleep)
    report = {}
    call = pull_session.pull(RING, str(tmp_path), wait=4, report=report)
    with pytest.raises(StopIteration) as done:  # driven by hand, because the loop above is not a real one
        call.send(None)
    assert done.value.value == [] and report["left"] == ["absent"]
    assert pauses == [2, 2]
    again = _line("ring not seen; scanning again … wear it (finger-in) with the phone app closed.")
    end = _line("ring never appeared — wake it (USB charger / press button / re-wear) and rerun.")
    assert said == [again, again, end]


def _cli(monkeypatch, *args):
    monkeypatch.setattr(sys, "argv", ["pull_session.py", "--address", RING, "--out", "unused", *args])
    return pull_session.main()


def test_THE_RING_CLI_SAYS_EACH_LOSS_AT_ONCE(monkeypatch):
    async def pull(*_a, report=None, **_k):
        report["incomplete"].extend(["session x: one", "session y: two"])

    monkeypatch.setattr(pull_session, "pull", pull)
    said = _said(monkeypatch)
    with pytest.raises(SystemExit):
        _cli(monkeypatch)
    head = _line("INCOMPLETE — do not erase the ring on this run:")
    assert said == [head, _line("  · session x: one"), _line("  · session y: two")]


def test_THE_REFUSED_FAMILY_SAYS_SO_AT_ONCE_AND_SHOWS_ITS_FRAME(monkeypatch):
    said = _said(monkeypatch)
    with pytest.raises(SystemExit) as exc:
        _cli(monkeypatch, "--family", "ppg", "--list")
    assert exc.value.code == 0 and len(said) == 2
    assert said[0][0][0].startswith("--family ppg: ") and said[0][1] == {"flush": True}
    assert said[1] == _line(f"  would send: {oxyii.ppg_file_list_frame().hex()}")


def test_THE_RING_CLI_KNOWS_TWO_FAMILIES_AND_TAKES_THE_PROBED_ONE(monkeypatch, capsys):
    seen = []
    real = pull_session.argparse.ArgumentParser.parse_args

    def parse(self, *a, **k):
        seen.append(real(self, *a, **k))
        return seen[-1]

    async def pull(*_a, **_k):
        return []

    monkeypatch.setattr(pull_session, "pull", pull)
    monkeypatch.setattr(pull_session.argparse.ArgumentParser, "parse_args", parse)
    _cli(monkeypatch)
    assert seen[0].family == "oxy" and seen[0].which == "latest"
    with pytest.raises(SystemExit) as exc:
        _cli(monkeypatch, "--family", "other")
    assert exc.value.code == 2 and "invalid choice: 'other'" in capsys.readouterr().err


def test_THE_HELP_OF_THE_RING_CLI_SAYS_WHAT_EACH_FLAG_DOES(monkeypatch, capsys):
    monkeypatch.setenv("COLUMNS", "400")
    with pytest.raises(SystemExit) as exc:
        _cli(monkeypatch, "--help")
    text = " ".join(capsys.readouterr().out.split())
    assert exc.value.code == 0
    for part in (
        "latest | all | new | <YYYYMMDDhhmmss>",
        "which stored-file COMMAND FAMILY to speak: oxy (0xF1-0xF4, the default and the only probed one)",
        "list the store and exit — the dry path, sends no START/DATA frames",
        "BlueZ adapter e.g. hci1 (omit = default)",
        "seconds to keep retrying if the ring is asleep",
        "OWNER-AUTHORISED FIRST CONTACT: send cmd 0x06 LIST to the raw-PPG family and print the raw reply.",
    ):
        assert part in text, part


# ── Polar: a retry after a file landed ──────────────────────────────────────────────────────────────
def _polar(monkeypatch, files):
    c = PT.FakeClient()
    c.dirs = {REC: [(n, len(b)) for n, b in files.items()]}
    c.files = {REC + n: b for n, b in files.items()}
    PT._install(monkeypatch, c)
    monkeypatch.setattr(ps, "_PULL_RETRY_BACKOFF_S", 0)
    return c


def test_A_RETRY_KEEPS_THE_FILE_THAT_THE_FIRST_ATTEMPT_LANDED(tmp_path, monkeypatch):
    """The second attempt found the file on disk and called it an old one: absent from `new_files`, with no
    digest, though this call transferred it."""
    files = {"ACC.REC": b"a" * 90, "HR.REC": b"h" * 70}
    c = _polar(monkeypatch, files)
    real, n = ps.PolarPsFtp.get, {"HR": 0}

    async def get(self, path, *a, **k):
        if path.endswith("HR.REC"):
            n["HR"] += 1
            if n["HR"] == 1:
                raise RuntimeError("the link dropped")
        return await real(self, path, *a, **k)

    monkeypatch.setattr(ps.PolarPsFtp, "get", get)
    m = _run(ps.pull_recording("AA:BB", REC, str(tmp_path)))
    assert n["HR"] == 2, "the control: the first attempt did fail"
    assert sorted(m["new_files"]) == ["ACC.REC", "HR.REC"] and m["ok"] is True
    for row in m["files"]:
        assert row["sha256"] == hashlib.sha256(files[row["name"]]).hexdigest() and not row.get("skipped"), row
    assert c.requested.count(REC + "ACC.REC") == 1, "the retry does not transfer it again"
    # A SECOND CALL did not transfer it, and says so.
    m = _run(ps.pull_recording("AA:BB", REC, str(tmp_path)))
    assert m["new_files"] == [] and all(r["skipped"] is True and r["sha256"] is None for r in m["files"])


# ── Polar: a name that leaves the folder ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name", ("../../OUT.REC", "../OUT.REC", "/OUT.REC", "X/../../OUT.REC"))
def test_A_NAME_THAT_LEAVES_THE_FOLDER_IS_REFUSED_AND_THE_REST_IS_PULLED(tmp_path, monkeypatch, caplog, name):
    c = _polar(monkeypatch, {name: b"x" * 40, "HR.REC": b"h" * 70})
    out = tmp_path / "a" / "b" / "c"
    with caplog.at_level("WARNING"):
        m = _run(ps.pull_recording("AA:BB", REC, str(out)))
    want = f"PS-FTP {REC}: the name {name!r} goes outside the output folder — not pulled"
    assert [r.getMessage() for r in caplog.records if "outside" in r.getMessage()] == [want]
    assert m["refused"] == [name] and m["ok"] is False and m["new_files"] == ["HR.REC"]
    assert REC + name not in c.requested, "nothing reads a file that has no place to go"
    outside = [f for d, _s, fs in os.walk(tmp_path) for f in fs if not d.startswith(str(out))]
    assert outside == [], outside


def test_a_name_with_dots_that_stays_in_the_folder_is_an_ordinary_name():
    assert [ps.leaves_the_folder(x) for x in ("HR..REC", "..HR.REC", "A/B.REC", "a/...")] == [False] * 4
    assert [ps.leaves_the_folder(x) for x in ("..", "a/..", "../a", "/a")] == [True] * 4


# ── the exit code of the Polar CLI ──────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("bad", (False, True))
def test_THE_POLAR_CLI_EXITS_1_ONLY_WHEN_A_RECORDING_IS_NOT_WHOLE(tmp_path, monkeypatch, capsys, bad):
    files = {"HR.REC": b"h" * 70}
    if bad:
        files["../OUT.REC"] = b"x" * 40
    _polar(monkeypatch, files)
    argv = ["polar_psftp.py", "--address", "AA:BB", "pull", "--session", REC, "--out", str(tmp_path)]
    monkeypatch.setattr(sys, "argv", argv)
    if not bad:
        assert ps.main() is None
        assert "INCOMPLETE" not in capsys.readouterr().out
        return
    with pytest.raises(SystemExit) as exc:
        ps.main()
    out = capsys.readouterr().out
    assert exc.value.code == 1 and "REFUSED" in out and "../OUT.REC" in out and "do not wipe the device" in out


def test_THE_POLAR_CLI_NAMES_THE_FOLDER_AFTER_THE_WHOLE_SESSION_PATH(tmp_path, monkeypatch):
    """Only the slashes at the two ends go. A letter at an end is a part of the name."""
    asked = []

    async def pull(_address, session, out, _adapter):
        asked.append((session, out))
        return {"files": [], "total_bytes": 0, "ok": True, "refused": [], "unenumerated": 0}

    monkeypatch.setattr(ps, "pull_recording", pull)
    argv = ["polar_psftp.py", "--address", "AA:BB", "pull", "--session", "/X0/E/1X/", "--out", str(tmp_path)]
    monkeypatch.setattr(sys, "argv", argv)
    ps.main()
    assert asked == [("/X0/E/1X/", str(tmp_path / "X0_E_1X"))]


# ── the readers ─────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("lost", ([], ["session a: x", "session b: y", "session c: z", "session d: w"]))
def test_THE_DAEMON_PUBLISHES_WHAT_THE_RING_PULL_LOST(tmp_path, monkeypatch, caplog, lost):
    capture._OXYII_PAUSE.clear()

    async def pull(_address, _out, report=None, **_kw):
        report["incomplete"] = list(lost)
        return []

    monkeypatch.setattr(pull_session, "pull", pull)
    capture.STATUS["devices"]["Ring"] = {"connected": False}
    try:
        with caplog.at_level("WARNING"):
            r = _run(capture.pull_oxyii_session(_o2dev(name="Ring"), str(tmp_path)))
    finally:
        capture.STATUS["devices"].pop("Ring", None)
    assert r["ok"] is True and r["incomplete"] == lost
    said = [x.getMessage() for x in caplog.records if "was not complete" in x.getMessage()]
    assert len(said) == bool(lost)
    if lost:
        assert "4 fault(s)" in said[0] and "session c: z" in said[0] and "session d" not in said[0]


def test_THE_DAEMON_ADDS_UP_THE_REFUSED_POLAR_NAMES(tmp_path, monkeypatch, caplog):
    fake = _FakePsFtp([{"path": REC, "date": "20260719", "time": "034500"}], files={REC: ["HR.REC"]})
    fake._refused = {REC: ["../OUT.REC"]}
    with caplog.at_level("WARNING"):
        r = _offline_all(tmp_path, monkeypatch, fake)
    assert r["refused"] == ["../OUT.REC"] and r["ok"] is False and r["pulled"] == 1
    assert "1 offline file name(s) go outside the output folder" in caplog.text


def test_AN_ENVELOPE_OVER_A_REFUSED_NAME_IS_PARTIAL():
    def pull(**kw):
        manifest = {"session": REC, "files": [], "new_files": [], "short": [], "unenumerated": 0, "total_bytes": 0}
        manifest.update(kw)
        meta = {"kind": "exercise", "date": "20260719", "time": "034500", "start_local": "2026-07-19T03:45:00"}
        return acq_evidence_polar.assemble_pull(manifest, device_id="H10-01", session_meta=meta).to_dict()

    assert pull(refused=["../OUT.REC"], ok=False)["completeness"] == "PARTIAL"
    assert pull(refused=[], ok=True)["completeness"] == "UNKNOWN", "the control: an empty folder tells nothing"


def _button(name, call, answer):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    src = open(MON, encoding="utf-8").read()
    m = re.search(r"^async function " + name + r"\(.*?\n\}$", src, re.M | re.S)
    assert m, f"{name}() is gone or reshaped in monitor.html — this test is stale, fix it"
    prog = (
        "const esc=s=>String(s); const setTimeout=()=>{}; const btn={textContent:'pull',disabled:false};\n"
        f"const api=async()=>({json.dumps(answer)});\n{m.group(0)}\n"
        f"(async()=>{{ await {call}; console.log(JSON.stringify(btn.textContent)); }})();"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_THE_RING_BUTTON_NAMES_THE_LOSS_BEFORE_THE_FILES():
    answer = {"ok": True, "new_files": ["a.dat"], "sessions": [], "incomplete": ["session b: no reply to START", "x"]}
    text = _button("pullStored", "pullStored(btn)", answer)
    assert text == "⚠ 1 file(s), not complete — session b: no reply to START · +1 more"
    assert _button("pullStored", "pullStored(btn)", {**answer, "incomplete": []}).startswith("✓ a.dat")


def test_THE_POLAR_BUTTON_NAMES_WHAT_IS_NOT_WHOLE():
    manifest = {"files": [], "short": ["HR.REC"], "refused": ["../OUT.REC"], "unenumerated": 2, "total_bytes": 0}
    text = _button("doPull", "doPull('a','s',btn)", {"ok": False, "manifest": manifest})
    assert text == "⚠ not complete — 1 short · 1 refused · 2 folder(s) not listed"
    assert _button("doPull", "doPull('a','s',btn)", {"ok": False, "error": "busy"}) == "failed: busy"


# ── what the daemon does with data that a pass left behind ──────────────────────────────────────────
@pytest.mark.parametrize(
    "left, ok, synced, strikes",
    [
        ([], True, True, 0),
        (["mute"], True, False, 0),
        (["short", "untried"], True, False, 0),
        (["absent"], False, False, 1),
    ],
)
def test_THE_POWER_LEDGER_SYNCS_ONLY_A_RING_WITH_NO_DATA_LEFT(tmp_path, monkeypatch, left, ok, synced, strikes):
    """A ring that never appeared was booked as a success, so no event trigger tried it again."""

    async def pull(_address, _out, report=None, **_kw):
        report["left"] = list(left)
        return []

    monkeypatch.setattr(pull_session, "pull", pull)
    capture._OXYII_PAUSE.clear()
    capture._POWER.pop("LeftRing", None)
    capture.STATUS["devices"]["LeftRing"] = {"connected": False}
    try:
        r = _run(capture.pull_oxyii_session(_o2dev(name="LeftRing"), str(tmp_path), trigger="charger"))
        pw = capture._POWER["LeftRing"]
    finally:
        capture.STATUS["devices"].pop("LeftRing", None)
        capture._POWER.pop("LeftRing", None)
    last = pw.attempts[-1]
    assert r["data_left"] is bool(left)
    assert (last.ok, pw.cache.synced_this_idle, pw.cache.retry_count) == (ok, synced, strikes)
    assert last.failure is (None if ok else oxy_power.FailureClass.DEVICE_UNAVAILABLE)
    assert pw.harvest_request(link_state=None, worn=False).allowed is not synced


@pytest.mark.parametrize(
    "primary, sweep, stamped",
    [
        ({"new_files": ["a"]}, {"new_files": []}, True),
        ({"new_files": ["a"], "data_left": False, "incomplete": ["cut list"]}, {"incomplete": ["cut list"]}, True),
        ({"new_files": [], "data_left": True}, {"new_files": [], "data_left": True}, False),
        ({"new_files": [], "data_left": True}, {"new_files": ["a"], "data_left": False}, True),
        ({"new_files": [], "data_left": True}, None, False),
        ({"new_files": [], "data_left": True}, "no dict", False),
        ({"new_files": ["a"]}, "no dict", True),
        ({"new_files": ["a"]}, {"new_files": [], "data_left": True}, True),
        (None, {"new_files": []}, True),
    ],
)
def test_THE_LAST_PULL_STAMP_MOVES_ONLY_WHEN_NO_DATA_WAS_LEFT(monkeypatch, primary, sweep, stamped):
    """`powered_off_after_pull` reads the stamp, and a stamp over data left on the ring mutes the alert."""

    async def pull(dev, root, which="latest", resume=False, trigger="manual"):
        if which == "new":
            if sweep is None:
                raise RuntimeError("the ring went away")
            return sweep
        return primary

    monkeypatch.setattr(capture, "_LAST_PULL_OK", {})
    assert _drive(monkeypatch, pull).get("trigger") == "presence", "the control: the poller did pull"
    assert ("Ring" in capture._LAST_PULL_OK) is stamped


@pytest.mark.parametrize(
    "fault, left",
    [
        ({}, False),
        ({"_refused": {REC: ["../OUT.REC"]}}, False),
        ({"_short": {REC: ["ACC.REC: declared 10, got 4 bytes"]}}, True),
        ({"_no_manifest": (REC,)}, True),
        ({"_unenumerated": {REC: 1}}, True),
        ({"_listing": {"unlisted": 1}}, True),
    ],
)
def test_A_POLAR_PASS_SAYS_WHETHER_IT_LEFT_DATA(tmp_path, monkeypatch, fault, left):
    fake = _FakePsFtp([{"path": REC, "date": "20260719", "time": "034500"}], files={REC: ["HR.REC"]})
    for k, v in fault.items():
        setattr(fake, k, v)
    r = _offline_all(tmp_path, monkeypatch, fake)
    assert r["data_left"] is left and r["ok"] is (not fault)
