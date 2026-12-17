# tepna-capture — tests/test_cpap_archive_edf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The archive EDF writer on SYNTHETIC rounds, encoded by the helpers of the decoder's own test. No
# therapy night ships in the tree.
import json
import pathlib

import pytest
from test_cpap_rc03 import T0, _f, _m, _outer, _store, _z

import cpap_archive_edf as A
import cpap_edf

FLOW, MASK, INSP, LEAK = (s for specs in A.FILES.values() for s, _label, _unit in specs)
FIELD = {FLOW: 18, MASK: 19, LEAK: 20, INSP: 21}
STEP = {FLOW: 160, MASK: 160, LEAK: 2000, INSP: 2000}
PARAMS = (2, -2, -100, 150, 8, 2)  # scale 2 * 10^-2
NIGHT = T0 + 7 * 3600000  # 2026-10-03 19:00 at UTC-4


def _summary(start=T0, tz=-240):
    return _m(2, _f(1, 1) + _f(2, start) + _f(3, start + 86400000) + (b"" if tz is None else _f(4, _z(tz))))


def _signal(signal, start, seconds, at=0):
    """A block of a ramp that says which sample it is: sample `i` after `at` holds `(at + i) % 50`."""
    n = seconds * 1000 // STEP[signal]
    return _outer(FIELD[signal], start, STEP[signal], [(at + i) % 50 for i in range(n)], PARAMS)


def _run(tmp_path, rounds, summary=None):
    rows = [("sum.bin", "Summary", _summary() if summary is None else summary)]
    root = _store(tmp_path / "s", rows + [(f"{i}.bin", sig, raw) for i, (sig, raw) in enumerate(rounds)])
    return A.write_store(root, str(tmp_path / "out"))


def _open(tmp_path, name):
    p = tmp_path / "out" / "DATALOG" / name
    return cpap_edf.read_edf(p.read_bytes()), json.loads(p.with_suffix(".json").read_text())


def _names(result):
    return [f["file"] for f in result["files"]]


def test_one_span_gives_one_file_of_each_type_with_the_device_integers(tmp_path):
    res = _run(tmp_path, [(s, _signal(s, NIGHT, 80)) for s in FIELD])
    assert res["problems"] == []
    assert res["files"] == [
        {"file": "20261003/20261003_190000_BRP.edf", "new": True, "signals": ["Flow.160ms", "Press.160ms"]},
        {"file": "20261003/20261003_190000_PLD.edf", "new": True, "signals": ["Press.2s", "Leak.2s"]},
    ]
    assert res["samples"] == {
        s: {"read": n, "written": n} for s, n in ((FLOW, 500), (MASK, 500), (INSP, 40), (LEAK, 40))
    }
    edf, side = _open(tmp_path, "20261003/20261003_190000_BRP.edf")
    assert [(s.label.strip(), s.dim.strip(), int(s.spr)) for s in edf.signals[:2]] == [
        ("Flow.160ms", "L/s", 25),
        ("Press.160ms", "cmH2O", 25),
    ]
    flow = edf.signals[0]
    assert list(flow.samples) == [i % 50 for i in range(500)]
    assert [f.strip() for f in (flow.dmin, flow.dmax, flow.pmin, flow.pmax)] == ["-32768", "32767", "-655.36", "655.34"]
    assert (edf.startdate, edf.starttime, int(edf.n_records), edf.record_duration.strip()) == (
        "03.10.26",
        "19.00.00",
        20,
        "4",
    )
    assert edf.recording_id.strip() == "Startdate 03-OCT-2026 X X Tepna_AS11_archive"
    assert side == {
        "schema": "tepna.cpap-archive/1",
        "source": "AS11 rc03 archive over BLE",
        "clockDomain": "device",
        "stampsCountSamples": True,
        "headerStart": "2026-10-03T19:00:00",
        "startMs": {"Flow.160ms": NIGHT, "Press.160ms": NIGHT},
        "tzOffsetMin": -240,
        "headerMinusStartMs": 0,
        "offsetVsSdMs": None,
        "intervalMs": 160,
        "samples": 500,
    }
    pld, _side = _open(tmp_path, "20261003/20261003_190000_PLD.edf")
    assert [(s.label.strip(), s.dim.strip(), int(s.spr)) for s in pld.signals[:2]] == [
        ("Press.2s", "cmH2O", 2),
        ("Leak.2s", "L/s", 2),
    ]


