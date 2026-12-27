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

import argparse
import contextlib
import datetime as _dt
import io
import json
import math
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


def load_status(path: str) -> dict:
    """The daemon's status of any age. Raises ValueError when it cannot be read or has another shape."""
    try:
        with open(path, encoding="utf-8") as f:
            status = json.load(f)
    except (OSError, ValueError) as e:
        raise ValueError(f"cannot read the status file {path}: {type(e).__name__}") from e
    why = wrong_shape(status)
    if why:
        raise ValueError(f"cannot use the status file {path}: {why}")
    return status


def wrong_shape(status) -> str | None:
    """Why this is not a status of the daemon, or None. An absent table or field is allowed."""
    if not isinstance(status, dict):
        return "it holds no object"
    for table, texts in (("adapter_hci", ("hci",)), ("devices", ("address", "adapter_effective"))):
        rows = status.get(table)
        if rows is None:
            continue
        if not isinstance(rows, dict) or not all(isinstance(r, dict) for r in rows.values()):
            return f"`{table}` is not a table of objects"
        if not all(isinstance(r.get(k), str | None) for r in rows.values() for k in texts):
            return f"a field of `{table}` is not a text"
    plans = [d.get("retry") for d in (status.get("devices") or {}).values()]
    if not all(p is None or isinstance(p, dict) and (not p or {"next_at_ms", "why"} <= p.keys()) for p in plans):
        return "a planned retry has no time or no reason"
    return None


def read_status(path: str, now_s: float) -> dict:
    """The daemon's status. Raises ValueError with a plain reason when it cannot be used."""
    status = load_status(path)
    age = now_s - os.stat(path).st_mtime
    why = wrong_age(age, up_s())
    if why:
        raise ValueError(why)
    return status


def wrong_age(age: float, up: float) -> str | None:
    """Why a status file of this age proves nothing on a box that started `up` seconds ago, or None."""
    if age < -FUTURE_SLACK_S:
        return "the status file has a time in the future, so its age is not known"
    if age > STATUS_MAX_AGE_S:
        return f"the status file is {age / 60:.0f} min old, so its radio numbers can be wrong"
    if age > up:
        return "the box started after the last write of the status file, so its radio numbers can be wrong"
    return None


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


def pick_each(all_sensors: list[Sensor], wants: list[str]) -> list[Sensor]:
    """One sensor for each word. Raises ValueError when two words fit one sensor: it would count two times."""
    chosen = [pick(all_sensors, w) for w in wants]
    twice = sorted({s.label for s in chosen if chosen.count(s) > 1})
    if twice:
        raise ValueError(f"two names fit one sensor: {', '.join(twice)}")
    return chosen


def refusal(now: _dt.datetime, max_min: float, ask=None) -> str | None:
    """Why a radio probe must not start, or None. The daemon must be PROVABLY off, so None there refuses.
    `ask` stands in for the look at the daemon in the self-test."""
    ends = now + _dt.timedelta(minutes=max_min)
    if now.hour < DAY_START_H or ends > now.replace(hour=DAY_END_H, minute=0, second=0, microsecond=0):
        return f"run this between {DAY_START_H}:00 and {DAY_END_H}:00, and end before {DAY_END_H}:00"
    if (ask or link_guard.daemon_holds_link)() is not False:
        return f"the capture daemon is not provably stopped. Stop it first:  {link_guard.STOP_CMD}"
    return None


def stop_reason(clock_s: float, deadline_s: float, ask=None) -> str | None:
    """Why a running probe must end now, or None. The daemon can come back by its own timer."""
    if clock_s >= deadline_s:
        return "the time limit of the probe is reached"
    if (ask or link_guard.daemon_holds_link)() is not False:
        return "the capture daemon came back"
    return None


# ── what each owner probe does the same way: flags, output files, exit codes, self-test ────────────

EXIT = {"PASS": 0, "FAIL": 1}  # each other status is a run that could not look or could not finish: 2


def exit_code(status: str) -> int:
    return EXIT.get(status, 2)


def parser(description: str) -> argparse.ArgumentParser:
    """No short form of a flag: `--max` for `--max-min` is refused, as each other unknown flag is."""
    return argparse.ArgumentParser(
        description=description,
        allow_abbrev=False,
        epilog="--selftest as the only argument runs the rules on made-up input. "
        "Exit codes: 0 pass, 1 fail, 2 refused or could not look.",
    )


def amount(text: str) -> float:
    """A flag value: a finite number that is not negative."""
    v = float(text)
    if not (math.isfinite(v) and v >= 0):
        raise ValueError
    return v


def count(text: str) -> int:
    """A flag value: a whole number from 1."""
    v = int(text)
    if v < 1:
        raise ValueError
    return v


def taken(path: str, replace: bool, access=os.access) -> str | None:
    """Why this output file cannot be written, or None. Asked before the radio, so no result is lost.
    `access` stands in for the look at the permissions in the self-test."""
    folder = os.path.dirname(os.path.abspath(path))
    if not os.path.isdir(folder):
        return f"the folder of {path} does not exist"
    if os.path.exists(path):
        if not os.path.isfile(path):
            return f"{path} is not a file"
        if not replace:
            return f"{path} exists. Give another name, or --replace"
        if not access(path, os.W_OK):
            return f"{path} has no write permission"
    if not access(folder, os.W_OK | os.X_OK):
        return f"the folder of {path} has no write permission"
    return None


