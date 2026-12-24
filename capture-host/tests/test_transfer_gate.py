# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The retention gate for a TRANSFER (rsync-over-ssh) archive target, 2026-09-20.

Three defects read in the tree while wiring the TrueNAS offload, none ever exercised because no night
had been pushed by this path: (1) `storage_poller` gated retention on `archive.dest` only, so a box
archiving by rsync had NO gate — `keep_nights > 0` pruned by age while the verified-push markers went
unread; (2) `rsync_argv` sent a night's CONTENTS into `share/` itself, so every night would have
flattened into one directory; (3) `include_subtrees` was honoured by the mount form and ignored by the
transfer form. Every gate here FAILS SAFE: unreachable means protect everything, never assume archived.

A fourth, read on the real box on 2026-11-29 and closed here: the archive writes `.archived` INSIDE
the night directory after the dry-run that verified the remote, and `rsync_argv` excluded nothing, so
`confirm_night`'s dry-run listed that marker as still to send. The file that RECORDS a verified mirror
was the one file the remote could not hold, so the gate read every mirrored night as unconfirmed. The
box held 4 nights for that reason — every night past its 60-night policy — and the log called them
never mirrored (residue `2026-11-29-the-archive-marker-makes-its-own-night-unconfirmable`)."""

import datetime as _dt
import logging
import os
import shutil
import subprocess
import time

import pytest

import capture
import nightarchive
import storage_targets as st
from test_capture_runners import _clean_stop, _run, _stop_after  # noqa: F401 — autouse fixture: resets _STOP/STATUS per test

RSYNC = {
    "protocol": "rsync",
    "host": "192.168.0.142",
    "user": "truenas_admin",
    "share": "/mnt/Storage10TB/vigil-archive/captures",
    "identity": "/var/lib/tepna/keys/id_ed25519_nas",
}


def _target():
    return st.validate(RSYNC)


# ── (2) a night lands UNDER ITS OWN NAME ────────────────────────────────────────────────────────────
def test_rsync_argv_puts_the_night_under_share_slash_night_not_flat_into_share():
    argv = st.rsync_argv("/srv/tepna/captures/2026-09-15", _target())
    assert argv[-2] == "/srv/tepna/captures/2026-09-15/", "contents of the night…"
    assert argv[-1] == "truenas_admin@192.168.0.142:/mnt/Storage10TB/vigil-archive/captures/2026-09-15/", (
        "…into share/<night>/ — never share/ itself"
    )
    # a trailing slash on the source is tolerated and does not eat the name
    assert st.rsync_argv("/srv/tepna/captures/2026-09-15/", _target())[-1].endswith("/2026-09-15/")
    # the same shape carries a subtree
    assert st.rsync_argv("/srv/tepna/captures/stored", _target())[-1].endswith("/captures/stored/")


# ── (4) the archive's own marker is not a pending transfer ─────────────────────────────────────────
def test_the_archive_marker_is_excluded_from_the_push_and_from_the_dry_run():
    """One argv serves the push, the verify and the retention gate, so the exclude belongs to all
    three. The name is a copy of the archive's own constant, because this module imports none of the
    archive's dependency chain — so the two are pinned equal here."""
    assert st._ARCHIVE_MARKER == nightarchive._MARKER, "the exclude must name the file the archive writes"
    for argv in (
        st.rsync_argv("/srv/tepna/captures/2026-09-27", _target()),
        st.rsync_argv("/srv/tepna/captures/2026-09-27", _target(), dry_run=True),
    ):
        assert f"--exclude={nightarchive._MARKER}" in argv, argv


