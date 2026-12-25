# tepna-capture — night_bids.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A night folder's device streams → one session of a BIDS dataset (Brain Imaging Data Structure, 1.11).
#
#   sub-01/ses-20260102/beh/sub-01_ses-20260102_task-sleep_run-1_recording-PolarH10ECG130Hz_physio.tsv.gz
#
# BIDS calls a recording regularly sampled, so these rules carry the house contracts into it:
#
# 1. ABSENCE IS NULL (CLAUDE.md §∅). Each unbroken stretch of a stream is its own `run`. A gap lies
#    between two files, and no file holds an invented row.
# 2. VALIDITY TRAVELS. The spans of the RUNS sidecar go to a `physioevents` file beside the samples. A span
#    with no position is counted in the JSON sidecar. `FlaggedSpansFault` names a RUNS sidecar that does
#    not account for its stream: with it, an absent span is not a clean one.
# 3. THE HOST AXIS GOVERNS THE RATE (Clock Contract §7). `timestamp` is each sample's own time on that axis.
#    `SamplingFrequency` is the nominal rate, so a consumer that multiplies by it drifts with the device.
#    `StartTime` counts from the first exported sample of the session, on one axis for every device.
#
# Motion streams are `physio` files too: a BIDS `motion` file must be uncompressed text. No file of the
# dataset names a device serial. Only the manifest does (`source`), and `.bidsignore` lists it.
#
# Run it off the capture box or in daytime: it reads every row of every stream (no heavy job while a
# night records). It writes only under --out, never into the night folder.
from __future__ import annotations

import argparse
import datetime
import gzip
import json
import os
import re
import sys
from collections import Counter

import night_xdf as X

BIDS_VERSION = "1.11.1"
UNITS = {"mg": "thousandths of standard gravity", "dps": "degrees per second", "G": "gauss", "uV": "microvolts"}
README = """Overnight wearable recordings, exported by Tepna (night_bids.py).

Each `run` is one unbroken stretch of one stream. A gap between two runs is absent data.
Two devices of one model can record one night. The second one has `unit2` in its `recording` label.
The number counts the devices of one night, so one strap can be `unit2` in one night and have no mark in the next.
Read the time of a sample from the `timestamp` column, in seconds from the start of its run.
`SamplingFrequency` is nominal. `StartTime` places a run on the time axis of the session.
The `physioevents` files mark spans that the recorder flagged, such as a stuck sensor value.
The `acq_time` column of the scans file is local wall-clock time.

Not a medical device. Not for diagnosis.
"""


def write_json(path: str, value) -> None:
    with open(path, "wb") as fh:
        fh.write((json.dumps(value, indent=2) + "\n").encode())  # ensure_ascii: the bytes are ASCII


def write_tsv(path: str, rows) -> None:
    """A tab-separated file. A `.gz` file carries no name and no date, so equal input gives equal bytes."""
    with open(path, "wb") as raw:
        fh = gzip.GzipFile(filename="", compresslevel=6, fileobj=raw, mtime=0) if path.endswith(".gz") else raw
        for row in rows:
            fh.write(("\t".join(row) + "\n").encode())
        if fh is not raw:
            fh.close()


def alnum(text: str) -> str:
    """A BIDS label holds letters and digits only."""
    return re.sub(r"[^A-Za-z0-9]", "", text)


def column(name: str) -> tuple[str, dict]:
    """A PSL column name → (BIDS column name, its description)."""
    label, unit = X.channel(name)
    about = {"Description": f"{label}, {UNITS[unit]}" if unit in UNITS else label}
    if unit:
        about["Units"] = unit
    return "_".join(re.findall(r"[a-z0-9]+", label.lower())), about


def seconds(ms: float) -> str:
    return f"{ms / 1000:.6f}"


def unit_labels(paths) -> dict[str, str]:
    """`{device: ""}`, and `"unit2"` and up for each further device of ONE model, in name order.

    A file name starts with the model and the serial of its device. The dataset names no serial, so without a unit
    two straps of one model share one `recording` label, and their runs read as one stream with a gap."""
    out: dict[str, str] = {}
    seen: Counter = Counter()
    for device in sorted({device_of(os.path.basename(p)) for p in paths}):
        model = device.rsplit("_", 1)[0]
        seen[model] += 1
        out[device] = "" if seen[model] == 1 else f"unit{seen[model]}"
    return out


def device_of(name: str) -> str:
    """The part of a stream file name before its stamp: the model and the serial."""
    return name.rsplit("_", 2)[0]


