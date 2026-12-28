# tepna-capture — tests/test_cpap_stream.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""cpap_stream — the CPAP live waveform → telemetry bus pump.

Driven against a fake AS11 (canned plaintext frames + identity cipher, exactly as test_as11_pull does)
and a fake bus that records register/push. What must hold: the encrypted session is established, both
BRP streams are registered with the derived rate, each StreamData batch's samples are pushed under the
matching bus key, a `should_stop` event ends the pump cleanly, and the gate refuses while a wearable is
live but permits an otherwise-idle box.
"""

import asyncio
import collections
import json
import logging
import time

import as11_link as L
import cpap_stream as CS
import pytest

PAIR_KEY = b"K" * 32
NONCE = bytes.fromhex("00112233445566778899aabbccddeeff")


def _identity_factory(session_key):
    # identity seal/unseal — frames are plaintext JSON on the wire. Asserts the session key it is handed
    # is the real 32-byte output of establish(): a mutant that skips establish (key=None) is caught here.
    assert isinstance(session_key, bytes) and len(session_key) == 32, "cipher must get the derived 32-byte key"
    return (lambda p: p), (lambda w: w)


def _enc(obj):
    return (L.VCID_ENC_RX, json.dumps(obj).encode())


def _plain(obj):
    return (L.VCID_PLAIN_RX, json.dumps(obj).encode())


def _handshake():
    challenge = b"chal-16-bytes!!!"
    return [
        _plain({"id": 10, "result": {"challenge": challenge.hex(), "nonce": NONCE.hex()}}),
        _plain({"id": 11, "result": {"confirmation": True}}),
    ]


def _ack(stream_id=1):
    return _enc(
        {
            "id": 16,
            "result": {
                "dataIds": [{"dataId": "PatientFlow", "valid": True}, {"dataId": "MaskPressure", "valid": True}],
                "streamId": stream_id,
            },
        }
    )


def _data(flow, pressure, stream_id=1):
    return _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {
                "data": [{"PatientFlow": flow}, {"MaskPressure": pressure}],
                "intervalMs": 40,
                "startTime": "2026-08-23T01:30:28.730Z",
                "streamId": stream_id,
            },
        }
    )


class FakeDev:
    def __init__(self, frames):
        self._f = collections.deque(frames)
        self.written = []

    async def write(self, frame):
        self.written.append(frame)

    async def recv_frame(self):
        return self._f.popleft()


class FakeBus:
    def __init__(self):
        self.registered = {}
        self.pushed = []

    def register(self, key, label, unit, fs, chans=1, labels=()):
        self.registered[key] = {"label": label, "unit": unit, "fs": fs, "chans": chans}

    def push(self, stream, values, fs=None, dev_ns=None):
        self.pushed.append((stream, list(values), fs))


class _RecordingSink:
    """A minimal extra-sink (open/on_batch/close) that records what the pump fed it — stands in for the
    EDF writer so the fan-out and the drain-on-disconnect can be asserted without touching a file."""

    def __init__(self):
        self.opened = None
        self.batches = []
        self.closed = 0

    def open(self, channels, fs):
        self.opened = (channels, fs)

    def on_batch(self, batch):
        self.batches.append(batch)

    def close(self):
        self.closed += 1


def _run(coro):
    return asyncio.run(coro)


# ── stream_to_bus ──────────────────────────────────────────────────────────────
def test_registers_both_channels_and_pushes_each_batch():
    dev = FakeDev(
        _handshake()
        + [
            _ack(),
            _data([0.1, 0.2], [5.0, 5.1]),
            _data([0.3, 0.4], [5.2, 5.3]),
        ]
    )
    bus = FakeBus()
    pushed = _run(
        CS.stream_to_bus(
            bus, dev.write, dev.recv_frame, PAIR_KEY, "cid-9", cipher_factory=_identity_factory, max_batches=2
        )
    )
    assert pushed == 2
    # both BRP streams registered with the FULL presentation: key, label, unit, derived rate, 1 channel
    assert set(bus.registered) == {"cpap_flow", "cpap_pressure"}
    reg = bus.registered["cpap_flow"]
    assert reg["fs"] == 25.0, "rate derived from the 40 ms interval → 25 Hz"
    assert reg["unit"] == "L/s" and reg["label"] == "CPAP Flow" and reg["chans"] == 1
    # the clientId reached the handshake and the sample interval reached StartStream (both on the wire)
    sent = [json.loads(L.fig_unframe(f)[1]) for f in dev.written]
    req = next(m for m in sent if m.get("method") == "RequestSession")
    assert req["params"]["clientId"] == "cid-9", "the clientId must reach RequestSession, not be dropped"
    start = next(m for m in sent if m.get("method") == "StartStream")
    assert start["params"]["sampleIntervalMs"] == 40, "the sample interval must reach StartStream"
    # each batch's samples pushed under the right key, in order
    flow = [vals for key, vals, _fs in bus.pushed if key == "cpap_flow"]
    pressure = [vals for key, vals, _fs in bus.pushed if key == "cpap_pressure"]
    assert flow == [[0.1, 0.2], [0.3, 0.4]]
    assert pressure == [[5.0, 5.1], [5.2, 5.3]]


def test_pushes_use_the_derived_rate():
    dev = FakeDev(_handshake() + [_ack(), _data([1.0], [2.0])])
    bus = FakeBus()
    _run(
        CS.stream_to_bus(
            bus, dev.write, dev.recv_frame, PAIR_KEY, "cid", cipher_factory=_identity_factory, max_batches=1
        )
    )
    assert all(fs == 25.0 for _k, _v, fs in bus.pushed)


def test_a_channel_absent_from_a_batch_is_simply_not_pushed():
    """A batch that carries only flow must push only flow — never a fabricated empty pressure frame."""
    dev = FakeDev(
        _handshake()
        + [
            _ack(),
            _enc(
                {
                    "jsonrpc": "2.0",
                    "method": "StreamData",
                    "params": {
                        "data": [{"PatientFlow": [0.9]}],
                        "intervalMs": 40,
                        "startTime": "2026-08-23T01:30:28.730Z",
                        "streamId": 1,
                    },
                }
            ),
        ]
    )
    bus = FakeBus()
    _run(
        CS.stream_to_bus(
            bus, dev.write, dev.recv_frame, PAIR_KEY, "cid", cipher_factory=_identity_factory, max_batches=1
        )
    )
    keys = {key for key, _v, _fs in bus.pushed}
    assert keys == {"cpap_flow"}, "pressure had no samples this batch — must not be pushed"


def test_an_empty_sample_list_is_not_pushed():
    dev = FakeDev(
        _handshake()
        + [
            _ack(),
            _data([], [3.0]),  # flow present but empty → skip flow, push pressure
        ]
    )
    bus = FakeBus()
    _run(
        CS.stream_to_bus(
            bus, dev.write, dev.recv_frame, PAIR_KEY, "cid", cipher_factory=_identity_factory, max_batches=1
        )
    )
    assert {key for key, _v, _fs in bus.pushed} == {"cpap_pressure"}


def test_should_stop_ends_the_pump_between_batches():
    stop = asyncio.Event()
    stop.set()  # already set: the pump pushes its first batch, then stops before a second
    dev = FakeDev(_handshake() + [_ack(), _data([0.1], [5.0]), _data([0.2], [5.1])])
    bus = FakeBus()
    pushed = _run(
        CS.stream_to_bus(
            bus, dev.write, dev.recv_frame, PAIR_KEY, "cid", cipher_factory=_identity_factory, should_stop=stop
        )
    )
    assert pushed == 1, "a set should_stop must end the pump after the current batch"


def test_a_custom_channel_map_is_honoured():
    dev = FakeDev(
        _handshake()
        + [
            _enc({"id": 16, "result": {"dataIds": [{"dataId": "SpO2", "valid": True}], "streamId": 1}}),
            _enc(
                {
                    "jsonrpc": "2.0",
                    "method": "StreamData",
                    "params": {
                        "data": [{"SpO2": [98.0]}],
                        "intervalMs": 1000,
                        "startTime": "2026-08-23T01:30:28.730Z",
                        "streamId": 1,
                    },
                }
            ),
        ]
    )
    bus = FakeBus()
    _run(
        CS.stream_to_bus(
            bus,
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            channels={"SpO2": ("cpap_spo2", "CPAP SpO₂", "%")},
            sample_interval_ms=1000,
            cipher_factory=_identity_factory,
            max_batches=1,
        )
    )
    assert set(bus.registered) == {"cpap_spo2"}
    assert bus.registered["cpap_spo2"]["fs"] == 1.0, "1000 ms interval → 1 Hz"
    # the chosen interval must reach StartStream too — not silently fall back to the 40 ms default
    start = next(
        json.loads(L.fig_unframe(f)[1])
        for f in dev.written
        if json.loads(L.fig_unframe(f)[1]).get("method") == "StartStream"
    )
    assert start["params"]["sampleIntervalMs"] == 1000


# ── §2 OBSERVED INTERVAL IS AUTHORITATIVE ───────────────────────────────────────────────────────────────
def _data_iv(flow, pressure, iv, stream_id=1):
    """A StreamData frame carrying an explicit intervalMs (the device's OWN reported rate). iv=None omits
    the field, the shape as11_pull surfaces as interval_ms=None."""
    p = {
        "data": [{"PatientFlow": flow}, {"MaskPressure": pressure}],
        "startTime": "2026-08-23T01:30:28.730Z",
        "streamId": stream_id,
    }
    if iv is not None:
        p["intervalMs"] = iv
    return _enc({"jsonrpc": "2.0", "method": "StreamData", "params": p})


def test_the_observed_interval_overrides_the_requested_rate_and_warns(caplog):
    """§2 — the device's reported intervalMs is AUTHORITATIVE over the requested nominal. Requesting 40 ms
    but observing 20 ms warns once and makes the pushed rate follow the OBSERVED interval (50 Hz), so a
    downstream consumer times the samples by what the device actually sent, not what we asked for."""
    dev = FakeDev(_handshake() + [_ack(), _data_iv([1.0], [2.0], 20)])
    bus = FakeBus()
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                sample_interval_ms=40,
                cipher_factory=_identity_factory,
                max_batches=1,
            )
        )
    assert any("!= requested" in r.getMessage() for r in caplog.records), "a first-batch mismatch must warn"
    assert all(fs == 50.0 for _k, _v, fs in bus.pushed), "pushes follow the OBSERVED 20 ms → 50 Hz"


def test_a_mid_stream_interval_change_is_warned_and_the_rate_follows(caplog):
    """§2 — a change in the device's interval PART-WAY through the stream is a distinct event from the
    initial observation: it is warned as a mid-stream change (not as observed-vs-requested), and the pushed
    rate switches to the new interval from that batch on. Batch 1 observes 40 ms (== requested, silent)."""
    dev = FakeDev(_handshake() + [_ack(), _data_iv([1.0], [2.0], 40), _data_iv([3.0], [4.0], 20)])
    bus = FakeBus()
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                sample_interval_ms=40,
                cipher_factory=_identity_factory,
                max_batches=2,
            )
        )
    assert any("changed mid-stream" in r.getMessage() for r in caplog.records)
    flow_fs = [fs for k, _v, fs in bus.pushed if k == "cpap_flow"]
    assert flow_fs == [25.0, 50.0], "batch 1 at the observed 40 ms=25 Hz, batch 2 follows the new 20 ms=50 Hz"


def test_a_batch_without_intervalMs_keeps_the_requested_rate(caplog):
    """§2 — a batch that omits intervalMs carries no rate to trust; the pump keeps the requested rate and
    does NOT warn. Absence of the field is not a mismatch (the isinstance/>0 guard skips it)."""
    dev = FakeDev(_handshake() + [_ack(), _data_iv([1.0], [2.0], None)])
    bus = FakeBus()
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                sample_interval_ms=40,
                cipher_factory=_identity_factory,
                max_batches=1,
            )
        )
    assert all(fs == 25.0 for _k, _v, fs in bus.pushed), "no intervalMs → the requested 40 ms=25 Hz stands"
    assert not [r for r in caplog.records if "interval" in r.getMessage()]


def test_a_zero_interval_is_not_a_valid_rate_and_is_ignored(caplog):
    """§2 boundary — intervalMs=0 is not a positive rate (and 1000/0 would divide by zero), so `iv > 0`
    rejects it and the pump keeps the requested rate with no warn. Pins the `> 0` lower bound: a `>= 0`
    would accept 0, warn, and then crash deriving the rate."""
    dev = FakeDev(_handshake() + [_ack(), _data_iv([1.0], [2.0], 0)])
    bus = FakeBus()
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                sample_interval_ms=40,
                cipher_factory=_identity_factory,
                max_batches=1,
            )
        )
    assert all(fs == 25.0 for _k, _v, fs in bus.pushed), "0 ms is ignored — the requested rate stands"
    assert not [r for r in caplog.records if "interval" in r.getMessage()]


def test_a_one_ms_interval_is_a_valid_off_rate_and_the_rate_follows(caplog):
    """§2 boundary — intervalMs=1 is a positive (if extreme) rate, so `iv > 0` accepts it: it warns as a
    mismatch and the pushed rate follows the observed 1 ms (1000 Hz). Pins the bound as `> 0`, not `> 1`
    (a `> 1` would silently ignore a 1 ms observation)."""
    dev = FakeDev(_handshake() + [_ack(), _data_iv([1.0], [2.0], 1)])
    bus = FakeBus()
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                sample_interval_ms=40,
                cipher_factory=_identity_factory,
                max_batches=1,
            )
        )
    assert any("!= requested" in r.getMessage() for r in caplog.records), "1 ms != requested 40 must warn"
    assert all(fs == 1000.0 for _k, _v, fs in bus.pushed), "pushes follow the observed 1 ms → 1000 Hz"


def test_the_extra_sink_receives_the_REAL_batch_not_a_placeholder():
    """The fan-out must hand the extra sink the ACTUAL StreamData batch, not a stand-in — the EDF writer
    accumulates from batch content, so a None (or any placeholder) would silently write an empty file.
    Pins the argument: `s.on_batch(batch)`, never `s.on_batch(None)`."""
    sink = _RecordingSink()
    dev = FakeDev(_handshake() + [_ack(), _data_iv([0.7], [3.3], 40)])
    bus = FakeBus()
    _run(
        CS.stream_to_bus(
            bus,
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            extra_sinks=[sink],
            max_batches=1,
        )
    )
    assert len(sink.batches) == 1
    b = sink.batches[0]
    assert b is not None, "the sink must get the real batch, not a placeholder"
    assert (b.get("channels") or {}).get("PatientFlow") == [0.7], "the real batch content must reach the sink"


# ── extra sinks: PEERS on the one seam + drain-on-disconnect ─────────────────────
def test_an_extra_sink_is_opened_fed_every_batch_and_closed():
    """The EDF writer (here a recording stand-in) is a PEER of the bus on ONE loop: opened once with the
    channel map + derived rate, handed every batch the bus is, and closed on clean completion."""
    sink = _RecordingSink()
    dev = FakeDev(_handshake() + [_ack(), _data([0.1], [5.0]), _data([0.2], [5.1])])
    bus = FakeBus()
    delivered = _run(
        CS.stream_to_bus(
            bus,
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            extra_sinks=[sink],
            max_batches=2,
        )
    )
    assert delivered == 2
    assert sink.opened == (CS.BRP_CHANNELS, 25.0), "opened with the channel map + derived rate"
    assert len(sink.batches) == 2, "fed every batch the bus was"
    assert sink.closed == 1, "closed exactly once on clean completion"


def test_a_dropped_link_still_FINALIZES_the_sink_with_every_delivered_batch():
    """⚠️ DRAIN-ON-DISCONNECT. A link drop raises out of the batch loop, but every batch already delivered
    — INCLUDING one that arrived late, at the instant of the drop — must reach the sink, and the sink must
    be CLOSED so its file is finalized. A disconnect is not end-of-data. Here the third frame is the late
    fragment; the read after it fails (the link is gone), and all three batches must survive that."""
    sink = _RecordingSink()
    # handshake + ack + THREE data frames, then the recv underflows (IndexError) → the link is gone
    dev = FakeDev(_handshake() + [_ack(), _data([0.1], [5.0]), _data([0.2], [5.1]), _data([0.3], [5.2])])
    bus = FakeBus()
    with pytest.raises(IndexError):  # the drop propagates — the caller (controller task) handles it
        _run(
            CS.stream_to_bus(
                bus, dev.write, dev.recv_frame, PAIR_KEY, "cid", cipher_factory=_identity_factory, extra_sinks=[sink]
            )
        )
    assert len(sink.batches) == 3, "all three delivered batches — incl. the late one — reached the sink"
    assert sink.closed == 1, "the sink was finalized despite the disconnect, not left half-open"


# ── gate — on-body, NOT stream-active (single-sourced on telemetry.on_body) ─────────────────────────────
def _dev(connected=True, worn=None, charging=False):
    return {"connected": connected, "worn": worn, "charging": charging}


def test_gate_refuses_while_a_sensor_is_on_the_body():
    reason = CS.gate({"Polar H10": _dev(worn=True), "O2Ring": _dev(connected=False)})
    assert reason and "Polar H10" in reason and "on the body" in reason


def test_gate_permits_when_every_sensor_is_charging():
    """THE fix: docked sensors report connected=True while producing nothing, and blocking on that made
    the gate unreachable exactly when a capture is safest (the 2026-07-26 bug). A charging device is not
    on a body, so it must NOT block — matching cpap_harvest.blocking_devices."""
    assert CS.gate({"O2Ring": _dev(worn=False, charging=True), "Verity": _dev(worn=False, charging=True)}) is None


def test_gate_permits_a_disconnected_sensor():
    assert CS.gate({"Polar H10": _dev(connected=False)}) is None


def test_gate_blocks_on_unknown_worn_conservatively():
    """`worn is None` (unknown) blocks, like the harvest — refusing costs only a retry, and transmitting
    beside a possibly-worn sensor is the risk this exists to avoid."""
    assert CS.gate({"Polar H10": _dev(worn=None)}) is not None


def test_gate_permits_an_empty_or_none_device_map():
    assert CS.gate({}) is None and CS.gate(None) is None


def test_gate_reports_blocking_sensors_sorted():
    reason = CS.gate({"Verity": _dev(worn=True), "H10": _dev(worn=True)})
    assert "H10" in reason and "Verity" in reason
    assert reason.index("H10") < reason.index("Verity"), "named in sorted order"


def test_gate_DISABLED_permits_even_with_a_sensor_on_the_body():
    """⚠️ OWNER ORDER 2026-08-23 (supersedes findings-spec §13 conservative-semantics). With the coexistence
    gate DISABLED (enabled=False — the daemon's default), a sensor on the body no longer blocks: gate
    returns None even for worn=True AND the conservative worn=None. The blocking mechanism stays in code;
    enabled=True restores it. Only the default changed, and the condition is LOGGED, not silently dropped."""
    assert CS.gate({"Polar H10": _dev(worn=True)}, enabled=False) is None
    assert CS.gate({"Polar H10": _dev(worn=None)}, enabled=False) is None


def test_on_body_wearables_lists_the_condition_sorted():
    """The on-body set the gate is about, exposed so it can be LOGGED when the gate is disabled. Sorted;
    charging/off-body/disconnected excluded (same predicate the gate uses)."""
    assert CS.on_body_wearables(
        {"Verity": _dev(worn=True), "H10": _dev(worn=True), "Ring": _dev(worn=False, charging=True)}
    ) == ["H10", "Verity"]
    assert CS.on_body_wearables({}) == [] and CS.on_body_wearables(None) == []


# ── LiveStreamController ─────────────────────────────────────────────────────────
class _ControllerBus(FakeBus):
    def __init__(self, meta=None):
        super().__init__()
        self._meta = meta or []
        self.unregistered = []

    def meta(self):
        return self._meta

    def unregister(self, key):
        self.unregistered.append(key)


def _creds():
    return {"masterPairKey": "aa" * 32, "clientId": "cid-1"}


def _idle_devices():
    return {}  # no device on a body → the gate permits


def _worn_devices():
    return {"Polar H10": _dev(worn=True)}  # a sensor on the body → the gate refuses


async def _idle_pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None):
    """A pump that blocks until asked to stop — stands in for a live stream while the controller runs."""
    while should_stop is None or not should_stop.is_set():
        await asyncio.sleep(0.005)
    return 0


def _recording_pump():
    """A pump that RECORDS every argument the controller forwards, then blocks until stop. Lets a test
    pin that _start wires the bus, transport, key, clientId, channels and stop-event through correctly —
    without it, dropping or swapping any of those arguments is an invisible mutation."""
    seen = {}

    async def pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, **rest):
        seen.update(rest)
        seen.update(
            bus=bus, write=write, recv_frame=recv_frame, pk=pk, cid=cid, channels=channels, should_stop=should_stop
        )
        while should_stop is None or not should_stop.is_set():
            await asyncio.sleep(0.005)
        return 0

    return pump, seen


def _connector():
    events = {"connected": 0, "disconnected": 0}

    async def connect():
        events["connected"] += 1

        async def write(_f):
            pass

        async def recv_frame():
            await asyncio.sleep(3600)  # never delivers in the test; the pump is the fake above

        async def disconnect():
            events["disconnected"] += 1

        return write, recv_frame, disconnect

    return connect, events


def _slow_connector():
    """Like `_connector` but connect() YIELDS before it registers — so two concurrent starts CAN interleave
    at the await. Without the §7 lock both would pass the _running() check during the yield and both connect;
    with it, the loser waits and sees already-running. This is what makes the race testable."""
    events = {"connected": 0, "disconnected": 0}

    async def connect():
        await asyncio.sleep(0.01)  # the interleave window the lock must close
        events["connected"] += 1

        async def write(_f):
            pass

        async def recv_frame():
            await asyncio.sleep(3600)

        async def disconnect():
            events["disconnected"] += 1

        return write, recv_frame, disconnect

    return connect, events


async def _deaf_pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, extra_sinks=None):
    """A pump that IGNORES should_stop and never ends — the §8 emergency case a cooperative stop can't
    resolve, forcing the cancel-and-record path."""
    await asyncio.sleep(3)  # far past each grace, and an end if no cancel comes
    return 0


async def _pump_that_errors_on_stop(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None):
    """A pump that RESPECTS should_stop but then RAISES while finalizing — the §8 case where cooperative
    shutdown fails by ERROR (a crash on drain), not by hanging. The error surfaces out of the grace wait
    as a NON-timeout exception, which stop must swallow rather than time-out-and-cancel."""
    while should_stop is None or not should_stop.is_set():
        await asyncio.sleep(0.005)
    raise RuntimeError("pump crashed during drain")


async def _pump_that_defies_cancel(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None):
    """A DEAF pump (ignores should_stop) that, when the emergency cancel finally fires, converts the
    CancelledError into a DIFFERENT exception — the deepest §8 edge, where even the cancel await surfaces a
    non-Cancelled error that stop must still absorb."""
    try:
        await asyncio.sleep(3)  # far past each grace, and an end if no cancel comes
    except asyncio.CancelledError:
        raise RuntimeError("pump raised on cancel") from None


def test_controller_start_spawns_a_stream_and_stop_tears_it_down():
    async def go():
        connect, events = _connector()
        bus = _ControllerBus()
        pump, seen = _recording_pump()
        c = CS.LiveStreamController(bus, connect, _creds, _idle_devices, pump=pump)
        started = await c.op("start")
        assert started["ok"] is True and started["streaming"] is True
        assert set(started["channels"]) == {"cpap_flow", "cpap_pressure"}
        assert events["connected"] == 1 and c._running()
        await asyncio.sleep(0.01)  # let the spawned task run once so the pump records its arguments
        # the pump was wired with EVERY argument from the controller — bus, transport, the key decoded
        # from the creds, the clientId, the channel map, and a stop Event. Pins each forward.
        assert seen["bus"] is bus
        assert seen["pk"] == bytes.fromhex("aa" * 32) and seen["cid"] == "cid-1"
        assert seen["channels"] == CS.BRP_CHANNELS
        assert isinstance(seen["should_stop"], asyncio.Event)
        running_task = c._task  # grab it before stop nulls the reference
        stopped = await c.op("stop")
        assert stopped == {"ok": True, "streaming": False}
        assert events["disconnected"] == 1
        assert set(bus.unregistered) == {"cpap_flow", "cpap_pressure"}
        assert not c._running()
        # §8: the COOPERATIVE stop ends the task on its own (should_stop → the pump returns), so it is
        # DONE but NOT cancelled — no leak, no emergency cancel. Cancellation is now the exception path.
        assert running_task.done() and not running_task.cancelled(), "stop ends the task cooperatively"

    _run(go())


def test_controller_passes_a_fresh_edf_sink_to_the_pump_when_configured():
    """With an edf_sink_factory, _start builds a FRESH sink per session (named from that session's device
    start_time) and hands it to the pump as an extra_sink, making the on-disk EDF a peer of the bus.
    Without the factory — every other controller test — the kwarg is never passed, which is exactly why
    the bus-only pumps stay untouched."""

    async def go():
        connect, _ = _connector()
        made = []

        def factory():
            s = _RecordingSink()
            made.append(s)
            return s

        seen = {}

        async def pump(bus, write, recv_frame, pk, cid, *, channels=None, extra_sinks=None, should_stop=None):
            seen["extra_sinks"] = extra_sinks
            while should_stop is None or not should_stop.is_set():
                await asyncio.sleep(0.005)
            return 0

        c = CS.LiveStreamController(
            _ControllerBus(), connect, _creds, _idle_devices, pump=pump, edf_sink_factory=factory
        )
        await c.op("start")
        await asyncio.sleep(0.01)
        assert len(made) == 1, "one fresh sink built for the session"
        assert seen["extra_sinks"] == made, "the sink is handed to the pump as an extra_sink"
        await c.op("stop")

    _run(go())


def test_controller_start_is_idempotent_while_running():
    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump)
        first = await c.op("start")
        again = await c.op("start")
        assert again["already"] is True and events["connected"] == 1, "no second connect while running"
        # The WHOLE answer, not just `already`. The two answers come from two different return
        # statements, so reading only one key leaves the other one's `ok` and `streaming` unobserved:
        # measured 2026-10-19, `_start__mutmut_3` and `_start__mutmut_6` flip each to False here and the
        # suite stayed green, which would tell the monitor a running stream is not running.
        assert again == {**first, "already": True}
        await c.op("stop")

    _run(go())


def test_controller_with_coexistence_gate_ENABLED_refuses_while_a_sensor_is_on_the_body():
    """The mechanism is intact for anyone who opts back in: with coexistence_gate=True, an on-body sensor
    still refuses BEFORE the radio opens. The both-ways §14 pin, half one — enabled blocks."""

    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(
            _ControllerBus(), connect, _creds, _worn_devices, pump=_idle_pump, coexistence_gate=True
        )
        res = await c.op("start")
        assert res["ok"] is False and "Polar H10" in res["error"]
        assert events["connected"] == 0, "the gate must refuse BEFORE opening the radio"

    _run(go())


def test_controller_with_coexistence_gate_DISABLED_starts_beside_an_on_body_sensor_and_logs(caplog):
    """⚠️ THE OWNER ORDER (2026-08-23, supersedes findings-spec §13). The DEFAULT is DISABLED, so a stream
    STARTS even with a sensor on the body — but logs the condition ONCE so a 2.4 GHz congestion post-mortem
    keeps it. The both-ways §14 pin, half two — disabled allows + logs."""

    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _worn_devices, pump=_idle_pump)
        res = await c.op("start")  # default: coexistence_gate=False
        assert res["ok"] is True and res["streaming"] is True, "no refusal — the gate is disabled"
        assert events["connected"] == 1, "the radio opened despite the on-body sensor"
        await c.op("stop")
        return res

    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(go())
    assert any("coexistence gate DISABLED" in r.message and "Polar H10" in r.message for r in caplog.records), (
        "the on-body condition is logged for the post-mortem"
    )


def test_the_start_line_names_every_worn_sensor_with_a_plain_separator(caplog):
    """One worn sensor never reaches the separator, so two are worn here."""

    def two_worn():
        return {"Polar H10": _dev(worn=True), "O2Ring": _dev(worn=True)}

    async def go():
        connect, _events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, two_worn, pump=_idle_pump)
        assert (await c.op("start"))["ok"] is True
        await c.op("stop")

    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(go())
    lines = [r.getMessage() for r in caplog.records if "coexistence gate DISABLED" in r.message]
    assert len(lines) == 1 and "O2Ring, Polar H10" in lines[0] and "XX" not in lines[0]


def test_a_controller_that_never_started_holds_no_handle_and_no_path():
    """Nothing ran, so the controller is idle, owns no stop event and no link, and names no file.

    The stop path hands these two handles to a waiter, and the retention sweep reads the path list."""
    c = CS.LiveStreamController(_ControllerBus(), None, _creds, _idle_devices, pump=_idle_pump)
    assert c._starting is False and c._busy() is False
    assert c._stop is None and c._disconnect is None
    assert c.last_sink_paths == []


def test_controller_with_coexistence_gate_ENABLED_starts_normally_when_nothing_on_body(caplog):
    """Enabled gate + nothing on-body: starts normally, and does NOT emit the disabled-log line (that log
    belongs only to the disabled path). Covers the enabled-and-permitted branch."""

    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(
            _ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump, coexistence_gate=True
        )
        res = await c.op("start")
        assert res["ok"] is True and events["connected"] == 1
        await c.op("stop")

    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(go())
    assert not any("coexistence gate DISABLED" in r.message for r in caplog.records), (
        "no disabled-log when the gate is enabled"
    )


def test_controller_refuses_to_start_without_credentials():
    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, lambda: None, _idle_devices, pump=_idle_pump)
        res = await c.op("start")
        assert res["ok"] is False and "pair the CPAP" in res["error"]
        assert events["connected"] == 0

    _run(go())


def test_controller_stop_is_idempotent_when_not_running():
    async def go():
        connect, _ = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump)
        assert await c.op("stop") == {"ok": True, "streaming": False}

    _run(go())


def test_controller_stop_survives_a_pump_that_errored_and_a_disconnect_that_raises():
    """Robustness for the live daemon: a stream task that already died with an exception, and a
    disconnect that itself throws, must still leave a clean {streaming:False} and unregister the bus
    keys — the stop path can never crash the monitor."""

    async def boom_pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None):
        raise RuntimeError("stream died")

    async def connect():
        async def write(_f):
            pass

        async def recv_frame():
            await asyncio.sleep(3600)

        async def disconnect():
            raise OSError("adapter vanished")

        return write, recv_frame, disconnect

    async def go():
        bus = _ControllerBus()
        c = CS.LiveStreamController(bus, connect, _creds, _idle_devices, pump=boom_pump)
        await c.op("start")
        task = c._task
        await asyncio.sleep(0.01)  # let the pump raise
        assert str(task.exception()) == "stream died"  # the task keeps the error of the pump, not of the link
        stopped = await c.op("stop")
        assert stopped == {"ok": True, "streaming": False}
        assert set(bus.unregistered) == {"cpap_flow", "cpap_pressure"}

    _run(go())


def test_controller_stop_handles_a_task_that_raises_on_cancel():
    """If the running pump turns its cancellation into a different exception, stop must swallow it and
    still finish cleanly — the generic-exception arm of the await-after-cancel, distinct from the plain
    CancelledError arm."""

    async def stubborn_pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None):
        try:
            while not should_stop.is_set():
                await asyncio.sleep(0.005)
        except asyncio.CancelledError:
            raise RuntimeError("teardown failed mid-cancel") from None

    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=stubborn_pump)
        await c.op("start")
        await asyncio.sleep(0.01)  # ensure the task is genuinely running (not done) before we stop it
        stopped = await c.op("stop")
        assert stopped == {"ok": True, "streaming": False}
        assert events["disconnected"] == 1

    _run(go())


# ── capture._load_as11_creds (the daemon creds loader) ───────────────────────────
def test_load_as11_creds_reads_a_complete_file(tmp_path):
    import capture

    p = tmp_path / "as11_creds.json"
    p.write_text(json.dumps({"masterPairKey": "aa" * 32, "clientId": "c", "ble_addr": "AA:BB:CC:DD:E0:29"}))
    creds = capture._load_as11_creds(str(p))
    assert creds["clientId"] == "c" and creds["ble_addr"] == "AA:BB:CC:DD:E0:29"


def test_load_as11_creds_returns_none_for_missing_malformed_or_incomplete(tmp_path):
    import capture

    assert capture._load_as11_creds(str(tmp_path / "nope.json")) is None
    bad = tmp_path / "bad.json"
    bad.write_text("{not json")
    assert capture._load_as11_creds(str(bad)) is None
    partial = tmp_path / "partial.json"
    partial.write_text(json.dumps({"clientId": "c"}))  # no key/addr
    assert capture._load_as11_creds(str(partial)) is None
    empty_val = tmp_path / "empty.json"
    empty_val.write_text(json.dumps({"masterPairKey": "", "clientId": "c", "ble_addr": "x"}))
    assert capture._load_as11_creds(str(empty_val)) is None, "an empty required value is not complete"
    for text in ('["masterPairKey", "clientId", "ble_addr"]', "null", "7", '"masterPairKey"'):
        bad.write_text(text)
        assert capture._load_as11_creds(str(bad)) is None, f"JSON that is no object is not paired: {text}"


# ── §7 START/STOP CONCURRENCY (the lock) ─────────────────────────────────────────
def test_controller_concurrent_starts_yield_ONE_stream_not_two():
    """§7: two op('start') fired together produce exactly ONE connect + one stream; the loser sees
    already-running. Without the lock both pass _running() during the connect yield and both spawn — two
    owners on one link. The invariant is at-most-one-owner."""

    async def go():
        connect, events = _slow_connector()  # connect yields → the starts CAN interleave
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump)
        r1, r2 = await asyncio.gather(c.op("start"), c.op("start"))
        assert events["connected"] == 1, "exactly one radio open — the lock serialised the transition"
        assert r1["ok"] and r2["ok"] and (r1.get("already") or r2.get("already")), "one saw already-running"
        assert c._running()
        assert c._starting is False, "the start is over, so nothing reports one in progress"
        await c.op("stop")

    _run(go())


def test_controller_concurrent_stops_tear_down_once():
    """§7: two op('stop') fired together don't double-tear-down — both return stopped, the link closes once."""

    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump)
        await c.op("start")
        r1, r2 = await asyncio.gather(c.op("stop"), c.op("stop"))
        assert r1 == {"ok": True, "streaming": False} and r2 == {"ok": True, "streaming": False}
        assert events["disconnected"] == 1, "the link is torn down once, not twice"
        assert not c._running()

    _run(go())


def test_controller_start_while_stopping_is_serialised_not_interleaved():
    """§7: op('stop') and op('start') fired together are serialised — never a half-state where a new stream
    spawns mid-teardown. Whichever wins the lock, teardown never exceeds setup and the end state is clean."""

    async def go():
        connect, events = _slow_connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump)
        await c.op("start")
        await asyncio.gather(c.op("stop"), c.op("start"))
        assert events["disconnected"] <= events["connected"], "never torn down more than opened"
        assert (c._running() and not c._task.done()) or (not c._running()), "coherent final state"
        if c._running():
            await c.op("stop")

    _run(go())


