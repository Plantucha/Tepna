# tepna-capture — diskguard.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# STORAGE GUARD. The box writes ~1.2 GB/night, unattended, forever. Nothing here used to watch the disk,
# so a full filesystem turned every subsequent night into a silent loss: StreamWriter's fsync just started
# failing and the capture kept "running". This module gives the daemon two cheap, SAFE tools:
#
#   • disk_report()  — how much room is left (surfaced in status.json + the alert path).
#   • plan_prune()   — WHICH old nights to delete under an explicit age-retention policy.
#
# Deliberately conservative: pruning is AGE-BASED and OPT-IN (keep_nights <= 0 disables it entirely). A
# low-free-space condition is an *alert*, never an excuse to auto-delete this week's data to chase bytes —
# eating recent recordings to free space would trade a disk warning for an unrecoverable data loss, which
# is strictly worse. So the emergency signal is loud, and the deletion is bounded by the retention count.
from __future__ import annotations

import collections
import os
import re
import datetime
import shutil
import time
from collections.abc import Callable

# A night directory is EXACTLY writers.night_dir()'s layout: <root>/captures/YYYY-MM-DD. Matching on the
# strict date shape means the sibling `incoming/` and `stored/` dirs (and anything else) are never touched.
_NIGHT_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_GiB = 1024**3


def disk_report(path: str, min_free_gb: float = 0.0) -> dict:
    """Free/total bytes for the filesystem holding `path`, plus a `low` flag when free < min_free_gb.

    `path` need not exist yet — we walk up to the nearest existing parent so a not-yet-created root still
    reports the filesystem it will live on (rather than raising). A relative path resolves against the
    working directory first, so its walk lands on that volume, never on "/" (Shrike report 846 S2)."""
    probe = os.path.abspath(path)  # absolute, so each dirname step ends on "/" and never on ""
    # BOUNDED by the path's own depth, never a hand-advanced `while`: every step drops one component, so
    # depth steps reach "/" — and a mutated loop condition then times out a test (UNDECIDED, which the
    # mutation gate refuses) instead of failing it (CLAUDE.md §🧪).
    # NO `break`: once the probe exists, each later step leaves it where it is. A `break` here had an
    # equivalent mutant (`continue` does the same nothing), and this form has none.
    for _ in range(probe.count(os.sep)):
        if not os.path.exists(probe):
            probe = os.path.dirname(probe)
    u = shutil.disk_usage(probe)
    free_gb = u.free / _GiB
    return {
        "free_gb": round(free_gb, 2),
        "total_gb": round(u.total / _GiB, 2),
        # ∅ None when the filesystem reports no size: a free FRACTION of an unknown total is not
        # computable, and 0.0 read as "the disk is full" (ABSENCE-SURVEY ac55d2678d14).
        "free_pct": round(100 * u.free / u.total, 1) if u.total else None,
        "low": bool(min_free_gb > 0 and free_gb < min_free_gb),
    }


def tree_bytes(path: str) -> int | None:
    """Bytes held under `path`, or None when no such tree exists.

    ∅ ABSENCE IS NULL: 0 is the legal answer for a tree that EXISTS and is empty, so a consumer reading
    0 for an absent tree cannot tell "nothing there" from "not there". That is the whole defect this
    measures: the derived 31-day tree was tens of gigabytes that no surface named.

    BYTES, not gibibytes. A rounded gibibyte hides every difference under ~5 MB, so a reader cannot see
    a small tree change at all and a test cannot pin one. `as_gb` rounds at the display boundary.

    `os.walk` does not follow symbolic links, and that default is load-bearing: a link out of the tree
    would count another volume's bytes here, or walk a loop. `lstat` reads the link itself. An entry
    that cannot be read drops out of the sum, because a size report on the capture loop reports and
    never raises.

    ONE FILE WITH TWO NAMES COUNTS ONCE. The stitch links one output into several tool folders, so a sum
    per name would report bytes that no deletion gives back.
    """
    if not os.path.isdir(path):
        return None
    sizes: dict[tuple[int, int], int] = {}
    for dirpath, _dirnames, filenames in os.walk(path):
        for name in filenames:
            try:
                st = os.lstat(os.path.join(dirpath, name))
            except OSError:
                continue  # one unreadable entry drops out; every later entry still counts
            sizes[(st.st_dev, st.st_ino)] = st.st_size
    return sum(sizes.values())


