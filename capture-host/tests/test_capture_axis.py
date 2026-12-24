# SPDX-License-Identifier: Apache-2.0
"""The loss audit on a night that absorbed a clock change. Every stamp here is made up."""

import datetime as dt
import functools
import types

import capture_axis
import loss_audit
import pytest

HOUR = dt.timedelta(hours=1)
HEAD = "Phone timestamp;trust;capture_absorbed_sec;capture_absorbed_since"


def at(text):
    return dt.datetime.fromisoformat("2030-" + text)


#: A fall-back: the capture axis goes on to 02:00, and the wall clock goes back to 01:00.
FALL = capture_axis.Span(at("11-03T02:00:01"), at("11-03T06:44:00"), -HOUR)
#: A spring-forward: the capture axis goes on to 02:00, and the wall clock goes to 03:00.
SPRING = capture_axis.Span(at("03-10T02:00:01"), at("03-10T05:44:00"), HOUR)


# ── the spans ───────────────────────────────────────────────────────────────────────────────────────
def test_a_span_starts_at_the_first_affected_stamp_and_ends_at_the_last_row_that_states_the_shift():
    log = "\n".join(
        [
            "# a comment before the header",
            HEAD,
            "2030-11-03T01:59:00.000;ok;0.0;",
            "2030-11-03T02:01:00.000;ok;-3600.0;2030-11-03T02:00:01.000",
            "2030-11-03T06:44:00.000;ok;-3600.0;2030-11-03T02:00:01.000",
            "2030-11-03T04:00:00.000;ok;-3600.0;2030-11-03T02:00:01.000",
            "2030-11-03T05:46:00.000;ok;0.0;",
            "",
        ]
    )
    assert capture_axis.spans([log]) == [FALL]
    assert FALL.until == at("11-03T06:46:00")


def test_two_logs_give_one_span_and_two_shifts_come_in_time_order():
    row = "2030-11-03T{};ok;{};2030-11-03T{}"
    late = HEAD + "\n" + row.format("06:44:00", "-3600.0", "02:00:01") + "\n" + row.format("09:00:00", "-5", "08:00:00")
    early = HEAD + "\n" + row.format("03:00:00", "-3600.0", "02:00:01")
    assert capture_axis.spans([late, early]) == [
        FALL,
        (at("11-03T08:00:00"), at("11-03T09:00:00"), dt.timedelta(seconds=-5), 0),
    ]


ROW = "2030-11-03T{};ok;{};2030-11-03T{}"


@pytest.mark.parametrize(
    "between, runs",
    [
        ([], [0, 0]),  # one process, two steps
        (["2030-11-03T03:10:00;ok;;"], [0, 0]),  # an empty cell does not state zero
        (["2030-11-03T03:10:00;ok;0.0;"], [0, 1]),  # a new process, or an axis that went back to civil time
        (["2030-11-03T03:10:00;ok;0.0;", "2030-11-03T03:12:00;ok;0.0;"], [0, 1]),
    ],
)
@pytest.mark.parametrize("next_log", [False, True])
def test_a_row_that_states_zero_starts_a_new_run(between, runs, next_log):
    """A log of the next date has its own header. The header alone does not start a run."""
    first = [HEAD, "2030-11-03T01:00:00;ok;0.0;", ROW.format("03:00:00", "-3600.0", "02:00:01")]
    second = [*between, ROW.format("06:00:00", "-5", "03:20:00")]
    logs = ["\n".join(first), "\n".join([HEAD, *second])] if next_log else ["\n".join([*first, *second])]
    assert [(sp.shift.total_seconds(), sp.run) for sp in capture_axis.spans(logs)] == [
        (-3600.0, runs[0]),
        (-5.0, runs[1]),
    ]


def test_each_new_process_gets_its_own_run():
    zero = "2030-11-03T{};ok;0.0;"
    rows = [
        ROW.format("03:00:00", "-3600.0", "02:00:01"),
        zero.format("03:10:00"),
        ROW.format("04:00:00", "-5", "03:20:00"),
        zero.format("04:10:00"),
        ROW.format("06:00:00", "-7", "04:20:00"),
    ]
    assert [sp.run for sp in capture_axis.spans(["\n".join([HEAD, *rows])])] == [0, 1, 2]


