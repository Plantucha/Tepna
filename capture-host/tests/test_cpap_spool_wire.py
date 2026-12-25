# tepna-capture — tests/test_cpap_spool_wire.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The daemon wiring for the scheduled stored-spool pull: capture._maybe_start_cpap_spool_pull and
# capture._cpap_spool_loop. Sibling of test_as11_shadow_wire.py, same injected-seam discipline —
# no radio, no clock, no real sleep. The bleak connect closure is the only pragma'd edge.

import asyncio
import datetime as _dt
import os
import tempfile

import capture
import pytest
import spool_marker

ARMED = {"cpap": {"spool_pull": {"enabled": True}}}
CREDS = {"masterPairKey": "aa" * 32, "clientId": "tepna", "ble_addr": "AA:BB:CC:DD:EE:FF"}


# ── _maybe_start_cpap_spool_pull ─────────────────────────────────────────────
def test_disabled_is_a_noop_but_SAYS_SO(tmp_path, caplog):
    tasks = []
    with caplog.at_level("INFO"):
        assert capture._maybe_start_cpap_spool_pull({}, "cfg.yaml", str(tmp_path), object(), tasks) is None
    assert tasks == []
    # The whole point of the arming line: `autopull_arming` exists because a path that never armed
    # printed NOTHING, and no gate can observe an absent line.
    assert "NOT armed" in caplog.text and "never inherits" in caplog.text


def test_a_window_colliding_with_the_harvest_refuses_at_the_WIRING(tmp_path, caplog):
    cfg = {"cpap": {"enabled": True, "at_hour": 13, "spool_pull": {"enabled": True, "at_hour": 14}}}
    tasks = []
    with caplog.at_level("INFO"):
        assert capture._maybe_start_cpap_spool_pull(cfg, "cfg.yaml", str(tmp_path), object(), tasks) is None
    assert tasks == [] and "14" in caplog.text


def test_armed_without_creds_is_a_noop_and_names_the_reason(tmp_path, caplog):
    tasks = []
    with caplog.at_level("INFO"):
        r = capture._maybe_start_cpap_spool_pull(
            ARMED, "cfg.yaml", str(tmp_path), object(), tasks, load_creds=lambda _p: None
        )
    assert r is None and tasks == [] and "pair the AS11 first" in caplog.text


def test_armed_starts_the_task_labels_it_and_logs_the_window(tmp_path, caplog):
    made = []
    tasks = []

    # A UNIQUE OBJECT, never "TASK": `TASK_LABELS` is id()-keyed and CPython interns short string
    # literals, so a sibling test returning "TASK" collides on the same key.
    sentinel = object()

    def _create_task(coro):
        coro.close()  # never run it here; this test is about the WIRING
        made.append(coro)
        return sentinel

    async def _connect():  # pragma: no cover — injected so the bleak edge is never built
        raise AssertionError

    with caplog.at_level("INFO"):
        r = capture._maybe_start_cpap_spool_pull(
            ARMED,
            "cfg.yaml",
            str(tmp_path),
            _Ctl(),
            tasks,
            load_creds=lambda _p: CREDS,
            connect_factory=_connect,
            create_task=_create_task,
        )

    assert r is sentinel and tasks == [sentinel]
    assert capture.TASK_LABELS[id(sentinel)] == "CPAP stored-spool pull"
    assert "ARMED" in caplog.text and "10:00-12:00" in caplog.text


class _Ctl:
    _busy = staticmethod(lambda: False)


# ── resolve_spool_root — no data path may depend on the daemon's cwd ─────────────────────────────────
def test_a_RELATIVE_configured_spool_root_resolves_against_the_box_root():
    """🔴 THE 2026-09-01 VIGIL INCIDENT, pinned. The owner's config said `root: captures/cpap-spool`
    — the `dest_subdir` idiom one line below it — and the value was consumed verbatim, so the 10:00
    pull resolved it against the daemon's CWD and wrote the only copy of real AS11 rounds INTO the
    /opt/tepna checkout, which then blocked every hourly auto-deploy (tepna-update refuses a dirty
    tree). Both halves of the contract, asserted: relative → joined to the box root; absolute →
    honored verbatim."""
    assert capture.resolve_spool_root("captures/cpap-spool", "/srv/tepna") == "/srv/tepna/captures/cpap-spool"
    assert capture.resolve_spool_root("/mnt/big/spool", "/srv/tepna") == "/mnt/big/spool"


def test_an_absent_spool_root_keeps_the_documented_default():
    assert capture.resolve_spool_root(None, "/srv/tepna") == "/srv/tepna/cpap-spool"
    assert capture.resolve_spool_root("", "/srv/tepna") == "/srv/tepna/cpap-spool"


def test_the_armed_path_routes_through_the_resolver(tmp_path, caplog):
    """The wiring, not just the pure rule: an armed start with a relative configured root must LOG
    the resolved absolute path — the ARMED line is the one surface an operator checks."""
    cfg = {
        "cpap": {
            "enabled": True,
            "at_hour": 13,
            "spool_pull": {"enabled": True, "at_hour": 10, "window_h": 2, "root": "captures/cpap-spool"},
        }
    }
    sentinel = object()

    def _create_task(coro):
        coro.close()
        return sentinel

    async def _connect():  # pragma: no cover — injected so the bleak edge is never built
        raise AssertionError

    with caplog.at_level("INFO"):
        capture._maybe_start_cpap_spool_pull(
            cfg,
            "cfg.yaml",
            str(tmp_path),
            _Ctl(),
            [],
            load_creds=lambda _p: CREDS,
            connect_factory=_connect,
            create_task=_create_task,
        )
    assert str(tmp_path / "captures" / "cpap-spool") in caplog.text, caplog.text