def as_gb(nbytes: int | None) -> float | None:
    """Gibibytes for display, to two decimals. None in, None out: an absent measurement never becomes a
    number, which is the same contract `disk_report`'s `free_pct` keeps for an unknown total."""
    if nbytes is None:
        return None
    return round(nbytes / _GiB, 2)


def list_nights(captures_dir: str) -> list[str]:
    """Sorted (oldest first) YYYY-MM-DD night directory names under `captures_dir`. [] if absent."""
    try:
        entries = os.listdir(captures_dir)
    except OSError:
        return []
    return sorted(n for n in entries if _NIGHT_RE.match(n) and os.path.isdir(os.path.join(captures_dir, n)))


#: Night-directory names that are the BOX TALKING ABOUT ITSELF, never capture activity. A stall row is
#: filed INTO the night it was sampled in, so counting that write as activity let one row keep a
#: FINISHED night active, and the next stall then landed in the same finished night (board 14000,
#: 2026-12-07). A test pins this set equal to `loss_audit.STALLS_FILE`: diskguard is the bottom of the
#: import order and reads nothing from the audit side.
NOT_ACTIVITY = frozenset({"STALLS.jsonl"})


#: A change of the wall clock against the monotonic clock larger than this is a step. A clock that NTP slews
#: moves less than 2 s in an hour, and the settle times are minutes.
CLOCK_STEP_S = 5.0


class SteppedClock:
    """The wall clock for a file age, corrected for a recent step ahead.

    A file age is the wall clock minus an `mtime`. A step ahead by more than the settle time made each file
    look old, so a night that still recorded read as settled until its next write. The monotonic clock does
    not step, so a change in the distance between the two clocks is the step. For one settle time after a
    step is SEEN, `now` gives the time that the earlier frame would show. After that, each file from before
    the step is older than the settle time in both frames, and the correction ends."""

    def __init__(self, wall=time.time, mono=time.monotonic) -> None:
        self._wall, self._mono = wall, mono
        self._offset = wall() - mono()
        self._left: collections.deque[tuple[float, float]] = collections.deque(maxlen=16)  # (seen at, old offset)

    def now(self, settle_sec: float) -> float:
        """The earliest time of the frames that a file of the last `settle_sec` can have its `mtime` in."""
        wall, mono = self._wall(), self._mono()
        offset = wall - mono
        if abs(offset - self._offset) > CLOCK_STEP_S:
            self._left.append((mono, self._offset))
        self._offset = offset
        # A copy, because worker threads ask this clock too, and one can append while another one reads.
        return min([wall, *(mono + old for seen, old in list(self._left) if mono - seen < settle_sec)])


#: One for the process, made at import, so it also sees a step before the first question.
_CLOCK = SteppedClock()


def stepped_now(window_sec: float) -> float:
    """The time for a file age that a test compares with `window_sec` (see `SteppedClock`)."""
    return _CLOCK.now(window_sec)


