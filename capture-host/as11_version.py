# tepna-capture — as11_version.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE AS11's SOFTWARE VERSION, read over BLE and kept beside the session journal (WU6 of
# CPAP-AS11-BLE-WIRE-NOW-2026-09-07).
#
# WHY. Each decoder here reads a record layout that the protocol notes give PER FIRMWARE. The box never
# recorded which firmware a night ran, so a layout change after an update would read as a data change.
#
# WHAT IS KEPT, AND WHAT IS NOT. `GetVersion` answers with one profile per module. Each profile holds
# software identifiers, a hardware identifier (which carries the SERIAL NUMBER) and a product UUID. Only
# the software identifiers are read, by name, from an allowlist. The rest of the reply is dropped here
# and is never logged.
#
# WHEN. The detector opens a short link for every poll, so "once per link" would be one read a minute.
# One read per `REREAD_S` and one per daemon start bound the age of the answer by half a day.
#
# THE FILE NAME starts with `SESSIONDETECT.` on purpose: `dex-ingest.js` already reads that prefix as a
# sidecar, so no app takes this file for a recording.

from __future__ import annotations

import asyncio
import datetime as _dt
import logging
import re

import as11_pull
import torn_tail

log = logging.getLogger("tepna.as11_version")

FILENAME = "SESSIONDETECT.version.csv"

#: column → the path to it in the `GetVersion` result.
FIELDS = {
    "app": ("FlowGenerator", "ApplicationIdentifier"),
    "boot": ("FlowGenerator", "BootloaderIdentifier"),
    "config": ("FlowGenerator", "ConfigurationIdentifier"),
    "data_model": ("FlowGenerator", "DataModelVersionIdentifier"),
    "bluetooth": ("BluetoothModule", "ApplicationIdentifier"),
}
HEADER = ";".join(("host_wall", "host_epoch_s", "state", *FIELDS))

READ = "read"  # the state of a row whose reply named the flow generator's application
NO_APP = "no-application-id"  # the device answered, and the reply did not name it

REREAD_S = 12 * 3600.0
RETRY_S = 3600.0

# An identifier as the device writes one: `SW04600.17.8.6.0`, `v2.17.1`. The hardware identifier holds
# parentheses, so it cannot pass even if a later firmware puts it under one of the names above.
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")


def software_ids(result) -> dict[str, str | None]:
    """The allowlisted software identifiers of one `GetVersion` result. PURE. An absent or odd one is None."""
    out: dict[str, str | None] = {}
    for column, (module, name) in FIELDS.items():
        node = result
        for key in (module, "IdentificationProfiles", "Software", name):
            node = node.get(key) if isinstance(node, dict) else None
        out[column] = node if isinstance(node, str) and _ID.fullmatch(node) else None
    return out


class VersionLog:
    """Reads the version when one is due, and appends one row per attempt.

    Append and unbuffered, for the reason `as11_clock.ClockSidecar` gives: a restart costs no row."""

    def __init__(self, path: str, *, get_version=as11_pull.get_version):
        self.path = path
        self._get = get_version
        self._next_s: float | None = None
        fresh = not torn_tail.cut_torn_tail(path)  # a torn last row must not fuse with the next one
        self._fh = open(path, "ab", buffering=0)
        if fresh:
            self._fh.write((HEADER + "\n").encode())

    def due(self, host_s: float) -> bool:
        return self._next_s is None or host_s >= self._next_s

    async def read(self, write, recv_frame, seal, unseal, host_s: float) -> None:
        """One attempt over an established link, recorded whatever its outcome.

        Every failure becomes a row, because none may cost the poll its decision. The one exception is a
        failure while a cancel is pending: it goes up, where the loop's own handler stops the task."""
        self._next_s = host_s + RETRY_S
        ids: dict[str, str | None] = dict.fromkeys(FIELDS)
        try:
            ids = software_ids(await self._get(write, recv_frame, seal, unseal))
            state = READ if ids["app"] else NO_APP
        except Exception as exc:
            task = asyncio.current_task()
            if task is not None and task.cancelling():
                raise
            # The CLASS only. The message can quote the device's reply.
            state = type(exc).__name__
            log.info("the AS11 gave no version: %s", state)
        if state == READ:
            self._next_s = host_s + REREAD_S
        wall = _dt.datetime.fromtimestamp(host_s).isoformat(timespec="seconds")
        row = ";".join((wall, str(host_s), state, *(ids[c] or "" for c in FIELDS))) + "\n"
        try:
            self._fh.write(row.encode())
        except OSError as exc:  # a full disk costs this row, and not the decision
            log.warning("the AS11 version row was not written: %s", exc)


def _reads(text) -> list[tuple[_dt.datetime, str, str]]:
    """`(time, app, host_wall)` for each row that holds a version, in file order. PURE."""
    columns = HEADER.split(";")
    out = []
    for line in str(text or "").splitlines():
        row = dict(zip(columns, line.split(";")))
        if row.get("state") != READ or not row.get("app"):
            continue
        try:
            at = _dt.datetime.fromisoformat(row["host_wall"])
        except ValueError:
            continue  # a row torn by an unclean stop: it has no time, so it belongs to no night
        out.append((at, row["app"], row["host_wall"]))
    return out


def for_night(text, night: str) -> dict | None:
    """The version that governs `night` (`YYYY-MM-DD`, the evening), or None when no read came before
    its noon end. PURE.

    A read falls due each 12 h, so a new version is an INTERVAL and not a moment: the device changed
    between the last read of the old version and the first read of the new one. `changes` lists each
    interval that touches the night, noon to noon. A change can thus show on two nights, because either
    one can hold it. One night alone would show the other as a night with one known version."""
    try:
        noon = _dt.datetime.strptime(night, "%Y-%m-%d") + _dt.timedelta(hours=12)
    except ValueError:
        return None
    end = noon + _dt.timedelta(days=1)
    reads = _reads(text)
    before = [r for r in reads if r[0] < end]
    if not before:
        return None
    changes = [
        {"from": old[1], "to": new[1], "last_old_read": old[2], "first_new_read": new[2]}
        for old, new in zip(reads, reads[1:])
        if old[1] != new[1] and old[0] < end and new[0] >= noon
    ]
    return {"app": before[-1][1], "read_at": before[-1][2], "changes": changes}


def report_line(found: dict | None) -> str:
    """The night report's line. An absent read says `unknown`."""
    if found is None:
        return "cpap firmware: unknown"
    change = "".join(
        " · CHANGED from %s to %s between %s and %s" % (c["from"], c["to"], c["last_old_read"], c["first_new_read"])
        for c in found["changes"]
    )
    return "cpap firmware: %s (read %s)%s" % (found["app"], found["read_at"], change)
