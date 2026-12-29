# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Six checks of a storage target that gave a wrong answer, or no answer.

  • `mount_unit` checked three fields by itself and read the port, the options and the credentials path
    raw. The operator pastes its output as root.
  • An SMB target with its own options lost its credentials file from the unit.
  • rsync's 30, 12 and 10 did not stop the loop, so each next night ran into the same fault.
  • A program that could not start gave exit code 1, and 1 is the "no such folder" answer of the probe.
  • A target with no sender read as ready.
  • The ssh probe got an IPv6 host in brackets, which ssh reads as a name.

Each host, folder and address here is made up.
"""

import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import storage_targets as st  # noqa: E402

HOST = "nas.example"
MP = "/srv/tepna/archive"
NO_KEY = " — ssh did not name the host key"
RSYNC = {"protocol": "rsync", "host": HOST, "user": "tepna", "share": "/vol/tepna"}
NFS = {"protocol": "nfs", "host": HOST, "share": "/vol/tepna", "mountpoint": MP}
SMB = {"protocol": "smb", "host": HOST, "share": "tepna", "mountpoint": MP}
ISCSI = {"protocol": "iscsi", "host": HOST, "share": "iqn.2031-01.example:tepna", "mountpoint": MP}
NVMEOF = {"protocol": "nvmeof", "host": HOST, "share": "nqn.2031-01.example:tepna", "mountpoint": MP}
CRED = "/etc/tepna/smb.cred"
SMB_DEFAULTS = "_netdev,noatime,vers=3.1.1,uid=tepna,gid=tepna,file_mode=0644,dir_mode=0755"
NO_SENDER = " transfer is not implemented on the box yet — configure it as a mount target, or use rsync"
#: Not about one night: the link (255, 30, 10), a far end that stopped (12), and our own 124, 127, 126.
STOP = (255, 30, 12, 10, 124, 127, 126)
#: One night only. Each neighbour of a stop code is here, so a set that moves by one fails by name.
GO_ON = (1, 9, 11, 13, 23, 24, 29, 31, 123, 125, 128, 254, 256)


def _run(coro):
    return asyncio.run(coro)


def _answers(monkeypatch, results):
    """Queue one `(rc, out)` for each `_run` call, and keep each argv."""
    it = iter(results)
    calls: list[list[str]] = []

    async def fake(argv, timeout):
        calls.append(argv)
        return next(it)

    monkeypatch.setattr(st, "_run", fake)
    return calls


def _options(unit: dict) -> str:
    return next(ln for ln in unit["unit"].split("\n") if ln.startswith("Options=")).removeprefix("Options=")


# ── ST-4 · `mount_unit` checks its input with `validate` ─────────────────────────────────────────────
@pytest.mark.parametrize("target", [NFS, SMB, ISCSI, NVMEOF], ids=lambda t: t["protocol"])
def test_the_unit_of_a_raw_target_is_the_unit_of_its_validated_form(target):
    once = st.validate(target)
    assert st.mount_unit(target) == st.mount_unit(once) == st.mount_unit(st.validate(once))


@pytest.mark.parametrize("target", [ISCSI, NVMEOF], ids=lambda t: t["protocol"])
def test_a_port_that_is_a_shell_command_gets_no_login_step(target):
    """The login step goes into a root shell. A stored port reached it with no check."""
    with pytest.raises(st.StorageError, match="^port must be a number$"):
        st.mount_unit({**target, "port": "3260; touch /tmp/x #"})
    with pytest.raises(st.StorageError, match="^port must be 1-65535$"):
        st.mount_unit({**target, "port": 70000})


def test_options_with_a_newline_get_no_unit():
    """A newline in the options added a section to the unit file."""
    with pytest.raises(st.StorageError, match=r"^options may only contain \[A-Za-z0-9_,=\./:@%-\]$"):
        st.mount_unit({**NFS, "options": "ro\n[Install]\nWantedBy=multi-user.target"})


def test_a_credentials_path_that_is_not_a_path_gets_no_unit():
    with pytest.raises(st.StorageError, match="^credentials_file must be an absolute path"):
        st.mount_unit({**SMB, "credentials_file": "cred x-systemd.automount"})


def test_a_field_that_validate_refuses_gets_no_unit():
    with pytest.raises(st.StorageError, match="^unknown field 'exec'$"):
        st.mount_unit({**NFS, "exec": "x"})
    with pytest.raises(st.StorageError, match="^target must be an object$"):
        st.mount_unit(None)  # type: ignore[arg-type]


def test_a_mountpoint_outside_the_roots_gets_no_unit():
    with pytest.raises(st.StorageError, match="^mountpoint must live under one of "):
        st.mount_unit({**NFS, "mountpoint": "/etc/tepna"})


def test_a_transfer_target_and_a_local_path_get_no_unit():
    with pytest.raises(st.StorageError, match="^only a mount-kind target has a mount unit$"):
        st.mount_unit(RSYNC)
    with pytest.raises(st.StorageError, match="^a local path needs no mount unit$"):
        st.mount_unit({"protocol": "local", "mountpoint": MP})


def test_the_configured_port_is_in_the_login_step():
    assert f"-p {HOST}:3999 " in st.mount_unit({**ISCSI, "port": "3999"})["steps"][0]
    assert f"-a {HOST} -s 4999 " in st.mount_unit({**NVMEOF, "port": 4999})["steps"][0]


# ── ST-5 · the credentials file stays in the unit ────────────────────────────────────────────────────
def test_own_options_keep_the_credentials_file():
    unit = st.mount_unit({**SMB, "credentials_file": CRED, "options": "ro,vers=3.0"})
    assert _options(unit) == f"ro,vers=3.0,credentials={CRED}"


@pytest.mark.parametrize(
    "own",
    [
        "ro,credentials=/etc/tepna/other.cred",
        "credentials=/etc/tepna/other.cred,ro",
        "ro,cred=/etc/tepna/other.cred",  # the short name that `mount.cifs` takes for the same option
        "cred=/etc/tepna/other.cred,ro",
    ],
)
def test_options_that_name_a_credentials_file_get_no_second_one(own):
    assert _options(st.mount_unit({**SMB, "credentials_file": CRED, "options": own})) == own


def test_the_default_options_are_as_before():
    assert _options(st.mount_unit({**SMB, "credentials_file": CRED})) == f"{SMB_DEFAULTS},credentials={CRED}"
    assert _options(st.mount_unit(SMB)) == f"{SMB_DEFAULTS},guest"
    assert _options(st.mount_unit({**SMB, "options": "ro,guest"})) == "ro,guest"


def test_an_option_whose_name_ends_in_credentials_is_not_the_credentials_option():
    for other in ("ro,xcredentials=1", "ro,xcred=1", "ro,credx=1", "ro,creds=1"):
        unit = st.mount_unit({**SMB, "credentials_file": CRED, "options": other})
        assert _options(unit) == f"{other},credentials={CRED}", other


# ── ST-6 · 30, 12 and 10 stop the loop ───────────────────────────────────────────────────────────────
def test_the_stop_codes_are_these_seven():
    assert st._LINK_FAILURE_RCS == frozenset(STOP)


@pytest.mark.parametrize("rc", STOP)
def test_a_stop_code_from_the_copy_or_from_the_recheck_stops_the_loop(monkeypatch, rc):
    _answers(monkeypatch, [(rc, "")])
    res = _run(st.push_night("/srv/tepna/captures/2031-01-03", RSYNC))
    assert res == {"ok": False, "verified": False, "detail": f"rsync exit {rc}", "link_failure": True}
    _answers(monkeypatch, [(0, "sent 1 bytes"), (rc, "")])
    assert _run(st.push_night("/srv/tepna/captures/2031-01-03", RSYNC))["link_failure"] is True
    _answers(monkeypatch, [(rc, "")])
    assert _run(st.confirm_night("/srv/tepna/captures/2031-01-03", RSYNC)) == (False, False)


@pytest.mark.parametrize("rc", GO_ON)
def test_each_other_code_is_about_one_night_and_the_loop_goes_on(monkeypatch, rc):
    _answers(monkeypatch, [(rc, "")])
    assert _run(st.push_night("/srv/tepna/captures/2031-01-03", RSYNC))["link_failure"] is False
    _answers(monkeypatch, [(rc, "")])
    assert _run(st.confirm_night("/srv/tepna/captures/2031-01-03", RSYNC)) == (False, True)


def test_the_text_for_12_is_the_text_of_rsync_and_names_no_link(monkeypatch):
    """A link that broke gives 12, and a full remote disk gives 12. The code does not say which, so the
    answer holds what rsync printed and no word of ours about a link."""
    said = "rsync: write failed on a file: No space left on device (28)\nrsync error: error in rsync protocol data stream (code 12)"
    _answers(monkeypatch, [(12, said + "\n")])
    res = _run(st.push_night("/srv/tepna/captures/2031-01-03", RSYNC))
    assert res == {"ok": False, "verified": False, "detail": said, "link_failure": True}


def test_after_a_12_no_next_night_is_asked_and_each_night_stays_protected(tmp_path, monkeypatch):
    nights = ["2031-01-03", "2031-01-04", "2031-01-05"]
    for n in nights:
        (tmp_path / n).mkdir()
    calls = _answers(monkeypatch, [(12, "")])
    assert _run(st.confirm_nights(str(tmp_path), nights, RSYNC)) == set(nights)
    assert len(calls) == 1


# ── ST-7 · a program that cannot start has its own answer ────────────────────────────────────────────
def test_a_file_that_is_not_a_program_gives_126(tmp_path):
    p = tmp_path / "rsync"
    p.write_text("#!/bin/sh\ntrue\n")
    p.chmod(0o644)
    rc, out = _run(st._run([str(p), "--version"], 5))
    assert rc == 126 and out.startswith(f"{p}: cannot start — PermissionError(13, ")


def test_a_program_that_is_not_there_gives_127_as_before(tmp_path):
    p = str(tmp_path / "no-such-program")
    assert _run(st._run([p], 5)) == (127, f"{p}: not installed on this box")


def test_an_rsync_that_cannot_start_is_not_an_rsync_that_is_not_installed(monkeypatch):
    calls = _answers(monkeypatch, [(126, "rsync: cannot start — PermissionError(13, 'Permission denied')")])
    res = _run(st.test_target(st.validate(RSYNC)))
    assert res == {"ok": False, "detail": "rsync: cannot start — PermissionError(13, 'Permission denied')"}
    assert calls == [["rsync", "--version"]]
    _answers(monkeypatch, [(3, "")])
    assert _run(st.test_target(st.validate(RSYNC))) == {"ok": False, "detail": "rsync exit 3"}
    _answers(monkeypatch, [(127, "rsync: not installed on this box")])
    assert _run(st.test_target(st.validate(RSYNC))) == {
        "ok": False,
        "detail": "rsync is not installed on this box (apt install rsync)",
    }


def test_the_text_of_the_remote_stays_in_the_answer_for_exit_1(monkeypatch):
    """A login shell that refuses the command exits 1, and `test -d` on an absent folder exits 1."""
    _answers(monkeypatch, [(0, "rsync 3.2.7"), (1, "This account is restricted.\n")])
    assert _run(st.test_target(st.validate(RSYNC))) == {
        "ok": False,
        "detail": "connected, but /vol/tepna is not a directory there — the remote said: This account is restricted."
        + NO_KEY,
    }
    _answers(monkeypatch, [(0, "rsync 3.2.7"), (1, " \n")])
    assert _run(st.test_target(st.validate(RSYNC))) == {
        "ok": False,
        "detail": "connected, but /vol/tepna is not a directory there" + NO_KEY,
    }


def test_an_ssh_that_cannot_start_does_not_say_connected(monkeypatch):
    _answers(monkeypatch, [(0, "rsync 3.2.7"), (126, "ssh: cannot start — OSError('made up')")])
    assert _run(st.test_target(st.validate(RSYNC))) == {"ok": False, "detail": "ssh: cannot start — OSError('made up')"}


def test_the_answer_holds_the_last_400_characters_of_the_output(monkeypatch):
    long = "a" * 7 + "b" * 400
    assert st._said(f"  {long}\n") == "b" * 400
    assert st._said(" short \n") == "short"
    _answers(monkeypatch, [(5, long)])
    assert _run(st.test_target(st.validate(RSYNC)))["detail"] == "b" * 400
    _answers(monkeypatch, [(0, "rsync 3.2.7"), (1, long)])
    assert _run(st.test_target(st.validate(RSYNC)))["detail"].endswith(" — the remote said: " + "b" * 400 + NO_KEY)
    _answers(monkeypatch, [(0, "rsync 3.2.7"), (255, long)])
    assert _run(st.test_target(st.validate(RSYNC)))["detail"] == "b" * 400


# ── ST-8 · a target with no sender is not ready ──────────────────────────────────────────────────────
def test_an_rsync_target_is_ready_with_no_filesystem_call():
    assert st.push_refusal(st.validate(RSYNC)) is None
    assert st.dest_status(st.validate(RSYNC)) == {"ready": True, "path": None, "checked": None, "reason": None}


@pytest.mark.parametrize("proto", sorted(p for p, row in st.PROTOCOLS.items() if row[0] == "transfer" and p != "rsync"))
def test_a_transfer_protocol_with_no_sender_is_not_ready_with_the_reason_of_push_night(monkeypatch, proto):
    target = st.validate({"protocol": proto, "host": HOST, "share": "tepna"})
    calls = _answers(monkeypatch, [])
    why = proto + NO_SENDER
    assert st.dest_status(target) == {"ready": False, "path": None, "checked": None, "reason": why}
    assert _run(st.push_night("/srv/tepna/captures/2031-01-03", target)) == {
        "ok": False,
        "verified": False,
        "detail": why,
    }
    assert _run(st.test_target(target)) == {"ok": False, "detail": why}
    assert calls == []


def test_the_protocols_with_no_sender_are_these_two():
    assert sorted(p for p, row in st.PROTOCOLS.items() if row[0] == "transfer") == ["ftp", "rsync", "webdav"]


@pytest.mark.parametrize("empty", [{}, {"protocol": ""}, {"protocol": None}, {"host": HOST}])
def test_an_empty_target_is_not_ready(monkeypatch, empty):
    why = "no protocol is configured"
    calls = _answers(monkeypatch, [])
    assert st.dest_status(empty) == {"ready": False, "path": None, "checked": None, "reason": why}
    assert _run(st.push_night("/srv/tepna/captures/2031-01-03", empty)) == {
        "ok": False,
        "verified": False,
        "detail": why,
    }
    assert _run(st.test_target(empty)) == {"ok": False, "detail": why}
    assert calls == []


def test_a_stated_kind_is_not_read_by_the_status_or_by_the_probe(tmp_path, monkeypatch):
    monkeypatch.setattr(st, "MOUNT_ROOTS", (str(tmp_path),))
    mp = tmp_path / "archive"
    mp.mkdir()
    nfs = {**NFS, "mountpoint": str(mp)}
    plain = st.dest_status(nfs)
    assert plain["ready"] is False and plain["path"] == str(mp) and plain["checked"] == st.CHECK_ISMOUNT
    assert st.dest_status({**nfs, "kind": "transfer"}) == plain
    calls = _answers(monkeypatch, [])
    assert _run(st.test_target({**nfs, "kind": "transfer"})) == {"ok": False, "detail": plain["reason"]}
    assert calls == []
    assert st.dest_status({**RSYNC, "kind": "mount", "mountpoint": str(mp)})["ready"] is True


def test_the_kind_helper_reads_the_protocol_table():
    for proto, row in st.PROTOCOLS.items():
        assert st._mounts({"protocol": proto}) is (row[0] == "mount"), proto
        assert st._mounts({"protocol": proto, "kind": "transfer"}) is (row[0] == "mount"), proto
    assert st._mounts({}) is False and st._mounts({"protocol": "bogus", "kind": "mount"}) is False


# ── ST-9 · the ssh probe gets the host with no brackets ──────────────────────────────────────────────
def test_the_ssh_probe_gets_an_ipv6_host_with_no_brackets(monkeypatch):
    target = st.validate({**RSYNC, "host": "[2001:db8::1]"})
    calls = _answers(monkeypatch, [(0, "rsync 3.2.7"), (0, "")])
    res = _run(st.test_target(target))
    assert calls[1][-5:] == ["--", "tepna@2001:db8::1", "test", "-d", "/vol/tepna"]
    assert res == {
        "ok": True,
        "detail": "tepna@[2001:db8::1]:/vol/tepna is reachable and is a directory there — no write was attempted"
        + NO_KEY,
    }
    assert "tepna@[2001:db8::1]:/vol/tepna/" in " ".join(st.rsync_argv("/srv/x", target)), "rsync keeps the brackets"


def test_the_ssh_probe_with_no_user_gets_the_bare_host(monkeypatch):
    target = st.validate({"protocol": "rsync", "host": "[2001:db8::1]", "share": "/vol/tepna"})
    calls = _answers(monkeypatch, [(0, "rsync 3.2.7"), (0, "")])
    _run(st.test_target(target))
    assert calls[1][-5:] == ["--", "2001:db8::1", "test", "-d", "/vol/tepna"]


def test_the_ssh_probe_of_a_name_is_as_before(monkeypatch):
    calls = _answers(monkeypatch, [(0, "rsync 3.2.7"), (0, "")])
    _run(st.test_target(st.validate(RSYNC)))
    assert calls[1][-5:] == ["--", f"tepna@{HOST}", "test", "-d", "/vol/tepna"]
