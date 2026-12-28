# tepna-capture — tests/test_cpap_shadow_runner.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Branch coverage for the daemon shadow runner: one poll cycle (read-success/fail combos, clock
# anchor present/absent, disconnect) and the loop (coexistence gate, both sidecar writers, connect
# failure, on_cycle seam). No radio — every seam is injected.

import asyncio

import pytest


import as11_pull
import cpap_shadow_runner as R
from cpap_supervisor import CPAPSessionSupervisor, Observation, SessionState, TherapyState

CREDS = {"masterPairKey": "00ff", "clientId": "c1"}
THERAPY_GR = {"FGState": "Therapy", "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-25T01:00:00Z"}}


def _run(coro):
    return asyncio.run(coro)


def _seams(calls):
    async def connect():
        async def write(_f):
            return None

        async def recv():
            return (0, b"")

        async def disconnect():
            calls.append("disconnect")

        return write, recv, disconnect

    async def establish(_pk, _cid, _w, _r):
        return b"key"

    def cipher_factory(_k):
        return (lambda x: x), (lambda x: x)

    return connect, establish, cipher_factory


def _epochs(start=1000.0, step=30.0):
    t = {"s": start}

    def host_epoch():
        cur = t["s"]
        t["s"] = cur + step
        return cur

    return host_epoch


# --- poll_cycle -------------------------------------------------------------------------


def test_poll_cycle_full_success():
    calls = []
    connect, establish, cipher_factory = _seams(calls)

    async def get_items(*_a):
        return THERAPY_GR

    async def get_date_time(*_a):
        return "2026-08-25T01:21:00Z"

    sup = CPAPSessionSupervisor()
    decision, anchor, row = _run(
        R.poll_cycle(
            connect=connect,
            creds=CREDS,
            supervisor=sup,
            host_epoch=_epochs(),
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=get_items,
            get_date_time=get_date_time,
        )
    )
    assert decision.transition == "start"  # FGState Therapy
    assert anchor is not None and anchor[1] is not None  # device epoch parsed
    assert row[1] == "2026-08-25T01:21:00Z"
    assert calls == ["disconnect"]


def test_poll_cycle_get_items_error_is_unreachable():
    calls = []
    connect, establish, cipher_factory = _seams(calls)

    async def get_items(*_a):
        raise as11_pull.As11Error("no reply")

    async def get_date_time(*_a):
        return "2026-08-25T01:00:00Z"

    sup = CPAPSessionSupervisor()
    decision, anchor, row = _run(
        R.poll_cycle(
            connect=connect,
            creds=CREDS,
            supervisor=sup,
            host_epoch=_epochs(),
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=get_items,
            get_date_time=get_date_time,
        )
    )
    assert decision.trigger == "unreachable_hold"  # get_items failed -> reachable False
    assert anchor is not None  # but the clock read still succeeded
    assert calls == ["disconnect"]


def test_poll_cycle_clock_error_gives_no_anchor():
    calls = []
    connect, establish, cipher_factory = _seams(calls)

    async def get_items(*_a):
        return {"FGState": "Standby"}

    async def get_date_time(*_a):
        raise as11_pull.As11Error("clock unread")

    sup = CPAPSessionSupervisor()
    decision, anchor, row = _run(
        R.poll_cycle(
            connect=connect,
            creds=CREDS,
            supervisor=sup,
            host_epoch=_epochs(),
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=get_items,
            get_date_time=get_date_time,
        )
    )
    assert anchor is None and row[1] is None and row[2] is None
    assert decision.state == SessionState.IDLE


# --- run_shadow_loop --------------------------------------------------------------------


class _Writer:
    def __init__(self):
        self.rows = []

    def write(self, *args):
        self.rows.append(args)


async def _no_sleep(_s):
    return None


def _stopper(n):
    c = {"i": 0}

    def should_stop():
        c["i"] += 1
        return c["i"] > n

    return should_stop


def test_loop_defers_while_capturing():
    sw, cw = _Writer(), _Writer()
    slept = []

    async def sleep(s):
        slept.append(s)

    async def fake_poll(**_kw):
        raise AssertionError("must not poll while capturing")

    _run(
        R.run_shadow_loop(
            connect=None,
            creds=CREDS,
            supervisor=CPAPSessionSupervisor(),
            is_capturing=lambda: True,
            session_writer=sw,
            clock_writer=cw,
            host_epoch=_epochs(),
            sleep=sleep,
            poll_interval_s=5.0,
            should_stop=_stopper(2),
            poll_cycle=fake_poll,
        )
    )
    assert slept == [5.0, 5.0]  # deferred twice, never polled
    assert sw.rows == [] and cw.rows == []


def test_loop_polls_writes_both_sidecars_and_on_cycle():
    sw, cw = _Writer(), _Writer()
    seen = []

    class _Dec:
        pass

    async def fake_poll(**_kw):
        return _Dec(), (1000.0, 2260.0), (1000.0, "2026-08-25T01:00:00Z", 2260.0)

    _run(
        R.run_shadow_loop(
            connect=None,
            creds=CREDS,
            supervisor=CPAPSessionSupervisor(),
            is_capturing=lambda: False,
            session_writer=sw,
            clock_writer=cw,
            host_epoch=_epochs(),
            sleep=_no_sleep,
            poll_interval_s=5.0,
            should_stop=_stopper(1),
            on_cycle=lambda d, a: seen.append(a),
            poll_cycle=fake_poll,
        )
    )
    assert len(sw.rows) == 1  # decision written
    assert len(cw.rows) == 1 and cw.rows[0][4] == 1000.0 - 2260.0  # offset = host - device
    assert seen == [(1000.0, 2260.0)]


