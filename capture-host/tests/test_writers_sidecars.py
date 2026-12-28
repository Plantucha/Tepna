# tepna-capture — tests/test_writers_sidecars.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The four SIDECAR writers (O2Ring frame log, host-clock provenance, link/RSSI log, SpO2 CSV).
#
# They all share one invariant the source calls "the bug this suite keeps re-learning": an ABSENT value
# is written BLANK, never as 0/false. A fabricated 0 is indistinguishable downstream from a real reading
# of 0 — a missing SpO2 becomes a desaturation to zero, a missing `synchronized` becomes a positive claim
# that the clock was NOT synced. Every writer below is therefore tested for the None/0 distinction in
# both directions, which is the assertion a coverage-driven test would skip.

import datetime as dt

import pytest

from writers import (
    HostClockLogWriter,
    LinkLogWriter,
    OxyFrameLogWriter,
    RingClockLogWriter,
    Spo2CsvWriter,
    OXYFRAME_COLUMNS,
    OXYFRAME_HEADER,
)

WHEN = dt.datetime(2026, 7, 19, 3, 4, 5, 678000)


def _open_spy(monkeypatch):
    """Record every `open()` that `writers` makes, and still open the file.

    On Linux a text write with `newline=None` translates `\\n` to `os.linesep`, which is `\\n`, so the
    written bytes are the same with and without the keyword. The keyword itself is the only witness."""
    import builtins

    import writers

    calls = []

    def spy(file, *args, **kwargs):
        calls.append((str(file), args, kwargs))
        return builtins.open(file, *args, **kwargs)

    monkeypatch.setattr(writers, "open", spy, raising=False)
    return calls


def _lines(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read().splitlines()


def _rows(path):
    return _lines(path)[1:]


# ── OxyFrameLogWriter ───────────────────────────────────────────────────────────────────────────────
def test_oxyframe_header_and_row_layout(tmp_path):
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(
        WHEN,
        {
            "duration": 900,
            "pi": 1.4,
            "motion": 0,
            "spo2": 96,
            "pr": 54,
            "contact": 1,
            "batt": 73,
            "batt_state": 0,
            "flag": 0,
        },
    )
    w.close()
    head, row = _lines(str(p))[0], _rows(str(p))[0]
    assert head.split(";") == [
        "Phone timestamp",
        "duration_s",
        "pi_pct",
        "motion",
        "spo2",
        "pr",
        "contact",
        "battery_pct",
        "batt_state",
        "flag",
        "ppg_n",
        "ppg_dur_step",
        "ppg_offset",
        "flag_raw",
        "alarm_raw",
        "run_status",
    ]
    cells = row.split(";")
    assert cells[0] == "2026-07-19T03:04:05.678"
    # The appended columns are blank: this caller passed no `ppg`, no `flag_raw` and no `run_status`, and
    # the ORIGINAL ten columns are unmoved — the append-never-insert rule, asserted rather than assumed
    # (O2RING-FRAME-SAMPLE-LOCK, extended by DEVICE-RATE-TRUTH §6.1 and OXYII-PRESENCE-MODEL §5).
    assert cells[1:] == ["900", "1.4", "0", "96", "54", "1", "73", "0", "0", "", "", "", "", "", ""]
    assert len(cells) == len(head.split(";")), "row must have exactly as many cells as the header"


def test_oxyframe_records_the_ring_stream_offset_and_the_whole_flag_byte(tmp_path):
    """`ppg_offset` is the ring's OWN sequence number and `flag_raw` the whole [10] byte. Both are
    recorded raw and never derived — the point is being able to re-audit a night from the file when the
    interpretation turns out to be wrong, which for this device it repeatedly has."""
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(WHEN, {"duration": 900, "flag": 1, "flag_raw": 0xC7}, {"n": 126, "step": 1, "offset": 0})
    w.write(WHEN, {"duration": 901, "flag": 1, "flag_raw": 0xC7}, {"n": 126, "step": 1, "offset": 126})
    w.close()
    rows = [r.split(";") for r in _rows(str(p))]
    # offset 0 on the first frame is a READING, not an absence — it must not render blank
    # BY NAME. These read `[-3]`/`[-2]`/`[-1]` until 2026-09-06, when appending `alarm_raw` moved every
    # one of them onto a different column — the tail has no positional contract, only the header does.
    _h = _lines(str(p))[0].split(";")
    _c = lambda r, name: r[_h.index(name)]  # noqa: E731
    assert _c(rows[0], "ppg_offset") == "0"
    assert _c(rows[1], "ppg_offset") == "126"
    assert [_c(r, "flag_raw") for r in rows] == ["199", "199"]  # 0xC7, reported as the whole byte
    assert [_c(r, "alarm_raw") for r in rows] == ["", ""]  # absent from `live` ⇒ blank, never 0
    assert [_c(r, "run_status") for r in rows] == ["", ""]  # same rule, same reason


def test_oxyframe_offset_is_blank_when_the_ppg_stream_is_off(tmp_path):
    """A night captured without the PPG stream must not claim `ppg_offset = 0` — that is a real first-
    frame value, and asserting it for a stream that never ran is the fabricated-zero bug this suite keeps
    re-learning."""
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(WHEN, {"duration": 900, "flag": 1, "flag_raw": 0xC7})  # no `ppg` dict at all
    w.close()
    cells = _rows(str(p))[0].split(";")
    # BY NAME, not by a negative index: the previous form read `cells[-3]`/`cells[-2]`, which silently
    # pointed at different columns the moment `alarm_raw` was appended (2026-09-06). The header is the
    # addressing scheme this format publishes; a positional reader of the TAIL has no such contract.
    _h = _lines(str(p))[0].split(";")
    assert cells[_h.index("ppg_offset")] == "", "ppg_offset must be blank, never 0, when the stream is off"
    assert cells[_h.index("flag_raw")] == "199", "flag_raw comes off `live`, so it survives a PPG-less frame"


def test_oxyframe_records_run_status_when_the_frame_carries_it(tmp_path):
    """`run_status` (payload[4]) was parsed since day one and never persisted — which is why no night
    could ever answer whether it discriminates device states (OXYII-PRESENCE-MODEL §5). Recorded raw,
    blank when absent — the same never-fabricate rule as ppg_offset."""
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(WHEN, {"duration": 900, "flag": 1, "run_status": 2})
    w.write(WHEN, {"duration": 901, "flag": 1, "run_status": 0})
    w.close()
    rows = [r.split(";") for r in _rows(str(p))]
    assert [r[-1] for r in rows] == ["2", "0"], "run_status 0 is a READING, not an absence"


def test_oxyframe_carries_the_per_frame_ppg_arithmetic(tmp_path):
    """The three appended columns are the DEVICE's own numbers — the count it declared, the RAW step in
    its session-second counter, and what that step nominally owes. The step is recorded raw and not as a
    derived "frames missing": a step of 2 resembles a lost frame and measurably is not one, so the file
    keeps the primitive and lets the reader ask again (O2RING-FRAME-SAMPLE-LOCK)."""
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(WHEN, {"spo2": 96}, {"n": 126, "step": 1})
    w.write(WHEN, {"spo2": 96}, {"n": 251, "step": 2})
    w.close()
    a, b = (r.split(";") for r in _rows(str(p)))
    # Sliced to the TWO columns under test, not open-ended: an open `[10:]` asserts "and nothing was
    # ever appended after these", which is the opposite of the append-never-insert rule this file exists
    # to protect, and it breaks every time the writer legitimately grows.
    assert a[10:12] == ["126", "1"]
    assert b[10:12] == ["251", "2"], "a +2 step is recorded as 2, not as '1 frame missing'"


def test_oxyframe_blanks_the_ppg_columns_rather_than_claiming_zero(tmp_path):
    """Same blank-vs-zero rule as the rest of this file, applied to the new columns.

    `step=None` is the first row of a session (and a session restart): no previous frame, so no step
    exists to measure. Writing 0 there would assert a step that was never observed — and 0 is a REAL
    value here (a flat step, 180 of them in one night), so the fabrication would be invisible."""
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(WHEN, {"spo2": 96}, {"n": 250, "step": None})
    w.write(WHEN, {"spo2": 96}, {"n": 0, "step": 0})
    w.close()
    first, second = (r.split(";") for r in _rows(str(p)))
    assert first[10:12] == ["250", ""], "an unmeasurable step must be blank, never 0"
    assert second[10:12] == ["0", "0"], "a real declared count of 0, and a real flat step, survive as 0"


def test_oxyframe_writes_blank_for_absent_but_zero_for_a_real_zero(tmp_path):
    """THE invariant. motion=0 and spo2=None must not look the same on disk."""
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(WHEN, {"motion": 0, "spo2": None, "pr": 0, "pi": None})
    w.close()
    cells = _rows(str(p))[0].split(";")
    assert cells[3] == "0", "a real motion reading of 0 must be written as 0"
    assert cells[4] == "", "an absent SpO2 must be blank, never 0"
    assert cells[5] == "0", "a real pulse rate of 0 must survive as 0"
    assert cells[2] == "", "an absent perfusion index must be blank"


def test_oxyframe_counts_rows(tmp_path):
    p = tmp_path / "o.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    for _ in range(5):
        w.write(WHEN, {"spo2": 95})
    assert w.rows == 5
    w.close()
    assert len(_rows(str(p))) == 5


# ── HostClockLogWriter ──────────────────────────────────────────────────────────────────────────────
def test_host_clock_keeps_its_own_path_and_binds_health_to_it(tmp_path):
    """`self.path = path` and `_FlushHealth(path)` in this writer's `__init__`, both trivially mutable
    to `None` and both unobserved. The path is what a flush failure NAMES — `_FlushHealth.failed`
    logs it and nothing else — so losing it turns a named failure into an anonymous one. The sibling
    `PmdArrivalLogWriter` already carries this leg; this writer's `__init__` had none, which is why
    appending one column to its header surfaced the gap."""
    p = tmp_path / "named_CLOCK.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    assert w.path == str(p)
    assert getattr(w._health, "path", None) == str(p), "health must be bound to this file, not to None"
    w.close()


def test_host_clock_header_and_bool_rendering(tmp_path):
    p = tmp_path / "c.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    w.write(
        WHEN,
        {
            "trust": "ntp",
            "absolute_ok": True,
            "synchronized": False,
            "server": "1.2.3.4",
            "stratum": 2,
            "reference": "GPS",
            "root_dispersion_ms": 3.5,
            "jitter_us": 120,
            "packet_count": 9,
            "reason": "ok",
            "chrony_skew_ppm": 0.123,
            "timebase": "device-crystal",
            "capture_absorbed_sec": 3600.0,
            "capture_absorbed_since": "2026-07-19T02:00:00.000",
            "last_sync_utc": "2026-07-19T07:03:58Z",
        },
    )
    w.close()
    assert _lines(str(p))[0].startswith("Phone timestamp;trust;absolute_ok;synchronized;server;")
    assert (
        _lines(str(p))[0]
        .rstrip()
        .endswith(";chrony_skew_ppm;timebase;capture_absorbed_sec;capture_absorbed_since;last_sync_utc")
    ), "the newest column is the last one"
    cells = _rows(str(p))[0].split(";")
    assert cells[1] == "ntp"
    assert cells[2] == "1", "True must render as 1"
    assert cells[3] == "0", "False must render as 0 — it is a real negative claim, not an absence"
    assert cells[-5] == "0.123", "chrony_skew_ppm keeps its offset from the end"
    assert cells[-4] == "device-crystal", "the timebase decision keeps its offset from the end"
    assert cells[-3] == "3600.0", "the absorbed civil shift keeps its offset from the end"
    assert cells[-2] == "2026-07-19T02:00:00.000", (
        "the instant the shift began has its own column, and it PRECEDES this row — the step\nlands between two polls"
    )
    assert cells[-1] == "2026-07-19T07:03:58Z", "the last reference update rides beside the timebase it earned"


