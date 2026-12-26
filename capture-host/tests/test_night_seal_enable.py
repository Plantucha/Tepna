# tepna-capture — tests/test_night_seal_enable.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The night-seal switch: deploy/seal_config.py edits one block and proves it, and
deploy/enable-night-seal.sh runs the whole owner's step under seams.

CAPTURE-NIGHT-SEAL-2026-09-21-BRIEF phase B. The script RUNS here: the config, /opt/tepna, the
captures tree, the audit directory and the unit directory move under tmp, and `systemctl`,
`journalctl` and `sleep` are stubbed. So the test asserts what the script writes and calls.
"""

import os
import shutil
import stat
import subprocess
import sys

import pytest
import yaml

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(HERE, "deploy"))

import seal_config as sc  # noqa: E402

EXAMPLE = os.path.join(HERE, "config.example.yaml")
ENABLER = os.path.join(HERE, "deploy", "enable-night-seal.sh")


def _read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


# ── seal_config.enable_seal ───────────────────────────────────────────────────────────────────────


def test_the_example_config_flips_one_value_and_keeps_every_comment():
    old = _read(EXAMPLE)
    new, changes = sc.enable_seal(old)
    assert changes == ["seal.enabled false → true"]
    o, n = old.splitlines(), new.splitlines()
    assert len(o) == len(n)
    diff = [(a, b) for a, b in zip(o, n) if a != b]
    assert diff == [("  enabled: false", "  enabled: true")] or (
        len(diff) == 1 and diff[0][1].strip() == "enabled: true"
    ), diff
    assert yaml.safe_load(new)["seal"]["research_consent"] is None


def test_a_second_run_changes_nothing_byte_for_byte():
    once, _ = sc.enable_seal(_read(EXAMPLE))
    twice, changes = sc.enable_seal(once)
    assert changes == [] and twice == once


def test_an_answered_consent_is_never_overwritten():
    for answer in ("true", "false"):
        text = f"root: /srv/tepna\nseal:\n  enabled: false\n  research_consent: {answer}\n"
        new, changes = sc.enable_seal(text)
        assert yaml.safe_load(new)["seal"]["research_consent"] is (answer == "true")
        assert not any("consent" in c for c in changes)


def test_an_absent_consent_is_written_as_null_never_false():
    text = "seal:\n  enabled: false\n  poll_sec: 600\n  audit_dirs:\n    - /mnt/a\n\n# next section\narchive:\n  enabled: false\n"
    new, changes = sc.enable_seal(text)
    doc = yaml.safe_load(new)
    assert doc["seal"] == {"enabled": True, "poll_sec": 600, "audit_dirs": ["/mnt/a"], "research_consent": None}
    assert doc["archive"] == {"enabled": False}, "a later block's own `enabled` is never touched"
    assert "seal.research_consent (absent) → null (NOT ASKED)" in changes
    lines = new.splitlines()
    assert lines.index("# next section") > lines.index("    - /mnt/a"), "the trailing comment stays with its section"


def test_an_absent_enabled_key_is_inserted_at_the_blocks_own_indent():
    text = "seal:\n    box_id: vigil   # the card name\n    research_consent: null\n"
    new, changes = sc.enable_seal(text)
    assert new.splitlines()[1] == "    enabled: true"
    assert changes == ["seal.enabled (absent) → true"]


def test_a_comment_on_the_enabled_line_survives():
    new, _ = sc.enable_seal("seal:\n  enabled: no   # owner's switch\n  research_consent: null\n")
    assert new.splitlines()[1] == "  enabled: true   # owner's switch"


def test_crlf_line_endings_are_kept():
    new, _ = sc.enable_seal("seal:\r\n  enabled: false\r\n")
    assert "\r\n  research_consent: null" in new and "\n" not in new.replace("\r\n", "")


def test_an_absent_seal_block_is_appended_and_a_missing_final_newline_mended():
    new, changes = sc.enable_seal("root: /srv/tepna")
    assert yaml.safe_load(new) == {"root": "/srv/tepna", "seal": {"enabled": True, "research_consent": None}}
    assert changes[0] == "seal block appended"


def test_an_empty_file_gets_the_block():
    new, _ = sc.enable_seal("")
    assert yaml.safe_load(new) == {"seal": {"enabled": True, "research_consent": None}}


@pytest.mark.parametrize(
    "text,why",
    [
        ("seal: [1, 2\n", "does not parse"),
        ("- a\n- b\n", "not a YAML mapping"),
        ("seal: 3\n", "not a mapping"),
        ("seal: {enabled: false}\n", "flow style"),
        ("seal:\nseal:\n", "more than one"),
        ("seal:\n  # only a comment\nroot: x\n", "no block-style child keys"),
        ("seal:\n  enabled: false\n  box_id: &a x\nother: *a\n", None),
    ],
)
def test_a_file_it_cannot_edit_and_prove_is_refused(text, why):
    if why is None:  # an alias elsewhere is fine: the proof is a reload, not a parse of our own
        sc.enable_seal(text)
        return
    with pytest.raises(sc.SealConfigError, match=why):
        sc.enable_seal(text)


def test_an_edit_that_would_load_differently_is_refused(monkeypatch):
    real = sc._load
    calls = []

    def lying(text):
        calls.append(text)
        doc = real(text)
        if len(calls) == 2:
            doc["root"] = "elsewhere"
        return doc

    monkeypatch.setattr(sc, "_load", lying)
    with pytest.raises(sc.SealConfigError, match="refusing to write"):
        sc.enable_seal("root: x\nseal:\n  enabled: false\n")


# ── seal_config.main ──────────────────────────────────────────────────────────────────────────────


def _now():
    import datetime

    return datetime.datetime(2026, 11, 30, 11, 0, 0)


def test_main_writes_atomically_with_a_dated_backup_and_keeps_the_mode(tmp_path, capsys):
    p = tmp_path / "config.yaml"
    p.write_text("seal:\n  enabled: false\n")
    p.chmod(0o600)
    assert sc.main([str(p)], _now=_now) == 0
    assert yaml.safe_load(p.read_text())["seal"] == {"enabled": True, "research_consent": None}
    assert stat.S_IMODE(p.stat().st_mode) == 0o600
    bak = tmp_path / "config.yaml.pre-seal-20261130-110000"
    assert bak.read_text() == "seal:\n  enabled: false\n"
    assert "null — NOT ASKED" in capsys.readouterr().out
    assert sorted(x.name for x in tmp_path.iterdir()) == ["config.yaml", bak.name], "no temp file left behind"


def test_main_on_an_enabled_file_writes_nothing(tmp_path, capsys):
    p = tmp_path / "config.yaml"
    p.write_text("seal:\n  enabled: true\n  research_consent: true\n")
    assert sc.main([str(p)]) == 0
    out = capsys.readouterr().out
    assert "nothing to write" in out and "True" in out
    assert [x.name for x in tmp_path.iterdir()] == ["config.yaml"]


def test_main_dry_run_writes_nothing(tmp_path, capsys):
    p = tmp_path / "config.yaml"
    p.write_text("seal:\n  enabled: false\n")
    assert sc.main([str(p), "--dry-run"]) == 0
    assert p.read_text() == "seal:\n  enabled: false\n"
    assert "dry run" in capsys.readouterr().out


@pytest.mark.parametrize("argv", [[], ["a", "b"], ["--force"]])
def test_main_usage(argv):
    assert sc.main(argv) == 2


def test_main_reads_sys_argv_when_given_none(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["seal_config.py"])
    assert sc.main() == 2


def test_main_absent_file_is_an_io_error(tmp_path):
    assert sc.main([str(tmp_path / "absent.yaml")]) == 4


def test_main_refusal_leaves_the_file(tmp_path, capsys):
    p = tmp_path / "config.yaml"
    p.write_text("seal: {enabled: false}\n")
    assert sc.main([str(p)]) == 3
    assert p.read_text() == "seal: {enabled: false}\n"
    assert "REFUSED" in capsys.readouterr().out


@pytest.mark.parametrize("flags", [[], ["--dry-run"]])
def test_main_refuses_a_file_that_is_not_utf_8(tmp_path, capsys, flags):
    p = tmp_path / "config.yaml"
    old = b"seal:\n  enabled: false\n# caf\xe9\n"
    p.write_bytes(old)
    assert sc.main([str(p), *flags]) == 3
    out = capsys.readouterr().out
    assert "REFUSED" in out and f"byte 0xe9 at offset {old.index(0xE9)}." in out
    assert p.read_bytes() == old
    assert [x.name for x in tmp_path.iterdir()] == ["config.yaml"]


@pytest.mark.parametrize("flags", [[], ["--dry-run"]])
def test_main_refuses_a_symbolic_link_and_names_its_target(tmp_path, capsys, flags):
    target = tmp_path / "real.yaml"
    target.write_text("seal:\n  enabled: false\n")
    link = tmp_path / "config.yaml"
    link.symlink_to("real.yaml")
    assert sc.main([str(link), *flags]) == 3
    out = capsys.readouterr().out
    assert "REFUSED" in out and str(target.resolve()) in out
    assert link.is_symlink() and os.readlink(link) == "real.yaml"
    assert target.read_text() == "seal:\n  enabled: false\n"
    assert sorted(x.name for x in tmp_path.iterdir()) == ["config.yaml", "real.yaml"]


def test_main_on_a_link_to_an_enabled_file_has_nothing_to_refuse(tmp_path, capsys):
    target = tmp_path / "real.yaml"
    target.write_text("seal:\n  enabled: true\n  research_consent: null\n")
    link = tmp_path / "config.yaml"
    link.symlink_to(target)
    assert sc.main([str(link)]) == 0
    assert "nothing to write" in capsys.readouterr().out
    assert link.is_symlink()


def test_main_writes_through_a_linked_folder(tmp_path):
    (tmp_path / "real").mkdir()
    p = tmp_path / "real" / "config.yaml"
    p.write_text("seal:\n  enabled: false\n")
    (tmp_path / "linked").symlink_to("real")
    assert sc.main([str(tmp_path / "linked" / "config.yaml")], _now=_now) == 0
    assert yaml.safe_load(p.read_text())["seal"]["enabled"] is True


def test_main_write_failure_is_reported_and_leaves_no_temp(tmp_path, monkeypatch, capsys):
    p = tmp_path / "config.yaml"
    p.write_text("seal:\n  enabled: false\n")

    def boom(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(sc.os, "replace", boom)
    assert sc.main([str(p)], _now=_now) == 4
    assert p.read_text() == "seal:\n  enabled: false\n"
    assert not [x for x in tmp_path.iterdir() if x.name.startswith(".config.")]
    assert "write failed" in capsys.readouterr().out


# ── enable-night-seal.sh, run under seams ─────────────────────────────────────────────────────────


def _stub(bin_dir, name, body):
    p = bin_dir / name
    p.write_text("#!/bin/sh\n" + body)
    p.chmod(p.stat().st_mode | stat.S_IEXEC)


def _box(
    tmp_path,
    *,
    journal="seal: ARMED — box vigil, keyId 1",
    poller=True,
    config="seal:\n  enabled: false\n",
    active="active",
    run="f00d",
):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    calls = tmp_path / "calls.log"
    _stub(
        bin_dir,
        "systemctl",
        f'echo "systemctl $*" >> "{calls}"\n'
        f'case "$1" in is-active) echo {active} ;; show) echo {run} ;; *) echo enabled ;; esac\n',
    )
    lines = [journal] if isinstance(journal, str) else journal
    _stub(
        bin_dir,
        "journalctl",
        f'echo "journalctl $*" >> "{calls}"\n' + "".join(f"echo '{x}'\n" for x in ("tepna: starting", *lines)),
    )
    _stub(bin_dir, "sleep", "exit 0\n")

    root = tmp_path / "opt-tepna"
    app = root / "capture-host"
    (app / "deploy").mkdir(parents=True)
    (app / "systemd").mkdir()
    for h in ("seal_config.py", "seal_guard.py"):
        os.symlink(os.path.join(HERE, "deploy", h), app / "deploy" / h)
    for u in ("tepna-seal-audit.service", "tepna-seal-audit.timer"):
        os.symlink(os.path.join(HERE, "systemd", u), app / "systemd" / u)
    (app / "sealbox.py").write_text("# stub\n")
    (app / "capture.py").write_text("async def seal_poller(cfg, root):\n" if poller else "# old code\n")
    cfg = app / "config.yaml"
    if config is not None:
        cfg.write_text(config)
    cap = tmp_path / "captures"
    (cap / "2026-11-29").mkdir(parents=True)
    old = cap / "2026-11-29" / "H10_ECG.txt"
    old.write_text("x\n")
    os.utime(old, (1_700_000_000, 1_700_000_000))

    env = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "TEPNA_ETC_SYSTEMD": str(tmp_path / "etc-systemd"),
        "TEPNA_SEAL_ROOT": str(root),
        "TEPNA_SEAL_PY": sys.executable,
        "TEPNA_SEAL_CAPTURES": str(cap),
        "TEPNA_SEAL_AUDIT_DIR": str(tmp_path / "seal-audit"),
        "TEPNA_SEAL_WAIT": "3",
    }
    return env, calls, cfg


def _enable(env, *args):
    return subprocess.run(["bash", ENABLER, *args], capture_output=True, text=True, env=env)


def test_the_script_parses():
    subprocess.run(["bash", "-n", ENABLER], check=True)


@pytest.mark.skipif(os.geteuid() == 0, reason="as root the script would really touch the box")
def test_the_script_refuses_the_real_box_without_root():
    env = {k: v for k, v in os.environ.items() if not k.startswith("TEPNA_")}
    r = _enable(env)
    assert r.returncode == 1 and "run with sudo" in r.stdout


def test_an_unknown_argument_is_refused_first():
    r = _enable({k: v for k, v in os.environ.items() if not k.startswith("TEPNA_")}, "--now")
    assert r.returncode == 2 and "usage:" in r.stdout


def test_a_quiet_box_is_switched_on_audited_restarted_once_and_confirmed(tmp_path):
    env, calls, cfg = _box(tmp_path)
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    assert yaml.safe_load(cfg.read_text())["seal"] == {"enabled": True, "research_consent": None}
    log = calls.read_text().splitlines()
    assert log.count("systemctl restart tepna-capture.service") == 1
    assert "systemctl enable --now tepna-seal-audit.timer" in log
    assert "systemctl daemon-reload" in log
    for u in ("tepna-seal-audit.service", "tepna-seal-audit.timer"):
        assert (tmp_path / "etc-systemd" / u).read_text() == _read(os.path.join(HERE, "systemd", u))
    assert (tmp_path / "seal-audit").is_dir()
    assert "seal: ARMED" in r.stdout and "research_consent stays null" in r.stdout


def test_the_deadman_timer_goes_only_after_a_good_restart(tmp_path):
    env, calls, _cfg = _box(tmp_path)
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    log = calls.read_text().splitlines()
    disarm = "systemctl stop tepna-capture-deadman.timer"
    assert log.count(disarm) == 1
    assert log.index("systemctl restart tepna-capture.service") < log.index(disarm)


def test_a_failed_restart_leaves_the_deadman_timer_armed(tmp_path):
    env, calls, _cfg = _box(tmp_path)
    _stub(
        tmp_path / "bin",
        "systemctl",
        f'echo "systemctl $*" >> "{calls}"\ncase "$1" in restart) exit 1 ;; *) echo enabled ;; esac\n',
    )
    r = _enable(env)
    assert r.returncode == 4
    assert "restart failed" in r.stdout and "tepna-capture-deadman.timer) was left as it was" in r.stdout
    log = calls.read_text().splitlines()
    assert log.count("systemctl restart tepna-capture.service") == 1
    assert not [c for c in log if "deadman" in c]


def test_a_recording_in_progress_refuses_and_changes_nothing(tmp_path):
    env, calls, cfg = _box(tmp_path)
    (tmp_path / "captures" / "2026-11-29" / "H10_ECG.txt").write_text("fresh\n")
    r = _enable(env)
    assert r.returncode == 5, r.stdout + r.stderr
    assert "RECORDING IN PROGRESS" in r.stdout
    assert cfg.read_text() == "seal:\n  enabled: false\n"
    assert not calls.exists()


def test_a_dry_run_edits_nothing_and_restarts_nothing(tmp_path):
    env, calls, cfg = _box(tmp_path)
    r = _enable(env, "--dry-run")
    assert r.returncode == 0, r.stdout + r.stderr
    assert cfg.read_text() == "seal:\n  enabled: false\n"
    assert not calls.exists()
    assert "seal.enabled false → true" in r.stdout


def test_a_dry_run_over_a_refused_config_fails(tmp_path):
    env, calls, _cfg = _box(tmp_path, config="seal: {enabled: false}\n")
    assert _enable(env, "--dry-run").returncode == 4
    assert not calls.exists()


def test_old_code_without_the_poller_is_refused(tmp_path):
    env, calls, _cfg = _box(tmp_path, poller=False)
    r = _enable(env)
    assert r.returncode == 3 and "seal_poller" in r.stdout
    assert not calls.exists()


def test_an_absent_config_is_named(tmp_path):
    env, calls, _cfg = _box(tmp_path, config=None)
    r = _enable(env)
    assert r.returncode == 3 and "ABSENT" in r.stdout and "config.yaml" in r.stdout


def test_a_refused_edit_restarts_nothing(tmp_path):
    env, calls, _cfg = _box(tmp_path, config="seal: {enabled: false}\n")
    r = _enable(env)
    assert r.returncode == 4 and "nothing restarted" in r.stdout
    assert not calls.exists()


def test_an_already_enabled_config_skips_the_restart_unless_asked(tmp_path):
    env, calls, _cfg = _box(tmp_path, config="seal:\n  enabled: true\n  research_consent: null\n")
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "systemctl restart tepna-capture.service" not in calls.read_text()
    assert "no restart" in r.stdout and "✓ seal: ARMED" in r.stdout
    assert "journalctl _SYSTEMD_INVOCATION_ID=f00d -o cat --no-pager" in calls.read_text().splitlines()
    r = _enable(env, "--restart")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "systemctl restart tepna-capture.service" in calls.read_text()


ON = "seal:\n  enabled: true\n  research_consent: null\n"


@pytest.mark.parametrize(
    "box,rc,said",
    [
        ({"journal": "seal: OFF — seal.enabled is false"}, 6, "✗ seal: OFF"),
        ({"journal": "seal: REFUSED — no key"}, 6, "✗ seal: REFUSED"),
        ({"journal": ["seal: OFF — off", "seal: ARMED — on"]}, 0, "✓ seal: ARMED"),
        ({"journal": ["seal: ARMED — on", "seal: REFUSED — no key"]}, 6, "✗ seal: REFUSED"),
        ({"journal": "seal: poll failed"}, 7, "UNCONFIRMED"),
        ({"active": "failed"}, 7, "is 'failed'"),
        ({"run": ""}, 7, "UNCONFIRMED"),
    ],
)
def test_an_enabled_config_passes_only_on_the_last_answer_of_the_running_daemon(tmp_path, box, rc, said):
    """A first run whose restart failed leaves the config on. The second run then gave exit 0, over a daemon
    that had not armed."""
    env, calls, _cfg = _box(tmp_path, config=ON, **box)
    r = _enable(env)
    assert r.returncode == rc, r.stdout + r.stderr
    assert said in r.stdout
    assert ("✓ seal: ARMED" in r.stdout) is (rc == 0)
    assert "systemctl restart tepna-capture.service" not in calls.read_text()


def test_a_daemon_that_refuses_to_arm_is_exit_6(tmp_path):
    env, _calls, _cfg = _box(tmp_path, journal="seal: REFUSED — the key file is unreadable")
    r = _enable(env)
    assert r.returncode == 6 and "REFUSED" in r.stdout


def test_no_word_from_the_daemon_is_unconfirmed_never_a_pass(tmp_path):
    env, _calls, _cfg = _box(tmp_path, journal="tepna: something else")
    r = _enable(env)
    assert r.returncode == 7 and "UNCONFIRMED" in r.stdout


# ── deploy/seal_guard.py — the guard asks about DEVICE DATA ───────────────────────────────────────
#
# Board 14422 (muse, from the owner's 05:40 run of 2026-12-09): the night ended 05:08, every device
# had disconnected, and `find -mindepth 2 -mmin -15` still refused because `rssi_poller` appends a
# LINK provenance row every 25 to 50 s. These tests pin the three halves of the fix:
#   · the box's own sidecars never count, and the SET comes from `writers`, not from a copy here;
#   · doubt refuses — an unparseable name and an unreadable tree both keep the switch shut;
#   · the recording verdict is exit 4, so a traceback's exit 1 cannot wear its message.

import cpap_spool  # noqa: E402
import nightqc  # noqa: E402
import writers  # noqa: E402

import seal_guard as sg  # noqa: E402


def test_every_shared_sidecar_tag_reads_as_not_a_recording():
    for tag in writers.NOT_DEVICE_DATA_TAGS:
        assert not sg.is_recording_name(f"Tepna_20261209051321_{tag}.csv"), tag
    for suf in nightqc._STREAM_SIDECAR_SUFFIXES:
        name = f"Polar_VeritySense_AAAA_20261209051321_PPG{suf}.txt"
        assert not sg.is_recording_name(name), name


def test_every_fixed_bare_name_the_box_writes_reads_as_not_a_recording():
    """Board 14430: `CLOCKSYNC.csv` changed at 06:10, after every device had dropped its link.

    A bare name carries no stamp and no stream, so `parse_capture_name` refuses it. That is the
    whole rule here, and it covers the box-wide notes that no tag list names."""
    for name in (writers.CLOCKSYNC_NAME, "STALLS.jsonl", "QC-SUMMARY.json", "OXYLIFE.csv", "notes"):
        assert not sg.is_recording_name(name), name


def test_the_writers_own_spelling_of_a_stream_reads_as_a_recording():
    import datetime

    started = datetime.datetime(2026, 12, 9, 5, 13, 21)
    name = writers.capture_filename("Polar", "VeritySense", "AAAA", started, "ppg")
    assert sg.is_recording_name(name), name
    assert sg.is_recording_name("H10_ECG.txt")
    assert sg.is_recording_name("Polar_VeritySense_AAAA_20261209051321_PPG.txt")


def test_the_0610_writers_of_2026_12_09_leave_the_night_settled(tmp_path):
    """The morning Wren measured: a fresh CLOCKSYNC row and two RADIOCLOCK rows, no device linked."""
    night = tmp_path / "2026-12-09"
    night.mkdir()
    (night / writers.CLOCKSYNC_NAME).write_text("host,dev\n")
    for dev in ("AAAA", "BBBB"):
        (night / f"Polar_VeritySense_{dev}_20261209051321_RADIOCLOCK.csv").write_text("0\n")
    old = night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt"
    old.write_text("x\n")
    os.utime(old, (1_700_000_000, 1_700_000_000))
    assert sg.newest_recording(str(tmp_path), 900.0) is None


def test_a_fresh_sidecar_row_leaves_the_night_settled(tmp_path):
    night = tmp_path / "2026-12-09"
    night.mkdir()
    (night / "Tepna_20261209051321_LINK.csv").write_text("connected=0\n")
    (night / "STALLS.jsonl").write_text("{}\n")
    old = night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt"
    old.write_text("x\n")
    os.utime(old, (1_700_000_000, 1_700_000_000))
    assert sg.newest_recording(str(tmp_path), 900.0) is None


def test_a_fresh_stream_file_is_found_with_its_age(tmp_path):
    night = tmp_path / "2026-12-09"
    night.mkdir()
    fresh = night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt"
    fresh.write_text("x\n")
    hit = sg.newest_recording(str(tmp_path), 900.0)
    assert hit is not None
    path, age = hit
    assert path == str(fresh) and 0.0 <= age < 60.0


def test_a_file_in_the_captures_root_belongs_to_no_night(tmp_path):
    (tmp_path / "2026-12-08").mkdir()  # one settled night, so the guard reads a tree it can judge
    (tmp_path / "README.txt").write_text("x\n")
    assert sg.newest_recording(str(tmp_path), 900.0) is None


def test_the_spool_ledger_of_a_committed_round_leaves_the_night_settled(tmp_path):
    """Measured on the box at 10:05 EST on 2026-12-09: the guard refused on this ONE file.

    `cpap_spool_ledger.jsonl` parses with the tag LEDGER, and `cpap_spool` appends that line only
    after a round COMMITS. So the record of a finished transfer held the owner's switch shut."""
    spool = tmp_path / "cpap-spool"
    (spool / "committed").mkdir(parents=True)
    (spool / cpap_spool.LEDGER_NAME).write_text('{"status": "NO_MORE_DATA"}\n')
    (spool / "SPOOL-LAST-RUN-Summary.txt").write_text("ok\n")
    night = tmp_path / "2026-12-09"
    night.mkdir()
    old = night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt"
    old.write_text("x\n")
    os.utime(old, (1_700_000_000, 1_700_000_000))
    assert sg.newest_recording(str(tmp_path), 900.0) is None


