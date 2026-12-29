# tepna-capture — a LINK row at each connect and each disconnect (board #25932)
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The poller writes one row per device each ~25 s and pauses for a pull, so in five nights 19 of 60 reconnects
had no `connected=0` row at all. `_set` now queues each edge with its own stamp and the poller writes the queue
before its pause check. The readers that treat a row as a sample must skip those rows."""

import asyncio
import datetime as dt

import adapter_ab
import capture
import link_distress
import pytest
import timeline

T0 = dt.datetime(2026, 8, 20, 23, 0, 0)
HEAD = "Phone timestamp;device;connected;rssi_dbm;battery_pct;link_epoch;address;battery_mv;event"


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    capture._STOP.clear()
    capture.STATUS["devices"].clear()
    capture._LINK_EPOCH.clear()
    clock = {"t": T0}

    def now():
        clock["t"] += dt.timedelta(seconds=1)
        return clock["t"]

    monkeypatch.setattr(capture, "_now", now)
    yield
    capture._STOP.clear()
    capture.STATUS["devices"].clear()
    capture._LINK_EPOCH.clear()


def _cfg(**link):
    link = {"rssi_enabled": False, "rssi_interval_sec": 1, **link}
    return {"link": link, "devices": [{"name": "Ring", "address": "AA"}, {"name": "H10", "address": "BB"}]}


def _poll(tmp_path, monkeypatch, on_sleep, cfg=None):
    """Run the poller; `on_sleep(n)` is the world changing during the n-th sleep. Returns the LINK rows."""
    n = {"n": 0}

    async def fake_sleep(_s):
        n["n"] += 1
        on_sleep(n["n"])

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    try:
        asyncio.run(capture.rssi_poller(cfg or _cfg(), str(tmp_path)))
    except asyncio.CancelledError:
        pass  # one test cancels the poller on purpose, and its rows are the result
    files = sorted((tmp_path / "captures").rglob("*_LINK.csv"))
    if not files:
        return []
    lines = [x for x in files[0].read_text().splitlines() if not x.startswith("#")]
    assert lines[0] == HEAD
    return [dict(zip(HEAD.split(";"), x.split(";"), strict=True)) for x in lines[1:]]


def _stop_at(last, first=lambda: None):
    def on_sleep(n):
        if n == 1:
            first()
        if n >= last:
            capture._STOP.set()

    return on_sleep


# ── the queue ────────────────────────────────────────────────────────────────────────────────────────
def test_only_a_CHANGE_of_connected_is_queued(monkeypatch):
    monkeypatch.setattr(capture, "ADAPTER", "radio A")
    capture._set("Ring", connected=False)  # never connected: no link ended
    capture._set("Ring", connected=True)
    capture._set("Ring", connected=True, battery=88)
    capture._set("Ring", battery=87)
    monkeypatch.setattr(capture, "ADAPTER", "radio B")  # the failover comes before the end of the old link
    capture._set("Ring", connected=False)
    capture._set("Ring", connected=False)
    capture._set("Ring", connected=True)
    s = dt.timedelta(seconds=1)
    assert list(capture._LINK_EVENTS) == [
        (T0 + s, "Ring", True, 1, "radio A"),
        (T0 + 2 * s, "Ring", False, 1, "radio A"),
        (T0 + 3 * s, "Ring", True, 2, "radio B"),
    ], "a disconnect names the radio that held the link"


def test_a_full_queue_counts_each_lost_edge_and_the_journal_says_so_once(monkeypatch, caplog):
    monkeypatch.setattr(capture, "LINK_EVENTS_MAX", 2)
    for connected in (True, False, True, False):
        capture._set("Ring", connected=connected)
    assert [(e[2], e[3]) for e in capture._LINK_EVENTS] == [(True, 1), (False, 1)], "the oldest edges stay"
    with caplog.at_level("WARNING"):
        capture._write_link_events(None, {}, None)
        capture._write_link_events(None, {}, None)
    assert [r.getMessage() for r in caplog.records] == [
        "link log: the event queue was full, so these rows are lost: {'Ring': 2}"
    ]


# ── the rows ─────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("pause", ["recover", "oxyii", "polar"])
def test_a_drop_inside_a_pause_leaves_its_two_rows(tmp_path, monkeypatch, pause):
    """The defect itself: the link drops and returns while the poller is paused."""
    if pause == "polar":
        monkeypatch.setattr(capture, "_POLAR_PAUSED", {"BB"})
    else:
        ev = asyncio.Event()
        ev.set()
        monkeypatch.setattr(capture, {"recover": "_RECOVER", "oxyii": "_OXYII_PAUSE"}[pause], ev)
    capture.STATUS["devices"]["Ring"] = {"connected": True, "link_epoch": 1, "battery": 88, "battery_mv": 3900}
    capture._LINK_EPOCH["Ring"] = 1

    edges, left = [], []

    def on_sleep(n):
        if n == 1:
            capture._set("Ring", connected=False)
            capture._set("Ring", connected=True)
            edges.extend(e[0].isoformat(timespec="milliseconds") for e in capture._LINK_EVENTS)
        else:
            left.append(len(capture._LINK_EVENTS))
            capture._now()  # time goes on, so a stamp of the write is not the stamp of the edge
        if n == 3:
            capture._STOP.set()

    rows = _poll(tmp_path, monkeypatch, on_sleep)
    assert left == [0, 0], "the rows are written DURING the pause, not when the poller ends"
    rows = [r for r in rows if r["event"]]  # a pause also has its timed rows (test_link_poller_pause.py)
    blank = {"rssi_dbm": "", "battery_pct": "", "battery_mv": "", "device": "Ring", "address": "AA"}
    assert [{k: v for k, v in r.items() if k != "Phone timestamp"} for r in rows] == [
        {**blank, "connected": "0", "link_epoch": "1", "event": "disconnect"},
        {**blank, "connected": "1", "link_epoch": "2", "event": "connect"},
    ]
    assert [r["Phone timestamp"] for r in rows] == edges, "each row has the time of its own edge"


def test_a_timed_row_has_no_event_and_the_edge_comes_before_it(tmp_path, monkeypatch):
    rows = _poll(tmp_path, monkeypatch, _stop_at(1, lambda: capture._set("Ring", connected=True, battery=88)))
    assert [(r["device"], r["connected"], r["battery_pct"], r["event"]) for r in rows] == [
        ("Ring", "1", "", "connect"),
        ("Ring", "1", "88", ""),
        ("H10", "0", "", ""),
    ]


def test_an_edge_during_the_signal_read_comes_before_the_timed_row(tmp_path, monkeypatch):
    async def hci(_a, refresh=False):
        return "hci1"

    async def read(_a, _addr):
        capture._set("Ring", connected=False)
        return -60, None

    monkeypatch.setattr(capture.link_rssi, "resolve_hci", hci)
    monkeypatch.setattr(capture.link_rssi, "read_rssi", read)
    capture.STATUS["devices"]["Ring"] = {"connected": True, "link_epoch": 1}
    rows = _poll(tmp_path, monkeypatch, _stop_at(1), _cfg(rssi_enabled=True))
    ring = [r for r in rows if r["device"] == "Ring"]
    assert [r["event"] for r in ring] == ["disconnect", ""]
    assert ring[0]["Phone timestamp"] < ring[1]["Phone timestamp"]


def test_the_last_edges_are_written_when_the_poller_is_cancelled(tmp_path, monkeypatch):
    def on_sleep(_n):
        capture._set("Ring", connected=True)
        raise asyncio.CancelledError

    assert [r["event"] for r in _poll(tmp_path, monkeypatch, on_sleep)] == ["connect"]


def test_a_device_that_is_not_configured_gets_no_row(tmp_path, monkeypatch):
    rows = _poll(tmp_path, monkeypatch, _stop_at(1, lambda: capture._set("Probe", connected=True)))
    assert [r["event"] for r in rows] == ["", ""]
    assert not capture._LINK_EVENTS


def test_with_the_log_off_the_queue_is_emptied_and_no_file_appears(tmp_path, monkeypatch):
    cfg = _cfg(log_enabled=False, rssi_enabled=True)
    assert _poll(tmp_path, monkeypatch, _stop_at(1, lambda: capture._set("Ring", connected=True)), cfg) == []
    assert not capture._LINK_EVENTS


# ── the readers ──────────────────────────────────────────────────────────────────────────────────────
def _line(sec, connected, rssi="", epoch=1, event=""):
    return f"{(T0 + dt.timedelta(seconds=sec)).isoformat()};Ring;{connected};{rssi};;{epoch};AA;;{event}"


def _night(tmp_path, lines):
    d = tmp_path / "2026-08-20"
    d.mkdir(exist_ok=True)
    (d / "x_LINK.csv").write_text("\n".join(["# adapter=X hci=hci0", HEAD, *lines]) + "\n")
    return str(d)


TIMED = [_line(0, 1, -60), _line(25, 1, -61), _line(50, 1, -62, epoch=2)]
EDGES = [_line(30, 0, event="disconnect"), _line(33, 1, epoch=2, event="connect")]
MIXED = [TIMED[0], TIMED[1], *EDGES, TIMED[2]]


def test_the_timeline_reads_the_timed_rows_only(tmp_path):
    got = timeline.read_link_samples(_night(tmp_path, MIXED))
    assert got == timeline.read_link_samples(_night(tmp_path, TIMED))
    assert [r for _t, _c, r in got["AA"]] == [-60, -61, -62]


def test_a_row_torn_before_the_event_column_is_still_read(tmp_path):
    torn = _line(0, 1, -60).rsplit(";", 2)[0]
    assert len(timeline.read_link_samples(_night(tmp_path, [torn]))["AA"]) == 1


def test_with_no_open_file_no_edge_waits_for_one(monkeypatch):
    monkeypatch.setattr(capture, "ADAPTER", "radio B")
    capture._set("Ring", connected=True)
    capture._write_link_events(None, {"Ring": "AA"}, None)
    assert not capture._LINK_EVENTS


def test_the_adapter_comparison_does_not_change_with_event_rows(tmp_path):
    dev = [{"name": "Ring", "device_id": "1", "address": "AA", "streams": []}]
    with_events = adapter_ab.night_profile(_night(tmp_path, MIXED), dev)
    assert with_events == adapter_ab.night_profile(_night(tmp_path, TIMED), dev)
    assert with_events["devices"]["Ring"]


def test_the_reconnect_baseline_does_not_change_with_event_rows():
    text = "\n".join(["# adapter=X hci=hci0", HEAD])
    assert link_distress.link_counts("\n".join([text, *MIXED])) == link_distress.link_counts("\n".join([text, *TIMED]))
    assert link_distress.link_counts("\n".join([text, *EDGES])) == link_distress.link_counts(text)
