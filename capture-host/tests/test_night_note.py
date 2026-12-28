# tepna-capture — tests/test_night_note.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`night_note` — a private note beside the night. All notes and nights here are made up."""

import datetime as dt
import errno
import json
import os
import stat
import threading

import battery_health
import battery_history
import cpap_clock_companion
import diskguard
import night_note as nn
import night_report
import nightqc
import nights_index
import pytest
import stitch_31d
import webmon

AT = dt.datetime(2031, 3, 5, 2, 14, 9)


V1_NO_LIST = json.dumps({"schema": nn.SCHEMA, "notes": 3}).encode()
V2 = json.dumps({"schema": {**nn.SCHEMA, "version": 2}, "notes": [], "extra": "kept"}).encode()


def _file(tmp_path, night="2031-03-04"):
    return tmp_path / "notes" / f"{night}.json"


def test_the_first_note_makes_the_file_beside_the_night_and_not_in_it(tmp_path):
    (tmp_path / "2031-03-04").mkdir()
    assert nn.add(str(tmp_path), at=AT, text="woke up") == {
        "night": "2031-03-04",
        "at": "2031-03-05T02:14:09",
        "count": 1,
    }
    assert json.loads(_file(tmp_path).read_text("utf-8")) == {
        "schema": {"name": "tepna.night-notes", "version": 1},
        "night": "2031-03-04",
        "notes": [{"at": "2031-03-05T02:14:09", "text": "woke up", "by": "monitor"}],
    }
    assert os.listdir(tmp_path / "2031-03-04") == []
    assert os.listdir(tmp_path / "notes") == ["2031-03-04.json"], "no temporary file stays"


def test_only_the_owner_of_the_daemon_can_read_the_notes(tmp_path):
    nn.add(str(tmp_path), at=AT, text="woke up")
    assert stat.S_IMODE(_file(tmp_path).stat().st_mode) == 0o600
    assert stat.S_IMODE((tmp_path / "notes").stat().st_mode) == 0o700


def test_a_second_note_is_added_and_the_first_stays(tmp_path):
    nn.add(str(tmp_path), at=AT, text="woke up")
    assert nn.add(str(tmp_path), at=AT, text="maska dolů — ž", by="other")["count"] == 2
    raw = _file(tmp_path).read_bytes()
    assert "maska dolů — ž".encode() in raw, "a person can read the file as it is"
    assert raw.endswith(b"}\n")
    assert raw.startswith(b'{\n  "schema"')
    assert [(n["text"], n["by"]) for n in json.loads(raw)["notes"]] == [
        ("woke up", "monitor"),
        ("maska dolů — ž", "other"),
    ]


@pytest.mark.parametrize("junk", [b"{half", b"\xff\xfe", b"[]", b'"x"', b"{}", b'{"notes": 3}', V1_NO_LIST, V2])
def test_a_file_that_is_not_notes_moves_aside_with_its_bytes(tmp_path, junk):
    (tmp_path / "notes").mkdir()
    _file(tmp_path).write_bytes(junk)
    assert nn.add(str(tmp_path), at=AT, text="woke up")["count"] == 1
    assert (tmp_path / "notes" / "2031-03-04.json.unread-1").read_bytes() == junk
    # A second bad file takes the next free name and replaces nothing.
    _file(tmp_path).write_bytes(b"again")
    nn.add(str(tmp_path), at=AT, text="woke up")
    assert (tmp_path / "notes" / "2031-03-04.json.unread-1").read_bytes() == junk
    assert (tmp_path / "notes" / "2031-03-04.json.unread-2").read_bytes() == b"again"


def test_no_free_name_for_an_unread_file_raises_and_every_file_stays(tmp_path, monkeypatch):
    monkeypatch.setattr(nn, "UNREAD_MAX", 2)
    for junk in (b"first", b"second"):
        _file(tmp_path).parent.mkdir(exist_ok=True)
        _file(tmp_path).write_bytes(junk)
        nn.add(str(tmp_path), at=AT, text="woke up")
    _file(tmp_path).write_bytes(b"third")
    with pytest.raises(OSError) as refused:
        nn.add(str(tmp_path), at=AT, text="woke up")
    assert refused.value.args == (errno.EEXIST, "no free name for an unread file")
    files = {p.name: p.read_bytes() for p in (tmp_path / "notes").iterdir()}
    name = "2031-03-04.json"
    assert files == {name: b"third", f"{name}.unread-1": b"first", f"{name}.unread-2": b"second"}


def test_a_file_that_does_not_open_raises_and_nothing_is_written(tmp_path):
    _file(tmp_path).mkdir(parents=True)
    with pytest.raises(IsADirectoryError):
        nn.add(str(tmp_path), at=AT, text="woke up")
    assert os.listdir(tmp_path / "notes") == ["2031-03-04.json"]


def test_a_failed_write_keeps_the_notes_that_were_there(tmp_path, monkeypatch):
    nn.add(str(tmp_path), at=AT, text="woke up")
    before = _file(tmp_path).read_bytes()

    def full(_fd):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(nn.os, "fsync", full)
    with pytest.raises(OSError) as e:
        nn.add(str(tmp_path), at=AT, text="a private sentence")
    assert "private" not in str(e.value)
    assert _file(tmp_path).read_bytes() == before


