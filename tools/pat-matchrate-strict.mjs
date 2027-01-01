#!/usr/bin/env node
/*
 * tools/pat-matchrate-strict.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * PAT-UNDER-PERBLOCK-ALIGNMENT §4, open item 1:
 *   "A stricter `matchRate` whose chance floor is not 60 %. Until then the coupling leg is not
 *    evidence either way."
 *
 * WHY THE SHIPPED matchRate HAS A 60 % FLOOR — two independent reasons, and only the first is the
 * one the brief names:
 *
 *   (1) THE WINDOW IS WIDE RELATIVE TO A BEAT. Stage one accepts the first foot with a lag in
 *       [PHYS_LO=200, PHYS_HI=650] — a 450 ms window. At 75–85 bpm (RR ≈ 700–800 ms) a foot train
 *       with NO relationship to the R-peaks still lands in that window ~450/750 ≈ 60 % of the time.
 *
 *   (2) STAGE TWO IS SELF-REFERENTIAL, so it does not repair (1). It keeps beats whose lag is within
 *       LAG_TOL_MS=90 of a 30 s LOCAL MEDIAN — but that median is computed FROM the very lags being
 *       filtered. Feed it noise and the median tracks the noise, so the filter passes the noise too.
 *       A test whose reference is derived from the data it is testing cannot fail.
 *
 * This tool does NOT change `pat-gate.js` or the shipped statistic. It measures, next to each other:
 *   · legacy   — the shipped definition, ported verbatim from `pat-feasibility-worker.js`
 *   · strict   — acceptance anchored to a LEAVE-ONE-BLOCK-OUT median lag, window ±STRICT_W_MS
 *   · chance   — for BOTH, from circular-shift surrogates of the real foot train
 *
 * The surrogate is the load-bearing part. It preserves the foot train's own rate and clustering —
 * an idealised Poisson floor (1 − e^{−λw}) would understate chance wherever the feet are regular,
 * which for a pulse train is everywhere. Shifting circularly by ≫ one RR destroys the R↔foot
 * relationship and keeps everything else.
 *
 * WHY LEAVE-ONE-BLOCK-OUT. The strict statistic must not derive its reference from the beats it
 * scores (reason 2 above). Each block's acceptance centre is the median lag of the OTHER blocks, so
 * a night of noise has no self-consistent centre to find. That is the whole difference.
 *
 * This tool adds no signal processing of its own — it orchestrates already-committed DSP surfaces —
 * so it moves no bundle and no manifestHash (same rationale as `tools/trio-batch.mjs`).
 *
 * PRIVACY. Reads the gitignored raw capture folder; emits DERIVED per-night scalars only. No raw
 * signal, no device serial, no filenames in the output.
 *
 * USAGE
 *   node tools/pat-matchrate-strict.mjs --dir uploads/trio            # every night found
 *   node tools/pat-matchrate-strict.mjs --dir uploads/trio --night 2026-07-20
 *   node tools/pat-matchrate-strict.mjs --dir uploads/trio --surrogates 200 --json
 *   node tools/pat-matchrate-strict.mjs --selftest                    # made-up trains, no folder
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { dissentStampOf, refpickOf } from './consensus-dissent-core.mjs';
import { CFD_FRAC, fractionAmplitudeIndex, halfAmplitudeIndex } from './pat-fiducial.mjs';
import { checkArgv, isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { snapshotNights, populationVerdict, notANight, coverageIdentity } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { trioFoldDir } from './trio-dir.mjs';

/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────
   Row 2026-11-02-no-caller-hands-the-shared-pat-foot-extractor-its-sidecar: the foot extractor has
   taken a `runsText` validity sidecar since the PAT foot ports landed, and this caller handed it
   none, so a blanking run the box recorded reached the foot detector as signal — a flat rail is a
   plausible diastole, and no reader could tell it from one. `readRunsSidecar` names which of four
   things happened per stream, and the tally prints beside the numbers: §∅, reduced coverage
   annotates, and an ABSENT sidecar is validity UNKNOWN for that stream, never a clean one. Most of
   this corpus predates the writer, so most streams read `absent` and parse exactly as they did
   before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

// the repo's own ESM→classic shim, so a DSP's `export const` tail does not break the vm realm
const DexBuild = createRequire(import.meta.url)('./build-core.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const JSON_OUT = argv.includes('--json');
/* AN UNKNOWN FLAG STOPS THE RUN BEFORE IT ASKS FOR A FOLDER. Without the refusal, a flag that this
   tool did not know ran the whole study on the default folder and exited 0. */
const ARGV_SPEC = { valued: ['--dir', '--night', '--surrogates'], boolean: ['--json', '--selftest', '--verdict-sample'] };
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'pat-matchrate-strict' });
// Another module imports this file, so it asks for the folder only when it is the program that runs.
const DIR = isCliEntry(import.meta.url) ? arg('--dir', argv.includes('--selftest') ? null : trioFoldDir(ROOT, { flag: '--dir' })) : null;
const ONLY = arg('--night', null);
const N_SURR = +arg('--surrogates', 100);

/* Shipped constants — ported, not re-derived. If `pat-feasibility-worker.js` moves these, this
   tool's `legacy` column stops describing the shipped statistic, which is the point of pinning
   them here rather than re-reading them: a silent divergence would make the comparison a lie. */
const LAG_SEARCH_MS = 2000,
  LAG_TOL_MS = 90,
  BIN_MIN = 5,
  PHYS_LO = 200,
  PHYS_HI = 650;
/* The strict window. ±40 ms is ~1/9 of an RR, so the geometric floor is ~11 % rather than ~60 %.
   It is also wider than the 8–45 ms residIQR this corpus shows on clean nights, so it is not so
   tight that a genuinely coupled night fails it for arithmetic reasons. */
const STRICT_W_MS = 40;
const BLOCK_MS = BIN_MIN * 60000;

function median(a) {
  if (!a.length) return NaN;
  const b = Float64Array.from(a).sort();
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}
function quantile(a, q) {
  if (!a.length) return NaN;
  const b = Float64Array.from(a).sort();
  const i = (b.length - 1) * q,
    lo = Math.floor(i),
    hi = Math.ceil(i);
  return lo === hi ? b[lo] : b[lo] + (b[hi] - b[lo]) * (i - lo);
}

/* ── the headless DSP realm (same co-load contract as tools/trio-batch.mjs) ───────────────────── */
let ECGDSP, PPGDSP, PATAlign, DexClock, PATGate;
function loadDsps() {
  if (ECGDSP) return;
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.__DEX_NAMESPACED__ = true;
  const ctx = vm.createContext(sandbox);
  // clock.js FIRST — the delegating DSPs alias DexClock.parseTimestamp at load (CLAUDE.md §Clock Contract)
  for (const f of ['clock.js', 'kernel-constants.js', 'pat-align.js', 'pat-gate.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js']) {
    const p = join(ROOT, f);
    if (!existsSync(p)) throw new Error('module not found: ' + f);
    vm.runInContext(DexBuild.classicify(readFileSync(p, 'utf8')), ctx, { filename: f });
  }
  ECGDSP = ctx.ECGDSP || (ctx.ECGDex && ctx.ECGDex._bare);
  PPGDSP = ctx.PPGDSP || (ctx.PpgDex && ctx.PpgDex._bare);
  PATAlign = ctx.PATAlign;
  /* ∅ THE REFUSAL #4069 PORTED HERE COULD NEVER RUN: `pat-gate.js` was loaded into the realm and
     `PATGate` was bound nowhere, so the first pinned span threw `PATGate is not defined` at every
     one of the nine tools that import `ppgFootTimes`. Measured 2026-11-02 on a ring fragment, by
     asking for the recompute leg: the sidecar leg never fired because no reachable night carries a
     `_PPGRUNS.txt` companion, so the throw sat under a branch nothing entered. Bound and asserted
     below, where a missing module is a named refusal rather than a ReferenceError mid-record. */
  PATGate = ctx.PATGate;
  DexClock = ctx.DexClock; // the Clock Contract's parser, so a sibling never hand-rolls a stamp regex

  for (const [n, v] of Object.entries({ ECGDSP, PPGDSP, PATAlign, DexClock, PATGate })) if (!v) throw new Error('pat-matchrate-strict: ' + n + ' did not load into the headless realm');
}

/* ── beat derivation: ported from pat-feasibility-worker.js ───────────────────────────────────────
   `opts.axis` (omitted ⇒ `counter`, the default since the PR #4783 flip):
     'linear' — R time = t0Ms + i/fs·1000, the historical form, explicit opt-in only. `fs` may carry the DSP's
       single-RATE host correction; a step or any non-linear divergence stays in the times.
     'piecewise' — R time = rec.tMsAt(i), the DSP's own host-disciplined position map (raw device
       rate + hostAxis interpolation; ecgdex-dsp.js builds it — H_axis pre-registration,
       PPG-FOOT-PLACEMENT-FOLLOWUPS §1). REPLACE-not-stack is the DSP's construction, not this
       tool's arithmetic: tMsAt rides fsDevice (pre-ppm), so the linear component is never counted
       twice. The map is live only when a real, independent second clock exists (`tMsCorrected`);
       a caller MUST read `tMsCorrected` and treat false as a refusal to discipline — the returned
       times are then plain device-axis, honestly, never a silent zero-correction "success".
   The return also carries `maxStepMs` (a step is reported, never corrected — a mid-file step
   smears across one anchor gap under piecewise and can move a half-mode) and `independent`.
   Sortedness after the transform is ASSERTED: hostAxis bounds slope, but the assertion is free
   and a non-monotonic train would silently break every downstream nearest-forward match. */
