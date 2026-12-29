# tepna-capture — tests/test_nightarchive.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
import os

import nightarchive
import pytest


def _night(cap, name, files):
    d = os.path.join(cap, name)
    os.makedirs(d, exist_ok=True)
    for fn, content in files.items():
        with open(os.path.join(d, fn), "w") as f:
            f.write(content)
    return d


def test_pending_nights_excludes_active_and_marked(tmp_path):
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-17", {"a_b_c_ECG.txt": "x"})
    _night(cap, "2026-07-18", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})  # already archived
    _night(cap, "2026-07-19", {"a_b_c_ECG.txt": "x"})  # still being written
    # a bare string is accepted for the single-active-night case
    assert nightarchive.pending_nights(cap, "2026-07-19") == ["2026-07-17"]


def test_pending_nights_protects_every_active_night(tmp_path):
    # a session that ran past midnight leaves TWO in-progress date dirs — both must be skipped
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-17", {"a_b_c_ECG.txt": "x"})
    _night(cap, "2026-07-18", {"a_b_c_ECG.txt": "x"})  # pre-midnight, still active
    _night(cap, "2026-07-19", {"a_b_c_ECG.txt": "x"})  # post-midnight, still active
    assert nightarchive.pending_nights(cap, {"2026-07-18", "2026-07-19"}) == ["2026-07-17"]


def test_pending_nights_missing_dir_is_empty():
    assert nightarchive.pending_nights("/no/such/captures", "2026-07-19") == []


def test_archive_night_mirrors_files_and_marks_done(tmp_path):
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(
        cap, "2026-07-17", {"Polar_H10_1_ECG.txt": "rows", "QC-SUMMARY.json": "{}", nightarchive._MARKER: ""}
    )  # a stale marker must be skipped, not copied
    os.mkdir(os.path.join(cap, "2026-07-17", "subdir"))  # a dir must be skipped (files only)
    copied = nightarchive.archive_night(cap, "2026-07-17", dest)
    assert copied == 2  # only the 2 real files; marker not mirrored
    assert not os.path.exists(os.path.join(dest, "2026-07-17", nightarchive._MARKER))
    assert os.path.exists(os.path.join(dest, "2026-07-17", "Polar_H10_1_ECG.txt"))
    assert os.path.exists(os.path.join(cap, "2026-07-17", nightarchive._MARKER))  # marker dropped in source
    # source is a MIRROR — never moved/deleted
    assert os.path.exists(os.path.join(cap, "2026-07-17", "Polar_H10_1_ECG.txt"))


def test_archive_night_is_idempotent_and_resumable(tmp_path):
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(cap, "2026-07-17", {"a.txt": "hello", "b.txt": "world"})
    assert nightarchive.archive_night(cap, "2026-07-17", dest) == 2
    # pre-place one dest file identical → only the differing/new file is (re)copied on a resume
    os.remove(os.path.join(cap, "2026-07-17", nightarchive._MARKER))  # force a re-run
    with open(os.path.join(dest, "2026-07-17", "a.txt")) as f:
        assert f.read() == "hello"  # a.txt already there, same size
    copied = nightarchive.archive_night(cap, "2026-07-17", dest)
    assert copied == 0  # both already mirrored unchanged → skipped


def test_archive_night_recopies_a_changed_file(tmp_path):
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(cap, "2026-07-17", {"a.txt": "short"})
    nightarchive.archive_night(cap, "2026-07-17", dest)
    os.remove(os.path.join(cap, "2026-07-17", nightarchive._MARKER))
    with open(os.path.join(cap, "2026-07-17", "a.txt"), "w") as f:
        f.write("a much longer line")  # size changed → must recopy
    assert nightarchive.archive_night(cap, "2026-07-17", dest) == 1


# ── THE MARKER RECORDS THE NIGHT THE PASS READ (API sweep, 2026-12-13) ──────────────────────────────
# The marker is made after the copy loop, and `_grew_since_marker` compares mtimes with it. A write
# that lands after a file's own copy and before the marker is older than the marker, so without a
# re-check the night reads unchanged and the mirror keeps the short copy.
def _copy_then(change):
    """A `_copy` that copies, then lets `change(src_path)` write to the SOURCE, as a live sidecar would."""

    def _copy(sp, dp):
        import shutil

        shutil.copy2(sp, dp)
        change(sp)

    return _copy


def _append(sp):
    with open(sp, "a") as f:
        f.write(" more")


def test_a_file_appended_after_its_copy_leaves_the_night_unmarked_and_the_next_pass_completes_it(tmp_path):
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    src = _night(cap, "2026-07-17", {"a.txt": "hello"})
    assert nightarchive.archive_night(cap, "2026-07-17", dest, _copy=_copy_then(_append)) == 1
    assert not os.path.exists(os.path.join(src, nightarchive._MARKER)), "the source changed during the pass"
    assert nightarchive.pending_nights(cap, set()) == ["2026-07-17"], "so the next cycle offers it again"
    assert nightarchive.archive_night(cap, "2026-07-17", dest) == 1
    with open(os.path.join(dest, "2026-07-17", "a.txt")) as f:
        assert f.read() == "hello more", "the second pass carries the appended bytes"
    assert os.path.exists(os.path.join(src, nightarchive._MARKER))
    assert nightarchive.pending_nights(cap, set()) == []


def test_a_change_of_SIZE_alone_is_a_change(tmp_path):
    """The append keeps the mtime it had, so only the size can see it."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    src = _night(cap, "2026-07-17", {"a.txt": "hello"})

    def grow_keep_mtime(sp):
        st = os.stat(sp)
        _append(sp)
        os.utime(sp, ns=(st.st_atime_ns, st.st_mtime_ns))

    nightarchive.archive_night(cap, "2026-07-17", dest, _copy=_copy_then(grow_keep_mtime))
    assert not os.path.exists(os.path.join(src, nightarchive._MARKER))


def test_a_change_of_MTIME_alone_is_a_change(tmp_path):
    """A rewrite of the same length moves only the mtime, so only the mtime can see it."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    src = _night(cap, "2026-07-17", {"a.txt": "hello"})

    def touch_later(sp):
        st = os.stat(sp)
        os.utime(sp, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))

    nightarchive.archive_night(cap, "2026-07-17", dest, _copy=_copy_then(touch_later))
    assert not os.path.exists(os.path.join(src, nightarchive._MARKER))


def test_a_file_created_during_the_pass_leaves_the_night_unmarked(tmp_path):
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    src = _night(cap, "2026-07-17", {"a.txt": "hello"})

    def new_sidecar(sp):
        with open(os.path.join(os.path.dirname(sp), "LINK.txt"), "w") as f:
            f.write("x")

    nightarchive.archive_night(cap, "2026-07-17", dest, _copy=_copy_then(new_sidecar))
    assert not os.path.exists(os.path.join(src, nightarchive._MARKER))


