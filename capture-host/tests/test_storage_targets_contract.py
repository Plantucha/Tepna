# tepna-capture — tests/test_storage_targets_contract.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""What `validate()` RETURNS, and what its refusals SAY.

The tests next door prove that a bad target is refused. These prove the other half, which the mutation
audit found unasserted: that a good target comes back normalised the way the rest of the box expects,
and that a refusal names the field the operator has to go and fix.

Three concrete holes this closes, all of which survived a suite at 100 % coverage:

* `enabled` defaulting to False instead of True — a target configured without the key would be created
  disabled, and the offload would simply never run, with nothing in the logs saying why.
* every `_abs_path(value, "mountpoint")` field label replaceable by `None`, so the whole validator
  degrades to "None is required" / "None must be an absolute path" for every field at once. `/api/storage`
  hands these strings straight to the UI; they ARE the diagnosis.
* the port and window_min boundaries, none of which had a test on either side.
"""

from pathlib import Path

import pytest

import storage_targets as st

# The tracked tree stores no absolute path under a home directory (owner ruling 2026-10-28), so
# the two home-shaped fixtures below are COMPUTED. `Path.home()` raises rather than returning a
# relative path, so a stripped environment fails loudly instead of testing a different rule.
IDENTITY = str(Path.home() / ".ssh" / "id_ed25519")


RSYNC = {"protocol": "rsync", "host": "192.168.0.142", "user": "tepna", "share": "/mnt/tank/tepna"}
NFS = {"protocol": "nfs", "host": "192.168.0.142", "share": "/mnt/tank/tepna", "mountpoint": "/srv/tepna/archive"}


# ── the normalised output ───────────────────────────────────────────────────────────────────────────
def test_a_target_is_enabled_unless_it_says_otherwise():
    """The default is what every target written before `enabled` existed gets. False here would disable
    them all on upgrade — an offload that stops silently is the worst shape of this bug."""
    assert st.validate(NFS)["enabled"] is True
    assert st.validate({**NFS, "enabled": False})["enabled"] is False


def test_verification_is_on_unless_it_says_otherwise():
    """`verify` is what separates 'we ran a copy' from 'a second copy exists' — and only the latter may
    release a night to the retention gate, so defaulting it off would let nights be pruned unverified."""
    assert st.validate(RSYNC)["verify"] is True
    assert st.validate({**RSYNC, "verify": False})["verify"] is False


def test_the_protocol_default_port_is_filled_in_and_returned():
    """Downstream reads `target['port']` — rsync_argv, the iscsiadm step, the NVMe connect. Omitting the
    key must yield the protocol's IANA port, not None."""
    assert st.validate(NFS)["port"] == 2049
    assert st.validate({**NFS, "port": 12049})["port"] == 12049


def test_the_user_survives_validation():
    assert st.validate(RSYNC)["user"] == "tepna"
    assert "user" not in st.validate({k: v for k, v in RSYNC.items() if k != "user"})


@pytest.mark.parametrize("port", [1, 65535])
def test_the_port_range_includes_both_of_its_ends(port):
    assert st.validate({**NFS, "port": port})["port"] == port


@pytest.mark.parametrize("port", [0, 65536])
def test_a_port_outside_the_range_is_refused(port):
    with pytest.raises(st.StorageError, match="1-65535"):
        st.validate({**NFS, "port": port})


# ── refusals name the field ─────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "target,field",
    [
        ({"protocol": "nfs", "host": "nas", "share": "/vol", "mountpoint": "not-absolute"}, "mountpoint"),
        ({"protocol": "nfs", "host": "nas", "share": "rel", "mountpoint": "/srv/tepna"}, "share"),
        ({"protocol": "smb", "host": "nas", "mountpoint": "/srv/tepna"}, "share"),
        ({"protocol": "iscsi", "host": "nas", "mountpoint": "/srv/tepna"}, "target IQN/NQN"),
        ({"protocol": "rsync", "host": "nas"}, "remote path"),
        ({"protocol": "webdav", "host": "nas"}, "remote path"),
        ({**RSYNC, "identity": "rel"}, "identity (SSH key path)"),
        (
            {"protocol": "smb", "host": "nas", "share": "s", "mountpoint": "/srv/tepna", "credentials_file": "rel"},
            "credentials_file",
        ),
    ],
)
def test_a_refusal_names_the_field_the_operator_must_fix(target, field):
    with pytest.raises(st.StorageError) as e:
        st.validate(target)
    assert str(e.value).startswith(field), f"the message must lead with {field!r}, got {e.value!r}"


