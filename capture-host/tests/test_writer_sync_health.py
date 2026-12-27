# tepna-capture — tests/test_writer_sync_health.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A disk barrier that fails is a failure. It is not a completed barrier, and a later flush does not end it."""

import errno
import logging
import os

import pytest
import writers

EIO = OSError(errno.EIO, "eio")


class _Disk:
    """`os.fsync` with an answer that the test sets."""

    def __init__(self, monkeypatch):
        self.error = None
        self.calls = 0
        monkeypatch.setattr(writers.os, "fsync", self)
        monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: writers._do_fsync(dup, health))

    def __call__(self, fd):
        self.calls += 1
        if self.error is not None:
            raise self.error


@pytest.fixture
def disk(monkeypatch):
    return _Disk(monkeypatch)


@pytest.fixture
def said(caplog):
    caplog.set_level(logging.INFO, logger="tepna-capture")
    return lambda: [(r.levelname, r.getMessage()) for r in caplog.records]


def test_a_failed_barrier_is_counted_and_has_no_time(tmp_path, disk, said):
    path = str(tmp_path / "f.txt")
    w = writers.StreamWriter(path, "ecg", fsync=True)
    disk.error = EIO
    w.flush()
    w.flush()
    assert disk.calls == 2, "a failed barrier leaves the next one free to run"
    assert (w.flush_failures, w.rows_lost, w.fsync_max_ms, w._health.fsync_last_ms) == (2, 0, None, None)
    assert writers.writer_health([w]) == {"flush_failures": 2, "rows_lost": 0, "fsync_max_ms": None}
    # Two flushes passed, and neither one says "writing again" about a disk that confirmed nothing.
    assert said() == [("WARNING", f"{path}: SYNC FAILED (EIO) — written rows may NOT be on disk")]
    w.close()


def test_only_a_completed_barrier_ends_the_state_and_the_count_stays(tmp_path, disk, said):
    path = str(tmp_path / "f.txt")
    w = writers.StreamWriter(path, "ecg", fsync=True)
    failed = ("WARNING", f"{path}: SYNC FAILED (EIO) — written rows may NOT be on disk")
    disk.error = EIO
    w.flush()
    disk.error = None
    w.flush()
    w.flush()
    again = "the disk confirms rows again, after 1 failed sync(s) — the rows before stay unconfirmed"
    assert said() == [failed, ("INFO", f"{path}: {again}")]
    assert w.flush_failures == 1 and w.fsync_max_ms >= 0.0
    disk.error = EIO
    w.flush()
    assert said()[2:] == [failed], "a second episode is said too"
    assert w.flush_failures == 2
    w.close()


def test_a_flush_failure_and_a_barrier_failure_are_two_states(tmp_path, said):
    h = writers._FlushHealth("f.txt")
    h.failed(EIO)
    h.fsync_failed(EIO)
    assert (h.flushes_failed, h.syncs_failed, h.failures) == (1, 1, 2)
    h.ok()
    assert said()[2:] == [("INFO", "f.txt: writing again, after 1 failed flush(es) and 0 lost row(s)")]
    assert (h._failing, h._sync_failing) == (False, True)
    h.note_fsync(1.0)
    assert len(said()) == 4, "the flush did not end the state of the barrier"
    assert h._sync_failing is False


def test_a_new_file_has_no_failed_barrier():
    h = writers._FlushHealth("f.txt")
    assert (h._sync_failing, h.flushes_failed, h.syncs_failed, h.failures) == (False, 0, 0, 0)
    assert h._sync_failing is False


def test_no_free_descriptor_is_a_failed_barrier(tmp_path, monkeypatch, disk, said):
    """The file is open and its rows are not confirmed, so this is not a handle that is gone."""
    h = writers._FlushHealth("f.txt")

    def full(fd):
        raise OSError(errno.EMFILE, "too many open files")

    monkeypatch.setattr(writers.os, "dup", full)
    with open(tmp_path / "f.txt", "w") as fh:
        h.fsync(fh)
    assert (disk.calls, h.failures, h._fsync_pending) == (0, 1, False)
    assert said() == [("WARNING", "f.txt: SYNC FAILED (EMFILE) — written rows may NOT be on disk")]


def test_a_failed_barrier_closes_its_descriptor_and_frees_the_slot(tmp_path, disk):
    h = writers._FlushHealth("f.txt")
    h._fsync_pending = True
    disk.error = EIO
    with open(tmp_path / "f.txt", "w") as fh:
        dup = os.dup(fh.fileno())
        writers._do_fsync(dup, h)
        with pytest.raises(OSError):
            os.fstat(dup)
    assert h._fsync_pending is False
