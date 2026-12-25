# tepna-capture — tests/test_shell_surface.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE GAP THIS CLOSES. Python coverage on this tree is 100%, statement AND branch, enforced at
# `--cov-fail-under=100`. That number covers .py files. It says nothing at all about the ~16 shell
# scripts alongside them — including the three that hold NOPASSWD root grants and the two that WRITE
# /etc/sudoers.d. A gate reporting 100% while the most privileged files in the project are outside its
# denominator is the same failure class as the export-inertness claim CLAUDE.md §🔏 abolished: a
# confident number measuring the wrong thing.
#
# So this module does three things:
#   1. every .sh parses (`bash -n`) and carries the SPDX header;
#   2. an EXPLICIT inventory — each script is either owned by a named test module or listed as
#      deliberately untested WITH A REASON. A new script fails this test until it is classified, so the
#      gap can never reappear silently;
#   3. the security invariants of the scripts that cannot be executed in a test (they require root and
#      write to real system paths) are asserted against their SOURCE, which is where those invariants
#      actually live.

import os
import re
import shutil
import signal
import subprocess
import sys

import pytest

import helper_path

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS = os.path.dirname(os.path.abspath(__file__))

# script (repo-relative) -> the test module that exercises it
COVERED = {
    "check.sh": "test_check_script.py",
    "tepna-clock.sh": "test_tepna_clock_sh.py",
    "tepna-restart.sh": "test_tepna_restart_sh.py",
    "tepna-sysfiles.sh": "test_tepna_sysfiles_sh.py",
    "tepna-rssi.sh": "test_tepna_rssi_sh.py",
    "tepna-usbreset.sh": "test_tepna_usbreset_sh.py",
    "tepna-btreset.sh": "test_tepna_btreset_sh.py",
    "tepna-wifi.sh": "test_tepna_wifi_sh.py",
    "tepna-btmon.sh": "test_tepna_btmon_sh.py",
    "tepna-cpap-wifi.sh": "test_tepna_cpap_wifi_sh.py",
    "tepna-update.sh": "test_vigil_update.py",
    "tepna-sniff.sh": "test_tepna_sniff_sh.py",
    "deploy/tepna-fold.sh": "test_fold_unit.py",
    "deploy/enable-fold-timer.sh": "test_fold_unit.py",
    "deploy/enable-night-seal.sh": "test_night_seal_enable.py",
    "deploy/enable-metrics.sh": "test_enable_metrics.py",
    "deploy/tepna-watchdog.sh": "test_tepna_watchdog_sh.py",
    "tepna-report.sh": "test_tepna_report_sh.py",
    "vigil.sh": "test_vigil_sh.py",
    "deploy/sync-apps.sh": "test_deploy_sync_apps.py",
    "deploy/check-system-files.sh": "test_deploy_sync_apps.py",
    "deploy/deploy-vigil.sh": "test_deploy_sync_apps.py",
    "deploy/install-services.sh": "test_deploy_installers_run.py",
    "deploy/expose-monitor.sh": "test_deploy_caddyfile.py",
    "deploy/sse-frames.sh": "test_deploy_sse_frames.py",
    "deploy/enable-cpap-wifi.sh": "test_enable_cpap_wifi.py",
    "deploy/archive-pull.sh": "test_deploy_archive_pull.py",
    "systemd/tepna-usb-autosuspend.sh": "test_usb_autosuspend_unit.py",
    "systemd/tepna-btattach.sh": "test_btattach_unit.py",
    # asserted below, in this module, against their source — see the docstrings for why each cannot run
    "deploy/enable-clock-control.sh": "test_deploy_installers_run.py",
    "deploy/enable-gps-stratum1.sh": "test_gps_stratum1_sh.py",
    "tepna-m10-tune.sh": "test_gps_stratum1_sh.py",
    "deploy/enable-restart-control.sh": "test_deploy_installers_run.py",
    "deploy/fix-web-origin.sh": "test_shell_surface.py",
    "deploy/flash-nrf52840-hci.sh": "test_flash_nrf52840_sh.py",
    "unwedge.sh": "test_shell_surface.py",
    "tools/relevance.sh": "test_relevance_filter.py",
}

