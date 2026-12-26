#!/usr/bin/env python3
# tepna-capture — probe_pmd_opcodes.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE COMPLETE PMD INSTRUCTION SET — INCLUDING THE UNDOCUMENTED OPCODES — MAPPED WITHOUT EXECUTING THEM.
#
# Every other probe in this directory sends commands it understands. This one deliberately sends
# opcodes nobody here understands, which needs a method that cannot do damage while it does it.
#
# ── THE METHOD: ENUMERATE BY ERROR CODE, NOT BY EXECUTION ───────────────────────────────────────────
#
# Every documented PMD op takes parameters — a measurement type at minimum. So send the opcode ALONE,
# one byte, no payload. A device that implements the op rejects it on LENGTH before it acts; a device
# that does not implement it rejects the OPCODE. The two answers are different status codes, and that
# difference is the whole map:
#
#     0x01 invalid_op        -> the opcode DOES NOT EXIST on this firmware
#     0x04 invalid_length    -> the opcode EXISTS and wants arguments        <- the interesting one
#     0x05 invalid_parameter -> exists, parsed the (absent) payload, refused
#     0x00 ok                -> exists AND took a bare call — i.e. it DID something
#
# The last row is the risk and it is stated rather than hidden: an op that needs no parameters will
# EXECUTE. If some undocumented op is a factory reset or a flash erase, a bare probe fires it. That
# cannot be designed away from outside the firmware, so this tool is opt-in (`--i-accept-the-risk`),
# never sweeps by default, and is built to notice the damage if it happens.
#
# ── WHAT IT DOES INSTEAD OF TRUSTING ITSELF ─────────────────────────────────────────────────────────
#
# * FULL STATE SNAPSHOT before the sweep and after EACH opcode — measurement status, SDK-mode status,
#   trigger status, and the PPG/ACC settings menus. Only a clean `invalid_op` skips it: a silent opcode or
#   one that answers an error can still act. Any difference is reported as a SIDE EFFECT against the opcode
#   that caused it, which is the only way an undocumented write announces itself.
# * A REPLY IS A FRAME THAT NAMES ITS REQUEST. The device does not number its replies, so a late one can
#   arrive while the next opcode waits. Every frame that answers something else is kept in `foreign_frames`.
# * ABORT ON CHANGE. The sweep stops at the first unexplained state change, or at the first state read with
#   no answer, rather than continuing to poke a device that has just done something unknown. Finding out
#   WHICH opcode did it matters more than finishing the table.
# * KNOWN-DANGEROUS OPS ARE NAMED AND SKIPPED BY DEFAULT. 0x08/0x09 persist across power cycles (an
#   armed trigger records on every boot); they are already understood, so there is nothing to learn by
#   firing them and a real cost if a bare call happens to mean "enable".
# * A RECORDING THAT RAN BEFORE THE SWEEP IS NOT TOUCHED. If the opening status shows an active measurement,
#   or gives no success reply, the tool sends no unknown opcode and no stop, and it exits 2. Stop the
#   recording first with the normal tool; there is no override.
# * NOTHING THE SWEEP STARTED IS LEFT RUNNING — it ends by reading status, stopping only what started during
#   the sweep, and reading status again.
# * THE REPORT IS WRITTEN AFTER EACH OPCODE, so a lost link or a killed run keeps the map so far.
#
# EXIT: 0 a whole sweep with no change · 1 a change, a state nobody read, or a sweep that stopped · 2 the
# tool could not look (no consent, a bad range, a refused scan, or a refusal at the opening snapshot).
#
#   python probe_pmd_opcodes.py --address … --i-accept-the-risk --json opcodes.json
#   python probe_pmd_opcodes.py --address … --dry-run          # print the plan, send nothing

from __future__ import annotations

from typing import Any

import argparse
import asyncio
import datetime as _dt
import json

from bleak import BleakClient, BleakScanner

import polar_pmd as pmd
from link_guard import require_free_link

# Opcodes this project has established, so a hit is recognised rather than rediscovered.
KNOWN = {
    0x01: "GET_MEASUREMENT_SETTINGS",
    0x02: "REQUEST_MEASUREMENT_START",
    0x03: "STOP_MEASUREMENT",
    0x04: "GET_SDK_MODE_MEASUREMENT_SETTINGS",
    0x05: "GET_MEASUREMENT_STATUS",
    0x06: "GET_SDK_MODE_STATUS",
    0x07: "GET_OFFLINE_RECORDING_TRIGGER_STATUS",
    0x08: "SET_OFFLINE_RECORDING_TRIGGER_MODE",
    0x09: "SET_OFFLINE_RECORDING_TRIGGER_SETTINGS",
}
# Persist across power cycles. Already understood; nothing to learn, real cost if a bare call arms one.
SKIP_BY_DEFAULT = {0x08, 0x09}


