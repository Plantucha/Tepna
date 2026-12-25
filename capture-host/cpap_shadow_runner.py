# tepna-capture — cpap_shadow_runner.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The daemon-side runner that drives the AS11 session detector + clock discipline in SHADOW mode,
# from ONE short-connect poll. It ties together the tested pure cores — cpap_supervisor (the
# state machine), cpap_detect (get_items → Observation), as11_clock (device-clock anchor) — behind
# injected seams, so the whole poll cycle is unit-tested without a radio.
#
# COEXISTENCE (the lesson of 2026-08-25): a separate poll must NOT compete with the CPAP live-stream
# controller for the AS11 — one BLE device, one connection. `is_capturing()` (bound to the
# controller's _running) gates the poll: while the controller streams, the runner defers entirely
# and takes NO connection. It polls only while the controller is idle — exactly the "poll only while
# INACTIVE" ruling.
#
# READ-ONLY: only establish + get_items (Get) + get_date_time — never Set/Enter*/SetDateTime. Shadow:
# it writes SESSIONDETECT.csv (would-have decisions) + AS11CLOCK.csv (offset/rate anchors) and drives
# nothing. Clock Contract untouched (the device stamp is parsed at the ingest boundary by regex).

from __future__ import annotations

import asyncio
import logging

from cpap_detect import LEAK_REFUSED, extract_fields, extract_leak, raw_state
from cpap_supervisor import Decision, Observation

import as11_clock
import as11_cipher
import as11_pull
import torn_tail

__all__ = ["poll_cycle", "run_shadow_loop", "SessionSidecar", "POLL_ITEMS", "LEAK_ITEMS"]

log = logging.getLogger(__name__)

# The read-only DataItems each poll needs: explicit therapy state, the mask corroborator, and the
# MachineMetrics subtree carrying the LastTherapyUseDateTime device-verdict marker.
POLL_ITEMS = ["FGState", "MaskPressure", "MachineMetrics"]

# ── `Leak` RIDES ITS OWN Get, AND IS DELIBERATELY NOT IN `POLL_ITEMS` ─────────────────────────────
#
# The brief's one open item asks whether `Leak` object-validity flips fast and cleanly enough to be
# promoted from corroborator to primary, and it cannot be asked until the poll records the object. The
# obvious instrumentation — append "Leak" to POLL_ITEMS — RISKS THE DETECTOR ITSELF, and the risk is
# not measurable from here. The device refuses `Leak` while it idles (`-11201 InvalidObject`, §4). If a
# refused item fails the WHOLE `Get`, `get_items` raises, the `except` below reads `get_result = None`,
# and every idle poll becomes an UNREACHABLE observation — the detector would stop witnessing Standby
# on exactly the nights it is meant to measure, and `therapy_minutes` would refuse the night for
# coverage. Whether this device errors the whole response or carries per-item errors in-band is NOT
# recorded anywhere in the repo, and only the hardware can answer it.
#
# A second `Get` needs no answer to that question: it is correct under both encodings, costs one more
# RPC on a link that is already open and established (the ~1 s connect is the cost, not the round
# trip), and the refusal arrives where it can be read as the signal it is. It also runs ONLY after the
# primary read SUCCEEDED, so no reply to the shared rpc_id is ever in flight when it asks.
LEAK_ITEMS = ["Leak"]


