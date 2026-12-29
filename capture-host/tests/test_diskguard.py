# tepna-capture — tests/test_diskguard.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
import os
import shutil
import time

import pytest

import diskguard


def test_disk_report_reports_free_and_total(tmp_path):
    r = diskguard.disk_report(str(tmp_path))
    assert r["total_gb"] > 0 and 0 <= r["free_pct"] <= 100 and r["low"] is False


def test_disk_report_free_pct_rounds_to_one_decimal(tmp_path, monkeypatch):
    import collections

    usage = collections.namedtuple("usage", "total used free")
    monkeypatch.setattr(diskguard.shutil, "disk_usage", lambda p: usage(3000, 2000, 1000))
    assert diskguard.disk_report(str(tmp_path))["free_pct"] == 33.3


def test_disk_report_low_flag(tmp_path):
    r = diskguard.disk_report(str(tmp_path), min_free_gb=1e9)  # no disk has an exabyte free
    assert r["low"] is True


def test_disk_report_walks_up_to_an_existing_parent(tmp_path):
    missing = tmp_path / "not" / "yet" / "here"  # nonexistent → walks up to tmp_path
    r = diskguard.disk_report(str(missing))
    assert r["total_gb"] > 0


def test_disk_report_relative_path_bottoms_out_at_root():
    r = diskguard.disk_report("nonexistent-relative-xyz/a/b")  # relative + absent → resolves to "/"
    assert r["total_gb"] > 0


def _mk_nights(cap, names):
    for n in names:
        os.makedirs(os.path.join(cap, n), exist_ok=True)


def test_list_nights_only_returns_date_dirs(tmp_path):
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-01", "2026-07-03", "2026-07-02"])
    os.makedirs(str(cap / "incoming"), exist_ok=True)  # a non-date sibling must be ignored
    os.makedirs(str(cap / "stored"), exist_ok=True)
    (cap / "2026-07-01" / "f.txt").write_text("x")  # a file inside is fine
    (cap / "notadate.txt").write_text("x")  # a stray file, not a dir
    assert diskguard.list_nights(str(cap)) == ["2026-07-01", "2026-07-02", "2026-07-03"]


def test_list_nights_missing_dir_is_empty():
    assert diskguard.list_nights("/no/such/captures/dir") == []


def test_active_nights_flags_only_recently_written(tmp_path):
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-17", "2026-07-18", "2026-07-19"])
    (cap / "2026-07-17" / "old.txt").write_text("x")  # aged well past the settle window
    os.utime(cap / "2026-07-17" / "old.txt", (0, 1000.0))
    (cap / "2026-07-19" / "live.txt").write_text("x")  # freshly written → active
    # 2026-07-18 has NO files at all → never active
    now = os.path.getmtime(cap / "2026-07-19" / "live.txt") + 1
    assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == {"2026-07-19"}


def test_a_STALLS_row_filed_INTO_a_night_is_NOT_night_activity(tmp_path):
    """Board 14000, 2026-12-07. The stall sampler files a row into the night it sampled, so counting that
    write as activity made the write its own evidence: one row kept a FINISHED night active, which kept
    it off the archive and the prune list, and the next stall landed in the same finished night.

    The set is pinned to the audit side's own constant, because diskguard imports nothing from there."""
    import loss_audit

    assert diskguard.NOT_ACTIVITY == frozenset({loss_audit.STALLS_FILE})
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-18", "2026-07-19"])
    (cap / "2026-07-18" / loss_audit.STALLS_FILE).write_text('{"lag_ms":900}\n')
    (cap / "2026-07-19" / "live.txt").write_text("x")
    now = os.path.getmtime(cap / "2026-07-19" / "live.txt") + 1
    assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == {"2026-07-19"}