# ── _cpap_spool_loop ─────────────────────────────────────────────────────────
def _drive(
    *,
    blocked_by=None,
    cycle=None,
    ticks=2,
    recovering=False,
    hour=10,
    end_mono=None,
    after_therapy_s=None,
    therapy=None,
    harvest_hours=frozenset(),
    marker_path=None,
    is_capturing=lambda: False,
    creds=None,
    **more,
):
    """Run the loop for `ticks` minutes of injected time, then stop it. Returns (calls, states).

    The injected monotonic clock reads 1000 s; `end_mono` is when the last retained session ended.

    The run marker gets a FRESH directory per call unless the caller names one. Left to default from
    `root`, every test here would write one shared file under `/tmp/r`, and the first saved day would
    then suppress the window pull in every later test — an order-dependent suite that passes alone."""
    marker_path = marker_path or os.path.join(tempfile.mkdtemp(prefix="tepna-spool-marker-"), "M.txt")
    calls, states = [], []
    n = {"i": 0}
    capture._CPAP_THERAPY_END["mono"] = end_mono

    async def _sleep(_s):
        n["i"] += 1
        if n["i"] > ticks:
            capture._STOP.set()

    async def _cycle(**kw):
        calls.append(kw)
        return (cycle or (lambda: {"rounds_committed": 1, "cursor": "C"}))()

    capture.STATUS["devices"] = blocked_by or {}
    if recovering:
        capture._RECOVER.set()
    try:
        asyncio.run(
            capture._cpap_spool_loop(
                at_hour=10,
                window_h=2,
                root="/tmp/r",
                creds=CREDS if creds is None else creds,
                connect_factory=None,
                epoch_start="2026-08-01T00:00:00.000Z",
                is_capturing=is_capturing,
                sleep=_sleep,
                now=lambda: _dt.datetime(2026, 8, 26, hour, 30),
                cycle=_cycle,
                st=lambda **kw: states.append(kw),
                after_therapy_s=after_therapy_s,
                harvest_hours=harvest_hours,
                mono=lambda: 1000.0,
                get_therapy=lambda: therapy,
                marker_path=marker_path,
                **more,
            )
        )
    finally:
        capture._STOP.clear()
        capture._RECOVER.clear()
    return calls, states


def _cycles(*results):
    """A `cycle` that returns or raises each result in turn, then repeats the last."""
    q = list(results)

    def _next():
        r = q.pop(0) if len(q) > 1 else q[0]
        if isinstance(r, Exception):
            raise r
        return r

    return _next


OK = {"rounds_committed": 1, "cursor": "C"}


def test_a_retained_session_pulls_after_the_delay_OUTSIDE_the_window(caplog):
    with caplog.at_level("INFO"):
        calls, states = _drive(hour=6, end_mono=600.0, after_therapy_s=300.0, ticks=3)
    assert len(calls) == 1, "one pull per retained session, not one per minute"
    assert capture._CPAP_THERAPY_END["mono"] is None, "the pull consumes the trigger"
    assert "post-therapy trigger — the session ended 400 s ago" in caplog.text
    assert states[-1]["state"] == "idle"


def test_the_post_therapy_pull_waits_out_its_delay():
    calls, _ = _drive(hour=6, end_mono=800.0, after_therapy_s=300.0, ticks=3)
    assert calls == [], "200 s after the session is inside the 300 s the device needs"
    assert capture._CPAP_THERAPY_END["mono"] == 800.0


def test_the_post_therapy_pull_waits_while_the_detector_still_reads_THERAPY():
    calls, _ = _drive(hour=6, end_mono=0.0, after_therapy_s=300.0, therapy=True, ticks=3)
    assert calls == []
    calls, _ = _drive(hour=6, end_mono=0.0, after_therapy_s=300.0, therapy=False, ticks=1)
    assert len(calls) == 1, "out of Therapy, the pull runs"


def test_an_UNSEEN_machine_does_not_hold_the_post_therapy_pull():
    calls, _ = _drive(hour=6, end_mono=0.0, after_therapy_s=300.0, therapy=None, ticks=1)
    assert len(calls) == 1, "a detector that is off would otherwise hold the pull forever"


def test_the_post_therapy_pull_is_OFF_when_unset():
    calls, _ = _drive(hour=6, end_mono=0.0, after_therapy_s=None, ticks=2)
    assert calls == []


def test_no_retained_session_means_no_post_therapy_pull():
    calls, _ = _drive(hour=6, end_mono=None, after_therapy_s=300.0, ticks=2)
    assert calls == []


def test_the_post_therapy_pull_never_starts_inside_the_HARVEST_hours():
    calls, states = _drive(hour=13, end_mono=0.0, after_therapy_s=300.0, harvest_hours=frozenset({13, 14}), ticks=2)
    assert calls == []
    assert states[0] == {"state": "waiting", "detail": "the post-therapy pull waits out the Wi-Fi harvest hours"}
    assert capture._CPAP_THERAPY_END["mono"] == 0.0, "a deferral keeps the trigger"


def test_a_blocked_post_therapy_pull_KEEPS_the_trigger():
    calls, states = _drive(hour=6, end_mono=0.0, after_therapy_s=300.0, recovering=True, ticks=2)
    assert calls == [] and [s["state"] for s in states] == ["waiting"] * 2
    assert capture._CPAP_THERAPY_END["mono"] == 0.0


def test_a_window_pull_consumes_a_pending_trigger_too():
    calls, _ = _drive(hour=10, end_mono=0.0, after_therapy_s=300.0, ticks=3)
    assert len(calls) == 1, "the window pull reads the same page; a second pull would add nothing"
    assert capture._CPAP_THERAPY_END["mono"] is None


def test_a_BUSY_link_is_a_deferral_and_the_window_retries_next_minute(caplog):
    """2026-10-13: the shadow poll held the link at 10:00:46, and the day was lost with no retry."""
    import as11_link_guard

    busy = as11_link_guard.LinkBusy("shadow-poll")
    with caplog.at_level("INFO"):
        calls, states = _drive(cycle=_cycles(busy, OK), ticks=3)
    assert len(calls) == 2, "the busy minute gives the day back; the next minute pulls"
    assert states[1]["state"] == "waiting" and "shadow-poll" in states[1]["detail"]
    assert states[-1]["state"] == "idle"
    assert "CPAP spool pull deferred" in caplog.text


def test_a_BUSY_link_keeps_the_post_therapy_trigger():
    import as11_link_guard

    calls, _ = _drive(
        hour=6, end_mono=0.0, after_therapy_s=300.0, cycle=_cycles(as11_link_guard.LinkBusy("shadow-poll"), OK), ticks=3
    )
    assert len(calls) == 2
    assert capture._CPAP_THERAPY_END["mono"] is None


