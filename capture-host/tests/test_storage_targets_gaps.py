"""storage_targets.py gap-fill — validation refusals and the transfer/probe paths.

This module decides whether a night is safely off-box, and `VIGIL-HARDENING-II §1.3` is the rule it
exists to enforce: "we ran a copy" is NOT "a second copy exists", and only the latter may release a
night to the retention gate. So the tests that matter most here are the ones asserting `verified` is
False whenever the second copy is unproven.
"""

import asyncio
import os
import sys
import threading
from pathlib import Path

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import storage_targets as stg  # noqa: E402

# The tracked tree stores no absolute path under a home directory (owner ruling 2026-10-28), so
# the two home-shaped fixtures below are COMPUTED. `Path.home()` raises rather than returning a
# relative path, so a stripped environment fails loudly instead of testing a different rule.
ID_NAS = str(Path.home() / ".ssh" / "id_nas")

RSYNC = {"protocol": "rsync", "host": "nas", "user": "tepna", "share": "/vol/tepna", "port": 22}


def _run(coro):
    return asyncio.run(coro)


def _fake_run(monkeypatch, results):
    """Queue (rc, out) tuples for successive _run calls."""
    it = iter(results)
    calls = []

    async def fake(argv, timeout):
        calls.append(argv)
        return next(it)

    monkeypatch.setattr(stg, "_run", fake)
    return calls


def _fake_run_with_budgets(monkeypatch, results):
    """`_fake_run`, and it keeps the TIMEOUT of each call beside the argv.

    The timeouts are the only evidence that `push_night` caps its verify pass and that `test_target`
    hands ssh the caller's budget. A fake that drops them leaves both numbers unobservable, which the
    diff-scoped mutation gate reported as survivors on 2026-11-29: the two signature defaults and the
    ssh budget could each take any value with the suite still green."""
    it = iter(results)
    calls = []

    async def fake(argv, timeout):
        calls.append({"argv": argv, "timeout": timeout})
        return next(it)

    monkeypatch.setattr(stg, "_run", fake)
    return calls


# ── validate: every refusal ─────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "t,frag",
    [
        ("not-a-dict", "must be an object"),
        ({"protocol": "carrier-pigeon"}, "unknown protocol"),
        ({"protocol": "rsync", "host": "nas", "share": "/v", "port": "abc"}, "port must be"),
        ({"protocol": "rsync", "host": "nas", "share": "/v", "port": 70000}, "port must be"),
        ({"protocol": "rsync", "host": "nas", "share": "/v", "user": "bad user!"}, "invalid user"),
        ({"protocol": "nfs", "host": "nas", "share": "/v"}, "required"),
    ],
)
def test_validate_refuses_bad_targets(t, frag):
    """Every rejection is phrased for the operator — the message goes straight to the monitor."""
    with pytest.raises(stg.StorageError) as e:
        stg.validate(t)
    assert frag in str(e.value)


def test_validate_requires_a_share_name():
    """An empty share reaches `What=` in a generated systemd unit, so it is refused at the door."""
    # smb routes `share` through _share_name (nfs treats it as a path), so this is the protocol that
    # exercises the empty-share refusal.
    with pytest.raises(stg.StorageError, match="required"):
        stg.validate({"protocol": "smb", "host": "nas", "share": "   ", "mountpoint": "/mnt/x"})


def test_validate_keeps_explicit_mount_options():
    t = stg.validate(
        {"protocol": "nfs", "host": "nas", "share": "/vol/x", "mountpoint": "/mnt/x", "options": "ro,soft"}
    )
    assert t["options"] == "ro,soft"


# ── validate_schedule ───────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "s",
    [
        {"mode": "daily", "at": "03:00", "window_min": "abc"},
        {"mode": "daily", "at": "03:00", "window_min": 4},
        {"mode": "daily", "at": "03:00", "window_min": 5000},
    ],
)
def test_validate_schedule_bounds_the_window(s):
    with pytest.raises(stg.StorageError, match="window_min"):
        stg.validate_schedule(s)