def test_a_file_that_lists_and_cannot_be_stated_leaves_the_night_unmarked(tmp_path, monkeypatch):
    """The re-check lists the night a second time. A name that lists and then vanishes reads `None`."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    src = _night(cap, "2026-07-17", {"a.txt": "hello"})
    real = nightarchive.rel_files
    calls = []

    def listing(night_dir, marker=nightarchive._MARKER):
        if night_dir != src:
            return real(night_dir, marker)  # the look for a rest of a stopped copy, on the mirror
        calls.append(night_dir)
        return real(night_dir, marker) + (["gone.txt"] if len(calls) > 1 else [])

    monkeypatch.setattr(nightarchive, "rel_files", listing)
    nightarchive.archive_night(cap, "2026-07-17", dest)
    assert len(calls) == 2, "the pass lists once and the re-check lists once"
    assert nightarchive._signatures(src, nightarchive._MARKER) == {
        "a.txt": (5, os.stat(os.path.join(src, "a.txt")).st_mtime_ns),
        "gone.txt": None,
    }
    assert not os.path.exists(os.path.join(src, nightarchive._MARKER))


def test_a_night_that_did_not_change_is_marked(tmp_path):
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    src = _night(cap, "2026-07-17", {"a.txt": "hello", "b.txt": "world"})
    nightarchive.archive_night(cap, "2026-07-17", dest, _copy=_copy_then(lambda sp: None))
    assert os.path.exists(os.path.join(src, nightarchive._MARKER))


# ── RETENTION IS GATED ON A SECOND COPY (VIGIL-HARDENING-II §1.1) ──────────────────────────────
# diskguard.plan_prune deletes by AGE alone, which treats "old" as "safe to lose". It is not. On
# 2026-07-25 this box had `dest_present:false`: 4 of 10 nights had no marker at all and the other 6
# were marked against a volume that is no longer present. A second copy is the evidence, not the date.

import diskguard


def test_unarchived_nights_lists_exactly_the_single_copy_nights(tmp_path):
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-17", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    _night(cap, "2026-07-18", {"a_b_c_ECG.txt": "x"})
    _night(cap, "2026-07-19", {"a_b_c_ECG.txt": "x"})
    assert nightarchive.unarchived_nights(cap) == {"2026-07-18", "2026-07-19"}


def test_unarchived_is_empty_when_everything_is_mirrored(tmp_path):
    cap = str(tmp_path / "captures")
    for n in ("2026-07-17", "2026-07-18"):
        _night(cap, n, {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    assert nightarchive.unarchived_nights(cap) == set()


def test_an_unmirrored_night_survives_the_retention_policy(tmp_path):
    """THE regression: keep_nights=1 over three nights would delete the two oldest. Because they were
    never mirrored, the archive gate must hold them."""
    cap = str(tmp_path / "captures")
    for n in ("2026-07-17", "2026-07-18", "2026-07-19"):
        _night(cap, n, {"a_b_c_ECG.txt": "x"})
    nights = diskguard.list_nights(cap)
    assert diskguard.plan_prune(nights, 1) == ["2026-07-17", "2026-07-18"], "age alone would delete both"
    blocked = nightarchive.unarchived_nights(cap)
    assert diskguard.plan_prune(nights, 1, protect=blocked) == [], "no second copy ⇒ nothing is deleted"


def test_a_mirrored_night_is_still_pruned_normally(tmp_path):
    """The gate must not become a permanent stay of execution — a night WITH a second copy still ages
    out, or the disk fills for a different reason."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-17", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    _night(cap, "2026-07-18", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    _night(cap, "2026-07-19", {"a_b_c_ECG.txt": "x"})
    blocked = nightarchive.unarchived_nights(cap)
    assert blocked == {"2026-07-19"}, "only the unmirrored night is held"
    # keep_nights=1 retains 07-19; 07-17 and 07-18 are both stale AND both have a second copy, so the
    # gate lets both go. It defers deletion, it does not forbid it.
    assert diskguard.plan_prune(diskguard.list_nights(cap), 1, protect=blocked) == ["2026-07-17", "2026-07-18"]


def test_unreadable_marker_counts_as_unarchived(tmp_path, monkeypatch):
    """Fails SAFE: doubt about whether a second copy exists must protect the data, never license the
    delete — the same direction as diskguard.active_nights."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-17", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    monkeypatch.setattr(nightarchive.os.path, "exists", lambda p: (_ for _ in ()).throw(OSError("EIO")))
    assert nightarchive.unarchived_nights(cap) == {"2026-07-17"}


# ── THE MARKER IS NOT PROOF THE COPY SURVIVES (VIGIL-HARDENING-II §1.3) ────────────────────────
# `.archived` records that a copy was once MADE. On the real box 2026-07-25, 6 of 10 nights carried
# the marker while the backup volume was ABSENT — so a marker-only gate would have deleted the on-box
# copy of a night whose mirror had gone away with the disk, losing both.


def test_a_marked_night_whose_mirror_vanished_is_treated_as_unarchived(tmp_path):
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    os.makedirs(dest)
    _night(cap, "2026-07-17", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    _night(cap, "2026-07-18", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    # A REAL mirror, not just a directory: since CAPTURE-HOST-DEEP-AUDIT §C4 the gate confirms every
    # source file is present at the destination at the same size. An empty `dest/<night>/` is exactly
    # the premature-archive shape the audit found — it satisfied the old "isdir" test while holding
    # none of the night.
    _night(dest, "2026-07-17", {"a_b_c_ECG.txt": "x"})  # only THIS one still exists at the dest
    assert nightarchive.unarchived_nights(cap, dest) == {"2026-07-18"}


def test_an_absent_backup_volume_protects_every_night(tmp_path):
    """dest gone ⇒ nothing can be confirmed ⇒ nothing may be deleted, markers notwithstanding."""
    cap = str(tmp_path / "captures")
    for n in ("2026-07-17", "2026-07-18"):
        _night(cap, n, {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    assert nightarchive.unarchived_nights(cap, str(tmp_path / "not-mounted")) == {"2026-07-17", "2026-07-18"}


def test_a_confirmed_mirror_still_allows_the_prune(tmp_path):
    """The control on §C4: a mirror that really holds the night must still release it, or retention
    stalls forever and the disk fills — the failure VIGIL-HARDENING-II §1 deliberately traded for."""
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    for n in ("2026-07-17", "2026-07-18"):
        _night(cap, n, {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
        _night(dest, n, {"a_b_c_ECG.txt": "x"})
    assert nightarchive.unarchived_nights(cap, dest) == set()


def test_marker_only_mode_is_still_available(tmp_path):
    """dest=None keeps the weaker marker-only behaviour for callers with no knowable destination."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-17", {"a_b_c_ECG.txt": "x", nightarchive._MARKER: ""})
    _night(cap, "2026-07-18", {"a_b_c_ECG.txt": "x"})
    assert nightarchive.unarchived_nights(cap) == {"2026-07-18"}


# ── the premature-archive window (CAPTURE-HOST-DEEP-AUDIT §C4) ──────────────────────────────────
def _touch(path, when):
    os.utime(path, (when, when))


def test_a_night_that_grew_after_the_marker_is_offered_again(tmp_path):
    """THE §C4 regression, and the only finding in the audit that DELETES data rather than mis-stating
    it. `writers.night_dir` keys a folder on the SESSION'S START DATE, so an early-morning session and
    that evening's session share one YYYY-MM-DD dir with a multi-hour daytime lull between them. During
    the lull the night looks finished, gets mirrored, and is marked done — and nothing anywhere removes
    the marker, so everything written that evening never reached the mirror.

    Measured on the real box: 7 of 11 nights have a genuine premature-archive window (2026-07-20 quiet
    for 5.08 h with 828.8 MB written afterwards; 2026-07-22 quiet 8.33 h, 652.5 MB)."""
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-07-20", {"morning_a_b_ECG.txt": "x", nightarchive._MARKER: ""})
    _touch(os.path.join(d, "morning_a_b_ECG.txt"), 1000)
    _touch(os.path.join(d, nightarchive._MARKER), 2000)  # mirrored after the morning session
    assert nightarchive.pending_nights(cap, set()) == [], "nothing has changed yet"

    # ...and then the evening session writes into the same folder.
    with open(os.path.join(d, "evening_a_b_ECG.txt"), "w") as f:
        f.write("y" * 100)
    _touch(os.path.join(d, "evening_a_b_ECG.txt"), 3000)
    assert nightarchive.pending_nights(cap, set()) == ["2026-07-20"], (
        "the night grew after it was marked — the mirror is now incomplete"
    )