def test_mount_unit_refusals_name_their_field_too():
    """`mount_unit` re-validates its own input (it emits paste-as-root text), so it has its own copies of
    these labels and its own way to lose them."""
    with pytest.raises(st.StorageError, match="^mountpoint"):
        st.mount_unit(
            {"protocol": "nfs", "kind": "mount", "host": "nas", "share": "/vol", "mountpoint": "not-absolute"}
        )
    with pytest.raises(st.StorageError, match="^share"):
        st.mount_unit(
            {"protocol": "nfs", "kind": "mount", "host": "nas", "share": "rel", "mountpoint": "/srv/tepna/archive"}
        )


# ── validate_schedule ───────────────────────────────────────────────────────────────────────────────
def test_the_daily_window_defaults_to_two_hours():
    """120 minutes is the window a `daily` schedule gets when the operator states only a time; `due()`
    reads it directly, so drifting it moves when every offload is allowed to start."""
    assert st.validate_schedule({"mode": "daily", "at": "03:30"})["window_min"] == 120


@pytest.mark.parametrize("w", [5, 1440])
def test_the_window_range_includes_both_of_its_ends(w):
    assert st.validate_schedule({"mode": "daily", "at": "03:30", "window_min": w})["window_min"] == w


@pytest.mark.parametrize("w", [4, 1441])
def test_a_window_outside_the_range_is_refused(w):
    with pytest.raises(st.StorageError, match="5-1440"):
        st.validate_schedule({"mode": "daily", "at": "03:30", "window_min": w})


def test_the_schedule_refusals_say_what_is_wrong():
    with pytest.raises(st.StorageError, match="after_settle"):
        st.validate_schedule({"mode": "hourly"})
    with pytest.raises(st.StorageError, match="HH:MM"):
        st.validate_schedule({"mode": "daily", "at": "3am"})


# ── rsync_argv: the actual offload command ──────────────────────────────────────────────────────────
# Asserted whole, for the same reason mount_unit's text is: this list IS the transfer. The existing test
# next door checks the shape (argv[0], a bare `--`, BatchMode) — which leaves the ssh port, the identity
# flag, the trailing-slash semantics and the dry_run default all free to move.
def _argv(**over):
    return st.rsync_argv("/srv/tepna/captures/2026-07-25", st.validate({**RSYNC, **over}))


_SSH = "ssh -p 22 -o BatchMode=yes -o StrictHostKeyChecking=accept-new"


def test_the_offload_command_is_exactly_this():
    """Until 2026-09-20 the last operand was `…:/mnt/tank/tepna/` — the night's CONTENTS into the share
    itself, so every night would have flattened into one directory. The mount mirror writes
    `dest/<night>/` (`nightarchive.archive_night`), and so must this.

    `--exclude=.archived` joined the list on 2026-11-29. The archive writes that marker inside the
    night after the verifying dry-run, so the retention gate's own dry-run read it as a pending
    transfer and never confirmed a mirrored night. `tests/test_transfer_gate.py` holds the measurement
    and the control."""
    assert _argv() == [
        "rsync",
        "-rlt",
        "--partial",
        "--timeout=120",
        "--exclude=.archived",
        "-e",
        _SSH,
        "--",
        "/srv/tepna/captures/2026-07-25/",
        "tepna@192.168.0.142:/mnt/tank/tepna/2026-07-25/",
    ]


def test_a_real_offload_is_not_a_dry_run():
    """`push_night` calls rsync_argv with no dry_run for the REAL copy. If that default were True the
    box would 'succeed' every night while transferring nothing — and the verify pass, which is itself a
    --dry-run finding nothing pending, would then report the night 'copied'. Silent,
    total data loss with a green status card."""
    assert "--dry-run" not in _argv()
    assert "--dry-run" in st.rsync_argv("/srv/x", st.validate(RSYNC), dry_run=True)