def test_post_therapy_due_reads_each_input():
    due = capture._post_therapy_pull_due
    assert due(0.0, 300.0, 300.0, False) is True, "the delay is inclusive"
    assert due(0.0, 300.0, 299.9, False) is False
    assert due(0.0, 300.0, 400.0, True) is False
    assert due(None, 300.0, 400.0, None) is False
    assert due(0.0, None, 400.0, None) is False


def test_after_therapy_seconds_reads_the_key():
    import cpap_spool_caller as C

    assert C.after_therapy_seconds({}) == 300.0
    assert C.after_therapy_seconds({"after_therapy_s": 60}) == 60.0
    assert C.after_therapy_seconds({"after_therapy_s": 0}) == 0.0
    for off in (None, False, True, -1, "300"):
        assert C.after_therapy_seconds({"after_therapy_s": off}) is None, off


def test_a_due_and_clear_window_pulls_exactly_once_per_day():
    calls, states = _drive(ticks=3)
    assert len(calls) == 1, "the day is consumed after the attempt — not once per minute"
    assert calls[0]["epoch_start"] == "2026-08-01T00:00:00.000Z"
    assert states[-1]["state"] == "idle"


def test_a_deferral_does_NOT_consume_the_day_and_retries():
    # The scar: a daily job that burns its one chance on a late-sleeping user silently skips days.
    calls, states = _drive(recovering=True, ticks=3)
    assert calls == [], "nothing may be pulled while the adapter is healing"
    assert [s["state"] for s in states] == ["waiting"] * 3, "it retried every minute, as designed"
    assert states[0]["detail"] == "adapter mid-recovery"


def test_a_failing_pull_is_survived_not_fatal(caplog):
    def _boom():
        raise RuntimeError("bleak said no")

    with caplog.at_level("WARNING"):
        calls, states = _drive(cycle=_boom, ticks=3)
    assert len(calls) == 1
    assert states[-1]["state"] == "error" and "bleak said no" in states[-1]["detail"]
    assert "CPAP spool pull failed" in caplog.text


def test_a_nonterminal_stop_is_reported_in_the_line(caplog):
    with caplog.at_level("INFO"):
        _drive(cycle=lambda: {"rounds_committed": 0, "cursor": "C", "stopped": "data-unavailable"}, ticks=2)
    assert "stopped=data-unavailable" in caplog.text


def _record_supervised_wiring(monkeypatch):
    """Record what `_maybe_start_cpap_spool_pull` hands to the supervisor and to the loop, by patching
    the module ATTRIBUTES `capture.keep_running` / `capture._cpap_spool_loop`.

    The pull is started as `keep_running(make_coro, label)` since
    RESOURCE-ORCHESTRATION-AUDIT-2026-09-05 §O2 — supervised, so a crash restarts it instead of ending
    the night's pull silently — and the wiring under test is what the FACTORY builds, so the factory is
    called here and what it passed is recorded.

    🔴 READ THIS BEFORE GOING BACK TO FRAME INTROSPECTION. This helper used to reach into the coroutine
    handed to `create_task` and read `coro.cr_frame.f_locals["make_coro"]`. That is correct on an
    unmutated tree and returns `None` the moment mutmut wraps `keep_running` in its trampoline: the
    coroutine `create_task` receives is then the wrapper's — `async def _trampoline_wrapper(*args,
    **kwargs)` — whose only locals are `args`/`kwargs`, and the wrapped coroutine does not exist until
    the first await. `_cpap_spool_loop` is wrapped the same way one level down, so the kwargs read off
    the inner frame vanished too. Both tests below therefore FAILED inside mutmut's stats pass, and
    `tools/mutate_diff.py` refused NOT_RUN on every capture.py diff before a single mutant ran
    (RESIDUE 2026-09-27-mutmut-stats-pass-fails-on-the-spool-wiring-test). Patching the attribute
    replaces the trampoline itself, so what is recorded here cannot depend on mutmut wrapping anything.
    """
    rec: dict = {}

    async def _unrun():
        pass

    # ⚠️ PLAIN `def`s, NOT `async def`. An async spy records NOTHING: calling it only builds a
    # coroutine, its body runs on await, and the caller closes it unrun — so `rec` stays empty and the
    # assertions red whether or not the wiring is right. A test that fails in BOTH directions proves
    # nothing; the STATUS-writer test below was written that way first and caught in review.
    def _loop_spy(**kw):  # stands in for _cpap_spool_loop; records the kwargs
        rec["loop_kwargs"] = kw
        return _unrun()  # a real coroutine for the caller to close

    def _keep_running_spy(make_coro, label, **kw):
        rec["make_coro"], rec["label"] = make_coro, label
        inner = make_coro()  # what the supervisor awaits — this is what runs `_loop_spy`
        inner.close()
        return _unrun()

    monkeypatch.setattr(capture, "_cpap_spool_loop", _loop_spy)
    monkeypatch.setattr(capture, "keep_running", _keep_running_spy)
    return rec


def _assert_supervised(rec):
    """The pull must go through the supervisor, not straight to `create_task`. Started bare, the spy is
    never called, `rec` stays empty and this fires — the same detection the frame read gave."""
    assert callable(rec.get("make_coro")), "the spool pull must be started under keep_running (supervised), not bare"
    assert isinstance(rec.get("label"), str) and rec["label"], (
        "a supervised task needs its label — TASK_LABELS keys the task table on it"
    )


