# tepna-capture — tests/test_storage_host_key.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The storage test shows the key of the server, and it says when that key is new.

`accept-new` trusts the host that answers the FIRST contact. A changed key is refused later, so the first
contact is the only moment at which a wrong host gets in, and until 2026-12-29 no page showed that key.

The output below has the lines and the line ends that OpenSSH 10.5 wrote for a contact of the development
machine with itself. The keys, the host and the addresses are made up."""

import asyncio

import pytest
import storage_targets as st

TARGET = {"protocol": "rsync", "host": "nas", "user": "tepna", "share": "/vol/tepna"}
KEY = "ssh-ed25519 SHA256:" + "k" * 43
OTHER = "ssh-ed25519 SHA256:" + "x" * 43
START = f"OpenSSH_9.2p1 made up\r\ndebug1: Connecting to nas port 22.\r\ndebug1: Server host key: {KEY}\r\n"
ADDED = "Warning: Permanently added 'nas' (ED25519) to the list of known hosts.\r\n"
END = (
    'Authenticated to nas ([192.0.2.7]:22) using "publickey".\r\n'
    "debug1: Sending command: test -d /vol/tepna\r\n"
    "Transferred: sent 2532, received 2740 bytes, in 0.0 seconds\r\n"
    "Bytes per second: sent 1.0, received 1.0\r\ndebug1: Exit status 0\r\n"
)
NEW = f" — NEW host key {KEY}: this box trusts it from now on, so check that the server has the same key"
THERE = "tepna@nas:/vol/tepna is reachable and is a directory there — no write was attempted"


def _probe(monkeypatch, rc, out):
    calls = []

    async def run(argv, timeout):
        calls.append(argv)
        return (0, "rsync 3.2.7") if argv[0] == "rsync" else (rc, out)

    monkeypatch.setattr(st, "_run", run)
    return asyncio.run(st.test_target(st.validate(TARGET))), calls


@pytest.mark.parametrize(("added", "tail"), [(ADDED, NEW), ("", f" — host key {KEY}")])
def test_a_good_test_shows_the_key_and_says_when_it_is_new(monkeypatch, added, tail):
    res, calls = _probe(monkeypatch, 0, START + added + END)
    assert res == {"ok": True, "detail": THERE + tail}
    assert calls[1][-6:] == ["-v", "--", "tepna@nas", "test", "-d", "/vol/tepna"], "-v is what names the key"


def test_a_refused_login_shows_the_key_too_because_ssh_keeps_it(monkeypatch):
    """ssh stores a new key BEFORE the login, so a refused login leaves a trusted host behind."""
    denied = "tepna@nas: Permission denied (publickey).\r\n"
    res, _ = _probe(monkeypatch, 255, START + ADDED + denied)
    assert res == {"ok": False, "detail": f"{ADDED.strip()}\n{denied.strip()}{NEW}"}


def test_the_lines_of_verbose_do_not_push_the_error_out(monkeypatch):
    res, _ = _probe(monkeypatch, 1, START + "This account is restricted.\r\n" + END)
    said = "connected, but /vol/tepna is not a directory there — the remote said: This account is restricted."
    assert res == {"ok": False, "detail": f"{said} — host key {KEY}"}


def test_a_connection_that_ended_before_the_key_names_no_key(monkeypatch):
    refused = "ssh: connect to host nas port 22: Connection refused"
    res, _ = _probe(monkeypatch, 255, f"debug1: Connecting to nas port 22.\r\n{refused}\r\n")
    assert res == {"ok": False, "detail": refused}


def test_a_connection_with_no_key_line_says_so(monkeypatch):
    """A shared connection of the user's own ssh config shows no key. It is not a key that was checked."""
    res, _ = _probe(monkeypatch, 0, "")
    assert res == {"ok": True, "detail": f"{THERE} — ssh did not name the host key"}


def test_the_far_end_cannot_write_a_second_key_over_the_first():
    said, rest = st._host_key_said(START + f"debug1: Server host key: {OTHER}\r\n" + "a line of the server\r\n")
    assert said == f"host key {KEY}"
    assert rest == "a line of the server"


def test_the_warning_counts_only_at_the_start_of_a_line():
    said, rest = st._host_key_said(START + "note: Warning: Permanently added is a text of ssh\r\n")
    assert said == f"host key {KEY}"
    assert rest == "note: Warning: Permanently added is a text of ssh"
