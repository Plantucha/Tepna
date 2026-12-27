# tepna-capture — tests/test_night_xdf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""night_xdf — a night's device streams as one XDF file.

The files are read back with `load`, a reader written here from the XDF specification, which shares no
code with the writer. All data is synthetic.
"""

import json
import os
import re
import struct
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import night_edf as E  # noqa: E402
import night_xdf as N  # noqa: E402
import pytest  # noqa: E402
from tests.test_night_edf import BASE, FAULTS, HEAD, mkstream, night, rows, stamp  # noqa: E402

T0_S = (E.floating_ms(stamp(0)) or 0) / 1000
ACC = BASE.replace("ECG", "ACC")
XYZ = "Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]"


def load(path):
    """{stream id: {header, footer, t, v, offsets}} of an XDF file, and its chunk tags in file order."""
    b = path.read_bytes()
    assert b[:4] == b"XDF:"
    chunks, at = [], [4]
    for _ in range(len(b)):
        if at[0] == len(b):
            break
        width = b[at[0]]
        size = int.from_bytes(b[at[0] + 1 : at[0] + 1 + width], "little")
        body = b[at[0] + 1 + width : at[0] + 1 + width + size]
        assert len(body) == size
        chunks.append((int.from_bytes(body[:2], "little"), body[2:]))
        at[0] += 1 + width + size
    assert ET.fromstring(chunks[0][1]).findtext("version") == "1.0"
    out = {}
    for tag, c in chunks[1:]:
        sid, c = int.from_bytes(c[:4], "little"), c[4:]
        if tag == 2:
            out[sid] = {"header": ET.fromstring(c), "t": [], "v": [], "offsets": [], "footer": None, "raw": c}
        s = out[sid]
        if tag == 3:
            samples(s, c)
        elif tag == 4:
            s["offsets"].append(struct.unpack("<dd", c))
        elif tag == 6:
            s["footer"] = {e.tag: e.text for e in ET.fromstring(c)}
    return out, [t for t, _c in chunks]


def samples(s, c):
    n, p = int.from_bytes(c[1 : 1 + c[0]], "little"), 1 + c[0]
    fmt = s["header"].findtext("channel_format")
    chans = int(s["header"].findtext("channel_count"))
    for _ in range(n):
        assert c[p] == 8  # every sample carries its own stamp
        s["t"].append(struct.unpack_from("<d", c, p + 1)[0])
        p += 9
        if fmt == "string":
            size = int.from_bytes(c[p + 1 : p + 1 + c[p]], "little")
            p += 1 + c[p]
            s["v"].append(c[p : p + size].decode())
            p += size
        else:
            f = f"<{chans}" + {"int32": "i", "double64": "d"}[fmt]
            s["v"].append(struct.unpack_from(f, c, p))
            p += struct.calcsize(f)
    assert p == len(c)


def export(d, tmp_path, **kw):
    m = N.export_night(str(d), str(tmp_path / "out"), **kw)
    return m, load(tmp_path / "out" / m["xdf"])


def near(got, want):
    assert got == pytest.approx(want, abs=1e-6, rel=0)


# ── the whole file ────────────────────────────────────────────────────────────────────────────────
def test_two_streams_share_one_file_and_one_axis(tmp_path):
    night(tmp_path, rows(45, value=lambda i: 1000 - 37 * i, offset_ms=250))
    d = night(tmp_path, rows(35, offset_ms=750, value=lambda i: f"{i};{-i};7"), base=ACC, head=XYZ)
    m, (s, tags) = export(d, tmp_path)
    assert m == {
        "schema": "tepna.night-xdf/1",
        "night": "2026-01-02",
        "xdf": "2026-01-02.xdf",
        "files": [
            {
                "source": f"{ACC}.txt",
                "stream_id": 1,
                "refused": None,
                "no_device_stamp_rows": 0,
                "rate": 10,
                "rate_from": "recorded",
                "rows": 35,
                "runs": 1,
                "samples": 35,
                "dropped": {"absent-row": 0},
                "channel_format": "int32",
                "runs_sidecar": {},
                "runs_fault": None,
            },
            {
                "source": f"{BASE}.txt",
                "stream_id": 3,
                "refused": None,
                "no_device_stamp_rows": 0,
                "rate": 10,
                "rate_from": "recorded",
                "rows": 45,
                "runs": 1,
                "samples": 45,
                "dropped": {"absent-row": 0},
                "channel_format": "int32",
                "runs_sidecar": {},
                "runs_fault": None,
            },
        ],
    }
    assert (tmp_path / "out" / "NIGHT-XDF.json").read_text() == json.dumps(m, indent=2) + "\n"
    assert sorted(os.listdir(tmp_path / "out")) == ["2026-01-02.xdf", "NIGHT-XDF.json"]
    assert tags == [1] + [2, 3, 4, 4, 6] * 4 and sorted(s) == [1, 2, 3, 4]
    near(s[3]["t"], [T0_S + 0.25 + i / 10 for i in range(45)])  # the short tail stays
    near(s[1]["t"], [T0_S + 0.75 + i / 10 for i in range(35)])
    assert s[3]["v"] == [(1000 - 37 * i,) for i in range(45)]
    assert s[1]["v"] == [(i, -i, 7) for i in range(35)]


def test_headers_footers_and_offsets(tmp_path):
    d = night(tmp_path, rows(30))
    _m, (s, _tags) = export(d, tmp_path)
    sig, mk = s[1], s[2]
    assert (
        sig["raw"]
        == (
            '<?xml version="1.0"?><info><name>Polar_H10 ECG</name><type>ECG</type><channel_count>1</channel_count>'
            "<nominal_srate>10</nominal_srate><channel_format>int32</channel_format>"
            f"<source_id>{BASE}.txt</source_id><desc>"
            "<clock>floating local wall clock, seconds; host axis applied; load without de-jitter</clock>"
            "<channels><channel><label>ecg</label><unit>uV</unit></channel></channels></desc></info>"
        ).encode()
    )
    assert (
        mk["raw"]
        == (
            '<?xml version="1.0"?><info><name>Polar_H10 ECG markers</name><type>Markers</type>'
            "<channel_count>1</channel_count><nominal_srate>0</nominal_srate><channel_format>string</channel_format>"
            f"<source_id>{BASE}.txt#markers</source_id></info>"
        ).encode()
    )
    for x in (sig, mk):
        assert x["offsets"] == [(x["t"][0], 0.0), (x["t"][-1], 0.0)]
        assert x["footer"] == {
            "first_timestamp": repr(x["t"][0]),
            "last_timestamp": repr(x["t"][-1]),
            "sample_count": str(len(x["t"])),
        }
    assert mk["v"] == ["run-start samples=30"] and mk["t"] == [sig["t"][0]]


def test_the_entry_counts_the_rows_with_no_device_stamp(tmp_path):
    lines = rows(40)
    host, _dev, value = lines[35].split(";")
    lines[35] = f"{host};;{value}"
    m, _streams = export(night(tmp_path, lines), tmp_path)
    assert m["files"][0]["no_device_stamp_rows"] == 1 and m["files"][0]["dropped"]["absent-row"] == 1


def test_a_gap_stays_a_hole_and_each_run_is_marked(tmp_path):
    lines = rows(30) + rows(31, start_ms=60_000)
    lines[40] = lines[40].rsplit(";", 1)[0] + ";"  # one absent row splits run two: 10 + 20 rows, under 3 anchors
    d = night(tmp_path, lines + rows(30, start_ms=90_000))
    m, (s, _tags) = export(d, tmp_path)
    f = m["files"][0]
    assert f["dropped"] == {"absent-row": 1, "under-3-anchors": 30}
    assert (f["rows"], f["samples"], f["runs"]) == (91, 60, 2)
    near(s[1]["t"], [T0_S + i / 10 for i in range(30)] + [T0_S + 90 + i / 10 for i in range(30)])
    assert s[2]["v"] == ["run-start samples=30"] * 2
    near(s[2]["t"], [T0_S, T0_S + 90])


def test_runs_spans_travel_as_markers(tmp_path):
    runs = [
        "x;ecg [uV];7;12;3;300;1;stuck;varied/varied;none",
        "x;ecg [uV];7;-;4;400;1;stuck;varied/varied;none",
        "x;ecg [uV];7;3",
    ]
    d = night(tmp_path, rows(45), runs=runs)
    m, (s, _tags) = export(d, tmp_path)
    assert m["files"][0]["runs_sidecar"] == {"annotated": 1, "unplaced": 1, "unreadable": 1}
    assert s[2]["v"] == [
        "runs-unplaced n=1",
        "runs-unreadable n=1",
        "run-start samples=45",
        "stuck-run duration_s=0.3000",
    ]
    near(s[2]["t"], [T0_S, T0_S, T0_S, T0_S + 1.2])


def test_a_packet_counter_is_never_read_as_a_row_position(tmp_path):
    """A Muse RUNS row holds the packet counter in `first_index` and the lost frames in `n_samples`."""
    runs = [
        "x;musemotion;12;12;3;0.0;1;counter-gap;unavailable/unavailable;none",
        "x;musemotion;12;12;0;0.0;1; counter-repeat ;unavailable/unavailable;none",
    ]
    d = night(tmp_path, rows(45), runs=runs)
    m, (s, _tags) = export(d, tmp_path)
    assert m["files"][0]["runs_sidecar"] == {"counter-gap": 1, "counter-repeat": 1}
    assert s[2]["v"] == ["run-start samples=45"]


def test_markers_are_in_time_order(tmp_path):
    runs = ["x;ecg [uV];7;12;3;300;1;stuck;varied/varied;none"]
    d = night(tmp_path, rows(30) + rows(30, start_ms=60_000, dev0=5_000_000_000), runs=runs)
    _m, (s, _tags) = export(d, tmp_path)
    assert s[2]["v"] == ["run-start samples=30", "stuck-run duration_s=0.3000", "run-start samples=30"]
    near(s[2]["t"], [T0_S, T0_S + 1.2, T0_S + 60])


def test_a_row_that_the_seam_file_names_starts_a_new_run(tmp_path):
    """The stamps show no step at row 25, so only `<base>SEAMS.txt` can split the stream."""
    d = night(tmp_path, rows(60), seams=["x;25;overlap"])
    m, (s, _tags) = export(d, tmp_path)
    assert m["files"][0]["runs"] == 2
    assert s[2]["v"] == ["run-start samples=25", "run-start samples=35"]
    near(s[2]["t"], [T0_S, T0_S + 2.5])


def test_a_span_on_a_dropped_sample_starts_at_the_next_exported_one(tmp_path):
    """Row 30 is 50 ms before row 29, so it is dropped. The span moves to row 31's own stamp."""
    d = night(
        tmp_path,
        rows(30) + rows(30, start_ms=2_850, dev0=5_000_000_000),
        runs=["x;ecg [uV];7;30;5;500;1;stuck;varied/varied;none"],
    )
    m, (s, _tags) = export(d, tmp_path)
    assert m["files"][0]["dropped"] == {"absent-row": 0, "out-of-order": 1}
    (at,) = [t for t, v in zip(s[2]["t"], s[2]["v"]) if v.startswith("stuck-run")]
    near([at], [T0_S + 2.95])