def test_host_clock_absent_fields_are_blank_not_false(tmp_path):
    """`synchronized` absent means we do not know; writing 0 would assert the clock was NOT synced, which
    is a stronger claim than the data supports and would mis-tier the night's provenance."""
    p = tmp_path / "c.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    w.write(WHEN, {})
    w.close()
    cells = _rows(str(p))[0].split(";")
    assert cells[0] == "2026-07-19T03:04:05.678"
    assert all(c == "" for c in cells[1:]), f"absent provenance must be blank throughout, got {cells}"


def test_host_clock_reason_cannot_break_the_delimiter(tmp_path):
    """`reason` is free text from the system clock daemon. An unescaped ';' would shift every later
    column by one and silently corrupt the sidecar."""
    p = tmp_path / "c.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    w.write(WHEN, {"reason": "step; then slew; done"})
    w.close()
    row = _rows(str(p))[0]
    assert row.count(";") == 15, "one row must keep exactly the header's delimiter count"
    assert "step, then slew, done" in row and "step; then slew" not in row, "the ';' must be escaped"


def test_host_clock_none_reason_is_blank_not_the_string_none(tmp_path):
    p = tmp_path / "c.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    w.write(WHEN, {"reason": None})
    w.close()
    cells = _rows(str(p))[0].split(";")
    assert cells[-5] == "", "a None reason renders blank, never the string 'None'"
    assert cells[-4] == "", "an absent chrony_skew_ppm renders blank, never a fabricated 0"
    assert cells[-3] == "", "an absent timebase renders blank, never a fabricated value"
    assert cells[-2] == "", "an absent absorbed shift renders blank, never a fabricated 0"
    assert cells[-1] == "", "and no shift means no first affected stamp — blank, never an epoch"


def test_host_clock_absorbed_civil_shift_is_read_back_out_of_the_csv(tmp_path):
    """Row 2026-10-26-the-absorbed-civil-shift-reaches-no-night-artifact. The value rode
    `capture.py`'s host-clock status dict into this writer every poll, and the column list dropped it, so
    a night carried no record that its absolute stamps were knowingly wrong.

    A test of the accessor cannot see this class: the 2026-08-05 audit measured that deleting the line
    which PUBLISHES the value survived every accessor test. So this leg reads the column back out of a
    WRITTEN file, and it reads a steady-state zero and a real shift from two different rows."""
    p = tmp_path / "c.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    w.write(WHEN, {"trust": "ntp", "capture_absorbed_sec": 0.0})
    w.write(WHEN, {"trust": "ntp", "capture_absorbed_sec": -3600.0})
    w.close()
    head = _lines(str(p))[0].rstrip().split(";")
    assert head[-3:] == ["capture_absorbed_sec", "capture_absorbed_since", "last_sync_utc"], (
        "each new column is APPENDED LAST, so a positional reader of the earlier ones is unaffected"
    )
    col = head.index("capture_absorbed_sec")
    steady, shifted = (r.split(";") for r in _rows(str(p)))
    assert steady[col] == "0.0", "zero is the steady state and a real measurement, never an absence"
    assert shifted[col] == "-3600.0", "a backward civil step is absorbed, and the night now says so"


def test_host_clock_absorbed_column_does_not_move_the_earlier_ones(tmp_path):
    """The append-never-insert rule, asserted rather than assumed. A positional reader of the thirteen
    earlier columns must be unaffected, which is the whole reason the column went last."""
    p = tmp_path / "c.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    w.write(WHEN, {"trust": "ntp", "stratum": 2, "timebase": "host-disciplined", "capture_absorbed_sec": 1.5})
    w.close()
    head = _lines(str(p))[0].rstrip().split(";")
    assert head[:13] == [
        "Phone timestamp",
        "trust",
        "absolute_ok",
        "synchronized",
        "server",
        "stratum",
        "reference",
        "root_dispersion_ms",
        "jitter_us",
        "packet_count",
        "reason",
        "chrony_skew_ppm",
        "timebase",
    ], head
    cells = _rows(str(p))[0].split(";")
    assert len(cells) == len(head) == 16
    assert cells[1] == "ntp" and cells[5] == "2" and cells[12] == "host-disciplined"
    assert cells[-1] == "", "a daemon that reports no reference update leaves a blank, never an instant"


# ── LinkLogWriter ───────────────────────────────────────────────────────────────────────────────────
def test_link_log_layout_and_connected_flag(tmp_path):
    p = tmp_path / "l.csv"
    w = LinkLogWriter(str(p), fsync=False)
    w.write(WHEN, "Polar H10", True, -56, 80, link_epoch=1)
    w.write(WHEN, "Polar H10", False, None, None)
    w.close()
    # link_epoch (E5), `address` and `battery_mv` were each APPENDED last, so an addition never shifted
    # a column a reader already read. `address` was added 2026-07-26 because `device` is a NAME and a
    # name is not an identity — a mid-night rename split one sensor's history in two.
    #
    # `frames_dropped` and `frames_duplicated` sat at indices 5 and 6 and are RETIRED (2026-11-30,
    # `writers.RETIRED_LINK_COLUMNS`): no producer ever filled them, and there is none to wire.
    assert _lines(str(p))[0].split(";") == [
        "Phone timestamp",
        "device",
        "connected",
        "rssi_dbm",
        "battery_pct",
        "link_epoch",
        "address",
        "battery_mv",
        "event",
    ]
    up, down = (r.split(";") for r in _rows(str(p)))
    assert up[1:5] == ["Polar H10", "1", "-56", "80"]
    assert up[5] == "1", "the reconnect count is recorded"
    assert down[2] == "0" and down[3] == "" and down[4] == "", "absent RSSI/battery must be blank"
    assert down[5] == "", "absent link_epoch must be blank, never a fabricated 0"


def test_the_link_log_declares_its_line_ending(tmp_path, monkeypatch):
    """The link log is read on whatever machine analyses the night, so its line ending is declared, not
    taken from the platform. On Linux the bytes cannot show the difference (see `_open_spy`)."""
    calls = _open_spy(monkeypatch)
    p = str(tmp_path / "Tepna_20260920223636_LINK.csv")
    LinkLogWriter(p, fsync=False).close()
    (kwargs,) = [k for f, _a, k in calls if f == p]
    assert kwargs.get("newline") == "\n"


def test_the_link_log_holds_64_KiB_before_the_disk_sees_a_row(tmp_path):
    """The link log buffers 64 KiB, so a 25 s row costs no write call, and a crash loses at most that.

    Measured 2026-10-20 with a 71-byte row: it reached the disk first at row 925, the row that takes
    the text past 65536 bytes. Re-measured 2026-11-30 after `frames_dropped` and `frames_duplicated`
    were retired: the row is 68 bytes, so the first write lands at row 967 and 65840 bytes of text.
    The BOUND is what this test holds and it is computed from the row, not typed — the two numbers
    above are only the reading. The default buffer (the block size, 4096 here) puts bytes on disk
    within the first 8 KiB of text. A 128 KiB buffer holds them past 128 KiB. Each is a different
    crash-loss bound."""
    import os

    p = str(tmp_path / "Tepna_20260920223636_LINK.csv")
    w = LinkLogWriter(p, flush_interval=1e9, fsync=False)
    first = None
    for i in range(1900):
        w.write(WHEN, "Synthetic H10", True, -50, 90, 1, "SYNTHETIC-ADDR-01")
        if os.path.getsize(p) > 0:
            first = i
            break
    w.close()
    assert first is not None, "135 KiB of rows never reached the disk"
    with open(p, encoding="utf-8") as fh:
        header, row = fh.readline(), fh.readline()
    text = len(header) + (first + 1) * len(row)
    # The text layer passes its rows on in chunks of up to 8 KiB, so the first write lands within one
    # chunk after the binary buffer fills.
    assert 1 << 16 < text <= (1 << 16) + 8192 + len(row), (first, text)


def test_link_log_zero_rssi_is_not_confused_with_absent(tmp_path):
    """An RSSI of 0 dBm is implausible but it IS a reading; blanking it would hide a bad sample, and
    writing 0 for an absent one would invent a perfect link."""
    p = tmp_path / "l.csv"
    w = LinkLogWriter(str(p), fsync=False)
    w.write(WHEN, "D", True, 0, 0)
    w.write(WHEN, "D", True, None, None)
    w.close()
    real, absent = (r.split(";") for r in _rows(str(p)))
    assert real[3] == "0" and real[4] == "0"
    assert absent[3] == "" and absent[4] == ""


def test_the_frame_counter_ARGUMENTS_are_gone_not_merely_unused(tmp_path):
    """This test used to pass `dropped=3, duplicated=0` and read them back out of columns 5 and 6.

    Nothing on this box ever passed either one, and there is no producer to wire (writers
    `RETIRED_LINK_COLUMNS`), so both columns were retired on 2026-11-30. The ARGUMENTS went with them:
    a parameter kept "as the seam a real counter would land on" is how a caller reaches for a cell it
    could only fill by inventing a denominator (§∅). A `TypeError` is the loud form of that refusal."""
    import inspect

    params = set(inspect.signature(LinkLogWriter.write).parameters)
    assert not params & {"dropped", "duplicated"}, params
    p = tmp_path / "l.csv"
    w = LinkLogWriter(str(p), fsync=False)
    with pytest.raises(TypeError):
        w.write(WHEN, "D", True, -50, 90, dropped=3)
    w.write(WHEN, "D", True, -50, 90)
    w.close()
    assert len(_rows(str(p))[0].split(";")) == 9, "five readings, four appended tail columns"


# ── Spo2CsvWriter ───────────────────────────────────────────────────────────────────────────────────
def test_spo2_csv_is_the_vendor_layout(tmp_path):
    """OxyDex's adapter parses this positionally, so the column ORDER is a contract, not a preference."""
    p = tmp_path / "s.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 96, 54, 0)
    w.close()
    rows = _rows(str(p))
    assert len(rows) == 1
    cells = rows[0].split(",")
    assert cells[1:] == ["96", "54", "0"], "order must stay Oxygen Level, Pulse Rate, Motion"


def test_spo2_csv_counts_rows(tmp_path):
    p = tmp_path / "s.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    for _ in range(3):
        w.write(WHEN, 95, 50, 0)
    assert w.rows == 3
    w.close()