# ── _under_allowed_root ─────────────────────────────────────────────────────────────────────────────
def test_under_allowed_root_is_false_when_the_path_cannot_be_resolved(monkeypatch):
    """A path that cannot be realpath'd is not provably inside an allowed root, so it is refused.
    Failing closed is the only safe direction for a check that gates where nights get written."""

    def boom(_p):
        raise OSError("ELOOP")

    monkeypatch.setattr(stg.os.path, "realpath", boom)
    assert stg._under_allowed_root("/mnt/x") is False


def test_under_allowed_root_skips_a_root_it_cannot_compare(monkeypatch):
    """commonpath raises ValueError on a relative-vs-absolute mix. That is simply "no match" for that
    root — the loop continues to the next one rather than propagating, but still fails closed."""
    real = stg.os.path.realpath

    def rel_roots(p):
        return "relative/root" if p in stg.MOUNT_ROOTS else real(p)

    monkeypatch.setattr(stg.os.path, "realpath", rel_roots)
    assert stg._under_allowed_root("/mnt/x") is False


# ── mount_unit ──────────────────────────────────────────────────────────────────────────────────────
def test_mount_unit_refuses_a_local_path():
    with pytest.raises(stg.StorageError, match="needs no mount unit"):
        stg.mount_unit(stg.validate({"protocol": "local", "mountpoint": "/srv/tepna-archive"}))


def test_mount_unit_adds_guest_for_an_anonymous_smb_share():
    u = stg.mount_unit(stg.validate({"protocol": "smb", "host": "nas", "share": "media", "mountpoint": "/mnt/media"}))
    # No credentials file configured, so the generated unit must mount anonymously rather than
    # silently prompting — an unattended box has nobody to answer.
    assert "guest" in u["unit"]


# ── rsync_argv ──────────────────────────────────────────────────────────────────────────────────────
def test_rsync_argv_dry_run_itemizes():
    argv = stg.rsync_argv("/srv/tepna/captures/2026-07-25", stg.validate(RSYNC), dry_run=True)
    assert "--dry-run" in argv and "--itemize-changes" in argv


# ── _run ────────────────────────────────────────────────────────────────────────────────────────────
def test_run_reports_a_missing_binary_rather_than_raising():
    rc, out = _run(stg._run(["definitely-not-a-real-binary-xyz"], 5))
    assert rc == 127 and "not installed" in out


def test_run_times_out_cleanly():
    rc, out = _run(stg._run(["sleep", "10"], 0.2))
    assert rc == 124 and "timed out" in out


def test_run_reports_a_non_enoent_os_error(tmp_path):
    """A path that exists but cannot be executed raises PermissionError (an OSError that is NOT
    FileNotFoundError), and must come back as a verdict rather than an exception."""
    p = tmp_path / "notexec"
    p.write_text("#!/bin/sh\ntrue\n")
    p.chmod(0o644)
    rc, out = _run(stg._run([str(p)], 5))
    assert rc == 126 and out.startswith(f"{p}: cannot start — PermissionError(")


def test_run_returns_output_on_success():
    rc, out = _run(stg._run(["echo", "hello"], 5))
    assert rc == 0 and "hello" in out


# ── push_night — the verified/unverified distinction ────────────────────────────────────────────────
def test_push_night_refuses_a_protocol_it_cannot_transfer():
    r = _run(stg.push_night("/srv/x", {"protocol": "nfs"}))
    assert r["ok"] is False and r["verified"] is False and "not implemented" in r["detail"]


def test_push_night_reports_failure_with_the_rsync_output(monkeypatch):
    _fake_run(monkeypatch, [(23, "rsync: permission denied")])
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert r["ok"] is False and r["verified"] is False and "permission denied" in r["detail"]


def test_push_night_copied_but_unverified_when_verification_is_disabled(monkeypatch):
    """`ok` without `verified` must never release a night: we ran a copy, we did not prove one exists."""
    _fake_run(monkeypatch, [(0, "sent 1 byte")])
    t = dict(stg.validate(RSYNC))
    t["verify"] = False
    r = _run(stg.push_night("/srv/x", t))
    assert r["ok"] is True and r["verified"] is False