def test_blocks_that_touch_are_one_file_and_a_gap_starts_the_next(tmp_path):
    step = 160
    res = _run(
        tmp_path,
        [
            (FLOW, _signal(FLOW, NIGHT, 40)),
            (FLOW, _signal(FLOW, NIGHT + 40000, 40, at=250)),
            (FLOW, _signal(FLOW, NIGHT + 80000 + step, 80)),
        ],
    )
    assert _names(res) == ["20261003/20261003_190000_BRP.edf", "20261003/20261003_190120_BRP.edf"]
    edf, _side = _open(tmp_path, _names(res)[0])
    assert list(edf.signals[0].samples) == [i % 50 for i in range(500)]
    assert [s.label.strip() for s in edf.signals][:-1] == ["Flow.160ms"]  # no mask channel is invented
    _edf, side = _open(tmp_path, _names(res)[1])
    assert side["headerMinusStartMs"] == -160


def test_a_new_scale_or_rate_ends_the_run():
    b = {"interval_ms": 160, "scale": 0.01, "start_ms": 0, "end_ms": 160, "values": [0.01, 0.02]}
    n = {**b, "start_ms": 320, "end_ms": 480}
    assert A.runs("x", [b, n]) == [
        {"signal": "x", "step": 160, "scale": 0.01, "start": 0, "end": 640, "raw": [1, 2, 1, 2]}
    ]
    assert len(A.runs("x", [b, {**n, "scale": 0.02}])) == 2
    assert len(A.runs("x", [b, {**n, "interval_ms": 80}])) == 2


def test_a_signal_that_starts_later_cuts_the_night_and_no_files_overlap(tmp_path):
    """The device keeps each signal back to a different time, so the first night is uneven."""
    res = _run(tmp_path, [(LEAK, _signal(LEAK, NIGHT, 300)), (FLOW, _signal(FLOW, NIGHT + 101000, 199))])
    assert [(f["file"][9:], f["signals"]) for f in res["files"]] == [
        ("20261003_190000_PLD.edf", ["Leak.2s"]),
        ("20261003_190141_BRP.edf", ["Flow.160ms"]),
        ("20261003_190142_PLD.edf", ["Leak.2s"]),  # the first leak sample in the span, not the one before it
    ]
    first, _s = _open(tmp_path, res["files"][0]["file"])
    later, side = _open(tmp_path, res["files"][2]["file"])
    assert list(first.signals[0].samples) == [i % 50 for i in range(50)]  # 101 s: 25 whole records
    assert later.signals[0].samples[0] == 51 % 50
    assert side["startMs"] == {"Leak.2s": NIGHT + 102000}
    assert res["samples"][LEAK] == {"read": 150, "written": 50 + 98}


def test_a_start_on_a_sample_takes_that_sample(tmp_path):
    res = _run(tmp_path, [(LEAK, _signal(LEAK, NIGHT, 300)), (FLOW, _signal(FLOW, NIGHT + 100000, 200))])
    _edf, side = _open(tmp_path, res["files"][2]["file"])
    assert side["startMs"] == {"Leak.2s": NIGHT + 100000}


@pytest.mark.parametrize("ms,files", [(63840, 0), (64000, 1)])
def test_a_span_under_64_s_is_left_out_and_counted(tmp_path, ms, files):
    n = ms // 160
    res = _run(tmp_path, [(FLOW, _outer(18, NIGHT, 160, [1] * n, PARAMS))])
    assert len(res["files"]) == files and res["problems"] == []
    assert res["samples"][FLOW] == {"read": n, "written": n * files}


def test_the_header_rounds_to_the_near_second_and_the_day_turns_at_noon(tmp_path):
    noon = T0 + 86400000
    res = _run(
        tmp_path,
        [(FLOW, _signal(FLOW, noon - 600000 + 499, 80)), (FLOW, _signal(FLOW, noon + 500, 80))],
        summary=_summary() + _summary(noon),
    )
    assert _names(res) == ["20261003/20261004_115000_BRP.edf", "20261004/20261004_120001_BRP.edf"]
    assert [_open(tmp_path, n)[1]["headerMinusStartMs"] for n in _names(res)] == [-499, 500]


