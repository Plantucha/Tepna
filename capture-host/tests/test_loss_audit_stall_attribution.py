# tepna-capture — tests/test_loss_audit_stall_attribution.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""WHO HELD THE LOOP, as the night's own artifact.

`loop_monitor` names no holder, so `LOSS-AUDIT.json`'s `daemon:event-loop stall` bin reads "whatever
held it". Two instruments in the daemon do name one — `capture.SlowCallbackWatch` in a journal line and
`capture.stall_sampler_watch` in `<night>/STALLS.jsonl` — and until this reader neither had a consumer.

What these tests pin, in order of how easily each could silently rot:
  · the DRIFT GUARDS — the producer's own line and the producer's own row, parsed by this consumer. Two
    copies of one shape is how the "25 at the QC poll's cadence" misreading of 2026-09-25 became durable
  · THREE-VALUED arming: off (`events: null`), armed-and-quiet (`events: {}`), and unread (`armed: null`)
  · rows outrank an unread journal, because only an armed sampler can have written them
  · the rows are a SAMPLE: the cap and what it dropped travel with them
"""

import asyncio
import datetime as dt
import json
import os
import time

import pytest

import capture
import loss_audit
import stallsampler

SINCE = dt.datetime(2026, 9, 25, 18, 0, 0)
UNTIL = dt.datetime(2026, 9, 26, 6, 0, 0)


def _row(**kw):
    r = {
        "schema": "tepna.stall/1",
        "at": "2026-09-25T23:10:00",
        "lag_ms": 1500.0,
        "samples": 3,
        "threshold_ms": 500.0,
        #: 48.4 ms past the bar, the MEDIAN first-sample lateness over 835 real rows: the healthy case.
        "sampled_at_lag_ms": 548.4,
        "capped": False,
        "dropped_before": 0,
        "stacks": {"1": {"thread": "MainThread", "frames": ["nightqc.summarize:41"]}},
        "stacks_reason": None,
    }
    r.update(kw)
    return r


def _jsonl(night_dir, *lines):
    os.makedirs(night_dir, exist_ok=True)
    with open(os.path.join(night_dir, loss_audit.STALLS_FILE), "w", encoding="utf-8") as fh:
        for ln in lines:
            fh.write((ln if isinstance(ln, str) else json.dumps(ln)) + "\n")


# ── DRIFT GUARDS: the producer's own output through this reader ───────────────────────────────────────


def test_DRIFT_the_watchs_OWN_line_is_what_this_reader_parses(caplog):
    """The regex here and the format string in `capture.py` are two copies of one shape. This runs the
    real instrument and feeds its real message to the real reader, so a reword reds HERE rather than on
    the night someone needs the attribution."""

    async def body():
        w = capture.SlowCallbackWatch(threshold_ms=40)
        w.install()
        try:
            loop = asyncio.get_running_loop()
            done = asyncio.Event()

            def qc_offload_stand_in():
                time.sleep(0.09)
                done.set()

            loop.call_soon(qc_offload_stand_in)
            await done.wait()
            await asyncio.sleep(0)
        finally:
            w.restore()

    with caplog.at_level("WARNING"):
        asyncio.run(body())
    lines = [r.getMessage() for r in caplog.records]
    got = loss_audit.callback_watch(lines)
    assert got["armed"] is True, got
    assert got["events"], f"the producer's own line did not parse: {lines}"
    name, rec = next(iter(got["events"].items()))
    assert "qc_offload_stand_in" in name, name
    assert rec["n"] == 1 and rec["worst_ms"] >= 80, rec


def test_DRIFT_the_samplers_OWN_row_is_what_this_reader_summarises(tmp_path):
    """Same guard on the file half: the row comes from `StallSampler.tick`, not from a literal here."""
    s = stallsampler.StallSampler(threshold_ms=10.0)
    assert s.tick(1.0, 0.0) is None  # lag 1000 ms opens the episode
    row = s.tick(1.0, 1.0)  # lag 0 closes it, and the row is returned
    assert row is not None
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, row)
    got = loss_audit.stall_rows(night)
    assert got["present"] is True and got["rows"] == 1, got
    assert got["worst_lag_ms"] == row["lag_ms"], got
    # `thread_stacks` excludes its OWN thread, and here that is the caller — so whether this row carries
    # stacks depends on what else was running. Both outcomes are asserted rather than assumed, because
    # the guard is about the ROW surviving the reader, not about this process's thread list.
    # THE GRADE IS PART OF THE SHAPE. This episode opens 990 ms past a 10 ms bar, which is nine missed
    # ticks, so the reader keeps its stack out of `threads` and names it under `late_stack_threads`.
    # That is the reader working: a stack this late names where the thread sat when the GIL came back.
    assert got["rows_with_a_late_stack"] == 1 and got["rows_with_an_ungraded_stack"] == 0, got
    if row["stacks"]:
        assert got["late_stack_threads"] and got["threads"] == {}, got
    else:
        assert got["rows_without_stacks"] == 1 and got["threads"] == {}, got


def test_DRIFT_a_real_row_that_opened_ON_TIME_still_names_the_holder(tmp_path):
    """The other half of the same guard, and the case every healthy night takes. A bar of 975 ms over a
    1000 ms lag opens the episode 25 ms past it, which is one tick, so the stack names the holder."""
    s = stallsampler.StallSampler(threshold_ms=975.0)
    assert s.tick(1.0, 0.0) is None
    row = s.tick(1.0, 1.0)
    assert row is not None and row["sampled_at_lag_ms"] - row["threshold_ms"] == 25.0
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, row)
    got = loss_audit.stall_rows(night)
    assert got["rows_with_a_late_stack"] == 0 and got["rows_with_an_ungraded_stack"] == 0, got
    if row["stacks"]:
        assert got["threads"] and got["late_stack_threads"] == {}, got
    else:
        assert got["rows_without_stacks"] == 1 and got["threads"] == {}, got


def test_DRIFT_the_OFF_lines_both_instruments_log_are_the_needles_here(caplog):
    """The OFF line is what distinguishes "off" from "unread", so its wording is load-bearing."""
    with caplog.at_level("INFO"):
        asyncio.run(capture.slow_callback_watch({}))
        asyncio.run(capture.stall_sampler_watch({}, "/nonexistent-root"))
    msgs = " ".join(r.getMessage() for r in caplog.records)
    assert loss_audit.SLOW_CB_OFF_NEEDLE in msgs, msgs
    assert loss_audit.SAMPLER_OFF_NEEDLE in msgs, msgs


# ── THREE-VALUED ARMING ──────────────────────────────────────────────────────────────────────────────


def test_an_OFF_watch_reports_events_NULL_and_says_why():
    got = loss_audit.callback_watch(["2026-09-25T22:00:01 vigil x[1]: slow-callback watch: OFF — x"])
    assert got == {"armed": False, "events": None, "reason": loss_audit.SLOW_CB_OFF_REASON}


def test_an_ARMED_watch_with_no_slow_callback_reports_an_EMPTY_set_which_is_a_finding():
    """`{}` says the loop ran clean under the instrument. `null` would say nobody looked, and the two
    are the readings residue 2026-09-25 was created by confusing."""
    got = loss_audit.callback_watch(["2026-09-25T22:00:01 vigil x[1]: slow-callback watch: ON — >= 100 ms"])
    assert got["armed"] is True and got["events"] == {} and got["reason"] is None


def test_a_window_with_NEITHER_line_is_UNREAD_not_off():
    got = loss_audit.callback_watch(["2026-09-25T22:00:01 vigil x[1]: Starting tepna-capture"])
    assert got["armed"] is None and got["events"] is None
    assert "unread" in got["reason"]


def test_a_slow_callback_line_OUTRANKS_an_OFF_line_because_only_an_armed_watch_emits_one():
    got = loss_audit.callback_watch(
        [
            "slow-callback watch: OFF — slow_callback.enabled is false",
            "slow callback: task:qc_poller:summarize held the loop 2400 ms — stamps waited (seen 1, worst 2400 ms)",
        ]
    )
    assert got["armed"] is True
    assert got["events"]["task:qc_poller:summarize"] == {"n": 1, "worst_ms": 2400.0}


def test_the_ON_OFF_pair_is_LAST_WINS_because_a_restart_can_change_it_mid_window():
    on = "slow-callback watch: ON — >= 100 ms"
    off = "slow-callback watch: OFF — slow_callback.enabled is false"
    assert loss_audit.callback_watch([on, off])["armed"] is False
    assert loss_audit.callback_watch([off, on])["armed"] is True


def test_repeated_names_AGGREGATE_to_a_count_and_the_worst_duration():
    got = loss_audit.callback_watch(
        [
            "slow callback: task:qc:summarize held the loop 900 ms — x (seen 1, worst 900 ms)",
            "slow callback: task:qc:summarize held the loop 2600 ms — x (seen 2, worst 2600 ms)",
            "slow callback: <Handle other() at a.py:1> held the loop 150 ms — x (seen 1, worst 150 ms)",
        ]
    )
    assert got["events"]["task:qc:summarize"] == {"n": 2, "worst_ms": 2600.0}
    assert got["events"]["<Handle other() at a.py:1>"]["n"] == 1


# ── THE SAMPLER'S FILE ───────────────────────────────────────────────────────────────────────────────


def test_an_ABSENT_file_is_not_a_quiet_night(tmp_path):
    got = loss_audit.stall_rows(str(tmp_path / "2026-09-25"))
    assert got["present"] is False
    assert set(got) == set(loss_audit.stall_rows_keys()), "every path must carry the same keys"
    assert all(v is None for k, v in got.items() if k != "present"), got


def test_a_TORN_final_line_is_counted_and_skipped_rather_than_raising(tmp_path):
    """The daemon appends to this file while it runs, so the last line can be half-written."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(), "", '{"schema": "tepna.stall/1", "lag_m', json.dumps([1, 2]))
    got = loss_audit.stall_rows(night)
    assert got["rows"] == 1, got
    assert got["torn_lines"] == 1, got


