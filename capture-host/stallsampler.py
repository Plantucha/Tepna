# tepna-capture — stallsampler.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# WHICH JOB HELD THE LOOP. `capture.loop_monitor` measures the lag and `SlowCallbackWatch` names the
# callback, and neither of them can name the WORK: the §4 table in
# `briefs/O2RING-FREEZE-SURVIVAL-2026-10-13-BRIEF.md` lists eleven jobs that reach the disk through
# `asyncio.to_thread`, so the holder is a frame in an executor thread rather than a handle on the loop.
#
# ⚠️ AND THE REASON THIS IS A THREAD RATHER THAN A TASK. `loop_monitor` runs ON the loop, so it learns
# the lag only after the loop runs again — by which time the stack that held it has returned and there is
# nothing left to sample. A watchdog thread keeps running while the loop is blocked (every one of those
# eleven jobs releases the GIL in its syscalls), so it samples the stack DURING the stall. That ordering
# is the whole mechanism: after the fact, every one of these freezes looks the same.
#
# On night 2026-10-12 the daemon froze for up to 16 s at a time, the O2Ring lost 87 s of signal in six
# gaps, and the night failed SOLID. Nobody could name the job. This writes one row per stall episode to
# <night>/STALLS.jsonl so the next one names itself.
"""The stall sampler: one row per event-loop stall, carrying the stack of every thread during it."""

import collections as _collections
import datetime as _dt
import os as _os
import sys as _sys
import threading as _threading
import time as _time
import types as _types

#: The brief's figure. `capture._LOOP_LAG_STALL_MS` is 100 ms and stays there, because the two answer
#: different questions: 100 ms counts the CADENCE of lag, and a count is cheap. A stack sample across
#: every thread costs a frame walk per thread, and 500 ms is where a freeze is worth that — the night
#: that motivated this brief held the loop for 16,000 ms.
THRESHOLD_MS = 500.0
#: How often the watchdog compares the loop's heartbeat against the clock. A stall is resolved to within
#: one interval, so this is also the floor on the reported duration's precision.
#:
#: 🔴 AND IT DECIDES WHETHER ONE SAMPLE MEANS ANYTHING. A row with `samples: 1` proves that the thread
#: never ran inside the stall, and only when the stall lasted long enough to expect a second tick. That
#: expectation is `floor((lag_ms - threshold_ms) / interval_ms) + 1`, so at 100 ms it needs 700 ms of
#: stall. Of the 845 rows the box holds, 340 cleared that bar and 503 could not say whether their stack
#: named the holder or the release point (residue row
#: `2026-12-11-the-one-sample-stall-reading-is-undecidable-under-700-ms`). At 25 ms the decidable share
#: reaches 705 of the same 845. The tick pays for it: `thread_stacks` runs only at an episode open, and
#: `proc_faults` keeps its own 10 reads a second through `FAULT_EVERY`, so an ordinary tick is one
#: subtraction and one compare.
SAMPLE_INTERVAL_S = 0.025
#: Innermost frames kept per thread. The job's own call is at the top; its caller chain names the poller.
TOP_FRAMES = 6
#: Rows per NIGHT FILE, after which the sampler stops writing there and SAYS SO in the row that reaches
#: the cap. A stall storm must not fill the disk the recordings live on, and must not go quiet either.
#: The count belongs to the night and not to the sampler, which lives as long as the daemon: one count
#: for all nights left each night after a storm with no row, and an armed sampler with no row reads as a
#: night with no stall (Tern #23630, S1). A row with no night costs no file, so it uses none of the cap.
#: A restart of the daemon starts a new count for the same file.
MAX_ROWS = 200
#: Seconds between two looks at a capped night while the watch runs. The closing row of a night goes out
#: at the first look that finds the night over. One look lists the night folders, so it is rare, and it
#: runs only while a closing row is owed.
CLOSE_CHECK_S = 60.0


