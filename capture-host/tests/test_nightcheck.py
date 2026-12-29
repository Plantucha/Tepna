# tepna-capture — tests/test_nightcheck.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`nightcheck.py` — the nine morning criteria of NIGHTCHECK-2026-11-01-BRIEF §2, each over synthetic
input, and each verdict validated by both halves of the contract.

The check ran box-local for a month and no fixture could reach it (§5 open item 1). These are the
fixtures: a journal row list, a sidecar written into `tmp_path`, a watchdog line, a file stat. Every
status branch of every check has one, because a status nothing reaches is a status nobody can trust.
"""

import builtins
import datetime as dt
import json
import os
import subprocess
import sys

import pytest

import nightcheck as nc
import verdict
from tests.test_verdict import js_validate

T0, T1 = nc.night_window("2026-11-01")


def at(hour, minute, second=0):
    """A floating stamp inside the window: the night date before 18:00 rolls to the next day."""
    day = T0.date() if hour >= nc.WINDOW_START_HOUR else T1.date()
    return dt.datetime.combine(day, dt.time(hour, minute, second))


RING = nc.Device("ring", "Wellue O2Ring-S", "AA:BB:CC:DD:EE:01")
H10 = nc.Device("H10", "Polar H10 ABCD1234", "AA:BB:CC:DD:EE:02")
SENSE = nc.Device("Sense", "Polar Sense EFGH5678", "AA:BB:CC:DD:EE:03")
DEVICES = [RING, H10, SENSE]
# check 9 with no occurrence number above 8: each timeout has its line
NO_HIDDEN = {"not_placed": 0, "lower_bound": False, "start_known": True}


def sidecar(label, deltas, rows=None):
    """A Sidecar record straight from its fields — check 1 and 2 are pure over these."""
    return nc.Sidecar(
        f"/x/{label}_RADIOCLOCK.csv", label, rows if rows is not None else len(deltas), "18:00", "05:00", list(deltas)
    )


def tight(n=30):
    """Frame-change deltas well inside the 2 ms radio band."""
    return [0.1 * ((i % 5) - 2) for i in range(n)]


def wide(n=30):
    """Frame-change deltas far outside it."""
    return [100.0 * ((i % 5) - 2) for i in range(n)]


def both_halves(obj):
    """Validate one verdict under the Python contract and under verdict.js."""
    verdict.validate(obj)
    res = js_validate(obj)
    assert res["ok"], res["errors"]
    return obj


# ── labels, scrubbing and the roster ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "name,label",
    [
        ("Wellue O2Ring-S", "ring"),
        ("Polar H10 ABCD1234", "H10"),
        ("Polar Sense EFGH5678", "Sense"),
        ("Muse S Athena", "device"),
    ],
)
def test_a_configured_name_maps_to_its_short_label_and_an_unknown_one_to_device(name, label):
    assert nc.label_for_name(name) == label


def test_the_roster_comes_from_the_config_and_an_absent_one_names_no_device():
    assert nc.devices_from_config(None) == []
    assert nc.devices_from_config({}) == []
    assert nc.devices_from_config({"devices": None}) == []
    got = nc.devices_from_config(
        {"devices": [{"name": "Polar H10 x", "address": "aa:bb:cc:dd:ee:02"}, {}, {"name": "Wellue O2Ring-S"}]}
    )
    assert got == [
        nc.Device("H10", "Polar H10 x", "AA:BB:CC:DD:EE:02"),
        nc.Device("device", "", ""),
        nc.Device("ring", "Wellue O2Ring-S", ""),
    ]


def test_scrub_replaces_every_address_name_serial_and_the_root_before_anything_is_written():
    text = (
        "Wellue O2Ring-S at AA:BB:CC:DD:EE:01 and AA-BB-CC-DD-EE-01, "
        "stranger 11:22:33:44:55:66, file Polar_ABCD1234_ECG.txt, serial DEADBEEF, under /srv/tepna/captures"
    )
    out = nc.scrub(text, DEVICES)
    assert "AA:BB:CC:DD:EE:01" not in out and "AA-BB-CC-DD-EE-01" not in out
    assert "Wellue O2Ring-S" not in out and out.count("ring") >= 2
    assert "11:22:33:44:55:66" not in out and "<addr>" in out
    assert "DEADBEEF" not in out and "ABCD1234" not in out and "<serial>" in out
    assert "/srv/tepna" not in out and "<root>" in out


def test_scrub_leaves_a_device_with_neither_name_nor_address_alone():
    assert nc.scrub("plain text", [nc.Device("device", "", "")]) == "plain text"


@pytest.mark.parametrize(
    "text,label",
    [
        ("O2Ring powered off", "ring"),
        ("H10 connected", "H10"),
        ("Verity Sense op", "Sense"),
        ("Polar Sense EFGH5678 wrote", "Sense"),
        ("link to aa:bb:cc:dd:ee:02 lost", "H10"),
        ("file AA-BB-CC-DD-EE-02.txt", "H10"),
        ("nothing in here", None),
    ],
)
def test_label_of_names_the_device_a_line_is_about_or_nothing(text, label):
    assert nc.label_of(text, DEVICES) == label


def test_label_of_falls_through_a_device_the_config_gave_neither_name_nor_address():
    assert nc.label_of("some line", [nc.Device("device", "", ""), nc.Device("H10", "", "")]) is None


def test_a_configured_name_carrying_no_family_word_is_still_matched_by_name():
    """Every family word in `_TEXT_LABELS` is checked first, so the by-name arm is only reachable for a
    device whose name holds none of them — the headband, for one."""
    muse = nc.Device("device", "Muse S Athena", "AA:BB:CC:DD:EE:04")
    assert nc.label_of("Muse S Athena woke", [muse]) == "device"
    assert nc.label_of("aa:bb:cc:dd:ee:04 woke", [muse]) == "device"


def test_only_the_polar_devices_are_worn_for_the_sidecar_checks_and_never_twice():
    assert nc.worn_labels([RING, H10, SENSE, H10]) == ["H10", "Sense"]
    assert nc.worn_labels([RING]) == []


def test_an_address_is_looked_up_by_label_and_is_empty_when_the_config_gives_none():
    assert nc.address_of(DEVICES, "H10") == "AA:BB:CC:DD:EE:02"
    assert nc.address_of(DEVICES, "Muse") == ""


def test_the_window_runs_18_00_to_07_30_the_next_day_as_floating_civil_time():
    t0, t1 = nc.night_window("2026-11-01")
    assert (t0.isoformat(), t1.isoformat()) == ("2026-11-01T18:00:00", "2026-11-02T07:30:00")
    assert nc.window_hours(t0, t1) == 13
    assert t0.tzinfo is None and t1.tzinfo is None  # floating, never an instant


def test_the_window_is_identical_under_a_changed_tz(monkeypatch):
    first = nc.night_window("2026-11-01")
    monkeypatch.setenv("TZ", "Pacific/Kiritimati")
    assert nc.night_window("2026-11-01") == first


# ── readers ─────────────────────────────────────────────────────────────────────────────────────────


def test_a_journal_line_without_a_stamp_is_dropped_rather_than_given_one():
    text = (
        "2026-11-01T22:10:05.123456+01:00 vigil tepna[7]: H10 connected\n"
        "-- Boot 1234 --\n"
        "2026-11-02T05:40:00.000001-0500 vigil tepna[7]: H10 gone\n"
    )
    rows = nc.parse_journal(text)
    assert [m for _, m in rows] == ["tepna[7]: H10 connected", "tepna[7]: H10 gone"]
    assert rows[0][0] == dt.datetime(2026, 11, 1, 22, 10, 5, 123456)
    assert rows[0][0].tzinfo is None


class FakeRun:
    """A recording `subprocess.run` double: the argv is the thing under test."""

    def __init__(self, stdout):
        self.stdout, self.argv, self.kw = stdout, None, None

    def __call__(self, argv, **kw):
        self.argv, self.kw = list(argv), dict(kw)
        return self

    @property
    def returncode(self):
        return 0


def test_the_journal_is_read_for_the_window_for_named_units_or_for_the_whole_system():
    runner = FakeRun("2026-11-01T22:10:05.123456+01:00 vigil x: hi\n")
    rows = nc.read_journal(T0, T1, ["tepna-capture"], runner=runner)
    assert [m for _, m in rows] == ["x: hi"]
    assert runner.argv[:4] == ["journalctl", "--no-pager", "-o", "short-iso-precise"]
    assert runner.argv[-2:] == ["-u", "tepna-capture"]
    assert "2026-11-01 18:00:00" in runner.argv and "2026-11-02 07:30:00" in runner.argv
    assert runner.kw == {"capture_output": True, "text": True, "timeout": 120}
    whole = FakeRun(ROW)
    assert [m for _, m in nc.read_journal(T0, T1, (), runner=whole)] == ["x: hi"]
    assert "-u" not in whole.argv


ROW = "2026-11-01T22:10:05.123456+01:00 vigil x: hi\n"


@pytest.mark.parametrize(
    "stdout, why",
    [
        ("-- No entries --\n", "journalctl found no entry in the window"),
        ("", "journalctl printed no stamped row"),
        ("a line with no stamp\n", "journalctl printed no stamped row"),
    ],
)
def test_a_journal_window_with_no_row_is_unread_not_an_empty_night(stdout, why):
    # Changed on purpose (Tern HXT-28): this pinned `[]`, and check 9 then gave PASS.
    with pytest.raises(nc.Unread) as got:
        nc.read_journal(T0, T1, ["tepna-capture"], runner=FakeRun(stdout))
    assert str(got.value) == why


class FailRun:
    """A `subprocess.run` double that exits non-zero, or raises the exception it carries."""

    def __init__(self, returncode=1, raises=None):
        self.returncode, self.raises, self.stdout = returncode, raises, ""

    def __call__(self, argv, **kw):
        if self.raises is not None:
            raise self.raises
        return self


def test_a_journal_read_that_returned_no_output_stream_is_unread_not_an_empty_night():
    # Changed on purpose (Tern HXT-22): this pinned `[]`, and an empty list let check 9 PASS every hour.
    with pytest.raises(nc.Unread, match="^journalctl returned no output stream$"):
        nc.read_journal(T0, T1, (), runner=FakeRun(None))


@pytest.mark.parametrize(
    "runner, why",
    [
        (FailRun(returncode=1), "journalctl exited 1"),
        (FailRun(returncode=-15), "journalctl exited -15"),
        (FailRun(raises=FileNotFoundError("journalctl")), "journalctl did not run (FileNotFoundError)"),
        (FailRun(raises=subprocess.TimeoutExpired("journalctl", 120)), "journalctl did not run (TimeoutExpired)"),
    ],
)
def test_a_journal_read_that_failed_is_unread_and_names_how(runner, why):
    with pytest.raises(nc.Unread) as got:
        nc.read_journal(T0, T1, ["tepna-capture"], runner=runner)
    assert str(got.value) == why


def test_a_night_is_its_own_date_folder_and_the_next_days_because_it_crosses_midnight():
    assert nc.night_folders("/srv/tepna", "2026-11-01") == [
        "/srv/tepna/captures/2026-11-01",
        "/srv/tepna/captures/2026-11-02",
    ]


def _touch(path, text="x", when=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    if when is not None:
        stamp = when.timestamp()
        os.utime(path, (stamp, stamp))
    return path


def test_only_files_whose_last_write_falls_inside_the_window_are_read(tmp_path):
    root = str(tmp_path)
    folders = nc.night_folders(root, "2026-11-01")
    inside = _touch(os.path.join(folders[0], "a_RADIOCLOCK.csv"), when=at(22, 0))
    _touch(os.path.join(folders[0], "before_RADIOCLOCK.csv"), when=at(18, 0) - dt.timedelta(hours=4))
    after = _touch(os.path.join(folders[1], "b_RADIOCLOCK.csv"), when=at(6, 0))
    _touch(os.path.join(folders[1], "late_RADIOCLOCK.csv"), when=T1 + dt.timedelta(hours=2))
    assert nc.night_files(folders, "*_RADIOCLOCK.csv", T0, T1) == sorted([inside, after])


SIDECAR_HEADER = "host_us;anchor_us;last_sensor_ns"


def test_a_sidecar_read_counts_rows_keeps_the_first_and_last_stamp_and_the_frame_change_deltas(tmp_path):
    path = _touch(
        str(tmp_path / "H10_RADIOCLOCK.csv"),
        "\n".join(
            [
                SIDECAR_HEADER,
                "1000;2000;3000000",  # first frame change: 3000000/1e6 - 2000/1e3 = 1.0 ms
                "1100;2100;3000000",  # same sensor stamp: no new frame
                "1200;2500;4000000",  # 4.0 - 2.5 = 1.5 ms
                "1300;;5000000",  # no anchor: not measured, contributes nothing (§∅)
                "1400;2600;",  # no sensor stamp either
                "1500;2700;not-a-number",  # unparseable: skipped, never defaulted to 0
                "1600",  # a short row: counted, but carries no delta
            ]
        )
        + "\n",
    )
    s = nc.read_sidecar(path, "H10")
    assert (s.label, s.rows, s.first, s.last) == ("H10", 7, "1000", "1600")
    assert s.deltas == pytest.approx([1.0, 1.5])


def test_a_sidecar_with_only_a_header_reads_no_rows_and_an_empty_one_no_fields(tmp_path):
    header_only = nc.read_sidecar(_touch(str(tmp_path / "a.csv"), SIDECAR_HEADER + "\n"), "H10")
    assert (header_only.rows, header_only.first, header_only.deltas) == (0, None, [])
    empty = nc.read_sidecar(_touch(str(tmp_path / "b.csv"), ""), "H10")
    assert (empty.rows, empty.first, empty.deltas) == (0, None, [])


def test_a_sidecar_the_config_cannot_name_is_labelled_device_not_guessed(tmp_path):
    p = _touch(str(tmp_path / "stranger_RADIOCLOCK.csv"), SIDECAR_HEADER + "\n1;2;3\n")
    q = _touch(str(tmp_path / "AA-BB-CC-DD-EE-02_RADIOCLOCK.csv"), SIDECAR_HEADER + "\n1;2;3\n")
    assert [s.label for s in nc.read_sidecars([p, q], DEVICES)] == ["device", "H10"]


def test_a_stream_file_carries_its_label_size_and_last_write(tmp_path):
    p = _touch(str(tmp_path / "Polar_H10_ABCD1234_ECG.txt"), "abcde", when=at(5, 44))
    q = _touch(str(tmp_path / "stranger.txt"), "ab", when=at(5, 45))
    stats = nc.read_file_stats([p, q], DEVICES)
    assert [(s.label, s.size) for s in stats] == [("H10", 5), ("device", 2)]
    assert stats[0].mtime == at(5, 44)


def test_an_absent_watchdog_log_is_no_lines_and_never_a_restart(tmp_path):
    assert nc.read_watchdog(str(tmp_path)) == []
    _touch(os.path.join(str(tmp_path), "captures", "watchdog.log"), "one\ntwo\n")
    assert nc.read_watchdog(str(tmp_path)) == ["one", "two"]


def test_a_watchdog_log_the_box_wrote_but_this_run_cannot_read_is_unread_not_no_restart(tmp_path):
    os.makedirs(os.path.join(str(tmp_path), "captures", "watchdog.log"))  # IsADirectoryError: an OSError, not absence
    with pytest.raises(nc.Unread, match=r"^the watchdog log did not read \(IsADirectoryError\)$"):
        nc.read_watchdog(str(tmp_path))
    bad = tmp_path / "bin"
    os.makedirs(bad / "captures")
    (bad / "captures" / "watchdog.log").write_bytes(b"\xff\xfe restart\n")
    with pytest.raises(nc.Unread, match=r"^the watchdog log did not read \(UnicodeDecodeError\)$"):
        nc.read_watchdog(str(bad))


@pytest.mark.parametrize(
    "name, text, why",
    [
        ("nope.yaml", None, "the config did not read (FileNotFoundError)"),
        ("bad.yaml", "devices: [\n  - name: x\n :::\n", "the config did not read (ParserError)"),
        ("bin.yaml", b"\xff\xfe", "the config did not read (UnicodeDecodeError)"),
        ("list.yaml", "- a\n- b\n", "the config holds a list, not a mapping"),
        ("empty.yaml", "", "the config holds a NoneType, not a mapping"),
    ],
)
def test_an_unreadable_or_malformed_config_is_unread_rather_than_an_empty_roster(tmp_path, name, text, why):
    # Changed on purpose (Tern HXT-22): these pinned `None`, which became a roster of no device.
    path = tmp_path / name
    if isinstance(text, bytes):
        path.write_bytes(text)
    elif text is not None:
        path.write_text(text, encoding="utf-8")
    with pytest.raises(nc.Unread) as got:
        nc.read_config(str(path))
    assert str(got.value) == why


def test_a_readable_config_still_returns_its_mapping(tmp_path):
    good = _touch(str(tmp_path / "ok.yaml"), "devices:\n  - name: Polar H10 x\n    address: aa:bb:cc:dd:ee:02\n")
    assert nc.read_config(good) == {"devices": [{"name": "Polar H10 x", "address": "aa:bb:cc:dd:ee:02"}]}


def test_collect_reads_the_box_once_and_drops_the_run_and_seam_sidecars_from_the_stream_census(tmp_path):
    root = str(tmp_path / "srv")
    folders = nc.night_folders(root, "2026-11-01")
    _touch(os.path.join(folders[0], "H10_RADIOCLOCK.csv"), SIDECAR_HEADER + "\n1;2;3\n", when=at(22, 0))
    # A sidecar the writer named by address carries no family word: only the config can label it, so
    # `collect` must hand the roster to the reader rather than let it guess.
    _touch(os.path.join(folders[0], "AA-BB-CC-DD-EE-01_RADIOCLOCK.csv"), SIDECAR_HEADER + "\n1;2;3\n", when=at(22, 0))
    _touch(os.path.join(folders[0], "Polar_H10_ABCD1234_ECG.txt"), "ecg", when=at(22, 1))
    _touch(os.path.join(folders[1], "ring_SPO2.dat"), "spo2", when=at(5, 0))
    _touch(os.path.join(folders[1], "Polar_H10_ABCD1234_PPGRUNS.txt"), "runs", when=at(5, 1))
    _touch(os.path.join(folders[1], "Polar_H10_ABCD1234_SEAMS.txt"), "seams", when=at(5, 2))
    _touch(os.path.join(root, "captures", "watchdog.log"), "line\n")
    cfg = _touch(
        str(tmp_path / "config.yaml"),
        "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n"
        "  - name: Wellue O2Ring-S\n    address: aa:bb:cc:dd:ee:01\n",
    )
    runner = FakeRun("2026-11-01T22:10:05.000001+01:00 vigil x: hi\n")
    got = nc.collect("2026-11-01", root=root, config=cfg, runner=runner)
    assert got.night == "2026-11-01" and (got.t0, got.t1) == (T0, T1)
    assert [d.label for d in got.devices] == ["H10", "ring"]
    assert [s.label for s in got.sidecars] == ["ring", "H10"]
    assert sorted(os.path.basename(f.path) for f in got.files) == ["Polar_H10_ABCD1234_ECG.txt", "ring_SPO2.dat"]
    assert got.watchdog == ["line"] and len(got.capture) == 1 and len(got.system) == 1


def test_collect_names_each_input_it_could_not_read_and_hands_the_checks_an_empty_stand_in(tmp_path):
    root = str(tmp_path / "srv")
    os.makedirs(os.path.join(root, "captures", "watchdog.log"))
    got = nc.collect("2026-11-01", root=root, config=str(tmp_path / "absent.yaml"), runner=FailRun(returncode=1))
    assert got.unread == (
        ("config", "the config did not read (FileNotFoundError)"),
        ("capture journal", "journalctl exited 1"),
        ("system journal", "journalctl exited 1"),
        ("watchdog log", "the watchdog log did not read (IsADirectoryError)"),
    )
    assert (got.devices, got.capture, got.system, got.watchdog) == ([], [], [], [])


def test_collect_over_a_box_that_read_whole_names_no_unread_input(tmp_path):
    cfg = _touch(str(tmp_path / "config.yaml"), "devices: []\n")
    got = nc.collect("2026-11-01", root=str(tmp_path / "srv"), config=cfg, runner=FakeRun(ROW))
    assert got.unread == () and got.watchdog == []


def test_collect_over_an_empty_journal_names_both_journals_unread_and_the_checks_not_run(tmp_path):
    cfg = _touch(str(tmp_path / "config.yaml"), "devices: []\n")
    got = nc.collect("2026-11-01", root=str(tmp_path / "srv"), config=cfg, runner=FakeRun("-- No entries --\n"))
    why = "journalctl found no entry in the window"
    assert got.unread == (("capture journal", why), ("system journal", why))
    assert got.capture == [] and got.system == []
    status = {v["gate"]: (v["status"], v["reason"]) for v, _ in nc.run(got)}
    both = f"the capture journal did not read: {why}; the system journal did not read: {why}"
    assert status["nightcheck-h10-connect-rate"] == ("NOT_RUN", both)
    assert status["nightcheck-update-restart"] == ("NOT_RUN", f"the system journal did not read: {why}")


def test_collect_reads_the_capture_journal_by_its_unit_and_the_system_journal_whole(tmp_path):
    """The capture checks read only the capture daemon's lines; the system checks read every unit."""
    calls = []

    def runner(argv, **kw):
        calls.append(list(argv))
        return FakeRun(ROW)

    cfg = _touch(str(tmp_path / "config.yaml"), "devices: []\n")
    got = nc.collect("2026-11-01", root=str(tmp_path / "srv"), config=cfg, runner=runner)
    assert got.unread == ()
    units = [[a[i + 1] for i, x in enumerate(a) if x == "-u"] for a in calls]
    assert units == [["tepna-capture"], []]


