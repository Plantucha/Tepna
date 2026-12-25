"""`capture._cpap_stream_watch_row` — the I/O half of the stream-silence watchdog.

The decision lives in `cpap_stream_watch` (pure, tested next door). What is tested HERE is the part
that can only fail on this box: which files it reads, and what it does when it cannot read them.

🔴 THE CENTRAL PROPERTY: every unreadable input must produce UNKNOWN, never OK. A watchdog that
reports all-clear because its own input failed is the silence it exists to break, one level up —
the same shape as the archive-pull that never once succeeded and never once said so."""

import capture
import cpap_stream_watch as W
from _edf_head import edf_head

HDR = "host_ms;prior;state;transition;action;trigger;confidence;reachable;fg_state;x;y;z"


def _journal(root, rows):
    (root / "SESSIONDETECT.csv").write_text("\n".join([HDR] + [f"{ms};i;i;;;i;f;True;{st};0;0;" for ms, st in rows]))


def _edf(path, n_records, sec_per_record, start=""):
    """A whole EDF: the watchdog reads the start, `n_records` and the seconds, and measures the body."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(edf_head(n_records, sec_per_record, start=start))


def _cfg(edf_dir):
    return {"cpap": {"ble_stream": {"edf_dir": str(edf_dir)}}}


def _t0(night_name, hour=23):
    """Epoch ms at `hour` on the night this test claims to judge.

    ⚠️ THESE TESTS USED A FIXED 1_787_000_000_000 (2026-08-17) WHILE NAMING NIGHTS OF 08-26/27, and
    passed only because `therapy_minutes` was unscoped — it summed the whole journal regardless of
    which night it was asked about. That is the defect being fixed here, so the test data has to
    state its own night or it pins the bug instead of the behaviour."""
    import datetime as _d

    d = _d.datetime.strptime(night_name, "%Y-%m-%d")
    return _d.datetime.combine(d.date(), _d.time(hour, 0)).timestamp() * 1000.0


def test_the_2026_08_26_night_therapy_ran_and_NOTHING_recorded_it(tmp_path):
    """The case that motivated this: a full session, an empty `edf_dir`, and not one warning anywhere.
    The stream is operator-initiated and nobody clicked."""
    t0 = _t0("2026-08-26")
    _journal(tmp_path, [(t0 + i * 30_000, "Therapy") for i in range(720)])  # 6 h
    got = capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "2026-08-26")
    assert got["state"] == W.NEVER_STARTED
    assert got["therapy_min"] > 300


def test_the_2026_08_27_night_one_record_for_a_six_hour_session(tmp_path):
    """Started and stopped a second later: a 7 KB file for a six-hour night. A bytes>0 check passes it."""
    t0 = _t0("2026-08-27")
    _journal(tmp_path, [(t0 + i * 30_000, "Therapy") for i in range(720)])
    _edf(tmp_path / "edf" / "DATALOG" / "20260827" / "20260827_2340_BRP.edf", 1, 60, "20260827_234000")
    got = capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "2026-08-27")
    assert got["state"] == W.DIED_EARLY, got


def test_a_covered_night_is_quiet(tmp_path):
    t0 = _t0("2026-08-27")
    # ⚠️ A COVERED night's journal shows a SHORT head-start, not the whole session: the detector
    # defers while the stream holds the one AS11 link, so it observes only un-streamed therapy.
    # 20 rows x 30 s = 10 min of head-start before the capture began (measured shape 2026-08-30:
    # 429 min of EDF beside 1.7 min observed).
    _journal(tmp_path, [(t0 + i * 30_000, "Therapy") for i in range(20)])
    _edf(tmp_path / "edf" / "DATALOG" / "20260827" / "a_BRP.edf", 300, 60, "20260827_231000")
    _edf(tmp_path / "edf" / "DATALOG" / "20260827" / "b_BRP.edf.part", 50, 60, "20260828_041500")
    got = capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "2026-08-27")
    assert got["state"] == W.OK and got["stream_min"] == 350.0


def test_a_session_in_the_NEIGHBOURING_folder_is_still_found(tmp_path):
    """⚠️ This box's AS11 clock runs ~21 min AHEAD of the host, so a session starting near midnight is
    filed under the next device date. Reading only the night's own folder would report a missed capture
    for a recording sitting one directory away — a false alarm caused by a known clock offset."""
    t0 = _t0("2026-08-27")
    # ⚠️ A COVERED night's journal shows a SHORT head-start, not the whole session: the detector
    # defers while the stream holds the one AS11 link, so it observes only un-streamed therapy.
    # 20 rows x 30 s = 10 min of head-start before the capture began (measured shape 2026-08-30:
    # 429 min of EDF beside 1.7 min observed).
    _journal(tmp_path, [(t0 + i * 30_000, "Therapy") for i in range(20)])
    _edf(tmp_path / "edf" / "DATALOG" / "20260828" / "a_BRP.edf", 350, 60, "20260828_000500")
    got = capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "2026-08-27")
    assert got["state"] == W.OK, "a session filed under the device's date read as a missed capture"


def test_NO_JOURNAL_refuses_rather_than_reporting_ok(tmp_path):
    """The detector being off is not evidence that no therapy ran."""
    got = capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "2026-08-27")
    assert got["state"] == W.UNKNOWN
    assert "not evidence" in got["detail"]


def test_no_edf_dir_configured_still_reads_the_journal(tmp_path):
    """A box with the live stream unconfigured: therapy is measurable, the stream genuinely is zero."""
    t0 = _t0("2026-08-27")
    _journal(tmp_path, [(t0 + i * 30_000, "Therapy") for i in range(120)])
    got = capture._cpap_stream_watch_row({}, str(tmp_path), "2026-08-27")
    assert got["state"] == W.NEVER_STARTED and got["stream_min"] == 0.0


def test_an_UNREADABLE_edf_does_not_stop_the_readable_ones(tmp_path):
    """A file too short to hold a header raises from `cpap_edf.read_span`. It must not abort the walk —
    the verdict then rests on the files that WERE read.

    (An earlier version of this test asserted the skip was distinguishable from counting the file as
    zero records. It is not: both sum to the same minutes, so the test passed under either behaviour
    and proved nothing. The writer rewrites its `.part` atomically with a correct count on every flush,
    so a torn header is not a state this box produces at all.)"""
    t0 = _t0("2026-08-27")
    # short head-start, long stream — the covered shape (see test_a_covered_night_is_quiet)
    _journal(tmp_path, [(t0 + i * 30_000, "Therapy") for i in range(20)])
    d = tmp_path / "edf" / "DATALOG" / "20260827"
    _edf(d / "good_BRP.edf", 350, 60, "20260827_231000")
    (d / "short_BRP.edf.part").write_bytes(b"\0" * 12)
    got = capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "2026-08-27")
    assert got["state"] == W.OK and got["stream_min"] == 350.0


def test_an_UNPARSEABLE_night_name_does_not_crash_the_poller(tmp_path):
    """`_current_night` yields a directory name. If one is ever not a date, QC must keep running."""
    t0 = _t0("2026-08-27")
    _journal(tmp_path, [(t0 + i * 30_000, "Therapy") for i in range(720)])
    _edf(tmp_path / "edf" / "DATALOG" / "20260827" / "a_BRP.edf", 350, 60)
    got = capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "not-a-date")
    assert got["state"] == W.NEVER_STARTED, "no folder is searchable, so nothing was measured as stream"


def test_WXT13_a_torn_BRP_contributes_no_minutes_and_an_unpromoted_tmp_is_never_read(tmp_path, caplog, monkeypatch):
    """Shrike 855 S2: a header over a short body is unreadable, never its claimed minutes. A `.part.tmp`
    is the writer's unpromoted rewrite and is skipped by name, whole or cut."""
    import os

    import cpap_edf
    import pytest

    d = tmp_path / "edf" / "DATALOG" / "20260829"
    d.mkdir(parents=True)
    (d / "a_BRP.edf").write_bytes(edf_head(60, 60, body=10))
    with open(d / "a_BRP.edf", "rb") as fh, pytest.raises(ValueError, match="body short"):
        cpap_edf.read_span_file(fh)
    (d / "b_BRP.edf.part.tmp").write_bytes(edf_head(60, 60))
    opened = []
    real = open

    def spy(path, *a, **k):
        opened.append(os.path.basename(str(path)))
        return real(path, *a, **k)

    monkeypatch.setattr("builtins.open", spy)
    capture._cpap_stream_watch_row(_cfg(tmp_path / "edf"), str(tmp_path), "2026-08-29")
    monkeypatch.undo()
    assert "b_BRP.edf.part.tmp" not in opened
    assert "a_BRP.edf" in opened
    assert any("a_BRP.edf is unreadable" in r.getMessage() for r in caplog.records)