@pytest.mark.skipif(not shutil.which("rsync"), reason="rsync not installed")
def test_real_rsync_reads_a_marked_night_as_matching_and_still_sees_a_real_file(tmp_path):
    """THE DEFECT, through the real binary and the real flag list.

    A stub cannot answer this question: it asks what rsync itself reports for a night that differs
    from the remote by the marker alone. The flags come from `rsync_argv`, so the exclude is proven
    where the gate reads it, and only the remote operand becomes a local directory — rsync ignores
    `-e` with no remote spec. Before the exclude this printed `>f+++++++++ .archived`, which
    `_pending_items` keeps, which `confirm_night` reads as unconfirmed.
    """
    src, dst = tmp_path / "2026-09-27", tmp_path / "remote"
    src.mkdir()
    dst.mkdir()
    (src / "a_b_c_ECG.txt").write_text("ecg")
    shutil.copy2(src / "a_b_c_ECG.txt", dst / "a_b_c_ECG.txt")  # the push landed
    (src / nightarchive._MARKER).write_text("")  # and the archive then stamped the night

    argv = st.rsync_argv(str(src), _target(), dry_run=True)
    argv[-1] = str(dst) + "/"
    r = subprocess.run(argv, capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stdout + r.stderr
    assert st._pending_items(r.stdout) == [], f"the marker read as a pending transfer: {r.stdout!r}"

    # THE CONTROL. An exclude that blinded the gate to a real file would pass the assertion above.
    (src / "a_b_c_PPG.txt").write_text("ppg")
    r2 = subprocess.run(argv, capture_output=True, text=True, timeout=60)
    assert any("a_b_c_PPG.txt" in ln for ln in st._pending_items(r2.stdout)), r2.stdout


@pytest.mark.skipif(not shutil.which("rsync"), reason="rsync not installed")
def test_confirm_night_reads_a_pushed_night_that_carries_its_marker_as_CONFIRMED(tmp_path, monkeypatch):
    """THE ANSWER the box acts on, in one composition. The test above measures what rsync PRINTS for
    a marked night; this one asks `confirm_night` itself, over the real binary, and reads the pair it
    returns. Only `st._run` is replaced, by a runner that executes the argv it was handed with the
    remote operand pointed at a local directory — so `confirm_night` builds its own argv and parses
    its own output, and the exclude is proven where the pruner reads the answer.

    Three tests held this before and none of them held it end to end: the contract test asks
    `rsync_argv`, the truth table stubs `_run` and feeds canned text, and the measurement above calls
    `rsync_argv` directly. A `confirm_night` that built its argv by hand would pass all three and
    hold every mirrored night for ever, which is the defect this file opens on."""
    src, dst = tmp_path / "2026-09-27", tmp_path / "remote"
    src.mkdir()
    dst.mkdir()
    (src / "a_b_c_ECG.txt").write_text("ecg")
    shutil.copy2(src / "a_b_c_ECG.txt", dst / "a_b_c_ECG.txt")  # the push landed, mtime and all
    (src / nightarchive._MARKER).write_text("")  # and the archive then stamped the night

    seen = []

    async def real_rsync(argv, timeout):
        seen.append(argv)
        p = subprocess.run([*argv[:-1], str(dst) + "/"], capture_output=True, text=True, timeout=60)
        return p.returncode, p.stdout + p.stderr

    monkeypatch.setattr(st, "_run", real_rsync)

    assert _run(st.confirm_night(str(src), _target())) == (True, True), seen
    assert f"--exclude={nightarchive._MARKER}" in seen[0], "the gate's OWN argv carries the exclude"

    # THE CONTROL. A gate blinded to real files would pass the assertion above just as well.
    (src / "a_b_c_PPG.txt").write_text("ppg")
    assert _run(st.confirm_night(str(src), _target())) == (False, True), "a file the remote lacks = not held"


# ── (1) confirm_night / confirm_nights — the truth table, fail-safe ────────────────────────────────
def _patch_run(monkeypatch, results):
    """`results`: list of (rc, out) consumed in order; records the argv of each call."""
    calls = []

    async def fake_run(argv, timeout):
        calls.append(argv)
        return results.pop(0)

    monkeypatch.setattr(st, "_run", fake_run)
    return calls


def test_the_remote_name_keeps_a_letter_that_sits_beside_the_slash():
    """Only the slash is trimmed. A folder name that ends in the letter X keeps it, on both sides."""
    argv = st.rsync_argv("/srv/cap/nightX/", {**_target(), "share": "/pool/BOX/"})
    assert argv[-2] == "/srv/cap/nightX/" and argv[-1].endswith(":/pool/BOX/nightX/")


def test_confirm_night_bounds_the_remote_question(monkeypatch):
    bounds = []

    async def fake_run(argv, timeout):
        bounds.append(timeout)
        return 0, ""

    monkeypatch.setattr(st, "_run", fake_run)
    assert _run(st.confirm_night("/c/2026-09-15", _target())) == (True, True)
    assert _run(st.confirm_night("/c/2026-09-15", _target(), 7.0)) == (True, True)
    assert bounds == [300.0, 7.0]


def test_a_push_with_the_verify_off_says_so_in_its_detail(monkeypatch):
    calls = _patch_run(monkeypatch, [(0, "")])
    assert _run(st.push_night("/c/2026-09-15", {**_target(), "verify": False})) == {
        "ok": True,
        "verified": False,
        "detail": "copied (verification disabled)",
    }
    assert len(calls) == 1


def test_confirm_night_is_true_only_for_rc0_with_nothing_pending(monkeypatch):
    calls = _patch_run(monkeypatch, [(0, "sending incremental file list\n\nsent 100 bytes\ntotal size is 5\n")])
    assert _run(st.confirm_night("/c/2026-09-15", _target())) == (True, True)
    assert "--dry-run" in calls[0] and "--itemize-changes" in calls[0]
    _patch_run(monkeypatch, [(0, "sending incremental file list\n>f.st...... Polar_H10_ECG.txt\nsent 1 bytes\n")])
    assert _run(st.confirm_night("/c/2026-09-15", _target())) == (False, True), "one pending file = not held"
    _patch_run(monkeypatch, [(23, "rsync: change_dir failed: No such file or directory\n")])
    assert _run(st.confirm_night("/c/2026-09-15", _target())) == (False, True), "remote dir missing"


def test_confirm_night_link_failures_are_unreachable_and_unconfirmed(monkeypatch):
    for rc in (255, 124, 127):
        _patch_run(monkeypatch, [(rc, "ssh: connect to host 192.168.0.142 port 22: No route to host")])
        assert _run(st.confirm_night("/c/2026-09-15", _target())) == (False, False), rc
    # a non-rsync transfer target confirms nothing, ever
    webdav = st.validate({"protocol": "webdav", "host": "nas.local", "share": "/dav"})
    assert _run(st.confirm_night("/c/2026-09-15", webdav)) == (False, False)


def test_confirm_nights_stops_at_the_first_link_failure_and_protects_the_rest(tmp_path, monkeypatch):
    for n in ("2026-09-13", "2026-09-14", "2026-09-15", "2026-09-16"):
        os.makedirs(str(tmp_path / n))
    calls = _patch_run(
        monkeypatch,
        [
            (0, "sent 1 bytes\n"),  # 09-13 confirmed
            (0, ">f+++++++++ x.txt\n"),  # 09-14 pending → unconfirmed
            (255, "ssh: connection refused"),  # 09-15 link dead → stop
        ],
    )
    out = _run(st.confirm_nights(str(tmp_path), ["2026-09-13", "2026-09-14", "2026-09-15", "2026-09-16"], _target()))
    assert out == {"2026-09-14", "2026-09-15", "2026-09-16"}, "09-16 protected without being asked"
    assert len(calls) == 3
    assert _run(st.confirm_nights(str(tmp_path), [], _target())) == set() and len(calls) == 3, "no ssh for no nights"
    # a night that does not exist locally is not this gate's question
    assert _run(st.confirm_nights(str(tmp_path), ["2026-01-01"], _target())) == set() and len(calls) == 3


# ── (1) the poller: transfer target + keep_nights — held, pruned, unreachable ─────────────────────
def _nights(tmp_path, names, marked=()):
    """Settled nights: every file and dir backdated a week, or `nightarchive.copy_blocked_nights` would
    protect them as still being written and the gate under test would never see a candidate."""
    cap = tmp_path / "captures"
    old = 1_700_000_000
    for n in names:
        os.makedirs(str(cap / n), exist_ok=True)
        with open(str(cap / n / "a.txt"), "w") as fh:
            fh.write("x")
        if n in marked:
            open(str(cap / n / ".archived"), "w").close()
        for f in os.listdir(str(cap / n)):
            os.utime(str(cap / n / f), (old, old))
        os.utime(str(cap / n), (old, old))
    return cap


def _cfg(keep=1):
    return {
        "storage": {"keep_nights": keep, "min_free_gb": 0, "poll_sec": 1},
        "archive": {"enabled": True, "target": RSYNC},
    }


def test_a_transfer_target_GATES_retention_on_the_remote_not_on_age(tmp_path, monkeypatch, caplog):
    """Before: `archive_enabled = enabled and dest` ⇒ False for a target ⇒ no gate ⇒ both old nights
    pruned by age. Now: the unmarked night is held without asking; the marked one is asked of the
    remote and held when the remote does not hold it."""
    cap = _nights(tmp_path, ("2026-07-01", "2026-07-02", "2026-07-03"), marked=("2026-07-02",))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))
    asked = []

    async def fake_confirm(captures, nights, target, timeout=300.0):
        asked.append(list(nights))
        return set(nights)  # remote holds none of them

    monkeypatch.setattr(capture.storage_targets, "confirm_nights", fake_confirm)
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.storage_poller(_cfg(), str(tmp_path)))
    assert asked == [["2026-07-02"]], "only the MARKED prune candidate costs an ssh session"
    st_ = capture.STATUS["storage"]
    assert st_["pruned"] == [] and st_["retention_held"] == ["2026-07-01", "2026-07-02"]
    assert "rsync://truenas_admin@192.168.0.142:/mnt/Storage10TB/vigil-archive/captures" in st_["retention_held_reason"]
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-01", "2026-07-02", "2026-07-03"]
    assert any("retention is HELD" in r.getMessage() for r in caplog.records)