def test_push_night_verified_only_when_the_recheck_finds_nothing_left(monkeypatch):
    _fake_run(monkeypatch, [(0, "sent 10 bytes"), (0, "sending incremental file list\nsent 12 bytes\ntotal size is 0")])
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert r["ok"] is True and r["verified"] is True and "same size and mtime" in r["detail"]


def test_push_night_not_verified_when_the_recheck_still_lists_items(monkeypatch):
    """The whole point of the second pass: rsync exiting 0 is not proof the remote matches."""
    _fake_run(
        monkeypatch,
        [(0, "sent 10 bytes"), (0, "sending incremental file list\n>f+++++++++ 20260725_BRP.edf\nsent 12 bytes")],
    )
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert r["ok"] is True and r["verified"] is False and "not confirmed" in r["detail"]


def test_push_night_names_the_first_three_items_that_the_recheck_lists(monkeypatch):
    """The log held a count and no item, so 711 lines of it could not say which file was behind."""
    items = [f"<f+++++++++ {n}.txt" for n in "abcd"]
    _fake_run(monkeypatch, [(0, "sent 10 bytes"), (0, "\n".join(items))])
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert r["detail"].endswith("still lists 4 item(s) — not confirmed: " + "; ".join(items[:3]))


# ── test_target ─────────────────────────────────────────────────────────────────────────────────────
def test_test_target_for_a_mount_defers_to_dest_status(monkeypatch):
    monkeypatch.setattr(
        stg,
        "dest_status",
        lambda t: {"ready": True, "path": "/mnt/x", "checked": stg.CHECK_ISMOUNT, "reason": None},
    )
    t = stg.validate({"protocol": "nfs", "host": "nas", "share": "/v", "mountpoint": "/mnt/x"})
    r = _run(stg.test_target(t))
    assert r["ok"] is True and "no write was attempted" in r["detail"]


def test_test_target_refuses_an_unimplemented_transfer_protocol():
    r = _run(stg.test_target({"kind": "transfer", "protocol": "sftp", "host": "h", "share": "/s"}))
    assert r["ok"] is False and "not implemented" in r["detail"]


def test_test_target_reports_a_missing_rsync(monkeypatch):
    _fake_run(monkeypatch, [(127, "rsync: not installed on this box")])
    r = _run(stg.test_target(stg.validate(RSYNC)))
    assert r["ok"] is False and "apt install rsync" in r["detail"]


def test_test_target_ok_when_the_remote_share_is_a_directory(monkeypatch):
    calls = _fake_run(monkeypatch, [(0, "rsync 3.2.7"), (0, "")])
    r = _run(stg.test_target(stg.validate(RSYNC)))
    assert r["ok"] is True and "is a directory there" in r["detail"]
    assert any("BatchMode=yes" in " ".join(a) for a in calls)  # never prompt on an unattended box


def test_test_target_distinguishes_connected_but_wrong_path(monkeypatch):
    """ssh exit 1 means we got there and `test -d` said no — a different operator problem from
    "cannot connect", and worth its own message."""
    _fake_run(monkeypatch, [(0, "rsync 3.2.7"), (1, "")])
    r = _run(stg.test_target(stg.validate(RSYNC)))
    assert r["ok"] is False and "not a directory" in r["detail"]


def test_test_target_surfaces_the_ssh_error_otherwise(monkeypatch):
    _fake_run(monkeypatch, [(0, "rsync 3.2.7"), (255, "Permission denied (publickey).")])
    r = _run(stg.test_target(stg.validate(RSYNC)))
    assert r["ok"] is False and "publickey" in r["detail"]


def test_test_target_passes_an_identity_file_when_configured(monkeypatch):
    calls = _fake_run(monkeypatch, [(0, "rsync 3.2.7"), (0, "")])
    t = dict(stg.validate(RSYNC))
    t["identity"] = ID_NAS
    _run(stg.test_target(t))
    assert any("-i" in a and ID_NAS in a for a in calls)


