# tepna-capture — tests/test_torn_tail.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE RESUME RULE, IN ONE PLACE. Sixteen sites append to a file an earlier process left behind. The rule
# is one function, so its byte positions are pinned here, and the writers' own suites pin that they call it.

import builtins
import datetime as dt
import os

import pytest

import torn_tail
import writers
from torn_tail import BLOCK, cut_torn_tail


@pytest.mark.parametrize(
    "prior, kept",
    [
        (b"", b""),
        (b"x", b""),  # no whole line: nothing an append may follow
        (b"\n", b"\n"),
        (b"a\n", b"a\n"),
        (b"a\nb", b"a\n"),
        (b"a\nb\n", b"a\nb\n"),
        (b"\nb", b"\n"),
    ],
)
def test_the_cut_keeps_every_whole_line_and_no_other_byte(tmp_path, prior, kept):
    p = tmp_path / "f.txt"
    p.write_bytes(prior)
    assert cut_torn_tail(str(p)) is (kept != b"")
    assert p.read_bytes() == kept


def test_an_ABSENT_file_is_not_a_resume_and_is_not_created(tmp_path):
    p = tmp_path / "none.txt"
    assert cut_torn_tail(str(p)) is False
    assert not p.exists()


@pytest.mark.parametrize("torn", [BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 2 * BLOCK + 1])
def test_a_torn_row_longer_than_a_block_is_cut_at_its_own_newline(tmp_path, torn):
    """The newline sits on, before and after a block edge, so each off-by-one keeps a wrong byte count."""
    p = tmp_path / "long.txt"
    p.write_bytes(b"head\nrow\n" + b"z" * torn)
    assert cut_torn_tail(str(p)) is True
    assert p.read_bytes() == b"head\nrow\n"


def test_a_long_file_with_NO_newline_is_emptied(tmp_path):
    p = tmp_path / "all-torn.txt"
    p.write_bytes(b"z" * (2 * BLOCK + 7))
    assert cut_torn_tail(str(p)) is False
    assert p.read_bytes() == b""


class _Counting:
    """A file object that counts the bytes read and the truncate calls."""

    def __init__(self, fh, log):
        self._fh, self._log = fh, log

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self._fh.close()

    def read(self, n):
        data = self._fh.read(n)
        self._log.append(("read", len(data)))
        return data

    def truncate(self, n):
        self._log.append(("truncate", n))
        return self._fh.truncate(n)

    def seek(self, *a):
        return self._fh.seek(*a)


def _counted(monkeypatch, path):
    log = []
    monkeypatch.setattr(torn_tail, "open", lambda *a, **k: _Counting(builtins.open(*a, **k), log), raising=False)
    cut_torn_tail(str(path))
    return log


def test_the_cost_is_ONE_BLOCK_whatever_the_file_size(tmp_path, monkeypatch):
    """The defect: a torn tail read the whole stream on the event loop (board #18909)."""
    p = tmp_path / "big.txt"
    p.write_bytes(b"a row of samples\n" * 40_000 + b"torn")
    whole = 17 * 40_000
    assert _counted(monkeypatch, p) == [("read", BLOCK), ("truncate", whole)]


def test_a_second_block_is_read_ALONE(tmp_path, monkeypatch):
    p = tmp_path / "two.txt"
    p.write_bytes(b"head\n" + b"z" * (BLOCK + 10))
    assert _counted(monkeypatch, p) == [("read", BLOCK), ("read", 15), ("truncate", 5)]
    p.write_bytes(b"head\n" + b"z" * (2 * BLOCK + 10))  # a block with bytes on BOTH sides of it
    assert _counted(monkeypatch, p) == [("read", BLOCK), ("read", BLOCK), ("read", 15), ("truncate", 5)]


