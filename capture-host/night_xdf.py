# tepna-capture — night_xdf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A night folder's raw device streams → ONE XDF file, every stream on one time axis. XDF is the
# recording format of the Lab Streaming Layer; EEGLAB, MNELAB and pyxdf read it.
# Format: https://github.com/sccn/xdf/wiki/Specifications (chunks are little-endian).
#
# The parsing, the runs and the host axis are night_edf's, so both exports place a sample alike. What
# XDF changes:
#
# 1. EVERY SAMPLE CARRIES ITS OWN TIMESTAMP, so no whole-record rule applies and a run's short tail is
#    kept. An absent row is a hole in the timestamps, never a filled value (CLAUDE.md §∅), and counted.
# 2. A TIMESTAMP IS FLOATING WALL-CLOCK SECONDS (Clock Contract §1) with the host axis already applied:
#    device time plus the running-median offset (§7). XDF's own mechanism, ClockOffset chunks, makes a
#    reader fit a LINE through the offsets, which §7 forbids. So each stream carries two ClockOffset
#    chunks of exactly 0, which say "already on the common clock" and leave that fit nothing to move.
# 3. VALIDITY TRAVELS in a Markers stream beside each signal stream: one marker at each run start, and
#    one at each span of the RUNS sidecar. A sidecar that does not account for its stream gives a marker
#    `runs-sidecar <fault>` (runs_sidecar.py).
#
# ⚠ A reader that de-jitters (pyxdf and EEGLAB do by default) refits a regular stream and can smear a
# short gap. Load with `pyxdf.load_xdf(path, dejitter_timestamps=False)` to get the stamps as written.
#
# Run it off the capture box or in daytime: it reads every row of every stream (no heavy job while a
# night records). It writes only under --out, never into the night folder.
from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
import xml.etree.ElementTree as ET
from array import array
from collections import Counter
from typing import NamedTuple

import night_edf as E
import runs_sidecar
from muse_athena import MOTION_HZ

STREAMS = ("ECG", "PPG", "ACC", "GYRO", "MAG", "MOTION")
TYPES = {"ACC": "Accelerometer", "GYRO": "Gyroscope", "MAG": "Magnetometer", "MOTION": "IMU"}  # else the kind itself
DECLARED_HZ = {"MOTION": int(MOTION_HZ)}  # a Muse stream negotiates no rate, so no sidecar records one
FILE_HEADER, STREAM_HEADER, SAMPLES, CLOCK_OFFSET, STREAM_FOOTER = 1, 2, 3, 4, 6
CHUNK_ROWS = 4096
INT32 = (-(2**31), 2**31 - 1)


def chunk(tag: int, body: bytes) -> bytes:
    """One XDF chunk. The length field counts the tag and the content, in its four-byte form."""
    return struct.pack("<BIH", 4, len(body) + 2, tag) + body


def info_xml(fields, channels=(), clock: str = "") -> bytes:
    """An `<info>` document. Channel labels and units go under desc/channels, as the XDF readers expect."""
    root = ET.Element("info")
    for tag, value in fields:
        ET.SubElement(root, tag).text = str(value)
    if channels:
        desc = ET.SubElement(root, "desc")
        ET.SubElement(desc, "clock").text = clock
        chans = ET.SubElement(desc, "channels")
        for label, unit in channels:
            ch = ET.SubElement(chans, "channel")
            ET.SubElement(ch, "label").text = label
            ET.SubElement(ch, "unit").text = unit
    return b'<?xml version="1.0"?>' + ET.tostring(root)


def finite(text: str) -> float:
    """One signal value. A NaN or an infinity is not a reading, so its row counts as absent."""
    v = float(text)
    if not math.isfinite(v):
        raise ValueError
    return v


def is_int32(col) -> bool:
    return all(v.is_integer() for v in col) and min(col) >= INT32[0] and max(col) <= INT32[1]


def channel(name: str) -> tuple[str, str]:
    """A PSL column name → (label, unit): `ecg [uV]` → ("ecg", "uV")."""
    m = E._UNIT.match(name)
    return (m.group(1), m.group(2)) if m else (name, "")


