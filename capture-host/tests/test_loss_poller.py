# tepna-capture — tests/test_loss_poller.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""capture.loss_poller: each settled night audited once, re-audited only when its files change, the
active night untouched, a daemon-caused night logged as a warning, one bad night does not stop it."""

import asyncio
import concurrent.futures.process  # lazily loaded by the package; an xdist worker may not have touched it
import json

import pytest
import os
import time

import capture
from tests.test_capture_coverage_100 import _run, _stop_after


def _night(root, name, *, data_age_s=4 * 3600.0):
    """A night folder whose DATA is `data_age_s` old — the quantity the poller now reads.

    🔴 THE AGE IS THE SCENARIO. These tests used to declare "this night is settled" by monkeypatching
    `diskguard.active_nights`, which is the predicate the poller was WRONG to use: a faked
    `active_nights` can never expose the stall where a poller's own QC-SUMMARY / verdict writes keep the
    folder active forever, because the fake does not know about them. Declaring it in the file's mtime
    tests what production tests. `data_age_s=0` means "still recording"."""
    d = root / "captures" / name
    d.mkdir(parents=True)
    f = d / "Polar_H10_0284_20260920220000_ECG.txt"
    f.write_text("Phone timestamp;x\n2026-09-20T22:00:00.000;1\n2026-09-20T22:00:01.000;1\n")
    if data_age_s:
        t = time.time() - data_age_s
        os.utime(str(f), (t, t))
    return d


def test_loss_poller_audits_settled_nights_once_and_skips_the_active_one(tmp_path, monkeypatch, caplog):
    _night(tmp_path, "2026-09-18")  # data 4 h old ⇒ settled
    _night(tmp_path, "2026-09-19", data_age_s=0)  # data written just now ⇒ still recording
    # `active_nights` is left REAL on purpose: both folders are "active" by its rule (both were just
    # created), and the poller must still judge 09-18. Under the old predicate it judged neither.
    monkeypatch.setattr(capture.diskguard, "active_nights", capture.diskguard.active_nights)
    calls = []

    def fake_write(nd, devices, commit=None):
        calls.append(os.path.basename(nd))
        dc = 3.0 if len(calls) == 1 else 0.0  # the re-audit finds a clean night: no warning the second time
        obj = {
            "status": "UNKNOWN",
            "at": "2026-09-21T00:00:00Z",
            "result": {"daemon_caused_min": dc},
            "reason": "no bar",
        }
        open(os.path.join(nd, capture.loss_audit.VERDICT_NAME), "w").write(json.dumps(obj))
        return obj

    monkeypatch.setattr(capture.loss_audit, "write_night", fake_write)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 2)
    with caplog.at_level("WARNING"):
        _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == ["2026-09-18"], calls  # once, not per tick; the active night skipped
    assert capture.STATUS["loss"]["2026-09-18"]["daemon_caused_min"] == 3.0
    assert any(
        "3.0 min of the night's gaps were the daemon's own doing (no bar)" in r.getMessage() for r in caplog.records
    )
    # the night's files change ⇒ audited again
    d = tmp_path / "captures" / "2026-09-18"
    # The night's DATA must be newer than its audit AND still old enough to be settled, so the audit's
    # own stamp moves back rather than the data forward — moving the data to "now" would make the night read as
    # still recording, which is the new predicate working, not a test to be worked around.
    _dm = os.path.getmtime(str(d / "Polar_H10_0284_20260920220000_ECG.txt"))
    os.utime(str(d / capture.loss_audit.VERDICT_NAME), (_dm - 5, _dm - 5))
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == ["2026-09-18", "2026-09-18"]
    assert sum("the daemon's own doing" in r.getMessage() for r in caplog.records) == 1
    capture._STOP.clear()
    capture._STOP = asyncio.Event()


@pytest.mark.parametrize("dc", [0.3, 0.6])
def test_a_daemon_caused_fraction_of_a_minute_on_a_pass_night_logs_its_own_figure_and_no_none(caplog, dc):
    """MEASURED on the capture box 2026-11-07: night 2026-10-18 logged "0 min of the night's gaps were the
    daemon's own doing (None)". The figure was under half a minute, and a PASS verdict has no reason."""
    loss = {"status": "PASS", "at": "2026-11-07T00:00:00Z", "daemon_caused_min": dc, "reason": None}
    r = {"night": "2026-10-18", "loss": loss, "loss_error": None, "solid_error": None, "solid": None}
    with caplog.at_level("WARNING"):
        assert capture._publish_loss(r) is False
    msgs = [x.getMessage() for x in caplog.records if "own doing" in x.getMessage()]
    assert msgs == [f"loss-audit: 2026-10-18 — {dc:.1f} min of the night's gaps were the daemon's own doing"], msgs
    capture.STATUS.get("loss", {}).pop("2026-10-18", None)


def test_a_stopped_batch_NAMES_the_nights_it_never_reached(caplog):
    """API sweep, 2026-12-14 (the re-judge queue): the nights behind a raising audit used to leave no
    log line at all. The parent now names each one, in queue order, beside the night that stopped."""
    r = {"night": "2026-10-12", "loss": None, "loss_error": "Traceback: boom", "solid_error": None, "solid": None}
    r["skipped"] = ["2026-10-13", "2026-10-14"]
    with caplog.at_level("WARNING"):
        assert capture._publish_loss(r) is False
    msgs = [x.getMessage() for x in caplog.records if "queued behind" in x.getMessage()]
    assert msgs == [
        "loss-audit: 2 night(s) queued behind 2026-10-12 were not audited this poll: 2026-10-13, 2026-10-14"
    ]


@pytest.mark.parametrize("skipped", [[], None, "absent"])
def test_a_stopped_batch_with_nothing_behind_it_names_no_skipped_night(caplog, skipped):
    r = {"night": "2026-10-12", "loss": None, "loss_error": "Traceback: boom", "solid_error": None, "solid": None}
    if skipped != "absent":
        r["skipped"] = skipped
    with caplog.at_level("WARNING"):
        capture._publish_loss(r)
    assert any("poll failed — 2026-10-12" in x.getMessage() for x in caplog.records)
    assert not [x for x in caplog.records if "queued behind" in x.getMessage()]


