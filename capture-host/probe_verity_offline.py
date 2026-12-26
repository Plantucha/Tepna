#!/usr/bin/env python3
# tepna-capture — probe_verity_offline.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# CAN WE FORCE THE VERITY TO RECORD TO ITS OWN FLASH? The Phase-1 probe for POLAR-ONBOARD-BACKUP §7.
#
# WHAT THIS IS TESTING. The brief assumed the start op was PS-FTP and needed a new transport plus a
# widened query allowlist. It is not: the Verity's onboard recording is the ORDINARY PMD control-point
# START, with ONE BIT set on the measurement-type byte (§4a). If that is right, forcing a recording is
# a flag on a command `capture.py` already sends every session — and this probe is what proves it
# against hardware rather than against a reading of the SDK.
#
#   status  = 0x05                      -> per-measurement active state, top 2 bits (0=none, 1=online,
#                                          2=offline, 3=both).  READ-ONLY.
#   start   = 0x02 <meas|0x80> <TLVs>   -> record to flash instead of streaming.
#   stop    = 0x03 <meas>               -> ONE stop serves both. It does NOT carry the recording
#                                          bit: `03 82` is refused with GATT Unlikely Error 0x0E.
#
# ── SAFETY, and why it is shaped like this ──────────────────────────────────────────────────────────
#
# * READ-ONLY BY DEFAULT. A bare run only asks `status`. Starting a recording needs `--force-record`,
#   because it WRITES to the device and because of the next two points.
# * STOP IS PROVEN BEFORE START IS ATTEMPTED. The probe issues STOP first (idempotent — it
#   clears any recording left running by an earlier attempt) and STOPS AGAIN in a `finally`. A probe
#   that can start something it cannot stop is how a sensor ends up quietly filling its flash, hitting
#   the memory limit, and auto-stopping mid-night (§0.2's fabricated-absence class).
# * ONE DATA TYPE CANNOT BE BOTH (brief §2). Recording PPG offline means there is NO live PPG for as
#   long as it runs. Default target is therefore ACC — the cheapest stream to lose for a mechanism
#   test — and PPG must be asked for explicitly.
# * WHILE IT RECORDS, THE DEVICE REFUSES FILE TRANSFER (`SYSTEM_BUSY`, §4a). Do not run a pull against
#   a device this probe has left recording; that is what the `finally` is for.
# * A Polar holds ONE BLE link. Stop the daemon first:
#       sudo -n /usr/local/lib/tepna/tepna-restart.sh stop 10     # deadman-restarts in 10 min
#
#   python probe_verity_offline.py --address AA:BB:CC:DD:E0:15                    # status only
#   python probe_verity_offline.py --address AA:BB:CC:DD:E0:15 --force-record     # the real test
#
# ⚠️ `in_charger` (0x0D) — a Polar on its dock refuses every PMD START. If the device is charging this
# probe cannot answer the question; take it off the charger. That is a device state, not a bug, and it
# is reported as such rather than as a failed experiment.

from __future__ import annotations

import argparse
import asyncio
import json

import subprocess

from bleak import BleakClient, BleakScanner
from bleak.backends.device import BLEDevice
from bleak.exc import BleakError

import polar_pmd as pmd


async def _is_bonded(address: str) -> bool | None:
    """Does BlueZ hold a bond for this address? `None` when bluetoothctl cannot be asked.

    Read rather than assumed, because it is the whole difference between "press the button" and
    "pair it first", and those send the operator to opposite ends of the room."""
    try:
        info = subprocess.run(["bluetoothctl", "info", address], capture_output=True, text=True, timeout=15).stdout
    except Exception:  # noqa: BLE001
        return None
    return "Bonded: yes" in info


_MEAS_BY_NAME = {v: k for k, v in pmd.MEAS_NAME.items()}

# The control-point reply budget, NAMED so a test can shorten it (as a default-arg literal it was
# unpatchable, and every test of an unanswered read paid it in full).
CP_REPLY_TIMEOUT_S = 6.0


