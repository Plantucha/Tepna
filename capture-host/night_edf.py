# tepna-capture — night_edf.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A night folder's raw ECG, PPG and EEG streams → one EDF+D file per stream file. Sleep-scoring and signal
# tools (EDFbrowser, MNE, YASA) read EDF+; none of them reads the Polar-Sensor-Logger text layout.
#
# EDF has no null, so three rules carry the house contracts into it:
#
# 1. ABSENCE IS NULL (CLAUDE.md §∅). EDF+D ("discontinuous") gives every data record its own onset. An
#    unreadable row, a device-clock gap or a SEAMS row ends a run, and the next record starts at its own
#    onset. No sample is invented: a run's tail shorter than one record is DROPPED AND COUNTED in the
#    manifest, never padded.
# 2. VALIDITY TRAVELS. Each span of the stream's RUNS sidecar becomes an EDF+ annotation over the same
#    samples (`first_index`, `n_samples` are data-row positions in the stream file), so a stuck run stays
#    marked in the export. A span whose index is ABSENT is counted and named at the file start.
#    So is a sidecar that does not account for its stream (runs_sidecar.py).
# 3. THE HOST AXIS GOVERNS THE RATE (Clock Contract §7). Device stamps place the samples inside a run.
#    A record's onset is its first sample's device time plus the host-minus-device offset read off an
#    axis: one anchor a minute (the median of that minute's per-record offsets), a RUNNING MEDIAN of
#    width 21 over the anchors (never a fit), linear between anchors and flat outside them. A run with
#    fewer than three distinct record stamps is refused: it carries no second clock to read.
#    Measured on one real night: per-second anchors let BLE arrival jitter move onsets by up to 129 ms.
#
# EEG comes from the Muse Athena raw packets (`_RAW.txt`), because the recorder writes no decoded EEG file:
#
# 4. RAW COUNTS, NO UNIT. The volts of one count are not measured (MUSE-ATHENA-PROTOCOL brief §4). The
#    physical values are the 14-bit counts, the dimension field is blank, and an annotation says so.
# 5. THE PACKET HEADER GIVES THE DEVICE TIME, not the file's device column. That column unwraps a 0.268 s
#    fold and aliases across a silence. The header holds the whole time, so a silence keeps its length.
#    A stream can start on packets with a stale header. Those records form a run too short to export.
# 6. A LOST RECORD ENDS A RUN. The record index steps by 1 (modulo 256, which is 2 s), so a hole shorter
#    than 2 s is counted in samples; a longer one is a device-time gap and is counted once.
#
# Run it off the capture box or in daytime: it reads every row of every stream (no heavy job while a
# night records). It writes only under --out, never into the night folder.
from __future__ import annotations

import argparse
import bisect
import datetime
import json
import os
import re
import statistics
import struct
import sys
from array import array
from collections import Counter

import muse_athena as muse
import runs_sidecar

AXIS_WIN = 21  # as `CK_AXIS_WIN` in clock.js — running-median width in anchors, odd so the median is a sample
MIN_ANCHORS = 3  # Clock Contract §7: refuse an axis below three anchors
AXIS_BLOCK = 60  # records per host anchor: one anchor a minute, the median of that minute's offsets
RECORD_S = 1  # one-second data records: every supported rate is a whole number of samples a second
STEP_TOL = 1.5  # a device step longer than 1.5 sample periods per elapsed row is a gap
PSL_HEAD = ("Phone timestamp", "sensor timestamp [ns]")
CLOCK_COLUMNS = frozenset({"timestamp [ms]"})  # H10 ECG: device time in ms, derived from the ns column, not a signal
STREAMS = ("ECG", "PPG", "EEG")
SIGNAL = {"RAW": "EEG"}  # the file kind whose signal has another name
MUSE_HEAD = ["Phone timestamp", "sensor timestamp [ns]", "counter", "bytes", "hex"]
EEG_RATE = 256  # 128 records a second of 2 samples (MUSE-ATHENA-PROTOCOL brief §2.4)
EEG_NS = 1_000_000_000 // EEG_RATE
INDEX_RECORDS = 256  # the record index comes round here: past this step it no longer counts the loss
MAX_FOLDS = 1 << 34  # header times from here on do not fit the 64-bit device axis: a damaged header
RAW_COUNTS = "raw counts, the unit is not measured"
MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")