def test_run_refuses_a_needs_table_that_does_not_cover_every_check(monkeypatch):
    """A NEEDS row short would leave the last check unguarded by its unread inputs, so `run` raises."""
    monkeypatch.setattr(nc, "NEEDS", nc.NEEDS[:-1])
    with pytest.raises(ValueError):
        nc.run(nc.sample_inputs())


def _gates_and_status(checks):
    return [(v["gate"], v["status"]) for v, _ in checks]


def test_every_check_that_needs_an_unread_input_is_not_run_and_names_it():
    inp = nc.sample_inputs()._replace(unread=(("capture journal", "journalctl exited 1"),))
    whole = nc.run(nc.sample_inputs())
    got = nc.run(inp)
    needs_capture = {2, 3, 4, 6, 8}
    for i, ((v, lines), (w, wlines)) in enumerate(zip(got, whole)):
        assert v["gate"] == w["gate"]
        if i in needs_capture:
            assert v["status"] == "NOT_RUN" and v["result"] is None
            assert v["reason"] == "the capture journal did not read: journalctl exited 1"
            assert v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
            assert v["criterion"] == w["criterion"]
            assert lines == ["- not run: the capture journal did not read: journalctl exited 1"]
            both_halves(v)
        else:
            # The two runs read the clock one after the other, so `at` can differ by a second.
            assert ({**v, "at": w["at"]}, lines) == (w, wlines)


@pytest.mark.parametrize(
    "name, not_run",
    [
        ("config", {0, 1, 5, 6, 8}),
        ("RADIOCLOCK sidecars", {0, 1}),
        ("system journal", {2, 7, 8}),
        ("watchdog log", {6}),
        ("an input no check reads", set()),
    ],
)
def test_each_unread_input_stops_exactly_the_checks_that_judge_it(name, not_run):
    got = nc.run(nc.sample_inputs()._replace(unread=((name, "x"),)))
    assert {i for i, (v, _) in enumerate(got) if v["status"] == "NOT_RUN"} - _sample_not_run() == not_run


def _sample_not_run():
    return {i for i, (v, _) in enumerate(nc.run(nc.sample_inputs())) if v["status"] == "NOT_RUN"}


def test_a_check_needing_two_unread_inputs_names_both_in_the_order_they_were_read():
    unread = (("config", "the config holds a list, not a mapping"), ("capture journal", "journalctl exited 1"))
    v, _ = nc.run(nc.sample_inputs()._replace(unread=unread))[8]
    assert v["reason"] == (
        "the config did not read: the config holds a list, not a mapping; "
        "the capture journal did not read: journalctl exited 1"
    )


def test_the_report_lists_the_inputs_the_box_did_not_read_and_omits_the_list_when_all_read():
    inp = nc.sample_inputs()._replace(unread=(("watchdog log", "the watchdog log did not read (PermissionError)"),))
    text = nc.report(inp, nc.run(inp), "now")
    assert "Inputs the box did not read:\n- watchdog log: the watchdog log did not read (PermissionError)\n" in text
    whole = nc.sample_inputs()
    assert "did not read" not in nc.report(whole, nc.run(whole), "now")


# ── check 1 · the sidecar census ────────────────────────────────────────────────────────────────────


def test_check1_is_not_applicable_when_the_config_lists_no_polar_device():
    v, lines = nc.check_radioclock_census([], [RING])
    assert v["status"] == "NOT_APPLICABLE" and v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert v["result"] is None and "no Polar device" in v["reason"]
    assert lines == ["- no RADIOCLOCK sidecar in the night folders"]
    both_halves(v)


def test_check1_counts_devices_not_files_so_the_denominator_matches_its_own_criterion():
    v, _ = nc.check_radioclock_census([sidecar("H10", tight()), sidecar("H10", tight())], DEVICES)
    assert v["status"] == "SHORTFALL"
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}  # two files, one device
    assert v["criterion"]["threshold"] == 2 and v["criterion"]["unit"] == "devices"
    assert v["result"] == {"devices": ["H10"], "files": 2}
    assert "Sense" in v["reason"]
    both_halves(v)


def test_check1_is_not_run_when_the_night_folders_hold_no_sidecar_at_all():
    v, lines = nc.check_radioclock_census([], DEVICES)
    assert v["status"] == "NOT_RUN" and v["population"]["eligible"] == 2 and v["result"] is None
    assert v["reason"] == "no RADIOCLOCK sidecar in the night folders" and len(lines) == 1
    both_halves(v)


def test_check1_counts_a_sidecar_with_no_rows_as_no_sidecar_for_that_device():
    v, lines = nc.check_radioclock_census([sidecar("H10", tight()), sidecar("Sense", [], rows=0)], DEVICES)
    assert v["status"] == "SHORTFALL" and v["population"]["checked"] == 1
    assert lines == ["- H10: 30 rows, 18:00 → 05:00", "- Sense: 0 rows, 18:00 → 05:00"]
    both_halves(v)


def test_check1_passes_when_every_polar_device_has_a_sidecar_with_rows():
    v, _ = nc.check_radioclock_census([sidecar("H10", tight()), sidecar("Sense", tight())], DEVICES)
    assert v["status"] == "PASS" and v["reason"] is None
    assert v["population"] == {"checked": 2, "eligible": 2, "excluded": 0}
    both_halves(v)


# ── check 2 · the radio-anchor spread ───────────────────────────────────────────────────────────────


def test_the_spread_refuses_below_the_window_the_running_median_needs():
    assert nc.anchor_spread(tight(nc.MEDIAN_WIDTH - 1)) is None
    assert nc.anchor_spread(tight(nc.MEDIAN_WIDTH)) is not None


def test_the_spread_thins_its_centres_on_a_long_night_and_keeps_the_window_21_wide():
    assert nc.anchor_spread(tight(20021)) == pytest.approx(nc.anchor_spread(tight(30)), abs=0.2)


@pytest.mark.parametrize(
    "spread,band", [(0.0, "radio"), (1.999, "radio"), (2.0, "jitter-aid"), (50.0, "jitter-aid"), (50.001, "ignore")]
)
def test_the_bands_are_the_radio_clock_sidecar_bands_and_two_ms_is_not_a_radio_clock(spread, band):
    assert nc.band_of(spread) == band


def test_check2_is_not_applicable_without_a_polar_sidecar_and_says_the_ring_carries_no_device_clock():
    v, lines = nc.check_radio_anchor_spread([sidecar("ring", tight())])
    assert v["status"] == "NOT_APPLICABLE" and v["result"] is None
    assert lines == ["- ring: no device sensor clock in its rows — not judged"]
    v2, lines2 = nc.check_radio_anchor_spread([])
    assert v2["status"] == "NOT_APPLICABLE" and lines2 == ["- no sidecar to judge"]
    both_halves(v)
    both_halves(v2)


def test_check2_is_not_run_when_no_polar_device_reached_the_21_rows_the_median_needs():
    v, lines = nc.check_radio_anchor_spread([sidecar("H10", tight(5))])
    assert v["status"] == "NOT_RUN" and v["result"] is None
    assert "21" in v["reason"] and lines == ["- H10: 5 frame-change rows — below the 21 the median needs"]
    both_halves(v)


