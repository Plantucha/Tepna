# tepna-capture — tests/test_writers_torn_tail.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`writers._cut_torn_tail`: a resume cuts a torn last row and reads one block at a time.

Residue row 2026-12-22-capture-writers-resume-reads-the-whole-torn-file. The two resume sites
(`StreamWriter`, `PmdArrivalLogWriter`) read the whole stream file to find its last newline. Each input
here is made up; no test reads a captured file."""

from __future__ import annotations

import io
import itertools
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import writers  # noqa: E402


def _whole_file_cut(data: bytes) -> bytes:
    """The earlier rule, on the whole content: keep up to the last newline, or nothing."""
    return data if data.endswith(b"\n") else data[: data.rfind(b"\n") + 1]


def _cut(data: bytes) -> bytes:
    fh = io.BytesIO(data)
    writers._cut_torn_tail(fh)
    return fh.getvalue()


@pytest.mark.parametrize("block", [1, 2, 3, 4, 64])
def test_each_content_of_up_to_nine_bytes_is_cut_as_the_whole_file_read_cut_it(monkeypatch, block):
    """Each string of 1 to 9 bytes over two letters and the newline: 29523 contents for each block size.
    A block of 1 to 4 bytes puts the last newline in the last block, at a block edge and some blocks back."""
    monkeypatch.setattr(writers, "_TORN_BLOCK", block)
    n = 0
    for size in range(1, 10):
        for t in itertools.product(b"ab\n", repeat=size):
            data = bytes(t)
            assert _cut(data) == _whole_file_cut(data), (block, data)
            n += 1
    assert n == 29523


def test_named_shapes_at_a_block_of_four(monkeypatch):
    monkeypatch.setattr(writers, "_TORN_BLOCK", 4)
    assert _cut(b"ab\nxyz") == b"ab\n"
    assert _cut(b"ab\n" + b"x" * 13) == b"ab\n", "the newline is four blocks back"
    assert _cut(b"abc\nwxyz") == b"abc\n", "the newline is the last byte of the block before"
    assert _cut(b"abcd\nxyz") == b"abcd\n", "the newline is the first byte of the last block"
    assert _cut(b"\n" + b"x" * 9) == b"\n", "a newline at byte zero is a complete line"
    assert _cut(b"x" * 10) == b"", "no newline: no complete line"
    assert _cut(b"row\n") == b"row\n", "a clean tail stays as it is"


class _Spy(io.BytesIO):
    def __init__(self, data):
        super().__init__(data)
        self.sizes = []

    def read(self, n=-1):
        got = super().read(n)
        self.sizes.append((n, len(got)))
        return got


def test_no_read_is_longer_than_one_block_and_the_head_of_the_file_is_never_read():
    """The row: 40 blocks of complete rows, then a torn row of two and a half blocks. The reader takes
    the last byte and then three blocks. The earlier form read each of the 2 785 280 bytes."""
    blk = writers._TORN_BLOCK
    assert blk == 1 << 16
    head = (b"r" * 63 + b"\n") * (40 * blk // 64)
    fh = _Spy(head + b"t" * (blk * 5 // 2))
    writers._cut_torn_tail(fh)
    assert fh.getvalue() == head
    assert max(got for _n, got in fh.sizes) == blk, fh.sizes
    assert sum(got for _n, got in fh.sizes) == 1 + 3 * blk


def test_a_clean_tail_costs_one_byte_of_reading():
    fh = _Spy(b"row\n" * 1000)
    writers._cut_torn_tail(fh)
    assert sum(got for _n, got in fh.sizes) == 1 and fh.getvalue() == b"row\n" * 1000
