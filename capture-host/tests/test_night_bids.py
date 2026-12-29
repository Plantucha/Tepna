# tepna-capture — tests/test_night_bids.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""night_bids — a night's device streams as one BIDS session. All data is synthetic."""

import gzip
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import night_bids as B  # noqa: E402
import night_edf as E  # noqa: E402
import night_xdf as X  # noqa: E402
import pytest  # noqa: E402
from tests.test_night_edf import BASE, FAULTS, night, rows  # noqa: E402
from tests.test_night_xdf import ACC, XYZ  # noqa: E402

SES = "sub-01_ses-20260102"


def tsv(path):
    raw = path.read_bytes()
    if path.suffix == ".gz":
        assert raw[3:8] == b"\x00" * 5  # no name and no date in the gzip header
        raw = gzip.decompress(raw)
    assert raw.endswith(b"\n")
    return [ln.split("\t") for ln in raw.decode().splitlines()]


def js(path):
    text = path.read_text()
    assert text == json.dumps(json.loads(text), indent=2) + "\n"
    return json.loads(text)


def tree(root):
    return sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file())


def test_a_night_is_one_bids_session(tmp_path):
    night(tmp_path, rows(35, offset_ms=750, value=lambda i: f"{i};{-i};7"), base=ACC, head=XYZ)
    d = night(tmp_path, rows(30, value=lambda i: 1000 - 37 * i, offset_ms=250))
    out = tmp_path / "new" / "o"
    m = B.export_night(str(d), str(out))
    model = B.X.E._NAME.match(f"{BASE}.txt").group("model")
    acc, ecg = (f"{SES}_task-sleep_run-1_recording-{B.alnum(model)}{k}10Hz" for k in ("ACC", "ECG"))
    beh = out / "sub-01" / "ses-20260102" / "beh"
    assert tree(out) == sorted(
        [".bidsignore", f"NIGHT-BIDS_{SES}.json", "README", "dataset_description.json", "participants.tsv"]
        + [f"sub-01/ses-20260102/beh/{n}_physio.{x}" for n in (acc, ecg) for x in ("json", "tsv.gz")]
        + [f"sub-01/ses-20260102/{SES}_scans.tsv"]
    )
    t = [f"{i / 10:.6f}" for i in range(35)]
    assert tsv(beh / f"{ecg}_physio.tsv.gz") == [[t[i], str(1000 - 37 * i)] for i in range(30)]
    assert tsv(beh / f"{acc}_physio.tsv.gz") == [[t[i], str(i), str(-i), "7"] for i in range(35)]
    head = {"SamplingFrequency": 10, "PhysioType": "generic", "ManufacturersModelName": model}
    stamp = {"Description": "sample time from the start of this run, host axis applied", "Units": "s"}
    assert js(beh / f"{ecg}_physio.json") == {
        **head,
        "StartTime": 0.0,
        "Columns": ["timestamp", "ecg"],
        "timestamp": stamp,
        "ecg": {"Description": "ecg, microvolts", "Units": "uV"},
    }
    assert js(beh / f"{acc}_physio.json") == {
        **head,
        "StartTime": 0.5,
        "Columns": ["timestamp", "x", "y", "z"],
        "timestamp": stamp,
        **{c.lower(): {"Description": f"{c}, thousandths of standard gravity", "Units": "mg"} for c in "XYZ"},
    }
    day = tsv(out / "sub-01" / "ses-20260102" / f"{SES}_scans.tsv")
    first = rows(1)[0].split(";")[0][:-4]
    assert day == [
        ["filename", "acq_time"],
        [f"beh/{acc}_physio.tsv.gz", f"{first}.750000"],
        [f"beh/{ecg}_physio.tsv.gz", f"{first}.250000"],
    ]
    assert js(out / "dataset_description.json") == {
        "Name": "Tepna overnight recordings",
        "BIDSVersion": "1.11.1",
        "DatasetType": "raw",
        "GeneratedBy": [{"Name": "Tepna night_bids.py"}],
    }
    assert (out / "README").read_text() == B.README
    assert (out / ".bidsignore").read_text() == "NIGHT-BIDS_*.json\n"
    assert tsv(out / "participants.tsv") == [["participant_id"], ["sub-01"]]
    assert m == js(out / f"NIGHT-BIDS_{SES}.json")
    assert (m["schema"], m["night"], m["session"]) == ("tepna.night-bids/1", "2026-01-02", "sub-01/ses-20260102")
    assert [(f["source"], f["refused"], f["runs_written"]) for f in m["files"]] == [
        (f"{ACC}.txt", None, [acc]),
        (f"{BASE}.txt", None, [ecg]),
    ]


