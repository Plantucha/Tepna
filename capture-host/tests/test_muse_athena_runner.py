# tepna-capture — tests/test_muse_athena_runner.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The native Muse S Athena recorder (capture.run_muse_athena), driven WITHOUT BLE hardware. The link is a
# fake client injected through `_connect`; every packet is SYNTHETIC, built here, never captured.

import asyncio
import contextlib
import glob
import os

import pytest

import capture
import muse_athena as M
import writers
from tests._srcscan import module_source

ADDR = "AA:BB:CC:DD:EE:01"


@pytest.fixture(autouse=True)
def _clean():
    capture._STOP = asyncio.Event()
    capture._CONNECT_LOCK = asyncio.Lock()
    capture._RECOVER = asyncio.Event()
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}
    capture._LAST_DATA.clear()
    yield
    capture._STOP.set()
    capture._STOP.clear()
    capture._RECOVER.clear()


def _dev(**kw):
    d = {"name": "Muse", "vendor": "Muse", "model": "S-Athena", "device_id": "TEST0001", "address": ADDR}
    d.update(kw)
    return d


def _rec(tag, index, tick, n):
    return bytes([tag, index]) + tick.to_bytes(3, "little") + bytes(n)


def _pkt(counter, *records):
    body = b"".join(records)
    return bytes([M.HEADER_LEN + len(body), counter]) + bytes(7) + body


def _eeg(counter, tick):
    return _pkt(counter, _rec(M.TAG_EEG, 0, tick, 28), _rec(M.TAG_EEG, 1, tick + 78125, 28))


def _optics4(counter, tick):
    return _pkt(counter, _rec(M.TAG_34, 0, tick, 30))


def _motion(counter, tick, index=0, samples=None):
    """One 0x47 record: three samples of six int16 LE, sample after sample (brief §2.6).

    `index` is the record's PER-TAG counter, which the motion sidecar steps on — not the packet
    counter the raw-frame sidecar steps on."""
    if samples is None:
        samples = [(16384, 0, 0, 1, 2, 3)] * M.MOTION_SAMPLES  # 16 384 counts per g: one g at rest
    data = b"".join(int(v).to_bytes(2, "little", signed=True) for sample in samples for v in sample)
    return _pkt(counter, bytes([M.TAG_MOTION, index]) + tick.to_bytes(3, "little") + data)


def _battery(counter, pct256):
    return _pkt(
        counter,
        bytes([M.TAG_BATTERY, 0, 1, 0, 0])
        + pct256.to_bytes(2, "little")
        + bytes(12)
        + (38579).to_bytes(2, "little")
        + bytes(4),
    )


def _frag(text):
    return bytes([len(text)]) + text.encode()


class FakeMuse:
    def __init__(self):
        self.cbs = {}
        self.writes = []
        self.connected = True
        self.fail_write_after = None  # raise on the nth control write

    @property
    def is_connected(self):
        return self.connected

    async def start_notify(self, ch, cb):
        self.cbs[ch] = cb

    async def write_gatt_char(self, ch, data, response=False):
        assert ch == M.CONTROL_CHAR and response is False
        if self.fail_write_after is not None and len(self.writes) >= self.fail_write_after:
            raise OSError("gone")
        self.writes.append(bytes(data))


def _inject(monkeypatch, client):
    @contextlib.asynccontextmanager
    async def ctx(_addr, *a, **k):
        yield client

    monkeypatch.setattr(capture, "_connect", ctx)


def _sleeps(monkeypatch, on_sleep):
    """Patch capture's asyncio.sleep: each call runs `on_sleep(n, secs)` (n counts from 1)."""
    calls = {"n": 0, "secs": []}

    async def fake_sleep(secs):
        calls["n"] += 1
        calls["secs"].append(secs)
        on_sleep(calls["n"], secs)

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    return calls


def _files(tmp_path, pattern):
    return sorted(glob.glob(os.path.join(str(tmp_path), "captures", "*", pattern)))