async def poll_cycle(
    *,
    connect,
    creds,
    supervisor,
    host_epoch,
    establish=as11_pull.establish,
    cipher_factory=as11_cipher.make_cipher,
    get_items=as11_pull.get_items,
    get_date_time=as11_pull.get_date_time,
    poll_items=POLL_ITEMS,
    leak_items=LEAK_ITEMS,
    version=None,
):
    """One short-connect poll → `(decision, anchor, clock_row)`.

    `decision` is the supervisor's classification of this observation; `anchor` is a
    `(host_epoch_s, device_epoch_s)` clock pair or None (unread/unparseable); `clock_row` is
    `(host_epoch_s, device_iso, device_epoch_s)` for the AS11CLOCK.csv sidecar. A failed device
    read yields an UNREACHABLE observation (never a fabricated state) and a None anchor. The link
    is always disconnected in the `finally`.

    The host time of the clock pair is the MIDDLE of two host reads, one before `get_date_time` and
    one after it (board #19387, U25-1). The host time of the observation stays the read before the
    first `Get`: the two `Get` calls come between that read and the device clock, so that read as a
    clock anchor put their duration into the offset.

    `Leak` is read on a SECOND `Get` over the same established link, and only after the primary read
    succeeded — see `LEAK_ITEMS` for why it is not one call. Its three readings and the blank fourth
    are `cpap_detect.LEAK_*`; nothing classifies on them yet.

    `version` is an `as11_version.VersionLog`, or None. It writes its own file."""
    # The key is read BEFORE the connect. An Unpair empties `creds` in place (`capture._as11_forget_creds`),
    # and one that lands during the connect must not turn this poll into a KeyError on an open link.
    pair_key, client_id = bytes.fromhex(creds["masterPairKey"]), creds["clientId"]
    # The unpack is INSIDE the try, deliberately. If `connect()` returns a malformed tuple the link is
    # already open, and unpacking outside the try would leak it exactly the way a raise inside
    # `_cpap_ble_connect` used to (see the LEAK GUARD there). Defence in depth: the transport closes
    # its own failures, and this closes a bad contract from any injected transport.
    conn = await connect()
    disconnect = None  # bound BEFORE the try, or a failed unpack raises NameError in the finally and
    # buries the real error under it.
    try:
        write, recv_frame, disconnect = conn
        key = await establish(pair_key, client_id, write, recv_frame)
        seal, unseal = cipher_factory(key)
        host_s = float(host_epoch())
        try:
            get_result = await get_items(write, recv_frame, seal, unseal, poll_items)
        except as11_pull.As11Error:
            get_result = None
        leak, leak_state = None, None
        if get_result is not None:
            try:
                leak_result = await get_items(write, recv_frame, seal, unseal, leak_items)
            except as11_pull.As11Error as exc:
                # A REFUSAL IS THE SIGNAL; ANY OTHER FAILURE IS NO READING. `is_invalid_object` keeps
                # those apart, and the blank state says we did not measure validity this poll rather
                # than claiming the device refused.
                leak_state = LEAK_REFUSED if as11_pull.is_invalid_object(exc) else None
            else:
                leak, leak_state = extract_leak(leak_result)
        clock_before_s = float(host_epoch())
        try:
            device_iso = await get_date_time(write, recv_frame, seal, unseal)
        except as11_pull.As11Error:
            device_iso = None
        clock_s = (clock_before_s + float(host_epoch())) / 2.0
        # LAST on the link, so a device that does not answer costs no reading above it.
        if version is not None and version.due(host_s):
            await version.read(write, recv_frame, seal, unseal, host_s)

        host_ms = int(host_s * 1000)
        if get_result is None:
            obs = Observation(host_ms=host_ms, reachable=False)
        else:
            fg, use, mask = extract_fields(get_result)
            obs = Observation(
                host_ms=host_ms,
                reachable=True,
                fg_state=fg,
                last_therapy_use=use,
                mask_pressure=mask,
                leak=leak,
                leak_state=leak_state,
                fg_raw=raw_state(get_result),
            )
        decision = supervisor.observe(obs)

        device_epoch = as11_clock.parse_device_epoch_s(device_iso)
        anchor = (clock_s, device_epoch) if device_epoch is not None else None
        return decision, anchor, (clock_s, device_iso, device_epoch)
    finally:
        if disconnect is not None:
            await disconnect()


def _notify_unreachable(on_unreachable, exc):
    """Tell the caller a poll ACTUALLY RAN AND FAILED. Never raises.

    🔴 THE DISTINCTION THIS SEAM CARRIES IS THE WHOLE POINT, AND IT IS NOT VISIBLE ANYWHERE ELSE.
    This loop has three outcomes and only two of them are observable from outside: a DEFERRED cycle
    (`is_capturing()` — the radio is busy, so we never looked) writes nothing and calls nothing, and a
    SUCCESSFUL poll calls `on_cycle`. A poll that ran and FAILED wrote a journal row and then
    `continue`d before `on_cycle`, so STATUS only ever saw successes and could not tell "the machine
    did not answer" from "we did not ask".

    Those need opposite responses. Absence-because-we-never-looked is not evidence about the device;
    absence-after-asking is. A wedge detector fed the first would fire every time a wearable streamed.

    `exc` is passed so the caller gets the failure CLASS — a `BleakDeviceNotFoundError` (machine off)
    and an `InProgress` (radio contended) are the same UNKNOWN in the journal today."""
    if on_unreachable is None:
        return
    try:
        on_unreachable(exc)
    except Exception:  # a REPORT about a failure must not become a second failure
        log.debug("on_unreachable hook failed", exc_info=True)