# ── flush / close behaviour, shared ─────────────────────────────────────────────────────────────────
ALL_WRITERS = [
    (OxyFrameLogWriter, lambda w: w.write(WHEN, {"spo2": 95})),
    (HostClockLogWriter, lambda w: w.write(WHEN, {"trust": "ntp"})),
    (LinkLogWriter, lambda w: w.write(WHEN, "D", True, -50, 90)),
    (Spo2CsvWriter, lambda w: w.write(WHEN, 96, 54, 0)),
]


@pytest.mark.parametrize("make,write", ALL_WRITERS, ids=lambda v: getattr(v, "__name__", ""))
def test_close_is_idempotent_across_every_writer(tmp_path, make, write):
    """close() runs from `finally` blocks that can execute twice on a teardown race. A raise there
    propagates out of the daemon's shutdown and MASKS whatever actually went wrong.

    LinkLogWriter was the one writer of five that raised here — the other four already swallowed it.
    Parametrised deliberately so the next writer added inherits the contract instead of rediscovering it."""
    w = make(str(tmp_path / "x.csv"), fsync=False)
    write(w)
    w.close()
    w.close()


@pytest.mark.parametrize("make,write", ALL_WRITERS, ids=lambda v: getattr(v, "__name__", ""))
def test_flush_after_close_does_not_raise(tmp_path, make, write):
    """The periodic flush cadence can fire against an already-closed handle during shutdown."""
    w = make(str(tmp_path / "x.csv"), fsync=False)
    write(w)
    w.close()
    w.flush()


def test_a_zero_flush_interval_forces_data_to_disk_immediately(tmp_path):
    """With flush_interval=0 every write flushes, so a hard kill loses nothing. This is what the overnight
    durability argument in the module header depends on."""
    p = tmp_path / "l.csv"
    w = LinkLogWriter(str(p), flush_interval=0, fsync=False)
    w.write(WHEN, "D", True, -50, 90)
    assert len(_rows(str(p))) == 1, "row should be on disk before close()"
    w.close()


# ── ABSENT PULSE RATE IS BLANK, NEVER 0 (VIGIL-PPG-GRID-AUDIT-2026-07-25-BRIEF §5.2) ───────────
# capture.py passed `live["pr"] or 0`, so a pulse rate the ring could not read (parse_live returns
# None outside 20-250) was written as a real-looking 0 into the vendor CSV OxyDex parses positionally.
# Same rule OxyFrameLogWriter's docstring already states: a fabricated 0 is indistinguishable from a
# real reading of 0. Measured against the shipped OxyDex reader, 0 and blank are rejected identically
# (parseInt('') -> NaN and 0 < 20 both `continue`), so this changes no downstream number — it stops the
# FILE asserting a pulse of zero the ring never measured.


def test_absent_pulse_rate_is_written_blank_not_zero(tmp_path):
    p = tmp_path / "spo2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 96, None, 0)
    w.close()
    row = p.read_text().strip().split("\n")[1]
    assert row.split(",")[2] == "", f"absent pulse rate must be blank, got {row.split(',')[2]!r}"
    assert ",0," not in row.split(",", 1)[1] or row.split(",")[3] == "0"


def test_a_real_pulse_rate_still_writes_the_number(tmp_path):
    p = tmp_path / "spo2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 96, 54, 0)
    w.close()
    assert p.read_text().strip().split("\n")[1].split(",")[2] == "54"


def test_a_real_pulse_rate_of_zero_is_impossible_but_would_be_distinguishable(tmp_path):
    """The point of blank-vs-0: the two states must not collide in the file."""
    p = tmp_path / "spo2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 96, None, 0)
    w.write(WHEN, 96, 0, 0)
    w.close()
    rows = p.read_text().strip().split("\n")[1:]
    assert rows[0].split(",")[2] != rows[1].split(",")[2], "absent and zero must be distinguishable"


# ── THE LINK SIDECAR RECORDS AN IDENTITY, NOT JUST A NAME (issue #410 sibling) ─────────────────
# `device` is the human NAME, and a name is not an identity — it is editable from the monitor. On
# 2026-07-25 one re-pair rewrote the Verity's from "Polar Verity Sense" to "Polar Sense 0C301E3F"
# mid-night, so ONE physical sensor was recorded under TWO keys (3 samples vs 1123) and any per-device
# aggregate over that night silently split in half. A MAC cannot be edited and cannot collide.


def test_link_row_carries_the_address(tmp_path):
    p = tmp_path / "link.csv"
    w = LinkLogWriter(str(p), fsync=False)
    w.write(WHEN, "Polar Verity Sense", True, -61, 94, 3, "AA:BB:CC:DD:E0:15")
    w.close()
    head, row = p.read_text().strip().split("\n")
    cols = head.split(";")
    # `battery_mv` was APPENDED after `address` on 2026-11-29, so `address` is not the last column; the
    # two frame-counter columns BEFORE it were retired on 2026-11-30, so it is no longer index 8
    # either. The contract this test holds is the one that survives both: find the column by NAME, and
    # read the value out of the position the header itself gives.
    assert cols[-2:] == ["battery_mv", "event"], "a new column is appended, never inserted"
    i = cols.index("address")
    assert row.split(";")[i] == "AA:BB:CC:DD:E0:15"


def test_a_rename_leaves_the_address_stable(tmp_path):
    """THE regression: the same sensor under two names must still group as one device."""
    p = tmp_path / "link.csv"
    w = LinkLogWriter(str(p), fsync=False)
    w.write(WHEN, "Polar Verity Sense", True, -61, 94, 3, "AA:BB:CC:DD:E0:15")
    w.write(WHEN, "Polar Sense 0C301E3F", True, -63, 94, 3, "AA:BB:CC:DD:E0:15")
    w.close()
    head, *body = p.read_text().strip().split("\n")
    rows = [r.split(";") for r in body]
    i = head.split(";").index("address")
    assert len({r[1] for r in rows}) == 2, "precondition: the NAME did change"
    # BY NAME, not `r[-1]`: the last column has been `battery_mv` since 2026-11-29, so the old form
    # grouped two blank voltages and would have passed with the address column removed entirely.
    assert {r[i] for r in rows} == {"AA:BB:CC:DD:E0:15"}, "the address must group them as one device"


def test_the_five_READING_columns_are_unshifted(tmp_path):
    """The five columns an addition never shifted, and a retirement did not shift either.

    Every column this sidecar has ever gained was appended at the tail: `link_epoch` 2026-07-21,
    `address` 2026-07-26, `battery_mv` 2026-11-29. Retiring `frames_dropped` and `frames_duplicated`
    on 2026-11-30 moved those three tail columns two places left — and left the five readings here
    where they have always been, which is why a reader of them is unaffected by any of the four
    changes. Index 5 is no longer a permanently blank cell, so read the tail BY NAME."""
    p = tmp_path / "link.csv"
    w = LinkLogWriter(str(p), fsync=False)
    w.write(WHEN, "H10", True, -55, 30, 7, "AA:BB:CC:DD:EE:FF")
    w.close()
    head, row = p.read_text().strip().split("\n")
    assert head.split(";")[:5] == ["Phone timestamp", "device", "connected", "rssi_dbm", "battery_pct"]
    c = row.split(";")
    assert c[1] == "H10" and c[2] == "1" and c[3] == "-55" and c[4] == "30"
    assert c[head.split(";").index("link_epoch")] == "7"


def test_a_missing_address_is_blank_not_fabricated(tmp_path):
    p = tmp_path / "link.csv"
    w = LinkLogWriter(str(p), fsync=False)
    w.write(WHEN, "H10", False, None, None)
    w.close()
    assert p.read_text().strip().split("\n")[1].split(";")[-1] == ""


# ═══════════════════════════════════════════════════════════════════════════════════════════════════
# MUTATION PASS 2026-08-02 — the durability default, and the columns nobody read past the third
#
# Measured: 568 mutants, 137 surviving (76 % killed). Two shapes account for most of it.
#
# 1. `fsync: bool = True` is a FAIL-SAFE DEFAULT and every test in this file passes `fsync=False`
#    explicitly — so nothing pinned it, in any of the five writers. Flipped, the box writes a whole
#    night into page cache and calls it recorded. This is the same finding the audit already made once
#    on `alerts.Notifier(enabled=False)`; it is worth stating that it recurs.
# 2. A row is a delimited record and the assertions read the first three cells. Twenty-four mutants of
#    `HostClockLogWriter.write` rename or null a column key — `st.get("stratum")` → `st.get(None)` —
#    and every one survived, because no test ever looked past `cells[3]`.
# ═══════════════════════════════════════════════════════════════════════════════════════════════════

import os as _os

import writers as _w


# Renamed from ALL_WRITERS, which the table at the top of this file already owns. That one is
# (class, write-action); this one is (class, constructor kwargs) — a different table with a
# different shape, and it silently shadowed the first for every use below this line. mypy
# reported it as six incompatible rows, which is the collision seen from the type side.
WRITER_CTOR_KWARGS: list[tuple[type, dict[str, str]]] = [
    (_w.StreamWriter, {"stream": "ecg"}),
    (OxyFrameLogWriter, {}),
    (HostClockLogWriter, {}),
    (LinkLogWriter, {}),
    (Spo2CsvWriter, {}),
]


@pytest.mark.parametrize("cls,kw", WRITER_CTOR_KWARGS, ids=lambda v: getattr(v, "__name__", ""))
def test_every_writer_fsyncs_by_default(tmp_path, monkeypatch, cls, kw):
    """The `fsync=True` default in all five writers, plus `self._fsync` being stored at all.

    This is the difference between "the night is on the disk" and "the night is in page cache", and it
    is the whole reason these writers exist rather than a bare `open()`. The box loses power; the
    capture is the only copy. Every test in this file constructs with `fsync=False` — correctly, to
    stay fast — which is exactly how the default came to be unpinned in five places at once."""
    # patch the real os module: LinkLogWriter.flush does its own `import os` inside the function, so
    # patching writers.os alone would miss it
    synced = []
    monkeypatch.setattr(_os, "fsync", lambda fd: synced.append(fd))
    # The barrier is queued to a worker since 2026-09-10 (writers._submit_fsync), so run it inline —
    # otherwise this asserts against a thread that has not been scheduled yet and is a race, not a
    # test. What it pins is unchanged: the DEFAULT is fsync=True and flush() reaches the platform.
    monkeypatch.setattr(_w, "_submit_fsync", lambda dup, health: _w._do_fsync(dup, health))
    w = cls(str(tmp_path / "x.dat"), **kw)  # no fsync= — the default is the subject
    try:
        assert w._fsync is True, "durability is opt-OUT, never opt-in"
        w.flush()
        assert synced, "flush() must actually reach the platform, not just the buffer"
        assert all(isinstance(fd, int) for fd in synced), (
            "os.fsync is handed a real descriptor — `os.fsync(None)` raises TypeError past the "
            "OSError/ValueError the flush catches"
        )
    finally:
        w._fsync = False
        w.close()