def test_loop_clock_offset_none_when_device_unparsed():
    sw, cw = _Writer(), _Writer()

    async def fake_poll(**_kw):
        return object(), None, (1000.0, None, None)  # device epoch unparsed

    _run(
        R.run_shadow_loop(
            connect=None,
            creds=CREDS,
            supervisor=CPAPSessionSupervisor(),
            is_capturing=lambda: False,
            session_writer=sw,
            clock_writer=cw,
            host_epoch=_epochs(),
            sleep=_no_sleep,
            poll_interval_s=5.0,
            should_stop=_stopper(1),
            poll_cycle=fake_poll,
        )
    )
    assert cw.rows[0][4] is None  # offset None (no on_cycle passed -> that branch too)


def test_loop_connect_failure_skips_cycle():
    sw, cw = _Writer(), _Writer()

    async def fake_poll(**_kw):
        raise OSError("connect refused")

    _run(
        R.run_shadow_loop(
            connect=None,
            creds=CREDS,
            supervisor=CPAPSessionSupervisor(),
            is_capturing=lambda: False,
            session_writer=sw,
            clock_writer=cw,
            host_epoch=_epochs(),
            sleep=_no_sleep,
            poll_interval_s=5.0,
            should_stop=_stopper(1),
            poll_cycle=fake_poll,
        )
    )
    # ⚠️ THIS ASSERTION WAS INVERTED 2026-08-30, deliberately: it used to read `sw.rows == []`
    # ("nothing written on a failed connect"), which pinned the defect rather than a contract. A
    # journal that records only successes cannot distinguish CPAP-absent from detector-dead from
    # daemon-down, and on 2026-08-29 that ambiguity made eleven hours unknowable. An unreachable poll
    # is now DATA. The CLOCK writer still gets nothing — there was no device time to read.
    assert len(sw.rows) == 1 and cw.rows == []
    cells = sw.rows[0][0].as_row().split(";")  # _Writer stores the ARG TUPLE, not a rendered row
    assert cells[4] == "unreachable" and cells[7] == "False"
    assert cells[5] == "OSError"  # the error CLASS, so a persistent fault is identifiable
    assert cells[8] == "", "fg_state must be BLANK — it was not observed"


@pytest.mark.parametrize("raised", [OSError("connect refused"), RuntimeError("Device was not found.")])
def test_a_cancel_that_a_poll_swallows_still_stops_the_loop(raised):
    """MEASURED on the capture box, 5 daemon stops from 2026-11-07 19:04: the cancel landed in the AS11
    connect, which raised BleakDeviceNotFoundError instead. The loop slept 30 s, past the 15 s stop."""
    sw, cw = _Writer(), _Writer()
    slept = []

    async def sleep(s):
        slept.append(s)

    async def fake_poll(**_kw):
        asyncio.current_task().cancel()
        try:
            await asyncio.sleep(0)
        except asyncio.CancelledError:
            pass  # the callee swallows the cancel, as the bleak connect does
        raise raised

    with pytest.raises(asyncio.CancelledError):
        _run(
            R.run_shadow_loop(
                connect=None,
                creds=CREDS,
                supervisor=CPAPSessionSupervisor(),
                is_capturing=lambda: False,
                session_writer=sw,
                clock_writer=cw,
                host_epoch=_epochs(),
                sleep=sleep,
                poll_interval_s=30.0,
                should_stop=_stopper(5),
                poll_cycle=fake_poll,
            )
        )
    assert slept == [], "a stopping loop must not sleep the poll interval"
    assert sw.rows == [], "a poll cut short by the stop is not an unreachable machine"


def test_poll_cycle_surfaces_a_bad_connect_contract_as_the_real_error_not_NameError():
    # THE 27-MINUTE WEDGE, 2026-08-25. Everything after the BLE link opens but before the caller holds
    # the `disconnect` callable is uncovered ground: a raise there leaks the link, the peripheral stops
    # advertising because it is CONNECTED, and every later poll dies BleakDeviceNotFoundError — forever.
    # Only a manual `bluetoothctl disconnect` revived the real box. Here the transport hands back a
    # MALFORMED tuple (the injectable stand-in for that class of failure): the cycle must still fail,
    # must NOT raise NameError out of the finally, and must not hang.
    #
    # RENAMED 2026-09-25 (was `…does_not_leak_the_link_on_a_bad_connect_contract`). That name claimed
    # something this scenario cannot show: a `disconnect` that was never handed over cannot be called
    # by `poll_cycle`, so its `finally` runs with `disconnect is None` and closes nothing — closing a
    # malformed transport's own link is the TRANSPORT's job (`_cpap_ble_connect`'s LEAK GUARD), which
    # `poll_cycle`'s own comment says. What THIS function guarantees, and what is asserted below: the
    # unpack error reaches the caller unmasked, and the never-bound callable is not invented. The
    # well-formed-contract leak guard has its own tests above (`calls == ["disconnect"]`).
    calls = []

    async def bad_connect():
        async def disconnect():
            calls.append("disconnect")

        return ("only-one-of-three",)  # unpack will raise inside the try

    sup = CPAPSessionSupervisor()
    try:
        _run(
            R.poll_cycle(
                connect=bad_connect,
                creds=CREDS,
                supervisor=sup,
                host_epoch=_epochs(),
                establish=None,
                cipher_factory=None,
                get_items=None,
                get_date_time=None,
            )
        )
        raise AssertionError("expected the malformed contract to raise")
    except NameError:  # the pre-fix failure: `disconnect` unbound in the finally, real error buried
        raise AssertionError("finally raised NameError — the real error was masked") from None
    except ValueError:
        pass  # correct: the unpack error propagates, and the finally did not explode on top of it
    # The callable inside the malformed tuple was never bound, so nothing could have called it — an
    # entry here would mean `poll_cycle` reached into a contract it had just refused to unpack.
    assert calls == []


