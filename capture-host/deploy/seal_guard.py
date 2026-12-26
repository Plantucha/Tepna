# tepna-capture — deploy/seal_guard.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Answer ONE question for `enable-night-seal.sh`: would a daemon restart cost a RECORDING?

CAPTURE-NIGHT-SEAL phase B. The enabler restarts `tepna-capture.service` once, so it must not run
while a device is streaming. Until 2026-12-09 the guard read `find "$CAPTURES" -mindepth 2 -type f
-mmin -15`, which counts ANY file. The box writes about itself in the same folders, so that guard
answered a different question than the one it asks.

MEASURED, the owner's run of 2026-12-09 05:40 EST (board 14422, muse). The night ended 05:08. Every
device had disconnected and every LINK tail row read state 0, and `rssi_poller` still appended a
provenance row every 25 to 50 s while the post-night session stayed open. So the enabler refused for
over half an hour after the last sample, and Dec 8's daytime session wrote LINK until 14:02.

THE ANCHOR IS DEVICE DATA, and this module owns no list of its own. It asks `nightqc` the same two
questions `newest_data_mtime` asks of each file: does the name parse as a capture name, and does
`is_sidecar` claim the tag. The night's QC, the archive and the retention pass read that one pair, so
no two of them can disagree about what a session is made of. A new sidecar tag lands in one place.

A NAME WITH NO UNDERSCORE IS THE BOX WRITING ABOUT ITSELF, never a stream. `writers.capture_filename`
spells every device file `<vendor>_<model>_<id>_<stamp>_<STREAM>.<ext>`, so a device file always
parses. The box-wide notes carry fixed bare names instead: `CLOCKSYNC.csv`, `STALLS.jsonl`,
`QC-SUMMARY.json`, `OXYLIFE.csv`. Wren measured `CLOCKSYNC.csv` and two RADIOCLOCK files changing at
06:10 on 2026-12-09, after every device had dropped its link (board 14430). An exclusion that named
LINK and CLOCK alone would still have refused that morning.

THE POPULATION IS THE NIGHT FOLDERS, which is `nightqc`'s own reach (2026-12-09, board 14462). The
name rule above comes from `newest_data_mtime`, and that function reads ONE night folder with
`os.listdir`. This guard walked the whole tree instead, so it judged the trees the box PULLS as well:
`captures/cpap/` (2313 files), `captures/stored/` (183), `captures/cpap-ble/` (158) and
`captures/cpap-spool/`. Measured on the box at 10:05 EST: the guard refused on
`cpap-spool/cpap_spool_ledger.jsonl`. Its tag reads LEDGER, and the spool appends that line only after
a round COMMITS. So the record of a finished transfer blocked the switch for the whole 15 min.

A PULLED TREE HOLDS A COPY, and the source still holds the data. `nightarchive`'s own header says it
of `stored/` and `cpap/`: they exist BECAUSE the live link is lossy, and the box reads them from
device flash and from the card. An interrupted pull costs a retry. A live BLE stream has no source to
re-read. The wearables write theirs into a night folder, and `diskguard.list_nights` is the one
definition of one.

THE LIVE CPAP STREAM IS THE SECOND QUESTION (2026-12-26, board 27169). The daemon writes it outside the
night folders, into the two sinks of `cpap.ble_stream`: `edf_dir` and `raw_record_dir`. The first is
`cpap-ble/` in the example config, which this text called a pulled tree. So with only that stream on,
the guard answered quiet and the restart cut it. The callers pass the config, and it names both folders.
`EdfSink` rewrites an `.edf.part` while the stream runs and renames it on close, so only a new
`.edf.part` counts below `edf_dir`. The raw record is one `.jsonl` for each session, directly in its
folder. A folder that the config does not name is not asked about. A named one that does not exist yet
is quiet, because the sink makes it on the first write. One that refuses the read exits 3.

ONE DELIBERATE DIFFERENCE FROM `nightqc.newest_data_mtime`, and it refuses rather than permits: an
unreadable tree exits 3, never 0. The old guard sent its errors to /dev/null and read the empty
result as a quiet box, so a permission fault on the captures tree armed the restart.

    python seal_guard.py <captures_dir> <within_min> <config.yaml>

Exit 0 = settled, a restart costs no recording · 4 = a recording is in progress · 2 = usage ·
3 = the tree or the config cannot be read, or the tree holds no night folder, so the answer is unknown.

