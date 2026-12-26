# tepna-capture — tests/test_cpap_wpa_up.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# `_wpa_up` is the association: start OUR supplicant through the root helper, wait bounded for the link,
# then add an address and NO route. CAPTURE-HOST-SUBPROCESS-SURFACE-2026-08-04 §4 step 3, built on the
# `recorded_run` double.
#
# These tests hold the CALLS: which verb, for which interface, as root, with which deadline, and what goes
# on stdin. What root does with a verb is in test_tepna_cpap_wifi_sh.py, which runs the real script.

import pytest

import cpap_harvest as ch

HELPER = "/lib/tepna-cpap-wifi.sh"
KEY = "88888888"


@pytest.fixture
def wpa(monkeypatch, recorded_run, completed):
    """Drives the backend with a root-owned helper, no /sys verdict and no real waits."""
    asked = []
    monkeypatch.setattr(ch.helper_path, "resolve", lambda name: f"/lib/{name}")
    monkeypatch.setattr(ch.helper_path, "grant_warning", lambda path: asked.append(path))
    t = {"now": 0.0}

    def tick(s):
        t["now"] += s

    monkeypatch.setattr(ch.time, "sleep", tick)
    monkeypatch.setattr(ch.time, "monotonic", lambda: t["now"])
    monkeypatch.setattr(ch, "associated", lambda iface, **kw: None)  # force the status fallback
    recorded_run.reply = lambda argv: completed(0, "bssid=00:11\nwpa_state=COMPLETED\n", "")
    recorded_run.completed = completed
    recorded_run.asked = asked
    return recorded_run


def _calls(rec):
    return [(c.argv, c.kw["timeout"]) for c in rec.calls]


# ── the calls ───────────────────────────────────────────────────────────────────────────────────────
def test_the_association_is_three_verbs_of_the_helper_as_root_each_with_a_deadline(wpa):
    """`_sh` never raises, so a `None` timeout does not error. It removes the deadline from a command
    against a card that may never answer, and the daemon then waits with the radio held."""
    assert ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0) is True
    assert _calls(wpa) == [
        (["sudo", "-n", HELPER, "start", "wlan0"], 30),
        (["sudo", "-n", HELPER, "status", "wlan0"], 8),
        (["sudo", "-n", HELPER, "addr", "wlan0", ch.WPA_ADDR], 10),
    ]
    assert wpa.asked == [HELPER] * 3, "each call asks first if the file is safe to run as root"


def test_the_name_goes_as_hex_and_the_key_as_the_derived_key_both_on_stdin(wpa):
    """/proc shows each argument of each process to every local user. And hex cannot add a line to the
    supplicant config: a line break in a quoted name did."""
    ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0)
    start, *rest = wpa.calls
    psk = ch.wifi_join.derive_psk("ez Share", KEY)
    assert start.kw["input"] == f"657a205368617265\n{psk}\n"
    assert all(c.kw["input"] is None for c in rest)
    assert not any(KEY in a or psk in a for c in wpa.calls for a in c.argv)


@pytest.mark.parametrize("ssid, psk", [("ez Share", "short"), ("", KEY), ("x" * 33, KEY)])
def test_a_name_or_a_key_that_no_network_can_have_starts_nothing(wpa, caplog, ssid, psk):
    assert ch._wpa_up("wlan0", ssid, psk, ch.WPA_ADDR, 1.0) is False
    assert wpa.calls == []
    why = ch.wifi_join.validate_passphrase(ssid, psk)[1]
    assert why in caplog.text and [r.levelname for r in caplog.records] == ["ERROR"]


def test_a_helper_that_the_service_user_can_write_is_never_run_as_root(wpa, monkeypatch, caplog):
    monkeypatch.setattr(ch.helper_path, "grant_warning", lambda path: f"{path} is not root-owned")
    assert ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0) is False
    assert ch._card_wifi("status", "wlan0", timeout=1) == (126, f"{HELPER} is not root-owned")
    assert wpa.calls == []
    assert [r.levelname for r in caplog.records] == ["ERROR"] and "is not root-owned" in caplog.text


