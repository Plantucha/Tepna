# tepna-capture — tests/test_night_edf_eeg.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""night_edf — the EEG of a Muse raw-packet file as EDF+D.

Each packet is built here from the layout in MUSE-ATHENA-PROTOCOL (header, record head, 14-bit fields).
The invariants with their own tests: raw counts travel one-to-one and carry no unit, a lost record and a
silence end a run, and the packet header gives the device time. All data is synthetic."""

import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import cpap_edf  # noqa: E402
import muse_athena as muse  # noqa: E402
import night_edf as N  # noqa: E402
from tests.test_night_edf import stamp, tals  # noqa: E402

BASE = "Muse_Athena_TEST0001_20260102220000_RAW"
HEAD = "Phone timestamp;sensor timestamp [ns];counter;bytes;hex"
CLOSE = "# final rule=counter-gap examined=%d rows=0 unexamined=1 errors=0\n"
REC_NS = 7_812_500  # one EEG record: 2 samples at 256 Hz
DEV0 = 6_333_000_000 * muse.WRAP_NS  # ns since 1970, at the start of a fold


def value(record, field):
    """The 14-bit count in one field of one record: distinct over the fields, in range."""
    return (record * 16 + field) % 16384


def eeg_record(i, dev_ns, index=None):
    folds, rest = divmod(dev_ns, muse.WRAP_NS)
    bits = sum(value(i, j) << (14 * j) for j in range(16))
    head = bytes([muse.TAG_EEG, (i if index is None else index) % 256]) + (rest // 100).to_bytes(3, "little")
    return folds, head + bits.to_bytes(28, "little")


def packet(counter, folds, *records):
    body = bytes([counter % 256, 0]) + folds.to_bytes(5, "little") + b"\x5a" + b"".join(records)
    return bytes([len(body) + 1]) + body


def row(pkt, ms):
    return f"{stamp(ms)};;{pkt[1]};{len(pkt)};{pkt.hex()}"


def recording(records, offset_ms=0, hole=lambda i: 0):
    """One row for each record number, on time, with `hole(i)` ns of extra device time before it."""
    out, extra = [], 0
    for i in records:
        extra += hole(i)
        t = i * REC_NS + extra
        out.append(row(packet(i, *eeg_record(i, DEV0 + t)), t / 1e6 + offset_ms))
    return out


def raw_file(tmp_path, lines, head=HEAD, **side):
    d = tmp_path / "2026-01-02"
    d.mkdir(exist_ok=True)
    (d / f"{BASE}.txt").write_text("\n".join([head] + lines) + "\n" if head else "")
    for k, text in side.items():
        (d / f"{BASE}{k}.txt").write_text(text)
    return d


def read(tmp_path, lines, seams=frozenset()):
    return N.read_muse_eeg(str(raw_file(tmp_path, lines) / f"{BASE}.txt"), set(seams))


def test_the_export_carries_the_raw_counts_one_to_one(tmp_path):
    d = raw_file(tmp_path, recording(range(400), offset_ms=250), RUNS=CLOSE % 399)
    out = tmp_path / "out"
    (f,) = N.export_night(str(d), str(out))["files"]
    assert f == {
        "source": f"{BASE}.txt",
        "edf": "Muse_Athena_TEST0001_20260102220000_EEG.edf",
        "refused": None,
        "bad_byte_rows": 0,
        "packets": {"rows": 400},
        "unit": "raw counts, the unit is not measured",
        "rate": 256,
        "rows": 800,
        "runs": 1,
        "records": 3,
        "dropped": {"absent-row": 0, "short-tail": 32},
        "runs_sidecar": {},
        "runs_fault": None,
        "overlap_ms": 0.0,
        "lossy": {},
    }
    edf = cpap_edf.read_edf((out / f["edf"]).read_bytes())
    assert [s.label.strip() for s in edf.signals[:-1]] == [
        "EEG L ear",
        "EEG L forehead",
        "EEG R forehead",
        "EEG R ear",
        "EEG ch 4",
        "EEG ch 5",
        "EEG ch 6",
        "EEG ch 7",
    ]
    for c, sig in enumerate(edf.signals[:-1]):
        assert (sig.dim.strip(), sig.spr) == ("", 256)
        want = [value(i, s * 8 + c) for i in range(384) for s in (0, 1)]
        assert [v + 32768 + int(sig.pmin) for v in sig.samples] == want
    assert edf.recording_id.strip() == "Startdate 02-JAN-2026 X X Muse_Athena"
    t = tals(edf)
    # the first sample is one period before the record tick, and the host stamp belongs to the tick
    assert t[0] == [b"+0.2500\x14\x14", b"+0.2500\x14raw counts, the unit is not measured\x14"]
    assert t[2] == [b"+2.2500\x14\x14"]


@pytest.mark.parametrize(
    "side, fault",
    [
        ({}, "absent"),
        ({"RUNS": "# stream=muse\n"}, "no-close-line"),
        ({"RUNS": CLOSE % 9}, "errors=0 examined=10 of 400"),
    ],
)
def test_a_sidecar_that_does_not_account_for_the_packets_is_named(tmp_path, side, fault):
    d = raw_file(tmp_path, recording(range(400)), **side)
    (f,) = N.export_night(str(d), str(tmp_path / "o"))["files"]
    assert f["runs_fault"] == fault
    first = tals(cpap_edf.read_edf((tmp_path / "o" / f["edf"]).read_bytes()))[0]
    assert [x.split(b"\x14")[1].decode() for x in first[1:]] == [N.RAW_COUNTS, f"runs-sidecar {fault}"]


def test_the_device_time_is_the_header_time_and_the_tick_is_the_last_sample(tmp_path):
    st, tally, breaks = read(tmp_path, recording([0, 1]))
    assert [d - DEV0 for d in st.dev_ns] == [-3_906_250, 0, 3_906_250, 7_812_500]
    assert list(st.pos) == [0, 1, 2, 3] and st.rows == 4 and tally == {"rows": 2} and breaks == set()
    assert st.host_ms[0] == st.host_ms[1] == N.floating_ms(stamp(0))
    assert st.values[0].typecode == "h"


def test_a_tick_below_the_fold_reads_as_a_small_negative_time(tmp_path):
    _f, rec = eeg_record(0, 0)
    early = rec[:2] + (0x1000000 - 5).to_bytes(3, "little") + rec[5:]
    st, _t, _b = read(tmp_path, [row(packet(0, 10, early), 0)])
    assert st.dev_ns[1] == 10 * muse.WRAP_NS - 500


def test_a_lost_record_is_counted_in_samples_and_ends_the_run(tmp_path):
    st, tally, _b = read(tmp_path, recording([0, 1, 4, 5]))
    assert list(st.pos) == [0, 1, 2, 3, 8, 9, 10, 11] and st.rows == 12
    assert tally == {"rows": 4}
    assert N.split_runs(st.pos, st.dev_ns, 256, set()) == [(0, 4), (4, 8)]


def test_a_loss_at_the_limit_of_the_index_is_a_time_gap_and_not_a_count(tmp_path):
    # the tick is cut to 100 ns, so 256 records read as just under 2 s: 255 lost, the most the index can say
    st, tally, _b = read(tmp_path, recording([0, 256]))
    assert st.rows == 4 + 255 * 2 and tally == {"rows": 2}
    st, tally, breaks = read(tmp_path, recording([0, 256], hole=lambda i: REC_NS if i else 0))
    assert st.rows == 4 and tally == {"rows": 2, "device-time-gap": 1} and breaks == {2}
    # 256 records by the clock and 5 by the index: inside the range of the index, so the index is wrong
    lines = [row(packet(i, *eeg_record(i, DEV0 + i * 256 * REC_NS, index=k)), i * 2000) for i, k in enumerate([0, 5])]
    st, tally, breaks = read(tmp_path, lines)
    assert st.rows == 4 and tally == {"rows": 2, "index-time-mismatch": 1} and breaks == {2}
    back = recording([0, 1], hole=lambda i: -10 * REC_NS if i else 0)
    st, tally, _b = read(tmp_path, back)
    assert st.rows == 4 and tally == {"rows": 2, "device-time-gap": 1}
    assert N.split_runs(st.pos, st.dev_ns, 256, set()) == [(0, 2), (2, 4)]


@pytest.mark.parametrize(
    "index",
    [
        [100, 101, 0, 1],  # the index starts again: 154 records by the index, none by the clock
        [100, 101, 101, 102],  # one index two times, at two times: 255 by the index
        [100, 101, 103, 104],  # one record by the index, none by the clock
    ],
)
def test_an_index_that_the_clock_denies_ends_the_run_and_claims_no_loss(tmp_path, index):
    lines = [row(packet(i, *eeg_record(i, DEV0 + i * REC_NS, index=k)), i * REC_NS / 1e6) for i, k in enumerate(index)]
    st, tally, breaks = read(tmp_path, lines)
    assert st.rows == len(st.pos) == 8 and tally == {"rows": 4, "index-time-mismatch": 1}
    assert breaks == {4} and N.split_runs(st.pos, st.dev_ns, 256, breaks) == [(0, 4), (4, 8)]


def test_each_time_step_without_an_account_is_counted(tmp_path):
    # record 1 has the time of record 0, then two silences of 3 s
    hole = {1: -REC_NS, 2: 3 * 10**9, 3: 3 * 10**9}
    st, tally, breaks = read(tmp_path, recording(range(4), hole=lambda i: hole.get(i, 0)))
    assert st.rows == 8 and tally == {"rows": 4, "device-time-gap": 3} and breaks == {2, 4, 6}


def test_a_record_that_is_not_read_does_not_hide_the_next_one(tmp_path):
    motion = bytes([muse.TAG_MOTION, 0, 0, 0, 0]) + bytes(36)
    (folds, a), (_f, b), (_g, c) = (eeg_record(i, DEV0 + 10 * REC_NS + i * REC_NS) for i in range(3))
    st, tally, breaks = read(tmp_path, [row(packet(0, folds, motion, a, a, a, b), 0), row(packet(1, folds, c), 8)])
    assert list(st.pos) == list(range(6)) and tally == {"rows": 2, "repeated": 2} and breaks == set()
    st, tally, _b = read(tmp_path, [row(packet(0, 0, a, b), 0)])
    assert st.rows == 0 and tally == {"rows": 1, "no-device-time": 2}


def test_a_time_step_that_the_index_denies_claims_no_loss(tmp_path):
    lines = recording([0, 1, 2, 3], hole=lambda i: 2 * REC_NS if i == 2 else 0)
    st, tally, breaks = read(tmp_path, lines)
    assert st.rows == 8 and tally == {"rows": 4, "index-time-mismatch": 1} and breaks == {4}


def test_a_silence_keeps_its_length_in_the_onsets(tmp_path):
    # 30 s of silence is 111.76 folds: a tick that unwraps by itself would lose a part of it
    lines = recording(range(800), hole=lambda i: 30 * 10**9 if i == 400 else 0)
    d = raw_file(tmp_path, lines)
    (f,) = N.export_night(str(d), str(tmp_path / "o"), ("EEG",))["files"]
    assert (f["runs"], f["records"], f["packets"]) == (2, 6, {"device-time-gap": 1, "rows": 800})
    edf = cpap_edf.read_edf((tmp_path / "o" / f["edf"]).read_bytes())
    onsets = [float(r[0].split(b"\x14")[0]) for r in tals(edf)]
    assert [round(o - onsets[0], 3) for o in onsets] == [0.0, 1.0, 2.0, 33.125, 34.125, 35.125]


def test_a_repeated_record_is_read_once(tmp_path):
    lines = recording([0, 1, 2])
    st, tally, _b = read(tmp_path, [lines[0], lines[1], lines[1], lines[2]])
    assert list(st.pos) == [0, 1, 2, 3, 4, 5] and tally == {"rows": 4, "repeated": 1}


def test_a_seam_row_breaks_the_run_at_the_next_sample(tmp_path):
    lines = recording(range(6))
    motion = bytes([muse.TAG_MOTION, 0, 0, 0, 0]) + bytes(36)
    lines.insert(3, row(packet(9, 1, motion), 20))
    lines.insert(1, "# a comment is not a row")
    st, tally, breaks = read(tmp_path, lines, seams={3})  # the seam sits on the packet without EEG
    assert breaks == {6} and tally == {"rows": 7} and st.rows == 12
    assert N.split_runs(st.pos, st.dev_ns, 256, breaks) == [(0, 6), (6, 12)]
    seam_side = "phone_ts;idx;device_step_ms\nx;200;9\n"
    d = raw_file(tmp_path, recording(range(800)), SEAMS=seam_side)
    (f,) = N.export_night(str(d), str(tmp_path / "o"))["files"]
    assert (f["runs"], f["records"], f["dropped"]["under-3-anchors"]) == (2, 4, 400)


def test_a_refused_row_is_named_and_the_index_shows_its_loss(tmp_path):
    lines = recording(range(7))
    good = lines[0].split(";")
    lines[1] = ";".join(good[:4])
    lines[2] = lines[2][:-2] + "zz"
    lines[3] = "not a time" + lines[3][23:]
    lines[4] = lines[4][:-2]
    lines[5] = ";".join(good[:4] + [bytes([10] + [0] * 8 + [0xFF]).hex()])
    st, tally, _b = read(tmp_path, lines)
    assert tally == {"rows": 7, "refused-row": 3, "refused-length-byte": 1, "refused-unknown-tag": 1}
    assert list(st.pos) == [0, 1, 12, 13]


@pytest.mark.parametrize("folds, kept", [(0, 0), (1, 2), (2**34 - 1, 2), (2**34, 0)])
def test_a_header_without_a_usable_time_gives_no_sample(tmp_path, folds, kept):
    st, tally, _b = read(tmp_path, [row(packet(0, folds, eeg_record(0, 0)[1]), 0)])
    assert len(st.pos) == st.rows == kept
    assert tally == ({"rows": 1} if kept else {"rows": 1, "no-device-time": 1})


def test_the_packet_counter_sidecar_is_counted_and_not_placed(tmp_path):
    hdr = "Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule;bracket;contact"
    side = f"# stream=muse\n{hdr}\nx;muse;209;211;1;0.6;1;counter-gap;u/u;none\n"
    d = raw_file(tmp_path, recording(range(400)), RUNS=side)
    (f,) = N.export_night(str(d), str(tmp_path / "o"))["files"]
    assert f["runs_sidecar"] == {"counter-gap": 1}


@pytest.mark.parametrize(
    "kw, reason, packets",
    [
        ({"lines": [], "head": ""}, "empty", None),
        ({"lines": [], "head": HEAD.replace("hex", "raw")}, "not-muse-raw", None),
        ({"lines": []}, "no-eeg-record", {"rows": 0}),
        ({"lines": recording(range(200))}, "no-whole-record", {"rows": 200}),
    ],
)
def test_a_file_without_an_export_names_its_reason(tmp_path, kw, reason, packets):
    d = raw_file(tmp_path, **kw)
    (f,) = N.export_night(str(d), str(tmp_path / "o"))["files"]
    assert (f["edf"], f["refused"], f.get("packets")) == (None, reason, packets)
    assert os.listdir(tmp_path / "o") == ["NIGHT-EDF.json"]
    assert json.loads((tmp_path / "o" / "NIGHT-EDF.json").read_text())["files"] == [f]


def test_the_stream_filter_names_the_signal(tmp_path):
    d = raw_file(tmp_path, recording(range(400)))
    assert N.export_night(str(d), str(tmp_path / "o"), ("ECG", "PPG"))["files"] == []
    assert len(N.export_night(str(d), str(tmp_path / "o"), ("EEG",))["files"]) == 1


def test_the_reader_declares_utf8(tmp_path, monkeypatch):
    import builtins

    seen = []

    def spy(path, *a, **kw):
        seen.append(kw.get("encoding"))
        return builtins.open(path, *a, **kw)

    monkeypatch.setattr(N, "open", spy, raising=False)
    read(tmp_path, recording([0]))
    assert seen == ["utf-8"]


def test_a_last_packet_with_no_line_end_is_refused(tmp_path):
    p = raw_file(tmp_path, recording(range(4))) / f"{BASE}.txt"
    whole, tally, _breaks = N.read_muse_eeg(str(p), set())
    p.write_text(p.read_text()[:-1])
    cut, tally_cut, _breaks = N.read_muse_eeg(str(p), set())
    assert (tally["rows"], tally["refused-row"]) == (4, 0) and (tally_cut["rows"], tally_cut["refused-row"]) == (4, 1)
    assert 0 < len(cut.pos) < len(whole.pos)


def test_a_raw_row_with_a_byte_that_is_not_utf8_is_refused_and_counted(tmp_path):
    """Board #23206 E3: a byte 0xFF in the hex of one packet. The row is refused, the count names it,
    and the rest of the file is read."""
    d = raw_file(tmp_path, recording(range(10)))
    p = d / f"{BASE}.txt"
    raw = p.read_bytes().split(b"\n")
    raw[4] = raw[4][:-2] + b"\xff\xff"
    p.write_bytes(b"\n".join(raw))
    st, tally, _breaks = N.read_muse_eeg(str(p), set())
    assert st.bad_bytes == 1 and tally["refused-row"] == 1 and tally["rows"] == 10
    assert len(st.pos) == 9 * muse.EEG_SAMPLES
