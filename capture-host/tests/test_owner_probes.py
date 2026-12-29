# tepna-capture — tests/test_owner_probes.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The owner-run probes of CAPTURE-DEVICE-CONTRACT-2026-12-24 §6 (P1 to P5). No test here uses a radio or a
# bus: the scanner and the client are made up, and the bus lines have the shape that `busctl monitor
# --json=short` of systemd 261 printed for a made-up BlueZ on a private bus. Each address is made up.

import asyncio
import builtins
import datetime as dt
import importlib.util
import io
import json
import os
import shlex
import sys
import time
import types

import probe_bluez_calls as calls
import probe_box as box
import probe_find_time as p1
import probe_two_radios as p3
import pytest
import verdict as VD
from _srcscan import module_source
from tools import probe_legs

H10, VERITY, RING = "AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02", "AA:BB:CC:DD:EE:03"
RADIO, SPARE = "AA:BB:CC:DD:E0:10", "AA:BB:CC:DD:E0:11"
NOON = dt.datetime(2026, 12, 25, 12, 0)
UP_S = box.up_s  # the real one; `long_up` replaces it in each test


def status(**retry):
    return {
        "adapter_hci": {
            RADIO: {"hci": "hci1", "up": True},
            SPARE: {"hci": "hci2", "up": True},
            "AA:BB:CC:DD:E0:15": {"hci": "hci3", "up": False},
        },
        "devices": {
            "Polar H10 0123ABCD": {"address": H10.lower(), "adapter_effective": RADIO, "retry": retry.get("h10")},
            "Polar Verity Sense": {"address": VERITY, "adapter_effective": RADIO, "retry": retry.get("verity")},
            "Wellue O2Ring": {"address": RING, "adapter_effective": None, "retry": retry.get("ring")},
            "no address": {},
        },
    }


@pytest.fixture
def status_file(tmp_path):
    p = tmp_path / "status.json"
    p.write_text(json.dumps(status()))
    return str(p)


@pytest.fixture(autouse=True)
def long_up(monkeypatch):
    """The box started a day ago, so the up time of the test machine decides nothing."""
    monkeypatch.setattr(box, "up_s", lambda: 86_400.0)


@pytest.fixture
def free(monkeypatch):
    """The daemon is off, it is noon, and no pause takes time."""

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: False)
    monkeypatch.setattr(box, "local_now", lambda: NOON)
    monkeypatch.setattr(p1.asyncio, "sleep", no_sleep)


# ── the shared checks ─────────────────────────────────────────────────────────────────────────────


def test_sensors_come_from_the_status_with_the_radio_that_is_up():
    got = box.sensors(status())
    assert got == [
        box.Sensor("Polar H10", H10, "hci1"),
        box.Sensor("Polar Verity Sense", VERITY, "hci1"),
        box.Sensor("Wellue O2Ring", RING, None),
    ]
    assert box.radios({}) == {} and box.sensors({}) == []


def test_pick_wants_exactly_one():
    known = box.sensors(status())
    assert box.pick(known, "h10").address == H10
    for bad in ("Polar", "Muse"):
        with pytest.raises(ValueError, match="the box has"):
            box.pick(known, bad)


def test_an_old_or_unreadable_status_file_is_refused(status_file, tmp_path):
    age = os.stat(status_file).st_mtime
    assert box.read_status(status_file, age + 10)["devices"]
    with pytest.raises(ValueError, match="min old"):
        box.read_status(status_file, age + box.STATUS_MAX_AGE_S + 1)
    with pytest.raises(ValueError, match="FileNotFoundError"):
        box.read_status(str(tmp_path / "none"), 0)


@pytest.mark.parametrize(
    "at, minutes, ok",
    [((9, 59), 25, False), ((10, 0), 25, True), ((17, 35), 25, True), ((17, 36), 25, False), ((23, 50), 25, False)],
)
def test_a_probe_starts_only_in_the_day(monkeypatch, at, minutes, ok):
    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: False)
    assert (box.refusal(NOON.replace(hour=at[0], minute=at[1]), minutes) is None) is ok


@pytest.mark.parametrize("holds", [True, None])
def test_a_daemon_that_is_not_provably_stopped_refuses_and_stops(monkeypatch, holds):
    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: holds)
    assert "not provably stopped" in box.refusal(NOON, 25)
    assert box.stop_reason(0, 10) == "the capture daemon came back"


def test_the_wall_clock_is_the_one_of_the_box():
    assert abs((box.local_now() - dt.datetime.now()).total_seconds()) < 5


@pytest.mark.parametrize("name", ["probe_find_time", "probe_two_radios"])
def test_a_probe_imports_on_a_machine_with_no_radio_stack(monkeypatch, name):
    monkeypatch.setitem(sys.modules, "bleak", None)
    spec = importlib.util.find_spec(name)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    assert m.BleakScanner is None


def test_the_time_limit_stops_a_probe(free):
    assert "time limit" in box.stop_reason(10, 10)
    assert box.stop_reason(9, 10) is None


# ── P1 ────────────────────────────────────────────────────────────────────────────────────────────


class _Dev:
    def __init__(self, address):
        self.address = address


class _Scanner:
    heard: list = []
    radios: list = []

    def __init__(self, on, bluez):
        self.on = on
        _Scanner.radios.append(bluez["adapter"])

    async def __aenter__(self):
        for a in self.heard:
            self.on(_Dev(a), None)

    async def __aexit__(self, *a):
        return False


def test_first_answer_takes_only_the_address_it_asked_for(monkeypatch, limits):
    monkeypatch.setattr(p1, "BleakScanner", _Scanner)
    monkeypatch.setattr(p1, "SCAN_LIMIT_S", 0.02)
    s = box.Sensor("Polar H10", H10, "hci1")
    monkeypatch.setattr(_Scanner, "heard", [VERITY])
    assert asyncio.run(p1.first_answer(s)) is None
    monkeypatch.setattr(_Scanner, "heard", [VERITY, H10.lower()])
    assert 0 <= asyncio.run(p1.first_answer(s)) < 0.02
    assert set(_Scanner.radios) == {"hci1"}


def _p1(monkeypatch, tmp_path, status_file, answers, *more):
    """Run the P1 command with `answers[label]` as the answers; an exception in it is raised."""

    async def fake(sensor):
        a = answers[sensor.label].pop(0)
        if isinstance(a, Exception):
            raise a
        return a

    monkeypatch.setattr(p1, "first_answer", fake)
    out = tmp_path / "p1.json"
    args = [x for name in answers for x in ("--sensor", name)]
    rc = p1.main([*args, "--scans", "4", "--status", status_file, "--out", str(out), *more])
    return rc, json.loads(out.read_text()) if out.exists() else None


def test_p1_passes_and_reports_the_slowest(free, monkeypatch, tmp_path, status_file, capsys):
    rc, v = _p1(monkeypatch, tmp_path, status_file, {"Polar H10": [1.0, 5.9, 6.0, 2.0]})
    assert rc == 0 and v["status"] == "PASS"
    assert v["result"]["sensors"][0]["slowest_answer_s"] == 6.0
    said = capsys.readouterr().out
    assert "slowest 6.0 s" in said and "PASS" in said and H10 not in said


def test_p1_one_slow_answer_or_one_missed_scan_fails(free, monkeypatch, tmp_path, status_file):
    _, v = _p1(monkeypatch, tmp_path, status_file, {"Polar H10": [1.0, 6.01, None, 2.0]})
    assert v["status"] == "FAIL" and v["result"]["scans_slower_than_find_window"] == 2
    assert v["result"]["sensors"][0]["slowest_answer_s"] == 6.01  # a miss is never a made-up 30 s


def test_p1_a_silent_sensor_is_left_out_and_its_scans_stop(free, monkeypatch, tmp_path, status_file, capsys):
    silent = [None, None, None, 9.0]
    _, v = _p1(monkeypatch, tmp_path, status_file, {"Polar H10": [1.0] * 4, "Polar Verity Sense": silent})
    assert v["status"] == "SHORTFALL"
    assert v["population"] == {"eligible": 8, "checked": 4, "excluded": 4}
    assert silent == [9.0]  # not asked a fourth time
    assert "no answer at all" in capsys.readouterr().out


def test_p1_a_refused_scan_is_an_error_and_not_a_silence(free, monkeypatch, tmp_path, status_file):
    _, v = _p1(monkeypatch, tmp_path, status_file, {"Polar H10": [OSError("x")] * 4})
    assert v["status"] == "NOT_RUN" and v["result"] is None
    assert "Polar H10: 0 silent, 4 refused" in v["reason"]


def test_p1_ends_when_its_time_is_over(free, monkeypatch, tmp_path, status_file):
    _, v = _p1(monkeypatch, tmp_path, status_file, {"Polar H10": [1.0]}, "--max-min", "0")
    assert v["status"] == "NOT_RUN" and "time limit" in v["reason"]


def test_p1_refusals_write_no_result(free, monkeypatch, tmp_path, status_file, capsys):
    assert _p1(monkeypatch, tmp_path, status_file, {"Muse": []}) == (2, None)
    assert "the box has" in capsys.readouterr().err
    assert _p1(monkeypatch, tmp_path, status_file, {"O2Ring": []}) == (2, None)
    assert "names no radio for: Wellue O2Ring" in capsys.readouterr().err
    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: True)
    assert _p1(monkeypatch, tmp_path, status_file, {"Polar H10": []}) == (2, None)
    assert "tepna-restart.sh stop" in capsys.readouterr().err


