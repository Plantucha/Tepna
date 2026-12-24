# tepna-capture — tests/test_cpap_detect.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Branch coverage for the shadow adapter: parsing, extraction, and the injected-seam poll cycle.
# No BLE, no real clock — the device read and the monotonic clock are fakes.

import asyncio

import cpap_detect as D
from cpap_supervisor import CPAPSessionSupervisor, SessionState, TherapyState


def _run(coro):
    return asyncio.run(coro)


# --- parse_use_marker -------------------------------------------------------------------


def test_marker_parses_iso():
    a = D.parse_use_marker("2026-08-24T21:48:55.000Z")
    b = D.parse_use_marker("2026-08-24T23:34:36Z")
    assert a is not None and b is not None
    assert b > a  # monotonic ordering preserved


def test_marker_accepts_space_separator():
    assert D.parse_use_marker("2026-08-24 23:34:36") is not None


def test_marker_none_for_non_string():
    assert D.parse_use_marker(None) is None
    assert D.parse_use_marker("0000-01-01T00:00:00") is None  # the calendar starts at the year 1
    assert D.parse_use_marker("0001-01-01T00:00:00") is not None
    assert D.parse_use_marker(12345) is None


def test_marker_none_for_unmatched():
    assert D.parse_use_marker("not-a-date") is None


def test_marker_rejects_out_of_range_month_day():
    assert D.parse_use_marker("2026-13-01T00:00:00Z") is None
    assert D.parse_use_marker("2026-08-40T00:00:00Z") is None


def test_marker_rejects_out_of_range_time():
    assert D.parse_use_marker("2026-08-24T25:00:00Z") is None
    assert D.parse_use_marker("2026-08-24T12:99:00Z") is None
    assert D.parse_use_marker("2026-08-24T12:00:99Z") is None


# The four tests below read the BOUNDS of the two range guards (cpap_detect.py:54 and :56). The
# tests above refuse 13, 40, 25 and 99, which every loosened bound still refuses, so each guard
# needs the accepted value AT the bound and the refused value one step OUTSIDE it (Tern rows CD-1a
# and CD-1b, board #11098). The expected markers are literals: a `calendar.timegm` call here would
# recompute the implementation and pass whatever it did.


def test_marker_ACCEPTS_the_FIRST_and_the_LAST_calendar_month_and_day():
    assert D.parse_use_marker("2026-01-01T00:00:00Z") == 1767225600
    assert D.parse_use_marker("2026-12-31T00:00:00Z") == 1798675200


def test_marker_REFUSES_the_month_and_day_ONE_STEP_OUTSIDE_each_bound():
    assert D.parse_use_marker("2026-00-01T00:00:00Z") is None
    assert D.parse_use_marker("2026-08-00T00:00:00Z") is None
    assert D.parse_use_marker("2026-08-32T00:00:00Z") is None


def test_marker_ACCEPTS_midnight_and_the_LAST_SECOND_of_the_day():
    assert D.parse_use_marker("2026-08-24T00:00:00Z") == 1787529600
    assert D.parse_use_marker("2026-08-24T23:59:59Z") == 1787615999


def test_marker_REFUSES_the_time_ONE_STEP_OUTSIDE_each_bound():
    assert D.parse_use_marker("2026-08-24T24:00:00Z") is None
    assert D.parse_use_marker("2026-08-24T12:60:00Z") is None
    assert D.parse_use_marker("2026-08-24T12:00:60Z") is None


# --- extract_fields ---------------------------------------------------------------------


def test_extract_full():
    fg, use, mask = D.extract_fields(
        {
            "FGState": "Therapy",
            "MaskPressure": 7.4,
            "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-24T21:48:55Z"},
        }
    )
    assert fg == TherapyState.THERAPY
    assert use is not None
    assert mask == 7.4


def test_extract_tolerates_missing_and_wrong_types():
    fg, use, mask = D.extract_fields({"FGState": "Bogus", "MaskPressure": "x", "MachineMetrics": 5})
    assert fg is None  # unknown state
    assert use is None  # MachineMetrics not a dict
    assert mask is None  # non-numeric pressure


def test_extract_empty_result():
    assert D.extract_fields({}) == (None, None, None)