A QUIET ANSWER NAMES WHAT IT READ (Shrike report 852). A root with no night folder exits 3: a guard over zero
nights examined nothing, and a wrong path reads exactly like that. A night folder or a file that
refuses its stat exits 3 too; `os.path.isfile` and `os.path.isdir` answer False on an error, so the
guard stats each one itself. The pass prints the count of night folders and recording files it read.

THE RECORDING ANSWER IS 4, NOT 1, because Python exits 1 on an uncaught exception. The shell reads
the code, so a traceback that landed on 1 would print this module's most specific message about a
night it never examined. Every non-zero code refuses, and only 4 claims to have found a file.
"""

from __future__ import annotations

import os
import stat
import sys
import time
from typing import NoReturn

import yaml

# REALPATH, not abspath: a deploy tree may reach this module through a symlink, and the modules it
# imports sit beside the REAL file.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))

import diskguard  # noqa: E402
import nightqc  # noqa: E402


class TreeUnreadable(Exception):
    """A directory under the captures tree refused to list, so no verdict is possible."""


class NoNightRead(TreeUnreadable):
    """The captures root lists, but holds no night folder: the guard read nothing it could judge."""


class ConfigUnreadable(Exception):
    """The config does not say where the live CPAP stream goes, so nobody can look there."""


def live_cpap_sinks(config_path: str) -> list[tuple[str, str]]:
    """(folder, suffix of a file in progress) for each CPAP sink the config names. [] when it names none.

    The folder rule is that of `capture.resolve_cpap_dir` and `capture._cpap_box_root`. This module does
    not import the daemon, so a test holds the two together."""
    try:
        with open(config_path, encoding="utf-8") as f:
            cfg = yaml.safe_load(f)
    except (OSError, ValueError, yaml.YAMLError) as e:
        raise ConfigUnreadable(f"{config_path}: {e}") from e
    if not isinstance(cfg, dict):
        raise ConfigUnreadable(f"{config_path}: the file is not a mapping")
    cpap = cfg.get("cpap") or {}
    stream = (cpap.get("ble_stream") or {}) if isinstance(cpap, dict) else None
    if not isinstance(stream, dict):
        raise ConfigUnreadable(f"{config_path}: cpap.ble_stream is not a mapping")
    root = cfg.get("root") or os.path.dirname(config_path)
    sinks = []
    for key, suffix in (("edf_dir", ".edf.part"), ("raw_record_dir", ".jsonl")):
        folder = stream.get(key)
        if not folder:
            continue
        if not isinstance(folder, str) or not isinstance(root, str):
            raise ConfigUnreadable(f"{config_path}: the path of cpap.ble_stream.{key} is not text")
        sinks.append((os.path.join(root, folder), suffix))  # an absolute `folder` wins the join
    return sinks


def newest_cpap_write(
    sinks: list[tuple[str, str]], within_sec: float, _now=time.time, seen: list[str] | None = None
) -> tuple[str, float] | None:
    """The first live CPAP file written inside `within_sec`, with its age, or None if none is.

    Raises `TreeUnreadable` when a folder or a file refuses to answer. `seen`, when given, receives one
    line for each folder."""
    now = _now()
    seen = [] if seen is None else seen

    def refuse(e: OSError) -> NoReturn:
        raise TreeUnreadable(str(e)) from e

    for folder, suffix in sinks:
        try:
            os.stat(folder)
        except FileNotFoundError:
            seen.append(f"{folder} (not there yet)")
            continue
        except OSError as e:
            refuse(e)
        for d, subdirs, names in os.walk(folder, onerror=refuse):
            if suffix == ".jsonl":
                subdirs.clear()  # the raw record lies directly in its folder
            for f in names:
                if not f.endswith(suffix):
                    continue
                p = os.path.join(d, f)
                try:
                    age = now - os.stat(p).st_mtime
                except OSError as e:
                    refuse(e)
                if age < within_sec:
                    return p, age
        seen.append(folder)
    return None


def is_recording_name(fname: str) -> bool:
    """True when this filename is a device's samples rather than the box writing about the night.

    The rule is `nightqc`'s own, reused rather than copied. See the module docstring."""
    parsed = nightqc.parse_capture_name(fname)
    if parsed is None:
        return False
    return not nightqc.is_sidecar(parsed[0])


