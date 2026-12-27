# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""probe_bluez_calls — P2, P4 and P5: one passive record of what the daemon asks of BlueZ.

CAPTURE-DEVICE-CONTRACT-2026-12-24 §6. The brief wrote that each of these three needs a code change and a
deploy. They do not. Each scan and each connect of the daemon is a call on the system bus, with a start, an
end and an error name, and `status.json` holds the planned time of each retry. This probe records both, so
the daemon runs its shipped code and nobody restarts it.

    P2  how long after its planned retry does a sensor get its connect?
    P4  what did the presence scan say before each offline operation, and how did the connect end?
    P5  do the `InProgress` errors come when a scan runs on the same radio?

THE OWNER RUNS THIS. The bus monitor needs root, and nothing else does. Print the commands, read them, and
then paste them:

    cd /opt/tepna/capture-host
    .venv/bin/python probe_bluez_calls.py commands --hours 72 --dir ~/bluez-calls

WHAT IT STORES: the time, the method name, the radio, the sensor label and the error name. The bus also
carries the replies to signal reads. They pass through the memory of the probe and are dropped: a reply is
kept only when it answers a call of the list below, and then only its time and its error name. No address
is stored. Another device of BlueZ is stored as `other`. The journal lines hold addresses, so the report reads
them through a pipe and prints only their labels.

IT CANNOT SEE THE LOCK. P2 is the delay from the planned retry to the connect call. That holds the wait for
the lock, and also each other pause of the runner. So it is an upper limit. The report gives the part of the
delay in which a connect of ANOTHER sensor was open, because that part is the lock.
The O2Ring is not in P2: it scans first, and a scan does not say which sensor it is for.

