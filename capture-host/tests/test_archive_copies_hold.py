# tepna-capture — test_archive_copies_hold.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Does the second copy hold what the box holds? Findings N1 to N5 of read 14 (board #23336), with the
limits of the rulings #23352 and #23353. Every file here is made up."""

import asyncio
import os
import shutil

import pytest

import capture
import diskguard
import nightarchive
import storage_targets

N1, N2, N3 = "2026-07-01", "2026-07-02", "2026-07-03"
MARK = nightarchive._MARKER
T0 = 1_780_000_000


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setattr(nightarchive, "_MTIME_LOST", set())
    monkeypatch.setattr(capture, "STATUS", {})
    capture._STOP.clear()
    yield
    capture._STOP.clear()


@pytest.fixture
def box(tmp_path):
    """(captures, backup). `backup` stands for a mounted disk."""
    cap, dest = tmp_path / "captures", tmp_path / "backup"
    cap.mkdir()
    dest.mkdir()
    return str(cap), str(dest)


@pytest.fixture
def own_disk(monkeypatch, box):
    """Tell `_may_refill` that `backup` is a disk of its own, which one test machine cannot mount."""
    monkeypatch.setattr(nightarchive, "_may_refill", lambda c, d: d == box[1])


def _put(base, name, files, at=T0):
    for fn, text in files.items():
        p = os.path.join(base, name, fn)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as fh:
            fh.write(text)
        os.utime(p, (at, at))


def _read(*parts):
    with open(os.path.join(*parts)) as fh:
        return fh.read()


# ── N1 · a file that changes and keeps its size ─────────────────────────────────────────────────────
def test_a_rewrite_at_the_same_size_reaches_the_mirror_and_until_then_nothing_is_confirmed(box):
    cap, dest = box
    _put(cap, N1, {"score.json": "good", "b.txt": "x"})
    assert nightarchive.archive_night(cap, N1, dest) == 2
    assert nightarchive.unarchived_nights(cap, dest) == set()
    _put(cap, N1, {"score.json": "poor"}, at=T0 + 60)
    assert nightarchive.unarchived_nights(cap, dest) == {N1}, "the pruner must not trust the old text"
    assert nightarchive.archive_night(cap, N1, dest) == 1
    assert _read(dest, N1, "score.json") == "poor"
    assert nightarchive.unarchived_nights(cap, dest) == set()


def test_a_subtree_file_with_the_same_size_and_a_new_time_goes_again(box):
    cap, dest = box
    _put(cap, "stored", {"x/ring.dat": "aaaa"})
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 1
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 0
    _put(cap, "stored", {"x/ring.dat": "bbbb"}, at=T0 + 60)
    assert nightarchive.mirror_subtree(cap, "stored", dest) == 1
    assert _read(dest, "stored", "x/ring.dat") == "bbbb"


@pytest.mark.parametrize(
    "newer,lost,same",
    [(0, False, True), (2, False, True), (-2, False, True), (3, False, False), (-3, False, False)]
    + [(3, True, True), (9e6, True, True), (-2, True, True), (-3, True, False)],
)
def test_the_one_rule(tmp_path, newer, lost, same):
    a, b = tmp_path / "a", tmp_path / "b"
    a.write_text("1234")
    b.write_text("5678")
    os.utime(a, (T0, T0))
    os.utime(b, (T0 + newer, T0 + newer))
    assert nightarchive._same_copy(a.stat(), b.stat(), lost) is same
    b.write_text("56789")
    os.utime(b, (T0, T0))
    assert nightarchive._same_copy(a.stat(), b.stat(), lost) is False


