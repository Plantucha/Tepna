# tepna-capture — tests/test_qc_child.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""qc_child: the night-QC work the daemon runs OFF its own process.

Every function here is called with plain data and returns plain data, because that is the only shape a
spawned child can be handed. These tests drive the module directly — the seam that decides WHERE it
runs is `capture._qc_offload` and lives in tests/test_qc_offload.py.
"""

import json
import os
import pathlib
import re
import subprocess
import sys

import pytest

import loss_audit
import nightqc
import qc_child
import solid_night
import verdict


def _audit(d, *, mtime=None):
    p = os.path.join(str(d), loss_audit.VERDICT_NAME)
    open(p, "w").write("{}")
    if mtime is not None:
        os.utime(p, (mtime, mtime))
    return p


def _verdict(d, *, mtime=None):
    p = os.path.join(str(d), solid_night.VERDICT_NAME)
    open(p, "w").write("{}")
    if mtime is not None:
        os.utime(p, (mtime, mtime))
    return p


# ── scan_night ──────────────────────────────────────────────────────────────────────────────────────
def test_scan_night_returns_the_summary_and_the_wear_ends_from_ONE_call(tmp_path, monkeypatch):
    """One child per poll carries both scans, so both answers come back in one envelope. `attach_wear`
    is deliberately NOT applied here: it is pure and cheap, and the parent is where the boundary check
    that refuses a non-dict summary already lives."""
    monkeypatch.setattr(nightqc, "summarize", lambda nd, dv: {"night": os.path.basename(nd), "devices": dv})
    # BOTH fakes read BOTH arguments. A fake that ignores them lets the night and the device list swap
    # places unnoticed, which is a real call-site defect and is invisible to an assertion on the shape.
    monkeypatch.setattr(loss_audit, "wear_by_device", lambda nd, dv: {"dir": os.path.basename(nd), "devices": dv})

    out = qc_child.scan_night(str(tmp_path / "2026-10-13"), [{"name": "H10"}])

    assert out == {
        "summary": {"night": "2026-10-13", "devices": [{"name": "H10"}]},
        "wear": {"dir": "2026-10-13", "devices": [{"name": "H10"}]},
        "wear_reason": None,
    }


def test_a_wear_scan_that_raises_is_an_ABSENCE_WITH_A_REASON_and_never_an_empty_mapping(tmp_path, monkeypatch):
    """§∅. `{}` is a legal wear mapping — it says "no configured device has a wear rule" — so returning
    it for a scan that FAILED would publish "nobody was worn" as a measurement. The reason travels back
    as a value because a spawned child has no handler for the daemon's logger."""
    monkeypatch.setattr(nightqc, "summarize", lambda nd, dv: {"night": "n"})
    seen: list = []

    def boom(nd, dv):
        seen.append((nd, dv))
        raise OSError("wear stream unreadable")

    monkeypatch.setattr(loss_audit, "wear_by_device", boom)

    out = qc_child.scan_night(str(tmp_path), [{"name": "H10"}])

    assert seen == [(str(tmp_path), [{"name": "H10"}])], "the scan is asked about THIS night and THESE devices"

    assert out["wear"] is None, "an empty mapping would be a claim about every device"
    assert out["wear_reason"] == "OSError: wear stream unreadable"
    assert out["summary"] == {"night": "n"}, "the QC is kept: the wear scan is a REPORT, not the QC"


def test_a_summary_that_is_not_a_dict_is_carried_to_the_parent_UNTOUCHED(tmp_path, monkeypatch):
    """The child does not second-guess the shape — the parent refuses it at the boundary and names the
    value. Checking here as well would be two frames claiming the same edge, and the one that raised
    first would decide which message the journal got."""
    monkeypatch.setattr(nightqc, "summarize", lambda nd, dv: "not a summary")
    monkeypatch.setattr(loss_audit, "wear_by_device", lambda nd, dv: {})

    assert qc_child.scan_night(str(tmp_path), [])["summary"] == "not a summary"


# ── compose_due ─────────────────────────────────────────────────────────────────────────────────────
def test_no_audit_beside_the_night_means_no_verdict_is_due_over_nothing(tmp_path):
    assert qc_child.compose_due(str(tmp_path)) is False


def test_an_audit_with_no_verdict_beside_it_is_due(tmp_path):
    _audit(tmp_path)
    assert qc_child.compose_due(str(tmp_path)) is True


