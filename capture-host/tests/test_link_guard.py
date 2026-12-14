# tepna-capture — tests/test_link_guard.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The one-line precondition. Small, but it earns its tests: it is the difference between a probe that
# says "stop the daemon" and one that spends a BLE window producing a diagnostic about BlueZ. What is
# pinned is that it FAILS SAFE in both directions — it must not refuse when no daemon is running (that
# would block every probe on a dev machine), and it must not proceed when one is.

import subprocess

import pytest

import link_guard


class _R:
    def __init__(self, out):
        self.stdout = out


def test_an_active_daemon_holds_the_link(monkeypatch):
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: _R("active\n"))
    assert link_guard.daemon_holds_link() is True


def test_an_inactive_daemon_does_not(monkeypatch):
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: _R("inactive\n"))
    assert link_guard.daemon_holds_link() is False


def test_no_systemd_is_not_a_held_link(monkeypatch):
    """A dev machine has no capture daemon, so nothing holds the radio. Failing CLOSED here would refuse
    every probe everywhere except the box."""

    def boom(*a, **k):
        raise FileNotFoundError("systemctl")

    monkeypatch.setattr(subprocess, "run", boom)
    assert link_guard.daemon_holds_link() is False


def test_require_free_link_exits_and_names_the_fix(monkeypatch, capsys):
    monkeypatch.setattr(link_guard, "daemon_holds_link", lambda unit=link_guard.UNIT: True)
    with pytest.raises(SystemExit) as e:
        link_guard.require_free_link()
    assert e.value.code == 3
    err = capsys.readouterr().err
    assert "tepna-restart.sh stop" in err, "the message must carry the command that fixes it"
    assert "deadman" in err, "and warn that the daemon comes back by itself mid-run"


def test_require_free_link_is_silent_when_the_radio_is_free(monkeypatch, capsys):
    monkeypatch.setattr(link_guard, "daemon_holds_link", lambda unit=link_guard.UNIT: False)
    link_guard.require_free_link()
    assert capsys.readouterr().err == ""


def test_the_unit_name_is_overridable(monkeypatch):
    seen = {}

    def run(cmd, **k):
        seen["cmd"] = cmd
        return _R("inactive")

    monkeypatch.setattr(subprocess, "run", run)
    link_guard.daemon_holds_link("other.service")
    assert seen["cmd"] == ["systemctl", "is-active", "other.service"]


# ── the probe call itself, not just its verdict ─────────────────────────────────────────────────────
# Every surviving mutant in this module was a `subprocess.run` keyword. The existing tests assert what
# `daemon_holds_link` RETURNS by faking a completed process, which passes identically whether the real
# call captures output, decodes it, or bounds itself — so the one subprocess call this module exists
# to make was never observed.
#
# It matters more here than the module's size suggests. `capture_output=False` sends systemctl's answer
# to the probe's own stdout and leaves `r.stdout` as None, so `.strip()` raises, the blanket except
# swallows it, and the guard returns False — reporting the link FREE while the daemon holds it. That is
# the precise failure this file was written to prevent, and it cost five runs in one session.


def test_the_probe_asks_systemd_the_exact_question_and_reads_the_answer(monkeypatch):
    seen = {}

    class P:
        stdout = "active\n"

    def fake_run(argv, **kw):
        seen["argv"], seen["kw"] = list(argv), kw
        return P()

    monkeypatch.setattr(link_guard.subprocess, "run", fake_run)
    assert link_guard.daemon_holds_link() is True

    assert seen["argv"] == ["systemctl", "is-active", "tepna-capture.service"]
    assert seen["kw"]["capture_output"] is True, (
        "uncaptured output leaves r.stdout None -> .strip() raises -> the guard reports the link FREE"
    )
    assert seen["kw"]["text"] is True, "bytes never equal the string 'active', so it would always read free"
    assert seen["kw"]["timeout"] == 10, (
        "an unbounded systemctl on a wedged box hangs the probe before it has done anything"
    )


def test_a_custom_unit_reaches_systemctl_rather_than_the_default(monkeypatch):
    seen = {}

    class P:
        stdout = "inactive\n"

    monkeypatch.setattr(link_guard.subprocess, "run", lambda argv, **kw: (seen.update(argv=list(argv)), P())[1])
    assert link_guard.daemon_holds_link("other.service") is False
    assert seen["argv"][-1] == "other.service", "the caller's unit must be the one asked about"


def test_a_substring_test_never_reads_inactive_as_holding_the_link(monkeypatch):
    """systemctl answers `activating`, `inactive`, `failed` and more. Only `inactive`/`failed` mean the
    daemon does not hold the link, and a substring test would read `inactive` as active."""

    class P:
        def __init__(self, s):
            self.stdout = s

    for answer, expected in (
        ("active\n", True),
        ("inactive\n", False),
        ("activating\n", True),
        ("failed\n", False),
        ("", None),
    ):
        monkeypatch.setattr(link_guard.subprocess, "run", lambda a, _s=answer, **k: P(_s))
        assert link_guard.daemon_holds_link() is expected, f"{answer!r} must read as {expected}"


# ── the third answer: a question that was never answered ───────────────────────────────────────────
# 🔴 The comment above diagnosed this defect and then defended against ONE of its causes. It is right
# that `capture_output=False` makes `.strip()` raise into the blanket except and reports the link
# FREE. Pinning the kwargs closes that path and leaves the shape intact: `TimeoutExpired` on a wedged
# box and `PermissionError` under a locked-down systemd both still returned False, which is the same
# value an answering systemd gives for `inactive`.
#
# So the kwarg pins stay — they are a real contract — and the collapse is now closed at the root
# instead. `daemon_holds_link` has three answers, and only an ABSENT systemctl keeps the old False.