def test_loop_unexpected_error_survives_and_logs(caplog):
    # A bleak connect raises BleakError/BleakDBusError subclasses that are NOT OSError; one such error
    # (org.bluez.Error.InProgress under adapter contention) silently killed the shadow task on
    # 2026-08-25. The loop must SURVIVE it, write nothing, log a warning, and keep polling.
    sw, cw = _Writer(), _Writer()

    class _FakeBleakError(Exception):  # stands in for bleak's BleakDBusError (not an OSError)
        pass

    calls = {"n": 0}

    async def fake_poll(**_kw):
        calls["n"] += 1
        raise _FakeBleakError("org.bluez.Error.InProgress")

    with caplog.at_level("WARNING"):
        _run(
            R.run_shadow_loop(
                connect=None,
                creds=CREDS,
                supervisor=CPAPSessionSupervisor(),
                is_capturing=lambda: False,
                session_writer=sw,
                clock_writer=cw,
                host_epoch=_epochs(),
                sleep=_no_sleep,
                poll_interval_s=5.0,
                should_stop=_stopper(2),
                poll_cycle=fake_poll,
            )
        )
    assert calls["n"] == 2  # survived the first failure and polled again — did not die
    # Same inversion as above, and for the same reason: the 2026-08-25 incident this branch exists
    # for ("enabled, armed, zero rows") produced the SAME emptiness as an absent device. Recording
    # the failure is what tells the two apart afterwards.
    assert len(sw.rows) == 2 and cw.rows == []  # one per failed poll
    rows = [r[0].as_row().split(";") for r in sw.rows]
    assert all(c[7] == "False" for c in rows)
    assert all(c[5] == "_FakeBleakError" for c in rows)
    assert any(
        "AS11 shadow poll failed" in r.message and "InProgress" in r.message for r in caplog.records
    )  # the fault is VISIBLE, not silent


def test_utc_iso():
    s = R._utc_iso(1787621756.0)
    assert s.startswith("2026-") and s.endswith("+00:00")


def test_session_sidecar_survives_a_restart_and_writes_one_header(tmp_path):
    # Sibling of the ClockSidecar restart test — mode "w" truncated the night's decisions on every
    # daemon restart (11 on 2026-08-25). Reopen must preserve, and must not re-emit the header.
    p = tmp_path / "SESSIONDETECT.csv"
    sup = CPAPSessionSupervisor()
    first = R.SessionSidecar(str(p))
    first.write(
        sup.observe(Observation(host_ms=1000, reachable=True, fg_state=TherapyState.THERAPY, last_therapy_use=5))
    )
    first.close()

    second = R.SessionSidecar(str(p))  # ← the restart
    second.write(
        sup.observe(Observation(host_ms=61000, reachable=True, fg_state=TherapyState.THERAPY, last_therapy_use=5))
    )
    second.close()

    lines = p.read_text().splitlines()
    hdr = ";".join(__import__("cpap_supervisor").Decision.ROW_FIELDS)
    assert lines.count(hdr) == 1  # one header across both runs
    assert len(lines) == 3  # header + both decisions — nothing truncated
    assert second.rows == 1  # per-instance counter, not a file total


def test_session_sidecar_row_reaches_disk_without_close(tmp_path):
    p = tmp_path / "SESSIONDETECT.csv"
    sup = CPAPSessionSupervisor()
    sc = R.SessionSidecar(str(p))
    sc.write(sup.observe(Observation(host_ms=1000, reachable=True, fg_state=TherapyState.THERAPY, last_therapy_use=5)))
    assert "start" in p.read_text()  # durable before close — line-buffered, not 64 KB
    sc.close()


def test_session_sidecar_writes_header_rows_and_closes(tmp_path):
    p = tmp_path / "SESSIONDETECT.csv"
    sc = R.SessionSidecar(str(p))
    sup = CPAPSessionSupervisor()
    sc.write(sup.observe(Observation(host_ms=1000, reachable=True, fg_state=TherapyState.THERAPY, last_therapy_use=5)))
    sc.close()
    sc.close()  # idempotent — second close swallows the closed-handle error
    lines = p.read_text().splitlines()
    assert lines[0].startswith("host_ms;prior_state;state;transition")
    assert "start" in lines[1]
    assert sc.rows == 1


# ── the unreachable row (2026-08-30) ────────────────────────────────────────────────────────────


def test_the_unreachable_row_matches_the_journal_schema_exactly():
    """It rides the same file as a real Decision, so a column-count mismatch would corrupt every
    downstream reader — and those read by INDEX."""
    from cpap_supervisor import Decision

    row = R.UnreachableRow(1787000000000, "BleakDeviceNotFoundError").as_row()
    assert len(row.split(";")) == len(Decision.ROW_FIELDS)


