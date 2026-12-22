# tepna-capture — tests/test_torn_tail.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE RESUME RULE, IN ONE PLACE. Six writers append to a file an earlier process left behind. The rule
# is one function, so its byte positions are pinned here, and the writers' own suites pin that they call it.

import builtins

import pytest

import torn_tail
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


def test_a_HEALTHY_tail_is_never_truncated(tmp_path, monkeypatch):
    """A captured byte is immutable: a file that needs no cut gets no write call."""
    p = tmp_path / "ok.txt"
    p.write_bytes(b"a\nb\n")
    assert _counted(monkeypatch, p) == [("read", 4)]