async def run_shadow_loop(
    *,
    connect,
    creds,
    supervisor,
    is_capturing,
    session_writer,
    clock_writer,
    host_epoch,
    sleep,
    poll_interval_s,
    should_stop,
    on_cycle=None,
    on_unreachable=None,
    on_no_key=None,
    poll_cycle=poll_cycle,
    version=None,
):
    """Poll the AS11 in shadow mode until `should_stop()`; write both sidecars each cycle.

    `is_capturing()` gates the poll — while the CPAP controller streams, the runner takes NO
    connection (it must not fight the controller for the one AS11 link) and just sleeps. When idle,
    it runs one `poll_cycle`, writes the decision to `session_writer` (SESSIONDETECT.csv) and the
    clock row to `clock_writer` (AS11CLOCK.csv), and — on a poll that could not reach the machine at
    all — writes an UNREACHABLE row rather than nothing. ⚠️ That last clause described behaviour this
    function did not have until 2026-08-30: it said "records nothing but the unreachable decision"
    while both failure branches `continue`d before any write, so the journal held successes only. `on_cycle`, if given, receives
    each `(decision, anchor)` (the seam a caller uses to accumulate anchors for as11_clock.analyze).

    While `creds` holds no key the runner opens no link and writes no row: nothing was asked, so nothing
    failed. `on_no_key()`, if given, runs on each such cycle, so a poll that was on the link when the key
    went away cannot leave its answer behind."""
    with_version = {} if version is None else {"version": version}
    had_key = True
    while not should_stop():
        # BEFORE the connect: an Unpair empties `creds` in place, and a pairing fills it again.
        has_key = bool(creds.get("masterPairKey"))
        if had_key and not has_key:
            log.info("AS11 shadow detector: no pairing key — no poll until the CPAP is paired again")
        elif has_key and not had_key:
            log.info("AS11 shadow detector: a pairing key is present — the polls start again")
        had_key = has_key
        if not has_key:
            _hold(supervisor, host_epoch)
            if on_no_key is not None:
                on_no_key()
            await sleep(poll_interval_s)
            continue
        if is_capturing():
            # No row and no `on_unreachable`: nothing was asked, so nothing failed.
            _hold(supervisor, host_epoch)
            await sleep(poll_interval_s)
            continue
        try:
            decision, anchor, clock_row = await poll_cycle(
                connect=connect, creds=creds, supervisor=supervisor, host_epoch=host_epoch, **with_version
            )
        except (OSError, as11_pull.As11Error) as e:
            if _cancel_was_swallowed():
                raise asyncio.CancelledError from e
            # connect/establish failed outright — a link we could not open, not a device verdict.
            # Expected and frequent (the AS11 is off, or the controller holds it), so kept quiet in
            # the LOG — but recorded in the journal, because "expected" is not "not worth knowing":
            # eleven consecutive hours of it is exactly what made 2026-08-29 unknowable.
            _write_unreachable(session_writer, host_epoch, e)
            _hold(supervisor, host_epoch)
            _notify_unreachable(on_unreachable, e)
            await sleep(poll_interval_s)
            continue
        except Exception as e:
            if _cancel_was_swallowed():
                raise asyncio.CancelledError from e
            # A shadow OBSERVER must survive ANY poll failure — never let one crash the loop. The
            # bleak connect (an injected seam) raises BleakError/BleakDBusError subclasses that are
            # NOT OSError — e.g. `org.bluez.Error.InProgress` when the adapter is contended by the
            # wearable captures — and one such error silently killed this task on 2026-08-25 (enabled,
            # armed, zero rows). Log it so a persistent fault is VISIBLE rather than invisible, then
            # keep polling. (CancelledError is a BaseException, so a clean shutdown still propagates.)
            log.warning("AS11 shadow poll failed (%s: %s) — skipping cycle", type(e).__name__, e)
            _write_unreachable(session_writer, host_epoch, e)
            _hold(supervisor, host_epoch)
            _notify_unreachable(on_unreachable, e)
            await sleep(poll_interval_s)
            continue
        _write_row(session_writer, decision)
        host_s, device_iso, device_epoch = clock_row
        offset = (host_s - device_epoch) if device_epoch is not None else None
        _write_row(clock_writer, _utc_iso(host_s), host_s, device_iso, device_epoch, offset)
        if on_cycle is not None:
            on_cycle(decision, anchor)
        await sleep(poll_interval_s)


def _write_row(writer, *row) -> None:
    """Write one sidecar row of a GOOD poll. A write that fails costs the row and never the loop.

    A full disk raised out of `run_shadow_loop` here and ended the detector for the rest of the run, while
    the row of a failed poll was already safe (`_write_unreachable`)."""
    try:
        writer.write(*row)
    except Exception as e:  # noqa: BLE001
        log.warning("AS11 shadow row not written (%s: %s) — the polls go on", type(e).__name__, e)