def test_a_verdict_at_or_after_the_audit_is_not_due_again(tmp_path):
    _audit(tmp_path, mtime=1000)
    _verdict(tmp_path, mtime=1000)  # composed since the audit last changed — equal counts as composed
    assert qc_child.compose_due(str(tmp_path)) is False


def test_an_audit_newer_than_the_verdict_is_due_again(tmp_path):
    """The re-audit trigger: the night's data moved, the audit re-ran, so the verdict follows it."""
    _verdict(tmp_path, mtime=1000)
    _audit(tmp_path, mtime=1060)
    assert qc_child.compose_due(str(tmp_path)) is True


def _gone_at_stat(monkeypatch, name):
    """The file exists at the listing and is gone at the stat: a mover took it between the two."""
    real = os.path.getmtime

    def stat(p):
        if os.path.basename(p) == name:
            raise FileNotFoundError(2, "moved away", p)
        return real(p)

    monkeypatch.setattr(qc_child.os.path, "getmtime", stat)


def test_an_audit_gone_at_the_stat_means_nothing_is_due_and_nothing_raises(tmp_path, monkeypatch):
    """Shrike report 849 F1: an exists-then-stat pair raised out of the child and lost the batch."""
    _audit(tmp_path, mtime=1060)
    _verdict(tmp_path, mtime=1000)
    _gone_at_stat(monkeypatch, qc_child.loss_audit.VERDICT_NAME)
    assert qc_child.compose_due(str(tmp_path)) is False


def test_a_verdict_gone_at_the_stat_reads_as_no_verdict_and_is_due(tmp_path, monkeypatch):
    _audit(tmp_path, mtime=1000)
    _verdict(tmp_path, mtime=1060)
    _gone_at_stat(monkeypatch, qc_child.solid_night.VERDICT_NAME)
    assert qc_child.compose_due(str(tmp_path)) is True


# ── audit_and_compose ───────────────────────────────────────────────────────────────────────────────
#: One real device list, so every call-site assertion below reads a value and not an empty list — an
#: empty one is equal to almost anything a wrong call site could hand the audit.
DEV = [{"name": "H10", "kind": "polar"}]


def _job(d, night="2026-10-12", *, audit=True, why=None):
    return {"dir": str(d), "night": night, "audit": audit, "why": why}


def _writer(calls, *, write_file=True, dc=0.0):
    def write_night(nd, devices, commit=None):
        calls.append((os.path.basename(nd), devices, commit))
        if write_file:
            _audit(nd)
        return {"status": "FAIL", "at": "2026-10-12T00:00:00Z", "result": {"daemon_caused_min": dc}, "reason": "a bar"}

    return write_night


def _composer(calls):
    def write_night(nd, devices, *, nights, active, commit=None, reason=None):
        calls.append(
            {
                "night": os.path.basename(nd),
                "devices": devices,
                "nights": nights,
                "active": active,
                "commit": commit,
                "reason": reason,
            }
        )
        _verdict(nd)
        return (
            {"status": "UNKNOWN", "reason": "not scored"},
            {"statement": "0 solid of 1", "solid": 0, "exit": "none"},
        )

    return write_night


def test_a_job_is_audited_then_composed_and_only_the_PROJECTIONS_come_back(tmp_path, monkeypatch):
    """🔴 THE POINT OF THE MODULE. The verdict objects are what the +311..+605 MB peak is made of
    (vigil 2026-10-12); pickling them back to the parent would undo the move. Only the fields the status
    surface publishes cross the boundary."""
    a, c = [], []
    monkeypatch.setattr(loss_audit, "write_night", _writer(a, dc=3.0))
    monkeypatch.setattr(solid_night, "write_night", _composer(c))

    out = qc_child.audit_and_compose([_job(tmp_path, why="judge moved")], DEV, ["2026-10-12"], {"x"}, "abc1234")

    assert a == [(os.path.basename(str(tmp_path)), DEV, "abc1234")], "the night, the devices and the commit"
    assert c == [
        {
            "night": os.path.basename(str(tmp_path)),
            "devices": DEV,
            "nights": ["2026-10-12"],
            "active": {"x"},
            "commit": "abc1234",
            "reason": "judge moved",
        }
    ], "every argument the verdict is composed from comes from the parent, unchanged"
    assert out == [
        {
            "night": "2026-10-12",
            "loss": {"status": "FAIL", "at": "2026-10-12T00:00:00Z", "daemon_caused_min": 3.0, "reason": "a bar"},
            "solid": {
                "status": "UNKNOWN",
                "reason": "not scored",
                "statement": "0 solid of 1",
                "solid": 0,
                "exit": "none",
            },
            "loss_error": None,
            "solid_error": None,
            "skipped": None,
        }
    ]