/* ── THE COUNTER AXIS: an R-peak's time from the H10's own sample counter ────────────────────────────
   `t0Ms + i/fs` assumes ONE sample rate for the whole file. The H10's is not one rate: on 2026-09-25 it
   ran 130.027–130.033 samples per device-second while worn and 129.92–130.00 once the strap was off
   (05:40 onward) — no sample lost, the counter has no step. `fs` is the whole-file mean, so every worn
   beat is timed 68 ppm fast; by 05:40 the ECG train is 1.68 s ahead of its own counter and of the PPG
   trains, and nearest-forward pairing turns that ramp into a sawtooth PAT "drift" that wraps once per
   RR. Over the stored H10 files without a resync the index↔counter gap reaches 2.8 s (2026-09-22).
   ECGDex's `analyze` already times beats on the counter (`beatAxis = 'device-counter'`); this is the
   same axis for the PAT tools. The single-RATE host correction is kept exactly as `fs` carried it
   (scaled by ppm when `hostAxis.applied`), and the piecewise host interpolation is NOT added:
   PPG-FOOT-PLACEMENT-FOLLOWUPS §1 measured that it injects host-anchor noise and degraded the oracle
   on 2 of 3 box nights. No usable counter ⇒ the index form, for that beat and (sortedness asserted) the train. */
function ecgCounterTimeMs(rec, pos) {
  const dev = typeof rec.devMsAt === 'function' ? rec.devMsAt(pos) : null;
  if (dev == null || !Number.isFinite(dev)) return rec.t0Ms + (pos / rec.fs) * 1000;
  const ha = rec.hostAxis;
  const scale = ha && ha.applied === true && Number.isFinite(ha.ppm) ? 1 + ha.ppm * 1e-6 : 1;
  return rec.t0Ms + dev * scale;
}
/* THE AXIS ARITHMETIC, ONE COPY ────────────────────────────────────────────────────────────
   Row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock names three PAT tools that time R
   peaks through a private `t0 + i/fs`, so no axis request can reach them: the H10's samples per
   counter second is not one number (130.027-130.033 worn, 129.92-130.00 once the strap is off), and
   the index form times the worn beats fast by the off-body share of the file. This function is the
   ONE place that maps sample positions to wall-clock ms. `ecgRpeakTimes` below calls it, and so does
   every ECG reader in `tools/` that times a peak, down to the one declared exclusion named below.
   THE ROW'S CENSUS NAMED THREE TOOLS AND THE TREE HELD TEN SITES. A scan of the whole tools tree on
   2026-11-11 read 10 index-form sites over 9 ECG readers, against the 3 the row names, and
   `beat-correspondence.mjs` was never among them although it declares a port of the same source
   function. Eight of the nine route here since 2026-11-13, and the ninth is
   `trio-fold-merge.mjs`, which converts a record LENGTH to an end time rather than a peak position.
   The suite's `pat · ecg-axis · census` group holds that one name as a declared exclusion and lets
   the baseline shrink only. A second leg reads the residual index form INSIDE every routing file,
   because a name leaves the baseline the moment the import lands, half-converted or not. The
   DEFAULT for each tool is an owner and PAT-program decision, because flipping one moves every
   number it published, so every converted caller asks for `linear` by name.
   It is PURE in `rec` — `t0Ms`, `fs`, `tMsAt` and `devMsAt` all ride on the parsed record — so a
   caller that already built its own headless realm imports it without loading a second DSP spine.
   The DEFAULT is `counter` since the flip (PR #4783, owner-accepted): omitted `opts.axis` times
   beats on the H10 sample counter. Owner ruling 2 (2026-11-06) was measure first — the flip waited
   on the measurement, and `linear` stays available as an explicit opt-in. */
/* ── A CALLER WITH AN AXIS KNOB NAMES ITS AXIS ────────────────────────────────
   `tools/pat-window-oracle.mjs` and `tools/pat-drift-attribution.mjs` turned their own
   `--ecg-axis linear` into `undefined`, which meant `linear` while `linear` was the default.
   The PR #4783 flip moved the default to `counter`. Both tools then computed on the counter axis
   and printed a `linear` header over it. Measured 2026-11-14 on one box night: the two axis legs
   printed identical rows under two different headers, so the linear axis sat unreachable through
   those tools and nobody could re-read the pre-flip numbers.
   `axisOpts` refuses a nameless axis, so a knob cannot spell the default again. An omitted opts
   object still takes the default, which is what the knobless callers want. */
function axisOpts(axis, extra) {
  if (axis !== 'linear' && axis !== 'piecewise' && axis !== 'counter') {
    throw new Error('axisOpts: axis is linear, piecewise or counter, never ' + String(axis) + ' \u2014 omit the opts object to take the default');
  }
  return { ...(extra || {}), axis };
}

function rPeakTimesOnAxis(rec, positions, opts) {
  const axis = opts && opts.axis ? opts.axis : 'counter';
  if (axis !== 'linear' && axis !== 'piecewise' && axis !== 'counter') throw new Error('rPeakTimesOnAxis: axis is linear, piecewise or counter, never ' + axis);
  const piecewise = axis === 'piecewise';
  const counter = axis === 'counter';
  if (piecewise && typeof rec.tMsAt !== 'function') throw new Error("rPeakTimesOnAxis: the piecewise axis needs the record's own tMsAt");
  const t = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i++) t[i] = piecewise ? rec.tMsAt(positions[i]) : counter ? ecgCounterTimeMs(rec, positions[i]) : rec.t0Ms + (positions[i] / rec.fs) * 1000;
  /* The linear axis is monotone in the index by construction, so only the two device-clock forms can
     break sortedness, and a train that broke it is a wrong answer rather than a noisy one. */
  if (piecewise || counter) {
    for (let i = 1; i < t.length; i++) if (!(t[i] >= t[i - 1])) throw new Error(`${axis} ECG axis broke sortedness at beat ${i}`);
  }
  return t;
}
/* ── @port-from pat-feasibility-worker.js#ecgRpeakTimes ──────────────────────────────
   @port-sha ac6188adb84e
   RECONCILED 2026-12-29 against that source text, for the mark of a wide PVC. The worker now gives the
   samples before the filter (`oriented.samples`) to `refinePeaks`. PORTED 2027-01-01 (residue row
   2026-12-29-the-strict-pat-tool-refines-r-peaks-by-the-old-rule): the `refine` option of this copy
   now gives them too. A published number that used `refine` keeps the old rule until somebody runs it
   again: the window oracle since 2026-09-21, and `pat-mode-posture.mjs`.
   RECONCILED 2026-12-28 against that source text, for an empty confidence map. The worker returns one
   more field, `artifactGateReason`, and no beat moves. NOT PORTED: this copy runs no artifact gate, so
   it has no reason to give.
   RECONCILED 2026-12-28 against that source text, for holes and recorded seams. The worker now counts
   its confidence, its artifact seconds and its blanked seconds on the time axis of the beats, and it
   publishes `endMs`, `holes` and `seams`. This copy counts no such second. The rule that
   times a beat did not change, so no beat time of this copy changes.
   RECONCILED 2026-12-27 against that source text, for the inverted lead. The worker takes its first
   beats from `ECGDSP.detectOriented`, and this copy does the same. NOT PORTED: the field `mainWave`
   of the result, which no caller of this copy reads.
   RECONCILED 2026-12-24 against that source text. The worker's leg now publishes the reason of an
   artifact gate that did not run (`artifactGateReason`) and `null` seconds for it. This copy runs no
   artifact gate, so no line of it changes and no number it publishes moves.
   RECONCILED 2026-12-02 against that source text, for Tern batch 12 row P-1. The worker's leg asked
   `ecgAxisAvailable` before it timed a beat: a record with no `tMsAt` or no `devMsAt` falls to the
   mean rate, and the leg now publishes the axis it USED, the axis the caller asked for, a named
   reason when the two differ, and the beats a counter could not place. THIS COPY NEEDS NO CHANGE:
   `rPeakTimesOnAxis` REFUSES an axis the record cannot serve rather than falling back, which is the
   stronger half of the same rail, and a caller here names its axis and holds the answer already (the
   deviation declared above). So no number this tool publishes moves.
   RECONCILED 2026-11-26 against that source text, for row
   2026-11-26-the-pat-worker-holds-a-knobless-piecewise-ecg-axis. The worker's leg gained `opts.axis`
   at position three, over the three axis names this copy already carries, and it gained the
   sortedness refusal the shared `rPeakTimesOnAxis` has held since #4783. THE TWO DEFAULTS DIFFER BY
   DESIGN: the worker keeps `piecewise`, the axis its pages shipped, and this copy keeps `counter`.
   A flip on either side moves published numbers, so each default stays a PAT-programme and owner
   call. The worker also publishes `ecgAxis` beside its train. DELIBERATELY NOT PORTED: a caller here
   names its axis through `axisOpts` and already holds the answer, while the worker's own consumers
   carried no request at all, which is the row's defect.
   RECONCILED 2026-11-05 against that source text, for row
   2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. The worker's leg now publishes a
   validity record on all three companion states rather than a bare `null`, and holds its unmeasured
   union at `null` where the companion's rows went unplaced. The `blanking` block below already
   carried both facts — `sidecar: 'absent' | 'read' | 'unplaced'` with `null` sizes beside the parser's
   own reason — so this copy reconciles with no code change. The worker's `validity` record serves the
   worker's own consumers, which is why it stays outside this port.
   PORTED 2026-11-05 for row 2026-11-03-the-ecg-leg-of-the-shared-pat-extractor-takes-no-sidecar.
   The worker's leg takes the `_ECGRUNS.txt` bytes and drops every R peak inside a span the box
   recorded as measuring nothing. This copy took no sidecar at all, so eleven call sites ran
   `parseECG(text)` bare and a blanking run reached the detector as signal. `ppgFootTimes` below has
   taken its sidecar since #4069, and that asymmetry is what the row names.
   POSITION TWO IS TYPED, NEVER RE-ORDERED. `opts` already held that slot and carries `axis` and
   `refine`, so a sidecar appended there would read as an axis request — the row's own warning. A
   STRING is the sidecar, which matches the worker and `ppgFootTimes`; an OBJECT is `opts`, which is
   what every existing caller passes; `opts.runsText` carries the bytes for a caller that prefers the
   field. Anything else refuses by name.
   ∅ `blanking.nDropped` reads `null` when no sidecar reached this leg and `0` when one arrived and
   named no run. An absent sidecar is validity UNKNOWN, never a clean stream, so the two states never
   share a number. A sidecar whose rows no fragment placed reads `sidecar: 'unplaced'` with its own
   reason, because `parseECG` nulls `blankingSpans` there rather than publishing an empty set.
   DELIBERATELY NOT PORTED: the worker's `unmeasuredSec`, `beatSQI` and `validity` block serves its
   own consumers, and a port is not a merge. */