def _hold(supervisor, host_epoch) -> None:
    """Tell the supervisor that this cycle saw NOTHING, so a Standby run does not span the gap.

    The supervisor clears its Standby timer on an unreachable observation, and until 2026-12-24 a failed
    connect and a cycle skipped for the stream never gave it one. Two Standby polls on the two sides of
    a two-hour stream then read as two hours of Standby and closed the session."""
    supervisor.observe(Observation(host_ms=int(host_epoch() * 1000), reachable=False))


def _cancel_was_swallowed() -> bool:
    """True when this task was asked to stop and the poll raised something else instead.

    🔴 A CANCEL THAT ARRIVES AS A POLL FAILURE IS STILL A CANCEL. Measured on the capture box, 2026-11-07
    19:04 to 2026-11-08 12:11: at 5 daemon stops the cancel landed inside the AS11 connect. Within 40 ms
    the connect raised `BleakDeviceNotFoundError`, not `CancelledError`. The broad `except` took it as a
    failed poll and slept the 30 s interval, and the stop abandoned the task at 15 s. `cancelling()`
    keeps its count when a callee swallows the `CancelledError`, so it still says the stop was asked."""
    task = asyncio.current_task()
    assert task is not None  # the loop always runs inside a task
    return task.cancelling() > 0


def _utc_iso(epoch_s: float) -> str:
    import datetime

    return datetime.datetime.fromtimestamp(epoch_s, datetime.timezone.utc).isoformat(timespec="seconds")


def _write_unreachable(session_writer, host_epoch, exc):
    """Record one unreachable poll. Never raises — a REPORT about a failure must not become a second
    failure, and least of all one that stops the observer that is still trying."""
    try:
        session_writer.write(UnreachableRow(int(host_epoch() * 1000), type(exc).__name__))
    except Exception:  # noqa: BLE001
        log.debug("could not record the unreachable poll", exc_info=True)


class UnreachableRow:
    """A poll that could not reach the machine, written as DATA rather than as a gap.

    🔴 WITHOUT THIS, SILENCE IS AMBIGUOUS AND THE FILE CANNOT SAY WHICH. A failed poll used to log and
    `continue`, so `SESSIONDETECT.csv` recorded only successes — and its silence meant, with equal
    plausibility: the CPAP is absent · the detector task is dead · the daemon is down. Those need
    OPPOSITE responses. Measured 2026-08-30: the journal stopped at 19:36:53 and eleven hours later
    nothing could say whether therapy had run, because nothing had been watching. The night became
    unknowable, and "no therapy" and "no observer" were byte-identical on disk.
    (This module's own header already records the mirror case — 2026-08-25, "enabled, armed, zero
    rows", which was a DEAD TASK producing exactly the same emptiness.)

    ⚠️ THE OBSERVATION COLUMNS ARE BLANK, NEVER ZERO. `fg_state`, `last_therapy_use`, `mask_pressure`
    and `baseline_use` were not observed, and a zero there would be a measurement nobody made — the
    same fabrication `reachable=False` exists to prevent. `reachable` is the column the schema has
    always carried for exactly this and which nothing ever wrote."""

    __slots__ = ("host_ms", "error")

    def __init__(self, host_ms, error):
        self.host_ms = host_ms
        self.error = error

    def as_row(self) -> str:
        cells = {
            "host_ms": self.host_ms,
            "prior_state": "",
            "state": "",
            "transition": "",
            "action": "unreachable",
            "trigger": self.error,  # the error CLASS, so a persistent fault is identifiable
            "confidence": "",
            "reachable": False,
        }
        return ";".join("" if cells.get(f) is None else str(cells.get(f, "")) for f in Decision.ROW_FIELDS)


class SessionSidecar:
    """The SESSIONDETECT.csv sidecar — one row per shadow decision, duck-typed on Decision.as_row()
    (the RingClock/OxyLife idiom). Owns the file + header; Decision owns the row schema."""

    def __init__(self, path: str):
        from cpap_supervisor import Decision

        self.path = path
        # APPEND + line-buffered, never truncating "w" at 64 KB — see the identical note on
        # as11_clock.ClockSidecar. A daemon restart must not cost the night's decisions, and a
        # decision row must reach disk when it is made, not when 64 KB has accumulated.
        fresh = not torn_tail.cut_torn_tail(path)  # a torn last row must not fuse with the next one
        self._fh = open(path, "a", buffering=1, newline="\n")
        if fresh:
            self._fh.write(";".join(Decision.ROW_FIELDS) + "\n")
        self.rows = 0

    def write(self, decision) -> None:
        self._fh.write(decision.as_row() + "\n")
        self.rows += 1

    def close(self) -> None:
        try:
            self._fh.flush()
            self._fh.close()
        except (OSError, ValueError):
            log.warning("cpap shadow decision log did not close cleanly — its tail may be unwritten", exc_info=True)