@pytest.mark.parametrize(
    "row",
    [
        "2030-11-03T06:44:00;ok;-3600.0;",  # a daemon that did not write the first stamp
        "2030-11-03T06:44:00;ok;-3600.0",  # a torn row
        "2030-11-03T06:44:00;ok;;2030-11-03T02:00:01",
        "2030-11-03T06:44:00;ok;0;2030-11-03T02:00:01",
        "2030-11-03T06:44:00;ok;nan;2030-11-03T02:00:01",
        "2030-11-03T06:44:00;ok;86400;2030-11-03T02:00:01",
        "2030-11-03T06:44:00Z;ok;-3600;2030-11-03T02:00:01",  # an instant is not a capture stamp
        "2030-13-03T06:44:00;ok;-3600;2030-11-03T02:00:01",
    ],
)
def test_a_row_that_does_not_state_the_whole_shift_gives_no_span(row):
    assert capture_axis.spans([HEAD + "\n" + row]) == []


def test_a_row_before_the_header_and_a_log_with_no_shift_columns_give_no_span():
    row = "2030-11-03T06:44:00;ok;-3600;2030-11-03T02:00:01"
    assert capture_axis.spans([row, "Phone timestamp;trust\n" + row, ""]) == []
    # The header of one log does not read the rows of the next one.
    assert capture_axis.spans([HEAD, row]) == []


# ── the journal ─────────────────────────────────────────────────────────────────────────────────────
def text(*lines):
    return "\n".join(lines)


def test_after_a_fall_back_the_repeated_hour_is_read_from_the_offset():
    got = capture_axis.journal_text(
        text(
            "2030-11-03T01:30:00-04:00 box a: before",
            "2030-11-03T01:00:00-05:00 box a: one second early",
            "2030-11-03T01:00:01-05:00 box a: first",
            "2030-11-03T01:30:00-05:00 box a: repeated",
            "-- a line with no stamp --",
            "2030-11-03T05:46:00-05:00 box a: last",
            "2030-11-03T05:46:01-05:00 box a: after",
        ),
        [FALL],
    )
    assert got.split("\n") == [
        "2030-11-03T01:30:00-04:00 box a: before",
        "2030-11-03T01:00:00-05:00 box a: one second early",
        "2030-11-03T02:00:01-05:00 box a: first",
        "2030-11-03T02:30:00-05:00 box a: repeated",
        "-- a line with no stamp --",
        "2030-11-03T06:46:00-05:00 box a: last",
        "2030-11-03T05:46:01-05:00 box a: after",
    ]


def test_after_a_spring_forward_the_line_moves_back():
    got = capture_axis.journal_text(
        text("2030-03-10T01:59:59-0500 box a: b", "2030-03-10T04:10:00-0400 box a: c"), [SPRING]
    )
    assert got == text("2030-03-10T01:59:59-0500 box a: b", "2030-03-10T03:10:00-0400 box a: c")


def test_the_first_stamp_of_a_span_can_hold_a_part_of_a_second_and_the_journal_does_not():
    sp = FALL._replace(since=at("11-03T02:00:01.900"))
    got = capture_axis.journal_text(text("2030-11-03T01:00:01-05:00 x"), [sp])
    assert got == "2030-11-03T02:00:01-05:00 x"


def test_the_daemon_start_is_the_last_line_on_the_old_axis():
    got = capture_axis.journal_text(
        text(
            "2030-11-03T03:00:00-05:00 systemd: Starting tepna-capture",
            "2030-11-03T05:45:00-05:00 systemd: Starting tepna-capture",
            "2030-11-03T05:45:30-05:00 box a: the new process",
        ),
        [FALL],
    )
    # A start inside the span does not end it: a later row still states the shift.
    assert [ln[11:19] for ln in got.split("\n")] == ["04:00:00", "06:45:00", "05:45:30"]


