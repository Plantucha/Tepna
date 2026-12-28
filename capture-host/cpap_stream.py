# tepna-capture — cpap_stream.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# CPAP live waveform → the telemetry bus. The piece that makes a ResMed AS11 flow/pressure trace show
# up in the monitor's Live-streams grid: it runs the encrypted BLE stream (as11_pull.stream) and pushes
# each batch onto the SAME TelemetryBus the wearables use, so the existing SSE endpoint + renderer draw
# it with no new UI. READ-ONLY: nothing here writes a device setting.
#
# TESTABLE BY INJECTION. The transport (write/recv_frame) and the cipher factory are parameters, exactly
# as as11_pull is — so the whole session→stream→push path runs against a fake device with an identity
# cipher, stdlib-only. capture.py supplies the real bleak transport + as11_cipher.make_cipher; the bleak
# connect is the only un-unit-tested edge, and it lives in the daemon shim, not here.
from __future__ import annotations

import asyncio
import logging

import acq_evidence_cpap
import time as _time

import cpap_edf_writer
import as11_cipher
import as11_pull
from cpap_ingest import GapCounters
import telemetry

DEFAULT_INTERVAL_MS = 40  # 25 Hz, the rate of the card's own BRP channels
DEFAULT_FLOW_EPS_LPS = 0.1  # |flow| at or below this is quiet — see TherapyEndSink for why it is not higher

_log = logging.getLogger("tepna.cpap")

# The BRP waveforms and their bus presentation. dataId → (bus key, label, unit). The device streams flow
# and mask pressure at the 40 ms BRP cadence; fs is derived from the sample interval, not hard-coded, so
# a caller that picks a different interval gets a truthful rate on the card.
BRP_CHANNELS = {
    "PatientFlow": ("cpap_flow", "CPAP Flow", "L/s"),
    "MaskPressure": ("cpap_pressure", "CPAP Pressure", "cmH₂O"),
}

# §8 — how long a cooperative stop is given to finish the current batch, drain and persist before the
# emergency cancel fires. A healthy 25 Hz stream checks should_stop every batch (~40 ms), so this is only
# ever hit by a pump stuck waiting on a frame that never comes.
STOP_GRACE_S = 5.0


def on_body_wearables(status_devices) -> list[str]:
    """The wearables currently ON A BODY — `telemetry.on_body(st) is not False` (True OR unknown), sorted.
    A CHARGING or off-body device is excluded (a docked ring cannot be interfered with; blocking on it made
    the gate unreachable when a capture is safest — the 2026-07-26 docked-sensors bug). Exposed separately
    so the condition can be LOGGED even when the coexistence gate is disabled and no longer blocks."""
    return sorted(name for name, st in (status_devices or {}).items() if telemetry.on_body(st) is not False)


def _coexistence_refusal(on_body: list[str]) -> str:
    return "a sensor is on the body (" + ", ".join(on_body) + ") — refusing to transmit beside it"


def gate(status_devices, *, enabled=True) -> str | None:
    """Refusal reason if a CPAP BLE stream must NOT start right now, else None.

    The bar the CPAP PULL enforces, single-sourced on `telemetry.on_body`: a 2.4 GHz BLE stream sits beside
    a sensor ON A BODY, so historically it must never run then. `status_devices` is the daemon's device map.

    ⚠️ `enabled` GATES THE BLOCK, and its default at the daemon is FALSE — the coexistence interlock is
    DISABLED BY OWNER ORDER (2026-08-23), which SUPERSEDES the findings-spec §13 conservative-semantics
    clause (documented, not silent). When disabled this NEVER blocks (returns None even with a sensor
    on-body); the caller logs which wearables were on-body so the congestion condition stays observable for
    post-mortems without any refusal. When enabled (the config opt-in), it refuses on `on_body is not False`
    exactly as before. This function stays pure; the logging lives at the one call site that has the logger.
    """
    on_body = on_body_wearables(status_devices)
    if on_body and enabled:
        return _coexistence_refusal(on_body)
    return None