# Read at CALL time (not bound as defaults), so a test can shorten them — a default captures the value
# at definition and a patched constant never reaches it.
SEND_SPACING_S, REPLY_TIMEOUT_S = 0.25, 5.0


def _answers(cmd: bytes, frame: bytes) -> bool:
    """Is `frame` the reply to `cmd`? `[0xF0, op, meas, …]`: the marker, then the opcode asked for, then the
    measurement type when the command named one (two settings reads differ in nothing else)."""
    return frame[:2] == bytes([pmd.CTRL_RESPONSE_MARKER, cmd[0]]) and (len(cmd) == 1 or frame[2:3] == cmd[1:2])


class Control:
    def __init__(self, client):
        self.client, self.q = client, asyncio.Queue()
        # Every frame that did not answer the command in hand, in order of arrival.
        self.foreign: list[dict[str, Any]] = []

    async def start(self):
        await self.client.start_notify(pmd.PMD_CONTROL, lambda _s, d: self.q.put_nowait(bytes(d)))

    def _keep(self, cmd: bytes, frame: bytes, before_send: bool) -> None:
        self.foreign.append(
            {
                "during": cmd.hex(),
                "before_send": before_send,
                "op": f"{frame[1]:#04x}" if pmd.is_control_response(frame) else None,
                "frame": frame.hex(),
            }
        )

    async def send(self, cmd: bytes, timeout: float | None = None):
        """Send `cmd` and wait for ITS reply, or None.

        Taking the first frame that came made a late reply to a silent opcode the answer of the NEXT one, so
        the map showed a wrong opcode as existing. Any other frame is kept, and the wait goes on for the rest
        of the timeout."""
        timeout = REPLY_TIMEOUT_S if timeout is None else timeout
        await asyncio.sleep(SEND_SPACING_S)
        while not self.q.empty():
            self._keep(cmd, self.q.get_nowait(), True)
        await self.client.write_gatt_char(pmd.PMD_CONTROL, cmd, response=True)
        loop = asyncio.get_running_loop()
        deadline, remain = loop.time() + timeout, timeout
        while True:
            try:
                frame = await asyncio.wait_for(self.q.get(), remain)
            except asyncio.TimeoutError:
                return None
            if _answers(cmd, frame):
                return frame
            self._keep(cmd, frame, False)
            remain = deadline - loop.time()


def status_of(reply) -> tuple[int, str]:
    """A control-point ACK is [0xF0, op, meas|0xff, status, …]."""
    if reply is None:
        return pmd.NO_ACK, "no_response"
    if len(reply) <= 3 or reply[0] != 0xF0:
        # A frame of any other shape carries no status byte; its last byte is not one (CLAUDE.md §∅).
        return pmd.NO_ACK, "malformed_reply"
    code = reply[3]
    return code, pmd.CTRL_STATUS.get(code, f"unknown_{code:#04x}")


async def snapshot(cp) -> dict:
    """Everything readable that an undocumented write might disturb."""
    snap = {}
    for name, cmd in (
        ("measurement_status", bytes([0x05])),
        ("sdk_mode", bytes([0x06])),
        ("trigger_status", bytes([0x07])),
        ("ppg_settings", bytes([0x01, pmd.PPG])),
        ("acc_settings", bytes([0x01, pmd.ACC])),
    ):
        r = await cp.send(cmd)
        snap[name] = r.hex() if r else None
    return snap


def diff(a: dict, b: dict) -> dict:
    """Keys whose state moved — and keys whose state was NOT READ on either side.

    ∅ ABSENCE-SURVEY dc5cad86b260: `snapshot` records a timed-out read as None, and `None != None` is
    False, so two unread reads compared as "unchanged" and `net_state_change` published "none" over keys
    nobody read. An unread key is reported (`unread: True`), which also trips the sweep's abort gate: a
    sweep that cannot read the state cannot claim an undocumented write left it alone."""
    return {
        k: {"before": a.get(k), "after": b.get(k), **({"unread": True} if a.get(k) is None or b.get(k) is None else {})}
        for k in a
        if a.get(k) is None or b.get(k) is None or a.get(k) != b.get(k)
    }


def _active(reply: bytes | None) -> dict[int, int] | None:
    """`{measurement type: state}` of each ACTIVE measurement, or None when the reply is not a success.

    Not `pmd.parse_status_response`: it gives `{}` for an error reply, which reads as "nothing runs", and it
    drops a type that this project has no name for, which would hide a recording of that type."""
    if reply is None or status_of(reply)[0] != 0x00:
        return None
    return {b & 0x3F: b >> 6 for b in reply[5:] if b >> 6}


def _meas_name(meas: int) -> str:
    return pmd.MEAS_NAME.get(meas, f"{meas:#04x}")