@pytest.mark.parametrize("refuses", [False, True])
def test_a_mount_that_drops_the_mtime_is_learned_once_and_then_nothing_is_copied_twice(box, monkeypatch, refuses):
    """Else each file would go on every poll and no night would ever be confirmed (ruling #23352)."""
    cap, dest = box
    real = os.utime

    def utime(path, *a, **kw):
        if str(path).startswith(dest):
            if refuses:
                raise PermissionError(1, "Operation not permitted")
            return
        real(path, *a, **kw)

    for n in (N1, N2):
        _put(cap, n, {"a.txt": "one", "b.txt": "two"})
    monkeypatch.setattr(nightarchive.os, "utime", utime)
    assert not nightarchive.mtime_lost(dest)
    assert nightarchive.archive_night(cap, N1, dest) == 2
    assert nightarchive.mtime_lost(dest) and not nightarchive.mtime_lost(cap)
    assert nightarchive.archive_night(cap, N1, dest) == 0
    assert nightarchive.unarchived_nights(cap, dest) == {N2}
    # A NEW process knows nothing yet: it confirms nothing, and one copied file teaches it again.
    nightarchive._MTIME_LOST.clear()
    assert nightarchive.unarchived_nights(cap, dest) == {N1, N2}
    assert nightarchive.archive_night(cap, N1, dest) == 1
    assert nightarchive.unarchived_nights(cap, dest) == {N2}
    # And a source that changes after its copy is still seen, by its newer time.
    later = os.stat(os.path.join(dest, N1, "a.txt")).st_mtime + 60
    with open(os.path.join(cap, N1, "a.txt"), "w") as fh:
        fh.write("ONE")
    real(os.path.join(cap, N1, "a.txt"), (later, later))
    assert nightarchive.unarchived_nights(cap, dest) == {N1, N2}


def test_a_source_written_DURING_its_copy_is_older_on_the_mirror_and_goes_again(box):
    cap, dest = box
    _put(cap, "cpap", {"a.edf": "11"})

    def copy(sp, tmp):
        shutil.copy(sp, tmp)
        _put(cap, "cpap", {"a.edf": "22"}, at=T0 + 60)

    assert nightarchive.mirror_subtree(cap, "cpap", dest, _copy=copy) == 1
    assert not nightarchive.mtime_lost(dest), "a busy source says nothing about the mount"
    assert nightarchive.mirror_subtree(cap, "cpap", dest) == 1
    assert _read(dest, "cpap", "a.edf") == "22"


# ── N4 · a read error in the middle of a copy ───────────────────────────────────────────────────────
@pytest.mark.parametrize("tree", ["night", "subtree"])
def test_a_copy_that_breaks_leaves_the_good_copy_and_no_rest(box, tree):
    cap, dest = box
    name = N1 if tree == "night" else "stored"

    def go(**kw):
        if tree == "night":
            return nightarchive.archive_night(cap, name, dest, **kw)
        return nightarchive.mirror_subtree(cap, name, dest, **kw)

    _put(cap, name, {"a.dat": "x" * 100})
    assert go() == 1
    _put(cap, name, {"a.dat": "y" * 120}, at=T0 + 60)

    def broken(sp, tmp):
        with open(tmp, "w") as fh:
            fh.write("y" * 10)
        raise OSError(5, "Input/output error")

    with pytest.raises(OSError, match="Input/output error"):
        go(_copy=broken)
    assert _read(dest, name, "a.dat") == "x" * 100
    assert os.listdir(os.path.join(dest, name)) == ["a.dat"]
    # A power cut runs no `finally`. The next pass removes that rest, and no file that the box itself holds.
    rest, own = "gone.dat" + nightarchive._PART, "own" + nightarchive._PART
    _put(dest, name, {rest: "half", "sub/" + rest: "half", "old.dat": "kept"})
    _put(cap, name, {own: "mine"})
    assert go() == 2
    assert sorted(nightarchive.rel_files(os.path.join(dest, name))) == ["a.dat", "old.dat", own]
    assert go() == 0, "the file of the box with that ending stays on the mirror and does not go again"


def test_a_rest_that_cannot_be_removed_does_not_stop_the_copy(box, monkeypatch):
    cap, dest = box
    _put(cap, N1, {"a.txt": "x"})
    _put(dest, N1, {"z" + nightarchive._PART: "half"})
    real = os.unlink

    def unlink(p, *a, **kw):
        if os.path.basename(p) == "z" + nightarchive._PART:
            raise PermissionError(13, "Permission denied")
        real(p, *a, **kw)

    monkeypatch.setattr(nightarchive.os, "unlink", unlink)
    assert nightarchive.archive_night(cap, N1, dest) == 1


# ── N2 · the copies are not where we copy to today ──────────────────────────────────────────────────
def test_a_new_empty_disk_gets_the_old_nights_after_the_new_ones(box, own_disk):
    cap, dest = box
    for n in (N1, N2):
        _put(cap, n, {"a.txt": n})
        nightarchive.archive_night(cap, n, dest)
    assert nightarchive.pending_nights(cap, set(), dest=dest) == []
    shutil.rmtree(dest)
    os.makedirs(dest)
    _put(cap, N3, {"a.txt": N3})
    assert nightarchive.pending_nights(cap, set(), dest=dest) == [N3, N1, N2], "a night with no copy goes first"
    assert nightarchive.pending_nights(cap, {N1}, dest=dest) == [N3, N2]
    assert nightarchive.pending_nights(cap, set()) == [N3]


