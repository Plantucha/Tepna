#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * ppi-jitter-vs-ecg.mjs — O2RING-FINGER-HRV-VALIDATION §3, the PRIMARY endpoint
 * ------------------------------------------------------------------------------------------------
 * PPI-jitter sd for the O2Ring FINGER pleth against paired H10 chest ECG, reported as median + IQR
 * across nights so it is directly comparable to the Verity wrist's 5.92 ms.
 *
 * The brief says "adopt the deep-dive's validated apparatus verbatim". That apparatus was never
 * committed — like the two O2Ring sweeps §5b found dead, and like the §3 scratchpad whose numbers can
 * no longer be re-derived. So this is it, committed, with a corpus-free `--selftest`.
 *
 * WHY BEAT MATCHING NEEDS PER-EPOCH ALIGNMENT (§3.3, non-negotiable). The finger pulse arrives
 * ~150-250 ms after the R-peak and that pulse-transit time DRIFTS over a night. A single global lag
 * scores ~F1 0.26 and a nonsense −1 ms PTT. Worse, aligning on the beat trains themselves pins the
 * offset only MODULO one heartbeat — a beat train is periodic, so a whole-RR error is invisible.
 *
 * So the coarse lag is taken on the INSTANTANEOUS-HR ENVELOPE, not the beat times: HR wanders
 * aperiodically over a 5-min epoch (respiratory sinus arrhythmia, arousals), and an aperiodic signal
 * cannot alias by a beat. Only after that envelope lag is removed is ±75 ms one-to-one beat matching
 * meaningful, and only within the epoch it was measured on.
 *
 * WHAT IS REPORTED
 *   PPI-jitter sd  sd of (finger interval − its matched ECG interval), per epoch, median over epochs
 *                  per night, then median + IQR over nights.   PRIMARY.
 *   RMSSD bias %   finger whole-record RMSSD vs ECG, per night.
 *   sdnnRobust %   the jitter-robust family the brief expects to survive where RMSSD does not.
 *   match rate     fraction of finger beats matched within ±75 ms after alignment — a low rate makes
 *                  the jitter figure meaningless and is reported beside it, never folded in.
 *
 * THE PER-EPOCH ARM (added 2026-10-28) — the estimator `papers/ppg-ecg-hrv-validation.html` actually
 * quotes, which until now had no producer. Every figure below is computed on the SAME shared absolute
 * 5-min grid the jitter rides, by each node's OWN exported estimator:
 *   per-epoch rMSSD/SDNN bias %   median over nights of each night's median epoch — NOT the
 *                                 whole-record figure above, and the two are printed side by side.
 *   k, R²                         the model rMSSD²_ppg = rMSSD²_ecg + k·σ², fitted per night through
 *                                 the origin, against the theoretical band 2 ≤ k ≤ 6.
 *   catastrophic epochs           the |ΔrMSSD| > 25 % population, with each side's jitter median.
 *   MAE, PPI bias, sensitivity    Table 1's remaining columns, from the same matched differences.
 *   jitter budget                 σ for a 1/2/3 % bias, inverted from the fitted k and the MEASURED
 *                                 reference rMSSD it is a fraction of — which is printed with it.
 *
 * SHIPPED CODE ONLY — PPGDSP/ECGDSP co-loaded in a vm realm mirroring tests/run-tests.mjs. No
 * reimplemented HRV math: RMSSD/SDNN come from the node's own analyze().
 *
 * USAGE
 *   node tools/ppi-jitter-vs-ecg.mjs --dir <captures> [--min-epochs 3] [--max-nights 20]
 *   node tools/ppi-jitter-vs-ecg.mjs --selftest
 *   node tools/ppi-jitter-vs-ecg.mjs --dir <captures> --sqi   # §3.4's within-night SQI AUC + its verdict
 *   node tools/ppi-jitter-vs-ecg.mjs --dir <captures> --pooling   # the pooling paper's Table 1, both analyses
 *   node tools/ppi-jitter-vs-ecg.mjs --dir <captures> --retention # the pooling paper's Table 2, gates within nights
 *   node tools/ppi-jitter-vs-ecg.mjs --verdict-sample   # the population verdict the adoption gate reads
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
 * writes only to the path that the caller gives to `--epoch-dump`. No default lands in a checkout. The
 * row stays pending, as the brief asks. */
import vm from 'node:vm';
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const SELFTEST = has('--selftest');
const DIR = opt('--dir', null);
/* 🔴 EVERY VERDICT NAMES THE TREE IT WALKED (row 2026-11-30-two-produced-paper-sections-do-not-name-the-capture-tree-they-read).
   §3.5 and §3.6 of the pooling paper print their invocation as `--dir <captures>`, a placeholder, and no
   tree on the analysis host reproduces their 1,199-epoch grid (§3.7, Table 7). A number whose input is a
   placeholder states no population, so the record below rides inside every verdict `result` this tool
   prints, and a reader re-measures from the verdict alone. It stays `null` until the walk answers: a
   count written before the walk would be a number over a tree nothing read (§∅). */
let INPUT_TREE = null;
function attachInputTree(v) {
  if (v && v.result) v.result.inputTree = INPUT_TREE;
  return v;
}
const MIN_EPOCHS = +opt('--min-epochs', 3);
const MAX_NIGHTS = +opt('--max-nights', 20);
/* 🔴 AN OPTIONAL PER-EPOCH DUMP, OFF BY DEFAULT AND NEVER INSIDE THE REPOSITORY. A per-epoch row is a
   per-night capture record, so it stays off the public tree (§5 of the paper says so in as many words)
   — but every question asked of a published figure afterwards otherwise costs another full corpus pass.
   The flag takes an explicit path, writes nothing without one, and the paper cites the POOLED record. */
const EPOCH_DUMP = opt('--epoch-dump', null);
/* WHICH PPG DEVICE. The finger is this brief's subject, but the Verity must be runnable through the
   SAME instrument. The deep-dive's 5.92 ms wrist figure is `[CORPUS]`-marked and its §2.2 apparatus was
   never committed — §2.2 describes the method and names no tool — so quoting a finger number against it
   would compare two instruments, only one of which can be re-run. Measuring both here makes the
   comparison same-instrument and turns 5.92 ms into a CHECK ON THIS TOOL rather than a constant. */
/* §4 adjudicates CVHR on SLEEP nights specifically — "n=2 waking is not evidence". The capture corpus
   mixes overnight recordings with daytime segments, so a night qualifies on how much signal it covers
   INSIDE the 20:00–04:00 window, and it needs ≥ 4 h of it. Crude, and deliberately so: it is a property
   of the stamps and the covered duration, not a stage call, and over-including a borderline night is
   safer here than silently excluding a real one. Reported alongside the unfiltered figure so the
   filter's effect is visible rather than assumed.
   🔴 IT USED TO TEST THE MERGED WINDOW'S START HOUR, AND THAT TEST RAN BACKWARDS. A merged night
   starts at its earliest session, so ONE daytime fragment joining the key moved the start into daylight
   and removed the whole night — a night left the population BECAUSE more of its sessions parsed, which
   makes a parser improvement shrink the population and biases the median toward the nights that stayed
   (row 2026-10-28-the-sleep-filter-drops-a-whole-night-for-one-daytime-fragment). Coverage inside the
   window is monotone in parsing instead: a session can only add nocturnal milliseconds, never remove
   them, so no night can be displaced by a fragment outside the window. */
const SLEEP_ONLY = has('--sleep-only');
const SLEEP_START_H = 20;
const SLEEP_END_H = 4;
const SLEEP_MIN_MS = 4 * 3600 * 1000;
const DAY_MS = 86400000;
/* SESSION MERGE (default ON; --no-merge reproduces the pre-2026-08-04 single-file behaviour).
   The O2Ring and the Polar loggers split ONE night across many session files — 1632 finger files across
   18 nights, and the early nights are 100-400 fragments with no single continuous recording. Treating
   one FILE as one night therefore made most of the corpus invisible: only the 9 nights that happened to
   contain one long unbroken file ever produced a row, and raising --max-nights from 30 to 120 changed
   nothing because the cap was never the binding constraint. `trio-batch.mjs` already merges concurrent
   sessions per night ("47 concurrent session(s), 12.2 h merged"); this is that idea, applied here.
   NIGHT KEY is trio-batch's: the date of (start - 12 h), so an evening start and the post-midnight hours
   of the same sleep land on one key. */
/* SESSION MERGE, both sides (finger and ECG). The earlier finger-only version is superseded; its
   asymmetry — a merged finger train paired against ONE ECG file — is what made merged jitter read
   worse. Kept in the history, not in the behaviour.
   REMAINING LIMITATION, deliberate: CVHR is still per-session. `cvhrFromNN` / `detectCVHR` live inside
   analyze() and are not exported, so a merged night carries its LARGEST session's cvhrIndex. A
   merged-night CVHR count therefore does NOT satisfy §3.1's ≥10-night bar and must not be read as
   doing so; exporting them is a compute-path change with a re-bundle and verify-fixtures behind it.
   Superseded note (was: ⚠ INCOMPLETE — the FINGER side merges, the ECG side does not yet). */
const MERGE = !has('--no-merge');
/* §4'S FIDUCIAL COUNTERFACTUAL, off by default: an unflagged run keeps today's behaviour. */
const FIDUCIAL = has('--fiducial');
/* §3.4'S PER-EPOCH SQI ARM. Its figures print on every run that scores epochs; `--sqi` additionally
   emits the arm's verdict and makes the exit code the arm's, which is how `--fiducial` behaves. */
const SQI_ARM = has('--sqi');
/* §POOLING'S ARM. `papers/ppg-quality-gate-pooling.html` Table 1 holds three gates under two
   analyses, and the paper's own claim is that THE ORDER REVERSES between them. So this arm prints
   both columns or neither: a run that produced only the pooled half would reproduce the analysis the
   paper exists to warn about. It also needs the per-beat LED channel, so it is the one arm that runs
   the finger node in the PUBLICATION-PATCHED realm below. */
const POOLING = has('--pooling');
/* §3.3'S RETENTION ARM — TABLE 2. It asks a different question from Table 1: not whether a gate
   RANKS the catastrophes, but what the error distribution looks like after the gate has discarded
   its share. The paper's own behavioural claim is that mean SQI improves both the median and the
   tail as it retains less, while beat coverage makes the median WORSE. That claim is the criterion,
   and the cells ride beside it, exactly as the reversal does for Table 1. The arm reads the same
   per-beat LED channel, so it runs in the publication-patched realm too. */
const RETENTION = has('--retention');
/* ONE ARM'S VERDICT PER RUN, because an emitter exits the process: a run that asked for both would
   print the first object and drop the second with no sign that it had one. */
if (POOLING && RETENTION) {
  console.error('--pooling and --retention each emit one verdict and each ends the run; ask for one arm per run');
  process.exit(2);
}

/* The share of the longer record that two records [t0, t1] have in common, 0 to 1, all in ms. The
   divisor was once scaled to seconds, so the share read 1000 times too large and the 50 % bar of the
   CVHR comparison let every pair through. A record with no duration has no share (§∅).
   The two records are the FILES BEHIND THE TWO INDICES. A merged night publishes the index of its
   largest file only, so the span of the whole night says nothing about what the indices compare. */
const CVHR_MIN_OVERLAP = 0.5;
function overlapShare(a, b) {
  const aMs = a[1] - a[0],
    bMs = b[1] - b[0];
  return aMs > 0 && bMs > 0 ? Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0])) / Math.max(aMs, bMs) : null;
}

/* NOCTURNAL MILLISECONDS of one span, on the floating wall clock (CLAUDE.md §5: every hour here comes
   from getUTC*, so the figure does not depend on the reader's zone). The windows are
   [D 20:00, D+1 04:00) over successive days, which tile without overlap, so a span is never counted
   twice. ∅ — a span with a non-finite end is UNKNOWN, not zero: a session whose duration nobody
   measured must not read as a session that covered no night. */
export function nocturnalMs(t0, t1, startHour = SLEEP_START_H, endHour = SLEEP_END_H) {
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  if (t1 <= t0) return 0;
  let acc = 0;
  const first = Math.floor(t0 / DAY_MS) - 1;
  const last = Math.floor(t1 / DAY_MS) + 1;
  for (let d = first; d <= last; d++) {
    const ws = d * DAY_MS + startHour * 3600 * 1000;
    const we = (d + 1) * DAY_MS + endHour * 3600 * 1000;
    const ov = Math.min(t1, we) - Math.max(t0, ws);
    if (ov > 0) acc += ov;
  }
  return acc;
}

/* THE NIGHT-LEVEL FIGURE, and it is COVERED, not span: a merged night with holes must not claim the
   holes as sleep — the same rule buildEcgNights already applies to the reference. `knownMs` sums the
   spans that could be computed and `unknown` counts the ones that could not, so a night that misses
   the bar with an unknown span in it is UNDECIDED rather than excluded. */
export function nocturnalCoverage(spans) {
  let knownMs = 0;
  let unknown = 0;
  for (const sp of spans || []) {
    const n = sp ? nocturnalMs(sp[0], sp[1]) : null;
    if (n == null) unknown++;
    else knownMs += n;
  }
  return { knownMs, unknown, qualifies: knownMs >= SLEEP_MIN_MS };
}
const DEVICE = String(opt('--device', 'o2ring')).toLowerCase();
const PPG_UNIT = `${DEVICE} PPG files`;

/* THE PRINTED UNIT IS THE MODE'S UNIT. `buildUnits` returns one unit per NIGHT under the default and
   one per FILE under `--no-merge`, so a line that says `night(s)` in both modes is wrong in one of
   them. Every count line below reads this word. The population denominator keeps `snap.unit`, which
   is a FILE count in BOTH modes, so a line that divides one by the other now names both units
   instead of quoting one word over two populations (#4150). */
const UNIT_WORD = MERGE ? 'night(s)' : PPG_UNIT;
/* ⚠️ THE SAME DEVICE IS NAMED TWO WAYS, and matching only one reports an EMPTY corpus as no data.
   The Verity Sense appears as `Polar_VeritySense_<serial>` when the capture host wrote it and as
   `Polar_Sense_<serial>` when Polar Sensor Logger did — identical serial (`0C301E3F` on this corpus),
   one physical armband. The repo already treats the PSL spelling as the Verity elsewhere: PpgDex's
   equivalence input is `Polar_Sense_BBBBBBBB_20260621_060523_PPG.txt`.
   Measured 2026-08-18 on the PSL tree: the old `/VeritySense/` pattern matched **0 of 1980** files
   while **54** wrist PPG and **50** paired H10 ECG files were present. A `--device verity` run there
   reported nothing to report, which reads as "the corpus cannot answer this" rather than "the tool
   cannot see it" — and that is the reading that kept a settling measurement looking impossible. */
const PPG_RE = DEVICE === 'verity' ? /(?:VeritySense|Polar_Sense).*_PPG\.txt$/i : /O2Ring.*_PPG\.txt$/i;

import {
  EPOCH_MS,
  MATCH_MS,
  HR_BIN_MS,
  MAX_LAG_MS,
  mean,
  sd,
  quantile,
  median,
  hrEnvelope,
  envelopeLagMs,
  refineLagByMatch,
  matchBeats,
  refinePeaks,
  ppiJitterMs,
  rateAgreement
} from './ppi-match.mjs';
import { capByNights, coverageIdentity, dedupeByIdentity, gitCommitOf, headNightKeyWith, nightKeyOf, notCovered, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { rPeakTimesOnAxis } from './pat-matchrate-strict.mjs';

/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM (row 2026-10-17-sample-parsers-called-without-their-sidecar) ──
   One shared reader names which of four things happened per stream, and the tally prints beside the
   numbers. An absent sidecar is validity UNKNOWN, never a clean stream, so `runsText` is `null` in
   every state but `read` and the call below stays guarded. The sidecar is read ONCE per recording,
   not once per arm, so the tally counts streams rather than parses. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;
/* Re-exported so the existing import surface of this file is unchanged for any consumer. */
export { hrEnvelope, envelopeLagMs, refineLagByMatch, matchBeats, refinePeaks, ppiJitterMs, rateAgreement };

/* ═══════════════════════════ THE PER-EPOCH ARM — PURE HALF ═══════════════════════════════════════
 * WHY IT EXISTS. `papers/ppg-ecg-hrv-validation.html` quotes its headline rMSSD bias as the median
 * over nights of each night's median PER-EPOCH bias, fits `rMSSD²_ppg = rMSSD²_ecg + k·σ²` per night,
 * and splits the corpus on |ΔrMSSD| > 25 %. This tool published a WHOLE-RECORD rMSSD bias, which is a
 * DIFFERENT ESTIMATOR over the same nights. So the paper's primary numbers had no producer (residue
 * `2026-10-27-the-ppg-ecg-hrv-paper-has-no-committed-producer`), and the gap between the published
 * +4.24 % and this tool's +6.52 % could not be attributed to population or to estimator.
 *
 * NO HRV MATH IS REIMPLEMENTED (§3.5). Each side's per-epoch rMSSD/SDNN comes from THAT NODE'S OWN
 * EXPORTED ESTIMATOR — `PPGDSP.timeDomain`, `ECGDSP.rmssd`, `ECGDSP.std` — fed the node's own published
 * interval series under the node's own masking rule, reproduced from the node's own epoch loop
 * (`ppgdex-dsp.js buildEpochs`, `ecgdex-dsp.js epochEngine`). The ONE thing that changes is the GRID.
 *
 * WHY THE GRID HAD TO MOVE. Each node anchors `epochs[]` to its own record `t0`, so the two grids
 * differ by a per-night phase and a published-epoch pairing can overlap by as little as 150 s of 300 s.
 * Pairing them reports that phase as a device difference. The jitter loop already walks a COMMON
 * ABSOLUTE grid, so the per-epoch arm rides it and both devices are scored on the same seconds.
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */

/* PRE-STATED, never fitted to the data they judge (§🧾). The 25 % split and the 15 ms band are the
   paper's own; the k-fit floor is this tool's, because a three-epoch regression names a slope and
   measures nothing. */
const CAT_BIAS_PCT = 25;
const JIT_BAND_MS = 15;
const MIN_KFIT_EPOCHS = 5;
/* ── §3.4'S CONSTANTS, every one of them the NODE'S OWN or derived from the TEST, never from this data.
   SQI_CLEAN_CUT is the cut `ppgdex-dsp.js` itself applies when it publishes `cleanBeatPct` (:5793) and
   when it accepts an interval's endpoints (:5532). SQI_MIN_NIGHTS is a property of the signed-rank
   test and not a taste: under the exact two-sided null the smallest attainable p is 2/2ⁿ, so it is
   0.125 at n = 4, 0.0625 at n = 5 and 0.03125 at n = 6 — SIX is therefore the smallest night count at
   which this test can reject at 0.05 at all, and a run below it would publish a p that could not have
   been small whatever the data did.

   ⚠️ IT READ 5, and the 5-night proof run is what showed the floor was off by one: it printed
   `p = 0.0625 [exact, n = 5, W+ = 15]` with every night above chance — the most extreme result five
   nights can produce — so the floor admitted a run whose best possible p misses 0.05. The old comment
   was true about n = 4 and silent about the n it actually set. The leg below now DERIVES the floor
   from `wilcoxonSignedRank` rather than restating this paragraph, so the number and its reason cannot
   drift apart again.

   SQI_PUBLISHED_AUC and SQI_REPRO_BAND state the criterion AHEAD of the run — the published figure is
   a prior claim, so a band around it is pre-stated rather than fitted. */
const SQI_MIN_BEATS = 5;
const SQI_CLEAN_CUT = 0.5;
const SQI_MIN_NIGHTS = 6;
/* 🔴 THE PUBLISHED FIGURE IS DEVICE-KEYED, and this arm first reproduced the very defect the jitter
   arm had already been taught — see the DEVICE-KEYED reference note at the jitter summary below.
   §3.4's 0.763 is a VERITY ARMBAND figure, measured on the Verity + H10 corpus. `--device` defaults
   to o2ring, so the first 30-night run of this arm (2026-11-04) compared an O2Ring FINGER median of
   0.862 against it and printed FAIL at a deviation of 0.099 — a real measurement held against a
   reference that does not describe it. No published §3.4 AUC exists for the finger, so for any device
   but the Verity the reproduction criterion DOES NOT BIND: the arm reports its measurement and the
   verdict reads NOT_APPLICABLE, which is what the contract's "examined, and the rule does not bind"
   is for. A label must travel with the number it labels. */
const SQI_PUBLISHED_BY_DEVICE = {
  verity: { auc: 0.763, iqr: '0.645–0.791', aboveChance: '9 of 10', p: 0.014, paper: 'papers/ppg-ecg-hrv-validation.html' }
};
export function sqiPublishedFor(device) {
  const p = SQI_PUBLISHED_BY_DEVICE[String(device).toLowerCase()];
  return p || null;
}
const SQI_PUBLISHED = sqiPublishedFor(DEVICE);
const SQI_PUBLISHED_AUC = SQI_PUBLISHED ? SQI_PUBLISHED.auc : null;
const SQI_REPRO_BAND = 0.05;
/* THE POOLING ARM'S PRE-STATED FIGURES AND GATE DECLARATIONS LIVE HERE, beside §3.4's, and
   not beside the report that reads them: a `const` initialises in source order, and the
   selftest runs before the arm. The same reason the status decision above is pure. */
const POOL_PUBLISHED_BY_DEVICE = {
  verity: {
    paper: 'papers/ppg-quality-gate-pooling.html',
    epochs: 1488,
    nights: 10,
    gates: {
      sqi: { pooledAuc: 0.556, pooledP: 0.011, clusteredAuc: 0.763, iqr: '0.645–0.791', above: '9/10', clusteredP: 0.014 },
      led: { pooledAuc: 0.642, pooledP: 8e-10, clusteredAuc: 0.7, iqr: '0.610–0.760', above: '10/10', clusteredP: 0.002 },
      cov: { pooledAuc: 0.737, pooledP: 7e-23, clusteredAuc: 0.629, iqr: '0.561–0.729', above: '8/10', clusteredP: 0.106 }
    }
  }
};
const POOL_PUBLISHED = POOL_PUBLISHED_BY_DEVICE[DEVICE] || null;
/* The same band §3.4 pre-states, and for the same reason: it is a band around a PRIOR claim. */
const POOL_REPRO_BAND = SQI_REPRO_BAND;
/* The gate names, their labels and the DIRECTION of each score. Every gate is negated, because a
   catastrophic epoch is the one with WORSE quality — low SQI, low agreement, low coverage. A gate
   that ranked the other way about would read as an AUC under 0.5 rather than as a reversed order. */
const POOL_GATES = [
  { key: 'sqi', label: 'mean SQI (shipped)', field: 'sqiMean' },
  { key: 'led', label: 'LED agreement', field: 'ledMean' },
  { key: 'cov', label: 'beat coverage', field: 'covRatio' }
];
/* TABLE 2'S PRE-STATED FIGURES, in this block and for the same reason as Table 1's: a `const`
   initialises in source order and the selftest runs before the arm. Each cell is the median or the
   p90 of the ABSOLUTE rMSSD error over the epochs a gate retained, and the ungated row is the same
   population under no gate at all. */
const T2_PUBLISHED_BY_DEVICE = {
  verity: {
    paper: 'papers/ppg-quality-gate-pooling.html',
    epochs: 1488,
    nights: 10,
    ungated: { median: 4.43, p90: 25.8 },
    gates: {
      sqi: { 90: { median: 4.22, p90: 22.85 }, 80: { median: 4.09, p90: 22.62 }, 70: { median: 3.92, p90: 21.43 } },
      led: { 90: { median: 4.15, p90: 25.17 }, 80: { median: 4.03, p90: 23.62 }, 70: { median: 3.95, p90: 23.41 } },
      cov: { 90: { median: 4.39, p90: 24.79 }, 80: { median: 4.7, p90: 24.56 }, 70: { median: 4.89, p90: 23.44 } }
    }
  }
};
const T2_PUBLISHED = T2_PUBLISHED_BY_DEVICE[DEVICE] || null;
/* THE RETENTION PERCENTILES THE PAPER USES, in the order it prints them. */
const T2_RETENTIONS = [90, 80, 70];
/* THE TWO GATES SECTION 3.3 MAKES A CLAIM ABOUT. LED agreement carries no such claim there, so no
   leg of the criterion reads it and its cells only print. */
const T2_MONOTONIC_GATE = 'sqi';
const T2_HARMFUL_GATE = 'cov';
/* A FLOAT TOLERANCE, never a threshold: two cells that differ in the sixteenth digit are the same
   cell, and "never worse" must not turn on a rounding artefact. */
const T2_EPS = 1e-12;
/* The STATUS decision, pure and separate from the emitter, because the emitter exits the process and
   cannot be called from a selftest. NOT_RUN outranks everything (nothing was examined); then an absent
   published figure, which is a statement about the REFERENCE and not about power; then the test's own
   floor; and only then the reproduction band. */
export function sqiVerdictStatus(nNights, publishedAuc, deviation, minNights, band) {
  if (!nNights) return 'NOT_RUN';
  if (publishedAuc == null) return 'NOT_APPLICABLE';
  if (nNights < minNights) return 'UNDERPOWERED';
  return deviation <= band ? 'PASS' : 'FAIL';
}
/* WHICH STATUSES MAY CARRY A RESULT — the contract's rule, not this tool's taste. `verdict.js`'s
   `validate()` (the resultless branch, beside the UNDERPOWERED one) refuses a `result` beside
   NOT_RUN and beside NOT_APPLICABLE: nothing was examined in the first case, and in the second the
   criterion does not bind so no result EXISTS under it. The rule is inline in that function and not
   exported, so it is restated here as one predicate rather than spelled out at the two sites that
   need it — and the selftest legs below pin it, because BOTH halves were found by running the arm
   and reading a non-zero exit, never by reading the contract first.

   The measurement does not vanish with the result field: a resultless status names its figures in
   the `reason`, in numerals, so a machine reader still sees what was measured and sees that it is
   not being claimed against a threshold. */
export function sqiStatusCarriesResult(status) {
  return status !== 'NOT_RUN' && status !== 'NOT_APPLICABLE';
}
/* The exact null enumerates subset sums of the signed ranks, so its count is an integer up to 2ⁿ and
   stays exact in a double to n = 53. Above that the arm refuses rather than switching to a normal
   approximation nobody asked for — this corpus has 30 nights. */
const SQI_EXACT_MAX_N = 53;

/* §4's clean-adjacency mask in the KEPT frame, rebuilt from the index map PpgDex publishes.
   `adj[j]` is true when the pair (j−1, j) was adjacent in the ORIGINAL train: a pair spanning a
   corrected or dropped interval is not a successive difference, and `timeDomain` must not count it.
   This is the node's own projection (`ppgdex-dsp.js`, `kIdx = corr.keptIdx`), not a new rule. */
export function adjFromKeptIdx(keptIdx) {
  if (!Array.isArray(keptIdx) || keptIdx.length === 0) return null;
  const adj = new Array(keptIdx.length);
  for (let j = 0; j < keptIdx.length; j++) adj[j] = j === 0 || keptIdx[j] === keptIdx[j - 1] + 1;
  return adj;
}

/* ECGDex's pair mask, one forward pass over the WHOLE record because that is how the node walks it:
   `dropped` persists across a window boundary, so the first survivor after a gap is marked 1 even when
   the gap sat in the previous window. `null` marks an interval the node removes outright — it never
   enters a segment, and a 0 in its place would silently convert an absence into a measured pair (§∅). */
export function ecgSkipSeries(spansGap, n) {
  const out = new Array(n);
  let dropped = false;
  for (let i = 0; i < n; i++) {
    if (spansGap && spansGap[i]) {
      out[i] = null;
      dropped = true;
      continue;
    }
    out[i] = dropped ? 1 : 0;
    dropped = false;
  }
  return out;
}

/* Half-open on both ends, matching both nodes' own epoch selection (`tt[i] >= e0 && tt[i] < e0 + 300`).
   A beat landing exactly on the boundary belongs to the window after it, in exactly one window. */
export function windowIdx(ttMs, t0, t1) {
  const idx = [];
  for (let i = 0; i < ttMs.length; i++) if (ttMs[i] >= t0 && ttMs[i] < t1) idx.push(i);
  return idx;
}

/* 🔴 THE ONE-SESSION RULE. A merged night is several recordings; each carries its OWN interval series,
   and the series are not concatenable — the gap between two sessions is not an RR interval. An epoch
   window that is not wholly inside ONE session has no per-epoch HRV to report, so it REFUSES with a
   named reason rather than borrowing a neighbour's series (§∅, owner ruling 2026-09-17: a
   discontinuity refuses). Two covering sessions is ambiguous, not better, and refuses too. */
export function coveringSession(sessions, t0, t1) {
  if (!Array.isArray(sessions)) return null;
  const hit = sessions.filter((s) => s && s.t0 <= t0 && s.t1 >= t1);
  return hit.length === 1 ? hit[0] : null;
}

/* THE PAPER'S MODEL, fitted per night: `rMSSD²_ppg = rMSSD²_ecg + k·σ²`, i.e. y = k·x through the
   ORIGIN with y the squared-rMSSD difference and x the measured jitter variance. The intercept is not
   free, because the model's whole claim is that zero jitter costs zero bias — fitting one would let a
   night with a rMSSD offset of construction buy a flattering k.
   TWO R² ARE REPORTED because the two conventions disagree on a through-origin fit and the paper's
   0.964 does not say which it used: `r2` is centred (against the mean of y, the conventional and
   stricter reading) and `r2Unc` is uncentred (against zero, which is the fit's own null). */
export function kFitThroughOrigin(pts) {
  const use = (pts || []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
  if (use.length < MIN_KFIT_EPOCHS) return null;
  let sxy = 0,
    sxx = 0,
    sy = 0;
  for (const p of use) {
    sxy += p.x * p.y;
    sxx += p.x * p.x;
    sy += p.y;
  }
  if (!(sxx > 0)) return null;
  const k = sxy / sxx;
  const ybar = sy / use.length;
  /* 🔴 THREE DENOMINATORS OVER ONE RESIDUAL SUM, because a published R² does not say which it divided by
     and the three differ by more than an order of magnitude here. `ssr` is the same for all three — the
     fit is the fit — and only the TOTAL changes:
       r2       variance of the INCREMENT rMSSD²f − rMSSD²e        → does jitter explain the GAP it claims to
       r2Unc    Σ of that increment squared, uncentred             → the same question with no intercept allowance
       r2Model  variance of rMSSD²f itself (needs p.ref)           → does the MODEL predict the PPG value
     The third is near-tautological whenever rMSSD²e explains most of rMSSD²f, which on paired devices it
     always does, so it can read ~0.96 while the first reads ~0.09 over identical residuals. Reporting one
     without naming it is how a reference term gets published as a model fit. */
  const refs = use.filter((p) => Number.isFinite(p.ref));
  const refbar = refs.length === use.length && refs.length ? refs.reduce((a, p) => a + p.ref, 0) / refs.length : null;
  let ssr = 0,
    sst = 0,
    sstU = 0,
    sstM = 0;
  for (const p of use) {
    const r = p.y - k * p.x;
    ssr += r * r;
    sst += (p.y - ybar) * (p.y - ybar);
    sstU += p.y * p.y;
    if (refbar != null) sstM += (p.ref - refbar) * (p.ref - refbar);
  }
  return {
    k,
    r2: sst > 0 ? 1 - ssr / sst : null,
    r2Unc: sstU > 0 ? 1 - ssr / sstU : null,
    r2Model: refbar != null && sstM > 0 ? 1 - ssr / sstM : null,
    n: use.length
  };
}

/* 🔴 THE SAME MODEL WITH THE REFERENCE COEFFICIENT FREED, because the paper writes rMSSD²f = rMSSD²e +
   k·σ² — coefficient 1 on the reference, CONSTRAINED — and a fit that frees it answers a different
   question with the same symbols:  rMSSD²f = a·rMSSD²e + k·σ².  Freeing `a` lets the reference term
   absorb scale, which lifts the model-level R² toward 1 and moves k, so the two fits can disagree about
   whether the model holds while quoting one equation. This is reported BESIDE the constrained fit, never
   instead of it: the constrained one is the paper's claim, the free one is the estimator that reproduces
   a published pair, and naming which is which is the whole point of having a producer.
   Least squares with no intercept over two predictors — a 2×2 normal system, solved in closed form. */
/* THE SQUARED PEARSON between the two devices' per-epoch rMSSD. This is NOT the jitter model's R²
   and is no substitute for it: it asks only how much of one device's epoch-to-epoch rMSSD variation
   the other tracks, with no model in it at all. It is published because a reader who meets a bare
   "R² = 0.964" cannot tell which quantity was reported, and this is the most charitable candidate —
   so the paper needs its measured value rather than an assumption about it. Null below the fit floor
   or when either side has no variance (a constant column has no correlation, §∅). */
export function r2Pair(xs, ys) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < MIN_KFIT_EPOCHS) return null;
  const ok = xs.map((x, i) => [x, ys[i]]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  if (ok.length < MIN_KFIT_EPOCHS) return null;
  const mx = ok.reduce((a, [v]) => a + v, 0) / ok.length;
  const my = ok.reduce((a, [, v]) => a + v, 0) / ok.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [a, b] of ok) {
    sxy += (a - mx) * (b - my);
    sxx += (a - mx) ** 2;
    syy += (b - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? (sxy * sxy) / (sxx * syy) : null;
}

export function kFitTwoTerm(pts) {
  const use = (pts || []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.ref) && Number.isFinite(p.refE));
  if (use.length < MIN_KFIT_EPOCHS) return null;
  let s11 = 0,
    s12 = 0,
    s22 = 0,
    s1y = 0,
    s2y = 0,
    sy = 0;
  for (const p of use) {
    s11 += p.refE * p.refE;
    s12 += p.refE * p.x;
    s22 += p.x * p.x;
    s1y += p.refE * p.ref;
    s2y += p.x * p.ref;
    sy += p.ref;
  }
  const det = s11 * s22 - s12 * s12;
  if (!(Math.abs(det) > 0)) return null;
  const a = (s1y * s22 - s2y * s12) / det;
  const k = (s2y * s11 - s1y * s12) / det;
  const ybar = sy / use.length;
  let ssr = 0,
    sst = 0;
  for (const p of use) {
    const r = p.ref - (a * p.refE + k * p.x);
    ssr += r * r;
    sst += (p.ref - ybar) * (p.ref - ybar);
  }
  return { a, k, r2Model: sst > 0 ? 1 - ssr / sst : null, n: use.length };
}

/* THE BUDGET, INVERTED FROM THE SAME MODEL rather than quoted. For a fractional rMSSD bias p the model
   gives rMSSD_ppg = rMSSD_ecg·(1+p), so k·σ² = rMSSD_ecg²·((1+p)² − 1) and σ follows in closed form.
   A budget is therefore a statement about THREE things — k, the tolerated p, and the REFERENCE rMSSD it
   is a fraction of — and quoting a σ without naming the reference publishes a number that cannot be
   checked. The caller passes a MEASURED reference; this function invents none. */
export function sigmaForBias(k, refRmssd, frac) {
  if (!(k > 0) || !(refRmssd > 0) || !(frac > 0)) return null;
  return refRmssd * Math.sqrt(((1 + frac) * (1 + frac) - 1) / k);
}

/* THE CATASTROPHIC SPLIT. The paper's claim is not that bias correlates with jitter — it is that the
   epochs where rMSSD fails are the HIGH-JITTER epochs, so the split is reported as the two
   populations' jitter medians and their shares above the band, never as one correlation. Pooled over
   every scored epoch in the corpus, because the claim is about the corpus. */
export function catastrophicSplit(eps, biasPct, bandMs) {
  const use = (eps || []).filter((e) => e && Number.isFinite(e.rmBiasPct) && Number.isFinite(e.jitter));
  if (!use.length) return null;
  const inSet = use.filter((e) => Math.abs(e.rmBiasPct) > biasPct);
  const outSet = use.filter((e) => Math.abs(e.rmBiasPct) <= biasPct);
  const above = (a) => (a.length ? a.filter((e) => e.jitter > bandMs).length / a.length : null);
  return {
    n: use.length,
    nCat: inSet.length,
    catShare: inSet.length / use.length,
    jitIn: inSet.length ? median(inSet.map((e) => e.jitter)) : null,
    jitOut: outSet.length ? median(outSet.map((e) => e.jitter)) : null,
    aboveIn: above(inSet),
    aboveOut: above(outSet)
  };
}

/* ══════ THE PER-EPOCH SQI ARM (§3.4), AS SOURCE ══════
 * §3.4 reports that the shipped per-beat SQI discriminates catastrophic epochs within a night at a
 * median AUC of 0.763 (IQR 0.645–0.791, above chance on 9 of 10 evaluable nights, Wilcoxon p = 0.014).
 * All four figures are Draft v2 measurements carried with no producer — the last open half of row
 * `2026-10-28-three-paper-panels-are-carried-from-draft-v2-with-no-producer`.
 *
 * NOTHING IS REIMPLEMENTED (§3.5's rule, applied to a quality channel). The score is the node's OWN
 * per-beat `sqi`, read off `PPGDSP.analyze`'s published array against its published `beatTimes`:
 * `ppgdex-dsp.js:5433` builds `sqi` on `det.peaks` and `:6143` publishes those same peaks' times,
 * so the two share an index by construction. The two epoch aggregates are the node's own as well —
 * the mean (`:5792`) and the ≥ 0.5 clean-beat share (`:5793`). A third aggregate invented here would
 * measure this tool's taste rather than the shipped gate.
 *
 * THE LABEL IS THE ONE §3.3 PUBLISHES — |ΔrMSSD| > 25 % against the paired ECG epoch, computed by the
 * per-epoch arm above and read, not recomputed. A second epoch grid is exactly how the companion
 * paper's catastrophic population (158 of 1,488) came to disagree with this one (283 of 1,961).
 *
 * WITHIN NIGHTS, NEVER POOLED. The companion paper's whole subject is that pooling inverts the
 * ranking, because each night's SQI sits on its own scale. So the AUC is computed per night and the
 * nights are summarised, and no pooled AUC is printed at all — a figure that is not printed cannot be
 * quoted.
 */

/* THE EPOCH'S SQI, from the covering session's own beat grid. ∅ — a beat the node did not score is
   skipped, never counted as zero quality, and an epoch under the beat floor is NAMED rather than
   silently scored: a mean over two beats is not this epoch's quality. */
export function epochSqi(s, t0, t1) {
  if (!s || !s.sqi || !s.beatMs || !s.sqi.length || !s.beatMs.length) return { ok: false, reason: 'no-sqi-channel' };
  let sum = 0,
    n = 0,
    clean = 0;
  const lim = Math.min(s.beatMs.length, s.sqi.length);
  for (let i = 0; i < lim; i++) {
    const t = s.beatMs[i];
    if (!(t >= t0 && t < t1)) continue;
    const q = s.sqi[i];
    if (!Number.isFinite(q)) continue;
    sum += q;
    n++;
    if (q >= SQI_CLEAN_CUT) clean++;
  }
  if (n < SQI_MIN_BEATS) return { ok: false, reason: n === 0 ? 'no-scored-beat' : 'thin-sqi-epoch' };
  return { ok: true, mean: sum / n, cleanShare: clean / n, n };
}

/* ═══════════════════ §POOLING'S TWO FURTHER GATES, UNDER epochSqi's DISCIPLINE ═══════════════════
 * `papers/ppg-quality-gate-pooling.html` Table 1 scores THREE gates over one epoch population, and
 * only the first of them had a producer. Each of these reads the SAME covering session, the SAME
 * window and the SAME beat floor as `epochSqi`, so the three gates are scored on identical seconds
 * and a gate's ranking cannot come from a population of its own.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/* GATE 2 — the epoch's mean LED agreement. The paper defines it as the epoch mean of the fraction of
   the three optical channels that agreed on each beat, which is the node's own per-beat `agree`. ∅ —
   a beat the node left unscored is skipped, never counted as nought agreement, and an epoch under the
   beat floor is NAMED rather than scored over two beats. */
export function epochLed(s, t0, t1) {
  if (!s || !s.led || !s.beatMs || !s.led.length || !s.beatMs.length) return { ok: false, reason: 'no-led-channel' };
  let sum = 0,
    n = 0;
  const lim = Math.min(s.beatMs.length, s.led.length);
  for (let i = 0; i < lim; i++) {
    const t = s.beatMs[i];
    if (!(t >= t0 && t < t1)) continue;
    const a = s.led[i];
    if (!Number.isFinite(a)) continue;
    sum += a;
    n++;
  }
  if (n < SQI_MIN_BEATS) return { ok: false, reason: n === 0 ? 'no-scored-beat' : 'thin-led-epoch' };
  return { ok: true, mean: sum / n, n };
}

/* GATE 3 — the epoch's beat coverage, and it is NOT the node's clean-beat share. The paper's own
   methods list defines it as detected beats × median interval ÷ epoch duration, so it is computed
   here from the published beat times alone. `ppgdex-dsp.js:7232` publishes `coveragePct` as
   `cleanBeatPct`, a DIFFERENT quantity, and substituting it would reproduce the paper's row with
   another measurement wearing its name.
   ∅ — the median interval needs two beats inside the window; one beat gives a count and no interval,
   so the epoch is named rather than assigned a coverage of its own duration. */
export function epochCoverage(s, t0, t1) {
  if (!s || !s.beatMs || !s.beatMs.length) return { ok: false, reason: 'no-beat-channel' };
  const inWin = [];
  for (let i = 0; i < s.beatMs.length; i++) {
    const t = s.beatMs[i];
    if (t >= t0 && t < t1) inWin.push(t);
  }
  if (inWin.length < SQI_MIN_BEATS) return { ok: false, reason: inWin.length === 0 ? 'no-beat' : 'thin-coverage-epoch' };
  const d = [];
  for (let i = 1; i < inWin.length; i++) d.push(inWin[i] - inWin[i - 1]);
  const med = median(d);
  if (!(med > 0)) return { ok: false, reason: 'no-median-interval' };
  const dur = t1 - t0;
  if (!(dur > 0)) return { ok: false, reason: 'no-epoch-duration' };
  return { ok: true, ratio: (inWin.length * med) / dur, n: inWin.length, medIntervalMs: med };
}

/* THE AUC AS A RANK STATISTIC with MID-RANKS, so a tied pair counts half — which is what an AUC means
   and what a threshold sweep over a tied score would also give. ∅ — an AUC over one class is not
   chance, it is undefined, so this returns null rather than 0.5. */
export function aucMidRank(pos, neg) {
  const P2 = (pos || []).filter(Number.isFinite),
    N2 = (neg || []).filter(Number.isFinite);
  if (!P2.length || !N2.length) return null;
  const all = P2.map((v) => ({ v, p: 1 })).concat(N2.map((v) => ({ v, p: 0 })));
  all.sort((a, b) => a.v - b.v);
  let i = 0,
    rsum = 0;
  while (i < all.length) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    const mid = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) if (all[k].p) rsum += mid;
    i = j + 1;
  }
  return (rsum - (P2.length * (P2.length + 1)) / 2) / (P2.length * N2.length);
}

