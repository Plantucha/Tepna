# tepna-capture — cpap_archive_edf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# CPAP-AS11-BLE-WIRE-NOW WU8 §8.3: write the AS11's archived waveforms as EDF files that CPAPDex opens,
# so a night without the SD card still has flow, mask pressure, leak and inspiratory pressure.
#
# The committed rounds stay the evidence. These files are derived and can be written again at any time.
#
#   · One file holds one unbroken span, as on the card. A mask-off gap starts a new file, so no file
#     needs a filler value for a span without samples.
#   · The device keeps each signal back to a different time. A span therefore also ends where any signal
#     starts or ends, so each file is full and no two files of one type overlap. CPAPDex adds the hours
#     of all files: two that overlapped gave a 5.7 h night 9.2 h.
#   · The samples are the device's own integers. The header scale restores the physical value exactly.
#   · A span shorter than 64 s, and the last part that does not fill a 4 s record, are left out. The
#     report counts the samples read and written for each signal.
#   · No time is corrected. The stamps are device-clock times that count samples and slip by some
#     seconds in a night (§8.4). The sidecar says so, because the EDF header cannot.
#
# The box runs this after each pull (`cpap_spool_caller.write_archive_edf`), so it must be safe to repeat:
#
#   · `--days N` writes only the spans that start in the last N days before the newest round. The box
#     cannot commit a block before the device has it, so the rounds of those days hold all of them.
#   · A later pull can bring a signal that failed before, and then the spans move. A file of an earlier
#     run that overlaps a new one gets the suffix `.superseded`, so no hour counts twice.
#   · A run that could not read each round replaces nothing. The earlier file can hold more than it can.
from __future__ import annotations

import argparse
import itertools
import json
import os
import pathlib
import sys
from datetime import datetime, timedelta

import cpap_edf
import cpap_rc03
import cpap_spool_decode as spool

_RECORD_S = 4  # the shortest record that holds a whole number of samples at both rates: 25 and 2
_RECORD_MS = _RECORD_S * 1000
_SPAN = 32768
# CPAPDex joins files whose names lie within 60 s of each other into one session. The margin holds one
# 2 s sample and the rounding of the name to a whole second.
_SHORTEST_MS = 64_000
# file suffix -> ((spool type, EDF label, unit), …)
FILES = {
    "BRP": (("RespiratoryFlow6p25Hz", "Flow.160ms", "L/s"), ("MaskPressure6p25Hz", "Press.160ms", "cmH2O")),
    "PLD": (("InspiratoryPressure0p5Hz", "Press.2s", "cmH2O"), ("Leak0p5Hz", "Leak.2s", "L/s")),
}


def runs(signal: str, blocks: list[dict]) -> list[dict]:
    """Blocks in time order as unbroken runs: `{signal, step, scale, start, end, raw}`, `end` excluded.
    A run ends where the next block does not start exactly one sample after the last one, or changes its
    rate or its scale."""
    out: list[dict] = []
    for b in blocks:
        step, scale = b["interval_ms"], b["scale"]
        if not out or (step, scale, b["start_ms"]) != (out[-1]["step"], out[-1]["scale"], out[-1]["end"]):
            out.append({"signal": signal, "step": step, "scale": scale, "start": b["start_ms"], "raw": []})
        out[-1]["raw"] += [round(v / scale) for v in b["values"]]
        out[-1]["end"] = b["end_ms"] + step
    return out


def spans(all_runs: list[dict]) -> list[tuple[int, int, list[dict]]]:
    """`(start, end, runs that cover it)`, cut at each start and end of any run."""
    edges = sorted({t for r in all_runs for t in (r["start"], r["end"])})
    cut = [
        (a, b, [r for r in all_runs if r["start"] <= a and b <= r["end"]])
        for a, b in itertools.pairwise(edges)
        if b - a >= _SHORTEST_MS
    ]
    return [c for c in cut if c[2]]


def zone_of(periods: list[tuple[int, int, int]], start_ms: int) -> int | None:
    """The device's offset in minutes from the Summary period that holds `start_ms`, or None."""
    return next((tz for lo, hi, tz in periods if lo <= start_ms < hi), None)


