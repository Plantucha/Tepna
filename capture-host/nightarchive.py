# tepna-capture — nightarchive.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# NIGHT OFFLOAD. Getting a finished night off the box to where it gets analysed used to be a manual copy.
# This mirrors each COMPLETED night (not tonight — it is still being written) to a configured destination:
# a NAS mount, the tepna-web served directory, a backup disk. Idempotent and resumable — a per-night
# `.archived` marker means a night is copied once, and a partial copy re-runs only the files that differ.
#
# MIRROR, never move: the source is left in place for the disk-retention guard (diskguard) to prune on its
# own schedule. Offload and retention are separate concerns — copying a night must never be what deletes it.
#
# ⚠️ WHAT THIS DOES *NOT* COVER, STATED RATHER THAN IMPLIED (audit F2, 2026-08-01). "Every night lives on
# two disks" is true of NIGHTS and only of nights: every function here iterates `diskguard.list_nights`,
# whose `_NIGHT_RE` is a strict `^\d{4}-\d{2}-\d{2}$`. Two sibling subtrees under `captures/` are
# therefore outside the mirror entirely, and nothing said so:
#
#   captures/stored/    the ONBOARD device-flash pulls (Polar PS-FTP, O2Ring .dat) — i.e. the backup
#                       that exists precisely BECAUSE the live BLE link is lossy. One copy.
#   captures/cpap/      the harvested ResMed EDFs. One copy.
#
# They are also outside `diskguard`'s pruner, so this is a single-copy EXPOSURE, not a deletion path —
# nothing here will lose them, but nothing here protects them either. Extending coverage is a disk-budget
# decision for the box's owner (stored/ grows without bound and is never pruned), so it is deliberately
# NOT taken unilaterally; `uncovered_subtrees()` below reports the exposure so the monitor can show it
# instead of a "backup working" that quietly means "backup working for some of your data".
from __future__ import annotations

import contextlib
import errno
import hashlib
import json
import os
import shutil
import time
from collections.abc import Callable, Mapping

import datetime as _dt

import diskguard
import nightqc
import solid_night_inputs

_MARKER = ".archived"

# NEVER mirrored, whatever the config says. `incoming/` holds partial in-flight downloads; a mirrored
# partial is worse than no mirror, because it looks like data. A code-level refusal rather than a
# default, so it cannot be configured away by someone listing "everything under captures/".
_INELIGIBLE_SUBTREES = frozenset({"incoming"})


def subtree_names(raw: object) -> tuple[list[str], list[str]]:
    """`archive.include_subtrees` as (names to copy, entries refused). The one place that cleans the spelling.

    The refusal of `incoming/` compared the name as the config wrote it, and rsync copies `incoming/` and
    `./incoming` the same as `incoming`. So the name is reduced to its plain form first, and each later
    reader compares that form. An entry that is not a folder BELOW `captures/` is refused as well: `.` is the
    whole tree with `incoming/` in it, and `..` or `/x` is not a capture. A night has its own path, which
    waits until the night is settled. An absent value (`null`) means no tree, and that is no fault."""
    if raw is None:
        return [], []
    if not isinstance(raw, list):
        return [], [repr(raw)]
    names: list[str] = []
    refused: list[str] = []
    for entry in raw:
        name = os.path.normpath(entry) if isinstance(entry, str) else "."
        top = name.partition("/")[0]
        if top in ("", ".", "..") or top in _INELIGIBLE_SUBTREES or diskguard._NIGHT_RE.match(top):
            refused.append(repr(entry))
        elif name not in names:
            names.append(name)
    return names, refused


# The second name of a file while its copy runs. The good copy keeps its own name until the new one is whole.
_PART = ".tepna-part"
# rsync and FAT both round, so two mtimes this close are the same one.
_MTIME_TOL_SEC = 2.0
# Mirror roots where a copy READ BACK with a different mtime than the one just set. Some mounts do not keep
# it. In memory only: after a restart, one copy finds it again, and until then the strict rule holds nights.
_MTIME_LOST: set[str] = set()


def mtime_lost(dest: str) -> bool:
    """True when this process saw the mirror at `dest` drop the mtime of a copy."""
    return dest in _MTIME_LOST


def _same_copy(src: os.stat_result, dst: os.stat_result, lost: bool) -> bool:
    """THE ONE RULE for "the mirror holds this file", for the copy and for the confirmer.

    Same size AND same mtime. Size alone kept an old `PASS` on the mirror when the verdict turned to `FAIL`,
    and then released the night. Where the mount does not keep the mtime, the copy carries the time of its
    own write, so a copy that is not OLDER than its source holds it."""
    if src.st_size != dst.st_size:
        return False
    newer = dst.st_mtime - src.st_mtime
    return newer >= -_MTIME_TOL_SEC and (lost or newer <= _MTIME_TOL_SEC)