class TherapyEndSink:
    """ACTING: end the live stream once the machine stops delivering therapy. A sink, so it rides the
    ONE ingestion seam beside the EDF and raw-record sinks — no second stream, no second link.

    ⚠️ WHY NOT THE SESSION DETECTOR, which is the obvious answer and is WRONG: the AS11 accepts ONE
    connection, so `run_shadow_loop` defers entirely while the controller streams (`is_capturing`).
    The detector is therefore structurally BLIND exactly when a stop would need detecting — it can
    open a session but can never close one. The flow channel is already arriving, costs nothing, and
    is the only observer present during therapy. (Measured 2026-08-25: with the machine stopped, flow
    sat flat at -0.01 L/s and pressure at 0.4 cmH₂O, while real breathing swings tens of L/min.)

    A sample is QUIET when |flow| <= `flow_eps`, OR when it repeats the previous sample exactly. A stop
    is `hold_s` CONTINUOUS seconds of quiet samples. Each sample adds its own interval, so the time comes
    from the samples and not from the wall clock. A stalled link cannot age the timer while no data
    arrives: a dropped link must not read as "therapy ended".

    🔴 WHY "REPEATS EXACTLY" COUNTS AS QUIET. With the blower stopped the AS11 FREEZES flow at one value,
    and that value is an offset that differs per night, not zero. Measured 2026-10-18 over the 55 live
    EDFs on vigil: the frozen idle value ranged -0.35 to +0.52 L/s, and on the nights it fell outside
    `flow_eps` the stream ran on after therapy (10-18: 3 h 9 min and counting at -0.11 L/s; 10-01:
    9.8 h at -0.12). During therapy (pressure >= 2 cmH₂O) the longest run of one exact flow value was
    3.3 s on any night, so a frozen run of `hold_s` cannot be breathing or an apnea. No threshold on the
    VALUE can catch an offset whose size the device picks; a threshold on CHANGE catches every one.
    ⚠️ `hold_s` is deliberately LONG (default 120 s). A genuine apnea is also silent, and a breath
    hold or a mask-off pause is silent; ending a night's recording on a 10-second quiet spell is a
    far worse failure than stopping late. Never tune this below the longest apnea worth recording.

    ⚠️ `flow_eps` must stay BELOW THE PEAK of a calm breath, or `hold_s` of quiet sleep reads as the end.
    A sine breath of 0.5 L at 15 per minute has a peak of 0.39 L/s, so the old default of 0.5 ended the
    stream of a calm sleeper. The frozen-value rule finds an idle offset above the limit, so the limit
    does not have to cover one.
    """

    def __init__(self, should_stop, *, flow_eps=DEFAULT_FLOW_EPS_LPS, hold_s=120.0, on_end=None):
        self._should_stop = should_stop
        self._flow_eps = float(flow_eps)
        self._hold_s = float(hold_s)
        self._on_end = on_end
        self._iv_ms = float(DEFAULT_INTERVAL_MS)
        self._quiet_ms = 0.0  # the time of consecutive QUIET samples (near zero, or frozen at one value)
        self._prev = None  # the last numeric flow sample, carried across batches
        self.fired = False

    def open(self, _channels, fs):
        if isinstance(fs, (int, float)) and fs > 0:
            self._iv_ms = 1000.0 / fs

    def on_batch(self, batch):
        if self.fired:
            return
        # The hold is timed at the stream's OWN rate, so the batch's observed interval replaces the
        # requested rate that `open` received. Kept otherwise: an absent, non-positive or non-finite
        # interval is no rate. A change of rate keeps the time that the earlier samples measured.
        iv = batch.get("interval_ms")
        if isinstance(iv, (int, float)) and not isinstance(iv, bool) and 0 < iv < float("inf"):
            self._iv_ms = float(iv)
        flow = (batch.get("channels") or {}).get("PatientFlow") or []
        for v in flow:
            if not isinstance(v, (int, float)):
                self._quiet_ms = 0.0  # an unreadable sample is no evidence of quiet
                self._prev = None
                continue
            if abs(v) <= self._flow_eps or v == self._prev:
                self._quiet_ms += self._iv_ms
            else:
                self._quiet_ms = 0.0  # ANY real breath resets the hold
            self._prev = v
        if self._quiet_ms >= self._hold_s * 1000.0:
            self.fired = True
            _log.info(
                "CPAP therapy end detected — flow |x| <= %.2f or frozen for %.0f s; stopping the stream",
                self._flow_eps,
                self._hold_s,
            )
            if self._on_end is not None:
                self._on_end()
            self._should_stop.set()  # the same cooperative stop the button uses

    def close(self):
        return None


def _close_each(resources) -> int:
    """Close each resource in its own guard, and return the number that failed. One failure is logged by
    class name with its traceback, and it does not stop the close of the resources after it."""
    failed = 0
    for r in resources:
        try:
            r.close()
        except Exception:  # noqa: BLE001 — the end of a session must reach each of its steps
            failed += 1
            _log.exception("CPAP %s did not close — its last file can be incomplete", type(r).__name__)
    return failed


def _end_step(what: str, step) -> dict:
    """Run one end step of a session in its own guard, and return the fields that it gives to the line.
    A step that fails gives no field, so the line does not state a value that nobody read."""
    try:
        return step() or {}
    except Exception:  # noqa: BLE001 — the end of a session must reach each of its steps
        _log.exception("CPAP session end: %s failed — its fields are not in the line", what)
        return {}


