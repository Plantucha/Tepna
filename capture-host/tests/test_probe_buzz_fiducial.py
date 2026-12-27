# tepna-capture — tests/test_probe_buzz_fiducial.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# `probe_buzz_fiducial` — fire ONE commanded 0x83 into the ring's own raw 0x05 stream and locate the
# artifact (O2RING-BUZZ-FIDUCIAL §3 step 1; ran live 2026-08-19: motion 0→6.88, ~1.1 s wide), or
# into the 0x03 pleth stream that the same brief names as the sharper onset path. The
# decision logic is pure (back_time / locate_artifact) and the session loop runs against a fake ring
# through the real oxyii encode/Reassembler/decode path. The load-bearing control is
# `test_flat_motion_is_not_called_an_artifact`: without it the probe would "detect" the buzz in any
# noise and its verdict would be worthless — same discriminator discipline as the RTC probe's counter
# control.

import asyncio
import calendar
import re
import runpy
import time as _time

import pytest

import oxyii
import probe_buzz_fiducial as probe
from _srcscan import module_source
from probe_buzz_fiducial import back_time, locate_artifact
from probe_buzz_fiducial import back_time_pleth, locate_pleth_artifact, pleth_out_path, write_pleth_file


def _run(coro):
    return asyncio.run(coro)


def _recs(n, motion):
    """chA DESCENDS across a buffer while the back-timed host clock ascends: a sort keyed on the wrong
    tuple field then writes the capture out of time order, which no equal-chA fixture can show."""
    return [(1000 - i, 2000 + i, motion) for i in range(n)]


def _rt_payload(recs):
    """A genuine cmd=0x05 payload: u16 LE count + 9-byte records {i32 chA, i32 chB, u8 motion}."""
    out = bytearray(len(recs).to_bytes(2, "little"))
    for a, b, mo in recs:
        out += int(a).to_bytes(4, "little", signed=True)
        out += int(b).to_bytes(4, "little", signed=True)
        out.append(mo & 0xFF)
    return bytes(out)


# A decoy reply for ANOTHER opcode, carrying channel values that cannot occur in a 0x05 buffer, so a
# leak into the capture is visible by inspection rather than by a count alone.
_DECOY_CHA, _DECOY_CHB = -777_777, 4_242_424
_DECOY_PAYLOAD = _rt_payload([(_DECOY_CHA, _DECOY_CHB, 250)] * 3)


def _pleth_payload(samples):
    """A genuine cmd=0x03 payload: a 6-byte header carrying the u16 LE count at [4:6], then one byte
    per sample. The count comes from the device's own field, so a short body is not absorbed."""
    return bytes(4) + len(samples).to_bytes(2, "little") + bytes(samples)


# A flat window gives a spread of zero, and the alternating one gives a real spread. Neither value is
# 156, so no row reads as a beat marker and the detector's marker branch stays out of these rows.
_FLAT = tuple([80] * 20)
_SPREAD = tuple(80 + (i % 2) * 40 for i in range(20))


# ── back_time: the daemon's arrival back-timing, reproduced ─────────────────────────────────────────
def test_back_time_spreads_records_across_the_time_since_the_previous_reply():
    bt = back_time(_recs(5, 0), 100.0, 99.0)
    assert len(bt) == 5
    assert abs(bt[-1][0] - 100.0) < 1e-9  # last record at arrival
    assert abs(bt[0][0] - 99.2) < 1e-9  # one step after the previous reply, never on it


def test_back_time_without_a_previous_reply_puts_every_record_at_arrival():
    assert [r[0] for r in back_time(_recs(3, 0), 100.0)] == [100.0, 100.0, 100.0]


def test_back_time_after_a_clock_step_back_puts_every_record_at_arrival():
    assert [r[0] for r in back_time(_recs(3, 0), 100.0, 101.0)] == [100.0, 100.0, 100.0]


def test_back_time_empty_buffer_is_empty():
    assert back_time([], 100.0) == []


def test_back_time_single_record_lands_at_arrival():
    bt = back_time(_recs(1, 3), 50.0, 49.0)
    assert bt == [(50.0, 1000, 2000, 3)]


# ── locate_artifact: the discriminator ──────────────────────────────────────────────────────────────
def _samples(before_motion, after_motion):
    pre = [(t, 2000, 2000, before_motion) for t in (98.0, 98.5, 99.0, 99.5)]
    post = [(t, 2000, 2000, after_motion) for t in (100.0, 100.3, 100.6, 100.9)]
    return pre + post


def test_a_motion_spike_after_the_buzz_is_detected():
    r = locate_artifact(_samples(1, 40), 100.0, 1.0)
    assert r["detected"] is True
    assert r["motion_ratio"] >= 2


def test_a_still_baseline_gives_an_infinite_ratio():
    """The live 2026-08-19 shape: baseline exactly 0 (held still), so the lift is infinite."""
    r = locate_artifact(_samples(0, 7), 100.0, 1.0)
    assert r["detected"] is True
    assert r["motion_ratio"] == float("inf")


def test_flat_motion_is_not_called_an_artifact():
    r = locate_artifact(_samples(1, 1), 100.0, 1.0)
    assert r["detected"] is False


def test_flat_zero_motion_is_not_called_an_artifact():
    """Both windows silent: ratio degenerates to 1.0 and the absolute-lift clause must refuse."""
    r = locate_artifact(_samples(0, 0), 100.0, 1.0)
    assert r["detected"] is False
    assert r["motion_ratio"] == 1.0


def test_no_buzz_is_inconclusive_not_false():
    assert locate_artifact(_samples(0, 7), None)["detected"] is None


def test_empty_window_is_inconclusive():
    assert locate_artifact(_samples(0, 7), 200.0, 1.0)["detected"] is None