class _Control:
    """The PMD control point: write a command, await its indication.

    The queue exists because control-point replies are INDICATIONS on a different characteristic from
    the one we write. The probe keeps one command in flight at a time, and a frame counts as the reply
    only when it answers THAT command (`_answers`): a late status reply once stood in for the ack of the
    STOP, and the START went out with no proof that STOP works. Each frame left out goes to
    `other_replies` of `report`."""

    def __init__(self, client: BleakClient, report: dict | None = None):
        self.client, self.q = client, asyncio.Queue[bytes]()
        self.report = {} if report is None else report

    def _on_indication(self, _sender, data: bytearray):
        self.q.put_nowait(bytes(data))

    async def start(self):
        await self.client.start_notify(pmd.PMD_CONTROL, self._on_indication)

    async def send(self, cmd: bytes, timeout: float | None = None) -> bytes | None:
        while not self.q.empty():  # drop stale replies from a previous command
            self._leave_out(self.q.get_nowait())
        await self.client.write_gatt_char(pmd.PMD_CONTROL, cmd, response=True)
        try:
            # ONE budget for the command, however many other frames arrive inside it.
            return await asyncio.wait_for(self._reply_to(cmd), CP_REPLY_TIMEOUT_S if timeout is None else timeout)
        except asyncio.TimeoutError:
            return None

    async def _reply_to(self, cmd: bytes) -> bytes:
        while not _answers(cmd, frame := await self.q.get()):
            self._leave_out(frame)
        return frame

    def _leave_out(self, frame: bytes) -> None:
        self.report.setdefault("other_replies", []).append(frame.hex())


def _answers(cmd: bytes, frame: bytes) -> bool:
    """Is `frame` the reply to `cmd`? An enveloped reply names its opcode in byte 1. A bare one names
    nothing, and only a status reply has that form (`pmd.parse_status_response`)."""
    if frame[:1] == bytes([pmd.CTRL_RESPONSE_MARKER]):
        return frame[1:2] == cmd[:1]
    return cmd == pmd.status_cmd()


def _status_of(reply: bytes | None) -> dict:
    if reply is None:
        return {"error": "no reply to status"}
    parsed = pmd.parse_status_response(reply)
    if not parsed:  # an error reply, for one: the H10 answers `f0050001`
        return {"error": f"the status reply names no measurement: {reply.hex() or 'empty'}"}
    return {pmd.MEAS_NAME[m]: pmd.ACTIVE_NAME.get(st, st) for m, st in sorted(parsed.items())}


def _ack_status(reply: bytes | None) -> tuple[int, str]:
    """A control-point ACK is `[0xF0, op, meas, status, ...]`; status is what we care about."""
    if reply is None:
        return pmd.NO_ACK, pmd.CTRL_STATUS[pmd.NO_ACK]
    code = reply[3] if len(reply) > 3 and reply[0] == 0xF0 else (reply[-1] if reply else pmd.NO_ACK)
    return code, pmd.CTRL_STATUS.get(code, f"unknown_{code:#04x}")


# A link that drops raises one of these from a write, a subscribe or a disconnect. Anything else is a
# defect in this file and keeps its traceback.
_LINK_ERRORS = (BleakError, OSError, EOFError)

# How many new links the backstop may take before it reports that the device can still be recording.
STOP_LINKS = 3


async def _stop_and_read(cp: _Control, meas: int, got: dict) -> bool | None:
    """Stop `meas`, then ask the device. The STATUS decides, never the ACK of the stop: True means that
    the device says it does not record, False that it does, None that it did not answer."""
    got["stop_ack"] = _ack_status(await cp.send(pmd.stop_cmd(meas)))[1]
    reply = await cp.send(pmd.status_cmd())
    got["status_after"] = _status_of(reply)
    states = pmd.parse_status_response(reply or b"")  # an error reply gives {} too: it says nothing of a recording
    return not pmd.is_recording(states, meas) if states else None


async def _stop_on_new_link(dev, adapter: str | None, meas: int, out: dict) -> bool | None:
    """The stop of the `finally` travels on the link that may have just failed. This one does not.

    Each try is published, so a report says what the device answered and on which link."""
    stopped: bool | None = None
    tries = out["stop_on_new_link"] = []
    for _ in range(STOP_LINKS):
        got: dict = {}
        tries.append(got)
        try:
            async with BleakClient(dev, adapter=adapter) if adapter else BleakClient(dev) as client:
                cp = _Control(client, got)
                await cp.start()
                stopped = await _stop_and_read(cp, meas, got)
        except _LINK_ERRORS as exc:
            got["error"] = f"{type(exc).__name__}: {exc}"
        if stopped:
            break
    return stopped


