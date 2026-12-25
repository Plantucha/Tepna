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
import re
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


def night(tmp_path, lines, rate=10, base=BASE, head=HEAD, runs=(), seams=None, meta=True, close=None):
    """One stream with the sidecar that the recorder closes beside it. `runs=None` writes no sidecar, and
    `close` replaces its close line."""
    d = tmp_path / "2026-01-02"
    d.mkdir(exist_ok=True)
    (d / f"{base}.txt").write_text("\n".join([head] + lines) + "\n" if head or lines else "")
    if meta:
        ev = {"acquisition_evidence": {"provenance": {"negotiated_hz": rate}}}
        (d / f"{base}.txt.meta.json").write_text(json.dumps(ev))
    if runs is not None:
        owed = sum(not ln.startswith("#") for ln in lines)
        close = f"# runs={len(runs)} errors=0 examined={owed} channels=1" if close is None else close
        hdr = "Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule;bracket;contact"
        (d / f"{base}RUNS.txt").write_text("\n".join(["# stream=ecg", hdr, *runs, close]) + "\n")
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
    notes, counts = N.runs_annotations(str(d / f"{BASE}RUNS.txt"), st, starts, onsets, 10, 10, {0})
    assert notes == [(1, onsets[1] + 200, 0.3, "stuck-run")]
    assert counts == {"annotated": 1, "not-exported": 1, "unplaced": 1, "unreadable": 1}
    assert N.runs_annotations(str(d / "none"), st, starts, onsets, 10, 10, {0}) == ([], {})


def test_a_span_that_starts_before_a_record_is_annotated_from_the_record(tmp_path):
    """Board #23208: the span starts in a run that exports nothing. The mark lasts as long as its own
    3 exported samples, not as long as the 6 samples of the span."""
    lines = rows(5) + rows(30, start_ms=10_000, dev0=9_000_000_000)
    d = night(tmp_path, lines, runs=["x;ecg [uV];7;2;6;600;1;stuck;varied/varied;none"])
    st = N.read_stream(str(d / f"{BASE}.txt"))
    runs = N.split_runs(st.pos, st.dev_ns, 10, set())
    starts, onsets, _ = N.plan_records(st, runs, 10)
    assert starts[0] == 5
    notes, _ = N.runs_annotations(str(d / f"{BASE}RUNS.txt"), st, starts, onsets, 10, 10, N.run_breaks(starts, runs))
    assert notes == [(0, onsets[0], 0.3, "stuck-run")]


def test_a_span_over_a_gap_marks_the_samples_on_each_side(tmp_path):
    """Board #23206 E1: the span holds the last 5 samples before a 7 s gap and the first 5 after it.
    It gets one mark on each side, each of 0.5 s, and no mark covers the gap."""
    lines = rows(30) + rows(30, start_ms=10_000)
    d = night(tmp_path, lines, runs=["x;ecg [uV];7;25;10;1000;1;stuck;varied/varied;none"])
    st = N.read_stream(str(d / f"{BASE}.txt"))
    runs = N.split_runs(st.pos, st.dev_ns, 10, set())
    starts, onsets, _ = N.plan_records(st, runs, 10)
    assert starts == [0, 10, 20, 30, 40, 50] and N.run_breaks(starts, runs) == {0, 3}
    notes, counts = N.runs_annotations(str(d / f"{BASE}RUNS.txt"), st, starts, onsets, 10, 10, {0, 3})
    assert notes == [(2, onsets[2] + 500, 0.5, "stuck-run"), (3, onsets[3], 0.5, "stuck-run")]
    assert counts == {"annotated": 1}
    joined, _ = N.runs_annotations(str(d / f"{BASE}RUNS.txt"), st, starts, onsets, 10, 10, {0})
    assert joined == [(2, onsets[2] + 500, 1.0, "stuck-run")]  # the run start is the only thing that splits them
    out = tmp_path / "out"
    (f,) = N.export_night(str(d), str(out))["files"]
    t = tals(cpap_edf.read_edf((out / f["edf"]).read_bytes()))
    assert [x for x in t[2] + t[3] if b"stuck" in x] == [
        b"+2.5000\x150.5000\x14stuck-run\x14",
        b"+10.0000\x150.5000\x14stuck-run\x14",
    ]