def test_a_transfer_target_RELEASES_a_night_the_remote_confirms(tmp_path, monkeypatch):
    cap = _nights(tmp_path, ("2026-07-01", "2026-07-02", "2026-07-03"), marked=("2026-07-01", "2026-07-02"))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))

    async def fake_confirm(captures, nights, target, timeout=300.0):
        return {"2026-07-02"}  # 07-01 held on the NAS, 07-02 not

    monkeypatch.setattr(capture.storage_targets, "confirm_nights", fake_confirm)
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(_cfg(), str(tmp_path)))
    assert capture.STATUS["storage"]["pruned"] == ["2026-07-01"]
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-02", "2026-07-03"]


def test_an_unreachable_nas_protects_EVERY_night_end_to_end(tmp_path, monkeypatch):
    """No fake at the confirm layer — the real `confirm_nights` with only `_run` replaced by a dead
    link. The 2026-07-25 shape: markers present, second copy unreachable ⇒ nothing is deleted."""
    cap = _nights(tmp_path, ("2026-07-01", "2026-07-02", "2026-07-03"), marked=("2026-07-01", "2026-07-02"))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))

    async def dead(argv, timeout):
        return 255, "ssh: connect to host 192.168.0.142 port 22: No route to host"

    monkeypatch.setattr(st, "_run", dead)
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(_cfg(), str(tmp_path)))
    assert capture.STATUS["storage"]["pruned"] == []
    assert capture.STATUS["storage"]["retention_held"] == ["2026-07-01", "2026-07-02"]
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-01", "2026-07-02", "2026-07-03"]


