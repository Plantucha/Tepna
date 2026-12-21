# tepna-capture — tests/test_ppg2w_stamps.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The host stamps of the ring's raw dual-wavelength stream (cmd 0x05). Each reply drains the ring's
# buffer, so its records span the time since the previous reply. A fixed 1 s span stood here until
# 2026-12-21: the host polls about every 0.5 s, so each reply started about 0.5 s before the previous
# one ended, and the file was not monotonic (work thread of the fleet board, entry 18229).

from __future__ import annotations

import dataclasses
import types
import datetime as dt
from typing import Any

import capture
import oxyii

T = dt.datetime(2026, 12, 21, 3, 0, 0)
MS = dt.timedelta(milliseconds=1)


def test_the_first_reply_of_a_link_puts_every_record_at_arrival():
    assert capture._ppg2w_stamps(T, None, 3) == [T, T, T]


def test_a_reply_spans_the_time_since_the_previous_one():
    got = capture._ppg2w_stamps(T + 500 * MS, T, 100)
    assert len(got) == 100
    assert got[-1] == T + 500 * MS  # the last record at arrival
    assert got[0] == T + 5 * MS  # one step after the previous reply, never on it
    assert all(b - a == 5 * MS for a, b in zip(got, got[1:], strict=False))


def test_a_wall_clock_that_stepped_back_gives_a_span_of_zero():
    assert capture._ppg2w_stamps(T, T + 200 * MS, 2) == [T, T]


class _Rows:
    def __init__(self) -> None:
        self.rows: list[tuple[dt.datetime, int]] = []

    def write_ppg2w(self, phone: dt.datetime, sensor_ns: int | None, a: int, b: int, mo: int) -> None:
        assert sensor_ns is None
        self.rows.append((phone, a))


def _reply(first: int, n: int) -> Any:
    body = b"".join((first + i).to_bytes(4, "little") + bytes(4) + bytes([0]) for i in range(n))
    return (oxyii.OP_RT_PPG, n.to_bytes(2, "little") + body + b"\xff\xff")


def _link(**kw: Any) -> capture._OxyiiLink:
    base: dict[str, Any] = {f.name: None for f in dataclasses.fields(capture._OxyiiLink)}
    base.update(kw)
    return capture._OxyiiLink(**base)


def test_consecutive_replies_give_monotonic_stamps(monkeypatch):
    arrivals = iter([T, T + 500 * MS, T + 1000 * MS, T + 1500 * MS])
    monkeypatch.setattr(capture, "_now", lambda: next(arrivals))
    rows = _Rows()
    cx = _link(ppg2wr=rows, _ppg2w_prev=[None], _ring_gate=types.SimpleNamespace(recording=True))
    assert capture._oxyii_nonlive_frame(cx, _reply(0, 4)) is True
    assert capture._oxyii_nonlive_frame(cx, _reply(4, 4)) is True
    # An empty reply drained the buffer too, so the next span starts at its arrival.
    assert capture._oxyii_nonlive_frame(cx, _reply(8, 0)) is True
    assert capture._oxyii_nonlive_frame(cx, _reply(8, 4)) is True
    stamps = [p for p, _a in rows.rows]
    assert [a for _p, a in rows.rows] == list(range(12))
    assert stamps[:4] == [T] * 4, "the first reply has no measured span"
    assert stamps[4:8] == [T + 125 * MS, T + 250 * MS, T + 375 * MS, T + 500 * MS]
    assert stamps[8:] == [T + 1125 * MS, T + 1250 * MS, T + 1375 * MS, T + 1500 * MS]
    assert stamps == sorted(stamps)
    assert cx._ppg2w_prev == [T + 1500 * MS]