def test_a_gap_makes_a_second_run_and_no_row_fills_it(tmp_path):
    spans = [
        "x;ecg [uV];7;12;3;300;1;stuck;varied/varied;none",
        "x;ecg [uV];7;30;5;500;1;blank;varied/varied;none",
        "x;ecg [uV];7;-;4;400;1;stuck;varied/varied;none",
        "x;ecg [uV];7;3",
    ]
    d = night(tmp_path, rows(30) + rows(40, start_ms=60_000, dev0=5_000_000_000), runs=spans)
    m = B.export_night(str(d), str(tmp_path / "o"))
    beh = tmp_path / "o" / "sub-01" / "ses-20260102" / "beh"
    one, two = m["files"][0]["runs_written"]
    assert "_run-1_" in one and "_run-2_" in two
    assert [len(tsv(beh / f"{n}_physio.tsv.gz")) for n in (one, two)] == [30, 40]
    sides = [js(beh / f"{n}_physio.json") for n in (one, two)]
    assert [s["StartTime"] for s in sides] == [0.0, 60.0]
    assert [s["FlaggedSpansWithoutPosition"] for s in sides] == [2, 2]
    assert tsv(beh / f"{one}_physioevents.tsv.gz") == [["1.200000", "0.300000", "stuck-run"]]
    assert tsv(beh / f"{two}_physioevents.tsv.gz") == [["0.000000", "0.500000", "blank-run"]]
    for n in (one, two):
        assert js(beh / f"{n}_physioevents.json") == {
            "Columns": ["onset", "duration", "trial_type"],
            "Description": "spans that the recorder flagged",
            "OnsetSource": "timestamp",
        }


def test_two_files_of_one_device_share_the_run_count(tmp_path):
    later = re.sub(r"_(\d{14})_", lambda g: f"_{int(g.group(1)) + 10000}_", BASE)
    night(tmp_path, rows(30))
    d = night(tmp_path, rows(30, start_ms=3_600_000), base=later)
    m = B.export_night(str(d), str(tmp_path / "o"))
    names = [n for f in m["files"] for n in f["runs_written"]]
    assert [re.search(r"run-\d+", n).group() for n in names] == ["run-1", "run-2"]


def test_the_units_are_counted_for_each_model_on_its_own():
    """Two models share their first word here, and a model name can hold the separator itself."""
    names = [f"{d}_20260102220000_ECG.txt" for d in ("Polar_H10_T1", "Polar_H10_T2", "Polar_Sense_T3", "Ring_T4")]
    assert B.unit_labels(names) == {"Polar_H10_T1": "", "Polar_H10_T2": "unit2", "Polar_Sense_T3": "", "Ring_T4": ""}


def test_a_second_device_of_one_model_has_its_own_recording_label(tmp_path):
    """Two straps in one night shared one label, so run-1 and run-2 read as one stream with a gap between them."""
    second = BASE.replace("TEST0001", "TEST0002")
    third = BASE.replace("TEST0001", "TEST0003")
    acc = second.replace("_ECG", "_ACC")
    night(tmp_path, rows(30))
    night(tmp_path, rows(30, offset_ms=500), base=third)
    night(tmp_path, rows(30, value=lambda i: f"{i};1;2"), base=acc, head=XYZ)
    d = night(tmp_path, rows(30, offset_ms=500), base=second)
    m = B.export_night(str(d), str(tmp_path / "o"))
    assert {f["source"]: f["runs_written"] for f in m["files"]} == {
        f"{BASE}.txt": [f"{SES}_task-sleep_run-1_recording-PolarH10ECG10Hz"],
        f"{second}.txt": [f"{SES}_task-sleep_run-1_recording-PolarH10unit2ECG10Hz"],
        f"{third}.txt": [f"{SES}_task-sleep_run-1_recording-PolarH10unit3ECG10Hz"],
        f"{acc}.txt": [f"{SES}_task-sleep_run-1_recording-PolarH10unit2ACC10Hz"],
    }
    readme = (tmp_path / "o" / "README").read_text()
    assert "`unit2`" in readme and "counts the devices of one night" in readme
    # A run over the ECG only gives the same unit to a device whose first file is of another kind.
    (d / f"{BASE}.txt").rename(d / f"{BASE.replace('_ECG', '_ACC')}.txt")
    m = B.export_night(str(d), str(tmp_path / "p"), kinds=("ECG",))
    assert [f["runs_written"][0].split("-")[-1] for f in m["files"]] == ["PolarH10unit2ECG10Hz", "PolarH10unit3ECG10Hz"]