def test_the_observation_columns_are_BLANK_never_zero():
    """🔴 fg_state, last_therapy_use, mask_pressure and baseline_use were NOT observed. A zero there
    would be a measurement nobody made — the same fabrication `reachable=False` exists to prevent."""
    from cpap_supervisor import Decision

    cells = dict(zip(Decision.ROW_FIELDS, R.UnreachableRow(1, "X").as_row().split(";")))
    for f in ("fg_state", "last_therapy_use", "mask_pressure", "baseline_use"):
        assert cells[f] == "", f"{f} carried a value nothing observed"
    assert cells["reachable"] == "False" and cells["action"] == "unreachable"
    assert cells["host_ms"] == "1", "the row must still say WHEN we failed to look"


def test_recording_a_failure_can_never_become_a_second_failure():
    """The writer is a report about a failure. If it raises, it would take down the observer that is
    still trying — turning a diagnostic into an outage."""

    class _Boom:
        @staticmethod
        def write(_row):
            raise OSError("disk full")

    R._write_unreachable(_Boom(), lambda: 1787000000.0, ValueError("x"))  # must not raise


# ── the seam that tells the caller a poll RAN AND FAILED ──────────────────────────────────────────
def test_A_FAILED_POLL_NOTIFIES_THE_CALLER_WITH_THE_EXCEPTION():
    """The loop has three outcomes and only two were observable from outside.

    A DEFERRED cycle (a wearable is streaming, so we never looked) writes nothing and calls nothing.
    A SUCCESSFUL poll calls `on_cycle`. A poll that ran and FAILED wrote a journal row and then
    `continue`d before `on_cycle` — so STATUS saw successes only and could not tell "the machine did
    not answer" from "we did not ask". Those need opposite responses."""
    seen = []
    R._notify_unreachable(seen.append, OSError("boom"))
    assert len(seen) == 1 and isinstance(seen[0], OSError)


def test_NO_HOOK_IS_NOT_AN_ERROR():
    R._notify_unreachable(None, OSError("boom"))  # must simply return


def test_A_HOOK_THAT_RAISES_DOES_NOT_BECOME_A_SECOND_FAILURE():
    # A REPORT about a failure must never take the loop down with it — the same rule
    # `_write_unreachable` follows.
    def _boom(_exc):
        raise RuntimeError("hook exploded")

    R._notify_unreachable(_boom, OSError("boom"))  # must not raise


def test_the_loop_hands_each_seam_exactly_what_it_was_given(caplog):
    """Pin every argument the loop forwards, over one failure of each kind and then one success.

    The mutation gate scores the whole of `run_shadow_loop` when a PR changes it, and 24 mutants that
    replace a forwarded argument with None, or drop it, survived the tests above: they asserted that
    a seam was CALLED, not WHAT it was handed. Each assertion below names the seam it pins."""
    sw, cw = _Writer(), _Writer()
    connect, supervisor = object(), CPAPSessionSupervisor()
    host_epoch = _epochs(start=1000.0, step=0.0)
    decision, anchor = object(), (1000.0, 990.0)
    os_err, other_err = OSError("connect refused"), RuntimeError("Device was not found.")
    script = [os_err, other_err, (decision, anchor, (1000.0, "2026-11-08T23:59:50Z", 990.0))]
    polls, slept, cycles, unreachable = [], [], [], []

    async def fake_poll(**kw):
        polls.append(kw)
        step = script[len(polls) - 1]
        if isinstance(step, BaseException):
            raise step
        return step

    async def sleep(s):
        slept.append(s)

    with caplog.at_level("WARNING", logger=R.log.name):
        _run(
            R.run_shadow_loop(
                connect=connect,
                creds=CREDS,
                supervisor=supervisor,
                is_capturing=lambda: False,
                session_writer=sw,
                clock_writer=cw,
                host_epoch=host_epoch,
                sleep=sleep,
                poll_interval_s=30.0,
                should_stop=_stopper(3),
                on_cycle=lambda d, a: cycles.append((d, a)),
                on_unreachable=unreachable.append,
                poll_cycle=fake_poll,
            )
        )
    # poll_cycle: all four seams, by identity, on every poll. A failed poll continues to the next one.
    assert polls == [{"connect": connect, "creds": CREDS, "supervisor": supervisor, "host_epoch": host_epoch}] * 3
    # on_unreachable: the exception object itself, once per failed poll, in order.
    assert unreachable == [os_err, other_err]
    # sleep: the configured interval after each of the three polls.
    assert slept == [30.0, 30.0, 30.0]
    # log: the generic branch names the exception class and its text.
    assert [r.getMessage() for r in caplog.records] == [
        "AS11 shadow poll failed (RuntimeError: Device was not found.) — skipping cycle"
    ]
    # session_writer: two unreachable rows, then the decision itself.
    assert [type(r[0]).__name__ for r in sw.rows[:2]] == ["UnreachableRow", "UnreachableRow"]
    assert sw.rows[2] == (decision,)
    # clock_writer: every column of the clock row, and the offset host minus device.
    assert cw.rows == [(R._utc_iso(1000.0), 1000.0, "2026-11-08T23:59:50Z", 990.0, 10.0)]
    # on_cycle: the decision and the anchor of the successful poll.
    assert cycles == [(decision, anchor)]


# ── `Leak` object-validity rides its OWN Get (AS11 brief, the one open item) ────────────────────


