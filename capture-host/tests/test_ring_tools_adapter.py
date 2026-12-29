# tepna-capture — tests/test_ring_tools_adapter.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Each tool that opens a link to the ring can name the radio. The ring is bonded to ONE radio of the box, and
a probe over the BlueZ default radio finds no bond there when that default is another radio."""

import asyncio
import datetime as dt
import inspect
import json
import os
import runpy
import sys

import bleak
import pytest

import link_guard
import oxyii
import probe_oxyii_ppg
import probe_rtc_read
import ring_config

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RING = "AA:BB:CC:DD:EE:01"
TOOLS = [
    ("ring_config.py", ["--get"]),
    ("ring_config.py", ["--set", "brightness", "1"]),
    ("probe_rtc_read.py", []),
    ("probe_rtc_read.py", ["--clock"]),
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


# ── the whole conversation of a tool with the ring ───────────────────────────────────────────────────
# `runpy` above proves the command line. The tests below call the functions of the module itself. They compare
# every step on the link and every printed line, so a step that changes or goes away is seen.
RADIOS = pytest.mark.parametrize("adapter, bluez", [("hci3", {"adapter": "hci3"}), (None, {})])
NOTIFY = ("notify", oxyii.OXYII_NOTIFY)


def _write(frame):
    return ("write", oxyii.OXYII_WRITE, frame, {"response": False})


class _Link:
    """Records each step on the link. `answers` maps an opcode to the replies it gives, one for each request;
    None is a request that gets no reply."""

    address = RING

    def __init__(self, answers, **attrs):
        vars(self).update(attrs)
        self.answers = {op: list(replies) for op, replies in answers.items()}
        self.steps = []
        self.notify = None

    def __call__(self, device, **kw):
        self.steps.append(("open", device, kw))
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        self.steps.append(("close",))
        return False

    async def start_notify(self, char, callback):
        self.steps.append(("notify", char))
        self.notify = callback

    async def write_gatt_char(self, char, frame, **kw):
        self.steps.append(("write", char, frame, kw))
        replies = self.answers.get(frame[1])
        reply = replies.pop(0) if replies else None
        if reply is not None:
            done = self.notify(0, oxyii.encode(frame[1], reply, frame[4]))
            if inspect.isawaitable(done):
                await done


def _talk(monkeypatch, module, link):
    """Put `link` in place of the radio, record each wait, and let a request without a reply end at once."""

    async def sleep(seconds):
        link.steps.append(("sleep", seconds))

    async def wait_for(coro, _limit):
        task = asyncio.ensure_future(coro)
        done, _ = await asyncio.wait([task], timeout=0.05)
        if not done:
            task.cancel()
            raise asyncio.TimeoutError
        return task.result()

    monkeypatch.setattr(module, "BleakClient", link)
    monkeypatch.setattr(module.asyncio, "sleep", sleep)
    monkeypatch.setattr(module.asyncio, "wait_for", wait_for)


def _ask(op, seq):
    return _write(oxyii.encode(op, b"", seq))


AUTH = _write(oxyii.encode(oxyii.OP_AUTH))


@RADIOS
def test_the_clock_read_is_one_request_and_prints_the_offset(monkeypatch, capsys, adapter, bluez):
    rtc = bytearray(60)
    rtc[24:31] = bytes([2026 & 0xFF, 2026 >> 8, 8, 9, 7, 6, 5])
    link = _Link({oxyii.OP_GET_INFO: [bytes(rtc)]})
    _talk(monkeypatch, probe_rtc_read, link)

    class Clock(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return dt.datetime(2026, 8, 9, 7, 6, 1, 900000)

    monkeypatch.setattr(dt, "datetime", Clock)
    offset, hosts = probe_rtc_read.clock_offset_s, []

    def spy(ring, host):
        hosts.append(host.isoformat())
        return offset(ring, host)

    monkeypatch.setattr(probe_rtc_read, "clock_offset_s", spy)
    assert asyncio.run(probe_rtc_read.read_clock(RING, adapter)) == 0
    assert link.steps == [
        ("open", RING, {"timeout": 25.0, "bluez": bluez}),
        NOTIFY,
        AUTH,
        ("sleep", 0.5),
        _ask(oxyii.OP_GET_INFO, 1),
        ("close",),
    ]
    assert hosts == ["2026-08-09T07:06:01"], "whole seconds, as the ring counts them"
    assert capsys.readouterr().out.splitlines() == [
        "  ring RTC : 2026-08-09 07:06:05",
        "  host now : 2026-08-09 07:06:01  (local civil, NTP-disciplined)",
        "  offset   : ring is +4 s vs host  (±1 s read quantum)",
    ]


SAME = "BYTE-IDENTICAL across 10.0s — no clock in this reply"


@RADIOS
@pytest.mark.parametrize(
    "answers, outcomes, lines",
    [
        (
            {
                oxyii.OP_GET_INFO: [None, b"\x01"],
                oxyii.OP_GET_CONFIG: [b"\x01\x02"] * 2,
                oxyii.OP_GET_BATTERY: [b"\x05", b"\x06"],
            },
            ["unreadable", "identical", "changed"],
            [
                "  GET_INFO: NO REPLY",
                "  GET_CONFIG: 2 bytes",
                "  GET_BATTERY: 1 bytes",
                "  GET_INFO: unreadable on one side — inconclusive",
                f"  GET_CONFIG: {SAME}",
                "  GET_BATTERY: 1 change(s) across 10.0s",
                "    byte[ 0]  05 -> 06  (Δ=+1)",
            ],
        ),
        (
            {op: [b"\x07"] * 2 for op in probe_rtc_read.READS.values()},
            ["identical"] * 3,
            [
                "  GET_INFO: 1 bytes",
                "  GET_CONFIG: 1 bytes",
                "  GET_BATTERY: 1 bytes",
                f"  GET_INFO: {SAME}",
                f"  GET_CONFIG: {SAME}",
                f"  GET_BATTERY: {SAME}",
                "",
                "  VERDICT: no read opcode carries the RTC — pull-time does not exist on this surface.",
            ],
        ),
    ],
)
def test_the_clock_search_asks_each_opcode_two_times(monkeypatch, capsys, adapter, bluez, answers, outcomes, lines):
    link = _Link(answers)
    _talk(monkeypatch, probe_rtc_read, link)
    times = iter([1000.0, 1010.0])
    monkeypatch.setattr(probe_rtc_read, "monotonic", lambda: next(times))
    assert asyncio.run(probe_rtc_read.main(RING, 9.5, adapter)) == 0
    reads = list(probe_rtc_read.READS.values())
    assert link.steps == [
        ("open", RING, {"timeout": 25.0, "bluez": bluez}),
        NOTIFY,
        AUTH,
        ("sleep", 0.5),
        *[_ask(op, 1) for op in reads],
        ("sleep", 9.5),
        *[_ask(op, 2) for op in reads],
        ("close",),
    ]
    *prose, last = capsys.readouterr().out.splitlines()
    assert prose == lines
    named = dict(zip(probe_rtc_read.READS, outcomes, strict=True))
    want, got = probe_rtc_read.verdict_object(named, 10.0), json.loads(last)
    for obj in (want, got):
        obj.pop("at", None)
    assert got == want


@RADIOS
def test_the_settings_read_is_one_request_and_prints_the_reply(monkeypatch, capsys, adapter, bluez):
    raw = bytes(range(1, 41))
    link = _Link({oxyii.OP_GET_CONFIG: [raw]})
    _talk(monkeypatch, ring_config, link)
    assert asyncio.run(ring_config.run_get(RING, adapter)) == 0
    assert link.steps == [
        ("open", RING, {"timeout": 25.0, "bluez": bluez}),
        NOTIFY,
        AUTH,
        ("sleep", 0.5),
        _write(oxyii.config_frame(1)),
        ("close",),
    ]
    assert capsys.readouterr().out.splitlines()[-1] == f"  raw: {raw.hex()}"


@RADIOS
def test_the_settings_write_opens_the_link_over_the_radio_it_was_given(monkeypatch, adapter, bluez):
    link = _Link({})
    _talk(monkeypatch, ring_config, link)
    assert asyncio.run(ring_config.run_set(RING, "brightness", 1, adapter)) == 1
    assert link.steps[0] == ("open", RING, {"timeout": 25.0, "bluez": bluez})


def _wave(monkeypatch, link, bluez, device):
    """The scan of the wave probe gives `device`; the login frame is the same on each run."""
    _talk(monkeypatch, probe_oxyii_ppg, link)

    class Scanner:
        @staticmethod
        async def find_device_by_filter(_filter, **kw):
            assert kw == {"timeout": 25, "bluez": bluez}
            return device

    monkeypatch.setattr(probe_oxyii_ppg, "BleakScanner", Scanner)
    monkeypatch.setattr(oxyii, "auth_frame", lambda: oxyii.encode(oxyii.OP_AUTH, b"login"))


def _live(size):
    """A live reply of `size` bytes; the last byte names the size."""
    p = bytearray(size)
    if size >= 24:
        p[6], p[8] = 96, 55
    p[-1] = size
    return bytes(p)


def _frame_line(i, size, body, values):
    return f"  frame {i:2d}: payload_len={size:4d}  body={body:4d}  {values}"


@RADIOS
def test_the_wave_probe_prints_each_frame_and_the_sizes(monkeypatch, capsys, adapter, bluez):
    sizes = [150, 10, 34, 30, 33]
    link = _Link({oxyii.OP_LIVE: [_live(n) for n in sizes]}, mtu_size=247)
    _wave(monkeypatch, link, bluez, link)
    asyncio.run(probe_oxyii_ppg.main(RING, 6, adapter))
    live = _write(oxyii.live_frame())
    assert link.steps == [
        ("open", link, {"timeout": 25, "bluez": bluez}),
        NOTIFY,
        _write(oxyii.encode(oxyii.OP_AUTH, b"login")),
        ("sleep", 0.6),
        _write(oxyii.setup_frame()),
        ("sleep", 0.6),
        *[live, ("sleep", 1.0)] * 6,
        ("close",),
    ]
    seen, none = "spo2=96 hr=55 contact=0", "spo2=None hr=None contact=None"
    # Sorted, the sizes are 10 30 33 34 150 and the bodies past the 24-byte header 0 6 9 10 126.
    assert capsys.readouterr().out.splitlines() == [
        f"connected {RING}  MTU=247",
        "",
        "captured 5 live 0x04 replies",
        _frame_line(0, 150, 126, seen),
        _frame_line(1, 10, 0, none),
        _frame_line(2, 34, 10, seen),
        _frame_line(3, 30, 6, seen),
        _frame_line(4, 33, 9, seen),
        "",
        "  first 2 frames, full hex:",
        f"    {_live(150).hex()}",
        f"    {_live(10).hex()}",
        "",
        "  payload len: min=10 max=150 median=33",
        "  body (payload-24): min=0 max=126 median=9 bytes/frame",
        "  → body present. If samples are: 1B → ~9 Hz · 2B → ~4 Hz · 3B(24-bit) → ~3 Hz  "
        "(Phase 1 decodes width/endianness against the Verity PPG)",
    ]


@pytest.mark.parametrize("body, kill", [(2, True), (3, False)])
def test_the_wave_probe_stops_the_idea_at_two_body_bytes(monkeypatch, capsys, body, kill):
    link = _Link({oxyii.OP_LIVE: [_live(24 + body)]})
    _wave(monkeypatch, link, {}, link)
    asyncio.run(probe_oxyii_ppg.main(RING, 1))
    assert ("KILL criterion" in capsys.readouterr().out) is kill


def test_the_wave_probe_ends_after_the_count_when_no_frame_came(monkeypatch, capsys):
    link = _Link({})
    _wave(monkeypatch, link, {}, link)
    asyncio.run(probe_oxyii_ppg.main(RING, 1))
    assert capsys.readouterr().out == f"connected {RING}  MTU=?\n\ncaptured 0 live 0x04 replies\n"


def test_the_wave_probe_says_so_when_the_ring_does_not_advertise(monkeypatch, capsys):
    link = _Link({})
    _wave(monkeypatch, link, {}, None)
    asyncio.run(probe_oxyii_ppg.main(RING, 1))
    assert link.steps == []
    assert capsys.readouterr().out == (
        "ring not advertising — wear it (finger in), phone app closed, daemon stopped.\n"
    )