def test_decimal_values_keep_their_digits(tmp_path):
    base = BASE.replace("ECG", "GYRO")
    head = "Phone timestamp;sensor timestamp [ns];X rate [dps];state"
    d = night(tmp_path, rows(30, value=lambda i: f"{i + 0.125};1"), base=base, head=head)
    m = B.export_night(str(d), str(tmp_path / "o"))
    stem = tmp_path / "o" / "sub-01" / "ses-20260102" / "beh" / m["files"][0]["runs_written"][0]
    assert tsv(stem.with_name(stem.name + "_physio.tsv.gz"))[1] == ["0.100000", "1.125", "1.0"]
    side = js(stem.with_name(stem.name + "_physio.json"))
    assert side["Columns"] == ["timestamp", "x_rate", "state"]
    assert side["state"] == {"Description": "state"}


def test_a_value_stays_with_its_own_row_after_a_dropped_sample(tmp_path):
    """Row 30 is 50 ms before row 29, so it is dropped. The second run starts with row 31."""
    d = night(tmp_path, rows(30) + rows(30, start_ms=2_850, dev0=5_000_000_000, value=lambda i: 500 + i))
    m = B.export_night(str(d), str(tmp_path / "o"))
    beh = tmp_path / "o" / "sub-01" / "ses-20260102" / "beh"
    (_one, two) = m["files"][0]["runs_written"]
    assert [v for _t, v in tsv(beh / f"{two}_physio.tsv.gz")] == [str(501 + i) for i in range(29)]


def test_the_compression_is_level_6(tmp_path):
    lines = [[str(i * i * 7919 % 10007), str(i % 13)] for i in range(5000)]
    B.write_tsv(str(tmp_path / "x.gz"), lines)
    data = "".join("\t".join(r) + "\n" for r in lines).encode()
    sizes = {n: len(gzip.compress(data, n)) for n in (5, 6, 7)}
    assert len(set(sizes.values())) == 3 and (tmp_path / "x.gz").stat().st_size == sizes[6]


def test_a_column_name_becomes_snake_case():
    assert B.column("(PPG) 0 [adu]") == ("ppg_0", {"Description": "(PPG) 0", "Units": "adu"})


def test_a_second_subject_joins_the_dataset(tmp_path):
    d, out = night(tmp_path, rows(30)), str(tmp_path / "o")
    B.export_night(str(d), out, "02")
    B.export_night(str(d), out)
    assert tsv(tmp_path / "o" / "participants.tsv") == [["participant_id"], ["sub-01"], ["sub-02"]]


def test_equal_input_gives_equal_bytes(tmp_path):
    d = night(tmp_path, rows(30))
    for o in "ab":
        B.export_night(str(d), str(tmp_path / o))
    a, b = tmp_path / "a", tmp_path / "b"
    assert tree(a) == tree(b)
    assert all((a / f).read_bytes() == (b / f).read_bytes() for f in tree(a))