def _leak_seam(main, leak):
    """A `get_items` fake that answers the primary read and the `Leak` read differently.

    It dispatches on the REQUESTED NAMES, which is the point: a fake that ignored them could not tell
    the two calls apart and would pass whatever the runner asked for. `leak` is a dict to return or an
    exception to raise. The names of every call are recorded in order."""
    seen = []

    async def get_items(_w, _r, _s, _u, names):
        seen.append(list(names))
        if list(names) == R.LEAK_ITEMS:
            if isinstance(leak, Exception):
                raise leak
            return leak
        return main

    return get_items, seen


def _poll_with(get_items):
    calls = []
    connect, establish, cipher_factory = _seams(calls)

    async def get_date_time(*_a):
        return "2026-08-25T01:21:00Z"

    decision, _anchor, _row = _run(
        R.poll_cycle(
            connect=connect,
            creds=CREDS,
            supervisor=CPAPSessionSupervisor(),
            host_epoch=_epochs(),
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=get_items,
            get_date_time=get_date_time,
        )
    )
    return decision, calls


def _cells(decision):
    from cpap_supervisor import Decision

    return dict(zip(Decision.ROW_FIELDS, decision.as_row().split(";")))


def test_the_poll_journals_the_state_word_AS_SERVED():
    get_items, _seen = _leak_seam({"FGState": "MaskFit"}, {"Leak": 0.0})
    decision, _calls = _poll_with(get_items)
    assert _cells(decision)["fg_state"] == "" and _cells(decision)["fg_raw"] == "MaskFit"


def test_the_poll_asks_for_Leak_on_a_SECOND_Get_and_records_the_number():
    """The brief's open item needs `Leak` in the poll before its flip timing can be asked. The item is
    named here: two Gets per poll, `FGState`/`MaskPressure`/`MachineMetrics` then `Leak`."""
    get_items, seen = _leak_seam(THERAPY_GR, {"Leak": 0.0})
    decision, calls = _poll_with(get_items)
    assert seen == [["FGState", "MaskPressure", "MachineMetrics"], ["Leak"]]
    assert decision.evidence["leak"] == 0.0
    assert decision.evidence["leak_state"] == "valid"
    assert _cells(decision)["leak"] == "0.0" and _cells(decision)["leak_state"] == "valid"
    assert calls == ["disconnect"]


def test_Leak_IS_NOT_IN_THE_PRIMARY_POLL_SET_and_that_is_the_point():
    """🔴 THE REGRESSION THIS GUARDS. The device refuses `Leak` while it idles. If a refused item
    fails the whole `Get` — which no measurement in this repo settles — then an idle poll would raise,
    `get_result` would read None, and every Standby observation would become UNREACHABLE: the detector
    would stop witnessing the state it exists to witness. The second Get is correct under either
    encoding, so it needs no answer to that question."""
    assert "Leak" not in R.POLL_ITEMS
    assert R.LEAK_ITEMS == ["Leak"]


def test_a_REFUSED_Leak_is_recorded_as_refused_and_never_as_a_zero():
    """`-11201 InvalidObject` is the signal the brief calls object-validity. The number stays BLANK —
    a refusal is a reading about the object, not a leak of 0."""
    err = as11_pull.As11Error("RPC 17 failed: {'code': -11201, 'message': 'InvalidObject'}")
    get_items, seen = _leak_seam(THERAPY_GR, err)
    decision, _calls = _poll_with(get_items)
    assert seen == [["FGState", "MaskPressure", "MachineMetrics"], ["Leak"]]
    assert decision.evidence["leak"] is None
    assert decision.evidence["leak_state"] == "refused"
    assert _cells(decision)["leak"] == "" and _cells(decision)["leak_state"] == "refused"
    assert decision.trigger != "unreachable_hold", "a refused Leak must not cost the observation"


def test_a_Leak_read_that_fails_for_ANY_OTHER_REASON_measures_no_validity():
    """∅ — a timeout or a torn frame says nothing about the object, so the state cell stays BLANK
    rather than claiming the device refused."""
    get_items, _seen = _leak_seam(THERAPY_GR, as11_pull.As11Error("no reply"))
    decision, _calls = _poll_with(get_items)
    assert decision.evidence["leak"] is None and decision.evidence["leak_state"] is None
    assert _cells(decision)["leak"] == "" and _cells(decision)["leak_state"] == ""
    assert decision.trigger != "unreachable_hold"


def test_a_Leak_read_that_carries_no_number_is_UNSERVED():
    """The other encoding a refusal could arrive in: a result with no usable `Leak` value."""
    get_items, _seen = _leak_seam(THERAPY_GR, {})
    decision, _calls = _poll_with(get_items)
    assert decision.evidence["leak"] is None
    assert decision.evidence["leak_state"] == "unserved"


def test_a_FAILED_PRIMARY_READ_NEVER_ASKS_FOR_Leak():
    """Two reasons, both load-bearing: an unreachable poll has no validity to report, and the second
    Get reuses the first one's rpc id, so asking while a reply to it may still be in flight could read
    the wrong response."""
    err = as11_pull.As11Error("no reply")

    async def get_items(_w, _r, _s, _u, names):
        seen.append(list(names))
        raise err

    seen = []
    decision, _calls = _poll_with(get_items)
    assert seen == [["FGState", "MaskPressure", "MachineMetrics"]], "it asked for Leak anyway"
    assert decision.trigger == "unreachable_hold"
    assert _cells(decision)["leak"] == "" and _cells(decision)["leak_state"] == ""