# ── P3 ────────────────────────────────────────────────────────────────────────────────────────────


class _Radio:
    """A made-up BlueZ for P3. `pairs_fail` names the pair rounds in which sensor B does not connect."""

    def __init__(self, pairs_fail=(), alone_fails=False, lost=False):
        self.pairs_fail, self.alone_fails, self.lost = set(pairs_fail), alone_fails, lost
        self.open, self.most, self.pairs, self.closed = 0, 0, 0, 0

    async def find_device_by_address(self, address, timeout, bluez):
        if self.lost:
            raise OSError("refused")
        return (address, bluez["adapter"])

    def client(self, device, bluez):
        radio = self
        assert device[1] == bluez["adapter"]

        class C:
            async def connect(self):
                radio.open += 1
                await asyncio.tasks.sleep(0)
                together = radio.open == 2
                radio.most = max(radio.most, radio.open)
                if device[0] == VERITY:
                    radio.pairs += together
                    if (together and radio.pairs in radio.pairs_fail) or (not together and radio.alone_fails):
                        raise OSError("le-connection-abort")

            async def disconnect(self):
                radio.open -= 1
                radio.closed += 1
                raise OSError("a teardown error is swallowed")

        return C()


P3_ARGS = ["--a", "H10", "--a-radio", "hci1", "--b", "Verity", "--b-radio", "hci2"]


def _p3(monkeypatch, tmp_path, status_file, radio, *more):
    async def yield_only(_s, real=asyncio.tasks.sleep):
        await real(0)

    monkeypatch.setattr(p3.asyncio, "sleep", yield_only)
    monkeypatch.setattr(p3, "BleakScanner", radio)
    monkeypatch.setattr(p3, "BleakClient", radio.client)
    out = tmp_path / "p3.json"
    out.unlink(missing_ok=True)  # a second run of one test starts with no result file
    rc = p3.main([*P3_ARGS, "--status", status_file, "--out", str(out), *more])
    return rc, json.loads(out.read_text()) if out.exists() else None


def test_p3_passes_with_one_failed_pair_and_fails_with_two(free, monkeypatch, tmp_path, status_file, capsys):
    radio = _Radio(pairs_fail=[3])
    rc, v = _p3(monkeypatch, tmp_path, status_file, radio)
    assert rc == 0 and v["status"] == "PASS" and v["result"]["failed_pairs"] == 1
    assert v["population"] == {"eligible": 20, "checked": 20, "excluded": 0}
    assert radio.most == 2 and radio.open == 0 and radio.closed == 80  # both at one time; each one let go
    said = capsys.readouterr().out
    assert "failed pairs: 1" in said and "up to 21.6 %" in said
    _, v = _p3(monkeypatch, tmp_path, status_file, _Radio(pairs_fail=[3, 4]))
    assert v["status"] == "FAIL"


def test_p3_a_round_with_a_failed_single_does_not_count(free, monkeypatch, tmp_path, status_file):
    _, v = _p3(monkeypatch, tmp_path, status_file, _Radio(alone_fails=True), "--max-rounds", "2")
    assert v["status"] == "NOT_RUN" and v["result"] is None
    assert v["population"] == {"eligible": 2, "checked": 0, "excluded": 2}


def test_p3_a_sensor_that_is_not_found_voids_the_round(free, monkeypatch, tmp_path, status_file):
    _, v = _p3(monkeypatch, tmp_path, status_file, _Radio(lost=True), "--max-rounds", "1")
    assert v["status"] == "NOT_RUN" and "1 rounds tried, none counts" in v["reason"]


def test_p3_too_few_rounds_are_underpowered(free, monkeypatch, tmp_path, status_file):
    _, v = _p3(monkeypatch, tmp_path, status_file, _Radio(), "--max-rounds", "3")
    assert v["status"] == "UNDERPOWERED" and "3 of 20" in v["reason"]
    _, v = _p3(monkeypatch, tmp_path, status_file, _Radio(), "--max-min", "0")
    assert v["status"] == "NOT_RUN" and "time limit" in v["reason"]


def test_p3_refuses_one_radio_one_sensor_or_a_radio_that_is_down(free, monkeypatch, tmp_path, status_file, capsys):
    for more, said in [
        (["--b-radio", "hci1"], "two different radios"),
        (["--b", "H10"], "two different sensors"),
        (["--b", "Muse"], "fits 0 sensors"),
        (["--b-radio", "hci3"], "the radios that are up: hci1, hci2"),
    ]:
        assert p3.main(
            ["--a", "H10", "--a-radio", "hci1", "--b", "Verity", "--b-radio", "hci2", *more]
            + ["--status", status_file, "--out", str(tmp_path / "x")]
        ) == 2  # fmt: skip
        assert said in capsys.readouterr().err
    assert not (tmp_path / "x").exists()


# ── P2, P4, P5: the record ────────────────────────────────────────────────────────────────────────


def _dev(mac, hci="hci1"):
    return f"/org/bluez/{hci}/dev_{mac.replace(':', '_')}"


def bus_call(t_ms, cookie, member, path="/org/bluez/hci1", iface=calls.ADAPTER, by=":1.2"):
    return json.dumps(
        {"type": "method_call", "cookie": cookie, "timestamp-realtime": t_ms * 1000 + 7, "sender": by}
        | {"destination": "org.bluez", "path": path, "interface": iface, "member": member}
        | {"payload": {"type": "", "data": []}}
    )


def bus_reply(t_ms, cookie, error=None, to=":1.2", data=()):
    kind = {"type": "error", "error_name": error} if error else {"type": "method_return"}
    return json.dumps(
        {**kind, "cookie": 900, "reply_cookie": cookie, "timestamp-realtime": t_ms * 1000, "sender": ":1.1"}
        | {"destination": to, "payload": {"type": "ay", "data": [list(data)]}}
    )


def test_the_fold_keeps_the_calls_and_drops_each_signal_read():
    f = calls.Fold({H10: "Polar H10"})
    row = f.feed(bus_call(1000, 4, "Connect", _dev(H10), calls.DEVICE))
    assert row == {"k": "call", "t": 1000, "id": ":1.2#4", "by": ":1.2", "m": "Connect", "hci": "hci1"} | {
        "who": "Polar H10"
    }
    assert f.feed(bus_reply(1200, 5, data=[83, 69])) is None  # the reply to a read of a signal
    assert f.feed(bus_reply(1200, 4, to=":1.9")) is None  # the same number, another caller
    assert f.feed(bus_reply(1300, 4, calls.IN_PROGRESS)) == {
        "k": "end",
        "t": 1300,
        "id": ":1.2#4",
        "err": calls.IN_PROGRESS,
    }
    assert f.open == set()
    assert f.feed(bus_call(1, 6, "Pair", _dev(H10), calls.DEVICE)) is None
    assert f.feed(bus_call(1, 6, "Connect", "/elsewhere", calls.DEVICE)) is None
    assert f.feed(bus_call(1, 7, "Connect", _dev(SPARE), calls.DEVICE))["who"] == "other"
    assert f.feed(bus_call(1, 8, "StartDiscovery"))["who"] is None
    assert [f.feed(x) for x in ("torn {", "[]", "{}")] == [{"k": "unread"}] * 3


def test_a_retry_gives_one_row_for_each_new_plan():
    last = {}
    st = status(h10={"next_at_ms": 5000, "why": "backoff"})
    assert calls.retry_rows(st, last, 9) == [{"k": "retry", "t": 9, "who": "Polar H10", "why": "backoff", "next": 5000}]
    assert calls.retry_rows(st, last, 10) == [] and calls.retry_rows({}, last, 10) == []


def test_record_reads_a_pipe_to_its_end_and_stores_no_address(tmp_path, monkeypatch):
    st = tmp_path / "status.json"
    st.write_text(json.dumps(status(h10={"next_at_ms": 5000, "why": "backoff"})))
    r, w = os.pipe()
    os.set_blocking(r, False)  # a read with nothing to read fails here; it does not hang
    text = "\n".join([bus_call(1000, 4, "Connect", _dev(H10), calls.DEVICE), bus_reply(1100, 5), bus_reply(1200, 4)])
    waits = []

    class Slow(calls.selectors.DefaultSelector):
        """The first look finds nothing. The text then comes in two parts, cut inside a line."""

        def select(self, timeout=None):
            waits.append(timeout)
            if len(waits) == 1:
                return []
            if len(waits) == 2:
                os.write(w, text[:50].encode())
            elif len(waits) == 3:
                os.write(w, (text[50:] + "\n").encode())
                os.close(w)
                st.unlink()
                monkeypatch.setattr(calls, "STATUS_EVERY_S", 0.0)
            return super().select(1)

    monkeypatch.setattr(calls.selectors, "DefaultSelector", Slow)
    monkeypatch.setattr(calls, "STATUS_EVERY_S", 60.0)
    # the second look at the status is due at once, and the file is then gone
    clock = iter([0.0, 0.0, 1.0, 1.0, 2.0, 2.0, 61.0, 61.0])
    monkeypatch.setattr(calls.time, "monotonic", lambda: next(clock))
    out = io.StringIO()
    calls.record(r, str(st), out)
    os.close(r)
    rows = [json.loads(x) for x in out.getvalue().splitlines()]
    assert [x["k"] for x in rows] == ["begin", "retry", "call", "end", "no-status", "stop"]
    assert waits == [60.0, 59.0, 58.0, 0.0]
    assert H10 not in out.getvalue() and "EE_01" not in out.getvalue()


