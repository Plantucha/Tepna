# tepna-capture — tests/test_cpap_lifecycle.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The live CPAP stream writes its states to disk, and the file tells a stop from a failure (INV2, INV12)."""

import asyncio
import logging

import as11_pull
import cpap_stream as CS
import pytest
from cpap_acq import AcqState, FailureClass
from cpap_lifecycle import FILENAME, HEADER, LiveLifecycle, failure_class
from test_cpap_stream import _ControllerBus, _creds, _idle_devices

LIVE = [
    ("disconnected", "connecting", "start"),
    ("connecting", "connected", "link open"),
    ("connected", "authenticating", "key exchange"),
    ("authenticating", "authenticated", "session key agreed"),
    ("authenticated", "configuring", "stream request"),
    ("configuring", "ready", "stream accepted"),
    ("ready", "live_capturing", "first batch"),
]


def _life(tmp_path):
    ids = iter(("s1", "s2", "s3"))
    ticks = iter(range(100))
    return LiveLifecycle(
        tmp_path / FILENAME, new_id=lambda: next(ids), mono=lambda: float(next(ticks)), wall=lambda: "W"
    )


def _rows(tmp_path, session="s1"):
    lines = (tmp_path / FILENAME).read_text().splitlines()
    assert lines[0] == HEADER and lines.count(HEADER) == 1
    names = HEADER.split(";")
    rows = [dict(zip(names, line.split(";"), strict=True)) for line in lines[1:]]
    assert {r["device"] for r in rows} == {"as11"}
    return [r for r in rows if r["session"] == session]


def _moves(rows):
    return [(r["prev"], r["new"], r["reason"]) for r in rows]


def _connect(closed=None, fails=None):
    async def connect():
        if fails is not None:
            raise fails

        async def disconnect():
            if closed is not None:
                closed.append(1)
            return "closed"

        disconnect.link_down = lambda: "probe"
        return "write", "recv", disconnect

    return connect


def _pump(batches, then=None):
    """A pump on the real seam: it opens the sinks, delivers, and then waits for a stop or raises."""

    async def pump(bus, *_a, should_stop, extra_sinks, **_kw):
        for s in extra_sinks:
            s.open({}, 25.0)
        try:
            for i in range(batches):
                for s in extra_sinks:
                    s.on_batch({"n": i})
            if then is not None:
                raise then
            await should_stop.wait()
            return batches
        finally:
            for s in extra_sinks:
                s.close()

    return pump


def _controller(life, connect, pump):
    return CS.LiveStreamController(
        _ControllerBus(), life.connecting(connect), _creds, _idle_devices, pump=life.watching(pump)
    )


async def _until_done(ctl):
    """Wait for the stream task, and read its exception. A failed task that nobody reads makes asyncio
    write an error line when the collector drops it, which can be in the middle of a later test."""
    task = ctl._task
    while ctl._running():
        await asyncio.sleep(0)
    if task is not None and task.done() and not task.cancelled():
        task.exception()


def test_a_move_before_the_first_session_names_the_device_and_uses_the_given_clocks(tmp_path):
    _life(tmp_path)._to(AcqState.CONNECTING, "start")
    raw = (tmp_path / FILENAME).read_bytes()
    assert raw == (HEADER + "\nW;0.000000;disconnected;connecting;start;as11;;\n").encode()


def _said(caplog):
    """The lines of the lifecycle log only. `caplog` also takes a line that asyncio writes when the
    collector drops the failed task of an EARLIER test, and that line can come at any time."""
    return [r.getMessage() for r in caplog.records if r.name == "tepna.cpap_lifecycle"]


def test_only_the_first_batch_moves_the_state(tmp_path, caplog):
    async def go():
        ctl = _controller(_life(tmp_path), _connect(), _pump(3))
        assert (await ctl.op("start"))["ok"]
        await asyncio.sleep(0.01)
        await ctl.op("stop")

    with caplog.at_level(logging.WARNING, logger="tepna.cpap_lifecycle"):
        asyncio.run(go())
    assert _said(caplog) == []
    assert [m for m in _moves(_rows(tmp_path)) if m[2] in ("stream accepted", "first batch")] == LIVE[-2:]


