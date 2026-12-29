# tepna-capture — loss_audit.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE NIGHT'S LOSS LEDGER — CAPTURE-LOSS-PRECEDENCE-AUDIT R4 (owner ruling 2026-09-22).

The audit's §0 metric, run every night by the daemon and written beside QC-SUMMARY.json as
`LOSS-AUDIT.json` with a `tepna.verdict/1` (`gate: night-loss`) beside it:

  · for each configured device's PRIMARY stream, every gap longer than the stream's own delivery
    cadence (`nights_index._cadence_gap` — the same cut the Nights page's fragment count uses);
  · each gap ATTRIBUTED to the last journal line for that device in the seconds before it opened —
    `daemon:*` (the box chose to end the link) · `link:*` (the radio) · `device:*` · `unattributed`;
  · summed as minutes per cause per device, and as the night's `worn_lost_min` — the gap minutes on
    nights where the device's own beat evidence says it was worn.

THE BAR IS 1 % OF THE WORN SPAN, RULED BY THE OWNER 2026-09-29. Until that day this module reported
the number under `status: UNKNOWN` and refused to judge it, because a PASS/FAIL would have been a bar
the module invented (memory `pre-state-the-threshold`); the ruling supplies the missing half and the
status now follows from it. The criterion is pre-stated with its source and is NOT derived from the
nights it judges (§🧾): `worn_but_not_recorded_fraction <= 0.01`. ⚠️ The criterion's NAME is the
published identity of the metric — it appears in `criterion.name` AND as the key in `result` — so it
stays `worn_but_not_recorded_fraction` verbatim; the ruling reached this session paraphrased as
`worn_not_recorded_fraction`, and renaming to match a paraphrase would break every consumer and every
stored verdict for no gain. What the object already does, bar or no bar: a night the daemon
itself tore names `daemon:not-worn drop` in `result.by_cause` the morning after — the tripwire that
would have caught 2026-09-03 (25 fragments) eighteen nights before 2026-09-20.

The journal is read with `journalctl` (read-only, the capture unit only, the night's window); where
it is unavailable every gap is `unattributed (no journal)` and the object says so.

The audit also records the journal's own SHAPE (`journal_shape`, published again in the verdict's
`result`): how many lines, how few distinct messages, and at what rate. A night's journal can be
99.6 % one repeated message, and until this landed nothing reported that — see `journal_shape`.
"""

from __future__ import annotations

import bisect
import collections
import csv
import datetime as _dt
import functools
import glob
import itertools
import json
import math
import os
import re
import statistics
import subprocess

import capture_axis as _axis
import nightqc
import nights_index as _ni
import oxyii as _ox
import probe_night as _probe
import stallsampler as _stall
import verdict as _verdict
import writers as _w

GATE = "night-loss"
TOOL = "capture-host/loss_audit.py"
AUDIT_NAME = "LOSS-AUDIT.json"
VERDICT_NAME = "LOSS-VERDICT.json"
# A superseded LOSS verdict is RECORDED, not erased: the poller re-runs this audit whenever the night's
# data is newer than it, so a night whose files keep arriving had each prior claim overwritten with no
# trace (`2026-10-05-the-loss-audit-replaces-its-own-verdict-with-no-withdrawal-record`). The mechanism
# is `verdict.withdraw`, the same one `solid_night` uses one layer up.
WITHDRAWN_NAME = "LOSS-VERDICT-WITHDRAWN.jsonl"
REAUDITED = (
    "re-audited: the night's data changed after this verdict was published, so the audit ran again "
    "over an input set this verdict does not describe"
)
# THE OWNER'S BAR, 2026-09-29: worn-but-not-recorded must be at most 1 % of the worn minutes. Stated
# here as a number with its source, before any night is judged by it — a threshold derived from the data
# it judges is UNKNOWN by the verdict contract, not a bar.
THRESHOLD: float = 0.01
CRITERION: dict = {
    "name": "worn_but_not_recorded_fraction",
    "threshold": THRESHOLD,
    "unit": "fraction",
    "direction": "lte",
}
# ───────── THE JOURNAL'S SHAPE (residue 2026-09-23-a-journal-that-is-almost-entirely-one-line-is-reported-by-nothing)
# A night's journal can be 99.6 % ONE repeated message and no artifact says so. Measured on vigil for
# 2026-09-18 22:00 → 09-19 06:30: 415,161 lines, of which 206,800 `ERROR CPAP durable sink failed —
# counted (sink_errors=0)` plus 206,800 `NoneType: None` = 99.6 %, leaving 1,561 lines of real signal.
# The log bug itself was fixed (#2641 had slid a `_log.exception` into a timing `finally`, so it fired on
# every SUCCESSFUL write); what was never fixed is that NOTHING DETECTED IT — a person found it five
# nights later reading the journal for an unrelated reason.
#
# A failure path that also fires on success is a silent one: the real error, when it comes, is one line
# in two hundred thousand. So the shape of the journal is itself a measurement, and the night-loss
# verdict now reads it.
#
# THE THRESHOLDS ARE PRE-STATED AND CALIBRATED ON NIGHTS OTHER THAN THE ONES THEY JUDGE (§🧾). The
# flooded night ran at 415,161 / 30,600 s = 13.6 lines/s with a 99.6 % dominant share and 6.8 ERROR/s;
# the same window on 2026-09-17, 09-19, 09-20 and 09-22 — 365–440 recorded minutes each — returned a
# grep count of ZERO for that message. Round numbers with two orders of magnitude of headroom below the
# flood and above a normal night, so neither bound is a curve fitted to either:
JOURNAL_TOP_N = 3  # how many templates the share is summed over — see why it cannot be ONE, below
JOURNAL_TOP_SHARE = 0.90  # the top few templates taking nine tenths of the journal is a uniformity finding
JOURNAL_MIN_LINES = 10_000  # ...but ONLY over a journal big enough for uniformity to mean anything
JOURNAL_LINES_PER_S = 1.0  # a capture daemon does not have one event a second to report
JOURNAL_ERROR_PER_S = 0.1  # ...and an ERROR every ten seconds all night is not an error
# 🔴 THE SHARE IS SUMMED OVER THE TOP FEW TEMPLATES, NOT THE TOP ONE, AND THE FIRST DRAFT OF THIS RULE
# COULD NOT FIRE ON ITS OWN CALIBRATION NIGHT. The flood was 206,800 ERROR lines PLUS 206,800
# `NoneType: None` tracebacks — 99.6 % together, but the single biggest template is 206,800 / 415,161 =
# 49.8 %, UNDER a 50 % bar. A logged failure arrives as a message and its traceback, so the repeated
# unit is two lines, and a top-1 share measures half of it.
# 🔴 AND THE VOLUME FLOOR IS NOT A DETAIL. A quiet night is a short journal, and a short journal is
# easily nine tenths three templates — 1,561 lines of real signal is what the flooded night left, and a
# bar without a floor convicts every normal night of being uniform. 10,000 lines sits 6.4x above that
# normal night and 41x below the flood. The floor guards the SHARE only: the two rate findings carry
# their own volume by construction.
# Templates are formed by blanking every run of digits, so `sink_errors=0` and `sink_errors=12` collapse
# onto one message. Without that, a flood whose counter increments reads as 206,800 DISTINCT messages
# and the share is 1/206,800 — the uniformity is in the message, not in the bytes.
_JOURNAL_STAMP = re.compile(r"^\S+ \S+ ")  # `short-iso` stamp + host, dropped before templating
_JOURNAL_NUM = re.compile(r"\d+")
_JOURNAL_TEMPLATE_CHARS = 160  # a template is a label for a reader, not a record of the line

ATTRIB_WINDOW_S = 15.0
# ...and the same reach FORWARD of the gap's start. A gap's start is the stream's LAST DELIVERED ROW, so
# the daemon logs the action that caused it AFTER that row — measured on the H10 over 2026-09-17→23, all 39
# real-loss gaps (10-55 s device steps, 11.0 min) had their `pull paused live` line 1-3 s after the start
# and NOT ONE before it, so the backward-only search called every one `unattributed` and inflated
# SOLID-NIGHT's unattributed leg with the daemon's own designed behaviour.
#
# ⚠️ REACH PAST THE START, NOT ACROSS THE WHOLE GAP, and the difference is not cosmetic. The remedy first
# proposed was a window `[start, end + margin]` taking the first event inside it; the existing assertion at
# `test_attribution_takes_the_last_journal_line_within_the_window_or_says_unattributed` refutes it — there a
# `not-worn drop` sits 1 s BEFORE a 121 s gap and a `dbus busy` 101 s INTO it, and the wide window hands the
# gap to the event 101 s deep while demoting the one at the boundary. An event that merely happens during an
# outage is not its cause. So the forward reach is bounded by the same measurement that motivated it: the
# observed lag between action and log line ran to 1.895 s (2026-09-21T00:17:54 gap, pause at 00:17:55.895),
# and 3 s is the next whole second above that maximum. Events deeper in the gap are published as
# `in_gap_cause` — information a reader may want, never the attribution.
ATTRIB_FORWARD_S = 3.0

# journal line → cause bin, first match wins (order matters: a not-worn drop line also says "link")
KINDS: tuple[tuple[str, str], ...] = (
    ("daemon:not-worn drop", "not worn for"),
    ("daemon:pull paused live", "live capture paused"),
    ("daemon:charging hold", "charging — PMD streams unavailable"),
    # the clock watchdog re-sync runs an offline op that PAUSES live capture — the box tearing its own
    # recording. Without this bin 147 min of H10 loss over 28 corpus nights (2026-08-25 → 09-21, the
    # 2026-09-04/05/12 resync storms #2459 fixed) read as `unattributed`.
    ("daemon:clock re-sync", "off host (tolerance"),
    ("daemon:stream stall re-negotiate", "silent for"),
    ("device:powered off", "powered off"),
    ("link:timeout / not found", "TimeoutError"),
    ("link:not advertising", "not advertising"),
    ("link:dbus busy", "InProgress"),
    ("link:error other", "link error"),
    ("daemon:restart", "Starting tepna-capture"),
)

# which stream is a device's PRIMARY, by model — the same choice the Nights index makes
# ── THE RECORDING'S FOLDER SET — ONE DEFINITION, THE JUDGE'S ────────────────────────────────────────
#
# 🔴 THE DEFECT (owner, the night of 2026-10-09→10). The judge spans a recording across folders
# (`solid_night_inputs.recording_scope`, #3297/#3337) but this audit globbed ONE folder, so for a night
# whose wearables started after midnight — ring 21:25 in 2026-10-09, Verity 01:47 and H10 01:50 in
# 2026-10-10 — the primary glob found nothing, the audit wrote `"no primary file this night"` for both
# Polar devices, and the judge then said "the loss audit examined None, which does not cover the worn
# interval". The verdict was STRUCTURALLY UNKNOWN: no re-run could have fixed it, and the 18:51 re-audit
# on a current daemon reproduced it byte-identically.
#
# ⚠️ FIVE GLOBS CARRIED THE PER-FOLDER ASSUMPTION, not one — the primary, `wear_ends`,
# `_has_worn_evidence`, `signal_witness`, and `_relink_gap`, which already reached into the next day with
# its OWN hand-rolled date arithmetic. Fixing the primary alone would have left the WEAR evidence
# folder-scoped, so the audit's two halves would describe different nights — the same split this file's
# own `max(getsize)` comment records. One definition, asked of the judge.
#
# ⚠️ THE FOLDER SET AND THE MEMBERSHIP FILTER ARE SEPARATE CONCERNS, and conflating them breaks
# `_relink_gap`. Membership (`in_band`) answers "is this file part of THIS recording" and belongs on the
# audit's own evidence. `_relink_gap` asks "when did this stream next appear", whose answer may legally
# be in the NEXT band — filtering it would report "no next file" and turn a measured relink gap into a
# silent None. So the band filter is opt-out, and the one caller that opts out says why.


def _recording_dirs_and_band(night_dir: str):
    """`(dirs, band)` for the recording judged in `night_dir` — `recording_scope`'s own answer.

    Function-local import: `solid_night_inputs` imports THIS module (`import loss_audit as _la`), so a
    module-level import back would be a cycle. Checked before writing it."""
    import solid_night_inputs as _si

    sc = _si.recording_scope(night_dir)
    return (sc.get("dirs") or [night_dir.rstrip("/")]), sc.get("band")


def _recording_glob(night_dir: str, pattern: str, *, membership: bool = True) -> list[str]:
    """The recording's files matching `pattern`, across its folder set. Sorted, so callers that took a
    `sorted(glob.glob(...))` keep their order exactly."""
    import solid_night_inputs as _si

    dirs, band = _recording_dirs_and_band(night_dir)
    out = [p for d in dirs for p in glob.glob(os.path.join(d, pattern))]
    # `is not False`, NOT a truth test, and the difference is a killable mutant rather than style:
    # `membership=None` reads as False under `if membership:`, so a caller that passed None — or a
    # mutation that writes it — silently disabled the band filter and NO input could tell. Anything but
    # an explicit False now filters, which is also the fail-safe direction: the flag exists to widen the
    # scope deliberately, so an unrecognised value must not widen it by accident.
    if membership is not False:
        out = [p for p in out if _si.in_band(p, band)]
    return sorted(out)


PRIMARY_BY_MODEL: dict[str, str] = {
    "H10": "Polar_H10_*_ECG.txt",
    "VeritySense": "Polar_VeritySense_*_PPG.txt",
    "O2Ring-S": "Wellue_O2Ring-S_*_SPO2.csv",
}
# the device's OWN wear evidence for the night: a file whose rows carry a MEASURED value, named by the
# COLUMN that carries it. The column is resolved from each file's own header, never by position.
#
# Position was wrong, and wrong in the shape ABSENCE-IS-NULL names. The box wrote `_PPI.txt` in its own
# column order until 2026-08-05 (`5e5ac71a`), with `sensor timestamp [ns]` second -- a field the Polar PPI
# stream does not carry, written as a literal 0 on every row of all 7 such files. Reading column 1
# positionally therefore read that fabricated 0 as the beat interval, ran off the end of the file, and
# scored 2026-08-04 -- 24 997 measured beats, none of them zero -- as `worn_evidence: False`. Verified
# against the deployed reader on the box: False for that night, True for a phone-layout night beside it.
# Resolving by name is what makes the two layouts one reader, and it is why a header that does NOT name
# the column returns null below rather than a verdict.
WORN_EVIDENCE_BY_MODEL: dict[str, tuple[str, str]] = {
    "H10": ("Polar_H10_*_HR.txt", "HR [bpm]"),
    "VeritySense": ("Polar_VeritySense_*_PPI.txt", "PP-interval [ms]"),
    "O2Ring-S": ("Wellue_O2Ring-S_*_SPO2.csv", "Oxygen Level"),
}


# ── THE OPERATOR'S TIME SYNC is not the daemon's doing ─────────────────────────────────────────────────
# The monitor's sync button (`POST /api/timesync/all`) runs an offline-recording op per Polar, several in
# sequence, and each pauses live capture: a real loss that the journal names only as `offline-recording op —
# live capture paused`, i.e. `daemon:pull paused live`, which SOLID-NIGHT scores as a DAEMON REGRESSION. On
# 2026-09-24 one press (22:00:54) cost the night an H10 continuity FAIL that way. The press is its own cause.
# ⚠️ The access log is written at request COMPLETION (journal 22:01:17); the request START is in its brackets
# (`[24/Sep/2026:22:00:54 -0400]`). The event is dated from the brackets, so it precedes the pauses it caused.
OPERATOR_TIMESYNC = "operator:time-sync"
TIMESYNC_NEEDLE = "POST /api/timesync"
TIMESYNC_TAIL_S = 60.0  # CHOSEN: 2026-09-24's pauses ran to 48 s after the request completed
# ── AN EVENT-LOOP STALL names no device, and it is the daemon's doing ──────────────────────────────────────
# The loop monitor's warning (`event loop stalled 15682 ms — every live stream's host stamps waited behind
# whatever held it`) carries no device name or address, so the per-device key filter dropped every one, and
# a gap the stall opened read `unattributed` with `daemon_caused_min: 0`. Measured on vigil (residue
# 2026-10-13-the-stall-that-tore-the-ring-is-invisible-to-the-attribution): five of night 10-12's six ring
# gaps, and on 10-18 a 17 s ring gap at 03:45:57 under a 15.7 s stall that began 1.3 s after it.
# ⚠️ The warning is logged when the loop WAKES, i.e. at the stall's END; the line states its own length,
# so the event is dated at the stall's START, the moment the cause began. A stall with no gap near it adds
# nothing: a cause bin attributes gaps and never counts a stall as loss (11 stalls on 10-12, 5 gaps).
# ⚠️ The monitor rate-limits the warning to one per 300 s, so a stall it suppressed stays invisible here.
LOOP_STALL = "daemon:event-loop stall"
LOOP_STALL_NEEDLE = "event loop stalled"
_LOOP_STALL_MS = re.compile(r"event loop stalled (\d+) ms")

# 🔴 THE BIN IS A SAMPLE, AND THE ARTIFACT NOW SAYS SO. The caveat above lived here as a comment, so a
# reader of `LOSS-AUDIT.json` saw `daemon:event-loop stall` events with nothing to tell them what the
# set covers — and an `unattributed` gap may sit beside a stall the journal never printed.
# ⚠️ AND THE SUPPRESSION IS NOT DERIVABLE FROM THE JOURNAL, though the warning line makes it look free:
# the line states `stalls so far: N`, but `capture._LOOP_LAG_STALL_MS` COUNTS a stall at 100 ms while
# `capture._LOOP_LAG_WARN_MS` LOGS one at 1000 ms. Those are two populations, so N minus the lines seen
# mixes a stall that never logs with one the limiter dropped (§🧾). `suppressed` is therefore `null`
# with its reason named (§∅) and never a derived count.
# ⚠️ THE RECORD DOES EXIST, and the reason names where: the daemon's own `loop` status block carries the
# live counter. Measured on vigil 2026-10-13 over one 90 s loss poll — the journal printed ONE line
# reading `stalls so far: 5`, while `/api/state`'s `loop` block reached `stalls 11` in the same window.
# This file reads the journal, so it quotes the pointer rather than a count it cannot take.
LOOP_STALL_LOGGED_MS = 1000.0  # mirrors capture._LOOP_LAG_WARN_MS — the drift guard is in the tests
LOOP_STALL_COUNTED_MS = 100.0  # mirrors capture._LOOP_LAG_STALL_MS
LOOP_STALL_WARN_EVERY_S = 300.0  # mirrors capture._LOOP_LAG_WARN_EVERY_S
LOOP_STALL_SUPPRESSED_REASON = (
    "two populations: the daemon counts a stall at %.0f ms and logs one at %.0f ms, capped at one line "
    "per %.0f s, so the journal cannot separate a suppressed stall from one that never logs; the live "
    "count is in the daemon's own loop status block, not here"
) % (LOOP_STALL_COUNTED_MS, LOOP_STALL_LOGGED_MS, LOOP_STALL_WARN_EVERY_S)


def stall_sample() -> dict:
    """What the `daemon:event-loop stall` bin covers, published beside the gaps it attributes.

    Pre-stated and constant: these are the daemon's own thresholds, not a reading of the night. So the
    object describes the SAMPLE and never counts it — `suppressed` stays `null` for the reason the
    comment above measures."""
    return {
        "cause": LOOP_STALL,
        "logged_at_or_over_ms": LOOP_STALL_LOGGED_MS,
        "counted_at_or_over_ms": LOOP_STALL_COUNTED_MS,
        "at_most_one_line_per_period_s": LOOP_STALL_WARN_EVERY_S,
        "suppressed": None,
        "suppressed_reason": LOOP_STALL_SUPPRESSED_REASON,
    }


# ── WHO HELD THE LOOP — the attribution the bin above cannot give ─────────────────────────────────────
# `loop_monitor` measures the ONE shared resource and names no holder, which is why the bin's own warning
# reads "whatever held it". The daemon carries two instruments that DO name one: `capture.SlowCallbackWatch`
# names the CALLBACK in a journal line, and `capture.stall_sampler_watch` names the THREADS in a row
# appended to `<night>/STALLS.jsonl`. Both are OFF by default, because arming either is a `config.yaml`
# key on the box, and residue `2026-09-25-qc-poll-still-stalls-the-loop-without-tracing` is open on that
# arming decision.
# 🔴 BUT NEITHER INSTRUMENT HAD A READER, so an armed night published `daemon:event-loop stall` and no
# holder: the callback line stayed prose in journald, and nothing in this repo opened `STALLS.jsonl` at
# all. That is the half of the row that needs no decision — a night that WAS armed must answer from its
# own artifact, for the reason `clock_events` states: journald rotates and the verdict side has no journal.
# 🔴 WHY `armed` IS THREE-VALUED (§∅). "The instrument was off" and "the instrument was on and nothing
# ran long" are the two readings that row was created by confusing, and no count separates them, because
# both produce zero names. `armed: false` with `events: null` is the first. `armed: true` with
# `events: {}` is the second, and it is a FINDING about where the stall is not. `armed: null` is neither
# read: the window carries no ON or OFF line, which the daemon logs at START.
# ⚠️ ROWS OUTRANK AN UNREAD JOURNAL. A `STALLS.jsonl` holding rows can only have been written by an armed
# sampler, so the file establishes arming on its own. The window reaches back 6 h from the night's date
# while the file sits beside the night for as long as the night does.
# ⚠️ THE ROWS ARE A SAMPLE TOO, for the same reason the bin above is: the sampler caps each night at
# `max_rows` and counts what it dropped past the cap. Both travel, so a reader never mistakes a capped
# file for the night's whole set.
SLOW_CB_ON_NEEDLE = "slow-callback watch: ON"
SLOW_CB_OFF_NEEDLE = "slow-callback watch: OFF"
_SLOW_CB = re.compile(r"slow callback: (.+?) held the loop (\d+) ms")
SAMPLER_ON_NEEDLE = "stall sampler: ON"
SAMPLER_OFF_NEEDLE = "stall sampler: OFF"
STALLS_FILE = "STALLS.jsonl"
STALL_UNREAD_REASON = (
    "the window carries neither the ON nor the OFF line this instrument logs at daemon start, so whether "
    "it was armed this night is unread — not that it was off"
)
SLOW_CB_OFF_REASON = (
    "the callback watch was off this night (config `slow_callback.enabled` false), so no callback was named"
)
SAMPLER_OFF_REASON = (
    "the stall sampler was off this night (config `stall_sampler.enabled` false), so no thread was named"
)


def callback_watch(lines) -> dict:
    """Which callbacks held the loop past the daemon's own stall threshold, from the journal.

    A slow-callback line is itself proof the watch was armed, so an event outranks the ON/OFF pair. The
    pair is read LAST-WINS otherwise: a daemon restart inside the window can arm or disarm it, and the
    state the window ends in is the one its rows describe."""
    last: bool | None = None
    events: dict[str, dict] = {}
    seen_event = False
    for ln in lines:
        m = _SLOW_CB.search(ln)
        if m is not None:
            seen_event = True
            rec = events.setdefault(m.group(1), {"n": 0, "worst_ms": 0.0})
            rec["n"] += 1
            rec["worst_ms"] = max(rec["worst_ms"], float(m.group(2)))
            continue
        if SLOW_CB_ON_NEEDLE in ln:
            last = True
        elif SLOW_CB_OFF_NEEDLE in ln:
            last = False
    if seen_event or last is True:
        return {"armed": True, "events": events, "reason": None}
    if last is False:
        return {"armed": False, "events": None, "reason": SLOW_CB_OFF_REASON}
    return {"armed": None, "events": None, "reason": STALL_UNREAD_REASON}


# A STACK SAMPLED LATE NAMES A DIFFERENT MOMENT. The watch ticks every `SAMPLE_INTERVAL_S`, and it opens
# an episode on the first tick at or over the bar, so a healthy episode's stack lands within about one
# tick of the bar. A stall that holds the GIL leaves no tick inside itself: the sampler thread cannot
# run, and the stack it finally takes names where the main thread sat when the GIL CAME BACK. Residue
# `2026-12-08-the-1536-ms-stall-is-a-swap-in-under-a-gil-holding-walk` measured one: a first sample
# 1036.5 ms past a 500 ms bar with `samples: 1`, under a swap-in episode that moved 79 percent of the
# resident set out of memory. Two missed ticks is the line, and the same row measured the population it
# separates: 2 of 835 rows over 6 nights land more than 200 ms past the bar, against a median of 48.4 ms
# and a p99 of 104.2 ms. The bar is PRE-STATED here, never derived from the night it judges.
#: Ticks of the sampler's own period that a stack may land past the bar and still name the holder.
LATE_STACK_BAR_TICKS = 2
#: The period behind every row written before `interval_ms` existed. That field arrived with the 25 ms
#: cadence, so an older row kept the 100 ms one. Grading those rows against TODAY's constant moves 409
#: of the 845 rows the box holds from on-time to late without one stall changing, which is why the bar
#: follows the row and not the build.
LEGACY_INTERVAL_MS = 100.0
#: The bar for a row THIS build writes. A row states its own period, so grade with `stack_bar_ms(row)`.
LATE_STACK_BAR_MS = LATE_STACK_BAR_TICKS * _stall.SAMPLE_INTERVAL_S * 1000.0


def stack_bar_ms(row: dict) -> float:
    """This row's late-stack bar, from the period the ROW declares.

    A row with no readable `interval_ms` came from a build that ticked every `LEGACY_INTERVAL_MS`, so it
    is graded against that period. The bar stays PRE-STATED either way: two ticks of the period that
    produced the row, never a figure read off the night it judges."""
    iv = row.get("interval_ms")
    if not isinstance(iv, (int, float)) or isinstance(iv, bool) or iv <= 0:
        return LATE_STACK_BAR_TICKS * LEGACY_INTERVAL_MS
    return LATE_STACK_BAR_TICKS * float(iv)


def stall_rows_keys() -> tuple[str, ...]:
    """The key set `stall_rows` carries on EVERY path — the absent-file path included, so a consumer
    never meets a KeyError on a night when the sampler was off."""
    return (
        "present",
        "rows",
        "torn_lines",
        "worst_lag_ms",
        "threads",
        "rows_without_stacks",
        "capped",
        "dropped_past_cap",
        "late_stack_threads",
        "rows_with_a_late_stack",
        "rows_with_an_ungraded_stack",
        "late_stack_bar_ms",
        "late_stack_bars_ms",
        "loop_frames",
        "rows_without_a_loop_stack",
    )


def _stack_lateness_ms(row: dict) -> float | None:
    """How far past the bar this episode's stack landed, or None when the row cannot say.

    ∅ ABSENCE IS NULL: a 0 here means the stack landed ON the bar, which is the healthy case, so a row
    that carries no `sampled_at_lag_ms` must never read as one. The sampler added that field after the
    build that vigil runs, so an older night answers None and the caller counts it as ungraded."""
    at = row.get("sampled_at_lag_ms")
    bar = row.get("threshold_ms")
    if not isinstance(at, (int, float)) or not isinstance(bar, (int, float)):
        return None
    if isinstance(at, bool) or isinstance(bar, bool):
        return None
    return float(at) - float(bar)


def stall_rows(night_dir: str) -> dict:
    """The stall sampler's own rows for this night, summarised from `<night>/STALLS.jsonl`.

    `present: False` is an absent file, which is NOT "no stall": the sampler writes nothing at all when
    it is off. A torn final line is skipped rather than raising — the file is appended by a live daemon,
    so the last line can be half-written when this reads it."""
    path = os.path.join(night_dir, STALLS_FILE)
    rows: list[dict] = []
    torn = 0
    try:
        with open(path, encoding="utf-8") as fh:
            for ln in fh:
                ln = ln.strip()
                if not ln:
                    continue
                try:
                    r = json.loads(ln)
                except ValueError:
                    torn += 1
                    continue
                if isinstance(r, dict):
                    rows.append(r)
    except OSError:
        # The SAME keys on every path, all null: a consumer that reads `worst_lag_ms` must not meet a
        # KeyError on the night the sampler was off, which is most of them.
        out = dict.fromkeys(stall_rows_keys(), None)
        out["present"] = False
        return out
    # THE MARK OF A CLEAN END IS NO STALL. A night that reached its cap and dropped nothing ends with a
    # closing row that holds no episode. It answers for the count past the cap below, and for nothing else.
    stalls = [r for r in rows if r.get("no_episode") is not True]
    # A tally, never an absence reading: `Counter` keeps the zero default out of the code the
    # astgrep rule reads, and a thread with no stall simply has no key.
    threads: collections.Counter[str] = collections.Counter()
    late_threads: collections.Counter[str] = collections.Counter()
    #: THE LOOP THREAD'S OWN INNERMOST FRAME, apart from every other thread's. `threads` tallies each
    #: sampled thread once per row, so an idle executor weighs the same as the frame that held the loop.
    loop_frames: collections.Counter[str] = collections.Counter()
    loopless = 0
    stackless = 0
    late = 0
    ungraded = 0
    # EVERY BAR THIS NIGHT APPLIED. A daemon that restarted across a cadence change writes rows under two
    # periods, so one summary number would name a bar that half the rows never met.
    bars: set[float] = set()
    for r in stalls:
        stacks = r.get("stacks")
        over = _stack_lateness_ms(r)
        bar = stack_bar_ms(r)
        if over is None:
            ungraded += 1
        else:
            bars.add(bar)
        if not stacks:
            stackless += 1
        else:
            # THE LATE STACKS GO IN THEIR OWN TALLY. Folding one into `threads` publishes the frame the
            # loop reached AFTER the stall as the frame that held it, which is the one reading a stall
            # report must never offer. An UNGRADED row keeps the old home: a build that writes no
            # `sampled_at_lag_ms` leaves the grade unreadable, and that is reduced coverage of the
            # grading rather than a measured discontinuity, so `rows_with_an_ungraded_stack` says how
            # much of `threads` carries no grade.
            into = late_threads if over is not None and over > bar else threads
            for v in stacks.values():
                if isinstance(v, dict):
                    frames = v.get("frames") or []
                    key = f"{v.get('thread')}:{frames[0]}" if frames else str(v.get("thread"))
                    into[key] += 1
            # A late stack names no holder, so it joins neither tally. A row from an older build, or
            # one whose loop thread left no frame, counts apart: that is reduced coverage, not a zero.
            if into is threads:
                loop = stacks.get(r.get("loop_thread")) if isinstance(r.get("loop_thread"), str) else None
                loop_top = (loop.get("frames") or [None])[0] if isinstance(loop, dict) else None
                if loop_top:
                    loop_frames[loop_top] += 1
                else:
                    loopless += 1
        if over is not None and over > bar:
            late += 1
    # §∅ PER FIELD. A row with no readable `lag_ms` (a torn or older-shaped record) measured no lag, so
    # rows that ALL lack one publish no worst lag, never the 0.0 a calm night reads.
    lags = [float(r["lag_ms"]) for r in stalls if isinstance(r.get("lag_ms"), (int, float))]
    # What the sampler says it dropped past its own row cap. Every sampler build writes `dropped_before`
    # on every row, so rows that ALL lack it come from no sampler and say nothing: None. An EMPTY file
    # stays a measured 0, because the sampler drops nothing until it has written its cap of rows.
    drops = [r["dropped_before"] for r in rows if isinstance(r.get("dropped_before"), int)]
    dropped = max(drops) if drops else (None if rows else 0)
    # WXT-13 (Shrike 847 S3): THE ROW THAT REACHES THE CAP CARRIES 0 BY CONSTRUCTION. Only the closing
    # row that `run` writes when the night ends carries the count past the cap. A capped file with no
    # closing row lost an unknown count, so it publishes None, never the 0 of its capped row. Each
    # closing row counts from the one before it, so a file with two of them lost their SUM.
    #
    # EACH CAPPED RUN OWES ITS OWN CLOSING ROW. A daemon that starts again in the same night appends to
    # this file. A run that reached the cap and stopped hard lost an unknown count, and the closing row
    # of another run does not answer for it. A run writes ONE capped row before its closing row.
    if any(bool(r.get("capped")) for r in rows):
        # The count of a closing row, or None for a capped row that waits for one.
        ends: list[int | None] = []
        for r in rows:
            if r.get("closes_cap") is True and type(r.get("dropped_before")) is int:
                ends.append(r["dropped_before"])
            elif r.get("capped"):
                ends.append(None)
        cut = any(end is None and after is None for end, after in itertools.pairwise([*ends, None]))
        dropped = None if cut else sum(end for end in ends if end is not None)
    return {
        "present": True,
        "rows": len(stalls),
        "torn_lines": torn,
        "worst_lag_ms": round(max(lags), 1) if lags else None,
        "threads": dict(threads),
        "rows_without_stacks": stackless,
        "loop_frames": dict(loop_frames),
        #: Rows with a graded-on-time stack that name no loop thread, or whose loop thread left no frame.
        "rows_without_a_loop_stack": loopless,
        "capped": any(bool(r.get("capped")) for r in rows),
        "dropped_past_cap": dropped,
        "late_stack_threads": dict(late_threads),
        "rows_with_a_late_stack": late,
        "rows_with_an_ungraded_stack": ungraded,
        #: One number only when every graded row shares a period (§∅: `None` says the night carries more
        #: than one bar, or that no row could be graded at all). `late_stack_bars_ms` lists what applied.
        "late_stack_bar_ms": next(iter(bars)) if len(bars) == 1 else None,
        "late_stack_bars_ms": sorted(bars),
    }


def stall_attribution(lines, night_dir: str) -> dict:
    """Who held the loop this night, from both instruments, or a named reason for each that was not armed.

    `lines` is `None` when journalctl could not be read. That leaves the callback half unread while the
    sampler half still answers from the file beside the night, so the two halves carry their own state
    rather than one shared `None`."""
    cb = callback_watch(lines) if lines is not None else {"armed": None, "events": None, "reason": STALL_UNREAD_REASON}
    sampler = dict(stall_rows(night_dir))
    armed: bool | None = None
    for ln in lines or []:
        if SAMPLER_ON_NEEDLE in ln:
            armed = True
        elif SAMPLER_OFF_NEEDLE in ln:
            armed = False
    if sampler["rows"]:
        armed = True  # rows can only come from an armed sampler, whatever the journal reached back to
    sampler["armed"] = armed
    sampler["reason"] = None
    if armed is False:
        sampler["reason"] = SAMPLER_OFF_REASON
    elif armed is None:
        sampler["reason"] = STALL_UNREAD_REASON
    elif not sampler["present"]:
        # Armed and no file: the sampler writes on its FIRST stall, so this is a measured zero rather
        # than an absence. Keeping it `null` here would hide the one state that says the loop was clean.
        sampler["rows"] = 0
        sampler["reason"] = "armed, and no stall reached the sampler's threshold, so it wrote no file"
    return {"callback_watch": cb, "stall_sampler": sampler}


def read_stall_attribution(since: _dt.datetime, until: _dt.datetime, night_dir: str, run=subprocess.run) -> dict:
    """`stall_attribution` over the window's journal, with the sampler's file read beside the night.

    Never `None` as a whole, unlike the readers above: an unreadable journal leaves the callback half
    unread and the sampler half still answers from the file, so each half carries its own state."""
    lines: list[str] | None = None
    try:
        r = run(
            [
                "journalctl",
                "-u",
                "tepna-capture",
                "--no-pager",
                "-o",
                "short-iso",
                "--since",
                since.strftime("%Y-%m-%d %H:%M:%S"),
                "--until",
                until.strftime("%Y-%m-%d %H:%M:%S"),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        r = None
    if r is not None and r.returncode == 0:
        lines = r.stdout.split("\n")
    return stall_attribution(lines, night_dir)


_ACCESS_START = re.compile(r"\[(\d{2})/([A-Z][a-z]{2})/(\d{4}):(\d{2}):(\d{2}):(\d{2}) [+-]\d{4}\]")
_MONTHS = {
    m: i + 1 for i, m in enumerate(("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"))
}


def _access_start(line: str) -> _dt.datetime | None:
    """The request START of an access-log line (local time, as written), or None when it carries none."""
    a = _ACCESS_START.search(line)
    if a is None or a.group(2) not in _MONTHS:
        return None
    d, mon, y, hh, mm, ss = a.groups()
    return _dt.datetime(int(y), _MONTHS[mon], int(d), int(hh), int(mm), int(ss))


# SOLID-NIGHT §A5's RECORD SET, which is NOT `KINDS` above and must never be folded into it. `KINDS` bins a
# journal line as the CAUSE of a gap; these four phrases record that a CLOCK EVENT happened, whether or not
# any gap followed. The brief is explicit about every phrase and about why: matching `off host` alone missed
# the `device clock JUMPED` line that recorded 2026-08-18, and the tripwire then flagged a night the daemon
# had logged. A FAILED re-sync is still a record that a clock event happened — the attempt reached the
# device's clock whether or not it landed — so `re-sync busy` and `device clock unreadable` are records too.
CLOCK_EVENT_PHRASES: tuple[str, ...] = (
    "off host (tolerance",
    "device clock JUMPED",
    "re-sync busy",
    "device clock unreadable",
)


def read_clock_events(
    since: _dt.datetime, until: _dt.datetime, run=subprocess.run
) -> list[tuple[_dt.datetime, str, str]] | None:
    """`[(local stamp, the phrase matched, the raw line)]` for the night's clock-event lines, or None when
    journalctl is unavailable.

    ONE PASS FOR THE WHOLE NIGHT, not one per device, and the caller filters by device afterwards: the
    phrases carry the device in the line itself, and `read_journal` above is already a subprocess per
    device. Making this a second per-device call would double the audit's process count for a record set
    that is a handful of lines a night — measured on vigil 2026-09-28, the whole window holds exactly ONE
    (`device clock unreadable`), and none of the other three.

    🔴 WHY THIS HAS TO BE PERSISTED AT ALL. `LOSS-AUDIT.json` has always written `journal: "read"` — a
    STATUS, not the lines — so after the audit ran, "did the box record a clock event at 04:08?" was
    unanswerable from the night's own files, and journald rotates. SOLID-NIGHT §A5's tripwire must not
    fire on a step the box DID record, and the verdict side has no journal of its own. So the component
    that already reads the journal writes what it read, beside the night, like every other piece of
    evidence.

    None, never `[]`, when the journal cannot be read: an empty list means "no clock event was recorded"
    and would license the tripwire to fire, while "the record set could not be read" must stop it (§∅)."""
    try:
        r = run(
            [
                "journalctl",
                "-u",
                "tepna-capture",
                "--no-pager",
                "-o",
                "short-iso",
                "--since",
                since.strftime("%Y-%m-%d %H:%M:%S"),
                "--until",
                until.strftime("%Y-%m-%d %H:%M:%S"),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    out: list[tuple[_dt.datetime, str, str]] = []
    for ln in r.stdout.split("\n"):
        m = re.match(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})", ln)
        if not m:
            continue
        for phrase in CLOCK_EVENT_PHRASES:
            if phrase in ln:
                out.append((_dt.datetime.fromisoformat(m.group(1)), phrase, ln))
                break
    out.sort(key=lambda r: r[0])
    return out


# ── A JOB THE BOX DECLARES FOR ITSELF IS A SPAN, NOT A LINE ───────────────────────────────────────────
#
# `KINDS` bins ONE line as a gap's cause, and every needle in it names the device in that same line. A
# job the box starts for ITSELF names no device, logs a START and an END, and what tore the ring sat
# BETWEEN them. Measured on the night of 2026-10-12→13 (residue
# `2026-10-13-the-stall-that-tore-the-ring-is-invisible-to-the-attribution`): five of the ring's six gaps
# start inside a `solid-night … — re-judged` … `solid-night <date> PASS|FAIL|UNKNOWN` bracket, 33–60 s
# after the bracket's first line, while the `event loop stalled` warning inside the same bracket sits
# 5–26 s before each gap. The stall line is one SAMPLE of the job's occupancy and never the cause, and no
# window around it reaches the gap: `ATTRIB_FORWARD_S` is 3 s and `ATTRIB_WINDOW_S` 15 s, each by its own
# measurement.
#
# ⚠️ THE ROW STATES ITS OWN TRAP, AND THE KEY IS WHAT KEEPS THIS OUT OF IT. Eleven stalls fell inside
# that night's window and five opened a gap, so a bin keyed on the STALL would claim every stall as loss.
# This bin is keyed on the JOB the box declares, and it reaches only a gap whose START falls inside one.
# Measured over the captures tree, 117 closed brackets between 2026-08-30 and 10-19: the ring carries 30
# unattributed gaps and 5 of them start inside a bracket, against 0.097 expected if its gaps fell
# uniformly over its 222.9 h of coverage, of which the brackets hold 2605 s (0.325 %) — an enrichment of
# 52x. The Polar streams see the same 2605 s and 0 of their 17 unattributed gaps start inside one. That
# asymmetry IS the mechanism: the ring is POLLED and its reply carries at most 250 samples, about 2 s, so
# a backlog deeper than that is discarded by the ring with no error and no gap marker
# (`O2RING-FREEZE-SURVIVAL-2026-10-13-BRIEF` §1, from `oxyii.py:933`), while a PMD stream's device
# buffer replays it late and #3168's delay test already calls that a delay.
#
# 🔴 WHAT BOUNDS THAT POPULATION: THE WORK RAN IN THIS PROCESS. Measured read-only on vigil
# 2026-10-28 over the 70 stored audits and the journal (residue
# `2026-10-25-the-re-judge-tear-population-is-one-night-under-an-unnamed-condition`). #3554 moved the
# audit, the verdict and the wear scan into the poll's child (`_qc_offload` →
# `qc_child.audit_and_compose`), and the journal's `code_moved` lines date the first poll running it to
# 2026-10-13T14:27. journald holds 331 distinct brackets (2026-10-12 20:01 → 2026-10-28 11:31). 215 of
# them overlap no ring coverage at all, so they could tear nothing: the ring was not streaming. Of the
# 116 that do overlap it, ALL TEN pre-offload brackets carry a ring discontinuity — 5 gaps this bin
# attributes and 9 the witness called late delivery — and ALL 106 post-offload brackets carry none.
#
# ⚠️ ERA AND NIGHT ARE CONFOUNDED, and no read of the box separates them: journald retains nothing
# before 2026-10-11 and an older night's re-judge reads an empty window, so every observable pre-offload
# bracket falls on ONE night. Three things carry the reading past that coincidence. #2936 measured the
# same shape for the night-QC scan — a thread sharing the interpreter lock stalled every stream 1–5 s at
# each poll. The tear sits 28–57 s INSIDE the bracket, never at its edges. And it reaches the polled
# ring alone.
#
# KEEP THE BIN. A clean bin over 106 exposed brackets is this instrument's measurement, not its absence.
#
# The cap is the instrument's own bound. A start whose end line never arrives would otherwise swallow
# every line until the next verdict, and measuring the same brackets WITHOUT a cap put one at 87,982 s.
# 117 of 135 brackets close inside it (median 49 s, p90 66 s, max 89 s) and 18 are abandoned.
JOB_SPAN_CAP_S = 300.0
JOB_SPANS: tuple[tuple[str, str, str], ...] = (
    (
        "daemon:solid-night re-judge",
        r"solid-night: .* — re-judged",
        r"solid-night: \d{4}-\d{2}-\d{2} (?:PASS|FAIL|UNKNOWN)",
    ),
)


def read_job_spans(
    since: _dt.datetime, until: _dt.datetime, run=subprocess.run
) -> list[tuple[_dt.datetime, _dt.datetime, str]] | None:
    """`[(start, end, cause)]` for the box's own declared jobs in the window, or None when journalctl is
    unavailable.

    ONE PASS FOR THE NIGHT, like `read_clock_events` and for its reason: the lines name no device, so a
    per-device call would read the same lines again for every device.

    `None`, never `[]`, when the journal cannot be read — "no such job ran" may attribute a gap to the
    box and "nobody looked" may not (§∅). A bracket whose END never arrives is DROPPED rather than
    widened: an open span would reach every later gap, and the cap is what the measurement above bounds."""
    try:
        r = run(
            [
                "journalctl",
                "-u",
                "tepna-capture",
                "--no-pager",
                "-o",
                "short-iso",
                "--since",
                since.strftime("%Y-%m-%d %H:%M:%S"),
                "--until",
                until.strftime("%Y-%m-%d %H:%M:%S"),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    pats = [(cause, re.compile(a), re.compile(b)) for cause, a, b in JOB_SPANS]
    open_at: dict[str, _dt.datetime] = {}
    out: list[tuple[_dt.datetime, _dt.datetime, str]] = []
    for ln in r.stdout.split("\n"):
        m = re.match(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})", ln)
        if not m:
            continue
        ts = _dt.datetime.fromisoformat(m.group(1))
        for cause, start_re, end_re in pats:
            held = open_at.get(cause)
            if held is not None and (ts - held).total_seconds() > JOB_SPAN_CAP_S:
                del open_at[cause]
                held = None
            if start_re.search(ln):
                open_at[cause] = ts
            elif held is not None and end_re.search(ln):
                out.append((held, ts, cause))
                del open_at[cause]
    out.sort()
    return out


def journal_shape(lines, span_s: float | None) -> dict | None:
    """The night journal's SHAPE, or `None` when the journal could not be read.

    `None`, never a zeroed record: "the journal holds no flood" and "nobody looked" are different facts,
    and only the first may clear a night (§∅). `span_s` may be `None` — then the two RATE findings are
    `None` and the share finding still stands, because a share needs no clock.

    Streams `lines`, keeping a counter of TEMPLATES and no line bodies, so a 415,161-line night costs a
    few hundred entries rather than the 40 MB it arrived as."""
    if lines is None:
        return None
    counts: dict[str, int] = {}
    total = 0
    errors = 0
    for ln in lines:
        if not ln.strip():
            continue
        total += 1
        if " ERROR " in ln or ln.startswith("ERROR "):
            errors += 1
        t = _JOURNAL_NUM.sub("#", _JOURNAL_STAMP.sub("", ln).strip())[:_JOURNAL_TEMPLATE_CHARS]
        counts[t] = counts.get(t, 0) + 1
    if total == 0:
        # READ, and empty. A real state: the unit logged nothing in the window. Distinct from `None`.
        return {
            "lines": 0,
            "templates": 0,
            "span_s": span_s,
            "top": [],
            "dominant_share": None,
            "top_share": None,
            "lines_per_s": None,
            "error_lines": 0,
            "error_per_s": None,
            "findings": ["empty"],
        }
    ranked = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:JOURNAL_TOP_N]
    top = [{"template": t, "count": c, "share": round(c / total, 4)} for t, c in ranked]
    top_share = sum(c for _, c in ranked) / total
    lps = total / span_s if span_s else None
    eps = errors / span_s if span_s else None
    # Each finding NAMES what was measured and nothing more; none claims a cause. They are independent,
    # and all three can hold at once — the flooded night held all three — so this is a list, not a
    # severity. `top` carries the repeating messages verbatim so the morning's reader sees the LINE.
    findings: list[str] = []
    if total >= JOURNAL_MIN_LINES and top_share >= JOURNAL_TOP_SHARE:
        findings.append("uniform")
    if lps is not None and lps >= JOURNAL_LINES_PER_S:
        findings.append("flooded")
    if eps is not None and eps >= JOURNAL_ERROR_PER_S:
        findings.append("error-rate")
    return {
        "lines": total,
        "templates": len(counts),
        "span_s": round(span_s, 1) if span_s else span_s,
        "top": top,
        "dominant_share": round(ranked[0][1] / total, 4),
        "top_share": round(top_share, 4),
        "lines_per_s": round(lps, 4) if lps is not None else None,
        "error_lines": errors,
        "error_per_s": round(eps, 4) if eps is not None else None,
        "findings": findings,
    }


def read_journal_shape(since: _dt.datetime, until: _dt.datetime, run=subprocess.run) -> dict | None:
    """`journal_shape` over the capture unit's whole window, or `None` when journalctl is unavailable.

    A SECOND pass over the same window as `read_clock_events`, deliberately. That reader returns a
    FILTERED record set — four phrases — and a share needs the denominator, every line the unit wrote.
    Folding both into one call would mean either returning two unrelated things from one function or
    filling a dict in place; one more read-only `journalctl` for the night is the cheaper price, and the
    audit already makes one per device."""
    try:
        r = run(
            [
                "journalctl",
                "-u",
                "tepna-capture",
                "--no-pager",
                "-o",
                "short-iso",
                "--since",
                since.strftime("%Y-%m-%d %H:%M:%S"),
                "--until",
                until.strftime("%Y-%m-%d %H:%M:%S"),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    return journal_shape(r.stdout.split("\n"), (until - since).total_seconds())


#: Hours from the night's midnight to the end of the probe's journal window: the band ends at 10:00 on the
#: next day, and one more hour holds a night whose clock moved. A trace after the band declares nothing.
PROBE_WINDOW_END_H = 24 + nightqc._NIGHT_END_H + 1


def read_probe_armed(
    since: _dt.datetime, until: _dt.datetime, run=subprocess.run
) -> list[tuple[_dt.datetime, str]] | None:
    """`[(local stamp, the raw line)]` for the window's `heap probe:` lines, or `None` when
    journalctl is unavailable. `probe_night.trace_spans` reads the traces from them.

    WHY THE AUDIT CARRIES THIS AT ALL (SOLID-NIGHT-COWEAR-AND-PROBE §2). The heap probe injects
    event-loop stalls of 1-12 s on purpose, so a night it traced cannot be judged solid or not solid —
    and the judge keeps no journal, by design. The component that already reads the journal for this
    night writes what it read, beside the night, exactly as `read_clock_events` does and for the same
    reason: journald rotates, and a night must stay answerable from its own files.

    THE WINDOW STARTS WITH THE AUDIT'S OWN (`audit_window`: the night's date minus 6 h), because a trace can
    start before the band. It ends after the band does (`PROBE_WINDOW_END_H`), and so after the audit's own
    window, which ends a few seconds after the band.

    `None`, never `[]`, when the journal cannot be read: `[]` says no probe line, which lets the
    ordinary judge run, and the two must not collapse (§∅)."""
    try:
        r = run(
            [
                "journalctl",
                "-u",
                "tepna-capture",
                "--no-pager",
                "-o",
                "short-iso",
                "--since",
                since.strftime("%Y-%m-%d %H:%M:%S"),
                "--until",
                until.strftime("%Y-%m-%d %H:%M:%S"),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    out: list[tuple[_dt.datetime, str]] = []
    for ln in r.stdout.split("\n"):
        if _probe.PROBE_NEEDLE not in ln:
            continue
        m = re.match(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})", ln)
        if m:
            out.append((_dt.datetime.fromisoformat(m.group(1)), ln))
    out.sort(key=lambda r: r[0])
    return out


def read_journal(
    name: str | tuple[str, ...], since: _dt.datetime, until: _dt.datetime, run=subprocess.run
) -> list[tuple[_dt.datetime, str]] | None:
    """[(local stamp, cause)] for one device's lines in the window, or None when journalctl is unavailable.

    `name` is the device name, or every string that identifies the device in a log line — its name AND
    its address. The offline-op lines (`Polar <address>: offline-recording op — live capture paused`)
    carry ONLY the address: 8,369 of the 8,956 such lines on the box 2026-08-24 → 09-23, all invisible
    to a name-only match, so `daemon:pull paused live` could almost never fire."""
    keys = (name,) if isinstance(name, str) else tuple(k for k in name if k)
    try:
        r = run(
            [
                "journalctl",
                "-u",
                "tepna-capture",
                "--no-pager",
                "-o",
                "short-iso",
                "--since",
                since.strftime("%Y-%m-%d %H:%M:%S"),
                "--until",
                until.strftime("%Y-%m-%d %H:%M:%S"),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    out: list[tuple[_dt.datetime, str]] = []
    syncs: list[tuple[_dt.datetime, _dt.datetime]] = []
    for ln in r.stdout.split("\n"):
        m = re.match(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})", ln)
        if not m:
            continue
        if TIMESYNC_NEEDLE in ln:
            start = _access_start(ln)
            if start is not None:
                out.append((start, OPERATOR_TIMESYNC))
                syncs.append((start, _dt.datetime.fromisoformat(m.group(1)) + _dt.timedelta(seconds=TIMESYNC_TAIL_S)))
            continue
        if LOOP_STALL_NEEDLE in ln:
            ms = _LOOP_STALL_MS.search(ln)
            if ms is not None:
                woke = _dt.datetime.fromisoformat(m.group(1))
                out.append((woke - _dt.timedelta(milliseconds=int(ms.group(1))), LOOP_STALL))
            continue
        if not any(k in ln for k in keys) and "Starting tepna-capture" not in ln:
            continue
        for cause, needle in KINDS:
            if needle in ln:
                out.append((_dt.datetime.fromisoformat(m.group(1)), cause))
                break
    # a pause inside an operator's sync is the operator's, not the daemon's
    out = [
        (t, OPERATOR_TIMESYNC if c == "daemon:pull paused live" and any(a <= t <= b for a, b in syncs) else c)
        for t, c in out
    ]
    out.sort()
    return out


# ── DELAY IS NOT LOSS ─────────────────────────────────────────────────────────────────────────────────
# Gaps are found on the HOST stamps, and a batch that arrives LATE opens a host gap with every sample still in
# it. Measured on the H10, 2026-09-17 → 09-23: 16 of 55 unattributed gaps had a host step of 2.3–5.7 s and a
# DEVICE step of 0.008 s (one sample at 130 Hz), with PMD batches arriving inside each. Only 5 of the 16 had
# an `event loop stalled` warning within ±5 s, so the stall is corroboration, not the test. The device clock
# is the test: a host gap whose device step stays under DELAY_PERIODS sample periods is a DELAY (lost = 0);
# it is published as such and never enters `gaps`, `by_cause` or `lost_min`. A stream with no device clock
# (the ring's SPO2.csv) cannot tell the two apart, so every host gap there stays a gap: the honest default.
DEVICE_NS = "sensor timestamp [ns]"
DELAY_PERIODS = 1.5  # CHOSEN: a real loss drops ≥ 1 whole period; late delivery measured at 1.04 periods
_PERIOD_ROWS = 200  # positive device steps sampled to learn the stream's own period


def stream_scan(path: str) -> dict:
    """One pass over a stream file: its gaps, its delays, its span, and its own ENDPOINTS on both clocks.

    The endpoints are what a gaps-and-span scan alone could not report, and a fragmented night needs them. A gap BETWEEN
    two files is a real delivery event that no per-file scan can see — "sum the files' gaps" misses exactly
    the loss that made the night fragment — and judging it needs the previous file's last row and the next
    file's first row on the DEVICE clock as well as the host's (#3157: a delay is not a loss, and only the
    device counter tells them apart).

    Same cut and stamp parsing as the Nights index; the device column is found by HEADER name, per file,
    never by position."""
    cut = _ni._cadence_gap(path)
    gaps: list[tuple[_dt.datetime, float]] = []
    delays: list[tuple[_dt.datetime, float, int]] = []
    first = prev = None
    prev_dev = first_dev = None
    dev_col = None
    steps: list[int] = []
    period_ns = None
    with open(path, "rb") as fh:
        for raw in fh:
            line = raw.decode("utf-8", "replace")
            if line.startswith("Phone timestamp"):
                cols = [c.strip() for c in line.split(";")]  # a trailing newline, CR or space is not part of a name
                dev_col = cols.index(DEVICE_NS) if DEVICE_NS in cols else None
                continue
            stamp = _ni.parse_stamp(line)
            if stamp is None:
                continue
            dev = None
            if dev_col is not None:
                try:
                    dev = int(line.split(";")[dev_col])
                except (ValueError, IndexError):
                    dev = None  # a torn row carries no device time; the host gap is then judged as before
            if first is None:
                first = stamp
            if first_dev is None and dev is not None:
                first_dev = dev
            if prev is not None:
                g = (stamp - prev).total_seconds()
                step_ns = dev - prev_dev if dev is not None and prev_dev is not None else None
                if period_ns is None and step_ns is not None and step_ns > 0:
                    steps.append(step_ns)
                    if len(steps) >= _PERIOD_ROWS:
                        period_ns = sorted(steps)[len(steps) // 2]
                if g > cut:
                    if period_ns is not None and step_ns is not None and 0 <= step_ns < DELAY_PERIODS * period_ns:
                        delays.append((prev, g, step_ns))
                    else:
                        gaps.append((prev, g))
            prev = stamp
            if dev is not None:
                prev_dev = dev
    # ∅ A FILE WITH NO READABLE STAMP HAS NO SPAN. It used to report 0.0, which `audit_night` then
    # published as a measured worn span of zero minutes, so the night counted the device as checked.
    span = max(0.0, (prev - first).total_seconds()) if first is not None and prev is not None else None
    return {
        "gaps": gaps,
        "delays": delays,
        "span": span,
        "cut": cut,
        # the endpoints, on both clocks — None where the file carried neither a stamp nor a counter
        "first": first,
        "last": prev,
        "first_dev": first_dev,
        "last_dev": prev_dev,
        # the stream's own period, median of the first sampled positive steps; None on a file too short
        # to have learned one, in which case a boundary across it cannot be judged by the counter
        "period_ns": period_ns,
    }


#: The O2Ring's 0x04 frames, which carry the signal counter that witnesses a stall.
_RING_OXYFRAME = "Wellue_O2Ring-S_*_OXYFRAME.txt"
#: One count of `duration_s` is one second of produced signal, so the counter can only ever agree with a
#: gap to within its own quantum. A stall the ring produced signal across advances it by the gap's length
#: minus at most this; less than that and some of those seconds were never produced.
RING_WITNESS_TOL_S = 1.0


def signal_witness(night_dir: str) -> list[tuple[_dt.datetime, int]]:
    """`[(host stamp, duration_s)]` across every 0x04 frame file of the night, sorted by host stamp.

    WHAT THIS IS, PRECISELY. `duration_s` counts SECONDS OF SIGNAL THE RING PRODUCED, not seconds of
    time (residue 2026-09-06-ring-duration-counts-data-not-time). That is what makes it a witness here
    and it is also its limit: across a stall the ring produced nothing it advances by nothing, so
    "advanced by 13" and "13 s of time passed" are different claims and only the first is available.

    It is assembled across ALL of the night's frame files because the 0x04 stream fragments on its own
    schedule — 20 files beside a single `_SPO2.csv` on 2026-09-09 — so no one file brackets a given gap.

    🔴 READ BY HEADER NAME, through `oxyframe_samples`. This function used to take the counter from
    `parts[1]` while the module's own rule two screens down says `duration_s` and `ppg_n` are read by
    name, because `writers.OXYFRAME_COLUMNS` may grow and an index has no contract — and three writer
    tests had already moved onto the wrong column when `alarm_raw` was appended. A positional read of a
    grown layout does not fail; it witnesses a different field (residue
    `2026-10-28-the-signal-witness-reads-the-ring-counter-by-position`). The one behaviour that changes
    with it: a row before any header line is skipped, because without the header there is no column
    contract and guessing one is the defect itself.

    ⚠️ NOT the exported per-sample axis, which cannot answer this. The raw streams' `sensor timestamp
    [ns]` is DRAWN (`sample_index x 7,953,045 ns`, one delta value at 100.0 % across 16 files) and the
    `_SPO2.csv` primary carries no device column at all. The ring has a clock — an onboard RTC we
    discipline with `SET_UTC_TIME` — but its axis carries no per-sample readings of it, which is a
    different statement and the one the owner has asked for by name.
    """
    out: list[tuple[_dt.datetime, int]] = []
    for path in _recording_glob(night_dir, _RING_OXYFRAME):
        try:
            rows = oxyframe_samples(path)
        except OSError:
            continue  # one unreadable frame file is not the absence of a witness
        # a torn, blank or absent counter cell arrives as None from `_cell_int`; it is not a zero (§∅)
        out.extend((stamp, dur) for stamp, dur, _n in rows if dur is not None)
    out.sort()
    return out


#: How long after a gap the counter is allowed to settle before it is read. THE FIRST REPLY AFTER A
#: STALL IS NOT THE RING'S CURRENT STATE: it can be a frame queued before the stall, or a drain capped
#: at `oxyii.SAMPLES_A_CAP` records. The window is the replay ceiling below plus one 1.0 s poll, and it
#: is stated from those two numbers rather than fitted — on night 2026-10-12's 00:48 gap the settled row
#: arrived 1.2 s after the capped one (residue
#: `2026-10-28-the-signal-witness-lands-on-the-capped-first-reply-after-a-stall`).
RING_WITNESS_SETTLE_S = 3.0


def witness_judges(witness, t0: _dt.datetime, g: float) -> tuple[str, float | None]:
    """`(verdict, advance_s)` for one gap — `"undelivered"`, `"silence"` or `"unwitnessed"`.

    The counter's reading at or before the gap start against its SETTLED reading after the gap end:
    advancing by the gap's length (within one count) means the ring produced those seconds; not
    advancing means it produced nothing and they are gone.

    PRODUCTION AND DELIVERY ARE TWO CLAIMS AND THIS COUNTER ANSWERS ONLY THE FIRST. A gap the counter
    advanced across is signal the ring produced and we do not hold: `"undelivered"`. It is as absent
    from the recording as `"silence"` is, so the caller keeps both in the gap list and in loss, and the
    published name says which of the two it was. 🔴 THIS REVERSES #3168's `"delay"` BUCKET, which read
    the same advance as "only the delivery was lost" and took those minutes out of loss — a device-side
    claim ("the ring was fine") standing in for a recording-side one ("we have the seconds"). The
    attribution #3168 wanted is not lost with it: `by_cause` still names the daemon that stalled.

    AND NO REPORTED GAP COULD HAVE BEEN A LATE DELIVERY ANYWAY. A gap is reported only above the
    stream's own cadence cut, whose floor is `nights_index.GAP_S` = 2.0 s, and `RING_REPLAY_CEILING_S` is
    2.0 s — so every gap that reaches this function is longer than the deepest backlog one reply could
    carry. Both numbers are pre-stated and `test_no_reported_gap_can_fit_the_rings_replay_ceiling`
    fails if either moves, which is the day a delivered-late bucket would mean something again.

    `"unwitnessed"` — never `"silence"` — where the counter cannot answer, and the caller must not fold
    those minutes into loss. Three such cases: no frame file at all; no reading on one side of the gap;
    and a counter that went BACKWARDS, which is a new recording session rather than a small step, and
    then nothing about the old value bounds the new one.

    🔴 THE FIRST REPLY AFTER A STALL IS NOT THE READING. It can be a frame queued before the stall or a
    drain capped at the reply cap, so it under-reports what the ring produced. Measured read-only on
    vigil 2026-10-28 over night 2026-10-12's 00:48 gap: the last row before it reads 8465, the first row
    13.7 s later reads 8466, and the row 1.2 s after that reads 8480. Reading the first row alone
    answered `silence` with an advance of 1 and gave the reason "it produced nothing", which the next row
    refutes. So the reading is the HIGHEST count within `RING_WITNESS_SETTLE_S` of that first row, and the
    wall seconds OUTSIDE the gap on both sides come back off it, because a second of signal produced
    before the gap started or after it ended is not a second the gap carried. The 00:48 gap then reads
    `undelivered` with an advance of about 13.8, which keeps those seconds in loss under their own name
    (residue `2026-10-28-the-signal-witness-lands-on-the-capped-first-reply-after-a-stall`).

    ⚠️ A NEGATIVE STEP IS STILL READ RAW, before that subtraction. The subtraction can carry an honest
    reading below zero on its own, and a reset is the one thing it must never be confused with.
    """
    if not witness:
        return ("unwitnessed", None)
    ts = [w[0] for w in witness]
    i = bisect.bisect_right(ts, t0) - 1
    end = t0 + _dt.timedelta(seconds=g)
    j = bisect.bisect_left(ts, end)
    if i < 0 or j >= len(ts):
        return ("unwitnessed", None)
    # the settled reading: the highest count among the rows within the settle window of the first row
    # after the gap. `max` over a range, not a hand-advanced index — the mutation gate times such a
    # scan out rather than failing it (CLAUDE.md §🧪), and ties take the EARLIEST row, which is the one
    # that charges the least wall time to production below.
    last = bisect.bisect_right(ts, ts[j] + _dt.timedelta(seconds=RING_WITNESS_SETTLE_S)) - 1
    m = max(range(j, last + 1), key=lambda k: witness[k][1])
    raw = float(witness[m][1] - witness[i][1])
    if raw < 0:
        return ("unwitnessed", raw)  # the session restarted: the counter reset
    # seconds the two readings bracket but the gap does not: production there says nothing about it
    outside = (t0 - ts[i]).total_seconds() + (ts[m] - end).total_seconds()
    advance = max(0.0, raw - outside)
    return ("undelivered" if advance >= g - RING_WITNESS_TOL_S else "silence", advance)


#: A ring gap that the ring's own 0x04 frames cover, every frame with no SpO2 value. The link delivered
#: those frames, so the box did not lose them: the ring reported that it held no reading.
#: MEASURED on the capture box, night 2026-11-17: two ring gaps of 48 s and 66 s at 22:53:40 and
#: 22:54:33, both inside the first three minutes of wear. Across each gap the ring sent one frame a
#: second with `spo2` blank and `duration_s` back to 0, the first two with `contact` 0. The link stayed
#: up and the ring's PPG, ACC and frame streams ran on. The judge read both gaps as `unattributed` and
#: the night FAILed on 114 s that the device itself declared empty.
DEVICE_NO_READING = "device:no reading"
#: The ring sends one frame a second. A frame step above this is a delivery hole, and then the frames
#: cannot say what the ring reported across it.
RING_FRAME_STEP_MAX_S = 2.0
_OXYFRAME_SPO2 = "spo2"


def oxyframe_readings(path: str) -> list[tuple[_dt.datetime, int | None]]:
    """`[(host stamp, spo2)]` for one 0x04 frame file, by header name. A blank cell is None, never 0 (§∅).

    A row before any header line is skipped, for the reason `oxyframe_samples` gives."""
    out: list[tuple[_dt.datetime, int | None]] = []
    cols: list[str] | None = None
    with open(path, "rb") as fh:
        for raw in fh:
            line = raw.decode("utf-8", "replace")
            if line.startswith("Phone timestamp"):
                cols = [c.strip() for c in line.split(";")]
                continue
            if cols is None:
                continue
            stamp = _ni.parse_host_stamp(line)
            if stamp is None:
                continue
            out.append((stamp, _cell_int(cols, line.split(";"), _OXYFRAME_SPO2)))
    return out


def ring_readings(night_dir: str) -> list[tuple[_dt.datetime, int | None]]:
    """`[(host stamp, spo2)]` across every 0x04 frame file of the recording, sorted by host stamp."""
    out: list[tuple[_dt.datetime, int | None]] = []
    for path in _recording_glob(night_dir, _RING_OXYFRAME):
        try:
            out.extend(oxyframe_readings(path))
        except OSError:
            continue  # one unreadable frame file is not the absence of a witness
    out.sort()
    return out


def no_reading_frames(frames, t0: _dt.datetime, g: float) -> int | None:
    """The count of ring frames that cover the gap `[t0, t0 + g)` with no SpO2 value, or None.

    The gap's `t0` is the last SpO2 row before it, stamped to the second, and its frame carries the
    value that row holds. So the frames that speak for the gap start one second after `t0` and stop
    before the first row after it. They answer only when ALL of these hold:
      · at least one frame sits in that window;
      · no frame in it carries a value, because one value means the ring held a reading there;
      · the first frame is within `RING_FRAME_STEP_MAX_S` of the window start, the last one within it
        of the window end, and no step between two frames is longer. A longer step is a delivery hole,
        and the frames cannot speak for it.
    """
    lo = t0 + _dt.timedelta(seconds=1)
    hi = t0 + _dt.timedelta(seconds=g)
    ts = [f[0] for f in frames]
    inner = frames[bisect.bisect_left(ts, lo) : bisect.bisect_left(ts, hi)]
    if not inner or any(v is not None for _t, v in inner):
        return None
    edges = [lo] + [t for t, _v in inner] + [hi]
    if max((b - a).total_seconds() for a, b in itertools.pairwise(edges)) > RING_FRAME_STEP_MAX_S:
        return None
    return len(inner)


def _iso(t) -> "str | None":
    """A datetime as ISO-8601, or None — never a fabricated stamp for a file that carried none (§∅).

    `stream_scan` returns `None` for a file with neither a readable stamp nor a counter, and that absence
    has to survive into the JSON: a consumer that reads `""` or an epoch there would judge a boundary
    against a time nobody measured."""
    return t.isoformat() if t is not None else None


#: The ring's NOMINAL PPG ADC rate, from `capture.O2PPG_FS_DEFAULT = 125.000` (the crystal sample
#: clock). It is the denominator `shortfall_at_nominal` is stated against, and it is NOT a bar: the
#: corpus reads 124.53-125.92 delivered samples per device-second across clean hours, so a single
#: expected rate cannot decide whether a given hour lost signal. The number is published WITH the
#: ratio it was computed from, so a reader can restate the shortfall against any rate they can defend.
RING_NOMINAL_FS = 125.000
#: THE REPLAY CEILING: the longest hole a single late reply could ever fill, in seconds of produced
#: signal. The ring answers a poll with at most `oxyii.SAMPLES_A_CAP` records and DROPS a deeper backlog
#: with no error and no gap marker (`O2RING-FREEZE-SURVIVAL-2026-10-13-BRIEF` §1, from `oxyii.py`). At
#: the nominal rate that cap is 2.0 s, so a longer hole cannot have been delivered late however much the
#: counter advanced across it: the ring produced those seconds and we hold none of them. Both numbers
#: keep ONE spelling each — the cap in `oxyii`, the rate above — so this reads them rather than
#: restating either.
RING_REPLAY_CEILING_S = _ox.SAMPLES_A_CAP / RING_NOMINAL_FS
#: `ppg_n` and `duration_s` by HEADER NAME, never by position — `writers.OXYFRAME_COLUMNS` may grow at
#: the tail and an index counted from the end has no contract (that rule is written there, and three
#: writer tests moved onto the wrong column when `alarm_raw` was appended).
_OXYFRAME_COUNTER = "duration_s"
_OXYFRAME_SAMPLES = "ppg_n"


def _cell_int(cols: list[str], parts: list[str], name: str) -> int | None:
    """One named cell of a 0x04 frame row as an int, or None — a torn, blank or absent cell is NOT a 0.

    `0` is a legal reading of both columns this is used for: a frame can carry no PPG samples, and
    `duration_s` reads 0 on a ring with no session open. So absence travels as `None` and the caller
    counts it, rather than summing a zero that looks like a measurement (§∅)."""
    if name not in cols:
        return None
    i = cols.index(name)
    if i >= len(parts):
        return None
    try:
        return int(parts[i].strip())
    except ValueError:
        return None


def oxyframe_samples(path: str) -> list[tuple[_dt.datetime, int | None, int | None]]:
    """`[(host stamp, duration_s, ppg_n)]` for one 0x04 frame file, in file order, by header name.

    The stamp is read to the MILLISECOND the writer wrote, because the spans built from it are
    published to three decimals.

    A row before any header line is skipped: without the header there is no column contract, and
    guessing one is how a positional reader of a grown layout reports a different field's number."""
    out: list[tuple[_dt.datetime, int | None, int | None]] = []
    cols: list[str] | None = None
    with open(path, "rb") as fh:
        for raw in fh:
            line = raw.decode("utf-8", "replace")
            if line.startswith("Phone timestamp"):
                # No `rstrip` ahead of the split: every name is stripped here and every cell is stripped
                # in `_cell_int`, so trimming the newline first only adds a line no input can distinguish.
                cols = [c.strip() for c in line.split(";")]
                continue
            if cols is None:
                continue
            # `parse_host_stamp`, not `parse_stamp`: `O2PpgGrid`'s writer stamps this file to the
            # MILLISECOND (`writers.py`, `OXYFRAME` row: `%Y-%m-%dT%H:%M:%S.` + `microsecond // 1000`),
            # and `host_span_s` below is published to three decimals. Reading with the second-precision
            # sibling throws those digits away and makes the published precision empty — the two-readers
            # rule `parse_host_stamp` states, applied to the reader that measures with them.
            stamp = _ni.parse_host_stamp(line)
            if stamp is None:
                continue
            parts = line.split(";")
            out.append((stamp, _cell_int(cols, parts, _OXYFRAME_COUNTER), _cell_int(cols, parts, _OXYFRAME_SAMPLES)))
    return out


