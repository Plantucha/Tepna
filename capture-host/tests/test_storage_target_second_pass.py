# tepna-capture — tests/test_storage_target_second_pass.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A stored target must pass `validate` again, and a mirror must have a second copy behind it.

Three faults, each of which left the box with one copy of a night while a surface said two:

  • `validate` wrote `kind` into its output and refused `kind` as input. The web handler stores the
    output and the archive poller validates the stored form at its start, so each target saved from
    the Storage card turned the offload OFF at the next start.
  • The loop and the retention gate asked `isdir` of the destination. A mountpoint with no mount is
    an empty folder on the boot disk, and `isdir` says yes to it.
  • A destination that is the captures folder copies no file and still gets the marker.

Each folder, host and night here is made up.
"""

import asyncio
import datetime as dt
import errno
import os
import sys
import time

import pytest
import yaml

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import capture  # noqa: E402
import nightarchive  # noqa: E402
import storage_targets as st  # noqa: E402
from tests.test_webmon_api import _mk, _serve  # noqa: E402

NIGHTS = ("2031-01-03", "2031-01-04", "2031-01-05")
MARKER = ".archived"

#: One valid made-up target for each protocol. `test_each_protocol_has_a_sample` holds this to the table.
SAMPLES = {
    "rsync": {"protocol": "rsync", "host": "nas.example", "user": "tepna", "share": "/vol/tepna"},
    "nfs": {"protocol": "nfs", "host": "nas.example", "share": "/vol/tepna", "mountpoint": "/srv/tepna/archive"},
    "smb": {
        "protocol": "smb",
        "host": "nas.example",
        "share": "tepna",
        "mountpoint": "/srv/tepna/archive",
        "credentials_file": "/etc/tepna/smb.cred",
        "options": "vers=3.0",
    },
    "iscsi": {
        "protocol": "iscsi",
        "host": "nas.example",
        "share": "iqn.2031-01.example:tepna",
        "mountpoint": "/srv/tepna/archive",
    },
    "nvmeof": {
        "protocol": "nvmeof",
        "host": "nas.example",
        "share": "nqn.2031-01.example:tepna",
        "mountpoint": "/srv/tepna/archive",
    },
    "webdav": {"protocol": "webdav", "host": "nas.example", "share": "tepna"},
    "ftp": {"protocol": "ftp", "host": "nas.example", "share": "tepna", "user": "tepna"},
    "local": {"protocol": "local", "mountpoint": "/srv/tepna/archive"},
}


@pytest.fixture(autouse=True)
def _fresh_poller_state(monkeypatch):
    """The pollers write `capture.STATUS` and stop on `capture._STOP`; no test may leave either behind."""
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}
    monkeypatch.setattr(capture, "_now", lambda: dt.datetime(2031, 1, 6, 2, 0, 0))
    yield
    capture._STOP.clear()
    capture.STATUS.clear()
    capture.STATUS["devices"] = {}


def _one_cycle(monkeypatch):
    """The poller's sleep becomes a step that sets the stop event, so the loop body runs one time."""

    async def step(_secs):
        capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", step)


def _night(cap, name):
    """A finished made-up night: one file, last written two days ago."""
    d = cap / name
    d.mkdir(parents=True)
    f = d / "Polar_H10_1_ECG.txt"
    f.write_text("rows of " + name + "\n")
    old = time.time() - 172800
    os.utime(f, (old, old))
    return d


def _roots(monkeypatch, tmp_path):
    """Let a mountpoint live below the test folder; the shipped roots stay as they are."""
    monkeypatch.setattr(st, "MOUNT_ROOTS", tuple(st.MOUNT_ROOTS) + (str(tmp_path),))


def _mounted(monkeypatch, *paths):
    """`ismount` says yes for these paths and no for each other one."""
    yes = {str(p) for p in paths}
    monkeypatch.setattr(os.path, "ismount", lambda p: str(p) in yes)


def _nfs(mountpoint):
    return {"protocol": "nfs", "host": "nas.example", "share": "/vol/tepna", "mountpoint": str(mountpoint)}