def test_a_job_that_needs_no_audit_is_still_composed(tmp_path, monkeypatch):
    """The parent sends a night whose audit is current but whose verdict is absent — the case a failed
    composition on an earlier poll leaves behind. Auditing it again would re-read the whole night to
    answer a question already answered on disk."""
    a, c = [], []
    monkeypatch.setattr(loss_audit, "write_night", _writer(a))
    monkeypatch.setattr(solid_night, "write_night", _composer(c))
    _audit(tmp_path)

    out = qc_child.audit_and_compose([_job(tmp_path, audit=False)], [], [], set(), None)

    assert a == [], "no audit was asked for"
    assert out[0]["loss"] is None and out[0]["solid"]["solid"] == 0


def test_an_audit_that_writes_no_verdict_file_composes_over_nothing(tmp_path, monkeypatch):
    """`compose_due` is re-read AFTER the audit, so an audit that wrote no file leaves nothing to
    compose — and the night comes back with its audit projection and no verdict."""
    a, c = [], []
    monkeypatch.setattr(loss_audit, "write_night", _writer(a, write_file=False))
    monkeypatch.setattr(solid_night, "write_night", _composer(c))

    out = qc_child.audit_and_compose([_job(tmp_path)], [], [], set(), None)

    assert a and c == []
    assert out[0]["loss"]["status"] == "FAIL" and out[0]["solid"] is None


def test_a_night_with_nothing_to_compose_does_not_END_the_poll(tmp_path, monkeypatch):
    """The not-due branch goes on to the next job. A `break` there would let one quiet night hide every
    later night of the same poll — and the parent sends them oldest first, so the newest would go."""
    one, two = tmp_path / "2026-10-12", tmp_path / "2026-10-13"
    for d in (one, two):
        d.mkdir()
    a, c = [], []
    rec = _writer(a)

    def write_night(nd, devices, commit=None):
        obj = rec(nd, devices, commit=commit)
        if os.path.basename(nd) == "2026-10-12":
            os.remove(os.path.join(nd, loss_audit.VERDICT_NAME))  # this night's audit wrote no file
        return obj

    monkeypatch.setattr(loss_audit, "write_night", write_night)
    monkeypatch.setattr(solid_night, "write_night", _composer(c))

    out = qc_child.audit_and_compose([_job(one, "2026-10-12"), _job(two, "2026-10-13")], DEV, [], set(), None)

    assert [r["night"] for r in out] == ["2026-10-12", "2026-10-13"], "the quiet night did not end the poll"
    assert out[0]["solid"] is None and out[1]["solid"]["solid"] == 0
    assert [x["night"] for x in c] == ["2026-10-13"], "only the night with an audit beside it was composed"


def test_an_audit_that_raises_STOPS_the_batch_and_the_nights_already_done_still_come_back(tmp_path, monkeypatch):
    """What the in-process loop did: the exception left the per-night loop, so the remaining nights were
    not audited this poll — and the STATUS rows written before it stood. The batch keeps both halves."""
    good = tmp_path / "2026-10-11"
    bad = tmp_path / "2026-10-12"
    last = tmp_path / "2026-10-13"
    for d in (good, bad, last):
        d.mkdir()
    c: list = []
    monkeypatch.setattr(solid_night, "write_night", _composer(c))

    def write_night(nd, devices, commit=None):
        if os.path.basename(nd) == "2026-10-12":
            raise RuntimeError("boom")
        _audit(nd)
        return {"status": "PASS", "at": "t", "result": {}, "reason": None}

    monkeypatch.setattr(loss_audit, "write_night", write_night)

    out = qc_child.audit_and_compose(
        [_job(good, "2026-10-11"), _job(bad, "2026-10-12"), _job(last, "2026-10-13")], [], [], set(), None
    )

    assert [r["night"] for r in out] == ["2026-10-11", "2026-10-12"], "the batch stopped at the bad night"
    assert out[0]["loss"]["status"] == "PASS" and out[0]["solid"] is not None
    assert out[1]["loss"] is None and "RuntimeError: boom" in out[1]["loss_error"]
    assert "Traceback" in out[1]["loss_error"], "the frames travel as text: an exception may not unpickle"
    assert [x["night"] for x in c] == ["2026-10-11"]
    # API sweep, 2026-12-14: the night the stopped batch never reached is NAMED on the failing result.
    assert out[1]["skipped"] == ["2026-10-13"]
    assert out[0]["skipped"] is None, "a night that did not stop the batch skipped nothing"