def test_a_stopped_session_ends_with_a_shutdown_and_a_closed_link(tmp_path):
    closed = []

    async def go():
        ctl = _controller(_life(tmp_path), _connect(closed), _pump(3))
        assert (await ctl.op("start"))["ok"]
        await asyncio.sleep(0.01)
        # Each row is on disk while the stream runs, so a process that dies now leaves `live_capturing`.
        assert _moves(_rows(tmp_path)) == LIVE
        await ctl.op("stop")

    asyncio.run(go())
    rows = _rows(tmp_path)
    assert _moves(rows) == [
        *LIVE,
        ("live_capturing", "shutting_down", "stop request"),
        ("shutting_down", "disconnected", "link closed"),
    ]
    assert closed == [1]
    assert {r["failure"] for r in rows} == {""}
    assert [r["host_monotonic"] for r in rows] == [f"{i}.000000" for i in range(9)]
    assert {r["host_wall"] for r in rows} == {"W"}


def test_a_live_stream_that_breaks_ends_as_interrupted_and_the_next_start_is_a_new_session(tmp_path):
    async def go():
        life = _life(tmp_path)
        ctl = _controller(life, _connect(), _pump(1, then=TimeoutError("no frame from the device")))
        for _ in range(2):
            assert (await ctl.op("start"))["ok"]
            await _until_done(ctl)

    asyncio.run(go())
    for session in ("s1", "s2"):
        rows = _rows(tmp_path, session)
        assert _moves(rows) == [*LIVE, ("live_capturing", "live_interrupted", "TimeoutError")]
        assert rows[-1]["failure"] == "timeout"
    assert "no frame" not in (tmp_path / FILENAME).read_text()


def test_a_fault_before_the_first_batch_is_an_error_and_the_link_closes(tmp_path):
    async def go():
        ctl = _controller(_life(tmp_path), _connect(), _pump(0, then=as11_pull.As11Error("rejected")))
        await ctl.op("start")
        await _until_done(ctl)

    asyncio.run(go())
    rows = _rows(tmp_path)
    assert _moves(rows) == [
        *LIVE[:5],
        ("configuring", "error", "As11Error"),
        ("error", "disconnected", "link closed"),
    ]
    assert [r["failure"] for r in rows[-2:]] == ["protocol_failure", ""]


def test_a_connect_that_fails_is_recorded_and_the_answer_to_the_button_does_not_change(tmp_path):
    class BleakDeviceNotFoundError(Exception):
        pass

    ctl = _controller(_life(tmp_path), _connect(fails=BleakDeviceNotFoundError("x")), _pump(0))
    answer = asyncio.run(ctl.op("start"))
    assert answer["ok"] is False and answer["unreachable"] is True
    rows = _rows(tmp_path)
    assert _moves(rows) == [
        LIVE[0],
        ("connecting", "error", "BleakDeviceNotFoundError"),
        ("error", "disconnected", "link closed"),
    ]
    assert rows[1]["failure"] == "device_unavailable"


def test_a_cancelled_connect_is_recorded_and_the_cancel_goes_up(tmp_path):
    connect = _life(tmp_path).connecting(_connect(fails=asyncio.CancelledError()))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(connect())
    assert _moves(_rows(tmp_path))[1] == ("connecting", "error", "CancelledError")


def test_a_stream_that_ignores_the_stop_is_recorded_as_a_timeout_after_a_stop_request(tmp_path, monkeypatch):
    monkeypatch.setattr(CS, "STOP_GRACE_S", 0.01)

    async def deaf(bus, *_a, should_stop, extra_sinks, **_kw):
        for s in extra_sinks:
            s.open({}, 25.0)
            s.on_batch({})
        await asyncio.sleep(3)  # far past each grace, and an end if no cancel comes

    async def go():
        ctl = _controller(_life(tmp_path), _connect(), deaf)
        await ctl.op("start")
        await asyncio.sleep(0)
        await ctl.op("stop")

    asyncio.run(go())
    last = _rows(tmp_path)[-1]
    assert (last["new"], last["reason"], last["failure"]) == (
        "live_interrupted",
        "CancelledError after a stop request",
        "timeout",
    )