def test_every_documented_spool_pull_key_is_actually_READ(tmp_path, caplog, monkeypatch):
    """A key documented in config.example.yaml that no code reads is this repo's recurring defect —
    `cpap.wifi_profile` is the standing example (consulted ONLY on the nmcli backend, silently inert
    on the box that actually runs). `spool_type` shipped exactly that way in this very change: it was
    documented, and the wiring passed the function default instead. Caught here, so it stays caught."""
    rec = _record_supervised_wiring(monkeypatch)

    def _create_task(coro):
        coro.close()
        return "TASK"

    async def _connect():  # pragma: no cover — injected; the bleak edge is never built
        raise AssertionError

    cfg = {
        "cpap": {
            "spool_pull": {
                "enabled": True,
                "at_hour": 9,
                "window_h": 3,
                "spool_type": "Detail",
                "epoch_start": "2026-01-01T00:00:00.000Z",
                "root": str(tmp_path / "sp"),
                "after_therapy_s": 90,
            },
            "enabled": True,
            "at_hour": 15,
        }
    }
    with caplog.at_level("INFO"):
        capture._maybe_start_cpap_spool_pull(
            cfg,
            "cfg.yaml",
            str(tmp_path),
            _Ctl(),
            [],
            load_creds=lambda _p: CREDS,
            connect_factory=_connect,
            create_task=_create_task,
        )
    _assert_supervised(rec)
    kw = rec["loop_kwargs"]
    assert kw["spool_type"] == "Detail", "a documented key the wiring never reads is an inert setting"
    assert kw["epoch_start"] == "2026-01-01T00:00:00.000Z"
    assert kw["at_hour"] == 9 and kw["window_h"] == 3
    assert kw["root"] == str(tmp_path / "sp")
    assert "Detail spool" in caplog.text and "09:00-12:00" in caplog.text
    assert kw["after_therapy_s"] == 90.0
    assert kw["harvest_hours"] == frozenset({15, 16}), "an ENABLED harvest's hours hold the post-therapy pull"
    assert "post-therapy pull 90 s after each retained session" in caplog.text
    # The EDF step is on until the owner turns it off.
    assert kw["edf_run"] is capture._run_helper
    cfg["cpap"]["spool_pull"]["archive_edf"] = False
    capture._maybe_start_cpap_spool_pull(
        cfg,
        "cfg.yaml",
        str(tmp_path),
        _Ctl(),
        [],
        load_creds=lambda _p: CREDS,
        connect_factory=_connect,
        create_task=_create_task,
    )
    assert rec["loop_kwargs"]["edf_run"] is None


def _edf_runner(answer):
    seen = []

    async def _run(*argv, timeout):
        seen.append(argv)
        return answer

    return _run, seen


def test_the_pull_writes_the_archive_edf_files_and_reports_them(caplog):
    run, seen = _edf_runner((0, '{"files": [{"new": true}, {"new": false}], "problems": []}'))
    with caplog.at_level("INFO"):
        _calls, states = _drive(edf_run=run, spool_type="Summary,RespiratoryFlow6p25Hz")
    assert [argv[2:4] for argv in seen] == [("/tmp/r", "/tmp/r/edf")]
    at = next(i for i, s in enumerate(states) if "archive_edf" in s)
    assert states[at] == {"archive_edf": {"files": 2, "new": 1, "problems": []}}
    assert states[at + 1]["state"] == "idle" and "last_run" in states[at + 1]
    line = next(r for r in caplog.records if r.getMessage().startswith("CPAP archive EDF"))
    assert line.getMessage() == "CPAP archive EDF: 2 file(s), 1 new, problems: none"
    assert line.levelname == "INFO"


def test_a_fault_in_the_archive_edf_step_is_a_warning_and_the_pull_still_counts(tmp_path, caplog):
    marker = str(tmp_path / "M.txt")
    run, _seen = _edf_runner((1, '{"files": [], "problems": ["a: bad", "b: bad"]}'))
    with caplog.at_level("INFO"):
        calls, states = _drive(edf_run=run, spool_type="RespiratoryFlow6p25Hz", marker_path=marker)
    line = next(r for r in caplog.records if r.getMessage().startswith("CPAP archive EDF"))
    assert (line.levelname, line.getMessage()) == (
        "WARNING",
        "CPAP archive EDF: 0 file(s), 0 new, problems: a: bad; b: bad",
    )
    assert len(calls) == 1 and os.path.exists(marker) and states[-1]["state"] == "idle"


def test_no_archive_edf_step_after_a_summary_pull_a_failed_pull_or_when_it_is_off(caplog):
    run, seen = _edf_runner((0, "{}"))
    with caplog.at_level("INFO"):
        _calls, states = _drive(edf_run=run, spool_type="Summary")
        _calls, off = _drive(spool_type="RespiratoryFlow6p25Hz")

        def _fail():
            raise RuntimeError("no link")

        _calls, failed = _drive(edf_run=run, spool_type="RespiratoryFlow6p25Hz", cycle=_fail)
    assert seen == [] and "CPAP archive EDF" not in caplog.text
    assert not [s for s in states + off + failed if "archive_edf" in s]


def test_an_ENABLED_harvest_with_no_hour_holds_the_default_13_and_14(tmp_path, monkeypatch):
    rec = _record_supervised_wiring(monkeypatch)

    def _create_task(coro):
        coro.close()
        return "TASK"

    cfg = {"cpap": {"spool_pull": {"enabled": True}, "enabled": True}}
    capture._maybe_start_cpap_spool_pull(
        cfg, "cfg.yaml", str(tmp_path), _Ctl(), [], load_creds=lambda _p: CREDS, create_task=_create_task
    )
    assert rec["loop_kwargs"]["harvest_hours"] == frozenset({13, 14})


def test_a_DISABLED_harvest_holds_no_hours_and_OFF_says_so(tmp_path, caplog, monkeypatch):
    rec = _record_supervised_wiring(monkeypatch)

    def _create_task(coro):
        coro.close()
        return "TASK"

    cfg = {"cpap": {"spool_pull": {"enabled": True, "after_therapy_s": None}, "at_hour": 13}}
    with caplog.at_level("INFO"):
        capture._maybe_start_cpap_spool_pull(
            cfg, "cfg.yaml", str(tmp_path), _Ctl(), [], load_creds=lambda _p: CREDS, create_task=_create_task
        )
    kw = rec["loop_kwargs"]
    assert kw["harvest_hours"] == frozenset()
    assert kw["after_therapy_s"] is None
    assert "post-therapy pull OFF" in caplog.text