_STAMP = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$")
_NAME = re.compile(r"^(?P<model>.+?)_[^_]+_(?P<stamp>\d{14})_(?P<kind>[A-Z0-9]+)\.txt$")
_UNIT = re.compile(r"^(.*?)\s*\[(.*)\]$")
_PMD_RATE = re.compile(r"^# pmd stream=\S+ .*\brate=(\d+)\b")


def floating_ms(text: str) -> int | None:
    """A zone-free ISO stamp → floating wall-clock ms (Clock Contract §1), or None. Regex and
    range-checked components, never `Date.parse`-style guessing."""
    m = _STAMP.match(text)
    if m is None:
        return None
    y, mo, d, hh, mi, ss = (int(g) for g in m.groups()[:6])
    try:
        dt = datetime.datetime(y, mo, d, hh, mi, ss, tzinfo=datetime.timezone.utc)
    except ValueError:
        return None
    return int(dt.timestamp()) * 1000 + int((m.group(7) or "0").ljust(3, "0"))


def _row(fields: list[str], width: int, cols: list[int], num=int) -> tuple[int, int, list] | None:
    """(host_ms, device_ns, values of the signal columns `cols`) of one data row, or None when any of
    those fields is absent or unreadable. `num` reads one signal value and raises ValueError."""
    if len(fields) != width:
        return None
    try:
        dev = int(fields[1])
        vals = [num(fields[c]) for c in cols]
    except ValueError:
        return None
    host = floating_ms(fields[0])
    return None if host is None else (host, dev, vals)


def is_inside(out: str, night: str) -> bool:
    """`out` is the night folder or a folder in it. No export writes there: the captured bytes stay."""
    root = os.path.realpath(night)
    return os.path.commonpath([os.path.realpath(out), root]) == root


class Stream:
    """The readable rows of one stream file. `pos[i]` is row i's data-row position in the file, so an
    absent row is a jump in `pos`, never a placeholder value."""

    def __init__(self, names: list[str], code: str = "q"):
        self.names = names
        self.pos = array("q")
        self.host_ms = array("q")
        self.dev_ns = array("q")
        self.values = [array(code) for _ in names]
        self.rows = 0  # every data row the file holds, readable or not
        self.bad_bytes = 0  # the data rows with a byte that is not UTF-8: each one is an absent row
        self.no_stamp = 0  # the whole data rows with an empty device stamp: each one is an absent row


def read_stream(path: str, num=int, code: str = "q") -> Stream | None:
    """Parse a PSL-layout stream file, or None when its header is not that layout. A `#` line above
    the header (the O2Ring `# timebase=` note) is a comment, as it is between rows. A last row with no
    line end is an absent row: the cut can go through its value, and `-1` of `-1234` is still a number.
    A byte that is not UTF-8 reads as U+FFFD, so its row is absent and counted, and the night goes on.
    A row with an empty device stamp has samples but no place on the device axis. It is absent too, and
    `no_stamp` counts it, so that a reader can tell a hole of the clock from a damaged row."""
    with open(path, encoding="utf-8", errors="replace") as fh:
        head: list[str] = []
        for line in fh:  # a for, never a while: a mutant of a while condition hangs the gate
            if not line.startswith("#"):
                head = [h.strip() for h in line.split(";")]
                break
        cols = [c for c in range(2, len(head)) if head[c] not in CLOCK_COLUMNS]
        if tuple(head[:2]) != PSL_HEAD or not cols:  # an empty file leaves head empty
            return None
        st = Stream([head[c] for c in cols], code)
        for line in fh:
            if line.startswith("#"):
                continue
            st.bad_bytes += "\ufffd" in line
            whole = line.endswith("\n")
            fields = line.split(";")
            got = _row(fields, len(head), cols, num) if whole else None  # int() reads past the line end
            st.no_stamp += whole and len(fields) == len(head) and not fields[1].strip()
            if got is not None:
                st.pos.append(st.rows)
                st.host_ms.append(got[0])
                st.dev_ns.append(got[1])
                for col, v in zip(st.values, got[2]):
                    col.append(v)
            st.rows += 1
    return st