def test_the_tail_columns_leave_every_POSITIONAL_READER_untouched():
    """Every reader of this journal takes `[0]`, `[5]`, `[7]`, `[8]` behind a `len(parts) < 9` guard,
    so the four later columns must sit at the END and nowhere else."""
    import cpap_live
    import cpap_stream_watch
    from cpap_supervisor import Decision

    assert Decision.ROW_FIELDS[-4:] == ("leak", "leak_state", "fg_raw", "baseline_late")
    assert Decision.ROW_FIELDS[:9][0::8] == ("host_ms", "fg_state")
    get_items, _seen = _leak_seam(THERAPY_GR, {"Leak": 12.5})
    decision, _calls = _poll_with(get_items)
    row = decision.as_row()
    assert len(row.split(";")) == len(Decision.ROW_FIELDS)
    text = ";".join(Decision.ROW_FIELDS) + "\n" + row + "\n" + row.replace("1000000", "1060000", 1) + "\n"
    rows = cpap_live.journal_rows(text)
    assert [fg for _ms, fg in rows] == ["Therapy", "Therapy"]
    assert cpap_stream_watch.therapy_minutes(text) == 1.0


# ── the poll's SEAM CONTRACT: every call gets what the link handed over ─────────────────────────


def test_poll_cycle_hands_each_SEAM_exactly_WHAT_THE_LINK_GAVE_IT():
    """🔴 THE FAKES IN THIS FILE IGNORED THEIR ARGUMENTS, so every seam call was unobserved. A poll
    that passed `None` for the writer, the frame reader, the cipher or the pair key read as green —
    and on the box it would be a connect that establishes nothing, or a `Get` sent unencrypted.
    (`mutate-diff`: 22 survivors in `poll_cycle`, all of them an argument replaced or dropped.)

    The key is the HEX DECODED, the client id is the one in the creds, and the cipher is built from
    the session key `establish` returned — not from a constant and not from None."""
    seen = {"items": []}

    async def write(_f):
        return None

    async def recv():
        return (0, b"")

    async def disconnect():
        seen["disconnected"] = True

    async def connect():
        return write, recv, disconnect

    async def establish(pair_key, client_id, w, r):
        assert pair_key == b"\x00\xff", "the pair key reaches the handshake HEX DECODED"
        assert client_id == "c1"
        assert w is write and r is recv, "the handshake runs over the link we just opened"
        return b"session-key"

    def cipher_factory(key):
        assert key == b"session-key", "the cipher is built from the key the handshake returned"
        return (lambda x: ("sealed", x)), (lambda x: ("unsealed", x))

    async def get_items(w, r, seal, unseal, names):
        assert w is write and r is recv
        assert seal is not None and unseal is not None, "a Get sent with no cipher is a plaintext Get"
        assert seal(b"p") == ("sealed", b"p") and unseal(b"p") == ("unsealed", b"p")
        seen["items"].append(list(names))
        return THERAPY_GR if list(names) == R.POLL_ITEMS else {"Leak": 1.5}

    async def get_date_time(w, r, seal, unseal):
        assert w is write and r is recv
        assert seal(b"p") == ("sealed", b"p") and unseal(b"p") == ("unsealed", b"p")
        return "2026-08-25T01:21:00Z"

    decision, anchor, row = _run(
        R.poll_cycle(
            connect=connect,
            creds=CREDS,
            supervisor=CPAPSessionSupervisor(),
            host_epoch=_epochs(),
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=get_items,
            get_date_time=get_date_time,
        )
    )
    assert seen["items"] == [R.POLL_ITEMS, R.LEAK_ITEMS]
    assert seen.get("disconnected") is True
    assert decision.evidence["leak"] == 1.5 and row[1] == "2026-08-25T01:21:00Z"
    assert anchor is not None


def test_the_observation_carries_the_USE_MARKER_AND_THE_PRESSURE_IT_READ():
    """Both fields drive the machine — the marker is the device's own therapy verdict and the pressure
    is the mask corroborator — and a poll that dropped either would classify on less than it read."""
    get_items, _seen = _leak_seam({**THERAPY_GR, "MaskPressure": 7.4}, {"Leak": 0.0})
    decision, _calls = _poll_with(get_items)
    assert decision.evidence["mask_pressure"] == 7.4
    assert decision.evidence["last_therapy_use"] == 1787619600, "2026-08-25T01:00:00Z, as the marker"
    cells = _cells(decision)
    assert cells["mask_pressure"] == "7.4" and cells["last_therapy_use"] == "1787619600"


def test_an_UNREACHABLE_observation_still_says_WHEN_and_says_reachable_FALSE():
    """`reachable` is the column that separates "no therapy" from "no observer", and every reader
    takes it as text: a blank there is not `False`. The stamp is what places the failure in a night."""

    async def get_items(*_a):
        raise as11_pull.As11Error("no reply")

    decision, _calls = _poll_with(get_items)
    cells = _cells(decision)
    assert cells["reachable"] == "False", "blank would read as a column nobody wrote"
    assert cells["host_ms"] == "1000000", "the row must still say when we failed to look"


def test_a_SHORT_connect_TUPLE_raises_the_UNPACK_error_and_not_one_from_the_finally():
    """The companion to the malformed-contract test above, narrowed to ONE shape. A 1-tuple raises
    ValueError at the unpack; `disconnect` is still the sentinel it was bound to BEFORE the try, so
    the `finally` calls nothing. Bound to anything awaitable-looking, the finally would raise its own
    TypeError on top and the caller would never see the real failure."""

    async def bad_connect():
        return ("only-one-of-three",)

    with pytest.raises(ValueError, match="unpack"):
        _run(
            R.poll_cycle(
                connect=bad_connect,
                creds=CREDS,
                supervisor=CPAPSessionSupervisor(),
                host_epoch=_epochs(),
                establish=None,
                cipher_factory=None,
                get_items=None,
                get_date_time=None,
            )
        )


