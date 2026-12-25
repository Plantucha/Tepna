# tepna-capture — tests/test_tepna_report_sh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# tepna-report.sh — the morning report's plumbing. `night_report.py` is unit-tested next door as pure
# functions; what cannot be tested there is what this script alone owns:
#
#   * THE SECRET. The webhook URL carries a token. It is read from config.yaml and must appear in
#     NOTHING the script produces — not stdout, not stderr, not the report file. That is asserted here
#     against a distinctive fake token, because a leak of this kind is invisible until it is public.
#   * WHICH NIGHT. The newest dated directory, not `date -d yesterday`: a box that was off would
#     otherwise report an empty night that never existed.
#   * WHAT COUNTS AS FAILURE. Alerts disabled is a SUCCESS — the report was still written — while a
#     configured send that fails is exit 5. Getting that backwards would put a permanent red in
#     `systemctl --failed` for a choice the operator made.

import http.server
import os
import subprocess
import sys
import threading

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(HERE, "tepna-report.sh")
TOKEN = "tk_SECRET_do_not_leak_9f3a"  # distinctive enough that a substring search is decisive

# `class_b` carries one EXAMINED-and-clean block, not `[]`. An empty list means the producer examined
# NOTHING (`class_b_quality` skips an unreadable/headerless/short file with `continue`), which reads
# `unknown` since 2026-09-23 — so an empty fixture would make this test about the refusal instead of
# about the shell wrapper it is named for.
SUMMARY = (
    '{"night":"2026-09-06","devices":[{"name":"Wellue O2Ring-S",'
    '"streams":{"spo2":34964}}],'
    '"class_b":[{"stream":"ppg","held":null,"rows":0,"clips":{"ppg":0},'
    '"file":"Wellue_O2Ring-S_S8AW2100_20260906034935_PPG.txt","columns":1}]}'
)


def _run(tmp_path, *args, nights=("2026-09-06",), enabled=False, url=None, summary=SUMMARY, python=None, config=None):
    """The REAL layout: `root` is the base and the nights are one level down, under `captures/`.

    ⚠️ This fixture used to point `root` straight at the captures directory, which made every test
    pass against a tree no box has. `writers.night_dir` writes `<root>/captures/<YYYY-MM-DD>` and the
    daemon's config carries `root: /srv/tepna`, so a script searching `<root>` finds nothing on a real
    box and exits 4 — "nothing to report", every morning, indistinguishable from a night that never
    recorded. The fixture is the thing that decides whether this test file can see that bug at all.
    """
    base = tmp_path / "srv"
    root = base / "captures"
    root.mkdir(parents=True, exist_ok=True)
    for n in nights:
        d = root / n
        d.mkdir(exist_ok=True)
        if summary is not None:
            (d / "QC-SUMMARY.json").write_text(summary, encoding="utf-8")
    cfg = tmp_path / "config.yaml"
    lines = ["root: %s" % base, "alerts:", "  enabled: %s" % ("true" if enabled else "false")]
    if url:
        lines.append("  webhook_url: %s" % url)
    cfg.write_text("\n".join(lines) + "\n" if config is None else config, encoding="utf-8")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    syslog = tmp_path / "syslog.txt"
    (bin_dir / "logger").write_text('#!/bin/sh\nshift 2; shift; echo "$*" >> "%s"\n' % syslog)
    (bin_dir / "logger").chmod(0o755)
    # `TEPNA_PYTHON` is this interpreter, not the venv beside the script. Under `mutate_diff.py` the
    # script runs from a mutants tree that has no `.venv`, so the fallback would pick a system python3
    # without `mutmut` and every mutated `night_report.py` would die on import — which the mutation
    # gate reports as "0 tested", not as "all killed". Handing over `sys.executable` is what lets these
    # subprocess tests actually kill mutants.
    env = {
        **os.environ,
        "PATH": "%s:%s" % (bin_dir, os.environ["PATH"]),
        "TEPNA_CONFIG": str(cfg),
        "TEPNA_PYTHON": python or sys.executable,
    }
    r = subprocess.run(["bash", SH, *args], capture_output=True, text=True, env=env, timeout=120)
    return r, root, (syslog.read_text(encoding="utf-8") if syslog.exists() else "")


