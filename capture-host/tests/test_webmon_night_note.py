# tepna-capture — tests/test_webmon_night_note.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`POST /api/night-note` — the note button of the monitor. All notes and nights here are made up.

The privacy half is the reason for this file: the text goes into the note file and into no answer, no log
line and no state."""

import datetime as dt
import json
import logging

import night_note as nn
import pytest
import webmon
from tests.test_webmon_api import _mk, _serve

NOW = dt.datetime(2031, 3, 5, 2, 14, 9).timestamp()
SECRET = "zq-made-up-sentence"


@pytest.fixture(autouse=True)
def _clock(monkeypatch):
    monkeypatch.setattr(webmon._time, "time", lambda: NOW)


def _post(app, **kw):
    async def go(c):
        r = await c.post("/api/night-note", **kw)
        return r.status, await r.json()

    return _serve(app, go)


def _files(tmp_path):
    return sorted(str(p.relative_to(tmp_path)) for p in (tmp_path / "captures").rglob("*") if p.is_file())


def test_a_note_is_saved_at_the_time_of_the_press(tmp_path):
    status, j = _post(_mk(tmp_path)[0], json={"text": " woke up ", "age_ms": 9_000})
    assert (status, j) == (200, {"ok": True, "night": "2031-03-04", "at": "2031-03-05T02:14:00", "count": 1})
    doc = json.loads((tmp_path / "captures" / "notes" / "2031-03-04.json").read_text("utf-8"))
    assert doc["notes"] == [{"at": "2031-03-05T02:14:00", "text": "woke up", "by": "monitor"}]


def test_the_box_names_the_night_and_the_time_before_the_save(tmp_path):
    async def go(c):
        r = await c.get("/api/night-note")
        return r.status, await r.json()

    assert _serve(_mk(tmp_path)[0], go) == (
        200,
        {"ok": True, "night": "2031-03-04", "at": "2031-03-05T02:14:09"},
    )
    assert not (tmp_path / "captures").exists(), "a question writes nothing"


def test_the_text_is_in_no_answer_no_log_and_no_state(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    app = _mk(tmp_path)[0]

    async def go(c):
        out = []
        for body in ({"text": SECRET, "age_ms": 0}, {"text": SECRET, "age_ms": -1}, {"text": SECRET * 99, "age_ms": 0}):
            out.append(await (await c.post("/api/night-note", json=body)).text())
        for path in ("/api/state", "/api/probe-night", "/api/night-note"):
            out.append(await (await c.get(path)).text())
        return out

    answers = _serve(app, go)
    assert SECRET in (tmp_path / "captures" / "notes" / "2031-03-04.json").read_text("utf-8")
    assert all(SECRET not in a for a in answers)
    assert SECRET not in caplog.text


@pytest.mark.parametrize(
    "body,word",
    [
        ({}, "text"),
        ({"text": "", "age_ms": 0}, "text"),
        ({"text": "x" * 501, "age_ms": 0}, "500"),
        ({"text": f"{SECRET} \ud83d", "age_ms": 0}, "whole character"),
        ({"text": "woke up"}, "age_ms"),
        ({"text": "woke up", "age_ms": -5}, "age_ms"),
        ({"text": "woke up", "age_ms": True}, "age_ms"),
    ],
)
def test_a_bad_request_says_what_is_wrong_and_writes_nothing(tmp_path, body, word):
    status, j = _post(_mk(tmp_path)[0], json=body)
    assert status == 400 and j["ok"] is False and word in j["error"]
    assert _files(tmp_path) == []


def test_a_body_that_is_not_an_object_is_refused(tmp_path):
    assert _post(_mk(tmp_path)[0], data="[]")[0] == 400
    assert _files(tmp_path) == []


def test_a_night_name_in_the_request_reaches_no_path(tmp_path):
    _post(_mk(tmp_path)[0], json={"text": "woke up", "age_ms": 0, "night": "../../x"})
    assert _files(tmp_path) == ["captures/notes/2031-03-04.json"]


def test_a_write_that_fails_is_a_500_that_names_the_error_only(tmp_path, monkeypatch):
    def refuse(*_a, **_k):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(nn, "add", refuse)
    status, j = _post(_mk(tmp_path)[0], json={"text": SECRET, "age_ms": 0})
    assert status == 500
    assert j == {"ok": False, "error": "the note is not saved: ENOSPC"}