def test_a_record_that_is_not_exported_ends_a_mark(tmp_path):
    """Inside one run the record of rows 10 to 19 is not in the file, so the span gets two marks."""
    st = mkstream(["v"], [[0] * 30], [i * 100_000_000 for i in range(30)])
    p = tmp_path / "r.txt"
    p.write_text("h\nt;ecg;0;5;20;0;1;flat;;\n")
    out, counts = N.runs_annotations(str(p), st, [0, 20], [0.0, 2000.0], 10, 10, {0})
    assert out == [(0, 500.0, 0.5, "flat-run"), (1, 2000.0, 0.5, "flat-run")] and counts == {"annotated": 1}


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
    assert capsys.readouterr().out == f"{BASE}.txt: {BASE}.edf\nnight_edf: 1 of 1 stream files exported\n"
    night(tmp_path, ["x"], base="Polar_H10_TEST0001_20260102220000_PPG", head="time;x")
    assert N.main([str(d), "--out", str(tmp_path / "o"), "--streams", "PPG"]) == 1
    assert "REFUSED not-psl-layout" in capsys.readouterr().out


# ── mutation-gate pins (#8356): each test names the decision it holds ─────────────────────────────
def mkstream(names, cols, dev_ns, host_ms=None, pos=None):
    st = N.Stream(names)
    for i, d in enumerate(dev_ns):
        st.pos.append(i if pos is None else pos[i])
        st.dev_ns.append(d)
        st.host_ms.append(d // 1_000_000 if host_ms is None else host_ms[i])
    for col, vals in zip(st.values, cols):
        col.extend(vals)
    st.rows = len(dev_ns)
    return st


def header(path):
    """The EDF header fields as stripped strings, read by fixed offsets (EDF spec §2)."""
    b = open(path, "rb").read()
    ns = int(b[252:256])
    main = {
        k: b[a:z].decode().strip()
        for k, a, z in (
            ("version", 0, 8),
            ("patient", 8, 88),
            ("recording", 88, 168),
            ("date", 168, 176),
            ("time", 176, 184),
            ("bytes", 184, 192),
            ("reserved", 192, 236),
            ("records", 236, 244),
            ("duration", 244, 252),
            ("signals", 252, 256),
        )
    }
    off, sig = 256, {}
    for k, w in (
        ("label", 16),
        ("transducer", 80),
        ("dim", 8),
        ("pmin", 8),
        ("pmax", 8),
        ("dmin", 8),
        ("dmax", 8),
        ("prefilter", 80),
        ("spr", 8),
        ("sreserved", 32),
    ):
        sig[k] = [b[off + i * w : off + (i + 1) * w].decode().strip() for i in range(ns)]
        off += ns * w
    return main, sig, b


@pytest.fixture
def far_zone(monkeypatch):
    """A viewer fourteen hours east of UTC: a floating clock must not move (Clock Contract §1, §5)."""
    import time

    monkeypatch.setenv("TZ", "XXX-14")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def test_floating_ms_ignores_the_viewer_zone(far_zone):
    days = (datetime.date(2026, 1, 2) - datetime.date(1970, 1, 1)).days
    assert N.floating_ms("2026-01-02T22:00:00") == days * 86_400_000 + 22 * 3_600_000


def test_write_edf_header_and_annotations_field_by_field(tmp_path, far_zone):
    t = N.floating_ms("2026-01-02T22:00:00")
    st = mkstream(["ecg [uV]", "ambient light level"], [[100, 0, 5, 6, 7, 8], [0, 0, 1, 2, 3, 4]], list(range(6)))
    notes = [(0, t + 250, 0.5, "a-run"), (0, t + 500, 0.5, "b-run")]
    out = str(tmp_path / "x.edf")
    q = N.write_edf(out, st, "ECG", "Polar_H10", 2, [2, 4], [t, t + 1000], notes, ["runs-unplaced n=12"])
    assert q == [1.0, 1.0]
    main, sig, raw = header(out)
    assert main == {
        "version": "0",
        "patient": "X X X X",
        "recording": "Startdate 02-JAN-2026 X X Polar_H10",
        "date": "02.01.26",
        "time": "22.00.00",
        "bytes": "1024",
        "reserved": "EDF+D",
        "records": "2",
        "duration": "1",
        "signals": "3",
    }
    assert sig == {
        "label": ["ECG ecg", "ECG ambient ligh", "EDF Annotations"],
        "transducer": ["Polar_H10", "Polar_H10", ""],
        "dim": ["uV", "", ""],
        "pmin": ["5", "1", "-1"],
        "pmax": ["65540", "65536", "1"],
        "dmin": ["-32768"] * 3,
        "dmax": ["32767"] * 3,
        "prefilter": ["", "", ""],
        "spr": ["2", "2", "41"],
        "sreserved": ["", "", ""],
    }
    rec0 = raw[1024 + 8 : 1024 + 8 + 82]
    assert rec0 == (
        N._tal(0.0) + N._tal(0.0, None, "runs-unplaced n=12") + N._tal(0.25, 0.5, "a-run") + N._tal(0.5, 0.5, "b-run")
    )
    assert len(raw) == 1024 + 2 * (8 + 82)


def test_scale_and_fit_boundaries():
    assert N.scale([30_000, 40_000]) == (30_000, 95_535, 1.0)
    assert N.scale([0, 65_535]) == (0, 65_535, 1.0)
    assert N.scale([0, 65_536]) == (0, 65_536, 65_536 / 65_535)
    assert N.scale([10, 131_080]) == (10, 131_080, 2.0)
    assert N._fit("ab", 4) == b"ab  "
    with pytest.raises(ValueError, match="longer than 1"):
        N._fit("ab", 1)


def test_split_runs_step_boundaries():
    assert N.split_runs([0, 1], [0, 1_500_000_001], 1, set()) == [(0, 1), (1, 2)]  # 1.5 periods + 1 ns
    assert N.split_runs([0, 1], [0, 750_000_000], 2, set()) == [(0, 2)]  # exactly 1.5 periods
    assert N.split_runs([0, 1, 2], [0, 1, 2], 1000, set()) == [(0, 3)]  # a 1 ns step is a step
    assert N.running_median([0, 0, 10, 10, 10], 5) == [0, 5, 10, 10, 10]


def test_plan_records_counts_accumulate_and_ties_drop():
    st = mkstream(["v"], [[0] * 14], [i * 500_000_000 for i in range(14)])
    starts, _on, dropped = N.plan_records(st, [(0, 7), (7, 14)], 2)
    assert starts == [0, 2, 4, 7, 9, 11] and dropped == {"short-tail": 2}
    _s, _on, dropped = N.plan_records(st, [(0, 3), (3, 6)], 2)
    assert dropped == {"under-3-anchors": 6}
    dev = [i * 500_000_000 for i in range(6)] + [2_000_000_000 + i * 500_000_000 for i in range(6)]
    st = mkstream(["v"], [[0] * 12], dev)
    starts, onsets, dropped = N.plan_records(st, [(0, 6), (6, 12)], 2)
    assert starts == [0, 2, 4, 8, 10] and dropped == {"short-tail": 0, "out-of-order": 2}  # an equal onset drops


def test_runs_annotations_every_branch_counted(tmp_path):
    st = mkstream(["v"], [[0] * 20], list(range(20)), pos=list(range(10)) + list(range(20, 30)))
    rows_ = [
        "Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule;bracket;contact",
        "t;ecg;0;1;x;0;1;flat;;",
        "t;ecg;0;1;;0;1;flat;;",
        "t;ecg;0;1;2;;1;stuck",
        "t;ecg;0;;2;0;1;flat;;",
        "t;ecg;0;absent;2;0;1;flat;;",
        "t;ecg;0;8;2;0;1;flat;;",
        "t;ecg;0;8;2;0;1;flat;;",
        "t;ecg;0;12;3;0;1;flat;;",
        "t;ecg;0;8;14;0;1;bad;;",
    ]
    p = tmp_path / "r.txt"
    p.write_text("\n".join(rows_) + "\n")
    out, counts = N.runs_annotations(str(p), st, [0, 4, 10, 14], [0.0, 1000.0, 5000.0, 6000.0], 4, 4, {0, 2})
    assert out == [(0, 250.0, 0.5, "stuck-run"), (2, 5000.0, 0.5, "bad-run")]  # 2 of its 14 rows are read
    assert counts == {"unreadable": 2, "unplaced": 2, "not-exported": 3, "annotated": 2}


def test_sidecar_readers_edge_values(tmp_path):
    s = tmp_path / "s.txt"
    s.write_text("t;5\nt;6;x\n")
    assert N.read_seams(str(s)) == {5, 6}
    b = str(tmp_path / "m")
    for hz, want in ((55.0, None), (0, None), (1, 1)):
        with open(b + ".txt.meta.json", "w") as fh:
            json.dump({"acquisition_evidence": {"provenance": {"negotiated_hz": hz}}}, fh)
        assert N.read_rate(b) == want
    os.remove(b + ".txt.meta.json")
    with open(b + "SEAMS.txt", "w") as fh:
        fh.write("# pmd stream=ecg negotiated=yes rate=1 offered=1\n")
    assert N.read_rate(b) == 1


def test_readers_do_not_depend_on_the_box_locale(tmp_path):
    """Every reader opens with an explicit utf-8. Each input below carries one non-ASCII line, which
    an ASCII locale cannot decode: the probe runs the real readers under `LC_ALL=C PYTHONUTF8=0` and
    must equal this process."""
    import subprocess

    d = night(tmp_path, rows(30), runs=["# naïve", "t;ecg;0;1;2;0;1;flat;;"], seams=["# naïve", "t;3"])
    with open(d / f"{BASE}.txt", "a", encoding="utf-8") as fh:
        fh.write("# naïve\n")
    meta = d / f"{BASE}.txt.meta.json"
    meta.write_text(
        json.dumps(
            {"note": "naïve", "acquisition_evidence": {"provenance": {"negotiated_hz": 10}}}, ensure_ascii=False
        ),
        encoding="utf-8",
    )
    alt = str(tmp_path / "alt")
    with open(alt + "SEAMS.txt", "w", encoding="utf-8") as fh:
        fh.write("# naïve\n# pmd stream=ecg negotiated=yes rate=10 offered=10\n")
    base = str(d / BASE)
    script = (
        f"import json,sys; sys.path.insert(0,{os.path.dirname(os.path.abspath(N.__file__))!r}); import night_edf as N\n"
        f"st = N.read_stream({base + '.txt'!r})\n"
        f"ann = N.runs_annotations({base + 'RUNS.txt'!r}, st, [0, 10, 20], [0.0, 1000.0, 2000.0], 10, 10, {{0}})\n"
        f"print(json.dumps([st.rows, list(st.pos), sorted(N.read_seams({base + 'SEAMS.txt'!r})),"
        f" N.read_rate({base!r}), N.read_rate({alt!r}), ann[0], dict(ann[1])]))"
    )
    here = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True)
    env = {**os.environ, "LC_ALL": "C", "LANG": "C", "PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0"}
    there = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, env=env)
    assert here.returncode == 0, here.stderr[-600:]
    assert json.loads(here.stdout)[3:5] == [10, 10]
    assert there.returncode == 0 and there.stdout == here.stdout, there.stderr[-600:]