def test_loss_poller_survives_a_failing_night(tmp_path, monkeypatch, caplog):
    _night(tmp_path, "2026-09-18")  # data 4 h old ⇒ settled by its own mtime
    monkeypatch.setattr(capture.loss_audit, "write_night", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    with caplog.at_level("WARNING"):
        _run(capture.loss_poller({"devices": []}, str(tmp_path)))
    assert any("loss-audit: poll failed" in r.getMessage() for r in caplog.records)
    capture._STOP.clear()


def test_a_SIDECAR_touched_after_the_audit_does_not_re_audit_the_night(tmp_path, monkeypatch):
    """⚠️ THE DEFECT THIS REPLACES, measured on vigil 2026-09-23. The skip compared the audit against a
    DIRECTORY-WIDE max mtime, so any marker another actor wrote made a settled night read as changed —
    and the archive mirror writes `.archived` per night on every verified push. Twelve settled nights
    were re-audited on every 30-minute poll, re-reading ~1.9 GB of H10 ECG alone and re-running a
    journal subprocess per device, for nights whose DATA had not moved in days.

    `nightqc.newest_data_mtime` ranks device-capture files only; its own docstring says that exclusion
    is the whole point. The poller's docstring already promised "the night's PRIMARY files"."""
    d = _night(tmp_path, "2026-09-18")  # data 4 h old ⇒ settled by its own mtime
    calls = []

    def fake_write(nd, devices, commit=None):
        calls.append(os.path.basename(nd))
        open(os.path.join(nd, capture.loss_audit.VERDICT_NAME), "w").write("{}")
        return {"status": "UNKNOWN", "at": "x", "result": {"daemon_caused_min": 0.0}, "reason": "no bar"}

    monkeypatch.setattr(capture.loss_audit, "write_night", fake_write)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == ["2026-09-18"]

    v = os.path.getmtime(str(d / capture.loss_audit.VERDICT_NAME))
    for marker in (".archived", "Tepna_20260918220000_LINK.csv", "QC-SUMMARY.json"):
        (d / marker).write_text("x")
        os.utime(str(d / marker), (v + 60, v + 60))  # newer than the audit, and NOT capture data
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == ["2026-09-18"], "a sidecar or marker is not the night's data changing"

    # …and the positive control: the DATA being newer than the audit still re-audits, or the skip would
    # be a silent stop. Expressed by moving the audit's own stamp back, not the data forward: data stamped "now"
    # would read as still recording under the eligibility rule, and the control would then pass for the
    # wrong reason — it would prove the night was skipped, not that a moved file re-audits.
    _dm = os.path.getmtime(str(d / "Polar_H10_0284_20260920220000_ECG.txt"))
    os.utime(str(d / capture.loss_audit.VERDICT_NAME), (_dm - 30, _dm - 30))
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == ["2026-09-18", "2026-09-18"], "the night's own data moved: audit again"
    capture._STOP.clear()


def test_a_folder_with_no_capture_file_is_skipped_not_audited(tmp_path, monkeypatch):
    """`newest_data_mtime` answers None there — an absence, not a zero. A 00:00 folder holding only
    sidecars has no primary stream to audit, and auditing it would report on nothing."""
    d = tmp_path / "captures" / "2026-09-18"
    d.mkdir(parents=True)
    (d / "Tepna_20260918000000_LINK.csv").write_text("x")
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    calls = []
    monkeypatch.setattr(
        capture.loss_audit,
        "write_night",
        lambda nd, devices, commit=None: (
            calls.append(nd) or {"status": "UNKNOWN", "at": "x", "result": {}, "reason": ""}
        ),
    )
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == []
    capture._STOP.clear()


def _audit_writer(calls, write_file=True):
    def fake_write(nd, devices, commit=None):
        calls.append(os.path.basename(nd))
        if write_file:
            v = os.path.join(nd, capture.loss_audit.VERDICT_NAME)
            open(v, "w").write("{}")
            t = capture.device_clock_now().timestamp()  # the box dates the file with the clock that a test sets
            os.utime(v, (t, t))
        return {"status": "UNKNOWN", "at": "x", "result": {"daemon_caused_min": 0.0}, "reason": "no bar"}

    return fake_write


def _poll_once(monkeypatch, tmp_path, devices=()):
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": list(devices)}, str(tmp_path)))
    capture._STOP.clear()


def test_the_solid_night_verdict_follows_the_audit_and_only_the_audit(tmp_path, monkeypatch):
    """SOLID-NIGHT §2: composed on the loss audit's OWN trigger — once per audit, again only when the audit
    moved. STATUS is replaced for this test so no other test's state can leak in either direction."""
    d = _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    composed = []
    real = capture.solid_night.write_night
    monkeypatch.setattr(
        capture.solid_night,
        "write_night",
        lambda nd, *a, **k: composed.append(os.path.basename(nd)) or real(nd, *a, **k),
    )
    _poll_once(monkeypatch, tmp_path)
    assert composed == ["2026-09-18"] and (d / capture.solid_night.VERDICT_NAME).exists()
    s = capture.STATUS["solid"]
    assert s["night"] == "2026-09-18" and s["status"] == "UNKNOWN" and s["run"].startswith("0 solid of")
    # The test sets both file times. `_audit_writer` takes the audit time from the program clock, and the kernel
    # gives the verdict its time, so the verdict could read as older than its audit (CI, 2026-12-29).
    v = os.path.getmtime(str(d / capture.loss_audit.VERDICT_NAME)) - 1
    os.utime(str(d / capture.loss_audit.VERDICT_NAME), (v - 1, v - 1))
    os.utime(str(d / capture.solid_night.VERDICT_NAME), (v, v))
    _poll_once(monkeypatch, tmp_path)
    assert composed == ["2026-09-18"], "the audit did not move, so neither does the verdict"
    os.utime(str(d / capture.loss_audit.VERDICT_NAME), (v + 5, v + 5))  # the audit is newer than the verdict
    _poll_once(monkeypatch, tmp_path)
    assert composed == ["2026-09-18", "2026-09-18"]


def test_a_verdict_that_cannot_be_composed_is_logged_and_the_audit_stands(tmp_path, monkeypatch, caplog):
    _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    monkeypatch.setattr(capture.solid_night, "write_night", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    with caplog.at_level("WARNING"):
        _poll_once(monkeypatch, tmp_path)
    assert any("solid-night: 2026-09-18 — verdict not written" in r.getMessage() for r in caplog.records)
    assert "2026-09-18" in capture.STATUS["loss"] and "solid" not in capture.STATUS


def test_no_audit_on_disk_means_no_verdict_is_composed_over_nothing(tmp_path, monkeypatch):
    d = _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls, write_file=False))
    _poll_once(monkeypatch, tmp_path)
    assert calls == ["2026-09-18"] and not (d / capture.solid_night.VERDICT_NAME).exists()
    assert "solid" not in capture.STATUS