def test_a_session_subscribes_starts_the_preset_records_raw_frames_and_stops(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))

    def on_sleep(n, _secs):
        if n == n_start:  # the start sequence is written: frames flow
            data = c.cbs[M.DATA_CHAR]
            data(M.DATA_CHAR, bytearray(_eeg(1, 1000)))
            data(M.DATA_CHAR, bytearray(_eeg(4, 160000)))  # counters 2 and 3 never arrived
            data(M.DATA_CHAR, bytearray(_battery(5, 0x4880)))
            data(M.DATA_CHAR, bytearray(b"\x03\x06\x00"))  # a frame that does not tokenise is still kept
            ctrl = c.cbs[M.CONTROL_CHAR]
            ctrl(M.CONTROL_CHAR, _frag('{"fw":"1.2.3",'))
            ctrl(M.CONTROL_CHAR, _frag('"ps":4165}'))
            ctrl(M.CONTROL_CHAR, _frag('{"rc":0}{oops}'))
        if n == n_start + 1:  # one hold tick
            capture._STOP.set()

    calls = _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    assert set(c.cbs) == set(M.NOTIFY_CHARS)
    sent = [M.command(x) for x in M.start_sequence("p1045") + M.STOP_SEQUENCE]
    assert c.writes == sent
    assert calls["secs"][:n_start] == [0.6, 0.6, 1.5] + [0.6] * (n_start - 3)
    st = capture.STATUS["devices"]["Muse"]
    assert (st["battery"], st["battery_mv"]) == (72, 3014)
    assert (st["battery"], st["fw"], st["preset_active"], st["preset"]) == (72, "1.2.3", 4165, "p1045")
    assert "Muse" in capture._LAST_DATA

    (raw,) = _files(tmp_path, "Muse_S-Athena_TEST0001_*_RAW.txt")
    rows = [ln.split(";") for ln in open(raw).read().splitlines()[1:]]
    assert [r[2] for r in rows] == ["1", "4", "5", ""]
    assert rows[0][1] == str(1000 * 100) and rows[3][1] == ""
    assert rows[0][4] == _eeg(1, 1000).hex()
    gaps = [ln for ln in open(raw[:-4] + "RUNS.txt").read().splitlines() if ";counter-gap;" in ln]
    assert [g.split(";")[2:5] for g in gaps] == [["1", "4", "2"]]
    (arr,) = _files(tmp_path, "Muse_S-Athena_TEST0001_*_PMDARRIVAL.csv")
    arows = [ln.split(";") for ln in open(arr).read().splitlines()[1:]]
    assert [(a[2], a[3], a[4], a[5]) for a in arows[:1]] == [("MUSE_FRAME", "100000", str((1000 + 78125) * 100), "2")]
    # A REFUSED FRAME HAS NO SAMPLE COUNT. This assertion used to pin "0", which claimed the undecodable
    # frame carried no samples; blank is the absence the two ns columns already use, and the refusal is
    # counted in STATUS so a night the decoder refused says so.
    assert arows[3][3:6] == ["", "", ""], arows[3]
    assert (st["frames_refused"], sum(st["refused_reasons"].values())) == (1, 1), st.get("refused_reasons")


def test_the_motion_file_keeps_the_length_of_a_silence_with_lost_packets(tmp_path, monkeypatch):
    """The motion file holds no packet header, so its device column is the only length a reader has.
    One second of packets is lost. The folded tick alone reads that second as -0.074 s."""
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))

    def pkt(counter, index, ns):
        tick = ns % (1 << 28) // 100
        body = _rec(M.TAG_EEG, index, tick, 28) + _motion(0, tick, index=index)[M.HEADER_LEN :]
        head = b"\0" + (ns >> 28).to_bytes(5, "little") + b"\0"
        return bytes([M.HEADER_LEN + len(body), counter]) + head + body

    t0 = (6_600_000_000 << 28) + 100_000_000

    def on_sleep(n, _secs):
        if n == n_start:
            data = c.cbs[M.DATA_CHAR]
            data(M.DATA_CHAR, bytearray(pkt(1, 0, t0)))
            data(M.DATA_CHAR, bytearray(pkt(60, 128, t0 + 1_000_000_000)))
        if n == n_start + 1:
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    (mot,) = _files(tmp_path, "*_MOTION.txt")
    ns = [int(ln.split(";")[1]) for ln in open(mot).read().splitlines()[1:]]
    assert len(ns) == 2 * M.MOTION_SAMPLES
    assert abs(ns[-1] - ns[0] - 1_000_000_000) < 100