def _completeness_of_run(run: list[tuple[_dt.datetime, int | None, int | None]]) -> dict:
    """One recording run's two completeness measures, each stated in its own unit.

    THE TWO ANSWER DIFFERENT QUESTIONS AND THE PAIR IS THE POINT.

      * `host_minus_device_s` is the measure `O2PpgGrid`'s docstring names: host seconds elapsed minus
        the seconds of signal the ring says it produced. It reads near zero when no time passed without
        signal, which is the honest answer about TIME.
      * `samples_per_device_second` and `shortfall_at_nominal` are in SAMPLES. They are what reads short
        when every second carried signal and that second's frames carried fewer samples than the ring's
        own production rate. On 2026-09-07 the first measure read -1.2, -0.9, -1.0 and -0.5 s across
        hours 23-02 while about 4,600 samples per hour were absent (residue
        `2026-09-27-sample-shortfall-without-a-time-gap-is-unmeasured`).

    Neither is folded into the other, and neither is folded into the grid. A near-zero time measure
    beside a sample shortfall is not a contradiction, and inserting a gap for the shortfall would
    fabricate a hole in a stretch that really was covered.

    ⚠️ A SHORTFALL IS NOT LOSS. Whether the absent samples ever existed is not decidable from the 0x04
    file alone, so this reports the numbers and grades nothing.
    """
    counters = [d for _t, d, _n in run if d is not None]
    samples = [n for _t, _d, n in run if n is not None]
    first, last = run[0][0], run[-1][0]
    span = (last - first).total_seconds()
    # INCLUSIVE for the ratio's denominator, EXCLUSIVE for the advance: a run of frames stamped d0..dk
    # covers (dk - d0 + 1) device-seconds of signal, while the counter ADVANCED by (dk - d0). Mixing the
    # two is a one-second error in a 3,600-second hour and a 50 % error in a two-frame run.
    advance = None if len(counters) < 2 else counters[-1] - counters[0]
    device_seconds = None if not counters else counters[-1] - counters[0] + 1
    delivered = sum(samples) if samples else None
    # `delivered == 0` is a MEASUREMENT (frames arrived and carried no PPG samples), so the test is
    # `is None` and never falsiness — the two differ exactly where the answer is most interesting.
    # ONE guard for both numbers, rather than a second one phrased through the first: `device_seconds`
    # being truthy covers the absent case and the zero case together, and the pair is computed where
    # that is already known. No guard against a NEGATIVE count is written:
    # a run's readable counters are non-decreasing by construction, because a backward step is what
    # `sample_completeness` splits a run on. A guard no input can reach is a survivor nobody can kill.
    ratio: float | None = None
    shortfall: int | None = None
    if delivered is not None and device_seconds:
        ratio = delivered / device_seconds
        shortfall = round(RING_NOMINAL_FS * device_seconds) - delivered
    return {
        "first": _iso(first),
        "last": _iso(last),
        "host_span_s": round(span, 3),
        "device_seconds": device_seconds,
        "device_advance_s": advance,
        "host_minus_device_s": None if advance is None else round(span - advance, 3),
        "delivered": delivered,
        "samples_per_device_second": None if ratio is None else round(ratio, 3),
        "shortfall_at_nominal": shortfall,
        "frames": len(run),
        "frames_without_counter": len(run) - len(counters),
        "frames_without_samples": len(run) - len(samples),
    }