def test_PLANT_the_poller_s_OWN_verdict_writes_do_not_keep_a_night_unjudged(tmp_path, monkeypatch):
    """🔴 THE STALL, reproduced. Wren measured it on the box and I confirmed the chain on vigil
    2026-10-03: 2026-10-02's last device file was written **03:58:25**, its `QC-SUMMARY.json` was
    rewritten at **16:46:51** — **12 h 48 m** later — and the night was still unjudged; Wren saw 10-01
    judged 10 h 55 m after doff, and only because a daytime session put data in a different folder.

    The chain: the QC poller rewrites `QC-SUMMARY.json` + the verdicts into `_current_night()` every
    cycle → `diskguard.active_nights` counts ANY file younger than `settle_sec`, so the folder never
    settles → `_current_night` cannot advance either, because the next date's folder holds only
    `LINK`/`CLOCK` (both `_SIDECAR_TAGS`) and `OXYLIFE.csv` (which does not parse as a capture name at
    all), so `newest_data_mtime` is None there → and the loss poller judged only nights NOT in
    `active_nights`. The night was therefore never eligible, so #2958's data-keyed re-audit skip —
    correct in itself — was never reached.

    This plant writes exactly that state: data four hours quiet, a `QC-SUMMARY.json` written NOW. Under
    the old predicate the folder is active and the night is skipped forever; under the new one the
    night's DATA decides and it is judged."""
    d = _night(tmp_path, "2026-10-02")
    (d / "QC-SUMMARY.json").write_text("{}")  # the poller's own output, written this instant
    calls = []

    def fake_write(nd, devices, commit=None):
        calls.append(os.path.basename(nd))
        open(os.path.join(nd, capture.loss_audit.VERDICT_NAME), "w").write("{}")
        return {"status": "UNKNOWN", "at": "x", "result": {"daemon_caused_min": 0.0}, "reason": "no bar"}

    monkeypatch.setattr(capture.loss_audit, "write_night", fake_write)
    # `active_nights` is REAL, and it reports this night as active — which is correct for its own job
    # (something IS writing here) and is precisely why the verdict poller must not ask it.
    assert "2026-10-02" in capture.diskguard.active_nights(str(tmp_path / "captures"), 1200.0)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == ["2026-10-02"], (
        "the night's DATA had been quiet for four hours; only the poller's own QC-SUMMARY was fresh, "
        "and that must not keep a night unjudged"
    )
    capture._STOP = asyncio.Event()


def test_CONTROL_a_night_whose_DATA_is_still_arriving_stays_INELIGIBLE(tmp_path, monkeypatch):
    """The control the plant needs, or "judge it anyway" would pass both. A night still recording must
    NOT be judged: its gaps are not gaps yet, and a verdict over a live stream reports a loss that the
    next minute of data fills in."""
    _night(tmp_path, "2026-10-03", data_age_s=0)  # data written this instant
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", lambda nd, *a, **k: calls.append(nd))
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    assert calls == [], "a night whose data is still arriving was judged"
    capture._STOP = asyncio.Event()


# ── the pending statement: the night that has NOT settled ───────────────────────────────────────────


def _cfg_devices():
    return [{"name": "Polar H10 0284", "model": "H10"}]


def test_a_night_still_receiving_data_is_published_as_pending_with_its_settle_countdown(tmp_path, monkeypatch):
    """The morning case: between doff and the audit the surface had nothing new to say and kept the
    PREVIOUS night's verdict under the previous night's date."""
    _night(tmp_path, "2026-09-18")  # settled, audited by the loop
    _night(tmp_path, "2026-09-19", data_age_s=120)  # still recording
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: {"2026-09-19"})
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    s = capture.STATUS["solid"]
    assert s["night"] == "2026-09-19"
    assert s["status"] == "UNKNOWN" and s["reason"] == capture.solid_night.NOT_SETTLED
    assert 110 <= s["quiet_s"] <= 130
    # The window is the config's, not a number spelled twice: `settles_in_s` is what is LEFT of it.
    assert s["quiet_s"] + s["settles_in_s"] == capture._NIGHT_SETTLE_S
    assert not (tmp_path / "captures" / "2026-09-19" / capture.solid_night.VERDICT_NAME).exists()


def test_the_live_vitals_file_in_last_nights_folder_does_not_nominate_it_as_pending(tmp_path, monkeypatch):
    """The box's own state, 2026-09-29: `OXYLIFE.csv` is appended into the session's START-date folder for
    as long as the run lasts, so `2026-09-28` was `active` 11 h after its last device sample and 8 h after
    its own verdict. Nominating on `active` would have replaced that verdict with "pending" all day."""
    d = _night(tmp_path, "2026-09-28")  # device data 2 h quiet
    (d / "OXYLIFE.csv").write_text("live\n")  # touched seconds ago — activity, but not device data
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: {"2026-09-28"})
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    # ⚠️ ASSERTED ON THE PENDING SHAPE, not on the key's absence. Before #3252 this night was ineligible
    # and nothing was published at all, so `"solid" not in STATUS` said what was meant. #3252 made a
    # night judgeable when its DATA goes quiet, so it now gets a REAL verdict here — which is the right
    # outcome and the opposite of the defect. What must still never happen is the PENDING publication,
    # and `settles_in_s` is the only key that distinguishes it (a verdict is a statement about the night;
    # the settle countdown is a statement about the clock it is read at).
    published = capture.STATUS.get("solid") or {}
    assert published.get("night") == "2026-09-28", published
    assert "settles_in_s" not in published, "a lifecycle append is not a reason to call a night pending"
    assert published.get("reason") != "not settled", published


def test_a_pending_night_older_than_what_is_published_does_not_pull_the_surface_back(tmp_path, monkeypatch):
    _night(tmp_path, "2026-09-18", data_age_s=60)
    monkeypatch.setattr(capture, "STATUS", {"solid": {"night": "2026-09-19", "status": "FAIL"}})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: {"2026-09-18"})
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    assert capture.STATUS["solid"] == {"night": "2026-09-19", "status": "FAIL"}