def test_an_unreadable_night_is_offered_again_rather_than_skipped(tmp_path):
    """Fails SAFE: a re-offer costs only the files that differ (archive_night is idempotent and
    size-diffed), while a wrong skip loses them."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-20", {"a_b_c_ECG.txt": "x"})  # marker absent entirely
    assert nightarchive.pending_nights(cap, set()) == ["2026-07-20"]


def test_a_short_mirror_does_not_release_the_night_to_the_pruner(tmp_path):
    """The destination half. `unarchived_nights` checked only that `dest/<night>/` EXISTS, which a
    mirror made mid-night satisfies while holding only part of it — so retention could delete the
    local, and only complete, copy. Confirmation is now per-file at matching size."""
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(cap, "2026-07-20", {"a_ECG.txt": "xxxx", "b_ACC.txt": "yyyy", nightarchive._MARKER: ""})
    _night(dest, "2026-07-20", {"a_ECG.txt": "xxxx"})  # the ACC file never made it
    assert nightarchive.unarchived_nights(cap, dest) == {"2026-07-20"}


def test_a_truncated_mirrored_file_does_not_release_the_night(tmp_path):
    """Present but SHORT — a copy interrupted by a full or unplugged backup volume."""
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(cap, "2026-07-20", {"a_ECG.txt": "x" * 1000, nightarchive._MARKER: ""})
    _night(dest, "2026-07-20", {"a_ECG.txt": "x" * 10})
    assert nightarchive.unarchived_nights(cap, dest) == {"2026-07-20"}


def test_re_archiving_a_grown_night_copies_only_the_new_files(tmp_path):
    """The re-offer must be cheap, or it would re-copy gigabytes every poll."""
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(cap, "2026-07-20", {"morning_ECG.txt": "x" * 50})
    assert nightarchive.archive_night(cap, "2026-07-20", dest) == 1
    with open(os.path.join(cap, "2026-07-20", "evening_ECG.txt"), "w") as f:
        f.write("y" * 50)
    assert nightarchive.archive_night(cap, "2026-07-20", dest) == 1, "only the new file"
    assert nightarchive.unarchived_nights(cap, dest) == set(), "and now the mirror is complete"


# ── the copier and the confirmer must agree about what a night CONTAINS (audit F1, 2026-08-01) ────────
#
# Every other branch in this module fails SAFE: an unreadable marker, an absent destination, any OSError
# all report the night unconfirmed so the doubt protects the data. `_mirror_matches` had one branch that
# failed OPEN. It skipped anything that was not a plain file, and so did `archive_night` — so a night
# holding a subdirectory was CONFIRMED mirrored while the subdirectory's contents had never been copied,
# which released it to `prune_old_nights`. The two functions agreeing was a coincidence of both skipping
# the same thing, not a property; now they share one enumerator and cannot disagree.


def _deep_night(cap, name):
    d = _night(cap, name, {"Polar_H10_1_20260701010101_ECG.txt": "x" * 100})
    sub = os.path.join(d, "Polar_Offline_1")
    os.makedirs(sub, exist_ok=True)
    with open(os.path.join(sub, "SAMPLES.BPB"), "w") as f:
        f.write("irreplaceable device flash")
    return d


def test_a_nested_file_is_mirrored_not_silently_skipped(tmp_path):
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    _deep_night(cap, "2026-07-01")
    nightarchive.archive_night(cap, "2026-07-01", dest)
    mirrored = os.path.join(dest, "2026-07-01", "Polar_Offline_1", "SAMPLES.BPB")
    assert os.path.exists(mirrored), "the nested file was never copied"
    assert open(mirrored).read() == "irreplaceable device flash"


def test_a_night_whose_nested_file_is_missing_at_the_destination_is_NOT_confirmed(tmp_path):
    """THE data-loss path. Confirmation is what licenses `prune_old_nights` to delete the local copy."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    _deep_night(cap, "2026-07-01")
    nightarchive.archive_night(cap, "2026-07-01", dest)
    os.remove(os.path.join(dest, "2026-07-01", "Polar_Offline_1", "SAMPLES.BPB"))
    assert nightarchive.unarchived_nights(cap, dest) == {"2026-07-01"}, (
        "a night missing a nested file at the destination was confirmed as fully mirrored"
    )


def test_a_short_nested_file_is_not_confirmed_either(tmp_path):
    """Size parity applies at every depth, not just the top level."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    _deep_night(cap, "2026-07-01")
    nightarchive.archive_night(cap, "2026-07-01", dest)
    with open(os.path.join(dest, "2026-07-01", "Polar_Offline_1", "SAMPLES.BPB"), "w") as f:
        f.write("trunc")
    assert nightarchive.unarchived_nights(cap, dest) == {"2026-07-01"}


def test_growth_inside_a_subdirectory_re_offers_the_night(tmp_path):
    """`_grew_since_marker` scanned only the top level, so a night that gained data ONLY inside a
    subdirectory after being marked looked finished and was never re-offered."""
    cap = str(tmp_path / "captures")
    d = _deep_night(cap, "2026-07-01")
    marker = os.path.join(d, nightarchive._MARKER)
    open(marker, "w").close()
    old = os.stat(marker).st_mtime
    os.utime(os.path.join(d, "Polar_H10_1_20260701010101_ECG.txt"), (old - 100, old - 100))
    nested = os.path.join(d, "Polar_Offline_1", "SAMPLES.BPB")
    os.utime(nested, (old + 100, old + 100))  # the ONLY thing newer than the marker
    assert nightarchive.pending_nights(cap, set()) == ["2026-07-01"]


# ── the exposure the archive does NOT cover must be reported, not implied (audit F2) ─────────────────


def test_uncovered_subtrees_names_the_data_that_has_only_one_copy(tmp_path):
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    for name, payload in (("stored", "onboard flash"), ("cpap", "edf bytes")):
        d = os.path.join(cap, name)
        os.makedirs(d)
        with open(os.path.join(d, "payload.bin"), "w") as f:
            f.write(payload)
    got = nightarchive.uncovered_subtrees(cap)
    assert [g["name"] for g in got] == ["cpap", "stored"], (
        "the subtrees outside the mirror must be named — 'backup working' otherwise means "
        "'backup working for some of your data'"
    )
    assert got[1] == {"name": "stored", "files": 1, "bytes": len("onboard flash")}


def test_a_night_only_box_reports_no_exposure(tmp_path):
    """No false alarm on the ordinary case, or the signal stops meaning anything."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    assert nightarchive.uncovered_subtrees(cap) == []


def test_an_empty_or_hidden_directory_is_not_an_exposure(tmp_path):
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    os.makedirs(os.path.join(cap, "incoming"))  # ineligible by name, holds nothing
    os.makedirs(os.path.join(cap, "scratch"))  # eligible by name, but genuinely empty —
    os.makedirs(os.path.join(cap, "scratch", "sub"))  # ...even with a subdirectory in it
    os.makedirs(os.path.join(cap, ".tmp"))
    with open(os.path.join(cap, ".tmp", "x"), "w") as f:
        f.write("scratch")
    assert nightarchive.uncovered_subtrees(cap) == []


def test_an_absent_captures_dir_is_a_measurement_and_stays_empty(tmp_path):
    """`[]` means "nothing is uncovered", and for a captures/ that does not EXIST that is true: there
    is no data here to have only one copy. An absent thing is a measurement, so this is not a
    refusal and must not be reported as one."""
    assert nightarchive.uncovered_subtrees(str(tmp_path / "nope")) == []


def test_an_unreadable_captures_dir_REFUSES_instead_of_reporting_all_covered(tmp_path):
    """🔴 The dishonest `[]`. The module header says the card's only backup signal reads as "the
    backup is working", so a `scandir` this could not perform must never return the same value as a
    clean mirror. Null counts, never 0, and the errno is named."""
    cap = tmp_path / "captures"
    cap.mkdir()
    os.chmod(cap, 0o000)
    try:
        got = nightarchive.uncovered_subtrees(str(cap))
    finally:
        os.chmod(cap, 0o755)
    assert len(got) == 1
    assert got[0]["name"] == "captures"
    assert got[0]["files"] is None and got[0]["bytes"] is None
    assert "EACCES" in got[0]["unreadable"]