def _muse_row(line: str) -> tuple[int, muse.Packet] | str:
    """(host_ms, packet) of one raw row, or the reason of its refusal."""
    f = line.split(";")
    if len(f) != len(MUSE_HEAD) or not line.endswith("\n"):  # with no line end the payload can be cut
        return "row"
    host = floating_ms(f[0])
    try:
        pkt, why = muse.tokenise(bytes.fromhex(f[4]))
    except ValueError:
        return "row"
    if host is None:
        return "row"
    return why or "row" if pkt is None else (host, pkt)


def eeg_names() -> list[str]:
    """The electrodes in packing order, short enough for the 16 characters of an EDF label. A channel
    that is not identified keeps its wire number."""
    known = [n.replace("left-", "L ").replace("right-", "R ") for n in muse.EEG_ELECTRODES]
    return known + [f"ch {i}" for i in range(len(known), muse.EEG_CHANNELS)]


def read_muse_eeg(path: str, seams: set[int]) -> tuple[Stream, Counter, set[int]] | None:
    """The EEG samples of a Muse raw-packet file, the packet tally, and the positions where a
    run ends: at a SEAMS row (`seams` holds packet rows), and at a time step that the record index does
    not account for. None when the header is not that layout. A row with a byte that is not UTF-8 is
    refused and counted, as in `read_stream`."""
    st = Stream(eeg_names(), "h")
    tally: Counter = Counter(rows=0)
    breaks: set[int] = set()
    last: tuple[int, int] | None = None  # (index, device ns) of the last record
    with open(path, encoding="utf-8", errors="replace") as fh:
        if [h.strip() for h in fh.readline().split(";")] != MUSE_HEAD:
            return None
        for line in fh:
            if line.startswith("#"):
                continue
            if tally["rows"] in seams:
                breaks.add(st.rows)
            tally["rows"] += 1
            st.bad_bytes += "\ufffd" in line
            got = _muse_row(line)
            if isinstance(got, str):
                tally[f"refused-{got}"] += 1
                continue
            host, pkt = got
            folds = muse.header_folds(pkt)
            for rec in pkt.records:
                samples = muse.eeg_samples(rec)
                if samples is None:
                    continue
                if not 0 < folds < MAX_FOLDS:
                    tally["no-device-time"] += 1
                    continue
                now = (rec.index, folds * muse.WRAP_NS + muse.signed_tick(rec.tick) * muse.NS_PER_TICK)
                if now == last:
                    tally["repeated"] += 1
                    continue
                if last is not None:
                    step = round((now[1] - last[1]) / (muse.EEG_SAMPLES * EEG_NS))  # in records
                    lost = muse.lost_between(last[0], now[0])
                    if step == lost + 1:
                        st.rows += lost * muse.EEG_SAMPLES
                    else:  # the index and the clock disagree: the run ends, and no loss is claimed
                        breaks.add(st.rows)
                        inside = 0 < step <= INDEX_RECORDS
                        tally["index-time-mismatch" if inside else "device-time-gap"] += 1
                last = now
                for back, sample in zip((EEG_NS, 0), samples):  # the record tick is its last sample
                    st.pos.append(st.rows)
                    st.host_ms.append(host)
                    st.dev_ns.append(now[1] - back)
                    for col, v in zip(st.values, sample):
                        col.append(v)
                    st.rows += 1
    return st, tally, breaks


def split_runs(pos, dev_ns, rate: int, seams: set[int]) -> list[tuple[int, int]]:
    """[(first, end)) index ranges of rows that form one continuous stretch of signal.

    A run ends at an absent row, at a SEAMS row, on a device step backwards, or on a step longer than
    STEP_TOL periods per row since the last distinct stamp. A stream that stamps a whole frame with
    one value (Muse motion: three rows a stamp) repeats a stamp for at most one second of rows."""
    tol_ns = STEP_TOL * 1e9 / rate
    out: list[tuple[int, int]] = []
    start = last_distinct = 0
    for i in range(1, len(pos)):
        step = dev_ns[i] - dev_ns[i - 1]
        since = i - last_distinct
        fits = step <= since * tol_ns and (step > 0 or step == 0 and since < rate)
        cont = fits and pos[i] == pos[i - 1] + 1 and pos[i] not in seams
        if not cont:
            out.append((start, i))
            start = i
        if step or not cont:
            last_distinct = i
    if len(pos):
        out.append((start, len(pos)))
    return out