def test_a_folder_with_no_device_data_is_never_the_pending_night(tmp_path, monkeypatch):
    """The midnight decoy: at 00:00 the box creates tomorrow's folder and writes SIDECARS into it while
    every sensor keeps appending to the session's start-date folder."""
    _night(tmp_path, "2026-09-18", data_age_s=60)
    d = tmp_path / "captures" / "2026-09-19"
    d.mkdir(parents=True)
    (d / "Tepna_20260919000000_LINK.csv").write_text("x\n")  # a sidecar, and lexically newer
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: {"2026-09-18", "2026-09-19"})
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    assert capture.STATUS["solid"]["night"] == "2026-09-18"


def test_a_pending_verdict_that_cannot_be_composed_is_logged_and_nothing_is_published(tmp_path, monkeypatch, caplog):
    _night(tmp_path, "2026-09-19", data_age_s=60)
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: {"2026-09-19"})
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    monkeypatch.setattr(
        capture.solid_night, "pending_verdict", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom"))
    )
    with caplog.at_level("WARNING"):
        _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    assert any("solid-night: 2026-09-19 — pending verdict not composed" in r.getMessage() for r in caplog.records)
    assert "solid" not in capture.STATUS


def test_an_empty_captures_tree_publishes_nothing_rather_than_a_night_shaped_null(tmp_path, monkeypatch):
    (tmp_path / "captures").mkdir(parents=True)
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    assert "solid" not in capture.STATUS


def test_a_verdict_older_judge_code_wrote_is_re_judged_one_night_per_poll(tmp_path, monkeypatch, caplog):
    """The 2026-10-09 defect: a settled night's data never changes, so its verdict stood after the judge was
    fixed. Two nights judged under OLD; the daemon restarts on NEW with the judge changed between them. Each
    poll re-judges ONE night, the withdrawal says why, and once both carry NEW the poller stands down.

    The budget goes to the NEWEST night first (board 14000). The window walks oldest first, so walk order
    put the night a reader asks about behind every older night in the window."""
    a, b = _night(tmp_path, "2026-09-17"), _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    audits = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(audits))
    monkeypatch.setattr(capture.solid_night, "_moved", {})
    monkeypatch.setattr(capture.solid_night._bid, "_git", lambda *a, **k: "capture-host/solid_night_inputs.py")
    monkeypatch.setattr(capture.verdict, "commit_sha", lambda: "01d01d01")
    _poll_once(monkeypatch, tmp_path)
    assert audits == ["2026-09-17", "2026-09-18"]
    monkeypatch.setattr(capture.verdict, "commit_sha", lambda: "4e44e401")
    with caplog.at_level("INFO"):
        _poll_once(monkeypatch, tmp_path)
    assert audits[2:] == ["2026-09-18"], "one re-judge per poll, and the NEWEST night takes the budget"
    why = capture.solid_night.CODE_MOVED.format(old="01d01d01", new="4e44e401")
    assert any(why in r.getMessage() for r in caplog.records)
    w = json.loads((b / capture.solid_night.WITHDRAWN_NAME).read_text().splitlines()[-1])
    assert w["reason"] == why and w["replaced_by"]["commit"] == "4e44e401"
    _poll_once(monkeypatch, tmp_path)
    assert audits[3:] == ["2026-09-17"]
    wa = [json.loads(ln) for ln in (a / capture.solid_night.WITHDRAWN_NAME).read_text().splitlines()]
    assert [w["reason"] for w in wa] == [why], wa
    _poll_once(monkeypatch, tmp_path)
    assert audits[4:] == [], "both nights carry the running commit now: nothing is re-judged"


def test_a_stored_UNKNOWN_or_FAIL_is_RE_JUDGED_BEFORE_a_PASS(tmp_path, monkeypatch):
    """Board 14000. The budget is ONE night per poll, so the order IS the remedy. A stored PASS is the
    verdict a judge fix is least likely to move, so an UNKNOWN or a FAIL goes first, newest inside a rank."""
    a, b = _night(tmp_path, "2026-09-17"), _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    audits = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(audits))
    monkeypatch.setattr(capture.solid_night, "_moved", {})
    monkeypatch.setattr(capture.solid_night._bid, "_git", lambda *a, **k: "capture-host/solid_night_inputs.py")
    monkeypatch.setattr(capture.verdict, "commit_sha", lambda: "01d01d01")
    _poll_once(monkeypatch, tmp_path)
    assert audits == ["2026-09-17", "2026-09-18"]
    for d, st in ((a, "FAIL"), (b, "PASS")):
        vp = d / capture.solid_night.VERDICT_NAME
        obj = json.loads(vp.read_text())  # the real judge wrote it, so the provenance commit stays
        obj["status"] = st
        vp.write_text(json.dumps(obj))
    monkeypatch.setattr(capture.verdict, "commit_sha", lambda: "4e44e401")
    _poll_once(monkeypatch, tmp_path)
    assert audits[2:] == ["2026-09-17"], "the older FAIL takes the budget before the newer PASS"


def test_a_config_edit_that_changes_the_expected_devices_re_judges_the_night_once(tmp_path, monkeypatch, caplog):
    """The 2026-11-16 regression end to end: a required Muse the judge cannot map made the night UNKNOWN,
    and marking it optional must clear that without new data. Each config edit costs one re-judge, the
    withdrawal names the device sets, and the poller then stands down."""
    a = _night(tmp_path, "2026-09-17")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    audits = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(audits))
    monkeypatch.setattr(capture.verdict, "commit_sha", lambda: "01d01d01")
    h10 = _cfg_devices()
    muse = {"name": "Muse TEST0001", "model": "S-Athena"}
    _poll_once(monkeypatch, tmp_path, devices=h10)
    _poll_once(monkeypatch, tmp_path, devices=h10)
    assert audits == ["2026-09-17"], "no edit: the stored verdict stands"
    with caplog.at_level("INFO"):
        _poll_once(monkeypatch, tmp_path, devices=[*h10, muse])
    assert audits[1:] == ["2026-09-17"]
    added = capture.solid_night.DEVICES_MOVED.format(old="Polar H10 0284", new="Muse TEST0001, Polar H10 0284")
    assert any(added in r.getMessage() for r in caplog.records)
    v = json.loads((a / capture.solid_night.VERDICT_NAME).read_text())
    assert "Muse TEST0001" in v["result"]["devices"]
    _poll_once(monkeypatch, tmp_path, devices=[*h10, muse])
    assert audits[2:] == [], "the re-judge wrote the expected set: the night converged"
    _poll_once(monkeypatch, tmp_path, devices=[*h10, dict(muse, optional=True)])
    assert audits[2:] == ["2026-09-17"]
    dropped = capture.solid_night.DEVICES_MOVED.format(old="Muse TEST0001, Polar H10 0284", new="Polar H10 0284")
    w = [json.loads(ln) for ln in (a / capture.solid_night.WITHDRAWN_NAME).read_text().splitlines()]
    assert [x["reason"] for x in w] == [added, dropped], w
    _poll_once(monkeypatch, tmp_path, devices=[*h10, dict(muse, optional=True)])
    assert audits[3:] == []