def test_main(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as e:
        B.main(["--help"])
    assert e.value.code == 0
    text = capsys.readouterr().out
    for part in ("one session of a BIDS dataset", "a second night adds a session", "letters and digits", "comma-sep"):
        assert part in text
    assert re.search(r"^ +night +the night folder$", text, re.M)
    with pytest.raises(SystemExit):
        B.main([str(tmp_path)])
    capsys.readouterr()
    d = night(tmp_path, rows(30))
    night(tmp_path, ["x"], base=ACC, head="time;x")
    o = str(tmp_path / "o")
    assert B.main([str(tmp_path / "none"), "--out", o]) == 2
    assert B.main([str(d), "--out", str(d / "sub")]) == 2
    assert B.main([str(d), "--out", o, "--subject", "a-1"]) == 2
    assert B.main([str(d), "--out", o, "--subject", ""]) == 2
    assert capsys.readouterr().err == (
        f"night_bids: no folder {tmp_path / 'none'}\n"
        "night_bids: --out must not be inside the night folder\n"
        + "night_bids: --subject takes letters and digits only\n"
        * 2
    )
    assert not os.path.exists(o)
    assert B.main([str(d), "--out", o, "--streams", "ACC"]) == 1
    assert capsys.readouterr().out == f"{ACC}.txt: REFUSED not-psl-layout\nnight_bids: no stream exported\n"
    assert tree(tmp_path / "o") == [f"NIGHT-BIDS_{SES}.json"]
    assert js(tmp_path / "o" / f"NIGHT-BIDS_{SES}.json")["session"] is None
    assert B.main([str(d), "--out", o]) == 0
    assert capsys.readouterr().out == (
        f"{ACC}.txt: REFUSED not-psl-layout\n{BASE}.txt: 1 runs\nnight_bids: sub-01/ses-20260102\n"
    )
    assert B.main([str(d), "--out", o]) == 2
    assert capsys.readouterr().err == "night_bids: the session exists already: sub-01/ses-20260102\n"
    assert B.main([str(d), "--out", o, "--subject", "7b"]) == 0


@pytest.mark.parametrize("kw, fault", [*FAULTS, ({}, None)])
def test_a_sidecar_that_does_not_account_for_its_stream_is_named_beside_its_samples(tmp_path, kw, fault):
    f = B.export_night(str(night(tmp_path, rows(35), **kw)), str(tmp_path / "o"))["files"][0]
    (name,) = f["runs_written"]
    side = js(tmp_path / "o" / "sub-01" / "ses-20260102" / "beh" / f"{name}_physio.json")
    assert f["runs_fault"] == fault and side.get("FlaggedSpansFault") == fault
    assert ("FlaggedSpansFault" in side) is (fault is not None)


KNOWN = {
    "night_edf": "ECG, PPG, EEG",
    "night_xdf": "ECG, PPG, ACC, GYRO, MAG, MOTION",
    "night_bids": "ECG, PPG, ACC, GYRO, MAG, MOTION",
}


@pytest.mark.parametrize("tool", [E, X, B], ids=["edf", "xdf", "bids"])
@pytest.mark.parametrize(
    "asked, named",
    [
        ("ECG,PGG", "'PGG'"),
        ("PGG, ECG,acc", "'PGG', 'acc'"),
        ("ECG,", "''"),
        ("", "''"),
    ],
)
def test_an_unknown_stream_kind_is_refused_by_name(tmp_path, capsys, monkeypatch, tool, asked, named):
    """A kind that no exporter knows selects no file, and the reader would take that for a stream that the
    night did not record. Nothing is written, and the good kind beside it is not exported alone."""
    monkeypatch.setenv("COLUMNS", "300")
    d = night(tmp_path, rows(30))
    with pytest.raises(SystemExit) as e:
        tool.main([str(d), "--out", str(tmp_path / "o"), "--streams", asked])
    assert e.value.code == 2
    want = f"argument --streams: unknown stream kind {named} (known: {KNOWN[tool.__name__]})\n"
    got = capsys.readouterr()
    assert got.err.endswith(want) and got.out == ""
    assert not (tmp_path / "o").exists()


@pytest.mark.parametrize("tool", [E, X, B], ids=["edf", "xdf", "bids"])
def test_a_space_beside_a_stream_kind_does_not_drop_it(tmp_path, capsys, tool):
    d = night(tmp_path, rows(30))
    assert tool.main([str(d), "--out", str(tmp_path / "o"), "--streams", " PPG , ECG"]) == 0
    assert f"{BASE}.txt: " in capsys.readouterr().out