def test_the_host_clock_row_carries_every_column_it_promises(tmp_path):
    """Twenty-four survivors lived in this one `";".join(...)`: `st.get("stratum")` → `st.get(None)`,
    `"reference"` → `"REFERENCE"`, a whole field replaced by None. The existing assertions read
    `cells[1]`, `[2]`, `[3]` and the last one — so the six columns in between were free to be anything.

    This sidecar is the evidence that lets a future reader tell "stratum-1 PPS all night" from "the box
    free-ran on its RTC". Every column silently blank is that question becoming unanswerable again."""
    p = tmp_path / "c.csv"
    w = HostClockLogWriter(str(p), fsync=False)
    w.write(
        WHEN,
        {
            "trust": "ntp",
            "absolute_ok": True,
            "synchronized": False,
            "server": "192.168.0.61",
            "stratum": 2,
            "reference": "PPS",
            "root_dispersion_ms": 3.5,
            "jitter_us": 120,
            "packet_count": 9,
            "reason": "normal",
            "chrony_skew_ppm": 0.123,
            "timebase": "host-disciplined",
            "capture_absorbed_sec": -3600.0,
            "capture_absorbed_since": "2026-07-19T02:00:00.000",
            "last_sync_utc": "2026-07-19T07:03:58Z",
        },
    )
    w.close()
    header, row = _lines(str(p))[0], _rows(str(p))[0]
    assert header.split(";") == [
        "Phone timestamp",
        "trust",
        "absolute_ok",
        "synchronized",
        "server",
        "stratum",
        "reference",
        "root_dispersion_ms",
        "jitter_us",
        "packet_count",
        "reason",
        "chrony_skew_ppm",
        "timebase",
        "capture_absorbed_sec",
        "capture_absorbed_since",
        "last_sync_utc",
    ]
    assert row.split(";") == [
        "2026-07-19T03:04:05.678",
        "ntp",
        "1",
        "0",
        "192.168.0.61",
        "2",
        "PPS",
        "3.5",
        "120",
        "9",
        "normal",
        "0.123",
        "host-disciplined",
        "-3600.0",
        "2026-07-19T02:00:00.000",
        "2026-07-19T07:03:58Z",
    ], "every column, in the header's order — a reader keys on position"


def test_the_link_row_carries_every_column_it_promises(tmp_path):
    """The sibling assertion, for the sidecar that answers 'were the RADIO conditions degrading' when
    there is a gap at 03:00."""
    p = tmp_path / "l.csv"
    w = LinkLogWriter(str(p), fsync=False)
    w.write(WHEN, "Polar H10", True, -56, 80, link_epoch=3)
    w.close()
    header, row = _lines(str(p))[0], _rows(str(p))[-1]
    assert row.split(";")[: len(header.split(";"))] == row.split(";"), (
        "the row may not carry more fields than the header names"
    )
    assert len(row.split(";")) == len(header.split(";")), (
        "nor fewer — a positional reader cannot tell a short row from a blank field"
    )


def test_the_link_header_records_which_radio_captured_the_night(tmp_path):
    """Mutants 24/25: `hci or 'unknown'` → `'UNKNOWN'` / a mangled literal. The provenance comment is
    the only record of WHICH of the box's three BLE adapters a night came off — and 'unknown' is a
    deliberate honest value, not a placeholder to be restyled."""
    p = tmp_path / "l.csv"
    LinkLogWriter(str(p), fsync=False, adapter="hci1", hci="AA:BB:CC:DD:E0:65").close()
    assert _lines(str(p))[0] == "# adapter=hci1 hci=AA:BB:CC:DD:E0:65"
    # the honest half-known case: an adapter was pinned but never resolved to an address
    q = tmp_path / "m.csv"
    LinkLogWriter(str(q), fsync=False, adapter="hci1", hci=None).close()
    assert _lines(str(q))[0] == "# adapter=hci1 hci=unknown", (
        "'unknown' is a deliberate honest value, not a placeholder to restyle"
    )
    # the OTHER half-known case, and the one nothing reached: resolved to an hci index with no BD_ADDR
    # pinned. `adapter or 'default'` survived because every test above passed an adapter — so 'default'
    # was never printed, and it says something different from 'unknown': nobody pinned a radio, as
    # against a pinned radio that did not resolve.
    h = tmp_path / "o.csv"
    LinkLogWriter(str(h), fsync=False, adapter=None, hci="hci0").close()
    assert _lines(str(h))[0] == "# adapter=default hci=hci0", _lines(str(h))[0]
    # and no pin at all writes no comment, rather than a comment full of defaults
    r = tmp_path / "n.csv"
    LinkLogWriter(str(r), fsync=False).close()
    assert _lines(str(r))[0].startswith("Phone timestamp;")


@pytest.mark.parametrize("cls,kw", WRITER_CTOR_KWARGS, ids=lambda v: getattr(v, "__name__", ""))
def test_a_writer_remembers_the_path_it_opened(tmp_path, cls, kw):
    """`self.path = None` survived in every writer. `nightqc`, the archiver and the monitor all ask a
    live writer where it is writing; None there is a night that cannot be found while it is being
    recorded."""
    p = str(tmp_path / "x.dat")
    w = cls(p, **kw, fsync=False)
    try:
        assert w.path == p
    finally:
        w.close()


@pytest.mark.parametrize(
    "cls,writer",
    [
        (HostClockLogWriter, lambda w: w.write(WHEN, {"trust": "ntp"})),
        (LinkLogWriter, lambda w: w.write(WHEN, "d", True, -50, 90, link_epoch=1)),
        (Spo2CsvWriter, lambda w: w.write(WHEN, 97, 60, 0)),
    ],
    ids=lambda v: getattr(v, "__name__", ""),
)
def test_the_row_counter_starts_at_zero_and_counts_one_per_row(tmp_path, cls, writer):
    """`self.rows = 0` → `1`, `rows += 1` → `+= 2` / `-= 1`. Nothing asserted the counter's ORIGIN, so
    an off-by-one that persists for the whole night was invisible. `nightqc` reads it to decide whether
    a sidecar has content."""
    w = cls(str(tmp_path / "x.csv"), fsync=False)
    try:
        assert w.rows == 0, "an open, unwritten sidecar has written nothing"
        for _ in range(3):
            writer(w)
        assert w.rows == 3
    finally:
        w.close()


@pytest.mark.parametrize(
    "cls,writer",
    [
        (HostClockLogWriter, lambda w: w.write(WHEN, {"trust": "ntp"})),
        (LinkLogWriter, lambda w: w.write(WHEN, "d", True, -50, 90, link_epoch=1)),
        (OxyFrameLogWriter, lambda w: w.write(WHEN, {"spo2": 97})),
        (Spo2CsvWriter, lambda w: w.write(WHEN, 97, 60, 0)),
    ],
    ids=lambda v: getattr(v, "__name__", ""),
)
def test_the_flush_clock_survives_more_than_one_flush(tmp_path, cls, writer):
    """`self._last_flush = now` → `None`, in four writers. The FIRST flush still works, which is all any
    test exercised; the SECOND write then evaluates `now - None` and raises out of the write path,
    taking the capture with it. A cadence variable has to survive being used."""
    w = cls(str(tmp_path / "x.csv"), flush_interval=0, fsync=False)
    try:
        writer(w)
        writer(w)  # the write after the first flush is where None detonates
        writer(w)
    finally:
        w.close()
    assert len(_rows(str(tmp_path / "x.csv"))) == 3, "all three rows survived the flush cadence"


@pytest.mark.parametrize(
    "cls,writer",
    [
        (HostClockLogWriter, lambda w: w.write(WHEN, {"trust": "ntp"})),
        (LinkLogWriter, lambda w: w.write(WHEN, "d", True, -50, 90, link_epoch=1)),
        (OxyFrameLogWriter, lambda w: w.write(WHEN, {"spo2": 97})),
        (Spo2CsvWriter, lambda w: w.write(WHEN, 97, 60, 0)),
    ],
    ids=lambda v: getattr(v, "__name__", ""),
)
def test_a_long_flush_interval_really_does_defer_the_flush(tmp_path, monkeypatch, cls, writer):
    """`now - self._last_flush` → `now + self._last_flush`, in five places. Monotonic time is a large
    positive number, so the sum always clears any interval and every single row is flushed and fsynced
    — the pathological case these writers are buffered to avoid. Nothing noticed, because a flush that
    happens too OFTEN produces byte-identical output."""
    flushes = []
    w = cls(str(tmp_path / "x.csv"), flush_interval=3600.0, fsync=False)
    monkeypatch.setattr(w, "flush", lambda: flushes.append(1))
    try:
        writer(w)
        writer(w)
        assert flushes == [], "an hour-long interval must not flush on the first two rows"
    finally:
        monkeypatch.undo()
        w.close()


# ── The cross-lane gate: the JS fixture must track this header ───────────────────────────────────────


def test_oxyframe_header_is_the_single_source_the_js_fixture_tracks():
    """`tests/dex-tests.js` asserts `oxydex-dsp.parseCSV` ingests this sidecar byte-identically, using a
    HAND-WRITTEN header string. Two hand-written copies of one layout is how it goes stale: append a
    column here and that fixture passes forever against a layout no capture will ever produce again.
    Its own docstring warns about precisely that and could not prevent it, because nothing connected the
    two strings. This is the connection.

    Asserted from the Python side because this is where the layout is DEFINED — the JS lane is the
    consumer, and a consumer cannot be the authority on its input's shape."""
    import pathlib

    js = pathlib.Path(__file__).resolve().parents[2] / "tests" / "dex-tests.js"
    if not js.exists():  # pragma: no cover - capture-host shipped alone
        pytest.skip("JS lane not present in this checkout")
    text = js.read_text(encoding="utf-8")
    hdr = [ln for ln in text.splitlines() if "Phone timestamp;duration_s;pi_pct" in ln]
    assert hdr, "the OXYFRAME fixture vanished from dex-tests.js — it is the only cross-lane check"
    # AT LEAST ONE, not every one. The group deliberately keeps a NARROWER fixture too, proving a reader
    # written against the original 10 columns still parses a widened file — that one must STAY narrow,
    # and demanding the current header from it would force the append-only rule to be broken in order to
    # satisfy the test that protects it. What must track the writer is the WIDEST fixture: the one
    # standing in for what a capture actually produces today.
    assert any(OXYFRAME_HEADER in ln for ln in hdr), (
        "dex-tests.js's widest OXYFRAME fixture is stale against writers.OXYFRAME_COLUMNS.\n"
        f"  writers.py: {OXYFRAME_HEADER}\n"
        + "".join(f"  fixture   : {ln.strip()}\n" for ln in hdr)
        + "APPEND the new column(s) to that fixture's header AND to each of its rows."
    )


def test_oxyframe_columns_are_append_only_at_the_known_prefix():
    """The first ten names are the original layout and a positional reader still depends on them. This
    pins the PREFIX, not the length, so appending stays free and reordering does not."""
    assert OXYFRAME_COLUMNS[:10] == (
        "Phone timestamp",
        "duration_s",
        "pi_pct",
        "motion",
        "spo2",
        "pr",
        "contact",
        "battery_pct",
        "batt_state",
        "flag",
    )
    assert len(set(OXYFRAME_COLUMNS)) == len(OXYFRAME_COLUMNS), "duplicate column name"