# ── P2, P4, P5: the report ────────────────────────────────────────────────────────────────────────

BASE = 1_800_000_000_000


def _rows(*spec):
    """`(t, member, who, seconds or None, error)` → rows, with t in seconds from BASE."""
    rows = [{"k": "begin", "t": BASE}]
    for i, (t, member, who, secs, err) in enumerate(spec):
        rows.append({"k": "call", "t": BASE + int(t * 1000), "id": str(i), "by": "d", "m": member, "hci": "hci1"})
        rows[-1]["who"] = who
        if secs is not None:
            rows.append({"k": "end", "t": BASE + int((t + secs) * 1000), "id": str(i), "err": err})
    return rows


def _retry(who, at_s):
    return {"k": "retry", "t": BASE, "who": who, "why": "backoff", "next": BASE + int(at_s * 1000)}


def test_p5_splits_the_connects_by_a_running_scan_on_the_same_radio():
    rows = _rows(
        (10, "StartDiscovery", None, 0.1, None),
        (12, "Connect", "Muse", 0.1, calls.IN_PROGRESS),
        (16, "StopDiscovery", None, 0.1, None),
        (17, "StopDiscovery", None, 0.1, None),  # a stop with no start
        (20, "Connect", "Muse", 2, None),
        (30, "Connect", "Muse", None, None),
        (31, "RegisterMonitor", None, 0.1, None),
        (32, "Connect", "Muse", 1, "org.bluez.Error.Failed"),
        (34, "UnregisterMonitor", None, 0.1, None),
        (40, "StartDiscovery", None, 0.1, calls.IN_PROGRESS),
        (50, "StartDiscovery", None, 0.1, None),  # the record ends during this scan
        (60, "Disconnect", "Muse", 0.1, None),
    )
    got = calls.p5(*calls.spans(rows))
    assert got["connects"] == {
        "scan running": {"InProgress": 1},
        "scan not known": {},
        "no scan": {"worked": 1, "no end in the record": 1, "Failed": 1},
    }
    assert (got["in_progress"], got["in_progress_with_scan"]) == (1, 1)
    assert got["in_progress_with_scan_shifted"] == [0, 0, 0, 0]
    assert got["scan_starts_refused"] == {"InProgress": 1} and got["scans_without_an_end"] == 1


def test_p5_a_scan_on_the_other_radio_is_not_a_collision():
    rows = _rows((10, "StartDiscovery", None, 0.1, None), (12, "Connect", "Muse", 1, None))
    rows += _rows((16, "StopDiscovery", None, 0.1, None))[1:]
    rows[1]["hci"] = rows[-2]["hci"] = "hci2"
    assert calls.p5(*calls.spans(rows))["connects"]["scan running"] == {}


def test_covered_counts_an_overlap_once():
    assert calls.covered(0, 100, [(-10, 20), (10, 30), (12, 15), (90, 200), (300, 400)]) == 40


def test_p2_gives_the_delay_and_the_part_that_another_connect_held():
    rows = _rows(
        (100, "Connect", "Muse", 30, "org.bluez.Error.Failed"),
        (130, "Connect", "Polar H10", 1, None),
        (205, "Connect", "Polar H10", 1, None),
        (400, "Connect", "Polar H10", 1, None),
        (410, "Connect", "other", None, None),
    )
    plans = [110, 199, 300, 390]
    rows += [_retry("Polar H10", x) for x in plans] + [_retry("Wellue O2Ring", 1), _retry("Verity", 500)]
    _, connects, _ = calls.spans(rows)
    got = calls.p2(rows, connects, [BASE + 395_000])
    assert got["Polar H10"] == {
        "planned": 4,
        "counted": 2,
        "left_out": {"no connect before the next plan": 1, "the daemon started in between": 1},
        "delay_median_s": 13.0,
        "delay_slowest_s": 20.0,
        "delay_sum_s": 26.0,
        "of_that_another_connect_open_s": 20.0,
    }
    assert got["Verity"]["delay_median_s"] is None and "Wellue O2Ring" not in got


def _log(t, text):
    return f"{(BASE + int(t * 1000)) // 1000}.{int(t * 1000) % 1000:03d}456 vigil x[1]: {text}\n"


def _op(t0, t1, mac=H10):
    return [
        _log(t0, f"INFO Polar {mac}: offline-recording op — live capture paused"),
        _log(t1, f"INFO Polar {mac}: offline op finished — resuming live capture"),
    ]


def test_p4_reads_the_presence_answer_beside_the_connect_of_each_operation():
    rows = _rows(
        # operation 1: the scan stopped early, so the sensor answered; the connect failed
        (10, "StartDiscovery", None, 0.1, None),
        (12, "StopDiscovery", None, 0.1, None),
        (13, "Connect", "Polar H10", 20, "org.bluez.Error.Failed"),
        # operation 2: BlueZ refused the scan
        (100, "StartDiscovery", None, 0.1, calls.IN_PROGRESS),
        (102, "Connect", "Polar H10", 1, None),
        # operation 3: the scan ran past its limit, and no connect followed
        (200, "StartDiscovery", None, 0.1, None),
        (209, "StopDiscovery", None, 0.1, None),
        (900, "Disconnect", None, 0.1, None),
    )
    log = ["-- Boot --\n", _log(5, "systemd[1]: Started tepna-capture.service - x")]
    log += _op(12.8, 33) + _op(101, 104) + _op(210, 255) + _op(400, 401, VERITY) + _op(950, 990)
    log += [_log(500, f"INFO Polar {H10}: offline-recording op — live capture paused")]  # cut by a restart
    log += [_log(501, "systemd[1]: Started tepna-capture.service - x"), _op(1, 502)[1], _log(503, "other line")]
    got = calls.report(rows, log, {H10: "Polar H10"})
    assert got["P4_offline_operations"] == {
        "Polar H10": {
            "presence yes; connect Failed": {"operations": 1, "median_s": 20.2},
            "presence no answer: InProgress; connect worked": {"operations": 1, "median_s": 3.0},
            "presence no answer: scan ran past its limit; connect never called": {"operations": 1, "median_s": 45.0},
        },
        "other": {"presence not asked; connect never called": {"operations": 1, "median_s": 1.0}},
    }
    assert got["daemon_starts"] == 2 and got["ended_cleanly"] is False


def test_an_empty_record_is_refused():
    with pytest.raises(ValueError, match="empty"):
        calls.report([{"k": "unread"}], [], {})


# ── the command line ──────────────────────────────────────────────────────────────────────────────


def test_commands_prints_and_runs_nothing(capsys, monkeypatch):
    monkeypatch.setattr(calls.os, "system", None)
    assert calls.main(["commands", "--hours", "2", "--dir", "/tmp/a b"]) == 0
    said = capsys.readouterr().out
    assert "timeout 7200 busctl --system" in said and "RuntimeMaxSec=7260" in said
    assert "runuser -u vigil" in said and "'/tmp/a b'" in said
    assert "tepna-restart" not in said  # the daemon is not touched
    step3 = said.split("# 3")[1]
    assert ">" not in step3 and "| /" in step3.replace("| '", "| ")  # no journal line goes to a file


def test_record_and_report_from_the_command_line(tmp_path, monkeypatch, status_file, capsys, few_looks):
    rows = tmp_path / "calls.jsonl"
    r, w = os.pipe()
    os.write(w, (bus_call(1000, 4, "Connect", _dev(H10), calls.DEVICE) + "\n").encode())
    os.close(w)
    with os.fdopen(r) as pipe:
        monkeypatch.setattr(calls.sys, "stdin", pipe)
        args = ["record", "--out", str(rows), "--status", status_file]
        assert calls.main(args) == 0
        old = rows.read_text()
        assert calls.main(args) == 2 and rows.read_text() == old  # never over a record
        assert "refused: FileExistsError" in capsys.readouterr().err
    with open(rows, "a", encoding="utf-8") as f:
        f.write('{"k": "ca')
    line = f"1766600000.000 vigil python[1]: Polar {H10}: offline-recording op\n"
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(line.encode() + b"\xff\n")))
    assert calls.main(["report", "--rows", str(rows), "--status", status_file]) == 0
    said = capsys.readouterr().out
    assert H10 not in said  # the journal line holds the address, the report does not
    got = json.loads(said)
    assert got["connects"] == 1 and got["ended_cleanly"] is True


def test_the_probes_read_what_the_daemon_writes():
    """The words and the times that the report looks for are the ones in the daemon."""
    src = module_source("capture.py")
    assert f'"Polar %s: {calls.OP_START} — ' in src and f'"Polar %s: {calls.OP_END} — ' in src
    assert f"_CLOCK_SYNC_PRESENCE_S = {calls.PRESENCE_S}" in src
    assert f"_AUTOPULL_PRESENCE_S = {calls.PRESENCE_S}" in src
    assert f"_BLE_CONNECT_TIMEOUT_S = {p3.CONNECT_LIMIT_S}" in src
    assert '"next_at_ms"' in src and '"adapter_hci"' in src