def test_an_empty_folder_on_the_SAME_file_system_gets_no_old_night(box):
    """What an unmounted disk leaves behind. The real `_may_refill` answers here."""
    cap, dest = box
    _put(cap, N1, {"a.txt": "x"})
    n1 = os.path.join(cap, N1)
    nightarchive.write_marker(n1, nightarchive.mount_target(dest), nightarchive._signatures(n1, nightarchive._MARKER))
    _put(cap, N2, {"a.txt": "x"})
    assert nightarchive.pending_nights(cap, set(), dest=dest) == [N2]


@pytest.mark.parametrize(
    "devs,may",
    [
        ({"/c": 1, "/": 1, "/d": 2}, True),
        ({"/c": 1, "/": 1, "/d": 1}, False),
        ({"/c": 2, "/": 1, "/d": 1}, False),  # the captures have a disk of their own, the mount point does not
        ({"/c": 2, "/": 1, "/d": 2}, False),
        ({"/c": 2, "/": 1, "/d": 3}, True),
    ],
)
def test_only_a_disk_of_its_own_may_be_filled_again(devs, may):
    assert nightarchive._may_refill("/c", "/d", _dev=devs.__getitem__) is may


def test_a_destination_that_cannot_be_asked_is_not_filled_again(tmp_path):
    assert nightarchive._may_refill(str(tmp_path), str(tmp_path / "gone")) is False


def _target(**kw):
    return {"protocol": "rsync", "host": "nas", "user": "u", "share": "/srv/a", **kw}


def test_a_target_has_one_name_and_the_account_is_not_in_it():
    names = [
        storage_targets.target_name(t)
        for t in (_target(), _target(user="v"), _target(host="b"), _target(port=2222), _target(share="/srv/b"))
    ]
    assert names[0] == names[1] == "rsync://nas/srv/a"
    assert names[2:] == ["rsync://b/srv/a", "rsync://nas:2222/srv/a", "rsync://nas/srv/b"]


def test_a_new_target_gets_the_old_nights_and_a_marker_with_no_name_counts_for_today(box):
    cap, _ = box
    for n, text in ((N1, ""), (N2, "rsync://old"), (N3, "rsync://new")):
        _put(cap, n, {"a.txt": "x"})
        _put(cap, n, {MARK: text}, at=T0 + 60)
    assert nightarchive.pending_nights(cap, set(), target="rsync://new") == [N2]
    nightarchive.adopt_old_markers(cap, "rsync://new")
    assert [_read(cap, n, MARK) for n in (N1, N2, N3)] == ["rsync://new", "rsync://old", "rsync://new"]
    assert os.stat(os.path.join(cap, N1, MARK)).st_mtime == T0 + 60, "a newer marker would hide a later write"
    assert sorted(os.listdir(cap)) == [N1, N2, N3]
    assert nightarchive.pending_nights(cap, set(), target="rsync://third") == [N1, N2, N3]


def test_a_night_with_no_marker_gets_none_and_the_later_nights_are_still_named(box):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"})
    _put(cap, N2, {MARK: ""})
    nightarchive.adopt_old_markers(cap, "rsync://new")
    assert not os.path.exists(os.path.join(cap, N1, MARK))
    assert _read(cap, N2, MARK) == "rsync://new"


def test_a_marker_that_cannot_be_read_offers_the_night_again(box):
    cap, _ = box
    assert nightarchive._names_other_target(os.path.join(cap, N1), "rsync://new", MARK) is True


# ── N3 · one bad night, and N5 · a write during the push ────────────────────────────────────────────
def _push(monkeypatch, answers, during=lambda name: None):
    sent = []

    async def push(src, target, timeout=1800.0, *, only=()):
        name = os.path.basename(src)
        sent.append(name)
        during(name)
        return {"ok": True, "verified": True, "detail": "copied", **answers.get(name, {})}

    monkeypatch.setattr(storage_targets, "push_night", push)
    monkeypatch.setattr(nightarchive, "copy_blocked_nights", lambda c, s: set())
    return sent


def _transfer(cap, subtrees=("stored", "cpap")):
    asyncio.run(capture._archive_transfer(cap, _target(), 0.0, {"mode": "after_settle"}, subtrees))
    return capture.STATUS["archive"]


