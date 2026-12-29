# tepna-capture — writers.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Vendor-layout file writers. This is the SUITE-CRITICAL layer: it makes the box emit byte-shapes
# the existing Tepna parsers/adapters already read, so NOTHING downstream changes (no new parser
# branch). It also owns the Clock Contract obligations and the device-id filename convention.
#
# Clock Contract (CLAUDE.md §🔒) as honored here:
#   - "Phone timestamp" is written as ZONE-FREE LOCAL-CIVIL ISO  (e.g. 2026-06-25T21:53:00.123).
#     -> parser branch 3 -> Date.UTC(components) -> floating wall-clock tMs. NEVER raw epoch as the
#     primary stamp (drags in viewer-tz ambiguity); NEVER fabricate a stamp for a dropped packet.
#   - The Polar "sensor timestamp [ns]" (ns since 2000-01-01) is carried as a SECONDARY column only.
#   - A gap in capture is a GAP in the file (we simply stop writing rows), never invented "now()" rows.
#
# WHICH COLUMN IS A SAMPLE CLOCK (measured 2026-07-18, 2.4 M rows of real corpus):
#   - "sensor timestamp [ns]" / "timestamp [ms]" = the DEVICE clock. This is the sample clock; anything
#     computing rates, diffs, bins or merges must use it.
#     ⚠️ The "ZERO backward steps" this note originally claimed held only for the streams then measured.
#     A full Verity night (2026-07-19) put 678 backward steps in MAG's DEVICE column, to -112 ms —
#     because decode_frame back-timed off the NOMINAL rate while the die actually ran at 20.516 Hz, so
#     each frame over-reached into its predecessor. Fixed at the source (polar_pmd derives the step from
#     consecutive last_ns; PMD-DECODE-SCALE-AND-RATE-2026-07-19-BRIEF). The column is monotonic again,
#     with ONE residual class that is not ours to fix: an out-of-order BLE notification whose own last_ns
#     regressed, which we report faithfully rather than synthesise. Files written BEFORE that fix still
#     carry the old skew — check, don't assume.
#   - "Phone timestamp" = the host ARRIVAL stamp. It steps BACKWARDS at ~0.5-0.8 % of rows on the
#     back-timed continuous streams (ECG/PPG/ACC/GYRO/MAG), always at an exact frame boundary — median
#     ~1.8 samples, worst 42. Cause: decode_frame back-times each frame from ITS OWN notification
#     arrival (`arrival - back/fs`), and BLE arrival jitters (bursty delivery) while the device clock
#     does not. This is inherent to arrival stamping — Polar Sensor Logger's own column behaves the
#     same way — and it is deliberately NOT smoothed: filtering it would fabricate precision the
#     arrival stamp does not have and destroy the only record of real link timing.
#   - PPI/HR are per-beat EVENTS and are NOT back-timed (back=0), so their Phone column IS monotonic.
#     PulseDex reads that column and uses a one-way two-pointer matcher, so it depends on this.
#   Invariants pinned by tests/test_polar_pmd.py (frame-seam group). Impact audit: no Dex currently
#   mis-computes from the seam — the only phone-column consumer on a back-timed stream is ECGDex's
#   parseDeviceACC, whose worst 175 ms slip never crosses its 30 s epoch boundary.

from __future__ import annotations
import atexit as _atexit, calendar as _calendar, collections as _collections, itertools as _itertools, errno as _errno, logging, os, queue as _queue, re as _re, threading as _threading, datetime as _dt, time as _time
from typing import Any, Iterable, TextIO, cast

# The annotation values a device INSERTS into a stream live with the device, not here — the merge
# rule takes them as a parameter so it never carries a marker literal. `oxyii` imports nothing local,
# so this is not a cycle.
import oxyii as _oxyii
import torn_tail

# The headband's motion layout and its field count live with the decoder, not here. The header columns
# below are BUILT from `MOTION_LABELS`, so a column name and a decoded field cannot drift apart — the
# failure a parity test would only report after the fact. `muse_athena` is PURE and imports nothing
# local, so this is not a cycle either.
import muse_athena as _muse

# The writers use big OS buffers for throughput (StreamWriter 1 MB, Spo2CsvWriter 64 KB) and would
# otherwise only hit disk on close(). Overnight that means a hard kill or power loss loses the entire
# unflushed tail (up to a full buffer — minutes of ECG, or ~an hour of the slow 1/s SpO2 stream). So
# every writer force-flushes on a wall-clock cadence: flush() moves Python's buffer to the OS page
# cache (survives a process crash) and fsync() forces the OS cache to the physical medium (survives a
# power loss). At this cadence at most FLUSH_INTERVAL_S of the tail is ever at risk. `_time.monotonic()`
# drives the cadence — it's internal timing, not a written stamp, so the Clock Contract doesn't apply.
FLUSH_INTERVAL_S = 5.0

# ── THE LIVE RULE IS `stuck` — ONE number, cited by both sides ────────────────────────────────
# A run-length rule at a LOW threshold is not viable and was measured not to be: legitimate 8-bit
# pleth plateaus routinely reach 5-9 samples (7.3 % of non-sentinel runs are >= 5; p99 = 14,
# p99.9 = 31, p99.99 = 48), so any threshold small enough to catch the worst-severity band (10-40)
# also flags real signal. The live writer therefore emits only the rule that a plateau cannot reach:
# a constant run of >= T_STUCK samples, four times the plateau p99.99.
#
# The two rules that need the WHOLE night — `clip` (the ring's 199-clip is not an encoding extreme,
# so "at the range extreme" is only knowable once the night's range is) and `collapse` (a running
# median over ~600 samples, O(window) per sample on the BLE notification path) — are deliberately
# NOT here. They belong to the end-of-night back-check, which has the whole recording and no P0
# exposure. Adding them live would risk dropped notifications to better describe the stream.
#
# This constant is the single source; it ALSO travels in each sidecar's comment line, so a consumer
# reads the threshold that actually produced those rows rather than whatever the default has moved
# to since. If a JS side ever recomputes these spans, that constant must be asserted equal to this
# one by a gate that has been shown to RED on a mismatch.
T_STUCK = 200

# Which streams get a sidecar, and at what threshold. A stream absent from this map gets none — but
# note ACC is PRESENT: it is not excluded by name, it is CLASSIFIED (below), so a firmware change
# that stops it being a zero-order hold starts producing rows without anyone editing this list.
# THE H10's ECG NEEDS ITS OWN MINIMUM, AND IT IS DERIVED FROM THE STREAM'S OWN DISTRIBUTION.
#
# §∅ requires the run-length detector on every device, keyed on RUN LENGTH against the stream's own
# distribution and never on a value — an ECG in µV crosses zero on every beat, so a `!= 0` rule is
# exactly inverted here. Until this key existed the H10 ECG had no run sidecar at all, so its validity
# band could only ever read UNKNOWN.
#
# MEASURED over the whole H10 ECG corpus on vigil, 2026-09-24: **304 files, 196,172,536 samples**. Run
# lengths of identical consecutive µV, split by whether the held value is near baseline or at high
# amplitude (the file's own rail is ±19,165 µV; its modal value is 18 µV):
#
#   run length   runs        held at |µV| >= 10000
#   05-09        226,661     455        (0.2 %)
#   10-19          4,207     357        (8.5 %)
#   20-29            172     167       (97.1 %)
#   30-49            155     155      (100.0 %)
#   50+              312     312      (100.0 %)
#
# Two populations, and they separate at 20-30: below it a run is the ordinary quantization of a real
# ECG near baseline; at 30 and above the corpus contains NO near-baseline run at all. 30 is therefore
# the smallest threshold whose natural population is EMPTY over 196 M samples — zero false positives
# measured, not argued — and it catches 467 runs. 20 would catch 639 and admit 5 near-baseline runs;
# `T_STUCK` (200) would catch only 101 and miss 366 of the 467, which is why ECG does not simply reuse it.
#
# THE FALSE NEGATIVE, stated because a new gate owes it: a constant episode SHORTER than 30 samples
# (231 ms at 130 Hz) is not reported. And every run this rule catches today sits at |µV| >= 10000, i.e.
# the amplifier at or near its rail — in-band constant blanking has NEVER occurred on this stream at any
# length >= 30 in this corpus. So on the H10 this is a saturation/lead-off detector in practice, and it
# stands as the tripwire that reds the day in-band blanking first appears, which is what §∅ asks for.
ECG_RUN_MIN = 30

RUN_MIN_BY_STREAM = {
    "ppg1": T_STUCK,  # O2Ring, single reflectance column
    "ppg": T_STUCK,  # Verity 3-LED (same writer, 3-column branch)
    "ppg2w": T_STUCK,  # O2Ring raw dual-wavelength (cmd 0x05)
    "acc": T_STUCK,  # Polar ACC
    "accraw": T_STUCK,  # O2Ring ACC — a zero-order hold; the classifier catches it
    "ecg": ECG_RUN_MIN,  # Polar H10 — derived above; NOT T_STUCK, and the table says why
    # THE RING'S LOSSLESS PLETH (cmd 0x03). It had no key here at all, so `_runs` was None for
    # the stream and nothing watched its waveform for a held run — the one optical stream of the
    # fleet with no validity companion (§∅). `T_STUCK` like every other optical column.
    "pletha": T_STUCK,
}

# ── THE COUNTER-GAP RULE — a second rule in the same RUNS file shape ────────────────────────────────
# A raw-frame stream has no decoded sample for the `stuck` rule to read. Its absence is visible in the
# device's own packet counter instead: a step that is not +1 is a gap, and the count of frames the step
# skipped is the size of the gap. The rule keys on the counter alone, never on a value (§∅). It writes
# through `_RunSidecar`, so the corpus keeps ONE span-file shape with the rule named in its own column.
COUNTER_GAP_RULE = "counter-gap"
COUNTER_REPEAT_RULE = "counter-repeat"  # the same counter twice: a repeat, never "255 frames lost"
COUNTER_MOD = 256  # the Muse Athena packet counter is one byte (MUSE-ATHENA-PROTOCOL brief §2.1)
COUNTER_GAP_STREAMS = ("muse", "musemotion")
# WHICH COUNTER each stream steps on. The raw-frame stream steps on the packet counter; the decoded
# motion stream steps on the per-tag RECORD INDEX, which is a different counter of the same modulus
# (brief §2.3). The basis is written into the sidecar's own header line, so a reader never has to
# guess which counter a gap row counted — and `basis=packet-counter` over record indices would be a
# false label on a true measurement.
COUNTER_GAP_BASIS = {"muse": "packet-counter", "musemotion": "record-index"}

# ── THE CLOCK-GAP RULE — absence on a stamped ~1 Hz stream, in the same RUNS file shape ─────────────
# The ring's SpO2 CSV carries one stamped row per valid reading at about 1 Hz. No column on it can
# carry a run rule: SpO2 is an integer percent that a healthy sleeper HOLDS for minutes, so the `stuck`
# rule would read physiology as absence here — the error §∅ names on ACC, inverted the same way.
#
# MEASURED on vigil 2026-12-02 over all 68 night folders that hold a ring SpO2 file: 63 files,
# 1,514,501 rows, 74,568 constant runs. 611 runs reach T_STUCK (0.819 % of runs), and every one of
# them holds a value in 93-98 — 96 ×462, 95 ×75, 97 ×65, 98 ×7, 93 ×1, 94 ×1. Two end at end of file.
# Run length reads p50 10, p90 41, p99 178, p99.9 569, max 2384 rows, so no cut separates a held link
# from a steady sleeper. T_STUCK on this column publishes 611 spans of ordinary nocturnal SpO2.
#
# WHAT THIS STREAM DROPS IS A ROW. The same census read 0 blank `Oxygen Level` cells in 1,514,501
# rows, so the writer's absent-value path never fired: the ring sends nothing rather than an
# out-of-range value, and its absence is a stamp that never arrived.
#
# THE MINIMUM IS 3 s BECAUSE THE JITTER BAND ENDS AT 2 s. Stamp steps over the census: 0 s ×29,241
# (1.93 %), 1 s ×1,453,659 (95.99 %), 2 s ×31,303 (2.07 %), 3 s ×133, 4 s ×26, 5 s ×17, largest 500 s,
# 0 backward. The 0 s and 2 s counts nearly cancel, so they are the poll jitter of a 1 Hz loop rather
# than absence, and a 2 s minimum would publish 31,538 jitter rows per 68 nights. At 3 s the rule
# publishes 235 spans carrying 2,816 absent rows, of which 45 spans reach 10 s and one reaches 500 s.
CLOCK_GAP_RULE = "clock-gap"
CLOCK_GAP_MIN_S = 3

# ── BRACKETING — the sidecar EMITS THE MEASUREMENT and names nothing (owner ruling D5, 2026-09-19) ────
# What shipped for one afternoon (#2675) named two kinds from the morning's finger-off capture: `absence`
# (value 100 ⇒ no finger) and `in-wear-rail` (0 / 199). The evening's pre-registered capture on a WORN
# finger falsified both in one consistent way: worn + disturbed AC signal (occlusion, strong light,
# handling) ⇒ flat 100 for up to 672 samples, and 0 / 199 never held as a steady rail under any stimulus —
# they arrive TOGETHER as short full-scale excursions in the same episodes. Off-finger ⇒ 100 was measured;
# 100 ⇒ off-finger was written; the counter-example (a 2,492-sample plateau at 100 while worn, ON3) sat in
# the same file the first was measured from. A converse error, in code.
#
# The corpus says how much the value can carry: of the 164 ring 100-runs ≥ T_STUCK over 55 census nights,
# 139 are resolved by FILE POSITION (80 end-of-file — the ≤ 120 s reconnect-to-off-finger tail; 29 whole
# files; 30 at file start), 22 are one-sided (ambiguous), and 3 are bracketed by pulsatile signal on both
# sides — demonstrably worn. The value 100 is necessary and nowhere near sufficient; position and
# neighbourhood are the discriminator, and those are exactly what a row did not record.
#
# So the row now states WHAT WAS OBSERVED around the span and asserts nothing about what it means:
#
#     bracket = <before>/<after>     each one of   varied · flat · unavailable
#
#   varied       the window held >= BRACKET_VARIED_MIN distinct values (a pulsatile or otherwise live signal)
#   flat         the window was examined and held fewer — quiet, not necessarily the same value as the span
#   unavailable  there was no complete window to examine: the span began within BRACKET_WINDOW samples of
#                the stream start, or the stream closed before BRACKET_WINDOW samples followed it
#
# ⚠️ `unavailable` and `flat` are DIFFERENT VALUES ON PURPOSE. Live, the after-side is only known once it
# arrives, so a span closed by the recording ending has no after-side — that is "not examined", and it
# must never share a value with "examined and quiet" (§∅ at the class level). A row is therefore held
# until its after-window has arrived, and flushed with after=unavailable at close().
#
# The window is sized from the beat interval, not a round number: 375 samples = 3 s at the ring's 125 Hz,
# which holds >= 2 beats at any resting rate >= 40 bpm — the same window the 2026-09-19 bracketing pass
# used to split the 164. The threshold of 20 distinct values is what a worn pleth exceeds in every 3 s
# window of that pass and a flat-100 tail never does; both are stated on the rule line so a reader can
# reproduce the class from the samples.
#
# Naming is the CONSUMER's, and it has more to work with than the old kind gave it: the value, the
# length, the bracketing class, and the file boundaries it can already see. A producer that never
# asserts absence cannot assert it wrongly.
BRACKET_WINDOW = 375
BRACKET_VARIED_MIN = 20
BRACKET_UNAVAILABLE = "unavailable"


def bracket_side(window, *, full: int = BRACKET_WINDOW, varied_min: int = BRACKET_VARIED_MIN) -> str:
    """Classify ONE side of a span from the samples beside it. Pure.

    Fewer than `full` samples ⇒ `unavailable` — the window was not there to examine, which is a
    different fact from a quiet one. Otherwise `varied` when the window holds >= `varied_min` distinct
    values, else `flat`."""
    if window is None or len(window) < full:
        return BRACKET_UNAVAILABLE
    return "varied" if len(set(window)) >= varied_min else "flat"


# ── THE DEVICE'S OWN WORD — the SECOND witness on every ppg1 row (owner: "fix it", 2026-09-19) ─────────
# The O2Ring declares contact OUT-OF-BAND, every second, in the 1 Hz vitals frame (cmd 0x04, RtParam
# byte 5 `sensorState`: 0 lead-off · 1 normal · 2 probe unplugged · 3 sensor fault — the enum fixed
# 2026-09-06). `oxyii.parse_live` carries it as `contact`, `OxyFrameLogWriter` persists it in
# `_OXYFRAME.txt`, and the daemon's not-worn verdict IS that byte. What never saw it was this sidecar.
#
# MEASURED against the only labelled data there is (the 2026-09-19 captures, host-time join, ±2 s):
#     morning, settled off-finger (5 stretches, 423 frames):  contact 0 × 423 · 1 × 0
#     morning, worn ON segments (1,143 frames):               contact 1 × 1,123 · 0 × 20 — and those 20 s ARE the
#                                                             2,492-sample plateau at 100 (ON3): the device called it
#     removal transition (34 frames):                         0 × 29 · 1 × 5 — a ~5 s device-side debounce
#     evening, worn under occlusion / handling / shake:       contact 1 on every frame (it WAS worn)
#     evening, worn under a flashlight:                       0 on 8 frames, exactly where the 672-sample flat-100 sits
#     `run_status` (byte 4): 1/2/3 mixed on BOTH sides — does NOT discriminate. `alarm_raw & 3`: 0 everywhere.
#     corpus, the 25 ambiguous 100-runs ≥ T_STUCK: the device calls 16 lead-off, 9 worn (all ≤ 419 samples).
# So the device says "no valid contact" for the flat-100 episodes in BOTH captures — true absence and an
# optically blinded worn finger alike — and does NOT tell those apart. Nothing does; for a consumer both
# are "no measurement". That is exactly why the byte is safe to carry: it declares what it can support.
#
# The row therefore carries TWO witnesses, side by side, never one silently standing in for the other:
#   bracket   what this writer observed in the waveform beside the span
#   contact   what the device declared in the frames overlapping the span — the MAJORITY value of the
#             frames whose host stamp falls in [span start − 2 s, span end + 2 s], carried VERBATIM
#             (0 · 1 · 2 · 3; a 2 or a 3 is the device's value, not collapsed to worn/not-worn), or
#             `none` when NO frame overlapped — a distinct value from 0, because "no frame was there"
#             and "the device said lead-off" are different facts (§∅ at the class level, again).
# The join is by HOST time: the 0x04 frames and the 0x03 waveform are different packets on one session
# clock, both stamped at arrival; ±2 s brackets the frame cadence and its jitter. Sample-level
# correspondence is not assumed. Both the tolerance and the rule ride the comment line.
#
# Only the ring has such a byte. For the Verity (`ppg`) and the Polar/ring ACC streams the ledger is
# absent by construction and every row reads `contact=none`; bracketing is their only witness, and the
# comment line says `contact_source=none` so a reader is not left to infer it.
CONTACT_TOL_S = 2.0
CONTACT_NONE = "none"


class ContactLedger:
    """The device's per-frame contact declarations, kept long enough for a sidecar row to be joined to
    them by host time. Fed by whoever writes the frame (`(when, contact)`), read by `_RunSidecar` when
    it writes a row. Bounded: a row is written within seconds of its span ending (its after-window),
    so an hour of 1 Hz frames is ample. Pure data; no interpretation."""

    def __init__(self, maxlen: int = 3600):
        self._q: _collections.deque = _collections.deque(maxlen=maxlen)

    def note(self, when: _dt.datetime, contact) -> None:
        if contact is None:
            return  # a frame that carried no byte declares nothing
        self._q.append((when, int(contact)))

    def majority(self, start: _dt.datetime, end: _dt.datetime, tol_s: float = CONTACT_TOL_S) -> str:
        """The majority contact value among frames stamped in [start − tol, end + tol], as a string
        token; `none` when no frame overlapped. Ties break toward the SMALLER value (0 before 1) so a
        tie between lead-off and normal is reported as lead-off — the conservative reading for a
        consumer deciding whether a measurement exists."""
        a = start - _dt.timedelta(seconds=tol_s)
        b = end + _dt.timedelta(seconds=tol_s)
        c: dict[int, int] = {}
        for when, v in self._q:
            if a <= when <= b:
                c[v] = c.get(v, 0) + 1
        if not c:
            return CONTACT_NONE
        best = max(c.values())
        return str(min(v for v, n in c.items() if n == best))


# ── ZERO-ORDER-HOLD DETECTION — computed, never a name-based exclusion ────────────────────────
# The O2Ring's ACC is sampled at 1.5625 Hz and written at 10 Hz, so ~99.8 % of its runs are length
# 6 or 7 and a constant-run rule would flag the entire stream. The fix is NOT to exclude "acc" by
# name: a name list is a claim about today's devices that keeps reading as correct after a firmware
# change, and it would equally miss a NEW held stream nobody thought to list. Instead the shape is
# measured — a run-length distribution that is a near-delta on two ADJACENT lengths is a hold, and
# such a stream is marked once and its run rows suppressed.
#
# The verdict is taken over a warm-up window because rows already written cannot be unwritten; the
# window's rows are buffered until it closes. The distribution over the WHOLE stream is kept too, so
# a stream whose character changes after the verdict is reported as a disagreement rather than
# silently carrying a stale class.
# The device injects isolated ANNOTATION samples mid-span; a span split by one must be merged before
# it is measured. 8 is the bound, against a measured maximum interruption of 6 samples.
#
# ⚠️ THE MERGE IS ANNOTATION-KEYED, NOT VALUE-AGNOSTIC, AND THAT IS DELIBERATE. An earlier draft
# merged across a short run of ANY value on the argument that a value-keyed rule rots when the vendor
# changes its marker. It was overruled on the semantics, correctly: the sidecar's claim is "NOT
# MEASURED", and a real sample of value 1 or 2 inside a zero run WAS measured — merging over it
# fabricates absence, which is the mirror image of the fabricated zero this whole file exists to
# record. The rule must be conservative about what it asserts. Measured cost of the difference on one
# file: any-value 166 spans / 5,968 samples vs annotation-only 170 / 5,650 — 2.4 %, and opposite in
# sign on flagged samples, so the loose rule is not even uniformly more sensitive.
#
# Portability is kept WITHOUT a literal in the merge: the annotation set is a per-stream PARAMETER,
# so a device that changes its marker changes one declared constant and not the rule. It must also
# match the back-check exactly — a writer that merges MORE than the back-check makes the back-check
# report spans the sidecar lacks, which reads as "sidecar incomplete" rather than as a rule mismatch.
_ANNOTATION_GAP_MAX = 8

ANNOTATIONS_BY_STREAM = {
    "ppg1": frozenset({_oxyii.PPG_BEAT_MARKER}),  # the ring inserts one row per detected beat
    "ppg2w": frozenset({_oxyii.PPG_BEAT_MARKER}),
    "accraw": frozenset(),  # no annotation is inserted into the ring's ACC
    "ppg": frozenset(),  # Verity: no inserted rows
    "acc": frozenset(),  # Polar: none
    "ecg": frozenset(),  # Polar H10: no inserted rows either
}

HELD_WARMUP_RUNS = 64  # runs per WINDOW: the class is decided per window at this grain (below)
# ── THE CLASS IS PER WINDOW, NOT PER NIGHT (residue 2026-09-06-warmup-verdict-goes-stale, 2026-09-22) ──
# It used to be decided ONCE per channel over the first HELD_WARMUP_RUNS runs and never revisited, so a
# channel that changed character mid-night kept its opening verdict: a hold that later varied stayed
# `held` with its sub-T_STUCK rows suppressed to the end of the recording. Now every HELD_WARMUP_RUNS
# runs close a WINDOW; the same rule (HELD_MIN_RUN + HELD_TOP2_SHARE over that window's run-length
# histogram) decides THAT window's class; the window's own buffered rows are released (variable) or
# dropped (held) by that verdict, so a row is judged by the class of the window its run closed in —
# never by the night's. A `# stream=… channel=… class=… window=N at=<host stamp>` line is written at
# the first decision and at every TRANSITION (a window whose class differs from the one before it),
# so the sidecar carries the transition list with its instants; the whole-night `# final` line stays
# for the back-check. A trailing window with fewer than HELD_WARMUP_RUNS runs keeps the class in
# force (too little evidence to re-decide, said so on the final line as `partial=1`); a channel that
# never completes one window is `undecided` and its rows are released, as before. Runs >= T_STUCK are
# written unconditionally in every window, as before. Pre-stated 2026-09-22 before the corpus was
# measured for transitions.
#
# MEASURED 2026-09-22, after stating the above: on the one TRUE hold in the corpus (the ring's ACC, 15
# smoketest nights, 45 channels) a bare per-window re-decision FLAPS — 32–132 transitions per channel
# per night over ~500 windows, because a real hold's top-2 share jitters around HELD_TOP2_SHARE at the
# 64-run grain (0.891/0.906 whole-night; a single window dips below 0.85 often). Every `variable`
# window then RELEASES the 6/7 cadence as spans — the over-reporting the class exists to prevent — and
# writes a transition line per flip. On the 309 optical channels (ppg1 · ppg2w · ppg, 155 files) the
# rule found 0 transitions and 0 holds. So a transition needs HYSTERESIS: a new class takes force only
# after HELD_CONFIRM_WINDOWS consecutive windows agree on it; windows inside a shorter streak are judged
# by the class in force. The lag for a genuine change is HELD_CONFIRM_WINDOWS windows. The value is set
# from the measurement below the constant, never from the plant.
# A HOLD REPEATS VALUES, so its runs are LONG. Both constants below exist because the share test
# alone is INVERTED: it measures run-length CONCENTRATION, and a stream where no sample ever repeats
# has every run of length 1 — perfectly concentrated, share 1.000. Measured on the 2026-09-15 night,
# that scored the Verity PPG (mean_run 1.00) `held` and the O2Ring accraw (mean_run 7.03, which the
# design brief says "repeats each sample 6-7x BY DESIGN") `variable`. Exactly backwards.
# THE TWO HYSTERESIS CONSTANTS, SET FROM THE MEASUREMENT (2026-09-22, the ring's ACC — the one true hold —
# over 15 smoketest nights, 45 channels, 64-run windows): the per-window top-2 share on a real hold runs
# median 0.938, p5 0.859, p1 0.828, MINIMUM 0.797 — so 5 % of windows sit under the 0.85 entry threshold
# and a bare re-decision flapped 32–164 times per channel per night. Sweep (transitions per channel):
#   exit 0.85 · confirm 1 → mean 81.8, max 164      exit 0.80 · confirm 2 → mean 0.67, max 6
#   exit 0.75 · confirm 1 → mean 0.44, max 4        exit 0.75 · confirm 2 → 0 on all 45
#   exit 0.70 · confirm 1 → mean 0.04, max 2        exit 0.70 · confirm 2 → 0 on all 45
#   exit 0.65 · confirm 1 → 0 on all 45
# 0.70 is set from the measured FLOOR of a real hold's per-window share (0.797) with a 0.10 margin;
# confirm 2 costs one extra window of lag (≈ 128 runs ≈ 80 s on the ACC cadence) on a genuine change.
# ⚠️ The sweep above is what the band was CHECKED AGAINST, not what validates it — a band fitted on the
# corpus it judges is the post-hoc shape one level down. The validation is the synthetic plants in
# tests/test_run_sidecar.py that the band was never fitted to: a hold with a real transition at a KNOWN
# instant (the transition lands at that instant + the confirm lag, never earlier), a pleth that dithers
# at the band's edge (share alternating just under and just over 0.85 — inside p1–p5 of the real hold —
# never flips), and a variable stream dithering just under entry that never enters. On the 309 optical
# channels (ppg1 · ppg2w · ppg, 155 files) the rule found 0 holds, so the exit band never engages there.
HELD_CONFIRM_WINDOWS = 2  # consecutive windows that must agree before the class in force changes
HELD_EXIT_SHARE = 0.70  # a HELD channel leaves the class only when a window's share falls below this
HELD_MIN_RUN = 2  # the dominant run length must be an actual REPETITION, never 1
# 0.95 rejected the one true hold in the corpus: accraw measured 0.891/0.891/0.906 — its 6,7 structure
# was found correctly and then failed the threshold by 0.044, because a real hold's ratio jitters.
# ⚠️ SET FROM POSITIVES ONLY. This corpus contains no true NEGATIVE with a dominant run length >= 2,
# so nothing bounds this from above; it is chosen to clear the measured hold with margin, and a
# counter-example should tighten it rather than be explained away.
HELD_TOP2_SHARE = 0.85  # share on two adjacent lengths that makes it a hold

_log = logging.getLogger("tepna-capture")


def _write_error_name(exc: BaseException) -> str:
    """The SYMBOLIC errno, because ENOSPC, EIO and EROFS want three different responses at 3am.

    Free some space · get the data off a dying drive · fix the mount. A failure count cannot tell
    them apart, and neither can `str(exc)` reliably across libc messages."""
    num = getattr(exc, "errno", None)
    if num is None:
        return type(exc).__name__  # ValueError: the handle was already closed
    return _errno.errorcode.get(num, f"errno {num}")


# ── THE OFF-LOOP FSYNC WORKER ────────────────────────────────────────────────────────────────
# ONE daemon thread for the whole process, serving every writer. Serial by design: the disk is one
# device, so N threads would not make N barriers faster — they would just make the queue invisible.
#
# The queue carries (dup'd fd, health) pairs, never rows. See `_FlushHealth.fsync` for why that is
# the whole safety argument rather than an implementation detail.
_FSYNC_Q: "_queue.Queue" = _queue.Queue()
_FSYNC_THREAD = None
_FSYNC_LOCK = _threading.Lock()


def _do_fsync(dup: int, health) -> None:
    """One barrier, on the worker. Owns `dup` and ALWAYS closes it — a leaked descriptor per flush
    would exhaust the daemon's fd budget over a night far faster than any capture bug.

    A barrier that raised did not run. It is counted as a failure and never as a completed barrier."""
    t0 = _time.monotonic()
    failure = None
    try:
        os.fsync(dup)
    except OSError as e:
        failure = e
    finally:
        try:
            os.close(dup)
        except OSError:
            pass  # already closed (a drain raced us): the barrier has its answer, nothing owed
        if failure is None:
            health.note_fsync((_time.monotonic() - t0) * 1000.0)
        else:
            health.fsync_failed(failure)


