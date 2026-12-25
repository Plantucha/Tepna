# tepna-capture — tests/test_ring_tools_adapter.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Each tool that opens a link to the ring can name the radio. The ring is bonded to ONE radio of the box, and
a probe over the BlueZ default radio finds no bond there when that default is another radio."""

import os
import runpy
import sys

import bleak
import pytest

import link_guard

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RING = "AA:BB:CC:DD:EE:01"
TOOLS = [
    ("ring_config.py", ["--get"]),
    ("ring_config.py", ["--set", "brightness", "1"]),
    ("probe_rtc_read.py", []),
    ("probe_rtc_read.py", ["--clock"]),
    ("probe_buzz_fiducial.py", []),
]


class _Opened(Exception):
    """The link was opened; the tool has nothing more to show here."""


def _run_tool(monkeypatch, name, argv):
    monkeypatch.setattr(link_guard, "require_free_link", lambda *a, **k: None)
    monkeypatch.setattr(sys, "argv", [name, "--address", RING, *argv])
    runpy.run_path(os.path.join(HERE, name), run_name="__main__")


@pytest.mark.parametrize("name, argv", TOOLS)
@pytest.mark.parametrize("option, bluez", [(["--adapter", "hci3"], {"adapter": "hci3"}), ([], {})])
def test_a_ring_tool_opens_the_link_over_the_radio_it_was_given(monkeypatch, name, argv, option, bluez):
    opened = []

    def client(address, **kw):
        opened.append((address, kw))
        raise _Opened

    monkeypatch.setattr(bleak, "BleakClient", client)
    with pytest.raises(_Opened):
        _run_tool(monkeypatch, name, [*argv, *option])
    assert opened == [(RING, {"timeout": 25.0, "bluez": bluez})]


@pytest.mark.parametrize("option, bluez", [(["--adapter", "hci3"], {"adapter": "hci3"}), ([], {})])
def test_the_live_frame_probe_SCANS_and_connects_over_the_radio_it_was_given(monkeypatch, option, bluez):
    seen = []

    class Scanner:
        @staticmethod
        async def find_device_by_filter(_filter, **kw):
            seen.append(("scan", kw))
            return RING

    def client(dev, **kw):
        seen.append((dev, kw))
        raise _Opened

    monkeypatch.setattr(bleak, "BleakScanner", Scanner)
    monkeypatch.setattr(bleak, "BleakClient", client)
    with pytest.raises(_Opened):
        _run_tool(monkeypatch, "probe_oxyii_ppg.py", option)
    assert seen == [("scan", {"timeout": 25, "bluez": bluez}), (RING, {"timeout": 25, "bluez": bluez})]