# ── RingClockLogWriter — the ring's RTC history on disk ─────────────────────────────────────────────
def test_ring_clock_log_header_and_blank_discipline(tmp_path):
    """Blanks, never fabricated zeros: a push row has no offset (the NEXT read verifies it), and a
    read row has no battery fields."""
    w = RingClockLogWriter(str(tmp_path / "x_RTCLOG.csv"))
    w.write(dt.datetime(2026, 8, 20, 5, 0, 0), "push")
    w.write(dt.datetime(2026, 8, 20, 5, 0, 2), "read", rtc_offset_s=0.3)
    w.write(
        dt.datetime(2026, 8, 20, 5, 0, 3),
        "battery",
        battery_state=0,
        battery_level=100,
        battery_raw2=242,
        battery_raw3=16,
    )
    w.write(dt.datetime(2026, 8, 20, 5, 5, 0), "phase", rtc_offset_s=0.271, rtt_ms=64)
    w.close()
    lines = (tmp_path / "x_RTCLOG.csv").read_text().splitlines()
    assert lines[0] == "Phone timestamp;event;rtc_offset_s;battery_state;battery_level;battery_raw2;battery_raw3;rtt_ms"
    assert lines[1].endswith(";push;;;;;;"), lines[1]
    assert lines[2].endswith(";read;0.3;;;;;"), "a read that measured no round trip leaves the column blank"
    assert lines[3].endswith(";battery;;0;100;242;16;"), lines[3]
    assert lines[4].endswith(";phase;0.271;;;;;64"), lines[4]
    assert w.rows == 4


def test_ring_clock_log_close_is_guarded(tmp_path):
    """Same guarantee as every sibling: flush/close after close must swallow, not raise — including a
    handle whose close itself raises (a torn filesystem), which a double-close alone never exercises."""
    w = RingClockLogWriter(str(tmp_path / "y_RTCLOG.csv"))
    w.write(dt.datetime(2026, 8, 20, 5, 0, 0), "read", rtc_offset_s=-1.2)
    w.close()
    w.flush()
    w.close()

    class _Torn:
        def flush(self):
            raise OSError("gone")

        def close(self):
            raise OSError("gone")

        def fileno(self):
            raise OSError("gone")

    w2 = RingClockLogWriter(str(tmp_path / "y2_RTCLOG.csv"))
    w2._fh.close()
    w2._fh = _Torn()
    w2.flush()  # OSError swallowed
    w2.close()  # OSError swallowed


def test_ring_clock_log_flush_interval(tmp_path, monkeypatch):
    """Rows inside the interval buffer; a row past it flushes — the same cadence contract as LinkLog."""
    import writers as _writers_mod

    t = [1000.0]
    monkeypatch.setattr(_writers_mod._time, "monotonic", lambda: t[0])
    w = RingClockLogWriter(str(tmp_path / "z_RTCLOG.csv"), flush_interval=10, fsync=False)
    w.write(dt.datetime(2026, 8, 20, 5, 0, 0), "read", rtc_offset_s=0.1)
    assert "0.1" not in (tmp_path / "z_RTCLOG.csv").read_text(), "a row inside the interval stays buffered"
    t[0] = 1011.0
    w.write(dt.datetime(2026, 8, 20, 5, 0, 30), "read", rtc_offset_s=0.2)
    assert "0.2" in (tmp_path / "z_RTCLOG.csv").read_text()
    w.close()


def test_ring_clock_log_default_lands_every_row_without_a_later_write(tmp_path, monkeypatch):
    """The default writer puts each row on disk at once. A burst right after open (a reconnect) and
    the last row of a burst must not wait for the next burst ten minutes later (2026-12-11)."""
    import writers as _writers_mod

    monkeypatch.setattr(_writers_mod._time, "monotonic", lambda: 1000.0)
    path = tmp_path / "d_RTCLOG.csv"
    w = RingClockLogWriter(str(path), fsync=False)
    w.write(dt.datetime(2026, 12, 11, 21, 12, 33), "read", rtc_offset_s=-2.9)
    assert ";read;-2.9;;;;" in path.read_text()
    w.write(dt.datetime(2026, 12, 11, 21, 12, 33), "battery", battery_state=0, battery_level=100)
    assert ";battery;;0;100;;" in path.read_text()
    w.close()


def test_ring_clock_log_default_fsyncs_each_row(tmp_path):
    """The default writer fsyncs: a flushed row that sits in the page cache dies with the box."""
    w = RingClockLogWriter(str(tmp_path / "f_RTCLOG.csv"))
    calls = []
    w._health.fsync = lambda fh: calls.append(fh)
    w.write(dt.datetime(2026, 12, 11, 21, 12, 33), "read", rtc_offset_s=-2.9)
    assert len(calls) == 1
    w._fh.close()


def test_ring_clock_log_failure_warning_names_the_file(tmp_path, caplog):
    """A failed flush logs the path of the file that may not be on disk."""
    path = tmp_path / "h_RTCLOG.csv"
    w = RingClockLogWriter(str(path), fsync=False)

    class _Eio:
        def flush(self):
            raise OSError(5, "EIO")

    real = w._fh
    w._fh = _Eio()
    with caplog.at_level("WARNING"):
        w.flush()
    assert str(path) in caplog.text
    real.close()


def test_ring_clock_log_resume_boundaries(tmp_path):
    """An empty file is a fresh start and gets the header. A file of one byte is a resume: its byte
    stays and no second header lands in it."""
    empty = tmp_path / "e_RTCLOG.csv"
    empty.write_text("")
    w = RingClockLogWriter(str(empty), fsync=False)
    assert w.resumed is False
    w.close()
    assert empty.read_text().startswith("Phone timestamp;event;")

    one = tmp_path / "o_RTCLOG.csv"
    one.write_text("\n")
    w = RingClockLogWriter(str(one), fsync=False)
    assert w.resumed is True
    w.write(dt.datetime(2026, 12, 11, 21, 12, 33), "read", rtc_offset_s=-2.9)
    w.close()
    assert one.read_text() == "\n2026-12-11T21:12:33.000;read;-2.9;;;;;\n"


# ── OxyLifeLogWriter (OxyII G4 lifecycle sidecar) ───────────────────────────────────────────────────


class _FakeTransition:
    def __init__(self, row):
        self._row = row

    def as_row(self):
        return self._row


def test_oxylife_writer_header_and_rows(tmp_path):
    import writers

    p = tmp_path / "OXYLIFE.csv"
    w = writers.OxyLifeLogWriter(str(p), device="O2R-01")
    w.write(_FakeTransition("W;1.0;not_seen;connecting;scan;O2R-01;s1;"))
    w.write(_FakeTransition("W;2.0;connecting;connected;up;O2R-01;s1;"))
    w.close()
    lines = p.read_text().splitlines()
    assert lines[0] == "# device=O2R-01"
    # `axis` appended 2026-08-24 (blank = link, "rec" = recording axis) — append-never-insert asserted:
    # the original eight names are unmoved and the new name is LAST.
    assert lines[1] == "host_wall;host_monotonic;prev;new;reason;device;session;failure;axis;closed_at_duration"
    assert lines[1].startswith("host_wall;host_monotonic;prev;new;reason;device;session;failure")
    assert lines[2].endswith("scan;O2R-01;s1;") and lines[3].startswith("W;2.0;connecting;connected")
    assert w.rows == 2


def test_oxylife_writer_names_the_closing_counter_and_a_RESUMED_file_keeps_its_OLDER_header(tmp_path):
    """`closed_at_duration` was appended 2026-10-28 so a host restart can restore the counter a close
    had already measured (O2RING-BOOT-RECOVERY-DECISION §5). A FRESH file gets the ten-name header. A
    file this night already holds keeps its nine-name one, because the writer appends and never
    rewrites — which is why the reader decides the column by cell count, not by header width."""
    import oxy_lifecycle
    import writers

    fresh = tmp_path / "fresh.csv"
    w = writers.OxyLifeLogWriter(str(fresh), device="O2R-01")
    w.write(_FakeTransition("2026-10-28T03:00:00+00:00;1.0;recording;end_candidate;r;O2R-01;s1;;rec;412"))
    w.close()
    assert fresh.read_text().splitlines()[1].endswith(";axis;closed_at_duration")

    old = tmp_path / "resumed.csv"
    old.write_text("# device=O2R-01\nhost_wall;host_monotonic;prev;new;reason;device;session;failure;axis\n")
    w2 = writers.OxyLifeLogWriter(str(old), device="O2R-01")
    assert w2.resumed is True
    w2.write(_FakeTransition("2026-10-28T03:00:00+00:00;1.0;recording;end_candidate;r;O2R-01;s1;;rec;412"))
    w2.close()
    lines = old.read_text().splitlines()
    assert lines[1] == "host_wall;host_monotonic;prev;new;reason;device;session;failure;axis"
    assert oxy_lifecycle.rec_journal_rows(old.read_text())[0][3] == 412, "the row still reads, under the old header"


def test_oxylife_writer_APPENDS_across_daemon_restarts_instead_of_wiping_the_night(tmp_path):
    """Until 2026-09-20 this writer opened `OXYLIFE.csv` with "w". The file is one fixed name per night
    and the daemon restarts ~11–15 times a day, so each restart erased every earlier process's rows —
    the 2026-09-10 file held 21 connect attempts against ~250 in the journal. A second open on a
    non-empty file must CONTINUE it: one preamble, one header, every row from both processes, and the
    writer says which case it is in (`resumed`)."""
    import writers

    p = tmp_path / "OXYLIFE.csv"
    w1 = writers.OxyLifeLogWriter(str(p), device="O2R-01")
    assert w1.resumed is False
    w1.write(_FakeTransition("W;1.0;not_seen;connecting;scan;O2R-01;s1;"))
    w1.write(_FakeTransition("W;2.0;connecting;disconnected;session ended;O2R-01;s1;device_unavailable"))
    w1.close()
    w2 = writers.OxyLifeLogWriter(str(p), device="O2R-01")  # the daemon restarted
    assert w2.resumed is True
    w2.write(_FakeTransition("W;3.0;not_seen;connecting;scan;O2R-01;s2;"))
    w2.close()
    lines = p.read_text().splitlines()
    assert lines[0] == "# device=O2R-01" and lines[1].startswith("host_wall;")
    assert (
        sum(ln.startswith("# device=") for ln in lines) == 1 and sum(ln.startswith("host_wall;") for ln in lines) == 1
    )
    assert [ln.split(";")[1] for ln in lines[2:]] == ["1.0", "2.0", "3.0"], "all three rows, in order, nothing wiped"
    assert w2.rows == 1, "the counter is per process; the FILE is per night"


def test_oxylife_writer_treats_an_EMPTY_existing_file_as_fresh(tmp_path):
    """A zero-byte file (a crash between open and header) gets the preamble + header, not a headerless
    append — the same rule as `SessionSidecar`'s `fresh` test."""
    import writers

    p = tmp_path / "OXYLIFE.csv"
    p.write_text("")
    w = writers.OxyLifeLogWriter(str(p), device="O2R-01")
    assert w.resumed is False
    w.write(_FakeTransition("W;1.0;a;b;r;;;"))
    w.close()
    assert p.read_text().splitlines()[:2] == [
        "# device=O2R-01",
        "host_wall;host_monotonic;prev;new;reason;device;session;failure;axis;closed_at_duration",
    ]