def _fsync_worker() -> None:
    while True:
        item = _FSYNC_Q.get()
        if item is None:
            break  # shutdown sentinel from `_drain_fsync`
        _do_fsync(item[0], item[1])
    # A barrier that ran while its file was flushed again put one more behind the sentinel
    # (`_FlushHealth._fsync_finished`). That one holds the tail that `close` wrote, so it runs too.
    for item in [_FSYNC_Q.get_nowait() for _ in range(_FSYNC_Q.qsize())]:
        if item is not None:
            _do_fsync(item[0], item[1])


def _submit_fsync(dup: int, health) -> None:
    """Hand one barrier to the worker, starting it on first use.

    Seam for the tests: they replace this with an inline call, so every branch of `_do_fsync` is
    reachable without a thread and the suite stays deterministic."""
    global _FSYNC_THREAD
    with _FSYNC_LOCK:
        if _FSYNC_THREAD is None or not _FSYNC_THREAD.is_alive():
            _FSYNC_THREAD = _threading.Thread(target=_fsync_worker, name="tepna-fsync", daemon=True)
            _FSYNC_THREAD.start()
    _FSYNC_Q.put((dup, health))


def _drain_fsync(timeout: float = 5.0) -> None:
    """Finish outstanding barriers at exit. A DAEMON thread is killed wherever it stands, so without
    this a clean shutdown could return before the night's tail reached the platter — the one case
    where moving the fsync off-loop would have cost durability rather than latency. Bounded: a wedged
    disk must not hold the daemon open, and the data is in the kernel either way."""
    with _FSYNC_LOCK:
        t = _FSYNC_THREAD
    if t is None or not t.is_alive():
        return
    _FSYNC_Q.put(None)
    t.join(timeout)


_atexit.register(_drain_fsync)


class _FlushHealth:
    """Whether one file's writes are reaching the disk, logged on TRANSITIONS only.

    A swallowed `flush`/`fsync` is silent data loss: the writer returns normally, capture carries on,
    and the daemon believes bytes are on disk that are not. `storage_poller` already watches free
    space and alerts — so the surface left uncovered, and the reason this exists, is every write
    failure that NEVER MOVES THE FREE-SPACE NUMBER: EIO on a failing drive, EROFS after a read-only
    remount, a quota. Those look identical to success at the writer and are invisible to a space poll.

    ⚠️ TRANSITIONS, NOT EVENTS. Whatever breaks a write tends to stay broken, so a per-failure line
    would run to tens of thousands over a night. The objection is not volume though: it is that the
    second identical line carries nothing the first did not, while BURYING the first — the only one
    that says when it started. That holds whatever `FLUSH_INTERVAL_S` is later tuned to."""

    def __init__(self, path: str) -> None:
        self.path = path
        self.flushes_failed = 0
        self.syncs_failed = 0
        self.rows_lost = 0
        # ⚠️ None, NOT 0.0 — an untimed barrier must not report the fastest possible one. 0.0 ms means
        # "a barrier was timed, and it cost nothing"; None means no barrier has completed on this file
        # at all (§∅). The two are reachable apart: `fsync()` returns without submitting when `os.dup`
        # raises, and only the off-loop worker calls `note_fsync`, so a file can write rows for a whole
        # night and time nothing. `cpap_ingest.GapCounters` states this same contract for `sink_max_ms`.
        self.fsync_max_ms: float | None = None
        self.fsync_last_ms: float | None = None
        self._failing = False
        self._sync_failing = False
        self._slow_said = False
        # The loop asks and the worker answers, so the two fields below change under one lock.
        self._fsync_lock = _threading.Lock()
        self._fsync_pending = False  # a barrier is on the queue or runs now
        self._fsync_next: int | None = None  # the dup of the ONE barrier that follows it

    @property
    def failures(self) -> int:
        """Failed flushes and failed barriers. Both leave rows that may not be on the disk."""
        return self.flushes_failed + self.syncs_failed

    def failed(self, exc: BaseException) -> None:
        self.flushes_failed += 1
        self._enter(exc, "WRITE FAILED")

    def _enter(self, exc: BaseException, what: str) -> None:
        if self._failing:
            return  # already said so; saying it again only hides the onset
        self._failing = True
        _log.warning("%s: %s (%s) — buffered data may NOT be on disk", self.path, what, _write_error_name(exc))

    def put(self, fh, text: str) -> bool:
        """Append one row, and NEVER raise into the caller.

        Every row write runs inside a bleak notification callback, i.e. synchronously on the event loop
        (`loop.add_reader` → callback). An `OSError` escaping `fh.write` there does not reach the runner's
        `except` — the callback is not on the runner's stack — so asyncio's default handler prints a
        traceback per notification (130 Hz on an ECG) while the runner keeps believing it is recording,
        `flush_failures` stays 0 (the buffered write raised before `flush` got a chance to), and the
        night's tail is lost with no counter anywhere saying so. CAPTURE-HOST-RESOURCE-ORCHESTRATION-
        AUDIT §S1. A row that could not be written is COUNTED here as `rows_lost`; the transition line
        carries the errno so the 3am response is the right one.

        The same guard covers the stale-completion case: a notification delivered after the runner
        closed its writer (`ValueError: I/O operation on closed file`) is a late row, and it is counted
        as lost rather than crashing the callback — the evidence the audit's generation check wanted,
        without inventing a generation. The row is gone either way; the difference is that it is now
        a number in STATUS instead of a traceback nobody reads."""
        try:
            fh.write(text)
        except (OSError, ValueError) as e:
            self.rows_lost += 1
            self._enter(e, "ROW LOST")
            return False
        return True

    # 🟢 THE FSYNC IS OFF THE EVENT LOOP (2026-09-10). It used to run inline in a notification
    # callback, so every device's host stamps waited behind every other device's disk barrier.
    # MEASURED before moving it, against the band `2026-09-05-fsync-on-loop-unmeasured` pre-stated:
    # 20 SLOW events over six nights, on every night, 252–506 ms with one at 1702 ms. The band said
    # ≥250 ms on a live stream ⇒ move it, so this is the remedy that decision authorised.
    #
    # 🔴 WHAT MOVED IS THE FSYNC, NOT THE WRITER — and that distinction is the whole safety argument.
    # The row that set the band declined to build "a thread or queue writer" because queueing ROWS
    # "introduces a loss class the current code does not have (rows in a queue at crash)". Correct,
    # and it does not apply here: `flush()` has already copied the rows userspace → kernel before this
    # runs, so nothing is in flight and a PROCESS crash loses nothing. `tests/test_chaos_ordering.py`
    # states the same invariant independently — "a process kill does not lose page-cache data: the
    # kernel writes those pages back regardless of whether fsync was ever called". What fsync defends
    # is a MACHINE failure, and the window for that is unchanged in kind: it was 5 s of unsynced data
    # before, it is 5 s plus one queue hop now.
    #
    # ⚠️ THE WORKER SYNCS A `dup`, NOT THE CALLER'S FD. A pending fsync must not be able to touch a
    # descriptor the writer has since closed and the OS has reused — that would sync an unrelated file
    # and report it under this path. `os.dup` gives the worker its own reference to the SAME open file
    # description, so the data still reaches disk, `close()` needs no coordination and no signature
    # change, and the worst case is one extra fd per writer with a sync outstanding.
    SLOW_FSYNC_MS = 250.0

    def fsync(self, fh) -> None:
        """Queue this file's disk barrier. Returns immediately; the stall happens on the worker."""
        failure: OSError | None = None
        with self._fsync_lock:
            if self._fsync_next is not None:
                return  # coalesce: a barrier that has not started covers these rows too
            try:
                dup = os.dup(fh.fileno())
            except ValueError:
                return  # handle already gone: nothing to sync, and not an error
            except OSError as e:
                failure = e  # the file is open, but no descriptor was free: this barrier did not run
            else:
                if self._fsync_pending:
                    # The barrier in progress can have passed these rows, and at `close` no later flush
                    # comes to cover them. So ONE more follows it, however many requests arrive.
                    self._fsync_next = dup
                    return
                self._fsync_pending = True
        if failure is None:
            _submit_fsync(dup, self)
        else:
            self._sync_failed(failure)  # no barrier started, so none ends: `_fsync_pending` stays

    def _fsync_finished(self) -> None:
        """The barrier in progress ended. Start the one that waited for it, if a flush asked for one."""
        with self._fsync_lock:
            dup, self._fsync_next = self._fsync_next, None
            self._fsync_pending = dup is not None
        if dup is not None:
            _submit_fsync(dup, self)

    def _sync_failed(self, exc: BaseException) -> None:
        """Count one barrier that did not complete, and say the first one.

        The state is apart from `_failing`: the next flush copies rows to the kernel and succeeds, and
        that says nothing about the disk. Only a completed barrier ends it."""
        self.syncs_failed += 1
        if not self._sync_failing:
            self._sync_failing = True
            _log.warning("%s: SYNC FAILED (%s) — written rows may NOT be on disk", self.path, _write_error_name(exc))

    def fsync_failed(self, exc: BaseException) -> None:
        """Record one barrier the disk refused. Called FROM THE WORKER THREAD. It has no time, because
        nothing was confirmed."""
        self._sync_failed(exc)
        self._fsync_finished()

    def note_fsync(self, ms: float) -> None:
        """Record one completed barrier. Called FROM THE WORKER THREAD."""
        if self._sync_failing:
            self._sync_failing = False
            # The kernel reports a failed write-back once, and the next barrier can pass without those rows.
            _log.info(
                "%s: the disk confirms rows again, after %d failed sync(s) — the rows before stay unconfirmed",
                self.path,
                self.syncs_failed,
            )
        self.fsync_last_ms = ms
        self.fsync_max_ms = ms if self.fsync_max_ms is None else max(self.fsync_max_ms, ms)
        if ms >= self.SLOW_FSYNC_MS and not self._slow_said:
            self._slow_said = True  # once per file: the onset is the fact, the max is in STATUS
            # ⚠️ NO LONGER "on the event loop" — that clause was true of the old call site and would be
            # a fabricated finding here. A slow barrier still matters (the disk is struggling, and the
            # NEXT one may queue behind it), so it is still said; it just no longer claims to have
            # stalled capture, because it did not.
            _log.warning(
                "%s: SLOW fsync %.0f ms (off-loop worker) — the disk took that long to "
                "confirm the write; capture was not stalled by it",
                self.path,
                ms,
            )
        self._fsync_finished()

    def ok(self) -> None:
        """Called ONLY from `flush`, never from `close`.

        `close` runs `flush` inside its own `try`, so a `close` that merely managed to shut a handle
        would otherwise clear a failing state its own flush had just set — and report "writing again"
        about a file whose tail never landed. The recovery claim belongs to the operation that
        actually wrote."""
        if not self._failing:
            return  # the ordinary case: nothing to report about a live file
        self._failing = False
        _log.info(
            "%s: writing again, after %d failed flush(es) and %d lost row(s)",
            self.path,
            self.flushes_failed,
            self.rows_lost,
        )


# How many SAMPLE-DATA files are open right now (CAPTURE-HOST-DEEP-AUDIT §A1).
#
# `capture._now()` absorbs a DST relabelling so a recording cannot rewind an hour mid-file. That
# absorbed shift is a property of THE FILE BEING WRITTEN, not of the process — but it used to live in
# a module global with no lifetime under a `Restart=always` unit with no `RuntimeMaxSec`, so one
# autumn clock change stamped every subsequent night an hour off civil time, indefinitely. The shift
# therefore needs an expiry, and the honest one is "when the artefact it protects no longer exists":
# with nothing open, re-anchoring to civil time costs nothing, because the next sample lands in a new
# file anyway.
#
# Counted here rather than in capture.py because only the writer knows when its handle actually opens
# and closes. SAMPLE-DATA writers only — StreamWriter / Spo2CsvWriter / OxyFrameLogWriter. The
# LinkLogWriter and HostClockLogWriter sidecars are DELIBERATELY excluded: they are status logs that a
# running box holds open continuously (rolling per calendar day), so counting them would make the
# count never reach zero and the expiry would never fire — which is the whole defect. The cost is that
# a sidecar can carry one hour of overlapping rows across a transition, once, while nothing is being
# recorded; the consumer (`timeline.bucket_link`) medians per bucket and is unharmed.
_open_sample_writers = 0
# One number per IDLE MOMENT: it advances each time the LAST sample file closes. The count alone cannot
# tell "the same files are still open" from "those closed and new ones opened", and `capture._now()`
# needs exactly that to expire an absorbed shift (residue
# 2026-12-02-the-capture-shift-expires-by-call-order-not-by-the-close).
_idle_epoch = 0
# THE OPEN SET, not just its size (LIVE-LOSS-GUARD, residue 2026-09-20-no-loss-guard-during-live-capture).
# `oxy_inventory.reconcile()` already classifies a lost recording — missing from disk, or bytes changed
# under a verified row — but it is reached only at PULL and COLD-START boundaries. The incident that
# opened that row was a LIVE session losing two files mid-session, and nothing looked at the files the
# daemon believed it was writing while it was writing them. This dict is what makes that checkable: the
# paths currently open, so `live_loss_check` can stat them against what it last saw.
_OPEN_WRITERS: dict[int, str] = {}
# One number per OPENING, never reused (residue 2026-11-05-a-reopened-writer-reads-as-a-replaced-file).
# The token is `id(writer)`, and CPython reuses an id once the old writer is freed, so the token alone
# cannot tell a new writer from the old one. `live_loss_check` compares a path only with what the SAME
# opening wrote: a writer closed, discarded and opened again on its path is a new baseline, not loss.
_OPEN_GEN: dict[int, int] = {}
_GEN = _itertools.count(1)


def open_sample_writers() -> int:
    """Number of sample-data files currently open. See `_open_sample_writers`."""
    return _open_sample_writers


# Both arguments are REQUIRED, deliberately. An optional `path`/`token` would let a future writer
# increment the count without joining the open set, and a writer missing from that set is invisible to
# `live_loss_check` — the guard would report clean about a file it never examined. Every call site
# passes both; there is no caller for the defaults to serve.
def _writer_opened(path: str, token: int) -> None:
    global _open_sample_writers
    _open_sample_writers += 1
    _OPEN_WRITERS[token] = path
    _OPEN_GEN[token] = next(_GEN)


def sample_writers_idle_epoch() -> int:
    """How many times the last open sample file has closed. See `_idle_epoch`."""
    return _idle_epoch


def _writer_closed(token: int) -> None:
    global _open_sample_writers, _idle_epoch
    if _open_sample_writers == 1:  # the LAST one closes: a close with none open ends no session
        _idle_epoch += 1
    _open_sample_writers = max(0, _open_sample_writers - 1)
    _OPEN_WRITERS.pop(token, None)
    _OPEN_GEN.pop(token, None)


def open_writer_paths() -> list[str]:
    """The sample files the daemon believes it has open, sorted. The population `live_loss_check`
    examines — derived from the writers themselves, never a list typed beside them."""
    return sorted(_OPEN_WRITERS.values())


def live_loss_check(prev: dict | None = None) -> tuple[list[dict], dict]:
    """(findings, snapshot) — the LIVE half of the loss guard, run while sessions are open.

    For every file a writer currently holds open, compare what is on disk now with what this function
    last saw: `(size, inode, opening)`. Three findings, and each is a thing that must never happen to a file the
    daemon is actively appending to:

      · `missing`  — the path is gone (deleted, or its tree moved out from under us);
      · `shrank`   — fewer bytes than last seen: a truncation, the shape a half-written rotation leaves;
      · `replaced` — same path, different inode: something else now owns the name we are writing to.

    A file that GREW, or is unchanged, or is newly open (no prior observation) yields nothing — the
    check reports loss, never progress. PURE apart from `os.stat`; the caller owns the snapshot, so the
    first call after a restart establishes a baseline and cannot fabricate a finding from an absent one.

    The comparison holds only inside ONE opening of the path. The ring close discards an empty file of a
    set that did not resume, and a resume a few seconds later opens the same path again with a new inode.
    That is a new file by design, so a changed opening is a new baseline and never a finding.
    """
    prev = prev or {}
    findings: list[dict] = []
    snapshot: dict = {}
    for path, gen in sorted((p, _OPEN_GEN[t]) for t, p in _OPEN_WRITERS.items()):
        was = prev.get(path)
        if was is not None and was[2] != gen:
            was = None  # another opening of this path: what the old one wrote is not this file's past
        try:
            st = os.stat(path)
        except OSError as exc:
            if was is not None:
                findings.append(
                    {"path": path, "kind": "missing", "detail": f"{type(exc).__name__}: {exc}", "was": was[0]}
                )
            continue
        snapshot[path] = (st.st_size, st.st_ino, gen)
        if was is None:
            continue
        if st.st_ino != was[1]:
            findings.append(
                {
                    "path": path,
                    "kind": "replaced",
                    "detail": f"inode {was[1]} → {st.st_ino}",
                    "was": was[0],
                    "now": st.st_size,
                }
            )
        elif st.st_size < was[0]:
            findings.append(
                {
                    "path": path,
                    "kind": "shrank",
                    "detail": f"{was[0]} → {st.st_size} bytes",
                    "was": was[0],
                    "now": st.st_size,
                }
            )
    return findings, snapshot


# Filename: <Vendor>_<Model>_<DeviceId>_<YYYYMMDDHHMMSS>_<STREAM>.<ext>
#
# ⚠️ This is NOT byte-identical to Polar Sensor Logger. PSL writes the stamp UNDERSCORE-SEPARATED
# (…_YYYYMMDD_HHMMSS_KIND); we write it CONTIGUOUS. Verified against the real corpus
# (`Ecg nightly/Polar_H10_02849638_20260617_010616_ACC.txt`). This comment previously claimed
# parity, and dex-ingest.js's parsers accepted only PSL's shape — so `deviceKey` returned null on
# EVERY file this host wrote, `hasDex` went false, and planIngest silently stopped setting aside
# foreign-device sidecars (ENGINE-VERIFICATION-FINDINGS §1.2).
#
# The fix is app-side: dex-ingest.js `deviceKey`/`stampMs` now accept BOTH shapes, because the
# parsers must keep reading the genuine PSL corpus regardless. The filename here is deliberately
# UNCHANGED — renaming it would orphan the ~478 nights already on disk. Do not "restore parity"
# by changing this format; widen the reader instead.
def capture_filename(
    vendor: str, model: str, device_id: str, started: _dt.datetime, stream: str, ext: str = "txt"
) -> str:
    stamp = started.strftime("%Y%m%d%H%M%S")
    return f"{vendor}_{model}_{device_id}_{stamp}_{stream.upper()}.{ext}"


# THE ID IS THE TOKEN IMMEDIATELY BEFORE THE STAMP — parsed from the RIGHT, because neither the id nor
# the vendor/model prefix has a fixed field count (both may contain underscores, and a serial may be
# all digits). Three stamp shapes occur in a real corpus and all three must read:
#
#   ..._<id>_YYYYMMDDHHMMSS_TAG.ext   this host (capture_filename, contiguous)
#   ..._<id>_YYYYMMDD_HHMMSS_TAG.ext  Polar Sensor Logger (split) — see the note above capture_filename
#   ..._<id>_YYYYMMDD_TAG.ext         date-only, as older fixtures and hand-named files carry
#
# A left-to-right search cannot do this: in `Polar_H10_02849638_20260719_ECG` the pair ("H10",
# "02849638") is just as well-formed as ("02849638", "20260719"), and the leftmost match picks the
# model as the device id. Anchoring the stamp to a plausible YEAR (19xx/20xx) is what makes it
# decidable — an 8-digit serial like 02849638 is not a date, and a device id is never mistaken for one.
_DATE14 = _re.compile(r"^(?:19|20)\d{12}$")
_DATE8 = _re.compile(r"^(?:19|20)\d{6}$")
_TIME6 = _re.compile(r"^\d{6}$")


def file_stamp(fname: str) -> str | None:
    """The `YYYYMMDDHHMMSS` START stamp of a capture filename, or None when it carries none.

    THE ANCHORED SIBLING, and it exists because two callers had the unanchored one (audit F5,
    2026-08-01). `nightqc._session_of` and `timeline._stamp_ms` both searched a bare `_(\\d{14})_`,
    which takes the FIRST 14-digit run anywhere in the name. On
    `Polar_H10_20250101000000_20260725225058_ECG.txt` that is the device SERIAL, and it strptime's
    cleanly — so the file was silently keyed to a session eighteen months away rather than falling back
    to mtime. Same decidability argument `file_device_id` already makes below: parse the field from the
    RIGHT (the stamp is the token before the stream tag) and require a plausible year."""
    base = fname.rpartition(".")[0] or fname
    parts = base.split("_")
    if len(parts) < 2:
        return None
    tok = parts[-2]  # parts[-1] is the stream tag
    return tok if _DATE14.match(tok) else None


def file_start_stamp(fname: str) -> str | None:
    """The start instant of a capture filename as `YYYYMMDDHHMMSS`, reading BOTH stamp layouts.

    `file_stamp` above answers a narrower question: it returns the stamp TOKEN, and a Polar Sensor
    Logger name carries the instant in two tokens (`..._YYYYMMDD_HHMMSS_TAG`), where it returns None
    by design — pinned at `tests/test_writers.py`. A reader that wants the INSTANT needs both layouts,
    and the unanchored `_(\\d{14})_` search it would otherwise reach for is the audit F5 defect: on
    `Polar_H10_20250101000000_20260725225058_ECG.txt` the first 14-digit run is the device SERIAL, and
    it strptime's cleanly into an instant eighteen months away.

    Anchored from the RIGHT, exactly as `file_device_id` below argues: the stamp is the token before
    the stream tag, or the two tokens before it. None when neither layout fits — an absent stamp is
    reported, never guessed (CLAUDE.md §∅).

    THE THIRD LAYOUT IS THE DEVICE'S OWN NAME, `<YYYYMMDDHHMMSS>.dat`, which carries no stream tag
    because nothing on this host wrote it: the O2Ring names its onboard backup itself. `parse_dat`
    reads those files and had its own `re.search(r"(\\d{14})")`, which is UNBOUNDED on both ends, so
    it took the first fourteen digits of a longer run and of an earlier field. Measured on
    2026-10-27: `202607252250581.dat` (fifteen digits) answered 2026-07-25 22:50:58, a stamp the
    name does not carry, and `Wellue_O2Ring-S_20250101000000_20260725225058_STORED.dat` answered
    2025-01-01, the audit F5 defect eighteen months out. The whole basename must BE the run for this
    branch to fire — `_DATE14` is anchored at both ends, so a fifteenth digit refuses rather than
    truncating — and it is reached only when the name carries no field to read from the right, so the
    two layouts above decide every capture-written name exactly as they did before."""
    base = fname.rpartition(".")[0] or fname
    parts = base.split("_")
    if len(parts) < 2:
        return base if _DATE14.match(base) else None
    tok = parts[-2]  # parts[-1] is the stream tag
    if _DATE14.match(tok):
        return tok
    if _TIME6.match(tok) and len(parts) >= 3 and _DATE8.match(parts[-3]):
        return parts[-3] + tok  # PSL's split stamp, normalised to the one layout callers parse
    return None


def _newest_set_in(d: str, prefix: str) -> tuple[float, str] | None:
    """`(newest member's mtime, that set's stamp)` for this device's newest file-set in ONE directory.

    Split out so the identical scan can run over a second folder without a second copy of it — see
    resumable_set. None when the directory is unreadable or holds no such set."""
    newest: tuple[float, str] | None = None
    try:
        names = os.listdir(d)
    except OSError:
        return None
    for f in names:
        if not f.startswith(prefix):
            continue
        st = file_stamp(f)
        if st is None:
            continue
        try:
            m = os.path.getmtime(os.path.join(d, f))
        except OSError:
            continue  # vanished between listing and stat: it cannot anchor a resume, and one
            # such file is not a reason to abandon the others
        if newest is None or m > newest[0]:
            newest = (m, st)
    return newest


def prev_night_dir(ndir: str) -> str | None:
    """The sibling capture folder for the PREVIOUS calendar day, or None if the basename is not a date.

    ⚠️ CALENDAR arithmetic on a `date`, never a fixed `-86400 s` through a real timezone. MEASURED
    (America/New_York, 2026) rather than assumed, because the dangerous date is not the obvious one:

        folder      d - 1 day     fromtimestamp(midnight - 86400)
        2026-03-08  2026-03-07    2026-03-07   <- the changeover day itself is SAFE
        2026-03-09  2026-03-08    2026-03-07   <- WRONG, and the only one that breaks

    It is the day AFTER spring-forward that fails: 2026-03-08 was 23 hours long, so subtracting 86400 s
    from local midnight on the 9th lands at 23:00 on the 7th and `.date()` reports the wrong civil day.
    An earlier draft of this note said "the two changeover days", tested exactly those, and would have
    passed against the broken implementation — the test is now keyed to 03-09.

    `date - timedelta(days=1)` carries no time component to be shifted and is right on every day.

    (nightqc has its own `_prev_day_dir`. Deliberately NOT imported from there: nightqc imports writers
    for `file_stamp`, so the dependency is kept running one way only.)"""
    base = os.path.basename(ndir.rstrip(os.sep))
    try:
        d = _dt.datetime.strptime(base, "%Y-%m-%d").date()
    except ValueError:
        return None
    return os.path.join(os.path.dirname(ndir.rstrip(os.sep)), (d - _dt.timedelta(days=1)).isoformat())


def resumable_set(
    ndir: str,
    vendor: str,
    model: str,
    device_id: str,
    now: _dt.datetime,
    window_s: float,
    now_epoch: float | None = None,
) -> tuple[_dt.datetime, str] | None:
    """`(stamp, directory)` of this device's newest resumable set, searching `ndir` AND the previous
    day's folder — or None, meaning mint a fresh set.

    -- WHY A SECOND FOLDER, AND WHY THIS IS THE MIDNIGHT FIX ---------------------------------------
    `night_dir()` rolls by the session's START date, so at 00:00 the folder changes underneath a
    recording that never stopped. A one-directory scan therefore leaves a device reconnecting at 00:01
    looking in the new, empty folder: it cannot see the set it wrote at 23:58 and mints a fresh one.
    The gap is seconds; the split is an artefact of the calendar and of nothing else.
    Measured 2026-09-12 over the corpus: 16 of 29 sub-5-minute seams straddle a folder boundary.

    -- WHY NOT MOVE THE BOUNDARY (the noon-to-noon proposal) ---------------------------------------
    Rolling the folder at noon also closes the seam, and was rejected. It changes where every future
    file lands while the existing corpus keeps the old layout, so every reader would carry two
    conventions permanently; and it silently re-points the folder-name-derived dates in
    `nightqc._midnight_of` / `_prev_day_dir` and `timeline.build`'s pooling gate, none of which would
    fail loudly — they would just quietly stop matching. This fix changes no layout, no folder name and
    no filename. It only lets the search see the folder the data is already in.

    -- THE RETURNED DIRECTORY IS LOAD-BEARING; ADOPT BOTH OR NEITHER ------------------------------
    A resumed set must be appended to WHERE IT LIVES. Adopting yesterday's stamp while writing into
    today's folder would put the same set name in two directories — one recording split across two
    folders under one stamp — which is strictly worse than the fragmentation being fixed, because the
    two halves then read as a single set to every name-keyed consumer.

    The window is judged on the newest member's MTIME, not the set's stamp: the stamp says when the set
    STARTED, and a set that started hours ago but wrote ten seconds ago is exactly the one to resume. A
    true outage (>= window) returns None so it still fragments — that fragmentation is information (the
    37/75-minute wedges must stay visible). Measured driver (2026-08-19): 2,154 sets across 76
    device-nights (28.3x), the majority case being the drop_not_worn duty cycle — drop at 180 s, recheck
    at 90 s, a fresh set per recheck, a cadence that sits INSIDE the default 300 s window.

    No extra time guard is needed for cost or correctness: `window_s` (default 300 s) already means a
    set in yesterday's folder can only win within minutes of midnight. The price is one `os.listdir` of
    a directory that is nearly always either the right answer or empty.

    -- `now_epoch`: THE WINDOW IS JUDGED ON INSTANTS ----------------------------------------------
    `now` is the session's floating civil stamp, and it answers the stale-STAMP guard below, which is
    civil arithmetic on both sides. The MTIME window is a different question — how long ago did this
    set last WRITE — and MTIME is a real epoch. `now_epoch` is that reference, defaulting to the clock.
    A test that ages its files from a synthetic `now` passes its own, which is what keeps the window
    check able to fail at all."""
    prefix = f"{vendor}_{model}_{device_id}_"
    prev = prev_night_dir(ndir)
    cands: list[tuple[float, str, str]] = []
    for d in (d for d in (ndir, prev) if d):
        # `prev` is always a DIFFERENT day than `ndir` when it is not None, so there is no same-folder
        # case to guard against — a guard for one would be an unreachable branch, not a safety net.
        found = _newest_set_in(d, prefix)
        if found is not None:
            cands.append((found[0], found[1], d))
    if not cands:
        return None
    # Newest WRITE wins, never newest folder: the entire judgement is "did this set write recently",
    # and a stale set in today's folder must not outrank a live one still being written last night.
    mtime, stamp, where = max(cands, key=lambda c: c[0])
    # THE AGE IS AN INSTANT QUESTION, AND `now` IS NOT AN INSTANT (2026-12-04, residue
    # `2026-12-02-a-session-opened-in-the-repeated-hour-reads-its-stamps-at-fold-0`). `now` is the
    # session's FLOATING civil stamp (Clock Contract §1), and `.timestamp()` resolves an AMBIGUOUS
    # civil time at FOLD 0. A session that opens inside the second pass of a fall-back hour carries no
    # absorbed shift, so every age read 3 600 s short: a set that last wrote an hour ago looked fresh
    # and was resumed. The stale-stamp guard below does not catch it, because a fresh stamp passes it.
    # MTIME is a real epoch, so its reference must be one too. `now_epoch` exists for a test that ages
    # its own files from a synthetic clock — production passes nothing and reads the instant here.
    ref_epoch = _time.time() if now_epoch is None else now_epoch
    if (ref_epoch - mtime) >= window_s:
        return None
    try:
        stamp_dt = _dt.datetime.strptime(stamp, "%Y%m%d%H%M%S")
    except ValueError:
        return None
    # STALE-STAMP GUARD (2026-10-14): MTIME is not data-recency. A stored-session pull (or any
    # non-data open) freshens MTIME without writing samples, so a set whose stamp is hours old
    # can look "recently written" and get resumed for a new session — mislabeling the new data
    # with the old stamp (06:31 stamp reused at 18:01 for a 21:53 session; the evening data then
    # banded to the wrong night). If the stamp itself is older than the resume window by an
    # order of magnitude, the "recent write" was not data: mint a fresh set.
    # (A long continuous session is unaffected: its stamp ages with the session, and a restart
    # within the window resumes it by MTIME before this guard is reached... no — this guard runs
    # after the MTIME check. A 7-hour-old stamp with fresh MTIME from continuous writing WOULD
    # be blocked. That fragmentation is acceptable: the two sets band correctly by their stamps,
    # whereas a mislabeled resume corrupts the night attribution.)
    if (now - stamp_dt).total_seconds() > window_s * 12:
        return None
    return stamp_dt, where