# Deliberately untested, each with the reason. Empty today; it exists so that "we chose not to" stays a
# visible, reviewable decision rather than an omission nobody noticed.
UNTESTED: dict[str, str] = {}


# mutmut's generated tree. `tools/mutate.py` copies the whole of capture-host into a scratch `work/`
# dir and mutmut writes `work/mutants/`, a full second copy of the source — including all 24 shell
# scripts. The tests below then walk a GENERATED tree they were never meant to see, and every one of
# the six `_all_scripts()` call sites inherits it.
#
# The symptom is not a shellcheck finding, which is what made it hard to place: the copies are clean,
# so `--severity=style` still exits 0. It is `test_the_shell_inventory_is_complete` that breaks, on
# `unclassified shell script(s): ['mutants/check.sh', 'mutants/deploy/archive-pull.sh', …]` — 24
# scripts that are real, clean, and simply not in COVERED/UNTESTED because they are copies.
#
# Measured 2026-08-31 in a real scratch: the walk saw **48** scripts where the source tree has 24.
# That failure blocks the capture-host mutation gate entirely — the baseline clean run cannot pass, so
# every mutant reports "no budget" and `mutate-diff` REFUSES, which is why `capture.py` has never
# produced a survivor list.
#
# Matched as a PATH SEGMENT, not a substring: a bare `"mutants" in root` would also skip a legitimate
# directory whose name merely contains it.
_GENERATED_DIRS = {"mutants"}


def _all_scripts():
    out = []
    for root, _dirs, files in os.walk(HERE):
        if any(part in root for part in (".venv", "__pycache__", "/tests")):
            continue
        if _GENERATED_DIRS & set(os.path.relpath(root, HERE).split(os.sep)):
            continue
        for f in files:
            if f.endswith(".sh"):
                out.append(os.path.relpath(os.path.join(root, f), HERE))
    return sorted(out)


def _body(rel):
    return open(os.path.join(HERE, rel), encoding="utf-8").read()


# ── 1 · every script parses, and says who owns it ────────────────────────────────────────────────────


def test_every_shell_script_parses():
    """A syntax error in a deploy script is discovered at 3 a.m. on the box otherwise. `-n` reads the
    whole file without running a single command, so this is safe for scripts that would reboot a box."""
    for rel in _all_scripts():
        r = subprocess.run(["bash", "-n", os.path.join(HERE, rel)], capture_output=True, text=True)
        assert r.returncode == 0, f"{rel} does not parse:\n{r.stderr}"


def test_shellcheck_is_clean_at_the_strictest_level():
    """`bash -n` proves a script PARSES. It says nothing about the bugs that parse fine: an unquoted
    expansion that word-splits a path, `A && B || C` read as if-then-else, `ls` output parsed as a
    filename list. shellcheck is the gate for those, at `--severity=style` — the strictest level, clean
    today.

    Suppressions are INLINE with a proof at the line (`# shellcheck disable=SCxxxx` + why), exactly the
    rule `# pragma: no cover` follows in pyproject.toml. Never relax the severity to make this pass.

    Mirrors the workflow's own shellcheck step so a developer sees the failure before CI does. It SKIPS
    when the binary is absent locally, but NOT in CI — `pip install shellcheck-py` is in the workflow,
    so a missing binary there means the install step regressed, and a guard that skips in CI is a guard
    that isn't there."""
    # Look beside the running interpreter FIRST: `pip install shellcheck-py` into a venv puts the binary
    # in that venv's bin/, which is not on PATH unless the venv was activated. Searching PATH alone made
    # this skip for exactly the people who had installed it.
    exe = shutil.which("shellcheck", path=os.path.dirname(sys.executable)) or shutil.which("shellcheck")
    if not exe:
        assert not os.environ.get("CI"), (
            "shellcheck is missing in CI — the workflow installs shellcheck-py; that step has regressed"
        )
        pytest.skip("shellcheck not installed locally (`pip install shellcheck-py`); CI runs it")
    r = subprocess.run(
        [exe, "--severity=style", "--format=gcc", *[os.path.join(HERE, s) for s in _all_scripts()]],
        capture_output=True,
        text=True,
    )
    assert r.returncode == 0, "shellcheck findings:\n" + (r.stdout or r.stderr)