async def stream_to_bus(
    bus,
    write,
    recv_frame,
    pair_key,
    client_id,
    *,
    channels=None,
    extra_sinks=None,
    sample_interval_ms=DEFAULT_INTERVAL_MS,
    cipher_factory=as11_cipher.make_cipher,
    max_batches=None,
    should_stop=None,
    acq_evidence_out=None,
    clock_offset_provider=None,
    continuity=None,
    events=None,
    extra_ids=(),
    link_down=None,
):
    """Establish the encrypted session, then fan each AS11 StreamData batch out to `bus` AND to any
    `extra_sinks`. Returns the number of batches delivered.

    ONE INGESTION SEAM, PEERS ON IT. The bus card is the built-in consumer; `extra_sinks` (the on-disk
    EDF writer, a future raw sidecar) join it on the SAME batch loop — none is the sole consumer, and a
    new tap is one entry in the list, not a second stream. Each `extra_sink` implements open(channels,fs)
    / on_batch(batch) / close(); the bus is pushed inline as its samples are values, not a file to finalize.

    `channels` maps dataId → (bus_key, label, unit); defaults to flow + pressure. Each stream is
    registered ONCE (so the card shows immediately, even before the first frame), then every batch's
    samples are pushed under the matching bus key. `should_stop` (an asyncio.Event, optional) ends the
    pump cleanly between batches — the monitor's stop button. `cipher_factory` is injectable ONLY for
    tests (an identity cipher over plaintext frames); production uses the real AES factory.

    DRAIN-ON-DISCONNECT. A dropped link raises out of the batch loop (a recv times out with nothing left),
    and a StreamData fragment can even arrive ~230 ms AFTER the drop — the loop consumes any such buffered
    batch before the read fails. So every sink is CLOSED in a finally: a disconnect is never treated as
    end-of-data, and each delivered batch is finalized rather than lost with the exception. The file an
    EDF sink writes is only whole once closed, so this is what makes an interrupted night's EDF readable.

    AND THE TAIL IS NOW COUNTED. `link_down` is the transport's drop probe, forwarded to the pull loop,
    which folds every frame it reads into `counters.post_drop_tail`. The paragraph above has described
    that ~230 ms fragment since the drain was written; until the probe reached this layer the field it
    belongs in had no writer, so CPAP completeness could never be anything but UNKNOWN.
    """
    channels = channels or BRP_CHANNELS
    # UNPUBLISHED ids (Unit 2, 2026-09-19). Requested from the device in the SAME stream — one stream, no
    # StopStream — but registered on no bus and pushed to no card: a channel whose physical unit is not
    # yet pinned (`_LKF`, Leak — L/s or L/min, the PatientFlow quarantine one channel over) must not be
    # published as if it were. They reach the raw record VERBATIM (RawRecordSink keeps every channel of
    # a batch) and the byte counters, which is the whole purpose: the marginal cost of an id is
    # `bytes_json / frames_ok` with it on vs off, and the values are on disk for the pinning.
    extra_ids = [d for d in extra_ids if d not in channels]
    request_ids = list(channels) + extra_ids
    if extra_ids:
        _log.info("CPAP stream: requesting %s UNPUBLISHED — raw record only, no bus channel (unit unpinned)", extra_ids)
    requested_ms = sample_interval_ms  # §2 — retained for the observed-vs-requested comparison
    fs = 1000.0 / requested_ms  # the requested rate; the card shows it until the device speaks
    session_key = await as11_pull.establish(pair_key, client_id, write, recv_frame)
    seal, unseal = cipher_factory(session_key)
    for _did, (key, label, unit) in channels.items():
        bus.register(key, label, unit, fs, chans=1)
    counters = GapCounters()  # P3 gap accounting: frame classification + sink-write failures
    sinks = list(extra_sinks or ())
    for n, s in enumerate(sinks):
        try:
            s.open(channels, fs)
        except BaseException:
            _close_each(sinks[:n])  # the pump has not begun, so its own `finally` cannot close these
            raise
    delivered = 0
    view_errors = 0  # pushes that the live view refused; the durable record of those batches is whole
    clean = False  # set True only if the batch loop ends without raising
    observed_ms = None  # §2 — the device's OWN interval, authoritative once seen
    try:
        # The second witness (cpap_events). ADDITIVE: with `events` None the pull call is the old one.
        _ev_kw = {}
        if events is not None:
            events.mark_trigger("start")
            _ev_kw = {
                "subscribe": list(events.data_ids),
                "on_event": events.note,
                "on_subscribed": events.note_subscribed,
            }
        # The drop probe rides the same bag, for the same reason: a pump whose transport offers none
        # makes the byte-identical pull call it always made, and the counter stays None.
        if link_down is not None:
            _ev_kw["link_down"] = link_down
        async for batch in as11_pull.stream(
            write,
            recv_frame,
            seal,
            unseal,
            request_ids,
            sample_interval_ms=sample_interval_ms,
            max_batches=max_batches,
            counters=counters,
            **_ev_kw,
        ):
            # §2 OBSERVED INTERVAL IS AUTHORITATIVE. The device reports its actual sample interval on every
            # batch; trust IT over the requested nominal, WARN on a mismatch, and DETECT a mid-stream change
            # — never silently resample or ride the nominal. The bus push (and the EDF sink, which reads the
            # same batch) consume the observed rate.
            iv = batch.get("interval_ms")
            # INV8 — continuity is VERIFIED on the device's own clock. Every batch advances the sample the
            # next one is owed; the FIRST batch after a drop is compared against what the previous
            # session was owed. Fed BEFORE the interval checks below so a session that dies on its first
            # malformed interval still leaves a verdict for the session after it (cpap_continuity).
            if continuity is not None:
                continuity.note_frame(
                    batch.get("start_time"),
                    max((len(v) for v in (batch.get("channels") or {}).values() if isinstance(v, list)), default=0),
                    iv,
                )
            if isinstance(iv, (int, float)) and iv > 0:
                if observed_ms is None:
                    observed_ms = iv
                    if iv != requested_ms:
                        _log.warning(
                            "CPAP stream observed interval %s ms != requested %s ms — using the "
                            "observed rate as authoritative",
                            iv,
                            requested_ms,
                        )
                elif iv != observed_ms:
                    _log.warning("CPAP stream interval changed mid-stream: %s -> %s ms", observed_ms, iv)
                    observed_ms = iv
                fs = 1000.0 / observed_ms
            # INV9 ORDERING FIX: the DURABLE record is written BEFORE the bus push — the bus is a VIEW
            # of the acquisition, not the acquisition, so the authoritative copy must land first (the
            # merged #1701 loop pushed to the bus first; this reorders it). A sink write failure is
            # NON-FATAL but LOUD: count it (sink_errors) and keep streaming — the stream survives a
            # subscriber failure, and the failure is first-class gap-accounting data, never a silent drop.
            for s in sinks:
                # TIMED BECAUSE THE CONSUMER IS THE PRODUCER. This loop is a single sequential
                # `async for`, so a slow sink stops the loop pulling frames — and the loop-lag detector
                # measures the SHARED event loop and cannot name what held it. One `monotonic()` pair
                # per sink write costs 97 ns (measured), which is 1.8 ms per HOUR at the 5.2 frames/s a
                # real session delivers. The timing is taken around the write ONLY, so a sink that
                # raises is still timed up to the failure rather than silently uncounted.
                _t0 = _time.monotonic()
                try:
                    s.on_batch(batch)
                except Exception:  # noqa: BLE001 — ANY sink failure must not kill the stream (INV9)
                    counters.sink_errors += 1
                    # ⚠️ THIS LINE BELONGS TO THE `except`, NOT THE `finally` BELOW. #2641 inserted the
                    # timing `finally` between the two and the log slid into it, so it fired on EVERY
                    # successful write — measured on vigil 2026-09-19: 12,772 ERROR lines in 48 min
                    # (~5/s, one per batch per sink), each reading `sink_errors=0` and each carrying
                    # `NoneType: None` because there was no exception to attach. A loud failure path
                    # that also fires on success is a silent one: the real error, when it comes, is
                    # one line in fifteen thousand. The plant is a test that a clean batch logs
                    # NOTHING at ERROR.
                    _log.exception(
                        "CPAP durable sink failed — counted (sink_errors=%d), stream continues", counters.sink_errors
                    )
                finally:
                    counters.note_sink_write((_time.monotonic() - _t0) * 1000.0)
            for did, (key, _label, _unit) in channels.items():
                samples = batch["channels"].get(did)
                if samples:
                    try:
                        bus.push(key, samples, fs)
                    except Exception:  # noqa: BLE001 — a view that refuses a sample must not end the night
                        view_errors += 1
                        if view_errors == 1:  # one time in each session: a bad channel repeats at 5 Hz
                            _log.exception("CPAP live view refused a batch of %s — the stream continues", key)
            delivered += 1
            if should_stop is not None and should_stop.is_set():
                break
        # Reached ONLY by the loop ending on its own terms (cooperative stop, or max_batches). A dropped
        # link raises straight past this into the finally, leaving `clean` False — so the envelope's
        # completeness reflects what actually happened instead of assuming every session ended well.
        clean = True
    finally:
        # A sink that does not close can hold a file with no final record, so it counts as a sink error and
        # the line below becomes a WARNING. The steps after it must still run: without `note_end` the
        # tracker keeps the old clock, and the next night opens with a stall that did not occur.
        counters.sink_errors += _close_each(sinks)
        if continuity is not None:
            # THE STALL WRITER. `stalls` was declared with a spec citation and no detector behind it,
            # so `lost_coverage_missing` named it on every session and completeness could never read
            # COMPLETE. The detector is the continuity tracker's own owed-sample comparison; this line
            # is what carries it onto the gap-accounting record. BEFORE `summary()`, because
            # `lost_coverage` reads the field.
            counters.stalls = continuity.stalls
        _summary = counters.summary()
        if view_errors:
            _summary["view_errors"] = view_errors
        if events is not None:
            # The trigger's stop is the pump ending — however it ended. Recorded before the snapshot so
            # the stop delta is on the line; then the recorder closes with the sinks.
            _end_step("the stop mark of the events", lambda: events.mark_trigger("stop"))
            _summary = {**_summary, **_end_step("the events snapshot", events.snapshot)}
            _close_each([events])
        if continuity is not None:
            # The verdict for THIS session was fixed on its first frame; snapshot it before `note_end`
            # arms the next. It rides the gap-accounting line because that line is the only acquisition
            # surface live on a box with `raw_record_dir` unset — which is the production box today
            # (measured 2026-09-18: raw_record_factory None ⇒ acq_evidence_out None ⇒ no envelope).
            _summary = {**_summary, **_end_step("the continuity snapshot", continuity.snapshot)}
            continuity.note_end(clean=clean)
        # A measured stall is known loss, so it raises the line to WARNING like the other categories.
        if counters.total_lost or counters.sink_errors or counters.foreign_stream or counters.stalls or view_errors:
            _log.warning("CPAP stream gap accounting: %s", _summary)
        else:
            _log.info("CPAP stream gap accounting: %s", _summary)
        # ACQUISITION EVIDENCE CONTRACT, Phase B (ACQ-EVIDENCE-CONTRACT-2026-08-24-BRIEF §11/§18).
        # AFTER the sinks are closed — the raw record's clean close is the validation input, so
        # assembling before this would read a still-open record and report UNKNOWN for every session.
        # Emitted in the finally so an INTERRUPTED night gets its envelope too: a drop is exactly when
        # acquisition evidence matters, and the drain above means those batches are already durable.
        if acq_evidence_out is not None:
            _emit_acq_evidence(
                acq_evidence_out,
                sinks,
                counters,
                observed_ms,
                clean,
                clock_offset_provider,
                continuity=continuity,
                events=events,
                requested_ms=requested_ms,
            )
    return delivered