BAD = {"ok": False, "verified": False, "detail": "rsync exit 23", "link_failure": False}


def test_one_night_that_fails_does_not_stop_the_later_nights_and_the_trees(box, monkeypatch):
    cap, _ = box
    for n in (N1, N2, N3, "stored", "cpap"):
        _put(cap, n, {"a.txt": "x"})
    unsure = {"ok": True, "verified": False, "detail": "re-check still lists 1 item(s)", "link_failure": False}
    sent = _push(monkeypatch, {N1: BAD, N2: unsure, "stored": BAD})
    st = _transfer(cap)
    assert sent == [N1, N2, N3, "stored", "cpap"]
    assert st["failed"] == {N1: BAD["detail"], N2: unsure["detail"], "stored": BAD["detail"]}
    assert st["last"] == N3
    assert [os.path.exists(os.path.join(cap, n, MARK)) for n in (N1, N2, N3)] == [False, False, True]
    assert _read(cap, N3, MARK).splitlines()[0] == storage_targets.target_name(_target())
    _push(monkeypatch, {})
    assert _transfer(cap)["failed"] == {}, "a round that goes well clears the names"


def test_the_transfer_sends_the_old_nights_to_a_NEW_target_and_not_to_the_one_of_today(box, monkeypatch):
    cap, _ = box
    for n, text in ((N1, ""), (N2, "rsync://old/srv/a")):
        _put(cap, n, {"a.txt": "x"})
        _put(cap, n, {MARK: text}, at=T0 + 60)
    sent = _push(monkeypatch, {})
    _transfer(cap)
    assert sent == [N2], "the box holds 60 empty markers, and none of those nights goes again"
    here = storage_targets.target_name(_target())
    assert _read(cap, N1, MARK) == here, "nobody read that night for this copy, so its marker has no digest"
    assert _read(cap, N2, MARK).splitlines()[0] == here and len(_read(cap, N2, MARK).splitlines()) == 2


def test_a_failed_LINK_still_ends_the_round(box, monkeypatch):
    cap, _ = box
    for n in (N1, N2, "stored"):
        _put(cap, n, {"a.txt": "x"})
    sent = _push(monkeypatch, {N1: {**BAD, "link_failure": True}})
    assert list(_transfer(cap)["failed"]) == [N1]
    assert sent == [N1]


@pytest.mark.parametrize("rcs,link", [((255,), True), ((124,), True), ((127,), True), ((23,), False)])
@pytest.mark.parametrize("copy_ok", [False, True])
def test_the_push_says_if_the_link_failed(monkeypatch, rcs, link, copy_ok):
    codes = [0, *rcs] if copy_ok else list(rcs)

    async def run(argv, timeout):
        return codes.pop(0), "text"

    monkeypatch.setattr(storage_targets, "_run", run)
    r = asyncio.run(storage_targets.push_night("/x/" + N1, _target()))
    assert (r["ok"], r["verified"], r["link_failure"]) == (copy_ok, False, link)


def test_a_file_written_during_the_push_leaves_the_night_unmarked(box, monkeypatch):
    """Its mtime is older than a marker made after the push, so nothing would offer the night again."""
    cap, _ = box
    for n in (N1, N2):
        _put(cap, n, {"a.txt": "x"})
    _push(monkeypatch, {}, during=lambda n: _put(cap, n, {"late.txt": "y"}) if n == N1 else None)
    st = _transfer(cap)
    assert not os.path.exists(os.path.join(cap, N1, MARK)) and os.path.exists(os.path.join(cap, N2, MARK))
    assert st["last"] == N2 and st["failed"] == {}
    _put(cap, N2, {"b.txt": "x"}, at=T0 * 2)
    _push(monkeypatch, {}, during=lambda n: _put(cap, n, {"late.txt": "z"}, at=T0 + 9))
    st = _transfer(cap)
    assert st["verified"] is False and "changed during the push" in st["detail"]


@pytest.mark.parametrize("when", ["before", "after"])
def test_a_night_that_cannot_be_read_around_its_push_is_named(box, monkeypatch, when):
    cap, _ = box
    for n in (N1, N2):
        _put(cap, n, {"a.txt": "x"})
    sent = _push(monkeypatch, {})
    real = nightarchive._signatures

    def signatures(d, marker):
        if d.endswith(N1) and (when == "before" or N1 in sent):
            raise PermissionError(13, "Permission denied")
        return real(d, marker)

    monkeypatch.setattr(nightarchive, "_signatures", signatures)
    st = _transfer(cap)
    assert sent == ([N2] if when == "before" else [N1, N2])
    assert "Permission denied" in st["failed"][N1] and st["last"] == N2
    assert not os.path.exists(os.path.join(cap, N1, MARK))