def test_every_shellcheck_suppression_carries_a_proof():
    """A bare `# shellcheck disable=SC2086` is how a lint gate rots into decoration. Same standard the
    coverage pragmas are held to: the reason lives at the line, not in a commit message."""
    for rel in _all_scripts():
        for i, line in enumerate(_body(rel).splitlines(), 1):
            if "shellcheck disable=" not in line:
                continue
            after = line.split("shellcheck disable=", 1)[1]
            reason = after.split("#", 1)[1].strip() if "#" in after else ""
            assert len(reason) > 20, f"{rel}:{i} suppresses a finding without proving why: {line.strip()!r}"


def test_every_shell_script_carries_the_spdx_header():
    """CLAUDE.md §📜: every authored source file carries it. NINE of the deploy scripts did not, because
    nothing had ever looked — the licensing pass swept .js/.css/.html/.py and no gate covered .sh."""
    for rel in _all_scripts():
        assert "SPDX-License-Identifier: Apache-2.0" in _body(rel), f"{rel} has no SPDX header"


def test_the_shell_inventory_is_complete():
    """THE gate. A new .sh must be classified — owned by a test, or untested with a stated reason."""
    found = set(_all_scripts())
    classified = set(COVERED) | set(UNTESTED)
    assert not (found - classified), (
        f"unclassified shell script(s): {sorted(found - classified)} — add a test and list it in "
        f"COVERED, or list it in UNTESTED with the reason. Python coverage will not catch this for you."
    )
    assert not (classified - found), f"stale entries for removed script(s): {sorted(classified - found)}"


def test_the_named_owner_test_exists_and_mentions_the_script():
    for rel, owner in COVERED.items():
        path = os.path.join(TESTS, owner)
        assert os.path.exists(path), f"{rel} names a test module that does not exist: {owner}"
        assert os.path.basename(rel) in open(path, encoding="utf-8").read(), (
            f"{owner} is listed as owning {rel} but never mentions it"
        )


def test_every_untested_entry_states_a_reason():
    for rel, reason in UNTESTED.items():
        assert len(reason) > 30, f"{rel}: 'untested' needs a real reason, got {reason!r}"


# ── 2 · the sudoers installers — root-only, so their invariants are asserted against the source ──────
#
# enable-clock-control.sh / enable-restart-control.sh install /etc/sudoers.d files and root-owned copies
# of the helpers. test_deploy_installers_run.py runs them with every privileged command stubbed. The
# property that makes the GRANT safe is textual and one careless edit from being wrong, so it is read here.

CLOCK_INSTALLER = "deploy/enable-clock-control.sh"
RESTART_INSTALLER = "deploy/enable-restart-control.sh"


def test_the_sudoers_grant_names_the_root_owned_copy_never_the_repo_copy():
    """THE privilege-escalation invariant. This checkout sits on a mount where every file is
    user-writable, so a grant on the in-repo path lets anything running as `vigil` — the unauthenticated
    web API included — rewrite the script and become root without a password."""
    for rel in (CLOCK_INSTALLER, RESTART_INSTALLER):
        body = _body(rel)
        grants = re.findall(r"^\s*\$USER_ ALL=\(root\) NOPASSWD:\s*(\S+)", body, re.M)
        assert grants, f"{rel}: no sudoers grant found — did the file's shape change?"
        for g in grants:
            assert g.startswith("$DST/"), f"{rel}: grant on {g!r} — must be the root-owned $DST copy"
            assert "$SRC" not in g, f"{rel}: grant on the user-writable in-repo copy"