def active_nights(captures_dir: str, settle_sec: float, _now: Callable[[], float] | None = None) -> set[str]:
    """Night dirs still being WRITTEN — any file modified within `settle_sec`. This is the anchor a
    24/7 daemon needs at midnight: a session that started before midnight keeps appending to its
    START-date folder well past 00:00, so the wall-clock date is the WRONG key for "which night is in
    progress" — file activity is the right one. Everything reading (QC), mirroring (archive), or pruning
    (retention) a night must treat an active night as untouchable and act only on settled ones.

    Returns a set — a cross-midnight reconnect that opened a fresh date dir can leave TWO active at once
    (the pre- and post-midnight folders), and both must be protected. `_now` is injectable for tests;
    without it the time comes from `SteppedClock`, so a step of the wall clock does not settle a night.

    NOT THE SOLID-NIGHT SETTLE TRIGGER. A night's verdict is owed when night N's own newest DEVICE-data write
    is `settle_sec` old (`nightqc.data_settled`), seen on the next loss-poller tick. Night N+1's first write
    is not consulted, and any device still writing into N — worn past the next night's first file — holds N
    open until its last write plus the settle window. This set answers a wider question (any file at all)."""
    now = stepped_now(settle_sec) if _now is None else _now()
    out: set[str] = set()
    for n in list_nights(captures_dir):
        d = os.path.join(captures_dir, n)
        try:
            for f in os.listdir(d):
                if f in NOT_ACTIVITY:
                    continue  # the box writing about the night is not the night being written
                p = os.path.join(d, f)
                try:
                    fresh = os.path.isfile(p) and (now - os.path.getmtime(p)) < settle_sec
                except FileNotFoundError:
                    # ONE FILE went away between the two calls: a `.tmp` that a writer renamed into
                    # place. That says nothing about the other files, so the scan reads them. This
                    # error stopped the scan of the whole night before, and a night with a new stream
                    # behind the temporary file read as settled: the unsafe direction for this set.
                    continue  # this one file only: the scan reads the other files
                if fresh:
                    out.add(n)
                    break
        except FileNotFoundError:
            continue  # from `listdir` only: a night that vanished mid-scan is genuinely not active
        except OSError:
            # ANY OTHER failure to read the night means we do not KNOW whether it is being written —
            # EACCES, EIO on a failing disk, EMFILE on a busy daemon. This set's only consumer is a
            # protect-list for destructive work, so unknown must mean PROTECTED. Skipping (the old
            # behaviour) made an unreadable night look settled and therefore prunable, i.e. the doubt
            # licensed the delete. Fail safe in the direction that keeps data.
            out.add(n)
    return out


def _calendar_day(name: str) -> bool:
    """True when a date-shaped name is a real calendar day. `_NIGHT_RE` checks the shape only."""
    try:
        datetime.date.fromisoformat(name)
    except ValueError:
        return False
    return True


def plan_prune(
    nights: list[str], keep_nights: int, protect: set[str] | None = None, today: str | None = None
) -> list[str]:
    """Which nights to delete: everything OLDER than the newest `keep_nights`, minus any in `protect`.
    The plan protects nothing by itself, so the CALLER puts tonight's date in `protect`. Oldest-first.

    keep_nights <= 0 disables pruning entirely (returns []): deleting a user's recordings must be an
    explicit, configured choice, never a silent default.

    ONLY A NIGHT HOLDS A RETENTION SLOT (Shrike report 846 S1). A date-shaped name that is no calendar
    day (`2026-13-45`), or one dated after `today` (a clock fault, a restored tree, a hand-made dir),
    is not a night this policy kept. It takes no slot, so it cannot push a real night out of the
    window, and it is never stale, so the plan never deletes it."""
    if keep_nights is None or keep_nights <= 0:
        return []
    dated = [n for n in nights if _calendar_day(n) and (today is None or n <= today)]
    protect = protect or set()
    # The newest keep_nights are retained; the rest are stale. The count is explicit, so no guard
    # duplicates what a slice already does (a `len <= keep` early return had an equivalent mutant).
    stale = dated[: max(len(dated) - keep_nights, 0)]
    return [n for n in stale if n not in protect]


def prune_old_nights(
    captures_dir: str,
    keep_nights: int,
    protect: set[str] | None = None,
    _rm=shutil.rmtree,
    *,
    today: str | None = None,
    failed: dict[str, str] | None = None,
) -> list[str]:
    """Execute plan_prune() against the real tree: rmtree each stale night, return the ones removed. A
    delete that fails (permission/race) is skipped, not fatal — freeing space must never crash capture.
    `_rm` is injectable so the planning can be exercised without touching disk.

    A FAILED DELETE IS NOT "NOTHING TO PRUNE" (Shrike report 846 F1). The caller hands in `failed`, and
    each night whose delete failed lands there with the error text, so the status can name it."""
    removed = []
    for n in plan_prune(list_nights(captures_dir), keep_nights, protect, today):
        try:
            _rm(os.path.join(captures_dir, n))
            removed.append(n)
        except OSError as e:
            # THE APPEND IS INSIDE THE TRY, deliberately: a night whose delete failed is not reported
            # as removed, so the returned list is what actually went. Freeing space must never crash
            # capture (docstring above), but it must not lie about it either.
            if failed is not None:
                failed[n] = str(e)
    return removed
