# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The STALE-STAMP guard in `resumable_set`.

2026-10-14: a 06:31 O2Ring file-set was resumed at 18:01 for a 21:53 session because a
stored-session pull had freshened the files' MTIME. MTIME is not data-recency. The evening
data was written to morning-stamped files, which banded to the wrong night (10/13 instead
of 10/14), and the 10/14 night showed no O2Ring.

The guard: if the set's stamp is older than the resume window by an order of magnitude
(> window * 12), do not resume — even if MTIME is fresh. Mint a fresh set instead.
"""

import datetime as dt
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from writers import resumable_set


def _make_set(tmpdir, stamp_str, mtime_age_s):
    """Create a fake device file-set with the given stamp and MTIME age."""
    d = os.path.join(tmpdir, "2026-10-14")
    os.makedirs(d, exist_ok=True)
    fname = f"Wellue_O2Ring-S_S8AW2100_{stamp_str}_PPG.txt"
    path = os.path.join(d, fname)
    with open(path, "w") as f:
        f.write("# test\n")
    # Set MTIME to now - age
    ts = dt.datetime.now().timestamp() - mtime_age_s
    os.utime(path, (ts, ts))
    return d


def test_stale_stamp_is_not_resumed_even_with_fresh_mtime():
    """The 2026-10-14 bug: 06:31 stamp, fresh MTIME (touched by pull), resumed at 18:01."""
    with tempfile.TemporaryDirectory() as tmp:
        ndir = _make_set(tmp, "20261014063118", mtime_age_s=60)  # MTIME 1 min ago
        now = dt.datetime(2026, 10, 14, 18, 1, 38)
        # Stamp is 11.5h old, MTIME is 1 min old — must NOT resume
        result = resumable_set(ndir, "Wellue", "O2Ring-S", "S8AW2100", now, window_s=300)
        assert result is None, f"resumed a stale stamp: {result}"


def test_fresh_stamp_with_fresh_mtime_is_resumed():
    """Normal case: daemon restart 2 min into a session resumes it."""
    with tempfile.TemporaryDirectory() as tmp:
        ndir = _make_set(tmp, "20261014180100", mtime_age_s=60)
        now = dt.datetime(2026, 10, 14, 18, 3, 0)
        result = resumable_set(ndir, "Wellue", "O2Ring-S", "S8AW2100", now, window_s=300)
        assert result is not None, "should resume a fresh set"
        assert result[0] == dt.datetime(2026, 10, 14, 18, 1, 0)


def test_old_mtime_is_not_resumed():
    """Unchanged behavior: a set that hasn't been touched in hours is not resumed."""
    with tempfile.TemporaryDirectory() as tmp:
        ndir = _make_set(tmp, "20261014063118", mtime_age_s=7200)  # MTIME 2h ago
        now = dt.datetime(2026, 10, 14, 18, 1, 38)
        result = resumable_set(ndir, "Wellue", "O2Ring-S", "S8AW2100", now, window_s=300)
        assert result is None


# A SYNTHETIC EPOCH for the window arithmetic. The MTIME window is an instant question, so
# `resumable_set` reads a real epoch for it; a test that ages its own files must hand over the same
# reference it aged them from, or the age it means to measure is the age since the REAL clock.
_REF = 1760000000.0


def test_mtime_exactly_at_window_does_not_resume():
    """At exactly `window_s` of MTIME age the `>=` refuses.

    The reference is passed, never left to the clock: `now` is a 2026-10-14 civil stamp, and the real
    clock is hours or months away from it, so an unpassed reference refuses every set for the wrong
    reason and this boundary stops deciding anything."""
    with tempfile.TemporaryDirectory() as tmp:
        now = dt.datetime(2026, 10, 14, 18, 6, 38)
        d = os.path.join(tmp, "2026-10-14")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "Wellue_O2Ring-S_S8AW2100_20261014180100_PPG.txt")
        with open(path, "w") as f:
            f.write("# test\n")
        os.utime(path, (_REF - 300, _REF - 300))  # exactly window_s before the reference
        result = resumable_set(d, "Wellue", "O2Ring-S", "S8AW2100", now, 300, now_epoch=_REF)
        assert result is None, "at exactly window_s, should NOT resume (>=)"