def test_a_transfer_target_with_retention_OFF_asks_nothing(tmp_path, monkeypatch):
    _nights(tmp_path, ("2026-07-01",), marked=("2026-07-01",))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))

    async def boom(*a, **k):
        raise AssertionError("no ssh while keep_nights is 0")

    monkeypatch.setattr(capture.storage_targets, "confirm_nights", boom)
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(_cfg(keep=0), str(tmp_path)))
    assert capture.STATUS["storage"]["pruned"] == []
    # and the uncovered-subtree reporter now runs for a transfer target too
    assert capture.STATUS["storage"]["uncovered"] == []


def test_a_non_rsync_target_is_not_an_archive_for_the_gate(tmp_path, monkeypatch):
    """`webdav`/`ftp` transfers are not implemented on the box; a config naming one must not read as
    "archived" — with no gate possible, retention behaves as if no archive were configured."""
    _nights(tmp_path, ("2026-07-01", "2026-07-02"), marked=("2026-07-01",))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))
    _stop_after(monkeypatch, 1)
    cfg = {
        "storage": {"keep_nights": 0, "min_free_gb": 0, "poll_sec": 1},
        "archive": {"enabled": True, "target": {"protocol": "webdav", "host": "nas.local", "share": "/dav"}},
    }
    _run(capture.storage_poller(cfg, str(tmp_path)))
    assert capture.STATUS["storage"]["uncovered"] == [], "reporter off: archive_enabled is False for it"


# ── (3) the transfer form pushes the subtrees the mount form mirrors ─────────────────────────────
def test_archive_transfer_pushes_include_subtrees_after_the_nights_and_never_incoming(tmp_path, monkeypatch):
    cap = tmp_path / "captures"
    for d in ("2026-07-01", "stored", "cpap", "incoming"):
        os.makedirs(str(cap / d))
        with open(str(cap / d / "f"), "w") as fh:
            fh.write("x")
    pushed = []

    async def fake_push(src, target, timeout=1800.0):
        pushed.append(os.path.basename(src))
        return {"ok": True, "verified": True, "detail": "copied; same size and mtime"}

    monkeypatch.setattr(capture.storage_targets, "push_night", fake_push)
    monkeypatch.setattr(capture.nightarchive, "copy_blocked_nights", lambda captures, settle: set())
    _run(
        capture._archive_transfer(
            str(cap), _target(), 0.0, {"mode": "after_settle"}, ["stored", "cpap", "incoming", "absent"]
        )
    )
    assert pushed == ["2026-07-01", "stored", "cpap"], (
        "nights first, then the named subtrees; incoming refused, absent skipped"
    )
    assert os.path.exists(str(cap / "2026-07-01" / ".archived"))
    assert capture.STATUS["archive"]["subtrees"]["stored"]["verified"] is True
    assert not os.path.exists(str(cap / "stored" / ".archived")), "no marker on a growing tree"