@pytest.mark.parametrize("probe", [p1, p3])
def test_the_sample_for_the_adoption_gate_is_a_valid_pass(monkeypatch, capsys, probe):
    monkeypatch.setattr(sys, "argv", ["probe", "--verdict-sample"])
    assert probe.main() == 0
    assert json.loads(capsys.readouterr().out)["status"] == "PASS"


def test_p3_nineteen_good_rounds_are_one_too_few():
    ok = {"s": 1.0, "error": None}
    good = {"a": [ok], "b": [ok], "pair": [ok, ok]}
    v = p3.verdict_object([good] * (p3.ROUNDS_WANTED - 1), "the time limit")
    assert v["status"] == "UNDERPOWERED" and "19 of 20 rounds count: the time limit" in v["reason"]


@pytest.mark.parametrize("failed, n, pct", [(0, 20, 13.9), (1, 20, 21.6), (20, 20, 100.0)])
def test_p3_the_limit_of_the_failure_rate(failed, n, pct):
    assert p3.rate_limit_pct(failed, n) == pct


# ── exact values ──────────────────────────────────────────────────────────────────────────────────
#
# The tests above ask for the shape of each answer. These hold the numbers, the edges and the words, because
# the owner reads them once, from a run that takes days and cannot be repeated at will.


@pytest.fixture
def encodings(monkeypatch):
    """`{file name: encoding}` of each text file that the code under test opens."""
    seen, real = {}, builtins.open

    def spy(file, *a, **kw):
        seen[os.path.basename(str(file))] = kw.get("encoding")
        return real(file, *a, **kw)

    monkeypatch.setattr(builtins, "open", spy)
    return seen


@pytest.fixture
def limits(monkeypatch):
    """The limit of each `asyncio.wait_for`. A wait with no limit ends after 1 s here, so it cannot hang."""
    seen, real = [], asyncio.wait_for

    async def spy(aw, timeout):
        seen.append(timeout)
        return await real(aw, 1 if timeout is None else timeout)

    monkeypatch.setattr(asyncio, "wait_for", spy)
    return seen


@pytest.fixture
def pauses(monkeypatch):
    """The length of each `asyncio.sleep`; no sleep takes time."""
    seen, real = [], asyncio.sleep

    async def spy(s):
        seen.append(s)
        await real(0)

    monkeypatch.setattr(asyncio, "sleep", spy)
    return seen


def _clock(monkeypatch, module, *monotonic):
    """Give one module its own clock: the wall time is real, the other one reads the given values."""
    it = iter(monotonic)
    monkeypatch.setattr(module, "time", types.SimpleNamespace(time=time.time, monotonic=lambda: next(it)))


def _refused_words(capsys, main, argv):
    with pytest.raises(SystemExit) as e:
        main(argv)
    assert e.value.code == 2
    return capsys.readouterr().err.rsplit("error: ", 1)[1].strip()


def _help(capsys, main, *argv):
    with pytest.raises(SystemExit) as e:
        main([*argv, "--help"])
    assert e.value.code == 0
    return " ".join(capsys.readouterr().out.split())


# the shared checks


def test_pick_names_each_sensor_of_the_box_when_it_refuses():
    with pytest.raises(ValueError) as e:
        box.pick(box.sensors(status()), "Muse")
    assert str(e.value) == "'Muse' fits 0 sensors; the box has: Polar H10, Polar Verity Sense, Wellue O2Ring"


def test_the_age_limit_of_the_status_file_is_included_and_the_age_is_in_minutes(status_file, encodings):
    os.utime(status_file, (1_000_000, 1_000_000))
    assert box.read_status(status_file, 1_000_000 + 2700.0)["devices"]
    assert encodings == {"status.json": "utf-8"}
    with pytest.raises(ValueError) as e:
        box.read_status(status_file, 1_000_000 + 7200.0)
    assert str(e.value) == "the status file is 120 min old, so its radio numbers can be wrong"


def test_a_status_file_from_before_the_start_of_the_box_is_refused(status_file, monkeypatch):
    """A file of 10 min is inside the age limit, and a box that started 5 min ago can have other radio numbers."""
    os.utime(status_file, (1_000_000, 1_000_000))
    monkeypatch.setattr(box, "up_s", lambda: 300.0)
    with pytest.raises(ValueError) as e:
        box.read_status(status_file, 1_000_600)
    assert str(e.value) == (
        "the box started after the last write of the status file, so its radio numbers can be wrong"
    )
    assert box.read_status(status_file, 1_000_300)["devices"], "a file as old as the start is from this start"
    with pytest.raises(ValueError):
        box.read_status(status_file, 1_000_300.5)


def test_the_up_time_is_the_boot_clock_of_the_kernel():
    before = time.clock_gettime(time.CLOCK_BOOTTIME)
    assert before <= UP_S() <= time.clock_gettime(time.CLOCK_BOOTTIME)


def test_the_up_time_counts_the_time_in_a_suspend(monkeypatch):
    """`CLOCK_MONOTONIC` stops in a suspend. The two clocks agree on a box that never slept, so the id is held."""
    monkeypatch.setattr(box.time, "clock_gettime", lambda clock: {time.CLOCK_BOOTTIME: 900.0}.get(clock, 300.0))
    assert UP_S() == 900.0


def test_a_status_file_from_the_future_is_not_read(status_file):
    """A box that starts with a clock behind sees such a file: its age is negative and passes each upper limit."""
    os.utime(status_file, (1_000_000, 1_000_000))
    assert box.read_status(status_file, 999_995)["devices"], "a write during the read is not the future"
    with pytest.raises(ValueError) as e:
        box.read_status(status_file, 999_994.5)
    assert str(e.value) == "the status file has a time in the future, so its age is not known"


@pytest.mark.parametrize("second, micro", [(30, 0), (0, 500_000), (0, 1), (1, 0)])
def test_a_probe_must_end_at_18_00_to_the_microsecond(monkeypatch, second, micro):
    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: False)
    at = NOON.replace(hour=17, minute=35, second=second, microsecond=micro)
    assert box.refusal(at, 25) == "run this between 10:00 and 18:00, and end before 18:00"
    assert box.refusal(at - dt.timedelta(minutes=1), 25) is None


# P1


def test_first_answer_waits_no_longer_than_the_scan_limit(monkeypatch, limits):
    monkeypatch.setattr(p1, "BleakScanner", _Scanner)
    monkeypatch.setattr(p1, "SCAN_LIMIT_S", 0.02)
    monkeypatch.setattr(_Scanner, "heard", [])
    assert asyncio.run(p1.first_answer(box.Sensor("Polar H10", H10, "hci1"))) is None
    assert limits == [0.02]


def test_p1_run_gives_exact_rows(monkeypatch, limits, pauses):
    """The silent sensor is first in the list: the sensors after it still get all their scans."""
    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: False)
    answers = {"silent": [None] * 3, "worn": [1.234, OSError("x"), 2.0, None]}

    async def fake(sensor):
        a = answers[sensor.label].pop(0)
        if isinstance(a, Exception):
            raise a
        return a

    monkeypatch.setattr(p1, "first_answer", fake)
    sensors = [box.Sensor("silent", VERITY, "hci2"), box.Sensor("worn", H10, "hci1")]
    rows, early = asyncio.run(p1.run(sensors, 4, float("inf")))
    assert early is None
    assert rows == [
        {"sensor": "silent", "radio": "hci2", "answers_s": [], "no_answer": 3, "errors": []},
        {"sensor": "worn", "radio": "hci1", "answers_s": [1.23, 2.0], "no_answer": 1, "errors": ["OSError"]},
    ]
    assert limits == [45.0] * 7 and pauses == [2.0] * 7


def _row(name, answers, silent=0, errors=()):
    return {"sensor": name, "radio": "hci1", "answers_s": answers, "no_answer": silent, "errors": list(errors)}


def test_p1_the_whole_verdict_and_its_words():
    rows = [_row("quiet", [], 3, ["OSError"]), _row("worn", [1.0, 1.005, 2.0, 7.5], 1)]
    v = p1.verdict_object(rows, 6, None, commit="abc1234")
    at = v.pop("at")
    assert at.endswith("Z")
    assert v == {
        "schema": "tepna.verdict/1",
        "gate": "probe-find-time",
        "status": "FAIL",
        "population": {"eligible": 12, "checked": 5, "excluded": 7},
        "criterion": {
            "name": "scans_slower_than_find_window",
            "threshold": 0,
            "unit": "scans",
            "direction": "lte",
        },
        "result": {
            "scans_slower_than_find_window": 2,
            "find_window_s": 6.0,
            "scan_limit_s": 30.0,
            "sensors": [
                {**rows[0], "median_s": None, "slowest_answer_s": None},
                {**rows[1], "median_s": 1.5, "slowest_answer_s": 7.5},
            ],
        },
        "evidence": ["capture-host/probe_find_time.py"],
        "reason": "2 of 5 scans gave no answer in 6 s",
        "producedBy": VD._produced_by("capture-host/probe_find_time.py", "abc1234"),
        "scope": "internal",
    }
    assert p1.prose(v) == (
        "quiet on hci1: no answer at all; 1 scan errors\n"
        "worn on hci1: 4 answers, slowest 7.5 s, median 1.5 s; 1 scans with no answer in 30 s; 0 scan errors\n"
        "FAIL: 2 of 5 scans gave no answer in 6 s"
    )