def _copy_whole(sp: str, dp: str, src: os.stat_result, dest: str, _copy) -> None:
    """Copy `sp` to a second name beside `dp`, give it the mtime of `src`, and only then take the name `dp`.
    A read error in the middle leaves the copy that was there.

    `src` is the state BEFORE the copy. A source that changes during the copy is then newer than its copy,
    and the next pass takes it again."""
    tmp = dp + _PART
    try:
        _copy(sp, tmp)
        try:
            os.utime(tmp, ns=(src.st_atime_ns, src.st_mtime_ns))
        except OSError:
            pass  # a mount that refuses it does not keep it, and the read-back on the next line says so
        if abs(os.stat(tmp).st_mtime - src.st_mtime) > _MTIME_TOL_SEC:
            _MTIME_LOST.add(dest)
        os.replace(tmp, dp)
    finally:
        with contextlib.suppress(OSError):  # gone after the replace; a dead mount must not hide the real error
            os.unlink(tmp)


def _drop_parts(dst: str, rels: list[str]) -> None:
    """Remove the second names that a stopped copy left under `dst`, and no file that the source holds."""
    with contextlib.suppress(OSError):  # a rest that stays costs its bytes; it must not stop the copy
        for rel in set(rel_files(dst)).difference(rels):
            if rel.endswith(_PART):
                os.unlink(os.path.join(dst, rel))


def mount_target(dest: str) -> str:
    """The name of a mounted mirror in a marker. `storage_targets.target_name` gives the transfer form."""
    return f"mount:{dest}"


def _digest(seen: Mapping[str, tuple[int, int] | None]) -> str:
    """One value for the names, the sizes and the mtimes of a night (`_signatures`)."""
    return hashlib.sha256(json.dumps(sorted(seen.items())).encode()).hexdigest()


def write_marker(
    night_dir: str, target: str, seen: Mapping[str, tuple[int, int] | None], marker: str = _MARKER
) -> None:
    """Mark a night as copied to `target`: the name of the target, then the digest of `seen`, the files as
    the copy read them. The name lets a night go again when the target changes, and the digest when a file does."""
    with open(os.path.join(night_dir, marker), "w", encoding="utf-8") as fh:
        fh.write(f"{target}\n{_digest(seen)}\n")


def _marker_lines(night_dir: str, marker: str) -> tuple[str, str]:
    """`(target, digest)` of a marker. A marker from before 2026-12-26 has no digest, so that one is empty.
    Raises OSError when there is no marker to read."""
    with open(os.path.join(night_dir, marker), encoding="utf-8", errors="replace") as fh:
        target, _, digest = fh.read().partition("\n")
    return target, digest.strip()


def _names_other_target(night_dir: str, target: str, marker: str) -> bool:
    """True when the marker names a target that is not `target`. A marker from before 2026-12-24 is empty and
    counts for the target of today: without that, one deploy offers every night of the box again."""
    try:
        return _marker_lines(night_dir, marker)[0] not in ("", target)
    except OSError:
        return True  # a second offer costs a comparison, a wrong skip costs the copy


def adopt_old_markers(captures_dir: str, target: str, marker: str = _MARKER) -> None:
    """Write the target of today into each marker that names none, so the NEXT change of the target shows.

    The mtime stays: `_grew_since_marker` compares the files with it when there is no digest, and a newer one would hide a file that
    changed after its copy. So the text goes to a second file, which takes the old mtime and then the name.
    That file is beside the nights, because a file inside one would be a file of the night."""
    for n in diskguard.list_nights(captures_dir):
        path, tmp = os.path.join(captures_dir, n, marker), os.path.join(captures_dir, f"{marker}.{n}{_PART}")
        try:
            st = os.stat(path)
            if st.st_size:
                continue
            with open(tmp, "w", encoding="utf-8") as fh:
                fh.write(target)
            os.utime(tmp, ns=(st.st_atime_ns, st.st_mtime_ns))
            os.replace(tmp, path)
        except OSError:
            continue  # no marker, or no write: an empty marker keeps counting for the target of today