# ── §8 STOP SEMANTICS (cooperative normal, cancellation recorded) ─────────────────
def test_controller_stop_is_COOPERATIVE_and_does_not_cancel_a_well_behaved_pump(caplog):
    """§8: a pump that respects should_stop ends on its own — stop neither cancels it nor logs the
    emergency line. Cooperative is the normal path."""

    async def go():
        connect, _ = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump)
        await c.op("start")
        t = c._task
        with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
            await c.op("stop")
        assert t.done() and not t.cancelled(), "ended cooperatively, not cancelled"
        assert not any("emergency" in r.message.lower() for r in caplog.records), "no emergency cancel"

    _run(go())


def test_controller_stop_CANCELS_and_RECORDS_when_the_pump_will_not_stop(monkeypatch, caplog):
    """§8: a deaf pump (ignores should_stop) can't stop cooperatively, so after the grace window stop
    CANCELS it — and RECORDS that the emergency fired, so a truncated recording is never ambiguous."""
    monkeypatch.setattr(CS, "STOP_GRACE_S", 0.05)  # keep the test fast

    async def go():
        connect, _ = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_deaf_pump)
        await c.op("start")
        t = c._task
        with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
            res = await c.op("stop")
        assert res == {"ok": True, "streaming": False}
        assert t.cancelled(), "the deaf pump was cancelled (emergency)"
        assert any("emergency" in r.message.lower() and "cancel" in r.message.lower() for r in caplog.records), (
            "the cancellation is RECORDED"
        )

    _run(go())


def test_the_emergency_warning_reports_the_grace_seconds(monkeypatch, caplog):
    """§8 — the emergency-cancel warning must NAME the grace it waited (an operator needs to know how long
    the cooperative stop was given). Pins the STOP_GRACE_S format arg on the warning: a mutant dropping it
    leaves a literal '%.0fs' with no value formatted in. Asserted on the FORMATTED message (getMessage),
    not the raw template, which is why the existing 'emergency in message' test does not catch it."""
    monkeypatch.setattr(CS, "STOP_GRACE_S", 0.6)  # %.0f rounds to '1s'; the deaf pump forces the timeout

    async def go():
        connect, _ = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_deaf_pump)
        await c.op("start")
        with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
            await c.op("stop")
        msg = next(r.getMessage() for r in caplog.records if "emergency" in r.getMessage().lower())
        assert msg == (
            "CPAP stream did not stop cooperatively within 1s — CANCELLING (emergency); the "
            "final record may be truncated"
        )

    _run(go())