def test_the_dry_run_flags_are_added_to_the_command_not_substituted_for_it():
    """The prefix gained `--exclude=.archived` on 2026-11-29. It is deliberate and it is shared by the
    push and the dry-run: `tests/test_transfer_gate.py` holds the defect it closes."""
    argv = st.rsync_argv("/srv/tepna/captures/2026-07-25", st.validate(RSYNC), dry_run=True)
    assert argv[:7] == ["rsync", "-rlt", "--partial", "--timeout=120", "--exclude=.archived", "-e", _SSH]
    assert argv[7:9] == ["--dry-run", "--itemize-changes"]


def test_both_operands_end_in_a_slash_so_rsync_copies_contents_not_the_directory():
    """rsync's trailing slash is semantic: `src/` copies the CONTENTS of src into the destination
    directory, which is therefore named for the night on the remote side — `share/<night>/`, the
    shape `nightarchive.archive_night` writes for the mount form and every reader of a captures tree
    expects. (This docstring used to say a nested night was "deeper than the mirror expects"; it was
    the flat form that disagreed with the mirror.)"""
    argv = _argv()
    assert argv[-2] == "/srv/tepna/captures/2026-07-25/"
    assert argv[-1].endswith(":/mnt/tank/tepna/2026-07-25/")
    assert (
        st.rsync_argv("/srv/tepna/captures/2026-07-25/", st.validate(RSYNC))[-2] == "/srv/tepna/captures/2026-07-25/"
    ), "an src the caller already slashed must not gain a second"


def test_the_remote_path_stays_absolute():
    """Stripping from the left instead of the right turns /mnt/tank/tepna into a path relative to the
    ssh user's home — which usually exists, so the nights land somewhere plausible and wrong."""
    host, _, remote = _argv()[-1].partition(":")
    assert remote.startswith("/"), f"the remote path must stay absolute, got {remote!r}"
    assert remote == "/mnt/tank/tepna/2026-07-25/"


def test_a_userless_target_omits_the_at_sign():
    argv = st.rsync_argv("/srv/x", st.validate({k: v for k, v in RSYNC.items() if k != "user"}))
    assert argv[-1] == "192.168.0.142:/mnt/tank/tepna/x/"


def test_a_configured_ssh_port_and_identity_reach_the_ssh_command():
    argv = _argv(port=2222, identity=IDENTITY)
    assert argv[argv.index("-e") + 1] == (
        f"ssh -p 2222 -o BatchMode=yes -o StrictHostKeyChecking=accept-new -i {IDENTITY}"
    )


def test_the_argv_defends_a_hand_built_target_and_keeps_a_root_share_to_one_slash():
    """`rsync_argv` is typed `target: dict` and reads `port` and `share` through its OWN defaults,
    because it must build a command for a target that never passed `validate`. The defaults are not
    decoration: `ssh -p None` fails every push at the first night, and port 23 is telnet's.

    `_abs_path` returns `v.rstrip("/") or "/"`, so a validated share cannot carry a trailing slash —
    except the root share `/`, which it returns whole. That root share is the live input for the
    `rstrip("/")` inside `rsync_argv`, and without it the remote reads `//<night>/`: one path to a
    shell, and two directories to a reader of the mirror.

    Both halves are mutation survivors from #6242 — `rstrip(None)` and the three port defaults."""
    at = f"{RSYNC['user']}@{RSYNC['host']}"  # the fixture holds the address; no literal here
    root = st.validate({**RSYNC, "share": "/"})
    assert st.rsync_argv("/srv/tepna/captures/2026-07-25", root)[-1] == f"{at}:/2026-07-25/"

    hand = {**RSYNC, "share": "/mnt/tank/tepna/"}  # RSYNC carries no port, so this is the hand-built case
    argv = st.rsync_argv("/srv/tepna/captures/2026-07-25", hand)
    assert argv[argv.index("-e") + 1] == _SSH, "the port default is 22, and it reaches the ssh command"
    assert argv[-1] == f"{at}:/mnt/tank/tepna/2026-07-25/", "one slash, never two"