# ── the bounded wait ────────────────────────────────────────────────────────────────────────────────
def test_status_needs_both_exit_0_and_the_completed_state(wpa):
    """Either alone is a false positive: `wpa_cli status` exits 0 while it scans."""
    for rc, out in ((0, "wpa_state=SCANNING\n"), (1, "wpa_state=COMPLETED\n")):
        wpa.reply = lambda argv, rc=rc, out=out: wpa.completed(rc if "status" in argv else 0, out, "")
        assert ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0) is False


def test_an_inherited_supplicant_can_still_associate(wpa, caplog):
    """`wpa_supplicant -B` exits non-zero when one already runs on the interface. A failed start must
    not end an association that works, and the log names the code and the last line."""
    wpa.reply = lambda argv: wpa.completed(
        1 if "start" in argv else 0, "wpa_state=COMPLETED\n", "first\nnl80211: deinit ifname=wlan0\n"
    )
    assert ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0) is True
    line = next(r.getMessage() for r in caplog.records if "supplicant start" in r.getMessage())
    assert "rc=1 on wlan0 (nl80211: deinit ifname=wlan0)" in line


def test_a_refused_address_is_no_join_and_the_radio_is_released(wpa, caplog):
    """The function gave True here, and the later message said that the card could not be read."""
    wpa.reply = lambda argv: wpa.completed(
        2 if "addr" in argv else 0, "wpa_state=COMPLETED\n", "first\nRTNETLINK answers: Operation not permitted\n"
    )
    assert ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0) is False
    assert [c.argv[3] for c in wpa.calls] == ["start", "status", "addr", "stop"]
    assert wpa.calls[-1].argv[4] == "wlan0"
    (line,) = [r.getMessage() for r in caplog.records if r.levelname == "ERROR"]
    assert "wlan0 got no address (rc=2, RTNETLINK answers: Operation not permitted)" in line


@pytest.mark.parametrize("said", ["RTNETLINK answers: File exists", "Error: ipv4: Address already assigned."])
def test_an_address_that_is_already_there_is_a_join(wpa, caplog, said):
    """An inherited supplicant can hold the address of the run before it."""
    wpa.reply = lambda argv: wpa.completed(2 if "addr" in argv else 0, "wpa_state=COMPLETED\n", said + "\n")
    assert ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0) is True
    assert [c.argv[3] for c in wpa.calls] == ["start", "status", "addr"]
    assert not [r for r in caplog.records if r.levelname == "ERROR"]


def test_a_start_that_said_nothing_is_reported_as_no_output(wpa, caplog):
    wpa.reply = lambda argv: wpa.completed(1 if "start" in argv else 0, "", "")
    ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 1.0)
    assert "rc=1 on wlan0 (no output)" in caplog.text


def test_a_supplicant_that_never_associates_is_torn_down_after_the_bounded_wait(wpa, caplog):
    """A root supplicant that keeps the radio blocks the next attempt. A caller that passes 0 still gets
    5 s, because a scan takes seconds: polls at t = 0 to 4, and none at 5."""
    wpa.reply = lambda argv: wpa.completed(0, "wpa_state=SCANNING\n", "")
    assert ch._wpa_up("wlan0", "ez Share", KEY, ch.WPA_ADDR, 0.0) is False
    assert [c.argv[3] for c in wpa.calls] == ["start"] + ["status"] * 5 + ["stop"]
    assert wpa.calls[-1].argv[4] == "wlan0"
    assert "did not associate to 'ez Share' within 0s" in caplog.text