# ── the unreachable row the loop WRITES, its three log lines and the sidecar file (Tern batch 39, M6) ──


def _failing_loop(exc, host_value=1787000000.5):
    """Run the loop through ONE failed poll with the production row writer, and return the row cells."""
    from cpap_supervisor import Decision

    sw = _Writer()
    stops = iter([False, True])

    async def failing_poll(**_kw):
        raise exc

    _run(
        R.run_shadow_loop(
            connect=None,
            creds=CREDS,
            supervisor=CPAPSessionSupervisor(),
            is_capturing=lambda: False,
            session_writer=sw,
            clock_writer=_Writer(),
            host_epoch=lambda: host_value,
            sleep=_no_sleep,
            poll_interval_s=1,
            should_stop=lambda: next(stops),
            poll_cycle=failing_poll,
        )
    )
    assert len(sw.rows) == 1, "a failed poll writes exactly one journal row"
    return dict(zip(Decision.ROW_FIELDS, sw.rows[0][0].as_row().split(";")))


@pytest.mark.parametrize("exc", [OSError("refused"), RuntimeError("InProgress")])
def test_the_unreachable_row_the_loop_writes_says_WHEN_in_whole_milliseconds_and_WHICH_class(exc):
    """F3 first: the row exists to say when the look failed. Both failure branches must hand the
    production writer the real clock, and the writer must scale it to whole milliseconds."""
    cells = _failing_loop(exc)
    assert cells["host_ms"] == "1787000000500"
    assert cells["trigger"] == type(exc).__name__
    assert cells["reachable"] == "False" and cells["action"] == "unreachable"


def test_a_failed_record_of_an_unreachable_poll_logs_at_debug_and_names_what_failed(caplog):
    class _Boom:
        @staticmethod
        def write(_row):
            raise OSError("disk full")

    with caplog.at_level("DEBUG", logger=R.log.name):
        R._write_unreachable(_Boom(), lambda: 1787000000.0, ValueError("x"))
    rec = [r for r in caplog.records if r.getMessage() == "could not record the unreachable poll"]
    assert len(rec) == 1 and rec[0].levelname == "DEBUG" and rec[0].exc_info is not None


def test_a_raising_unreachable_hook_logs_at_debug_and_names_the_hook(caplog):
    def hook(_exc):
        raise RuntimeError("hook broke")

    with caplog.at_level("DEBUG", logger=R.log.name):
        R._notify_unreachable(hook, ValueError("x"))
    rec = [r for r in caplog.records if r.getMessage() == "on_unreachable hook failed"]
    assert len(rec) == 1 and rec[0].levelname == "DEBUG" and rec[0].exc_info is not None


def test_a_sidecar_that_cannot_close_warns_that_its_tail_may_be_unwritten(tmp_path, caplog):
    sc = R.SessionSidecar(str(tmp_path / "s.csv"))
    real = sc._fh

    class _Bad:
        def flush(self):
            raise OSError("disk full")

        def close(self):
            real.close()

    sc._fh = _Bad()
    with caplog.at_level("WARNING", logger=R.log.name):
        sc.close()
    rec = [r for r in caplog.records if "did not close cleanly" in r.getMessage()]
    assert len(rec) == 1 and rec[0].levelname == "WARNING" and rec[0].exc_info is not None
    assert rec[0].getMessage() == "cpap shadow decision log did not close cleanly — its tail may be unwritten"


def test_a_sidecar_over_a_file_that_holds_one_whole_line_writes_no_second_header(tmp_path):
    p = tmp_path / "s.csv"
    p.write_bytes(b"\n")  # one byte, and it ends a line: not fresh
    sc = R.SessionSidecar(str(p))
    sc.close()
    assert p.read_bytes() == b"\n"


def test_a_sidecar_over_an_empty_file_writes_the_header_and_ends_each_line_with_a_bare_newline(tmp_path):
    from cpap_supervisor import Decision

    p = tmp_path / "s.csv"
    p.write_bytes(b"")  # exists and empty: fresh
    sc = R.SessionSidecar(str(p))
    sc.write(R.UnreachableRow(5, "X"))
    assert sc.rows == 1
    sc.close()
    raw = p.read_bytes()
    assert raw.startswith(";".join(Decision.ROW_FIELDS).encode() + b"\n")
    assert b"\r" not in raw and raw.endswith(b"\n") and raw.count(b"\n") == 2


# ── the host time of the clock pair (board #19387, U25-1) ────────────────────────────────────────
class _SeenSupervisor:
    def __init__(self):
        self.seen = []

    def observe(self, obs):
        self.seen.append(obs)
        return "decision"


def _poll_with_clock(get_date_time, host_times):
    calls = []
    connect, establish, cipher_factory = _seams(calls)
    times = iter(host_times)

    async def get_items(*_a):
        return THERAPY_GR

    sup = _SeenSupervisor()
    out = _run(
        R.poll_cycle(
            connect=connect,
            creds=CREDS,
            supervisor=sup,
            host_epoch=lambda: next(times),
            establish=establish,
            cipher_factory=cipher_factory,
            get_items=get_items,
            get_date_time=get_date_time,
        )
    )
    return out, sup