def test_p1_the_median_has_two_decimals():
    v = p1.verdict_object([_row("worn", [1.23, 1.24, 1.246, 1.25])], 4, None)
    assert v["result"]["sensors"][0]["median_s"] == 1.24
    assert p1.prose(v).splitlines()[-1] == "PASS: each answer came inside the find window"


def test_p1_nothing_measured_says_what_each_sensor_did():
    v = p1.verdict_object([_row("one", [], 3), _row("two", [], 0, ["OSError"])], 3, None)
    assert v["reason"] == "no sensor answered a scan (one: 3 silent, 0 refused; two: 0 silent, 1 refused)"
    assert p1.prose(v) == "NOT_RUN: " + v["reason"]


def test_p1_the_sample_is_one_sensor_with_three_answers():
    v = p1.verdict_sample()
    assert v["population"] == {"eligible": 3, "checked": 3, "excluded": 0}
    want = {**p1.new_row(box.Sensor("sample", H10, "hci0")), "answers_s": [1.0, 2.0, 3.0]}
    assert v["result"]["sensors"] == [{**want, "median_s": 2.0, "slowest_answer_s": 3.0}]


def test_p1_the_command_line_and_its_defaults(free, monkeypatch, tmp_path, status_file, capsys):
    asked = []

    async def fake_run(*a):
        asked.append(a)
        return [_row("Polar H10", [1.0] * 20)], None

    monkeypatch.setattr(p1, "run", fake_run)
    monkeypatch.setattr(box, "STATUS_PATH", status_file)
    _clock(monkeypatch, p1, 100.0)
    assert p1.main(["--sensor", "H10", "--sensor", "Verity", "--out", str(tmp_path / "o")]) == 0
    chosen = [box.Sensor("Polar H10", H10, "hci1"), box.Sensor("Polar Verity Sense", VERITY, "hci1")]
    assert asked == [(chosen, 20, 1600.0)]
    capsys.readouterr()
    missing = "the following arguments are required: "
    assert _refused_words(capsys, p1.main, []) == missing + "--sensor, --out"
    said = _help(capsys, p1.main)
    for words in (
        "P1: the time to the first answer of a worn sensor",
        "a part of the sensor name; repeat it",
        "the result file",
    ):
        assert words in said


# P3


def test_p3_find_has_two_limits(monkeypatch, limits):
    asked = []

    class Scanner:
        @staticmethod
        async def find_device_by_address(address, **kw):
            asked.append((address, kw))
            return "device"

    monkeypatch.setattr(p3, "BleakScanner", Scanner)
    assert asyncio.run(p3.find(box.Sensor("Polar H10", H10, "hci1"))) == "device"
    assert asked == [(H10, {"timeout": 15.0, "bluez": {"adapter": "hci1"}})]
    assert limits == [30.0]


@pytest.mark.parametrize("fails", [False, True])
def test_p3_one_connect_gives_its_time_or_its_error(monkeypatch, limits, pauses, fails):
    class Client:
        def __init__(self, device, bluez):
            assert (device, bluez) == ("device", {"adapter": "hci1"})

        async def connect(self):
            if fails:
                raise OSError("le-connection-abort")

        async def disconnect(self):
            return None

    async def found(_sensor):
        return "device"

    monkeypatch.setattr(p3, "find", found)
    monkeypatch.setattr(p3, "BleakClient", Client)
    _clock(monkeypatch, p3, 100.0, 101.2345)
    got = asyncio.run(p3.connect_all([box.Sensor("Polar H10", H10, "hci1")]))
    assert got == [{"s": None, "error": "OSError"} if fails else {"s": 1.23, "error": None}]
    assert limits == [30.0, 10.0] and pauses == [2.0]


def test_p3_the_order_of_the_three_connects_turns_with_each_round(monkeypatch):
    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: False)
    a, b = box.Sensor("a", H10, "hci1"), box.Sensor("b", VERITY, "hci2")
    asked = []

    async def fake(who):
        asked.append("".join(s.label for s in who))
        return [{"s": float(len(asked)), "error": None} for _ in who]

    monkeypatch.setattr(p3, "connect_all", fake)
    rounds, early = asyncio.run(p3.run(a, b, 4, float("inf")))
    assert asked == ["a", "b", "ab", "ab", "b", "a"] * 2
    assert early == "4 rounds did not give 20 that count"

    def ok(s):
        return {"s": s, "error": None}

    assert rounds[:2] == [
        {"a": [ok(1.0)], "b": [ok(2.0)], "pair": [ok(3.0)] * 2},
        {"a": [ok(6.0)], "b": [ok(5.0)], "pair": [ok(4.0)] * 2},
    ]


def _round(a, b, pair_a, pair_b, error=None):
    ok = [{"s": s, "error": None} for s in (a, b, pair_a, pair_b)]
    if error:
        ok[3] = {"s": None, "error": error}
    return {"a": ok[:1], "b": ok[1:2], "pair": ok[2:]}


def test_p3_the_whole_verdict_and_its_words():
    rounds = [_round(1.0, 2.0, 3.0, 4.0), _round(1.111, 2.222, 3.333, 4.444), _round(1.5, 2.5, 9.0, 0, "OSError")]
    rounds.append({"a": None, "b": None, "pair": None})
    v = p3.verdict_object(rounds, "the time limit", commit="abc1234")
    v.pop("at")
    assert v == {
        "schema": "tepna.verdict/1",
        "gate": "probe-two-radios",
        "status": "UNDERPOWERED",
        "population": {"eligible": 4, "checked": 3, "excluded": 1},
        "criterion": {"name": "failed_pairs", "threshold": 1, "unit": "rounds", "direction": "lte"},
        "result": {
            "failed_pairs": 1,
            "failure_rate_upper_95_pct": 86.5,
            "median_single_a_s": 1.11,
            "median_single_b_s": 2.22,
            "median_pair_a_s": 3.17,
            "median_pair_b_s": 4.22,
            "rounds": rounds,
        },
        "evidence": ["capture-host/probe_two_radios.py"],
        "reason": "3 of 20 rounds count: the time limit",
        "producedBy": VD._produced_by("capture-host/probe_two_radios.py", "abc1234"),
        "scope": "internal",
    }
    assert p3.prose(v) == (
        "rounds: 4, counted: 3, failed pairs: 1\n"
        "the true failure rate can be up to 86.5 % (95 % limit)\n"
        "median connect, sensor A: 1.11 s alone, 3.17 s in a pair\n"
        "median connect, sensor B: 2.22 s alone, 4.22 s in a pair\n"
        "UNDERPOWERED: 3 of 20 rounds count: the time limit"
    )


def test_p3_no_pair_worked_gives_no_median():
    v = p3.verdict_object([_round(1.0, 2.0, 3.0, 0, "OSError")] * 2, None)
    assert v["status"] == "FAIL"
    assert (v["result"]["median_pair_a_s"], v["result"]["median_pair_b_s"]) == (None, None)


def test_p3_the_sample_is_twenty_equal_rounds():
    v = p3.verdict_sample()
    assert v["result"]["rounds"] == [_round(1.0, 1.0, 1.0, 1.0)] * 20
    assert p3.prose(v).splitlines()[-1] == "PASS: two connects at one time worked"


def test_p3_the_command_line_and_its_defaults(free, monkeypatch, tmp_path, status_file, capsys):
    asked = []

    async def fake_run(*a):
        asked.append(a)
        return [_round(1.0, 1.0, 1.0, 1.0)] * 20, None

    monkeypatch.setattr(p3, "run", fake_run)
    monkeypatch.setattr(box, "STATUS_PATH", status_file)
    _clock(monkeypatch, p3, 100.0)
    argv = ["--a", "H10", "--a-radio", "hci2", "--b", "Verity", "--b-radio", "hci1", "--out", str(tmp_path / "o")]
    assert p3.main(argv) == 0
    a, b = box.Sensor("Polar H10", H10, "hci2"), box.Sensor("Polar Verity Sense", VERITY, "hci1")
    assert asked == [(a, b, 30, 1600.0)]
    monkeypatch.setattr(box.link_guard, "daemon_holds_link", lambda: True)
    capsys.readouterr()
    assert p3.main([*argv, "--replace"]) == 2 and len(asked) == 1  # the daemon holds the radio: no round starts
    assert "not provably stopped" in capsys.readouterr().err
    missing = "the following arguments are required: "
    assert _refused_words(capsys, p3.main, []) == missing + "--a, --a-radio, --b, --b-radio, --out"
    said = _help(capsys, p3.main)
    for words in (
        "P3: two connects at one time on two radios",
        "a part of the name of sensor A",
        "hciN for sensor A",
        "a part of the name of sensor B",
        "hciN for sensor B",
        "the result file",
    ):
        assert words in said


# P2, P4, P5: the record