function ecgRpeakTimes(text, runsTextOrOpts, optsThird) {
  let runsText = null,
    opts = optsThird || null;
  if (typeof runsTextOrOpts === 'string') runsText = runsTextOrOpts;
  else if (runsTextOrOpts && typeof runsTextOrOpts === 'object' && !Array.isArray(runsTextOrOpts)) {
    if (optsThird) throw new Error('ecgRpeakTimes: opts arrived at position two and position three');
    opts = runsTextOrOpts;
  } else if (runsTextOrOpts != null) {
    /* The sidecar's NAME is spelled on its own line, away from the throw: the sidecar-path reader in
       `tests/trio-fold-validity-tests.mjs` asks whether a line naming `…RUNS.txt` also BUILDS a path,
       and a concatenated message on one line reads as exactly that. */
    const want = '_ECGRUNS.txt bytes (a string) or opts (an object)';
    throw new Error('ecgRpeakTimes: position two is the ' + want + ', never a ' + typeof runsTextOrOpts);
  }
  /* A key the caller WROTE must carry a name: a hand-built `{ axis: undefined }` reads as an
     omission and takes the default, which is the defect above in its other spelling. */
  if (opts && 'axis' in opts && !opts.axis) axisOpts(opts.axis);
  if (runsText == null && opts && typeof opts.runsText === 'string') runsText = opts.runsText;
  const rec = runsText ? ECGDSP.parseECG(text, { runsText }) : ECGDSP.parseECG(text);
  if (rec.t0Ms == null) throw new Error('ECG file carried no phone timestamp.');
  /* The one road to the first beats, as in the worker: on a lead whose main wave points down, the places come from a
     copy with the opposite sign. */
  const oriented = ECGDSP.detectOriented(rec.int16, rec.fs);
  const bp = oriented.bp;
  const detected = oriented.peaks;
  /* The rail leaves BEFORE the refinement and the axis arithmetic, which is the worker's order: a
     peak inside a recorded blanking run is no beat at all, so it never reaches a judgement that
     would weigh it. `runRanges` reads `{ first, n }` sample indices and answers [] for a null set,
     so the no-sidecar path drops nothing and every existing number stands. */
  const sawSidecar = !!rec.runsSidecar;
  const unplacedWhy = typeof rec.blankingSpansReason === 'string' && rec.blankingSpansReason ? rec.blankingSpansReason : null;
  const blankRanges = PATGate.runRanges(rec.blankingSpans);
  const blanked = PATGate.dropInRuns(detected, blankRanges);
  const peaks = blanked.kept;
  /* `refine`: sub-sample R positions through `ECGDSP.refinePeaks` (exported in #2487 for
     `pat-feasibility-worker.js`, which took them the same day). Without it this leg quantises every
     R to a whole sample — 7.7 ms at 130 Hz — on an axis whose PPG side has been fractional since
     `timeAt`. OFF by default HERE. Two callers turn it on: `pat-window-oracle.mjs` (its default since
     2026-09-21, `--no-ecg-refine` turns it off) and `pat-mode-posture.mjs`.
     The fourth argument is the trace that gave the peaks, as at both calls in the worker. With it, a wide
     PVC keeps its mark on its main wave. Without it, the mark goes to the older rule's side of the beat. */
  const refined = opts && opts.refine && typeof ECGDSP.refinePeaks === 'function' ? ECGDSP.refinePeaks(bp, peaks, rec.fs, oriented.samples).refIdx : null;
  const posAt = (k) => (refined && Number.isFinite(refined[k]) ? refined[k] : peaks[k]);
  const positions = new Float64Array(peaks.length);
  for (let i = 0; i < peaks.length; i++) positions[i] = posAt(i);
  const t = rPeakTimesOnAxis(rec, positions, { axis: opts && opts.axis ? opts.axis : null });
  return {
    t0Ms: rec.t0Ms,
    fs: rec.fs,
    durSec: rec.durSec,
    times: t,
    n: peaks.length,
    nDetected: detected.length,
    blanking: {
      sidecar: sawSidecar ? (unplacedWhy ? 'unplaced' : 'read') : 'absent',
      reason: unplacedWhy,
      nRanges: sawSidecar && !unplacedWhy ? blankRanges.length : null,
      nDropped: sawSidecar && !unplacedWhy ? blanked.nDropped : null
    },
    refined: !!refined,
    tMsAt: rec.tMsAt,
    tMsCorrected: !!rec.tMsCorrected,
    independent: rec.hostAxis ? rec.hostAxis.independent : null,
    maxStepMs: rec.hostAxis ? rec.hostAxis.maxStepMs : null,
    axisAnchors: rec.hostAxis && rec.hostAxis.anchors != null ? rec.hostAxis.anchors : null,
    axisReason: rec.hostAxis && rec.hostAxis.reason ? rec.hostAxis.reason : null
  };
}
/* ── @port-from pat-feasibility-worker.js#ppgFootTimes ─────────────────────────────
   @port-sha e8a7c8c6ae83
   RECONCILED 2026-12-28 against that source text, for holes and recorded seams. The worker now counts
   its confidence and its unmeasured seconds on the time axis of the feet, and it publishes `endMs`,
   `holes` and `seams`. This copy counts no such second. The rule that times a foot did not change,
   so no foot time of this copy changes.
   RECONCILED 2026-12-27 against that source text. The worker now reads the beat quality at whole
   samples, and with one voting channel it reads it on the voter. This copy reads no beat quality,
   so no line of it changes.
   RECONCILED 2026-12-25 against that source text, for PG-1. The parse marks the rows that it could
   not place at a clock step in `rec.stepAbsent`. The worker drops each foot that touches one, on the
   held leg and on the raw leg. This copy drops the same feet, through `dropGapFeet`.
   RECONCILED 2026-12-22 against that source text. The worker refuses a recording whose rows are ALL
   device markers, because the hold then fills every row with 0. This copy refuses it too, with the
   same reason, and its raw leg still runs.
   RECONCILED 2026-12-11 against that source text, for decision #14808 (Heron). The worker's mask is
   the DEFAULT now, and an explicit `opts.holdGaps === false` is the opt-out. Brief
   `PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md` §3.3 pre-stated a paired bar against the H10 R-peak
   and §3.4 ran it over 95 scored nights, which prices the hold at -0.68 ms per matched foot. A
   movement bar cannot referee a correctness question, and the ring writes the marker rows itself.
   This copy carries the same default, so the copies hold one rule.
   PORTED 2026-12-01 for decision #10704 (Kestrel). The worker's mask read OPT-IN then: a truthy
   `opts.holdGaps` holds the O2Ring marker rows over before `detectChannel` and drops every foot
   that touches one (`PPGDSP.gapBeats`). Absent, the leg is RAW, as it was before 2026-11-30. #6366
   (decision #10512) had made the mask the default; the full corpus census then moved 338 of 869
   judged ring recordings past the bar Wren pre-stated on 2026-09-26. This copy gates both steps on
   the same switch, through `holdOverGaps` / `dropGapFeet` from `pat-matchrate-strict.mjs`, so the
   copies hold one rule.
   RECONCILED 2026-11-26 against that source text, for the four-site PAT unit. The worker gained
   three options, OPTIONAL and LAST in the signature: `sign` forces the channel polarity,
   `footHiHz` re-times the foot in a narrower band, and `seamsText` carries the stream's own seam
   sidecar. DELIBERATELY NOT PORTED. Only the forehead corner supplies them, and that corner lives
   in the worker alone — no caller of this copy reads a headband frame log. With all three absent
   the worker runs every line below as it did, so no published number moves. The source's own
   `parsePPG` call carries `seamsText` beside `runsText` inside the SAME guarded ternary this copy
   holds, because the validity ratchet reads a companion only in a call's own argument list. A copy
   passing `runsText` alone reaches the same parse, so the shape stays as written below.
   RECONCILED 2026-11-25 against that source text, for row
   2026-09-26-pat-finger-feet-detected-on-unmasked-156-rows. The worker gained an optional
   `opts.holdGaps`, which holds the sentinel gaps over before `detectChannel` the way the node's
   `analyze` already does, plus `gapSamplesHeld` / `wouldHoldGapSamples` on its record.
   DELIBERATELY NOT PORTED, and the reason is the census rather than the cost: `tools/pat-mask-census.mjs`
   loads the WORKER into a vm and calls both legs there, because a move measured over a copy measures
   a third pipeline (`tools/pat-pinned-move.mjs` states that rule and this unit follows it). So no
   caller of this copy needs the switch, and porting it would put a second unexercised hold in the
   tree. The unconditional half IS visible here: with the switch absent the worker holds nothing, so
   every line below still runs as it did and no published number moves.
   This copy is the EXPORTED one and nine tools import it. None of them asks about the hold today; a
   caller that needs it earns the port then, with its own reconciliation.
   RECONCILED 2026-11-06 against that source text, for row
   2026-11-05-the-two-bundle-workers-still-discard-the-polarity-return. The worker now reads the
   polarity signs BEFORE the pass and keeps the return as a stamp, which is the shape this copy
   already ran, so no line here changed. One difference remains, and it is the LANE: this copy
   labels through the node core, the worker through the browser `consensus-dissent.js`.
   `tests/dex-tests.js` holds the two vocabularies and all five shapes equal over a planted sign
   table, so a lane that renamed an abstention reds rather than drifting.
   PORTED 2026-11-05 for row 2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. The worker
   now SIZES an unconfirmed span set without consuming it, and this copy runs the same count:
   `annotateOnly` below builds the ranges, walks the feet and keeps every one. The default still never
   flips, so every time this copy publishes holds. The worker's `validity` / `unmeasuredSec` block
   stays outside the port for the reason the header already gives.
   RECONCILED 2026-11-03 against that source text, for row
   2026-11-01-the-consensus-polarity-wiring-reached-one-of-ten-callers. The worker now applies the consensus
   polarity decision, in the place and the order this copy applies it: after the per-channel
   detection and BEFORE the reference pick. The difference this block recorded in the other
   direction is therefore closed, and both sides run one polarity rule.
   RECONCILED 2026-11-02 against the pre-polarity source text, for row
   2026-11-01-the-pat-foot-ports-cannot-run-the-recompute-counterfactual. The worker's optional
   `opts.pinnedFromRecompute` now lives here, so this copy runs the counterfactual the switch exists
   to run. `opts` is OPTIONAL and LAST per §🧪, and absent or false every line below runs as it did,
   so no published number moves. The switch is reachable because this copy is EXPORTED: nine tools
   import it, and each can now ask how far the foot set moves.
   READ against the pre-switch text on 2026-11-01, for row
   2026-11-01-the-pat-foot-ports-stand-behind-the-shipped-definition. #4069's pinned-span refusal now
   lives here: a consensus foot every channel was pinned through was measured by nothing and is
   refused, while one pinned channel of three is reduced COVERAGE and is annotated (§∅). `runsText`
   is OPTIONAL and LAST per §🧪, so a caller handing over no `_PPGRUNS.txt` gets the record this copy
   has always returned. This tool's own call site hands over none today, which row
   2026-10-17-sample-parsers-called-without-their-sidecar holds.
   The `timeAt` interpolation below is the direction the port ran the OTHER way: the worker took it
   from this copy in #4069, and its comment says so.
   DELIBERATELY NOT PORTED. The worker's `beatSQI` / `beatConfidence` / `unmeasuredSec` / `validity`
   block serves the worker's own consumers; a port is not a merge.
 */