def running_median(vals: list[float], width: int = AXIS_WIN) -> list[float]:
    """The centred running median, its window clipped at the ends (flat outside the anchors)."""
    h = width // 2
    return [statistics.median(vals[max(0, i - h) : i + h + 1]) for i in range(len(vals))]


def axis_offsets(dev_ms, offs, block: int = AXIS_BLOCK, width: int = AXIS_WIN, at=None) -> list[float]:
    """The smoothed host-minus-device offset at each record, or at each device time of `at`. `dev_ms`
    rises within a run."""
    cuts = range(0, len(offs), block)
    xs = [statistics.median(dev_ms[k : k + block]) for k in cuts]
    ys = running_median([statistics.median(offs[k : k + block]) for k in cuts], width)
    out = []
    for x in dev_ms if at is None else at:
        j = bisect.bisect_right(xs, x)
        if j == 0 or j == len(xs):
            out.append(ys[min(j, len(ys) - 1)])
        else:
            out.append(ys[j - 1] + (ys[j] - ys[j - 1]) * (x - xs[j - 1]) / (xs[j] - xs[j - 1]))
    return out


def plan_records(st: Stream, runs, spr: int) -> tuple[list[int], list[float], Counter]:
    """The first-row index and floating onset (ms) of every whole record, and the samples dropped.

    Two runs never share a time. Until a run keeps its first record, a record that starts more than
    half a sample before the last kept record ends is dropped as `out-of-order`. Inside a run the
    smoothed axis can make two records overlap a little. Those records stay, and the manifest gives
    the largest overlap (`overlap_ms`). A record inside a run is dropped only when it does not start
    later than the record before it."""
    half_ms = RECORD_S * 1000 / spr / 2  # half a sample; the record length over its samples, halved
    starts: list[int] = []
    onsets: list[float] = []
    dropped: Counter = Counter()
    for a, b in runs:
        firsts = list(range(a, b - spr + 1, spr))
        if len({st.dev_ns[i] for i in firsts}) < MIN_ANCHORS:
            dropped["under-3-anchors"] += b - a
            continue
        dropped["short-tail"] += (b - a) - len(firsts) * spr
        dev_ms = [st.dev_ns[i] / 1e6 for i in firsts]
        offs = axis_offsets(dev_ms, [st.host_ms[i] - d for i, d in zip(firsts, dev_ms)])
        kept = len(starts)
        for i, off in zip(firsts, offs):
            onset = st.dev_ns[i] / 1e6 + off
            floor = onsets[-1] + (RECORD_S * 1000 - half_ms if len(starts) == kept else 0) if onsets else None
            if floor is not None and onset <= floor:
                dropped["out-of-order"] += spr
                continue
            starts.append(i)
            onsets.append(onset)
    return starts, onsets, dropped


def run_breaks(starts, runs) -> set[int]:
    """The numbers of the records that start a run. A run ends at a gap, so no mark goes over one."""
    firsts = {a for a, _b in runs}
    return {j for j, i in enumerate(starts) if i in firsts}


def overlap_ms(onsets, breaks: set[int]) -> float | None:
    """The largest overlap (ms) of a record with the record before it inside one run, or None when no
    run has two records. Two runs do not overlap (`plan_records`)."""
    over = [onsets[j - 1] + RECORD_S * 1000 - onsets[j] for j in range(1, len(onsets)) if j not in breaks]
    return round(max(0.0, *over), 3) if over else None


def read_seams(path: str) -> set[int]:
    """The data-row positions a SEAMS sidecar names, or an empty set when there is no sidecar."""
    if not os.path.exists(path):
        return set()
    out: set[int] = set()
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            f = line.split(";")
            if len(f) > 1 and f[1].strip().isdigit():
                out.add(int(f[1]))
    return out


def read_rate(base: str) -> int | None:
    """The negotiated rate: the acquisition evidence first, then the SEAMS `# pmd` line."""
    try:
        with open(base + ".txt.meta.json", encoding="utf-8") as fh:
            hz = json.load(fh)["acquisition_evidence"]["provenance"]["negotiated_hz"]
        if isinstance(hz, int) and hz > 0:
            return hz
    except (OSError, ValueError, KeyError, TypeError):  # absent or malformed meta: fall through to SEAMS
        pass
    if os.path.exists(base + "SEAMS.txt"):
        with open(base + "SEAMS.txt", encoding="utf-8") as fh:
            for line in fh:
                m = _PMD_RATE.match(line)
                if m and int(m.group(1)) > 0:
                    return int(m.group(1))
    return None