def test_a_loop_started_during_shutdown_does_nothing_at_all():
    """The `while not _STOP.is_set()` guard evaluated FALSE — the branch every other test skips.

    Each test above exits through the `break` after `sleep`, so the loop condition itself never sees
    a set flag. It can: the daemon builds its tasks and then shuts down, and a scheduled job that
    starts a pull while the process is tearing down would open a BLE link nothing will close."""
    calls = []

    async def _cycle(**kw):  # pragma: no cover — reaching it is the failure this asserts against
        calls.append(kw)

    async def _sleep(_s):  # pragma: no cover — the guard must refuse before the first sleep
        raise AssertionError("the loop slept instead of refusing to start")

    capture._STOP.set()
    try:
        asyncio.run(
            capture._cpap_spool_loop(
                at_hour=10,
                window_h=2,
                root="/tmp/r",
                creds=CREDS,
                connect_factory=None,
                epoch_start="x",
                is_capturing=lambda: False,
                sleep=_sleep,
                now=lambda: _dt.datetime(2026, 8, 26, 10, 30),
                cycle=_cycle,
                st=lambda **kw: None,
            )
        )
    finally:
        capture._STOP.clear()
    assert calls == []


# ── the PRODUCTION wiring hands the loop a real status writer ────────────────────────────────────────
# 🔴 THE TESTS ABOVE CANNOT CATCH THIS, AND THAT IS THE POINT. `_drive` injects
# `st=lambda **kw: states.append(kw)` and asserts on what it collected, so every state assertion in this
# file passed while the production call site omitted `st` entirely — the loop fell back to its own
# `st = st or (lambda **kw: None)` and published NOWHERE on the box. Covered machinery, inert in prod.
# So this test drives `_maybe_start_cpap_spool_pull` (the real caller) and inspects what it PASSED,
# rather than passing its own.
def test_the_production_wiring_hands_the_loop_a_working_STATUS_writer(tmp_path, monkeypatch):
    rec = _record_supervised_wiring(monkeypatch)

    def _create_task(coro):
        coro.close()  # the supervisor's coroutine; the factory already ran
        return object()

    async def _connect():  # pragma: no cover — injected so the bleak edge is never built
        raise AssertionError

    before_cpap = capture.STATUS.get("cpap")
    capture.STATUS.pop("cpap_spool", None)
    try:
        capture._maybe_start_cpap_spool_pull(
            ARMED,
            "cfg.yaml",
            str(tmp_path),
            _Ctl(),
            [],
            load_creds=lambda _p: CREDS,
            connect_factory=_connect,
            create_task=_create_task,
        )

        _assert_supervised(rec)
        st = rec["loop_kwargs"].get("st")
        assert callable(st), (
            "the production caller must pass `st` — without it the loop takes its own no-op default "
            "and every state it publishes is discarded, which is how this shipped"
        )

        st(state="waiting", detail="streaming: H10")
        assert capture.STATUS.get("cpap_spool", {}).get("state") == "waiting", (
            "the writer must reach STATUS, where webmon can project it"
        )
        assert capture.STATUS["cpap_spool"]["detail"] == "streaming: H10"

        # SEPARATE KEY, asserted. Merging into `cpap` would let the harvest actor's next write hide
        # this one, and "two actors both waiting" — OPERATIONAL-MATURITY-AUDIT §4(1)'s falsification
        # condition — is unobservable from a single shared slot.
        assert capture.STATUS.get("cpap") == before_cpap, (
            "the spool actor must not write into the harvest actor's block"
        )
    finally:
        capture.STATUS.pop("cpap_spool", None)
        if before_cpap is not None:
            capture.STATUS["cpap"] = before_cpap


# ── the one-day run marker ───────────────────────────────────────────────────
# Residue 2026-10-18-daemon-restart-in-the-window-repeats-the-spool-pull: `last_run_date` lived in a
# local that started at None, so a restart inside the window repeated a pull that had already
# succeeded. Measured on vigil over the whole retention: 27 repeats on 17 days, every one in a new
# PID, 0 inside one PID. These tests pin the restart, which is the half no in-process test could see.
def test_a_successful_window_pull_records_the_day(tmp_path):
    marker = str(tmp_path / "M.txt")
    calls, _ = _drive(marker_path=marker, ticks=1)
    assert len(calls) == 1
    assert spool_marker.load_day(marker) == (_dt.date(2026, 8, 26), None)


def test_a_RESTART_in_the_same_window_does_not_repeat_a_recorded_pull(caplog, tmp_path):
    """The whole row, reproduced: two loop entries with one window between them. Before the marker
    the second entry pulled again, because a fresh local said no pull had happened."""
    marker = str(tmp_path / "M.txt")
    first, _ = _drive(marker_path=marker, ticks=1)
    with caplog.at_level("INFO"):
        second, _ = _drive(marker_path=marker, ticks=2)
    assert len(first) == 1
    assert second == [], "a second daemon entry re-read the spool on a day that already pulled"
    assert "2026-08-26 already ran on record" in caplog.text


def test_a_marker_from_another_day_does_not_hold_today_s_pull(tmp_path):
    marker = str(tmp_path / "M.txt")
    assert spool_marker.save_day(marker, _dt.date(2026, 8, 25)) is None
    calls, _ = _drive(marker_path=marker, ticks=1)
    assert len(calls) == 1
    assert spool_marker.load_day(marker)[0] == _dt.date(2026, 8, 26)


def test_an_absent_marker_is_NAMED_at_entry_not_silently_assumed(caplog, tmp_path):
    """§∅: absence reads as None, and the journal says which absence. A restart that read no marker
    and a restart that read one look identical in the log otherwise — the shape of this whole row."""
    with caplog.at_level("INFO"):
        _drive(marker_path=str(tmp_path / "nothing.txt"), ticks=1)
    assert "no run on record" in caplog.text and spool_marker.ABSENT in caplog.text


def test_a_FAILED_pull_records_nothing_so_a_restart_retries_the_day(tmp_path):
    """The deliberate asymmetry. The in-memory day is consumed at the ATTEMPT so a deferral retries
    next minute, and the marker records only a pull that RETURNED — so a restart after a failure
    tries again today rather than skipping the day."""
    marker = str(tmp_path / "M.txt")
    _drive(marker_path=marker, cycle=_cycles(RuntimeError("boom")), ticks=1)
    assert spool_marker.load_day(marker) == (None, spool_marker.ABSENT)
    calls, _ = _drive(marker_path=marker, ticks=1)
    assert len(calls) == 1