/* ── @port-from pat-feasibility-worker.js#holdOverGaps ─────────────────────────────
   @port-sha ff84b2e75fa1
   ZERO-ORDER HOLD OVER THE O2RING MARKER ROWS, the node's `ppgdex-dsp.js holdOverGaps` rule, which
   `PPGDSP` keeps private. The worker's ES5 copy is the reconciled one, so this copy pins that text.
   The hold only gives the filter a finite number; `dropGapFeet` below removes every foot that rests
   on a held sample. EXPORTED: `pat-literature-spec.mjs` and `beat-correspondence.mjs` call it, so the
   three copies hold one rule. */
function holdOverGaps(x, gap) {
  const y = Float32Array.from(x);
  let last = null;
  for (let i = 0; i < y.length; i++) {
    if (!gap[i]) {
      last = y[i];
      continue;
    }
    if (last !== null) y[i] = last;
  }
  if (gap[0]) {
    let first = null;
    for (let i = 0; i < y.length && first === null; i++) if (!gap[i]) first = y[i];
    for (let i = 0; i < y.length && gap[i]; i++) y[i] = first !== null ? first : 0;
  }
  return y;
}
/* §∅ A FOOT THAT TOUCHES A MARKER IS NOT A MEASUREMENT. The node's own `PPGDSP.gapBeats` names the
   feet; `peaks`, `feet` and `agree` are index-parallel, so all three are cut with one index list.
   Returns `{ cons, dropped }`: `dropped` is `null` when no mask exists (nobody looked), else a
   MEASURED count, 0 included. `gapBeats` is passed IN, because each importing copy loads its own
   DSP realm and this module's `PPGDSP` may never have been loaded there. */
