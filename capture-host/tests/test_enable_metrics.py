# tepna-capture — tests/test_enable_metrics.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""deploy/enable-metrics.sh — Prometheus, and Grafana on request, beside the capture daemon.

The script runs as root on the box that records. So each test drives the real script under seams, with
every command that reaches the host (`apt-get`, `systemctl`, `dpkg`, `curl`, `gpg`, `sleep`) a stub."""

import json
import os
import re
import stat
import subprocess
import sys

import pytest
import yaml

import metrics_text

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENABLER = os.path.join(HERE, "deploy", "enable-metrics.sh")
KIT = os.path.join(HERE, "deploy", "metrics")
FPR = "B53AE77BADB630A683046005963FA27710458545"
PROM_FILES = {"prometheus/tepna.yml", "systemd/system/prometheus.service.d/tepna.conf"}
GRAF_FILES = {
    "apt/keyrings/grafana.asc",
    "apt/preferences.d/tepna-grafana",
    "apt/sources.list.d/grafana.list",
    "systemd/system/grafana-server.service.d/tepna.conf",
    "grafana/provisioning/datasources/tepna.yaml",
    "grafana/provisioning/dashboards/tepna.yaml",
    "grafana/tepna/capture.json",
}


def _stub(bin_dir, name, body):
    p = bin_dir / name
    p.write_text("#!/bin/sh\n" + body)
    p.chmod(p.stat().st_mode | stat.S_IEXEC)


def _kit(name):
    with open(os.path.join(KIT, name), encoding="utf-8") as fh:
        return fh.read()


def _box(tmp_path, *, daemon=True, up="1", keys=(FPR,), health="ok", fails=""):
    """A box under tmp_path. `fails` is a shell pattern of the calls that exit 1."""
    bin_dir, etc, calls = tmp_path / "bin", tmp_path / "etc", tmp_path / "calls.log"
    bin_dir.mkdir()
    log = f'echo "$(basename "$0") $*" >> "{calls}"\ncase "$(basename "$0") $*" in {fails or "none"}) exit 1 ;; esac\n'
    # apt-get records what is on disk when it runs: the drop-in must be there before the package
    _stub(
        bin_dir, "apt-get", log + f'(cd "{etc}" && find . -type f | sort) > "{tmp_path}/at-$1-$(echo "$*" | wc -w)"\n'
    )
    for name in ("systemctl", "dpkg"):
        _stub(bin_dir, name, log)
    _stub(bin_dir, "sleep", "exit 0\n")
    colons = "".join(
        f"pub:-:3072:1:X:1:::-:::scSC::::::23::0:\nfpr:::::::::{k}:\nsub:-:\nfpr:::::::::{'0' * 40}:\n" for k in keys
    )
    _stub(bin_dir, "gpg", f"cat <<'K'\n{colons}K\n")
    metrics = "echo 'tepna_heartbeat_ms 1'" if daemon else "exit 7"
    answer = '{"data":{"result":[{"value":[1.5,"%s"]}]}}' % up
    _stub(
        bin_dir,
        "curl",
        log
        + f"case \"$*\" in\n*8760/metrics*) {metrics} ;;\n*9090*) echo '{answer}' ;;\n"
        + f'*3000*) echo \'{{"database": "{health}"}}\' ;;\n'
        + '*gpg.key*) while [ "$1" != -o ]; do shift; done; echo KEY > "$2" ;;\nesac\n',
    )
    cap = tmp_path / "captures" / "2026-01-02"
    cap.mkdir(parents=True)
    old = cap / "H10_ECG.txt"
    old.write_text("x\n")
    os.utime(old, (1_700_000_000, 1_700_000_000))
    (tmp_path / "config.yaml").write_text("root: /srv/tepna\n")
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "TEPNA_METRICS_ETC": str(etc),
        "TEPNA_METRICS_APP": HERE,
        "TEPNA_METRICS_PY": sys.executable,
        "TEPNA_METRICS_CAPTURES": str(tmp_path / "captures"),
        "TEPNA_METRICS_CONFIG": str(tmp_path / "config.yaml"),
        "TEPNA_METRICS_WAIT": "2",
    }
    return env


def _run(env, *args):
    return subprocess.run(["bash", ENABLER, *args], capture_output=True, text=True, env=env)


def _files(tmp_path):
    etc = tmp_path / "etc"
    return {str(p.relative_to(etc)) for p in etc.rglob("*") if p.is_file()}


def _changes(tmp_path):
    """The calls that change the host, in order."""
    p = tmp_path / "calls.log"
    lines = p.read_text().splitlines() if p.exists() else []
    return [ln for ln in lines if not ln.startswith(("curl ", "dpkg -s", "systemctl cat"))]


@pytest.mark.skipif(os.geteuid() == 0, reason="as root the script would really touch the box")
def test_the_script_refuses_the_real_box_without_root():
    env = {k: v for k, v in os.environ.items() if not k.startswith("TEPNA_")}
    r = _run(env)
    assert r.returncode == 1 and "run with sudo" in r.stdout


@pytest.mark.parametrize("args", [("--now",), ("--remove", "--dry-run"), ("--grafana", "--remove")])
def test_a_wrong_argument_is_refused_first(tmp_path, args):
    assert _run(_box(tmp_path), *args).returncode == 2
    assert _files(tmp_path) == set() and _changes(tmp_path) == []


def test_prometheus_alone(tmp_path):
    r = _run(_box(tmp_path))
    assert r.returncode == 0, r.stdout + r.stderr
    assert _files(tmp_path) == PROM_FILES
    assert _changes(tmp_path) == [
        "systemctl daemon-reload",
        "apt-get update",
        "apt-get install -y --no-install-recommends prometheus",
        "systemctl enable prometheus.service",
        "systemctl restart prometheus.service",
    ]
    assert "Prometheus scrapes the daemon" in r.stdout and "admin / admin" not in r.stdout


def test_the_loopback_binding_is_on_disk_before_the_package(tmp_path):
    assert _run(_box(tmp_path)).returncode == 0
    seen = (tmp_path / "at-install-4").read_text()
    assert all(f"./{f}" in seen for f in PROM_FILES)


def test_grafana_on_request(tmp_path):
    r = _run(_box(tmp_path), "--grafana")
    assert r.returncode == 0, r.stdout + r.stderr
    assert _files(tmp_path) == PROM_FILES | GRAF_FILES
    etc = tmp_path / "etc"
    assert (etc / "apt/keyrings/grafana.asc").read_text() == "KEY\n"
    assert (etc / "apt/keyrings/grafana.asc").stat().st_mode & 0o777 == 0o644  # apt reads it as another user
    assert (etc / "apt/sources.list.d/grafana.list").read_text() == (
        "deb [signed-by=/etc/apt/keyrings/grafana.asc] https://apt.grafana.com stable main\n"
    )
    assert _changes(tmp_path)[5:] == [
        "apt-get update",
        "apt-get install -y --no-install-recommends grafana",
        "systemctl daemon-reload",
        "systemctl enable grafana-server.service",
        "systemctl restart grafana-server.service",
    ]
    assert "Grafana answers" in r.stdout


@pytest.mark.parametrize("keys", [(), ("A" * 40,), (FPR, "A" * 40), ("A" * 40, FPR)])
def test_a_key_that_is_not_the_pinned_one_installs_nothing_of_grafana(tmp_path, keys):
    r = _run(_box(tmp_path, keys=keys), "--grafana")
    assert r.returncode == 4 and "not the pinned key" in r.stdout
    assert _files(tmp_path) == PROM_FILES
    assert not [c for c in _changes(tmp_path) if "grafana" in c]


def test_a_recording_in_progress_changes_nothing(tmp_path):
    env = _box(tmp_path)
    (tmp_path / "captures" / "2026-01-02" / "H10_ECG.txt").write_text("fresh\n")
    r = _run(env)
    assert r.returncode == 5, r.stdout + r.stderr
    assert _files(tmp_path) == set() and _changes(tmp_path) == []


def test_an_unreadable_captures_tree_is_not_a_quiet_box(tmp_path):
    env = _box(tmp_path)
    env["TEPNA_METRICS_CAPTURES"] = str(tmp_path / "bin")  # it exists, and it holds no night
    assert _run(env).returncode == 5
    assert _changes(tmp_path) == []


def test_a_daemon_without_metrics_is_named(tmp_path):
    r = _run(_box(tmp_path, daemon=False))
    assert r.returncode == 3 and "ABSENT: the daemon's metrics" in r.stdout
    assert _files(tmp_path) == set() and _changes(tmp_path) == []


def test_an_absent_input_is_named(tmp_path):
    env = _box(tmp_path)
    env["TEPNA_METRICS_CAPTURES"] = str(tmp_path / "nowhere")
    r = _run(env)
    assert r.returncode == 3 and f"ABSENT: {tmp_path}/nowhere" in r.stdout
    assert _changes(tmp_path) == []


@pytest.mark.parametrize("args, files", [((), PROM_FILES), (("--grafana",), PROM_FILES | GRAF_FILES)])
def test_a_dry_run_names_each_file_and_changes_nothing(tmp_path, args, files):
    r = _run(_box(tmp_path), "--dry-run", *args)
    assert r.returncode == 0, r.stdout + r.stderr
    named = {ln.split("etc/", 1)[1] for ln in r.stdout.splitlines() if "would write" in ln}
    assert named == files
    assert _files(tmp_path) == set() and _changes(tmp_path) == []


@pytest.mark.parametrize("up", ["0", "10", ""])
def test_a_target_that_is_down_is_unconfirmed(tmp_path, up):
    r = _run(_box(tmp_path, up=up))
    assert r.returncode == 7 and "UNCONFIRMED" in r.stdout


def test_a_grafana_that_does_not_answer_is_unconfirmed(tmp_path):
    r = _run(_box(tmp_path, health="failing"), "--grafana")
    assert r.returncode == 7 and "Grafana did not answer" in r.stdout


@pytest.mark.parametrize(
    "fails, last",
    [
        ('"systemctl daemon-reload"', "systemctl daemon-reload"),
        ('"apt-get update"', "apt-get update"),
        ("*recommends\\ prometheus", "apt-get install -y --no-install-recommends prometheus"),
        ("*enable\\ prometheus*", "systemctl enable prometheus.service"),
        ("*restart\\ prometheus*", "systemctl restart prometheus.service"),
        ("*recommends\\ grafana", "apt-get install -y --no-install-recommends grafana"),
        ("*enable\\ grafana*", "systemctl enable grafana-server.service"),
        ("*restart\\ grafana*", "systemctl restart grafana-server.service"),
    ],
)
def test_a_step_that_fails_ends_the_run(tmp_path, fails, last):
    r = _run(_box(tmp_path, fails=fails), "--grafana")
    assert r.returncode == 4 and "✗" in r.stdout
    assert _changes(tmp_path)[-1] == last


def test_remove_takes_out_what_the_install_put_in(tmp_path):
    env = _box(tmp_path)
    assert _run(env, "--grafana").returncode == 0
    (tmp_path / "etc" / "prometheus" / "prometheus.yml").write_text("of the package\n")
    (tmp_path / "calls.log").unlink()
    r = _run(env, "--remove")
    assert r.returncode == 0, r.stdout + r.stderr
    assert _files(tmp_path) == {"prometheus/prometheus.yml"}
    assert _changes(tmp_path) == [
        "systemctl disable --now grafana-server.service",
        "systemctl disable --now prometheus.service",
        "apt-get remove -y grafana",
        "apt-get remove -y prometheus",
        "systemctl daemon-reload",
    ]


@pytest.mark.parametrize("fails", ["*disable*prometheus*", "*remove*prometheus"])
def test_a_removal_that_fails_keeps_the_loopback_binding(tmp_path, fails):
    env = _box(tmp_path)
    assert _run(env).returncode == 0
    curl_free = _box_again(tmp_path, fails)
    r = _run(curl_free, "--remove")
    assert r.returncode == 4 and "configuration stays" in r.stdout
    assert _files(tmp_path) == PROM_FILES


def _box_again(tmp_path, fails):
    """The same box, with other failures."""
    for name in ("systemctl", "apt-get"):
        p = tmp_path / "bin" / name
        p.write_text(p.read_text().replace("in none)", f"in {fails})"))
    return {
        **os.environ,
        "PATH": f"{tmp_path / 'bin'}:{os.environ['PATH']}",
        "TEPNA_METRICS_ETC": str(tmp_path / "etc"),
        "TEPNA_METRICS_APP": HERE,
        "TEPNA_METRICS_PY": sys.executable,
        "TEPNA_METRICS_CAPTURES": str(tmp_path / "captures"),
        "TEPNA_METRICS_CONFIG": str(tmp_path / "config.yaml"),
    }


def test_remove_on_a_box_without_the_packages(tmp_path):
    env = _box(tmp_path, fails="systemctl\\ cat*|dpkg*")
    assert _run(env, "--remove").returncode == 0
    assert _changes(tmp_path) == ["systemctl daemon-reload"]


def test_a_removal_during_a_recording_changes_nothing(tmp_path):
    env = _box(tmp_path)
    assert _run(env, "--grafana").returncode == 0
    (tmp_path / "calls.log").unlink()
    (tmp_path / "captures" / "2026-01-02" / "H10_ECG.txt").write_text("fresh\n")
    r = _run(env, "--remove")
    assert r.returncode == 5, r.stdout + r.stderr
    assert _files(tmp_path) == PROM_FILES | GRAF_FILES and _changes(tmp_path) == []


@pytest.mark.parametrize("seam", ["TEPNA_METRICS_PY", "TEPNA_METRICS_CAPTURES", "TEPNA_METRICS_CONFIG"])
def test_a_removal_whose_guard_cannot_look_is_refused_by_name(tmp_path, seam):
    env = _box(tmp_path)
    env[seam] = str(tmp_path / "nowhere")
    r = _run(env, "--remove")
    assert r.returncode == 3 and f"ABSENT: {tmp_path}/nowhere" in r.stdout
    assert _changes(tmp_path) == []


@pytest.mark.parametrize("fails, stays", [("*recommends\\ grafana", True), ("*recommends\\ prometheus", False)])
def test_a_failed_grafana_install_says_that_its_source_stays(tmp_path, fails, stays):
    r = _run(_box(tmp_path, fails=fails), "--grafana")
    assert r.returncode == 4
    assert ("The apt source of Grafana stays on the box" in r.stdout) is stays
    assert ("apt/sources.list.d/grafana.list" in _files(tmp_path)) is stays


def test_the_source_of_grafana_gives_one_package_only():
    records = [r for r in _kit("grafana-apt-pin").split("\n\n") if r.strip()]
    got = [dict(re.findall(r"^([A-Z][A-Za-z-]+): (.+)$", r, re.M)) for r in records]
    assert [(r["Package"], r["Pin"], r["Pin-Priority"]) for r in got] == [
        ("grafana", "origin apt.grafana.com", "500"),
        ("*", "origin apt.grafana.com", "-1"),
    ]


def test_no_step_names_the_capture_daemon():
    with open(ENABLER, encoding="utf-8") as fh:
        code = "\n".join(ln for ln in fh if not ln.lstrip().startswith("#"))
    assert "tepna-capture" not in code
    assert "NEEDRESTART_SUSPEND=1" in code


def test_each_service_listens_on_loopback_and_gives_way_to_capture():
    prom, graf = _kit("prometheus-dropin.conf"), _kit("grafana-dropin.conf")
    starts = [ln for ln in prom.splitlines() if ln.startswith("ExecStart=")]
    assert starts[0] == "ExecStart=" and len(starts) == 2  # the empty line clears the command of the package
    assert re.findall(r"--web\.listen-address=(\S+)", starts[1]) == ["127.0.0.1:9090"]
    assert "--config.file=/etc/prometheus/tepna.yml" in starts[1] and "--storage.tsdb.retention.size=" in starts[1]
    assert "Environment=GF_SERVER_HTTP_ADDR=127.0.0.1\n" in graf
    assert "Environment=GF_SECURITY_DISABLE_GRAVATAR=true\n" in graf
    assert "Environment=GF_SNAPSHOTS_EXTERNAL_ENABLED=false\n" in graf
    for conf in (prom, graf):
        assert "OOMScoreAdjust=500\n" in conf and re.search(r"^MemoryMax=\d+M$", conf, re.M)


def test_the_scrape_reads_the_daemon():
    (job,) = yaml.safe_load(_kit("prometheus.yml"))["scrape_configs"]
    assert job["job_name"] == "tepna" and job["metrics_path"] == "/metrics"
    assert job["static_configs"] == [{"targets": ["127.0.0.1:8760"]}]


def test_the_dashboard_draws_only_families_that_the_daemon_exports():
    (source,) = yaml.safe_load(_kit("grafana-datasource.yaml"))["datasources"]
    (provider,) = yaml.safe_load(_kit("grafana-dashboards.yaml"))["providers"]
    assert source["url"] == "http://127.0.0.1:9090" and provider["options"]["path"] == "/etc/grafana/tepna"
    panels = json.loads(_kit("grafana-dashboard.json"))["panels"]
    names = set()
    for p in panels:
        assert p["datasource"]["uid"] == source["uid"]
        # an absent sample draws a gap, never a line across it
        assert p["fieldConfig"]["defaults"]["custom"]["spanNulls"] is False
        for t in p["targets"]:
            assert t["datasource"]["uid"] == source["uid"]
            names |= set(re.findall(r"tepna_\w+", t["expr"]))
    assert names and names <= set(metrics_text.FAMILIES)