def test_a_fresh_file_LISTED_AFTER_the_stall_row_still_marks_the_night_active(tmp_path, monkeypatch):
    """The skip continues the scan; it does not end it. `os.listdir` order is arbitrary, so this test
    fixes it with the stall row first. A `break` there reads a night as settled while a device writes
    into it, and this set is the protect-list the archive and retention read."""
    import loss_audit

    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-19"])
    (cap / "2026-07-19" / loss_audit.STALLS_FILE).write_text('{"lag_ms":900}\n')
    (cap / "2026-07-19" / "live.txt").write_text("x")
    real = os.listdir
    monkeypatch.setattr(diskguard.os, "listdir", lambda d: sorted(real(d), key=lambda f: f != loss_audit.STALLS_FILE))
    now = os.path.getmtime(cap / "2026-07-19" / "live.txt") + 1
    assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == {"2026-07-19"}


def test_a_write_EXACTLY_settle_sec_old_is_NOT_activity(tmp_path):
    """The bound is strict, and the injected clock makes the boundary exact rather than raced. At
    exactly `settle_sec` the newest write is as old as the window, so the night has settled."""
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-19"])
    p = cap / "2026-07-19" / "live.txt"
    p.write_text("x")
    t = 1765000000
    os.utime(p, (t, t))
    assert diskguard.active_nights(str(cap), 600.0, _now=lambda: t + 600.0) == set()
    assert diskguard.active_nights(str(cap), 600.0, _now=lambda: t + 599.5) == {"2026-07-19"}


def test_a_night_that_VANISHED_mid_scan_does_not_END_the_scan(tmp_path, monkeypatch):
    """`continue`, never `break`. One dir removed between the listing and the read would otherwise hide
    every later night's activity, and an active night read as settled is one retention may delete."""
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-18", "2026-07-19"])
    (cap / "2026-07-19" / "live.txt").write_text("x")
    real = os.listdir

    def listdir(d):
        if d.endswith("2026-07-18"):
            raise FileNotFoundError(d)
        return real(d)

    monkeypatch.setattr(diskguard.os, "listdir", listdir)
    now = os.path.getmtime(cap / "2026-07-19" / "live.txt") + 1
    assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == {"2026-07-19"}


def test_active_nights_cross_midnight_returns_both(tmp_path):
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-18", "2026-07-19"])
    for n in ("2026-07-18", "2026-07-19"):
        (cap / n / "live.txt").write_text("x")  # both just written → both active
    now = max(os.path.getmtime(cap / n / "live.txt") for n in ("2026-07-18", "2026-07-19")) + 1
    assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == {"2026-07-18", "2026-07-19"}


def _flaky_listdir(monkeypatch, night, exc):
    real_listdir = os.listdir

    def flaky(path):
        if path.endswith(night):
            raise exc  # the inner per-night scan explodes
        return real_listdir(path)

    monkeypatch.setattr(diskguard.os, "listdir", flaky)


def test_active_nights_vanished_night_is_not_active(tmp_path, monkeypatch):
    """A night that genuinely disappeared mid-scan is not being written to. Never a crash."""
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-19"])
    _flaky_listdir(monkeypatch, "2026-07-19", FileNotFoundError("gone"))
    assert diskguard.active_nights(str(cap), 600) == set()


def test_active_nights_unreadable_night_is_PROTECTED_not_skipped(tmp_path, monkeypatch):
    """Changed deliberately 2026-07-25 (VIGIL-HARDENING-II §1.2). This asserted `== set()` for a bare
    OSError, i.e. it PINNED a fail-open: the only consumer of this set is the protect-list for pruning,
    so an unreadable night looked settled and therefore prunable — the doubt licensed the delete.
    EACCES/EIO/EMFILE all land here, and EIO on a failing disk is exactly when this runs hot."""
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-19"])
    for exc in (PermissionError("denied"), OSError("EIO"), OSError(24, "Too many open files")):
        _flaky_listdir(monkeypatch, "2026-07-19", exc)
        assert diskguard.active_nights(str(cap), 600) == {"2026-07-19"}, (
            f"an unreadable night must be protected, not swept ({exc!r})"
        )


def _one_file_fails(monkeypatch, name, exc):
    """`listdir` gives the names in sorted order, and the age read of `name` stops with `exc`. The file
    is there for `isfile`: this is the file that goes away between the two calls of the scan."""
    real_listdir, real_getmtime = os.listdir, os.path.getmtime

    def getmtime(path):
        if os.path.basename(path) == name:
            raise exc
        return real_getmtime(path)

    monkeypatch.setattr(diskguard.os, "listdir", lambda path: sorted(real_listdir(path)))
    monkeypatch.setattr(diskguard.os.path, "getmtime", getmtime)