def test_controller_stop_survives_a_pump_that_ERRORS_during_cooperative_drain(caplog):
    """§8: a well-behaved pump that RAISES while finalizing (a crash on drain, not a hang) surfaces its
    error out of the grace wait as a non-timeout exception; stop swallows it, still tears the link down,
    and reports stopped. A crash on drain must not wedge the controller or masquerade as an emergency."""

    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_pump_that_errors_on_stop)
        await c.op("start")
        with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
            res = await c.op("stop")
        assert res == {"ok": True, "streaming": False}
        assert events["disconnected"] == 1, "the link is still torn down despite the pump error"
        assert not c._running()
        assert not any("emergency" in r.message.lower() for r in caplog.records), (
            "an error WITHIN grace is not a timeout — no emergency cancel is logged"
        )

    _run(go())


def test_controller_emergency_cancel_survives_a_pump_that_raises_on_cancel(monkeypatch, caplog):
    """§8: the deepest edge — a deaf pump that, when the emergency cancel finally fires, converts the
    CancelledError into a DIFFERENT exception. Stop must still complete, record the emergency, and tear
    the link down rather than propagate the pump's dying error."""
    monkeypatch.setattr(CS, "STOP_GRACE_S", 0.05)  # keep the test fast

    async def go():
        connect, events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_pump_that_defies_cancel)
        await c.op("start")
        with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
            res = await c.op("stop")
        assert res == {"ok": True, "streaming": False}
        assert events["disconnected"] == 1, "the link is torn down even though the cancel raised"
        assert not c._running()
        assert any("emergency" in r.message.lower() for r in caplog.records), (
            "the timeout still records the emergency before the cancel that raised"
        )

    _run(go())


# ── capture._build_cpap_controller (pure wiring) ─────────────────────────────────
def test_build_controller_defaults_creds_beside_config_and_uses_hci1(tmp_path):
    import capture

    cfg = {"cpap": {}}
    ctl = capture._build_cpap_controller(object(), cfg, str(tmp_path / "config.yaml"))
    # the creds loader closes over the default path (beside the config file)
    assert isinstance(ctl, __import__("cpap_stream").LiveStreamController)
    (tmp_path / "as11_creds.json").write_text(
        json.dumps({"masterPairKey": "aa" * 32, "clientId": "c", "ble_addr": "x"})
    )
    assert ctl._load_creds()["clientId"] == "c", "default creds_path is beside the config file"


def test_build_controller_honours_an_explicit_creds_path_and_adapter(tmp_path):
    import capture

    creds = tmp_path / "elsewhere.json"
    creds.write_text(json.dumps({"masterPairKey": "bb" * 32, "clientId": "z", "ble_addr": "y"}))
    cfg = {"cpap": {"ble_stream": {"creds_path": str(creds), "adapter": "hci3"}}}
    ctl = capture._build_cpap_controller(object(), cfg, str(tmp_path / "config.yaml"))
    assert ctl._load_creds()["clientId"] == "z"


def test_build_controller_wires_a_VERIFIED_edf_sink_now_that_the_pin_landed(tmp_path):
    """Setting cpap.ble_stream.edf_dir enables the on-disk EDF sink. Post-pin (2026-08-23): flow_scale_verified
    now DEFAULTS TRUE — the flow unit is confirmed L/s and the clock is local-civil, so files land in the
    committed root, not PENDING. Setting flow_scale_verified: false re-quarantines. Serial from config."""
    import capture
    import cpap_edf_writer

    out = tmp_path / "cpap-ble"
    cfg = {"cpap": {"ble_stream": {"edf_dir": str(out), "serial": "23211234567"}}}
    ctl = capture._build_cpap_controller(object(), cfg, str(tmp_path / "config.yaml"))
    assert ctl._edf_sink_factory is not None, "edf_dir enables the sink"
    sink = ctl._edf_sink_factory()
    assert isinstance(sink, cpap_edf_writer.EdfSink)
    assert sink._out_root == str(out) and sink._serial == "23211234567"
    assert sink._verified is True, "verified by default now that the pin confirmed the flow unit"
    # explicit opt-out re-quarantines
    req = {"cpap": {"ble_stream": {"edf_dir": str(out), "flow_scale_verified": False}}}
    assert (
        capture._build_cpap_controller(object(), req, str(tmp_path / "c.yaml"))._edf_sink_factory()._verified is False
    )
    # serial is provisional — an absent config value falls back to a clear placeholder, never a wrong guess
    ctl2 = capture._build_cpap_controller(
        object(), {"cpap": {"ble_stream": {"edf_dir": str(out)}}}, str(tmp_path / "config.yaml")
    )
    assert ctl2._edf_sink_factory()._serial == "UNKNOWN"


def test_build_controller_leaves_the_edf_sink_off_without_edf_dir(tmp_path):
    """The mirror: no edf_dir means bus-only — the prior behaviour, no EDF files written."""
    import capture

    ctl = capture._build_cpap_controller(object(), {"cpap": {}}, str(tmp_path / "config.yaml"))
    assert ctl._edf_sink_factory is None


def test_build_controller_coexistence_gate_defaults_DISABLED_and_config_can_enable(tmp_path):
    """Owner order 2026-08-23: the daemon's coexistence gate DEFAULTS to disabled (no config → False);
    setting cpap.ble_stream.coexistence_gate: true restores the block."""
    import capture

    off = capture._build_cpap_controller(object(), {"cpap": {}}, str(tmp_path / "config.yaml"))
    assert off._coexistence_gate is False, "disabled by default per the owner order"
    on = capture._build_cpap_controller(
        object(), {"cpap": {"ble_stream": {"coexistence_gate": True}}}, str(tmp_path / "config.yaml")
    )
    assert on._coexistence_gate is True, "config opt-in restores the interlock"


# ── capture._cpap_ble_connect (the bleak I/O edge, mocked) ───────────────────────
class _Char:
    def __init__(self, uuid, handle):
        self.uuid, self.handle = uuid, handle


class _Svc:
    def __init__(self, uuid, chars):
        self.uuid, self.characteristics = uuid, chars


_GATT_TX_UUID = "a6220002-35f1-4b20-afae-cb089d2044aa"
_GATT_RX_UUID = "a6220003-35f1-4b20-afae-cb089d2044aa"
_GAP_SVC = "00001801-0000-1000-8000-00805f9b34fb"
_VENDOR_SVC = "0000fd56-0000-1000-8000-00805f9b34fb"

# What a COMPLETE publish looks like, and what a snapshot caught mid-publish looked like on vigil
# 2026-09-09 — six of seven events byte-identical: the Generic Attribute service alone, LOWEST handles
# and therefore first on the wire, carrying nothing. Transcribed from the journal rather than invented,
# because a partial tree guessed as "the vendor service minus one characteristic" is the shape #2170's
# docstrings predicted and the box refuted.
_FULL_TREE = [
    _Svc(_GAP_SVC, [_Char("00002a05-0000-1000-8000-00805f9b34fb", 0x0002)]),
    _Svc(_VENDOR_SVC, [_Char(_GATT_TX_UUID, 0x0020), _Char(_GATT_RX_UUID, 0x0022)]),
]
_MID_PUBLISH_TREE = [_Svc(_GAP_SVC, [])]


class _FakeBackend:
    """bleak's `BleakClientBlueZDBus`, modelled on the two facts `capture._gatt_rebuild` turns on.

    `services` is a plain, public, SETTABLE attribute (`bleak/backends/client.py:41`), and
    `_get_services` returns it untouched unless it is None (`bleak/backends/bluezdbus/client.py:670`).
    Clearing it is therefore the entire rebuild mechanism, and a stub that made `services` a read-only
    property — the obvious simplification — would make the fix untestable while looking tidier."""

    def __init__(self, publish):
        self.services = None
        self._publish = publish

    async def _get_services(self):
        if self.services is None:
            self.services = self._publish()
        return self.services


class _FakeBleak:
    """Records the bleak calls _cpap_ble_connect makes and lets a test drive the notify callback.

    🔴 `disconnect()` NULLS `services`, AND THAT IS LOAD-BEARING — do not "simplify" it away. Real
    bleak's `disconnect()` ends with `assert self.services is None` (`_cleanup_all` resets the
    collection), so a stub that keeps its snapshot across the close lets a diagnostic that reads the
    snapshot AFTER disconnecting pass here while returning nothing on the box. That is exactly what
    happened: #2365's probe shipped green through this file and printed the byte-identical
    `no service snapshot (BleakError)` for 98 of 98 real events. The stub modelled the calls bleak
    receives and not the state bleak KEEPS, so the test encoded the shape and not the contract."""

    instances: "list[_FakeBleak]" = []
    # Annotated, not inferred: a bare `= None` types the attribute as `None`, so a subclass holding a
    # real service list is a mypy [assignment] error — and that count may only go DOWN.
    _services: "list | None" = _FULL_TREE  # class-level; a subclass overrides it or grows it per publish

    def __init__(self, addr, timeout=None, bluez=None, disconnected_callback=None):
        self.addr, self.bluez = addr, bluez
        # bleak's own ctor keyword (bleak/__init__.py), STORED rather than swallowed: the shim registers
        # a callback here and reads what it set, so a stub that accepted the kwarg and dropped it would
        # let the registration pass while the box never called anything — the class docstring's rule.
        self.disconnected_callback = disconnected_callback
        self.connected = False
        self.notify_cb = None
        self.written = []
        self.mtu_size = 100
        self.publishes = 0  # how many times BlueZ was asked for the object tree
        self._backend = _FakeBackend(self._publish)
        _FakeBleak.instances.append(self)

    def _publish(self):
        """The GATT objects BlueZ has exported SO FAR. Constant here; a subclass grows it per call,
        which is the whole of #2170's mechanism — see `_LatePublishBleak`."""
        self.publishes += 1
        return self._services

    @property
    def is_connected(self):
        return self.connected

    @property
    def services(self):
        # bleak's own `BleakClient.services` (bleak/__init__.py:711): reads the BACKEND's attribute and
        # raises rather than handing back an empty collection.
        if not self._backend.services:
            raise RuntimeError("Service Discovery has not been performed yet")
        return self._backend.services

    async def connect(self):
        self.connected = True
        await self._backend._get_services()  # bleak's backend connect does this (bluezdbus/client.py:325)

    async def start_notify(self, uuid, cb):
        self.notify_cb = cb

    async def write_gatt_char(self, uuid, chunk, response=True):
        self.written.append(bytes(chunk))

    async def disconnect(self):
        self.connected = False
        self._backend.services = None  # bleak: `_cleanup_all` resets it — see the class docstring
        # AND BLEAK FIRES THE CALLBACK FOR OUR OWN CLOSE TOO. It has one disconnected path, so the
        # callback cannot tell who asked; a stub that fired it only for an unsolicited drop would make
        # the shim's ours-vs-theirs guard untestable here and unfalsifiable on the box.
        if self.disconnected_callback is not None:
            self.disconnected_callback(self)


def test_cpap_ble_connect_wires_write_recv_and_disconnect(monkeypatch):
    import as11_link as L
    import capture
    import bleak

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)
    monkeypatch.setattr(capture.blestats, "_FAILURES", {})

    async def go():
        write, recv_frame, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1")
        client = _FakeBleak.instances[-1]
        assert client.connected and client.bluez == {"adapter": "hci1"}
        # write chunks the frame to (mtu-3) — a 250-byte frame over mtu 100 → step 97 → 3 chunks
        await write(b"x" * 250)
        assert len(client.written) == 3 and b"".join(client.written) == b"x" * 250
        # the notify callback reassembles FIG frames and recv_frame yields them
        frame = L.fig_frame(L.VCID_ENC_RX, b'{"id":1}')
        client.notify_cb(None, frame)
        vcid, payload = await recv_frame()
        assert vcid == L.VCID_ENC_RX and payload == b'{"id":1}'
        # one corrupt frame before a frame in three parts is one count in the published failures
        client.notify_cb(None, frame[:-1] + b"?")
        for part in (frame[:9], frame[9:20], bytearray(frame[20:])):
            client.notify_cb(None, part)
        assert await recv_frame() == (L.VCID_ENC_RX, b'{"id":1}')
        assert capture.blestats.failures("fig_crc", "AA:BB:CC:DD:E0:29") == {"payload": 1}
        await disconnect()
        assert not client.connected

    _run(go())


def test_cpap_ble_connect_without_an_adapter_passes_no_bluez_kwarg(monkeypatch):
    import capture
    import bleak

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)

    async def go():
        await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", None)
        assert _FakeBleak.instances[-1].bluez is None, "no hci → no bluez adapter kwarg"

    _run(go())


# ── the drop probe: residue 2026-10-19-post-drop-tail-needs-a-drop-instant-this-layer-never-sees ──
def _connect_with_probe(monkeypatch):
    """Connect through the stubbed bleak and hand back the client, the probe and the close."""
    import bleak
    import capture

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)

    async def go():
        _write, _recv, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1")
        probe = getattr(disconnect, "link_down", None)
        assert probe is not None, "the close carries no drop probe — `cpap_stream._start` reads this"
        return _FakeBleak.instances[-1], probe, disconnect

    return _run(go())


def test_the_connect_shim_registers_the_callback_WITH_BLEAK_and_reads_FALSE_on_a_live_link(monkeypatch):
    """The registration is asserted on the client, not on the shim: a callback the ctor swallowed would
    leave the probe permanently falsy and the post-drop tail permanently zero on the box."""
    client, probe, _disconnect = _connect_with_probe(monkeypatch)
    assert client.disconnected_callback is not None, "bleak was never asked to report the disconnect"
    assert not probe(), "a live link must read FALSE, so the tail counter can say `0` and mean it"


def test_an_UNSOLICITED_bleak_disconnect_makes_the_drop_probe_truthy(monkeypatch):
    """🔴 THE UNIT. The peripheral went away and nobody asked it to — every frame read from here on is
    the buffered tail (audit §7.3 measured one arriving ~230 ms later on real hardware)."""
    client, probe, _disconnect = _connect_with_probe(monkeypatch)
    client.disconnected_callback(client)  # bleak's own call signature: the client, positionally
    assert probe(), "an unsolicited drop was not seen, so no frame after it can be attributed to one"


def test_OUR_OWN_CLOSE_IS_NOT_A_DROP_so_the_probe_stays_falsy_through_disconnect(monkeypatch):
    """🔴 OURS IS NOT THEIRS. bleak has one disconnected path and fires the same callback for the close
    we asked for, so without the flag every clean stop would publish a post-drop tail — the shape that
    makes an ordinary night read as a drop on the evidence surface."""
    client, probe, disconnect = _connect_with_probe(monkeypatch)
    _run(disconnect())
    assert client.disconnected_callback is not None and not client.connected
    assert not probe(), "our own close counted as a drop — the closing flag was not raised before it"


def _probe_connector(probe):
    """A transport whose `disconnect` carries `probe` as its `link_down` attribute, or plain when None."""

    async def connect():
        async def write(_f):
            pass

        async def recv_frame():
            await asyncio.sleep(3600)

        async def disconnect():
            pass

        if probe is not None:
            disconnect.link_down = probe
        return write, recv_frame, disconnect

    return connect


def _probe_recording_pump():
    seen = {}

    async def pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, link_down=None):
        seen["link_down"] = link_down
        seen["called"] = True
        while should_stop is None or not should_stop.is_set():
            await asyncio.sleep(0.005)
        return 0

    return pump, seen


def test_the_controller_lifts_the_drop_probe_OFF_the_close_and_hands_it_to_the_pump():
    """The join the whole unit rests on: the instant is visible only in the connect layer and the frame
    boundary only in the pull loop, and this is the one hop between them."""

    async def go():
        def probe():
            return False

        pump, seen = _probe_recording_pump()
        c = CS.LiveStreamController(_ControllerBus(), _probe_connector(probe), _creds, _idle_devices, pump=pump)
        assert (await c.op("start"))["ok"] is True
        await asyncio.sleep(0.01)
        assert seen["link_down"] is probe, "the probe never reached the pump — the tail cannot be counted"
        await c.op("stop")

    _run(go())


def test_the_pump_IS_HANDED_THE_TRANSPORTS_OWN_write_AND_recv_frame():
    """The two positional arguments that ARE the radio. Every other test reaches the pump through them
    and would notice nothing if one arrived as None: the fake pumps here never call `write`, and
    `recv_frame` is a sleep that the cooperative stop abandons. Measured 2026-10-19,
    `_start__mutmut_134` and `_start__mutmut_135` replace one each with None and the suite stayed
    green — a stream that writes nothing and reads nothing, reported `ok`."""

    async def go():
        made, seen = {}, {}

        async def connect():
            async def write(_f):
                pass

            async def recv_frame():
                await asyncio.sleep(3600)

            async def disconnect():
                pass

            made["write"], made["recv_frame"] = write, recv_frame
            return write, recv_frame, disconnect

        async def pump(bus, write, recv_frame, pk, cid, *, should_stop=None, **kw):
            seen["write"], seen["recv_frame"] = write, recv_frame
            while should_stop is None or not should_stop.is_set():
                await asyncio.sleep(0.005)
            return 0

        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=pump)
        assert (await c.op("start"))["ok"] is True
        await asyncio.sleep(0.01)
        assert seen["write"] is made["write"], "the pump writes down the link this start opened"
        assert seen["recv_frame"] is made["recv_frame"], "the pump reads the link this start opened"
        await c.op("stop")

    _run(go())


def test_a_TRANSPORT_WITH_NO_PROBE_makes_the_byte_identical_pump_call_it_always_made():
    """Additive, not a widened contract: the injected triples in these tests and the fifteen P0 call
    sites carry no attribute, and for them the kwarg must be ABSENT rather than None — so the counter
    stays unmeasured and `lost_coverage` keeps saying so."""

    async def go():
        seen = {}

        async def pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, **kw):
            seen["kw"] = kw
            while should_stop is None or not should_stop.is_set():
                await asyncio.sleep(0.005)
            return 0

        c = CS.LiveStreamController(_ControllerBus(), _probe_connector(None), _creds, _idle_devices, pump=pump)
        assert (await c.op("start"))["ok"] is True
        await asyncio.sleep(0.01)
        assert "link_down" not in seen["kw"], f"a probe-less transport forwarded one: {seen['kw']}"
        await c.op("stop")

    _run(go())


# ── #2170: bleak's snapshot lacks the notify characteristic → close, reconnect ONCE on the same adapter ──
class BleakCharacteristicNotFoundError(Exception):
    """Same NAME as bleak's — capture matches by class name so the stubbed-bleak lanes need no bleak.exc."""


class _MissingCharBleak(_FakeBleak):
    """Raises the #2170 exception on the first N start_notify calls (class attribute), then behaves.

    Its snapshot holds the vendor service carrying only the WRITE characteristic — mechanism (b) of
    #2170, a collection bleak built before BlueZ published the notify characteristic. `_FakeBleak`
    drops it on `disconnect()`, so this snapshot is only readable BEFORE the leak guard closes.

    ⚠️ Its tree NEVER grows, so `_settle_gatt_chars` exhausts its rebuilds and the retry below is what
    recovers — which is the point: these tests pin the BACKSTOP, and deleting the settle must not turn
    any of them green by accident."""

    fail_first = 1
    _services = [_Svc(_VENDOR_SVC, [_Char(_GATT_TX_UUID, 0x0020)])]

    async def start_notify(self, uuid, cb):
        if len(_FakeBleak.instances) <= _MissingCharBleak.fail_first:
            raise BleakCharacteristicNotFoundError(uuid)
        await super().start_notify(uuid, cb)