function dropGapFeet(cons, gap, gapBeats) {
  if (!gap) return { cons, dropped: null };
  const bad = gapBeats(cons.peaks, cons.feet, gap);
  if (!bad.size) return { cons, dropped: 0 };
  const keep = [];
  for (let k = 0; k < cons.feet.length; k++) if (!bad.has(k)) keep.push(k);
  const cut = (arr) => (arr ? keep.map((k) => arr[k]) : arr);
  return { cons: { ...cons, peaks: cut(cons.peaks), feet: cut(cons.feet), agree: cut(cons.agree) }, dropped: bad.size };
}
function ppgFootTimes(text, runsText, opts) {
  const rec = runsText ? PPGDSP.parsePPG(text, { runsText }) : PPGDSP.parsePPG(text);
  if (rec.t0Ms == null) throw new Error('PPG file carried no phone timestamp.');
  /* With `opts.holdGaps` the marker rows are held over before ANY detection, the polarity
     re-detection included, so the consensus never mixes a raw channel with a held one. */
  const hold = !(opts && opts.holdGaps === false);
  /* ∅ All rows are markers, so the hold has no good sample and would write 0 in every row. */
  if (hold && rec.gap && rec.gap.length && rec.gap.every((g) => g)) throw new Error('every PPG sample is a device marker, so the file holds no measured sample.');
  const chIn = hold && rec.gap ? rec.ch.map((c) => holdOverGaps(c, rec.gap)) : rec.ch;
  const per = chIn.map((c) => PPGDSP.detectChannel(c, rec.fs));
  /* CONSENSUS POLARITY — the node's `analyze` applies this and THIS TOOL CHAIN DID NOT, so every PAT
     measurement ran on per-channel polarity guesses the shipping node would have overruled.
     `orientByRise` decides each channel independently, and on a split night the dissenting channel is
     detected UPSIDE DOWN: its "feet" are peaks, ~half a cardiac cycle out. Measured on the box nights
     behind the ΔPAT work — 2026-08-14 splits [+1,+1,-1] while 08-13/15/16 are unanimous — and 08-14 is
     exactly the night that produced the first arousal-shaped dip index and a sub-chance Katz fraction.
     PPG-FOOT-PLACEMENT §0 is the same defect one layer down (`orient` vs `orientByRise`); this is its
     WIRING half: a fix that ships in the node but never reaches the tools measuring it.
     `applyConsensusPolarity` re-detects exactly the dissenters with the majority sign, and is a no-op
     on a unanimous set. */
  /* ∅ A COUNT OF ZERO IS FOUR DIFFERENT FACTS, so the SHAPE travels beside it: unanimous, a 1-1 tie,
     channels carrying no sign and a single-channel stream all leave `flipped` at 0, and only the
     first means the channels agreed. The signs are read BEFORE the pass — after it the dissenter
     carries the majority sign and every stream reads unanimous (row
     2026-11-04-pat-figures-were-published-under-the-overruled-polarity). */
  const vote = PPGDSP.polarityVote(per, rec.fs);
  const polaritySigns = vote.signs;
  const flipped = PPGDSP.applyConsensusPolarity(per, (i, sgn) => PPGDSP.detectChannel(chIn[i], rec.fs, sgn), rec.fs);
  const polarity = dissentStampOf(polaritySigns, flipped, vote.maj);
  /* The reference pick, NAMED at the site so the census reads a declaration rather than a loop
     shape, and a tie stops hiding: `consensus-dissent-core.mjs#refpickOf`. The rule here is
     `GUARDED_RULE`: pulse-band SNR through `pickChannel`, then `harmonicOutlierRefIdx` moves the pick
     onto a coherent majority. It is NOT the shipped rule. Since #6915 `analyze` also applies
     `voterRefIdx`, which leaves a channel that placed no plausible cadence (`SHIPPED_RULE` in
     `consensus-refpick-dissent.mjs`). Each published PAT figure was measured under the guarded rule,
     so this site keeps it, and `refVoted` below says when the two rules part. The core holds no copy
     of either function, so this site injects both. A
     peak-count argmax named a different channel on 37 of 54 Verity nights - row
     2026-11-03-three-pick-rules-disagree-on-the-consensus-reference-on-thirty-seven-nights.
     `pickChannel` scores the RAW channels and pulse-band SNR is sign-invariant, so a pick taken
     after the polarity pass above still matches the order `analyze` ships.
     The §3a table in `PAT-UNDER-PERBLOCK-ALIGNMENT-2026-08-02-BRIEF.md` was measured under the
     peak-count argmax. This rig reproduces 2 of its 6 nights, so that table keeps its own rule
     line and its own numbers. */
  const refpick = refpickOf(per, 'snr-pick-guarded', {
    pickChannel: PPGDSP.pickChannel,
    harmonicOutlierRefIdx: PPGDSP.harmonicOutlierRefIdx,
    rec
  });
  const refIdx = refpick.idx;
  let cons = PPGDSP.consensusBeats(per, refIdx, rec.fs);
  /* THE EDGE IS READ ON THE CHANNEL THAT GAVE THE FEET (board #27297). With fewer than two voters
     `consensusBeats` returns the beats of the one voter, and the reference can be another channel. An
     amplitude crossing read there belongs to a waveform those feet never came from. `voterRefIdx`
     names the same voter, so no second copy of the rule stands here. With two or more voters the
     feet are cut on the reference itself, so the edge stays there. */
  const refVote = PPGDSP.voterRefIdx(refIdx, per, rec.fs);
  const refVoted = refVote.reason === null;
  const { nVoters, singleChannel } = cons;
  const edgeIdx = singleChannel ? refVote.idx : refIdx;
  const gapDrop = dropGapFeet(cons, hold ? rec.gap : null, PPGDSP.gapBeats);
  cons = dropGapFeet(gapDrop.cons, rec.stepAbsent, PPGDSP.stepAbsentBeats).cons;
  /* §∅ A FOOT EVERY CHANNEL WAS PINNED THROUGH IS NOT A BEAT — #4069, ported 2026-11-01.
     `rec.spans` is per optical channel and `parsePPG` publishes it with or without a sidecar, so the
     drop is gated on `pinnedCrossCheck`: the field that exists only where a sidecar was ingested.
     Consuming the in-JS recompute alone would move every existing PAT result, which is a claim about
     the recompute that row 2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed still holds.
     `opts.pinnedFromRecompute` is how a caller MEASURES that move instead of asserting it. The spans
     then come from the recompute `parsePPG` publishes on every path. A record that publishes no
     spans array ran no leg at all, so `recomputeRan` keeps "nobody looked" apart from "nothing was
     pinned" (§∅) and the sidecar leg's own arithmetic is untouched. */
  const fromRecompute = !!(opts && opts.pinnedFromRecompute);
  const recomputeRan = fromRecompute && !rec.pinnedCrossCheck && Array.isArray(rec.spans);
  /* ∅ AN UNCONFIRMED SPAN SET STILL HAS A SIZE — ported 2026-11-05 with the worker's own fix for row
     2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. Neither condition above decides
     whether a reader learns the MAGNITUDE, and the default path published `null` counts beside a
     `null` source — a record that cannot tell "the recompute would refuse nothing here" from "nobody
     sized it". `annotateOnly` builds the same ranges, walks the same feet and keeps every one, so the
     published times never move; the counts leave as `wouldDropAllPinned` / `wouldPartialPinned`. */
  const annotateOnly = !fromRecompute && !rec.pinnedCrossCheck && Array.isArray(rec.spans);
  const chRanges = [];
  if ((rec.pinnedCrossCheck || recomputeRan || annotateOnly) && Array.isArray(rec.spans)) {
    for (const sp of rec.spans) chRanges.push(PATGate.runRanges((sp && sp.spans) || []));
  }
  const chCursors = chRanges.map((r) => PATGate.inRunsCursor(r));
  const keptFeet = [];
  let nAllPinned = 0,
    nPartPinned = 0;
  for (let fi = 0; fi < cons.feet.length; fi++) {
    let hits = 0;
    for (let cj = 0; cj < chCursors.length; cj++) if (chCursors[cj](cons.feet[fi])) hits++;
    if (chCursors.length && hits === chCursors.length) {
      nAllPinned++;
      /* ANNOTATE, NEVER DROP: the counting path keeps the foot, so every published time is the one
         this copy published before the count existed. */
      if (!annotateOnly) continue;
    }
    if (hits) nPartPinned++;
    keptFeet.push(fi);
  }
  if (nAllPinned && !annotateOnly) {
    /* `feet`, `peaks` and `agree` are index-aligned — `halfAmplitudeIndex` below pairs `feet[i]` with
       `peaks[i]`, so cutting one without the others would read another beat's peak. */
    cons = {
      ...cons,
      feet: keptFeet.map((i) => cons.feet[i]),
      peaks: cons.peaks ? keptFeet.map((i) => cons.peaks[i]) : cons.peaks,
      agree: cons.agree ? keptFeet.map((i) => cons.agree[i]) : cons.agree
    };
  }
  const rel = rec.relSec,
    fs = rec.fs,
    t0 = rec.t0Ms;
  /* A fiducial index may be FRACTIONAL (the half-amplitude crossing is interpolated between two
     samples), so the index→time map has to interpolate `relSec` too. Truncating to an integer
     sample would quantise the very sub-sample precision the alternative fiducial exists to buy —
     at 55 Hz one sample is 18 ms, which is the same order as the PAT differences under test. */
  const timeAt = (idx) => {
    if (!(idx >= 0)) return Number.NaN;
    const lo = Math.floor(idx),
      hi = Math.ceil(idx),
      fr = idx - lo;
    const relOk = (k) => rel && rel[k] != null && isFinite(rel[k]);
    const sec = relOk(lo) && relOk(hi) ? rel[lo] + fr * (rel[hi] - rel[lo]) : idx / fs;
    return t0 + sec * 1000;
  };
  const t = new Float64Array(cons.feet.length);
  for (let i = 0; i < cons.feet.length; i++) t[i] = timeAt(cons.feet[i]);
  /* ── THE ALTERNATIVE FIDUCIAL (EXTERNAL-METHODS-SURVEY §1) ───────────────────────────────────
     Ajtay et al. (2023) rank the 1/2-amplitude point BEST and the base (foot) WORST for
     beat-to-beat PAT imprecision. Computed here rather than in a sibling because it needs the
     reference channel's bandpassed trace and the consensus (foot, peak) pairing, both of which are
     local to this function; deriving them again elsewhere would be a second, divergable copy.
     ADDITIVE - `times` is unchanged, so every existing caller is byte-identical.

     [!] `halfTimes` IS INDEX-PARALLEL WITH `times`, NaN where the beat has no usable rising edge -
     it is deliberately NOT compacted. The (half minus foot) offset per beat is the quantity that
     says how far a foot-tuned acceptance window would have to move, and a compacted array silently
     pairs beat i's half with beat j's foot, manufacturing an offset out of the dropped beats. A
     consumer filters NaN; it cannot recover a correspondence that was thrown away here. */
  const refBp = per[edgeIdx].bp;
  const half = new Float64Array(cons.feet.length);
  /* `cfdTimes` — the SAME crossing at f = CFD_FRAC (PPG-FOOT-PLACEMENT §3's constant-fraction
     discriminator), under the same index-parallel/NaN contract as `halfTimes`. ADDITIVE: `times`
     and `halfTimes` are unchanged, so every existing caller is byte-identical. */
  const cfd = new Float64Array(cons.feet.length);
  let nUnusable = 0;
  let nCfdUnusable = 0;
  for (let i = 0; i < cons.feet.length; i++) {
    const h = halfAmplitudeIndex(refBp, cons.feet[i], cons.peaks[i]);
    if (h == null) {
      nUnusable++;
      half[i] = Number.NaN;
    } else {
      half[i] = timeAt(h);
    }
    const c = fractionAmplitudeIndex(refBp, cons.feet[i], cons.peaks[i], CFD_FRAC);
    if (c == null) {
      nCfdUnusable++;
      cfd[i] = Number.NaN;
    } else {
      cfd[i] = timeAt(c);
    }
  }
  return {
    t0Ms: rec.t0Ms,
    fs: rec.fs,
    durSec: rec.durSec,
    times: t,
    n: cons.feet.length,
    gapFeetDropped: gapDrop.dropped,
    polarityFlipped: flipped,
    polarity,
    polaritySigns,
    refpick,
    refVoted,
    nVoters,
    singleChannel,
    edgeIdx,
    halfTimes: half,
    nHalfUnusable: nUnusable,
    cfdTimes: cfd,
    nCfdUnusable,
    droppedAllPinned: rec.pinnedCrossCheck || recomputeRan ? nAllPinned : null,
    partialPinned: rec.pinnedCrossCheck || recomputeRan ? nPartPinned : null,
    /* ∅ WHAT AN UNCONFIRMED SPAN SET WOULD HAVE REFUSED, and the pair reads as a count only where the
       scan ran: `null` where no span set existed, a number — 0 included — where it walked the feet and
       refused none of them. Both are `null` whenever a leg above actually dropped, because there the
       two fields above carry the real figure. */
    wouldDropAllPinned: annotateOnly ? nAllPinned : null,
    wouldPartialPinned: annotateOnly ? nPartPinned : null,
    /* §∅ THE SOURCE NAMES ITSELF, so a reader never reads a recompute as a sidecar: nothing
       confirmed the recompute's spans. `null` where neither leg ran. */
    pinnedSource: rec.pinnedCrossCheck ? '_PPGRUNS.txt' : recomputeRan ? 'recompute' : null
  };
}

/* ── per-block alignment, via the repo's own anchor aligner ───────────────────────────────────────
   Without this the whole measurement is meaningless: the two device clocks sit seconds apart (they
   are re-synced per connect, not disciplined), so raw R→foot lags do not land in the physiological
   window at all and every matchRate collapses toward zero for a reason that has nothing to do with
   coupling.

   Alignment must NOT be done on the beat trains themselves. Matching beats to beats pins the offset
   only modulo one RR interval — a whole-heartbeat error is invisible to the fit and would silently
   manufacture "coupling" out of a slipped beat. The chest and arm accelerometers see the SAME
   mechanical movements at the SAME true instant, so `PATAlign.alignByAnchors` anchors on those
   instead. That is the entire reason `pat-align.js` exists.

   The alignment is applied ONCE, to the observed foot train, BEFORE surrogation — so every surrogate
   is a rotation of the SAME aligned train. Whatever favour alignment grants the observation, it
   grants the null identically. A chance floor measured on unaligned surrogates would be flattering
   and worthless. */
/* `parseSensorXYZ` returns a flat ARRAY of {relNs,tMs,x,y,z} — NOT a {t0Ms,durSec} record like
   parseECG/parsePPG do. Reading it as a record silently yields undefined bounds, zero overlap, and a
   clean-looking "no overlapping ACC" skip on nights that have plenty. Bounds come from the samples.
   These files are large (a single night's Verity ACC is ~339 MB / 6.1 M samples), so only the two
   largest candidates per device are parsed. */
/* Prefilter ACC candidates by TIME, not size. The largest fragment of a night is usually the long
   early-morning one; if the chosen ECG/PPG pair sits at 22:31 then the two biggest ACC files can
   both end hours before it, and a size-ranked shortlist reports "no overlapping ACC" on a night that
   has plenty. The filename's YYYYMMDDHHMMSS is the cheap key that avoids parsing 339 MB to find out. */
/* Through `DexClock.fileStamp`, because the loader two hundred lines up already says why: it keeps
   DexClock on hand "so a sibling never hand-rolls a stamp regex", and this function was the sibling
   hand-rolling one. The regex is the smaller half of the difference. The `Date.UTC` under it took
   six digit slices nothing had range-checked, which §2.7 forbids, and it read the FIRST
   underscore-delimited run, so a 14-digit device id would beat the session stamp beside it. */