def test_every_tree_the_box_pulls_into_sits_outside_the_question(tmp_path):
    """A pulled tree holds a copy, and the source still holds the data. An interrupted pull retries.

    `cpap-ble/` also takes the live stream, and test_seal_guard_cpap.py holds that half. A `.bin` there
    is no live file.

    Counted on the box: `cpap/` 2313 files, `stored/` 183, `cpap-ble/` 158. Each name below parses
    with a tag no sidecar list claims, so the walk read all 2654 as live recordings."""
    for sub, name in (
        ("cpap", "ResMed_AS11_SN01_20261209_SA2.edf"),
        ("cpap-ble", "ResMed_AS11_SN01_20261209_013504.bin"),
        ("stored", "Polar_VeritySense_AAAA_20261209051321_STORED.txt"),
    ):
        d = tmp_path / sub
        d.mkdir()
        assert sg.is_recording_name(name), name
        (d / name).write_text("x\n")
    (tmp_path / "2026-12-08").mkdir()
    assert sg.newest_recording(str(tmp_path), 900.0) is None


def test_a_sibling_folder_holding_a_stream_file_is_still_no_night(tmp_path):
    """`diskguard.list_nights` names a night, and nothing else under the root is one."""
    d = tmp_path / "incoming"
    d.mkdir()
    (d / "Polar_VeritySense_AAAA_20261209051321_PPG.txt").write_text("x\n")
    (tmp_path / "2026-12-08").mkdir()
    assert sg.newest_recording(str(tmp_path), 900.0) is None