def test_a_save_syncs_the_file_and_then_the_folder(tmp_path, monkeypatch):
    kinds = []
    real = os.fsync

    def spy(fd):
        kinds.append((stat.S_ISDIR(os.fstat(fd).st_mode), _file(tmp_path).exists()))
        real(fd)

    monkeypatch.setattr(nn.os, "fsync", spy)
    nn.add(str(tmp_path), at=AT, text="woke up")
    assert kinds == [(False, False), (True, True)]


def test_saves_at_the_same_time_lose_no_note(tmp_path):
    ts = [threading.Thread(target=nn.add, args=(str(tmp_path),), kwargs={"at": AT, "text": str(i)}) for i in range(24)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    got = json.loads(_file(tmp_path).read_text("utf-8"))["notes"]
    assert sorted(int(n["text"]) for n in got) == list(range(24))


@pytest.mark.parametrize(
    "at,night",
    [
        ("2031-03-04T11:59:59", "2031-03-03"),
        ("2031-03-04T12:00:00", "2031-03-04"),
        ("2031-03-04T23:59:59", "2031-03-04"),
        ("2031-03-05T00:00:00", "2031-03-04"),
    ],
)
def test_the_night_is_the_night_of_the_judge(at, night):
    when = dt.datetime.fromisoformat(at)
    assert nn.night_of(when) == night
    begin, end = nightqc.night_key_band(nightqc.floating_stamp_s(when.strftime("%Y%m%d%H%M%S")))
    noon = nightqc.floating_stamp_s(night.replace("-", "") + "120000")
    assert begin == noon < end


def test_the_time_is_the_time_of_the_press():
    now = 1_930_000_000.0
    assert nn.press_time(now, 0) == dt.datetime.fromtimestamp(now)
    assert nn.press_time(now, 90_000) == dt.datetime.fromtimestamp(now - 90)
    assert nn.press_time(now, 12 * 3600 * 1000) == dt.datetime.fromtimestamp(now - 12 * 3600)


@pytest.mark.parametrize("age", [None, True, False, -1, 12 * 3600 * 1000 + 1, 1.5, "5", [], float("nan")])
def test_an_age_that_is_not_credible_gives_no_time(age):
    assert nn.press_time(1_930_000_000.0, age) is None


@pytest.mark.parametrize(
    "raw,want",
    [
        ("  woke up \n", "woke up"),
        ("x", "x"),
        ("x" * 500, "x" * 500),
        ("x" * 501, None),
        ("", None),
        (" \n", None),
        (None, None),
        (7, None),
        ("half \ud83d", None),
        ("whole \U0001f634", "whole \U0001f634"),
        (["woke up"], None),
    ],
)
def test_a_text_is_kept_whole_or_refused(raw, want):
    assert nn.clean_text(raw) == want


def _companion_days(captures):
    c = cpap_clock_companion
    cls = next(v for v in vars(c).values() if isinstance(v, type) and v.__module__ == c.__name__ and "days" in vars(v))
    me = object.__new__(cls)
    me.captures_dir = captures
    return me.days


READERS = {
    "battery_health.update": lambda c: battery_health.update(c, [], dt.date(2031, 3, 6), None),
    "battery_history.build": battery_history.build,
    "cpap_clock_companion.days": _companion_days,
    "diskguard.list_nights": diskguard.list_nights,
    "night_report.newest_night": night_report.newest_night,
    "nights_index.list_nights": lambda c: nights_index.list_nights(os.path.dirname(c)),
    "stitch_31d._night_dirs": stitch_31d._night_dirs,
    "webmon.newest_night": webmon.newest_night,
    "webmon.written_night": webmon.written_night,
}


def _made_up_night(captures, night):
    d = captures / night
    d.mkdir(parents=True)
    (d / f"Polar_H10_00000000_{night.replace('-', '')}220000_ECG.txt").write_text("Phone timestamp;x\n")


@pytest.mark.parametrize("name", sorted(READERS))
def test_no_reader_takes_the_notes_folder_for_a_night(tmp_path, name):
    captures = tmp_path / "captures"
    _made_up_night(captures, "2031-03-04")
    before = READERS[name](str(captures))
    nn.add(str(captures), at=AT, text="woke up")
    assert READERS[name](str(captures)) == before


@pytest.mark.parametrize("name", sorted(set(READERS) - {"battery_health.update", "battery_history.build"}))
def test_the_same_readers_do_see_a_new_night(tmp_path, name):
    """The control: the answer moves for a real night folder, so the equality above is not an empty one."""
    captures = tmp_path / "captures"
    _made_up_night(captures, "2031-03-04")
    before = READERS[name](str(captures))
    _made_up_night(captures, "2031-03-05")
    newest = next((captures / "2031-03-05").iterdir())
    os.utime(newest, (4_000_000_000, 4_000_000_000))
    assert READERS[name](str(captures)) != before
