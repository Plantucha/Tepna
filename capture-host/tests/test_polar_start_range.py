# tepna-capture — tests/test_polar_start_range.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Two facts about a Polar START (row
# `2026-12-27-the-polar-start-takes-the-first-range-and-a-reply-matches-by-command-only`): the night says
# which range the START took and which ranges were there, and a reply for one stream never answers for
# another one. All input is made up; no sensor was read.

from __future__ import annotations

import asyncio
import logging
import struct

import pytest

import capture
import polar_pmd as pmd
import test_capture_runners as T


@pytest.mark.parametrize(
    ("cmd", "reply", "want"),
    [
        (b"\x01\x02", b"\xf0\x01\x02\x00\x00", True),
        (b"\x01\x02", b"\xf0\x01\x05\x00\x00", False),  # same command, another stream
        (b"\x01\x02", b"\xf0\x03\x02\x00\x00", False),  # same stream, another command
        (b"\x01\x02", b"\x01\x01\x02\x00\x00", False),  # a push of the device, not a reply
        (b"\x02\x09", b"\xf0\x02\x09\x00\x00", True),  # measured on a Verity Sense, 2026-08-02
        (b"\x02\x82", b"\xf0\x02\x02\x00\x00", True),  # the top two bits are flags, not the type
        (b"\x02\x02", b"\xf0\x02\xc2\x00\x00", True),
        (b"\x02\x22", b"\xf0\x02\x02\x00\x00", False),  # bit 5 is part of the type
        (b"\x01\x02", b"\xf0\x01", False),  # a reply cut before its type byte names no stream
        (b"\x06", b"\xf0\x06\x09\x00\x00\x01", True),  # a status question has no type to compare
        (b"\x06", b"\xf0\x05\x09\x00\x00\x01", False),
        (b"\x01\x02", b"", False),
    ],
)
def test_a_reply_answers_only_its_own_command_and_its_own_stream(cmd, reply, want):
    assert pmd.answers(cmd, reply) is want


def test_the_range_is_read_from_the_START_command_itself():
    menu = {0x00: [52], 0x01: [16], 0x02: [4, 2, 8], 0x04: [3]}
    assert pmd.start_range(pmd.build_start(pmd.ACC, menu)) == 4
    assert pmd.start_range(pmd.START[pmd.GYRO]) == 2000
    assert pmd.start_range(pmd.START[pmd.ECG]) is None, "a command with no range names none"
    assert pmd.start_range(b"\x02\x02\x02\x00") is None, "a range block with no value names none"
    assert pmd.start_range(None) is None, "a stream type with no fixed command has no range"


class _Menu(T.FlexPolarClient):
    """Offers one rate and `ranges`. `late` answers each settings question of that stream with the type
    byte of another stream, as a reply that comes one question late does."""

    ranges: tuple[int, ...] = (2, 4, 8)
    more = 0
    late = None

    async def write_gatt_char(self, uuid, cmd, response=False):
        ctrl = self.cbs.get(pmd.PMD_CONTROL)
        if uuid == pmd.PMD_CONTROL and ctrl and len(cmd) > 1 and cmd[0] == 0x01:
            self.writes.append(bytes(cmd))
            body = bytes([0x00, 1]) + struct.pack("<H", 52)
            if self.ranges:
                body += bytes([0x02, len(self.ranges)]) + b"".join(struct.pack("<H", r) for r in self.ranges)
            meas = pmd.MAG if cmd[1] == self.late else cmd[1]
            ctrl(0, bytes([0xF0, 0x01, meas, 0x00, self.more]) + body)
            return
        await super().write_gatt_char(uuid, cmd, response)


def _session(tmp_path, monkeypatch, caplog, **kw):
    T._polar_common(monkeypatch)
    c = _Menu(data_frames=[], start_status=0x00)
    for k, v in kw.items():
        setattr(c, k, v)
    T._inject_connect(monkeypatch, c)
    T._stop_after(monkeypatch, 1)
    with caplog.at_level(logging.DEBUG):
        asyncio.run(capture.run_polar(T._pdev(streams=["acc"]), str(tmp_path)))
    (neg,) = (tmp_path / "captures").rglob("PMDNEG.csv")
    (row,) = [ln.split(";") for ln in neg.read_text().splitlines()[1:]]
    return c, row, [m for m in caplog.messages if "START asked for range" in m]


@pytest.mark.sets_capture_events
def test_the_night_names_the_range_it_took_and_the_wider_ones(tmp_path, monkeypatch, caplog):
    _c, row, said = _session(tmp_path, monkeypatch, caplog, ranges=(4, 2, 8, 16))
    assert row[12:] == ["4,2,8,16", "4"]
    assert said == [
        "H10 acc: START asked for range 4, and the device also offers [8, 16]. A movement beyond the range is cut."
    ]


@pytest.mark.sets_capture_events
@pytest.mark.parametrize(("ranges", "cells"), [((8, 2), ["8,2", "8"]), ((), ["", ""])])
def test_no_line_when_no_wider_range_was_there(tmp_path, monkeypatch, caplog, ranges, cells):
    _c, row, said = _session(tmp_path, monkeypatch, caplog, ranges=ranges)
    assert row[12:] == cells
    assert said == []


@pytest.mark.sets_capture_events
def test_a_part_of_a_menu_is_not_written_as_the_menu(tmp_path, monkeypatch, caplog):
    """With the `more` flag set, the list that arrived is not the whole offer, as for the rates."""
    _c, row, said = _session(tmp_path, monkeypatch, caplog, more=1)
    assert row[12:] == ["", "2"]
    assert said == []


@pytest.mark.sets_capture_events
def test_a_late_menu_of_another_stream_is_not_read_as_the_menu_of_this_one(tmp_path, monkeypatch, caplog):
    c, row, _said = _session(tmp_path, monkeypatch, caplog, late=pmd.ACC)
    assert pmd.START[pmd.ACC] in c.writes, "START takes the fixed table, as for a menu that did not arrive"
    assert row[5] == "" and row[12:] == ["", "8"], "no menu is on record, and the fixed command asks for 8"
    assert any("answers a different command (want 0102, got f00106)" in m for m in caplog.messages)