def test_an_unreadable_subtree_is_NAMED_not_skipped(tmp_path):
    """Best-effort means never 0 files, and it also means never SILENT. The old contract skipped the
    entry, which put the one directory nobody could read into a report whose emptiness means "all
    covered". Null counts keep the original rule: a count of zero for a directory we could not read
    would be the fabricated absence this suite rejects."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    bad = os.path.join(cap, "stored")
    os.makedirs(bad)
    with open(os.path.join(bad, "payload.bin"), "w") as f:
        f.write("data")
    os.chmod(bad, 0o000)
    try:
        got = nightarchive.uncovered_subtrees(cap)
    finally:
        os.chmod(bad, 0o755)
    assert len(got) == 1
    assert got[0]["name"] == "stored"
    assert got[0]["files"] is None and got[0]["bytes"] is None
    assert "EACCES" in got[0]["unreadable"]
    # The population is still honest about what it DID read: a covered night is not in the list.
    assert [g["name"] for g in got] == ["stored"]


# ── the append-forever subtrees: mirrored, never pruned (audit F2, landed 2026-08-01) ────────────────
#
# `stored/` (onboard device-flash pulls) and `cpap/` (harvested EDFs) sat outside the mirror entirely.
# Measured before landing this: 1.5 MB and 534 MB respectively — 0.16 % and 0.28 % of ONE night — so the
# disk-budget question the exposure was deferred for turned out not to exist. `stored/` is the strong
# case: the O2Ring's flash is a small FIFO, so once it rotates the box copy is the only one anywhere.


def test_a_subtree_is_mirrored_file_for_file(tmp_path):
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    st = os.path.join(cap, "stored")
    os.makedirs(st)
    with open(os.path.join(st, "Wellue_O2Ring-S_20260716154350_STORED.dat"), "w") as f:
        f.write("flash bytes")
    os.makedirs(os.path.join(st, "Polar_Offline_1"))
    with open(os.path.join(st, "Polar_Offline_1", "SAMPLES.BPB"), "w") as f:
        f.write("nested")
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 2
    assert open(os.path.join(dest, "stored", "Polar_Offline_1", "SAMPLES.BPB")).read() == "nested"


def test_mirroring_a_subtree_is_size_diffed_so_a_repeat_copies_only_what_is_new(tmp_path):
    """These trees are APPEND-FOREVER, unlike a night — there is no 'finished' moment, so there is no
    `.archived` marker and the diff runs every cycle. It must therefore be cheap and idempotent."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    st = os.path.join(cap, "stored")
    os.makedirs(st)
    with open(os.path.join(st, "a.dat"), "w") as f:
        f.write("one")
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 1
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 0, "a repeat must copy nothing"
    with open(os.path.join(st, "b.dat"), "w") as f:
        f.write("two")
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 1
    assert not os.path.exists(os.path.join(cap, "stored", nightarchive._MARKER)), (
        "an append-forever tree must not be marked done — there is no such state"
    )


def test_a_transient_tree_is_never_eligible_however_it_is_configured(tmp_path):
    """`incoming/` holds partial downloads. A mirrored partial is worse than no mirror: it looks like
    data. This is a code-level refusal, not a default someone can configure away."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    inc = os.path.join(cap, "incoming")
    os.makedirs(inc)
    with open(os.path.join(inc, "half.dat"), "w") as f:
        f.write("partial")
    assert nightarchive.mirror_subtree(cap, "incoming", dest) == 0
    assert not os.path.exists(os.path.join(dest, "incoming"))


def test_a_night_directory_is_never_mirrored_as_a_subtree(tmp_path):
    """Nights go through archive_night, which has the marker + growth logic. Routing one through here
    would mirror an ACTIVE night."""
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    assert nightarchive.mirror_subtree(cap, "2026-07-01", dest) == 0


def test_an_absent_subtree_is_a_no_op(tmp_path):
    cap, dest = str(tmp_path / "captures"), str(tmp_path / "backup")
    os.makedirs(cap)
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 0


def test_mirrored_subtrees_are_still_not_prunable(tmp_path):
    """THE constraint. 'We mirror it now' is exactly the reasoning that would later license deleting
    it — the same loop the F1 fix just removed. plan_prune only ever sees list_nights; assert it."""
    cap = str(tmp_path / "captures")
    os.makedirs(os.path.join(cap, "stored"))
    _night(cap, "2026-01-01", {"a_b_c_20260101010101_ECG.txt": "x"})
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    assert "stored" not in diskguard.list_nights(cap)
    assert "stored" not in diskguard.plan_prune(diskguard.list_nights(cap), 1, set())


def test_uncovered_subtrees_stops_reporting_what_is_now_covered(tmp_path):
    """The reporter becomes the guard for the NEXT subtree someone adds, so it must subtract the ones
    actually being mirrored — otherwise it cries wolf forever and stops being read."""
    cap = str(tmp_path / "captures")
    for name in ("stored", "cpap", "surprise"):
        d = os.path.join(cap, name)
        os.makedirs(d)
        with open(os.path.join(d, "x.bin"), "w") as f:
            f.write("data")
    got = [g["name"] for g in nightarchive.uncovered_subtrees(cap, covered=("stored", "cpap"))]
    assert got == ["surprise"]


def test_rel_files_enumeration_is_SORTED_not_merely_readdir_order(tmp_path, monkeypatch):
    """The docstring calls this THE SHARED ENUMERATOR and promises `sorted`. Nothing held that.

    `archive_night` copies this set and `_mirror_matches` confirms this set, so their agreement is the
    whole point of the function (audit F1). Both happen to iterate rather than compare sequences, so
    dropping `sorted()` fails SAFE today — but "safe today, by the shape of two callers" is exactly the
    coincidence F1 removed, and the next caller that diffs two enumerations inherits a set that is
    ordered by `readdir`. `os.walk` is driven out of order here deliberately: a real filesystem's order
    is incidental, so a test that relies on it gates nothing on the machine where it happens to sort.
    """
    d = _night(str(tmp_path / "captures"), "2026-07-20", {})
    os.makedirs(os.path.join(d, "sub"), exist_ok=True)
    for rel in ("a_ECG.txt", "b_PPG.txt", "c_ACC.txt", os.path.join("sub", "d_HR.txt")):
        with open(os.path.join(d, rel), "w") as f:
            f.write("x")

    real_walk = os.walk

    def _reversed_walk(top, **kw):
        # same tree, worst-case order — every directory's file list handed back backwards
        for dirpath, dirnames, filenames in real_walk(top, **kw):
            yield dirpath, dirnames, sorted(filenames, reverse=True)

    monkeypatch.setattr(nightarchive.os, "walk", _reversed_walk)
    got = nightarchive.rel_files(d)
    assert got == ["a_ECG.txt", "b_PPG.txt", "c_ACC.txt", os.path.join("sub", "d_HR.txt")], (
        f"rel_files returned readdir order, not sorted order: {got}"
    )


# ── pending_nights: the marker is not a one-way latch (DEEP-AUDIT §C4) ──────────────────────────────
def test_a_night_that_grew_after_its_marker_is_offered_again(tmp_path):
    """§C4, measured on the real box: 7 of 11 nights had a premature-archive window because
    `writers.night_dir` keys on the SESSION'S START DATE, so a morning session and that evening's
    session share one YYYY-MM-DD dir with a multi-hour lull between them. During the lull the night
    looks finished, gets mirrored, and is marked done — and everything written that evening never
    reaches the mirror, while prune_old_nights deletes the local (and only complete) copy.

    `_grew_since_marker` is what re-offers it, and it needs BOTH arguments: the directory AND the
    marker whose mtime is the comparison point. Dropping the marker compares against nothing."""
    root = str(tmp_path)
    d = _night(root, "2026-07-20", {"a.csv": "morning"})
    # the marker must be NEWER than the night's files for "quiet since mirroring" to hold — the whole
    # test is about what happens when that ordering later reverses
    os.utime(os.path.join(d, "a.csv"), (1000, 1000))
    marker = os.path.join(d, nightarchive._MARKER)
    open(marker, "w").close()
    os.utime(marker, (5000, 5000))

    assert nightarchive.pending_nights(root, active=set()) == [], "quiet since the marker — nothing to do"

    with open(os.path.join(d, "b.csv"), "w") as fh:
        fh.write("evening")
    os.utime(os.path.join(d, "b.csv"), (9000, 9000))
    assert nightarchive.pending_nights(root, active=set()) == ["2026-07-20"], (
        "a night that GREW after its marker must be offered again, or the evening session is lost"
    )


def test_an_active_night_is_skipped_without_abandoning_the_rest(tmp_path):
    """`continue`, not `break`. A session running past midnight leaves TWO in-progress dirs, and the
    active one is usually the LAST by name — breaking there would skip every completed night behind it,
    silently, forever."""
    root = str(tmp_path)
    for n in ("2026-07-18", "2026-07-19", "2026-07-20"):
        _night(root, n, {"a.csv": "x"})
    got = nightarchive.pending_nights(root, active={"2026-07-19"})
    assert got == ["2026-07-18", "2026-07-20"], "the active night is skipped and the ones after it are still offered"


def test_the_marker_is_looked_for_inside_the_night_not_at_the_root(tmp_path):
    """`os.path.join(nd, marker)`. Dropping the directory checks a path relative to the CWD — which
    almost never exists, so every night reads as unmarked and gets re-mirrored on every cycle."""
    root = str(tmp_path)
    d = _night(root, "2026-07-21", {"a.csv": "x"})
    open(os.path.join(d, nightarchive._MARKER), "w").close()
    assert nightarchive.pending_nights(root, active=set()) == [], "the marker inside the night dir must be found"


# ── copy_blocked_nights / stalled_protection — the COPY question, not the protect-list ────────────
# Row 2026-10-29-one-live-writer-holds-a-settled-night-active-and-blocks-every-offload. The archiver
# gated on `diskguard.active_nights`, which counts ANY file because its contract is destructive work.
# One periodic writer therefore parked a finished night's offload without bound and nothing said so.
_DEV = "Polar_H10_1_20260701010101_ECG.txt"  # a device-capture file: newest_data_mtime counts it
_SIDE = "OXYLIFE.csv"  # a sidecar: excluded by tag, and the file that parked the measured night


def _stalled(*a, **k):
    """`stalled_protection` with every band closed. These tests fix `_now` near the epoch, before any
    folder's band; the band gate has its own tests below, on real local times."""
    k.setdefault("_phase", lambda _d, _now: "closed")
    return nightarchive.stalled_protection(*a, **k)