def test_archive_transfer_stops_when_the_LINK_fails_at_a_subtree(tmp_path, monkeypatch, caplog):
    cap = tmp_path / "captures"
    for d in ("stored", "cpap"):
        os.makedirs(str(cap / d))
    pushed = []

    async def fake_push(src, target, timeout=1800.0):
        pushed.append(os.path.basename(src))
        return {"ok": False, "verified": False, "detail": "rsync exit 255", "link_failure": True}

    monkeypatch.setattr(capture.storage_targets, "push_night", fake_push)
    monkeypatch.setattr(capture.nightarchive, "copy_blocked_nights", lambda captures, settle: set())
    with caplog.at_level("WARNING"):
        _run(capture._archive_transfer(str(cap), _target(), 0.0, {"mode": "after_settle"}, ["stored", "cpap"]))
    assert pushed == ["stored"], "a failing link fails for every tree; stop rather than hammer"
    assert any("subtree stored NOT pushed" in r.getMessage() for r in caplog.records)


def test_archive_poller_hands_the_subtrees_to_the_transfer(tmp_path, monkeypatch):
    got = {}

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        got["subtrees"] = list(subtrees)
        capture._STOP.set()

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    cfg = {
        "archive": {"enabled": True, "target": dict(RSYNC), "include_subtrees": ["stored"]}
    }  # config-authored: no `kind`
    _run(capture.archive_poller(cfg, str(tmp_path)))
    assert got["subtrees"] == ["stored"]


def test_archive_poller_cleans_the_subtree_names_and_says_which_it_refuses(tmp_path, monkeypatch, caplog):
    """`incoming/` went past a comparison with `incoming`, and rsync then copied the partial downloads."""
    got = {}

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        got["subtrees"] = list(subtrees)
        capture._STOP.set()

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)
    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    names = ["stored/", "incoming/", "./incoming", "cpap"]
    cfg = {"archive": {"enabled": True, "target": dict(RSYNC), "include_subtrees": names}}
    with caplog.at_level("WARNING"):
        _run(capture.archive_poller(cfg, str(tmp_path)))
    assert got["subtrees"] == ["stored", "cpap"]
    said = [r.getMessage() for r in caplog.records if "include_subtrees" in r.getMessage()]
    assert len(said) == 1
    assert "'incoming/', './incoming' NOT copied" in said[0]


@pytest.mark.parametrize("arch", [{}, {"include_subtrees": ["stored"]}, {"include_subtrees": None}])
def test_archive_poller_says_nothing_about_good_subtree_names(tmp_path, monkeypatch, caplog, arch):
    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        capture._STOP.set()

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)
    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    with caplog.at_level("WARNING"):
        _run(capture.archive_poller({"archive": {"enabled": True, "target": dict(RSYNC), **arch}}, str(tmp_path)))
    assert not [r for r in caplog.records if "include_subtrees" in r.getMessage()]


# ── the poller ARMS from a config-authored target, and says so ──────────────────────────────────
def _poller_once(monkeypatch, cfg, caplog, tmp_path):
    """Run archive_poller until its first transfer call (or its immediate return), capturing the
    target it hands to `_archive_transfer` and what it logged."""
    got = {}

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        got["target"] = target
        capture._STOP.set()

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    with caplog.at_level(logging.INFO, logger=capture.log.name):
        _run(capture.archive_poller(cfg, str(tmp_path)))
    return got, [r.getMessage() for r in caplog.records if r.getMessage().startswith("archive:")]


def test_a_CONFIG_authored_rsync_target_arms_the_poller_and_is_handed_over_validated(tmp_path, monkeypatch, caplog):
    """The defect: `kind` is derived by validate(), never written by a person, so a config.yaml target
    has none and the raw `target.get("kind") == "transfer"` read False — the poller returned, silently,
    with `enabled: true` and a target the test endpoint had just called reachable."""
    got, lines = _poller_once(monkeypatch, {"archive": {"enabled": True, "target": dict(RSYNC)}}, caplog, tmp_path)
    assert got["target"]["kind"] == "transfer" and got["target"]["port"] == 22 and got["target"]["verify"] is True
    assert any(ln.startswith("archive: ARMED — rsync://truenas_admin@192.168.0.142:") for ln in lines), lines


def test_a_REFUSED_target_logs_the_reason_and_the_poller_stays_off(tmp_path, monkeypatch, caplog):
    bad = {"archive": {"enabled": True, "target": {**RSYNC, "password": "hunter2"}}}
    got, lines = _poller_once(monkeypatch, bad, caplog, tmp_path)
    assert "target" not in got, "a refused target must not be pushed to"
    assert any("archive: target REFUSED" in ln for ln in lines) and any("archive: OFF" in ln for ln in lines), lines
    got, lines = _poller_once(monkeypatch, {"archive": {"enabled": True, "target": "nas"}}, caplog, tmp_path)
    assert "target" not in got and any("must be a mapping" in ln for ln in lines), lines


