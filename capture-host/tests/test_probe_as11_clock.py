# tepna-capture — tests/test_probe_as11_clock.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Covers run_clock's orchestration with every hardware seam injected: connect / establish / cipher /
# get_date_time / host_epoch (UTC) / sleep / sidecar. The bleak edges (_connect, _default_sidecar, main)
# are the pragma'd I/O; establish + get_date_time are covered in test_as11_pull.

import asyncio
import datetime

import pytest

import as11_pull
import probe_as11_clock as probe

CREDS = {"masterPairKey": "00ff", "clientId": "c1", "ble_addr": "AA:BB"}
BASE = 1787606080  # a whole-second UTC epoch


def _run(coro):
    return asyncio.run(coro)


class _Sidecar:
    def __init__(self, _path):
        self.rows = []
        self.closed = False

    def write(self, host_wall, host_epoch, device_iso, device_epoch, offset):
        self.rows.append((host_wall, host_epoch, device_iso, device_epoch, offset))

    def close(self):
        self.closed = True


def _seams(calls):
    async def connect():
        async def write(_f):
            return None

        async def recv():
            return (0, b"")

        async def disconnect():
            calls.append("disconnect")

        return write, recv, disconnect

    async def establish(_pk, _cid, _w, _r):
        return b"session-key"

    def cipher_factory(_key):
        return (lambda x: x), (lambda x: x)

    return connect, establish, cipher_factory


def _epochs(start, step_s):
    t = {"s": start}

    def host_epoch():
        cur = t["s"]
        t["s"] = cur + step_s
        return float(cur)

    return host_epoch


