# tepna-capture — tests/test_timeline_row_share.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The share of the expected rows, beside the span of the bars (Tern TL-1, board #27548 and #27555).

A bar goes from the first row of a file to its last row. An hour with no row for 40 minutes gave a
`coverage_pct` of 100, and the card said "captured". `row_share` is the figure that shows the hole.
Each file here is made up."""

import datetime as dt
import os

import pytest

import nightqc
import timeline
import writers

DID = "TEST0009"


def _f(rows, span=None, host=None, stamp="20260710220000", stream="ECG", did=DID):
    return {
        "file": f"Polar_H10_{did}_{stamp}_{stream}.txt",
        "stream": stream,
        "rows": rows,
        "span_sec": span,
        "host_span_sec": host,
    }


def _share(files, hz=130, tag="ECG"):
    got = timeline.row_share(files, DID, tag, hz)
    return got["row_share_pct"], got["row_share_files"], got["row_share_reason"]


def test_the_share_is_the_rows_over_the_rate_times_the_span():
    assert _share([_f(130 * 3600, span=3600.0)]) == (100.0, 1, None)
    assert _share([_f(130 * 1200, span=3600.0)]) == (33.3, 1, None)
    assert _share([_f(130 * 1200, host=3600.0)]) == (33.3, 1, None), "the host stamps state a span too"
    assert _share([_f(130 * 1200, span=3600.0), _f(130 * 1200, span=1200.0)]) == (50.0, 2, None)


def test_a_file_with_no_span_of_its_own_counts_in_no_part_of_the_share():
    """Its extent is `rows / fs`, and rows over that are 100 % by construction."""
    assert _share([_f(130 * 1200, span=3600.0), _f(130 * 9000)]) == (33.3, 1, None)
    assert _share([_f(130 * 9000)]) == (None, 0, "no-own-span")


def test_each_absent_share_names_its_cause():
    assert _share([]) == (None, 0, "no-rows")
    assert _share([_f(0, span=3600.0)]) == (None, 0, "no-rows")
    assert _share([_f(500, span=3600.0, did="OTHER001")]) == (None, 0, "no-rows")
    assert _share([_f(500, span=3600.0, stream="ACC")]) == (None, 0, "no-rows")
    assert _share([_f(500, span=3600.0)], hz=None) == (None, 1, "no-rate")
    assert _share([_f(130 * 299, span=299.9)]) == (None, 1, "span-too-short")
    assert _share([_f(130 * 300, span=300.0)]) == (100.0, 1, None)


def _write(folder, stamp, stream, seconds, fs):
    """A capture file with a row at each `i / fs` second of `seconds`, on the two clocks of the box."""
    head = writers.StreamWriter.HEADERS[stream]
    cols = head.split(";")
    start = dt.datetime.strptime(stamp, "%Y%m%d%H%M%S")
    lines = [head]
    for sec in seconds:
        for k in range(fs):
            t = sec + k / fs
            cells = ["0"] * len(cols)
            cells[0] = (start + dt.timedelta(seconds=t)).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3]
            cells[cols.index("sensor timestamp [ns]")] = str(int(t * 1e9))
            lines.append(";".join(cells))
    folder.mkdir(exist_ok=True)
    path = folder / f"Polar_H10_{DID}_{stamp}_{stream.upper()}.txt"
    path.write_text("\n".join(lines) + "\n")
    end = start.timestamp() + t
    os.utime(path, (end, end))


def _night(folder, streams=("ecg",), rates=None, **dev):
    device = {"name": "H10", "device_id": DID, "address": "AA", "model": "H10", "streams": list(streams), **dev}
    if rates:
        device["rates"] = rates
    offset = {"offset_sec": -dt.datetime(2026, 7, 10, tzinfo=dt.timezone.utc).timestamp()}
    offset["offset_sec"] += dt.datetime(2026, 7, 10).timestamp()
    return timeline.build(str(folder), [device], buckets=12, writer_offset=offset)["devices"][0]["streams"]


def test_a_hole_of_40_minutes_leaves_the_span_whole_and_shows_in_the_rows(tmp_path):
    night = tmp_path / "2026-07-10"
    _write(night, "20260710220000", "ecg", [*range(600), *range(3000, 3600)], 25)
    ecg = _night(night, rates={"ecg": 25})["ecg"]
    assert ecg["coverage_pct"] == pytest.approx(100.0, abs=0.1)
    assert ecg["row_share_pct"] == pytest.approx(33.3, abs=0.1)
    assert (ecg["row_rate_hz"], ecg["row_rate_basis"], ecg["row_rate_expected_hz"]) == (25.0, "measured", 25.0)
    assert (ecg["row_share_files"], ecg["row_share_reason"]) == (1, None)


def test_the_rate_of_the_file_wins_over_the_configured_one(tmp_path):
    """The device refused 130 Hz and sent 25. Against 130 the share reads as a loss of 81 %."""
    night = tmp_path / "2026-07-10"
    _write(night, "20260710220000", "ecg", range(600), 25)
    ecg = _night(night)["ecg"]
    assert ecg["row_share_pct"] == pytest.approx(100.0, abs=0.2)
    assert (ecg["row_rate_hz"], ecg["row_rate_basis"], ecg["row_rate_expected_hz"]) == (25.0, "measured", 130.0)


def test_a_rate_that_no_file_states_is_the_expected_one_and_says_so(tmp_path, monkeypatch):
    night = tmp_path / "2026-07-10"
    _write(night, "20260710220000", "ecg", range(600), 25)
    monkeypatch.setattr(nightqc, "measured_hz", lambda path: None)
    ecg = _night(night, rates={"ecg": 50})["ecg"]
    assert ecg["row_share_pct"] == pytest.approx(50.0, abs=0.2)
    assert (ecg["row_rate_hz"], ecg["row_rate_basis"]) == (50.0, "expected")
    ecg = _night(night, model="made-up", name="made-up")["ecg"]
    assert (ecg["row_share_pct"], ecg["row_share_reason"]) == (None, "no-rate")
    assert (ecg["row_rate_hz"], ecg["row_rate_basis"], ecg["row_rate_expected_hz"]) == (None, None, None)


def test_a_pooled_night_takes_the_rate_from_the_folder_that_holds_the_files(tmp_path):
    """The stream ran before midnight only. Its folder is the previous day's, and its rate is there."""
    _write(tmp_path / "2026-07-10", "20260710230000", "ecg", range(3000), 5)
    _write(tmp_path / "2026-07-11", "20260711000500", "acc", range(600), 5)
    streams = _night(tmp_path / "2026-07-11", streams=("ecg", "acc"))
    assert (streams["ecg"]["row_rate_hz"], streams["ecg"]["row_rate_basis"]) == (5.0, "measured")
    assert (streams["acc"]["row_rate_hz"], streams["acc"]["row_rate_basis"]) == (5.0, "measured")


def test_a_stream_of_beats_has_no_row_share_even_with_a_configured_rate(tmp_path, monkeypatch):
    night = tmp_path / "2026-07-10"
    _write(night, "20260710220000", "ecg", range(600), 25)
    monkeypatch.setitem(nightqc._EVENT_STREAMS, "ecg", "made up")
    monkeypatch.setitem(nightqc._EVENT_STREAMS, "acc", "made up")
    streams = _night(night, streams=("ecg", "acc"), rates={"ecg": 25, "acc": 25})
    assert (streams["ecg"]["row_share_pct"], streams["ecg"]["row_share_reason"]) == (None, "event-stream")
    assert (streams["ecg"]["row_rate_hz"], streams["ecg"]["row_rate_basis"]) == (None, None)
    assert streams["acc"]["row_share_reason"] == "no-rows"
