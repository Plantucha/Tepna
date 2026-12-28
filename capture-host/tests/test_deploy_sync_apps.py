# tepna-capture — tests/test_deploy_sync_apps.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The served bundles must be the gated bundles.

`/srv/tepna/app` is a COPY of the repo's `*.html`, not a symlink and not a checkout — and until
2026-07-26 nothing refreshed it. `deploy-vigil.sh` created the directory, `install-services.sh` only
counted what was in it, and the bundles had been copied by hand once. On that date the served
`PpgDex.html` was a full day behind the repo and ELEVEN bundles had never been copied at all.

A stale bundle is the worst kind of wrong because nothing about it looks wrong: the phone loads an
app that opens, renders and computes — with last week's DSP. Worse, every provenance gate in this
suite operates on the REPO copy, so GATE A can be green on a `manifestHash` that is not the code
being served.
"""

import json
import os
import re
import shutil
import subprocess

import pytest

from tests._srcscan import split_segment, until_anchor

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(HERE, "deploy", "sync-apps.sh")


def _run(src, dest, *args):
    return subprocess.run(
        ["bash", SH, *args],
        capture_output=True,
        text=True,
        env={**os.environ, "TEPNA_SRC": str(src), "TEPNA_APP_DIR": str(dest)},
    )


def _src(tmp_path, names=("A.html", "B.html"), clutter=True):
    """A mini repo in the REAL shape: each served app is an owned bundle with a
    `provenance/<App>.json` fragment beside it.

    The fixture used to be a directory of arbitrary `*.html`, which is exactly the assumption
    CAPTURE-HOST-DEEP-AUDIT §C7 is about — `bundles=("$SRC"/*.html)` selected on EXTENSION, so it swept
    up 11 unbundled `*.src.html` editing sources and ~30 analysis harnesses and served them with none
    of their `.js`/`.css` siblings. A fixture that contains nothing but valid bundles cannot express
    that, so it now carries the clutter the real root has."""
    d = tmp_path / "repo"
    (d / "provenance").mkdir(parents=True)
    for i, n in enumerate(names):
        (d / n).write_text(f"bundle {n} v1\n" + "x" * (10 + i))
        (d / "provenance" / (n[:-5] + ".json")).write_text('{"bundle": "%s"}' % n)
    (d / "provenance" / "_meta.json").write_text("{}")
    (d / "provenance" / "index.json").write_text('{"apps": []}')
    if clutter:
        # Present in the root, MUST NOT be served: an editing source (needs its .js siblings) and an
        # analysis harness (needs the whole module set).
        (d / "A.src.html").write_text('<script src="a-dsp.js"></script>\n')
        (d / "Dex-Test-Suite.html").write_text('<script src="tests/dex-tests.js"></script>\n')
    return d


def test_a_fresh_destination_gets_every_bundle(tmp_path):
    src = _src(tmp_path)
    dest = tmp_path / "app"
    r = _run(src, dest)
    assert r.returncode == 0, r.stdout + r.stderr
    assert (dest / "A.html").read_text() == (src / "A.html").read_text()
    assert "2 added" in r.stdout


def test_a_stale_bundle_is_refreshed(tmp_path):
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    (src / "A.html").write_text("bundle A.html v2 — a DSP changed\n")
    r = _run(src, dest)
    assert r.returncode == 0
    assert (dest / "A.html").read_text() == (src / "A.html").read_text()
    assert "1 refreshed" in r.stdout


def test_check_goes_RED_on_a_stale_bundle(tmp_path):
    """A verifier that cannot fail is not a verifier — and the exit code is the part CI reads."""
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    (src / "A.html").write_text("moved on\n")
    r = _run(src, dest, "--check")
    assert r.returncode == 1, f"stale bundle must exit non-zero, got {r.returncode}\n{r.stdout}"
    assert "STALE" in r.stdout


def test_check_goes_RED_on_a_missing_bundle(tmp_path):
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    os.remove(dest / "B.html")
    r = _run(src, dest, "--check")
    assert r.returncode == 1
    assert "MISSING" in r.stdout


def test_check_is_GREEN_when_the_served_set_matches(tmp_path):
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    r = _run(src, dest, "--check")
    assert r.returncode == 0, r.stdout


def test_check_does_not_write(tmp_path):
    """--check must be observation only, or a CI run silently repairs what it was asked to detect."""
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    (src / "A.html").write_text("moved on\n")
    before = (dest / "A.html").read_text()
    _run(src, dest, "--check")
    assert (dest / "A.html").read_text() == before, "--check modified the destination"


# ── the deletion the script deliberately does not do ──────────────────────────────────────────
def test_a_file_the_repo_does_not_have_is_reported_and_LEFT(tmp_path):
    """A deploy script that prunes a directory it does not fully own is one rename away from removing
    something an operator put there on purpose. Reporting is enough to notice."""
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    (dest / "OperatorNote.html").write_text("mine")
    r = _run(src, dest)
    assert (dest / "OperatorNote.html").exists(), "the script must never delete"
    assert "extra (left alone)" in r.stdout


def test_an_extra_file_alone_does_not_fail_the_check(tmp_path):
    """Extras are reported, not a failure — otherwise --check reds on a directory that is correct."""
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    (dest / "OperatorNote.html").write_text("mine")
    assert _run(src, dest, "--check").returncode == 0


def test_an_empty_or_wrong_source_fails_loudly(tmp_path):
    """Pointing at the wrong directory must not silently 'sync' zero bundles and report success."""
    empty = tmp_path / "empty"
    empty.mkdir()
    r = _run(empty, tmp_path / "app")
    assert r.returncode == 1
    assert "no provenance/<App>.json fragments" in r.stdout


# ── the wiring ────────────────────────────────────────────────────────────────────────────────
def test_the_deploy_actually_calls_it():
    """The script only helps if the deploy runs it; that is the whole gap being closed."""
    body = open(os.path.join(HERE, "deploy", "deploy-vigil.sh"), encoding="utf-8").read()
    assert "sync-apps.sh" in body


def test_install_services_no_longer_writes_its_own_caddyfile():
    """It had drifted: no /monitor route, no /captures, and a bare `encode gzip` with no match block —
    re-running it would have deleted the monitor and restored the SSE gzip stall. One config, one
    owner (expose-monitor.sh)."""
    body = open(os.path.join(HERE, "deploy", "install-services.sh"), encoding="utf-8").read()
    assert "cat > /etc/caddy/Caddyfile" not in body, "install-services.sh must not own the web config"
    assert "expose-monitor.sh" in body, "it must point at the tool that does"


# ══ /etc DRIFT (2026-07-26) ═══════════════════════════════════════════════════════════════════
# Same rot as the served bundles, one directory over. On that date the installed udev rule was two
# fixes behind the repo and a hot-plugged adapter spent the evening with autosuspend live — while
# `systemctl status` was green, because the file was present and only its CONTENT was stale.
#
# It is a CHECKER, not a fixer, and that distinction WAS load-bearing while two copies of the unit
# existed:
#     systemd/tepna-capture.service : User=tepna  ReadWritePaths=/srv/tepna          <- installed by nobody
#     deploy/tepna-capture.service  : User=vigil  ReadWritePaths=/srv/tepna /opt/…   <- the installed one
# `id tepna` on the box: no such user. Syncing the FIRST would have left capture unable to start and
# revoked the write access webmon needs for config.yaml.
#
# RESOLVED 2026-08-05: `systemd/tepna-capture.service` is DELETED and its unique documentation merged
# into the deploy/ copy. It had to be — `ambiguous()` correctly refuses to go green while two different
# files share a name, so on the live box the gate exited 1 on EVERY run with every row reading ✓. A gate
# that cannot be green is a gate that gets ignored, which is this suite's own recurring failure class.
# The fixtures below still build two copies on purpose: they exercise `ambiguous()` itself.
CHK = os.path.join(HERE, "deploy", "check-system-files.sh")


def _chk(src, systemd, udev, *args, networkd=None):
    env = {**os.environ, "TEPNA_SRC": str(src), "TEPNA_ETC_SYSTEMD": str(systemd), "TEPNA_ETC_UDEV": str(udev)}
    # The networkd destination is redirected for the same reason as the other two: an install that
    # writes into a tmpdir must never touch the developer's own /etc (§E6).
    env["TEPNA_ETC_NETWORKD"] = str(networkd if networkd is not None else systemd)
    # Same §E6 reasoning for the privileged helper dir: /usr/local/lib/tepna holds the root-owned copies
    # that carry the NOPASSWD sudoers grants, so a redirected run must never be able to write the real one.
    env["TEPNA_LIB_DIR"] = str(systemd.parent / "lib-tepna")
    # And needrestart's drop-in dir, for the same reason: a redirected run that wrote the real
    # /etc/needrestart/conf.d would change how the DEVELOPER's box treats every apt upgrade.
    env["TEPNA_ETC_NEEDRESTART"] = str(systemd.parent / "etc-needrestart")
    return subprocess.run(["bash", CHK, *args], capture_output=True, text=True, env=env)


OPTIONAL = ("tepna-btattach@.service", "tepna-seal-audit.service", "tepna-seal-audit.timer")


def _finish_tree(host, systemd, udev):
    """The OPTIONAL units are in the repo and not on this box. Each installed file gets the mode that a
    deploy gives it: the umask of the person who runs the suite decides otherwise."""
    for u in OPTIONAL:
        (host / "systemd" / u).write_text(f"[Unit]\nDescription={u}\n")
    for d, mode in ((systemd, 0o644), (udev, 0o644), (systemd.parent / "etc-needrestart", 0o644)):
        for f in d.rglob("*"):
            if f.is_file():
                f.chmod(mode)
    for f in (systemd.parent / "lib-tepna").iterdir():
        f.chmod(0o755)


def _tree(tmp_path, capture_user_repo="tepna", capture_user_etc="tepna"):
    src = tmp_path / "capture-host" / "systemd"
    src.mkdir(parents=True)
    (tmp_path / "capture-host" / "deploy").mkdir(parents=True)
    systemd = tmp_path / "etc-systemd"
    systemd.mkdir()
    udev = tmp_path / "etc-udev"
    udev.mkdir()
    (src / "99-tepna-btdongle.rules").write_text('ACTION=="add", ATTR{idVendor}=="2357"\n')
    (src / "99-tepna-hidraw.rules").write_text('SUBSYSTEM=="hidraw", ATTRS{idVendor}=="1915"\n')
    (src / "tepna-usb-autosuspend.service").write_text("[Service]\nType=oneshot\n")
    unit = "[Service]\nUser={u}\nGroup={u}\nReadWritePaths=/srv/tepna\nExecStart=/x\n"
    # deploy/ is the installed source (see the script header); systemd/ no longer participates.
    (tmp_path / "capture-host" / "deploy" / "tepna-capture.service").write_text(unit.format(u=capture_user_repo))
    (udev / "99-tepna-btdongle.rules").write_text('ACTION=="add", ATTR{idVendor}=="2357"\n')
    (udev / "99-tepna-hidraw.rules").write_text('SUBSYSTEM=="hidraw", ATTRS{idVendor}=="1915"\n')
    # The btattach hotplug pair, in sync. The rule is flat; the drop-in's installed path is NESTED
    # (…/tepna-btattach@.service.d/bind-to-tty.conf), which a flat fixture would never exercise, and
    # `install -D` is what makes that directory.
    hot = 'ACTION!="remove", SUBSYSTEM=="tty", KERNEL=="ttyACM*"\n'
    (src / "99-tepna-btattach-hotplug.rules").write_text(hot)
    (udev / "99-tepna-btattach-hotplug.rules").write_text(hot)
    dropin = "[Unit]\nBindsTo=dev-tepnabt-%i.device\n"
    (src / "tepna-btattach-bind-to-tty.conf").write_text(dropin)
    (systemd / "tepna-btattach@.service.d").mkdir()
    (systemd / "tepna-btattach@.service.d" / "bind-to-tty.conf").write_text(dropin)
    (systemd / "tepna-usb-autosuspend.service").write_text("[Service]\nType=oneshot\n")
    (systemd / "tepna-capture.service").write_text(unit.format(u=capture_user_etc))
    # The needrestart drop-in. Its repo name and its installed name DIFFER on purpose, because the
    # installed one needs the ordering prefix conf.d gives it, so a fixture writing one name twice
    # would never exercise that mapping.
    nr = tmp_path / "etc-needrestart"
    nr.mkdir()
    nrbody = "$nrconf{override_rc}{qr(^tepna-capture)} = 0;\n1;\n"
    (tmp_path / "capture-host" / "deploy" / "needrestart-tepna-capture.conf").write_text(nrbody)
    (nr / "50-tepna-capture.conf").write_text(nrbody)
    # The four privileged NOPASSWD helpers (helper_path.SYSTEM_DIRS[0]). Added to the manifest 2026-08-04
    # after the live box was found running a STALE root-owned tepna-clock.sh and tepna-restart.sh, with
    # tepna-usbreset.sh never installed at all — drift in the most privileged files on the box, invisible
    # because they were not on this list.
    for u in (
        "tepna-update.service",
        "tepna-update.timer",
        "tepna-sniff.service",
        "tepna-sniff.timer",
        "tepna-update-pending.service",
        "tepna-update-pending.timer",
        "tepna-radioclock.service",
        "tepna-fold.service",
        "tepna-fold.timer",
        "tepna-stitch31.service",
        "tepna-stitch31.timer",
        "tepna-nights.service",
        "tepna-nights.timer",
        "tepna-avahi-name.service",
    ):
        (src / u).write_text(f"[Unit]\nDescription={u}\n")
        (systemd / u).write_text(f"[Unit]\nDescription={u}\n")
    lib = tmp_path / "lib-tepna"
    lib.mkdir()
    for h in (
        "tepna-clock.sh",
        "tepna-restart.sh",
        "tepna-rssi.sh",
        "tepna-usbreset.sh",
        "tepna-btreset.sh",
        "tepna-btmon.sh",
        "tepna-cpap-wifi.sh",
        "tepna-wifi.sh",
        "tepna-sysfiles.sh",
    ):
        body = f"#!/usr/bin/env bash\n# {h}\n"
        (tmp_path / "capture-host" / h).write_text(body)
        (lib / h).write_text(body)
    _finish_tree(tmp_path / "capture-host", systemd, udev)
    return tmp_path / "capture-host", systemd, udev


def test_a_matching_tree_is_green(tmp_path):
    src, sd, ud = _tree(tmp_path)
    r = _chk(src, sd, ud)
    assert r.returncode == 0, r.stdout
    assert "0 drifted" in r.stdout


def test_a_stale_managed_file_goes_RED(tmp_path):
    """THE regression: the installed udev rule two fixes behind, with nothing saying so."""
    src, sd, ud = _tree(tmp_path)
    (ud / "99-tepna-btdongle.rules").write_text('ACTION=="add", ATTR{idVendor}=="2357"\n# old\n')
    r = _chk(src, sd, ud)
    assert r.returncode == 1
    assert "STALE" in r.stdout


def test_a_User_difference_in_etc_is_now_REAL_drift(tmp_path):
    """This used to be normalised away as "site keys". It is drift: the installed unit no longer
    matches the committed one, and the whole reason to look is to find out when that happens."""
    src, sd, ud = _tree(tmp_path, capture_user_repo="vigil", capture_user_etc="tepna")
    r = _chk(src, sd, ud)
    assert r.returncode == 1
    assert "STALE" in r.stdout


def test_install_writes_the_unit_from_the_deploy_copy(tmp_path):
    """The old rule was "never write this file", because the only repo copy named a user the box does
    not have. The deploy/ copy names the RIGHT user and is what /etc already holds, so installing it is
    correct — and refusing to would leave the one file most worth keeping current permanently stale."""
    src, sd, ud = _tree(tmp_path, capture_user_repo="vigil", capture_user_etc="tepna")
    _chk(src, sd, ud, "--install")
    assert (sd / "tepna-capture.service").read_text() == (src / "deploy" / "tepna-capture.service").read_text()


def test_install_does_replace_a_stale_managed_file(tmp_path):
    src, sd, ud = _tree(tmp_path)
    (ud / "99-tepna-btdongle.rules").write_text("stale\n")
    _chk(src, sd, ud, "--install")
    assert (ud / "99-tepna-btdongle.rules").read_text() == (src / "systemd" / "99-tepna-btdongle.rules").read_text()


def test_a_file_missing_from_etc_is_drift_not_a_crash(tmp_path):
    src, sd, ud = _tree(tmp_path)
    os.remove(sd / "tepna-usb-autosuspend.service")
    r = _chk(src, sd, ud)
    assert r.returncode == 1
    assert "NOT INSTALLED" in r.stdout


# == TWO OPPOSITE REMEDIES BEHIND ONE COUNT (2026-11-10) =============================================
# Row `2026-11-10-the-system-files-check-counts-two-opposite-remedies-as-one`. A source absent from the
# repo and a file absent from the box each incremented `missing` and `drifted`, so the ONE machine line
# a scheduler records was byte-identical for the two. Their remedies are opposite: `--install` writes
# the box-absent file from the repo, and nothing this script runs restores a repo source somebody
# deleted or renamed. The human table already said which one it was; the JSON did not, and the JSON is
# what `nightqc.system_file_drift` keeps. Same family as the `managedDrifted`/`superseded` split beside
# it, and the same remedy: publish both halves so neither reading is available.


def _counts(src, sd, ud):
    """The counts the scheduler records, plus the exit code. `--json` must be the FIRST argument."""
    r = _chk(src, sd, ud, "--json")
    return json.loads(r.stdout.strip().splitlines()[-1]), r.returncode


def test_a_matching_tree_publishes_both_absence_halves_at_zero(tmp_path):
    src, sd, ud = _tree(tmp_path)
    got, rc = _counts(src, sd, ud)
    assert rc == 0
    assert got["missing"] == 0 and got["sourceAbsent"] == 0 and got["notInstalled"] == 0


def test_an_absent_REPO_source_and_an_absent_BOX_file_publish_DIFFERENT_counts(tmp_path):
    """THE defect. Both states carry `missing: 1, drifted: 1`, so the halves are what tells them apart,
    and only one of the two has a remedy this script can run."""
    src, sd, ud = _tree(tmp_path)
    os.remove(src / "systemd" / "99-tepna-btdongle.rules")
    repo_absent, rc_repo = _counts(src, sd, ud)

    src2, sd2, ud2 = _tree(tmp_path / "b")
    os.remove(ud2 / "99-tepna-btdongle.rules")
    box_absent, rc_box = _counts(src2, sd2, ud2)

    assert rc_repo == 1 and rc_box == 1, "both are drift"
    assert repo_absent["missing"] == box_absent["missing"] == 1
    assert repo_absent["drifted"] == box_absent["drifted"] == 1
    assert (repo_absent["sourceAbsent"], repo_absent["notInstalled"]) == (1, 0)
    assert (box_absent["sourceAbsent"], box_absent["notInstalled"]) == (0, 1)
    assert repo_absent != box_absent, "one line for two opposite remedies was the defect"


def test_the_two_absence_halves_SUM_to_missing(tmp_path):
    """The arithmetic a consumer may rely on, pinned the way `managedDrifted + superseded` is."""
    src, sd, ud = _tree(tmp_path)
    os.remove(src / "systemd" / "99-tepna-btdongle.rules")
    os.remove(sd / "tepna-usb-autosuspend.service")
    got, rc = _counts(src, sd, ud)
    assert rc == 1
    assert (got["sourceAbsent"], got["notInstalled"]) == (1, 1)
    assert got["sourceAbsent"] + got["notInstalled"] == got["missing"] == 2


def test_install_clears_the_box_absent_half_and_NOT_the_repo_absent_half(tmp_path):
    """Why the two counts have to differ: one run of the remedy moves exactly one of them, and the
    other holds the gate red forever. A red that no action clears stops being read."""
    src, sd, ud = _tree(tmp_path)
    os.remove(src / "systemd" / "99-tepna-btdongle.rules")
    os.remove(sd / "tepna-usb-autosuspend.service")
    _chk(src, sd, ud, "--install")
    got, rc = _counts(src, sd, ud)
    assert rc == 1, "the absent source still holds it red"
    assert (got["sourceAbsent"], got["notInstalled"]) == (1, 0)


def test_the_human_summary_NAMES_a_repo_absent_source(tmp_path):
    """The table row says `MISSING FROM REPO`, and the summary line is the one line an operator reads
    out of a timer log. Until it named this class, the summary sent them to run `--install`."""
    src, sd, ud = _tree(tmp_path)
    os.remove(src / "systemd" / "99-tepna-btdongle.rules")
    r = _chk(src, sd, ud)
    assert r.returncode == 1
    assert "ABSENT FROM THE REPO" in r.stdout, r.stdout
    assert "1 drifted" in r.stdout


# ══ THE UPGRADE RESTARTED THE DAEMON tepna-update.sh HAD JUST REFUSED TO RESTART (2026-10-28) ═════
# Row `2026-10-28-an-apt-upgrade-restarts-the-daemon-through-a-held-night`. needrestart runs after each
# unattended upgrade and held no rule for the capture unit, so it issued the restart the updater's own
# interlock exists to prevent. That is 16 dpkg runs over 12 mornings, and 4 of 10 night-ending stops.
# One MANAGED file carries the remedy, which makes it the same kind of thing as a stale udev rule: the
# checker that already runs on every updater tick finds it, and the same helper installs it.


def test_the_needrestart_exclusion_is_a_managed_file_like_any_other(tmp_path):
    """An absent exclusion reads as drift, and `--install` writes it under its DESTINATION name."""
    src, sd, ud = _tree(tmp_path)
    dest = tmp_path / "etc-needrestart" / "50-tepna-capture.conf"
    os.remove(dest)
    r = _chk(src, sd, ud)
    assert r.returncode == 1
    assert "NOT INSTALLED" in r.stdout
    _chk(src, sd, ud, "--install")
    assert dest.read_text() == (src / "deploy" / "needrestart-tepna-capture.conf").read_text()


def test_the_exclusion_sets_ONE_KEY_and_never_assigns_the_whole_hash():
    """`$nrconf{override_rc} = {...}` in a drop-in DROPS the distro's own entries, because needrestart
    parses conf.d after its own config and a drop-in may override what that config already set. Every
    upgrade would then restart dbus, the display managers and the networking units. That box is worse
    than the one this rule fixes, and no line anywhere would report it.

    The regex is a PREFIX for the opposite failure. needrestart's own entries read `qr(^dbus)`, and a
    rule anchored on `.service` matches nothing when the name arrives without that suffix. That miss
    stays silent: the upgrade restarts the daemon, and no line says a rule meant to stop it.

    The trailing `1;` is the `do`-a-file convention. The assignment itself evaluates to 0, so a caller
    reading the return value calls a well-parsed file a failure."""
    conf = os.path.join(HERE, "deploy", "needrestart-tepna-capture.conf")
    body = open(conf, encoding="utf-8").read()
    code = [ln for ln in body.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    assert code == ["$nrconf{override_rc}{qr(^tepna-capture)} = 0;", "1;"]


def test_the_exclusion_parses_as_perl_and_sets_the_key_to_zero(tmp_path):
    """A syntax error in this fragment breaks needrestart for the WHOLE box, not for this unit alone.
    needrestart `do`es the file from its own config, so one bad line takes every other unit's restart
    decision with it. The box installs the file by mechanism on the next updater tick, which is why the
    parse belongs here rather than after a deploy."""
    if shutil.which("perl") is None:
        pytest.skip("perl is absent, and needrestart's parser IS perl — nothing was examined")
    conf = os.path.join(HERE, "deploy", "needrestart-tepna-capture.conf")
    probe = tmp_path / "probe.pl"
    probe.write_text(
        "our %nrconf;\n"
        # `$@`, never the return value, for the reason the fragment's own trailing `1;` records.
        f"do '{conf}';\n"
        "die $@ if $@;\n"
        "my @k = keys %{$nrconf{override_rc}};\n"
        "die 'want exactly one key, got ' . scalar(@k) unless @k == 1;\n"
        "die 'the key is not 0' if $nrconf{override_rc}{$k[0]};\n"
        'print "ok $k[0]\\n";\n'
    )
    r = subprocess.run(["perl", str(probe)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert "tepna-capture" in r.stdout


def test_the_sysfiles_helper_forwards_the_needrestart_seam():
    """The helper installs from a clone as root. A seam it drops is a seamed run writing the REAL
    /etc/needrestart/conf.d, which is the §E6 class this suite already carries for three other dirs."""
    body = open(os.path.join(HERE, "tepna-sysfiles.sh"), encoding="utf-8").read()
    assert "TEPNA_ETC_NEEDRESTART" in body


def test_the_needrestart_default_is_the_real_host_path():
    """With no seam the script must target the host path, or the box is checked against nothing."""
    body = open(CHK, encoding="utf-8").read()
    assert 'ETC_NEEDRESTART="${TEPNA_ETC_NEEDRESTART:-/etc/needrestart/conf.d}"' in body


def test_the_deploy_runs_the_check():
    body = open(os.path.join(HERE, "deploy", "deploy-vigil.sh"), encoding="utf-8").read()
    assert "check-system-files.sh" in body


def test_the_deploy_installs_no_udev_rule_of_its_own():
    """Two owners for one udev rule is how the LOSING copy survived (found 2026-11-07, board #4252).

    Step 2c installs the tracked systemd/99-tepna-btdongle.rules. Step 5 then wrote its own copy as
    50-tepna-btdongle.rules, the prefix the tracked file's header says loses to Ubuntu's
    60-autosuspend.rules — and step 2c ran under `|| true`, so a failed install left the losing file
    as the only rule on the box and the dongle autosuspended again. That is the exact condition that
    cost about 110 minutes of capture on 2026-07-23."""
    body = open(os.path.join(HERE, "deploy", "deploy-vigil.sh"), encoding="utf-8").read()
    assert "tee /etc/udev/rules.d/" not in body, (
        "deploy-vigil.sh must not write a udev rule — check-system-files.sh installs the tracked one"
    )
    tracked = set(os.listdir(os.path.join(HERE, "systemd")))
    for name in sorted(set(re.findall(r"/etc/udev/rules\.d/(\S+\.rules)", body))):
        if name in tracked:
            continue
        assert f"rm -f /etc/udev/rules.d/{name}" in body, (
            f"deploy-vigil.sh names {name}, which the repo does not track. It may only DELETE such a "
            f"file, never install one."
        )


def test_the_deploy_swallows_no_failed_etc_install():
    """`|| true` on step 2c turned a failed /etc install into a silent success, which is what let a
    stale or losing udev rule stand with the deploy reporting nothing."""
    lines = open(os.path.join(HERE, "deploy", "deploy-vigil.sh"), encoding="utf-8").read().splitlines()
    hit = [i for i, ln in enumerate(lines) if "check-system-files.sh" in ln and "--install" in ln]
    assert len(hit) == 1, f"expected one /etc install call, found {len(hit)}"
    call = "\n".join(lines[hit[0] : hit[0] + 4])
    assert "|| true" not in call, "a failed /etc install must be reported, not swallowed"
    assert "FAILED" in call, "the failure branch must say so loudly"


# ══ THE CHECKER WAS WATCHING THE WRONG FILE (2026-07-26, same day it shipped) ══════════════════════
# It compared `systemd/tepna-capture.service` and reported "✓ same but for site keys". The box installs
# `deploy/tepna-capture.service` — a DIFFERENT file that is byte-identical to /etc. The site-key
# normalisation papered over `User=tepna` vs `User=vigil` between two SOURCES, and comment-stripping hid
# the rest, so the green said nothing about the file anyone actually runs.
#
# Two files with one name is the condition that produced it, so that condition is now itself the alarm.
def _tree_two_sources(tmp_path, deploy_body, systemd_body, etc_body):
    src = tmp_path / "capture-host"
    (src / "systemd").mkdir(parents=True)
    (src / "deploy").mkdir(parents=True)
    systemd = tmp_path / "etc-systemd"
    systemd.mkdir()
    udev = tmp_path / "etc-udev"
    udev.mkdir()
    (src / "systemd" / "99-tepna-btdongle.rules").write_text("rule\n")
    (udev / "99-tepna-btdongle.rules").write_text("rule\n")
    (src / "systemd" / "99-tepna-hidraw.rules").write_text("hidraw rule\n")
    (udev / "99-tepna-hidraw.rules").write_text("hidraw rule\n")
    # The btattach hotplug pair, in sync — this fixture is about AMBIGUOUS SOURCES, so these two must
    # not be the thing that reds it.
    (src / "systemd" / "99-tepna-btattach-hotplug.rules").write_text("hotplug rule\n")
    (udev / "99-tepna-btattach-hotplug.rules").write_text("hotplug rule\n")
    (src / "systemd" / "tepna-btattach-bind-to-tty.conf").write_text("drop-in\n")
    (systemd / "tepna-btattach@.service.d").mkdir()
    (systemd / "tepna-btattach@.service.d" / "bind-to-tty.conf").write_text("drop-in\n")
    (src / "systemd" / "tepna-usb-autosuspend.service").write_text("unit\n")
    (systemd / "tepna-usb-autosuspend.service").write_text("unit\n")
    (src / "deploy" / "tepna-capture.service").write_text(deploy_body)
    (src / "systemd" / "tepna-capture.service").write_text(systemd_body)
    (systemd / "tepna-capture.service").write_text(etc_body)
    # In sync, for the reason the helpers below are: this fixture is about AMBIGUOUS SOURCES.
    nr = tmp_path / "etc-needrestart"
    nr.mkdir()
    nrbody = "$nrconf{override_rc}{qr(^tepna-capture)} = 0;\n1;\n"
    (src / "deploy" / "needrestart-tepna-capture.conf").write_text(nrbody)
    (nr / "50-tepna-capture.conf").write_text(nrbody)
    # The privileged helpers, in sync — this fixture is about AMBIGUOUS SOURCES, so they must not be
    # the thing that reds it.
    for u in (
        "tepna-update.service",
        "tepna-update.timer",
        "tepna-sniff.service",
        "tepna-sniff.timer",
        "tepna-update-pending.service",
        "tepna-update-pending.timer",
        "tepna-radioclock.service",
        "tepna-fold.service",
        "tepna-fold.timer",
        "tepna-stitch31.service",
        "tepna-stitch31.timer",
        "tepna-nights.service",
        "tepna-nights.timer",
        "tepna-avahi-name.service",
    ):
        (src / "systemd" / u).write_text(f"[Unit]\nDescription={u}\n")
        (systemd / u).write_text(f"[Unit]\nDescription={u}\n")
    lib = tmp_path / "lib-tepna"
    lib.mkdir()
    for h in (
        "tepna-clock.sh",
        "tepna-restart.sh",
        "tepna-rssi.sh",
        "tepna-usbreset.sh",
        "tepna-btreset.sh",
        "tepna-btmon.sh",
        "tepna-cpap-wifi.sh",
        "tepna-wifi.sh",
        "tepna-sysfiles.sh",
    ):
        body = f"#!/usr/bin/env bash\n# {h}\n"
        (src / h).write_text(body)
        (lib / h).write_text(body)
    _finish_tree(src, systemd, udev)
    return src, systemd, udev


UNIT_V = "[Service]\nUser=vigil\nExecStart=/x\n"
UNIT_T = "[Service]\nUser=tepna\nExecStart=/x\n"


def test_the_installed_file_is_the_one_compared(tmp_path):
    """/etc matches deploy/ byte-for-byte; systemd/ differs. That must read as IN SYNC."""
    src, sd, ud = _tree_two_sources(tmp_path, UNIT_V, UNIT_T, UNIT_V)
    r = _chk(src, sd, ud)
    assert "in sync" in r.stdout, r.stdout


def test_a_second_differing_copy_is_reported_as_AMBIGUOUS(tmp_path):
    """THE regression: two files named tepna-capture.service, one installed, one watched."""
    src, sd, ud = _tree_two_sources(tmp_path, UNIT_V, UNIT_T, UNIT_V)
    r = _chk(src, sd, ud)
    assert "AMBIGUOUS SOURCE" in r.stdout, r.stdout
    assert r.returncode == 1, "an ambiguous source must be non-zero even when /etc matches"


def test_no_ambiguity_when_the_copies_agree(tmp_path):
    """One name, two paths, identical bytes — nothing to choose between, so no alarm."""
    src, sd, ud = _tree_two_sources(tmp_path, UNIT_V, UNIT_V, UNIT_V)
    r = _chk(src, sd, ud)
    assert "AMBIGUOUS" not in r.stdout, r.stdout
    assert r.returncode == 0, r.stdout


def test_a_stale_privileged_helper_goes_RED(tmp_path):
    """THE 2026-08-04 finding, reproduced. The live box was running a root-owned tepna-clock.sh eight
    days older than its own checkout, and tepna-restart.sh likewise — invisible because the four
    NOPASSWD helpers were not on this script's manifest.

    It matters more than ordinary drift: `helper_path.SYSTEM_DIRS[0]` is `/usr/local/lib/tepna`, checked
    BEFORE the in-repo copy, so the stale privileged file is the one that actually runs under sudo. A
    fixed helper can sit in the checkout indefinitely while the box keeps executing the old one."""
    src, sd, ud = _tree(tmp_path)
    (tmp_path / "lib-tepna" / "tepna-clock.sh").write_text("#!/usr/bin/env bash\n# EIGHT DAYS OLD\n")
    r = _chk(src, sd, ud)
    assert r.returncode == 1, r.stdout
    assert "STALE" in r.stdout and "tepna-clock.sh" in r.stdout, r.stdout


def test_the_four_privileged_helpers_are_installed_EXECUTABLE(tmp_path):
    """The defect #914 shipped, and the reason the mode column exists.

    #914 correctly put the four NOPASSWD helpers on the manifest — but both install sites still forced
    `install -m 0644`. Those helpers are reached as `sudo -n /usr/local/lib/tepna/<x>.sh …`, so a 0644
    copy is not merely untidy, it is UNRUNNABLE: every scoped grant breaks, including tepna-restart.sh,
    the one that lets a deploy finish itself without an interactive password.

    That made `--install` strictly worse than the drift it repairs, and it was newly reachable, because
    before #914 these files were not managed and --install never touched them. The mode is per-file
    manifest data now; this test is the thing that would have caught it."""
    src, sd, ud = _tree(tmp_path)
    lib = tmp_path / "lib-tepna"
    for h in (
        "tepna-clock.sh",
        "tepna-restart.sh",
        "tepna-rssi.sh",
        "tepna-usbreset.sh",
        "tepna-btreset.sh",
        "tepna-btmon.sh",
        "tepna-cpap-wifi.sh",
        "tepna-wifi.sh",
        "tepna-sysfiles.sh",
    ):
        (lib / h).unlink()
    # --install still exits 1 after repairing (it reports the drift it found), so the MODE is the
    # assertion here, not the status.
    _chk(src, sd, ud, "--install")
    for h in (
        "tepna-clock.sh",
        "tepna-restart.sh",
        "tepna-rssi.sh",
        "tepna-usbreset.sh",
        "tepna-btreset.sh",
        "tepna-btmon.sh",
        "tepna-cpap-wifi.sh",
        "tepna-wifi.sh",
        "tepna-sysfiles.sh",
    ):
        assert os.access(lib / h, os.X_OK), f"{h} installed non-executable — every sudoers grant on it is dead"


def test_the_mode_is_per_file_and_not_globally_0755(tmp_path):
    """The mode column has to be DATA, not a second hardcoded constant. Flipping `install -m 0644` to
    `-m 0755` would pass the test above while making three /etc config files world-executable — trading
    one wrong global mode for another. A unit file is not a program."""
    src, sd, ud = _tree(tmp_path)
    (sd / "tepna-capture.service").unlink()
    (ud / "99-tepna-btdongle.rules").unlink()
    _chk(src, sd, ud, "--install")
    for f in (sd / "tepna-capture.service", ud / "99-tepna-btdongle.rules"):
        assert not os.access(f, os.X_OK), f"{f.name} installed executable — the mode is hardcoded, not per-file"


def test_a_file_counted_as_drift_is_never_ALSO_reported_in_sync(tmp_path):
    """Observed on the live box, 2026-08-04: `--install` printed "3 managed, 1 drifted, 1 AMBIGUOUS"
    and exited 1 while EVERY ROW of the table read `✓ in sync`. There was nothing to point at.

    An ambiguous source (the same filename resolvable from two roots) is counted into `drift` and does
    force exit 1, so the row must not claim to be in sync. The bytes matching is a narrower statement
    than the file being fine, and the row now says exactly that much and marks the rest."""
    # deploy/ (the installed source) matches /etc byte-for-byte, so the CONTENT really is in sync —
    # while systemd/ holds a different twin of the same filename, which is the ambiguity. Exactly the
    # combination that produced the all-green table on the box.
    src, sd, ud = _tree_two_sources(tmp_path, UNIT_V, UNIT_T, UNIT_V)
    r = _chk(src, sd, ud)
    assert r.returncode == 1, r.stdout
    row = [l for l in r.stdout.splitlines() if "tepna-capture.service" in l and "sync" in l]
    assert row, r.stdout
    assert "ambiguous source" in row[0], f"counted as drift and exits 1, but the row claims: {row[0]!r}"


def test_a_never_installed_privileged_helper_goes_RED(tmp_path):
    """The other half of the same finding: tepna-usbreset.sh existed in the repo and had never been
    installed, so the USB unbind/bind recovery step — the only reliable way to clear a wedged adapter
    (VIGIL-OVERNIGHT-FINDINGS P1.3) — could not run, and nothing said so."""
    src, sd, ud = _tree(tmp_path)
    (tmp_path / "lib-tepna" / "tepna-usbreset.sh").unlink()
    r = _chk(src, sd, ud)
    assert r.returncode == 1, r.stdout
    assert "NOT INSTALLED" in r.stdout and "tepna-usbreset.sh" in r.stdout, r.stdout


def test_every_sudoers_granted_helper_is_on_the_manifest():
    """Non-vacuity, and the rule that keeps it true: a helper is added to the manifest because it holds
    a root NOPASSWD grant, so the two lists must not drift apart. Derived from the helper lists of the two
    installers rather than restated, so a new helper there fails here until it is checked."""
    grant = ""
    for name in ("enable-clock-control.sh", "enable-restart-control.sh"):
        with open(os.path.join(HERE, "deploy", name), encoding="utf-8") as f:
            grant += f.read()
    manifest = open(CHK, encoding="utf-8").read()
    helpers = set(re.findall(r"tepna-[a-z-]+\.sh", grant))
    assert len(helpers) >= 9, f"found {len(helpers)} helpers in the two installers — the scan has stopped working"
    missing = sorted(h for h in helpers if h not in manifest)
    assert not missing, f"privileged helper(s) with a sudoers grant but no drift check: {missing}"


def test_drift_in_the_installed_file_is_still_caught(tmp_path):
    src, sd, ud = _tree_two_sources(tmp_path, UNIT_V, UNIT_V, UNIT_V.replace("/x", "/y"))
    r = _chk(src, sd, ud)
    assert "STALE" in r.stdout and r.returncode == 1


def test_install_services_installs_from_the_repo_not_HOME(tmp_path):
    """`install -m644 /home/$OWNER/tepna-capture.service` installed a hand-edited file outside version
    control. It was a day stale and would have reverted the CAP_NET_ADMIN grant on the next deploy."""
    body = open(os.path.join(HERE, "deploy", "install-services.sh"), encoding="utf-8").read()
    assert "/home/$OWNER/tepna-capture.service" not in body
    assert "UNIT_SRC=" in body and "tepna-capture.service" in body


# ── a test must not reach past its sandbox into real host state (CAPTURE-HOST-DEEP-AUDIT §E6) ───
def test_a_redirected_install_does_not_reload_the_real_host(tmp_path):
    """THE §E6 regression, and it was being triggered BY THIS FILE. `check-system-files.sh` ran
    `udevadm control --reload-rules` and `systemctl daemon-reload` unconditionally whenever it
    installed >0 files — while `TEPNA_ETC_SYSTEMD`/`TEPNA_ETC_UDEV` exist precisely so a caller can
    install somewhere else. The tests below drive it with `--install` and both vars pointed at a
    tmpdir, so they installed into the tmpdir and reloaded the DEVELOPER'S OWN systemd.

    On a desktop that is a blocking polkit password dialog, and `2>/dev/null` hid it from pytest
    output: 14 prompts in 20 minutes, the suite blocked on each until cancelled.

        polkitd: Operator of unix-session:3 FAILED to authenticate to gain authorization for action
        org.freedesktop.systemd1.reload-daemon ... [systemctl daemon-reload]
    """
    src, sd, ud = _tree(tmp_path, capture_user_repo="tepna", capture_user_etc="vigil")
    (ud / "99-tepna-hidraw.rules").write_text("stale\n")
    r = _chk(src, sd, ud, "--install")
    assert "installed" in r.stdout, "the fixture must actually install something, or this proves nothing"
    assert "systemd NOT reloaded" in r.stdout
    assert "udev NOT reloaded" in r.stdout
    assert "systemd units reloaded" not in r.stdout
    assert "udev rules reloaded" not in r.stdout


def test_the_reload_guard_names_the_real_host_paths():
    """The guard has to compare against the paths the script itself defaults to, or a rename would
    silently disarm it — the failure would be invisible again (a passing suite that prompts for a
    password)."""
    body = open(CHK).read()
    assert 'ETC_SYSTEMD="${TEPNA_ETC_SYSTEMD:-/etc/systemd/system}"' in body
    assert 'ETC_UDEV="${TEPNA_ETC_UDEV:-/etc/udev/rules.d}"' in body
    assert 'HOST_SYSTEMD="${TEPNA_HOST_SYSTEMD:-/etc/systemd/system}"' in body
    assert 'HOST_UDEV="${TEPNA_HOST_UDEV:-/etc/udev/rules.d}"' in body
    assert '[ "$ETC_SYSTEMD" = "$HOST_SYSTEMD" ]' in body
    assert '[ "$ETC_UDEV" = "$HOST_UDEV" ]' in body


def test_no_test_executes_a_deploy_script_that_mutates_host_state_unguarded():
    """The CLASS, not just the instance. Any test that SHELLS OUT to a deploy script can reach past its
    sandbox into real host state; the only ones safe to execute are those whose host-mutating commands
    are gated on a real-path check, or that touch nothing but files and HTTP.

    Parsed rather than grepped: a plain text match counts `open(.../install-services.sh)` — a
    source-inspection test that executes nothing — as if it ran the script, which is how this check
    first reported four false positives. It walks `subprocess.*` calls and resolves the module-level
    constants they are given.

    Enumerated so that a test which STARTS executing a new deploy script has to come here and say so."""
    import ast
    import glob

    executed = set()
    for t in sorted(glob.glob(os.path.join(HERE, "tests", "*.py"))):
        tree = ast.parse(open(t, encoding="utf-8").read())
        # module-level `CHK = os.path.join(HERE, "deploy", "check-system-files.sh")`
        names = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                lits = [a.value for a in node.value.args if isinstance(a, ast.Constant) and isinstance(a.value, str)]
                sh = [v for v in lits if v.endswith(".sh")]
                if sh and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                    names[node.targets[0].id] = sh[0]
        for node in ast.walk(tree):
            if not (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "subprocess"
            ):
                continue
            for a in ast.walk(node):
                if isinstance(a, ast.Constant) and isinstance(a.value, str) and a.value.endswith(".sh"):
                    executed.add(os.path.basename(a.value))
                elif isinstance(a, ast.Name) and a.id in names:
                    executed.add(os.path.basename(names[a.id]))
    assert executed, "the scan found no executed deploy scripts — it has stopped working"
    # check-system-files.sh: guarded above. sync-apps.sh / sse-frames.sh: files and HTTP only.
    # enable-cpap-wifi.sh added 2026-07-28, and the confirmation this list demands:
    #   • it writes ONLY under $TEPNA_ETC_NETWORKD / $TEPNA_ETC_SYSTEMD, which the tests redirect into
    #     tmp_path — there is no unredirectable destination;
    #   • `networkctl reload` and `systemctl daemon-reload` are each gated on their OWN real-host path,
    #     the same §E6 shape check-system-files.sh uses, so a redirected run reloads nothing;
    #   • the only other command is `ip route show` — read-only, and stubbed on PATH by the tests.
    # The three NOPASSWD helpers added 2026-08-01 (test_tepna_{clock,restart,rssi}_sh.py), each with the
    # confirmation this list demands. All three are driven with their ENTIRE external command surface
    # stubbed onto PATH — not just the read-only calls — so no real host command can be reached:
    #   • tepna-clock.sh   — writes only under $TEPNA_ETC_ROOT, redirected into tmp_path; its whole
    #     command set is systemctl / chronyc / timedatectl, all stubbed. The one test that deliberately
    #     leaves the seam unset (proving it is off by default) asserts the write FAILS as non-root, and
    #     is skipped outright when euid == 0 so it can never write a real /etc even in a root container.
    #   • tepna-restart.sh — writes nothing at all; systemctl and sleep are its only commands, stubbed.
    #   • tepna-rssi.sh    — writes nothing at all; hcitool is its only command, stubbed. The rest is
    #     awk/grep/printf on strings the test supplies.
    # tepna-usbreset.sh added 2026-08-02 — the fourth NOPASSWD helper, and the first that writes to
    # SYSFS rather than under /etc, so the confirmation is worth spelling out:
    #   • it writes ONLY under $TEPNA_USB_SYSFS, which every test redirects into tmp_path — `_run()`
    #     sets it unconditionally, so the real /sys/bus/usb/devices default is never reachable;
    #   • it runs no external command that can mutate anything — cat / basename / sleep only. No
    #     systemctl, no udevadm, no mount, no ip, no install;
    #   • the VID:PID allowlist is enforced BEFORE any write, so even an unredirected run could only
    #     bounce a docked Polar dock — never a disk, never a BLE adapter (asserted directly by
    #     test_the_bluetooth_adapter_cannot_be_deauthorized);
    #   • the non-root test asserts the write FAILS, and skips when euid == 0 so it cannot touch a real
    #     sysfs even in a root container.
    # check.sh added 2026-08-04 (test_check_script.py) — the local aggregate gate. It is the easiest
    # confirmation on this list, because the script WRITES NOTHING AT ALL:
    #   • no redirection seam is needed because there is no destination — it creates no file, no
    #     directory, and touches nothing under /etc, /sys or the repo. Its only effects are the exit
    #     codes it collects and the summary it prints;
    #   • its entire external surface is three commands — `$PYTHON -m ruff`, `shellcheck`,
    #     `$PYTHON -m pytest` — and the tests stub ALL of them: `PYTHON` is redirected to a fake
    #     interpreter and a stub `shellcheck` is prepended to PATH, so no real gate is invoked;
    #   • even an UNSTUBBED run would be read-only. ruff, shellcheck and pytest inspect the tree; the
    #     worst case is a slow test, not a mutated host. That is why this one needs no euid guard.
    # tepna-update.sh added 2026-08-04 (test_vigil_update.py) — the unattended updater, and the first
    # entry that runs git and can reach a PRIVILEGE ESCALATION seam, so the confirmation is explicit:
    #   • every destination is redirected and `_run()` sets ALL of them unconditionally, so no default
    #     is reachable: TEPNA_REPO_DIR (else /opt/tepna), TEPNA_STATUS_JSON (else /srv/tepna/…) and
    #     TEPNA_RESTART_SH (else /usr/local/lib/tepna/tepna-restart.sh);
    #   • the privilege seam TEPNA_SUDO is set to `env`, so the tests never invoke sudo — and the script
    #     reaches systemctl ONLY through $RESTART_SH, which the tests point at a stub that appends to a
    #     file. There is no direct systemctl/udevadm/mount/install anywhere in it (asserted by
    #     test_the_updater_has_no_privileged_command_outside_the_seam);
    #   • its git surface is `-C "$REPO_DIR"` on every call — status, rev-parse, fetch, merge --ff-only.
    #     No push, no reset, no clean, no checkout, and no ref-move (CLAUDE.md §2b), so the worst case
    #     against a real checkout is a read;
    #   • the only other scripts it runs are sync-apps.sh and check-system-files.sh from UNDER
    #     $REPO_DIR — i.e. from the tmp_path clone, never the developer's own tree — and the latter is
    #     invoked WITHOUT --install, which a test asserts by capturing its argv.
    # vigil.sh added 2026-08-04 (test_vigil_sh.py) — it LAUNCHES AND KILLS PROCESSES, so the confirmation
    # is about process blast radius rather than /etc:
    #   • it contains no sudo, systemctl, udevadm, mount, install, chmod/chown or address-mutating ip —
    #     `ip -4 route get` is its only ip call and is read-only (asserted by _no_privileged_command below);
    #   • every path it writes is redirected and `_run()` sets ALL of them unconditionally, so no default
    #     is reachable: VIGIL_PIDFILE (else $XDG_RUNTIME_DIR/vigil-monitor.pid), VIGIL_LOG, VIGIL_CONFIG
    #     and VIGIL_DIR. That last one matters most — its fallback is a HARD-CODED developer path, and a
    #     `stop` resolved against it would signal the author's own live daemon;
    #   • it only ever kills the pid in $PIDFILE, and only after is_vigil() confirms that pid's
    #     /proc/<pid>/cmdline contains capture.py AND its cwd is $VIGIL_DIR — i.e. inside tmp_path. A
    #     stranger that merely inherited the number is rejected (test_a_recycled_pid_… pins this);
    #   • the one mktemp makes the run-time config beside $VIGIL_RUNCFG, which `_run()` also sets.
    # tepna-btreset.sh added 2026-08-05 — the fifth NOPASSWD helper, and the one with the largest blast
    # radius on this list, because a driver unbind detaches whatever it names. The confirmation therefore
    # covers BOTH seams, not just the device tree:
    #   • it writes ONLY under $TEPNA_USB_DRIVER, and reads only under $TEPNA_USB_SYSFS. `_run()` sets
    #     BOTH unconditionally, so neither real default (/sys/bus/usb/drivers/usb, /sys/bus/usb/devices)
    #     is reachable. Two seams, both mandatory — a redirect that covered only the device tree would
    #     still have let a test unbind a real adapter;
    #   • it runs no external command that can mutate anything — cat / sleep only. No systemctl, no
    #     udevadm, no mount, no ip, no install;
    #   • the CLASS allowlist is enforced BEFORE any write, so even an unredirected run could only touch
    #     a device that reports itself `e0:01:01` — never a disk (08), never a hub (09). Both refusals are
    #     asserted directly (test_a_hub_is_refused, test_mass_storage_is_refused);
    #   • the non-root test asserts the write FAILS, and skips when euid == 0 so it cannot touch a real
    #     sysfs even in a root container.
    # tepna-wifi.sh added 2026-08-30 — the sixth NOPASSWD helper, and the first that touches the box's
    # own NETWORK rather than a device. The confirmation covers three seams, and `_run()` sets all three
    # unconditionally so no test can reach a real one:
    #   • every WRITE is to $CONF / $CTRL, both derived from $TEPNA_WIFI_RUNDIR, which `Box.run()` points at
    #     tmp_path. There is no other write in the file — no install, no systemctl, no mount, no udevadm;
    #     root ignores the three seams, so the module skips when euid == 0;
    #   • every privileged COMMAND (ip, wpa_supplicant, wpa_cli, dhcpcd) is resolved through $PATH, and
    #     `_run()` prepends a stub bin/ holding all four, so the real binaries are unreachable;
    #   • $TEPNA_WIFI_IFACE is set to a NON-EXISTENT interface, so even an unstubbed `ip link set … up`
    #     would name nothing on this host. A third seam precisely because the first two are policy and
    #     this one is arithmetic — the interface does not exist, so there is nothing to disturb.
    # And the property that bounds all of it: the script NEVER self-elevates. It is the sudo TARGET, not
    # a sudo caller — the only `sudo` in the file is in the deploy comment. Run by the test user it has
    # exactly that user's authority, and `ip link set` / `dhcpcd` / `wpa_supplicant` all refuse it.
    # tepna-btmon.sh added 2026-09-05 — the sixth NOPASSWD helper, and the first that WRITES A FILE THE
    # CALLER NAMES, so the confirmation is about where that write can land rather than about /etc:
    #   • the write destination is validated BEFORE btmon runs and confined to $TEPNA_BTMON_OUTROOT
    #     (real default /srv/tepna/captures), which `_run()` sets unconditionally into tmp_path; a `..`
    #     component is rejected outright, so an inside-by-prefix path cannot resolve outside, and an
    #     EXISTING file is refused rather than truncated — a redirected run cannot even clobber a
    #     fixture, let alone a real capture;
    #   • $TEPNA_BTMON_SYSFS (real default /sys/class/bluetooth) is the only path READ, also redirected
    #     unconditionally, and the adapter must exist there before anything runs;
    #   • its entire external command surface is `btmon` and `timeout`, and `_run()` prepends a stub
    #     btmon onto PATH — so the real monitor socket is never opened. That matters more here than
    #     usual: unstubbed, btmon needs CAP_NET_RAW and would simply be REFUSED for the test user, which
    #     is the property that bounds an unstubbed run to nothing;
    #   • it contains no systemctl, udevadm, mount, install, ip, chmod or sudo. The one ownership call is
    #     `chown --reference=<the output dir>` on the file it just created — inside the redirected root,
    #     and `|| true` so a non-root run proceeds;
    #   • it NEVER self-elevates: like tepna-wifi.sh it is the sudo TARGET, not a sudo caller.
    # systemd/tepna-btattach.sh added 2026-09-12 — runs as root under its unit, so the confirmation is
    # about what a test invocation can REACH rather than what root could do:
    #   • its two inputs are the map ($TEPNA_BTATTACH_MAP, real default /etc/tepna/btattach.map) and the
    #     tty class tree ($TEPNA_BTATTACH_TTY_SYSFS, real default /sys/class/tty); test_btattach_unit's
    #     `_run()` sets BOTH into tmp_path unconditionally, and a source scan there pins that no other
    #     `/sys/class/tty` literal exists — so no path through the script can find a real dongle;
    #   • every privileged command (btattach, hcitool, hciconfig) is resolved through $PATH, and `_run()`
    #     prepends stubs that exit 99 — a reach for real hardware is a visible failure, never a silent
    #     success. Unstubbed, btattach/hcitool need CAP_NET_ADMIN and would be refused for the test user;
    #   • it writes NO file: no install, no systemctl, no udevadm, no mount, no ip; the only state it
    #     touches is an HCI controller's address, and only one found under the redirected tree;
    #   • it NEVER self-elevates: it is the unit's ExecStart, not a sudo caller.
    # deploy/enable-gps-stratum1.sh + tepna-m10-tune.sh added 2026-10-10 (test_gps_stratum1_sh.py) — the
    # stratum-1 installer is the first deploy script here that calls apt-get and systemctl directly, so
    # the confirmation is spelled out in full:
    #   • every path it writes (systemd units, chrony conf.d, /etc/default, /usr/local/lib/tepna) and
    #     every path it reads under /dev and /sys is behind a TEPNA_* seam, and the tests' `_env()` sets
    #     ALL five unconditionally into tmp_path — no default destination is reachable from a seamed run;
    #   • its entire mutating command surface — apt-get, systemctl, journalctl, chronyc — is stubbed
    #     onto PATH by `_env()`; `install`, `mkdir`, `mv` and `cat >` only ever receive seamed paths;
    #   • the ONE unseamed, unstubbed test proves the root check: it asserts the script exits 1 with
    #     "run with sudo" before touching anything, and is skipped outright when euid == 0 so it can
    #     never reach apt-get or a real /etc even in a root container;
    #   • tepna-m10-tune.sh writes no file at all; its only command, ubxtool, is reached through the
    #     TEPNA_UBXTOOL seam which every test sets — to a stub, or to a name that resolves to nothing.
    # tepna-sysfiles.sh added 2026-10-12 (test_tepna_sysfiles_sh.py) — the NOPASSWD drift installer
    # (owner ruling, option A). It CAN write /etc as root, so the confirmation is about the root path:
    #   • as a non-root user it reads TEPNA_SYSFILES_REMOTE, TEPNA_REPO_DIR and TMPDIR, and `_run()`
    #     sets all three unconditionally, so it clones a tmp_path upstream and writes only under tmp_path;
    #   • the checker it runs is the UPSTREAM stub each test commits, never the real one;
    #   • as root it ignores every override and would clone GitHub and install for real, so its `box`
    #     fixture SKIPS when euid == 0;
    #   • tepna-update.sh reaches it only through TEPNA_SYSFILES_SH, which test_vigil_update.py's
    #     `_run()` points at a tmp_path stub, absent unless a test writes it.
    # deploy/tepna-watchdog.sh added 2026-11-03 (test_tepna_watchdog_sh.py) — the cron watchdog, which
    # restarts the daemon or the radio through the NOPASSWD helper. The confirmation:
    #   • its only privileged call is `sudo -n "$RESTART"`; `_run()` stubs `sudo` on PATH and points
    #     TEPNA_RESTART at a path that does not exist, so no test reaches the real helper;
    #   • `systemctl` and `sleep` are stubbed on PATH; it only ever calls `systemctl is-active`;
    #   • every file it writes is under TEPNA_CAPTURES, which `_run()` sets into tmp_path.
    # deploy/enable-fold-timer.sh added 2026-11-29 (test_fold_unit.py) — it arms the fold timer on the
    # box, so it reaches systemd and /etc. The confirmation:
    #   • every path it writes — the unit directory and the timer's stamp file — sits behind
    #     TEPNA_ETC_SYSTEMD and TEPNA_FOLD_STAMP, and `_box()` sets BOTH unconditionally into tmp_path,
    #     along with TEPNA_FOLD_SYSTEMD_SRC, TEPNA_FOLD_ROOT and TEPNA_FOLD_SRC. No default destination
    #     is reachable from a seamed run;
    #   • its whole mutating command surface is `systemctl daemon-reload` and
    #     `systemctl enable --now tepna-fold.timer`, and `_box()` stubs `systemctl` onto PATH, so a
    #     seamed run arms nothing. `install`, `mkdir`, `chmod` and `: >` only ever receive seamed paths;
    #   • the one call that needs real root, `chown root:root` on the stamp, runs ONLY when no seam is
    #     set, so a test can never reach it;
    #   • the ONE unseamed, unstubbed test proves the root check: it asserts exit 1 with "run with sudo"
    #     before the script reads anything, and it skips when euid == 0, so it cannot arm a real box
    #     even in a root container.
    # deploy/enable-night-seal.sh added 2026-11-30 (test_night_seal_enable.py) — the owner's switch for
    # the night seal, so it reaches systemd, /etc and the capture daemon. The confirmation:
    #   • every path it writes — the config, the unit directory and the audit directory — sits behind
    #     TEPNA_SEAL_ROOT, TEPNA_ETC_SYSTEMD and TEPNA_SEAL_AUDIT_DIR, and `_box()` sets all three into
    #     tmp_path, with TEPNA_SEAL_CAPTURES. No default destination is reachable from a seamed run;
    #   • its whole mutating command surface is `systemctl` (daemon-reload, enable --now, restart, stop)
    #     and `_box()` stubs `systemctl`, `journalctl` and `sleep` onto PATH, so a seamed run restarts
    #     nothing. `install -o vigil` and `install -o root` run ONLY when no seam is set;
    #   • the ONE unseamed, unstubbed test proves the root check: exit 1 before the script reads
    #     anything, skipped when euid == 0.
    # deploy/expose-monitor.sh added 2026-12-25 (test_deploy_caddyfile.py). It installs the Caddyfile and
    # reloads caddy, so it reaches /etc and systemd. The confirmation:
    #   • `_expose()` always sets $TEPNA_CADDYFILE (real default /etc/caddy/Caddyfile) and $TMPDIR into
    #     tmp_path, and those are the only two places that the script writes;
    #   • it stubs `id`, `caddy`, `install`, `systemctl`, `curl` and `sleep` onto PATH. The script calls no
    #     other privileged or networked command; sse-frames.sh, which it starts, reaches the same `curl`.
    # unwedge.sh added 2026-12-16 (test_shell_surface.py) — it stops and starts the capture service and
    # cycles both BLE adapters, so it reaches systemd and the radio. The confirmation rests on the stubs:
    #   • `_unwedge()` stubs its WHOLE external command surface onto PATH: `sudo`, `systemctl`,
    #     `bluetoothctl`, `hciconfig`, `sleep` and `timeout`. The stub `sudo` runs its argument, and
    #     every argument it receives is one of those stubs;
    #   • TEPNA_PYTHON points the scan at a stub, so /tmp/scan.py and /tmp/rprobe.py are only arguments.
    #     It writes nothing but the stub call log under tmp_path.
    # deploy/enable-metrics.sh added 2026-12-22 (test_enable_metrics.py) — it installs packages and units,
    # so it reaches apt, systemd and /etc. The confirmation:
    #   • every path it writes sits under TEPNA_METRICS_ETC, and `_box()` sets it into tmp_path;
    #   • `_box()` stubs `apt-get`, `systemctl`, `dpkg`, `curl`, `gpg` and `sleep` onto PATH, so a seamed
    #     run installs, starts and downloads nothing;
    #   • the ONE unseamed test proves the root check: exit 1 before any step, skipped when euid == 0.
    # tepna-cpap-wifi.sh added 2026-12-25 (test_tepna_cpap_wifi_sh.py) — it brings a radio up and down:
    #   • `ip`, `wpa_supplicant` and `wpa_cli` are its whole command surface that can change anything, and
    #     `Box` stubs all three onto PATH before each run;
    #   • it writes only in $TEPNA_CPAP_WIFI_STATE, which `Box` sets into tmp_path, and it reads the
    #     interfaces from a made-up $TEPNA_CPAP_WIFI_SYSFS, so no port of this computer passes its check;
    #   • root ignores both variables and the PATH, so as root the script would act on the real radio:
    #     the module skips when euid == 0.
    # deploy/enable-clock-control.sh, deploy/enable-restart-control.sh and deploy/install-services.sh added
    # 2026-12-25 (test_deploy_installers_run.py) — they install units, helpers and sudoers grants:
    #   • the module stubs their WHOLE command surface that changes a host onto PATH: `install`,
    #     `systemctl`, `visudo`, `sudo`, `apt-get`, `curl`, `chown`, and `id`, so nothing reaches the box;
    #   • the one shell redirect into a unit folder goes to $TEPNA_ETC_SYSTEMD, set into tmp_path;
    #   • install-services.sh runs from a COPY whose sync-apps.sh is a stub, so it serves no bundle;
    #   • the module skips when euid == 0: a stub that is absent then fails on a permission.
    assert executed <= {
        "enable-clock-control.sh",
        "enable-restart-control.sh",
        "install-services.sh",
        "check-system-files.sh",
        "tepna-watchdog.sh",
        "sync-apps.sh",
        "sse-frames.sh",
        "enable-cpap-wifi.sh",
        "tepna-clock.sh",
        "tepna-restart.sh",
        "tepna-rssi.sh",
        "tepna-usbreset.sh",
        "tepna-btreset.sh",
        "tepna-cpap-wifi.sh",
        "tepna-wifi.sh",
        "tepna-sysfiles.sh",
        "check.sh",
        "tepna-update.sh",
        "vigil.sh",
        "tepna-btmon.sh",
        "tepna-sniff.sh",
        "tepna-report.sh",
        "tepna-btattach.sh",
        "enable-gps-stratum1.sh",
        "tepna-m10-tune.sh",
        # 2026-10-17: the fold wrapper. Read before adding it — it runs `mkdir -p "$OUT"` and
        # `exec node tools/trio-batch.mjs`, so it touches no systemctl, udev, mount, ip or /etc.
        "tepna-fold.sh",
        # 2026-11-29: the enabler beside it. Read the confirmation above before adding another.
        "enable-fold-timer.sh",
        "enable-night-seal.sh",
        "enable-metrics.sh",
        "expose-monitor.sh",
        "unwedge.sh",
        # 2026-12-24: the dongle flasher. It writes a DEVICE, not /etc, so the danger is a real dongle on the
        # machine of the test. `Bench` replaces west, nrfutil, lsusb and hciconfig, moves HOME (the script
        # puts $HOME/.local/bin first in PATH) and moves the folder of the by-id names. No systemctl, no ip.
        "flash-nrf52840-hci.sh",
        # 2026-12-24: the deploy itself. `_deploy` gives it a `sudo` that only writes its arguments down, so
        # apt, chown, udev, chrony and /etc are out of reach, and git, the venv tools and both folders it
        # writes to are stand-ins or tmp_path. A command without a stand-in only reads.
        "deploy-vigil.sh",
    }, (
        f"a test now executes {sorted(executed)} — confirm it cannot mutate real host state "
        f"(systemctl / udevadm / mount / ip / install into /etc) before adding it here"
    )


# ── the served set is the OWNED set, not everything with a .html suffix (§C7) ────────────────────
def test_an_unbundled_editing_source_is_never_served(tmp_path):
    """THE §C7 regression. `bundles=("$SRC"/*.html)` selected on EXTENSION, so the repo root's 11
    `*.src.html` EDITING SOURCES and ~30 analysis harnesses were copied to the served directory with
    none of their `.js`/`.css`/`adapters/` siblings — 34 pages with 100 % of their references missing:

        CPAPDex.src.html      19/19 refs MISSING
        Data Unifier.src.html 27/27 refs MISSING
        Dex-Test-Suite.html   57/57 refs MISSING
    """
    src, dest = _src(tmp_path), tmp_path / "app"
    assert _run(src, dest).returncode == 0
    assert (dest / "A.html").exists(), "the owned bundle is served"
    assert not (dest / "A.src.html").exists(), "its editing source is NOT a self-contained page"
    assert not (dest / "Dex-Test-Suite.html").exists(), "nor is a harness that needs the module tree"


def test_check_is_green_only_when_the_assets_are_there_too(tmp_path):
    """`--check` compared `*.html` ONLY, which is why it reported green on exactly the broken state:
    every served page was missing its stylesheet and the check could not see it."""
    src, dest = _src(tmp_path), tmp_path / "app"
    (src / "index.html").write_text('<link href="dex-badges.css" rel="stylesheet">\n')
    (src / "dex-badges.css").write_text(".ev{}\n")
    assert _run(src, dest).returncode == 0
    assert (dest / "dex-badges.css").exists(), "a page without its assets is a blank screen"
    assert _run(src, dest, "--check").returncode == 0

    (dest / "dex-badges.css").unlink()
    r = _run(src, dest, "--check")
    assert r.returncode == 1, "a missing asset must fail the check, not be invisible to it"
    assert "dex-badges.css" in r.stdout


def test_a_referenced_asset_directory_is_mirrored(tmp_path):
    src, dest = _src(tmp_path), tmp_path / "app"
    (src / "assets" / "icons").mkdir(parents=True)
    (src / "assets" / "icons" / "apple-touch-icon-180.png").write_bytes(b"\x89PNG")
    assert _run(src, dest).returncode == 0
    assert (dest / "assets" / "icons" / "apple-touch-icon-180.png").read_bytes() == b"\x89PNG"


# ══ SUPERSEDED /etc FILES (2026-08-08) ════════════════════════════════════════════════════════
# `99-tepna-hidraw.rules` ADOPTED a rule that had been hand-installed as `99-polar-hidraw.rules` —
# in no repo, on no manifest, invisible to this gate, and one rebuild away from vanishing silently.
# Adopting it under a new name leaves the old file behind, still active: the same udev rule loaded
# twice, harmless until the two copies disagree and filename sort order picks the winner. That is
# `ambiguous()`'s problem pointed at /etc instead of the repo, so it gets the same treatment —
# reported loudly, counted as drift, and never deleted automatically.


def _tree_with_superseded(tmp_path, install_replacement=True, leave_old=True):
    src, systemd, udev = _tree(tmp_path)
    if not install_replacement:
        (udev / "99-tepna-hidraw.rules").unlink()
    if leave_old:
        (udev / "99-polar-hidraw.rules").write_text('SUBSYSTEM=="hidraw", ATTRS{idVendor}=="0da4"\n')
    return src, systemd, udev


def test_a_superseded_etc_file_is_reported_and_reds_the_gate(tmp_path):
    src, systemd, udev = _tree_with_superseded(tmp_path)
    r = _chk(src, systemd, udev)
    assert "SUPERSEDED" in r.stdout, r.stdout
    assert "99-polar-hidraw.rules" in r.stdout
    assert r.returncode == 1, "a leftover duplicate rule must not read as green"


def test_the_superseded_report_names_the_exact_command(tmp_path):
    """An operator reading this at 2 a.m. should not have to reconstruct the path. It also states that
    the script will not do it for them, because `--install` is re-runnable and an `rm` is not."""
    src, systemd, udev = _tree_with_superseded(tmp_path)
    r = _chk(src, systemd, udev)
    assert "sudo rm" in r.stdout and str(udev / "99-polar-hidraw.rules") in r.stdout
    assert "never deletes" in r.stdout


def test_install_does_NOT_delete_the_superseded_file(tmp_path):
    """The line this script draws around itself. Everything --install writes is recoverable from the
    repo; a deletion is not, and it cannot know why an operator put a file there."""
    src, systemd, udev = _tree_with_superseded(tmp_path)
    _chk(src, systemd, udev, "--install")
    assert (udev / "99-polar-hidraw.rules").exists(), "--install must never remove an /etc file"


def test_no_superseded_report_when_the_old_file_is_gone(tmp_path):
    src, systemd, udev = _tree_with_superseded(tmp_path, leave_old=False)
    r = _chk(src, systemd, udev)
    assert "SUPERSEDED" not in r.stdout, r.stdout
    assert r.returncode == 0, r.stdout


def test_the_old_file_is_NOT_flagged_until_its_replacement_is_installed(tmp_path):
    """Order matters, and getting it wrong is dangerous: advising `rm` while the replacement is absent
    would talk an operator into deleting the only working copy of the rule and installing nothing."""
    src, systemd, udev = _tree_with_superseded(tmp_path, install_replacement=False)
    r = _chk(src, systemd, udev)
    assert "SUPERSEDED" not in r.stdout, r.stdout
    assert "NOT INSTALLED" in r.stdout, "it should be telling you to install the replacement instead"


# ── the rules file itself ─────────────────────────────────────────────────────────────────────
HIDRAW = os.path.join(HERE, "systemd", "99-tepna-hidraw.rules")


def test_both_sensors_are_covered_by_vid_pid():
    """Polar dock (adopted) and the Wellue O2Ring-S. Matching VID:PID rather than a node name is the
    only form that survives a replug — `/dev/hidraw0` is whatever enumerated first, not an identity."""
    body = open(HIDRAW, encoding="utf-8").read()
    rules = [l for l in body.splitlines() if l.startswith("SUBSYSTEM==")]
    assert len(rules) == 2, rules
    assert any('"0da4"' in l and '"0008"' in l for l in rules), "Polar dock rule missing"
    assert any('"1915"' in l and '"f33c"' in l for l in rules), "O2Ring-S rule missing"
    for l in rules:
        assert 'SUBSYSTEM=="hidraw"' in l and "MODE=" in l and "GROUP=" in l, l
        assert "hidraw0" not in l, "must not match a node NAME — it is not stable across a replug"


def test_the_o2ring_is_matched_under_nordics_vendor_id_not_viatoms():
    """The trap this file exists to document. The ring ADVERTISES as Viatom (0x036F) / OxyII (0xF34E)
    over BLE but ENUMERATES on USB under Nordic's 0x1915 — so a USB scan filtered on the vendor ids you
    know from the radio walks straight past it. Measured on the box 2026-08-08: `1915:f33c`."""
    body = open(HIDRAW, encoding="utf-8").read()
    o2 = next(l for l in body.splitlines() if l.startswith("SUBSYSTEM==") and '"1915"' in l)
    assert "036f" not in o2.lower() and "f34e" not in o2.lower()
    assert "1915" in body and "nordic" in body.lower(), "the surprise must stay documented next to the rule"


def test_the_vid_pid_are_lowercase_hex():
    """sysfs stores them lowercase and udev's == is literal, so an uppercase PID silently never matches
    — a rule that loads clean and does nothing, which is the worst failure shape available here."""
    body = open(HIDRAW, encoding="utf-8").read()
    for l in body.splitlines():
        if not l.startswith("SUBSYSTEM=="):
            continue
        for attr in re.findall(r'ATTRS\{id(?:Vendor|Product)\}=="([^"]+)"', l):
            assert attr == attr.lower(), f"{attr} must be lowercase"


def test_the_adopted_polar_rule_is_byte_identical_to_what_the_box_was_running():
    """This file ADOPTS a working hand-installed rule. Adoption must not change semantics — the same
    discipline `deploy/tepna-capture.service` followed when it absorbed its duplicate. The line below
    is what `/etc/udev/rules.d/99-polar-hidraw.rules` contained on the box, verbatim."""
    body = open(HIDRAW, encoding="utf-8").read()
    assert (
        'SUBSYSTEM=="hidraw", ATTRS{idVendor}=="0da4", ATTRS{idProduct}=="0008", MODE="0660", GROUP="vigil"'
    ) in body


# ── the unit file describes a drop-in; the script must actually write it ──────────────────────────
def test_THE_DROP_IN_CONTAINS_THE_READWRITEPATHS_THE_UNIT_SAYS_IT_DOES():
    """Found 2026-08-30, on a box where every other clock signal was healthy.

    `tepna-capture.service`'s comment states that `enable-clock-control.sh` installs a drop-in carrying
    `ReadWritePaths=-/etc/chrony -/etc/systemd/timesyncd.conf.d -/run/chrony`, and explains exactly why
    each is needed — under ProtectSystem=strict, /run/chrony blocks chronyc from creating the reply
    socket it needs to reach chronyd AT ALL. The script only ever wrote `NoNewPrivileges=no`.

    The symptom was maximally misleading: `POST /api/clock/sync` answered "chronyc could not be reached
    — is chronyd running?" on a box where `chronyd` was active and `NTPSynchronized` was already yes. It
    named the one thing that was fine. Nothing could catch it, because the claim lived in a comment in
    one file and the behaviour in another — which is what this test is for."""
    unit = open(os.path.join(HERE, "deploy", "tepna-capture.service"), encoding="utf-8").read()
    script = open(os.path.join(HERE, "deploy", "enable-clock-control.sh"), encoding="utf-8").read()

    # The paths the UNIT's prose promises the drop-in carries.
    promised = set()
    for line in unit.splitlines():
        t = line.lstrip("# ").strip()
        if t.startswith("ReadWritePaths=") and "chrony" in t:
            promised |= {p.lstrip("-") for p in t.split("=", 1)[1].split()}
    assert promised, "the unit no longer documents the clock drop-in — the scan has stopped working"

    # The paths the SCRIPT actually writes into the drop-in heredoc.
    opened = split_segment(
        script, "clock-control.conf\" <<'DROPIN'", 1, where="deploy/enable-clock-control.sh", maxsplit=1
    )
    body = until_anchor(opened, "DROPIN", where="deploy/enable-clock-control.sh (the end of the drop-in heredoc)")
    written = set()
    for line in body.splitlines():
        t = line.strip()
        if t.startswith("ReadWritePaths="):  # a commented line is prose, not a directive
            written |= {p.lstrip("-") for p in t.split("=", 1)[1].split()}

    missing = sorted(promised - written)
    assert not missing, (
        f"tepna-capture.service says the drop-in grants {sorted(promised)}, but "
        f"enable-clock-control.sh writes {sorted(written) or 'none'} — missing {missing}. "
        f"Clock sync fails as root while chronyd is perfectly healthy."
    )


# ══ READ 54 (2026-12-24): what `--check` and the copy got wrong ═══════════════════════════════════════
def _papers(src, **files):
    (src / "papers" / "sub").mkdir(parents=True, exist_ok=True)
    for name, text in files.items():
        (src / "papers" / "sub" / f"{name}.txt").write_text(text)


def _leftovers(dest):
    return [p.name for p in dest.rglob("*") if ".sync-" in p.name]


def test_an_asset_that_left_the_repo_is_reported_and_does_not_red_the_check(tmp_path):
    """`--check` stayed red after each sync, so the hourly update copied again without end."""
    src, dest = _src(tmp_path), tmp_path / "app"
    _papers(src, one="1", two="2")
    assert _run(src, dest).returncode == 0
    (src / "papers/sub/two.txt").unlink()
    for args in (("--check",), ()):
        r = _run(src, dest, *args)
        assert r.returncode == 0, r.stdout
        assert "· extra (left alone): papers/sub/two.txt" in r.stdout and "1 extra" in r.stdout
        assert (dest / "papers/sub/two.txt").read_text() == "2"


def test_check_names_each_asset_file_that_differs_and_writes_nothing(tmp_path):
    src, dest = _src(tmp_path), tmp_path / "app"
    _papers(src, one="1", two="2", three="3")
    (src / "licensing").mkdir()
    (src / "licensing" / "dex-license.css").write_text("c")
    assert _run(src, dest).returncode == 0
    (dest / "papers/sub/one.txt").write_text("old")
    (dest / "papers/sub/two.txt").unlink()
    (dest / "licensing" / "dex-license.css").unlink()
    (dest / "licensing").rmdir()
    r = _run(src, dest, "--check")
    assert r.returncode == 1
    assert {ln.split("MISSING ")[1] for ln in r.stdout.splitlines() if "✗ STALE/MISSING" in ln} == {
        "papers/sub/one.txt",
        "papers/sub/two.txt",
    }
    assert (dest / "papers/sub/one.txt").read_text() == "old"
    assert not (dest / "papers/sub/two.txt").exists() and not (dest / "licensing").exists()
    assert _run(src, dest).returncode == 0
    r = _run(src, dest)
    assert "assets: 2 current, 0 refreshed, 0 added, 0 failed" in r.stdout, "a second sync copies nothing"
    assert (dest / "papers/sub/one.txt").read_text() == "1"
    (dest / "papers/sub/one.txt").write_text("old")
    assert _run(src, dest, "--check").returncode == 1, "one file in a folder is enough"


@pytest.mark.parametrize("victim", ["A.html", "New.html", "dex-badges.css", "papers/sub/one.txt"])
def test_a_copy_that_stops_half_way_leaves_the_served_file(tmp_path, victim):
    """The stand-in for cp writes one half and fails, as a full disk does."""
    src, dest = _src(tmp_path, names=("A.html", "New.html")), tmp_path / "app"
    _papers(src, one="1")
    (src / "dex-badges.css").write_text("css")
    assert _run(src, dest).returncode == 0
    (src / victim).write_text("the new text")
    before = (dest / victim).read_text()
    if victim == "New.html":
        (dest / victim).unlink()
    stub = tmp_path / "bin"
    stub.mkdir()
    (stub / "cp").write_text('#!/bin/sh\nfor last; do :; done\nprintf half > "$last"\nexit 1\n')
    (stub / "cp").chmod(0o755)
    env = {**os.environ, "TEPNA_SRC": str(src), "TEPNA_APP_DIR": str(dest), "PATH": f"{stub}:{os.environ['PATH']}"}
    r = subprocess.run(["bash", SH], capture_output=True, text=True, env=env)
    assert r.returncode == 1 and f"{victim}" in r.stdout and "1 failed" in r.stdout
    assert (dest / victim).exists() is (victim != "New.html")
    if victim != "New.html":
        assert (dest / victim).read_text() == before
    assert _leftovers(dest) == []


def test_the_copy_is_a_new_file_with_the_mode_and_the_time_of_the_source(tmp_path):
    """A rename: a reader that holds the old file reads it to its end."""
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    old = (dest / "A.html").read_text()
    with open(dest / "A.html", encoding="utf-8") as reader:
        (src / "A.html").write_text("v2")
        (src / "A.html").chmod(0o640)
        os.utime(src / "A.html", (1_700_000_000, 1_700_000_000))
        assert _run(src, dest).returncode == 0
        assert reader.read() == old
    st = (dest / "A.html").stat()
    assert (st.st_mode & 0o777, int(st.st_mtime)) == (0o640, 1_700_000_000)
    assert (dest / "A.html").read_text() == "v2" and _leftovers(dest) == []


@pytest.mark.parametrize("args", [("--chekc",), ("--check", "now"), ("-n",)])
def test_an_unknown_option_copies_nothing(tmp_path, args):
    src, dest = _src(tmp_path), tmp_path / "app"
    r = _run(src, dest, *args)
    assert r.returncode == 2 and "unknown argument" in r.stderr
    assert not dest.exists()


def test_an_app_with_no_bundle_fails_in_both_modes_and_the_rest_is_served(tmp_path):
    src, dest = _src(tmp_path), tmp_path / "app"
    _run(src, dest)
    (src / "B.html").unlink()
    (src / "A.html").write_text("v2")
    for args in ((), ("--check",)):
        r = _run(src, dest, *args)
        assert r.returncode == 1, args
        assert "✗ NO BUNDLE in this checkout: B.html" in r.stdout and "1 with no bundle" in r.stdout
    assert (dest / "A.html").read_text() == "v2" and (dest / "B.html").exists()


def test_a_ledger_in_provenance_is_no_app(tmp_path):
    src, dest = _src(tmp_path), tmp_path / "app"
    (src / "provenance/made-up-folds.json").write_text('{"schema": "x/1", "folds": []}')
    for args in ((), ("--check",)):
        r = _run(src, dest, *args)
        assert r.returncode == 0, r.stdout
        assert "names no bundle, so it is no app: provenance/made-up-folds.json" in r.stdout
        assert "made-up-folds.html" not in r.stdout


# ── the deploy itself, with a stand-in for each command that could touch this machine ────────────────
DEPLOY = os.path.join(HERE, "deploy", "deploy-vigil.sh")


def _deploy(tmp_path, *, git="", sync=0, etc=0, clone=False, install=1, ntp=0):
    """`sudo` here only writes its arguments down, so no package, no rule and no service is in reach."""
    dest, stubs, calls = tmp_path / "opt", tmp_path / "bin", tmp_path / "calls"
    host = dest / "capture-host"
    (host / "deploy").mkdir(parents=True)
    (host / ".venv/bin").mkdir(parents=True)
    if not clone:
        (dest / ".git").mkdir()
    stubs.mkdir()

    def stub(path, body):
        path.write_text(f'#!/bin/sh\necho "{path.name} $*" >> "{calls}"\n{body}\n')
        path.chmod(0o755)

    stub(host / "deploy/sync-apps.sh", f"exit {sync}")
    # `echo … | sudo tee`: a stand-in that ends before it reads kills the echo, and pipefail ends the deploy
    # the first run says "drift": it exits 1 for a file that it repaired. `etc` is the second run.
    stub(
        stubs / "sudo",
        f'case "$*" in *check-system-files.sh*) exit {install} ;; *tepna-clock.sh*) exit {ntp} ;; tee*) cat >/dev/null ;; esac',
    )
    stub(host / "deploy/check-system-files.sh", f"exit {etc}")
    stub(stubs / "git", f'case "$*" in {git or "-"}) exit 1 ;; esac')
    for name in ("chronyc", "hciconfig", "lsusb", "timedatectl", "sleep", "df", "python3"):
        stub(stubs / name, ":")
    for name in ("pip", "python"):
        stub(host / ".venv/bin" / name, ":")
    env = {
        "PATH": f"{stubs}:/usr/bin:/bin",
        "HOME": str(tmp_path),
        "USER": "nobody",
        "TEPNA_DEPLOY_DEST": str(dest),
        "TEPNA_DEPLOY_DATA": str(tmp_path / "data"),
        "TEPNA_DEPLOY_CHRONY": str(tmp_path / "chrony"),
    }
    r = subprocess.run(["bash", DEPLOY], capture_output=True, text=True, env=env, timeout=60)
    return r, calls.read_text()


def test_a_clean_deploy_exits_0_and_names_no_failure(tmp_path):
    """Also when the first run of the /etc check repaired a file: its exit 1 is no failed step."""
    r, calls = _deploy(tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "FAILED" not in r.stdout + r.stderr and "NEXT: put config.yaml" in r.stdout
    assert "sync-apps.sh" in calls
    first = calls.index("check-system-files.sh --install")
    assert "\ncheck-system-files.sh \n" in calls[first:]


@pytest.mark.parametrize(
    "git, step", [("*fetch*", "git fetch"), ("*checkout*", "git checkout main"), ("*pull*", "git pull")]
)
def test_a_failed_git_step_stops_the_deploy_and_names_the_step(tmp_path, git, step):
    r, calls = _deploy(tmp_path, git=git)
    assert r.returncode == 1 and f"✗ {step} FAILED" in r.stderr
    assert "sync-apps.sh" not in calls and "check-system-files.sh" not in calls and "\npip " not in calls


def test_a_failed_clone_stops_the_deploy(tmp_path):
    r, calls = _deploy(tmp_path, git="*clone*", clone=True)
    assert r.returncode == 1 and "✗ git clone FAILED" in r.stderr and "sync-apps.sh" not in calls


@pytest.mark.parametrize(
    "rc, named",
    [((1, 0), ["2b bundle sync"]), ((0, 1), ["2c /etc install"]), ((1, 1), ["2b bundle sync", "2c /etc install"])],
)
def test_a_failed_step_does_not_stop_the_deploy_but_the_exit_says_so(tmp_path, rc, named):
    r, calls = _deploy(tmp_path, sync=rc[0], etc=rc[1])
    assert r.returncode == 1 and "NEXT: put config.yaml" in r.stdout
    assert [ln[len("✗ FAILED: ") :] for ln in r.stdout.splitlines() if ln.startswith("✗ FAILED: ")] == named
    assert "sudo systemctl restart chrony" in calls


@pytest.mark.parametrize("etc, named", [(0, ["2c /etc reload"]), (1, ["2c /etc install", "2c /etc reload"])])
def test_the_deploy_keeps_the_exit_code_of_a_failed_reload(tmp_path, etc, named):
    """The second run compares files, and they agree after the install. Only the first run knows."""
    r, _calls = _deploy(tmp_path, install=3, etc=etc)
    assert r.returncode == 1 and "/etc reload FAILED" in r.stdout
    assert [ln[len("✗ FAILED: ") :] for ln in r.stdout.splitlines() if ln.startswith("✗ FAILED: ")] == named


# The address is the one of the script, so no test repeats it.
NTP = re.findall(r"(?m)^NTP_SERVER=(\S+)$", open(DEPLOY, encoding="utf-8").read())[0]


def _chrony(tmp_path, conf=None, sources=None):
    d = tmp_path / "chrony"
    (d / "sources.d").mkdir(parents=True)
    if conf is not None:
        (d / "chrony.conf").write_text(conf)
    if sources is not None:
        (d / "sources.d" / "tepna.sources").write_text(sources)
    return d


def test_the_deploy_sets_the_NTP_server_through_the_helper_and_in_no_other_way(tmp_path):
    """chrony keeps the first entry of a server, so a line in chrony.conf makes the monitor's own have no effect."""
    _chrony(
        tmp_path,
        conf=f"# server {NTP}\nserver {NTP[:-1]} iburst\nallow {NTP}\nserver {NTP}.example\npool ntp.example\n",
    )
    r, calls = _deploy(tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    helper = f"sudo sh {tmp_path}/opt/capture-host/tepna-clock.sh ntp 1024 {NTP}"
    assert calls.count(helper) == 1
    # A stopped chrony cannot say which servers it took.
    assert calls.index("sudo systemctl restart chrony") < calls.index(helper)
    assert "tee" not in calls
    code = [ln for ln in open(DEPLOY, encoding="utf-8").read().splitlines() if not ln.lstrip().startswith("#")]
    assert not [ln for ln in code if re.search(r"""["'](server|pool|peer) """, ln)], "a step writes a server line"


@pytest.mark.parametrize("sources", [None, "server 192.0.2.1\n"])
def test_the_deploy_names_an_OLD_server_line_and_does_not_touch_it(tmp_path, sources):
    d = _chrony(tmp_path, conf=f"# chrony\nserver {NTP} iburst prefer\n", sources=sources)
    r, calls = _deploy(tmp_path)
    assert r.returncode == 0 and f"{d}/chrony.conf line 2 sets {NTP}" in r.stdout
    assert "tepna-clock.sh ntp" not in calls
    assert (d / "chrony.conf").read_text() == f"# chrony\nserver {NTP} iburst prefer\n"


def test_the_deploy_keeps_the_servers_that_the_monitor_set(tmp_path):
    _chrony(tmp_path, conf="", sources="server 192.0.2.1\n")
    r, calls = _deploy(tmp_path)
    assert r.returncode == 0 and "left alone, the monitor owns it" in r.stdout
    assert "tepna-clock.sh ntp" not in calls


def test_an_NTP_server_that_is_not_in_effect_is_a_named_failure(tmp_path):
    r, _calls = _deploy(tmp_path, ntp=1)
    assert r.returncode == 1 and "✗ FAILED: 6 NTP server" in r.stdout


# ══ WHAT THE CHECK COMPARES, AND WHAT ITS EXIT CODE SAYS (2026-12-24) ═════════════════════════════
@pytest.mark.parametrize("args", [("--instal",), ("--json", "--install"), ("--install", "--install"), ("",)])
def test_an_argument_the_check_does_not_know_is_refused_and_nothing_is_written(tmp_path, args):
    src, sd, ud = _tree(tmp_path)
    (ud / "99-tepna-hidraw.rules").write_text("stale\n")
    r = _chk(src, sd, ud, *args)
    assert r.returncode == 64 and "usage:" in r.stderr and r.stdout == ""
    assert (ud / "99-tepna-hidraw.rules").read_text() == "stale\n"


def test_an_absent_optional_unit_is_named_and_counted_nowhere(tmp_path):
    src, sd, ud = _tree(tmp_path)
    r = _chk(src, sd, ud, "--install")
    assert r.returncode == 0, r.stdout
    assert r.stdout.count("not installed (optional)") == len(OPTIONAL)
    assert not [u for u in OPTIONAL if (sd / u).exists()], "an install never adds an optional unit"
    got, rc = _counts(src, sd, ud)
    assert rc == 0 and [k for k, v in got.items() if v] == ["managed"]


@pytest.mark.parametrize("unit", OPTIONAL)
def test_a_stale_optional_unit_that_is_installed_is_drift_and_is_repaired(tmp_path, unit):
    src, sd, ud = _tree(tmp_path)
    (sd / unit).write_text("stale\n")
    (sd / unit).chmod(0o644)
    assert _counts(src, sd, ud)[0]["managedDrifted"] == 1
    _chk(src, sd, ud, "--install")
    assert (sd / unit).read_text() == (src / "systemd" / unit).read_text()
    assert _chk(src, sd, ud).returncode == 0


def test_a_helper_that_lost_its_execute_bit_is_drift_and_is_repaired(tmp_path):
    """The bytes agree, and `sudo -n` on the file fails all the same."""
    src, sd, ud = _tree(tmp_path)
    helper = tmp_path / "lib-tepna" / "tepna-restart.sh"
    helper.chmod(0o644)
    r = _chk(src, sd, ud)
    row = next(ln for ln in r.stdout.splitlines() if "tepna-restart.sh" in ln)
    assert r.returncode == 1 and "WRONG MODE — 644, not 755" in row and "in sync" not in row
    got, _rc = _counts(src, sd, ud)
    assert (got["drifted"], got["managedDrifted"], got["wrongMode"], got["notRead"]) == (1, 1, 1, 0)
    _chk(src, sd, ud, "--install")
    assert helper.stat().st_mode & 0o7777 == 0o755
    assert _chk(src, sd, ud).returncode == 0


def _host_check(tmp_path, *args, src, sd, ud, owner=None, **stubs):
    """The check with NO redirect, on a COPY of the script whose host paths are folders under tmp. The
    subsystem commands are stand-ins at the front of PATH, so no real udev or systemd is in reach."""
    body = open(CHK, encoding="utf-8").read()
    for host, here in (
        ("/etc/systemd/system", sd),
        ("/etc/udev/rules.d", ud),
        ("/etc/systemd/network", tmp_path / "etc-networkd"),
        ("/etc/needrestart/conf.d", tmp_path / "etc-needrestart"),
        ("/usr/local/lib/tepna", tmp_path / "lib-tepna"),
    ):
        assert host in body
        body = body.replace(host, str(here))
    assert "OWNER=0:0" in body
    body = body.replace("OWNER=0:0", f"OWNER={owner or f'{os.getuid()}:{os.getgid()}'}")
    copy, bin_dir, calls = tmp_path / "copy.sh", tmp_path / "bin", tmp_path / "calls"
    copy.write_text(body)
    bin_dir.mkdir(exist_ok=True)
    calls.write_text("")
    for name in ("systemctl", "udevadm", "networkctl"):
        f = bin_dir / name
        f.write_text(f'#!/bin/sh\necho "{name} $*" >> "{calls}"\n{stubs.get(name, "")}\n')
        f.chmod(0o755)
    if "stat" in stubs:
        (bin_dir / "stat").write_text(f"#!/bin/sh\n{stubs['stat']}\n")
        (bin_dir / "stat").chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("TEPNA_")}
    env |= {"TEPNA_SRC": str(src), "PATH": f"{bin_dir}:{os.environ['PATH']}"}
    return subprocess.run(["bash", str(copy), *args], capture_output=True, text=True, env=env), calls.read_text()


def test_a_file_that_root_does_not_own_is_drift(tmp_path):
    src, sd, ud = _tree(tmp_path)
    good, _calls = _host_check(tmp_path, src=src, sd=sd, ud=ud)
    assert good.returncode == 0, good.stdout
    r, _calls = _host_check(tmp_path, "--json", src=src, sd=sd, ud=ud, owner="7:7")
    got = json.loads(r.stdout)
    assert r.returncode == 1 and got["wrongOwner"] == got["drifted"] == got["managed"] > 20
    assert got["wrongMode"] == got["notRead"] == 0


def test_a_mode_that_cannot_be_read_is_its_own_state_and_never_in_sync(tmp_path):
    src, sd, ud = _tree(tmp_path)
    r, _calls = _host_check(tmp_path, src=src, sd=sd, ud=ud, stat="exit 1")
    assert r.returncode == 1 and "MODE AND OWNER NOT READ" in r.stdout and "in sync" not in r.stdout
    r, _calls = _host_check(tmp_path, "--json", src=src, sd=sd, ud=ud, stat="exit 1")
    got = json.loads(r.stdout)
    assert got["notRead"] == got["drifted"] == got["managed"]
    assert got["wrongMode"] == got["wrongOwner"] == 0


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads a file of any mode")
def test_a_file_that_cannot_be_read_is_not_called_stale(tmp_path):
    src, sd, ud = _tree(tmp_path)
    (sd / "tepna-fold.timer").chmod(0)
    r = _chk(src, sd, ud)
    row = next(ln for ln in r.stdout.splitlines() if "tepna-fold.timer" in ln)
    assert "CONTENT NOT READ" in row and "STALE" not in row
    got, rc = _counts(src, sd, ud)
    assert rc == 1 and (got["drifted"], got["notRead"], got["wrongMode"]) == (1, 1, 1)


@pytest.mark.parametrize(
    "which, command", [("udev", "udevadm control --reload-rules"), ("unit", "systemctl daemon-reload")]
)
def test_an_install_reloads_only_the_subsystem_whose_file_it_replaced(tmp_path, which, command):
    src, sd, ud = _tree(tmp_path)
    (ud / "99-tepna-hidraw.rules" if which == "udev" else sd / "tepna-fold.timer").write_text("stale\n")
    r, calls = _host_check(tmp_path, "--install", src=src, sd=sd, ud=ud, networkctl="exit 1")
    assert r.returncode == 1, "a repaired file was drift, and nothing failed"
    assert calls == command + "\n"


def test_a_helper_script_needs_no_reload(tmp_path):
    src, sd, ud = _tree(tmp_path)
    (tmp_path / "lib-tepna" / "tepna-clock.sh").write_text("stale\n")
    r, calls = _host_check(tmp_path, "--install", src=src, sd=sd, ud=ud, systemctl="exit 1", udevadm="exit 1")
    assert r.returncode == 1 and "1 file(s) installed" in r.stdout and calls == ""


@pytest.mark.parametrize(
    "stub, path, command",
    [
        ("systemctl", "sd/tepna-fold.timer", "sudo systemctl daemon-reload"),
        ("udevadm", "ud/99-tepna-hidraw.rules", "sudo udevadm control --reload-rules"),
    ],
)
def test_a_failed_reload_has_an_exit_code_of_its_own_and_names_the_command(tmp_path, stub, path, command):
    src, sd, ud = _tree(tmp_path)
    where, name = path.split("/")
    ({"sd": sd, "ud": ud}[where] / name).write_text("stale\n")
    r, _calls = _host_check(tmp_path, "--install", src=src, sd=sd, ud=ud, **{stub: "echo no bus >&2; exit 1"})
    assert r.returncode == 3, r.stdout
    assert "NOT RELOADED" in r.stdout and "no bus" in r.stdout and command in r.stdout
    after, _calls = _host_check(tmp_path, src=src, sd=sd, ud=ud)
    assert after.returncode == 1 and "RELOAD OWED" in after.stdout, "the files agree, and the mark still says it"
    assert "STALE" not in after.stdout


@pytest.mark.skipif(os.geteuid() == 0, reason="root writes into a folder of any mode")
def test_an_absent_file_that_could_not_be_installed_says_so(tmp_path):
    src, sd, ud = _tree(tmp_path)
    (ud / "99-tepna-hidraw.rules").unlink()
    ud.chmod(0o555)
    try:
        r = _chk(src, sd, ud, "--install")
    finally:
        ud.chmod(0o755)
    assert r.returncode == 1 and "✗ install failed (need root?)" in r.stdout
    assert "file(s) installed" not in r.stdout


# ── an owed reload (board #23811 F3, F4, F6) ────────────────


def _live(tmp_path, src, systemd, udev, *args, rc=0):
    """Run the checker with the redirected paths declared LIVE, so it reloads through stub tools only.

    PATH holds the stubs FIRST and the log proves that they ran; no real reload tool is reached."""
    stubs = tmp_path / "stubs"
    stubs.mkdir(exist_ok=True)
    for tool in ("systemctl", "udevadm", "networkctl"):
        t = stubs / tool
        t.write_text(f'#!/usr/bin/env bash\necho "{tool} $*" >> "{tmp_path}/reloads"\nexit {rc}\n')
        t.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{stubs}:{os.environ['PATH']}",
        "TEPNA_SRC": str(src),
        "TEPNA_ETC_SYSTEMD": str(systemd),
        "TEPNA_HOST_SYSTEMD": str(systemd),
        "TEPNA_ETC_UDEV": str(udev),
        "TEPNA_HOST_UDEV": str(udev),
        "TEPNA_ETC_NETWORKD": str(tmp_path / "etc-networkd"),
        "TEPNA_ETC_NEEDRESTART": str(tmp_path / "etc-needrestart"),
        "TEPNA_LIB_DIR": str(tmp_path / "lib-tepna"),
    }
    return subprocess.run(["bash", CHK, *args], env=env, capture_output=True, text=True, timeout=60)