def _post(app, body):
    async def go(c):
        r = await c.post("/api/storage", json=body)
        return r.status, await r.json()

    return _serve(app, go)


# ── ST-1 · the stored form of a target is valid input ────────────────────────────────────────────────
def test_each_protocol_has_a_sample():
    assert set(SAMPLES) == set(st.PROTOCOLS)


@pytest.mark.parametrize("proto", sorted(SAMPLES))
def test_a_second_pass_of_validate_returns_the_same_target(proto):
    once = st.validate(SAMPLES[proto])
    assert once["kind"] == st.PROTOCOLS[proto][0]
    assert st.validate(once) == once


def test_the_kind_that_the_protocol_gives_replaces_a_stored_one():
    assert st.validate({**SAMPLES["nfs"], "kind": "transfer"}) == st.validate(SAMPLES["nfs"])
    assert st.validate({**SAMPLES["rsync"], "kind": "mount"}) == st.validate(SAMPLES["rsync"])
    assert st.validate({**SAMPLES["rsync"], "kind": "mount"})["kind"] == "transfer"


def test_an_unknown_field_is_still_refused():
    with pytest.raises(st.StorageError, match=r"^unknown field 'kinds'$"):
        st.validate({**SAMPLES["rsync"], "kinds": "transfer"})


def test_a_transfer_target_saved_through_the_web_handler_starts_the_poller(tmp_path, monkeypatch, caplog):
    app, _cfg, _st, cfg_path, _bus = _mk(tmp_path)
    status, body = _post(app, {"enabled": True, "target": SAMPLES["rsync"]})
    assert (status, body["ok"]) == (200, True)
    with open(cfg_path, encoding="utf-8") as fh:
        stored = yaml.safe_load(fh)
    assert stored["archive"]["target"]["kind"] == "transfer", "the stored form holds the derived key"

    pushed = []

    async def transfer(_captures, xfer, *_rest):
        pushed.append(xfer)

    monkeypatch.setattr(capture, "_archive_transfer", transfer)
    _one_cycle(monkeypatch)
    with caplog.at_level("INFO"):
        asyncio.run(capture.archive_poller(stored, str(tmp_path)))
    msgs = [r.getMessage() for r in caplog.records]
    assert not [m for m in msgs if "REFUSED" in m or "archive: OFF" in m], msgs
    assert "archive: ARMED — rsync://tepna@nas.example:/vol/tepna" in msgs
    assert pushed == [stored["archive"]["target"]]


def test_a_mount_target_saved_through_the_web_handler_starts_the_poller(tmp_path, monkeypatch, caplog):
    _roots(monkeypatch, tmp_path)
    cap, mp = tmp_path / "captures", tmp_path / "nas"
    _night(cap, NIGHTS[0])
    mp.mkdir()
    app, _cfg, _st, cfg_path, _bus = _mk(tmp_path)
    status, body = _post(app, {"enabled": True, "target": _nfs(mp)})
    assert (status, body["ok"]) == (200, True)
    with open(cfg_path, encoding="utf-8") as fh:
        stored = yaml.safe_load(fh)
    assert stored["archive"]["target"]["kind"] == "mount" and stored["archive"]["dest"] == str(mp)

    _mounted(monkeypatch, mp)
    _one_cycle(monkeypatch)
    with caplog.at_level("INFO"):
        asyncio.run(capture.archive_poller(stored, str(tmp_path)))
    msgs = [r.getMessage() for r in caplog.records]
    assert not [m for m in msgs if "REFUSED" in m or "archive: OFF" in m], msgs
    assert f"archive: ARMED — mirror to {mp}" in msgs
    assert (mp / NIGHTS[0] / "Polar_H10_1_ECG.txt").read_text() == "rows of " + NIGHTS[0] + "\n"


