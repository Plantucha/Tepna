# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The link poller asks the radio of each device, keeps its log in a pause, and says why a read failed.

Wren's findings W1, W3 and W4 (board #25698) with the conditions of Tern (#25706). Each input is made up."""

import asyncio
import datetime as _dt
import logging
import sys

import capture
import link_rssi
import pytest

RADIO_A, RADIO_B = "AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02"
START = _dt.datetime(2026, 1, 5, 23, 58, 0)


class Rig:
    """Drives `rssi_poller` for `steps` polls. `at[n]` runs just before poll n, which starts at 1."""

    def __init__(self, tmp_path, monkeypatch):
        self.root, self.mp = tmp_path, monkeypatch
        self.at, self.reads, self.resolved, self.poll = {}, [], [], 0
        self.answer = lambda adapter, addr: link_rssi.Reading(-60, None)
        monkeypatch.setattr(capture, "ADAPTER", RADIO_A)
        for ev in ("_RECOVER", "_OXYII_PAUSE", "_STOP"):
            monkeypatch.setattr(capture, ev, asyncio.Event())
        monkeypatch.setattr(capture, "_POLAR_PAUSED", set())
        monkeypatch.setitem(capture.STATUS, "devices", {})

        async def read(adapter, addr):
            self.reads.append((self.poll, adapter, addr))
            return self.answer(adapter, addr)

        async def resolve(mac, refresh=False):
            self.resolved.append((self.poll, mac))
            return "hci0" if mac == RADIO_A else "hci1"

        monkeypatch.setattr(capture.link_rssi, "read_rssi", read)
        monkeypatch.setattr(capture.link_rssi, "resolve_hci", resolve)
        monkeypatch.setattr(capture, "_now", lambda: START + _dt.timedelta(seconds=25 * self.poll))

    def link(self, name, connected=True, epoch=1):
        capture.STATUS["devices"][name] = {"connected": connected, "link_epoch": epoch}

    def run(self, steps, devices, **cfg):
        async def sleep(_s):
            self.poll += 1
            if self.poll >= steps:  # the loop runs this poll, then ends
                capture._STOP.set()
            self.at.get(self.poll, lambda: None)()

        self.mp.setattr(capture.asyncio, "sleep", sleep)
        full = {"devices": devices, "link": {"rssi_interval_sec": 25, "rssi_retry_sec": 0}, **cfg}
        asyncio.run(capture.rssi_poller(full, str(self.root)))

    def files(self):
        """Each LINK file as (radio of its header, [(stamp, device, connected, rssi, epoch)])."""
        out = []
        for p in sorted(self.root.rglob("*_LINK.csv")):
            head, _cols, *rows = p.read_text(encoding="utf-8").splitlines()
            cells = [r.split(";") for r in rows]
            out.append((head.split("adapter=")[1].split()[0], [(c[0][11:19], c[1], c[2], c[3], c[5]) for c in cells]))
        return out


@pytest.fixture
def rig(tmp_path, monkeypatch):
    return Rig(tmp_path, monkeypatch)


X = {"name": "X", "address": "synthetic-x"}
Y = {"name": "Y", "address": "synthetic-y"}


# ── W1 · the radio of each device ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("pin", [RADIO_B, "second"])
def test_each_device_is_read_on_its_own_radio(rig, pin):
    rig.link("X")
    rig.link("Y")
    rig.run(1, [X, {**Y, "adapter": pin}], adapters={"second": RADIO_B})
    assert rig.reads == [(1, RADIO_A, "synthetic-x"), (1, RADIO_B, "synthetic-y")]


def test_a_failover_moves_the_device_with_no_pin_only(rig):
    rig.link("X")
    rig.link("Y")
    rig.at[2] = lambda: setattr(capture, "ADAPTER", "AA:BB:CC:DD:EE:03")
    rig.run(2, [X, {**Y, "adapter": RADIO_B}])
    assert [r[1] for r in rig.reads] == [RADIO_A, RADIO_B, "AA:BB:CC:DD:EE:03", RADIO_B]


def test_a_pin_that_names_no_radio_uses_the_process_pin_with_no_warning(rig, caplog):
    rig.link("Y")
    with caplog.at_level(logging.DEBUG, logger="tepna-capture"):
        rig.run(3, [{**Y, "adapter": "typo"}], adapters={"second": RADIO_B})
    assert [r[1] for r in rig.reads] == [RADIO_A] * 3
    assert not [m for m in caplog.messages if "typo" in m]


# ── W3 · a pause keeps the log ────────────────────────────────────────────────────────────────────


PAUSES = {
    "recovery": (lambda: capture._RECOVER.set(), lambda: capture._RECOVER.clear()),
    "ring pull": (lambda: capture._OXYII_PAUSE.set(), lambda: capture._OXYII_PAUSE.clear()),
    "Polar pull": (lambda: capture._POLAR_PAUSED.add("X"), lambda: capture._POLAR_PAUSED.discard("X")),
}