def test_a_row_with_NO_STACKS_still_counts_and_is_reported_separately(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(stacks=None, stacks_reason="only-the-sampler-thread-was-running"))
    got = loss_audit.stall_rows(night)
    assert got["rows"] == 1 and got["rows_without_stacks"] == 1
    assert got["threads"] == {}


def test_a_stack_entry_without_frames_or_of_the_wrong_shape_degrades_to_the_thread_name(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(
        night,
        _row(stacks={"1": {"thread": "qc", "frames": []}, "2": "not-a-dict"}),
        _row(lag_ms="not-a-number", stacks=None),
    )
    got = loss_audit.stall_rows(night)
    assert got["threads"] == {"qc": 1}, got
    assert got["worst_lag_ms"] == 1500.0, "a non-numeric lag must not become the worst"
    assert got["rows_without_stacks"] == 1, got


def test_an_EMPTY_file_reports_no_worst_lag_rather_than_zero(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night)
    got = loss_audit.stall_rows(night)
    assert got["rows"] == 0 and got["worst_lag_ms"] is None


def test_the_CAP_and_what_it_dropped_travel_with_the_rows(tmp_path):
    """The rows are a sample for the same reason the stall bin is, so a reader must see the cap.

    WXT-13 (Shrike 847 S3): the count comes from the CLOSING row. The row that reaches the cap carries
    0 by construction, so it never answers for the drops."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(), _row(capped=True, dropped_before=0), _row(capped=True, closes_cap=True, dropped_before=7))
    got = loss_audit.stall_rows(night)
    assert got["capped"] is True and got["dropped_past_cap"] == 7


def test_WXT13_a_CAPPED_file_with_no_closing_row_lost_an_UNKNOWN_count(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(), _row(capped=True, dropped_before=0, closes_cap=False))
    got = loss_audit.stall_rows(night)
    assert got["capped"] is True and got["dropped_past_cap"] is None


@pytest.mark.parametrize("closes, dropped", [("yes", 7), (1, 7), (True, True), (True, "7"), (True, None)])
def test_WXT13_only_a_TRUE_closing_row_with_an_INT_count_answers(tmp_path, closes, dropped):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(capped=True, dropped_before=0), _row(capped=True, closes_cap=closes, dropped_before=dropped))
    assert loss_audit.stall_rows(night)["dropped_past_cap"] is None


def test_TWO_closing_rows_in_one_file_lost_their_SUM(tmp_path):
    """Tern #23630, S1. A night that stops and starts again, or a daemon that restarts, closes twice, and
    each closing row counts from the one before it."""
    night = str(tmp_path / "2026-09-25")
    closing = [_row(capped=True, closes_cap=True, dropped_before=n) for n in (7, 2)]
    _jsonl(night, _row(capped=True, dropped_before=0), *closing)
    assert loss_audit.stall_rows(night)["dropped_past_cap"] == 9


def test_each_CAPPED_RUN_of_a_night_owes_its_own_closing_row(tmp_path):
    """A daemon that starts again in the same night appends to the file. A run with a hard stop at the cap
    lost an unknown count, and the closing row of the other run gave its own count as the full loss."""
    cap, end = _row(capped=True, dropped_before=0), _row(capped=True, closes_cap=True, dropped_before=7)
    runs = {
        "2026-09-01": ([cap, end, _row(), cap], None),
        "2026-09-02": ([cap, _row(), cap, end], None),
        "2026-09-03": ([cap, end, _row(), cap, end], 14),
        "2026-09-04": ([cap, end, _row()], 7),
        "2026-09-05": ([cap, _row()], None),
    }
    got = {}
    for name, (rows, _) in runs.items():
        _jsonl(str(tmp_path / name), *rows)
        got[name] = loss_audit.stall_rows(str(tmp_path / name))["dropped_past_cap"]
    assert got == {name: want for name, (_, want) in runs.items()}


def _watched_night(tmp_path, lags, cap, *, hard_stop_after=None):
    """The real sampler and the real sink on made-up stalls, 10 s apart, read back by `stall_rows`.

    `hard_stop_after` is a count of rows: the sink takes no row after it, as after a power cut."""
    name = "2026-09-25"
    (tmp_path / name).mkdir()
    ticks = []
    for k, lag in enumerate(lags):
        beat = 100.0 + 10 * k
        ticks += [(beat + lag / 1000, beat), (beat + lag / 1000 + 0.1, beat + lag / 1000 + 0.05)]
    at = iter(ticks)
    left = [len(ticks)]
    here = [0.0]
    filed = []
    real = capture._stall_sink(str(tmp_path))

    def now():
        here[0], beat[0] = next(at)
        left[0] -= 1
        return here[0]

    def sink(row):
        if hard_stop_after is None or len(filed) < hard_stop_after:
            filed.append(row)
            return real(row)
        return True

    beat = [0.0]
    s = stallsampler.StallSampler(500.0, cap, night=lambda: name)
    s.run(lambda: beat[0], sink, lambda: left[0] == 0, interval_s=0, now=now, sleep=lambda _s: None)
    return loss_audit.stall_rows(str(tmp_path / name))


@pytest.mark.parametrize(
    "stalls, stop, want",
    [
        (1, None, (1, False, 0)),
        (2, None, (2, True, 0)),  # at the cap, and nothing dropped: this read as an unknown loss
        (2, 2, (2, True, None)),  # the same rows with a hard stop
        (3, None, (3, True, 0)),  # the closing row holds the only stall past the cap
        (5, None, (3, True, 2)),
    ],
)
def test_a_night_AT_ITS_CAP_reads_a_clean_end_apart_from_a_hard_stop(tmp_path, stalls, stop, want):
    got = _watched_night(tmp_path, [600 + 10 * k for k in range(stalls)], 2, hard_stop_after=stop)
    assert (got["rows"], got["capped"], got["dropped_past_cap"]) == want


def test_the_MARK_of_a_clean_end_is_no_STALL_in_any_tally(tmp_path):
    """Only the literal `true` makes a row a mark. A row with another value there is a stall."""
    cap = _row(capped=True, dropped_before=0)
    mark = {"no_episode": True, "capped": True, "dropped_before": 0, "closes_cap": True}
    _jsonl(str(tmp_path / "a"), cap)
    _jsonl(str(tmp_path / "b"), cap, mark)
    _jsonl(str(tmp_path / "c"), cap, {**mark, "no_episode": None})
    bare, marked, other = (loss_audit.stall_rows(str(tmp_path / d)) for d in "abc")
    assert bare["dropped_past_cap"] is None and marked["dropped_past_cap"] == 0
    assert {**marked, "dropped_past_cap": None} == bare
    assert (other["rows"], other["rows_without_stacks"], other["rows_with_an_ungraded_stack"]) == (2, 1, 1)
    # A lag on a mark is no lag of the night.
    _jsonl(str(tmp_path / "d"), cap, {**mark, "lag_ms": 9000.0})
    assert loss_audit.stall_rows(str(tmp_path / "d"))["worst_lag_ms"] == 1500.0


def test_WXT13_an_UNCAPPED_file_keeps_its_count(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(dropped_before=0), _row(dropped_before=0))
    assert loss_audit.stall_rows(night)["dropped_past_cap"] == 0


# ── THE TWO HALVES TOGETHER ──────────────────────────────────────────────────────────────────────────


def test_ROWS_OUTRANK_an_unread_journal(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row())
    got = loss_audit.stall_attribution(None, night)
    assert got["stall_sampler"]["armed"] is True, got["stall_sampler"]
    assert got["stall_sampler"]["reason"] is None
    assert got["callback_watch"]["armed"] is None, "an unread journal leaves the callback half unread"


def test_an_ARMED_sampler_with_no_file_reports_ZERO_rows_because_it_writes_on_the_first_stall(tmp_path):
    got = loss_audit.stall_attribution(["stall sampler: ON — a stall >= 500 ms writes ONE row"], str(tmp_path))
    assert got["stall_sampler"]["armed"] is True
    assert got["stall_sampler"]["rows"] == 0
    assert "no stall reached" in got["stall_sampler"]["reason"]


def test_an_OFF_sampler_keeps_rows_NULL_and_names_the_config_key(tmp_path):
    got = loss_audit.stall_attribution(["stall sampler: OFF — stall_sampler.enabled is false"], str(tmp_path))
    assert got["stall_sampler"]["armed"] is False
    assert got["stall_sampler"]["rows"] is None
    assert got["stall_sampler"]["reason"] == loss_audit.SAMPLER_OFF_REASON


def test_neither_line_leaves_the_sampler_UNREAD(tmp_path):
    got = loss_audit.stall_attribution(["Starting tepna-capture"], str(tmp_path))
    assert got["stall_sampler"]["armed"] is None
    assert "unread" in got["stall_sampler"]["reason"]


# ── THE JOURNAL READER ───────────────────────────────────────────────────────────────────────────────


class _R:
    def __init__(self, rc, out=""):
        self.returncode = rc
        self.stdout = out


def test_the_reader_parses_the_window_when_journalctl_answers(tmp_path):
    got = loss_audit.read_stall_attribution(
        SINCE, UNTIL, str(tmp_path), run=lambda *a, **k: _R(0, "slow-callback watch: ON — >= 100 ms\n")
    )
    assert got["callback_watch"]["armed"] is True and got["callback_watch"]["events"] == {}


def test_a_NONZERO_journalctl_leaves_the_callback_half_unread(tmp_path):
    got = loss_audit.read_stall_attribution(SINCE, UNTIL, str(tmp_path), run=lambda *a, **k: _R(1))
    assert got["callback_watch"]["armed"] is None


def test_an_ABSENT_journalctl_leaves_the_callback_half_unread_and_still_reads_the_file(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row())

    def boom(*a, **k):
        raise OSError("no journalctl here")

    got = loss_audit.read_stall_attribution(SINCE, UNTIL, night, run=boom)
    assert got["callback_watch"]["armed"] is None
    assert got["stall_sampler"]["rows"] == 1, "the file half must answer without the journal"


# ── WHAT THE MUTATION GATE SAW THAT NOTHING ABOVE OBSERVED ───────────────────────────────────────────
# Each case below pins a value a mutant moved while the suite stayed green. The names say which reading
# the night loses, never which mutant, because the mutant numbering is not stable across a rewrite.


def test_a_ZERO_MS_callback_reports_zero_rather_than_a_floor():
    """`worst_ms` starts at the identity of `max`, so the shortest event the daemon logs is reportable."""
    got = loss_audit.callback_watch(["slow callback: task:x held the loop 0 ms — y (seen 1, worst 0 ms)"])
    assert got["events"] == {"task:x": {"n": 1, "worst_ms": 0.0}}, got


def test_TWO_torn_lines_count_TWO_and_the_rows_BEHIND_them_are_still_read(tmp_path):
    """A tear stops the LINE, never the file. The daemon appends while it runs, so a tear sits last only
    when nothing follows it — and the rows behind one are the night's own stalls."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, '{"schema": "tepna.stall/1", "lag_m', "not json at all", _row(), _row())
    got = loss_audit.stall_rows(night)
    assert got["torn_lines"] == 2, got
    assert got["rows"] == 2, got


def test_the_thread_key_is_the_thread_AND_its_first_frame_and_a_repeat_counts(tmp_path):
    """The key answers WHERE the loop was held, so the frame belongs in it. A thread name alone names the
    sampler's own thread on every row it ever writes."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(), _row())
    got = loss_audit.stall_rows(night)
    assert got["threads"] == {"MainThread:nightqc.summarize:41": 2}, got


def test_TWO_stackless_rows_count_TWO(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(stacks=None), _row(stacks={}))
    got = loss_audit.stall_rows(night)
    assert got["rows_without_stacks"] == 2 and got["rows"] == 2, got


def test_the_worst_lag_keeps_the_samplers_OWN_precision_and_a_zero_reads_zero(tmp_path):
    """One decimal of a millisecond: the sampler logs `lag_ms` as a float, and both a coarser and a
    finer rounding read as a different stall."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(lag_ms=0.0))
    assert loss_audit.stall_rows(night)["worst_lag_ms"] == 0.0, "the worst starts at max's identity"
    _jsonl(night, _row(lag_ms=2.25))
    assert loss_audit.stall_rows(night)["worst_lag_ms"] == 2.2, "one decimal, neither two nor none"


def test_an_EMPTY_file_reports_a_MEASURED_zero_for_the_cap_and_for_what_it_dropped(tmp_path):
    """The file exists, so every count is a reading. Only the worst lag is null, because no row carries
    one — §∅ applies per field, not per file."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night)
    got = loss_audit.stall_rows(night)
    assert got["dropped_past_cap"] == 0 and got["capped"] is False, got
    assert got["threads"] == {} and got["torn_lines"] == 0, got


def test_a_row_carrying_NO_dropped_count_reads_zero_rather_than_one(tmp_path):
    """One row carries a measured 0, so the night's drop count is 0. The row without the key adds nothing
    to the maximum: every sampler build writes the key on every row, so that row says nothing at all."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(dropped_before=None), _row(dropped_before=0))
    assert loss_audit.stall_rows(night)["dropped_past_cap"] == 0


def test_the_journal_read_is_BOUNDED_so_a_wedged_journalctl_cannot_hold_the_audit(tmp_path):
    """The audit runs per night inside the morning's own window. An unbounded read here would hand a
    stuck journalctl the whole run, and the reader's refusal path exists for exactly that."""
    seen = {}

    def fake(argv, **kw):
        seen["argv"], seen["kw"] = argv, kw
        return _R(0, "")

    loss_audit.read_stall_attribution(SINCE, UNTIL, str(tmp_path), run=fake)
    assert seen["kw"]["timeout"] == 120, seen["kw"]
    assert seen["argv"][0] == "journalctl" and "tepna-capture" in seen["argv"], seen["argv"]


def test_the_sampler_file_read_NAMES_its_encoding(tmp_path):
    """`encoding="utf-8"` → `None` / dropped. The rows carry thread names and frame text, which are
    device-independent but locale-sensitive, and a wrong codec on this reader does not announce itself:
    a mis-decoded frame simply becomes a different `threads` key, so the night names the wrong holder.

    CPython resolves the default encoding in C, so no in-process patch reaches it; `-X
    warn_default_encoding -W error::EncodingWarning` is the supported lever and holds on a UTF-8 box and
    a C-locale one alike. Same two rules as the sibling in test_loss_audit.py: IN-PROCESS FIRST (mutmut
    selects a mutant's tests from coverage and a subprocess is invisible to the tracer), and NO `env=`
    (the child must inherit `MUTANT_UNDER_TEST`, or it runs the original function however the parent was
    mutated)."""
    import subprocess
    import sys

    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(), _row(stacks={"1": {"thread": "MainThread", "frames": ["nightqc.summarize:41"]}}))

    assert loss_audit.stall_rows(night)["rows"] == 2

    src = f"import loss_audit\ngot = loss_audit.stall_rows({night!r})\nassert got['rows'] == 2, got\n"
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    )
    assert r.returncode == 0, r.stderr[-600:]