def test_dst_is_the_directory_the_python_resolver_actually_prefers():
    """A cross-language invariant nothing else checks: the installers deploy to a hard-coded $DST, and
    helper_path.resolve() picks the FIRST existing SYSTEM_DIRS entry. If someone reorders SYSTEM_DIRS,
    the shell keeps installing to a path Python no longer prefers and the mismatch is silent — the
    daemon would sudo a different file from the one the grant names."""
    for rel in (CLOCK_INSTALLER, RESTART_INSTALLER):
        m = re.search(r"^DST=(\S+)", _body(rel), re.M)
        assert m, f"{rel}: no DST"
        assert m.group(1) == helper_path.SYSTEM_DIRS[0], (
            f"{rel} installs to {m.group(1)} but helper_path prefers {helper_path.SYSTEM_DIRS[0]}"
        )


def test_the_sudoers_file_is_validated_before_it_is_installed():
    """An invalid /etc/sudoers.d file breaks sudo for EVERY user on the box, including the one who would
    have to fix it. `visudo -cqf` on a temp file first is the difference between a failed script and a
    box you have to boot single-user."""
    for rel in (CLOCK_INSTALLER, RESTART_INSTALLER):
        body = _body(rel)
        assert "visudo -cqf" in body, f"{rel}: sudoers written without validation"
        # The INSTALL line specifically — `/etc/sudoers.d/…` also appears in prose in one of these, and
        # matching that would let a genuinely mis-ordered script pass on the strength of its own comment.
        install = re.search(r"^\s*install\b.*?/etc/sudoers\.d/\S+", body, re.M)
        assert install, f"{rel}: no `install … /etc/sudoers.d/…` line"
        assert body.index("visudo -cqf") < install.start(), (
            f"{rel}: validation must come before the install, or a bad file lands anyway"
        )
        assert "-m 0440" in body, f"{rel}: sudoers.d files must be mode 0440"


def test_the_helpers_are_installed_root_owned_and_not_user_writable():
    for rel in (CLOCK_INSTALLER, RESTART_INSTALLER):
        assert "install -D -o root -g root -m 0755" in _body(rel), f"{rel}: helper not installed root-owned"


def test_no_installer_grants_a_general_purpose_tool():
    """`NOPASSWD: /usr/bin/systemctl` would hand vigil every unit on the box — including masking the
    services that constrain it. The whole reason tepna-restart.sh exists is to avoid exactly that."""
    for rel in (CLOCK_INSTALLER, RESTART_INSTALLER):
        for line in _body(rel).splitlines():
            if "NOPASSWD:" not in line or line.lstrip().startswith("#"):
                continue
            for tool in ("systemctl", "/bin/sh", "/bin/bash", "/usr/bin/python", "ALL"):
                assert tool not in line.split("NOPASSWD:")[1], f"{rel}: broad grant — {line.strip()!r}"


def test_the_two_installers_grant_every_helper_the_code_calls_with_sudo():
    """`tepna-usbreset.sh`, `tepna-btmon.sh` and `tepna-cpap-wifi.sh` had no grant line in any script. A box
    set up from this repository alone could not re-bind a wedged adapter, and nothing said so."""
    granted, installed = [], set()
    for rel in (CLOCK_INSTALLER, RESTART_INSTALLER):
        body = _body(rel)
        granted += re.findall(r"^\$USER_ ALL=\(root\) NOPASSWD: \$DST/(\S+)$", body, re.M)
        row = re.search(r"^(?:for h in |HELPERS=\()([^;)]+)", body, re.M)
        assert row, f"{rel}: no list of the helpers that it installs"
        installed |= set(row.group(1).split())
    assert len(granted) == len(set(granted)), f"a helper is granted two times: {sorted(granted)}"
    assert set(granted) == set(helper_path.SUDO_HELPERS) | {"tepna-sysfiles.sh"}
    assert installed == set(granted), "a grant on a file that the same scripts do not install"