def _emit_acq_evidence(
    out,
    sinks,
    counters,
    observed_ms,
    stopped_cleanly,
    clock_offset_provider=None,
    continuity=None,
    events=None,
    requested_ms=None,
):
    """Assemble the live envelope from the closed sinks and hand it to `out`. Never raises into the
    pump: evidence is a REPORT ABOUT the acquisition, so failing to write it must not also destroy the
    acquisition's return value. A sink with no `acq_facts` (the EDF writer) is not the raw record."""
    try:
        raw = next((s.acq_facts() for s in sinks if hasattr(s, "acq_facts")), None)
        if raw is None:
            return
        edf = next((s.path for s in sinks if hasattr(s, "path") and not hasattr(s, "acq_facts")), None)
        # The envelope needs a TIME to be joinable to a night (a CPAP night is built from SD EDFs, whose
        # names carry no host session id — so the join is by day, not by filename, and a null start makes
        # the envelope unjoinable). The raw record holds the acquisition's start verbatim; convert it at
        # this boundary via the ONE device parser, and leave it None when the stamp cannot be dated —
        # never now() (§2.6).
        start_ms = cpap_edf_writer.device_stamp_to_tms(raw.get("first_device_start"))
        # THE MEASURED DEVICE-vs-HOST OFFSET, so a reconciliation joins honestly instead of reading the
        # AS11's ~21 fast minutes as a real gap. Read at EMIT time, not at start: the newest anchors are
        # the ones a consumer must judge staleness against. Provider absent or refusing ⇒ None ⇒
        # `assemble_live` fills ClockOffset.unknown(), which is the honest "not measured" and NOT a zero.
        clock_offset = None
        if clock_offset_provider is not None:
            try:
                clock_offset = clock_offset_provider()
            except Exception:  # noqa: BLE001 — a measurement we could not read is UNKNOWN, not a failure
                _log.warning("CPAP clock offset unavailable for the envelope; recording it as unknown")
        out(
            acq_evidence_cpap.assemble_live(
                raw,
                counters=counters.summary(),
                # INV8: absent (None) when no tracker was wired — the envelope must not default a
                # continuity verdict any more than the tracker may (§∅).
                continuity=continuity.snapshot() if continuity is not None else None,
                edf_path=edf,
                observed_interval_ms=observed_ms,
                requested_interval_ms=requested_ms,
                stopped_cleanly=stopped_cleanly,
                start_time_ms=start_ms,
                # WHICH CLOCKS STAMPED THE RECORD, read off the record itself. Left unpassed this took
                # `assemble_live`'s UNKNOWN default, so every live CPAP envelope denied a second clock
                # in the same call that carried the measured offset between the two (#3906's defect on
                # this rail). The derivation is the adapter's, beside the vocabulary it answers in.
                clock_status=acq_evidence_cpap.clock_status_for(raw),
                clock_offset=clock_offset,
                # The second witness (cpap_events), or None when none was wired — never an empty record.
                events=events.snapshot() if events is not None else None,
            )
        )
    except Exception:  # noqa: BLE001 — see the docstring: the report must not sink the acquisition
        _log.exception("CPAP acquisition-evidence emit failed — the capture itself is unaffected")