def test_a_start_in_the_second_of_the_last_row_does_not_end_the_span():
    # The row of 06:44:00 states the shift, so the old axis holds in that second.
    got = capture_axis.journal_text(
        text(
            "2030-11-03T05:44:00-05:00 systemd: Starting tepna-capture",
            "2030-11-03T05:45:30-05:00 box a: the same axis",
        ),
        [FALL],
    )
    assert [ln[11:19] for ln in got.split("\n")] == ["06:44:00", "06:45:30"]


def test_a_small_clock_step_does_not_need_an_offset_change():
    step = capture_axis.Span(at("11-03T00:10:00"), at("11-03T00:20:00"), dt.timedelta(seconds=-899))
    zone = step._replace(shift=dt.timedelta(seconds=-900))
    lines = text("2030-11-03T00:00:00-04:00 a", "2030-11-03T01:00:00-05:00 b")
    assert capture_axis.journal_text(lines, [step]).startswith("2030-11-03T00:14:59-04:00 a")
    assert capture_axis.journal_text(lines, [zone]) == lines


def test_the_second_span_applies_to_its_own_lines():
    late = capture_axis.Span(at("11-03T08:00:00"), at("11-03T09:00:00"), dt.timedelta(seconds=-5))
    got = capture_axis.journal_text(text("2030-11-03T08:30:00-05:00 a"), [FALL, late])
    assert got == "2030-11-03T08:30:05-05:00 a"


def test_the_request_start_of_an_access_line_moves_with_its_line():
    line = '2030-11-03T05:10:00-05:00 box a: 1.2.3.4 [{} -0500] "POST /x"'
    got = capture_axis.journal_text(line.format("03/Nov/2030:05:09:58"), [FALL])
    assert got == '2030-11-03T06:10:00-05:00 box a: 1.2.3.4 [03/Nov/2030:06:09:58 -0500] "POST /x"'
    odd = line.format("03/Xyz/2030:05:09:58")
    assert capture_axis.journal_text(odd, [FALL]) == odd.replace("T05:10", "T06:10")


def test_an_access_line_can_move_to_another_month():
    sp = capture_axis.Span(at("02-28T22:00:00"), at("02-28T23:59:00"), HOUR)
    got = capture_axis.journal_text("2030-03-01T00:30:00-05:00 [01/Mar/2030:00:29:07 -0500]", [sp])
    assert got == "2030-02-28T23:30:00-05:00 [28/Feb/2030:23:29:07 -0500]"


def test_the_runner_passes_the_call_and_keeps_the_exit_code():
    seen = []

    def run(*a, **kw):
        seen.append((a, kw))
        return types.SimpleNamespace(returncode=3, stdout=out)

    out = "2030-11-03T05:10:00-05:00 a"
    r = capture_axis.journal_runner([FALL], run)(["journalctl"], text=True)
    assert seen == [((["journalctl"],), {"text": True})]
    assert (r.returncode, r.stdout) == (3, "2030-11-03T06:10:00-05:00 a")
    out = None
    assert capture_axis.journal_runner([FALL], run)().stdout == ""


# ── the file boundary ───────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    "sp, last, first, want",
    [
        (FALL, "11-03T06:45:00", "11-03T05:45:40", "11-03T06:45:40"),  # a restart after the fall-back
        (FALL, "11-03T06:45:00", "11-03T06:45:40", "11-03T06:45:40"),  # the same process
        (FALL, "11-03T06:46:00", "11-03T06:46:00", "11-03T06:46:00"),
        (FALL, "11-03T06:46:00", "11-03T06:46:01", "11-03T07:46:01"),  # more than one hour with no file
        (FALL, "11-03T02:00:01", "11-03T01:30:00", "11-03T02:30:00"),
        (FALL, "11-03T02:00:00", "11-03T01:30:00", "11-03T01:30:00"),  # the last row is before the change
        (FALL, "11-03T06:46:01", "11-03T05:50:00", "11-03T05:50:00"),
        (SPRING, "03-10T05:45:00", "03-10T06:45:40", "03-10T05:45:40"),
        (SPRING, "03-10T04:00:00", "03-10T04:00:40", "03-10T04:00:40"),
    ],
)
def test_the_first_stamp_of_the_next_file_goes_on_the_axis_of_the_file_before_it(sp, last, first, want):
    assert capture_axis.next_first(at(last), at(first), [sp]) == at(want)


