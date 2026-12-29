# tepna-capture — tests/test_stallsampler.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The stall sampler, driven by an injected clock so no test waits on a real stall."""

import re
import threading

import pytest
import stallsampler as ss

_THR = 500.0


def _s(**kw):
    return ss.StallSampler(**kw)


# ── thread_stacks: it names the work, and never borrows a name ───────────────────────────────────


def test_the_samplers_OWN_thread_is_excluded_so_it_does_not_name_itself():
    """Without the exclusion the sampler appears in every sample, at the top of the stack, as the
    deepest frame — so the one thread that is certainly NOT holding the loop reads as the holder."""
    mine = threading.get_ident()
    assert str(mine) in ss.thread_stacks()
    assert str(mine) not in ss.thread_stacks(exclude_ident=mine)


def test_a_thread_with_no_threading_object_reports_a_NULL_NAME_not_a_borrowed_one(monkeypatch):
    """§∅. A raw thread from a C extension has no `threading.Thread`, and it is exactly the holder that
    a nearest-match or a default name would hide. The frames still have to arrive: the stack is the
    finding, and the name is a convenience."""
    frame = ss._sys._getframe()
    monkeypatch.setattr(ss._sys, "_current_frames", lambda: {424242: frame})
    out = ss.thread_stacks()
    assert out["424242"]["thread"] is None
    assert out["424242"]["frames"], "a nameless thread must still report its stack"


def test_the_frames_of_ANOTHER_thread_are_INNERMOST_FIRST_and_the_limit_keeps_THAT_end():
    """The production shape: the sampler runs in its own thread and reads the WORKERS. The job's own
    call is the innermost frame, so the limit has to keep that end — a limit taken from the outer end
    returns `Thread._bootstrap` and `run` for every worker alike, which is the same answer for every
    stall and therefore no answer."""
    parked = threading.Event()
    release = threading.Event()

    def the_job_that_held_the_loop():
        parked.set()
        release.wait(5)

    def the_poller_that_called_it():
        the_job_that_held_the_loop()

    t = threading.Thread(target=the_poller_that_called_it, name="loss_poller")
    t.start()
    try:
        assert parked.wait(5), "the worker never parked, so there is nothing to sample"

        def frames_at(limit):
            out = ss.thread_stacks(limit=limit, exclude_ident=threading.get_ident())
            rows = [v for v in out.values() if v["thread"] == "loss_poller"]
            assert len(rows) == 1, out
            return rows[0]["frames"]

        names = [f.split(" (")[0] for f in frames_at(4)]
        assert names.index("the_job_that_held_the_loop") < names.index("the_poller_that_called_it"), names
        assert names[0] == "wait", f"the innermost frame is the park the worker is sitting in: {names}"
        # ⚠️ THE PROPERTY, stated as the pair: at limit 1 the OUTER end is what gets dropped. Had the
        # slice taken the outer end instead, this one frame would be `_bootstrap` for every worker in the
        # process — identical for a stalled thread and an idle one.
        assert frames_at(1) == [frames_at(4)[0]]
        assert "the_poller_that_called_it" not in [f.split(" (")[0] for f in frames_at(1)]
    finally:
        release.set()
        t.join(5)


def test_a_sample_with_NOTHING_LEFT_after_the_exclusion_is_NULL_with_a_REASON(monkeypatch):
    """§∅, and the single-threaded case is how it was found: the sampler excludes itself, so in a
    process with no other thread the stacks come back empty. An empty object there reads as "every
    thread was idle", which is the one thing a 16 s freeze was not.

    ⚠️ THE EMPTY SAMPLE IS INJECTED, not produced by running alone. This test passed by accident on its
    own and failed inside the suite, where other tests leave threads alive — a test whose subject is an
    empty collection must BUILD the empty collection."""
    monkeypatch.setattr(ss, "thread_stacks", lambda *a, **k: {})
    s = _s()
    s.tick(100.6, 100.0)
    row = s.tick(100.7, 100.65)
    assert row["stacks"] is None
    assert row["stacks_reason"] == "only-the-sampler-thread-was-running"
    assert row["lag_ms"] == 600.0, "the duration still stands — reduced coverage annotates, it does not refuse"


def test_a_sample_that_DID_name_a_thread_carries_a_NULL_reason(monkeypatch):
    monkeypatch.setattr(ss, "thread_stacks", lambda *a, **k: {"7": {"thread": "qc_poller", "frames": ["f (x.py:1)"]}})
    s = _s()
    s.tick(100.6, 100.0)
    row = s.tick(100.7, 100.65)
    assert row["stacks"] == {"7": {"thread": "qc_poller", "frames": ["f (x.py:1)"]}}
    assert row["stacks_reason"] is None


# ── tick: the episode machine ────────────────────────────────────────────────────────────────────


def test_no_heartbeat_yet_is_NOT_a_stall():
    """Before the loop's first tick there is no lag to compute. Treating `None` as 0 would make
    `now - 0` an epoch-sized lag and open an episode on every daemon start."""
    assert _s().tick(100.0, None) is None


def test_a_lag_under_the_threshold_writes_NOTHING_and_opens_no_episode():
    s = _s()
    assert s.tick(100.4, 100.0) is None
    assert s._open is None
    assert s.rows_written == 0


def test_the_row_arrives_when_the_episode_ENDS_because_that_is_when_its_DURATION_is_known():
    """The stall's length is only known once the loop runs again. Writing at detection would report the
    threshold (500 ms) for a 16 s freeze — the figure that made this brief necessary."""
    s = _s()
    assert s.tick(100.6, 100.0) is None, "detection alone must not write a row"
    assert s.tick(116.0, 100.0) is None, "still stalled: one episode, not one row per sample"
    row = s.tick(116.1, 116.05)
    assert row is not None
    assert row["schema"] == "tepna.stall/1"
    assert row["lag_ms"] == 16000.0, "the WORST lag seen, not the one that crossed the threshold"
    assert row["sampled_at_lag_ms"] == 600.0, "and the lag the stacks were taken at, stated apart"
    assert row["samples"] == 2
    assert row["threshold_ms"] == _THR
    assert row["samples"] == 2


def test_the_stacks_are_sampled_at_the_START_of_the_episode_not_at_its_end(monkeypatch):
    """By the time the loop runs again the holder has returned. A sample taken at the end would be the
    stack of whatever runs next, presented as the cause."""
    calls = []
    monkeypatch.setattr(ss, "thread_stacks", lambda *a, **k: calls.append(1) or {"1": {"thread": "t"}})
    s = _s()
    s.tick(100.6, 100.0)
    s.tick(101.0, 100.0)
    s.tick(101.1, 101.05)
    assert len(calls) == 1, f"sampled {len(calls)} time(s); the episode opens once"


def test_a_LATER_SMALLER_lag_does_not_lower_the_reported_duration():
    """`max`, in the direction that matters: the samples inside one episode are not monotonic, because
    the heartbeat can advance partway through a multi-stage freeze."""
    s = _s()
    s.tick(102.0, 100.0)
    s.tick(100.7, 100.0)
    row = s.tick(102.1, 102.05)
    assert row["lag_ms"] == 2000.0, row


def test_the_wall_clock_stamp_is_FLOATING_CIVIL_TIME_and_the_caller_may_supply_it():
    """Clock Contract §2 form 3: components as written, no zone, so a reader rebuilds the stamp with
    `offsetMin = null` rather than against the box's zone at read time."""
    s = _s()
    s.tick(100.6, 100.0, wall="2026-10-12T23:41:07")
    row = s.tick(100.7, 100.65)
    assert row["at"] == "2026-10-12T23:41:07"


def test_without_a_supplied_stamp_it_takes_one_ITSELF_rather_than_leaving_the_row_undated():
    s = _s()
    s.tick(100.6, 100.0)
    row = s.tick(100.7, 100.65)
    assert row["at"] and row["at"].count(":") == 2, row["at"]