def test_archive_disabled_is_SAID_not_silent(tmp_path, monkeypatch, caplog):
    got, lines = _poller_once(monkeypatch, {"archive": {"enabled": False, "target": dict(RSYNC)}}, caplog, tmp_path)
    assert "target" not in got and lines == ["archive: OFF — archive.enabled is false"]


def test_archive_enabled_with_nowhere_to_go_is_SAID_not_silent(tmp_path, monkeypatch, caplog):
    got, lines = _poller_once(monkeypatch, {"archive": {"enabled": True}}, caplog, tmp_path)
    assert "target" not in got and lines == ["archive: OFF — no dest and no transfer target configured"]


# ── the stalled-protection alarm (row 2026-10-29-one-live-writer-holds-a-settled-night-active) ────
def _stalled_night(cap, name, now, data_age_h):
    """A night whose device data went quiet `data_age_h` ago while one sidecar still moves."""
    d = os.path.join(cap, name)
    os.makedirs(d, exist_ok=True)
    dev = os.path.join(d, "Polar_H10_1_20260701010101_ECG.txt")
    side = os.path.join(d, "OXYLIFE.csv")
    for p in (dev, side):
        open(p, "w").close()
    os.utime(dev, (now - data_age_h * 3600, now - data_age_h * 3600))
    os.utime(side, (now - 1, now - 1))
    return d


def test_the_poller_alerts_once_per_night_held_open_by_a_lone_writer(tmp_path, monkeypatch, caplog):
    """The bound owes an alarm. The deployed stall was silent for 6.5 h because `archive.ok` describes
    the last ATTEMPT, which had passed — so no surface said a night had stopped being offered."""
    cap = os.path.join(str(tmp_path), "captures")
    _stalled_night(cap, "2026-10-28", time.time(), 14)
    sent = []

    class _N:
        async def send(self, subject, body):
            sent.append((subject, body))
            return True

    monkeypatch.setattr(capture, "_NOTIFIER", _N())
    ticks = {"n": 0}

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        ticks["n"] += 1
        if ticks["n"] >= 2:
            capture._STOP.set()  # two ticks, so the latch is what the second one proves

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    with caplog.at_level(logging.WARNING, logger=capture.log.name):
        _run(capture.archive_poller({"archive": {"enabled": True, "target": dict(RSYNC)}}, str(tmp_path)))
    assert ticks["n"] == 2
    assert len(sent) == 1, f"one alert per night, not one per tick: {sent}"
    assert sent[0][0] == "Tepna: a finished night is held open"
    assert "2026-10-28" in sent[0][1] and "14.0 h" in sent[0][1]
    assert "s ago: OXYLIFE.csv." in sent[0][1], "the alert names the writer"
    assert capture.STATUS["archive"]["stalled_protection"][0]["night"] == "2026-10-28"
    assert capture.STATUS["archive"]["stalled_protection"][0]["writers"] == ["OXYLIFE.csv"]
    assert any(
        "held active by a lone writer" in r.getMessage() and "(OXYLIFE.csv)" in r.getMessage() for r in caplog.records
    )


def test_the_poller_reports_a_stall_with_no_notifier_configured(tmp_path, monkeypatch, caplog):
    cap = os.path.join(str(tmp_path), "captures")
    _stalled_night(cap, "2026-10-27", time.time(), 9)
    monkeypatch.setattr(capture, "_NOTIFIER", None)

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        capture._STOP.set()

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    with caplog.at_level(logging.WARNING, logger=capture.log.name):
        _run(capture.archive_poller({"archive": {"enabled": True, "target": dict(RSYNC)}}, str(tmp_path)))
    assert capture.STATUS["archive"]["stalled_protection"][0]["night"] == "2026-10-27"
    assert any("held active by a lone writer" in r.getMessage() for r in caplog.records)


# ── Shrike report 846: the volume, the window and a failed delete ────────────────────────────────────


def _local_cfg(keep):
    return {"storage": {"keep_nights": keep, "min_free_gb": 0, "poll_sec": 1}, "archive": {"enabled": False}}