def rel_files(night_dir: str, marker: str = _MARKER) -> list[str]:
    """Every file in `night_dir`, as a path relative to it, marker excluded, sorted.

    ⚠️ THE SHARED ENUMERATOR, AND IT IS THE POINT (audit F1, 2026-08-01). `archive_night` copies exactly
    this set and `_mirror_matches` confirms exactly this set, so the copier and the confirmer cannot
    disagree about what a night CONTAINS. They used to agree only by coincidence — both skipped anything
    that was not a plain top-level file — and that coincidence was a data-loss path: a night holding a
    subdirectory was reported fully mirrored while the subdirectory had never been copied, which is what
    releases the local copy to `prune_old_nights`. Every other branch in this module fails safe; that one
    failed OPEN, in the single function standing between "old" and "deleted".

    Raises OSError rather than swallowing it: every caller here turns that into "unconfirmed", and the
    doubt must protect the data rather than license its deletion.

    ⚠️ `onerror=_raise` IS THE LOAD-BEARING ARGUMENT. `os.walk` IGNORES errors by default — an
    unreadable night would walk to an EMPTY list, which reads as "this night contains nothing", which
    `_mirror_matches` would then confirm as fully mirrored. That is the same fail-OPEN this function was
    written to remove, reintroduced one default argument down. Caught by the pre-existing
    `test_mirror_matches_is_false_when_the_source_cannot_be_read`; do not drop it."""

    def _raise(err: OSError):
        raise err

    out: list[str] = []
    for dirpath, _dirnames, filenames in os.walk(night_dir, onerror=_raise):
        for fn in filenames:
            rel = os.path.relpath(os.path.join(dirpath, fn), night_dir)
            if rel == marker:
                continue
            out.append(rel)
    return sorted(out)


def _grew_since_marker(night_dir: str, marker: str) -> bool:
    """True when `night_dir` is not the night that its `.archived` marker was written for, so the mirror is
    now incomplete. Fails SAFE: anything unreadable counts as grown, because a re-offer costs only the files
    that differ while a wrong skip loses them.

    THE DIGEST DECIDES, AND NOT A TIME (Tern, board #28412). The test was `mtime > marker mtime`. A copy made
    while the box clock was ahead left a marker with a time in the future. After the clock went back, each later
    byte looked older than that marker, and nothing offered the night again. A marker from before the digest
    keeps the time test: without it, one deploy offers every night of the box again.

    Walks the night at every depth (`rel_files`): it used to scan only the top level, so a night that
    gained data ONLY inside a subdirectory looked finished and was never re-offered."""
    try:
        _target, digest = _marker_lines(night_dir, marker)
        if digest:
            now = _signatures(night_dir, marker)
            return None in now.values() or _digest(now) != digest
        m = os.stat(os.path.join(night_dir, marker)).st_mtime
        rels = rel_files(night_dir, marker)
    except OSError:
        return True
    for rel in rels:
        try:
            if os.stat(os.path.join(night_dir, rel)).st_mtime > m:
                return True
        except OSError:
            return True
    return False


# How long a night may sit with its DEVICE data settled while something else in the folder keeps being
# written, before the protection that holds it is reported as stalled. A stated constant, not a config
# key: the number answers "is one lone writer parking a finished night", and that question does not
# change per box. Six hours is well past any real doff-to-settle gap and well short of the measured
# stall (one `OXYLIFE*.csv` moved 14 h after the night's other 89 files settled, 2026-10-29).
COPY_STALL_AFTER_SEC = 6 * 3600.0


def copy_blocked_nights(
    captures_dir: str,
    settle_sec: float,
    _now: Callable[[], float] | None = None,
    _newest=nightqc.newest_data_mtime,
) -> set[str]:
    """The nights a non-destructive COPY must skip: those whose DEVICE data is still arriving.

    🔴 NOT `diskguard.active_nights`, AND THAT IS THE WHOLE POINT. That set answers "is ANYTHING
    writing in this folder" and is right to count any file, because its contract is a protect-list for
    DESTRUCTIVE work (prune, retention) where a folder someone writes to must be left alone. A mirror
    or a push is not destructive. `archive_night` is idempotent and size-diffed and `pending_nights`
    re-offers a night whose source grew, so a copy taken while a sidecar is mid-write costs the next
    cycle the changed bytes and nothing else. `nightqc.data_settled` already drew this line for the QC
    poller, which borrowed the wider answer and therefore never judged a night at all.

    The protection had NO CEILING, so one periodic writer parked a whole night without bound: measured
    on the capture box 2026-10-29, the 2026-10-28 night held 1.1 GB over 90 files, 89 of them settled
    at 05:14, and one 284 KB `OXYLIFE*.csv` moved at 19:24 the next evening. The deployed selector
    returned that night active and `pending_nights` empty, 6.5 h after the last push, while
    `status.recording` read false and `status.live_loss.open_files` read 0.

    A folder with NO device-capture file is NOT blocked, which is a deliberate difference from
    `data_settled`, where `None` means "nothing to judge" and so cannot be settled. Here the question
    is whether a DEVICE is still appending; no capture file means no device append and nothing a copy
    can tear. The midnight decoy folder — sidecars only, no data — is exactly that case, and holding a
    copy for it is how the stall reproduces.

    Fails SAFE in the same direction as `active_nights`: a night we cannot read counts as blocked,
    because the doubt must not license the copy of a half-written file we then mark confirmed.
    `_now` and `_newest` are injectable for tests; without `_now` a step of the wall clock ahead does not
    release a night that still records (`diskguard.SteppedClock`)."""
    now = diskguard._CLOCK.now(settle_sec) if _now is None else _now()
    out: set[str] = set()
    for n in diskguard.list_nights(captures_dir):
        d = os.path.join(captures_dir, n)
        try:
            newest = _newest(d)
        except OSError:
            out.add(n)
            continue
        if newest is not None and (now - newest) < settle_sec:
            out.add(n)
    return out