def test_one_second_inside_the_window_resumes():
    """The anti-vacuity twin of the boundary above: one second younger and the same set resumes.

    Without this leg a refusal that came from somewhere else would read as the boundary working."""
    with tempfile.TemporaryDirectory() as tmp:
        now = dt.datetime(2026, 10, 14, 18, 6, 38)
        d = os.path.join(tmp, "2026-10-14")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "Wellue_O2Ring-S_S8AW2100_20261014180100_PPG.txt")
        with open(path, "w") as f:
            f.write("# test\n")
        os.utime(path, (_REF - 299, _REF - 299))
        result = resumable_set(d, "Wellue", "O2Ring-S", "S8AW2100", now, 300, now_epoch=_REF)
        assert result is not None, "one second inside the window must resume"
        assert result[0] == dt.datetime(2026, 10, 14, 18, 1, 0)


def test_a_stamp_exactly_twelve_windows_old_still_resumes():
    """The stale-stamp guard is `>`, so the order of magnitude itself is still resumable.

    An hour-old stamp with a live MTIME is the long session that never stopped, and the guard above it
    exists for the 11.5 h case. This leg holds the line where it is, rather than one window either
    side of it."""
    with tempfile.TemporaryDirectory() as tmp:
        ndir = _make_set(tmp, "20261014170138", mtime_age_s=60)  # 3600 s = window_s * 12
        now = dt.datetime(2026, 10, 14, 18, 1, 38)
        result = resumable_set(ndir, "Wellue", "O2Ring-S", "S8AW2100", now, window_s=300)
        assert result is not None, "exactly twelve windows is not yet stale"
        assert result[0] == dt.datetime(2026, 10, 14, 17, 1, 38)


def test_a_stamp_thirteen_windows_old_is_refused():
    """One window past the guard refuses, which pins the multiplier as well as the comparison."""
    with tempfile.TemporaryDirectory() as tmp:
        ndir = _make_set(tmp, "20261014165638", mtime_age_s=60)  # 3900 s = window_s * 13
        now = dt.datetime(2026, 10, 14, 18, 1, 38)
        result = resumable_set(ndir, "Wellue", "O2Ring-S", "S8AW2100", now, window_s=300)
        assert result is None, f"thirteen windows is stale: {result}"


def test_max_uses_mtime_not_lexicographic():
    """The winner is the newest WRITE, and on a tie the folder the session is in — never the NAME.

    A file name is input, not evidence. A restored backup, a hand-copied set or a box whose clock was
    wrong when it wrote can all put a LATER stamp in the previous day's folder. Under tuple ordering
    that name outranks a set that wrote at the same instant in today's folder, and the recording then
    appends to yesterday's directory. So the planted stamp here is the LARGER one, which is what makes
    the two orderings disagree. The old leg planted the smaller one and passed either way."""
    with tempfile.TemporaryDirectory() as tmp:
        ndir = os.path.join(tmp, "2026-10-14")
        prev = os.path.join(tmp, "2026-10-13")  # `prev_night_dir` derives this name
        os.makedirs(ndir, exist_ok=True)
        os.makedirs(prev, exist_ok=True)
        for d, stamp in [(ndir, "20261014180000"), (prev, "20261015120000")]:
            path = os.path.join(d, f"Wellue_O2Ring-S_S8AW2100_{stamp}_PPG.txt")
            with open(path, "w") as f:
                f.write("# test\n")
            os.utime(path, (_REF - 60, _REF - 60))  # ONE instant, so only the tie-break decides
        now = dt.datetime(2026, 10, 14, 18, 5, 0)
        result = resumable_set(ndir, "Wellue", "O2Ring-S", "S8AW2100", now, 300, now_epoch=_REF)
        assert result is not None
        assert result[1] == ndir, f"today's folder must win the tie, got {result[1]}"
        assert result[0] == dt.datetime(2026, 10, 14, 18, 0, 0), result[0]

        # 🔴 ANTI-VACUITY: the two orderings really do disagree on this input.
        cands = [(_REF - 60, "20261014180000", ndir), (_REF - 60, "20261015120000", prev)]
        assert max(cands, key=lambda c: c[0])[2] == ndir
        assert max(cands)[2] == prev