def write_run(stem: str, s: X.Loaded, first: int, n: int, fault: str | None) -> tuple[float, dict]:
    """The samples and the flagged spans of one run. Returns its start (floating ms) and its sidecar."""
    t0 = s.t_ms[first]
    cols = [column(name) for name in s.st.names]
    text = "{:.0f}".format if s.whole else repr
    write_tsv(
        f"{stem}_physio.tsv.gz",
        ([seconds(s.t_ms[k] - t0)] + [text(c[s.idx[k]]) for c in s.st.values] for k in range(first, first + n)),
    )
    side = {
        "SamplingFrequency": s.rate,
        "StartTime": None,  # known when every stream has been read
        "Columns": ["timestamp"] + [name for name, _about in cols],
        "PhysioType": "generic",
        "ManufacturersModelName": s.model,
        "timestamp": {"Description": "sample time from the start of this run, host axis applied", "Units": "s"},
        **dict(cols),
    }
    spans = [(on, dur, label) for j, on, dur, label in s.notes if first <= j < first + n]
    if spans:
        write_tsv(f"{stem}_physioevents.tsv.gz", ([seconds(on - t0), f"{dur:.6f}", label] for on, dur, label in spans))
        write_json(
            f"{stem}_physioevents.json",
            {
                "Columns": ["onset", "duration", "trial_type"],
                "Description": "spans that the recorder flagged",
                "OnsetSource": "timestamp",
            },
        )
    unplaced = s.counts["unplaced"] + s.counts["unreadable"]
    if unplaced:
        side["FlaggedSpansWithoutPosition"] = unplaced  # of the whole stream file, not of this run
    if fault:
        side["FlaggedSpansFault"] = fault  # the spans can be missing; also of the whole stream file
    return t0, side


def export_night(night: str, out_dir: str, subject: str = "01", kinds=X.STREAMS) -> dict:
    """The stream files of one night folder → one session under out_dir, and its manifest."""
    label = os.path.basename(os.path.realpath(night))
    ses = f"sub-{subject}_ses-{alnum(label)}"
    rel = f"sub-{subject}/ses-{alnum(label)}"
    beh = os.path.join(out_dir, rel, "beh")
    if os.path.exists(os.path.join(out_dir, rel)):  # a second export must not mix with the first
        raise FileExistsError(rel)
    os.makedirs(out_dir, exist_ok=True)
    files, written = [], []
    runs: Counter = Counter()
    # Every stream kind counts here, so a run over a part of the kinds gives a device the same unit.
    units = unit_labels(X.stream_files(night, X.STREAMS))
    for path in X.stream_files(night, kinds):
        entry, s = X.load_stream(path)
        files.append(entry)
        entry["runs_written"] = []
        if s is None:
            continue
        os.makedirs(beh, exist_ok=True)
        rec = alnum(f"{s.model}{units[device_of(entry['source'])]}{s.kind}{s.rate}Hz")
        for first, n in s.kept:
            runs[rec] += 1
            name = f"{ses}_task-sleep_run-{runs[rec]}_recording-{rec}"
            t0, side = write_run(os.path.join(beh, name), s, first, n, entry["runs_fault"])
            written.append((t0, name, side))
            entry["runs_written"].append(name)
    if written:
        origin = min(t0 for t0, _name, _side in written)
        for t0, name, side in written:
            side["StartTime"] = float(seconds(t0 - origin))
            write_json(os.path.join(beh, f"{name}_physio.json"), side)
        zero = datetime.datetime(1970, 1, 1)
        scans = [
            [
                f"beh/{name}_physio.tsv.gz",
                (zero + datetime.timedelta(milliseconds=t0)).isoformat(timespec="microseconds"),
            ]
            for t0, name, _side in written
        ]
        write_tsv(os.path.join(out_dir, rel, f"{ses}_scans.tsv"), [["filename", "acq_time"], *scans])
        write_json(
            os.path.join(out_dir, "dataset_description.json"),
            {
                "Name": "Tepna overnight recordings",
                "BIDSVersion": BIDS_VERSION,
                "DatasetType": "raw",
                "GeneratedBy": [{"Name": "Tepna night_bids.py"}],
            },
        )
        with open(os.path.join(out_dir, "README"), "wb") as fh:
            fh.write(README.encode())
        with open(os.path.join(out_dir, ".bidsignore"), "wb") as fh:
            fh.write(b"NIGHT-BIDS_*.json\n")
        subjects = sorted(d for d in os.listdir(out_dir) if d.startswith("sub-"))
        write_tsv(os.path.join(out_dir, "participants.tsv"), [["participant_id"], *([d] for d in subjects)])
    manifest = {"schema": "tepna.night-bids/1", "night": label, "session": rel if written else None, "files": files}
    write_json(os.path.join(out_dir, f"NIGHT-BIDS_{ses}.json"), manifest)
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Export a night's device streams as one session of a BIDS dataset.")
    ap.add_argument("night", help="the night folder")
    ap.add_argument("--out", required=True, help="the dataset folder; a second night adds a session")
    ap.add_argument("--subject", default="01", help="the subject label, letters and digits")
    ap.add_argument(
        "--streams", type=X.E.kinds_among(X.STREAMS), default=",".join(X.STREAMS), help="stream kinds, comma-separated"
    )
    a = ap.parse_args(argv)
    if not os.path.isdir(a.night):
        print(f"night_bids: no folder {a.night}", file=sys.stderr)
        return 2
    if X.E.is_inside(a.out, a.night):
        print("night_bids: --out must not be inside the night folder", file=sys.stderr)
        return 2
    if not a.subject or alnum(a.subject) != a.subject:
        print("night_bids: --subject takes letters and digits only", file=sys.stderr)
        return 2
    try:
        m = export_night(a.night, a.out, a.subject, a.streams)
    except FileExistsError as e:
        print(f"night_bids: the session exists already: {e}", file=sys.stderr)
        return 2
    for f in m["files"]:
        print(f"{f['source']}: " + (f"REFUSED {f['refused']}" if f["refused"] else f"{len(f['runs_written'])} runs"))
    print(f"night_bids: {m['session'] or 'no stream exported'}")
    return 0 if m["session"] else 1


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
