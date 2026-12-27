# tepna-capture — tests/test_deploy_installers_run.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The three root installers, RUN with every command that changes a host stubbed.

deploy/enable-clock-control.sh, deploy/enable-restart-control.sh and deploy/install-services.sh need root
and write units, helpers and sudoers grants. Until 2026-12 only their source was read, so nobody saw that a
restart during a recording was possible, or that a failed step printed a tick and gave exit 0.

`id` says root and `install` only writes its call to a log. A stub that is absent would act as this user, so
the module skips for the real root."""

import os
import re
import shutil
import subprocess

import pytest

import helper_path

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLOCK = os.path.join(HERE, "deploy", "enable-clock-control.sh")
RESTART = os.path.join(HERE, "deploy", "enable-restart-control.sh")
SERVICES = os.path.join(HERE, "deploy", "install-services.sh")

pytestmark = pytest.mark.skipif(os.geteuid() == 0, reason="as root an absent stub would touch this computer")


class Box:
    """A made-up box. `fail` holds shell `case` patterns over the whole call line; a match exits 1."""

    def __init__(self, tmp_path, *, fail=(), active="active", guard=0):
        self.tmp = tmp_path
        self.log = tmp_path / "calls.log"
        self.log.write_text("")
        self.grant = tmp_path / "grant"
        self.etc = tmp_path / "etc-systemd"
        self.bin = tmp_path / "bin"
        self.bin.mkdir()
        self.src = tmp_path / "src"
        self.src.mkdir()
        for h in (*helper_path.SUDO_HELPERS, "tepna-sysfiles.sh"):
            (self.src / h).write_text("#!/bin/sh\n")
        stubs = {
            "id": "echo 0",
            "install": f'case "$*" in *sudoers.d*) for a in "$@"; do case "$a" in {tmp_path}/*) cat "$a" > "{self.grant}" ;; esac; done ;; esac',
            "systemctl": f'case "$1" in is-active) echo {active}; [ {active} = active ] ;; esac',
            "sudo": f'case "$*" in *seal_guard.py*) exit {guard} ;; esac',
            **dict.fromkeys(("visudo", "apt-get", "curl", "journalctl", "sleep", "stat", "chown", "ufw"), ":"),
            "getent": f"echo vigil:x:1000:1000::{tmp_path / 'home'}:/bin/sh",
        }
        for name, body in stubs.items():
            f = self.bin / name
            fails = "".join(f'case "{name} $*" in {p}) exit 1 ;; esac\n' for p in fail)
            f.write_text(f'#!/bin/sh\necho "{name} $*" >> "{self.log}"\n{fails}{body}\n')
            f.chmod(0o755)
        self.env = {
            **os.environ,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "TMPDIR": str(tmp_path),
            "TEPNA_SRC": str(self.src),
            "TEPNA_ETC_SYSTEMD": str(self.etc),
        }

    @property
    def calls(self):
        return self.log.read_text().splitlines()

    def changed(self):
        """The calls that change the box."""
        return [c for c in self.calls if c.startswith(("install ", "systemctl ", "visudo ", "apt-get "))]


def _clock(box, *args):
    return subprocess.run(["bash", CLOCK, *args], capture_output=True, text=True, env=box.env)


def _restart(box):
    return subprocess.run(["bash", RESTART], capture_output=True, text=True, env=box.env)


# ── enable-clock-control.sh ───────────────────────────────────────────────────────────────────────


def test_the_clock_installer_asks_the_guard_as_the_service_user_before_it_changes_anything(tmp_path):
    box = Box(tmp_path)
    r = _clock(box)
    assert r.returncode == 0, r.stdout + r.stderr
    calls = box.calls
    guard = f"sudo -u vigil {box.src}/.venv/bin/python {box.src}/deploy/seal_guard.py /srv/tepna/captures 15 {box.src}/config.yaml"
    assert calls.index(guard) < calls.index(box.changed()[0])
    assert calls.count("systemctl restart tepna-capture") == 1
    assert calls.index("systemctl daemon-reload") < calls.index("systemctl restart tepna-capture")
    dropin = (box.etc / "tepna-capture.service.d" / "clock-control.conf").read_text()
    assert "\nNoNewPrivileges=no\n" in dropin
    assert (
        "\nReadWritePaths=-/etc/chrony -/etc/systemd/timesyncd.conf.d -/run/chrony -/var/lib/tepna-uplink\n" in dropin
    )
    folder = "install -d -o root -g root -m 0700 /var/lib/tepna-uplink"
    assert calls.index(guard) < calls.index(folder) < calls.index("systemctl restart tepna-capture")
    assert "sudo -u vigil rm -f /srv/tepna/run/tepna-uplink.conf" in calls, "it can hold a key, and root does not"
    assert "unit           : active / " in r.stdout
    assert "✗" not in r.stdout


@pytest.mark.parametrize("fail, said", [((), "yes"), (("*-n?-l*",), "no (check /etc/sudoers.d/tepna)")])
def test_the_clock_installer_asks_sudo_about_the_grant_and_runs_no_helper(tmp_path, fail, said):
    """It called the verb `status`, which the helper does not have, so a grant that works read "no"."""
    box = Box(tmp_path, fail=fail)
    r = _clock(box)
    assert f"sudo -n works  : {said}\n" in r.stdout, r.stdout + r.stderr
    helper = [c for c in box.calls if "tepna-clock.sh" in c and "sudo -n" in c]
    assert len(helper) == 1 and re.search(r"sudo -n -l \S+/tepna-clock\.sh$", helper[0]), helper


def test_no_folder_for_the_uplink_is_exit_1_before_the_restart(tmp_path):
    box = Box(tmp_path, fail=["*install*tepna-uplink"])
    r = _clock(box)
    assert r.returncode == 1 and "✗ could not make /var/lib/tepna-uplink" in r.stdout
    assert not box.etc.exists() and not [c for c in box.calls if c.startswith("systemctl")]


def test_an_old_uplink_config_that_stays_is_named(tmp_path):
    box = Box(tmp_path, fail=["*rm*tepna-uplink.conf"])
    r = _clock(box)
    assert r.returncode == 0
    assert "⚠ could not remove /srv/tepna/run/tepna-uplink.conf: it can hold a Wi-Fi key" in r.stdout


@pytest.mark.parametrize("rc", [4, 3, 2, 1, 127])
def test_the_clock_installer_refuses_a_recording_and_a_state_it_cannot_read(tmp_path, rc):
    box = Box(tmp_path, guard=rc)
    r = _clock(box)
    assert r.returncode == 5, r.stdout
    assert "Nothing was changed" in r.stdout
    assert (f"could not prove that the box is quiet (exit {rc})" in r.stdout) is (rc != 4)
    assert box.changed() == [] and not box.etc.exists()


def test_one_flag_goes_on_during_a_recording_and_says_what_it_costs(tmp_path):
    box = Box(tmp_path, guard=4)
    r = _clock(box, "--during-recording")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "the guard gave exit 4, and --during-recording goes on" in r.stdout
    assert "systemctl restart tepna-capture" in box.calls


def test_an_unknown_flag_of_the_clock_installer_is_refused_first(tmp_path):
    box = Box(tmp_path)
    r = _clock(box, "--force")
    assert r.returncode == 2 and "usage: " in r.stdout and "--during-recording" in r.stdout
    assert box.calls == []


@pytest.mark.parametrize("kw", [{"active": "failed"}, {"fail": ["*restart*tepna-capture"]}])
def test_a_daemon_that_is_not_active_after_the_restart_is_exit_1(tmp_path, kw):
    box = Box(tmp_path, **kw)
    r = _clock(box)
    assert r.returncode == 1, r.stdout
    assert "THE BOX IS NOT RECORDING" in r.stdout
    assert not any(c.startswith("curl ") for c in box.calls), "a daemon that is down has nothing to verify"


@pytest.mark.parametrize(
    "fail,said",
    [
        ("install*tepna-rssi.sh", "could not install /usr/local/lib/tepna/tepna-rssi.sh"),
        ("visudo*", "sudoers syntax INVALID"),
        ("install*sudoers.d*", "could not install the grant"),
        ("*daemon-reload", "daemon-reload failed"),
    ],
)
def test_a_failed_step_of_the_clock_installer_stops_before_the_restart(tmp_path, fail, said):
    box = Box(tmp_path, fail=[fail])
    r = _clock(box)
    assert r.returncode == 1 and said in r.stdout, r.stdout
    assert "systemctl restart tepna-capture" not in box.calls


def test_a_dropin_that_could_not_be_written_stops_before_the_restart(tmp_path):
    box = Box(tmp_path)
    box.etc.write_text("a file, not a folder\n")
    r = _clock(box)
    assert r.returncode == 1 and "could not write" in r.stdout
    assert "systemctl restart tepna-capture" not in box.calls


# ── enable-restart-control.sh ─────────────────────────────────────────────────────────────────────

RESTART_HELPERS = [
    "tepna-restart.sh",
    "tepna-sysfiles.sh",
    "tepna-usbreset.sh",
    "tepna-btmon.sh",
    "tepna-cpap-wifi.sh",
]


def test_the_restart_installer_installs_and_grants_each_of_its_helpers(tmp_path):
    box = Box(tmp_path)
    r = _restart(box)
    assert r.returncode == 0, r.stdout + r.stderr
    dst = helper_path.SYSTEM_DIRS[0]
    assert box.changed()[:5] == [f"install -D -o root -g root -m 0755 {box.src}/{h} {dst}/{h}" for h in RESTART_HELPERS]
    rules = [ln for ln in box.grant.read_text().splitlines() if not ln.startswith("#")]
    assert rules == [f"vigil ALL=(root) NOPASSWD: {dst}/{h}" for h in RESTART_HELPERS]


def test_an_absent_helper_stops_the_restart_installer_before_it_installs_one(tmp_path):
    for i, h in enumerate(RESTART_HELPERS):
        d = tmp_path / str(i)
        d.mkdir()
        box = Box(d)
        (box.src / h).unlink()
        r = _restart(box)
        assert r.returncode == 1 and f"{h} missing" in r.stdout, h
        assert box.changed() == [], h


@pytest.mark.parametrize(
    "fail,said",
    [
        ("install*tepna-btmon.sh", "could not install /usr/local/lib/tepna/tepna-btmon.sh"),
        ("visudo*", "sudoers syntax INVALID"),
        ("install*sudoers.d*", "could not install the grant"),
    ],
)
def test_a_failed_step_of_the_restart_installer_is_exit_1(tmp_path, fail, said):
    box = Box(tmp_path, fail=[fail])
    r = _restart(box)
    assert r.returncode == 1 and said in r.stdout
    assert "installed and syntax-valid" not in r.stdout


# ── install-services.sh ───────────────────────────────────────────────────────────────────────────


def _services(box, *, sync="exit 0", without=()):
    """Run a COPY, so that the sync-apps.sh beside it is a stub and no bundle is served."""
    app = box.tmp / "capture-host"
    (app / "deploy").mkdir(parents=True)
    shutil.copytree(os.path.join(HERE, "systemd"), app / "systemd")
    for name in without:
        (app / "systemd" / name).unlink()
    script = shutil.copy(SERVICES, app / "deploy")
    shutil.copy(os.path.join(HERE, "deploy", "tepna-capture.service"), app / "deploy")
    (app / "deploy" / "sync-apps.sh").write_text(f"{sync}\n")
    assert os.path.basename(script) == "install-services.sh"
    return subprocess.run(["bash", script], capture_output=True, text=True, env=box.env)


def _crosses(r):
    return [ln.strip()[2:] for ln in r.stdout.splitlines() if "✗" in ln]


def _ticks(r):
    return [ln.strip()[2:] for ln in r.stdout.splitlines() if "✓" in ln]


TIMERS = [
    "tepna-fold.timer",
    "tepna-stitch31.timer",
    "tepna-seal-audit.timer",
    "tepna-nights.timer",
    "tepna-update.timer",
    "tepna-sniff.timer",
]


def test_an_install_in_which_every_step_works_is_exit_0(tmp_path):
    box = Box(tmp_path)
    r = _services(box)
    assert r.returncode == 0, r.stdout + r.stderr
    assert _crosses(r) == []
    for t in TIMERS:
        assert f"systemctl enable --now {t}" in box.calls, t
        for unit in (t, t.replace(".timer", ".service")):
            assert f"/etc/systemd/system/{unit}" in "\n".join(box.calls), unit
    started = [c for c in box.calls if "enable --now" in c]
    assert not [c for c in started if "pending" in c or "radioclock" in c], "those two stay the owner's decision"
    assert "result" in r.stdout and "http://vigil.local/" in r.stdout


@pytest.mark.parametrize(
    "fail,cross,tick",
    [
        ("*enable*tepna-fold.timer", "fold timer NOT enabled", "fold timer enabled"),
        ("*enable*tepna-stitch31.timer", "31-day timer NOT enabled", "31-day timer enabled"),
        ("*enable*tepna-seal-audit.timer", "seal-audit timer NOT enabled", "seal-audit timer enabled"),
        ("install*tepna-fold.service", "fold timer NOT enabled", "fold timer enabled"),
        ("install*tepna-stitch31.timer", "31-day timer NOT enabled", "31-day timer enabled"),
        ("install*0750*/seal-audit", "seal-audit timer NOT enabled", "seal-audit timer enabled"),
        ("*enable*tepna-nights.timer", "nights timer NOT enabled", "nights timer enabled"),
        ("install*0755*/run", "nights timer NOT enabled", "nights timer enabled"),
        ("*enable*tepna-update.timer", "tepna-update.timer failed to enable", "tepna-update.timer"),
        ("install*tepna-update.service", "tepna-update.timer failed to enable", "tepna-update.timer"),
        ("*enable*tepna-sniff.timer", "tepna-sniff.timer failed to enable", "tepna-sniff.timer"),
        ("install*tepna-sniff.timer", "tepna-sniff.timer failed to enable", "tepna-sniff.timer"),
        ("install*pending.timer", "tepna-update-pending units NOT installed", "tepna-update-pending"),
        ("install*radioclock*", "tepna-radioclock.service NOT installed", "tepna-radioclock"),
        ("install*report.timer", "tepna-report units NOT installed", "tepna-report"),
        ("install*avahi-name*", "tepna-avahi-name enable failed", "tepna-avahi-name"),
        ("*enable*avahi-name*", "tepna-avahi-name enable failed", "tepna-avahi-name"),
        ("apt-get*avahi*", "avahi install failed", "avahi-daemon"),
        ("apt-get*caddy", "caddy not in apt — install it, then run expose-monitor.sh", "caddy"),
        ("*enable*tepna-capture", "could not enable tepna-capture", None),
        ("install*tepna-capture.service", "could not install tepna-capture.service", None),
    ],
)
def test_a_failed_step_gets_a_cross_no_tick_and_the_rest_still_runs(tmp_path, fail, cross, tick):
    box = Box(tmp_path, fail=[fail])
    r = _services(box)
    assert r.returncode == 1, r.stdout
    assert _crosses(r) == [cross, "1 step(s) FAILED — read each ✗ above. The other steps are done."]
    if tick:
        assert not [t for t in _ticks(r) if t.startswith(tick)], fail
    assert "5/5  result" in r.stdout


def test_each_failure_counts(tmp_path):
    box = Box(tmp_path, fail=["*daemon-reload"])
    r = _services(box, sync="exit 3")
    assert r.returncode == 1
    crosses = _crosses(r)
    assert "bundle sync failed" in crosses and "daemon-reload failed" in crosses
    assert crosses[-1].startswith(f"{len(crosses) - 1} step(s) FAILED")
    assert len(crosses) == 12, crosses
    assert not [c for c in box.calls if "enable --now" in c and ".timer" in c], "a unit file nobody re-read"


def test_a_daemon_and_a_web_server_that_are_not_active_are_two_failures(tmp_path):
    box = Box(tmp_path, active="inactive")
    r = _services(box)
    assert r.returncode == 1
    assert _crosses(r) == [
        "NOT active:",
        "caddy not active",
        "2 step(s) FAILED — read each ✗ above. The other steps are done.",
    ]


def test_an_absent_optional_unit_is_a_warning_and_an_absent_required_one_a_failure(tmp_path):
    for i, (name, rc, said) in enumerate(
        (
            ("tepna-fold.timer", 0, "⚠ fold unit absent"),
            ("tepna-stitch31.service", 0, "⚠ 31-day unit absent"),
            ("tepna-nights.timer", 0, "⚠ nights unit absent"),
            ("tepna-seal-audit.timer", 0, "⚠ seal-audit unit absent"),
            ("tepna-update.timer", 1, "✗ updater units missing"),
            ("tepna-update-pending.service", 1, "✗ patient-restart units missing"),
            ("tepna-radioclock.service", 1, "✗ radio-clock unit missing"),
            ("tepna-sniff.service", 1, "✗ sniff units missing"),
            ("tepna-report.timer", 1, "✗ report units missing"),
            ("tepna-avahi-name.service", 1, "✗ tepna-avahi-name.service not found"),
        )
    ):
        d = tmp_path / str(i)
        d.mkdir()
        r = _services(Box(d), without=[name])
        assert (r.returncode, said in r.stdout) == (rc, True), (name, r.stdout)