class _LatePublishBleak(_FakeBleak):
    """BlueZ finishing the publish AFTER bleak snapshotted — #2170's actual mechanism, and the one
    thing `_settle_gatt_chars` exists to survive.

    The first publish returns the mid-publish tree the box logged (GAP alone, no characteristics);
    the `publish_at`-th returns the complete one. `start_notify` is NOT rigged to fail: if the settle
    works, the notify characteristic is simply there, and nothing in the retry path ever runs. That
    asymmetry is deliberate — a stub that also raised would let the retry rescue the test and the
    settle could be deleted without anything going red."""

    publish_at = 2

    def _publish(self):
        self.publishes += 1
        return _FULL_TREE if self.publishes >= type(self).publish_at else _MID_PUBLISH_TREE


def test_cpap_ble_connect_retries_once_when_the_snapshot_lacks_the_notify_char(monkeypatch, caplog):
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _MissingCharBleak.fail_first = 1
    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)  # its tree never grows; do not sleep through the settle
    monkeypatch.setattr(bleak, "BleakClient", _MissingCharBleak)

    async def go():
        with caplog.at_level(logging.WARNING, logger="capture"):
            write, recv_frame, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        first, second = _FakeBleak.instances
        assert not first.connected, "the leak guard closed the failed link before the retry"
        assert second.connected and second.bluez == {"adapter": "hci2"}, "the retry rides the SAME adapter"
        assert second.notify_cb is not None
        msg = next(r.getMessage() for r in caplog.records if "#2170" in r.getMessage())
        # the snapshot names what bleak HELD: service, characteristic uuid@handle — the write char only
        assert "0000fd56-0000-1000-8000-00805f9b34fb[a6220002-35f1-4b20-afae-cb089d2044aa@0x0020]" in msg
        assert "a6220003-35f1-4b20-afae-cb089d2044aa" in msg and "on hci2" in msg
        await disconnect()

    _run(go())


def test_cpap_ble_connect_retry_is_one_retry_not_a_loop(monkeypatch):
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _MissingCharBleak.fail_first = 99
    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)  # its tree never grows; do not sleep through the settle
    monkeypatch.setattr(bleak, "BleakClient", _MissingCharBleak)

    async def go():
        with pytest.raises(BleakCharacteristicNotFoundError):
            await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")

    _run(go())
    assert len(_FakeBleak.instances) == 2, "exactly one retry — a second identical failure raises, no loop"
    assert all(not c.connected for c in _FakeBleak.instances), "both links closed (#1770 leak guard)"


def test_cpap_ble_connect_retry_can_be_declined_and_other_errors_never_retry(monkeypatch):
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _MissingCharBleak.fail_first = 99
    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)  # its tree never grows; do not sleep through the settle
    monkeypatch.setattr(bleak, "BleakClient", _MissingCharBleak)
    with pytest.raises(BleakCharacteristicNotFoundError):
        _run(capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2", retry_missing_char=False))
    assert len(_FakeBleak.instances) == 1, "retry_missing_char=False → no second connect"

    class _OtherErrorBleak(_FakeBleak):
        async def start_notify(self, uuid, cb):
            raise RuntimeError("not the #2170 class")

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _OtherErrorBleak)
    with pytest.raises(RuntimeError):
        _run(capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2"))
    assert len(_FakeBleak.instances) == 1 and not _FakeBleak.instances[0].connected


# ── #2170, the REMEDY: rebuild bleak's snapshot instead of the link (capture._settle_gatt_chars) ──
def test_settle_rebuilds_the_snapshot_and_the_retry_never_runs(monkeypatch, caplog):
    """THE FIX, end to end. BlueZ publishes late; the settle rebuilds; `start_notify` finds the
    characteristic that was not there a moment ago; the link is never thrown away.

    ⚠️ The plant is `_LatePublishBleak` NOT rigging `start_notify` to raise. If it did, the #2365
    retry would rescue this test and `_settle_gatt_chars` could be deleted with everything still
    green — which is exactly how #2365's own diagnostic shipped blind."""
    import capture
    import bleak

    _FakeBleak.instances.clear()
    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)
    monkeypatch.setattr(bleak, "BleakClient", _LatePublishBleak)

    async def go():
        with caplog.at_level(
            logging.INFO, logger="tepna-capture"
        ):  # capture.py:89 — the logger is named for the SERVICE
            _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        assert len(_FakeBleak.instances) == 1, "ONE connect — the link was never thrown away"
        client = _FakeBleak.instances[0]
        assert client.connected and client.notify_cb is not None
        msg = next(r.getMessage() for r in caplog.records if "#2170" in r.getMessage())
        assert "appeared after 1 rebuild(s)" in msg and "BlueZ had not published" in msg
        assert "could not find" not in msg, "the retry path must not have run"
        await disconnect()

    _run(go())


def test_settle_is_silent_and_free_when_the_first_snapshot_is_complete(monkeypatch, caplog):
    """The ~95 % path: nothing missing ⇒ no rebuild, no sleep, no log line. A settle that chattered on
    every healthy connect would bury the ~98 lines a night that are the actual measurement."""
    import capture
    import bleak

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)  # full tree, published once at connect

    async def go():
        with caplog.at_level(
            logging.INFO, logger="tepna-capture"
        ):  # capture.py:89 — the logger is named for the SERVICE
            _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        client = _FakeBleak.instances[0]
        assert client.publishes == 1, "no rebuild was attempted"
        assert not [r for r in caplog.records if "#2170" in r.getMessage()]
        await disconnect()

    _run(go())


def test_settle_gives_up_after_a_bounded_number_of_rebuilds_and_says_so(monkeypatch):
    """A tree that never completes must NOT loop: bounded rebuilds, then the phrase that names the
    give-up, which the #2170 warning then carries beside the snapshot."""
    import capture

    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)
    client = _MissingCharBleak("AA:BB:CC:DD:E0:29")
    _run(client.connect())
    out = _run(capture._settle_gatt_chars(client, (_GATT_RX_UUID, _GATT_TX_UUID)))
    assert out.startswith(f"STILL absent after {capture._GATT_SETTLE_REBUILDS} rebuilds")
    assert _GATT_RX_UUID in out and _GATT_TX_UUID not in out, "names ONLY what is missing"
    # 1 publish at connect + one per rebuild — the bound is on rebuilds, not wall-clock
    assert client.publishes == 1 + capture._GATT_SETTLE_REBUILDS


def test_settle_reports_the_missing_char_in_the_2170_warning(monkeypatch, caplog):
    """When the settle cannot close the window the retry still runs — and the warning now says which
    of the two it was. Without `settle:` the line cannot distinguish "we never looked" from "we
    looked, waited, and it never came", and those want different next steps."""
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _MissingCharBleak.fail_first = 1
    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)
    monkeypatch.setattr(bleak, "BleakClient", _MissingCharBleak)

    async def go():
        with caplog.at_level(logging.WARNING, logger="capture"):
            _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        msg = next(r.getMessage() for r in caplog.records if "could not find" in r.getMessage())
        assert "settle: STILL absent after" in msg
        await disconnect()

    _run(go())


def test_gatt_missing_reports_unreadable_as_none_never_as_absent():
    """∅ The distinction the whole settle rests on. A client with no snapshot has not told us the
    characteristic is missing — it has told us nothing, and returning `()` there would read as
    "everything present" while returning the uuids would fabricate the finding."""
    import capture

    class _NoSnapshot:
        @property
        def services(self):
            raise RuntimeError("Service Discovery has not been performed yet")

    assert capture._gatt_missing(_NoSnapshot(), (_GATT_RX_UUID,)) is None
    assert _run(capture._settle_gatt_chars(_NoSnapshot(), (_GATT_RX_UUID,))) == "snapshot unreadable"

    complete = _FakeBleak("AA:BB:CC:DD:E0:29")
    _run(complete.connect())
    assert capture._gatt_missing(complete, (_GATT_RX_UUID, _GATT_TX_UUID)) == ()
    # UUID case is not a fact about the device — bleak normalizes, the fake does not
    assert capture._gatt_missing(complete, (_GATT_RX_UUID.upper(),)) == ()


def test_settle_degrades_when_bleak_exposes_no_rebuild(monkeypatch):
    """A bleak that renames `_backend` or `_get_services` must fall back to the #2365 reconnect, not
    raise a new exception type into the leak guard. The getattr guards are the whole reason a private
    attribute is acceptable here."""
    import capture

    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)
    client = _MissingCharBleak("AA:BB:CC:DD:E0:29")
    _run(client.connect())

    class _NoRebuildBackend:  # a snapshot that READS but exposes no `_get_services`
        services = _MissingCharBleak._services

    client._backend = _NoRebuildBackend()
    assert _run(capture._gatt_rebuild(client)) is False
    out = _run(capture._settle_gatt_chars(client, (_GATT_RX_UUID,)))
    assert out == "absent, and this bleak exposes no way to rebuild the snapshot"
    # and the snapshot is untouched — a degraded rebuild must not destroy the evidence either
    assert capture._gatt_snapshot(client).startswith(_VENDOR_SVC)

    client._backend = None  # `_backend` itself renamed away: unreadable, NOT absent
    assert capture._gatt_missing(client, (_GATT_RX_UUID,)) is None


def test_a_failed_rebuild_puts_the_snapshot_back(monkeypatch):
    """🔴 The rebuild clears `services` BEFORE it can fail, so a raise would leave the client with no
    snapshot at all — and `_gatt_snapshot` would then print "no service snapshot" for a reason that
    has nothing to do with the failure being diagnosed. That is #2365's blindness with a new cause,
    so the collection is restored on the way out."""
    import capture

    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)
    client = _MissingCharBleak("AA:BB:CC:DD:E0:29")
    _run(client.connect())
    held = client._backend.services

    async def _boom():
        raise OSError("bus went away mid-rebuild")

    client._backend._get_services = _boom
    with pytest.raises(OSError):
        _run(capture._gatt_rebuild(client))
    assert client._backend.services is held, "the evidence survived the failed rebuild"
    out = _run(capture._settle_gatt_chars(client, (_GATT_RX_UUID,)))
    assert out == "absent; the rebuild raised OSError on attempt 1"


def test_settle_reports_a_rebuild_that_left_nothing_readable(monkeypatch):
    """The rebuild succeeded and the client STILL cannot be read — the link dropped underneath it.
    Distinct from "still absent": nothing was examined, so nothing may be claimed about the tree."""
    import capture

    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)
    client = _MissingCharBleak("AA:BB:CC:DD:E0:29")
    _run(client.connect())

    async def _empties():
        client._backend.services = None
        return None

    client._backend._get_services = _empties
    assert _run(capture._settle_gatt_chars(client, (_GATT_RX_UUID,))) == "unreadable after 1 rebuild(s)"


def test_gatt_snapshot_names_what_bleak_held_or_says_it_held_nothing():
    import capture

    class _NoSnapshot:
        @property
        def services(self):
            raise RuntimeError("Service Discovery has not been performed yet")

    class _Empty:
        services = []

    class _Held:
        services = _MissingCharBleak._services

    assert capture._gatt_snapshot(_NoSnapshot()) == "no service snapshot (RuntimeError)"
    assert capture._gatt_snapshot(_Empty()) == "empty snapshot"
    assert capture._gatt_snapshot(_Held()) == (
        "0000fd56-0000-1000-8000-00805f9b34fb[a6220002-35f1-4b20-afae-cb089d2044aa@0x0020]"
    )


def test_gatt_link_state_separates_a_dropped_link_from_an_unreadable_one():
    """∅ The three answers are `connected`, `DISCONNECTED` and `unknown` — and the third may never
    collapse into the second. bleak's `is_connected` raises once the backend is torn down, so a
    `except: return False` here would report "the peer dropped" every time the probe merely could not
    look, manufacturing the exact finding #2170 is trying to measure."""
    import capture

    class _Up:
        is_connected = True

    class _Down:
        is_connected = False

    class _Unreadable:
        @property
        def is_connected(self):
            raise RuntimeError("backend is gone")

    assert capture._gatt_link_state(_Up()) == "connected"
    assert capture._gatt_link_state(_Down()) == "DISCONNECTED"
    assert capture._gatt_link_state(_Unreadable()) == "unknown (RuntimeError)"


def test_the_snapshot_and_link_state_are_read_BEFORE_the_leak_guard_closes_the_link(monkeypatch, caplog):
    """🔴 THE #2365 DEFECT, pinned. `client.disconnect()` nulls bleak's service collection — it ends
    with `assert self.services is None` — so a diagnostic that reads the snapshot AFTER the close can
    only ever print "no service snapshot", whatever happened. Measured on vigil 2026-09-09: 98 of 98
    events byte-identical, from a probe that never examined its subject.

    The assertion is that the log carries what bleak HELD AT THE FAILURE, which is unreachable once
    the guard has run — `_FakeBleak.disconnect()` drops `_services` exactly as bleak does, so this
    test REDS against the old ordering rather than passing on a stub that kept its state."""
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _MissingCharBleak.fail_first = 1
    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)  # its tree never grows; do not sleep through the settle
    monkeypatch.setattr(bleak, "BleakClient", _MissingCharBleak)

    async def go():
        with caplog.at_level(logging.WARNING, logger="capture"):
            _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        first = _FakeBleak.instances[0]
        # The evidence is genuinely GONE by the time the guard finishes — so a log line that still
        # names it can only have read it beforehand. This is the plant: without it the assertions
        # below pass against either ordering.
        assert capture._gatt_snapshot(first) == "no service snapshot (RuntimeError)"
        assert capture._gatt_link_state(first) == "DISCONNECTED"

        msg = next(r.getMessage() for r in caplog.records if "#2170" in r.getMessage())
        assert "a6220002-35f1-4b20-afae-cb089d2044aa@0x0020" in msg, "the snapshot bleak held at failure"
        assert "link at failure: connected" in msg, "the link WAS up — mechanism (b), not a peer drop"
        assert "although the link is up" not in msg, "the retired claim was asserted, never measured"
        await disconnect()

    _run(go())


# ── P1+P3 wiring: durable sink ordering (INV9) + non-fatal-but-loud sink failure ────────────────────
class _SnapSink:
    """Records how many bus pushes had happened at the moment its on_batch ran — proves ordering."""

    def __init__(self, bus):
        self._bus = bus
        self.snaps = []
        self.closed = False

    def open(self, channels, fs):
        pass

    def on_batch(self, batch):
        self.snaps.append(len(self._bus.pushed))

    def close(self):
        self.closed = True


def test_the_durable_sink_writes_before_the_bus_push():
    """INV9: the authoritative record lands before the bus push. Each batch pushes 2 (flow+pressure), so
    the sink sees 0 pushes on batch 1 (it ran first) and only batch 1's 2 pushes on batch 2."""
    bus = FakeBus()
    sink = _SnapSink(bus)
    dev = FakeDev(_handshake() + [_ack(), _data([0.1], [5.0]), _data([0.2], [5.1])])
    _run(
        CS.stream_to_bus(
            bus,
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=2,
            extra_sinks=[sink],
        )
    )
    assert sink.snaps == [0, 2]  # durable-before-bus, every batch
    assert len(bus.pushed) == 4 and sink.closed


class _RaisingSink:
    def __init__(self):
        self.batches = 0
        self.closed = False

    def open(self, channels, fs):
        pass

    def on_batch(self, batch):
        self.batches += 1
        raise OSError("disk full")

    def close(self):
        self.closed = True


def test_a_sink_write_failure_is_counted_and_the_stream_survives(caplog):
    """Non-fatal but LOUD: the stream keeps delivering, the bus keeps getting pushed, and every sink
    failure is counted (sink_errors) and logged — never a silent drop, never a stream kill."""
    sink = _RaisingSink()
    dev = FakeDev(_handshake() + [_ack(), _data([0.1], [5.0]), _data([0.2], [5.1])])
    bus = FakeBus()
    with caplog.at_level(logging.WARNING):
        delivered = _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=2,
                extra_sinks=[sink],
            )
        )
    assert delivered == 2  # stream survived both batches despite the raises
    assert sink.batches == 2 and sink.closed  # sink kept being called, and was closed
    assert len(bus.pushed) == 4  # the bus STILL got every push (failure didn't block it)
    assert "'sink_errors': 2" in caplog.text  # the gap-accounting summary carries the count
    assert "sink_errors=1" in caplog.text  # each failure logged loudly as it happened
    # ⚠️ A FAILING SINK IS STILL TIMED. The timing sits in a `finally`, so a write that raises is
    # counted up to the failure rather than vanishing from the record — otherwise the slowest
    # writes, the ones that time out and then raise, would be exactly the ones never measured.
    assert "'sink_max_ms'" in caplog.text


class _QuietSink:
    def __init__(self):
        self.batches = 0

    def open(self, channels, fs):
        pass

    def on_batch(self, batch):
        self.batches += 1

    def close(self):
        pass


def test_a_CLEAN_sink_write_logs_NOTHING_at_error_level(caplog):
    """THE PLANT for #2641's regression: the timing `finally` was inserted between the `except` and
    its `_log.exception`, which moved the log INTO the finally — so every successful write logged
    "CPAP durable sink failed … (sink_errors=0)" with `NoneType: None` for a traceback. Measured on
    vigil 2026-09-19: 12,772 ERROR lines in 48 min. The loud-failure contract is only a contract if
    success is quiet; this pins that a clean batch produces zero ERROR records and `sink_errors` 0,
    while the write is still timed."""
    sink = _QuietSink()
    dev = FakeDev(_handshake() + [_ack(), _data([0.1], [5.0]), _data([0.2], [5.1])])
    bus = FakeBus()
    with caplog.at_level(logging.INFO):
        delivered = _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=2,
                extra_sinks=[sink],
            )
        )
    assert delivered == 2 and sink.batches == 2
    errors = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert errors == [], [r.getMessage() for r in errors]
    assert "durable sink failed" not in caplog.text
    assert "'sink_errors': 0" in caplog.text
    assert "'sink_max_ms'" in caplog.text  # timing still taken on the success path
    assert "'sink_max_ms': None" not in caplog.text, (
        "a sink that raised was still entered and left — it must be timed, not unmeasured"
    )