def _read_epochs(start, step_s, read_s=0.0):
    """The host clock of a run of reads: one value before each read and one value `read_s` after it."""
    t = {"n": 0}

    def host_epoch():
        n = t["n"]
        t["n"] = n + 1
        return float(start + step_s * (n // 2) + read_s * (n % 2))

    return host_epoch


def _device_iso(host_s, ahead_s):
    """The device stamp the AS11 would return: host time + `ahead_s` (device runs fast), UTC-labelled."""
    return datetime.datetime.fromtimestamp(host_s + ahead_s, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


_SLEEPS = {"n": 0}
SLEEP_CAP = 50


@pytest.fixture(autouse=True)
def _fresh_sleep_count():
    _SLEEPS["n"] = 0


async def _no_sleep(_s):
    """No wait. It also bounds the read loop: a loop that does not stop at its count fails here,
    where an unbounded loop would only run until the time cap of the gate."""
    _SLEEPS["n"] += 1
    assert _SLEEPS["n"] <= SLEEP_CAP, "run_clock did not stop at its count"


def test_run_clock_collects_anchors_and_reports_offset():
    calls = []
    connect, establish, cipher_factory = _seams(calls)
    sidecars = {}

    def make_sidecar(path):
        sc = _Sidecar(path)
        sidecars["sc"] = sc
        return sc

    # device runs 21 min (1260 s) ahead of UTC, flat → a real minute
    isos = iter([_device_iso(BASE + 30 * i, 1260) for i in range(3)])

    async def get_date_time(_w, _r, _s, _u):
        return next(isos)

    result = _run(
        probe.run_clock(
            connect=connect,
            creds=CREDS,
            out_path="AS11CLOCK.csv",
            interval_s=30.0,
            count=3,
            make_sidecar=make_sidecar,
            establish=establish,
            cipher_factory=cipher_factory,
            get_date_time=get_date_time,
            host_epoch=_read_epochs(BASE, 30),
            sleep=_no_sleep,
        )
    )
    assert result["ok"] is True
    assert round(result["offset_min"], 1) == -21.0  # device ahead of UTC → host−device negative
    assert result["minute_is_real"] is True
    assert result["ppm_floor"] == 16.67, "a read that takes no time leaves the millisecond of the device"
    assert sidecars["sc"].rows and sidecars["sc"].closed is True
    assert calls == ["disconnect"]


def test_run_clock_failed_read_writes_blank_and_skips_anchor():
    calls = []
    connect, establish, cipher_factory = _seams(calls)

    async def get_date_time(*_a):
        raise as11_pull.As11Error("no reply")

    sc = _Sidecar("x")
    result = _run(
        probe.run_clock(
            connect=connect,
            creds=CREDS,
            out_path="x",
            interval_s=1.0,
            count=1,
            make_sidecar=lambda _p: sc,
            establish=establish,
            cipher_factory=cipher_factory,
            get_date_time=get_date_time,
            host_epoch=_epochs(BASE, 30),
            sleep=_no_sleep,
        )
    )
    assert result["ok"] is False and result["reason"] == "too-few"  # no anchor collected
    assert len(sc.rows) == 1
    assert sc.rows[0][2] is None and sc.rows[0][4] is None  # device_iso + offset blank


def test_run_clock_count_none_until_interrupted():
    calls = []
    connect, establish, cipher_factory = _seams(calls)

    async def get_date_time(*_a):
        return "2026-08-25T01:35:00Z"

    async def sleep_boom(_s):
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        _run(
            probe.run_clock(
                connect=connect,
                creds=CREDS,
                out_path="x",
                interval_s=1.0,
                count=None,
                make_sidecar=lambda _p: _Sidecar(_p),
                establish=establish,
                cipher_factory=cipher_factory,
                get_date_time=get_date_time,
                host_epoch=_epochs(BASE, 30),
                sleep=sleep_boom,
            )
        )
    assert calls == ["disconnect"]


def test_run_clock_sidecar_none_when_establish_fails():
    calls = []
    connect, _establish, cipher_factory = _seams(calls)

    async def bad_establish(*_a):
        raise as11_pull.As11Error("handshake failed")

    with pytest.raises(as11_pull.As11Error):
        _run(
            probe.run_clock(
                connect=connect,
                creds=CREDS,
                out_path="x",
                interval_s=1.0,
                count=1,
                establish=bad_establish,
                cipher_factory=cipher_factory,
                get_date_time=lambda *_a: None,
                host_epoch=_epochs(BASE, 30),
                sleep=_no_sleep,
            )
        )
    assert calls == ["disconnect"]


def test_run_clock_journals_the_row_in_UTC_and_hands_every_seam_its_own_argument():
    """ASSERT THE JOURNAL, NOT THE RETURNED SUMMARY (Shrike MUT sweep 2026-12-01, survivors C1-C20).

    `AS11CLOCK.csv` is the durable artifact a later night is re-anchored from, and every column of it
    survived a mutation: the human stamp could print box-local time (C1/C2), the offset column could be
    blank on every row (C13-C15), and each argument of `write` could be dropped (C16-C20). The seam
    arguments were free in the same way: `establish` (C3-C6), `cipher_factory` (C7), the sidecar path
    (C8), `get_date_time` (C9-C12) and the poll interval all reached fakes that read nothing.

    One read of one row, with a fixed host clock, pins all of it."""
    calls = []
    seen = {}
    streams = {}

    async def connect():
        async def write(_f):
            return None

        async def recv():
            return (0, b"")

        async def disconnect():
            calls.append("disconnect")

        streams["write"], streams["recv"] = write, recv
        return write, recv, disconnect

    async def establish(pk, cid, w, r):
        seen["establish"] = (pk, cid, w, r)
        return b"session-key"

    def cipher_factory(key):
        seen["key"] = key
        pair = (lambda x: x), (lambda x: x)
        streams["seal"], streams["unseal"] = pair
        return pair

    async def get_date_time(w, r, s, u):
        seen["get_date_time"] = (w, r, s, u)
        return _device_iso(BASE, 1260)  # the device runs 21 min fast, as the header's example does

    async def sleep(interval):
        assert "slept" not in seen, "a count of 1 is one read and one wait"
        seen["slept"] = interval

    def make_sidecar(path):
        seen["path"] = path
        sc = _Sidecar(path)
        seen["sidecar"] = sc
        return sc

    _run(
        probe.run_clock(
            connect=connect,
            creds=CREDS,
            out_path="AS11CLOCK-probe.csv",
            interval_s=1.5,
            count=1,
            make_sidecar=make_sidecar,
            establish=establish,
            cipher_factory=cipher_factory,
            get_date_time=get_date_time,
            host_epoch=lambda: float(BASE),  # a FIXED host clock, so the row is exact
            sleep=sleep,
        )
    )

    # THE ROW. The human column is UTC with its zone written out: a naive `fromtimestamp(epoch)` would
    # print the box's local wall time and carry no offset, which the module header says misreports by -4 h.
    assert seen["sidecar"].rows == [
        (
            "2026-08-24T21:14:40+00:00",
            float(BASE),
            "2026-08-24T21:35:40Z",
            float(BASE + 1260),
            -1260.0,  # host - device: the device is ahead, so the offset is negative and NEVER null here
        )
    ]
    assert seen["path"] == "AS11CLOCK-probe.csv"  # the sidecar is opened on the path it was given

    # THE SEAM ARGUMENTS, read by the fakes that receive them.
    assert seen["establish"] == (b"\x00\xff", "c1", streams["write"], streams["recv"])
    assert seen["key"] == b"session-key"
    assert seen["get_date_time"] == (streams["write"], streams["recv"], streams["seal"], streams["unseal"])
    assert seen["slept"] == 1.5
    assert calls == ["disconnect"]


def test_run_clock_pairs_the_middle_of_each_read_and_takes_its_floor_from_the_longest_read():
    """Board #19387, U25-1. Each read takes 0.5 s of host time. The device read its clock at the middle."""
    calls = []
    connect, establish, cipher_factory = _seams(calls)
    sc = _Sidecar("x")
    mids = [BASE + 30 * i + 0.25 for i in range(3)]
    isos = iter(
        datetime.datetime.fromtimestamp(m + 1260, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        for m in mids
    )

    async def get_date_time(*_a):
        return next(isos)

    result = _run(
        probe.run_clock(
            connect=connect,
            creds=CREDS,
            out_path="x",
            interval_s=30.0,
            count=3,
            make_sidecar=lambda _p: sc,
            establish=establish,
            cipher_factory=cipher_factory,
            get_date_time=get_date_time,
            host_epoch=_read_epochs(BASE, 30, read_s=0.5),
            sleep=_no_sleep,
        )
    )
    assert [row[1] for row in sc.rows] == mids
    assert [row[4] for row in sc.rows] == [-1260.0, -1260.0, -1260.0]
    assert result["offset_s"] == -1260.0
    # a fit through the anchors can turn 1.5 times as far as a line through two (board #20067)
    assert result["ppm_floor"] == round(1.5 * 0.5 / 60.0 * 1e6, 2)
