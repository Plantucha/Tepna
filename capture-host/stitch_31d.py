# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""stitch_31d — stitch the last 31 solid nights' inputs per fused tool.

When a new solid-night PASS verdict lands, this module concatenates the input
files for each fused tool across the last 31 solid nights into
`<stitched_dir>/<tool>/`. Missing nights (not solid, no data) produce NULL gap
marker rows — never zero-filled. A zero is measured data; a gap is absent data,
and the two must never be confused (absence contract).

Each tool gets:
  - one concatenated file per input type (header from first file, data rows appended),
    from EVERY matching file of a night in start order: a reconnect starts a new file
  - a MANIFEST.json listing contributing nights and null-gap nights, each file read with
    its row count and its leading `#` lines, and each loss with its reason

The stitched output feeds the server-side 31-day compute; the browser never
sees the raw multi-GB concatenation.
"""

from __future__ import annotations

import contextlib
import fnmatch
import json
import logging
import math
import os
import pathlib
import re
from bisect import bisect_left
from collections.abc import Iterator
from typing import Any

import writers

log = logging.getLogger("tepna-capture")

TOOL = "capture-host/stitch_31d.py"
VERDICT_NAME = "SOLID-VERDICT.json"
MANIFEST_NAME = "MANIFEST.json"
VERDICT_OUT_NAME = "STITCH-VERDICT.json"

# ONE SOURCE FOR THE DERIVED TREE'S PATH. The writer (`qc_child`) held `/srv/tepna/stitched` as a
# literal while the monitor (`webmon`) built `<root>/stitched` from the config, so a box with a
# non-default `root` stitched into one tree and served another. Both now ask here.
STITCHED_SUBDIR = "stitched"

#: The config key that moves the derived tree, as a path from the config root. Named ONCE: the writer,
#: the monitor and the disk card all read it, and a key name copied into three modules is the same
#: drift the comment above records.
STITCH_DIR_KEY = ("qc", "stitch_dir")


def stitch_dir(root: str, configured: "str | None" = None) -> str:
    """The derived 31-day tree for a box whose data root is `root`.

    `configured` is the `qc.stitch_dir` value. Empty or absent gives `<root>/stitched`, which is what
    every box ran before the key existed. An ABSOLUTE value stands, because `os.path.join` drops the
    root in front of an absolute second part. That is the whole point of the key: this tree held 35 GB
    of a 233 GB volume beside 79 GB of captures (row
    2026-12-10-no-policy-covers-the-derived-stitched-tree), and derived output can sit on another disk.

    A RELATIVE value resolves against the BOX ROOT, never the process cwd — the rule of
    `capture.resolve_spool_root`, for its measured reason: a relative data path once resolved against a
    daemon's working directory and wrote real therapy rounds into the /opt checkout. A daemon's cwd is
    an accident of its unit file, so no data path may read it.

    🔴 AN EXPLICIT `os.path.isabs` BRANCH HERE WAS UNKILLABLE, and the diff-scoped mutation gate named
    it on PR 7610 as `x_stitch_dir__mutmut_6`. The join answers an absolute `configured` with
    `configured` itself, so the branch chose between one value and the same value. The three sibling
    resolvers in `capture.py` carry that shape too; they sit outside this diff, so no mutant judged
    them. The test below pins the absolute case on the join rather than on a branch."""
    if not configured:
        return os.path.join(root, STITCHED_SUBDIR)
    return os.path.join(root, configured)


def stitch_dir_from_cfg(cfg: "dict | None", root: str) -> str:
    """`stitch_dir` with `configured` read out of the capture config, over `STITCH_DIR_KEY`.

    A config that is absent, or that carries no `qc` mapping, or whose `qc.stitch_dir` is not a string,
    answers the default — never a crash on a box whose config predates the key."""
    section: Any = cfg
    for part in STITCH_DIR_KEY:
        section = section.get(part) if isinstance(section, dict) else None
    return stitch_dir(root, section if isinstance(section, str) else None)


def _write_json(path: str, obj: Any, indent: int | None = None) -> None:
    """Publish one JSON record by rename, as each output already does.

    WXT-13 (Shrike 845 F1): the manifest, the sidecars, the key and the run verdict used `open(path,
    "w")`, which truncates the old record first. A reader between the truncate and the last byte read a
    partial document, and the runner reads both per-tool records. A failed dump removes its `.tmp` and
    raises again, so the old record stands whole."""
    tmp = path + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(obj, fh, indent=indent)
            fh.write("\n")
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise


GAP_MARKER = "#GAP"

#: Fused tools and their input file glob patterns (from nights_index.DERIVED,
#: extended with the PAT pairwise legs the owner ordered 2026-10-17).
TOOLS: dict[str, tuple[str, ...]] = {
    "3corner": (
        "Polar_H10_*_HR.txt",
        "Polar_VeritySense_*_PPG.txt",
        "Wellue_O2Ring-S_*_SPO2.csv",
    ),
    "3corner_fused": (
        "Polar_H10_*_HR.txt",
        "Polar_VeritySense_*_PPG.txt",
        "Wellue_O2Ring-S_*_SPO2.csv",
    ),
    "pat_h10_verity": (
        "Polar_H10_*_ECG.txt",
        "Polar_VeritySense_*_PPG.txt",
    ),
    "pat_h10_o2ring": (
        "Polar_H10_*_ECG.txt",
        "Wellue_O2Ring-S_*_PPG.txt",
    ),
    "pat_verity_o2ring": (
        "Polar_VeritySense_*_PPG.txt",
        "Wellue_O2Ring-S_*_PPG.txt",
    ),
    "pat_fused": (
        "Polar_H10_*_ECG.txt",
        "Polar_VeritySense_*_PPG.txt",
        "Wellue_O2Ring-S_*_PPG.txt",
    ),
}


def _verdict_status(night_dir: str) -> str | None:
    """Read a night's SOLID-VERDICT.json status, or None if absent/unreadable."""
    path = os.path.join(night_dir, VERDICT_NAME)
    try:
        with open(path, encoding="utf-8") as fh:
            obj = json.load(fh)
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return None
    # A list or a bare word is JSON too. It holds no status, and it must not stop the stitch of 31 nights.
    status = obj.get("status") if isinstance(obj, dict) else None
    return status if isinstance(status, str) else None