# ── the teardown ────────────────────────────────────────────────────────────────────────────────────
def test_the_teardown_is_one_verb_as_root_with_a_deadline_and_quiet(wpa, monkeypatch, caplog):
    """MEASURED on the capture box 2026-11-07: the terminate warned at each daemon start, and the next
    line said that nothing was bound. `_wpa_down` judges the failure itself, so `_sh` stays quiet."""
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [])
    assert ch._wpa_down("wlan9") is True
    wpa.reply = lambda argv: wpa.completed(255, "", "Failed to connect")
    assert ch._wpa_down("wlan9") is False
    assert _calls(wpa) == [(["sudo", "-n", HELPER, "stop", "wlan9"], 30)] * 2
    assert not [r for r in caplog.records if r.levelname == "WARNING"]


@pytest.mark.parametrize("rc", [1, 7, 124, 126, 127])
def test_a_teardown_that_did_not_finish_warns_although_no_supplicant_is_left(wpa, monkeypatch, caplog, rc):
    """Only 255 is the normal "nothing to terminate". A refused, absent or slow helper, and a link that
    stayed up, leave the card joined."""
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [])
    wpa.reply = lambda argv: wpa.completed(rc, "", "the cause")
    with caplog.at_level("INFO"):
        assert ch._wpa_down("wlan9") is False
    assert [(r.levelname, r.getMessage()) for r in caplog.records] == [
        ("WARNING", f"cpap: the teardown of wlan9 did not finish (rc={rc}, the cause)")
    ]


# ── the teardown warning must be TRUE, not merely loud ───────────────────────────────────────────────
# FOLLOWUPS-II §2. `_wpa_down` warns "a supplicant may be left running" whenever `terminate` returns
# non-zero, and that warning exists for a real leak (2026-07-29: `wpa_supplicant -B -i wlp1s0` still
# running after a failed terminate, while the code returned True unconditionally). It must keep firing
# for that.
#
# But measured on the live box 2026-08-05 it also fires when there is nothing to leak: with no control
# socket, `terminate` returns rc=255 "Failed to connect to non-global ctrl_ifname" — the NORMAL state
# once our supplicant has exited — so it warned twice per cycle, forever, about a process that was not
# running. A warning that cries wolf twice an hour is one nobody reads, which is how the original leak
# went unnoticed. So the claim is now verified against /proc before it is made.

_SYSTEM = "/usr/sbin/wpa_supplicant\0-u\0-s\0-O\0DIR=/run/wpa_supplicant\0"
_OURS = "/usr/sbin/wpa_supplicant\0-B\0-i\0wlp1s0\0-c\0/run/x/wpa.conf\0"


def test_the_system_supplicant_is_not_mistaken_for_ours():
    """THE case that would make this warn forever. The vigil box always runs the D-Bus supplicant
    (`-u -s -O DIR=...`, no `-i`), so "is any wpa_supplicant alive?" answers yes on every cycle."""
    assert ch.supplicants_for("wlp1s0", {1870: _SYSTEM}) == []


def test_our_supplicant_for_this_interface_is_found():
    assert ch.supplicants_for("wlp1s0", {1870: _SYSTEM, 4242: _OURS}) == [4242]


def test_a_supplicant_on_a_DIFFERENT_interface_is_not_ours():
    assert ch.supplicants_for("wlan9", {4242: _OURS}) == []


def test_the_interface_must_match_the_ARGUMENT_not_a_substring():
    """An iface name is short enough to appear inside an unrelated path, and this decides whether the
    box shouts about a leak. `-c /run/wlan0/wpa.conf` must not make a wlan0 supplicant out of nothing."""
    decoy = "/usr/sbin/wpa_supplicant\0-B\0-i\0eth9\0-c\0/run/wlan0/wpa.conf\0"
    assert ch.supplicants_for("wlan0", {77: decoy}) == []


def test_a_process_that_merely_mentions_wpa_supplicant_is_not_one():
    """argv[0] is the discriminator; a log tail or an editor holding the name is not a supplicant."""
    tail = "/usr/bin/tail\0-f\0/var/log/wpa_supplicant.log\0-i\0wlp1s0\0"
    assert ch.supplicants_for("wlp1s0", {88: tail}) == []