def _band_phase(night_dir: str, now: float) -> str | None:
    """`solid_night_inputs.band_phase` at the epoch `now`, read as civil local time like the daemon's `_now()`."""
    return solid_night_inputs.band_phase(night_dir, _dt.datetime.fromtimestamp(now))


def stalled_protection(
    captures_dir: str,
    settle_sec: float,
    stall_after_sec: float = COPY_STALL_AFTER_SEC,
    _now=None,
    _newest=nightqc.newest_data_mtime,
    _phase=None,
) -> list[dict]:
    """The nights `diskguard.active_nights` still holds although their DEVICE data settled long ago.

    The population is a SUBSET of what `active_nights` holds. A night that only the box's own verdict
    files keep fresh (`_BOX_DERIVED`, see `_newest_any_mtime`) is held there but gets no row here. That
    hold ends at `settle_sec`, so it costs nothing.

    One row per night, oldest settled first: `{night, data_age_sec, any_age_sec, writers}`. A night qualifies
    when all three hold — its device data exists and settled (`data_age_sec >= settle_sec`), something
    else in the folder is still fresh (`any_age_sec < settle_sec`), and the data has been settled past
    `stall_after_sec`. That is the shape of the measured defect: a lone periodic writer, every device
    file long quiet, the folder held active without bound.

    This REPORTS; it does not gate. `copy_blocked_nights` above already unblocks the copy, so this
    exists because the stall was SILENT for 6.5 h: `archive.ok` describes the last ATTEMPT, which
    passed, so nothing anywhere said a night had stopped being offered. A bound with no alarm trades a
    stall you can measure for one you cannot.

    🔴 ONLY A FOLDER WHOSE BAND HAS CLOSED IS A FINISHED NIGHT. A file set that starts after midnight puts
    device data into the folder of the calendar date, and the box writes its daytime sidecars there too.
    On 2026-11-03 the ring opened a two-minute file set at 04:18 in the 2026-11-03 folder, and at 10:20
    this reported that folder as a finished night held open, hours before its band began (residue
    2026-11-03-a-folder-whose-band-has-not-closed-is-reported-as-a-finished-night). `_phase(dir, now)`
    reads `solid_night_inputs.band_phase` with `now` as civil local time; tests inject it.

    A STEP OF THE WALL CLOCK IS NOT AN AGE. After a step ahead by more than `stall_after_sec`, a night that
    ended a short time ago had data older than the bound, and one new line in its folder made it a stall. So
    the time comes from `diskguard.stepped_now` for one stall bound after the step (residue
    2026-12-26-a-clock-step-ahead-makes-a-night-that-just-ended-look-stalled). `_now` is for tests.

    Ages are `None`-free by construction — a night with no device data never qualifies, so no row
    carries a measurement that was not taken."""
    wall = time.time() if _now is None else _now()
    now = diskguard.stepped_now(stall_after_sec) if _now is None else wall
    phase = _phase or _band_phase
    rows: list[dict] = []
    for n in diskguard.list_nights(captures_dir):
        d = os.path.join(captures_dir, n)
        try:
            newest = _newest(d)
            any_m = _newest_any_mtime(d)
            writers = _fresh_files(d, now - settle_sec)
        except OSError:
            continue  # unreadable is not evidence of a stall — copy_blocked_nights holds it instead
        if newest is None or any_m is None:
            continue
        data_age = now - newest
        # A file from after the step has its stamp in the frame of the wall clock, so its age is taken there.
        any_age = (now if any_m <= now else wall) - any_m
        if data_age >= settle_sec and any_age < settle_sec and data_age > stall_after_sec and phase(d, now) == "closed":
            rows.append({"night": n, "data_age_sec": data_age, "any_age_sec": any_age, "writers": writers})
    rows.sort(key=lambda r: -r["data_age_sec"])
    return rows