SIDECARS_NAME = "SIDECARS.json"


def _clock_note(row: dict[str, str]) -> dict[str, Any] | None:
    """The clock note of one CLOCKSYNC.csv row, or None when the row names no device or states no skew."""
    if not row.get("device") or not row.get("skew_sec"):
        return None
    event = row.get("event") or None
    if event == "unreadable":
        return {"event": event, "skew_sec": None}
    try:
        skew = float(row["skew_sec"])
    except ValueError:
        return None  # not a number: absent, not zero
    return {"event": event, "skew_sec": skew} if math.isfinite(skew) else None


def collect_sidecars(night_dir: str) -> dict[str, Any]:
    """Collect the clock notes and the wear intervals of one night.

    A file that is absent gives an empty dict, never a made-up value (absence contract).

    A clock note is the LAST row of CLOCKSYNC.csv that states a skew for a device: `{event, skew_sec}`. It
    is a record of the clock INSIDE the device. Each stitched row has a host stamp, so no reader shifts a
    stamp by it. The event tells an error before a repair (`resynced`) from one that stayed
    (`uncorrectable`). An `unreadable` clock gave no usable value, so its `skew_sec` is None.
    """
    sidecars: dict[str, Any] = {"clock_notes": {}, "wear": {}}

    # CLOCKSYNC.csv: Phone timestamp;device;address;event;skew_sec;detail
    cpath = os.path.join(night_dir, "CLOCKSYNC.csv")
    try:
        with open(cpath, encoding="utf-8", errors="replace") as fh:
            # Column names are stripped, so a CRLF header still finds its last column.
            cols = [c.strip() for c in fh.readline().split(";")]
            for line in fh:
                # A torn row has fewer cells than names: the names without a cell stay out of the row.
                cells = [c.strip() for c in line.split(";")]
                row = {name: cells[i] for i, name in enumerate(cols) if i < len(cells)}
                note = _clock_note(row)
                if note is not None:
                    sidecars["clock_notes"][row["device"]] = note
    except OSError:
        pass  # no clock record: no notes

    # LOSS-AUDIT.json: per-device wear intervals and gap accounting.
    apath = os.path.join(night_dir, "LOSS-AUDIT.json")
    try:
        with open(apath, encoding="utf-8") as fh:
            audit = json.load(fh)
        devices = audit.get("devices") if isinstance(audit, dict) else None
        if isinstance(devices, dict):
            for dev_name, info in devices.items():
                if not isinstance(info, dict):
                    continue
                wear: dict[str, Any] = {}
                # Copy the fields the runner needs; absent keys stay absent.
                for key in (
                    "span_min",
                    "gap_cut_s",
                    "fragments",
                    "boundary_gaps",
                    "unwitnessed_min",
                    "lost_min",
                    "by_cause",
                    "wear_start",
                    "wear_end",
                ):
                    if key in info:
                        wear[key] = info[key]
                sidecars["wear"][dev_name] = wear
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        pass  # no audit: wear stays absent

    return sidecars