def test_the_two_installers_write_separate_sudoers_files():
    """enable-clock-control.sh writes /etc/sudoers.d/tepna WHOLE. If the restart grant appended to that
    file it would be silently erased the next time the clock installer ran."""
    clock = re.findall(r"/etc/sudoers\.d/\S+", _body(CLOCK_INSTALLER))
    restart = re.findall(r"/etc/sudoers\.d/\S+", _body(RESTART_INSTALLER))
    assert clock and restart
    assert not (set(clock) & set(restart)), f"both installers write {set(clock) & set(restart)}"


# ── 3 · the remaining root-only scripts ──────────────────────────────────────────────────────────────


def test_the_readwritepaths_dropin_tolerates_absent_paths():
    """`ReadWritePaths=` without the `-` prefix makes systemd REFUSE TO START the unit when a listed path
    does not exist on this box — turning a permissions fix into a dead capture daemon."""
    body = _body(CLOCK_INSTALLER)
    m = re.search(r"^ReadWritePaths=(.+)$", body, re.M)
    assert m, "no ReadWritePaths line"
    for path in m.group(1).split():
        assert path.startswith("-/"), f"{path} must be `-` prefixed to tolerate absence"
    assert "/run/chrony" in m.group(1), (
        "chronyc creates its REPLY socket there; without it `chronyc reload sources` cannot reach chronyd"
    )


def test_fix_web_origin_validates_a_candidate_before_replacing_the_live_config():
    """Regression, fixed 2026-08-01: it used to `cat > /etc/caddy/Caddyfile` and validate afterwards, so
    an invalid config left the box unable to reload while the script claimed it had reverted. Same bug
    expose-monitor.sh's header records fixing; this file kept it."""
    body = _body("deploy/fix-web-origin.sh")
    assert "cat > /etc/caddy/Caddyfile" not in body, "the live config must never be the compose target"
    assert re.search(r'cat > "\$TMP"', body), "compose to a temp file"
    validate = body.index('caddy validate --config "$TMP"')
    install = body.index("/etc/caddy/Caddyfile", validate)
    assert validate < install, "validate the candidate BEFORE it becomes the live config"


def test_fix_web_origin_and_the_committed_caddyfile_agree_on_pinning_one_origin():
    """Per-origin localStorage: reaching the box by IP one day and by name the next splits a subject's
    longitudinal history in half, and a DHCP change orphans the IP-keyed half permanently."""
    body = _body("deploy/fix-web-origin.sh")
    assert "redir http://vigil.local{uri} permanent" in body, "the bare IP must redirect, not serve"
    assert "root * /srv/tepna/app" in body


