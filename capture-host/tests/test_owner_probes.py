# tepna-capture — tests/test_owner_probes.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The owner-run probes of CAPTURE-DEVICE-CONTRACT-2026-12-24 §6 (P1 to P5). No test here uses a radio or a
# bus: the scanner and the client are made up, and the bus lines have the shape that `busctl monitor
# --json=short` of systemd 261 printed for a made-up BlueZ on a private bus. Each address is made up.

import asyncio
import datetime as dt
import importlib.util
import io
import json
import os
import sys

import probe_bluez_calls as calls
import probe_box as box
import probe_find_time as p1
import probe_two_radios as p3
import pytest
from _srcscan import module_source

H10, VERITY, RING = "AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02", "AA:BB:CC:DD:EE:03"
RADIO, SPARE = "AA:BB:CC:DD:E0:10", "AA:BB:CC:DD:E0:11"
NOON = dt.datetime(2026, 12, 25, 12, 0)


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


def test_first_answer_takes_only_the_address_it_asked_for(monkeypatch):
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


def _p3(monkeypatch, tmp_path, status_file, radio, *more):
    async def yield_only(_s, real=asyncio.tasks.sleep):
        await real(0)

    monkeypatch.setattr(p3.asyncio, "sleep", yield_only)
    monkeypatch.setattr(p3, "BleakScanner", radio)
    monkeypatch.setattr(p3, "BleakClient", radio.client)
    out = tmp_path / "p3.json"
    base = ["--a", "H10", "--a-radio", "hci1", "--b", "Verity", "--b-radio", "hci2"]
    rc = p3.main([*base, "--status", status_file, "--out", str(out), *more])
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
    assert waits[0] == 60.0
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
    _, connects = calls.spans(rows)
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


def test_record_and_report_from_the_command_line(tmp_path, monkeypatch, status_file, capsys):
    rows = tmp_path / "calls.jsonl"
    r, w = os.pipe()
    os.write(w, (bus_call(1000, 4, "Connect", _dev(H10), calls.DEVICE) + "\n").encode())
    os.close(w)
    with os.fdopen(r) as pipe:
        monkeypatch.setattr(calls.sys, "stdin", pipe)
        args = ["record", "--out", str(rows), "--status", status_file]
        assert calls.main(args) == 0
        with pytest.raises(FileExistsError):
            calls.main(args)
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