def _night_dirs(captures_dir: str) -> list[str]:
    """Every night directory name (YYYY-MM-DD) under `captures_dir`, oldest first, whatever its verdict."""
    try:
        entries = sorted(os.listdir(captures_dir))
    except OSError:
        return []
    nights: list[str] = []
    for name in entries:
        # Night dirs are YYYY-MM-DD; skip anything else.
        if len(name) != 10 or name[4] != "-" or name[7] != "-":
            continue
        if os.path.isdir(os.path.join(captures_dir, name)):
            nights.append(name)
    return nights


def solid_nights(captures_dir: str, max_nights: int = 31) -> list[str]:
    """Return the last `max_nights` night directory names with a PASS verdict.

    Sorted oldest-first. Nights without a readable PASS verdict are excluded —
    they become null gaps in the stitch, not silent inclusions.
    """
    solid = [n for n in _night_dirs(captures_dir) if _verdict_status(os.path.join(captures_dir, n)) == "PASS"]
    return solid[-max_nights:]


#: The first cell of a row: `YYYY-MM-DDTHH:MM:SS[.mmm]`, or the O2Ring CSV's `HH:MM:SS DD/MM/YYYY`.
_ISO_STAMP = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?")
_DMY_STAMP = re.compile(r"(\d\d:\d\d:\d\d) (\d\d)/(\d\d)/(\d{4})")


def _row_stamp(line: str, delimiter: str) -> str | None:
    """The stamp of a row as sortable ISO text, or None when its first cell holds neither format."""
    cell = line.partition(delimiter)[0].strip()
    if _ISO_STAMP.fullmatch(cell):
        return cell
    m = _DMY_STAMP.fullmatch(cell)
    return f"{m[4]}-{m[3]}-{m[2]}T{m[1]}" if m else None


def _overlaps(first: str | None, ended: list[str | None]) -> bool | None:
    """True when a file starts before the latest end of the files before it. None = a stamp was not readable."""
    if not ended:
        return False
    if first is None:
        return None
    known = [end for end in ended if end is not None]
    if any(first < end for end in known):
        return True
    return False if len(known) == len(ended) else None