def file_device_id(fname: str) -> str | None:
    """The device_id FIELD of a capture filename — the exact inverse of capture_filename's id slot.

    Readers used to ask `device_id in filename`, a bare substring test. Two ways that lies: a shorter
    serial sits inside a longer one ('2849638' inside '02849638') so one device claims another's
    files, and a vendor or model string containing the id matches too. Attribution has to be a field
    comparison, not a search."""
    base = fname.rpartition(".")[0] or fname
    parts = base.split("_")
    if len(parts) < 3:
        return None
    i = len(parts) - 2  # parts[-1] is the stream tag
    if _TIME6.match(parts[i]) and i - 1 >= 0 and _DATE8.match(parts[i - 1]):
        i -= 1  # PSL's split stamp: step over HHMMSS onto YYYYMMDD
    elif not (_DATE14.match(parts[i]) or _DATE8.match(parts[i])):
        return None
    # capture_filename ALWAYS emits vendor_model_id_stamp_tag, so a device id is never the first
    # token. That rules out the sidecars — `Tepna_<stamp>_LINK.csv` has no id field at all, and
    # reporting 'Tepna' as one would let a device named Tepna claim every night's link log.
    return parts[i - 1] if i - 1 >= 2 and parts[i - 1] else None


def device_ids(dev: dict) -> tuple[str, ...]:
    """Every device_id this device's files may legitimately carry: the current one first, then any
    `device_id_aliases`, de-duplicated and blank-free.

    A device_id is interpolated into every filename AND is an editable config field, so correcting one
    orphans everything recorded before the correction. That happened on 2026-07-26 at 06:51: the
    Verity's id went from the MAC-derived `AC0C301E` to its real Polar serial `0C301E3F`, and nightqc
    immediately reported 795 ACC rows for an armband that had written 85 MB over seven sessions —
    `ppg 0%, acc 0%, gyro 0%, mag 0%` on a night that was fine. Nothing was lost and nothing was
    logged; the files simply stopped being attributable.

    Aliases make a correction ADDITIVE instead of destructive. The on-disk record is never rewritten —
    a filename keeps saying what the daemon actually wrote at the time, which is the honest artefact —
    and the config carries the history needed to read it."""
    ids = [str(dev.get("device_id") or "").strip()]
    ids += [str(a or "").strip() for a in (dev.get("device_id_aliases") or [])]
    return tuple(dict.fromkeys(i for i in ids if i))


# What a device must carry before it is worth opening a file for. `vendor`/`model`/`device_id` are the
# three `capture_filename` interpolates — blank any of them and the night lands as `__<id>_..._ECG.txt`,
# which no adapter can route; `name` is the key everything else addresses the device by.
#
# Defined HERE, next to the filename it protects, because two independent paths must agree on it: the
# capture daemon (which refuses to spawn) and the monitor's Remember API (which refuses to persist).
# They were written separately and only the first one checked — so an unrecognised sensor was saved to
# config.yaml, reported "remembered ✓", and then silently never captured, for the rest of the box's
# life. One list, imported by both, is what stops that reappearing.
IDENTITY_FIELDS = ("name", "vendor", "model", "device_id")


_ADDRESS_RE = _re.compile(r"[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}")


def canonical_address(a):
    """A device address in the one form this box compares, which is upper case like the answers of BlueZ.
    Each other value comes back as it is: the caller refuses it, and this function hides no bad one."""
    return a.upper() if isinstance(a, str) and _ADDRESS_RE.fullmatch(a) else a


def canonical_devices(cfg: dict) -> list[str]:
    """Put the address of each configured device in that one form, in place. A device has one runner, found
    by its address, so two spellings of one address gave two runners on one link.

    Returns the addresses that more than one entry names. Only the last of those entries records."""
    seen: _collections.Counter[str] = _collections.Counter()
    for dev in cfg.get("devices") or []:
        if isinstance(dev, dict) and isinstance(dev.get("address"), str) and dev["address"]:
            dev["address"] = canonical_address(dev["address"])
            seen[dev["address"]] += 1
    return [a for a, n in seen.items() if n > 1]


def missing_identity(dev: dict) -> list[str]:
    """Which IDENTITY_FIELDS are absent or blank on `dev`. Empty == safe to open a writer for."""
    return [k for k in IDENTITY_FIELDS if not str(dev.get(k) or "").strip()]


def night_dir(root: str, started: _dt.datetime) -> str:
    # Roll a per-night folder by the recording's LOCAL start date (dateAnchor). Created lazily.
    d = os.path.join(root, "captures", started.strftime("%Y-%m-%d"))
    os.makedirs(d, exist_ok=True)
    return d


