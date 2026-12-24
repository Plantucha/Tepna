# tepna-capture — night_omh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A night folder's readings → Open mHealth data series (IEEE 1752.1 envelope, Open mHealth bodies):
#
#   *_SPO2.csv         → oxygen-saturation 3.0 and heart-rate 3.0 (the ring's pulse rate)
#   Polar_H10_*_RR.txt → rr-interval 2.0
#
# Schemas: https://github.com/openmhealth/schemas and https://opensource.ieee.org/omh/1752. A series holds
# one header and many measures. Four rules carry the house contracts into it:
#
# 1. ABSENCE IS NULL (CLAUDE.md §∅). A blank or unreadable cell gives no measure, and the manifest counts
#    it. A gap in the recording is a hole between two time stamps.
# 2. A DATE-TIME STATES ITS ZONE. IEEE 1752.1 reads a stamp with no zone as UTC, and the stream files hold
#    local civil time. So the export needs the UTC offset: the one that STARTS.csv recorded, or
#    --utc-offset-min. With neither, or with starts that disagree (a DST change), it refuses.
# 3. NO ONBOARD SUMMARY AS A HEART RATE. The `_HR.txt` files are smoothed or empty (CLAUDE.md, "Honest
#    HR"), and a PP interval is no R-R interval. So this export takes neither.
# 4. AN R-R INTERVAL IS PLACED BY ITS ARRIVAL. One notification carries several intervals under one receive
#    stamp. The last one ends at the stamp and each earlier one ends where the next begins. Radio delay
#    stays in these times, so take beat timing from the interval values and not from the stamps.
#    An interval before a lost one in its notification has no known end: the manifest counts it `unplaced`.
#
# Run it off the capture box or in daytime. It writes only under --out, never into the night folder.
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import math
import os
import pathlib
import re
import sys
import uuid
from collections import Counter
from typing import Callable, NamedTuple

import night_edf as E
import nightqc

SPO2_HEAD = "Time,Oxygen Level,Pulse Rate,Motion"
RR_HEAD = "Phone timestamp;RR-interval [ms]"
MAX_OFFSET_MIN = 14 * 60  # the widest civil offset, UTC+14
_SPO2_STAMP = re.compile(r"(\d{2}):(\d{2}):(\d{2}) (\d{2})/(\d{2})/(\d{4})")  # the writer's order, day first


class Measure(NamedTuple):
    schema: str
    version: str
    column: int
    top: int  # the largest value the column can hold; a reading is 1..top
    body: Callable  # (value, stamp) → the measure without its time frame


def _saturation(v: int) -> dict:
    return {
        "oxygen_saturation": {"value": v, "unit": "%"},
        "system": "peripheral capillary",
        "measurement_method": "pulse oximetry",
    }


SPO2 = Measure("oxygen-saturation", "3.0", 1, 100, _saturation)
PULSE = Measure("heart-rate", "3.0", 2, 300, lambda v: {"heart_rate": {"value": v, "unit": "beats/min"}})
RR = Measure("rr-interval", "2.0", 1, 65535, lambda v: {"rr_interval": {"value": v, "unit": "ms"}})


def spo2_ms(text: str) -> int | None:
    """`HH:MM:SS DD/MM/YYYY` → floating wall-clock ms, or None."""
    m = _SPO2_STAMP.fullmatch(text)
    return E.floating_ms("{5}-{4}-{3}T{0}:{1}:{2}".format(*m.groups())) if m else None


class Layout(NamedTuple):
    head: str
    sep: str
    stamp: Callable
    measures: tuple


SPO2_FILE = Layout(SPO2_HEAD, ",", spo2_ms, (SPO2, PULSE))
RR_FILE = Layout(RR_HEAD, ";", E.floating_ms, (RR,))


def layout_of(name: str) -> Layout | None:
    if name.endswith("_SPO2.csv"):
        return SPO2_FILE
    return RR_FILE if re.fullmatch(r"Polar_H10_.*_RR\.txt", name) else None


def iso(t_ms: float, offset_min: int) -> str:
    """Floating ms → RFC 3339 local time with its offset."""
    zone = datetime.timezone(datetime.timedelta(minutes=offset_min))
    t = datetime.datetime(1970, 1, 1, tzinfo=zone) + datetime.timedelta(milliseconds=t_ms)
    return t.isoformat(timespec="milliseconds")