def test_a_silent_data_channel_behind_a_live_link_is_a_stall_and_the_header_only_file_goes(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    clock = {"t": 1000.0}
    monkeypatch.setattr(capture._time, "monotonic", lambda: clock["t"])
    retries = []

    async def fake_retry(name, delay, why, attempt):
        retries.append((why, delay))
        capture._STOP.set()

    monkeypatch.setattr(capture, "_retry_sleep", fake_retry)

    def on_sleep(n, secs):
        if secs == 1.0:
            clock["t"] += capture.MUSE_STALL_S + 1

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(preset="p1041"), str(tmp_path)))
    assert retries == [("stalled", capture._STALL_RECONNECT_S)]
    assert M.command("p1041") in c.writes
    assert _files(tmp_path, "*_RAW*.txt") == []  # nothing recorded: no junk file set


def test_a_lost_link_after_data_backs_off_from_the_floor_and_a_failed_start_backs_off_further(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    retries = []

    async def fake_retry(name, delay, why, attempt):
        retries.append((why, delay, attempt))
        c.fail_write_after = len(c.writes)  # the next session's first control write raises
        if len(retries) == 2:
            capture._STOP.set()

    monkeypatch.setattr(capture, "_retry_sleep", fake_retry)
    n_start = len(M.start_sequence("p1045"))

    def on_sleep(n, secs):
        if n == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, _eeg(1, 5))
        if n == n_start + 1:
            c.connected = False

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert retries == [("backoff", 5, 1), ("backoff", 10, 2)]
    assert capture.STATUS["devices"]["Muse"]["last_error"] == "OSError('gone')"
    assert len(_files(tmp_path, "*_RAW.txt")) == 1  # the recorded set is kept; the empty resume never deletes it


def test_a_session_that_records_resets_the_backoff_a_failed_start_had_raised(tmp_path, monkeypatch):
    """A failed start raises the backoff to 10 s. The next session records a frame, so its lost link
    backs off from the 5 s floor at attempt 1 again, not from 10 s at attempt 2."""
    c = FakeMuse()
    c.fail_write_after = 0  # the first session's first control write raises
    _inject(monkeypatch, c)
    retries = []

    async def fake_retry(name, delay, why, attempt):
        retries.append((why, delay, attempt))
        c.fail_write_after = None
        if len(retries) == 2:
            capture._STOP.set()

    monkeypatch.setattr(capture, "_retry_sleep", fake_retry)
    n_start = len(M.start_sequence("p1045"))

    def on_sleep(n, secs):
        if n == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, _eeg(1, 5))
        if n == n_start + 1:
            c.connected = False

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert retries == [("backoff", 5, 1), ("backoff", 5, 1)]


def test_a_stopped_session_sends_both_stop_commands(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))

    def on_sleep(n, secs):
        if n == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, _eeg(1, 5))
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert c.writes[-2:] == [M.command("s"), M.command("h")]


def test_a_stop_write_that_fails_ends_the_stop_sequence_without_raising(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))

    def on_sleep(n, secs):
        if n == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, _eeg(1, 5))
            c.fail_write_after = len(c.writes)
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert c.writes == [M.command(x) for x in M.start_sequence("p1045")]
    assert capture.STATUS["devices"]["Muse"]["last_error"] is None


def test_a_reconnect_inside_the_resume_window_appends_to_the_same_file_set(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))
    seen = {"session": 0}

    async def fake_retry(name, delay, why, attempt):
        seen["session"] += 1
        if seen["session"] == 2:
            capture._STOP.set()

    monkeypatch.setattr(capture, "_retry_sleep", fake_retry)

    def on_sleep(n, secs):
        if n % (n_start + 1) == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, _eeg(n % 256, 5))
        if n % (n_start + 1) == 0:
            c.connected = False
        else:
            c.connected = True

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    (raw,) = _files(tmp_path, "*_RAW.txt")
    assert len(open(raw).read().splitlines()) == 3  # one header, one frame from each session


def test_the_runner_choice_reads_protocol_athena():
    src = module_source("capture.py")
    assert 'runner = run_muse_athena if dev.get("protocol") == "athena" else run_muse' in src


