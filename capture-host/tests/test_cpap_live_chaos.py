# tepna-capture — tests/test_cpap_live_chaos.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One live CPAP session, replayed with one fault at each frame in turn (phase P7 of the hardening charter).

The other tests name one fault and one place. These take the whole tape: the real pump, the real raw record
and the real lifecycle file read the same frames, and the fault moves over every read. After each run the
outputs must tell one story:

* the raw record and the bus hold the same batches, and each one is a batch that the device sent, with its stamp;
* the last lifecycle row says how the session ended;
* the envelope has the start of the first batch, so a reader can join it to a night;
* the next session, on a whole tape, does not carry what broke this one.

The frames are made here. The sessions of the real machine are private and stay out of the repository.
"""

import asyncio
import functools
import json

import cpap_edf_writer
import cpap_stream as CS
import pytest
from cpap_lifecycle import FILENAME, HEADER, LiveLifecycle
from cpap_record import RawRecordSink
from test_cpap_stream import PAIR_KEY, FakeBus, _ack, _data, _handshake, _identity_factory

SETUP = 3  # two frames of the key exchange, and the answer to the stream request
STAMP = "2026-08-23T01:30:2{}.730Z"
SENT = [(STAMP.format(i), [0.5 * i, 0.25 * i], [5.0 + i, 6.0 + i]) for i in range(1, 5)]


def _frame(stamp, flow, pressure, **changes):
    vcid, wire = _data(flow, pressure)
    msg = json.loads(wire)
    msg["params"].update(startTime=stamp, **changes)
    return vcid, json.dumps(msg).encode()


def _tape():
    return [*_handshake(), _ack(), *(_frame(*batch) for batch in SENT)]


READS = len(_tape())


class LinkLost(ConnectionError):
    """What a read raises when the link is gone."""


def _torn(frame):
    vcid, wire = frame
    return vcid, wire[: len(wire) // 2]


# A fault that ends the session: what the reader gets in place of the frame, and the class that the last row names.
ENDS = {
    "the link drops": (lambda _frame: LinkLost("gone"), "transport_failure"),
    "the link goes silent": (lambda _frame: TimeoutError(), "timeout"),
    "the task is cancelled": (lambda _frame: asyncio.CancelledError(), "recoverable_error"),
    "half a frame arrives": (_torn, "recoverable_error"),
}

# A frame that is not a batch of this stream. It comes before the frame that was due, and the session goes on.
STRAYS = {
    "a frame of another stream": _frame(STAMP.format(9), [99.0], [99.0], streamId=7),
    "a frame with no samples": _frame(STAMP.format(9), [], [], data=[]),
    "a frame with no stream": _frame(STAMP.format(9), [99.0], [99.0], streamId=None),
}


class _Link:
    """A tape of frames. An exception on the tape is raised, and a read after the last frame finds no link."""

    def __init__(self, tape):
        self._tape = iter(tape)
        self.closed = 0

    async def connect(self):
        return self.write, self.recv_frame, self.disconnect

    async def write(self, _frame):
        return None

    async def recv_frame(self):
        item = next(self._tape, LinkLost("the tape ended"))
        if isinstance(item, BaseException):
            raise item
        return item

    async def disconnect(self):
        self.closed += 1


class _Run:
    """One session on the real parts, and what it left behind."""

    def __init__(self, folder, life, name, tape):
        self.bus, self.link, self.envelopes, self.error = FakeBus(), _Link(tape), [], None
        self._record, self._folder, self._name = folder / f"{name}.jsonl", folder, name
        asyncio.run(self._go(life))

    async def _go(self, life):
        pump = life.watching(functools.partial(CS.stream_to_bus, cipher_factory=_identity_factory))
        sink = RawRecordSink(str(self._record), device_id="as11", session_id=self._name, provenance={})
        write, recv_frame, disconnect = await life.connecting(self.link.connect)()
        try:
            await pump(
                self.bus,
                write,
                recv_frame,
                PAIR_KEY,
                "cid",
                should_stop=asyncio.Event(),
                extra_sinks=[sink],
                acq_evidence_out=self.envelopes.append,
            )
        except (asyncio.CancelledError, Exception) as exc:
            self.error = exc
        finally:
            await disconnect()

    def recorded(self):
        """The batches on disk, or None when the session never opened its record."""
        if not self._record.exists():
            return None
        rows = [json.loads(line) for line in self._record.read_text().splitlines()[1:]]
        assert [r["seq"] for r in rows] == list(range(1, len(rows) + 1))
        assert {r["stream_id"] for r in rows} <= {1}
        return [(r["device_start"], r["samples"]["PatientFlow"], r["samples"]["MaskPressure"]) for r in rows]

    def on_the_bus(self):
        keys = {"cpap_flow": [], "cpap_pressure": []}
        for key, values, _fs in self.bus.pushed:
            keys[key].append(values)
        return list(zip(keys["cpap_flow"], keys["cpap_pressure"], strict=True))

    def last_row(self):
        lines = (self._folder / FILENAME).read_text().splitlines()
        rows = [dict(zip(HEADER.split(";"), line.split(";"), strict=True)) for line in lines[1:]]
        return [r for r in rows if r["session"] == self._name][-1]


def _life(folder):
    ids = iter(("broken", "next"))
    return LiveLifecycle(str(folder / FILENAME), new_id=lambda: next(ids))


def _holds_exactly(run, batches):
    assert run.recorded() == batches
    assert run.on_the_bus() == [(flow, pressure) for _stamp, flow, pressure in batches]
    first = cpap_edf_writer.device_stamp_to_tms(batches[0][0]) if batches else None
    assert [e.start_time_ms for e in run.envelopes] == [first]
    assert run.link.closed == 1


@pytest.mark.parametrize("at", range(READS))
@pytest.mark.parametrize("fault", ENDS)
def test_a_fault_that_ends_the_session_loses_no_batch_before_it(tmp_path, fault, at):
    make, failure = ENDS[fault]
    tape, life = _tape(), _life(tmp_path)
    tape[at] = make(tape[at])

    run = _Run(tmp_path, life, "broken", tape)

    assert run.error is not None
    if at < SETUP - 1:  # the key exchange broke, so no sink opened and there is no record to judge
        assert run.recorded() is None and run.bus.pushed == [] and run.envelopes == []
        assert run.link.closed == 1
    else:
        _holds_exactly(run, SENT[: max(at - SETUP, 0)])
    last = run.last_row()
    if at > SETUP:
        assert (last["new"], last["failure"]) == ("live_interrupted", failure)
    else:
        assert (last["prev"], last["new"]) == ("error", "disconnected")

    after = _Run(tmp_path, life, "next", _tape())
    _holds_exactly(after, SENT)
    assert (after.last_row()["new"], after.last_row()["failure"]) == ("live_interrupted", "transport_failure")


@pytest.mark.parametrize("at", range(SETUP, READS + 1))
@pytest.mark.parametrize("stray", STRAYS)
def test_a_stray_frame_changes_no_batch_and_ends_nothing(tmp_path, stray, at):
    tape = _tape()
    tape.insert(at, STRAYS[stray])

    run = _Run(tmp_path, _life(tmp_path), "broken", tape)

    _holds_exactly(run, SENT)
    assert isinstance(run.error, LinkLost), "the session ran to the end of the tape"