def _find_inputs(night_dir: str, pattern: str) -> list[str]:
    """Every file in `night_dir` matching `pattern`, in the order of the start stamp in the name.

    Name order alone sorts by device identity first, so a night with a replaced strap came out of time
    order (Lark #20013 L4). `writers.file_start_stamp` reads the two stamp layouts, the 14 digits of this
    host and the split form of Polar Sensor Logger, and gives one form (Tern #20045). A name with no
    stamp goes first, and names decide a tie.

    U26-1 (Dipper #19455): this returned the first match only. A night with a reconnect holds one file
    for each connection, so the rest of the night was dropped while the manifest said it contributed."""
    try:
        names = sorted(os.listdir(night_dir), key=lambda n: (writers.file_start_stamp(n) or "", n))
    except OSError:
        return []
    return [os.path.join(night_dir, name) for name in names if fnmatch.fnmatch(name, pattern)]


def _detect_delimiter(header: str) -> str:
    """Detect `;` vs `,` delimiter from a header line: the more frequent one wins, `;` on a tie."""
    return ";" if header.count(";") >= header.count(",") else ","


def _gap_row(ncols: int, delimiter: str, night: str) -> str:
    """Build a null gap marker row: marker in column 0, empty (null) elsewhere.

    Never zeros — a zero is measured data, a gap is absent data.
    """
    cells = [f"{GAP_MARKER}:{night}"] + [""] * (ncols - 1)
    return delimiter.join(cells) + "\n"


#: Beside each tool's outputs: what the last stitch read, and the manifest it wrote. A stitch whose
#: inputs have not moved since is skipped. Measured on vigil 2026-10-19: every PASS verdict rewrote
#: all six tools, 19 GB, even when the re-judged night was already solid and the set had not changed.
KEY_NAME = "STITCH-KEY.json"


def _sources(
    captures_dir: str, patterns: tuple[str, ...], nights: list[str], not_solid: tuple[str, ...] = ()
) -> dict[str, list]:
    """`{pattern: [[night, [[name, size, mtime_ns], ...]] | [night, None], ...]}` — what a stitch would read.

    `[night, None]` is a night without a PASS verdict: it is a gap whatever files it holds. A file that
    is gone before its stat carries a null size and time. Stats only, never the data, so a skipped
    stitch costs a directory listing per night."""
    out: dict[str, list] = {}
    for pattern in patterns:
        rows: list = [[night, None] for night in not_solid]
        for night in nights:
            files: list = []
            for src in _find_inputs(os.path.join(captures_dir, night), pattern):
                try:
                    st = os.stat(src)
                    files.append([os.path.basename(src), st.st_size, st.st_mtime_ns])
                except OSError:
                    files.append([os.path.basename(src), None, None])
            rows.append([night, files])
        out[pattern] = rows
    return out


def _stored(tool_dir: str, sources: dict[str, list], patterns: tuple[str, ...]) -> dict[str, Any] | None:
    """The manifest the last stitch wrote, when it read exactly `sources` and every output is still there."""
    try:
        with open(os.path.join(tool_dir, KEY_NAME), encoding="utf-8") as fh:
            key = json.load(fh)
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return None
    if not isinstance(key, dict) or key.get("sources") != sources:
        return None
    for pattern in patterns:
        if not os.path.exists(os.path.join(tool_dir, pattern.replace("*", "STITCHED"))):
            return None
    manifest = key.get("manifest")
    return manifest if isinstance(manifest, dict) else None


class _LostFile(Exception):
    """A file that gives no rows to the stitch. The argument is the reason the manifest states."""


def _open_source(path: str) -> Any:
    """The open source file. An OSError is a `_LostFile("unreadable")`, here and in the two readers below.

    🔴 A READ ERROR AND A WRITE ERROR ARE BOTH `OSError` (Tern #23579, S2). One `except OSError` around the
    two took a full output disk for a bad source file: the night became a gap, the key kept that result,
    and no later run looked again. So only the calls that touch the source convert the error."""
    try:
        return open(path, encoding="utf-8", errors="replace")
    except OSError as exc:
        raise _LostFile("unreadable") from exc