class LiveStreamController:
    """Start/stop lifecycle for the live CPAP waveform, driven by the monitor's button.

    The daemon injects a `connect` (opens the BLE link on the free radio → write/recv_frame/disconnect)
    and a `load_creds` (reads as11_creds.json). Everything else — the gate, the task, the bus cleanup —
    is here and unit-tested; the only un-covered edge is the bleak connect itself, which lives in the
    daemon shim. One controller per daemon; `op("start"|"stop")` is what the endpoint calls."""

    def __init__(
        self,
        bus,
        connect,
        load_creds,
        devices,
        *,
        channels=None,
        pump=stream_to_bus,
        edf_sink_factory=None,
        raw_record_factory=None,
        coexistence_gate=False,
        acq_evidence_out=None,
        therapy_end_factory=None,
        clock_offset_provider=None,
        continuity=None,
        events_factory=None,
        extra_ids=(),
    ):
        self._bus = bus
        self._connect = connect
        self._load_creds = load_creds
        self._devices = devices  # () -> the daemon's device-status map, for the on-body gate
        self._channels = channels or BRP_CHANNELS
        self._pump = pump
        # The 2.4 GHz coexistence interlock. DEFAULT FALSE — disabled by owner order 2026-08-23 (supersedes
        # findings-spec §13). When False the stream starts even beside an on-body wearable and only LOGS the
        # condition; set True (config cpap.ble_stream.coexistence_gate) to restore the blocking behaviour.
        self._coexistence_gate = coexistence_gate
        # () -> a fresh on-disk EDF sink for this session, or None to stream to the bus alone. The daemon
        # supplies one; a bus-only controller (and every existing test) leaves it None and is unaffected.
        self._edf_sink_factory = edf_sink_factory
        # () -> a fresh RawRecordSink for this session (the durable JSONL raw record, INV9), or
        # None for no on-disk record. Peers with the EDF sink on the one ingestion seam.
        self._raw_record_factory = raw_record_factory
        # (AcquisitionEvidence) -> None, called once per session after the sinks close — the Phase B
        # execution witness. None (the default) keeps the prior behaviour exactly, so every existing
        # controller and injected test pump is unaffected.
        self._acq_evidence_out = acq_evidence_out
        self._starting = False
        self._stopping = False  # a stop holds the lock; `op` and `_busy` read it
        self._clock_offset_provider = clock_offset_provider
        # (should_stop_event) -> a fresh TherapyEndSink for this session, or None for NO acting. Default
        # None keeps every existing controller and test bus-only and non-acting.
        self._therapy_end_factory = therapy_end_factory
        # INV8 — ONE tracker per controller, living ACROSS sessions, because the session after a drop
        # needs the clock the session before it left behind. Injected for tests; a real daemon gets
        # the default. `continuity_resume_hint` is set ONCE by the builder when the autostart record
        # says a therapy was in progress at daemon start: the tracker is brand-new then and would
        # default to `continuous` for a session that is really a resume across a process it did not
        # survive. The hint is consumed by the first start.
        # None ⇒ INV8 off, prior behaviour byte-for-byte (the documented additive pattern below). The
        # daemon's builder ALWAYS passes one — gate-asserted, because a tracker nobody constructs is
        # the half-wired shape this brief keeps finding (`raw_record_dir` is off on the production box
        # for exactly that reason, and the acq-evidence surface with it).
        self._continuity = continuity
        self.continuity_resume_hint = False
        # () -> a fresh cpap_events.EventRecorder for this session, or None for NO event subscription.
        # The device's own session-boundary witness beside the trigger's. Default None keeps every
        # existing controller and injected test pump byte-identical; the daemon wires one only when
        # `cpap.ble_stream.events.enabled` is true (ships cold — a live BLE change is the owner's).
        self._events_factory = events_factory
        # dataIds requested beyond `channels` and PUBLISHED NOWHERE (see stream_to_bus). Empty by
        # default; the daemon fills it from `cpap.ble_stream.extra_data_ids`, only with a raw record.
        self._extra_ids = tuple(extra_ids)
        # The LAST session's SINKS, kept ACROSS the stop — the eager-start retention decision runs
        # after the stream has ended and must be able to name the fragment it is discarding.
        #
        # THE SINKS, NOT THEIR PATHS, AND THAT IS THE WHOLE FIX. This used to snapshot paths eagerly
        # in `_start` as `[s.path for s in _sinks if hasattr(s, "path")]`, which produced the wrong
        # answer twice over: `RawRecordSink` names its file `_path` and has no `path`, so the
        # authoritative raw record was silently filtered OUT of the discard list; and `EdfSink.path`
        # is its `_final`, which is None until the first dated batch arrives — and the snapshot ran
        # before the pump task was even scheduled. So the list was `[None]`, and the consumer's
        # `unlink(None)` raises TypeError, which is neither FileNotFoundError nor OSError: it escaped
        # the discard loop and killed the auto-start task for the rest of the night, silently.
        # Resolving at READ time is what makes the answer true whenever it is asked.
        self._session_sinks: list = []
        self._therapy_end_sink = None  # this session's flow witness, kept for `ended_on_flow`
        self._task = None
        self._stop = None
        self._interval_ms: int  # what the running stream was asked for; each start sets it before the task exists
        self._disconnect = None
        # §7 START/STOP CONCURRENCY. `_start` has an `await self._connect()` BETWEEN the `_running()` check
        # and assigning `_task`, so two concurrent op("start") calls both pass the check and both spawn a
        # pump → two acquisition sessions on ONE link. This lock RESERVES the whole start/stop transition
        # before the first await, so at most ONE session owns the live stream and stop/restart cannot race
        # connect/auth. (asyncio.Lock is loop-agnostic at construction on 3.10+, so building the controller
        # outside a running loop — as the daemon does — is fine.)
        self._lock = asyncio.Lock()

    @property
    def ended_on_flow(self) -> bool | None:
        """Did the therapy-end sink end the latest session? None when no sink was armed for it.

        False on a session that is over means that something else ended it: the stop button, a link
        drop or a pump error. Auto-start reads this to tell a drop from the end of the night."""
        snk = self._therapy_end_sink
        return None if snk is None else bool(snk.fired)

    @property
    def last_sink_paths(self) -> list:
        """This session's on-disk artifact paths, resolved AT READ TIME. Read-only to consumers.

        Both spellings are accepted deliberately: `EdfSink` publishes a `path` property, while
        `RawRecordSink` keeps `_path` and has none. The previous code filtered on `hasattr(s, "path")`
        and so dropped the raw record entirely — the authoritative INV9 artifact, silently surviving
        every discard it was supposed to be part of. A falsy path is skipped rather than returned: an
        EDF that never opened has no name, and a None here reaches `unlink()` as a TypeError, which is
        neither FileNotFoundError nor OSError and so escapes the caller's guard.
        """
        out = []
        for snk in self._session_sinks:
            p = getattr(snk, "path", None) or getattr(snk, "_path", None)
            if p:
                out.append(p)
        return out

    def _keys(self):
        return [key for _did, (key, _l, _u) in self._channels.items()]

    def _running(self):
        return self._task is not None and not self._task.done()

    def _busy(self):
        """Streaming OR trying to. THIS is what the shadow detector must defer on, not `_running`.

        🔴 THE START WINDOW WAS A RACE. `_running` is True only once `self._task` exists, and the task
        is created AFTER `await self._connect()` — so through the entire connect + key-exchange window
        the controller reads as idle, the shadow poll fires, both reach for the same AS11 on the same
        radio, and bluez answers `org.bluez.Error.InProgress`. Witnessed on the owner's box
        2026-08-30 amid repeated Start clicks. The AS11 accepts ONE connection; deferral has to begin
        at start-INTENT, not at capturing.

        A STOP IS BUSY TOO. `_stop_op` takes the task out of `self._task` before it waits, so for the grace
        and the close of the link this read idle while the link was still up."""
        return self._starting or self._stopping or self._running()

    async def op(self, action, *, sample_interval_ms=None):
        """`sample_interval_ms` is the rate for THIS start only; None asks for the 25 Hz default."""
        if action != "start":
            async with self._lock:
                self._stopping = True
                try:
                    return await self._stop_op()
                finally:
                    self._stopping = False
        # A RE-CLICK MUST ANSWER, NOT QUEUE. `op` holds the lock across `await self._connect()`, so a
        # second click used to block for the whole connect timeout and then run a start nobody wanted
        # any more — N clicks serialised into N connects. Try-acquire instead: if a start is already
        # in flight, say so immediately.
        if self._stopping:
            # NOT "already": no stream follows a stop, so this start did not occur and the answer says so.
            return {"ok": False, "error": "a stop is in progress — try again in a few seconds"}
        if self._lock.locked():
            # ok:TRUE, and that is deliberate. The requested action IS under way — this is the same
            # "already" answer a start gets when the stream is up, not a failure, and reporting it as
            # one would make a double-click read as an error. It also keeps the §7 contract the
            # concurrency test pins (both starts ok, one sees `already`) rather than editing that
            # assertion to match a new shape.
            return {
                "ok": True,
                "starting": True,
                "already": True,
                "detail": "a start is already in progress — give it a few seconds",
            }
        async with self._lock:
            self._starting = True
            try:
                return await self._start(sample_interval_ms)
            finally:
                # Cleared whether the start SUCCEEDED or FAILED. A flag left set on the failure path
                # would mute the shadow detector for the rest of the night, which is worse than the
                # race it was added to close.
                self._starting = False

    async def _start(self, sample_interval_ms=None):
        if self._running():
            # The rate of the stream that RUNS, not the one this click asked for.
            return {
                "ok": True,
                "streaming": True,
                "already": True,
                "channels": self._keys(),
                "sample_interval_ms": self._interval_ms,
            }
        devs = self._devices()
        reason = gate(devs, enabled=self._coexistence_gate)
        if reason:
            return {"ok": False, "error": reason}
        if not self._coexistence_gate:
            # Gate DISABLED by owner order 2026-08-23 — `gate` permitted the start; if a wearable IS on a
            # body, record it (no refusal) so a 2.4 GHz congestion post-mortem still has the condition.
            on_body = on_body_wearables(devs)
            if on_body:
                _log.warning(
                    "coexistence gate DISABLED (owner order 2026-08-23) — CPAP stream starting beside "
                    "ON-BODY wearable(s): %s",
                    ", ".join(on_body),
                )
        creds = self._load_creds()
        if not creds:
            return {"ok": False, "error": "no AS11 credentials on this box — pair the CPAP first"}
        # AN ABSENT CPAP IS NOT AN ERROR, and it must not surface as one. The device is either
        # advertising or it is not: off, asleep, or held by the myAir phone app, which takes the AS11's
        # ONE allowed BLE link. That is an ordinary state with an ordinary answer, and returning a bare
        # 500 with a bleak class name taught the owner to read a working button as broken.
        # THE FILES OF THE SESSION BEFORE ARE NO LONGER THIS CONTROLLER'S TO NAME. `last_sink_paths` feeds a
        # DELETE (the false-start discard), and until `_launch` ran it still named the earlier recording
        # through the whole connect, and after a connect that failed.
        self._session_sinks = []
        try:
            write, recv_frame, disconnect = await self._connect()
        except Exception as e:  # noqa: BLE001 — bleak raises subclasses that are not OSError
            name = type(e).__name__
            if "NotFound" in name or "not found" in str(e).lower():
                return {
                    "ok": False,
                    "unreachable": True,
                    "error": "CPAP not found — is it on, and not connected to the myAir phone "
                    "app? The AS11 allows one BLE link at a time.",
                }
            return {"ok": False, "error": f"{name}: {e}"}
        try:
            return self._launch(creds, write, recv_frame, disconnect, sample_interval_ms)
        except Exception:
            # No task exists yet, so nothing else owns this link: `_busy()` reads False, and the next start
            # replaces the stored `disconnect`. The AS11 allows one link, so a link that stays open here
            # declines each later user of the CPAP.
            self._disconnect = self._stop = None
            _close_each(self._session_sinks)
            try:
                await disconnect()
            except Exception:  # noqa: BLE001 — the error of the start is the one to report
                _log.warning("CPAP link did not close after a start that failed", exc_info=True)
            raise

    def _launch(self, creds, write, recv_frame, disconnect, sample_interval_ms):
        """Build the session on an open link and start its pump. If a step raises, `_start` closes the link."""
        self._session_sinks = []
        self._disconnect = disconnect
        self._stop = asyncio.Event()
        kw = {"channels": self._channels, "should_stop": self._stop}
        if sample_interval_ms is not None:
            kw["sample_interval_ms"] = sample_interval_ms
        self._interval_ms = sample_interval_ms or DEFAULT_INTERVAL_MS
        # THE DROP PROBE, when this transport carries one. It rides ON `disconnect` rather than as a
        # fourth element of the tuple, and that is a deliberate choice about blast radius: the connect
        # result is unpacked as a triple at fifteen call sites on the P0 path — the two operator
        # probes, the spool pull, the adapter failover, the one-shot notify retry — and in every
        # injected transport in the tests. Widening the contract for all of them to serve one consumer
        # is the change this unit exists not to make. The carrier is the right one too: both halves
        # answer a question about the link ending, one asking and one telling.
        _probe = getattr(disconnect, "link_down", None)
        if _probe is not None:
            kw["link_down"] = _probe
        # INV8: the session's opening continuity state is resolved HERE, before the pump sees a frame.
        # After a drop it is `resumed-unverified` until the first frame's device clock says otherwise.
        if self._continuity is not None:
            self._continuity.note_start(resume_hint=self.continuity_resume_hint)
            self.continuity_resume_hint = False
            kw["continuity"] = self._continuity
        # Fresh sinks per session — the durable raw record leads (authoritative copy), then the EDF.
        # Only passed when a factory is configured, so a bus-only pump (and the injected test pumps) never
        # see the kwarg. The pump writes every sink BEFORE the bus push (INV9), so order here is only the
        # order among sinks, not durable-vs-bus.
        _factories = [f for f in (self._raw_record_factory, self._edf_sink_factory) if f is not None]
        # Remember THIS session's SINKS across the stop (see __init__): both the raw record and the
        # EDF — a discarded false start must leave no orphan, and the raw record is an orphan too when
        # the session it records was never a session. The PATHS are resolved when ASKED, not here:
        # neither sink can answer this question yet (the EDF has no dated name until its first batch,
        # which the pump below has not produced), so asking now is exactly how the old snapshot came
        # back `[None]`.
        _sinks = self._session_sinks
        for f in _factories:
            _sinks.append(f())  # one at a time, so a factory that raises leaves the earlier sink in the list
        self._therapy_end_sink = None
        # ACTING (therapy-end auto-stop). LAST in the list on purpose: the sinks ahead of it persist this
        # batch BEFORE it can set `should_stop`, so the batch that triggers the stop is still written. It
        # sets the SAME cooperative event the monitor's stop button uses, so the pump drains and every
        # sink closes normally — the EDF is finalized, never truncated. None ⇒ acting OFF, prior behaviour.
        if self._therapy_end_factory is not None:
            self._therapy_end_sink = self._therapy_end_factory(self._stop)
            _sinks.append(self._therapy_end_sink)
        if _sinks:
            kw["extra_sinks"] = _sinks
        if self._acq_evidence_out is not None:
            kw["acq_evidence_out"] = self._acq_evidence_out
        # ADDITIVE: passed only when there IS one, so a controller built without a provider makes the
        # byte-identical call it always did. A kwarg that appears unconditionally is a signature change
        # for every pump, including the fakes in tests that pin this forwarding.
        if self._clock_offset_provider is not None:
            kw["clock_offset_provider"] = self._clock_offset_provider
        # Same additive rule: a recorder only when a factory was configured.
        if self._events_factory is not None:
            kw["events"] = self._events_factory()
        if self._extra_ids:
            kw["extra_ids"] = self._extra_ids
        self._task = asyncio.create_task(
            self._release_when_done(
                self._pump(
                    self._bus, write, recv_frame, bytes.fromhex(creds["masterPairKey"]), creds["clientId"], **kw
                ),
                disconnect,
            )
        )
        out = {
            "ok": True,
            "streaming": True,
            "channels": self._keys(),
            "sample_interval_ms": self._interval_ms,
        }
        if self._edf_sink_factory is not None:
            refusal = cpap_edf_writer.edf_refusal(self._interval_ms)
            if refusal:
                out["edf_note"] = refusal
        if self._continuity is not None:
            out.update(self._continuity.snapshot())  # INV8: the state this session OPENED in
        return out

    async def _release_when_done(self, pump, disconnect):
        """Run the pump, and CLOSE THE LINK when it ends ON ITS OWN.

        🔴 A STREAM THAT STOPS ITSELF MUST STILL LET GO OF THE AS11. The therapy-end sink, a link drop
        and a pump error all end the pump without `op("stop")`, and `disconnect` was only ever called
        from `_stop_op`. So the BLE link stayed open and `as11_link_guard` kept naming "live-stream" as
        the holder: on the owner's box 2026-10-29 the stream auto-stopped at 04:21 and the shadow poll
        and the spool pull were declined for 16 h, until a daemon restart.

        `_stop_op` takes `self._disconnect` BEFORE it waits for the task, so when this finally runs
        under a stop the identity check fails and the link is closed there, once."""
        try:
            return await pump
        except Exception as e:  # noqa: BLE001 — named here, then raised unchanged
            _log.warning("CPAP stream ended with an error — %s: %s", type(e).__name__, e)
            raise
        finally:
            if self._disconnect is disconnect:
                self._disconnect = None
                self._drop_cards()  # as the stop button does: a card with no stream shows old samples as live
                _log.info("CPAP stream ended on its own — closing the AS11 link")
                try:
                    await disconnect()
                except Exception:  # noqa: BLE001 — best-effort link close, as in _stop_op
                    pass

    def _drop_cards(self):
        for key in self._keys():
            self._bus.unregister(key)

    async def _stop_op(self):
        task, stop, disconnect = self._task, self._stop, self._disconnect
        self._task = self._stop = self._disconnect = None
        try:
            if task is not None and not task.done():
                # §8 COOPERATIVE STOP IS THE NORMAL PATH: signal should_stop and let the pump finish its
                # current batch, DRAIN, close the sinks (persist the EDF) and end on its own. Cancellation is
                # the EMERGENCY fallback for a pump that will not stop — and WHEN it fires we RECORD it, so a
                # truncated recording is never an ambiguous termination.
                # stop is guaranteed non-None for a live task: _start sets self._stop (an Event) BEFORE
                # self._task, both under self._lock, and _stop_op reads/nulls the pair together — so reaching
                # here with a task but no stop is unreachable, and an unconditional set is provably safe.
                stop.set()
                try:
                    await asyncio.wait_for(asyncio.shield(task), STOP_GRACE_S)
                except asyncio.TimeoutError:
                    _log.warning(
                        "CPAP stream did not stop cooperatively within %.0fs — CANCELLING (emergency); the "
                        "final record may be truncated",
                        STOP_GRACE_S,
                    )
                    task.cancel()
                    try:
                        await task
                    except asyncio.CancelledError:
                        pass  # WE cancelled it one line up; the cancellation coming back is the
                        # CONFIRMATION that it stopped, not a fault
                    except Exception:  # noqa: BLE001 — a cancelled stream must not stop us tearing the link down
                        pass
                except Exception:  # noqa: BLE001 — a pump that ended by ERROR still lets us close the link
                    pass
        finally:
            # In a `finally`, because this method took `disconnect` out of the controller: when the wait above is
            # cancelled, nothing else can close the link, and the AS11 allows one.
            if disconnect is not None:
                try:
                    await disconnect()
                except Exception:  # noqa: BLE001 — best-effort link close; never crash the stop path
                    pass
            self._drop_cards()
        return {"ok": True, "streaming": False}
