# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""probe_legs — the self-test of each owner probe: its rules, on made-up input.

A probe runs these with `--selftest` as the only argument. Each function takes the module that it tests, so
this file imports no probe. It is a test and not a part of a measurement. It stays in `tools/` and not in
`tests/`, because the owner runs it on the box. No clock, no radio and no file of the box.
"""

from __future__ import annotations

import contextlib
import datetime as _dt
import io
import json
import os
import sys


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


def shared(box) -> list[tuple[str, bool]]:
    """The rules of `probe_box`, on made-up input. No clock, no radio and no file of the box."""
    two = [box.Sensor("Polar H10", "02:00:00:00:00:01", "hci0"), box.Sensor("Polar Sense", "02:00:00:00:00:02", None)]
    day = _dt.datetime(2026, 1, 1)
    noon = day.replace(hour=12)
    here = os.path.abspath(box.__file__)
    table = {"r1": {"hci": "hci0", "up": True}, "r2": {"hci": "hci1", "up": False}}
    parts = {"A": {"address": "x", "adapter_effective": "r1"}, "B": {"address": "y", "adapter_effective": "r2"}}
    found = box.sensors({"adapter_hci": table, "devices": {**parts, "C": {}}})

    def daemon(state: bool | None) -> tuple[bool, bool]:
        """Do the start and the running probe refuse this answer about the daemon?"""
        return box.refusal(noon, 1, lambda: state) is not None, box.stop_reason(1, 2, lambda: state) is not None

    def may(*yes: str):
        """Permissions that allow a write to these paths only."""
        return lambda path, _mode: path in yes

    def shape(devices) -> bool:
        return box.wrong_shape({"adapter_hci": table, "devices": devices}) is None

    folder = os.path.dirname(here)
    new = os.path.join(folder, "no-such-file")
    return [
        ("a daemon that is off is no refusal", daemon(False) == (False, False)),
        ("a daemon that runs is refused", daemon(True) == (True, True)),
        ("a daemon state that is not known is refused", daemon(None) == (True, True)),
        ("the time limit ends a run", box.stop_reason(2, 2, lambda: False) is not None),
        ("a fresh status file is read", box.wrong_age(60, 9000) is None),
        ("an old status file is refused", box.wrong_age(box.STATUS_MAX_AGE_S + 1, 9000) is not None),
        ("a status file from the future is refused", box.wrong_age(-60, 9000) is not None),
        ("a status file from before the start of the box is refused", box.wrong_age(60, 59) is not None),
        (
            "a status that is no object is refused",
            box.wrong_shape(None) is not None and box.wrong_shape([]) is not None,
        ),
        ("an empty status has the right shape", box.wrong_shape({}) is None and shape(parts)),
        ("a device that is no object is refused", not shape({"A": None})),
        ("a device table that is a list is refused", not shape([1])),
        ("an address that is no text is refused", not shape({"A": {"address": 1}})),
        ("a retry with no time is refused", not shape({"A": {"retry": {"why": "x"}}})),
        ("a radio that is down is null", [s.hci for s in found] == ["hci0", None]),
        ("a start before 10:00 is refused", "between" in (box.refusal(day.replace(hour=9, minute=59), 1) or "")),
        ("an end after 18:00 is refused", "between" in (box.refusal(day.replace(hour=17, minute=50), 20) or "")),
        ("one fit is picked", box.pick(two, "sense") is two[1]),
        ("two fits are refused", raises(lambda: box.pick(two, "Polar"), "fits 2")),
        ("no fit is refused", raises(lambda: box.pick(two, "Muse"), "fits 0")),
        ("two names for one sensor are refused", raises(lambda: box.pick_each(two, ["H10", "10"]), "one sensor")),
        ("two names for two sensors are taken", box.pick_each(two, ["H10", "Sense"]) == two),
        ("a label holds no serial number", box.label("Polar H10 0123ABCD") == "Polar H10"),
        ("an existing output is refused", box.taken(here, False) is not None),
        ("--replace takes an existing output", box.taken(here, True, may(here, folder)) is None),
        ("an output folder that is absent is refused", box.taken(os.path.join(here, "x", "y"), True) is not None),
        ("a folder as the output is refused", "not a file" in (box.taken(folder, True) or "")),
        ("an output with no write permission is refused", box.taken(here, True, may(folder)) is not None),
        ("a new output in a folder that can be written is taken", box.taken(new, False, may(folder)) is None),
        ("a folder with no write permission is refused", box.taken(new, False, may()) is not None),
        ("a limit that is no number is refused", raises(lambda: box.amount("nan"))),
        ("a negative limit is refused", raises(lambda: box.amount("-1"))),
        ("a count of zero is refused", raises(lambda: box.count("0"))),
        ("only a pass exits 0", [box.exit_code(x) for x in ("PASS", "FAIL", "SHORTFALL", "NOT_RUN")] == [0, 1, 2, 2]),
    ]


def selftest_verdict(p, *measured) -> dict:
    """The verdict object that the probe under test builds from made-up results. No leg publishes it."""
    return p.verdict_object(*measured)


def find_time(p) -> list[tuple[str, bool]]:
    """The rules of `probe_find_time`."""

    def row(answers: list[float], silent: int = 0, errors: int = 0) -> dict:
        return {"sensor": "s", "radio": "hci0", "answers_s": answers, "no_answer": silent, "errors": ["E"] * errors}

    def status(*rows: dict) -> str:
        return selftest_verdict(p, list(rows), 3, None)["status"]

    silent = selftest_verdict(p, [row([1.0, 1.0, 1.0]), row([], 3)], 3, None)
    return [
        ("each answer in the window passes", status(row([1.0, 2.0, p.FIND_WINDOW_S])) == "PASS"),
        ("the window is the 6 s of the FIND step", status(row([1.0, 2.0, 6.01])) == "FAIL"),
        ("one slow answer fails", status(row([1.0, 2.0, p.FIND_WINDOW_S + 0.01])) == "FAIL"),
        ("one missed scan fails", status(row([1.0, 2.0], silent=1)) == "FAIL"),
        ("a refused scan is no pass", status(row([1.0, 2.0], errors=1)) == "SHORTFALL"),
        ("a sensor that never answers is no pass", silent["status"] == "SHORTFALL"),
        ("its slowest answer is null", silent["result"]["sensors"][1]["slowest_answer_s"] is None),
        ("no answer at all is NOT_RUN", status(row([], 3)) == "NOT_RUN"),
        ("three silent scans end the asking", p.absent(row([], 3)) and not p.absent(row([], 2))),
        ("one answer keeps the asking", not p.absent(row([1.0], 3))),
        (
            "a sensor with no radio is named",
            p.unplaced([p.box.Sensor("a", "x", None), p.box.Sensor("b", "y", "hci0")]) == ["a"],
        ),
        ("an unknown flag is refused", refuses(p.arguments, ["--sensor", "a", "--out", "b", "--scan", "2"])),
        ("no output name is refused", refuses(p.arguments, ["--sensor", "a"])),
        ("no sensor is refused", refuses(p.arguments, ["--out", "b"])),
    ]


def two_radios(p) -> list[tuple[str, bool]]:
    """The rules of `probe_two_radios`."""
    ok, bad = {"s": 1.0, "error": None}, {"s": None, "error": "E"}
    good, broken = {"a": [ok], "b": [ok], "pair": [ok, ok]}, {"a": [ok], "b": [ok], "pair": [ok, bad]}

    def status(rounds: list[dict]) -> str:
        return selftest_verdict(p, rounds, None)["status"]

    n = p.ROUNDS_WANTED
    full = ["--a", "x", "--a-radio", "hci0", "--b", "y", "--b-radio", "hci1", "--out", "o"]
    return [
        ("all pairs that worked pass", status([good] * n) == "PASS"),
        ("one failed pair passes", status([good] * (n - 1) + [broken]) == "PASS"),
        ("two failed pairs fail", status([good] * (n - 2) + [broken] * 2) == "FAIL"),
        ("one round too few is no pass", status([good] * (n - 1)) == "UNDERPOWERED"),
        ("no round is NOT_RUN", status([]) == "NOT_RUN"),
        ("a failed single does not count", not p.counted({**good, "a": [bad]})),
        ("a sensor that was not found does not count", not p.counted({**good, "b": None})),
        ("no failure in 20 still allows 13.9 %", p.rate_limit_pct(0, 20) == 13.9),
        ("two sensors on two radios are a pair", p.no_pair(False, "hci0", "hci1", {"hci0", "hci1"}) is None),
        ("one sensor is no pair", p.no_pair(True, "hci0", "hci1", {"hci0", "hci1"}) is not None),
        ("one radio is no pair", p.no_pair(False, "hci0", "hci0", {"hci0"}) is not None),
        ("a radio that is down is no pair", p.no_pair(False, "hci0", "hci1", {"hci0"}) is not None),
        ("an unknown flag is refused", refuses(p.arguments, [*full, "--max-r", "2"])),
        ("no output name is refused", refuses(p.arguments, full[:-2])),
    ]


def bluez_calls(p) -> list[tuple[str, bool]]:
    """The rules of `probe_bluez_calls`."""
    mac = "02:00:00:00:00:01"
    path = "/org/bluez/hci0/dev_" + mac.replace(":", "_")

    def call(member: str, iface: str = p.DEVICE, cookie: int = 1) -> str:
        m = {"type": "method_call", "timestamp-realtime": 5_000_000, "path": path, "interface": iface}
        return json.dumps({**m, "member": member, "sender": ":1.2", "cookie": cookie})

    def answer(cookie: int) -> str:
        m = {"type": "error", "timestamp-realtime": 6_000_000, "destination": ":1.2", "error_name": p.IN_PROGRESS}
        return json.dumps({**m, "reply_cookie": cookie, "payload": "signal"})

    fold = p.Fold({mac: "H10"})
    kept, dropped = fold.feed(call("Connect")), fold.feed(call("ReadValue", "org.bluez.GattCharacteristic1", 2))
    end, other_end = fold.feed(answer(1)), fold.feed(answer(2))
    stranger = p.Fold({}).feed(call("Connect")) or {}
    scan = {"hci": "hci0", "t": 1000, "end": 4000, "passive": False, "err": None}
    clash = {"who": "H10", "hci": "hci0", "t": 2000, "end": 2100, "err": p.IN_PROGRESS}

    def with_scan(s: dict) -> tuple[int, int]:
        got = p.p5([s], [clash], [])
        return got["in_progress_with_scan"], got["in_progress_scan_not_known"]

    plan = [{"k": "retry", "who": "H10", "next": 1000}]
    own = {"who": "H10", "t": 0, "end": 3000}  # a connect of the sensor itself, before its plan
    held = [{"who": "Muse", "t": 0, "end": 2000}, own, {"who": "H10", "t": 4000, "end": 5000}]
    delay = p.p2(plan, held, [])["H10"]
    op = {"who": "H10", "t": 5000, "end": 9000}
    status = {"devices": {"H10": {"retry": {"next_at_ms": 7, "why": "x"}}}}
    last: dict[str, int] = {}
    said = f"x[1]: Polar {mac}: "
    cut = [f"1.000 {said}{p.OP_START}", f"2.000 {p.UNIT_START}", f"3.000 {said}{p.OP_END}"]
    return [
        ("a connect is kept with its label", (kept or {}).get("who") == "H10"),
        ("no address is stored", mac not in json.dumps(kept)),
        ("a device that is not ours is `other`", stranger.get("who") == "other"),
        ("a signal read is dropped", dropped is None and other_end is None),
        ("a reply keeps its error name only", end == {"k": "end", "t": 6000, "id": ":1.2#1", "err": p.IN_PROGRESS}),
        ("a line that is no message is counted", fold.feed("x") == {"k": "unread"}),
        ("a new plan gives one row", len(p.retry_rows(status, last, 1)) == 1),
        ("the same plan gives no second row", p.retry_rows(status, last, 2) == []),
        ("P2: the delay is from the plan to the connect", delay["delay_median_s"] == 3.0),
        ("P2: the part that another connect held", delay["of_that_another_connect_open_s"] == 1.0),
        ("P2: no connect gives null", p.p2(plan, [], [])["H10"]["delay_median_s"] is None),
        ("P2: a daemon start leaves the plan out", p.p2(plan, held, [2000])["H10"]["counted"] == 0),
        ("P2: an overlap counts once", p.covered(0, 10, [(0, 6), (4, 8)]) == 8),
        ("P4: a scan that ended early is a yes", p.presence([scan], op) == "yes"),
        ("P4: a refused scan is no answer", p.presence([{**scan, "err": p.IN_PROGRESS}], op).startswith("no answer")),
        ("P4: no scan before is not asked", p.presence([], op) == "not asked"),
        ("P4: a scan past its limit is no answer", p.presence([{**scan, "t": -3000}], op).startswith("no answer")),
        ("P4: a scan with no end is no answer", p.presence([{**scan, "end": None}], op).startswith("no answer")),
        ("P4: an operation that the record cuts is left out", p.p4([], [], [op], 0, 8999) == {}),
        ("P4: an operation from before the record is left out", p.p4([], [], [op], 5001, 9000) == {}),
        ("P4: an operation inside the record counts", p.p4([], [], [op], 0, 9000) != {}),
        ("P4: a daemon start ends no operation", p.journal(cut, {})[0][0]["end"] is None),
        ("P5: a scan on the same radio counts", with_scan(scan) == (1, 0)),
        ("P5: a scan on the other radio does not", with_scan({**scan, "hci": "hci1"}) == (0, 0)),
        ("P5: a scan with no end is not known", with_scan({**scan, "end": None}) == (0, 1)),
        ("an empty record is refused", raises(lambda: p.report([], ["x"], {}), "record is empty")),
        ("an empty journal is refused", raises(lambda: p.report([{"k": "begin", "t": 1}], [], {}), "journal")),
        (
            "a record with no call is refused",
            raises(lambda: p.report([{"k": "begin", "t": 1}], ["x"], {}), "no scan"),
        ),
        ("an unknown flag is refused", refuses(p.arguments, ["report", "--rows", "a", "--stat", "b"])),
        ("record: an unknown flag is refused", refuses(p.arguments, ["record", "--out", "a", "--stat", "b"])),
        ("commands: an unknown flag is refused", refuses(p.arguments, ["commands", "--dir", "a", "--hour", "1"])),
        ("a time of zero is refused", raises(lambda: p.hours("0"))),
        ("a time below one second is refused", raises(lambda: p.hours("0.0002"))),
        ("a time of one hour is taken", p.hours("1") == 1.0),
        ("no verb is refused", refuses(p.arguments, [])),
    ]


def buzz_fiducial(p) -> list[tuple[str, bool]]:
    """The rules of `probe_buzz_fiducial`."""

    def motion(before: float, after: float) -> bool | None:
        return p.locate_artifact([(9.5, 1, 1, before), (10.5, 1, 1, after)], 10.0)["detected"]

    def pleth(before: float, after: float, marker: int = 0) -> bool | None:
        rows = [(t + 0.1 * i, 100 + s * (-1) ** i, 0) for t, s in ((9.0, before), (10.0, after)) for i in range(4)]
        return p.locate_pleth_artifact([*rows, (10.9, 156, marker)] if marker else rows, 10.0)["detected"]

    need = ["--address", "x", "--out", "o"]
    one_name = [*need, "--stream", "both", "--out-pleth", "o"]
    yes, no, unknown = {"detected": True}, {"detected": False}, {"detected": None}
    return [
        ("the one write that changes the ring is the buzz", p.VIBRATE == 0x83),
        ("motion that doubles is a buzz", motion(2, 5) is True),
        ("motion that rises less than twice is none", motion(4, 7) is False),
        ("motion that rises by one count is none", motion(0.5, 1.5) is False),
        ("an empty window is null", p.locate_artifact([(9.5, 1, 1, 1)], 10.0)["detected"] is None),
        ("no buzz is null", p.locate_artifact([(9.5, 1, 1, 1)], None)["detected"] is None),
        ("a pleth spread that doubles is a buzz", pleth(2, 5) is True),
        ("a pleth spread that rises less than twice is none", pleth(4, 7) is False),
        ("a pleth spread that rises by one count is none", pleth(0.5, 1.5) is False),
        ("a beat marker is no spread", pleth(1, 1, marker=1) is False),
        ("a pleth stream with no row is null", p.locate_pleth_artifact([], 10.0)["detected"] is None),
        ("the last record takes the arrival", p.back_time([(1, 2, 3)] * 2, 5.0, 4.0)[-1][0] == 5.0),
        ("both streams with a buzz exit 0", p.result_code({"raw": yes, "pleth": yes}) == 0),
        ("one stream with no buzz exits 1", p.result_code({"raw": no, "pleth": yes}) == 1),
        ("one stream that cannot tell exits 2", p.result_code({"raw": unknown, "pleth": no}) == 2),
        ("no stream exits 2", p.result_code({}) == 2),
        ("each stream has its own file", len(set(p.outputs(p.arguments([*need, "--stream", "both"])))) == 2),
        ("one name for two streams is refused", "one file name" in (p.blocked(p.arguments(one_name)) or "")),
        ("a held link exits 2", refuses(lambda _: p.free_link(lambda exit_code: sys.exit(exit_code)), [])),
        ("an unknown flag is refused", refuses(p.arguments, [*need, "--syn"])),
        ("no output name is refused", refuses(p.arguments, need[:2])),
    ]