def test_a_POST_THERAPY_pull_records_no_day_because_it_consumes_none(tmp_path):
    """The post-therapy pull consumes the TRIGGER, not the day — the window pull stays the backstop,
    so writing a day here would silently retire that backstop."""
    marker = str(tmp_path / "M.txt")
    calls, _ = _drive(marker_path=marker, hour=6, end_mono=600.0, after_therapy_s=300.0, ticks=3)
    assert len(calls) == 1
    assert spool_marker.load_day(marker) == (None, spool_marker.ABSENT)


def test_a_marker_that_cannot_be_SAVED_is_journalled_as_a_coming_repeat(caplog, tmp_path):
    """A save that fails quietly brings back the exact repeat the marker exists to stop, so the
    warning names the day, the path and the reason."""
    marker = str(tmp_path / "ro" / "M.txt")
    (tmp_path / "ro").mkdir()
    (tmp_path / "ro").chmod(0o500)
    try:
        with caplog.at_level("INFO"):
            calls, _ = _drive(marker_path=marker, ticks=1)
    finally:
        (tmp_path / "ro").chmod(0o700)
    assert len(calls) == 1, "a marker that will not save must not stop the pull"
    assert "did not reach the marker" in caplog.text
    assert "2026-08-26" in caplog.text and "will repeat the pull" in caplog.text


# ── WU2 · a type LIST in the daemon loop ────────────────────────────────────────────────────────


def _drive_types(*, spool_type, root, cycle=None, ticks=3):
    """`_drive`'s shape, with `spool_type` passed through and the marker left to DEFAULT.

    The marker name is part of what WU2 changes, so this driver must not name it — it reads the file
    the loop chose, under a root of the caller's own."""
    calls, states = [], []
    n = {"i": 0}
    capture._CPAP_THERAPY_END["mono"] = None

    async def _sleep(_s):
        n["i"] += 1
        if n["i"] > ticks:
            capture._STOP.set()

    async def _cycle(**kw):
        calls.append(kw)
        return (cycle or (lambda: {"rounds_committed": 1, "cursor": "C"}))()

    capture.STATUS["devices"] = {}
    try:
        asyncio.run(
            capture._cpap_spool_loop(
                at_hour=10,
                window_h=2,
                root=root,
                creds=CREDS,
                connect_factory=None,
                epoch_start="2026-08-01T00:00:00.000Z",
                is_capturing=lambda: False,
                spool_type=spool_type,
                sleep=_sleep,
                now=lambda: _dt.datetime(2026, 8, 26, 10, 30),
                cycle=_cycle,
                st=lambda **kw: states.append(kw),
                mono=lambda: 1000.0,
                get_therapy=lambda: None,
            )
        )
    finally:
        capture._STOP.clear()
    return calls, states


def test_three_types_still_run_one_pull_per_window(tmp_path):
    """WU2 done-when 3. Three ticks inside one window, and the list rides ONE pull."""
    root = str(tmp_path)
    calls, _ = _drive_types(spool_type=["A", "B", "C"], root=root)
    assert len(calls) == 1, "the day is consumed once, however many types it carries"
    assert calls[0]["spool_type"] == ["A", "B", "C"], "the list reaches the cycle unflattened"
    marker = os.path.join(root, "SPOOL-LAST-RUN-A.txt")
    assert spool_marker.load_day(marker)[0] == _dt.date(2026, 8, 26), "the marker follows the FIRST type"


def test_a_one_type_box_keeps_its_own_marker_name(tmp_path):
    root = str(tmp_path)
    _drive_types(spool_type="Summary", root=root)
    assert os.path.exists(os.path.join(root, "SPOOL-LAST-RUN-Summary.txt"))


def test_a_spool_type_naming_no_type_refuses_with_a_log_line(tmp_path, caplog):
    # An exception at task entry looks exactly like a job that was never armed — the ABSENT-LOG-LINE
    # failure this lane keeps rediscovering. The refusal is logged, and no pull runs.
    with caplog.at_level("INFO"):
        calls, states = _drive_types(spool_type=[], root=str(tmp_path))
    assert calls == [] and "refusing to run" in caplog.text
    assert states and states[0]["state"] == "error" and "spool_type" in states[0]["detail"]
    assert os.listdir(tmp_path) == [], "a refusal writes no marker"


def test_the_per_type_cursors_and_the_failed_types_reach_the_journal(tmp_path, caplog):
    aggregate = {
        "rounds_committed": 2,
        "cursor": "c-C",
        "stopped": "no-more-data",
        "spool_types": ["A", "B", "C"],
        "cursors": {"A": "c-A", "B": None, "C": "c-C"},
        "failed_types": ["B"],
        "passes": [
            {"spool_type": "A", "summary": {"cursor": "c-A"}},
            {"spool_type": "B", "error": "RuntimeError: link went away"},
            {"spool_type": "C", "summary": {"cursor": "c-C"}},
        ],
    }
    root = str(tmp_path)
    with caplog.at_level("INFO"):
        calls, _ = _drive_types(spool_type=["A", "B", "C"], root=root, cycle=lambda: aggregate)
    assert len(calls) == 1
    assert "per-type cursors A=c-A, B=None, C=c-C" in caplog.text
    assert "1 of 3 type(s) failed" in caplog.text and "link went away" in caplog.text
    assert spool_marker.load_day(os.path.join(root, "SPOOL-LAST-RUN-A.txt"))[0] == _dt.date(2026, 8, 26), (
        "one type failing still consumes the day — the others committed"
    )