# ── dest_status: ready means READY ──────────────────────────────────────────────────────────────────
def test_a_local_path_that_does_not_exist_is_not_ready(tmp_path, monkeypatch):
    """`bool(mp) and isdir(mp)` — an `or` here makes any non-empty string 'ready', so the mirror writes
    350 MB/night into a directory that was never created. This is the same class as the isdir-vs-ismount
    distinction the module header is about: a destination that looks fine and is not there."""
    monkeypatch.setattr(st, "MOUNT_ROOTS", tuple(st.MOUNT_ROOTS) + (str(tmp_path),))
    missing = str(tmp_path / "nope")
    got = st.dest_status({"protocol": "local", "kind": "mount", "mountpoint": missing})
    assert got["ready"] is False and "does not exist" in got["reason"]
    (tmp_path / "yes").mkdir()
    ok = st.dest_status({"protocol": "local", "kind": "mount", "mountpoint": str(tmp_path / "yes")})
    assert ok["ready"] is True and ok["reason"] is None


def test_dest_status_names_the_criterion_it_applied_and_nulls_it_when_nothing_ran(tmp_path, monkeypatch):
    """`checked` is the criterion, NEVER the outcome, and `None` only where no filesystem call ran.

    `test_target` reported "mounted and writable" off these checks until 2026-11-29 (row
    `2026-11-28-test-target-claims-writable-without-a-write-probe`). The fix hands the caller the
    criterion from the call that applied it, so the reporting string cannot drift from the test. An
    unexamined path is null and never a reassuring word (CLAUDE.md §∅): the root guard refuses before any
    stat, and a transfer target is probed by `test_target` rather than by a filesystem call at all."""
    monkeypatch.setattr(st, "MOUNT_ROOTS", tuple(st.MOUNT_ROOTS) + (str(tmp_path),))
    (tmp_path / "yes").mkdir()
    there = str(tmp_path / "yes")

    assert st.dest_status({"protocol": "local", "kind": "mount", "mountpoint": there})["checked"] == st.CHECK_ISDIR
    missing = st.dest_status({"protocol": "local", "kind": "mount", "mountpoint": str(tmp_path / "nope")})
    assert missing["ready"] is False and missing["checked"] == st.CHECK_ISDIR, "the TEST, not the outcome"

    unmounted = st.dest_status({"protocol": "nfs", "kind": "mount", "mountpoint": there})
    assert unmounted["ready"] is False and unmounted["checked"] == st.CHECK_ISMOUNT
    monkeypatch.setattr(st.os.path, "ismount", lambda p: True)
    mounted = st.dest_status({"protocol": "nfs", "kind": "mount", "mountpoint": there})
    assert mounted["ready"] is True and mounted["checked"] == st.CHECK_ISMOUNT

    unrooted = st.dest_status({"protocol": "nfs", "kind": "mount", "mountpoint": "/etc"})
    assert unrooted["ready"] is False and unrooted["checked"] is None, "refused before any stat"
    assert st.dest_status({"protocol": "nfs", "kind": "mount", "mountpoint": ""})["checked"] is None
    assert st.dest_status(st.validate(RSYNC))["checked"] is None, "no filesystem question was asked"


def test_the_three_criterion_strings_say_what_ran_and_claim_nothing_else():
    """They reach an operator-facing string, so they are read as a statement about the target. None of
    the three may imply a write, because none of the checks behind them performs one."""
    for word in ("writable", "byte", "checksum", "write"):
        for crit in (st.CHECK_ISDIR, st.CHECK_ISMOUNT, st.CHECK_ROOT):
            assert word not in crit, (crit, word)


def test_a_transfer_target_is_always_ready_to_be_tried():
    """A transfer target has no local filesystem to inspect — readiness is only decided by actually
    talking to the server, which is test_target's job. Reporting it as NOT ready would grey out the
    button that performs the only real check."""
    got = st.dest_status(st.validate(RSYNC))
    assert got["ready"] is True and got["path"] is None