def test_past_the_cap_it_STOPS_WRITING_and_the_count_of_what_it_dropped_RIDES_THE_NEXT_ROW():
    """A stall storm must not fill the disk the recordings live on. It must not go quiet either: a
    sampler silenced by its own limit would otherwise read exactly like a night with no stalls."""
    s = _s(max_rows=2)
    rows = []
    for k in range(5):
        t = 100.0 + k * 10
        s.tick(t + 0.6, t)
        r = s.tick(t + 0.7, t + 0.65)
        if r is not None:
            rows.append(r)
    assert len(rows) == 2, "the cap is a cap"
    assert rows[1]["capped"] is True, "the row that reaches the cap says so"
    assert rows[0]["capped"] is False
    assert s.rows_dropped == 3
    assert s.rows_written == 2


def test_the_end_of_an_episode_that_was_never_opened_is_not_a_row():
    """The ordinary case, and it runs ten times a second all night: no stall, nothing to close."""
    s = _s()
    s.rows_written = 0
    assert s.tick(100.1, 100.0) is None


# ── run: the watchdog body ───────────────────────────────────────────────────────────────────────


def _driver(seq):
    """A clock that walks `seq` of (now, heartbeat) and then stops."""
    state = {"i": 0}

    def now():
        return seq[min(state["i"], len(seq) - 1)][0]

    def heartbeat():
        return seq[min(state["i"], len(seq) - 1)][1]

    def sleep(_s):
        state["i"] += 1

    def stop():
        return state["i"] >= len(seq)

    return now, heartbeat, sleep, stop


def test_run_appends_one_row_per_episode_and_keeps_watching_after_it():
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65), (110.6, 110.0), (110.7, 110.65)])
    s = _s()
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert len(rows) == 2
    assert s.rows_written == 2


def test_EPISODES_count_each_stall_once_however_many_samples_it_spans():
    """API sweep, 2026-12-14 (the stall census): the shutdown line had no denominator. Two stalls, the
    first sampled twice, are two episodes."""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.0), (100.8, 100.75), (110.6, 110.0), (110.7, 110.65)])
    s = _s()
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert (s.episodes, s.rows_written, len(rows)) == (2, 2, 2)


def test_a_row_the_sink_keeps_in_the_JOURNAL_ONLY_is_counted_apart_and_any_other_return_is_filed():
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65), (110.6, 110.0), (110.7, 110.65), (120.6, 120.0)])
    answers = iter([False, None, False])  # the third is the shutdown flush of the open episode
    s = _s()
    s.run(hb, lambda _row: next(answers), stop, interval_s=0, now=now, sleep=sleep)
    assert (s.episodes, s.rows_written, s.rows_unfiled) == (3, 3, 2)


def test_TWO_journal_only_rows_inside_the_watch_count_TWO_and_the_flush_adds_a_third():
    """Each journal-only row inside the watch adds one. A count that reset to 1 would read 2 here."""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65), (110.6, 110.0), (110.7, 110.65), (120.6, 120.0)])
    s = _s()
    s.run(hb, lambda _row: False, stop, interval_s=0, now=now, sleep=sleep)
    assert (s.episodes, s.rows_written, s.rows_unfiled) == (3, 3, 3)


def test_a_sink_that_answers_TRUE_files_every_row():
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65), (110.6, 110.0)])
    s = _s()
    s.run(hb, lambda _row: True, stop, interval_s=0, now=now, sleep=sleep)
    assert (s.episodes, s.rows_written, s.rows_unfiled) == (2, 2, 0)


def test_a_stall_still_OPEN_at_SHUTDOWN_is_PUBLISHED_and_says_it_was_TRUNCATED():
    """An episode ends when the lag falls back, and `run` used to leave through its own `while` with
    `self._open` still holding one. So a stall open at SIGTERM sat in no row and in no counter, while
    the shutdown line reported written, dropped and errors as a clean stop. A freeze is exactly when
    an operator stops the daemon, so that lost the episode they stopped to capture."""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.0)])
    s = _s()
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert len(rows) == 1, rows
    assert rows[0]["truncated"] is True
    assert rows[0]["lag_ms"] == 700.0, "the worst lag SAMPLED, which is a floor under the real one"
    assert rows[0]["samples"] == 2
    assert s.rows_written == 1


def test_a_row_from_an_episode_that_ENDED_says_truncated_FALSE():
    """The field is on every row, so a reader never has to infer completeness from its absence."""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65)])
    s = _s()
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert [r["truncated"] for r in rows] == [False]


def test_the_SHUTDOWN_FLUSH_past_the_CAP_becomes_the_ONE_CLOSING_ROW():
    """WXT-13 (Shrike 847 S3): past the cap the shutdown flush wrote nothing, so a SIGTERM during a
    freeze lost the one episode the operator stopped to capture. The episode now reaches the file as
    the closing row, and the file grows by that one row only."""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65), (110.6, 110.0)])
    s = _s(max_rows=1)
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert [(r["truncated"], r["closes_cap"]) for r in rows] == [(False, False), (True, True)]
    assert rows[0]["capped"] is True
    assert rows[1]["dropped_before"] == 0
    assert (s.rows_written, s.rows_dropped) == (2, 0)


def test_a_FAILING_SINK_on_the_SHUTDOWN_FLUSH_is_counted_and_RAISES_NOTHING():
    """The flush runs while the daemon is going down. An instrument that raises there turns a clean
    stop into a traceback, so it counts the failure the same way the watch does.

    ⚠️ THE COUNT MUST ADD, and a flush-only run cannot see the difference: starting from zero, a
    counter that is ASSIGNED 1 and one that is INCREMENTED to 1 read the same. So this drives ONE
    episode that fails inside the loop and a SECOND still open at shutdown — an assignment would
    erase the loop's error and the shutdown line would under-report the night. (`mutate-diff`
    survivor on #6199: `self.errors += 1` to `self.errors = 1` in `_flush_open`.)"""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65), (110.6, 110.0), (110.7, 110.0)])
    s = _s()

    def sink(_row):
        raise OSError("read-only filesystem")

    s.run(hb, sink, stop, interval_s=0, now=now, sleep=sleep)
    assert s.errors == 2, "the loop counted one and the flush ADDED the second"
    assert s.rows_written == 2, "both rows were produced; the SINK is what failed"


def test_run_with_stop_ALREADY_SET_samples_nothing():
    """The shutdown race: the watchdog starts as the daemon is stopping. Branch coverage of the loop's
    own condition, and a sampler that writes a row during teardown writes it to a closed night.

    🔴 THE SLEEP RAISES, AND THAT IS THE ASSERTION. `rows == []` alone is also true of a body that ran
    and produced no row, so this test could not tell "never sampled" from "sampled nothing" — and under
    the mutation gate an inverted loop condition HUNG here instead of dying, because `stop()` answers
    True forever and a no-op sleep advances nothing. The gate reported it UNDECIDED twice on #3654
    (runs 39182747495 and 39184063166, `stallsampler.xǁStallSamplerǁrun__mutmut_1`), which is unmeasured
    rather than killed. `sleep` is the one call outside the loop's `except`, so raising there turns an
    unbounded loop into an immediate failure and states what the test name claims."""
    s = _s()
    rows = []

    def _sleep(_s):
        raise AssertionError("the loop body ran: a watchdog starting into a stopped daemon samples nothing")

    s.run(lambda: 100.0, rows.append, lambda: True, interval_s=0, now=lambda: 101.0, sleep=_sleep)
    assert rows == []


def test_a_FAILING_SINK_is_counted_and_the_watch_SURVIVES_it():
    """⚠️ The capture is recording a night. An instrument that takes the daemon down costs more than the
    diagnosis is worth — so the failure becomes a counter the caller logs, never a raised exception."""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65), (110.6, 110.0), (110.7, 110.65)])
    s = _s()

    def sink(_row):
        raise OSError("read-only filesystem")

    s.run(hb, sink, stop, interval_s=0, now=now, sleep=sleep)
    assert s.errors == 2, "both episodes failed to write, and both were counted"
    assert s.rows_written == 2, "the rows were produced; the SINK is what failed"