def place_samples(st: E.Stream, runs, rate: int) -> tuple[array, array, list[tuple[int, int]], Counter]:
    """(row index, floating ms) of every exported sample, [(first sample, samples)] of each run that
    exports one, and the samples dropped. A sample earlier than the one before it is dropped: two
    stretches cannot both own one time. An equal stamp stays (Muse stamps a three-row frame once)."""
    idx, t_ms = array("q"), array("d")
    kept: list[tuple[int, int]] = []
    dropped: Counter = Counter()
    for a, b in runs:
        firsts = range(a, b, rate)
        if len({st.dev_ns[i] for i in firsts}) < E.MIN_ANCHORS:
            dropped["under-3-anchors"] += b - a
            continue
        dev_ms = [st.dev_ns[i] / 1e6 for i in firsts]
        at = array("d", (st.dev_ns[i] / 1e6 for i in range(a, b)))
        offs = E.axis_offsets(dev_ms, [st.host_ms[i] - d for i, d in zip(firsts, dev_ms)], at=at)
        first = len(idx)
        for i, dev, off in zip(range(a, b), at, offs):
            if t_ms and dev + off < t_ms[-1]:
                dropped["out-of-order"] += 1
                continue
            idx.append(i)
            t_ms.append(dev + off)
        if len(idx) > first:
            kept.append((first, len(idx) - first))
    return idx, t_ms, kept, dropped


def write_stream(fh, sid: int, header: bytes, t_ms, rows) -> None:
    """One stream: header, samples, two zero clock offsets, footer. `rows` yields one packed sample per
    timestamp."""
    ref = struct.pack("<I", sid)
    fh.write(chunk(STREAM_HEADER, ref + header))
    packed = [struct.pack("<Bd", 8, t / 1000) + row for t, row in zip(t_ms, rows)]
    for k in range(0, len(packed), CHUNK_ROWS):
        part = packed[k : k + CHUNK_ROWS]
        fh.write(chunk(SAMPLES, ref + b"\x04" + len(part).to_bytes(4, "little") + b"".join(part)))
    ends = (t_ms[0] / 1000, t_ms[-1] / 1000)
    for t in ends:
        fh.write(chunk(CLOCK_OFFSET, ref + struct.pack("<dd", t, 0.0)))
    foot = [("first_timestamp", repr(ends[0])), ("last_timestamp", repr(ends[1])), ("sample_count", len(packed))]
    fh.write(chunk(STREAM_FOOTER, ref + info_xml(foot)))


def text_sample(text: str) -> bytes:
    raw = text.encode("utf-8")
    return struct.pack("<BI", 4, len(raw)) + raw


class Loaded(NamedTuple):
    """One stream file, read and placed on the host axis. `night_bids.py` reads it too."""

    st: E.Stream
    model: str
    kind: str
    rate: int
    whole: bool  # every value is an int32: counts stay integers; dps and gauss need the double
    idx: array  # the row of each exported sample
    t_ms: array  # its floating wall-clock ms
    kept: list  # (first sample, samples) of each unbroken run
    notes: list  # the RUNS spans, as `runs_annotations` returns them
    counts: Counter


def load_stream(path: str) -> tuple[dict, Loaded | None]:
    """(manifest entry, the placed stream). A refusal gives None, and the entry names its reason."""
    entry: dict = {"source": os.path.basename(path), "refused": None}
    m = E._NAME.match(entry["source"])
    st = E.read_stream(path, finite, "d")
    if m is None or st is None:
        entry["refused"] = "empty" if os.path.getsize(path) == 0 else "not-psl-layout"
        return entry, None
    entry["no_device_stamp_rows"] = st.no_stamp
    if len(set(st.dev_ns)) < E.MIN_ANCHORS:
        entry["refused"] = "no-device-clock"
        return entry, None
    base, kind = path[: -len(".txt")], m.group("kind")
    recorded = E.read_rate(base)
    rate = recorded or DECLARED_HZ.get(kind)
    if rate is None:
        entry["refused"] = "rate-unknown"
        return entry, None
    runs = E.split_runs(st.pos, st.dev_ns, rate, E.read_seams(base + "SEAMS.txt"))
    idx, t_ms, kept, dropped = place_samples(st, runs, rate)
    dropped["absent-row"] = st.rows - len(st.pos)
    entry.update(rate=rate, rate_from="recorded" if recorded else "declared", rows=st.rows, runs=len(kept))
    entry.update(samples=len(idx), dropped=dict(sorted(dropped.items())))
    if not idx:
        entry["refused"] = "no-run-with-3-anchors"
        return entry, None
    notes, counts = E.runs_annotations(base + "RUNS.txt", st, idx, t_ms, 1, rate, {first for first, _n in kept})
    entry["runs_sidecar"] = dict(sorted(counts.items()))
    entry["runs_fault"] = runs_sidecar.fault(base + "RUNS.txt", st.rows)
    whole = all(is_int32(col) for col in st.values)
    return entry, Loaded(st, m.group("model"), kind, rate, whole, idx, t_ms, kept, notes, counts)