def test_copy_blocked_nights_blocks_only_a_night_whose_device_data_is_still_arriving(tmp_path):
    cap = str(tmp_path / "captures")
    live = _night(cap, "2026-10-29", {_DEV: "x"})
    _touch(os.path.join(live, _DEV), 9_990)  # 10 s old against a 60 s settle
    done = _night(cap, "2026-10-28", {_DEV: "x"})
    _touch(os.path.join(done, _DEV), 5_000)
    got = nightarchive.copy_blocked_nights(cap, 60.0, _now=lambda: 10_000.0)
    assert got == {"2026-10-29"}, got


def test_copy_blocked_nights_ignores_the_lone_sidecar_writer_that_parked_the_offload(tmp_path):
    # THE REGRESSION. 89 device files settled at 05:14; one 284 KB OXYLIFE csv moved 14 h later, and
    # the deployed selector returned the night ACTIVE with pending empty.
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-28", {_DEV: "x", _SIDE: "y"})
    _touch(os.path.join(d, _DEV), 10_000 - 14 * 3600)
    _touch(os.path.join(d, _SIDE), 9_999)  # one second ago
    assert nightarchive.copy_blocked_nights(cap, 60.0, _now=lambda: 10_000.0) == set()
    # and the night is therefore OFFERED, which is the whole point of the row
    assert nightarchive.pending_nights(cap, nightarchive.copy_blocked_nights(cap, 60.0, _now=lambda: 10_000.0)) == [
        "2026-10-28"
    ]


def test_copy_blocked_nights_does_not_block_the_midnight_decoy_folder(tmp_path):
    # sidecars only, no device file at all — `newest_data_mtime` is None and nothing can be torn
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-29", {_SIDE: "y"})
    _touch(os.path.join(d, _SIDE), 9_999)
    assert nightarchive.copy_blocked_nights(cap, 60.0, _now=lambda: 10_000.0) == set()


def test_copy_blocked_nights_fails_safe_on_an_unreadable_night(tmp_path):
    cap = str(tmp_path / "captures")
    _night(cap, "2026-10-28", {_DEV: "x"})

    def boom(_d):
        raise OSError("EIO")

    got = nightarchive.copy_blocked_nights(cap, 60.0, _now=lambda: 10_000.0, _newest=boom)
    assert got == {"2026-10-28"}, "unknown must mean blocked — the doubt may not license the copy"


def test_stalled_protection_names_the_night_one_writer_holds_open(tmp_path):
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-28", {_DEV: "x", _SIDE: "y"})
    _touch(os.path.join(d, _DEV), 100_000 - 14 * 3600)
    _touch(os.path.join(d, _SIDE), 99_999)
    rows = _stalled(cap, 60.0, _now=lambda: 100_000.0)
    assert [r["night"] for r in rows] == ["2026-10-28"]
    assert round(rows[0]["data_age_sec"] / 3600.0, 1) == 14.0
    assert rows[0]["any_age_sec"] == 1.0
    assert rows[0]["writers"] == [_SIDE], "the row names the file that holds the night open"


def test_stalled_protection_names_only_the_fresh_files_and_never_a_box_verdict(tmp_path):
    """A file written exactly `settle` ago is not fresh: the same strict bound as `any_age_sec`."""
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-28", {_DEV: "x", _SIDE: "y", "LINK.csv": "z", "SOLID-VERDICT.json": "{}"})
    _touch(os.path.join(d, _DEV), 100_000 - 14 * 3600)
    _touch(os.path.join(d, _SIDE), 99_999)
    _touch(os.path.join(d, "LINK.csv"), 100_000 - 60)
    _touch(os.path.join(d, "SOLID-VERDICT.json"), 99_999)
    os.makedirs(os.path.join(d, "sub"))
    rows = _stalled(cap, 60.0, _now=lambda: 100_000.0)
    assert [r["writers"] for r in rows] == [[_SIDE]]
    assert nightarchive._fresh_files(d, 100_000 - 61) == ["LINK.csv", _SIDE]


def test_fresh_files_skips_a_box_verdict_and_keeps_reading_past_it(tmp_path):
    """A box verdict that sorts FIRST must not end the scan: the fresh writer after it is still named."""
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-28", {"LOSS-AUDIT.json": "{}", "RING.csv": "r"})
    _touch(os.path.join(d, "LOSS-AUDIT.json"), 99_999)
    _touch(os.path.join(d, "RING.csv"), 99_999)
    assert nightarchive._fresh_files(d, 100_000 - 61) == ["RING.csv"]


def test_stalled_protection_is_silent_unless_all_three_conditions_hold(tmp_path):
    cap = str(tmp_path / "captures")
    now = 100_000.0
    # (a) device data still arriving — not a stall, just a live night
    live = _night(cap, "2026-10-29", {_DEV: "x", _SIDE: "y"})
    _touch(os.path.join(live, _DEV), now - 10)
    _touch(os.path.join(live, _SIDE), now - 1)
    # (b) nothing fresh at all — the night is settled and offered; no protection to stall
    quiet = _night(cap, "2026-10-27", {_DEV: "x", _SIDE: "y"})
    _touch(os.path.join(quiet, _DEV), now - 14 * 3600)
    _touch(os.path.join(quiet, _SIDE), now - 14 * 3600)
    # (c) held active, but only just — under the stated ceiling, so not yet worth an alarm
    young = _night(cap, "2026-10-26", {_DEV: "x", _SIDE: "y"})
    _touch(os.path.join(young, _DEV), now - 3600)
    _touch(os.path.join(young, _SIDE), now - 1)
    assert _stalled(cap, 60.0, _now=lambda: now) == []


