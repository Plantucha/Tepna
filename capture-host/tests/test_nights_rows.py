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
import writers
from tests.test_fold_unit import FOLD_UNIT, HERE, _directives
from tests.test_night_lists import NIGHTS, _draw_src, _html, _join_src, _json, _node, _stream, _tree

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


@pytest.mark.parametrize("tag", writers.NOT_DEVICE_DATA_TAGS)
def test_a_log_of_the_day_after_does_not_keep_a_finished_night_open(root, tag):
    """The daemon opens a log after midnight, and its stamp gives it to the night before. It grows all day."""
    was = R.scan(root)["2026-09-19"]["newest"]
    log = os.path.join(_night(root, "2026-09-20"), f"Tepna_HOST_20260920000010_{tag}.csv")
    got = []
    for hours in (5, 6):
        with open(log, "a") as fh:
            fh.write("1\n")
        os.utime(log, (_later(hours), _later(hours)))
        got.append(R.scan(root)["2026-09-19"])
    assert got[0] == got[1], "the log grew, and no figure of the night can move"
    assert got[0]["newest"] == was
    assert R.closed(got[0]["newest"], _later(6), False)


def test_the_growth_of_a_log_of_the_night_itself_moves_no_row(root):
    """The premise of the rule above, on the index and not on the key: the stamp is the one of a recording."""
    logs = [
        os.path.join(_night(root, "2026-09-19"), f"{who}_20260919220000_{tag}")
        for who, tag in (
            ("Tepna_HOST", "LINK.csv"),
            ("Wellue_O2Ring-S_00000003", "OXYFRAME.txt"),
            ("Wellue_O2Ring-S_00000003", "RTCLOG.csv"),
            ("Polar_H10_00000001", "RADIOCLOCK.csv"),
        )
    ]
    rows = []
    for _ in range(2):
        for log in logs:
            with open(log, "a") as fh:
                fh.write("Phone timestamp;x\n" + "2026-09-19T23:59:00.000;1\n" * 50)
            os.utime(log, (_later(5), _later(5)))
        rows.append(dict(N.whole_rows(root, ["2026-09-19"]))["2026-09-19"])
    assert rows[0] == rows[1]
    assert "_OXYFRAME.txt" in json.dumps(rows[0]), "the row must name a log, or the equality says nothing"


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


# ── the reader (migration step 3) ───────────────────────────────────────────────────────────────


#: Noon of 09-22 on the clock of the box. The reader checks 09-20, 09-21 and 09-22.
NOON = time.mktime((2026, 9, 22, 12, 0, 0, 0, 0, -1))


@pytest.fixture
def quiet(root):
    """The made-up nights, with a last write long before `NOON`."""
    for f in _files(root):
        os.utime(os.path.join(root, f), (NOON - 9000, NOON - 9000))
    return root


def _shut_streams(monkeypatch):
    """Each function that opens a stream of a night, or writes, fails the test."""
    for name in ("cached_stats", "cached_row_end", "span_hours", "_tail_stamp", "_cache_save"):
        assert callable(getattr(N, name))
        monkeypatch.setattr(N, name, lambda *a, _n=name, **k: pytest.fail(f"{_n} was called"))
    monkeypatch.setattr(R, "_save", lambda *a: pytest.fail("the reader wrote the rows"))


def _by_night(said):
    return {r["night"]: r for r in said["rows"]}


def test_an_empty_cache_lists_each_night_as_not_computed_and_opens_no_stream(quiet, monkeypatch):
    _shut_streams(monkeypatch)
    before = _files(quiet)
    took = []
    for _ in range(5):
        t0 = time.perf_counter()
        said = R.listing(quiet, 60, NOON)
        took.append(time.perf_counter() - t0)
    assert said == {
        "rows": [{"night": n, "error": "not computed yet", "waits": "due"} for n in NIGHTS],
        "due": 4,
        "age_s": None,
    }
    long_after = R.listing(quiet, 60, NOON + 90 * 86400)
    assert [r["night"] for r in long_after["rows"]] == NIGHTS, "09-22 has no folder of its own"
    assert min(took) < 0.2, "the limit of the plan for the list of the nights"
    assert _files(quiet) == before