def test_a_FAILING_SAMPLE_is_counted_too_and_does_not_end_the_watch(monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("frames unavailable")

    monkeypatch.setattr(ss, "thread_stacks", boom)
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65)])
    s = _s()
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert s.errors == 1
    assert [(r["lag_ms"], r["stacks"], r["stacks_reason"]) for r in rows] == [
        (600.0, None, "the stack sample raised RuntimeError")
    ]


def test_a_FAILING_SAMPLE_counts_ONE_stall_ONCE_however_long_it_lasts(monkeypatch):
    """Tern #23630, S3. The count went up before the sample, and a sample that raised left no open
    episode. So each tick of one stall opened one more: 20 for 1."""

    def boom(*_a, **_k):
        raise RuntimeError("frames unavailable")

    monkeypatch.setattr(ss, "thread_stacks", boom)
    now, hb, sleep, stop = _driver([(100.6 + k / 10, 100.0) for k in range(20)] + [(102.7, 102.65)])
    s = _s()
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert (s.episodes, s.errors, len(rows)) == (1, 1, 1)
    assert rows[0]["samples"] == 20 and rows[0]["lag_ms"] == 2500.0
    now, hb, sleep, stop = _driver(_stalls([600]))
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert (s.episodes, s.errors, len(rows)) == (2, 2, 2), "the count ADDS"


def test_the_threshold_is_the_BRIEFS_figure_and_is_not_the_stall_COUNTERS_figure():
    """`capture._LOOP_LAG_STALL_MS` is 100 ms and stays there. If someone unified them, either the
    counter would stop counting the cadence of lag or every 100 ms hiccup would walk every thread's
    stack — and the comment in each file would still claim the other thing."""
    assert ss.THRESHOLD_MS == _THR
    capture_stall_ms = 100.0
    assert ss.THRESHOLD_MS > capture_stall_ms


def test_the_defaults_are_the_documented_ones():
    s = _s()
    assert (s.threshold_ms, s.max_rows, s.limit) == (ss.THRESHOLD_MS, ss.MAX_ROWS, ss.TOP_FRAMES)
    assert (ss.SAMPLE_INTERVAL_S, ss.TOP_FRAMES, ss.MAX_ROWS) == (0.025, 6, 200)
    assert (s.interval_ms, s.fault_every) == (25.0, 4), "the row states the period the thread keeps"


def test_pytest_is_imported_for_a_reason():
    with pytest.raises(TypeError):
        ss.StallSampler(bogus_kwarg=1)


# ── LoopBeat and the journal line ────────────────────────────────────────────────────────────────


def test_the_beat_is_NONE_until_the_loop_touches_it_and_that_is_not_a_stall():
    beat = ss.LoopBeat()
    assert beat.mono is None
    assert _s().tick(100.0, beat.mono) is None
    beat.touch(99.9)
    assert beat.mono == 99.9


def test_the_beat_PERIOD_sits_far_under_the_THRESHOLD_so_a_healthy_tick_is_never_a_stall():
    """The pair that cannot be tuned alone. The watchdog computes the lag against the last beat, so an
    ordinary tick already reads as one beat period of lag. At a period of half the threshold, every
    healthy tick would open an episode and the file would fill with rows naming nothing."""
    assert ss.BEAT_INTERVAL_S * 1000.0 * 4 <= ss.THRESHOLD_MS
    assert ss.BEAT_INTERVAL_S == 0.05


def test_the_journal_line_names_each_thread_and_its_INNERMOST_frame():
    row = {
        "stacks": {
            "7": {"thread": "qc_poller", "frames": ["newest_data_mtime (nightqc.py:88)", "qc_poller (capture.py:1)"]},
            "9": {"thread": None, "frames": []},
        }
    }
    line = ss.thread_names(row)
    assert "qc_poller:newest_data_mtime (nightqc.py:88)" in line
    assert "None:no frames" in line, line


def test_a_row_with_NO_stacks_puts_its_REASON_in_the_journal_line_not_an_empty_string():
    """§∅ at the presentation layer. A line that trails off after "threads:" reads as a formatting bug
    rather than as the finding."""
    assert ss.thread_names({"stacks": None, "stacks_reason": "only-the-sampler-thread-was-running"}) == (
        "only-the-sampler-thread-was-running"
    )
    assert ss.thread_names({}) == "stacks absent, no reason recorded"


# ── What a single-threaded test process cannot see ──────────────────────────────────────────────
#
# The mutation gate reported 23 survivors over this module on #3654, and most of them share one
# cause: **pytest runs single-threaded, so the sampler is the only live thread.** `thread_stacks`
# then excludes the only ident it finds, the loop body never runs, and neither `limit` nor
# `exclude_ident` is observable. Every argument at the `thread_stacks` call site was therefore free
# to change. The tests below park a real second thread, which is the production shape anyway: the
# sampler reads the WORKERS.
#
# The rest of the survivors sat on `round(lag_ms, 1)`. Every assertion in the file used a lag whose
# three roundings agree (16000.0 rounds to itself at 0, 1 and 2 places), so the precision was free
# too. 612.34 ms and 756.78 ms disagree at all three.


def test_an_EXCLUDED_ident_is_SKIPPED_and_the_threads_after_it_still_report(monkeypatch):
    """`continue`, not `break`. The sampler's own ident can arrive anywhere in the frame dict, and a
    `break` there drops every thread enumerated after it — which, on the box, is most of the capture."""
    frame = ss._sys._getframe()
    mine = threading.get_ident()
    monkeypatch.setattr(ss._sys, "_current_frames", lambda: {mine: frame, 424242: frame})
    out = ss.thread_stacks(exclude_ident=mine)
    assert str(mine) not in out
    assert "424242" in out, "the exclusion skips one thread; it does not end the enumeration"


def test_a_FRAME_NAMES_ITS_FILE_BY_BASENAME_so_the_line_stays_readable(monkeypatch):
    """The frame string is `name (file:line)`, and `file` is the basename. The full path makes the
    journal line unreadable at the width a stall report is read in, and the directory alone names no
    file at all."""
    frame = ss._sys._getframe()
    monkeypatch.setattr(ss._sys, "_current_frames", lambda: {424242: frame})
    frames = ss.thread_stacks()["424242"]["frames"]
    assert frames, "the fixture frame must report"
    for f in frames:
        assert "/" not in f, f"a path, not a basename: {f}"
        assert ".py:" in f, f"neither a file nor a line: {f}"


def test_a_SYNTHETIC_filename_with_NO_directory_still_renders(monkeypatch):
    """A frame compiled from a string carries a filename like `<probe>`, with no separator in it at
    all. Splitting such a name and then indexing FORWARD raises `IndexError`, which would take the
    sample down over a frame the sampler merely passed through."""
    code = compile("import sys as _s; CAUGHT['f'] = _s._getframe()", "<probe>", "exec")
    caught: dict = {}
    exec(code, {"CAUGHT": caught})  # noqa: S102 — a frame with a known synthetic filename, by construction
    monkeypatch.setattr(ss._sys, "_current_frames", lambda: {424242: caught["f"]})
    frames = ss.thread_stacks()["424242"]["frames"]
    assert any("<probe>:" in f for f in frames), frames


def _parked_thread():
    """A live second thread, parked, so `thread_stacks` has something to return. Returns
    `(thread, release)`; the caller sets `release` and joins."""
    parked = threading.Event()
    release = threading.Event()

    def the_worker_the_sampler_reads():
        parked.set()
        release.wait(5)

    t = threading.Thread(target=the_worker_the_sampler_reads, name="parked_worker")
    t.start()
    assert parked.wait(5), "the worker never parked, so there is nothing to sample"
    return t, release