def _night_with(cap, night, old=(), new=()):
    """A made-up night: each `old` file is far past the settle time, each `new` file is fresh. Returns
    a `now` one second after the fresh files."""
    _mk_nights(str(cap), [night])
    for f in (*old, *new):
        (cap / night / f).write_text("x")
    now = os.path.getmtime(cap / night) + 1
    for f in old:
        os.utime(cap / night / f, (0, 1000.0))
    return now


def test_PLANT_one_file_that_goes_away_does_not_hide_a_new_stream_behind_it(tmp_path, monkeypatch):
    """The temporary file is first in the scan and a new stream is second. One file that goes away skips
    that file only, so the night is active. PLANT: the error stops the scan of the night (the code
    before), or the scan stops at that file (`break`): the set is empty."""
    cap = tmp_path / "captures"
    now = _night_with(cap, "2026-07-19", old=["a.tmp"], new=["b_ECG.txt"])
    _one_file_fails(monkeypatch, "a.tmp", FileNotFoundError("renamed into place"))
    assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == {"2026-07-19"}


def test_PLANT_the_same_file_beside_old_files_only_is_a_settled_night(tmp_path, monkeypatch):
    """The same temporary file, and each other file is old. A file that is gone is not a write in
    progress, so the night is settled. PLANT: the file that went away keeps the night active."""
    cap = tmp_path / "captures"
    now = _night_with(cap, "2026-07-19", old=["a.tmp", "b_ECG.txt", "c_ACC.txt"])
    _one_file_fails(monkeypatch, "a.tmp", FileNotFoundError("renamed into place"))
    assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == set()


def test_PLANT_each_other_error_on_one_file_keeps_the_night_active(tmp_path, monkeypatch):
    """Only "file not found" skips a file. With each other error the scan does not know if the night
    records, and the set protects from deletion, so the night stays active. The other files are old
    here: the error alone keeps it. PLANT: the skip takes each `OSError`, and the set is empty."""
    cap = tmp_path / "captures"
    now = _night_with(cap, "2026-07-19", old=["a.tmp", "b_ECG.txt"])
    for exc in (PermissionError("denied"), OSError("EIO")):
        _one_file_fails(monkeypatch, "a.tmp", exc)
        assert diskguard.active_nights(str(cap), 600, _now=lambda: now) == {"2026-07-19"}, repr(exc)


def test_active_nights_missing_dir_is_empty():
    assert diskguard.active_nights("/no/such/captures", 600) == set()


def test_plan_prune_keeps_the_newest_n():
    nights = ["2026-07-01", "2026-07-02", "2026-07-03", "2026-07-04"]
    assert diskguard.plan_prune(nights, keep_nights=2) == ["2026-07-01", "2026-07-02"]


def test_plan_prune_disabled_when_keep_is_zero_or_negative():
    nights = ["2026-07-01", "2026-07-02", "2026-07-03"]
    assert diskguard.plan_prune(nights, keep_nights=0) == []
    assert diskguard.plan_prune(nights, keep_nights=-1) == []


def test_plan_prune_noop_when_under_the_limit():
    assert diskguard.plan_prune(["2026-07-01", "2026-07-02"], keep_nights=5) == []


def test_plan_prune_never_touches_a_protected_night():
    nights = ["2026-07-01", "2026-07-02", "2026-07-03"]
    # keep 1 → 07-01 and 07-02 are stale, but 07-01 is protected (e.g. an active pull), so only 07-02 goes
    assert diskguard.plan_prune(nights, keep_nights=1, protect={"2026-07-01"}) == ["2026-07-02"]


def test_prune_old_nights_removes_the_stale_dirs(tmp_path):
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-01", "2026-07-02", "2026-07-03"])
    removed = diskguard.prune_old_nights(str(cap), keep_nights=1)
    assert removed == ["2026-07-01", "2026-07-02"]
    assert diskguard.list_nights(str(cap)) == ["2026-07-03"]