def _refusal(base: dict) -> str | None:
    """Why the sweep must not start, read off the opening snapshot; None when it may."""
    raw = base["measurement_status"]
    status = bytes.fromhex(raw) if raw else None
    active = _active(status)
    if active is None:
        return (
            f"the opening status read gave no success reply ({status_of(status)[1]}), so it is unknown if a "
            "measurement runs — no opcode was swept and nothing was stopped"
        )
    if active:
        names = ", ".join(f"{_meas_name(m)} ({pmd.ACTIVE_NAME[s]})" for m, s in active.items())
        return f"a measurement already runs: {names} — stop it with the normal tool first; nothing was stopped"
    unread = [k for k, v in base.items() if v is None]
    if unread:
        return f"no answer to the opening read of {', '.join(unread)}, so no effect could be seen — nothing was swept"
    return None


async def _stop_started(cp, out: dict) -> None:
    """Stop what runs now, and read the status again. The sweep refuses to start while a measurement runs,
    so whatever runs here started during the sweep. Only the second status read says what stopped: the reply to a
    stop is recorded, never believed."""
    out["stopped"] = out["left_running"] = None
    reply = await cp.send(pmd.status_cmd())
    active = _active(reply)
    if active:
        out["stop_replies"] = {}
        for m in active:
            try:
                out["stop_replies"][_meas_name(m)] = status_of(await cp.send(pmd.stop_cmd(m)))[1]
            except Exception as exc:  # noqa: BLE001 — one refused stop must not cost the next one
                out["stop_replies"][_meas_name(m)] = f"{type(exc).__name__}: {exc}"
        reply = await cp.send(pmd.status_cmd())
    now = _active(reply)
    if active is None or now is None:
        # ∅ ABSENCE-SURVEY 31a3180e5235: "nothing is running" from a read nobody answered, on the step that
        # promises the sweep leaves nothing running. Unknown, and said so; nothing is stopped blind.
        out["left_running_reason"] = (
            f"the final status read gave no success reply ({status_of(reply)[1]}) — whether anything is still "
            "running is unknown"
        )
        return
    out["stopped"] = [_meas_name(m) for m in active if m not in now]
    out["left_running"] = [_meas_name(m) for m in now]


async def _close(cp, base: dict, out: dict) -> None:
    """The closing snapshot, then the stops. Each has its own guard: a link lost in the first must not cost
    the stops, and neither may cost the map."""
    out["state_after"] = out["net_state_change"] = None
    try:
        out["state_after"] = await snapshot(cp)
        out["net_state_change"] = diff(base, out["state_after"]) or "none"
    except Exception as exc:  # noqa: BLE001 — a lost link is a finding
        out["closing_snapshot_error"] = f"{type(exc).__name__}: {exc}"
    try:
        await _stop_started(cp, out)
    except Exception as exc:  # noqa: BLE001
        out["left_running_reason"] = (
            f"{type(exc).__name__}: {exc} — the link failed in the final step, so whether anything is still "
            "running is unknown"
        )


def _flush(path, out) -> None:
    """Write the report NOW. A report that exists only on a clean exit is lost with the link or the run."""
    if path:
        with open(path, "w") as fh:
            fh.write(json.dumps(out, indent=2, default=str) + "\n")