def test_the_wrapped_calls_pass_everything_through(tmp_path):
    seen = {}

    async def pump(*args, should_stop, extra_sinks, **kw):
        seen.update(args=args, kw=kw, sinks=list(extra_sinks), stop=should_stop)
        return 7

    async def go():
        life = _life(tmp_path)
        write, recv, disconnect = await life.connecting(_connect())()
        assert (write, recv) == ("write", "recv")
        assert disconnect.link_down() == "probe"
        stop = asyncio.Event()
        assert await life.watching(pump)("bus", 1, should_stop=stop, extra_sinks=["edf", "end"], channels={}) == 7
        assert (seen["args"], seen["kw"], seen["stop"]) == (("bus", 1), {"channels": {}}, stop)
        # After every sink that keeps data. It has neither path attribute, so a discard cannot see it.
        assert seen["sinks"][:2] == ["edf", "end"] and len(seen["sinks"]) == 3
        assert not hasattr(seen["sinks"][2], "path") and not hasattr(seen["sinks"][2], "_path")
        assert await disconnect() == "closed"

    asyncio.run(go())


def test_a_disconnect_that_fails_still_closes_the_record(tmp_path):
    async def connect():
        async def disconnect():
            raise ConnectionResetError

        return "w", "r", disconnect

    async def go():
        life = _life(tmp_path)
        _w, _r, disconnect = await life.connecting(connect)()
        with pytest.raises(as11_pull.As11Error):
            await life.watching(_pump(0, then=as11_pull.As11Error()))(None, should_stop=asyncio.Event())
        with pytest.raises(ConnectionResetError):
            await disconnect()

    asyncio.run(go())
    assert _moves(_rows(tmp_path))[-1] == ("error", "disconnected", "link closed")


def test_a_link_that_closes_before_the_pump_starts_ends_as_an_error(tmp_path, caplog):
    """The controller closes the link when a sink cannot open its file. The process is alive, so the last
    row must not be `connected`, which means that the process died."""

    async def go():
        _w, _r, disconnect = await _life(tmp_path).connecting(_connect())()
        await disconnect()

    with caplog.at_level(logging.WARNING, logger="tepna.cpap_lifecycle"):
        asyncio.run(go())
    rows = _rows(tmp_path)
    assert _moves(rows)[2:] == [
        ("connected", "error", "closed before ready"),
        ("error", "disconnected", "link closed"),
    ]
    assert [r["failure"] for r in rows] == ["", "", "recoverable_error", ""]
    assert _said(caplog) == []


def test_a_second_close_is_refused_and_writes_no_row(tmp_path, caplog):
    async def go():
        _w, _r, disconnect = await _life(tmp_path).connecting(_connect())()
        await disconnect()
        await disconnect()

    with caplog.at_level(logging.WARNING, logger="tepna.cpap_lifecycle"):
        asyncio.run(go())
    assert len(_rows(tmp_path)) == 4
    assert _said(caplog) == ["CPAP lifecycle: no move from disconnected to disconnected (link closed)"]


def test_a_full_disk_costs_the_row_and_not_the_stream(tmp_path, caplog):
    life = LiveLifecycle(tmp_path / "absent" / FILENAME)

    async def go():
        ctl = _controller(life, _connect(), _pump(1))
        assert (await ctl.op("start"))["ok"]
        await asyncio.sleep(0.01)
        assert ctl._running()
        await ctl.op("stop")

    with caplog.at_level(logging.WARNING, logger="tepna.cpap_lifecycle"):
        asyncio.run(go())
    said = _said(caplog)
    assert said[0] == "the CPAP lifecycle row was not written: connecting" and len(said) == 9
    assert all(r.exc_info for r in caplog.records if r.name == "tepna.cpap_lifecycle")


