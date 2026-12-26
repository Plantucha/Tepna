# tepna-capture — tests/test_seal_guard_cpap.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""deploy/seal_guard.py sees a live CPAP stream (SG1, board 27162 and 27169).

The daemon writes that stream outside the night folders, so the guard answered quiet while it ran, and the
three setup scripts went on to a restart. The config names the two folders, and each caller passes it."""

from __future__ import annotations

import os
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(HERE, "deploy"))

import capture  # noqa: E402
import cpap_edf_writer  # noqa: E402
import cpap_record  # noqa: E402
import seal_guard as sg  # noqa: E402

OLD = (1_700_000_000, 1_700_000_000)
DATALOG = "captures/cpap-ble/DATALOG/20300102/20300102_220000_BRP.edf"
CONFIG = """root: {root}
cpap:
  ble_stream:
    edf_dir: captures/cpap-ble
    raw_record_dir: captures/cpap-raw
seal:
  enabled: false
"""


@pytest.fixture
def box(tmp_path):
    """One settled night, and a config that names the two sinks below the same root."""
    _write(tmp_path, "captures/2030-01-01/Polar_H10_SYNTH_20300101220000_ECG.txt", old=True)
    (tmp_path / "config.yaml").write_text(CONFIG.format(root=tmp_path))
    return tmp_path


def _write(root, rel, *, old=False):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("x\n")
    if old:
        os.utime(p, OLD)
    return p


def _ask(box):
    return sg.main([str(box / "captures"), "15", str(box / "config.yaml")])


@pytest.mark.parametrize("rel", [DATALOG + ".part", "captures/cpap-raw/cpap-raw-S1.jsonl"])
def test_a_live_cpap_file_is_a_recording_until_it_settles(box, capsys, rel):
    p = _write(box, rel)
    assert _ask(box) == 4
    assert f"RECORDING IN PROGRESS — {p} changed" in capsys.readouterr().out
    os.utime(p, OLD)
    assert _ask(box) == 0


@pytest.mark.parametrize(
    "rel",
    [
        DATALOG,  # closed: the sink renamed it
        "captures/cpap-ble/ResMed_AS11_SYNTH_20300102_013504.bin",
        "captures/cpap-ble/other.jsonl",
        "captures/cpap-raw/other.edf.part",
        "captures/cpap-raw/older/cpap-raw-S0.jsonl",  # the sink writes no folder below its own
        "captures/cpap/DATALOG/20300102/20300102_220000_BRP.edf",
        "captures/cpap-spool/cpap_spool_ledger.jsonl",
        "captures/stored/Polar_VeritySense_SYNTH_20300102051321_STORED.txt",
    ],
)
def test_a_finished_or_a_pulled_file_is_no_recording(box, rel):
    _write(box, rel)
    assert _ask(box) == 0


def test_the_real_raw_sink_is_seen_from_its_first_row(box):
    os.makedirs(box / "captures/cpap-raw")
    path = str(box / "captures/cpap-raw/cpap-raw-S1.jsonl")
    sink = cpap_record.RawRecordSink(path, device_id="SYNTH", session_id="S1", provenance={})
    sink.open({1: ("flow", "Flow", "L/s")}, 25.0)
    try:
        assert _ask(box) == 4
    finally:
        sink.close()


def test_the_real_edf_sink_is_seen_until_it_closes(box):
    sink = cpap_edf_writer.EdfSink(str(box / "captures/cpap-ble"), "SN01", record_seconds=1)
    sink.open({}, 25.0)
    channels = {"PatientFlow": [0.1] * 25, "MaskPressure": [5.0] * 25}
    sink.on_batch({"start_time": "2030-01-02T22:00:00", "interval_ms": 40, "channels": channels})
    sink.settle()
    assert _ask(box) == 4, "PENDING, the folder of a scale that is not verified, lies below edf_dir too"
    sink.close()
    assert _ask(box) == 0


def test_the_quiet_answer_names_the_folders_it_read(box, capsys):
    os.makedirs(box / "captures/cpap-ble")
    assert _ask(box) == 0
    caps = box / "captures"
    assert f"Live CPAP stream: {caps}/cpap-ble, {caps}/cpap-raw (not there yet)\n" in capsys.readouterr().out


@pytest.mark.parametrize(
    "text", ["root: /x\n", "cpap:\n", "cpap:\n  ble_stream:\n", "cpap:\n  ble_stream: {edf_dir: ''}\n"]
)
def test_a_config_that_names_no_folder_asks_nothing(box, capsys, text):
    (box / "config.yaml").write_text(text)
    _write(box, DATALOG + ".part")
    assert _ask(box) == 0
    assert "the config names no folder for it" in capsys.readouterr().out


@pytest.mark.parametrize(
    "text, why",
    [
        (None, "No such file"),
        ("cpap: [", "config.yaml: "),
        ("", "the file is not a mapping"),
        ("cpap: 3\n", "cpap.ble_stream is not a mapping"),
        ("cpap: {ble_stream: 3}\n", "cpap.ble_stream is not a mapping"),
        ("cpap: {ble_stream: {edf_dir: 3}}\n", "the path of cpap.ble_stream.edf_dir is not text"),
        (
            "root: 3\ncpap: {ble_stream: {raw_record_dir: a}}\n",
            "the path of cpap.ble_stream.raw_record_dir is not text",
        ),
    ],
)
def test_a_config_that_does_not_answer_refuses(box, capsys, text, why):
    if text is None:
        (box / "config.yaml").unlink()
    else:
        (box / "config.yaml").write_text(text)
    assert _ask(box) == 3
    out = capsys.readouterr().out
    assert "THE CONFIG CANNOT BE READ" in out and why in out


@pytest.mark.skipif(os.geteuid() == 0, reason="as root every directory lists")
@pytest.mark.parametrize("shut", ["captures/cpap-ble", "captures/cpap-ble/DATALOG/20300102"])
@pytest.mark.parametrize("mode", [0o000, 0o444])
def test_a_folder_that_refuses_the_read_refuses(box, capsys, shut, mode):
    _write(box, DATALOG + ".part", old=True)
    (box / shut).chmod(mode)
    try:
        assert _ask(box) == 3
    finally:
        (box / shut).chmod(0o755)
    assert "CANNOT BE READ" in capsys.readouterr().out


@pytest.mark.skipif(os.geteuid() == 0, reason="as root every directory opens")
def test_a_named_folder_that_refuses_its_stat_is_not_an_absent_one(box, capsys):
    """A parent that lets nobody in hides the folder. Nobody can say that the folder is not there."""
    shut = box / "shut"
    (shut / "raw").mkdir(parents=True)
    (box / "config.yaml").write_text(f"cpap: {{ble_stream: {{raw_record_dir: {shut}/raw}}}}\n")
    shut.chmod(0o000)
    try:
        assert _ask(box) == 3
    finally:
        shut.chmod(0o755)
    assert "THE CAPTURES TREE CANNOT BE READ" in capsys.readouterr().out


@pytest.mark.parametrize("folder", ["captures/cpap-ble", "/elsewhere/cpap-ble"])
@pytest.mark.parametrize("root", ["/srv/box", None])
def test_the_folder_rule_is_the_rule_of_the_daemon(tmp_path, folder, root):
    path = tmp_path / "config.yaml"
    path.write_text((f"root: {root}\n" if root else "") + f"cpap: {{ble_stream: {{edf_dir: {folder}}}}}\n")
    want = capture.resolve_cpap_dir(folder, capture._cpap_box_root({"root": root}, str(path)))
    assert sg.live_cpap_sinks(str(path)) == [(want, ".edf.part")]


# ── the three callers, each with the real guard ───────────────────────────────────────────────────


def _stubs(box, sudo):
    b = box / "bin"
    b.mkdir()
    names = ("systemctl", "install", "apt-get", "journalctl", "sleep", "visudo", "stat", "chown", "gpg")
    bodies = {**dict.fromkeys(names, ":"), "id": "echo 0", "curl": "echo tepna_heartbeat_ms", "sudo": sudo}
    for name, body in bodies.items():
        (b / name).write_text(f'#!/bin/sh\necho "{name} $*" >> "{box}/calls.log"\n{body}\n')
        (b / name).chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("TEPNA_")}
    return {**env, "PATH": f"{b}:{os.environ['PATH']}", "TMPDIR": str(box)}


def _night_seal(box):
    app = box / "capture-host"
    for d in ("deploy", "systemd"):
        os.makedirs(app / d)
    units = ("systemd/tepna-seal-audit.service", "systemd/tepna-seal-audit.timer")
    for f in ("deploy/seal_config.py", "deploy/seal_guard.py", *units):
        os.symlink(os.path.join(HERE, f), app / f)
    (app / "sealbox.py").write_text("# stub\n")
    (app / "capture.py").write_text("async def seal_poller(cfg, root):\n")
    return "enable-night-seal.sh", {
        "TEPNA_SEAL_ROOT": str(box),
        "TEPNA_SEAL_CONFIG": str(box / "config.yaml"),
        "TEPNA_SEAL_PY": sys.executable,
        "TEPNA_SEAL_CAPTURES": str(box / "captures"),
        "TEPNA_SEAL_AUDIT_DIR": str(box / "audit"),
        "TEPNA_ETC_SYSTEMD": str(box / "etc"),
    }


def _metrics(box):
    return "enable-metrics.sh", {
        "TEPNA_METRICS_ETC": str(box / "etc"),
        "TEPNA_METRICS_APP": HERE,
        "TEPNA_METRICS_PY": sys.executable,
        "TEPNA_METRICS_CAPTURES": str(box / "captures"),
        "TEPNA_METRICS_CONFIG": str(box / "config.yaml"),
    }


def _clock(box):
    # Its captures path is fixed, so the stub of `sudo` puts the made-up one there. It keeps the rest.
    return "enable-clock-control.sh", {"TEPNA_SRC": str(box), "TEPNA_ETC_SYSTEMD": str(box / "etc")}


@pytest.mark.skipif(os.geteuid() == 0, reason="as root an absent stub would touch this computer")
@pytest.mark.parametrize("caller", [_night_seal, _metrics, _clock])
def test_each_caller_passes_the_config_and_stops_for_a_live_stream(box, caller):
    guard = f'"{sys.executable}" "{HERE}/deploy/seal_guard.py" "{box}/captures" "$6" "$7"'
    env = _stubs(box, f'case "$4" in *seal_guard.py) {guard}; exit $? ;; esac')
    script, seams = caller(box)
    _write(box, DATALOG + ".part")
    cmd = ["bash", os.path.join(HERE, "deploy", script)]
    r = subprocess.run(cmd, capture_output=True, text=True, env={**env, **seams})
    assert r.returncode == 5, r.stdout + r.stderr
    assert "RECORDING IN PROGRESS" in r.stdout and ".edf.part" in r.stdout
    log = box / "calls.log"
    calls = log.read_text().splitlines() if log.exists() else []
    assert not [c for c in calls if c.startswith(("systemctl", "install", "apt-get", "visudo"))]