def test_the_EPISODES_stacks_EXCLUDE_the_samplers_own_thread_and_HONOUR_the_limit():
    """The call site, measured with a second thread alive. With only one thread in the process the
    exclusion and the limit are both unobservable, so both arguments were free to change: dropping
    the exclusion puts the sampler at the top of its own report, and dropping the limit returns every
    frame of every worker."""
    t, release = _parked_thread()
    try:
        s = _s(limit=2)
        assert s.tick(100.6, 100.0) is None
        row = s.tick(100.7, 100.65)
        assert row is not None
        stacks = row["stacks"]
        assert stacks, "a parked worker was alive, so the sample is not empty"
        assert row["stacks_reason"] is None
        assert str(threading.get_ident()) not in stacks, "the sampler named itself as the holder"
        worker = [v for v in stacks.values() if v["thread"] == "parked_worker"]
        assert len(worker) == 1, stacks
        assert len(worker[0]["frames"]) == 2, f"limit=2 was not applied: {worker[0]['frames']}"
    finally:
        release.set()
        t.join(5)


def test_the_LAG_KEEPS_ONE_DECIMAL_at_the_moment_the_episode_OPENS():
    """0.1 ms, because the threshold is 500 ms and the figure is read beside it. A whole millisecond
    is coarse enough to hide the difference between two samples of one freeze, and two decimals
    reports the float's own noise as a measurement."""
    s = _s()
    assert s.tick(100.61234, 100.0) is None
    row = s.tick(100.7, 100.65)
    assert row is not None
    assert row["sampled_at_lag_ms"] == 612.3, row["sampled_at_lag_ms"]
    assert row["lag_ms"] == 612.3, row["lag_ms"]


def test_the_RUNNING_MAX_keeps_the_same_ONE_DECIMAL_as_the_opening_sample():
    """The second sample of an episode goes through `max`, on its own line, with its own rounding.
    The two have to agree, or one episode reports its duration to a different precision depending on
    which of its samples happened to be the worst."""
    s = _s()
    assert s.tick(100.61234, 100.0) is None
    assert s.tick(100.75678, 100.0) is None
    row = s.tick(100.8, 100.75)
    assert row is not None
    assert row["samples"] == 2
    assert row["sampled_at_lag_ms"] == 612.3, "the opening sample is reported apart, and unchanged"
    assert row["lag_ms"] == 756.8, row["lag_ms"]


def test_a_lag_EXACTLY_AT_the_threshold_IS_a_stall():
    """`>=`. The threshold is the documented figure, so the sample that reads exactly 500 ms is the
    first stall rather than the last healthy tick — and at a 50 ms beat the equal case is reachable."""
    s = _s()
    assert s.tick(100.5, 100.0) is None, "detection opens the episode and writes nothing yet"
    row = s.tick(100.6, 100.55)
    assert row is not None, "a lag equal to the threshold must open an episode"
    assert row["lag_ms"] == 500.0


def test_run_hands_the_SINK_the_row_itself_and_SLEEPS_the_interval_it_was_given():
    """Both arguments `run` passes on. A sink called with `None` still appends, so counting the
    appends says nothing about what arrived; a sleep called with `None` blocks forever on the box and
    returns instantly against a stub."""
    now, hb, sleep, stop = _driver([(100.6, 100.0), (100.7, 100.65)])
    naps = []

    def _sleep(seconds):
        naps.append(seconds)
        sleep(seconds)

    s = _s()
    rows = []
    s.run(hb, rows.append, stop, interval_s=0.25, now=now, sleep=_sleep)
    assert len(rows) == 1
    assert rows[0] is not None and rows[0]["schema"] == "tepna.stall/1", rows
    assert naps, "the watch never slept, so it never yielded the box"
    assert set(naps) == {0.25}, f"the interval it was given, every time: {naps}"


# ── Three values the suite READ AROUND rather than read ─────────────────────────────────────────
#
# The gate's second pass kept six survivors that have nothing to do with threads. A `count(":") == 2`
# stamp check, an `in line` substring check and an assertion on the sampler's own attribute each leave
# the value they are about free. The three below read the value itself.


def test_the_SELF_TAKEN_stamp_has_the_SAME_SHAPE_as_a_SUPPLIED_one():
    """`count(":") == 2` holds for `XX2026-10-18T21:30:00XX`, for `18-10-18t21:30:00` and for
    `2026-30-10/18/26T21:30:00` alike. The shape is the contract — Clock Contract §2 form 3, a
    four-digit year and no zone — so the test reads the shape."""
    s = _s()
    s.tick(100.6, 100.0)
    row = s.tick(100.7, 100.65)
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}", row["at"]), row["at"]


def test_the_JOURNAL_LINE_separates_its_threads_with_a_COMMA_AND_A_SPACE():
    """It is one line in a journal, so the separator carries the whole readability claim. A substring
    check passes while the names run together or carry marker text between them."""
    row = {"stacks": {"7": {"thread": "b", "frames": ["f2"]}, "9": {"thread": "a", "frames": ["f1"]}}}
    assert ss.thread_names(row) == "a:f1, b:f2"


def test_the_DROPPED_COUNT_rides_the_ROW_under_the_name_a_READER_looks_up():
    """`rows_dropped` is the sampler's own attribute, and the row is what reaches the journal. A row
    that spells the key `DROPPED_BEFORE` carries the number nowhere a reader will find it."""
    s = _s(max_rows=1)
    s.tick(100.6, 100.0)
    row = s.tick(100.7, 100.65)
    assert row["dropped_before"] == 0
    s.tick(110.6, 110.0)
    assert s.tick(110.7, 110.65) is None, "past the cap, so no row"
    assert s.rows_dropped == 1


# ── the tick cadence: the row states it, and the counters keep their own ─────────────────────────


def _counting_faults():
    """A counter reader that records every call, so a test can count the reads a run paid for."""
    calls: list[int] = []

    def read():
        calls.append(len(calls) + 1)
        return {"majflt": len(calls), "swap_kb": None, "reason": None}

    return calls, read


def test_the_PERIOD_takes_A_CONFIG_STRING_the_way_the_threshold_does():
    """`threshold_ms` reads through `float` for this reason: a value out of a config file arrives as a
    string, and a row that then stated a string period would break every consumer that subtracts it."""
    s = _s(interval_s="0.025", fault_every="4")
    assert (s.interval_ms, s.fault_every) == (25.0, 4), (s.interval_ms, s.fault_every)
    assert _s(fault_every=4.9).fault_every == 4, "a count is whole ticks, never a fraction of one"


def test_the_ROWS_PERIOD_HOLDS_A_MICROSECOND_and_carries_no_float_noise():
    """0.05 s times 1000 is 50.00000000000001 in binary floating point, and a row stating that reads as
    a period no build ever kept. Three decimals of a millisecond is the contract, so a thousandth of a
    millisecond survives the conversion and the noise does not."""
    assert ss.period_ms(0.05) == 50.0, ss.period_ms(0.05)
    assert ss.period_ms(1.0 / 3000.0) == 0.333, "a microsecond reads; the digits past it do not"
    assert _s(interval_s=0.05).interval_ms == 50.0


def test_the_ROW_STATES_THE_PERIOD_that_produced_it():
    """`samples` means nothing without the period. A consumer that grades a stack's lateness against
    its OWN build's cadence re-grades every older row the day the cadence moves, so the row carries
    the period instead of the reader guessing it."""
    s = _s()
    assert s.tick(1.0, 0.0) is None
    row = s.tick(1.0, 1.0)
    assert row is not None and row["interval_ms"] == 25.0, row
    assert row["interval_ms"] == ss.SAMPLE_INTERVAL_S * 1000.0, "one source for the period"


def test_the_ROW_NAMES_THE_LOOP_THREAD_its_caller_named_and_null_when_none_was():
    """API sweep, 2026-12-14, loss_audit.py `stall_rows`. A row samples every live thread, so the
    reader needs the key of the thread that ran the loop to tell the holder from an idle executor."""
    named = _s(loop_ident=4242)
    assert named.tick(1.0, 0.0) is None
    row = named.tick(1.0, 1.0)
    assert row is not None and row["loop_thread"] == "4242", row
    unnamed = _s()
    assert unnamed.tick(1.0, 0.0) is None
    row = unnamed.tick(1.0, 1.0)
    assert row is not None and row["loop_thread"] is None, "nobody named it, so it stays null"