/* THE SIGNED-RANK TEST, COMPUTED. The paper's own limitations section says a p-value without a
   producer is what this re-cut exists to remove, so this arm computes the test instead of carrying
   Draft v2's 0.014. Zeros are dropped — the test's own convention — and the drop is reported, because
   it changes n. Ties take mid-ranks and the null enumerates sign flips of THOSE ranks: the conditional
   exact test, by subset-sum over doubled ranks, not a table lookup and not a normal approximation. */
/* AN EXACT p CANNOT BE ZERO, and a fixed-point print manufactures one. The smallest value the exact
   two-sided null can take is 2/2ⁿ, so at n = 26 it is 2.98e-8 — and `toFixed(4)` printed that as
   `0.0000` while `toFixed(6)` stored it in the verdict as `0`. A reader cannot tell that zero from a
   measured zero, and no p is ever measured at zero: this is §∅ pointed at a derived statistic rather
   than at a sample. Measured 2026-11-04 on the 26-night Verity run, W+ = 351 = n(n+1)/2, every night
   above chance.

   So ONE formatter, used by the printed line and by the verdict field alike: three significant
   figures, in exponential form below the fixed-point floor. The leg below derives the smallest
   attainable p from this file's own test rather than quoting the arithmetic. */
export function fmtExactP(p) {
  if (p == null || !Number.isFinite(p)) return null;
  if (p === 0) return '0';
  return p < 1e-4 ? p.toExponential(2) : String(+p.toPrecision(3));
}
export function wilcoxonSignedRank(diffs, nullValue = 0) {
  const d = (diffs || []).filter(Number.isFinite).map((x) => x - nullValue);
  const nz = d.filter((x) => x !== 0);
  const nDropped = d.length - nz.length;
  if (!nz.length) return null;
  const abs = nz.map((x) => ({ a: Math.abs(x), s: x > 0 ? 1 : -1 }));
  abs.sort((x, y) => x.a - y.a);
  const rank = new Array(abs.length);
  let i = 0;
  while (i < abs.length) {
    let j = i;
    while (j + 1 < abs.length && abs[j + 1].a === abs[i].a) j++;
    const mid = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) rank[k] = mid;
    i = j + 1;
  }
  const n = abs.length;
  const total = rank.reduce((a, r) => a + r, 0);
  const wPlus = abs.reduce((a, x, k) => a + (x.s > 0 ? rank[k] : 0), 0);
  const stat = Math.min(wPlus, total - wPlus);
  const positives = abs.filter((x) => x.s > 0).length;
  if (n > SQI_EXACT_MAX_N) return { n, nDropped, wPlus, stat, positives, p: null, exact: false, reason: 'n-over-exact-limit' };
  const r2 = rank.map((r) => Math.round(r * 2));
  const T2 = r2.reduce((a, b) => a + b, 0);
  const dp = new Float64Array(T2 + 1);
  dp[0] = 1;
  for (const r of r2) for (let v = T2; v >= r; v--) if (dp[v - r]) dp[v] += dp[v - r];
  const s2 = Math.round(stat * 2);
  let hit = 0;
  for (let v = 0; v <= T2; v++) if (dp[v] && Math.min(v, T2 - v) <= s2) hit += dp[v];
  return { n, nDropped, wPlus, stat, positives, p: Math.min(1, hit / 2 ** n), exact: true };
}

/* ONE AUC PER NIGHT. A night with one class only is EXCLUDED under its own reason and counted, never
   scored as 0.5: an undiscriminable night and a night with nothing to discriminate are different
   facts, and averaging the second into the first is how a null result acquires a median. */
export function nightAucs(rows, biasPct, pick) {
  const byNight = new Map();
  for (const r of rows || []) {
    if (!r || !Number.isFinite(r.rmBiasPct)) continue;
    if (!byNight.has(r.night)) byNight.set(r.night, []);
    byNight.get(r.night).push(r);
  }
  const nights = [],
    excluded = [];
  for (const [night, rs] of byNight) {
    const scored = rs.filter((r) => Number.isFinite(pick(r)));
    if (!scored.length) {
      excluded.push({ night, reason: 'no-sqi-scored-epoch' });
      continue;
    }
    const pos = scored.filter((r) => Math.abs(r.rmBiasPct) > biasPct).map(pick);
    const neg = scored.filter((r) => Math.abs(r.rmBiasPct) <= biasPct).map(pick);
    if (!pos.length) {
      excluded.push({ night, reason: 'no-catastrophic-epoch' });
      continue;
    }
    if (!neg.length) {
      excluded.push({ night, reason: 'every-epoch-catastrophic' });
      continue;
    }
    nights.push({ night, n: scored.length, nCat: pos.length, auc: aucMidRank(pos, neg) });
  }
  nights.sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : 0));
  return { nights, excluded };
}

/* ══════════════════════ THE POOLED TEST, AND WHY IT IS A SEPARATE STATISTIC ══════════════════════
 * The paper's pooled column treats all 1,488 epochs as one sample, which is the analysis its own
 * night-clustered column exists to contradict. Reproducing the contradiction needs BOTH, so this is
 * the pooled half: a Mann-Whitney U over the concatenated epochs, the exact statistic the paper names.
 *
 * TIES ARE CORRECTED, because they are not rare here — a gate like beat coverage saturates at one and
 * an uncorrected variance would inflate every z on that gate alone. U itself comes from `aucMidRank`,
 * so the AUC and the test cannot disagree about the same ranks.
 *
 * THE TAIL IS COMPUTED, NOT APPROXIMATED TO SEVEN DIGITS. The published p values reach 7e-23, and the
 * textbook erf approximation carries an ABSOLUTE error near 1.5e-7, which says nothing at all about a
 * tail that small. So this uses the series below 1 and the Mills-ratio continued fraction above it,
 * both accurate in double precision, and the object names the method rather than leaving a reader to
 * assume one. A p value is reported BESIDE the criterion here and is never the criterion itself: a
 * band around 7e-23 would be a band around a number no corpus can land on twice.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/* The upper standard-normal tail, Q(z) = P(Z > z), for z >= 0. */
export function normalTailQ(z) {
  if (!Number.isFinite(z)) return null;
  const x = Math.abs(z);
  const pdf = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  if (x <= 1) {
    /* erf by its Taylor series, which converges fast well inside this range. */
    let term = x,
      sum = x,
      n = 0;
    while (Math.abs(term) > 1e-18 && n < 200) {
      n++;
      term *= (-1 * x * x) / n;
      sum += term / (2 * n + 1);
    }
    const erf = (2 / Math.sqrt(Math.PI)) * sum;
    const q = 0.5 * (1 - erf);
    return z >= 0 ? q : 1 - q;
  }
  let f = 0;
  for (let n = 240; n >= 1; n--) f = n / (x + f);
  const q = pdf / (x + f);
  return z >= 0 ? q : 1 - q;
}

/* MANN-WHITNEY U over two independent samples, two-sided, tie-corrected, with a continuity
   correction. ∅ — a test over one class is not a null result, so it returns null. */
export function mannWhitneyU(pos, neg) {
  const P2 = (pos || []).filter(Number.isFinite),
    N2 = (neg || []).filter(Number.isFinite);
  if (!P2.length || !N2.length) return null;
  const auc = aucMidRank(P2, N2);
  if (auc == null) return null;
  const nP = P2.length,
    nN = N2.length,
    N = nP + nN;
  const u = auc * nP * nN;
  const all = P2.concat(N2)
    .slice()
    .sort((a, b) => a - b);
  let tieTerm = 0,
    i = 0,
    tiedGroups = 0;
  while (i < N) {
    let j = i;
    while (j + 1 < N && all[j + 1] === all[i]) j++;
    const t = j - i + 1;
    if (t > 1) {
      tieTerm += t * t * t - t;
      tiedGroups++;
    }
    i = j + 1;
  }
  const varU = N > 1 ? ((nP * nN) / 12) * (N + 1 - tieTerm / (N * (N - 1))) : 0;
  if (!(varU > 0)) return { u, auc, nPos: nP, nNeg: nN, tiedGroups, z: null, p: null, reason: 'zero-variance' };
  const muU = (nP * nN) / 2;
  const cc = Math.max(0, Math.abs(u - muU) - 0.5);
  const z = cc / Math.sqrt(varU);
  return { u, auc, nPos: nP, nNeg: nN, tiedGroups, z: (u >= muU ? 1 : -1) * z, p: Math.min(1, 2 * normalTailQ(z)), method: 'normal-approximation-tie-corrected' };
}

/* ════════════════════════════════════════ SELFTEST ════════════════════════════════════════ */
/* ══════ THE FIDUCIAL SUBSTITUTION, AS SOURCE ══════
 * §4 of the paper reports that substituting the middle-amplitude fiducial the tilt-table literature
 * ranks above the intersecting-tangent point makes timing WORSE here. The counterfactual therefore
 * has to change ONE branch of the shipped detector and nothing else, so it travels as a source patch
 * applied inside a second vm realm (the pattern `tools/gap-s-sweep.mjs` ships) rather than as a flag
 * on `ppgdex-dsp.js`: no node file changes, and everything downstream of the foot stays shipped code.
 * `find` is the whole `msv > 1e-9` branch of `refineFeet`, so the `foot = mi` fallback above it is
 * SHARED by both arms and the only difference between the two numbers is which point on the upstroke
 * the foot sits at. The replacement mirrors `familiesForBeat`'s `pct50`
 * (`tools/pat-fiducial-jitter.mjs`) so the two readings of "middle amplitude" cannot drift apart. */
/* ══════════════════ THE PUBLICATION-ONLY PATCH, AND WHY IT IS NOT A COUNTERFACTUAL ══════════════════
 * `consensusBeats` already computes one LED-agreement value per consensus beat, and `analyze` keeps it
 * local: `epochs[].ledAgreementPct` is the epoch MEAN on the NODE's own grid, and the per-beat array
 * never leaves the function. This arm scores every gate on a COMMON ABSOLUTE grid, so the epoch mean
 * on another grid cannot serve — the two grids differ by a per-night phase and can overlap by as
 * little as 150 s of 300 s (see the per-epoch arm's header).
 *
 * SO THIS PATCH ADDS A FIELD TO A RETURN AND CHANGES NO COMPUTATION. It is the opposite of
 * `FOOT_PATCH`, which deliberately substitutes a fiducial: here the shipped code runs with its own
 * wiring, and the only difference is that a value it already computed becomes readable. The ALTERNATIVE
 * was to publish the array from `ppgdex-dsp.js` itself, which is right architecturally and moves
 * `manifestHash` and `computeHash` on every carrying bundle, and so owes a re-verification of every
 * corpus-backed fixture for a figure in one paper (board #8169, #8170).
 *
 * THE DISCIPLINE THAT KEEPS IT HONEST, and it is three things: `applyFootPatch` refuses unless the
 * anchor matches EXACTLY ONCE, so a silent no-op patch cannot ship; the selftest asserts that every
 * field the shipped realm publishes reads identically in the patched one; and the corpus loop drops a
 * night whose agreement array does not share the beat times' length, under its own name, rather than
 * scoring a misaligned index.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */
export const AGREE_PATCH = {
  file: 'ppgdex-dsp.js',
  find: '\n      epochs,\n',
  replace: '\n      epochs,\n      consAgree: cons.agree,\n'
};

export const FOOT_PATCH = {
  file: 'ppgdex-dsp.js',
  find: '      let foot = mi;\n' + '      if (msv > 1e-9) {\n' + '        const cross = ms - (bp[ms] - mv) / msv;\n' + '        foot = Math.max(lo, Math.min(p, cross));\n' + '      }\n',
  replace:
    '      let foot = mi;\n' +
    '      if (msv > 1e-9) {\n' +
    '        const amp = bp[p] - mv;\n' +
    '        const target = mv + 0.5 * amp;\n' +
    '        let hit = Number.NaN;\n' +
    '        if (amp > 1e-9) {\n' +
    '          for (let j = mi; j < p; j++) {\n' +
    '            if (bp[j] <= target && bp[j + 1] >= target) {\n' +
    '              const d = bp[j + 1] - bp[j];\n' +
    '              hit = d > 1e-12 ? j + (target - bp[j]) / d : j;\n' +
    '              break;\n' +
    '            }\n' +
    '          }\n' +
    '        }\n' +
    '        foot = Number.isFinite(hit) ? Math.max(lo, Math.min(p, hit)) : Number.NaN;\n' +
    '      }\n'
};

/* ONE replacement or none: a patch that matched twice patched something it was not aimed at, and a
   patch that matched nothing leaves the SHIPPED detector running under the counterfactual's name —
   the §4b family, a verdict about something never examined. Both refuse. */
export function applyFootPatch(src, patch = FOOT_PATCH) {
  const n = src.split(patch.find).length - 1;
  if (n !== 1) throw new Error(`the fiducial patch matched ${n} time(s) in ${patch.file}, and only exactly one is a counterfactual`);
  return src.split(patch.find).join(patch.replace);
}

/* The usage string is a CONSTANT so the selftest can check it against the flags the tool actually
   reads. `--device` shipped undocumented: it exists at the DEVICE line below and selects the Verity
   leg, but `--help` never mentioned it, so a session looking for it found `--dir` only and concluded
   the capability was absent. That is the discoverability failure one level below a missing index —
   the flag is IN the tool and unreachable by anyone who did not read the source. */
const USAGE =
  'usage: node tools/ppi-jitter-vs-ecg.mjs --dir <captures> [--device o2ring|verity] ' +
  '[--min-epochs N] [--max-nights N] [--sleep-only] [--no-merge] [--epoch-dump <path outside the repo>] [--fiducial] [--sqi] [--pooling] [--retention]  |  --selftest  |  --verdict-sample';

/* ∅ A JITTER FIGURE CARRIES ITS POPULATION. Each epoch's sd stands on `n` matched intervals (floor 8,
   ppi-match.mjs) inside one 5-min epoch. The PRIMARY line used to print the median alone, so an sd over
   8 pairs read the same as one over 300. This names the pair range and the window beside the figure.
   Input: the per-night `jitterPairs` arrays. No epoch ⇒ the population is absent, never "0 pairs". */
export function jitterPopulation(perNight, epochMin = EPOCH_MS / 60000) {
  const all = perNight.flat().filter((n) => Number.isFinite(n));
  if (!all.length) return { epochs: 0, lo: null, median: null, hi: null, text: 'pair n: no epoch measured' };
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const med = median(all);
  return { epochs: all.length, lo, median: med, hi, text: `pair n ${lo}–${hi} (median ${med}) over ${all.length} × ${epochMin} min epochs` };
}