def sample_completeness(night_dir: str) -> dict:
    """The night's ring runs, each with its time-based and its SAMPLE-based completeness measure.

    A backward step in `duration_s` starts a new run, by the same rule `witness_judges` uses: the ring
    closed that session and opened another, so nothing about the old counter bounds the new one.

    Frames whose counter or sample count is absent are COUNTED, not dropped and not zeroed — reduced
    coverage annotates the number beside it, where a discontinuity would refuse it (owner ruling
    2026-09-17). An absent `ppg_n` column reads `frames_without_samples == frames`, which is how an
    older layout says it cannot answer rather than saying nothing was delivered.
    """
    rows: list[tuple[_dt.datetime, int | None, int | None]] = []
    unreadable: list[dict] = []
    files = _recording_glob(night_dir, _RING_OXYFRAME)
    for path in files:
        try:
            rows.extend(oxyframe_samples(path))
        except OSError as exc:
            # One unreadable frame file is not the absence of the measure, the same rule the rest of the
            # audit already follows one level down.
            unreadable.append({"file": os.path.basename(path), "reason": f"unreadable: {exc!r}"})
    rows.sort(key=lambda r: r[0])
    runs: list[list[tuple[_dt.datetime, int | None, int | None]]] = []
    # The last READABLE counter, carried forward rather than re-scanned: a night runs to tens of
    # thousands of frames, and re-reading the open run per row is quadratic in that count.
    last: int | None = None
    for row in rows:
        if runs and not (row[1] is not None and last is not None and row[1] < last):
            runs[-1].append(row)
        else:
            runs.append([row])
        if row[1] is not None:
            last = row[1]
    return {
        "nominal_fs": RING_NOMINAL_FS,
        "files": len(files),
        "unreadable": unreadable,
        "runs": [_completeness_of_run(r) for r in runs],
        "reason": None if runs else "no readable 0x04 frame row this night",
    }