def test_a_failing_LAST_audit_names_an_empty_skipped_list_not_None(tmp_path, monkeypatch):
    """The batch stopped and nothing sat behind it: a measured empty list, never the None of a night
    that stopped nothing."""
    bad = tmp_path / "2026-10-12"
    bad.mkdir()
    monkeypatch.setattr(solid_night, "write_night", _composer([]))
    monkeypatch.setattr(loss_audit, "write_night", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    out = qc_child.audit_and_compose([_job(bad, "2026-10-12")], [], [], set(), None)
    assert [r["night"] for r in out] == ["2026-10-12"] and out[0]["skipped"] == []


def test_every_night_behind_the_failing_audit_is_named_in_order(tmp_path, monkeypatch):
    dirs = [tmp_path / f"2026-10-1{k}" for k in range(1, 5)]
    for d in dirs:
        d.mkdir()
    monkeypatch.setattr(solid_night, "write_night", _composer([]))
    monkeypatch.setattr(loss_audit, "write_night", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    out = qc_child.audit_and_compose([_job(d, d.name) for d in dirs], [], [], set(), None)
    assert len(out) == 1 and out[0]["skipped"] == ["2026-10-12", "2026-10-13", "2026-10-14"]


def test_a_verdict_that_cannot_be_composed_is_THIS_nights_failure_and_the_audit_beside_it_stands(tmp_path, monkeypatch):
    """A composition failure is per night, where an audit failure is the poll's: the audit has already
    written its file and is not undone by the verdict, and the next night is still judged."""
    one = tmp_path / "2026-10-12"
    two = tmp_path / "2026-10-13"
    for d in (one, two):
        d.mkdir()
    a: list = []
    monkeypatch.setattr(loss_audit, "write_night", _writer(a))

    def boom(nd, devices, **kw):
        raise RuntimeError("no verdict")

    monkeypatch.setattr(solid_night, "write_night", boom)

    out = qc_child.audit_and_compose([_job(one, "2026-10-12"), _job(two, "2026-10-13")], [], [], set(), None)

    assert len(out) == 2, "the batch went on"
    for r in out:
        assert r["loss"]["status"] == "FAIL" and r["solid"] is None
        assert "RuntimeError: no verdict" in r["solid_error"] and r["loss_error"] is None


def test_an_empty_job_list_runs_nothing_and_returns_nothing(monkeypatch):
    """The parent already skips the call when there is no work; this pins that the child is not the
    thing that would have to notice."""
    monkeypatch.setattr(loss_audit, "write_night", lambda *a, **k: pytest.fail("audited with no job"))
    assert qc_child.audit_and_compose([], [], [], set(), None) == []


# ── the --verdict-sample object ─────────────────────────────────────────────────


def test_verdict_sample_is_the_exact_validated_pass_hook_object():
    text = qc_child._verdict_sample(commit="9bb6267", at="2026-10-18T00:00:00Z")
    v = json.loads(text)
    assert text == json.dumps(v, indent=2)
    assert v == {
        "schema": "tepna.verdict/1",
        "gate": "qc-child-stitch-hook",
        "status": "PASS",
        "population": {"checked": 1, "eligible": 1, "excluded": 0},
        "criterion": {
            "name": "a changed set of solid nights triggers one stitch",
            "threshold": 1,
            "unit": "hook",
            "direction": "eq",
        },
        "result": {"trigger": "PASS", "skip": ["FAIL", "UNKNOWN", "NOT_APPLICABLE"]},
        "evidence": ["capture-host/qc_child.py", "capture-host/tests/test_qc_child_stitch.py"],
        "reason": None,
        "producedBy": {"tool": "capture-host/qc_child.py", "commit": "9bb6267"},
        "at": "2026-10-18T00:00:00Z",
        "scope": "internal",
    }


def test_verdict_sample_without_a_checkout_carries_a_null_commit_and_a_now_stamp(monkeypatch):
    import verdict

    monkeypatch.setattr(verdict, "commit_sha", lambda *a, **k: None)
    v = json.loads(qc_child._verdict_sample())
    assert v["producedBy"]["commit"] is None and v["producedBy"]["commitReason"]
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", v["at"])


# ── the child's own peak ─────────────────────────────────────────────────────────────────────────


def test_peak_kb_reads_VmHWM_in_kB(tmp_path):
    p = tmp_path / "status"
    p.write_text("Name:\tpython\nVmPeak:\t 99 kB\nVmHWM:\t   8192 kB\nVmRSS:\t 1 kB\n")
    assert qc_child.peak_kb(str(p)) == 8192


@pytest.mark.parametrize("body", ["VmRSS:\t 1 kB\n", "VmHWM:\t 8 MB\n", "VmHWM:\t x kB\n", "VmHWM:\t 8\n", ""])
def test_peak_kb_is_None_for_an_absent_or_malformed_figure(tmp_path, body):
    p = tmp_path / "status"
    p.write_text(body)
    assert qc_child.peak_kb(str(p)) is None


def test_peak_kb_is_None_for_an_unreadable_file(tmp_path):
    assert qc_child.peak_kb(str(tmp_path / "absent")) is None


# The kernel writes ONE VmHWM line. A malformed one is the answer, and it is None: the reader must not
# search on and take a later line that parses. Splitting at the LAST colon would skip the malformed
# line and return the second figure, so this is also the case that tells partition from rpartition.
def test_peak_kb_refuses_at_a_malformed_VmHWM_line_and_does_not_read_a_later_one(tmp_path):
    p = tmp_path / "status"
    p.write_text("VmHWM:\t 8: kB\nVmHWM:\t 8192 kB\n")
    assert qc_child.peak_kb(str(p)) is None


# A source scan cannot see the encoding argument (see tests/test_oxy_inventory.py, the ledger's twin of
# this test). The interpreter is the witness: under `-X warn_default_encoding`, an open() without an
# explicit encoding emits EncodingWarning, and `-W error::EncodingWarning` makes that a non-zero exit.
def test_peak_kb_names_its_encoding_under_warn_default_encoding(tmp_path):
    status = tmp_path / "status"
    status.write_text("VmHWM:\t 8192 kB\n", encoding="utf-8")
    script = "import qc_child\nassert qc_child.peak_kb(%r) == 8192\n" % str(status)
    env = dict(os.environ, PYTHONPATH=str(pathlib.Path(qc_child.__file__).parent))
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", script],
        capture_output=True,
        text=True,
        env=env,
    )
    # The witness first: an unrelated failure also exits non-zero, and that is not an encoding defect.
    assert "EncodingWarning" not in r.stderr, "peak_kb's open() must name an encoding:\n" + r.stderr[-800:]
    assert r.returncode == 0, "the probe itself failed, which says nothing about encoding:\n" + r.stderr[-800:]


def test_peak_kb_reads_this_process_by_default():
    assert qc_child.peak_kb() > 1024


def test_measured_returns_the_result_beside_the_peak():
    out, peak = qc_child.measured(lambda a, b: (a, b), 1, 2)
    assert out == (1, 2) and isinstance(peak, int) and peak > 1024


# ── lower_priority: the child yields the box to the recording (vigil 2026-10-19) ──


class _Libc:
    def __init__(self, rc=0):
        self.rc, self.calls = rc, []

    def syscall(self, *a):
        self.calls.append(a)
        return self.rc


def test_lower_priority_sets_nice_19_and_the_idle_disk_class(monkeypatch):
    asked = []
    monkeypatch.setattr(qc_child.os, "nice", lambda n: asked.append(n) or 19)
    libc = _Libc()
    assert qc_child.lower_priority("x86_64", libc) == {"nice": 19, "ioprio": "idle"}
    assert asked == [19]
    # ioprio_set(IOPRIO_WHO_PROCESS, self, IOPRIO_CLASS_IDLE << 13)
    assert libc.calls == [(251, 1, 0, 3 << 13)]
    libc = _Libc()
    qc_child.lower_priority("aarch64", libc)
    assert libc.calls == [(30, 1, 0, 24576)]


def test_lower_priority_reads_the_running_machine_when_none_is_named(monkeypatch):
    monkeypatch.setattr(qc_child.os, "nice", lambda n: 19)
    monkeypatch.setattr(qc_child.platform, "machine", lambda: "x86_64")
    libc = _Libc()
    qc_child.lower_priority(None, libc)
    assert libc.calls[0][0] == 251


def test_lower_priority_says_not_applied_rather_than_guessing(monkeypatch):
    def refused(n):
        raise PermissionError("no")

    monkeypatch.setattr(qc_child.os, "nice", refused)
    libc = _Libc()
    assert qc_child.lower_priority("riscv64", libc) == {"nice": None, "ioprio": None}
    assert libc.calls == [], "an unlisted architecture's syscall number is never guessed"
    assert qc_child.lower_priority("x86_64", _Libc(rc=-1))["ioprio"] is None

    class NoSyscall:
        pass

    assert qc_child.lower_priority("x86_64", NoSyscall())["ioprio"] is None


def test_lower_priority_loads_libc_itself_when_none_is_given(monkeypatch):
    monkeypatch.setattr(qc_child.os, "nice", lambda n: 19)
    libc = _Libc()
    seen = []
    monkeypatch.setattr(qc_child.ctypes, "CDLL", lambda name, use_errno: seen.append((name, use_errno)) or libc)
    assert qc_child.lower_priority("x86_64")["ioprio"] == "idle"
    assert seen == [(None, True)]

    def gone(name, use_errno):
        raise OSError("no libc")

    monkeypatch.setattr(qc_child.ctypes, "CDLL", gone)
    assert qc_child.lower_priority("x86_64")["ioprio"] is None


# ── the run of the newest night, after an older verdict changed ──────────────────────────────────────
def _solid_file(d, status, run=None):
    d.mkdir(parents=True, exist_ok=True)
    obj = verdict.make(
        gate="solid-night",
        status=status,
        population={"checked": 1, "eligible": 1, "excluded": 0},
        criterion={"name": "x", "threshold": 1, "unit": "x", "direction": "gte"},
        result={"run": run},
        reason=None if status == "PASS" else "a bar",
        evidence=["x"],
        tool="capture-host/solid_night.py",
        commit="abc1234",
    )
    (d / solid_night.VERDICT_NAME).write_text(json.dumps(obj))


def _two_nights(tmp_path, monkeypatch):
    """The newest night was judged first, and then the older FAIL becomes a PASS in the same batch."""
    first, last = tmp_path / "2026-10-11", tmp_path / "2026-10-12"
    old = solid_night.consecutive([("2026-10-11", "FAIL", "a bar"), ("2026-10-12", "PASS", None)])
    _solid_file(last, "PASS", old)
    _solid_file(first, "FAIL")
    monkeypatch.setattr(qc_child, "compose_due", lambda nd: True)
    monkeypatch.setattr(qc_child, "_stitch", lambda *a: [{"stitch": {}}])

    def write_night(nd, devices, **_kw):
        _solid_file(first, "PASS")
        return {"status": "PASS", "reason": None}, {"statement": "1 solid of 1", "solid": 1, "exit": False}

    monkeypatch.setattr(solid_night, "write_night", write_night)
    return [_job(first, "2026-10-11", audit=False, why="judge moved")], ["2026-10-11", "2026-10-12"]


def test_an_older_night_that_got_its_pass_gives_the_newest_night_a_second_row(tmp_path, monkeypatch):
    jobs, nights = _two_nights(tmp_path, monkeypatch)
    out = qc_child.audit_and_compose(jobs, DEV, nights, set(), "abc1234")
    assert [r.get("night") for r in out] == ["2026-10-11", "2026-10-12", None], "after the jobs, before the stitch"
    assert out[1] == {
        "night": "2026-10-12",
        "loss": None,
        "loss_error": None,
        "solid": {
            "status": "PASS",
            "reason": None,
            "statement": "2 solid of 2 nights over 2 days",
            "solid": 2,
            "exit": False,
        },
        "solid_error": None,
        "skipped": None,
    }
    assert out[1].keys() == out[0].keys(), "the parent reads the two rows alike"


def test_a_batch_that_composed_nothing_counts_no_run(tmp_path, monkeypatch):
    jobs, nights = _two_nights(tmp_path, monkeypatch)
    monkeypatch.setattr(qc_child, "compose_due", lambda nd: False)
    seen: list = []
    monkeypatch.setattr(solid_night, "recount_run", lambda *a: seen.append(a))
    assert len(qc_child.audit_and_compose(jobs, DEV, nights, set(), None)) == 2 and seen == []


def test_a_run_that_cannot_be_counted_is_an_error_row_of_the_newest_job(tmp_path, monkeypatch):
    jobs, nights = _two_nights(tmp_path, monkeypatch)
    got: list = []

    def broken(*args):
        got.append(args)
        raise RuntimeError("the run broke")

    monkeypatch.setattr(solid_night, "recount_run", broken)
    out = qc_child.audit_and_compose(jobs, DEV, nights, {"x"}, None)
    assert got == [(str(tmp_path), nights, {"x"})]
    assert out[1]["night"] == "2026-10-11" and out[1]["solid"] is None
    assert "the run broke" in out[1]["solid_error"]
    assert out[2] == {"stitch": {}}, "the stitch still runs"