def test_a_stack_that_landed_past_the_bar_is_tallied_APART_and_never_as_the_holder(tmp_path):
    """The defect this separates. A stall that holds the GIL leaves no tick inside itself, so the stack
    the sampler finally takes names where the main thread sat when the GIL came back. Folding that frame
    into `threads` publishes it as the frame that HELD the loop, which is the one reading a stall report
    must never offer."""
    night = str(tmp_path / "2026-12-07")
    _jsonl(night, _row(sampled_at_lag_ms=1536.5, threshold_ms=500.0, samples=1))
    got = loss_audit.stall_rows(night)
    assert got["threads"] == {}, "the late frame is not the holder"
    assert got["late_stack_threads"] == {"MainThread:nightqc.summarize:41": 1}, got
    assert got["rows_with_a_late_stack"] == 1, got
    assert got["rows_with_an_ungraded_stack"] == 0, "the row carries both fields, so it IS graded"


def test_the_LOOP_THREADS_frame_is_tallied_APART_from_every_other_threads(tmp_path):
    """API sweep, 2026-12-14, loss_audit.py `stall_rows`. `threads` counts each sampled thread once per
    row, so an idle executor weighs the same as the frame that held the loop. `loop_frames` counts
    only the thread the row names as the loop. A late stack joins neither tally. A row that names no
    loop thread, or names one with no frame, counts in `rows_without_a_loop_stack`."""
    both = {
        "1": {"thread": "MainThread", "frames": ["nightqc.summarize:41", "run:9"]},
        "2": {"thread": "asyncio_0", "frames": ["_worker:88"]},
    }
    night = str(tmp_path / "2026-12-07")
    _jsonl(
        night,
        _row(stacks=both, loop_thread="1"),
        _row(stacks=both, loop_thread="1"),
        _row(stacks=both),  # an older build wrote no loop thread
        _row(stacks=both, loop_thread="7"),  # a loop thread with no stack in the row
        _row(stacks={"1": {"thread": "MainThread", "frames": []}}, loop_thread="1"),
        _row(stacks=both, loop_thread="1", sampled_at_lag_ms=1536.5),  # late
        _row(stacks=both, loop_thread=["1"]),  # a hand-edited row: not a key, so no loop stack
    )
    got = loss_audit.stall_rows(night)
    assert got["loop_frames"] == {"nightqc.summarize:41": 2}, got
    assert got["rows_without_a_loop_stack"] == 4, got
    assert got["threads"] == {"MainThread:nightqc.summarize:41": 5, "asyncio_0:_worker:88": 5, "MainThread": 1}, got


