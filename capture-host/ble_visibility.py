# tepna-capture — ble_visibility.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Record WHICH RADIO CAN SEE WHICH DEVICE, with the denominator, so the question is a read.
#
# WHY THIS EXISTS. On 2026-09-04 `hci0` stopped seeing the CPAP. Answering "is this adapter broken,
# and since when?" took an hour, three wrong hypotheses (oversubscribed radio, dead antenna, missing
# capability) and about twenty ad-hoc commands. Every fact needed already existed on the box; none
# of it was written down anywhere a later session could read.
#
# ⚠️ THE JOURNAL CANNOT ANSWER IT, AND THAT IS THE WHOLE POINT OF THIS FILE. capture.py logs
# `CPAP discovery failed over: <primary> did not answer, found on <sibling>` — so a FAILURE names
# both adapters and a SUCCESS on the primary logs nothing at all. Measured over 7 days:
#
#     found on AA:BB:CC:DD:E0:33   863
#     found on AA:BB:CC:DD:E0:1F     0   ← the primary; structurally silent when it works
#
# So a failure COUNT is available and a failure RATE is not, and a count without its denominator
# supports no conclusion: "2 failovers in the last hour" is compatible with 2 scans and with 200.
# I read that zero as "the adapter never worked" and was wrong. Every record here therefore carries
# `devices_seen` — how many devices that adapter found IN THAT SCAN — so the denominator exists by
# construction and both a rate and an absence become computable after the fact.
#
# An adapter that ERRORED is not an adapter that saw nothing. `scans_failed` is counted separately
# and excluded from the rate, because "could not look" and "looked and found nothing" are different
# facts and collapsing them is how a blind instrument reads as a clean one.

from __future__ import annotations

import json
import sys
from statistics import median

import torn_tail

RECORD_VERSION = 1

#: What a failed scan records when its exception carried no message.
NO_ERROR_TEXT = "the scan failed and gave no error text"


def make_record(when: str, scans: dict, targets: list[str]) -> dict:
    """One scan round -> one record.

    `scans` maps adapter -> {"devices": {mac: rssi}} or {"error": "why"}. `targets` are the MACs we
    care about; each is recorded as an RSSI or an explicit None, never omitted — an absent key and
    a device that was not seen would otherwise read identically.
    """
    wanted = [t.upper() for t in targets]
    adapters: dict[str, dict] = {}
    for adapter, result in sorted(scans.items()):
        error = result.get("error")
        # U27-2 (Dipper #19466): `str(asyncio.TimeoutError())` is the EMPTY string, so the truth of `error`
        # recorded a failed scan as one that completed and saw 0 devices.
        if error is not None:
            adapters[adapter] = {"error": error or NO_ERROR_TEXT, "devices_seen": None, "targets": {}}
            continue
        seen = {mac.upper(): rssi for mac, rssi in result.get("devices", {}).items()}
        adapters[adapter] = {
            "error": None,
            "devices_seen": len(seen),
            "targets": {t: seen.get(t) for t in wanted},
        }
    return {"v": RECORD_VERSION, "t": when, "adapters": adapters}


def append_record(path: str, record: dict) -> None:
    torn_tail.end_torn_line(path)
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, sort_keys=True) + "\n")