async def run(address, adapter, lo, hi, include_dangerous, dry_run, json_path=None) -> dict:
    plan = [op for op in range(lo, hi + 1) if include_dangerous or op not in SKIP_BY_DEFAULT]
    out: dict[str, Any] = {
        "address": address,
        "range": f"{lo:#04x}-{hi:#04x}",
        "probed_at": _dt.datetime.now().isoformat(),
        "method": "bare single-byte opcode; existence inferred from the STATUS code, not from effect",
        "skipped": {
            f"{op:#04x}": KNOWN.get(op, "?") + " — persists across power cycles"
            for op in sorted(SKIP_BY_DEFAULT)
            if not include_dangerous
        },
        "planned": [f"{op:#04x}" for op in plan],
    }
    if dry_run:
        out["dry_run"] = "nothing was sent"
        return out

    _flush(json_path, out)  # a path that cannot be written fails here, before anything is sent
    dev, scan_errors = None, []
    for _ in range(3):
        try:
            dev = await BleakScanner.find_device_by_address(address, timeout=12.0)
        except Exception as exc:  # noqa: BLE001 — the adapter refused, which says nothing about the device
            scan_errors.append(f"{type(exc).__name__}: {exc}")
            continue
        if dev:
            break
    if scan_errors:
        out["scan_errors"] = scan_errors
    if dev is None:
        out["error"] = (
            "adapter refused to scan — see scan_errors"
            if scan_errors
            else "device not found — is it advertising, and is the daemon stopped?"
        )
        return out

    # THE REPORT HOLDS THE LIVE DICTS, and the whole session is inside a guard: a lost link is recorded as a
    # finding and never erases the findings before it.
    results: dict[str, Any] = {}
    out["opcodes"] = results
    try:
        async with BleakClient(dev, bluez={"adapter": adapter} if adapter else {}) as c:
            cp = Control(c)
            out["foreign_frames"] = cp.foreign
            await cp.start()
            base = await snapshot(cp)
            out["state_before"] = base
            refused = _refusal(base)
            if refused:
                out["refused"] = refused
                return out
            for op in plan:
                key = f"{op:#04x}"
                entry: dict[str, Any] = {"known_as": KNOWN.get(op)}
                results[key] = entry
                stop = None
                mark = len(cp.foreign)
                try:
                    code, entry["status"] = status_of(await cp.send(bytes([op])))
                    # A silent opcode and a frame with no status byte say neither "exists" nor "absent".
                    seen = code != pmd.NO_ACK
                    entry["exists"] = code != 0x01 if seen else None
                    entry["executed_bare"] = code == 0x00 if seen else None
                    # A frame drained before the send answers an earlier command, so it is not of this opcode.
                    foreign = [f for f in cp.foreign[mark:] if not f["before_send"]]
                    if foreign:
                        entry["foreign_frames"] = foreign
                    _flush(json_path, out)
                    if code != 0x01 or foreign:
                        d = diff(base, await snapshot(cp))
                        if d:
                            entry["side_effect"] = d
                            stop = (
                                f"a state read after {key} had no answer, so its effect is unknown — "
                                "stopping rather than poking further"
                                if all("unread" in v for v in d.values())
                                else f"state changed after {key} — stopping rather than poking further"
                            )
                except Exception as exc:  # noqa: BLE001 — an ATT refusal is a result
                    # ADD the error, never replace the record: a reply read before the raise is a fact.
                    if "status" in entry:
                        entry["error"] = f"{type(exc).__name__}: {exc}"
                        stop = f"the check after {key} failed, so its effect is unknown — stopping"
                    else:
                        entry["gatt_refused"] = f"{type(exc).__name__}: {exc}"
                        stop = "link refused — cannot distinguish device state from link state"
                if stop is not None:
                    out["aborted_at"], out["abort_reason"] = key, stop
                    break
            await _close(cp, base, out)
    except Exception as exc:  # noqa: BLE001
        out["link_lost"] = f"{type(exc).__name__}: {exc}"
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Map the PMD instruction set, undocumented ops included")
    ap.add_argument("--address", required=True)
    ap.add_argument("--adapter")  # argparse gives None to an absent option
    ap.add_argument("--from", dest="lo", type=lambda x: int(x, 0), default=0x00)
    ap.add_argument("--to", dest="hi", type=lambda x: int(x, 0), default=0x3F)
    ap.add_argument(
        "--include-dangerous", action="store_true", help="also send 0x08/0x09 — they PERSIST across power cycles"
    )
    ap.add_argument("--dry-run", action="store_true", help="print the plan, send nothing")
    ap.add_argument(
        "--i-accept-the-risk",
        action="store_true",
        help="required to send anything: an undocumented op needing NO parameters will "
        "EXECUTE on a bare probe, and this cannot be prevented from outside the firmware",
    )
    ap.add_argument("--json", dest="json_path")
    a = ap.parse_args(argv)
    if not (a.dry_run or a.i_accept_the_risk):
        print(
            "refusing: pass --dry-run to see the plan, or --i-accept-the-risk to send it.\n"
            "A bare probe of an undocumented parameterless opcode EXECUTES it."
        )
        return 2
    if not 0x00 <= a.lo <= a.hi <= 0xFF:
        print(f"refusing: an opcode is one byte, and --from must not be above --to (got {a.lo:#04x} to {a.hi:#04x})")
        return 2
    if not a.dry_run:
        require_free_link()
    res = asyncio.run(run(a.address, a.adapter, a.lo, a.hi, a.include_dangerous, a.dry_run, a.json_path))
    print(json.dumps(res, indent=2, default=str))
    _flush(a.json_path, res)
    if res.get("refused") or (res.get("error") and res.get("scan_errors")):
        return 2  # the tool could not look: no opcode was swept, so this is neither a pass nor a finding
    # A sweep that promises to leave nothing running, and could not read whether anything is, did not
    # keep its promise: exit 1, as for an effect nobody saw (Tern #24406). The opcode map stays in the report.
    moved = res.get("net_state_change", "none") != "none"  # a change, a key nobody read, or no closing snapshot
    still = res.get("left_running", []) != []  # still running, or nobody could read it
    return 1 if res.get("error") or res.get("aborted_at") or res.get("link_lost") or moved or still else 0


if __name__ == "__main__":
    raise SystemExit(main())