# ── the two strings that claimed more than the check measured (2026-11-29) ──────────────────────────
def test_push_night_states_the_criterion_the_argv_asks_for_and_never_claims_bytes(monkeypatch):
    """Row `2026-11-28-rsync-push-claims-byte-for-byte-over-size-and-mtime`.

    `rsync_argv` asks for `--checksum` nowhere, so neither the copy nor the `--dry-run` recheck reads a
    byte of either tree: both compare size and mtime, and a file that arrived corrupted with both intact
    clears them. The detail string said "copied and verified byte-for-byte" until 2026-11-29, which is a
    claim about bytes nothing in this path ever read. The verdict itself does not change — `verified` is
    still True, and the `.archived` marker still rides on it — only what the operator is told it means.
    Pinned WHOLE, so a one-word edit to the sentence has to come here and say why."""
    _fake_run(monkeypatch, [(0, "sent 10 bytes"), (0, "sending incremental file list\nsent 12 bytes\ntotal size is 0")])
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert r["verified"] is True
    assert r["detail"] == "copied; the remote holds every file at the same size and mtime (no bytes compared)"
    assert "byte-for-byte" not in r["detail"], "the claim this row exists to remove"
    assert "--checksum" not in stg.rsync_argv("/srv/x", stg.validate(RSYNC), dry_run=True), (
        "if the verify pass ever does read bytes, the sentence above is the thing that must change with it"
    )


def test_test_target_for_a_MOUNT_names_the_two_checks_and_never_says_writable(monkeypatch, tmp_path):
    """Row `2026-11-28-test-target-claims-writable-without-a-write-probe`.

    `dest_status` stats the path and does nothing else — no `os.access`, no `W_OK`, no probe write — so a
    read-only remount, a full filesystem and a directory owned by another user all answered "mounted and
    writable" to the operator who pressed the probe button. The arm now names the two checks that DID
    run, and says that no write was attempted."""
    mp = tmp_path / "archive"
    mp.mkdir()
    monkeypatch.setattr(stg, "MOUNT_ROOTS", tuple(stg.MOUNT_ROOTS) + (str(tmp_path),))
    monkeypatch.setattr(stg.os.path, "ismount", lambda p: p == str(mp))
    t = stg.validate({"protocol": "nfs", "host": "nas", "share": "/v", "mountpoint": str(mp)})
    r = _run(stg.test_target(t))
    assert r["ok"] is True
    assert r["detail"] == (
        f"{mp} is under an allowed mount root and has a filesystem mounted on it — no write was attempted"
    )
    assert "writable" not in r["detail"], "nothing in this path wrote anything"


def test_test_target_for_a_LOCAL_mount_names_the_directory_check_not_the_mount_check(monkeypatch, tmp_path):
    """`local` is the one mount kind decided by `isdir`, so "mounted" was wrong for it twice over. The
    criterion comes from `dest_status`, which applied it, rather than from a second protocol branch here
    that would be free to drift away from the call that measured."""
    mp = tmp_path / "local-archive"
    mp.mkdir()
    monkeypatch.setattr(stg, "MOUNT_ROOTS", tuple(stg.MOUNT_ROOTS) + (str(tmp_path),))
    r = _run(stg.test_target({"protocol": "local", "kind": "mount", "mountpoint": str(mp)}))
    assert r["ok"] is True
    assert r["detail"] == f"{mp} is under an allowed mount root and exists as a directory — no write was attempted"


def test_test_target_for_a_REFUSED_mount_reports_the_reason_and_not_the_criterion(monkeypatch, tmp_path):
    """`st["reason"] or …` — a target that is not ready owes the operator the fault, never the list of
    checks. The unrooted mountpoint is the one refusal where `checked` is `None`, so this is also the arm
    that would print "and None" if the fallback order were ever inverted."""
    r = _run(stg.test_target({"protocol": "nfs", "kind": "mount", "mountpoint": "/etc"}))
    assert r["ok"] is False
    assert "not under an allowed mount root" in r["detail"]
    assert "no write was attempted" not in r["detail"]