async def run(address: str, adapter: str | None, meas: int, force: bool, seconds: float) -> dict:
    out: dict = {"address": address, "measurement": pmd.MEAS_NAME[meas], "forced": force}
    # NOT ADVERTISING IS NOT ABSENT — fall back to the bonded path, exactly as polar_psftp does.
    #
    # `find_device_by_address` needs to catch a live advertisement. A bonded+trusted Polar sitting idle
    # off the charger emits none, so a 20 s scan sees nothing and this probe reported "device not
    # found — is it advertising, and is the daemon stopped?" — a message that sends the operator to
    # look at the daemon when the daemon was never the problem. Measured 2026-08-10: a 20 s
    # `bluetoothctl scan` saw no advertisement while `bluetoothctl info` reported
    # `Paired: yes / Bonded: yes / Trusted: yes`. BlueZ already knows the device by path, so
    # `BleakClient(address)` resolves it without a fresh advert.
    #
    # `polar_psftp.__aenter__` has carried this fallback for months with the reasoning written out;
    # this probe simply never got it. Keeping the scan FIRST is deliberate — it returns a rich device
    # object and confirms the radio is hearing anything at all — the address is the fallback, not the
    # default.
    # ANNOTATED as the union the fallback below actually produces: a rich device object when the scan
    # saw an advertisement, the bare address string when it did not. Inferred from the scan alone it
    # is `BLEDevice | None`, which rejects both the fallback assignment and the BleakClient call.
    dev: BLEDevice | str | None = await BleakScanner.find_device_by_address(address, timeout=20.0)
    if dev is None:
        dev = address
        out["reached_by"] = "bonded address (no advertisement seen)"
    else:
        out["reached_by"] = "advertisement"
    # ⚠️ THE FALLBACK MUST NOT COST THE CLEAN DIAGNOSIS. Handing `BleakClient` a bare address when the
    # device is genuinely absent raises `BleakDeviceNotFoundError` out of `__aenter__` as a raw
    # traceback — which is what the first cut of this change shipped, replacing an actionable sentence
    # with a stack dump. The two states need DIFFERENT actions and must be reported apart:
    #   bonded, no advertisement, connect works   -> idle on a wrist; nothing to do
    #   bonded, no advertisement, connect refused -> the sensor is OFF or out of range. A Verity Sense
    #                                                off its charger is not ON; it needs its button.
    client_cm = BleakClient(dev, adapter=adapter) if adapter else BleakClient(dev)
    try:
        client = await client_cm.__aenter__()
    except BleakError as exc:
        bonded = await _is_bonded(address)
        return {
            **out,
            "error": f"could not reach the device: {type(exc).__name__}: {exc}",
            "bonded": bonded,
            "diagnosis": (
                "bonded and trusted, but BlueZ has no device object — the sensor is "
                "POWERED OFF or out of range. Off the charger is not the same as ON: "
                "press its button, then re-run."
                if bonded
                else "not bonded — pair it first (bonding.ensure_bonded / bluetoothctl)"
                if bonded is False
                else "bond state UNKNOWN (bluetoothctl unavailable) — powered off and unpaired cannot be told apart"
            ),
        }
    # ⚠️ ALREADY ENTERED ABOVE. An `async with client_cm` here calls `__aenter__` a SECOND time and
    # bleak raises "Client is already connected" — a bug that hides on every failure path (the connect
    # raises first and the second enter is never reached) and appears only when the device is actually
    # reachable. It shipped in the first cut of this change for exactly that reason: the sensor was off,
    # every run took the error path, and the success path went unexercised. Own the exit explicitly.
    started, stopped = False, None
    try:
        cp = _Control(client, out)
        await cp.start()

        out["status_before"] = _status_of(await cp.send(pmd.status_cmd()))
        if not force:
            out["verdict"] = "read-only run — pass --force-record to attempt a recording"
            return out

        # Clear anything a previous attempt left running. Idempotent, and it proves STOP works on this
        # device BEFORE we ask it to start something.
        code, name = _ack_status(await cp.send(pmd.stop_cmd(meas)))
        out["pre_stop_ack"] = name
        if code == pmd.NO_ACK:
            # The header promises that STOP is proven before START is sent. Silence proves nothing.
            out["error"] = "the STOP before the START got no answer, so no START was sent"
            return out

        # ∅ The second value names how the START was chosen, so an unanswered settings query is published
        # beside the fixed-table command it led to, never read as an empty menu (`pmd.start_for_reply`).
        start, out["start_source"] = pmd.start_for_reply(meas, await cp.send(pmd.get_settings_cmd(meas)))
        if start is None:
            return {**out, "error": f"no START command for {pmd.MEAS_NAME[meas]}"}
        out["start_cmd"] = pmd.as_offline(start).hex()

        started = True  # before the write: a START whose answer is lost can still have started
        try:
            code, name = _ack_status(await cp.send(pmd.as_offline(start)))
            out["start_ack"] = name
            if code == 0x0D:
                out["verdict"] = (
                    "device is IN THE CHARGER — every PMD start is refused while docked. "
                    "Take it off the dock and re-run; this is not a protocol failure."
                )
                return out
            await asyncio.sleep(min(seconds, 60.0))
            # ONE status read, and the published `status_during` IS the evidence for the boolean below.
            # §∅: `parse_status_response(b"")` is `{}` and `is_recording({}, meas)` is False, so an
            # UNANSWERED read used to publish `recording_confirmed_by_device: False` and the verdict
            # "the device does not report recording" — an assertion about the device drawn from silence,
            # in the one file that already had the honest form (`_status_of`, "no reply to status").
            # It also read status TWICE, so the status it published could not certify the boolean.
            reply = await cp.send(pmd.status_cmd())
            out["status_during"] = _status_of(reply)
            # An ERROR reply parses to `{}` too, and it says nothing of a recording (as in `_stop_and_read`).
            states = pmd.parse_status_response(reply or b"")
            recording = pmd.is_recording(states, meas) if states else None
            out["recording_confirmed_by_device"] = recording
            out["verdict"] = (
                "FORCED RECORDING CONFIRMED — the device reports it is recording to flash"
                if recording
                else f"start was answered '{name}' but the status query got no measurement state, so "
                "whether it is recording was NOT established"
                if recording is None
                else f"start was answered '{name}' but the device does not report recording"
            )
        finally:
            # Always. Even on an exception, even on a timeout — see the header.
            # A link error of this STOP stays here. Raised, it would replace the error that is already on
            # its way out, and a defect of this file would read as a link that failed.
            try:
                stopped = await _stop_and_read(cp, meas, out)
            except _LINK_ERRORS as exc:
                out["error"] = f"the link failed: {type(exc).__name__}: {exc}"
    except _LINK_ERRORS as exc:
        # The report survives the link: `start_ack` is what the operator needs to know what was started.
        out["error"] = f"the link failed: {type(exc).__name__}: {exc}"
    finally:
        try:
            await client_cm.__aexit__(None, None, None)
        except _LINK_ERRORS as exc:
            out["disconnect_error"] = f"{type(exc).__name__}: {exc}"
        if started and not stopped:
            stopped = await _stop_on_new_link(dev, adapter, meas, out)
        if started:
            out["recording_at_end"] = None if stopped is None else not stopped
            if not stopped:
                state = "did not say whether it records" if stopped is None else "still reports a recording"
                left = f"after {STOP_LINKS} new links the device {state} — stop it by hand before the night"
                out["error"] = f"{out['error']}; {left}" if out.get("error") else left
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Can the Verity be forced to record to flash? (Phase 1)")
    ap.add_argument("--address", required=True)
    ap.add_argument("--adapter", default=None)
    ap.add_argument(
        "--meas",
        default="acc",
        choices=sorted(_MEAS_BY_NAME),
        help="ACC by default: recording a type removes its LIVE stream (brief §2)",
    )
    ap.add_argument("--force-record", action="store_true", help="actually start a recording (writes!)")
    ap.add_argument("--seconds", type=float, default=20.0, help="how long to hold it before stopping")
    a = ap.parse_args(argv)
    res = asyncio.run(run(a.address, a.adapter, _MEAS_BY_NAME[a.meas], a.force_record, a.seconds))
    print(json.dumps(res, indent=2))
    return 0 if not res.get("error") else 1


if __name__ == "__main__":
    raise SystemExit(main())
