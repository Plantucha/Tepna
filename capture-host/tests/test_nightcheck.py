# tepna-capture — tests/test_nightcheck.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`nightcheck.py` — the nine morning criteria of NIGHTCHECK-2026-11-01-BRIEF §2, each over synthetic
input, and each verdict validated by both halves of the contract.

The check ran box-local for a month and no fixture could reach it (§5 open item 1). These are the
fixtures: a journal row list, a sidecar written into `tmp_path`, a watchdog line, a file stat. Every
status branch of every check has one, because a status nothing reaches is a status nobody can trust.
"""

import datetime as dt
import json
import os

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
    whole = FakeRun("")
    assert nc.read_journal(T0, T1, (), runner=whole) == []
    assert "-u" not in whole.argv


def test_a_journal_read_that_returned_no_output_at_all_is_no_rows_not_a_crash():
    assert nc.read_journal(T0, T1, (), runner=FakeRun(None)) == []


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


def test_an_unreadable_or_malformed_config_names_no_device_rather_than_guessing_one(tmp_path):
    assert nc.read_config(str(tmp_path / "nope.yaml")) is None
    assert nc.read_config(_touch(str(tmp_path / "bad.yaml"), "devices: [\n  - name: x\n :::\n")) is None
    assert nc.read_config(_touch(str(tmp_path / "list.yaml"), "- a\n- b\n")) is None
    good = _touch(str(tmp_path / "ok.yaml"), "devices:\n  - name: Polar H10 x\n    address: aa:bb:cc:dd:ee:02\n")
    assert nc.read_config(good) == {"devices": [{"name": "Polar H10 x", "address": "aa:bb:cc:dd:ee:02"}]}


def test_collect_reads_the_box_once_and_drops_the_run_and_seam_sidecars_from_the_stream_census(tmp_path):
    root = str(tmp_path / "srv")
    folders = nc.night_folders(root, "2026-11-01")
    _touch(os.path.join(folders[0], "H10_RADIOCLOCK.csv"), SIDECAR_HEADER + "\n1;2;3\n", when=at(22, 0))
    _touch(os.path.join(folders[0], "Polar_H10_ABCD1234_ECG.txt"), "ecg", when=at(22, 1))
    _touch(os.path.join(folders[1], "ring_SPO2.dat"), "spo2", when=at(5, 0))
    _touch(os.path.join(folders[1], "Polar_H10_ABCD1234_PPGRUNS.txt"), "runs", when=at(5, 1))
    _touch(os.path.join(folders[1], "Polar_H10_ABCD1234_SEAMS.txt"), "seams", when=at(5, 2))
    _touch(os.path.join(root, "captures", "watchdog.log"), "line\n")
    cfg = _touch(
        str(tmp_path / "config.yaml"), "devices:\n  - name: Polar H10 ABCD1234\n    address: aa:bb:cc:dd:ee:02\n"
    )
    runner = FakeRun("2026-11-01T22:10:05.000001+01:00 vigil x: hi\n")
    got = nc.collect("2026-11-01", root=root, config=cfg, runner=runner)
    assert got.night == "2026-11-01" and (got.t0, got.t1) == (T0, T1)
    assert [d.label for d in got.devices] == ["H10"]
    assert [s.label for s in got.sidecars] == ["H10"]
    assert sorted(os.path.basename(f.path) for f in got.files) == ["Polar_H10_ABCD1234_ECG.txt", "ring_SPO2.dat"]
    assert got.watchdog == ["line"] and len(got.capture) == 1 and len(got.system) == 1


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


def test_check2_excludes_a_polar_device_whose_rows_were_too_few_to_judge():
    v, _ = nc.check_radio_anchor_spread([sidecar("H10", tight()), sidecar("Sense", tight(4))])
    assert v["status"] == "PASS" and v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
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
    v, lines = nc.check_coverage_census(files, DEVICES)
    assert v["status"] == "PASS" and v["result"] == {"files": 2, "devices": ["H10", "ring"]}
    assert lines[0] == "- H10 `Polar_H10_<serial>_ECG.txt`: 9,400,000 B, last write 11-02 05:44"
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
    assert v["status"] == "PASS" and v["result"] == {"total": 2, "worst_hour": 2, "hours_over": 0}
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
    assert bad["status"] == "FAIL" and bad["result"] == {"total": 20, "worst_hour": 20, "hours_over": 1}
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
    ],
)
def test_a_usage_error_or_an_unreadable_night_exits_2_and_says_which(args, needle, capsys):
    assert nc.main(args) == 2
    assert needle in capsys.readouterr().err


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