def test_controller_hands_both_sinks_to_the_pump_raw_record_first():
    """The durable raw record and the EDF sink are both fresh per session and both handed to the pump —
    with the raw record FIRST (the authoritative copy leads). Coverage alone can't see this; a wrong
    order or a dropped sink would pass at 100% branch, so it is asserted as a contract."""

    def go_body():
        async def go():
            async def connect():
                async def write(_f):
                    pass

                async def recv_frame():
                    await asyncio.sleep(3600)

                return write, recv_frame, (lambda: None)

            raw_made, edf_made, seen = [], [], {}

            def raw_factory():
                s = _RecordingSink()
                raw_made.append(s)
                return s

            def edf_factory():
                s = _RecordingSink()
                edf_made.append(s)
                return s

            async def pump(bus, write, recv_frame, pk, cid, *, channels=None, extra_sinks=None, should_stop=None):
                seen["extra_sinks"] = extra_sinks
                while should_stop is None or not should_stop.is_set():
                    await asyncio.sleep(0.005)
                return 0

            c = CS.LiveStreamController(
                _ControllerBus(),
                connect,
                _creds,
                _idle_devices,
                pump=pump,
                raw_record_factory=raw_factory,
                edf_sink_factory=edf_factory,
            )
            await c.op("start")
            await asyncio.sleep(0.01)
            assert len(raw_made) == 1 and len(edf_made) == 1
            assert seen["extra_sinks"] == [raw_made[0], edf_made[0]], "raw record leads, then the EDF"
            await c.op("stop")

        _run(go())

    go_body()


def test_build_controller_wires_the_raw_record_sink_when_configured(tmp_path):
    """cpap.ble_stream.raw_record_dir enables the durable JSONL raw record (INV9). session_id is a
    host-authored acquisition-run id; device_id is the provisional serial (UNKNOWN when absent)."""
    import capture
    import cpap_record

    out = tmp_path / "cpap-raw"
    cfg = {"cpap": {"ble_stream": {"raw_record_dir": str(out), "serial": "23211234567"}}}
    ctl = capture._build_cpap_controller(object(), cfg, str(tmp_path / "config.yaml"))
    assert ctl._raw_record_factory is not None, "raw_record_dir enables the sink"
    sink = ctl._raw_record_factory()
    assert isinstance(sink, cpap_record.RawRecordSink)
    assert sink._device_id == "23211234567"
    assert sink._session_id and sink._path.endswith(".jsonl") and "cpap-raw-" in sink._path
    # serial absent → provisional placeholder, never a wrong guess
    ctl2 = capture._build_cpap_controller(
        object(), {"cpap": {"ble_stream": {"raw_record_dir": str(out)}}}, str(tmp_path / "c.yaml")
    )
    assert ctl2._raw_record_factory()._device_id == "UNKNOWN"


def test_build_controller_leaves_the_raw_record_off_without_a_dir(tmp_path):
    import capture

    ctl = capture._build_cpap_controller(object(), {"cpap": {}}, str(tmp_path / "config.yaml"))
    assert ctl._raw_record_factory is None


# ── ACTING: therapy-end auto-stop (TherapyEndSink) ───────────────────────────────────────────────
# The stream kept running and writing EDF after the owner stopped the machine (2026-08-25). These pin
# the sink that ends it — and, just as hard, that it does NOT end it on a silence short enough to be
# an apnea. The second assertion is the one that matters: a too-eager stop loses a night.


def _batch(flow_vals):
    return {"channels": {"PatientFlow": list(flow_vals)}, "interval_ms": 40}


def test_therapy_end_sink_stops_after_sustained_zero_flow():
    ev = asyncio.Event()
    ended = []
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=2.0, on_end=lambda: ended.append(1))
    s.open(CS.BRP_CHANNELS, 25.0)
    # 2 s at 25 Hz = 50 quiet samples; feed 60 of the REAL measured idle value (-0.01 L/s).
    s.on_batch(_batch([-0.01] * 60))
    assert ev.is_set(), "sustained zero flow must end the stream"
    assert s.fired is True and ended == [1]


def test_therapy_end_sink_does_NOT_stop_on_an_apnea_length_silence():
    # THE EXPENSIVE DIRECTION. A genuine apnea is silent too. A sink that stops here would truncate a
    # night mid-sleep and the loss would look like a clean shutdown.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=120.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([0.0] * (30 * 25)))  # 30 s of silence — a long apnea
    assert not ev.is_set(), "a 30 s silence is an apnea, NOT the end of therapy"
    assert s.fired is False


def test_therapy_end_sink_resets_the_hold_on_any_real_breath():
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([0.0] * 40))  # 40 quiet (needs 50)
    s.on_batch(_batch([18.0]))  # one real breath → hold RESETS
    s.on_batch(_batch([0.0] * 40))  # 40 more; without the reset this would total 80
    assert not ev.is_set(), "a breath between quiet runs must reset the hold, not accumulate"


def test_therapy_end_sink_stops_on_flow_FROZEN_outside_eps():
    # 2026-10-18: the blower stopped and flow froze at -0.11 L/s, 0.01 outside eps 0.10. The value check
    # alone never fired and the stream ran on for hours. A frozen value is the idle machine, whatever
    # offset the device picks.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.10, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([-0.11] * 60))
    assert ev.is_set(), "flow frozen at one value for the hold must end the stream"


def test_therapy_end_sink_times_the_hold_at_the_observed_rate_not_the_requested_one():
    """open() gets the REQUESTED 25 Hz. A batch reporting 20 ms runs at 50 Hz, so 2 s is 100 samples;
    one reporting 80 ms runs at 12.5 Hz, so 2 s is 25 samples."""
    fast = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.5, hold_s=2.0)
    fast.open(CS.BRP_CHANNELS, 25.0)
    fast.on_batch({"channels": {"PatientFlow": [0.0] * 99}, "interval_ms": 20})
    assert fast.fired is False, "99 samples at 50 Hz is 1.98 s, under the hold"
    fast.on_batch({"channels": {"PatientFlow": [0.0]}, "interval_ms": 20})
    assert fast.fired is True
    slow = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.5, hold_s=2.0)
    slow.open(CS.BRP_CHANNELS, 25.0)
    slow.on_batch({"channels": {"PatientFlow": [0.0] * 25}, "interval_ms": 80})
    assert slow.fired is True, "25 samples at 12.5 Hz is the full 2 s hold"


@pytest.mark.parametrize("iv,fs", [(1, 1000.0), (0.5, 2000.0)])
def test_therapy_end_sink_reads_an_interval_of_ONE_ms_or_less_as_a_rate(iv, fs):
    """Any positive finite interval is a rate, 1 ms and under included. 0.1 s of hold at 1000 Hz is
    100 samples, not the 2.5 samples the requested 25 Hz would give."""
    s = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.5, hold_s=0.1)
    s.open(CS.BRP_CHANNELS, 25.0)
    n = int(0.1 * fs)
    s.on_batch({"channels": {"PatientFlow": [0.0] * (n - 1)}, "interval_ms": iv})
    assert s.fired is False, f"{n - 1} samples at {fs:.0f} Hz is under the hold"
    s.on_batch({"channels": {"PatientFlow": [0.0]}, "interval_ms": iv})
    assert s.fired is True


@pytest.mark.parametrize("iv", [None, 0, -40, True, float("inf"), float("nan"), "40"])
def test_therapy_end_sink_keeps_its_rate_when_a_batch_reports_no_usable_interval(iv):
    # A zero or infinite interval would set a zero rate, and a zero rate fires on the first quiet sample.
    s = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.5, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch({"channels": {"PatientFlow": [0.0] * 49}, "interval_ms": iv})
    assert s.fired is False
    s.on_batch({"channels": {"PatientFlow": [0.0]}, "interval_ms": iv})
    assert s.fired is True


def test_therapy_end_sink_frozen_run_SHORTER_than_the_hold_does_not_stop():
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.10, hold_s=120.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([-0.11] * (30 * 25)))  # 30 s frozen: under the 120 s hold
    assert not ev.is_set()


def test_therapy_end_sink_carries_the_frozen_value_ACROSS_batches():
    # The pump delivers small batches; the previous sample must survive the batch boundary, or a
    # frozen run is cut into pieces that each restart at one quiet sample.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.10, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    for _ in range(60):
        s.on_batch(_batch([0.52]))
    assert ev.is_set(), "a frozen run delivered one sample per batch must still reach the hold"


def test_therapy_end_sink_does_NOT_stop_on_breathing_that_repeats_values():
    # Real flow repeats a value for a sample or two (measured: at most 3.3 s on 55 nights). Changing
    # values outside eps must keep resetting the hold.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.10, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([0.30, 0.30, 0.50, 0.50, -0.40, -0.40] * 200))
    assert not ev.is_set(), "breathing with repeated pairs is not a frozen machine"


def test_therapy_end_sink_an_unreadable_sample_breaks_the_frozen_run():
    # A None between two equal values is no evidence that the value held; the run restarts.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.10, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([-0.11] * 40 + [None] + [-0.11] * 40))
    assert not ev.is_set(), "the run must restart after an unreadable sample"
    s.on_batch(_batch([-0.11] * 10))  # 39 + 10 = 49 quiet: the run's first sample repeats nothing
    assert not ev.is_set()
    s.on_batch(_batch([-0.11]))  # the 50th
    assert ev.is_set(), "the run after the gap still reaches the hold on its own"


def test_therapy_end_sink_times_from_SAMPLES_not_wall_clock():
    # A stalled link delivers nothing; the timer must not age while no data arrives, or a dropout
    # reads as "therapy ended" and the stream stops itself off a dead link.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([0.0] * 10))
    time.sleep(0.05)  # wall time passes, NO samples arrive
    assert not ev.is_set(), "no samples => no progress toward the stop"


def test_therapy_end_sink_keeps_its_default_rate_on_a_bad_fs():
    # `open` is handed whatever the pump computed; a non-positive or non-numeric fs must not become the
    # time of a sample, or the stop threshold silently changes with a malformed rate.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 0)
    assert s._iv_ms == 40.0
    s.open(CS.BRP_CHANNELS, None)
    assert s._iv_ms == 40.0


def test_therapy_end_sink_is_idempotent_after_firing():
    # The pump drains late batches AFTER should_stop is set (DRAIN-ON-DISCONNECT), so on_batch WILL be
    # called again post-fire. It must be a no-op, not a second stop or a re-log.
    ev = asyncio.Event()
    fired = []
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=1.0, on_end=lambda: fired.append(1))
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([0.0] * 30))
    assert s.fired and fired == [1]
    s.on_batch(_batch([0.0] * 30))  # late batch after the stop
    assert fired == [1], "must not fire twice"


def test_therapy_end_sink_close_is_a_noop():
    # Sink contract: open/on_batch/close. close() has nothing to finalize — it holds no file — but it
    # MUST exist and be safe, because the pump closes every sink in its finally.
    s = CS.TherapyEndSink(asyncio.Event())
    assert s.close() is None


def test_therapy_end_sink_fires_without_an_on_end_callback():
    # on_end is optional (the daemon may not want a hook). The stop must still be set.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=1.0)  # no on_end
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([0.0] * 30))
    assert ev.is_set() and s.fired


# ── #3659 diff-scoped survivors. Each test below names the mutant class it separates. ────────────


def _alternating(n, a, b):
    """n quiet samples that never repeat back to back, so only the |x| <= eps arm can count them."""
    return [a if i % 2 == 0 else b for i in range(n)]


def test_therapy_end_sink_DEFAULT_hold_is_120_s_to_the_sample():
    # The default is the shipped behaviour. 120 s at 25 Hz is 3000 quiet samples: 2999 must not stop,
    # the 3000th must. A fresh sink starts at zero quiet samples, so no sample is counted twice.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch(_alternating(2999, 0.0, 0.1)))
    assert not ev.is_set(), "2999 quiet samples are 1 short of the 120 s default"
    s.on_batch(_batch([0.0]))
    assert ev.is_set(), "the 3000th quiet sample reaches the 120 s default"


def test_therapy_end_sink_DEFAULT_eps_is_half_a_litre_per_second():
    # |1.0| L/s is breathing under the 0.5 default. Alternating signs keep the frozen arm out of it.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch(_alternating(3100, 1.0, -1.0)))
    assert not ev.is_set(), "flow of 1.0 L/s is outside the 0.5 L/s default"


def test_therapy_end_sink_counts_flow_EXACTLY_at_eps_as_quiet():
    # The bound is inclusive: |x| == eps is quiet. Alternating +eps and -eps never repeats a value.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=1.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch(_alternating(25, 0.5, -0.5)))
    assert ev.is_set(), "25 samples at exactly eps must reach a 1 s hold"


def test_therapy_end_sink_restarts_the_count_at_ZERO_after_an_unreadable_sample():
    # After a None the next quiet sample is the run's FIRST: 24 must not stop a 1 s hold, the 25th must.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.5, hold_s=1.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch(_batch([0.0] * 10 + [None] + _alternating(24, 0.0, 0.1)))
    assert not ev.is_set(), "24 quiet samples after the gap are 1 short of the hold"
    s.on_batch(_batch([0.0]))
    assert ev.is_set(), "the 25th quiet sample after the gap reaches the hold"


def test_therapy_end_sink_logs_the_stop_with_its_eps_and_hold(caplog):
    # The log line is the only operator-visible witness that the auto-stop, not the button, ended the
    # stream. It must render, and it must carry the thresholds that made the decision.
    ev = asyncio.Event()
    s = CS.TherapyEndSink(ev, flow_eps=0.25, hold_s=1.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        s.on_batch(_batch([0.0] * 25))
    msgs = [r.getMessage() for r in caplog.records if "therapy end detected" in r.getMessage()]
    assert msgs == ["CPAP therapy end detected — flow |x| <= 0.25 or frozen for 1 s; stopping the stream"]


def test_controller_appends_the_therapy_end_sink_LAST():
    """ACTING wiring. Order is load-bearing: the durable sinks must persist the triggering batch BEFORE
    the therapy-end sink sets should_stop, or the batch that ends the session is the one batch lost."""

    async def go():
        connect, _events = _connector()
        made, seen = [], {}

        def edf_factory():
            s = _RecordingSink()
            made.append(s)
            return s

        def therapy_factory(stop_ev):
            seen["stop_arg"] = stop_ev
            s = CS.TherapyEndSink(stop_ev, hold_s=1.0)
            made.append(s)
            return s

        async def pump(bus, write, recv_frame, pk, cid, *, channels=None, extra_sinks=None, should_stop=None):
            seen["extra_sinks"] = list(extra_sinks or ())
            seen["should_stop"] = should_stop
            while should_stop is None or not should_stop.is_set():
                await asyncio.sleep(0.005)
            return 0

        c = CS.LiveStreamController(
            _ControllerBus(),
            connect,
            _creds,
            _idle_devices,
            pump=pump,
            edf_sink_factory=edf_factory,
            therapy_end_factory=therapy_factory,
        )
        await c.op("start")
        await asyncio.sleep(0.01)
        sinks = seen["extra_sinks"]
        assert len(sinks) == 2, "both the durable sink and the therapy-end sink reach the pump"
        assert isinstance(sinks[-1], CS.TherapyEndSink), "the therapy-end sink must be LAST"
        assert isinstance(sinks[0], _RecordingSink), "the durable sink runs first"
        # The sink must hold the SAME event the pump watches, or the auto-stop sets a flag nobody reads
        # and the session runs until the button. `TherapyEndSink(None)` constructs happily, so the
        # argument is invisible until it is compared: measured 2026-10-19, `_start__mutmut_112` passes
        # None and every assertion above still held.
        assert isinstance(seen["should_stop"], asyncio.Event)
        assert seen["stop_arg"] is seen["should_stop"], "the acting sink sets the event the pump watches"
        await c.op("stop")

    _run(go())


def test_controller_without_a_therapy_factory_gets_no_acting_sink():
    async def go():
        connect, _events = _connector()
        seen = {}

        async def pump(bus, write, recv_frame, pk, cid, *, channels=None, extra_sinks=None, should_stop=None):
            seen["extra_sinks"] = extra_sinks
            while should_stop is None or not should_stop.is_set():
                await asyncio.sleep(0.005)
            return 0

        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=pump)
        await c.op("start")
        await asyncio.sleep(0.01)
        assert not seen["extra_sinks"], "acting OFF by default — no sink, prior behaviour exactly"
        await c.op("stop")

    _run(go())


def test_flow_bus_unit_matches_the_edf_flow_unit():
    """PatientFlow bus channel and the EDF Flow channel are ONE physical stream (flow_to_lps is
    identity — flow pinned L/s, CPAP-EDF-WRITER-FOLLOWUPS s1), so their units MUST agree. The bus
    label read 'L/min' for L/s data — a ~60x mislabel on the monitor. Differential regression so the
    two representations cannot diverge again (the EDF side was tested, the bus side was not)."""
    import cpap_edf

    edf_flow_unit = next(dim for name, dim, *_ in cpap_edf._BRP_SPECS if name.startswith("Flow")).strip()
    assert edf_flow_unit == "L/s"
    assert CS.BRP_CHANNELS["PatientFlow"][2] == edf_flow_unit


def test_pressure_bus_unit_matches_the_edf_pressure_unit():
    """MaskPressure is one physical channel with two representations: the bus shows 'cmH₂O' (Unicode
    subscript, for the monitor) and the EDF header writes ASCII 'cmH2O' (EDF dims are ASCII). They must
    agree after that deliberate charset normalization — locking the pair the way the flow pair is locked
    (the EDF side is unit-tested, the bus side was not)."""
    import cpap_edf

    def _ascii(u):
        return u.replace("₂", "2")

    edf_press_unit = next(dim for name, dim, *_ in cpap_edf._BRP_SPECS if name.startswith("Press")).strip()
    assert edf_press_unit == "cmH2O"
    assert _ascii(CS.BRP_CHANNELS["MaskPressure"][2]) == edf_press_unit


async def _idle_pump_sinks(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, extra_sinks=None):
    """`_idle_pump`, but accepting the `extra_sinks` kwarg the controller passes when a sink factory
    is configured — the tests below configure real sinks, so the plain idle pump rejects the call."""
    while should_stop is None or not should_stop.is_set():
        await asyncio.sleep(0.005)
    return 0


def test_ended_on_flow_tells_the_flow_hold_from_every_other_end():
    """Auto-start restarts a stream that the flow hold did not end, so this answer must be per session.

    The second session is the trap: a flag kept from the first one would call its link drop a normal end."""

    async def go():
        seen, quiet = [], [True, False]

        async def pump(bus, write, recv_frame, pk, cid, *, channels=None, extra_sinks=None, should_stop=None):
            if quiet.pop(0):
                extra_sinks[-1].fired = True
            return 0

        c = CS.LiveStreamController(
            _ControllerBus(),
            _connector()[0],
            _creds,
            _idle_devices,
            pump=pump,
            therapy_end_factory=lambda stop: CS.TherapyEndSink(stop),
        )
        seen.append(c.ended_on_flow)
        for _ in range(2):
            await c.op("start")
            await asyncio.sleep(0.01)
            assert not c._running()
            seen.append(c.ended_on_flow)
        c._therapy_end_factory = None
        c._pump = _idle_pump_sinks
        await c.op("start")
        seen.append(c.ended_on_flow)
        await c.op("stop")
        return seen

    assert _run(go()) == [None, True, False, None], "before a session · flow hold · drop · no sink armed"