#: How often the LOOP touches its own heartbeat. The watchdog computes the lag against this, so an
#: ordinary tick already reads as `BEAT_INTERVAL_S` of lag — the period has to sit far enough under
#: `THRESHOLD_MS` that no healthy tick can reach it. At 50 ms against 500 ms there is a factor of ten,
#: and the assertion in the tests holds the pair together so neither can be tuned alone.
BEAT_INTERVAL_S = 0.05

#: Ticks between two scheduled `proc_faults` reads. The counters cost 60.4 us a call against 1.6 us for
#: a thread walk (measured on the box over 2000 calls), so a 25 ms tick reading them every pass would
#: spend 2.4 ms a second on two `/proc` files. At 4 the read holds 10 a second, which is the cadence the
#: 100 ms build kept, so the blind interval the fault fields bracket keeps its old width. An over-bar
#: tick and an open episode read regardless of the count: `faults_open` and `faults_close` are the
#: episode's own brackets, and a stale counter there prices the wrong interval.
FAULT_EVERY = 4


def period_ms(interval_s) -> float:
    """One conversion for the period a row declares, to three decimals of a millisecond.

    ⚠️ BOTH CASTS CARRY THEIR OWN WEIGHT. A config file hands its numbers over as strings, so `float`
    keeps a row from stating a period that no consumer can subtract. And 0.05 times 1000 is
    50.00000000000001 in binary floating point, so the round keeps a row from stating a period no build
    ever kept. Three decimals hold a microsecond, which is finer than any cadence a thread can keep."""
    return round(float(interval_s) * 1000.0, 3)


class LoopBeat:
    """The loop's own pulse, written by a task ON the loop and read by the watchdog thread.

    ⚠️ IT IS THE ONLY THING THE WATCHDOG READS FROM THE LOOP, and it is one float, so the thread never
    takes a lock and can never be the reason the loop waits. `None` until the first touch, which the
    sampler reads as "not started" rather than as a stall since the epoch."""

    __slots__ = ("mono",)

    def __init__(self) -> None:
        self.mono: float | None = None

    def touch(self, now_s: float) -> None:
        self.mono = now_s


def thread_names(row: dict) -> str:
    """One journal-readable line naming each sampled thread and its innermost frame.

    §∅ at the presentation layer too: when the row carries no stacks this returns the row's own REASON,
    never an empty string — a journal line that trails off after "threads:" reads as a formatting bug
    rather than as the finding it is."""
    stacks = row.get("stacks")
    if not stacks:
        return row.get("stacks_reason") or "stacks absent, no reason recorded"
    parts = []
    for v in stacks.values():
        frames = v.get("frames") or []
        parts.append(f"{v.get('thread')}:{frames[0] if frames else 'no frames'}")
    return ", ".join(sorted(parts))


def thread_stacks(limit: int = TOP_FRAMES, exclude_ident: int | None = None, first_ident: int | None = None) -> dict:
    """Every live thread's innermost `limit` frames, innermost first, keyed by thread id.

    `exclude_ident` drops the sampler's own thread, which is otherwise in every sample naming itself.

    `first_ident` is walked first. The threads run on during the walk, so the first stack is the closest
    to the instant of the sample, and the loop thread is the one a stall is about.

    ⚠️ IT WALKS THE FRAMES AND READS NO SOURCE FILE. `traceback.extract_stack` stats and loads the source
    of each frame for a text line that no row carries. On a stall that waits for the disk, that read waits
    for the same disk (Tern #23630, S2).

    ⚠️ A thread with no `threading` object reports `"thread": null`, never a made-up name: a raw thread
    from a C extension is exactly the holder a borrowed name would hide."""
    walked: dict[int, list[str]] = {}
    for ident, top in sorted(_sys._current_frames().items(), key=lambda kv: kv[0] != first_ident):
        if ident == exclude_ident:
            continue
        frames = walked[ident] = []
        frame: _types.FrameType | None = top
        while frame is not None and len(frames) < limit:
            code = frame.f_code
            frames.append(f"{code.co_name} ({_os.path.basename(code.co_filename)}:{frame.f_lineno})")
            frame = frame.f_back
    named = {t.ident: t.name for t in _threading.enumerate()}
    return {str(ident): {"thread": named.get(ident), "frames": frames} for ident, frames in walked.items()}