function selftest() {
  let fail = 0;
  let total = 0;
  const ok = (n, c, d) => {
    total++;
    console.log((c ? '  ok   ' : '  FAIL ') + n + (d != null && !c ? '  — ' + d : ''));
    if (!c) fail++;
  };
  /* ⚠️ EVERY FLAG THE TOOL READS MUST APPEAR IN ITS USAGE STRING. Read from the source rather than a
     hand-list, so a flag added tomorrow is covered without anyone remembering to update this. Derived,
     not asserted: `--device` was undocumented for weeks and a session concluded the capability was
     missing because `--help` did not name it. */
  {
    const src = readFileSync(new URL(import.meta.url).pathname, 'utf8');
    const flags = [...src.matchAll(/(?:opt|has)\('(--[a-z-]+)'/g)].map((m) => m[1]);
    const undocumented = [...new Set(flags)].filter((f) => USAGE.indexOf(f) < 0);
    ok('every flag the tool reads is named in USAGE', undocumented.length === 0, undocumented.join(', ') || '');
    ok('…and the flag scan actually found flags (anti-vacuity)', flags.length >= 3, flags.length + ' flag(s) scanned');
  }
  /* THE TREE RECORD, AND THE COVERAGE OF IT. A verdict that forgets its tree is the defect §3.5 carries,
     so the leg counts the arms rather than one record's shape. */
  {
    const src = readFileSync(new URL(import.meta.url).pathname, 'utf8');
    const arms = (src.match(/Verdict\.make\(\{/g) || []).length;
    const attached = (src.match(/attachInputTree\(v\);/g) || []).length;
    ok('every deciding arm attaches the input tree to its result', arms > 0 && attached === arms, attached + ' of ' + arms + ' arm(s)');
    INPUT_TREE = { dir: '/srv/data/tepna-corpus/uploads/captures', filesWalked: 7038, matchedPpg: 1248, pairedEcg: 69, device: 'verity' };
    const withResult = { result: { epochs: 956 } };
    attachInputTree(withResult);
    ok(
      '…and the record names the tree and the walk that tree answered',
      withResult.result.inputTree?.filesWalked === 7038 && (withResult.result.inputTree?.dir || '').endsWith('captures'),
      JSON.stringify(withResult.result.inputTree)
    );
    const noResult = { result: null };
    attachInputTree(noResult);
    ok('…and a null result stays null, because a NOT_RUN verdict carries none', noResult.result === null);
    INPUT_TREE = null;
  }
  // A synthetic beat train with an APERIODIC HR wander, a known PTT lag, and known jitter.
  const mk = (lagMs, jitterSd, seed) => {
    let s = seed || 1;
    const rnd = () => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff - 0.5;
    };
    const ecg = [],
      finger = [];
    let t = 0;
    for (let i = 0; i < 400; i++) {
      // aperiodic wander: two incommensurate slow components, so the envelope cannot alias
      const rr = 900 + 60 * Math.sin(i / 17.3) + 40 * Math.sin(i / 7.1 + 1.3);
      t += rr;
      ecg.push(t);
      finger.push(t + lagMs + (jitterSd ? rnd() * jitterSd * 3.46 : 0)); // uniform → sd ≈ jitterSd
    }
    return { ecg, finger };
  };
  const A = mk(200, 0, 7);
  const t0 = 0,
    t1 = A.ecg[A.ecg.length - 1];
  const lag = envelopeLagMs(hrEnvelope(A.finger, t0, t1), hrEnvelope(A.ecg, t0, t1));
  ok('an envelope lag is recovered at all', lag != null, JSON.stringify(lag));
  /* THE POINT of using the HR envelope: it is aperiodic, so the recovered lag is NOT ambiguous modulo
     one RR (~900 ms here). A beat-train correlation would be. */
  ok('the recovered lag is within one HR bin of the planted 200 ms — not a whole-RR alias', lag && Math.abs(lag.lagMs - 200) <= HR_BIN_MS, 'lag=' + (lag && lag.lagMs));
  ok('…and the envelope correlation is strong on identical wander', lag && lag.r > 0.9, 'r=' + (lag && lag.r));

  /* THE LEG THAT WOULD HAVE CAUGHT THE FIRST RUN. The coarse envelope argmax is on a 1 s grid, so on a
     200 ms lag it reports 0 — and ±75 ms matching against a 200 ms error matches almost nothing. §3.3's
     local refinement is what recovers it. Asserting the COARSE stage is wrong is as important as
     asserting the refined stage is right: without this, a tool that skipped refinement still passed. */
  ok('the COARSE envelope lag is grid-quantised and cannot serve ±75 ms matching on its own', lag && Math.abs(lag.coarseMs - 200) >= 75, 'coarse=' + (lag && lag.coarseMs) + ' vs true 200');
  const seeded = refineLagByMatch(A.finger, A.ecg, lag.coarseMs);
  ok('…and the local refinement recovers the true lag to within the matching tolerance', Math.abs(seeded.lagMs - 200) <= MATCH_MS, 'refined=' + seeded.lagMs);
  ok(
    '…which is what makes the match rate usable (coarse would strand it)',
    seeded.matched >= A.finger.length - 5 && matchBeats(A.finger, A.ecg, lag.coarseMs).length < seeded.matched,
    'refined ' + seeded.matched + ' vs coarse ' + matchBeats(A.finger, A.ecg, lag.coarseMs).length
  );
  const pairs = matchBeats(A.finger, A.ecg, 200);
  ok('a zero-jitter train matches one-to-one, essentially completely', pairs.length >= A.finger.length - 2, pairs.length + '/' + A.finger.length);
  const j0 = ppiJitterMs(A.finger, A.ecg, pairs);
  ok('zero planted jitter ⇒ ~0 ms measured', j0 && j0.sd < 0.5, 'sd=' + (j0 && j0.sd));

  const B = mk(200, 6, 11);
  const pb = matchBeats(B.finger, B.ecg, 200);
  const j6 = ppiJitterMs(B.finger, B.ecg, pb);
  /* Interval jitter is the DIFFERENCE of two independent beat jitters, so sd scales by √2. A 6 ms beat
     jitter must read ~8.5 ms of interval jitter — asserting the raw 6 would silently accept a tool that
     measured beat error instead of interval error. */
  ok('6 ms beat jitter reads ~8.5 ms INTERVAL jitter (√2 — the difference of two jitters)', j6 && j6.sd > 6 && j6.sd < 11, 'sd=' + (j6 && j6.sd));

  // one-to-one: an ECG beat may not be consumed twice
  const dup = matchBeats([1000, 1010], [1005], 0);
  ok('one ECG beat cannot match two finger beats', dup.length === 1, JSON.stringify(dup));
  // a gap must not become a jitter sample
  const gj = ppiJitterMs(
    [0, 900, 5000, 5900],
    [0, 900, 5000, 5900],
    [
      { fi: 0, ei: 0 },
      { fi: 1, ei: 1 },
      { fi: 3, ei: 3 }
    ]
  );
  ok('a non-consecutive pair contributes no jitter sample (too few ⇒ null)', gj === null, JSON.stringify(gj));
  ok('sd is the SAMPLE sd (÷ n−1)', Math.abs(sd([800, 900]) - Math.sqrt(5000)) < 1e-9);
  /* THE REFUSALS AND BOUNDS OF ppi-match.mjs. Each leg below is a distinguishing input from the
     2026-12-01 mutation sweep (Tern batch 19, unit A): the arithmetic above was pinned, the vocabulary of
     "not measured" was not, and each mutant turned a refusal into a number. */
  ok('a 100 ms offset is outside the 75 ms match tolerance (§3.3)', matchBeats([1000], [900], 0).length === 0);
  ok('…and a 60 ms offset is inside it', JSON.stringify(matchBeats([1000], [940], 0)) === '[{"fi":0,"ei":0}]');
  const steady = (n, gapMs) => Array.from({ length: n }, (_, i) => i * gapMs);
  ok('an envelope over two beats is absent (fewer than 8 finite samples), not an array', hrEnvelope([1000, 2000], 0, 5000) === null);
  // t0 = 500 puts the first interval's beat (1000 ms) in bin 0, so n bins of a steady 1 Hz train hold n finite samples
  ok('…eight bins of a steady 1 Hz train are enough for one', Array.isArray(hrEnvelope(steady(9, 1000), 500, 8500)));
  ok('…while seven bins are one short of it', hrEnvelope(steady(9, 1000), 500, 7500) === null);
  ok('beats 5 s apart are a dropout, not a 12 bpm heart rate — the envelope is absent', hrEnvelope(steady(9, 5000), 0, 40000) === null);
  ok('a peak vertex outside its own bracket is not shifted: [0,1,10] at index 1 stays 1', JSON.stringify(refinePeaks([0, 1, 10], [1])) === '[1]');
  ok(
    'a true parabola peak is still refined inside the bracket',
    Math.abs(refinePeaks([0, 3, 4, 3, 0], [2])[0] - 2) < 1e-9 && refinePeaks([0, 4, 5, 0], [2])[0] > 1.5 && refinePeaks([0, 4, 5, 0], [2])[0] < 2
  );
  {
    // A 2-bin pulse against a 1-bin delta correlates equally at lags k and k+1 (a TIE). The parabola vertex then sits
    // exactly on the half-bin edge, which is not inside the bracket, so the lag stays on the coarse bin.
    const pulse = Array(16).fill(0),
      delta = Array(16).fill(0);
    pulse[8] = pulse[9] = 1;
    delta[8] = 1;
    const lagTie = envelopeLagMs(pulse, delta);
    ok(
      'a tied envelope correlation does not shift the lag by half a bin (vertex on the bracket edge is refused)',
      lagTie && lagTie.lagMs === lagTie.coarseMs && lagTie.lagMs === 1000,
      JSON.stringify(lagTie)
    );
  }
  ok('a window with NO finger beat has no rate agreement (null), not a ratio of 0', rateAgreement([], [1000, 2000], 0, 300000) === null);
  ok('…and a window with no ECG beat has none either', rateAgreement([1000, 2000], [], 0, 300000) === null);
  {
    const p = jitterPopulation([[12, 40], [300]]);
    ok(
      'the jitter population names the pair range, median and window',
      p.lo === 12 && p.hi === 300 && p.median === 40 && p.epochs === 3 && p.text === 'pair n 12–300 (median 40) over 3 × 5 min epochs',
      JSON.stringify(p)
    );
    const z = jitterPopulation([[], []]);
    ok('no measured epoch reads absent, never a 0-pair population', z.epochs === 0 && z.lo === null && z.median === null && /no epoch measured/.test(z.text), JSON.stringify(z));
  }
  const ra = rateAgreement([1000, 2000, 3000], [1000, 2000], 0, 60000);
  ok('a window with beats on both sides reports ratio and both rates', ra && ra.ratio === 1.5 && ra.fingerBpm === 3 && ra.ecgBpm === 2, JSON.stringify(ra));
  {
    // finger: 9 beats 1 s apart. ECG: the same nine plus ONE extra beat, so the matched ECG indices skip one.
    const fing = steady(9, 1000);
    const ecgX = [...fing.slice(0, 4), 3500, ...fing.slice(4)];
    const pr = matchBeats(fing, ecgX, 0);
    ok(
      'an interval that spans a missed ECG beat is not a jitter sample (7 left, under the 8 needed ⇒ null)',
      pr.length === 9 && ppiJitterMs(fing, ecgX, pr) === null,
      JSON.stringify(ppiJitterMs(fing, ecgX, pr))
    );
    ok('…while the same nine beats without the extra one give 8 samples of 0 ms', ppiJitterMs(fing, fing, matchBeats(fing, fing, 0)).n === 8);
  }
  ok('quantile interpolates — IQR is not a nearest-rank approximation', quantile([1, 2, 3, 4], 0.25) === 1.75, String(quantile([1, 2, 3, 4], 0.25)));
  /* ══ §POOLING'S LEGS. The tail is asserted against VALUES, not against itself, because the whole
     reason it exists is that the textbook approximation reads nought in the range the paper quotes. */
  const qRef = [
    [0, 0.5],
    [1.96, 2.49978951e-2],
    [3, 1.34989803e-3],
    [6, 9.86587645e-10],
    [9.85, 3.42719879e-23]
  ];
  const qBad = qRef.filter(([z, want]) => Math.abs(normalTailQ(z) / want - 1) > 1e-6);
  ok('the normal tail holds to 1e-6 RELATIVE from the centre out to 3e-23', qBad.length === 0, JSON.stringify(qBad));
  ok('the tail is symmetric — Q(-z) = 1 − Q(z)', Math.abs(normalTailQ(-1.96) - (1 - 2.49978951e-2)) < 1e-9, String(normalTailQ(-1.96)));
  /* A HAND-CHECKABLE U: two samples that do not overlap give AUC 1 and U = nP·nN. */
  const mw = mannWhitneyU([3, 4], [1, 2]);
  ok('U over separated samples reads AUC 1 and U = nP·nN', mw && mw.auc === 1 && mw.u === 4, JSON.stringify(mw));
  ok('the pooled p is two-sided — it is 2·Q(z)', mw && Math.abs(mw.p - 2 * normalTailQ(mw.z)) < 1e-12, String(mw && mw.p));
  /* THE TIE CORRECTION MUST BITE, and a fully tied sample is where it bites hardest: every rank is the
     same mid-rank, so there is no information and the variance term collapses. */
  const mwT = mannWhitneyU([1, 1, 1], [1, 1, 1]);
  ok('a fully tied sample has no discriminating variance and names it', mwT && mwT.p === null && mwT.reason === 'zero-variance', JSON.stringify(mwT));
  ok('a one-class pooled test is null, never chance (§∅)', mannWhitneyU([1, 2], []) === null);
  /* THE TWO FURTHER GATES. A perfectly regular train fills its window exactly, which is the one
     coverage value a reader can check by hand. */
  const beats = Array.from({ length: 60 }, (_, i) => 1000 + i * 1000);
  const sCov = { beatMs: beats, sqi: null, led: null };
  const cov = epochCoverage(sCov, 1000, 61000);
  ok('beat coverage is beats × median interval ÷ duration — a full minute of 1 Hz beats reads 1.0', cov.ok && Math.abs(cov.ratio - 1) < 1e-12, JSON.stringify(cov));
  ok(
    'a half-populated window reads about half',
    (() => {
      const c = epochCoverage({ beatMs: beats.slice(0, 30) }, 1000, 61000);
      return c.ok && Math.abs(c.ratio - 0.5) < 1e-9;
    })()
  );
  ok('one beat gives no median interval, so the epoch is NAMED not scored (§∅)', epochCoverage({ beatMs: [1000] }, 0, 300000).reason === 'thin-coverage-epoch');
  ok('an epoch with no beat is named separately from a thin one', epochCoverage({ beatMs: [9e9] }, 0, 300000).reason === 'no-beat');
  /* LED AGREEMENT reads the node's own per-beat array on the SAME index as the beat times, and an
     unscored beat is skipped rather than read as total disagreement. */
  const sLed = { beatMs: [1000, 2000, 3000, 4000, 5000, 6000], led: [1, 1, 1, 2 / 3, 2 / 3, null] };
  const led = epochLed(sLed, 0, 300000);
  ok(
    'LED agreement is the mean over SCORED beats only — a null beat leaves the mean alone',
    led.ok && led.n === 5 && Math.abs(led.mean - (1 + 1 + 1 + 2 / 3 + 2 / 3) / 5) < 1e-12,
    JSON.stringify(led)
  );
  ok('a single-channel record has no LED channel and says so', epochLed({ beatMs: [1, 2], led: null }, 0, 300000).reason === 'no-led-channel');
  ok('an epoch under the beat floor is named, never scored over two beats', epochLed({ beatMs: [1000, 2000], led: [1, 1] }, 0, 300000).reason === 'thin-led-epoch');
  /* THE DEFECT THE REAL CORPUS FOUND, now a leg. The first two-night run reached NOT_RUN — the two
     earliest Verity nights predate the tri-device window and carry no paired H10 — and the emitter
     attached a result to it, so `Verdict.validate` refused the whole object and the run exited 2
     having measured nothing it could report. No pure leg could have caught it while the result was
     built inside the emitter, which is why the build is a function of its own now. */
  ok(
    'an empty run is NOT_RUN — no epoch carried a bias label, so no gate was ranked',
    poolingVerdictStatus(poolingReport([])) === 'NOT_RUN' || !POOL_PUBLISHED,
    poolingVerdictStatus(poolingReport([]))
  );
  ok('…and NOT_RUN carries NO result, because nothing was examined', poolingResultOf(poolingReport([]), 'NOT_RUN', [], null) === null);
  ok('…nor does NOT_APPLICABLE, where the criterion does not bind', poolingResultOf(poolingReport([]), 'NOT_APPLICABLE', [], null) === null);
  ok(
    'the arm reads the result rule from the CONTRACT helper, not from a list of its own',
    ['NOT_RUN', 'NOT_APPLICABLE'].every((st) => poolingResultOf({}, st, [], null) === null)
  );
  /* TABLE 1'S HEADLINE, ASSERTED RATHER THAN COMPUTED. The paper's claim is not three AUC values, it
     is that the ORDER of the three gates reverses between the pooled column and the night-clustered
     one. So the legs below plant a set that must reverse, one that must not, and one that cannot
     decide — because a reversal detector that only ever says YES proves nothing about the night it
     reads. The planted set is Simpson's arrangement, built from the two mechanisms separately:
     coverage is CONSTANT within each night and differs BETWEEN them while the catastrophic epochs sit
     mostly in one night, so pooling reads the night label and a within-night AUC reads nothing; SQI
     separates strongly WITHIN each night and its level runs opposite to where the catastrophes are,
     so pooling cancels what every night sees. */
  const poolRows = [];
  const pr = (night, bias, sqiMean, ledMean, covRatio) => poolRows.push({ night, rmBiasPct: bias, sqiMean, ledMean, covRatio });
  pr('A', 40, 0.45, 0.7, 0.95);
  for (const l of [0.8, 0.8, 0.8, 0.6, 0.6]) pr('A', 5, 0.55, l, 0.95);
  for (const l of [0.7, 0.7, 0.7, 0.7, 0.8]) pr('B', 40, 0.8, l, 0.6);
  pr('B', 5, 0.9, 0.75, 0.6);
  const PR1 = poolingReport(poolRows);
  ok(
    'the planted epochs are all offered, and each gate scores every one of them',
    PR1.epochs === 12 && POOL_GATES.every((g) => PR1.gates[g.key].scored === 12 && PR1.gates[g.key].nCat === 6),
    JSON.stringify(POOL_GATES.map((g) => PR1.gates[g.key].scored))
  );
  ok('coverage discriminates POOLED because pooling reads the night label (5/6 of the between-night pairs)', Math.abs(PR1.gates.cov.pooled.auc - 30 / 36) < 1e-12, String(PR1.gates.cov.pooled.auc));
  ok('…and within a night it is constant, so every night-AUC is exactly chance on mid-ranks', PR1.gates.cov.A.length === 2 && PR1.gates.cov.A.every((x) => x === 0.5), JSON.stringify(PR1.gates.cov.A));
  ok('SQI separates PERFECTLY within each night', PR1.gates.sqi.A.length === 2 && PR1.gates.sqi.A.every((x) => x === 1), JSON.stringify(PR1.gates.sqi.A));
  ok('…and pooling destroys it, below chance, because the level runs against the catastrophes', Math.abs(PR1.gates.sqi.pooled.auc - 11 / 36) < 1e-12, String(PR1.gates.sqi.pooled.auc));
  ok(
    'the two columns put the gates in opposite orders',
    PR1.pooledOrder.join('>') === 'cov>led>sqi' && PR1.clusteredOrder.join('>') === 'sqi>led>cov',
    PR1.pooledOrder.join('>') + ' vs ' + PR1.clusteredOrder.join('>')
  );
  ok('…which the arm reports as the reversal the paper claims', PR1.reversed === true && PR1.nightsEvaluable === 2, JSON.stringify({ reversed: PR1.reversed, nights: PR1.nightsEvaluable }));
  /* THE NEGATIVE. One field changed — coverage no longer differs between the nights — and the two
     orders no longer mirror. A detector that still said YES here would be reading the gate names. */
  const PR2 = poolingReport(poolRows.map((r) => ({ ...r, covRatio: 0.95 })));
  ok('with the between-night coverage step removed the orders no longer mirror', PR2.reversed === false, PR2.pooledOrder.join('>') + ' vs ' + PR2.clusteredOrder.join('>'));
  /* THE UNDECIDABLE CASE (§∅). Two gates absent is not a reversal that failed: one ranked gate cannot
     order anything, so this is null and the verdict reads UNDERPOWERED rather than FAIL. */
  const PR3 = poolingReport(poolRows.map((r) => ({ night: r.night, rmBiasPct: r.rmBiasPct, sqiMean: r.sqiMean })));
  ok(
    'one ranked gate cannot show an order at all, so the reversal is NULL, never false',
    PR3.reversed === null && PR3.gates.led.scored === 0 && PR3.gates.cov.scored === 0,
    JSON.stringify({ reversed: PR3.reversed, pooled: PR3.pooledOrder })
  );
  ok('…and that run is UNDERPOWERED, not a failed reproduction', !POOL_PUBLISHED || poolingVerdictStatus(PR3) === 'UNDERPOWERED', poolingVerdictStatus(PR3));
  ok(
    'an epoch with no bias label is not an epoch this arm can score, and is not counted',
    poolingReport(poolRows.concat([{ night: 'C', rmBiasPct: null, sqiMean: 0.5, ledMean: 0.5, covRatio: 0.5 }])).epochs === 12
  );
  /* ══ §RETENTION'S LEGS. Two planted nights where the shipped gate ranks quality the right way
     about and beat coverage ranks it backwards, which is the pair of behaviours §3.3 claims. The
     cells are asserted against VALUES a reader can recompute by hand, never against the arm itself. */
  /* THE LEGS READ THE VERITY REFERENCE DIRECTLY, never `T2_PUBLISHED`, because the default device
     carries no Table 2: a leg guarded on an absent reference would pass without testing anything. */
  const T2REF = T2_PUBLISHED_BY_DEVICE.verity;
  const t2rows = [];
  for (const night of ['A', 'B']) for (let i = 0; i < 10; i++) t2rows.push({ night, rmBiasPct: i, sqiMean: 1 - i / 10, ledMean: 1 - i / 10, covRatio: i / 10 });
  const T2A = retentionReport(t2rows);
  ok('the ungated row is the whole population under no gate, so twenty epochs of 0–9 read median 4.5', T2A.ungated.n === 20 && T2A.ungated.median === 4.5, String(T2A.ungated.median));
  ok('a retention of 90 % keeps nine of each ten, within each night and never across them', T2A.gates.sqi.cells[90].n === 18, String(T2A.gates.sqi.cells[90].n));
  ok('…and the kept epochs are the BEST-scoring ones, so the median falls to 4', T2A.gates.sqi.cells[90].median === 4, String(T2A.gates.sqi.cells[90].median));
  ok('a gate that ranks quality the right way about improves the median monotonically', T2A.gates.sqi.monoMedian === true);
  ok('…and the tail with it, which is the other half of the §3.3 claim', T2A.gates.sqi.monoP90 === true);
  ok("a gate that ranks it backwards makes the median WORSE, which is the paper's coverage claim", T2A.gates.cov.harmsMedian === true);
  ok('so §3.3 holds on that population and the arm reads PASS', retentionVerdictStatus(T2A, T2REF, 2) === 'PASS', retentionVerdictStatus(T2A, T2REF, 2));
  ok(
    'a population where the shipped gate ranks backwards FAILS, and the violation names the leg',
    (() => {
      const flipped = retentionReport(t2rows.map((r) => ({ ...r, sqiMean: r.covRatio })));
      return flipped.violations.some((v) => v.indexOf('sqi: the median') === 0) && retentionVerdictStatus(flipped, T2REF, 2) === 'FAIL';
    })()
  );
  ok('an empty population examined nothing, so it is NOT_RUN and never a PASS over no epochs', retentionVerdictStatus(retentionReport([]), T2REF, 2) === 'NOT_RUN');
  ok('an absent published Table 2 does not bind, and the arm says so rather than failing', retentionVerdictStatus(T2A, null, 2) === 'NOT_APPLICABLE');
  ok('…and an absent reference does not mask an empty run, which is still NOT_RUN', retentionVerdictStatus(retentionReport([]), null, 2) === 'NOT_RUN');
  ok('too few nights is UNDERPOWERED, never a failed reproduction', retentionVerdictStatus(T2A, T2REF, 9) === 'UNDERPOWERED', retentionVerdictStatus(T2A, T2REF, 9));
  /* ∅ — one gate's absence is one gate's fact. */
  const T2B = retentionReport(t2rows.map((r, i) => (i % 2 ? { ...r, sqiMean: null } : r)));
  ok('∅ an epoch the gate did not score is absent: never retained, and never in its denominator', T2B.gates.sqi.scored === 10, String(T2B.gates.sqi.scored));
  ok('…while the ungated row still reads every epoch, because that absence belongs to one gate', T2B.ungated.n === 20);
  const T2C = retentionReport([{ night: 'A', rmBiasPct: 1, sqiMean: 0.5, ledMean: 0.5 }]);
  ok('a gate no epoch scored has NO cell, and the claim over it is UNDECIDED rather than met', T2C.gates.cov.monoMedian === null && T2C.undecided === true);
  ok('…and an UNDECIDED leg reads UNDERPOWERED, so an unfillable cell never passes', retentionVerdictStatus(T2C, T2REF, 1) === 'UNDERPOWERED', retentionVerdictStatus(T2C, T2REF, 1));
  ok(
    'one retained epoch is the floor, so a night of two epochs at 10 % still contributes one',
    retainWithinNight(
      [
        { night: 'A', rmBiasPct: 1, sqiMean: 0.9 },
        { night: 'A', rmBiasPct: 2, sqiMean: 0.1 }
      ],
      (r) => r.sqiMean,
      10
    ).length === 1
  );
  /* THE HARMONIC LEG (row `2026-10-19-the-ppi-jitter-endpoint-cannot-see-a-2x-harmonic`). A detector
     firing twice per beat is the failure this endpoint gated nine punch-list items against, and it
     could not see one: the extra beats pair with nothing, no two matched pairs stay consecutive, and
     `ppiJitterMs` REFUSES — which the corpus loop reads as "drop this epoch". The epochs that remain
     are the ones where nothing went wrong. Both halves are asserted below, the blindness and the
     figure that replaces it, because asserting only the fix would leave the next reader to guess what
     it is for. The train is planted at 48 bpm: that is the rate the witness in `tests/dex-tests.js`
     reads as 106.57 bpm under a centred TERMA average, and the nine comparable nights never go there. */
  const slow = (bpm, seed) => {
    let z = seed;
    const r = () => {
      z = (z * 1103515245 + 12345) & 0x7fffffff;
      return z / 0x7fffffff - 0.5;
    };
    const base = 60000 / bpm;
    const ecg = [],
      finger = [];
    let t = 0;
    while (t < EPOCH_MS) {
      const rr = base + 0.07 * base * Math.sin(ecg.length / 17.3) + 0.045 * base * Math.sin(ecg.length / 7.1 + 1.3);
      t += rr;
      ecg.push(t);
      finger.push(t + 200 + r() * 6 * 3.46);
    }
    return { ecg, finger };
  };
  const twice = (f) => {
    const o = [];
    for (let i = 0; i < f.length; i++) {
      o.push(f[i]);
      if (i + 1 < f.length) o.push((f[i] + f[i + 1]) / 2);
    }
    return o;
  };
  {
    const S48 = slow(48, 7);
    const win = (a) => a.filter((x) => x >= 0 && x < EPOCH_MS);
    const clean = win(S48.finger),
      harm = win(twice(S48.finger));
    const jc = ppiJitterMs(clean, S48.ecg, matchBeats(clean, S48.ecg, 200));
    const jh = ppiJitterMs(harm, S48.ecg, matchBeats(harm, S48.ecg, 200));
    ok('a clean 48 bpm train yields a jitter at all', jc != null, JSON.stringify(jc));
    ok('a DOUBLED train refuses the jitter — so the corpus loop drops the epoch rather than scoring it', jh === null, JSON.stringify(jh));
    const rc = rateAgreement(clean, S48.ecg, 0, EPOCH_MS);
    const rh = rateAgreement(harm, S48.ecg, 0, EPOCH_MS);
    ok('the count ratio reads ~1.0 on the clean train', rc && Math.abs(rc.ratio - 1) < 0.05, rc && rc.ratio.toFixed(3));
    ok('…and ~2.0 on the doubled one, which is the figure the jitter and the match rate cannot carry', rh && Math.abs(rh.ratio - 2) < 0.05, rh && rh.ratio.toFixed(3));
    ok(
      'the covered rate is reported from the ECG side, so it survives a finger-side harmonic',
      rc && rh && Math.abs(rc.ecgBpm - rh.ecgBpm) < 1e-9,
      rc && rc.ecgBpm.toFixed(2) + ' vs ' + (rh && rh.ecgBpm.toFixed(2))
    );
    ok('…and the planted 48 bpm is what it reports', rc && Math.abs(rc.ecgBpm - 48) < 2, rc && rc.ecgBpm.toFixed(2));
    /* ∅ — an empty side has no ratio. A 0 here would read as "the devices disagree completely", which
       is a measurement; absence is not. */
    ok('a window with no ECG beat has NO ratio, not a ratio of 0', rateAgreement(clean, [], 0, EPOCH_MS) === null);
    ok('a zero-length window has no ratio either', rateAgreement(clean, S48.ecg, 0, 0) === null);
  }

  /* ════════════════ THE PER-EPOCH ARM ════════════════
     Only the PURE halves are reachable here: `fingerEpochHrv`/`ecgEpochHrv` call the vm realm, which is
     built after this function exits. What is pinned is therefore every rule that decides WHICH samples
     reach a node's estimator and WHAT is done with the numbers it returns — which is where this arm
     can be wrong without any node being wrong. */
  {
    /* ADJACENCY. `keptIdx` 0,1,2,4,5 means the interval originally at 3 was corrected away, so the pair
       (2 → 4) spans an absence and is not a successive difference. */
    const adj = adjFromKeptIdx([0, 1, 2, 4, 5]);
    ok('adjacency: the pair after a removed interval is NOT adjacent', JSON.stringify(adj) === JSON.stringify([true, true, true, false, true]), JSON.stringify(adj));
    /* An ABSENT index map returns null, which `timeDomain` reads as "no mask → all adjacent pairs".
       That is the NODE'S OWN behaviour when `buildEpochs` is handed no `adj`, inherited deliberately: a
       stricter rule here would make this arm disagree with the node it is supposed to reproduce. The
       leg exists to make the inheritance a decision rather than an accident. */
    ok('an absent kept-index map yields no mask — the node’s own default, not a stricter rule', adjFromKeptIdx(undefined) === null && adjFromKeptIdx([]) === null);
    /* THE ECG PAIR MASK, including the carry across a window boundary: interval 2 is removed, so 3 —
       which may well be the first interval of the NEXT window — is the first survivor and is marked. */
    const sk = ecgSkipSeries([0, 0, 1, 0, 0], 5);
    ok('the ECG pair mask marks the first survivor after a gap, and NULLS the removed interval', JSON.stringify(sk) === JSON.stringify([0, 0, null, 1, 0]), JSON.stringify(sk));
    ok('…and a removed interval never becomes a measured pair with skip 0 (∅)', sk[2] === null);
    /* HALF-OPEN AT BOTH ENDS, so every beat lands in exactly one window. */
    const tt = [1000, 1500, 2000, 2500];
    ok('window selection is half-open: t0 is in, t1 is out', JSON.stringify(windowIdx(tt, 1500, 2500)) === JSON.stringify([1, 2]), JSON.stringify(windowIdx(tt, 1500, 2500)));
    ok('a window containing nothing selects nothing, rather than the nearest beat', windowIdx(tt, 3000, 4000).length === 0);
    /* THE ONE-SESSION RULE — the §∅ half of this arm. */
    const S = [
      { t0: 0, t1: 1000, tag: 'a' },
      { t0: 1000, t1: 3000, tag: 'b' }
    ];
    ok('an epoch inside one session finds that session', (coveringSession(S, 1200, 1800) || {}).tag === 'b');
    ok('an epoch STRADDLING two sessions refuses — the gap between them is not an RR interval', coveringSession(S, 800, 1800) === null);
    ok('an epoch outside every session refuses', coveringSession(S, 5000, 6000) === null);
    ok(
      'two covering sessions are ambiguous, not better',
      coveringSession(
        [
          { t0: 0, t1: 9000 },
          { t0: 0, t1: 9000 }
        ],
        1000,
        2000
      ) === null
    );
    /* THE MODEL'S SLOPE on data planted to have one: y = 3x exactly, so k must read 3 and both R²
       must read 1. A fit that cannot recover a planted slope cannot measure one. */
    const kf = kFitThroughOrigin([1, 2, 3, 4, 5, 9].map((x) => ({ x, y: 3 * x })));
    ok('the through-origin fit recovers a planted k', kf && Math.abs(kf.k - 3) < 1e-12, kf && kf.k);
    ok('…with R² 1 on exact data, centred AND uncentred', kf && Math.abs(kf.r2 - 1) < 1e-12 && Math.abs(kf.r2Unc - 1) < 1e-12, kf && kf.r2 + ' / ' + kf.r2Unc);
    ok('…and it REFUSES below the stated epoch floor rather than naming a slope from four points', kFitThroughOrigin([1, 2, 3, 4].map((x) => ({ x, y: 3 * x }))) === null);
    ok('a night whose jitter never varies has no slope to fit (x all zero)', kFitThroughOrigin([0, 0, 0, 0, 0, 0].map((x) => ({ x, y: 1 }))) === null);
    /* 🔴 THE DENOMINATOR LEG, which is the one that decides whether a published R² can be read at all.
       Identical residuals, three totals: a set whose INCREMENT is almost pure noise about the fit but
       whose rMSSD²f spans a wide range must read a LOW r2 and a HIGH r2Model. That is the shape a
       paired-device corpus always has, so the two numbers are not variants of one claim. */
    {
      const noisy = [
        { x: 1, y: 2, ref: 100 },
        { x: 2, y: 8, ref: 400 },
        { x: 3, y: 2, ref: 900 },
        { x: 4, y: 14, ref: 1600 },
        { x: 5, y: 4, ref: 2500 },
        { x: 6, y: 16, ref: 3600 }
      ];
      const kn = kFitThroughOrigin(noisy);
      ok('the increment R² and the model-level R² are different numbers over ONE residual sum', kn && kn.r2 < 0.6 && kn.r2Model > 0.95, kn && `${kn.r2.toFixed(3)} vs ${kn.r2Model.toFixed(3)}`);
      ok('…and the model-level one is the HIGHER of the two whenever the reference term dominates', kn && kn.r2Model > kn.r2);
      ok('a point set with no reference magnitude reports no model-level R² rather than a borrowed one', kf && kf.r2Model === null, kf && String(kf.r2Model));
      ok(
        'one missing ref disqualifies the whole night, never a silent subset',
        kFitThroughOrigin([
          { x: 1, y: 1, ref: 4 },
          { x: 2, y: 2, ref: 9 },
          { x: 3, y: 3, ref: 16 },
          { x: 4, y: 4, ref: 25 },
          { x: 5, y: 5 },
          { x: 6, y: 6, ref: 49 }
        ]).r2Model === null
      );
    }
    /* 🔴 THE TWO-TERM FIT, on data planted so the CONSTRAINED and FREE answers must differ: every epoch
       carries rMSSD²f = 1.5·rMSSD²e + 3·σ², so freeing the coefficient recovers a=1.5 and k=3 exactly,
       while forcing a=1 must report some other k. A fit that cannot tell those two apart cannot say which
       estimator a published pair came from. */
    {
      const plant = [12, 25, 31, 44, 50, 66].map((rmE2, i) => {
        const x = (i + 1) * 7;
        return { x, refE: rmE2, ref: 1.5 * rmE2 + 3 * x };
      });
      const ff = kFitTwoTerm(plant);
      ok('the free fit recovers a planted reference coefficient and slope', ff && Math.abs(ff.a - 1.5) < 1e-9 && Math.abs(ff.k - 3) < 1e-9, ff && `a ${ff.a} k ${ff.k}`);
      ok('…with R² 1 on exact data', ff && Math.abs(ff.r2Model - 1) < 1e-9, ff && ff.r2Model);
      const cons = kFitThroughOrigin(plant.map((p) => ({ x: p.x, y: p.ref - p.refE, ref: p.ref })));
      ok('…and the CONSTRAINED fit of the same epochs names a different k, which is the whole finding', cons && Math.abs(cons.k - 3) > 0.5, cons && cons.k.toFixed(3));
      ok('the free fit refuses below the epoch floor', kFitTwoTerm(plant.slice(0, 4)) === null);
      ok('…and refuses a night with no reference magnitudes rather than fitting one term', kFitTwoTerm(plant.map((p) => ({ x: p.x, ref: p.ref }))) === null);
    }
    /* 🔴 THE BARE-AGREEMENT r², which exists to be told APART from the model's R². Planted so the two
       devices track each other perfectly while the model's increment does not: r2Pair must read 1 and
       say nothing about any model. It refuses a constant column, because a column with no variance has
       no correlation to report (§∅ — not a 0, which would read as perfect disagreement). */
    {
      const xs = [20, 24, 31, 38, 45, 52];
      const scaled = xs.map((v) => 0.5 * v + 3);
      ok('the bare r² reads 1 on two columns that move together exactly', Math.abs(r2Pair(xs, scaled) - 1) < 1e-12, r2Pair(xs, scaled));
      /* A V symmetric about the mid-point has covariance EXACTLY zero against a ramp, so this leg
         pins the uncorrelated case on algebra rather than on a number that happens to come out small. */
      ok('…and 0 on a pair with no linear agreement, rather than borrowing the model fit', r2Pair([1, 2, 3, 4, 5, 6], [3, 1, 0, 0, 1, 3]) < 1e-9, r2Pair([1, 2, 3, 4, 5, 6], [3, 1, 0, 0, 1, 3]));
      ok('a constant column has no correlation and reports null, never 0', r2Pair(xs, [5, 5, 5, 5, 5, 5]) === null);
      ok('…and it refuses below the same epoch floor the fits use', r2Pair(xs.slice(0, 4), xs.slice(0, 4)) === null);
    }
    /* THE BUDGET, round-tripped through the model it was inverted from: feed the σ back in and the
       bias must come out at the fraction asked for. A closed form is exactly the kind of algebra that
       is wrong by a factor of two and still looks plausible. */
    {
      const k0 = 2.4,
        r0 = 38;
      const s2 = sigmaForBias(k0, r0, 0.02);
      const back = (Math.sqrt(r0 * r0 + k0 * s2 * s2) - r0) / r0;
      ok('the σ budget round-trips through the model: 2 % in, 2 % out', Math.abs(back - 0.02) < 1e-12, back);
      ok('a tighter bias asks a smaller σ', sigmaForBias(k0, r0, 0.01) < s2);
      ok('…and an unmeasured k or reference yields NO budget, never a number (∅)', sigmaForBias(null, r0, 0.02) === null && sigmaForBias(k0, 0, 0.02) === null);
    }
    /* THE CATASTROPHIC SPLIT on a planted population: two epochs over the 25 % bias bar, both above
       the 15 ms jitter band, and two under both. */
    {
      const sp = catastrophicSplit(
        [
          { rmBiasPct: 30, jitter: 40 },
          { rmBiasPct: -28, jitter: 20 },
          { rmBiasPct: 5, jitter: 4 },
          { rmBiasPct: -5, jitter: 6 }
        ],
        CAT_BIAS_PCT,
        JIT_BAND_MS
      );
      ok('the split counts a bias by MAGNITUDE, so an understatement is catastrophic too', sp && sp.nCat === 2 && Math.abs(sp.catShare - 0.5) < 1e-12, sp && sp.nCat);
      ok('…and reports both populations’ jitter, which is the claim', sp && sp.jitIn === 30 && sp.jitOut === 5, sp && sp.jitIn + ' / ' + sp.jitOut);
      ok('…and the share above the band on each side', sp && sp.aboveIn === 1 && sp.aboveOut === 0, sp && sp.aboveIn + ' / ' + sp.aboveOut);
      /* ∅ — an empty population has no share. A 0 % here would read as "no epoch was catastrophic",
         which is a measurement over nothing. */
      ok('an empty population has NO split, not a 0 % share', catastrophicSplit([], CAT_BIAS_PCT, JIT_BAND_MS) === null);
    }
    /* TABLE 1'S MAE AND SIGNED BIAS, and the SIGN CONVENTION with them: finger minus ECG. A finger
       interval train running 4 ms long per beat must read +4, not −4. */
    {
      const f = [],
        e = [];
      for (let i = 0; i < 20; i++) {
        f.push(i * 1004);
        e.push(i * 1000);
      }
      const pr = f.map((_, i) => ({ fi: i, ei: i }));
      const jj = ppiJitterMs(f, e, pr);
      ok('the jitter object now carries MAE and a SIGNED bias', jj != null && jj.mae != null && jj.bias != null, JSON.stringify(jj));
      ok('…the sign is finger minus ECG: a long finger interval reads POSITIVE', jj && Math.abs(jj.bias - 4) < 1e-9, jj && jj.bias);
      ok('…the MAE of a constant offset is that offset, while its sd is 0 — two different facts', jj && Math.abs(jj.mae - 4) < 1e-9 && jj.sd < 1e-9, jj && jj.mae + ' / ' + jj.sd);
    }
  }

  /* THE SLEEP TEST, and the defect it replaces is the third leg: ONE daytime fragment used to remove a
     whole night, because the test read the merged window's start hour. These legs state the property
     that fixes it — coverage inside the window is monotone in how much of a night parses. */
  {
    const H = 3600 * 1000;
    const d0 = Date.UTC(2026, 5, 11, 0, 0, 0); // floating wall clock, so every hour below is a UTC hour
    const span = (h0, h1) => [d0 + h0 * H, d0 + h1 * H];
    ok('a 22:00→02:00 recording covers 4 h of the sleep window', nocturnalMs(span(22, 26)[0], span(22, 26)[1]) === 4 * H, nocturnalMs(span(22, 26)[0], span(22, 26)[1]));
    ok('a 14:00→15:00 daytime fragment covers none of it', nocturnalMs(span(14, 15)[0], span(14, 15)[1]) === 0);
    ok('a 24 h recording counts the window once — 8 h, not 24', nocturnalMs(span(0, 24)[0], span(0, 24)[1]) === 8 * H, nocturnalMs(span(0, 24)[0], span(0, 24)[1]) / H);
    ok('a span crossing the window counts only the nocturnal part', nocturnalMs(span(18, 34)[0], span(18, 34)[1]) === 8 * H, nocturnalMs(span(18, 34)[0], span(18, 34)[1]) / H);
    const sleep = [span(21, 27)];
    const withFragment = [span(14, 15), span(21, 27)];
    ok('a 21:00→03:00 night qualifies on 6 h of coverage', nocturnalCoverage(sleep).qualifies, nocturnalCoverage(sleep).knownMs / H);
    ok('…and it STILL qualifies once a daytime fragment joins it — the row this replaces', nocturnalCoverage(withFragment).qualifies, nocturnalCoverage(withFragment).knownMs / H);
    ok('…while the old start-hour test is what dropped it: the merged window starts at 14:00', new Date(Math.min(...withFragment.map((x) => x[0]))).getUTCHours() === 14);
    ok('monotone: a span outside the window cannot lower a night’s coverage', nocturnalCoverage(withFragment).knownMs >= nocturnalCoverage(sleep).knownMs);
    ok('the 4 h bar is real — a 21:00→00:00 night does not qualify (anti-vacuity)', nocturnalCoverage([span(21, 24)]).qualifies === false);
    /* ∅ — an unmeasured duration is not a session that covered nothing. */
    ok('an unmeasured span is UNKNOWN, not zero', nocturnalMs(d0, null) === null);
    /* The CVHR bar reads this share. 8 h against 8 h with 2 h in common is a quarter, not 250. */
    const night = [0, 8 * H];
    ok('the overlap share is a fraction of the longer record', overlapShare(night, [6 * H, 14 * H]) === 0.25 && overlapShare([0, 4 * H], night) === 0.5, String(overlapShare(night, [6 * H, 14 * H])));
    ok('a pair with a quarter in common stays under the CVHR bar', overlapShare(night, [6 * H, 14 * H]) < CVHR_MIN_OVERLAP);
    ok('the share reads the same from either side', overlapShare(night, [5 * H, 11 * H]) === 0.375 && overlapShare([5 * H, 11 * H], night) === 0.375);
    ok('two records apart share 0, never a negative part', overlapShare(night, [9 * H, 12 * H]) === 0);
    ok('a record with no duration has no overlap share', overlapShare(night, [H, H]) === null && overlapShare([H, H + undefined * 1000], night) === null);
    ok(
      '…so a night that reaches the bar on its measured spans still qualifies',
      nocturnalCoverage([[d0, null], ...sleep]).qualifies === true && nocturnalCoverage([[d0, null], ...sleep]).unknown === 1
    );
    ok(
      '…and one that misses it with an unknown span is UNDECIDED, not rejected',
      nocturnalCoverage([[d0, null], span(22, 23)]).qualifies === false && nocturnalCoverage([[d0, null], span(22, 23)]).unknown === 1
    );
  }

  /* ── §4'S FIDUCIAL COUNTERFACTUAL: the patch, and the point it lands on ────────────────────────
     The substituted TEXT is what runs in the second realm, so these legs evaluate that exact string
     rather than a re-implementation of it, and `tanOf` below is the formula the patch REMOVES, kept
     here as the control the comparison needs. */
  {
    const dsp = readFileSync(join(ROOT, FOOT_PATCH.file), 'utf8');
    const TANGENT_LINE = 'const cross = ms - (bp[ms] - mv) / msv;';
    ok('the fiducial patch finds the shipped tangent branch exactly once', dsp.split(FOOT_PATCH.find).length - 1 === 1, String(dsp.split(FOOT_PATCH.find).length - 1));
    const patched = applyFootPatch(dsp);
    ok('…and the patched source no longer computes the tangent crossing', patched.indexOf(TANGENT_LINE) < 0);
    ok('…while the shipped file still does, because the patch edits a COPY', dsp.indexOf(TANGENT_LINE) >= 0);
    ok('…and the patched source carries the 50 % target', patched.indexOf('const target = mv + 0.5 * amp;') >= 0);
    let threw = null;
    try {
      applyFootPatch(patched);
    } catch (e) {
      threw = e.message;
    }
    ok('applying it twice REFUSES — an unpatched arm under the counterfactual’s name is the §4b family', threw != null && /matched 0 time/.test(threw), threw || 'it returned');
    const foot = new Function('bp', 'lo', 'p', 'mi', 'mv', 'ms', 'msv', FOOT_PATCH.replace + '\nreturn foot;');
    const tanOf = (bp, lo, p, mi, mv, ms, msv) => Math.max(lo, Math.min(p, ms - (bp[ms] - mv) / msv));
    const ramp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    ok('the substituted foot lands on the interpolated 50 % crossing', foot(ramp, 0, 10, 0, 0, 0, 1) === 5, String(foot(ramp, 0, 10, 0, 0, 0, 1)));
    const steep = [0, 2, 4, 6, 8, 10];
    ok('…and it interpolates between two samples instead of rounding to one', foot(steep, 0, 5, 0, 0, 0, 2) === 2.5, String(foot(steep, 0, 5, 0, 0, 0, 2)));
    /* A slow onset separates the two fiducials: both numbers are non-degenerate, so the leg compares
       rather than restating one formula. */
    const slow = [0, 0, 0, 1, 4, 9, 10];
    const fSlow = foot(slow, 0, 6, 0, 0, 4, 5),
      tSlow = tanOf(slow, 0, 6, 0, 0, 4, 5);
    ok('…and on a slow-onset beat it sits LATER on the upstroke than the tangent intercept', Math.abs(fSlow - 4.2) < 1e-9 && Math.abs(tSlow - 3.2) < 1e-9, fSlow + ' against ' + tSlow);
    /* ∅ — a beat with no bracketing pair has NO 50 % crossing, and the tangent is not a substitute. */
    ok('a beat with no 50 % crossing publishes a NON-FINITE foot, never the tangent', !Number.isFinite(foot([0, 5, 0], 0, 2, 0, 0, 0, 5)));
  }

  /* ══════ §3.4'S SQI ARM ══════ */
  {
    /* THE EPOCH SCORE. The grid is a beat every 1000 ms from t=0, so each leg states exactly which
       beats the window should take and the assertion fails if the half-open window drifts by one. */
    const ses = { sqi: [1, 1, 0.9, 0.8, 0.2, 0.1, 0.4, 0.9], beatMs: [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000] };
    const w = epochSqi(ses, 2000, 7000);
    ok('the epoch score takes the beats inside [t0, t1) and no others', w.ok && w.n === 5, w.ok ? w.n : w.reason);
    ok('…and it is the MEAN the node itself publishes, not a median', w.ok && Math.abs(w.mean - 0.48) < 1e-12, w.ok && w.mean);
    ok("…beside the node's own ≥ 0.5 clean-beat share", w.ok && Math.abs(w.cleanShare - 0.4) < 1e-12, w.ok && w.cleanShare);
    /* ∅ — a beat the node did not score must not read as a zero-quality beat: that would pull the
       epoch mean toward a failure the node never reported. */
    const holed = epochSqi({ sqi: [1, null, 1, undefined, 1, Number.NaN, 1, 1, 1, 1], beatMs: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }, 0, 10);
    ok('an UNSCORED beat is skipped, never counted as zero quality', holed.ok && holed.mean === 1 && holed.n === 7, holed.ok && holed.mean + '/' + holed.n);
    ok('an epoch under the beat floor is NAMED, not scored', epochSqi(ses, 0, 2000).reason === 'thin-sqi-epoch', JSON.stringify(epochSqi(ses, 0, 2000)));
    ok('an epoch with no beat at all is named separately', epochSqi(ses, 100000, 200000).reason === 'no-scored-beat');
    ok('a session the node published no SQI for is named, not treated as clean', epochSqi({ sqi: null, beatMs: [0] }, 0, 1).reason === 'no-sqi-channel');

    /* THE RANK STATISTIC. Perfect separation, the reverse, a full tie and an absent class. */
    ok('a perfectly separating score reads AUC 1', aucMidRank([3, 4, 5], [0, 1, 2]) === 1);
    ok('…the reverse reads 0, so the orientation is never assumed', aucMidRank([0, 1, 2], [3, 4, 5]) === 0);
    ok('a score tied across both classes reads exactly 0.5 — mid-ranks, not a coin flip', aucMidRank([1, 1], [1, 1]) === 0.5);
    ok('one tie at the boundary counts half', Math.abs(aucMidRank([2, 3], [1, 2]) - 0.875) < 1e-12, String(aucMidRank([2, 3], [1, 2])));
    /* ∅ — an AUC over one class is UNDEFINED, and 0.5 would read as a measured null. */
    ok('an absent class has NO AUC, never 0.5', aucMidRank([1, 2], []) === null && aucMidRank([], [1]) === null);

    /* THE EXACT TEST, against values derivable by hand: with n untied positives the only sign patterns
       at or beyond the observed extreme are the two all-same ones, so p = 2/2ⁿ. */
    const w5 = wilcoxonSignedRank([1, 2, 3, 4, 5]);
    ok('five positive differences give the exact two-sided p = 2/2⁵', w5.exact && Math.abs(w5.p - 0.0625) < 1e-12, w5.p);
    const w6 = wilcoxonSignedRank([1, 2, 3, 4, 5, 6]);
    ok('…and six give 2/2⁶, so the enumeration is the test and not a table', Math.abs(w6.p - 0.03125) < 1e-12, w6.p);
    ok('a symmetric pair reads p = 1 under mid-ranks', Math.abs(wilcoxonSignedRank([1, -1]).p - 1) < 1e-12, wilcoxonSignedRank([1, -1]).p);
    ok('the null value is subtracted before ranking, so an AUC test is about 0.5', Math.abs(wilcoxonSignedRank([0.6, 0.7, 0.8, 0.9, 1.0], 0.5).p - 0.0625) < 1e-12);
    /* A night exactly at the null carries no sign; dropping it changes n, so the drop is reported. */
    const wz = wilcoxonSignedRank([0.5, 0.6, 0.7, 0.8, 0.9, 1.0], 0.5);
    ok('a difference of exactly zero is dropped AND the drop is reported', wz.n === 5 && wz.nDropped === 1, wz.n + '/' + wz.nDropped);
    ok('a set of nothing but zeros has NO test', wilcoxonSignedRank([0.5, 0.5], 0.5) === null);

    /* THE NIGHT SPLIT. A night with one class only is excluded under its own reason — the §∅ line
       between an undiscriminable night and a night with nothing to discriminate. */
    const mk = (night, bias, sqi) => ({ night, rmBiasPct: bias, sqiMean: sqi, sqiClean: sqi });
    const pick = (e) => (Number.isFinite(e.sqiMean) ? -e.sqiMean : Number.NaN);
    const na = nightAucs([mk('n1', 50, 0.2), mk('n1', 5, 0.9), mk('n2', 5, 0.9), mk('n2', 5, 0.8), mk('n3', 50, 0.9), mk('n3', 5, 0.2)], CAT_BIAS_PCT, pick);
    ok('a night with no catastrophic epoch is EXCLUDED by name, never scored as chance', na.excluded.length === 1 && na.excluded[0].reason === 'no-catastrophic-epoch', JSON.stringify(na.excluded));
    ok(
      '…and the two scored nights point in OPPOSITE directions, so no average is implied',
      na.nights.length === 2 && na.nights[0].auc === 1 && na.nights[1].auc === 0,
      JSON.stringify(na.nights.map((x) => x.auc))
    );
    ok('a low SQI on the catastrophic epoch is the AUC-above-0.5 direction', na.nights[0].night === 'n1' && na.nights[0].auc === 1);
    const unscored = nightAucs([mk('n4', 50, null), mk('n4', 5, null)], CAT_BIAS_PCT, pick);
    ok('a night whose epochs carry no SQI score is excluded before the class test', unscored.excluded[0].reason === 'no-sqi-scored-epoch');
    /* The report is pure in its rows, so the published figures come from this same function. */
    const R = sqiReport([mk('n1', 50, 0.2), mk('n1', 5, 0.9), mk('n2', 50, 0.1), mk('n2', 5, 0.8)]);
    ok('the arm reports one AUC per night and counts the nights above chance', R.A.length === 2 && R.above === 2, JSON.stringify(R.A));
    ok('…and it counts the epochs it scored against the epochs it was offered', R.scoredEpochs === 4 && R.epochs === 4, R.scoredEpochs + '/' + R.epochs);
    /* ⚠️ THE PUBLISHED FIGURE IS A VERITY FIGURE. These legs exist because the first corpus run of this
       arm held an O2Ring median against it and called the miss a FAIL. */
    ok('the published §3.4 AUC is keyed to the Verity, the device it was measured on', sqiPublishedFor('verity').auc === 0.763);
    ok('…and no published AUC is claimed for the O2Ring finger', sqiPublishedFor('o2ring') === null);
    ok('…nor for an unknown device name', sqiPublishedFor('nosuchdevice') === null);
    ok(
      'a device with no published figure reads NOT_APPLICABLE, never FAIL — the rule does not bind',
      sqiVerdictStatus(13, null, null, SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'NOT_APPLICABLE',
      sqiVerdictStatus(13, null, null, SQI_MIN_NIGHTS, SQI_REPRO_BAND)
    );
    ok(
      '…and the same 0.862 median that reads NOT_APPLICABLE unkeyed reads FAIL against the Verity figure',
      sqiVerdictStatus(13, 0.763, Math.abs(0.862 - 0.763), SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'FAIL'
    );
    ok('an absent reference does NOT mask an empty run: nothing examined is still NOT_RUN', sqiVerdictStatus(0, null, null, SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'NOT_RUN');
    ok('an absent reference outranks the power floor, because power is not the reason it cannot answer', sqiVerdictStatus(2, null, null, SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'NOT_APPLICABLE');
    /* ⚠️ THE 26-NIGHT RUN PRINTED `p = 0.0000`, and the verdict stored `wilcoxonP: 0`. Both were
       `toFixed` on a number no fixed-point width can hold. These legs pin the floor, the formatter and
       the one case that produced it. */
    ok(
      'the smallest attainable exact p is 2/2ⁿ, never zero',
      (() => {
        const p = wilcoxonSignedRank(Array.from({ length: 26 }, (_, i) => 0.1 * (i + 1))).p;
        return p > 0 && Math.abs(p - 2 / 2 ** 26) < 1e-20;
      })()
    );
    ok('…and the formatter says so instead of rounding it away', fmtExactP(2 / 2 ** 26) === '2.98e-8', String(fmtExactP(2 / 2 ** 26)));
    ok('a p a fixed-point print CAN hold reads as a plain number', fmtExactP(0.0625) === '0.0625' && fmtExactP(0.014) === '0.014');
    ok('…and an absent p stays absent, never 0', fmtExactP(null) === null && fmtExactP(Number.NaN) === null);
    ok('a keyed reference with too few nights is UNDERPOWERED', sqiVerdictStatus(4, 0.763, 0.01, SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'UNDERPOWERED');
    ok('…and so is the five-night run whose best attainable p is 0.0625', sqiVerdictStatus(5, 0.763, 0.01, SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'UNDERPOWERED');
    /* THE FLOOR IS DERIVED, NOT TYPED. The most extreme result n nights can produce is every night
       above chance; its exact two-sided p is 2/2ⁿ. This leg runs the arm's own test over that result
       at the floor and one below it, so the constant and the sentence justifying it cannot drift. */
    ok(
      `the night floor is the smallest n whose best attainable exact p clears 0.05 (reads ${SQI_MIN_NIGHTS})`,
      (() => {
        const best = (k) => wilcoxonSignedRank(Array.from({ length: k }, (_, i) => 0.1 * (i + 1))).p;
        return best(SQI_MIN_NIGHTS) < 0.05 && best(SQI_MIN_NIGHTS - 1) >= 0.05;
      })()
    );
    ok('a keyed reference inside the band is PASS', sqiVerdictStatus(13, 0.763, 0.04, SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'PASS');
    ok('…and the band is inclusive at its edge, as "lte" says', sqiVerdictStatus(13, 0.763, SQI_REPRO_BAND, SQI_MIN_NIGHTS, SQI_REPRO_BAND) === 'PASS');
    /* ⚠️ TWO STATUSES MAY NOT CARRY A RESULT, and both were learnt from a non-zero exit rather than
       from the contract. The first corpus run of the arm emitted a result beside NOT_RUN; the first
       O2Ring proof run emitted one beside NOT_APPLICABLE, and `validate()` refused it with
       "NOT_APPLICABLE must carry result: null". These legs state the rule for the next status this
       emitter learns to produce. */
    ok('a result may not ride NOT_RUN — nothing was examined', sqiStatusCarriesResult('NOT_RUN') === false);
    ok('…nor NOT_APPLICABLE — the criterion does not bind, so no result exists under it', sqiStatusCarriesResult('NOT_APPLICABLE') === false);
    ok(
      'every status that DID measure against the criterion carries its result',
      ['PASS', 'FAIL', 'SHORTFALL', 'UNDERPOWERED', 'UNKNOWN'].every((st) => sqiStatusCarriesResult(st) === true)
    );
    /* The predicate is checked against the CONTRACT's own enum, so a seventh status added upstream
       cannot slip past this file unexamined. */
    ok(
      'the predicate answers for all seven contract statuses and for no other',
      (() => {
        const V = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
        return V.STATUSES.length === 7 && V.STATUSES.filter((st) => !sqiStatusCarriesResult(st)).join(',') === 'NOT_RUN,NOT_APPLICABLE';
      })()
    );
    /* THE WHOLE OBJECT, VALIDATED — the leg that would have caught both refusals before a corpus run.
       An O2Ring-shaped report (nights scored, no published reference) must validate as NOT_APPLICABLE
       with result null and a reason carrying its numerals. */
    ok(
      "an unreferenced device's verdict validates: NOT_APPLICABLE, result null, numerals in the reason",
      (() => {
        const V = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
        const st = sqiVerdictStatus(5, null, null, SQI_MIN_NIGHTS, SQI_REPRO_BAND);
        const v = V.make({
          gate: 'ppi-jitter-sqi-epoch-auc',
          status: st,
          scope: 'internal',
          population: { checked: 5, eligible: 5, excluded: 0 },
          criterion: { name: 'median_within_night_auc_deviation_from_published', threshold: SQI_REPRO_BAND, unit: 'auc', direction: 'lte' },
          result: sqiStatusCarriesResult(st) ? { medianAuc: 0.835 } : null,
          evidence: ['tools/ppi-jitter-vs-ecg.mjs'],
          reason:
            'no published §3.4 AUC exists for the o2ring, so the reproduction criterion does not bind and this verdict claims no reproduction: 0.763 is the Verity armband figure and is not comparable. Measured on its own terms over 5 night(s): median within-night AUC 0.835, above chance on 5 of 5',
          producedBy: { tool: 'tools/ppi-jitter-vs-ecg.mjs', commit: null, commitReason: 'selftest' }
        });
        const r = V.validate(v);
        return st === 'NOT_APPLICABLE' && v.result === null && /0\.835/.test(v.reason) && r.ok === true;
      })()
    );
  }

  /* ══════ THE CAP COUNTS NIGHTS, AND THE WALK REPORTS WHAT IT COULD NOT READ ══════
     The key reader is injected, so these run over a synthetic offer and never touch a corpus. */
  {
    const keys = { '/a/n1-a.txt': '2026-06-01', '/a/n1-b.txt': '2026-06-01', '/a/n2.txt': '2026-06-02', '/a/n3.txt': '2026-06-03' };
    const rows = Object.keys(keys).map((x) => ({ p: x, size: 10 }));
    const two = capByNights(rows, 2, (x) => keys[x] || null);
    ok(
      'the cap counts NIGHTS, keeps them whole and takes the earliest first',
      two.keptNights.length === 2 && two.keptNights[0] === '2026-06-01' && two.kept.length === 3 && two.droppedNights.join() === '2026-06-03'
    );
    /* THE REPRODUCTION CASE. The committed audit ran --max-nights 54 over a corpus holding 30 nights,
       so a cap wider than the corpus must leave the population exactly as it found it. */
    const wide = capByNights(rows, 54, (x) => keys[x] || null);
    ok('a cap wider than the corpus leaves every night and every file', wide.kept.length === rows.length && wide.droppedNights.length === 0 && wide.keptNights.length === 3);
    /* A SIZE RANK WOULD HAVE KEPT THE BIG FILE; A NIGHT CAP KEEPS THE EARLY NIGHT. The two orders
       disagree here on purpose, which is what makes the old selector size-biased. */
    const sized = [
      { p: '/a/late-huge.txt', size: 900 },
      { p: '/a/early-small.txt', size: 1 }
    ];
    const one = capByNights(sized, 1, (x) => (x === '/a/late-huge.txt' ? '2026-07-09' : '2026-07-01'));
    ok('the night cap is not keyed on file size', one.kept.length === 1 && one.kept[0].p === '/a/early-small.txt');
    /* NIGHT UNKNOWN IS NOT NIGHT ABSENT (§∅): an undated head costs a slot but never displaces a
       dated night, and it is reported rather than binned. */
    const mixed = [
      { p: '/a/dated.txt', size: 2 },
      { p: '/a/mystery.txt', size: 2 }
    ];
    const tight = capByNights(mixed, 1, (x) => (x === '/a/dated.txt' ? '2026-08-02' : null));
    const roomy = capByNights(mixed, 2, (x) => (x === '/a/dated.txt' ? '2026-08-02' : null));
    ok(
      'an undated head never displaces a dated night, and rides only in leftover room',
      tight.kept.length === 1 && tight.kept[0].p === '/a/dated.txt' && tight.undated.length === 1 && tight.keptUndated.length === 0 && roomy.kept.length === 2
    );
    /* THE KEY IS THE CALLER'S, AND A MISSING ONE IS A REFUSAL RATHER THAN A GUESS. Four tools now
       share this cap, and a default key would have silently applied one node's parser to another
       node's stream. */
    let refused = null;
    try {
      capByNights(rows, 1);
    } catch (e) {
      refused = e;
    }
    ok('the cap refuses a call with no key reader, instead of guessing one', refused instanceof TypeError && /keyOf/.test(refused.message));
    /* THE HEAD PROBE, OVER THIS FILE ITSELF — a readable path and a stub parser, so the leg pins the
       factory's own rules and reads no corpus. */
    const TOOL_SELF = fileURLToPath(import.meta.url);
    const _probeReads = [];
    const _probe = headNightKeyWith({
      parse: (t, o) => {
        _probeReads.push(o && o.runsText);
        return { t0Ms: Date.UTC(2026, 6, 9, 23, 30, 0) };
      },
      runsOf: () => 'RUNS-TEXT'
    });
    ok(
      'the head probe keys the night off the parsed clock, 12 h shifted, and hands the parser its sidecar',
      _probe(TOOL_SELF) === '2026-07-09' && _probeReads.length === 1 && _probeReads[0] === 'RUNS-TEXT'
    );
    ok(
      'a head that cannot be opened, and one whose record carries no t0Ms, are both night UNKNOWN',
      headNightKeyWith({ parse: () => ({ t0Ms: 1 }) })('/nonexistent-head-for-the-selftest-' + process.pid) === null && headNightKeyWith({ parse: () => ({}) })(TOOL_SELF) === null
    );
    const errs = [];
    const got = walk('/nonexistent-root-for-the-selftest-' + process.pid, [], errs);
    ok('a walk that cannot read a directory collects the reason instead of swallowing it', got.length === 0 && errs.length === 1 && typeof errs[0].reason === 'string' && errs[0].reason.length > 0);
  }

  console.log(fail ? '\nselftest: ' + fail + ' FAILED' : '\nselftest: all green — ' + total + ' assertions passed');
  return fail;
}
if (SELFTEST) process.exit(selftest());

/* THE SAMPLE THE ADOPTION GATE READS (§🧾, `tools/verdict-adoption.json`): this tool's population
   verdict over ONE FABRICATED population, listed by a closure, so the object is complete, the corpus
   is never touched and the shape cannot drift from `snapshotEntries`. */
function verdictSample() {
  const at = '2026-10-30T00:00:00Z';
  const snap = snapshotEntries('uploads/sample', { list: () => ['sample-a', 'sample-b'], unit: PPG_UNIT, at });
  return populationVerdict(snap, snap, { tool: 'tools/ppi-jitter-vs-ecg.mjs', at, evidence: ['tools/ppi-jitter-vs-ecg.mjs'] });
}
export { verdictSample };
if (has('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}

/* ════════════════════════════════════════ CORPUS RUN ════════════════════════════════════════ */
if (!DIR) {
  console.error(USAGE);
  process.exit(2);
}
const B = await import(join(ROOT, 'tools/build-core.js'));
const classicify = B.classicify || B.default?.classicify;
function realm(files, patch) {
  const sb = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
  sb.window = sb;
  sb.globalThis = sb;
  sb.self = sb;
  sb.document = {
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ style: {}, appendChild() {} }),
    head: { appendChild() {} },
    addEventListener() {},
    documentElement: { outerHTML: '' }
  };
  sb.navigator = { userAgent: 'v' };
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = vm.createContext(sb);
  for (const f of files) {
    let src = readFileSync(join(ROOT, f), 'utf8');
    /* The patch names the file it is aimed at, so a realm list that does not carry that file cannot
       silently produce an unpatched arm: `applyFootPatch` refuses on nought matches. */
    if (patch && f === patch.file) src = applyFootPatch(src, patch);
    vm.runInContext(classicify(src), ctx, { filename: f });
  }
  return sb;
}
/* ONE list, read by both fiducial arms below, so the second arm cannot drift onto another spine. */
const PPG_REALM = ['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-registry.js', 'ppgdex-morph.js', 'ppgdex-dsp.js'];
const P = realm(PPG_REALM).PPGDSP;
/* The pooling arm's realm, built ONLY when that arm runs — a second co-load of the spine costs real
   seconds and holds a second copy of it, and no other arm reads the per-beat agreement. */
const PAGREE = POOLING || RETENTION ? realm(PPG_REALM, AGREE_PATCH).PPGDSP : null;
/* ONE name for "the finger node this run analyses with", so the pooling arm cannot read the patched
   realm for one quantity and the shipped realm for another. */
const PFIN = PAGREE || P;
const E = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ecgdex-registry.js', 'ecgdex-morph.js', 'ecgdex-dsp.js']).ECGDSP;

/* ═══════════════════════ THE PER-EPOCH ARM — THE HALF THAT CALLS THE NODES ══════════════════════
 * A SESSION, not a night: the per-epoch series are per RECORDING and must never be concatenated
 * (`coveringSession`). Only the fields the two epoch loops read are retained, and the analyse result
 * itself is NOT held — an ECG `res` carries the band-passed waveform, and keeping one per session for
 * every night is tens of megabytes for nothing (lazy-load, ≤ 8 GB).
 * Stamps are converted to ABSOLUTE floating wall-clock ms here, once, because the grid is absolute and
 * a per-epoch reconversion inside the loop is where a seconds/ms slip hides (CLAUDE.md §🔒). */
function fingerSession(rec, res) {
  const tt = res.tt || [];
  const ttMs = new Float64Array(tt.length);
  for (let i = 0; i < tt.length; i++) ttMs[i] = rec.t0Ms + tt[i] * 1000;
  return {
    t0: rec.t0Ms,
    t1: rec.t0Ms + (rec.durSec || 0) * 1000,
    ttMs,
    nn: res.nn || [],
    clean: res.ppiClean || null,
    adj: adjFromKeptIdx(res.ppiKeptIdx),
    /* THE NODE'S OWN PER-BEAT QUALITY CHANNEL, on the absolute floating clock. `sqi` is indexed on
       `det.peaks` and `beatTimes` is those same peaks' `relSec` values (`ppgdex-dsp.js:5433`, `:6143`),
       so the pair shares an index. The times come from `relSec` through the node, never from
       index/fs — the Clock Contract §7 rule that a node does not hand-roll a rate. */
    sqi: res.sqi && res.sqi.length ? res.sqi : null,
    /* THE PER-BEAT LED AGREEMENT, published by the POOLING REALM's patch and null in the shipped
       realm. It is indexed on `det.peaks` exactly as `sqi` is — `consensusBeats` returns one `agree`
       entry per consensus peak — so the three arrays share one index and one membership rule. A
       single-channel record has no consensus to agree about and the node publishes nulls, which the
       epoch scorer skips rather than reading as disagreement (§∅). */
    led: res.consAgree && res.consAgree.length ? res.consAgree : null,
    beatMs: (() => {
      const bt = res.beatTimes || [];
      const out = new Float64Array(bt.length);
      for (let i = 0; i < bt.length; i++) out[i] = rec.t0Ms + bt[i] * 1000;
      return out;
    })()
  };
}
function ecgSession(t0Ms, durMs, res) {
  const tt = res.tt || [];
  const ttMs = new Float64Array(tt.length);
  for (let i = 0; i < tt.length; i++) ttMs[i] = t0Ms + tt[i] * 1000;
  /* THE NODE ALREADY PUBLISHED ITS REFUSALS, so they are read rather than re-derived: a clock seam and
     a blanking run are reconstructible only from `rec.clockResyncs` and a sidecar this tool never
     parses, and inventing either would place a refusal on the wrong seconds. `too-few-beats` is
     dropped from the list deliberately — it is a property of the node's grid phase, not of the signal,
     and this arm scores a DIFFERENT window, so it must re-decide that one itself. */
  return {
    t0: t0Ms,
    t1: t0Ms + durMs,
    ttMs,
    nn: res.nn || [],
    skip: ecgSkipSeries(res.nnSpansGap, (res.nn || []).length),
    refused: (res.epochsRefused || [])
      .filter((r) => r && Number.isFinite(r.tMin) && r.reason !== 'too-few-beats')
      .map((r) => ({ t0: t0Ms + r.tMin * 60000, t1: t0Ms + r.tMin * 60000 + EPOCH_MS, reason: r.reason }))
  };
}

/* PpgDex's own epoch computation on a borrowed window: `buildEpochs`' floor of 5 intervals, its mask
   and adjacency slices, and `timeDomain` itself. `idx` is a contiguous run because `tt` is monotone,
   which is what makes the record-level slices line up 1:1 — the node's own note says so. */
function fingerEpochHrv(s, t0, t1) {
  const idx = windowIdx(s.ttMs, t0, t1);
  if (idx.length < 5) return { ok: false, reason: 'thin-epoch' };
  const seg = idx.map((i) => s.nn[i]);
  const segMask = s.clean ? idx.map((i) => s.clean[i]) : null;
  const segAdj = s.adj ? idx.map((i) => s.adj[i]) : null;
  const td = P.timeDomain(seg, segMask, null, segAdj);
  if (!td || td.rmssd == null) return { ok: false, reason: 'no-clean-pair' };
  return { ok: true, rmssd: td.rmssd, sdnn: td.sdnn, n: seg.length };
}

/* ECGDex's own epoch computation on the same window, in the node's order: seam and blanking first
   (named, never borrowed), then the 20-interval floor, then `rmssd(seg, segSkip)` and `std(seg)`.
   `_rmOrNull(…, 1)` is the node's rounding and is reproduced, because a figure that differs from the
   published one in the last decimal invites exactly the re-derivation this producer exists to end. */
function ecgEpochHrv(s, t0, t1) {
  const bad = s.refused.find((r) => r.t0 < t1 && t0 < r.t1);
  if (bad) return { ok: false, reason: bad.reason };
  const idx = windowIdx(s.ttMs, t0, t1);
  const seg = [],
    segSkip = [];
  for (const i of idx) {
    if (s.skip[i] == null) continue;
    seg.push(s.nn[i]);
    segSkip.push(s.skip[i]);
  }
  if (seg.length < 20) return { ok: false, reason: 'too-few-beats' };
  const rm = E.rmssd(seg, segSkip);
  if (rm == null) return { ok: false, reason: 'no-successive-pair' };
  return { ok: true, rmssd: +rm.toFixed(1), sdnn: +E.std(seg).toFixed(1), n: seg.length };
}

/* ── A WALK THAT COULD NOT READ A DIRECTORY SAYS SO ───────────────────────────────────────────────
   Row 2026-11-04-a-stalled-corpus-walk-blames-the-vendor-naming: the catch-all swallowed every I/O
   error, so a storage stall under the capture root returned the files gathered so far — none, when
   the first entry stalls — and the run then exited under a message about the VENDOR NAMING. Measured
   over one root 8 min apart: `0 file(s) walked` at 20:30Z inside a NAS outage, `7038 file(s) walked`
   at 20:38Z after it. Nothing was walked either time the message was printed, so it was a statement
   about neither the pattern nor the corpus.

   THE OWNER'S RULING DECIDES WHICH ONE REFUSES (CLAUDE.md §∅): a DISCONTINUITY refuses, reduced
   COVERAGE annotates. A walk that gathered NOTHING while a directory refused is the first — it has no
   corpus to report on. A walk that gathered files past an unreadable subdirectory is the second, and
   it names what it could not read beside its own numbers. */
function walk(d, o = [], errs = []) {
  try {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, o, errs);
      else o.push({ p, size: st.size });
    }
  } catch (e) {
    errs.push({ dir: d, reason: (e && e.code) || (e && e.message) || 'unknown' });
  }
  return o;
}
/* THE LISTER IS THE POPULATION RULE, AND IT CARRIES A NAME ON PURPOSE. `snapshotEntries` publishes
   `rule: null` for an inline arrow (`corpus-scope.mjs:329`), which would state that nobody chose the
   rule this run applied. The unit is a FILE, not a night: `--dir` is a capture tree and not the
   `YYYY-MM-DD` root `snapshotNights` reads, so a night snapshot here would manufacture a population.
   🔴 IT MUST NOT SWALLOW AN UNREADABLE ROOT. `walk` catches every error, so a root nobody can open
   returns `[]`, and the snapshot would then publish `n: 0` — a MEASUREMENT of zero over a directory
   nothing read (§∅). The root's own readdir runs outside that catch, so the snapshot reports
   `ok: false` with the reason instead. */
function listDevicePpg(root) {
  readdirSync(root);
  const errs = [];
  const files = walk(root, [], errs);
  /* A ZERO HERE WOULD BE A MEASUREMENT OVER A TREE NOTHING READ. The throw is the channel
     `snapshotEntries` already owns: it publishes `ok: false` with this reason instead of `n: 0`. */
  if (!files.length && errs.length) throw new Error(`the walk under ${root} read no file and ${errs.length} directory(ies) refused it, first: ${errs[0].dir} (${errs[0].reason})`);
  return dedupeByIdentity(files.filter((f) => PPG_RE.test(f.p))).kept.map((f) => relative(root, f.p));
}

const snap = snapshotEntries(DIR, { list: listDevicePpg, unit: PPG_UNIT });
/* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. Reading a night of PPG takes long
   enough for a commit to land in this worktree, and Node loaded this module at the start. */
const commitOf = gitCommitOf(ROOT);

/* §3.4'S ARM, ASSEMBLED. Pure in `allEp`, so the selftest exercises the same function the corpus run
   prints. The negation is the GATE'S OWN DIRECTION: a LOW SQI is the warning, so the score ranked
   against the catastrophic label is the negated SQI and an AUC above 0.5 means the shipped channel
   points the right way. Ranking the un-negated score would publish 1 − AUC under the AUC's name. */
function sqiReport(eps) {
  const rows = (eps || []).filter((e) => e && Number.isFinite(e.rmBiasPct));
  const neg = (k) => (e) => (Number.isFinite(e[k]) ? -e[k] : Number.NaN);
  const mean = nightAucs(rows, CAT_BIAS_PCT, neg('sqiMean'));
  const clean = nightAucs(rows, CAT_BIAS_PCT, neg('sqiClean'));
  const A = mean.nights.map((x) => x.auc).filter(Number.isFinite);
  const C = clean.nights.map((x) => x.auc).filter(Number.isFinite);
  return {
    epochs: rows.length,
    scoredEpochs: rows.filter((e) => Number.isFinite(e.sqiMean)).length,
    mean,
    clean,
    A,
    C,
    above: A.filter((x) => x > 0.5).length,
    w: A.length ? wilcoxonSignedRank(A, 0.5) : null
  };
}

const sqiTally = (o) =>
  Object.entries(o)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => v + ' ' + k)
    .join(' · ') || 'none';

function sqiLines(R) {
  const band = (xs) => `median ${median(xs).toFixed(3)}  IQR ${quantile(xs, 0.25).toFixed(3)}–${quantile(xs, 0.75).toFixed(3)}`;
  const out = ["  per-epoch SQI (§3.4)      the node's own per-beat SQI against the |ΔrMSSD| > " + CAT_BIAS_PCT + ' % label, WITHIN nights'];
  if (!R.A.length) {
    out.push('                            no night carried both classes — nothing to discriminate, so no AUC');
  } else {
    out.push(`                            mean SQI          ${band(R.A)}   above 0.5 on ${R.above} of ${R.A.length} night(s)`);
    if (R.C.length) out.push(`                            clean-beat share  ${band(R.C)}   [the node's own ≥ ${SQI_CLEAN_CUT} cut, over ${R.C.length} night(s)]`);
    const w = R.w;
    if (w)
      out.push(
        `                            Wilcoxon signed-rank p = ${w.p == null ? '—' : fmtExactP(w.p)}   [${w.exact ? 'exact' : w.reason}, n = ${w.n}${w.nDropped ? `, ${w.nDropped} night(s) exactly at 0.5 dropped` : ''}, W+ = ${w.wPlus}, the null is AUC = 0.5]`
      );
    out.push(
      SQI_PUBLISHED
        ? `                            the paper's §3.4 figures, for comparison: median ${SQI_PUBLISHED.auc}, IQR ${SQI_PUBLISHED.iqr}, above chance on ${SQI_PUBLISHED.aboveChance} night(s), p = ${SQI_PUBLISHED.p}   [${DEVICE} — like-for-like]`
        : `                            no published §3.4 AUC for the ${DEVICE.toUpperCase()}: 0.763 is the VERITY ARMBAND figure and is NOT comparable, so this run makes no reproduction claim`
    );
  }
  out.push(`                            epochs scored     ${R.scoredEpochs} of ${R.epochs}   ·   without a score: ${sqiTally(sqiDrops)}`);
  out.push(`                            nights excluded   ${R.mean.excluded.length}${R.mean.excluded.length ? ': ' + R.mean.excluded.map((e) => e.night + ' (' + e.reason + ')').join(' · ') : ''}`);
  return out.join('\n');
}

/* THE ARM'S VERDICT, emitted only under `--sqi` so an unflagged run keeps today's exit code. The
   POPULATION IS NIGHTS, because §3.4's claim is a claim about evaluable nights — an epoch count here
   would report a different denominator from the one the median is taken over. */
function emitSqiVerdict(R) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  const med = R.A.length ? median(R.A) : null;
  const dev = med == null ? null : Math.abs(med - SQI_PUBLISHED_AUC);
  const status = sqiVerdictStatus(R.A.length, SQI_PUBLISHED_AUC, dev, SQI_MIN_NIGHTS, SQI_REPRO_BAND);
  const reason =
    status === 'NOT_RUN'
      ? 'no night carried both a catastrophic and a non-catastrophic epoch with an SQI score, so the channel was never ranked'
      : status === 'NOT_APPLICABLE'
        ? `no published §3.4 AUC exists for the ${DEVICE}, so the reproduction criterion does not bind and this verdict claims no reproduction: 0.763 is the Verity armband figure and is not comparable. Measured on its own terms over ${R.A.length} night(s): median within-night AUC ${med == null ? 'n/a' : med.toFixed(3)}, above chance on ${R.above} of ${R.A.length}`
        : status === 'UNDERPOWERED'
          ? `only ${R.A.length} night(s) carried both classes, under the pre-stated floor of ${SQI_MIN_NIGHTS} — below it the exact signed-rank test cannot reject at any conventional level`
          : status === 'FAIL'
            ? `the within-night median AUC reads ${med.toFixed(3)} against the published ${SQI_PUBLISHED_AUC}, a deviation of ${dev.toFixed(3)} outside the pre-stated ±${SQI_REPRO_BAND} band, so §3.4's carried figure does not reproduce on this corpus`
            : null;
  const v = Verdict.make({
    gate: 'ppi-jitter-sqi-epoch-auc',
    status,
    scope: 'internal',
    population: { checked: R.A.length, eligible: R.A.length + R.mean.excluded.length, excluded: R.mean.excluded.length },
    criterion: { name: 'median_within_night_auc_deviation_from_published', threshold: SQI_REPRO_BAND, unit: 'auc', direction: 'lte' },
    /* The contract decides this, through `sqiStatusCarriesResult` above — NOT_RUN examined nothing
       and NOT_APPLICABLE measured under no binding criterion, and both refusals were found by
       running the arm, not by reading the spec. */
    result: !sqiStatusCarriesResult(status)
      ? null
      : {
          medianAuc: med,
          publishedAuc: SQI_PUBLISHED_AUC,
          deviation: dev,
          iqr: R.A.length ? [+quantile(R.A, 0.25).toFixed(4), +quantile(R.A, 0.75).toFixed(4)] : null,
          nightsAboveChance: R.above,
          nights: R.A.length,
          medianAucCleanShare: R.C.length ? +median(R.C).toFixed(4) : null,
          /* THE UNROUNDED DOUBLE, because rounding is what manufactured the zero; `wilcoxonPText`
             is the form a reader quotes, from the one formatter the printed line uses. */
          wilcoxonP: R.w && R.w.p != null ? R.w.p : null,
          wilcoxonPText: R.w && R.w.p != null ? fmtExactP(R.w.p) : null,
          wilcoxonExact: !!(R.w && R.w.exact),
          wilcoxonN: R.w ? R.w.n : null,
          epochsScored: R.scoredEpochs,
          epochsOffered: R.epochs,
          epochsWithoutScore: { ...sqiDrops },
          nightsExcluded: R.mean.excluded,
          device: DEVICE
        },
    /* Evidence follows the device as well: a finger run must not cite a wrist paper as the thing it
       examined. */
    evidence: SQI_PUBLISHED ? ['tools/ppi-jitter-vs-ecg.mjs', SQI_PUBLISHED.paper, 'papers/ppg-quality-gate-pooling.html'] : ['tools/ppi-jitter-vs-ecg.mjs'],
    reason,
    producedBy: { tool: 'tools/ppi-jitter-vs-ecg.mjs', commit: commitOf.commit, commitReason: commitOf.commit ? null : commitOf.reason }
  });
  attachInputTree(v);
  const bad = Verdict.validate(v);
  if (bad && bad.ok === false) {
    console.error('the SQI verdict does not validate: ' + JSON.stringify(bad.errors || bad));
    process.exit(2);
  }
  console.log('\n' + JSON.stringify(v));
  process.exit(status === 'NOT_RUN' || status === 'UNDERPOWERED' ? 2 : 0);
}
/* ════════════════════════ §POOLING — TABLE 1, BOTH ANALYSES, ONE POPULATION ════════════════════════
 * `papers/ppg-quality-gate-pooling.html` Table 1 scores three gates against the same
 * |ΔrMSSD| > 25 % label over the same epochs, once POOLED and once WITHIN nights, and its headline
 * claim is that THE ORDER REVERSES. The pooled column ranks beat coverage best and the shipped SQI
 * worst; the night-clustered column ranks them the other way about.
 *
 * SO THE REVERSAL IS THE CRITERION, and the six AUC cells are the measurement under it. Pre-stating
 * a band around a p of 7e-23 would state a criterion no corpus can satisfy twice, so the p values
 * ride beside the cells and decide nothing.
 *
 * ONE POPULATION, THREE GATES. Every gate reads the same rows, so a gate that scored fewer epochs is
 * visible as its own `scored` count rather than as a quietly different denominator.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/* 🔴 DEVICE-KEYED, for the reason §3.4's arm carries in its own block: Table 1 was measured on the
   Verity + H10 corpus, so for any other device the reproduction criterion DOES NOT BIND and this arm
   reports its measurement under NOT_APPLICABLE. A label travels with the number it labels. */

/* THE ORDER A COLUMN PUTS THE GATES IN, best first. Ties keep the declared order, so a reversal is
   never read off two gates that scored the same. */
function poolOrder(byKey) {
  return POOL_GATES.map((g) => g.key)
    .filter((k) => Number.isFinite(byKey[k]))
    .sort((a, b) => byKey[b] - byKey[a]);
}

function poolingReport(eps) {
  const rows = (eps || []).filter((e) => e && Number.isFinite(e.rmBiasPct));
  const neg = (k) => (e) => (Number.isFinite(e[k]) ? -e[k] : Number.NaN);
  const gates = {};
  for (const g of POOL_GATES) {
    const pick = neg(g.field);
    const scored = rows.filter((r) => Number.isFinite(pick(r)));
    const pos = scored.filter((r) => Math.abs(r.rmBiasPct) > CAT_BIAS_PCT).map(pick);
    const nonCat = scored.filter((r) => Math.abs(r.rmBiasPct) <= CAT_BIAS_PCT).map(pick);
    const pooled = mannWhitneyU(pos, nonCat);
    const nights = nightAucs(rows, CAT_BIAS_PCT, pick);
    const A = nights.nights.map((n) => n.auc).filter(Number.isFinite);
    gates[g.key] = {
      key: g.key,
      label: g.label,
      scored: scored.length,
      nCat: pos.length,
      nNonCat: nonCat.length,
      pooled,
      nights,
      A,
      above: A.filter((x) => x > 0.5).length,
      clusteredAuc: A.length ? median(A) : null,
      w: A.length ? wilcoxonSignedRank(A, 0.5) : null
    };
  }
  const pooledBy = {},
    clusteredBy = {};
  for (const g of POOL_GATES) {
    pooledBy[g.key] = gates[g.key].pooled ? gates[g.key].pooled.auc : Number.NaN;
    clusteredBy[g.key] = gates[g.key].clusteredAuc == null ? Number.NaN : gates[g.key].clusteredAuc;
  }
  const pooledOrder = poolOrder(pooledBy),
    clusteredOrder = poolOrder(clusteredBy);
  /* THE REVERSAL, stated exactly: the two orders are the reverse of one another over the gates both
     columns ranked. A partial run that ranked two gates can still show it, and one that ranked fewer
     than two cannot show anything, which the null below says rather than guesses. */
  const common = pooledOrder.filter((k) => clusteredOrder.includes(k));
  const reversed =
    common.length < 2
      ? null
      : common.join('>') ===
        clusteredOrder
          .filter((k) => common.includes(k))
          .slice()
          .reverse()
          .join('>');
  return {
    epochs: rows.length,
    gates,
    pooledOrder,
    clusteredOrder,
    reversed,
    nightsEvaluable: Math.max(...POOL_GATES.map((g) => gates[g.key].A.length), 0)
  };
}
function poolingLines(R) {
  const cell = (x, d = 3) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d));
  const out = [`  Table 1 (§pooling)        three gates, one label (|ΔrMSSD| > ${CAT_BIAS_PCT} %), POOLED and WITHIN ${UNIT_WORD}`];
  out.push('                            gate                pooled AUC   pooled p      clustered AUC (median, IQR)    above 0.5   clustered p');
  for (const g of POOL_GATES) {
    const G = R.gates[g.key];
    const iqr = G.A.length ? `${cell(quantile(G.A, 0.25))}–${cell(quantile(G.A, 0.75))}` : '—';
    const wp = G.w && G.w.p != null ? fmtExactP(G.w.p) : '—';
    const pp = G.pooled && G.pooled.p != null ? fmtExactP(G.pooled.p) : '—';
    out.push(
      `                            ${g.label.padEnd(20)}${cell(G.pooled ? G.pooled.auc : null).padEnd(13)}${String(pp).padEnd(14)}${cell(G.clusteredAuc).padEnd(8)}[${iqr}]`.padEnd(133) +
        `${G.above} of ${G.A.length}`.padEnd(12) +
        wp
    );
  }
  /* THE CLAIM, PRINTED AS A CLAIM. The orders are what the paper's headline says reverses, so a reader
     sees both orders rather than inferring them from six numbers. */
  out.push(`                            pooled order      ${R.pooledOrder.join(' > ') || '—'}`);
  out.push(`                            clustered order   ${R.clusteredOrder.join(' > ') || '—'}`);
  out.push(`                            the order reverses: ${R.reversed == null ? 'UNDECIDED — fewer than two gates ranked in both columns' : R.reversed ? 'YES' : 'NO'}`);
  out.push(
    POOL_PUBLISHED
      ? `                            the paper's own cells: ${POOL_GATES.map((g) => `${g.key} ${POOL_PUBLISHED.gates[g.key].pooledAuc}/${POOL_PUBLISHED.gates[g.key].clusteredAuc}`).join(' · ')}   [pooled/clustered, over ${POOL_PUBLISHED.epochs} epochs and ${POOL_PUBLISHED.nights} nights]`
      : `                            no published Table 1 for the ${DEVICE.toUpperCase()}: the cells are VERITY figures, so this run makes no reproduction claim`
  );
  out.push(`                            epochs offered    ${R.epochs}   ·   LED unscored: ${sqiTally(ledDrops)}   ·   coverage unscored: ${sqiTally(covDrops)}`);
  if (agreeMisaligned.length) out.push(`                            MISALIGNED agreement array, session excluded: ${agreeMisaligned.join(' · ')}`);
  return out.join('\n');
}

/* THE ARM'S VERDICT. The CRITERION IS THE PAPER'S OWN CLAIM — that the order reverses — and the six
   AUC cells are measured under it. A p value never enters the criterion: a band around 7e-23 would
   be a band no corpus can land on twice. */
function poolingVerdictStatus(R) {
  if (!POOL_PUBLISHED) return 'NOT_APPLICABLE';
  if (!R.epochs) return 'NOT_RUN';
  if (R.reversed == null || R.nightsEvaluable < SQI_MIN_NIGHTS) return 'UNDERPOWERED';
  const dev = poolingDeviations(R);
  if (!dev.length) return 'UNDERPOWERED';
  const worst = Math.max(...dev.map((d) => d.dev));
  if (!R.reversed) return 'FAIL';
  return worst <= POOL_REPRO_BAND ? 'PASS' : 'SHORTFALL';
}

/* EVERY CELL THE RUN CAN COMPARE, and a cell the run could not measure is ABSENT rather than scored
   as a deviation of nought. */
function poolingDeviations(R) {
  if (!POOL_PUBLISHED) return [];
  const out = [];
  for (const g of POOL_GATES) {
    const G = R.gates[g.key],
      pub = POOL_PUBLISHED.gates[g.key];
    if (G.pooled && Number.isFinite(G.pooled.auc)) out.push({ cell: g.key + '.pooled', got: G.pooled.auc, published: pub.pooledAuc, dev: Math.abs(G.pooled.auc - pub.pooledAuc) });
    if (Number.isFinite(G.clusteredAuc)) out.push({ cell: g.key + '.clustered', got: G.clusteredAuc, published: pub.clusteredAuc, dev: Math.abs(G.clusteredAuc - pub.clusteredAuc) });
  }
  return out;
}

/* THE RESULT, BUILT ONLY WHERE A RESULT MAY EXIST. The contract decides that, not this arm — and
   the real corpus found the arm deciding it wrongly. The first two-night run reached NOT_RUN, the
   emitter attached a result anyway, and `Verdict.validate` refused the object: "NOT_RUN must carry
   result: null". A measurement cannot ride a status that says nothing was examined. §3.4 routes its
   result through the same helper; this arm did not, and no selftest leg could see it because the
   emitter exits the process. So the build is pure and the refusal comes first. */
function poolingResultOf(R, status, dev, worst) {
  if (!sqiStatusCarriesResult(status)) return null;
  return {
    orderReverses: R.reversed,
    pooledOrder: R.pooledOrder,
    clusteredOrder: R.clusteredOrder,
    nightsEvaluable: R.nightsEvaluable,
    worstCell: worst,
    cells: dev,
    gates: POOL_GATES.map((g) => ({
      gate: g.key,
      scored: R.gates[g.key].scored,
      nCatastrophic: R.gates[g.key].nCat,
      pooledAuc: R.gates[g.key].pooled ? R.gates[g.key].pooled.auc : null,
      pooledP: R.gates[g.key].pooled ? R.gates[g.key].pooled.p : null,
      pooledMethod: R.gates[g.key].pooled ? R.gates[g.key].pooled.method || R.gates[g.key].pooled.reason : null,
      clusteredAuc: R.gates[g.key].clusteredAuc,
      nightsAboveChance: R.gates[g.key].above,
      nights: R.gates[g.key].A.length,
      clusteredP: R.gates[g.key].w ? R.gates[g.key].w.p : null,
      nightsExcluded: R.gates[g.key].nights.excluded
    })),
    ledUnscored: { ...ledDrops },
    coverageUnscored: { ...covDrops },
    sessionsWithMisalignedAgreement: agreeMisaligned.slice(),
    device: DEVICE
  };
}
function emitPoolingVerdict(R) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  const status = poolingVerdictStatus(R);
  const dev = poolingDeviations(R);
  const worst = dev.length ? dev.reduce((a, b) => (b.dev > a.dev ? b : a)) : null;
  /* THE POPULATION IS EPOCHS, because the pooled half's denominator is epochs and `checked` must be
     the thing the criterion ranked. A gate that scored fewer is visible as its own count below. */
  const checked = Math.min(...POOL_GATES.map((g) => R.gates[g.key].scored));
  const reason =
    status === 'NOT_APPLICABLE'
      ? `Table 1 was measured on the Verity armband corpus and no Table 1 exists for the ${DEVICE.toUpperCase()}, so the reproduction criterion does not bind; the measurement is reported beside it`
      : status === 'NOT_RUN'
        ? 'no epoch carried a per-epoch rMSSD bias, so no gate was ever ranked'
        : status === 'UNDERPOWERED'
          ? `${R.nightsEvaluable} evaluable night(s) and ${R.reversed == null ? 'fewer than two gates ranked in both columns' : 'the floor is ' + SQI_MIN_NIGHTS}, so this run could not decide the reversal`
          : status === 'FAIL'
            ? `the order does NOT reverse here: pooled ${R.pooledOrder.join('>')} against clustered ${R.clusteredOrder.join('>')}`
            : status === 'SHORTFALL'
              ? `the order reverses as published, and the worst cell misses its published value by ${worst.dev.toFixed(3)} (${worst.cell}: ${worst.got.toFixed(3)} against ${worst.published})`
              : null;
  const v = Verdict.make({
    gate: 'pooling-paper-table1',
    status,
    population: { checked, eligible: R.epochs, excluded: R.epochs - checked },
    criterion: { name: 'table1_order_reversal_with_six_auc_cells_in_band', threshold: POOL_REPRO_BAND, unit: 'auc', direction: 'lte' },
    result: poolingResultOf(R, status, dev, worst),
    evidence: POOL_PUBLISHED ? ['tools/ppi-jitter-vs-ecg.mjs', POOL_PUBLISHED.paper] : ['tools/ppi-jitter-vs-ecg.mjs'],
    reason,
    producedBy: { tool: 'tools/ppi-jitter-vs-ecg.mjs', commit: commitOf.commit, commitReason: commitOf.commit ? null : commitOf.reason }
  });
  attachInputTree(v);
  const bad = Verdict.validate(v);
  if (bad && bad.ok === false) {
    console.error('the pooling verdict does not validate: ' + JSON.stringify(bad.errors || bad));
    process.exit(2);
  }
  console.log('\n' + JSON.stringify(v));
  process.exit(status === 'NOT_RUN' || status === 'UNDERPOWERED' ? 2 : 0);
}

/* ══════════════════════ §RETENTION — TABLE 2, GATES APPLIED WITHIN NIGHTS ══════════════════
 * `papers/ppg-quality-gate-pooling.html` Table 2 applies each gate WITHIN each night at a retention
 * percentile, pools what survives, and reads the median and the p90 of the absolute rMSSD error.
 *
 * WITHIN EACH NIGHT, NEVER POOLED, because a pooled percentile discards whole nights rather than
 * each night's own worst epochs — which is the confound the companion arm exists to show.
 *
 * THE CRITERION IS THE PAPER'S BEHAVIOURAL CLAIM, not its cells. A band around 4.43 % would be a
 * band around a number that moves with the epoch grid, and this tool's grid is not the paper's. So
 * the criterion is §3.3 as written — the shipped SQI improves both statistics as it retains less,
 * and beat coverage makes the median worse — and the cells report beside it.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/* THE EPOCHS ONE GATE KEEPS IN ONE NIGHT, best score first. The score is read FORWARD here, not
   negated as the ranking arm reads it, because a gate retains its BEST epochs.
   ∅ — an epoch the gate did not score is absent: it is neither retained nor discarded, and the
   night's kept count reads over the scored epochs only, so one gate cannot borrow another's
   denominator. The kept count is round(scored × pct/100), at least one epoch, and a tie at the
   boundary keeps the earlier epoch, so one population always gives one answer. */
export function retainWithinNight(rows, pick, pct) {
  const scored = (rows || []).filter((r) => r && Number.isFinite(r.rmBiasPct) && Number.isFinite(pick(r)));
  if (!scored.length) return [];
  const keep = Math.max(1, Math.round((scored.length * pct) / 100));
  return scored
    .map((r, i) => ({ r, i, s: pick(r) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, keep)
    .map((x) => x.r);
}

/* ONE CELL OF TABLE 2. ∅ — an empty retention has NO cell, never a 0 %. */
export function retentionCell(rows) {
  const e = (rows || []).map((r) => Math.abs(r.rmBiasPct)).filter(Number.isFinite);
  if (!e.length) return null;
  return { n: e.length, median: median(e), p90: quantile(e, 0.9) };
}

export function retentionReport(eps) {
  const rows = (eps || []).filter((e) => e && Number.isFinite(e.rmBiasPct));
  const byNight = new Map();
  for (const r of rows) {
    if (!byNight.has(r.night)) byNight.set(r.night, []);
    byNight.get(r.night).push(r);
  }
  const ungated = retentionCell(rows);
  const gates = {};
  for (const g of POOL_GATES) {
    const pick = (r) => (Number.isFinite(r[g.field]) ? r[g.field] : Number.NaN);
    const scored = rows.filter((r) => Number.isFinite(pick(r)));
    const cells = {};
    for (const pct of T2_RETENTIONS) {
      const kept = [];
      for (const [, rs] of byNight) for (const r of retainWithinNight(rs, pick, pct)) kept.push(r);
      const c = retentionCell(kept);
      cells[pct] = { n: c ? c.n : 0, median: c ? c.median : null, p90: c ? c.p90 : null, scored: scored.length };
    }
    /* MONOTONE means "never worse as it retains less", read against the ungated row first and then
       against the cell before it. A cell this run could not fill breaks the chain, so the answer is
       `null` — UNDECIDED — rather than a pass granted by absence. */
    const chain = T2_RETENTIONS.map((p) => cells[p]);
    const mono = (key) => (ungated == null || chain.some((c) => c[key] == null) ? null : chain.every((c, i) => c[key] <= (i ? chain[i - 1][key] : ungated[key]) + T2_EPS));
    const harms = ungated == null || chain.every((c) => c.median == null) ? null : chain.some((c) => c.median != null && c.median > ungated.median + T2_EPS);
    gates[g.key] = { key: g.key, label: g.label, scored: scored.length, cells, monoMedian: mono('median'), monoP90: mono('p90'), harmsMedian: harms };
  }
  /* THE CLAIM, LEG BY LEG. Each violation names the gate and the statistic, because "the claim
     failed" over three legs tells a reader nothing about which one. */
  const M = gates[T2_MONOTONIC_GATE],
    H = gates[T2_HARMFUL_GATE];
  const violations = [];
  if (M.monoMedian === false) violations.push(`${T2_MONOTONIC_GATE}: the median does not improve as the gate retains less`);
  if (M.monoP90 === false) violations.push(`${T2_MONOTONIC_GATE}: the p90 does not improve as the gate retains less`);
  if (H.harmsMedian === false) violations.push(`${T2_HARMFUL_GATE}: the median never gets worse, so the published harm does not reproduce`);
  const undecided = [M.monoMedian, M.monoP90, H.harmsMedian].some((x) => x == null);
  return { epochs: rows.length, nights: byNight.size, ungated, gates, violations, undecided };
}

/* THE STATUS, PURE AND SEPARATE FROM THE EMITTER, in the order the ranking arm's uses: nothing
   examined outranks everything, then an absent reference (a statement about the REFERENCE, not about
   power), then power, and only then the claim. */
export function retentionVerdictStatus(R, published, minNights) {
  if (!R || !R.epochs || R.ungated == null) return 'NOT_RUN';
  if (!published) return 'NOT_APPLICABLE';
  if (R.undecided || R.nights < minNights) return 'UNDERPOWERED';
  return R.violations.length ? 'FAIL' : 'PASS';
}

function retentionLines(R) {
  const num = (x, d = 2) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d));
  const pc = (x) => (x == null || !Number.isFinite(x) ? '—' : num(x) + ' %');
  const yn = (x) => (x == null ? 'UNDECIDED — a cell this run could not fill' : x ? 'YES' : 'NO');
  /* THE TITLE GOES THROUGH push, NOT THE ARRAY LITERAL. The unit-claim scanner in
     `tests/dex-tests.js` reads print CALLS only, so a label written into an array initialiser is
     invisible to it — which is the quiet label that rule exists to stop. The scanner reads this file
     as text, so this note names no print call and writes no unit word: either would read as one. */
  const out = [];
  out.push('  Table 2 (§retention)      three gates applied WITHIN each night, each keeping its own best-scoring epochs');
  out.push('                            gate                retention   kept epochs   median |ΔrMSSD|   p90 |ΔrMSSD|');
  out.push(
    `                            ${'none'.padEnd(20)}${'100 %'.padEnd(12)}${String(R.ungated ? R.ungated.n : 0).padEnd(14)}${pc(R.ungated ? R.ungated.median : null).padEnd(18)}${pc(R.ungated ? R.ungated.p90 : null)}`
  );
  for (const g of POOL_GATES) {
    const G = R.gates[g.key];
    for (const pct of T2_RETENTIONS) {
      const c = G.cells[pct];
      out.push(`                            ${(pct === T2_RETENTIONS[0] ? g.label : '').padEnd(20)}${`${pct} %`.padEnd(12)}${String(c.n).padEnd(14)}${pc(c.median).padEnd(18)}${pc(c.p90)}`);
    }
  }
  out.push(`                            §3.3: ${T2_MONOTONIC_GATE} improves the median ${yn(R.gates[T2_MONOTONIC_GATE].monoMedian)}   ·   and the p90 ${yn(R.gates[T2_MONOTONIC_GATE].monoP90)}`);
  out.push(`                            §3.3: ${T2_HARMFUL_GATE} makes the median worse ${yn(R.gates[T2_HARMFUL_GATE].harmsMedian)}`);
  for (const v of R.violations) out.push(`                            ✗ ${v}`);
  out.push(
    T2_PUBLISHED
      ? `                            the paper's own cells: ungated ${T2_PUBLISHED.ungated.median}/${T2_PUBLISHED.ungated.p90} · ${POOL_GATES.map((g) => `${g.key} 70 % ${T2_PUBLISHED.gates[g.key][70].median}/${T2_PUBLISHED.gates[g.key][70].p90}`).join(' · ')}   [median/p90, over ${T2_PUBLISHED.epochs} epochs and ${T2_PUBLISHED.nights} nights]`
      : `                            no published Table 2 for the ${DEVICE.toUpperCase()}: the cells are VERITY figures, so this run makes no reproduction claim`
  );
  return out.join('\n');
}

function emitRetentionVerdict(R) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  const status = retentionVerdictStatus(R, T2_PUBLISHED, SQI_MIN_NIGHTS);
  /* THE POPULATION IS EPOCHS, as the ranking arm's is, and `checked` is the smallest number of
     epochs any gate could score: that is what every leg of the claim actually ran over. */
  const checked = Math.min(...POOL_GATES.map((g) => R.gates[g.key].scored));
  const cellsOf = (k) => ({
    label: R.gates[k].label,
    scored: R.gates[k].scored,
    cells: T2_RETENTIONS.map((p) => ({ retentionPct: p, ...R.gates[k].cells[p] })),
    monoMedian: R.gates[k].monoMedian,
    monoP90: R.gates[k].monoP90,
    harmsMedian: R.gates[k].harmsMedian
  });
  const reason =
    status === 'NOT_APPLICABLE'
      ? `Table 2 was measured on the Verity armband corpus and no Table 2 exists for the ${DEVICE.toUpperCase()}, so the reproduction criterion does not bind; the measurement is reported beside it`
      : status === 'NOT_RUN'
        ? 'no epoch carried a per-epoch rMSSD bias, so no gate ever retained anything'
        : status === 'UNDERPOWERED'
          ? `${R.nights} night(s) against a floor of ${SQI_MIN_NIGHTS}${R.undecided ? ' and at least one leg of the claim is UNDECIDED' : ''}, so this run could not decide §3.3`
          : status === 'FAIL'
            ? `§3.3 does not reproduce here: ${R.violations.join('; ')}`
            : null;
  const v = Verdict.make({
    gate: 'pooling-paper-table2',
    status,
    population: { checked, eligible: R.epochs, excluded: R.epochs - checked },
    criterion: { name: 'table2_sqi_improves_both_statistics_and_coverage_harms_the_median', threshold: 0, unit: 'violations', direction: 'lte' },
    result:
      status === 'NOT_RUN' || status === 'NOT_APPLICABLE'
        ? null
        : {
            nights: R.nights,
            retentions: T2_RETENTIONS,
            ungated: R.ungated,
            violations: R.violations,
            gates: Object.fromEntries(POOL_GATES.map((g) => [g.key, cellsOf(g.key)])),
            published: T2_PUBLISHED ? T2_PUBLISHED.gates : null
          },
    evidence: T2_PUBLISHED ? ['tools/ppi-jitter-vs-ecg.mjs', T2_PUBLISHED.paper] : ['tools/ppi-jitter-vs-ecg.mjs'],
    reason,
    producedBy: { tool: 'tools/ppi-jitter-vs-ecg.mjs', commit: commitOf.commit, commitReason: commitOf.commit ? null : commitOf.reason }
  });
  attachInputTree(v);
  const bad = Verdict.validate(v);
  if (bad && bad.ok === false) {
    console.error('the retention verdict does not validate: ' + JSON.stringify(bad.errors || bad));
    process.exit(2);
  }
  console.log('\n' + JSON.stringify(v));
  process.exit(status === 'NOT_RUN' || status === 'UNDERPOWERED' ? 2 : 0);
}

/* ── THE CAP IS NAMED FOR NIGHTS, SO IT SELECTS NIGHTS ────────────────────────────────────────────
   Row 2026-11-04-max-nights-caps-the-largest-files-not-the-nights. The cap, the 12 h night shift and
   the head probe now live in `corpus-scope-core.mjs`, which carries the measurements that chose each
   rule, because three more tools cut files under this flag and a fourth copy of the rule would be a
   fourth chance to disagree with it (row 2026-11-05-three-more-max-nights-caps-still-cut-files).

   WHAT STAYS HERE IS THE PART THAT IS THIS TOOL'S: the parser the head is read through, and the
   untallied sidecar reader beside it. `runsOf` at :197 is the TALLIED reader and is deliberately not
   used — the tally describes the streams this tool scored, and a candidate the cap drops is not one
   of them. */
const headNightKey = headNightKeyWith({
  parse: (t, o) => {
    const rt = o && o.runsText;
    return rt ? P.parsePPG(t, { runsText: rt }) : P.parsePPG(t);
  },
  runsOf: (path) => readRunsSidecar(path, 'PPG').runsText
});

const _walkErrs = [];
const all = walk(DIR, [], _walkErrs);
const _ppgMatched = all.filter((f) => PPG_RE.test(f.p));
/* THE SAME RECORDING IS OFFERED TWICE (row 2026-11-04-a-per-file-corpus-walk-has-no-capture-identity-rule):
   two capture trees under one uploads root hold the same captures as separate files on separate
   shares, so a per-file pool gave half the corpus double weight. The rule is the shared one. */
const _ppgOffer = dedupeByIdentity(_ppgMatched);
const _cap = capByNights(_ppgOffer.kept, MAX_NIGHTS, headNightKey);
const fingerFiles = _cap.kept;
/* PRINT THE DENOMINATOR. A pattern that matches nothing and a corpus that holds nothing produce the
   same silence, and only one of them is a fact about the data. Stating files-walked beside
   files-matched makes a naming mismatch visible in the output instead of leaving it to be inferred
   from an empty table. */
const _ecgMatched = all.filter((f) => /H10.*_ECG\.txt$/i.test(f.p));
const _ecgOffer = dedupeByIdentity(_ecgMatched);
console.log(`corpus: ${all.length} file(s) walked · ${_ppgOffer.kept.length} matched ${DEVICE} PPG · ${_ecgOffer.kept.length} paired H10 ECG`);
INPUT_TREE = { dir: DIR, filesWalked: all.length, matchedPpg: _ppgOffer.kept.length, pairedEcg: _ecgOffer.kept.length, device: DEVICE };
if (_ppgOffer.dropped.length || _ecgOffer.dropped.length)
  console.log(
    `  identity rule (basename, byte size): dropped ${_ppgOffer.dropped.length} duplicate PPG path(s) and ${_ecgOffer.dropped.length} duplicate ECG path(s); the lexicographically first path wins`
  );
if (_ppgOffer.conflicts.length) console.log(`  ∅ ${_ppgOffer.conflicts.length} basename(s) offered at DIFFERENT sizes, kept as separate recordings: ${_ppgOffer.conflicts.slice(0, 6).join(' · ')}`);
/* REDUCED COVERAGE ANNOTATES (§∅). A walk that gathered files past an unreadable subdirectory still
   describes a corpus, and the directories it could not read go out by name rather than as a count. */
if (_walkErrs.length && all.length)
  console.log(
    `  ∅ ${_walkErrs.length} directory(ies) the walk could not read, by name: ${_walkErrs
      .slice(0, 4)
      .map((e) => `${e.dir} (${e.reason})`)
      .join(' · ')}${_walkErrs.length > 4 ? ` · … (+${_walkErrs.length - 4})` : ''}`
  );
if (!_ppgMatched.length) {
  /* A DISCONTINUITY REFUSES, AND IT REFUSES UNDER ITS OWN REASON. A walk that read nothing has not
     examined the pattern at all, so the vendor-naming message below would misattribute an I/O
     failure to the spelling of a filename (row 2026-11-04-a-stalled-corpus-walk-blames-the-vendor-naming). */
  if (!all.length) {
    console.error(`\n⊘ THE WALK READ NOTHING under ${DIR}.`);
    if (_walkErrs.length) {
      console.error(`  ${_walkErrs.length} directory(ies) refused the walk, first: ${_walkErrs[0].dir} (${_walkErrs[0].reason}).`);
      console.error('  This is a statement about the STORAGE, not about the pattern or the corpus.');
    } else {
      console.error('  The root is readable and holds no file at all, so no pattern could have matched.');
    }
    console.error('  Nothing here says whether the corpus holds a matching capture. Re-run once the root reads.');
    process.exit(2);
  }
  console.error(`\n⊘ NO ${DEVICE.toUpperCase()} PPG FILE MATCHED under ${DIR}.`);
  console.error(`  The walk read ${all.length} file(s), so this IS a statement about the PATTERN. Check the vendor naming:`);
  console.error('  the Verity is `Polar_VeritySense_*` from the capture host and `Polar_Sense_*` from');
  console.error('  Polar Sensor Logger — the same armband, two spellings.');
  process.exit(2);
}
const ecgs = _ecgOffer.kept;

/* THE §3 TABLE BELONGS TO THE PER-EPOCH ARM. A --fiducial run prints its own table and would
   otherwise leave this header standing over no rows. */
if (!FIDUCIAL) {
  console.log('O2RING-FINGER-HRV-VALIDATION §3 — PPI-jitter sd vs paired H10 ECG (per-epoch alignment)');
  console.log('device: ' + (DEVICE === 'verity' ? 'Polar Verity Sense (WRIST — the deep-dive reference leg)' : "Wellue O2Ring (FINGER — this brief's subject)") + '\n');
  console.log(`${(MERGE ? 'night' : 'file').padEnd(45)}eps  jitter_sd  match%  ratio  refBpm  drop   lag_ms   RMSSD_f  RMSSD_e  bias%   sdnnRob%`);
}

/* Build the UNITS to score. Merged: one unit per NIGHT, its beat train the union of every session's
   beats on the shared absolute (floating) clock. Unmerged: one unit per file, the legacy behaviour.
   Each session is parsed and analysed INDEPENDENTLY — detection stays per-recording, which is correct,
   since a fragment boundary is real time in which no signal arrived. Only the resulting beat TIMES are
   pooled, and an interval spanning a boundary is dropped downstream by ppiJitterMs' own 300-2000 ms
   window rather than being bridged (the same discipline ppgdex-dsp applies to a gap). */
function buildUnits(files) {
  const parsed = [];
  for (const f of files) {
    try {
      const txt = readFileSync(f.p, 'utf8');
      const runsText = runsOf(f.p, 'PPG');
      const rec = runsText ? PFIN.parsePPG(txt, { runsText }) : PFIN.parsePPG(txt);
      if (rec.t0Ms == null) continue;
      const res = PFIN.analyze(rec);
      if (!res || !res.beatTimes) continue;
      if (POOLING && res.consAgree && res.consAgree.length !== res.beatTimes.length) {
        agreeMisaligned.push(f.p.split('/').pop());
        continue;
      }
      parsed.push({ f, rec, res, beats: (res.footSec || []).map((x) => rec.t0Ms + x * 1000), sess: fingerSession(rec, res) });
    } catch (_e) {}
  }
  if (!MERGE) {
    return parsed.map((u) => ({
      name: u.f.p.split('/').pop(),
      t0: u.rec.t0Ms,
      t1: u.rec.t0Ms + (u.rec.durSec || 0) * 1000,
      beats: u.beats,
      res: u.res,
      repSpan: [u.rec.t0Ms, u.rec.t0Ms + u.rec.durSec * 1000],
      /* The SLEEP test reads these, and it reads a null end as unknown rather than as a zero-length
         session, so the `|| 0` above cannot quietly turn an unmeasured duration into no coverage. */
      spans: [[u.rec.t0Ms, Number.isFinite(u.rec.durSec) ? u.rec.t0Ms + u.rec.durSec * 1000 : null]],
      sessions: [u.sess],
      nSess: 1
    }));
  }
  const byNight = new Map();
  for (const u of parsed) {
    const k = nightKeyOf(u.rec.t0Ms);
    if (!byNight.has(k)) byNight.set(k, []);
    byNight.get(k).push(u);
  }
  const out = [];
  for (const [k, us] of byNight) {
    const beats = [];
    for (const u of us) beats.push(...u.beats);
    beats.sort((a, b) => a - b);
    // representative analyse result = the LARGEST session, used only for the per-node HRV columns
    // (RMSSD / sdnnRobust / cvhrIndex live inside analyze() and cannot be recomputed from beat times
    // without exporting cvhrFromNN/detectCVHR — see the follow-up note in the brief).
    const rep = us.slice().sort((a, b) => b.f.size - a.f.size)[0];
    out.push({
      name: k + ' (' + us.length + ' sess)',
      t0: Math.min(...us.map((u) => u.rec.t0Ms)),
      t1: Math.max(...us.map((u) => u.rec.t0Ms + (u.rec.durSec || 0) * 1000)),
      beats,
      res: rep.res,
      /* EVERY session's per-epoch series, not the representative's. The beat TRAIN above is merged
         because beat times are comparable across sessions; an interval series is not, so the per-epoch
         arm keeps them separate and refuses any window that is not inside exactly one of them. */
      sessions: us.map((u) => u.sess),
      // one [t0, t1] per session for the sleep test; a null end is an unmeasured duration (∅)
      spans: us.map((u) => [u.rec.t0Ms, Number.isFinite(u.rec.durSec) ? u.rec.t0Ms + u.rec.durSec * 1000 : null]),
      nSess: us.length,
      repSpan: [rep.rec.t0Ms, rep.rec.t0Ms + rep.rec.durSec * 1000],
      repName: rep.f.p.split('/').pop()
    });
  }
  return out.sort((a, b) => b.beats.length - a.beats.length);
}

/* MERGED ECG NIGHTS, built ONCE. Two things were wrong with searching the raw file list inside the
   finger loop. Correctness: a merged finger train was paired against a SINGLE best-overlapping ECG
   file, so finger beats outside that one file's window had nothing to match and the rate collapsed on
   fragmented nights (80.6 % on 2026-07-24's 45 sessions, 65.2 % on 07-31's 8) — the jitter median then
   read worse under merge purely as an artifact of the asymmetry. Cost: the search re-parsed EVERY ECG
   file for EVERY candidate night, so a 400-file run did ~400x419 parses and took hours.
   Both go away by grouping the reference the same way the finger side is grouped. int16 is dropped
   after refinement — only beat TIMES are retained, so holding every night at once stays cheap. */
function buildEcgNights(files) {
  const parsed = [];
  for (const e of files) {
    try {
      const eTxt = readFileSync(e.p, 'utf8');
      const runsText = runsOf(e.p, 'ECG');
      const er = runsText ? E.parseECG(eTxt, { runsText }) : E.parseECG(eTxt);
      if (er.t0Ms == null) continue;
      const eres = E.analyze(er);
      if (!eres || !eres.peaks) continue;
      const bp = E.bandpass(er.int16, er.fs);
      /* The R-peak times come from the one shared function, and the axis stays `linear`, which is
     byte-identical to the private index form this tool held. The module reserves each
     tool's DEFAULT for an owner and PAT-program decision, because a flip moves every number that
     tool published, and the deep-dive brief quotes these. So the route lands and the flip waits for
     that word, with the axis now requestable through the one copy. */
      parsed.push({
        e,
        t0: er.t0Ms,
        t1: er.t0Ms + (er.durSec || 0) * 1000,
        durMs: (er.durSec || 0) * 1000,
        /* AXIS, DECLARED 2026-11-25 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
           Both call sites below pin the axis, and this tool offers no `--ecg-axis` front door.
           The axis is `linear`, pinned here, so a flip of the program default leaves every number
              this tool published where it is. */
        beats: Array.from(rPeakTimesOnAxis(er, Float64Array.from(refinePeaks(bp, eres.peaks)), { axis: 'linear' })),
        beatsRaw: Array.from(rPeakTimesOnAxis(er, Float64Array.from(eres.peaks), { axis: 'linear' })),
        res: eres,
        sess: ecgSession(er.t0Ms, (er.durSec || 0) * 1000, eres)
      });
    } catch (_x) {}
  }
  if (!MERGE) return parsed.map((u) => ({ ...u, repSpan: [u.t0, u.t1], nSess: 1, sessions: [u.sess] }));
  const by = new Map();
  for (const u of parsed) {
    const k = nightKeyOf(u.t0);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(u);
  }
  const out = [];
  for (const [k, us] of by) {
    const beats = [];
    const beatsRaw = [];
    for (const u of us) {
      beats.push(...u.beats);
      beatsRaw.push(...u.beatsRaw);
    }
    beats.sort((a, b) => a - b);
    beatsRaw.sort((a, b) => a - b);
    const rep = us.slice().sort((a, b) => b.e.size - a.e.size)[0];
    out.push({
      key: k,
      t0: Math.min(...us.map((u) => u.t0)),
      t1: Math.max(...us.map((u) => u.t1)),
      // COVERED duration, not span: a merged night with holes must not claim the holes as reference.
      durMs: us.reduce((a, u) => a + u.durMs, 0),
      beats,
      beatsRaw,
      res: rep.res,
      repSpan: [rep.t0, rep.t1],
      sessions: us.map((u) => u.sess),
      nSess: us.length
    });
  }
  return out;
}
const ecgNights = buildEcgNights(ecgs);

/* ═════════════ §4'S FIDUCIAL COUNTERFACTUAL — THE MIDDLE-AMPLITUDE ARM ═════════════════════════
 * Draft v3 of `papers/ppg-ecg-hrv-validation.html` reports that substituting the middle-amplitude
 * fiducial the tilt-table literature ranks above the intersecting-tangent point makes timing WORSE
 * here, and the same draft's revision note records that the panel carries no producer. This is the
 * producer. It runs the SHIPPED node and a second realm whose `refineFeet` takes the interpolated
 * 50 % upstroke crossing instead, over the same recordings, against the same reference beats, under
 * ONE alignment, so the only difference between the two numbers is the fiducial.
 *
 * WHAT MAKES THE SEGMENT MATCHED, and it is three separate disciplines:
 *   · beat-exact — detection runs UPSTREAM of the foot, so both arms index the same beats. A length
 *     that differs means they do not, and the recording leaves the population by name rather than
 *     contributing a jitter pair that compares detectors.
 *   · ∅ — a beat whose upstroke holds no bracketing pair has NO 50 % crossing. The patch publishes a
 *     non-finite foot, this arm excludes the recording and names it, and the tangent foot is never
 *     substituted for the crossing that is absent.
 *   · one window, one lag — epoch membership and the refined lag are taken on the SHIPPED arm and
 *     applied to both. The feet differ by a few ms, so a beat at an epoch edge could otherwise fall
 *     on different sides and the two arms would score different segments.
 *
 * THE FIGURE IS A PAIRED DIFFERENCE, not two medians subtracted: the epochs are the same epochs, so
 * the paired median is what the criterion reads and the two pooled medians ride beside it.
 * The exit code separates could-not-look from a reading: 0 when the arm decided either way, 2 when it
 * examined too little to decide (§4c's ⏱ convention). */
if (FIDUCIAL) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  const P2 = realm(PPG_REALM, FOOT_PATCH).PPGDSP;
  /* PRE-STATED (§🧾), both of them: the paper's own DIRECTION, and the floor below which this corpus
     cannot speak. Neither is read off the result. */
  const FID_MIN_EPOCHS = 20;
  const base = (x) => x.split('/').pop();
  const excluded = [];
  const pairs = [];
  const dropped = { thin: 0, noLag: 0, noJitterTangent: 0, noJitterPct50: 0 };
  /* THE TRANSLATION, MEASURED, because it is the mechanism and not a diagnostic. The 50 % crossing
     sits later on the upstroke than the tangent intercept by construction, and
     `briefs/EXTERNAL-METHODS-SURVEY-2026-08-20-BRIEF.md` measured that offset on a different path
     (`tools/pat-fiducial-compare.mjs`, 30 nights, 2026-08-23) as a median 89.5 ms with a 22 ms
     spread, nearly constant. A jitter read as the sd of matched INTERVAL differences ignores a
     constant translation exactly, so a near-constant offset predicts a paired delta near nought —
     and an estimator that does NOT absorb it reports the offset under the fiducial's name. This arm
     publishes the offset beside the deltas so a reader can tell those two cases apart. */
  const offs = [];
  let scored = 0;
  console.log('§4 FIDUCIAL COUNTERFACTUAL — the shipped intersecting tangent against the interpolated 50 % upstroke crossing');
  console.log('device: ' + (DEVICE === 'verity' ? 'Polar Verity Sense (WRIST)' : 'Wellue O2Ring (FINGER)') + '\n');
  console.log('recording                                 eps  tangent   pct50    delta');
  /* ONE ARM AT A TIME, and the text is re-read rather than held. A Verity night is ~480 MB of text
     and a parsed record carries its sample channels, so holding both arms' records and the shared
     text at once is ~1.5 GB for one file. Returning the feet and nothing else lets the record, the
     result and the text all become unreachable before the second arm parses (owner's lazy-load rule:
     never hold more than 8 GB). */
  const armFeet = (dsp, path, runsText) => {
    try {
      const text = readFileSync(path, 'utf8');
      const rec = runsText ? dsp.parsePPG(text, { runsText }) : dsp.parsePPG(text);
      if (rec.t0Ms == null) return { err: 'no parseable start stamp' };
      const res = dsp.analyze(rec);
      if (!res || !res.footSec) return { err: 'an arm published no foot series' };
      return { t0Ms: rec.t0Ms, durSec: rec.durSec, feet: Array.from(res.footSec) };
    } catch (e) {
      return { err: (e && e.message) || 'threw' };
    }
  };
  for (const f of fingerFiles) {
    /* both arms parse the same stream under the same validity, so one read serves both */
    const runsText = runsOf(f.p, 'PPG');
    const armA = armFeet(P, f.p, runsText);
    if (armA.err) {
      excluded.push(base(f.p) + ' (' + armA.err + ')');
      continue;
    }
    const armB = armFeet(P2, f.p, runsText);
    if (armB.err) {
      excluded.push(base(f.p) + ' (' + armB.err + ')');
      continue;
    }
    const fa = armA.feet,
      fb = armB.feet;
    if (fa.length !== fb.length) {
      excluded.push(base(f.p) + ' (' + fa.length + ' feet against ' + fb.length + ' — the arms index different beats)');
      continue;
    }
    const nf = fa.reduce((a, x) => a + (Number.isFinite(x) ? 0 : 1), 0) + fb.reduce((a, x) => a + (Number.isFinite(x) ? 0 : 1), 0);
    if (nf) {
      excluded.push(base(f.p) + ' (' + nf + ' beat(s) with no 50 % crossing — ∅, and the tangent is not a substitute)');
      continue;
    }
    const beatsA = fa.map((x) => armA.t0Ms + x * 1000);
    const beatsB = fb.map((x) => armB.t0Ms + x * 1000);
    /* THE WINDOW IS THE SHIPPED ARM'S, like the epoch membership and the lag below it. */
    const w0 = armA.t0Ms,
      w1 = armA.t0Ms + (armA.durSec || 0) * 1000;
    let best = null;
    for (const u of ecgNights) {
      const ov = Math.min(w1, u.t1) - Math.max(w0, u.t0);
      if (ov > EPOCH_MS && (!best || ov > best.ov)) best = { ov, u };
    }
    if (!best) {
      excluded.push(base(f.p) + ' (no paired H10 ECG night overlaps it)');
      continue;
    }
    const eBeats = best.u.beats;
    const lo = Math.max(w0, best.u.t0),
      hi = Math.min(w1, best.u.t1);
    const jA = [],
      jB = [];
    for (let t = lo; t + EPOCH_MS <= hi; t += EPOCH_MS) {
      const idx = [];
      for (let i = 0; i < beatsA.length; i++) if (beatsA[i] >= t && beatsA[i] < t + EPOCH_MS) idx.push(i);
      const ee = eBeats.filter((x) => x >= t - MAX_LAG_MS && x < t + EPOCH_MS + MAX_LAG_MS);
      if (idx.length < 60 || ee.length < 60) {
        dropped.thin++;
        continue;
      }
      const fe = idx.map((i) => beatsA[i]);
      const fp = idx.map((i) => beatsB[i]);
      const coarse = envelopeLagMs(hrEnvelope(fe, t, t + EPOCH_MS), hrEnvelope(ee, t, t + EPOCH_MS));
      if (!coarse) {
        dropped.noLag++;
        continue;
      }
      /* ONE COARSE LAG, EACH ARM REFINES IT. The coarse lag comes from the instantaneous-HR envelope,
         which is a RATE and identical for both arms; the refinement is alignment, and the fiducial
         substitution moves every foot later on the upstroke by tens of ms — more than `MATCH_MS`'s
         75 ms. Measured on 2026-11-03: holding the shipped arm's refined lag across both arms dropped
         51 of 57 epochs on `noJitterPct50`, so the comparison would have run on the few epochs where
         a constant OFFSET happened not to break the one-to-one match. The jitter itself is the sd of
         matched INTERVAL differences (`ppiJitterMs`), so a per-arm lag cannot flatter either arm — it
         decides which beats pair, never what the pairs read. */
      const lagA = refineLagByMatch(fe, ee, coarse.lagMs);
      const lagB = refineLagByMatch(fp, ee, coarse.lagMs);
      const ja = ppiJitterMs(fe, ee, matchBeats(fe, ee, lagA.lagMs));
      if (!ja) {
        dropped.noJitterTangent++;
        continue;
      }
      const jb = ppiJitterMs(fp, ee, matchBeats(fp, ee, lagB.lagMs));
      if (!jb) {
        dropped.noJitterPct50++;
        continue;
      }
      let so = 0;
      for (let i = 0; i < fe.length; i++) so += fp[i] - fe[i];
      offs.push(so / fe.length);
      jA.push(ja.sd);
      jB.push(jb.sd);
      pairs.push({ tangent: ja.sd, pct50: jb.sd });
    }
    if (!jA.length) {
      excluded.push(base(f.p) + ' (no epoch scored in both arms)');
      continue;
    }
    scored++;
    console.log(
      base(f.p).slice(0, 40).padEnd(40) + String(jA.length).padStart(5) + median(jA).toFixed(2).padStart(9) + median(jB).toFixed(2).padStart(8) + (median(jB) - median(jA)).toFixed(2).padStart(9)
    );
  }
  const dsum = dropped.thin + dropped.noLag + dropped.noJitterTangent + dropped.noJitterPct50;
  const deltas = pairs.map((x) => x.pct50 - x.tangent);
  const tanM = pairs.length ? median(pairs.map((x) => x.tangent)) : null;
  const pctM = pairs.length ? median(pairs.map((x) => x.pct50)) : null;
  const dM = deltas.length ? median(deltas) : null;
  const worse = deltas.filter((d) => d > 0).length;
  const offM = offs.length ? median(offs) : null;
  console.log('\nscored ' + pairs.length + ' epoch(s) over ' + scored + ' recording(s); ' + excluded.length + ' recording(s) excluded, ' + dsum + ' epoch(s) dropped');
  console.log('  dropped by reason: ' + JSON.stringify(dropped));
  for (const x of excluded) console.log('  excluded: ' + x);
  if (pairs.length) {
    console.log(
      '\n  tangent (shipped)  median ' +
        tanM.toFixed(2) +
        ' ms   IQR ' +
        quantile(
          pairs.map((x) => x.tangent),
          0.25
        ).toFixed(2) +
        '–' +
        quantile(
          pairs.map((x) => x.tangent),
          0.75
        ).toFixed(2)
    );
    console.log(
      '  50 % crossing      median ' +
        pctM.toFixed(2) +
        ' ms   IQR ' +
        quantile(
          pairs.map((x) => x.pct50),
          0.25
        ).toFixed(2) +
        '–' +
        quantile(
          pairs.map((x) => x.pct50),
          0.75
        ).toFixed(2)
    );
    console.log('  paired delta       median ' + dM.toFixed(2) + ' ms   worse under the 50 % crossing in ' + worse + ' of ' + pairs.length + ' epoch(s)');
    console.log(
      '  foot translation   median ' + offM.toFixed(2) + ' ms   IQR ' + quantile(offs, 0.25).toFixed(2) + '–' + quantile(offs, 0.75).toFixed(2) + '   (the PAT path read 89.5 ms over 30 nights)'
    );
    console.log("  the paper's §4 figures, for comparison: 5.02 ms against 4.44 ms, a +0.58 ms paired delta");
    /* the tally is `null` over an empty one, because four zeros read exactly like a sweep where
       every sidecar was there */
    const validity = validityLine(VALIDITY);
    if (validity) console.log('  ' + validity);
  }
  /* THE STATUS FOLLOWS THE STATED CRITERION MECHANICALLY: `gte 0` is the paper's direction, that
     the 50 % crossing times WORSE than the tangent, and the verdict reads nothing else. */
  const status = pairs.length === 0 ? 'NOT_RUN' : pairs.length < FID_MIN_EPOCHS ? 'UNDERPOWERED' : dM >= 0 ? 'PASS' : 'FAIL';
  const reason =
    status === 'NOT_RUN'
      ? 'no epoch scored in both arms, so the two fiducials were never compared'
      : status === 'UNDERPOWERED'
        ? 'only ' + pairs.length + ' epoch(s) scored in both arms, under the pre-stated floor of ' + FID_MIN_EPOCHS
        : status === 'FAIL'
          ? 'the 50 % crossing is not worse here: the paired median delta reads ' + dM.toFixed(2) + ' ms, so the direction §4 reports does not reproduce on this corpus'
          : null;
  const v = Verdict.make({
    gate: 'ppi-jitter-fiducial-pct50',
    status,
    scope: 'internal',
    population: { checked: pairs.length, eligible: pairs.length + dsum, excluded: dsum },
    criterion: { name: 'median_paired_jitter_delta_ms', threshold: 0, unit: 'ms', direction: 'gte' },
    result: {
      medianDeltaMs: dM,
      medianTangentMs: tanM,
      medianPct50Ms: pctM,
      epochs: pairs.length,
      epochsWorseUnderPct50: worse,
      recordingsScored: scored,
      recordingsExcluded: excluded.length,
      medianFootOffsetMs: offM,
      droppedByReason: dropped,
      device: DEVICE
    },
    evidence: ['tools/ppi-jitter-vs-ecg.mjs', 'papers/ppg-ecg-hrv-validation.html', 'briefs/EXTERNAL-METHODS-SURVEY-2026-08-20-BRIEF.md'],
    reason,
    producedBy: { tool: 'tools/ppi-jitter-vs-ecg.mjs', commit: commitOf.commit, commitReason: commitOf.commit ? null : commitOf.reason }
  });
  attachInputTree(v);
  const bad = Verdict.validate(v);
  if (bad && bad.ok === false) {
    console.error('the fiducial verdict does not validate: ' + JSON.stringify(bad.errors || bad));
    process.exit(2);
  }
  console.log('\n' + JSON.stringify(v));
  process.exit(status === 'NOT_RUN' || status === 'UNDERPOWERED' ? 2 : 0);
}