# ── the session loop against a fake ring ────────────────────────────────────────────────────────────
class _Ring:
    """Answers each 0x05 poll with one raw buffer; motion goes hot after a 0x83 arrives. Records every
    opcode written so the tests can assert exactly which device-state writes happened."""

    def __init__(
        self,
        motion_after_buzz=30,
        answers=True,
        pleth_before_buzz=_FLAT,
        pleth_after_buzz=_SPREAD,
        motion_before_buzz=0,
        corrupt_first=False,
    ):
        self.buzzed = False
        self.motion_after_buzz = motion_after_buzz
        self.motion_before_buzz = motion_before_buzz
        self.corrupt_first = corrupt_first
        self.corrupted = False
        self.pleth_before_buzz = pleth_before_buzz
        self.pleth_after_buzz = pleth_after_buzz
        self.answers = answers
        self.writes = []
        self.notify = None
        # every argument the probe hands the link, so a write to the wrong characteristic, with a
        # response, or carrying the wrong payload is visible and not just an opcode in a list
        self.ctor = None
        self.sleeps = []
        self.frames = []
        self.chars = []
        self.responses = []
        self.notify_char = None

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def start_notify(self, char, cb):
        self.notify_char = char
        self.notify = cb

    async def write_gatt_char(self, char, frame, *, response):
        # `response` is a REQUIRED keyword here: with a default, a probe that stops passing it at all
        # is indistinguishable from one that passes the right value.
        op = frame[1]
        self.writes.append(op)
        self.frames.append(bytes(frame))
        self.chars.append(char)
        self.responses.append(response)
        if op == probe.VIBRATE:
            self.buzzed = True
        elif op == oxyii.OP_RT_PPG and self.answers and self.notify is not None:
            if self.corrupt_first and not self.corrupted:
                # a complete frame whose CRC byte says it arrived damaged: the reassembler
                # yields it and `decode` answers None, which the notify filter must survive
                bad = bytearray(oxyii.encode(oxyii.OP_RT_PPG, _rt_payload(_recs(1, 0)), frame[4]))
                bad[-1] ^= 0xFF
                self.corrupted = True
                self.notify(0, bytes(bad))
            mo = self.motion_after_buzz if self.buzzed else self.motion_before_buzz
            self.notify(0, oxyii.encode(oxyii.OP_RT_PPG, _rt_payload(_recs(20, mo)), frame[4]))
        elif op == oxyii.OP_SAMPLES_A and self.answers and self.notify is not None:
            body = self.pleth_after_buzz if self.buzzed else self.pleth_before_buzz
            self.notify(0, oxyii.encode(oxyii.OP_SAMPLES_A, _pleth_payload(body), frame[4]))


def _install(monkeypatch, ring, *, wall_start=1000.0):
    def _client(addr, **kw):
        ring.ctor = (addr, dict(kw))
        return ring

    monkeypatch.setattr(probe, "BleakClient", _client)

    async def no_sleep(s):
        ring.sleeps.append(s)
        return None

    monkeypatch.setattr(probe.asyncio, "sleep", no_sleep)
    # monotonic drives the loop: t0, then one read per iteration. pre=1, post=2 → buzz on the 2nd
    # iteration, break past 3.0. t0 is deliberately NOT 0.0 — a box that has been up for a while is
    # the ordinary case, and at t0 == 0 an `elapsed = monotonic() + t0` miswiring is arithmetically
    # identical to the right one.
    mono = iter([900.0 + v for v in (0.0, 0.5, 1.2, 2.0, 2.6, 3.5, 4.0, 5.0)])
    monkeypatch.setattr(probe, "monotonic", lambda: next(mono))
    # wall supplies buzz_s and each poll's arrival stamp, monotonically
    state = {"t": wall_start}

    def _wall():
        state["t"] += 0.5
        return state["t"]

    monkeypatch.setattr(probe, "wall", _wall)


