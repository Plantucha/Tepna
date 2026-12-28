# tepna-capture — tests/test_cpap_archive_edf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The archive EDF writer on SYNTHETIC rounds, encoded by the helpers of the decoder's own test. No
# therapy night ships in the tree.
import json
import pathlib
from datetime import datetime, timezone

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


DAY = "20261003/20261003_"


def _add(tmp_path, signal, raw):
    """One more round in the store of `_run`, as a later pull commits it, and the next run of the tool."""
    ledger = tmp_path / "s" / "cpap_spool_ledger.jsonl"
    name = f"late{len(ledger.read_text().splitlines())}.bin"
    ledger.write_text(
        ledger.read_text()
        + json.dumps({"committed_cursor": "2026-10-03T00:00:00Z", "round_seq": 0, "file": name, "spool_type": signal})
        + "\n"
    )
    if raw is not None:
        (tmp_path / "s" / "committed" / name).write_bytes(raw)
    return A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))


def _tree(tmp_path):
    return {p.name: p.read_bytes() for p in (tmp_path / "out" / "DATALOG").rglob("*") if p.is_file()}


def test_a_later_signal_that_cuts_a_span_keeps_the_new_file_at_the_old_name(tmp_path):
    _run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 400))])
    res = _add(tmp_path, MASK, _signal(MASK, NIGHT + 160_000, 240))
    assert _names(res) == [f"{DAY}190000_BRP.edf", f"{DAY}190240_BRP.edf"]
    assert res["problems"] == [] and res["superseded"] == []
    assert sorted(_tree(tmp_path)) == [
        f"20261003_{at}_BRP.{end}" for at in ("190000", "190240") for end in ("edf", "json")
    ]
    # The two files hold the 400 s one time.
    ends = [A._extent(_open(tmp_path, n)[1]) for n in _names(res)]
    assert ends == [(NIGHT, NIGHT + 160_000), (NIGHT + 160_000, NIGHT + 400_000)]


def test_a_later_round_that_moves_the_start_replaces_the_file_it_covers(tmp_path):
    _run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 400)), (FLOW, _signal(FLOW, NIGHT + 480_000, 80))])
    (tmp_path / "out" / "DATALOG" / "20261003" / "note.json").write_text("{}")  # no EDF beside it
    old = _tree(tmp_path)
    res = _add(tmp_path, FLOW, _signal(FLOW, NIGHT - 80_000, 80))
    assert res["problems"] == [] and res["superseded"] == [f"{DAY}190000_BRP.edf"]
    assert _names(res) == [f"{DAY}185840_BRP.edf", f"{DAY}190800_BRP.edf"]
    now = _tree(tmp_path)
    assert sorted(now) == [
        "20261003_185840_BRP.edf",
        "20261003_185840_BRP.json",
        "20261003_190000_BRP.edf.superseded",
        "20261003_190000_BRP.json.superseded",
        "20261003_190800_BRP.edf",
        "20261003_190800_BRP.json",
        "note.json",
    ]
    for end in ("edf", "json"):  # moved, not changed
        assert now[f"20261003_190000_BRP.{end}.superseded"] == old[f"20261003_190000_BRP.{end}"]
    # The old name is free, so the next run has nothing left to replace.
    again = A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))
    assert again["superseded"] == [] and [f["new"] for f in again["files"]] == [False, False]


def test_a_file_that_only_touches_the_new_one_or_has_the_other_type_stays(tmp_path):
    _run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 80)), (FLOW, _signal(FLOW, NIGHT + 160_000, 80))])
    _run(tmp_path / "pld", [(LEAK, _signal(LEAK, NIGHT + 80_000, 80))])
    for p in (tmp_path / "pld" / "out" / "DATALOG" / "20261003").iterdir():
        p.rename(tmp_path / "out" / "DATALOG" / "20261003" / p.name)
    # Another store, with the 80 s between the two BRP files. Its one file overlaps the PLD file only.
    root = _store(
        tmp_path / "mid", [("sum.bin", "Summary", _summary()), ("m.bin", FLOW, _signal(FLOW, NIGHT + 80_000, 80))]
    )
    res = A.write_store(root, str(tmp_path / "out"))
    assert _names(res) == [f"{DAY}190120_BRP.edf"] and res["superseded"] == []
    assert len(_tree(tmp_path)) == 8


