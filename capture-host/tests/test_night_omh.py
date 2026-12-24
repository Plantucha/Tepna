# tepna-capture — tests/test_night_omh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""night_omh — a night's readings as Open mHealth data series. All data is synthetic."""

import datetime as dt
import json
import os
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import night_omh as N  # noqa: E402
import pytest  # noqa: E402
import writers  # noqa: E402

RING = "Wellue_O2Ring-S_TEST0001_20260102220000_SPO2"
RRF = "Polar_H10_TEST0001_20260102220000_RR"
AT = "2026-01-02T22:00:%s-05:00"


def night(tmp_path, spo2=(), rr=(), offsets=("-18000",)):
    d = tmp_path / "2026-01-02"
    d.mkdir()
    if spo2:
        (d / f"{RING}.csv").write_text("\n".join([N.SPO2_HEAD, *spo2]) + "\n")
    if rr:
        (d / f"{RRF}.txt").write_text("\n".join([N.RR_HEAD, *rr]) + "\n")
    starts = [f"2026-01-02T21:00:00.000;1;abc;0;hci0;{o};" for o in offsets]
    (d / "STARTS.csv").write_text(writers._STARTS_HEADER + "".join(s + "\n" for s in starts))
    return d


def run(d, tmp_path, *args):
    out = tmp_path / "out"
    code = N.main([str(d), "--out", str(out), *args])
    docs = {p.name: json.loads(p.read_text()) for p in sorted(out.glob("*.json"))} if out.exists() else {}
    return code, docs


