# tepna-capture — tests/test_status_write_off_loop.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""status_loop builds the status text on the loop and writes the file in a thread.

The write held the event loop for 520 to 707 ms inside fold window 5: the rename waited on the
filesystem that the fold shares. These tests pin the split. The loop serializes STATUS, which only it
changes, and `_write_status_file` does the file work off the loop thread."""

import asyncio
import json
import os
import threading

import capture
from tests.test_capture_coverage_100 import _run, _stop_after


def _loop(monkeypatch, tmp_path):
    monkeypatch.setitem(capture.STATUS, "devices", {})
    monkeypatch.setattr(capture.writers, "live_loss_check", lambda prev: ([], {}))
    monkeypatch.setattr(capture.writers, "open_writer_paths", lambda: [])
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    try:
        _run(capture.status_loop(str(tmp_path)))
    finally:
        capture._STOP.clear()


def test_the_status_write_runs_off_the_loop_thread_with_the_text_the_loop_built(tmp_path, monkeypatch):
    calls = []
    real = capture._write_status_file

    def spy(path, text):
        calls.append((threading.current_thread() is threading.main_thread(), path, text))
        real(path, text)

    monkeypatch.setattr(capture, "_write_status_file", spy)
    _loop(monkeypatch, tmp_path)
    assert len(calls) == 1
    on_main, path, text = calls[0]
    assert on_main is False
    assert path == capture.status_path(str(tmp_path), capture.INSTANCE)
    assert text == json.dumps(json.loads(text), indent=2)
    assert json.loads(text)["live_loss"] == capture.STATUS["live_loss"]
    with open(path, encoding="utf-8") as fh:
        assert fh.read() == text


def test_a_failed_status_write_is_logged_and_the_loop_ends_cleanly(tmp_path, monkeypatch, caplog):
    def boom(path, text):
        raise OSError("disk gone")

    monkeypatch.setattr(capture, "_write_status_file", boom)
    with caplog.at_level("WARNING"):
        _loop(monkeypatch, tmp_path)
    assert any(r.getMessage() == "status write: OSError('disk gone')" for r in caplog.records)


def test_the_file_write_makes_its_directory_and_renames_from_its_own_tmp(tmp_path, monkeypatch):
    path = str(tmp_path / "run" / "status.json")
    renames = []
    real_replace = os.replace

    def spy_replace(src, dst):
        renames.append((src, dst))
        real_replace(src, dst)

    monkeypatch.setattr(capture.os, "replace", spy_replace)
    capture._write_status_file(path, '{\n  "a": 1\n}')
    assert renames == [(path + ".tmp", path)]
    assert sorted(os.listdir(tmp_path / "run")) == ["status.json"]
    with open(path, encoding="utf-8") as fh:
        assert fh.read() == '{\n  "a": 1\n}'


def test_a_second_write_replaces_the_first_whole(tmp_path):
    path = str(tmp_path / "status.json")
    capture._write_status_file(path, '{"old": "a much longer first text"}')
    capture._write_status_file(path, '{"new": 1}')
    with open(path, encoding="utf-8") as fh:
        assert fh.read() == '{"new": 1}'


def test_a_stale_tmp_from_a_crashed_write_never_leaks_into_the_status(tmp_path):
    path = str(tmp_path / "status.json")
    with open(path + ".tmp", "w", encoding="utf-8") as fh:
        fh.write('{"half": ')
    capture._write_status_file(path, '{"new": 1}')
    with open(path, encoding="utf-8") as fh:
        assert fh.read() == '{"new": 1}'
