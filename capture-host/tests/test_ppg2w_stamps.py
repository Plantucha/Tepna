# tepna-capture — tests/test_ppg2w_stamps.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The host stamps of the ring's raw dual-wavelength stream (cmd 0x05). The ring stamps nothing, so
# every record of a reply takes the reply's arrival, and the jump after a run of equal stamps marks
# where one reply ends. A fixed 1 s span stood here until 2026-12-21, and then for one day a span over
# the time since the previous reply; that spread hid the reply ends from PPGDex (work thread of the
# fleet board, entries 18229 and 18267).

from __future__ import annotations

import dataclasses
import types
import datetime as dt
from typing import Any

import capture
import oxyii

T = dt.datetime(2026, 12, 21, 3, 0, 0)
MS = dt.timedelta(milliseconds=1)


def test_every_record_of_a_reply_takes_its_arrival():
    assert capture._ppg2w_stamps(T, 3) == [T, T, T]
    assert capture._ppg2w_stamps(T, 0) == []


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
    base["_auth_payload"] = [None]  # the ring sent no login reply
    base.update(kw)
    return capture._OxyiiLink(**base)


def test_each_reply_is_a_run_of_its_arrival_and_the_runs_stay_monotonic(monkeypatch):
    arrivals = iter([T, T + 500 * MS, T + 1000 * MS, T + 1500 * MS])
    monkeypatch.setattr(capture, "_now", lambda: next(arrivals))
    rows = _Rows()
    cx = _link(ppg2wr=rows, _rt_short={"two-channel": [0, 0]}, _ring_gate=types.SimpleNamespace(recording=True))
    assert capture._oxyii_nonlive_frame(cx, _reply(0, 4)) is True
    assert capture._oxyii_nonlive_frame(cx, _reply(4, 4)) is True
    # An empty reply writes no row and reads no clock.
    assert capture._oxyii_nonlive_frame(cx, _reply(8, 0)) is True
    assert capture._oxyii_nonlive_frame(cx, _reply(8, 4)) is True
    stamps = [p for p, _a in rows.rows]
    assert [a for _p, a in rows.rows] == list(range(12))
    assert stamps == [T] * 4 + [T + 500 * MS] * 4 + [T + 1000 * MS] * 4
    assert stamps == sorted(stamps)