def test_a_HEALTHY_tail_is_never_truncated(tmp_path, monkeypatch):
    """A captured byte is immutable: a file that needs no cut gets no write call."""
    p = tmp_path / "ok.txt"
    p.write_bytes(b"a\nb\n")
    assert _counted(monkeypatch, p) == [("read", 4)]


# ── each sidecar of a stream resumes by the same rule (#20011) ───────────────────────────────────────
_AT = dt.datetime(2026, 10, 4, 21, 30, 0)


def _seams(d):
    side = writers._SeamSidecar(str(d / "s_ECG.txt"), "ecg")
    side.feed(_AT, 1_000_000_000)
    return side


_SIDECARS = [
    pytest.param(_seams, "s_ECGSEAMS.txt", "# final stream=ecg ", id="seams"),
    pytest.param(
        lambda d: writers._RunSidecar(str(d / "s_PPG.txt"), "ppg", 30), "s_PPGRUNS.txt", "# runs=0 ", id="stuck"
    ),
    pytest.param(
        lambda d: writers._CounterGapSidecar(str(d / "s_MUSE.txt"), "muse"),
        "s_MUSERUNS.txt",
        "# final rule=counter-gap ",
        id="counter-gap",
    ),
    pytest.param(
        lambda d: writers._ClockGapSidecar(str(d / "s_SPO2.csv"), "spo2"),
        "s_SPO2RUNS.csv",
        "# final rule=clock-gap ",
        id="clock-gap",
    ),
]


@pytest.mark.parametrize("make, name, last", _SIDECARS)
def test_a_SIDECAR_resumes_after_its_last_whole_line(tmp_path, make, name, last):
    """The next line of a sidecar can be its close line. Fused with a torn row, no reader finds it."""
    (tmp_path / name).write_text("# head\nrow;1\nrow;2;to")
    make(tmp_path).close()
    lines = (tmp_path / name).read_text().splitlines()
    assert lines[:2] == ["# head", "row;1"]
    assert lines[-1].startswith(last)
    assert not any("row;2" in line for line in lines), lines  # a resumed seam file states its axis again


@pytest.mark.parametrize("make, name, last", _SIDECARS)
def test_a_SIDECAR_that_holds_only_a_torn_row_starts_again_with_its_header(tmp_path, make, name, last):
    (tmp_path / name).write_text("# hea")
    make(tmp_path).close()
    lines = (tmp_path / name).read_text().splitlines()
    assert lines[0].startswith("# stream=") and lines[-1].startswith(last)


def test_the_RR_sibling_resumes_after_its_last_whole_line(tmp_path):
    hr, rr = tmp_path / "s_HR.txt", tmp_path / "s_RR.txt"
    hr.write_text("head\nrow;1\n")
    rr.write_text("head\nrow;1\nrow;2;to")
    writers.StreamWriter(str(hr), "hr").close()
    assert rr.read_text() == "head\nrow;1\n"
    # a fresh HR file starts a fresh sibling, whatever an older sibling holds
    hr.unlink()
    writers.StreamWriter(str(hr), "hr").close()
    assert rr.read_text() == writers.StreamWriter.HEADERS["rr"] + "\n"


@pytest.mark.parametrize("prior, mode", [(None, "w"), (b"", "w"), (b"torn", "w"), (b"head\nrow\n", "a")])
def test_the_OXY_FRAME_log_opens_for_the_rule_and_registers_itself(tmp_path, monkeypatch, prior, mode):
    """The buffer bounds what a kill can lose, and `\\n` keeps the rows of a resumed file in one form. The
    exit deadline reads the registry to name each file that is still open, so the name must be there."""
    p = tmp_path / "s_OXYFRAME.csv"
    if prior is not None:
        p.write_bytes(prior)
    calls = []

    def spy(*a, **k):
        calls.append((a, k))
        return builtins.open(*a, **k)

    monkeypatch.setattr(writers, "open", spy, raising=False)
    w = writers.OxyFrameLogWriter(str(p), fsync=False)
    try:
        assert calls == [((str(p), mode), {"buffering": 65536, "newline": "\n"})]
        assert writers._OPEN_WRITERS[id(w)] == str(p)
        assert w._health.path == str(p)
    finally:
        w.close()
    assert id(w) not in writers._OPEN_WRITERS