def test_a_file_with_no_stamp_stays_absent():
    assert capture_axis.next_first(None, at("11-03T05:00:00"), [FALL]) == at("11-03T05:00:00")
    assert capture_axis.next_first(at("11-03T05:00:00"), None, [FALL]) is None


def test_the_second_span_applies_to_its_own_boundary():
    late = capture_axis.Span(at("11-03T08:00:00"), at("11-03T09:00:00"), dt.timedelta(seconds=-5))
    assert capture_axis.next_first(at("11-03T08:30:00"), at("11-03T08:29:58"), [FALL, late]) == at("11-03T08:30:03")


#: One process, two steps: the wall clock falls back, and two hours later it goes back 5 s more.
STEP_1 = capture_axis.Span(at("11-03T02:00:01"), at("11-03T04:00:00"), -HOUR)
STEP_2 = capture_axis.Span(at("11-03T04:01:10"), at("11-03T06:44:00"), -HOUR - dt.timedelta(seconds=5))


@pytest.mark.parametrize(
    "last, first, want",
    [
        ("11-03T04:01:50", "11-03T04:02:30", "11-03T04:02:30"),  # the same process, across the second step
        ("11-03T04:01:00", "11-03T04:01:30", "11-03T04:01:30"),
        ("11-03T04:01:50", "11-03T03:01:50", "11-03T04:01:55"),  # a restart: two spans hold `last`
        ("11-03T06:45:00", "11-03T06:47:00", "11-03T07:47:05"),  # after each span
        ("11-03T07:00:00", "11-03T06:00:00", "11-03T06:00:00"),  # no span holds `last`
        ("11-03T04:01:50", "11-03T04:01:50", "11-03T04:01:50"),  # the stamp of `last` itself
    ],
)
def test_a_second_clock_step_does_not_look_like_a_new_process(last, first, want):
    assert capture_axis.next_first(at(last), at(first), [STEP_1, STEP_2]) == at(want)


def test_a_span_holds_its_own_first_stamp():
    """More than one poll lies between the two spans here, so the first span does not hold the stamp."""
    late = STEP_2._replace(since=at("11-03T04:10:00"))
    assert capture_axis.next_first(at("11-03T02:10:00"), late.since, [STEP_1, late]) == late.since


#: The old process falls back one hour. A new process starts, and its own wall clock goes back 5 s.
OLD = capture_axis.Span(at("11-03T02:00:01"), at("11-03T03:00:00"), -HOUR, 0)
NEW = capture_axis.Span(at("11-03T03:20:00"), at("11-03T06:00:00"), dt.timedelta(seconds=-5), 1)


@pytest.mark.parametrize(
    "last, first, want",
    [
        ("11-03T02:59:00", "11-03T03:30:00", "11-03T04:29:55"),  # in the span of the new process
        ("11-03T02:59:00", "11-03T03:10:00", "11-03T04:10:00"),  # the new process, before its own step
        ("11-03T02:59:00", "11-03T06:30:00", "11-03T07:30:00"),  # after each span
        ("11-03T02:59:00", "11-03T03:01:00", "11-03T03:01:00"),  # the poll after the old span still holds it
        ("11-03T02:59:00", "11-03T02:30:00", "11-03T03:30:00"),  # it goes back, so the old span does not apply
        ("11-03T03:40:00", "11-03T03:41:00", "11-03T03:41:00"),  # two files of the new process
    ],
)
def test_a_step_in_a_new_process_does_not_look_like_the_old_axis(last, first, want):
    assert capture_axis.next_first(at(last), at(first), [OLD, NEW]) == at(want)