def test_session_fires_once_and_detects_the_artifact(tmp_path, monkeypatch, capsys):
    ring = _Ring()
    _install(monkeypatch, ring)
    out = str(tmp_path / "buzz.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, out)) == 0
    text = capsys.readouterr().out
    assert "BUZZ fired" in text
    assert "BUZZ ARTIFACT in motion" in text
    assert ring.writes.count(probe.VIBRATE) == 1, "exactly ONE vibrate — never a repeat"
    # the capture file is written in the daemon's PPG2W column format
    lines = open(out).read().splitlines()
    assert lines[0].startswith("Phone timestamp;sensor timestamp [ns];channel 0;channel 1;motion")
    assert len(lines) > 1


def test_session_reports_a_motor_that_did_not_move(tmp_path, monkeypatch, capsys):
    """0x83 acked but no motion artifact → the explicit negative, not a crash and not a claim."""
    _install(monkeypatch, _Ring(motion_after_buzz=0))
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    assert "no clear motion artifact" in capsys.readouterr().out


def test_session_with_no_replies_is_inconclusive(tmp_path, monkeypatch, capsys):
    _install(monkeypatch, _Ring(answers=False))
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    assert "inconclusive" in capsys.readouterr().out


def test_sync_mode_pushes_0xc0_before_the_capture(tmp_path, monkeypatch, capsys):
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"), sync=True)) == 0
    assert oxyii.OP_SET_TIME in ring.writes
    assert ring.writes.index(oxyii.OP_SET_TIME) < ring.writes.index(probe.VIBRATE), (
        "the RTC push happens before the buzz, so the .dat carries synced time for the artifact"
    )
    assert "RTC synced" in capsys.readouterr().out


def test_the_only_device_state_writes_are_whitelisted(tmp_path, monkeypatch):
    """The §4 constraint made checkable: across a whole session the write surface is auth/setup/0x05
    polls + exactly one 0x83 (+ 0xC0 when --sync). Anything else appearing here is a regression."""
    ring = _Ring()
    _install(monkeypatch, ring)
    _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt")))
    allowed = {oxyii.OP_AUTH, oxyii.OP_SETUP, oxyii.OP_RT_PPG, probe.VIBRATE}
    assert set(ring.writes) <= allowed, f"unexpected writes: {set(ring.writes) - allowed}"


def test_module_has_a_cli_guard():
    src = module_source("probe_buzz_fiducial.py")
    assert 'if __name__ == "__main__":' in src
    assert "    free_link()\n" in src


def test_a_decoy_frame_is_filtered_not_collected(tmp_path, monkeypatch, capsys):
    """A stray reply for a different opcode (the ring interleaves 0x04 live frames) must not be
    swallowed into the raw-sample stream — the notify filter keeps 0x05 and 0x03, and nothing else."""

    class _Noisy(_Ring):
        async def write_gatt_char(self, char, frame, *, response):
            if frame[1] == oxyii.OP_RT_PPG and self.notify is not None:
                self.notify(0, oxyii.encode(oxyii.OP_LIVE, _DECOY_PAYLOAD, frame[4]))  # decoy first
            await super().write_gatt_char(char, frame, response=response)

    ring = _Noisy()
    _install(monkeypatch, ring)
    out = str(tmp_path / "b.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, out)) == 0
    assert "BUZZ ARTIFACT" in capsys.readouterr().out
    # the filter is what the test is for: the decoy's own channel values must be absent from the
    # capture, and the row count must be the 0x05 replies alone. Asserting only that the artifact was
    # still found passes with the other opcode's payload mixed into the file.
    text = open(out).read()
    assert str(_DECOY_CHA) not in text, "an OP_LIVE payload reached the raw capture"
    assert str(_DECOY_CHB) not in text
    rows = text.splitlines()[1:]
    assert len(rows) == 4 * 20, f"{len(rows)} rows — four 0x05 replies of twenty records, nothing else"


# ── locate_artifact: the numbers it REPORTS, not only the verdict it reaches ───────────────────────
def test_back_time_two_records_split_the_span_in_two():
    """A reply of two records is rare and legal. The step is the span over the records, so the first
    record sits half the span after the previous reply and the second at arrival."""
    assert [r[0] for r in back_time(_recs(2, 0), 100.0, 99.0)] == [99.5, 100.0]


def test_the_window_edges_are_closed_at_the_bottom_and_open_at_the_top():
    """Each window is `[edge, edge + span)`. The sample exactly one window before the buzz belongs to
    the baseline, the sample exactly AT the buzz belongs to the after window and never the baseline,
    and the sample one window after belongs to neither."""
    rows = [
        (98.99, 2000, 2000, 7),  # just outside the baseline window
        (99.0, 2000, 2000, 1),  # exactly one window before the buzz: IN
        (99.5, 2000, 2000, 1),
        (100.0, 2000, 2000, 40),  # exactly at the buzz: IN the after window
        (100.5, 2000, 2000, 40),
        (101.0, 2000, 2000, 7),  # exactly one window after: OUT
    ]
    r = locate_artifact(rows, 100.0, 1.0)
    assert (r["n_before"], r["n_after"]) == (2, 2)
    assert r["motion_before"] == 1.0 and r["motion_after"] == 40.0


def test_one_empty_window_is_inconclusive_and_never_divides_by_a_count_of_zero():
    """`not before or not after` — with `and`, the ordinary case of a buzz near either end of the
    capture reaches `sum(...) / len(rows)` over nothing and raises `ZeroDivisionError` inside the
    probe's own report, which is a crash where §∅ asks for a named absence."""
    s = _samples(1, 40)
    assert locate_artifact(s, 101.0, 1.0) == {
        "detected": None,
        "reason": "empty window on one side",
        "n_before": 4,
        "n_after": 0,
    }
    assert locate_artifact(s, 98.0, 1.0) == {
        "detected": None,
        "reason": "empty window on one side",
        "n_before": 0,
        "n_after": 2,
    }


def test_no_buzz_names_its_reason_and_reports_no_window_at_all():
    assert locate_artifact(_samples(0, 7), None) == {"detected": None, "reason": "no buzz fired"}


@pytest.mark.parametrize(("before_motion", "ratio"), [(1, 40.0), (2, 20.0), (4, 10.0)])
def test_the_reported_multiplier_is_the_exact_quotient_not_merely_above_the_threshold(before_motion, ratio):
    """Detection is `m_after >= 2 * m_before and m_after > m_before + 1`, so the PRINTED multiplier can
    be wrong while the verdict is right. It is the number an operator reads to size the artifact. A
    baseline of exactly 1 also separates `m_before > 0` from `m_before > 1`, which sends a live
    baseline into the infinite arm."""
    r = locate_artifact(_samples(before_motion, 40), 100.0, 1.0)
    assert r["detected"] is True
    assert r["motion_ratio"] == ratio
    assert r["motion_before"] == float(before_motion) and r["motion_after"] == 40.0


def test_a_still_baseline_with_the_faintest_motion_after_is_still_an_infinite_ratio():
    """The `m_after > 0` arm, separated from `m_after > 1`: one unit of motion over a silent baseline
    is an infinite multiplier that the absolute-lift clause still refuses to call an artifact."""
    r = locate_artifact(_samples(0, 1), 100.0, 1.0)
    assert r["motion_ratio"] == float("inf")
    assert r["detected"] is False


def _optical_rows():
    """Four channels that are all DIFFERENT functions of the row, so a σ computed over the wrong tuple
    index, or with the wrong divisor or exponent, cannot land on the same number by luck."""
    return [
        (98.0, 1, 10, 9),
        (98.5, 2, 20, 9),
        (99.0, 4, 100, 1),  # the baseline window of buzz 100.0 ± 1.0 starts here
        (99.5, 6, 300, 1),
        (100.0, 10, 500, 40),
        (100.3, 10, 600, 40),
        (100.6, 20, 700, 40),
        (100.9, 20, 800, 40),
    ]


def test_the_optical_sigma_is_the_population_sd_of_channel_zero_in_each_window():
    """The optical response is the probe's UNVERIFIED channel and the docstring says both are
    reported, so σ is exactly the number an operator uses to decide whether the optical path carries
    the buzz. It is printed and, until now, never checked: chA 4 and 6 → σ 1.0; chA 10, 10, 20, 20 →
    σ 5.0."""
    r = locate_artifact(_optical_rows(), 100.0, 1.0)
    assert (r["n_before"], r["n_after"]) == (2, 4)
    assert r["optical_std_before"] == 1.0
    assert r["optical_std_after"] == 5.0
    assert r["motion_before"] == 1.0 and r["motion_after"] == 40.0


def test_the_default_analysis_window_is_the_one_main_runs_with():
    """`main` calls `locate_artifact(samples, buzz_s)` with no window, so the default IS the shipped
    analysis window; every other test passes 1.0 explicitly. A row 1.6 s before the buzz is outside a
    1 s baseline and inside a 2 s one."""
    samples = [(98.4, 2000, 2000, 500)] + _samples(1, 40)
    r = locate_artifact(samples, 100.0)
    assert r["n_before"] == 2, "a 1 s baseline, not a 2 s one"
    assert r["motion_before"] == 1.0
    assert r["motion_ratio"] == 40.0


# ── the session's link: the characteristics, the payloads, the cadence and the clock ──────────────
def test_the_session_opens_the_link_with_the_address_and_timeout_it_was_given(tmp_path, monkeypatch):
    """`BleakClient(address, timeout=25.0)`. A client constructed with `None` connects to nothing, and
    the timeout is the probe's only protection against a ring that never answers."""
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(probe.main("AA:BB:CC:DD:EE:01", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    assert ring.ctor == ("AA:BB:CC:DD:EE:01", {"timeout": 25.0})


def test_every_write_goes_to_the_oxyii_write_characteristic_with_no_response(tmp_path, monkeypatch):
    """A write to the wrong characteristic reaches no handler, and write-WITH-response on a 5 Hz poll
    loop serialises the session against the ring's ack. Neither is visible in a list of opcodes."""
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    assert set(ring.chars) == {oxyii.OXYII_WRITE}
    assert set(ring.responses) == {False}
    assert ring.notify_char == oxyii.OXYII_NOTIFY


def test_the_buzz_is_one_empty_payload_and_the_polls_carry_an_incrementing_sequence(tmp_path, monkeypatch):
    """The 0x83 payload is empty BY CONSTRUCTION (§4: the only device-state write, and nothing in it),
    and each 0x05 poll carries the next sequence byte — the ring answers a repeated sequence with a
    repeated buffer, which would double-count the artifact's own window."""
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    vibrates = [f for f in ring.frames if f[1] == probe.VIBRATE]
    assert len(vibrates) == 1
    assert vibrates[0] == oxyii.encode(probe.VIBRATE, b"", 1), "0x83 with an empty payload, seq 1"
    assert [f[4] for f in ring.frames if f[1] == oxyii.OP_RT_PPG] == [1, 2, 3, 4]


def test_the_handshake_and_the_poll_cadence_are_the_durations_the_probe_declares(tmp_path, monkeypatch):
    """0.3 s after each setup write, 0.2 s between polls. A `None` reaches `asyncio.sleep` as a type
    error on the real loop, and a longer cadence changes how many buffers the artifact window holds."""
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    assert ring.sleeps[:2] == [0.3, 0.3]
    assert set(ring.sleeps[2:]) == {0.2}


def _stamp_epoch(stamp: str) -> float:
    head, _, ms = stamp.partition(".")
    return calendar.timegm(_time.strptime(head, "%Y-%m-%dT%H:%M:%S")) + int(ms) / 1000.0


def test_each_captured_row_carries_its_own_back_timed_utc_stamp_in_time_order(tmp_path, monkeypatch):
    """The PPG2W timestamp column IS the capture's clock (Clock Contract §5: `getUTC*`-equivalent, so
    `gmtime`, never `localtime`). The header and a row count say nothing about it. The fake wall clock
    runs from 1000 s past the epoch, so a stamp read off the host's own clock instead of the sample's
    lands in this decade and fails the window — and a capture sorted on a channel value instead of on
    the host axis fails the ordering."""
    ring = _Ring()
    _install(monkeypatch, ring, wall_start=1000.0)
    out = str(tmp_path / "b.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, out)) == 0
    lines = open(out).read().splitlines()
    stamps = [ln.split(";")[0] for ln in lines[1:]]
    assert len(stamps) == 4 * 20
    for s in stamps:
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}", s), s
    epochs = [_stamp_epoch(s) for s in stamps]
    assert epochs == sorted(epochs), "the capture is written in host-clock order"
    assert all(995.0 <= e <= 1010.0 for e in epochs), (f"{min(epochs)}..{max(epochs)}", stamps[0])
    assert all(ln.split(";")[1] == "" for ln in lines[1:]), "no device stamp is fabricated for a 0x05 buffer"


# ── the 0x03 pleth leg: back-timing at the measured ADC rate ───────────────────────────────────────
def test_back_time_pleth_steps_at_the_measured_rate_not_a_divided_span():
    """The step is 1/125.058 s per record. A span divided by the count would stretch a short reply,
    which is exactly what a capped 0x03 buffer delivers at the end of a drain."""
    rows = back_time_pleth([(10, 0), (20, 0), (30, 1)], 500.0)
    assert [r[0] for r in rows] == pytest.approx([500.0 - 2 / 125.058, 500.0 - 1 / 125.058, 500.0])
    assert [(r[1], r[2]) for r in rows] == [(10, 0), (20, 0), (30, 1)]


def test_back_time_pleth_empty_reply_is_empty():
    assert back_time_pleth([], 500.0) == []


def test_back_time_pleth_single_record_lands_at_arrival():
    assert back_time_pleth([(77, 0)], 500.0) == [(500.0, 77, 0)]


# ── locate_pleth_artifact: the pre-stated criterion, and the absences it refuses to call a 0 ───────
def _pleth_rows(before, after, buzz=100.0):
    rows = [(buzz - 0.5 + i * 0.001, v, 0) for i, v in enumerate(before)]
    rows += [(buzz + i * 0.001, v, 0) for i, v in enumerate(after)]
    return rows


def test_a_pleth_spread_after_the_buzz_is_detected():
    rep = locate_pleth_artifact(_pleth_rows(_FLAT, _SPREAD), 100.0)
    assert rep["detected"] is True
    assert rep["pleth_std_before"] == 0.0
    assert rep["pleth_std_after"] > 1
    assert rep["pleth_ratio"] == float("inf")


def test_a_flat_pleth_on_both_sides_is_not_called_an_artifact():
    rep = locate_pleth_artifact(_pleth_rows(_FLAT, _FLAT), 100.0)
    assert rep["detected"] is False
    assert rep["pleth_ratio"] == 1.0


def test_a_pleth_spread_that_doubles_under_the_absolute_floor_is_not_an_artifact():
    """The load-bearing control. Doubling alone is not enough: the criterion also asks for more than
    one ADC count of lift, so a waveform that wobbles twice as much inside the noise stays undetected.
    Without this clause the probe would report a buzz in any quiet baseline."""
    before = tuple([80, 80, 80, 81] * 5)
    after = tuple([80, 80, 82, 82] * 5)
    rep = locate_pleth_artifact(_pleth_rows(before, after), 100.0)
    assert rep["pleth_ratio"] >= 2
    assert rep["pleth_std_after"] <= rep["pleth_std_before"] + 1
    assert rep["detected"] is False


def test_a_pleth_window_holding_only_markers_is_inconclusive_and_counts_them():
    """A flagged 156 is a beat fiducial, never a sample of the waveform, so a window of markers has
    measured nothing. The report says so and names no 0 for the spread."""
    rows = [(99.9, 156, 1), (100.1, 80, 0), (100.2, 120, 0)]
    rep = locate_pleth_artifact(rows, 100.0)
    assert rep["detected"] is None
    assert rep["reason"] == "no unflagged pleth row on one side"
    assert rep["n_before"] == 0
    assert rep["markers_before"] == 1
    assert "pleth_std_before" not in rep


def test_a_marker_inside_a_full_window_leaves_the_spread_alone():
    """The same window with and without an isolated marker reports the same spread, which a value-blind
    σ could not do — 156 on a baseline of 80 is a large excursion."""
    plain = [(100.0 + i * 0.001, v, 0) for i, v in enumerate(_SPREAD)]
    marked = plain + [(100.05, 156, 1)]
    base = [(99.6 + i * 0.001, v, 0) for i, v in enumerate(_FLAT)]
    a = locate_pleth_artifact(base + plain, 100.0)
    b = locate_pleth_artifact(base + marked, 100.0)
    assert a["pleth_std_after"] == b["pleth_std_after"]
    assert b["markers_after"] == 1


def test_no_buzz_names_its_reason_for_the_pleth_too():
    rep = locate_pleth_artifact(_pleth_rows(_FLAT, _SPREAD), None)
    assert rep["detected"] is None
    assert rep["reason"] == "no buzz fired"


def test_a_pleth_window_with_nothing_after_the_buzz_is_inconclusive():
    rows = [(99.9, 80, 0), (99.95, 120, 0)]
    rep = locate_pleth_artifact(rows, 100.0)
    assert rep["detected"] is None
    assert rep["n_after"] == 0


# ── the two file paths and the writer ─────────────────────────────────────────────────────────────
def test_pleth_out_path_inserts_the_suffix_before_the_extension():
    assert pleth_out_path("buzz_fiducial.txt") == "buzz_fiducial_PLETH.txt"
    assert pleth_out_path("/srv/a.b/run.csv") == "/srv/a.b/run_PLETH.csv"


def test_pleth_out_path_with_no_extension_appends_the_suffix():
    assert pleth_out_path("buzzrun") == "buzzrun_PLETH"


def test_write_pleth_file_keeps_the_marker_in_its_own_column(tmp_path):
    path = str(tmp_path / "p.txt")
    write_pleth_file(path, [(1_700_000_000.25, 80, 0), (1_700_000_000.26, 156, 1)])
    lines = open(path).read().splitlines()
    assert lines[0] == "Phone timestamp;sensor timestamp [ns];pleth;beat marker"
    assert lines[1].endswith(";;80;0")
    assert lines[2].endswith(";;156;1")
    assert re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3};", lines[1])


# ── the session: which opcodes each mode polls, and the null a mode nobody asked for reports ──────
def test_pleth_mode_polls_0x03_only_and_writes_one_file(tmp_path, monkeypatch, capsys):
    ring = _Ring()
    _install(monkeypatch, ring)
    out = str(tmp_path / "b.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, out, False, "pleth")) == 0
    txt = capsys.readouterr().out
    assert oxyii.OP_SAMPLES_A in ring.writes
    assert oxyii.OP_RT_PPG not in ring.writes
    assert "streams: raw=None pleth=" in txt
    assert "BUZZ ARTIFACT in the 0x03 pleth" in txt
    assert open(str(tmp_path / "b_PLETH.txt")).read().count("\n") > 1
    assert not (tmp_path / "b.txt").exists(), "a raw file nobody polled must not be written"


def test_both_mode_polls_both_opcodes_and_writes_two_files(tmp_path, monkeypatch, capsys):
    """One buzz, two records. The row this unit serves asks for both streams on one worn finger, and a
    separate run per stream would fire a separate buzz."""
    ring = _Ring()
    _install(monkeypatch, ring)
    out = str(tmp_path / "b.txt")
    found: dict = {}
    assert _run(probe.main("MAC", 1.0, 2.0, out, False, "both", None, None, found)) == 0
    assert sorted(found) == ["pleth", "raw"]  # the exit code reads these
    txt = capsys.readouterr().out
    assert oxyii.OP_SAMPLES_A in ring.writes and oxyii.OP_RT_PPG in ring.writes
    assert "streams: raw=80 pleth=80" in txt
    assert "BUZZ ARTIFACT in motion" in txt and "BUZZ ARTIFACT in the 0x03 pleth" in txt
    assert (tmp_path / "b.txt").exists() and (tmp_path / "b_PLETH.txt").exists()


def test_the_default_mode_polls_no_0x03_and_reports_the_pleth_as_null(tmp_path, monkeypatch, capsys):
    ring = _Ring()
    _install(monkeypatch, ring)
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    txt = capsys.readouterr().out
    assert oxyii.OP_SAMPLES_A not in ring.writes
    assert "streams: raw=80 pleth=None" in txt, "an unpolled stream reads null, never 0"


def test_a_pleth_run_with_no_replies_is_inconclusive_and_not_a_zero_spread(tmp_path, monkeypatch, capsys):
    _install(monkeypatch, _Ring(answers=False))
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"), False, "pleth")) == 0
    txt = capsys.readouterr().out
    assert "pleth artifact: inconclusive" in txt
    assert "streams: raw=None pleth=0" in txt


def test_a_flat_pleth_session_reports_no_artifact_rather_than_refusing(tmp_path, monkeypatch, capsys):
    _install(monkeypatch, _Ring(pleth_before_buzz=_FLAT, pleth_after_buzz=_FLAT))
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"), False, "pleth")) == 0
    assert "no clear pleth artifact" in capsys.readouterr().out


def test_an_explicit_pleth_path_is_used_verbatim(tmp_path, monkeypatch, capsys):
    _install(monkeypatch, _Ring())
    named = str(tmp_path / "chosen.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"), False, "pleth", named)) == 0
    assert named in capsys.readouterr().out
    assert open(named).read().startswith("Phone timestamp")


def test_the_cli_offers_the_stream_choices_and_the_pleth_path():
    src = module_source("probe_buzz_fiducial.py")
    assert '"--stream", choices=STREAMS' in src
    assert '"--out-pleth"' in src
    assert probe.STREAMS == ("raw", "pleth", "both")


# ── the pleth windows: every edge the mutation gate asks about ─────────────────────────────────────
def test_the_default_pleth_window_is_one_second_wide():
    """A row 1.5 s out lies outside the default window. The default is part of the criterion, so a
    wider one would quietly judge a different span of signal."""
    rows = [(98.5, 80, 0), (99.5, 80, 0), (100.5, 80, 0), (101.5, 80, 0)]
    rep = locate_pleth_artifact(rows, 100.0)
    assert (rep["n_before"], rep["n_after"]) == (1, 1)


def test_each_pleth_window_edge_falls_on_the_stated_side():
    """The window is `[buzz - w, buzz)` before and `[buzz, buzz + w)` after. A row at the buzz instant
    belongs to the after window, and one at `buzz + w` belongs to neither."""
    rows = [(99.0, 80, 0), (99.5, 80, 0), (100.0, 80, 0), (100.5, 80, 0), (101.0, 80, 0)]
    rep = locate_pleth_artifact(rows, 100.0)
    assert (rep["n_before"], rep["n_after"]) == (2, 2)


def test_the_spread_reads_the_sample_column_and_the_ratio_stays_finite():
    """Exact values, so a spread read off the marker column, a square root turned into a halving, or a
    ratio that gives up and reports infinity each change the numbers rather than the verdict."""
    rep = locate_pleth_artifact(_pleth_rows((80, 81), (80, 120)), 100.0)
    assert rep["pleth_std_before"] == 0.5
    assert rep["pleth_std_after"] == 20.0
    assert rep["pleth_ratio"] == 40.0
    assert rep["detected"] is True


def test_a_flat_baseline_with_a_tiny_lift_is_infinite_and_still_refused():
    """Absence of a baseline spread is not a small baseline spread. The ratio reports infinity, and the
    absolute-lift clause still refuses, because 0.5 of an ADC count is not a buzz."""
    rep = locate_pleth_artifact(_pleth_rows((80, 80), (80, 81)), 100.0)
    assert rep["pleth_ratio"] == float("inf")
    assert rep["detected"] is False


def test_a_spread_that_exactly_doubles_with_a_real_lift_is_detected():
    """The threshold is `>=`, so the exact double counts. Three ADC counts of lift carry it."""
    rep = locate_pleth_artifact(_pleth_rows((78, 82), (76, 84)), 100.0)
    assert (rep["pleth_std_before"], rep["pleth_std_after"]) == (2.0, 4.0)
    assert rep["pleth_ratio"] == 2.0
    assert rep["detected"] is True


def test_a_lift_of_exactly_one_count_is_refused_though_the_spread_doubled():
    """The lift clause is strict. A spread that doubles from 1.0 to 2.0 lifts by exactly one count, and
    one count is the noise this probe lives in."""
    rep = locate_pleth_artifact(_pleth_rows((79, 81), (78, 82)), 100.0)
    assert rep["pleth_ratio"] == 2.0
    assert rep["detected"] is False


def test_a_lift_between_one_and_two_counts_is_detected():
    """The floor sits at one count, not two. A 1.5-count lift over a doubled spread is a detection."""
    rep = locate_pleth_artifact(_pleth_rows((79, 81), (77, 77, 82, 82)), 100.0)
    assert (rep["pleth_std_before"], rep["pleth_std_after"]) == (1.0, 2.5)
    assert rep["detected"] is True


def test_a_marker_beside_plain_rows_is_counted_once_in_the_full_report():
    rows = [(99.3, 80, 0), (99.4, 81, 0), (99.5, 156, 1), (100.1, 80, 0), (100.2, 120, 0)]
    rep = locate_pleth_artifact(rows, 100.0)
    assert (rep["n_before"], rep["markers_before"]) == (2, 1)
    assert (rep["n_after"], rep["markers_after"]) == (2, 0)


def test_a_refusal_counts_the_markers_it_saw_before_the_buzz():
    """One side holds rows, the other holds none. The report still names how many of the rows it did
    see were markers, because that count is what says whether the window was signal or fiducials."""
    rows = [(99.3, 80, 0), (99.4, 81, 0), (99.5, 156, 1)]
    rep = locate_pleth_artifact(rows, 100.0)
    assert rep["detected"] is None
    assert (rep["n_before"], rep["markers_before"]) == (2, 1)
    assert (rep["n_after"], rep["markers_after"]) == (0, 0)


def test_a_refusal_counts_the_markers_it_saw_after_the_buzz():
    rows = [(100.1, 80, 0), (100.2, 81, 0), (100.3, 156, 1)]
    rep = locate_pleth_artifact(rows, 100.0)
    assert rep["detected"] is None
    assert (rep["n_after"], rep["markers_after"]) == (2, 1)
    assert (rep["n_before"], rep["markers_before"]) == (0, 0)


# ── the writer's stamp, to the millisecond ─────────────────────────────────────────────────────────
def test_the_pleth_stamp_reads_the_rows_own_host_second(tmp_path):
    """The whole stamp, against a host second with an odd integer part and a fraction near one. A stamp
    taken from the clock of the moment, a fraction scaled by the wrong factor, or a modulus of two
    instead of one each move these characters."""
    path = str(tmp_path / "p.txt")
    write_pleth_file(path, [(1_700_000_001.9991, 80, 0)])
    assert open(path).read().splitlines()[1] == "2023-11-14T22:13:21.999;;80;0"


# ── the session's own cadence, boundaries and order ────────────────────────────────────────────────
def test_the_session_sleeps_the_handshake_and_the_poll_cadence(tmp_path, monkeypatch):
    """Every sleep the run awaits, in order: two handshake settles of 0.3 s, then 0.2 s per poll. The
    poll cadence sets how finely the arrival clock dates a reply, so it is part of the measurement."""
    ring = _Ring()
    _install(monkeypatch, ring)
    _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt")))
    assert ring.sleeps == [0.3, 0.3, 0.2, 0.2, 0.2, 0.2]


def test_the_buzz_fires_on_the_poll_that_reaches_pre_exactly(tmp_path, monkeypatch, capsys):
    """`elapsed >= pre`, not `>`. A box that lands exactly on the pre-roll must fire there, or the
    baseline window grows by one poll and the operator is told a time the ring did not buzz at."""
    _install(monkeypatch, _Ring())
    assert _run(probe.main("MAC", 0.5, 2.0, str(tmp_path / "b.txt"))) == 0
    assert "(0.5s in)" in capsys.readouterr().out


def test_the_run_stops_on_the_poll_that_reaches_the_whole_span(tmp_path, monkeypatch, capsys):
    """`elapsed >= pre + post`, not `>`. Two polls cover a 2 s span here, and a third would hold the
    ring on the live link past the window the operator asked for."""
    _install(monkeypatch, _Ring())
    assert _run(probe.main("MAC", 1.0, 1.0, str(tmp_path / "b.txt"))) == 0
    assert "streams: raw=40 pleth=None" in capsys.readouterr().out


def test_each_capture_line_names_its_count_its_span_and_its_file(tmp_path, monkeypatch, capsys):
    """The operator reads the span back from the probe. A span printed as a difference rather than a
    sum would read 1 s off a 3 s capture, and nothing else on the console would contradict it."""
    _install(monkeypatch, _Ring())
    out = str(tmp_path / "b.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, out, False, "both")) == 0
    txt = capsys.readouterr().out
    assert f"captured 80 raw samples over 3s → {out}" in txt
    assert f"captured 80 pleth samples over 3s → {str(tmp_path / 'b_PLETH.txt')}" in txt


def test_the_pleth_file_is_written_in_host_time_order(tmp_path, monkeypatch):
    """Replies arrive in poll order and each back-times into its own span, so the file must ascend on
    the host clock. A file ordered by sample value would read as a waveform nobody recorded."""
    _install(monkeypatch, _Ring())
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"), False, "pleth")) == 0
    stamps = [ln.split(";")[0] for ln in open(str(tmp_path / "b_PLETH.txt")).read().splitlines()[1:]]
    assert len(stamps) == 80
    assert stamps == sorted(stamps)


def test_a_tie_on_the_host_clock_keeps_the_arrival_order(tmp_path, monkeypatch):
    """Two replies stamped at one instant must stay in the order they arrived. A sort that falls back
    to the whole record orders them by channel value instead, which puts a later reply first."""
    ring = _Ring(motion_before_buzz=50, motion_after_buzz=1, pleth_before_buzz=(120,) * 20, pleth_after_buzz=(80,) * 20)
    _install(monkeypatch, ring)
    monkeypatch.setattr(probe, "wall", lambda: 1000.5)
    out = str(tmp_path / "b.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, out, False, "both")) == 0
    assert open(out).read().splitlines()[1].endswith(";50")
    assert open(str(tmp_path / "b_PLETH.txt")).read().splitlines()[1].endswith(";120;0")


def test_a_frame_that_decodes_to_nothing_is_skipped(tmp_path, monkeypatch, capsys):
    """A damaged frame reaches the notify filter as None. The filter reads the opcode only after it has
    a frame, so the run drops that reply and keeps every good one."""
    ring = _Ring(corrupt_first=True)
    _install(monkeypatch, ring)
    assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"))) == 0
    assert ring.corrupted is True
    assert "streams: raw=80 pleth=None" in capsys.readouterr().out


def test_the_rtc_push_settles_before_the_first_poll(tmp_path, monkeypatch):
    """The 0xC0 write gets its own 0.3 s settle, like the two handshake writes. Polling the ring while
    it stores a new RTC would date the first reply against a clock in motion."""
    ring = _Ring()
    _install(monkeypatch, ring)
    _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"), sync=True))
    assert ring.sleeps == [0.3, 0.3, 0.3, 0.2, 0.2, 0.2, 0.2]


def test_the_ppg2w_file_writes_the_absent_device_clock_blank_never_0(tmp_path):
    """API sweep, 2026-12-13 — probe_buzz_fiducial.py `write_ppg2w_file`, the sensor-timestamp field.

    The ring's raw 0x05 buffer carries no device clock; these rows are back-timed from host arrival.
    A literal 0 in `sensor timestamp [ns]` is an in-range value for a ns counter, so a reader cannot
    tell it from a device clock that read zero. The daemon's own PPG2W writer leaves the field BLANK
    for this stream, and the probe's file, written in that column format, must do the same."""
    path = str(tmp_path / "b.txt")
    probe.write_ppg2w_file(path, back_time([(1, 2, 3)], 100.0))
    lines = open(path).read().splitlines()
    assert lines[0] == "Phone timestamp;sensor timestamp [ns];channel 0;channel 1;motion"
    assert lines[1] == "1970-01-01T00:01:40.000;;1;2;3"
    assert lines[1].split(";")[1] == "", "an unmeasured device clock is absent, never 0"


def test_the_ppg2w_file_writes_the_host_milliseconds_truncated_to_three_digits(tmp_path):
    path = str(tmp_path / "ms.txt")
    probe.write_ppg2w_file(path, [(100.5, 1, 2, 3), (100.9995, 4, 5, 6)])
    lines = open(path).read().splitlines()
    assert lines[1] == "1970-01-01T00:01:40.500;;1;2;3"
    assert lines[2] == "1970-01-01T00:01:40.999;;4;5;6"  # truncated, never rounded up to a fourth digit


def test_the_session_spreads_each_later_raw_reply_over_the_gap_since_the_previous(tmp_path, monkeypatch):
    """The loop hands `back_time` the arrival of the PREVIOUS raw reply. The first reply has none, so
    its 20 records share one stamp. Each later reply spreads its 20 records evenly up to its own
    arrival, so it gives 20 distinct stamps and no stamp at or before the previous arrival. A loop
    that passes no previous arrival, or forgets it, stamps every reply at one instant."""
    ring = _Ring()
    _install(monkeypatch, ring, wall_start=1000.0)
    out = str(tmp_path / "b.txt")
    assert _run(probe.main("MAC", 1.0, 2.0, out)) == 0
    epochs = [_stamp_epoch(ln.split(";")[0]) for ln in open(out).read().splitlines()[1:]]
    replies = [epochs[i : i + 20] for i in range(0, len(epochs), 20)]
    assert len(replies) == 4
    assert len(set(replies[0])) == 1, "a first reply has no previous arrival to spread over"
    for prev, cur in zip(replies, replies[1:], strict=False):
        assert len(set(cur)) == 20, cur
        assert cur == sorted(cur)
        assert min(cur) > max(prev), (prev[-1], cur[0])


# ── the radio option ──────────────────────────────────────────────────────────────────────────────


def test_a_named_radio_reaches_the_client_and_no_name_pins_nothing(tmp_path, monkeypatch):
    for adapter, want in (
        ("hci2", {"timeout": 25.0, "bluez": {"adapter": "hci2"}}),
        (None, {"timeout": 25.0}),
    ):
        ring = _Ring()
        _install(monkeypatch, ring)
        assert _run(probe.main("MAC", 1.0, 2.0, str(tmp_path / "b.txt"), adapter=adapter)) == 0
        assert ring.ctor == ("MAC", want)


@pytest.mark.parametrize("more, want", [(["--adapter", "hci2"], {"adapter": "hci2"}), ([], None)])
def test_the_command_line_hands_the_radio_to_the_client(monkeypatch, tmp_path, capsys, more, want):
    """The whole script runs up to its connect, so a flag that `main` never receives fails here."""
    seen = []

    class _Stop(Exception):
        pass

    def _client(addr, **kw):
        seen.append((addr, kw.get("bluez")))
        raise _Stop(addr)

    monkeypatch.setattr("bleak.BleakClient", _client)
    monkeypatch.setattr("link_guard.require_free_link", lambda exit_code: None)
    monkeypatch.setattr("sys.argv", ["probe_buzz_fiducial.py", "--address", "MAC", "--out", str(tmp_path / "o"), *more])
    with pytest.raises(SystemExit) as e:
        runpy.run_path(probe.__file__, run_name="__main__")
    assert e.value.code == 2 and seen == [("MAC", want)]
    said = capsys.readouterr()
    assert "no result: _Stop." in said.err and "MAC" not in said.out + said.err  # no address in a refusal


# the list for each tool: flags, output files, exit codes, self-test


def test_the_self_test_prints_its_count_and_opens_no_link(monkeypatch, capsys):
    monkeypatch.setattr(probe, "require_free_link", None)
    assert probe.cli(["--selftest"]) == 0
    assert capsys.readouterr().out == "selftest: 55 legs, 0 red\n"


def _cli(monkeypatch, tmp_path, found, *more):
    """The command with a made-up session that finds `found`; `asked` holds what `main` received."""
    asked = []

    async def session(*a):
        asked.append(a[:-1])
        a[-1].update({k: {"detected": v} for k, v in found.items()})
        return 0

    monkeypatch.setattr(probe, "main", session)
    monkeypatch.setattr(probe, "require_free_link", lambda exit_code: None)
    return probe.cli(["--address", "MAC", "--out", str(tmp_path / "o.txt"), *more]), asked


@pytest.mark.parametrize("found, rc", [({"raw": True}, 0), ({"raw": False}, 1), ({"raw": None}, 2), ({}, 2)])
def test_the_exit_code_is_the_finding(monkeypatch, tmp_path, capsys, found, rc):
    got, asked = _cli(monkeypatch, tmp_path, found)
    assert got == rc
    assert asked == [("MAC", 5.0, 10.0, str(tmp_path / "o.txt"), False, "raw", None, None)]
    assert capsys.readouterr().out == "input: the ring, stream raw\n"


def test_an_output_that_exists_is_refused_before_the_link(monkeypatch, tmp_path, capsys):
    old = tmp_path / "o_PLETH.txt"
    old.write_text("old")
    assert _cli(monkeypatch, tmp_path, {"raw": True}) == (0, [_ANY])  # the raw stream writes no pleth file
    assert _cli(monkeypatch, tmp_path, {"raw": True}, "--stream", "both") == (2, [])
    assert "o_PLETH.txt exists. Give another name, or --replace" in capsys.readouterr().err
    assert old.read_text() == "old"
    assert _cli(monkeypatch, tmp_path, {"pleth": True}, "--stream", "pleth", "--replace")[0] == 0
    same = ["--stream", "both", "--out-pleth", str(tmp_path / "o.txt")]
    assert _cli(monkeypatch, tmp_path, {}, *same, "--replace") == (2, [])
    assert "the two streams have one file name" in capsys.readouterr().err


class _Any:
    def __eq__(self, _other):
        return True


_ANY = _Any()


def test_a_held_link_exits_2_before_the_session(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr("link_guard.daemon_holds_link", lambda *_a: True)
    with pytest.raises(SystemExit) as e:
        probe.cli(["--address", "MAC", "--out", str(tmp_path / "o.txt")])
    assert e.value.code == 2


def test_the_help_names_each_flag(monkeypatch, capsys):
    monkeypatch.setenv("COLUMNS", "200")
    monkeypatch.setenv("NO_COLOR", "1")
    with pytest.raises(SystemExit) as e:
        probe.arguments(["--help"])
    said = " ".join(capsys.readouterr().out.split())
    assert e.value.code == 0
    for words in (
        "One buzz of the ring, in its own optical stream",
        "the 0x05 file",
        "push 0xC0 SET_UTC_TIME (host→ring RTC) before capture",
        "which optical buffer to poll",
        "the 0x03 file; derived from --out when absent",
        "hciN, the radio to use; the BlueZ default when absent",
        "write over an existing output file",
    ):
        assert words in said


def test_the_command_line_refuses_what_it_cannot_use(capsys):
    need = ["--address", "x", "--out", "o"]
    a = probe.arguments([*need, "--pre", "2", "--post", "3"])
    assert (a.pre, a.post) == (2.0, 3.0)
    for argv in (need[2:], [*need, "--pre", "nan"], [*need, "--post", "nan"], [*need, "--stream", "x"]):
        with pytest.raises(SystemExit) as e:
            probe.arguments(argv)
        assert e.value.code == 2


@pytest.mark.parametrize("stream, want", [("raw", ["o.t"]), ("pleth", ["o_PLETH.t"]), ("both", ["o.t", "o_PLETH.t"])])
def test_the_files_of_each_stream(stream, want):
    assert probe.outputs(probe.arguments(["--address", "x", "--out", "o.t", "--stream", stream])) == want


def test_the_session_gets_the_pleth_file_and_the_radio(monkeypatch, tmp_path):
    other = str(tmp_path / "p.txt")
    rc, asked = _cli(monkeypatch, tmp_path, {"raw": True}, "--out-pleth", other, "--adapter", "hci1")
    assert rc == 0 and asked[0][-2:] == (other, "hci1")


def test_a_lost_link_is_exit_2_with_the_class_of_the_error_only(monkeypatch, tmp_path, capsys):
    async def lost(*_a):
        raise ConnectionError("MAC")

    monkeypatch.setattr(probe, "main", lost)
    monkeypatch.setattr(probe, "require_free_link", lambda exit_code: None)
    assert probe.cli(["--address", "MAC", "--out", str(tmp_path / "o")]) == 2
    assert capsys.readouterr().err == "no result: ConnectionError. A line above says if the buzz fired.\n"