def test_the_per_type_stopped_words_reach_the_journal(tmp_path, caplog):
    """The merged word names WHAT stopped the pull, never WHICH type. An operator who reads
    `byte-budget` over four selectors otherwise goes to the ledger to find the type that owes the
    rest of its span (Shrike ABS-gate 998)."""
    aggregate = {
        "rounds_committed": 3,
        "cursor": "c-B",
        "stopped": "byte-budget",
        "spool_types": ["Summary", "Leak0p5Hz"],
        "stopped_types": {"Summary": "byte-budget", "Leak0p5Hz": "no-more-data"},
        "failed_types": [],
        "passes": [],
    }
    with caplog.at_level("INFO"):
        calls, _ = _drive_types(spool_type=["Summary", "Leak0p5Hz"], root=str(tmp_path), cycle=lambda: aggregate)
    assert len(calls) == 1
    assert "stopped=byte-budget" in caplog.text, "the weakest claim stays on the line an operator reads"
    assert "per-type stopped Summary=byte-budget, Leak0p5Hz=no-more-data" in caplog.text


def test_a_one_type_pull_prints_no_per_type_stopped_line(tmp_path, caplog):
    """The absence of the many-type fields is how a reader tells the two pull shapes apart."""
    aggregate = {"rounds_committed": 1, "cursor": "c-A", "stopped": "no-more-data"}
    with caplog.at_level("INFO"):
        _drive_types(spool_type="Summary", root=str(tmp_path), cycle=lambda: aggregate)
    assert "per-type stopped" not in caplog.text


def test_the_wu8_measurement_reaches_the_journal(tmp_path, caplog):
    # Brief 8.2 asks for bytes per night per selector, rounds and wall seconds. The aggregate line
    # gives the night, and the per-type line sizes a waveform against the Summary stream. Without
    # both, the next night's defaults rest on a guess.
    aggregate = {
        "rounds_committed": 3,
        "bytes": 362144,
        "elapsed_s": 94.5,
        "cursor": "c-B",
        "stopped": "byte-budget",
        "spool_types": ["Summary", "Leak0p5Hz"],
        "cursors": {"Summary": "c-A", "Leak0p5Hz": "c-B"},
        "failed_types": [],
        "passes": [
            {"spool_type": "Summary", "elapsed_s": 4.5, "summary": {"bytes": 2144, "rounds_committed": 1}},
            {"spool_type": "Leak0p5Hz", "elapsed_s": 90.0, "summary": {"bytes": 360000, "rounds_committed": 2}},
        ],
    }
    with caplog.at_level("INFO"):
        calls, _ = _drive_types(spool_type=["Summary", "Leak0p5Hz"], root=str(tmp_path), cycle=lambda: aggregate)
    assert len(calls) == 1
    assert "362144 byte(s) in 94.5 s" in caplog.text
    assert "per-type measurement Summary=2144B/1r/4.5s, Leak0p5Hz=360000B/2r/90.0s" in caplog.text


def test_a_finished_pull_tells_the_harvest_loop_which_round_it_committed(tmp_path, monkeypatch):
    """WU9 step 2 reads this mailbox and nothing else, so an unwritten one holds the card for the
    whole 30-minute bound. The cursor comes from the LEDGER, never from the pass’s own `cursor`
    field, which is the address the pass last asked for."""
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "done_ms", None)
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "row", None)
    _drive_types(spool_type="Summary", root=str(tmp_path), cycle=lambda: {"rounds_committed": 2, "cursor": "C"})
    assert capture._CPAP_SPOOL_DONE["done_ms"] is not None
    # The ledger is empty under a stubbed cycle, so the committed cursor reads null rather than "C".
    assert capture._CPAP_SPOOL_DONE["row"] == {
        "spool_type": "Summary",
        "committed_cursor": None,
        "rounds_committed": 2,
    }


def test_a_pull_that_committed_no_round_names_no_row(tmp_path, monkeypatch):
    # A row here would read as a commit the harvest followed, and a 0 would read as one too (§∅).
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "done_ms", None)
    monkeypatch.setitem(capture._CPAP_SPOOL_DONE, "row", None)
    _drive_types(spool_type="Summary", root=str(tmp_path), cycle=lambda: {"rounds_committed": 0, "cursor": "C"})
    assert capture._CPAP_SPOOL_DONE["done_ms"] is not None
    assert capture._CPAP_SPOOL_DONE["row"] is None


def _armed_line(tmp_path, caplog, cfg):
    def _create_task(coro):
        coro.close()
        return object()

    async def _connect():  # pragma: no cover — injected so the bleak edge is never built
        raise AssertionError

    with caplog.at_level("INFO"):
        capture._maybe_start_cpap_spool_pull(
            cfg,
            "cfg.yaml",
            str(tmp_path),
            _Ctl(),
            [],
            load_creds=lambda _p: CREDS,
            connect_factory=_connect,
            create_task=_create_task,
        )
    return next(r.getMessage() for r in caplog.records if "ARMED" in r.getMessage())


def test_the_armed_line_names_NO_radio_as_the_BlueZ_default_never_a_literal_hci1(tmp_path, caplog):
    """API sweep, 2026-12-14: an unconfigured radio used to read as `hci1`, a name nobody chose."""
    line = _armed_line(tmp_path, caplog, ARMED)
    assert "on the BlueZ default radio, from" in line and "hci1" not in line, line


def test_the_armed_line_names_the_CONFIGURED_radio(tmp_path, caplog):
    cfg = {"cpap": {"spool_pull": {"enabled": True}, "ble_stream": {"adapter": "hci2"}}}
    assert "on hci2, from" in _armed_line(tmp_path, caplog, cfg)


# ── board #9699: the ledger row's identity ───────────────────────────────────────────────────────────
def test_each_pull_hands_the_cycle_the_device_and_a_FRESH_run_id():
    """The loop reads the serial and mints a run id per pull, and the cycle gets both."""
    ids = iter(["run-1", "run-2"])
    calls, _ = _drive(device_of=lambda: "SN-7", new_session=lambda: next(ids))
    assert [(c["device"], c["session"]) for c in calls] == [("SN-7", "run-1")], calls


def test_with_no_identity_seam_the_device_is_NULL_and_the_run_id_is_host_authored():
    """No `device_of`: the device is `None`, never a made-up unit id. No `new_session`: the id is
    `cpap_record.new_session_id`'s shape, `YYYYMMDDTHHMMSSZ-<6hex>`."""
    import re

    calls, _ = _drive()
    assert len(calls) == 1 and calls[0]["device"] is None, calls
    assert re.fullmatch(r"\d{8}T\d{6}Z-[0-9a-f]{6}", calls[0]["session"]), calls[0]["session"]