@pytest.mark.parametrize("kind", PAUSES)
def test_a_pause_writes_the_live_state_and_reads_no_radio(rig, kind):
    begin, end = PAUSES[kind]
    rig.link("X")
    rig.at[2] = lambda: (begin(), rig.link("X", connected=False))
    rig.at[3] = lambda: rig.link("X", epoch=2)
    rig.at[4] = end
    rig.run(4, [X])
    assert [r[0] for r in rig.reads] == [1, 4]
    ((radio, rows),) = rig.files()
    assert radio == RADIO_A
    assert [r[1:] for r in rows[:4]] == [
        ("X", "1", "-60", "1"),
        ("X", "0", "", "1"),
        ("X", "1", "", "2"),
        ("X", "1", "-60", "2"),
    ]


def test_midnight_inside_a_pause_makes_no_radio_call_until_its_end(rig):
    """`resolve_hci` is a radio call. The rows of the pause stay in the open file, with their own stamps."""
    rig.link("X")
    rig.at[4] = capture._RECOVER.set  # 23:59:40, and poll 5 is after midnight
    rig.at[7] = capture._RECOVER.clear
    rig.run(7, [X])
    assert [p for p, _mac in rig.resolved] == [0, 7]
    old, new = rig.files()
    assert [r[0] for r in old[1]] == ["23:58:25", "23:58:50", "23:59:15", "23:59:40", "00:00:05", "00:00:30"]
    assert [r[3] for r in old[1]] == ["-60", "-60", "-60", "", "", ""]
    assert new[1][0][0] == "00:00:55" and new[1][0][3] == "-60"


def test_a_failover_inside_a_pause_writes_no_row_under_the_old_radio(rig):
    rig.link("X")
    rig.at[2] = capture._RECOVER.set
    rig.at[3] = lambda: setattr(capture, "ADAPTER", RADIO_B)
    rig.at[4] = capture._RECOVER.clear
    rig.run(4, [X])
    old, new = rig.files()
    assert old[0] == RADIO_A and [r[0] for r in old[1]] == ["23:58:25", "23:58:50"]
    assert new[0] == RADIO_B and new[1][0][0] == "23:59:40"


def _edges(rig):
    """Each LINK file as (radio of its header, [(device, event, epoch)] of its event rows)."""
    out = []
    for p in sorted(rig.root.rglob("*_LINK.csv")):
        head, _cols, *rows = p.read_text(encoding="utf-8").splitlines()
        cells = [r.split(";") for r in rows]
        out.append((head.split("adapter=")[1].split()[0], [(c[1], c[8], c[5]) for c in cells if c[8]]))
    return out


def _failover(end_of_x_after=True):
    """X loses its link on radio A, and X and Y connect on radio B, all between two polls."""
    if not end_of_x_after:
        capture._set("X", connected=False)
    capture.ADAPTER = RADIO_B
    if end_of_x_after:
        capture._set("X", connected=False)
    capture._set("X", connected=True)
    capture._set("Y", connected=True)


@pytest.mark.parametrize("end_of_x_after", [True, False])
@pytest.mark.parametrize("pause", [True, False])
def test_the_first_edges_of_the_new_radio_go_to_the_file_of_the_new_radio(rig, monkeypatch, pause, end_of_x_after):
    monkeypatch.setattr(capture, "_LINK_EPOCH", {})
    rig.at[1] = lambda: capture._set("X", connected=True)
    rig.at[2] = lambda: (pause and capture._RECOVER.set(), _failover(end_of_x_after))
    rig.at[4] = capture._RECOVER.clear
    rig.run(4, [X, Y])  # poll 5 is after midnight, which opens one more file
    assert _edges(rig) == [
        (RADIO_A, [("X", "connect", "1"), ("X", "disconnect", "1")]),
        (RADIO_B, [("X", "connect", "2"), ("Y", "connect", "1")]),
    ]
    assert not capture._LINK_EVENTS


def test_a_late_end_of_a_link_on_the_old_radio_does_not_wait_for_a_file_that_never_opens(rig, monkeypatch):
    monkeypatch.setattr(capture, "_LINK_EPOCH", {})
    rig.at[1] = lambda: capture._set("X", connected=True)
    rig.at[2] = lambda: setattr(capture, "ADAPTER", RADIO_B)
    rig.at[4] = lambda: capture._set("X", connected=False)
    rig.run(4, [X])
    assert _edges(rig) == [(RADIO_A, [("X", "connect", "1")]), (RADIO_B, [("X", "disconnect", "1")])]


def test_an_edge_that_waits_is_not_lost_when_the_poller_ends_in_a_pause(rig, monkeypatch):
    monkeypatch.setattr(capture, "_LINK_EPOCH", {})
    rig.at[2] = lambda: (capture._RECOVER.set(), _failover())
    rig.run(3, [X, Y])
    assert _edges(rig) == [(RADIO_A, [("X", "connect", "1"), ("Y", "connect", "1")])]


def test_a_pause_is_no_failed_read(rig, caplog):
    """Three failed reads stop the RSSI polls for a time. A tick that reads nothing is not one of them."""
    rig.link("X")
    rig.at[1] = capture._RECOVER.set
    rig.at[6] = capture._RECOVER.clear
    with caplog.at_level(logging.INFO, logger="tepna-capture"):
        rig.run(6, [X])
    assert [r[0] for r in rig.reads] == [6] and not [m for m in caplog.messages if "unavailable" in m]