def _web_origin(
    tmp_path,
    *,
    mktemp="echo {tmp}",
    install_rc=0,
    reload_rc=0,
    restart_rc=0,
    state="active",
    by_name="200",
    by_ip="301",
):
    """Run fix-web-origin.sh with every privileged command stubbed. `id` says root, `caddy` accepts.
    `curl` answers `by_name` for the request that carries the pinned Host header, `by_ip` otherwise."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    log = tmp_path / "calls.log"
    log.write_text("")
    stubs = {
        "id": "echo 0\n",
        "mktemp": mktemp.format(tmp=tmp_path / "cand") + "\n",
        "caddy": "exit 0\n",
        "install": f"exit {install_rc}\n",
        "systemctl": f'case "$1" in reload) exit {reload_rc};; restart) exit {restart_rc};; is-active) echo {state};; esac\n',
        "curl": f'case "$*" in *Host:*) echo {by_name};; *) echo {by_ip};; esac\n',
        "sleep": "exit 0\n",
    }
    for name, body in stubs.items():
        f = bin_dir / name
        f.write_text(f'#!/bin/sh\necho "{name} $*" >> "{log}"\n' + body)
        f.chmod(0o755)
    env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"}
    r = subprocess.run(
        ["bash", os.path.join(HERE, "deploy/fix-web-origin.sh")], capture_output=True, text=True, env=env
    )
    return r, log.read_text()


def test_fix_web_origin_installs_and_reloads_when_every_step_succeeds(tmp_path):
    r, calls = _web_origin(tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "✓ Caddyfile valid — installed" in r.stdout
    # the STUB received the live path: no real install can have run
    assert f"install -o root -g root -m 0644 {tmp_path / 'cand'} /etc/caddy/Caddyfile" in calls
    assert "systemctl reload caddy" in calls


def test_fix_web_origin_names_a_failed_install_and_never_reloads(tmp_path):
    """A failed `install` used to print "installed" and reload the old config."""
    r, calls = _web_origin(tmp_path, install_rc=1)
    assert r.returncode == 1
    assert "install failed — not reloading" in r.stdout
    assert "installed\n" not in r.stdout
    assert "systemctl" not in calls


def test_fix_web_origin_names_a_failed_mktemp_and_validates_nothing(tmp_path):
    r, calls = _web_origin(tmp_path, mktemp="exit 1")
    assert r.returncode == 1
    assert "mktemp failed" in r.stdout
    assert "caddy" not in calls and "install" not in calls


def test_fix_web_origin_names_a_candidate_it_could_not_write(tmp_path):
    r, calls = _web_origin(tmp_path, mktemp="echo {tmp}/no-such-dir/cand")
    assert r.returncode == 1
    assert "could not write" in r.stdout
    assert "caddy" not in calls and "install" not in calls


def test_fix_web_origin_falls_back_to_a_restart_when_the_reload_fails(tmp_path):
    r, calls = _web_origin(tmp_path, reload_rc=1)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "systemctl reload caddy" in calls and "systemctl restart caddy" in calls


def test_fix_web_origin_exits_1_when_the_reload_and_the_restart_both_fail(tmp_path):
    """Tern HXT-31: a failed restart used to fall through to the probes and exit 0."""
    r, calls = _web_origin(tmp_path, reload_rc=1, restart_rc=1)
    assert r.returncode == 1
    assert "reload and restart both failed" in r.stdout
    assert "curl" not in calls, "a config that is not live has nothing to probe"


def test_fix_web_origin_exits_0_only_when_caddy_is_active_and_both_origins_answer(tmp_path):
    r, _ = _web_origin(tmp_path)
    assert r.returncode == 0
    assert "  caddy: active\n  by name: HTTP 200\n  by IP  : HTTP 301 (loopback" in r.stdout
    assert "✗" not in r.stdout


def test_fix_web_origin_names_each_probe_that_answered_wrong_and_exits_1(tmp_path):
    """Tern HXT-31: a probe that answered wrong used to print its code and exit 0."""
    cases = [
        ({"state": "failed"}, ["caddy is not active"]),
        ({"by_name": "000"}, ["the pinned name did not answer 200"]),
        ({"by_ip": "200"}, ["the bare IP did not redirect"]),
        (
            {"state": "inactive", "by_name": "502", "by_ip": "000"},
            ["caddy is not active", "the pinned name did not answer 200", "the bare IP did not redirect"],
        ),
    ]
    for i, (kw, named) in enumerate(cases):
        r, _ = _web_origin(tmp_path / str(i), **kw)
        assert r.returncode == 1, kw
        assert [ln.strip()[2:] for ln in r.stdout.splitlines() if "✗" in ln] == [
            n + (" (expected 301)" if "redirect" in n else "") for n in named
        ], kw


def _unwedge(tmp_path, *, args=("AA:BB:CC:DD:E0:10",), stop_rc=0, hci_fail="", scan="exit 0", probe_rc=0, start_rc=0):
    """Run the whole of unwedge.sh with every privileged command stubbed: `sudo` runs its argument, the
    adapters, the service and the venv python are stubs. The stub for `bluetoothctl` logs no argument,
    so no ring address reaches the log or a failure message."""
    tmp_path.mkdir(parents=True, exist_ok=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    log = tmp_path / "calls.log"
    log.write_text("")
    stubs = {
        "sudo": '"$@"\n',
        "systemctl": f'case "$1" in stop) exit {stop_rc};; start) exit {start_rc};; esac\n',
        "hciconfig": f'[ "$*" = "{hci_fail}" ] && exit 1\nexit 0\n',
        "sleep": "exit 0\n",
        "timeout": f"exit {probe_rc}\n",
        "py": f'case "$1" in */scan.py) {scan};; esac\nexit 0\n',
    }
    for name, body in stubs.items():
        f = bin_dir / name
        f.write_text(f'#!/bin/sh\necho "{name} $*" >> "{log}"\n' + body)
        f.chmod(0o755)
    bt = bin_dir / "bluetoothctl"
    bt.write_text(f'#!/bin/sh\necho "bluetoothctl $1" >> "{log}"\nexit 1\n')
    bt.chmod(0o755)
    env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "TEPNA_PYTHON": str(bin_dir / "py")}
    # THE CHILD STARTS WITH SIGINT AT ITS DEFAULT. A gate launched with `&` (CLAUDE.md §4c) runs with
    # SIGINT and SIGQUIT ignored, and bash cannot trap a signal that was ignored at its entry. The
    # signal test then read exit 0 under the detached gate and passed in a terminal.
    r = subprocess.run(
        ["bash", os.path.join(HERE, "unwedge.sh"), *args],
        capture_output=True,
        text=True,
        env=env,
        preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL),
    )
    return r, log.read_text().splitlines()


def _names(calls):
    return [c.split()[0] + " " + c.split()[1] for c in calls if not c.startswith(("sudo ", "sleep "))]


def test_unwedge_runs_every_step_and_restores_recording_once(tmp_path):
    r, calls = _unwedge(tmp_path)
    assert r.returncode == 0, r.stderr
    assert r.stdout.splitlines()[-2:] == ["[done] result: /tmp/rprobe.json", "[restore] restarting tepna-capture"]
    assert _names(calls) == [
        "systemctl stop",
        "bluetoothctl disconnect",
        "bluetoothctl remove",
        *["hciconfig hci0", "hciconfig hci1"] * 2,
        "py " + "/tmp/scan.py",
        "timeout 120",
        "systemctl start",
    ]


def test_unwedge_refuses_without_a_ring_address_and_never_stops_recording(tmp_path):
    """The address is an argument. A refused run must leave the capture service alone, so no step runs."""
    for i, args in enumerate(((), ("",), ("ring",), ("AA:BB:CC:DD:E0",), ("AA:BB:CC:DD:E0:10:11",))):
        r, calls = _unwedge(tmp_path / str(i), args=args)
        assert (r.returncode, r.stdout, calls) == (2, "", []), args
        assert r.stderr.startswith("usage: unwedge.sh <ring address>"), args


def test_unwedge_names_a_failed_probe_and_exits_with_its_status(tmp_path):
    """A failed or timed-out probe used to print "[done] result:" over an earlier run's file."""
    for rc in (1, 124):
        r, calls = _unwedge(tmp_path / str(rc), probe_rc=rc)
        assert r.returncode == rc
        assert r.stdout.splitlines()[-2:] == [
            f"[done] probe failed (rc {rc}) — /tmp/rprobe.json may be from an earlier run",
            "[restore] restarting tepna-capture",
        ]
        assert _names(calls)[-1] == "systemctl start"