def test_a_run_that_did_not_read_each_round_replaces_nothing(tmp_path):
    _run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 400))])
    old = _tree(tmp_path)
    ledger = tmp_path / "s" / "cpap_spool_ledger.jsonl"
    ledger.write_text(
        ledger.read_text()
        + json.dumps(
            {"committed_cursor": "2026-10-03T00:00:00Z", "round_seq": 0, "file": "gone.bin", "spool_type": LEAK}
        )
        + "\n"
    )
    # An unchanged file is no replacement, so it is reported as before.
    res = A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))
    assert res["problems"] == ["gone.bin: the round file is absent"]
    assert [(f["file"], f["new"]) for f in res["files"]] == [(f"{DAY}190000_BRP.edf", False)]
    stays = "an earlier file stays, because a round did not read"
    # The same name with other samples.
    res = _add(tmp_path, MASK, _signal(MASK, NIGHT + 160_000, 240))
    assert res["problems"][1:] == [f"{DAY}190000_BRP.edf: {stays}", f"{DAY}190240_BRP.edf: {stays}"]
    assert res["files"] == [] and res["superseded"] == [] and _tree(tmp_path) == old
    # Another name over the same time.
    res = _add(tmp_path, FLOW, _signal(FLOW, NIGHT - 80_000, 80))
    assert f"{DAY}185840_BRP.edf: {stays}" in res["problems"] and _tree(tmp_path) == old
    # A refused file does not stop the other type of the same span.
    res = _add(tmp_path, LEAK, _signal(LEAK, NIGHT + 160_000, 240))
    assert _names(res) == [f"{DAY}190240_PLD.edf"] and f"{DAY}190240_BRP.edf: {stays}" in res["problems"]


def test_the_days_limit_leaves_out_the_older_spans_and_the_older_rounds(tmp_path):
    """The newest round is 24 h after `NIGHT`, so one day back cuts at `NIGHT` itself."""
    rounds = [
        ("sum.bin", "Summary", _summary(), "2026-10-04T23:00:00+00:00"),
        ("old.bin", FLOW, None, "2026-10-02T22:59:59+00:00"),  # more than a day before the cut
        ("edge.bin", FLOW, None, "2026-10-02T23:00:00+00:00"),
        ("a.bin", FLOW, _signal(FLOW, NIGHT - 160_000, 80), "2026-10-03T23:30:00+00:00"),
        ("b.bin", FLOW, _signal(FLOW, NIGHT, 80), "2026-10-03T23:30:00+00:00"),
    ]
    root = _store(tmp_path / "s", rounds)
    res = A.write_store(root, str(tmp_path / "out"), 1)
    assert res["problems"] == ["edge.bin: the round file is absent"]
    assert _names(res) == [f"{DAY}190000_BRP.edf"]
    assert res["samples"][FLOW] == {"read": 1000, "written": 500}
    res = A.write_store(root, str(tmp_path / "all"))
    assert res["problems"] == ["old.bin: the round file is absent", "edge.bin: the round file is absent"]
    assert _names(res) == [f"{DAY}185720_BRP.edf", f"{DAY}190000_BRP.edf"]
    # The command takes the limit, and an empty store has no newest round.
    assert A.main([root, str(tmp_path / "cmd"), "--days", "1"]) == 1
    assert [p.name for p in (tmp_path / "cmd").rglob("*.edf")] == ["20261003_190000_BRP.edf"]
    (tmp_path / "empty").mkdir()
    (tmp_path / "empty" / "cpap_spool_ledger.jsonl").write_text("")
    assert A.newest_round(str(tmp_path / "empty")) is None
    assert A.write_store(str(tmp_path / "empty"), str(tmp_path / "o2"), 1)["files"] == []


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
        " only the spans that start in the last DAYS days before the newest round\n",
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