def _reloads(tmp_path):
    f = tmp_path / "reloads"
    got = f.read_text().splitlines() if f.exists() else []
    f.unlink(missing_ok=True)
    return got


def _synced(tmp_path):
    src, sd, ud = _tree_two_sources(tmp_path, UNIT_V, UNIT_V, UNIT_V)
    _live(tmp_path, src, sd, ud, "--install")
    _reloads(tmp_path)
    r = _live(tmp_path, src, sd, ud)
    assert r.returncode == 0, r.stdout + r.stderr
    return src, sd, ud


def test_a_FAILED_reload_stays_red_until_a_later_install_reloads(tmp_path):
    """🔴 The failure printed nothing and changed no exit code, and the next check found equal files."""
    src, sd, ud = _synced(tmp_path)
    (sd / "tepna-fold.service").write_text("old\n")
    r = _live(tmp_path, src, sd, ud, "--install", rc=1)
    assert r.returncode == 3 and "systemd units NOT RELOADED" in r.stdout and "1 RELOAD OWED" in r.stdout
    assert _reloads(tmp_path) == ["systemctl daemon-reload"], "only the kind that was replaced"

    r = _live(tmp_path, src, sd, ud, "--json")
    rec = json.loads(r.stdout)
    assert r.returncode == 1 and rec["reloadOwed"] == 1 and rec["managedDrifted"] == rec["drifted"] == 1
    r = _live(tmp_path, src, sd, ud)
    assert "systemd RELOAD OWED" in r.stdout and "1 RELOAD OWED" in r.stdout
    assert _reloads(tmp_path) == [], "a check never reloads"

    _live(tmp_path, src, sd, ud, "--install")  # nothing to install, and the reload is tried again
    assert _reloads(tmp_path) == ["systemctl daemon-reload"]
    assert _live(tmp_path, src, sd, ud).returncode == 0
    _live(tmp_path, src, sd, ud, "--install")
    assert _reloads(tmp_path) == [], "a paid reload is not repeated"