def test_the_clock_pair_takes_the_middle_of_the_two_host_reads_around_the_device_read():
    """The two `Get` calls take 10 s here and the clock read takes 0.5 s. The pair must not hold the
    10 s, and it holds half of the 0.5 s."""

    async def get_date_time(*_a):
        return "2026-08-25T01:21:00.250Z"

    (decision, anchor, row), sup = _poll_with_clock(get_date_time, [1000.0, 1010.0, 1010.5])
    assert decision == "decision"
    device = R.as11_clock.parse_device_epoch_s("2026-08-25T01:21:00.250Z")
    assert anchor == (1010.25, device)
    assert row == (1010.25, "2026-08-25T01:21:00.250Z", device)
    assert sup.seen[0].host_ms == 1_000_000, "the observation keeps the read before the first Get"


def test_a_failed_clock_read_still_stamps_its_row_at_the_middle_of_the_read():
    async def get_date_time(*_a):
        raise as11_pull.As11Error("no reply")

    (_decision, anchor, row), _sup = _poll_with_clock(get_date_time, [1000.0, 1010.0, 1010.5])
    assert anchor is None
    assert row == (1010.25, None, None)


# ── no pairing key: an Unpair empties `creds` in place (board #23192, F1) ───────────────────────────
def _keyless_run(creds, polls, *, stop_after, on_sleep=None, on_no_key=None, poll=None):
    sw, cw = _Writer(), _Writer()
    slept, unreachable = [], []

    async def sleep(s):
        slept.append(s)
        if on_sleep:
            on_sleep(len(slept))

    async def fake_poll(**kw):
        polls.append(dict(kw["creds"]))
        raise OSError("off")

    sup = _SpySupervisor()
    _run(
        R.run_shadow_loop(
            connect=None,
            creds=creds,
            supervisor=sup,
            is_capturing=lambda: False,
            session_writer=sw,
            clock_writer=cw,
            host_epoch=_epochs(),
            sleep=sleep,
            poll_interval_s=5.0,
            should_stop=_stopper(stop_after),
            on_unreachable=unreachable.append,
            poll_cycle=fake_poll,
            **({} if on_no_key is None else {"on_no_key": on_no_key}),
        )
    )
    return sw, slept, unreachable, sup


class _SpySupervisor:
    def __init__(self):
        self.seen = []

    def observe(self, obs):
        self.seen.append(obs.reachable)


def test_loop_with_no_key_opens_no_link_and_starts_again_after_a_pairing(caplog):
    creds, polls, hook = {}, [], []

    def pair_on_the_third(n):
        if n == 3:
            creds.update(CREDS)

    with caplog.at_level("INFO"):
        sw, slept, unreachable, sup = _keyless_run(
            creds, polls, stop_after=4, on_sleep=pair_on_the_third, on_no_key=lambda: hook.append(1)
        )
    assert polls == [CREDS], "three cycles with no key, then one poll with the new key"
    assert slept == [5.0] * 4 and hook == [1, 1, 1]
    assert len(sw.rows) == 1 and len(unreachable) == 1, "only the real poll is a failure on record"
    assert sup.seen == [False] * 4, "a Standby run must not span the time with no key"
    assert caplog.text.count("no pairing key") == 1 and caplog.text.count("a pairing key is present") == 1


def test_loop_with_no_key_needs_no_hook():
    polls = []
    _keyless_run({}, polls, stop_after=2)
    assert polls == []


def test_poll_cycle_reads_the_key_before_the_connect():
    """An Unpair that lands during the connect must not become a KeyError on an open link."""
    creds, got = dict(CREDS), []
    connect, _est, cipher = _seams([])

    async def connect_and_forget():
        conn = await connect()
        creds.clear()
        return conn

    async def establish(pk, cid, _w, _r):
        got.append((pk, cid))
        raise R.as11_pull.As11Error("stop here")

    with pytest.raises(R.as11_pull.As11Error, match="stop here"):
        _run(
            R.poll_cycle(
                connect=connect_and_forget,
                creds=creds,
                supervisor=CPAPSessionSupervisor(),
                host_epoch=_epochs(),
                establish=establish,
                cipher_factory=cipher,
            )
        )
    assert got == [(bytes.fromhex(CREDS["masterPairKey"]), CREDS["clientId"])]


def test_a_full_disk_costs_the_rows_and_never_the_loop(caplog):
    """The two sidecar writes of a good poll stood outside the guard, so `ENOSPC` ended the detector."""

    class _Full(_Writer):
        def write(self, *args):
            super().write(*args)
            raise OSError(28, "No space left on device")

    sw, cw, seen = _Full(), _Full(), []

    async def fake_poll(**_kw):
        return "decision", None, (1000.0, None, None)

    with caplog.at_level("WARNING"):
        _run(
            R.run_shadow_loop(
                connect=None,
                creds=CREDS,
                supervisor=CPAPSessionSupervisor(),
                is_capturing=lambda: False,
                session_writer=sw,
                clock_writer=cw,
                host_epoch=_epochs(),
                sleep=_no_sleep,
                poll_interval_s=5.0,
                should_stop=_stopper(2),
                on_cycle=lambda d, a: seen.append((d, a)),
                poll_cycle=fake_poll,
            )
        )
    assert sw.rows == [("decision",)] * 2 and len(cw.rows) == 2, "the second poll ran, and each writer was asked"
    assert seen == [("decision", None)] * 2
    said = [r.getMessage() for r in caplog.records if "shadow row not written" in r.getMessage()]
    assert len(said) == 4 and "OSError" in said[0] and "No space left" in said[0]