def test_the_storage_poller_reads_the_captures_volume_and_names_a_failed_delete(tmp_path, monkeypatch, caplog):
    """S2: retention deletes under `captures`, so the free figure answers for that volume, both before
    and after the prune. F1: a delete that fails is not "nothing to prune" — `prune_failed` names it."""
    cap = _nights(tmp_path, ("2026-07-01", "2026-07-02", "2026-07-03"))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))
    real, asked = capture.diskguard.disk_report, []

    def spy(path, min_free_gb=0.0):
        asked.append(path)
        return real(path, min_free_gb)

    monkeypatch.setattr(capture.diskguard, "disk_report", spy)
    os.chmod(str(cap), 0o555)  # the night dirs cannot leave a read-only parent
    caplog.set_level(logging.WARNING, logger=capture.log.name)
    try:
        _stop_after(monkeypatch, 1)
        _run(capture.storage_poller(_local_cfg(1), str(tmp_path)))
    finally:
        os.chmod(str(cap), 0o755)
    s = capture.STATUS["storage"]
    assert asked and set(asked) == {str(cap)}, asked
    assert s["pruned"] == [] and sorted(s["prune_failed"]) == ["2026-07-01", "2026-07-02"]
    assert all(s["prune_failed"].values())
    said = [r.getMessage() for r in caplog.records if "could not be deleted" in r.getMessage()]
    assert len(said) == 1 and said[0].startswith("storage: 2 night(s) past the 1-night retention"), said
    assert "2026-07-01 (" in said[0] and "), 2026-07-02 (" in said[0], said
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-01", "2026-07-02", "2026-07-03"]


def test_every_delete_that_went_leaves_prune_failed_empty(tmp_path, monkeypatch):
    cap = _nights(tmp_path, ("2026-07-01", "2026-07-02", "2026-07-03"))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(_local_cfg(1), str(tmp_path)))
    assert capture.STATUS["storage"]["pruned"] == ["2026-07-01", "2026-07-02"]
    assert capture.STATUS["storage"]["prune_failed"] == {}
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-03"]


def test_a_future_dated_dir_takes_no_retention_slot_from_a_real_night(tmp_path, monkeypatch):
    """S1: a dir dated after tonight (a clock fault, a restored tree) is no night this policy kept. It
    must not push 07-02 out of a two-night window, and the poller must never delete it."""
    cap = _nights(tmp_path, ("2026-07-01", "2026-07-02", "2026-07-03", "2027-01-01"))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(_local_cfg(2), str(tmp_path)))
    assert capture.STATUS["storage"]["pruned"] == ["2026-07-01"]
    assert capture.diskguard.list_nights(str(cap)) == ["2026-07-02", "2026-07-03", "2027-01-01"]


def test_a_future_dated_dir_takes_no_slot_in_the_held_count_either(tmp_path, monkeypatch):
    """The held count and the remote ask read the same window as the delete."""
    # marked as mirrored, so only the window (never the unmarked set) keeps 07-02 and 2027-01-01 out
    names = ("2026-07-01", "2026-07-02", "2026-07-03", "2027-01-01")
    cap = _nights(tmp_path, names, marked=("2026-07-01", "2026-07-02", "2027-01-01"))
    monkeypatch.setattr(capture, "_now", lambda: _dt.datetime(2026, 7, 4, 22, 0, 0))
    asked = []

    async def fake_confirm(captures, nights, target, timeout=300.0):
        asked.append(list(nights))
        return set(nights)  # the NAS confirms nothing

    monkeypatch.setattr(capture.storage_targets, "confirm_nights", fake_confirm)
    _stop_after(monkeypatch, 1)
    _run(capture.storage_poller(_cfg(2), str(tmp_path)))
    assert asked == [["2026-07-01"]]
    assert capture.STATUS["storage"]["retention_held"] == ["2026-07-01"]
    assert capture.diskguard.list_nights(str(cap))[0] == "2026-07-01"


# ── (4) the seals go to the mirror, and the card that opens them does not ────────────────────────
OUTBOX_FILES = {
    "vigil-2026-07-01.tepna": True,
    "vigil-2026-07-01.tepna.verdict.json": True,
    "vigil-2026-07-01.tepna.anchor.json": True,
    "vigil-card-k1.html": False,
    "vigil-card-k1.html.part": False,
    "vigil-2026-07-02.tepna.part": False,
    "vigil-2026-07-01.tepna.rev.part": False,
    "notes.json": False,
}


@pytest.mark.skipif(shutil.which("rsync") is None, reason="rsync is not installed here")
def test_a_real_rsync_carries_the_seals_and_never_the_card_or_half_a_seal(tmp_path):
    """The card in the outbox holds the key that opens every seal beside it. The argv is the shipped one;
    only the ssh transport and the remote prefix are swapped for a local directory."""
    outbox = tmp_path / "outbox"
    os.makedirs(str(outbox))
    for name in OUTBOX_FILES:
        with open(str(outbox / name), "w") as fh:
            fh.write(name)
    argv = st.rsync_argv(str(outbox), _target(), only=st.SEAL_FILES)
    e = argv.index("-e")
    local = argv[:e] + argv[e + 2 : -1] + [str(tmp_path / "remote") + "/"]
    subprocess.run(local, check=True, capture_output=True)
    assert sorted(os.listdir(str(tmp_path / "remote"))) == sorted(n for n, goes in OUTBOX_FILES.items() if goes)