def test_oxylife_writer_omits_the_device_comment_when_absent(tmp_path):
    import writers

    p = tmp_path / "OXYLIFE.csv"
    w = writers.OxyLifeLogWriter(str(p))  # no device
    w.write(_FakeTransition("W;1.0;a;b;r;;;"))
    w.close()
    lines = p.read_text().splitlines()
    assert lines[0].startswith("host_wall;")  # header first, no device comment line
    assert not any(ln.startswith("# device=") for ln in lines)


def test_oxylife_writer_flushes_on_cadence(tmp_path):
    import writers

    p = tmp_path / "OXYLIFE.csv"
    w = writers.OxyLifeLogWriter(str(p), flush_interval=0.0)  # 0 → flush every write (cadence elapsed)
    w.write(_FakeTransition("W;1.0;a;b;r;;;"))
    assert p.read_text().count("\n") >= 2  # header + row already on disk (flushed)
    w.close()


def test_oxylife_writer_close_is_guarded_and_idempotent(tmp_path):
    import writers

    p = tmp_path / "OXYLIFE.csv"
    w = writers.OxyLifeLogWriter(str(p))
    w.close()
    w.close()  # double close → guarded, no raise
    w.flush()  # flush after close → guarded, no raise


def test_oxylife_writer_without_fsync_still_flushes(tmp_path):
    """fsync=False takes the branch that skips os.fsync — the row is still flushed to the OS buffer."""
    import writers

    p = tmp_path / "OXYLIFE.csv"
    w = writers.OxyLifeLogWriter(str(p), flush_interval=0.0, fsync=False)
    w.write(_FakeTransition("W;1.0;a;b;r;;;"))
    assert "a;b;r" in p.read_text()
    w.close()


def test_oxylife_writer_fsyncs_by_DEFAULT_and_the_health_record_names_ITS_OWN_file(tmp_path, monkeypatch):
    """A lifecycle sidecar that never reached the platter is exactly the file a 3am reader needs after
    a machine failure, so the disk barrier is the DEFAULT and a caller opts out of it. The health
    record carries this path because every failure line and every SLOW report is read per file."""
    import writers

    synced = []
    monkeypatch.setattr(writers._FlushHealth, "fsync", lambda self, fh: synced.append(self.path))
    p = tmp_path / "OXYLIFE.csv"
    w = writers.OxyLifeLogWriter(str(p), flush_interval=0.0)  # fsync not passed: the default decides
    w.write(_FakeTransition("W;1.0;a;b;r;;;"))
    assert synced == [str(p)], "one barrier, and the record names this file"
    assert w.path == str(p)
    off = writers.OxyLifeLogWriter(str(tmp_path / "off.csv"), flush_interval=0.0, fsync=False)
    off.write(_FakeTransition("W;1.0;a;b;r;;;"))
    assert synced == [str(p)], "fsync=False removes the barrier and nothing else"
    w.close()
    off.close()


def test_oxylife_writer_treats_a_ONE_BYTE_file_as_a_night_already_under_way(tmp_path):
    """One byte that is a whole line is the smallest file with a night already in it. Opening it fresh
    to write a header would truncate that process's night — the 2026-09-20 wipe in miniature. One byte
    of a torn row is no line, and `test_torn_tail` holds that case."""
    import writers

    p = tmp_path / "OXYLIFE.csv"
    p.write_text("\n")
    w = writers.OxyLifeLogWriter(str(p), device="O2R-01")
    assert w.resumed is True
    w.write(_FakeTransition("W;1.0;a;b;r;;;"))
    w.close()
    text = p.read_text()
    assert text.startswith("\n") and "# device=" not in text


def test_oxylife_writer_close_swallows_a_raising_handle(tmp_path):
    """close() is guarded: a handle that raises on close is swallowed, never propagated into a teardown."""
    import writers

    w = writers.OxyLifeLogWriter(str(tmp_path / "OXYLIFE.csv"), fsync=False)

    class _Boom:
        def flush(self):
            pass

        def close(self):
            raise ValueError("boom")

    w._fh = _Boom()
    w.close()  # the except swallows it — no raise


def test_alarm_raw_round_trips_into_the_oxyframe_sidecar(tmp_path):
    """RT_PARAM byte [14], appended 2026-09-06. Two rows: one carrying the byte, one whose frame was
    too short to have it — the second must land BLANK, not `0`, because a zero there reads as "no
    alarms" on a measurement that never happened."""
    p = tmp_path / "f.txt"
    w = OxyFrameLogWriter(str(p), fsync=False)
    w.write(WHEN, {"duration": 1, "spo2": 96, "pr": 60, "contact": 1, "alarm_raw": 0b11_01_10_01, "run_status": 2})
    w.write(WHEN, {"duration": 2, "spo2": 96, "pr": 60, "contact": 1, "alarm_raw": None, "run_status": 2})
    w.close()
    lines = _lines(str(p))
    hdr = lines[0].split(";")
    assert hdr == list(OXYFRAME_COLUMNS), "the header must be the single source, not a hand-written copy"
    i = hdr.index("alarm_raw")
    assert lines[1].split(";")[i] == str(0b11_01_10_01)
    assert lines[2].split(";")[i] == "", "an absent byte writes blank, never 0"
    assert hdr[-1] == "run_status", "append-only: alarm_raw went BEFORE run_status, matching writers.py"


# ── CAPTURE-FILESET-RESUME for the RING (residue 2026-09-06-ring-fileset-never-resumes) ────────────────────
# The trap the residue row names: the ring's three sidecar writers opened "w", so adding the resume
# decision ALONE would truncate the very file it resumes onto. #2166 already cost one writer that way.

import pytest as _pytest

import writers as _w


@_pytest.mark.parametrize(
    "cls,header_frag",
    [
        (_w.Spo2CsvWriter, "Oxygen Level"),
        (_w.RingClockLogWriter, "rtc_offset_s"),
        (_w.OxyFrameLogWriter, None),  # header is OXYFRAME_HEADER, matched by first-line identity
    ],
)
def test_RING_SIDECAR_WRITERS_APPEND_ONTO_A_RESUMED_FILE_INSTEAD_OF_TRUNCATING_IT(tmp_path, cls, header_frag):
    """🔴 Open "w" here and the resumed set loses everything written before the reconnect.

    This is the half of the ring-resume fix that has nothing to do with resuming: the decision to reuse
    a stamp is upstream, but if these writers still truncate then reusing it DESTROYS data rather than
    continuing it — strictly worse than the fragmentation it was meant to remove."""
    p = str(tmp_path / "x.csv")
    w1 = cls(p)
    w1.close()  # read AFTER close: the header sits in a 64 KB buffer until then
    before = open(p, encoding="utf-8").read()
    assert before.strip(), "the first open must have written a header to resume onto"

    w2 = cls(p)  # same path == the resumed set
    w2.close()
    after = open(p, encoding="utf-8").read()

    assert after.startswith(before), "resumed open TRUNCATED the file it was appending to"
    assert len(after.splitlines()) == len(before.splitlines()), "header re-emitted mid-file on resume"
    hdr = before.splitlines()[0]
    assert after.splitlines().count(hdr) == 1, "exactly one header must survive a resume"


def test_A_FRESH_PATH_STILL_GETS_ITS_HEADER(tmp_path):
    """The control for the test above: self-detection must not suppress the header on a NEW file.
    Without this leg, a writer that never emitted a header at all would pass the resume assertions."""
    for cls in (_w.Spo2CsvWriter, _w.RingClockLogWriter, _w.OxyFrameLogWriter):
        p = str(tmp_path / f"{cls.__name__}.csv")
        w = cls(p)
        w.close()
        assert _os.path.getsize(p) > 0, f"{cls.__name__} wrote no header to a fresh file"


# ── The note that keeps a per-device glob from manufacturing an absence ─────────────────────────────
#
# Residue 2026-09-22-link-sidecar-is-box-wide-not-per-device: the link sidecar is `Tepna_<stamp>_LINK.csv`
# — one per session for the whole box, because the ADAPTER is box-wide — while every device stream is
# `<Vendor>_<Model>_<id>_<stamp>_<TAG>`. The obvious per-device glob therefore returns nothing, and on
# 2026-09-22 that nothing was reported to the owner as "the battery level is persisted nowhere" while 14
# files in the same folder carried `battery_pct` with H10 rows in every one.


def test_the_glob_that_MANUFACTURED_the_absence_still_returns_nothing_and_the_note_says_where_to_look(tmp_path):
    """The defect reproduced, then answered. Executed, not asserted about: the glob really runs."""
    import glob
    import os

    import writers

    night = tmp_path / "2026-09-20"
    night.mkdir()
    w = LinkLogWriter(str(night / "Tepna_20260920223636_LINK.csv"), fsync=False)
    w.write(dt.datetime(2026, 9, 20, 22, 36, 36), "Polar H10", True, -61, 100, address="AA:BB:CC:DD:E0:1A")
    w.close()

    # the reasonable reading, and its answer: a per-device glob over a box-wide file finds nothing
    assert glob.glob(str(night / "Polar_H10*_LINK.csv")) == []
    assert len(glob.glob(str(night / "Tepna_*_LINK.csv"))) == 1, "the rows were there the whole time"

    note = night / writers.SIDECAR_NOTE_NAME
    assert note.exists(), "a night with a box-wide sidecar must name it"
    text = note.read_text(encoding="utf-8")
    assert "Polar_H10*_LINK.csv" in text and "no match" in text, text
    assert "Tepna_*_LINK.csv" in text
    assert "`device` / `address` COLUMNS" in text, "it must say what to select on INSTEAD"
    # the H10's row is reachable exactly the way the note says it is
    rows = (night / "Tepna_20260920223636_LINK.csv").read_text(encoding="utf-8").splitlines()
    assert any(r.split(";")[1] == "Polar H10" and r.split(";")[4] == "100" for r in rows[1:]), rows
    assert os.path.basename(writers.SIDECAR_NOTE_NAME) == writers.SIDECAR_NOTE_NAME, "a name, not a path"


def test_the_note_is_GENERATED_from_the_tag_list_not_typed_beside_it():
    """A hand-written list would drift from the set `nightqc` filters on. Proved by moving the input."""
    import writers

    for tag in writers.BOX_WIDE_SIDECAR_TAGS:
        assert f"#   {tag}: " in writers.sidecar_note_text(), tag
    moved = writers.sidecar_note_text(("LINK", "NEWTAG"))
    assert "#   NEWTAG: Tepna_<YYYYMMDDHHMMSS>_NEWTAG.csv\n" in moved, "the text follows the list it is handed"
    assert "#   OXYFRAME: " not in moved, "…and only that list"