def interval_ends(rows: list[tuple[float | None, int | None]]) -> list[float | None]:
    """The end of each R-R interval: back from the receive stamp that a notification's intervals share.
    A lost interval (None) has an unknown length, so each interval before it in the notification has no
    known end. A lost row with no stamp can belong to the notification before it, and counts as if it does."""
    ends: list[float | None] = []
    stamp: float | None
    start: float | None
    stamp = start = math.inf
    for t, v in reversed(rows):
        end = start if stamp in (t, None) else t
        ends.append(end)
        stamp, start = t, None if v is None or end is None else end - v
    return ends[::-1]


def read_measures(path: str, lay: Layout) -> tuple[list[list[tuple]], list[Counter], int] | None:
    """([(floating ms of the row, value, floating ms of the reading)] of each measure, its cells that give no
    measure, the data rows), or None when the header is not this layout."""
    # a byte that is no UTF-8 spoils its own cell, and not the file
    data = pathlib.Path(path).read_bytes()
    lines = [raw.decode(errors="replace") for raw in data.splitlines()]
    if not lines or lines[0] != lay.head:
        return None
    width = lay.head.count(lay.sep) + 1
    table = [line.split(lay.sep) for line in lines[1:] if not line.startswith("#")]
    if table and not data.endswith(b"\n") and not lines[-1].startswith("#"):
        # A last row with no line end is no row: `8` of `812` is still a number. Its stamp stays when a
        # separator ends it, so only the intervals of its own notification lose their place. The separator
        # stands for each cut cell: it is not empty, and it is no number.
        table[-1][1:] = [lay.sep] * (len(table[-1]) - 1)
    stamps = [lay.stamp(cells[0]) if len(cells) == width else None for cells in table]
    got: list[list[tuple]] = []
    lost: list[Counter] = []
    for mz in lay.measures:
        gone: Counter = Counter()
        rows: list[tuple[float | None, int | None]] = []
        for t, cells in zip(stamps, table):
            v = None
            if t is None:
                gone["unreadable"] += 1
            elif not cells[mz.column]:
                gone["absent"] += 1
            elif re.fullmatch(r"[0-9]{1,5}", cells[mz.column]) and 0 < int(cells[mz.column]) <= mz.top:
                v = int(cells[mz.column])
            else:
                gone["unreadable"] += 1
            rows.append((t, v))
        points = []
        for (t, v), end in zip(rows, interval_ends(rows) if mz is RR else stamps):
            if v is None:
                continue
            if end is None:
                gone["unplaced"] += 1
            else:
                points.append((t, v, end))
        got.append(points)
        lost.append(gone)
    return got, lost, len(table)


def bodies(mz: Measure, points, offset_min: int):
    for _t, v, end in points:
        if mz is RR:
            span = {"end_date_time": iso(end, offset_min), "duration": {"value": v, "unit": "ms"}}
            yield {**mz.body(v), "effective_time_frame": {"time_interval": span}}
        else:
            yield {**mz.body(v), "effective_time_frame": {"date_time": iso(end, offset_min)}}


def write_series(path: str, header: dict, measures) -> None:
    """One data series, one measure a line. The bytes are ASCII."""
    with open(path, "wb") as fh:
        fh.write(b'{"header": ' + json.dumps(header).encode() + b',\n"body": [')
        for k, body in enumerate(measures):
            fh.write((",\n" if k else "\n").encode() + json.dumps(body).encode())
        fh.write(b"\n]}\n")


def why_unread(path: str) -> str:
    return "empty" if os.path.getsize(path) == 0 else "unknown-layout"