# ── last_sink_paths against the REAL sinks (the seam every prior test stubbed) ───────────────────────
# The eager-start bar says a discarded false start leaves no orphan. Its only test drove
# `_cpap_autostart_loop` with `get_last_paths=lambda: ["/x/raw.jsonl", "/x/night.edf"]` — literal
# strings — so it pinned the loop's bookkeeping and never once asked the controller what it would
# actually return. What it actually returned was `[None]`: `RawRecordSink` names its file `_path` and
# was filtered out by a `hasattr(s, "path")` test, and `EdfSink.path` is None until its first dated
# batch, which had not happened when the old code snapshotted. `unlink(None)` then raised TypeError —
# not FileNotFoundError, not OSError — and killed the auto-start task for the rest of the night.
def test_last_sink_paths_names_the_raw_record_which_hasattr_path_silently_dropped(tmp_path):
    """The authoritative INV9 artifact must be in the discard list. It publishes `_path`, not `path`."""
    import cpap_record

    raw = str(tmp_path / "night.jsonl")

    async def go():
        c = CS.LiveStreamController(
            _ControllerBus(),
            _connector()[0],
            _creds,
            _idle_devices,
            pump=_idle_pump_sinks,
            raw_record_factory=lambda: cpap_record.RawRecordSink(raw, device_id="AS11", session_id="s1", provenance={}),
        )
        await c.op("start")
        await asyncio.sleep(0.01)
        got = c.last_sink_paths
        await c.op("stop")
        return got

    assert _run(go()) == [raw], "the raw record must be named for discard, not silently kept"


def test_last_sink_paths_never_yields_a_None_for_an_edf_that_has_no_name_yet(tmp_path):
    """An EDF sink that has taken no dated batch has no filename. The honest answer is 'nothing to
    delete', never `[None]` — a None reaches unlink() as a TypeError that no caller catches."""
    import cpap_edf_writer

    async def go():
        c = CS.LiveStreamController(
            _ControllerBus(),
            _connector()[0],
            _creds,
            _idle_devices,
            pump=_idle_pump_sinks,
            edf_sink_factory=lambda: cpap_edf_writer.EdfSink(str(tmp_path), "TESTSERIAL"),
        )
        await c.op("start")
        await asyncio.sleep(0.01)
        got = c.last_sink_paths
        await c.op("stop")
        return got

    got = _run(go())
    assert None not in got, f"a None path would crash the discard loop, got {got!r}"
    assert got == [], "an unopened EDF contributes no path at all"


def test_last_sink_paths_is_resolved_when_asked_not_snapshotted_at_start(tmp_path):
    """The property must answer with what is true NOW. The old code answered at _start, before the
    pump could give the EDF a name, and froze that wrong answer for the session."""
    import cpap_edf_writer

    sink = cpap_edf_writer.EdfSink(str(tmp_path), "TESTSERIAL")

    async def go():
        c = CS.LiveStreamController(
            _ControllerBus(),
            _connector()[0],
            _creds,
            _idle_devices,
            pump=_idle_pump_sinks,
            edf_sink_factory=lambda: sink,
        )
        await c.op("start")
        await asyncio.sleep(0.01)
        before = c.last_sink_paths
        sink._final = str(tmp_path / "20260902_230000_BRP.edf")  # what the first dated batch does
        after = c.last_sink_paths
        await c.op("stop")
        return before, after

    before, after = _run(go())
    assert before == [], "no name yet ⇒ nothing to discard"
    assert after == [str(tmp_path / "20260902_230000_BRP.edf")], "a later name must be seen"


def test_a_connect_that_records_NO_gatt_table_logs_nothing_about_it(monkeypatch, caplog):
    """GATT-HANDLE-MAP-2026-09-17, the quiet half. `_gatt_record_table` is best-effort and returns ""
    when there was nothing to record — an unreadable or empty snapshot, or a map that refused the
    write. That path must be SILENT, not log an empty phrase: this runs on every CPAP connect, and a
    line that says nothing on a healthy box is the noise §14's night report exists to avoid.

    It is also the branch no other test reaches — every fake client here publishes a non-empty tree,
    so without this the `if recorded:` false arm is never taken and coverage reports a partial."""
    import capture
    import bleak

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)

    async def _nothing(_client, _addr, **_kw):
        return ""

    monkeypatch.setattr(capture, "_gatt_record_table", _nothing)

    async def go():
        with caplog.at_level(logging.INFO, logger="capture"):
            _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        assert not [r for r in caplog.records if "GATT table recorded" in r.getMessage()]
        await disconnect()

    _run(go())


# ── THE ORACLE — GATT-HANDLE-MAP-2026-09-17 §2b③ ───────────────────────────────────────────────────
def _settle_args(monkeypatch, capture_mod):
    """Capture what `_settle_gatt_chars` is asked to wait for, without running it."""
    seen = {}

    async def _spy(_client, uuids):
        seen["uuids"] = tuple(uuids)
        return ""

    monkeypatch.setattr(capture_mod, "_settle_gatt_chars", _spy)
    return seen


def test_ORACLE_a_device_with_NO_record_waits_on_exactly_todays_two_uuids(monkeypatch):
    """THE SAFETY PROPERTY that lets this land dormant. `wait_hint` returns None, the union collapses
    to the two named UUIDs, and the behaviour is byte-for-byte what it was before the oracle existed.
    If this ever fails, the oracle stopped being opt-in and started changing every connect."""
    import capture
    import bleak
    import gattmap

    gattmap.reset()
    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)
    seen = _settle_args(monkeypatch, capture)

    async def go():
        _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        await disconnect()

    _run(go())
    assert seen["uuids"] == (_GATT_RX_UUID, _GATT_TX_UUID)


def test_ORACLE_a_recorded_device_waits_on_the_WHOLE_table(monkeypatch):
    """The point of the unit. A tree carrying both named characteristics while the rest is still in
    flight reads as SETTLED to the two-UUID wait — that is the 2026-09-09 failure shape. With a table
    recorded, the settle waits for all of it."""
    import capture
    import bleak
    import gattmap

    gattmap.reset()
    extra = "0000fd56-0000-1000-8000-00805f9b34fb"
    gattmap.record("AA:BB:CC:DD:E0:29", "abcd", {_GATT_RX_UUID: 0x11, _GATT_TX_UUID: 0x13, extra: 0x20}, source="test")
    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)
    seen = _settle_args(monkeypatch, capture)

    async def go():
        _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        await disconnect()

    _run(go())
    gattmap.reset()
    assert extra in seen["uuids"]
    assert set(seen["uuids"]) >= {_GATT_RX_UUID, _GATT_TX_UUID, extra}


def test_ORACLE_a_MID_PUBLISH_record_never_SHRINKS_the_wait_below_todays_two_uuids(monkeypatch):
    """GATT-HANDLE-MAP-2026-09-17 §4, the mid-publish plant, END TO END through the caller.

    `record()` takes whatever tree the connect-time snapshot saw, so a record written mid-publish can
    itself be SHORT of a named characteristic. The map must never make the wait narrower than the path
    it landed behind: `_want` starts as the two named UUIDs and the hint only UNIONS into it.

    The unit half of this item lives in `tests/test_gattmap.py` — `missing()` names a partial tree.
    That accessor has no caller on the shipped path, so the refusal it offers cannot reach a connect
    (see the brief's own census). This test pins what the caller DOES do, which is the half that
    protects a night: a hint of {RX, extra} still waits on TX.

    Without it a mutant that assigns `tuple(sorted(_hint))` in place of the union survives the whole
    suite — measured 2026-12-11 over 272 tests, all green under that plant."""
    import capture
    import bleak
    import gattmap

    gattmap.reset()
    extra = "0000fd56-0000-1000-8000-00805f9b34fb"
    # The 2026-09-09 shape, recorded: RX and one later characteristic present, TX still in flight.
    gattmap.record("AA:BB:CC:DD:E0:29", "abcd", {_GATT_RX_UUID: 0x11, extra: 0x20}, source="test")
    assert gattmap.wait_hint("AA:BB:CC:DD:E0:29") == {_GATT_RX_UUID, extra}, "the hint is short"
    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)
    seen = _settle_args(monkeypatch, capture)

    async def go():
        _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        await disconnect()

    _run(go())
    gattmap.reset()
    assert _GATT_TX_UUID in seen["uuids"], "a short record must NOT drop the named TX characteristic"
    assert set(seen["uuids"]) == {_GATT_RX_UUID, _GATT_TX_UUID, extra}


class _RawStub:
    """The least a sink needs to count as THE raw record for `_emit_acq_evidence`: `acq_facts()`."""

    def open(self, channels, fs):
        pass

    def on_batch(self, batch):
        pass

    def close(self):
        pass

    def acq_facts(self):
        return {
            "session_id": "s",
            "device_id": "d",
            "path": None,
            "size": None,
            "records": 0,
            "first_device_start": None,
            "closed_cleanly": True,
        }


# ── INV8 · continuity_status rides the pump end to end ─────────────────────────────────────────
def _data_at(stamp, n=10, stream_id=1, interval_ms=40):
    """`_data` with a chosen device `startTime` — the continuity verification reads that field."""
    return _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {
                "data": [{"PatientFlow": [0.1] * n}, {"MaskPressure": [5.0] * n}],
                "intervalMs": interval_ms,
                "startTime": stamp,
                "streamId": stream_id,
            },
        }
    )


def test_continuity_verdict_reaches_the_envelope_AND_the_gap_accounting_log(caplog):
    """End to end through the real pump and the real handshake: session 1 streams two frames and the
    link DROPS (the deque runs dry); session 2's first frame lands 5.4 s after the sample session 1
    was owed. The verdict must reach BOTH surfaces — the evidence envelope, and the gap-accounting
    log line, which is the only acquisition surface live on a box with `raw_record_dir` unset (the
    production box, measured 2026-09-18)."""
    import logging
    import cpap_continuity

    tracker = cpap_continuity.ContinuityTracker()
    envelopes = []
    T0 = "2026-08-23T01:30:28.730Z"

    async def session(frames, *, expect_drop):
        dev = FakeDev(_handshake() + [_ack()] + frames)
        tracker.note_start()
        if expect_drop:
            with pytest.raises(IndexError):
                await CS.stream_to_bus(
                    FakeBus(),
                    dev.write,
                    dev.recv_frame,
                    PAIR_KEY,
                    "cid",
                    cipher_factory=_identity_factory,
                    extra_sinks=[_RawStub()],
                    acq_evidence_out=envelopes.append,
                    continuity=tracker,
                )
        else:
            await CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes.append,
                continuity=tracker,
            )

    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        # session 1: T0 and T0+400 ms, then the link drops → the next sample was owed at T0+800
        _run(session([_data_at(T0), _data_at("2026-08-23T01:30:29.130Z")], expect_drop=True))
        assert tracker.status is cpap_continuity.Continuity.CONTINUOUS, "session 1's own verdict"
        assert envelopes[-1].provenance["continuity"] == {"continuity_status": "continuous", "continuity_gap_ms": None}
        # session 2: first frame at T0+800+5400 → a MEASURED 5.4 s gap
        _run(session([_data_at("2026-08-23T01:30:34.930Z")], expect_drop=False))

    assert tracker.status is cpap_continuity.Continuity.VERIFIED_GAP and tracker.gap_ms == 5400
    assert envelopes[-1].provenance["continuity"] == {"continuity_status": "verified-gap", "continuity_gap_ms": 5400}
    # the log line — the surface that is live on vigil — carries the same verdict
    lines = [r.getMessage() for r in caplog.records if "gap accounting" in r.getMessage()]
    assert any("'continuity_status': 'verified-gap'" in ln and "'continuity_gap_ms': 5400" in ln for ln in lines), lines


def test_the_pump_without_a_tracker_is_byte_identical_to_before(caplog):
    """The additive contract: no `continuity=` ⇒ no field in the log line and None in the envelope."""
    import logging

    envelopes = []
    dev = FakeDev(_handshake() + [_ack(), _data([0.1], [5.0])])
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes.append,
            )
        )
    assert envelopes[-1].provenance["continuity"] is None
    assert not any("continuity_status" in r.getMessage() for r in caplog.records)


def test_the_controller_opens_each_session_in_the_tracker_and_forwards_it_to_the_pump():
    """The controller-level half of INV8, the part the pump tests cannot see: `_start` resolves the
    session's OPENING continuity state, forwards the tracker to the pump under `continuity=`, and
    surfaces the state in `op("start")`'s result — the one place a caller (the auto-start loop, the
    monitor button) sees it without the evidence surface, which is off on the production box.
    The resume hint is consumed on the first start and must not leak into the second."""
    import cpap_continuity

    seen = {}

    async def pump(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, continuity=None):
        seen["continuity"] = continuity
        while should_stop is None or not should_stop.is_set():
            await asyncio.sleep(0.005)
        return 0

    async def go():
        tracker = cpap_continuity.ContinuityTracker()
        connect, _events = _connector()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=pump, continuity=tracker)
        c.continuity_resume_hint = True  # "the daemon came up mid-therapy"

        started = await c.op("start")
        await asyncio.sleep(0.02)  # let the pump task actually run
        assert seen["continuity"] is tracker, "the tracker must reach the pump under continuity="
        assert started["continuity_status"] == "resumed-unverified", "a hinted first start is a RESUME"
        assert started["continuity_gap_ms"] is None
        assert c.continuity_resume_hint is False, "the hint is one-shot"
        await c.op("stop")

        # a deliberate stop clears the slate: the next start is a fresh acquisition
        tracker.note_end(clean=True)
        again = await c.op("start")
        assert again["continuity_status"] == "continuous"
        await c.op("stop")

    _run(go())


# ── the documented pairing sequence (owner, 2026-10-10) ─────────────────────────────────────────────
class _ReadingBleak(_FakeBleak):
    """Records every characteristic read and the order of reads vs notify. One read is refused, as a
    characteristic absent from the snapshot would be — the reads are best-effort and must not cost the link."""

    events: "list[str]" = []

    async def read_gatt_char(self, uuid):
        _ReadingBleak.events.append(f"read:{uuid[:8]}")
        if uuid.startswith("1681c44f"):
            raise BleakCharacteristicNotFoundError(uuid)
        return b"ResMed 000001" if uuid.startswith("00002a00") else b"\x00\x01"

    async def start_notify(self, uuid, cb):
        _ReadingBleak.events.append("notify")
        await super().start_notify(uuid, cb)


def test_pairing_reads_run_in_the_documented_order_before_notify_and_tolerate_a_refusal(monkeypatch, caplog):
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _ReadingBleak.events = []
    monkeypatch.setattr(bleak, "BleakClient", _ReadingBleak)

    async def go():
        with caplog.at_level(logging.INFO, logger="tepna-capture"):
            *_, disconnect = await capture._cpap_ble_connect("AA:BB:CC:00:00:01", "hci1", pairing_reads=True)
        await disconnect()

    _run(go())
    assert _ReadingBleak.events == [
        "read:00002a00",
        "read:00002a01",
        "read:3d5085ac",
        "read:1681c44f",
        "read:e5e33ba4",
        "notify",
    ]
    msg = next(r.getMessage() for r in caplog.records if "pairing reads" in r.getMessage())
    assert "00002a00=13B" in msg and "1681c44f:BleakCharacteristicNotFoundError" in msg


def test_a_stream_connect_does_no_pairing_reads(monkeypatch):
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _ReadingBleak.events = []
    monkeypatch.setattr(bleak, "BleakClient", _ReadingBleak)

    async def go():
        *_, disconnect = await capture._cpap_ble_connect("AA:BB:CC:00:00:01", "hci1")
        await disconnect()

    _run(go())
    assert _ReadingBleak.events == ["notify"]


def test_recv_timeout_bounds_each_frame(monkeypatch):
    import capture
    import bleak

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)

    async def go():
        _w, recv_frame, disconnect = await capture._cpap_ble_connect("AA:BB:CC:00:00:01", "hci1", recv_timeout=0.01)
        # The bound must be THE ONE PASSED, not some fixed default that also times out eventually: under
        # an outer 2 s, a recv that ignores `recv_timeout` (20 s) is cut off by the OUTER wait instead.
        t0 = asyncio.get_running_loop().time()
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(recv_frame(), 2)
        assert asyncio.get_running_loop().time() - t0 < 1.0
        await disconnect()

    _run(go())


class _MissingThenReadingBleak(_MissingCharBleak):
    async def read_gatt_char(self, uuid):
        _ReadingBleak.events.append(f"read:{uuid[:8]}")
        return b""


def test_the_missing_char_retry_keeps_the_pairing_options(monkeypatch):
    """The #2170 one-retry reconnect must not silently drop back to stream behaviour mid-pairing."""
    import capture
    import bleak

    _FakeBleak.instances.clear()
    _ReadingBleak.events = []
    _MissingCharBleak.fail_first = 1
    monkeypatch.setattr(capture, "_GATT_SETTLE_STEP_S", 0)
    monkeypatch.setattr(bleak, "BleakClient", _MissingThenReadingBleak)

    async def go():
        _w, recv_frame, disconnect = await capture._cpap_ble_connect(
            "AA:BB:CC:00:00:01", "hci2", recv_timeout=0.01, pairing_reads=True
        )
        with pytest.raises(asyncio.TimeoutError):
            await recv_frame()
        await disconnect()

    _run(go())
    assert len(_FakeBleak.instances) == 2
    assert _ReadingBleak.events.count("read:00002a00") == 2  # both connects did the reads


def test_a_MID_SESSION_STALL_reaches_the_gap_accounting_line_and_the_envelope(caplog):
    """🔴 THE DEFECT THIS CLOSES. `stalls` was declared with a spec citation (§30 STREAM_STALL) and no
    detector, so `lost_coverage_missing` named it on every live session and completeness could never
    read COMPLETE. The detector is the continuity tracker's own owed-sample comparison, and this is the
    wire from it to the record: three frames, the middle one 3 s past the sample its predecessor owed.

    The line must be a WARNING too — a measured stall is known loss, like `malformed` and
    `sink_errors` beside it."""
    import logging
    import cpap_continuity

    tracker = cpap_continuity.ContinuityTracker()
    tracker.note_start()
    envelopes = []
    T0 = "2026-08-23T01:30:28.730Z"
    frames = [
        _data_at(T0),  # owes T0+400
        _data_at("2026-08-23T01:30:32.130Z"),  # T0+3400: 3 s past it
        _data_at("2026-08-23T01:30:32.530Z"),  # contiguous with the frame before
    ]
    dev = FakeDev(_handshake() + [_ack()] + frames)
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=3,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes.append,
                continuity=tracker,
            )
        )
    gc = envelopes[-1].provenance["gap_counters"]
    assert gc["stalls"] == 1, "the tracker's count reached the gap-accounting record"
    assert gc["lost_coverage_missing"] == ["overflow", "post_drop_tail"], (
        "stalls leaves the unmeasured list once it has a writer; overflow and post_drop_tail stay, and "
        "this layer measures neither (audit §7.3 — the drop boundary is ~230 ms wide and lives in the "
        "transport; overflow needs a queue this pump does not build, residue "
        "2026-11-08-cpap-transport-overflow-has-no-live-writer)"
    )
    lines = [r for r in caplog.records if "gap accounting" in r.getMessage()]
    assert len(lines) == 1 and "'stalls': 1" in lines[0].getMessage()
    assert lines[0].levelno == logging.WARNING, "a measured stall is known loss, so the line is loud"