def test_run_states_the_interval_it_SLEEPS_and_never_the_modules_default():
    """A caller may state its own period, and the rows must then say what the thread kept. A row that
    claimed the module default after that would send every consumer the wrong bar."""
    s = _s()
    rows: list = []
    now, hb, sleep, stop = _driver([(1.0, 0.0), (1.0, 1.0)])
    s.run(hb, rows.append, stop, interval_s=0.05, now=now, sleep=sleep)
    assert s.interval_ms == 50.0, "the period the thread slept"
    assert rows and rows[0]["interval_ms"] == 50.0, rows


def test_the_counters_READ_ONCE_PER_FAULT_EVERY_TICKS_and_not_on_every_tick():
    """A 25 ms tick that read two `/proc` files every pass would spend 2.4 ms a second on them. The
    read holds 10 a second, which is the cadence the 100 ms build kept, so the blind interval the
    fault fields bracket keeps its old width."""
    calls, read = _counting_faults()
    s = _s(faults=read)
    read_on = []
    for i in range(1, 13):
        before = len(calls)
        assert s.tick(1.0, 1.0) is None, "every tick here sits under the bar"
        if len(calls) > before:
            read_on.append(i)
    assert read_on == [1, 5, 9], "the POSITIONS, so a wrong countdown cannot pass on a right total"
    assert len(calls) == 3, calls


def test_an_OVER_BAR_tick_and_an_OPEN_EPISODE_read_the_counters_OFF_SCHEDULE():
    """`faults_open` and `faults_close` are the episode's own brackets. A skipped read at either end
    prices an interval the episode never covered, so the schedule does not govern those two ticks."""
    calls, read = _counting_faults()
    s = _s(faults=read)
    assert s.tick(1.0, 1.0) is None, "tick 1 reads on schedule"
    assert len(calls) == 1, calls
    assert s.tick(1.0, 1.0) is None, "tick 2 skips"
    assert len(calls) == 1, "the schedule holds three ticks off"
    assert s.tick(2.0, 1.0) is None, "tick 3 is over the bar, so it reads and opens"
    assert len(calls) == 2, calls
    row = s.tick(2.0, 2.0)
    assert len(calls) == 3, "the closing tick reads, because the episode was open"
    assert row is not None and row["majflt_blind"] == 1, row
    assert row["majflt_episode"] == 2, row


def test_FAULT_EVERY_never_falls_below_ONE_TICK():
    """A 0 from a bad config would schedule a read against nothing. The watch survives a bad config
    rather than taking down the capture it diagnoses."""
    assert _s(fault_every=0).fault_every == 1
    assert _s(fault_every=-3).fault_every == 1
    assert _s(fault_every=7).fault_every == 7
    assert _s().fault_every == ss.FAULT_EVERY


# ── the fault counters: what the BLIND INTERVAL cost ─────────────────────────────────────────────


def _ctr(majflt=None, swap_kb=None, reason=None):
    return {"majflt": majflt, "swap_kb": swap_kb, "reason": reason}


def test_the_LIVE_counters_read_two_INTEGERS_and_name_no_absence():
    """The reader runs against this process's own `/proc`, so a kernel that moved either field reds
    here rather than on the box at 3 a.m."""
    out = ss.proc_faults()
    assert isinstance(out["majflt"], int) and out["majflt"] >= 0, out
    assert isinstance(out["swap_kb"], int) and out["swap_kb"] >= 0, out
    assert out["reason"] is None, out


def test_an_UNREADABLE_stat_file_nulls_majflt_and_NAMES_why_while_VmSwap_still_reads():
    """§∅. A `majflt` of 0 is the answer 'the loop never waited on the disk', which is the one thing
    an unread counter must never say."""
    out = ss.proc_faults(stat_path="/nonexistent/stat")
    assert out["majflt"] is None
    assert "majflt unread (FileNotFoundError)" in out["reason"]
    assert isinstance(out["swap_kb"], int), "one absent counter does not take the other down"


def test_a_STATUS_FILE_with_NO_VmSwap_line_says_so_rather_than_reporting_ZERO_SWAP(tmp_path):
    """A kernel built with no swap support, or a cgroup that hides the field, must read as absent.

    THE FILE IS WRITTEN HERE, never borrowed from `/proc`. The first version passed
    `/proc/self/cmdline`, whose bytes are this process's own argv, so the input was whatever
    command happened to run the suite. The mutation gate names a class-method glob with
    `U+01C1`, the ascii read of that argv raised `UnicodeDecodeError`, the reason read `VmSwap
    unread` rather than absent, and mutmut's clean run died before it tested one mutant on PR
    7507 (3 globs over `StallSampler`, 0 tested). A test owns its own input."""
    status = tmp_path / "status"
    status.write_text("Name:\tpython3\nVmRSS:\t    4096 kB\nThreads:\t2\n", encoding="ascii")
    out = ss.proc_faults(status_path=str(status))
    assert out["swap_kb"] is None
    assert out["reason"] == "VmSwap absent from the status file"
    assert isinstance(out["majflt"], int)


def test_an_UNREADABLE_status_file_names_its_OWN_failure():
    out = ss.proc_faults(status_path="/nonexistent/status")
    assert out["swap_kb"] is None and "VmSwap unread (FileNotFoundError)" in out["reason"]


def test_BOTH_counters_absent_puts_BOTH_REASONS_in_one_line():
    out = ss.proc_faults(stat_path="/nonexistent/stat", status_path="/nonexistent/status")
    assert out["majflt"] is None and out["swap_kb"] is None
    assert "majflt unread" in out["reason"] and "VmSwap unread" in out["reason"]


def _stat_text(comm="python3", majflt=7, minflt=3):
    """A `/proc/<pid>/stat` line, with `majflt` and `minflt` DIFFERENT so a wrong field shows.

    `rpartition(") ")` drops `pid` and the parenthesised `comm`, so index 0 is field 3 (`state`)
    and index 9 is field 12 (`majflt`). A split of the WHOLE line lands on field 10 (`minflt`)
    instead, which is why the two values here never agree."""
    after = ["S"] + ["0"] * 20
    after[7] = str(minflt)
    after[9] = str(majflt)
    return "1234 (" + comm + ") " + " ".join(after) + "\n"


def test_MAJFLT_COMES_FROM_FIELD_12_and_never_from_a_WHOLE_LINE_SPLIT(tmp_path):
    """Index 9 of the whole line is `minflt`, a real counter that answers the wrong question."""
    stat = tmp_path / "stat"
    stat.write_text(_stat_text(majflt=7, minflt=3), encoding="ascii")
    out = ss.proc_faults(stat_path=str(stat))
    assert out["majflt"] == 7, "7 is majflt; 3 is the minflt a whole-line split would report"


def test_a_COMM_HOLDING_the_TERMINATOR_still_reads_the_LAST_one(tmp_path):
    """A process may name itself `py) thon`, so the first `") "` is inside the comm field."""
    stat = tmp_path / "stat"
    stat.write_text(_stat_text(comm="py) thon", majflt=11, minflt=4), encoding="ascii")
    out = ss.proc_faults(stat_path=str(stat))
    assert out["majflt"] == 11
    assert out["reason"] is None


def test_a_STAT_LINE_with_NO_COMM_TERMINATOR_REFUSES_rather_than_reading_ANOTHER_FIELD(tmp_path):
    """§∅. Field 10 of a line this parse cannot read is a number nobody asked for."""
    stat = tmp_path / "stat"
    stat.write_text("1234 python3 S 0 0 0 0 0 0 3 0 7 0\n", encoding="ascii")
    out = ss.proc_faults(stat_path=str(stat))
    assert out["majflt"] is None
    assert out["reason"] == "majflt unread (the stat line carries no comm terminator)"


def test_a_NON_ASCII_STAT_LINE_reads_as_UNREAD_and_never_through_the_LOCALE(tmp_path):
    """The ascii read is deliberate: a comm field of arbitrary bytes nulls the counter with a
    reason, and never decodes under whatever encoding the host happens to carry."""
    stat = tmp_path / "stat"
    stat.write_bytes(_stat_text(comm="pyth\u00f3n").encode("utf-8"))
    out = ss.proc_faults(stat_path=str(stat))
    assert out["majflt"] is None
    assert "majflt unread (UnicodeDecodeError)" in out["reason"]