def test_every_text_open_declares_utf8_in_process(tmp_path, monkeypatch):
    """The locale probe above runs in a child process, and mutmut selects tests from the trampoline
    hits of THIS process, so the probe never runs against an `encoding=` mutant. This spy shadows
    `open` in the module and reads the keyword off each call: the claim is about the call."""
    import builtins

    seen = []

    def spy(path, mode="r", *a, **kw):
        seen.append((os.path.basename(str(path)), mode, kw.get("encoding", "<omitted>")))
        return builtins.open(path, mode, *a, **kw)

    d = night(tmp_path, rows(30), runs=["t;ecg;0;1;2;0;1;flat;;"], seams=["t;3"])
    alt = str(tmp_path / "alt")
    with open(alt + "SEAMS.txt", "w", encoding="utf-8") as fh:
        fh.write("# pmd stream=ecg negotiated=yes rate=10 offered=10\n")
    base = str(d / BASE)
    monkeypatch.setattr(N, "open", spy, raising=False)
    st = N.read_stream(base + ".txt")
    N.runs_annotations(base + "RUNS.txt", st, [0, 10, 20], [0.0, 1000.0, 2000.0], 10, 10, {0})
    N.read_seams(base + "SEAMS.txt")
    assert N.read_rate(base) == 10 and N.read_rate(alt) == 10
    text = [c for c in seen if "b" not in c[1]]
    assert sorted(c[0] for c in text) == sorted(
        [
            f"{BASE}.txt",
            f"{BASE}RUNS.txt",
            f"{BASE}SEAMS.txt",
            f"{BASE}.txt.meta.json",
            "alt.txt.meta.json",
            "altSEAMS.txt",
        ]
    ), seen
    assert {c[2] for c in text} == {"utf-8"}, seen