def test_a_re_judged_older_night_does_not_pull_the_status_card_back(tmp_path, monkeypatch):
    d = _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    shown = {"night": "2026-09-19", "status": "PASS"}
    monkeypatch.setattr(capture, "STATUS", {"solid": dict(shown)})
    _poll_once(monkeypatch, tmp_path)
    assert (d / capture.solid_night.VERDICT_NAME).exists(), "the older night's verdict is still written"
    assert capture.STATUS["solid"] == shown, "but the card keeps the newer night"


# ── the audit and the verdict run OFF this process (QC-SPAWN-CHILD, 2026-10-13) ──────────────────────
def test_where_the_audit_RAN_is_published_beside_what_it_found(tmp_path, monkeypatch):
    """A full audit and composition cost this process +311..+605 MB of peak per night (vigil
    2026-10-12), so both now run in the poll's one spawned child. Which process did the work is a fact
    about the measurement, and it is published the way `qc.isolation` is — on the surface the finding
    itself lands on. Here the suite's own fake keeps the work in this process, and the field says so."""
    _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    _poll_once(monkeypatch, tmp_path)
    assert capture.STATUS["loss"]["2026-09-18"]["isolation"] == "thread"
    assert capture._LOSS_ISOLATION == "thread" and capture.STATUS["loss"]["2026-09-18"]["status"] == "UNKNOWN"


def test_a_poll_with_NOTHING_TO_DO_does_not_pay_for_a_child(tmp_path, monkeypatch):
    """A box carrying settled nights polls every 30 minutes and almost always has no work: the audit is
    current and the verdict is newer than it. Two stats answer that in this process, and a spawn to
    discover it would be 0.3 s and a full interpreter per poll, forever."""
    _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    _poll_once(monkeypatch, tmp_path)  # the first poll audits and composes

    async def refuse(*a, **k):
        raise AssertionError("a poll with no work asked for a child")

    monkeypatch.setattr(capture, "_qc_offload", refuse)
    _poll_once(monkeypatch, tmp_path)  # the second has nothing to do


def test_an_audit_that_raises_no_longer_takes_the_PENDING_statement_down_with_it(tmp_path, monkeypatch):
    """🔴 A SECOND NIGHT'S ABSENCE CAUSED BY THE FIRST NIGHT'S FAILURE. When the audit ran in this frame
    its exception left the per-night loop AND skipped `_solid_pending`, so a settled night that could
    not be audited also suppressed the statement about the night still being captured — the morning card
    kept a verdict under an older date. The batch returns the failure as a value, so both run."""
    _night(tmp_path, "2026-09-18")  # settled, and its audit will raise
    _night(tmp_path, "2026-09-19", data_age_s=0)  # still recording ⇒ the pending night
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    _poll_once(monkeypatch, tmp_path)
    assert capture.STATUS["solid"]["night"] == "2026-09-19"
    assert capture.STATUS["solid"]["reason"] == "not settled", capture.STATUS["solid"]


def test_a_CHILD_THAT_DIED_is_a_poll_that_did_not_run_and_the_poller_says_so(tmp_path, monkeypatch, caplog):
    """A batch that did not run must not read as one that ran. `_qc_offload` lets `BrokenProcessPool`
    propagate on purpose — a worker killed under us (the box OOM-killing the child is the case that
    matters) is not a night without findings — and the poller's own handler is what names it. This is
    the path the per-night `loss_error` does NOT cover: that one is the audit raising INSIDE a living
    child, which comes back as a value."""
    _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))

    async def died(*a, **k):
        raise concurrent.futures.process.BrokenProcessPool("worker died")

    monkeypatch.setattr(capture, "_qc_offload", died)
    with caplog.at_level("WARNING"):
        _poll_once(monkeypatch, tmp_path)
    assert any("loss-audit: poll failed" in r.getMessage() for r in caplog.records)
    assert "loss" not in capture.STATUS, "nothing is published about a night nothing audited"


# ── the card's floor at startup (residue 2026-10-21-the-solid-card-states-a-stale-night-…) ───────────
def _stored(root, night, obj):
    """A written SOLID-VERDICT.json beside `night`, with no capture data: judged, not re-judgeable."""
    d = root / "captures" / night
    d.mkdir(parents=True, exist_ok=True)
    (d / capture.solid_night.VERDICT_NAME).write_text(json.dumps(obj))
    return d


def test_the_card_is_seeded_from_the_newest_written_verdict_at_startup(tmp_path, monkeypatch, caplog):
    """All six fields the two publish paths write, mapped from the file's own two levels.

    The run statement, the solid count and the exit flag live under `result.run`; the night, the status
    and the reason are at the top. The card draws only the second three, and the first three are carried
    anyway so the object's shape does not depend on which path last wrote it."""
    _stored(tmp_path, "2026-09-17", {"status": "FAIL", "reason": "earlier night"})
    _stored(
        tmp_path,
        "2026-09-19",
        {
            "status": "PASS",
            "reason": None,
            "result": {"run": {"statement": "3 solid of 5 nights over 5 days", "solid": 3, "exit": False}},
        },
    )
    monkeypatch.setattr(capture, "STATUS", {})
    with caplog.at_level("INFO"):
        capture._seed_solid(str(tmp_path / "captures"))
    assert capture.STATUS["solid"] == {
        "night": "2026-09-19",
        "status": "PASS",
        "reason": None,
        "run": "3 solid of 5 nights over 5 days",
        "solid": 3,
        "exit": False,
    }
    assert any("card seeded from 2026-09-19 PASS" in r.getMessage() for r in caplog.records)


def test_a_not_applicable_nights_absent_run_is_null_on_the_card_never_a_zero(tmp_path, monkeypatch):
    """∅ `result: null` is the verdict contract's own shape for NOT_APPLICABLE, so the run is ABSENT.

    A zero count with a false exit would read as "this programme has zero solid nights and has not
    exited", which is a measurement. Nothing measured it: the night was skipped."""
    _stored(tmp_path, "2026-09-19", {"status": "NOT_APPLICABLE", "reason": "probe night", "result": None})
    monkeypatch.setattr(capture, "STATUS", {})
    capture._seed_solid(str(tmp_path / "captures"))
    s = capture.STATUS["solid"]
    assert (s["night"], s["status"], s["reason"]) == ("2026-09-19", "NOT_APPLICABLE", "probe night")
    assert s["run"] is None and s["solid"] is None and s["exit"] is None, s