def runs_annotations(path: str, st: Stream, starts, onsets, spr: int, rate: int, breaks: set[int]):
    """RUNS spans → ([(record, onset_ms, duration_s, label)], counts). A span over no exported sample
    is counted, not annotated: those samples are not in the file.

    A span gets one mark for each unbroken stretch of its exported samples, and each mark lasts as
    long as its own samples. A stretch ends where a run starts (record numbers in `breaks`) and where
    a record is not exported. So a span that goes over a gap marks the samples on both sides, and
    no mark covers the gap. `annotated` counts the spans, not the marks."""
    out: list[tuple[int, float, float, str]] = []
    counts: Counter = Counter()
    if not os.path.exists(path):
        return out, counts
    with open(path, encoding="utf-8") as fh:
        rows = [ln.split(";") for ln in fh if not ln.startswith("#")]
    for f in rows[1:]:
        if len(f) < 8 or not f[4].isdigit():
            counts["unreadable"] += 1
            continue
        rule = f[7].strip()
        if rule.startswith("counter-"):  # a Muse packet counter in `first_index`, not a row position
            counts[rule] += 1
            continue
        if not f[3].isdigit():
            counts["unplaced"] += 1
            continue
        first, n = int(f[3]), int(f[4])
        ga, gb = bisect.bisect_left(st.pos, first), bisect.bisect_left(st.pos, first + n)
        j = bisect.bisect_right(starts, ga) - 1
        if j < 0 or ga >= starts[j] + spr:
            j += 1
        marks: list[list[int]] = []  # [record, first row, end row] of each unbroken stretch
        for r in range(j, bisect.bisect_left(starts, gb)):
            lo, hi = max(ga, starts[r]), min(gb, starts[r] + spr)
            if marks and r not in breaks and starts[r] == marks[-1][2]:
                marks[-1][2] = hi
            else:
                marks.append([r, lo, hi])
        if not marks:
            counts["not-exported"] += 1
            continue
        for r, lo, hi in marks:
            out.append((r, onsets[r] + (lo - starts[r]) * 1000.0 / rate, (hi - lo) / rate, f"{rule}-run"))
        counts["annotated"] += 1
    return out, counts


def _fit(value, width: int) -> bytes:
    """One EDF header field. Overlong is an error, never a silent truncation."""
    raw = str(value).encode("ascii")
    if len(raw) > width:
        raise ValueError(f"EDF field {value!r} is longer than {width}")
    return raw + b" " * (width - len(raw))


def scale(vals) -> tuple[int, int, float]:
    """(physical min, physical max, quantum) for int16. A span within 65 535 maps one-to-one."""
    lo, hi = min(vals), max(vals)
    if hi - lo < 65536:
        return lo, lo + 65535, 1.0
    return lo, hi, (hi - lo) / 65535


def _tal(onset_s: float, duration_s: float | None = None, label: str = "") -> bytes:
    dur = "" if duration_s is None else f"\x15{duration_s:.4f}"
    return f"+{onset_s:.4f}{dur}\x14{label}\x14\x00".encode("utf-8")