def test_prune_old_nights_swallows_a_delete_error(tmp_path):
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-01", "2026-07-02", "2026-07-03"])

    def boom(_p):
        raise OSError("busy")

    removed = diskguard.prune_old_nights(str(cap), keep_nights=1, _rm=boom)
    assert removed == []  # nothing removed, nothing raised
    assert diskguard.list_nights(str(cap)) == ["2026-07-01", "2026-07-02", "2026-07-03"]


# ── mutation-audit leads, 2026-08-02 (tools/mutate.py) ───────────────────────────────────────────────
# diskguard.py measured 73/106 mutants killed at 100% statement+branch coverage. The survivor below is
# the one that matters: it is the flag the low-disk alert reads, and the alert is what tells an operator
# the box is about to stop recording.


def test_low_is_FALSE_when_a_threshold_is_set_and_the_disk_is_healthy(tmp_path):
    """Kills `min_free_gb > 0 and free_gb < min_free_gb` → `or`.

    The two existing low-flag tests cover both outcomes and still miss this: one uses the DEFAULT
    threshold of 0.0 (so `min_free_gb > 0` is False either way) and the other uses 1e9 (so it is True
    either way). Neither exercises the only configuration the box actually runs — `min_free_gb: 2`
    against a disk with plenty free. Under the mutant `low` is True whenever a threshold is set at all,
    i.e. the low-disk alert fires on every poll, forever, and the suite cannot see it."""
    r = diskguard.disk_report(str(tmp_path), min_free_gb=0.001)  # a threshold no real disk trips
    assert r["free_gb"] > 0.001, "precondition: this filesystem has room"
    assert r["low"] is False, "a healthy disk with a threshold set must not read as low"


def test_free_gb_keeps_two_decimals(tmp_path):
    """Kills `round(free_gb, 2)` → `round(free_gb, None)`, which returns an int.

    Small, but `free_gb` is a SURFACED number — it goes into status.json, the storage card and the
    low-disk alert text. Nothing asserted its shape, so the suite would not notice it losing its
    fractional part."""
    r = diskguard.disk_report(str(tmp_path))
    assert isinstance(r["free_gb"], float), f"free_gb must stay fractional, got {r['free_gb']!r}"
    assert round(r["free_gb"], 2) == r["free_gb"]


# ── disk_report: the walk-up, the rounding, and the low flag ────────────────────────────────────────
# The box writes ~1.5 GB/night and a full filesystem makes fsync fail while the daemon still looks
# alive, so this report is the only thing standing between "running" and "silently not recording".
# 19 tests asserted what it returns for paths that EXIST; nothing observed the walk-up that makes a
# not-yet-created root reportable, or the threshold arithmetic.


def test_a_path_that_does_not_exist_yet_reports_the_filesystem_it_will_live_on(tmp_path):
    """`while probe and not exists(probe): probe = dirname(probe) or "/"`. The archive root is
    configured before it is created, so a report that raised (or answered about "/") would either
    crash the caller or describe the wrong disk — and "the wrong disk has room" is how a full capture
    volume goes unnoticed."""
    deep = tmp_path / "not" / "created" / "yet"
    r = diskguard.disk_report(str(deep))
    here = diskguard.disk_report(str(tmp_path))
    assert r["total_gb"] == here["total_gb"], (
        "the walk-up must land on the real parent's filesystem, not on / and not on nothing"
    )
    assert r["free_gb"] > 0


def test_a_relative_path_bottoms_out_rather_than_looping(tmp_path, monkeypatch):
    """`dirname("x")` is `""`, which is falsy — without the `or "/"` the loop would spin on an empty
    string forever. The guard runs inside the capture daemon; a hang here is the daemon gone."""
    monkeypatch.chdir(tmp_path)
    r = diskguard.disk_report("no-such-relative-dir")
    assert r["total_gb"] > 0 and r["free_gb"] > 0