def test_a_box_that_has_judged_no_night_seeds_nothing_and_says_so(tmp_path, monkeypatch, caplog):
    """∅ No verdict anywhere leaves the key absent, so `renderSolidNight` keeps the card hidden."""
    (tmp_path / "captures" / "2026-09-19").mkdir(parents=True)  # a night, and nothing has judged it
    monkeypatch.setattr(capture, "STATUS", {})
    with caplog.at_level("INFO"):
        capture._seed_solid(str(tmp_path / "captures"))
    assert "solid" not in capture.STATUS
    assert any("the card seeds nothing" in r.getMessage() for r in caplog.records)


def test_after_a_restart_the_seed_keeps_a_re_judged_older_night_off_the_card(tmp_path, monkeypatch):
    """THE DEFECT ITSELF. `_publish_solid` promises a re-judged older night is written but not published.

    With `STATUS` empty after a restart that promise holds for nothing, and the poller walks its window
    oldest-first — measured on the box as `PASS · 2026-09-08` while 09-20 recorded. The seed is the
    floor that rule needs. The control below is the same poll with the seed removed."""
    older = _night(tmp_path, "2026-09-18")  # settled DATA: this night is the one the poller re-judges
    _stored(tmp_path, "2026-09-19", {"status": "PASS", "reason": None})  # the newest JUDGED night
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    monkeypatch.setattr(capture, "STATUS", {})
    _poll_once(monkeypatch, tmp_path)
    assert (older / capture.solid_night.VERDICT_NAME).exists(), "the older night is still judged and written"
    assert capture.STATUS["solid"]["night"] == "2026-09-19", "and the card states the newest judged night"
    # CONTROL — the seed removed, nothing else changed: the card reads the older night back. Its
    # verdict goes with it, because the poll above already wrote one under the running commit and a
    # night that carries that commit is re-judged by nothing.
    (older / capture.solid_night.VERDICT_NAME).unlink()
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture, "_seed_solid", lambda captures: None)
    _poll_once(monkeypatch, tmp_path)
    assert capture.STATUS["solid"]["night"] == "2026-09-18", "which is the state the row logged"


# ---- a night is judged only after its band closes (residue
# `2026-11-03-a-night-is-judged-and-announced-before-its-band-opens`) ----


def _at(monkeypatch, *ymdhm):
    import datetime as dt

    now = dt.datetime(*ymdhm)
    monkeypatch.setattr(capture, "_now", lambda: now)
    return now


def _ts(*ymdhm):
    import datetime as dt

    return dt.datetime(*ymdhm).timestamp()


def _aged(d, *ymdhm):
    import datetime as dt

    t = dt.datetime(*ymdhm).timestamp()
    for f in d.iterdir():
        os.utime(str(f), (t, t))


def test_the_band_a_folder_names_is_before_open_or_closed():
    import datetime as dt

    import solid_night_inputs as sni

    nd = "/x/2026-10-03"
    assert sni.band_phase(nd, dt.datetime(2026, 10, 3, 5, 6)) == "before"
    assert sni.band_phase(nd, dt.datetime(2026, 10, 3, 17, 59, 59)) == "before"
    assert sni.band_phase(nd, dt.datetime(2026, 10, 3, 18, 0)) == "open"
    assert sni.band_phase(nd, dt.datetime(2026, 10, 4, 9, 59, 59)) == "open"
    assert sni.band_phase(nd, dt.datetime(2026, 10, 4, 10, 0)) == "closed"
    assert sni.band_phase("/x/not-a-date", dt.datetime(2026, 10, 4, 10, 0)) is None


def test_a_morning_only_folder_is_not_judged_before_its_band_opens(tmp_path, monkeypatch):
    """vigil 2026-11-03: a ring file set that began at 04:18 sat in the calendar date's folder, settled, and
    was judged UNKNOWN over 0 of 0 nights for a band that opens at 18:00 that evening."""
    _aged(_night(tmp_path, "2026-10-02"), 2026, 10, 3, 6, 0)
    _aged(_night(tmp_path, "2026-10-03"), 2026, 10, 3, 5, 0)  # the morning fragment
    _at(monkeypatch, 2026, 10, 3, 10, 30)
    monkeypatch.setattr(capture, "STATUS", {})
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls))
    _poll_once(monkeypatch, tmp_path)
    assert calls == ["2026-10-02"]
    assert capture.STATUS["solid"]["night"] == "2026-10-02", "the card keeps the night that happened"
    assert not (tmp_path / "captures" / "2026-10-03" / capture.solid_night.VERDICT_NAME).exists()
    _at(monkeypatch, 2026, 10, 4, 10, 0)  # CONTROL: once its own band closes, the folder is judged
    _poll_once(monkeypatch, tmp_path)
    assert calls == ["2026-10-02", "2026-10-03"]


def test_a_verdict_dated_after_now_is_judged_again_once_and_newest_first(tmp_path, monkeypatch, caplog):
    """The clock goes 3 h ahead, the poller judges two nights, and the clock goes back. Data that comes then
    is older than the stamp of the verdict, so the verdict looked fresh and the data stayed unseen."""
    _aged(_night(tmp_path, "2026-10-01"), 2026, 10, 2, 6, 0)
    late = _night(tmp_path, "2026-10-02")
    _aged(late, 2026, 10, 3, 6, 0)
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls))
    _at(monkeypatch, 2026, 10, 3, 15, 0)  # 3 h ahead of the true time
    _poll_once(monkeypatch, tmp_path)
    assert calls == ["2026-10-01", "2026-10-02"]
    _at(monkeypatch, 2026, 10, 3, 14, 0)
    t = _ts(2026, 10, 3, 12, 30)
    os.utime(late / "Polar_H10_0284_20260920220000_ECG.txt", (t, t))
    calls.clear()
    with caplog.at_level("INFO"):
        _poll_once(monkeypatch, tmp_path)
        assert calls == ["2026-10-02"], "one night for each poll, the newest one first"
        _poll_once(monkeypatch, tmp_path)
        assert calls == ["2026-10-02", "2026-10-01"]
        _poll_once(monkeypatch, tmp_path)
    assert calls == ["2026-10-02", "2026-10-01"], "each night has a verdict of the right clock now"
    said = "the time stamp of the stored verdict is later than the clock"
    assert [m for m in caplog.messages if said in m] == [
        f"solid-night: 2026-10-02 — {said}",
        f"solid-night: 2026-10-01 — {said}",
    ]