def test_a_ring_file_gives_saturation_and_pulse_series(tmp_path, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0", "22:00:01 02/01/2026,96,59,3"])
    code, docs = run(d, tmp_path)
    assert code == 0
    sat, pulse = docs[f"{RING}_oxygen-saturation.json"], docs[f"{RING}_heart-rate.json"]
    assert sat["body"] == [
        {
            "oxygen_saturation": {"value": v, "unit": "%"},
            "system": "peripheral capillary",
            "measurement_method": "pulse oximetry",
            "effective_time_frame": {"date_time": AT % t},
        }
        for v, t in ((97, "00.000"), (96, "01.000"))
    ]
    assert pulse["body"][1] == {
        "heart_rate": {"value": 59, "unit": "beats/min"},
        "effective_time_frame": {"date_time": AT % "01.000"},
    }
    head = sat["header"]
    assert head["schema_id"] == {"namespace": "omh", "name": "oxygen-saturation", "version": "3.0"}
    assert pulse["header"]["schema_id"] == {"namespace": "omh", "name": "heart-rate", "version": "3.0"}
    assert head["source_creation_date_time"] == AT % "00.000" and head["modality"] == "sensed"
    assert uuid.UUID(head["uuid"]).version == 5 and head["uuid"] != pulse["header"]["uuid"]
    assert set(head) == {"uuid", "schema_id", "source_creation_date_time", "modality"}
    assert capsys.readouterr().out.splitlines() == [
        f"{RING}.csv: oxygen-saturation 2, heart-rate 2",
        "night_omh: 2 series",
    ]
    m = docs["NIGHT-OMH.json"]
    assert (m["schema"], m["night"]) == ("tepna.night-omh/1", "2026-01-02")
    assert (m["utc_offset_min"], m["utc_offset_from"]) == (-300, "recorded")


def test_a_blank_or_unreadable_cell_gives_no_measure_and_is_counted(tmp_path):
    lines = [
        "22:00:00 02/01/2026,97,,0",  # no pulse: the saturation stays
        "# a comment is no row",
        "22:00:01 02/01/2026,,58,0",
        "22:00:01 02/01/2026,,1,0",  # 1 is the least reading
        "22:00:02 02/01/2026,0,0,0",
        "22:00:03 02/01/2026,100,300,0",
        "22:00:04 02/01/2026,101,301,0",
        "22:00:05 31/02/2026,97,58,0",  # no such day
        "bad,97,58,0",
        "22:00:06 02/01/2026,97,58",  # torn
        "22:00:07 02/01/2026,None,-5,0",
    ]
    _code, docs = run(night(tmp_path, lines), tmp_path)
    f = docs["NIGHT-OMH.json"]["files"][0]
    assert f["rows"] == 10 and f["refused"] is None
    assert f["series"] == [
        {
            "schema": "oxygen-saturation",
            "file": f"{RING}_oxygen-saturation.json",
            "measures": 2,
            "absent": 2,
            "unreadable": 6,
        },
        {"schema": "heart-rate", "file": f"{RING}_heart-rate.json", "measures": 3, "absent": 1, "unreadable": 6},
    ]
    assert [b["oxygen_saturation"]["value"] for b in docs[f"{RING}_oxygen-saturation.json"]["body"]] == [97, 100]
    assert [b["heart_rate"]["value"] for b in docs[f"{RING}_heart-rate.json"]["body"]] == [58, 1, 300]


def test_a_measure_with_no_reading_writes_no_file(tmp_path):
    code, docs = run(night(tmp_path, ["22:00:00 02/01/2026,97,,0"]), tmp_path)
    f = docs["NIGHT-OMH.json"]["files"][0]
    assert code == 0 and f["refused"] is None
    assert f["series"][1] == {"schema": "heart-rate", "file": None, "measures": 0, "absent": 1}
    assert sorted(docs) == ["NIGHT-OMH.json", f"{RING}_oxygen-saturation.json"]


def test_the_intervals_of_one_notification_end_back_to_back_at_its_stamp(tmp_path):
    rr = [
        "2026-01-02T22:00:01.000;800",
        "2026-01-02T22:00:01.000;900",
        "2026-01-02T22:00:03.500;1000",
        "2026-01-02T22:00:03.500;1100",
        "2026-01-02T22:00:03.500;950",
    ]
    _code, docs = run(night(tmp_path, rr=rr), tmp_path)
    s = docs[f"{RRF}_rr-interval.json"]
    assert s["header"]["schema_id"] == {"namespace": "omh", "name": "rr-interval", "version": "2.0"}
    assert [b["rr_interval"] for b in s["body"]] == [{"value": v, "unit": "ms"} for v in (800, 900, 1000, 1100, 950)]
    spans = [b["effective_time_frame"]["time_interval"] for b in s["body"]]
    assert [x["end_date_time"] for x in spans] == [AT % t for t in ("00.100", "01.000", "01.450", "02.550", "03.500")]
    assert [x["duration"] for x in spans] == [b["rr_interval"] for b in s["body"]]


def test_one_notification_alone_still_ends_at_its_stamp():
    """The walk back stops at the first interval, and does not go round to the last."""
    assert N.interval_ends([(5000, 800)]) == [5000]
    assert N.interval_ends([(5000, 800), (5000, 900)]) == [4100, 5000]


@pytest.mark.parametrize(
    "cells,ends,counts",
    [
        (("800", "", "810"), ["01.000"], {"absent": 1, "unplaced": 1}),
        (("800", "900", "x", "810"), ["01.000"], {"unreadable": 1, "unplaced": 2}),
        (("", "800", "810"), ["00.190", "01.000"], {"absent": 1}),
        (("800", "810", ""), [], {"absent": 1, "unplaced": 2}),
    ],
)
def test_an_interval_before_a_lost_one_has_no_known_end(tmp_path, cells, ends, counts):
    """The length of the lost interval is unknown. The next notification keeps its own stamp."""
    rr = [f"2026-01-02T22:00:01.000;{c}" for c in cells] + ["2026-01-02T22:00:02.000;850"]
    _code, docs = run(night(tmp_path, rr=rr), tmp_path)
    spans = [b["effective_time_frame"]["time_interval"] for b in docs[f"{RRF}_rr-interval.json"]["body"]]
    assert [x["end_date_time"] for x in spans] == [AT % e for e in (*ends, "02.000")]
    f = docs["NIGHT-OMH.json"]["files"][0]
    assert f["rows"] == len(rr) == len(spans) + sum(counts.values())
    assert f["series"] == [
        {"schema": "rr-interval", "file": f"{RRF}_rr-interval.json", "measures": len(spans), **counts}
    ]


def test_a_lost_row_with_no_stamp_can_belong_to_the_notification_before_it():
    assert N.interval_ends([(1000, 700), (5000, 800), (None, None), (9000, 900)]) == [1000, None, None, 9000]


def test_two_ring_rows_of_one_second_both_keep_their_stamp(tmp_path):
    """Only an R-R interval has a length that moves the row before it."""
    _code, docs = run(night(tmp_path, ["22:00:01 02/01/2026,97,58,0", "22:00:01 02/01/2026,96,59,0"]), tmp_path)
    for schema in ("oxygen-saturation", "heart-rate"):
        body = docs[f"{RING}_{schema}.json"]["body"]
        assert [b["effective_time_frame"]["date_time"] for b in body] == [AT % "01.000"] * 2


def test_a_byte_that_is_no_text_spoils_one_row_and_no_other_file(tmp_path):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    rows = b"\n2026-01-02T22:00:01.000;900\n2026-01-02T22:00:02.000;8\xff\xfe\n2026-01-02T22:00:03.000;950\n"
    (d / f"{RRF}.txt").write_bytes(N.RR_HEAD.encode() + rows)
    code, docs = run(d, tmp_path)
    assert code == 0 and len(docs) == 4
    assert [b["rr_interval"]["value"] for b in docs[f"{RRF}_rr-interval.json"]["body"]] == [900, 950]
    assert docs["NIGHT-OMH.json"]["files"][0]["series"][0]["unreadable"] == 1


def test_only_the_ring_and_the_h10_intervals_are_read(tmp_path):
    d = night(tmp_path, rr=["2026-01-02T22:00:01.000;900"])
    for name in ("Polar_H10_T_1_HR.txt", "Polar_VeritySense_T_1_RR.txt", "Polar_VeritySense_T_1_PPI.txt"):
        (d / name).write_text(N.RR_HEAD + "\n2026-01-02T22:00:01.000;900\n")
    _code, docs = run(d, tmp_path)
    assert [f["source"] for f in docs["NIGHT-OMH.json"]["files"]] == [f"{RRF}.txt"]


def test_a_file_that_gives_nothing_is_refused_by_name(tmp_path, capsys):
    d = night(tmp_path, spo2=["22:00:00 02/01/2026,,,0"])
    (d / "Polar_H10_A_1_RR.txt").write_text("")
    (d / "Polar_H10_B_1_RR.txt").write_text("some;other\n1;2\n")
    code, docs = run(d, tmp_path)
    assert code == 1 and list(docs) == ["NIGHT-OMH.json"]
    assert [f["refused"] for f in docs["NIGHT-OMH.json"]["files"]] == ["empty", "unknown-layout", "no-reading"]
    assert capsys.readouterr().out.splitlines() == [
        "Polar_H10_A_1_RR.txt: REFUSED empty",
        "Polar_H10_B_1_RR.txt: REFUSED unknown-layout",
        f"{RING}.csv: REFUSED no-reading",
        "night_omh: 0 series",
    ]


@pytest.mark.parametrize("offsets", [(), ("",), ("-18000", "-14400")])
def test_without_one_recorded_offset_the_export_refuses(tmp_path, offsets, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"], offsets=offsets)
    assert run(d, tmp_path) == (2, {})
    assert "state --utc-offset-min" in capsys.readouterr().err


@pytest.mark.parametrize("stated,shown", [("0", "+00:00"), ("330", "+05:30"), ("840", "+14:00"), ("-840", "-14:00")])
def test_a_stated_offset_wins_and_zero_is_an_offset(tmp_path, stated, shown):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    code, docs = run(d, tmp_path, "--utc-offset-min", stated)
    m = docs["NIGHT-OMH.json"]
    assert code == 0 and (m["utc_offset_min"], m["utc_offset_from"]) == (int(stated), "stated")
    when = docs[f"{RING}_heart-rate.json"]["body"][0]["effective_time_frame"]["date_time"]
    assert when == f"2026-01-02T22:00:00.000{shown}" and dt.datetime.fromisoformat(when)


def test_equal_input_gives_equal_bytes_and_a_change_gives_a_new_identifier(tmp_path):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    name = f"{RING}_heart-rate.json"

    def once(out, off=-300):
        N.export_night(str(d), str(tmp_path / out), off, "stated")
        raw = (tmp_path / out / name).read_bytes()
        return raw, json.loads(raw)["header"]["uuid"]

    first = once("a")
    assert once("b") == first and once("c", 0)[1] != first[1]
    with open(d / f"{RING}.csv", "a") as fh:
        fh.write("22:00:01 02/01/2026,97,58,0\n")
    assert once("d")[1] != first[1]


@pytest.mark.parametrize("offset", ["841", "-841"])
def test_an_impossible_offset_is_refused(tmp_path, offset, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    assert run(d, tmp_path, "--utc-offset-min", offset) == (2, {})
    assert capsys.readouterr().err == f"night_omh: {offset} minutes is no UTC offset\n"


def test_a_missing_night_and_an_output_inside_the_night_are_refused(tmp_path, capsys):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    before = sorted(os.listdir(d))
    assert N.main([str(tmp_path / "none"), "--out", str(tmp_path / "o")]) == 2
    assert N.main([str(d), "--out", str(d)]) == 2 and N.main([str(d), "--out", str(d / "omh")]) == 2
    err = capsys.readouterr().err
    assert "no folder" in err and err.count("must not be inside the night folder") == 2
    assert sorted(os.listdir(d)) == before


def test_a_second_export_into_the_same_folder_replaces_the_first(tmp_path):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0"])
    first = run(d, tmp_path)
    assert run(d, tmp_path) == first and first[0] == 0


def test_the_manifest_is_indented_for_a_reader(tmp_path):
    run(night(tmp_path, ["22:00:00 02/01/2026,97,58,0"]), tmp_path)
    raw = (tmp_path / "out" / "NIGHT-OMH.json").read_text()
    assert raw.startswith('{\n  "schema": "tepna.night-omh/1",\n') and raw.endswith("\n}\n")


def test_the_help_names_each_argument(monkeypatch, capsys):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as stop:
        N.main(["--help"])
    said = capsys.readouterr().out
    assert stop.value.code == 0
    for text in (
        "Export a night's SpO2, pulse rate and R-R intervals as Open mHealth data.",
        "the night folder\n",
        "the output folder (never inside the night folder)\n",
        "minutes east of UTC; default: the offset in STARTS.csv\n",
    ):
        assert text in said


def test_the_output_folder_is_required(tmp_path, capsys):
    with pytest.raises(SystemExit) as stop:
        N.main([str(night(tmp_path))])
    assert stop.value.code == 2 and "required: --out" in capsys.readouterr().err


def test_a_last_interval_with_no_line_end_is_unreadable_and_keeps_its_stamp(tmp_path):
    """`8` of `812` is a number. The cut row gives no interval, and the notification before it keeps
    its place, because a separator ends the stamp of the cut row."""
    d = night(tmp_path, rr=["2026-01-02T22:00:01.000;800", "2026-01-02T22:00:02.000;812"])
    p = d / f"{RRF}.txt"
    whole = p.read_bytes()
    points, lost, rows = N.read_measures(str(p), N.RR_FILE)
    assert [v for _t, v, _e in points[0]] == [800, 812] and lost[0] == {} and rows == 2
    for cut in (whole[:-1], whole[:-3]):
        p.write_bytes(cut)
        points, lost, rows = N.read_measures(str(p), N.RR_FILE)
        assert [v for _t, v, _e in points[0]] == [800] and lost[0] == {"unreadable": 1} and rows == 2
    p.write_bytes(whole + b"# a note with no line end")
    points, lost, rows = N.read_measures(str(p), N.RR_FILE)
    assert [v for _t, v, _e in points[0]] == [800, 812] and lost[0] == {} and rows == 2
    p.write_bytes(N.RR_HEAD.encode())
    assert N.read_measures(str(p), N.RR_FILE) == ([[]], [{}], 0)


def test_an_interval_before_a_cut_one_in_its_notification_is_unplaced(tmp_path):
    t = "2026-01-02T22:00:02.000"
    d = night(tmp_path, rr=["2026-01-02T22:00:01.000;800", f"{t};805", f"{t};812"])
    p = d / f"{RRF}.txt"
    p.write_bytes(p.read_bytes()[:-2])
    points, lost, _rows = N.read_measures(str(p), N.RR_FILE)
    assert [v for _t, v, _e in points[0]] == [800] and lost[0] == {"unreadable": 1, "unplaced": 1}


def test_a_last_ring_row_with_no_line_end_gives_no_reading(tmp_path):
    d = night(tmp_path, ["22:00:00 02/01/2026,97,58,0", "22:00:01 02/01/2026,96,59,3"])
    p = d / f"{RING}.csv"
    p.write_bytes(p.read_bytes()[:-1])
    points, lost, rows = N.read_measures(str(p), N.SPO2_FILE)
    assert [[v for _t, v, _e in m] for m in points] == [[97], [58]]
    assert lost == [{"unreadable": 1}, {"unreadable": 1}] and rows == 2
