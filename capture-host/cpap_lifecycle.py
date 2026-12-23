# tepna-capture — cpap_lifecycle.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# The live CPAP stream's acquisition lifecycle, written to disk as it happens.
#
# `cpap_acq.AcqLifecycle` validates the states and stamps each move. Until 2026-12-22 no running code
# called it, so the box knew only "streaming" or "not streaming", and a night whose record stopped early
# gave no answer to the first question: did somebody stop it, or did it break? This module is the caller.
#
# IT WRAPS, AND THE STREAM DOES NOT KNOW. `connecting` wraps the connect call, `watching` wraps the pump,
# and one extra sink on the pump's own seam sees the encrypted session open and the first batch arrive.
# So neither the pump nor the controller has a line about states, and a fault here cannot reach a sample.
#
# HOW A SESSION ENDS ON DISK. Read the last row of a session id:
#   shutting_down → disconnected   somebody, or the therapy-end rule, asked the stream to stop
#   live_interrupted               the stream broke while it was live; `failure` names the class
#   error → disconnected           the start failed, or a fault ended the stream; `failure` names it.
#                                  The reason `closed before ready` means that no pump ran on the link
#   any other state                the process ended first: a crash, a power cut or a hard kill
# The last line is why each row reaches the file when its move happens, and not when the session ends.
#
# A NEW START IS A NEW SESSION ID, also after a drop. The raw record and the EDF file do the same.
#
# THE FILE NAME starts with `SESSIONDETECT.` for the reason `as11_version` gives: the browser apps already
# read that prefix as a sidecar.

from __future__ import annotations

import asyncio
import functools
import logging

import as11_pull
import torn_tail
from cpap_acq import AcqLifecycle, AcqState, FailureClass
from cpap_record import new_session_id

log = logging.getLogger("tepna.cpap_lifecycle")

FILENAME = "SESSIONDETECT.lifecycle.csv"
HEADER = "host_wall;host_monotonic;prev;new;reason;device;session;failure"

#: The device column. The model only: a serial number identifies a person's machine.
DEVICE = "as11"


def failure_class(exc: BaseException, *, stopping: bool = False) -> FailureClass:
    """The failure class of what ended a connect or a pump. PURE.

    A cancel under a stop request is the controller's emergency path: the stream did not end in its grace
    time. A silent link shows itself as a read that times out, so a timeout here is often a lost link; the
    class says what was seen, and does not guess the cause."""
    if isinstance(exc, asyncio.CancelledError):
        return FailureClass.TIMEOUT if stopping else FailureClass.RECOVERABLE_ERROR
    if isinstance(exc, TimeoutError):
        return FailureClass.TIMEOUT
    if isinstance(exc, as11_pull.As11Error):
        return FailureClass.PROTOCOL_FAILURE
    if "NotFound" in type(exc).__name__:
        return FailureClass.DEVICE_UNAVAILABLE
    if isinstance(exc, ConnectionError) or type(exc).__module__.startswith("bleak"):
        return FailureClass.TRANSPORT_FAILURE
    return FailureClass.RECOVERABLE_ERROR


class LiveLifecycle:
    """The lifecycle of each live session of one controller, and its file."""

    def __init__(self, path, *, new_id=new_session_id, **clocks):
        self._path = path
        self._new_id = new_id
        self._clocks = clocks  # `mono` and `wall` of AcqLifecycle, for tests
        self._now = AcqLifecycle(device_id=DEVICE, **clocks)

    def _record(self, move) -> None:
        """Append one row. The record is about the acquisition, so a full disk must not end the stream."""
        try:
            fresh = not torn_tail.cut_torn_tail(self._path)  # a torn last row must not fuse with the next one
            with open(self._path, "ab") as fh:  # bytes, so no locale and no platform changes a row
                if fresh:
                    fh.write((HEADER + "\n").encode())
                fh.write((move.as_row() + "\n").encode())
        except OSError:
            log.warning("the CPAP lifecycle row was not written: %s", move.new.value, exc_info=True)

    def _to(self, new: AcqState, reason: str) -> None:
        """Make one move and record it. An illegal move is refused, logged and not recorded."""
        if self._now.can(new):
            self._record(self._now.to(new, reason))
        else:
            log.warning("CPAP lifecycle: no move from %s to %s (%s)", self._now.state.value, new.value, reason)

    def _broke(self, exc: BaseException, *, stopping: bool = False) -> None:
        """The connect or the pump ended with an exception. The row holds its type, never its message,
        because a message can quote the device's reply."""
        if not self._now.can(AcqState.ERROR):
            log.warning("CPAP lifecycle: %s in state %s has no row", type(exc).__name__, self._now.state.value)
            return
        reason = type(exc).__name__ + (" after a stop request" if stopping else "")
        self._record(self._now.fail(failure_class(exc, stopping=stopping), reason))

    def _closed(self) -> None:
        """The link is closed. A session that broke while live keeps `live_interrupted` as its last state.

        A link can close before the pump starts, for example when a sink cannot open its file. The machine
        has no move from there to `disconnected`, so an `error` row comes first. Without it the last row
        stays `connected`, and the reader of the file concludes that the process died."""
        if self._now.state is AcqState.LIVE_INTERRUPTED:
            return
        if self._now.can(AcqState.ERROR):  # no state can move to `error` and to `disconnected`
            self._record(self._now.fail(FailureClass.RECOVERABLE_ERROR, "closed before ready"))
        self._to(AcqState.DISCONNECTED, "link closed")

    def connecting(self, connect):
        """`connect` with its states recorded. Each call opens a new session id."""

        async def recorded():
            self._now = AcqLifecycle(device_id=DEVICE, session_id=self._new_id(), **self._clocks)
            self._to(AcqState.CONNECTING, "start")
            try:
                write, recv_frame, disconnect = await connect()
            except (asyncio.CancelledError, Exception) as exc:
                self._broke(exc)
                self._closed()
                raise
            self._to(AcqState.CONNECTED, "link open")

            # `wraps` also carries `link_down`, the drop probe that rides on this function.
            @functools.wraps(disconnect)
            async def closing():
                try:
                    return await disconnect()
                finally:
                    self._closed()

            return write, recv_frame, closing

        return recorded

    def watching(self, pump):
        """`pump` with its states recorded. It adds one sink, after every sink that keeps data."""

        async def recorded(*args, should_stop, extra_sinks=(), **kw):
            self._to(AcqState.AUTHENTICATING, "key exchange")
            try:
                delivered = await pump(
                    *args, should_stop=should_stop, extra_sinks=[*extra_sinks, _Steps(self._to)], **kw
                )
            except (asyncio.CancelledError, Exception) as exc:
                self._broke(exc, stopping=should_stop.is_set())
                raise
            self._to(AcqState.SHUTTING_DOWN, "stop request")
            return delivered

        return recorded


class _Steps:
    """The pump's sink seam as a witness: `open` follows the key exchange, and the first batch is live."""

    def __init__(self, to):
        self._to = to
        self._first = [(AcqState.READY, "stream accepted"), (AcqState.LIVE_CAPTURING, "first batch")]

    def open(self, _channels, _fs) -> None:
        self._to(AcqState.AUTHENTICATED, "session key agreed")
        self._to(AcqState.CONFIGURING, "stream request")

    def on_batch(self, _batch) -> None:
        while self._first:
            self._to(*self._first.pop(0))

    def close(self) -> None:
        """Nothing to close: each row is on disk when its move happens."""
