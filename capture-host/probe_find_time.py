# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""probe_find_time — P1: how fast does a WORN sensor answer a scan?

CAPTURE-DEVICE-CONTRACT-2026-12-24 §6. The FIND step of unit U1 scans for 6 s before each connect. If a
worn sensor can need longer than that, the step makes a present sensor look absent. So this probe asks each
sensor 20 times and reports the SLOWEST answer, not the mean. It scans only: no connect, no write, no bond.

THE OWNER RUNS THIS, between 10:00 and 17:30, with the sensors worn:

    sudo -n /usr/local/lib/tepna/tepna-restart.sh stop 25
    cd /opt/tepna/capture-host
    .venv/bin/python probe_find_time.py --sensor H10 --sensor Sense --sensor Muse --max-min 20 --out ~/p1.json
    sudo -n /usr/local/lib/tepna/tepna-restart.sh restart

Give the stop between minute 01 and 03 of a half hour. The watchdog runs at minutes 00 and 30, and it starts
a stopped daemon again. The daemon comes back by itself after 25 minutes. With `--max-min 20` the probe ends
after 20 minutes at the latest, and it ends at once when the daemon is back.

Name only the sensors that you wear. `Sense` is the Verity: its name on a box can be `Polar Sense`.

READING IT. A sensor that never answers was not worn, was linked to a phone, or was out of range. The probe
cannot tell which, so it leaves that sensor out of the count. One missed scan of a sensor that did answer
another time is a FAIL.