# ── W4 · the reason of a failed read ──────────────────────────────────────────────────────────────


def _said(caplog):
    return [m for m in caplog.messages if "no link RSSI" in m]


def test_the_log_gives_each_reason_once_for_each_link(rig, caplog):
    why = {1: "one", 2: "one", 3: None, 4: "one", 5: "two", 6: "two", 7: "gone", 8: "one"}
    rig.answer = lambda adapter, addr: link_rssi.Reading(None if why[rig.poll] else -60, why[rig.poll])
    rig.link("X")
    rig.at[7] = lambda: rig.link("X", connected=False)
    rig.at[8] = lambda: rig.link("X", epoch=2)
    with caplog.at_level(logging.INFO, logger="tepna-capture"):
        rig.run(8, [X])
    assert _said(caplog) == ["X: no link RSSI — one", "X: no link RSSI — two", "X: no link RSSI — one"]


def test_one_good_device_does_not_hide_the_failure_of_another(rig, caplog):
    rig.answer = lambda adapter, addr: (
        link_rssi.Reading(-60, None) if addr == "synthetic-x" else link_rssi.Reading(None, "why")
    )
    rig.link("X")
    rig.link("Y")
    with caplog.at_level(logging.INFO, logger="tepna-capture"):
        rig.run(4, [X, Y])
    assert _said(caplog) == ["Y: no link RSSI — why"]


def _read_with(monkeypatch, answers, helper=__file__, hci="hci1", dev="synthetic-x", adapter=RADIO_B):
    async def resolve(mac, refresh=False):
        return hci

    async def run_why(cmd, timeout=4.0):
        return answers["sudo" if cmd[0] == "sudo" else "direct"]

    monkeypatch.setattr(link_rssi, "resolve_hci", resolve)
    monkeypatch.setattr(link_rssi, "_run_why", run_why)
    monkeypatch.setattr(link_rssi, "_HELPER", helper)
    return asyncio.run(link_rssi.read_rssi(adapter, dev))


def test_the_reason_names_the_radio_and_each_path(monkeypatch):
    """The order of the paths follows the cached mode, so the text sorts them: one state, one text."""
    answers = {"direct": (None, "exit 3, no connection"), "sudo": ("0\n", None)}
    want = (None, "hci1: direct: exit 3, no connection · sudo: the answer holds no valid value")
    for mode in (None, "direct", "sudo"):
        monkeypatch.setattr(link_rssi, "_MODE", mode)
        assert _read_with(monkeypatch, answers) == want
    assert _read_with(monkeypatch, {**answers, "sudo": ("-61\n", None)}) == (-61, None)


def test_a_read_that_cannot_start_says_what_is_absent(monkeypatch):
    assert _read_with(monkeypatch, {}, dev="") == (None, "the sensor has no address")
    assert _read_with(monkeypatch, {}, helper="/nonexistent/h.sh") == (None, "no helper at /nonexistent/h.sh")
    assert _read_with(monkeypatch, {}, hci=None) == (None, f"no radio answers for {RADIO_B}")
    assert _read_with(monkeypatch, {}, hci=None, adapter=None) == (None, "no radio answers for the default adapter")


@pytest.mark.parametrize(
    ("code", "said"),
    [
        (2, "exit 2, the radio or the address has a bad form"),
        (3, "exit 3, this radio holds no connection to the sensor"),
        (4, "exit 4, the radio did not run Read_RSSI"),
        (5, "exit 5, the reply of the radio does not parse"),
        (6, "exit 6, hcitool does not list the connections of this radio"),
        (1, "exit 1, last line"),
    ],
)
def test_each_exit_code_has_its_text(code, said):
    cmd = [sys.executable, "-c", f"import sys; print('first'); print(' last line '); sys.exit({code})"]
    assert asyncio.run(link_rssi._run_why(cmd)) == (None, said)
    assert asyncio.run(link_rssi._run(cmd)) is None


def test_the_helper_has_no_exit_code_that_the_table_does_not_know():
    import re
    from pathlib import Path

    text = (Path(__file__).resolve().parent.parent / "tepna-rssi.sh").read_text(encoding="utf-8")
    assert {int(c) for c in re.findall(r"\bexit (\d+)", text)} == set(link_rssi._HELPER_EXIT)


def test_a_command_with_no_output_no_answer_or_no_program(tmp_path):
    assert asyncio.run(link_rssi._run_why([sys.executable, "-c", "raise SystemExit(9)"])) == (
        None,
        "exit 9, no output",
    )
    slow = [sys.executable, "-c", "import time; time.sleep(30)"]
    assert asyncio.run(link_rssi._run_why(slow, timeout=0.2)) == (None, "no answer in 0.2 s")
    assert asyncio.run(link_rssi._run_why([str(tmp_path / "none")])) == (
        None,
        "cannot start: No such file or directory",
    )
    assert asyncio.run(link_rssi._run_why([sys.executable, "-c", "print('ok')"])) == ("ok\n", None)