# Why a boundary between two files has no answer: a clock log of the night exists, and nothing could read it.
CLOCK_LOG_UNREADABLE = "clock-log-unreadable"


def absorbed_spans(night_dir: str) -> tuple[list, list[str]]:
    """The clock shifts that the capture axis absorbed in this recording, from its host-clock logs.

    → `(spans, the names of the logs that did not open)`. A lost log can end a span early or hide it, and
    `next_first` then moves a file boundary by the shift, which is one hour at a change of civil time."""
    texts, unread = [], []
    for p in _recording_glob(night_dir, _ni.HOST_CLOCK, membership=False):
        try:
            with open(p, encoding="utf-8", errors="replace") as fh:
                texts.append(fh.read())
        except OSError:
            unread.append(os.path.basename(p))
    return _axis.spans(texts), unread


def boundary_gap(prev: dict, nxt: dict) -> tuple | None:
    """The gap BETWEEN two consecutive fragments, judged the way an in-file gap is — or None if there is none.

    Returns `("loss", start, seconds)` or `("delay", start, seconds, step_ns)`, so a caller bins it exactly
    as `stream_scan` bins an in-file gap.

    A fragment boundary is a DELIVERY EVENT: the stream stopped and started again, and the time between is
    unrecorded whatever caused it. What the device counter decides is the same question as inside a file —
    whether the samples are GONE or merely arrived in the next file (#3157). Advancing across the boundary by
    much less than the host gap means the device kept its place and the wait was delivery; advancing by the
    whole gap means those samples do not exist.

    THREE WAYS THE COUNTER CANNOT ANSWER, all of which fall to `loss`, which is the conservative direction
    and the one that cannot silently forgive a real hole:
      * either endpoint carried no counter (a torn tail, a stream with no device column at all — the ring's
        raw buffers, residue `ring-stalls-count-as-loss-without-a-device-clock`, which this unit does not
        change);
      * the previous fragment never ran long enough to learn its own period;
      * the counter went BACKWARDS, which is not a small step but a different clock — a reconnect resets it
        (§🔒 §7: a resync is a change of clock), and nothing about the old counter's value then bounds the
        new one.
    """
    a, b = prev.get("last"), nxt.get("first")
    if a is None or b is None:
        return None
    g = (b - a).total_seconds()
    if g <= max(prev.get("cut") or 0.0, 0.0):
        return None  # the next file resumed inside the cadence: no gap to report
    period = prev.get("period_ns")
    da, db = prev.get("last_dev"), nxt.get("first_dev")
    if period and da is not None and db is not None:
        step = db - da
        if 0 <= step < DELAY_PERIODS * period:
            return ("delay", a, g, step)
    return ("loss", a, g)


def attribute_gaps_detail(gaps, events, spans=None) -> list[dict]:
    """Per gap: the cause, WHEN it was logged, which direction it was found in, and the backward candidate.

    THE WINDOW SPANS THE GAP. `[gap_start, gap_start + ATTRIB_FORWARD_S]` is searched first and its
    NEAREST event wins, because the gap's start is the stream's last delivered row and the action that caused
    it is logged after that row (see `ATTRIB_FORWARD_MARGIN_S` for the measurement). The old backward
    search is kept and published as `backward_cause`: it is the weaker evidence — an event that merely
    precedes a gap may have nothing to do with it — but it is what a night with no in-gap line still has,
    so it remains the fallback rather than being dropped.

    A JOB SPAN IS WEAKER THAN A DEVICE-NAMED LINE AND STRONGER THAN A BACKWARD ONE. `spans` is
    `[(start, end, cause)]` from `read_job_spans` — a job the box declared for itself, naming no device.
    A gap whose START falls inside one is attributed to that job when no device-named line sits in the
    forward window, because the box was inside its own job for the whole of the span while a backward
    line merely PRECEDES the gap. The containing job is published as `job_cause` either way, so an
    attribution that went to a device line does not lose it.

    `events` None ⇒ every gap 'unattributed (no journal)'.
    """
    if events is None:
        return [
            {
                "at": t0,
                "s": g,
                "cause": "unattributed (no journal)",
                "cause_at": None,
                "cause_dir": None,
                "backward_cause": None,
                "in_gap_cause": None,
                "job_cause": None,
            }
            for t0, g in gaps
        ]
    ts = [e[0] for e in events]
    out = []
    for t0, g in gaps:
        j = bisect.bisect_left(ts, t0)  # first event at or after the gap start
        fwd = (ts[j], events[j][1]) if (j < len(ts) and (ts[j] - t0).total_seconds() <= ATTRIB_FORWARD_S) else None
        i = bisect.bisect_right(ts, t0) - 1  # last event strictly before it
        back = (ts[i], events[i][1]) if i >= 0 and (t0 - ts[i]).total_seconds() <= ATTRIB_WINDOW_S else None
        # anything further into the outage: recorded, never the attribution — see ATTRIB_FORWARD_S
        k = bisect.bisect_right(ts, t0 + _dt.timedelta(seconds=ATTRIB_FORWARD_S))
        deep = (ts[k], events[k][1]) if (k < len(ts) and (ts[k] - t0).total_seconds() <= g) else None
        job = next(((a, c) for a, b, c in spans or () if a <= t0 <= b), None)
        if fwd:
            chosen, direction = fwd, "after"
        elif job:
            chosen, direction = job, "in_job"
        elif back:
            chosen, direction = back, "before"
        else:
            chosen, direction = None, None
        out.append(
            {
                "at": t0,
                "s": g,
                "cause": chosen[1] if chosen else "unattributed",
                "cause_at": chosen[0] if chosen else None,
                "cause_dir": direction,
                "backward_cause": back[1] if back else None,
                "in_gap_cause": deep[1] if deep else None,
                "job_cause": job[1] if job else None,
            }
        )
    return out


def attribute_gaps(gaps, events, spans=None) -> list[tuple[_dt.datetime, float, str]]:
    """[(gap start, seconds, cause)], one per gap — the tuple projection of `attribute_gaps_detail`.

    Published per gap (not only summed) because a consumer judging the WORN interval must count the gaps
    INSIDE it: the SOLID-NIGHT verdict's continuity band counts unattributed gaps by number as well as
    minutes, and only inside the worn interval (SOLID-NIGHT §3.4). A per-cause sum over the whole file
    can answer neither.

    ⚠️ `spans` RIDES THROUGH, and it is last and optional so every existing call reads unchanged. A
    projection that dropped it returned the attribution the detail function had BEFORE job spans existed,
    while claiming to be its projection — measured on a 10-12-shaped gap, `daemon:event-loop stall`
    (`before`) here against `daemon:solid-night re-judge` (`in_job`) there. The docstring below promising
    the two can never disagree is what made the omission unreadable."""
    return [(r["at"], r["s"], r["cause"]) for r in attribute_gaps_detail(gaps, events, spans=spans)]


def after_worn_end_s(gaps, end: _dt.datetime | None) -> float:
    """Seconds of these `(start, seconds)` gaps that fall AFTER the worn end: all of a gap that starts at or
    past it, and the tail of a gap across it. No worn end ⇒ 0 — the whole list stays worn loss, as before.

    MEASURED on the capture box 2026-11-06: night 2026-11-05's Verity came off at 04:22:55, and its main file
    holds 0 gaps. Two later files, both judged not worn, held 30.1 min of gaps, and the audit counted all of
    them as worn loss and FAILED the night. A gap after the device came off is not signal the wearer lost."""
    if end is None:
        return 0.0
    return sum(g - max(0.0, min(g, (end - at).total_seconds())) for at, g in gaps)


def before_worn_start_s(gaps, start: _dt.datetime | None) -> float:
    """Seconds of these `(start, seconds)` gaps that fall BEFORE the worn start: all of a gap that ends at or
    before it, and the head of a gap across it. No worn start ⇒ 0. The mirror of `after_worn_end_s`.

    MEASURED on the capture box 2026-11-10: night 2026-11-09's Verity streamed on its charger from 18:00 to
    19:45, and both files were judged not worn. The wearer put it on at 21:33. The audit counted the
    charger files' gaps and the gap up to 21:33 as 137.1 worn minutes lost, and FAILED the night."""
    if start is None:
        return 0.0
    return sum(min(g, max(0.0, (start - at).total_seconds())) for at, g in gaps)


def inside_worn_s(gaps, start: _dt.datetime | None, end: _dt.datetime | None) -> float:
    """Seconds of these `(start, seconds)` gaps that fall INSIDE the worn window `[start, end]`: each gap
    less its part after the worn end and its part before the worn start. A gap that `before_worn_start_s`
    and `after_worn_end_s` together over-trim (a worn end before the worn start) adds 0, never a negative.

    Shrike 850 F2 (2026-12-17): the seams BETWEEN fragments are in the worn loss and were not in the worn
    span, so a short worn span with a long seam published a lost fraction above 1."""
    return sum(max(0.0, g - after_worn_end_s([(at, g)], end) - before_worn_start_s([(at, g)], start)) for at, g in gaps)


def worn_by_cause(detail, recs, start: _dt.datetime | None, end: _dt.datetime | None) -> dict[str, float]:
    """Worn minutes lost per cause: the witnessed gaps, each cut to the worn window, largest cause first.

    A cause whose gaps all sit outside the wear is left out, because it lost no worn minute. The values keep
    three decimals, so their sum agrees with `worn_lost_min` inside that field's own rounding."""
    inside = [
        (r["at"], inside_worn_s([(r["at"], r["s"])], start, end), r["cause"])
        for r, w in zip(detail, recs)
        if w.get("witness") != "unwitnessed"
    ]
    out = by_cause_of([g for g in inside if g[1] > 0])
    return {k: round(v, 3) for k, v in sorted(out.items(), key=lambda kv: -kv[1])}


def _file_stem(name: str) -> str:
    """The file-set stem of a capture file name: the name without its last `_KIND.ext` part. A wear file
    (`_SPO2.csv`, `_ECG.txt`, `_PPG.txt`) and the primary stream of one session share it."""
    return name.rsplit("_", 1)[0]


def worn_start_of(ends: list[dict], scans) -> _dt.datetime | None:
    """The worn interval's START: the first row of the earliest scanned file that is not judged NOT WORN.

    Only a positive judgement moves the start: an end whose reason begins "not worn". A file too short
    to judge, or unreadable, says nothing about wear, so the start stays at its first row. Measured on
    night 2026-09-19: an H10 file of 2 min ended "under 60 epochs" before a 41 min gap, and that gap
    stays worn loss. None when no end is usable, and then nothing is clipped, as before."""
    if not any(e.get("usable") for e in ends):
        return None
    off = {_file_stem(e["file"]) for e in ends if str(e.get("reason") or "").startswith("not worn")}
    firsts = [sc["first"] for n, sc in scans if sc["first"] is not None and _file_stem(n) not in off]
    return min(firsts) if firsts else None


def span_before_s(scans, end: _dt.datetime | None, start: _dt.datetime | None = None) -> float:
    """Seconds of recorded span inside the worn interval, file by file: the denominator that matches
    `after_worn_end_s` and `before_worn_start_s`. No worn end and no worn start ⇒ every file's own span."""
    if end is None and start is None:
        return sum(sc["span"] for _n, sc in scans if sc["span"] is not None)
    return sum(
        max(0.0, (min(sc["last"], end or sc["last"]) - max(sc["first"], start or sc["first"])).total_seconds())
        for _n, sc in scans
        if sc["first"]
    )


def by_cause_of(per_gap) -> dict[str, float]:
    """Minutes per cause, summed from `attribute_gaps`' list — the one list both published keys come from."""
    out: dict[str, float] = {}
    for _, g, cause in per_gap:
        out[cause] = out.get(cause, 0.0) + g / 60.0
    return out


def attribute(gaps, events, spans=None) -> dict[str, float]:
    """Minutes per cause — the sum of `attribute_gaps`, so the two can never disagree. `spans` rides
    through for the same reason it does there."""
    return by_cause_of(attribute_gaps(gaps, events, spans=spans))


def _has_worn_evidence(night_dir: str, model: str) -> bool | None:
    spec = WORN_EVIDENCE_BY_MODEL.get(model)
    if spec is None:
        return None
    files = _recording_glob(night_dir, spec[0])
    if not files:
        return None
    read_one = False  # did ANY file actually get read down its named column?
    for f in files:
        try:
            with open(f, encoding="utf-8", errors="replace") as fh:
                head = next(fh, None)
                if head is None:
                    continue  # an empty file cannot vouch for wear
                cols = [c.strip() for c in re.split(r"[;,]", head.rstrip("\n"))]
                if spec[1] not in cols:
                    continue  # a header that does not name the column cannot vouch either way
                col = cols.index(spec[1])
                read_one = True
                for line in fh:
                    parts = re.split(r"[;,]", line.rstrip("\n"))
                    if len(parts) > col:
                        try:
                            if float(parts[col]) > 0:
                                return True
                        except ValueError:
                            continue  # a torn row (a live file's tail, a repeated header) is not evidence either way
        except OSError:
            continue  # an unreadable evidence file cannot vouch for wear; the next file may
    # False is a VERDICT -- "every measured value this device wrote was absent" -- and it is only ours to
    # give when a column was actually read. Files that existed but could not be opened, were empty, or
    # named no such column leave the question open, so the answer is null, not "not worn".
    return False if read_one else None