# ── ST-2 · a mountpoint with no mount is not a destination ───────────────────────────────────────────
def test_mount_target_of_reads_the_protocol_and_not_the_stored_kind():
    nfs = {"protocol": "NFS", "kind": "transfer", "mountpoint": "/srv/tepna/archive"}
    assert st.mount_target_of({"target": nfs}) == {
        "protocol": "nfs",
        "kind": "mount",
        "mountpoint": "/srv/tepna/archive",
    }
    assert nfs["kind"] == "transfer", "the caller's dict stays as it was"
    assert st.mount_target_of({"target": {"protocol": "local", "mountpoint": "/srv/x"}})["kind"] == "mount"
    assert st.mount_target_of({"target": {"protocol": "rsync", "kind": "mount"}}) is None
    assert st.mount_target_of({"target": {"protocol": "bogus", "kind": "mount"}}) is None
    assert st.mount_target_of({"target": {"kind": "mount"}}) is None
    assert st.mount_target_of({"target": "nfs"}) is None
    assert st.mount_target_of({"dest": "/srv/tepna/archive"}) is None
    assert st.mount_target_of(None) is None


def test_the_loop_writes_nothing_below_a_mountpoint_with_no_mount(tmp_path, monkeypatch, caplog):
    _roots(monkeypatch, tmp_path)
    cap, mp = tmp_path / "captures", tmp_path / "nas"
    _night(cap, NIGHTS[0])
    mp.mkdir()  # the folder is there and no share is mounted on it
    cfg = {"archive": {"enabled": True, "dest": str(mp), "target": _nfs(mp)}}
    _one_cycle(monkeypatch)
    with caplog.at_level("WARNING"):
        asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert os.listdir(mp) == []
    assert not (cap / NIGHTS[0] / MARKER).exists()
    assert capture.STATUS["archive"]["dest_present"] is False
    assert [r.getMessage() for r in caplog.records] == [
        f"archive: dest {mp} is not ready — {mp} exists but nothing is mounted there — install the generated "
        "unit and start it, or nights would be written to the boot disk; skipping until it is (never "
        "creating it on the boot disk)"
    ]


def test_the_loop_mirrors_when_the_share_is_mounted(tmp_path, monkeypatch):
    _roots(monkeypatch, tmp_path)
    cap, mp = tmp_path / "captures", tmp_path / "nas"
    _night(cap, NIGHTS[0])
    mp.mkdir()
    _mounted(monkeypatch, mp)
    cfg = {"archive": {"enabled": True, "dest": str(mp), "target": _nfs(mp)}}
    _one_cycle(monkeypatch)
    asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert (mp / NIGHTS[0] / "Polar_H10_1_ECG.txt").exists()
    assert (cap / NIGHTS[0] / MARKER).exists()
    assert capture.STATUS["archive"]["dest_present"] is True


def test_a_local_target_needs_its_folder_and_no_mount(tmp_path, monkeypatch):
    _roots(monkeypatch, tmp_path)
    cap, disk = tmp_path / "captures", tmp_path / "usb"
    _night(cap, NIGHTS[0])
    disk.mkdir()
    _mounted(monkeypatch)  # no path is a mount
    cfg = {"archive": {"enabled": True, "dest": str(disk), "target": {"protocol": "local", "mountpoint": str(disk)}}}
    _one_cycle(monkeypatch)
    asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert (disk / NIGHTS[0] / "Polar_H10_1_ECG.txt").exists()
    assert capture.STATUS["archive"]["dest_present"] is True


def test_a_dest_with_no_target_keeps_the_folder_test(tmp_path, monkeypatch):
    cap, served = tmp_path / "captures", tmp_path / "served"
    _night(cap, NIGHTS[0])
    served.mkdir()
    _mounted(monkeypatch)  # a served folder is no mount, and the docstring permits it as a dest
    cfg = {"archive": {"enabled": True, "dest": str(served)}}
    _one_cycle(monkeypatch)
    asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert (served / NIGHTS[0] / "Polar_H10_1_ECG.txt").exists()
    assert capture._dest_blocker(str(served), None) is None
    assert capture._dest_blocker(str(tmp_path / "gone"), None) == "it is not present (backup volume unmounted?)"