def test_test_target_over_SSH_claims_no_more_than_test_d_measured(monkeypatch):
    """The rsync arm carried the same word as the mount arm, one branch down, and the row that named the
    mount arm did not reach it. `ssh … test -d <share>` proves a directory is there and that ssh could
    ask. It measures nothing about the ssh user's write permission, and a full filesystem answers the
    same. Found while I fixed the arm above, so it ships here rather than as a row."""
    _fake_run(monkeypatch, [(0, "rsync 3.2.7"), (0, "")])
    r = _run(stg.test_target(stg.validate(RSYNC)))
    assert r["ok"] is True
    assert (
        r["detail"]
        == "tepna@nas:/vol/tepna is reachable and is a directory there — no write was attempted — ssh did not name the host key"
    )
    assert "writable" not in r["detail"], "nothing in this path wrote anything"


# ── the budgets and the argv shapes, which no test observed until the gate said so (2026-11-29) ──────
def test_push_night_copies_for_real_first_and_rechecks_with_a_CAPPED_dry_run(monkeypatch):
    """Two passes, and each one's budget is a decision.

    The first pass is the real copy — `rsync_argv` with no `dry_run`, which
    `test_a_real_offload_is_not_a_dry_run` guards from the other side. The second pass MUST be the dry
    run, because that is the whole verification: a second real copy would transfer nothing and report
    nothing pending, so `verified` would mean "we ran rsync twice". Its budget is `min(timeout, 300.0)`,
    so one slow recheck cannot spend the night's whole 1800 s, and a caller under the cap keeps its own
    smaller number."""
    calls = _fake_run_with_budgets(
        monkeypatch, [(0, "sent 10 bytes"), (0, "sending incremental file list\nsent 12 bytes\ntotal size is 0")]
    )
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert r["verified"] is True
    assert "--dry-run" not in calls[0]["argv"], "the first pass is the copy"
    assert "--dry-run" in calls[1]["argv"] and "--itemize-changes" in calls[1]["argv"]
    assert calls[0]["timeout"] == 1800.0, "the default budget for one night"
    assert calls[1]["timeout"] == 300.0, "the recheck is capped"

    under = _fake_run_with_budgets(monkeypatch, [(0, "sent 10 bytes"), (0, "sent 12 bytes\ntotal size is 0")])
    _run(stg.push_night("/srv/x", stg.validate(RSYNC), timeout=60.0))
    assert [c["timeout"] for c in under] == [60.0, 60.0], "`min`, so a caller under the cap keeps its own"


def test_push_night_refusal_names_the_protocol_it_was_handed(monkeypatch):
    """The operator reads this string to learn WHICH protocol the box cannot transfer. `nfs` and `sftp`
    need different next steps, and a refusal that names neither sends them to the logs."""
    r = _run(stg.push_night("/srv/x", {"protocol": "sftp"}))
    assert r["ok"] is False and r["verified"] is False
    assert r["detail"].startswith("sftp transfer is not implemented on the box yet")


def test_push_night_keeps_the_LAST_800_characters_of_a_failed_rsync(monkeypatch):
    """rsync's own tail carries the error; its head carries the file list. The slice is from the END for
    that reason, and the bound is a bound — an unbounded detail goes into `status.json` and the log."""
    _fake_run(monkeypatch, [(23, "HEAD" + "B" * 1000)])
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert len(r["detail"]) == 800
    assert set(r["detail"]) == {"B"}, "the END of the output, so the head is what gets dropped"


def test_push_night_falls_back_to_the_exit_code_when_rsync_said_nothing(monkeypatch):
    """A killed rsync writes no message. The exit code is then the only diagnosis there is."""
    _fake_run(monkeypatch, [(137, "   ")])
    r = _run(stg.push_night("/srv/x", stg.validate(RSYNC)))
    assert r["detail"] == "rsync exit 137"