def test_a_span_without_a_stated_zone_is_refused(tmp_path):
    for i, summary in enumerate((_summary(tz=None), _summary(NIGHT + 1), _summary(NIGHT - 86400000), _summary()[:-2])):
        res = _run(tmp_path / str(i), [(FLOW, _signal(FLOW, NIGHT, 80))], summary=summary)
        assert res["files"] == []
        assert res["problems"] == [f"span at {NIGHT}: no Summary record states the zone"]
    assert _run(tmp_path / "ok", [(FLOW, _signal(FLOW, NIGHT, 80))], summary=_summary(NIGHT))["files"]


def test_only_a_whole_summary_record_states_the_zone(tmp_path):
    no_start = _m(2, _f(1, 1) + _f(3, T0 + 86400000) + _f(4, _z(-240)))
    res = _run(tmp_path / "a", [(FLOW, _signal(FLOW, NIGHT, 80))], summary=no_start + _summary())
    assert len(res["files"]) == 1 and res["problems"] == []
    root = _store(tmp_path / "b", [("o.bin", "Other", _summary()), ("a.bin", FLOW, _signal(FLOW, NIGHT, 80))])
    assert A.write_store(root, str(tmp_path / "o"))["files"] == []


def test_a_gap_between_two_nights_is_not_a_span(tmp_path):
    """The gap opens on a day that no Summary record covers, so a span there would name a problem."""
    day = 86400000
    rounds = [(FLOW, _signal(FLOW, t, 80)) for t in (T0 + day - 80000, T0 + 2 * day)]
    res = _run(tmp_path, rounds, summary=_summary() + _summary(T0 + 2 * day))
    assert len(res["files"]) == 2 and res["problems"] == []


def test_two_signals_between_samples_keep_their_own_start(tmp_path):
    res = _run(
        tmp_path,
        [(FLOW, _signal(FLOW, NIGHT, 96)), (MASK, _outer(19, NIGHT + 80, 160, [i % 50 for i in range(500)], PARAMS))],
    )
    edf, side = _open(tmp_path, _names(res)[0])
    assert side["startMs"] == {"Flow.160ms": NIGHT + 160, "Press.160ms": NIGHT + 80}
    assert side["headerMinusStartMs"] == -80
    assert int(edf.n_records) == 19  # flow has 499 samples in the span and mask pressure has 500
    assert [s.samples[0] for s in edf.signals[:2]] == [1, 0]


def test_two_rates_in_one_file_are_refused_and_the_other_type_is_written(tmp_path):
    res = _run(
        tmp_path,
        [
            (FLOW, _signal(FLOW, NIGHT, 80)),
            (MASK, _outer(19, NIGHT, 80, [1] * 1000, PARAMS)),
            (LEAK, _signal(LEAK, NIGHT, 80)),
        ],
    )
    assert res["problems"] == [f"BRP span at {NIGHT}: the signals have different rates"]
    assert _names(res) == ["20261003/20261003_190000_PLD.edf"]


def test_a_second_run_changes_nothing_and_a_file_that_is_not_ours_stays(tmp_path):
    rounds = [(FLOW, _signal(FLOW, NIGHT, 80))]
    name = _names(_run(tmp_path, rounds))[0]
    again = A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))
    assert [f["new"] for f in again["files"]] == [False]
    edf = tmp_path / "out" / "DATALOG" / name
    good = edf.read_bytes()
    edf.write_bytes(b"old")  # ours: the sidecar is beside it, so it is written again
    assert A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))["files"][0]["new"] is True
    assert edf.read_bytes() == good
    edf.with_suffix(".json").unlink()
    edf.write_bytes(b"card")
    res = A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))
    assert res["problems"] == [f"{name}: the file there has no sidecar, so it is not ours"]
    assert res["files"] == [] and res["samples"][FLOW]["written"] == 0
    assert edf.read_bytes() == b"card"
    assert sorted(p.name for p in edf.parent.iterdir()) == [edf.name]  # no part file stays