def test_the_reader_gives_each_stored_row_as_the_job_wrote_it(quiet, monkeypatch):
    R.fill(quiet, NOON)
    _shut_streams(monkeypatch)
    want = [R.load(quiet)[n]["row"] for n in NIGHTS]
    wrote = NOON - 7200
    os.utime(R.rows_path(quiet), (wrote, wrote))
    assert R.listing(quiet, 60, NOON) == {"rows": want, "due": 0, "age_s": 7200}
    assert R.listing(quiet, 60, wrote - 5.0)["age_s"] == 0, "a clock that went back gives no negative age"
    assert [r["night"] for r in R.listing(quiet, 2, NOON)["rows"]] == NIGHTS[-2:]


def test_a_short_pause_closes_a_night_only_when_the_daemon_says_that_nothing_records(quiet):
    now = NOON - 9000 + R.QUIET_S
    for body, waits in (({"recording": False}, "due"), ({}, "open"), ({"recording": True}, "recording")):
        _status(quiet, now, body)
        assert _by_night(R.listing(quiet, 60, now))["2026-09-20"]["waits"] == waits, body


def test_an_older_stored_row_stays_when_its_file_in_a_checked_folder_changes(quiet):
    """09-22 has no folder of its own, so its files are in the folder of 09-23. On 09-25 the reader checks 09-23
    to 09-25. It sees the changed file, and it leaves the row of 09-22 to the next tick of the job."""
    later = NOON + 3 * 86400
    R.fill(quiet, later)
    want = R.load(quiet)["2026-09-22"]["row"]
    day = _night(quiet, "2026-09-23")
    for f in os.listdir(day):
        os.utime(os.path.join(day, f), (NOON, NOON))
    assert R.scan(quiet)["2026-09-22"]["key"] != R.load(quiet)["2026-09-22"]["key"]
    said = R.listing(quiet, 60, later)
    assert _by_night(said)["2026-09-22"] == want and said["due"] == 0


def test_a_card_folder_out_of_scope_hides_no_other_one(root):
    """The disk gives the folders in no fixed order, so each one is asked for alone."""
    nights = ("2026-08-01", "2026-08-02", "2026-08-03")
    for n in nights:
        card = os.path.join(root, "captures", "cpap", "DATALOG", n.replace("-", ""))
        os.makedirs(card)
        with open(os.path.join(card, "no-stamp.edf"), "w") as fh:
            fh.write("x")
    whole = R.scan(root)
    for n in nights:
        assert R.scan(root, {n}) == {n: whole[n]}


@pytest.mark.parametrize(
    "recording, waits", [(True, "recording"), (False, "open"), (None, "open")], ids=["recording", "quiet", "unknown"]
)
def test_an_open_night_shows_its_files_and_no_figure(quiet, recording, waits):
    R.fill(quiet, NOON)
    whole = R.load(quiet)["2026-09-20"]["row"]
    now = NOON
    if recording is not None:
        _status(quiet, now, {"recording": recording})
    ecg = os.path.join(_night(quiet, "2026-09-20"), "Polar_VeritySense_00000002_20260920230500_PPG.txt")
    _stream(_path(ecg), "2026-09-20T23:05")
    os.utime(ecg, (now - 60, now - 60))
    said = R.listing(quiet, 60, now)
    row = _by_night(said)["2026-09-20"]
    assert (row["waits"], said["due"]) == (waits, 0) and "error" not in row
    assert os.path.relpath(ecg, os.path.join(quiet, "captures")) in row["PPGDex"]["files"]
    cells = {n: row[n] for n in N.NODES if row[n] is not None}
    assert set(cells) >= {"ECGDex", "PPGDex", "EEGDex"}
    for node, cell in cells.items():
        assert cell["pending"] is (N.NODES[node][1] is not None), node
        for figure in ("hours", "coverage", "fragments", "gaps_s", "span_s", "primaries", "wear", "reason"):
            assert cell[figure] is None, (node, figure)
    assert row["ECGDex"]["files"] == whole["ECGDex"]["files"] and row["ECGDex"]["bytes"] == whole["ECGDex"]["bytes"]
    assert (row["recording_start"], row["daytime"]) == (whole["recording_start"], whole["daytime"])


def test_an_open_night_reads_the_end_of_some_streams_and_nothing_more(quiet, monkeypatch):
    """The derived tools must know that an input holds a stamp. No pass over a stream, and no write."""
    R.fill(quiet, NOON)
    tail, read = N._tail_stamp, []
    _shut_streams(monkeypatch)
    monkeypatch.setattr(N, "_tail_stamp", lambda p, *a, **k: read.append(p) or tail(p, *a, **k))
    assert "waits" not in str(R.listing(quiet, 60, NOON)["rows"]) and read == [], "no night is open"
    ecg = os.path.join(_night(quiet, "2026-09-20"), "Polar_H10_00000001_20260920230000_ECG.txt")
    os.utime(ecg, (NOON - 60, NOON - 60))
    assert _by_night(R.listing(quiet, 60, NOON))["2026-09-20"]["waits"] == "open"
    assert ecg in read
    assert {os.path.basename(os.path.dirname(p)) for p in read} <= {"2026-09-20", "2026-09-21"}, "that night alone"