def test_a_NEGATIVE_device_stamp_is_still_the_anchor_of_a_resumed_ECG_file(tmp_path):
    p = tmp_path / "s_ECG.txt"
    p.write_text("# timebase=x;5\n" + writers.StreamWriter.HEADERS["ecg"] + "\n2026-10-04T21:30:00.000;-7;0.0;1\n")
    w = writers.StreamWriter(str(p), "ecg")
    w.close()
    assert w._first_ns == -7


# ── the night's small evidence logs: each append comes after the cut ────────────────────────────────
WHEN = dt.datetime(2026, 12, 22, 23, 5, 0)


def _worn(root):
    return writers.append_worn_decision(root, WHEN, "O2R-01", "AA:BB:CC:DD:EE:01", True, "contact", "poll")


def _clocksync(root):
    return writers.append_clock_sync_event(root, WHEN, "H10-01", "AA:BB:CC:DD:EE:01", "synced")


def _starts(root):
    return writers.append_daemon_start(root, WHEN, pid=7, git="abc1234", dirty=False, adapter="hci0")


def _pmdneg(root):
    return writers.append_pmd_negotiation(
        root,
        WHEN,
        "H10-01",
        "AA:BB:CC:DD:EE:01",
        "ecg",
        requested=130,
        offered=[130],
        chosen=130,
        ack="ok",
        how="menu",
    )


@pytest.mark.parametrize(
    ("append", "name"),
    [
        (_worn, writers.WORN_NAME),
        (_clocksync, writers.CLOCKSYNC_NAME),
        (_starts, writers.STARTS_NAME),
        (_pmdneg, writers.PMDNEG_NAME),
    ],
)
def test_an_evidence_row_after_a_TORN_row_stands_on_its_own_line(tmp_path, append, name):
    """Two rows, the second torn by a kill, then a third: the tear costs one row and never two."""
    root = str(tmp_path)
    assert append(root)
    path = os.path.join(writers.night_dir(root, WHEN), name)
    whole = open(path, "rb").read()
    header, row = whole.splitlines(keepends=True)
    assert append(root)
    with open(path, "rb+") as fh:
        fh.truncate(len(whole) + len(row) // 2)
    assert append(root)
    assert open(path, "rb").read() == header + row + row


@pytest.mark.parametrize("append", [_worn, _clocksync, _starts, _pmdneg])
def test_an_evidence_log_with_a_torn_HEADER_only_gets_its_header_again(tmp_path, append):
    root = str(tmp_path)
    assert append(root)
    (path,) = [os.path.join(d, f) for d, _s, fs in os.walk(root) for f in fs]
    whole = open(path, "rb").read()
    with open(path, "rb+") as fh:
        fh.truncate(9)
    assert append(root)
    assert open(path, "rb").read() == whole


def test_the_ring_lifecycle_log_cuts_a_torn_row_before_it_resumes(tmp_path):
    path = tmp_path / "OXYLIFE.csv"
    kept = b"# device=O2R-01\nhost_wall;state\n1;live\n"
    path.write_bytes(kept + b"2;interr")
    w = writers.OxyLifeLogWriter(str(path), device="O2R-01")
    assert w.resumed is True
    w.close()
    assert path.read_bytes() == kept


def test_the_ring_lifecycle_log_with_no_whole_line_starts_again(tmp_path):
    path = tmp_path / "OXYLIFE.csv"
    path.write_bytes(b"# device=O2R")
    w = writers.OxyLifeLogWriter(str(path), device="O2R-01")
    assert w.resumed is False
    w.close()
    assert path.read_bytes().startswith(b"# device=O2R-01\nhost_wall;")