def test_the_command_reports_and_exits(tmp_path, capsys):
    root = _store(tmp_path / "s", [("sum.bin", "Summary", _summary()), ("a.bin", FLOW, _signal(FLOW, NIGHT, 80))])
    assert A.main([root, str(tmp_path / "out")]) == 0
    assert len(json.loads(capsys.readouterr().out)["files"]) == 1
    empty = _store(tmp_path / "e", [("gone.bin", "Summary", None)])
    assert A.main([empty, str(tmp_path / "o2")]) == 1
    both = _store(
        tmp_path / "b",
        [("sum.bin", "Summary", _summary()), ("a.bin", FLOW, _signal(FLOW, NIGHT, 80)), ("g.bin", LEAK, None)],
    )
    assert A.main([both, str(tmp_path / "o3")]) == 1
    assert pathlib.Path(tmp_path, "o3", "DATALOG").exists()


def test_a_bad_round_of_each_signal_is_named(tmp_path):
    """The second signal's fault stands beside the first one and does not replace it."""
    res = _run(tmp_path, [(FLOW, None), (LEAK, None)])
    assert res["problems"] == ["0.bin: the round file is absent", "1.bin: the round file is absent"]


def test_one_fault_leaves_the_rounds_after_it_in_the_run(tmp_path, capsys, monkeypatch):
    """A round of another type, a Summary that is cut, a span with no zone and a file that is not ours."""
    day = 86400000
    root = _store(
        tmp_path / "s",
        [
            ("a.bin", FLOW, _signal(FLOW, T0 - 600000, 80)),  # before the first period: no zone
            ("b.bin", FLOW, _signal(FLOW, NIGHT, 80)),
            ("l.bin", LEAK, _signal(LEAK, NIGHT, 80)),
            ("c.bin", FLOW, _signal(FLOW, NIGHT + day, 80)),
            ("cut.bin", "Summary", _summary()[:-2]),
            ("one.bin", "Summary", _summary()),
            ("two.bin", "Summary", _summary(T0 + day)),
        ],
    )
    card = tmp_path / "out" / "DATALOG" / "20261003" / "20261003_190000_BRP.edf"
    card.parent.mkdir(parents=True)
    card.write_bytes(b"card")
    monkeypatch.setattr("sys.argv", ["cpap_archive_edf", root, str(tmp_path / "out")])
    assert A.main() == 1
    shown = capsys.readouterr().out
    assert shown.startswith('{\n "files"')
    res = json.loads(shown)
    assert res["problems"] == [
        f"span at {T0 - 600000}: no Summary record states the zone",
        "20261003/20261003_190000_BRP.edf: the file there has no sidecar, so it is not ours",
    ]
    assert _names(res) == ["20261003/20261003_190000_PLD.edf", "20261004/20261004_190000_BRP.edf"]
    side = (tmp_path / "out" / "DATALOG" / _names(res)[0]).with_suffix(".json").read_text()
    assert side.startswith('{\n "clockDomain"') and side.endswith("}\n")


def test_the_help_states_each_argument(capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as e:
        A.main(["--help"])
    shown = capsys.readouterr().out
    assert e.value.code == 0
    for line in (
        "\nWrite the AS11's archived waveforms as EDF files.\n",
        " the spool store root (holds cpap_spool_ledger.jsonl and committed/)\n",
        " the folder that receives DATALOG/<day>/*.edf; never the card's own folder\n",
    ):
        assert line in shown


def test_the_header_names_no_patient_no_transducer_and_no_filter(tmp_path, monkeypatch):
    given = []
    real = cpap_edf.write_edf
    monkeypatch.setattr(cpap_edf, "write_edf", lambda edf: (given.append(edf.patient_id), real(edf))[1])
    root = _store(tmp_path / "s", [("a.bin", FLOW, _signal(FLOW, NIGHT, 80)), ("s.bin", "Summary", _summary())])
    A.main([root, str(tmp_path / "out")])
    files = sorted((tmp_path / "out").rglob("*.edf"))
    assert files and set(given) == {"X X X X"}
    for f in files:
        edf = cpap_edf.read_edf(f.read_bytes())
        assert (edf.version.strip(), edf.reserved.strip()) == ("0", "EDF")
        # `write_edf` puts its two checksums behind the patient field's four empty subfields.
        assert edf.patient_id.split()[:-2] == ["X", "X", "X", "X"]
        for s in edf.signals[:-1]:
            assert (s.transducer.strip(), s.prefilter.strip(), s.reserved.strip()) == ("", "", "")