def test_an_old_night_that_holds_card_files_alone_waits_for_the_job(quiet):
    """No night folder holds this date or the date before it, so only the card names it."""
    R.fill(quiet, NOON)
    f = _path(quiet) / "captures" / "cpap" / "DATALOG" / "20260805" / "20260805_230000_BRP.edf"
    f.parent.mkdir(parents=True)
    f.write_bytes(b"0" * 300)
    os.utime(f, (1, 1))
    said = R.listing(quiet, 60, NOON)
    assert said["rows"][0] == {"night": "2026-08-05", "error": "not computed yet", "waits": "due"}
    assert [r["night"] for r in said["rows"]] == ["2026-08-05", *NIGHTS] and said["due"] == 1


def test_a_closed_night_whose_files_changed_waits_for_the_job(quiet):
    R.fill(quiet, NOON)
    ecg = os.path.join(_night(quiet, "2026-09-22"), "Polar_H10_00000001_20260922230000_ECG.txt")
    _stream(_path(ecg), "2026-09-22T23:00")
    os.utime(ecg, (NOON - 7200, NOON - 7200))
    said = R.listing(quiet, 60, NOON)
    assert _by_night(said)["2026-09-22"]["waits"] == "due" and said["due"] == 1
    assert [r["night"] for r in said["rows"] if "waits" not in r] == ["2026-09-19", "2026-09-20", "2026-09-24"]


def test_the_reader_opens_only_the_newest_days_and_the_ones_without_a_row(quiet, monkeypatch):
    for day in ("2026-08-01", "2026-08-02", "2026-08-03"):
        f = _path(_night(quiet, day)) / f"Polar_H10_00000001_{day.replace('-', '')}220000_ECG.txt"
        _stream(f, f"{day}T22:00")
        os.utime(f, (1, 1))
    R.fill(quiet, NOON)
    asked = []
    real = R.scan
    monkeypatch.setattr(R, "scan", lambda r, days=None: asked.append(days) or real(r, days))
    said = R.listing(quiet, 60, NOON)
    assert [r["night"] for r in said["rows"]] == ["2026-08-01", "2026-08-02", "2026-08-03", *NIGHTS]
    # 09-23 holds only the morning of the night before. It never gets a row, so it is read each time.
    assert asked == [{"2026-09-20", "2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24"}]
    rows = R.load(quiet)
    del rows["2026-08-02"]
    R._save(quiet, rows)
    said = R.listing(quiet, 60, NOON)
    assert _by_night(said)["2026-08-02"]["waits"] == "due" and said["due"] == 1
    assert asked[1] - asked[0] == {"2026-08-02", "2026-08-03"}, "the night and the day of its morning"


def test_a_night_whose_files_went_away_leaves_the_list_and_a_shut_folder_says_why(quiet, monkeypatch):
    R.fill(quiet, NOON)
    for f in os.listdir(_night(quiet, "2026-09-23")):
        os.remove(os.path.join(_night(quiet, "2026-09-23"), f))
    assert [r["night"] for r in R.listing(quiet, 60, NOON)["rows"]] == ["2026-09-19", "2026-09-20", "2026-09-24"]
    real = os.listdir

    def shut(p):
        if p.endswith("2026-09-23"):
            raise PermissionError(13, "Permission denied")
        return real(p)

    monkeypatch.setattr(R.os, "listdir", shut)
    row = _by_night(R.listing(quiet, 60, NOON))["2026-09-23"]
    assert set(row) == {"night", "error"} and row["error"].startswith("PermissionError")


def test_a_file_that_goes_away_costs_one_open_night_and_not_the_list(quiet, monkeypatch):
    def gone(*a, **k):
        raise FileNotFoundError(2, "gone")

    monkeypatch.setattr(N, "_side_lists", gone)
    row = N.names_row(quiet, "2026-09-19")
    assert row == {"night": "2026-09-19", "error": "FileNotFoundError: [Errno 2] gone"}


def test_a_folder_name_that_is_no_date_has_no_next_day():
    assert R._with_next({"2026-02-30", "2026-02-28"}) == {"2026-02-30", "2026-02-28", "2026-03-01"}