#: `/proc/self/stat` field 12 is `majflt`, the faults that went to the disk, and `/proc/self/status`
#: carries `VmSwap`. Both cost one read of a few hundred bytes, so the watchdog can take them on
#: every tick. Field 12 sits at index 9 once the parenthesised `comm` field and the two before it
#: come off, which is why the parse splits on the LAST `") "` rather than on whitespace.
_STAT_PATH = "/proc/self/stat"
_STATUS_PATH = "/proc/self/status"
_MAJFLT_INDEX = 9


def proc_faults(stat_path: str = _STAT_PATH, status_path: str = _STATUS_PATH) -> dict:
    """This process's `majflt` and `VmSwap`, or nulls with a REASON (§∅).

    ⚠️ THE BLIND INTERVAL IS THE MEASUREMENT. A stall whose MainThread keeps the GIL gives the
    watchdog no tick at all, so the row's single sample lands at the END of the stall: night
    2026-12-07 filed 1536.5 ms over one sample, and the stack named a frame that costs 0.221 ms
    (residue `2026-12-08-the-worst-loop-stall-is-a-blocking-frame-and-not-the-parse-it-names`). The
    counters at the tick BEFORE the stall and at that sample bracket the interval nothing else saw,
    and a major-fault count over it separates a hold on a page fault from a hold on slow code.

    Never a 0 on a counter nobody read: `majflt 0` is the answer "the loop never waited on the disk",
    which is the one thing this must not say by accident."""
    out: dict = {"majflt": None, "swap_kb": None, "reason": None}
    why = []
    try:
        with open(stat_path, encoding="ascii") as fh:
            raw = fh.read()
        # A LINE WITH NO `") "` IS NOT A STAT LINE, and this must say so rather than read field 10.
        # The comm field is the process name in parentheses and may itself hold `") "`, so the parse
        # takes the LAST one. Over the whole line index 9 is `minflt`: a real counter, answering a
        # question nobody asked, and §∅ forbids that number standing in for the one asked for.
        # The REFUSAL CARRIES ITS OWN WORDS, and never an exception class alone. A reader of the row
        # sees why the counter is null, and the sentence itself reaches a test. An exception message
        # here reached nothing: `type(e).__name__` drops it, so no assertion could observe it.
        _before_comm, comm_end, after_comm = raw.rpartition(") ")
        if comm_end:
            out["majflt"] = int(after_comm.split()[_MAJFLT_INDEX])
        else:
            why.append("majflt unread (the stat line carries no comm terminator)")
    except Exception as e:  # noqa: BLE001 — an instrument never takes the watchdog down
        why.append(f"majflt unread ({type(e).__name__})")
    try:
        with open(status_path, encoding="ascii") as fh:
            for line in fh:
                if line.startswith("VmSwap:"):
                    out["swap_kb"] = int(line.split()[1])
                    break
            else:
                why.append("VmSwap absent from the status file")
    except Exception as e:  # noqa: BLE001 — see above
        why.append(f"VmSwap unread ({type(e).__name__})")
    out["reason"] = "; ".join(why) or None
    return out


def _delta(a: dict | None, b: dict | None, key: str) -> int | None:
    """`b - a` for one counter, or null when either side never read it (§∅)."""
    if a is None or b is None or a.get(key) is None or b.get(key) is None:
        return None
    return int(b[key]) - int(a[key])