def test_a_failed_terminate_with_a_LIVE_supplicant_still_warns(monkeypatch, caplog):
    """The 2026-07-29 leak. This must not go quiet — it is the reason the warning exists."""
    monkeypatch.setattr(ch, "_card_wifi", lambda *a, **k: (255, "boom"))
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [4242])
    with caplog.at_level("INFO"):
        ch._wpa_down("wlp1s0")
    text = caplog.text
    assert "STILL RUNNING" in text and "4242" in text, text
    assert any(r.levelname == "WARNING" for r in caplog.records), "a real leak is a WARNING"


def test_a_failed_terminate_with_NO_supplicant_does_not_cry_wolf(monkeypatch, caplog):
    """The live-box case: no control socket, nothing bound to the interface, nothing to terminate."""
    monkeypatch.setattr(ch, "_card_wifi", lambda *a, **k: (255, "Failed to connect to non-global ctrl_ifname: wlp1s0"))
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [])
    with caplog.at_level("INFO"):
        ch._wpa_down("wlp1s0")
    assert "nothing to terminate" in caplog.text, caplog.text
    assert not [r for r in caplog.records if r.levelname == "WARNING"], (
        "no supplicant is bound to the interface — warning about a leak would be false"
    )


def test_the_return_value_still_reports_the_failure(monkeypatch):
    """Quieter is not the same as swallowed. `_wpa_down` used to `return True` unconditionally, which is
    the defect the loud warning replaced; the rc must still reach the caller either way."""
    monkeypatch.setattr(ch, "_card_wifi", lambda *a, **k: (255, "x"))
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [])
    assert ch._wpa_down("wlp1s0") is False


def test_a_process_that_exits_mid_scan_is_skipped_not_fatal(monkeypatch, tmp_path):
    """Reading /proc is inherently racy: a pid listed a microsecond ago may be gone by the open. On a
    box that spawns a helper per cycle this is ordinary, and it must not take down the check that
    decides whether to warn about a leak."""
    real_open = open

    def flaky_open(path, *a, **k):
        if str(path) == "/proc/999/cmdline":
            raise ProcessLookupError("vanished")  # an OSError subclass, as the kernel raises
        if str(path) == "/proc/4242/cmdline":
            return real_open(tmp_path / "ours", "rb")
        raise OSError("not interesting")

    (tmp_path / "ours").write_bytes(b"/usr/sbin/wpa_supplicant\0-B\0-i\0wlp1s0\0")
    monkeypatch.setattr(ch.os, "listdir", lambda p: ["999", "4242", "self", "cpuinfo"])
    monkeypatch.setattr("builtins.open", flaky_open)
    assert ch._live_supplicants("wlp1s0") == [4242], "the survivor is still found"


def test_an_unreadable_proc_claims_NOTHING_rather_than_guessing(monkeypatch):
    """If the check cannot run, it must not manufacture either answer. Returning [] means the caller
    logs "nothing to terminate" — the quiet arm — which is the safe direction: a false "no leak" costs
    a missed line in a journal, a false "LEAK, pid N" sends someone hunting a process that never
    existed and teaches them to distrust the warning."""

    def boom(_p):
        raise PermissionError("no /proc")

    monkeypatch.setattr(ch.os, "listdir", boom)
    assert ch._live_supplicants("wlp1s0") == []


# ── a crashed privilege layer is not a refused one ───────────────────────────────────────────────────
# FOLLOWUPS-II §1. On 2026-07-26 every helper on the live box failed with rc=101 and a Rust panic —
# sudo-rs CRASHING, not refusing. The daemon logged the number and nothing read it, so
# `cpap.state: "error"` sat unexplained for ten days while two correct-but-irrelevant code fixes were
# credited with covering it. The kinds differ in what you DO about them: a crash means the box's sudo
# is broken and retrying cannot help; a refusal is a one-line sudoers fix.