def test_the_rows_are_parsed_again_only_after_the_job_wrote_them(quiet, monkeypatch):
    R.fill(quiet, NOON)
    R.listing(quiet, 60, NOON)
    with monkeypatch.context() as m:
        m.setattr(R, "load", lambda r: pytest.fail("the file was parsed again"))
        assert len(R.listing(quiet, 60, NOON)["rows"]) == 4
    rows = R.load(quiet)
    rows["2026-09-19"]["row"]["night"] = "written again"
    R._save(quiet, rows)
    assert R.listing(quiet, 60, NOON)["rows"][0]["night"] == "written again"


# ── the page ────────────────────────────────────────────────────────────────────────────────────


def _drawn(rows, pending, age):
    """The shipped `renderNights` over the lean form of `rows`, both tabs, as the text of the table and the
    line above it. The solid verdicts are left out, because they come from another request."""
    html = _html()
    a = html.index("function nJobSays(){")
    return _node(
        "const esc=String, nHrs=h=>h==null?'?':h+' h', nMB=String, NIGHT_SOLID={}, NIGHTS_OPEN_MONTHS=new Set(['2026-09']);"
        + "const nSolidTxt=()=>['a','b'], nSolidCls=()=>'unk', nSolidCell=()=>'<td>solid</td>', nTabs=()=>{}, nLoadSolid=()=>{};"
        + "const nMonth=String, EL={}; const N_SOLID_TXT={}, N_SOLID_CLS={};"
        + "const $=k=>EL[k]=EL[k]||{style:{setProperty(){}}, querySelectorAll:()=>[]}; const document={querySelectorAll:()=>[]};"
        + f"let NIGHTS_ERR=null, NIGHTS_PENDING={pending}, NIGHTS_AGE_S={json.dumps(age)};"
        + _draw_src(html)
        .replace("const NIGHTS_OPEN_MONTHS = new Set();", "")
        .replace("const nMonth =", "const unusedMonth =")
        + _join_src(html)
        + html[html.index("function agoSecs(s){") : html.index("}", html.index("function agoSecs(s){") + 60) + 1]
        + html[a : html.index("/* ── THE FILE LISTS TRAVEL APART", a)]
        + f"const NIGHTS={json.dumps([N.lean_row(r) for r in rows])}.map(nUnfoldRow);"
        + "console.log(JSON.stringify(['dev','fus'].map(t=>{ NIGHTS_TAB=t; renderNights();"
        + " return [EL['#nightsTable'].innerHTML, EL['#nightsWhy'].textContent, EL['#nightsOverview'].innerHTML]; })));"
    )


def test_the_page_says_why_a_night_has_no_figures(quiet):
    R.fill(quiet, NOON)
    now = NOON
    _status(quiet, now, {"recording": True})
    ecg = os.path.join(_night(quiet, "2026-09-20"), "Polar_H10_00000001_20260920234500_ECG.txt")
    _stream(_path(ecg), "2026-09-20T23:45")
    os.utime(ecg, (now - 60, now - 60))
    late = os.path.join(_night(quiet, "2026-09-22"), "Polar_H10_00000001_20260922230000_ECG.txt")
    _stream(_path(late), "2026-09-22T23:00")
    os.utime(late, (now - 7200, now - 7200))
    said = R.listing(quiet, 60, now)
    assert [r.get("waits") for r in said["rows"]] == [None, "recording", "due", None]
    for tab, (table, why, strip) in zip(("dev", "fus"), _drawn(said["rows"], said["due"], 300), strict=True):
        rows = {n: table[table.index(f'id="nrow-{n}') :].split('<tr class="')[0] for n in NIGHTS}
        assert "not computed yet — the background job fills this row" in rows["2026-09-22"]
        assert "not recorded" not in rows["2026-09-22"] and "not indexed" not in rows["2026-09-22"]
        assert "not measured" not in table[table.index('id="ndr-2026-09-20') :].split('<tr class="')[0], "the drawer"
        assert "recording now" in rows["2026-09-20"] and "longest" not in rows["2026-09-20"]
        assert "%" not in rows["2026-09-20"].replace("width:0%", ""), "an open night shows no coverage"
        assert "recording now" not in rows["2026-09-19"] and "not computed" not in rows["2026-09-19"]
        assert why.endswith(" 1 night is not computed yet; the background job last wrote a row 5m ago."), tab
        assert strip.count('class="nsq unk" data-go="2026-09-22"') == strip.count('data-go="2026-09-22"') > 3