def test_a_verdict_with_the_stamp_of_the_newest_data_is_not_judged_again(tmp_path, monkeypatch):
    d = _night(tmp_path, "2026-10-02")
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls))
    (d / capture.loss_audit.VERDICT_NAME).write_text("{}")
    _aged(d, 2026, 10, 3, 6, 0)  # the data and the verdict
    _at(monkeypatch, 2026, 10, 3, 14, 0)
    _poll_once(monkeypatch, tmp_path)
    assert calls == []


def test_a_verdict_dated_exactly_now_is_not_judged_again(tmp_path, monkeypatch):
    _aged(_night(tmp_path, "2026-10-02"), 2026, 10, 3, 6, 0)
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls))
    _at(monkeypatch, 2026, 10, 3, 14, 0)
    _poll_once(monkeypatch, tmp_path)
    _poll_once(monkeypatch, tmp_path)
    assert calls == ["2026-10-02"]


def test_a_settled_night_whose_band_is_open_is_pending_not_judged(tmp_path, monkeypatch):
    _aged(_night(tmp_path, "2026-10-02"), 2026, 10, 3, 6, 0)
    _at(monkeypatch, 2026, 10, 3, 7, 0)
    monkeypatch.setattr(capture, "STATUS", {})
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls))
    _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    assert calls == []
    s = capture.STATUS["solid"]
    assert s["night"] == "2026-10-02" and s["reason"] == capture.solid_night.NOT_SETTLED
    assert s["settles_in_s"] == 0.0
    assert not (tmp_path / "captures" / "2026-10-02" / capture.solid_night.VERDICT_NAME).exists()


def test_the_seed_skips_a_verdict_written_beside_a_band_that_has_not_closed(tmp_path, monkeypatch):
    _stored(tmp_path, "2026-10-02", {"status": "PASS", "reason": None})
    _stored(tmp_path, "2026-10-03", {"status": "UNKNOWN", "reason": "0 solid of 0"})
    _at(monkeypatch, 2026, 10, 3, 10, 30)
    monkeypatch.setattr(capture, "STATUS", {})
    capture._seed_solid(str(tmp_path / "captures"))
    assert capture.STATUS["solid"]["night"] == "2026-10-02"


def test_a_fragment_still_recording_before_its_band_opens_is_not_the_pending_night(tmp_path, monkeypatch):
    _aged(_night(tmp_path, "2026-10-02"), 2026, 10, 3, 4, 0)
    _night(tmp_path, "2026-10-03", data_age_s=60)  # the fragment, still inside its settle window
    _at(monkeypatch, 2026, 10, 3, 5, 10)
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer([]))
    _poll_once(monkeypatch, tmp_path, devices=_cfg_devices())
    assert capture.STATUS["solid"]["night"] == "2026-10-02"


# ---- a night that starts after midnight is judged (residue
# `2026-11-07-a-night-that-starts-after-midnight-is-never-judged`) ----


def _file(d, name, *ymdhm):
    import datetime as dt

    d.mkdir(parents=True, exist_ok=True)
    f = d / name
    f.write_text("Phone timestamp;x\n")
    t = dt.datetime(*ymdhm).timestamp()
    os.utime(str(f), (t, t))
    return t


def test_the_recording_newest_mtime_reads_the_next_day_inside_the_band(tmp_path):
    import solid_night_inputs as sni

    cap = tmp_path / "captures"
    d, nxt = cap / "2026-10-03", cap / "2026-10-04"
    _file(d, "Tepna_20261003000018_LINK.csv", 2026, 10, 4, 9, 0)  # a sidecar: the box, not data
    assert sni.recording_newest_mtime(str(d)) is None
    t_in = _file(nxt, "Polar_H10_0284_20261004002801_ECG.txt", 2026, 10, 4, 6, 0)
    _file(nxt, "Polar_H10_0284_20261004120000_ECG.txt", 2026, 10, 4, 13, 0)  # the next band: not this night
    assert sni.recording_newest_mtime(str(d)) == t_in
    t_own = _file(d, "Polar_H10_0284_20261003220000_ECG.txt", 2026, 10, 4, 7, 0)
    assert sni.recording_newest_mtime(str(d)) == t_own, "the newest of the two folders"
    other = tmp_path / "not-a-date"
    t_x = _file(other, "Polar_H10_0284_20261003220000_ECG.txt", 2026, 10, 4, 5, 0)
    assert sni.recording_newest_mtime(str(other)) == t_x


def test_a_night_that_starts_after_midnight_is_judged(tmp_path, monkeypatch):
    """MEASURED on the capture box 2026-11-07: the 2026-10-03 folder held only sidecars, the H10 began at
    00:28 in the 2026-10-04 folder, and the night was never judged."""
    cap = tmp_path / "captures"
    _file(cap / "2026-10-03", "Tepna_20261003000018_LINK.csv", 2026, 10, 4, 9, 0)
    _file(cap / "2026-10-04", "Polar_H10_0284_20261004002801_ECG.txt", 2026, 10, 4, 7, 0)
    _at(monkeypatch, 2026, 10, 4, 10, 30)
    monkeypatch.setattr(capture, "STATUS", {})
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls))
    _poll_once(monkeypatch, tmp_path)
    assert calls == ["2026-10-03"], "the 10-04 folder names a band that is still open"


def test_a_rejected_name_listed_first_does_not_hide_a_kept_name_after_it(tmp_path, monkeypatch):
    """`keep` skips ONE name and reads on. The listing order is the filesystem's, so pin both orders."""
    import nightqc

    d = tmp_path / "2026-10-04"
    t_in = _file(d, "Polar_H10_0284_20261004002801_ECG.txt", 2026, 10, 4, 6, 0)
    _file(d, "Polar_H10_0284_20261004120000_ECG.txt", 2026, 10, 4, 13, 0)
    out, inn = "Polar_H10_0284_20261004120000_ECG.txt", "Polar_H10_0284_20261004002801_ECG.txt"
    real = os.listdir
    for order in ([out, inn], [inn, out]):
        monkeypatch.setattr(nightqc.os, "listdir", lambda p, o=order: o if p == str(d) else real(p))
        assert nightqc.newest_data_mtime(str(d), keep=lambda n: n == inn) == t_in, order