def test_the_note_names_the_retired_link_columns_the_archive_still_carries(tmp_path):
    """The night says which columns the older files declare and no producer ever filled.

    `frames_dropped` and `frames_duplicated` are empty in all 450 LINK files on the box — 705 328 rows,
    not one value — because nothing counts BLE frame loss. Empty is not zero, and a script already
    coerced it and reported "no drops". Retiring them from the header fixes nothing in those 450 files,
    because captured bytes are immutable, so the note still NAMES the pair, generated from one tuple.

    The paired assertion is the half that matters, and it is the opposite one now: a retired name must
    be in the note and must NOT be a column the writer declares. A name re-added to the header without
    this list following makes this red.
    """
    import writers

    text = writers.sidecar_note_text()
    w = writers.LinkLogWriter(str(tmp_path / "l.csv"), fsync=False)
    w.close()
    head = next(ln for ln in (tmp_path / "l.csv").read_text().splitlines() if not ln.startswith("#"))
    for col in writers.RETIRED_LINK_COLUMNS:
        assert f"#   {col}\n" in text, col
        assert col not in head.split(";"), f"{col} is declared retired and is still a column"
    assert "never a zero" in text, "the note must say WHY the blank is not a 0"
    assert "HEADER NAME, never by its position" in text, "the note must say how to read a shifted column"
    # Two names, one line each, with nothing between the lines.
    two = writers.sidecar_note_text(retired=("first_gone", "second_gone"))
    assert "\n#   first_gone\n#   second_gone\n" in two
    moved = writers.sidecar_note_text(retired=("frames_dropped",))
    assert "#   frames_duplicated\n" not in moved, "the text follows the list it is handed"


def test_retiring_the_two_columns_broke_no_LINK_READER(tmp_path):
    """The 2026-07-21 record kept the dead pair to protect a POSITIONAL reader of the columns after it.

    This is the measurement that reversed it. Every in-tree LINK reader resolves its columns by HEADER
    NAME, per file, so each one reads a file the CURRENT writer produced — not a hand-typed header,
    which could agree with a stale layout and prove nothing. A reader that broke on the shift would
    return an empty result here rather than raise, which is why each assertion names the VALUE it
    expects and not merely a truthy one."""
    import calendar

    import battery_history
    import link_distress
    import timeline
    import writers

    p = tmp_path / "Tepna_20261130020000_LINK.csv"
    w = writers.LinkLogWriter(str(p), fsync=False, adapter="AA:BB:CC:DD:EE:FF", hci="hci0")
    for i in range(2):
        w.write(
            dt.datetime(2026, 11, 30, 2, 14, i),
            "Polar H10",
            True,
            -56,
            80,
            link_epoch=1,
            address="A0:9E:1A:00:00:01",
        )
    w.close()

    # timeline: keyed on the ADDRESS column, so a shifted `address` would re-key or drop the bucket
    samples = timeline.read_link_samples([str(tmp_path)])
    assert list(samples) == ["A0:9E:1A:00:00:01"], samples
    assert [(s[1], s[2]) for s in samples["A0:9E:1A:00:00:01"]] == [(1, -56.0), (1, -56.0)]

    # battery_history: reads `battery_pct` behind the `connected` skip
    lows: dict = {}
    battery_history.read_link(str(p), lows)
    assert list(lows) == ["Polar H10"], lows
    assert list(lows["Polar H10"].values()) == [80], "the 80 % reading, under the 02:00 hour bucket"
    assert list(lows["Polar H10"]) == [calendar.timegm((2026, 11, 30, 2, 0, 0)) * 1000]

    # link_distress: reads `link_epoch`, the column that took the pair's old index 5
    adapter, _night, counts = link_distress.link_counts(p.read_text())
    assert adapter == "AA:BB:CC:DD:EE:FF"
    assert link_distress.rates_of([counts]) == {}, (
        "two rows is under MIN_SAMPLES, and that is a measurement it declines to give"
    )


def test_nightqc_filters_on_the_SAME_list_the_note_prints():
    """One list, read from one place. A second copy is the drift this consolidation removes."""
    import nightqc
    import writers

    from tests._srcscan import module_source

    assert nightqc._SIDECAR_TAGS == set(writers.NOT_DEVICE_DATA_TAGS)
    assert set(writers.NOT_DEVICE_DATA_TAGS) == set(writers.BOX_WIDE_SIDECAR_TAGS) | {"RTCLOG", "RADIOCLOCK"}
    assert "_SIDECAR_TAGS = set(writers.NOT_DEVICE_DATA_TAGS)" in module_source("nightqc.py"), (
        "nightqc must READ the list, not re-type it"
    )


def test_the_note_is_not_a_capture_file_and_cannot_be_read_as_device_data(tmp_path):
    """It lives among the streams, so the parser that classifies them must reject it outright —
    otherwise the box's own note would count as a device's newest data and move `_current_night`."""
    import os

    import nightqc
    import writers

    assert nightqc.parse_capture_name(writers.SIDECAR_NOTE_NAME) is None
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / "Polar_H10_02849638_20260920223636_ECG.txt").write_text("x\n", encoding="utf-8")
    before = nightqc.newest_data_mtime(str(night))
    assert isinstance(before, float) and before > 0, (
        f"anti-vacuity: the comparison below needs a real baseline, got {before!r}"
    )
    writers.write_sidecar_note(str(night))
    os_stat = (night / writers.SIDECAR_NOTE_NAME).stat()
    os.utime(night / writers.SIDECAR_NOTE_NAME, (os_stat.st_atime + 10_000, os_stat.st_mtime + 10_000))
    assert nightqc.newest_data_mtime(str(night)) == before, "the box talking about itself is not data"


def test_the_note_lands_beside_a_sidecar_opened_by_a_BARE_filename(tmp_path, monkeypatch):
    """`os.path.dirname(path) or "."` survived: every test here opens the writer on an absolute path, so
    the `or` branch was never taken. `dirname("Tepna_..._LINK.csv")` is the empty string, and
    `os.path.join("", NOTE)` is a RELATIVE name — the note would be written to whatever directory the
    daemon happened to be started in, which is the one place a reader of the night will never look."""
    import writers

    night = tmp_path / "2026-09-20"
    night.mkdir()
    monkeypatch.chdir(night)
    LinkLogWriter("Tepna_20260920223636_LINK.csv", fsync=False).close()
    assert (night / writers.SIDECAR_NOTE_NAME).exists(), (
        f"the note belongs beside the sidecar, and found {sorted(q.name for q in night.iterdir())}"
    )


def test_the_note_declares_its_line_ending_rather_than_taking_the_platform_s(tmp_path, monkeypatch):
    r"""The note's explicit `newline` → `None` cannot be killed by reading the bytes ON LINUX, where the
    translation `None` asks for is the identity — so the test reads the keyword the call passes.

    It is not decoration: the note is a provenance artifact read beside the capture, and a night written
    on one platform and read on another must be the same bytes. The written file is checked too, so this
    does not drift into a test that only reads code.

    Until 2026-10-20 this held the keyword with a scan for `newline="\\n"` in the module source. Twenty
    other `open()` calls in `writers.py` carry that text, so the scan passed with the keyword dropped
    here, and `newline` → `None` and the dropped keyword both survived."""
    import writers

    calls = _open_spy(monkeypatch)
    night = tmp_path / "2026-09-20"
    night.mkdir()
    writers.write_sidecar_note(str(night))
    note = str(night / writers.SIDECAR_NOTE_NAME)
    assert [(a, k) for f, a, k in calls if f == note] == [(("w",), {"encoding": "utf-8", "newline": "\n"})]
    assert b"\r" not in (night / writers.SIDECAR_NOTE_NAME).read_bytes()


def test_the_note_is_written_as_UTF8_whatever_locale_the_daemon_started_in(tmp_path):
    """The note's own text carries an em dash, so a DEFAULT-encoding write under `LC_CTYPE=C` raises
    `UnicodeEncodeError` — which is not an `OSError`, so it goes straight past the guard above and out of
    a capture path. `encoding="utf-8"` omitted, and set to `None`, both survived: every test in this file
    runs in the box's own UTF-8 locale, and the capture unit may be started in any.

    Measured: under `LC_CTYPE=C` the preferred encoding is `ANSI_X3.4-1968`, and the em dash is at
    position 193 of the note."""
    import locale

    import writers

    assert "\u2014" in writers.sidecar_note_text(), "this test needs the note to carry a non-ASCII character"
    before = locale.setlocale(locale.LC_CTYPE)
    try:
        locale.setlocale(locale.LC_CTYPE, "C")
        path = writers.write_sidecar_note(str(tmp_path))
    finally:
        locale.setlocale(locale.LC_CTYPE, before)
    assert path is not None, "a night on a C-locale box still gets its note"
    assert "\u2014" in (tmp_path / writers.SIDECAR_NOTE_NAME).read_text(encoding="utf-8")


def test_a_note_that_cannot_be_written_says_so_and_costs_the_night_nothing(tmp_path, caplog):
    """The absence of the note is the very condition it exists to prevent, so it is logged, not
    swallowed — and it returns None rather than raising into a capture path."""
    import logging

    import writers

    missing = tmp_path / "no-such-folder"
    with caplog.at_level(logging.WARNING):
        assert writers.write_sidecar_note(str(missing)) is None
    said = [r.getMessage() for r in caplog.records if "sidecar note unavailable" in r.getMessage()]
    assert said, caplog.records
    # 🔴 THE WHOLE LINE, FROM ITS FIRST CHARACTER. A substring check passes a mangled message and both
    # of its arguments replaced by None — three mutants lived behind the `in` above. A warning naming
    # neither the folder nor the error is a line the morning's reader cannot act on.
    assert said[0].startswith(f"sidecar note unavailable in {missing}: "), said[0]
    assert "No such file or directory" in said[0], f"the error ITSELF, not a None: {said[0]}"


def test_a_lost_LINK_row_names_the_file_it_was_lost_from(tmp_path, caplog):
    """The transition line must say WHICH sidecar stopped reaching the disk.

    `_FlushHealth` is handed the path precisely so its one onset line can name it, and the writer's
    own tests asserted only that the words "ROW LOST" appeared somewhere in the log. So the
    constructor could be handed `None` instead of the path and every one of them still passed, which
    is the mutant that survived here: the 3am reader is then told a row was lost and not told from
    what, on a box writing six sidecars at once (§∅ — an unnamed file is an absent one).

    The late row is the real occasion: a notification delivered after the runner closed the handle
    raises inside the callback, is counted rather than crashed on, and is the one line that says when
    the loss started."""
    import logging

    import writers

    path = tmp_path / "Tepna_20260920223636_LINK.csv"
    w = writers.LinkLogWriter(str(path), fsync=False)
    w._fh.close()  # the stale-completion case, without inventing a generation counter
    with caplog.at_level(logging.WARNING):
        w.write(WHEN, "Polar H10", True, -61, 88)  # must NOT raise into the callback
    said = [r.getMessage() for r in caplog.records if "ROW LOST" in r.getMessage()]
    assert said, caplog.records
    assert said[0].startswith(f"{path}: ROW LOST ("), said[0]
    assert "ValueError" in said[0], f"the errno or exception name, not a bare complaint: {said[0]}"


# ── The ring's SpO2 stream carries its validity BESIDE it (decision, board #11414) ───────────────────


def _gap_rows(text):
    """Data rows of a RUNS file: `#` comment lines and the column header are not rows."""
    return [
        ln.split(";")
        for ln in text.splitlines()
        if ln and not ln.startswith("#") and not ln.startswith("Phone timestamp;")
    ]