# ── WEAR ENDS — WHY EACH H10 / VERITY / RING FILE ENDED, AND WHERE THE WORN INTERVAL STOPS ──────────
# The loss ledger above says whether a stream had GAPS. It cannot say whether the device was WORN: on
# 2026-09-23 the H10 came off at 04:21:47 and streamed an empty strap (HR 82→172 bpm, ACC flat) for 27½
# min with 0.0 lost; on 2026-09-22 the same for 102 min — that window held 2 766 of the night's 2 767
# "PVCs" (#3001). File span is therefore not the worn interval, and this block reports the interval's END
# per device with a NAMED reason, never a bare boolean:
#   `doff`                    the device's own signal shows the removal (H10: an off-body tail; Verity: the
#                             removal burst in the final epoch; ring: the paired PPG2W file's off-finger tail)
#   `link-loss`               no removal signature, and the same stream's next file starts within
#                             WEAR_RELINK_S — the external label the thresholds below were validated against
#                             (a link-loss end whose next file the PPI judges NOT WORN is relabelled
#                             `doff`, witness `relink-not-worn`: the device relinked off the body —
#                             `relink_off_body`, owner ruling 2026-11-06)
#   `quiet-end-unclassified`  neither: no signature and no reconnect. Stated, not guessed.
#   `quiet-end-relink-undetermined`
#                             no signature, and the reconnect search read a sibling name carrying no
#                             start stamp — so "no next file" is not what it measured (§∅). The count
#                             travels beside it as `relink_names_unstamped`.
# Reported, gated by NOTHING (the ring's `ppg2w_contact` precedent): a night the wearer ended early is not
# a capture failure.
#
# MEASURED vs CHOSEN, with the derivation AND the held-out record — including every miss — so the next miss
# is read against this record rather than re-tuned around (Wren, 2026-09-24; survey + pre-registrations in
# the measurer's notes on the box, thresholds frozen BEFORE the held-out nights were read):
#
#   H10 — epoch = 10 s, clock-aligned; rel = epoch ECG sd / the FILE's own median epoch ECG sd.
#   tail_off := the file's trailing run of rel >= H10_TAIL_REL_MIN is >= H10_TAIL_RUN_EPOCHS long.
#   H10_TAIL_REL_MIN = 5      CHOSEN between the worn upper edge (p99 1.2–2.2x, runs to 3x) and the off-body
#                             MINIMUM, 9.8x (n = 10 tails): sqrt(2.2 x 9.8) = 4.6, rounded up.
#   H10_TAIL_RUN_EPOCHS = 6   CHOSEN: 2 above the longest SUSTAINED worn run at >= 5x in derivation (4 epochs,
#                             2026-09-03 19:19).
#   derivation 2026-08-25..09-10, 26 files: off-body tails caught 9/10 — the miss, 2026-09-06 00:07, had a
#     4-epoch (40 s) tail: out of range before any sustained run could exist, a limit of every sustained
#     rule. Worn runs reaching 6 epochs: 0/26.
#   HELD-OUT 2026-09-11..09-23, 17 files: the one labelled night (09-23) flagged, doff 04:21:47 against a
#     pre-registered 04:21:40–04:22:40. ⚠️ THE MARGIN ON RUN LENGTH IS ZERO: one held-out file (2026-09-13
#     21:35) has a WORN run of exactly 6 epochs mid-file. It is not a false TAIL (only the trailing run is
#     read), but a worn run of 6 at a file's end would be called a doff. `max_worn_run` is published on
#     every block so the margin is visible night by night — do not raise the run length on one new miss;
#     re-derive on a fresh held-out set.
#   ACC stillness is NOT a condition: off-body tails read 0.8–1.7 mG sd, a still sleeping body's p10 is
#     1.2–4.7 mG. They overlap.
#
#   VERITY — why neither live vote is used: `optical_worn` (median |ambient| < 5000) is blind in a dark room
#   (2026-09-23's removal moved ambient -185 → -98), and `pulse_prominence` refuses under 4096 samples (74 s
#   at 55 Hz) while the Verity stops streaming ~10 s after removal, so any prominence window at the end is
#   mostly worn signal.
#   ⚠️ THE WINDOW IS BINDING: the FINAL EPOCH is the last CLOCK-ALIGNED 10-s bin (floor of the phone stamp's
#   seconds-of-day / 10) holding at least half the file's median epoch fill. On 2026-09-23 this window gives
#   an ambient ratio of 3.2; a trailing-10-s window ending at the last row gave 20.6 on the same file. The
#   verdict held under both; the value did not, and the thresholds were validated on the clock-aligned one.
#   doff := final ambient-sd ratio (vs the file's median epoch) >= VERITY_END_AMB_RATIO_MIN
#           OR final-epoch ACC |a| sd >= VERITY_END_ACC_SD_MIN
#   VERITY_END_AMB_RATIO_MIN = 1.5   CHOSEN between the link-loss ends' max (1.11) and the dark-room doff min (1.84)
#   VERITY_END_ACC_SD_MIN = 150      CHOSEN between the link-loss ends' max (23.3 mG) and the motion-only doff
#                                    min (170.4 mG). Worn p99 50.8, p99.9 257 — turning in bed; the label, not
#                                    motion, is what a link loss is judged by.
#   label = the gap to the stream's next file: > 1 h ended for the night, < 30 min link loss.
#   derivation 2026-08-25..09-10, 27 ends: night-ends called doff 14/15 — miss 2026-08-28 06:18 (ambient
#     0.98, ACC 2.2: no removal signature; a quiet end). Link-loss ends called doff 0/12.
#   HELD-OUT 2026-09-11..09-23, 18 ends: night-ends 13/14, link-loss ends 0/4. The miss, 2026-09-19 06:04
#     (ambient 0.96, ACC 139.5 mG), sits against a LINK-LOSS end the same night at 20:27 with ACC 131.8 mG:
#     motion alone cannot separate them and no threshold on it would. A feature limit, stated, not tuned.
#
#   RING — one end per `*_SPO2.csv` (the primary), judged by TWO of the device's own witnesses:
#   (1) the paired `*_PPG2W.txt` (same file stamp) has nightqc's off-finger tail — `ppg2w_contact`, its constants
#       untouched, epoched on CLOCK SECONDS (a fixed 100-row epoch put 2026-09-22's doff 5 h 37 min late once the
#       stream ran at ~199 rows/s);
#   (2) the ring's SpO2 stream stopped where that tail began: doff_at >= the SpO2 file's last row -
#       RING_DOFF_SPO2_AGREE_S. The ring stops reporting SpO2 when the finger leaves.
#   RING_DOFF_SPO2_AGREE_S = 30   CHOSEN between agreeing tails (doff_at - SpO2 last row = 0..+4 s on all 36,
#                                 2026-08-25..09-23) and the only two disagreeing ones (-80 s 2026-09-07 08:01,
#                                 -202 s 2026-09-11 20:15). Both of those held SpO2 98-100 % with a live pulse and
#                                 ch1 ~ 400 k counts through the "off" tail: the ch0/ch1 ratio drifted to ~3.3-3.6,
#                                 over PPG2W_RATIO_HI, with the finger IN. ⚠️ NO HELD-OUT RECORD: both were seen
#                                 before this rule was written, so the nights after 2026-09-23 are its held-out set.
#                                 A disagreeing tail is published (`ppg2w_contradicted`), never silently dropped.
#   The relink label is WEAKER for the ring than for the Polar pair: after a removal the daemon's own doff-pull and
#   reconnect open a new file (docs/O2RING-FINGER-OFF-2026-09-19.md), so a real doff can sit < 30 min before the next
#   file — 2026-09-07 07:32 (gap 468 s, both witnesses agree) reads `doff`, correctly, against a `link` label.
#   Ends by label 2026-08-25..09-23 under this rule: night-ends 33/33 usable-with-tail called doff (5 not: 3 under
#   60 s of PPG2W, refused; 2 daytime sessions with no tail -> quiet); link-labelled ends 1/40 (the one above).
#   (3) THE CHARGER. A ring moved straight from the finger onto its charger leaves NO off-finger tail: the daemon's
#       record gate (`telemetry.RingRecordGate`) drops every frame while the ring charges, so PPG2W and SpO2 stop
#       on the same second and nothing relinks. 2026-11-03 04:22 read `quiet-end-unclassified` and the ring's
#       night went UNKNOWN for exactly this. The charge shows in the LINK sidecar's `battery_pct`: a dock is a
#       battery RISE after the SpO2 file's last row. `ring_dock_witness` measures it; a dock is a doff.
#   RING_DOCK_RISE_PCT = 6        CHOSEN between the two populations, capture box 2026-07-25..2026-11-04 (662 ring
#                                 SpO2 files, 307,197 ring LINK rows). Worn: the largest rise inside any 600 s
#                                 window wholly within an SpO2 span was +3 (~101k windows; +1 x31, +2 x3, +3 x7 —
#                                 the gauge re-reads under load). Docked: 21 ends rose +9..+19 within 600 s; the
#                                 2026-11-03 end rose +17, first step 18 s after the last row. One end rose +4
#                                 (2026-08-29 06:00) and stays undecided. 6 sits over the worn maximum by the
#                                 geometric mean of the two edges (sqrt(3 x 9) = 5.2, rounded UP). A ring docked
#                                 near full (99 -> 100) cannot rise 6: that end stays quiet, never a borrowed doff.
#   RING_DOCK_WINDOW_S = 600      the look-back for the baseline (the last battery row AT OR BEFORE the end) and the
#                                 look-ahead for the rise. The box writes a LINK row about every 2 min per device.
#   The witness reads ring rows by the LINK `device` name ("Wellue O2Ring-S"): a renamed ring gives no rows, so no
#   witness, so the end keeps the PPG2W verdict. The worn end stays the SpO2 file's last row (the conservative edge).
WEAR_EPOCH_S = 10  # an INT: epoch keys and starts are integer arithmetic end to end
H10_TAIL_REL_MIN = 5.0
H10_TAIL_RUN_EPOCHS = 6
H10_MIN_EPOCHS = 60  # the derivation's floor: under 10 min there is no file baseline to judge against
VERITY_END_AMB_RATIO_MIN = 1.5
VERITY_END_ACC_SD_MIN = 150.0
VERITY_MIN_EPOCHS = 30  # the derivation's floor for a Verity file
# A VERITY FILE WITH NO PULSE ON ANY PPI ROW WAS NOT WORN, so it cannot set the worn end. Residue
# `2026-11-05-an-unworn-verity-file-sets-the-worn-end`: on 2026-11-05 the Verity doffed at 04:49:06 (a
# witnessed `doff`), relinked 19 s later and streamed 25 min OFF the body. That file was the latest usable
# end, its end had no witness, and night 2026-11-04 read UNKNOWN. The device's own PPI stream reported
# `hr [bpm]` 0 on all 1724 of its rows, and its ambient read +347k against -200 worn.
#   Box census 2026-08-02..2026-11-05, 117 Verity PPI files with >= 30 rows, share of rows with hr > 0:
#   103 at >= 90 %, 4 at 10..90 % (lowest 19.9 %), none above 0 and under 10 %, 10 at EXACTLY 0. All 10
#   read a PPG ambient median from -322,939 to +346,857; that night's worn file reads -214. The rule takes
#   An absent PPI file, a header-only one ("often header-only", CLAUDE.md) or one under the floor is NO
#   witness (None), and the end is judged as before.
# THE RULE IS A SHARE, NOT THE 0 (residue `2026-11-06-a-few-stray-pulse-rows-keep-an-unworn-verity-file`).
#   The first rule took the 0: one pulse row kept the file. On 2026-11-06 the Verity came off at 04:22,
#   and its 05:24 file streamed 43 min on a desk. Its PPI reported a pulse on 15 of 2782 rows (0.54 %),
#   so the file stayed usable, a stray daemon "worn" row set its end at 06:07:47, and night 2026-11-05
#   read a false FAIL on four off-body gaps. Box census 2026-10-01..2026-11-06, 39 Verity PPI files with
#   >= 300 rows: 3 at 0..0.54 %, 36 at >= 95.5 %, none between. With the 2026-11-05 census (lowest
#   partly-worn file 19.9 %, none above 0 and under 10 %) the pre-stated bound is 1 in 20: a file with a
#   pulse on under 5 % of its rows was not worn. A file worn for a fifth of its span still stays.
VERITY_NO_PULSE_MIN_ROWS = 30
VERITY_WORN_MIN_PULSE_PER = 20  # a pulse on under 1 row in 20 (5 %) is a file off the body
VERITY_TAIL_RUN_ROWS = 30  # a worn stretch: this many PPI rows in a row, each with a pulse
VERITY_TAIL_OFF_S = 60.0  # the H10's tail run (H10_TAIL_RUN_EPOCHS x WEAR_EPOCH_S): a removal, not a blip
_VERITY_LINK_DEVICE = "Polar Sense"
WEAR_RELINK_S = 1800.0  # the label: a next file within 30 min is a reconnect
_ACC_TAIL_BYTES = 262_144  # the final epoch's ACC rows sit in the last ~25 KB at 52 Hz; 256 KB is generous
_ACC_MIN_ROWS = 50  # fewer ACC rows in the final epoch is not a motion measurement
_WEAR_STREAM = {"H10": ("Polar_H10_*_ECG.txt", [3]), "VeritySense": ("Polar_VeritySense_*_PPG.txt", [5])}
RING_DOFF_SPO2_AGREE_S = 30.0
_RING_SPO2 = "Wellue_O2Ring-S_*_SPO2.csv"
_TAIL_BYTES = 4096  # the last stamped row of an SpO2 file sits in its final ~30 bytes
RING_DOCK_RISE_PCT = 6
RING_DOCK_WINDOW_S = 600.0
_LINK = "Tepna_*_LINK.csv"
_RING_LINK_DEVICE = "O2Ring"


def h10_tail(epoch_sd: list[float]) -> dict | None:
    """The off-body tail rule over one file's epoch ECG sds, in order. PURE. `None` when the file is too short
    to have a baseline, or has no variance to judge against — never a tail_off=False it did not measure."""
    n = len(epoch_sd)
    if n < H10_MIN_EPOCHS:
        return None
    med = statistics.median(epoch_sd)
    if not med > 0:
        return None
    rel = [s / med for s in epoch_sd]
    trail = sum(1 for _ in itertools.takewhile(lambda r: r >= H10_TAIL_REL_MIN, reversed(rel)))
    best = cur = 0
    for r in rel[: n - trail]:
        cur = cur + 1 if r >= H10_TAIL_REL_MIN else 0
        best = max(best, cur)
    return {"epochs": n, "trailing_off_epochs": trail, "tail_off": trail >= H10_TAIL_RUN_EPOCHS, "max_worn_run": best}


def verity_end_doff(final_amb_ratio: float | None, final_acc_sd: float | None) -> bool | None:
    """The Verity final-epoch rule. PURE. `None` only when neither feature was measured."""
    if final_amb_ratio is None and final_acc_sd is None:
        return None
    amb = final_amb_ratio is not None and final_amb_ratio >= VERITY_END_AMB_RATIO_MIN
    acc = final_acc_sd is not None and final_acc_sd >= VERITY_END_ACC_SD_MIN
    return amb or acc


def end_reason(doff: bool | None, relink_gap_s: float | None, *, relink_undetermined: bool = False) -> str:
    """The named reason for one file end. PURE: the device's own evidence first, the reconnect label second.

    `relink_undetermined` is the §∅ third state of the relink witness: `_relink_gap` read a sibling file
    of this stream whose name carries NO start stamp, so "no later file" is not what it measured. A gap
    it could not read must not be spent as a quiet end — that is a borrowed reason, and the 658 s link
    loss it hid is residue row `2026-09-22-filename-stamp-still-wrong-for-other-consumers`."""
    if doff:
        return "doff"
    if relink_gap_s is not None and relink_gap_s <= WEAR_RELINK_S:
        return "link-loss"
    if relink_gap_s is None and relink_undetermined:
        return "quiet-end-relink-undetermined"
    return "quiet-end-unclassified"


def epoch_stats(path: str, cols: list[int]) -> tuple[list[tuple[_dt.datetime, int, float]], _dt.datetime | None]:
    """One capture file → clock-aligned WEAR_EPOCH_S epochs [(start, rows, sd)] and the last row's stamp.
    Streaming (a running Welford mean/M2 per epoch), because an H10 ECG file is ~300 MB. Three columns are
    read as a vector magnitude (ACC). An epoch holding under half the file's median fill is dropped — a
    torn edge is not a measurement. Keys are absolute (day ordinal x 86400 + seconds of day), so a file that
    crosses midnight bins on one clock without a per-file origin."""
    bins: dict[int, list[float]] = {}
    width = max(cols)
    with open(path, "rb") as fh:
        for raw in fh:
            parts = raw.decode("utf-8", "replace").split(";")
            stamp = parts[0]
            if len(parts) <= width or len(stamp) < 19:
                continue  # the header, a row missing its value column, a stamp without a time: not samples
            try:
                vals = [float(parts[c]) for c in cols]
                day = _dt.date.fromisoformat(stamp[:10]).toordinal()
                sec = int(stamp[11:13]) * 3600 + int(stamp[14:16]) * 60 + float(stamp[17:23])
            except ValueError:
                continue  # a torn row at a live file's tail, a repeated header — skipped, not fatal
            v = vals[0] if len(vals) == 1 else math.sqrt(sum(x * x for x in vals))
            key = int(day * 86400 + sec) // WEAR_EPOCH_S
            b = bins.get(key)
            if b is None:
                bins[key] = [1, v, 0.0]
            else:
                b[0] += 1
                delta = v - b[1]
                b[1] += delta / b[0]
                b[2] += delta * (v - b[1])
            last = stamp[:23]
    if not bins:
        return [], None
    fill = statistics.median(b[0] for b in bins.values())
    out = []
    for key in sorted(bins):
        n, _mean, m2 = bins[key]
        if n < 0.5 * fill or n < 2:
            continue
        day, sod = divmod(key * WEAR_EPOCH_S, 86400)
        start = _dt.datetime.fromordinal(day) + _dt.timedelta(seconds=sod)
        out.append((start, int(n), math.sqrt(m2 / n)))
    return out, _dt.datetime.fromisoformat(last)


def _final_acc_sd(acc_path: str, start: _dt.datetime) -> float | None:
    """|a| sd over the ACC rows inside one epoch [start, start + WEAR_EPOCH_S), read from the file's TAIL."""
    if not os.path.exists(acc_path):
        return None
    lo = start.isoformat(timespec="milliseconds")
    hi = (start + _dt.timedelta(seconds=WEAR_EPOCH_S)).isoformat(timespec="milliseconds")
    mags = []
    with open(acc_path, "rb") as fh:
        fh.seek(max(0, os.path.getsize(acc_path) - _ACC_TAIL_BYTES))
        for raw in fh.read().decode("utf-8", "replace").splitlines():
            parts = raw.split(";")
            if len(parts) < 5 or not (lo <= parts[0] < hi):
                continue
            try:
                mags.append(math.sqrt(sum(float(parts[c]) ** 2 for c in (2, 3, 4))))
            except ValueError:
                continue  # a torn ACC row is skipped, never counted as motion
    return statistics.pstdev(mags) if len(mags) > _ACC_MIN_ROWS else None


def verity_ppi_pulse(ppi_path: str) -> tuple[int, int] | None:
    """`(PPI rows with an hr, rows whose hr is above 0)` for one Verity `_PPI.txt`, or None when the file
    is absent or carries no `hr [bpm]` column. A blank or torn hr is absent, never counted as 0."""
    if not os.path.exists(ppi_path):
        return None
    rows = pulse = 0
    with open(ppi_path, errors="replace") as fh:
        # Each header cell is stripped, so a CRLF line or a padded cell still names its column.
        head = [c.strip() for c in fh.readline().split(";")]
        if "hr [bpm]" not in head:
            return None
        i = head.index("hr [bpm]")
        for line in fh:
            parts = line.split(";")  # int() skips the whitespace and the line end around a number
            try:
                hr = int(parts[i])
            except (IndexError, ValueError):
                continue  # a blank, torn or short row holds no hr: absent, so neither a row nor a 0
            rows += 1
            pulse += hr > 0
    return rows, pulse


def verity_ppi_rows(ppi_path: str) -> list[tuple[_dt.datetime, bool]] | None:
    """`[(row stamp, hr above 0)]` for one Verity `_PPI.txt` in file order, or None when the file is absent or
    carries no `hr [bpm]` column. A row without a readable stamp or hr is absent and is skipped."""
    if not os.path.exists(ppi_path):
        return None
    out: list[tuple[_dt.datetime, bool]] = []
    with open(ppi_path, errors="replace") as fh:
        head = [c.strip() for c in fh.readline().split(";")]
        if "hr [bpm]" not in head:
            return None
        i = head.index("hr [bpm]")
        for line in fh:
            parts = line.split(";")
            try:
                out.append((_dt.datetime.fromisoformat(parts[0]), int(parts[i]) > 0))
            except (IndexError, ValueError):
                continue  # a torn row, a repeated header: no stamp or no hr, so no row
    return out


def verity_tail(rows: list[tuple[_dt.datetime, bool]], last: _dt.datetime) -> dict | None:
    """The Verity removal tail, the H10's tail rule read off the device's own pulse flags. PURE.

    OWNER 2026-11-07: "Verity should be handled in same way for removing like h10". MEASURED on the capture
    box: night 2026-11-06's Verity was taken off at about 06:00 and streamed on, off the body, until 06:03:02.
    Its PPI rows carry a pulse up to 05:59:48 and none after, except 16 rows from 06:01:53 to 06:02:08 while
    the armband was handled. The final-epoch rule read the last 10 s, saw an armband lying still, and the
    end read `link-loss`.

    The worn stretch is the last run of VERITY_TAIL_RUN_ROWS pulse rows in a row, so a handling blip under
    that length does not count as wear. The end is a removal when, after that run, the file holds at least
    VERITY_NO_PULSE_MIN_ROWS PPI rows and runs on for VERITY_TAIL_OFF_S. `None` when no worn run exists:
    the file-level not-worn rule owns that case."""
    run = 0
    worn_i = None
    for i, (_, pulse) in enumerate(rows):
        run = run + 1 if pulse else 0
        if run >= VERITY_TAIL_RUN_ROWS:
            worn_i = i
    if worn_i is None:
        return None
    worn_until = rows[worn_i][0]
    tail_rows = len(rows) - worn_i - 1
    off_s = (last - worn_until).total_seconds()
    return {
        "worn_until": worn_until.isoformat(timespec="seconds"),
        "tail_rows": tail_rows,
        "tail_off_s": round(off_s),
        "tail_off": tail_rows >= VERITY_NO_PULSE_MIN_ROWS and off_s >= VERITY_TAIL_OFF_S,
    }


def _relink_gap(night_dir: str, pattern: str, end: _dt.datetime) -> tuple[float | None, int]:
    """`(seconds from end to this stream's next file, count of sibling names carrying no start stamp)`.

    The folders searched are this night's and the next day's. The second member is why `None` in the
    first is not automatically a quiet end: a name whose stamp cannot be read is a witness that was not
    measured, and `end_reason` names that state rather than borrowing one (CLAUDE.md §∅).

    THE STAMP IS READ ANCHORED, through `writers.file_start_stamp`. The `_(\\d{14})_` search that stood
    here took the FIRST 14-digit run in the name, which on a box-written H10 file is the device SERIAL:
    it strptime'd to 2025-01-01, sorted before every real end, dropped out of `later`, and turned a
    measured relink into a silent None — a 658 s link loss printed `quiet-end-unclassified`."""
    # MEMBERSHIP OFF, deliberately: the next appearance of this stream may be in the NEXT band, and a
    # band filter would report "no next file" — turning a measured relink gap into a silent None. The
    # FOLDER SET is still the judge's, replacing the hand-rolled next-day arithmetic that stood here and
    # was a second definition of the same thing.
    starts, unreadable = [], 0
    for f in _recording_glob(night_dir, pattern, membership=False):
        st = _w.file_start_stamp(os.path.basename(f))
        if st is None:
            unreadable += 1
            continue
        starts.append(_dt.datetime.strptime(st, "%Y%m%d%H%M%S"))
    later = [s for s in starts if s > end - _dt.timedelta(seconds=5)]
    return ((min(later) - end).total_seconds() if later else None), unreadable