def write_edf(out_path: str, st: Stream, kind: str, model: str, rate: int, starts, onsets, notes, file_notes):
    """Write the EDF+D file atomically (.part, then rename). Returns the per-channel quanta."""
    spr = rate * RECORD_S
    t0 = onsets[0] // 1000 * 1000
    when = datetime.datetime.fromtimestamp(t0 / 1000, datetime.timezone.utc)  # getUTC* (§5)
    per_rec: list[list[bytes]] = [[] for _ in starts]
    for j, on, dur, label in notes:
        per_rec[j].append(_tal((on - t0) / 1000, dur, label))
    per_rec[0][:0] = [_tal((onsets[0] - t0) / 1000, None, n) for n in file_notes]
    tal = [_tal((on - t0) / 1000) + b"".join(extra) for on, extra in zip(onsets, per_rec)]
    ann_spr = (max(len(t) for t in tal) + 1) // 2
    scales = [scale([col[i + k] for i in starts for k in range(spr)]) for col in st.values]
    sigs = []
    for name, (pmin, pmax, _q) in zip(st.names, scales):
        m = _UNIT.match(name)
        label, dim = (m.group(1), m.group(2)) if m else (name, "")
        sigs.append((f"{kind} {label}"[:16], model, dim, pmin, pmax, -32768, 32767, spr))
    sigs.append(("EDF Annotations", "", "", -1, 1, -32768, 32767, ann_spr))
    rid = f"Startdate {when.day:02d}-{MONTHS[when.month - 1]}-{when.year} X X {model}"
    hdr = b"".join(
        [
            _fit(0, 8),
            _fit("X X X X", 80),
            _fit(rid, 80),
            _fit(when.strftime("%d.%m.%y"), 8),
            _fit(when.strftime("%H.%M.%S"), 8),
            _fit(256 * (len(sigs) + 1), 8),
            _fit("EDF+D", 44),
            _fit(len(starts), 8),
            _fit(RECORD_S, 8),
            _fit(len(sigs), 4),
        ]
        + [_fit(s[c], w) for c, w in ((0, 16), (1, 80), (2, 8), (3, 8), (4, 8), (5, 8), (6, 8)) for s in sigs]
        + [_fit("", 80) for _ in sigs]
        + [_fit(s[7], 8) for s in sigs]
        + [_fit("", 32) for _ in sigs]
    )
    part = out_path + ".part"
    with open(part, "wb") as fh:
        fh.write(hdr)
        for j, i in enumerate(starts):
            for col, (pmin, pmax, _q) in zip(st.values, scales):
                span = pmax - pmin
                fh.write(
                    struct.pack(f"<{spr}h", *(round((col[i + k] - pmin) * 65535 / span) - 32768 for k in range(spr)))
                )
            fh.write(tal[j].ljust(ann_spr * 2, b"\x00"))
    os.replace(part, out_path)
    return [q for _lo, _hi, q in scales]


def export_file(path: str, out_dir: str) -> dict:
    """One stream file → one EDF+D, and its manifest entry. A refusal names its reason."""
    name = os.path.basename(path)
    entry: dict = {"source": name, "edf": None, "refused": None}
    m = _NAME.match(name)
    base = path[: -len(".txt")]
    seams = read_seams(base + "SEAMS.txt")
    if m is not None and m.group("kind") in SIGNAL:
        return _export_eeg(path, out_dir, entry, m, base, seams)
    st = read_stream(path)
    if m is None or st is None:
        entry["refused"] = "empty" if os.path.getsize(path) == 0 else "not-psl-layout"
        return entry
    entry["bad_byte_rows"] = st.bad_bytes
    entry["no_device_stamp_rows"] = st.no_stamp
    if len(set(st.dev_ns)) < MIN_ANCHORS:
        entry["refused"] = "no-device-clock"  # one constant device stamp (O2Ring writes 0): no second clock
        return entry
    rate = read_rate(base)
    if rate is None:
        entry["refused"] = "rate-unknown"
        return entry
    fault = runs_sidecar.fault(base + "RUNS.txt", st.rows)
    return _export_stream(st, out_dir, entry, m, base, rate, seams, fault)


def _export_eeg(path: str, out_dir: str, entry: dict, m: re.Match, base: str, seams: set[int]) -> dict:
    """The EEG of one Muse raw-packet file."""
    got = read_muse_eeg(path, seams)
    if got is None:
        entry["refused"] = "empty" if os.path.getsize(path) == 0 else "not-muse-raw"
        return entry
    st, tally, breaks = got
    entry["bad_byte_rows"] = st.bad_bytes
    entry["packets"] = dict(sorted(tally.items()))
    if not st.rows:
        entry["refused"] = "no-eeg-record"  # a preset without EEG, or no packet that reads
        return entry
    entry["unit"] = RAW_COUNTS
    fault = runs_sidecar.counter_fault(base + "RUNS.txt", tally["rows"])
    return _export_stream(st, out_dir, entry, m, base, EEG_RATE, breaks, fault, [RAW_COUNTS])