def _last_row_clocks(path: str, tail_bytes: int = 4096) -> "tuple[int, float] | None":
    """(sensor_ns, phone_ms) of the last COMPLETE data row of a stream file, or None.

    Every stream row this module writes starts `phone_ts;sensor_ns;…` (`_phone_ts`, then `_ns_col`),
    so columns 0 and 1 are the same for every stream and no per-stream parser is needed. Reads only
    the tail, skips `#` comments and the header, and returns None — never a fabricated clock — when
    the file is absent, empty, header-only, or its last complete row carries no device clock
    (`_ns_col` writes absence as an empty field, and an empty field is not 0).

    A TORN TAIL IS NOT THE LAST ROW (Shrike 1076 and 1082). The bytes after the last newline are the
    write a crash interrupted, and the writer truncates exactly them before it appends. The capture
    runner reads this seed BEFORE the writer opens, so a None here left a fresh PPG grid whose `ns`
    restarts near 0 inside a populated file. The seed skips the torn segment and reads the row before it."""
    try:
        with open(path, "rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - tail_bytes))
            chunk = fh.read().decode("utf-8", "replace")
    except OSError:
        return None
    for line in reversed(chunk.split("\n")[:-1]):  # [-1] is "" after a final newline, else the torn write
        if not line or line.startswith("#") or line.startswith("Phone"):
            continue
        cols = line.split(";")
        if len(cols) < 2 or not cols[1].strip().lstrip("-").isdigit():
            return None  # a row without a device clock cannot seed one
        try:
            when = _dt.datetime.strptime(cols[0], "%Y-%m-%dT%H:%M:%S.%f")
        except ValueError:
            return None
        return int(cols[1]), _phone_ms(when)
    return None


_SPO2_STAMP = "%H:%M:%S %d/%m/%Y"  # the O2Ring / ViHealth layout, written and read back here
_SPO2_TAIL = 4096  # bytes read for the last row, which is under 40


def _last_spo2_ms(path: str) -> "float | None":
    """The stamp of the last row of a ring SpO2 CSV, as floating wall-clock ms, or None.

    `_ClockGapSidecar` takes it as its seed, so the step over a reconnect is judged. None (§∅) when the
    file is absent, holds no row, or ends in a TORN row. A torn row is a second that the ring measured
    and the file lost, so the step over it is not the step the ring made. Call it BEFORE the cut of the
    torn tail: after the cut the two cases look the same."""
    try:
        with open(path, "rb") as fh:
            fh.seek(max(0, os.path.getsize(path) - _SPO2_TAIL))
            whole, _, torn = fh.read().rpartition(b"\n")
        stamp = whole.rpartition(b"\n")[2].partition(b",")[0].decode()
        return None if torn else _phone_ms(_dt.datetime.strptime(stamp, _SPO2_STAMP))
    except (OSError, ValueError):
        return None  # no file, or a last line that is the header or carries no stamp


# The resumed-file row scan, in three bounds. They are module constants so a test can shrink them and
# reach the refusal arm below on a small file, and so no mutant of the scan can run without end.
_SCAN_HEAD = 1 << 16  # bytes of head read in one go, where every non-row line lives
_SCAN_BLOCK = 1 << 20  # bytes per block of the rest of the file
_SCAN_MAX_BLOCKS = 1 << 14  # 16 GiB of blocks, past any stream file this writer produces in a night


def _existing_rows(path: str) -> "int | None":
    """How many DATA rows a stream file already holds, or None when it cannot be read.

    A run sidecar publishes `first_index`, the position of a span's first sample IN THE STREAM FILE.
    Its per-channel counter starts at 0, so on a RESUMED file every index was short by the rows the
    earlier session had already written: the column named a position in a file nobody had, and the
    rows above it in the same sidecar named real ones. This is the base that makes the whole column
    read on one axis.

    None, never 0, when the file cannot be read: an unknown base publishes an ABSENT index (§∅). A 0
    would claim the span started at the top of a file it did not start in, which is the one answer a
    reader cannot tell from the truth.

    Counts newlines in blocks rather than iterating lines, so the cost is a byte scan and not one
    Python object per sample row — the sibling resume readers here are deliberately cheap for the
    same reason (`_last_row_clocks` reads only the tail). The non-row lines are the `#` comments and
    the header, which only ever sit at the top: a resumed file appends rows and no second header."""
    if not os.path.exists(path):
        return 0  # no file, no rows: the next row written is row 0. The idiom `resumed` uses as well
    try:
        with open(path, "rb") as fh:
            head = fh.read(_SCAN_HEAD)
            # The non-row prefix, by regex rather than by a hand-advanced scan: the maximal run of
            # leading lines that open with `#` or with the header's first word. `sub` strips it and
            # returns bytes, so the count needs no match object and no branch over a None one.
            total = head.count(b"\n")
            skip = total - _re.sub(rb"\A(?:(?:#|Phone)[^\n]*\n)*", b"", head).count(b"\n")
            # 🔴 A BOUNDED SCAN, NEVER A `while True`. The mutation gate turns a `break` into a
            # `continue`, and in a `while True` that mutant never returns: mutmut reports UNDECIDED
            # and `mutate_diff` REFUSES the whole run, which is a verdict about nothing (CLAUDE.md
            # §🧪). It happened to this function on PR #6588, `x__existing_rows__mutmut_38`. Every
            # mutant of this `for` ends, so every one of them is decided.
            for _ in range(_SCAN_MAX_BLOCKS):
                block = fh.read(_SCAN_BLOCK)
                if not block:
                    break
                total += block.count(b"\n")
            else:
                # The bound ran out with bytes still unread, so the row count is UNKNOWN. §∅ publishes
                # the absence: the count the loop happened to reach would name a position that is not
                # the one the next row takes, and no reader could tell it from a real base.
                return None
    except OSError:
        return None
    return total - skip  # `skip` counts newlines INSIDE `total`'s prefix, so this cannot go negative


def _ns_col(sensor_ns: int | None) -> str:
    """The `sensor timestamp [ns]` field, with ABSENCE written as absence.

    `0` is IN-BAND for a nanosecond counter, so a literal zero cannot be told apart from a device that
    genuinely reported the instant zero — and a reader that trusts the column places every such row at
    the epoch. Three O2Ring raw-buffer opcodes carry no device clock at all (measured 2026-09-06 on one
    real session: ACCRAW 15120/15120, PLETHA 583/583, PPG2W 303109/303109 rows at exactly 0, against
    `PPG.txt` 1/190100 and H10 `ECG.txt` 0/214693 on the same night — so it is those opcodes, not the
    night). The refusal to invent per-sample instants was always right; only the ENCODING was wrong.

    An EMPTY field is out-of-band: it parses as absent for every reader (`int('')` raises), so
    `nightqc.file_span_sec` returns None rather than a real 0.0 span, and `#∅` absence stays absence
    instead of becoming a measurement of zero."""
    return "" if sensor_ns is None else str(sensor_ns)


def phone_stamp(when: _dt.datetime) -> str:
    """The `Phone timestamp` text of a sidecar row, for any PRODUCER that must publish an instant
    in the format every reader of these files already parses.

    One format in one place. A producer that spells the `strftime` itself drifts from the column it
    has to line up against, and `capture.absorbed_shift_since` publishes exactly such an instant."""
    # Local civil time, zone-free, millisecond precision. `when` MUST be a local (naive or local-tz)
    # datetime — pass the host arrival time. Do not pass a UTC instant.
    return when.strftime("%Y-%m-%dT%H:%M:%S.") + f"{when.microsecond // 1000:03d}"


_phone_ts = phone_stamp  # the writer-internal name, so no call site in this module moves


def _phone_ms(when: _dt.datetime) -> float:
    """The same instant `_phone_ts` writes as text, as floating wall-clock ms (Clock Contract §1).

    `timegm` over a `timetuple` reads the components AS WRITTEN and ignores any attached zone, which
    is what a floating stamp means — and it is the same expression the capture path already uses for
    a session start, so the two numbers are comparable. `timetuple` drops the microseconds, so they
    are added back here: a row arrival rounded to the second would read as a coarser measurement than
    the stamp beside it in the file."""
    return _calendar.timegm(when.timetuple()) * 1000.0 + when.microsecond / 1000.0


# ── BLE-TIMEBASE-AT-THE-EDGE §1.4 · clock seams, emitted where the clocks arrive ──────────────────
# PARITY WITH `ecgdex-dsp.js` ECG_RESYNC_BOUND_MS. Its justification is measured and is the reason
# this is a bound rather than a tuned threshold: device delta and phone delta TRACK each other across
# a dropout and disagree only across a STEP — the largest real dropout disagreement in the corpus is
# 29 s, while the one real step disagrees by 2.4e11 ms. 60 s sits in a gap of many orders of
# magnitude, so nothing in between has ever been observed to decide.
#
# ⚠️ If this and the ECGDex constant ever diverge, the detector and the emitter disagree about what a
# seam IS, and the node's cross-check (which reads this file) becomes a false alarm generator.
SEAM_BOUND_MS = 60000

# THE AXIS `host_offset_ms` IS DRAWN ON, written into every sidecar header. One token, so the writer
# and the test that reads it cannot drift apart. `_phone_ms` is the producer (Clock Contract §1).
_HOST_AXIS = "floating-civil-ms"

# THE ENTRY POINTS THAT CARRY A DEVICE CLOCK, named rather than counted. A count would encode "seven"
# as the invariant; the question a reader actually has is WHICH, and the gate asserts this set feeds
# the seam sidecar so a new device-clocked writer cannot be added silently unfed.
#
# ⚠️ DELIBERATELY ABSENT, both measured 2026-09-16, neither an oversight:
#   · `_RunSidecar.feed()` takes only `phone` — there is no device clock to disagree with, so a seam
#     is not expressible there, not merely unmeasured.
#   · CPAP/AS11 carry NO device counter at all (`sensor_ns` appears nowhere in cpap_live.py or
#     cpap_job.py), so a CPAP seam is a different object and this file does not pretend to cover it.
# ⚠️ `write_acc` JOINED THIS SET ON 2026-11-06, and it was absent for the wrong reason. The bullet
# above once read "the run-sidecar/ACC path", which conflates `_RunSidecar.feed` with the ACC WRITER.
# They are different objects. `write_acc` takes a `sensor_ns` and emits it as its own column, and
# `capture.py` hands it the PMD frame's real device clock, so ACC carries two clocks that can
# disagree. The gate below therefore passed for eight writers while the ninth never looked, which is
# the one outcome a named set exists to prevent. Measured over the box archive, 2026-11-06: 264 seam
# sidecars over five stream spellings and NOT ONE named `acc`, while MotionDex has read `_ACCSEAMS`
# since #4453. The ring's own raw ACC still hands `None` (the `accraw` row in capture.py), and `feed`
# returns at its first line for that sample.
SEAM_FED_WRITERS = (
    "write_ecg",
    "write_acc",
    "write_pletha",
    "write_ppg",
    "write_ppg2w",
    "write_gyro",
    "write_mag",
    "write_ppi",
    "write_hr",
    "write_muse",
)

# WHAT THE DEVICE COLUMN IS, declared by the producer that fills it. `basis=device-minus-host` states
# the ARITHMETIC truthfully — this writer does subtract the device column from the host column — and it
# cannot state what that column IS. One stream fills it from a grid the HOST drew: the ring's `ppg1`
# device stamp comes from `O2PpgGrid.frame` in capture.py, which anchors on host arrival and steps by a
# measured nominal rate, so a residual against it compares the host with itself. 36 of the 58 seams
# recorded corpus-wide sit on that one stream (measured 2026-11-06, row
# `2026-11-06-the-seam-sidecar-cannot-tell-a-drawn-device-axis-from-a-clock`), so the DOMINANT case is
# the drawn one, and the parameter line used to read the same for a grid and for an oscillator.
#
# NOT KEYED ON THE STREAM NAME, and that is the measured part. `ppg1` is the ring today and `ppg` is
# the Verity, which is a naming coincidence rather than a rule — the same reading cost a day on
# `SEAM_FED_WRITERS`, whose exclusion named a stream where the defect sat in a symbol. The producer
# that fills the column declares what it filled it with.
#
# §∅: an undeclared stream reads UNKNOWN, never `device-clock`. A default that reads as a clock turns
# "nobody declared this" into "a clock was here", which is absence-as-value in the metadata itself.
#
# ABSENT AND UNKNOWN ARE DIFFERENT ANSWERS, which is the same §∅ line one level up. A producer that
# hands `None` for every sample declares NO-DEVICE-COLUMN: the ring's `ppg2w`, `pletha` and raw `acc`
# rows all do, so their sidecar never opens and the value never reaches a file. UNKNOWN is what an
# undeclared producer gets, and it means nobody said. A gate below reads capture.py's own syntax tree
# and refuses a `StreamWriter` construction that declares neither.
DEVICE_AXIS_CLOCK = "device-clock"
DEVICE_AXIS_HOST_DRAWN = "host-drawn"
DEVICE_AXIS_ABSENT = "no-device-column"
DEVICE_AXIS_UNKNOWN = "unknown"
DEVICE_AXES = (DEVICE_AXIS_CLOCK, DEVICE_AXIS_HOST_DRAWN, DEVICE_AXIS_ABSENT, DEVICE_AXIS_UNKNOWN)


class _SeamSidecar:
    """Device-clock DISCONTINUITIES for one stream, written BESIDE it, never into it.

    BLE-TIMEBASE-AT-THE-EDGE §1.4. Today each node reconstructs time from whatever survived to it and
    is separately expected to notice a step — a job Clock Contract §7 says most of them have not shown
    they can do: *"a node that detects no steps has not shown its stream has none, only that it has not
    looked."* ECGDex looks (`_clockResyncs`); PpgDex does not, and the same night's `_ACC.txt` carries
    the F1 step.

    The cost of not looking is measured and is not subtle: with the true F1 magnitude planted into a
    `_PPG.txt`, `hostAxis` REFUSES at ±50,000 ppm exactly as designed **and `relSec` still spans
    2.416e8 s** — a 7.66-year night through every duration, epoch grid and export window downstream,
    while the rate guard reads green. A refusal about one quantity was read as protection of another.

    ⚠️ EMITTED, NOT ENFORCED (owner decision 2026-09-16). The seam is recorded and visible; nothing
    refuses, and no node consumes it yet. A refusal that stops a night is the data-loss trade §1.7
    explicitly declined, and consumption is a separate unit precisely so the emission can be proven on
    real nights before any `computeHash` moves.

    O(1) PER SAMPLE, and that is a hard constraint, not a preference: this runs on the BLE
    notification path, where the same argument that keeps medians out of `_RunSidecar` applies —
    describing the stream better is not worth dropping the notifications that ARE the stream.
    """

    def __init__(
        self,
        path: str,
        stream: str,
        seed: "tuple[int, float] | None" = None,
        first_ns: "int | None" = None,
        device_axis: "str | None" = None,
    ) -> None:
        """`seed` = (sensor_ns, phone_ms) of the LAST row already on disk when this sidecar resumes.

        ⚠️ WITHOUT IT, A RESUMED SIDECAR EXAMINES EVERY INTERVAL EXCEPT THE ONE A SEAM CAN OCCUPY.
        `feed` judges the interval between the previous sample and this one, so a fresh instance
        stores its first sample and judges nothing — correct for a first connect, where there is no
        previous sample, and wrong for a reconnect, where the previous sample is the last row of the
        file this instance appends to. Measured 2026-09-21 (H10 ECG, the owner's night): the device
        clock stepped +243,739,222 s at the FIRST row of writer session 2, `ECGSEAMS.txt` carried 178
        `# final … seams=0` lines — one per reconnect — and 0 seam rows. 177 boundaries, 177 skipped.
        `examined=12117` on session 1 was true and reported on the wrong population: every interval
        but the boundary. ECGDex saw the step (`clockResyncs[0].deviceStepMs`); the box did not.

        The writer hands the seed over because it already owns the row format and already reads its
        own tail on resume. An absent or unparseable last row hands over NOTHING (§∅) — the boundary
        then goes unexamined and `examined` says so by not counting it, rather than a zero being
        invented for the previous clock. `first_ns` keeps `at_rel_ms` on the file's own axis where the
        writer knows it (ECG); otherwise the resumed axis starts at the seed, which is stated here so a
        reader of a resumed SEAMS row knows what `at_rel_ms` is relative to."""
        # `<base>.txt` -> `<base>SEAMS.txt`, by the same rule `_RunSidecar` uses for `RUNS`.
        base = path[:-4] if path.endswith(".txt") else path
        self.path = base + "SEAMS.txt"
        self.stream = stream
        self.seams = 0
        self.examined = 0
        # A SWALLOWED FAILURE IS STILL AN EVENT. Every handler below stays non-fatal on purpose — an
        # annotation never ends the recording it annotates — but until 2026-11-08 four of them
        # discarded the failure with no log line and no count. `seams` counts rows that REACHED the
        # file, so a sample the sidecar could not process leaves the final line reporting none over a
        # stream that had one, and nothing anywhere said so. A non-zero count means THIS FILE IS
        # INCOMPLETE and its seam count is a floor. The note path feeds the same counter: it cannot
        # hide a seam, so it only ever makes the file look worse than it is, which is the safe
        # direction. The count rides the file, where a night's consumer reads it; the first failure
        # also reaches the log, where the box operator reads it.
        self.failures = 0
        self._warned = False
        self._prev_ns: int | None = None
        self._prev_phone_ms: float | None = None
        self._first_ns: int | None = first_ns
        if seed is not None:
            self._prev_ns, self._prev_phone_ms = seed
            if self._first_ns is None:
                self._first_ns = seed[0]  # the resumed axis starts at the last pre-seam sample
        # A TYPO MUST NOT SHIP AS METADATA. An absent declaration reads UNKNOWN, which is a named
        # absence; a declaration outside the named set is a programming error rather than a third
        # reading of the axis, so it raises here where the producer can see it.
        if device_axis is not None and device_axis not in DEVICE_AXES:
            raise ValueError(f"device_axis={device_axis!r} is not one of {DEVICE_AXES}")
        self.device_axis = device_axis or DEVICE_AXIS_UNKNOWN
        self._opened = False
        self._pmd_note: str | None = None
        # Annotated, not inferred: a bare `= None` types the attribute as `None`, so every later
        # assignment of a real handle is a mypy [assignment] error — and that count may only go DOWN.
        # `_RunSidecar` carries the same annotation for the same reason.
        self._fh: TextIO | None = None

    @property
    def opened(self) -> bool:
        """Whether a file was actually created. `paths` keys on this, so a stream that never carried a
        device clock reports no sidecar rather than a name that is not on disk."""
        return self._fh is not None or (self._opened and os.path.exists(self.path))

    def _ensure(self) -> bool:
        """Open on the FIRST sample that actually carries a device clock.

        Eager creation wrote a file for every stream, including ones where a seam is not expressible:
        CPAP carries no device counter at all, and a DISCARDED header-only session left a stray
        `…SEAMS.txt` behind (caught by `test_discarding_a_single_file_writer_is_unchanged`). A file
        that cannot ever hold a row is not an honest empty — it is noise that looks like evidence."""
        if self._fh is not None:
            return True
        if self._opened:
            return False  # tried once and failed; do not retry per sample on the notify path
        self._opened = True
        try:
            # RESUME IS THIS FILE'S OWN PROPERTY, self-detected at OPEN time — the idiom the three
            # other resumable writers here already use ("a non-empty file means resume, append, and
            # do not re-emit the header"). It was INHERITED from the parent StreamWriter until
            # 2026-09-23, which is wrong for a reason #2902 created: the sidecar now opens LAZILY, on
            # the first clocked sample, so "the parent is resuming a file-set" stopped implying "my
            # own file exists with a header in it". On the resume path the parent is resumed, the
            # sidecar's path does not exist, and this opened "a" on a new file and SKIPPED the header
            # by design — leaving a sidecar that never says what it is. Measured on the box: last
            # night's H10 ECGSEAMS carried no header while the Verity's did.
            # Detected HERE and not in __init__ because open time is the only moment the answer is
            # knowable: the file may be created between construction and the first sample.
            resumed = torn_tail.cut_torn_tail(self.path)  # a torn last row must not fuse with the next one
            self._fh = open(self.path, "a" if resumed else "w", buffering=1 << 16, newline="\n")
            if not resumed:
                # The file reproduces itself: a consumer reads the bound that PRODUCED these rows
                # rather than whatever the default has moved to since.
                # `host_axis=` NAMES THE AXIS `host_offset_ms` IS DRAWN ON, for the same reason
                # `device_axis=` names the device column: the number is a DIFFERENCE of two clocks, and
                # it means nothing until a reader knows which axis the host half sits on. Before
                # 2026-12-04 this writer took `.timestamp()`, a real epoch in the HOST's own zone — a
                # value no reader elsewhere can reproduce, and one that resolved an ambiguous civil
                # time at fold 0. It is now `_phone_ms`, the floating wall-clock ms of Clock Contract
                # §1 — the SAME axis every reader already parses column 0 on. A file with no
                # `host_axis=` key was written by the older code.
                self._fh.write(
                    f"# stream={self.stream} rule=clock-seam bound_ms={SEAM_BOUND_MS} unit=ms"
                    f" basis=device-minus-host device_axis={self.device_axis}"
                    f" host_axis={_HOST_AXIS}\n"
                )
            if not resumed or torn_tail.header_absent(self.path):
                self._fh.write("phone_ts;idx;device_step_ms;phone_delta_ms;residual_ms;host_offset_ms;at_rel_ms\n")
            if resumed:
                # A RESUMED FILE CAN HOLD TWO AXES, and its header is already written, so the note is
                # the only place that can say so. Deliberately carries neither `stream=` nor
                # `bound_ms=`: a reader keys the parameter line on that pair, and this is not it.
                self._fh.write(f"# host_axis={_HOST_AXIS} rows=appended-at-resume\n")
            self._flush_pmd_note()  # negotiated before the first sample; write it under the header
        except OSError as e:  # a sidecar that cannot open must not stop the recording it annotates
            # The open is the one failure with no file of its own to record it, so the log is its only
            # channel. `_write_error_name` gives the symbolic errno because ENOSPC, EIO and EROFS want
            # three different answers at 3am.
            _log.warning("seam sidecar could not open %s: %s", self.path, _write_error_name(e))
            self._fh = None
        return self._fh is not None

    def note_pmd(self, *, rate=None, offered=None, configured=None, default=None, part=False) -> None:
        """What this stream was NEGOTIATED at — a clock fact, recorded beside the stream.

        The daemon logs `START ppg (negotiated) -> ok` and publishes the menu to STATUS, but neither
        reaches an artifact: what a stream was captured at had to be inferred afterwards from rows over
        a stamp span. Measured on vigil 2026-09-22 — 3 days of journal carried 3
        `START ppg (negotiated)` lines for the Verity and 0 naming a PPG menu or rate, while the files
        measured 55.14 / 55.15 / 55.14 Hz. The same absence already cost a mis-stated rate once: a
        night captured at four times its configured rate, whose only trace was one warning line.

        ⚠️ IT LIVES HERE AND NOT IN THE STREAM FILE, and that is a measured constraint rather than a
        preference. A `# pmd` comment written into `<base>.txt` after the header breaks the Polar
        stream contract — `_rows()` takes `lines[1:]`, i.e. one header line and then only rows — and
        five writer-contract tests pinned it. `# timebase=` gets away with a comment only by sitting
        BEFORE line 0, which needs the value at construction; the negotiated rate is not known then
        (writers open per requested stream, negotiation happens later). The sample rate IS a property
        of the device clock, so the sidecar that already records device-clock facts is its home, and
        `#` is this file's own format.

        ⚠️ AN EMPTY MENU IS NOT A NEGOTIATION AND THIS MUST NOT CLAIM ONE. `build_start` emits a rate
        TLV only when the device reported a menu, so with none the device runs at its OWN default and
        `chosen_rate` returns the table value — an assumption, not an agreement. `chosen_rate`'s own
        docstring: *"Returning the configured value there would be a claim about the wire that is not
        true."* So `negotiated` is DERIVED from the menu rather than passed — a caller cannot assert
        it — and when false `rate=` is written EMPTY however this was called, with the table value
        under `assumed=` where it reads as the assumption it is.

        Absence is an empty field, the convention `_ns_col` sets for this module: `offered=` empty
        means the device reported no menu, `configured=` empty means the config expressed no
        preference. With `part`, only some of the menu was read: `rate=` stands, because the device
        offered it and START asked it, and `offered=` is empty, because no whole menu is known. Written per successful negotiation, not once per file: a reconnect RE-negotiates,
        and a rate that changed mid-set is exactly the event this exists to make visible.

        Deferred until the sidecar opens on its own first clocked sample — it never FORCES a file.
        `_ensure` opens only for a stream that actually carries a device clock, and a stream that
        negotiated but delivered nothing has no clock fact to report."""
        negotiated = bool(offered)
        rate_s = f"{rate:g}" if negotiated and rate else ""
        offered_s = ",".join(f"{r:g}" for r in offered) if negotiated and not part else ""
        cfg_s = f"{configured:g}" if configured is not None else ""
        assumed_s = "" if negotiated else (f"{default:g}" if default else "")
        self._pmd_note = (
            f"# pmd stream={self.stream} negotiated={'yes' if negotiated else 'no'} "
            f"rate={rate_s} offered={offered_s} configured={cfg_s} assumed={assumed_s}\n"
        )
        if self._fh is not None:  # already open: this is a re-negotiation, record it now
            self._flush_pmd_note()

    def _flush_pmd_note(self) -> None:
        note, self._pmd_note = self._pmd_note, None
        if note is None or self._fh is None:
            return
        try:
            self._fh.write(note)
        except Exception as e:  # noqa: BLE001 - an annotation must never end a recording
            # The note was taken off `_pmd_note` above, so a failure here loses it for good. One line
            # per note at most, so this one is not latched.
            self.failures += 1
            _log.warning("seam sidecar note not written to %s: %s", self.path, _write_error_name(e))

    def feed(self, phone, sensor_ns: int | None) -> None:
        """One sample's two clocks. A seam is where they DISAGREE — not where either jumps alone.

        Keying on the residual is what separates a step from a dropout: across a dropout both deltas
        grow together and the residual stays small; across a step only the device delta moves."""
        if sensor_ns is None:
            return  # no device clock on THIS sample: nothing can disagree, so nothing to open
        if not self._ensure():
            return
        fh = self._fh
        assert fh is not None  # only reachable when `_ensure` opened it — same narrowing as
        try:  # `_RunSidecar.feed`, which is reachable only from an open writer
            phone_ms = _phone_ms(phone)
            if self._first_ns is None:
                self._first_ns = sensor_ns
            if self._prev_ns is not None and self._prev_phone_ms is not None:
                self.examined += 1
                dev_step = (sensor_ns - self._prev_ns) / 1e6
                host_step = phone_ms - self._prev_phone_ms
                residual = dev_step - host_step
                if abs(residual) > SEAM_BOUND_MS:
                    at_rel = (sensor_ns - self._first_ns) / 1e6
                    host_off = phone_ms - (sensor_ns / 1e6)
                    fh.write(
                        f"{_phone_ts(phone)};{self.examined};{dev_step:.3f};{host_step:.3f};"
                        f"{residual:.3f};{host_off:.3f};{at_rel:.3f}\n"
                    )
                    # COUNTED ONLY ONCE THE ROW IS ON THE FILE. The increment used to precede the write,
                    # inside a `try` whose handler deliberately swallows (an annotation must never end a
                    # recording) — so a write that raised left `seams` one AHEAD of the rows, and the
                    # final line would claim a seam the file does not show. Nothing in the corpus shows
                    # that today (0 of 132 sidecars disagree, rig + box, 2026-09-27); this makes the
                    # final line's agreement with the rows true BY CONSTRUCTION rather than by luck.
                    self.seams += 1
            self._prev_ns = sensor_ns
            self._prev_phone_ms = phone_ms
        except Exception as e:  # noqa: BLE001 - an annotation must never end a recording; the
            # LATCHED, because this runs on the BLE notify path at the stream's own rate. A persistent
            # fault would otherwise emit one log line per sample — millions over a night — so the first
            # failure speaks and the rest are counted. `close` puts the count on the file.
            self.failures += 1  # the stream row was already written by the caller either way
            if not self._warned:
                self._warned = True
                _log.warning("seam sidecar write failed on %s: %s", self.path, _write_error_name(e))

    def close(self) -> None:
        # A stream that never carried a device clock has NO FILE, deliberately — see `_ensure`. Only a
        # sidecar that opened gets a final line, and then it says it looked.
        if self._fh is None:
            return
        try:
            # The failure count rides the final line because THE LOG IS BOX-LOCAL and a night's
            # consumer never reads it. Without it a stream whose only seam row failed to land reads
            # exactly like a stream that had no seam — a manufactured negative (§∅).
            # `solid_night_inputs._FINAL` matches a prefix of this line, so the new field is additive.
            self._fh.write(
                f"# final stream={self.stream} seams={self.seams} examined={self.examined} failures={self.failures}\n"
            )
            self._fh.close()
        except Exception as e:  # noqa: BLE001 - closing an annotation cannot fail a night
            _log.warning("seam sidecar close failed for %s: %s", self.path, _write_error_name(e))
        finally:
            self._fh = None


class _RunSidecar:
    """Constant-run spans for one optical stream, written BESIDE the stream, never into it.

    A run of identical consecutive samples on an optical channel is the shape a held or dropped link
    leaves in the wave: the value is not a fresh measurement, it is the last one repeated. Capture
    cannot tell a held link from a genuinely flat signal, so it does not judge — it records the SPAN
    and leaves the verdict to analysis. That is the absence-as-value discipline: the absence is
    written down while it is observable, never re-inferred later from bytes that no longer say which
    they were.

    KEYED ON RUN LENGTH ONLY, NEVER ON THE VALUE. The O2Ring's 156 beat marker is a singleton by
    construction, so it falls below `min_run` without being special-cased; a rule that named the
    value would silently stop working the day the vendor picks a different one — and would still
    READ as working, because a rule that matches nothing and a clean stream both emit no rows.

    WIRED TO ACC, and the hold classifier is why. Its triplets legitimately repeat 6-7x at rest, so
    a bare run length would report physiology as absence. The classifier reads each channel's whole
    run distribution instead, and it separates a held axis from that rest behaviour. It can only
    classify a stream it is fed: `RUN_MIN_BY_STREAM` carried `acc`/`accraw` while `write_acc` fed
    nothing, so every ACC sidecar said `runs=0` over nothing examined. `write_acc` feeds now, and
    `examined` tells the two files apart.

    The captured bytes are untouched — this class only ever opens its own file.
    """

    # `bracket` is APPENDED, never inserted: `ppgdex-dsp.js parsePinnedRuns` reads columns 1-4 by index
    # and accepts any row of >= 8 fields, and every Python test indexes `rule` at [7]. A ninth column costs
    # no reader anything; a reordering would have cost all of them. (It replaced `kind`, which lived for
    # one afternoon — see the BRACKETING block above.)
    HEADER = "Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule;bracket;contact"

    def __init__(
        self,
        path: str,
        stream: str,
        min_run: int,
        annotations: frozenset = frozenset(),
        contact: "ContactLedger | None" = None,
    ):
        # `<base>.txt` -> `<base>RUNS.txt`, so `…_PPG.txt` gets `…_PPGRUNS.txt` and `…_PPG2W.txt`
        # gets `…_PPG2WRUNS.txt` — derived by rule rather than by a per-stream table that could
        # drift away from the stream names it claims to cover.
        base, dot, ext = path.rpartition(".")
        self.path = f"{base}RUNS.{ext}" if dot else path + "RUNS"
        # `first_index` is a position in the STREAM file, so a sidecar opening onto a file that
        # already holds rows starts counting where those rows end. Read ONCE, here, so `feed` stays
        # O(1); `_existing_rows` answers None when it cannot read, and the index is then absent.
        self._base = _existing_rows(path)
        self.stream = stream
        self.min_run = min_run
        self.annotations = annotations
        self._contact = contact  # the device's own word, or None (bracketing only)
        self.runs = 0
        self.errors = 0  # swallowed exceptions — isolation must not be silence
        # channel -> [value, first_index, n, first_phone, last_phone, eof, before, own]. `own`
        # counts the run's OWN samples: the ones `_note_sample` put in `_recent`, interruptions
        # excluded. `n` counts the whole span, so only `own` locates the span inside the deque.
        self._open: dict[str, list] = {}
        self._idx: dict[str, int] = {}  # per-channel samples THIS session fed — the `examined` census
        self._held: dict[str, list] = {}  # a closed run awaiting a possible merge across a gap
        self._gap: dict[str, list] = {}  # the candidate interruption RUN itself, if one is pending
        self._merges: dict[str, int] = {}  # spans joined across an interruption, per channel
        # Hold classification, PER CHANNEL. Pooling channels was measured wrong on the very first
        # Verity test: one noisy channel's singleton runs dominated the histogram and classified the
        # whole stream `held`, suppressing two genuinely stuck channels. A hold is a property of a
        # signal path, not of a file.
        self.klass: dict[str, str] = {}  # channel -> class IN FORCE: "held" | "variable" | "undecided"
        self._hist: dict[str, dict[int, int]] = {}  # channel -> {run length: count}, whole stream
        self._whist: dict[str, dict[int, int]] = {}  # channel -> {run length: count}, CURRENT window
        self._warm: dict[str, int] = {}  # channel -> runs seen in the current window
        self._win: dict[str, int] = {}  # channel -> index of the current (open) window
        self._wclass: dict[str, dict[int, str]] = {}  # channel -> {window: class}, decided windows
        self._buf: dict[str, dict[int, list[str]]] = {}  # channel -> {window: rows awaiting that window's verdict}
        self.transitions: dict[str, int] = {}  # channel -> class changes written (the residue's measurand)
        self._streak: dict[str, tuple[str, int]] = {}  # channel -> (candidate class, consecutive windows it has held)
        # BRACKETING (D5). `_recent` is the last samples of each channel, annotations excluded — long
        # enough that when a run reaches `min_run` (or a merge carries a span past it) the samples BEFORE
        # the span are still there to classify. `_pending` holds emitted-but-unwritten rows until
        # BRACKET_WINDOW further samples have arrived on that channel, so the after-side is an
        # observation rather than a guess; close() flushes them as after=unavailable.
        self._recent: dict[str, _collections.deque] = {}
        self._recent_len = BRACKET_WINDOW + 2 * max(self.min_run, T_STUCK)
        self._pending: dict[str, list[list]] = {}  # channel -> [[row_args, before, after_samples], …]
        self._fh: TextIO | None = None
        # RESUME IS THIS FILE'S OWN PROPERTY, self-detected — the idiom the other resumable writers
        # here use ("a non-empty file means resume, append, and do not re-emit the header"). This
        # INHERITED the parent StreamWriter's flag until 2026-09-23, and was the last writer doing
        # so after #2928 fixed the seam sidecar. Inheritance cannot see the case the idiom exists
        # for: the parent's stream file is non-empty while THIS file is absent or 0 bytes — a crash
        # before the 64 KB buffer flushed leaves exactly that — and the inherited `True` then opens
        # "a" and skips the header, leaving a sidecar that never states its own rule. Two different
        # files; only this one's size answers the question about this one.
        try:
            resumed = torn_tail.cut_torn_tail(self.path)  # the next line can be the close line, so it must not fuse
            self._fh = open(self.path, "a" if resumed else "w", buffering=1 << 16, newline="\n")
            if not resumed:
                # The comment carries the RULE, so a reader never has to infer it from the rows —
                # and an EMPTY sidecar still states what was looked for. A `#` line fails every
                # consumer's row filter, the same shape `# timebase=` uses.
                self._fh.write(
                    f"# stream={stream} rule=stuck min_run={min_run} "
                    f"t_stuck={T_STUCK} merge_gap_max={_ANNOTATION_GAP_MAX} "
                    f"annotations={','.join(str(a) for a in sorted(annotations)) or 'none'} "
                    f"held_warmup={HELD_WARMUP_RUNS} "
                    f"held_top2_share={HELD_TOP2_SHARE} held_exit_share={HELD_EXIT_SHARE} "
                    f"held_confirm={HELD_CONFIRM_WINDOWS} unit=unknown "
                    f"bracket_window={BRACKET_WINDOW} bracket_varied_min={BRACKET_VARIED_MIN} "
                    f"contact_source={'oxyframe' if contact is not None else 'none'} "
                    f"contact_tol_s={CONTACT_TOL_S:g} contact_rule=majority\n"
                )
            if not resumed or torn_tail.header_absent(self.path):
                self._fh.write(self.HEADER + "\n")
        except OSError:
            self._fh = None  # a sidecar that cannot open must never stop the capture
            self.errors += 1

    def feed(self, channel: str, value: int, phone: _dt.datetime) -> None:
        """One sample. O(1): extend the open run, or close it and start the next."""
        if self._fh is None:
            return
        try:
            i = self._idx.get(channel, 0)
            self._idx[channel] = i + 1
            cur = self._open.get(channel)
            if cur is not None and cur[0] == value:
                cur[2] += 1
                cur[4] = phone
                if cur[2] == self.min_run and cur[6] is None:
                    # The run just became reportable, and the samples BEFORE it end the deque. HOW
                    # DEEP THE RUN SITS IS INDEX 7 — its own samples the deque took — never `n`.
                    # `_note_sample` drops every annotation value, so a run OF an annotation value
                    # puts nothing in the deque and its before-window ends at the last entry.
                    # Reading `n` here walked `min_run - 1` entries back over real signal, and the
                    # class then described a window that precedes nothing. Classified NOW, because
                    # by the time the run closes the deque holds only the run.
                    cur[6] = self._before_from_recent(channel, cur[7])
                if value not in self.annotations:
                    cur[7] += 1  # index 7 counts what the deque HOLDS, so an annotation adds none
                self._note_sample(channel, value)
                return
            if cur is not None:
                self._close_run(channel, cur)
            new = [value, self._pub_index(i), 1, phone, phone, False, None, 1]
            self._open[channel] = new  # REGISTERED first: an unhashable sample must still leave a run
            if value in self.annotations:
                new[7] = 0  # the deque takes no annotation value, so this run holds none of its own
            self._note_sample(channel, value)
        except Exception:
            # DIAGNOSTIC PATH, ISOLATED FROM P0. The sample stream is the recording; this file is a
            # note about it. An exception here is counted and dropped, never propagated into the
            # writer — but it IS counted, because a silent isolation reads exactly like a clean run.
            self.errors += 1

    def _pub_index(self, local: int) -> "int | str":
        """A local sample index as the position it has IN THE FILE, or `""` when that is unknown.

        `_idx` counts what this session fed, which is what `examined` must report. The column names a
        row of the stream file, which is a different number the moment a session resumes onto rows it
        did not write. An unknown base gives an EMPTY field, never 0 (§∅): a reader cannot tell a 0
        that means "the top of the file" from a 0 that means "nobody knew"."""
        return "" if self._base is None else self._base + local

    def note(self, text: str) -> None:
        """One `# ` comment line: a MEASUREMENT about the stream that is not a run.

        It is the out-of-band place an inference belongs. A reading about the stream can be written,
        dated and read back without changing one captured byte, which is what §∅ asks of a correction.
        Isolated exactly as `feed` is: an exception is counted, never raised into the recording."""
        if self._fh is None:
            return
        try:
            self._fh.write(f"# {text}\n")
        except Exception:  # noqa: BLE001 - a note about a night must never end it
            self.errors += 1

    def _note_sample(self, channel: str, value) -> None:
        """Every non-annotation sample: extend the channel's recent window and every row still waiting
        for its after-window; a row whose window is complete is written with its class."""
        if value in self.annotations:
            return
        dq = self._recent.get(channel)
        if dq is None:
            dq = self._recent[channel] = _collections.deque(maxlen=self._recent_len)
        dq.append(value)
        pend = self._pending.get(channel)
        if pend:
            done = []
            for row in pend:
                row[2].append(value)
                if len(row[2]) >= BRACKET_WINDOW:
                    done.append(row)
            for row in done:
                pend.remove(row)
                self._write_bracketed(row, bracket_side(row[2]))
            if not pend:
                self._pending.pop(channel, None)

    def _before_from_recent(self, channel: str, own: int) -> str:
        """The class of the BRACKET_WINDOW samples preceding a span whose last `own` samples are the
        newest entries of the deque. Fewer than a full window before it ⇒ unavailable."""
        dq = self._recent.get(channel)
        if dq is None:
            # No non-annotation sample has arrived on this channel, so a run OF an annotation value
            # can reach `min_run` with no deque at all. The window was not there to examine (§∅).
            return BRACKET_UNAVAILABLE
        avail = len(dq) - own
        if avail < BRACKET_WINDOW:
            return BRACKET_UNAVAILABLE
        seq = list(dq)
        return bracket_side(seq[avail - BRACKET_WINDOW : avail])

    def _write_bracketed(self, row: list, after: str) -> None:
        args, before, _after_samples, window = row
        # args = (channel, value, first_index, n, dur_ms, closed, rule, first_phone)
        contact = CONTACT_NONE
        if self._contact is not None:  # rows reach here from _emit only, always stamped
            contact = self._contact.majority(args[7], args[7] + _dt.timedelta(milliseconds=args[4]))
        self.emit_run(*args, bracket=f"{before}/{after}", contact=contact, window=window)

    def _close_run(self, channel: str, run: list) -> None:
        """A run just ended. Decide whether it EXTENDS a held span across a short interruption.

        22 % of raw zero runs in the corpus (2,533 of 11,325) are ONE event split by a single
        annotation sample the device injects mid-span — measured max interruption 6 samples, bounded
        here at `_ANNOTATION_GAP_MAX` = 8. Emitting the fragments instead of the span is not a cosmetic
        difference at this threshold: two 150-sample halves of a 301-sample stuck span are BOTH below
        T_STUCK, so the span disappears entirely.

        The merge is keyed to the ANNOTATION SET of the stream (`ANNOTATIONS_BY_STREAM`). It joins two
        runs of the SAME value separated by a SHORT run of a declared annotation value, and of no other
        value: a real sample inside the span WAS measured (see `_ANNOTATION_GAP_MAX`). A device that
        changes its marker changes that one declared constant. The values either side must match, so a
        genuine change of level is never merged over.
        Two same-valued runs of 150 separated by one differing sample are already three times the
        p99.99 of legitimate plateaus; this cannot manufacture a span out of real signal."""
        held = self._held.get(channel)
        if held is not None and self._gap.get(channel) is not None and held[0] == run[0]:
            # The held value RESUMED across a short interruption -> ONE span. `n` counts the whole
            # span INCLUDING the interrupting samples, because the span is what was not measured,
            # not a tally of samples at one value. `before` belongs to the START of the span, and the
            # branch below took it when the first interruption came.
            gap = self._gap.pop(channel)
            held[2] += gap[2] + run[2]
            held[4] = run[4]
            held[5] = run[5]  # the span inherits the last component's fate
            self._merges[channel] = self._merges.get(channel, 0) + 1
            return
        if (
            held is not None
            and channel not in self._gap
            and run[0] in self.annotations
            and run[2] <= _ANNOTATION_GAP_MAX
        ):
            # A short run of a DECLARED ANNOTATION value: hold it as a candidate interruption, pending
            # the next run. Anything else — including a short run of ordinary signal — is a real
            # measurement and is never merged over.
            if held[6] is None:
                # THE LAST MOMENT THE SAMPLES BEFORE THE SPAN ARE SURELY AT HAND. The held run is short
                # (it did not reach min_run), and the deque ends with its own samples, index 7, because
                # it takes no annotation value. A merge can make the span reportable later, and a long
                # second component has pushed those samples out of the deque by then (board #18904).
                held[6] = self._before_from_recent(channel, held[7])
            self._gap[channel] = run
            return
        if held is not None:
            # `run` is the run that followed the held span (an annotation run between them, if any, sat
            # in `_gap` and is excluded from windows) — so its values ARE the span's after-samples.
            seed = [] if run[0] in self.annotations else [run[0]] * min(run[2], BRACKET_WINDOW)
            self._emit(channel, held, closed=1, after_seed=seed)
            stale = self._gap.pop(channel, None)
            if stale is not None:
                # The held value did NOT resume, so that short run was ordinary signal, not a gap.
                # It is emitted as its own run — EVERY run must reach `_emit` exactly once, or the
                # run-length histogram and the warm-up counter both under-count. Measured: holding
                # it back instead left a zero-order-hold stream permanently `undecided`, because on
                # such a stream every run is short and half of them never arrived.
                self._emit(channel, stale, closed=1, after_seed=seed)
        self._held[channel] = run

    def _emit(self, channel: str, run: list, closed: int, after_seed=None) -> None:
        value, first_index, n, first_phone, last_phone, _eof, before, _own = run
        h = self._hist.setdefault(channel, {})
        h[n] = h.get(n, 0) + 1  # EVERY run, threshold or not — the shape needs all
        wh = self._whist.setdefault(channel, {})
        wh[n] = wh.get(n, 0) + 1  # …and the CURRENT window's share of it
        window = self._win.setdefault(channel, 0)
        self._warm[channel] = self._warm.get(channel, 0) + 1
        if self._warm[channel] >= HELD_WARMUP_RUNS:
            self._decide(channel, first_phone)  # closes this window; the row below belongs to it
        if n < self.min_run:
            return
        # dur_ms rides the HOST stamps the rows already carry (Clock Contract §7): the span is
        # measured on the recording's own axis, not against a wall clock read at write time.
        dur_ms = (last_phone - first_phone).total_seconds() * 1000.0
        # THE AFTER SIDE. A span is emitted from `_close_run` one run LATE — the merge pipeline holds it
        # until the run after it closes — so by now the samples following the span are exactly that
        # closing run's values (`after_seed`); annotation runs never reach here. If they already fill the
        # window the class is decided on the spot; otherwise the row is held with what is known and
        # `_note_sample` completes it. A span emitted from close() has no seed and no future: it is
        # flushed there as after=unavailable. Never written early with a guessed class.
        args = (channel, value, first_index, n, dur_ms, closed, "stuck", first_phone)
        seed = list(after_seed or [])
        after: list = seed[:BRACKET_WINDOW]
        row = [args, before or BRACKET_UNAVAILABLE, after, window]
        if len(after) >= BRACKET_WINDOW:
            self._write_bracketed(row, bracket_side(after))
        else:
            self._pending.setdefault(channel, []).append(row)

    def emit_run(
        self,
        stream: str,
        value,
        first_index: "int | str",  # a str is the ABSENT form: `_pub_index` could not read the base
        n: int,
        dur_ms: float,
        closed: int,
        rule: str,
        stamp: _dt.datetime | None = None,
        *,
        bracket: str = f"{BRACKET_UNAVAILABLE}/{BRACKET_UNAVAILABLE}",
        contact: str = CONTACT_NONE,
        window: int | None = None,
    ) -> None:
        """THE seam. Any detector that finds a span writes it through here — `constant-run` from this
        accumulator, `rail-run`/`held` from a back-check — so every span in the corpus lands in one
        file shape with the rule that found it named in its own column. A second writer would be a
        second shape to reconcile later."""
        if self._fh is None:
            return
        line = (
            f"{_phone_ts(stamp) if stamp is not None else ''};{stream};{value};{first_index};{n};"
            f"{dur_ms:.1f};{closed};{rule};{bracket};{contact}\n"
        )
        if n >= T_STUCK:
            # A `held` channel can still get STUCK, and the hold class must never hide that. The ring's
            # ACC repeats each sample 6-7 times BY DESIGN; 200 identical samples is 20 s of one triplet,
            # which is the failure, not the cadence. Measured over 3.16 M real samples: every
            # non-sentinel run >= 200 was the failure mode, and every one was the LAST run in its file —
            # so this is the single row least safe to suppress, and it is emitted unconditionally.
            self._fh.write(line)
        else:
            # Judged by the class of the WINDOW the run closed in. A row for a window already decided
            # (the after-side arrived late) is written or dropped by that window's verdict now; a row
            # for the open window waits for it. An external emitter (a back-check) names no window and
            # is judged by the class in force.
            k = self._wclass.get(stream, {}).get(window) if window is not None else self.klass.get(stream)
            if k is None:
                self._buf.setdefault(stream, {}).setdefault(-1 if window is None else window, []).append(line)
            elif k != "held":
                self._fh.write(line)
        self.runs += 1

    def _decide(self, channel: str, at: _dt.datetime | None = None) -> None:
        """Close ONE channel's current WINDOW: a near-delta on two ADJACENT run lengths is a hold. The
        window's class is recorded, its buffered rows are released or dropped by it, a transition line
        is written when it differs from the class in force, and the next window opens."""
        fh = self._fh
        assert fh is not None  # only reachable from feed(), which returns early on a closed handle
        hist = self._whist.get(channel, {})
        tot = sum(hist.values()) or 1
        best, share = 0, 0.0
        for ln in hist:
            sh = (hist.get(ln, 0) + hist.get(ln + 1, 0)) / tot
            if sh > share:
                best, share = ln, sh
        # `best >= HELD_MIN_RUN` is the load-bearing half and is a LOGICAL guard, not a tuned one: a run
        # of length 1 is a single sample, so it is not a repetition, so the stream is not a hold — no
        # matter how concentrated its run lengths are. Without it the most variable possible signal
        # scores share=1.000 and classifies `held`, which suppresses exactly the spans the sidecar exists
        # to record.
        # A SCHMITT BAND: a channel ENTERS `held` at HELD_TOP2_SHARE and LEAVES it only below the lower
        # HELD_EXIT_SHARE, so the ordinary jitter of a real hold's share around the entry threshold
        # cannot flip it; a genuine change to a varied signal drops the share far below both.
        threshold = HELD_EXIT_SHARE if self.klass.get(channel) == "held" else HELD_TOP2_SHARE
        measured = "held" if (best >= HELD_MIN_RUN and share >= threshold) else "variable"
        window = self._win.setdefault(channel, 0)
        mean = sum(k * v for k, v in hist.items()) / tot
        # HYSTERESIS: the window's MEASURED class becomes the class in force only once
        # HELD_CONFIRM_WINDOWS consecutive windows agree; the first decision takes force at once.
        cand, streak = self._streak.get(channel, (None, 0))
        streak = streak + 1 if cand == measured else 1
        self._streak[channel] = (measured, streak)
        in_force = self.klass.get(channel)
        if in_force is None or (measured != in_force and streak >= HELD_CONFIRM_WINDOWS):
            klass = measured
            if in_force is not None:
                self.transitions[channel] = self.transitions.get(channel, 0) + 1
            fh.write(
                f"# stream={self.stream} channel={channel} class={klass} "
                f"ratio={mean:.1f} top2={best},{best + 1} share={share:.3f} "
                f"decided_at={sum(self._hist.get(channel, {}).values())}runs window={window} "
                f"confirmed={streak} at={_phone_ts(at) if at is not None else ''}\n"
            )
        else:
            klass = in_force
        self._wclass.setdefault(channel, {})[window] = klass
        self.klass[channel] = klass
        buf = self._buf.get(channel, {}).pop(window, [])
        if klass == "held":
            # Its runs ARE the sampling cadence, not absence. Drop what the window buffered rather
            # than publishing spans that describe the device's clock.
            pass
        else:
            for line in buf:
                fh.write(line)
        self._whist[channel] = {}
        self._warm[channel] = 0
        self._win[channel] = window + 1

    def close(self) -> None:
        """Flush every still-open run with `closed=0` — a run cut short by the recording ending is a
        real span whose END is unknown, and dropping it would lose exactly the spans that ran to the
        end of a night."""
        if self._fh is None:
            return
        try:
            # An open run may still merge into a held span, so resolve the pipeline in order:
            # close the open run (which may extend a held span), then flush whatever is held.
            for channel, run in list(self._open.items()):
                run[5] = True  # this run was still accumulating at EOF
                self._close_run(channel, run)
            self._open.clear()
            for channel, stale in list(self._gap.items()):
                self._emit(channel, stale, closed=0 if stale[5] else 1)
            self._gap.clear()
            for channel, held in list(self._held.items()):
                # `closed` reports whether the SPAN reached EOF, not whether it happened to be in the
                # merge pipeline at teardown. A span followed by a different value genuinely ended
                # (closed=1) even though it was held back awaiting a possible merge; only a span
                # whose last component was still accumulating ran to EOF (closed=0). Measured as the
                # normal shape of this failure — both real hits are the last run in their file.
                self._emit(channel, held, closed=0 if held[5] else 1)
            self._held.clear()
            self._gap.clear()
            # Rows still waiting for their after-window: the recording ended first, so that side was
            # NOT examined — `unavailable`, never `flat`.
            for channel, pend in list(self._pending.items()):
                for row in pend:
                    self._write_bracketed(row, BRACKET_UNAVAILABLE)
            self._pending.clear()
            # A trailing PARTIAL window (fewer than HELD_WARMUP_RUNS runs since the last decision):
            # too little evidence to re-decide, so the class in force stands for it and its rows are
            # judged by that class. Named on the final line, whether or not it buffered a row.
            partial = {c for c in self._hist if c in self.klass and self._warm.get(c, 0)}
            for channel in list(self._buf) + [c for c in self._hist if c not in self.klass]:
                waiting: dict[int, list[str]] = self._buf.get(channel, {})
                if channel in self.klass:
                    for w in sorted(waiting):
                        rows = waiting.pop(w)
                        if self.klass[channel] != "held":
                            for line in rows:
                                self._fh.write(line)
                    continue
                # This channel never completed ONE window — fewer than HELD_WARMUP_RUNS runs in the
                # whole recording. RELEASE its buffer and mark it undecided. Suppressing would be the
                # worst possible default: a quiet night with a single long stuck run is exactly the
                # case that produces too few runs to classify, and it is the case the sidecar exists
                # for. On weak evidence, emit and say so; never withhold.
                self.klass[channel] = "undecided"
                self._fh.write(
                    f"# stream={self.stream} channel={channel} class=undecided "
                    f"decided_at={self._warm.get(channel, 0)}runs reason=too-few-runs\n"
                )
                for w in sorted(waiting):
                    for line in waiting.pop(w):
                        self._fh.write(line)
            # The whole-stream distribution per channel, so a verdict that no longer describes the
            # night is VISIBLE rather than silently stale — and how many windows and transitions it took.
            for channel, hist in self._hist.items():
                tot = sum(hist.values()) or 1
                mean = sum(k * v for k, v in hist.items()) / tot
                self._fh.write(
                    f"# final channel={channel} total_runs={tot} mean_run={mean:.2f} "
                    f"merges={self._merges.get(channel, 0)} "
                    f"examined={self._idx.get(channel, 0)} "
                    f"class={self.klass.get(channel, 'undecided')} "
                    f"windows={len(self._wclass.get(channel, {}))} "
                    f"transitions={self.transitions.get(channel, 0)} "
                    f"partial={1 if channel in partial else 0}\n"
                )
        except Exception:
            self.errors += 1
        # WHAT WAS EXAMINED, ALWAYS — the mechanism, not a comment.
        #
        # `runs=0` alone cannot distinguish "read 66,535 samples and found no qualifying span" from
        # "was never fed a sample". Those are the same bytes and opposite facts, and the second one
        # SHIPPED: `RUN_MIN_BY_STREAM` carried `acc`/`accraw`, so every ACC stream got a sidecar
        # reading `rule=stuck … runs=0` while `write_acc` never called `feed`. Writing the empty
        # file is the whole point — it means "looked" — and the version that could not tell the two
        # apart went out anyway. `examined` makes them different BYTES; a comment asserting the
        # distinction is not a mechanism for detecting its absence.
        #
        # 🔴 AND IT GETS ITS OWN ATTEMPT, after the channel finals and outside their `try`. It is
        # the line that says the file LOOKED, and it is the only place `errors` is published at all —
        # the counter lives in memory and the process exits. Riding the finals' `try`, one failed
        # channel line took the trailer with it, so the swallowed error and the whole examined count
        # vanished with it and the file read exactly like a sidecar that never ran (§∅). Written
        # second, it also REPORTS that failure: `errors` is incremented above, before this line
        # formats it.
        try:
            self._fh.write(
                f"# runs={self.runs} errors={self.errors} "
                f"examined={sum(self._idx.values())} channels={len(self._idx)}\n"
            )
        except Exception:
            self.errors += 1
        finally:
            try:
                self._fh.close()
            except Exception:
                self.errors += 1
            self._fh = None


class _CounterGapSidecar(_RunSidecar):
    """COUNTER_GAP_RULE: a raw-frame stream judged by its packet counter, in the `_RunSidecar` file shape.

    It writes the same columns to the same `<base>RUNS.txt` and runs its own detector (`count_step`), so
    none of the `stuck` rule's run state is built. `feed` is never called on it: a raw-frame stream has
    no decoded sample to feed."""

    def __init__(self, path: str, stream: str) -> None:  # the stuck rule's state is deliberately not built
        base, dot, ext = path.rpartition(".")
        self.path = f"{base}RUNS.{ext}" if dot else path + "RUNS"
        self.stream = stream
        self.runs = 0  # rows written
        self.errors = 0  # swallowed exceptions, named on the final line
        self.steps = 0  # counter steps examined
        self.unexamined = 0  # frames with no previous trusted counter to step from
        try:
            resumed = torn_tail.cut_torn_tail(self.path)  # the file's own lines decide
            self._fh = open(self.path, "a" if resumed else "w", buffering=1 << 16, newline="\n")
            if not resumed:
                basis = COUNTER_GAP_BASIS.get(stream, "packet-counter")
                self._fh.write(
                    f"# stream={stream} rule={COUNTER_GAP_RULE} modulus={COUNTER_MOD} basis={basis} "
                    f"value=previous-counter first_index=counter n_samples=absent-frames dur_ms=host-step\n"
                )
            if not resumed or torn_tail.header_absent(self.path):
                self._fh.write(self.HEADER + "\n")
        except OSError:
            self._fh = None  # a sidecar that cannot open must never stop the capture
            self.errors = 1  # the first and only swallowed error a sidecar that never opened can have

    def count_step(self, phone: _dt.datetime, prev: int | None, counter: int | None, dur_ms: float | None) -> None:
        """One frame's packet counter against the previous frame's (COUNTER_GAP_RULE).

        A step of +1 writes nothing. Any other step writes one row: the previous counter in `value`, this
        counter in `first_index`, the frames the step skipped in `n_samples`, and the host time between
        the two frames in `dur_ms`. The same counter twice is a REPEAT, written as `counter-repeat` with
        0 frames, because modulo 256 it would otherwise read as 255 frames lost. A frame with no trusted
        counter, or no previous one (the first frame, a resume), is counted in `unexamined` and judged
        never. O(1) per frame: this runs on the notify path."""
        if self._fh is None:
            return
        if prev is None or counter is None:
            self.unexamined += 1
            return
        self.steps += 1
        absent = (counter - prev - 1) % COUNTER_MOD
        if absent == 0:
            return
        rule = COUNTER_GAP_RULE
        if counter == prev:
            rule, absent = COUNTER_REPEAT_RULE, 0
        try:
            self._fh.write(
                f"{_phone_ts(phone)};{self.stream};{prev};{counter};{absent};"
                f"{'' if dur_ms is None else f'{dur_ms:.1f}'};1;{rule};"
                f"{BRACKET_UNAVAILABLE}/{BRACKET_UNAVAILABLE};{CONTACT_NONE}\n"
            )
            self.runs += 1  # counted once the row is on the file, as `_SeamSidecar` counts seams
        except Exception:  # noqa: BLE001 - an annotation must never end a recording
            self.errors += 1

    def close(self) -> None:
        """The final line says the file LOOKED: an empty gap file and one that never ran differ here."""
        if self._fh is None:
            return
        try:
            self._fh.write(
                f"# final rule={COUNTER_GAP_RULE} examined={self.steps} rows={self.runs} "
                f"unexamined={self.unexamined} errors={self.errors}\n"
            )
            self._fh.close()
        except Exception:  # noqa: BLE001 - closing an annotation cannot fail a night
            self.errors += 1
        finally:
            self._fh = None


class _ClockGapSidecar(_RunSidecar):
    """CLOCK_GAP_RULE: a stamped ~1 Hz stream judged by its own stamps, in the `_RunSidecar` file shape.

    It writes the same columns to the same `<base>RUNS.csv` and runs its own detector (`stamp_step`), so
    none of the `stuck` rule's run state is built. `feed` is never called on it: the table above measures
    why no value rule can read this stream.

    It judges the FILE a consumer opens, so it steps on landed rows only. A row the health object could
    not persist leaves a gap in the file, and `Spo2CsvWriter.rows_lost` is where that row is counted."""

    def __init__(
        self, path: str, stream: str, min_gap_s: int = CLOCK_GAP_MIN_S, seed_ms: "float | None" = None
    ) -> None:
        """`seed_ms` is the stamp of the last whole row of the data file, when a writer resumes it.

        The time between two links is the longest gap a night holds. Without the seed the first row of
        the new link had no row to step from, and that one gap was never written. The caller gives None
        for a new file and for a torn last row, and then the first step stays `unexamined`."""
        base, dot, ext = path.rpartition(".")
        self.path = f"{base}RUNS.{ext}" if dot else path + "RUNS"
        self.stream = stream
        self.min_gap_s = min_gap_s
        self.runs = 0  # rows written
        self.errors = 0  # swallowed exceptions, named on the final line
        self.steps = 0  # stamp steps examined
        self.unexamined = 0  # rows with no previous stamp to step from (the first row, a torn resume)
        self.backward = 0  # a stamp earlier than the one before it: never a gap, and never nothing
        self._prev_ms = seed_ms
        try:
            resumed = torn_tail.cut_torn_tail(self.path)  # the file's own lines decide
            self._fh = open(self.path, "a" if resumed else "w", buffering=1 << 16, newline="\n")
            if not resumed:
                self._fh.write(
                    f"# stream={stream} rule={CLOCK_GAP_RULE} min_gap_s={min_gap_s} period_s=1 "
                    f"value=previous-stamp-ms first_index=this-stamp-ms n_samples=absent-rows "
                    f"dur_ms=gap\n"
                )
            if not resumed or torn_tail.header_absent(self.path):
                self._fh.write(self.HEADER + "\n")
        except OSError:
            self._fh = None  # a sidecar that cannot open must never stop the capture
            self.errors = 1  # the first and only swallowed error a sidecar that never opened can have

    def stamp_step(self, phone: _dt.datetime) -> None:
        """One landed row's stamp against the previous landed row's (CLOCK_GAP_RULE).

        A step under `min_gap_s` writes nothing. A longer step writes one row: the previous stamp in
        `value`, this stamp in `first_index`, the rows the gap holds in `n_samples`, and the gap itself
        in `dur_ms`. A step BACKWARD is counted and never written — it is a clock correction rather than
        a dropout, and a negative gap would read as a measurement of absence that nothing observed.
        O(1) per row: this runs on the notify path."""
        if self._fh is None:
            return
        now_ms = _phone_ms(phone)
        prev, self._prev_ms = self._prev_ms, now_ms
        if prev is None:
            self.unexamined += 1
            return
        gap_ms = now_ms - prev
        if gap_ms < 0:
            self.backward += 1
            return
        self.steps += 1
        if gap_ms < self.min_gap_s * 1000.0:
            return
        absent = int(gap_ms // 1000.0) - 1  # whole periods the gap holds, at the 1 Hz the header names
        try:
            self._fh.write(
                f"{_phone_ts(phone)};{self.stream};{prev:.0f};{now_ms:.0f};{absent};"
                f"{gap_ms:.1f};1;{CLOCK_GAP_RULE};"
                f"{BRACKET_UNAVAILABLE}/{BRACKET_UNAVAILABLE};{CONTACT_NONE}\n"
            )
            self.runs += 1  # counted once the row is on the file, as `_CounterGapSidecar` counts rows
        except Exception:  # noqa: BLE001 - an annotation must never end a recording
            self.errors += 1

    def close(self) -> None:
        """The final line says the file LOOKED: an empty gap file and one that never ran differ here."""
        if self._fh is None:
            return
        try:
            self._fh.write(
                f"# final rule={CLOCK_GAP_RULE} examined={self.steps} rows={self.runs} "
                f"unexamined={self.unexamined} backward={self.backward} errors={self.errors}\n"
            )
            self._fh.close()
        except Exception:  # noqa: BLE001 - closing an annotation cannot fail a night
            self.errors += 1
        finally:
            self._fh = None


class StreamWriter:
    """One open file in a fixed vendor layout. Append rows as samples arrive; flush periodically."""

    # PSL-compatible headers, keyed by stream. `;`-separated, exactly as Polar Sensor Logger exports.
    HEADERS = {
        "ecg": "Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]",
        "acc": "Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]",
        # THE O2RING'S 3-AXIS ACC (cmd 0x14), its own stream key for the reason `ppg1`/`ppg2w` have
        # theirs: the column set IS the contract a reader resolves units from, and these are RAW COUNTS.
        # Polar publishes a scale so `acc` can honestly say mg; the ring's vendor publishes none, and
        # nothing here has been calibrated against a known g. Writing these rows under the `acc` header
        # would put a FABRICATED UNIT into the file — a reader would multiply counts as if they were
        # milli-g and get an answer wrong by whatever the true scale is. `raw` is the honest column, and
        # it can be renamed to mg the day a six-orientation calibration measures the factor.
        # `sensor timestamp [ns]` is written as 0 DELIBERATELY: the ring exposes no device clock on this
        # opcode, exactly as on 0x05. A zero column reads as "no device timebase"; a plausible number
        # would read as a measurement that never happened.
        "accraw": "Phone timestamp;sensor timestamp [ns];X [raw];Y [raw];Z [raw]",
        "ppg": "Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient",
        # SINGLE-optical-column PPG — the O2Ring finger site (PPGDEX-O2RING-FINGER-SITE §3). Its own
        # stream key rather than a variant of "ppg", so the header and the row shape cannot drift
        # apart: PpgDex resolves the layout by COUNTING the named optical columns, and a 3-column
        # header over 1-column rows would resolve to the wrist path and read the ns column as light.
        "ppg1": "Phone timestamp;sensor timestamp [ns];channel 0",
        # RAW DUAL-WAVELENGTH from the O2Ring's cmd=0x05 buffer. Its own stream key, for the same reason
        # `ppg1` is: the column set IS the contract a reader resolves the layout from, and a two-channel
        # optical stream must not be mistakable for the Verity's 3-LED `ppg` or the ring's 1-column
        # `ppg1`. Named `ir`/`red` rather than `channel 0/1` deliberately — these are two WAVELENGTHS,
        # not two LEDs of one wavelength, and the ratio between them is the whole reason to record them.
        "ppg2w": "Phone timestamp;sensor timestamp [ns];channel 0;channel 1;motion",
        # THE RING'S SINGLE-CHANNEL LOSSLESS PLETH (cmd 0x03). `beat` is a FLAG column, not a sample:
        # 156 is an inserted beat marker on this device, but measured 2026-09-06 it is NOT the
        # rate-inflating insertion it is on 0x05 (0.534/s against 62 bpm, and subtracting it moves the
        # rate away from the 125.000 ADC). So the row is written as it arrived and the flag says what
        # it is — a consumer that wants beats reads the column, one that wants the waveform ignores it,
        # and neither has to guess which 156s were real samples. `sensor timestamp [ns]` is 0 for the
        # same reason as accraw/ppg2w: this opcode exposes no device clock, and a plausible number
        # would read as a measurement that never happened.
        "pletha": "Phone timestamp;sensor timestamp [ns];sample;beat",
        # PSL splits HR and RR into TWO files (verified against the real corpus). _HR.txt is HR-only —
        # the HRV/Breathing columns exist in the header but PSL leaves them empty — and the per-beat RR
        # intervals go to a sibling _RR.txt. Matching this lets ONE parser read Vigil and genuine Polar
        # Sensor Logger captures: PulseDex.parseRRInput and ECGDex's `_RR` routing both expect a _RR.txt.
        "hr": "Phone timestamp;HR [bpm];HRV [ms];Breathing interval [rpm];",
        # THE MUSE ATHENA RAW FRAME: one row per notification of the data characteristic, VERBATIM as
        # hex. Nothing is decoded at capture (MUSE-ATHENA-PROTOCOL brief): `counter` is the frame's own
        # packet counter (blank when the frame header does not hold), `bytes` its length, and the
        # device clock is the first record's tick unwrapped at 2^28 ns (`muse_athena.TickClock`).
        "muse": "Phone timestamp;sensor timestamp [ns];counter;bytes;hex",
        # THE HEADBAND'S MOTION STREAM — six channels in WIRE ORDER, in RAW COUNTS. Its own stream key
        # for the reason `accraw` has one: the column set IS the contract a reader resolves units from.
        # No column says X, Y or Z. Brief §2.6 measured the first three fields as an accelerometer at
        # 16 384 counts per g, and brief §4 holds "units and scales of every field" open and asks for a
        # second capture before the recorder relies on §2. An axis name in a header is not a reading a
        # later measurement can correct: §∅ holds captured bytes immutable, so the inference goes to
        # the sidecar beside the file, dated, and the columns keep their wire numbers.
        "musemotion": "Phone timestamp;sensor timestamp [ns];" + ";".join(f"{c} [raw]" for c in _muse.MOTION_LABELS),
        "rr": "Phone timestamp;RR-interval [ms]",
        "gyro": "Phone timestamp;sensor timestamp [ns];X [dps];Y [dps];Z [dps]",
        "mag": "Phone timestamp;sensor timestamp [ns];X [G];Y [G];Z [G]",
        # PPI was the ONE stream of the eight whose header did not match a real PSL export, verified
        # against all 107 `_PPI.txt` files in the Polar Sensor Logger corpus (one distinct header, no
        # variants). It carried an extra `sensor timestamp [ns]` column and put HR THIRD where PSL puts
        # it LAST, so a consumer reading PSL's layout took column 1 — our device clock — as the interval.
        # Every such value is rejected by an interval sanity band, so a live stream read as ZERO usable
        # beats: 21 871 real rows on the box on 2026-08-04 would have counted as none. That is the exact
        # shape of "the Verity's PPI is dead", which is the conclusion this layout would have manufactured.
        "ppi": "Phone Data RX timestamp;PP-interval [ms];error estimate [ms];blocker;contact;contact;hr [bpm]",
    }

    def __init__(
        self,
        path: str,
        stream: str,
        flush_interval: float = FLUSH_INTERVAL_S,
        fsync: bool = True,
        timebase: str | None = None,
        contact: "ContactLedger | None" = None,
        device_axis: "str | None" = None,
    ):
        self.path = path
        self._health = _FlushHealth(path)
        self.stream = stream
        # CAPTURE-FILESET-RESUME §2/§3: when the path already exists with a valid tail, APPEND instead
        # of truncating — a reconnect inside the resume window reuses the set. `resuming` is decided
        # here, once, so every branch below (headers, timebase comment, the HR sibling) keys off the
        # same fact. A torn tail (no trailing newline — the write the crash interrupted) is truncated
        # back to the last complete line BEFORE opening in append mode: appending after a torn row
        # would fuse two rows into an unparseable one (§3.5).
        self.resumed = torn_tail.cut_torn_tail(path)
        self._fh = open(path, "a" if self.resumed else "w", buffering=1 << 20, newline="\n")
        # O2RING-ADAPTIVE-TIMEBASE Stage 3b: stamp the per-capture RATE decision into the O2Ring optical
        # files as a `# timebase=…` comment BEFORE the header — the same header-comment shape
        # LinkLogWriter uses for `# adapter=`. It travels WITH the data, so a reader gets it (PpgDex's
        # parsePPG pre-scan) without a sidecar; a `#` line fails every consumer's row filter, so it is
        # inert to parsing. Absent ⇒ a reader defaults to device-crystal.
        #
        # The gate is BY DEVICE, not by stream name. The decision is about the O2RING's crystal-vs-host
        # rate: meaningless for a Verity `ppg` or an ECG stream, and meaningful for EVERY O2Ring optical
        # stream. `ppg2w` (the raw dual-wavelength cmd-0x05 stream) is the same ring on the same host
        # clock and was omitted — measured on the box 2026-08-15, 20 of 216 `_PPG.txt` carried the stamp
        # (all post-deploy) against 0 of 40 `_PPG2W.txt`, including a `_PPG2W.txt` from the SAME capture
        # session as a stamped `_PPG.txt`. Latent rather than live, since nothing parses `ppg2w` yet —
        # which is why it was worth fixing now rather than later: the recordings accumulate, and a
        # timebase that was never written cannot be recovered afterwards.
        if not self.resumed:
            if stream in ("ppg1", "ppg2w") and timebase:
                self._fh.write(f"# timebase={timebase}\n")
        if not self.resumed or torn_tail.header_absent(path):
            self._fh.write(self.HEADERS[stream] + "\n")
        # The HR writer owns a sibling _RR.txt (PSL layout — see the "hr"/"rr" header note). rsplit replaces
        # only the LAST "_HR." so a device name never triggers it. `rr` never opens its own StreamWriter —
        # it exists solely as this sibling of `hr`.
        self._rr_fh = None
        self._rr_path: str | None = None
        self._rr_health: _FlushHealth | None = None
        if stream == "hr":
            rr_path = "_RR.".join(path.rsplit("_HR.", 1))
            if rr_path == path:  # path lacks the "_HR." token — never collide with it
                base, dot, ext = path.rpartition(".")
                rr_path = f"{base}_RR.{ext}" if dot else path + "_RR"
            _rr_resume = self.resumed and torn_tail.cut_torn_tail(rr_path)
            self._rr_fh = open(rr_path, "a" if _rr_resume else "w", buffering=1 << 20, newline="\n")
            if not _rr_resume:
                self._rr_fh.write(self.HEADERS["rr"] + "\n")
            self._rr_path = rr_path  # remembered so `paths`/`discard` can see it
            # The RR file has its OWN barrier state. With the one of the HR file, each request found the
            # HR barrier outstanding and returned, so the RR file never had a barrier at all.
            self._rr_health = _FlushHealth(rr_path)
        self._n = 0
        # THE HOST ARRIVAL STAMP OF THE FIRST ROW THIS WRITER LANDED — what dates the artifact. `None`
        # until a row lands, and it stays `None` for a file that only ever got a header: the session
        # start is a different quantity, and standing in for this one dated files to the wrong hour
        # (residue `2026-10-26-the-acquisition-envelope-dates-an-artifact-by-the-session-start`).
        self._first_row_ms: float | None = None
        self._first_ns: int | None = None  # per-file anchor for the relative `timestamp [ms]` column
        # True when a RESUMED ECG file's original anchor could not be read back (below). The column is then
        # written EMPTY for the rest of the file rather than restarted at 0.0 — see `_rel_ms`.
        self._rel_anchor_lost = False
        # §3.2 (no re-anchor): on a resumed ECG file the relative `timestamp [ms]` column must keep the
        # ORIGINAL anchor — left to its lazy init it would restart at 0.0 mid-file, and ECGDex's headless
        # parser infers fs from this column's STEP, so one reset fabricates a step the size of the whole
        # recording. Recover the anchor from the file's own first data row (col 1, sensor ns).
        if self.resumed and stream == "ecg":
            try:
                with open(path, "r", newline="\n") as _r:
                    for _ln in _r:
                        if _ln.startswith("#"):
                            continue
                        _c = _ln.split(";")  # the header has no number in column 1, so it is no anchor
                        if len(_c) > 1 and _c[1].strip().removeprefix("-").isdigit():
                            self._first_ns = int(_c[1])
                            break
            except OSError:
                # ∅ ABSENCE-SURVEY 69af7d0ae895: this was `pass` → lazy init, which RESTARTED the relative
                # column at 0.0 mid-file — a discontinuity written as if it were the file's own axis, and
                # ECGDex's coverage reads that column's first and last values. The anchor is unknown, so the
                # column is left EMPTY from here on (ECGDex skips a non-finite `[ms]`; nightqc never reads it
                # as a waveform), the device-clock `sensor timestamp [ns]` column still carries the timing,
                # and the recording continues — never a crash.
                self._rel_anchor_lost = True
                _log.warning("ECG resume: %s could not be read back, so its relative ms column is left empty", path)
        # The constant-run sidecar, for optical streams only. Built LAST among the file handles so a
        # failure here cannot leave the sample file half-open; `_RunSidecar` swallows its own OSError
        # for the same reason — the recording must not fail because a note about it could not.
        # The sidecar's channel labels ARE this stream's header columns, so a run row can never name
        # a column the data file does not have.
        self._axis_labels = tuple(self.HEADERS[stream].split(";")[2:5]) if stream in self.HEADERS else ()
        self._runs: _RunSidecar | None = None
        if stream in RUN_MIN_BY_STREAM:
            self._runs = _RunSidecar(
                path,
                stream,
                RUN_MIN_BY_STREAM[stream],
                annotations=ANNOTATIONS_BY_STREAM.get(stream, frozenset()),
                contact=contact,
            )
        elif stream in COUNTER_GAP_STREAMS:
            self._runs = _CounterGapSidecar(path, stream)
        self._prev_counter: int | None = None  # counter-gap streams: the last frame's counter
        self._record_open = False  # motion stream: this record has not stepped the counter sidecar yet
        self._gravity_noted = False  # the motion stream notes its gravity reading ONCE per session
        self._prev_phone: _dt.datetime | None = None
        # §1.4: seams are emitted where the clocks ARRIVE. Every device-clocked writer already
        # receives `phone` and `sensor_ns` taken at the notification, so recording here costs no
        # timing quality — the stamps are passed in, not re-taken.
        # CAPTURE-FILESET-RESUME §3.2 says a resumed writer continues on the same axis; the seam
        # sidecar must inherit that, or the reconnect interval — the only one a seam can occupy — is
        # the one interval it never judges (see `_SeamSidecar.__init__`). The tail read is bounded so
        # resume stays O(1) in file size; only the last COMPLETE data row is used.
        self._seams = _SeamSidecar(
            path,
            stream,
            seed=_last_row_clocks(path) if self.resumed else None,
            first_ns=self._first_ns,
            device_axis=device_axis,
        )
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()
        self._counted = True  # last: only a writer that fully opened is an open writer
        _writer_opened(self.path, id(self))

    # `timestamp [ms]` in a real PSL export is RELATIVE to the recording's first sample and FRACTIONAL:
    #   0.0, 7.692288, 15.384576, …  (= (sensor_ns - first_sensor_ns)/1e6, verified against a real H10
    #   export). ECGDex's headless parseECGText infers fs from this column's STEP, so it must NOT be
    #   rounded to integer ms (7.692→7/8 makes the parser read 143/125 Hz instead of 130) and must NOT be
    #   the absolute device-clock ms. Emit fractional, relative, trailing-zeros stripped → "0.0" first row.
    def _rel_ms(self, sensor_ns: int | None) -> str:
        if self._rel_anchor_lost:
            return ""  # the resumed file's anchor is unknown: absent, never a restarted 0.0
        if sensor_ns is None:
            return ""  # no device stamp on this row, and it must not become the anchor of the file
        if self._first_ns is None:
            self._first_ns = sensor_ns
        v = (sensor_ns - self._first_ns) / 1e6
        s = f"{v:.6f}".rstrip("0").rstrip(".")
        return s + ".0" if "." not in s else s  # "0" -> "0.0", "30.769280" -> "30.76928"

    # --- per-stream row appenders -------------------------------------------------------------
    # `phone` = host arrival datetime (local); `sensor_ns` = Polar device-clock ns of the sample
    # (monotonic, arbitrary epoch — carried verbatim as the secondary column, NOT ns-since-2000).
    # `t_ms` is accepted for call-site compatibility but the emitted ms column is derived from
    # `sensor_ns` via `_rel_ms` so it exactly matches PSL's relative/fractional semantics.

    def write_ecg(self, phone: _dt.datetime, sensor_ns: int | None, t_ms: float, uv: int) -> None:
        self._seams.feed(phone, sensor_ns)
        # THE FEED IS THE HALF THAT IS EASY TO FORGET, and forgetting it has shipped here before: a
        # stream with a `RUN_MIN_BY_STREAM` key but no `feed` call writes a sidecar reading `runs=0
        # examined=0`, which is indistinguishable from "looked and found nothing" (see the `examined`
        # counter in `_RunSidecar.close`). The channel label is this stream's own value column, so a
        # run row can never name a column the data file does not have.
        #
        # IT FOLLOWS THE ROW, and only a landed row is fed: the sidecar describes the FILE.
        landed = self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{self._rel_ms(sensor_ns)};{uv}\n", phone)
        if landed and self._runs is not None:
            self._runs.feed("ecg [uV]", uv, phone)

    def write_acc(self, phone: _dt.datetime, sensor_ns: int | None, t_ms: float, x: int, y: int, z: int) -> None:
        # ACC carries the SAME two clocks the other PMD streams do, and this row emits both of them.
        # The seam feed was absent here alone, which reads as "this stream has no seams" rather than
        # "nobody looked" — the §∅ distinction `SEAM_FED_WRITERS` exists to keep. The ring's raw ACC
        # hands `None`, and `feed` returns at its first line for that sample.
        self._seams.feed(phone, sensor_ns)
        landed = self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{x};{y};{z}\n", phone)
        # ACC feeds the run sidecar like the optical streams do. It was CREATING a sidecar and never
        # feeding it — `RUN_MIN_BY_STREAM` carries `acc`/`accraw`, so the file existed, said
        # "rule=stuck … runs=0" and had looked at nothing. An honest-empty file and a file that never
        # ran are the same bytes; the whole point of writing the empty one is that it means "looked".
        # The ring's ACC is also the case the hold classifier exists for, and it can only classify a
        # stream it is fed. A refused row is fed to nothing: three axes of a sample that is in no file.
        if landed and self._runs is not None:
            for _lbl, _v in zip(self._axis_labels, (x, y, z)):
                self._runs.feed(_lbl, _v, phone)

    def write_pletha(self, phone: _dt.datetime, sensor_ns: int | None, sample: int, beat: int) -> None:
        """One raw single-channel optical sample (O2Ring cmd=0x03), with the beat-marker flag.

        Its own method rather than a branch in `write_ppg2w` for the reason that one is separate from
        `write_ppg`: the column set IS the contract a reader resolves the layout from, and a
        two-column-plus-flag row is neither of the others."""
        self._seams.feed(phone, sensor_ns)
        landed = self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{sample};{beat}\n", phone)
        # The SAMPLE column feeds the run sidecar, like every other optical column. `beat` does not:
        # it is a FLAG in its own column, so a held waveform needs no marker merge here, and a run of
        # a 0/1 flag is not an absence of signal. The label names the column of THIS file's own header,
        # so the sidecar cannot describe a layout the file does not have. Only a row that LANDED feeds
        # it: a refused row is in no file, so a span over it would describe samples nobody can read.
        if landed and self._runs is not None:
            self._runs.feed("sample", sample, phone)

    def write_ppg2w(self, phone: _dt.datetime, sensor_ns: int | None, ch0: int, ch1: int, motion: int) -> None:
        """One raw dual-wavelength sample (O2Ring cmd=0x05).

        A SEPARATE method rather than a branch inside `write_ppg`, because that function selects its
        layout by COUNTING optical columns — one means the ring's single reflectance path, three means
        the Verity. A two-wavelength row is neither, and squeezing it through the count would make the
        header and the row shape drift apart, which is the exact failure `ppg1` exists to prevent."""
        self._seams.feed(phone, sensor_ns)
        landed = self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{ch0};{ch1};{motion}\n", phone)
        if landed and self._runs is not None:  # both optical channels; `motion` is not an optical wave
            self._runs.feed("channel 0", ch0, phone)
            self._runs.feed("channel 1", ch1, phone)

    def write_ppg(
        self, phone: _dt.datetime, sensor_ns: int | None, t_ms: float, ch: Iterable[int], ambient: int
    ) -> None:
        self._seams.feed(phone, sensor_ns)
        # ONE optical column stays ONE column (PPGDEX-O2RING-FINGER-SITE §3/§7). The O2Ring streams a
        # single reflectance path; this used to be fanned across ppg0/1/2 so it could ride the 3-LED
        # Polar layout, which made PpgDex's consensus vote report a structurally-guaranteed
        # ledAgreementPct 100 at `measured` tier — a fabricated quality claim (ENGINE-VERIFICATION §1.3).
        # PpgDex now parses a genuine 1-column file and tags it site:'finger', so the honest shape is
        # writable. No ambient column either: the ring AC-couples on-device, so a committed 0 would be
        # a fabricated reading rather than a measurement.
        # (The runtime degenerate-channel guard in ppgdex-dsp.js stays as defence-in-depth for any
        # already-captured replicated file, and for a future device that replicates.)
        cols = list(ch)
        if len(cols) == 1:
            landed = self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{cols[0]}\n", phone)
        else:
            c0, c1, c2 = cols[:3]
            landed = self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{c0};{c1};{c2};{ambient}\n", phone)
        # Run tracking follows the SAME column count the row above wrote, so the sidecar can never
        # describe a layout the file does not have. `ambient` is excluded: it is not an optical wave,
        # and a held ambient reading is not the absence this rule is looking for. A row the disk
        # refused is not tracked at all, for the same reason: no column of it reached the file.
        if landed and self._runs is not None:
            for _i, _v in enumerate(cols[:1] if len(cols) == 1 else cols[:3]):
                self._runs.feed(f"channel {_i}", _v, phone)

    # GYRO/MAG arrive SCALED to physical units (dps / gauss) — polar_pmd.axis_scale turns the device's
    # raw int16 into a float, so these two cannot use the integer formatting ACC keeps. `:.6g` holds the
    # full significance of a 16-bit sample (gyro 0.061 dps/LSB, mag 0.0015 G/LSB) without printing the
    # binary-fraction tail of the multiply.
    def write_gyro(self, phone: _dt.datetime, sensor_ns: int | None, t_ms: float, x: float, y: float, z: float) -> None:
        self._seams.feed(phone, sensor_ns)
        self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{x:.6g};{y:.6g};{z:.6g}\n", phone)

    def write_mag(self, phone: _dt.datetime, sensor_ns: int | None, t_ms: float, x: float, y: float, z: float) -> None:
        self._seams.feed(phone, sensor_ns)
        self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{x:.6g};{y:.6g};{z:.6g}\n", phone)

    def write_muse(self, phone: _dt.datetime, sensor_ns: int | None, counter: int | None, payload: bytes) -> None:
        """One raw notification, written as it arrived. The device clock goes to the seam sidecar and the
        packet counter to the counter-gap sidecar; the frame itself is never changed. A frame with no
        trusted counter breaks the chain, so the next step is unexamined rather than read across it."""
        self._seams.feed(phone, sensor_ns)
        landed = self._row(
            f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{'' if counter is None else counter};"
            f"{len(payload)};{payload.hex()}\n",
            phone,
        )
        # 🔴 THE STEP IS TAKEN ON THE FILE, never on the notification. A frame the disk refused is
        # ABSENT FROM THE FILE, so the chain does not advance over it: the next frame that lands steps
        # from the last one a reader can find, and its row reports the hole the file really has.
        # Stepping over a lost frame would write a clean +1 across that hole instead (§∅).
        if not landed:
            return
        runs = cast(_CounterGapSidecar, self._runs)  # a `muse` StreamWriter always builds its counter-gap sidecar
        dur_ms = None if self._prev_phone is None else (phone - self._prev_phone).total_seconds() * 1000.0
        runs.count_step(phone, self._prev_counter, counter, dur_ms)
        self._prev_counter, self._prev_phone = counter, phone

    def write_muse_motion(
        self, phone: _dt.datetime, sensor_ns: int | None, index: int | None, values, first: bool = True
    ) -> None:
        """One decoded motion sample: six channels in WIRE ORDER, in raw counts, with BOTH clocks.

        `index` is the record's per-tag index (brief §2.3), which the counter-gap sidecar steps on: a
        step that is not +1 is a gap, and the gap is written there rather than as a zero sample (§∅).
        `first` marks the first sample of a record. The index counts RECORDS and every sample of one
        record carries it, so the sidecar steps ONE time per record, at its first sample that lands. A
        step per sample wrote a false `counter-repeat` row for two samples of each three (board #18902).
        A sample too short for a column leaves that column EMPTY — a zero is a legal accelerometer
        reading, so it can never stand for a field the decoder did not produce.

        The gravity reading goes to the sidecar, ONCE, at the first sample of the session. It says
        what the first field triple measured at one instant; it is not a verdict on the night, and it
        never gates the recording. The axes are therefore FOUND by gravity and NAMED nowhere."""
        if first:
            self._record_open = True
        self._seams.feed(phone, sensor_ns)
        cols = ["" if i >= len(values) else str(values[i]) for i in range(len(_muse.MOTION_LABELS))]
        landed = self._row(f"{_phone_ts(phone)};{_ns_col(sensor_ns)};{';'.join(cols)}\n", phone)
        # 🔴 BOTH ANNOTATIONS BELOW DESCRIBE A ROW OF THE FILE, so a row the disk refused gets
        # neither. The chain does not step over it (see `write_muse`), and `scope=first-sample` keeps
        # naming the first sample a reader can find — a gravity reading of a row that is in no file
        # could never be checked against the row it claims to measure (§∅).
        if not landed:
            return
        runs = cast(_CounterGapSidecar, self._runs)  # a `musemotion` writer always builds one
        if self._record_open:
            self._record_open = False
            dur_ms = None if self._prev_phone is None else (phone - self._prev_phone).total_seconds() * 1000.0
            runs.count_step(phone, self._prev_counter, index, dur_ms)
            self._prev_counter, self._prev_phone = index, phone
        if not self._gravity_noted:
            self._gravity_noted = True
            norm = _muse.accel_norm_g(tuple(values))
            ok = _muse.accel_reads_as_gravity(tuple(values))
            runs.note(
                f"motion-gravity at={_phone_ts(phone)} fields=1-{_muse.MOTION_ACCEL_FIELDS} "
                f"norm_g={'' if norm is None else f'{norm:.4f}'} "
                f"within_tol={'' if ok is None else int(ok)} tol_g={_muse.MOTION_GRAVITY_TOL_G} "
                f"counts_per_g={_muse.MOTION_ACCEL_COUNTS_PER_G:.0f} scope=first-sample basis=brief-2.6"
            )

    def write_ppi(
        self, phone: _dt.datetime, sensor_ns: int | None, hr: int, pp_ms: int, err_ms: int, flags: int
    ) -> None:
        # One row per beat, in PSL's PPI column ORDER: interval FIRST, hr LAST, and NO device-clock column.
        # `sensor_ns` is accepted for call-site compatibility and deliberately not emitted — PPI frames
        # carry no usable device clock, which is what nightqc.file_span_sec already assumes when it says
        # "HR/RR/PPI carry no device clock".
        #
        # ⚠️ THE LIVE PATH NOW HANDS `None`, and a literal zero was the §∅ defect. `polar_pmd` reads the
        # PPI frame's timestamp field, which the PMD spec fixes at 0 for this measurement, so the call
        # site used to pass a stamp of zero and the sidecar opened on it. `feed` treats only `None` as
        # absence, so every PPI dropout past the bound wrote a row claiming a clock seam. Measured over
        # the box archive, 2026-11-06: 18 of the 55 recorded seam rows are PPI, every one at idx 1, each
        # `device_step_ms` within 1 us of zero against host gaps of 61 s to 145 s. Their `host_offset_ms`
        # reads the full host epoch, which is what a device stamp of zero looks like, while the same
        # nights' ECG rows read 946684800xxx, the real ns-since-2000 offset. `write_hr` closed the
        # identical defect at 875bb6954cdb. The feed STAYS: a later opcode carrying a clock reaches it,
        # and dropping it would hide the wiring from `SEAM_FED_WRITERS`.
        self._seams.feed(phone, sensor_ns)
        self._row(
            f"{_phone_ts(phone)};{pp_ms};{err_ms};{flags & 1};{(flags >> 1) & 1};{(flags >> 2) & 1};{hr}\n", phone
        )

    def write_hr(self, phone: _dt.datetime, sensor_ns: int | None, bpm: int, rr_ms: Iterable[int]) -> None:
        # FED EVEN THOUGH THE ROW DROPS sensor_ns. PSL's _HR/_RR carry only the phone timestamp, but
        # the device clock still ARRIVES here, so a seam is detectable even where it is not written.
        # Skipping it because the column is absent would confuse 'not recorded' with 'not observed'.
        self._seams.feed(phone, sensor_ns)
        # PSL layout: ONE HR row per notification in _HR.txt (HR only; HRV/Breathing left empty), and one
        # row per RR interval in the sibling _RR.txt (real intervals only — no blank rows). `sensor_ns` is
        # accepted for call-site compatibility but PSL's _HR/_RR carry only the phone timestamp.
        #
        # ⚠️ A 0 bpm IS THE SIG "no valid measurement" SENTINEL, NOT A RATE. The Heart Rate Measurement
        # characteristic (0x2A37) reports 0 when the sensor has no lock; writing it into a column headed
        # `HR [bpm]` publishes a heart rate of zero, which is physiologically impossible. Measured
        # 2026-09-04 on one night: 49/26086 rows on the H10 and 420/36533 on the Verity.
        #
        # THE FORMAT THIS FILE CLAIMS PARITY WITH NEVER DOES IT: 0 zero-bpm rows across 83 647 rows of
        # four genuine Polar Sensor Logger H10 exports (`uploads/Polar_H10_*_HR.txt`). So this was our
        # divergence from PSL, not a vendor convention being mirrored.
        #
        # SKIP THE ROW rather than blanking the column. `Number('')` is 0 in JavaScript, so an empty
        # field hands the sentinel straight back to any future reader that does not range-check — a
        # trap that looks like a fix. A row that does not exist cannot be misread by anyone. Both
        # current consumers happen to guard (`ecgdex-dsp` rejects hr < 20, `sigma-no-reference-analysis`
        # requires hr >= HR_MIN), which is precisely why this stayed invisible: the file was wrong and
        # every reader defended itself.
        if bpm:
            self._row(f"{_phone_ts(phone)};{bpm}\n", phone)
        # RR IS INDEPENDENT OF THE HR SENTINEL and must survive it — one notification can carry valid
        # intervals while the rate byte reads 0, and those intervals are the HRV substrate.
        if self._rr_fh is not None:
            ts = _phone_ts(phone)
            for rr in rr_ms:
                self._health.put(self._rr_fh, f"{ts};{rr}\n")
        # UNCONDITIONAL, because `_bump` is now conditional. Flush cadence used to ride the HR bump, so
        # a stretch of no-lock notifications would otherwise park written RR rows behind a bump that
        # never comes. `rows` stays an honest count of rows actually written; flushing is time-based
        # and cheap to ask about.
        self._maybe_flush()

    def note_pmd(self, **kw) -> None:
        """Record what this stream was negotiated at. Delegates to the seam sidecar, which is where a
        device-clock fact belongs and which owns the `#` format — see `_SeamSidecar.note_pmd` for why
        it cannot go into the stream file. Public so the caller states its intent ("tell the writer
        the rate") instead of reaching through to a private attribute."""
        self._seams.note_pmd(**kw)

    def _row(self, text: str, phone: _dt.datetime) -> bool:
        """One sample row: counted in `rows` ONLY if it was actually written (a lost row is counted in
        `rows_lost` by the health object instead), flush cadence checked either way.

        `phone` is THIS row's host arrival stamp, and it is required rather than defaulted for the
        same reason `first_row_ms` exists: a new stream that forgot to pass it would leave its
        artifact undated, with no symptom anywhere. It is read only on the first row that LANDS — a
        row the health object could not persist is not an arrival, so a file whose opening rows were
        all lost is dated by the first one that reached the disk.

        🔴 RETURNS WHETHER THE ROW LANDED, and every caller that annotates the row reads it. The
        result used to be discarded, so a row the disk refused still reached the run sidecar and the
        counter-gap sidecar: a span or a clean counter step over a sample that is in NO file, which is
        a manufactured reading of a stream nobody can go back and check (§∅). The seam feeds stay
        unconditional on purpose — see `write_hr`, which feeds a device clock the row never carries,
        because 'not recorded' and 'not observed' are different facts."""
        landed = self._health.put(self._fh, text)
        if landed:
            self._n += 1
            if self._first_row_ms is None:
                self._first_row_ms = _phone_ms(phone)
        self._maybe_flush()
        return landed

    def _maybe_flush(self) -> None:
        now = _time.monotonic()
        if now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    def flush(self) -> None:
        """Force the buffered tail to the OS (flush) and to disk (fsync) — bounds crash/power-loss loss."""
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
            if self._rr_fh is not None:
                self._rr_fh.flush()
                if self._fsync and self._rr_health is not None:
                    self._rr_health.fsync(self._rr_fh)
        except Exception as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    @property
    def rows(self) -> int:
        return self._n

    @property
    def first_row_ms(self) -> float | None:
        """When this artifact's first LANDED row arrived, as floating wall-clock ms — or `None`.

        This is what dates the file. The session start is not: a stream can begin minutes or hours
        after the session does, and over the host-written corpus the two disagreed by up to 18.71 h.
        `None` is the honest answer for a file that holds no row, and a caller must never substitute
        the session start for it (§∅)."""
        return self._first_row_ms

    @property
    def paths(self) -> list[str]:
        """EVERY file this writer owns. `self.path` names only the primary, and the `hr` stream silently
        owns a second handle (`_RR.<ext>`) — so the header-only pruner's `path = wr.path; wr.close();
        os.remove(path)` deleted the HR file and left its RR sibling behind as an orphan
        (CAPTURE-HOST-DEEP-AUDIT §C8). Measured: 4 orphan 33-byte RR files with no HR sibling on
        2026-07-25 alone."""
        # The constant-run sidecar is a THIRD owned file and belongs here for the same reason the RR
        # sibling does: a header-only session that prunes `path` alone would leave a `…RUNS.txt`
        # orphan describing a recording that no longer exists — §C8's failure with a new filename.
        return (
            [self.path]
            + ([self._rr_path] if self._rr_path else [])
            + ([self._runs.path] if self._runs is not None else [])
            # The writer owns its seam sidecar, so `discard()` unlinks it with everything else —
            # but ONLY IF IT EXISTS. It opens lazily, on the first sample carrying a device clock,
            # so a header-only session and every CPAP stream have no such file and must not report
            # one (test_discarding_a_single_file_writer_is_unchanged).
            + ([self._seams.path] if self._seams.opened else [])
        )

    def discard(self) -> None:
        """Close and unlink everything this writer owns. The teardown path for a session that produced
        nothing but headers — use this rather than removing `path`, which cannot see the sibling."""
        self.close()
        _unlink_owned(self.paths)

    def close(self) -> None:
        try:
            self.flush()
            self._fh.close()
            if self._rr_fh is not None:
                self._rr_fh.close()
        except Exception as _e:
            self._health.failed(_e)
        try:
            if self._runs is not None:  # OUTSIDE the block above: a failed sample-file close must
                self._runs.close()  # still flush the open runs, and vice versa
            # Same reasoning one line down: the seam sidecar must say it LOOKED even when it found
            # nothing, because an honest-empty file and one that never ran are the same bytes.
            self._seams.close()
        except Exception as _e:
            # Not swallowed: `_RunSidecar.close` handles its own IO errors, so reaching here means an
            # unexpected failure in the sidecar itself. The recording is already safe at this point —
            # say so in the log rather than resuming as if nothing happened.
            _log.warning("run sidecar close failed for %s: %r", self.path, _e)
        finally:
            # In the finally: a writer whose flush raised is still CLOSED as far as the open-file
            # count is concerned, and leaking a count would pin the clock anchor open forever.
            if self._counted:
                self._counted = False
                _writer_closed(id(self))

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return sum(h.failures for h in (self._health, self._rr_health) if h is not None)

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def seams(self) -> int:
        """Device-clock DISCONTINUITIES this writer's seam sidecar counted (0 while the clock is
        monotonic, and 0 for a stream whose sidecar never opened). The sidecar owns the detection;
        this is the one number a report ABOUT the artifact needs, and reaching into `_seams` from
        outside is what this property exists to stop."""
        return self._seams.seams

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        states = [h for h in (self._health, self._rr_health) if h is not None]
        slowest = [h.fsync_max_ms for h in states if h.fsync_max_ms is not None]
        return max(slowest, default=None)


def writer_health(files: Iterable[Any]) -> dict[str, float | None]:
    """The three write counters of ONE DEVICE, over all the files that its link has open.

    The counters are per file, and a status row is per device. A row that took them from the file of the
    last packet showed a full gyro disk error for the time of one packet, until the next ECG packet put
    that file's zeros over it. So the counts are sums, and the slowest barrier is the slowest of any file.

    One helper for every runner (`tests/test_runner_duties.py`): each had its own copy or none.
    `None` in `files` is a stream that is not open, and it counts for nothing. With no file at all, each
    value is `None`: nothing was written here, so nothing measured that no write failed (§∅)."""
    open_files = [f for f in files if f is not None]
    if not open_files:
        return {"flush_failures": None, "rows_lost": None, "fsync_max_ms": None}
    return {
        "flush_failures": sum(f.flush_failures for f in open_files),
        "rows_lost": sum(f.rows_lost for f in open_files),
        "fsync_max_ms": max((f.fsync_max_ms for f in open_files if f.fsync_max_ms is not None), default=None),
    }


# ── OXYFRAME column order — ONE definition, because two copies is how it went stale ──────────────────
# The JS lane carries a fixture asserting `oxydex-dsp.parseCSV` ingests this layout byte-identically
# (tests/dex-tests.js, the OXYFRAME group). That fixture is a hand-written string, so for as long as
# this header was a hand-written string too, nothing connected them: appending a column here left the
# fixture passing forever against a layout no capture would ever again produce. Its own docstring warns
# about exactly that failure and could not prevent it.
#
# Naming the columns once, and gating the fixture against this tuple from the Python side
# (`test_oxyframe_header_is_the_single_source_the_js_fixture_tracks`), is what makes the append-never-
# insert rule enforceable rather than merely written down. APPEND to the end of this tuple; never
# insert, never reorder — a positional reader of an older layout must keep working.
#
# ⚠️ AND COLUMNS ARE ADDRESSED BY HEADER NAME: the row MAY grow at the tail, so an index counted from
# the END has no contract and never had one. Appending `alarm_raw` (2026-09-06) silently moved three
# writer tests that read `cells[-3]`/`[-2]`/`[-1]` onto different columns — one asserted `flag_raw`
# and got `199` from `ppg_offset`. Read the header line and look the name up, as `oxydex-dsp.js` does.
OXYFRAME_COLUMNS = (
    "Phone timestamp",
    "duration_s",
    "pi_pct",
    "motion",
    "spo2",
    "pr",
    "contact",
    "battery_pct",
    "batt_state",
    "flag",  # ── the original 10
    "ppg_n",
    "ppg_dur_step",  # O2RING-FRAME-SAMPLE-LOCK §7
    "ppg_offset",
    "flag_raw",  # DEVICE-RATE-TRUTH §6.1
    "alarm_raw",  # RT_PARAM byte [14], four 2-bit alarm/IV subfields, raw and
    # uninterpreted (2026-09-06). Blank when the frame was too short
    # to carry it — an absent byte is not a quiet alarm.
    "run_status",  # OXYII-PRESENCE-MODEL §5: parsed since day one, never persisted —
    # so no night could answer whether payload[4] discriminates states.
    # Recorded raw; interpretation happens in the brief, not here.
)
OXYFRAME_HEADER = ";".join(OXYFRAME_COLUMNS)


class OxyFrameLogWriter:
    """O2Ring per-frame sidecar — the live-header fields the vendor SpO2 CSV layout cannot carry.

    Originally built to identify byte [11]. That question is now ANSWERED (it is motion; [7] is the
    perfusion index — the two were swapped, see oxyii.parse_live), so this file's job has changed from
    experiment to capture: it records PERFUSION INDEX, which is a real physiological signal the
    `Time,Oxygen Level,Pulse Rate,Motion` vendor layout has no column for, plus session duration and
    the charge/run state.

    PI is genuinely useful — it is the standard oximetry measure of pulse-signal strength, and it is the
    honest denominator for judging whether an SpO2 reading was well-perfused. It is recorded here rather
    than surfaced as a metric: it earns a registry entry and an evidence badge only when a node actually
    consumes it.

    SIDECAR, NOT A COLUMN — the SpO2 CSV is a vendor layout OxyDex's adapter parses positionally.
    """

    def __init__(self, path: str, flush_interval: float = FLUSH_INTERVAL_S, fsync: bool = True):
        self.path = path
        self._health = _FlushHealth(path)
        # RESUME-AWARE (2026-09-12): a resumed file-set reopens the SAME path, so opening "w"
        # would truncate the very file it is resuming onto — #2166 already cost one writer that
        # way. Self-detecting like StreamWriter: a non-empty file means resume, append, and do
        # not re-emit the header. A torn last row goes first, as it does there: an append would fuse
        # two rows into one.
        _resumed = torn_tail.cut_torn_tail(path)
        # EXPOSED (2026-09-12): the teardown pruners consult `resumed` before `os.remove` — a resumed
        # file holds EARLIER episodes' rows that this writer's `rows` cannot see, and two files of a
        # live ring session were deleted tonight because only StreamWriter carried the attribute.
        self.resumed = _resumed
        self._fh = open(path, "a" if _resumed else "w", buffering=1 << 16, newline="\n")
        # ppg_n / ppg_dur_step APPENDED, never inserted — the same "never shift an
        # existing column" discipline LinkLogWriter keeps, so a reader written against the 10-column
        # layout still parses positionally. They carry the per-frame PPG arithmetic
        # (O2RING-FRAME-SAMPLE-LOCK): the sample count the DEVICE declared, and the RAW step in its own
        # session-second counter since the previous row. A third column holding `PPG_FRAME_SAMPLES x
        # step` was retired 2026-08-04 before any capture was written in this format — see
        # O2PpgFrameLedger for why no nominal makes that number informative.
        #
        # `ppg_dur_step` is deliberately the raw step and NOT a derived "frames missing" — a step of 2
        # resembles a lost frame and is actually the ring's counter quantizing (measured: identical host
        # arrival interval, identical sample count). Recording the primitive is what lets a night be
        # re-audited from the file when the interpretation turns out to be wrong, which here it did.
        # ppg_offset / flag_raw APPENDED after those, same discipline again. `ppg_offset` is the ring's
        # own u32 stream position ([20:24], oxyii.ppg_stream_offset) — the only device-side sequence
        # number it exposes, and the one field that can settle whether its PPG_INVALID bytes are inserted
        # extras or replacements WITHOUT a host clock in the comparison (DEVICE-RATE-TRUTH §6.1).
        # `flag_raw` is the whole [10] byte whose bit 0 we already record: that bit is set on 100 % of
        # frames across 8 nights, so it is a setting, not an event — the varying bits are 1-7 and nothing
        # has ever read them.
        if not _resumed:
            self._fh.write(OXYFRAME_HEADER + "\n")
        self.rows = 0
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()
        self._counted = True
        _writer_opened(self.path, id(self))

    def write(self, when: _dt.datetime, live: dict, ppg: dict | None = None) -> None:
        """One row per live frame (~1 Hz). Blank, never 0, for an absent value — a fabricated 0 is
        indistinguishable from a real reading of 0 (the bug this suite keeps re-learning).

        `ppg` is the per-frame dict `capture.O2PpgFrameLedger.frame()` returns, or None when the PPG
        stream is switched off — OPTIONAL AND LAST, so an existing caller keeps working and the
        ppg-derived columns (`ppg_n`, `ppg_dur_step`, `ppg_offset`) simply read blank. `flag_raw` comes
        off `live`, so it is present whenever the frame parsed at all.
        That blank is load-bearing here: a night captured with `ppg` disabled
        must not claim `ppg_n = 0`, which would read as "the ring declared no samples". `step` is None
        on the first row of a session and across a session restart, where no step exists to measure —
        again blank, because 0 there would assert a step we never observed."""

        def _f(v):
            return "" if v is None else str(v)

        p = ppg or {}
        stamp = _phone_ts(when)
        landed = self._health.put(
            self._fh,
            ";".join(
                (
                    stamp,
                    _f(live.get("duration")),
                    _f(live.get("pi")),
                    _f(live.get("motion")),
                    _f(live.get("spo2")),
                    _f(live.get("pr")),
                    _f(live.get("contact")),
                    _f(live.get("batt")),
                    _f(live.get("batt_state")),
                    _f(live.get("flag")),
                    _f(p.get("n")),
                    _f(p.get("step")),
                    _f(p.get("offset")),
                    _f(live.get("flag_raw")),
                    _f(live.get("alarm_raw")),
                    _f(live.get("run_status")),
                )
            )
            + "\n",
        )
        if landed:
            self.rows += 1
        now = _time.monotonic()
        if now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    def flush(self) -> None:
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
        except (OSError, ValueError) as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    def close(self) -> None:
        try:
            self.flush()
            self._fh.close()
        except (OSError, ValueError) as _e:
            self._health.failed(_e)
        finally:
            if self._counted:
                self._counted = False
                _writer_closed(id(self))

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return self._health.failures

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        return self._health.fsync_max_ms


class HostClockLogWriter:
    """Per-session HOST CLOCK PROVENANCE sidecar — what disciplined the box's clock during this night.

    The capture host pushes its own time into all three sensors, so a wrong host clock yields a night
    that is SELF-CONSISTENTLY wrong: cross-device work still succeeds (it only needs a common base) but
    the absolute wall time is wrong and nothing looks broken. This file is the evidence that lets a
    future reader tell "stratum-1 PPS all night" from "the box free-ran on its RTC" — a question that is
    unanswerable after the fact today.

    Sibling of LinkLogWriter: link provenance answers "what were the RADIO conditions", this answers
    "what were the TIME conditions". Slow cadence — the state changes on the order of NTP poll
    intervals, not seconds.

    TELEMETRY, not physiology: never a `ganglior.node-export` metric, never an evidence badge.
    """

    def __init__(
        self, path: str, flush_interval: float = FLUSH_INTERVAL_S, fsync: bool = True, geo: dict | None = None
    ):
        self.path = path
        self._health = _FlushHealth(path)
        self._fh = open(path, "w", buffering=1 << 16, newline="\n")
        # ── OPTIONAL session ELEVATION, as a header comment (LinkLogWriter's `# adapter=` pattern) ──
        # A COMMENT, not a column: elevation is a per-session constant, so a column would repeat one
        # value down thousands of rows and shift every existing reader's offsets for no gain. It
        # travels WITH the data, which is why `# adapter=` is a comment too.
        # ∅ ABSENT MEANS ABSENT — `geo` falsy writes NO LINE AT ALL, never `elevation_m=0`. The
        # consumers (OxyDex's ~1.8 %/1000 m SpO2 norm shift; HRVDex/ECGDex's VO2max altitude factor)
        # cannot tell a fabricated sea level from a measured one, and 0 m is a legal elevation.
        if geo:
            self._fh.write(
                "# elevation_m=%s fix=%s sats=%s hdop=%s source=%s\n"
                % (geo.get("elevation_m"), geo.get("fix_quality"), geo.get("sats"), geo.get("hdop"), geo.get("source"))
            )
        # chrony_skew_ppm, timebase then capture_absorbed_sec are APPENDED LAST so a positional reader of
        # the earlier columns is unaffected — the same "never shift an existing column" discipline
        # LinkLogWriter keeps.
        # chrony_skew_ppm = clock-frequency precision (ppm error bound), chrony-only, blank on timesyncd.
        # timebase = the RATE reference this capture is analysed on, 'device-crystal' | 'host-disciplined'
        # (host_clock.timebase_decision); the Stage-3 decision, recorded per capture (O2RING-ADAPTIVE-TIMEBASE).
        # capture_absorbed_sec = how far this session's stamps sit from civil time, so every absolute
        # stamp in the night is off by that much (`capture.absorbed_shift_sec`, which owns the sign
        # rule: civil time is the stamp PLUS this value, so a DST fall-back — the measured case — holds
        # −3600 here and the stamps run an hour AHEAD of civil, not behind it). It reached the daemon
        # status surface and NO night artifact, which tells an operator and tells no downstream consumer
        # (CAPTURE-HOST-DEEP-AUDIT-FOLLOWUPS-II §3's named remainder). ZERO IS A MEASUREMENT HERE, not an
        # absence: zero is the steady state, and a blank cell means the poller never set the key.
        # capture_absorbed_since = the FIRST capture stamp that shift applies to, in this file's own
        # `Phone timestamp` format (`capture.absorbed_shift_since`). The size alone cannot place the
        # step, because these rows land at POLL cadence: the row before a fall-back reads 0.0 while
        # the sample rows already run an hour ahead, so a reader could only bracket the step between
        # two polls. BLANK IS THE ABSENCE here, and it is the steady state — no shift is absorbed, so
        # there is no first affected stamp to name (§∅; row
        # 2026-12-02-the-absorbed-shift-reaches-only-a-poll-cadence-sidecar).
        # last_sync_utc = the instant (UTC, not the local civil time of the first column) of the last
        # reference update that chrony accepted. `timebase` refuses an old one, so the two stand side by
        # side here. Blank on timesyncd, which reports no such instant.
        self._fh.write(
            "Phone timestamp;trust;absolute_ok;synchronized;server;stratum;reference;"
            "root_dispersion_ms;jitter_us;packet_count;reason;chrony_skew_ppm;timebase;"
            "capture_absorbed_sec;capture_absorbed_since;last_sync_utc\n"
        )
        self.rows = 0
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()

    def write(self, when: _dt.datetime, st: dict) -> None:
        """Blank, never 0/false, for an absent field — a fabricated value here would be a fabricated
        claim about how well-sourced the night's timestamps are."""

        def _f(v):
            if v is None:
                return ""
            if isinstance(v, bool):
                return "1" if v else "0"
            return str(v)

        stamp = _phone_ts(when)
        landed = self._health.put(
            self._fh,
            ";".join(
                (
                    stamp,
                    _f(st.get("trust")),
                    _f(st.get("absolute_ok")),
                    _f(st.get("synchronized")),
                    _f(st.get("server")),
                    _f(st.get("stratum")),
                    _f(st.get("reference")),
                    _f(st.get("root_dispersion_ms")),
                    _f(st.get("jitter_us")),
                    _f(st.get("packet_count")),
                    str(st.get("reason") or "").replace(";", ","),
                    _f(st.get("chrony_skew_ppm")),
                    _f(st.get("timebase")),
                    _f(st.get("capture_absorbed_sec")),
                    _f(st.get("capture_absorbed_since")),
                    _f(st.get("last_sync_utc")),
                )
            )
            + "\n",
        )
        if landed:
            self.rows += 1
        now = _time.monotonic()
        if now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    def flush(self) -> None:
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
        except (OSError, ValueError) as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    def close(self) -> None:
        try:
            self.flush()
            self._fh.close()
        except (OSError, ValueError) as _e:
            self._health.failed(_e)

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return self._health.failures

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        return self._health.fsync_max_ms


STARTS_NAME = "STARTS.csv"
# WHEN THE DAEMON CAME UP, in the night it came up in. Columns:
#   Phone timestamp · pid · git · dirty · adapter
# `dirty` is the TRISTATE build_id.probe returns — blank when git could not tell us, which is not the
# same as a clean tree (§∅). `pid` is what separates two starts inside one second.
# ⚠️ `utc_offset_sec` APPENDED AT THE TAIL, 2026-10-05 — residue
# `2026-09-28-writer-records-no-utc-offset`. Appended and never inserted, for the reason OXYFRAME_COLUMNS
# states: a positional reader of the older layout must keep working, and columns are addressed by header
# NAME. A resumed file keeps whatever shape it already has (see `fresh` below): the header is written once.
_STARTS_HEADER = "Phone timestamp;pid;git;dirty;adapter;utc_offset_sec;tz\n"
# `tz` IS APPENDED LAST, so a positional reader of the first six columns reads what it always
# read. BLANK IS THE ABSENCE (§∅): a box that names no zone writes nothing there, and `UTC` is
# a real answer no reader may invent for it.


def _utc_offset_sec(when: _dt.datetime) -> int | None:
    """The host's UTC offset AT `when`, in seconds east of UTC — or None, never 0.

    THIS IS THE ONE THING THE BOX RECORDED NOWHERE. `_phone_ts` is documented "local civil time,
    zone-free", the filename stamp carries bare components, and `mtime` is a night's only absolute
    instant — so relating a connection-open stamp to a last-write instant forced every reader to INFER
    the writer's zone (`nightqc.recover_writer_offset`, a bounded vote that refuses a night which
    captured almost nothing: measured on 2026-09-14, and on 2026-08-08 where two killed sessions split
    the vote three ways). Recorded here at session open, where it is known exactly.

    ⚠️ AT `when`, NOT NOW, and that is the whole reason this takes an argument: the offset is a function
    of the INSTANT, not of the machine. A session opening at 01:30 on a DST-change night has a different
    offset from one opening at 03:30 the same night, and a `now()`-based reading would stamp both with
    whichever the process happened to see. `astimezone()` on a naive local datetime attaches the offset
    for that instant, which is the Clock Contract's `tzOffset(instantMs)` in Python.

    ∅ NONE, NEVER 0. `0` is a REAL offset — it is what a box running UTC reports — so a failure to
    determine the zone must not be written as one. The column is blank in that case, and a reader that
    sees a blank knows the writer could not say rather than believing it said UTC."""
    try:
        off = when.astimezone().utcoffset()
    except (ValueError, OSError, OverflowError):
        return None
    return None if off is None else int(off.total_seconds())


_LOCALTIME_LINK = "/etc/localtime"
_ZONE_FILE = "/etc/timezone"
_ZONEINFO_MARK = "/zoneinfo/"


def host_zone_name(localtime_link: str = _LOCALTIME_LINK, zone_file: str = _ZONE_FILE) -> str | None:
    """The host's IANA zone NAME, for example `America/New_York` — or None when nothing names it.

    ⚠️ THE OFFSET CANNOT ANSWER THE FOLD QUESTION, which is why this sits beside `utc_offset_sec`
    rather than replacing it. An offset is one instant's property, so a reader holding `-18000`
    cannot tell whether a 01:30 label on a fall-back night named two instants or one. The zone's
    RULES decide that, and a rule set has a name.

    THE BOX TRAVELS (owner, 2026-12-04; brief VIGIL-ZONE-TRAVELS). The capture zone is the zone of
    wherever vigil records, so this reads at every session open and caches nothing. A reader that
    pins one name goes stale on the first flight.

    Read from `/etc/localtime`, the state `timedatectl show` reports and the state glibc resolves
    local time through. The symlink target carries the name. `/etc/timezone` answers on a box that
    writes the file instead of linking.

    ∅ NONE, NEVER A GUESS. A box whose `/etc/localtime` is a copy rather than a link names no zone,
    and `UTC` would be a claim it never made."""
    try:
        target = os.readlink(localtime_link)
    except OSError:
        target = ""
    mark = target.find(_ZONEINFO_MARK)
    if mark >= 0:
        name = target[mark + len(_ZONEINFO_MARK) :].strip("/").strip()
        if name:
            return name
    try:
        with open(zone_file, encoding="utf-8") as fh:
            name = fh.readline().strip()
    except OSError:
        return None
    return name or None


PMDNEG_NAME = "PMDNEG.csv"
# WHAT THE DEVICE AGREED TO, in the night it agreed to it. Columns, in order:
#   Phone timestamp · device · address · stream · requested_hz · offered_hz · chosen_hz · ack · how ·
#   device_factor · start_params · reply_more · offered_range · chosen_range
# `offered_hz` is the device's OWN menu, comma-joined; `none` when the device reported a settings
# block with no rate list (a real answer — `build_start` then sends no rate TLV and the vendor default
# stands); BLANK when no settings were read at all. Those are different facts and the file keeps them
# apart. `requested_hz` is blank when the config asks for nothing, never 0.
# `device_factor` is the raw-to-physical factor the device stated in its START reply, blank when it stated
# none; `start_params` is that reply's settings blocks in hex, so a wrong reading of them can be redone.
# `reply_more` is byte 4 of the reply in hex: `00` when the reply is whole, another value when the device
# has more frames to send, and blank when the reply held no such byte. The daemon reads one frame, so a
# blank factor beside a `reply_more` that is not `00` is a factor nobody read, not one the device omits.
# `offered_range` is the device's own list of full-scale ranges, with the same blank and `none` as
# `offered_hz`. `chosen_range` is the range that the START command asked for, blank when it named none. The
# START takes the FIRST range of the list, and a movement beyond that range is cut, so a reader of a night
# must see that a wider one was there (row
# `2026-12-27-the-polar-start-takes-the-first-range-and-a-reply-matches-by-command-only`).
# All five joined at the END: every reader takes columns by position.
_PMDNEG_HEADER = (
    "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how;"
    "device_factor;start_params;reply_more;offered_range;chosen_range\n"
)
CLOCKSYNC_NAME = "CLOCKSYNC.csv"
_CLOCKSYNC_HEADER = "Phone timestamp;device;address;event;skew_sec;detail\n"


WORN_NAME = "WORN.csv"


def _worn_cell(v) -> str:
    """One CSV cell: `;` and newlines cannot survive, or they split the row and blind every reader.
    The same rule `append_clock_sync_event` applies inline; named here because four cells need it."""
    return str("" if v is None else v).replace(";", ",").replace("\n", " ").replace("\r", " ")


def worn_votes_cell(votes) -> str:
    """Render the detector inputs compactly, in ONE column, with no separator that could split a row.

    Sequences become `k=nN` rather than their contents: the optical vote is handed a PPG window and an
    ambient list, and writing those verbatim would put thousands of samples in a CSV cell. The record is
    of the DECISION, not of the signal it was taken over.

    ⚠️ `None` renders as `k=` and NEVER as `k=False` (§∅), and that distinction is the point of the
    record: a detector that ABSTAINED and one that voted not-worn produce different evidence for the same
    verdict, and `worn_verdict`'s own history is of an abstention being read as an answer — a stale
    `True` stood for ten hours while an armband streamed into a desk."""
    parts = []
    for k in sorted(votes or {}):
        v = votes[k]
        if isinstance(v, (list, tuple)):
            parts.append(f"{k}=n{len(v)}")
        elif v is None:
            parts.append(f"{k}=")
        else:
            parts.append(f"{k}={v}")
    return ",".join(parts)


# ── THE APPEND FAMILY SPEAKS AT WARNING, AND THAT IS A MEASUREMENT ──────────────────────────────
# Every one of these four helpers is NEVER-RAISES observability, and every production caller discards
# the bool they return (16 call sites in `capture.py`, 0 that branch on it). So the journal is the
# only report a failed append has. Until 2026-11-08 three of them spoke at DEBUG and one said nothing
# at all, and `journal_logging.py` installs the daemon's root logger at INFO — so a DEBUG line is
# FILTERED BEFORE IT LEAVES THE PROCESS. The level was not "quiet". It was zero trace.
#
# WHY NOT MAKE THE CALLERS READ THE BOOL. A caller can do nothing with a False that this line does not
# already do, and it would do it further from the failure and without the errno. `record_worn_decision`
# deliberately advances `_WORN_RECORD` whether or not the row landed, because that state tracks what
# was DECIDED; gating it on the write would retry on every decision instead.
#
# WHY NO LATCH, unlike `_SeamSidecar.feed`. Three of these write a handful of rows a night. The fourth
# runs on `_WORN_RECORD_EVERY_S = 60.0` per device, so a fault lasting a whole night costs about 960
# lines — ordinary daemon cadence, not the stream-rate flood that earned the sidecar's latch. A broken
# disk is exactly the event worth a line a minute.
#
# `%r` STAYS instead of `_write_error_name`: these handlers also catch TypeError and ValueError, where
# the message is the whole diagnosis, and an OSError's repr already prints `[Errno 28] No space left`.
def append_worn_decision(root, when, device, address, worn, why, trigger: str, votes=None) -> bool:
    """Append ONE worn decision to the night's own `WORN.csv`. Returns whether a row was written.

    WHICH VOTE HELD IS PERSISTED NOWHERE ELSE. `worn_verdict` returns `(verdict, why)` and `why` names
    the detectors that voted, but it reaches only live STATUS, which the next write erases. So the state
    the drop logic acted on cannot be read back: the 27.5 min of not-worn on 2026-09-23 and the 102 min on
    2026-09-22 are decisions no artifact records. Same per-night evidence channel as `CLOCKSYNC.csv`, for
    the same reason and after the same kind of failure.

    ⚠️ IT RECORDS, IT DOES NOT DECIDE. `worn` and `why` are exactly what `worn_verdict` returned, and
    `votes` is the same mapping passed INTO it — so the record cannot drift from the decision by
    construction, because it is not a second evaluation of the same inputs. Nothing here feeds back into
    the vote or into `should_drop_not_worn`.

    `trigger` is `change` or `cadence`. A change row is the event; a cadence row is the proof that the
    state was still being observed between events. Without the second, a long unchanged stretch and a
    daemon that stopped publishing look identical in the file — which is the shape that made the ring's
    `examined` counter necessary one sidecar over.

    Never raises: evidence must not take capture down, and a failed row is reported at WARNING."""
    if not root:
        return False
    path = ""
    try:
        d = night_dir(root, when)
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, WORN_NAME)
        # APPEND, NEVER TRUNCATE — OxyLifeWriter's lesson, which cost a night's rows on every daemon
        # restart, and this daemon restarts 11-15 times a day. A non-empty file is continued, never
        # re-headed. A kill can leave a torn last row, so the shared rule cuts it first: this row
        # must not fuse with it.
        resumed = torn_tail.cut_torn_tail(path)
        with open(path, "a", newline="\n") as fh:
            if not resumed:
                fh.write("Phone timestamp;device;address;worn;why;trigger;votes\n")
            fh.write(
                ";".join(
                    (
                        _phone_ts(when),
                        _worn_cell(device),
                        _worn_cell(address),
                        # §∅ — an abstention is BLANK, never `0`. `worn_verdict` returns None when no detector
                        # was available or in domain, which is not the same claim as not-worn.
                        "" if worn is None else ("1" if worn else "0"),
                        _worn_cell(why),
                        _worn_cell(trigger),
                        _worn_cell(worn_votes_cell(votes)),
                    )
                )
                + "\n"
            )
        return True
    except Exception as e:  # noqa: BLE001 - evidence must not take capture down
        _log.warning("WORN append failed for %s: %r", path or root, e)
        return False


def append_clock_sync_event(
    root, when: _dt.datetime, device, address, event: str, skew_s: float | None = None, detail: str | None = None
) -> bool:
    """Append ONE device clock-sync outcome to the night's own `CLOCKSYNC.csv` sidecar.

    THE PER-NIGHT EVIDENCE CHANNEL (H10-2019-ORIGIN, 2026-09-01). `auto_sync_clock` and
    `clock_watchdog` have always reported their outcomes — into live STATUS (a snapshot the next write
    erases) and journald (which rotates). Nothing wrote them into the night's own files, so "was THIS
    night's device clock actually synced?" was unanswerable after the fact — which is how 84 H10 nights
    recorded on the strap's 2019-01-01 firmware default went unnoticed for two months. A live status
    field is not an evidence channel; any question that will be asked about a night post-hoc must be
    persisted WITH the night.

    Event vocabulary (one word, greppable; the writer does not police it, the emitters do):
        synced          — a clock write reached the device (startup ladder or reconnect)
        deferred-absent — the sync was skipped because the device is not reachable; the reconnect
                          loop re-triggers it, so this defers rather than loses
        deferred-after-pause — the attempt took the device, failed, and the ladder declined to retry
                          after paying a pause. Like `deferred-absent`, it wrote nothing, and the
                          emitter in `capture.py` says so in as many words. THIS WORD WENT
                          UNDOCUMENTED FOR 968 CORPUS ROWS: measured 2026-10-25, it is the third most
                          common of 19,455 rows across 108 device-nights, and the list below it in
                          `solid_night_inputs._A5_NON_RECORD_EVENTS` had never heard of it either, so
                          the §A5 tripwire read 968 non-writes as records of a clock write. A
                          vocabulary this docstring does not police is a vocabulary its consumers
                          cannot enumerate — add the word HERE when an emitter invents one.
        gave-up-busy    — the 12-attempt ladder exhausted on transient busy states
        gave-up-budget  — the ladder exceeded its wall-clock lock budget
        sync-failed     — a non-transient failure (the give-up the operator should read first)
        resynced        — the watchdog corrected a jump/adrift clock mid-session (detail = reason)
        resync-failed   — the watchdog's correction attempt failed hard
        uncorrectable   — repeated re-syncs did not move the skew; accepted and left alone
        start-without-sync — the pre-START ladder did not land and PMD START went ahead anyway. The
                          night still happens; its absolute time waits for the first reconnect sync.
        unreadable      — ONE skew read past the plausible bound, nothing attempted yet. Separate from
                          `uncorrectable` on purpose: that word names corrections that ran and failed,
                          and a reader cannot recover the difference from a count it was handed
                          (`capture.clock_decline_verdict`).

    Same disciplines as the sidecar family above: a SIDECAR, never a column in a vendor layout;
    TELEMETRY, never a `ganglior.node-export` metric. Two deliberate departures from the writer-class
    pattern, each earning its place:
    · OPEN-APPEND-CLOSE per event. Sync outcomes are sparse — a handful per night — so a held-open
      writer buys nothing and costs midnight-roll and teardown machinery in three async contexts.
      A FIXED name (like OXYLIFE.csv, unlike the stamped LINK/CLOCK pair) makes the append idempotent
      across calls; `nightqc.newest_data_mtime` excludes it from data-ranking by construction (it
      matches no capture-name pattern), so the 00:00 decoy-folder trap does not apply.
    · NEVER RAISES. Evidence must never take capture down — the same rule the PMD frame dump keeps.
      Returns False, logged at WARNING, when the row could not be written. No caller branches on it,
      so that line is the only report the failure has. See the banner above this family.

    Keyed by the EVENT's wall date (`night_dir(root, when)`) — the LINK/CLOCK sidecar convention: a
    cross-midnight session leaves the late rows in the next date's folder, and the QC/fold layer
    already reads neighbouring folders as one session."""
    if not root:
        return False
    path = ""
    try:
        path = os.path.join(night_dir(root, when), CLOCKSYNC_NAME)
        fresh = not torn_tail.cut_torn_tail(path)  # a torn last row must not fuse with this one
        with open(path, "a", encoding="utf-8", newline="\n") as fh:
            if fresh:
                fh.write(_CLOCKSYNC_HEADER)
            fh.write(
                ";".join(
                    (
                        _phone_ts(when),
                        str(device or ""),
                        str(address or ""),
                        str(event),
                        "" if skew_s is None else f"{skew_s:.3f}",
                        # blank, never a fabricated value; ; and newlines would corrupt the row shape
                        str(detail or "").replace(";", ",").replace("\n", " "),
                    )
                )
                + "\n"
            )
        return True
    except OSError as e:
        _log.warning("CLOCKSYNC append failed (%s) for %s: %r", event, path or root, e)
        return False


def append_daemon_start(
    root, when: _dt.datetime, *, pid: int, git: str | None, dirty: bool | None, adapter: str | None
) -> bool:
    """Append ONE daemon start to the night's own `STARTS.csv` sidecar.

    OBSERVABILITY, NOT A FIX, and the distinction is the whole point of the row this closes
    (2026-09-10-daemon-restarts-are-idle-gated). An earlier row read a high restart COUNT as evidence
    of harm; the harm was then measured and was not there — 9 restarts fell in capture hours over four
    nights and **0** of them landed inside a live capture, because the deploy path gates on idleness
    and the gate works. What remained true is the bookkeeping half: nothing reported the count, so the
    next person to suspect fragmentation had to re-derive it from `journalctl`, and that derivation is
    what this replaces.

    ⚠️ THE COUNT ALONE IS WHAT MISLED, so it never travels alone: `nightqc.daemon_starts` pairs it
    with how many starts fell INSIDE a signal-carrying file's span, which is the predicate the row
    measured by hand. A number whose harm has to be re-derived is the thing being retired, and
    shipping the count by itself would reproduce the error this row corrects.

    Same disciplines as `append_clock_sync_event`: open-append-close, fixed name, keyed by the event's
    wall date, a sidecar rather than a column, telemetry rather than a node-export metric, never
    raises."""
    if not root:
        return False
    path = ""
    try:
        path = os.path.join(night_dir(root, when), STARTS_NAME)
        fresh = not torn_tail.cut_torn_tail(path)  # a torn last row must not fuse with this one
        with open(path, "a", encoding="utf-8", newline="\n") as fh:
            if fresh:
                fh.write(_STARTS_HEADER)
            fh.write(
                ";".join(
                    (
                        _phone_ts(when),
                        str(int(pid)),
                        str(git or ""),
                        "" if dirty is None else ("yes" if dirty else "no"),
                        str(adapter or ""),
                        # ∅ blank when the zone could not be determined — never 0, which is UTC.
                        "" if (_off := _utc_offset_sec(when)) is None else str(_off),
                        # The NAME, which carries the fold rules the offset cannot. Blank is absence.
                        host_zone_name() or "",
                    )
                )
                + "\n"
            )
        return True
    except (OSError, TypeError, ValueError) as e:
        _log.warning("STARTS append failed for %s: %r", path or root, e)
        return False


def append_pmd_negotiation(
    root,
    when: _dt.datetime,
    device,
    address,
    stream: str,
    *,
    requested: int | None,
    offered,
    chosen: int | None,
    ack: str,
    how: str,
    device_factor: float | None = None,
    start_params: bytes = b"",
    reply_more: bytes = b"",
    offered_range=None,
    chosen_range: int | None = None,
) -> bool:
    """Append ONE PMD START negotiation to the night's own `PMDNEG.csv` sidecar.

    THE RATE A STREAM WAS ACTUALLY CAPTURED AT (residue 2026-09-22-negotiated-pmd-rate-not-written).
    The daemon logs `START ppg (negotiated) → ok` and nothing else: not the menu the device reported,
    not the rate `polar_pmd.chosen_rate` picked from it. So what a night was captured at existed only
    in journald and in live STATUS, and after the fact it had to be INFERRED — rows divided by a stamp
    span. Measured on vigil 2026-09-22: three days of journal carry three `START ppg (negotiated) → ok`
    lines for the Verity and **zero** naming a PPG menu or a rate. The same absence has already cost a
    mis-stated rate once, where a night captured at four times the configured rate left only a warning
    line as its trace.

    Same disciplines and the same shape as `append_clock_sync_event` above — open-append-close per
    event (a handful per night), a FIXED name so the append is idempotent across calls, keyed by the
    EVENT's wall date, a SIDECAR rather than a column in a vendor layout, TELEMETRY rather than a
    `ganglior.node-export` metric, and it NEVER RAISES: evidence must not take capture down.

    ⚠️ It records the negotiation, INCLUDING a failed one. A START that was refused is exactly the case
    the inference-from-rows cannot see — there are no rows to divide — so `ack` carries the device's
    own status word and `chosen_hz` the rate we would have used. A row is not a claim that data flowed.
    """
    if not root:
        return False
    path = ""
    try:
        # None is nothing read, not an empty menu (§∅)
        menus = ["" if m is None else ",".join(str(int(r)) for r in m) or "none" for m in (offered, offered_range)]
        path = os.path.join(night_dir(root, when), PMDNEG_NAME)
        fresh = not torn_tail.cut_torn_tail(path)  # a torn last row must not fuse with this one
        with open(path, "a", encoding="utf-8", newline="\n") as fh:
            if fresh:
                fh.write(_PMDNEG_HEADER)
            fh.write(
                ";".join(
                    (
                        _phone_ts(when),
                        str(device or ""),
                        str(address or ""),
                        str(stream or ""),
                        "" if requested is None else str(int(requested)),
                        menus[0],
                        "" if chosen is None else str(int(chosen)),
                        str(ack or "").replace(";", ",").replace("\n", " "),
                        str(how or "").replace(";", ",").replace("\n", " "),
                        "" if device_factor is None else f"{device_factor:.9g}",
                        start_params.hex(),
                        reply_more.hex(),
                        menus[1],
                        "" if chosen_range is None else str(int(chosen_range)),
                    )
                )
                + "\n"
            )
        return True
    except (OSError, TypeError, ValueError) as e:
        _log.warning("PMDNEG append failed (%s %s) for %s: %r", device, stream, path or root, e)
        return False


# EVERY ROW FLUSHES (2026-12-11). The ring clock log writes about three rows per ten minutes, so the
# shared 5 s cadence held the last row of each burst in the buffer until the NEXT burst, ten minutes
# later. A reconnect opens a fresh writer, and its first burst lands inside that writer's first 5 s:
# measured 2026-12-11, STATUS held the 21:12:33 read for ten minutes while the file did not, and a
# daemon death in that window loses the row. At this rate a flush per row costs nothing.
RTCLOG_FLUSH_INTERVAL_S = 0.0

# The event word of a suspected RTC reset in that log. One name for the daemon that writes it and for the
# two readers. The night judge waited for the word `reset`, which no code wrote (read 27, 2026-12-24).
RTC_RESET_EVENT = "reset-suspect"


class RingClockLogWriter:
    """Per-session RING CLOCK sidecar — the O2Ring's RTC watched against the host, on disk.

    The RTC became READABLE 2026-08-19 (GET_INFO [24:31]); the daemon reads it every ~10 min and pushes
    0xC0 six-hourly. STATUS shows the latest reading and forgets the rest — but the ring's crystal is a
    clock this suite characterises (allan.py), a 0xC0 push is a claim until a readback confirms it, and
    an RTC RESET (battery event) silently ruins a stored .dat's timebase. All three need the history,
    not the latest value. One row per event:

        Phone timestamp;event;rtc_offset_s;battery_state;battery_level;battery_raw2;battery_raw3;rtt_ms

    `event`: read (periodic readback) · push (0xC0 sent — offset column blank; the NEXT read is its
    verification) · reset-suspect (offset jumped > threshold between reads: a battery event, flagged
    the moment it is seen instead of when a .dat fit fails) · battery (0xE4 poll; battery_raw2 is the
    ANALOG voltage-like byte mapped 2026-08-19 — logged raw because logging IS its characterisation)
    · phase (a second GET_INFO at a moving point of the second, 2026-12-19). A `phase` row states its offset
    to 1 ms and fills `rtt_ms`, the time from request to reply. The ring's true offset at that stamp lies
    in [rtc_offset_s, rtc_offset_s + 1 + rtt_ms/1000). `rtt_ms` is blank on every other event.

    Same disciplines as LinkLogWriter: a SIDECAR, never a column in a vendor layout; TELEMETRY, never a
    ganglior export metric; blanks, never fabricated zeros."""

    def __init__(self, path: str, flush_interval: float = RTCLOG_FLUSH_INTERVAL_S, fsync: bool = True):
        self.path = path
        self._health = _FlushHealth(path)
        # RESUME-AWARE (2026-09-12): a resumed file-set reopens the SAME path, so opening "w"
        # would truncate the very file it is resuming onto — #2166 already cost one writer that
        # way. Self-detecting like StreamWriter: a non-empty file means resume, append, and do
        # not re-emit the header. A torn last row goes first, as it does there: an append would fuse
        # two rows into one.
        _resumed = torn_tail.cut_torn_tail(path)
        # EXPOSED (2026-09-12): the teardown pruners consult `resumed` before `os.remove` — a resumed
        # file holds EARLIER episodes' rows that this writer's `rows` cannot see, and two files of a
        # live ring session were deleted tonight because only StreamWriter carried the attribute.
        self.resumed = _resumed
        self._fh = open(path, "a" if _resumed else "w", buffering=1 << 16, newline="\n")
        if not _resumed:
            self._fh.write(
                "Phone timestamp;event;rtc_offset_s;battery_state;battery_level;battery_raw2;battery_raw3;rtt_ms\n"
            )
        self.rows = 0
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()

    def write(
        self,
        when: _dt.datetime,
        event: str,
        rtc_offset_s=None,
        battery_state=None,
        battery_level=None,
        battery_raw2=None,
        battery_raw3=None,
        rtt_ms=None,
    ) -> None:
        def _f(v):
            return "" if v is None else str(v)

        landed = self._health.put(
            self._fh,
            f"{_phone_ts(when)};{event};{_f(rtc_offset_s)};{_f(battery_state)};"
            f"{_f(battery_level)};{_f(battery_raw2)};{_f(battery_raw3)};{_f(rtt_ms)}\n",
        )
        if landed:
            self.rows += 1
        now = _time.monotonic()
        # Only a row that LANDED flushes: a lost row adds nothing to flush, and an empty flush that
        # succeeds would report recovery (`_health.ok`) while the disk still refuses rows.
        if landed and now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    def flush(self) -> None:
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
        except (OSError, ValueError) as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    def close(self) -> None:
        try:
            self.flush()
            self._fh.close()
        except (OSError, ValueError) as _e:
            self._health.failed(_e)

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return self._health.failures

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        return self._health.fsync_max_ms


# ── Which sidecars are the BOX's, and the note that says so inside the night ───────────────────────
#
# THE ONE SOURCE for this list. `nightqc._SIDECAR_TAGS` reads it from here, and so does the note
# written beside the files, so the night cannot describe itself differently from the way the QC pass
# classifies it.
#
# 🔴 WHY A NOTE EXISTS AT ALL (residue 2026-09-22-link-sidecar-is-box-wide-not-per-device). Every
# device stream in a night is named `<Vendor>_<Model>_<id>_<stamp>_<TAG>`, and LINK and CLOCK are named
# `Tepna_<stamp>_<TAG>` because the ADAPTER is box-wide, not a device. The convention is right and is
# not being changed. The two OxyII tags do NOT follow it: `SIDECAR_NAME_FORMS` below has their names. They
# are in this tuple because the QC pass must not read them as device data. What it costs is that the obvious per-device glob — `Polar_H10*_LINK.csv` —
# returns nothing, and nothing is indistinguishable from "this device has no link record". That
# happened on 2026-09-22: the H10's battery level was reported to the owner as "persisted nowhere, not
# in the night files, not in QC-SUMMARY, not in the journal" while 14 files in that very folder
# carried a `battery_pct` column with H10 rows in every one of them. An absence a reasonable glob
# manufactures is still an absence a reader believes, so the night now names its own box-wide files.
BOX_WIDE_SIDECAR_TAGS = ("LINK", "CLOCK", "OXYFRAME", "OXYLIFE")

# The real file name of each tag that is not `Tepna_<stamp>_<TAG>.csv`. The note said that all four have
# that form, so a reader who followed it looked for two files that no night contains.
SIDECAR_NAME_FORMS = {
    "OXYFRAME": "<Vendor>_<Model>_<id>_<YYYYMMDDHHMMSS>_OXYFRAME.txt",
    "OXYLIFE": "OXYLIFE.csv",
}

# ── Per-device CLOCK LOGS: named like a device stream, and still not a device's samples ─────────────
#
# Residue 2026-11-05-clock-logs-join-the-night-as-device-data. The ring writes one `_RTCLOG.csv` per
# CONNECT, and `radioclock` writes a `_RADIOCLOCK.csv` row for every radio event while a device is
# linked. Both keep writing while the device sits on its charger. The night QC read them as device data,
# so on 2026-11-05 two morning "sessions" of clock logs alone (22 and 33 874 rows, 06:18 to 09:09) joined
# night 2026-11-04 and its coverage fell from 73 % to 58 %. They are per-device, so they stay out of the
# box-wide note above; `NOT_DEVICE_DATA_TAGS` is the one set the night's QC filters on.
DEVICE_CLOCK_SIDECAR_TAGS = ("RTCLOG", "RADIOCLOCK")
NOT_DEVICE_DATA_TAGS = BOX_WIDE_SIDECAR_TAGS + DEVICE_CLOCK_SIDECAR_TAGS

# ── The two LINK columns that are RETIRED, and the archived files that still declare them ──────
#
# Residue 2026-11-29-link-frame-counters-have-a-consumer-and-no-producer. `frames_dropped` and
# `frames_duplicated` were declared in this header and read for every row (`capture.rssi_poller`) out
# of a STATUS dict that no code in this tree ever wrote them into. Measured read-only on vigil
# 2026-11-29 over every LINK CSV under the captures tree: 450 files, each declaring both columns,
# 705 328 data rows, 357 523 of them `connected=1`, and 0 rows carrying a value in either column.
#
# WIRING THEM WAS MEASURED FIRST, AND THERE IS NO PRODUCER TO WIRE:
#   · `loss_audit` holds no per-link loss count, and the substring "dup" does not occur in it at all.
#     What it measures is the per-STREAM gap against each device's own timestamp axis (`stream_scan`),
#     post-hoc over written files, per night — not per link, and not per 25 s telemetry row.
#   · The one real frame-loss counter on this box is `cpap_ingest.GapCounters.total_lost`, and it is
#     an AS11 SEQUENCE-COUNTER reconciliation for one device family. A BLE notification stream exposes
#     no app-layer loss or duplication counter at all: `self.frames` in capture.py counts the
#     notifications that ARRIVED — a numerator whose denominator does not exist at this altitude.
#     Filling these cells from the 25 s sampler means inventing that denominator, which is the §∅
#     defect the empty columns until now only LOOKED like.
#
# SO THEY ARE RETIRED FROM THE HEADER. That reverses `briefs/VIGIL-AUDIT-FIXES-2026-07-21-BRIEF.md`
# §6 ("left in place", recorded as not to be re-litigated) and the same reasoning in #6253, both of
# which kept the pair to protect a POSITIONAL reader of the columns after them. That reason is now
# measured and false: every in-tree LINK reader resolves its columns by HEADER NAME, per file —
# `timeline.read_link_samples`, `battery_history.read_link`, `battery_health._band_rows`,
# `link_distress.link_counts`, `loss_audit.stream_scan`, and `adapter_ab` through timeline. And every
# column at index 5 or later already arrived mid-corpus (`link_epoch` 2026-07-21, `address`
# 2026-07-26, `battery_mv` 2026-11-29), so no reader could have been reading those positions across
# the corpus anyway. The first five columns do not move.
#
# WHAT RETIREMENT DOES NOT FIX is the 450 files already on the box. Captured bytes are immutable, so
# every archived night still declares both columns over its own rows, and a reader that coerces one
# blank to 0 reports "no drops" out of a column that says nothing — the cost already taken, by a
# throwaway script on 2026-09-27 (`link_distress.py`). So the night's own README still NAMES the pair,
# generated from this tuple, and says what a blank in it is.
RETIRED_LINK_COLUMNS = ("frames_dropped", "frames_duplicated")

SIDECAR_NOTE_NAME = "README-SIDECARS.txt"


def sidecar_note_text(tags=BOX_WIDE_SIDECAR_TAGS, retired=RETIRED_LINK_COLUMNS) -> str:
    """The note's bytes, GENERATED from the tag list and the retired-column list so none of the
    three can drift apart. PURE."""
    return (
        "# Written by tepna-capture (writers.write_sidecar_note), rewritten whenever this night's\n"
        "# link log is (re)opened. Not a capture file: it carries no samples and no stamp.\n"
        "#\n"
        "# SIDECARS OF THE CAPTURE HOST \u2014 these are not device samples. Each tag, and its file name:\n"
        + "".join(f"#   {t}: {SIDECAR_NAME_FORMS.get(t, f'Tepna_<YYYYMMDDHHMMSS>_{t}.csv')}\n" for t in tags)
        + "#\n"
        "# A Tepna_ file is BOX-WIDE: one file per session for the whole capture host.\n"
        "# A device stream is named <Vendor>_<Model>_<id>_<stamp>_<TAG>.<ext>.\n"
        "#\n"
        "# So a per-device glob over a box-wide sidecar matches NOTHING, and that is not an absence:\n"
        "#   ls Polar_H10*_LINK.csv   -> no match\n"
        "#   ls Tepna_*_LINK.csv      -> the link rows for EVERY device, including the H10\n"
        "#\n"
        "# Select a device out of a box-wide sidecar by its `device` / `address` COLUMNS, never by the\n"
        "# file name. `address` is the key that cannot be edited or collide; `device` is the human name\n"
        "# and one re-pair has already rewritten it mid-night.\n"
        "#\n"
        "# RETIRED COLUMNS OF Tepna_*_LINK.csv \u2014 no longer written, and still declared by every\n"
        "# older file in the archive, empty in every row of it:\n"
        + "".join(f"#   {c}\n" for c in retired)
        + "# Nothing on this box ever counted dropped or duplicated BLE frames, so that emptiness is\n"
        "# the absence of a MEASUREMENT, never a zero. A reader that coerces the blank to 0 reports\n"
        "# 'no drops' out of a column which says nothing, and one already has. Per-stream loss is\n"
        "# measured separately, against each device's own timestamp axis.\n"
        "#\n"
        "# Retiring them shifted every column after them LEFT, in files written from then on. Address\n"
        "# a LINK column by its HEADER NAME, never by its position: this file is one header among\n"
        "# several the corpus carries, because link_epoch, address and battery_mv each arrived\n"
        "# mid-corpus as well.\n"
        "#\n"
        "# In a LINK file with an `event` column, a row whose `event` is `connect` or `disconnect` marks\n"
        "# that change at its own time. All other rows are about 25 s apart. Skip the event rows before\n"
        "# you read a row count as a time.\n"
    )


def write_sidecar_note(night_dir: str) -> str | None:
    """Write the note into a night folder. Returns its path, or `None` when it could not be written.

    Guarded like every other provenance write here: a note about the files must never be the reason a
    night stops recording them."""
    path = os.path.join(night_dir, SIDECAR_NOTE_NAME)
    try:
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(sidecar_note_text())
    except OSError as e:
        # Said, not swallowed: the note's absence is exactly the condition it exists to prevent.
        _log.warning("sidecar note unavailable in %s: %r", night_dir, e)
        return None
    return path


class LinkLogWriter:
    """Per-session LINK PROVENANCE sidecar — the CONDITIONS a night was captured under.

    Answers a question the signal files cannot: when there is a gap at 03:00, was the link degrading, or
    did the sensor simply stop? Today that is unanswerable after the fact. This records connection state,
    RSSI and battery on a slow cadence (~25 s), so link quality becomes recorded evidence rather than an
    assumption — the same move as clock provenance. The two frame-counter columns this sidecar used to
    declare and never fill were RETIRED on 2026-11-30; RETIRED_LINK_COLUMNS above says why there was
    nothing to wire and which readers were measured first, and the night's README still names the pair,
    because the files already in the archive keep it.

    DELIBERATELY A SIDECAR, NOT A COLUMN. The vendor `*_ACC.txt` / `*_PPG.txt` layouts are a POSITIONAL
    contract that MotionDex/PPGDex/ECGDex parse by index; adding a field to them shifted every column and
    silently corrupted consumers once already (2026-07-18). One extra file cannot do that.

    It is TELEMETRY, not physiology: it must never enter a `ganglior.node-export` as a metric or carry an
    evidence badge as a health measurement.
    """

    def __init__(
        self,
        path: str,
        flush_interval: float = FLUSH_INTERVAL_S,
        fsync: bool = True,
        adapter: str | None = None,
        hci: str | None = None,
    ):
        # WHICH RADIO CAPTURED THIS NIGHT. Written as a header COMMENT, once, before the column line.
        # Until 2026-07-26 nothing in a night recorded it: three BLE adapters were present on the box
        # and the only way to say which one produced a given night was to remember. That is fine right
        # up until you try to compare two of them, at which point the whole comparison rests on an
        # assertion — and this suite's rule is that a claim about the data must be IN the data.
        #
        # A comment line rather than a column because it is a per-FILE constant, and rather than a
        # separate manifest because the link record is exactly where a link fact belongs. Readers that
        # split on ';' are unaffected: the line starts with '#' and every existing parser skips the
        # header row anyway. `adapter` is the BD_ADDR the operator pinned; `hci` is what it resolved
        # to, and both are kept because indices re-enumerate (a controller power-cycle swapped
        # hci0/hci2 on 2026-07-18) so neither alone identifies the radio after the fact.
        self.path = path
        self._health = _FlushHealth(path)
        self._fh = open(path, "w", buffering=1 << 16, newline="\n")
        # The note goes beside the first box-wide sidecar a night gets, which is this one: the LINK log
        # is (re)opened at startup and at every midnight roll, so every folder that HAS a box-wide file
        # also explains it. See BOX_WIDE_SIDECAR_TAGS.
        write_sidecar_note(os.path.dirname(path) or ".")
        if adapter or hci:
            self._fh.write(f"# adapter={adapter or 'default'} hci={hci or 'unknown'}\n")
        self._fh.write("Phone timestamp;device;connected;rssi_dbm;battery_pct;link_epoch;address;battery_mv;event\n")
        self.rows = 0
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()

    def write(
        self,
        when: _dt.datetime,
        device: str,
        connected: bool,
        rssi,
        battery,
        link_epoch=None,
        address=None,
        battery_mv=None,
        event=None,
    ) -> None:
        def _f(v):
            return "" if v is None else str(v)  # blank, never a fabricated 0

        # `event` (2026-12-25) is blank on a row of the ~25 s cadence. `connect` or `disconnect` marks a row
        # written for the edge itself, so ROWS ARE NOT EVENLY SPACED: a reader that takes a row count for a
        # time must skip every row with an event.

        # `link_epoch` (E5), `address` and `battery_mv` were each APPENDED last, so an addition never
        # shifted a column a reader already read — the discipline the class docstring keeps.
        #
        # A RETIREMENT CANNOT KEEP IT, and on 2026-11-30 two columns were retired from the middle of
        # this row: `frames_dropped` and `frames_duplicated`, which no producer ever filled. See
        # RETIRED_LINK_COLUMNS above for the measurement, for why there was nothing to wire, and for
        # the six in-tree readers that were checked to resolve every column by NAME before the pair
        # was dropped. The three tail columns below each moved two places left in files written from
        # then on; the five before them did not move, and the archive keeps the layout it was
        # written with.
        #
        # WHY `address` (2026-07-26). `device` is the human NAME, and a name is not an identity: it can be
        # edited in the monitor, and on 2026-07-25 one re-pair rewrote the Verity's from "Polar Verity
        # Sense" to "Polar Sense 0C301E3F" mid-night. The sidecar then recorded ONE physical sensor under
        # TWO keys (3 samples under the old name, 1123 under the new), so any per-device aggregate over
        # that night silently splits in half. The MAC cannot be edited and cannot collide, so it is the
        # key an analysis should group on; the name stays for human reading.
        #
        # WHY `battery_mv` (2026-11-29). `battery_pct` is a FUEL GAUGE READING, and a gauge is not a
        # voltage: the Muse read 1 % for 3 h 54 min before its cell was empty (2026-11-22, 3.01 V —
        # `alerts.battery_voltage_note`). The volts say which of the two a low percent is, and until
        # now no file held them: `capture.py` passed `cell_mv` to the live status and the night kept
        # nothing. Appended at the tail like `link_epoch` and `address` before it. Only a device whose
        # protocol reports a cell voltage fills it; for every other device the cell is BLANK, because
        # the device reported no voltage and a column that answered 0 would read as a dead cell.
        landed = self._health.put(
            self._fh,
            f"{_phone_ts(when)};{device};{1 if connected else 0};"
            f"{_f(rssi)};{_f(battery)};{_f(link_epoch)};{_f(address)};{_f(battery_mv)};{_f(event)}\n",
        )
        if landed:
            self.rows += 1
        now = _time.monotonic()
        if now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    # Guarded like every sibling writer. This was the ONE writer of five whose flush()/close() raised on
    # an already-closed handle — StreamWriter, OxyFrameLogWriter, HostClockLogWriter and Spo2CsvWriter all
    # swallow it. Not reachable today (the poller closes once), but the asymmetry is exactly what bites
    # during a shutdown race, and a raise here would propagate out of the rssi_poller's teardown and mask
    # whatever actually went wrong.
    def flush(self) -> None:
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
        except (OSError, ValueError) as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    def close(self) -> None:
        try:
            self.flush()
            self._fh.close()
        except (OSError, ValueError) as _e:
            self._health.failed(_e)

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return self._health.failures

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        return self._health.fsync_max_ms


class OxyLifeLogWriter:
    """Per-night OxyII LIFECYCLE sidecar — `OXYLIFE.csv`, beside `LINK.csv` (charter G4). One row per
    acquisition-lifecycle transition (connect / live / interrupted / paused-for-pull / pulling /
    idle-unworn / error / shutting-down), so a gap or an odd night is explainable after the fact from the
    daemon's own state history rather than guessed at.

    Same disciplines as LinkLogWriter: a SIDECAR, never a column in a vendor layout; TELEMETRY, never a
    metric in a ganglior.node-export or an evidence-badged health number. The row format is the
    transition's own `as_row()` (the module owns the schema); this class owns the file + cadence only.
    """

    def __init__(
        self, path: str, flush_interval: float = FLUSH_INTERVAL_S, fsync: bool = True, device: str | None = None
    ):
        self.path = path
        self._health = _FlushHealth(path)
        # APPEND, NEVER TRUNCATE — the SessionSidecar / ClockSidecar discipline, arriving here late.
        # `OXYLIFE.csv` is ONE fixed name per night directory, opened once per daemon process, and the
        # daemon restarts ~11–15 times a day (every deploy). Opened with "w" (as it was until
        # 2026-09-20), each restart WIPED every row the previous processes had written, so a night's
        # file held only its LAST process's transitions: measured on vigil, the 2026-09-10 file carried
        # 21 connect attempts against ~250 in the journal for the same day, and the 2026-09-19 file
        # begins at 05:55 — the night before it was gone. Every yield computed from these files
        # (residue rows 2026-09-06 / 2026-09-10 on ring connect attempts, and the round-3 drain stamp
        # on the power brief) was over that surviving fraction, not the night. `resumed` is the
        # whole-line test the sibling writers use; a fresh or empty file gets the preamble + header,
        # an existing one is continued after its last row.
        # A kill can leave a torn last row, so the cut comes before the test.
        self.resumed = torn_tail.cut_torn_tail(path)
        self._fh = open(path, "a" if self.resumed else "w", buffering=1 << 16, newline="\n")
        if not self.resumed:
            if device is not None:
                self._fh.write(f"# device={device}\n")
        # A crash can keep the device line and tear the header, so a resumed file can still owe it.
        if not self.resumed or torn_tail.header_absent(path):
            # `axis` appended 2026-08-24 (append-never-insert): blank = the LINK axis (every historical
            # row), "rec" = the RECORDING axis (oxy_lifecycle.OxyRecEngine). No committed reader keys on
            # column count (checked at append time: timeline/webmon/tools carry no OXYLIFE reader); read
            # by header.
            # `closed_at_duration` appended 2026-10-28 (append-never-insert, same rule as `axis`): the
            # RECORDING axis's measured close as a NUMBER, so `oxy_lifecycle.boot_rec_state` can read it
            # back after a restart instead of parsing it out of `reason`. A RESUMED file keeps its older
            # nine-column header, which is why the parser reads column 9 as absent when it is not there
            # rather than by header width.
            self._fh.write("host_wall;host_monotonic;prev;new;reason;device;session;failure;axis;closed_at_duration\n")
        self.rows = 0
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()

    def write(self, transition) -> None:
        """Append one transition (anything with `.as_row()` — an oxy_lifecycle.Transition). Duck-typed so
        writers.py stays decoupled from the lifecycle module."""
        landed = self._health.put(self._fh, transition.as_row() + "\n")
        if landed:
            self.rows += 1
        now = _time.monotonic()
        if now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    def flush(self) -> None:
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
        except (OSError, ValueError) as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    def close(self) -> None:
        try:
            self.flush()
            self._fh.close()
        except (OSError, ValueError) as _e:
            self._health.failed(_e)

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return self._health.failures

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        return self._health.fsync_max_ms


class PmdArrivalLogWriter:
    """Per-session PACKET-ARRIVAL sidecar — the one measurement that makes the inter-device offset knowable.

    THE PROBLEM IT EXISTS FOR. Every wearable pair in this corpus is separated by a per-connection BLE
    buffering delay of hundreds of milliseconds — measured Verity-minus-H10 across nights: -867 to
    +1321 ms. PAT needs ~10 ms. The offset is CONSTANT per connection and arbitrary between them, so
    seven of ten nights come out anatomically impossible (the ankle, the longer path, arriving before
    the finger) and the usable corpus is two nights instead of ten.

    WHY IT CANNOT BE RECOVERED FROM THE SIGNAL FILES. The obvious estimator is the minimum of
    (host arrival - device timestamp) over a night: buffering is ONE-SIDED, so its minimum is the true
    offset, which is how NTP's minimum filter works. It was tried and it fails here, and the reason is
    in this file's sibling: `StreamWriter` records each sample's `phone` stamp BACK-TIMED across the
    packet from a single arrival. Every per-sample host stamp is therefore a derived quantity, and the
    lower edge of the distribution is smeared by the packet span rather than being an edge at all —
    measured, the minimum sits 27-115 ms below the 1st percentile, i.e. an outlier and not a floor.

    WHAT THIS RECORDS. The TRUE arrival instant of each PMD packet, beside the device timestamp of that
    packet's first and last sample. Nothing is derived and nothing is back-timed, so
    `min(arrival - first_sensor_ns)` has a real floor and the per-connection offset becomes measurable.
    `n_samples` is kept because the packet span is exactly the width of the smear this replaces.

    DELIBERATELY A SIDECAR, for the reason LinkLogWriter states: the vendor `*_ECG.txt` / `*_PPG.txt`
    layouts are a POSITIONAL contract that ECGDex/PPGDex/MotionDex parse by index, and adding a field to
    them silently corrupted consumers once already (2026-07-18). One extra file cannot.

    It is TELEMETRY, not physiology: it must never enter a `ganglior.node-export` as a metric.
    """

    def __init__(self, path: str, flush_interval: float = FLUSH_INTERVAL_S, fsync: bool = True):
        self.path = path
        self._health = _FlushHealth(path)
        # CAPTURE-FILESET-RESUME: a resumed set reuses this sidecar's name too — append, keep the header.
        # Torn-tail handling matches StreamWriter's (§3.5).
        _resume = torn_tail.cut_torn_tail(path)
        self._fh = open(path, "a" if _resume else "w", buffering=1 << 16, newline="\n")
        # ── `first_sample_idx` — THE RING'S OWN FRAME POSITION, APPENDED 2026-10-04 (E11) ───────────
        # The Polars stamp every packet with a device clock, so `first_sensor_ns` IS their frame
        # position and an arrival FLOOR falls out of `min(arrival - first_sensor_ns)`. The O2Ring has
        # no clock at all, so those two columns are blank for it (`write` already blanks `None` rather
        # than fabricating a 0) and without a position there is nothing to take the minimum against —
        # which is exactly why no corrected PAT hat could include the finger (residue
        # 2026-09-28-ring-has-no-arrival-floor-axis-so-no-corrected-pat-hat). The ring does supply its
        # own u32 stream offset per frame (`oxyii.ppg_stream_offset`), so that goes here: a POSITION in
        # samples, not a time, which is the honest thing the device actually knows.
        #
        # ⚠️ ONE FILE, ONE SHAPE — and the resume path is why this is not a one-line header change. A
        # resumed session re-opens this sidecar and appends; if the file on disk carries the OLD
        # six-column header, appending seven-column rows produces a file whose own header lies about
        # half its rows, and every consumer splitting on `;` reads the new column as part of the old
        # one. So the shape is read FROM THE FILE: a resumed six-column file keeps writing six columns
        # for the rest of its life, and only a fresh file gets the new column. A mixed file is the one
        # outcome that must not be possible.
        self._cols = 7
        if _resume:
            try:
                with open(path, "r", encoding="utf-8", errors="replace") as _h:
                    self._cols = _h.readline().count(";") + 1
            except OSError:
                self._cols = 6  # unreadable header: assume the older, narrower shape and never widen it
        else:
            self._fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx\n")
        # EXPOSED for the teardown that removes a header-only file: a resumed sidecar holds earlier
        # episodes' rows this writer's `rows` cannot see, so it is never removed (the rule the stream
        # writers have kept since 2026-09-12).
        self.resumed = _resume
        self.rows = 0
        self.rows_by: _collections.Counter[str] = _collections.Counter()  # the same count for each `meas` name
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()

    def write(
        self, arrival: _dt.datetime, device: str, meas, first_ns, last_ns, n_samples: int | None, first_sample_idx=None
    ) -> None:
        """`first_sample_idx` is OPTIONAL and LAST, so every existing caller is byte-identical: the
        Polars pass six arguments and get six columns' worth of content with a trailing blank, which is
        the same absence the two ns columns already use for a device that cannot supply them.

        `n_samples` may be None — a frame that did not decode has no sample count, and it is written
        BLANK like the two ns columns rather than as `0`, which would claim a frame carrying none (the
        §∅ rule this file states for every other absent value)."""

        def _f(v):
            return "" if v is None else str(v)  # blank, never a fabricated 0

        row = f"{_phone_ts(arrival)};{device};{_f(meas)};{_f(first_ns)};{_f(last_ns)};{_f(n_samples)}"
        # Six on a resumed six-column file (see __init__): the column is dropped rather than the file
        # being left self-contradictory. A caller that NEEDS the position must open a fresh file.
        if self._cols >= 7:
            row += f";{_f(first_sample_idx)}"
        landed = self._health.put(self._fh, row + "\n")
        if landed:
            self.rows += 1
            self.rows_by[meas] += 1
        now = _time.monotonic()
        if now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    def flush(self) -> None:
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
        except (OSError, ValueError) as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    def close(self) -> None:
        try:
            self.flush()
            self._fh.close()
        except (OSError, ValueError) as _e:
            self._health.failed(_e)

    @staticmethod
    def floor_ms(diffs_ms, q: float = 0.01):
        """The offset estimate, and whether it is a FLOOR or a smear — both, never one alone.

        NOT the bare minimum. Buffering is one-sided so the minimum is the estimator in principle, but a
        single anomalously early arrival — a scheduling artifact, a chrony step — moves it and nothing
        says so. A low QUANTILE is robust to that, and the GAP between the two is the diagnostic that
        made this sidecar necessary in the first place: on the back-timed per-sample stamps the minimum
        sat 27-115 ms below the 1st percentile, which is what a smeared edge looks like. A real floor has
        the two nearly coincident.

        Returns (estimate, spread), where spread = quantile - min. Small spread ⇒ a genuine floor and the
        estimate is usable; large spread ⇒ the edge is smeared and the number must NOT be spent as an
        offset. Callers are expected to check the second value; returning only the first is how the
        earlier attempt produced a confident answer from noise.
        """
        vals = sorted(v for v in diffs_ms if v is not None and v == v)
        if len(vals) < 100:
            return (None, None)  # too few to have an edge at all — refuse, do not guess
        lo = vals[0]
        qv = vals[min(len(vals) - 1, int(q * len(vals)))]
        return (qv, qv - lo)

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return self._health.failures

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        return self._health.fsync_max_ms


def _unlink_owned(paths: list[str]) -> None:
    """Remove the files of a discarded writer. A header-only file that will not go stays on disk with 0
    rows: inert, and to fail the teardown over it would be worse. It is logged, so it is not silent."""
    for p in paths:
        try:
            os.remove(p)
        except OSError:
            _log.debug("could not discard the header-only %s", os.path.basename(p), exc_info=True)


class Spo2CsvWriter:
    """ViHealth-layout SpO2 CSV — `Time,Oxygen Level,Pulse Rate,Motion` with `HH:MM:SS DD/MM/YYYY`
    stamps, the exact shape OxyDex's oxydex-spo2 adapter reads (Clock Contract §2.4 vendor regex parses
    the stamp → floating tMs). One row per valid reading (~1/s). Used by the O2Ring/Viatom capture path."""

    def __init__(self, path: str, flush_interval: float = FLUSH_INTERVAL_S, fsync: bool = True):
        self.path = path
        self._health = _FlushHealth(path)
        # RESUME-AWARE (2026-09-12): a resumed file-set reopens the SAME path, so opening "w"
        # would truncate the very file it is resuming onto — #2166 already cost one writer that
        # way. Self-detecting like StreamWriter: a non-empty file means resume, append, and do
        # not re-emit the header. A torn last row goes first, as it does there: an append would fuse
        # two rows into one.
        _seed_ms = _last_spo2_ms(path)  # BEFORE the cut: a torn last row gives no seed
        _resumed = torn_tail.cut_torn_tail(path)
        # EXPOSED (2026-09-12): the teardown pruners consult `resumed` before `os.remove` — a resumed
        # file holds EARLIER episodes' rows that this writer's `rows` cannot see, and two files of a
        # live ring session were deleted tonight because only StreamWriter carried the attribute.
        self.resumed = _resumed
        self._fh = open(path, "a" if _resumed else "w", buffering=1 << 16, newline="\n")
        if not _resumed:
            self._fh.write("Time,Oxygen Level,Pulse Rate,Motion\n")
        # THE VALIDITY COMPANION (§∅, row `2026-12-02-ring-spo2-stream-has-no-validity-companion`).
        # Before this the ring's SpO2 was the fleet's one stream with no file beside it, so a reader
        # could only count rows and could never tell an unmeasured second from a covered one. The rule
        # is the CLOCK, not the value, and the table beside `CLOCK_GAP_MIN_S` measures why.
        self._runs = _ClockGapSidecar(path, "spo2", seed_ms=_seed_ms)
        self._n = 0
        # WHAT DATES THIS FILE (row `2026-09-22-filename-stamp-still-wrong-for-other-consumers`, part
        # (a)). The session start does not: the ring's name and its envelope both carry the moment the
        # capture process began, while the CSV's first row lands when the link is up and a reading is
        # valid. `StreamWriter._first_row_ms` exists for the same reason on the Polar rail.
        self._first_row_ms: float | None = None
        # WHAT ENDS IT (row `2026-10-27-the-live-ring-envelope-ends-a-file-by-one-episodes-row-count`).
        # The row count does not: one row per second holds only while every second lands, and a stall
        # inside one episode leaves the count short of the span. The last landed row is observed.
        self._last_row_ms: float | None = None
        self._flush_interval = flush_interval
        self._fsync = fsync
        self._last_flush = _time.monotonic()
        self._counted = True
        _writer_opened(self.path, id(self))

    def write(self, when: _dt.datetime, spo2, pr, motion: int) -> None:
        """`spo2` and `pr` may both be None — the ring reports values outside the physiologic range when
        it cannot read one (off the finger, poor perfusion).
        BLANK, never 0, for an absent value: a fabricated 0 is indistinguishable from a real reading
        (the rule OxyFrameLogWriter's docstring states, which this writer did not follow — capture.py
        passed `live["pr"] or 0`). Measured against the shipped OxyDex reader, `0` and blank are
        rejected IDENTICALLY (`parseInt('')` → NaN and `0 < 20` both `continue`), so this changes no
        downstream number — it stops the FILE asserting a pulse of zero that the ring never measured.
        Latent in practice: 0 occurrences across 110k rows of the real 2026-07-20..25 corpus.

        ⚠️ THE RULE APPLIES TO BOTH COLUMNS (audit F6, 2026-08-01). It was stated for `pr` and enforced
        only for `pr`: an absent SpO2 would have been formatted as the literal string `None` into the
        Oxygen Level column — not a fabricated 0, but not a blank either, and `parseInt('None')` is the
        same NaN by luck rather than by design. Both call sites in capture.py guard with
        `if spo2 is not None`, so this was never reached; the writer is where the rule is DOCUMENTED, so
        it is where it has to hold — the next caller does not read this docstring first."""
        stamp = when.strftime(_SPO2_STAMP)  # LOCAL civil (Clock Contract) — O2Ring/ViHealth format
        landed = self._health.put(
            self._fh, f"{stamp},{'' if spo2 is None else spo2},{'' if pr is None else pr},{motion}\n"
        )
        if landed:
            self._n += 1
            if self._first_row_ms is None:
                # read on the first row that LANDS, never on the first one handed over: a row the
                # health object could not persist left no sample in the file, so it cannot date it
                self._first_row_ms = _phone_ms(when)
            self._last_row_ms = _phone_ms(when)
            self._runs.stamp_step(when)  # landed rows only: the sidecar judges the file a reader opens
        now = _time.monotonic()
        if now - self._last_flush >= self._flush_interval:
            self.flush()
            self._last_flush = now

    def flush(self) -> None:
        """Force the buffered tail to the OS (flush) and to disk (fsync) — bounds crash/power-loss loss."""
        try:
            self._fh.flush()
            if self._fsync:
                self._health.fsync(self._fh)
        except Exception as _e:
            self._health.failed(_e)
        else:
            self._health.ok()

    @property
    def rows(self) -> int:
        return self._n

    @property
    def first_row_ms(self) -> float | None:
        """When this artifact's first LANDED row arrived, as floating wall-clock ms — or `None`.

        This is what dates the file, and the session start is not. `capture.py` takes `started = _now()`
        before it connects, and every ring filename derives from that one value; the CSV's first row
        lands once the link is up and the finger is read. A caller must never substitute the session
        start for an absent answer (§∅): a header-only file has no start to report, and `None` says so.

        A RESUMED file's first row is NOT this value. The writer reopens the same path in append mode,
        so this is the first row THIS instance landed while the file also holds an earlier session's
        rows — which is why the envelope drops it on a resume rather than dating a file to a time after
        it began."""
        return self._first_row_ms

    @property
    def last_row_ms(self) -> float | None:
        """When this artifact's last LANDED row arrived, as floating wall-clock ms — or `None`.

        This is what ends the file. `first_row_ms + rows * 1000` does not: a second with no landed row
        adds nothing to `rows` and still passes on the wall clock, so the derived end falls short of
        the last row by every stall inside the episode. A row the health object could not persist
        does not move it, for the reason it does not move `first_row_ms`."""
        return self._last_row_ms

    @property
    def paths(self) -> list[str]:
        """EVERY file this writer owns: the CSV and its validity companion (`StreamWriter.paths`)."""
        return [self.path, self._runs.path]

    def discard(self) -> None:
        """Close and unlink everything this writer owns, for a session that recorded no row. To remove
        `path` alone left a `_SPO2RUNS.csv` that said "examined, no gap" about a recording that does not
        exist (board #18903: 18 of 25 such files over 8 nights had no stream)."""
        self.close()
        _unlink_owned(self.paths)

    def close(self) -> None:
        self._runs.close()  # the companion's final line states what it examined, even over an empty file
        try:
            self.flush()
            self._fh.close()
        except Exception as _e:
            self._health.failed(_e)
        finally:
            if self._counted:
                self._counted = False
                _writer_closed(id(self))

    @property
    def flush_failures(self) -> int:
        """How many flushes and disk syncs have failed on this file. Surfaced beside `rows` in STATUS: `rows`
        counts what we were HANDED, this counts what may never have reached the disk."""
        return self._health.failures

    @property
    def rows_lost(self) -> int:
        """Rows whose `write` itself raised (ENOSPC/EIO at the buffer, or a notification that arrived
        after `close`). `rows` no longer counts them; this does. `rows + rows_lost` is what was handed."""
        return self._health.rows_lost

    @property
    def fsync_max_ms(self) -> float | None:
        """The longest disk barrier of this file, in ms. It runs on the worker, off the event loop (§S2).

        `None` until one completed. A barrier that failed gives no time: see `_FlushHealth`."""
        return self._health.fsync_max_ms


# Polar's sensor clock is nanoseconds since 2000-01-01T00:00:00Z, carried verbatim as the secondary
# column.
#
# A `polar_ns_to_t_ms(ns) -> ns / 1e6` helper lived here, described as deriving "the 'timestamp [ms]'
# PSL column (ms since the same epoch)". That is the OPPOSITE of the real format: PSL's `timestamp [ms]`
# is RELATIVE to the recording's first sample and fractional — which `_rel_ms` states, verified against
# a real H10 export, and which a byte-for-byte diff against the vendor corpus confirms (a written ECG
# row reproduces a real one exactly, leading `0.0` included). It had ZERO production callers and two
# tests pinning the absolute semantics, so it read as validated. Its own neighbour says what a future
# caller would have caused: ECGDex infers `fs` from that column's STEP, and absolute ms makes it read
# 143/125 Hz instead of 130. Removed rather than corrected — `_rel_ms` is the single implementation,
# and it is the one the writers already use.
POLAR_EPOCH = _dt.datetime(2000, 1, 1, tzinfo=_dt.timezone.utc)