def test_the_night_is_found_under_root_SLASH_captures_and_not_under_root(tmp_path):
    """The layout check, stated on its own so it cannot be lost in a refactor of the fixture. A night
    directory sitting directly under `root` must NOT be picked up — that path exists on no box, and a
    script that accepts it would keep passing while reporting nothing in production."""
    base = tmp_path / "srv"
    (base / "captures" / "2026-09-06").mkdir(parents=True)
    (base / "captures" / "2026-09-06" / "QC-SUMMARY.json").write_text(SUMMARY, encoding="utf-8")
    decoy = base / "2026-09-99"  # not a real date, and not where nights live
    decoy.mkdir()
    cfg = tmp_path / "config.yaml"
    cfg.write_text("root: %s\nalerts:\n  enabled: false\n" % base, encoding="utf-8")
    r = subprocess.run(
        ["bash", SH],
        capture_output=True,
        text=True,
        timeout=120,
        env={**os.environ, "TEPNA_CONFIG": str(cfg), "TEPNA_PYTHON": sys.executable},
    )
    assert r.returncode == 0, r.stderr
    assert (base / "captures" / "2026-09-06" / "NIGHT-REPORT.txt").exists()
    assert not (decoy / "NIGHT-REPORT.txt").exists()


def test_it_writes_the_report_and_logs_the_line_with_alerts_disabled(tmp_path):
    r, root, log = _run(tmp_path)
    assert r.returncode == 0, r.stderr
    body = (root / "2026-09-06" / "NIGHT-REPORT.txt").read_text(encoding="utf-8")
    assert body.splitlines()[0] == "2026-09-06: ring 9.7 h, 0 spans, back-check ok, sniffer coverage unknown ?"
    assert "2026-09-06: ring 9.7 h" in log, "the line goes to the journal, not only to the file"
    assert "nothing sent" in r.stderr


def test_alerts_disabled_is_a_SUCCESS_not_a_failure(tmp_path):
    """A box with no webhook still wrote its report. Exiting non-zero here would leave a permanent red
    in `systemctl --failed` for a configuration the operator chose."""
    r, _, _ = _run(tmp_path, enabled=False)
    assert r.returncode == 0


def test_the_webhook_token_appears_in_NOTHING_the_script_produces(tmp_path):
    """The leak this file exists to prevent. The URL is read, handed to the notifier, and must not
    reach stdout, stderr, the journal line or the report file — a send is ATTEMPTED here (against a
    closed port) so the failure path is the one under test, which is where a careless error message
    would echo the URL."""
    r, root, log = _run(tmp_path, enabled=True, url="http://127.0.0.1:1/%s" % TOKEN)
    haystack = "\n".join(
        [r.stdout, r.stderr, log, (root / "2026-09-06" / "NIGHT-REPORT.txt").read_text(encoding="utf-8")]
    )
    assert TOKEN not in haystack, "the webhook token leaked into the script's own output"
    assert "127.0.0.1:1" not in haystack, "…and neither may the URL it lives in"


def test_a_configured_send_that_FAILS_is_exit_5(tmp_path):
    """Distinct from 'disabled': here the operator asked for a notification and did not get one."""
    r, _, log = _run(tmp_path, enabled=True, url="http://127.0.0.1:1/x")
    assert r.returncode == 5, r.stderr
    assert "could not be delivered" in log


def test_no_night_directory_at_all_is_exit_4_and_says_so(tmp_path):
    r, _, log = _run(tmp_path, nights=())
    assert r.returncode == 4
    assert "nothing to report" in log


def test_the_NEWEST_night_is_reported_and_an_explicit_one_overrides_it(tmp_path):
    """Newest, not `yesterday`: a box that was off for a week must report the night it actually has."""
    r, root, _ = _run(tmp_path, nights=("2026-09-04", "2026-09-06", "2026-09-05"))
    assert (root / "2026-09-06" / "NIGHT-REPORT.txt").exists()
    assert not (root / "2026-09-04" / "NIGHT-REPORT.txt").exists()
    r2, root2, _ = _run(tmp_path / "b", "2026-09-04", nights=("2026-09-04", "2026-09-06"))
    assert r2.returncode == 0
    assert (root2 / "2026-09-04" / "NIGHT-REPORT.txt").exists()


def test_a_night_with_no_summary_still_reports_unknowns_rather_than_failing(tmp_path):
    """The night the box crashed is exactly the night the line is read. It must be produced."""
    r, root, _ = _run(tmp_path, summary=None)
    assert r.returncode == 0
    body = (root / "2026-09-06" / "NIGHT-REPORT.txt").read_text(encoding="utf-8")
    assert "ring unknown h" in body and "back-check unknown" in body
    assert " 0 " not in body.splitlines()[0], "an absent night must not report a zero"