def test_an_ABSENT_file_carries_the_loop_keys_as_null(tmp_path):
    got = loss_audit.stall_rows(str(tmp_path / "2026-12-07"))
    assert (got["loop_frames"], got["rows_without_a_loop_stack"]) == (None, None), got


def test_a_stack_exactly_ON_the_bar_still_names_the_holder(tmp_path):
    """Two missed ticks is the line, and the line itself belongs to the healthy side: the watch opens an
    episode on the first tick at or over the threshold, so one tick of slack is the normal case."""
    night = str(tmp_path / "2026-12-07")
    _jsonl(night, _row(sampled_at_lag_ms=700.0, threshold_ms=500.0))
    got = loss_audit.stall_rows(night)
    assert got["late_stack_bar_ms"] == 200.0, "two ticks of the sampler's own interval"
    assert got["threads"] == {"MainThread:nightqc.summarize:41": 1}, got
    assert got["late_stack_threads"] == {} and got["rows_with_a_late_stack"] == 0, got


def test_the_bar_comes_from_the_samplers_OWN_interval_and_never_a_literal(tmp_path):
    """One source for the tick. A faster sampler lowers the bar, so a bar typed here would keep the old
    number after a cadence change — and a bar read from THIS build would re-grade every older row."""
    assert loss_audit.LATE_STACK_BAR_MS == loss_audit.LATE_STACK_BAR_TICKS * stallsampler.SAMPLE_INTERVAL_S * 1000.0
    assert loss_audit.LATE_STACK_BAR_MS == 50.0, "the deployed interval of 0.025 s"
    assert loss_audit.LEGACY_INTERVAL_MS == 100.0, "the period of every row written before `interval_ms`"