def test_unwedge_stops_at_a_failed_step_names_it_and_still_restores(tmp_path):
    """Tern HXT-31: the stop, the adapter cycle and the scan were unchecked, so a failed step ran on
    into the probe, and the output never named which step failed."""
    cases = [
        ({"stop_rc": 5}, 5, "[fail] [1/5] stop: 'sudo systemctl stop tepna-capture' exited 5", "systemctl stop"),
        (
            {"hci_fail": "hci1 down"},
            1,
            "[fail] [3/5] adapter cycle: 'sudo hciconfig hci1 down' exited 1",
            "hciconfig hci1",
        ),
        ({"hci_fail": "hci0 up"}, 1, "[fail] [3/5] adapter cycle: 'sudo hciconfig hci0 up' exited 1", "hciconfig hci0"),
        ({"scan": "exit 3"}, 3, "[fail] [4/5] scan: '" + "{py} /tmp/scan.py' exited 3", "py /tmp/scan.py"),
    ]
    for i, (kw, rc, line, last) in enumerate(cases):
        r, calls = _unwedge(tmp_path / str(i), **kw)
        assert r.returncode == rc, kw
        assert r.stdout.splitlines()[-2:] == [
            line.format(py=tmp_path / str(i) / "bin" / "py"),
            "[restore] restarting tepna-capture",
        ], kw
        names = _names(calls)
        assert names[-2:] == [last, "systemctl start"], kw
        assert "timeout 120" not in names, kw