def test_check2_passes_inside_the_radio_band_and_pools_every_sidecar_of_one_device():
    v, lines = nc.check_radio_anchor_spread(
        [sidecar("H10", tight(25)), sidecar("H10", tight(25)), sidecar("Sense", tight())]
    )
    assert v["status"] == "PASS" and v["reason"] is None
    assert v["result"]["devices"]["H10"]["n"] == 50 and v["result"]["devices"]["H10"]["band"] == "radio"
    assert v["population"] == {"checked": 2, "eligible": 2, "excluded": 0}
    assert any("n=50" in ln for ln in lines)
    both_halves(v)


def test_check2_fails_when_one_device_reads_outside_the_band_and_the_other_inside():
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", tight()), sidecar("Sense", wide())])
    assert v["status"] == "FAIL" and "radio band" in v["reason"]
    assert v["result"]["devices"]["Sense"]["band"] == "ignore"
    assert v["criterion"] == {
        "name": "polar_devices_outside_the_radio_band",
        "threshold": 0,
        "unit": "devices",
        "direction": "lte",
    }
    both_halves(v)


def test_check2_is_a_shortfall_for_a_polar_device_whose_rows_were_too_few_to_judge():
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", tight()), sidecar("Sense", tight(4))])
    assert (v["status"], v["reason"]) == ("SHORTFALL", "no judgement for ['Sense']")
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert (v["result"]["eligible"], v["result"]["unjudged"]) == (["H10", "Sense"], ["Sense"])
    both_halves(v)


# ── check 3 · the quiet restart ─────────────────────────────────────────────────────────────────────


def test_check3_is_not_applicable_when_the_daemon_never_started_in_the_window():
    v, lines = nc.check_quiet_restart([], [])
    assert v["status"] == "NOT_APPLICABLE" and v["result"] is None
    assert lines == ["- `sensor offline` alerts in the whole window: 0"]
    both_halves(v)


def test_check3_passes_when_a_start_sends_no_offline_alert_within_ten_minutes():
    system = [(at(21, 0), f"systemd[1]: {nc.MARK_DAEMON_START}.")]
    capture = [(at(21, 30), f"tepna: {nc.MARK_OFFLINE_ALERT}")]  # 30 min later: not this start's
    v, lines = nc.check_quiet_restart(capture, system)
    assert v["status"] == "PASS" and v["result"] == {"starts": 1, "loud_starts": 0}
    assert lines[0].endswith("0 `sensor offline` alert(s) within 10 min")
    assert lines[-1].endswith(": 1")
    both_halves(v)


def test_check3_fails_when_a_start_is_followed_by_an_offline_alert_inside_ten_minutes():
    system = [(at(21, 0), nc.MARK_DAEMON_START), (at(23, 0), nc.MARK_DAEMON_START)]
    capture = [(at(21, 9), nc.MARK_OFFLINE_ALERT)]
    v, _ = nc.check_quiet_restart(capture, system)
    assert v["status"] == "FAIL" and v["result"] == {"starts": 2, "loud_starts": 1}
    assert v["population"] == {"checked": 2, "eligible": 2, "excluded": 0}
    both_halves(v)


# ── check 4 · an idle-off inside a pull ─────────────────────────────────────────────────────────────


def test_a_pull_still_open_at_the_window_edge_closes_no_span():
    assert nc.pull_spans([(at(22, 0), nc.MARK_PULL_OPEN)]) == []
    assert nc.pull_spans([(at(22, 0), nc.MARK_PULL_CLOSE[0])]) == []  # a close with nothing open
    assert nc.pull_spans(
        [(at(22, 0), nc.MARK_PULL_OPEN), (at(22, 5), nc.MARK_PULL_CLOSE[1]), (at(23, 0), nc.MARK_PULL_CLOSE[0])]
    ) == [(at(22, 0), at(22, 5))]


def test_check4_is_not_applicable_when_no_pull_closed_in_the_window():
    v, lines = nc.check_idle_off_mid_pull([(at(22, 14), nc.MARK_IDLE_OFF)], DEVICES)
    assert v["status"] == "NOT_APPLICABLE" and v["result"] is None
    assert lines == ["- pulls: 0 · idle-off lines: 1 · inside a pull: 0"]
    both_halves(v)


def test_check4_ignores_an_idle_off_outside_every_pull():
    capture = [
        (at(22, 0), nc.MARK_PULL_OPEN),
        (at(22, 5), nc.MARK_PULL_CLOSE[0]),
        (at(23, 0), f"O2Ring {nc.MARK_IDLE_OFF}"),
    ]
    v, lines = nc.check_idle_off_mid_pull(capture, DEVICES)
    assert v["status"] == "PASS" and v["result"]["idle_off_inside"] == 0
    assert lines == ["- pulls: 1 · idle-off lines: 1 · inside a pull: 0"]
    both_halves(v)


def test_check4_passes_when_a_mid_pull_idle_off_sends_no_night_ended_alert():
    capture = [
        (at(22, 12), nc.MARK_PULL_OPEN),
        (at(22, 14), f"O2Ring {nc.MARK_IDLE_OFF}"),
        (at(22, 16), nc.MARK_PULL_CLOSE[0]),
        (at(23, 0), f"alert 'Tepna: {nc.MARK_NIGHT_ENDED}"),  # 46 min later: not this idle-off's
    ]
    v, lines = nc.check_idle_off_mid_pull(capture, DEVICES)
    assert v["status"] == "PASS" and v["result"] == {"pulls": 1, "idle_off_inside": 1, "false_alerts": 0}
    assert "ring idle-off inside a pull; night-ended alert after: False" in lines[0]
    both_halves(v)


def test_check4_fails_on_the_false_night_ended_the_residue_row_records():
    capture = [
        (at(22, 12), nc.MARK_PULL_OPEN),
        (at(22, 14), nc.MARK_IDLE_OFF),  # no device named: reported as `device`
        (at(22, 15), nc.MARK_NIGHT_ENDED),
        (at(22, 16), nc.MARK_PULL_CLOSE[0]),
    ]
    v, lines = nc.check_idle_off_mid_pull(capture, DEVICES)
    assert v["status"] == "FAIL" and v["result"]["false_alerts"] == 1
    assert "device idle-off" in lines[0] and "after: True" in lines[0]
    assert any("RESIDUE" in e for e in v["evidence"])
    both_halves(v)


# ── check 5 · the RTC push ──────────────────────────────────────────────────────────────────────────


def test_check5_is_not_run_when_the_window_holds_no_rtc_push():
    v, lines = nc.check_rtc_push_time([(at(22, 0), "something else")])
    assert v["status"] == "NOT_RUN" and v["result"] is None
    assert lines == ["- no RTC push in the window"]
    both_halves(v)


def test_check5_passes_when_the_pushed_stamp_equals_the_time_the_line_was_logged():
    v, lines = nc.check_rtc_push_time([(at(2, 5, 0), "ring: RTC pushed to host 2026-11-02 02:05:01")])
    assert v["status"] == "PASS" and v["result"] == {"pushes": 1, "off": 0}
    assert lines == ["- 02:05:00 pushed 02:05:01 (Δ +1 s)"]
    both_halves(v)


def test_check5_fails_on_the_pre_dst_offset_a_surviving_daemon_process_kept():
    capture = [
        (at(2, 5), "ring: RTC pushed to host 2026-11-02 02:05:00"),
        (at(5, 43, 5), "ring: RTC pushed to host 2026-11-02 06:43:05"),
    ]
    v, lines = nc.check_rtc_push_time(capture)
    assert v["status"] == "FAIL" and v["result"] == {"pushes": 2, "off": 1}
    assert lines[1] == "- 05:43:05 pushed 06:43:05 (Δ +3600 s)"
    both_halves(v)


# ── check 6 · the stream-file census ────────────────────────────────────────────────────────────────


def test_check6_is_not_run_when_no_stream_file_was_written_in_the_window():
    v, lines = nc.check_coverage_census([], DEVICES)
    assert v["status"] == "NOT_RUN" and v["result"] is None
    assert lines == ["- no stream file written in the window"]
    both_halves(v)


def test_check6_reports_each_streams_size_and_last_write_with_its_name_scrubbed():
    files = [
        nc.FileStat("/srv/tepna/captures/x/Polar_H10_ABCD1234_ECG.txt", "H10", 9_400_000, at(5, 44)),
        nc.FileStat("/srv/tepna/captures/x/ring_SPO2.dat", "ring", 1_200, at(5, 42)),
    ]
    v, lines = nc.check_coverage_census(files, [RING, H10])
    assert v["status"] == "PASS" and v["reason"] is None
    assert v["result"] == {
        "files": 2,
        "devices": ["H10", "ring"],
        "missing_devices": [],
        "empty_files": 0,
        "empty_devices": [],
    }
    assert v["population"] == {"checked": 2, "eligible": 2, "excluded": 0}
    assert v["criterion"] == {
        "name": "devices_with_a_stream_file",
        "threshold": 2,
        "unit": "devices",
        "direction": "gte",
    }
    assert lines[0] == "- H10 `Polar_H10_<serial>_ECG.txt`: 9,400,000 B, last write 11-02 05:44"
    both_halves(v)


def test_check6_is_a_shortfall_for_a_device_whose_only_stream_file_holds_0_bytes():
    files = [
        nc.FileStat("/srv/tepna/captures/x/Polar_H10_ABCD1234_ECG.txt", "H10", 9_400_000, at(5, 44)),
        nc.FileStat("/srv/tepna/captures/x/ring_SPO2.dat", "ring", 0, at(5, 42)),
    ]
    v, lines = nc.check_coverage_census(files, [RING, H10])
    assert (v["status"], v["reason"]) == ("SHORTFALL", "no stream file with bytes for ['ring']")
    assert v["result"] == {
        "files": 1,
        "devices": ["H10"],
        "missing_devices": ["ring"],
        "empty_files": 1,
        "empty_devices": ["ring"],
    }
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert lines[1] == "- ring `ring_SPO2.dat`: 0 B, last write 11-02 05:42 (empty)"
    both_halves(v)


def test_check6_fails_when_every_stream_file_in_the_window_holds_0_bytes():
    files = [
        nc.FileStat("/srv/tepna/captures/x/Polar_H10_ABCD1234_ECG.txt", "H10", 0, at(5, 44)),
        nc.FileStat("/srv/tepna/captures/x/ring_SPO2.dat", "ring", 0, at(5, 42)),
    ]
    v, lines = nc.check_coverage_census(files, [RING, H10])
    assert v["status"] == "FAIL" and v["reason"] == "all 2 stream file(s) in the window hold 0 bytes"
    assert v["result"] == {
        "files": 0,
        "devices": [],
        "missing_devices": ["ring", "H10"],
        "empty_files": 2,
        "empty_devices": ["H10", "ring"],
    }
    assert v["population"] == {"checked": 0, "eligible": 2, "excluded": 2}
    assert lines[0] == "- H10 `Polar_H10_<serial>_ECG.txt`: 0 B, last write 11-02 05:44 (empty)"
    both_halves(v)


