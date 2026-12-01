# tepna-capture — tests/test_probe_buzz_fiducial.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# `probe_buzz_fiducial` — fire ONE commanded 0x83 into the ring's own raw 0x05 stream and locate the
# artifact (O2RING-BUZZ-FIDUCIAL §3 step 1; ran live 2026-08-19: motion 0→6.88, ~1.1 s wide). The
# decision logic is pure (back_time / locate_artifact) and the session loop runs against a fake ring
# through the real oxyii encode/Reassembler/decode path. The load-bearing control is
# `test_flat_motion_is_not_called_an_artifact`: without it the probe would "detect" the buzz in any
# noise and its verdict would be worthless — same discriminator discipline as the RTC probe's counter
# control.

import asyncio
import calendar
import re
import time as _time

import pytest

import oxyii
import probe_buzz_fiducial as probe
from _srcscan import module_source
from probe_buzz_fiducial import back_time, locate_artifact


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


# ── back_time: the daemon's arrival back-timing, reproduced ─────────────────────────────────────────
def test_back_time_spreads_records_across_the_span():
    bt = back_time(_recs(5, 0), 100.0, 1.0)
    assert len(bt) == 5
    assert abs(bt[-1][0] - 100.0) < 1e-9  # last record at arrival
    assert abs(bt[0][0] - 99.0) < 1e-9  # earliest one span before it


def test_back_time_empty_buffer_is_empty():
    assert back_time([], 100.0) == []


def test_back_time_single_record_lands_at_arrival():
    bt = back_time(_recs(1, 3), 50.0, 1.0)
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

    def __init__(self, motion_after_buzz=30, answers=True):
        self.buzzed = False
        self.motion_after_buzz = motion_after_buzz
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
            mo = self.motion_after_buzz if self.buzzed else 0
            self.notify(0, oxyii.encode(oxyii.OP_RT_PPG, _rt_payload(_recs(20, mo)), frame[4]))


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
    assert "require_free_link()" in src


def test_a_decoy_frame_is_filtered_not_collected(tmp_path, monkeypatch, capsys):
    """A stray reply for a different opcode (the ring interleaves 0x04 live frames) must not be
    swallowed into the raw-sample stream — the notify filter keeps only 0x05."""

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
def test_back_time_two_records_are_one_whole_span_apart():
    """A one-buffer reply of two records is rare and legal. `max(n - 1, 1)` is the step's divisor: at a
    floor of 2 the pair lands half a span apart and both back-times are wrong."""
    assert [r[0] for r in back_time(_recs(2, 0), 100.0, 1.0)] == [99.0, 100.0]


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
    assert all(ln.split(";")[1] == "0" for ln in lines[1:]), "no device stamp is fabricated for a 0x05 buffer"
