# tepna-capture — tests/test_cpap_state_unread.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A CPAP poll that observed NO STATE is not a poll that observed "no therapy".

Four places read one as the other (Tern #23128): the published `therapy`, the journal readers, the
supervisor's Standby timer across a gap, and a read the machine refused after it answered."""

import asyncio

import pytest

import bluez_wedge
import capture
import cpap_clock_companion
import cpap_detect
import cpap_live
import cpap_shadow_runner as R
import cpap_stream_watch
from cpap_supervisor import CPAPSessionSupervisor, Decision, Observation, TherapyState

T0 = 1_787_000_000_000
HDR = ";".join(Decision.ROW_FIELDS)


def _journal(states, step_ms=30_000):
    """One REACHED poll per state, 30 s apart. `None` is a poll whose state did not come back."""
    out = [HDR]
    for i, fg in enumerate(states):
        cells = dict.fromkeys(Decision.ROW_FIELDS, "")
        cells.update(host_ms=str(T0 + i * step_ms), reachable="True", fg_state=fg or "")
        out.append(";".join(cells.values()))
    return "\n".join(out)


@pytest.fixture
def cpap(monkeypatch):
    monkeypatch.setitem(capture.STATUS, "cpap", {"enabled": True})
    monkeypatch.setattr(capture, "_CPAP_UNREACHABLE_MEMO", {})
    return capture.STATUS["cpap"]


def _publish(**obs):
    capture._publish_therapy_state(CPAPSessionSupervisor().observe(Observation(host_ms=T0, **obs)), None)


# ── 1 · the state word is absent ──────────────────────────────────────────────────────────────────


def test_a_reached_poll_with_no_state_publishes_None_and_not_False(cpap):
    _publish(reachable=True, fg_state=None)
    assert cpap["therapy"] is None and cpap["fg_state"] is None
    assert cpap["reachable"] is True and cpap["unreachable_streak"] == 0, "the machine DID answer"
    _publish(reachable=True, fg_state=TherapyState.STANDBY)
    assert cpap["therapy"] is False
    _publish(reachable=True, fg_state=TherapyState.THERAPY)
    assert cpap["therapy"] is True


def test_therapy_minutes_counts_a_blank_state_as_not_observed():
    assert cpap_stream_watch.therapy_minutes(_journal(["Therapy"] * 120)) == 59.5
    one = ["Therapy"] * 60 + [None] + ["Therapy"] * 59
    assert cpap_stream_watch.therapy_minutes(_journal(one)) == 59.5, "one blank poll costs no minutes"
    assert cpap_stream_watch.therapy_minutes(_journal(["Therapy", None] * 60)) is None


def test_a_blank_state_is_no_journal_row_and_so_no_end_and_no_start():
    text = _journal(["Standby", "Therapy", "Therapy", None, "Therapy", "Therapy"])
    assert [fg for _ms, fg in cpap_live.journal_rows(text)] == ["Standby"] + ["Therapy"] * 4
    assert cpap_clock_companion.witnessed_onsets_s(text) == [(T0 + 30_000) / 1000.0], "one start, not two"
    running = cpap_live.journal_rows(_journal(["Therapy"] * 4 + [None]))
    assert cpap_live.last_therapy_end(running)[1] is False, "a blank poll does not end a therapy"


def test_the_detail_of_an_unmeasured_night_names_the_third_cause():
    got = cpap_stream_watch.assess(None, 0.0)
    assert got["state"] == cpap_stream_watch.UNKNOWN
    assert "(detector off, its journal absent, or its polls carried no state)" in got["detail"]


# ── 2 · the word that came ────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "result, want",
    [
        ({"FGState": "Therapy"}, "Therapy"),
        ({"FGState": "MaskFit"}, "MaskFit"),
        ({"FGState": "Ma;sk\r\nF\u2028it"}, "MaskFit"),
        ({"FGState": {"error": -11201}}, "{'error': -11201}"),
        ({"FGState": 0}, "0"),
        ({"FGState": "x" * 200}, "x" * 64),
        ({"FGState": " ;\n"}, None),
        ({"FGState": None}, None),
        ({}, None),
        (None, None),
        ("Therapy", None),
    ],
)
def test_raw_state_is_the_word_as_served_in_one_cell(result, want):
    assert cpap_detect.raw_state(result) == want


def test_the_journal_names_a_word_this_box_does_not_know():
    obs = cpap_detect.build_observation({"FGState": "Mask;Fit"}, T0)
    assert obs.fg_state is None and obs.fg_raw == "MaskFit"
    row = CPAPSessionSupervisor().observe(obs).as_row()
    assert len(row.split(";")) == len(Decision.ROW_FIELDS)
    cells = dict(zip(Decision.ROW_FIELDS, row.split(";")))
    assert cells["fg_state"] == "" and cells["fg_raw"] == "MaskFit" and cells["reachable"] == "True"