@pytest.fixture
def few_looks(monkeypatch):
    """A record that does not end fails here after 50 looks; it does not hang."""

    class Few(calls.selectors.DefaultSelector):
        looks = 0

        def select(self, timeout=None):
            self.looks += 1
            assert self.looks < 50, "the record does not end"
            return super().select(timeout)

    monkeypatch.setattr(calls.selectors, "DefaultSelector", Few)


def test_record_writes_the_wall_time_and_lives_without_a_status(tmp_path, monkeypatch, few_looks, encodings):
    """The status file is not there, one line is not UTF-8, and one connect goes to an unnamed sensor."""
    monkeypatch.setattr(calls.time, "time", lambda: 1_800_000_000.5)
    r, w = os.pipe()
    os.write(w, b"\xff\n" + bus_call(1000, 4, "Connect", _dev(H10), calls.DEVICE).encode() + b"\n")
    os.close(w)
    out = io.StringIO()
    calls.record(r, str(tmp_path / "gone.json"), out)
    os.close(r)
    call = {"k": "call", "t": 1000, "id": ":1.2#4", "by": ":1.2", "m": "Connect", "hci": "hci1", "who": "other"}
    now = 1_800_000_000_500
    assert [json.loads(x) for x in out.getvalue().splitlines()] == [
        {"k": "begin", "t": now},
        {"k": "no-status", "t": now},
        {"k": "unread"},
        call,
        {"k": "stop", "t": now},
    ]
    assert encodings == {"gone.json": "utf-8"}


def test_record_stamps_a_planned_retry_with_the_wall_time(tmp_path, monkeypatch, few_looks):
    monkeypatch.setattr(calls.time, "time", lambda: 1_800_000_000.5)
    st = tmp_path / "status.json"
    st.write_text(json.dumps(status(h10={"next_at_ms": 5000, "why": "backoff"})))
    r, w = os.pipe()
    os.close(w)
    out = io.StringIO()
    calls.record(r, str(st), out)
    os.close(r)
    want = {"k": "retry", "t": 1_800_000_000_500, "who": "Polar H10", "why": "backoff", "next": 5000}
    assert json.loads(out.getvalue().splitlines()[1]) == want


# P2, P4, P5: the report


def _connect(who, t, end=None, err=None):
    return {"who": who, "t": t, "end": end, "err": err, "hci": "hci1"}


def _scan(t, end, err=None, passive=False):
    return {"hci": "hci1", "t": t, "end": end, "err": err, "passive": passive}


def _plans(*due):
    return [{"k": "retry", "t": 0, "who": "H10", "why": "backoff", "next": x} for x in due]


def test_covered_takes_no_time_from_a_part_that_is_outside():
    assert calls.covered(100, 200, [(0, 50), (120, 120), (130, 140), (300, 400)]) == 10


def test_p2_the_edges_of_the_window_of_a_retry():
    """A connect counts from 0.5 s before its plan, and up to the next plan, which it then belongs to."""

    def p2(due, at, restarts=()):
        got = calls.p2(_plans(*due), [_connect("H10", t) for t in at], list(restarts))["H10"]
        return got["counted"], got["left_out"], got["delay_sum_s"]

    none, cut = "no connect before the next plan", "the daemon started in between"
    assert p2([10_000], [9_500]) == (1, {}, 0.0)
    assert p2([10_000], [9_499]) == (0, {none: 1}, None)
    assert p2([10_000, 20_000], [20_000]) == (1, {none: 1}, 0.0)
    assert p2([10_000, 20_000, 30_000], [30_000]) == (1, {none: 2}, 0.0)
    assert p2([10_000], [12_000], [9_500]) == (0, {cut: 1}, None)
    assert p2([10_000], [12_000], [9_499]) == (1, {}, 2.0)
    assert p2([10_000], [12_000], [12_000]) == (0, {cut: 1}, None)
    assert p2([10_000], [12_000], [12_001]) == (1, {}, 2.0)
    assert p2([10_000, 20_000], [12_000, 22_000], [11_000, 21_000]) == (0, {cut: 2}, None)


def test_p2_a_connect_at_its_planned_time_has_no_delay_at_all():
    due = [1000 * i for i in range(1, 201)]
    got = calls.p2(_plans(*due), [_connect("H10", t) for t in due], [])["H10"]
    assert (got["counted"], got["delay_sum_s"]) == (200, 0.0)


def test_p2_gives_seconds_with_one_decimal():
    """Two retries of 1000.26 s and 2000.52 s. Another connect is open for 900.33 s of the first."""
    connects = [_connect("Muse", 50_000, 950_330), _connect("H10", 1_010_260), _connect("H10", 7_000_520)]
    assert calls.p2(_plans(10_000, 5_000_000), connects, []) == {
        "H10": {
            "planned": 2,
            "counted": 2,
            "left_out": {},
            "delay_median_s": 1500.4,
            "delay_slowest_s": 2000.5,
            "delay_sum_s": 3000.8,
            "of_that_another_connect_open_s": 900.3,
        }
    }


def test_p2_with_no_connect_has_no_number():
    assert calls.p2(_plans(10_000), [], [])["H10"] == {
        "planned": 1,
        "counted": 0,
        "left_out": {"no connect before the next plan": 1},
        "delay_median_s": None,
        "delay_slowest_s": None,
        "delay_sum_s": None,
        "of_that_another_connect_open_s": None,
    }


def test_p4_the_edges_of_the_record_and_of_an_operation():
    def p4(t, end, *connects):
        got = calls.p4([], list(connects), [{"who": "H10", "t": t, "end": end}], 1000, 9000)
        return list(got.get("H10", {}))

    never, worked = ["presence not asked; connect never called"], ["presence not asked; connect worked"]
    assert p4(1000, 9000) == never and p4(999, 9000) == [] and p4(1000, 9001) == []
    assert p4(5000, 5000) == never
    assert p4(2000, 3000, _connect("H10", 2000, 2100)) == worked
    assert p4(2000, 3000, _connect("H10", 3000, 3100)) == worked
    assert p4(2000, 3000, _connect("H10", 1999, 2100), _connect("H10", 3001, 3100)) == never


def test_p4_an_operation_outside_the_record_does_not_hide_the_next_one():
    ops = [{"who": "H10", "t": 1, "end": 2}, {"who": "H10", "t": 10_000, "end": 1_010_260}]
    assert calls.p4([], [], ops, 1000, 9_000_000) == {
        "H10": {"presence not asked; connect never called": {"operations": 1, "median_s": 1000.3}}
    }


def test_presence_reads_the_last_scan_and_its_edges():
    op = {"t": 100_000}
    yes, late = "yes", "no answer: scan ran past its limit"
    assert calls.presence([_scan(79_000, 80_000)], op) == yes
    assert calls.presence([_scan(79_000, 79_999)], op) == "not asked"
    assert calls.presence([_scan(99_000, 100_000)], op) == yes
    assert calls.presence([_scan(99_000, 100_001)], op) == "not asked"
    assert calls.presence([_scan(90_000, 95_999)], op) == yes
    assert calls.presence([_scan(90_000, 96_000)], op) == late  # 6.0 s is the limit itself
    assert calls.presence([_scan(97_000, 98_000), _scan(82_000, 92_000)], op) == yes
    assert calls.presence([_scan(82_000, 92_000), _scan(97_000, 98_000)], op) == yes


def test_scan_at_holds_the_start_and_not_the_end():
    scans = [_scan(1000, 2000)]
    assert [calls.scan_at(scans, "hci1", t) for t in (999, 1000, 1999, 2000)] == [False, True, True, False]


def test_p5_counts_each_end_and_moves_the_connect_later_for_a_positive_shift():
    connects = [_connect("Muse", t, t + 100, calls.IN_PROGRESS) for t in (1_000_000, 1_000_500)]
    got = calls.p5([_scan(1_299_000, 1_302_000)], connects, [])
    assert got["connects"] == {"scan running": {}, "scan not known": {}, "no scan": {"InProgress": 2}}
    assert got["in_progress_with_scan_shifted"] == [0, 0, 2, 0]


NOT_READY = "org.bluez.Error.NotReady"


@pytest.mark.parametrize(
    ("stops", "end", "running", "unknown", "refused"),
    [
        ([(500, 0.1, None)], 500, 1, 0, {}),
        ([(500, 0.1, NOT_READY)], None, 0, 2, {"NotReady": 1}),
        ([(500, 0.1, NOT_READY), (900, 0.1, None)], 900, 2, 0, {"NotReady": 1}),
        ([(500, None, None), (900, 0.1, None)], 900, 2, 0, {}),  # a stop with no reply is not an accepted stop
        ([], None, 0, 2, {}),
    ],
)
def test_p5_only_an_accepted_stop_ends_a_scan(stops, end, running, unknown, refused):
    """A scan starts at 100 s, and two connects fail with `InProgress`, at 300 s and at 700 s."""
    calls_ = [(100, "StartDiscovery", None, 0.1, None)]
    calls_ += [(t, "Connect", "Muse", 1, calls.IN_PROGRESS) for t in (300, 700)]
    calls_ += [(t, "StopDiscovery", None, secs, err) for t, secs, err in stops]
    scans, connects, bad_stops = calls.spans(_rows(*sorted(calls_, key=lambda c: c[0])))
    assert scans[0]["end"] == (end and BASE + end * 1000)
    got = calls.p5(scans, connects, bad_stops)
    count = {k: sum(v.values()) for k, v in got["connects"].items()}
    assert count == {"scan running": running, "scan not known": unknown, "no scan": 2 - running - unknown}
    assert (got["in_progress_with_scan"], got["in_progress_scan_not_known"]) == (running, unknown)
    assert got["scan_stops_refused"] == refused