def test_a_connect_that_fails_before_any_writer_backs_off_and_leaves_no_file(tmp_path, monkeypatch):
    """With resume off, a refused connect opens no writer: nothing to close, nothing on disk, one backoff."""
    monkeypatch.setattr(capture, "_RESUME_WINDOW_S", 0)

    @contextlib.asynccontextmanager
    async def refused(_addr, *a, **k):
        raise OSError("refused")
        yield  # pragma: no cover — an async generator needs a yield

    monkeypatch.setattr(capture, "_connect", refused)
    retries = []

    async def fake_retry(name, delay, why, attempt):
        retries.append((why, delay, attempt))
        capture._STOP.set()

    monkeypatch.setattr(capture, "_retry_sleep", fake_retry)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert retries == [("backoff", 5, 1)]
    assert capture.STATUS["devices"]["Muse"]["last_error"] == "OSError('refused')"
    assert _files(tmp_path, "*") == []


def test_an_arrival_log_that_cannot_write_still_leaves_the_raw_frame(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)

    def broken(self, *a, **k):
        raise OSError("arrival log full")

    monkeypatch.setattr(capture.PmdArrivalLogWriter, "write", broken)
    n_start = len(M.start_sequence("p1045"))

    def on_sleep(n, secs):
        if n == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, _eeg(1, 5))
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    (raw,) = _files(tmp_path, "*_RAW.txt")
    assert len(open(raw).read().splitlines()) == 2  # the header and the one frame


def test_a_session_feeds_the_live_eeg_card_four_electrodes_at_256_hz(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))
    reg, pushed = [], []
    monkeypatch.setattr(capture.BUS, "register", lambda *a, **k: reg.append((a, k)))
    monkeypatch.setattr(capture.BUS, "push", lambda *a, **k: pushed.append((a, k)))

    def on_sleep(n, _secs):
        if n == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, bytearray(_eeg(1, 1000)))
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, bytearray(_battery(2, 0x4880)))  # no EEG record: no push
        if n == n_start + 1:
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    assert reg == [(("eeg_TEST0001", "EEG (Muse)", "raw", 256.0, 4, M.EEG_ELECTRODES), {"device": "Muse"})]
    assert [a[0] for a, _ in pushed] == ["eeg_TEST0001", "eeg_TEST0001"]  # one push per EEG record
    rows, hz = pushed[0][0][1], pushed[0][0][2]
    assert hz == 256.0 and len(rows) == 2 and all(len(r) == 4 for r in rows)
    # Each record carries its own device time: 78 125 ticks apart is 7.8125 ms.
    assert pushed[1][1]["dev_ns"] - pushed[0][1]["dev_ns"] == 7_812_500


def _live_session(monkeypatch, frames):
    """Run one session that delivers `frames` on the data channel, and return the bus calls."""
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))
    reg, pushed = [], []
    monkeypatch.setattr(capture.BUS, "register", lambda *a, **k: reg.append((a, k)))
    monkeypatch.setattr(capture.BUS, "push", lambda *a, **k: pushed.append((a, k)))

    def on_sleep(n, _secs):
        if n == n_start:
            for f in frames:
                c.cbs[M.DATA_CHAR](M.DATA_CHAR, bytearray(f))
        if n == n_start + 1:
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    return reg, pushed