const nights = [];
/* EVERY SCORED EPOCH IN THE CORPUS, pooled. The catastrophic-epoch claim and the reference rMSSD the
   budget is a fraction of are both corpus-level, so they are computed over this pool rather than over
   per-night medians — a median of medians answers a different question and the paper quotes both. */
const allEp = [];
/* ∅ — an epoch with no SQI score is still a valid rMSSD epoch, so it is KEPT in the pool with a null
   score and tallied here by reason. Dropping the row instead would silently shrink §3.3's population
   to §3.4's, which is the very disagreement row 2026-10-28 names. */
const sqiDrops = {};
const sqiDrop = (r) => {
  sqiDrops[r] = (sqiDrops[r] || 0) + 1;
};
/* §POOLING's two further gates keep their OWN tallies. A gate that scored fewer epochs than another
   gate scored a different population, and one shared counter would hide exactly that. */
const ledDrops = {},
  covDrops = {};
const ledDrop = (r) => {
  ledDrops[r] = (ledDrops[r] || 0) + 1; // absence-ok: a tally of unscored epochs by reason; a reason not yet seen counts from 0
};
const covDrop = (r) => {
  covDrops[r] = (covDrops[r] || 0) + 1; // absence-ok: a tally of unscored epochs by reason; a reason not yet seen counts from 0
};
/* A session whose agreement array does not share the beat times' length is NAMED and excluded: an
   index that no longer lines up would score one beat's agreement against another beat's window. */