def test_a_move_the_machine_refuses_is_logged_and_writes_no_row(tmp_path, caplog):
    """A pump with no connect before it. The stream's own outcome still goes up unchanged."""
    life = _life(tmp_path)

    async def go(pump, stop):
        return await life.watching(pump)(None, should_stop=stop)

    async def ends(*_a, **_kw):
        return 4

    with caplog.at_level(logging.WARNING, logger="tepna.cpap_lifecycle"):
        assert asyncio.run(go(ends, asyncio.Event())) == 4
        with pytest.raises(ValueError):
            asyncio.run(go(_pump(0, then=ValueError("x")), asyncio.Event()))
    said = _said(caplog)
    assert said[0] == "CPAP lifecycle: no move from disconnected to authenticating (key exchange)"
    assert said[-1] == "CPAP lifecycle: ValueError in state disconnected has no row"
    assert not (tmp_path / FILENAME).exists()


def test_the_default_clocks_and_id_come_from_the_shared_modules(tmp_path):
    async def go():
        with pytest.raises(OSError):
            await LiveLifecycle(tmp_path / FILENAME).connecting(_connect(fails=OSError()))()

    asyncio.run(go())
    first = (tmp_path / FILENAME).read_text().splitlines()[1].split(";")
    assert first[0].endswith("+00:00") and float(first[1]) > 0
    assert len(first[6].split("-")[1]) == 6


def _bleak_error():
    kind = type("BleakError", (Exception,), {"__module__": "bleak.exc"})
    return kind()


@pytest.mark.parametrize(
    ("exc", "stopping", "want"),
    [
        (asyncio.CancelledError(), True, FailureClass.TIMEOUT),
        (asyncio.CancelledError(), False, FailureClass.RECOVERABLE_ERROR),
        (TimeoutError(), False, FailureClass.TIMEOUT),
        (as11_pull.As11Error(), False, FailureClass.PROTOCOL_FAILURE),
        (type("DeviceNotFound", (Exception,), {})(), False, FailureClass.DEVICE_UNAVAILABLE),
        (ConnectionResetError(), False, FailureClass.TRANSPORT_FAILURE),
        (_bleak_error(), False, FailureClass.TRANSPORT_FAILURE),
        (ValueError(), True, FailureClass.RECOVERABLE_ERROR),
    ],
)
def test_the_failure_class_names_what_was_seen(exc, stopping, want):
    assert failure_class(exc, stopping=stopping) is want


def test_a_cancel_counts_as_no_stop_request_unless_the_caller_says_so():
    assert failure_class(asyncio.CancelledError()) is FailureClass.RECOVERABLE_ERROR


def test_the_daemon_wires_the_record_when_it_has_a_root(tmp_path):
    import capture

    cfg_path = str(tmp_path / "config.yaml")
    bare = capture._build_cpap_controller(object(), {"cpap": {}}, cfg_path)
    assert bare._pump is CS.stream_to_bus

    ctl = capture._build_cpap_controller(object(), {"root": str(tmp_path), "cpap": {}}, cfg_path)
    with pytest.raises(Exception):  # noqa: B017 — a box with no pairing file cannot connect; any class will do
        asyncio.run(ctl._connect())
    text = (tmp_path / FILENAME).read_text().splitlines()
    assert text[0] == HEADER
    assert [line.split(";")[3] for line in text[1:]] == ["connecting", "error", "disconnected"]

    # The pump is the wrapped one: without a connect it refuses the first move and still raises.
    ctl._connect = None
    with pytest.raises(Exception):  # noqa: B017 — the real pump over no transport
        asyncio.run(ctl._pump(None, None, None, b"", "", should_stop=asyncio.Event()))
    assert ctl._pump is not CS.stream_to_bus