def test_test_target_hands_ssh_the_callers_budget_and_ADDS_the_identity_to_its_options(monkeypatch):
    """`ssh += ["-i", …]` and not `ssh = ["-i", …]`.

    An identity file is one more option, never the option list: `BatchMode=yes` is what keeps an
    unattended box from hanging on a password prompt, and losing it is silent until the daemon stops at
    03:00 on a prompt nobody can answer. The probe is `test -d`, and it gets the caller's whole budget,
    while the `rsync --version` check before it gets a fixed 5 s, because a local binary either answers
    at once or is absent."""
    calls = _fake_run_with_budgets(monkeypatch, [(0, "rsync 3.2.7"), (0, "")])
    t = dict(stg.validate(RSYNC))
    t["identity"] = ID_NAS
    _run(stg.test_target(t))
    assert calls[0]["argv"] == ["rsync", "--version"] and calls[0]["timeout"] == 5
    probe = calls[1]["argv"]
    assert probe[0] == "ssh"
    assert "BatchMode=yes" in probe and "ConnectTimeout=10" in probe
    assert probe[-5:] == ["--", "tepna@nas", "test", "-d", "/vol/tepna"]
    assert calls[1]["timeout"] == 25.0, "the signature default, which is the operator waiting on a button"


def test_test_target_derives_the_KIND_from_the_protocol_when_the_target_declares_none(monkeypatch, tmp_path):
    """`PROTOCOLS[protocol][0]` is the kind. Index 1 is the human label, so an index that slips reads
    "UNIX (NFS) Share" as a kind, matches no branch, and sends every mount target down the transfer
    path — where an nfs target answers "not implemented" for a share that is mounted and working."""
    mp = tmp_path / "archive"
    mp.mkdir()
    monkeypatch.setattr(stg, "MOUNT_ROOTS", tuple(stg.MOUNT_ROOTS) + (str(tmp_path),))
    monkeypatch.setattr(stg.os.path, "ismount", lambda p: True)
    r = _run(stg.test_target({"protocol": "nfs", "mountpoint": str(mp)}))
    assert r["ok"] is True and "no write was attempted" in r["detail"], "the MOUNT branch, with no kind given"
    assert stg.PROTOCOLS["nfs"][0] == "mount" and stg.PROTOCOLS["rsync"][0] == "transfer"


def test_test_target_keeps_the_LAST_400_characters_of_an_ssh_error(monkeypatch):
    """Same bound as the push path, and a tighter one: this string goes to a button in the monitor."""
    _fake_run(monkeypatch, [(0, "rsync 3.2.7"), (255, "HEAD" + "C" * 600)])
    r = _run(stg.test_target(stg.validate(RSYNC)))
    assert r["ok"] is False and len(r["detail"]) == 400
    assert set(r["detail"]) == {"C"}


def test_test_target_falls_back_to_the_exit_code_when_ssh_said_nothing(monkeypatch):
    _fake_run(monkeypatch, [(0, "rsync 3.2.7"), (124, "")])
    r = _run(stg.test_target(stg.validate(RSYNC)))
    assert r["detail"] == "ssh exit 124"


def test_a_folder_whose_time_alone_differs_is_not_a_pending_item():
    """The `.archived` marker moves the time of its own night folder, so each archived night read as pending."""
    out = "sending incremental file list\n.d..t...... ./\n.d..t...... 2026-01-02/\n\nsent 80 bytes\ntotal size is 9\n"
    assert stg._pending_items(out) == []


def test_a_folder_or_a_file_the_remote_lacks_is_still_pending():
    out = "cd+++++++++ 2026-01-02/\n<f+++++++++ a.txt\n.f..t...... b.txt\n.d..t...... ./\n"
    assert stg._pending_items(out) == ["cd+++++++++ 2026-01-02/", "<f+++++++++ a.txt", ".f..t...... b.txt"]