const agreeMisaligned = [];
/* ∅ — a night the sleep test COULD NOT DECIDE is not a night it rejected. Named in the population
   block below, because a count of silent exclusions names nothing to chase. */
const sleepUndecided = [];
for (const unit of buildUnits(fingerFiles)) {
  const fres = unit.res;
  const f = { p: unit.name };
  /* Sleep filter on the night's NOCTURNAL COVERAGE, not on the merged window's start hour — see the
     rule at SLEEP_ONLY. Per session, so a daytime fragment adds nothing and removes nothing. */
  if (SLEEP_ONLY) {
    const noc = nocturnalCoverage(unit.spans);
    if (!noc.qualifies) {
      if (noc.unknown) sleepUndecided.push(`${unit.name} (${(noc.knownMs / 3600000).toFixed(1)} h known, ${noc.unknown} span(s) unmeasured)`);
      continue; // §4: sleep nights only
    }
  }
  const fBeats = unit.beats;
  if (fBeats.length < 100) continue;
  const fw = [unit.t0, unit.t1];
  /* Pair against the merged ECG NIGHT with the greatest overlap. Still an overlap search rather than a
     key lookup, so a finger night straddling the 12 h boundary still finds its reference. §3.2's
     sub-sample refinement already happened in buildEcgNights — unrefined, the H10's integer grid
     injects 3.14 ms of interval quantization into the finger's measured jitter. */
  let best = null;
  for (const u of ecgNights) {
    const ov = Math.min(fw[1], u.t1) - Math.max(fw[0], u.t0);
    if (ov > EPOCH_MS && (!best || ov > best.ov)) best = { ov, u };
  }
  if (!best) continue;
  const eBeats = best.u.beats;
  const eBeatsRaw = best.u.beatsRaw;

  const jit = [],
    jitN = [],
    rawJit = [],
    lags = [],
    rates = [],
    ratios = [],
    refBpms = [],
    maes = [],
    ppiBias = [],
    sens = [],
    eph = [];
  /* WHY THE PER-EPOCH ARM KEEPS ITS OWN DROP TALLY. An epoch can produce a jitter and still produce no
     per-epoch HRV — it straddles a session boundary, or ECGDex refused its window for a clock seam. The
     two populations therefore differ, and a figure quoted over one while the drop count is read off the
     other is the §4b family: a verdict about something never examined. Keyed by REASON, because a
     count names nothing to chase. */
  const epRef = { boundary: 0 };
  const epDrop = (r) => {
    epRef[r] = (epRef[r] || 0) + 1;
  };
  /* An epoch that never reaches the figures still happened. Counting the drops by reason is what makes
     a harmonic visible at all: its epochs do not score badly, they leave the population (§∅ — an output
     over absent input reports the absence). */
  let dropThin = 0,
    dropNoLag = 0,
    dropNoJitter = 0;
  const lo = Math.max(fw[0], best.u.t0),
    hi = Math.min(fw[1], best.u.t1);
  for (let t = lo; t + EPOCH_MS <= hi; t += EPOCH_MS) {
    const fe = fBeats.filter((x) => x >= t && x < t + EPOCH_MS);
    const ee = eBeats.filter((x) => x >= t - MAX_LAG_MS && x < t + EPOCH_MS + MAX_LAG_MS);
    if (fe.length < 60 || ee.length < 60) {
      dropThin++;
      continue;
    }
    /* TAKEN BEFORE THE JITTER GATE, deliberately. The gate below is where a doubled rate escapes:
       `ppiJitterMs` refuses when no two matched pairs are consecutive, this loop then drops the epoch,
       and both figures end up describing the epochs where nothing went wrong. Measured 2026-10-20 on a
       planted 48 bpm train: doubling every beat refuses the jitter outright, so the epoch disappears
       rather than reading 50 % — which is why the match rate beside the jitter never caught it. */
    const ra = rateAgreement(fe, ee, t, t + EPOCH_MS);
    if (ra) {
      ratios.push(ra.ratio);
      refBpms.push(ra.ecgBpm);
    }
    const coarse = envelopeLagMs(hrEnvelope(fe, t, t + EPOCH_MS), hrEnvelope(ee, t, t + EPOCH_MS));
    if (!coarse) {
      dropNoLag++;
      continue;
    }
    const lag = refineLagByMatch(fe, ee, coarse.lagMs); // §3.3 stage (b)
    const pairs = matchBeats(fe, ee, lag.lagMs);
    const rate = pairs.length / fe.length;
    const j = ppiJitterMs(fe, ee, pairs);
    if (!j) {
      dropNoJitter++;
      continue;
    }
    jit.push(j.sd);
    jitN.push(j.n);
    /* The SAME epoch scored against the UNREFINED reference, so §3.2's refinement is measured rather
       than assumed. Measured on this corpus it removes ~0.08 ms at the finger's ~26 ms jitter (they add
       in quadrature, so 3.14 ms against 26 ms is invisible) — but it would be ~13 % at the Verity's
       ~6 ms. Reported, because "negligible" is a claim about a specific device's noise floor, not a
       property of the method. */
    const eeRaw = eBeatsRaw.filter((x) => x >= t - MAX_LAG_MS && x < t + EPOCH_MS + MAX_LAG_MS);
    const jr = ppiJitterMs(fe, eeRaw, matchBeats(fe, eeRaw, lag.lagMs));
    if (jr) rawJit.push(jr.sd);
    lags.push(lag.lagMs);
    rates.push(rate);
    /* ── TABLE 1'S OTHER TWO COLUMNS, from the SAME matched differences as the jitter sd. ──
       MAE and the signed PPI bias are new fields on `ppiJitterMs`, so they describe exactly the pairs
       the jitter describes and cannot drift from it. */
    maes.push(j.mae);
    ppiBias.push(j.bias);
    /* SENSITIVITY, which the match rate is NOT. `rate` is matched finger beats over finger beats —
       positive predictive value. Sensitivity is matched REFERENCE beats over reference beats, and the
       two differ exactly where a detector misses or doubles. Denominator from the epoch proper, never
       the lag-widened read window, so the figure is per epoch and not per search span; the lag then
       biases it down by at most one beat at each edge (~0.5 % of a 300 s epoch) — named, not corrected,
       because correcting it would need a beat the window does not contain. */
    const eIn = ee.filter((x) => x >= t && x < t + EPOCH_MS).length;
    if (eIn) sens.push(pairs.filter((p) => ee[p.ei] >= t && ee[p.ei] < t + EPOCH_MS).length / eIn);
    /* ── THE PER-EPOCH rMSSD ARM. Both sides on THIS window, each by its own node's estimator. ── */
    const fS = coveringSession(unit.sessions, t, t + EPOCH_MS),
      eS = coveringSession(best.u.sessions, t, t + EPOCH_MS);
    if (!fS || !eS) epRef.boundary++;
    else {
      const fh = fingerEpochHrv(fS, t, t + EPOCH_MS),
        eh = ecgEpochHrv(eS, t, t + EPOCH_MS);
      if (!fh.ok) epDrop('finger-' + fh.reason);
      else if (!eh.ok) epDrop('ecg-' + eh.reason);
      /* A ZERO REFERENCE HAS NO RATIO (§∅). A 0 ms epoch rMSSD is legal — a perfectly regular stretch —
         and a percentage against it is not a large bias, it is no bias to report. */ else if (!(eh.rmssd > 0)) epDrop('ecg-zero-reference');
      else {
        const sq = epochSqi(fS, t, t + EPOCH_MS);
        if (!sq.ok) sqiDrop(sq.reason);
        /* GATES 2 AND 3 FOR BOTH ARMS, on the SAME window and the SAME covering session as the pair
           above, so neither table scores its three gates over three populations. The retention arm
           needs them as much as the ranking arm does: without this flag it read every LED and
           coverage cell as absent and reported the claim UNDECIDED over two empty columns. */
        const ld = POOLING || RETENTION ? epochLed(fS, t, t + EPOCH_MS) : null;
        const cv = POOLING || RETENTION ? epochCoverage(fS, t, t + EPOCH_MS) : null;
        if (ld && !ld.ok) ledDrop(ld.reason);
        if (cv && !cv.ok) covDrop(cv.reason);
        const row = {
          night: unit.name,
          t,
          jitter: j.sd,
          rmF: fh.rmssd,
          rmE: eh.rmssd,
          sdF: fh.sdnn,
          sdE: eh.sdnn,
          rmBiasPct: ((fh.rmssd - eh.rmssd) / eh.rmssd) * 100,
          sdBiasPct: eh.sdnn > 0 ? ((fh.sdnn - eh.sdnn) / eh.sdnn) * 100 : null,
          nF: fh.n,
          nE: eh.n,
          /* §3.4's two scores, from the SAME window and the SAME covering session as the rMSSD pair. */
          sqiMean: sq.ok ? sq.mean : null,
          sqiClean: sq.ok ? sq.cleanShare : null,
          sqiBeats: sq.ok ? sq.n : null,
          ledMean: ld && ld.ok ? ld.mean : null,
          ledBeats: ld && ld.ok ? ld.n : null,
          covRatio: cv && cv.ok ? cv.ratio : null,
          covBeats: cv && cv.ok ? cv.n : null
        };
        eph.push(row);
        allEp.push(row);
      }
    }
  }
  if (jit.length < MIN_EPOCHS) continue;
  /* CVHR AGREEMENT (§4's third criterion, never previously measured). Both nodes run the SAME detector
     — PpgDex's `cvhrFromNN` is a faithful port of `ECGDSP.detectCVHR`, deliberately, so the Integrator
     corroborates like against like. That makes this a comparison of the DEVICES, not of two methods.
     The Integrator's band is |Δ| ≤ 5.0 events/h (`CVHR_AGREE_PER_H`).

     Both indices are events per HOUR over each node's own record, and the two records do not cover the
     same window — so the OVERLAP FRACTION is reported beside the gap. A pair that overlaps 40 % is not
     evidence of disagreement; it is two different nights being compared, and folding it in silently is
     how a rate comparison fabricates a discrepancy. */
  const cvF = fres.cvhrIndex,
    cvE = best.u.res.cvhr ? best.u.res.cvhr.index : null;
  const ovFrac = overlapShare(unit.repSpan, best.u.repSpan);
  const rf = fres.rmssd,
    re = best.u.res.rmssd;
  /* READ `dispSd`, NOT `sdnn`. This is the field that makes §4's sdnnRobust criterion measurable, and
     getting it wrong produced a confident −29 % that was an artifact of pairing.

       ECGDex `sdnn`    whole-record SDNN — carries the between-epoch (SDANN) variance
       ECGDex `dispSd`  MEDIAN of per-5-min epoch SDNN — and it is what the EXPORT publishes as
                        `hrv.time.sdnn` for a long record
       PpgDex `sdnnRobust`  quality-gated MEDIAN of per-5-min epoch SDNN

     So `dispSd` is `sdnnRobust`'s like-for-like counterpart and always was; ECGDex simply names it
     differently. Verified rather than assumed: `dispSd` === median(epochs[].sdnn) to the reported
     decimal. On one night the wrong pair reads −35.0 % and the right pair +13.7 %; the wrong pair also
     read −29 % on BOTH devices, which was the tell — a constant offset of construction. */
  const sf = fres.sdnnRobust,
    se = best.u.res.dispSd != null ? best.u.res.dispSd : best.u.res.sdnn;
  const epJit = eph.map((e) => e.jitter);
  const epRmFs = eph.map((x) => x.rmF);
  const epRmEs = eph.map((x) => x.rmE);
  nights.push({
    rec: relative(DIR, f.p),
    name: f.p.split('/').pop(),
    eps: jit.length,
    jitter: median(jit),
    jitterPairs: jitN.slice(),
    rate: median(rates),
    rateRatio: ratios.length ? median(ratios) : null,
    ratioWorst: ratios.length ? ratios.reduce((a, b) => (Math.abs(b - 1) > Math.abs(a - 1) ? b : a)) : null,
    refBpm: refBpms.length ? median(refBpms) : null,
    refBpmLo: refBpms.length ? Math.min(...refBpms) : null,
    refBpmHi: refBpms.length ? Math.max(...refBpms) : null,
    dropThin,
    dropNoLag,
    dropNoJitter,
    lag: median(lags),
    refGain: rawJit.length ? median(rawJit) - median(jit) : null,
    cvF,
    cvE,
    cvGap: cvF != null && cvE != null ? Math.abs(cvF - cvE) : null,
    ovFrac,
    rf,
    re,
    bias: rf != null && re ? ((rf - re) / re) * 100 : null,
    sdnnBias: sf != null && se ? ((sf - se) / se) * 100 : null,
    /* ── THE PER-EPOCH ARM'S PER-NIGHT FIGURES — the paper's estimator, not the whole-record one. ──
       `bias` above is ONE rMSSD per night from each node's whole record; `epRmBias` is the median of
       this night's per-epoch biases. They are different estimators and the paper quotes the second, so
       both are published side by side and the gap between them is a measurement rather than a puzzle. */
    epN: eph.length,
    epRmBias: eph.length ? median(eph.map((e) => e.rmBiasPct)) : null,
    epSdBias: eph.some((e) => e.sdBiasPct != null) ? median(eph.filter((e) => e.sdBiasPct != null).map((e) => e.sdBiasPct)) : null,
    epRmF: eph.length ? median(eph.map((e) => e.rmF)) : null,
    epRmE: eph.length ? median(eph.map((e) => e.rmE)) : null,
    /* THE LEVERAGE THE PER-NIGHT FIT HAS. A fit through the origin on σ² can only explain variance
       that σ² HAS: if this night's jitter barely moves between epochs, a low R² is a statement about
       the night's dynamic range and not about the model. Published beside every R² for that reason. */
    epJitIqr: epJit.length >= 2 ? quantile(epJit, 0.75) - quantile(epJit, 0.25) : null,
    epRmR2: r2Pair(epRmFs, epRmEs),
    kfit: kFitThroughOrigin(eph.map((e) => ({ x: e.jitter * e.jitter, y: e.rmF * e.rmF - e.rmE * e.rmE, ref: e.rmF * e.rmF, refE: e.rmE * e.rmE }))),
    kfree: kFitTwoTerm(eph.map((e) => ({ x: e.jitter * e.jitter, ref: e.rmF * e.rmF, refE: e.rmE * e.rmE }))),
    mae: maes.length ? median(maes) : null,
    ppiBias: ppiBias.length ? median(ppiBias) : null,
    sens: sens.length ? median(sens) : null,
    epRef
  });
  const n = nights[nights.length - 1];
  console.log(
    `${n.name.slice(0, 42).padEnd(42)} ${String(n.eps).padStart(4)} ${n.jitter.toFixed(2).padStart(10)} ${(n.rate * 100).toFixed(1).padStart(7)} ${(n.rateRatio == null ? '—' : n.rateRatio.toFixed(2)).padStart(6)} ${(n.refBpm == null ? '—' : n.refBpm.toFixed(1)).padStart(7)} ${String(n.dropThin + n.dropNoLag + n.dropNoJitter).padStart(5)} ${n.lag.toFixed(0).padStart(8)} ${String(n.rf ?? '—').padStart(9)} ${String(n.re ?? '—').padStart(8)} ${(n.bias == null ? '—' : n.bias.toFixed(1)).padStart(7)} ${(n.sdnnBias == null ? '—' : n.sdnnBias.toFixed(1)).padStart(9)}`
  );
}

