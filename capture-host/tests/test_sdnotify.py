# tepna-capture — tests/test_sdnotify.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
import os
import socket

import sdnotify


def test_sd_notify_is_a_noop_without_a_socket(monkeypatch):
    monkeypatch.delenv("NOTIFY_SOCKET", raising=False)
    assert sdnotify.sd_notify("READY=1") is False


def test_sd_notify_sends_to_a_real_unix_socket(tmp_path, monkeypatch):
    sock_path = str(tmp_path / "notify.sock")
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    srv.bind(sock_path)
    srv.settimeout(2)
    try:
        monkeypatch.setenv("NOTIFY_SOCKET", sock_path)
        assert sdnotify.sd_notify("WATCHDOG=1") is True
        assert srv.recv(64) == b"WATCHDOG=1"
    finally:
        srv.close()


def test_sd_notify_handles_the_abstract_namespace(monkeypatch):
    # An "@"-prefixed address is the Linux abstract namespace (leading NUL). Bind one and confirm receipt.
    abstract = "\0tepna-test-" + str(os.getpid())
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    srv.bind(abstract)
    srv.settimeout(2)
    try:
        monkeypatch.setenv("NOTIFY_SOCKET", "@" + abstract[1:])
        assert sdnotify.sd_notify("READY=1") is True
        assert srv.recv(64) == b"READY=1"
    finally:
        srv.close()


def test_sd_notify_swallows_a_bad_socket(monkeypatch):
    monkeypatch.setenv("NOTIFY_SOCKET", "/no/such/socket/path")  # connect() → OSError, caught
    assert sdnotify.sd_notify("READY=1") is False


def test_watchdog_period_is_half_the_configured_interval(monkeypatch):
    monkeypatch.setenv("WATCHDOG_USEC", "120000000")  # 120 s → ping every 60 s
    assert sdnotify.watchdog_period_sec() == 60.0


def test_watchdog_period_is_the_measured_half_below_one_second(monkeypatch):
    """The old floor answered 1.0 s here — twice its own 0.5 s deadline, so systemd killed the daemon on
    the first cycle. A floor is a fabricated cadence, and 0.5 s has a real half."""
    monkeypatch.setenv("WATCHDOG_USEC", "500000")  # 0.5 s deadline → ping every 0.25 s
    assert sdnotify.watchdog_period_sec() == 0.25


def test_watchdog_period_never_reaches_its_own_deadline(monkeypatch):
    """Every returned period is the measured half, which leaves the other half as jitter margin. The
    1.0 s floor broke this for every WatchdogSec of 2 s or less."""
    for usec in (250_000, 500_000, 1_000_000, 1_500_000, 2_000_000, 120_000_000):
        monkeypatch.setenv("WATCHDOG_USEC", str(usec))
        period = sdnotify.watchdog_period_sec()
        assert period == usec / 1_000_000 / 2, f"WATCHDOG_USEC={usec} returned {period}, not the half"
        assert period < usec / 1_000_000, f"WATCHDOG_USEC={usec} returned {period}, at or past the deadline"


def test_watchdog_period_none_when_zero(monkeypatch):
    """`0` names no interval, so it is no cadence at all."""
    monkeypatch.setenv("WATCHDOG_USEC", "0")
    assert sdnotify.watchdog_period_sec() is None


def test_watchdog_period_none_when_unset(monkeypatch):
    monkeypatch.delenv("WATCHDOG_USEC", raising=False)
    assert sdnotify.watchdog_period_sec() is None


def test_watchdog_period_none_when_malformed(monkeypatch):
    monkeypatch.setenv("WATCHDOG_USEC", "not-a-number")
    assert sdnotify.watchdog_period_sec() is None