def test_every_counter_row_is_counted_and_none_is_placed(tmp_path):
    row = "x;ecg [uV];7;12;3;300;1;counter-gap;varied/varied;none"
    d = night(tmp_path, rows(45), runs=[row, row])
    m, (s, _tags) = export(d, tmp_path)
    assert m["files"][0]["runs_sidecar"] == {"counter-gap": 2}
    assert not [v for v in s[2]["v"] if "-run duration" in v]


# ── placement ─────────────────────────────────────────────────────────────────────────────────────
def test_place_samples_counts_every_drop_and_keeps_an_equal_stamp():
    ms = 1_000_000
    dev = [0, 0, 500 * ms, 500 * ms, 1000 * ms, 1000 * ms] + [900 * ms, 1000 * ms, 1400 * ms] + [0] * 5
    st = mkstream(["v"], [[0] * 14], dev)
    idx, t, kept, dropped = N.place_samples(st, [(0, 6), (6, 9), (9, 12), (12, 14)], 1)
    assert list(idx) == [0, 1, 2, 3, 4, 5, 7, 8]
    assert list(t) == [0, 0, 500, 500, 1000, 1000, 1000, 1400]
    assert kept == [(0, 6), (6, 2)] and dropped == {"out-of-order": 1, "under-3-anchors": 5}