def test_p5_the_not_known_group_ends_at_the_next_scan_start_on_the_same_radio():
    other = {**_scan(2000, 2100), "hci": "hci2"}
    not_a_start = [_scan(2500, 2501, calls.IN_PROGRESS), _scan(2600, 2700, passive=True)]
    scans = [_scan(1000, None), other, *not_a_start, _scan(3000, 3500), _scan(9000, 9100)]
    connects = [_connect("Muse", t, t + 1) for t in (999, 1000, 2999, 3000, 3500)]
    assert calls.p5(scans, connects, [])["connects"] == {
        "scan running": {"worked": 1},
        "scan not known": {"worked": 2},
        "no scan": {"worked": 2},
    }


def test_p5_the_shifted_counts_have_the_not_known_group_too():
    connects = [_connect("Muse", 1_000_000, 1_000_100, calls.IN_PROGRESS)]
    got = calls.p5([_scan(1_200_000, None)], connects, [])
    assert got["in_progress_scan_not_known_shifted"] == [0, 0, 1, 1]
    assert got["in_progress_with_scan_shifted"] == [0, 0, 0, 0]


def test_a_refused_stop_with_no_scan_is_counted_and_opens_nothing():
    rows = _rows((10, "StopDiscovery", None, 0.1, NOT_READY), (20, "UnregisterMonitor", None, None, None))
    assert calls.spans(rows) == ([], [], ["NotReady"])


def test_presence_of_a_scan_with_no_end_counts_from_its_start():
    op, no_end = {"t": 100_000}, "no answer: the scan has no end in the record"
    assert calls.presence([_scan(80_000, None)], op) == no_end
    assert calls.presence([_scan(79_999, None)], op) == "not asked"
    assert calls.presence([_scan(100_000, None)], op) == no_end
    assert calls.presence([_scan(100_001, None)], op) == "not asked"
    assert calls.presence([_scan(97_000, 98_000), _scan(90_000, None)], op) == "yes"
    assert calls.presence([_scan(90_000, 91_000), _scan(97_000, None)], op) == no_end


@pytest.mark.parametrize(
    ("spec", "want"),
    [
        ([(98, NOT_READY)], "no answer: the scan has no end in the record"),
        ([(98, NOT_READY), (110, None)], "no answer: the scan has no end in the record"),
        ([(98, NOT_READY), (101, NOT_READY), (110, None)], "no answer: the scan has no end in the record"),
        ([(100, NOT_READY), (110, None)], "no answer: the scan has no end in the record"),
        ([(100.001, NOT_READY), (110, None)], "not asked"),
        ([(97, NOT_READY), (98, NOT_READY), (99, None)], "yes"),
        ([(98, NOT_READY), (100, None)], "yes"),
    ],
)
def test_presence_after_a_refused_stop(spec, want):
    """The scan starts 5 s before the operation. The probe asked, and a refused stop gives no answer."""
    stops = [(t, "StopDiscovery", None, 0.0005, err) for t, err in spec]
    scans, _, _ = calls.spans(_rows((95, "StartDiscovery", None, 0.1, None), *stops))
    assert calls.presence(scans, {"t": BASE + 100_000}) == want


def test_the_report_holds_the_refused_stops():
    rows = _rows((10, "StartDiscovery", None, 0.1, None), (16, "StopDiscovery", None, 0.1, NOT_READY))
    assert calls.report(rows, ["x"], {})["P5_scan_against_connect"]["scan_stops_refused"] == {"NotReady": 1}


def test_the_whole_report():
    """0.75 h from the first row to the last; the daemon started at each end of it."""
    end = BASE + 2_700_000
    rows = _rows((10, "Connect", "Polar H10", 1, None)) + [_retry("Polar H10", 8)]
    rows += [
        {"k": "unread"},
        {"k": "unread"},
        {"k": "unread"},
        {"k": "no-status", "t": BASE + 1},
        {"k": "stop", "t": end},
    ]
    start = "systemd[1]: Started tepna-capture.service - x"
    log = [_log(-1, start), _log(0, start), _log(9, start), _log(2700, start), _log(2701, start)]
    assert calls.report(rows, log, {}) == {
        "hours": 0.8,
        "ended_cleanly": True,
        "unread_messages": 3,
        "status_not_read": 1,
        "daemon_starts": 3,
        "scans": 0,
        "connects": 1,
        "P2_delay_after_planned_retry": {
            "Polar H10": {
                "planned": 1,
                "counted": 0,
                "left_out": {"the daemon started in between": 1},
                "delay_median_s": None,
                "delay_slowest_s": None,
                "delay_sum_s": None,
                "of_that_another_connect_open_s": None,
            }
        },
        "P4_offline_operations": {},
        "P5_scan_against_connect": {
            "connects": {"scan running": {}, "scan not known": {}, "no scan": {"worked": 1}},
            "in_progress": 0,
            "in_progress_with_scan": 0,
            "in_progress_scan_not_known": 0,
            "in_progress_with_scan_shifted": [0, 0, 0, 0],
            "in_progress_scan_not_known_shifted": [0, 0, 0, 0],
            "scan_starts_refused": {},
            "scan_stops_refused": {},
            "scans_without_an_end": 0,
        },
    }


# the command line of the record


def test_the_commands_word_for_word():
    q = shlex.quote
    matches = [
        "--match=type='method_call',interface='org.bluez.Adapter1'",
        "--match=type='method_call',interface='org.bluez.Device1'",
        "--match=type='method_call',interface='org.bluez.AdvertisementMonitorManager1'",
        "--match=type='method_return',sender='org.bluez'",
        "--match=type='error',sender='org.bluez'",
    ]
    pipe = (
        "timeout 7200 busctl --system --json=short " + " ".join(q(m) for m in matches) + " monitor"
        " | runuser -u vigil -- /venv/python '/my app/probe_bluez_calls.py' record --out '/tmp/a b/calls.jsonl'"
    )
    assert calls.commands(2.0, "/tmp/a b", "vigil", "/my app", "/venv/python").split("\n") == [
        "# 1 · start. It ends by itself; it does not touch the daemon.",
        "mkdir -p '/tmp/a b'",
        "sudo systemd-run --unit=tepna-bluez-calls --collect --nice=19 -p MemoryMax=200M"
        " -p RuntimeMaxSec=7260 /bin/sh -c " + q(pipe),
        "",
        "# 2 · look at it, or end it early",
        "systemctl status tepna-bluez-calls; wc -l '/tmp/a b/calls.jsonl'",
        "sudo systemctl stop tepna-bluez-calls",
        "",
        "# 3 · after the end: the report",
        "journalctl -u tepna-capture -o short-unix --no-pager --since '-26 hours'"
        " | grep -E 'offline-recording op|offline op finished|Started tepna-capture'"
        " | /venv/python '/my app/probe_bluez_calls.py' report --rows '/tmp/a b/calls.jsonl'",
    ]


def test_the_record_command_line_and_its_defaults(tmp_path, monkeypatch, status_file, capsys, encodings):
    assert calls.main(["commands", "--dir", "/tmp/x"]) == 0
    assert "timeout 259200 busctl" in capsys.readouterr().out  # 72 h
    monkeypatch.setattr(box, "STATUS_PATH", status_file)
    rows, asked = tmp_path / "calls.jsonl", []
    kept = _rows((10, "Connect", "Polar H10", 1, None))

    def fake_record(_fd, path, out):
        asked.append(path)
        out.write("".join(json.dumps(r) + "\n" for r in kept))
        return 1

    monkeypatch.setattr(calls, "record", fake_record)
    monkeypatch.setattr(calls.sys, "stdin", types.SimpleNamespace(fileno=lambda: -1, buffer=io.BytesIO(b"x\n")))
    encodings.clear()
    assert calls.main(["record", "--out", str(rows)]) == 0
    assert asked == [status_file] and encodings == {"calls.jsonl": "utf-8"}
    encodings.clear()
    assert calls.main(["report", "--rows", str(rows)]) == 0
    assert encodings == {"calls.jsonl": "utf-8", "status.json": "utf-8"}
    want = calls.report(kept, ["x"], {})
    assert capsys.readouterr().out == json.dumps(want, indent=2) + "\n"


def test_the_record_command_line_names_what_is_missing(capsys):
    missing = "the following arguments are required: "
    assert _refused_words(capsys, calls.main, []) == missing + "verb"
    assert _refused_words(capsys, calls.main, ["commands"]) == missing + "--dir"
    assert _refused_words(capsys, calls.main, ["record"]) == missing + "--out"
    assert _refused_words(capsys, calls.main, ["report"]) == missing + "--rows"
    said = _help(capsys, calls.main)
    for words in (
        "P2, P4, P5: a passive record of the BlueZ calls",
        "print the commands for the owner; run nothing",
        "read `busctl monitor` from stdin",
    ):
        assert words in said


# the list for each tool: flags, output files, exit codes, self-test

