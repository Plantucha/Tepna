# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""probe_box — the checks that the owner-run radio probes share (CAPTURE-DEVICE-CONTRACT-2026-12-24 §6).

`probe_find_time` (P1) and `probe_two_radios` (P3) use a radio while a sensor is worn. Both need the same
four answers first: which sensors the box has, which radio each one is on, whether the daemon is off the
radio, and whether it is the right time of day. `probe_bluez_calls` takes the sensor names from here.

The sensor list comes from the daemon's own `status.json`, which stays on disk while the daemon is stopped.
A probe prints a sensor by its label and never by its address.
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import re
import time
from dataclasses import dataclass

import link_guard

STATUS_PATH = "/srv/tepna/captures/status.json"
#: The hours in which a probe may hold a radio. A daemon stop between 18:00 and 10:00 splits a night.
DAY_START_H, DAY_END_H = 10, 18
#: A status file older than this proves nothing about its hciN numbers. `read_status` also refuses a file
#: that is older than the start of the box, because a start can give the radios other numbers.
STATUS_MAX_AGE_S = 2700.0
FUTURE_SLACK_S = 5.0  # the daemon can write the file between the read of the clock and the look at the file


@dataclass(frozen=True)
class Sensor:
    label: str
    address: str
    hci: str | None  # None: the status file names no radio for it


def local_now() -> _dt.datetime:
    """The wall clock of the box."""
    return _dt.datetime.now()


def up_s() -> float:
    """Seconds since the box started. A step of the wall clock does not move it."""
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def label(name: str) -> str:
    """The sensor name without the serial number at its end."""
    return re.sub(r"\s+[0-9A-F]{6,}$", "", name.strip())


def read_status(path: str, now_s: float) -> dict:
    """The daemon's status. Raises ValueError with a plain reason when it cannot be used."""
    try:
        age = now_s - os.stat(path).st_mtime
        with open(path, encoding="utf-8") as f:
            status = json.load(f)
    except (OSError, ValueError) as e:
        raise ValueError(f"cannot read the status file {path}: {type(e).__name__}") from e
    if age < -FUTURE_SLACK_S:
        raise ValueError("the status file has a time in the future, so its age is not known")
    if age > STATUS_MAX_AGE_S:
        raise ValueError(f"the status file is {age / 60:.0f} min old, so its radio numbers can be wrong")
    if age > up_s():
        raise ValueError("the box started after the last write of the status file, so its radio numbers can be wrong")
    return status


def radios(status: dict) -> dict[str, str]:
    """`{radio address: hciN}` for each radio that the status calls up."""
    table = status.get("adapter_hci") or {}
    return {mac: row["hci"] for mac, row in table.items() if row.get("hci") and row.get("up")}


def sensors(status: dict) -> list[Sensor]:
    """Each sensor that has an address, with the radio that the daemon used for it last."""
    by_mac = radios(status)
    return [
        Sensor(label(name), d["address"].upper(), by_mac.get(d.get("adapter_effective")))
        for name, d in (status.get("devices") or {}).items()
        if d.get("address")
    ]


def pick(all_sensors: list[Sensor], want: str) -> Sensor:
    """The one sensor whose label holds `want`, in any case. Raises ValueError on none or on two."""
    hit = [s for s in all_sensors if want.lower() in s.label.lower()]
    if len(hit) != 1:
        names = ", ".join(s.label for s in all_sensors)
        raise ValueError(f"{want!r} fits {len(hit)} sensors; the box has: {names}")
    return hit[0]


def refusal(now: _dt.datetime, max_min: float) -> str | None:
    """Why a radio probe must not start, or None. The daemon must be PROVABLY off, so None there refuses."""
    ends = now + _dt.timedelta(minutes=max_min)
    if now.hour < DAY_START_H or ends > now.replace(hour=DAY_END_H, minute=0, second=0, microsecond=0):
        return f"run this between {DAY_START_H}:00 and {DAY_END_H}:00, and end before {DAY_END_H}:00"
    if link_guard.daemon_holds_link() is not False:
        return f"the capture daemon is not provably stopped. Stop it first:  {link_guard.STOP_CMD}"
    return None


def stop_reason(clock_s: float, deadline_s: float) -> str | None:
    """Why a running probe must end now, or None. The daemon can come back by its own timer."""
    if clock_s >= deadline_s:
        return "the time limit of the probe is reached"
    if link_guard.daemon_holds_link() is not False:
        return "the capture daemon came back"
    return None