def _wear_end(path: str, night_dir: str, model: str, battery: list[tuple[_dt.datetime, int]] | None = None) -> dict:
    pattern, cols = _WEAR_STREAM[model]
    base = os.path.basename(path)
    if model != "H10":
        ppi = verity_ppi_pulse(path[: -len("_PPG.txt")] + "_PPI.txt")
        if ppi is not None and ppi[0] >= VERITY_NO_PULSE_MIN_ROWS and ppi[1] * VERITY_WORN_MIN_PULSE_PER < ppi[0]:
            return {
                "file": base,
                "usable": False,
                "reason": f"not worn: the device reports a pulse on {ppi[1]} of its {ppi[0]} PPI rows, under 1 in 20",
                "ppi_rows": ppi[0],
                "ppi_pulse_rows": ppi[1],
            }
    ep, last = epoch_stats(path, cols)
    floor = H10_MIN_EPOCHS if model == "H10" else VERITY_MIN_EPOCHS
    if len(ep) < floor or last is None:
        return {"file": base, "usable": False, "reason": f"under {floor} epochs of {WEAR_EPOCH_S:.0f} s"}
    gap, no_stamp = _relink_gap(night_dir, pattern, last)
    if model == "H10":
        t = h10_tail([e[2] for e in ep])
        if t is None:
            return {"file": base, "usable": False, "reason": "no ECG variance to judge a tail against"}
        doff = t["tail_off"]
        worn_end = ep[len(ep) - t["trailing_off_epochs"]][0] if doff else last
        detail = t
    else:
        med = statistics.median(e[2] for e in ep)
        final = ep[-1]
        amb = final[2] / med if med > 0 else None
        acc = _final_acc_sd(path[: -len("_PPG.txt")] + "_ACC.txt", final[0])
        rows = verity_ppi_rows(path[: -len("_PPG.txt")] + "_PPI.txt")
        tail = verity_tail(rows, last) if rows else None
        # THREE REMOVAL WITNESSES, the strongest first (owner 2026-11-07: "removing like h10, charging
        # like O2ring, and turning off manually"). A pulse tail is the device's own measurement and also
        # moves the worn end back to the last worn row. A battery that rose is a charger, as for the ring.
        # The final-epoch rule stays for a Verity switched off or pulled off: it stops ~10 s after.
        dock = ring_dock_witness(battery, last) if battery else None
        worn_end = last
        witness: str | None  # every branch below assigns it
        if tail is not None and tail["tail_off"]:
            doff = True
            worn_end = _dt.datetime.fromisoformat(tail["worn_until"])
            witness = "pulse-tail"
        elif dock is not None and dock["docked"]:
            doff, witness = True, "charger"
        else:
            doff = verity_end_doff(amb, acc)
            witness = "final-epoch" if doff else None
        detail = {
            "epochs": len(ep),
            "final_epoch_at": final[0].isoformat(timespec="seconds"),
            "final_amb_ratio": None if amb is None else round(amb, 2),
            "final_acc_sd": None if acc is None else round(acc, 1),
            "pulse_tail": tail,
            "dock": dock,
        }
        if witness is not None:
            detail["doff_witness"] = witness
    return {
        "file": base,
        "usable": True,
        "end_at": last.isoformat(timespec="seconds"),
        "worn_end_at": worn_end.isoformat(timespec="seconds"),
        "reason": end_reason(doff, gap, relink_undetermined=no_stamp > 0),
        "relink_gap_s": None if gap is None else round(gap),
        "relink_names_unstamped": no_stamp,
        **detail,
    }


def _last_stamp(path: str) -> _dt.datetime | None:
    """The last parseable row stamp of a capture file (either layout the box writes), read from its tail."""
    with open(path, "rb") as fh:
        fh.seek(max(0, os.path.getsize(path) - _TAIL_BYTES))
        lines = fh.read().decode("utf-8", "replace").splitlines()
    for line in reversed(lines):
        stamp = _ni.parse_stamp(line)
        if stamp is not None:
            return stamp
    return None


def ring_end_doff(tail_off: bool | None, doff_at: _dt.datetime | None, spo2_last: _dt.datetime) -> bool | None:
    """The ring's two-witness rule. PURE. `None` when the PPG2W witness was not measured."""
    if tail_off is None:
        return None
    if not tail_off or doff_at is None:
        return False
    return (doff_at - spo2_last).total_seconds() >= -RING_DOFF_SPO2_AGREE_S


def ring_dock_witness(series: list[tuple[_dt.datetime, int]], spo2_last: _dt.datetime) -> dict | None:
    """Did the ring go onto its charger at this end? PURE. `series` is the ring's sorted `(stamp, battery %)`.

    `None` when there is no baseline (no battery row in the RING_DOCK_WINDOW_S before the end) or nothing
    after it: an absent witness, never a "not docked"."""
    win = _dt.timedelta(seconds=RING_DOCK_WINDOW_S)
    before = [b for t, b in series if spo2_last - win <= t <= spo2_last]
    after = [(t, b) for t, b in series if spo2_last < t <= spo2_last + win]
    if not before or not after:
        return None
    base = before[-1]
    rise = max(b for _, b in after) - base
    first = next(((t - spo2_last).total_seconds() for t, b in after if b - base >= RING_DOCK_RISE_PCT), None)
    return {
        "base_pct": base,
        "rise_pct": rise,
        "first_rise_s": None if first is None else round(first),
        "docked": rise >= RING_DOCK_RISE_PCT,
    }


def _ring_battery(night_dir: str, device: str = _RING_LINK_DEVICE) -> tuple[list[tuple[_dt.datetime, int]], list[str]]:
    """The device's (the ring's by default) `(stamp, battery %)` rows from the recording's LINK sidecars, sorted, and every sidecar it could
    not read, by name. An empty `battery_pct` is absent and is skipped, never read as 0."""
    series: list[tuple[_dt.datetime, int]] = []
    unreadable: list[str] = []
    for path in _recording_glob(night_dir, _LINK, membership=False):
        try:
            with open(path, errors="replace") as fh:
                head = fh.readline()
                while head.startswith("#"):  # the radio provenance line (writers.LinkLogWriter)
                    head = fh.readline()
                idx = {k: i for i, k in enumerate(head.rstrip("\n").split(";"))}
                i_ts, i_dev, i_b = idx.get("Phone timestamp"), idx.get("device"), idx.get("battery_pct")
                if i_ts is None or i_dev is None or i_b is None:
                    continue  # a sidecar written before the battery column landed
                for line in fh:
                    p = line.rstrip("\n").split(";")
                    if len(p) <= max(i_ts, i_dev, i_b) or device not in p[i_dev]:
                        continue
                    try:
                        series.append((_dt.datetime.fromisoformat(p[i_ts]), int(p[i_b])))
                    except ValueError:
                        continue  # an empty battery field is ABSENT (never 0); a torn stamp is no row
        except OSError as exc:
            unreadable.append(f"{os.path.basename(path)}: {exc!r}")
    series.sort()
    return series, unreadable


def _ring_end(path: str, night_dir: str, contact: list[dict], battery: list[tuple[_dt.datetime, int]]) -> dict:
    base = os.path.basename(path)
    last = _last_stamp(path)
    if last is None:
        return {"file": base, "usable": False, "reason": "no stamped SpO2 row"}
    # The stamp is read ANCHORED (see `_relink_gap`): a ring whose device id were 14 digits would
    # otherwise pair on its serial. The search over the PPG2W name is unchanged — a sibling of the same
    # session carries the same stamp token, and only the SOURCE of that token moved.
    st = _w.file_start_stamp(base)
    blk = next((b for b in contact if st and f"_{st}_" in b["file"]), None)
    if blk is None or not blk["usable"]:
        tail, doff_at, why = None, None, "no paired PPG2W file" if blk is None else blk["reason"]
    else:
        tail, why = blk["tail_off"], None
        doff_at = _dt.datetime.fromisoformat(blk["doff_at"]) if blk["doff_at"] else None
    ppg_doff = ring_end_doff(tail, doff_at, last)
    dock = ring_dock_witness(battery, last)
    # The charger is the second road to a doff: it can only ADD one. A PPG2W doff stands whatever the battery did.
    doff = True if dock is not None and dock["docked"] else ppg_doff
    witness = "ppg2w-tail" if ppg_doff else "charger" if doff else None
    gap, no_stamp = _relink_gap(night_dir, _RING_SPO2, last)
    # The worn interval ends where EITHER witness goes quiet: the doff second is typically 0–4 s AFTER the SpO2
    # file's last row, and a worn end past the primary's own last row can never be covered by that file (the
    # SOLID-NIGHT continuity band read UNKNOWN on 2026-09-24 for 2 s of exactly that). Within the 30 s agreement
    # bound the tail can also start first; then it is the earlier one.
    worn_end = last
    if ppg_doff:
        assert doff_at is not None  # ring_end_doff is never True without a doff time
        worn_end = min(doff_at, last)
    return {
        "file": base,
        "usable": True,
        "end_at": last.isoformat(timespec="seconds"),
        "worn_end_at": worn_end.isoformat(timespec="seconds"),
        "reason": end_reason(doff, gap, relink_undetermined=no_stamp > 0),
        "relink_gap_s": None if gap is None else round(gap),
        "relink_names_unstamped": no_stamp,
        "ppg2w_file": None if blk is None else blk["file"],
        "ppg2w_unusable": why,
        "tail_off": tail,
        "doff_at": None if doff_at is None else doff_at.isoformat(timespec="seconds"),
        "ppg2w_contradicted": bool(tail) and ppg_doff is False,
        "doff_witness": witness,
        "dock_witness": dock,
    }


def wear_ends(night_dir: str, model: str, address: str | None = None) -> dict:
    """Every H10 / Verity / ring file end in the night with its named reason, and the device's worn-interval
    END — the latest usable end. A model without a rule says so in words, never a bare null.

    The ring recomputes `nightqc.ppg2w_contact_quality` rather than reading the night's QC summary: summaries
    written before the clock-second epoch carry a wrong `doff_at`. One pass per settled night, ~300 MB peak.

    With `address`, every usable end also carries `daemon_worn`: the daemon's own live worn verdict in force
    at that end, read from the night's `WORN.csv` (`daemon_worn_at`). It annotates; it changes no end."""
    ring = model == "O2Ring-S"
    spec = (_RING_SPO2, []) if ring else _WEAR_STREAM.get(model)
    if spec is None:
        return {"available": False, "reason": f"no wear-end rule for model {model!r}"}
    files = _recording_glob(night_dir, spec[0])
    contact = _ring_contact(files) if ring else []
    if ring:
        battery, link_unreadable = _ring_battery(night_dir)
    elif model == "VeritySense":
        battery, link_unreadable = _ring_battery(night_dir, _VERITY_LINK_DEVICE)
    else:
        battery, link_unreadable = [], []
    ends = []
    for f in files:
        try:
            ends.append(_ring_end(f, night_dir, contact, battery) if ring else _wear_end(f, night_dir, model, battery))
        except OSError as exc:
            ends.append({"file": os.path.basename(f), "usable": False, "reason": f"unreadable: {exc!r}"})
    wrows = daemon_worn_rows(night_dir, address) if address else None
    if wrows:
        apply_daemon_wear(ends, wrows)
    relink_off_body(ends)
    if address:
        for e in ends:
            if e["usable"]:
                e["daemon_worn"] = daemon_worn_at(wrows, _dt.datetime.fromisoformat(e["end_at"]))
    out = {"available": True, "ends": ends, "worn_end": worn_end_of(ends)}
    if link_unreadable:
        out["link_unreadable"] = link_unreadable  # the charger witness could not read these; named, never silent
    return out


def _ring_contact(spo2_files: list[str]) -> list[dict]:
    """The PPG2W contact blocks for these ring SpO2 files, read from EACH file's own folder.

    🔴 2026-10-18: the ring lost its link at 03:46 and reconnected at 03:46:22, so the second session's
    files landed in the 2026-10-19 folder. `_recording_glob` found that SpO2 file there, but the contact
    blocks were read from the night's folder alone. The second session had no PPG2W witness, its end read
    `quiet-end-unclassified`, and the ring's whole night went UNKNOWN although its PPG2W file was on disk.
    Each folder reads only the PPG2W files paired with a ring SpO2 file it holds, so a next-day folder
    costs only the sessions that belong to this night."""
    by_dir: dict[str, set[str]] = {}
    for f in spo2_files:
        by_dir.setdefault(os.path.dirname(f), set()).add(os.path.basename(f)[: -len("_SPO2.csv")] + "_PPG2W.txt")
    out: list[dict] = []
    for d in sorted(by_dir):
        out.extend(nightqc.ppg2w_contact_quality(d, only=frozenset(by_dir[d])))
    return out


# ONE WEAR RULE FOR THE H10 AND THE VERITY (owner 2026-11-09: "unify verity with h10 ... to keep rules
# simple"; the owner chose the value, 5 min, from the census below). The daemon's own worn decisions in
# `WORN.csv` decide which files hold a wear and where a wear ended:
#   a wear starts only after WEAR_SUSTAIN_S of unbroken worn decisions;
#   a wear ends at the first decision taken on the charger, or after WEAR_SUSTAIN_S of not-worn decisions;
#   a file that holds no wear is not worn, and cannot set the night's worn end.
# An abstention is no decision. A file with no decision is unchanged (§∅).
# CENSUS, capture box 2026-11-09, every file with WORN.csv decisions in 47 night folders:
#   off-body Verity files streamed on the desk or the charger: the longest worn run is 2.0 min;
#   not-worn runs inside a night file: at most 3 min in the Verity (wake at 04:25 to 06:02), 2 min in the H10.
# Night 2026-11-08 went UNKNOWN because 7 charger and desk files after its 04:15 doff were still usable,
# and the latest one, with a `link-loss` end at 10:54, set the worn end.
WEAR_SUSTAIN_S = 300.0


def daemon_wear_in_file(
    rows: list[tuple[_dt.datetime, bool | None, str, bool | None]],
    start: _dt.datetime,
    end: _dt.datetime,
    sustain_s: float = WEAR_SUSTAIN_S,
) -> dict | None:
    """The wear that the daemon's decisions show over ONE file span `[start, end]`. PURE.

    A decision is a row that says worn or not worn, or a row taken on the charger. An abstention is no
    decision: the decision before it still holds. Each decision holds until the next one, and the last
    one holds until `end`. None when the span holds no decision. Otherwise `wear` says whether a wear
    started, and `ended_at` / `ended_by` name the stamp and the cause (`charger` or `not-worn`) when the
    last wear ended in the span.

    `not-worn-at-end`: a not-worn run after the last wear that holds to `end`, shorter than `sustain_s`.
    A Verity stops its stream about 10 s after it leaves the skin, so a removal at the file end can never
    hold 300 s of not-worn decisions. CENSUS 2026-12-06 (vigil, 60 nights): a lone not-worn decision
    between worn ones came 143 times in 567,697 worn-state Verity decisions (about 1 in 4,000). The last
    decision of each of the 6 link-loss ends read worn. Night 2026-12-02 (a removal, owner-confirmed)
    ended on one not-worn decision 1 s before the file end."""
    span = [r for r in rows if start <= r[0] <= end and (r[1] is not None or r[3] is True)]
    if not span:
        return None
    held = list(zip(span, [r[0] for r in span[1:]] + [end]))
    run_i: int | None = None  # the index of the first decision of the current worn run
    wear_i: int | None = None  # the index of the first decision of the last wear
    for i, ((t, worn, _why, charging), until) in enumerate(held):
        if worn is not True or charging is True:
            run_i = None
            continue
        if run_i is None:
            run_i = i
        if (until - span[run_i][0]).total_seconds() >= sustain_s:
            wear_i = run_i
    out = {"wear": wear_i is not None, "decisions": len(span), "ended_at": None, "ended_by": None}
    if wear_i is None:
        return out
    off_i: int | None = None  # the index of the first decision of the current not-worn run
    for i, ((t, worn, _why, charging), until) in enumerate(held[wear_i + 1 :], start=wear_i + 1):  # the first is worn
        if charging is True:
            return dict(out, ended_at=t.isoformat(timespec="seconds"), ended_by="charger")
        if worn is True:
            off_i = None
            continue
        if off_i is None:  # a not-worn decision: the span holds no abstention
            off_i = i
        if (until - span[off_i][0]).total_seconds() >= sustain_s:
            return dict(out, ended_at=span[off_i][0].isoformat(timespec="seconds"), ended_by="not-worn")
    if off_i is not None:  # the file ended inside a not-worn run
        return dict(out, ended_at=span[off_i][0].isoformat(timespec="seconds"), ended_by="not-worn-at-end")
    return out


def apply_daemon_wear(ends: list[dict], rows: list[tuple[_dt.datetime, bool | None, str, bool | None]]) -> None:
    """Apply the one wear rule (`WEAR_SUSTAIN_S`) to each usable file end, in place.

    A file whose decisions hold no wear becomes unusable, with the key `daemon_no_wear`. A file whose
    last wear ended inside it gets that stamp as its worn end, when it is earlier, and a `doff` with the
    witness `daemon-charger` or `daemon-not-worn`. A file with no decision keeps its end as it was.
    A `not-worn-at-end` result changes only an end that is not a `doff` already: it is the weaker
    witness, and it never moves the worn end of a doff that a stronger witness found."""
    for e in ends:
        if not e["usable"]:
            continue
        st = _w.file_start_stamp(e["file"])
        if st is None:
            continue
        w = daemon_wear_in_file(
            rows, _dt.datetime.strptime(st, "%Y%m%d%H%M%S"), _dt.datetime.fromisoformat(e["end_at"])
        )
        if w is None:
            continue
        if not w["wear"]:
            e.update(
                usable=False,
                reason=f"not worn: no {WEAR_SUSTAIN_S:.0f} s worn run in the daemon's {w['decisions']} decisions",
                daemon_no_wear=True,
            )
            continue
        if w["ended_by"] == "not-worn-at-end" and e["reason"] == "doff":
            continue
        if w["ended_at"] is not None and w["ended_at"] < e["worn_end_at"]:
            e["worn_end_at"] = w["ended_at"]
            if e["reason"] != "doff":
                e["reason"] = "doff"
                e["doff_witness"] = f"daemon-{w['ended_by']}"


def relink_off_body(ends: list[dict]) -> None:
    """A usable `link-loss` end becomes a `doff` when the stream's next file is judged not worn by its PPI.

    OWNER RULING 2026-11-06 ("Night is obviously solid. Detection should be better"). MEASURED on the
    capture box: night 2026-11-05's Verity link dropped at 04:22:55 with no removal signature. The next
    file started 55 s later and reported a pulse on 0 of its 3156 PPI rows. The device relinked off the
    body, so the wear had ended by the link loss: the end is a doff, not "doff or loss" (SOLID-NIGHT §3.3).
    The worn end stays the last stamped row of the worn file, which is the conservative edge.

    The witness is the not-worn record's own `ppi_pulse_rows` key, never its reason text. Only the NEXT
    end counts: a worn file between the two keeps the link loss. Census 2026-11-06 over 142 night folders:
    2 link-loss ends had an unworn next file, and each was its night's worn end. A Verity in SDK mode
    serves no PPI, so the daemon's no-wear key (`apply_daemon_wear`) is the second witness."""
    for e, nxt in zip(ends, ends[1:]):
        if e["usable"] and e["reason"] == "link-loss" and ("ppi_pulse_rows" in nxt or "daemon_no_wear" in nxt):
            e["reason"] = "doff"
            e["doff_witness"] = f"relink-not-worn: {nxt['file']}"


def worn_end_of(ends: list[dict]) -> dict | None:
    """The device's worn-interval END from its file ends — the latest usable one — or None when none is
    usable. ONE rule, shared with `solid_night_inputs`, which re-derives it over a band-filtered subset."""
    usable = [e for e in ends if e["usable"]]
    last = max(usable, key=lambda e: e["end_at"]) if usable else None
    return {"at": last["worn_end_at"], "reason": last["reason"], "file": last["file"]} if last else None


_WORN_COLS = ("Phone timestamp", "address", "worn", "why")


def _vote_charging(cell: str) -> bool | None:
    """The `charging=` vote of one `WORN.csv` votes cell. PURE. None when the cell names no charging vote."""
    for part in cell.split(","):
        vote = part.strip()  # strip: the last cell of a CRLF line carries the line end
        if vote == "charging=True":
            return True
        if vote == "charging=False":
            return False
    return None


def daemon_worn_rows(night_dir: str, address: str) -> list[tuple[_dt.datetime, bool | None, str, bool | None]] | None:
    """The daemon's live worn decisions for ONE device address, from `WORN.csv` in each folder of the
    recording (`writers.append_worn_decision`), sorted by stamp. None when no folder holds the file.
    Each row is `(stamp, worn, why, charging)`. `charging` is the device's own charging flag from the
    `votes` cell, and None when the row carries no such vote.

    The file records what `worn_verdict` returned and what the not-worn drop acted on; no other artifact
    keeps it. A blank `worn` cell is an abstention and reads as None, never as not-worn (§∅). A torn row,
    or one whose stamp does not parse, holds no decision and is skipped."""
    dirs, _band = _recording_dirs_and_band(night_dir)
    paths = [os.path.join(d, _w.WORN_NAME) for d in dirs]
    paths = [q for q in paths if os.path.exists(q)]
    if not paths:
        return None
    want = address.strip().lower()
    out: list[tuple[_dt.datetime, bool | None, str, bool | None]] = []
    for q in paths:
        # `csv` with QUOTE_NONE reads each cell verbatim, so no strip can eat a cell. With no quoted
        # field, universal newlines give the same rows as newline="" (probed: 165480 inputs, 0 differ)
        with open(q, errors="replace") as fh:
            rows = csv.reader(fh, delimiter=";", quoting=csv.QUOTE_NONE)
            idx = {k: i for i, k in enumerate(next(rows, []))}
            if not all(k in idx for k in _WORN_COLS):
                continue  # a file without the decision columns holds no decision
            i_ts, i_a, i_w, i_y = (idx[k] for k in _WORN_COLS)
            i_v = idx.get("votes")
            for parts in rows:
                try:
                    t = _dt.datetime.fromisoformat(parts[i_ts])
                    addr, cell, why = parts[i_a], parts[i_w], parts[i_y]
                except (IndexError, ValueError):
                    continue  # a torn row or an unparseable stamp holds no decision
                votes = parts[i_v] if i_v is not None and i_v < len(parts) else ""
                if addr.strip().lower() == want and cell in ("", "0", "1"):
                    out.append((t, None if cell == "" else cell == "1", why, _vote_charging(votes)))
    out.sort(key=lambda r: r[0])  # on the stamp alone: a tie keeps the file order, so the last row wins
    return out


def daemon_worn_at(rows: list[tuple[_dt.datetime, bool | None, str, bool | None]] | None, at: _dt.datetime) -> dict:
    """The daemon's decision in force at `at`: the last row at or before it. PURE.

    Absence is said in words with every value None: no `WORN.csv` in the recording, or no row for this
    device at or before `at`. Neither one is a not-worn verdict."""
    if rows is None:
        return {"at": None, "worn": None, "why": None, "reason": "no WORN.csv in the recording's folders"}
    before = [r for r in rows if r[0] <= at]
    if not before:
        return {
            "at": None,
            "worn": None,
            "why": None,
            "reason": "no WORN.csv row for this address at or before the end",
        }
    t, worn, why, _charging = before[-1]
    return {"at": t.isoformat(timespec="seconds"), "worn": worn, "why": why, "reason": None}


def _device_keys(devices: list[dict]) -> list[str]:
    """Every string that identifies a configured device in a log line — its name AND its address.

    The same pair `read_journal` matches on, and for the same measured reason: the offline-op lines carry
    ONLY the address, so a name-only match sees a fraction of them. A clock-event line that names neither
    keeps an empty `devices` list rather than being dropped — an event the box recorded is a record even
    when the line does not say whose clock it was, and a tripwire must not fire through it."""
    out: list[str] = []
    for d in devices:
        if not isinstance(d, dict):
            continue
        for k in ("name", "address"):
            v = d.get(k)
            if v:
                out.append(str(v))
    return out


# The named reason a night whose folder name is not a date carries in `journal`. Starts with
# "unavailable" so every reader that keys on that prefix (solid_night_inputs) treats it as unread.
NO_ANCHOR = "unavailable — night name is not a date, so there is no journal window (never anchored to now)"


def audit_window(day: _dt.datetime) -> tuple[_dt.datetime, _dt.datetime]:
    """The `(since, until)` of the journal for the night that starts on the date `day`.

    🔴 THE END FOLLOWS THE NIGHT BAND (Tern #23726, read 27 J3). It was 06:00 of the next day, and the band
    ends at `nightqc._NIGHT_END_H`, 10:00. So each gap of a late sleeper after 06:00 had no journal line that
    could name it, and an unnamed gap counts against the night. The cause of a gap at the last second of the
    band is logged up to `ATTRIB_FORWARD_S` after it, so the window reaches that much further."""
    return (
        day - _dt.timedelta(hours=6),
        day + _dt.timedelta(hours=24 + nightqc._NIGHT_END_H, seconds=ATTRIB_FORWARD_S),
    )