def test_the_raw_word_is_a_TAIL_column_and_blank_on_a_failed_poll():
    assert Decision.ROW_FIELDS[-2:] == ("fg_raw", "baseline_late")
    row = R.UnreachableRow(T0, "OSError").as_row().split(";")
    assert len(row) == len(Decision.ROW_FIELDS) and row[-2:] == ["", ""]


# ── 3 · a cycle that saw nothing breaks the Standby run ───────────────────────────────────────────


class _Sink:
    def __init__(self):
        self.rows = []

    def write(self, *a):
        self.rows.append(a)


def _loop(script, *, step_s=60.0):
    """Run the production loop over `script`: a state, "stream", or an exception to raise. One cycle each."""
    sup = CPAPSessionSupervisor(stop_debounce_s=300.0)
    clock = {"i": -1}
    decisions, missed, sink = [], [], _Sink()

    def now():
        return 1_787_000_000.0 + clock["i"] * step_s

    def stop():
        clock["i"] += 1
        return clock["i"] >= len(script)

    async def poll(*, supervisor, host_epoch, **_kw):
        step = script[clock["i"]]
        if isinstance(step, BaseException):
            raise step
        obs = Observation(host_ms=int(host_epoch() * 1000), reachable=True, fg_state=step)
        return supervisor.observe(obs), None, (host_epoch(), None, None)

    async def sleep(_s):
        return None

    asyncio.run(
        R.run_shadow_loop(
            connect=None,
            creds={"masterPairKey": "aa"},
            supervisor=sup,
            is_capturing=lambda: script[clock["i"]] == "stream",
            session_writer=sink,
            clock_writer=_Sink(),
            host_epoch=now,
            sleep=sleep,
            poll_interval_s=30.0,
            should_stop=stop,
            on_cycle=lambda d, _a: decisions.append(d),
            on_unreachable=missed.append,
            poll_cycle=poll,
        )
    )
    return decisions, missed, sink.rows


@pytest.mark.parametrize("gap", ["stream", OSError("refused"), RuntimeError("InProgress")])
def test_two_standby_polls_around_a_GAP_are_not_one_standby_run(gap):
    before = [TherapyState.THERAPY, TherapyState.STANDBY]
    decisions, missed, rows = _loop([*before, *[gap] * 120, TherapyState.STANDBY])
    assert [d.trigger for d in decisions] == ["fgstate_therapy", "standby_pending", "standby_pending"]
    failed = 0 if gap == "stream" else 120
    assert len(missed) == failed, "a cycle that asked nothing is no missed poll"
    assert len(rows) == 3 + failed, "and it writes no row"


def test_an_UNBROKEN_standby_run_still_stops_the_session():
    decisions, _missed, _rows = _loop([TherapyState.THERAPY, *[TherapyState.STANDBY] * 6])
    assert decisions[-1].transition == "stop"


# ── 4 · the machine answered and gave no state ────────────────────────────────────────────────────


def _verdict(cpap):
    return bluez_wedge.wedge_verdict(
        cpap["unreachable_streak"], radio_healthy=True, last_seen_age_s=600.0, fault_kind=cpap["fault_kind"]
    )


def test_refused_reads_are_COUNTED_and_never_called_a_wedge(cpap):
    _publish(reachable=True, fg_state=TherapyState.THERAPY)
    seen = cpap["last_seen_ms"]
    for _ in range(60):
        _publish(reachable=False)
    assert cpap["reachable"] is False and cpap["therapy"] is None and cpap["unreachable_streak"] == 60
    assert cpap["fault_kind"] == bluez_wedge.READ_REFUSED_FAULT and cpap["device_answered"] is True
    assert cpap["last_unreachable_class"] == "CpapReadRefused"
    assert cpap["last_unreachable_msg"] == "answered the key exchange, gave no state"
    assert cpap["last_seen_ms"] == seen
    verdict, why = _verdict(cpap)
    assert verdict == bluez_wedge.READ_REFUSED and "no radio remedy" in why and "re-pair" not in why


def test_a_real_SILENCE_with_the_same_counts_is_still_a_wedge(cpap):
    for _ in range(60):
        capture._note_cpap_unreachable(OSError("timed out"))
    assert cpap["unreachable_streak"] == 60 and cpap["device_answered"] is None
    assert _verdict(cpap)[0] == bluez_wedge.WEDGED


def test_a_MIX_takes_the_kind_of_the_last_poll_and_a_good_poll_heals_it(cpap):
    _publish(reachable=False)
    capture._note_cpap_unreachable(OSError("timed out"))
    assert cpap["unreachable_streak"] == 2 and cpap["fault_kind"] is None
    _publish(reachable=False)
    assert cpap["unreachable_streak"] == 3 and cpap["fault_kind"] == "read-refused"
    _publish(reachable=True, fg_state=TherapyState.STANDBY)
    assert cpap["unreachable_streak"] == 0 and cpap["fault_kind"] is None and cpap["device_answered"] is None


def test_a_decision_with_no_evidence_counts_no_miss(cpap):
    """`reachable` absent is not `reachable` False: nothing said that a read failed."""
    capture._publish_therapy_state(object(), None)
    assert cpap["therapy"] is None and "unreachable_streak" not in cpap