def test_extract_bool_pressure_is_none():
    _, _, mask = D.extract_fields({"MaskPressure": True})
    assert mask is None


def test_extract_int_pressure_coerced():
    _, _, mask = D.extract_fields({"MaskPressure": 6})
    assert mask == 6.0


def test_extract_non_finite_pressure_is_none():
    for raw in (float("nan"), float("inf"), float("-inf")):
        _, _, mask = D.extract_fields({"MaskPressure": raw})
        assert mask is None, raw


def test_extract_zero_pressure_is_a_real_zero():
    _, _, mask = D.extract_fields({"MaskPressure": 0.0})
    assert mask == 0.0 and mask is not None


def test_extract_standby():
    fg, _, _ = D.extract_fields({"FGState": "Standby"})
    assert fg == TherapyState.STANDBY


# --- build_observation ------------------------------------------------------------------


def test_build_unreachable_when_none():
    obs = D.build_observation(None, 1000)
    assert obs.reachable is False
    assert obs.host_ms == 1000


def test_build_reachable_from_dict():
    obs = D.build_observation({"FGState": "Therapy"}, 2000)
    assert obs.reachable is True
    assert obs.fg_state == TherapyState.THERAPY


def test_build_reachable_carries_EVERY_FIELD_of_a_full_read():
    """The test above reads one field of a partial read, so dropping any OTHER keyword at
    cpap_detect.py:127-131 changed nothing observable (Tern row CD-2a, board #11098). Absence is
    null here, and `None` is what a dropped field gives, so each field needs its own value."""
    obs = D.build_observation(
        {
            "FGState": "Therapy",
            "MaskPressure": 7.4,
            "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-24T21:48:55Z"},
        },
        4242,
    )
    assert obs.host_ms == 4242
    assert obs.reachable is True
    assert obs.fg_state == TherapyState.THERAPY
    assert obs.last_therapy_use == 1787608135
    assert obs.mask_pressure == 7.4


# --- ShadowDetector.poll_once -----------------------------------------------------------


class _Writer:
    def __init__(self):
        self.rows = []

    def write(self, decision):
        self.rows.append(decision.as_row())


def _detector(reads, *, writer=None, t0=0.0):
    sup = CPAPSessionSupervisor()
    clock = {"t": t0}

    async def read():
        return reads.pop(0)

    def mono():
        clock["t"] += 1.0
        return clock["t"]

    return D.ShadowDetector(sup, read=read, mono=mono, writer=writer, poll_interval_s=5.0), sup


def test_poll_once_starts_session_and_journals():
    writer = _Writer()
    det, sup = _detector(
        [{"FGState": "Therapy", "MachineMetrics": {"LastTherapyUseDateTime": "2026-08-24T21:00:00Z"}}], writer=writer
    )
    d = _run(det.poll_once())
    assert sup.state == SessionState.ACTIVE
    assert d.transition == "start"
    assert len(writer.rows) == 1  # every decision written in shadow mode


def test_poll_once_without_writer():
    det, sup = _detector([{"FGState": "Standby"}])
    d = _run(det.poll_once())
    assert d.transition is None
    assert sup.state == SessionState.IDLE


def test_poll_once_unreachable_read():
    det, sup = _detector([None])
    d = _run(det.poll_once())
    assert d.trigger == "unreachable_hold"


def test_the_journal_row_carries_the_HOST_MS_THE_MONOTONIC_CLOCK_GAVE():
    """`host_ms = int(self._mono() * 1000)` at cpap_detect.py:158 had no reader: every poll test
    above asserts the decision, never the stamp, so the whole expression survived (Tern row CD-2b,
    board #11098). `_detector`'s clock returns 1.0 on its first call and 2.0 on its second, so the
    two rows pin the scale AND that each poll reads the clock again."""
    writer = _Writer()
    det, _ = _detector([{"FGState": "Standby"}, {"FGState": "Standby"}], writer=writer)
    _run(det.poll_once())
    _run(det.poll_once())
    # host_ms is ROW_FIELDS[0], so it is the first cell of the semicolon row.
    assert [r.split(";")[0] for r in writer.rows] == ["1000", "2000"]


# --- ShadowDetector.run -----------------------------------------------------------------


