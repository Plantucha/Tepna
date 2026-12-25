# tepna-capture — tests/test_find_before_connect.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A Polar or the Muse is looked for with a short scan under the connect lock, before the connect.

Four conditions hold the step safe (board #24983): the lock time is short and fixed; a scan that cannot
answer is not "absent"; no scan runs for a linked sensor; a sensor that the scan misses still gets a connect."""

import asyncio
import contextlib
import logging
import sys
import types

import pytest

import blestats
import bonding
import capture

ADDR = "AA:BB:CC:DD:EE:01"
_REAL_FIND = capture._find_sensor  # the suite replaces it for each test (conftest)


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setattr(capture, "_find_sensor", _REAL_FIND)
    monkeypatch.setattr(capture, "_CONNECT_LOCK", asyncio.Lock())
    monkeypatch.setattr(capture, "STATUS", {"devices": {}})
    blestats.reset()
    yield
    blestats.reset()


def _bluez(monkeypatch, answer="Connected: no"):
    asked = []

    async def btctl(script, timeout=None):
        asked.append(script)
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(bonding, "_btctl", btctl)
    return asked


def _air(monkeypatch, *answers):
    """The scan gives these answers in order, and the last one from then on."""
    calls = []

    async def on_air(addr, budget, adapter=None):
        calls.append((addr, budget, adapter))
        return answers[min(len(calls), len(answers)) - 1]

    monkeypatch.setattr(capture, "_device_on_air", on_air)
    return calls


def _links(monkeypatch, fail=None):
    made = []

    @contextlib.asynccontextmanager
    async def connect(addr, adapter=None):
        made.append((addr, adapter))
        if fail is not None:
            raise fail
        yield "client"

    monkeypatch.setattr(capture, "_connect", connect)
    return made


def _try(adapter=None):
    async def go():
        async with capture._connect_found(ADDR, adapter=adapter) as c:
            return c

    try:
        return asyncio.run(go())
    except Exception as e:
        return type(e).__name__


def _ops(op):
    return blestats.attempts(op, ADDR), blestats.successes(op, ADDR), blestats.failures(op, ADDR)


# ── condition 1: the scan holds the lock, for a short fixed time ────────────────────────────────────
def test_the_scan_time_is_six_seconds_until_a_measurement_changes_it(monkeypatch):
    _bluez(monkeypatch)
    calls = _air(monkeypatch, True)
    made = _links(monkeypatch)
    assert _try(adapter="ub500") == "client"
    assert made == [(ADDR, "ub500")]
    assert calls == [(ADDR, 6.0, "ub500")], "one scan, of the fixed time, on the radio of this device"


def _scanner(monkeypatch, find):
    async def hci(spec=None):
        return {"ub500": "hci1", None: "hci0"}[spec]

    monkeypatch.setattr(capture, "adapter_hci", hci)
    fake = types.SimpleNamespace(BleakScanner=types.SimpleNamespace(find_device_by_address=find))
    monkeypatch.setitem(sys.modules, "bleak", fake)


def test_the_scan_waits_for_a_connect_of_another_sensor_and_holds_the_lock(monkeypatch):
    seen = []

    async def find(addr, timeout=None, adapter=None):
        seen.append((capture._CONNECT_LOCK.locked(), adapter))
        return object()

    _scanner(monkeypatch, find)

    async def go():
        async with capture._CONNECT_LOCK:  # the connect of another sensor
            t = asyncio.ensure_future(capture._device_on_air(ADDR, 0.05, "ub500"))
            for _ in range(5):
                await asyncio.sleep(0)
            during = list(seen)
        return during, await t, capture._CONNECT_LOCK.locked()

    assert asyncio.run(go()) == ([], True, False)
    assert seen == [(True, "hci1")]


def test_a_scan_that_never_ends_gives_the_lock_back_and_no_answer(monkeypatch):
    limits = []

    async def find(addr, timeout=None, adapter=None):
        await asyncio.Event().wait()

    async def wait_for(aw, timeout):
        limits.append(timeout)
        aw.close()
        raise asyncio.TimeoutError

    _scanner(monkeypatch, find)
    monkeypatch.setattr(capture.asyncio, "wait_for", wait_for)

    async def go():
        return await capture._device_on_air(ADDR, capture._FIND_SCAN_S), capture._CONNECT_LOCK.locked()

    assert asyncio.run(go()) == (None, False)
    assert limits == [9.0], "the longest hold of the lock by one scan"


# ── condition 2: no answer is not "absent" ──────────────────────────────────────────────────────────
def test_a_scan_that_cannot_answer_connects_as_before(monkeypatch):
    _bluez(monkeypatch)
    _air(monkeypatch, False, None)
    made = _links(monkeypatch)
    assert _try() == "BleakDeviceNotFoundError"
    assert _try() == "client"
    assert made == [(ADDR, None)]
    assert _ops("scan") == (2, 0, {"BleakDeviceNotFoundError": 1, "unanswered": 1})
    assert ADDR not in capture._FIND_EMPTY, "the sequence of empty scans ended"


# ── condition 3: no scan for a linked sensor ────────────────────────────────────────────────────────
@pytest.mark.parametrize("holder", ["bluez", "daemon"])
def test_a_linked_sensor_is_never_scanned_for(monkeypatch, holder):
    asked = _bluez(monkeypatch, "Connected: yes" if holder == "bluez" else "Connected: no")
    if holder == "daemon":
        capture.STATUS["devices"]["H10"] = {"address": ADDR, "connected": True}
    calls = _air(monkeypatch, False)
    made = _links(monkeypatch)
    assert _try() == "client"
    assert calls == [] and made == [(ADDR, None)]
    assert len(asked) == (1 if holder == "bluez" else 0)


@pytest.mark.parametrize("status", [{"address": ADDR, "connected": False}, {"address": "other", "connected": True}])
@pytest.mark.parametrize("answer", [None, "Connected: no", RuntimeError("no bus")])
def test_a_sensor_with_no_known_link_is_scanned_for(monkeypatch, status, answer):
    capture.STATUS["devices"]["H10"] = status
    _bluez(monkeypatch, answer)
    calls = _air(monkeypatch, False)
    made = _links(monkeypatch)
    assert _try() == "BleakDeviceNotFoundError"
    assert len(calls) == 1 and made == []


# ── condition 4: a sensor that the scan misses still gets a connect ─────────────────────────────────
def test_after_five_empty_scans_one_full_connect_goes_with_no_scan(monkeypatch, caplog):
    _bluez(monkeypatch)
    calls = _air(monkeypatch, False)
    made = _links(monkeypatch)
    with caplog.at_level(logging.INFO):
        got = [_try() for _ in range(12)]
    absent = "BleakDeviceNotFoundError"
    assert got == ([absent] * 5 + ["client"]) * 2
    assert len(calls) == 10 and len(made) == 2
    assert _ops("connect_unseen") == (2, 2, {})
    said = [m for m in caplog.messages if "full connect" in m]
    assert said[0] == f"{ADDR}: 5 empty scans in sequence; full connect with no scan (number 1)"
    assert sum("reached a sensor that 5 scans did not see" in m for m in said) == 2


def test_the_log_counts_the_full_connects_and_does_not_flood(monkeypatch, caplog):
    monkeypatch.setattr(capture, "_FIND_EMPTY_LIMIT", 0)
    _links(monkeypatch, fail=OSError("no such device"))

    async def always(addr, adapter=None):
        return 5

    monkeypatch.setattr(capture, "_find_sensor", always)
    with caplog.at_level(logging.INFO):
        assert {_try() for _ in range(20)} == {"OSError"}
    assert [m.rsplit(" ", 1)[1] for m in caplog.messages if "full connect" in m] == ["1)", "10)", "20)"]
    assert _ops("connect_unseen") == (20, 0, {"OSError": 20})


def test_a_sensor_that_is_seen_starts_the_sequence_again(monkeypatch):
    _bluez(monkeypatch)
    _air(monkeypatch, False, False, False, False, True, False)
    made = _links(monkeypatch)
    got = [_try() for _ in range(10)]
    assert got[4] == "client" and got[5:] == ["BleakDeviceNotFoundError"] * 5
    assert len(made) == 1
    assert _ops("connect_unseen") == (0, 0, {}), "a seen sensor is a usual connect"


def test_an_error_inside_the_session_is_not_a_failed_full_connect(monkeypatch):
    _links(monkeypatch)

    async def always(addr, adapter=None):
        return 5

    monkeypatch.setattr(capture, "_find_sensor", always)

    async def go():
        async with capture._connect_found(ADDR):
            raise ValueError("in the session")

    with pytest.raises(ValueError, match="in the session"):
        asyncio.run(go())
    assert _ops("connect_unseen") == (1, 1, {})


def test_a_failed_presence_scan_is_in_the_journal_with_its_count_for_each_sensor(monkeypatch, caplog):
    """An absent sensor and a failed scan are two facts, and at debug level the journal showed neither."""
    import bleak

    async def answer(address, timeout, **kw):
        if address == "QUIET":
            return None
        raise OSError("scan refused")

    async def no_adapter(*a):
        return None

    monkeypatch.setattr(bleak.BleakScanner, "find_device_by_address", answer)
    monkeypatch.setattr(capture, "adapter_hci", no_adapter)
    with caplog.at_level("INFO", logger=capture.log.name):
        answers = [asyncio.run(capture._device_on_air(a, 0.05)) for a in ("ONE", "ONE", "TWO", "QUIET")]
    assert answers == [None, None, None, False]
    tail = "since the start; this does not say it is absent"
    assert [(r.levelname, r.getMessage()) for r in caplog.records if "presence scan" in r.getMessage()] == [
        ("INFO", f"presence scan for ONE failed (OSError('scan refused')) — 1 {tail}"),
        ("INFO", f"presence scan for ONE failed (OSError('scan refused')) — 2 {tail}"),
        ("INFO", f"presence scan for TWO failed (OSError('scan refused')) — 1 {tail}"),
    ], "an empty scan is an answer, so it writes no such line"