def test_a_ready_target_with_a_dest_that_is_not_there_is_not_ready(tmp_path, monkeypatch):
    """A hand-written config can name a `dest` below the mountpoint. The mount and the folder must both be there."""
    _roots(monkeypatch, tmp_path)
    mp = tmp_path / "nas"
    mp.mkdir()
    _mounted(monkeypatch, mp)
    mnt = st.mount_target_of({"target": _nfs(mp)})
    assert capture._dest_blocker(str(mp), mnt) is None
    assert capture._dest_blocker(str(mp / "tepna"), mnt) == "it is not present (backup volume unmounted?)"


def _wrong_dest(dest, mp):
    return f"{dest} is not {mp}, the mountpoint of the target, and is not inside it"


def test_a_dest_that_is_not_the_mountpoint_of_the_target_gets_no_copy(tmp_path, monkeypatch, caplog):
    """The share is mounted and ready, and the `dest` is a folder on a different disk. Each copy went
    there, and the marker and the retention gate then read it as the second copy."""
    _roots(monkeypatch, tmp_path)
    cap, mp, other = tmp_path / "captures", tmp_path / "nas", tmp_path / "bootdisk" / "archive"
    mp.mkdir()
    other.mkdir(parents=True)
    _three_mirrored_nights(cap, other)  # the state that the old loop left: a copy and a marker for each night
    _night(cap, "2031-01-02")
    _mounted(monkeypatch, mp)
    mnt = st.mount_target_of({"target": _nfs(mp)})
    assert capture._dest_blocker(str(other), mnt) == _wrong_dest(other, mp)
    assert capture._dest_blocker(str(other), None) is None, "with no target, a folder that is there is a dest"

    cfg = {"archive": {"enabled": True, "dest": str(other), "target": _nfs(mp)}}
    _one_cycle(monkeypatch)
    with caplog.at_level("WARNING"):
        asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert sorted(os.listdir(other)) == list(NIGHTS), "the loop sent no new night"
    assert not (cap / "2031-01-02" / MARKER).exists()
    assert capture.STATUS["archive"]["dest_present"] is False
    assert [r.getMessage() for r in caplog.records] == [
        f"archive: dest {other} is not ready — {_wrong_dest(other, mp)}; skipping until it is (never "
        "creating it on the boot disk)"
    ]
    assert nightarchive.unarchived_nights(str(cap), str(other)) == {"2031-01-02"}, "the old question releases three"
    assert capture._mirror_unconfirmed(str(cap), str(other), mnt) == {"2031-01-02", *NIGHTS}


def test_a_dest_below_the_mountpoint_of_the_target_gets_the_copy(tmp_path, monkeypatch):
    _roots(monkeypatch, tmp_path)
    cap, mp = tmp_path / "captures", tmp_path / "nas"
    below = mp / "tepna" / "nights"
    below.mkdir(parents=True)
    _night(cap, NIGHTS[0])
    _mounted(monkeypatch, mp)
    mnt = st.mount_target_of({"target": _nfs(mp)})
    assert capture._dest_blocker(str(below), mnt) is None
    cfg = {"archive": {"enabled": True, "dest": str(below), "target": _nfs(mp)}}
    _one_cycle(monkeypatch)
    asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert (below / NIGHTS[0] / "Polar_H10_1_ECG.txt").exists()
    assert (cap / NIGHTS[0] / MARKER).exists()
    assert capture._mirror_unconfirmed(str(cap), str(below), mnt) == set()


def test_the_dest_and_the_mountpoint_are_compared_by_resolved_path(tmp_path, monkeypatch):
    """A link into the share is inside it. A path whose TEXT is below the mountpoint, and which leads
    out of the share, is not."""
    _roots(monkeypatch, tmp_path)
    mp, other = tmp_path / "nas", tmp_path / "bootdisk"
    (mp / "tepna").mkdir(parents=True)
    other.mkdir()
    link_in, link_out = tmp_path / "to-nas", mp / "leads-out"
    link_in.symlink_to(mp / "tepna", target_is_directory=True)
    link_out.symlink_to(other, target_is_directory=True)
    _mounted(monkeypatch, mp)
    mnt = st.mount_target_of({"target": _nfs(mp)})
    assert capture._dest_blocker(str(link_in), mnt) is None
    assert capture._dest_blocker(str(link_out), mnt) == _wrong_dest(link_out, mp)
    assert capture._dest_blocker(str(tmp_path / "nas2"), mnt) == _wrong_dest(tmp_path / "nas2", mp)
    assert nightarchive.is_or_inside(str(mp), str(mp)) is True
    assert nightarchive.is_or_inside(str(mp), str(tmp_path)) is False, (
        "the folder that HOLDS the mountpoint is not inside it"
    )