def audit_night(
    night_dir: str,
    devices: list[dict],
    *,
    journal=read_journal,
    clock_events=read_clock_events,
    job_spans=read_job_spans,
    journal_shape_of=read_journal_shape,
    probe_armed=read_probe_armed,
    stall_attr=read_stall_attribution,
) -> dict:
    """The LOSS-AUDIT.json body: per device, the primary stream's gaps by cause, span, and whether the
    device's own evidence says it was worn that night."""
    night = os.path.basename(night_dir.rstrip("/"))
    day: _dt.datetime | None
    try:
        day = _dt.datetime.strptime(night, "%Y-%m-%d")
    except ValueError:
        day = None
    # The journal window as the readers' leading arguments: (since, until), or EMPTY for an undated night.
    window: tuple[_dt.datetime, ...]
    probe_window: tuple[_dt.datetime, ...]
    if day is None:
        # ∅ NO ANCHOR, NO WINDOW (Clock Contract §2.6/§4). The window used to fall back to TODAY's
        # midnight, so every journal-derived field below described a span the night never had. With no
        # date the journal is not read at all: each reader's own "unavailable" shape is written instead.
        # No placeholder bounds either: a `None` pair that nothing reads is a value no test can observe.
        window = probe_window = ()

        def _unread(*_a):
            return None

        journal = clock_events = job_spans = journal_shape_of = probe_armed = _unread

        def stall_attr(nd):
            return stall_attribution(None, nd)

    else:
        window = audit_window(day)
        probe_window = (window[0], day + _dt.timedelta(hours=PROBE_WINDOW_END_H))
    # The gap stamps are on the capture axis and the journal is on civil time. A clock change inside a
    # session puts them one hour apart, so on such a night the readers get the journal on the capture axis.
    absorbed, clock_unread = absorbed_spans(night_dir)
    if absorbed and window:
        run = _axis.journal_runner(absorbed, subprocess.run)
        journal, clock_events, job_spans, probe_armed = (
            functools.partial(f, run=run) for f in (journal, clock_events, job_spans, probe_armed)
        )
    out: dict = {"night": night, "devices": {}, "journal": "read" if day else NO_ANCHOR}
    out["clock_logs_unread"] = clock_unread
    # SOLID-NIGHT §A5's record set, read ONCE for the night and written beside it. `journal: "read"` above
    # is a status; this is the evidence. `None` (journalctl unavailable) is kept DISTINCT from `[]` (read,
    # and no clock event happened) — the tripwire may fire only over the second, and collapsing them is
    # how a detector convicts a night the daemon logged.
    ce = clock_events(*window)
    out["clock_events"] = (
        None
        if ce is None
        else [
            {
                "at": t.isoformat(timespec="seconds"),
                "phrase": phrase,
                "devices": sorted(n for n in _device_keys(devices) if n and n in ln),
            }
            for t, phrase, ln in ce
        ]
    )
    out["clock_events_source"] = "journalctl -u tepna-capture" if ce is not None else "unavailable"
    # THE NAME-TO-ADDRESS BINDING, written beside the night for the reason `clock_events` is: the verdict
    # side reads neither the journal nor the config, and a clock-event line usually carries only the
    # address. Without this key the A5 consumer holds a device NAME and can claim none of those records —
    # 113 of 115 in-window records over 70 audits, measured 2026-10-28 on the capture host (residue
    # `2026-10-28-a-journal-clock-record-that-names-an-address-reaches-neither-a5-arm`, owner ruling of
    # 2026-10-28). ONE MAP rather than a field on each device entry: five branches below write those
    # entries, a sixth would be easy to miss, and the consumer wants one lookup. A device the config gives
    # no address keeps a null, which leaves an absent binding distinguishable from an empty one (§∅).
    out["device_addresses"] = {
        str(d.get("name") or d.get("model")): (str(d["address"]) if d.get("address") else None)
        for d in devices
        if isinstance(d, dict) and (d.get("name") or d.get("model"))
    }
    # The box's OWN jobs as spans, read once for the night — see `read_job_spans`. Written beside the
    # night for the reason `clock_events` is: the verdict side has no journal and journald rotates.
    js = job_spans(*window)
    out["job_spans"] = (
        None
        if js is None
        else [
            {"at": a.isoformat(timespec="seconds"), "until": b.isoformat(timespec="seconds"), "cause": c}
            for a, b, c in js
        ]
    )
    # The journal's SHAPE over the same window. `None` when it could not be read — see `journal_shape`.
    out["journal_shape"] = journal_shape_of(*window)
    # WHAT THE STALL BIN COVERS, beside the causes it assigns. Constant and pre-stated, so it is written
    # on every path — a reader of this file learns the sample without holding the source open.
    out["stall_sample"] = stall_sample()
    # WHO HELD IT, beside what the bin covers. Written on every path for the reason `stall_sample` is:
    # the verdict side has no journal, journald rotates, and `STALLS.jsonl` lives beside the night. An
    # instrument that was never armed says so by name here rather than reading as a clean night.
    out["stall_attribution"] = stall_attr(*window, night_dir)
    # THE PROBE DECLARATION'S JOURNAL HALF (SOLID-NIGHT-COWEAR-AND-PROBE §2), written beside the night
    # for the reason `clock_events` above is: the verdict side has no journal and journald rotates.
    # `None` (unread) stays distinct from `[]` (read, no probe armed) — only the second may let a night
    # be judged. `probe_spans` is what declares the night; the ARMED lines stay as the record of a request.
    pa = probe_armed(*probe_window)
    out["probe_armed"] = (
        None
        if pa is None
        else [{"at": t.isoformat(timespec="seconds"), "line": ln} for t, ln in pa if _probe.ARMED_NEEDLE in ln]
    )
    out["probe_spans"] = None if pa is None else _probe.trace_spans(pa)
    out["probe_armed_source"] = "journalctl -u tepna-capture" if pa is not None else "unavailable"
    # The ring's SAMPLE-based completeness, beside the night's time-based gap ledger and never folded
    # into it. The two are in different units and answer different questions; residue
    # `2026-09-27-sample-shortfall-without-a-time-gap-is-unmeasured` is the night where the time measure
    # read near zero per hour while about 4,600 samples an hour were absent.
    out["ring_samples"] = sample_completeness(night_dir)
    for d in devices:
        if not isinstance(d, dict):
            continue
        model = str(d.get("model") or "")
        pat = PRIMARY_BY_MODEL.get(model)
        name = str(d.get("name") or model)
        if not pat:
            out["devices"][name] = {"primary": None, "reason": f"no primary stream known for model {model!r}"}
            continue
        files = _recording_glob(night_dir, pat)
        if not files:
            # ∅ NIGHT ABSENT is its own class (residue 2026-09-23-loss-audit-cannot-attribute-a-night-with-no-file).
            # `lost_min` is measured INSIDE a recorded span, so a device with no span contributes nothing and
            # reads exactly like a clean one. The flag is written HERE, from the device's own declaration
            # (`optional` ⇒ a manual backup, not expected — SOLID-NIGHT §3.2), so the verdict keys on it
            # rather than inferring absence from missing rows.
            out["devices"][name] = {
                "primary": pat,
                "file": None,
                "reason": "no primary file this night",
                "night_absent": not d.get("optional"),
            }
            continue
        # EVERY fragment, not the largest one. `max(getsize)` audited a single file per device, so on a
        # fragmented night the ledger read as the whole night while most of the recorded span was never
        # examined — measured on vigil 2026-09-24: 2026-09-10 H10 4 files, 53.7 % of the span unaudited;
        # 2026-09-19 Verity 5 files, 55.2 %; 2026-09-05 ring 32 files, 18.7 %. The `wear` block below
        # already walked every file (`wear_ends`), so the two halves of one audit disagreed about which
        # night they were describing.
        f = max(files, key=os.path.getsize)  # still reported as `file`: the largest fragment
        scans, unreadable = [], []
        for q in sorted(files):
            try:
                scans.append((os.path.basename(q), stream_scan(q)))
            except OSError as exc:
                # ONE bad fragment must not discard the readable ones — that is the same "does not end the
                # night" rule the single-file path already had, one level down.
                unreadable.append({"file": os.path.basename(q), "reason": f"unreadable: {exc!r}"})
        if not scans:
            out["devices"][name] = {
                "primary": pat,
                "file": os.path.basename(f),
                "reason": unreadable[0]["reason"],  # no scan over at least one file means one refused
            }
            continue
        # chronological by the file's OWN first row, not by name: the name carries the session start, and a
        # fragment whose name lies would put a boundary the wrong way round.
        scans.sort(key=lambda kv: (kv[1]["first"] is None, kv[1]["first"] or _dt.datetime.min, kv[0]))
        # each gap carries the fragment it came from, so a reader can tell an in-file hole from a boundary
        recs = [{"at": t, "s": g, "file": n} for n, sc in scans for t, g in sc["gaps"]]
        delays = [d for _n, sc in scans for d in sc["delays"]]
        # ∅ the device span covers the files that carried a stamp; with none, the device has no span
        spans = [sc["span"] for _n, sc in scans if sc["span"] is not None]
        span = sum(spans) if spans else None
        cut = scans[0][1]["cut"]
        n_boundary = 0
        unjudged = []
        for (pn, pv), (nn, nx) in zip(scans, scans[1:]):
            if clock_unread:
                # No length is stated: with a lost log, a gap of one hour can be a gap of seconds, and a
                # restart can show no gap at all. The boundary has a name and a reason instead.
                unjudged.append({"after": pn, "before": nn, "reason": CLOCK_LOG_UNREADABLE})
                continue
            b = boundary_gap(pv, {**nx, "first": _axis.next_first(pv["last"], nx["first"], absorbed)})
            if b is None:
                continue
            if b[0] == "delay":
                delays.append((b[1], b[2], b[3]))
            else:
                recs.append({"at": b[1], "s": b[2], "boundary": True})
                n_boundary += 1
        recs.sort(key=lambda r: (r["at"], r["s"]))
        # A STREAM WHOSE OWN AXIS CANNOT ANSWER GETS A SECOND WITNESS, and only such a stream.
        # GATED ON THE RING'S OWN PRIMARY, not merely on "this scan found no counter": `duration_s` is the
        # RING's production counter and says nothing whatever about an H10, and a Polar file that happens
        # to carry no device column (an older night, a torn header) must keep the behaviour it had rather
        # than borrow another device's witness. #3157's classification is untouched for every Polar stream.
        # (`stream_scan` learns `period_ns` from device times alone, so a period implies a device clock.)
        if pat == _RING_SPO2 and not any(sc["period_ns"] for _n, sc in scans):
            witness = signal_witness(night_dir)
            # EVERY GAP KEEPS ITS PLACE IN THE LIST. The witness names what the ring produced across it
            # and nothing more: a produced span we do not hold is `"undelivered"` and stays in `by_cause`
            # and in loss beside `"silence"`, while `"unwitnessed"` is subtracted below as it always was.
            # #3168 moved a produced span into `delays` instead, which took real holes out of the number
            # the night is judged on; `witness_judges` carries that reversal and the reason for it.
            for r in recs:
                verdict_, advance = witness_judges(witness, r["at"], r["s"])
                r["witness"] = verdict_
                r["witness_advance_s"] = None if advance is None else round(advance, 1)
        gaps = [(r["at"], r["s"]) for r in recs]
        address = str(d.get("address") or "")
        ev = journal((name, address) if address else name, *window)
        if ev is None and day is not None:
            out["journal"] = "unavailable — every gap is unattributed"
        detail = attribute_gaps_detail(gaps, ev, js)
        # THE RING'S OWN FRAMES OUTRANK `unattributed`, and nothing else. A gap with a journal line keeps
        # that line's cause, and a night with no journal keeps `unattributed (no journal)`, because the
        # frames say what the ring reported and not why the box did anything. The seconds stay in loss:
        # the SpO2 values across the gap do not exist anywhere (§∅). Only the cause changes.
        if pat == _RING_SPO2:
            readings = ring_readings(night_dir)
            for r in detail:
                n = no_reading_frames(readings, r["at"], r["s"]) if r["cause"] == "unattributed" else None
                if n is not None:
                    r["cause"] = DEVICE_NO_READING
                    r["no_reading_frames"] = n
        per_gap = [(r["at"], r["s"], r["cause"]) for r in detail]
        # ONE LIST STILL. `by_cause` covers every published gap, so `gaps` and `by_cause` cannot disagree
        # — the invariant `test_the_published_gaps_are_exactly_what_by_cause_sums` defends. What changes is
        # `lost_min`, and only by SUBTRACTING a portion computed from that same list.
        by_cause = by_cause_of(per_gap)
        # ∅ — `lost_min` is the number the night is JUDGED on: it feeds `worn_lost_min` and from there the
        # verdict's `worn_but_not_recorded_fraction`. So it must stay a claim about signal that
        # demonstrably does NOT exist. A gap no device-side witness could judge is not that claim, and
        # counting it there is what made every ring event-loop stall read as the ring losing signal.
        # Reported under its own name instead: reduced coverage annotates (§∅ owner ruling 2026-09-17).
        unseen = [
            (r["at"], r["s"], bool(w.get("boundary")))
            for r, w in zip(detail, recs)
            if w.get("witness") == "unwitnessed"
        ]
        unwitnessed = sum(s for _at, s, _b in unseen) / 60.0
        lost = sum(by_cause.values()) - unwitnessed
        worn = _has_worn_evidence(night_dir, model)
        # THE WORN LOSS STOPS AT THE WORN END (`after_worn_end_s`). `lost_min` and `by_cause` still cover
        # every gap; only the number the night is judged on, and its span, end where the wear ends.
        wear = wear_ends(night_dir, model, address or None)
        end_at = (wear.get("worn_end") or {}).get("at")
        end = _dt.datetime.fromisoformat(end_at) if end_at else None
        witnessed = [(r["at"], r["s"]) for r, w in zip(detail, recs) if w.get("witness") != "unwitnessed"]
        after = after_worn_end_s(witnessed, end) / 60.0
        # AND IT STARTS AT THE WORN START (`worn_start_of`): a file judged not worn before the first worn
        # file is a charger or desk stream, and its gaps are not signal the wearer lost.
        start = worn_start_of(wear.get("ends") or [], scans)
        before = before_worn_start_s(witnessed, start) / 60.0
        # THE DENOMINATOR HOLDS WHAT THE NUMERATOR COUNTS (Shrike 850 F2). `span_before_s` sums each file's
        # own extent, so an in-file gap sits inside it. A boundary gap sits between two files and inside no
        # extent, while `lost` above counts it. The witnessed seams inside the worn window join the span.
        seam_s = inside_worn_s(
            [
                (r["at"], r["s"])
                for r, w in zip(detail, recs)
                if w.get("boundary") and w.get("witness") != "unwitnessed"
            ],
            start,
            end,
        )
        # THE UNWITNESSED MINUTES INSIDE THE WEAR (Tern #23726, read 28 K1), and the part of them between two
        # files. That part is in no file's extent, so the span with these minutes counted needs it as well.
        unseen_worn_s = inside_worn_s([(at, s) for at, s, _b in unseen], start, end)
        unseen_seam_s = inside_worn_s([(at, s) for at, s, b in unseen if b], start, end)
        out["devices"][name] = {
            "primary": pat,
            # the LARGEST fragment, kept under its old name so a reader of an older ledger is not misled
            # about which key changed meaning; `files` below is the population actually audited.
            "file": os.path.basename(f),
            "files": [
                {
                    "file": n,
                    "span_min": None if sc["span"] is None else round(sc["span"] / 60.0, 1),
                    "gaps": len(sc["gaps"]),
                    "delays": len(sc["delays"]),
                    # 🔴 THE ENDPOINTS, PUBLISHED SO A BOUNDARY ACROSS FOLDERS CAN BE JUDGED AT ALL. They
                    # were computed here and consumed only here, which was enough while a night WAS a
                    # folder. It is not: a recording may span two folders (NIGHT-IS-THE-RECORDING, #3297),
                    # each with its own audit, and the gap between the evening's last file and the
                    # morning's first is seen by NEITHER — while `stream_scan`'s own docstring says that
                    # gap "is exactly the loss that made the night fragment". `boundary_gap` already
                    # knows how to judge it and already distinguishes a delay from a loss by the device
                    # counter (#3157); it only ever lacked these six fields on the far side of the JSON.
                    # ADDITIVE: every existing reader of `files[]` sees exactly what it saw before.
                    "first": _iso(sc["first"]),
                    "last": _iso(sc["last"]),
                    "first_dev": sc["first_dev"],
                    "last_dev": sc["last_dev"],
                    "period_ns": sc["period_ns"],
                    "cut": sc["cut"],
                }
                for n, sc in scans
            ]
            + unreadable,
            "span_min": None if span is None else round(span / 60.0, 1),
            "gap_cut_s": round(cut, 2),
            # contiguous stretches of delivery: one per file, plus one for every gap INSIDE a file. A
            # boundary gap does not add one — the fragment after it is already counted by its own file.
            "fragments": len(gaps) - n_boundary + len(scans),
            "boundary_gaps": n_boundary,
            # the boundaries that no clock log can place: not in `gaps`, and not proof of no gap
            "boundaries_unjudged": unjudged,
            # minutes of gap no device-side witness could judge — NOT loss, and not silently dropped
            "unwitnessed_min": round(unwitnessed, 1),
            # the same minutes inside the worn interval: `night_verdict` asks if they could move the status
            "worn_unwitnessed_min": round(unseen_worn_s / 60.0, 1) if worn else None,
            "worn_unwitnessed_seam_min": round(unseen_seam_s / 60.0, 1) if worn else None,
            "lost_min": round(lost, 1),
            "by_cause": {k: round(v, 1) for k, v in sorted(by_cause.items(), key=lambda kv: -kv[1])},
            # every gap with its start, length and cause — what `by_cause` sums, kept so a consumer can
            # count gaps inside the worn interval (SOLID-NIGHT §3.4) rather than over the whole file.
            # every gap of every fragment, plus the gaps BETWEEN fragments (`boundary: true`), so an
            # empty list is now "none in the night" for this stream. `cause_dir` says which side of the
            # gap start its cause was found on; `in_gap_cause` is an event deeper inside the outage,
            # recorded but never the attribution (see ATTRIB_FORWARD_S).
            "gaps": [
                {
                    "at": r["at"].isoformat(timespec="seconds"),
                    "s": r["s"],  # whole seconds, as `parse_stamp` reads them
                    "cause": r["cause"],
                    "cause_dir": r["cause_dir"],
                    "backward_cause": r["backward_cause"],
                    "in_gap_cause": r["in_gap_cause"],
                    # present only on a gap the ring's own frames declared empty
                    **({"no_reading_frames": r["no_reading_frames"]} if "no_reading_frames" in r else {}),
                    **({"boundary": True} if w.get("boundary") else {"file": w["file"]}),
                    # present only where a second witness was consulted: the ring's streams
                    **(
                        {"witness": w["witness"], "witness_advance_s": w["witness_advance_s"]} if "witness" in w else {}
                    ),
                }
                for r, w in zip(detail, recs)
            ],
            # host gaps the DEVICE clock shows were only late delivery: 0 samples lost, never in `gaps`/`lost_min`
            "delays": [{"at": t.isoformat(timespec="seconds"), "s": g, "device_ns": d} for t, g, d in delays],
            "delayed_min": round(sum(g for _, g, _ in delays) / 60.0, 1),
            "worn_evidence": worn,
            "worn_lost_min": round(lost - after - before, 1) if worn else (0.0 if worn is False else None),
            # the same minutes per CAUSE, so the verdict can say what its fraction is made of. `by_cause`
            # cannot: it covers the gaps outside the wear and the ones no witness could judge.
            "worn_by_cause": worn_by_cause(detail, recs, start, end) if worn else None,
            # the gap minutes after the worn end, kept out of `worn_lost_min` and named here
            "after_worn_end_min": round(after, 1),
            # the gap minutes before the worn start, kept out of `worn_lost_min` and named here
            "before_worn_start_min": round(before, 1),
            "worn_start_at": _iso(start),
            # the recorded span inside the worn interval: what `night_verdict` divides `worn_lost_min` by
            # the files' worn extent PLUS the worn seams between them; `worn_seam_min` is the second part
            # ABSENT, not 0.0, when no file carried a stamp: `night_verdict` then names the device
            # `worn-span-unmeasured` instead of counting it as checked over zero minutes.
            **({} if span is None else {"worn_span_min": round((span_before_s(scans, end, start) + seam_s) / 60.0, 1)}),
            "worn_seam_min": round(seam_s / 60.0, 1),
            "daemon_caused_min": round(sum(v for k, v in by_cause.items() if k.startswith("daemon:")), 1),
            # where the WORN interval ends, per device, with its reason — gaps above are not wear
            "wear": wear,
        }
    return out


def wear_by_device(night_dir: str, devices: list[dict]) -> dict:
    """`{device name: wear_ends(...)}` for the configured devices — the mapping `nightqc.summarize`
    takes as its `wear` argument.

    The name and model are derived exactly as `audit_night` derives them, so a device is keyed the same
    way in both files and a reader can join them. A device with no model, or a model with no wear rule,
    is simply ABSENT from the mapping rather than present with a null: `nightqc` already reads a missing
    key as "not determined", and an entry saying nothing is one more thing that can be mistaken for a
    measurement."""
    out: dict = {}
    for d in devices or []:
        if not isinstance(d, dict):
            continue
        model = str(d.get("model") or "")
        name = str(d.get("name") or model)
        if not model or model not in WORN_EVIDENCE_BY_MODEL:
            continue
        out[name] = wear_ends(night_dir, model, str(d.get("address") or "") or None)
    return out