EXIT CODES: 0 PASS, 1 FAIL, 2 for a refusal and for a run that could not look or did not finish.
`--selftest` as the only argument runs the rules on made-up input, with no radio.
"""

from __future__ import annotations

import asyncio
import json
import statistics
import sys
import time

import probe_box as box
import verdict as VD

try:
    from bleak import BleakScanner
except ImportError:  # no radio stack: the pure half still imports
    BleakScanner = None  # type: ignore[assignment,misc]

FIND_WINDOW_S = 6.0  # the scan time of the FIND step, `capture._FIND_SCAN_S` of unit U1
SCAN_LIMIT_S = 30.0  # past this a scan counts as "no answer", never as 30 s
START_BOUND_S = 15.0  # room for BlueZ to start and to stop one scan
PAUSE_S = 2.0
GIVE_UP_AFTER = 3  # scans with no answer from the start: this sensor is not on the air


async def first_answer(sensor: box.Sensor) -> float | None:
    """Seconds from a running scan to the first advert of this sensor. None: no advert in the limit."""
    seen = asyncio.Event()

    def on(device, _adv):
        if device.address.upper() == sensor.address:
            seen.set()

    async with BleakScanner(on, bluez={"adapter": sensor.hci or ""}):
        t0 = time.monotonic()
        try:
            await asyncio.wait_for(seen.wait(), SCAN_LIMIT_S)
        except asyncio.TimeoutError:
            return None
        return time.monotonic() - t0


def new_row(sensor: box.Sensor) -> dict:
    return {"sensor": sensor.label, "radio": sensor.hci, "answers_s": [], "no_answer": 0, "errors": []}


def absent(row: dict) -> bool:
    """Never answered, and asked often enough to stop."""
    return not row["answers_s"] and row["no_answer"] >= GIVE_UP_AFTER


async def run(sensors: list[box.Sensor], scans: int, deadline_s: float) -> tuple[list[dict], str | None]:
    """Ask each sensor in turn, `scans` times. Returns the rows and the reason of an early end."""
    rows = [new_row(s) for s in sensors]
    for _ in range(scans):
        for sensor, row in zip(sensors, rows):
            if absent(row):
                continue
            why = box.stop_reason(time.monotonic(), deadline_s)
            if why:
                return rows, why
            try:
                t = await asyncio.wait_for(first_answer(sensor), SCAN_LIMIT_S + START_BOUND_S)
            except Exception as e:  # noqa: BLE001 — a scan that BlueZ refused says nothing about the sensor
                row["errors"].append(type(e).__name__)
            else:
                if t is None:
                    row["no_answer"] += 1
                else:
                    row["answers_s"].append(round(t, 2))
            await asyncio.sleep(PAUSE_S)
    return rows, None


def verdict_object(rows: list[dict], scans: int, early: str | None, commit: str | None = None) -> dict:
    """PASS: each sensor gave all its scans, and each answer came inside the find window."""
    seen = [r for r in rows if r["answers_s"]]
    checked = sum(len(r["answers_s"]) + r["no_answer"] for r in seen)
    eligible = scans * len(rows)
    slow = sum(sum(t > FIND_WINDOW_S for t in r["answers_s"]) + r["no_answer"] for r in seen)
    reason = None
    if not checked:
        asked = "; ".join(f"{r['sensor']}: {r['no_answer']} silent, {len(r['errors'])} refused" for r in rows)
        status, reason = "NOT_RUN", f"{early or 'no sensor answered a scan'} ({asked})"
    elif slow:
        status, reason = "FAIL", f"{slow} of {checked} scans gave no answer in {FIND_WINDOW_S:g} s"
    elif checked < eligible:
        status, reason = "SHORTFALL", early or "some scans gave no measurement; see the rows"
    else:
        status = "PASS"
    return VD.make(
        gate="probe-find-time",
        status=status,
        population={"eligible": eligible, "checked": checked, "excluded": eligible - checked},
        criterion={"name": "scans_slower_than_find_window", "threshold": 0, "unit": "scans", "direction": "lte"},
        result=None
        if not checked  # a NOT_RUN carries no result; the reason holds the counts
        else {
            "scans_slower_than_find_window": slow,
            "find_window_s": FIND_WINDOW_S,
            "scan_limit_s": SCAN_LIMIT_S,
            "sensors": [
                {
                    **r,
                    "median_s": round(statistics.median(r["answers_s"]), 2) if r["answers_s"] else None,
                    "slowest_answer_s": max(r["answers_s"], default=None),
                }
                for r in rows
            ],
        },
        evidence=["capture-host/probe_find_time.py"],
        reason=reason,
        tool="capture-host/probe_find_time.py",
        commit=commit,
    )


def prose(obj: dict) -> str:
    out = []
    for r in (obj["result"] or {"sensors": []})["sensors"]:
        n = len(r["answers_s"])
        if not n:
            out.append(f"{r['sensor']} on {r['radio']}: no answer at all; {len(r['errors'])} scan errors")
            continue
        out.append(
            f"{r['sensor']} on {r['radio']}: {n} answers, slowest {r['slowest_answer_s']} s, median {r['median_s']} s;"
            f" {r['no_answer']} scans with no answer in {SCAN_LIMIT_S:g} s; {len(r['errors'])} scan errors"
        )
    out.append(f"{obj['status']}: {obj['reason'] or 'each answer came inside the find window'}")
    return "\n".join(out)


def verdict_sample() -> dict:
    """A made-up result of one sensor, for the adoption gate."""
    row = {"sensor": "sample", "radio": "hci0", "answers_s": [1.0, 2.0, 3.0], "no_answer": 0, "errors": []}
    return verdict_object([row], 3, None)


def arguments(argv: list[str]):
    ap = box.parser("P1: the time to the first answer of a worn sensor")
    ap.add_argument("--sensor", action="append", required=True, help="a part of the sensor name; repeat it")
    ap.add_argument("--scans", type=box.count, default=20)
    ap.add_argument("--max-min", type=box.amount, default=25.0)
    ap.add_argument("--status", default=box.STATUS_PATH)
    ap.add_argument("--out", required=True, help="the result file")
    ap.add_argument("--replace", action="store_true", help="write over an existing result file")
    return ap.parse_args(argv)


def unplaced(sensors: list[box.Sensor]) -> list[str]:
    """The sensors for which the status file names no radio."""
    return [s.label for s in sensors if s.hci is None]


def legs() -> list[tuple[str, bool]]:
    def row(answers: list[float], silent: int = 0, errors: int = 0) -> dict:
        return {"sensor": "s", "radio": "hci0", "answers_s": answers, "no_answer": silent, "errors": ["E"] * errors}

    def status(*rows: dict) -> str:
        return verdict_object(list(rows), 3, None)["status"]

    silent = verdict_object([row([1.0, 1.0, 1.0]), row([], 3)], 3, None)
    return [
        ("each answer in the window passes", status(row([1.0, 2.0, FIND_WINDOW_S])) == "PASS"),
        ("the window is the 6 s of the FIND step", status(row([1.0, 2.0, 6.01])) == "FAIL"),
        ("one slow answer fails", status(row([1.0, 2.0, FIND_WINDOW_S + 0.01])) == "FAIL"),
        ("one missed scan fails", status(row([1.0, 2.0], silent=1)) == "FAIL"),
        ("a refused scan is no pass", status(row([1.0, 2.0], errors=1)) == "SHORTFALL"),
        ("a sensor that never answers is no pass", silent["status"] == "SHORTFALL"),
        ("its slowest answer is null", silent["result"]["sensors"][1]["slowest_answer_s"] is None),
        ("no answer at all is NOT_RUN", status(row([], 3)) == "NOT_RUN"),
        ("three silent scans end the asking", absent(row([], 3)) and not absent(row([], 2))),
        ("one answer keeps the asking", not absent(row([1.0], 3))),
        (
            "a sensor with no radio is named",
            unplaced([box.Sensor("a", "x", None), box.Sensor("b", "y", "hci0")]) == ["a"],
        ),
        ("an unknown flag is refused", box.refuses(arguments, ["--sensor", "a", "--out", "b", "--scan", "2"])),
        ("no output name is refused", box.refuses(arguments, ["--sensor", "a"])),
        ("no sensor is refused", box.refuses(arguments, ["--out", "b"])),
    ]


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv == ["--selftest"]:
        return box.selftest(box.shared_legs() + legs())
    if argv == ["--verdict-sample"]:  # what the adoption gate reads: made-up numbers, no radio
        print(json.dumps(verdict_sample()))
        return 0
    a = arguments(argv)
    why = box.taken(a.out, a.replace) or box.refusal(box.local_now(), a.max_min)
    try:
        known = box.sensors(box.read_status(a.status, time.time()))
        chosen = [box.pick(known, w) for w in a.sensor]
    except ValueError as e:
        why = why or str(e)
        chosen = []
    lost = unplaced(chosen)
    if lost:
        why = why or f"the status file names no radio for: {', '.join(lost)}"
    if why:
        print(f"refused: {why}", file=sys.stderr)
        return 2
    print(f"input: {a.status}, {len(chosen)} of its {len(known)} sensors")
    rows, early = asyncio.run(run(chosen, a.scans, time.monotonic() + a.max_min * 60))
    obj = verdict_object(rows, a.scans, early)
    VD.write(a.out, obj)
    print(prose(obj))
    return box.exit_code(obj["status"])


if __name__ == "__main__":
    sys.exit(main())