def _rows(fh: Any) -> Iterator[str]:
    """The lines of an open source from where it stands. An error in the body of the caller never comes here."""
    try:
        yield from fh
    except OSError as exc:
        raise _LostFile("unreadable") from exc


def _read_header(fh: Any) -> tuple[list[str], str]:
    """`(comments, header)` of an open stream: the leading `#` lines, then the column-name line.

    The ring PPG opens with `# timebase=…` BEFORE its column names (`writers.py`). Read as the header,
    that line left the stitched file with no column names on line 0 and with one column-name line
    among the data of every night."""
    comments: list[str] = []
    try:
        for line in iter(fh.readline, ""):
            if not line.startswith("#"):
                return comments, line.rstrip("\n")
            comments.append(line.rstrip("\n"))
    except OSError as exc:
        raise _LostFile("unreadable") from exc
    raise _LostFile("empty")


@contextlib.contextmanager
def _output(tmp_path: str) -> Iterator[Any]:
    """The temporary output, open for writing. A stitch that ends early leaves none: a partial file of some
    GB on a full disk keeps the disk full."""
    try:
        with open(tmp_path, "w", encoding="utf-8") as out:
            yield out
    except BaseException:
        _discard(tmp_path)
        raise


def _discard(path: str) -> None:
    """Remove `path` when it is there."""
    with contextlib.suppress(FileNotFoundError):
        os.remove(path)


def _linked(src: str, tmp_path: str, out_path: str) -> bool:
    """Give the finished file `src` the second name `out_path`. False when the disk gives no link.

    The link goes through `tmp_path` and a rename, so a reader sees the old file or the new one."""
    try:
        os.link(src, tmp_path)
    except OSError:
        return False
    os.replace(tmp_path, out_path)
    _discard(tmp_path)  # a rename between two names of ONE file does nothing and leaves both names
    return True


