# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""A stream that the fixed START command started runs at the rate and the range of that command.

The daemon sends a negotiated START first. When the device refuses it, the fixed command goes out, and
that command names its own rate and range. The menu of the device can list others."""

import asyncio
import csv
import glob
import os
import struct

import pytest

import capture
import polar_pmd as pmd
import test_capture_runners as T

_FRAME = T._pmd_frame(pmd.GYRO, 1_000_000_000, 0x00, struct.pack("<hhh", 16384, -16384, 8192))
_MENU = {0x00: [104], 0x01: [16], 0x02: [250]}


def test_the_settings_of_each_fixed_command_are_its_own():
    assert pmd.fixed_settings(pmd.GYRO) == {0x00: [52], 0x01: [16], 0x02: [2000], 0x04: [3]}
    assert pmd.fixed_settings(pmd.MAG) == {0x00: [50], 0x01: [16], 0x04: [3]}
    assert pmd.fixed_settings(pmd.PPI) == {}
    for meas in pmd.START:
        assert pmd.fixed_settings(meas).get(0x00, [0]) == [pmd.SAMPLE_HZ[meas]]


def test_the_range_of_the_fixed_command_wins_over_the_menu():
    asked = pmd.fixed_settings(pmd.GYRO)
    assert pmd.axis_scale_source(pmd.GYRO, _MENU, asked) == (
        2000 / 32768,
        "asked by the fixed START command: range=2000 dps, resolution=16 bits",
    )
    assert pmd.axis_scale_source(pmd.GYRO, None, asked)[0] == 2000 / 32768
    assert pmd.axis_scale_source(pmd.GYRO, _MENU)[0] == 250 / 32768, "a negotiated start keeps the menu"


def test_a_fixed_command_with_no_range_leaves_the_range_to_the_menu():
    """The fixed MAG command names no range, so the reading of the menu is still the best one."""
    asked = pmd.fixed_settings(pmd.MAG)
    assert pmd.axis_scale_source(pmd.MAG, {0x01: [14], 0x02: [16]}, asked) == (
        16 / 32768,
        "device-reported: range=16 gauss, resolution=16 bits",
    )


class _Refuses(T.FlexPolarClient):
    """Offers 104 Hz and 250 dps. `refused` is the number of START commands that it refuses first. The
    frame comes at the first look at the link after the accepted START. A frame before that would take
    the default range in each case, and both cases would then read 2000 dps."""

    refused = 1
    starts = 0
    sent = False

    async def write_gatt_char(self, uuid, cmd, response=False):
        ctrl = self.cbs.get(pmd.PMD_CONTROL)
        if uuid == pmd.PMD_CONTROL and ctrl and len(cmd) > 1 and cmd[0] == 0x01:
            self.writes.append(bytes(cmd))
            body = b"".join(bytes([sid, 1]) + struct.pack("<H", vals[0]) for sid, vals in _MENU.items())
            ctrl(0, bytes([0xF0, 0x01, cmd[1], 0x00, 0x00]) + body)
            return
        if uuid == pmd.PMD_CONTROL and len(cmd) > 1 and cmd[0] == 0x02:
            self.starts += 1
            self.start_status = 0x05 if self.starts <= self.refused else 0x00
        await super().write_gatt_char(uuid, cmd, response)

    @property
    def is_connected(self):
        if self.starts > self.refused and not self.sent and pmd.PMD_DATA in self.cbs:
            self.sent = True
            self.cbs[pmd.PMD_DATA](0, _FRAME)
        return self._connected


@pytest.mark.sets_capture_events
@pytest.mark.parametrize("refused, range_dps, hz, how", [(1, 2000, 52, "fixed"), (0, 250, 104, "negotiated")])
def test_the_runner_writes_the_gyro_in_the_units_of_the_command_that_started_it(
    tmp_path, monkeypatch, refused, range_dps, hz, how
):
    T._polar_common(monkeypatch)
    c = _Refuses(data_frames=[])
    c.refused = refused
    T._inject_connect(monkeypatch, c)
    T._stop_after(monkeypatch, 1)
    asyncio.run(capture.run_polar(T._pdev(streams=["gyro"], rates={"gyro": 104}), str(tmp_path)))

    (path,) = [p for p in glob.glob(str(tmp_path / "**" / "*_GYRO.txt"), recursive=True) if os.path.getsize(p)]
    row = open(path, encoding="utf-8").read().splitlines()[1].split(";")
    assert [float(v) for v in row[2:]] == [range_dps / 2, -range_dps / 2, range_dps / 4]
    (log,) = glob.glob(str(tmp_path / "**" / "*PMDNEG*"), recursive=True)
    last = list(csv.reader(open(log, encoding="utf-8"), delimiter=";"))[-1]
    assert str(hz) in last and how in last, last