/* THE SET MAY HAVE MOVED WHILE THIS RAN, and the closing walk is what says so. Without it a result
   that moved because the tree gained a capture is indistinguishable from one that moved because a
   file changed. */
const population = populationVerdict(snap, snapshotEntries(DIR, { list: listDevicePpg, unit: PPG_UNIT }), {
  commit: commitOf.commit,
  commitReason: commitOf.reason,
  tool: 'tools/ppi-jitter-vs-ecg.mjs',
  evidence: ['tools/ppi-jitter-vs-ecg.mjs', 'tools/corpus-scope.mjs']
});

/* THE OTHER HALF OF THE POPULATION. The denominator line above names what the WALK matched. This
   names what the READ could not score, and by name rather than by count, because a count names
   nothing to chase. Both causes land here: the `--max-nights` cap and the per-night skips. */
function printPopulation() {
  console.log(
    `\n  population: ${population.status} — ${population.population.checked} offered ${snap.unit} the run can report over, of ${population.population.eligible} it saw${population.reason ? ` · ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`  the read scored ${nights.length} ${UNIT_WORD} of the ${snap.n} offered ${snap.unit} under ${DIR}${snap.ok ? '' : ` · ${snap.reason}`}`);
  const missed = notCovered(snap, nights, { key: 'rec' });
  if (missed.length) console.log(`  it removed ${missed.length}, by name: ${missed.slice(0, 8).join(' · ')}${missed.length > 8 ? ` · … (+${missed.length - 8})` : ''}`);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The unit is a RECORDING, whatever the array
     is called: one night can hold several, and the scored line above counts rows. A second row on
     one recording would push that line past the distinct count. */
  coverageIdentity(snap, nights, missed, { key: 'rec', printedScored: nights.length });
  /* STATE THE RULE THE CAP APPLIED, not just its size. A selection is not a rule (tests/dex-tests.js
     § the population snapshot), so the line names the unit it counted, the order it took them in and
     every night it left — by name, because a count names nothing to chase. */
  if (_cap.droppedNights.length || _cap.undated.length > _cap.keptUndated.length)
    console.log(
      `  the --max-nights ${MAX_NIGHTS} cap kept ${_cap.keptNights.length} of ${_cap.nights.length} dated night(s), earliest first, whole nights only` +
        (_cap.droppedNights.length ? ` · left by name: ${_cap.droppedNights.slice(0, 8).join(' · ')}${_cap.droppedNights.length > 8 ? ` · … (+${_cap.droppedNights.length - 8})` : ''}` : '')
    );
  if (_cap.undated.length)
    console.log(
      `  ∅ ${_cap.undated.length} file(s) whose 4 KiB head carries no clock, so night UNKNOWN rather than absent; ${_cap.keptUndated.length} of them fit the cap, by name: ${_cap.undated
        .slice(0, 4)
        .map((f) => f.p.split('/').pop())
        .join(' · ')}${_cap.undated.length > 4 ? ` · … (+${_cap.undated.length - 4})` : ''}`
    );
  /* THE CAP SELECTED ON THE HEAD; THE RUN BUCKETS ON THE FULL PARSE. They agree on every capture
     measured so far, and a disagreement is a fact about the file, so it goes out by name. */
  const _capKeys = new Set(_cap.keptNights);
  const _moved = nights.map((n) => String(n.name).split(' ')[0]).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && !_capKeys.has(k));
  if (_moved.length) console.log(`  ∅ ${_moved.length} night key(s) the full parse placed outside the head-read cap, by name: ${_moved.slice(0, 6).join(' · ')}`);
  if (SLEEP_ONLY)
    console.log(
      `  --sleep-only kept the nights covering ≥ ${(SLEEP_MIN_MS / 3600000).toFixed(0)} h inside ${SLEEP_START_H}:00–${String(SLEEP_END_H).padStart(2, '0')}:00; a fragment outside that window neither adds a night nor removes one`
    );
  if (sleepUndecided.length)
    console.log(
      `  ∅ ${sleepUndecided.length} night(s) the sleep test could not decide, by name: ${sleepUndecided.slice(0, 8).join(' · ')}${sleepUndecided.length > 8 ? ` · … (+${sleepUndecided.length - 8})` : ''}`
    );
  /* PASSING THE SIDECAR IS NOT REPORTING ITS ABSENCE (§∅). `null` over an empty tally, because four
     zeros read exactly like a sweep where every sidecar was there. */
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
}