def stitch_tool(
    captures_dir: str,
    tool_dir: str,
    patterns: tuple[str, ...],
    nights: list[str],
    not_solid: tuple[str, ...] = (),
    made: "dict[str, tuple[list, str, dict[str, Any]]] | None" = None,
) -> dict[str, Any]:
    """Stitch one tool's inputs across `nights` into `tool_dir`.

    Returns the manifest dict. For each input pattern, writes one concatenated
    file: header from the first contributing night's file, data rows appended
    in chronological night order, every matching file of a night in start order.
    Nights with no matching file get a null gap marker row instead of data, and
    so does each night of `not_solid` (the nights without a PASS verdict).

    A file that is lost while its night still contributes gets a gap row at its place, and the
    manifest's `lost` names the file and the reason: `no-file`, `not-solid`, `empty`, `no-rows`
    (column names and no data), `unreadable` or `header-differs`. Rows under another header would be read as the wrong columns, so a file
    whose column names differ from the first header is a gap and never data. The FIRST file that
    gives rows sets that header for the whole window, also when it is the odd one: each later file is
    then `header-differs`, and `lost` names them all.

    `mixed_identity` names each night whose files come from more than one device identity. Its rows are
    in start order, but they are not one stream. `overlaps` of a file is True when its first row is earlier
    than the last row of a file before it in that night, so the rows step back in time there. It is
    None when a stamp could not be read.

    🔴 STREAMED, ONE LINE AT A TIME. This read every row of 31 nights into one list before writing:
    the H10 ECG output alone is 2.8 GB of text, so the child's peak was several times that. On vigil
    2026-10-19 that peak swapped the capture daemon out, and its event loop stalled 15.7, 25.1 and
    25.4 s. Each output is written to a temporary name and renamed when complete, so a reader never
    sees half a file. A file that fails mid-read is cut back to where it started and becomes a gap.

    A WRITE ERROR ENDS THE STITCH, and the old output stays. The tool then has no key, because the outputs
    before the error are new and the others are old, so the next run writes all of them. An `unreadable`
    file also leaves no key: each run reads all nights of that tool again until the file reads.

    ONE COPY ON THE DISK. `made` is what the tools before this one hold: `{pattern: (sources, path,
    manifest entry)}`. An input made from the same sources is linked and not written again, and this
    call adds its own outputs. Six tools share five inputs: on vigil 2026-12-23 the copies held
    30 GiB of a 43 GiB tree. No writer edits an output in place, so a link never changes under a reader.
    """
    made = {} if made is None else made
    os.makedirs(tool_dir, exist_ok=True)
    sources = _sources(captures_dir, patterns, nights, not_solid)
    stored = _stored(tool_dir, sources, patterns)
    if stored is not None:
        for pattern in patterns:
            out_path = os.path.join(tool_dir, pattern.replace("*", "STITCHED"))
            made[pattern] = (sources[pattern], out_path, stored["inputs"][pattern])
        return stored
    key_path = os.path.join(tool_dir, KEY_NAME)
    if os.path.exists(key_path):
        os.remove(key_path)  # a key must never outlive the outputs it describes
    manifest: dict[str, Any] = {
        "tool": TOOL,
        "nights": nights,
        "not_solid": list(not_solid),
        "inputs": {},
    }

    for pattern in patterns:
        # Derive a stable output filename from the pattern (strip the *).
        out_name = pattern.replace("*", "STITCHED")
        out_path = os.path.join(tool_dir, out_name)
        tmp_path = out_path + ".tmp"
        # A run that died after the link left a second name of a LIVE output here. To open it for
        # writing would empty the file of the other tool.
        _discard(tmp_path)
        twin = made.get(pattern)
        if twin is not None and twin[0] == sources[pattern] and _linked(twin[1], tmp_path, out_path):
            manifest["inputs"][pattern] = twin[2]
            continue
        contributing: list[str] = []
        gaps: list[str] = []
        files: list[dict[str, Any]] = []
        lost: list[dict[str, Any]] = []
        # (delimiter, column names), set with the first header; a gap row needs both.
        fmt: tuple[str, list[str]] | None = None

        with _output(tmp_path) as out:
            for night in sorted([*nights, *not_solid]):
                found: list[str | None] = []
                absent = "not-solid"
                if night not in not_solid:
                    found.extend(_find_inputs(os.path.join(captures_dir, night), pattern))
                    absent = "no-file"
                before = len(files)
                ended: list[str | None] = []  # the last stamp of each file of this night
                for src in found or [None]:
                    mark, held = out.tell(), fmt
                    try:
                        if src is None:
                            raise _LostFile(absent)
                        with _open_source(src) as fh:
                            comments, header = _read_header(fh)
                            if fmt is None:
                                delimiter = _detect_delimiter(header)
                                fmt = (delimiter, header.split(delimiter))
                                out.write(header + "\n")
                            elif header.split(fmt[0]) != fmt[1]:
                                raise _LostFile("header-differs")
                            rows = 0
                            for line in _rows(fh):
                                stripped = line.rstrip("\n")
                                if stripped:
                                    out.write(stripped + "\n")
                                    if rows == 0:
                                        first = stripped
                                    rows += 1
                                    last = stripped
                            if rows == 0:
                                raise _LostFile("no-rows")
                    except _LostFile as exc:  # an OSError here is the OUTPUT disk, and it ends the stitch
                        out.seek(mark)
                        out.truncate()
                        fmt = held  # a header this file wrote went with it
                        reason = str(exc)
                        lost.append({"night": night, "file": src and os.path.basename(src), "reason": reason})
                        # Gap row needs column count; use the header's if known.
                        if fmt is not None:
                            out.write(_gap_row(len(fmt[1]), fmt[0], night))
                        continue
                    files.append(
                        {
                            "night": night,
                            "file": os.path.basename(src),
                            "rows": rows,
                            "comments": comments,
                            "overlaps": _overlaps(_row_stamp(first, fmt[0]), ended),
                        }
                    )
                    ended.append(_row_stamp(last, fmt[0]))
                (contributing if len(files) > before else gaps).append(night)
        os.replace(tmp_path, out_path)

        ids: dict[str, set[str]] = {}
        for entry in files:
            identity = writers.file_device_id(entry["file"])
            if identity is not None:  # a name with no identity field claims none
                ids.setdefault(entry["night"], set()).add(identity)
        manifest["inputs"][pattern] = {
            "output": out_name,
            "contributing": contributing,
            "gaps": gaps,
            "files": files,
            "lost": lost,
            "mixed_identity": {night: sorted(found_ids) for night, found_ids in ids.items() if len(found_ids) > 1},
        }
        made[pattern] = (sources[pattern], out_path, manifest["inputs"][pattern])

    unread = [e["file"] for entry in manifest["inputs"].values() for e in entry["lost"] if e["reason"] == "unreadable"]
    if unread:
        # NO KEY, so the next run reads again. The size and the time of a file do not move when its disk
        # answers again, and a key over them would keep the gap for good.
        log.warning(
            "stitch: %s holds no key, so the next run reads all nights again — unreadable: %s", tool_dir, unread
        )
    else:
        _write_json(key_path, {"sources": sources, "manifest": manifest})
    return manifest