def test_the_low_flag_needs_a_threshold_and_a_shortfall(tmp_path):
    """`min_free_gb > 0 and free_gb < min_free_gb`. The default of 0.0 means "no threshold configured"
    and must never flag — an always-low guard is one the operator learns to ignore, which is worse
    than no guard. And the comparison is strict: exactly at the threshold is not yet low."""
    r = diskguard.disk_report(str(tmp_path))
    assert diskguard.disk_report(str(tmp_path))["low"] is False, "no threshold configured -> never low"
    assert diskguard.disk_report(str(tmp_path), min_free_gb=0.0)["low"] is False

    huge = r["free_gb"] + 1000
    assert diskguard.disk_report(str(tmp_path), min_free_gb=huge)["low"] is True
    tiny = max(0.01, r["free_gb"] / 1000)
    assert diskguard.disk_report(str(tmp_path), min_free_gb=tiny)["low"] is False


def test_the_report_is_rounded_for_display_not_left_raw(tmp_path):
    """These land straight in webmon's Storage card. `round(x, None)` returns an int, so a 0.4 GB
    remainder renders as `0` — and free space that reads as a whole number of GB is the one figure an
    operator eyeballs to decide whether tonight will fit."""
    r = diskguard.disk_report(str(tmp_path))
    for k in ("free_gb", "total_gb", "free_pct"):
        assert isinstance(r[k], float), f"{k} must stay a float — an int here hides the remainder"
    assert round(r["free_gb"], 2) == r["free_gb"], "free_gb is 2dp"
    assert round(r["free_pct"], 1) == r["free_pct"], "free_pct is 1dp"


def test_a_zero_total_reports_NO_percent_rather_than_dividing_by_it(monkeypatch, tmp_path):
    """A pseudo-filesystem can report total=0. Without the guard this is a ZeroDivisionError out of the
    daemon's health check — the check that exists to notice trouble becoming the trouble.

    The guard used to answer 0.0, which reads as a FULL disk (ABSENCE-SURVEY ac55d2678d14): a free fraction
    of an unknown total is not computable, so it is None."""

    class U:
        free, total, used = 0, 0, 0

    monkeypatch.setattr(diskguard.shutil, "disk_usage", lambda p: U())
    r = diskguard.disk_report(str(tmp_path))
    assert r["free_pct"] is None and r["total_gb"] == 0.0


# ── absence drain group 2a: the diff-scoped survivors in disk_report ─────────────────────────────────

import collections as _collections

_GiB = 1024**3
_usage = _collections.namedtuple("_usage", "total used free")


def _fake_usage(monkeypatch, total, free):
    seen = []

    def _du(p):
        seen.append(p)
        return _usage(total, total - free, free)

    monkeypatch.setattr(diskguard.shutil, "disk_usage", _du)
    return seen


def test_disk_report_asks_about_the_NEAREST_existing_path_not_the_root(tmp_path, monkeypatch):
    """mutants 2 / 7 / 17: `probe = None`, `not probe and exists` and `probe and "/"` all end up asking
    about "/" — a different filesystem whenever the capture root is its own mount."""
    seen = _fake_usage(monkeypatch, 100 * _GiB, 50 * _GiB)
    diskguard.disk_report(str(tmp_path))
    diskguard.disk_report(str(tmp_path / "not" / "yet"))
    assert seen == [str(tmp_path), str(tmp_path)], seen


def test_disk_report_rounds_GiB_to_two_decimals(tmp_path, monkeypatch):
    """mutants 27 / 35: rounding to 3 places would publish 1.235 for 1.23456 GiB."""
    _fake_usage(monkeypatch, int(7.65432 * _GiB), int(1.23456 * _GiB))
    r = diskguard.disk_report(str(tmp_path))
    assert r["free_gb"] == 1.23 and r["total_gb"] == 7.65