def test_a_row_is_graded_against_ITS_OWN_period_and_an_older_row_against_the_LEGACY_one(tmp_path):
    """The whole point of `interval_ms`. A 100 ms lateness is four missed ticks at the 25 ms cadence and
    one tick at the 100 ms cadence, so the same gap reads late on a new row and on-time on an old one.
    Without this the cadence change would move 409 of the 845 rows on the box into `late_threads`."""
    night = str(tmp_path / "2026-12-11")
    fresh = _row(sampled_at_lag_ms=600.0, threshold_ms=500.0, interval_ms=25.0)
    older = _row(sampled_at_lag_ms=600.0, threshold_ms=500.0)
    _jsonl(night, fresh, older)
    got = loss_audit.stall_rows(night)
    assert got["rows_with_a_late_stack"] == 1, got
    assert got["late_stack_threads"] == {"MainThread:nightqc.summarize:41": 1}, got
    assert got["threads"] == {"MainThread:nightqc.summarize:41": 1}, got
    assert got["late_stack_bars_ms"] == [50.0, 200.0], "the night applied two bars"
    assert got["late_stack_bar_ms"] is None, "one number would name a bar half the rows never met"


def test_an_UNREADABLE_period_falls_back_to_the_legacy_one_and_never_to_this_build(tmp_path):
    """§∅ reads the other way here, because a bar is not a measurement: a row that cannot state its
    period came from a build older than the field, and that build's period is known."""
    for bad in (None, "25", True, 0, 0.0, -5.0, [25]):
        assert loss_audit.stack_bar_ms({"interval_ms": bad}) == 200.0, bad
    assert loss_audit.stack_bar_ms({}) == 200.0, "an absent field is the same older build"
    assert loss_audit.stack_bar_ms({"interval_ms": 25.0}) == 50.0
    assert loss_audit.stack_bar_ms({"interval_ms": 10}) == 20.0, "an int period reads too"
    # THE GUARD READS ZERO, never a round number near it. A bar of 2 ms is useless to an operator and
    # it is still the honest bar for a row that declares a 1 ms period, so the fallback must not eat a
    # period the sampler could really keep.
    assert loss_audit.stack_bar_ms({"interval_ms": 1.0}) == 2.0, "1 ms is a period, not an absence"
    assert loss_audit.stack_bar_ms({"interval_ms": 0.5}) == 1.0, "a sub-millisecond period reads too"