def test_run_polls_until_should_stop():
    reads = [{"FGState": "Standby"}, {"FGState": "Standby"}]
    det, _ = _detector(reads)
    slept = []

    async def sleep(secs):
        slept.append(secs)

    calls = {"n": 0}

    def should_stop():
        calls["n"] += 1
        return calls["n"] > 2  # allow two poll cycles

    _run(det.run(should_stop=should_stop, sleep=sleep))
    assert slept == [5.0, 5.0]  # two cycles, injected interval


def test_run_stops_immediately_when_should_stop_true():
    det, _ = _detector([])

    async def sleep(secs):
        raise AssertionError("should not sleep")  # run() exits before the first sleep

    _run(det.run(should_stop=lambda: True, sleep=sleep))


# --- extract_leak · `Leak` object-validity (AS11 brief, the one open item) ---------------


def test_a_served_Leak_number_reads_VALID_and_keeps_the_number():
    """The device serves `Leak` while it treats, and 0.0 is a REAL reading there (§4 measured it as
    `readable (0.0)`). A measured zero and an unmeasured one must not land in the same cell."""
    assert D.extract_leak({"Leak": 0.0}) == (0.0, D.LEAK_VALID)
    assert D.extract_leak({"Leak": 23.5}) == (23.5, D.LEAK_VALID)


def test_a_Leak_read_carrying_no_usable_number_is_UNSERVED_never_VALID():
    """An absent key and an in-band error object are the two encodings a refusal could arrive in
    without raising. Neither is a number, and `valid` beside a blank number would say the device
    answered no leak when it answered nothing."""
    assert D.extract_leak({}) == (None, D.LEAK_UNSERVED)
    assert D.extract_leak({"FGState": "Standby"}) == (None, D.LEAK_UNSERVED)
    assert D.extract_leak({"Leak": {"code": -11201, "message": "InvalidObject"}}) == (None, D.LEAK_UNSERVED)
    assert D.extract_leak({"Leak": "0.0"}) == (None, D.LEAK_UNSERVED)
    assert D.extract_leak({"Leak": None}) == (None, D.LEAK_UNSERVED)
    assert D.extract_leak({"Leak": float("nan")}) == (None, D.LEAK_UNSERVED)
    assert D.extract_leak({"Leak": True}) == (None, D.LEAK_UNSERVED)


def test_a_non_dict_result_is_UNSERVED_and_does_not_raise():
    """A partial read degrades to a partial observation — the rule `extract_fields` already keeps."""
    assert D.extract_leak("Leak") == (None, D.LEAK_UNSERVED)


def test_the_three_leak_states_are_distinct_words():
    """They land in one column, so two of them sharing a spelling would merge two readings."""
    assert len({D.LEAK_VALID, D.LEAK_REFUSED, D.LEAK_UNSERVED}) == 3


# --- a day past the month's real length (API sweep, 2026-12-13 · cpap_detect.parse_use_marker) ---


def test_a_day_past_the_real_length_of_its_month_is_None_never_rolled_into_the_next_month():
    """`calendar.timegm` rolls 2026-02-31 onto March 3. The Clock Contract asks for a real calendar day."""
    assert D.parse_use_marker("2026-02-31T00:00:00") is None
    assert D.parse_use_marker("2026-02-29T00:00:00Z") is None  # 2026 is not a leap year
    assert D.parse_use_marker("2026-04-31T00:00:00Z") is None
    assert D.parse_use_marker("2028-02-29T00:00:00Z") is not None  # 2028 is
    assert D.parse_use_marker("2026-01-31T00:00:00Z") is not None


# --- a failed read is no reading (API sweep, 2026-12-13 · cpap_detect.extract_leak) ----------


def test_a_Leak_read_that_never_returned_is_the_BLANK_state_never_UNSERVED():
    """`None` is this module's failed-read convention (`build_observation` reads it as unreachable).
    §∅: an unmeasured validity is the blank state None, never `unserved`, which says the read
    returned carrying no number."""
    assert D.extract_leak(None) == (None, None)
    assert D.extract_leak({}) == (None, D.LEAK_UNSERVED), "a returned dict without Leak stays UNSERVED"