def test_disk_report_low_flag_thresholds(tmp_path, monkeypatch):
    """mutant 1: a default floor of 1 GB would flag 0.5 GB free with no floor configured; 53: `> 1`
    ignores a sub-gigabyte floor; 54: `<=` flags a disk sitting exactly ON the floor."""
    _fake_usage(monkeypatch, 100 * _GiB, _GiB // 2)
    assert diskguard.disk_report(str(tmp_path))["low"] is False  # no floor configured
    assert diskguard.disk_report(str(tmp_path), min_free_gb=0.75)["low"] is True  # a sub-GB floor binds
    _fake_usage(monkeypatch, 100 * _GiB, 2 * _GiB)
    assert diskguard.disk_report(str(tmp_path), min_free_gb=2.0)["low"] is False  # exactly on the floor


def _sparse(path, size):
    """A file of `size` bytes with no blocks behind it. `st_size` is what the walk reads, and a real
    gibibyte of writes in a unit test costs the box the bytes it is measuring."""
    with open(path, "wb") as fh:
        fh.truncate(size)


def test_tree_bytes_is_null_for_an_absent_tree_and_zero_for_an_empty_one(tmp_path):
    """∅ ABSENCE IS NULL. An absent tree holds no measurement, and 0 is the honest answer for a tree
    that exists and is empty. A consumer reading 0 for both cannot tell them apart, which is the whole
    defect this guards: the derived tree was tens of gigabytes that no surface named."""
    assert diskguard.tree_bytes(str(tmp_path / "never-written")) is None
    empty = tmp_path / "stitched"
    empty.mkdir()
    assert diskguard.tree_bytes(str(empty)) == 0
    # A file is not a tree: this answers about a directory, so a plain path reads as absent.
    f = tmp_path / "a-file"
    f.write_bytes(b"x")
    assert diskguard.tree_bytes(str(f)) is None


def test_tree_bytes_sums_every_byte_under_the_tree(tmp_path):
    """Mutant: `total = 1` starts the sum off by one byte, which a rounded gibibyte hides completely.
    The sum is in BYTES and the assertion is exact, so one byte of drift reds. The walk crosses
    subdirectories, because the stitch writes one directory per fused tool."""
    root = tmp_path / "stitched"
    (root / "pat").mkdir(parents=True)
    (root / "3corner").mkdir(parents=True)
    _sparse(root / "pat" / "STITCHED.csv", 777_777_777)
    _sparse(root / "3corner" / "STITCHED.csv", 123_456)
    (root / "MANIFEST.json").write_bytes(b"{}")
    assert diskguard.tree_bytes(str(root)) == 777_777_777 + 123_456 + 2


def test_tree_bytes_keeps_counting_after_an_entry_it_cannot_read(tmp_path, monkeypatch):
    """Mutant: `break` for `continue` drops every entry AFTER the unreadable one, and a real directory
    hands its names back in an arbitrary order, so a two-file tree passes that mutant half the time.
    The walk is stubbed here to fix the order, which makes the distinction deterministic."""
    root = str(tmp_path / "stitched")
    real = os.lstat

    def flaky(path, *a, **kw):
        if str(path).endswith("gone"):
            raise OSError("no such file or directory")
        return real(path, *a, **kw)

    os.makedirs(root)
    with open(os.path.join(root, "after"), "wb") as fh:
        fh.write(b"b" * 2048)
    monkeypatch.setattr(diskguard.os, "walk", lambda p, **kw: iter([(root, [], ["gone", "after"])]))
    monkeypatch.setattr(diskguard.os, "lstat", flaky)
    assert diskguard.tree_bytes(root) == 2048


def test_tree_bytes_counts_a_link_as_a_link_and_never_follows_it(tmp_path):
    """A link out of the tree would count another volume's bytes, or walk a loop. `os.walk` does not
    descend into links by default, and `lstat` reads the link itself rather than its target."""
    outside = tmp_path / "outside"
    outside.mkdir()
    _sparse(outside / "big", 2 * _GiB)
    root = tmp_path / "stitched"
    root.mkdir()
    os.symlink(str(outside), str(root / "link"))
    assert diskguard.tree_bytes(str(root)) == 0


def test_as_gb_rounds_for_display_and_passes_absence_through():
    """Mutant: a third decimal reads 1.234 where the card shows 1.23. The value below is chosen so the
    two disagree. None in, None out: an absent measurement never becomes a number."""
    assert diskguard.as_gb(None) is None
    assert diskguard.as_gb(0) == 0.0
    assert diskguard.as_gb(1_325_598_474) == 1.23  # 1.2345 GiB — a third decimal would read 1.234
    assert diskguard.as_gb(2 * _GiB) == 2.0


# ── Shrike report 846 ────────────────────────────────────────────────────────────────────────────────


def test_a_relative_path_asks_about_the_working_directory_volume_not_the_root(tmp_path, monkeypatch):
    """S2: `dirname("x")` is `""`, so the old walk asked about "/" for any relative path. The path
    resolves against the working directory first, so the walk lands on that volume."""
    seen = _fake_usage(monkeypatch, 100 * _GiB, 50 * _GiB)
    monkeypatch.chdir(tmp_path)
    diskguard.disk_report("no-such-relative-dir/a/b")
    assert seen == [str(tmp_path)], seen


def test_a_name_that_is_no_calendar_day_takes_no_slot_and_is_never_deleted():
    """S1: `_NIGHT_RE` checks the shape. `2026-13-45` sorts after every real night and `0000-00-00`
    before, so one would push a real night out of the window and the other would be swept."""
    nights = ["0000-00-00", "2026-07-01", "2026-07-02", "2026-07-03", "2026-13-45"]
    assert diskguard.plan_prune(nights, keep_nights=2) == ["2026-07-01"]
    assert diskguard.plan_prune(nights, keep_nights=3) == []


def test_a_night_dated_after_today_takes_no_slot_and_is_never_stale():
    nights = ["2026-07-01", "2026-07-02", "2026-07-03", "2027-01-01"]
    assert diskguard.plan_prune(nights, keep_nights=2, today="2026-07-04") == ["2026-07-01"]
    assert diskguard.plan_prune(nights, keep_nights=2, today="2026-07-03") == ["2026-07-01"]
    assert diskguard.plan_prune(nights, keep_nights=2) == ["2026-07-01", "2026-07-02"]  # no today: no floor
    assert diskguard.plan_prune(nights, keep_nights=3, today="2026-07-04") == []


def test_prune_old_nights_names_each_failed_delete_with_its_error(tmp_path):
    cap = tmp_path / "captures"
    _mk_nights(str(cap), ["2026-07-01", "2026-07-02", "2026-07-03", "2027-01-01"])

    def boom(p):
        if p.endswith("2026-07-01"):
            raise OSError("busy")
        shutil.rmtree(p)

    failed = {}
    removed = diskguard.prune_old_nights(str(cap), keep_nights=1, _rm=boom, today="2026-07-04", failed=failed)
    assert removed == ["2026-07-02"] and failed == {"2026-07-01": "busy"}
    assert diskguard.list_nights(str(cap)) == ["2026-07-01", "2026-07-03", "2027-01-01"]


def test_a_path_with_no_existing_parent_below_the_root_asks_about_the_root(monkeypatch):
    """The walk runs out of components on "/", which exists: the root volume is the honest answer."""
    seen = _fake_usage(monkeypatch, 100 * _GiB, 50 * _GiB)
    diskguard.disk_report("/no-such-top-dir-846/a/b")
    assert seen == ["/"], seen


def test_a_window_one_night_wider_than_the_nights_held_prunes_nothing():
    """keep 4 over 3 nights: the stale count is 3 - 4, never a negative slice that drops the newest."""
    nights = ["2026-07-01", "2026-07-02", "2026-07-03"]
    assert diskguard.plan_prune(nights, keep_nights=4) == []
    assert diskguard.plan_prune(nights, keep_nights=3) == []
    assert diskguard.plan_prune(nights, keep_nights=1) == ["2026-07-01", "2026-07-02"]


def test_tree_bytes_counts_one_file_with_two_names_once(tmp_path):
    root = tmp_path / "stitched"
    for name in ("a", "b"):
        (root / name).mkdir(parents=True)
    _sparse(root / "a" / "one", 5000)
    os.link(root / "a" / "one", root / "b" / "second-name")
    _sparse(root / "b" / "same-size", 5000)
    assert diskguard.tree_bytes(str(root)) == 10_000


# ── a step of the wall clock does not settle a night that still records (Heron, board #27122) ────────


class _Clocks:
    """A wall clock that can step and a monotonic clock that cannot."""

    def __init__(self):
        self.t, self.step = 0.0, 0.0
        self.clock = diskguard.SteppedClock(lambda: 1_000_000.0 + self.t + self.step, lambda: 50.0 + self.t)

    def now(self, settle=600):
        return self.clock.now(settle) - 1_000_000.0


def test_a_step_ahead_keeps_the_earlier_time_for_one_settle_time_and_no_longer():
    c = _Clocks()
    c.t = 100.0
    assert c.now() == 100.0
    c.step = 7200.0
    assert c.now() == 100.0
    c.t = 699.0
    assert c.now() == 699.0
    c.t = 700.0  # one settle time after the step was seen
    assert c.now() == 7900.0


def test_a_step_before_the_first_question_is_seen():
    c = _Clocks()
    c.step = 7200.0
    assert c.now() == 0.0


def test_the_settle_time_of_each_question_decides_how_long_the_step_counts():
    c = _Clocks()
    c.step = 7200.0
    c.now()
    c.t = 300.0
    assert (c.now(200), c.now(300), c.now(301)) == (7500.0, 7500.0, 300.0)


def test_two_steps_ahead_keep_the_earliest_time_and_each_ends_by_itself():
    c = _Clocks()
    c.step = 1000.0
    assert c.now() == 0.0
    c.t, c.step = 400.0, 3000.0
    assert c.now() == 400.0
    c.t = 600.0  # the first step ends; the second one was seen at 400
    assert c.now() == 1600.0
    c.t = 1000.0
    assert c.now() == 4000.0


def test_the_clock_keeps_the_last_16_steps_and_forgets_the_one_before_them():
    """A clock that steps at each question must not make the list grow without an end."""
    c = _Clocks()
    for n in range(1, 17):
        c.step = 1000.0 * n
        assert c.now() == 0.0
    c.step = 17_000.0
    assert c.now() == 1000.0


def test_a_step_back_changes_nothing():
    c = _Clocks()
    c.step = -7200.0
    assert c.now() == -7200.0


@pytest.mark.parametrize("move, seen", [(5.0, False), (5.5, True)])
def test_a_move_up_to_the_limit_is_no_step_and_slow_moves_do_not_add_up(move, seen):
    c = _Clocks()
    c.step = move
    assert c.now() == (0.0 if seen else move)
    if not seen:
        c.step = 2 * move  # each move is measured from the last question, so a slew is never a step
        assert c.now() == 2 * move


def test_a_recording_night_stays_active_after_a_step_ahead_and_an_old_night_stays_settled(tmp_path, monkeypatch):
    """The row: a clock 2 h ahead and a settle time of 30 min. A finished night does not become active."""
    cap = tmp_path / "captures"
    c = _Clocks()
    for name, mtime in (("2026-07-19", 1_000_000.0 - 60), ("2026-07-18", 1_000_000.0 - 40_000)):
        (cap / name).mkdir(parents=True)
        f = cap / name / "ECG.txt"
        f.write_text("x")
        os.utime(f, (mtime, mtime))
    monkeypatch.setattr(diskguard, "_CLOCK", c.clock)
    assert diskguard.active_nights(str(cap), 1800) == {"2026-07-19"}
    c.step = 7200.0
    assert diskguard.active_nights(str(cap), 1800) == {"2026-07-19"}
    c.t = 1739.0
    assert diskguard.active_nights(str(cap), 1800) == {"2026-07-19"}
    c.t = 1740.0  # 30 min after its last write: the night settles at its true time
    assert diskguard.active_nights(str(cap), 1800) == set()


def test_the_clock_of_the_process_gives_the_wall_clock():
    before = time.time()
    assert before <= diskguard._CLOCK.now(600) <= time.time()


def test_a_step_that_another_thread_sees_during_the_question_does_not_break_the_answer():
    """Worker threads ask the one clock of the process. Here the append comes exactly in the walk of the steps."""
    clock = diskguard.SteppedClock(wall=lambda: 1000.0, mono=lambda: 100.0)

    class Seen(float):
        def __rsub__(self, mono):
            clock._left.append((100.0, 800.0))  # the step of the other thread
            return mono - float(self)

    clock._left.append((Seen(90.0), 850.0))
    clock._left.append((95.0, 840.0))
    assert clock.now(60.0) == 940.0