def test_PLANT_the_first_optics_record_opens_a_ppg_card_four_channels_at_64_hz(tmp_path, monkeypatch):
    """The monitor's pulse family reads a `ppg_` key: the card draws the channels and derives a rate."""
    reg, pushed = _live_session(monkeypatch, [_optics4(1, 1000), _optics4(2, 469750), _eeg(3, 5000)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    ppg_reg = [r for r in reg if r[0][0] == "ppg_TEST0001"]
    assert ppg_reg == [
        (
            ("ppg_TEST0001", "PPG (Muse)", "raw", 64.0, 4, ("optic 1", "optic 2", "optic 3", "optic 4")),
            {"device": "Muse"},
        )
    ], reg  # registered once, at the first 0x34 record
    ppg = [(a, k) for a, k in pushed if a[0] == "ppg_TEST0001"]
    assert len(ppg) == 2, pushed  # one push per 0x34 record
    rows, hz = ppg[0][0][1], ppg[0][0][2]
    assert hz == 64.0 and len(rows) == 3 and all(len(r) == 4 for r in rows)
    # Each record carries its own device time: 468 750 ticks apart is 46.875 ms, three samples at 64 Hz.
    assert ppg[1][1]["dev_ns"] - ppg[0][1]["dev_ns"] == 46_875_000


def test_PLANT_a_session_with_no_optics_record_opens_no_ppg_card(tmp_path, monkeypatch):
    reg, pushed = _live_session(monkeypatch, [_eeg(1, 1000)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert [r[0][0] for r in reg] == ["eeg_TEST0001"], reg
    assert {a[0] for a, _ in pushed} == {"eeg_TEST0001"}, pushed


def test_PLANT_a_reconnect_registers_the_ppg_card_again(tmp_path, monkeypatch):
    """The flag lives per session, so the card comes back after a link loss."""
    c = FakeMuse()
    _inject(monkeypatch, c)
    reg = []
    monkeypatch.setattr(capture.BUS, "register", lambda *a, **k: reg.append(a[0]))
    monkeypatch.setattr(capture.BUS, "push", lambda *a, **k: None)
    sent, retries = [False], [0]

    async def fake_retry(name, delay, why, attempt):
        c.connected, sent[0] = True, False
        retries[0] += 1
        if retries[0] == 2:  # two sessions, each lost: bounded, so a wrong flag fails and never hangs
            capture._STOP.set()

    monkeypatch.setattr(capture, "_retry_sleep", fake_retry)

    def on_sleep(n, secs):
        if M.DATA_CHAR in c.cbs and not sent[0]:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, bytearray(_optics4(1, 1000)))
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, bytearray(_optics4(2, 469750)))
            sent[0] = True
        elif sent[0]:
            c.connected = False

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert reg.count("ppg_TEST0001") == 2, reg


# ── THE MOTION STREAM: the gap this unit closed was a decoder with no call site ───────────────────────


def test_PLANT_the_first_motion_record_opens_a_motion_card_six_channels_at_52_hz(tmp_path, monkeypatch):
    reg, pushed = _live_session(monkeypatch, [_motion(1, 1000, index=4), _motion(2, 577923, index=5), _eeg(3, 5000)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    mot_reg = [r for r in reg if r[0][0] == "motion_TEST0001"]
    assert mot_reg == [
        (
            ("motion_TEST0001", "Motion (Muse)", "raw", M.MOTION_HZ, M.MOTION_CHANNELS, M.MOTION_LABELS),
            {"device": "Muse"},
        )
    ], reg
    mot = [(a, k) for a, k in pushed if a[0] == "motion_TEST0001"]
    assert len(mot) == 2, pushed  # one push per record, the card registered once
    rows, hz = mot[0][0][1], mot[0][0][2]
    assert hz == M.MOTION_HZ and len(rows) == M.MOTION_SAMPLES
    assert all(len(r) == M.MOTION_CHANNELS for r in rows)


def test_the_runner_marks_the_FIRST_sample_of_each_motion_record_and_no_other(tmp_path, monkeypatch):
    """The sidecar steps one time per record, and only the runner knows where a record begins."""
    seen = []
    real = writers.StreamWriter.write_muse_motion

    def spy(self, phone, ns, index, values, first=True):
        seen.append((index, first))
        real(self, phone, ns, index, values, first=first)

    monkeypatch.setattr(writers.StreamWriter, "write_muse_motion", spy)
    _live_session(monkeypatch, [_motion(1, 1000, index=4), _motion(2, 577923, index=5)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert seen == [(i, k == 0) for i in (4, 5) for k in range(M.MOTION_SAMPLES)]
    runs = open(_files(tmp_path, "*_MOTIONRUNS.txt")[0]).read()
    assert "examined=1 rows=0 unexamined=1 errors=0" in runs


def test_PLANT_the_decoded_motion_stream_reaches_its_own_file_beside_the_raw_frames(tmp_path, monkeypatch):
    """The gap this closed: tag 0x47 decoded and no call site read it, so motion reached the raw frame
    file and NO decoded stream. One row per sample, both clocks, the wire-order header."""
    _live_session(monkeypatch, [_motion(1, 1000, index=4), _motion(2, 577923, index=5)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    paths = _files(tmp_path, "*_MOTION.txt")
    assert len(paths) == 1, paths
    lines = open(paths[0]).read().splitlines()
    assert lines[0] == writers.StreamWriter.HEADERS["musemotion"]
    assert len(lines) == 1 + 2 * M.MOTION_SAMPLES  # two records, three samples each
    cells = lines[1].split(";")
    assert cells[1] and int(cells[1]) > 0  # the DEVICE clock column carries the record's own tick
    assert cells[2:] == ["16384", "0", "0", "1", "2", "3"]
    # The gravity READING sits beside the file, dated — never in a column name.
    runs = open(paths[0].replace("_MOTION.txt", "_MOTIONRUNS.txt")).read()
    assert "basis=record-index" in runs and "motion-gravity" in runs and "within_tol=1" in runs


def test_PLANT_a_session_with_no_motion_record_leaves_a_file_that_says_it_LOOKED(tmp_path, monkeypatch):
    """§∅. A preset with no 0x47 record must be distinguishable from a path that decoded nothing. The
    header-only file plus a sidecar reading `examined=0` is that distinction, so `not rows` must NOT
    discard it — only a session that recorded no frame at all drops both."""
    reg, _ = _live_session(monkeypatch, [_eeg(1, 1000)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    assert [r[0][0] for r in reg] == ["eeg_TEST0001"], reg  # no motion card
    paths = _files(tmp_path, "*_MOTION.txt")
    assert len(paths) == 1, paths
    assert open(paths[0]).read().splitlines() == [writers.StreamWriter.HEADERS["musemotion"]]
    runs = open(paths[0].replace("_MOTION.txt", "_MOTIONRUNS.txt")).read()
    assert "# final rule=counter-gap examined=0 rows=0 unexamined=0 errors=0" in runs
    assert "motion-gravity" not in runs  # nothing was measured, so nothing is claimed


def test_PLANT_a_motion_record_index_gap_is_written_beside_the_stream(tmp_path, monkeypatch):
    """A gap reads as a gap in the sidecar, never as a zero sample: 0 is a legal accelerometer value."""
    _live_session(monkeypatch, [_motion(1, 1000, index=4), _motion(2, 577923, index=9)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    runs = open(_files(tmp_path, "*_MOTIONRUNS.txt")[0]).read().splitlines()
    rows = [ln for ln in runs if not ln.startswith("#") and "counter-gap" in ln]
    assert len(rows) == 1, runs
    f = rows[0].split(";")
    assert f[1:5] == ["musemotion", "4", "9", "4"]  # indices 5-8 never arrived
    samples = open(_files(tmp_path, "*_MOTION.txt")[0]).read().splitlines()
    assert len(samples) == 1 + 2 * M.MOTION_SAMPLES  # no row stands in for the four absent records


# ── THE MUSE'S WORN VERDICT IN THE RUNNER (board #16266) ─────────────────────────────────────────────


class _FakeWear:
    def __init__(self, votes):
        self._votes, self.eeg, self.opt, self.closed = votes, 0, 0, 0

    def add_eeg(self, row):
        self.eeg += 1

    def add_optics(self, row):
        self.opt += 1

    def close_block(self):
        self.closed += 1
        return None, None

    def votes(self):
        return self._votes


def _wear_session(monkeypatch, votes, block_s=0.0, frames=None):
    fake = _FakeWear(votes)
    monkeypatch.setattr(capture, "MuseWearWindow", lambda: fake)
    monkeypatch.setattr(capture, "MUSE_BLOCK_S", block_s)
    rec = []
    monkeypatch.setattr(capture, "record_worn_decision", lambda *a: rec.append(a))
    monkeypatch.setattr(capture, "_WORN_SINCE", {})
    _live_session(monkeypatch, frames or [_eeg(1, 1000), _optics4(2, 469750)])
    return fake, rec


def test_PLANT_the_runner_feeds_every_eeg_and_optics_row_to_the_wear_window(tmp_path, monkeypatch):
    fake, _ = _wear_session(monkeypatch, [], block_s=1e9)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert (fake.eeg, fake.opt, fake.closed) == (4, 3, 0)  # 2 records x 2 EEG rows; 1 record x 3 optics rows
    assert "worn" not in capture.STATUS["devices"]["Muse"]


def test_PLANT_a_not_worn_verdict_is_published_recorded_and_starts_the_clock(tmp_path, monkeypatch):
    votes = [("muse-electrodes", False, None), ("muse-light-level", False, None)]
    fake, rec = _wear_session(monkeypatch, votes)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert st["worn"] is False and st["last_error"] == st["worn_why"] and "not worn per" in st["worn_why"]
    assert fake.closed == 2 and ADDR in capture._WORN_SINCE
    root, device, addr, worn, why, logged, _mono = rec[-1]
    assert (root, device, addr, worn, why, logged) == (
        str(tmp_path),
        "Muse",
        ADDR,
        False,
        st["worn_why"],
        {"muse_votes": votes},
    )


def test_PLANT_the_not_worn_clock_starts_once(tmp_path, monkeypatch):
    votes = [("muse-electrodes", False, None), ("muse-light-level", False, None)]
    _wear_session(monkeypatch, votes)
    capture._WORN_SINCE[ADDR] = -5.0
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert capture._WORN_SINCE[ADDR] == -5.0


def test_PLANT_an_abstention_is_published_and_clears_the_clock(tmp_path, monkeypatch):
    votes = [
        ("muse-electrodes", None, "muse-electrodes abstains: x"),
        ("muse-light-level", None, "muse-light-level abstains: y"),
    ]
    _wear_session(monkeypatch, votes)
    capture._WORN_SINCE[ADDR] = 1.0
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert st["worn"] is None and st["last_error"] is None and "muse-electrodes abstains: x" in st["worn_why"]
    assert ADDR not in capture._WORN_SINCE


def test_PLANT_a_block_closes_when_its_time_is_exactly_due(tmp_path, monkeypatch):
    """The edge: a block whose age equals `MUSE_BLOCK_S` closes. A frozen clock makes the age 0."""
    fake, rec = _wear_session(monkeypatch, [("muse-electrodes", True, None)])
    monkeypatch.setattr(capture._time, "monotonic", lambda: 5.0)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert fake.closed == 2 and rec[-1][3] is True


def test_the_session_publishes_a_write_that_failed_on_either_of_its_files(tmp_path, monkeypatch):
    """The monitor's write chip reads these fields. The Muse published none of them, so a refused write
    was in the journal only."""
    real = capture.StreamWriter

    class Refuses(real):
        def __init__(self, path, stream, **kw):
            super().__init__(path, stream, **kw)
            if stream == "musemotion":
                self._health.rows_lost = 4

    monkeypatch.setattr(capture, "StreamWriter", Refuses)
    _live_session(monkeypatch, [_eeg(1, 1000), _eeg(2, 160000)])
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert (st["rows"], st["rows_lost"], st["flush_failures"]) == (2, 4, 0)


def test_the_runner_makes_no_connect_while_the_radio_recovers(tmp_path, monkeypatch):
    connects = []

    @contextlib.asynccontextmanager
    async def ctx(addr, adapter=None):
        connects.append(capture._RECOVER.is_set())
        capture._STOP.set()
        raise RuntimeError("no link")
        yield

    monkeypatch.setattr(capture, "_connect", ctx)
    capture._RECOVER.set()
    seen = []

    def on_sleep(n, _secs):
        seen.append(dict(capture.STATUS["devices"]["Muse"]))
        if n == 3:
            capture._RECOVER.clear()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert connects == [False], "one connect, and only after the recovery ended"
    assert seen[0]["connected"] is False and seen[0]["last_error"] == "adapter recovering"


def test_a_stop_of_the_daemon_ends_the_recovery_wait(tmp_path, monkeypatch):
    c = FakeMuse()
    _inject(monkeypatch, c)
    capture._RECOVER.set()
    _sleeps(monkeypatch, lambda n, _s: capture._STOP.set())
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert c.writes == [] and c.cbs == {}


def test_a_recovery_during_a_session_ends_it_with_no_stop_command(tmp_path, monkeypatch):
    """Each write to a radio that powers off would wait for its own limit."""
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence(capture.MUSE_DEFAULT_PRESET))

    def on_sleep(n, _secs):
        if n == n_start + 1:
            capture._RECOVER.set()
        elif n > n_start + 1:
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert c.writes == [M.command(x) for x in M.start_sequence(capture.MUSE_DEFAULT_PRESET)]


def test_a_failed_link_is_counted_and_the_gatt_table_is_recorded_after_the_subscribe(tmp_path, monkeypatch):
    import blestats

    c = FakeMuse()
    _inject(monkeypatch, c)
    order = []

    async def record(client, addr, name):
        order.append((client is c, addr, name, set(c.cbs) == set(M.NOTIFY_CHARS), list(c.writes)))
        capture._STOP.set()
        raise ConnectionError("link lost")

    monkeypatch.setattr(capture, "_gatt_record_rail", record)
    _sleeps(monkeypatch, lambda n, _s: None)
    before = blestats.failures("link", ADDR).get("ConnectionError", 0)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    assert order == [(True, ADDR, "Muse", True, [])]
    assert blestats.failures("link", ADDR)["ConnectionError"] == before + 1


@pytest.mark.parametrize(
    ("where", "stamps", "samples"),
    [
        ("tokenise", ["", ""], ["", ""]),
        ("clock", ["", ""], ["", ""]),
        ("motion", ["100000", "200000"], ["2", "2"]),
    ],
    ids=["the tokeniser", "the device clock", "a record decoder"],
)
def test_a_decoder_that_raises_loses_no_raw_frame_and_each_error_counts(
    tmp_path, monkeypatch, caplog, where, stamps, samples
):
    """The raw frame is the record. It was written behind the decoder, so an error there lost the frame, and
    the stall check read the same notification as new data."""

    def broken(*_a, **_k):
        raise IndexError("made up")

    owner, attr = (capture.muse_athena.TickClock, "packet") if where == "clock" else (capture.muse_athena, where)
    monkeypatch.setattr(owner, attr, broken)
    frames = [_eeg(1, 1000), _eeg(2, 2000)]
    _live_session(monkeypatch, frames)
    with caplog.at_level("WARNING", logger=capture.log.name):
        asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))

    (raw,) = _files(tmp_path, "*_RAW.txt")
    rows = [ln.split(";") for ln in open(raw, encoding="utf-8").read().splitlines()[1:]]
    assert [r[4] for r in rows] == [f.hex() for f in frames]
    assert [r[1] for r in rows] == stamps  # a stamp is absent only when nothing read the device clock
    assert [r[2] for r in rows] == ["1", "2"]
    (arr,) = _files(tmp_path, "*_PMDARRIVAL.csv")
    arows = [ln.split(";") for ln in open(arr, encoding="utf-8").read().splitlines()[1:]]
    assert [a[5] for a in arows] == samples
    st = capture.STATUS["devices"]["Muse"]
    assert (st["frames_refused"], st["refused_reasons"]) == (2, {"decoder-error-IndexError": 2})
    said = [r for r in caplog.records if "the decoder raised" in r.getMessage()]
    assert [r.getMessage() for r in said] == ["Muse: the decoder raised; the raw frame is written all the same"]
    assert said[0].exc_info[0] is IndexError  # one line for two errors of one kind, with its trace


def test_a_frame_that_the_decoder_REFUSES_is_no_error_of_the_decoder(tmp_path, monkeypatch, caplog):
    _live_session(monkeypatch, [b"\x01\x02", _eeg(2, 2000)])
    with caplog.at_level("WARNING", logger=capture.log.name):
        asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert st["frames_refused"] == 1 and not any("error" in why for why in st["refused_reasons"])
    assert "the decoder raised" not in caplog.text


def test_a_write_fault_of_any_file_of_the_headband_is_in_its_status(tmp_path, monkeypatch):
    """The headband published no write counter, so a full disk left a healthy card over an empty night."""
    c = FakeMuse()
    _inject(monkeypatch, c)
    n_start = len(M.start_sequence("p1045"))
    lost = {"muse": 1, "musemotion": 20}
    monkeypatch.setattr(capture.StreamWriter, "rows_lost", property(lambda self: lost[self.stream]))
    monkeypatch.setattr(capture.PmdArrivalLogWriter, "rows_lost", property(lambda self: 300))

    def on_sleep(n, _secs):
        if n == n_start:
            c.cbs[M.DATA_CHAR](M.DATA_CHAR, bytearray(b"\x03\x06\x00"))  # a refused frame is written too
        if n == n_start + 1:
            capture._STOP.set()

    _sleeps(monkeypatch, on_sleep)
    asyncio.run(capture.run_muse_athena(_dev(), str(tmp_path)))
    st = capture.STATUS["devices"]["Muse"]
    assert st["rows_lost"] == 321
    assert st["flush_failures"] == 0, "measured, and none failed"
