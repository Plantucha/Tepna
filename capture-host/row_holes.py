# tepna-capture — row_holes.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Where a capture file holds NO ROWS, between its first row and its last (Tern TL-1 step 2, #27555).

A bar on the capture timeline is the span of a file, and a span says nothing about the time inside it: a file
of one hour with no row for 40 minutes painted 40 minutes of `captured`. The stamps of the rows know better.

A SMALL FILE IS READ ROW BY ROW, AND A LARGE ONE BY BISECTION. The rows of one file are in time order, so a block whose two end rows
lie within the cut holds no hole, and nothing inside it needs a read. A night of 130 Hz has millions of rows,
and the monitor asks for this in the daemon's own process. A FILE THAT GROWS IS CONTINUED from the last row of
the read before, so a stream that is still recording costs its new bytes only.

WHAT A BLOCK CAN HIDE. A clock that goes back cancels against a hole of the same length, and also against
the normal time of the rows around it. So a block above `_BLOCK` bytes is split whatever its two stamps say.
A block of a fast stream holds a few seconds, so there only a hole beside the step can hide it. A block of a
stream at 1 Hz holds minutes, and it hid each step of 70 s (Tern H-1, #27693). `_PASS_MAX` takes such a file
out of the bisection. Above that size a stream slower than about 10 rows a second can still hide one.

A clock that goes FORWARD reads as a hole: the host column alone cannot tell the two apart (#27555, NI-2)."""

from __future__ import annotations

import calendar
import os
import threading
from typing import BinaryIO, NamedTuple

import nights_index

#: A step back above this is a clock seam: the stamps on its two sides are not on one axis (owner rule of
#: 2026-09-17, a discontinuity refuses). Rows of two batches can overlap by less.
SEAM_BACK_S = 60.0
#: A block of more bytes than this is split even when its two end stamps lie within the cut.
_BLOCK = 16384
#: A file up to this size is read row by row, at about 0.06 s for 1 MB. A night at 1 Hz is about 1 MB.
_PASS_MAX = 4 << 20
#: How far the first and the last stamped row are looked for, from each end of the file.
_EDGE = 65536
#: One entry per file. A night holds a few hundred files, so the oldest entries belong to older nights.
_MEMO_MAX = 1024


class _Seen(NamedTuple):
    size: int
    mtime_ns: int
    inode: int
    cut: float
    first_t: float
    last_at: int
    last_t: float
    holes: tuple[tuple[float, float], ...]


_memo: dict[str, _Seen] = {}
#: Each request for the timeline runs in its own worker thread.
_memo_lock = threading.Lock()


def _stamp(line: bytes) -> float | None:
    """The floating second of one row. None for a line with no stamp, and for a line with no end: a row that
    is still being written can hold half a stamp."""
    if not line.endswith(b"\n"):
        return None
    got = nights_index.parse_host_stamp(line.decode(errors="replace"))
    return None if got is None else calendar.timegm(got.timetuple()) + got.microsecond / 1e6


def _row_from(fh: BinaryIO, at: int, limit: int) -> tuple[int, float] | None:
    """The first stamped row that starts at byte `at` or later, and before byte `limit`: `(its byte, its second)`.
    `at` is 1 or more: the read starts one byte before it, so a row that starts at `at` itself is seen."""
    fh.seek(at - 1)
    pos = at - 1 + len(fh.readline())
    for line in fh:  # the file bounds the loop, so a wrong position can end it late and never keep it open
        if pos >= limit:
            return None
        t = _stamp(line)
        if t is not None:
            return pos, t
        pos += len(line)
    return None


def _first_row(fh: BinaryIO) -> tuple[int, float] | None:
    fh.seek(0)
    pos = 0
    for line in fh.read(_EDGE).splitlines(keepends=True):
        t = _stamp(line)
        if t is not None:
            return pos, t
        pos += len(line)
    return None


def _last_row(fh: BinaryIO, size: int) -> tuple[int, float] | None:
    start = max(0, size - _EDGE)
    fh.seek(start)
    pos = size
    # Read no further than `size`: rows that land during the read belong to the next one. The first line of
    # the tail can be the end of a cut row, and the end of a row holds no stamp.
    for line in reversed(fh.read(size - start).splitlines(keepends=True)):
        pos -= len(line)
        t = _stamp(line)
        if t is not None:
            return pos, t
    return None


def _each_row(
    fh: BinaryIO, first: tuple[int, float], last: tuple[int, float], cut: float
) -> list[tuple[float, float]] | None:
    """What `_between` gives, from a pass over each row. No step back can hide from it."""
    out: list[tuple[float, float]] = []
    fh.seek(first[0])
    at = first[1]
    for line in [*fh.read(last[0] - first[0]).splitlines(keepends=True), fh.readline()]:
        t = _stamp(line)
        if t is None:
            continue
        if t < at - SEAM_BACK_S:
            return None
        if t - at > cut:
            out.append((at, t))
        at = t
    return out


def _between(
    fh: BinaryIO, first: tuple[int, float], last: tuple[int, float], cut: float
) -> list[tuple[float, float]] | None:
    """Each pair of neighbour rows from `first` to `last` that lies more than `cut` apart, in time order.
    None when the clock goes back."""
    out: list[tuple[float, float]] = []
    return out if _split(fh, first, last, last[0], cut, out) else None


def _split(
    fh: BinaryIO, a: tuple[int, float], b: tuple[int, float], limit: int, cut: float, out: list[tuple[float, float]]
) -> bool:
    """Add the holes from row `a` to row `b` to `out`, in time order. False when the clock goes back.

    A row between the two can only start before byte `limit`. Each call halves the bytes from `a` to `limit`,
    so the depth is the number of halvings: about 30 for a file of 1 GB."""
    if b[1] < a[1] - SEAM_BACK_S:
        return False
    if b[1] - a[1] <= cut and b[0] - a[0] <= _BLOCK:
        return True
    mid = (a[0] + limit) // 2
    if mid == a[0]:  # no byte is left where a row between the two can start, so they are neighbours
        if b[1] - a[1] > cut:
            out.append((a[1], b[1]))
        return True
    row = _row_from(fh, mid, limit)
    if row is None:
        return _split(fh, a, b, mid, cut, out)
    return _split(fh, a, row, mid, cut, out) and _split(fh, row, b, limit, cut, out)


def file_holes(path: str) -> tuple[list[tuple[float, float]] | None, str | None]:
    """`(holes, reason)`: each hole is `(start, end)` in seconds AFTER THE FIRST ROW of the file.

    `[]` means that the file was read and holds no hole. None means that nothing was measured, and `reason`
    says why: `unreadable`, `no-row-stamps` or `clock-seam`. The cut is the stream's own
    (`nights_index._cadence_gap`), the one that the Nights page counts its fragments with."""
    try:
        with open(path, "rb") as fh:
            st = os.fstat(fh.fileno())
            was = _memo.get(path)
            if was and (was.size, was.mtime_ns, was.inode) == (st.st_size, st.st_mtime_ns, st.st_ino):
                return [(a - was.first_t, b - was.first_t) for a, b in was.holes], None
            # Read again for a file that grew: the first rows of a slow stream are too few to state a cadence.
            cut = nights_index._cadence_gap(path)
            first, last = _first_row(fh), _last_row(fh, st.st_size)
            if first is None or last is None:
                return None, "no-row-stamps"
            origin = first
            known: tuple[tuple[float, float], ...] = ()
            if was and was.inode == st.st_ino and was.cut == cut:
                fh.seek(was.last_at)
                if was.first_t == first[1] and _stamp(fh.readline()) == was.last_t:
                    origin, known = (was.last_at, was.last_t), was.holes
            new = (_each_row if st.st_size <= _PASS_MAX else _between)(fh, origin, last, cut)
    except OSError:
        return None, "unreadable"
    if new is None:
        return None, "clock-seam"
    holes = (*known, *new)
    with _memo_lock:
        _memo.pop(path, None)
        while len(_memo) >= _MEMO_MAX:
            del _memo[next(iter(_memo))]
        _memo[path] = _Seen(st.st_size, st.st_mtime_ns, st.st_ino, cut, first[1], last[0], last[1], holes)
    return [(a - first[1], b - first[1]) for a, b in holes], None