function nameStartMs(f) {
  loadDsps();
  const r = DexClock.fileStamp(f);
  return r ? r.tMs : null;
}
function nearInTime(dir, re, t0, t1, n) {
  return readdirSync(dir)
    .filter((f) => re.test(f))
    .map((f) => ({ f: join(dir, f), start: nameStartMs(f) }))
    .filter((c) => c.start != null && c.start <= t1)
    .sort((a, b) => Math.abs(a.start - t0) - Math.abs(b.start - t0))
    .slice(0, n);
}
function bestAccFor(dir, deviceRe, t0, t1) {
  let best = null;
  for (const c of nearInTime(dir, deviceRe, t0, t1, 3)) {
    let s;
    try {
      const raw = readFileSync(c.f, 'utf8');
      /* §∅ — `<base>_ACCRUNS.txt` is TIME-keyed (writer stamp + `dur_ms`), so the parser dropping an
         implausible row cannot slide it; an absent sidecar is UNKNOWN and the tally says so. */
      const runsText = runsOf(c.f, 'ACC');
      s = runsText ? PPGDSP.parseSensorXYZ(raw, { runsText }) : PPGDSP.parseSensorXYZ(raw);
    } catch {
      continue;
    }
    if (!s || !s.length || s[0].tMs == null) continue;
    const ov = Math.min(t1, s[s.length - 1].tMs) - Math.max(t0, s[0].tMs);
    if (ov > (best?.ov ?? 0)) best = { ov, samples: s };
  }
  return best;
}
/* `timesOverride` lets a caller align a DIFFERENT train off the same PPG record — the alternative
   fiducial above — without re-running the ACC anchor fit. Omitted ⇒ `ppg.times`, i.e. unchanged.
   ⚠ The anchors come from the two ACCELEROMETERS, never from the beat trains, so the offset is a
   property of the CLOCKS alone. That is what makes the fiducial comparison meaningful: an aligner
   fitted to the beats would silently absorb the constant foot→half offset and report no difference
   where there is one. */
function alignFeet(dir, ecg, ppg, timesOverride) {
  const t0 = Math.max(ecg.t0Ms, ppg.t0Ms);
  const t1 = Math.min(ecg.t0Ms + ecg.durSec * 1000, ppg.t0Ms + ppg.durSec * 1000);
  const a = bestAccFor(dir, /H10.*_ACC\.txt$/i, t0, t1);
  const b = bestAccFor(dir, /verity.*_ACC\.txt$/i, t0, t1);
  if (!a || !b) return { ok: false, reason: 'no overlapping ACC on one or both devices' };
  const eA = PATAlign.envelope(a.samples, t0, t1, {});
  const eB = PATAlign.envelope(b.samples, t0, t1, {});
  if (!eA || !eB) return { ok: false, reason: 'ACC envelope failed' };
  const r = PATAlign.alignByAnchors(eA, eB, t0, {});
  if (!r.ok) return { ok: false, reason: r.reason + ' (anchors=' + (r.anchors ? r.anchors.length : 0) + ')' };
  const an = r.anchors;
  // piecewise-linear between anchors, FLAT outside — drift is never extrapolated past the last one
  const offsetAt = (t) => {
    if (t <= an[0].tMs) return an[0].offsetMs;
    if (t >= an[an.length - 1].tMs) return an[an.length - 1].offsetMs;
    for (let i = 1; i < an.length; i++)
      if (t <= an[i].tMs) {
        const p = an[i - 1],
          q = an[i];
        return p.offsetMs + ((t - p.tMs) / (q.tMs - p.tMs || 1)) * (q.offsetMs - p.offsetMs);
      }
    return an[an.length - 1].offsetMs;
  };
  const src = timesOverride || ppg.times;
  const out = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i] - offsetAt(src[i]);
  return { ok: true, times: Float64Array.from(out).sort(), nAnchors: an.length, offRange: r.offsetRangeMs };
}

/* Stage one, shared by both definitions: the first foot after each R with a PHYSIOLOGICAL lag.
   Returns one entry per R-peak that HAS such a foot. Both statistics start here, so any difference
   between them is entirely in the acceptance rule that follows. */
function rawLags(rTimes, fTimes) {
  const out = [];
  let j = 0;
  const nf = fTimes.length;
  for (let i = 0; i < rTimes.length; i++) {
    const r = rTimes[i];
    while (j < nf && fTimes[j] < r) j++;
    let k = j;
    while (k < nf && fTimes[k] - r <= LAG_SEARCH_MS) {
      const lag = fTimes[k] - r;
      if (lag >= PHYS_LO && lag <= PHYS_HI) {
        out.push({ t: r, lag: lag });
        break;
      }
      if (lag > PHYS_HI) break;
      k++;
    }
  }
  return out;
}

/* LEGACY — verbatim second stage: keep a beat if its lag is within LAG_TOL_MS of the median of a
   ±30 s window of the SAME lag series. Self-referential by construction (see header). */
function legacyMatchRate(lagAtR, nR) {
  const LOCAL_WIN_MS = 30000;
  let lo = 0,
    hi = 0,
    kept = 0;
  const resid = [];
  for (let m = 0; m < lagAtR.length; m++) {
    const tt0 = lagAtR[m].t;
    while (lo < lagAtR.length && lagAtR[lo].t < tt0 - LOCAL_WIN_MS) lo++;
    while (hi < lagAtR.length && lagAtR[hi].t <= tt0 + LOCAL_WIN_MS) hi++;
    const win = [];
    for (let w = lo; w < hi; w++) win.push(lagAtR[w].lag);
    const d0 = lagAtR[m].lag - median(win);
    if (Math.abs(d0) <= LAG_TOL_MS) {
      kept++;
      resid.push(d0);
    }
  }
  return {
    matchRate: nR ? kept / nR : NaN,
    residIQR: resid.length ? quantile(resid, 0.75) - quantile(resid, 0.25) : NaN
  };
}

/* STRICT — acceptance centre for each block is the median lag of every OTHER block. A night with no
   real R↔foot relationship has no centre that generalises across blocks, so it cannot self-confirm. */
function strictMatchRate(lagAtR, nR) {
  if (!lagAtR.length) return { matchRate: NaN, residIQR: NaN, nBlocks: 0 };
  const t0 = lagAtR[0].t;
  const byBlock = new Map();
  for (const e of lagAtR) {
    const b = Math.floor((e.t - t0) / BLOCK_MS);
    if (!byBlock.has(b)) byBlock.set(b, []);
    byBlock.get(b).push(e.lag);
  }
  const blocks = [...byBlock.keys()].sort((a, b) => a - b);
  if (blocks.length < 2) return { matchRate: NaN, residIQR: NaN, nBlocks: blocks.length };
  let kept = 0;
  const resid = [];
  for (const b of blocks) {
    const others = [];
    for (const o of blocks) if (o !== b) others.push(...byBlock.get(o));
    const centre = median(others); // held-out — never this block's own lags
    for (const lag of byBlock.get(b)) {
      const d0 = lag - centre;
      if (Math.abs(d0) <= STRICT_W_MS) {
        kept++;
        resid.push(d0);
      }
    }
  }
  return {
    matchRate: nR ? kept / nR : NaN,
    residIQR: resid.length ? quantile(resid, 0.75) - quantile(resid, 0.25) : NaN,
    nBlocks: blocks.length
  };
}

/* Circular-shift surrogate: rotate the foot train inside its own span. Preserves the exact set of
   inter-foot intervals (rate, regularity, dropouts) and destroys only the R↔foot relationship —
   which is precisely the null these matchRates are supposed to be tested against.
   Deterministic offsets (no Math.random): the i-th of N surrogates is shifted by an irrational-ish
   fraction of the span, so runs are reproducible and reviewable. */
function circShift(fTimes, span, frac) {
  const shift = span * frac;
  const out = new Float64Array(fTimes.length);
  const lo = fTimes[0];
  for (let i = 0; i < fTimes.length; i++) out[i] = lo + ((((fTimes[i] - lo + shift) % span) + span) % span);
  return Float64Array.from(out).sort();
}

function analyseNight(night, dir, ecg, ppg, overlapMin) {
  const al = alignFeet(dir, ecg, ppg);
  if (!al.ok) return { night, skipped: 'alignment: ' + al.reason };
  return scoreTrains(night, ecg, al, overlapMin);
}

/** PURE. The two statistics and their null over one aligned pair, with no file read. */
function scoreTrains(night, ecg, al, overlapMin, nSurr = N_SURR) {
  /* Score ONLY the shared window. matchRate's denominator is R-peaks, so an ECG fragment that runs
     hours past the PPG would count every uncovered beat as a miss — the statistic would then measure
     recording overlap, not coupling, and read ~31 % where the shipped pipeline reads ~95 %. */
  const wLo = Math.max(ecg.t0Ms, al.times[0]),
    wHi = Math.min(ecg.t0Ms + ecg.durSec * 1000, al.times[al.times.length - 1]);
  const feet = al.times.filter((t) => t >= wLo && t <= wHi);
  const rT = Array.from(ecg.times).filter((t) => t >= wLo && t <= wHi);
  if (rT.length < 20 || feet.length < 20) return { night, skipped: 'shared window has too few beats' };
  const span = feet[feet.length - 1] - feet[0];
  if (!(span > 0)) return { night, skipped: 'zero span in the shared window' };

  const nR = rT.length;
  const obsLags = rawLags(rT, feet);
  const legacy = legacyMatchRate(obsLags, nR);
  const strict = strictMatchRate(obsLags, nR);

  const legChance = [],
    strChance = [];
  for (let s = 0; s < nSurr; s++) {
    // golden-ratio spacing keeps the offsets well spread and never lands on 0 or the full span
    const frac = ((s + 1) * 0.6180339887498949) % 1;
    if (frac < 0.05 || frac > 0.95) continue; // a near-zero shift is not a surrogate
    const sf = circShift(feet, span, frac);
    const sl = rawLags(rT, sf);
    legChance.push(legacyMatchRate(sl, nR).matchRate);
    strChance.push(strictMatchRate(sl, nR).matchRate);
  }
  const summarise = (obs, ch) => {
    const good = ch.filter((x) => isFinite(x));
    const mu = good.length ? good.reduce((a, b) => a + b, 0) / good.length : NaN;
    const sd = good.length > 1 ? Math.sqrt(good.reduce((a, b) => a + (b - mu) * (b - mu), 0) / (good.length - 1)) : NaN;
    // how many surrogates matched or beat the observed value — an exact p, no distributional assumption
    const ge = good.filter((x) => x >= obs).length;
    return {
      chanceMean: +mu.toFixed(4),
      chanceP95: +quantile(good, 0.95).toFixed(4),
      ratio: isFinite(mu) && mu > 0 ? +(obs / mu).toFixed(2) : null,
      z: isFinite(sd) && sd > 0 ? +((obs - mu) / sd).toFixed(1) : null,
      pPerm: +((ge + 1) / (good.length + 1)).toFixed(4),
      nSurr: good.length
    };
  };
  return {
    night,
    nR,
    nFeet: feet.length,
    overlapMin: +overlapMin.toFixed(1),
    nAnchors: al.nAnchors,
    hours: +(span / 3600000).toFixed(2),
    legacy: { matchRate: +legacy.matchRate.toFixed(4), residIQR: +legacy.residIQR.toFixed(1), ...summarise(legacy.matchRate, legChance) },
    strict: { matchRate: +strict.matchRate.toFixed(4), residIQR: +strict.residIQR.toFixed(1), nBlocks: strict.nBlocks, ...summarise(strict.matchRate, strChance) }
  };
}

