# tepna-capture — tests/test_tepna_btmon_sh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# tepna-btmon.sh — a NOPASSWD helper that runs a privileged capture and WRITES A FILE the caller
# names. That combination is the whole reason these tests exist: the argument validation is not a
# nicety, it is the security surface. A sudoers grant on this script means every guard below is the
# only thing standing between "record HCI traffic for a night" and "let a non-root caller aim a
# root-owned writer at a path of their choosing".
#
# Every guard rejects BEFORE btmon is invoked, so all of it is testable unprivileged — which is the
# point: a test that needed CAP_NET_RAW would have to be skipped exactly where the risk lives.
# `btmon` and the adapter tree are stubbed the way test_tepna_btreset_sh.py stubs its sysfs.

import os
import signal
import subprocess
import time

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(HERE, "tepna-btmon.sh")

pytestmark = pytest.mark.skipif(os.geteuid() == 0, reason="root ignores the seams, so it would reach the real adapter")


def _setup(tmp_path, *args, btmon_body=None, btmon_rc=0, stubs=None):
    """(argv, env) for the helper on a fake adapter tree, a fake capture root and a stub btmon."""
    sysfs = tmp_path / "sys"
    (sysfs / "hci1").mkdir(parents=True, exist_ok=True)
    outroot = tmp_path / "captures"
    outroot.mkdir(exist_ok=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    # The stub writes through to whatever -w names, so the size/empty logic is exercised for real.
    body = btmon_body if btmon_body is not None else 'printf "HCIDUMP" > "$out"'
    (bin_dir / "btmon").write_text(
        "#!/bin/sh\n"
        'out=""\n'
        'while [ $# -gt 0 ]; do case "$1" in -w) out="$2"; shift 2 ;; *) shift ;; esac; done\n'
        f"{body}\n"
        f"exit {btmon_rc}\n"
    )
    (bin_dir / "btmon").chmod(0o755)
    for name, text in (stubs or {}).items():
        (bin_dir / name).write_text("#!/bin/sh\n" + text + "\n")
        (bin_dir / name).chmod(0o755)
    (tmp_path / "spool").mkdir(exist_ok=True)
    env = dict(
        os.environ,
        TEPNA_BTMON_SYSFS=str(sysfs),
        TEPNA_BTMON_OUTROOT=str(outroot),
        TEPNA_BTMON_SPOOL=str(tmp_path / "spool"),
        PATH=f"{bin_dir}:{os.environ['PATH']}",
    )
    return ["bash", SH, *[str(a).replace("@OUT@", str(outroot)) for a in args]], env


def _run(tmp_path, *args, **kw):
    argv, env = _setup(tmp_path, *args, **kw)
    return subprocess.run(argv, capture_output=True, text=True, env=env, timeout=60)


# ── the security surface: every rejection ───────────────────────────────────────────────────────────
def test_a_capture_writes_and_reports_its_size(tmp_path):
    r = _run(tmp_path, "hci1", "1", "@OUT@/ok.btsnoop")
    assert r.returncode == 0, r.stderr
    assert "captured 7 bytes" in r.stdout
    assert (tmp_path / "captures" / "ok.btsnoop").read_text() == "HCIDUMP"


def test_an_output_outside_the_capture_root_is_refused(tmp_path):
    """The one that matters most: a root-owned writer must not be aimable at /etc or a dotfile."""
    r = _run(tmp_path, "hci1", "1", "/etc/cron.d/pwn")
    assert r.returncode == 2 and "output must be under" in r.stderr


def test_path_traversal_out_of_the_capture_root_is_refused(tmp_path):
    """`<root>/../../etc/x` is INSIDE the root by prefix and outside it in fact."""
    r = _run(tmp_path, "hci1", "1", "@OUT@/../../etc/pwn")
    assert r.returncode == 2 and ".." in r.stderr


def test_an_existing_file_is_never_overwritten(tmp_path):
    (tmp_path / "captures").mkdir(exist_ok=True)
    (tmp_path / "captures" / "night.btsnoop").write_text("last night")
    r = _run(tmp_path, "hci1", "1", "@OUT@/night.btsnoop")
    assert r.returncode == 2 and "refusing to overwrite" in r.stderr
    assert (tmp_path / "captures" / "night.btsnoop").read_text() == "last night"


def test_a_malformed_adapter_name_is_refused(tmp_path):
    """Exit 2 is the VALIDATION rejection. An empty adapter is a different thing — a MISSING argument,
    caught one line earlier by bash's `${1:?}` with exit 1 — so it is asserted separately below rather
    than folded in here; conflating them would let a validation regression hide behind the usage guard."""
    for bad in ("hci1; rm -rf /", "../hci1", "eth0", "hci", "hci1x"):
        r = _run(tmp_path, bad, "1", "@OUT@/x.btsnoop")
        assert r.returncode == 2, bad


def test_an_empty_adapter_is_refused_as_a_missing_argument(tmp_path):
    r = _run(tmp_path, "", "1", "@OUT@/x.btsnoop")
    assert r.returncode != 0
    assert "usage" in (r.stderr + r.stdout)


def test_a_nonexistent_adapter_is_refused_rather_than_recorded_empty(tmp_path):
    """btmon on an absent index writes an EMPTY file, which reads exactly like a quiet night."""
    r = _run(tmp_path, "hci7", "1", "@OUT@/x.btsnoop")
    assert r.returncode == 2 and "no such adapter" in r.stderr


def test_a_nonnumeric_or_zero_duration_is_refused(tmp_path):
    for bad in ("0", "-5", "abc", "1e9"):
        r = _run(tmp_path, "hci1", bad, "@OUT@/x.btsnoop")
        assert r.returncode == 2, bad


def test_the_duration_cap_is_enforced(tmp_path):
    """A forgotten invocation must not hold a privileged capture open for days."""
    r = _run(tmp_path, "hci1", "999999", "@OUT@/x.btsnoop")
    assert r.returncode == 2 and "exceeds the" in r.stderr


def test_a_missing_output_directory_is_refused(tmp_path):
    r = _run(tmp_path, "hci1", "1", "@OUT@/nope/x.btsnoop")
    assert r.returncode == 2 and "no such directory" in r.stderr


# ── outcome honesty ─────────────────────────────────────────────────────────────────────────────────
def test_an_empty_capture_is_reported_as_a_failure_not_a_success(tmp_path):
    """0 bytes and 'no traffic' are the same output otherwise — this repo's dominant defect."""
    r = _run(tmp_path, "hci1", "1", "@OUT@/empty.btsnoop", btmon_body=': > "$out"')
    assert r.returncode == 3
    assert "EMPTY" in r.stderr


def test_running_the_full_duration_is_success_not_failure(tmp_path):
    """`timeout` exits 124 when the command ran the whole time — which is the NORMAL outcome for a
    deliberately time-boxed capture. Treating it as an error would make every full run look broken."""
    r = _run(tmp_path, "hci1", "1", "@OUT@/full.btsnoop", btmon_body='printf "DATA" > "$out"; sleep 5', btmon_rc=0)
    assert r.returncode == 0, r.stderr
    assert "captured 4 bytes" in r.stdout


def test_a_real_btmon_failure_is_not_reported_as_a_capture(tmp_path):
    r = _run(tmp_path, "hci1", "1", "@OUT@/bad.btsnoop", btmon_body='printf "x" > "$out"', btmon_rc=7)
    assert r.returncode == 7 and "btmon failed" in r.stderr


def test_usage_is_printed_when_arguments_are_missing(tmp_path):
    r = _run(tmp_path)
    assert r.returncode != 0 and "usage" in (r.stderr + r.stdout)


# ── who writes what: root records in a folder of its own, the owner of the tree writes the copy ──────
# `id` says root here and `runuser` is a stub that names its call, so the tests need no root.
AS_ROOT = {
    "id": "echo root",
    "runuser": 'echo "$*" >> "$TEPNA_BTMON_SPOOL/../runuser"; shift 3; TEPNA_AS_OWNER=1 exec "$@"',
}


def test_btmon_records_into_a_private_folder_and_never_into_the_tree(tmp_path):
    body = f'echo "$out" > {tmp_path}/w; stat -c %a "$(dirname "$out")" >> {tmp_path}/w; printf D > "$out"'
    r = _run(tmp_path, "hci1", "1", "@OUT@/a.btsnoop", btmon_body=body)
    assert r.returncode == 0, r.stderr
    where, mode = (tmp_path / "w").read_text().splitlines()
    assert where.startswith(f"{tmp_path}/spool/tepna-btmon.") and mode == "700"
    assert list((tmp_path / "spool").iterdir()) == [], "the private folder goes after the copy"


def test_each_step_in_the_tree_runs_as_the_owner_of_the_tree(tmp_path):
    """The two checks and the copy. A root `test -e` would tell the caller which files exist anywhere."""
    r = _run(tmp_path, "hci1", "1", "@OUT@/a.btsnoop", stubs=AS_ROOT)
    assert r.returncode == 0, r.stderr
    me = subprocess.run(["id", "-un"], capture_output=True, text=True, check=True).stdout.strip()
    out = tmp_path / "captures"
    assert (tmp_path / "runuser").read_text().splitlines() == [
        f"-u {me} -- test -e {out}/a.btsnoop",
        f"-u {me} -- test -d {out}",
        f'-u {me} -- sh -c umask 022; set -C; cat > "$1" sh {out}/a.btsnoop',
    ]
    assert (out / "a.btsnoop").stat().st_mode & 0o777 == 0o644


def test_a_folder_that_becomes_a_link_during_the_recording_gets_no_write_of_root(tmp_path):
    """THE FAULT. The checks pass, then the folder turns into a link to a place that the owner cannot
    write. The copy fails with the rights of the owner, and the recording stays."""
    (tmp_path / "captures" / "d").mkdir(parents=True)
    target = tmp_path / "only-root-writes-here"
    target.mkdir(mode=0o555)
    swap = f'rmdir {tmp_path}/captures/d; ln -s {target} {tmp_path}/captures/d; printf REC > "$out"'
    r = _run(tmp_path, "hci1", "1", "@OUT@/d/a.btsnoop", btmon_body=swap, stubs=AS_ROOT)
    assert r.returncode == 4 and "could not write" in r.stderr
    assert list(target.iterdir()) == []
    kept = list((tmp_path / "spool").glob("*/rec.btsnoop"))
    assert [k.read_text() for k in kept] == ["REC"] and str(kept[0]) in r.stderr


def test_a_file_that_comes_up_during_the_recording_is_not_overwritten(tmp_path):
    body = f'printf other > {tmp_path}/captures/a.btsnoop; printf REC > "$out"'
    r = _run(tmp_path, "hci1", "1", "@OUT@/a.btsnoop", btmon_body=body)
    assert r.returncode == 4
    assert (tmp_path / "captures" / "a.btsnoop").read_text() == "other"


def test_a_tree_with_no_usable_owner_is_refused_before_btmon_runs(tmp_path):
    for says, why in (("root", "belongs to root"), ("UNKNOWN", "cannot tell who owns"), ("", "cannot tell who owns")):
        r = _run(tmp_path, "hci1", "1", "@OUT@/a.btsnoop", stubs={"stat": f"echo '{says}'"})
        assert r.returncode == 2 and why in r.stderr, says
        assert list((tmp_path / "spool").iterdir()) == []


def test_no_place_for_the_recording_is_a_refusal(tmp_path):
    argv, env = _setup(tmp_path, "hci1", "1", "@OUT@/a.btsnoop")
    env["TEPNA_BTMON_SPOOL"] = str(tmp_path / "absent")
    r = subprocess.run(argv, capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode == 2 and "cannot make a folder" in r.stderr


def _default_signals():
    """bash cannot trap a signal that was ignored when it started, and `nohup check.sh` ignores HUP."""
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, signal.SIG_DFL)


def test_a_stop_signal_ends_the_recording_and_hands_it_over(tmp_path):
    """The recording is no longer in the tree while btmon runs, so a stop must not lose it."""
    late = "trap 'sleep 0.4; printf END >> \"$out\"; exit 0' TERM"  # btmon writes its last bytes after the signal
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        out = tmp_path / "captures" / f"{sig.name}.btsnoop"
        body = f'{late}; printf PART > "$out"; touch {tmp_path}/{sig.name}; while :; do sleep 0.1; done'
        argv, env = _setup(tmp_path, "hci1", "50", out, btmon_body=body)
        t0 = time.monotonic()
        with subprocess.Popen(
            argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env, preexec_fn=_default_signals
        ) as p:
            while not (tmp_path / sig.name).exists() and time.monotonic() - t0 < 20:
                time.sleep(0.02)
            p.send_signal(sig)
            said, err = p.communicate(timeout=20)
        assert p.returncode == 0, (sig, err)
        assert "a signal stopped the recording before 50 s" in said
        assert out.read_text() == "PARTEND"
        assert list((tmp_path / "spool").iterdir()) == []


def test_a_btmon_that_failed_hands_over_the_part_it_wrote(tmp_path):
    r = _run(tmp_path, "hci1", "1", "@OUT@/bad.btsnoop", btmon_body='printf "x" > "$out"', btmon_rc=7)
    assert r.returncode == 7 and (tmp_path / "captures" / "bad.btsnoop").read_text() == "x"


def test_an_empty_recording_leaves_no_file_in_the_tree(tmp_path):
    _run(tmp_path, "hci1", "1", "@OUT@/empty.btsnoop", btmon_body=': > "$out"')
    assert list((tmp_path / "captures").iterdir()) == []


def test_root_ignores_each_seam():
    """A seam that root obeys lets the caller move the cap and the folder checks. bash makes EUID read-only,
    so this reads the source: each seam stands in the branch that is not root, and root sets its own PATH."""
    src = open(SH, encoding="utf-8").read()
    head, rest = src.split('if [ "$EUID" -ne 0 ]; then\n')
    seams, root = rest.split("else\n", 1)
    assert "TEPNA_" not in head.split("set -uo pipefail")[1] and "TEPNA_" not in root
    assert seams.count("TEPNA_") == 4
    assert root.startswith("  export PATH=/usr/sbin:/usr/bin:/sbin:/bin\nfi\n")
    for default in (
        "MAX_S=43200 ",
        "SYSFS=/sys/class/bluetooth\n",
        "OUTROOT=/srv/tepna/captures\n",
        "SPOOL_PARENT=/var/tmp ",
    ):
        assert f"\n{default}" in head