#: The time of the last try, as the time of this file: `stitch_31d` touches it before it writes an output.
TRIED_NAME = "STITCH-TRIED"

#: The least time between a try that failed and the next one. A judgement of Tern (#23726), not a measurement:
#: a stitch writes many gigabytes, and a disk that was full at one poll is full at the next.
RETRY_S = 6 * 3600.0


def _nights_stitched(stitched_dir: str) -> list | None:
    """The nights of the last run that ENDED, or None when no run did: `stitch_31d` removes the run's
    verdict first and writes it last."""
    if not os.path.exists(os.path.join(stitched_dir, VERDICT_OUT_NAME)):
        return None
    try:
        with open(os.path.join(stitched_dir, next(iter(TOOLS)), MANIFEST_NAME), encoding="utf-8") as fh:
            return json.load(fh)["nights"]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def stitch_due(captures_dir: str, stitched_dir: str, now: float, composed: bool = False) -> bool:
    """True when the outputs are not those of the solid nights on disk. `now` is in epoch seconds.

    🔴 A FAILED STITCH WAS LOST (Tern #23726, read 29). A run started only in the poll that composed a PASS,
    so after a failure nothing tried again until the next solid night (P1). And a night that LOST its PASS
    started no run, so its rows stayed in the outputs (P2). The state on disk answers both:

      · No run ended, and there is a solid night or an output tree: due, `RETRY_S` after the last try. A time
        in the future is no reason to wait.
      · A run ended over a different set of nights: due. This includes the set with no night, which leaves
        empty outputs and a NOT_RUN verdict.
      · `composed` says that a night got its PASS in this poll. Its files can be new under the same date."""
    done = _nights_stitched(stitched_dir)
    nights = solid_nights(captures_dir)
    if done is not None:
        return composed or done != nights
    if not nights and not os.path.isdir(stitched_dir):
        return False
    try:
        age = now - os.path.getmtime(os.path.join(stitched_dir, TRIED_NAME))
    except OSError:
        return True
    return not 0 <= age < RETRY_S