EXIT CODES: 0 for a record or a report with data in it. 2 for a refusal, and when the bus, the journal or the
record gave nothing to read. There is no 1: these three are measurements and have no pass limit.
`--selftest` as the only argument runs the rules on made-up input, with no bus; there, 1 is a red leg.
"""

from __future__ import annotations

import collections
import json
import math
import os
import re
import selectors
import shlex
import statistics
import sys
import time

import probe_box as box

ADAPTER, DEVICE = "org.bluez.Adapter1", "org.bluez.Device1"
MONITOR = "org.bluez.AdvertisementMonitorManager1"
CALLS = {
    (ADAPTER, "StartDiscovery"),
    (ADAPTER, "StopDiscovery"),
    (DEVICE, "Connect"),
    (DEVICE, "Disconnect"),
    (MONITOR, "RegisterMonitor"),
    (MONITOR, "UnregisterMonitor"),
}
MATCHES = [
    *(f"type='method_call',interface='{i}'" for i in (ADAPTER, DEVICE, MONITOR)),
    "type='method_return',sender='org.bluez'",
    "type='error',sender='org.bluez'",
]
IN_PROGRESS = "org.bluez.Error.InProgress"
READ_BYTES = 65536  # at most this much of the monitor in one read
STATUS_EVERY_S = 4.0  # shorter than the shortest retry pause of a runner, 5 s
PRESENCE_S = 6.0  # `capture._CLOCK_SYNC_PRESENCE_S` and `_AUTOPULL_PRESENCE_S`
OP_LOOKBACK_MS = 20_000  # a presence scan ends at most this long before the line of its operation
SHIFTS_MS = (-600_000, -300_000, 300_000, 600_000)
OP_START, OP_END = "offline-recording op", "offline op finished"
UNIT_START = "Started tepna-capture"
_PATH = re.compile(r"/org/bluez/(hci\d+)(?:/dev_((?:[0-9A-F]{2}_){5}[0-9A-F]{2}))?")


# ── record ────────────────────────────────────────────────────────────────────────────────────────


class Fold:
    """Bus messages in, rows out. Holds only the ids of the calls that still wait for a reply."""

    def __init__(self, names: dict[str, str]):
        self.names = names
        self.open: set[str] = set()

    def feed(self, line: str) -> dict | None:
        try:
            m = json.loads(line)
            t = m["timestamp-realtime"] // 1000
        except (ValueError, KeyError, TypeError):
            return {"k": "unread"}
        if m.get("type") == "method_call":
            at = _PATH.match(m.get("path") or "")
            if (m.get("interface"), m.get("member")) not in CALLS or not at:
                return None
            key = f"{m['sender']}#{m['cookie']}"
            self.open.add(key)
            mac = at[2] and at[2].replace("_", ":")
            who = self.names.get(mac, "other") if mac else None
            return {"k": "call", "t": t, "id": key, "by": m["sender"], "m": m["member"], "hci": at[1], "who": who}
        key = f"{m.get('destination')}#{m.get('reply_cookie')}"
        if key not in self.open:
            return None  # a reply to something else, a signal read included: dropped here
        self.open.discard(key)
        return {"k": "end", "t": t, "id": key, "err": m.get("error_name")}


def retry_rows(status: dict, last: dict[str, int], now_ms: int) -> list[dict]:
    """One row for each planned retry that is new since the last look. `last` is updated."""
    out = []
    for name, d in (status.get("devices") or {}).items():
        r, who = d.get("retry"), box.label(name)
        if r and last.get(who) != r["next_at_ms"]:
            last[who] = r["next_at_ms"]
            out.append({"k": "retry", "t": now_ms, "who": who, "why": r["why"], "next": r["next_at_ms"]})
    return out


def record(fd: int, status_path: str, out) -> int:
    """Read the bus monitor from `fd` until it ends, and look at the status file each few seconds.
    Returns the count of the bus messages that it could read."""
    heard = 0
    fold = Fold({})
    last: dict = {}
    sel = selectors.DefaultSelector()
    sel.register(fd, selectors.EVENT_READ)
    tail, due = b"", 0.0

    def put(row: dict) -> None:
        out.write(json.dumps(row) + "\n")
        out.flush()

    put({"k": "begin", "t": int(time.time() * 1000)})
    while True:
        now = time.monotonic()
        if now >= due:
            due = now + STATUS_EVERY_S
            try:
                status = box.load_status(status_path)
            except ValueError:
                put({"k": "no-status", "t": int(time.time() * 1000)})
            else:
                fold.names = {s.address: s.label for s in box.sensors(status)}
                for row in retry_rows(status, last, int(time.time() * 1000)):
                    put(row)
        if not sel.select(max(0.0, due - time.monotonic())):
            continue
        chunk = os.read(fd, READ_BYTES)
        if not chunk:
            break
        *lines, tail = (tail + chunk).split(b"\n")
        for line in lines:
            seen = fold.feed(line.decode("utf-8", "replace"))
            heard += seen != {"k": "unread"}
            if seen:
                put(seen)
    sel.close()
    put({"k": "stop", "t": int(time.time() * 1000)})
    return heard


def commands(hours: float, out_dir: str, user: str, here: str, python: str) -> str:
    """The commands for the owner. Only `busctl` runs as root; the probe runs as the user of the box."""
    q = shlex.quote
    rows = f"{out_dir}/calls.jsonl"
    match = " ".join(q(f"--match={m}") for m in MATCHES)
    probe = f"{q(python)} {q(here + '/probe_bluez_calls.py')}"
    secs = int(hours * 3600)
    # `timeout` ends the monitor, so the probe reads the end of its input and writes its last row.
    monitor = f"timeout {secs} busctl --system --json=short {match} monitor"
    pipe = f"{monitor} | runuser -u {q(user)} -- {probe} record --out {q(rows)}"
    keep = f"{OP_START}|{OP_END}|{UNIT_START}"
    return "\n".join(
        [
            "# 1 · start. It ends by itself; it does not touch the daemon.",
            f"mkdir -p {q(out_dir)}",
            f"sudo systemd-run --unit=tepna-bluez-calls --collect --nice=19 -p MemoryMax=200M"
            f" -p RuntimeMaxSec={secs + 60} /bin/sh -c {q(pipe)}",
            "",
            "# 2 · look at it, or end it early",
            f"systemctl status tepna-bluez-calls; wc -l {q(rows)}",
            "sudo systemctl stop tepna-bluez-calls",
            "",
            "# 3 · after the end: the report",
            f"journalctl -u tepna-capture -o short-unix --no-pager --since '-{int(hours) + 24} hours'"
            f" | grep -E {q(keep)} | {probe} report --rows {q(rows)}",
        ]
    )


# ── report ────────────────────────────────────────────────────────────────────────────────────────


def spans(rows: list[dict]) -> tuple[list[dict], list[dict], list[str]]:
    """`(scans, connects, refused stops)`. A scan and a connect have `t` and `end`. `end` None: the record does
    not hold the end. Only a stop that BlueZ accepted ends a scan. After a refused stop, or a stop with no
    reply, the scan can still run, so it stays open for the next accepted stop."""
    ends = {r["id"]: r for r in rows if r["k"] == "end"}
    scans, connects, running = [], [], {}
    refused: list[str] = []
    for r in rows:
        if r["k"] != "call":
            continue
        e = ends.get(r["id"])
        s = {**r, "err": e and e["err"], "end": e and e["t"]}
        if r["m"] == "Connect":
            connects.append(s)
        elif r["m"] in ("StartDiscovery", "RegisterMonitor"):
            s["passive"] = r["m"] == "RegisterMonitor"
            if not s["err"]:
                s["end"] = None
                running[(r["by"], r["hci"], s["passive"])] = s
            scans.append(s)
        elif r["m"] in ("StopDiscovery", "UnregisterMonitor"):
            key = (r["by"], r["hci"], r["m"] == "UnregisterMonitor")
            if e and e["err"] is None:
                if key in running:
                    running.pop(key)["end"] = r["t"]
                continue
            if e:
                refused.append(outcome(s))
            if key in running:
                running[key].setdefault("stop_failed", r["t"])
    return scans, connects, refused


def outcome(c: dict) -> str:
    if c["end"] is None:
        return "no end in the record"
    return "worked" if c["err"] is None else c["err"].removeprefix("org.bluez.Error.")


def scan_at(scans: list[dict], hci: str, t: int) -> bool:
    """Was an active scan running on this radio at `t`?"""
    return any(s["hci"] == hci and s["t"] <= t < s["end"] for s in scans)


def not_known(scans: list[dict]) -> list[dict]:
    """The time in which a scan with no end can still run: up to the next scan start on the same radio."""
    return [
        {**s, "end": min((n["t"] for n in scans if n["hci"] == s["hci"] and n["t"] > s["t"]), default=math.inf)}
        for s in scans
        if s["end"] is None
    ]


def p5(scans: list[dict], connects: list[dict], stops_refused: list[str]) -> dict:
    """The end of each connect, by whether a scan ran when it began. The shifted counts are the chance level.
    A scan with no end in the record gives "scan not known", because an unknown state is not "no scan"."""
    active = [s for s in scans if not s["passive"] and not s["err"]]
    known, unknown = [s for s in active if s["end"] is not None], not_known(active)

    def state(c: dict, shift: int = 0) -> str:
        t = c["t"] + shift
        if scan_at(known, c["hci"], t):
            return "scan running"
        return "scan not known" if scan_at(unknown, c["hci"], t) else "no scan"

    table: dict = {k: collections.Counter() for k in ("scan running", "scan not known", "no scan")}
    for c in connects:
        table[state(c)][outcome(c)] += 1
    bad = [c for c in connects if c["err"] == IN_PROGRESS]
    shifted = [collections.Counter(state(c, d) for c in bad) for d in SHIFTS_MS]
    return {
        "connects": {k: dict(v) for k, v in table.items()},
        "in_progress": len(bad),
        "in_progress_with_scan": sum(state(c) == "scan running" for c in bad),
        "in_progress_scan_not_known": sum(state(c) == "scan not known" for c in bad),
        "in_progress_with_scan_shifted": [n["scan running"] for n in shifted],
        "in_progress_scan_not_known_shifted": [n["scan not known"] for n in shifted],
        "scan_starts_refused": dict(collections.Counter(outcome(s) for s in scans if s["err"])),
        "scan_stops_refused": dict(collections.Counter(stops_refused)),
        "scans_without_an_end": sum(s["end"] is None for s in scans),
    }


def covered(lo: int, hi: int, parts: list[tuple[int, int]]) -> int:
    """How much of `lo..hi` the parts cover, with an overlap counted once."""
    total, at = 0, lo
    for a, b in sorted(parts):
        a, b = max(a, at), min(b, hi)
        total, at = total + max(0, b - a), max(at, b)
    return total


def p2(rows: list[dict], connects: list[dict], restarts: list[int]) -> dict:
    """For each sensor: the delay from a planned retry to its next connect call."""
    plans: dict[str, list[int]] = {}
    for r in rows:
        if r["k"] == "retry" and "ring" not in r["who"].lower():
            plans.setdefault(r["who"], []).append(r["next"])
    out = {}
    for who, nexts in plans.items():
        left_out: collections.Counter = collections.Counter()
        delays, lock = [], []
        for i, due in enumerate(nexts):
            until = nexts[i + 1] if i + 1 < len(nexts) else float("inf")
            t = next((c["t"] for c in connects if c["who"] == who and due - 500 <= c["t"] < until), None)
            if t is None:
                left_out["no connect before the next plan"] += 1
            elif any(due - 500 <= x <= t for x in restarts):
                left_out["the daemon started in between"] += 1
            else:
                delays.append(max(0, t - due) / 1000)
                others = [(c["t"], c["end"]) for c in connects if c["who"] != who and c["end"] is not None]
                lock.append(covered(due, t, others) / 1000)
        out[who] = {
            "planned": len(nexts),
            "counted": len(delays),
            "left_out": dict(left_out),
            "delay_median_s": round(statistics.median(delays), 1) if delays else None,
            "delay_slowest_s": round(max(delays), 1) if delays else None,
            "delay_sum_s": round(sum(delays), 1) if delays else None,
            "of_that_another_connect_open_s": round(sum(lock), 1) if delays else None,
        }
    return out


def journal(lines: list[str], names: dict[str, str]) -> tuple[list[dict], list[int]]:
    """`(offline operations, daemon starts)` from `journalctl -o short-unix` lines."""
    running: dict = {}
    ops, restarts = [], []
    for line in lines:
        m = re.match(r"(\d+)\.(\d{3})", line)
        if not m:
            continue
        t = int(m[1] + m[2])
        mac = re.search(r"Polar ((?:[0-9A-F]{2}:){5}[0-9A-F]{2}): ", line)
        if UNIT_START in line:
            restarts.append(t)
            running.clear()  # an operation that a restart cut has no end
        elif mac and OP_START in line:
            running[mac[1]] = {"who": names.get(mac[1], "other"), "t": t, "end": None}
            ops.append(running[mac[1]])
        elif mac and OP_END in line and mac[1] in running:
            running.pop(mac[1])["end"] = t
    return ops, restarts


def presence(scans: list[dict], op: dict) -> str:
    """What the presence scan before this operation said. A clear "not there" starts no operation at all,
    so an operation that started had a yes, no answer, or no question. A scan that had no end when the
    operation started counts from its start, if the record never ends it or a stop of it failed before."""

    def at(s: dict) -> int:
        open_then = s["end"] is None or s.get("stop_failed", math.inf) <= op["t"] < s["end"]
        return s["t"] if open_then else s["end"]

    before = [s for s in scans if not s["passive"] and op["t"] - OP_LOOKBACK_MS <= at(s) <= op["t"]]
    if not before:
        return "not asked"
    s = max(before, key=at)
    if at(s) != s["end"]:
        return "no answer: the scan has no end in the record"
    if s["err"]:
        return "no answer: " + outcome(s)
    return "yes" if (s["end"] - s["t"]) / 1000 < PRESENCE_S else "no answer: scan ran past its limit"


def p4(scans: list[dict], connects: list[dict], ops: list[dict], begin: int, stop: int) -> dict:
    out: dict = {}
    for op in ops:
        if op["end"] is None or not begin <= op["t"] <= op["end"] <= stop:
            continue
        ends = [outcome(c) for c in connects if c["who"] == op["who"] and op["t"] <= c["t"] <= op["end"]]
        key = f"presence {presence(scans, op)}; connect {ends[-1] if ends else 'never called'}"
        out.setdefault(op["who"], {}).setdefault(key, []).append((op["end"] - op["t"]) / 1000)
    return {
        who: {k: {"operations": len(v), "median_s": round(statistics.median(v), 1)} for k, v in t.items()}
        for who, t in out.items()
    }


def report(rows: list[dict], log: list[str], names: dict[str, str]) -> dict:
    times = [r["t"] for r in rows if "t" in r]
    if not times:
        raise ValueError("the record is empty")
    if not log:
        raise ValueError("the journal on stdin is empty, so the daemon starts and the operations are not known")
    begin, stop = min(times), max(times)
    scans, connects, stops_refused = spans(rows)
    if not scans and not connects:
        raise ValueError("the record holds no scan and no connect, so there is nothing to report")
    ops, restarts = journal(log, names)
    return {
        "hours": round((stop - begin) / 3_600_000, 1),
        "ended_cleanly": rows[-1]["k"] == "stop",
        "unread_messages": sum(r["k"] == "unread" for r in rows),
        "status_not_read": sum(r["k"] == "no-status" for r in rows),
        "daemon_starts": sum(begin <= t <= stop for t in restarts),
        "scans": len(scans),
        "connects": len(connects),
        "P2_delay_after_planned_retry": p2(rows, connects, restarts),
        "P4_offline_operations": p4(scans, connects, ops, begin, stop),
        "P5_scan_against_connect": p5(scans, connects, stops_refused),
    }


def hours(text: str) -> float:
    """A flag value: at least one second. `timeout 0` in the printed command would be no time limit at all."""
    v = box.amount(text)
    if int(v * 3600) < 1:
        raise ValueError
    return v


def arguments(argv: list[str]):
    ap = box.parser("P2, P4, P5: a passive record of the BlueZ calls")
    sub = ap.add_subparsers(dest="verb", required=True)
    c = sub.add_parser("commands", allow_abbrev=False, help="print the commands for the owner; run nothing")
    c.add_argument("--hours", type=hours, default=72.0)
    c.add_argument("--dir", required=True)
    c.add_argument("--user", default="vigil")
    r = sub.add_parser("record", allow_abbrev=False, help="read `busctl monitor` from stdin")
    r.add_argument("--out", required=True)
    r.add_argument("--status", default=box.STATUS_PATH)
    p = sub.add_parser("report", allow_abbrev=False)
    p.add_argument("--rows", required=True)
    p.add_argument("--status", default=box.STATUS_PATH)
    return ap.parse_args(argv)


def legs() -> list[tuple[str, bool]]:
    mac = "02:00:00:00:00:01"
    path = "/org/bluez/hci0/dev_" + mac.replace(":", "_")

    def call(member: str, iface: str = DEVICE, cookie: int = 1) -> str:
        m = {"type": "method_call", "timestamp-realtime": 5_000_000, "path": path, "interface": iface}
        return json.dumps({**m, "member": member, "sender": ":1.2", "cookie": cookie})

    def answer(cookie: int) -> str:
        m = {"type": "error", "timestamp-realtime": 6_000_000, "destination": ":1.2", "error_name": IN_PROGRESS}
        return json.dumps({**m, "reply_cookie": cookie, "payload": "signal"})

    fold = Fold({mac: "H10"})
    kept, dropped = fold.feed(call("Connect")), fold.feed(call("ReadValue", "org.bluez.GattCharacteristic1", 2))
    end, other_end = fold.feed(answer(1)), fold.feed(answer(2))
    stranger = Fold({}).feed(call("Connect")) or {}
    scan = {"hci": "hci0", "t": 1000, "end": 4000, "passive": False, "err": None}
    clash = {"who": "H10", "hci": "hci0", "t": 2000, "end": 2100, "err": IN_PROGRESS}

    def with_scan(s: dict) -> tuple[int, int]:
        got = p5([s], [clash], [])
        return got["in_progress_with_scan"], got["in_progress_scan_not_known"]

    plan = [{"k": "retry", "who": "H10", "next": 1000}]
    own = {"who": "H10", "t": 0, "end": 3000}  # a connect of the sensor itself, before its plan
    held = [{"who": "Muse", "t": 0, "end": 2000}, own, {"who": "H10", "t": 4000, "end": 5000}]
    delay = p2(plan, held, [])["H10"]
    op = {"who": "H10", "t": 5000, "end": 9000}
    status = {"devices": {"H10": {"retry": {"next_at_ms": 7, "why": "x"}}}}
    last: dict[str, int] = {}
    said = f"x[1]: Polar {mac}: "
    cut = [f"1.000 {said}{OP_START}", f"2.000 {UNIT_START}", f"3.000 {said}{OP_END}"]
    return [
        ("a connect is kept with its label", (kept or {}).get("who") == "H10"),
        ("no address is stored", mac not in json.dumps(kept)),
        ("a device that is not ours is `other`", stranger.get("who") == "other"),
        ("a signal read is dropped", dropped is None and other_end is None),
        ("a reply keeps its error name only", end == {"k": "end", "t": 6000, "id": ":1.2#1", "err": IN_PROGRESS}),
        ("a line that is no message is counted", fold.feed("x") == {"k": "unread"}),
        ("a new plan gives one row", len(retry_rows(status, last, 1)) == 1),
        ("the same plan gives no second row", retry_rows(status, last, 2) == []),
        ("P2: the delay is from the plan to the connect", delay["delay_median_s"] == 3.0),
        ("P2: the part that another connect held", delay["of_that_another_connect_open_s"] == 1.0),
        ("P2: no connect gives null", p2(plan, [], [])["H10"]["delay_median_s"] is None),
        ("P2: a daemon start leaves the plan out", p2(plan, held, [2000])["H10"]["counted"] == 0),
        ("P2: an overlap counts once", covered(0, 10, [(0, 6), (4, 8)]) == 8),
        ("P4: a scan that ended early is a yes", presence([scan], op) == "yes"),
        ("P4: a refused scan is no answer", presence([{**scan, "err": IN_PROGRESS}], op).startswith("no answer")),
        ("P4: no scan before is not asked", presence([], op) == "not asked"),
        ("P4: a scan past its limit is no answer", presence([{**scan, "t": -3000}], op).startswith("no answer")),
        ("P4: a scan with no end is no answer", presence([{**scan, "end": None}], op).startswith("no answer")),
        ("P4: an operation that the record cuts is left out", p4([], [], [op], 0, 8999) == {}),
        ("P4: an operation from before the record is left out", p4([], [], [op], 5001, 9000) == {}),
        ("P4: an operation inside the record counts", p4([], [], [op], 0, 9000) != {}),
        ("P4: a daemon start ends no operation", journal(cut, {})[0][0]["end"] is None),
        ("P5: a scan on the same radio counts", with_scan(scan) == (1, 0)),
        ("P5: a scan on the other radio does not", with_scan({**scan, "hci": "hci1"}) == (0, 0)),
        ("P5: a scan with no end is not known", with_scan({**scan, "end": None}) == (0, 1)),
        ("an empty record is refused", box.raises(lambda: report([], ["x"], {}), "record is empty")),
        ("an empty journal is refused", box.raises(lambda: report([{"k": "begin", "t": 1}], [], {}), "journal")),
        (
            "a record with no call is refused",
            box.raises(lambda: report([{"k": "begin", "t": 1}], ["x"], {}), "no scan"),
        ),
        ("an unknown flag is refused", box.refuses(arguments, ["report", "--rows", "a", "--stat", "b"])),
        ("record: an unknown flag is refused", box.refuses(arguments, ["record", "--out", "a", "--stat", "b"])),
        ("commands: an unknown flag is refused", box.refuses(arguments, ["commands", "--dir", "a", "--hour", "1"])),
        ("a time of zero is refused", box.raises(lambda: hours("0"))),
        ("a time below one second is refused", box.raises(lambda: hours("0.0002"))),
        ("a time of one hour is taken", hours("1") == 1.0),
        ("no verb is refused", box.refuses(arguments, [])),
    ]


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv == ["--selftest"]:
        return box.selftest(box.shared_legs() + legs())
    a = arguments(argv)
    try:
        return act(a)
    except (OSError, ValueError, KeyError) as e:
        print(f"refused: {type(e).__name__}: {e}", file=sys.stderr)
        return 2


def act(a) -> int:
    if a.verb == "commands":
        here = os.path.dirname(os.path.abspath(__file__))
        print(commands(a.hours, os.path.abspath(os.path.expanduser(a.dir)), a.user, here, sys.executable))
        return 0
    if a.verb == "record":
        with open(a.out, "x", encoding="utf-8") as out:  # "x": never write over a record
            heard = record(sys.stdin.fileno(), a.status, out)
        print(f"input: the bus monitor on stdin, {heard} messages", file=sys.stderr)
        return 0 if heard else 2
    with open(a.rows, encoding="utf-8") as f:
        lines = f.readlines()
    # A killed recorder can leave one torn line at the end.
    rows = [json.loads(x) for x in lines if x.endswith("}\n")]
    log = sys.stdin.buffer.read().decode("utf-8", "replace").splitlines()  # a pipe: the lines hold addresses
    names = {s.address: s.label for s in box.sensors(box.load_status(a.status))}
    torn = len(lines) - len(rows)
    print(f"input: {a.rows}, {len(rows)} rows, {torn} torn; journal, {len(log)} lines", file=sys.stderr)
    print(json.dumps(report(rows, log, names), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