def _export_stream(
    st: Stream,
    out_dir: str,
    entry: dict,
    m: re.Match,
    base: str,
    rate: int,
    seams: set[int],
    fault: str | None,
    notes_at_start=(),
) -> dict:
    """The records of one parsed stream → its EDF+D file, and the rest of the manifest entry."""
    kind = SIGNAL.get(m.group("kind"), m.group("kind"))
    runs = split_runs(st.pos, st.dev_ns, rate, seams)
    spr = rate * RECORD_S
    starts, onsets, dropped = plan_records(st, runs, spr)
    dropped["absent-row"] = st.rows - len(st.pos)
    entry.update(rate=rate, rows=st.rows, runs=len(runs), records=len(starts), dropped=dict(sorted(dropped.items())))
    if not starts:
        entry["refused"] = "no-whole-record"
        return entry
    breaks = run_breaks(starts, runs)
    entry["overlap_ms"] = overlap_ms(onsets, breaks)
    notes, counts = runs_annotations(base + "RUNS.txt", st, starts, onsets, spr, rate, breaks)
    file_notes = [*notes_at_start] + [f"runs-{k} n={counts[k]}" for k in ("unplaced", "unreadable") if counts[k]]
    if fault:
        file_notes.append(f"runs-sidecar {fault}")
    out = os.path.join(out_dir, os.path.basename(base)[: -len(m.group("kind"))] + kind + ".edf")
    try:
        quanta = write_edf(out, st, kind, m.group("model"), rate, starts, onsets, notes, file_notes)
    except ValueError as exc:
        entry["refused"] = f"header-field: {exc}"
        return entry
    entry.update(edf=os.path.basename(out), runs_sidecar=dict(sorted(counts.items())), runs_fault=fault)
    entry["lossy"] = {n: q for n, q in zip(st.names, quanta) if q != 1.0}
    return entry


def export_night(night: str, out_dir: str, kinds=STREAMS) -> dict:
    """Every ECG, PPG and EEG stream file of one night folder → EDF+D files and NIGHT-EDF.json under out_dir."""
    os.makedirs(out_dir, exist_ok=True)
    names = sorted(
        n for n in os.listdir(night) if (m := _NAME.match(n)) and SIGNAL.get(m.group("kind"), m.group("kind")) in kinds
    )
    manifest = {
        "schema": "tepna.night-edf/1",
        "night": os.path.basename(os.path.normpath(night)),
        "files": [export_file(os.path.join(night, n), out_dir) for n in names],
    }
    with open(os.path.join(out_dir, "NIGHT-EDF.json"), "wb") as fh:
        fh.write((json.dumps(manifest, indent=2) + "\n").encode())  # ensure_ascii: the bytes are ASCII
    return manifest


def kinds_among(known: tuple[str, ...]):
    """The `type` of a `--streams` option: a comma-separated text → its kinds, all of them in `known`.

    A kind that the tool does not know is refused by name. If it only selected no file, a wrong letter
    would read as a stream that the night did not record. `night_xdf` and `night_bids` use it too."""

    def kinds(text: str) -> tuple[str, ...]:
        asked = tuple(part.strip() for part in text.split(","))
        unknown = [kind for kind in asked if kind not in known]
        if unknown:
            named = ", ".join(repr(kind) for kind in unknown)
            raise argparse.ArgumentTypeError(f"unknown stream kind {named} (known: {', '.join(known)})")
        return asked

    return kinds


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Export a night's ECG, PPG and EEG streams as EDF+D files.")
    ap.add_argument("night", help="the night folder")
    ap.add_argument("--out", required=True, help="the output folder (never the night folder)")
    ap.add_argument(
        "--streams", type=kinds_among(STREAMS), default=",".join(STREAMS), help="stream kinds, comma-separated"
    )
    a = ap.parse_args(argv)
    if not os.path.isdir(a.night):
        print(f"night_edf: no folder {a.night}", file=sys.stderr)
        return 2
    if is_inside(a.out, a.night):
        print("night_edf: --out must not be inside the night folder", file=sys.stderr)
        return 2
    m = export_night(a.night, a.out, a.streams)
    for f in m["files"]:
        print(f"{f['source']}: {f['edf'] or 'REFUSED ' + str(f['refused'])}")
    done = sum(f["edf"] is not None for f in m["files"])
    print(f"night_edf: {done} of {len(m['files'])} stream files exported")
    return 0 if done else 1  # as night_xdf and night_bids: a night with no export is not a success


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