def test_a_run_wholly_before_the_last_sample_is_not_marked():
    st = mkstream(["v"], [[0] * 7], [10**9 * k for k in (10, 11, 12, 1, 2, 3, 4)])
    idx, _t, kept, dropped = N.place_samples(st, [(0, 3), (3, 7)], 1)
    assert list(idx) == [0, 1, 2] and kept == [(0, 3)] and dropped == {"out-of-order": 4}


def test_each_sample_reads_the_axis_at_its_own_device_time():
    """A sample between two anchors gets the value on the line between them, not its record's value."""
    dev = [float(i) for i in range(6)]
    offs = [0.0, 0.0, 10.0, 10.0, 30.0, 30.0]
    assert E.axis_offsets(dev, offs, block=2, width=1, at=[0.0, 1.0, 1.5, 5.0]) == [0.0, 2.5, 5.0, 30.0]
    st = mkstream(["v"], [[0] * 360], [i * 500_000_000 for i in range(360)], [i * 500 + i // 120 for i in range(360)])
    _idx, t, _kept, _d = N.place_samples(st, [(0, 360)], 2)
    assert t[0] == 1.0 and t[1] - t[0] == 500.0  # the median of offsets 0, 1, 2 is flat at 1


# ── values and formats ────────────────────────────────────────────────────────────────────────────
def test_decimal_channels_are_doubles_and_nan_is_absent(tmp_path):
    head = "Phone timestamp;sensor timestamp [ns];X [dps];temp"
    lines = rows(40, value=lambda i: f"{i * 0.061};{i}")
    lines[39] = lines[39].rsplit(";", 2)[0] + ";nan;39"
    d = night(tmp_path, lines, base=BASE.replace("ECG", "GYRO"), head=head)
    m, (s, _tags) = export(d, tmp_path)
    f = m["files"][0]
    assert f["channel_format"] == "double64" and f["samples"] == 39 and f["dropped"] == {"absent-row": 1}
    assert s[1]["v"] == [(float(str(i * 0.061)), float(i)) for i in range(39)]
    chans = [(c.findtext("label"), c.findtext("unit")) for c in s[1]["header"].iter("channel")]
    assert chans == [("X", "dps"), ("temp", "")] and s[1]["header"].findtext("type") == "Gyroscope"


def test_int32_bounds():
    assert N.is_int32([-(2.0**31), 2.0**31 - 1]) and N.is_int32([0.0])
    assert not N.is_int32([2.0**31]) and not N.is_int32([-(2.0**31) - 1]) and not N.is_int32([1.0, 0.5])
    for bad in ("inf", "nan", "", "x"):
        with pytest.raises(ValueError):
            N.finite(bad)
    assert N.finite("-0.5") == -0.5


def test_a_muse_stream_uses_the_declared_rate_and_keeps_its_frames(tmp_path):
    base = "Muse_S-Athena_TEST0001_20260102220000_MOTION"
    # three rows a stamp, 18 stamps a second
    lines = [f"{stamp(i // 3 * 1000 // 18)};{i // 3 * 1_000_000_000 // 18};{i}" for i in range(270)]
    d = night(tmp_path, lines, base=base, head=HEAD.replace("ecg [uV]", "motion 1 [raw]"), meta=False)
    m, (s, _tags) = export(d, tmp_path)
    f = m["files"][0]
    assert (f["rate"], f["rate_from"], f["samples"], f["runs"]) == (52, "declared", 270, 1)
    assert s[1]["t"][0] == s[1]["t"][2] < s[1]["t"][3] and s[1]["header"].findtext("type") == "IMU"


def test_a_long_stream_is_split_into_chunks(tmp_path):
    n = N.CHUNK_ROWS + 5
    d = night(tmp_path, rows(n))
    _m, (s, tags) = export(d, tmp_path)
    assert tags[:8] == [1, 2, 3, 3, 4, 4, 6, 2]
    assert [v for (v,) in s[1]["v"]] == list(range(n)) and s[1]["footer"]["sample_count"] == str(n)


# ── refusals and the command line ─────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "kw, reason",
    [
        ({"head": "time;ecg"}, "not-psl-layout"),
        ({"head": "", "lines": []}, "empty"),
        ({"lines": [f"{stamp(i * 100)};0;5" for i in range(40)]}, "no-device-clock"),
        ({"meta": False}, "rate-unknown"),
        ({"lines": rows(15)}, "no-run-with-3-anchors"),
    ],
)
def test_a_refusal_writes_no_stream_and_no_file(tmp_path, kw, reason):
    kw = dict(kw)
    d = night(tmp_path, kw.pop("lines", rows(30)), **kw)
    m = N.export_night(str(d), str(tmp_path / "out"))
    assert m["xdf"] is None and [f["refused"] for f in m["files"]] == [reason]
    assert m["files"][0]["stream_id"] is None and os.listdir(tmp_path / "out") == ["NIGHT-XDF.json"]


def test_three_stamps_are_enough_and_a_refused_stream_leaves_the_others(tmp_path):
    night(tmp_path, ["x"], base=ACC, head="time;x")
    d = night(tmp_path, rows(3, rate=1), rate=1)
    m, (s, _tags) = export(d, tmp_path)
    assert [f["refused"] for f in m["files"]] == ["not-psl-layout", None] and sorted(s) == [3, 4]


def test_main(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as e:
        N.main(["--help"])
    assert e.value.code == 0
    out = capsys.readouterr().out
    for text in ("device streams as one XDF file", "never the night folder", "comma-separated"):
        assert text in out
    assert re.search(r"^ +night +the night folder$", out, re.M)
    with pytest.raises(SystemExit) as e:
        N.main([str(tmp_path)])
    assert e.value.code == 2
    capsys.readouterr()
    d = night(tmp_path, rows(30))
    night(tmp_path, ["x"], base=ACC, head="time;x")
    o = str(tmp_path / "o")
    assert N.main([str(tmp_path / "none"), "--out", o]) == 2
    for inside in (d, d / "sub"):
        assert N.main([str(d), "--out", str(inside)]) == 2
    assert not (d / "sub").exists()
    assert capsys.readouterr().err == (
        f"night_xdf: no folder {tmp_path / 'none'}\n" + "night_xdf: --out must not be inside the night folder\n" * 2
    )
    assert N.main([str(d) + "/", "--out", o]) == 0
    assert capsys.readouterr().out == (
        f"{ACC}.txt: REFUSED not-psl-layout\n{BASE}.txt: 30 samples\nnight_xdf: 2026-01-02.xdf\n"
    )
    assert N.main([str(d), "--out", o, "--streams", "ACC"]) == 1
    assert capsys.readouterr().out == f"{ACC}.txt: REFUSED not-psl-layout\nnight_xdf: no stream exported\n"


@pytest.mark.parametrize("kw, fault", FAULTS)
def test_a_sidecar_that_does_not_account_for_its_stream_is_a_marker(tmp_path, kw, fault):
    m, (s, _tags) = export(night(tmp_path, rows(35), **kw), tmp_path)
    assert m["files"][0]["runs_fault"] == fault
    assert s[2]["v"] == [f"runs-sidecar {fault}", "run-start samples=35"]
    near(s[2]["t"], [T0_S, T0_S])