def newest_recording(
    captures_dir: str, within_sec: float, _now=time.time, seen: dict | None = None
) -> tuple[str, float] | None:
    """The first recording file written inside `within_sec`, with its age, or None if none is.

    Reads the files of each NIGHT folder, which is the reach `nightqc.newest_data_mtime` has. See the
    module docstring for why a pulled tree is outside that. Raises `TreeUnreadable` when the captures
    root, or a night folder, or a file refuses to answer, and `NoNightRead` when the root holds no
    night folder. `seen`, when given, receives the counts read: `nights` and `files`."""
    now = _now()
    root = os.path.abspath(captures_dir)
    try:
        listed = os.listdir(root)
    except OSError as e:
        # The root is read for its READABILITY alone. `diskguard.list_nights` answers [] on an OSError,
        # and [] here would read as a quiet box and arm the restart.
        raise TreeUnreadable(f"{root}: {e}") from e
    nights = diskguard.list_nights(root)
    for name in sorted(set(listed) - set(nights)):
        # `list_nights` drops a date-shaped entry its `isdir` cannot stat. A night that refuses its
        # stat is an unknown, never a night that is not there.
        if diskguard._NIGHT_RE.match(name):
            try:
                os.stat(os.path.join(root, name))
            except OSError as e:
                raise TreeUnreadable(f"{os.path.join(root, name)}: {e}") from e
    if not nights:
        raise NoNightRead(f"{root} holds no night folder (YYYY-MM-DD)")
    counts = {"nights": 0, "files": 0}
    if seen is not None:
        seen.update(counts)
        counts = seen
    for night in nights:
        counts["nights"] += 1
        d = os.path.join(root, night)
        try:
            names = os.listdir(d)
        except OSError as e:
            raise TreeUnreadable(f"{d}: {e}") from e
        for f in names:
            if not is_recording_name(f):
                continue
            p = os.path.join(d, f)
            try:
                st = os.stat(p)  # `isfile` answers False on an error, and that False read as no file
            except OSError as e:
                raise TreeUnreadable(f"{p}: {e}") from e
            if not stat.S_ISREG(st.st_mode):
                continue  # a DIRECTORY spelled like a stream dates no night, as in `newest_data_mtime`
            counts["files"] += 1
            age = now - st.st_mtime
            if age < within_sec:
                return p, age
    return None


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(f"usage: python {os.path.basename(__file__)} <captures_dir> <within_min> <config.yaml>")
        return 2
    try:
        within_min = float(argv[1])
    except ValueError:
        print(f"  ✗ the window must be a number of minutes, not {argv[1]!r}")
        return 2
    if not within_min > 0:  # a negative or NaN window makes every age compare False: a pass over all
        print(f"  ✗ the window must be more than 0 minutes, not {argv[1]!r}")
        return 2
    seen: dict = {}
    cpap_seen: list[str] = []
    try:
        sinks = live_cpap_sinks(argv[2])
        hit = newest_recording(argv[0], within_min * 60.0, seen=seen)
        hit = hit or newest_cpap_write(sinks, within_min * 60.0, seen=cpap_seen)
    except ConfigUnreadable as e:
        print(f"  ✗ THE CONFIG CANNOT BE READ — {e}")
        print("    It names the folders of the live CPAP stream, so this guard refuses.")
        return 3
    except NoNightRead as e:
        print(f"  ✗ NO NIGHT FOLDER WAS READ — {e}")
        print("    A guard over zero nights examined nothing, so it refuses. Check the captures path.")
        return 3
    except TreeUnreadable as e:
        print(f"  ✗ THE CAPTURES TREE CANNOT BE READ — {e}")
        print("    An unreadable tree is not a quiet one, so this guard refuses.")
        return 3
    if hit:
        path, age = hit
        print(f"  ✗ RECORDING IN PROGRESS — {path} changed {age / 60.0:.1f} min ago.")
        return 4
    print(
        f"  ✓ no DEVICE-CAPTURE file changed in the last {within_min:g} min"
        f" — read {seen['nights']} night folder(s) and {seen['files']} recording file(s)"
    )
    print(f"    Live CPAP stream: {', '.join(cpap_seen) or 'the config names no folder for it'}")
    print("    The box's own LINK, CLOCK and stall sidecars never count here.")
    return 0


if __name__ == "__main__":  # pragma: no cover — the shell entry point
    sys.exit(main(sys.argv[1:]))