def fault_fields(prev: dict | None, at_open: dict | None, at_close: dict | None) -> dict:
    """The four fault fields of a row and ONE reason naming every absence behind a null.

    `prev` is the last healthy tick, `at_open` the tick that opened the episode, and `at_close` the
    tick that ended it. The blind pair is `prev` to `at_open`, because those two bracket the interval
    the watchdog could not sample."""
    why = []
    if at_open is None:
        why.append("no counter at the open")
    elif at_open.get("reason"):
        why.append(at_open["reason"])
    if prev is None:
        why.append("no tick before the stall")
    elif prev.get("reason"):
        why.append(prev["reason"])
    if at_close is None:
        why.append("the episode never closed")
    elif at_close.get("reason"):
        why.append(at_close["reason"])
    return {
        "majflt_blind": _delta(prev, at_open, "majflt"),
        "majflt_episode": _delta(prev, at_close, "majflt"),
        "swap_kb_at_open": None if at_open is None else at_open.get("swap_kb"),
        "swap_delta_blind_kb": _delta(prev, at_open, "swap_kb"),
        "faults_reason": "; ".join(why) or None,
    }


def fault_note(row: dict) -> str:
    """One journal-readable clause on what the blind interval cost, or the row's own REASON (§∅).

    Same shape as `thread_names`, and for the same reason: a line that trails off reads as a
    formatting bug rather than as the finding it is."""
    blind = row.get("majflt_blind")
    if blind is None:
        return "faults unknown: " + (row.get("faults_reason") or "no reason recorded")
    parts = [f"{blind} major fault(s) over the blind interval"]
    swap = row.get("swap_kb_at_open")
    if swap is not None:
        parts.append(f"VmSwap {swap} kB at the sample")
    moved = row.get("swap_delta_blind_kb")
    if moved is not None:
        parts.append(f"swap moved {moved:+d} kB")
    return ", ".join(parts)