def test_spool_device_is_the_serial_or_NULL(tmp_path):
    """A configured serial wins. With no serial from any source, the row gets `None`, not "UNKNOWN"."""
    assert capture.spool_device({"cpap": {"ble_stream": {"serial": "SN-7"}}}, str(tmp_path)) == "SN-7"
    assert capture.spool_device({}, str(tmp_path)) is None


def test_the_wiring_reads_the_serial_PER_PULL(tmp_path, monkeypatch):
    """The wiring hands the loop a reader, not a value. A serial that a harvest writes after start
    reaches the next pull."""
    import json

    rec = _record_supervised_wiring(monkeypatch)

    def _create_task(coro):
        coro.close()
        return "TASK"

    cfg = {"cpap": {"spool_pull": {"enabled": True}}}
    capture._maybe_start_cpap_spool_pull(
        cfg, "cfg.yaml", str(tmp_path), _Ctl(), [], load_creds=lambda _p: CREDS, create_task=_create_task
    )
    device_of = rec["loop_kwargs"]["device_of"]
    assert device_of() is None
    d = tmp_path / "captures" / "cpap"
    d.mkdir(parents=True)
    ident = {"FlowGenerator": {"IdentificationProfiles": {"Product": {"SerialNumber": "SN-9"}}}}
    (d / "Identification.json").write_text(json.dumps(ident))
    assert device_of() == "SN-9"


# ── the window pull waits for the Summary record (board #19366, U23-1) ───────────────────────────────
def test_a_window_pull_waits_out_the_delay_after_a_therapy_end():
    """The therapy ended 200 s ago and the window is open. The pull at the next minute read the device
    before it wrote the Summary record, and it then cleared the trigger for the pull that would wait."""
    calls, states = _drive(hour=10, end_mono=800.0, after_therapy_s=300.0, ticks=3)
    assert calls == [], "200 s is inside the 300 s that the device needs"
    assert capture._CPAP_THERAPY_END["mono"] == 800.0, "a deferral keeps the trigger"
    assert states[-1] == {
        "state": "waiting",
        "detail": "the window pull waits for the Summary record after the therapy end",
    }


def test_the_deferred_window_pull_keeps_the_day(tmp_path):
    marker = str(tmp_path / "M.txt")
    _drive(hour=10, end_mono=800.0, after_therapy_s=300.0, ticks=2, marker_path=marker)
    assert not os.path.exists(marker), "no attempt, so no day on record"
    calls, _ = _drive(hour=10, end_mono=700.0, after_therapy_s=300.0, ticks=1, marker_path=marker)
    assert len(calls) == 1, "at 300 s the window pull runs"
    assert capture._CPAP_THERAPY_END["mono"] is None, "and it consumes the trigger"


def test_the_window_pull_waits_the_default_when_the_post_therapy_pull_is_off():
    calls, _ = _drive(hour=10, end_mono=800.0, after_therapy_s=None, ticks=2)
    assert calls == [], "the device needs the time, with or without the post-therapy pull"
    calls, _ = _drive(hour=10, end_mono=700.0, after_therapy_s=None, ticks=1)
    assert len(calls) == 1


def test_a_window_pull_with_no_therapy_end_does_not_wait():
    calls, _ = _drive(hour=10, end_mono=None, after_therapy_s=300.0, ticks=1)
    assert len(calls) == 1


@pytest.mark.parametrize(
    "end_mono, after_s, now_mono, early",
    [
        (None, 300.0, 1000.0, False),
        (800.0, 300.0, 1000.0, True),
        (700.0, 300.0, 1000.0, False),  # the limit: 300 s is sufficient, as for the post-therapy pull
        (700.5, 300.0, 1000.0, True),
        (701.0, None, 1000.0, True),  # the default 300 s
        (700.0, None, 1000.0, False),
        (900.0, 60.0, 1000.0, False),  # the configured wait, not the default
        (950.0, 60.0, 1000.0, True),
    ],
)
def test_window_pull_too_early(end_mono, after_s, now_mono, early):
    assert capture._window_pull_too_early(end_mono, after_s, now_mono) is early


# ── no pairing key: an Unpair empties the dict this loop holds (board #23192, F1) ────────────────────
def test_a_due_pull_with_no_key_opens_no_link_and_keeps_the_day():
    calls, states = _drive(ticks=2, creds={})
    assert calls == []
    assert states == [{"state": "waiting", "detail": "no pairing key: pair the CPAP again"}] * 2


def test_a_pull_with_no_key_keeps_the_post_therapy_trigger_and_runs_after_the_pairing():
    held, minutes = {}, []

    def is_capturing():
        minutes.append(1)
        if len(minutes) == 2:
            held.update(CREDS)
        return False

    calls, states = _drive(
        hour=6, end_mono=600.0, after_therapy_s=300.0, ticks=3, is_capturing=is_capturing, creds=held
    )
    assert len(calls) == 1 and states[0]["state"] == "waiting"


def test_a_pull_WAITS_WHILE_a_live_stream_is_only_starting(tmp_path, monkeypatch):
    """`_running` is false until the connect of a start ends. The pull went for the link in that time, and
    the guard of the link then refused one of the two."""
    import cpap_stream

    rec = _record_supervised_wiring(monkeypatch)
    ctl = cpap_stream.LiveStreamController.__new__(cpap_stream.LiveStreamController)
    ctl._task, ctl._starting, ctl._stopping = None, False, False
    before = capture.STATUS.get("cpap")
    try:
        capture._maybe_start_cpap_spool_pull(
            ARMED, "cfg.yaml", str(tmp_path), ctl, [], load_creds=lambda _p: CREDS,
            connect_factory=lambda: None, create_task=lambda coro: coro.close() or object(),
        )  # fmt: skip
    finally:
        capture.STATUS["cpap"] = before
        capture.STATUS.pop("cpap_spool", None)
    held = rec["loop_kwargs"]["is_capturing"]
    assert held() is False
    ctl._starting = True
    assert (ctl._running(), held()) == (False, True)
    ctl._starting, ctl._stopping = False, True  # a stop holds the link too
    assert (ctl._running(), held()) == (False, True)