def test_a_night_whose_rows_are_ALL_UNGRADED_names_no_bar_at_all(tmp_path):
    """A bar applies to a row it graded. With nothing graded the list is empty and the single number is
    null — never this build's constant, which no row here met."""
    night = str(tmp_path / "2026-12-11")
    _jsonl(night, _row(sampled_at_lag_ms=None))
    got = loss_audit.stall_rows(night)
    assert got["rows_with_an_ungraded_stack"] == 1, got
    assert got["late_stack_bars_ms"] == [] and got["late_stack_bar_ms"] is None, got


def test_a_row_with_NO_sampled_lag_reads_UNGRADED_and_keeps_its_old_home(tmp_path):
    """§∅. The sampler added `sampled_at_lag_ms` after the build the box runs, so an older night cannot
    say when its stack landed. An unreadable grade is reduced coverage of the GRADING, not a measured
    discontinuity, so the stack stays in `threads` and the count says how much of it carries no grade.
    Two rows, so a mutant that writes the count instead of adding to it reads one."""
    night = str(tmp_path / "2026-09-25")
    r = _row()
    r.pop("sampled_at_lag_ms", None)
    _jsonl(night, r, dict(r))
    got = loss_audit.stall_rows(night)
    assert got["rows_with_an_ungraded_stack"] == 2, got
    assert got["threads"] == {"MainThread:nightqc.summarize:41": 2}, got
    assert got["late_stack_threads"] == {} and got["rows_with_a_late_stack"] == 0, got


