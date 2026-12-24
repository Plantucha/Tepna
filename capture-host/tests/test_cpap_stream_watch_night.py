# tepna-capture — tests/test_cpap_stream_watch_night.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One night of therapy is judged against the stream of the SAME night, noon to noon (board #23121).

The window was the night +/- one day. A stream of the night before then covered a night of 470 minutes
that recorded nothing, and the watchdog said `ok` about the one state it exists to report. All files here
are made up.
"""

import datetime as _d
import os

import capture
import cpap_edf
import cpap_stream_watch as W
import pytest
from _edf_head import edf_head

from tests.test_capture_coverage_100 import _run, _stop_after

HDR = "host_ms;prior;state;transition;action;trigger;confidence;reachable;fg_state;x;y;z"
HOUR = 3_600_000.0


def _ms(stamp):
    return _d.datetime.strptime(stamp, "%Y%m%d_%H%M%S").timestamp() * 1000.0


def _therapy(root, *runs):
    """Journal rows: each run is `(start stamp, polls)`, 30 s apart."""
    rows = [f"{_ms(s) + i * 30_000};i;i;;;i;f;True;Therapy;0;0;" for s, n in runs for i in range(n)]
    (root / "SESSIONDETECT.csv").write_text("\n".join([HDR, *rows]))


def _edf(root, start, minutes, name="a_BRP.edf", folder=None):
    p = root / "edf" / "DATALOG" / (folder or start[:8]) / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(edf_head(minutes, 60, start=start))


def _row(root, night):
    return capture._cpap_stream_watch_row({"cpap": {"ble_stream": {"edf_dir": str(root / "edf")}}}, str(root), night)


# ── the two noons ─────────────────────────────────────────────────────────────────────────────────


def test_the_window_is_noon_of_the_night_to_the_next_noon():
    assert capture._night_window_ms("2026-08-31") == (_ms("20260831_120000"), _ms("20260901_120000"))


@pytest.mark.parametrize("minutes", [300, 480, 600])
def test_a_stream_of_the_NIGHT_BEFORE_does_not_cover_a_night_with_none(tmp_path, minutes):
    """The masked case: 470 minutes of therapy, no stream, and a good stream one night earlier."""
    _therapy(tmp_path, ("20260831_230000", 941))
    _edf(tmp_path, "20260830_230000", minutes)
    got = _row(tmp_path, "2026-08-31")
    assert got["state"] == W.NEVER_STARTED and got["stream_min"] == 0.0 and got["therapy_min"] == 470.0, got


def test_a_stream_of_the_NIGHT_AFTER_does_not_cover_it_either(tmp_path):
    _therapy(tmp_path, ("20260831_230000", 941))
    _edf(tmp_path, "20260901_230000", 480)
    assert _row(tmp_path, "2026-08-31")["state"] == W.NEVER_STARTED


def test_a_recording_across_a_noon_is_cut_at_it(tmp_path):
    """90 minutes from 11:00 belong 60 to the night that ends and 30 to the night that starts."""
    _therapy(tmp_path, ("20260831_230000", 3))
    _edf(tmp_path, "20260831_110000", 90)
    assert _row(tmp_path, "2026-08-30")["stream_min"] == 60.0
    assert _row(tmp_path, "2026-08-31")["stream_min"] == 30.0


def test_the_cut_is_exact_at_both_bounds_and_never_negative():
    h = [(10, 60.0, 1 * HOUR)]
    assert W.stream_minutes(h, since_ms=0.0, until_ms=2 * HOUR) == 10.0
    assert W.stream_minutes(h, since_ms=1 * HOUR + 60_000) == 9.0
    assert W.stream_minutes(h, until_ms=1 * HOUR + 60_000) == 1.0
    assert W.stream_minutes(h, since_ms=2 * HOUR) == 0.0
    assert W.stream_minutes(h, until_ms=0.5 * HOUR) == 0.0
    # An empty recording in the window is a measurement of nothing, not a negative span.
    assert W.stream_minutes([(0, 60.0, 1 * HOUR), (-1, 60.0, 1 * HOUR), (1, -60.0, 1 * HOUR)], since_ms=0.0) == 0.0
    # Two negative fields make no minutes, and one never takes minutes from a good file beside it.
    assert W.stream_minutes([(-1, 60.0), (-2, -60.0), (2, 60.0)]) == 2.0


# ── a file that states no start ───────────────────────────────────────────────────────────────────


def test_an_edf_with_NO_START_is_unreadable_and_all_such_is_unknown(tmp_path):
    """Minutes that cannot be placed are not minutes of this night, and not a measured zero."""
    _therapy(tmp_path, ("20260831_230000", 720))
    _edf(tmp_path, "", 480, folder="20260831")
    got = _row(tmp_path, "2026-08-31")
    assert got["state"] == W.UNKNOWN and got["stream_min"] is None, got
    _edf(tmp_path, "20260831_230000", 350, name="b_BRP.edf")
    assert _row(tmp_path, "2026-08-31")["stream_min"] == 350.0


def test_a_good_file_of_the_NIGHT_BEFORE_does_not_hide_an_unplaced_file_of_this_night(tmp_path):
    """The file of the night before is readable and adds 0 minutes, so "one file was read" is no proof."""
    _therapy(tmp_path, ("20260831_230000", 941))
    _edf(tmp_path, "20260830_230000", 480)
    assert _row(tmp_path, "2026-08-31")["state"] == W.NEVER_STARTED  # that file alone: a measured zero
    _edf(tmp_path, "", 480, folder="20260831")
    got = _row(tmp_path, "2026-08-31")
    assert got["state"] == W.UNKNOWN and got["stream_min"] is None and got["therapy_min"] == 470.0, got


@pytest.mark.parametrize("before", [False, True])
def test_a_file_of_this_night_that_CANNOT_BE_READ_is_not_a_night_with_no_stream(tmp_path, before):
    """No header comes out of this file at all, so the poller itself must say that the file exists."""
    _therapy(tmp_path, ("20260831_230000", 941))
    if before:
        _edf(tmp_path, "20260830_230000", 480)
    p = tmp_path / "edf" / "DATALOG" / "20260831" / "a_BRP.edf"
    p.parent.mkdir(parents=True)
    p.write_bytes(b"torn")
    got = _row(tmp_path, "2026-08-31")
    assert got["state"] == W.UNKNOWN and got["stream_min"] is None, got


def test_with_no_window_a_header_needs_no_start():
    assert W.stream_minutes([(2, 60.0)]) == 2.0
    assert W.stream_minutes([(2, 60.0)], since_ms=0.0) is None
    assert W.stream_minutes([(2, 60.0, None)], until_ms=HOUR) is None


def _stamped(date, clock):
    h = bytearray(edf_head(1, 60))
    h[168:184] = f"{date:<8}{clock:<8}".encode()
    return bytes(h)


@pytest.mark.parametrize(
    "date, clock, want",
    [
        ("31.08.26", "23.05.07", _d.datetime(2026, 8, 31, 23, 5, 7)),
        ("01.01.84", "00.00.00", _d.datetime(2084, 1, 1)),
        ("01.01.85", "00.00.00", _d.datetime(1985, 1, 1)),
        ("31.02.26", "23.05.07", None),
        ("31.08.26", "24.00.00", None),
        ("31.08.26", "", None),
        ("", "", None),
        ("31-08-26", "23.05.07", None),
        ("31.08.26", "23:05:07", None),
    ],
)
def test_read_start_reads_the_edf_stamp_or_refuses(date, clock, want):
    assert cpap_edf.read_start(_stamped(date, clock)) == want


# ── why the polls failed, and for which night ─────────────────────────────────────────────────────


def _unreach(ms, cls):
    return f"{ms};i;i;;;{cls};f;False;;0;0;"


def test_the_reason_is_read_from_the_same_night():
    old = [_unreach(1000.0 + i, "BleakError") for i in range(200)]
    now = [_unreach(5 * 24 * HOUR + i, "BleakDeviceNotFoundError") for i in range(10)]
    text = "\n".join([HDR, *old, *now])
    whole, night = (
        W.unreachable_reason(text),
        W.unreachable_reason(text, since_ms=4 * 24 * HOUR, until_ms=6 * 24 * HOUR),
    )
    assert whole["n"] == 210 and whole["dominant"] == "BleakError"
    assert night["n"] == 10 and night["dominant"] == "BleakDeviceNotFoundError" and night["unanimous_absent"]


def test_the_reason_window_holds_its_first_moment_and_not_its_last():
    text = "\n".join([_unreach(100, "a"), _unreach(200, "b"), _unreach(300, "c")])
    assert W.unreachable_reason(text, since_ms=100, until_ms=300)["classes"] == {"a": 1, "b": 1}
    assert W.unreachable_reason(text, since_ms=101)["classes"] == {"b": 1, "c": 1}
    assert W.unreachable_reason(text, since_ms=301) is None


def test_the_row_scopes_the_reason_too(tmp_path):
    """The wiring: a silent night takes its reason from its own polls."""
    rows = [_unreach(_ms("20260826_230000") + i * 30_000, "BleakError") for i in range(200)]
    rows += [_unreach(_ms("20260831_230000") + i * 30_000, "BleakDeviceNotFoundError") for i in range(10)]
    (tmp_path / "SESSIONDETECT.csv").write_text("\n".join([HDR, *rows]))
    got = _row(tmp_path, "2026-08-31")
    alone = W.assess(None, 0.0, unreachable=W.unreachable_reason("\n".join(rows[200:])))
    assert got["state"] == alone["state"] and got["detail"] == alone["detail"], got


# ── the words, and the night the poller asks about ────────────────────────────────────────────────


def test_the_detail_names_the_window_it_measured(tmp_path):
    _therapy(tmp_path, ("20260831_230000", 20))
    _edf(tmp_path, "20260831_231000", 350)
    assert "across the night, noon to noon" in _row(tmp_path, "2026-08-31")["detail"]
    assert W._span("the whole journal") == " across the whole journal"


def test_a_missed_night_does_not_deny_that_auto_start_exists(tmp_path):
    _therapy(tmp_path, ("20260831_230000", 720))
    d = _row(tmp_path, "2026-08-31")["detail"]
    assert "auto-start left no attempt for this session" in d and "no scheduled starter" not in d


@pytest.mark.parametrize("begin, want", [("20261103041800", "2026-11-02"), (None, "2026-11-03")])
def test_the_poller_asks_about_the_NIGHT_and_not_the_folder(tmp_path, monkeypatch, begin, want):
    """A file set that opened at 04:18 has a folder of the next date, and noon to noon from that date
    holds none of the session. With no band the folder stays the answer."""
    os.makedirs(str(tmp_path / "captures" / "2026-11-03"))
    win = {"begin": capture.nightqc.floating_stamp_s(begin) if begin else None, "end": None}
    summ = {"night": "2026-11-03", "missing": [], "degraded": [], "gaps_in_night": [], "span_sec": 1, "devices": []}
    asked = []
    monkeypatch.setattr(capture, "_now", lambda: _d.datetime(2026, 11, 3, 10, 20, 0))
    monkeypatch.setattr(capture, "_current_night", lambda captures, settle: "2026-11-03")
    monkeypatch.setattr(capture.nightqc, "summarize", lambda n, devices: dict(summ, night_window=win))
    monkeypatch.setattr(capture, "_cpap_stream_watch_row", lambda cfg, root, night: asked.append(night) or {})
    _stop_after(monkeypatch, 1)
    _run(capture.qc_poller({"qc": {"poll_sec": 1}, "devices": []}, str(tmp_path), None))
    capture._STOP.clear()
    assert asked == [want]