def test_the_default_night_is_the_one_with_a_recording_and_keeps_its_air_audit(tmp_path):
    """A night starts at 22:30 and opens no new sensor file after midnight. The daemon still opens the
    folder of the next date for its own logs, and the report of that folder has no recording and no audit."""
    caps = tmp_path / "srv" / "captures"
    (caps / "2026-12-22").mkdir(parents=True)
    (caps / "2026-12-21").mkdir()
    (caps / "2026-12-21" / "Polar_H10_0A1B2C3D_20261221223000_ECG.txt").write_text("x\n")
    (caps / "2026-12-22" / "Tepna_HOST_20261222000000_LINK.csv").write_text("x\n")
    (caps / "sniffer").mkdir()
    (caps / "sniffer" / "nightly-20261222-0300.pcap.verdict.txt").write_text(
        "AIR AUDIT: OK\n  coverage        : 0.93 (837 s)\n"
    )
    r, root, log = _run(tmp_path, nights=("2026-12-21", "2026-12-22"))
    assert r.returncode == 0, r.stderr
    assert (root / "2026-12-21" / "NIGHT-REPORT.txt").exists()
    assert not (root / "2026-12-22" / "NIGHT-REPORT.txt").exists()
    line = (root / "2026-12-21" / "NIGHT-REPORT.txt").read_text(encoding="utf-8").splitlines()[0]
    assert "sniffer coverage 0.93" in line, line


@pytest.mark.parametrize(
    "older, at, nights",
    [
        ("2026-12-18", "20261218223000", ("2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22")),
        ("2026-12-21", "20261221001000", ("2026-12-21", "2026-12-22")),
    ],
    ids=["a recording four days back", "the end of the night before, at 00:10"],
)
def test_a_last_night_with_no_recording_is_the_night_of_the_report(tmp_path, older, at, nights):
    """The title says "last night". The report of an older night would hide that the last one is lost."""
    caps = tmp_path / "srv" / "captures"
    for n in nights:
        (caps / n).mkdir(parents=True)
        (caps / n / ("Tepna_HOST_%s000000_LINK.csv" % n.replace("-", ""))).write_text("x\n")
    (caps / older / ("Polar_H10_0A1B2C3D_%s_ECG.txt" % at)).write_text("x\n")
    (caps / "sniffer").mkdir()
    (caps / "sniffer" / ("nightly-%s-0300.pcap.verdict.txt" % older.replace("-", ""))).write_text(
        "AIR AUDIT: OK\n  coverage        : 0.93 (837 s)\n"
    )
    r, root, log = _run(tmp_path, nights=nights)
    assert r.returncode == 0, r.stderr
    assert [n for n in nights if (root / n / "NIGHT-REPORT.txt").exists()] == ["2026-12-22"]
    assert "sniffer coverage unknown" in (root / "2026-12-22" / "NIGHT-REPORT.txt").read_text(encoding="utf-8")


# ── a crash of the report is not "nothing to report" (#23218 R1) ────────────────────────────────────
def _crashes_when(tmp_path, pattern, says="half a line"):
    """An interpreter that prints `says` and dies when its arguments match, and is real otherwise."""
    p = tmp_path / "python-that-crashes"
    p.write_text(
        '#!/bin/sh\ncase "$*" in %s) printf "%%s" "%s"; exit 1 ;; esac\nexec "%s" "$@"\n'
        % (pattern, says, sys.executable)
    )
    p.chmod(0o755)
    return str(p)