def export_stream(path: str, fh, sid: int) -> dict:
    """One stream file → a signal stream `sid` and its Markers stream `sid + 1`. A refusal writes
    nothing and names its reason."""
    entry, s = load_stream(path)
    entry["stream_id"] = None
    if s is None:
        return entry
    name, st, kind, rate, idx, t_ms, counts = entry["source"], s.st, s.kind, s.rate, s.idx, s.t_ms, s.counts
    marks = [(t_ms[0], f"runs-{k} n={counts[k]}") for k in ("unplaced", "unreadable") if counts[k]]
    if entry["runs_fault"]:
        marks.append((t_ms[0], f"runs-sidecar {entry['runs_fault']}"))
    marks += [(t_ms[first], f"run-start samples={n}") for first, n in s.kept]
    marks += [(on, f"{label} duration_s={dur:.4f}") for _j, on, dur, label in s.notes]
    marks.sort(key=lambda mk: mk[0])
    label = f"{s.model} {kind}"
    fmt, num, code = ("int32", int, "i") if s.whole else ("double64", float, "d")
    row = struct.Struct(f"<{len(st.names)}{code}")
    write_stream(
        fh,
        sid,
        info_xml(
            [
                ("name", label),
                ("type", TYPES.get(kind, kind)),
                ("channel_count", len(st.names)),
                ("nominal_srate", rate),
                ("channel_format", fmt),
                ("source_id", name),
            ],
            [channel(n) for n in st.names],
            "floating local wall clock, seconds; host axis applied; load without de-jitter",
        ),
        t_ms,
        (row.pack(*(num(col[i]) for col in st.values)) for i in idx),
    )
    write_stream(
        fh,
        sid + 1,
        info_xml(
            [
                ("name", f"{label} markers"),
                ("type", "Markers"),
                ("channel_count", 1),
                ("nominal_srate", 0),
                ("channel_format", "string"),
                ("source_id", f"{name}#markers"),
            ]
        ),
        [t for t, _text in marks],
        (text_sample(text) for _t, text in marks),
    )
    entry.update(stream_id=sid, channel_format=fmt)
    return entry


def stream_files(night: str, kinds) -> list[str]:
    names = sorted(n for n in os.listdir(night) if (m := E._NAME.match(n)) and m.group("kind") in kinds)
    return [os.path.join(night, n) for n in names]


def export_night(night: str, out_dir: str, kinds=STREAMS) -> dict:
    """The stream files of one night folder → <night>.xdf and NIGHT-XDF.json under out_dir. With no
    exportable stream there is no XDF file and the manifest says `"xdf": null`."""
    os.makedirs(out_dir, exist_ok=True)
    label = os.path.basename(os.path.realpath(night))
    out = os.path.join(out_dir, label + ".xdf")
    files = []
    with open(out + ".part", "wb") as fh:
        fh.write(b"XDF:" + chunk(FILE_HEADER, info_xml([("version", "1.0")])))
        for k, path in enumerate(stream_files(night, kinds)):
            files.append(export_stream(path, fh, 2 * k + 1))
    wrote = any(f["refused"] is None for f in files)
    if wrote:
        os.replace(out + ".part", out)
    else:
        os.remove(out + ".part")
    manifest = {
        "schema": "tepna.night-xdf/1",
        "night": label,
        "xdf": os.path.basename(out) if wrote else None,
        "files": files,
    }
    with open(os.path.join(out_dir, "NIGHT-XDF.json"), "wb") as fh:
        fh.write((json.dumps(manifest, indent=2) + "\n").encode())  # ensure_ascii: the bytes are ASCII
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Export a night's device streams as one XDF file.")
    ap.add_argument("night", help="the night folder")
    ap.add_argument("--out", required=True, help="the output folder (never the night folder)")
    ap.add_argument(
        "--streams", type=E.kinds_among(STREAMS), default=",".join(STREAMS), help="stream kinds, comma-separated"
    )
    a = ap.parse_args(argv)
    if not os.path.isdir(a.night):
        print(f"night_xdf: no folder {a.night}", file=sys.stderr)
        return 2
    if E.is_inside(a.out, a.night):
        print("night_xdf: --out must not be inside the night folder", file=sys.stderr)
        return 2
    m = export_night(a.night, a.out, a.streams)
    for f in m["files"]:
        print(f"{f['source']}: " + (f"REFUSED {f['refused']}" if f["refused"] else f"{f['samples']} samples"))
    print(f"night_xdf: {m['xdf'] or 'no stream exported'}")
    return 0 if m["xdf"] else 1


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
