# tepna-capture — nights_rows.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The rows of the Nights list, computed BEFORE a person asks (migration step 2, 2026-12-26).

A row of `nights_index` needs a pass over each stamp of a night's streams: seconds for each night. The web
server did that pass inside a request, so the first look after a deploy waited for it. This module is a
separate process (`systemd/tepna-nights.timer`) that writes `<root>/run/nights-rows-<code>.json`.

  · A NIGHT IS DUE when its key moved: the names, sizes and write times of its own files (`scan`). A tick with
    no due night reads names alone.
  · AN OPEN NIGHT GETS NO ROW. It is closed when its files are quiet (`closed`).
  · CAPTURE COMES FIRST. While a device records, one tick computes one night. The unit runs it at idle priority.
  · THE FILE NAME CARRIES THE CODE that computed the rows (`CODE`). A web server that still runs the code from
    before a deploy keeps the file it can read, and a new field never meets an old row.
  · IT WRITES ONLY UNDER `<root>/run/`, never beside a captured file.

Usage:  nights_rows.py --root /srv/tepna
"""

from __future__ import annotations

import fnmatch
import glob
import hashlib
import json
import os
import re
import stat
import sys
import time

import cpap_edf_writer
import nightqc
import nights_index
import writers

_HERE = os.path.dirname(os.path.abspath(__file__))
#: Each module whose code decides a figure of a row. `writers.py` is left out: its `file_stamp` decides the
#: night of a file, but that file changes often, and each change would compute all nights again.
_SOURCES = ("cpap_edf_writer.py", "nightqc.py", "nights_index.py", "nights_rows.py", "solid_night_inputs.py")


def _code() -> str:
    h = hashlib.sha256()
    for name in _SOURCES:
        with open(os.path.join(_HERE, name), "rb") as fh:
            h.update(hashlib.sha256(fh.read()).digest())
    return h.hexdigest()[:12]


#: Read one time, at the import, so it names the code that this process runs and not the code on the disk.
CODE = _code()
#: The row files that stay: the present code, and the ones a web server from before a deploy can still read.
KEEP = 3
#: No write for this long closes a night, when the daemon says that no device records.
QUIET_S = 600.0
#: The daemon writes `status.json` each 10 s. An older one says nothing about now.
STATUS_FRESH_S = 60.0


def _any_of(globs: tuple[str, ...]) -> re.Pattern[str]:
    return re.compile("|".join(fnmatch.translate(g) for g in globs))


_STREAM = _any_of(nights_index._OPENS)
_SIDE = _any_of((*nights_index.ARRIVAL, *nights_index.SIDECAR))
_CLOCK = _any_of((nights_index.HOST_CLOCK,))


def _regular(path: str) -> os.stat_result | None:
    """The `stat` of a regular file. None for a folder, and for a file that went away after it was listed."""
    try:
        st = os.stat(path)
    except FileNotFoundError:
        return None
    return st if stat.S_ISREG(st.st_mode) else None


def scan(root: str) -> dict[str, dict]:
    """`{night: {"key", "newest", "error"}}` for each night that has a row, from names and `stat` alone.

    `key` moves when a file of the night comes, goes, grows or is written again. `newest` is the last write in
    epoch seconds. `error` is the text of a folder that cannot be listed; its `key` is then None.

    TWO KINDS OF FILE DO NOT MOVE A KEY, because they change while no figure does. A stream of 0 bytes is in
    no cell, and a device on its charger leaves some at each connect. The host clock log grows all day, and the
    row holds its name alone.

    THE WEAR LOG OF THE NIGHT'S OWN DATE MOVES THE KEY AND NOT `newest`. It decides `wear`, and the daemon
    writes it until midnight whether or not a device records, so it says nothing about a quiet night.

    One limit: the wear log of the next day is not in the key. A wear decision that is written after the row
    can move `wear.held_*` over the last minutes of a stream."""
    captures = os.path.join(root, "captures")
    parts: dict[str, list[str]] = {}
    newest: dict[str, float] = {}
    listed: set[str] = set()
    errors: dict[str, str] = {}
    bands: dict[float, str] = {}

    def add(night: str, path: str, st: os.stat_result) -> None:
        parts.setdefault(night, []).append(f"{os.path.relpath(path, captures)}\0{st.st_size}\0{st.st_mtime_ns}")
        newest[night] = max(newest.get(night, st.st_mtime), st.st_mtime)

    for folder in nights_index.list_nights(root):
        day = os.path.basename(folder)
        try:
            found = [
                (name, path, _regular(path)) for name in os.listdir(folder) for path in [os.path.join(folder, name)]
            ]
        except OSError as exc:
            errors[day] = f"{type(exc).__name__}: {exc}"
            continue
        for name, path, st in found:
            if st is None:
                continue
            t = nights_index.session_epoch(name)
            if t is None:
                if _SIDE.match(name):
                    parts.setdefault(day, []).append(name)
                elif name == writers.WORN_NAME:
                    parts.setdefault(day, []).append(f"{name}\0{st.st_size}\0{st.st_mtime_ns}")
                continue
            if t not in bands:
                bands[t] = nights_index._band_date(nightqc.night_key_band(t)[0])
            night = bands[t]
            if _CLOCK.match(name):
                parts.setdefault(night, []).append(name)
            elif not _STREAM.match(name):
                add(night, path, st)
            elif st.st_size > 0:
                add(night, path, st)
                listed.add(night)
    for tree in ("cpap", "cpap-ble"):
        for path in glob.glob(os.path.join(captures, tree, "DATALOG", "????????", "*")):
            st = _regular(path)
            if st is not None:
                ymd = cpap_edf_writer.datalog_night(path) or os.path.basename(os.path.dirname(path))
                night = f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}"
                add(night, path, st)
                listed.add(night)
    out: dict[str, dict] = {}
    for night in listed | errors.keys():
        error = errors.get(night)
        key = None if error else hashlib.sha256("\n".join(sorted(parts[night])).encode()).hexdigest()[:16]
        out[night] = {"key": key, "newest": newest.get(night), "error": error}
    return out


def records(root: str, now: float) -> bool | None:
    """True while a device records, False while none does, None when the daemon does not say. A `status.json`
    that is absent, old, broken or without the field is no claim, and never a False (§∅)."""
    path = os.path.join(root, "captures", "status.json")
    try:
        if now - os.path.getmtime(path) > STATUS_FRESH_S:
            return None
        with open(path, encoding="utf-8") as fh:
            said = json.load(fh).get("recording")
    except (OSError, ValueError, AttributeError):
        return None
    return said if isinstance(said, bool) else None


def closed(newest: float, now: float, recording: bool | None) -> bool:
    """True when the night's files are quiet. `QUIET_S` is enough when the daemon says that nothing records.
    Else a pause as long as the gap between two recordings is necessary."""
    return now - newest >= (QUIET_S if recording is False else nightqc._SESSION_GAP_SEC)


def rows_path(root: str, code: str = CODE) -> str:
    return os.path.join(root, "run", f"nights-rows-{code}.json")


def load(root: str) -> dict[str, dict]:
    """`{night: {"key", "computed_s", "row"}}` as this code wrote it, and `{}` where no file is."""
    try:
        with open(rows_path(root), encoding="utf-8") as fh:
            data = json.load(fh)
    except (FileNotFoundError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save(root: str, rows: dict[str, dict]) -> None:
    path = rows_path(root)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(rows, fh)
    os.replace(tmp, path)


def _prune(root: str) -> None:
    """Remove the row files of old code. The file of this code stays, whatever its age."""
    mine = rows_path(root)
    old = [p for p in glob.glob(rows_path(root, "*")) if p != mine]
    for path in sorted(old, key=os.path.getmtime, reverse=True)[KEEP - 1 :]:
        os.remove(path)


def fill(root: str, now: float) -> dict:
    """Compute each due row, newest night first, and keep it before the next one starts. A row that holds an
    error is due again at each tick, because the cause can be a disk that did not answer."""
    recording = records(root, now)
    nights = scan(root)
    kept = load(root)
    rows = {n: r for n, r in kept.items() if n in nights}
    shut = {n: s["key"] for n, s in nights.items() if s["error"] is None and closed(s["newest"], now, recording)}
    due = [
        n for n in sorted(shut, reverse=True) if n not in rows or rows[n]["key"] != shut[n] or "error" in rows[n]["row"]
    ]
    todo = due[:1] if recording else due
    failed = []
    if len(rows) != len(kept):
        _save(root, rows)
    if todo:
        for night, row in nights_index.whole_rows(root, todo):
            if "error" in row:
                failed.append(night)
            rows[night] = {"key": shut[night], "computed_s": round(time.time()), "row": row}
            _save(root, rows)
        _prune(root)
    return {
        "nights": len(nights),
        "open": len(nights) - len(shut) - sum(1 for s in nights.values() if s["error"]),
        "unreadable": sorted(n for n, s in nights.items() if s["error"]),
        "computed": len(todo),
        "left": len(due) - len(todo),
        "failed": failed,
        "recording": recording,
    }


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] != "--root" or not os.path.isdir(os.path.join(argv[1], "captures")):
        print("usage: nights_rows.py --root <folder that holds captures/>", file=sys.stderr)
        return 2
    t0 = time.monotonic()
    said = fill(argv[1], time.time())
    if said["computed"] or said["unreadable"]:
        print(f"nights-rows {CODE} {json.dumps(said)} in {time.monotonic() - t0:.1f} s")
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main(sys.argv[1:]))