def test_stalled_protection_ignores_the_box_rewriting_its_own_verdicts_on_an_old_night(tmp_path):
    """MEASURED 2026-11-01: a deploy re-judged 2026-10-01 and rewrote SOLID-VERDICT.json in it; the box
    then alerted "a finished night is held open" with device data quiet 723 h. A re-judge is the box
    talking about the night, not a writer parking it."""
    cap = str(tmp_path / "captures")
    now = 100_000.0
    names = sorted(nightarchive._BOX_DERIVED)
    d = _night(cap, "2026-10-01", {_DEV: "x", **{n: "{}" for n in names}})
    _touch(os.path.join(d, _DEV), now - 723 * 3600)
    for n in names:
        _touch(os.path.join(d, n), now - 1)
    assert _stalled(cap, 60.0, _now=lambda: now) == []
    # a REAL lone writer beside the fresh verdicts still raises the row
    with open(os.path.join(d, _SIDE), "w") as fh:
        fh.write("y")
    _touch(os.path.join(d, _SIDE), now - 2)
    rows = _stalled(cap, 60.0, _now=lambda: now)
    assert [(r["night"], r["any_age_sec"]) for r in rows] == [("2026-10-01", 2.0)], rows


def test_stalled_protection_ignores_the_cpap_journal_a_daytime_harvest_appends(tmp_path):
    """MEASURED on the capture box 2026-11-08: the 13:00 CPAP harvest appended CPAP-INVENTORY.jsonl to the
    2026-11-07 folder. At 13:01 the box alerted "a finished night is held open", data quiet 7.6 h."""
    cap = str(tmp_path / "captures")
    now = 100_000.0
    d = _night(cap, "2026-11-07", {_DEV: "x", "CPAP-INVENTORY.jsonl": "{}"})
    _touch(os.path.join(d, _DEV), now - 7.6 * 3600)
    _touch(os.path.join(d, "CPAP-INVENTORY.jsonl"), now - 56)
    assert _stalled(cap, 60.0, _now=lambda: now) == []


def test_the_box_derived_names_are_the_writers_own_constants():
    import adapter_hci
    import cpap_inventory_adapter
    import loss_audit
    import solid_night
    import solid_night_inputs

    writers_say = {
        solid_night.VERDICT_NAME,
        solid_night.WITHDRAWN_NAME,
        loss_audit.AUDIT_NAME,
        loss_audit.VERDICT_NAME,
        loss_audit.WITHDRAWN_NAME,
        solid_night_inputs.LOSS_AUDIT_NAME,
        nightarchive.nightqc._SUMMARY_NAME,
        nightarchive.nightqc._QC_VERDICT_NAME,
        nightarchive.nightqc._BACKCHECK_VERDICT_NAME,
        adapter_hci.VERDICT_NAME,
        cpap_inventory_adapter.JOURNAL_NAME,
        nightarchive._MARKER,
        loss_audit.STALLS_FILE,
    }
    assert nightarchive._BOX_DERIVED == writers_say


def test_stalled_protection_ignores_a_stall_row_a_daytime_restart_files(tmp_path):
    """MEASURED on the capture box 2026-12-15: the 13:05 deploy restart stalled the loop for 519 ms, and
    the sampler filed that row into the 2026-12-14 folder. At 13:10 the box alerted "a finished night
    is held open", data quiet 8.3 h. diskguard already read STALLS.jsonl as no activity."""
    cap = str(tmp_path / "captures")
    now = 100_000.0
    d = _night(cap, "2026-12-14", {_DEV: "x", "STALLS.jsonl": "{}"})
    _touch(os.path.join(d, _DEV), now - 8.3 * 3600)
    _touch(os.path.join(d, "STALLS.jsonl"), now - 299)
    assert _stalled(cap, 600.0, _now=lambda: now) == []
    assert diskguard.NOT_ACTIVITY <= nightarchive._BOX_DERIVED


def test_stalled_protection_skips_a_night_with_no_device_data_and_an_unreadable_one(tmp_path):
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-29", {_SIDE: "y"})
    _touch(os.path.join(d, _SIDE), 99_999)
    assert _stalled(cap, 60.0, _now=lambda: 100_000.0) == []

    def boom(_d):
        raise OSError("EACCES")

    assert _stalled(cap, 60.0, _now=lambda: 100_000.0, _newest=boom) == []


def test_stalled_protection_skips_a_night_whose_folder_reports_no_file_at_all(tmp_path):
    # The defensive half of the pair: a device mtime with no file behind it cannot happen on disk, so
    # it is reachable only by injection — and the row must not carry an age that was never measured.
    cap = str(tmp_path / "captures")
    _night(cap, "2026-10-28", {})
    rows = _stalled(cap, 60.0, _now=lambda: 100_000.0, _newest=lambda _d: 1_000.0)
    assert rows == []


def test_stalled_protection_reports_the_longest_held_night_first(tmp_path):
    cap = str(tmp_path / "captures")
    now = 200_000.0
    for name, age_h in (("2026-10-26", 20), ("2026-10-27", 30), ("2026-10-28", 10)):
        d = _night(cap, name, {_DEV: "x", _SIDE: "y"})
        _touch(os.path.join(d, _DEV), now - age_h * 3600)
        _touch(os.path.join(d, _SIDE), now - 1)
    rows = _stalled(cap, 60.0, _now=lambda: now)
    assert [r["night"] for r in rows] == ["2026-10-27", "2026-10-26", "2026-10-28"]


def test_newest_any_mtime_counts_files_only_and_reports_an_empty_folder_as_none(tmp_path):
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-28", {_DEV: "x", _SIDE: "y"})
    os.makedirs(os.path.join(d, "nested"), exist_ok=True)
    os.utime(os.path.join(d, "nested"), (500_000, 500_000))  # a DIRECTORY is not a write
    _touch(os.path.join(d, _DEV), 1_000)
    _touch(os.path.join(d, _SIDE), 2_000)
    assert nightarchive._newest_any_mtime(d) == 2_000
    empty = _night(cap, "2026-10-27", {})
    assert nightarchive._newest_any_mtime(empty) is None


# ── the boundaries and the scan, pinned because the mutation gate read them as survivors ──────────
# mutate_diff reported 8 survivors over these three functions on the first push. Seven were real gaps:
# two `continue → break` on a SKIP arm (a skip that ends the scan loses every later night), and five
# comparison boundaries nothing exercised at equality. The eighth is a `>` → `>=` inside a max fold,
# which no input distinguishes; it is recorded in `tools/mutate-equivalence.json`, not here.
def test_copy_blocked_nights_reads_the_settle_window_as_a_half_open_interval(tmp_path):
    """A night settled EXACTLY `settle_sec` ago is settled. `<=` would hold it one more cycle for no
    reason, which is the direction the whole row is about."""
    cap = str(tmp_path / "captures")
    now = 100_000.0
    d = _night(cap, "2026-10-28", {_DEV: "x"})
    _touch(os.path.join(d, _DEV), now - 600.0)
    assert nightarchive.copy_blocked_nights(cap, 600.0, _now=lambda: now) == set()
    _touch(os.path.join(d, _DEV), now - 599.5)
    assert nightarchive.copy_blocked_nights(cap, 600.0, _now=lambda: now) == {"2026-10-28"}