# THE BOX'S OWN VERDICTS ON A NIGHT ARE NOT A WRITER HOLDING IT OPEN. When the code that judges a night
# changes, the daemon re-judges every night in its window and rewrites these files in the night folder.
# Measured on the capture box 2026-11-01: the 06:01 deploy re-judged 2026-10-01 at 06:31, and at 06:37
# `stalled_protection` named that night "held open", with device data quiet 723 h. The only fresh
# file was SOLID-VERDICT.json. The re-judge walks one night about every 30 min, so each deploy would
# raise one false alarm per night it reaches. The names are the writers' own constants; a test holds
# the two lists equal. `_MARKER` is this module's own push stamp.
# The CPAP reconciler's journal is one of them. Measured on the capture box 2026-11-08: the 13:00 harvest
# appended CPAP-INVENTORY.jsonl to the 2026-11-07 folder, and at 13:01 this named that night "held
# open", with device data quiet 7.6 h. The journal was the only fresh file.
# The stall sampler's rows are one too, and they come from `diskguard.NOT_ACTIVITY`, so the two lists
# cannot drift. Measured on the capture box 2026-12-15: the 13:05 deploy restart stalled the loop for
# 519 ms, and the sampler filed that row into the 2026-12-14 folder. At 13:10 this named that night
# "held open", with device data quiet 8.3 h. STALLS.jsonl was the only fresh file.
_BOX_DERIVED = diskguard.NOT_ACTIVITY | frozenset(
    {
        "SOLID-VERDICT.json",
        "SOLID-VERDICT-WITHDRAWN.jsonl",
        "LOSS-AUDIT.json",
        "LOSS-VERDICT.json",
        "LOSS-VERDICT-WITHDRAWN.jsonl",
        "QC-SUMMARY.json",
        "QC-VERDICT.json",
        "BACKCHECK-VERDICT.json",
        "ADAPTERHCI-VERDICT.json",
        "CPAP-INVENTORY.jsonl",
        _MARKER,
    }
)


def _newest_any_mtime(night_dir: str) -> float | None:
    """Newest mtime among ANY file directly in `night_dir`, or None when it holds none.

    The counterpart to `nightqc.newest_data_mtime`, which excludes sidecars by tag. The pair is what
    lets a caller say "the devices are quiet AND something else is not" without re-deriving either
    rule. Top level only, matching `diskguard.active_nights`. The box's own verdict files
    (`_BOX_DERIVED`) do not count here, because a re-judge rewrites them in long-finished nights.
    `active_nights` still counts them, so the two populations differ: a night that only a re-judge
    keeps active is held there until `settle_sec` passes, and no stall row names it."""
    newest = None
    for f in os.listdir(night_dir):
        if f in _BOX_DERIVED:
            continue
        p = os.path.join(night_dir, f)
        if os.path.isfile(p):
            m = os.path.getmtime(p)
            if newest is None or m > newest:
                newest = m
    return newest


def _fresh_files(night_dir: str, since: float) -> list[str]:
    """The names of the files directly in `night_dir` written after `since`, sorted.

    The box's own verdict files (`_BOX_DERIVED`) do not count, the same rule as `_newest_any_mtime`. A
    stall row carries these names, so its alert names the writer that holds the night open. Until
    2026-11-11 the alert named no file, and each one cost a search of the folder by hand."""
    out = []
    for f in sorted(os.listdir(night_dir)):
        if f in _BOX_DERIVED:
            continue
        p = os.path.join(night_dir, f)
        if os.path.isfile(p) and os.path.getmtime(p) > since:
            out.append(f)
    return out


def _may_refill(captures_dir: str, dest: str, _dev=lambda p: os.stat(p).st_dev) -> bool:
    """May a night that HAS a marker go to `dest` again? Only when `dest` is on a disk of its own.

    An unmounted backup disk leaves its mount point: an empty folder on the disk below. The poller sees a
    folder there, and every old night would go to that disk and could fill it. So the file system of `dest`
    must be neither that of the captures nor that of `/`."""
    try:
        return _dev(dest) not in (_dev(captures_dir), _dev(os.sep))
    except OSError:
        return False


def pending_nights(
    captures_dir: str,
    active: "str | set[str]",
    marker: str = _MARKER,
    *,
    target: str | None = None,
    dest: str | None = None,
) -> list[str]:
    """Completed night dirs that still need mirroring — every `YYYY-MM-DD` except the `active` ones
    (the nights still being written). `active` is a set of night names (from diskguard.active_nights) so
    a session that ran past midnight, leaving TWO in-progress date dirs, protects both; a bare string is
    also accepted for the single-date case. Mirroring by file activity, not the wall clock, is what stops
    the live night being copied — and then marked done — the instant the clock ticks past midnight.

    ⚠️ THE MARKER IS NOT A ONE-WAY LATCH (CAPTURE-HOST-DEEP-AUDIT §C4). It used to be: any night
    carrying `.archived` was skipped forever, and nothing anywhere removes the marker. But
    `writers.night_dir` keys a folder on the SESSION'S START DATE, so an early-morning session and that
    evening's session share one `YYYY-MM-DD` dir with a multi-hour daytime lull between them — during
    which the night looks finished, gets mirrored, and is marked done. Everything written that evening
    then never reached the mirror, while `unarchived_nights` reported the copy confirmed (it checked
    only that `dest/<night>/` exists) and `prune_old_nights` deleted the local — and only complete —
    copy. Measured on the real box: 7 of 11 nights have a genuine premature-archive window, e.g.
    2026-07-20 quiet for 5.08 h with 828.8 MB written afterwards.

    So a night whose SOURCE has grown since the marker is offered again. `archive_night` is idempotent
    and size-diffed, so the re-offer costs only the new files.

    VIGIL-HARDENING-II §1.3 hardened the DESTINATION side of exactly this reasoning — "the marker
    records that a copy was MADE, not that it still EXISTS" — and the identical argument was never
    applied to the source side: not that the source has not GROWN since."""
    skip = {active} if isinstance(active, str) else set(active)
    out: list[str] = []
    again: list[str] = []
    look = dest is not None and _may_refill(captures_dir, dest)
    for n in diskguard.list_nights(captures_dir):
        if n in skip:
            continue  # still being written — not done yet
        nd = os.path.join(captures_dir, n)
        if not _grew_since_marker(nd, marker):  # a night with no marker counts as grown
            # Mirrored, and unchanged since. BUT IS THE COPY WHERE WE COPY TO TODAY? A new backup disk is
            # empty and a new target holds nothing, and the marker alone cannot say so.
            if (target is not None and _names_other_target(nd, target, marker)) or (
                look and dest is not None and not _mirror_matches(nd, os.path.join(dest, n), marker, mtime_lost(dest))
            ):
                again.append(n)
            continue
        out.append(n)
    # A night with no copy anywhere goes before an old one, so a disk that fills up holds the new night.
    return out + again