/* 🔴 A RUN THAT SCORED NOTHING STILL OWES ITS POPULATION. The early exit below used to be the only
   line such a run printed, so the one case where the population is the whole story was the one case
   that reported none. */
if (!nights.length) {
  console.log(`\nno ${UNIT_WORD} produced ≥${MIN_EPOCHS} comparable epochs — nothing to report.`);
  printPopulation();
  if (SQI_ARM) emitSqiVerdict(sqiReport(allEp));
  if (POOLING) emitPoolingVerdict(poolingReport(allEp));
  if (RETENTION) emitRetentionVerdict(retentionReport(allEp));
  process.exit(0);
}
const J = nights.map((n) => n.jitter);
const Bs = nights.filter((n) => n.bias != null).map((n) => n.bias);
const S = nights.filter((n) => n.sdnnBias != null).map((n) => n.sdnnBias);
const R = nights.map((n) => n.rate * 100);
const fmt = (a) => (a.length ? `median ${median(a).toFixed(2)}  IQR ${quantile(a, 0.25).toFixed(2)}–${quantile(a, 0.75).toFixed(2)}` : 'n/a');
console.log(`\n${nights.length} ${UNIT_WORD} with ≥${MIN_EPOCHS} comparable epochs\n`);
/* The reference is DEVICE-KEYED and repeats the device name on the line. It used to print
   "[Verity wrist reference: 5.92 ms]" beside whatever `--device` selected — and `--device` defaults to
   o2ring, so a finger median printed next to a wrist reference as if the two were a matched pair.
   The header at the top of this output DOES name the device correctly, which is exactly why the
   failure survives: anyone reading the summary through `| tail` (CLAUDE.md §👥.4b) keeps the unkeyed
   reference and discards the label. Measured 2026-08-17 — a finger 7.74 read as a +31 % miss against
   5.92 when the Verity leg on the same nights read 4.98, i.e. BETTER than the reference. A label must
   travel with the number it labels, not sit at the top of the page. */