def stitch_31d(
    captures_dir: str,
    stitched_dir: str,
    max_nights: int = 31,
) -> dict[str, dict[str, Any]]:
    """Stitch the last `max_nights` solid nights for every fused tool.

    Returns a dict of tool name -> manifest. Each tool's output lands in
    `<stitched_dir>/<tool>/` with a MANIFEST.json beside the concatenated files.
    """
    nights = solid_nights(captures_dir, max_nights)
    every = _night_dirs(captures_dir)
    left_out = len(every) - len(nights)
    # A night without a PASS inside the window is a gap in it. One before the first solid night or
    # after the last is outside the window: tonight's directory has no verdict yet and is not a gap.
    window = every[bisect_left(every, nights[0]) : bisect_left(every, nights[-1])] if nights else []
    not_solid = tuple(n for n in window if n not in nights)
    os.makedirs(stitched_dir, exist_ok=True)
    # WXT-13 (Shrike 845 F1): THE LAST RUN'S VERDICT GOES FIRST. A tool that raises inside the loop
    # below leaves some tools new and some old, and a verdict from the run before would vouch for that
    # mixed tree. With no verdict the child's `stitch: {ok: False}` is the only record, and it is true.
    verdict_path = os.path.join(stitched_dir, VERDICT_OUT_NAME)
    with contextlib.suppress(FileNotFoundError):
        os.remove(verdict_path)
    # THE TRY IS RECORDED BEFORE ITS WORK, so a run that a full disk or a restart ends still has a time.
    pathlib.Path(stitched_dir, TRIED_NAME).touch()
    # Collect sidecars once: the clock notes and the wear intervals per night.
    sidecars: dict[str, dict[str, Any]] = {}
    for night in nights:
        sidecars[night] = collect_sidecars(os.path.join(captures_dir, night))
    manifests: dict[str, dict[str, Any]] = {}
    made: dict[str, tuple[list, str, dict[str, Any]]] = {}
    for tool, patterns in TOOLS.items():
        tool_dir = os.path.join(stitched_dir, tool)
        manifest = stitch_tool(captures_dir, tool_dir, patterns, nights, not_solid, made)
        manifest_path = os.path.join(tool_dir, MANIFEST_NAME)
        _write_json(manifest_path, manifest, indent=2)
        # SIDECARS.json beside MANIFEST.json: the clock notes and the wear intervals of this tool's nights.
        sidecars_path = os.path.join(tool_dir, SIDECARS_NAME)
        _write_json(sidecars_path, {"nights": nights, "sidecars": sidecars}, indent=2)
        manifests[tool] = manifest
    # ONE run-time verdict beside the per-tool manifests: `checked` is the nights that gave rows to at least
    # one input, `excluded` every other night directory. A solid night whose files were all lost is not checked.
    gave = {n for m in manifests.values() for entry in m["inputs"].values() for n in entry["contributing"]}
    _write_json(verdict_path, stitch_verdict(len(gave), left_out + len(nights) - len(gave), max_nights), indent=2)
    return manifests


def stitch_verdict(written: int, left_out: int, max_nights: int = 31, commit=None, at=None):
    """The run's `tepna.verdict/1`: `checked` = nights that gave rows, `excluded` = the other night directories."""
    import verdict as VD

    ok = written > 0
    return VD.make(
        gate="stitch-31d",
        status="PASS" if ok else "NOT_RUN",
        population={"checked": written, "eligible": written + left_out, "excluded": left_out},
        criterion={"name": "solid nights stitched", "threshold": 1, "unit": "nights", "direction": "gte"},
        result={"tools": list(TOOLS.keys()), "max_nights": max_nights, "gaps_are_null": True} if ok else None,
        evidence=["capture-host/stitch_31d.py", "capture-host/tests/test_stitch_31d.py"],
        reason=None if ok else "no night with a PASS solid-night verdict gave a data row, so nothing was stitched",
        tool=TOOL,
        commit=commit,
        at=at,
    )


def _verdict_sample(commit=None, at=None):
    """The `--verdict-sample` object the adoption gate reads: one stitched night, none left out."""
    return stitch_verdict(1, 0, commit=commit, at=at)


if __name__ == "__main__":
    import sys

    if "--verdict-sample" in sys.argv:
        print(json.dumps(_verdict_sample(), indent=2))