def unarchived_nights(captures_dir: str, dest: str | None = None, marker: str = _MARKER) -> set[str]:
    """Night dirs whose second copy cannot be CONFIRMED right now — the retention gate
    (VIGIL-OVERNIGHT-FINDINGS §P3.2). `diskguard.plan_prune` deletes by AGE alone, which treats "old"
    as "safe to lose". Age is not evidence of safety; a second copy you can currently see is.

    ⚠️ THE MARKER ALONE IS NOT THAT EVIDENCE. `.archived` records that a copy was once MADE, not that
    it still EXISTS. Measured on the real box 2026-07-25: 6 of 10 nights carried the marker while the
    backup volume was **absent** (`dest_present:false`) — so a marker-only gate would have happily
    deleted the on-box copy of a night whose mirror had gone away with the disk, losing both. When
    `dest` is given, a night counts as archived only if the marker is present AND `dest/<night>` is
    actually there; a dest that is missing entirely means NOTHING can be confirmed, so every night is
    protected.

    Passing `dest=None` falls back to marker-only (used where the destination is not knowable).

    ⚠️ NOR IS THE DESTINATION DIRECTORY'S EXISTENCE (CAPTURE-HOST-DEEP-AUDIT §C4). This checked only
    that `dest/<night>/` was there, which is satisfied by a mirror made when the night was half-written —
    the premature-archive case `pending_nights` now re-offers. Between the two, a night could be
    released to `prune_old_nights` while the local copy was the only COMPLETE one. Confirmation is now
    per-file: every source file must exist at the destination at the same size and mtime.

    Deliberately fails SAFE throughout: a night whose marker or mirror cannot be read (permission, I/O
    error on a failing disk — precisely when this runs hot) is reported unconfirmed, so the doubt
    protects the data instead of licensing its deletion."""
    nights = diskguard.list_nights(captures_dir)
    if dest is not None:
        try:
            if not os.path.isdir(dest):
                return set(nights)  # backup volume unmounted/gone — confirm nothing, keep all
        except OSError:
            return set(nights)
    out: set[str] = set()
    for n in nights:
        try:
            if not os.path.exists(os.path.join(captures_dir, n, marker)):
                out.add(n)
            elif dest is not None and not _mirror_matches(
                os.path.join(captures_dir, n), os.path.join(dest, n), marker, mtime_lost(dest)
            ):
                out.add(n)  # the copy is absent, or short of what the source holds
        except OSError:
            out.add(n)
    return out


def _mirror_matches(src: str, dst: str, marker: str, lost: bool = False) -> bool:
    """True only when every file under `src` — AT ANY DEPTH — is under `dst` by the rule of `_same_copy`. Fails
    SAFE (False) on anything it cannot read: an unconfirmed mirror must never license a delete.

    Size and mtime rather than a content hash on purpose — this runs in the storage poller against nights
    that are gigabytes. A mirror that stopped early shows up as missing or short files, and a file that was
    rewritten at the same length shows up by its mtime.

    Enumerates through `rel_files`, the same call `archive_night` copies from — so "what was confirmed"
    and "what was copied" are the same set by construction rather than by two functions happening to
    skip the same things (audit F1)."""
    try:
        if not os.path.isdir(dst):
            return False
        for rel in rel_files(src, marker):
            if not _same_copy(os.stat(os.path.join(src, rel)), os.stat(os.path.join(dst, rel)), lost):
                return False
    except OSError:
        return False
    return True