# ── a sidecar that does not read ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize("bad", [b"", b"{", b"\xff\xfe", b"[]", b"{}", b'{"startMs": {}}', b'{"startMs": 5}', b'"x"'])
def test_a_torn_sidecar_is_named_and_the_same_samples_write_it_again(tmp_path, bad):
    """The rest of the store is still written, and the next run has nothing left to report."""
    name = _names(_run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 80))]))[0]
    side = (tmp_path / "out" / "DATALOG" / name).with_suffix(".json")
    good = side.read_bytes()
    side.write_bytes(bad)
    res = _add(tmp_path, FLOW, _signal(FLOW, NIGHT + 160_000, 80))
    assert res["problems"] == [f"{DAY}190000_BRP.json: the sidecar does not read"]
    assert [(f["file"], f["new"]) for f in res["files"]] == [(name, False), (f"{DAY}190240_BRP.edf", True)]
    assert side.read_bytes() == good
    assert A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))["problems"] == []


def test_a_sidecar_with_a_text_for_a_number_or_no_permission_is_a_torn_one_too(tmp_path):
    name = _names(_run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 80))]))[0]
    path = tmp_path / "out" / "DATALOG" / name
    path.with_suffix(".json").write_text('{"startMs": {"a": "5"}, "samples": 1, "intervalMs": 1}')
    assert A.written_before(str(tmp_path / "out")) == (
        {},
        {path: (A.datetime(2026, 10, 3, 19, 0, 0), A.datetime(2026, 10, 3, 19, 1, 20))},
    )
    path.with_suffix(".json").unlink()
    path.with_suffix(".json").mkdir()  # an error of the file system, for any user
    assert list(A.written_before(str(tmp_path / "out"))[1]) == [path]


def test_other_samples_do_not_replace_a_file_whose_sidecar_is_torn(tmp_path):
    """Its extent on the device clock is not known, so nobody can say what the new file would drop. A file
    under a new name that shares its time would count those hours twice. The other type is free."""
    _run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 400)), (LEAK, _signal(LEAK, NIGHT, 400))])
    (tmp_path / "out" / "DATALOG" / f"{DAY}190000_BRP.json").write_bytes(b"")
    old = _tree(tmp_path)
    held = "not written, because 20261003_190000_BRP.edf has a sidecar that does not read"
    torn = f"{DAY}190000_BRP.json: the sidecar does not read"
    res = _add(tmp_path, MASK, _signal(MASK, NIGHT + 160_000, 240))
    assert res["problems"] == [torn, f"{DAY}190000_BRP.edf: {held}", f"{DAY}190240_BRP.edf: {held}"]
    assert [f["file"][-7:-4] for f in res["files"]] == ["PLD", "PLD"]
    now = _tree(tmp_path)
    assert all(now[n] == old[n] for n in old if "BRP" in n) and len([n for n in now if "BRP" in n]) == 2
    # A file that only touches it is written, before it and after it.
    res = _add(tmp_path, FLOW, _signal(FLOW, NIGHT - 80_160, 80))
    res = _add(tmp_path, FLOW, _signal(FLOW, NIGHT + 400_160, 80))
    assert {f"{DAY}185840_BRP.edf", f"{DAY}190640_BRP.edf"} <= set(_names(res))


def test_a_torn_sidecar_of_an_old_night_does_not_stop_the_file_of_tonight(tmp_path):
    """The box writes the last seven days only. A bad sidecar before that is named at each run and never
    written again, and the file of the current night must still grow."""
    day = 86400000
    first = [(FLOW, _signal(FLOW, NIGHT, 80)), (FLOW, _signal(FLOW, NIGHT + day, 80))]
    _run(tmp_path, first, summary=_summary() + _summary(T0 + day))
    old = tmp_path / "out" / "DATALOG" / f"{DAY}190000_BRP.json"
    old.write_bytes(b"")
    for p in (tmp_path / "s" / "committed").glob("0.bin"):  # its round no longer holds those samples
        p.write_bytes(_signal(LEAK, NIGHT, 8))
    res = _add(tmp_path, FLOW, _signal(FLOW, NIGHT + day + 80_000, 80, at=500))
    assert res["problems"] == [f"{DAY}190000_BRP.json: the sidecar does not read"]
    assert [(f["file"], f["new"]) for f in res["files"]] == [("20261004/20261004_190000_BRP.edf", True)]
    assert _open(tmp_path, "20261004/20261004_190000_BRP.edf")[1]["samples"] == 1000