def night_verdict(audit: dict, *, night_dir: str, commit: str | None = None) -> dict:
    """One `tepna.verdict/1` over the night: population = configured devices with a primary stream on disk
    (checked) vs those without (excluded). UNKNOWN with the measurement until a bar exists; with a bar,
    FAIL names the device and the cause."""
    devs = audit.get("devices") or {}
    # ∅ N3-1 (2026-11-15) — A FILE THAT CANNOT BE READ IS NOT A MEASUREMENT. `audit_night` writes a
    # device entry with `file` SET and no `lost_min` when every fragment raised, so keying `checked` on
    # `file` alone put that entry in the measured population and `by_device` below raised
    # `KeyError: 'lost_min'`. `write_night` caught the raise and published UNKNOWN with `result: null`,
    # so ONE unreadable primary threw away every other device's measurement for the night, and the
    # reason read as a crash instead of the absence it is. The predicate now asks for the measurement
    # itself, and the excluded names travel in `unreadable` below — an exclusion nobody names reads as
    # agreement.
    checked = {n: v for n, v in devs.items() if isinstance(v, dict) and v.get("file") and "lost_min" in v}
    unreadable = sorted(n for n, v in devs.items() if isinstance(v, dict) and v.get("file") and "lost_min" not in v)
    evidence = [TOOL, os.path.join(night_dir, AUDIT_NAME), "journalctl -u tepna-capture"]
    # 🔴 AN ABSENT WORN SPAN IS NOT THE WHOLE-FILE SPAN (2026-11-18). This used to substitute
    # `span_min` when `worn_span_min` was absent (an older LOSS-AUDIT.json), and the substitution moves
    # the VERDICT the wrong way: a device worn 6 h of a 20 h night that lost 30 min reads
    # 30/1200 = 2.5 % instead of 30/360 = 8.3 %, so the night looks more than three times better than it
    # is. `span_min` is the file's whole extent — a different quantity — and spending it here is §∅
    # absence-as-value at the one number the night is JUDGED on. A device with no measured worn span is
    # left out of the fraction and NAMED in `worn_span_unmeasured`; the fraction is measured over the
    # devices that could answer, and with none it stays null (reduced coverage annotates, never guesses).
    measured_worn = {n: v for n, v in checked.items() if v.get("worn_evidence") and "worn_span_min" in v}
    span_unmeasured = sorted(n for n, v in checked.items() if v.get("worn_evidence") and n not in measured_worn)
    worn_span = sum(v["worn_span_min"] for v in measured_worn.values())
    # The PUBLISHED loss still covers every worn device; only the RATIO is restricted to a measured span.
    worn_lost_all = sum(v["worn_lost_min"] or 0.0 for v in checked.values() if v.get("worn_evidence"))
    worn_lost = sum(v["worn_lost_min"] or 0.0 for v in measured_worn.values())
    frac = round(worn_lost / worn_span, 4) if worn_span > 0 else None
    # K1 (Tern #23726, 2026-12-24): THE MINUTES THAT NO WITNESS JUDGED, per device, inside the wear. They are
    # not in `frac`, so a PASS could hide any number of them. `most` is the fraction if all of them are loss.
    # An audit from before this key names no such minute, and its status stays as it was.
    unseen = {n: v["worn_unwitnessed_min"] for n, v in sorted(measured_worn.items()) if v.get("worn_unwitnessed_min")}
    unseen_seam = sum(measured_worn[n]["worn_unwitnessed_seam_min"] for n in unseen)
    most = None if frac is None else round((worn_lost + sum(unseen.values())) / (worn_span + unseen_seam), 4)
    # VRD-loss-audit-1 (2026-12-01): `checked` is the population the criterion's fraction is MEASURED OVER
    # (the devices in `measured_worn`), not every device with a readable primary. A readable device with no
    # worn evidence, or worn evidence and no worn span, adds nothing to the fraction, so counting it as
    # checked made `checked + excluded = eligible` true while the denominator covered fewer devices.
    # Those devices are EXCLUDED, and `excluded_reasons` names each one and why.
    excluded_reasons = {}
    for n, v in devs.items():
        if n in measured_worn:
            continue
        if not isinstance(v, dict) or not v.get("file"):
            excluded_reasons[n] = (
                "night-absent" if isinstance(v, dict) and v.get("night_absent") is True else "no-primary-file"
            )
        elif "lost_min" not in v:
            excluded_reasons[n] = "unreadable-primary"
        elif not v.get("worn_evidence"):
            excluded_reasons[n] = "no-worn-evidence"
        else:
            excluded_reasons[n] = "worn-span-unmeasured"
    pop = {"checked": len(measured_worn), "eligible": len(devs), "excluded": len(devs) - len(measured_worn)}
    # EXPECTED devices that left no primary file. Excluded from `checked` (nothing to measure) but never
    # from the verdict: a PASS over the devices that DID record says nothing about these.
    absent = sorted(n for n, v in devs.items() if isinstance(v, dict) and v.get("night_absent") is True)
    result = {
        "night_absent": absent,
        # A boundary with no answer is in no gap below, so the loss of these devices is a lower limit.
        "boundaries_unjudged": {
            n: len(v["boundaries_unjudged"]) for n, v in sorted(checked.items()) if v.get("boundaries_unjudged")
        },
        # THE PRIMARIES THAT EXISTED AND COULD NOT BE READ. They sit in `excluded`, so a reader of
        # `population` alone cannot tell them from a device that recorded nothing at all.
        "unreadable": unreadable,
        "excluded_reasons": excluded_reasons,
        "worn_but_not_recorded_fraction": frac,
        "worn_lost_min": round(worn_lost_all, 1),
        # the worn minutes of gap that no witness could judge, per device: named here on each status
        "worn_unwitnessed_min": unseen,
        "worn_but_not_recorded_fraction_at_most": most,
        # NO NULL ARM HERE, AND NOT BECAUSE 0.0 WOULD BE HONEST: a zero would read as "the device was
        # worn for no time", which is the absence this row is about. The arm is absent because nothing
        # can reach it. An empty `measured_worn` sums to `worn_span` 0, so `frac` is None and the
        # NOT_APPLICABLE return above ships `result=None` before this dict is read. A guard here would
        # be dead code that no test can observe, which the diff-scoped mutation gate reported as a
        # survivor on 2026-11-18 (`x_night_verdict__mutmut_111`).
        "worn_span_min": round(worn_span, 1),
        # The worn devices whose denominator could not be measured, so the fraction above is over a
        # smaller population than `worn_lost_min` and the reader can see which one is missing.
        "worn_span_unmeasured": span_unmeasured,
        "daemon_caused_min": round(sum(v.get("daemon_caused_min") or 0.0 for v in checked.values()), 1),
        "by_device": {
            n: {"lost_min": v["lost_min"], "fragments": v["fragments"], "top_cause": next(iter(v["by_cause"]), None)}
            for n, v in checked.items()
        },
        "journal": audit.get("journal"),
        # THE JOURNAL'S SHAPE, so the morning's verdict names a flood instead of a person finding it five
        # nights later. It does NOT move `status`: the criterion is pre-stated and single
        # (`worn_but_not_recorded_fraction`), and widening a published criterion would break every stored
        # verdict and every consumer of this gate for a finding that is not capture loss. Whether a
        # flooded journal should FAIL a night is the owner's to rule; that it is REPORTED is this row.
        # On the NOT_RUN / NOT_APPLICABLE paths above `result` is None by contract, so the shape's
        # always-written home is `LOSS-AUDIT.json` — which is the artifact the row asked for.
        "journal_shape": audit.get("journal_shape"),
        # THE STALL BIN'S COVERAGE, republished here for the reason `journal_shape` is: a consumer of the
        # verdict reads `by_cause` and must know that this one cause is a 1 s, one-per-300 s sample.
        "stall_sample": audit.get("stall_sample"),
        # AND WHO HELD IT. A consumer reading `daemon:event-loop stall` in `by_cause` can now tell an
        # unnamed holder from an un-armed instrument without opening the night's own file.
        "stall_attribution": audit.get("stall_attribution"),
    }
    if not devs:
        return _verdict.make(
            gate=GATE,
            status="NOT_RUN",
            population=pop,
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            reason="no device is configured — nothing to audit",
            tool=TOOL,
            commit=commit,
        )
    if not checked and unreadable:
        # NOT_RUN would say the night held nothing to audit, and a primary stream DID exist. `result` is
        # None for the reason the two NOT_RUN arms pass None: over an empty `checked` every figure in it
        # is a 0.0 nobody measured, so the names ride the reason instead (§∅).
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population=pop,
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            reason="every primary stream this night was unreadable — "
            + ", ".join(unreadable)
            + "; the night is undecided, not clean",
            tool=TOOL,
            commit=commit,
        )
    if not checked:
        return _verdict.make(
            gate=GATE,
            status="NOT_RUN",
            population=pop,
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            reason="no configured device left a primary stream this night",
            tool=TOOL,
            commit=commit,
        )
    # WHICH DEVICE AND WHICH CAUSE (VERDICT-CONTRIBUTIONS-2026-10-04 §2), as a field a machine reads. With no
    # fraction there is nothing to take apart, so the block is absent.
    block = (
        None
        if frac is None
        else _verdict.decomposition(CRITERION["name"], CRITERION["unit"], loss_terms(devs, worn_span, excluded_reasons))
    )
    if absent and not (frac is not None and frac > THRESHOLD):
        # A clear FAIL below outranks this (a failure is not hidden behind an unknown). Otherwise neither
        # PASS nor NOT_APPLICABLE can be said over a population with an expected device missing.
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population=pop,
            criterion=CRITERION,
            result=result,
            contributions=block,
            evidence=evidence,
            reason=f"night absent: expected device(s) left no primary file — {', '.join(absent)}; "
            f"the {len(checked)} that recorded cannot speak for them",
            tool=TOOL,
            commit=commit,
        )
    if unreadable and not (frac is not None and frac > THRESHOLD):
        # The same precedence the `absent` arm states, and its own reason: a clear FAIL outranks this,
        # and no PASS can be said over a population whose other primary could not be read. When a night
        # carries BOTH classes the arm above answers first, and `result["unreadable"]` still names these.
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population=pop,
            criterion=CRITERION,
            result=result,
            contributions=block,
            evidence=evidence,
            reason="unreadable primary stream(s) — "
            + ", ".join(unreadable)
            + f"; the {len(checked)} device(s) that could be read cannot speak for them",
            tool=TOOL,
            commit=commit,
        )
    if frac is None:
        # TWO ABSENCES, TWO REASONS. "No worn evidence" is not the same as "worn, but no worn span was
        # measured", and the second one used to be answered by reading the whole-file span instead.
        _why = (
            "no worn span could be measured for "
            + ", ".join(span_unmeasured)
            + " — the audit carries no `worn_span_min` for it (an older audit, or a primary with no "
            "readable stamp), and the whole-file span is not a substitute "
            "for it; the criterion cannot bind on an unmeasured denominator"
            if span_unmeasured
            else "no device carried worn evidence this night — the criterion does not bind"
        )
        return _verdict.make(
            gate=GATE,
            status="NOT_APPLICABLE",
            population=pop,
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            reason=_why,
            tool=TOOL,
            commit=commit,
        )
    if most is not None and frac <= THRESHOLD < most:
        # ONE CASE ONLY: the status depends on minutes that no witness judged. A loss that is over the bar
        # without them is a FAIL below, and a night that stays under the bar with them is a PASS.
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population=pop,
            criterion=CRITERION,
            result=result,
            contributions=block,
            evidence=evidence,
            reason="gap minutes that no witness could judge decide this night — "
            + ", ".join(f"{n} {m} min" for n, m in unseen.items())
            + f"; the worn loss is {frac:.1%} without them and {most:.1%} with them (bar {THRESHOLD:.1%})",
            tool=TOOL,
            commit=commit,
        )
    if frac <= THRESHOLD:
        return _verdict.make(
            gate=GATE,
            status="PASS",
            population=pop,
            criterion=CRITERION,
            result=result,
            contributions=block,
            evidence=evidence,
            reason=None,
            tool=TOOL,
            commit=commit,
        )
    # THE DEVICE AND THE CAUSE OF THE WORN LOSS (Tern #23726, read 28 K2). `lost_min` also holds the gaps of a
    # device on its charger, so the reason named a device that added nothing to the fraction it explains. An
    # audit from before `worn_by_cause` has only the causes of all gaps.
    worst, dev = max(measured_worn.items(), key=lambda kv: kv[1]["worn_lost_min"])
    causes = dev.get("worn_by_cause") or dev["by_cause"]
    return _verdict.make(
        gate=GATE,
        status="FAIL",
        population=pop,
        criterion=CRITERION,
        result=result,
        contributions=block,
        evidence=evidence,
        reason=f"{frac:.1%} of the worn span unrecorded (bar {THRESHOLD:.1%}); worst {worst}: "
        f"{dev['worn_lost_min']} min, top cause {next(iter(causes), 'none')}",
        tool=TOOL,
        commit=commit,
    )


#: Excluded devices that are NOT inputs of the fraction. An optional device nobody wore and a device
#: witnessed as not worn lost no worn minute; the other exclusions are a loss nobody could measure.
NOT_AN_INPUT = "no-primary-file"


def loss_terms(devs: dict, worn_span: float, excluded_reasons: dict) -> list:
    """What each device, and each cause on it, adds to `worn_but_not_recorded_fraction`, for `contributions`.

    Each delta is that cause's worn minutes over the NIGHT's worn span, so the deltas sum to the fraction.
    A device that lost nothing is one input of 0. An expected device that left no file, could not be read, or
    has no worn evidence or worn span is one input of UNKNOWN size with that reason (§∅). An audit older than
    `worn_by_cause` gives one term per device."""
    terms: list[tuple[str, float | None, str | None]] = []
    for name, dev in devs.items():
        why = excluded_reasons.get(name)
        if why is not None:
            if why != NOT_AN_INPUT and dev.get("worn_evidence") is not False:
                terms.append((name, None, why))
            continue
        causes = dev.get("worn_by_cause")
        if causes:
            terms += [(f"{name} · {c}", m / worn_span, None) for c, m in causes.items()]
        else:
            terms.append((name, dev["worn_lost_min"] / worn_span, None))
    return terms


def write_night(
    night_dir: str,
    devices: list[dict],
    *,
    commit: str | None = None,
    journal=read_journal,
    clock_events=read_clock_events,
    job_spans=read_job_spans,
    journal_shape_of=read_journal_shape,
    probe_armed=read_probe_armed,
) -> dict:
    """Audit + verdict beside the summary; returns the verdict. Never raises past a crash → UNKNOWN."""
    import json

    try:
        audit = audit_night(
            night_dir,
            devices,
            journal=journal,
            clock_events=clock_events,
            job_spans=job_spans,
            journal_shape_of=journal_shape_of,
            probe_armed=probe_armed,
        )
        tmp = os.path.join(night_dir, AUDIT_NAME + ".tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(audit, fh, indent=1)
        os.replace(tmp, os.path.join(night_dir, AUDIT_NAME))
        obj = night_verdict(audit, night_dir=night_dir, commit=commit)
    except Exception as exc:  # noqa: BLE001 — a crash is not a verdict
        obj = _verdict.unknown(
            gate=GATE, criterion=CRITERION, evidence=[TOOL, os.path.join(night_dir, AUDIT_NAME)], tool=TOOL, exc=exc
        )
    vpath = os.path.join(night_dir, VERDICT_NAME)
    # BEFORE the replace, and never fatal: an unrecordable withdrawal must not stop the night getting
    # its correct verdict. A first verdict withdraws nothing and returns None.
    #
    # §∅ THE RETURN VALUE IS THE ONLY REPORT OF A FAILED WITHDRAWAL. `verdict.withdraw` is append-only
    # and never fatal, so it reports an unwritable record as `recorded: False` with `record_error` in
    # the entry it returns, and that entry is the only place the failure appears. This call discarded
    # it until 2026-11-08, so a superseded LOSS verdict whose withdrawal record never reached disk left
    # no trace anywhere. A log line is not the remedy here: this module holds no logger, and `qc_child`
    # runs it in a SPAWNED child whose logger has no handler, so a warning would reach nobody. The
    # published verdict carries the entry instead, exactly as `solid_night` does one layer up.
    withdrawn = _verdict.withdraw(vpath, os.path.join(night_dir, WITHDRAWN_NAME), obj, reason=REAUDITED)
    if withdrawn is not None:
        if obj.get("result") is not None:
            obj["result"]["withdrew"] = withdrawn
        elif withdrawn.get("recorded") is False:
            # A crash verdict carries `result: null`, and inventing a result to hold this entry would
            # publish a measurement nobody made (§∅). So the failure joins the one free-text field such
            # a verdict already owns. `validate` demands `reason: null` on a PASS, and a PASS always
            # carries a result, so this branch never reaches one.
            obj["reason"] = (
                f"{obj['reason']}; the superseded verdict's withdrawal record did not reach disk: {withdrawn['record_error']}"
            )
    try:
        _verdict.write(vpath, obj)
    except (OSError, ValueError) as pub_exc:
        # 🔴 A FAILED PUBLISH MUST NOT LEAVE THE SUPERSEDED CLAIM READING AS CURRENT (§∅). The
        # withdrawal above already recorded the prior verdict as replaced, so a file that survives a
        # failed write states a claim this night has retracted — and `stitch_31d._verdict_status`
        # reads exactly this file. This branch was `pass` until 2026-11-07, so the stale claim stayed
        # and nothing anywhere said the publish had failed. The object still reaches the caller.
        #
        # TAKING IT OFF DISK IS NOT A WEAKER LOG LINE. `sealbox` and `nightqc.write_verdicts` both
        # log this same failure and this module cannot: it holds no logger, and `qc_child` runs it in
        # a SPAWNED child whose logger has no handler, so a warning here would reach nobody. Absence
        # is a state every reader already answers — `qc_child.compose_due` composes nothing over an
        # absent verdict, and `solid_night.code_moved` reads it as "no verdict yet" — so the next
        # poll re-judges the night, and it converges rather than carrying a retracted claim.
        try:
            os.remove(vpath)
        except OSError as rm_exc:
            # 🔴 BOTH HALVES FAILED, SO THE RETURN VALUE IS THE ONLY REPORT (§∅). Row
            # `2026-11-08-a-double-fault-unpublish-leaves-the-old-verdict-on-disk-unreported`. The arm
            # above argues that absence converges, and it does — but only when the claim comes OFF the
            # disk. When the remove fails too, the superseded verdict stands on disk reading as
            # current, `stitch_31d._verdict_status` reads it, and the object this function hands back
            # described a publish that never happened. `qc_child` and a disk reader then disagree with
            # nothing to tell them apart.
            #
            # `FileNotFoundError` reaches here as well, and it is the honest opposite: a FIRST verdict
            # published nothing, so no retracted claim sits there. The branch states which case it saw
            # through the two error texts rather than guessing from the exception class, because an
            # unwritable folder and an absent file both arrive as `OSError`.
            #
            # A log line is not the remedy, for the reason the arm above gives: this module holds no
            # logger and `qc_child` runs it in a SPAWNED child whose logger has no handler. So the
            # report rides the object, exactly as the withdrawal entry does.
            stale = {
                "published": False,
                "file": VERDICT_NAME,
                "write_error": f"{type(pub_exc).__name__}: {pub_exc}",
                "remove_error": f"{type(rm_exc).__name__}: {rm_exc}",
            }
            if obj.get("result") is not None:
                obj["result"]["unpublished"] = stale
            else:
                # A crash verdict carries `result: null`, and a result invented to hold this entry
                # would publish a measurement nobody made (§∅). So it joins the one free-text field
                # such a verdict owns, as the withdrawal entry does on the same shape.
                obj["reason"] = (
                    f"{obj['reason']}; this verdict did not reach {VERDICT_NAME} and the superseded"
                    f" claim there stayed on disk: {stale['write_error']}; {stale['remove_error']}"
                )
    return obj


SAMPLE_NIGHT = "2026-01-01"  # the folder name IS the night, and the night reaches the audit record
SAMPLE_BASE = "Polar_H10_SAMPLE_20260101220000"  # the 14-digit stamp is the declared start (§🔒.4)
SAMPLE_DEVICE = {"name": "Polar H10 SAMPLE", "model": "H10"}
SAMPLE_ROWS = 600  # 1 Hz, so the worn span is exactly 10 minutes and its denominator is not a rounding
SAMPLE_HOLE = (200, 320)  # half-open, strictly inside the span: exactly the 2.0 min the verdict names
SAMPLE_PLANTED_S = 199  # the drop line lands on the last RECORDED second before the hole opens
SAMPLE_PLANTED_CAUSE = "daemon:not-worn drop"
SAMPLE_HR_BPM = 62  # one HR row is what makes the span WORN; the value itself decides nothing


def contributions_sample() -> dict:
    """The object the adoption gate reads for this verdict's `contributions` block: a PLANTED audit of two
    worn devices, judged by the real `night_verdict`. `sample_object` holds one device and one cause, and a
    figure with one input carries no block."""

    def dev(lost: float, causes: dict) -> dict:
        return {
            "file": SAMPLE_BASE,
            "fragments": 1,
            "lost_min": lost,
            "by_cause": causes,
            "worn_evidence": True,
            "worn_lost_min": lost,
            "worn_by_cause": causes,
            "worn_span_min": 400.0,
        }

    audit = {"devices": {"Ring": dev(0.0, {}), "Strap": dev(12.0, {"link:disconnected": 9.0, "unattributed": 3.0})}}
    return night_verdict(audit, night_dir=SAMPLE_NIGHT)


def sample_night(night: str) -> tuple[list[dict], dict]:
    """Lay out a synthetic TORN H10 night in `night`; return its device list and its READERS.

    SPLIT OUT OF `sample_object` SO A TEST CAN MEASURE THE FIXTURE — the same move `solid_night.sample_night`
    made, and for the same reason: twenty-seven mutations of this layout survived the mutation gate while
    `sample_object` was the only way in. The verdict publishes the hole's LENGTH (2.0 min of a 10.0 min
    worn span, in two fragments) and nothing else about the layout, so these are the properties it cannot
    hold, and `test_the_SAMPLE_FIXTURE_carries_the_properties_the_verdict_cannot_hold` holds them:
      · the start comes from the 14-digit stamp in `SAMPLE_BASE`, never from a second literal here, so
        the fixture cannot disagree with itself (Clock Contract §4, anchor rule 2);
      · `SAMPLE_ROWS` rows at exactly 1 Hz, both ends ON the nominal, so the span is a length;
      · ONE hole, `SAMPLE_HOLE`, half-open and strictly inside the span — so the night has exactly two
        recorded fragments and the tear is a tear, not an end-of-file;
      · the drop line at `SAMPLE_PLANTED_S`, the last recorded second BEFORE the hole opens, so the cause
        is attributed to the gap it precedes rather than read from inside one;
      · and the two READERS travel with the night rather than being wired at the call site, because the
        shape reader returning `None` is a claim about the sample — a synthetic night HAS no journal, so
        `None` is the honest value and the deterministic one. Wired at the call site, `lambda: 0` and a
        dropped keyword both survived: this box answers `journalctl -u tepna-capture` with nothing, so
        falling through to the real reader read the same as refusing to look (§∅)."""
    t0 = _dt.datetime.strptime(SAMPLE_BASE.rsplit("_", 1)[1], "%Y%m%d%H%M%S")
    with open(os.path.join(night, f"{SAMPLE_BASE}_ECG.txt"), "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;x\n")
        for i in range(SAMPLE_ROWS):
            if SAMPLE_HOLE[0] <= i < SAMPLE_HOLE[1]:
                continue  # a 2-minute hole
            fh.write((t0 + _dt.timedelta(seconds=i)).isoformat(timespec="milliseconds") + ";1\n")
    with open(os.path.join(night, f"{SAMPLE_BASE}_HR.txt"), "w", encoding="utf-8") as fh:
        fh.write("Phone timestamp;HR [bpm]\n" + (t0.isoformat(timespec="milliseconds") + f";{SAMPLE_HR_BPM}\n"))
    planted = [(t0 + _dt.timedelta(seconds=SAMPLE_PLANTED_S), SAMPLE_PLANTED_CAUSE)]
    return [dict(SAMPLE_DEVICE)], {
        "journal": lambda name, since, until: planted,
        # Reading this box's journald for a corpus-free sample would make the adoption gate's object
        # depend on the machine that emitted it.
        "journal_shape_of": lambda since, until: None,
    }


def sample_object() -> dict:
    """Corpus-free emission for the adoption gate: a synthetic night with one torn stream and a planted
    journal, scored by the real `night_verdict`."""
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        night = os.path.join(d, SAMPLE_NIGHT)
        os.makedirs(night)
        devices, readers = sample_night(night)
        return write_night(night, devices, commit=None, **readers)
