#!/usr/bin/env python3
# tepna-capture — link_guard.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# ONE LINE THAT SAVES A BLE WINDOW: is the capture daemon holding the device's single link?
#
# A Polar grants exactly ONE connection. With `tepna-capture.service` up, a probe's connect appears to
# SUCCEED and then every GATT call fails — `Service Discovery has not been performed yet`, or a
# transfer that simply never completes. Both messages describe BlueZ's state and neither names the
# cause, which sends the reader after adapter resets, settle timers and GATT caches.
#
# Measured 2026-08-03: this cost FIVE separate runs across one session — four survey attempts and a
# system-file pull — including two where the probe had already started a recording and then could not
# deliver its stop. Each diagnosis was reasoned from the error text; none of them checked the one
# precondition that takes a single subprocess call.
#
# The deadman timer makes it worse rather than better: `tepna-restart.sh stop N` brings the daemon back
# by itself after N minutes, so a long probe silently loses the link PART WAY THROUGH and the failure
# lands in the middle of a run rather than at its start.
#
#   from link_guard import require_free_link
#   require_free_link()          # exits with the fix if the daemon is up
#
# Import it at the top of any probe that needs the radio. It is deliberately dependency-free and
# tolerant of not running on the box at all (no systemd -> nothing to hold the link -> proceed).

from __future__ import annotations

import subprocess
import sys

UNIT = "tepna-capture.service"
STOP_CMD = "sudo -n /usr/local/lib/tepna/tepna-restart.sh stop 30"
_HOLDING = frozenset({"active", "activating", "reloading"})  # `systemctl is-active` states that hold
_STOPPED = frozenset({"inactive", "failed"})  # the only measured "no"


def daemon_holds_link(unit: str = UNIT) -> bool | None:
    """True when the daemon owns the link, False when it provably does not, None when nobody asked.

    🔴 THE THIRD ANSWER IS THE POINT (CLAUDE.md ABSENCE IS NULL). This returned a bare `False` from
    two different facts: a systemd that ANSWERED "inactive", and a call that never got an answer at
    all. `except Exception` catches the 10 s `TimeoutExpired` and a `PermissionError`, so a box where
    the question could not be ASKED reported THE LINK IS FREE, and the caller below let the probe
    start. That is the exact failure this module was written to prevent — see the five lost runs in
    the header, two of which lost a recording that had already begun.

    An ABSENT `systemctl` stays a MEASUREMENT, and that is the distinction the whole fix turns on.
    No systemd means nothing on this host can hold a BLE link, so `False` there is a fact about the
    world and not a shrug. It is also this module's stated tolerance of not running on the box, which
    every probe depends on. Only a call that failed for some OTHER reason returns None."""
    try:
        r = subprocess.run(["systemctl", "is-active", unit], capture_output=True, text=True, timeout=10)
    except (FileNotFoundError, NotADirectoryError):
        return False  # no systemd on this host -> nothing here can hold the link. A measurement.
    except Exception:  # noqa: BLE001 — timed out, denied, or otherwise never answered
        return None
    # Classify the ANSWER, never "anything but active". A systemctl that ran and could not reach the
    # bus prints its error on stderr and NOTHING on stdout — an unanswered question, not a free link.
    # A unit on its way up (the deadman restart) is about to take the link, so it holds it.
    state = r.stdout.strip()
    if state in _HOLDING:
        return True
    if state in _STOPPED:
        return False
    return None  # empty, `unknown`, or a state this module does not know


def require_free_link(unit: str = UNIT, exit_code: int = 3) -> None:
    """Refuse to start while the daemon holds the link, and say exactly how to fix it.

    Exits rather than warns: every failure mode downstream of this is confusing, and a probe that runs
    anyway produces a diagnostic about the wrong subsystem."""
    held = daemon_holds_link(unit)
    if held is None:
        # THE ASYMMETRY DECIDES, and `tepna-update.sh` already states it for its own `unknown:` case:
        # refusing on an unknown costs one probe run, and proceeding on one costs a BLE window, with
        # the failure landing mid-transfer and describing BlueZ instead of this. So an unanswered
        # question refuses, and it says so in its own words rather than borrowing the message below.
        print(
            f"REFUSING: could not determine whether {unit} holds the device's single BLE link.\n"
            f"`systemctl is-active` did not answer — it timed out, was denied, or failed.\n"
            f"This is NOT a report that the link is free: an unasked question is not a 'no'.\n"
            f"Check the unit by hand, then re-run. To take the link for 30 minutes:\n"
            f"    {STOP_CMD}",
            file=sys.stderr,
        )
        raise SystemExit(exit_code)
    if held:
        print(
            f"REFUSING: {unit} is ACTIVE and holds the device's single BLE link.\n"
            f"Every call would fail with a message about BlueZ, not about this.\n"
            f"    {STOP_CMD}\n"
            f"(deadman-timed — it restarts itself, so a long probe can lose the link mid-run)",
            file=sys.stderr,
        )
        raise SystemExit(exit_code)