@pytest.mark.parametrize("left", [b"", b"x" * 300])
def test_a_file_that_states_no_record_is_written_again(tmp_path, left):
    """A power cut can empty the two files together. There is nothing in them to keep."""
    name = _names(_run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 80))]))[0]
    path = tmp_path / "out" / "DATALOG" / name
    good = _tree(tmp_path)
    path.write_bytes(left)
    path.with_suffix(".json").write_bytes(b"")
    res = A.write_store(str(tmp_path / "s"), str(tmp_path / "out"))
    assert res["problems"] == [f"{DAY}190000_BRP.json: the sidecar does not read"]
    assert [f["new"] for f in res["files"]] == [True] and _tree(tmp_path) == good


def test_the_extent_from_the_header_needs_a_name_with_a_time_and_a_record(tmp_path):
    name = _names(_run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 80))]))[0]
    raw = (tmp_path / "out" / "DATALOG" / name).read_bytes()
    other = tmp_path / "note.edf"
    other.write_bytes(raw)
    assert A._header_extent(other) is None
    none = tmp_path / "20261003_190000_BRP.edf"
    none.write_bytes(raw[:236] + b"0       " + raw[244:])
    assert A._header_extent(none) is None


def test_the_data_is_on_the_disk_before_the_name_is(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(A.os, "fsync", lambda fd: calls.append(("fsync", A.os.fstat(fd).st_size)))
    real = A.os.replace
    monkeypatch.setattr(A.os, "replace", lambda a, b: (calls.append(("rename", b.name)), real(a, b))[1])
    assert A._publish(tmp_path / "d" / "x.edf", b"12345") is True
    assert calls == [("fsync", 5), ("rename", "x.edf")]


# ── a block that no EDF of this layout can hold ────────────────────────────────────────────────


@pytest.mark.parametrize(
    "block, reason",
    [
        ({}, None),
        ({"interval_ms": 4000}, None),
        ({"interval_ms": 5000}, "a record of 4 s holds no whole number of 5000 ms samples"),
        ({"interval_ms": 3000}, "a record of 4 s holds no whole number of 3000 ms samples"),
        ({"scale": 0.0}, "the header cannot state the scale 0"),
        ({"scale": 1e304, "values": [1e304]}, "the header cannot state the scale 1e+304"),
        ({"scale": float("inf"), "values": [float("nan")]}, "the header cannot state the scale inf"),
        # -32768 x 2e-5 is "-0.65536", which is 8 characters; one decade less is cut
        ({"scale": 2e-5, "values": [2e-5]}, None),
        ({"scale": 2e-6, "values": [2e-6]}, "the header cannot state the scale 2e-06"),
        ({"values": [-327.68, 327.67]}, None),
        ({"values": [0.0, 327.68]}, "a sample does not fit 16 bits"),
        ({"values": [-327.69, 0.0]}, "a sample does not fit 16 bits"),
        ({"scale": 1.0, "values": [32767.5]}, "a sample does not fit 16 bits"),
        ({"scale": 1.0, "values": [-32768.5]}, "a sample does not fit 16 bits"),
    ],
)
def test_a_block_that_the_layout_cannot_hold_has_a_reason(block, reason):
    assert A.unfit({"interval_ms": 160, "scale": 0.01, "values": [0.0], **block}) == reason


def test_a_refused_block_is_named_and_the_rest_is_written(tmp_path):
    """It stops nothing else: not the other block, not the other signal, and not a file that grows."""
    _run(tmp_path, [(FLOW, _signal(FLOW, NIGHT, 80)), (MASK, _outer(19, NIGHT, 3000, [1] * 40, PARAMS))])
    zero = _outer(20, NIGHT, 2000, [1] * 40, (0, -2, -100, 150, 8, 2))
    _add(tmp_path, LEAK, zero)
    res = _add(tmp_path, FLOW, _signal(FLOW, NIGHT + 80_000, 80, at=500))
    assert res["problems"] == [
        f"{MASK} block at {NIGHT}: a record of 4 s holds no whole number of 3000 ms samples",
        f"{LEAK} block at {NIGHT}: the header cannot state the scale 0",
    ]
    assert [(f["file"], f["new"], f["signals"]) for f in res["files"]] == [
        (f"{DAY}190000_BRP.edf", True, ["Flow.160ms"])
    ]
    assert res["samples"] == {
        FLOW: {"read": 1000, "written": 1000},
        **{s: {"read": 0, "written": 0} for s in (MASK, INSP, LEAK)},
    }


# ── two rounds that overlap ──────────────────────────────────────────────────────────────────────────
def test_two_rounds_that_overlap_are_named_with_the_samples_left_out(tmp_path):
    """The second round starts 100 s before the first one ends. One of the two fills these 100 s, and the
    50 samples of the other one reached no file with no word about it."""
    res = _run(tmp_path, [(LEAK, _signal(LEAK, NIGHT, 300)), (LEAK, _signal(LEAK, NIGHT + 200000, 300))])
    assert res["problems"] == [
        f"{LEAK} at {NIGHT + 200000}: two rounds overlap for 100000 ms, and 50 samples of the earlier one are in no file"
    ]
    assert res["samples"][LEAK] == {"read": 300, "written": 250}


def test_an_overlap_does_not_hold_back_a_better_file(tmp_path):
    """The overlap stays in the store for good, so it must not act as a round that did not read."""
    rounds = [(LEAK, _signal(LEAK, NIGHT, 300)), (LEAK, _signal(LEAK, NIGHT + 200000, 300))]
    (tmp_path / "before").mkdir()
    _run(tmp_path / "before", rounds[:1])
    (tmp_path / "before" / "out").rename(tmp_path / "out")
    res = _run(tmp_path, rounds)
    assert len(res["problems"]) == 1 and "two rounds overlap" in res["problems"][0]
    assert res["samples"][LEAK]["written"] == 250


def _r(start, end, step=2000):
    return {"signal": LEAK, "step": step, "start": start, "end": end}


@pytest.mark.parametrize(
    "found, want",
    [
        ([_r(0, 10000), _r(10000, 20000)], []),
        ([_r(0, 10000), _r(9999, 20000)], [(9999, 10000, 0)]),
        ([_r(0, 10000), _r(8000, 20000)], [(8000, 10000, 1)]),
        ([_r(0, 10000), _r(7999, 20001)], [(7999, 10000, 1)]),
        ([_r(0, 10000), _r(6001, 20001)], [(6001, 10000, 1)]),
        ([_r(8000, 20000), _r(0, 10000)], [(8000, 10000, 1)]),
        ([_r(0, 90000), _r(4000, 6000), _r(8000, 12000)], [(4000, 6000, 1), (8000, 12000, 2)]),
        ([_r(0, 10000, 5000), _r(0, 10000, 1000)], [(0, 10000, 2)]),
        ([_r(0, 90000), _r(7999, 8001)], [(7999, 8001, 1)]),
        # Two runs end together. The first one stays the run that the third one covers: it has a sample at 8000.
        ([_r(0, 10000), _r(5000, 10000), _r(7500, 8500)], [(5000, 10000, 2), (7500, 8500, 1)]),
    ],
    ids=[
        "none",
        "one ms",
        "one sample",
        "a phase",
        "a phase that skips one",
        "order",
        "inside",
        "same start",
        "shorter than one step",
        "same end",
    ],
)
def test_the_overlaps_of_one_signal(found, want):
    assert A.overlaps(found) == want


def test_two_signals_at_one_time_do_not_overlap(tmp_path):
    assert _run(tmp_path, [(s, _signal(s, NIGHT, 80)) for s in FIELD])["problems"] == []


@pytest.mark.parametrize("days, named", [(2, True), (1, False)])
def test_an_old_overlap_is_not_named_again_each_day(tmp_path, days, named):
    later = NIGHT + 36 * 3600000
    rounds = [(LEAK, NIGHT, 300), (LEAK, NIGHT + 200000, 300), (LEAK, later, 80)]
    rows = [("sum.bin", "Summary", _summary() + _summary(T0 + 86400000))]
    rows += [(f"{i}.bin", s, _signal(s, at, n)) for i, (s, at, n) in enumerate(rounds)]
    root = _store(tmp_path / "s", rows)
    monkey = datetime.fromtimestamp((later + 80000) / 1000, tz=timezone.utc)
    ledger = pathlib.Path(root, "cpap_spool_ledger.jsonl")
    lines = [json.loads(x) for x in ledger.read_text().splitlines()]
    ledger.write_text("".join(json.dumps({**x, "ts": monkey.isoformat()}) + "\n" for x in lines))
    got = A.write_store(root, str(tmp_path / "out"), days)["problems"]
    assert any("two rounds overlap" in x for x in got) is named


def test_the_overlaps_of_two_signals_are_both_named(tmp_path):
    rounds = [(s, _signal(s, NIGHT + at, 300)) for s in (LEAK, INSP) for at in (0, 200000)]
    got = [p for p in _run(tmp_path, rounds)["problems"] if "two rounds overlap" in p]
    assert sorted(p.split(" at ")[0] for p in got) == sorted([LEAK, INSP])


def test_an_overlap_at_the_exact_limit_of_the_days_is_named(tmp_path):
    day = 86400000
    rows = [("sum.bin", "Summary", _summary() + _summary(T0 + day))]
    rows += [(f"{i}.bin", LEAK, _signal(LEAK, NIGHT + at, 300)) for i, at in enumerate((0, 200000))]
    root = _store(tmp_path / "s", rows)
    ledger = pathlib.Path(root, "cpap_spool_ledger.jsonl")
    newest = datetime.fromtimestamp((NIGHT + 200000 + day) / 1000, tz=timezone.utc).isoformat()
    lines = [json.loads(x) for x in ledger.read_text().splitlines()]
    ledger.write_text("".join(json.dumps({**x, "ts": newest}) + "\n" for x in lines))
    got = A.write_store(root, str(tmp_path / "out"), 1)["problems"]
    assert [p for p in got if "two rounds overlap" in p]


@pytest.mark.parametrize("ms, free", [(79_000, True), (78_000, False), (-79_000, True), (-78_000, False)])
def test_a_torn_file_that_shares_one_second_holds_nothing_back(tmp_path, ms, free):
    """Both headers are rounded to a second, so one shared second says nothing. Two of them do."""
    torn = _names(_run(tmp_path, [(FLOW, _signal(FLOW, NIGHT + ms, 80))]))[0]
    (tmp_path / "out" / "DATALOG" / torn).with_suffix(".json").write_bytes(b"")
    rows = [("sum.bin", "Summary", _summary()), ("0.bin", FLOW, _signal(FLOW, NIGHT, 80))]
    res = A.write_store(_store(tmp_path / "other", rows), str(tmp_path / "out"))
    assert (_names(res) == [f"{DAY}190000_BRP.edf"]) is free


def test_each_torn_file_that_holds_a_file_back_is_named(tmp_path):
    _run(tmp_path, [(FLOW, _signal(FLOW, NIGHT + at, 80)) for at in (0, 160_000)])
    for side in (tmp_path / "out" / "DATALOG").glob("*/*.json"):
        side.write_bytes(b"")
    rows = [("sum.bin", "Summary", _summary()), ("0.bin", FLOW, _signal(FLOW, NIGHT, 400))]
    res = A.write_store(_store(tmp_path / "other", rows), str(tmp_path / "out"))
    both = "20261003_190000_BRP.edf, 20261003_190240_BRP.edf"
    assert f"{DAY}190000_BRP.edf: not written, because {both} has a sidecar that does not read" in res["problems"]