def test_check6_counts_a_stream_file_of_exactly_1_byte_as_written():
    # The boundary: only 0 bytes is empty. A cut at `> 1` would call a 1-byte file empty.
    files = [nc.FileStat("/srv/tepna/captures/x/ring_SPO2.dat", "ring", 1, at(5, 42))]
    v, lines = nc.check_coverage_census(files, [RING])
    assert v["status"] == "PASS" and v["reason"] is None
    assert v["result"]["files"] == 1 and v["result"]["missing_devices"] == []
    assert v["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    assert lines == ["- ring `ring_SPO2.dat`: 1 B, last write 11-02 05:42"]
    both_halves(v)


# ── check 7 · the watchdog ──────────────────────────────────────────────────────────────────────────


def _fix(when, silent):
    return f"{when.isoformat()} FIXING (silent stream: {silent}) — restart"


def test_check7_is_not_applicable_without_a_watchdog_restart_in_the_window():
    lines_in = ["not a FIXING line at all", _fix(T0 - dt.timedelta(hours=3), "AA:BB:CC:DD:EE:02")]
    v, lines = nc.check_watchdog_false_restart(lines_in, [], DEVICES, T0, T1)
    assert v["status"] == "NOT_APPLICABLE" and v["result"] is None
    assert lines == ["- no watchdog restart in the window"]
    both_halves(v)


def test_check7_passes_when_the_daemon_had_no_explanation_for_the_silence():
    v, lines = nc.check_watchdog_false_restart([_fix(at(4, 10), "AA:BB:CC:DD:EE:02")], [], DEVICES, T0, T1)
    assert v["status"] == "PASS" and v["result"] == {"restarts": 1, "explained_silences": 0}
    assert lines == ["- 04:10:00 restart for silent H10"]
    both_halves(v)


def test_check7_fails_when_an_offline_recording_op_already_explained_the_silence():
    capture = [(at(3, 50), f"AA:BB:CC:DD:EE:03 {nc.MARK_OFFLINE_OP} started")]
    lines_in = [_fix(at(4, 10), "AA:BB:CC:DD:EE:03; a stranger device")]
    v, lines = nc.check_watchdog_false_restart(lines_in, capture, DEVICES, T0, T1)
    assert v["status"] == "FAIL" and v["result"] == {"restarts": 1, "explained_silences": 1}
    assert lines == ["- 04:10:00 restart for silent Sense (offline-recording op), device"]
    both_halves(v)


def test_check7_fails_when_the_ring_was_in_a_stored_session_pull():
    capture = [(at(3, 40), nc.MARK_PULL_OPEN)]
    v, lines = nc.check_watchdog_false_restart([_fix(at(4, 10), "O2Ring")], capture, DEVICES, T0, T1)
    assert v["status"] == "FAIL" and lines == ["- 04:10:00 restart for silent ring (pull)"]
    both_halves(v)


def test_check7_reads_an_op_only_for_a_device_the_config_gives_an_address(tmp_path):
    no_address = [nc.Device("Sense", "Polar Sense", "")]
    capture = [(at(3, 50), f"Polar Sense {nc.MARK_OFFLINE_OP} started")]
    v, lines = nc.check_watchdog_false_restart([_fix(at(4, 10), "Verity Sense")], capture, no_address, T0, T1)
    assert v["status"] == "PASS" and lines == ["- 04:10:00 restart for silent Sense"]
    both_halves(v)


def test_check7_looks_back_no_further_than_thirty_five_minutes_for_the_explanation():
    capture = [(at(3, 30), f"AA:BB:CC:DD:EE:02 {nc.MARK_OFFLINE_OP} started")]  # 40 min before
    v, _ = nc.check_watchdog_false_restart([_fix(at(4, 10), "H10")], capture, DEVICES, T0, T1)
    assert v["status"] == "PASS"
    both_halves(v)


# ── check 8 · the auto-update restart ───────────────────────────────────────────────────────────────


def test_check8_is_not_applicable_when_the_update_path_restarted_nothing():
    v, lines = nc.check_update_restart([(at(23, 0), f"{nc.MARK_UPDATE}[9]: {nc.MARK_UPDATE_LINKS} none")])
    assert v["status"] == "NOT_APPLICABLE" and v["result"] is None
    assert lines == ["- no auto-update restart in the window"]
    both_halves(v)


def test_check8_passes_on_a_restart_whose_links_line_shows_the_device_on_the_charger():
    system = [
        (at(23, 58), f"{nc.MARK_UPDATE}[901]: {nc.MARK_UPDATE_LINKS} ring on charger"),
        (at(23, 59), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
    ]
    v, lines = nc.check_update_restart(system)
    assert v["status"] == "PASS" and v["result"] == {"restarts": 1, "in_worn_hours": 0}
    assert lines == ["- 23:59:00 restart on `tepna` · BLE links: ring on charger"]
    both_halves(v)


def test_check8_does_not_count_a_restart_the_update_path_deferred_on_box_is_idle():
    """§4 finding 3: reading the links line alone made check 8 FAIL falsely, twice, on a night where
    the update path had correctly seen no link and no recording."""
    system = [
        (at(5, 3), f"{nc.MARK_UPDATE}[901]: {nc.MARK_UPDATE_IDLE}"),
        (at(5, 4), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
    ]
    v, lines = nc.check_update_restart(system)
    assert v["status"] == "PASS" and v["result"] == {"restarts": 1, "in_worn_hours": 0}
    assert lines == ["- 05:04:00 restart on `tepna` · box is idle: no link and no recording"]
    both_halves(v)


def test_check8_fails_on_a_restart_in_worn_hours_with_no_links_line_and_no_idle_line():
    system = [(at(23, 59), "tepna-update.sh[901]: daemon restarted on tepna-capture.service")]
    v, lines = nc.check_update_restart(system)
    assert v["status"] == "FAIL" and v["result"] == {"restarts": 1, "in_worn_hours": 1}
    assert lines == ["- 23:59:00 restart on `tepna` · no links line"]
    both_halves(v)


def test_check8_passes_a_restart_outside_the_worn_hours_and_one_whose_links_hold_no_charger():
    system = [
        (at(19, 0), "tepna-update.sh[901]: daemon restarted on tepna-capture.service"),
        (at(23, 10), f"{nc.MARK_UPDATE}[901]: {nc.MARK_UPDATE_LINKS} ring connected"),
        (at(7, 0), "tepna-update.sh[901]: daemon restarted on tepna-capture.service"),
    ]
    v, lines = nc.check_update_restart(system)
    assert v["status"] == "PASS" and v["result"] == {"restarts": 2, "in_worn_hours": 0}
    assert lines[1] == "- 07:00:00 restart on `tepna` · BLE links: ring connected"
    both_halves(v)


def test_check8_clears_the_links_and_idle_lines_after_each_restart_it_judges():
    system = [
        (at(23, 0), f"{nc.MARK_UPDATE}[901]: {nc.MARK_UPDATE_LINKS} ring on charger"),
        (at(23, 1), "tepna-update.sh[901]: daemon restarted on tepna-capture.service"),
        (at(23, 2), "tepna-update.sh[901]: daemon restarted on tepna-capture.service"),
    ]
    v, _ = nc.check_update_restart(system)
    assert v["status"] == "FAIL" and v["result"] == {"restarts": 2, "in_worn_hours": 1}
    both_halves(v)


# ── check 9 · the H10 connect rate ──────────────────────────────────────────────────────────────────


def test_check8_reports_the_unit_word_bounded_so_a_long_one_cannot_run_away_with_the_line():
    system = [(at(23, 59), "tepna-update.sh[901]: daemon restarted on tepnacapturedaemon")]
    v, lines = nc.check_update_restart(system)
    assert lines == ["- 23:59:00 restart on `tepnacapt` · no links line"]
    assert v["status"] == "FAIL"
    both_halves(v)


def test_check9_is_not_applicable_when_no_h10_address_can_attribute_a_line():
    v, lines = nc.check_h10_connect_rate([(at(23, 0), nc.MARK_H10_TIMEOUT)], [RING], 13)
    assert v["status"] == "NOT_APPLICABLE" and v["result"] is None
    assert v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert lines == ["- no H10 connect timeout in the window"]
    both_halves(v)


def test_check9_counts_only_the_timeouts_the_h10_address_claims():
    capture = [
        (at(23, 10), f"AA:BB:CC:DD:EE:02 {nc.MARK_H10_TIMEOUT}"),
        (at(23, 40), f"aa:bb:cc:dd:ee:02 {nc.MARK_H10_TIMEOUT}"),
        (at(0, 10), f"AA:BB:CC:DD:EE:03 {nc.MARK_H10_TIMEOUT}"),  # the Sense, not the H10
        (at(0, 20), "AA:BB:CC:DD:EE:02 some other line"),
    ]
    v, lines = nc.check_h10_connect_rate(capture, DEVICES, 13)
    assert v["status"] == "PASS" and v["result"] == {**NO_HIDDEN, "total": 2, "worst_hour": 2, "hours_over": 0}
    assert lines == ["- 11-01 23:00: 2"]
    assert v["criterion"]["threshold"] == 19 and v["criterion"]["direction"] == "lte"
    both_halves(v)


def test_check9_fails_at_twenty_timeouts_in_one_clock_hour_and_passes_at_nineteen():
    def rate(n):
        return nc.check_h10_connect_rate(
            [(at(23, 0, i), f"AA:BB:CC:DD:EE:02 {nc.MARK_H10_TIMEOUT}") for i in range(n)], DEVICES, 13
        )[0]

    assert rate(19)["status"] == "PASS"
    bad = rate(20)
    assert bad["status"] == "FAIL" and bad["result"] == {**NO_HIDDEN, "total": 20, "worst_hour": 20, "hours_over": 1}
    assert "1 hour(s) at or above 20" == bad["reason"]
    both_halves(bad)


# ── the run, the report and the CLI ─────────────────────────────────────────────────────────────────


def test_the_synthetic_night_passes_all_nine_criteria_with_a_population_for_each():
    checks = nc.run(nc.sample_inputs())
    assert len(checks) == len(nc.GATES) == 9
    for v, _ in checks:
        both_halves(v)
        assert v["status"] == "PASS", (v["gate"], v["reason"])
        assert v["population"]["checked"] > 0
        assert v["producedBy"]["tool"] == nc.TOOL
        assert nc.BRIEF in v["evidence"]


def test_the_report_tabulates_every_gate_and_carries_a_reason_only_where_there_is_one():
    inputs = nc.sample_inputs()._replace(capture=[], system=[], sidecars=[], files=[], watchdog=[])
    checks = nc.run(inputs)
    text = nc.report(inputs, checks, "2026-11-29T00:00:00Z")
    assert text.startswith("# Night check 2026-11-01 (window 11-01 18:00 → 11-02 07:30, run 2026-11-29T00:00:00Z)")
    assert all(f"| {g} |" in text for g in nc.GATES)
    assert "Reason: no RADIOCLOCK sidecar in the night folders" in text
    assert "## 5 · RTC push equals host time — NOT_RUN" in text
    assert "## 7 · Watchdog false restarts — NOT_APPLICABLE" in text
    passing = nc.report(nc.sample_inputs(), nc.run(nc.sample_inputs()), "2026-11-29T00:00:00Z")
    assert "Reason:" not in passing


def test_the_report_names_no_address_and_no_serial(tmp_path):
    inputs = nc.sample_inputs()
    text = nc.report(inputs, nc.run(inputs), "2026-11-29T00:00:00Z")
    for dev in inputs.devices:
        assert dev.address not in text and (not dev.name or dev.name not in text)
    assert "AA:BB:CC" not in text


def test_the_report_and_the_verdicts_land_beside_each_other(tmp_path):
    out = str(tmp_path / "nested" / "out")
    md, js = nc.write_out(out, "2026-11-01", "# hi\n", [{"gate": "x"}])
    assert md == os.path.join(out, "2026-11-01.md") and js == os.path.join(out, "2026-11-01.verdicts.json")
    assert open(md, encoding="utf-8").read() == "# hi\n"
    assert json.load(open(js, encoding="utf-8")) == [{"gate": "x"}]


def test_the_cli_tokenizer_takes_flag_pairs_and_positionals_and_refuses_a_flag_with_no_value():
    assert nc._parse(["2026-11-01", "--out", "/tmp/x"]) == ({"--out": "/tmp/x"}, ["2026-11-01"])
    assert nc._parse([]) == ({}, [])
    with pytest.raises(ValueError, match="--out needs a value"):
        nc._parse(["--out"])


def test_sample_json_prints_one_valid_object_per_gate_and_names_an_unknown_one(capsys):
    for gate in nc.GATES:
        assert nc.main(["--sample-json", gate]) == 0
        obj = json.loads(capsys.readouterr().out)
        assert obj["gate"] == gate
        both_halves(obj)
    assert nc.main(["--sample-json", "nightcheck-nope"]) == 2
    err = capsys.readouterr().err
    assert "unknown gate 'nightcheck-nope'" in err and "usage:" in err


def test_sample_writes_the_report_and_nine_verdicts_without_a_corpus(tmp_path, capsys):
    out = str(tmp_path / "sample")
    assert nc.main(["--sample", out]) == 0
    printed = capsys.readouterr().out.strip().split("\n")
    assert printed == [os.path.join(out, "2026-11-01.md"), os.path.join(out, "2026-11-01.verdicts.json")]
    objs = json.load(open(printed[1], encoding="utf-8"))
    assert [o["gate"] for o in objs] == list(nc.GATES)
    assert "| nightcheck-radioclock-census | PASS |" in open(printed[0], encoding="utf-8").read()


def test_a_real_night_is_read_from_the_box_paths_the_flags_name(tmp_path, capsys, monkeypatch):
    root = str(tmp_path / "srv")
    folders = nc.night_folders(root, "2026-11-01")
    _touch(os.path.join(folders[0], "Polar_H10_ABCD1234_ECG.txt"), "ecg", when=at(22, 1))
    cfg = _touch(str(tmp_path / "c.yaml"), "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n")
    monkeypatch.setattr(nc, "read_journal", lambda *a, **kw: [])
    out = str(tmp_path / "out")
    args = ["2026-11-01", "--root", root, "--config", cfg, "--out", out]
    monkeypatch.setattr(nc.sys, "argv", ["nightcheck.py", *args])
    assert nc.main() == 0  # argv defaulted from sys.argv
    objs = json.load(open(os.path.join(out, "2026-11-01.verdicts.json"), encoding="utf-8"))
    assert {o["gate"]: o["status"] for o in objs}["nightcheck-coverage-census"] == "PASS"
    for o in objs:
        both_halves(o)
    capsys.readouterr()


@pytest.mark.parametrize(
    "args,needle",
    [
        ([], "usage:"),
        (["2026-11-01", "2026-11-02"], "usage:"),
        (["not-a-date"], "is not a night date"),
        (["--out"], "--out needs a value"),
        (["2026-11-01", "--rooot", "/x"], "nightcheck: unknown flag --rooot\n"),
        (["--sampel"], "nightcheck: unknown flag --sampel\n"),
        (["2026-11-01", "--root=/x"], "nightcheck: unknown flag --root=/x\n"),
    ],
)
def test_a_usage_error_or_an_unreadable_night_exits_2_and_says_which(args, needle, capsys):
    assert nc.main(args) == 2
    assert needle in capsys.readouterr().err


def test_the_flags_are_those_of_the_usage_text_and_each_one_is_accepted():
    """The set is read from the usage text, so the text and the parser cannot differ."""
    assert nc.FLAGS == {"--root", "--config", "--out", "--sample", "--sample-json"}
    args = [part for flag in sorted(nc.FLAGS) for part in (flag, "v")]
    assert nc._parse([*args, "2026-11-01"]) == (dict.fromkeys(nc.FLAGS, "v"), ["2026-11-01"])


def test_every_gate_name_is_registered_in_the_adoption_manifest():
    """The nine gates are the ones the brief named. A rename here is a rename of a published claim."""
    assert nc.GATES == (
        "nightcheck-radioclock-census",
        "nightcheck-radio-anchor-spread",
        "nightcheck-quiet-restart",
        "nightcheck-idle-off-mid-pull",
        "nightcheck-rtc-push-time",
        "nightcheck-coverage-census",
        "nightcheck-watchdog-false-restart",
        "nightcheck-update-restart",
        "nightcheck-h10-connect-rate",
    )


# ── the knife edges · boundaries, accumulators and the published fixture ─────────────────────────────
# Every test below pins ONE decision the checks make at its edge: an inclusive comparison at the exact
# second, an accumulator over two offending events rather than one, a loop that must keep reading after
# it skips an item, and the literal values the report publishes. The mutation gate reads these: a check
# whose boundary nothing observes can drift by a second or a decimal and stay green.

IRREGULAR_DELTAS = [
    0.0,
    1.002498,
    -0.009987,
    -0.503233,
    0.884702,
    1.268638,
    0.030113,
    -0.556323,
    0.883246,
    0.577067,
    -0.535258,
    0.305901,
    1.449814,
    0.562227,
    -0.874619,
    0.433153,
    1.011346,
    -0.197074,
    -0.215525,
    1.245995,
    1.136174,
    -0.8187,
    -0.155204,
    1.10704,
    0.366624,
    -0.456478,
    0.744389,
    1.506386,
    -0.412493,
    -0.630091,
    0.823206,
    0.914652,
    -0.313865,
    0.159611,
    1.514463,
    0.170203,
    -0.788323,
    0.281285,
    1.212531,
    0.151297,
]  # 40 frame-change deltas with no symmetry: the running median is not zero and every window width,
# every sign and every factor in `anchor_spread` moves the answer.

BAND_EDGE_DELTAS = [round(x * 2.0004 / 1.0880979312, 6) for x in IRREGULAR_DELTAS]
# The same shape scaled to sit 0.4 µs above the 2 ms band: `spread_ms` rounds to exactly 2.000, which
# is the one input that tells `< 2` from `<= 2`.


def test_a_stream_file_written_at_the_exact_window_edge_is_read(tmp_path):
    """18:00:00 and 07:30:00 are IN the window. A file a second outside either edge is another night's."""
    for when, inside in [
        (T0, True),
        (T1, True),
        (T0 - dt.timedelta(seconds=1), False),
        (T1 + dt.timedelta(seconds=1), False),
    ]:
        path = _touch(str(tmp_path / f"{when:%H%M%S}_edge.txt"), "x", when=when)
        assert (nc.night_files([str(tmp_path)], os.path.basename(path), T0, T1) == [path]) is inside


def test_the_anchor_spread_is_the_mad_of_the_residuals_against_a_width_21_running_median():
    """One pinned value for the whole formula: window 21 (not 7, not 20, not 22), the residual as
    sample MINUS median, the 1.4826 MAD factor, and the deviations taken from the residual median."""
    assert nc.anchor_spread(IRREGULAR_DELTAS) == pytest.approx(1.0880979312, rel=1e-9)
    assert nc.anchor_spread(IRREGULAR_DELTAS[: nc.MEDIAN_WIDTH - 1]) is None


def test_a_long_sidecar_is_subsampled_and_the_step_is_the_row_count_over_twenty_thousand():
    """A real Polar sidecar carries 130k frame changes, so the residual scan takes every
    `len(deltas) // 20000 + 1` row. 20000 rows is the length where the step first becomes 2, and the
    pair below is the whole statement: the same deltas one row shorter are scanned row by row and read
    0.961 ms instead of 1.027 ms."""
    deltas = [round(IRREGULAR_DELTAS[i % 40] + 0.001 * (i % 97), 6) for i in range(20000)]
    assert nc.anchor_spread(deltas) == pytest.approx(1.0274692281, rel=1e-9)
    assert nc.anchor_spread(deltas[:-1]) == pytest.approx(0.9607292478, rel=1e-9)


def test_check2_publishes_the_spread_to_three_decimals_and_names_the_sidecar_brief():
    v, lines = nc.check_radio_anchor_spread([sidecar("H10", IRREGULAR_DELTAS)])
    both_halves(v)
    assert v["result"]["devices"] == {"H10": {"n": 40, "spread_ms": 1.088, "band": "radio"}}
    assert nc.SIDECAR_BRIEF in v["evidence"] and nc.BRIEF in v["evidence"]
    assert lines == ["- H10: n=40 frame changes, spread 1.088 ms → band `radio`"]


def test_check2_fails_a_device_whose_spread_lands_exactly_on_the_two_millisecond_band():
    """The radio band is open below 2 ms: a device AT 2.000 ms is a jitter aid, not a radio clock."""
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", BAND_EDGE_DELTAS)])
    both_halves(v)
    assert v["result"]["devices"]["H10"] == {"n": 40, "spread_ms": 2.0, "band": "jitter-aid"}
    assert v["status"] == "FAIL" and v["reason"] == "at least one device reads above the 2 ms radio band"


def test_check2_keeps_judging_the_other_devices_after_one_with_too_few_rows():
    v, lines = nc.check_radio_anchor_spread([sidecar("H10", IRREGULAR_DELTAS[:5]), sidecar("Sense", IRREGULAR_DELTAS)])
    both_halves(v)
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert list(v["result"]["devices"]) == ["Sense"] and v["status"] == "SHORTFALL"
    assert v["reason"] == "no judgement for ['H10']"
    assert lines[0] == "- H10: 5 frame-change rows — below the 21 the median needs"
    assert lines[1].startswith("- Sense: n=40")


def test_check3_counts_an_alert_at_the_first_and_at_the_last_second_of_the_ten_minutes():
    start = at(21, 0)
    system = [(start, nc.MARK_DAEMON_START)]
    for offset in (dt.timedelta(0), dt.timedelta(minutes=nc.QUIET_RESTART_MIN)):
        v, _ = nc.check_quiet_restart([(start + offset, nc.MARK_OFFLINE_ALERT)], system)
        assert v["status"] == "FAIL", offset
    for offset in (dt.timedelta(seconds=-1), dt.timedelta(minutes=nc.QUIET_RESTART_MIN, seconds=1)):
        v, _ = nc.check_quiet_restart([(start + offset, nc.MARK_OFFLINE_ALERT)], system)
        assert v["status"] == "PASS", offset


def test_a_stored_session_close_with_no_open_before_it_spans_nothing():
    """A close the window did not see opened leaves an unknown span, and an unknown span is no span."""
    assert nc.pull_spans([(at(22, 0), nc.MARK_PULL_CLOSE[0])]) == []
    assert nc.pull_spans([(at(22, 0), nc.MARK_PULL_OPEN), (at(22, 5), nc.MARK_PULL_CLOSE[1])]) == [
        (at(22, 0), at(22, 5))
    ]


def _pull(open_at, close_at, *idle_at, ended_at=()):
    rows = [(open_at, f"{nc.MARK_PULL_OPEN} from {RING.address}")]
    rows += [(t, f"{RING.address} {nc.MARK_IDLE_OFF} expired") for t in idle_at]
    rows.append((close_at, f"{nc.MARK_PULL_CLOSE[0]} for {RING.address}"))
    rows += [(t, f"ring {nc.MARK_NIGHT_ENDED}") for t in ended_at]
    return sorted(rows)


def test_check4_counts_an_idle_off_at_the_first_and_at_the_last_second_of_the_pull():
    a, b = at(22, 12), at(22, 16)
    for when, inside in [(a, 1), (b, 1), (a - dt.timedelta(seconds=1), 0), (b + dt.timedelta(seconds=1), 0)]:
        v, _ = nc.check_idle_off_mid_pull(_pull(a, b, when), DEVICES)
        assert v["result"]["idle_off_inside"] == inside, when


def test_check4_keeps_counting_after_an_idle_off_outside_every_pull():
    a, b = at(22, 12), at(22, 16)
    rows = [(at(22, 0), f"{RING.address} {nc.MARK_IDLE_OFF} expired")] + _pull(a, b, at(22, 14))
    v, _ = nc.check_idle_off_mid_pull(rows, DEVICES)
    assert v["result"]["idle_off_inside"] == 1 and v["status"] == "PASS"


def test_check4_counts_every_mid_pull_idle_off_and_every_false_alert_not_only_the_last():
    first = _pull(at(22, 12), at(22, 16), at(22, 14), ended_at=[at(22, 15)])
    second = _pull(at(23, 12), at(23, 16), at(23, 14), ended_at=[at(23, 15)])
    v, lines = nc.check_idle_off_mid_pull(first + second, DEVICES)
    both_halves(v)
    assert v["result"] == {"pulls": 2, "idle_off_inside": 2, "false_alerts": 2}
    assert v["status"] == "FAIL" and v["reason"] == "2 false night-ended alert(s)"
    assert lines[-1] == "- pulls: 2 · idle-off lines: 2 · inside a pull: 2"


def test_check4_reads_a_night_ended_alert_at_the_first_and_at_the_last_second_of_the_five_minutes():
    idle = at(22, 14)
    for offset, alerts in [
        (dt.timedelta(0), 1),
        (dt.timedelta(minutes=nc.NIGHT_ENDED_MIN), 1),
        (dt.timedelta(seconds=-1), 0),
        (dt.timedelta(minutes=nc.NIGHT_ENDED_MIN, seconds=1), 0),
    ]:
        rows = _pull(at(22, 12), at(22, 16), idle, ended_at=[idle + offset])
        v, _ = nc.check_idle_off_mid_pull(rows, DEVICES)
        assert v["result"]["false_alerts"] == alerts, offset


def test_check5_passes_a_push_exactly_at_the_tolerance_and_counts_every_push_that_is_off():
    t = at(2, 5)
    at_edge = t - dt.timedelta(seconds=nc.RTC_PUSH_TOLERANCE_S)
    v, lines = nc.check_rtc_push_time([(t, f"RTC pushed to host {at_edge:%Y-%m-%d %H:%M:%S}")])
    both_halves(v)
    assert v["status"] == "PASS" and v["result"] == {"pushes": 1, "off": 0}
    assert lines == ["- 02:05:00 pushed 02:04:58 (Δ -2 s)"]
    far = t - dt.timedelta(seconds=3)
    v, _ = nc.check_rtc_push_time(
        [(t, f"RTC pushed to host {far:%Y-%m-%d %H:%M:%S}"), (t, f"RTC pushed to host {far:%Y-%m-%d %H:%M:%S}")]
    )
    assert v["result"] == {"pushes": 2, "off": 2} and v["reason"] == "2 push(es) off by > 2 s"


def _fixline(when, text):
    return f"{when.isoformat()} FIXING (silent stream: {text}) — restart"


def test_check7_counts_a_watchdog_restart_at_the_first_and_at_the_last_second_of_the_window():
    for when, restarts in [
        (T0, 1),
        (T1, 1),
        (T0 - dt.timedelta(seconds=1), 0),
        (T1 + dt.timedelta(seconds=1), 0),
    ]:
        v, _ = nc.check_watchdog_false_restart([_fixline(when, H10.address)], [], DEVICES, T0, T1)
        if restarts:
            assert v["result"]["restarts"] == restarts, when
        else:  # a restart outside the window judges nothing, and NOT_APPLICABLE carries no number (§∅)
            assert v["status"] == "NOT_APPLICABLE" and v["result"] is None, when


def test_check7_keeps_reading_the_log_after_a_malformed_line_and_after_one_outside_the_window():
    lines = [
        "not a watchdog line at all",
        _fixline(T0 - dt.timedelta(hours=1), H10.address),
        _fixline(at(4, 10), H10.address),
        _fixline(at(4, 20), H10.address),
    ]
    v, out = nc.check_watchdog_false_restart(lines, [], DEVICES, T0, T1)
    both_halves(v)
    assert v["result"] == {"restarts": 2, "explained_silences": 0} and v["status"] == "PASS"
    assert out == ["- 04:10:00 restart for silent H10", "- 04:20:00 restart for silent H10"]


def test_check7_reads_the_daemons_own_explanation_at_both_ends_of_the_thirty_five_minute_lookback():
    when = at(4, 10)
    for offset, explained in [
        (dt.timedelta(minutes=nc.WATCHDOG_LOOKBACK_MIN), 1),
        (dt.timedelta(0), 1),
        (dt.timedelta(minutes=nc.WATCHDOG_LOOKBACK_MIN, seconds=1), 0),
    ]:
        capture = [(when - offset, f"{SENSE.address} {nc.MARK_OFFLINE_OP} started")]
        v, _ = nc.check_watchdog_false_restart([_fixline(when, SENSE.address)], capture, DEVICES, T0, T1)
        assert v["result"]["explained_silences"] == explained, offset


def test_check7_does_not_call_a_silent_ring_a_pull_when_no_pull_line_is_in_the_lookback():
    v, out = nc.check_watchdog_false_restart([_fixline(at(4, 10), RING.address)], [], DEVICES, T0, T1)
    both_halves(v)
    assert v["result"]["explained_silences"] == 0 and v["status"] == "PASS"
    assert out == ["- 04:10:00 restart for silent ring"]


def test_check8_keeps_everything_after_the_unit_prefix_of_a_links_line():
    system = [
        (at(23, 0), f"{nc.MARK_UPDATE}[901]: {nc.MARK_UPDATE_LINKS} ring worn [sense]: idle"),
        (at(23, 1), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
    ]
    v, lines = nc.check_update_restart(system)
    both_halves(v)
    assert lines == ["- 23:01:00 restart on `tepna` · BLE links: ring worn [sense]: idle"]
    assert v["result"] == {"restarts": 1, "in_worn_hours": 1}


def test_check8_reads_no_line_that_carries_no_run_tag():
    """Board #19510, U31-1: a line with no process number belongs to no run, so no restart reads it."""
    system = [
        (at(23, 0), f"{nc.MARK_UPDATE} {nc.MARK_UPDATE_LINKS} ring on charger"),
        (at(23, 1), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
    ]
    v, lines = nc.check_update_restart(system)
    assert lines == ["- 23:01:00 restart on `tepna` · no links line"]
    assert v["result"] == {"restarts": 1, "in_worn_hours": 1} and v["status"] == "FAIL"


def test_check8_keeps_the_whole_text_of_a_links_line_after_its_tag():
    system = [
        (at(23, 0), f"{nc.MARK_UPDATE}[901]: {nc.MARK_UPDATE_LINKS} [ring]: on charger"),
        (at(23, 1), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
    ]
    _v, lines = nc.check_update_restart(system)
    assert lines == ["- 23:01:00 restart on `tepna` · BLE links: [ring]: on charger"]


def test_check8_reads_a_restart_at_exactly_twenty_one_hundred_as_a_worn_hour():
    for hour, worn in [(nc.UPDATE_WORN_FROM_HOUR, 1), (nc.UPDATE_WORN_FROM_HOUR - 1, 0)]:
        system = [(at(hour, 0), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service")]
        v, _ = nc.check_update_restart(system)
        assert v["result"]["in_worn_hours"] == worn, hour


def test_check8_counts_every_worn_hour_restart_not_only_the_last():
    system = [
        (at(22, 0), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
        (at(23, 0), f"{nc.MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
    ]
    v, _ = nc.check_update_restart(system)
    assert v["result"] == {"restarts": 2, "in_worn_hours": 2} and v["reason"] == "2 restart(s) in worn hours"


def test_check9_reports_a_worst_hour_of_zero_when_no_line_names_the_h10():
    """An hour that appears in no line is absent from the count, so the worst of nothing is 0 — not a
    `None` the report cannot print, and not the 1 a default would invent (§∅). No line is not no
    timeout: the run can be past occurrence 9, so the status is UNKNOWN (board #20017)."""
    v, lines = nc.check_h10_connect_rate([(at(23, 0), "something else entirely")], DEVICES, 13)
    both_halves(v)
    assert v["result"] == {**NO_HIDDEN, "start_known": False, "total": 0, "worst_hour": 0, "hours_over": 0}
    assert v["status"] == "UNKNOWN"
    assert v["reason"] == "the run at the window start wrote no line, so its count is not known"
    assert lines == ["- the run at the window start wrote no H10 timeout line, so its count is not known"]


def test_a_sidecar_row_with_no_anchor_changes_no_frame_and_blocks_no_later_row(tmp_path):
    """A row whose anchor is blank carries no delta. It must not become the `prev` sensor stamp either:
    the next row repeats that stamp, and a swallowed row would swallow the frame change with it."""
    path = _touch(str(tmp_path / "H10_RADIOCLOCK.csv"), SIDECAR_HEADER + "\n1;;100\n2;200;100\n")
    s = nc.read_sidecar(path, "H10")
    assert s.path == path and s.rows == 2
    assert s.deltas == [pytest.approx(100 / 1e6 - 200 / 1e3)]


def test_a_sidecar_is_opened_so_the_csv_module_decides_what_ends_a_row(tmp_path):
    """Adversarial, and the documented reason for `newline=""`: a bare CR inside a quoted field is the
    field's own byte. Universal-newline translation would rewrite it and change the stamp we publish."""
    path = str(tmp_path / "Sense_RADIOCLOCK.csv")
    with open(path, "wb") as fh:
        fh.write(SIDECAR_HEADER.encode() + b'\n"18:10\r00";200;100\n"18:40\r00";300;200\n')
    s = nc.read_sidecar(path, "Sense")
    assert (s.first, s.last) == ("18:10\r00", "18:40\r00") and s.rows == 2


def test_every_criterion_is_the_one_the_brief_published():
    """A criterion is a published claim: its name, its threshold, its unit and its direction. A gate
    whose threshold drifts reports PASS against a rule nobody agreed to (§🧾)."""
    assert [v["criterion"] for v, _ in nc.run(nc.sample_inputs())] == [
        {"name": "sidecar_per_polar_device", "threshold": 2, "unit": "devices", "direction": "gte"},
        {"name": "polar_devices_outside_the_radio_band", "threshold": 0, "unit": "devices", "direction": "lte"},
        {"name": "offline_alert_within_10min_of_start", "threshold": 0, "unit": "starts", "direction": "lte"},
        {"name": "false_night_ended_after_mid_pull_idle_off", "threshold": 0, "unit": "alerts", "direction": "lte"},
        {"name": "abs_push_minus_log_time", "threshold": 2.0, "unit": "s", "direction": "lte"},
        {"name": "devices_with_a_stream_file", "threshold": 3, "unit": "devices", "direction": "gte"},
        {"name": "silent_restart_explained_by_daemon_state", "threshold": 0, "unit": "devices", "direction": "lte"},
        {"name": "update_restart_during_worn_hours_21_07", "threshold": 0, "unit": "restarts", "direction": "lte"},
        {"name": "h10_connect_timeouts_in_the_worst_hour", "threshold": 19, "unit": "per hour", "direction": "lte"},
    ]


def test_the_synthetic_night_is_the_published_fixture_the_adoption_gate_runs():
    """`--sample-json` is the corpus-free command `tools/verdict-adoption.mjs` runs in CI, so these rows
    ARE the published input of all nine gates. Pinned here: a silent edit to one stamp, address or size
    changes what the gates claim in CI, and nothing else would say so."""
    i = nc.sample_inputs()
    assert (i.night, i.t0, i.t1) == ("2026-11-01", T0, T1)
    assert i.devices == [
        nc.Device("ring", "Wellue O2Ring-S", "AA:BB:CC:DD:EE:01"),
        nc.Device("H10", "Polar H10 ABCD1234", "AA:BB:CC:DD:EE:02"),
        nc.Device("Sense", "Polar Sense EFGH5678", "AA:BB:CC:DD:EE:03"),
    ]
    assert i.capture == [
        (at(18, 20, 30), "AA:BB:CC:DD:EE:02 link error: TimeoutError"),
        (at(22, 10), "device AA:BB:CC:DD:EE:02 connected"),
        (at(22, 12), "pulling stored session from AA:BB:CC:DD:EE:01"),
        (at(22, 14), "AA:BB:CC:DD:EE:01 powered off — idle timer expired"),
        (at(22, 16), "stored-session pull finished for AA:BB:CC:DD:EE:01"),
        (at(23, 30), "AA:BB:CC:DD:EE:02 link error: TimeoutError"),
        (at(2, 5), "RTC pushed to host 2026-11-02 02:05:00"),
        (at(3, 40), "AA:BB:CC:DD:EE:03 offline-recording op started"),
    ]
    assert i.system == [
        (at(21, 0), "systemd[1]: Started tepna-capture.service."),
        (at(23, 58), "tepna-update.sh[901]: BLE links: ring on charger"),
        (at(23, 59), "tepna-update.sh[901]: daemon restarted on tepna-capture.service"),
    ]
    assert i.watchdog == ["2026-11-02T04:10:00 FIXING (silent stream: AA:BB:CC:DD:EE:02) — restart"]
    assert i.files == [
        nc.FileStat("/<root>/captures/2026-11-01/ring_SPO2.txt", "ring", 1_200_000, at(5, 42)),
        nc.FileStat("/<root>/captures/2026-11-01/H10_ECG.txt", "H10", 9_400_000, at(5, 44)),
        nc.FileStat("/<root>/captures/2026-11-01/Sense_PPG.txt", "Sense", 31_000_000, at(5, 45)),
    ]
    assert [(s.path, s.label, s.rows, s.first, s.last, len(s.deltas)) for s in i.sidecars] == [
        ("/<root>/captures/2026-11-01/H10_RADIOCLOCK.csv", "H10", 40, "18:10:00", "05:40:00", 40),
        ("/<root>/captures/2026-11-01/Sense_RADIOCLOCK.csv", "Sense", 40, "18:10:00", "05:40:00", 40),
    ]
    for s in i.sidecars:  # a 50 ms cadence with ±0.2 ms of jitter, period 5
        assert s.deltas[:7] == [-0.2, -0.1, 0.0, 0.1, 0.2, -0.2, -0.1]


def test_write_out_lands_twice_in_one_directory_and_indents_the_verdicts_by_one_space(tmp_path):
    out = str(tmp_path / "nested" / "out")
    nc.write_out(out, "2026-11-01", "# first\n", [{"gate": "a"}])
    md, js = nc.write_out(out, "2026-11-02", "# second\n", [{"gate": "b"}])
    assert open(md, encoding="utf-8").read() == "# second\n"
    assert open(js, encoding="utf-8").read() == '[\n {\n  "gate": "b"\n }\n]\n'


def test_sample_json_prints_the_object_indented_by_one_space(capsys):
    assert nc.main(["--sample-json", "nightcheck-quiet-restart"]) == 0
    out = capsys.readouterr().out
    assert out.startswith('{\n "schema": "tepna.verdict/1",\n "gate": "nightcheck-quiet-restart",\n')
    assert out.endswith("}\n") and json.loads(out)["status"] == "PASS"


def test_main_reads_the_root_the_config_and_the_out_dir_the_constants_name(tmp_path, monkeypatch, capsys):
    """No flag names them, so the three defaults are what the 07:30 timer runs on."""
    root = str(tmp_path / "srv")
    _touch(os.path.join(nc.night_folders(root, "2026-11-01")[0], "H10_ECG.txt"), "ecg", when=at(22, 0))
    cfg = _touch(
        str(tmp_path / "config.yaml"), "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n"
    )
    monkeypatch.setattr(nc, "DEFAULT_ROOT", root)
    monkeypatch.setattr(nc, "DEFAULT_CONFIG", cfg)
    monkeypatch.setattr(nc, "DEFAULT_OUT", str(tmp_path / "out"))
    monkeypatch.setattr(nc, "read_journal", lambda *a, **kw: [])
    assert nc.main(["2026-11-01"]) == 0
    objs = json.load(open(str(tmp_path / "out" / "2026-11-01.verdicts.json"), encoding="utf-8"))
    status = {o["gate"]: o["status"] for o in objs}
    assert status["nightcheck-coverage-census"] == "PASS"  # the root carried the night folder
    # The config carried the H10 address, or this is NOT_APPLICABLE. The journal is empty, so no line
    # says where the timeout number of the run is.
    assert status["nightcheck-h10-connect-rate"] == "UNKNOWN"
    capsys.readouterr()


def test_the_report_carries_the_run_stamp_of_the_first_check(tmp_path, monkeypatch, capsys):
    """One run, one stamp, and it is the first check's own: the report says when the night was read."""
    real, stamps = verdict.make, iter([f"2026-11-29T00:00:{i:02d}Z" for i in range(1, 20)])
    monkeypatch.setattr(nc.verdict, "make", lambda **kw: real(**{**kw, "at": next(stamps)}))
    assert nc.main(["--sample", str(tmp_path)]) == 0
    text = open(str(tmp_path / "2026-11-01.md"), encoding="utf-8").read()
    assert text.startswith("# Night check 2026-11-01 (window 11-01 18:00 → 11-02 07:30, run 2026-11-29T00:00:01Z)")
    capsys.readouterr()


def test_the_explicit_utf8_encoding_decides_the_bytes_and_not_the_runners_locale(tmp_path):
    """Every file this module opens names its encoding, and this test is what says so.

    A subprocess is the only way to ask: `-X warn_default_encoding` is a startup flag, and no
    monkeypatch inside a running process changes what `open(..., encoding=None)` resolves to. The
    child escalates `EncodingWarning` to an error, so any open that leaves the encoding to the locale
    raises; and it runs in the C locale with UTF-8 mode off, so the ASCII codec a default encoding
    resolves to there cannot read the em dash the watchdog writes, cannot read the UTF-8 byte in the
    config or the sidecar, and cannot write the `·` the report publishes."""
    root = str(tmp_path / "srv")
    folder = nc.night_folders(root, "2026-11-01")[0]
    _touch(os.path.join(folder, "H10_RADIOCLOCK.csv"), SIDECAR_HEADER + ";note\n1;2;3;µs of drift\n", when=at(22, 0))
    _touch(os.path.join(folder, "H10_ECG.txt"), "ecg", when=at(22, 1))
    _touch(os.path.join(root, "captures", "watchdog.log"), _fixline(at(4, 10), H10.address) + "\n")
    cfg = _touch(
        str(tmp_path / "config.yaml"),
        "# the operator's own note — written on the box\n"
        "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n",
    )
    driver = tmp_path / "drive.py"
    driver.write_text(
        "import sys\n"
        f"sys.path.insert(0, {os.path.dirname(os.path.abspath(nc.__file__))!r})\n"
        "import nightcheck\n"
        "nightcheck.read_journal = lambda *a, **kw: []\n"  # the box journal is not in a fixture
        "sys.exit(nightcheck.main(sys.argv[1:]))\n",
        encoding="utf-8",
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTHON")} | {"LANG": "C", "LC_ALL": "C"}
    out = str(tmp_path / "out")
    done = subprocess.run(
        # `-X warn_default_encoding -W error::EncodingWarning` raises on any `open()` that leaves the
        # encoding to the locale, and `-X utf8=0` makes the C locale resolve to its ASCII codec for the
        # files that carry a non-ASCII byte: under `LC_ALL=C` alone CPython turns UTF-8 mode on for us.
        [
            sys.executable,
            "-I",
            "-B",
            "-X",
            "warn_default_encoding",
            "-X",
            "utf8=0",
            "-W",
            "error::EncodingWarning",
            str(driver),
            "2026-11-01",
            "--root",
            root,
            "--config",
            cfg,
            "--out",
            out,
        ],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert done.returncode == 0, done.stderr
    text = open(os.path.join(out, "2026-11-01.md"), encoding="utf-8").read()
    assert "·" in text and "→" in text and "04:10:00 restart for silent H10" in text


def test_every_open_this_module_makes_names_its_encoding(tmp_path, monkeypatch, capsys):
    """The in-process twin of the locale test above, and the one the mutation gate can see.

    That test runs the module in a child, so no trampoline in THIS process records it, and the gate
    maps tests to functions by the hits it records here. This one spies on `builtins.open` across a
    whole run and reads the keyword off each call: the five sites are the config, the sidecar, the
    watchdog log, the report and the verdicts file."""
    root = str(tmp_path / "srv")
    folder = nc.night_folders(root, "2026-11-01")[0]
    _touch(os.path.join(folder, "H10_ECG.txt"), "ecg", when=at(22, 0))
    _touch(os.path.join(folder, "H10_RADIOCLOCK.csv"), SIDECAR_HEADER + "\n1;2;3\n", when=at(22, 0))
    _touch(os.path.join(root, "captures", "watchdog.log"), _fixline(at(4, 10), H10.address) + "\n")
    cfg = _touch(
        str(tmp_path / "config.yaml"), "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n"
    )
    monkeypatch.setattr(nc, "DEFAULT_ROOT", root)
    monkeypatch.setattr(nc, "DEFAULT_CONFIG", cfg)
    monkeypatch.setattr(nc, "DEFAULT_OUT", str(tmp_path / "out"))
    monkeypatch.setattr(nc, "read_journal", lambda *a, **kw: [])
    real, seen = builtins.open, []

    def spy(file, *a, **kw):
        if str(file).startswith(str(tmp_path)):
            seen.append((os.path.basename(str(file)), kw.get("encoding", "NAMED NO ENCODING")))
        return real(file, *a, **kw)

    monkeypatch.setattr(builtins, "open", spy)
    assert nc.main(["2026-11-01"]) == 0
    monkeypatch.undo()
    capsys.readouterr()
    assert sorted({name for name, _ in seen}) == [
        "2026-11-01.md",
        "2026-11-01.verdicts.json",
        "H10_RADIOCLOCK.csv",
        "config.yaml",
        "watchdog.log",
    ]
    assert {enc for _, enc in seen} == {"utf-8"}, seen


def test_main_reads_the_config_the_argv_names_and_not_the_default(tmp_path, monkeypatch, capsys):
    """`--config` is the flag Wren's rerun used. The default must not win over it."""
    root = str(tmp_path / "srv")
    _touch(os.path.join(nc.night_folders(root, "2026-11-01")[0], "H10_ECG.txt"), "ecg", when=at(22, 0))
    cfg = _touch(
        str(tmp_path / "config.yaml"), "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n"
    )
    monkeypatch.setattr(nc, "DEFAULT_ROOT", root)
    monkeypatch.setattr(nc, "DEFAULT_CONFIG", str(tmp_path / "no-such-config.yaml"))
    monkeypatch.setattr(nc, "DEFAULT_OUT", str(tmp_path / "out"))
    monkeypatch.setattr(nc, "read_journal", lambda *a, **kw: [])
    assert nc.main(["2026-11-01", "--config", cfg]) == 0
    objs = json.load(open(str(tmp_path / "out" / "2026-11-01.verdicts.json"), encoding="utf-8"))
    byg = {o["gate"]: o for o in objs}
    # The roster is what the device-keyed checks count. The default path holds no file, so reading it
    # instead would leave both of these with nothing eligible.
    assert byg["nightcheck-radioclock-census"]["population"]["eligible"] == 1
    assert byg["nightcheck-h10-connect-rate"]["status"] == "UNKNOWN"  # an empty journal; not NOT_APPLICABLE
    assert byg["nightcheck-h10-connect-rate"]["population"]["eligible"] == 13
    capsys.readouterr()


def test_a_journal_line_that_is_neither_an_open_nor_a_close_leaves_the_pull_open():
    """A pull closes on a close mark, not on the next line that happens to lack one. `MARK_PULL_CLOSE`
    holds two marks, so `any(mark not in m)` is true for nearly every line the night writes."""
    capture = [
        (at(23, 0), f"{nc.MARK_PULL_OPEN} from AA:BB:CC:DD:EE:02"),
        (at(23, 5), "device AA:BB:CC:DD:EE:02 connected"),
        (at(23, 10), f"AA:BB:CC:DD:EE:02 {nc.MARK_PULL_CLOSE[0]}"),
    ]
    assert nc.pull_spans(capture) == [(at(23, 0), at(23, 10))]
    # and the mark the other close spelling names closes it too
    capture[2] = (at(23, 10), f"AA:BB:CC:DD:EE:02 {nc.MARK_PULL_CLOSE[1]}")
    assert nc.pull_spans(capture) == [(at(23, 0), at(23, 10))]


# ── check 8 · each update run has its own lines (board #19510, U31-1) ───────────────────────────────
DEFERRAL = "deferred — a device is recording; the daemon keeps the old code until the box is idle"
RESTARTED = "daemon restarted on tepna-capture.service"


def test_check8_does_not_excuse_a_forced_restart_after_a_deferral_line():
    system = [
        (at(22, 35), f"{nc.MARK_UPDATE}[900]: {DEFERRAL}"),
        (at(23, 30), f"{nc.MARK_UPDATE}[950]: forcing a restart despite: recording"),
        (at(23, 30, 8), f"{nc.MARK_UPDATE}[950]: {RESTARTED}"),
    ]
    v, lines = nc.check_update_restart(system)
    assert v["status"] == "FAIL" and v["result"] == {"restarts": 1, "in_worn_hours": 1}
    assert lines == ["- 23:30:08 restart on `tepna` · no links line"]


def test_check8_does_not_read_the_deferral_line_as_the_idle_line_in_one_run():
    system = [
        (at(23, 30), f"{nc.MARK_UPDATE}[950]: {DEFERRAL}"),
        (at(23, 30, 8), f"{nc.MARK_UPDATE}[950]: {RESTARTED}"),
    ]
    assert nc.check_update_restart(system)[0]["result"] == {"restarts": 1, "in_worn_hours": 1}


@pytest.mark.parametrize("fact", [nc.MARK_UPDATE_IDLE, f"{nc.MARK_UPDATE_LINKS} ring on charger"])
def test_check8_does_not_carry_a_fact_of_one_run_to_the_restart_of_the_next_run(fact):
    system = [
        (at(22, 35), f"{nc.MARK_UPDATE}[900]: {fact}"),
        (at(23, 30), f"{nc.MARK_UPDATE}[950]: {RESTARTED}"),
    ]
    v, lines = nc.check_update_restart(system)
    assert v["result"] == {"restarts": 1, "in_worn_hours": 1}
    assert lines == ["- 23:30:00 restart on `tepna` · no links line"]


def test_check8_keeps_the_facts_of_a_run_across_a_line_of_a_different_process():
    system = [
        (at(23, 30), f"{nc.MARK_UPDATE}[950]: {nc.MARK_UPDATE_IDLE}"),
        (at(23, 30, 2), f"{nc.MARK_UPDATE}[951]: 42 bundle(s): 42 already current"),
        (at(23, 30, 8), f"{nc.MARK_UPDATE}[950]: {RESTARTED}"),
    ]
    assert nc.check_update_restart(system)[0]["result"] == {"restarts": 1, "in_worn_hours": 0}


def test_check8_uses_the_idle_line_of_a_run_for_one_restart_only():
    system = [
        (at(23, 30), f"{nc.MARK_UPDATE}[950]: {nc.MARK_UPDATE_IDLE}"),
        (at(23, 30, 8), f"{nc.MARK_UPDATE}[950]: {RESTARTED}"),
        (at(23, 40), f"{nc.MARK_UPDATE}[950]: {RESTARTED}"),
    ]
    assert nc.check_update_restart(system)[0]["result"] == {"restarts": 2, "in_worn_hours": 1}


# ── check 9 · a line is not one timeout (board #19510, U31-2) ───────────────────────────────────────
def _timeouts(numbers_at, system=()):
    """Journal rows as the daemon writes them: occurrence 1 has no number in its line."""
    rows = []
    for when, n in numbers_at:
        tail = "" if n == 1 else f" (occurrence {n} of this condition this run)"
        rows.append((when, f"H10 AA:BB:CC:DD:EE:02 {nc.MARK_H10_TIMEOUT}{tail}"))
    return nc.check_h10_connect_rate(rows, DEVICES, 13, system)


def test_the_line_before_each_occurrence_number_follows_the_rule_of_the_daemon():
    pairs = {1: 0, 2: 1, 9: 8, 25: 9, 50: 25, 75: 50, 100: 75, 200: 100, 300: 200}
    # a number that the daemon does not write has the largest written number below it
    pairs.update({0: 0, 10: 9, 24: 9, 26: 25, 51: 50, 76: 75, 99: 75, 101: 100, 201: 200})
    assert {n: nc._logged_before(n) for n in pairs} == pairs


def test_check9_passes_when_each_timeout_of_a_run_has_its_line():
    v, lines = _timeouts([(at(23, i), i) for i in range(1, 9)])
    assert v["status"] == "PASS"
    assert v["result"] == {**NO_HIDDEN, "total": 8, "worst_hour": 8, "hours_over": 0}
    assert lines == [f"- {at(23, 0):%m-%d} 23:00: 8"]


def test_check9_is_unknown_when_a_run_reached_occurrence_nine():
    """After the line of occurrence 9, the next line is at 25. Up to 15 timeouts have no line."""
    v, lines = _timeouts([(at(23, i), i) for i in range(1, 10)])
    assert v["status"] == "UNKNOWN"
    assert v["reason"] == "the journal holds fewer lines than timeouts, so the count is a lower bound"
    assert v["result"] == {
        "total": 9,
        "worst_hour": 9,
        "hours_over": 0,
        "not_placed": 0,
        "lower_bound": True,
        "start_known": True,
    }
    assert lines[-1] == "- a run reached occurrence 9, so its count is a lower bound"
    both_halves(v)


def test_check9_counts_the_timeouts_with_no_line_in_the_hour_that_holds_both_lines():
    v, lines = _timeouts([*((at(23, i), i) for i in range(1, 10)), (at(23, 40), 25)])
    assert v["status"] == "FAIL" and v["reason"] == "1 hour(s) at or above 20"
    assert v["result"] == {
        "total": 25,
        "worst_hour": 25,
        "hours_over": 1,
        "not_placed": 0,
        "lower_bound": True,
        "start_known": True,
    }
    assert lines[0] == f"- {at(23, 0):%m-%d} 23:00: 25"


def test_check9_places_no_timeout_in_an_hour_when_the_two_lines_are_in_different_hours():
    v, lines = _timeouts([*((at(22, 50 + i), i) for i in range(1, 10)), (at(23, 40), 25)])
    assert v["status"] == "UNKNOWN"
    assert v["result"] == {
        "total": 25,
        "worst_hour": 9,
        "hours_over": 0,
        "not_placed": 15,
        "lower_bound": True,
        "start_known": True,
    }
    assert "- 15 timeout(s) with no line and no known hour" in lines


def test_check9_places_no_timeout_when_the_line_before_is_not_in_the_window():
    v, _ = _timeouts([(at(23, 40), 200)])
    assert v["status"] == "UNKNOWN"
    assert v["result"] == {
        "total": 100,
        "worst_hour": 1,
        "hours_over": 0,
        "not_placed": 99,
        "lower_bound": True,
        "start_known": True,
    }


def test_check9_reads_a_second_run_after_a_daemon_restart_from_one_again():
    v, _ = _timeouts([*((at(23, i), i) for i in range(1, 9)), *((at(23, 20 + i), i) for i in range(1, 4))])
    assert v["status"] == "PASS"
    assert v["result"] == {**NO_HIDDEN, "total": 11, "worst_hour": 11, "hours_over": 0}


def test_check9_reads_the_timeout_lines_after_a_line_that_is_no_timeout():
    rows = [
        (at(23, 0), "capture: started"),
        (at(23, 1), f"H10 AA:BB:CC:DD:EE:02 {nc.MARK_H10_TIMEOUT}"),
    ]
    v, lines = nc.check_h10_connect_rate(rows, DEVICES, 13)
    assert v["status"] == "PASS"
    assert v["result"] == {**NO_HIDDEN, "total": 1, "worst_hour": 1, "hours_over": 0}
    assert lines == [f"- {at(23, 0):%m-%d} 23:00: 1"]


def test_check9_adds_the_timeouts_that_no_hour_can_take():
    """15 before the line at 25, and 24 before the line at 50 in the next hour."""
    v, lines = _timeouts([(at(22, 10), 25), (at(23, 10), 50)])
    assert v["status"] == "UNKNOWN"
    assert v["result"] == {
        "total": 41,
        "worst_hour": 1,
        "hours_over": 0,
        "not_placed": 39,
        "lower_bound": True,
        "start_known": True,
    }
    assert "- 39 timeout(s) with no line and no known hour" in lines


def test_check9_keeps_unknown_when_a_later_run_is_short():
    v, _ = _timeouts([*((at(22, 40 + i), i) for i in range(1, 10)), (at(23, 30), 1)])
    assert v["status"] == "UNKNOWN" and v["result"]["total"] == 10


# ── check 9 · no line of the first run is not a count of zero (board #20017) ────────────────────────
START_KNOWN_WHY = "the run at the window start wrote no line, so its count is not known"
START_KNOWN_LINE = "- the run at the window start wrote no H10 timeout line, so its count is not known"


def _start(when):
    return (when, f"systemd[1]: {nc.MARK_DAEMON_START}.")


def test_check9_is_unknown_when_only_the_run_after_a_restart_wrote_a_line():
    """The run before the restart can be past occurrence 9. Its 99 silent timeouts leave no line."""
    v, lines = _timeouts([(at(23, 30 + i), i) for i in range(1, 4)], [_start(at(23, 30))])
    assert (v["status"], v["reason"]) == ("UNKNOWN", START_KNOWN_WHY)
    assert v["result"] == {**NO_HIDDEN, "start_known": False, "total": 3, "worst_hour": 3, "hours_over": 0}
    assert lines == [f"- {at(23, 0):%m-%d} 23:00: 3", START_KNOWN_LINE]
    both_halves(v)


def test_check9_passes_when_the_run_at_the_window_start_wrote_a_line():
    v, lines = _timeouts([(at(22, 10), 3), (at(23, 31), 1)], [_start(at(23, 30))])
    assert v["status"] == "PASS" and v["reason"] is None
    assert v["result"] == {**NO_HIDDEN, "total": 2, "worst_hour": 1, "hours_over": 0}
    assert START_KNOWN_LINE not in lines


def test_check9_gives_a_line_at_the_second_of_the_restart_to_the_new_run():
    v, _ = _timeouts([(at(23, 30), 1)], [_start(at(23, 30))])
    assert (v["status"], v["result"]["start_known"]) == ("UNKNOWN", False)


def test_check9_reads_the_first_restart_of_the_window_and_not_a_later_one():
    v, _ = _timeouts([(at(23, 0), 1)], [_start(at(23, 30)), _start(at(22, 30))])
    assert (v["status"], v["result"]["start_known"]) == ("UNKNOWN", False)


def test_check9_reads_only_a_daemon_start_as_the_end_of_the_first_run():
    v, _ = _timeouts([(at(23, 0), 1)], [(at(22, 30), "systemd[1]: Started another.service.")])
    assert (v["status"], v["result"]["start_known"]) == ("PASS", True)


def test_check9_fails_on_twenty_lines_of_a_later_run_when_the_first_run_is_silent():
    """An hour at the limit is a FAIL from the lines alone. The silent run cannot take it away."""
    rows = [(at(23, 31, i), f"AA:BB:CC:DD:EE:02 {nc.MARK_H10_TIMEOUT}") for i in range(20)]
    v, lines = nc.check_h10_connect_rate(rows, DEVICES, 13, [_start(at(23, 30))])
    assert (v["status"], v["reason"]) == ("FAIL", "1 hour(s) at or above 20")
    assert v["result"]["start_known"] is False and lines[-1] == START_KNOWN_LINE


def test_check9_names_the_lower_bound_first_when_the_first_run_is_silent_too():
    v, lines = _timeouts([(at(23, 40), 25)], [_start(at(23, 30))])
    assert v["status"] == "UNKNOWN"
    assert v["reason"] == "the journal holds fewer lines than timeouts, so the count is a lower bound"
    assert v["result"]["start_known"] is False and lines[-1] == START_KNOWN_LINE


def test_run_gives_check9_the_daemon_starts_of_the_system_journal():
    sample = nc.sample_inputs()
    assert nc.run(sample)[8][0]["status"] == "PASS"
    early = sample._replace(system=[_start(at(18, 0)), *sample.system])
    v, lines = nc.run(early)[8]
    assert (v["gate"], v["status"], v["reason"]) == ("nightcheck-h10-connect-rate", "UNKNOWN", START_KNOWN_WHY)
    assert lines[-1] == START_KNOWN_LINE


# ── read 25 (#23700) · N1 to N4 ─────────────────────────────────────────────────────────────────────

SPARE = nc.Device("Sense", "Polar Sense EFGH5678", "AA:BB:CC:DD:EE:03", True)


def _stream(label, name, size=1_000):
    return nc.FileStat(f"/srv/tepna/captures/x/{name}", label, size, at(5, 42))


def test_check6_is_a_shortfall_when_a_device_of_the_config_wrote_no_stream_file():
    """N1. One file of the ring gave PASS for a night with no chest strap file."""
    v, lines = nc.check_coverage_census([_stream("ring", "ring_SPO2.dat")], [RING, H10])
    assert (v["status"], v["reason"]) == ("SHORTFALL", "no stream file with bytes for ['H10']")
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert v["result"]["devices"] == ["ring"] and v["result"]["missing_devices"] == ["H10"]
    assert v["criterion"]["threshold"] == 2
    both_halves(v)


def test_check6_names_each_missing_device_in_config_order():
    v, _ = nc.check_coverage_census([_stream("H10", "H10_ECG.txt")], [RING, H10, SENSE])
    assert v["reason"] == "no stream file with bytes for ['ring', 'Sense']"
    assert v["population"] == {"checked": 1, "eligible": 3, "excluded": 2}


def test_check6_does_not_ask_an_optional_device_for_a_stream_file():
    files = [_stream("ring", "ring_SPO2.dat"), _stream("H10", "H10_ECG.txt")]
    v, _ = nc.check_coverage_census(files, [RING, H10, SPARE])
    assert v["status"] == "PASS" and v["population"] == {"checked": 2, "eligible": 2, "excluded": 0}
    assert v["result"]["missing_devices"] == []
    # The same night with the Sense required is a shortfall: the flag is the only difference.
    assert nc.check_coverage_census(files, [RING, H10, SENSE])[0]["status"] == "SHORTFALL"
    both_halves(v)


def test_check6_still_lists_the_file_an_optional_device_wrote():
    files = [_stream("ring", "ring_SPO2.dat"), _stream("Sense", "Sense_PPG.txt")]
    v, lines = nc.check_coverage_census(files, [RING, SPARE])
    assert v["status"] == "PASS" and v["result"]["devices"] == ["Sense", "ring"]
    assert v["population"] == {"checked": 1, "eligible": 1, "excluded": 0} and len(lines) == 2


@pytest.mark.parametrize("devices", [[], [SPARE]])
def test_check6_is_not_applicable_when_the_config_names_no_device_that_must_record(devices):
    v, _ = nc.check_coverage_census([_stream("Sense", "Sense_PPG.txt")], devices)
    assert (v["status"], v["reason"]) == ("NOT_APPLICABLE", "the config names no device that must record")
    assert v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    both_halves(v)


def test_check6_reads_all_files_empty_as_a_fail_before_it_names_a_missing_device():
    """The files were read and hold no sample: that is measured, so it is not a shortfall."""
    v, _ = nc.check_coverage_census([_stream("ring", "ring_SPO2.dat", 0)], [RING, H10])
    assert v["status"] == "FAIL" and v["result"]["missing_devices"] == ["ring", "H10"]


def test_the_config_marks_an_optional_device_and_each_other_device_must_record():
    cfg = {
        "devices": [
            {"name": "Wellue O2Ring-S", "address": "aa:bb:cc:dd:ee:01"},
            {"name": "Polar Sense EFGH5678", "address": "aa:bb:cc:dd:ee:03", "optional": True},
            {"name": "Polar H10 ABCD1234", "address": "aa:bb:cc:dd:ee:02", "optional": False},
            {"name": "Polar H10 ABCD1234", "address": "aa:bb:cc:dd:ee:02"},
        ]
    }
    devices = nc.devices_from_config(cfg)
    assert [d.optional for d in devices] == [False, True, False, False]
    assert nc.expected_labels(devices) == ["ring", "H10"]  # config order, no repeat, no optional device
    assert RING.optional is False


def test_check2_is_a_shortfall_for_a_polar_device_of_the_config_with_no_sidecar():
    """N2. The population was the devices WITH a sidecar, so a PASS over one of two said nothing of the other."""
    v, lines = nc.check_radio_anchor_spread([sidecar("H10", tight())], DEVICES)
    assert (v["status"], v["reason"]) == ("SHORTFALL", "no judgement for ['Sense']")
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert v["result"]["eligible"] == ["H10", "Sense"] and v["result"]["unjudged"] == ["Sense"]
    assert lines[-1] == "- Sense: no sidecar in the night folders — not judged"
    both_halves(v)


def test_check2_passes_when_each_polar_device_of_the_config_was_judged():
    v, lines = nc.check_radio_anchor_spread([sidecar("H10", tight()), sidecar("Sense", tight())], DEVICES)
    assert v["status"] == "PASS" and v["reason"] is None and v["result"]["unjudged"] == []
    assert v["population"] == {"checked": 2, "eligible": 2, "excluded": 0} and len(lines) == 2
    both_halves(v)


def test_check2_fails_on_a_device_above_the_band_before_it_names_an_unjudged_device():
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", wide())], DEVICES)
    assert v["status"] == "FAIL" and "radio band" in v["reason"]
    assert v["result"]["unjudged"] == ["Sense"]
    both_halves(v)


def test_check2_is_not_run_when_the_config_names_a_polar_device_and_no_sidecar_exists():
    v, lines = nc.check_radio_anchor_spread([], DEVICES)
    assert (v["status"], v["reason"]) == ("NOT_RUN", "no Polar sidecar in the night folders")
    assert v["population"] == {"checked": 0, "eligible": 2, "excluded": 2}
    assert lines == [
        "- H10: no sidecar in the night folders — not judged",
        "- Sense: no sidecar in the night folders — not judged",
    ]
    both_halves(v)


def test_check2_is_not_applicable_with_no_polar_device_and_no_polar_sidecar():
    v, lines = nc.check_radio_anchor_spread([sidecar("ring", tight())], [RING])
    assert v["status"] == "NOT_APPLICABLE"
    assert v["reason"] == "no Polar device in the config and no Polar sidecar in the night folders"
    assert v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert nc.check_radio_anchor_spread([], [])[1] == ["- no sidecar to judge"]
    both_halves(v)


def test_check2_counts_a_polar_sidecar_of_a_device_the_config_does_not_name():
    """Config order first, then each other label in sorted order: no label counts twice."""
    v, _ = nc.check_radio_anchor_spread([sidecar("Sense", tight()), sidecar("H10", tight())], [RING])
    assert v["result"]["eligible"] == ["H10", "Sense"] and v["status"] == "PASS"
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", tight())], [SENSE, RING])
    assert v["result"]["eligible"] == ["Sense", "H10"] and v["status"] == "SHORTFALL"
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", tight())], [H10])
    assert v["result"]["eligible"] == ["H10"] and v["population"]["eligible"] == 1


def test_run_hands_check2_the_devices_of_the_config():
    sample = nc.sample_inputs()
    v, _ = nc.run(sample._replace(sidecars=[s for s in sample.sidecars if s.label == "H10"]))[1]
    assert (v["gate"], v["status"]) == ("nightcheck-radio-anchor-spread", "SHORTFALL")
    assert v["reason"] == "no judgement for ['Sense']"


def test_a_pull_is_closed_by_each_abandon_line_the_daemon_writes():
    """N3. The usual abandon fires 30 s after the open, on a bound INSIDE the op. The check knew the
    whole-op form only, so that pull closed nothing. The lines are built by the daemon's own function."""
    import capture

    for elapsed in (30.1, 300.0):
        line = f"ring: stored-session pull {capture._abandon_reason(elapsed, 300)} — resuming live capture."
        assert nc.pull_spans([(at(22, 0), nc.MARK_PULL_OPEN), (at(22, 5), line)]) == [(at(22, 0), at(22, 5))], line
    assert "was abandoned after 30.1s" in capture._abandon_reason(30.1, 300)
    assert "exceeded its 300s" in capture._abandon_reason(300.0, 300)


def test_check4_judges_a_false_night_ended_inside_a_pull_that_was_abandoned_early():
    import capture

    line = f"ring: stored-session pull {capture._abandon_reason(30.1, 300)} — resuming live capture."
    rows = [
        (at(22, 12, 0), nc.MARK_PULL_OPEN),
        (at(22, 12, 10), nc.MARK_IDLE_OFF),
        (at(22, 12, 20), nc.MARK_NIGHT_ENDED),
        (at(22, 12, 30), line),
    ]
    v, _ = nc.check_idle_off_mid_pull(rows, DEVICES)
    assert v["status"] == "FAIL" and v["result"] == {"pulls": 1, "idle_off_inside": 1, "false_alerts": 1}
    both_halves(v)


def _box_with_a_bad_sidecar(tmp_path):
    root = str(tmp_path / "srv")
    folder = nc.night_folders(root, "2026-11-01")[0]
    _touch(os.path.join(folder, "H10_ECG.txt"), "ecg", when=at(22, 0))
    bad = _touch(os.path.join(folder, "H10_RADIOCLOCK.csv"), "", when=at(22, 0))
    with open(bad, "wb") as fh:
        fh.write(SIDECAR_HEADER.encode() + b"\n1;2;\xff\xfe\n")
    stamp = at(22, 0).timestamp()
    os.utime(bad, (stamp, stamp))
    cfg = _touch(
        str(tmp_path / "config.yaml"), "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n"
    )
    return root, cfg


SIDECAR_UNREAD = "a RADIOCLOCK sidecar did not read (UnicodeDecodeError)"


def test_collect_names_a_sidecar_that_is_not_utf8_unread_and_keeps_the_rest_of_the_night(tmp_path):
    """N4. One bad byte in a sidecar gave exit 2 and no report for the whole night."""
    root, cfg = _box_with_a_bad_sidecar(tmp_path)
    got = nc.collect("2026-11-01", root=root, config=cfg, runner=FakeRun(ROW))
    assert got.unread == (("RADIOCLOCK sidecars", SIDECAR_UNREAD),)
    assert got.sidecars == [] and [f.label for f in got.files] == ["H10"]
    status = {v["gate"]: (v["status"], v["reason"]) for v, _ in nc.run(got)}
    why = f"the RADIOCLOCK sidecars did not read: {SIDECAR_UNREAD}"
    assert status["nightcheck-radioclock-census"] == ("NOT_RUN", why)
    assert status["nightcheck-radio-anchor-spread"] == ("NOT_RUN", why)
    assert status["nightcheck-coverage-census"] == ("PASS", None)


def test_main_writes_the_report_for_a_night_with_a_sidecar_that_is_not_utf8(tmp_path, monkeypatch, capsys):
    root, cfg = _box_with_a_bad_sidecar(tmp_path)
    monkeypatch.setattr(nc, "read_journal", lambda *a, **kw: [])
    out = str(tmp_path / "out")
    assert nc.main(["2026-11-01", "--root", root, "--config", cfg, "--out", out]) == 0
    assert capsys.readouterr().err == ""
    objs = json.load(open(os.path.join(out, "2026-11-01.verdicts.json"), encoding="utf-8"))
    assert {o["gate"]: o["status"] for o in objs}["nightcheck-radioclock-census"] == "NOT_RUN"
    assert SIDECAR_UNREAD in open(os.path.join(out, "2026-11-01.md"), encoding="utf-8").read()


def test_a_sidecar_that_does_not_open_is_unread_and_names_the_error_type(tmp_path):
    with pytest.raises(nc.Unread) as got:
        nc.read_sidecars([str(tmp_path / "absent_RADIOCLOCK.csv")], DEVICES)
    assert str(got.value) == "a RADIOCLOCK sidecar did not read (FileNotFoundError)"
    assert got.value.__suppress_context__


def test_main_does_not_call_a_reader_error_a_bad_night_date(monkeypatch, capsys):
    """Only the date is judged as a date. Another `ValueError` of `collect` keeps its own name."""

    def boom(*a, **kw):
        raise ValueError("a reader broke")

    monkeypatch.setattr(nc, "collect", boom)
    with pytest.raises(ValueError, match="a reader broke"):
        nc.main(["2026-11-01"])
    assert "is not a night date" not in capsys.readouterr().err
    assert nc.main(["2026-13-01"]) == 2
    assert "'2026-13-01' is not a night date" in capsys.readouterr().err


# ── Tern #23774 · an optional device with no sidecar is out of checks 1 and 2 ───────────────────────
BACKUP = nc.Device("Sense", "Polar Sense EFGH5678", "AA:BB:CC:DD:EE:03", True)


def test_judged_labels_leaves_out_an_optional_device_only_when_it_has_no_sidecar():
    assert nc.judged_labels([RING, H10, BACKUP], [sidecar("H10", tight())]) == ["H10"]
    assert nc.judged_labels([RING, H10, BACKUP], [sidecar("Sense", [], rows=0)]) == ["H10", "Sense"]
    # a second entry for the label that is not optional keeps the device in
    assert nc.judged_labels([H10, BACKUP, SENSE], []) == ["H10", "Sense"]
    assert nc.judged_labels([RING, BACKUP], []) == []


def test_check_1_gives_no_shortfall_for_an_optional_device_with_no_sidecar():
    v, _ = nc.check_radioclock_census([sidecar("H10", tight())], [RING, H10, BACKUP])
    assert (v["status"], v["reason"]) == ("PASS", None)
    assert v["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    assert v["criterion"]["threshold"] == 1


def test_check_1_keeps_an_optional_device_whose_sidecar_exists_with_no_row():
    v, _ = nc.check_radioclock_census([sidecar("H10", tight()), sidecar("Sense", [], rows=0)], [RING, H10, BACKUP])
    assert v["status"] == "SHORTFALL"
    assert v["reason"] == "no sidecar with rows for ['Sense']"
    assert v["population"]["eligible"] == 2


def test_check_1_names_the_optional_device_when_no_other_polar_device_is_in_the_config():
    v, _ = nc.check_radioclock_census([], [RING, BACKUP])
    assert v["status"] == "NOT_APPLICABLE"
    assert v["reason"] == (
        "each Polar device of the config is optional and has no sidecar, and only a Polar row carries a device clock"
    )
    v, _ = nc.check_radioclock_census([], [RING])
    assert v["reason"] == "no Polar device in the config, and only a Polar row carries a device clock"


def test_check_2_gives_no_shortfall_for_an_optional_device_with_no_sidecar():
    v, lines = nc.check_radio_anchor_spread([sidecar("H10", tight())], [RING, H10, BACKUP])
    assert (v["status"], v["reason"]) == ("PASS", None)
    assert v["result"]["eligible"] == ["H10"]
    assert v["result"]["unjudged"] == []
    assert not [ln for ln in lines if "Sense" in ln]


def test_check_2_keeps_an_optional_device_whose_sidecar_exists():
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", tight()), sidecar("Sense", tight(3))], [RING, H10, BACKUP])
    assert v["status"] == "SHORTFALL"
    assert v["reason"] == "no judgement for ['Sense']"
    assert v["result"]["eligible"] == ["H10", "Sense"]


def test_check_2_names_the_optional_device_when_no_other_polar_device_is_in_the_config():
    v, _ = nc.check_radio_anchor_spread([], [RING, BACKUP])
    assert v["status"] == "NOT_APPLICABLE"
    assert v["reason"] == (
        "each Polar device of the config is optional and has no sidecar and no Polar sidecar in the night folders"
    )
    v, _ = nc.check_radio_anchor_spread([], [RING])
    assert v["reason"] == "no Polar device in the config and no Polar sidecar in the night folders"


def test_the_spread_result_counts_the_devices_it_judged():
    """`judged` is the number of devices with a verdict of their own, beside the names in `unjudged`.
    A consumer reads the key by name (CI mutation survivors 114 and 115 of PR 8814)."""
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", tight()), sidecar("Sense", tight(3))], [RING, H10, BACKUP])
    assert v["result"]["judged"] == 1 and v["result"]["unjudged"] == ["Sense"]
    v2, _ = nc.check_radio_anchor_spread([sidecar("H10", tight()), sidecar("Sense", tight())], DEVICES)
    assert v2["result"]["judged"] == 2 and v2["result"]["unjudged"] == []
