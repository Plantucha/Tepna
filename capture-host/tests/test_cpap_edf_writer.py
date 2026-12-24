# tepna-capture — tests/test_cpap_edf_writer.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""EdfSink — the live BLE StreamData → BRP.edf-on-disk sink.

The two invariants worth their own tests are QUARANTINE (an unpinned-flow-scale file must not land where
the harvest/CPAPDex chain ingests it as therapy data) and the device-clock start (verbatim, never
host-corrected or fabricated). The rest pins the accumulate→build→atomic-write path against the
byte-accurate cpap_edf builder proven in #1669.
"""

import logging
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import cpap_edf  # noqa: E402
import cpap_edf_writer as W  # noqa: E402
import pytest  # noqa: E402

SERIAL = "23211234567"


def _first_difference(got, want):
    """The first index where two long sequences differ, or None. With `CI` in the environment, pytest
    prints the full diff of a failed `==`. On a whole EDF that diff ran for more than a minute, so the
    mutation gate read the failed test as a timeout."""
    if got == want:
        return None
    return next((i for i, (a, b) in enumerate(zip(got, want)) if a != b), min(len(got), len(want)))


@pytest.fixture(autouse=True)
def _tz_guard():
    """Restore the process timezone after any test that sets TZ — monkeypatch restores the env var but not
    the C library's tzset() state, which would otherwise leak into a later zoned-stamp test."""
    orig = os.environ.get("TZ")
    yield
    if orig is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = orig
    time.tzset()


def _batch(start, flow, press):
    return {
        "start_time": start,
        "interval_ms": 40,
        "channels": {"PatientFlow": list(flow), "MaskPressure": list(press)},
    }


def _feed(sink, batch):
    """One batch, then wait for the `.part` rewrite that it may have started."""
    sink.on_batch(batch)
    sink.settle()


def _run(sink, n_seconds, start="2026-08-23T22:15:03", flow=0.1, press=5.0):
    """Feed `n_seconds` of 25 Hz batches (one batch = one second = 25 samples) and close."""
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    for _ in range(n_seconds):
        sink.on_batch(_batch(start, [flow] * 25, [press] * 25))
    sink.close()


# ── QUARANTINE ────────────────────────────────────────────────────────────────────────────────────────
def test_an_UNVERIFIED_flow_scale_is_QUARANTINED_outside_the_ingest_root(tmp_path):
    """⚠️ THE BINDING INVARIANT. The StreamData PatientFlow physical scale (L/s vs L/min) is not yet
    pinned, and a 60x-off flow that still parses cleanly is the 'valid-looking file, wrong data' class
    this repo keeps paying for. So the DEFAULT (flow_scale_verified False) writes under a PENDING subtree
    that is NOT under the harvest ingest root — CPAPDex cannot read it as therapy data."""
    out = tmp_path / "cpap-ble"
    sink = W.EdfSink(str(out), SERIAL)  # default: unverified
    _run(sink, 61)
    assert os.path.sep + W.EdfSink.PENDING + os.path.sep in sink.path, "must be under PENDING"
    ingest_root = str(tmp_path / "captures" / "cpap")  # where the SD-card harvest lands
    assert not sink.path.startswith(ingest_root), "an unpinned file must not enter the ingest set"
    assert os.path.exists(sink.path)


def test_a_VERIFIED_flow_scale_writes_to_the_committed_root_not_PENDING(tmp_path):
    """The mirror image: once the factor is pinned, flow_scale_verified True routes to the committed root,
    so the quarantine is a gate that actually opens rather than a permanent detour."""
    out = tmp_path / "cpap-ble"
    sink = W.EdfSink(str(out), SERIAL, flow_scale_verified=True)
    _run(sink, 61)
    assert os.path.sep + W.EdfSink.PENDING + os.path.sep not in sink.path
    assert sink.path.startswith(str(out))


def test_unverified_is_the_DEFAULT(tmp_path):
    """A caller that forgets the flag gets the SAFE behavior — the quarantine is opt-out, not opt-in."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    assert sink._verified is False


# ── DEVICE CLOCK (verbatim, validated, never fabricated) ────────────────────────────────────────────────
def test_an_UNZONED_device_stamp_is_taken_verbatim(tmp_path, monkeypatch):
    """An unzoned stamp is already floating LOCAL civil (the zone-free convention the SD-card BRP.edf uses),
    so it is written verbatim — no timezone conversion. TZ is pinned off UTC: on a UTC runner a writer
    that read the stamp as UTC and converted it gives the same digits."""
    monkeypatch.setenv("TZ", "XXX5")
    time.tzset()
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(sink, 2, start="2026-01-05T03:07:09")
    edf = cpap_edf.read_edf(open(sink.path, "rb").read())
    assert edf.startdate == "05.01.26" and edf.starttime == "03.07.09"
    assert sink.path.endswith("20260105_030709_BRP.edf")


def test_a_ZONED_UTC_stamp_is_RESOLVED_to_local_civil(tmp_path, monkeypatch):
    """⚠️ THE CLOCK FIX (2026-08-23). The device's live StreamData stamp is UTC ('…Z'), but the SD card and
    OSCAR use local civil — writing UTC verbatim mis-dates the EDF by the offset (measured: 4 h EDT). A
    zoned stamp is converted to the box's local civil time. TZ pinned to UTC-5 → 18:47:42Z becomes 13:47:42."""
    monkeypatch.setenv("TZ", "XXX5")  # POSIX: std name XXX, 5 h WEST of UTC (fixed, no DST)
    time.tzset()
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(sink, 2, start="2026-08-23T18:47:42.000Z")
    edf = cpap_edf.read_edf(open(sink.path, "rb").read())
    assert edf.starttime == "13.47.42", "18:47:42 UTC rendered in UTC-5 local civil"
    assert edf.startdate == "23.08.26"
    assert sink.path.endswith("20260823_134742_BRP.edf")


def test_a_ZONED_offset_stamp_is_also_resolved_to_local(tmp_path, monkeypatch):
    """A ±HH:MM offset is a real instant too, resolved the same way: 20:47:42+02:00 = 18:47:42 UTC =
    13:47:42 in UTC-5."""
    monkeypatch.setenv("TZ", "XXX5")
    time.tzset()
    assert W._start_components("2026-08-23T20:47:42+02:00") == (2026, 8, 23, 13, 47, 42)


def test_Z_stamp_in_UTC_timezone_is_a_noop_conversion(tmp_path, monkeypatch):
    """The conversion degenerates cleanly: a Z stamp with the box itself on UTC keeps its components."""
    monkeypatch.setenv("TZ", "UTC0")
    time.tzset()
    assert W._start_components("2026-08-23T18:47:42Z") == (2026, 8, 23, 18, 47, 42)