def archive_night(captures_dir: str, night: str, dest: str, marker: str = _MARKER, _copy=shutil.copy) -> int:
    """Mirror one night's files to `dest/<night>/`, then drop the marker. Idempotent: a file already at the
    destination with the same size and mtime is skipped, so a re-run after a partial copy only moves what differs.
    Returns the number of files actually copied. `_copy` is injectable for tests.

    The marker goes down only when the night still reads as this pass read it: the same files, each
    with the size and mtime it had before its copy. The marker holds the digest of that reading, so a
    file appended after its own copy must keep the marker away or make its digest differ. A night
    that changed during the pass stays unmarked, and the next cycle offers it again.

    REFUSES when `dest/<night>` is the night's own folder. Each file there is its own "copy", so the
    pass would copy nothing and then write the marker, and the retention gate would read one copy as two."""
    src = os.path.join(captures_dir, night)
    dst = os.path.join(dest, night)
    if same_folder(src, dst):
        raise OSError(
            errno.EINVAL, "the destination is the folder that holds the night, so no second copy is made", dst
        )
    os.makedirs(dst, exist_ok=True)
    copied = 0
    seen: dict[str, tuple[int, int]] = {}
    # `rel_files` (not a top-level listdir): a night is flat today, but the confirmer runs off this same
    # enumeration, so anything this loop declines to copy would otherwise be confirmed as mirrored
    # anyway — the F1 data-loss path. Copying at depth keeps the pair honest without a special case.
    rels = rel_files(src, marker)
    _drop_parts(dst, rels)
    for rel in rels:
        sp = os.path.join(src, rel)
        dp = os.path.join(dst, rel)
        st = os.stat(sp)
        seen[rel] = (st.st_size, st.st_mtime_ns)
        if os.path.exists(dp) and _same_copy(st, os.stat(dp), mtime_lost(dest)):
            continue  # already mirrored, unchanged — resume-safe
        os.makedirs(os.path.dirname(dp), exist_ok=True)
        _copy_whole(sp, dp, st, dest, _copy)
        copied += 1
    if _signatures(src, marker) == seen:
        write_marker(src, mount_target(dest), seen, marker)  # mark done so this night is not re-scanned
    return copied


def same_folder(a: str, b: str) -> bool:
    """True when both paths name ONE folder, by device and inode. The comparison is not on the text of
    the paths, so a symbolic link and a bind mount get the answer of the folder they lead to. A path
    that is not there names no folder."""
    try:
        sa, sb = os.stat(a), os.stat(b)
    except OSError:
        return False
    return (sa.st_dev, sa.st_ino) == (sb.st_dev, sb.st_ino)


def is_or_inside(outer: str, path: str) -> bool:
    """True when `path` IS the folder `outer`, or is a place inside it.

    `realpath` goes first, so a symbolic link gets the answer of the place it points at, and `commonpath`
    compares whole path components. Two different resolved paths can still name one folder (a bind
    mount), and `same_folder` finds that case."""
    rp, ro = os.path.realpath(path), os.path.realpath(outer)
    return os.path.commonpath([rp, ro]) == ro or same_folder(rp, ro)


def dest_in_captures(captures_dir: str, dest: str) -> bool:
    """True when `dest` IS the captures folder, or is a place inside it. A mirror there is no second copy."""
    return is_or_inside(captures_dir, dest)


def _signatures(night_dir: str, marker: str) -> dict[str, tuple[int, int] | None]:
    """Each file of the night → `(size, mtime_ns)` now. A file that lists and then cannot be stated
    reads `None`, which matches no signature a pass recorded, so the night stays unmarked."""
    out: dict[str, tuple[int, int] | None] = {}
    for rel in rel_files(night_dir, marker):
        try:
            st = os.stat(os.path.join(night_dir, rel))
        except OSError:
            out[rel] = None
        else:
            out[rel] = (st.st_size, st.st_mtime_ns)
    return out


def mirror_subtree(captures_dir: str, name: str, dest: str, _copy=shutil.copy) -> int:
    """Mirror one APPEND-FOREVER subtree (`stored/`, `cpap/`) to `dest/<name>/`. Returns files copied.

    Why this is not `archive_night` (audit F2, landed 2026-08-01). A night has a finished state, which
    is what the `.archived` marker records and what `pending_nights` reasons about. These trees never
    finish: a pull lands whenever a device comes off the charger, a harvest whenever the CPAP card is
    read. So there is no marker and no completion question — just a size-and-mtime mirror on every cycle,
    which is idempotent and copies only what is new.

    ⚠️ MIRRORING IS NOT A LICENCE TO DELETE. These trees stay outside `diskguard`, permanently: every
    pruning path goes through `list_nights`, whose `_NIGHT_RE` cannot match `stored` or `cpap`. Do not
    "unify" that later on the grounds that they now have a second copy — that is precisely the loop the
    F1 fix removed, where a confirmation gate ended up licensing the delete of the only complete copy.
    They are cheap to keep: measured before landing this, 1.5 MB and 534 MB against ~942 MB PER NIGHT.

    Refuses a night directory (those belong to `archive_night`, which knows not to touch an active one)
    and anything in `_INELIGIBLE_SUBTREES`."""
    if name in _INELIGIBLE_SUBTREES or diskguard._NIGHT_RE.match(name):
        return 0
    src = os.path.join(captures_dir, name)
    if not os.path.isdir(src):
        return 0  # not every box has every subtree
    dst = os.path.join(dest, name)
    copied = 0
    rels = rel_files(src)
    _drop_parts(dst, rels)
    for rel in rels:
        sp, dp = os.path.join(src, rel), os.path.join(dst, rel)
        st = os.stat(sp)
        if os.path.exists(dp) and _same_copy(st, os.stat(dp), mtime_lost(dest)):
            continue
        os.makedirs(os.path.dirname(dp), exist_ok=True)
        _copy_whole(sp, dp, st, dest, _copy)
        copied += 1
    return copied