def _night_parts(rows, night):
    """`(row, drawer)` of one night as the page draws it, in the device tab and in the fused tab."""
    out = []
    for table, _why, _strip in _drawn(rows, 0, 300):
        out.append([table[table.index(f'id="{k}-{night}') :].split('<tr class="')[0] for k in ("nrow", "ndr")])
    return out


def test_a_fusion_with_no_input_yet_does_not_say_that_the_night_had_none(quiet):
    """The ring's PPG is the one file of the night, and the Integrator does not read it."""
    for name in os.listdir(_night(quiet, "2026-09-23")):
        os.remove(os.path.join(_night(quiet, "2026-09-23"), name))
    ring = _path(_night(quiet, "2026-09-23")) / "Wellue_O2Ring-S_0003_20260923003500_PPG.txt"
    _stream(ring, "2026-09-23T00:35")
    for wrote, says, not_says in (
        (NOON - 60, "no file yet", "no inputs this night"),
        (NOON - 90000, "no inputs this night", "no file yet"),
    ):
        os.utime(ring, (wrote, wrote))
        R.fill(quiet, NOON)
        _dev, fused = _night_parts(R.listing(quiet, 60, NOON)["rows"], "2026-09-22")
        for text in fused:
            assert says in text and not_says not in text
        assert f'title="{says}"' in fused[0] and f">{says}</span>" in fused[0]


@pytest.mark.parametrize("recording, says", [(True, "recording now"), (False, "not closed yet")])
def test_a_device_without_a_file_can_still_start_while_the_night_is_open(quiet, recording, says):
    """09-22 holds one H10 stream. Open, its other devices have no file yet. Closed, they recorded nothing."""
    R.fill(quiet, NOON)
    for name in os.listdir(_night(quiet, "2026-09-23")):
        os.utime(os.path.join(_night(quiet, "2026-09-23"), name), (NOON - 60, NOON - 60))
    ring = _path(_night(quiet, "2026-09-23")) / "Wellue_O2Ring-S_0003_20260923003500_PPG.txt"
    _stream(ring, "2026-09-23T00:35")
    os.utime(ring, (NOON - 60, NOON - 60))
    _status(quiet, NOON, {"recording": recording})
    said = R.listing(quiet, 60, NOON)

    (row, drawer), (fused, fused_drawer) = _night_parts(said["rows"], "2026-09-22")
    for text in (row, drawer, fused, fused_drawer):
        assert "not recorded" not in text and "recorded nothing" not in text and "no inputs this night" not in text
    assert "no file yet" in drawer
    assert "has no file yet" in row and "the Verity has no file yet — open PPGDex" in row
    assert re.search(rf'<span class="sub ">{says}</span>', row), "the H10 cell itself says why it has no figure"
    for name in ("2026-09-23/" + n for n in os.listdir(_night(quiet, "2026-09-23"))):
        os.utime(os.path.join(quiet, "captures", name), (NOON - 90000, NOON - 90000))
    R.fill(quiet, NOON)
    (row, drawer), (fused, fused_drawer) = _night_parts(R.listing(quiet, 60, NOON)["rows"], "2026-09-22")
    for text in (row, drawer, fused, fused_drawer):
        assert "no file yet" not in text
    assert "not recorded" in row and "not recorded this night" in drawer
    assert "the Verity recorded nothing this night — open PPGDex" in row


def test_the_page_says_that_the_job_never_wrote_and_is_silent_when_no_night_waits(quiet):
    said = R.listing(quiet, 60, NOON)
    (_t, why, _s), _fus = _drawn(said["rows"], said["due"], said["age_s"])
    assert why.endswith(" 4 nights are not computed yet; the background job has not written a row yet.")
    R.fill(quiet, NOON)
    said = R.listing(quiet, 60, NOON)
    (table, why, _s), _fus = _drawn(said["rows"], said["due"], said["age_s"])
    assert "background job" not in why + table


def test_a_folded_month_counts_the_nights_that_wait(quiet):
    rows = [{"night": f"2026-08-{d:02d}", "error": "not computed yet", "waits": "due"} for d in range(1, 32)]
    more = [{"night": f"2026-07-{d:02d}", "error": "not computed yet", "waits": "due"} for d in range(30, 32)]
    (table, _w, _s), _fus = _drawn(more + rows, 33, None)
    assert "2 nights · 2 not computed yet · 0 with a short device" in table