def test_copy_blocked_nights_keeps_scanning_after_a_night_it_cannot_read(tmp_path):
    """The OSError arm is a SKIP, not an exit. One unreadable night ending the walk would report every
    later night as copyable — the unsafe direction, and silently."""
    cap = str(tmp_path / "captures")
    now = 100_000.0
    for n in ("2026-10-26", "2026-10-27"):
        _night(cap, n, {_DEV: "x"})

    def newest(d):
        if d.endswith("2026-10-26"):
            raise OSError("EIO")
        return now - 1.0

    got = nightarchive.copy_blocked_nights(cap, 600.0, _now=lambda: now, _newest=newest)
    assert got == {"2026-10-26", "2026-10-27"}


def test_stalled_protection_keeps_scanning_past_both_of_its_skip_arms(tmp_path):
    """Two skips sit above the test, and either one ending the loop hides every later night. The
    stalled night deliberately sorts LAST: an unreadable night first, then one with no device data."""
    import nightqc

    cap = str(tmp_path / "captures")
    now = 200_000.0
    for name in ("2026-10-25", "2026-10-26", "2026-10-28"):
        d = _night(cap, name, {_DEV: "x", _SIDE: "y"})
        _touch(os.path.join(d, _DEV), now - 40_000.0)
        _touch(os.path.join(d, _SIDE), now - 1.0)
    os.remove(os.path.join(cap, "2026-10-26", _DEV))  # sidecars only: newest_data_mtime reads None

    def newest(d):
        if d.endswith("2026-10-25"):
            raise OSError("EIO")
        return nightqc.newest_data_mtime(d)

    rows = _stalled(cap, 60.0, 3600.0, _now=lambda: now, _newest=newest)
    assert [r["night"] for r in rows] == ["2026-10-28"]


def _one_night(tmp_path, data_age, any_age, now):
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-10-21", {_DEV: "x", _SIDE: "y"})
    _touch(os.path.join(d, _DEV), now - data_age)
    _touch(os.path.join(d, _SIDE), now - any_age)
    return cap


def test_stalled_protection_counts_data_settled_exactly_at_the_window(tmp_path):
    """`data_age >= settle_sec`, never `>`. A night that settled on the boundary is settled, and the
    stall it is held by is the same stall."""
    now = 500_000.0
    cap = _one_night(tmp_path, 600.0, 1.0, now)
    rows = _stalled(cap, 600.0, 300.0, _now=lambda: now)
    assert [r["night"] for r in rows] == ["2026-10-21"]


def test_stalled_protection_is_silent_when_nothing_in_the_folder_is_still_fresh(tmp_path):
    """`any_age < settle_sec`, never `<=`. With every file settled there is no lone writer, so there is
    no protection to report — `copy_blocked_nights` already offers the night."""
    now = 500_000.0
    cap = _one_night(tmp_path, 600.0, 600.0, now)
    assert _stalled(cap, 600.0, 300.0, _now=lambda: now) == []


def test_stalled_protection_waits_until_the_stall_bound_is_passed_not_reached(tmp_path):
    """`data_age > stall_after_sec`, never `>=`. The bound is how long a hold is tolerated, so the
    alarm fires past it, not on it."""
    now = 500_000.0
    cap = _one_night(tmp_path, 600.0, 1.0, now)
    assert _stalled(cap, 300.0, 600.0, _now=lambda: now) == []
    assert [r["night"] for r in _stalled(cap, 300.0, 599.0, _now=lambda: now)] == ["2026-10-21"]


# ── THE BAND GATE (residue 2026-11-03-a-folder-whose-band-has-not-closed-is-reported-as-a-finished-night) ──
def _local(y, mo, d, h, mi, s=0):
    import time as _t

    return _t.mktime((y, mo, d, h, mi, s, 0, 0, -1))


def _today_folder(tmp_path):
    """The 2026-11-03 box shape: a two-minute ring file set after midnight, then daytime sidecars."""
    cap = str(tmp_path / "captures")
    d = _night(cap, "2026-11-03", {_DEV: "x", _SIDE: "y"})
    _touch(os.path.join(d, _DEV), _local(2026, 11, 3, 4, 20))
    return cap, d


def test_stalled_protection_is_silent_on_a_folder_whose_band_has_not_begun(tmp_path):
    cap, d = _today_folder(tmp_path)
    now = _local(2026, 11, 3, 10, 20, 44)
    _touch(os.path.join(d, _SIDE), now - 17)
    assert nightarchive.stalled_protection(cap, 60.0, _now=lambda: now) == []


def test_stalled_protection_is_silent_while_the_band_is_open(tmp_path):
    cap, d = _today_folder(tmp_path)
    now = _local(2026, 11, 3, 23, 0)
    _touch(os.path.join(d, _SIDE), now - 17)
    assert nightarchive.stalled_protection(cap, 60.0, _now=lambda: now) == []


def test_stalled_protection_reports_the_same_folder_once_its_band_has_closed(tmp_path):
    cap, d = _today_folder(tmp_path)
    now = _local(2026, 11, 4, 10, 30)
    _touch(os.path.join(d, _SIDE), now - 17)
    rows = nightarchive.stalled_protection(cap, 60.0, _now=lambda: now)
    assert [r["night"] for r in rows] == ["2026-11-03"], rows


def _after_a_step(monkeypatch, tmp_path, *, data_age, line_age, hours, waited=0.0):
    """The rows for a night whose data is `data_age` old, when the clock goes ahead by `hours` h and one line
    gets into the folder `line_age` before the question. `waited` is the time from the step to the question."""
    cap, d = _today_folder(tmp_path)
    before = _local(2026, 11, 4, 10, 30)
    t = {"wall": before, "mono": 50.0}
    monkeypatch.setattr(diskguard, "_CLOCK", diskguard.SteppedClock(lambda: t["wall"], lambda: t["mono"]))
    monkeypatch.setattr(nightarchive.time, "time", lambda: t["wall"])
    t["wall"] += hours * 3600.0
    diskguard.stepped_now(60.0)  # another reader sees the step
    t["wall"], t["mono"] = t["wall"] + waited, t["mono"] + waited
    _touch(os.path.join(d, _DEV), before - data_age)
    _touch(os.path.join(d, _SIDE), t["wall"] - line_age)
    return nightarchive.stalled_protection(cap, 60.0)


def test_a_step_ahead_does_not_make_a_night_that_just_ended_a_stall(monkeypatch, tmp_path):
    assert _after_a_step(monkeypatch, tmp_path, data_age=1800.0, line_age=17.0, hours=7) == []


def test_a_true_stall_is_reported_after_a_step_with_the_ages_of_each_frame(monkeypatch, tmp_path):
    (r,) = _after_a_step(monkeypatch, tmp_path, data_age=8 * 3600.0, line_age=17.0, hours=7)
    assert (r["data_age_sec"], r["any_age_sec"]) == (8 * 3600.0, 17.0), "the line was written after the step"


def test_the_correction_ends_one_stall_bound_after_the_step(monkeypatch, tmp_path):
    bound = nightarchive.COPY_STALL_AFTER_SEC
    assert _after_a_step(monkeypatch, tmp_path, data_age=1800.0, line_age=17.0, hours=7, waited=bound - 1801.0) == []
    (r,) = _after_a_step(monkeypatch, tmp_path, data_age=1800.0, line_age=17.0, hours=7, waited=bound)
    assert r["data_age_sec"] == bound + 1800.0 + 7 * 3600.0


def test_a_line_as_old_as_the_corrected_time_has_no_age(monkeypatch, tmp_path):
    (r,) = _after_a_step(monkeypatch, tmp_path, data_age=8 * 3600.0, line_age=3600.0 * 7, hours=7)
    assert r["any_age_sec"] == 0.0