def test_a_NON_ASCII_STATUS_FILE_reads_as_UNREAD_and_never_through_the_LOCALE(tmp_path):
    """Same promise on the status side, where the name line carries the same arbitrary bytes."""
    status = tmp_path / "status"
    status.write_bytes("Name:\tpyth\u00f3n\nVmSwap:\t  12 kB\n".encode("utf-8"))
    out = ss.proc_faults(status_path=str(status))
    assert out["swap_kb"] is None
    assert "VmSwap unread (UnicodeDecodeError)" in out["reason"]


def test_TWO_REASONS_JOIN_WITH_A_SEMICOLON_AND_A_SPACE():
    """The row carries ONE reason line, so the separator between two of them is part of it."""
    out = ss.proc_faults(stat_path="/nonexistent/stat", status_path="/nonexistent/status")
    assert out["reason"] == ("majflt unread (FileNotFoundError); VmSwap unread (FileNotFoundError)")


def test_the_FAULT_FIELDS_REASON_USES_THE_SAME_SEPARATOR():
    """`fault_fields` joins three absences, and a reader splits that line on `; `."""
    row = ss.fault_fields(None, None, None)
    assert row["faults_reason"] == ("no counter at the open; no tick before the stall; the episode never closed")


def test_PROC_FAULTS_CARRIES_EXACTLY_THE_THREE_NAMED_KEYS(tmp_path):
    """A consumer reads these three names. A fourth key, or a renamed one, is a contract break."""
    stat = tmp_path / "stat"
    stat.write_text(_stat_text(), encoding="ascii")
    out = ss.proc_faults(stat_path=str(stat))
    assert set(out) == {"majflt", "swap_kb", "reason"}


def test_a_DELTA_over_an_ABSENT_SIDE_is_NULL_and_never_the_other_sides_value():
    assert ss._delta(None, _ctr(majflt=5), "majflt") is None
    assert ss._delta(_ctr(majflt=5), None, "majflt") is None
    assert ss._delta(_ctr(majflt=None), _ctr(majflt=5), "majflt") is None
    assert ss._delta(_ctr(majflt=5), _ctr(majflt=None), "majflt") is None
    assert ss._delta(_ctr(majflt=5), _ctr(majflt=9), "majflt") == 4


def test_the_FOUR_FIELDS_read_over_a_COMPLETE_set_of_counters_and_NAME_no_absence():
    out = ss.fault_fields(_ctr(10, 4000), _ctr(3338, 1000), _ctr(3340, 900))
    assert out == {
        "majflt_blind": 3328,
        "majflt_episode": 3330,
        "swap_kb_at_open": 1000,
        "swap_delta_blind_kb": -3000,
        "faults_reason": None,
    }


def test_NO_TICK_BEFORE_THE_STALL_nulls_both_DELTAS_and_says_which_reading_is_absent():
    """The first tick of a run has no predecessor, and the pair that brackets the blind interval needs
    one. The swap level AT the open still reads, because one counter does not need the pair."""
    out = ss.fault_fields(None, _ctr(3338, 1000), _ctr(3340, 900))
    assert out["majflt_blind"] is None and out["swap_delta_blind_kb"] is None
    assert out["majflt_episode"] is None and out["swap_kb_at_open"] == 1000
    assert out["faults_reason"] == "no tick before the stall"


def test_an_EPISODE_THAT_NEVER_CLOSED_keeps_its_BLIND_DELTA_and_nulls_the_EPISODE_one():
    out = ss.fault_fields(_ctr(10, 4000), _ctr(3338, 1000), None)
    assert out["majflt_blind"] == 3328 and out["majflt_episode"] is None
    assert out["faults_reason"] == "the episode never closed"


def test_NO_COUNTER_AT_THE_OPEN_nulls_every_field_and_says_so():
    out = ss.fault_fields(_ctr(10, 4000), None, _ctr(3340, 900))
    assert out["majflt_blind"] is None and out["swap_kb_at_open"] is None
    assert out["faults_reason"] == "no counter at the open"


def test_a_COUNTERS_OWN_REASON_REACHES_the_rows_reason_rather_than_being_SWALLOWED():
    out = ss.fault_fields(_ctr(10, None, "VmSwap absent from the status file"), _ctr(3338, 1000), _ctr(3340, 900))
    assert out["majflt_blind"] == 3328, "the counter that DID read still reports"
    assert out["swap_delta_blind_kb"] is None
    assert out["faults_reason"] == "VmSwap absent from the status file"


def test_the_JOURNAL_CLAUSE_names_the_FAULTS_the_SWAP_LEVEL_and_the_MOVEMENT():
    row = {"majflt_blind": 3328, "swap_kb_at_open": 40624, "swap_delta_blind_kb": -13256}
    assert (
        ss.fault_note(row)
        == "3328 major fault(s) over the blind interval, VmSwap 40624 kB at the sample, swap moved -13256 kB"
    )


def test_the_JOURNAL_CLAUSE_SIGNS_a_swap_that_GREW_so_a_reader_can_tell_IN_from_OUT():
    assert "swap moved +48416 kB" in ss.fault_note(
        {"majflt_blind": 2, "swap_kb_at_open": 0, "swap_delta_blind_kb": 48416}
    )


def test_the_JOURNAL_CLAUSE_DROPS_what_it_could_not_read_and_keeps_what_it_could():
    assert ss.fault_note({"majflt_blind": 7}) == "7 major fault(s) over the blind interval"
    out = ss.fault_note({"majflt_blind": 7, "swap_kb_at_open": 512})
    assert out == "7 major fault(s) over the blind interval, VmSwap 512 kB at the sample"


def test_a_ROW_with_NO_FAULT_COUNT_puts_its_REASON_in_the_clause_not_an_EMPTY_STRING():
    """Same shape as `thread_names`, and for the same reason: a clause that trails off reads as a
    formatting bug rather than as the absence it is."""
    assert (
        ss.fault_note({"majflt_blind": None, "faults_reason": "no tick before the stall"})
        == "faults unknown: no tick before the stall"
    )
    assert ss.fault_note({}) == "faults unknown: no reason recorded"


def test_the_ROW_of_a_GIL_HELD_STALL_carries_the_FAULTS_of_the_INTERVAL_NOBODY_SAMPLED():
    """The 2026-12-07 shape: one sample, taken at the END of a 1536.5 ms stall, over a frame that
    costs a fifth of a millisecond. The blind pair is the only reading of what the hold cost."""
    seq = [_ctr(10, 40624), _ctr(3338, 27368), _ctr(3340, 27368)]
    s = _s(threshold_ms=_THR, faults=lambda: seq.pop(0))
    assert s.tick(0.0, 0.0, wall="2026-12-07T10:09:24") is None, "a healthy tick opens no episode"
    assert s.tick(1.5365, 0.0, wall="2026-12-07T10:09:26") is None, "the opening tick returns no row"
    row = s.tick(1.60, 1.60, wall="2026-12-07T10:09:26")
    assert row["samples"] == 1 and row["lag_ms"] == 1536.5
    assert row["majflt_blind"] == 3328 and row["swap_delta_blind_kb"] == -13256
    assert row["swap_kb_at_open"] == 27368 and row["majflt_episode"] == 3330
    assert row["faults_reason"] is None


def test_a_TRUNCATED_row_still_reports_the_BLIND_INTERVAL_it_did_measure():
    seq = [_ctr(10, 0), _ctr(99, 0)]
    s = _s(threshold_ms=_THR, faults=lambda: seq.pop(0))
    s.tick(0.0, 0.0, wall="w")
    s.tick(1.0, 0.0, wall="w")
    rows = []
    s._flush_open(rows.append)
    assert rows[0]["truncated"] is True
    assert rows[0]["majflt_blind"] == 89 and rows[0]["majflt_episode"] is None
    assert rows[0]["faults_reason"] == "the episode never closed"