PROBES = [(p1, 48), (p3, 48), (calls, 69)]


@pytest.mark.parametrize("probe, n", PROBES)
def test_the_self_test_prints_its_count_and_touches_no_radio(monkeypatch, capsys, probe, n):
    monkeypatch.setattr(asyncio, "run", None)
    monkeypatch.setattr(sys, "argv", ["probe", "--selftest"])
    assert probe.main() == 0
    assert capsys.readouterr().out == f"selftest: {n} legs, 0 red\n"


def test_a_red_leg_or_no_leg_fails_the_self_test(capsys):
    assert box.selftest([("good", True), ("bad", False)]) == 1
    assert capsys.readouterr().out == "RED: bad\nselftest: 2 legs, 1 red\n"
    assert box.selftest([]) == 1


@pytest.mark.parametrize("probe", [p1, p3])
def test_an_output_that_exists_stays_and_no_radio_starts(free, monkeypatch, tmp_path, status_file, capsys, probe):
    monkeypatch.setattr(probe, "run", None)
    out = tmp_path / "old.json"
    out.write_text("old")
    args = ["--sensor", "H10"] if probe is p1 else P3_ARGS
    args = [*args, "--status", status_file, "--out"]
    assert probe.main([*args, str(out)]) == 2
    assert out.read_text() == "old" and "exists. Give another name, or --replace" in capsys.readouterr().err
    assert probe.main([*args, str(tmp_path / "gone" / "x.json")]) == 2
    assert "does not exist" in capsys.readouterr().err


def test_replace_writes_over_the_old_result_and_the_input_is_named(free, monkeypatch, tmp_path, status_file, capsys):
    (tmp_path / "p1.json").write_text("old")
    rc, v = _p1(monkeypatch, tmp_path, status_file, {"Polar H10": [1.0] * 4}, "--replace")
    assert rc == 0 and v["status"] == "PASS"
    assert capsys.readouterr().out.startswith(f"input: {status_file}, 1 of its 3 sensors\n")
    rc, v = _p3(monkeypatch, tmp_path, status_file, _Radio(), "--max-rounds", "1")
    assert rc == 2 and v["status"] == "UNDERPOWERED"  # a run that did not finish is no pass and no fail
    assert capsys.readouterr().out.startswith(f"input: {status_file}, 2 of its 3 sensors\n")


def test_an_abbreviated_flag_and_a_value_out_of_range_are_refused(capsys):
    for bad in (["--max", "3"], ["--max-min", "nan"], ["--max-min", "-1"], ["--scans", "0"]):
        with pytest.raises(SystemExit) as e:
            p1.main(["--sensor", "H10", "--out", "x", *bad])
        assert e.value.code == 2
    assert box.amount("0") == 0 and box.count("1") == 1
    assert "Exit codes: 0 pass, 1 fail" in _help(capsys, p1.main)


def test_refuses_and_raises_tell_a_refusal_from_each_other_end(capsys):
    def refuse():
        raise ValueError("a")

    assert probe_legs.refuses(lambda _a: sys.exit(2), []) is True
    assert probe_legs.refuses(lambda _a: sys.exit(1), []) is False
    assert probe_legs.refuses(lambda _a: None, []) is False
    assert probe_legs.raises(lambda: None) is False
    assert probe_legs.raises(refuse, "a") is True
    assert probe_legs.raises(refuse, "b") is False  # another reason is no pass
    assert probe_legs.refuses(p1.arguments, []) and capsys.readouterr().err == ""  # the self-test prints legs only


def test_a_record_with_no_message_and_a_report_with_no_input_are_no_pass(tmp_path, monkeypatch, status_file, capsys):
    monkeypatch.setattr(calls, "record", lambda *_a: 0)
    monkeypatch.setattr(calls.sys, "stdin", types.SimpleNamespace(fileno=lambda: -1, buffer=io.BytesIO(b"")))
    rows = tmp_path / "calls.jsonl"
    assert calls.main(["record", "--out", str(rows), "--status", status_file]) == 2
    assert capsys.readouterr().err == "input: the bus monitor on stdin, 0 messages\n"
    report = ["report", "--rows", str(rows), "--status", status_file]
    assert calls.main(report) == 2
    assert "the record is empty" in capsys.readouterr().err
    one = _rows((10, "Connect", "Polar H10", 1, None))
    rows.write_text("".join(json.dumps(r) + "\n" for r in one) + '{"k": "ca')
    assert calls.main(report) == 2
    said = capsys.readouterr()
    assert said.out == "" and "the journal on stdin is empty" in said.err
    assert f"input: {rows}, 3 rows, 1 torn; journal, 0 lines" in said.err
    with pytest.raises(ValueError, match="no scan and no connect"):
        calls.report([{"k": "begin", "t": BASE}], ["x"], {})


@pytest.mark.parametrize("text", ["null", "[]", '{"devices": {"Polar H10": null}}', '{"adapter_hci": []}'])
def test_a_status_of_another_shape_is_a_refusal_in_each_reader(tmp_path, monkeypatch, free, capsys, text):
    bad = tmp_path / "status.json"
    bad.write_text(text)
    out = str(tmp_path / "o.json")
    pair = ["--a", "H10", "--a-radio", "hci0", "--b", "Sense", "--b-radio", "hci1"]
    assert p1.main(["--sensor", "H10", "--status", str(bad), "--out", out]) == 2
    assert p3.main([*pair, "--status", str(bad), "--out", out]) == 2
    rows = tmp_path / "calls.jsonl"
    rows.write_text("")
    monkeypatch.setattr(calls.sys, "stdin", types.SimpleNamespace(buffer=io.BytesIO(b"x")))
    assert calls.main(["report", "--rows", str(rows), "--status", str(bad)]) == 2
    assert capsys.readouterr().err.count("cannot use the status file") == 3


def test_a_status_of_another_shape_does_not_end_the_recorder(tmp_path, few_looks):
    bad = tmp_path / "status.json"
    bad.write_text('{"devices": {"Polar H10": {"retry": {"why": "x"}}}}')
    r, w = os.pipe()
    os.close(w)
    out = io.StringIO()
    assert calls.record(r, str(bad), out) == 0
    os.close(r)
    assert [json.loads(x)["k"] for x in out.getvalue().splitlines()] == ["begin", "no-status", "stop"]


def test_one_sensor_with_two_names_and_an_output_that_cannot_be_written_are_refused(
    tmp_path, monkeypatch, free, status_file, capsys
):
    monkeypatch.setattr(p1, "run", None)  # a run would stop the test with an error
    base = ["--status", status_file, "--sensor", "H10"]
    assert p1.main([*base, "--sensor", "Polar H", "--out", str(tmp_path / "o")]) == 2
    assert "two names fit one sensor: Polar H10" in capsys.readouterr().err
    assert p1.main([*base, "--out", str(tmp_path), "--replace"]) == 2
    assert "is not a file" in capsys.readouterr().err
    monkeypatch.setattr(box.os, "access", lambda *_a: False)
    assert (
        box.taken(str(tmp_path / "o"), False, box.os.access)
        == f"the folder of {tmp_path / 'o'} has no write permission"
    )


def test_a_record_of_no_time_is_refused(capsys):
    with pytest.raises(SystemExit) as e:
        calls.main(["commands", "--hours", "0", "--dir", "/tmp/a"])
    assert e.value.code == 2 and "timeout" not in capsys.readouterr().out


def test_a_time_limit_starts_at_one_whole_second():
    assert calls.hours("0.0003") == 0.0003  # 1.08 s
    assert probe_legs.raises(lambda: calls.hours("0.00027774"))  # 0.99986 s


def test_the_recorder_counts_the_messages_that_it_could_read(tmp_path, few_looks):
    r, w = os.pipe()
    text = [bus_call(1000, 4, "Connect", _dev(H10), calls.DEVICE), bus_reply(1200, 4), "no message"]
    os.write(w, ("\n".join(text) + "\n").encode())
    os.close(w)
    assert calls.record(r, str(tmp_path / "gone"), io.StringIO()) == 2
    os.close(r)


def test_the_folder_must_permit_a_write_and_an_entry(tmp_path):
    asked = []
    assert box.taken(str(tmp_path / "o"), False, lambda *a: asked.append(a) or True) is None
    assert asked == [(str(tmp_path), os.W_OK | os.X_OK)]


def test_refuses_hands_over_the_arguments():
    def parse(argv):
        sys.exit(2 if argv == ["x"] else 0)

    assert probe_legs.refuses(parse, ["x"]) and not probe_legs.refuses(parse, [])


@pytest.mark.parametrize("probe", [p1, p3])
def test_the_help_names_replace(capsys, probe):
    assert "write over an existing result file" in _help(capsys, probe.main)


def test_a_label_loses_a_serial_number_in_lower_case_also_and_keeps_a_model_number():
    assert box.label("Polar H10 0123abcd") == "Polar H10"  # a made-up serial number, lower case
    assert box.label("Polar H10 0123ABCD") == "Polar H10"  # the control, upper case as before
    assert box.label("  Polar H10 0a1B2c  ") == "Polar H10"
    assert box.label("Ring 1234") == "Ring 1234"  # 4 digits can be a model number
    assert box.label("Ring 12345") == "Ring 12345"  # the limit is 6