def test_a_mount_unit_holds_no_newline_from_a_host():
    """`mount_unit` calls `validate` now, and `validate` strips the two ends of a host. So a newline at
    the end does not reach the unit, and one in the middle is refused as before."""
    t = {"protocol": "nfs", "mountpoint": "/mnt/nas", "host": "nas.local\n", "share": "/x"}
    assert "\nWhat=nas.local:/x\nWhere=/mnt/nas\n" in stg.mount_unit(t)["unit"]
    with pytest.raises(stg.StorageError, match="^invalid host 'nas\\\\nlocal' — a hostname, IPv4, or \\[IPv6\\]$"):
        stg.mount_unit({**t, "host": "nas\nlocal"})


# ── dest_status_in_time (#23980 WM7) ─────────────────────────────────────────────────────────────────
NFS = {"kind": "mount", "protocol": "nfs", "mountpoint": "/mnt/x"}
_LATE = {"ready": None, "path": "/mnt/x", "checked": None, "reason": "the share did not answer in 0.05 s"}


@pytest.fixture
def dead_share(monkeypatch):
    """A made-up `dest_status` that blocks until the test opens the gate. No real share is asked."""
    gate, asked = threading.Event(), []

    def blocked(target):
        asked.append((target["mountpoint"], threading.current_thread()))
        assert gate.wait(20)
        return {"ready": True, "path": target["mountpoint"], "checked": stg.CHECK_ISMOUNT, "reason": None}

    monkeypatch.setattr(stg, "dest_status", blocked)
    monkeypatch.setattr(stg, "_open_calls", {})
    yield gate, asked
    gate.set()
    for _mp, th in asked:
        th.join(20)


def test_a_dead_share_gives_null_in_time_and_holds_one_thread(dead_share):
    gate, asked = dead_share

    async def go():
        first = await stg.dest_status_in_time(NFS, 0.05)
        both = await asyncio.gather(*(stg.dest_status_in_time(dict(NFS), 0.05) for _ in range(3)))
        return [first, *both]

    assert _run(go()) == [_LATE] * 4
    assert [m for m, _t in asked] == ["/mnt/x"], "one open call for one target"
    th = asked[0][1]
    assert th.daemon and th.name == "dest-status" and th is not threading.main_thread()


def test_another_target_does_not_wait_for_the_dead_one(dead_share):
    _gate, asked = dead_share

    async def go():
        for other in ({"mountpoint": "/mnt/y"}, {"protocol": "smb"}, {"kind": "transfer"}):
            await stg.dest_status_in_time({**NFS, **other}, 0.05)
        return await stg.dest_status_in_time(NFS, 0.05)

    assert _run(go()) == _LATE
    assert len(asked) == 4


def test_a_share_that_comes_back_answers_the_next_question(dead_share):
    """The call that a request gave up on is still the open one, and it must not be cancelled."""
    gate, asked = dead_share

    async def go():
        late = await stg.dest_status_in_time(NFS, 0.05)
        gate.set()
        joined = await stg.dest_status_in_time(NFS)
        asked[0][1].join(20)
        return late, joined, await stg.dest_status_in_time(NFS)

    late, joined, fresh = _run(go())
    assert late == _LATE and joined["ready"] is True and fresh["ready"] is True
    assert len(asked) == 2, "a finished call is not the answer to a later question"


def test_the_default_limit_is_the_named_one(dead_share, monkeypatch):
    monkeypatch.setattr(stg, "DEST_ANSWER_S", 0.05)
    assert _run(stg.dest_status_in_time(NFS)) == _LATE
    assert _run(stg.test_target(NFS)) == {"ok": None, "detail": "the share did not answer in 0.05 s"}


def test_the_limit_is_short_enough_for_a_page():
    assert stg.DEST_ANSWER_S == 5.0


def test_a_refusal_of_dest_status_reaches_the_caller(monkeypatch):
    def refuse(_t):
        raise stg.StorageError("made-up refusal")

    monkeypatch.setattr(stg, "dest_status", refuse)
    with pytest.raises(stg.StorageError, match="made-up refusal"):
        _run(stg.dest_status_in_time(NFS))