def test_the_FIRST_TICK_of_a_RUN_cannot_bracket_anything_and_the_ROW_says_which_reading_is_absent():
    seq = [_ctr(10, 0), _ctr(12, 0)]
    s = _s(threshold_ms=_THR, faults=lambda: seq.pop(0))
    assert s.tick(1.0, 0.0, wall="w") is None, "the run's very first tick already reads a stall"
    row = s.tick(1.05, 1.05, wall="w")
    assert row["majflt_blind"] is None and row["faults_reason"] == "no tick before the stall"


def test_the_COUNTER_READER_is_the_PROC_one_unless_a_CALLER_INJECTS_another():
    assert _s()._faults is ss.proc_faults
    sentinel = object()
    assert _s(faults=sentinel)._faults is sentinel


def test_a_REASON_on_the_TICK_BEFORE_the_stall_reaches_the_rows_reason():
    """The counters of each tick carry their own reason, and the blind delta needs BOTH ticks. A reason
    on the earlier one explains the null just as the later one does, so it must reach the row."""
    f = ss.fault_fields(
        _ctr(reason="majflt unread (PermissionError)"),
        _ctr(majflt=12, swap_kb=40),
        _ctr(majflt=19, swap_kb=40),
    )
    assert f["majflt_blind"] is None and f["majflt_episode"] is None
    assert f["faults_reason"] == "majflt unread (PermissionError)", f
    assert f["swap_kb_at_open"] == 40, "and a counter that DID read still reports its own value"


def test_a_REASON_at_the_CLOSE_reaches_the_rows_reason_without_hiding_the_blind_delta():
    """The episode delta and the blind delta fail independently. A close that could not read leaves the
    episode figure null, and the blind figure still stands on the two ticks that did read."""
    f = ss.fault_fields(
        _ctr(majflt=12, swap_kb=40),
        _ctr(majflt=15, swap_kb=30),
        _ctr(reason="VmSwap absent from the status file"),
    )
    assert f["majflt_blind"] == 3
    assert f["majflt_episode"] is None
    assert f["faults_reason"] == "VmSwap absent from the status file", f


def test_a_HALF_READ_tick_at_the_OPEN_keeps_the_counter_it_got_and_names_the_one_it_lost():
    """One tick reads two counters from two files, so half a tick is the common case. The row keeps the
    fault delta it can still compute, nulls the swap figure, and says which file it lost."""
    f = ss.fault_fields(
        _ctr(majflt=100, swap_kb=512),
        _ctr(majflt=103, reason="VmSwap absent from the status file"),
        _ctr(majflt=104, swap_kb=512),
    )
    assert f["majflt_blind"] == 3 and f["majflt_episode"] == 4
    assert f["swap_kb_at_open"] is None and f["swap_delta_blind_kb"] is None
    assert f["faults_reason"] == "VmSwap absent from the status file", f


# ── WXT-13 (Shrike 847 S3): the count past the cap reaches the file ─────────────────────────────────


def _four_episodes():
    """Four ended episodes: 600, 600, 900 and 700 ms."""
    return _driver(
        [
            (100.6, 100.0),
            (100.7, 100.65),
            (110.6, 110.0),
            (110.7, 110.65),
            (120.9, 120.0),
            (121.0, 120.95),
            (130.7, 130.0),
            (130.8, 130.75),
        ]
    )


def test_WXT13_the_closing_row_carries_the_WORST_episode_past_the_cap_and_the_count_of_the_rest():
    now, hb, sleep, stop = _four_episodes()
    s = _s(max_rows=1)
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert [r["closes_cap"] for r in rows] == [False, True]
    assert rows[0]["dropped_before"] == 0
    assert rows[1]["lag_ms"] == 900.0 and rows[1]["truncated"] is False
    assert rows[1]["dropped_before"] == 2, "three episodes past the cap: one in the row, two dropped"
    assert (s.rows_written, s.rows_dropped) == (2, 2)


def test_WXT13_a_tie_past_the_cap_keeps_the_FIRST_episode():
    """Two 600 ms episodes past the cap. The first has two samples, so the row tells them apart."""
    seq = [
        (100.6, 100.0),
        (100.7, 100.65),
        (110.6, 110.0),
        (110.6, 110.0),
        (110.7, 110.65),
        (120.6, 120.0),
        (120.7, 120.65),
    ]
    now, hb, sleep, stop = _driver(seq)
    s = _s(max_rows=1)
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert rows[1]["lag_ms"] == 600.0 and rows[1]["samples"] == 2
    assert rows[1]["dropped_before"] == 1
    assert s._held == {}


def test_WXT13_a_run_under_the_cap_writes_no_closing_row():
    now, hb, sleep, stop = _four_episodes()
    s = _s(max_rows=10)
    rows = []
    s.run(hb, rows.append, stop, interval_s=0, now=now, sleep=sleep)
    assert [r["closes_cap"] for r in rows] == [False] * 4
    assert (s.rows_written, s.rows_dropped) == (4, 0)


def test_WXT13_a_closing_row_the_sink_refuses_is_counted_UNFILED():
    now, hb, sleep, stop = _four_episodes()
    s = _s(max_rows=1)
    s.rows_unfiled = 2
    seen = []

    def sink(row):
        seen.append(row)
        return not row["closes_cap"]

    s.run(hb, sink, stop, interval_s=0, now=now, sleep=sleep)
    assert len(seen) == 2 and s.rows_unfiled == 3 and s.errors == 0, "the count ADDS (#8031 survivor)"


def test_WXT13_a_closing_row_whose_sink_RAISES_is_counted_and_RAISES_NOTHING():
    now, hb, sleep, stop = _four_episodes()
    s = _s(max_rows=1)
    s.errors = 3

    def sink(row):
        if row["closes_cap"]:
            raise OSError("disk full")

    s.run(hb, sink, stop, interval_s=0, now=now, sleep=sleep)
    assert s.errors == 4 and s.rows_unfiled == 0


# ── The cap belongs to the NIGHT (Tern #23630, S1) ───────────────────────────────────────────────
#
# The sampler lives as long as the daemon. One count for all nights left each night after a storm with no
# row, and an armed sampler with no row reads as a night with no stall.


def _stalls(lags, start=100.0, step=10.0):
    """One closed episode for each lag in ms, `step` seconds apart."""
    seq = []
    for k, lag in enumerate(lags):
        t = start + k * step
        seq += [(t + lag / 1000.0, t), (t + lag / 1000.0 + 0.1, t + lag / 1000.0 + 0.05)]
    return seq


def _watch(seq, nights, **kw):
    """Run `seq`, with `nights(now)` as the night of each instant. Returns the sampler and its rows."""
    now, hb, sleep, stop = _driver(seq)
    s = _s(night=lambda: nights(now()), **kw)
    rows = []

    def sink(row):
        rows.append(row)
        return row["night"] is not None

    s.run(hb, sink, stop, interval_s=0, now=now, sleep=sleep)
    return s, rows


def _seen(rows):
    return [(r["night"], r.get("lag_ms"), r["capped"], r["closes_cap"], r["dropped_before"]) for r in rows]


def test_a_STORM_in_one_night_leaves_the_NEXT_night_its_own_cap_and_the_closing_row_goes_HOME():
    """Five stalls in night A with a cap of 2, then two in night B."""
    seq = _stalls([600, 610, 620, 900, 640]) + _stalls([700, 710], start=1000.0)
    s, rows = _watch(seq, lambda t: "A" if t < 900 else "B", max_rows=2)
    assert _seen(rows) == [
        ("A", 600.0, False, False, 0),
        ("A", 610.0, True, False, 0),
        ("A", 900.0, True, True, 2),  # at the first look after night A, and not at the end of the watch
        ("B", 700.0, False, False, 0),
        ("B", 710.0, True, False, 0),
        ("B", None, True, True, 0),  # night B dropped nothing, and its mark says so
    ]
    assert (s.episodes, s.rows_written, s.rows_dropped, s.rows_unfiled, s.errors) == (7, 5, 2, 0, 0)