def test_an_unparseable_start_REFUSES_rather_than_fabricating_a_date(tmp_path):
    """Clock Contract §2.6 — a missing/garbage stamp is null, never now(). The sink raises rather than
    dating the night with the host clock."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    sink.open({}, 25.0)
    with pytest.raises(ValueError, match="unparseable"):
        sink.on_batch(_batch("not-a-timestamp", [0.1] * 25, [5.0] * 25))


def test_a_missing_start_time_is_refused_not_dated_from_the_host(tmp_path):
    """A batch with no start_time at all (None) is the same honesty case as a garbage one — refuse,
    never fall back to the host clock."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    sink.open({}, 25.0)
    with pytest.raises(ValueError, match="unparseable"):
        sink.on_batch({"interval_ms": 40, "channels": {"PatientFlow": [0.1] * 25}})


def test_an_out_of_range_stamp_is_refused_not_silently_rolled(tmp_path):
    """§2.7 — Date-style rolling (month 13 → next Jan) fabricates a wrong instant. A calendar-invalid
    stamp is refused."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    sink.open({}, 25.0)
    with pytest.raises(ValueError):
        sink.on_batch(_batch("2026-02-30T25:99:00.000Z", [0.1] * 25, [5.0] * 25))


def test_24_00_00_end_of_day_rolls_to_next_day(monkeypatch):
    """The one legal ISO overflow (§2.7): 24:00:00 → 00:00:00 the next calendar day, applied BEFORE the
    timezone resolution (TZ=UTC here so the conversion is a no-op and the roll is what's under test)."""
    monkeypatch.setenv("TZ", "UTC0")
    time.tzset()
    assert W._start_components("2026-08-23T24:00:00Z") == (2026, 8, 24, 0, 0, 0)


# ── §2 OBSERVED INTERVAL (the device's OWN interval_ms, validated once) ─────────────────────────────────
def _batch_iv(start, iv, flow=0.1, press=5.0):
    """A one-second batch carrying an explicit interval_ms (the device's OWN reported rate). iv=None omits
    the field entirely — the shape as11_pull yields when a StreamData notification has no intervalMs."""
    b = _batch(start, [flow] * 25, [press] * 25)
    if iv is None:
        b.pop("interval_ms")
    else:
        b["interval_ms"] = iv
    return b


def test_a_batch_without_interval_ms_skips_the_check_and_still_writes(tmp_path, caplog):
    """§2 — a batch that omits interval_ms carries no rate to validate; the check is simply skipped (it stays
    unchecked, no warning) and the capture proceeds. Absence of the field is not an error."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 25.0)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        for _ in range(61):
            sink.on_batch(_batch_iv("2026-08-23T22:15:03", None))
        sink.close()
    assert sink._interval_checked is False, "no interval_ms ever seen → nothing validated"
    assert not [r for r in caplog.records if "observed interval" in r.getMessage()]
    assert os.path.exists(sink.path)


def test_the_expected_40ms_interval_is_silent(tmp_path, caplog):
    """§2 — the happy path: the device reports the expected 40 ms, so nothing is warned. (The default
    _batch already carries interval_ms=40; this pins the silence explicitly.)"""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(sink, 2, start="2026-08-23T22:15:03")
    assert sink._interval_checked is True
    assert not [r for r in caplog.records if "observed interval" in r.getMessage()]


def test_a_zero_interval_is_treated_as_no_valid_interval(tmp_path, caplog):
    """§2 boundary — interval_ms=0 is not a valid rate (0 Hz), so `iv > 0` rejects it: the check stays
    unrun (no fabricated 0 vs 40 warn) exactly as an absent interval would. Pins the `> 0` lower bound —
    a `>= 0` would accept 0 and warn spuriously."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 25.0)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        for _ in range(3):
            sink.on_batch(_batch_iv("2026-08-23T22:15:03", 0))
        sink.close()
    assert sink._interval_checked is False, "0 ms is not a valid interval — nothing validated"
    assert not [r for r in caplog.records if "observed interval" in r.getMessage()]


def test_the_default_record_length_is_60_seconds(tmp_path):
    """The EdfSink default packs 60 s (1500 samples at 25 Hz) per data record — pinned via the Flow
    signal's samples-per-record so the `record_seconds=60` default cannot drift unseen."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    _run(sink, 120)
    edf = cpap_edf.read_edf(open(sink.path, "rb").read())
    assert edf.signals[0].spr == 60 * 25, "default record must hold 60 s of 25 Hz flow (1500 samples)"


# ── ACCUMULATE → BUILD → ATOMIC WRITE ───────────────────────────────────────────────────────────────────
def test_two_batches_produce_a_readable_bit_accurate_BRP(tmp_path):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(sink, 120)  # two whole 60 s records
    edf = cpap_edf.read_edf(open(sink.path, "rb").read())
    assert [s.label.strip() for s in edf.signals] == ["Flow.40ms", "Press.40ms", "Crc16"]
    assert edf.n_records == 2


def test_the_flow_conversion_is_injectable_and_applied(tmp_path):
    """The unit factor lives at ONE tap. A /60 conversion (the L/min→L/s hypothesis) must reach the
    written physical samples — this is the seam the pinned factor plugs into."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_to_lps=lambda v: v / 60.0)
    _run(sink, 60, flow=60.0)  # 60 L/min in → 1.0 L/s stored
    edf = cpap_edf.read_edf(open(sink.path, "rb").read())
    flow = edf.signals[0]
    # digital→physical round-trip of the first sample; 1.0 L/s within one quantum of the ±2/3 range
    phys = cpap_edf._digital(1.0, -2.0, 3.0, -1000, 1500)
    assert flow.samples[0] == phys


def test_the_final_name_only_appears_after_close_atomic(tmp_path):
    """During capture only a .part exists; the final path is os.replace'd into being on close, so a
    reader never sees a half-written EDF under the real name."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    sink.open({}, 25.0)
    for _ in range(61):
        _feed(sink, _batch("2026-08-23T22:15:03.000Z", [0.1] * 25, [5.0] * 25))
    assert os.path.exists(sink.path + ".part"), "the .part carries the in-progress capture"
    assert not os.path.exists(sink.path), "the final name must not exist mid-capture"
    sink.close()
    assert os.path.exists(sink.path) and not os.path.exists(sink.path + ".part")


def test_a_double_close_is_a_noop(tmp_path):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(sink, 2)
    first = os.path.getmtime(sink.path)
    sink.close()  # must not raise or rewrite
    assert os.path.getmtime(sink.path) == first


def test_a_session_that_never_streamed_writes_no_file(tmp_path):
    """A stream that opened but delivered nothing must not leave an empty EDF — no start, no file."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    sink.open({}, 25.0)
    sink.close()
    assert sink.path is None


def test_a_batch_carrying_ONE_channel_is_skipped_for_BOTH_so_flow_and_pressure_stay_aligned(tmp_path):
    """PLANT 47172a6147cd. This test used to assert that a flow-only batch at 22:15:03 and a pressure-only
    batch at 22:15:04 "pad to one whole record" — i.e. one record whose flow came from one second and whose
    pressure came from the next. Padding at the END cannot undo a shift in the MIDDLE. A one-channel batch is
    now skipped for both channels and counted, so the only record is the paired batch, aligned."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    sink.open({}, 25.0)
    sink.on_batch(
        {"start_time": "2026-08-23T22:15:03.000Z", "interval_ms": 40, "channels": {"PatientFlow": [0.1] * 25}}
    )  # no pressure
    sink.on_batch(
        {"start_time": "2026-08-23T22:15:04.000Z", "interval_ms": 40, "channels": {"MaskPressure": [5.0] * 25}}
    )  # no flow
    sink.on_batch(_batch("2026-08-23T22:15:05.000Z", [0.2] * 25, [6.0] * 25))  # the one PAIRED second
    sink.close()
    assert sink.unpaired_batches == 2
    edf = cpap_edf.read_edf(open(sink.path, "rb").read())
    assert edf.n_records == 1, "only the paired batch reaches the file"


# ── the DATALOG folder is the sleep day, as the SD card files it (capture box, 2026-11-07) ──────────
@pytest.mark.parametrize(
    ("start", "folder"),
    [
        ("2026-11-07T01:00:18", "20261106"),  # the measured case: after midnight, the evening before
        ("2026-11-07T11:59:59", "20261106"),
        ("2026-11-07T12:00:00", "20261107"),
        ("2026-11-06T22:14:05", "20261106"),
        ("2026-11-01T00:59:00", "20261031"),  # the month turns back
        ("2027-01-01T03:00:00", "20261231"),  # the year turns back
    ],
)
def test_the_folder_is_the_noon_to_noon_sleep_day_the_sd_card_uses(tmp_path, start, folder):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(sink, 2, start=start)
    stamp = start.replace("-", "").replace(":", "").replace("T", "_")
    assert sink.path == str(tmp_path / "x" / W.EdfSink.PENDING / "DATALOG" / folder / f"{stamp}_BRP.edf")


@pytest.mark.parametrize(
    ("name", "night"),
    [
        ("20261107_010018_BRP.edf", "20261106"),
        ("DATALOG/20261107/20261107_010018_BRP.edf", "20261106"),
        ("20261107_120000_PLD.edf", "20261107"),
        ("20261107_115959.crc", "20261106"),
        ("notes.txt", None),
        ("2026110_010018_BRP.edf", None),
        ("20261399_010018_BRP.edf", None),  # no such month: refused, not rolled
        ("20261107-010018_BRP.edf", None),
        ("", None),
        (None, None),
    ],
)
def test_datalog_night_reads_the_stamp_or_returns_none(name, night):
    assert W.datalog_night(name) == night


# ── _set_start: the provenance line and a second session in one sleep-day folder (mutate-diff on #4550) ──
def test_the_start_logs_the_device_stamp_and_the_civil_components_it_wrote(tmp_path, caplog):
    """The log line holds the raw stamp and each written component, so a later zone question has its record."""
    caplog.set_level(logging.INFO, logger=W._log.name)
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(sink, 1, start="2026-11-07T01:02:03")
    assert sink._start_iso == "2026-11-07T01:02:03"
    want = (
        "CPAP EDF start: device stamp 2026-11-07T01:02:03 resolved to local civil 2026-11-07 01:02:03 "
        "(SD-card/OSCAR convention)"
    )
    assert want in caplog.messages, caplog.messages


def test_two_sessions_of_one_sleep_day_share_the_folder_that_already_exists(tmp_path):
    """The second session of a night finds its folder made by the first one, and writes beside it."""
    first = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(first, 1, start="2026-11-06T22:14:05")
    second = W.EdfSink(str(tmp_path / "x"), SERIAL)
    _run(second, 1, start="2026-11-07T01:00:18")
    folder = tmp_path / "x" / W.EdfSink.PENDING / "DATALOG" / "20261106"
    assert sorted(os.listdir(folder)) == ["20261106_221405_BRP.edf", "20261107_010018_BRP.edf"]


# ── the record cache the sink carries across flushes ──────────────────────────────────────────────────
def test_the_SINK_writes_the_same_bytes_as_one_cold_encode(tmp_path):
    """INCREMENTAL == COLD, end to end. The sink reuses each completed record's bytes across flushes
    (residue 2026-12-07-edf-part-rewrite-recrcs-every-record-on-the-loop), so a stale entry would ship a
    wrong record into the finished file. Every second here carries DIFFERENT samples, and the run spans
    2.5 records, so it flushes twice and then closes over a tail that fills."""
    sink = W.EdfSink(str(tmp_path), "SN01", flow_scale_verified=True)
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    flow, press = [], []
    for sec in range(150):
        f = [0.01 * sec + 0.0001 * i for i in range(25)]
        p = [4.0 + 0.01 * sec for _ in range(25)]
        flow += f
        press += p
        sink.on_batch(_batch("2026-12-07T22:15:03", f, p))
    sink.close()
    written = open(sink.path, "rb").read()
    cold = cpap_edf.write_edf(cpap_edf.build_brp(flow, press, (2026, 12, 7, 22, 15, 3), "SN01"))
    assert _first_difference(written, cold) is None, "the incremental file must be byte-identical to one cold encode"


def test_the_sink_cache_grows_by_one_entry_per_whole_record(tmp_path):
    """The cache holds records, never batches: 150 s at 60 s per record leaves two entries, and the
    third record stays out because the writer pads its tail."""
    sink = W.EdfSink(str(tmp_path), "SN01", flow_scale_verified=True)
    _run(sink, 150, start="2026-12-07T22:15:03")
    assert sorted(sink._record_cache) == [0, 1]


def test_the_sink_writes_the_record_LENGTH_it_was_built_with(tmp_path):
    """`_write` hands `record_seconds` to the builder. A call that drops it writes 60 s records whatever
    the sink was built with, so the header would describe a file no caller asked for."""
    sink = W.EdfSink(str(tmp_path), "SN01", flow_scale_verified=True, record_seconds=30)
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    flow, press = [], []
    for sec in range(90):
        f = [0.01 * sec + 0.0001 * i for i in range(25)]
        p = [4.0 + 0.01 * sec for _ in range(25)]
        flow += f
        press += p
        sink.on_batch(_batch("2026-12-07T22:15:03", f, p))
    sink.close()
    written = open(sink.path, "rb").read()
    # EDF main header: 236 bytes, then n_records (8), then the record duration (8).
    assert written[244:252] == b"30.00   ", "the header must name the record length the sink carries"
    cold = cpap_edf.write_edf(cpap_edf.build_brp(flow, press, (2026, 12, 7, 22, 15, 3), "SN01", record_seconds=30))
    assert _first_difference(written, cold) is None, "and the whole file must match a cold encode at that record length"


def test_the_sink_SCALES_each_sample_once_however_many_rewrites_follow(monkeypatch, tmp_path):
    """The whole point of holding DIGITAL samples. Byte equality cannot see a re-scale, because a rewrite
    that scales the series again ships the same file; the cost shows in the `_digital` call count alone.
    This feeds ten records, then counts what one more rewrite scales."""
    sink = W.EdfSink(str(tmp_path), "SN01", flow_scale_verified=True, record_seconds=1)
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    for sec in range(10):
        _feed(sink, _batch("2026-12-07T22:15:03", [0.01 * sec] * 25, [4.0 + 0.01 * sec] * 25))
    calls = []
    real = cpap_edf._digital
    monkeypatch.setattr(cpap_edf, "_digital", lambda *a: (calls.append(a[0]), real(*a))[1])
    _feed(sink, _batch("2026-12-07T22:15:03", [0.5] * 25, [9.0] * 25))
    assert sink._flushed_records == 11, "the batch must have triggered a rewrite, or this test counts nothing"
    # The arriving batch carries 25 flow and 25 pressure samples, and the rewrite derives one pad value
    # per channel. The 250 samples already on disk must cost nothing.
    assert len(calls) == 52, "a rewrite must scale the arriving batch alone, never the samples on disk"


def test_the_flush_counter_counts_WHOLE_records_never_a_fraction(tmp_path):
    """`_flushed_records` gates the NEXT rewrite, so a fractional count raises the bar for the record
    after it: 1.6 records flushed would hold the second rewrite until 2.6 records arrived. A true
    quotient reads 1.6 where the floor reads 1, and the file then misses a whole record."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=1)
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    _feed(sink, _batch("2026-08-23T22:15:03.000Z", [0.1] * 40, [5.0] * 40))
    assert sink._flushed_records == 1, "40 samples at 25 per record is ONE whole record, never 1.6"
    _feed(sink, _batch("2026-08-23T22:15:04.000Z", [0.1] * 10, [5.0] * 10))
    assert sink._flushed_records == 2, "the 50th sample completes the second record"


def test_a_batch_that_completes_NO_new_record_triggers_NO_rewrite(tmp_path, monkeypatch):
    """The rewrite fires once per whole record. A looser gate rewrites the whole `.part` on every batch,
    which is 25 rewrites a second of work that writes the same bytes."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=1)
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    writes = []
    real = cpap_edf.write_edf
    monkeypatch.setattr(cpap_edf, "write_edf", lambda *a, **k: (writes.append(1), real(*a, **k))[1])
    _feed(sink, _batch("2026-08-23T22:15:03.000Z", [0.1] * 25, [5.0] * 25))
    assert len(writes) == 1, "the first whole record is written once"
    _feed(sink, _batch("2026-08-23T22:15:04.000Z", [0.1] * 5, [5.0] * 5))
    assert len(writes) == 1, "five more samples complete no record, so the .part stands"


def test_a_session_of_ONLY_unpaired_batches_writes_NO_file(tmp_path):
    """A lone-channel batch dates the sink and then accumulates nothing, so the start is set while both
    buffers stay empty. That state must write no file: an empty EDF reads as a night that recorded
    nothing, which is a different claim from a night that never paired a batch."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=1)
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    sink.on_batch(
        {"start_time": "2026-08-23T22:15:03.000Z", "interval_ms": 40, "channels": {"PatientFlow": [0.1] * 25}}
    )
    sink.close()
    assert sink.unpaired_batches == 1, "the lone-channel batch was skipped, so nothing accumulated"
    assert sink.path is not None, "the stamp parsed, so the sink knows the path it would write"
    assert not os.path.exists(sink.path), "a dated session with no paired sample writes NO file"
    assert not os.path.exists(sink._part), "and it leaves no .part behind"


def _two_records(sink):
    """Feed one batch that holds two whole 60 s records, which flushes the `.part`."""
    n = 2 * 60 * 25
    sink.open({"PatientFlow": None, "MaskPressure": None}, 25.0)
    _feed(sink, _batch("2026-08-23T22:15:03", [0.1] * n, [5.0] * n))


def test_WXT13_a_failed_rewrite_removes_its_tmp_and_the_counter_waits_for_the_disk(tmp_path, monkeypatch):
    """Shrike 856 S2 + F1: a rewrite that raises leaves no `.tmp` and does not advance the flush count."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)

    def boom(fd):
        raise OSError("disk full")

    monkeypatch.setattr(W.os, "fsync", boom)
    _two_records(sink)
    assert not os.path.exists(sink._part + ".tmp"), "the cut temporary was left on disk"
    assert sink._flushed_records == 0, "the counter ran ahead of the disk"
    monkeypatch.undo()
    with pytest.raises(OSError, match="disk full"):  # the stream counts it on the next batch
        sink._flush()
    sink._flush()
    sink.settle()
    assert sink._flushed_records == 2 and os.path.exists(sink._part), "ANTI-VACUITY: the retry writes"


def test_WXT13_an_unlink_that_fails_still_raises_the_write_error(tmp_path, monkeypatch):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    monkeypatch.setattr(W.os, "replace", lambda a, b: (_ for _ in ()).throw(OSError("replace")))
    monkeypatch.setattr(W.os, "unlink", lambda p: (_ for _ in ()).throw(OSError("unlink")))
    _two_records(sink)
    with pytest.raises(OSError, match="^replace$"):  # the cleanup error must not hide the write error
        sink._flush()


# ── the disk half of a rewrite runs off the event loop ────────────────────────────────────────────────
def _held_fsync(monkeypatch):
    """Replace the fsync with one that waits for the test, as a busy disk does."""
    started, release, idents = threading.Event(), threading.Event(), []

    def fsync(fd):
        idents.append(threading.get_ident())
        started.set()
        assert release.wait(10), "the test never released the disk"

    monkeypatch.setattr(W.os, "fsync", fsync)
    return started, release, idents


def test_a_batch_returns_while_the_disk_still_holds_the_rewrite(tmp_path, monkeypatch):
    """`on_batch` runs on the event loop, and the fsync waits for the disk. The stall sampler filed a
    1027 ms stall there on 2026-12-17, in therapy."""
    started, release, idents = _held_fsync(monkeypatch)
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=1)
    sink.on_batch(_at(40, 25))
    assert started.wait(10), "the first whole record starts a rewrite"
    sink.on_batch(_at(40, 25))  # returns, although the disk has not
    sink.on_batch(_at(40, 25))
    assert sink._flushed_records == 0, "no record counts before its bytes are on the disk"
    release.set()
    sink.settle()
    assert sink._flushed_records == 1 and len(idents) == 1, "one rewrite runs at a time"
    assert idents[0] != threading.get_ident(), "the fsync ran on the caller's own thread"
    _feed(sink, _at(40, 1))
    assert sink._flushed_records == 3, "the next batch writes the records that arrived meanwhile"
    assert len(_read(sink._part).signals[0].samples) == 4 * 25, "three whole records and the padded one"


def test_the_close_waits_for_the_rewrite_in_flight(tmp_path, monkeypatch):
    """Both writes use one temporary file, so the older bytes must not land on the finished file."""
    started, release, idents = _held_fsync(monkeypatch)
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=1)
    sink.on_batch(_at(40, 25))
    assert started.wait(10)
    sink.on_batch(_at(40, 25))
    closer = threading.Thread(target=sink.close)
    closer.start()
    closer.join(0.2)
    assert closer.is_alive() and len(idents) == 1, "the close wrote beside the rewrite in flight"
    release.set()
    closer.join(10)
    assert _read(sink.path).n_records == 2
    assert os.listdir(os.path.dirname(sink.path)) == [os.path.basename(sink.path)]


def test_a_close_after_a_failed_rewrite_writes_the_whole_night(tmp_path, monkeypatch):
    real = os.fsync
    monkeypatch.setattr(W.os, "fsync", lambda fd: (_ for _ in ()).throw(OSError("disk full")))
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=1)
    _feed(sink, _at(40, 25))
    monkeypatch.setattr(W.os, "fsync", real)
    sink.close()
    assert _read(sink.path).n_records == 1


def test_a_new_rate_waits_for_the_rewrite_that_counts_the_old_one(tmp_path, monkeypatch):
    """The old rewrite ends with a record count at the old rate. Landing after the reset, it would hold
    the next rewrite until the new rate passed that count."""
    started, release, _idents = _held_fsync(monkeypatch)
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    b = _batch("2026-08-23T22:15:03", [0.1] * 3000, [5.0] * 3000)
    b["interval_ms"] = None
    sink.on_batch(b)
    assert started.wait(10)
    threading.Timer(0.2, release.set).start()
    sink.on_batch(_at(500, 1))
    sink.settle()
    assert sink._flushed_records == 25, "3001 samples at 2 Hz hold 25 whole minutes"


def test_the_rewrite_thread_has_a_name_and_never_holds_the_exit(tmp_path, monkeypatch):
    _started, release, _idents = _held_fsync(monkeypatch)
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=1)
    assert sink._rewrite is None and sink._rewrite_error is None
    sink.on_batch(_at(40, 25))
    worker = sink._rewrite
    release.set()
    assert (worker.name, worker.daemon) == ("tepna-cpap-edf", True)
    sink.settle()


# ── the stream's own rate ─────────────────────────────────────────────────────────────────────────────
def _at(iv, n):
    b = _batch("2026-08-23T22:15:03", [0.1] * n, [5.0] * n)
    b["interval_ms"] = iv
    return b


def _read(path):
    with open(path, "rb") as fh:
        return cpap_edf.read_edf(fh.read())


@pytest.mark.parametrize(
    "iv, spr, labels",
    [
        (160, 375, ["Flow.160ms", "Press.160ms"]),
        (500, 120, ["Flow.500ms", "Press.500ms"]),
        (1, 60000, ["Flow.1ms", "Press.1ms"]),
    ],
)
def test_the_header_carries_the_rate_that_the_device_states(tmp_path, caplog, iv, spr, labels):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 25.0)  # the request said 25 Hz; the batch is the authority
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _feed(sink, _at(iv, 2 * spr))
        assert sink._flushed_records == 2, "the crash-safe file counts records at this rate"
        sink.close()
    edf = _read(sink.path)
    assert [s.label.strip() for s in edf.signals[:2]] == labels
    assert [s.spr for s in edf.signals[:2]] == [spr, spr]
    assert (edf.n_records, float(edf.record_duration)) == (2, 60.0)
    assert not caplog.records


def test_a_batch_without_an_interval_takes_the_requested_rate(tmp_path):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 1000 / 160)
    sink.on_batch(_at(None, 375))
    sink.close()
    assert _read(sink.path).signals[0].label.strip() == "Flow.160ms"


@pytest.mark.parametrize("fs", [None, 0, "25"])
def test_an_unusable_requested_rate_keeps_the_card_rate(tmp_path, fs):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, fs)
    sink.on_batch(_at(None, 1500))
    sink.close()
    assert _read(sink.path).signals[0].label.strip() == "Flow.40ms"


def test_a_rate_stated_after_the_first_flush_rewrites_every_record(tmp_path):
    """Records cached at the assumed rate hold 1500 samples; the file's records hold 375."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 25.0)
    n = 4 * 1500
    ramp = [i / n for i in range(n)]
    b = _batch("2026-08-23T22:15:03", ramp, [5.0] * n)
    b["interval_ms"] = None
    _feed(sink, b)
    assert sink._flushed_records == 4
    _feed(sink, _at(160, 375))
    assert sink._flushed_records == 17
    sink.close()
    edf = _read(sink.path)
    want = cpap_edf.brp_to_digital(ramp + [0.1] * 375, [])[0]
    assert edf.n_records == 17 and _first_difference(list(edf.signals[0].samples), want) is None


@pytest.mark.parametrize(
    "iv, why",
    [
        (501, "no EDF at 501 ms: flow sampled slower than 2 Hz does not show each breath"),
        (2000, "no EDF at 2000 ms: flow sampled slower than 2 Hz does not show each breath"),
        (70, "no EDF at 70 ms: a 60 s record holds no whole number of samples"),
        (37.5, "no EDF at 37.5 ms: a 60 s record holds no whole number of samples"),
    ],
)
def test_a_rate_that_no_EDF_can_carry_is_refused_by_name_and_leaves_no_file(tmp_path, caplog, iv, why):
    root = tmp_path / "x"
    sink = W.EdfSink(str(root), SERIAL, flow_scale_verified=True)
    sink.open({}, 25.0)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        for _ in range(3):
            sink.on_batch(_at(iv, 1500))
        sink.close()
    assert sink.refused == why
    assert [r.getMessage() for r in caplog.records] == [f"CPAP EDF sink: {why}"], "one line, not one per batch"
    assert sink.path is None and not root.exists()


def test_a_faster_rate_stated_late_still_flushes_at_its_own_record_count(tmp_path):
    """Four records at the assumed rate are two at 20 ms, so a kept count of four would skip two flushes."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 25.0)
    _feed(sink, _at(None, 6000))
    assert sink._flushed_records == 4
    _feed(sink, _at(20, 10))
    assert sink._flushed_records == 2
    with open(sink._part, "rb") as fh:
        assert cpap_edf.read_edf(fh.read()).signals[0].label.strip() == "Flow.20ms"


def test_a_refused_request_that_no_batch_contradicts_is_logged_once(tmp_path, caplog):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 0.5)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        for _ in range(3):
            sink.on_batch(_at(None, 5))
    assert len(caplog.records) == 1 and "2000 ms" in sink.refused


def test_the_refusal_reads_the_sinks_own_record_length(tmp_path):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True, record_seconds=7)
    sink.open({}, 25.0)
    sink.on_batch(_at(70, 100))
    sink.close()
    assert sink.refused is None and _read(sink.path).signals[0].spr == 100


def test_build_brp_refuses_a_record_that_holds_a_part_sample():
    with pytest.raises(ValueError, match="^a 60 s record holds no whole number of 70 ms samples$"):
        cpap_edf.build_brp([0.1], [5.0], (2026, 8, 23, 22, 15, 3), SERIAL, interval_ms=70)


@pytest.mark.parametrize("iv, label", [(40, "Flow.40ms"), (999, "Flow.999ms"), (1000, "Flow.1s"), (2000, "Flow.2s")])
def test_a_label_names_whole_seconds_as_the_card_does(iv, label):
    assert cpap_edf.rate_label("Flow.40ms", iv) == label


def test_a_label_keeps_only_the_part_before_its_first_dot():
    assert cpap_edf.rate_label("Flow.raw.40ms", 160) == "Flow.160ms"


def test_a_new_sink_has_refused_nothing(tmp_path):
    """`None` and not an empty reason: a reader must not see a refusal that nobody stated."""
    assert W.EdfSink(str(tmp_path / "x"), SERIAL).refused is None


def test_a_rate_stated_after_a_flush_starts_the_record_count_at_zero(tmp_path):
    """One record at the assumed rate is 1500 samples. At 10 ms they are a quarter of a record."""
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    sink.open({}, 25.0)
    _feed(sink, _at(None, 1500))
    assert sink._flushed_records == 1
    _feed(sink, _at(10, 10))
    assert sink._flushed_records == 0
    _feed(sink, _at(10, 4490))
    assert sink._flushed_records == 1
    assert _read(sink._part).n_records == 1


@pytest.mark.parametrize("have, lack", [("flow", "pressure"), ("pressure", "flow")])
def test_a_lone_channel_is_named_with_the_one_it_lacks(tmp_path, caplog, have, lack):
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    b = _batch("2026-08-23T22:15:03", [0.1] if have == "flow" else [], [5.0] if have == "pressure" else [])
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        sink.on_batch(b)
    assert caplog.messages == [
        f"CPAP EDF sink: a batch carried {have} but not {lack} — skipped for both so the channels stay aligned "
        "(1 unpaired batch(es) so far)"
    ]


def test_the_temporary_file_sits_beside_its_target(tmp_path, monkeypatch):
    moved = []
    real = os.replace
    monkeypatch.setattr(W.os, "replace", lambda a, b: (moved.append((a, b)), real(a, b)))
    sink = W.EdfSink(str(tmp_path / "x"), SERIAL, flow_scale_verified=True)
    _feed(sink, _at(40, 1500))
    assert moved[0] == (sink._part + ".tmp", sink._part)


# ── SAMPLES THE EDF RANGE HOLDS BACK ──────────────────────────────────────────────────────────────────
# Flow is declared -2.00..3.00 L/s in steps of 0.002, pressure 0..40 cmH2O in steps of 0.02.
def _sidecar(sink):
    return sink.path.removesuffix(".edf") + "_CLAMP.txt"


@pytest.mark.parametrize(
    ("flow", "press", "want"),
    [
        ([-2.0, 3.0], [0.0, 40.0], (0, 0)),  # a true value at the rail
        ([-2.0009, 3.0009], [-0.009, 40.009], (0, 0)),  # rounds onto the rail
        ([-2.0011, 0.0], [0.0, 0.0], (1, 0)),
        ([0.0, 3.0011], [0.0, 0.0], (1, 0)),
        ([0.0, 0.0], [-0.011, 1.0], (0, 1)),
        ([0.0, 0.0], [1.0, 40.011], (0, 1)),
        ([9.0, -9.0, 9.0], [-5.0, 99.0], (3, 2)),
    ],
)
def test_a_clamped_sample_is_one_that_the_range_holds_back(flow, press, want):
    assert W.cpap_edf.brp_clamped(flow, press) == want


def test_a_session_states_its_clamped_samples_in_the_log_and_beside_the_file(tmp_path, caplog):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _feed(sink, _batch("2026-08-23T22:15:03", [0.1] * 25, [5.0] * 25))
        assert (sink.clamped_flow, sink.clamped_press) == (0, 0)
        _feed(sink, _batch("2026-08-23T22:15:03", [0.1] * 23 + [3.5, 4.0], [5.0] * 24 + [-0.5]))
        _feed(sink, _batch("2026-08-23T22:15:03", [0.1] * 24 + [3.5], [-0.5] * 3 + [5.0] * 22))
        sink.close()
    assert (sink.clamped_flow, sink.clamped_press) == (3, 4)
    with open(_sidecar(sink)) as fh:
        assert fh.read() == "channel;clamped samples;samples\nflow;3;75\npressure;4;75\n"
    said = [r.getMessage() for r in caplog.records if "EDF ra" in r.getMessage()]
    assert said == [
        "CPAP EDF sink: a batch holds 2 flow and 1 pressure sample(s) outside the EDF range — the file carries "
        "the rail value for each; a raw record, if the box keeps one, holds the true one",
        "CPAP EDF sink: 3 flow and 4 pressure of 75 sample(s) sit at the EDF rail, not at their true value",
    ]


@pytest.mark.parametrize(("flow", "press"), [(3.5, 5.0), (0.1, -0.5)])
def test_one_clamped_channel_is_enough_for_the_sidecar_and_one_warning(tmp_path, caplog, flow, press):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(sink, 3, flow=flow, press=press)
    assert os.path.exists(_sidecar(sink))
    assert sum("a batch holds" in r.getMessage() for r in caplog.records) == 1


def test_a_session_that_clamps_nothing_writes_no_sidecar_and_logs_nothing(tmp_path, caplog):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(sink, 3)
    assert os.path.exists(sink.path) and not os.path.exists(_sidecar(sink))
    assert not [r for r in caplog.records if "EDF ra" in r.getMessage()]


def test_the_count_reads_the_SCALED_flow_not_the_raw_unit(tmp_path):
    """60 L/min is 1 L/s, which the range holds. A count over the raw unit would call it clamped."""
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True, flow_to_lps=lambda v: v / 60.0)
    _run(sink, 2, flow=60.0)
    assert (sink.clamped_flow, sink.clamped_press) == (0, 0)


# ── the two channels stay one length ─────────────────────────────────────────────────────────────────


def _pair_batch(flow, press):
    return {
        "start_time": "2026-08-23T22:15:03.000Z",
        "interval_ms": 40,
        "channels": {"PatientFlow": flow, "MaskPressure": press},
    }


def _pair_sink(tmp_path):
    import cpap_edf_writer as W

    sink = W.EdfSink(str(tmp_path / "x"), "SER")
    sink.open({}, 25.0)
    return sink


def _pair_signals(sink):
    import cpap_edf

    with open(sink.path, "rb") as fh:
        return cpap_edf.read_edf(fh.read()).signals


@pytest.mark.parametrize("n_flow, n_press", [(50, 45), (45, 50)])
def test_a_batch_of_two_lengths_is_skipped_for_both_channels(tmp_path, caplog, n_flow, n_press):
    """Case A of the finding: the short channel ran 5 samples early for the rest of the night."""
    sink, clean = _pair_sink(tmp_path / "a"), _pair_sink(tmp_path / "b")
    good = _pair_batch([0.1] * 50, [5.0] * 50)
    late = {**_pair_batch([0.4] * 50, [9.0] * 50), "start_time": None}  # the stamps are not the subject here
    lone = {**_pair_batch([0.2] * n_flow, [7.0] * n_press), "start_time": None}
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        for b in (good, lone, late):
            sink.on_batch(b)
        for b in (good, late):
            clean.on_batch(b)
        sink.close()
        clean.close()
    assert (sink.unpaired_batches, clean.unpaired_batches) == (1, 0)
    assert [r.getMessage() for r in caplog.records] == [
        f"CPAP EDF sink: a batch carried {n_flow} flow and {n_press} pressure samples — skipped for both so the "
        "channels stay aligned (1 unpaired batch(es) so far)"
    ]
    assert [s.samples for s in _pair_signals(sink)] == [s.samples for s in _pair_signals(clean)]


@pytest.mark.parametrize("longer", ["_flow_dig", "_press_dig"])
def test_close_writes_the_paired_part_when_the_totals_differ(tmp_path, caplog, longer):
    """Case B: `build_brp` refused the two lengths, so the session had no final file. 1500 samples are one
    record, so the extra samples cross a record edge."""
    sink = _pair_sink(tmp_path)
    sink.on_batch(_pair_batch([0.1] * 1500, [5.0] * 1500))
    getattr(sink, longer).extend([1] * 7)
    with caplog.at_level(logging.ERROR, logger="tepna.cpap"):
        sink.close()
    flow, press = (1507, 1500) if longer == "_flow_dig" else (1500, 1507)
    assert [r.getMessage() for r in caplog.records] == [
        f"CPAP EDF sink: the session holds {flow} flow and {press} pressure samples — the file carries the first "
        "1500 of each, and the rest has no pair"
    ]
    assert os.listdir(os.path.dirname(sink.path)) == [os.path.basename(sink.path)], "no .part stays behind"
    assert [len(s.samples) for s in _pair_signals(sink)[:2]] == [1500, 1500]


def test_close_writes_no_file_when_no_sample_has_a_pair(tmp_path):
    sink = _pair_sink(tmp_path)
    sink.on_batch(_pair_batch([], []))
    sink._press_dig.append(1)
    sink.close()
    assert not os.path.exists(sink.path)


# ── THE PLACE OF A SKIPPED BATCH ──────────────────────────────────────────────────────────────────────
def _skipped(folder):
    """The one skip file under `folder`, as text."""
    (path,) = folder.rglob("*_SKIPPED.txt")
    return path.read_text()


def _one_channel(start, channel, n):
    return {"start_time": start, "interval_ms": 40, "channels": {channel: [0.1] * n}}


def test_a_skipped_batch_states_its_place_before_the_session_closes(tmp_path):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    _feed(sink, _batch("2026-08-23T22:15:03", [0.1] * 25, [5.0] * 25))
    assert not list(tmp_path.rglob("*_SKIPPED.txt"))
    _feed(sink, _one_channel("2026-08-23T22:15:04", "PatientFlow", 25))
    first = (
        "samples before;device start time;flow samples;pressure samples;kind;length ms\n"
        "25;2026-08-23T22:15:04;25;0;unpaired;\n"
    )
    assert _skipped(tmp_path) == first
    _feed(sink, _batch("2026-08-23T22:15:05", [0.1] * 25, [5.0] * 25))
    _feed(sink, _batch(None, [0.1] * 25, [5.0] * 20))
    want = first + "50;;25;20;unpaired;\n"
    assert _skipped(tmp_path) == want
    sink.close()
    assert _skipped(tmp_path) == want
    assert os.path.exists(sink.path.removesuffix(".edf") + "_SKIPPED.txt")


def test_a_session_whose_every_batch_was_skipped_has_a_skip_file_and_no_edf(tmp_path):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    _feed(sink, _one_channel("2026-08-23T22:15:03", "MaskPressure", 25))
    os.remove(next(tmp_path.rglob("*_SKIPPED.txt")))
    sink.close()
    assert _skipped(tmp_path) == W.SKIPPED_HEAD + "0;2026-08-23T22:15:03;0;25;unpaired;\n"
    assert not list(tmp_path.rglob("*.edf"))


def test_a_session_that_skips_nothing_writes_no_skip_file(tmp_path):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    _run(sink, 3)
    assert os.path.exists(sink.path) and not list(tmp_path.rglob("*_SKIPPED.txt"))


def test_the_first_row_replaces_the_skip_file_of_a_killed_session_with_the_same_start(tmp_path):
    for _ in range(2):
        sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
        _feed(sink, _one_channel("2026-08-23T22:15:03", "PatientFlow", 25))
    assert _skipped(tmp_path) == W.SKIPPED_HEAD + "0;2026-08-23T22:15:03;25;0;unpaired;\n"


def test_a_skip_row_that_the_disk_refuses_does_not_stop_the_stream_and_the_close_writes_it(tmp_path, caplog):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    _feed(sink, _batch("2026-08-23T22:15:03", [0.1] * 25, [5.0] * 25))
    blocked = sink._skipped_path()
    os.mkdir(blocked)
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _feed(sink, _one_channel("2026-08-23T22:15:04", "PatientFlow", 25))
    refused = [r.getMessage() for r in caplog.records if "took no row" in r.getMessage()]
    assert refused == [
        "CPAP EDF sink: the skipped-batch file took no row "
        f"([Errno 21] Is a directory: {blocked!r}) — the close writes it again"
    ]
    os.rmdir(blocked)
    _feed(sink, _one_channel("2026-08-23T22:15:05", "PatientFlow", 25))
    want = W.SKIPPED_HEAD + "25;2026-08-23T22:15:04;25;0;unpaired;\n25;2026-08-23T22:15:05;25;0;unpaired;\n"
    assert _skipped(tmp_path) == want, "the next row brings the lost one with it"
    os.remove(blocked)
    sink.close()
    assert _skipped(tmp_path) == want


def test_a_later_row_is_an_append_and_does_not_write_the_whole_file_again(tmp_path):
    """A night with one channel skips a batch each second. A whole write per row grows with the night."""
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    _feed(sink, _one_channel("2026-08-23T22:15:03", "PatientFlow", 25))
    with open(sink._skipped_path(), "w") as fh:
        fh.write("mark\n")
    _feed(sink, _one_channel("2026-08-23T22:15:04", "PatientFlow", 25))
    assert _skipped(tmp_path) == "mark\n0;2026-08-23T22:15:04;25;0;unpaired;\n"


def test_a_row_that_fails_after_a_good_one_comes_back_with_the_next(tmp_path):
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    path = None
    for second in (3, 4, 5):
        if second == 4:
            path = sink._skipped_path()
            os.remove(path)
            os.mkdir(path)
        _feed(sink, _one_channel(f"2026-08-23T22:15:0{second}", "PatientFlow", 25))
        if second == 4:
            os.rmdir(path)
    assert _skipped(tmp_path) == W.SKIPPED_HEAD + "".join(
        f"0;2026-08-23T22:15:0{n};25;0;unpaired;\n" for n in (3, 4, 5)
    )


def test_the_edf_is_in_place_before_the_close_writes_the_skip_file(tmp_path, monkeypatch):
    """A disk that refuses the sidecar must not cost the recording."""
    sink = W.EdfSink(str(tmp_path), SERIAL, flow_scale_verified=True)
    _feed(sink, _batch("2026-08-23T22:15:03", [0.1] * 25, [5.0] * 25))
    _feed(sink, _one_channel("2026-08-23T22:15:04", "PatientFlow", 25))
    seen = []
    monkeypatch.setattr(sink, "_write_skipped_sidecar", lambda: seen.append(os.path.exists(sink.path)))
    sink.close()
    assert seen == [True]


# ── A HOLE IN THE DEVICE STAMPS ───────────────────────────────────────────────────────────────────────
def _after(ms):
    """The device stamp `ms` after 22:15:00."""
    return f"2026-08-23T22:{15 + ms // 60000:02d}:{ms // 1000 % 60:02d}.{ms % 1000:03d}Z"


def _bytes(path):
    with open(path, "rb") as fh:
        return fh.read()


def _second(ms, n=25):
    return _batch(_after(ms), [0.1] * n, [5.0] * n)


def _rows(folder):
    return _skipped(folder).removeprefix(W.SKIPPED_HEAD).splitlines()


def _sink(folder, *batches):
    sink = W.EdfSink(str(folder), SERIAL, flow_scale_verified=True)
    for batch in batches:
        _feed(sink, batch)
    return sink


@pytest.mark.parametrize(
    "start, row",
    [
        (2001, "25;2026-08-23T22:15:02.001Z;;;hole;1001"),
        (3000, "25;2026-08-23T22:15:03.000Z;;;hole;2000"),
        (0, None),
        (2000, None),
    ],
)
def test_a_hole_above_the_tolerance_gets_a_row_and_one_at_it_gets_none(tmp_path, start, row):
    """The second batch is due at 1,000 ms."""
    _sink(tmp_path, _second(0), _second(start))
    assert W.HOLE_TOLERANCE_MS == 1000
    if row is None:
        assert not list(tmp_path.rglob("*_SKIPPED.txt"))
    else:
        assert _rows(tmp_path) == [row]


def test_a_step_back_above_the_tolerance_is_an_overlap(tmp_path):
    _sink(tmp_path, _second(5000), _second(4999), _second(5000))
    # due 6,000, then 7,000: the first step back is 1,001 ms, and the batch after it is in time again
    assert _rows(tmp_path) == ["25;2026-08-23T22:15:04.999Z;;;overlap;1001"]


def test_the_batch_after_a_hole_is_due_from_the_hole(tmp_path):
    _sink(tmp_path, _second(0), _second(61000), _second(62000), _second(65000))
    assert _rows(tmp_path) == [
        "25;2026-08-23T22:16:01.000Z;;;hole;60000",
        "75;2026-08-23T22:16:05.000Z;;;hole;2000",
    ]


def test_small_moves_in_one_direction_add_up_to_a_row(tmp_path):
    _sink(tmp_path, *(_second(n * 1400) for n in range(4)))
    assert _rows(tmp_path) == ["75;2026-08-23T22:15:04.200Z;;;hole;1200"]


def test_a_batch_with_no_stamp_or_no_pair_moves_the_time_that_is_due(tmp_path):
    """Each of the two holds one second, so the batch at 3,000 ms is in time and the one at 6,000 ms is late."""
    no_pair = {"start_time": _after(2000), "interval_ms": 40, "channels": {"MaskPressure": [5.0] * 25}}
    _sink(tmp_path, _second(0), _batch(None, [0.1] * 25, [5.0] * 25), no_pair, _second(3000), _second(6000))
    assert _rows(tmp_path) == [
        "50;2026-08-23T22:15:02.000Z;0;25;unpaired;",
        "75;2026-08-23T22:15:06.000Z;;;hole;2000",
    ]


def test_a_batch_of_the_other_channel_only_counts_by_its_own_samples(tmp_path):
    no_pair = {"start_time": _after(1000), "interval_ms": 40, "channels": {"PatientFlow": [0.1] * 25}}
    _sink(tmp_path, _second(0), no_pair, _second(2000 + 1000))
    assert _rows(tmp_path) == ["25;2026-08-23T22:15:01.000Z;25;0;unpaired;"]


def test_the_time_that_is_due_follows_the_rate_of_the_device(tmp_path):
    batches = [{**_second(n * 5000), "interval_ms": 200} for n in range(3)]
    _sink(tmp_path, *batches)
    assert not list(tmp_path.rglob("*_SKIPPED.txt"))


def test_a_stamp_with_no_zone_gets_no_row(tmp_path):
    """The stamp of the device ends in Z. Another shape is not a device time, so it states no hole."""
    _sink(tmp_path, _batch("2026-08-23T22:15:03", [0.1] * 25, [5.0] * 25), _second(300000), _second(301000))
    assert not list(tmp_path.rglob("*_SKIPPED.txt"))


def test_a_hole_changes_no_byte_of_the_edf_and_is_logged(tmp_path, caplog):
    whole = _sink(tmp_path / "a", _second(0), _second(1000))
    holed = _sink(tmp_path / "b", _second(0), _second(61000))
    for sink in (whole, holed):
        sink.close()
    assert _bytes(whole.path) == _bytes(holed.path)
    assert [r.getMessage() for r in caplog.records if "ms before the batch" in r.getMessage()] == [
        "CPAP EDF sink: hole of 60000 ms before the batch of 2026-08-23T22:16:01.000Z — the file does not show it, "
        "and every later sample stands at the wrong time by that length"
    ]
    assert _rows(tmp_path / "b") == ["25;2026-08-23T22:16:01.000Z;;;hole;60000"]