def refuses(parse, argv: list[str]) -> bool:
    """Does the command line refuse these arguments with exit 2?"""
    with contextlib.redirect_stderr(io.StringIO()):
        try:
            parse(argv)
        except SystemExit as e:
            return e.code == 2
    return False


def raises(call, word: str = "") -> bool:
    """Does the call refuse its input with a ValueError whose text holds `word`?"""
    try:
        call()
    except ValueError as e:
        return word in str(e)
    return False


def shared_legs() -> list[tuple[str, bool]]:
    """The rules of this module, on made-up input. No clock, no radio and no file of the box."""
    two = [Sensor("Polar H10", "02:00:00:00:00:01", "hci0"), Sensor("Polar Sense", "02:00:00:00:00:02", None)]
    day = _dt.datetime(2026, 1, 1)
    noon = day.replace(hour=12)
    here = os.path.abspath(__file__)
    table = {"r1": {"hci": "hci0", "up": True}, "r2": {"hci": "hci1", "up": False}}
    parts = {"A": {"address": "x", "adapter_effective": "r1"}, "B": {"address": "y", "adapter_effective": "r2"}}
    found = sensors({"adapter_hci": table, "devices": {**parts, "C": {}}})

    def daemon(state: bool | None) -> tuple[bool, bool]:
        """Do the start and the running probe refuse this answer about the daemon?"""
        return refusal(noon, 1, lambda: state) is not None, stop_reason(1, 2, lambda: state) is not None

    def may(*yes: str):
        """Permissions that allow a write to these paths only."""
        return lambda path, _mode: path in yes

    def shape(devices) -> bool:
        return wrong_shape({"adapter_hci": table, "devices": devices}) is None

    folder = os.path.dirname(here)
    new = os.path.join(folder, "no-such-file")
    return [
        ("a daemon that is off is no refusal", daemon(False) == (False, False)),
        ("a daemon that runs is refused", daemon(True) == (True, True)),
        ("a daemon state that is not known is refused", daemon(None) == (True, True)),
        ("the time limit ends a run", stop_reason(2, 2, lambda: False) is not None),
        ("a fresh status file is read", wrong_age(60, 9000) is None),
        ("an old status file is refused", wrong_age(STATUS_MAX_AGE_S + 1, 9000) is not None),
        ("a status file from the future is refused", wrong_age(-60, 9000) is not None),
        ("a status file from before the start of the box is refused", wrong_age(60, 59) is not None),
        ("a status that is no object is refused", wrong_shape(None) is not None and wrong_shape([]) is not None),
        ("an empty status has the right shape", wrong_shape({}) is None and shape(parts)),
        ("a device that is no object is refused", not shape({"A": None})),
        ("a device table that is a list is refused", not shape([1])),
        ("an address that is no text is refused", not shape({"A": {"address": 1}})),
        ("a retry with no time is refused", not shape({"A": {"retry": {"why": "x"}}})),
        ("a radio that is down is null", [s.hci for s in found] == ["hci0", None]),
        ("a start before 10:00 is refused", "between" in (refusal(day.replace(hour=9, minute=59), 1) or "")),
        ("an end after 18:00 is refused", "between" in (refusal(day.replace(hour=17, minute=50), 20) or "")),
        ("one fit is picked", pick(two, "sense") is two[1]),
        ("two fits are refused", raises(lambda: pick(two, "Polar"), "fits 2")),
        ("no fit is refused", raises(lambda: pick(two, "Muse"), "fits 0")),
        ("two names for one sensor are refused", raises(lambda: pick_each(two, ["H10", "10"]), "one sensor")),
        ("two names for two sensors are taken", pick_each(two, ["H10", "Sense"]) == two),
        ("a label holds no serial number", label("Polar H10 0123ABCD") == "Polar H10"),
        ("an existing output is refused", taken(here, False) is not None),
        ("--replace takes an existing output", taken(here, True, may(here, folder)) is None),
        ("an output folder that is absent is refused", taken(os.path.join(here, "x", "y"), True) is not None),
        ("a folder as the output is refused", "not a file" in (taken(folder, True) or "")),
        ("an output with no write permission is refused", taken(here, True, may(folder)) is not None),
        ("a new output in a folder that can be written is taken", taken(new, False, may(folder)) is None),
        ("a folder with no write permission is refused", taken(new, False, may()) is not None),
        ("a limit that is no number is refused", raises(lambda: amount("nan"))),
        ("a negative limit is refused", raises(lambda: amount("-1"))),
        ("a count of zero is refused", raises(lambda: count("0"))),
        ("only a pass exits 0", [exit_code(x) for x in ("PASS", "FAIL", "SHORTFALL", "NOT_RUN")] == [0, 1, 2, 2]),
    ]


def selftest(legs: list[tuple[str, bool]]) -> int:
    """Print the count of the legs and the name of each red one. No leg at all is a failure."""
    red = [name for name, ok in legs if not ok]
    for name in red:
        print(f"RED: {name}")
    print(f"selftest: {len(legs)} legs, {len(red)} red")
    return 1 if red or not legs else 0
