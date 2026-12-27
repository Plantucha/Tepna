# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The rows of the Nights list are computed before a person asks (migration step 2, 2026-12-26).

The proof is an equality over made-up nights: the kept row = the row that `index_nights` computes, and its
stream figures = a direct `stream_stats` of the same file, field by field. The rest holds the promises of the
job: an open night has no row, capture comes first, one failure loses one night, and nothing is written
outside `<root>/run/`."""

import builtins
import hashlib
import json
import os
import re
import time
import types

import pytest

import nightqc
import nights_index as N
import nights_rows as R
from tests.test_fold_unit import FOLD_UNIT, HERE, _directives
from tests.test_night_lists import NIGHTS, _json, _stream, _tree

UNIT = os.path.join(HERE, "systemd", "tepna-nights.service")
TIMER = os.path.join(HERE, "systemd", "tepna-nights.timer")


@pytest.fixture
def root(tmp_path, monkeypatch):
    """The made-up nights of step 1, a cold cache, and no memory of another test."""
    monkeypatch.setattr(N, "_cache_loaded_from", None)
    _tree(tmp_path)
    return str(tmp_path)


def _later(hours=2.0):
    return time.time() + hours * 3600


def _status(root, now, body):
    path = os.path.join(root, "captures", "status.json")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(body if isinstance(body, str) else json.dumps(body))
    os.utime(path, (now, now))


def _files(root):
    return {os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs}


# ── the equality ────────────────────────────────────────────────────────────────────────────────


def test_a_kept_row_is_the_row_that_the_index_computes(root):
    said = R.fill(root, _later())
    kept = R.load(root)
    assert sorted(kept) == NIGHTS and said["computed"] == said["nights"] == 4
    want = {r["night"]: r for r in N.index_nights(root, budget_s=None)}
    assert {n: k["row"] for n, k in kept.items()} == _json(want)
    assert N.pending_count([k["row"] for k in kept.values()]) == 0


def test_each_stream_figure_equals_a_direct_read_field_by_field(root):
    R.fill(root, _later())
    checked = 0
    for kept in R.load(root).values():
        for node in N.NODES:
            cell = kept["row"][node]
            if cell is None or cell["coverage"] is None:
                continue
            files = [os.path.join(root, "captures", f) for f in cell["files"]]
            direct = [s for f in files if not f.endswith(".edf") and (s := N.stream_stats(f)) is not None]
            fields = sorted(N._STATS_KEYS)
            assert [cell[k] for k in fields] in [[s[k] for k in fields] for s in direct], node
            checked += 1
    assert checked >= 8, "the equality must hold figures, or it says nothing"


def test_the_kept_statistics_are_the_ones_the_web_server_reads(root, monkeypatch):
    """The server is another process. It must take each figure from the cache and pass over no stream."""
    R.fill(root, _later())
    monkeypatch.setattr(N, "_cache_loaded_from", None)
    monkeypatch.setattr(N, "stream_stats", lambda *a: pytest.fail("a stream was read again"))
    assert N.pending_count(N.index_nights(root, budget_s=None)) == 0


def test_the_names_alone_give_the_same_nights_as_the_index(root):
    cap = os.path.join(root, "captures")
    os.makedirs(os.path.join(cap, "2026-09-28"))
    open(os.path.join(cap, "2026-09-28", "Polar_VeritySense_00000002_20260928200000_PPG.txt"), "w").close()
    with open(os.path.join(cap, "2026-09-28", "Tepna_HOST_20260928120000_CLOCK.csv"), "w") as fh:
        fh.write("a\n1\n")
    assert sorted(R.scan(root)) == sorted(r["night"] for r in N.index_nights(root)) == NIGHTS


def test_the_key_and_the_last_write_of_each_night_exactly(tmp_path):
    """A key that moved with no change of a file would compute each night again, so its recipe is held here."""
    cap = tmp_path / "captures"
    for name, size, wrote in (
        ("2026-09-19/Polar_H10_00000001_20260919220000_ECG.txt", 1, 100),
        ("2026-09-19/Polar_H10_00000001_20260919220000_ECGRUNS.txt", 0, 300),
        ("2026-09-19/Polar_H10_00000001_20260919230000_ECG.txt", 0, 900),
        ("2026-09-19/Tepna_HOST_20260919120000_CLOCK.csv", 5, 900),
        ("2026-09-20/Polar_H10_00000001_20260920010000_RR.txt", 7, 200),
        ("2026-09-21/WORN.csv", 3, 900),
        ("2026-09-22/ring_ECGRUNS.txt", 3, 900),
        ("cpap/DATALOG/20260926/20260926_013000_BRP.edf", 4, 400),
        ("cpap-ble/DATALOG/20260925/no-stamp.edf", 6, 500),
    ):
        path = cap / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("x" * size)
        os.utime(path, (wrote, wrote))

    def key(*parts):
        return hashlib.sha256("\n".join(parts).replace("|", "\0").encode()).hexdigest()[:16]

    first = key(
        "2026-09-19/Polar_H10_00000001_20260919220000_ECG.txt|1|100000000000",
        "2026-09-19/Polar_H10_00000001_20260919220000_ECGRUNS.txt|0|300000000000",
        "2026-09-20/Polar_H10_00000001_20260920010000_RR.txt|7|200000000000",
        "Tepna_HOST_20260919120000_CLOCK.csv",
    )
    card = key(
        "cpap-ble/DATALOG/20260925/no-stamp.edf|6|500000000000",
        "cpap/DATALOG/20260926/20260926_013000_BRP.edf|4|400000000000",
    )
    assert R.scan(str(tmp_path)) == {
        "2026-09-19": {"key": first, "newest": 300.0, "error": None},
        "2026-09-25": {"key": card, "newest": 500.0, "error": None},
    }


def test_one_pattern_answers_for_each_glob_and_for_nothing_between_them():
    """The module makes its patterns at the import, so this call is the one that a test can see."""
    any_of = R._any_of(("*_ECG.txt", "*RUNS.?sv"))
    names = ("a_ECG.txt", "aRUNS.csv", "a_ECG.txtx", "aRUNS.txt", "ECG.txt", "")
    assert [bool(any_of.match(n)) for n in names] == [True, True, False, False, False, False]


# ── what makes a night due ──────────────────────────────────────────────────────────────────────


def _night(root, day):
    return os.path.join(root, "captures", day)


def test_a_second_tick_computes_nothing_and_reads_no_stream(root, monkeypatch):
    R.fill(root, _later())
    before = open(R.rows_path(root)).read()
    monkeypatch.setattr(N, "whole_rows", lambda *a: pytest.fail("a night was computed again"))
    said = R.fill(root, _later())
    assert (said["computed"], said["left"], said["failed"]) == (0, 0, [])
    assert open(R.rows_path(root)).read() == before


@pytest.mark.parametrize("change", ["grow", "touch", "add", "remove", "sidecar", "stampless", "cpap"])
def test_a_change_of_its_files_makes_one_night_due(root, change):
    ecg = os.path.join(_night(root, "2026-09-19"), "Polar_H10_00000001_20260919220000_ECG.txt")
    old = R.scan(root)
    if change == "grow":
        with open(ecg, "a") as fh:
            fh.write("2026-09-19T22:01:00.000;1\n")
    elif change == "touch":
        os.utime(ecg, (1, 1))
    elif change == "add":
        with open(ecg.replace("220000", "231500"), "w") as fh:
            fh.write("x\n")
    elif change == "remove":
        os.remove(ecg)
    elif change == "sidecar":
        with open(ecg.replace("ECG.txt", "ECGRUNS.txt"), "a") as fh:
            fh.write("1\n")
    elif change == "stampless":
        with open(os.path.join(_night(root, "2026-09-19"), "ring_RTCLOG.csv"), "w") as fh:
            fh.write("x\n")
    else:
        with open(os.path.join(root, "captures", "cpap", "DATALOG", "20260919", "20260920_013000_BRP.edf"), "w") as fh:
            fh.write("0" * 300)
    new = R.scan(root)
    assert [n for n in NIGHTS if new[n]["key"] != old[n]["key"]] == ["2026-09-19"]


def test_the_empty_stream_of_a_charger_and_the_growing_clock_log_make_no_night_due(root):
    old = R.scan(root)
    open(os.path.join(_night(root, "2026-09-19"), "Polar_VeritySense_00000002_20260919230000_PPG.txt"), "w").close()
    clock = os.path.join(_night(root, "2026-09-19"), "Tepna_HOST_20260919120000_CLOCK.csv")
    with open(clock, "a") as fh:
        fh.write("2\n")
    os.utime(clock, (_later(9), _later(9)))
    with open(os.path.join(_night(root, "2026-09-19"), "notes.txt"), "w") as fh:
        fh.write("no stamp, and no pattern of the index\n")
    assert R.scan(root) == old


def test_the_wear_log_of_the_date_makes_its_night_due_and_does_not_keep_it_open(root):
    log = os.path.join(_night(root, "2026-09-19"), "WORN.csv")
    keys, newest = [], []
    for body, wrote in ((None, 0), ("a\n", 10), ("a\nb\n", 10), ("a\nb\n", 4e9)):  # it comes, grows, is written again
        if body is not None:
            with open(log, "w") as fh:
                fh.write(body)
            os.utime(log, (wrote, wrote))
        got = R.scan(root)
        keys.append({n: got[n]["key"] for n in NIGHTS})
        newest.append({n: got[n]["newest"] for n in NIGHTS})
    assert len({k["2026-09-19"] for k in keys}) == 4
    assert all(len({k[n] for k in keys}) == 1 for n in NIGHTS[1:])
    assert newest == [newest[0]] * 4, "the log grows until midnight on a day with no recording"


def test_a_changed_wear_log_gives_the_night_a_new_row(root):
    """The Verity of the night has a hole after its first rows. The log says first nothing, then `not worn`."""
    day = _night(root, "2026-09-20")
    name = "Polar_VeritySense_00000002_20260920230000_PPG.txt"
    with open(os.path.join(day, name), "w") as fh:
        fh.write("Phone timestamp;x\n")
        for m in (0, 1, 2, 9, 10):
            fh.writelines(f"2026-09-20T23:{m:02d}:{s:02d}.000;1\n" for s in range(60))
    R.fill(root, _later())
    old = R.load(root)["2026-09-20"]["row"]["PPGDex"]["wear"]
    with open(os.path.join(day, "WORN.csv"), "w") as fh:
        fh.write("Phone timestamp;device;worn;reason\n")
        fh.writelines(f"2026-09-20T23:{m:02d}:00.000;Polar VeritySense 00000002;0;x\n" for m in range(11))
    assert R.fill(root, _later())["computed"] == 1
    new = R.load(root)["2026-09-20"]["row"]["PPGDex"]["wear"]
    assert new != old and new["unworn_s"] > 0
    want = {r["night"]: r for r in N.index_nights(root, budget_s=None)}
    assert R.load(root)["2026-09-20"]["row"] == _json(want["2026-09-20"])


def test_a_new_file_of_the_morning_belongs_to_the_night_before(root):
    old = R.scan(root)
    day = _night(root, "2026-09-20")
    with open(os.path.join(day, "Polar_H10_00000001_20260920063000_RR.txt"), "w") as fh:
        fh.write("x\n")
    new = R.scan(root)
    assert [n for n in NIGHTS if new[n]["key"] != old[n]["key"]] == ["2026-09-19"]


def test_a_file_that_goes_away_during_the_scan_and_a_folder_are_no_files(root, monkeypatch):
    want = R.scan(root)
    os.makedirs(os.path.join(_night(root, "2026-09-19"), "Polar_H10_00000001_20260919223300_ECG.txt"))
    os.makedirs(os.path.join(root, "captures", "cpap", "DATALOG", "20260925", "20260925_230000_BRP.edf"))
    real = os.listdir
    ghost = "Polar_H10_00000001_20260919224400_ECG.txt"
    monkeypatch.setattr(R.os, "listdir", lambda p: [ghost, *real(p)] if p.endswith("2026-09-19") else real(p))
    assert R.scan(root) == want and sorted(want) == NIGHTS, "the ghost comes first, and each file after it counts"


# ── an open night, and capture first ────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "quiet,recording,want",
    [
        (R.QUIET_S - 1, False, False),
        (R.QUIET_S, False, True),
        (R.QUIET_S, True, False),
        (R.QUIET_S, None, False),
        (nightqc._SESSION_GAP_SEC - 1, None, False),
        (nightqc._SESSION_GAP_SEC, None, True),
        (nightqc._SESSION_GAP_SEC, True, True),
    ],
)
def test_a_night_closes_after_a_quiet_time_that_depends_on_what_the_daemon_says(quiet, recording, want):
    assert R.closed(1000.0, 1000.0 + quiet, recording) is want


def test_only_a_fresh_claim_of_the_daemon_counts(root):
    now = time.time()
    assert R.records(root, now) is None, "no status file"
    for body, want in (
        ({"recording": True}, True),
        ({"recording": False}, False),
        ({}, None),
        ("[1]", None),
        ({"recording": 1}, None),
    ):
        _status(root, now, body)
        assert R.records(root, now) is want, body
    _status(root, now, '{"recording": tr')
    assert R.records(root, now) is None
    _status(root, now - R.STATUS_FRESH_S, {"recording": False})
    assert R.records(root, now) is False
    _status(root, now - R.STATUS_FRESH_S - 1, {"recording": False})
    assert R.records(root, now) is None


def test_an_open_night_gets_no_row(root):
    now = _later()
    fresh = os.path.join(_night(root, "2026-09-22"), "Polar_H10_00000001_20260922230000_ECG.txt")
    _stream(_path(fresh), "2026-09-22T23:00")
    os.utime(fresh, (now - 60, now - 60))
    said = R.fill(root, now)
    assert sorted(R.load(root)) == [n for n in NIGHTS if n != "2026-09-22"]
    assert (said["open"], said["computed"]) == (1, 3)


def test_the_claim_that_nothing_records_closes_the_nights_early(root):
    now = max(s["newest"] for s in R.scan(root).values()) + R.QUIET_S
    _status(root, now, {"recording": False})
    said = R.fill(root, now)
    assert (said["recording"], said["open"], said["computed"]) == (False, 0, 4)
    assert R.records(root, now + R.STATUS_FRESH_S + 1) is None


def _path(p):
    import pathlib

    return pathlib.Path(p)


def test_one_tick_computes_one_night_while_a_device_records_newest_first(root):
    now = _later()
    _status(root, now, {"recording": True})
    for done in range(1, 5):
        said = R.fill(root, now)
        assert (said["computed"], said["left"]) == (1, 4 - done)
        assert sorted(R.load(root)) == NIGHTS[-done:]
    assert R.fill(root, now)["computed"] == 0


# ── a failure costs one night ───────────────────────────────────────────────────────────────────


def test_each_row_is_kept_before_the_next_one_starts(root, monkeypatch):
    real = N._night_row

    def one_then_killed(captures, night_dir, *a):
        if night_dir.endswith(NIGHTS[-2]):
            raise KeyboardInterrupt
        return real(captures, night_dir, *a)

    monkeypatch.setattr(N, "_night_row", one_then_killed)
    with pytest.raises(KeyboardInterrupt):
        R.fill(root, _later())
    assert sorted(R.load(root)) == NIGHTS[-1:]


def test_a_night_that_fails_keeps_its_error_and_is_due_again(root, monkeypatch):
    real = N.night_entry

    def broken(captures, night_dir, *a):
        if night_dir.endswith(NIGHTS[0]):
            raise OSError("the disk did not answer")
        return real(captures, night_dir, *a)

    monkeypatch.setattr(N, "night_entry", broken)
    said = R.fill(root, _later())
    assert said["failed"] == [NIGHTS[0]] and said["computed"] == 4
    assert R.load(root)[NIGHTS[0]]["row"]["error"] == "OSError: the disk did not answer"
    monkeypatch.undo()
    said = R.fill(root, _later())
    assert (said["computed"], said["failed"]) == (1, [])
    assert "error" not in R.load(root)[NIGHTS[0]]["row"]


def test_a_folder_that_cannot_be_listed_is_named_and_gets_no_row(root, monkeypatch):
    # The Verity file after midnight belongs to the night that is lost, so it is no part of this claim.
    whole, real = R.scan(root), os.listdir

    def shut(p):
        if p.endswith("2026-09-19"):
            raise PermissionError(13, "Permission denied")
        return real(p)

    monkeypatch.setattr(R.os, "listdir", shut)
    got = R.scan(root)
    lost = got.pop("2026-09-19")
    assert lost["key"] is None and lost["error"].startswith("PermissionError")
    assert got == {n: s for n, s in whole.items() if n != "2026-09-19"}, "the folders after it are still read"
    said = R.fill(root, _later())
    assert (said["unreadable"], said["open"], said["computed"]) == (["2026-09-19"], 0, 3)
    assert "2026-09-19" not in R.load(root)


def test_the_row_of_a_night_that_left_the_disk_goes_too(root):
    R.fill(root, _later())
    for d in ("cpap/DATALOG/20260924",):
        for f in os.listdir(os.path.join(root, "captures", d)):
            os.remove(os.path.join(root, "captures", d, f))
    said = R.fill(root, _later())
    assert sorted(R.load(root)) == NIGHTS[:-1] and said["computed"] == 0


# ── the file ────────────────────────────────────────────────────────────────────────────────────


def test_it_writes_two_files_under_run_and_changes_no_other(root):
    before = {f: os.stat(os.path.join(root, f)).st_mtime_ns for f in _files(root)}
    R.fill(root, _later())
    assert _files(root) - set(before) == {f"run/{N._CACHE_NAME}", f"run/nights-rows-{R.CODE}.json"}
    assert {f: os.stat(os.path.join(root, f)).st_mtime_ns for f in before} == before


def test_a_kept_row_says_which_key_it_has_and_when_it_was_computed(root, monkeypatch):
    now = _later()
    monkeypatch.setattr(R.time, "time", lambda: now)
    R.fill(root, now)
    keys = {n: s["key"] for n, s in R.scan(root).items()}
    kept = R.load(root)
    assert all(set(k) == {"key", "computed_s", "row"} for k in kept.values())
    assert {n: (k["key"], k["computed_s"]) for n, k in kept.items()} == {n: (keys[n], round(now)) for n in NIGHTS}


def test_each_text_file_of_the_job_names_its_encoding(root, monkeypatch):
    now = _later()
    _status(root, now, {"recording": False})
    seen, real = set(), builtins.open

    def spy(path, mode="r", *a, **k):
        name = os.path.basename(str(path))
        if name == "status.json" or name.startswith(("nights-rows-", N._CACHE_NAME)):
            seen.add((re.sub(r"\.\d+\.tmp$", ".tmp", name), mode, k.get("encoding")))
        return real(path, mode, *a, **k)

    monkeypatch.setattr(builtins, "open", spy)
    R.fill(root, now)
    R.load(root)
    rows = os.path.basename(R.rows_path(root))
    assert seen >= {
        ("status.json", "r", "utf-8"),
        (rows, "r", "utf-8"),
        (f"{rows}.tmp", "w", "utf-8"),
        (f"{N._CACHE_NAME}.tmp", "w", "utf-8"),
    }
    assert {encoding for _, _, encoding in seen} == {"utf-8"}


def test_the_code_names_the_file_and_each_source_moves_it(tmp_path, monkeypatch):
    assert R._code() == R.CODE and len(R.CODE) == 12
    for name in R._SOURCES:
        (tmp_path / name).write_bytes(open(os.path.join(R._HERE, name), "rb").read())
    monkeypatch.setattr(R, "_HERE", str(tmp_path))
    assert R._code() == R.CODE
    seen = {R.CODE}
    for name in R._SOURCES:
        with open(tmp_path / name, "ab") as fh:
            fh.write(b"\n")
        seen.add(R._code())
    assert len(seen) == 1 + len(R._SOURCES)


def test_a_file_that_is_absent_broken_or_of_another_shape_holds_no_row(root):
    assert R.load(root) == {}
    os.makedirs(os.path.join(root, "run"))
    for text in ("{no", "[1]"):
        with open(R.rows_path(root), "w") as fh:
            fh.write(text)
        assert R.load(root) == {}


def test_the_files_of_old_code_go_and_the_newest_two_stay(root):
    run = os.path.join(root, "run")
    os.makedirs(run)
    for i, code in enumerate(("cc", "bb", "dd", "aa")):  # the age decides, not the name
        open(R.rows_path(root, code), "w").close()
        os.utime(R.rows_path(root, code), (i, i))
    R.fill(root, _later())
    left = {f for f in os.listdir(run) if f.startswith("nights-rows-")}
    assert left == {f"nights-rows-{c}.json" for c in ("dd", "aa", R.CODE)}


# ── the command and its unit ────────────────────────────────────────────────────────────────────


def test_the_command_says_what_it_computed_and_is_silent_when_nothing_was_due(root, capsys, monkeypatch):
    now = _later()
    monkeypatch.setattr(R.time, "time", lambda: now)
    assert R.main(["--root", root]) == 0
    out = capsys.readouterr().out
    assert out.startswith(f"nights-rows {R.CODE} ") and '"computed": 4' in out
    assert R.main(["--root", root]) == 0
    assert capsys.readouterr().out == ""


def test_the_line_of_the_command_exactly(root, capsys, monkeypatch):
    said = {"computed": 1, "unreadable": []}
    monkeypatch.setattr(R, "fill", lambda *a: said if a == (root, 5.0) else pytest.fail(f"called with {a}"))
    monkeypatch.setattr(R, "time", types.SimpleNamespace(time=lambda: 5.0, monotonic=iter([100.0, 102.5]).__next__))
    assert R.main(["--root", root]) == 0
    assert capsys.readouterr().out == f"nights-rows {R.CODE} {json.dumps(said)} in 2.5 s\n"


def test_a_folder_that_holds_no_captures_is_a_wrong_command_line(tmp_path, capsys):
    assert R.main(["--root", str(tmp_path)]) == 2
    assert capsys.readouterr().err.startswith("usage:") and os.listdir(tmp_path) == []


@pytest.mark.parametrize("argv", [[], ["--root"], ["--rot", "."], ["--root", "/nonexistent"], ["--root", ".", "x"]])
def test_a_wrong_command_line_writes_nothing_and_exits_2(argv, capsys):
    assert R.main(argv) == 2
    assert capsys.readouterr().err.startswith("usage: nights_rows.py --root")


def test_the_unit_can_write_one_folder_and_yields_to_capture():
    unit, fold = _directives(UNIT), _directives(FOLD_UNIT)
    assert unit["ProtectSystem"] == "strict" and unit["ReadWritePaths"] == "/srv/tepna/run"
    for key in ("Nice", "CPUWeight", "IOSchedulingClass", "OOMScoreAdjust", "MemorySwapMax", "User"):
        assert unit[key] == fold[key], key
    assert unit["MemoryMax"] == "1G"
    assert unit["ExecStart"].endswith("/python nights_rows.py --root /srv/tepna")


def test_the_timer_waits_for_the_end_of_a_run():
    timer = _directives(TIMER)
    assert timer["OnUnitInactiveSec"] == "10min" and "OnCalendar" not in timer
