# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""probe_two_radios — P3: can two connects run at the same time, on two radios?

CAPTURE-DEVICE-CONTRACT-2026-12-24 §6. The daemon has ONE connect lock for all radios, so an absent sensor
makes each other sensor wait. A lock for each radio could remove that wait, but only if BlueZ can do two
connects at one time on this box. This probe asks that. Each round connects sensor A alone, sensor B alone,
and then both at one time. The order changes from round to round.

It connects and disconnects. It makes no bond, writes nothing to a sensor and reads no signal.

THE OWNER RUNS THIS, between 10:00 and 17:30, with both sensors worn and a spare radio free:

    sudo -n /usr/local/lib/tepna/tepna-restart.sh stop 25
    cd /opt/tepna/capture-host
    .venv/bin/python probe_two_radios.py --a H10 --a-radio hci1 --b Sense --b-radio hci2 --max-min 20 --out ~/p3.json
    sudo -n /usr/local/lib/tepna/tepna-restart.sh restart

Give the stop between minute 01 and 03 of a half hour. The watchdog runs at minutes 00 and 30, and it starts
a stopped daemon again. The daemon comes back by itself after 25 minutes, and the probe then ends.

READING IT. A round counts only when BOTH single connects worked, because only then does a failed pair say
something about the pair. PASS is at most 1 failed pair in 20 counted rounds. That still allows a true failure
rate of about 14 % with no failed pair, and of about 22 % with one. The output gives the limit. The probe
finds each sensor first, and then it times the connect. So it does not test a scan on one radio during a
connect on the other.
"""

from __future__ import annotations

import asyncio
import bisect
import json
import math
import statistics
import sys
import time

import probe_box as box
import verdict as VD

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # no radio stack: the pure half still imports
    BleakClient = BleakScanner = None  # type: ignore[assignment,misc]

FIND_LIMIT_S = 15.0
CONNECT_LIMIT_S = 30.0  # `capture._BLE_CONNECT_TIMEOUT_S`
DISCONNECT_LIMIT_S = 10.0
SETTLE_S = 2.0
ROUNDS_WANTED = 20
FAILED_PAIRS_ALLOWED = 1
CHANCE_LEFT = 0.05  # the 95 % limit of the failure rate, one side
RATE_STEPS = 100_000  # the search for that limit goes in steps of 0.001 %


async def find(sensor: box.Sensor):
    """The sensor as its radio sees it now, or None."""
    try:
        return await asyncio.wait_for(
            BleakScanner.find_device_by_address(
                sensor.address, timeout=FIND_LIMIT_S, bluez={"adapter": sensor.hci or ""}
            ),
            FIND_LIMIT_S * 2,
        )
    except Exception:  # noqa: BLE001 — a refused scan voids the round, as a sensor that is off does
        return None


async def connect_all(sensors: list[box.Sensor]) -> list[dict] | None:
    """Find each sensor, connect all of them at one time, then disconnect. None: one was not found."""
    devices = [await find(s) for s in sensors]
    if any(d is None for d in devices):
        return None
    clients = [BleakClient(d, bluez={"adapter": s.hci or ""}) for d, s in zip(devices, sensors)]

    async def one(client) -> dict:
        t0 = time.monotonic()
        try:
            await asyncio.wait_for(client.connect(), CONNECT_LIMIT_S)
        except Exception as e:  # noqa: BLE001 — the class of the error is the measurement
            return {"s": None, "error": type(e).__name__}
        return {"s": round(time.monotonic() - t0, 2), "error": None}

    async def drop(client) -> None:
        try:
            await asyncio.wait_for(client.disconnect(), DISCONNECT_LIMIT_S)
        except Exception:  # noqa: BLE001 — the next find shows a link that stayed up
            pass

    try:
        return list(await asyncio.gather(*(one(c) for c in clients)))
    finally:
        await asyncio.gather(*(drop(c) for c in clients))
        await asyncio.sleep(SETTLE_S)


def counted(r: dict) -> bool:
    """Both singles worked and the pair was tried."""
    singles = [r["a"], r["b"]]
    return r["pair"] is not None and all(x is not None and x[0]["error"] is None for x in singles)


def pair_failed(r: dict) -> bool:
    return any(x["error"] for x in r["pair"])


async def run(a: box.Sensor, b: box.Sensor, max_rounds: int, deadline_s: float) -> tuple[list[dict], str | None]:
    """Rounds until ROUNDS_WANTED of them count. Returns the rounds and the reason of an early end."""
    rounds: list[dict] = []
    plan = [("a", [a]), ("b", [b]), ("pair", [a, b])]
    for n in range(max_rounds):
        r: dict = {"a": None, "b": None, "pair": None}
        for key, who in plan if n % 2 == 0 else plan[::-1]:
            why = box.stop_reason(time.monotonic(), deadline_s)
            if why:
                return rounds, why
            r[key] = await connect_all(who)
        rounds.append(r)
        if sum(counted(x) for x in rounds) >= ROUNDS_WANTED:
            return rounds, None
    return rounds, f"{max_rounds} rounds did not give {ROUNDS_WANTED} that count"


def _median(values: list[float]) -> float | None:
    return round(statistics.median(values), 2) if values else None


def rate_limit_pct(failed: int, n: int) -> float:
    """The highest true failure rate that still gives `failed` or fewer in `n`, at 95 %, one side (exact)."""

    def minus_chance(step: int) -> float:  # rises with the rate, as the search needs
        p = step / RATE_STEPS
        return -sum(math.comb(n, k) * p**k * (1 - p) ** (n - k) for k in range(failed + 1))

    return round(100 * bisect.bisect_left(range(RATE_STEPS), -CHANCE_LEFT, key=minus_chance) / RATE_STEPS, 1)


def verdict_object(rounds: list[dict], early: str | None, commit: str | None = None) -> dict:
    good = [r for r in rounds if counted(r)]
    failed = sum(pair_failed(r) for r in good)
    reason = None
    if not good:
        status, reason = "NOT_RUN", f"{early}; {len(rounds)} rounds tried, none counts"
    elif failed > FAILED_PAIRS_ALLOWED:
        status, reason = "FAIL", f"{failed} of {len(good)} pairs failed where both single connects worked"
    elif len(good) < ROUNDS_WANTED:
        status, reason = "UNDERPOWERED", f"{len(good)} of {ROUNDS_WANTED} rounds count: {early}"
    else:
        status = "PASS"
    ok_pairs = [r["pair"] for r in good if not pair_failed(r)]
    return VD.make(
        gate="probe-two-radios",
        status=status,
        population={"eligible": len(rounds), "checked": len(good), "excluded": len(rounds) - len(good)},
        criterion={"name": "failed_pairs", "threshold": FAILED_PAIRS_ALLOWED, "unit": "rounds", "direction": "lte"},
        result=None
        if not good  # a NOT_RUN carries no result
        else {
            "failed_pairs": failed,
            "failure_rate_upper_95_pct": rate_limit_pct(failed, len(good)),
            "median_single_a_s": _median([r["a"][0]["s"] for r in good]),
            "median_single_b_s": _median([r["b"][0]["s"] for r in good]),
            "median_pair_a_s": _median([p[0]["s"] for p in ok_pairs]),
            "median_pair_b_s": _median([p[1]["s"] for p in ok_pairs]),
            "rounds": rounds,
        },
        evidence=["capture-host/probe_two_radios.py"],
        reason=reason,
        tool="capture-host/probe_two_radios.py",
        commit=commit,
    )


def prose(obj: dict) -> str:
    r, p = obj["result"], obj["population"]
    if r is None:
        return f"{obj['status']}: {obj['reason']}"
    return (
        f"rounds: {p['eligible']}, counted: {p['checked']}, failed pairs: {r['failed_pairs']}\n"
        f"the true failure rate can be up to {r['failure_rate_upper_95_pct']} % (95 % limit)\n"
        f"median connect, sensor A: {r['median_single_a_s']} s alone, {r['median_pair_a_s']} s in a pair\n"
        f"median connect, sensor B: {r['median_single_b_s']} s alone, {r['median_pair_b_s']} s in a pair\n"
        f"{obj['status']}: {obj['reason'] or 'two connects at one time worked'}"
    )


def verdict_sample() -> dict:
    """Made-up rounds that all worked, for the adoption gate."""
    ok = {"s": 1.0, "error": None}
    return verdict_object([{"a": [ok], "b": [ok], "pair": [ok, ok]}] * ROUNDS_WANTED, None)


def arguments(argv: list[str]):
    ap = box.parser("P3: two connects at one time on two radios")
    ap.add_argument("--a", required=True, help="a part of the name of sensor A")
    ap.add_argument("--a-radio", required=True, help="hciN for sensor A")
    ap.add_argument("--b", required=True, help="a part of the name of sensor B")
    ap.add_argument("--b-radio", required=True, help="hciN for sensor B")
    ap.add_argument("--max-rounds", type=box.count, default=30)
    ap.add_argument("--max-min", type=box.amount, default=25.0)
    ap.add_argument("--status", default=box.STATUS_PATH)
    ap.add_argument("--out", required=True, help="the result file")
    ap.add_argument("--replace", action="store_true", help="write over an existing result file")
    return ap.parse_args(argv)


def no_pair(same_sensor: bool, a_radio: str, b_radio: str, up: set[str]) -> str | None:
    """Why these are not two sensors on two radios that are up, or None."""
    if same_sensor or a_radio == b_radio:
        return "the probe needs two different sensors and two different radios"
    if not {a_radio, b_radio} <= up:
        return f"the radios that are up: {', '.join(sorted(up))}"
    return None


def legs() -> list[tuple[str, bool]]:
    ok, bad = {"s": 1.0, "error": None}, {"s": None, "error": "E"}
    good, broken = {"a": [ok], "b": [ok], "pair": [ok, ok]}, {"a": [ok], "b": [ok], "pair": [ok, bad]}

    def status(rounds: list[dict]) -> str:
        return verdict_object(rounds, None)["status"]

    n = ROUNDS_WANTED
    full = ["--a", "x", "--a-radio", "hci0", "--b", "y", "--b-radio", "hci1", "--out", "o"]
    return [
        ("all pairs that worked pass", status([good] * n) == "PASS"),
        ("one failed pair passes", status([good] * (n - 1) + [broken]) == "PASS"),
        ("two failed pairs fail", status([good] * (n - 2) + [broken] * 2) == "FAIL"),
        ("one round too few is no pass", status([good] * (n - 1)) == "UNDERPOWERED"),
        ("no round is NOT_RUN", status([]) == "NOT_RUN"),
        ("a failed single does not count", not counted({**good, "a": [bad]})),
        ("a sensor that was not found does not count", not counted({**good, "b": None})),
        ("no failure in 20 still allows 13.9 %", rate_limit_pct(0, 20) == 13.9),
        ("two sensors on two radios are a pair", no_pair(False, "hci0", "hci1", {"hci0", "hci1"}) is None),
        ("one sensor is no pair", no_pair(True, "hci0", "hci1", {"hci0", "hci1"}) is not None),
        ("one radio is no pair", no_pair(False, "hci0", "hci0", {"hci0"}) is not None),
        ("a radio that is down is no pair", no_pair(False, "hci0", "hci1", {"hci0"}) is not None),
        ("an unknown flag is refused", box.refuses(arguments, [*full, "--max-r", "2"])),
        ("no output name is refused", box.refuses(arguments, full[:-2])),
    ]


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv == ["--selftest"]:
        return box.selftest(box.shared_legs() + legs())
    if argv == ["--verdict-sample"]:  # what the adoption gate reads: made-up numbers, no radio
        print(json.dumps(verdict_sample()))
        return 0
    o = arguments(argv)
    why = box.taken(o.out, o.replace) or box.refusal(box.local_now(), o.max_min)
    try:
        status = box.read_status(o.status, time.time())
        known, up = box.sensors(status), set(box.radios(status).values())
        a, b = box.pick(known, o.a), box.pick(known, o.b)
        why = why or no_pair(a == b, o.a_radio, o.b_radio, up)
    except ValueError as e:
        why = why or str(e)
    if why:
        print(f"refused: {why}", file=sys.stderr)
        return 2
    print(f"input: {o.status}, 2 of its {len(known)} sensors")
    a, b = box.Sensor(a.label, a.address, o.a_radio), box.Sensor(b.label, b.address, o.b_radio)
    rounds, early = asyncio.run(run(a, b, o.max_rounds, time.monotonic() + o.max_min * 60))
    obj = verdict_object(rounds, early)
    VD.write(o.out, obj)
    print(prose(obj))
    return box.exit_code(obj["status"])


if __name__ == "__main__":
    sys.exit(main())