# ── the mounted form, through its poller ────────────────────────────────────────────────────────────
def _one_poll(box, monkeypatch):
    """One round of the real poller. The next look at the schedule ends it."""
    cap, dest = box
    rounds = []

    def due(schedule, now, last):
        rounds.append(1)
        if len(rounds) > 1:
            capture._STOP.set()
        return len(rounds) == 1

    monkeypatch.setattr(storage_targets, "due", due)
    monkeypatch.setattr(nightarchive, "copy_blocked_nights", lambda c, s: set())
    capture._STOP.clear()
    cfg = {"archive": {"enabled": True, "dest": dest, "poll_sec": 0.001}}
    asyncio.run(asyncio.wait_for(capture.archive_poller(cfg, os.path.dirname(cap)), 20))
    return capture.STATUS["archive"]


def test_the_mounted_form_goes_on_after_a_bad_night_and_a_bad_tree(box, monkeypatch, own_disk):
    cap, dest = box
    for n in (N1, N2, "stored", "cpap"):
        _put(cap, n, {"a.txt": "x"})
    for n in (N1, "stored"):  # a folder where the copy must go
        os.makedirs(os.path.join(dest, n, "a.txt"))
    st = _one_poll(box, monkeypatch)
    assert sorted(st["failed"]) == [N1, "stored"] and st["last"] == N2
    assert _read(dest, N2, "a.txt") == _read(dest, "cpap", "a.txt") == "x"
    assert st["mirror_keeps_mtime"] is True
    # The disk is replaced by an empty one: N2 has its marker, and it goes again.
    shutil.rmtree(dest)
    os.makedirs(dest)
    st = _one_poll(box, monkeypatch)
    assert st["failed"] == {} and _read(dest, N2, "a.txt") == "x"


def test_a_disk_that_goes_away_ends_the_round_and_no_tree_is_made_below_it(box, monkeypatch):
    cap, dest = box
    for n in (N1, N2, "stored"):
        _put(cap, n, {"a.txt": "x"})
    tried = []

    def gone(captures, night, d):
        tried.append(night)
        shutil.rmtree(d)
        raise OSError(5, "Input/output error")

    monkeypatch.setattr(nightarchive, "archive_night", gone)
    st = _one_poll(box, monkeypatch)
    assert tried == [N1] and list(st["failed"]) == [N1]
    assert not os.path.exists(dest)


def test_the_status_says_when_the_mount_drops_the_mtime_and_the_log_says_it_once(box, monkeypatch, caplog):
    cap, dest = box
    _put(cap, N1, {"a.txt": "x"})
    nightarchive._MTIME_LOST.add(dest)
    with caplog.at_level("WARNING"):
        assert _one_poll(box, monkeypatch)["mirror_keeps_mtime"] is False
        _one_poll(box, monkeypatch)
    assert len([r for r in caplog.records if "does not keep the mtime" in r.getMessage()]) == 1


def test_the_mounted_form_names_its_disk_in_an_old_marker(box, monkeypatch):
    cap, dest = box
    _put(cap, N1, {"a.txt": "x"})
    _put(cap, N1, {MARK: ""}, at=T0 + 60)
    _one_poll(box, monkeypatch)
    assert _read(cap, N1, MARK) == f"mount:{dest}"
    assert not os.path.exists(os.path.join(dest, N1)), "the same file system gets no old night"


# ── the box clock goes ahead, a copy is made, and the clock goes back (Tern, board #28412) ───────────


def _mark(cap, way, monkeypatch):
    """Copy N1 to a folder on the same disk or by a push, with a clock that is 3 h ahead."""
    if way == "folder":
        nightarchive.archive_night(cap, N1, os.path.join(os.path.dirname(cap), "backup"))
    else:
        _push(monkeypatch, {})
        _transfer(cap)
    os.utime(os.path.join(cap, N1, MARK), (T0 + 10_800, T0 + 10_800))