def read_records(path: str) -> list[dict]:
    """Skip unparseable lines rather than failing the whole history on one bad write.

    A partially-written final line is the normal cost of appending from a killed process; losing
    every earlier record to it would be the worse failure.
    """
    out = []
    with open(path, encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                # SAY WHAT WAS HIDDEN. Skipping quietly would make the history under-report by an
                # unknown amount, which is the same defect as a count with no denominator: the
                # digest would look complete while resting on fewer records than it claims.
                print(
                    "ble_visibility: %s line %d is not JSON — SKIPPED, the digest below is missing it" % (path, lineno),
                    file=sys.stderr,
                )
                continue
            # 🔴 "SKIP UNPARSEABLE LINES" DID NOT COVER A PARSEABLE NON-OBJECT, which is the gap this
            # docstring promised against: a history line of `42` parses, is appended, and then
            # `visibility()` raises `AttributeError: 'int' object has no attribute 'get'` — measured on
            # main. The read survived the bad line and the CONSUMER died on it, which is the worst
            # division of labour: the function that could name the offending line is not the one that
            # fails.
            #
            # Reported, not dropped, for the reason the branch above gives: skipping quietly makes the
            # history under-report by an unknown amount. A record that is JSON but not an OBJECT is
            # exactly as missing from the digest as one that would not parse, so it earns the same line.
            if not isinstance(obj, dict):
                print(
                    "ble_visibility: %s line %d is JSON but not an object (%s) — SKIPPED, the digest "
                    "below is missing it" % (path, lineno, type(obj).__name__),
                    file=sys.stderr,
                )
                continue
            out.append(obj)
    return out


def visibility(records: list[dict], target: str) -> dict:
    """Per adapter: how often it saw `target`, out of how many scans it actually completed."""
    want = target.upper()
    stats: dict[str, dict] = {}
    for rec in records:
        # `adapters: null` is a record whose key EXISTS with no value — `.get(k, {})` returns the None, not the
        # default. Hypothesis found it 2026-10-10 (VIGIL-GPS-STRATUM1 gate run); an absent map is an empty one.
        # An `or {}` guard admits any TRUTHY non-map, so `adapters: true` crashed `.items()` (Hypothesis again,
        # 2026-10-20). A persisted record carries whatever its writer wrote: test the type, never the truth.
        adapters = rec.get("adapters")
        if not isinstance(adapters, dict):
            adapters = {}
        for adapter, info in adapters.items():
            # A per-adapter entry that is not a map carries no scan verdict, neither success nor failure,
            # so it counts toward neither: counting it as `scans_ok` would fabricate a completed scan.
            if not isinstance(info, dict):
                continue
            st = stats.setdefault(
                adapter, {"scans_ok": 0, "scans_failed": 0, "seen": 0, "rssi": [], "devices_seen": []}
            )
            if info.get("error") is not None:  # "" is a failure too: see `make_record`
                st["scans_failed"] += 1
                continue
            st["scans_ok"] += 1
            # ∅ ABSENCE GOES INTO THE SERIES AS None, NOT AS 0. This read
            # `info.get("devices_seen") or 0`, so a scan that reported NO count became a scan that SAW
            # NOTHING — and "0 devices in range" is a real, alarming observation about an adapter, which
            # is exactly the reading a fabricated 0 steals.
            #
            # ⚠️ WHY THIS IS REACHABLE WHERE THE SIBLING `or 0`s IN THIS TREE ARE NOT: `info` comes from
            # a PERSISTED record (`json.loads` over the JSONL at `load_records`), not from an in-process
            # call. `make_record` does set `devices_seen` unconditionally — `len(seen)` on success, and an
            # explicit None on the error path, which `continue`s above before reaching here — so TODAY's
            # writer cannot produce the gap. A FILE can: a record written by an older version, or a torn
            # line, carries whatever that code wrote. A single-writer guarantee holds in memory and
            # expires at the storage boundary.
            st["devices_seen"].append(info.get("devices_seen"))
            targets = info.get("targets")
            rssi = targets.get(want) if isinstance(targets, dict) else None
            if rssi is not None:
                st["seen"] += 1
                st["rssi"].append(rssi)
    for st in stats.values():
        st["rate"] = (st["seen"] / st["scans_ok"]) if st["scans_ok"] else None
        st["median_rssi"] = median(st["rssi"]) if st["rssi"] else None
        # The median is over the MEASURED scans only, and the unmeasured ones are COUNTED beside it
        # rather than dropped silently: §∅ reduced coverage annotates (a value with its n), where a
        # discontinuity would refuse. A median over 3 of 10 scans must not read like one over 10.
        _counted = [v for v in st["devices_seen"] if v is not None]
        st["median_devices_seen"] = median(_counted) if _counted else None
        st["devices_seen_unreported"] = len(st["devices_seen"]) - len(_counted)
        del st["rssi"], st["devices_seen"]
    return stats


def _rate_cell(st: dict) -> str:
    if st["scans_ok"] == 0:
        return "no completed scan"
    return "%d/%d (%.0f%%)" % (st["seen"], st["scans_ok"], 100 * st["rate"])


def format_visibility(stats: dict, target: str) -> str:
    """A digest that states the denominator on every line, and never implies one it lacks."""
    if not stats:
        return "no records for %s — nothing has been collected yet." % target
    lines = ["visibility of %s" % target, "%-20s %-18s %-9s %s" % ("adapter", "saw it", "med RSSI", "med devices/scan")]
    for adapter, st in sorted(stats.items()):
        lines.append(
            "%-20s %-18s %-9s %s%s"
            % (
                adapter,
                _rate_cell(st),
                "-" if st["median_rssi"] is None else "%d" % st["median_rssi"],
                "-" if st["median_devices_seen"] is None else "%g" % st["median_devices_seen"],
                ("   (%d scan(s) FAILED — excluded)" % st["scans_failed"] if st["scans_failed"] else "")
                + (
                    "   (%d scan(s) reported NO device count — excluded from the median)"
                    % st["devices_seen_unreported"]
                    if st["devices_seen_unreported"]
                    else ""
                ),
            )
        )
    blind = [(a, st) for a, st in sorted(stats.items()) if st["scans_ok"] and st["seen"] == 0]
    # THE WEDGE DIAGNOSIS NEEDS A THIRD FACT. "Completed scans and never saw the target" is true of a
    # radio that enumerates others (the bluez per-device wedge) AND of one that found nothing at all,
    # and the remedy differs. The device-count column holds the fact that tells them apart, so each
    # blind adapter takes the diagnosis its own count supports, and an unreported count claims none.
    wedged = [a for a, st in blind if st["median_devices_seen"] is not None and st["median_devices_seen"] > 0]
    empty = [a for a, st in blind if st["median_devices_seen"] == 0]
    uncounted = [a for a, st in blind if st["median_devices_seen"] is None]
    if blind:
        lines.append("")
        lines.append("BLIND: %s completed scans and never saw %s." % (", ".join(a for a, _ in blind), target))
    if wedged:
        lines.append("  %s enumerate(s) other devices but never this one. That is a bluez" % ", ".join(wedged))
        lines.append("  per-device state wedge, not range. Remedy: tepna-btreset.sh <usb-bus-port>.")
    if empty:
        lines.append("  %s found no device at all, so this is no per-device wedge." % ", ".join(empty))
        lines.append("  Check the radio itself: its power, its antenna and whether it scans at all.")
    if uncounted:
        lines.append("  %s reported no device count, so this digest cannot tell a" % ", ".join(uncounted))
        lines.append("  per-device wedge from a radio that sees nothing.")
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    """Read the log and answer 'which radio can see this device' in one command.

    Hand-invoked, like adapter_ab: the point of collecting is that the question becomes a read
    instead of twenty ad-hoc commands, so the reader ships with the recorder.
    """
    if len(argv) < 2:
        print("usage: ble_visibility.py <records.jsonl> <MAC>", file=sys.stderr)
        return 2
    try:
        records = read_records(argv[0])
    except OSError as exc:
        print("ble_visibility: cannot read %s: %s" % (argv[0], exc), file=sys.stderr)
        return 1
    print(format_visibility(visibility(records, argv[1]), argv[1]))
    return 0


# WHY NOTHING IMPORTS THIS MODULE, and what retires the question. Moved here 2026-11-04 from
# find_unwired's ALLOW_MODULES, where the entry excused nothing: the `__main__` below exempts this
# file from that scan (residue 2026-11-04-the-unwired-allowlist-waits-on-a-writer-that-already-ships).
# HALF LIVE, HALF PENDING, both named. LIVE: main() is a hand-invoked reporter — `ble_visibility.py
# <records.jsonl> <MAC>` answers "which radio can see this device, out of how many scans" in one
# command, which is the entire reason this file exists. PENDING: nothing WRITES the log yet. The
# periodic per-adapter scan belongs in the daemon, and that touches production capture, which is an
# owner call rather than a drafting one. RETIRE the question when that scan lands and imports
# make_record/append_record; if the daemon never collects, DELETE this module, because a reader with
# nothing to read is dead code.
if __name__ == "__main__":  # pragma: no cover
    sys.exit(main(sys.argv[1:]))