@pytest.fixture
def inbox():
    """A webhook on this machine that keeps each message."""
    got = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            got.append(self.rfile.read(int(self.headers["Content-Length"])).decode("utf-8"))
            self.send_response(200)
            self.end_headers()

        def log_message(self, *_a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield "http://127.0.0.1:%d/x" % srv.server_port, got
    srv.shutdown()
    srv.server_close()


@pytest.mark.parametrize("says", ["half a line", ""])
@pytest.mark.parametrize(
    "pattern,args,what",
    [
        ("*night_report.py*2026-09-06*", (), "the report of 2026-09-06"),
        ("*night_report.py*2026-09-06*", ("2026-09-06",), "the report of 2026-09-06"),
        ("*--newest*", (), "the search for the newest night"),
    ],
)
def test_a_CRASH_of_the_report_is_exit_6_and_the_operator_gets_a_line(tmp_path, inbox, pattern, args, what, says):
    url, got = inbox
    r, _, log = _run(tmp_path, *args, enabled=True, url=url, python=_crashes_when(tmp_path, pattern, says))
    want = "The morning report failed: %s stopped with an error. See the journal of tepna-report." % what
    assert r.returncode == 6, r.stderr
    assert log.splitlines() == [want], "the half line of the crashed report must not go out"
    assert len(got) == 1 and want in got[0]


def test_a_crash_keeps_its_code_when_the_line_cannot_go_out(tmp_path):
    py = _crashes_when(tmp_path, "*night_report.py*2026-09-06*")
    r, _, log = _run(tmp_path, enabled=True, url="http://127.0.0.1:1/x", python=py)
    assert r.returncode == 6 and "could not be delivered" in log
    r, _, _ = _run(tmp_path, python=py)
    assert r.returncode == 6, "with no webhook the unit is the only place that shows the crash"


def test_the_unit_counts_a_crash_as_a_FAILURE_and_no_night_as_a_success():
    unit = open(os.path.join(HERE, "systemd", "tepna-report.service"), encoding="utf-8").read()
    (codes,) = [ln.split("=", 1)[1].split() for ln in unit.splitlines() if ln.startswith("SuccessExitStatus=")]
    assert "4" in codes and not {"1", "5", "6"} & set(codes)


def test_a_bad_byte_in_the_air_audit_does_not_cost_the_report(tmp_path):
    caps = tmp_path / "srv" / "captures"
    (caps / "2026-09-06").mkdir(parents=True)
    (caps / "2026-09-06" / "Polar_H10_0A1B2C3D_20260906230000_ECG.txt").write_text("x\n")
    (caps / "sniffer").mkdir()
    (caps / "sniffer" / "nightly-20260907-0300.pcap.verdict.txt").write_bytes(
        b"AIR AUDIT: OK\n  note: \xff\n  coverage        : 0.93 (837 s)\n"
    )
    r, root, log = _run(tmp_path)
    assert r.returncode == 0, r.stderr
    assert "sniffer coverage 0.93" in log


# ── a report without its file, and a config that cannot be used ──────────────────────────────────────


def test_a_report_whose_file_was_not_written_goes_out_whole_and_exits_6(tmp_path, inbox):
    url, got = inbox
    (tmp_path / "srv" / "captures" / "2026-09-06" / "NIGHT-REPORT.txt").mkdir(parents=True)
    r, _, log = _run(tmp_path, enabled=True, url=url)
    assert r.returncode == 6, r.stderr
    assert len(got) == 1 and "2026-09-06: ring 9.7 h" in got[0]
    assert "the report file was not written" in log and "The morning report failed" not in log
    r, _, _ = _run(tmp_path)
    assert r.returncode == 6 and "report written" not in r.stderr


@pytest.mark.parametrize(
    "config",
    [
        "root: /x\nalerts: {webhook_url: http://%s, enabled: true\n" % TOKEN,
        "- a\n- list\n",
        "just %s words\n" % TOKEN,
        "root: 5\n",
        "alerts: [%s]\n" % TOKEN,
        "alerts: !%s x\n" % TOKEN,
    ],
    ids=["does-not-parse", "a-list", "a-scalar", "root-is-a-number", "alerts-is-a-list", "the-error-quotes-the-file"],
)
def test_a_config_that_cannot_be_used_stops_before_the_report(tmp_path, config):
    """Read as the defaults, it moved the report to another folder and turned the alerts off, with exit 0."""
    ran = tmp_path / "ran"
    py = tmp_path / "python"
    py.write_text(
        '#!/bin/sh\ncase "$*" in *night_report.py*) : > "%s" ;; esac\nexec "%s" "$@"\n' % (ran, sys.executable)
    )
    py.chmod(0o755)
    r, root, log = _run(tmp_path, config=config, python=str(py))
    assert r.returncode == 6, r.stderr
    assert "cannot be used — no report was made and nothing was sent" in log
    assert not ran.exists() and not (root / "2026-09-06" / "NIGHT-REPORT.txt").exists()
    assert TOKEN not in r.stdout + r.stderr + log, "a parser error can quote the file"


def test_an_absent_config_still_means_the_defaults(tmp_path):
    """The program that makes the report only shows its arguments here, so no real folder is read."""
    py = tmp_path / "python"
    py.write_text(
        '#!/bin/sh\ncase "$*" in *night_report.py*) shift; echo "args: $*"; exit 0 ;; esac\nexec "%s" "$@"\n'
        % sys.executable
    )
    py.chmod(0o755)
    env = {**os.environ, "TEPNA_CONFIG": str(tmp_path / "absent.yaml"), "TEPNA_PYTHON": str(py)}
    env.pop("TEPNA_SNIFF_DIR", None)
    r = subprocess.run(["bash", SH, "1999-01-01"], capture_output=True, text=True, timeout=120, env=env)
    assert r.returncode == 0, r.stderr
    assert "args: /srv/tepna/captures 1999-01-01 /srv/tepna/captures/sniffer" in r.stderr
    assert "nothing sent" in r.stderr