@pytest.mark.parametrize("way", ["folder", "push"])
@pytest.mark.parametrize("name", ["a.txt", "evening.txt"])  # the night grows, or a quiet day and a new session
def test_a_night_that_grows_after_the_clock_went_back_is_offered_again(box, monkeypatch, way, name):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"}, at=T0)
    _mark(cap, way, monkeypatch)
    assert nightarchive.pending_nights(cap, set()) == []
    _put(cap, N1, {name: "x" * 5000}, at=T0 + 60)  # older than the marker
    assert nightarchive.pending_nights(cap, set()) == [N1]


def test_a_file_that_keeps_its_size_or_goes_away_makes_the_night_go_again(box, monkeypatch):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x", "b.txt": "y"}, at=T0)
    _mark(cap, "folder", monkeypatch)
    _put(cap, N1, {"a.txt": "z"}, at=T0 + 60)
    assert nightarchive.pending_nights(cap, set()) == [N1]
    _put(cap, N1, {"a.txt": "x"}, at=T0)
    assert nightarchive.pending_nights(cap, set()) == []
    os.unlink(os.path.join(cap, N1, "b.txt"))
    assert nightarchive.pending_nights(cap, set()) == [N1]


def test_a_file_with_a_new_size_and_its_old_time_makes_the_night_go_again(box, monkeypatch):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"}, at=T0)
    _mark(cap, "folder", monkeypatch)
    assert nightarchive.pending_nights(cap, set()) == []
    _put(cap, N1, {"a.txt": "xy"}, at=T0)
    assert nightarchive.pending_nights(cap, set()) == [N1]


def test_a_file_with_a_time_after_the_marker_does_not_make_an_unchanged_night_go_each_time(box, monkeypatch):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"}, at=T0 + 20_000)
    _mark(cap, "folder", monkeypatch)
    assert nightarchive.pending_nights(cap, set()) == []


def test_a_file_that_nobody_can_stat_counts_as_grown_although_the_digest_is_the_same(box, monkeypatch):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"}, at=T0)
    night = os.path.join(cap, N1)
    nightarchive.write_marker(night, "mount:/b", {"a.txt": None})
    monkeypatch.setattr(nightarchive, "_signatures", lambda *_a: {"a.txt": None})
    assert nightarchive.pending_nights(cap, set()) == [N1]


def _old_marker(cap, name, at):
    """A marker with no digest, from before 2026-12-26: the times of the files decide."""
    path = os.path.join(cap, N1, name)
    with open(path, "w", encoding="utf-8"):
        pass
    os.utime(path, (at, at))
    return path


def test_only_the_marker_of_the_question_is_no_file_of_the_night(box):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"}, at=T0)
    _old_marker(cap, ".other", T0 + 60)
    assert nightarchive._grew_since_marker(os.path.join(cap, N1), ".other") is False
    _old_marker(cap, MARK, T0 + 120)
    assert nightarchive._grew_since_marker(os.path.join(cap, N1), ".other") is True


def test_a_marker_that_another_pass_writes_during_the_question_is_no_growth(box, monkeypatch):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"}, at=T0)
    path, walk = _old_marker(cap, MARK, T0 + 60), nightarchive.rel_files

    def late(*args):
        os.utime(path, (T0 + 120, T0 + 120))
        return walk(*args)

    monkeypatch.setattr(nightarchive, "rel_files", late)
    assert nightarchive._grew_since_marker(os.path.join(cap, N1), MARK) is False
    assert os.stat(path).st_mtime == T0 + 120


def test_a_new_marker_still_names_its_target(box, monkeypatch):
    cap, _ = box
    _put(cap, N1, {"a.txt": "x"}, at=T0)
    nightarchive.write_marker(os.path.join(cap, N1), "rsync://a", {"a.txt": (1, int(T0 * 1e9))})
    assert nightarchive.pending_nights(cap, set(), target="rsync://a") == []
    assert nightarchive.pending_nights(cap, set(), target="rsync://b") == [N1]


def test_a_step_ahead_does_not_release_a_night_that_records_to_the_copy(box, monkeypatch):
    cap, _ = box
    _put(cap, N1, {"Polar_H10_1_ECG.txt": "x"}, at=T0)
    step = [0.0]
    clock = diskguard.SteppedClock(lambda: T0 + 60 + step[0], lambda: 5.0)
    monkeypatch.setattr(diskguard, "_CLOCK", clock)
    assert nightarchive.copy_blocked_nights(cap, 1800) == {N1}
    step[0] = 10_800.0
    assert nightarchive.copy_blocked_nights(cap, 1800) == {N1}