def _log(*rows):
    return "\n".join([HEAD, *(ROW.format(*r) if len(r) == 3 else r[0] for r in rows)])


FELL = _log(["2030-11-03T01:59:00;ok;0.0;"], ("02:01:00", "-3600.0", "02:00:01"), ("02:59:00", "-3600.0", "02:00:01"))
STEP_5 = [("03:21:00", "-5.0", "03:20:00"), ("06:00:00", "-5.0", "03:20:00")]


@pytest.mark.parametrize(
    "logs, last, first, want",
    [
        # a restart after the fall-back, then a small step
        ([FELL, _log(["2030-11-03T03:05:00;ok;0.0;"], *STEP_5)], "02:59:00", "03:30:00", "04:29:55"),
        # a restart soon after the fall-back, then a small step: the two spans lie on top of each other
        (
            [
                _log(("02:01:00", "-3600.0", "02:00:01"), ("03:00:00", "-3600.0", "02:00:01")),
                _log(
                    ["2030-11-03T02:05:00;ok;0.0;"], ("02:11:00", "-5.0", "02:10:00"), ("06:00:00", "-5.0", "02:10:00")
                ),
            ],
            "02:59:00",
            "02:20:00",
            "03:19:55",
        ),
        # the same logs, and `first` does not go back: the stamps cannot tell, so the later span applies
        (
            [
                _log(("02:01:00", "-3600.0", "02:00:01"), ("03:00:00", "-3600.0", "02:00:01")),
                _log(
                    ["2030-11-03T02:05:00;ok;0.0;"], ("02:11:00", "-5.0", "02:10:00"), ("06:00:00", "-5.0", "02:10:00")
                ),
            ],
            "02:59:00",
            "03:10:00",
            "03:10:00",
        ),
        # a restart, and no second step
        ([FELL, _log(["2030-11-03T03:05:00;ok;0.0;"])], "02:59:00", "03:30:00", "04:30:00"),
        # one process, and the fall-back comes first
        (
            [_log(("02:01:00", "-3600.0", "02:00:01"), ("04:01:00", "-3605.0", "04:00:30"))],
            "03:59:00",
            "04:02:30",
            "04:02:30",
        ),
        # one process, and the small step comes first
        (
            [_log(("01:01:00", "-5.0", "01:00:30"), ("02:01:00", "-3605.0", "02:00:30"))],
            "01:59:00",
            "02:03:00",
            "02:03:00",
        ),
        # the same process, and its log rolls to a new file between the two steps
        (
            [
                _log(("01:01:00", "-5.0", "01:00:30")),
                _log(["2030-11-03T01:30:00;ok;-5.0;"], ("02:01:00", "-3605.0", "02:00:30")),
            ],
            "01:02:00",
            "02:03:00",
            "02:03:00",
        ),
        # a first row that is absent or not readable proves no new process, so `first` stays as it is
        ([FELL, _log(*STEP_5)], "02:59:00", "03:30:00", "03:30:00"),
        ([FELL, _log(["2030-11-03T03:05:00;ok;?;"], *STEP_5)], "02:59:00", "03:30:00", "03:30:00"),
    ],
)
def test_the_clock_logs_say_if_the_next_file_is_from_a_new_process(logs, last, first, want):
    held = capture_axis.next_first(at("11-03T" + last), at("11-03T" + first), capture_axis.spans(logs))
    assert held == at("11-03T" + want)


def test_a_first_stamp_that_goes_back_takes_the_shift_of_its_own_process():
    """The new process starts in the repeated hour and steps there, so its span starts before `last`."""
    new = capture_axis.Span(at("11-03T02:20:00"), at("11-03T06:00:00"), dt.timedelta(seconds=-5), 1)
    old = capture_axis.Span(at("11-03T02:00:01"), at("11-03T03:00:00"), -HOUR, 0)
    held = capture_axis.next_first(at("11-03T02:10:00"), at("11-03T02:05:00"), [old, new])
    assert held == at("11-03T03:05:00")
    late = capture_axis.Span(at("11-03T03:04:00"), at("11-03T06:00:00"), dt.timedelta(seconds=-7), 1)
    assert capture_axis.next_first(at("11-03T02:10:00"), at("11-03T03:05:00"), [old, new, late]) == at("11-03T04:04:53")


