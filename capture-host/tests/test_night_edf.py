# tepna-capture — tests/test_night_edf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""night_edf — a night's ECG/PPG streams as EDF+D files.

The invariants with their own tests: no invented sample (a gap ends a run, a short tail is dropped and
counted), the RUNS sidecar travels as annotations, and the record onset follows the host axis. The
files are read back with cpap_edf.read_edf, a reader this module does not use. All data is synthetic.
"""

import datetime
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import cpap_edf  # noqa: E402
import night_edf as N  # noqa: E402
import pytest  # noqa: E402

T0 = datetime.datetime(2026, 1, 2, 22, 0, 0)
BASE = "Polar_H10_TEST0001_20260102220000_ECG"
HEAD = "Phone timestamp;sensor timestamp [ns];ecg [uV]"


def stamp(ms):
    return (T0 + datetime.timedelta(milliseconds=ms)).isoformat(timespec="milliseconds")


def rows(n, rate=10, start_ms=0, dev0=5_000_000_000, value=lambda i: i, offset_ms=0):
    """n contiguous rows: device ns from dev0 at `rate`, host = device time + offset."""
    out = []
    for i in range(n):
        t = start_ms + i * 1000 // rate
        out.append(f"{stamp(t + offset_ms)};{dev0 + t * 1_000_000};{value(i)}")
    return out


def night(tmp_path, lines, rate=10, base=BASE, head=HEAD, runs=None, seams=None, meta=True):
    d = tmp_path / "2026-01-02"
    d.mkdir(exist_ok=True)
    (d / f"{base}.txt").write_text("\n".join([head] + lines) + "\n" if head or lines else "")
    if meta:
        ev = {"acquisition_evidence": {"provenance": {"negotiated_hz": rate}}}
        (d / f"{base}.txt.meta.json").write_text(json.dumps(ev))
    if runs is not None:
        hdr = "Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule;bracket;contact"
        (d / f"{base}RUNS.txt").write_text("\n".join(["# stream=ecg", hdr] + runs) + "\n")
    if seams is not None:
        (d / f"{base}SEAMS.txt").write_text("\n".join(seams) + "\n")
    return d


def tals(edf):
    ann = edf.signals[-1]
    raw = b"".join(int(v).to_bytes(2, "little", signed=True) for v in ann.samples)
    per = len(raw) // edf.n_records
    return [raw[r * per : (r + 1) * per].rstrip(b"\x00").split(b"\x00") for r in range(edf.n_records)]


# ── parsing ───────────────────────────────────────────────────────────────────────────────────────
def test_floating_ms_reads_components_as_written():
    assert (
        N.floating_ms("2026-01-02T22:00:00.5")
        == int(datetime.datetime(2026, 1, 2, 22, tzinfo=datetime.timezone.utc).timestamp()) * 1000 + 500
    )
    assert N.floating_ms("2026-01-02T22:00:00") % 1000 == 0
    assert N.floating_ms("02/01/2026 22:00") is None
    assert N.floating_ms("2026-02-30T22:00:00") is None


def test_row_refuses_every_absent_form():
    t = "2026-01-02T22:00:00.000"
    assert N._row([t, "7", "0.5", "1"], 4, [3]) == (N.floating_ms(t), 7, [1])
    assert N._row([t, "7", "1"], 4, [3]) is None
    assert N._row([t, "7", "0.5", ""], 4, [3]) is None
    assert N._row(["bad", "7", "0.5", "1"], 4, [3]) is None


def test_read_stream_keeps_file_positions_across_absent_rows(tmp_path):
    lines = rows(5)
    lines[2] = lines[2].rsplit(";", 1)[0] + ";"
    lines.insert(3, "# host_axis=floating-civil-ms rows=appended-at-resume")
    d = night(tmp_path, lines)
    st = N.read_stream(str(d / f"{BASE}.txt"))
    assert list(st.pos) == [0, 1, 3, 4] and st.rows == 5 and list(st.values[0]) == [0, 1, 3, 4]


def test_read_stream_skips_the_derived_clock_column_and_a_leading_comment(tmp_path):
    lines = [f"{stamp(i * 100)};{5_000_000_000 + i * 100_000_000};{i * 100.0};{-i}" for i in range(3)]
    d = night(tmp_path, lines, head="# timebase=device-crystal\n" + HEAD.replace(";ecg", ";timestamp [ms];ecg"))
    st = N.read_stream(str(d / f"{BASE}.txt"))
    assert st.names == ["ecg [uV]"] and list(st.values[0]) == [0, -1, -2]


@pytest.mark.parametrize(
    "head",
    ["time;ecg", "Phone timestamp;sensor timestamp [ns]", "Phone timestamp;sensor timestamp [ns];timestamp [ms]"],
)
def test_read_stream_refuses_another_layout(tmp_path, head):
    d = night(tmp_path, ["x"], head=head)
    assert N.read_stream(str(d / f"{BASE}.txt")) is None


# ── runs ──────────────────────────────────────────────────────────────────────────────────────────
def test_split_runs_ends_a_run_at_each_discontinuity():
    ms = 1_000_000
    dev = [0, 100 * ms, 200 * ms, 300 * ms, 250 * ms, 350 * ms, 900 * ms, 1000 * ms, 1100 * ms, 1200 * ms]
    pos = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10]
    runs = N.split_runs(pos, dev, 10, seams={2})
    # seam at row 2 · step back at 4 · long step at 6 · absent row 8
    assert runs == [(0, 2), (2, 4), (4, 6), (6, 8), (8, 10)]


def test_split_runs_lets_a_frame_share_one_stamp_for_at_most_a_second():
    ms = 1_000_000
    framed = [0, 0, 0, 58 * ms, 58 * ms, 58 * ms, 116 * ms]
    assert N.split_runs(range(7), framed, 52, set()) == [(0, 7)]
    stuck = [0] * 5
    assert N.split_runs(range(5), stuck, 2, set()) == [(0, 2), (2, 4), (4, 5)]
    assert N.split_runs([], [], 10, set()) == []


def test_running_median_is_flat_at_the_ends():
    assert N.running_median([5.0, 1.0, 9.0, 2.0], width=3) == [3.0, 5.0, 2.0, 5.5]


def test_the_axis_is_linear_between_minute_anchors_and_flat_outside():
    dev = [float(i) for i in range(6)]
    offs = [0.0, 0.0, 10.0, 10.0, 30.0, 30.0]
    # anchors at dev 0.5, 2.5, 4.5 with offsets 0, 10, 30
    assert N.axis_offsets(dev, offs, block=2, width=1) == [0.0, 2.5, 7.5, 15.0, 25.0, 30.0]
    assert N.axis_offsets(dev, offs, block=2) == [10.0] * 6  # width 21 spans all three anchors
    assert N.axis_offsets([0.0, 1.0], [5.0, 7.0], block=2) == [6.0, 6.0]


# ── records and the host axis ─────────────────────────────────────────────────────────────────────
def test_onsets_follow_the_host_axis_and_the_tail_is_dropped(tmp_path):
    d = night(tmp_path, rows(45, offset_ms=250))
    st = N.read_stream(str(d / f"{BASE}.txt"))
    starts, onsets, dropped = N.plan_records(st, N.split_runs(st.pos, st.dev_ns, 10, set()), 10)
    assert starts == [0, 10, 20, 30]
    assert [o - onsets[0] for o in onsets] == [0, 1000, 2000, 3000]
    assert onsets[0] == N.floating_ms(stamp(250))
    assert dropped == {"short-tail": 5}


def test_a_run_with_under_three_anchors_is_refused_and_an_earlier_onset_is_dropped(tmp_path):
    early = rows(40, start_ms=10_000, dev0=9_000_000_000, offset_ms=-60_000)
    lines = rows(30) + early + rows(5, start_ms=20_000, dev0=20_000_000_000)
    d = night(tmp_path, lines)
    st = N.read_stream(str(d / f"{BASE}.txt"))
    runs = N.split_runs(st.pos, st.dev_ns, 10, set())
    assert runs == [(0, 30), (30, 70), (70, 75)]
    starts, _onsets, dropped = N.plan_records(st, runs, 10)
    assert starts == [0, 10, 20] and dropped == {"under-3-anchors": 5, "out-of-order": 40, "short-tail": 0}


# ── sidecars ──────────────────────────────────────────────────────────────────────────────────────
def test_read_seams_reads_the_index_column(tmp_path):
    p = tmp_path / "s.txt"
    p.write_text("# stream=ecg\nphone_ts;idx;device_step_ms\n2026-01-02T22:00:00.000;17;9\n")
    assert N.read_seams(str(p)) == {17}
    assert N.read_seams(str(tmp_path / "none.txt")) == set()


def test_read_rate_prefers_the_evidence_then_the_pmd_line(tmp_path):
    b = str(tmp_path / "x")
    assert N.read_rate(b) is None
    with open(b + "SEAMS.txt", "w") as fh:
        fh.write("# stream=ecg rule=clock-seam\n# pmd stream=ecg negotiated=yes rate=0 offered=0\n")
    assert N.read_rate(b) is None
    with open(b + "SEAMS.txt", "a") as fh:
        fh.write("# pmd stream=ecg negotiated=yes rate=130 offered=130\n")
    with open(b + ".txt.meta.json", "w") as fh:
        fh.write('{"acquisition_evidence": {"provenance": {"negotiated_hz": null}}}')
    assert N.read_rate(b) == 130
    with open(b + ".txt.meta.json", "w") as fh:
        fh.write('{"acquisition_evidence": {"provenance": {"negotiated_hz": 55}}}')
    assert N.read_rate(b) == 55


def test_runs_spans_become_annotations_on_exported_samples_only(tmp_path):
    lines = rows(45)
    runs = [
        "x;ecg [uV];7;12;3;300;1;stuck;varied/varied;none",  # inside record 1
        "x;ecg [uV];7;41;4;400;1;stuck;varied/varied;none",  # the dropped tail
        "x;ecg [uV];7;-;4;400;1;stuck;varied/varied;none",  # an ABSENT index
        "x;ecg [uV];7;3",  # unreadable
    ]
    d = night(tmp_path, lines, runs=runs)
    st = N.read_stream(str(d / f"{BASE}.txt"))
    starts, onsets, _ = N.plan_records(st, N.split_runs(st.pos, st.dev_ns, 10, set()), 10)
    notes, counts = N.runs_annotations(str(d / f"{BASE}RUNS.txt"), st, starts, onsets, 10, 10)
    assert notes == [(1, onsets[1] + 200, 0.3, "stuck-run")]
    assert counts == {"annotated": 1, "not-exported": 1, "unplaced": 1, "unreadable": 1}
    assert N.runs_annotations(str(d / "none"), st, starts, onsets, 10, 10) == ([], {})


def test_a_span_that_starts_before_a_record_is_annotated_from_the_record(tmp_path):
    lines = rows(5) + rows(30, start_ms=10_000, dev0=9_000_000_000)
    d = night(tmp_path, lines, runs=["x;ecg [uV];7;2;6;600;1;stuck;varied/varied;none"])
    st = N.read_stream(str(d / f"{BASE}.txt"))
    starts, onsets, _ = N.plan_records(st, N.split_runs(st.pos, st.dev_ns, 10, set()), 10)
    assert starts[0] == 5
    notes, _ = N.runs_annotations(str(d / f"{BASE}RUNS.txt"), st, starts, onsets, 10, 10)
    assert notes == [(0, onsets[0], 0.6, "stuck-run")]


# ── the file ──────────────────────────────────────────────────────────────────────────────────────
def test_fit_and_scale():
    assert N._fit("ab", 4) == b"ab  "
    with pytest.raises(ValueError):
        N._fit("abcde", 4)
    assert N.scale([-5, 10]) == (-5, 65530, 1.0)
    assert N.scale([0, 131070]) == (0, 131070, 2.0)


def test_export_round_trips_through_an_independent_reader(tmp_path):
    lines = rows(45, value=lambda i: 1000 - 37 * i, offset_ms=250)
    runs = ["x;ecg [uV];7;12;3;300;1;stuck;varied/varied;none", "x;ecg [uV];7;-;4;400;1;stuck;varied/varied;none"]
    d = night(tmp_path, lines, runs=runs)
    out = tmp_path / "out"
    m = N.export_night(str(d), str(out))
    (f,) = m["files"]
    assert f["edf"] == f"{BASE}.edf" and f["records"] == 4 and f["dropped"] == {"absent-row": 0, "short-tail": 5}
    assert f["runs_sidecar"] == {"annotated": 1, "unplaced": 1} and f["lossy"] == {}
    assert json.loads((out / "NIGHT-EDF.json").read_text()) == m
    edf = cpap_edf.read_edf((out / f"{BASE}.edf").read_bytes())
    assert edf.reserved.strip() == "EDF+D" and edf.patient_id.strip() == "X X X X"
    assert edf.recording_id.strip() == "Startdate 02-JAN-2026 X X Polar_H10"
    assert (edf.startdate, edf.starttime) == ("02.01.26", "22.00.00")
    ecg = edf.signals[0]
    assert ecg.label.strip() == "ECG ecg" and ecg.dim.strip() == "uV" and ecg.spr == 10
    lo = int(ecg.pmin)
    assert [v + 32768 + lo for v in ecg.samples] == [1000 - 37 * i for i in range(40)]
    t = tals(edf)
    assert t[0][:2] == [b"+0.2500\x14\x14", b"+0.2500\x14runs-unplaced n=1\x14"]
    assert t[1] == [b"+1.2500\x14\x14", b"+1.4500\x150.3000\x14stuck-run\x14"]
    assert t[3] == [b"+3.2500\x14\x14"]


def test_a_wide_channel_is_scaled_and_named_lossy(tmp_path):
    d = night(tmp_path, rows(30, value=lambda i: i * 10_000))
    (f,) = N.export_night(str(d), str(tmp_path / "out"))["files"]
    assert f["lossy"] == {"ecg [uV]": pytest.approx(290_000 / 65535)}


@pytest.mark.parametrize(
    "kw, reason",
    [
        ({"base": "notes", "head": HEAD}, None),
        ({"head": "time;ecg"}, "not-psl-layout"),
        ({"head": "", "lines": []}, "empty"),
        ({"lines": [f"{stamp(i * 100)};0;5" for i in range(40)]}, "no-device-clock"),
        ({"meta": False}, "rate-unknown"),
        ({"lines": rows(15)}, "no-whole-record"),
        ({"lines": rows(30, value=lambda i: -100_000_000)}, "header-field"),
    ],
)
def test_export_refuses_with_a_named_reason(tmp_path, kw, reason):
    kw = dict(kw)
    lines = kw.pop("lines", rows(30))
    d = night(tmp_path, lines, **kw)
    files = N.export_night(str(d), str(tmp_path / "out"))["files"]
    if reason is None:
        assert files == []  # a name outside the stream layout is not a stream
        return
    assert files[0]["edf"] is None and files[0]["refused"].startswith(reason)
    assert not os.path.exists(tmp_path / "out" / f"{BASE}.edf")


def test_main(tmp_path, capsys):
    d = night(tmp_path, rows(30))
    assert N.main([str(tmp_path / "none"), "--out", str(tmp_path / "o")]) == 2
    assert N.main([str(d), "--out", str(d)]) == 2
    assert N.main([str(d), "--out", str(tmp_path / "o")]) == 0
    assert capsys.readouterr().out == f"{BASE}.txt: {BASE}.edf\n"
    night(tmp_path, ["x"], base="Polar_H10_TEST0001_20260102220000_PPG", head="time;x")
    assert N.main([str(d), "--out", str(tmp_path / "o"), "--streams", "PPG"]) == 0
    assert "REFUSED not-psl-layout" in capsys.readouterr().out