def test_no_second_night_goes_when_the_share_leaves_in_the_middle_of_a_cycle(tmp_path, monkeypatch):
    _roots(monkeypatch, tmp_path)
    cap, mp = tmp_path / "captures", tmp_path / "nas"
    for n in NIGHTS:
        _night(cap, n)
    (cap / "stored").mkdir()
    (cap / "stored" / "pull.bin").write_text("x")
    mp.mkdir()
    _mounted(monkeypatch, mp)
    tried = []

    def night_fails(_captures, night, _dest):
        tried.append(night)
        _mounted(monkeypatch)  # the share leaves; the mountpoint stays as an empty folder
        raise OSError(errno.EIO, "made-up read error")

    monkeypatch.setattr(capture.nightarchive, "archive_night", night_fails)
    cfg = {"archive": {"enabled": True, "dest": str(mp), "target": _nfs(mp)}}
    _one_cycle(monkeypatch)
    asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert len(tried) == 1, "the loop stops at the first night after the share left"
    assert os.listdir(mp) == [], "and no subtree goes below the mountpoint with no mount"


# ── ST-2 and ST-3 · the retention gate ───────────────────────────────────────────────────────────────
def _three_mirrored_nights(cap, dest):
    """Three nights, each with its copy below `dest` and its marker: the state that a bad cycle leaves."""
    for n in NIGHTS:
        _night(cap, n)
        nightarchive.archive_night(str(cap), n, str(dest))
        day_old = time.time() - 86400  # a marker of this minute would count as a write to the night
        os.utime(cap / n / MARKER, (day_old, day_old))


def test_the_gate_keeps_each_night_when_the_target_is_not_ready(tmp_path, monkeypatch):
    _roots(monkeypatch, tmp_path)
    cap, mp = tmp_path / "captures", tmp_path / "nas"
    mp.mkdir()
    _three_mirrored_nights(cap, mp)
    mnt = st.mount_target_of({"target": _nfs(mp)})
    _mounted(monkeypatch)
    assert nightarchive.unarchived_nights(str(cap), str(mp)) == set(), "the old question releases each night"
    assert capture._mirror_unconfirmed(str(cap), str(mp), mnt) == set(NIGHTS)
    _mounted(monkeypatch, mp)
    assert capture._mirror_unconfirmed(str(cap), str(mp), mnt) == set()
    assert capture._mirror_unconfirmed(str(cap), str(mp), None) == set()


def test_the_gate_keeps_each_night_when_the_dest_is_the_captures_folder(tmp_path):
    cap = tmp_path / "captures"
    for n in NIGHTS:
        _night(cap, n)
        (cap / n / nightarchive._MARKER).write_text("")  # the marker of an old pass onto itself
    inside = cap / "backup"
    inside.mkdir()
    link = tmp_path / "link"
    link.symlink_to(cap, target_is_directory=True)
    assert nightarchive.unarchived_nights(str(cap), str(cap)) == set(), "the old question releases each night"
    for dest in (cap, inside, link):
        assert capture._mirror_unconfirmed(str(cap), str(dest), None) == set(NIGHTS), dest


def test_the_storage_poller_deletes_no_night_while_the_share_is_not_mounted(tmp_path, monkeypatch, alert_recorder):
    _roots(monkeypatch, tmp_path)
    cap, mp = tmp_path / "captures", tmp_path / "nas"
    mp.mkdir()
    _three_mirrored_nights(cap, mp)
    cfg = {
        "storage": {"keep_nights": 1, "min_free_gb": 0, "poll_sec": 1},
        "archive": {"enabled": True, "dest": str(mp), "target": _nfs(mp)},
    }
    _mounted(monkeypatch)
    _one_cycle(monkeypatch)
    asyncio.run(capture.storage_poller(cfg, str(tmp_path), alert_recorder()))
    assert sorted(os.listdir(cap)) == list(NIGHTS)
    assert capture.STATUS["storage"]["pruned"] == []
    assert capture.STATUS["storage"]["retention_held"] == list(NIGHTS[:2])

    capture._STOP.clear()
    _mounted(monkeypatch, mp)
    asyncio.run(capture.storage_poller(cfg, str(tmp_path), alert_recorder()))
    assert os.listdir(cap) == [NIGHTS[2]], "with the share mounted, each confirmed night past the limit goes"