console.log(
  `  PPI-jitter sd (PRIMARY)   ${fmt(J)} ms  · ${jitterPopulation(nights.map((n) => n.jitterPairs)).text}      [${DEVICE === 'verity' ? 'Verity WRIST reference: 5.92 ms — like-for-like' : 'no published reference for the O2Ring FINGER; 5.92 ms is the VERITY WRIST figure and is NOT comparable'}]`
);
console.log(`  beat match rate           ${fmt(R)} %`);
/* THREE FIGURES THE MATCH RATE CANNOT CARRY, and the row `2026-10-19-the-ppi-jitter-endpoint-cannot-see-a-2x-harmonic`
   is why they are here. The jitter and the match rate are both scored over beats that PAIRED, and a
   detector firing twice per beat refuses the jitter instead of lowering the rate, so its epochs leave
   the population and the survivors read clean. The count ratio is taken before the pairing; the drop
   tally says how many epochs never reached a figure, by reason; and the covered rate range says which
   rates were examined at all, because a variant that only misbehaves at 48 bpm is invisible on a corpus
   that never goes there. Read as a verdict about data these three decide nothing on their own — the
   acceptance bar lives in the brief's §4, which now reads them. */
const RA = nights.filter((n) => n.rateRatio != null).map((n) => n.rateRatio);
const BP = nights.filter((n) => n.refBpm != null).map((n) => n.refBpm);
const LOS = nights.filter((n) => n.refBpmLo != null).map((n) => n.refBpmLo);
const HIS = nights.filter((n) => n.refBpmHi != null).map((n) => n.refBpmHi);
const WORST = nights.filter((n) => n.ratioWorst != null).map((n) => n.ratioWorst);
const dThin = nights.reduce((a, n) => a + n.dropThin, 0);
const dLag = nights.reduce((a, n) => a + n.dropNoLag, 0);
const dJit = nights.reduce((a, n) => a + n.dropNoJitter, 0);
const kept = nights.reduce((a, n) => a + n.eps, 0);
console.log(`  beat-count ratio f/ECG    ${fmt(RA)}        [1.00 is one finger beat per ECG beat; a doubled rate reads 2.00]`);
console.log(
  `                            worst night ${WORST.length ? WORST.reduce((a, b) => (Math.abs(b - 1) > Math.abs(a - 1) ? b : a)).toFixed(2) : 'n/a'} — taken BEFORE the jitter gate, so a refused epoch still counts here`
);
console.log(`  epochs dropped            ${dThin} thin · ${dLag} no envelope lag · ${dJit} jitter refused   (${kept} kept — a dropped epoch leaves both figures above)`);
console.log(`  reference rate covered    ${BP.length ? `median ${median(BP).toFixed(1)} bpm · slowest epoch ${Math.min(...LOS).toFixed(1)} · fastest ${Math.max(...HIS).toFixed(1)}` : 'n/a'}`);
console.log(`  RMSSD bias vs ECG         ${fmt(Bs)} %`);
/* §4: CVHR promotes only if the finger agrees with ECGDex within the Integrator's band on SLEEP nights.
   Scored only where BOTH nodes produced an index and the records genuinely overlap — a thin overlap makes
   the per-hour rates describe different nights. */
const CVHR_BAND = 5.0;
const cvPairs = nights.filter((n) => n.cvGap != null && n.ovFrac != null && n.ovFrac >= CVHR_MIN_OVERLAP);
const cvThin = nights.filter((n) => n.cvGap != null && n.ovFrac != null && n.ovFrac < CVHR_MIN_OVERLAP).length;
if (cvPairs.length) {
  const gaps = cvPairs.map((n) => n.cvGap);
  const agree = gaps.filter((g) => g <= CVHR_BAND).length;
  console.log(`  CVHR |Δ| events/h         ${fmt(gaps)}   ${agree}/${cvPairs.length} within the Integrator band (±${CVHR_BAND})`);
  console.log(
    `                            finger median ${median(cvPairs.map((n) => n.cvF)).toFixed(2)} /h · ECG median ${median(cvPairs.map((n) => n.cvE)).toFixed(2)} /h · overlap ≥50 % (${cvThin} pair(s) under it, not scored)`
  );
} else {
  console.log('  CVHR |Δ| events/h         no pair with ≥50 % record overlap AND an index from both nodes');
}
/* §4's `sdnnRobust → validated` bar is ±3.5 %, and THIS TOOL CANNOT ADJUDICATE IT — so the number is
   withheld rather than printed with a caveat nobody reads. `sdnnRobust` is a quality-gated MEDIAN of
   per-5-min SDNN; ECGDex publishes only whole-record `sdnn`, which structurally includes the
   between-epoch (SDANN) variance the per-5-min median excludes. Comparing them is comparing two
   different quantities, and the measurement says so plainly: it read −29 % on the FINGER and −29 % on
   the WRIST, i.e. a constant offset of construction, not a property of either device. PpgDex's own
   export note puts sdnnRobust at ~+3.5 % vs "ECG truth" — meaning the ECG's per-5-min equivalent.
   🔴 UPDATED 2026-10-28: that reference now EXISTS. The per-epoch arm below computes the ECG's
   per-5-min SDNN on the shared grid by calling `ECGDSP.std` over the node's own segments, so it is the
   node's estimator rather than reimplemented math — §3.5 forbids the second, not the first, and the
   distinction is the whole reason the arm was buildable without touching a DSP.
   THE BAR IS STILL NOT ADJUDICATED HERE, for a different reason: `sdnnRobust` is a QUALITY-GATED median
   and the per-epoch arm reproduces no quality gate, so what it publishes is a per-epoch SDNN bias
   between two ungated medians. At a ±3.5 % bar the gate is not a detail. The figure is reported under
   its own name below and never as `sdnnRobust`. */
console.log(`  sdnnRobust vs ECG dispSd  ${fmt(S)} %      [§4 promotion bar: within ~±3.5 %]`);
console.log(`  ^ dispSd is ECGDex's MEDIAN of per-5-min epoch SDNN — sdnnRobust's like-for-like counterpart.
    Pairing it against whole-record \`sdnn\` instead reads ~−29 % on BOTH devices: an offset of construction.`);
console.log(
  '\nThe match rate is reported BESIDE the jitter, never folded into it: a low rate means the jitter\n' +
    'figure describes whichever beats happened to pair, not the night. Read them together or not at all.\n' +
    'And both describe the RATE RANGE named above, not every rate a device can reach: a change that\n' +
    'misbehaves outside that range moves nothing here. Quote the range with the figure.'
);

/* ════════════════════════ THE PER-EPOCH ARM — WHAT IT REPORTS ═══════════════════════════════════
 * `papers/ppg-ecg-hrv-validation.html` quotes every figure below, and none of them had a producer
 * before this block. They are printed APART from the whole-record figures above, and the two are never
 * added or compared as if they were one estimator: a whole-record rMSSD is one number per night over
 * all of it, a per-epoch median is the middle of ~70 five-minute numbers, and jitter inflates the two
 * differently because the second never averages a quiet hour against a noisy one.
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
const epNights = nights.filter((n) => n.epN > 0);
const kNights = nights.filter((n) => n.kfit);
if (!epNights.length) {
  console.log(`\nper-epoch arm: no ${UNIT_WORD} produced a scored epoch — ${nights.reduce((a, n) => a + (n.epRef.boundary || 0), 0)} window(s) crossed a session boundary`);
} else {
  const ERM = epNights.map((n) => n.epRmBias);
  const ESD = epNights.filter((n) => n.epSdBias != null).map((n) => n.epSdBias);
  const KS = kNights.map((n) => n.kfit.k);
  const R2 = kNights.filter((n) => n.kfit.r2 != null).map((n) => n.kfit.r2);
  const R2U = kNights.filter((n) => n.kfit.r2Unc != null).map((n) => n.kfit.r2Unc);
  const R2M = kNights.filter((n) => n.kfit.r2Model != null).map((n) => n.kfit.r2Model);
  const MA = nights.filter((n) => n.mae != null).map((n) => n.mae);
  const PB = nights.filter((n) => n.ppiBias != null).map((n) => n.ppiBias);
  const SE = nights.filter((n) => n.sens != null).map((n) => n.sens * 100);
  console.log(`\n── THE PER-EPOCH ARM — ${allEp.length} epoch(s) over ${epNights.length} ${UNIT_WORD}, carrying ${new Set(allEp.map((e) => e.night)).size} distinct night key(s) ──\n`);
  console.log(
    `  ${'night'.padEnd(26)} ${'eps'.padStart(4)} ${'rMSSD bias %'.padStart(12)} ${'SDNN bias %'.padStart(11)} ${'k'.padStart(6)} ${'R²'.padStart(6)} ${'MAE ms'.padStart(7)} ${'PPI bias'.padStart(9)} ${'sens %'.padStart(7)}`
  );
  for (const n of epNights)
    console.log(
      `  ${n.name.slice(0, 26).padEnd(26)} ${String(n.epN).padStart(4)} ${n.epRmBias.toFixed(1).padStart(12)} ${(n.epSdBias == null ? '—' : n.epSdBias.toFixed(1)).padStart(11)} ${(n.kfit ? n.kfit.k.toFixed(2) : '—').padStart(6)} ${(n.kfit && n.kfit.r2 != null ? n.kfit.r2.toFixed(3) : '—').padStart(6)} ${(n.mae == null ? '—' : n.mae.toFixed(2)).padStart(7)} ${(n.ppiBias == null ? '—' : n.ppiBias.toFixed(2)).padStart(9)} ${(n.sens == null ? '—' : (n.sens * 100).toFixed(1)).padStart(7)}`
    );
  console.log(
    `\n  per-epoch rMSSD bias      ${fmt(ERM)} %      [median over ${UNIT_WORD} of each unit's median epoch; the whole-record figure above is ${Bs.length ? median(Bs).toFixed(2) : 'n/a'} %]`
  );
  /* THE NIGHT-LEVEL DISTRIBUTION, because the median is not the claim on its own. A right-skewed set of
     nights has a mean nowhere near its median, and the limits of agreement are the figure a reader of a
     method paper actually needs. Computed over NIGHTS, never over epochs: epochs inside a night are not
     independent, and pooling them narrows an interval that has no right to narrow (§2 of the paper, and
     its companion on pooling inverting gate rankings). */
  const nMean = mean(ERM),
    nSd = ERM.length > 1 ? sd(ERM) : null;
  console.log(
    `  …over nights              mean ${nMean.toFixed(2)} % · sd ${nSd == null ? '—' : nSd.toFixed(2)} · ${ERM.filter((v) => Math.abs(v) <= 10).length}/${ERM.length} within ±10 % · ${ERM.filter((v) => Math.abs(v) <= 5).length} within ±5 % · ${ERM.filter((v) => v > 0).length} positive`
  );
  console.log(
    `  …95 % limits of agreement ${nSd == null ? 'n/a — one night' : `${(nMean - 1.96 * nSd).toFixed(1)} to ${(nMean + 1.96 * nSd).toFixed(1)} %`}      [normal approximation over NIGHTS; a skewed set makes it wide, which is the point]`
  );
  console.log(`  per-epoch SDNN bias       ${fmt(ESD)} %      [NOT the §4 sdnnRobust bar — see the note below]`);
  /* THE MODEL'S SLOPE. Theory puts k in [2, 6]: independent jitter on both ends of an interval adds 2σ²
     to each successive difference at the low end, and correlated jitter across neighbouring intervals
     drives it up. A k OUTSIDE that band is the interesting result, which is why the band is printed
     beside it rather than used to filter anything. */
  console.log(`  k  (rMSSD²f = rMSSD²e + k·σ²)  ${fmt(KS)}      over ${kNights.length}/${epNights.length} ${UNIT_WORD} with ≥${MIN_KFIT_EPOCHS} epochs   [theory: 2 ≤ k ≤ 6]`);
  console.log(
    `  R² of that fit            ${R2.length ? `median ${median(R2).toFixed(3)}  IQR ${quantile(R2, 0.25).toFixed(3)}–${quantile(R2, 0.75).toFixed(3)}  worst ${Math.min(...R2).toFixed(3)}` : 'n/a'}   [the INCREMENT's variance — does jitter explain the gap]`
  );
  console.log(
    `  …same residuals, other denominators   uncentred increment ${R2U.length ? median(R2U).toFixed(3) : 'n/a'} · rMSSD²f itself ${R2M.length ? `${median(R2M).toFixed(3)}  IQR ${quantile(R2M, 0.25).toFixed(3)}–${quantile(R2M, 0.75).toFixed(3)}` : 'n/a'}` +
      `\n                            [the last one is near-tautological: rMSSD²e alone explains most of rMSSD²f on paired devices. A published R² that does not name its denominator can be any of these three.]`
  );
  const JQ = kNights.filter((n) => n.epJitIqr != null).map((n) => n.epJitIqr);
  console.log(
    `  within-night jitter IQR   ${JQ.length ? `median ${median(JQ).toFixed(2)} ms  range ${Math.min(...JQ).toFixed(2)}–${Math.max(...JQ).toFixed(2)}` : 'n/a'}      [the x-spread the per-night fit works with]` +
      `\n                            [σ² is the only predictor, so a night whose jitter hardly moves cannot produce a high R² whether the model holds or not.]`
  );
  const RP = kNights.filter((n) => n.epRmR2 != null).map((n) => n.epRmR2);
  console.log(
    `  r² ppg-vs-ecg rMSSD        ${RP.length ? `median ${median(RP).toFixed(3)}  IQR ${quantile(RP, 0.25).toFixed(3)}–${quantile(RP, 0.75).toFixed(3)}` : 'n/a'}      [no model in it — the devices' bare per-epoch agreement]` +
      `\n                            [the most charitable reading of an unlabelled R²; printed so a published value can be tested against it rather than assumed to be it.]`
  );
  console.log(`  PPI MAE / signed bias     ${fmt(MA)} ms  /  ${fmt(PB)} ms      [a bias near 0 says the devices agree on RATE, which the sd cannot say]`);
  console.log(`  beat sensitivity          ${fmt(SE)} %      [matched REFERENCE beats over reference beats — the match rate above is PPV]`);
  /* THE RANGES ACROSS NIGHTS, in one line, because a method paper's table quotes them and a reader
     cannot derive a range from a median and an IQR. Printed together so the table has ONE source. */
  const rng = (a) => (a.length ? `${Math.min(...a).toFixed(2)}–${Math.max(...a).toFixed(2)}` : 'n/a');
  console.log(`  ranges across ${UNIT_WORD}      jitter ${rng(J)} ms · MAE ${rng(MA)} ms · PPI bias ${rng(PB)} ms · sens ${rng(SE)} % · PPV ${rng(R)} % · per-epoch rMSSD bias ${rng(ERM)} %`);
  /* THE POOLED FIT, DESCRIPTIVE ONLY and labelled as such on the line itself. It answers a different
     question from the per-night median — one slope over every epoch in the corpus, with nights of many
     epochs weighted more — and the label travels with the number because a pooled figure read as the
     night-clustered one is the exact error the paper's §2 exists to prevent. */
  const kPool = kFitThroughOrigin(allEp.map((e) => ({ x: e.jitter * e.jitter, y: e.rmF * e.rmF - e.rmE * e.rmE, ref: e.rmF * e.rmF, refE: e.rmE * e.rmE })));
  const kFree = kFitTwoTerm(allEp.map((e) => ({ x: e.jitter * e.jitter, ref: e.rmF * e.rmF, refE: e.rmE * e.rmE })));
  console.log(
    `  pooled over all epochs    ${kPool ? `k ${kPool.k.toFixed(2)} · R² ${kPool.r2 == null ? '—' : kPool.r2.toFixed(3)} increment / ${kPool.r2Unc == null ? '—' : kPool.r2Unc.toFixed(3)} uncentred / ${kPool.r2Model == null ? '—' : kPool.r2Model.toFixed(3)} rMSSD²f over ${kPool.n} epoch(s)` : 'n/a'}   [DESCRIPTIVE — epochs within a night are not independent]`
  );
  /* 🔴 THE CONSTRAINED CLAIM AND THE FREE ESTIMATOR, SIDE BY SIDE AND LABELLED. `a` is the coefficient the
     paper's equation fixes at 1. If the free fit puts `a` near 1 the constraint costs nothing and the two
     k's agree; if it does not, the published k and R² belong to the free estimator and the equation as
     written is a different model. A reader cannot tell those apart from one number, so both are printed. */
  const KF = kNights.filter((n) => n.kfree).map((n) => n.kfree);
  if (KF.length) {
    const AA = KF.map((f) => f.a),
      KK = KF.map((f) => f.k),
      RR = KF.filter((f) => f.r2Model != null).map((f) => f.r2Model);
    console.log(
      `  …with the reference coefficient FREED (rMSSD²f = a·rMSSD²e + k·σ²)\n` +
        `                            a ${fmt(AA)}  ·  k ${fmt(KK)}  ·  R² ${RR.length ? `median ${median(RR).toFixed(3)}  IQR ${quantile(RR, 0.25).toFixed(3)}–${quantile(RR, 0.75).toFixed(3)}` : 'n/a'}   over ${KF.length} night(s)\n` +
        `                            [a = 1 is the paper's constraint. Pooled: ${kFree ? `a ${kFree.a.toFixed(3)} · k ${kFree.k.toFixed(2)} · R² ${kFree.r2Model == null ? '—' : kFree.r2Model.toFixed(3)} over ${kFree.n} epoch(s)` : 'n/a'}]`
    );
  }
  console.log(`  covered by scored epochs  ${((allEp.length * EPOCH_MS) / 3600000).toFixed(1)} h      [${allEp.length} × 5 min; the record spans more, this is what the per-epoch arm examined]`);
  const split = catastrophicSplit(allEp, CAT_BIAS_PCT, JIT_BAND_MS);
  if (split)
    console.log(
      `  catastrophic epochs       ${split.nCat} of ${split.n} (${(split.catShare * 100).toFixed(1)} %) with |ΔrMSSD| > ${CAT_BIAS_PCT} %\n` +
        `                            jitter median ${split.jitIn == null ? '—' : split.jitIn.toFixed(1)} ms inside vs ${split.jitOut == null ? '—' : split.jitOut.toFixed(1)} ms outside · above ${JIT_BAND_MS} ms: ${split.aboveIn == null ? '—' : (split.aboveIn * 100).toFixed(0)} % vs ${split.aboveOut == null ? '—' : (split.aboveOut * 100).toFixed(0)} %`
    );
  console.log(sqiLines(sqiReport(allEp)));
  if (POOLING) console.log(poolingLines(poolingReport(allEp)));
  if (RETENTION) console.log(retentionLines(retentionReport(allEp)));
  /* THE BUDGET IS A FRACTION OF SOMETHING, so the something is MEASURED and printed with it. The
     reference is the corpus median per-epoch ECG rMSSD — the quantity the bias is a percentage of.
     Quoting a σ budget without it publishes a number nobody can check, and a budget read against an
     assumed 38 ms says nothing about a corpus whose reference is 25. */
  const refRm = median(allEp.map((e) => e.rmE));
  const kMed = KS.length ? median(KS) : null;
  const BUDGET_TARGETS = [0.01, 0.02, 0.03, 0.05];
  const bud = BUDGET_TARGETS.map((p) => sigmaForBias(kMed, refRm, p));
  console.log(`  reference per-epoch rMSSD ${refRm.toFixed(1)} ms      [corpus median of the ECG side over ${allEp.length} epoch(s) — what every % above is a fraction of]`);
  console.log(
    `  jitter budget             σ ≤ ${bud.map((v) => (v == null ? '—' : v.toFixed(2))).join(' / ')} ms for a ${BUDGET_TARGETS.map((p) => (p * 100).toFixed(0)).join(' / ')} % per-epoch rMSSD bias` +
      `\n                            [closed form from k=${kMed == null ? '—' : kMed.toFixed(2)} and that reference; a different corpus moves both]`
  );
  /* 🔴 EACH TARGET'S STATUS, COUNTED RATHER THAN ASSERTED. A budget table's third column — "reached on
     15 of 20 nights" — is a COUNT over the per-night jitter column, and a count left to a reader is a
     count nobody can re-run: the paper's own version of this table had no producer, which is the row
     this arm closes. The required cut is quoted against the MEDIAN night, and says so, because a cut
     that reaches the median reaches nothing on the worst night. */
  const jMed = median(J);
  for (let i = 0; i < bud.length; i++) {
    const v = bud[i];
    const tgt = (BUDGET_TARGETS[i] * 100).toFixed(0) + ' %';
    if (v == null) {
      console.log(`    ≤ ${tgt.padStart(4)}   no budget — k or the reference was not measured`);
      continue;
    }
    const cut = ((jMed - v) / jMed) * 100;
    console.log(
      `    ≤ ${tgt.padStart(4)}   σ ≤ ${v.toFixed(2).padStart(6)} ms   ${(cut > 0 ? `needs a ${cut.toFixed(0)} % cut from the median night's ${jMed.toFixed(2)} ms` : `already met by the median night (${jMed.toFixed(2)} ms)`).padEnd(52)} reached on ${J.filter((x) => x <= v).length}/${J.length} night(s)`
    );
  }
  const drops = Object.entries(nights.reduce((a, n) => (Object.entries(n.epRef).forEach(([k2, v]) => (a[k2] = (a[k2] || 0) + v)), a), {})).filter(([, v]) => v > 0);
  if (EPOCH_DUMP) {
    writeFileSync(
      EPOCH_DUMP,
      'night,epochStartMs,jitterMs,rmssdFinger,rmssdEcg,sdnnFinger,sdnnEcg,rmssdBiasPct,sdnnBiasPct,nFinger,nEcg\n' +
        allEp.map((e) => [e.night, e.t, e.jitter, e.rmF, e.rmE, e.sdF, e.sdE, e.rmBiasPct, e.sdBiasPct, e.nF, e.nE].join(',')).join('\n') +
        '\n'
    );
    console.log(`  per-epoch rows written    ${allEp.length} to ${EPOCH_DUMP}   [NOT a repository artifact — per-night records]`);
  }
  console.log(`  epochs with no HRV pair   ${drops.length ? drops.map(([k2, v]) => `${v} ${k2}`).join(' · ') : 'none'}   (of the ${kept} epochs the jitter arm scored)`);
  console.log(
    '\n  The per-epoch population is NOT the jitter population: an epoch can carry a jitter and no\n' +
      '  per-epoch HRV (it crosses a session boundary, or ECGDex refused its window for a clock seam).\n' +
      '  Both counts are printed, and a figure from one must not be read against a drop tally from the other.'
  );
}

printPopulation();
if (SQI_ARM) emitSqiVerdict(sqiReport(allEp));
/* §POOLING's verdict is LAST, so a run that asked for both arms still gets §3.4's exit code first —
   the same order `--fiducial` and `--sqi` already keep. */
if (POOLING) emitPoolingVerdict(poolingReport(allEp));
if (RETENTION) emitRetentionVerdict(retentionReport(allEp));