# The line as the journal actually recorded it. Note the PID in parentheses between the thread name and
# "panicked" — the first version of the pattern expected `'main' panicked` and matched no real output.
_PANIC_REAL = "thread 'main' (9270) panicked at src/system/audit.rs:80:14:"


def test_the_live_sudo_crash_is_classified_as_crashed():
    assert ch.helper_failure_kind(101, _PANIC_REAL) == "crashed"


def test_a_panic_without_a_pid_is_still_a_crash():
    """Older rustc omits the parenthesised pid. Both shapes are real."""
    assert ch.helper_failure_kind(101, "thread 'main' panicked at src/lib.rs:1:1") == "crashed"


def test_rc_101_WITHOUT_a_panic_is_not_called_a_crash():
    """`sudo` passes the child's exit code through, so 101 is just a number unless the output says
    otherwise. Claiming a crash from the code alone would be a fabricated diagnosis."""
    assert ch.helper_failure_kind(101, "some tool exited 101 normally") == "failed"


def test_a_sudoers_refusal_is_distinguishable_from_a_crash():
    for out in ("sudo: a password is required", "user vigil is not allowed to execute /usr/sbin/ip"):
        assert ch.helper_failure_kind(1, out) == "refused", out


def test_a_missing_binary_and_a_timeout_have_their_own_kinds():
    assert ch.helper_failure_kind(127, "wpa_cli: command not found") == "missing"
    assert ch.helper_failure_kind(124, "timed out after 10s") == "timeout"


def test_an_ordinary_tool_failure_is_not_over_diagnosed():
    """The wpa teardown's own rc=255 must stay `failed` — inventing a cause for it is how a real crash
    stops standing out."""
    assert ch.helper_failure_kind(255, "Failed to connect to non-global ctrl_ifname: wlp1s0") == "failed"


def test_a_crash_is_logged_at_ERROR_and_names_the_kind(monkeypatch, caplog):
    """The whole point is that it reaches a human differently from the warnings around it."""
    import logging

    class _P:
        returncode, stdout, stderr = 101, "", _PANIC_REAL

    monkeypatch.setattr(ch.proc_util, "run_sudo", lambda *a, **k: _P())
    with caplog.at_level(logging.WARNING):
        rc, _out = ch._sh(["ip", "link"], 5, sudo=True)
    assert rc == 101
    assert any(r.levelname == "ERROR" for r in caplog.records), (
        "a crashed privilege layer must not read as one more warning"
    )
    assert "[crashed]" in caplog.text, caplog.text


def test_an_ordinary_failure_stays_a_WARNING(monkeypatch, caplog):
    import logging

    class _P:
        returncode, stdout, stderr = 255, "", "some failure"

    monkeypatch.setattr(ch.proc_util, "run_sudo", lambda *a, **k: _P())
    with caplog.at_level(logging.WARNING):
        ch._sh(["ip", "link"], 5, sudo=True)
    assert not [r for r in caplog.records if r.levelname == "ERROR"]
    assert "[failed]" in caplog.text, caplog.text


def test_a_127_and_a_not_found_MESSAGE_are_each_enough_on_their_own():
    """`rc == 127 or _NOT_FOUND.search(text)` is a disjunction because the two evidences arrive
    separately: a shell reports 127 with no message of its own, and `sudo` or a container runtime
    reports its own non-zero while the text says the binary is absent. Requiring both would classify
    each of those as an unexplained `failed`, which is the diagnosis this function exists to avoid."""
    assert ch.helper_failure_kind(127, "") == "missing", "the bare exit code alone"
    assert ch.helper_failure_kind(1, "exec: wpa_cli: executable file not found in $PATH") == "missing", "the text alone"
    assert ch.helper_failure_kind(126, "wpa_cli: Permission denied") == "failed", "neither evidence"