# ── ST-2 · the start check ───────────────────────────────────────────────────────────────────────────
def _start_warnings(tmp_path, monkeypatch, caplog, archive):
    from tests.test_capture_defense_gaps import _empty_usb_tree

    ctrl = tmp_path / "control"
    ctrl.write_text("on\n")
    monkeypatch.setattr(capture, "_usb_power_control_path", lambda _h: str(ctrl))
    _empty_usb_tree(tmp_path, monkeypatch)
    with caplog.at_level("WARNING"):
        asyncio.run(capture.startup_defense_check("hci0", {"watchdog": {"usb_path": "11-1.2"}, "archive": archive}))
    return [r.getMessage() for r in caplog.records if "NOT ready (not mounted)" in r.getMessage()]


def test_the_start_check_gives_no_warning_for_a_local_target_that_is_there(tmp_path, monkeypatch, caplog):
    _roots(monkeypatch, tmp_path)
    disk = tmp_path / "usb"
    disk.mkdir()
    _mounted(monkeypatch)
    archive = {"enabled": True, "dest": str(disk), "target": {"protocol": "local", "mountpoint": str(disk)}}
    assert _start_warnings(tmp_path, monkeypatch, caplog, archive) == []


def test_the_start_check_warns_for_a_share_that_is_not_mounted(tmp_path, monkeypatch, caplog):
    _roots(monkeypatch, tmp_path)
    mp = tmp_path / "nas"
    mp.mkdir()
    _mounted(monkeypatch)
    archive = {"enabled": True, "dest": str(mp), "target": _nfs(mp)}
    assert len(_start_warnings(tmp_path, monkeypatch, caplog, archive)) == 1


def test_the_start_check_reads_the_target_and_not_the_dest(tmp_path, monkeypatch, caplog):
    """The target's own mountpoint decides. A mount on some other `dest` does not make the target ready."""
    _roots(monkeypatch, tmp_path)
    mp, other = tmp_path / "nas", tmp_path / "other"
    mp.mkdir()
    other.mkdir()
    _mounted(monkeypatch, other)
    archive = {"enabled": True, "dest": str(other), "target": _nfs(mp)}
    assert len(_start_warnings(tmp_path, monkeypatch, caplog, archive)) == 1