def test_a_timed_out_systemctl_is_UNKNOWN_not_a_free_link(monkeypatch):
    """A wedged box is where this matters most, because it is also where a probe is most likely to be
    pointed at it. 10 s with no answer says nothing about the link."""

    def boom(*a, **k):
        raise subprocess.TimeoutExpired(cmd="systemctl", timeout=10)

    monkeypatch.setattr(link_guard.subprocess, "run", boom)
    assert link_guard.daemon_holds_link() is None


def test_a_denied_systemctl_is_UNKNOWN_not_a_free_link(monkeypatch):
    def boom(*a, **k):
        raise PermissionError("systemctl")

    monkeypatch.setattr(link_guard.subprocess, "run", boom)
    assert link_guard.daemon_holds_link() is None


def test_an_absent_systemctl_is_still_a_MEASUREMENT(monkeypatch):
    """The distinction the fix turns on, and the one that keeps every dev machine working. No systemd
    means nothing on this host can hold a BLE link, so False here is a fact and not a shrug."""
    for exc in (FileNotFoundError("systemctl"), NotADirectoryError("systemctl")):
        monkeypatch.setattr(link_guard.subprocess, "run", lambda *a, _e=exc, **k: (_ for _ in ()).throw(_e))
        assert link_guard.daemon_holds_link() is False


def test_require_free_link_REFUSES_on_an_unanswered_question(monkeypatch, capsys):
    """The asymmetry: refusing costs one probe run, proceeding costs a BLE window with the failure
    landing mid-transfer. `tepna-update.sh` states the same reasoning for its own `unknown:` case."""
    monkeypatch.setattr(link_guard, "daemon_holds_link", lambda unit=link_guard.UNIT: None)
    with pytest.raises(SystemExit) as e:
        link_guard.require_free_link()
    assert e.value.code == 3
    err = capsys.readouterr().err
    assert "could not determine" in err
    assert "not a report that the link is free" in err.lower(), "it must not read as an all-clear"
    assert "is ACTIVE" not in err, "an unknown must not borrow the message for a held link"


def test_the_three_answers_are_distinct_values_not_two(monkeypatch):
    """The whole point, asserted as one statement: `inactive` and `unanswered` must not be equal."""

    class P:
        stdout = "inactive\n"

    monkeypatch.setattr(link_guard.subprocess, "run", lambda *a, **k: P())
    answered = link_guard.daemon_holds_link()

    def boom(*a, **k):
        raise subprocess.TimeoutExpired(cmd="systemctl", timeout=10)

    monkeypatch.setattr(link_guard.subprocess, "run", boom)
    unanswered = link_guard.daemon_holds_link()

    assert answered is False and unanswered is None
    assert answered is not unanswered, "a measured no and an unasked question are different facts"


def test_the_unit_require_free_link_was_ASKED_about_is_the_one_it_CHECKS(monkeypatch):
    """A tripwire on the forwarding. `daemon_holds_link(unit)` mutated to `daemon_holds_link(None)`
    survived: every test called the predicate's own override or the default, so nothing observed that
    the name travels one frame. A guard that checked a different unit than the caller named would
    report the radio free while the daemon it was asked about holds it."""
    seen = {}

    def holds(unit=link_guard.UNIT):
        seen["unit"] = unit
        return False

    monkeypatch.setattr(link_guard, "daemon_holds_link", holds)
    link_guard.require_free_link("other.service")
    assert seen["unit"] == "other.service", f"the caller's unit must reach the predicate; got {seen}"


# ── systemctl RAN but did not answer: API-sweep finding link-guard-empty-stdout-free (board #15499) ──
# A systemctl that cannot reach the bus prints its error on stderr, nothing on stdout, and exits
# nonzero. `stdout.strip() == "active"` read that unanswered question as "the link is free", the
# conflation the docstring says it removed. Only an explicit `inactive`/`failed` is a measured no;
# a unit on its way up (`activating`, `reloading` — the deadman restart) is about to take the link.


class _Done:
    def __init__(self, out, err="", rc=0):
        self.stdout, self.stderr, self.returncode = out, err, rc


def test_a_systemctl_that_ran_but_could_not_answer_is_UNKNOWN(monkeypatch):
    for err in (
        "Failed to connect to bus: No such file or directory\n",
        "System has not been booted with systemd as init system (PID 1). Can't operate.\n",
    ):
        monkeypatch.setattr(link_guard.subprocess, "run", lambda *a, _e=err, **k: _Done("", _e, 1))
        assert link_guard.daemon_holds_link() is None, f"empty stdout + {err!r} is not a free link"


def test_only_an_explicit_stopped_state_reads_as_a_free_link(monkeypatch):
    for answer, expected in (
        ("active\n", True),
        ("activating\n", True),
        ("reloading\n", True),
        ("inactive\n", False),
        ("failed\n", False),
        ("unknown\n", None),
        ("", None),
        ("something-new\n", None),
    ):
        monkeypatch.setattr(link_guard.subprocess, "run", lambda *a, _s=answer, **k: _Done(_s))
        assert link_guard.daemon_holds_link() is expected, f"{answer!r} must read as {expected}"