def test_export_entry_and_manifest_bytes(tmp_path):
    d = night(tmp_path, rows(35))
    m = N.export_night(str(d), str(tmp_path / "out"))
    assert m["schema"] == "tepna.night-edf/1"
    assert m["files"] == [
        {
            "source": f"{BASE}.txt",
            "edf": f"{BASE}.edf",
            "refused": None,
            "bad_byte_rows": 0,
            "no_device_stamp_rows": 0,
            "rate": 10,
            "rows": 35,
            "runs": 1,
            "records": 3,
            "dropped": {"absent-row": 0, "short-tail": 5},
            "overlap_ms": 0.0,
            "runs_sidecar": {},
            "runs_fault": None,
            "lossy": {},
        }
    ]
    assert (tmp_path / "out" / "NIGHT-EDF.json").read_text() == json.dumps(m, indent=2) + "\n"
    (tmp_path / "b").mkdir()
    d2 = night(tmp_path / "b", rows(3), meta=False)
    assert N.export_night(str(d2), str(tmp_path / "o2"))["files"][0]["refused"] == "rate-unknown"  # 3 stamps suffice


def test_main_help_errors_and_stream_filter(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as e:
        N.main(["--help"])
    assert e.value.code == 0
    out = capsys.readouterr().out
    for text in ("ECG, PPG and EEG streams as EDF+D", "never the night folder", "comma-separated"):
        assert text in out
    assert re.search(r"^ +night +the night folder$", out, re.M)
    with pytest.raises(SystemExit) as e:
        N.main([str(tmp_path)])
    assert e.value.code == 2
    capsys.readouterr()
    d = night(tmp_path, rows(30))
    assert N.main([str(tmp_path / "none"), "--out", str(tmp_path / "o")]) == 2
    for inside in (d, d / "sub"):
        assert N.main([str(d), "--out", str(inside)]) == 2
    assert not (d / "sub").exists()
    assert capsys.readouterr().err == (
        f"night_edf: no folder {tmp_path / 'none'}\n" + "night_edf: --out must not be inside the night folder\n" * 2
    )
    night(tmp_path, ["x"], base="Polar_H10_TEST0001_20260102220000_PPG", head="time;x")
    assert N.main([str(d), "--out", str(tmp_path / "o"), "--streams", "PPG"]) == 1  # board #23206 E4
    assert capsys.readouterr().out == (
        "Polar_H10_TEST0001_20260102220000_PPG.txt: REFUSED not-psl-layout\nnight_edf: 0 of 1 stream files exported\n"
    )


#: Each state of a sidecar that does not account for its 35 rows, as `night` arguments, and its name.
FAULTS = [
    ({"runs": None}, "absent"),
    ({"close": "# killed here"}, "no-close-line"),
    ({"close": "# runs=0 errors=3 examined=35 channels=1"}, "errors=3 examined=35 of 35"),
    ({"close": "# runs=0 errors=0 examined=9 channels=1"}, "errors=0 examined=9 of 35"),
]


@pytest.mark.parametrize("kw, fault", FAULTS)
def test_a_sidecar_that_does_not_account_for_its_stream_is_named_in_the_export(tmp_path, kw, fault):
    """Board #18997: each of these gave the bytes of an examined, clean stream."""
    d = night(tmp_path, rows(35), **kw)
    f = N.export_night(str(d), str(tmp_path / "out"))["files"][0]
    assert f["runs_fault"] == fault and f["refused"] is None
    assert f"runs-sidecar {fault}".encode("ascii") in (tmp_path / "out" / f["edf"]).read_bytes()


def test_an_examined_clean_stream_carries_no_sidecar_note(tmp_path):
    f = N.export_night(str(night(tmp_path, rows(35))), str(tmp_path / "out"))["files"][0]
    assert f["runs_fault"] is None
    assert b"runs-sidecar" not in (tmp_path / "out" / f["edf"]).read_bytes()


def test_a_last_row_with_no_line_end_is_an_absent_row(tmp_path):
    """A kill can cut the last row through its value: `-1` of `-1234` is a number, and no reading."""
    d = night(tmp_path, rows(5))
    p = d / f"{BASE}.txt"
    whole = p.read_text()
    assert whole.endswith("\n") and len(N.read_stream(str(p)).pos) == 5
    for cut in (whole[:-1], whole[:-2] + "-"):
        p.write_text(cut)
        st = N.read_stream(str(p))
        assert list(st.pos) == [0, 1, 2, 3] and st.rows == 5 and list(st.values[0]) == [0, 1, 2, 3]
    p.write_text(whole + "# a note with no line end")
    assert list(N.read_stream(str(p)).pos) == [0, 1, 2, 3, 4], "a cut comment takes no row with it"


def test_is_inside_reads_the_real_folder(tmp_path):
    n = tmp_path / "n"
    n.mkdir()
    (tmp_path / "link").symlink_to(n)
    inside = (n, n / "x", tmp_path / "link" / "x", tmp_path / "o" / ".." / "n")
    assert [N.is_inside(str(p), str(n)) for p in inside] == [True] * 4
    assert N.is_inside(str(n / "x"), str(tmp_path / "link"))
    assert [N.is_inside(str(p), str(n)) for p in (tmp_path, tmp_path / "n2", tmp_path / "o")] == [False] * 3


# ── board #23206 E2, E3 ───────────────────────────────────────────────────────────────────────────
def test_a_run_that_starts_inside_the_last_record_drops_its_first_records():
    """E2: the host clock steps back 0.9 s over a gap of 0.3 s. The second run starts 0.6 s before the
    first run ends, so its first record is dropped. The record after it starts 0.4 s after that end."""
    dev = [i * 500_000_000 for i in range(6)] + [3_300_000_000 + i * 500_000_000 for i in range(6)]
    st = mkstream(["v"], [[0] * 12], dev)
    for i in range(6, 12):
        st.host_ms[i] -= 900
    starts, onsets, dropped = N.plan_records(st, [(0, 6), (6, 12)], 2)
    assert starts == [0, 2, 4, 8, 10] and onsets[2:4] == [2000.0, 3400.0]
    assert dropped == {"short-tail": 0, "out-of-order": 2}


@pytest.mark.parametrize("late_ms, kept", [(749, False), (750, False), (751, True)])
def test_a_new_run_may_start_half_a_sample_before_the_last_record_ends(late_ms, kept):
    """At 2 samples a second half a sample is 250 ms: the last record ends at 3000 ms."""
    dev = [i * 500_000_000 for i in range(6)] + [(2_000 + late_ms) * 1_000_000 + i * 500_000_000 for i in range(6)]
    st = mkstream(["v"], [[0] * 12], dev)
    starts, _on, _d = N.plan_records(st, [(0, 6), (6, 12)], 2)
    assert (6 in starts) is kept


def test_overlap_is_measured_inside_a_run_only():
    assert N.overlap_ms([0.0, 990.0, 2000.0, 2500.0], {0, 3}) == 10.0
    assert N.overlap_ms([0.0, 1000.0, 2001.5], {0}) == 0.0
    assert N.overlap_ms([0.0, 500.0], {0, 1}) is None and N.overlap_ms([0.0], {0}) is None
    assert N.run_breaks([0, 10, 25, 35], [(0, 20), (25, 45)]) == {0, 2}
    assert N.overlap_ms([0.0, 1000.0], set()) == 0.0  # the first record has no record before it
    assert N.overlap_ms([0.0, 999.87655], {0}) == 0.123  # three decimals, a float


@pytest.mark.parametrize("step_ns, kept", [(350_000_000, [0, 2, 4]), (250_000, [0, 2, 4])])
def test_a_record_inside_a_run_stays_when_it_starts_later(step_ns, kept):
    """Mutants of #8794: inside one run the floor is the onset before it, not the end of that record.
    A record 700 ms after the one before it overlaps it by 300 ms and stays; so does one 0.5 ms after it."""
    dev = [i * step_ns for i in range(6)]
    st = mkstream(["v"], [[0] * 6], dev)
    starts, onsets, dropped = N.plan_records(st, [(0, 6)], 2)
    assert starts == kept and dropped == {"short-tail": 0}
    assert onsets == pytest.approx([2 * k * step_ns / 1e6 for k in range(3)])


def test_a_byte_that_is_not_utf8_makes_its_row_absent_and_counted(tmp_path):
    """E3: one byte 0xFF in a value and one in a stamp. Before the repair the export raised
    UnicodeDecodeError and wrote no manifest."""
    d = night(tmp_path, rows(80))
    p = d / f"{BASE}.txt"
    raw = p.read_bytes().split(b"\n")
    raw[3] = raw[3][:-1] + b"\xff"
    raw[51] = b"\xff" + raw[51][1:]
    p.write_bytes(b"\n".join(raw))
    m = N.export_night(str(d), str(tmp_path / "out"))
    (f,) = m["files"]
    assert f["bad_byte_rows"] == 2 and f["dropped"]["absent-row"] == 2 and f["edf"] == f"{BASE}.edf"
    assert json.loads((tmp_path / "out" / "NIGHT-EDF.json").read_text()) == m


def test_a_row_with_no_device_stamp_is_absent_and_has_its_own_count(tmp_path):
    """The recorder leaves the device column empty when a frame has no time. Such a row has samples and no
    place on the device axis. A short row and a cut last row are damage, and this count leaves them out."""
    lines = rows(80)
    for i, blank in ((3, ""), (4, "  "), (50, "")):
        host, _dev, value = lines[i].split(";")
        lines[i] = f"{host};{blank};{value}"
    lines[60] = f"{stamp(6000)};"
    d = night(tmp_path, lines)
    with open(d / f"{BASE}.txt", "a") as fh:
        fh.write(f"{stamp(8000)};;1")
    (f,) = N.export_night(str(d), str(tmp_path / "out"))["files"]
    assert f["no_device_stamp_rows"] == 3 and f["bad_byte_rows"] == 0
    assert f["dropped"]["absent-row"] == 5 and f["edf"] == f"{BASE}.edf"


def test_a_file_with_no_device_stamp_at_all_is_refused_with_its_count(tmp_path):
    lines = [f"{h};;{v}" for h, _d, v in (ln.split(";") for ln in rows(30))]
    (f,) = N.export_night(str(night(tmp_path, lines)), str(tmp_path / "out"))["files"]
    assert (f["refused"], f["no_device_stamp_rows"]) == ("no-device-clock", 30)