def read_periods(root: str) -> list[tuple[int, int, int]]:
    """`(start ms, end ms, offset minutes)` of each Summary record that states all three."""
    out = []
    for row, path in spool.iter_committed(root):
        if row.get("spool_type") != "Summary" or path is None:
            continue
        with open(path, "rb") as fh:
            raw = fh.read()
        try:
            records = spool.decode_round(raw)["records"]
        except spool.TruncatedRound:
            continue  # the zone stays unstated, and the file that needs it is refused by name
        for r in records:
            period = (r["period_start_ms"], r["period_end_ms"], r["tz_offset_min"])
            if None not in period:
                out.append(period)
    return out


def build(channels: list[tuple[str, str, dict]], lo: int, hi: int, tz_min: int) -> tuple[bytes, dict]:
    """`(EDF bytes, sidecar)` of the span `lo`..`hi`, for `(label, unit, run)` of one common rate."""
    step = channels[0][2]["step"]
    spr = _RECORD_MS // step
    first = {label: -((run["start"] - lo) // step) for label, _unit, run in channels}  # first sample at or after lo
    starts = {label: run["start"] + first[label] * step for label, _unit, run in channels}
    records = min((hi - t) // step for t in starts.values()) // spr
    signals = []
    for label, unit, run in channels:
        raw = run["raw"][first[label] : first[label] + records * spr]
        low, high = f"{-_SPAN * run['scale']:.6g}", f"{(_SPAN - 1) * run['scale']:.6g}"
        signals.append(cpap_edf.Signal(label, "", unit, low, high, str(-_SPAN), str(_SPAN - 1), "", spr, "", raw))
    signals.append(cpap_edf._crc_signal(records))
    start_ms = min(starts.values())
    local = cpap_rc03.EPOCH + timedelta(milliseconds=start_ms, minutes=tz_min)
    header = local + timedelta(milliseconds=500)
    header -= timedelta(microseconds=header.microsecond)
    date, clock, rid = cpap_edf._dates(*header.timetuple()[:6])
    edf = cpap_edf.Edf(
        "0", "X X X X", f"Startdate {rid} X X Tepna_AS11_archive", date, clock, "EDF", records, str(_RECORD_S), signals
    )
    sidecar = {
        "schema": "tepna.cpap-archive/1",
        "source": "AS11 rc03 archive over BLE",
        "clockDomain": "device",
        "stampsCountSamples": True,
        "headerStart": header.strftime("%Y-%m-%dT%H:%M:%S"),
        "startMs": starts,
        "tzOffsetMin": tz_min,
        "headerMinusStartMs": round((header - local) / timedelta(milliseconds=1)),
        "offsetVsSdMs": None,
        "intervalMs": step,
        "samples": records * spr,
    }
    return cpap_edf.write_edf(edf), sidecar


def _publish(path: pathlib.Path, data: bytes) -> bool:
    """Write `data` by rename, and only when the file does not hold it already."""
    if path.exists() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    part.write_bytes(data)
    os.replace(part, path)
    return True


def _extent(sidecar: dict) -> tuple[int, int]:
    """`(start ms, end ms)` on the device clock of the file that the sidecar describes, end excluded."""
    start = min(sidecar["startMs"].values())
    return start, start + sidecar["samples"] * sidecar["intervalMs"]


def written_before(out: str) -> dict[pathlib.Path, tuple[int, int]]:
    """`{EDF path: its extent}` for each file of an earlier run. A file with no sidecar is not ours."""
    return {
        side.with_suffix(".edf"): _extent(json.loads(side.read_bytes()))
        for side in pathlib.Path(out, "DATALOG").glob("*/*.json")
        if side.with_suffix(".edf").exists()
    }


def newest_round(root: str) -> datetime | None:
    """When the box committed the newest round of the store, or None for an empty one."""
    return max((datetime.fromisoformat(row["ts"]) for row, _path in spool.iter_committed(root)), default=None)


def write_store(root: str, out: str, days: int | None = None) -> dict:
    """Write the spans in the spool store under `out`/DATALOG: `{files, superseded, samples, problems}`.
    `days` limits it to the spans that start in the last `days` days before the newest round."""
    newest = newest_round(root) if days is not None else None
    cut = newest - timedelta(days=days) if days is not None and newest is not None else None
    # One day more, because the device clock and the clock of the box can differ.
    since = cut - timedelta(days=1) if cut is not None else None
    cut_ms = round(cut.timestamp() * 1000) if cut is not None else None
    before = written_before(out)
    superseded: set[pathlib.Path] = set()
    written: set[pathlib.Path] = set()
    periods = read_periods(root)
    files, problems, samples, all_runs = [], [], {}, []
    for signal in (s for specs in FILES.values() for s, _label, _unit in specs):
        blocks, bad = cpap_rc03.read_blocks(root, signal, since)
        problems += bad
        found = runs(signal, blocks)
        samples[signal] = {"read": sum(len(r["raw"]) for r in found), "written": 0}
        all_runs += found
    complete = not problems
    for lo, hi, covering in spans(all_runs):
        if cut_ms is not None and lo < cut_ms:
            continue
        tz = zone_of(periods, lo)
        if tz is None:
            problems.append(f"span at {lo}: no Summary record states the zone")
            continue
        by_signal = {r["signal"]: r for r in covering}
        for suffix, specs in FILES.items():
            channels = [(label, unit, by_signal[s]) for s, label, unit in specs if s in by_signal]
            if not channels:
                continue
            if len({run["step"] for _label, _unit, run in channels}) > 1:
                problems.append(f"{suffix} span at {lo}: the signals have different rates")
                continue
            data, sidecar = build(channels, lo, hi, tz)
            start = datetime.fromisoformat(sidecar["headerStart"])
            day = (start - timedelta(hours=12)).strftime("%Y%m%d")
            stem = pathlib.Path(out, "DATALOG", day, f"{start:%Y%m%d_%H%M%S}_{suffix}")
            if stem.with_suffix(".edf").exists() and not stem.with_suffix(".json").exists():
                problems.append(f"{day}/{stem.name}.edf: the file there has no sidecar, so it is not ours")
                continue
            path = stem.with_suffix(".edf")
            first, last = _extent(sidecar)
            overlap = {
                p for p, (a, b) in before.items() if p.stem.endswith(suffix) and a < last and first < b and p != path
            }
            changes = overlap or (path in before and path.read_bytes() != data)
            if changes and not complete:
                problems.append(f"{day}/{stem.name}.edf: an earlier file stays, because a round did not read")
                continue
            superseded |= overlap
            _publish(stem.with_suffix(".json"), json.dumps(sidecar, indent=1, sort_keys=True).encode() + b"\n")
            new = _publish(path, data)
            written.add(path)
            for _label, _unit, run in channels:
                samples[run["signal"]]["written"] += sidecar["samples"]
            files.append({"file": f"{day}/{stem.name}.edf", "new": new, "signals": [c[0] for c in channels]})
    # A span that was cut in two: its first part has the old name and is new, so it stays.
    superseded -= written
    for path in superseded:
        for old in (path, path.with_suffix(".json")):
            os.replace(old, old.with_name(old.name + ".superseded"))
    gone = sorted(f"{p.parent.name}/{p.name}" for p in superseded)
    return {"files": files, "superseded": gone, "samples": samples, "problems": problems}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Write the AS11's archived waveforms as EDF files.")
    ap.add_argument("root", help="the spool store root (holds cpap_spool_ledger.jsonl and committed/)")
    ap.add_argument("out", help="the folder that receives DATALOG/<day>/*.edf; never the card's own folder")
    ap.add_argument("--days", type=int, help="only the spans that start in the last DAYS days before the newest round")
    a = ap.parse_args(argv)
    result = write_store(a.root, a.out, a.days)
    print(json.dumps(result, indent=1))
    return 1 if result["problems"] or not result["files"] else 0


if __name__ == "__main__":
    sys.exit(main())