def _offload_args(monkeypatch, tmp_path, cfg_extra):
    """One poll over one settled night, with the batch RECORDED instead of spawned.

    The child is what writes the stitch, so what the parent hands it is the whole contract under test.
    A spawn here would also cost a process per assertion."""
    _night(tmp_path, "2026-09-18")
    monkeypatch.setattr(capture, "STATUS", {})
    monkeypatch.setattr(capture.diskguard, "active_nights", lambda c, s: set())
    seen = []

    async def record(fn, *args, **kw):
        seen.append((fn, args))
        return []

    monkeypatch.setattr(capture, "_qc_offload", record)
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": [], **cfg_extra}, str(tmp_path)))
    capture._STOP.clear()
    batch = [a for fn, a in seen if fn is capture.qc_child.audit_and_compose]
    assert len(batch) == 1, seen
    return batch[0]


def test_the_stitch_DIRECTORY_comes_from_the_CONFIG_and_this_process_resolves_it(tmp_path, monkeypatch):
    """🔴 THE CONFIG READ STAYS IN THE DAEMON. `qc.stitch_dir` lets a box put 35 GB of derived output on
    another volume than its captures (row 2026-12-10-no-policy-covers-the-derived-stitched-tree), and
    the value reaches the stitcher as the sixth argument of the batch. Resolving it in the child instead
    would make a spawned child read a config file, which `qc_child` promises it never does."""
    args = _offload_args(monkeypatch, tmp_path, {"qc": {"stitch_dir": "/mnt/derived/31d"}})
    assert args[-2] == "/mnt/derived/31d"


def test_a_box_that_NAMES_NO_stitch_dir_still_stitches_under_its_own_root(tmp_path, monkeypatch):
    """Every box ran `<root>/stitched` before the key existed, and a key the owner has not set must not
    move a tree. The root here is the poller's own argument, never `/srv/tepna`."""
    args = _offload_args(monkeypatch, tmp_path, {})
    assert args[-2] == os.path.join(str(tmp_path), "stitched")


# ---- the settle test reads real time, never the capture axis (API sweep, 2026-12-13 · capture.loss_poller) ----


def test_the_settle_test_is_not_moved_by_an_absorbed_shift_on_the_capture_axis(tmp_path, monkeypatch):
    """`_now()` may sit an hour off civil time after an absorbed fall-back (`civil == _now() +
    absorbed_shift_sec()`). File mtimes are real instants, so the settle test must not read that frame:
    data 10 min old under a 30 min window is NOT settled, whatever the capture axis says."""
    import datetime as dt

    real = dt.datetime.now()
    monkeypatch.setattr(capture, "_now", lambda: real + dt.timedelta(hours=1))  # stamps an hour AHEAD
    monkeypatch.setattr(capture, "_civil_shift", -3600.0)  # the fall-back sign, per absorbed_shift_sec
    d = _night(tmp_path, "2026-09-18", data_age_s=600.0)
    monkeypatch.setattr(capture, "STATUS", {})
    calls = []
    monkeypatch.setattr(capture.loss_audit, "write_night", _audit_writer(calls))
    cfg = {"loss_audit": {"poll_sec": 1}, "devices": [], "storage": {"settle_sec": 1800}}
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller(cfg, str(tmp_path)))
    capture._STOP.clear()
    assert calls == [], "a night whose data is 10 min old was judged settled under a 30 min window"
    # CONTROL: the same night with data 40 min old IS settled and judged.
    _aged(d, *(real - dt.timedelta(minutes=40)).timetuple()[:6])
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller(cfg, str(tmp_path)))
    capture._STOP.clear()
    assert calls == ["2026-09-18"]


# ---- the 31-day stitch: a failure is seen and tried again (Tern #23726, read 29 P1) ----


def _stitch_poll(monkeypatch, tmp_path, due, rows):
    """One poll with no night on disk: what `stitch_due` was asked, and the batches it started."""
    asked, batches = [], []

    def stitch_due(*a):
        asked.append(a)
        return due

    async def offload(fn, *args, **_kw):
        batches.append(args)
        return rows

    monkeypatch.setattr(capture.stitch_31d, "stitch_due", stitch_due)
    monkeypatch.setattr(capture, "_qc_offload", offload)
    monkeypatch.setattr(capture, "STATUS", {})
    (tmp_path / "captures").mkdir()
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, 1)
    _run(capture.loss_poller({"loss_audit": {"poll_sec": 1}, "devices": []}, str(tmp_path)))
    capture._STOP.clear()
    return asked, batches


def test_a_poll_with_no_night_to_judge_still_tries_a_stitch_that_is_due(monkeypatch, tmp_path, caplog):
    row = {"stitch": {"ok": False, "error": "OSError: disk full"}}
    with caplog.at_level("INFO"):
        asked, batches = _stitch_poll(monkeypatch, tmp_path, True, [row])
    captures, stitched = str(tmp_path / "captures"), str(tmp_path / "stitched")
    assert [a[:2] for a in asked] == [(captures, stitched)] and isinstance(asked[0][2], float), asked
    assert len(batches) == 1 and batches[0][0] == [] and batches[0][-2:] == (stitched, captures), batches
    s = capture.STATUS["stitch"]
    assert (s["ok"], s["error"]) == (False, "OSError: disk full") and len(s["at"]) == 19, s
    lines = [(r.levelname, r.getMessage()) for r in caplog.records if "stitch" in r.getMessage()]
    assert lines == [
        (
            "WARNING",
            "stitch: failed, so the stitched outputs are not current — OSError: disk full; the next try is in 6 h",
        )
    ]


def test_a_poll_with_no_night_and_no_stitch_due_starts_no_child(monkeypatch, tmp_path):
    asked, batches = _stitch_poll(monkeypatch, tmp_path, False, [])
    assert len(asked) == 1 and batches == [] and "stitch" not in capture.STATUS


def test_a_stitch_that_worked_is_a_status_and_one_info_line(monkeypatch, tmp_path, caplog):
    with caplog.at_level("INFO"):
        _stitch_poll(monkeypatch, tmp_path, True, [{"stitch": {"ok": True, "tools": ["a", "b"]}}])
    assert capture.STATUS["stitch"]["tools"] == ["a", "b"]
    assert [r.levelname for r in caplog.records if "stitched for 2 tool(s)" in r.getMessage()] == ["INFO"]