# ── ST-3 · a night is not its own second copy ────────────────────────────────────────────────────────
def test_same_folder_compares_the_folder_and_not_the_text(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    b.mkdir()
    link = tmp_path / "link"
    link.symlink_to(a, target_is_directory=True)
    assert nightarchive.same_folder(str(a), str(a)) is True
    assert nightarchive.same_folder(str(a), str(link)) is True
    assert nightarchive.same_folder(str(a), str(a / ".." / "a")) is True
    assert nightarchive.same_folder(str(a), str(b)) is False
    assert nightarchive.same_folder(str(a), str(tmp_path / "gone")) is False
    assert nightarchive.same_folder(str(tmp_path / "gone"), str(a)) is False


def test_dest_in_captures(tmp_path, monkeypatch):
    cap = tmp_path / "captures"
    (cap / "backup" / "deep").mkdir(parents=True)
    (tmp_path / "captures2").mkdir()
    (tmp_path / "to-cap").symlink_to(cap, target_is_directory=True)
    (tmp_path / "to-inside").symlink_to(cap / "backup", target_is_directory=True)
    yes = [cap, cap / "backup", cap / "backup" / "deep", cap / "not-made", tmp_path / "to-cap", tmp_path / "to-inside"]
    no = [tmp_path, tmp_path / "captures2", tmp_path / "gone", tmp_path / "captures2" / "x"]
    for d in yes:
        assert nightarchive.dest_in_captures(str(cap), str(d)) is True, d
    for d in no:
        assert nightarchive.dest_in_captures(str(cap), str(d)) is False, d
    # A bind mount: two different resolved paths that name one folder.
    monkeypatch.setattr(nightarchive, "same_folder", lambda a, b: (a, b) == (str(tmp_path / "captures2"), str(cap)))
    assert nightarchive.dest_in_captures(str(cap), str(tmp_path / "captures2")) is True
    assert nightarchive.dest_in_captures(str(cap), str(tmp_path / "gone")) is False


def test_archive_night_refuses_the_captures_folder_as_its_destination(tmp_path):
    cap = tmp_path / "captures"
    night = _night(cap, NIGHTS[0])
    link = tmp_path / "link"
    link.symlink_to(cap, target_is_directory=True)
    for dest in (cap, link):
        with pytest.raises(OSError) as e:
            nightarchive.archive_night(str(cap), NIGHTS[0], str(dest))
        assert e.value.errno == errno.EINVAL
        assert e.value.strerror == "the destination is the folder that holds the night, so no second copy is made"
        assert e.value.filename == os.path.join(str(dest), NIGHTS[0])
    assert sorted(os.listdir(night)) == ["Polar_H10_1_ECG.txt"], "no marker, and no new file"


def test_archive_night_still_copies_to_a_different_folder(tmp_path):
    cap, dest = tmp_path / "captures", tmp_path / "backup"
    _night(cap, NIGHTS[0])
    dest.mkdir()
    assert nightarchive.archive_night(str(cap), NIGHTS[0], str(dest)) == 1
    assert (cap / NIGHTS[0] / MARKER).exists()


def test_the_loop_names_the_refusal_and_writes_no_marker(tmp_path, monkeypatch):
    cap = tmp_path / "captures"
    _night(cap, NIGHTS[0])
    cfg = {"archive": {"enabled": True, "dest": str(cap), "include_subtrees": []}}
    _one_cycle(monkeypatch)
    asyncio.run(capture.archive_poller(cfg, str(tmp_path)))
    assert not (cap / NIGHTS[0] / MARKER).exists()
    assert capture.STATUS["archive"]["failed"] == {
        NIGHTS[0]: "EINVAL: [Errno 22] the destination is the folder that holds the night, so no second copy "
        f"is made: '{cap / NIGHTS[0]}'"
    }


@pytest.mark.parametrize("where", ["captures", "inside", "link"])
def test_the_web_handler_refuses_a_target_in_the_captures_folder(tmp_path, monkeypatch, where):
    _roots(monkeypatch, tmp_path)
    cap = tmp_path / "captures"
    (cap / "backup").mkdir(parents=True)
    (tmp_path / "link").symlink_to(cap, target_is_directory=True)
    mp = {"captures": cap, "inside": cap / "backup", "link": tmp_path / "link"}[where]
    app, cfg, _st, cfg_path, _bus = _mk(tmp_path)
    status, body = _post(app, {"enabled": True, "target": {"protocol": "local", "mountpoint": str(mp)}})
    assert status == 400
    assert body == {
        "ok": False,
        "error": f"mountpoint {str(mp)!r} is the captures folder or is inside it — a copy there is no second "
        "copy. Give a folder on a different disk.",
    }
    assert "archive" not in cfg and not os.path.exists(cfg_path), "a refused target leaves the config as it was"


def test_the_web_handler_accepts_a_folder_beside_the_captures_folder(tmp_path, monkeypatch):
    _roots(monkeypatch, tmp_path)
    (tmp_path / "captures").mkdir()
    (tmp_path / "captures2").mkdir()
    app, cfg, _st, _cfg_path, _bus = _mk(tmp_path)
    mp = str(tmp_path / "captures2")
    status, body = _post(app, {"enabled": True, "target": {"protocol": "local", "mountpoint": mp}})
    assert (status, body["ok"]) == (200, True)
    assert cfg["archive"]["dest"] == mp