def test_unwedge_exits_non_zero_when_the_restore_itself_fails(tmp_path):
    """Tern HXT-31: a failed restart left the box not recording, and the script still exited 0."""
    r, _ = _unwedge(tmp_path / "ok", start_rc=1)
    assert r.returncode == 1
    assert r.stdout.splitlines()[-1] == "[restore] FAILED: tepna-capture did not restart. The box is NOT recording"
    r, _ = _unwedge(tmp_path / "probe", start_rc=1, probe_rc=124)
    assert r.returncode == 124, "the probe's own status survives a failed restore"
    assert "NOT recording" in r.stdout


def test_unwedge_on_a_signal_restores_once_and_runs_no_later_step(tmp_path):
    """Tern HXT-31: `trap restore EXIT INT TERM` restored on ^C and then RETURNED into the script, so
    the probe ran with recording back up, and the EXIT trap restored a second time."""
    for sig, rc in (("INT", 130), ("TERM", 143)):
        r, calls = _unwedge(tmp_path / sig, scan=f"kill -{sig} $PPID")
        assert r.returncode == rc, sig
        assert r.stdout.count("[restore] restarting tepna-capture") == 1, sig
        assert "[5/5]" not in r.stdout, sig
        assert _names(calls)[-2:] == ["py /tmp/scan.py", "systemctl start"], sig


def test_the_nrf_flasher_pins_the_board_we_actually_own():
    """Getting BOARD wrong flashes cleanly and then dies silently: the Raytac part has no DC/DC
    inductors, so an image built for the Nordic dongle collapses the rail before USB comes up. There is
    no error message anywhere — it cost an afternoon on 2026-07-26."""
    body = _body("deploy/flash-nrf52840-hci.sh")
    assert 'BOARD="${BOARD:-raytac_mdbt50q_cx_40_dongle/nrf52840}"' in body
    assert "nrf52840dongle" in body, "the wrong-board warning must name the trap it is warning about"


def test_unwedge_arms_the_restore_trap_before_it_stops_recording():
    """`unwedge.sh` stops the capture service to free the O2Ring's BLE link, so the ONE thing it must
    never do is exit without starting it again — a silent failure that costs a whole night of data and
    looks exactly like the ring having gone flat.

    The ordering is the real invariant, not the presence of a restart. A `trap` armed AFTER the stop
    leaves a window where a crash, a `^C` at the password prompt, or a failed adapter cycle strands the
    box not recording; armed before, every exit path restores it. Asserted against source because the
    script needs real root, a real service and a real radio, so it cannot be executed here.
    """
    body = _body("unwedge.sh")
    stop = body.index("systemctl stop tepna-capture")
    # One trap per line: EXIT restores, and INT and TERM EXIT the script so the EXIT trap restores once
    # (Tern HXT-31). A restore armed on INT itself returned into the next step.
    for trap in ("trap restore EXIT\n", "trap 'exit 130' INT\n", "trap 'exit 143' TERM\n"):
        assert body.index(trap) < stop, f"arm {trap.strip()!r} BEFORE stopping the service, not after"
    assert "systemctl start tepna-capture" in body, "the trap has to actually restart it"