def test_a_JOURNAL_ONLY_row_uses_none_of_the_cap():
    """No night captures for three stalls. The night that follows still has its two rows."""
    seq = _stalls([600, 610, 620]) + _stalls([700, 710], start=1000.0)
    s, rows = _watch(seq, lambda t: None if t < 900 else "B", max_rows=2)
    assert _seen(rows) == [
        (None, 600.0, False, False, 0),
        (None, 610.0, False, False, 0),
        (None, 620.0, False, False, 0),
        ("B", 700.0, False, False, 0),
        ("B", 710.0, True, False, 0),
        ("B", None, True, True, 0),
    ]
    assert (s.rows_written, s.rows_unfiled, s.rows_dropped) == (5, 3, 0)


def test_a_night_that_ENDS_TWICE_closes_twice_and_the_two_counts_ADD_UP():
    """Night A stops, starts again and stops. Each closing row counts from the one before it, and the first
    stall after a closing row has a row of its own."""
    seq = (
        _stalls([600, 610, 620])
        + _stalls([600], start=1000.0)  # no night: the closing row of A goes out
        + _stalls([630, 640, 650, 660], start=2000.0)
        + [(3000.0, 2999.99)]  # over again
    )
    _s2, rows = _watch(seq, lambda t: "A" if t < 900 or 1900 < t < 2900 else None, max_rows=1)
    assert _seen(rows) == [
        ("A", 600.0, True, False, 0),
        ("A", 620.0, True, True, 1),
        (None, 600.0, False, False, 0),
        ("A", 630.0, True, False, 0),
        ("A", 660.0, True, True, 2),
    ]


def test_a_night_that_ends_AT_ITS_CAP_and_dropped_nothing_gets_a_MARK_with_no_episode():
    """Without the mark, the capped row is the last one, and a clean end reads the same as a hard stop."""
    s, rows = _watch(_stalls([600, 610]), lambda t: "A", max_rows=2)
    assert rows[2:] == [
        {
            "schema": "tepna.stall/1",
            "night": "A",
            "no_episode": True,
            "capped": True,
            "dropped_before": 0,
            "closes_cap": True,
        }
    ]
    assert (s.episodes, s.rows_written, s.rows_dropped, s.rows_unfiled, s.errors) == (2, 2, 0, 0, 0)
    assert all("no_episode" not in r for r in rows[:2])


def test_a_night_with_a_mark_that_starts_AGAIN_owes_a_new_closing_row():
    """The night stops at its cap, then it starts again with three stalls."""
    seq = _stalls([600]) + [(1000.0, 999.99)] + _stalls([630, 640, 650], start=2000.0)
    s, rows = _watch(seq, lambda t: "A" if t < 900 or t > 1900 else None, max_rows=1)
    assert _seen(rows) == [
        ("A", 600.0, True, False, 0),
        ("A", None, True, True, 0),
        ("A", 630.0, True, False, 0),
        ("A", 650.0, True, True, 1),
    ]
    assert (s.episodes, s.rows_written, s.rows_dropped) == (4, 3, 1)


def test_a_stall_that_is_OPEN_at_the_stop_and_reaches_the_cap_gets_its_mark_too():
    """The flush at the end of the watch writes the capped row, so the mark comes after the flush."""
    _s2, rows = _watch([(100.6, 100.0)], lambda t: "A", max_rows=1)
    assert _seen(rows) == [("A", 600.0, True, False, 0), ("A", None, True, True, 0)]
    assert rows[0]["truncated"] is True


def test_TWO_nights_that_owe_a_closing_row_at_the_end_each_get_their_own():
    """Both nights pass the cap inside one look, so the end of the watch writes both rows."""
    seq = _stalls([600, 610], step=1.0) + _stalls([700, 710], start=103.0, step=1.0)
    s, rows = _watch(seq, lambda t: "A" if t < 102.9 else "B", max_rows=1)
    assert _seen(rows)[-2:] == [("A", 610.0, True, True, 0), ("B", 710.0, True, True, 0)]
    assert len(rows) == 4 and (s.rows_written, s.rows_dropped) == (4, 0)


def test_a_look_at_the_nights_happens_ONCE_A_MINUTE_and_only_while_a_closing_row_is_OWED():
    """One look lists the night folders. A look on each tick would list them 40 times a second."""
    asked = []

    def nights(t):
        asked.append(round(t, 1))
        return "A"

    quiet = [(200.0 + k * 10, 199.99 + k * 10) for k in range(13)]
    _watch(_stalls([600]) + quiet, nights, max_rows=2)
    assert asked == [100.7], "one row, nothing owed, no look"
    asked.clear()
    _watch(_stalls([600, 610]) + quiet, nights, max_rows=1)
    # Two rows ask. The row at the cap asks for the first look, and the next ones come 60 s apart.
    assert asked == [100.7, 100.7, 110.7, 200.0, 260.0, 320.0]
    assert ss.CLOSE_CHECK_S == 60.0


def test_a_night_nobody_can_NAME_is_an_error_and_the_JOURNAL_takes_the_row():
    def nights(_t):
        raise OSError("the disk does not answer")

    s, rows = _watch(_stalls([600]), nights)
    assert _seen(rows) == [(None, 600.0, False, False, 0)]
    assert (s.errors, s.rows_unfiled) == (1, 1)
    s, rows = _watch(_stalls([600, 610]), nights)
    assert (len(rows), s.errors, s.rows_unfiled) == (2, 2, 2), "the count ADDS"


def test_the_FIRST_look_waits_for_nothing_on_a_clock_that_has_just_started():
    """The monotonic clock starts near 0 at a boot, so a first look with a due time of its own comes late."""
    asked = []

    def nights(t):
        asked.append(round(t, 2))
        return "A"

    _watch(_stalls([150, 160], start=0.0, step=0.5), nights, max_rows=1, threshold_ms=100)
    assert asked == [0.25, 0.25, 0.76], "two rows ask, and the row at the cap asks for the look at once"


# ── The walk reads frames and no source file (Tern #23630, S2) ───────────────────────────────────


def test_the_walk_reads_NO_SOURCE_FILE(monkeypatch):
    """On a stall that waits for the disk, a source read waits for the same disk. `linecache` is the door
    each traceback helper uses.

    The frame has a file name that no other code has, and the door counts that name only. A tool that
    runs the tests can use `linecache` for its own frames, and a door that raises stops that tool."""
    import linecache

    name = "/made-up/walked_frame.py"
    space: dict = {}
    exec(compile("def held():\n    yield __import__('sys')._getframe()\n", name, "exec"), space)
    held = space["held"]()
    frame = next(held)
    asked = []

    def door(real):
        def opened(*a, **k):
            asked.extend(x for x in (*a, *k.values()) if x == name)
            return real(*a, **k)

        return opened

    for helper in ("checkcache", "getline", "getlines", "lazycache", "updatecache"):
        monkeypatch.setattr(linecache, helper, door(getattr(linecache, helper)))
    monkeypatch.setattr(ss._sys, "_current_frames", lambda: {7: frame})
    assert ss.thread_stacks() == {"7": {"thread": None, "frames": ["held (walked_frame.py:2)"]}}
    assert asked == []
    linecache.getline(name, 1)
    assert asked, "the door sees a read of that name"


def test_the_LOOP_thread_is_walked_FIRST_wherever_it_stands_in_the_frame_table(monkeypatch):
    """The other threads run on during the walk, so the first stack is the closest to the sample."""
    frame = ss._sys._getframe()
    monkeypatch.setattr(ss._sys, "_current_frames", lambda: {11: frame, 22: frame, 33: frame})
    assert list(ss.thread_stacks(first_ident=33)) == ["33", "11", "22"]
    assert list(ss.thread_stacks()) == ["11", "22", "33"]
    s = _s(loop_ident=22)
    s.tick(100.6, 100.0)
    assert list(s.tick(100.7, 100.65)["stacks"]) == ["22", "11", "33"]