def test_a_directory_spelled_like_a_stream_dates_no_night(tmp_path):
    night = tmp_path / "2026-12-09"
    (night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt").mkdir(parents=True)
    assert sg.newest_recording(str(tmp_path), 900.0) is None


@pytest.mark.skipif(os.geteuid() == 0, reason="as root every directory lists")
def test_an_unreadable_captures_root_refuses_instead_of_reading_quiet(tmp_path):
    """`list_nights` answers [] on an OSError, and [] would arm the restart over an unread tree."""
    root = tmp_path / "captures"
    (root / "2026-12-09").mkdir(parents=True)
    root.chmod(0o000)
    try:
        with pytest.raises(sg.TreeUnreadable):
            sg.newest_recording(str(root), 900.0)
    finally:
        root.chmod(0o755)


@pytest.mark.skipif(os.geteuid() == 0, reason="as root every directory lists")
def test_an_unreadable_night_refuses_instead_of_reading_quiet(tmp_path):
    night = tmp_path / "2026-12-09"
    night.mkdir()
    (night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt").write_text("x\n")
    night.chmod(0o000)
    try:
        with pytest.raises(sg.TreeUnreadable):
            sg.newest_recording(str(tmp_path), 900.0)
    finally:
        night.chmod(0o755)


def test_a_file_that_cannot_be_stat_ed_refuses(tmp_path, monkeypatch):
    night = tmp_path / "2026-12-09"
    night.mkdir()
    (night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt").write_text("x\n")

    real = os.stat

    def boom(p, *a, **k):
        if str(p).endswith(".txt"):
            raise OSError("EIO")
        return real(p, *a, **k)

    monkeypatch.setattr(sg.os, "stat", boom)
    with pytest.raises(sg.TreeUnreadable, match="EIO"):
        sg.newest_recording(str(tmp_path), 900.0)


def test_a_file_that_refuses_its_stat_refuses_even_where_isfile_would_say_false(tmp_path):
    """Shrike report 852 S3: a night folder with read but no search permission lists its names and
    fails every stat inside it. `os.path.isfile` answered False, and the file left as a directory."""
    night = tmp_path / "2026-12-09"
    night.mkdir()
    (night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt").write_text("x\n")
    os.chmod(str(night), 0o444)
    try:
        with pytest.raises(sg.TreeUnreadable):
            sg.newest_recording(str(tmp_path), 900.0)
    finally:
        os.chmod(str(night), 0o755)


def test_a_night_folder_that_refuses_its_stat_refuses_rather_than_leaving_the_population(tmp_path, monkeypatch):
    """`list_nights` filters with `isdir`, which answers False on an error, so the night left the set."""
    (tmp_path / "2026-12-08").mkdir()
    (tmp_path / "2026-12-09").mkdir()
    (tmp_path / "notes").mkdir()
    real = os.stat

    def boom(p, *a, **k):
        if str(p).endswith("2026-12-09"):
            raise OSError("EIO")
        return real(p, *a, **k)

    monkeypatch.setattr(sg.os, "stat", boom)
    with pytest.raises(sg.TreeUnreadable, match="2026-12-09: EIO"):
        sg.newest_recording(str(tmp_path), 900.0)


def test_a_root_with_no_night_folder_reads_nothing_and_refuses(tmp_path):
    """Shrike report 852 S1: zero nights read is no evidence of a quiet box, and a wrong path reads
    exactly like that."""
    (tmp_path / "notes").mkdir()
    with pytest.raises(sg.NoNightRead):
        sg.newest_recording(str(tmp_path), 900.0)


def test_the_counts_name_each_night_folder_and_recording_file_read(tmp_path):
    for n in ("2026-12-08", "2026-12-09"):
        (tmp_path / n).mkdir()
    old = 1_700_000_000
    for f in ("Polar_VeritySense_AAAA_20261209051321_PPG.txt", "Polar_H10_BBBB_20261209051321_ECG.txt"):
        p = tmp_path / "2026-12-09" / f
        p.write_text("x\n")
        os.utime(str(p), (old, old))
    (tmp_path / "2026-12-09" / "Tepna_20261209051321_LINK.csv").write_text("x\n")
    (tmp_path / "2026-12-09" / "Polar_H10_BBBB_20261209051321_ACC.txt").mkdir()  # a dir is no file
    seen = {}
    assert sg.newest_recording(str(tmp_path), 900.0, seen=seen) is None
    assert seen == {"nights": 2, "files": 2}


def test_main_names_every_verdict_and_keeps_4_for_the_recording(tmp_path, capsys):
    cfg = str(tmp_path / "config.yaml")
    (tmp_path / "config.yaml").write_text("root: /srv/tepna\n")
    assert sg.main([str(tmp_path), "15"]) == 2, "a caller that forgets the config gets no quiet answer"
    assert sg.main([]) == 2 and "usage:" in capsys.readouterr().out
    assert sg.main([str(tmp_path), "soon", cfg]) == 2
    assert "number of minutes" in capsys.readouterr().out
    for bad in ("-5", "0", "nan"):  # every age compares False against these: a pass over everything
        assert sg.main([str(tmp_path), bad, cfg]) == 2, bad
        assert "more than 0 minutes" in capsys.readouterr().out
    assert sg.main([str(tmp_path), "15", cfg]) == 3
    assert "NO NIGHT FOLDER WAS READ" in capsys.readouterr().out

    night = tmp_path / "2026-12-09"
    night.mkdir()
    (night / "Tepna_20261209051321_LINK.csv").write_text("connected=0\n")
    assert sg.main([str(tmp_path), "15", cfg]) == 0
    out = capsys.readouterr().out
    assert "no DEVICE-CAPTURE file changed in the last 15 min" in out and "LINK" in out
    assert "read 1 night folder(s) and 0 recording file(s)" in out

    (night / "Polar_VeritySense_AAAA_20261209051321_PPG.txt").write_text("x\n")
    assert sg.main([str(tmp_path), "15", cfg]) == 4, "4, never 1: an uncaught exception already owns 1"
    assert "RECORDING IN PROGRESS" in capsys.readouterr().out

    assert sg.main([str(tmp_path / "nowhere"), "15", cfg]) == 3
    assert "CANNOT BE READ" in capsys.readouterr().out


def test_a_post_night_LINK_HEARTBEAT_no_longer_blocks_the_switch(tmp_path):
    env, calls, cfg = _box(tmp_path)
    (tmp_path / "captures" / "2026-11-29" / "Tepna_20261129051321_LINK.csv").write_text("connected=0\n")
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    assert yaml.safe_load(cfg.read_text())["seal"]["enabled"] is True
    assert calls.read_text().count("systemctl restart tepna-capture.service") == 1


@pytest.mark.parametrize(
    "name, ignored",
    [(".config.ab12.yaml.seal", True), (".config.ab12.yaml.tmp", True), ("config.example.yaml", False)],
)
def test_git_ignores_the_temporary_file_of_a_config_write(tmp_path, name, ignored):
    """A kill between the write and the rename leaves it: a copy of each password, and a dirty checkout."""
    # A new repository with our rules: the mutation gate runs the tests in `mutants/`, a folder that git ignores.
    rules = next(
        p for p in (os.path.join(HERE, ".gitignore"), os.path.join(HERE, "..", ".gitignore")) if os.path.exists(p)
    )
    shutil.copy(rules, tmp_path / ".gitignore")
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    r = subprocess.run(["git", "-C", str(tmp_path), "check-ignore", "-q", name], check=False)
    assert r.returncode == (0 if ignored else 1)