# ── the audit of a whole night ──────────────────────────────────────────────────────────────────────
DEV = [{"name": "Polar H10 MADEUP", "model": "H10"}]


def _file(d, start, secs, hole=None):
    first = at(start)
    rows = ["Phone timestamp;x"]
    for i in range(secs):
        if hole and hole[0] <= i < hole[1]:
            continue
        rows.append((first + dt.timedelta(seconds=i)).isoformat(timespec="milliseconds") + ";1")
    (d / f"Polar_H10_MADEUP_{first:%Y%m%d%H%M%S}_ECG.txt").write_text("\n".join(rows) + "\n")


def _night(tmp_path, monkeypatch, journal, log=True):
    """The evening folder of the night. A file that starts after midnight is in the folder of the next date."""
    night = tmp_path / "captures" / "2030-11-02"
    night.mkdir(parents=True)
    d = night.with_name("2030-11-03")
    d.mkdir()
    _file(d, "11-03T03:00:00", 13500, hole=(12900, 12940))  # to 06:44:59 on the capture axis, a gap at 06:35
    _file(d, "11-03T05:45:59", 300)  # the next process, on civil time
    hr = d / "Polar_H10_MADEUP_20301103030000_HR.txt"
    hr.write_text("Phone timestamp;HR [bpm]\n2030-11-03T03:00:00;62\n2030-11-03T06:44:00;62\n")
    if log:
        (d / "Tepna_20301103000000_CLOCK.csv").write_text(
            HEAD + "\n2030-11-03T06:44:00;ok;-3600.0;2030-11-03T02:00:01\n"
        )
    monkeypatch.setattr(
        loss_audit.subprocess, "run", lambda *a, **kw: types.SimpleNamespace(returncode=0, stdout=journal)
    )
    return night


JOURNAL = "\n".join(
    [
        "2030-11-02T22:00:00-04:00 box python[1]: up",
        "2030-11-03T05:35:00-05:00 box python[1]: Polar H10 MADEUP: device clock JUMPED",
        "2030-11-03T05:35:01-05:00 box python[1]: Polar H10 MADEUP powered off",
        "2030-11-03T05:45:00-05:00 box systemd[1]: Starting tepna-capture",
    ]
)


def test_a_night_with_a_fall_back_names_its_gap_and_its_restart(tmp_path, monkeypatch):
    out = loss_audit.audit_night(str(_night(tmp_path, monkeypatch, JOURNAL)), DEV)
    got = [(g["at"][11:19], g["s"], g["cause"]) for g in out["devices"]["Polar H10 MADEUP"]["gaps"]]
    assert got == [("06:34:59", 41.0, "device:powered off"), ("06:44:59", 60.0, "daemon:restart")]
    assert [e["at"] for e in out["clock_events"]] == ["2030-11-03T06:35:00"]


def test_CONTROL_with_no_clock_log_the_same_night_has_no_cause_and_no_restart_gap(tmp_path, monkeypatch):
    night = _night(tmp_path, monkeypatch, JOURNAL, log=False)
    # The readers bind their runner when the module loads, so this night gives them the made-up one by name.
    readers = {
        name: functools.partial(getattr(loss_audit, f"read_{name}"), run=loss_audit.subprocess.run)
        for name in ("journal", "clock_events", "job_spans", "probe_armed")
    }
    out = loss_audit.audit_night(str(night), DEV, **readers)
    got = [(g["at"][11:19], g["cause"]) for g in out["devices"]["Polar H10 MADEUP"]["gaps"]]
    assert got == [("06:34:59", "unattributed")]
    assert [e["at"] for e in out["clock_events"]] == ["2030-11-03T05:35:00"]