def test_a_clean_contiguous_session_reports_a_measured_ZERO_stall_not_a_null(caplog):
    """The bound on the test above, and §∅ from the other side. Two contiguous frames afford one
    comparison, so `stalls` is 0 — counted, and none happened — and the line stays at INFO."""
    import logging
    import cpap_continuity

    tracker = cpap_continuity.ContinuityTracker()
    tracker.note_start()
    envelopes = []
    dev = FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z"), _data_at("2026-08-23T01:30:29.130Z")])
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=2,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes.append,
                continuity=tracker,
            )
        )
    assert envelopes[-1].provenance["gap_counters"]["stalls"] == 0
    lines = [r for r in caplog.records if "gap accounting" in r.getMessage()]
    assert len(lines) == 1 and lines[0].levelno == logging.INFO


def test_a_pump_with_NO_tracker_leaves_stalls_UNMEASURED_rather_than_zero():
    """The writer is the tracker, so a pump without one compared nothing and must say so. A 0 here
    would be the `int(summary.get(k) or 0)` defect this family already carries a fix for (§∅)."""
    envelopes = []
    dev = FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z")])
    _run(
        CS.stream_to_bus(
            FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawStub()],
            acq_evidence_out=envelopes.append,
        )
    )
    gc = envelopes[-1].provenance["gap_counters"]
    assert gc["stalls"] is None
    assert gc["lost_coverage_missing"] == ["overflow", "stalls", "post_drop_tail"]


# ── `stream_to_bus` lines the stall work put back in mutation scope (the unit is the FUNCTION) ──────


def test_a_CLEAN_stop_does_not_arm_the_next_session():
    """`clean` is the pump's own verdict on how it ended, and it reaches two consumers: the tracker,
    which arms a resume only on a drop, and the envelope's `stopped_cleanly`. A falsy `clean` after a
    deliberate stop would arm a resume that never happened and report the session as interrupted."""
    import cpap_continuity

    tracker = cpap_continuity.ContinuityTracker()
    tracker.note_start()
    envelopes = []
    dev = FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z")])
    _run(
        CS.stream_to_bus(
            FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawStub()],
            acq_evidence_out=envelopes.append,
            continuity=tracker,
        )
    )
    tracker.note_start()
    assert tracker.status is cpap_continuity.Continuity.CONTINUOUS, "a deliberate stop is not a resume"
    assert envelopes[-1].provenance["stopped_cleanly"] is True, "and the envelope says so too"


def test_the_sink_write_duration_is_recorded_in_MILLISECONDS(monkeypatch):
    """`sink_max_ms` is read against `SINK_SLOW_MS = 1000.0`, so the unit conversion is load-bearing:
    seconds here would read every write as fast, and an unsubtracted clock would read every write as
    slow. Two fixed readings one second apart must land on exactly 1000.0 ms."""

    class _Clock:
        def __init__(self):
            # NEITHER reading may be zero. A `_t0` of 0.0 makes `now - _t0` and `now + _t0` the same
            # number, so a stopwatch that ADDS its start instant passes a 0-to-1 probe unseen.
            self.t = [2.0, 3.0]

        def monotonic(self):
            return self.t.pop(0) if self.t else 3.0

    monkeypatch.setattr(CS, "_time", _Clock())
    envelopes = []
    dev = FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z")])
    _run(
        CS.stream_to_bus(
            FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawStub()],
            acq_evidence_out=envelopes.append,
        )
    )
    gc = envelopes[-1].provenance["gap_counters"]
    assert gc["sink_max_ms"] == 1000.0, "one second of held loop, in milliseconds, DIFFERENCED"
    assert gc["sink_slow"] == 1, "and at SINK_SLOW_MS it counts as slow"


def test_a_channel_that_is_not_a_LIST_still_advances_the_owed_sample_clock(caplog):
    """The sample count handed to the tracker is a `max(...)` over the LIST-valued channels, and its
    `default` covers a frame that has none. That default must be 0: the frame carried no samples, so
    the next sample owed is this frame's own start. A default that cannot be an int kills the owed
    clock entirely, and a default of 1 moves it one interval past where the device left it."""
    import logging

    import cpap_continuity

    tracker = cpap_continuity.ContinuityTracker()
    tracker.note_start()
    T0 = "2026-08-23T01:30:28.730Z"
    odd = _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {"data": [{"PatientFlow": "not-a-list"}], "intervalMs": 40, "startTime": T0, "streamId": 1},
        }
    )
    # +41 ms is chosen against the tolerance: one interval is 40 ms, so a frame owed at T0 is 1 ms
    # late and a frame owed at T0+40 is 1 ms early. Any later start, T0 included, reads the same under
    # both defaults, which is how a default of 1 survived the first version of this test.
    late = _data_at("2026-08-23T01:30:28.771Z", n=1)  # T0 + 41 ms
    dev = FakeDev(_handshake() + [_ack(), odd, late])
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=2,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes_sink(),
                continuity=tracker,
            )
        )
    # frame 1 carried 0 samples, so it owed its OWN start; frame 2 is 41 ms past it.
    assert tracker.stalls == 1, "the owed clock advanced by zero samples, not by one and not at all"


def envelopes_sink():
    """A throwaway `acq_evidence_out` for tests that assert on the tracker rather than the envelope."""
    return lambda _ev: None


def test_the_observed_interval_WARNING_names_BOTH_intervals(caplog):
    """The pump trusts the device's interval over the requested one and WARNS on a mismatch. The two
    numbers are the whole content of that warning: a reader needs to know what was asked and what
    arrived, so neither may go out as None."""
    import logging

    dev = FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z")])  # _data_at sends intervalMs 40
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                sample_interval_ms=25,
                extra_sinks=[_RawStub()],
            )
        )
    lines = [r.getMessage() for r in caplog.records if "observed interval" in r.getMessage()]
    assert len(lines) == 1, lines
    assert "40 ms" in lines[0] and "25 ms" in lines[0], lines[0]


def test_a_MID_STREAM_interval_change_names_the_OLD_and_the_NEW(caplog):
    """A device that changes its sample interval mid-stream is a finding, and the log line is the only
    place it is recorded. Both numbers must survive: `None -> 40` or `40 -> None` names no change."""
    import logging

    T0 = "2026-08-23T01:30:28.730Z"
    second = _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {
                "data": [{"PatientFlow": [0.1] * 10}],
                "intervalMs": 80,
                "startTime": "2026-08-23T01:30:29.130Z",
                "streamId": 1,
            },
        }
    )
    dev = FakeDev(_handshake() + [_ack(), _data_at(T0), second])
    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=2,
                extra_sinks=[_RawStub()],
            )
        )
    lines = [r.getMessage() for r in caplog.records if "interval changed mid-stream" in r.getMessage()]
    assert len(lines) == 1, lines
    assert "40 -> 80" in lines[0], lines[0]


def test_the_MEASURED_clock_offset_reaches_the_envelope():
    """`clock_offset_provider` is read at emit time and carried on the envelope so a reconciliation
    does not read the device's fast minutes as a real gap. Dropping the provider leaves
    `ClockOffset.unknown()`, which claims the offset was never measured when it was."""
    import acq_evidence as ae

    offset = ae.ClockOffset(offset_sec=-1261.0, measured_at_ms=1.0, reference="host-stratum1", method="GetDateTime")
    envelopes = []
    dev = FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z")])
    _run(
        CS.stream_to_bus(
            FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawStub()],
            acq_evidence_out=envelopes.append,
            clock_offset_provider=lambda: offset,
        )
    )
    assert envelopes[-1].clock_offset == offset, "the measurement, not ClockOffset.unknown()"


def test_an_UNREADABLE_clock_offset_WARNS_and_the_envelope_still_carries_the_honest_unknown(caplog):
    """The twin of the test above, on the branch where the provider REFUSES. Two things are owed and
    neither implies the other: the envelope must fall back to `ClockOffset.unknown()` rather than a
    zero, AND the operator must learn the measurement was unavailable — a silent fallback makes a
    never-measured offset indistinguishable from a provider that was never wired.

    🔴 The warning TEXT is the assertion, not the record count. `_emit_acq_evidence` swallows the
    exception by design, so this log line is the only live channel that says why the envelope went
    unknown, and a message mutated to `None` would still produce exactly one WARNING record."""
    envelopes = []
    dev = FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z")])

    def _refuses():
        raise RuntimeError("the offset provider is down")

    with caplog.at_level(logging.WARNING, logger="tepna.cpap"):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                extra_sinks=[_RawStub()],
                acq_evidence_out=envelopes.append,
                clock_offset_provider=_refuses,
            )
        )
    assert envelopes[-1].clock_offset.measured is False, "a provider that refused measured nothing"
    assert envelopes[-1].clock_offset.offset_sec is None, "∅ the absent offset is None, never 0.0"
    said = [r.getMessage() for r in caplog.records if "clock offset unavailable" in r.getMessage()]
    assert len(said) == 1, f"the refusal must say so once, got {[r.getMessage() for r in caplog.records]}"
    assert "unknown" in said[0], f"and name what it recorded instead, got {said[0]}"


# ── a stream that ends ON ITS OWN releases the link (2026-10-29: held 16 h after therapy end) ──
async def _pump_that_ends(bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None):
    """A pump that returns by itself, the way the therapy-end sink or a link drop ends one."""
    return 0


def test_controller_self_ended_stream_closes_the_link_and_frees_the_guard(caplog):
    import as11_link_guard as G

    caplog.set_level(logging.INFO)

    async def go():
        connect, events = _connector()

        async def guarded():
            return await G.hold("live-stream", connect)

        c = CS.LiveStreamController(_ControllerBus(), guarded, _creds, _idle_devices, pump=_pump_that_ends)
        assert (await c.op("start"))["ok"] is True
        await c._task
        assert events["disconnected"] == 1, "the link closes when the pump ends without op(stop)"
        assert G.busy_with() is None, "the guard no longer names live-stream as the holder"
        assert c._disconnect is None
        said = [r.getMessage() for r in caplog.records if r.name == CS._log.name]
        assert "CPAP stream ended on its own — closing the AS11 link" in said, "the self-close says so"
        await c.op("stop")
        assert events["disconnected"] == 1, "a later stop does not close the link a second time"
        assert (await c.op("start"))["ok"] is True, "the next start is not declined as LinkBusy"
        await c.op("stop")

    _run(go())


def test_controller_self_ended_stream_survives_a_disconnect_that_raises():
    async def go():
        calls = []

        async def connect():
            async def write(_f):
                pass

            async def recv_frame():
                await asyncio.sleep(3600)

            async def disconnect():
                calls.append(1)
                raise OSError("adapter gone")

            return write, recv_frame, disconnect

        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_pump_that_ends)
        await c.op("start")
        assert await c._task == 0, "the pump result survives a failed close"
        assert calls == [1] and c._disconnect is None
        assert (await c.op("stop")) == {"ok": True, "streaming": False}

    _run(go())


# ── EVERY POST-CONNECT GATT AWAIT ON THE CPAP PATH IS BOUNDED ────────────────────
# Residue 2026-11-08-the-cpap-connect-path-awaits-gatt-setup-unbounded. `start_notify` and the two ATT
# writes inside the `write` closure were bare, so a BlueZ wedge that accepted the LE connection and then
# stalled held the AS11 session at `connected=True` with no data and no error — the exact freeze
# `_bounded_setup` exists to stop, on the one path that never called it.
#
# 🔴 THE BOUND IS MONKEYPATCHED, NOT WAITED OUT, and that is what makes these tests MEASURE the wrap.
# Each one shrinks `_BLE_SETUP_TIMEOUT_S` to 10 ms and makes the fake stall for 0.5 s. Remove a wrap and
# the fake returns after half a second, no `TimeoutError` is raised, and the test reds promptly instead
# of hanging the suite. It also pins WHICH constant each site reads, because `_bounded_setup` resolves
# the module global on every call.
_STALL_S = 0.5  # 50x the patched bound, short enough that a planted regression reds in half a second


class _StallsOnNotifyBleak(_FakeBleak):
    """Accepts the link, publishes a complete tree, then never finishes StartNotify."""

    async def start_notify(self, uuid, cb):
        await asyncio.sleep(_STALL_S)
        await super().start_notify(uuid, cb)


class _StallsOnWriteBleak(_FakeBleak):
    """Accepts the link and the notify, then stalls on the `stall_on`-th ATT write (1-based)."""

    stall_on = 1

    async def write_gatt_char(self, uuid, chunk, response=True):
        if len(self.written) + 1 == self.stall_on:
            await asyncio.sleep(_STALL_S)
        await super().write_gatt_char(uuid, chunk, response=response)


class _UnmeasuredMtuStallBleak(_StallsOnWriteBleak):
    """`mtu_size` None, which is the one state that leaves `step` None and takes the single-write arm.

    Absent rather than 0: `mtu_size = 0` still yields `step = max(20, -3)` and the CHUNK loop, so a
    fake that used 0 would have tested one line twice and left the other arm bare. Set in `__init__`
    because `_FakeBleak.__init__` assigns `self.mtu_size = 100`, which shadows any class attribute."""

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.mtu_size = None


def _bound_at_10ms(monkeypatch, fake):
    """Patch bleak to `fake`, shrink the shared setup bound to 10 ms, and hand back the module."""
    import bleak
    import capture

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", fake)
    monkeypatch.setattr(capture, "_BLE_SETUP_TIMEOUT_S", 0.01)
    return capture


def test_A_STALLED_START_NOTIFY_RAISES_RATHER_THAN_FREEZING_THE_SESSION(monkeypatch):
    capture = _bound_at_10ms(monkeypatch, _StallsOnNotifyBleak)
    with pytest.raises(TimeoutError):
        _run(capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1"))


def test_A_STALLED_SETUP_CLOSES_THE_LINK_RATHER_THAN_LEAKING_IT(monkeypatch):
    """The leak guard's whole point. A raise between `connect()` and the return leaves a connected
    peripheral that stops advertising, which wedged the detector for 27 minutes on 2026-08-25. A
    timeout is one more raise, so it must reach the same guard."""
    capture = _bound_at_10ms(monkeypatch, _StallsOnNotifyBleak)
    with pytest.raises(TimeoutError):
        _run(capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1"))
    assert not _FakeBleak.instances[-1].connected, "the guard closed the wedged link"


def test_A_STALLED_SETUP_IS_NOT_THE_2170_RETRY_CLASS_SO_IT_CONNECTS_ONCE(monkeypatch):
    """`retry_missing_char` fires on `BleakCharacteristicNotFoundError` BY NAME. A timeout is another
    failure, and a second connect to a wedged adapter buys a second wedge."""
    capture = _bound_at_10ms(monkeypatch, _StallsOnNotifyBleak)
    with pytest.raises(TimeoutError):
        _run(capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1"))
    assert len(_FakeBleak.instances) == 1, "one connect, no retry"


def test_A_TIMEOUT_IS_AN_OSERROR_SO_THE_SHADOW_LOOP_ALREADY_RECORDS_IT(monkeypatch):
    """This fix owes no new handler, and that claim is checked on the RAISED object rather than on the
    class tree. The shadow loop catches `(OSError, As11Error)`, so a wedge is counted, journalled and
    visible as an ordinary poll failure instead of escaping unclassified."""
    capture = _bound_at_10ms(monkeypatch, _StallsOnNotifyBleak)
    with pytest.raises(OSError) as caught:
        _run(capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1"))
    assert isinstance(caught.value, asyncio.TimeoutError)


def test_A_STALLED_ATT_WRITE_RAISES_OUT_OF_THE_WRITE_CLOSURE(monkeypatch):
    """The closure outlives this function and carries every AS11 command, so its bound protects an
    ESTABLISHED session rather than a connecting one."""
    capture = _bound_at_10ms(monkeypatch, _StallsOnWriteBleak)

    async def go():
        write, _recv, _disc = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1")
        with pytest.raises(TimeoutError):
            await write(b"x" * 10)

    _run(go())


def test_EVERY_CHUNK_OF_A_SPLIT_FRAME_CARRIES_ITS_OWN_BOUND(monkeypatch):
    """A wrap on the first write only would let a wedge on a later chunk freeze the session just as
    well. MTU 100 gives step 97, so a 250-byte frame is three writes and the third one stalls."""
    capture = _bound_at_10ms(monkeypatch, _StallsOnWriteBleak)
    monkeypatch.setattr(_StallsOnWriteBleak, "stall_on", 3)

    async def go():
        write, _recv, _disc = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1")
        with pytest.raises(TimeoutError):
            await write(b"x" * 250)
        assert len(_FakeBleak.instances[-1].written) == 2, "the two healthy chunks went out first"

    _run(go())


def test_THE_UNMEASURED_MTU_SINGLE_WRITE_IS_BOUNDED_TOO(monkeypatch):
    """A link whose MTU was never measured refuses a frame over 20 bytes and writes a smaller one
    whole. That single write is its own line, and it was bare as well."""
    capture = _bound_at_10ms(monkeypatch, _UnmeasuredMtuStallBleak)

    async def go():
        write, _recv, _disc = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1")
        with pytest.raises(TimeoutError):
            await write(b"x" * 8)

    _run(go())


def test_A_HEALTHY_CONNECT_AND_WRITE_ARE_UNCHANGED_UNDER_THE_REAL_BOUND(monkeypatch):
    """The bound refuses a wedge and costs a healthy link nothing. Run against the UNPATCHED 10 s
    constant, so a wrap that swallowed the call or re-chunked the frame reds here."""
    import bleak
    import capture

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)

    async def go():
        write, _recv, _disc = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci1")
        client = _FakeBleak.instances[-1]
        assert client.notify_cb is not None, "the notify survived its wrap"
        await write(b"y" * 250)
        assert b"".join(client.written) == b"y" * 250 and len(client.written) == 3

    _run(go())


def test_the_CPAP_connect_records_only_a_tree_that_holds_RX_and_TX(monkeypatch):
    """Shrike 848 S1. The CPAP path names the two characteristics a whole AS11 tree holds, so a snapshot
    taken mid-publish is not stored as the unit's table."""
    import capture
    import bleak

    _FakeBleak.instances.clear()
    monkeypatch.setattr(bleak, "BleakClient", _FakeBleak)
    seen = {}

    async def _spy(client, addr, **kw):
        seen.update(kw, client=client, addr=addr)
        return ""

    monkeypatch.setattr(capture, "_gatt_record_table", _spy)

    async def go():
        _w, _r, disconnect = await capture._cpap_ble_connect("AA:BB:CC:DD:E0:29", "hci2")
        await disconnect()

    _run(go())
    assert seen.pop("client") is _FakeBleak.instances[-1], "the table comes from the link that is open"
    assert seen.pop("addr") == "AA:BB:CC:DD:E0:29", "the snapshot is filed under the unit it came from"
    assert seen == {"need": (_GATT_RX_UUID, _GATT_TX_UUID)}, seen


# ── the rate of one start ─────────────────────────────────────────────────────────────────────────────
def test_a_start_hands_its_rate_to_the_pump_and_says_which_rate_runs():
    async def go():
        connect, _ = _connector()
        pump, seen = _recording_pump()
        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=pump)
        started = await c.op("start", sample_interval_ms=160)
        await asyncio.sleep(0.01)
        assert seen["sample_interval_ms"] == 160 and started["sample_interval_ms"] == 160
        again = await c.op("start", sample_interval_ms=2000)
        assert again["already"] is True and again["sample_interval_ms"] == 160, "the running stream keeps its rate"
        await c.op("stop")
        # chosen per start: the next plain start is back at the default, and sends no rate at all
        seen.clear()
        plain = await c.op("start")
        await asyncio.sleep(0.01)
        assert plain["sample_interval_ms"] == 40 and "sample_interval_ms" not in seen
        await c.op("stop")
        slow = await c.op("start", sample_interval_ms=2000)
        assert "edf_note" not in slow, "no EDF sink is configured, so there is no file to refuse"
        await c.op("stop")

    _run(go())


def test_a_start_at_a_rate_that_no_EDF_can_carry_says_so():
    async def go():
        for ms, note in (
            (160, None),
            (2000, "no EDF at 2000 ms: flow sampled slower than 2 Hz does not show each breath"),
        ):
            connect, _ = _connector()
            pump, _seen = _recording_pump()
            c = CS.LiveStreamController(
                _ControllerBus(), connect, _creds, _idle_devices, pump=pump, edf_sink_factory=_RecordingSink
            )
            started = await c.op("start", sample_interval_ms=ms)
            assert started.get("edf_note") == note
            await c.op("stop")

    _run(go())


def test_a_160_ms_start_writes_a_6p25_Hz_EDF_and_the_envelope_holds_both_intervals(tmp_path):
    """End to end through the real pump, the real handshake and the real writer: what the request asked,
    what the device stated, and what the file's header says are one rate."""
    import cpap_edf
    import cpap_edf_writer

    sink = cpap_edf_writer.EdfSink(str(tmp_path), "23211234567", flow_scale_verified=True)
    dev = FakeDev(_handshake() + [_ack()] + [_data_at("2026-08-23T22:15:03Z", n=375, interval_ms=160)])
    envelopes = []
    bus = FakeBus()
    _run(
        CS.stream_to_bus(
            bus,
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawStub(), sink],
            acq_evidence_out=envelopes.append,
            sample_interval_ms=160,
        )
    )
    provenance = envelopes[0].to_dict()["provenance"]
    assert (provenance["requested_interval_ms"], provenance["observed_interval_ms"]) == (160, 160)
    assert provenance["edf_artifact"] == sink.path
    with open(sink.path, "rb") as fh:
        edf = cpap_edf.read_edf(fh.read())
    assert edf.n_records == 1 and edf.signals[0].spr / float(edf.record_duration) == 6.25


def test_the_envelope_names_a_device_that_ignored_the_requested_rate():
    dev = FakeDev(_handshake() + [_ack()] + [_data_at("2026-08-23T22:15:03Z")])
    envelopes = []
    _run(
        CS.stream_to_bus(
            FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawStub()],
            acq_evidence_out=envelopes.append,
            sample_interval_ms=160,
        )
    )
    provenance = envelopes[0].to_dict()["provenance"]
    assert (provenance["requested_interval_ms"], provenance["observed_interval_ms"]) == (160, 40)