def test_a_row_whose_sampled_lag_is_a_BOOLEAN_reads_UNGRADED(tmp_path):
    """A bool is an int in Python, so `true` would read as a lateness of one millisecond and grade the
    row healthy. The file comes off disk, where a torn or foreign row is already expected."""
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _row(sampled_at_lag_ms=True), _row(threshold_ms=False))
    got = loss_audit.stall_rows(night)
    assert got["rows_with_an_ungraded_stack"] == 2, got
    assert got["threads"] == {"MainThread:nightqc.summarize:41": 2}, got


def test_a_LATE_row_with_no_stack_counts_in_BOTH_censuses_and_in_neither_tally(tmp_path):
    """The two readings are independent: lateness comes off the lag fields and the stack census off
    `stacks`. A late row with nothing to name still says the sampler was blind. Two of each, so a
    mutant that assigns a count rather than adding to it reads one."""
    night = str(tmp_path / "2026-12-07")
    _jsonl(
        night,
        _row(stacks=None, sampled_at_lag_ms=2000.0, threshold_ms=500.0),
        _row(stacks={}, sampled_at_lag_ms=2000.0, threshold_ms=500.0),
    )
    got = loss_audit.stall_rows(night)
    assert got["rows_without_stacks"] == 2 and got["rows_with_a_late_stack"] == 2, got
    assert got["threads"] == {} and got["late_stack_threads"] == {}, got