def test_an_undated_folder_with_a_clock_log_reads_no_journal(tmp_path, monkeypatch):
    d = _night(tmp_path, monkeypatch, JOURNAL).with_name("2030-11-03").rename(tmp_path / "captures" / "undated")
    out = loss_audit.audit_night(str(d), DEV)
    assert out["clock_events"] is None and out["job_spans"] is None


def test_an_unreadable_clock_log_costs_its_own_rows(tmp_path, monkeypatch):
    night = _night(tmp_path, monkeypatch, "")
    d = night.with_name("2030-11-03")
    (d / "Tepna_20301102230000_CLOCK.csv").mkdir()
    (d / "Tepna_20301103000001_CLOCK.csv").write_bytes(b"\xff" + ("\n" + HEAD + "\n").encode())
    assert loss_audit.absorbed_spans(str(night)) == ([FALL], ["Tepna_20301102230000_CLOCK.csv"])


def test_a_boundary_has_no_length_when_a_clock_log_did_not_open(tmp_path, monkeypatch):
    """The lost log can hold the end of the span, and the boundary then moves by one hour."""
    night = _night(tmp_path, monkeypatch, JOURNAL)
    full = loss_audit.audit_night(str(night), DEV)
    dev = full["devices"]["Polar H10 MADEUP"]
    assert (full["clock_logs_unread"], dev["boundaries_unjudged"], dev["boundary_gaps"]) == ([], [], 1)
    assert loss_audit.night_verdict(full, night_dir=str(night), commit="abcdef1")["result"]["boundaries_unjudged"] == {}
    (night.with_name("2030-11-03") / "Tepna_20301102230000_CLOCK.csv").mkdir()
    out = loss_audit.audit_night(str(night), DEV)
    dev = out["devices"]["Polar H10 MADEUP"]
    assert out["clock_logs_unread"] == ["Tepna_20301102230000_CLOCK.csv"]
    assert dev["boundaries_unjudged"] == [
        {
            "after": "Polar_H10_MADEUP_20301103030000_ECG.txt",
            "before": "Polar_H10_MADEUP_20301103054559_ECG.txt",
            "reason": "clock-log-unreadable",
        }
    ]
    # The gap inside the first file needs no clock log, so it stays.
    assert [(g["at"][11:19], g["s"]) for g in dev["gaps"]] == [("06:34:59", 41.0)]
    assert dev["boundary_gaps"] == 0
    result = loss_audit.night_verdict(out, night_dir=str(night), commit="abcdef1")["result"]
    assert result["boundaries_unjudged"] == {"Polar H10 MADEUP": 1}


def test_each_boundary_of_the_night_is_named(tmp_path, monkeypatch):
    night = _night(tmp_path, monkeypatch, JOURNAL)
    d = night.with_name("2030-11-03")
    _file(d, "11-03T08:00:00", 300)
    (d / "Tepna_20301102230000_CLOCK.csv").mkdir()
    dev = loss_audit.audit_night(str(night), DEV)["devices"]["Polar H10 MADEUP"]
    assert [b["after"][17:31] for b in dev["boundaries_unjudged"]] == ["20301103030000", "20301103054559"]


def test_a_clock_log_of_an_earlier_start_is_read_as_utf_8(tmp_path, monkeypatch):
    """The process can start before the evening of the night, and its log carries the time of that start.
    The name is then outside the band of the night, and the log still states the shift."""
    night = _night(tmp_path, monkeypatch, "", log=False)
    row = "2030-11-03T06:44:00;ok;-3600.0;2030-11-03T02:00:01"
    (night / "Tepna_20301102080000_CLOCK.csv").write_text(f"{HEAD}\n{row}\n")
    seen = []

    def spy(path, **kw):
        seen.append(kw)
        return open(path, **kw)

    monkeypatch.setattr(loss_audit, "open", spy, raising=False)
    assert loss_audit.absorbed_spans(str(night)) == ([FALL], [])
    assert seen == [{"encoding": "utf-8", "errors": "replace"}]