def test_a_udev_rule_reloads_udev_and_NOT_systemd(tmp_path):
    src, sd, ud = _synced(tmp_path)
    (ud / "99-tepna-hidraw.rules").write_text("old\n")
    r = _live(tmp_path, src, sd, ud, "--install")
    assert "udev rules reloaded" in r.stdout
    assert _reloads(tmp_path) == ["udevadm control --reload-rules"]


def test_a_helper_script_owes_no_reload(tmp_path):
    src, sd, ud = _synced(tmp_path)
    (tmp_path / "lib-tepna" / "tepna-wifi.sh").write_text("old\n")
    _live(tmp_path, src, sd, ud, "--install")
    assert _reloads(tmp_path) == []
    assert _live(tmp_path, src, sd, ud).returncode == 0


def test_a_mark_that_cannot_be_made_REFUSES_the_install(tmp_path):
    """Without its mark, a failed reload would be silent again, so the file must stay visibly stale."""
    src, sd, ud = _synced(tmp_path)
    (sd / "tepna-fold.service").write_text("old\n")
    (tmp_path / "lib-tepna" / ".reload-owed-systemd").mkdir()
    r = _live(tmp_path, src, sd, ud, "--install")
    assert "cannot record the owed systemd reload" in r.stdout and r.returncode == 3
    assert (sd / "tepna-fold.service").read_text() == "old\n"


def test_every_manifest_source_EXISTS_in_this_repo():
    """An OPTIONAL row with a mistyped source would read "not used on this host" for ever."""
    rows = re.search(r'^MANIFEST="\n(.*?)^"$', open(CHK).read(), re.S | re.M).group(1).splitlines()
    assert sum("|OPTIONAL|" in row for row in rows) == len(OPTIONAL) and len(rows) > 25
    assert [row for row in rows if not os.path.isfile(os.path.join(HERE, row.split("|")[0]))] == []