def _why(e: OSError) -> str:
    """The errno name and message, for a reporter that must say WHY it could not look.

    `str(e)` alone gives `[Errno 13] Permission denied: '/x'`, which is already readable. The errno
    NAME is added because an operator reading a status page acts differently on EACCES than on EIO,
    and the number alone sends them to a table."""
    name = errno.errorcode.get(e.errno or 0, "?")
    return f"{name}: {e}"


def uncovered_subtrees(captures_dir: str, covered: "tuple[str, ...] | set[str]" = ()) -> list[dict]:
    """Directories under `captures/` that hold data but are OUTSIDE the mirror — reported, not fixed.

    The archive iterates strict `YYYY-MM-DD` night dirs (see the module header), so `stored/` and
    `cpap/` — the onboard device-flash pulls and the harvested CPAP EDFs — have exactly one copy. That
    is a defensible scope; it is not a defensible SILENCE, because the storage card's only signal today
    is a mirrored-nights count that reads as "the backup is working".

    Returns `[{name, files, bytes}]`, name-sorted, for any non-night directory that actually contains
    files. Empty when nothing is uncovered — a box that only records nights surfaces nothing and the
    monitor stays quiet. Best-effort throughout: this is a REPORTER, and it must never be able to
    disturb capture.

    A directory this cannot READ gets a third shape: `{name, files: None, bytes: None, unreadable}`.
    Null counts, never 0, and never a silent skip — `[]` already means "the mirror covers
    everything", so a refusal that returned it would make this reporter confirm a backup it never
    examined. An ABSENT `captures/` is different and stays `[]`: nothing exists to be uncovered,
    which is a measurement rather than a refusal.

    `covered` is what the archive now mirrors (`archive.include_subtrees`) and is SUBTRACTED, so this
    became the guard for the NEXT subtree someone adds rather than a permanent complaint about the two
    that are handled. A reporter that always fires is a reporter nobody reads."""
    out: list[dict] = []
    try:
        entries = sorted(os.scandir(captures_dir), key=lambda e: e.name)
    except FileNotFoundError:
        return out  # there is no captures/ here. A MEASUREMENT: nothing exists to be uncovered.
    except OSError as exc:
        # 🔴 NOT an empty list (CLAUDE.md ABSENCE IS NULL). `[]` is what this returns when the mirror
        # covers everything, and the module header says the card's only backup signal already reads
        # as "the backup is working". A silent refusal here makes this reporter CONFIRM a backup it
        # never looked at. So the refusal is reported, with NULL counts rather than a fabricated 0,
        # which is the rule the sibling test below already states for an unreadable subtree.
        return [
            {
                "name": os.path.basename(captures_dir.rstrip("/")) or captures_dir,
                "files": None,
                "bytes": None,
                "unreadable": _why(exc),
            }
        ]
    nights = set(diskguard.list_nights(captures_dir))
    skip = nights | set(covered) | _INELIGIBLE_SUBTREES
    for e in entries:
        try:
            if not e.is_dir() or e.name in skip or e.name.startswith("."):
                continue
            files = size = 0
            # `rel_files`' own default IS `_MARKER`, and naming it again here only produced a
            # mutant no input can distinguish. The marker's exclusion has its own test below.
            for rel in rel_files(e.path):
                files += 1
                size += os.path.getsize(os.path.join(e.path, rel))
        except OSError as err:
            # Best-effort still means never SILENT. A skipped subtree used to vanish from a report
            # whose emptiness means "all covered", so the one directory we could not read was
            # indistinguishable from one that does not exist. Null counts, never 0 — a count of zero
            # for a directory nobody read is the fabricated absence this module rejects everywhere.
            out.append({"name": e.name, "files": None, "bytes": None, "unreadable": _why(err)})
            continue
        if files:
            out.append({"name": e.name, "files": files, "bytes": size})
    return out