def test_the_refusal_names_the_ERRNO_and_not_only_the_number(tmp_path):
    """An operator reading a status card acts differently on EACCES than on EIO, and the number alone
    sends them to a table. An errno this build does not name must still produce the message rather
    than the word None, which is what `errorcode.get` returns without the default."""
    assert nightarchive._why(OSError(13, "Permission denied")).startswith("EACCES: ")
    unknown = nightarchive._why(OSError(99999, "from the future"))
    assert unknown.startswith("?: "), f"an unnamed errno is '?', never None; got {unknown!r}"
    assert "from the future" in unknown, "and the message survives the lookup either way"


def test_an_errno_LESS_exception_is_not_reported_as_EPERM(tmp_path):
    """`e.errno or 0` exists because an OSError can carry None there, and 0 is not a real errno — so
    the lookup misses and the name is '?'. Falling back to 1 instead would label every errno-less
    refusal EPERM, which is a specific, wrong, actionable claim."""
    said = nightarchive._why(OSError("no errno at all"))
    assert said.startswith("?: "), f"an errno-less OSError has no name; got {said!r}"
    assert "EPERM" not in said


def test_the_refused_captures_dir_is_named_from_its_LAST_component(tmp_path):
    """A trailing slash is how this path arrives from a config line. `basename` of a path ending in
    one is the empty string, so the name has to be taken after the slash is stripped from the RIGHT —
    stripping from the left leaves the whole path as the fallback, which reads as a subtree nobody
    has."""
    cap = tmp_path / "captures"
    cap.mkdir()
    os.chmod(cap, 0o000)
    try:
        got = nightarchive.uncovered_subtrees(str(cap) + "/")
    finally:
        os.chmod(cap, 0o755)
    assert got[0]["name"] == "captures", f"the trailing slash must not cost the name; got {got}"


def test_the_ARCHIVED_MARKER_is_not_counted_as_uncovered_data(tmp_path):
    """The marker is bookkeeping this module writes itself. Counting it would put a file and a byte
    count on every mirrored subtree, so a directory holding nothing but the marker would be reported
    as data with only one copy."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    d = os.path.join(cap, "stored")
    os.makedirs(d)
    for name, payload in ((".archived", "2026-07-01"), ("payload.bin", "data")):
        with open(os.path.join(d, name), "w") as f:
            f.write(payload)
    got = nightarchive.uncovered_subtrees(cap)
    assert got == [{"name": "stored", "files": 1, "bytes": len("data")}], (
        f"only the real file counts, and only its bytes; got {got}"
    )


def test_EVERY_file_in_an_uncovered_subtree_is_counted_not_just_one(tmp_path):
    """The counts are what tell an operator how much data has one copy. A count that assigned rather
    than accumulated would report 1 file and the size of whichever file came last, which understates
    the exposure by however much there is — the one number this report exists to give."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    d = os.path.join(cap, "stored")
    os.makedirs(os.path.join(d, "deeper"))
    with open(os.path.join(d, "one.bin"), "w") as f:
        f.write("1234")
    with open(os.path.join(d, "deeper", "two.bin"), "w") as f:
        f.write("567")
    got = nightarchive.uncovered_subtrees(cap)
    assert got == [{"name": "stored", "files": 2, "bytes": 7}], f"both files, both sizes; got {got}"


def test_a_COVERED_subtree_is_skipped_without_ending_the_walk(tmp_path):
    """`continue`, not `break`. The entries are name-sorted, so a covered directory early in the
    alphabet would hide every uncovered one after it — and the report's emptiness means "the mirror
    covers everything", which is the fail-open this reporter was added to close."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    for name in ("aaa_covered", "zzz_exposed"):
        d = os.path.join(cap, name)
        os.makedirs(d)
        with open(os.path.join(d, "payload.bin"), "w") as f:
            f.write("data")
    got = [g["name"] for g in nightarchive.uncovered_subtrees(cap, covered=("aaa_covered",))]
    assert got == ["zzz_exposed"], f"the skip must not end the walk; got {got}"


def test_an_UNREADABLE_subtree_does_not_end_the_walk_either(tmp_path):
    """The second `continue`, and the more dangerous one. The entries are name-sorted, so stopping
    after the first directory this cannot read would drop every subtree after it — and the dropped
    ones land in a report whose emptiness means "the mirror covers everything". One unreadable
    directory would then hide an arbitrary amount of data that has only one copy."""
    cap = str(tmp_path / "captures")
    _night(cap, "2026-07-01", {"a_b_c_20260701010101_ECG.txt": "x"})
    for name in ("aaa_unreadable", "zzz_exposed"):
        d = os.path.join(cap, name)
        os.makedirs(d)
        with open(os.path.join(d, "payload.bin"), "w") as f:
            f.write("data")
    os.chmod(os.path.join(cap, "aaa_unreadable"), 0o000)
    try:
        got = nightarchive.uncovered_subtrees(cap)
    finally:
        os.chmod(os.path.join(cap, "aaa_unreadable"), 0o755)
    assert [g["name"] for g in got] == ["aaa_unreadable", "zzz_exposed"], (
        f"a refusal must not hide the subtrees after it; got {got}"
    )
    assert got[0]["files"] is None and "EACCES" in got[0]["unreadable"]
    assert got[1] == {"name": "zzz_exposed", "files": 1, "bytes": 4}


def test_a_mirrored_file_ends_no_pass_and_the_files_after_it_still_copy(tmp_path):
    """`a.txt` is already mirrored at its size, so the pass skips it and goes on: `b.txt` copies, and the
    night is marked because the pass saw every file."""
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(cap, "2026-07-17", {"a.txt": "hello", "b.txt": "world"})
    os.makedirs(os.path.join(dest, "2026-07-17"))
    with open(os.path.join(dest, "2026-07-17", "a.txt"), "w") as f:
        f.write("hello")
    assert nightarchive.archive_night(cap, "2026-07-17", dest) == 1
    assert os.path.exists(os.path.join(dest, "2026-07-17", "b.txt"))
    assert os.path.exists(os.path.join(cap, "2026-07-17", nightarchive._MARKER))


def test_a_custom_marker_is_excluded_from_the_copy_and_from_the_clean_pass_check(tmp_path):
    """The marker the caller names, not the default one, is the file every enumeration leaves out. A
    stale custom marker is not copied, and the clean pass re-marks the night (writes the marker again)."""
    cap = str(tmp_path / "captures")
    dest = str(tmp_path / "backup")
    _night(cap, "2026-07-17", {"a.txt": "rows", "custom.done": "old"})
    assert nightarchive.archive_night(cap, "2026-07-17", dest, marker="custom.done") == 1
    assert not os.path.exists(os.path.join(dest, "2026-07-17", "custom.done"))
    with open(os.path.join(cap, "2026-07-17", "custom.done")) as fh:
        assert fh.readline() == f"mount:{dest}\n", "the clean pass re-marks"


def test_subtree_names_reduces_each_spelling_to_one_plain_name():
    names, refused = nightarchive.subtree_names(["stored/", "./cpap", "stored", "cpap//2026", "incoming2"])
    assert names == ["stored", "cpap", "cpap/2026", "incoming2"]
    assert refused == []


@pytest.mark.parametrize(
    "entry",
    [
        "incoming",
        "incoming/",
        "./incoming",
        "incoming/part",
        "stored/../incoming",
        "",
        ".",
        "./",
        "..",
        "../outbox",
        "/etc",
        "//etc",
        "2026-07-01/",
        "./2026-07-01",
        7,
        None,
    ],
)
def test_subtree_names_refuses_an_entry_that_is_no_tree_of_its_own_and_keeps_the_rest(entry):
    """`.` is all of `captures/`, with `incoming/` in it. `/etc` and `..` are not captures at all."""
    assert nightarchive.subtree_names([entry, "stored"]) == (["stored"], [repr(entry)])


def test_subtree_names_of_a_value_that_is_no_list():
    assert nightarchive.subtree_names(None) == ([], [])
    assert nightarchive.subtree_names([]) == ([], [])
    assert nightarchive.subtree_names("stored") == ([], ["'stored'"]), "a lone name is a config fault, so it is named"