def test_the_allow_list_reaches_the_copy_and_the_check_and_a_night_push_has_none(monkeypatch):
    """The check must list what the copy sends. With the list on the copy alone, the dry run names the card
    as still to send, so the push never verifies."""
    ran = []

    async def fake_run(argv, timeout):
        ran.append(argv)
        return 0, ""

    monkeypatch.setattr(st, "_run", fake_run)
    res = _run(st.push_night("/r/outbox", _target(), only=("*.tepna",)))
    assert res["verified"] is True and len(ran) == 2 and "--dry-run" in ran[1]
    for argv in ran:
        i = argv.index("--include=*.tepna")
        assert argv[i + 1] == "--exclude=*", "rsync takes the first match, so the catch-all comes last"
        assert i < argv.index("--")
    ran.clear()
    _run(st.push_night("/r/2026-07-01", _target()))
    assert not any(a.startswith("--include") or a == "--exclude=*" for argv in ran for a in argv)


def _transfer_the_outbox(tmp_path, monkeypatch, outbox, result):
    """One transfer with a settled night and `outbox`, returning the (name, only) pairs that were pushed."""
    os.makedirs(str(tmp_path / "captures" / "stored"), exist_ok=True)
    pushed = []

    async def fake_push(src, target, timeout=1800.0, *, only=()):
        name = os.path.basename(src)
        pushed.append((name, only))
        return {"ok": True, "verified": True, "detail": "same"} if name == "stored" else result

    monkeypatch.setattr(capture.storage_targets, "push_night", fake_push)
    monkeypatch.setattr(capture.nightarchive, "copy_blocked_nights", lambda captures, settle: set())
    monkeypatch.setitem(capture.STATUS, "archive", {})
    _run(
        capture._archive_transfer(
            str(tmp_path / "captures"), _target(), 0.0, {"mode": "after_settle"}, ["stored"], outbox
        )
    )
    return pushed


def test_the_transfer_pushes_the_seals_last_with_the_allow_list(tmp_path, monkeypatch, caplog):
    os.makedirs(str(tmp_path / "outbox"))
    ok = {"ok": True, "verified": True, "detail": "copied"}
    with caplog.at_level(logging.WARNING):
        pushed = _transfer_the_outbox(tmp_path, monkeypatch, str(tmp_path / "outbox"), ok)
    assert pushed == [("stored", ()), ("outbox", st.SEAL_FILES)]
    assert capture.STATUS["archive"]["seals"] == ok
    assert "seals" not in caplog.text


def test_a_seal_push_that_fails_says_so(tmp_path, monkeypatch, caplog):
    os.makedirs(str(tmp_path / "outbox"))
    bad = {"ok": False, "verified": False, "detail": "rsync exit 255"}
    with caplog.at_level(logging.WARNING):
        _transfer_the_outbox(tmp_path, monkeypatch, str(tmp_path / "outbox"), bad)
    assert capture.STATUS["archive"]["seals"] == bad
    assert "the seals were NOT pushed" in caplog.text and "rsync exit 255" in caplog.text


def test_no_outbox_pushes_nothing_and_reports_nothing(tmp_path, monkeypatch):
    for outbox in (None, str(tmp_path / "never-made")):
        assert _transfer_the_outbox(tmp_path, monkeypatch, outbox, {}) == [("stored", ())]
        assert "seals" not in capture.STATUS["archive"]


@pytest.mark.parametrize(
    "seal, archive, want",
    [
        ({"enabled": True}, {}, "outbox"),
        ({"enabled": True, "outbox": "/elsewhere"}, {}, "/elsewhere"),
        ({"enabled": True}, {"include_seals": False}, None),
        ({"enabled": False}, {}, None),
        (None, {}, None),
    ],
)
def test_the_poller_hands_over_the_outbox_only_where_the_box_seals(tmp_path, monkeypatch, seal, archive, want):
    got = {}

    async def fake_transfer(captures, target, settle, schedule, subtrees=(), outbox=None):
        got["outbox"] = outbox
        capture._STOP.set()

    async def no_sleep(_s):
        pass

    monkeypatch.setattr(capture, "_archive_transfer", fake_transfer)
    monkeypatch.setattr(capture.asyncio, "sleep", no_sleep)
    cfg = {"archive": {"enabled": True, "target": dict(RSYNC), **archive}, "seal": seal}
    _run(capture.archive_poller(cfg, str(tmp_path)))
    assert got["outbox"] == (str(tmp_path / "outbox") if want == "outbox" else want)