/* ── night discovery ──────────────────────────────────────────────────────────────────────────── */
/* A capture night is NOT one file per device. BLE drops and reconnects, so a night is dozens of
   fragments (2026-07-18: 110 ECG × 414 Verity PPG). Taking the first of each would pair two
   recordings that never overlapped and report a matchRate on an empty intersection — which would
   look like a measured negative rather than a harness bug.
   So: parse the CANDIDATES largest fragments of each device, and pick the pair with the largest true
   temporal overlap. Size is only a prefilter; the decision is made on parsed t0Ms/durSec. */
const CANDIDATES = 4;
const MIN_OVERLAP_MIN = 20;
function biggest(dir, re, n) {
  return readdirSync(dir)
    .filter((f) => re.test(f))
    .map((f) => ({ f: join(dir, f), size: statSync(join(dir, f)).size }))
    .sort((a, b) => b.size - a.size)
    .slice(0, n);
}
function bestPair(dir) {
  const ecgs = biggest(dir, /_ECG\.txt$/i, CANDIDATES);
  let ppgs = biggest(dir, /verity.*_PPG\.txt$/i, CANDIDATES);
  if (!ppgs.length) ppgs = biggest(dir, /_PPG\.txt$/i, CANDIDATES);
  if (!ecgs.length || !ppgs.length) return null;
  /* The callback takes the PATH beside the text, because the sidecar is named from the path and
     only this layer holds it. BOTH legs take it now: a string at `ecgRpeakTimes` position two is the
     `_ECGRUNS.txt` bytes, and an object there is still `opts`, so no existing caller moved (row
     2026-11-03-the-ecg-leg-of-the-shared-pat-extractor-takes-no-sidecar, ported 2026-11-05). */
  const parse = (list, fn) =>
    list
      .map((c) => {
        try {
          const r = fn(readFileSync(c.f, 'utf8'), c.f);
          return r.t0Ms == null ? null : { ...c, rec: r };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  const E = parse(ecgs, (text, path) => ecgRpeakTimes(text, runsOf(path, 'ECG'))),
    P = parse(ppgs, (text, path) => ppgFootTimes(text, runsOf(path, 'PPG')));
  let best = null;
  for (const e of E)
    for (const p of P) {
      const s = Math.max(e.rec.t0Ms, p.rec.t0Ms);
      const end = Math.min(e.rec.t0Ms + e.rec.durSec * 1000, p.rec.t0Ms + p.rec.durSec * 1000);
      const min = (end - s) / 60000;
      if (min > (best?.overlapMin ?? 0)) best = { ecg: e.rec, ppg: p.rec, overlapMin: min, files: { ecg: e.f, ppg: p.f } };
    }
  return best && best.overlapMin >= MIN_OVERLAP_MIN ? best : best ? { ...best, tooShort: true } : null;
}

/* ── exports for the gate ────────────────────────────────────────────────────────────────────────
   The statistics are pure and are what the suite asserts. They are exported so a test can reach
   them WITHOUT running the CLI: a bare `import` of a tool that executes at module scope starts a
   full corpus run inside the test process (this repo has been bitten by exactly that with
   `tools/mutate.mjs`). Everything below the guard runs only when this file is the entry point. */
export { legacyMatchRate, strictMatchRate, circShift, rawLags, STRICT_W_MS, PHYS_LO, PHYS_HI, LAG_TOL_MS };
/* Beat derivation is exported for the SAME reason as the statistics above: a sibling tool must be
   able to reuse it without forking the headless-realm loader. `tools/pat-finger-coupler.mjs` runs
   the O2Ring finger leg, which cannot use this file's ACC alignment (the ring has no accelerometer
   — O2RING-RAW-STREAMS-ABSENT §6) but must derive R-peaks and feet identically, or the two legs
   would not be comparable. Additive only; nothing above changes. */
/* The loaded realm itself, so a sibling can derive a DIFFERENT PPG FIDUCIAL without a second loader.
   PAT is defined against a fiducial and the choice is load-bearing: the FOOT is classical but sits at
   the trough where SNR is worst, while the systolic PEAK detects far more reliably and merely adds a
   (near-constant) ejection interval — which the strict statistic's leave-one-block-out centre absorbs
   exactly as it absorbs delta. A null under one fiducial is not a null under the other. */
function getDsps() {
  loadDsps();
  return { ECGDSP, PPGDSP, PATAlign, DexClock, PATGate };
}
export { loadDsps, getDsps, ecgRpeakTimes, ecgCounterTimeMs, rPeakTimesOnAxis, axisOpts, ppgFootTimes, holdOverGaps, dropGapFeet, median, quantile, BIN_MIN };
/* Night selection and clock alignment, so the fiducial comparison runs on exactly the pair and the
   offsets this tool would have used. Forking either would make the two legs incomparable — which is
   the whole failure `pat-finger-coupler.mjs`'s note above was written to avoid. Additive. */
export { bestPair, alignFeet, MIN_OVERLAP_MIN };

/* The corpus-free sample the adoption gate runs: the shape this tool reports when the population
   held still across the run. Synthetic snapshots, so it stays runnable where the captures are
   absent — which is where both the gate and CI run it. */
const SAMPLE_ROOT = '/srv/data/tepna-corpus/smoketest-captures';
function verdictSample() {
  const at = '2026-10-22T00:00:00Z';
  const nights = ['2026-06-11', '2026-06-12', '2026-06-13'];
  const snap = { ok: true, root: SAMPLE_ROOT, reason: null, n: nights.length, nights, digest: null, maxCtimeMs: null, at };
  return populationVerdict(snap, snap, { tool: 'tools/pat-matchrate-strict.mjs', evidence: ['tools/pat-matchrate-strict.mjs'], at });
}
export { verdictSample };

/** PURE. A run that scored no night examined nothing, so it is no pass. */
const exitOfRows = (rows) => (rows.some((r) => !r.skipped) ? 0 : 2);
const surrogatesOk = (n) => Number.isInteger(n) && n >= 1;

/* Made-up trains only: no folder is read. The beat intervals are irregular on purpose, because a
   circular shift of a regular train lands on itself and its null then reads as the coupling. */
function selftest() {
  let ran = 0,
    bad = 0;
  const ok = (name, cond, got) => {
    ran++;
    if (!cond) bad++;
    console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${got === undefined ? '' : `  — ${JSON.stringify(got)}`}`);
  };
  const R0 = 1e12;
  const beats = (n) => {
    const t = [R0];
    for (let i = 1; i < n; i++) t.push(t[i - 1] + 800 + ((i * 7919) % 211));
    return t;
  };
  const lagsAt = (blocks) => blocks.flatMap(([b, lag, n = 50]) => Array.from({ length: n }, (_, i) => ({ t: R0 + b * BLOCK_MS + i * 1000, lag })));

  /* 1 · the lag window */
  const lagOf = (d) => rawLags([R0], [R0 + d]).map((e) => e.lag);
  ok('a foot at each edge of the lag window counts', lagOf(PHYS_LO)[0] === PHYS_LO && lagOf(PHYS_HI)[0] === PHYS_HI);
  ok('a foot 1 ms outside each edge does not', !lagOf(PHYS_LO - 1).length && !lagOf(PHYS_HI + 1).length);
  ok('a foot that is too early does not hide the next one', rawLags([R0], [R0 + 100, R0 + 300])[0]?.lag === 300);

  /* 2 · the held-out centre. Each block agrees with itself and with no other block. The sizes differ,
     so a centre that holds the block itself lands on the larger one and passes it. */
  const split = lagsAt([
    [0, 300],
    [1, 500, 30]
  ]);
  ok('two blocks with two lags give no strict match', strictMatchRate(split, split.length).matchRate === 0);
  ok('the shipped statistic passes the same lags', legacyMatchRate(split, split.length).matchRate > 0.8, legacyMatchRate(split, split.length).matchRate);
  const one = lagsAt([[0, 300]]);
  ok('one block has no other block, so it has no rate', Number.isNaN(strictMatchRate(one, one.length).matchRate));
  const edge = (d) =>
    strictMatchRate(
      [
        ...lagsAt([
          [0, 300],
          [1, 300]
        ]),
        ...lagsAt([[2, 300 + d]])
      ],
      150
    ).matchRate;
  ok('the strict window holds its edge and stops 1 ms past it', edge(STRICT_W_MS) === 1 && edge(STRICT_W_MS + 1) < 0.7, [edge(STRICT_W_MS), edge(STRICT_W_MS + 1)]);
  ok(
    'the rate divides by the beats and not by the lags',
    strictMatchRate(
      lagsAt([
        [0, 300],
        [1, 300]
      ]),
      200
    ).matchRate === 0.5
  );

  /* 3 · the surrogate */
  const rT = beats(3000);
  const near = Float64Array.from(rT.map((t, i) => t + 300 + ((i * 31) % 21)));
  const span = near[near.length - 1] - near[0];
  const sh = circShift(near, span, 0.37);
  const gaps = (a) => Array.from(a.slice(1), (v, i) => Math.round(v - a[i])).sort((x, y) => x - y);
  const [g0, g1] = [gaps(near), gaps(sh)];
  ok(
    'a shifted train keeps its count, its span and its order',
    sh.length === near.length && sh[0] >= near[0] && sh[sh.length - 1] <= near[near.length - 1] && sh.every((v, i) => !i || v >= sh[i - 1])
  );
  ok('a shifted train keeps the spread of its intervals', Math.abs(median(g0) - median(g1)) <= 1 && Math.abs(quantile(g0, 0.9) - quantile(g1, 0.9)) <= 1, [median(g0), median(g1)]);

  /* 4 · one aligned pair, from the trains to the row */
  const ecg = { t0Ms: R0, durSec: (rT[rT.length - 1] - R0) / 1000 + 1, times: rT };
  const al = (times) => ({ ok: true, times: Array.from(times), nAnchors: 5 });
  const hit = scoreTrains('made-up', ecg, al(near), 40, 60);
  ok('a coupled train matches on nearly each beat', hit.strict.matchRate > 0.98, hit.strict.matchRate);
  ok('…and no surrogate reaches it', hit.strict.nSurr >= 50 && hit.strict.pPerm < 0.02, [hit.strict.nSurr, hit.strict.pPerm]);
  ok('the chance floor of the strict rate is under that of the shipped one', hit.strict.chanceMean < 0.25 && hit.legacy.chanceMean > hit.strict.chanceMean, [
    hit.legacy.chanceMean,
    hit.strict.chanceMean
  ]);
  const free = scoreTrains('made-up', ecg, al(circShift(near, span, 0.431)), 40, 60);
  ok('a train with no relation to the beats sits inside its own null', free.strict.pPerm > 0.02 && free.strict.matchRate < 0.3, [free.strict.matchRate, free.strict.pPerm]);
  const half = scoreTrains('made-up', ecg, al(near.slice(0, 1500)), 20, 10);
  ok('beats past the end of the pulse record are not misses', half.strict.matchRate > 0.98 && half.nR < 1600, [half.strict.matchRate, half.nR]);
  ok('too few shared beats give a reason and no rate', !!scoreTrains('made-up', ecg, al(near.slice(0, 10)), 1, 10).skipped);

  /* 5 · the command line */
  ok(
    'an unknown flag, a stray word and a flag with no value stop the run',
    ['--nope', 'word', '--night'].every((a) => !checkArgv([a], ARGV_SPEC).ok)
  );
  ok('each flag of the tool is accepted', checkArgv(['--dir', 'x', '--night', 'y', '--surrogates', '9', '--json'], ARGV_SPEC).ok);
  ok('no night, or skipped nights only, is no pass', exitOfRows([]) === 2 && exitOfRows([{ skipped: 'x' }]) === 2 && exitOfRows([{ skipped: 'x' }, {}]) === 0);
  ok('a surrogate count must be a whole number of 1 or more', surrogatesOk(1) && ![0, -1, 1.5, Number.NaN].some(surrogatesOk));

  console.log(bad ? `\nSELFTEST FAIL (${bad} of ${ran})` : `\nSELFTEST PASS (${ran}/${ran})`);
  return bad ? 1 : 0;
}

const IS_CLI = isCliEntry(import.meta.url);
/* The sample dispatch sits ABOVE the `--dir` refusal, because both the adoption gate and CI run
   where the captures are absent and that refusal leaves with exit 2. */
if (IS_CLI && argv.includes('--selftest')) {
  process.exit(selftest());
} else if (IS_CLI && argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample(), null, 2));
} else if (IS_CLI) {
  // the raw corpus lives OUTSIDE the repo volume (it is gitignored), so an absolute --dir must work
  const base = DIR.startsWith('/') ? DIR : join(ROOT, DIR);
  if (!existsSync(base)) {
    console.error(`pat-matchrate-strict: ${DIR} not found. The raw corpus is gitignored — pass --dir.`);
    process.exit(2);
  }
  /* THE SCORED SET IS THE SNAPSHOT THIS RUN REPORTS, never a second walk. The old hand-rolled walk
     published a per-night table over a set it never named, so a re-tier mid-run narrowed the
     population without a trace. The re-snapshot after the loop turns a move into a SHORTFALL.
     `--night` is a SELECTION over that offer and never a night rule: folding it into the snapshot
     would make a one-night run and a corpus that lost every other night read alike. */
  if (!surrogatesOk(N_SURR)) {
    console.error(`pat-matchrate-strict: --surrogates must be a whole number of 1 or more, not "${arg('--surrogates', 100)}".`);
    process.exit(2);
  }
  const popBefore = snapshotNights(base);
  const nights = popBefore.nights.filter((n) => !ONLY || n === ONLY);
  console.error(`  input: ${base} — ${popBefore.n} night(s) offered, ${nights.length} selected`);

  loadDsps();
  const rows = [];
  for (const n of nights) {
    try {
      const pair = bestPair(join(base, n));
      if (!pair) {
        rows.push({ night: n, skipped: 'no parseable ECG+Verity-PPG pair' });
        continue;
      }
      if (pair.tooShort) {
        rows.push({ night: n, skipped: `best overlap only ${pair.overlapMin.toFixed(1)} min (< ${MIN_OVERLAP_MIN})` });
        continue;
      }
      rows.push(analyseNight(n, join(base, n), pair.ecg, pair.ppg, pair.overlapMin));
    } catch (e) {
      rows.push({ night: n, skipped: String((e && e.message) || e) });
    }
  }

  /* A skipped night scored nothing, so its row carries `ok: false`. `notANight` reads a row's mere
     existence as the read, so an unflagged skip would count as covered. */
  const population = populationVerdict(popBefore, snapshotNights(base), {
    tool: 'tools/pat-matchrate-strict.mjs',
    evidence: ['tools/pat-matchrate-strict.mjs']
  });
  const coveredRows = rows.map((r) => ({ night: r.night, ok: !r.skipped }));
  const unscored = notANight({ nights }, coveredRows);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The printed count labels MOVEMENT between two
     snapshots, not coverage, so no printed figure goes in here — the identity binds the named set to
     the rows this run scored, and a short difference stops it. */
  coverageIdentity({ nights }, coveredRows, unscored);
  const popLine =
    /* A STABILITY VERDICT IS NOT A COVERAGE FIGURE (residue
       `2026-12-08-nine-tools-print-a-stability-verdict-as-a-coverage-figure`). `populationVerdict`
       counts the nights that STAYED in the root between the two snapshots, and never the nights this
       run covered. `tools/tch-multinight.mjs` carries the first repair of this sentence. */
    `root stability: ${population.status} — ${population.population.checked} of ${population.population.eligible} night(s) stayed in the root through the run` +
    (ONLY ? ` · --night ${ONLY} left ${popBefore.n - nights.length} offered night(s) unread` : '') +
    (population.reason ? `\n  ${population.reason}` : '');

  /* The tally goes to STDERR before the branch: under `--json` stdout is one document, and the ACC
     leg wired here reports through this same tally, so a JSON run must not swallow it. */
  const validity = validityLine(VALIDITY);
  if (validity) console.error('  ' + validity);

  if (JSON_OUT) {
    /* Stdout stays ONE JSON document — this tool gets piped into `jq` — so the verdict rides inside
       the tool's own object and the human line goes to stderr. */
    console.error(`  ${popLine}`);
    console.log(JSON.stringify({ strictWindowMs: STRICT_W_MS, blockMin: BIN_MIN, surrogates: N_SURR, offered: popBefore.n, population, rows }, null, 2));
  } else {
    const ok = rows.filter((r) => !r.skipped);
    console.log(`\nPAT matchRate — shipped definition vs a held-out-anchor definition, each against its own circular-shift null`);
    console.log(`strict window ±${STRICT_W_MS} ms · blocks ${BIN_MIN} min · ${N_SURR} surrogates/night\n`);
    console.log('night        beats  |  legacy  chance  ratio   p    |  strict  chance  ratio   p');
    console.log('─'.repeat(84));
    for (const r of rows) {
      if (r.skipped) {
        console.log(`${r.night}  ⊘ ${r.skipped}`);
        continue;
      }
      const f = (x) => (x == null || !isFinite(x) ? '  —  ' : (x * 100).toFixed(0).padStart(4) + '%');
      console.log(
        `${r.night}  ${String(r.nR).padStart(5)}  |  ${f(r.legacy.matchRate)}  ${f(r.legacy.chanceMean)}  ${String(r.legacy.ratio ?? '—').padStart(5)}  ${String(r.legacy.pPerm).padStart(6)} ` +
          `|  ${f(r.strict.matchRate)}  ${f(r.strict.chanceMean)}  ${String(r.strict.ratio ?? '—').padStart(5)}  ${String(r.strict.pPerm).padStart(6)}`
      );
    }
    if (ok.length) {
      const mean = (sel) =>
        (ok
          .map(sel)
          .filter(isFinite)
          .reduce((a, b) => a + b, 0) /
          ok.map(sel).filter(isFinite).length) *
        100;
      console.log('─'.repeat(84));
      console.log(
        `mean            |  ${mean((r) => r.legacy.matchRate).toFixed(0)}%   ${mean((r) => r.legacy.chanceMean).toFixed(0)}%          |  ${mean((r) => r.strict.matchRate).toFixed(0)}%   ${mean((r) => r.strict.chanceMean).toFixed(0)}%`
      );
      console.log(`\n${ok.length} night(s) scored.  A definition is evidence only where its chance column is LOW and its ratio is HIGH.`);
    }
    console.log(`\n${popLine}`);
    console.log(`selected but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
  }
  process.exitCode = exitOfRows(rows);
}