class StallSampler:
    """The episode machine. `tick` is one watchdog step and returns a row, or `None` for no row yet.

    It is a plain object with an injectable step so the whole of it is testable without a thread: the
    thread in `run` does nothing but call `tick` on a cadence."""

    def __init__(
        self,
        threshold_ms: float = THRESHOLD_MS,
        max_rows: int = MAX_ROWS,
        limit: int = TOP_FRAMES,
        faults=proc_faults,
        interval_s: float = SAMPLE_INTERVAL_S,
        fault_every: int = FAULT_EVERY,
        loop_ident: int | None = None,
        night=lambda: "",
    ) -> None:
        self.threshold_ms = float(threshold_ms)
        #: THE THREAD THAT RUNS THE EVENT LOOP, named by the caller from that thread. A row samples every
        #: live thread, so without this an idle executor stack weighs the same as the one that held the
        #: loop (API sweep, 2026-12-14, loss_audit.py `stall_rows`). `None` says nobody named it.
        self.loop_ident = loop_ident
        self.max_rows = int(max_rows)
        self.limit = int(limit)
        #: `night()` names the night a row belongs to, or None when no night is capturing and only the
        #: journal can hold the row. The default is one file for every row.
        self._night = night
        #: THE TOTALS OF THE WATCH, for the shutdown line. The cap reads the count of the night below.
        self.rows_written = 0
        #: Episodes past the cap. Counted rather than ignored, and the capped row carries the count so
        #: far — a sampler that went quiet because of its own limit must never read as a quiet night.
        self.rows_dropped = 0
        #: Rows per night file, and the episodes past the cap of a night that no closing row holds yet.
        self._filed: _collections.Counter[str] = _collections.Counter()
        #: A row with no night reads 0: nothing is dropped where no cap holds.
        self._dropped: _collections.Counter[str | None] = _collections.Counter()
        #: The denominators the shutdown line needs (API sweep, 2026-12-14, the stall census): every
        #: episode OPENED, and every row the sink kept only in the journal because no night was
        #: capturing. The sink says so by returning False; any other return reads as filed.
        self.episodes = 0
        self.rows_unfiled = 0
        #: Sink or sample failures. `run` swallows them so the capture survives, and the caller logs this
        #: at shutdown — a swallowed exception that nothing counts is an instrument that lies by silence.
        self.errors = 0
        self._open: dict | None = None
        #: THE WORST EPISODE PAST THE CAP of each night, and whether the watch ended inside it (WXT-13,
        #: Shrike 847 S3). The row that reached the cap said `dropped_before: 0`, and every later drop
        #: lived only in this object. `run` writes this episode as ONE closing row, which carries the count.
        #: `None` is a night at its cap that dropped nothing yet. It owes a closing row too: without one, a
        #: clean end reads the same as a hard stop, and the reader must call the count unknown.
        self._held: dict[str, tuple[dict, bool] | None] = {}
        #: The monotonic instant of the next look at the nights that owe a closing row.
        self._close_due = 0.0
        #: The counter reader, injected so every branch of a row is testable without a `/proc`.
        self._faults = faults
        #: The LAST HEALTHY TICK's counters. A stall that keeps the GIL leaves no tick inside itself,
        #: so this is the only reading from before the interval the watchdog could not see.
        self._prev: dict | None = None
        #: The cadence the ROWS declare, in ms. `run` overwrites it with the interval it really sleeps,
        #: so a row never states a period the thread did not keep. A consumer grades a stack's lateness
        #: against this field, never against its own build's constant.
        self.interval_ms = period_ms(interval_s)
        #: Ticks per counter read, never below 1: a 0 here would divide the cadence by nothing and the
        #: watch must survive a bad config rather than take the capture down with it.
        self.fault_every = max(1, int(fault_every))
        #: Ticks left before the next scheduled read. It starts at 0, so the first tick reads.
        self._fault_due = 0

    def tick(self, now_s: float, heartbeat_s: float | None, wall: str | None = None) -> dict | None:
        """One watchdog step. `heartbeat_s` is the loop's last tick on the same monotonic clock as
        `now_s`; `None` means the loop has not ticked yet, which is not a stall.

        A row is returned when an episode ENDS, because that is the first moment its duration is known.
        The stacks in it were sampled when the episode OPENED, which is the only moment they exist.
        An episode that the WATCH ends inside leaves through `_flush_open`, which marks it
        `truncated`."""
        if heartbeat_s is None:
            return None
        lag_ms = (now_s - heartbeat_s) * 1000.0
        over = lag_ms >= self.threshold_ms
        # THE COUNTERS KEEP THEIR OWN CADENCE. `fault_every` ticks pass between two scheduled reads, so
        # the tick period can fall to 25 ms without paying for two `/proc` files 40 times a second. An
        # over-bar tick and an open episode read anyway, because those two readings are the episode's own
        # brackets. A skipped tick consumes neither value: only the opening and the closing tick do.
        if not (over or self._open is not None or self._fault_due <= 0):
            # A SKIPPED TICK LEAVES HERE, and it leaves with no value of its own. The two branches that
            # read `faults` both sit under an over-bar tick or an open episode, so a skipped tick used
            # to assign two names that nothing below could reach. A dead assignment is unkillable
            # ground: no test can tell `None` from any other value nobody reads.
            self._fault_due -= 1
            return None
        faults = self._faults()
        prev, self._prev = self._prev, faults
        self._fault_due = self.fault_every - 1
        if over:
            if self._open is None:
                self.episodes += 1
                # THE EPISODE OPENS BEFORE THE SAMPLE (Tern #23630, S3). A sample that raised used to leave
                # no open episode, so each later tick of the same stall opened and counted one more.
                self._open = {
                    "at": wall if wall is not None else _dt.datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
                    "sampled_at_lag_ms": round(lag_ms, 1),
                    "max_lag_ms": round(lag_ms, 1),
                    "samples": 1,
                    "stacks": None,
                    "stacks_reason": "only-the-sampler-thread-was-running",
                    "faults_prev": prev,
                    "faults_open": faults,
                }
                try:
                    self._open["stacks"] = thread_stacks(self.limit, _threading.get_ident(), self.loop_ident) or None
                except Exception as e:  # noqa: BLE001 — the row keeps its duration and names the failure
                    self.errors += 1
                    self._open["stacks_reason"] = f"the stack sample raised {type(e).__name__}"
            else:
                self._open["max_lag_ms"] = max(self._open["max_lag_ms"], round(lag_ms, 1))
                self._open["samples"] += 1
            return None
        if self._open is None:
            return None
        ep = self._open
        self._open = None
        ep["faults_close"] = faults
        return self._row(ep, truncated=False)

    def _row(self, ep: dict, *, truncated: bool) -> dict | None:
        """One episode as a row, or `None` when the cap already closed the file of its night.

        `truncated` says whether the episode ENDED. A row built on the way out of `run` has an
        episode that was still open, so its `lag_ms` is the worst lag SAMPLED and not the stall's
        real duration. §∅ and the 2026-09-17 ruling put that on the annotate side, not the refuse
        side: the window still describes one continuous stretch of a stall, and the alternative is
        to publish nothing about exactly the freeze the operator stopped the daemon to capture."""
        night = self._which_night()
        if night is not None:
            if self._filed[night] >= self.max_rows:
                self.rows_dropped += 1
                self._dropped[night] += 1
                held = self._held.get(night)
                if held is None or ep["max_lag_ms"] > held[0]["max_lag_ms"]:
                    self._held[night] = (ep, truncated)
                return None
            self._filed[night] += 1
            if self._filed[night] >= self.max_rows:
                self._held[night] = None
        self.rows_written += 1
        return self._fields(ep, night, truncated=truncated, closes_cap=False)

    def _which_night(self) -> str | None:
        """The night of a row, or None. A failed look counts as an error, and the journal takes the row."""
        try:
            return self._night()
        except Exception:  # noqa: BLE001 — see `run`'s docstring: never take the capture down
            self.errors += 1
            return None

    def _fields(self, ep: dict, night: str | None, *, truncated: bool, closes_cap: bool) -> dict:
        """The row of one episode. `closes_cap` marks the one row `run` writes past the cap."""
        return {
            "schema": "tepna.stall/1",
            #: The night whose file takes this row, or null for a row that only the journal holds. The sink
            #: files by it, so the count and the file can never disagree about the night.
            "night": night,
            "at": ep["at"],
            "lag_ms": ep["max_lag_ms"],
            "sampled_at_lag_ms": ep["sampled_at_lag_ms"],
            "samples": ep["samples"],
            "threshold_ms": self.threshold_ms,
            #: THE PERIOD THAT PRODUCED THIS ROW. `samples` means nothing without it, and a consumer
            #: that grades a stack's lateness against its OWN build's cadence re-grades every older row
            #: the day the cadence moves.
            "interval_ms": self.interval_ms,
            #: The key of the loop thread in `stacks`, or null when the caller named no loop thread.
            "loop_thread": None if self.loop_ident is None else str(self.loop_ident),
            "capped": night is not None and self._filed[night] >= self.max_rows,
            "dropped_before": self._dropped[night],
            #: `True` on the closing row only. Its `dropped_before` is the episodes past the cap that no
            #: row holds, counted since the closing row before it. A capped file with no closing row did
            #: not end cleanly, so a reader cannot know how many episodes it lost.
            "closes_cap": closes_cap,
            #: `True` only on the shutdown flush. An open episode used to die with `self._open` when
            #: `run` returned, so a stall still open at SIGTERM sat in no row and in no counter,
            #: while the shutdown line reported a clean stop.
            "truncated": truncated,
            "stacks": ep["stacks"],
            #: §∅. No stack survived the sampler's own exclusion, so there is nothing to name — and an
            #: empty object there would read as "every thread was idle", which is the one thing a
            #: 16 s freeze was not. A row with a null here still carries its duration, which is a
            #: reduced-coverage annotation rather than a refusal.
            "stacks_reason": None if ep["stacks"] else ep["stacks_reason"],
            #: WHAT THE BLIND INTERVAL COST. A truncated episode has no closing tick, so
            #: `majflt_episode` is null there with the reason beside it, while `majflt_blind` still
            #: reads: the pair that brackets the unsampled interval closed when the episode opened.
            **fault_fields(ep.get("faults_prev"), ep.get("faults_open"), ep.get("faults_close")),
        }

    def run(
        self,
        heartbeat,
        sink,
        stop,
        interval_s: float = SAMPLE_INTERVAL_S,
        now=_time.monotonic,
        sleep=_time.sleep,
    ) -> None:
        """The watchdog body, for a daemon thread. `heartbeat()` returns the loop's last tick or `None`,
        `sink(row)` appends one row and returns False when it kept the row in the journal only,
        `stop()` ends the watch.

        ⚠️ IT SWALLOWS EVERY EXCEPTION FROM THE SINK AND THE SAMPLE. This runs beside a capture that is
        recording a night; an instrument that can kill the daemon it is diagnosing costs more than the
        diagnosis is worth. The failure is visible as a missing row, which is why `rows_written` is a
        counter the caller logs rather than an internal."""
        # The rows declare what the thread KEEPS, not what the module declares: a caller that states its
        # own interval here must not leave the rows claiming the default.
        self.interval_ms = period_ms(interval_s)
        while not stop():
            at = now()
            try:
                row = self.tick(at, heartbeat())
                if row is not None and sink(row) is False:
                    self.rows_unfiled += 1
            except Exception:  # noqa: BLE001 — see the docstring: never take the capture down
                self.errors += 1
            self._close_ended_nights(sink, at)
            sleep(interval_s)
        self._flush_open(sink)
        for night in list(self._held):
            self._close_cap(sink, night)

    def _flush_open(self, sink) -> None:
        """Publish an episode that the watch ENDED INSIDE, with `truncated: True`.

        `run` left through its own `while` and `self._open` went with the object, so a stall still
        open at shutdown was in no row and in no counter. `rows_dropped` moves only past the cap, so
        the shutdown line (`capture.py`, the written / dropped / errors triple) read as a clean stop
        and `loss_audit.stall_rows` saw one row fewer than the night produced. A SIGTERM during a
        freeze lost exactly the episode the operator stopped to capture. It swallows the sink the
        same way the watch does, and for the same reason."""
        ep, self._open = self._open, None
        if ep is None:
            return
        try:
            row = self._row(ep, truncated=True)
            if row is not None and sink(row) is False:
                self.rows_unfiled += 1
        except Exception:  # noqa: BLE001 — see `run`'s docstring: never take the capture down
            self.errors += 1

    def _close_ended_nights(self, sink, now_s: float) -> None:
        """Write the closing row of each capped night that is over, while the watch still runs.

        The watch lives for weeks. A closing row held until its end would reach the folder long after the
        night was sealed, and until then the night would say that it lost an unknown count."""
        if not self._held or now_s < self._close_due:
            return
        self._close_due = now_s + CLOSE_CHECK_S
        current = self._which_night()
        for night in [n for n in self._held if n != current]:
            self._close_cap(sink, night)

    def _close_cap(self, sink, night: str) -> None:
        """Write the worst episode past the cap of `night` as its closing row, with the count of the others.

        WXT-13 (Shrike 847 S3). The episode in the row leaves the dropped count. The count of the night then
        starts again at 0, so the closing rows of one file add up.

        A night that dropped nothing gets a MARK: a closing row with no episode in it. It is no stall, so
        `rows_written` does not count it.

        The night can start again after this row. Its next episode then gets a row of its own, which is at
        the cap and owes a new closing row. Without it, a hard stop after that would leave the count of the
        first closing row as the last word. A file grows by two rows at most each time its night ends, so
        the cap still bounds the disk."""
        held = self._held.pop(night)
        if held is None:
            row = {
                "schema": "tepna.stall/1",
                "night": night,
                "no_episode": True,
                "capped": True,
                "dropped_before": 0,
                "closes_cap": True,
            }
        else:
            self.rows_dropped -= 1
            self.rows_written += 1
            self._dropped[night] -= 1
            row = self._fields(held[0], night, truncated=held[1], closes_cap=True)
        try:
            if sink(row) is False:
                self.rows_unfiled += 1
        except Exception:  # noqa: BLE001 — see `run`'s docstring: never take the capture down
            self.errors += 1
        del self._dropped[night]
        self._filed[night] -= 1