# ── each end step of a session has its own guard (Dipper U21-1, U21-3) ──────────────────────────────────


class _EndSink:
    """A sink that records its close, and that can fail to close."""

    def __init__(self, error=None):
        self.closes, self.error = 0, error

    def open(self, *_a):
        pass

    def on_batch(self, _batch):
        pass

    def close(self):
        self.closes += 1
        if self.error is not None:
            raise self.error


class _EndEvents:
    """The smallest event recorder that the pump accepts. Its close can fail."""

    data_ids: tuple = ()

    def __init__(self, error=None):
        self.marks, self.error, self.closes = [], error, 0

    def mark_trigger(self, which):
        self.marks.append(which)

    def note(self, *_a):
        pass

    note_subscribed = note

    def snapshot(self):
        return {"events_subscribe": "made-up"}

    def close(self):
        self.closes += 1
        if self.error is not None:
            raise self.error


def _one_session(tracker, day, sinks, events=None):
    """Two frames that touch, from 03:00 on the day."""
    frames = [_data_at(f"{day}T03:00:00.000Z"), _data_at(f"{day}T03:00:00.400Z")]
    dev = FakeDev(_handshake() + [_ack()] + frames)
    tracker.note_start()
    kw = {} if events is None else {"events": events}
    return _run(
        CS.stream_to_bus(
            FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=2,
            extra_sinks=sinks,
            continuity=tracker,
            **kw,
        )
    )


def test_a_sink_that_fails_to_close_does_not_stop_the_end_of_the_session(caplog):
    import cpap_continuity

    tracker = cpap_continuity.ContinuityTracker()
    bad, good, events = _EndSink(OSError(28, "disk is full")), _EndSink(), _EndEvents(OSError(5, "made up"))
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        assert _one_session(tracker, "2026-01-10", [bad, good], events) == 2, "the pump keeps its result"
    assert (bad.closes, good.closes, events.closes) == (1, 1, 1), "each resource got its own close"
    line = next(r for r in caplog.records if "gap accounting" in r.getMessage())
    assert line.levelno == logging.WARNING
    assert "'sink_errors': 1" in line.getMessage(), "the sink counts, and the recorder is not a sink"
    said = [r for r in caplog.records if "did not close" in r.getMessage()]
    assert [r.args[0] for r in said] == ["_EndSink", "_EndEvents"]
    assert all(r.levelno == logging.ERROR and r.exc_info for r in said)
    # The next night starts 24 h later. The tracker was told that the first one ended, so it owes nothing.
    _one_session(tracker, "2026-01-11", [])
    assert tracker.stalls == 0


@pytest.mark.parametrize(
    ("part", "step", "said", "lost"),
    [
        ("events", "mark_trigger", "the stop mark of the events", None),
        ("events", "snapshot", "the events snapshot", "events_subscribe"),
        ("continuity", "snapshot", "the continuity snapshot", "continuity_status"),
    ],
)
def test_an_end_step_that_fails_does_not_stop_the_steps_after_it(caplog, monkeypatch, part, step, said, lost):
    import cpap_continuity

    def fail(*_a):
        raise RuntimeError("made up")

    def fail_at_stop(which):
        if which == "stop":
            raise RuntimeError("made up")

    tracker, events = cpap_continuity.ContinuityTracker(), _EndEvents()
    ended = []
    note_end = tracker.note_end
    monkeypatch.setattr(tracker, "note_end", lambda *, clean: (ended.append(clean), note_end(clean=clean)))
    target = events if part == "events" else tracker
    monkeypatch.setattr(target, step, fail_at_stop if step == "mark_trigger" else fail)
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        assert _one_session(tracker, "2026-01-10", [], events) == 2, "the pump keeps its result"
    assert events.closes == 1 and ended == [True], "the recorder closed, and the tracker knows the end"
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert [r.args[0] for r in errors] == [said] and errors[0].exc_info
    line = next(r for r in caplog.records if "gap accounting" in r.getMessage()).getMessage()
    for field in ("events_subscribe", "continuity_status"):
        assert (f"'{field}'" in line) == (field != lost), "only the step that failed gives no field"


def test_CONTROL_a_session_whose_sinks_close_counts_no_error(caplog):
    import cpap_continuity

    good = _EndSink()
    with caplog.at_level(logging.INFO, logger="tepna.cpap"):
        _one_session(cpap_continuity.ContinuityTracker(), "2026-01-10", [good])
    line = next(r for r in caplog.records if "gap accounting" in r.getMessage())
    assert good.closes == 1 and line.levelno == logging.INFO and "'sink_errors': 0" in line.getMessage()
    assert not [r for r in caplog.records if "did not close" in r.getMessage()]


def test_a_sink_that_fails_to_open_closes_only_the_sinks_before_it():
    """The pump has not begun at that point, so its own end steps cannot close them."""
    import cpap_continuity

    class NoOpen(_EndSink):
        def open(self, *_a):
            raise OSError(28, "disk is full")

    first, bad, later = _EndSink(), NoOpen(), _EndSink()
    with pytest.raises(OSError, match="disk is full"):
        _one_session(cpap_continuity.ContinuityTracker(), "2026-01-10", [first, bad, later])
    assert (first.closes, bad.closes, later.closes) == (1, 0, 0)


def test_a_start_that_fails_after_the_connect_closes_the_link_and_the_sinks():
    """The AS11 allows one link. A link that no session owns declines each later user of the CPAP."""

    async def go():
        connect, seen = _connector()
        raw = _EndSink()

        def no_edf():
            raise OSError(28, "disk is full")

        c = CS.LiveStreamController(
            _ControllerBus(),
            connect,
            _creds,
            _idle_devices,
            pump=_pump_that_ends,
            raw_record_factory=lambda: raw,
            edf_sink_factory=no_edf,
        )
        for n in (1, 2):
            with pytest.raises(OSError, match="disk is full"):
                await c.op("start")
            assert seen == {"connected": n, "disconnected": n}
            assert c._disconnect is None and c._stop is None and not c._running()
            assert raw.closes == n, "the sink that opened first is closed, and only the one of this start"

    _run(go())


def test_a_start_that_fails_keeps_its_own_error_when_the_link_also_fails_to_close(caplog):
    async def go():
        async def connect():
            async def disconnect():
                raise RuntimeError("adapter gone")

            return None, None, disconnect

        def no_events():
            raise OSError(28, "disk is full")

        c = CS.LiveStreamController(
            _ControllerBus(), connect, _creds, _idle_devices, pump=_pump_that_ends, events_factory=no_events
        )
        with pytest.raises(OSError, match="disk is full"):
            await c.op("start")
        assert c._disconnect is None

    _run(go())
    said = [r for r in caplog.records if "did not close after a start that failed" in r.getMessage()]
    assert len(said) == 1 and said[0].levelno == logging.WARNING and "adapter gone" in str(said[0].exc_info[1])


def test_each_resource_that_does_not_close_is_counted():
    class Stuck:
        def close(self):
            raise OSError("made up")

    assert CS._close_each([Stuck(), Stuck(), Stuck()]) == 3


# ── the start and the stop of a live session (module read 48) ─────────────────────────────────────


def test_a_start_forgets_the_files_of_the_session_before_BEFORE_it_connects(tmp_path):
    """`last_sink_paths` feeds a DELETE. Through the connect, and after a connect that failed, it named the
    recording of the earlier session, and the false-start discard then removed that recording."""

    async def go():
        ok, _events = _connector()
        seen = []

        async def connect():
            seen.append(list(c.last_sink_paths))
            if len(seen) == 2:
                raise RuntimeError("Device not found")
            return await ok()

        sink = _RecordingSink()
        sink.path = str(tmp_path / "earlier_BRP.edf")
        c = CS.LiveStreamController(
            _ControllerBus(), connect, _creds, _idle_devices, pump=_recording_pump()[0], edf_sink_factory=lambda: sink
        )
        await c.op("start")
        await c.op("stop")
        assert c.last_sink_paths == [sink.path], "after the stop the discard decision can still name the files"
        assert (await c.op("start"))["unreachable"] is True
        assert seen == [[], []], "a connect in progress names no file"
        assert c.last_sink_paths == [], "a start that failed made no file, so it names none"

    _run(go())


def test_a_start_DURING_A_STOP_is_refused_and_the_controller_is_busy(caplog):
    """The lock is held by a stop as well as by a start. "Already starting" was false: no stream followed."""

    async def go():
        gate = asyncio.Event()

        async def connect():
            w, r, close = await _connector()[0]()

            async def slow_close():
                await gate.wait()
                await close()

            return w, r, slow_close

        c = CS.LiveStreamController(_ControllerBus(), connect, _creds, _idle_devices, pump=_idle_pump)
        assert c._stopping is False, "a new controller has no stop in progress"
        await c.op("start")
        stop = asyncio.create_task(c.op("stop"))
        await asyncio.sleep(0.03)
        assert c._busy() is True, "the link is still up, so nobody else may reach for the machine"
        r = await c.op("start")
        assert r == {"ok": False, "error": "a stop is in progress — try again in a few seconds"}
        gate.set()
        assert (await stop)["ok"] is True
        assert c._busy() is False and c._stopping is False
        assert (await c.op("start"))["streaming"] is True, "the next start runs"
        await c.op("stop")

    _run(go())


def test_a_stop_that_RAISES_leaves_the_controller_free():
    async def go():
        bus = _ControllerBus()
        c = CS.LiveStreamController(bus, _connector()[0], _creds, _idle_devices, pump=_idle_pump)

        def broken(_key):
            raise RuntimeError("bus gone")

        bus.unregister = broken
        with pytest.raises(RuntimeError):
            await c.op("stop")
        assert c._busy() is False

    _run(go())


def test_a_CANCELLED_stop_still_closes_the_link():
    """`_stop_op` takes `disconnect` out of the controller before it waits, so a cancel in that wait left the
    one link of the machine with nobody to close it."""

    async def go():
        connect, events = _connector()
        bus = _ControllerBus()
        c = CS.LiveStreamController(bus, connect, _creds, _idle_devices, pump=_deaf_pump)
        await c.op("start")
        pump = c._task
        stop = asyncio.create_task(c.op("stop"))
        await asyncio.sleep(0.02)
        assert events["disconnected"] == 0
        stop.cancel()
        with pytest.raises(asyncio.CancelledError):
            await stop
        assert events["disconnected"] == 1
        assert bus.unregistered == ["cpap_flow", "cpap_pressure"]
        pump.cancel()

    _run(go())


def test_a_stream_that_ends_ON_ITS_OWN_takes_its_cards_away():
    async def go():
        bus = _ControllerBus()
        c = CS.LiveStreamController(bus, _connector()[0], _creds, _idle_devices, pump=_pump_that_ends)
        await c.op("start")
        await c._task
        assert bus.unregistered == ["cpap_flow", "cpap_pressure"]

    _run(go())


def test_a_pump_that_FAILS_says_why_and_a_clean_end_does_not(caplog):
    async def failing(*_a, **_k):
        raise ValueError("the key exchange was refused")

    async def go(pump):
        c = CS.LiveStreamController(_ControllerBus(), _connector()[0], _creds, _idle_devices, pump=pump)
        await c.op("start")
        await asyncio.wait([c._task])
        return c._task.exception()

    caplog.set_level(logging.WARNING)
    assert _run(go(_pump_that_ends)) is None
    assert caplog.records == []
    assert isinstance(_run(go(failing)), ValueError), "the error still ends the task"
    said = [r.getMessage() for r in caplog.records if r.name == "tepna.cpap"]
    assert said == ["CPAP stream ended with an error — ValueError: the key exchange was refused"]


@pytest.mark.parametrize("n_bad", [1, 2])
def test_a_sample_that_the_LIVE_VIEW_refuses_does_not_end_the_stream(n_bad, caplog):
    """The real bus calls `float()` on each sample. One `null` raised through the pump and ended the night."""
    import telemetry

    bus = telemetry.TelemetryBus()
    bad = _data([0.1, None], [8.0, 8.1])
    dev = FakeDev([*_handshake(), _ack(), *[bad] * n_bad, _data([0.2, 0.3], [8.2, 8.3])])
    sink = _RecordingSink()
    with caplog.at_level(logging.INFO):
        n = _run(
            CS.stream_to_bus(
                bus,
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                extra_sinks=[sink],
                max_batches=n_bad + 1,
            )
        )
    assert n == n_bad + 1, "each batch is delivered"
    assert bus.snapshot("cpap_flow")["v"] == [0.2, 0.3], "the good batch after it is shown"
    assert len(bus.snapshot("cpap_pressure")["v"]) == 2 * (n_bad + 1), "the other channel of the bad batch is shown"
    refused = [r for r in caplog.records if "live view refused" in r.getMessage()]
    assert len(refused) == 1, "one time in each session"
    assert refused[0].getMessage() == "CPAP live view refused a batch of cpap_flow — the stream continues"
    line = next(r for r in caplog.records if "gap accounting" in r.getMessage())
    assert line.levelno == logging.WARNING and f"'view_errors': {n_bad}}}" in line.getMessage()


def test_a_session_that_the_live_view_took_whole_has_no_view_errors_field(caplog):
    dev = FakeDev([*_handshake(), _ack(), _data([0.1], [8.0])])
    with caplog.at_level(logging.INFO):
        _run(
            CS.stream_to_bus(
                FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
            )
        )
    line = next(r for r in caplog.records if "gap accounting" in r.getMessage())
    assert line.levelno == logging.INFO and "view_errors" not in line.getMessage()


def test_the_DEFAULT_flow_limit_does_not_end_the_stream_of_a_calm_sleeper():
    """A sine breath of 0.5 L at 15 per minute has a peak of 0.39 L/s. The old default of 0.5 L/s read ten
    minutes of it as no therapy; a breath that is half as deep must also pass."""
    import math

    for peak in (0.39, 0.2):
        s = CS.TherapyEndSink(asyncio.Event())
        s.open(CS.BRP_CHANNELS, 25.0)
        s.on_batch(_batch([peak * math.sin(2 * math.pi * i / 100) for i in range(600 * 25)]))
        assert s.fired is False, peak


def test_the_hold_adds_the_TIME_of_each_sample_across_a_change_of_rate():
    s = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.1, hold_s=2.0)
    s.open(CS.BRP_CHANNELS, 25.0)
    s.on_batch({"channels": {"PatientFlow": [0.0] * 25}, "interval_ms": 40})  # 1 s
    s.on_batch({"channels": {"PatientFlow": [0.0] * 4}, "interval_ms": 200})  # 0.8 s
    assert s.fired is False, "29 samples hold 1.8 s"
    s.on_batch({"channels": {"PatientFlow": [0.0]}, "interval_ms": 200})
    assert s.fired is True


@pytest.mark.parametrize("first", [0.9, None])
def test_the_hold_starts_from_zero_after_a_breath_or_an_unreadable_sample(first):
    s = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.5, hold_s=0.1)
    s.on_batch({"channels": {"PatientFlow": [first, 0.0]}, "interval_ms": 99.5})
    assert s.fired is False, "99.5 ms of quiet is less than the hold of 100 ms"


def test_the_requested_rate_gives_the_exact_time_of_one_sample():
    slow = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.5, hold_s=1.0)
    slow.open(["PatientFlow"], 1)
    slow.on_batch({"channels": {"PatientFlow": [0.0]}})
    assert slow.fired is True, "one sample at 1 Hz is a whole second"
    s = CS.TherapyEndSink(asyncio.Event(), flow_eps=0.5, hold_s=0.10005)
    s.open(["PatientFlow"], 10)
    s.on_batch({"channels": {"PatientFlow": [0.0]}})
    assert s.fired is False, "one sample at 10 Hz is 100 ms"
    s.on_batch({"channels": {"PatientFlow": [0.0]}})
    assert s.fired is True