def test_the_ring_spo2_csv_leaves_a_clock_gap_companion_beside_it(tmp_path):
    """Every optical stream states its own validity in a `*RUNS` file. The ring's SpO2 column stated
    none, so a reader could not tell a 10 s dropout from a sleeper holding 96 %. The companion judges
    the stamps, because the census found no blank value cell to judge: the ring drops a ROW."""
    p = tmp_path / "ring_SPO2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    for i in (0, 1, 2, 12):
        w.write(WHEN + dt.timedelta(seconds=i), 96, 58, 0)
    w.close()
    text = (tmp_path / "ring_SPO2RUNS.csv").read_text()
    assert [(r[1], r[4], r[5], r[7]) for r in _gap_rows(text)] == [("spo2", "9", "10000.0", "clock-gap")]
    assert "# final rule=clock-gap examined=3 rows=1 unexamined=1 backward=0 errors=0" in text


def test_an_empty_spo2_stream_still_leaves_a_companion_that_says_it_looked(tmp_path):
    """An absent RUNS file reads as "nobody looked". A night with no row must still say `rows=0`."""
    p = tmp_path / "quiet_SPO2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    w.close()
    text = (tmp_path / "quiet_SPO2RUNS.csv").read_text()
    assert _gap_rows(text) == []
    assert "# final rule=clock-gap examined=0 rows=0 unexamined=0 backward=0 errors=0" in text


def test_a_second_close_of_the_spo2_writer_writes_no_second_final_line(tmp_path):
    """`close` is idempotent across every writer here, and the companion inherits that: a doubled
    final line would make a reader count the file's verdict twice."""
    p = tmp_path / "twice_SPO2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 95, 50, 0)
    w.close()
    w.close()
    assert (tmp_path / "twice_SPO2RUNS.csv").read_text().count("# final rule=clock-gap") == 1


# ── The companion's own counters, each pinned by a SECOND event (mutation, PR #6943) ─────────────
#
# Every assertion below answers one surviving mutant. An accumulator that fires once in a test cannot
# tell `+= 1` from `= 1`, and a resume guard tested only on a fresh path cannot tell `> 0` from `>= 0`
# or `> 1`. Each test therefore drives the counter TWICE, or lands exactly on the boundary.


def _final_line(text):
    """The companion's final line, which states what the file examined."""
    return [ln for ln in text.splitlines() if ln.startswith("# final rule=")][0]


def test_two_backward_stamps_are_each_counted(tmp_path):
    """A clock correction steps the stamp backward, and a night can hold more than one. A counter that
    answers 1 for both a single correction and a run of them cannot support the follow-up question —
    whether the host clock stepped once or kept stepping."""
    p = tmp_path / "back_SPO2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    for i in (0, -5, -10):
        w.write(WHEN + dt.timedelta(seconds=i), 96, 58, 0)
    w.close()
    line = _final_line((tmp_path / "back_SPO2RUNS.csv").read_text())
    assert "backward=2" in line, line
    assert "examined=0" in line, f"a backward step is never a measured step: {line}"


def test_two_clock_gaps_each_write_their_own_row(tmp_path):
    """`runs` counts rows on the file. Two gaps write two rows, so a counter that latches at 1 would
    make the final line disagree with the rows a reader can count."""
    p = tmp_path / "twogaps_SPO2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    for i in (0, 12, 24):
        w.write(WHEN + dt.timedelta(seconds=i), 96, 58, 0)
    w.close()
    text = (tmp_path / "twogaps_SPO2RUNS.csv").read_text()
    assert len(_gap_rows(text)) == 2, text
    assert "rows=2" in _final_line(text), _final_line(text)


def test_a_resumed_companion_appends_and_keeps_the_first_episode(tmp_path):
    """A resume opens the same path again. Truncating it would delete the gaps of every earlier episode
    of the night, which is the loss `resumed` exists to prevent."""
    p = tmp_path / "resume_SPO2.csv"
    runs = tmp_path / "resume_SPO2RUNS.csv"
    first = Spo2CsvWriter(str(p), fsync=False)
    for i in (0, 12):
        first.write(WHEN + dt.timedelta(seconds=i), 96, 58, 0)
    first.close()
    second = Spo2CsvWriter(str(p), fsync=False)
    for i in (100, 112):
        second.write(WHEN + dt.timedelta(seconds=i), 95, 57, 0)
    second.close()
    text = runs.read_text()
    assert len(_gap_rows(text)) == 3, "12 s in each episode, and the 88 s between them: " + text
    assert "examined=2 rows=2 unexamined=0" in text, "the first step of the second episode was examined"
    assert text.count("Phone timestamp;") == 1, "the resumed file carries ONE column header, not one per episode"
    assert text.count("# final rule=clock-gap") == 2, "each episode states what it examined"


def test_a_zero_byte_companion_is_not_a_resume(tmp_path):
    """The boundary from below. A file that exists and holds nothing has no header, so treating it as a
    resume would leave a reader a row file with no columns named."""
    p = tmp_path / "empty_SPO2.csv"
    runs = tmp_path / "empty_SPO2RUNS.csv"
    runs.write_bytes(b"")
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 96, 58, 0)
    w.close()
    text = runs.read_text()
    assert "# stream=spo2 rule=clock-gap" in text, f"an empty file must be written fresh: {text!r}"
    assert "Phone timestamp;" in text, text


def test_a_one_byte_companion_counts_as_a_resume(tmp_path):
    """The boundary from above: the shortest file with a whole line. A whole line is somebody's data, so
    the companion appends to it and never writes over it. A torn row alone is not a line (#20011)."""
    p = tmp_path / "onebyte_SPO2.csv"
    runs = tmp_path / "onebyte_SPO2RUNS.csv"
    runs.write_bytes(b"\n")
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 96, 58, 0)
    w.close()
    text = runs.read_text()
    assert text.startswith("\n"), f"the byte already on the file survives: {text!r}"
    assert "# stream=spo2 rule=clock-gap" not in text, f"a resume writes no second header: {text!r}"


def test_a_failed_close_names_the_errno_the_response_depends_on(tmp_path, caplog):
    """`failed(exc)` carries the exception so the line can name ENOSPC, EIO or EROFS. Handed anything
    else the line reads `NoneType`, which is the same 3am complaint for three different repairs."""

    class _ClosesBadly:
        def __init__(self, real):
            self._real = real

        def write(self, text):
            return self._real.write(text)

        def flush(self):
            return self._real.flush()

        def close(self):
            raise OSError(28, "no space left on device")

    p = tmp_path / "boom_SPO2.csv"
    w = Spo2CsvWriter(str(p), fsync=False)
    w.write(WHEN, 96, 58, 0)
    real = w._fh
    w._fh = _ClosesBadly(real)
    w.close()
    real.close()
    said = [r.getMessage() for r in caplog.records if "WRITE FAILED" in r.getMessage()]
    assert said, caplog.records
    assert "ENOSPC" in said[0], f"the symbolic errno, not the type of a placeholder: {said[0]}"


def test_a_doubled_close_does_not_retire_a_SIBLING_writer(tmp_path):
    """`_counted` makes `close` idempotent against the open-writer registry. Without it a doubled close
    decrements a count that another live writer still owns, so `live_loss_check` stops examining a file
    the daemon is still appending to, and the idle epoch ends a session that never ended."""
    import writers as _wr

    a = Spo2CsvWriter(str(tmp_path / "a_SPO2.csv"), fsync=False)
    b = Spo2CsvWriter(str(tmp_path / "b_SPO2.csv"), fsync=False)
    opened = _wr.open_sample_writers()
    a.close()
    epoch = _wr.sample_writers_idle_epoch()
    a.close()
    assert _wr.open_sample_writers() == opened - 1, "the second close counts nothing"
    assert _wr.sample_writers_idle_epoch() == epoch, "and it ends no session"
    assert str(tmp_path / "b_SPO2.csv") in _wr.open_writer_paths(), "the sibling stays under examination"
    b.close()


# ── The step over a reconnect: the seed of the clock-gap sidecar ──────────────────────────────────────
_T1 = dt.datetime(2026, 7, 19, 1, 0, 0)


def _ring_episode(path, start, seconds=3):
    w = Spo2CsvWriter(str(path), fsync=False)
    for i in range(seconds):
        w.write(start + dt.timedelta(seconds=i), 97, 60, 0)
    w.close()


def test_the_gap_between_two_links_is_a_row_of_the_companion(tmp_path):
    """The longest gap of a night is the one between two links. The first row of the new link had no row
    to step from, so the companion said `rows=0 unexamined=1` over a hole of 40 minutes."""
    p = tmp_path / "x_SPO2.csv"
    _ring_episode(p, _T1)
    _ring_episode(p, _T1 + dt.timedelta(minutes=40))
    text = (tmp_path / "x_SPO2RUNS.csv").read_text()
    (row,) = _gap_rows(text)
    assert row[4] == "2397" and row[5] == "2398000.0", "01:00:02 to 01:40:00, and the rows it holds"
    assert text.rstrip().endswith("examined=3 rows=1 unexamined=0 backward=0 errors=0")


def test_a_torn_last_row_gives_no_seed_and_the_first_step_stays_unexamined(tmp_path):
    """The torn row is a second that the ring measured. A step from the row before it is not a step the
    ring made, so nothing is claimed about it (§∅)."""
    p = tmp_path / "x_SPO2.csv"
    _ring_episode(p, _T1)
    with open(p, "a") as fh:
        fh.write("01:00:03 19/07/20")
    _ring_episode(p, _T1 + dt.timedelta(minutes=40))
    text = (tmp_path / "x_SPO2RUNS.csv").read_text()
    assert _gap_rows(text) == [] and text.rstrip().endswith("examined=2 rows=0 unexamined=1 backward=0 errors=0")


def test_a_ring_file_with_no_row_gives_no_seed(tmp_path):
    head = tmp_path / "head_SPO2.csv"
    head.write_text("Time,Oxygen Level,Pulse Rate,Motion\n")
    empty = tmp_path / "empty_SPO2.csv"
    empty.write_bytes(b"")
    bad = tmp_path / "bad_SPO2.csv"
    bad.write_bytes(b"01:00:00 19/07/2026,97,60,0\n\xff\xfe,97,60,0\n")
    for p in (head, empty, bad, tmp_path / "absent_SPO2.csv"):
        assert _w._last_spo2_ms(str(p)) is None, p.name


def test_the_seed_is_the_last_row_of_a_short_file_and_of_a_long_one(tmp_path):
    """One read of the tail, and no byte of a file shorter than the tail is skipped."""
    one = tmp_path / "one.csv"
    one.write_text("21:00:59 19/07/2026,97,60,0\n")
    assert _w._last_spo2_ms(str(one)) == _w._phone_ms(dt.datetime(2026, 7, 19, 21, 0, 59))
    long = tmp_path / "long.csv"
    long.write_text("21:00:58 19/07/2026,97,60,0\n" * 400 + "21:00:59 19/07/2026,,,0\n")
    assert long.stat().st_size > _w._SPO2_TAIL
    assert _w._last_spo2_ms(str(long)) == _w._phone_ms(dt.datetime(2026, 7, 19, 21, 0, 59))