def series_id(path: str, mz: Measure, offset_min: int) -> str:
    """A UUID from the content, so the same file gives the same identifier each time."""
    with open(path, "rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()
    return str(uuid.uuid5(uuid.NAMESPACE_OID, f"{digest} {mz.schema} {mz.version} {offset_min}"))


def tally(mz: Measure, out: str | None, points, gone: Counter) -> dict:
    return {"schema": mz.schema, "file": out, "measures": len(points), **dict(sorted(gone.items()))}


def export_file(path: str, lay: Layout, out_dir: str, offset_min: int) -> dict:
    """One stream file → one series for each measure that has a reading."""
    name = os.path.basename(path)
    entry: dict = {"source": name, "refused": None, "series": []}
    read = read_measures(path, lay)
    if read is None:
        entry["refused"] = why_unread(path)
        return entry
    got, lost, entry["rows"] = read
    for mz, points, gone in zip(lay.measures, got, lost):
        out = f"{os.path.splitext(name)[0]}_{mz.schema}.json" if points else None
        entry["series"].append(tally(mz, out, points, gone))
        if out:
            header = {
                "uuid": series_id(path, mz, offset_min),
                "schema_id": {"namespace": "omh", "name": mz.schema, "version": mz.version},
                "source_creation_date_time": iso(points[0][0], offset_min),
                "modality": "sensed",
            }
            write_series(os.path.join(out_dir, out), header, bodies(mz, points, offset_min))
    if not any(s["file"] for s in entry["series"]):
        entry["refused"] = "no-reading"
    return entry


def recorded_offset_min(night: str) -> int | None:
    """Minutes east of UTC from STARTS.csv, or None. `nightqc` holds the offset with the other sign."""
    rec = nightqc.recorded_writer_offset(night)
    return None if rec is None else round(-rec["offset_sec"] / 60)


def write_manifest(out_dir: str, kind: str, night: str, offset_min: int, offset_from: str, files: list) -> dict:
    manifest = {
        "schema": f"tepna.night-{kind}/1",
        "night": os.path.basename(os.path.realpath(night)),
        "utc_offset_min": offset_min,
        "utc_offset_from": offset_from,
        "files": files,
    }
    with open(os.path.join(out_dir, f"NIGHT-{kind.upper()}.json"), "wb") as fh:
        fh.write((json.dumps(manifest, indent=2) + "\n").encode())
    return manifest


def export_night(night: str, out_dir: str, offset_min: int, offset_from: str) -> dict:
    """The stream files of one night folder → data series and NIGHT-OMH.json under out_dir."""
    os.makedirs(out_dir, exist_ok=True)
    files = [
        export_file(os.path.join(night, name), lay, out_dir, offset_min)
        for name in sorted(os.listdir(night))
        if (lay := layout_of(name))
    ]
    return write_manifest(out_dir, "omh", night, offset_min, offset_from, files)


def parser(about: str) -> argparse.ArgumentParser:
    """The arguments that this export and `night_fhir.py` share."""
    ap = argparse.ArgumentParser(description=about)
    ap.add_argument("night", help="the night folder")
    ap.add_argument("--out", required=True, help="the output folder (never inside the night folder)")
    ap.add_argument("--utc-offset-min", type=int, help="minutes east of UTC; default: the offset in STARTS.csv")
    return ap


def checked_offset(a: argparse.Namespace, tool: str) -> tuple[int, str] | None:
    """(minutes east of UTC, where they come from), or None after it printed why the export cannot run."""
    if not os.path.isdir(a.night):
        print(f"{tool}: no folder {a.night}", file=sys.stderr)
        return None
    if E.is_inside(a.out, a.night):
        print(f"{tool}: --out must not be inside the night folder", file=sys.stderr)
        return None
    stated = a.utc_offset_min is not None
    offset = a.utc_offset_min if stated else recorded_offset_min(a.night)
    if offset is None:
        print(f"{tool}: STARTS.csv gives no single UTC offset; state --utc-offset-min", file=sys.stderr)
        return None
    if abs(offset) > MAX_OFFSET_MIN:
        print(f"{tool}: {offset} minutes is no UTC offset", file=sys.stderr)
        return None
    return offset, "stated" if stated else "recorded"


def report(manifest: dict, tool: str) -> int:
    """Print one line a file. The exit code is 1 when the night gave no series."""
    for f in manifest["files"]:
        counts = ", ".join(f"{s['schema']} {s['measures']}" for s in f["series"])
        print(f"{f['source']}: " + (f"REFUSED {f['refused']}" if f["refused"] else counts))
    wrote = sum(bool(s["file"]) for f in manifest["files"] for s in f["series"])
    print(f"{tool}: {wrote} series")
    return 0 if wrote else 1


def main(argv: list[str] | None = None) -> int:
    a = parser("Export a night's SpO2, pulse rate and R-R intervals as Open mHealth data.").parse_args(argv)
    offset = checked_offset(a, "night_omh")
    return 2 if offset is None else report(export_night(a.night, a.out, *offset), "night_omh")


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
