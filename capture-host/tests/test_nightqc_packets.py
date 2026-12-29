# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The coverage of a stream with one row per radio packet (the Muse). Each file here is made up.

The old check divided the rows by a rate that it read off the same rows. The figure then hid each loss
that was spread over the night, and it passed 100 % when the first rows gave a low rate."""

import datetime as dt
import os

import nightqc
import pytest
import timeline
import writers

HEAD = writers.StreamWriter.HEADERS["muse"]
DID = "TEST0001"
MUSE = {"name": "Muse", "device_id": DID, "streams": ["eeg"]}
STEP = 20_000_000  # 50 packets a second
START = dt.datetime(2026, 7, 19, 22, 0, 0)
T0 = START.replace(tzinfo=dt.timezone.utc).timestamp()


def _rows(n, step=STEP, first=0):
    """`n` numbered packets, as `(device ns, 8-bit counter)`."""
    return [((first + i) * step, (first + i) % 256) for i in range(n)]


def _uneven(n):
    """Bunched packets with the mean speed of `_rows`: steps of 1, 1, 1 and 77 ms."""
    out, at = [], 0
    for i in range(n):
        out.append((at, i % 256))
        at += 77_000_000 if i % 4 == 3 else 1_000_000
    return out


def _file(folder, rows, stamp="20260719220000", end_s=None):
    """Write the raw file of a Muse. Its rows carry the host time and the device time of each packet."""
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"Muse_S-Athena_{DID}_{stamp}_RAW.txt")
    begin = dt.datetime.strptime(stamp, "%Y%m%d%H%M%S")
    lines = [HEAD]
    for row in rows:
        if isinstance(row, str):
            lines.append(row)
            continue
        at, count = row
        host = (begin + dt.timedelta(seconds=at / 1e9)).isoformat(timespec="milliseconds")
        lines.append(f"{host};{at};{count};2;aa00")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    last = max(r[0] for r in rows if not isinstance(r, str)) / 1e9 if end_s is None else end_s
    end = begin.replace(tzinfo=dt.timezone.utc).timestamp() + last
    os.utime(path, (end, end))
    return path


def _device(folder, devices=(MUSE,)):
    night = nightqc.summarize(str(folder), list(devices), None, writer_offset=nightqc.declared_offset(0.0))
    return night, night["devices"][0]


# ── the seconds of signal in one file ─────────────────────────────────────────────────────────────


def _signal(tmp_path, rows):
    return nightqc.packet_signal_s(_file(tmp_path, rows))


def test_a_file_with_each_packet_holds_all_of_its_time(tmp_path):
    assert _signal(tmp_path, _rows(501)) == pytest.approx(10.0)
    assert _signal(tmp_path, _uneven(501)) == pytest.approx(10.0)


def test_a_step_of_the_counter_counts_as_one_packet_of_the_steps(tmp_path):
    kept = [r for i, r in enumerate(_rows(501)) if not 100 <= i < 200]
    assert _signal(tmp_path, kept) == pytest.approx(8.0)


def test_a_step_of_more_than_one_second_for_each_packet_is_a_silence(tmp_path):
    second = 1_000_000_000
    assert _signal(tmp_path, [(0, 0), (second, 1)]) == 1.0  # exact: the limit is inside, and no unit is off by a part
    assert _signal(tmp_path, [(0, 0), (second * 3 // 2, 1)]) == 0.0
    # 256 lost packets give a counter that shows no loss at all.
    assert _signal(tmp_path, [(0, 7), (256 * STEP, 7 + 1)]) == 0.0


def test_two_packets_out_of_order_in_time_add_nothing(tmp_path):
    rows = _rows(501)
    rows[200], rows[201] = (rows[201][0], rows[200][1]), (rows[200][0], rows[201][1])
    assert _signal(tmp_path, rows) == pytest.approx(10.0)


def test_a_row_with_no_counter_or_no_device_time_reads_as_a_loss(tmp_path):
    rows = _rows(501)
    rows[100] = "2026-07-19T22:00:02.000;2000000000;;2;aa00"
    rows[300] = "2026-07-19T22:00:06.000;;44;2;aa00"
    rows[400] = "torn"
    assert _signal(tmp_path, rows) == pytest.approx(10.0 - 3 * 0.02)


def test_bytes_that_are_no_text_spoil_their_row_only(tmp_path):
    path = _file(tmp_path, _rows(501))
    lines = open(path, "rb").read().split(b"\n")
    lines[101] = b"\xff\xfe;\xff;\xff;2;aa"
    with open(path, "wb") as fh:
        fh.write(b"\n".join(lines))
    assert nightqc.packet_signal_s(path) == pytest.approx(9.98)


def test_each_other_layout_and_an_absent_file_have_no_packet_count(tmp_path):
    other = tmp_path / "Polar_H10_X_20260719220000_ECG.txt"
    other.write_text(writers.StreamWriter.HEADERS["ecg"] + "\na;0;0;1\nb;1;1;2\n")
    assert nightqc.packet_signal_s(str(other)) is None
    assert nightqc.packet_signal_s(str(tmp_path / "absent")) is None


def test_the_packet_rows_give_no_rate(tmp_path):
    """The median step of bunched packets is no speed: here it gave 1000 a second for 50."""
    assert nightqc.measured_hz(_file(tmp_path, _uneven(1000))) is None
    assert nightqc.measured_hz(_file(tmp_path, _rows(1000))) is None


# ── the night check ───────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("make", [_rows, _uneven])
def test_a_full_night_reads_100_percent_from_the_counter(tmp_path, make):
    _file(tmp_path / "2026-07-19", make(30_001))
    night, muse = _device(tmp_path / "2026-07-19")
    assert (muse["coverage"], muse["coverage_basis"]) == ({"eeg": 1.0}, {"eeg": "counter"})
    assert muse["session_coverage"] == {"eeg": 1.0}
    assert (muse["coverage_absent"], night["degraded"]) == ({}, [])


@pytest.mark.parametrize("make", [_rows, _uneven])
def test_a_loss_of_8_percent_of_the_rows_shows_as_92_percent(tmp_path, make):
    """🔴 THE LEG OF THE UNIT (#31057). The lost rows are spread over the file, so rows over a rate read
    off those rows gives no loss."""
    kept = [r for i, r in enumerate(make(30_001)) if i % 25 not in (7, 19)]
    assert len(kept) / 30_001 == pytest.approx(0.92, abs=1e-4)
    _file(tmp_path / "2026-07-19", kept)
    _night, muse = _device(tmp_path / "2026-07-19")
    assert muse["coverage"]["eeg"] == pytest.approx(0.92, abs=0.011)
    assert muse["coverage_basis"] == {"eeg": "counter"}


def test_the_signal_of_two_files_is_their_sum(tmp_path):
    folder = tmp_path / "2026-07-19"
    _file(folder, _rows(30_001))
    _file(folder, _rows(15_001), stamp="20260719221000")
    muse = _device(folder)[1]
    assert (muse["coverage"], muse["coverage_basis"]) == ({"eeg": 1.0}, {"eeg": "counter"})


def test_a_loss_of_more_than_half_is_degraded_and_names_no_assumed_rate(tmp_path):
    _file(tmp_path / "2026-07-19", [r for i, r in enumerate(_rows(30_001)) if i % 10 in (0, 3, 6)])
    night, muse = _device(tmp_path / "2026-07-19")
    assert night["degraded"] == ["Muse:eeg 30%"], muse
    assert night["ok"] is False


# ── more than 100 % ───────────────────────────────────────────────────────────────────────────────


def _signal_of(monkeypatch, seconds):
    monkeypatch.setattr(nightqc, "packet_signal_s", lambda path: seconds if path.endswith("_RAW.txt") else None)


def test_more_signal_than_time_gives_a_reason_and_no_figure(tmp_path, monkeypatch):
    _file(tmp_path / "2026-07-19", _rows(30_001))
    _signal_of(monkeypatch, 780.0)  # of 600 s
    night, muse = _device(tmp_path / "2026-07-19")
    assert muse["coverage_absent"] == {"eeg": "above-100-percent: 130% of the time, so the rate or the span is wrong"}
    assert muse["session_coverage_absent"] == muse["coverage_absent"]
    assert [muse[k] for k in ("coverage", "session_coverage", "coverage_basis", "span_basis")] == [{}] * 4
    result = nightqc.qc_verdict(night, [MUSE], night_dir=str(tmp_path))["result"]
    assert "130%" in result["coverage_absent"]["Muse:eeg"]
    assert "130%" in result["session_coverage_absent"]["Muse:eeg"]


def test_a_short_session_span_keeps_the_device_figure(tmp_path):
    """A strap file of 10 minutes with no loss, whose last write is 4 s before its last device stamp (Heron,
    #31081). Only the session figure passes 100 %, so only that one is refused."""
    folder = tmp_path / "2026-07-19"
    folder.mkdir()
    ecg = folder / "Polar_H10_02849638_20260719220000_ECG.txt"
    lines = [writers.StreamWriter.HEADERS["ecg"]]
    for i in range(6001):
        host = (START + dt.timedelta(seconds=i / 10)).isoformat(timespec="milliseconds")
        lines.append(f"{host};{i * 100_000_000};{i * 100};1")
    ecg.write_text("\n".join(lines) + "\n")
    os.utime(ecg, (T0 + 596, T0 + 596))
    h10 = {"name": "H10", "device_id": "02849638", "streams": ["ecg"], "rates": {"ecg": 10}}
    night, strap = _device(folder, (h10,))
    assert (strap["coverage"], strap["span_basis"]) == ({"ecg": 1.0}, {"ecg": "device"})
    assert (strap["coverage_absent"], strap["session_coverage"]) == ({}, {})
    reason = "above-100-percent: 101% of the time, so the rate or the span is wrong"
    assert strap["session_coverage_absent"] == {"ecg": reason}
    result = nightqc.qc_verdict(night, [h10], night_dir=str(tmp_path))["result"]
    assert result["session_coverage_absent"] == {"H10:ecg": reason}


def test_a_rounding_step_is_not_more_than_100_percent(tmp_path, monkeypatch):
    _file(tmp_path / "2026-07-19", _rows(30_001))
    _signal_of(monkeypatch, 602.0)
    assert _device(tmp_path / "2026-07-19")[1]["coverage"] == {"eeg": 1.0}


def test_a_short_device_span_keeps_the_alert_of_the_session(tmp_path, monkeypatch):
    """The Muse ran for 10 minutes of 60. Its own figure is refused, and the night still names the stream."""
    folder = tmp_path / "2026-07-19"
    _file(folder, _rows(30_001))
    _signal_of(monkeypatch, 720.0)
    ecg = folder / "Polar_H10_02849638_20260719220000_ECG.txt"
    lines = [writers.StreamWriter.HEADERS["ecg"]]
    for sec in range(3601):
        host = (START + dt.timedelta(seconds=sec)).isoformat(timespec="milliseconds")
        lines.append(f"{host};{sec * 1_000_000_000};{sec * 1000};1")
    ecg.write_text("\n".join(lines) + "\n")
    os.utime(ecg, (T0 + 3600, T0 + 3600))
    h10 = {"name": "H10", "device_id": "02849638", "streams": ["ecg"], "rates": {"ecg": 1}}
    night, muse = _device(folder, (MUSE, h10))
    assert "120%" in muse["coverage_absent"]["eeg"]
    assert (muse["coverage"], muse["session_coverage"]) == ({}, {"eeg": 0.2})
    assert night["degraded"] == ["Muse:eeg 20%"]


def test_an_assumed_rate_in_one_file_marks_the_whole_figure(tmp_path):
    """One file lost its header, so only the configured rate reads it. The sum is then not from the counter."""
    folder = tmp_path / "2026-07-19"
    first = _file(folder, _rows(30_001))
    text = open(first, encoding="utf-8").read().replace(HEAD, HEAD.replace("sensor", "sens0r"), 1)
    with open(first, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.utime(first, (T0 + 600, T0 + 600))
    _file(folder, _rows(30_001), stamp="20260719221000")
    dev = {**MUSE, "rates": {"eeg": 50}}
    assert _device(folder, (dev,))[1]["coverage_basis"] == {"eeg": "expected"}


# ── the timeline card ─────────────────────────────────────────────────────────────────────────────


def test_the_timeline_gives_no_share_of_rows_and_says_that_no_rate_exists(tmp_path):
    folder = tmp_path / "2026-07-19"
    _file(folder, _uneven(30_001))
    card = timeline.build(str(folder), [MUSE], buckets=12, writer_offset=nightqc.declared_offset(0.0))
    eeg = card["devices"][0]["streams"]["eeg"]
    assert (eeg["row_share_pct"], eeg["row_share_reason"]) == (None, "no-rate")
    assert (eeg["row_rate_hz"], eeg["row_rate_basis"]) == (None, None)
    assert eeg["coverage_pct"] == pytest.approx(100.0, abs=0.1)