def test_one_night_of_MIXED_rows_splits_into_three_named_populations(tmp_path):
    """The arithmetic a reader checks: every row lands in exactly one grade, and the graded late set is
    the only one kept out of `threads`."""
    night = str(tmp_path / "2026-12-07")
    ungraded = _row()
    ungraded.pop("sampled_at_lag_ms", None)
    _jsonl(
        night,
        _row(sampled_at_lag_ms=540.0, threshold_ms=500.0),
        _row(sampled_at_lag_ms=1536.5, threshold_ms=500.0),
        ungraded,
    )
    got = loss_audit.stall_rows(night)
    assert got["rows"] == 3, got
    assert got["rows_with_a_late_stack"] == 1 and got["rows_with_an_ungraded_stack"] == 1, got
    assert got["threads"] == {"MainThread:nightqc.summarize:41": 2}, "the healthy one and the ungraded"
    assert got["late_stack_threads"] == {"MainThread:nightqc.summarize:41": 1}, got


# ── a field no row measured is None: API sweep, 2026-12-13, loss_audit.stall_rows ──────────────────


def _without(key, **kw):
    r = _row(**kw)
    r.pop(key)
    return r


def test_rows_that_carry_NO_readable_lag_publish_no_worst_lag_never_a_calm_zero(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _without("lag_ms"), _row(lag_ms="slow"), _row(lag_ms=None))
    got = loss_audit.stall_rows(night)
    assert got["rows"] == 3 and got["worst_lag_ms"] is None, got


def test_the_worst_lag_reads_only_the_rows_that_carry_one(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _without("lag_ms"), _row(lag_ms=40.04), _row(lag_ms=12.0))
    assert loss_audit.stall_rows(night)["worst_lag_ms"] == 40.0


def test_rows_that_ALL_lack_a_drop_count_publish_no_drop_count(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _without("dropped_before"), _row(dropped_before=None), _row(dropped_before="3"))
    got = loss_audit.stall_rows(night)
    assert got["rows"] == 3 and got["dropped_past_cap"] is None, got


def test_the_drop_count_is_the_LARGEST_count_a_row_carries(tmp_path):
    night = str(tmp_path / "2026-09-25")
    _jsonl(night, _without("dropped_before"), _row(dropped_before=5), _row(dropped_before=2))
    assert loss_audit.stall_rows(night)["dropped_past_cap"] == 5
