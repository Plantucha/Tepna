/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * pat-window-oracle.mjs — PAT-ROOT-CAUSE-FORENSICS §11/§13: is there signal under the window?
 *
 * PAT-FORENSICS-WINDOW-REGIMES measured that on 37 % of channel-nights the accepted-lag distribution
 * is indistinguishable from UNIFORM over the acceptance window `[PHYS_LO, PHYS_HI] = [200, 650]` —
 * SD matches 450/√12 = 129.9, the median sits on the window midpoint, and a channel broken by two
 * orders of magnitude reports the same SD as a healthy one. That says the reported SD is a constant
 * of the estimator. It does NOT say whether a real, narrow lag exists underneath it.
 *
 * ┌─ THE CIRCULARITY THIS DESIGN EXISTS TO AVOID ────────────────────────────────────────────────┐
 * │ The tempting experiment — find each night's lag mode, put a narrow window round it, report the │
 * │ resulting SD — is RIGGED. Fitting a window to the data's own mode and then measuring spread    │
 * │ inside that window guarantees a smaller number whether or not any signal exists. It would      │
 * │ "recover" a lag from pure noise.                                                              │
 * │                                                                                              │
 * │ So the window is chosen OUT OF SAMPLE: the mode is estimated on the night's FIRST half and     │
 * │ applied, untouched, to the SECOND half. A narrow SD in the second half is then earned rather   │
 * │ than fitted — no beat used to place the window contributes to the statistic scoring it.        │
 * └──────────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * TWO CONTROLS, both required for the result to mean anything:
 *   · FULL-WINDOW on the SAME second half — the status quo, so the comparison is within-night.
 *   · CIRCULAR-SHIFT NULL — the PPG train rotated by a large offset destroys any true R↔foot
 *     correspondence while preserving every marginal (beat rate, foot density, artefact structure).
 *     If the narrow window "recovers" a tight lag from the shifted train too, it is fitting noise
 *     and the whole design is refuted. THIS IS THE ASSERTION THAT MATTERS.
 *
 *     ⚠️ THE SHIFT NULL RELIES ON BEAT-INTERVAL IRREGULARITY, and the selftest found this the hard
 *     way. Against a PERFECTLY PERIODIC beat train a rotation is not a null at all: with RR = 900 ms
 *     and a 37000 ms shift, 37000 mod 900 = 100, so every foot lands a constant 100 ms from its R and
 *     the "destroyed" correspondence is perfectly intact. The first version of this selftest planted
 *     a metronome and the null beat the real arm. Real HRV supplies the irregularity that makes the
 *     rotation valid — but the assumption is load-bearing, so it is stated rather than assumed, and
 *     the selftest now plants an irregular train on purpose.
 *
 * PRE-STATED BANDS (closed, declared before the first run):
 *   out-of-sample SD <= 20 ms  -> SIGNAL RECOVERED (above the ~11 ms sensor floor this campaign
 *                                 measured, and well under the 60 ms bar)
 *              20 < SD < 60    -> PARTIAL
 *                   SD >= 60   -> NO RECOVERY
 *   AND the null must be beaten: a night counts as recovered only if its real SD is lower than its
 *   own shifted-null SD. A band pass with no null separation is reported as NOT recovered.
 *
 * THE MODE IS A FIRST-HALF PROPERTY, AND SO IS THE DECISION TO SCORE THE NIGHT (2026-10-19,
 * residue `2026-09-14-oracle-mode-not-stable-across-halves`). The out-of-sample design estimates the
 * mode on half A, which is what makes the second-half SD earned — and it also means the PHYS
 * admissibility test above reads half A alone. Measured over both capture trees on 2026-09-14, the
 * halves disagree on ~90 % of scored nights by a median 120–130 ms, and 2026-08-12 lands at 315 ms
 * (admissible) on its first half against 195 ms (below PHYS_LO) on its second: the night is SIGNAL
 * RECOVERED or an ARTIFACT REFUSAL by which half a reader takes. Every verdict therefore carries an
 * `admissibility` class — `both-in` · `A-in-B-out` · `A-out-B-in` · `both-out` · `null` for a night
 * with no second-half mode — the run counts the classes, and `result.halvesAdmissibility` carries
 * the counts.
 *   ⚠️ WHAT THIS DOES NOT CLAIM. It moves no bar and no threshold: the status, the criterion and
 * every tally bucket are exactly what they were, and a flipped night is still scored on its
 * first-half mode. It states which nights that choice decides, so a consumer quoting one cannot be
 * unaware that the other half disagrees. Whether a flip should REFUSE is an acceptance-layer call,
 * and the acceptance layer is `PPG-FOOT-PLACEMENT` §4a, not this tool.
 *
 * MODE SEARCH IS DELIBERATELY WIDER THAN THE PHYS WINDOW (0–2000 ms). Searching inside [200, 650]
 * would inherit the very censoring under test — the mode has to be free to land outside it, which is
 * the case PAT-WINDOW-CENSORING records (one night at a median lag of 831 ms, 95.9 % above PHYS_HI).
 *
 * Usage:
 *   node tools/pat-window-oracle.mjs --selftest
 *   node tools/pat-window-oracle.mjs --dir <captures root> [--half-width 100] [--fiducial foot|cfd|half] [--ecg-axis linear|counter|piecewise] [--no-ecg-refine]
 * ══════════════════════════════════════════════════════════════════════════════════════════════ */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from 'node:fs';
import { execSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgv, isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { exitFor } from './verdict-exit.mjs';
import { NIGHT_RE, coverageIdentity, notANight, populationVerdict, producedByOf, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';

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

const HERE = dirname(fileURLToPath(import.meta.url));
export const PHYS_LO = 200;
export const PHYS_HI = 650;
export const MODE_SEARCH_MAX = 2000; // wider than the PHYS window ON PURPOSE — see header
export const BIN_MS = 10;
export const BAND_RECOVERED = 20;
export const BAND_PARTIAL = 60;

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
export function sd(a) {
  if (a.length < 2) return Number.NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1));
}

/* All R→foot lags in [0, MODE_SEARCH_MAX], nearest-forward foot only (no window applied).
   ∅ THE BEATS THIS WALK NEVER PAIRED WERE IN NO COUNT. Two shapes leave a beat out of `out`, and
   both are absence of the quantity rather than a measurement of it:
     · no foot at all after the beat, or the first one further away than `maxMs`;
     · the foot pointer `j` does not advance past a used foot, so a beat whose OWN foot is missing
       pairs with the NEXT beat's foot — one foot serving two beats. That lag is a neighbour's
       measurement standing in for an absent one, and the mode histogram took it as real.
   The lag array is UNCHANGED, deliberately: every committed number reproduces byte-for-byte, and
   `acceptWithin` keeps its population. The counts ride an OPTIONAL tally the caller owns, which is
   the pattern `readRunsSidecar(…, { tally })` already uses in this file — reduced coverage
   annotates, a discontinuity refuses (owner ruling 2026-09-17), and a shared foot is coverage.
   Shrike report 390 A1. */
export function rawLags(rTimes, fTimes, maxMs = MODE_SEARCH_MAX, opts = {}) {
  const out = [];
  const t = opts && opts.tally ? opts.tally : null;
  if (t) {
    t.beats = rTimes.length;
    t.paired = 0;
    t.noFootAfter = 0;
    t.beyondMax = 0;
    t.sharedFoot = 0;
  }
  let j = 0;
  let lastJ = -1;
  for (const r of rTimes) {
    while (j < fTimes.length && fTimes[j] < r) j++;
    if (j < fTimes.length) {
      const lag = fTimes[j] - r;
      if (lag >= 0 && lag <= maxMs) {
        out.push(lag);
        if (t) {
          t.paired++;
          if (j === lastJ) t.sharedFoot++;
        }
        lastJ = j;
      } else if (t) t.beyondMax++;
    } else if (t) t.noFootAfter++;
  }
  return out;
}

/* Histogram mode over BIN_MS bins, smoothed by a 3-bin box so a single spike cannot win. */
export function lagMode(lags, maxMs = MODE_SEARCH_MAX) {
  if (lags.length < 30) return null;
  const nb = Math.ceil(maxMs / BIN_MS);
  const h = new Float64Array(nb);
  for (const l of lags) h[Math.min(nb - 1, Math.floor(l / BIN_MS))]++;
  let best = -1;
  let bestI = -1;
  for (let i = 1; i < nb - 1; i++) {
    const v = h[i - 1] + h[i] + h[i + 1];
    if (v > best) {
      best = v;
      bestI = i;
    }
  }
  return bestI < 0 ? null : (bestI + 0.5) * BIN_MS;
}

export function acceptWithin(lags, lo, hi) {
  return lags.filter((l) => l >= lo && l <= hi);
}

/* Rotate the foot train by `shiftMs`, wrapping within its own span: destroys R<->foot
   correspondence while preserving every marginal. */
export function circShift(fTimes, shiftMs) {
  if (!fTimes.length) return [];
  const t0 = fTimes[0];
  const span = fTimes[fTimes.length - 1] - t0 || 1;
  return fTimes.map((t) => t0 + ((((t - t0 + shiftMs) % span) + span) % span)).sort((a, b) => a - b);
}

export function band(x, nullSd) {
  if (!(x >= 0)) return 'UNDEFINED';
  /* A NULL ARM WITH NO SPREAD WAS NOT MEASURED, so the control decides nothing. `sd` gives NaN below
     two lags, and that read as "null not beaten", a miss on a control the run never had (904 S3). */
  if (!Number.isFinite(nullSd)) return 'UNDEFINED';
  const beatsNull = x < nullSd;
  if (!beatsNull) return 'NO RECOVERY (null not beaten)';
  if (x <= BAND_RECOVERED) return 'SIGNAL RECOVERED';
  if (x < BAND_PARTIAL) return 'PARTIAL';
  return 'NO RECOVERY';
}

/* ── COHERENCE: WHICH STRETCH DOES THE NIGHT'S ONE SPREAD DESCRIBE? ───────────────────────────────
   Measured 2026-11-07 on 2026-08-17 (board #4051). That night pairs ONE PPG candidate of 344 with
   its ECG, over 5.03 h of a 5.04 h record, so the pair is forced and right. Its published narrowSd
   of 18.0 at n=1700 is a real figure — and so is the 58.5 the same code reads over the whole
   overlap, because the two are NOT the same quantity. Binned by quarter hour, the R→foot lag holds
   an IQR of 15 to 26 ms for 75 minutes and then opens to 509 ms, its median wandering 400 to 735 ms.
   Slicing the trains and re-running `oracleNight` measures both ends: the first 75 minutes score
   narrowSd 21.7 at n=1915 with fullSd 19.3, the whole overlap 58.5 with fullSd 131.4.

   So the night carries TWO REGIMES and the oracle publishes one spread over it. Owner ruling
   2026-09-17 (§∅) splits the two cases: a DISCONTINUITY refuses, reduced COVERAGE annotates. This
   census ANNOTATES. It moves no verdict and no published number — it states what the published
   number covers, and leaves refuse-versus-score to a later owner decision that can read it.

   §🧾 THE BAR IS PRE-STATED AND COMES FROM THE CONTROL NIGHT, NEVER FROM 08-17. The control
   2026-08-12 holds quarter-hour bins between 8 and 25 ms, so `COH_IQR_MAX` is that control's worst
   bin doubled. A bar read off the night it judges would be UNKNOWN, not PASS.

   §∅ A BIN WITH TOO FEW LAGS IS `null`, NEVER INCOHERENT. A sparse bin was not measured, and
   calling it incoherent manufactures a finding out of absence. Such bins count as
   `binsUnjudgeable`, and the selftest asserts
   `binsCoherent + binsIncoherent + binsUnjudgeable === binsTotal`. */
export const COH_BIN_MS = 900000; // a quarter hour — the resolution the 08-17 census read
export const COH_IQR_MAX = 50; // ms, the control night's worst bin doubled
export const COH_BIN_MIN_N = 120; // lags below which a bin is UNJUDGEABLE, never incoherent

/* Linear-interpolated quantile over an ALREADY SORTED array. */
export function quantileSorted(s, q) {
  if (!s.length) return Number.NaN;
  if (s.length === 1) return s[0];
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (i - lo);
}

/* The census. Pure: it reads two trains and the run's own bounds, and writes nothing.
   `opts.mid` is `oracleNight`'s split, so the census can also report the stretch the night's
   spread was actually measured over. A bin that STRADDLES the split belongs to the earlier side —
   its first beat decides — so the scored count never claims a bin it only partly covers. */
export function coherenceCensus(rTimes, fTimes, opts = {}) {
  const binMs = opts.binMs ?? COH_BIN_MS;
  const iqrBar = opts.iqrBar ?? COH_IQR_MAX;
  const minN = opts.minN ?? COH_BIN_MIN_N;
  const maxMs = opts.maxMs ?? MODE_SEARCH_MAX;
  const mid = Number.isFinite(opts.mid) ? opts.mid : null;
  /* §∅ EVERY ABSENT FIELD IS `null` IN BOTH SHAPES, so a refused census serialises as a row that
     states its absence rather than a row that lost its fields. */
  const absent = {
    ok: false,
    binMs,
    iqrBar,
    minN,
    bins: [],
    binsTotal: null,
    binsCoherent: null,
    binsIncoherent: null,
    binsUnjudgeable: null,
    scoredBins: null,
    scoredCoherent: null,
    coveredMin: null,
    coherentMin: null,
    longestRunMin: null
  };
  if (!rTimes.length || !fTimes.length) return { ...absent, reason: 'empty-train' };
  /* `rawLags` returns lags WITHOUT their beat times, so this walk keeps its own: the bin a lag
     belongs to is a property of WHEN its beat happened, and that return value drops it. */
  const t0 = rTimes[0];
  const byBin = new Map();
  let first = null;
  let last = null;
  let j = 0;
  for (const r of rTimes) {
    while (j < fTimes.length && fTimes[j] < r) j++;
    if (j >= fTimes.length) break;
    const lag = fTimes[j] - r;
    if (!(lag >= 0 && lag <= maxMs)) continue;
    const k = Math.floor((r - t0) / binMs);
    let b = byBin.get(k);
    if (!b) {
      b = { lags: [], inScored: mid == null ? null : r >= mid, firstMs: r, lastMs: r };
      byBin.set(k, b);
    }
    b.lags.push(lag);
    b.lastMs = r;
    if (first == null) first = r;
    last = r;
  }
  if (!byBin.size) return { ...absent, reason: 'no-paired-lags' };
  const keys = Array.from(byBin.keys()).sort((a, b) => a - b);
  const bins = [];
  let binsCoherent = 0;
  let binsIncoherent = 0;
  let binsUnjudgeable = 0;
  let coherentMin = 0;
  let run = 0;
  let longest = 0;
  let prevK = null;
  for (const k of keys) {
    /* A GAP IN THE RECORDING BREAKS THE RUN. Two coherent bins either side of a missing quarter
       hour are not one 45-minute stretch of the quantity — §∅'s discontinuity, at bin resolution. */
    if (prevK != null && k !== prevK + 1) run = 0;
    prevK = k;
    const b = byBin.get(k);
    const srt = b.lags.slice().sort((x, y) => x - y);
    const iqr = quantileSorted(srt, 0.75) - quantileSorted(srt, 0.25);
    const coherent = srt.length >= minN ? iqr <= iqrBar : null;
    /* 🔴 A BIN'S MINUTES ARE ITS OWN SIGNAL, NEVER ITS NOMINAL WIDTH. Counting a bin as a full
       quarter hour made the FIRST live run print `longest run 180 min of 166 covered` on the
       control night — a figure larger than the span it describes, because the last bin is partial
       and a recording does not end on a bin boundary. Measured 2026-11-07, before this unit's
       first push. `coherentMin` and `longestRunMin` now sum each bin's first-to-last paired beat,
       so neither can exceed `coveredMin`, and the selftest holds that bound. */
    const spanMin = (b.lastMs - b.firstMs) / 60000;
    if (coherent === true) {
      binsCoherent += 1;
      coherentMin += spanMin;
      run += spanMin;
      if (run > longest) longest = run;
    } else {
      if (coherent === false) binsIncoherent += 1;
      else binsUnjudgeable += 1;
      run = 0;
    }
    bins.push({ fromMin: (k * binMs) / 60000, spanMin, n: srt.length, median: quantileSorted(srt, 0.5), iqr, coherent, inScored: b.inScored });
  }
  const scored = mid == null ? null : bins.filter((b) => b.inScored === true);
  return {
    ok: true,
    reason: null,
    binMs,
    iqrBar,
    minN,
    bins,
    binsTotal: bins.length,
    binsCoherent,
    binsIncoherent,
    binsUnjudgeable,
    scoredBins: scored == null ? null : scored.length,
    scoredCoherent: scored == null ? null : scored.filter((b) => b.coherent === true).length,
    coveredMin: (last - first) / 60000,
    coherentMin,
    longestRunMin: longest
  };
}

/* One human line beside the night's own row. The machine reader takes the same figures off
   `jsonRow`; this one is for the person reading the table. */
export function cohLine(coh) {
  if (!coh) return null;
  if (!coh.ok) return `coherence: NOT MEASURED — ${coh.reason}`;
  const q = (coh.binMs / 60000).toFixed(0);
  const sc = coh.scoredBins == null ? '' : ` · scored stretch ${coh.scoredCoherent} of ${coh.scoredBins}`;
  return `coherence: ${coh.binsCoherent} of ${coh.binsTotal} ${q}-min bin(s) at or under ${coh.iqrBar} ms IQR · ${coh.binsIncoherent} over it · ${coh.binsUnjudgeable} under ${coh.minN} lags · longest run ${coh.longestRunMin.toFixed(0)} min of ${coh.coveredMin.toFixed(0)} covered${sc}`;
}

/* One channel-night. Refuses — never throws — so a bad night cannot kill a corpus run.
   ⚠️ A refusal is NAMED: `{ refusal: '<reason>' }`, never a bare null. The bare-null era printed one
   fixed message ("too few beats") for five different causes, and the catch-swallowed variant of the
   same defect ate 2026-08-18's 8.6 s mid-file step on H_axis P2's first run (#2047) — a refusal
   eaten by a catch, in the tool whose #2044 verdict layer exists to stop exactly that class. The
   success shape is unchanged; a caller that must skip checks `res.refusal` (truthy object!). */
/* THE OVERLAP SPLIT, EXPORTED — residue `2026-09-02-oracle-split-duplicated`.
   `oracleNight` computed lo/mid/hi inline and did not export it, so `pat-ecg-axis-residual.mjs`
   re-stated the rule and said so in its own comment: "pat-window-oracle.mjs oracleNight does not
   export its split". That is the absent abstraction written down in the codebase's own hand.

   ⚠ THIS IS THE SPLIT ALONE, NOT A CALL INTO `oracleNight`. A consumer that only needs lo/mid/hi
   must not pay for mode-finding and the circular-shift null — that cost is exactly why the copy was
   made, and routing consumers through `oracleNight` would earn a fifth copy rather than remove one.

   Returns `{ lo, mid, hi, rIn, rA, rB }` or `{ refusal }`. The refusals travel with it, so both
   callers inherit the self-evidencing message rather than one of them degrading to a bare null. */
export function overlapSplit(rTimes, fTimes) {
  const lo = Math.max(rTimes[0], fTimes[0]);
  const hi = Math.min(rTimes[rTimes.length - 1], fTimes[fTimes.length - 1]);
  if (!(hi > lo)) {
    /* SELF-EVIDENCING REFUSAL (FOLLOWUPS §5). "no overlap" used to be the bare phrase, and it was
       read as a capture-session fact when it was in fact the tool pairing the LARGEST fragment of
       each stream instead of the most-overlapping pair. This line carries the measurement that
       distinguishes the two, so nobody has to re-derive it: the two trains' own extents and the gap
       between them. */
    const hhmm = (t) => new Date(t).toISOString().slice(11, 16);
    const gapMin = Math.round((lo - hi) / 60000);
    return {
      refusal: `no overlap between the two trains (R ${hhmm(rTimes[0])}–${hhmm(rTimes[rTimes.length - 1])} vs feet ${hhmm(fTimes[0])}–${hhmm(fTimes[fTimes.length - 1])}; disjoint by ${gapMin} min)`
    };
  }
  const rIn = rTimes.filter((t) => t >= lo && t <= hi);
  /* ∅ THE SPLIT CLIPPED THE R TRAIN ALONE, and the foot train's population inside the same overlap
     went unnamed. A reader held `rIn` against the whole night and could not see that the feet thinned
     out over the same window — which is the one condition under which `rawLags` starts handing a beat
     its neighbour's foot. Reported, never used to clip: clipping the feet would move every committed
     mode. Shrike report 390 A1. */
  const fIn = fTimes.filter((t) => t >= lo && t <= hi).length;
  if (rIn.length < 200) return { refusal: `too few R beats in the overlap (${rIn.length}; need 200)`, rIn: rIn.length, fIn };
  const mid = rIn[Math.floor(rIn.length / 2)];
  const rA = rIn.filter((t) => t < mid);
  const rB = rIn.filter((t) => t >= mid);
  if (rA.length < 100 || rB.length < 100) return { refusal: `too few beats per half (A=${rA.length}, B=${rB.length}; need 100 each)`, rIn: rIn.length, fIn };
  return { lo, mid, hi, rIn, rA, rB, fIn };
}

/* `searchMax` exists to ASK A QUESTION, not to tune anything: does the returned mode depend on the
   interval it is searched in? `PPG-FOOT-PLACEMENT` §4a's invariance evidence sweeps `--half-width`,
   the band drawn AROUND the mode — a different parameter, never this one. Defaults to
   `MODE_SEARCH_MAX`, so every committed number reproduces byte-for-byte. */
export function oracleNight(rTimes, fTimes, halfWidth, searchMax = MODE_SEARCH_MAX) {
  if (rTimes.length < 200 || fTimes.length < 200) return { refusal: `too few beats (r=${rTimes.length}, f=${fTimes.length}; need 200 each)` };
  /* 🔴 SPLIT ON THE OVERLAP, NOT ON THE ECG'S OWN EXTENT.
     This used to take `mid` from the middle of `rTimes` and score out-of-sample on everything after it.
     Out-of-sample scoring is right; splitting on ONE stream's extent while scoring against the OTHER is
     not — the quantity this tool measures is a cross-device relationship, and that exists only where
     both streams exist.
     Measured 2026-09-01, and it silently zeroed six corpus nights: where the PPG covers only the early
     part of a long ECG record, the entire scored half lands AFTER the PPG ended.
       2026-08-12  split@00:39:56  PPG ends@23:40:24  rB=12967 beats, 0 inside the PPG span
       2026-08-15  split@02:25:35  PPG ends@00:14:40  rB=12513 beats, 0 inside the PPG span
       2026-08-13  split@01:48:08  PPG ends@04:03:26  rB= 7844 beats, 7794 inside  (this one worked)
     Those six reported `UNDEFINED (n=0)`, which reads as a data verdict and was a TOOL REFUSAL. The
     discriminator was the span ratio: ~1.0 keeps the scored half inside, 0.25–0.45 puts it wholly
     outside. */
  const _split = overlapSplit(rTimes, fTimes);
  if (_split.refusal) return { refusal: _split.refusal };
  const { lo, hi, mid, rA, rB, fIn } = _split;

  /* ∅ ONE TALLY PER REAL ARM. The null arm runs on a rotated foot train and its coverage says
     nothing about the night, so it carries none. */
  const tA = {};
  const tB = {};
  const mode = lagMode(rawLags(rA, fTimes, searchMax, { tally: tA }), searchMax); // FIRST half only — out of sample
  if (mode == null)
    return {
      refusal: `no mode — fewer than 30 first-half lags in the search range (${tA.paired} of ${tA.beats} first-half beats paired)`,
      nA: tA.beats ?? null,
      nLagsA: tA.paired ?? null
    };

  const lagsB = rawLags(rB, fTimes, searchMax, { tally: tB });
  const narrow = acceptWithin(lagsB, mode - halfWidth, mode + halfWidth);
  const full = acceptWithin(lagsB, PHYS_LO, PHYS_HI);

  /* NULL: same procedure end to end on a rotated foot train — mode re-estimated on its first half
     too, so the null gets exactly the advantages the real arm gets. */
  const shifted = circShift(fTimes, 37000);
  const modeN = lagMode(rawLags(rA, shifted, searchMax), searchMax);
  const narrowN = modeN == null ? [] : acceptWithin(rawLags(rB, shifted, searchMax), modeN - halfWidth, modeN + halfWidth);

  /* SECOND-half mode, diagnostic only (scores nothing): the out-of-sample invariance check a
     consumer can read off the verdict line. The mode itself is w-INVARIANT by construction — it is
     estimated from raw lags before any window is applied — which is exactly why it, and not the
     w-dependent band label, is the quotable location statistic (#2029's consumer hazard: 2026-08-17
     read NO RECOVERY at w=300 while recovering the identical 215 ms). */
  const modeB = lagMode(lagsB, searchMax);

  return {
    /* THE SPLIT TRAVELS WITH THE RESULT (2026-09-02). #2034 moved this split onto the OVERLAP of the
       two trains, but only inside this function — it was not returned, so every sibling tool kept
       computing the pre-fix `R[floor(R.length/2)]` on the ECG's extent alone and silently diverged
       from the oracle it was reading `mode` from. Returning the split is the repair; a consumer
       recomputing it is the defect, because the next fix here would desynchronise them again. */
    lo,
    mid,
    hi,
    mode,
    modeB,
    nB: rB.length,
    /* ∅ WHAT THE SCORED HALF ACTUALLY OFFERED. `narrowN` and `fullN` are counts of ACCEPTED lags,
       and the only denominator beside them was `nB` — the beats in the half, not the beats that
       produced a lag at all. These four name the gap: paired, unpaired for want of any foot, a foot
       further away than the search bound, and a beat that took the next beat's foot.
       Shrike report 390 A1. */
    nLagsB: tB.paired ?? null,
    nBNoFootAfter: tB.noFootAfter ?? null,
    nBBeyondMax: tB.beyondMax ?? null,
    nBSharedFoot: tB.sharedFoot ?? null,
    nA: tA.beats ?? null,
    nLagsA: tA.paired ?? null,
    fIn: fIn ?? null,
    narrowN: narrow.length,
    narrowSd: sd(narrow),
    fullN: full.length,
    fullSd: sd(full),
    nullN: narrowN.length,
    nullSd: sd(narrowN),
    modeN,
    modeNInPhys: modeN != null && modeN >= PHYS_LO && modeN <= PHYS_HI,
    modeInPhys: mode >= PHYS_LO && mode <= PHYS_HI,
    /* HALF-DEPENDENT ADMISSIBILITY (residue `2026-09-14-oracle-mode-not-stable-across-halves`).
       `modeInPhys` decides whether a night is scored at all, and the mode it tests is the FIRST
       half's by construction. Running the same test on `modeB` is the one number that says whether
       that decision is a property of the NIGHT or of which half was estimated: 2026-08-12 returns
       315 ms (admissible) on its first half and 195 ms (below PHYS_LO) on its second, so the night
       is SIGNAL RECOVERED or an ARTIFACT REFUSAL depending on a choice nothing surfaced.
       §∅ — no second-half mode is `null` here, never `false`: an unmeasured admissibility is not an
       inadmissible one. */
    modeBInPhys: modeB == null ? null : modeB >= PHYS_LO && modeB <= PHYS_HI
  };
}

/* ── THE VERDICT LAYER — a recovered mode outside PHYS is REFUSED, not scored ─────────────────────
   PAT-FORENSICS-WINDOW-ORACLE §"The 5 out-of-window modes" recorded the class as a candidate and
   left refuse-vs-flag to the owner-decision layer; decided 2026-09-01 (owner's deputy): REFUSE.
   A 25 ms or 1245 ms "PAT" is not a transit time — chest-ECG→arm transit cannot physically sit
   outside [PHYS_LO, PHYS_HI] — so whatever the narrow window recovered there is an ALIGNMENT
   artifact, and handing it a band verdict is fabricated authority: the same discipline `hostAxis`
   applies when CK_AXIS_MAX_PPM is exceeded. The mode is still QUOTED in the refusal (diagnostic —
   the number a debugger needs), it just cannot be consumed as a PAT verdict. The refusal keys on the
   PHYS band [200, 650], NOT the ratified 200–500 acceptance rail: the rail is the acceptance layer's
   sanity band for signal nights, while this refusal is about physical impossibility — a mode in
   (500, 650] is suspect but arguable, and stays the acceptance layer's call. */
export function oracleVerdict(res) {
  if (!res) return null;
  /* The class travels with EVERY verdict, the refusals included: a night refused on its first-half
     mode whose second half IS admissible is half-dependent in the other direction, and that is a
     property of the refusal rather than an absence of one. Five values and no sixth — four classes
     plus `null` for "there is no second-half mode", which is an ABSENCE and never `both-in`. */
  const admissibility = res.refusal || res.modeBInPhys == null ? null : res.modeInPhys === res.modeBInPhys ? (res.modeInPhys ? 'both-in' : 'both-out') : res.modeInPhys ? 'A-in-B-out' : 'A-out-B-in';
  /* A named refusal propagates AS its name — the whole point. It gets its own tally bucket so a
     corpus report says how many nights refused and why, instead of folding them into a data verdict
     or (worse) into silence. */
  if (res.refusal) return { refused: true, label: `⊘ REFUSED — ${res.refusal}`, tallyKey: 'REFUSED', halves: null, admissibility: null };
  const halves = res.modeB == null ? 'halves: B-mode n/a' : Math.abs(res.modeB - res.mode) <= BIN_MS ? 'halves ≡' : `halves ${res.mode.toFixed(0)}→${res.modeB.toFixed(0)} ⚠`;
  const halfDep =
    admissibility === 'A-in-B-out'
      ? ` ⚠ PHYS admissibility is HALF-DEPENDENT — B-mode ${res.modeB.toFixed(0)} ms is outside PHYS ${PHYS_LO}–${PHYS_HI}`
      : admissibility === 'A-out-B-in'
        ? ` ⚠ PHYS admissibility is HALF-DEPENDENT — B-mode ${res.modeB.toFixed(0)} ms is INSIDE PHYS ${PHYS_LO}–${PHYS_HI}`
        : '';
  if (!res.modeInPhys)
    return {
      refused: true,
      label: `ARTIFACT REFUSAL — mode ${res.mode.toFixed(0)} ms outside PHYS ${PHYS_LO}–${PHYS_HI} (alignment artifact; mode diagnostic only, not a PAT)${halfDep}`,
      tallyKey: 'ARTIFACT REFUSAL',
      halves,
      admissibility
    };
  const b = band(res.narrowSd, res.nullSd);
  return {
    refused: false,
    label: `${b} · mode ${res.mode.toFixed(0)} ms (w-invariant, ${halves}); band label is w-dependent${halfDep}`,
    tallyKey: b,
    halves,
    admissibility
  };
}

/* A width in ms from the command line. Text and 0 give a band that no beat can be in, and the night then
   reads as bad data. So the run refuses. */
const widthOk = (v) => Number.isFinite(v) && v > 0;

/* START THE TOOL ITSELF. A leg over a helper stays green when nobody calls the helper, so these legs read
   the exit code AND the words of a child: exit 2 alone can come from another refusal. The folder holds one
   made-up night with no signal file, so a lost guard never reaches a real night. */
function withOwnRuns(use) {
  const root = mkdtempSync(join(tmpdir(), 'pat-selftest-'));
  mkdirSync(join(root, '2020-01-01'));
  try {
    use((...args) => {
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--dir', root, ...args], { encoding: 'utf8', timeout: 60000 });
      return { code: r.status, err: r.stderr, out: r.stdout };
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (c, m) => {
    ran += 1;
    if (!c) fails.push(m);
  };
  /* A PLANTED TRUE LAG of 300 ms with 8 ms jitter must be recovered. */
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2;
  /* IRREGULAR on purpose — a metronome defeats the circular-shift null (see header). */
  const R = [];
  let t = 0;
  for (let i = 0; i < 1200; i++) {
    t += 900 + rnd() * 260;
    R.push(t);
  }
  const F = R.map((r) => r + 300 + rnd() * 14).sort((a, b) => a - b);
  /* ── THE SPLIT HAS ONE DEFINITION ────────────────────────────────────────────────────────────
     Residue `2026-09-02-oracle-split-duplicated`: `pat-ecg-axis-residual.mjs` carried its own copy
     of this rule because the oracle did not export it. It does now, and these two assertions are
     what keep the copy from coming back.

     ASYMMETRIC ON PURPOSE — the feet train starts LATER than the R train and ends LATER, so `lo`
     comes from the feet and `hi` from the R beats. An implementation that took both endpoints from
     one train would agree with a symmetric plant and disagree here, so the asymmetry is the whole
     test. lo/mid/hi are asserted DISTINCT first: if the plant ever degenerated so two of them
     coincided, the equality below could pass while comparing nothing. */
  const Fasym = F.slice(200);
  const sp = overlapSplit(R, Fasym);
  ok(!sp.refusal, `asymmetric plant must split, got refusal: ${sp.refusal}`);
  const rv = (status, checked) => runExit({ status, population: { checked } });
  ok(rv('NOT_RUN', 0) === 2 && rv('UNDERPOWERED', 0) === 2, 'a run that scored no unit exits 2, whatever its status says');
  ok(rv('UNDERPOWERED', 3) === 0 && rv('FAIL', 3) === 1 && rv('PASS', 3) === 0, 'CONTROL: a run that scored units exits with its verdict');
  ok(sp.lo === Fasym[0], `lo must come from the FEET train (${sp.lo} vs ${Fasym[0]})`);
  ok(sp.hi === R[R.length - 1], `hi must come from the R train (${sp.hi} vs ${R[R.length - 1]})`);
  ok(sp.lo !== sp.mid && sp.mid !== sp.hi && sp.lo !== sp.hi, `lo/mid/hi must be DISTINCT, got ${sp.lo}/${sp.mid}/${sp.hi}`);
  const resAsym = oracleNight(R, Fasym, 100);
  ok(!resAsym.refusal, `asymmetric plant must yield an oracle result, got: ${resAsym.refusal}`);
  ok(
    resAsym.lo === sp.lo && resAsym.mid === sp.mid && resAsym.hi === sp.hi,
    `the exported split must equal oracleNight's own: ${sp.lo}/${sp.mid}/${sp.hi} vs ${resAsym.lo}/${resAsym.mid}/${resAsym.hi}`
  );
  /* ⚠ THE MIRROR PLANT, AND IT IS NOT OPTIONAL. The plant above has the feet ending AFTER the R
     beats, so `min(R.last, F.last)` IS `R.last` — a mutation that takes `hi` from the R train alone
     is behaviour-preserving there and passes every assertion above. Measured: planting exactly that
     left the selftest at 27/27. One asymmetric case constrains ONE endpoint; catching both needs
     both directions. Here the feet start BEFORE and end BEFORE, so `lo` comes from the R train and
     `hi` from the feet — the exact mirror. */
  const Rmirror = R.slice(100);
  const Fmirror = F.slice(0, 1000);
  const spM = overlapSplit(Rmirror, Fmirror);
  ok(!spM.refusal, `mirror plant must split, got refusal: ${spM.refusal}`);
  ok(spM.lo === Rmirror[0], `mirror lo must come from the R train (${spM.lo} vs ${Rmirror[0]})`);
  ok(spM.hi === Fmirror[Fmirror.length - 1], `mirror hi must come from the FEET train (${spM.hi} vs ${Fmirror[Fmirror.length - 1]})`);
  ok(spM.lo !== spM.mid && spM.mid !== spM.hi && spM.lo !== spM.hi, `mirror lo/mid/hi must be DISTINCT, got ${spM.lo}/${spM.mid}/${spM.hi}`);
  const resM = oracleNight(Rmirror, Fmirror, 100);
  ok(!resM.refusal, `mirror plant must yield an oracle result, got: ${resM.refusal}`);
  ok(resM.lo === spM.lo && resM.mid === spM.mid && resM.hi === spM.hi, `mirror: exported split must equal oracleNight's own: ${spM.lo}/${spM.mid}/${spM.hi} vs ${resM.lo}/${resM.mid}/${resM.hi}`);

  /* AND THE COPY IS GONE. Source-scanned rather than trusted: the consumer must not re-state the
     rule. `overlapSplit` appearing there is the import; `Math.max(rTimes[0]` would be a second
     definition. */
  {
    const consumer = join(HERE, 'pat-ecg-axis-residual.mjs');
    const src = existsSync(consumer) ? readFileSync(consumer, 'utf8') : '';
    ok(src.length > 0, 'the consumer file is readable (a missing file would vacuously pass the next two)');
    ok(!/const lo = Math\.max\(rTimes\[0\]/.test(src), 'pat-ecg-axis-residual.mjs must NOT re-define the split rule');
    ok(/overlapSplit/.test(src), 'pat-ecg-axis-residual.mjs must consume the exported overlapSplit');
  }

  const res = oracleNight(R, F, 100);
  ok(res !== null, 'planted night yields a result');
  ok(Math.abs(res.mode - 300) <= 15, `mode found near 300, got ${res?.mode}`);
  ok(res.narrowSd < 20, `planted 8 ms jitter must recover under 20 ms, got ${res?.narrowSd?.toFixed(2)}`);
  ok(band(res.narrowSd, res.nullSd) === 'SIGNAL RECOVERED', `planted signal must read RECOVERED, got ${band(res.narrowSd, res.nullSd)}`);
  ok(band(10, Number.NaN) === 'UNDEFINED' && band(10, null) === 'UNDEFINED', 'a null arm with no spread is UNDEFINED, never "null not beaten" (904 S3)');
  ok(band(10, 5) === 'NO RECOVERY (null not beaten)', 'CONTROL: a measured null that the narrow SD does not beat is still a miss');

  /* ∅ 390 A1 — the beats the lag walk never paired are COUNTED, and the lag array is unchanged. */
  {
    const t = {};
    const lagsNoTally = rawLags([1000, 2000, 3000], [1300, 2300, 3300], 2000);
    const lags = rawLags([1000, 2000, 3000], [1300, 2300, 3300], 2000, { tally: t });
    ok(JSON.stringify(lags) === JSON.stringify(lagsNoTally), 'a tally does not change the lags');
    ok(JSON.stringify(lags) === '[300,300,300]', `clean pairing is unchanged, got ${JSON.stringify(lags)}`);
    ok(t.beats === 3 && t.paired === 3, `every beat paired: ${t.paired} of ${t.beats}`);
    ok(t.sharedFoot === 0 && t.noFootAfter === 0 && t.beyondMax === 0, 'a clean train leaves no shortfall');

    /* A beat whose own foot is missing takes the NEXT beat's foot — the shape the mode read as real. */
    const t2 = {};
    const shared = rawLags([1000, 2000], [2300], 2000, { tally: t2 });
    ok(JSON.stringify(shared) === '[1300,300]', `the walk still pairs both beats to one foot, got ${JSON.stringify(shared)}`);
    ok(t2.sharedFoot === 1, `the second beat on the same foot is counted, got ${t2.sharedFoot}`);

    /* No foot at all after the beat, and a foot beyond the search bound, are different facts. */
    const t3 = {};
    rawLags([1000, 9000], [1300], 2000, { tally: t3 });
    ok(t3.noFootAfter === 1 && t3.paired === 1, `a beat past the last foot is counted: ${JSON.stringify(t3)}`);
    const t4 = {};
    rawLags([1000], [9000], 2000, { tally: t4 });
    ok(t4.beyondMax === 1 && t4.paired === 0, `a foot beyond the bound is counted apart: ${JSON.stringify(t4)}`);
    const t5 = {};
    rawLags([], [1000], 2000, { tally: t5 });
    ok(t5.beats === 0 && t5.paired === 0, 'an empty beat train tallies zero, and does not throw');

    /* The split names the FOOT population inside the overlap, and still clips the R train alone. */
    const sp = overlapSplit(R, F);
    ok(sp.fIn > 0, `the overlap names its foot count, got ${sp.fIn}`);
    ok(sp.fIn === F.filter((x) => x >= sp.lo && x <= sp.hi).length, 'the foot count is the feet inside the overlap');
    ok(sp.rIn.length === R.filter((x) => x >= sp.lo && x <= sp.hi).length, 'the R train is still clipped to the overlap');
    const spShort = overlapSplit([0, 1, 2], [0, 1, 2]);
    ok(spShort.refusal != null && spShort.fIn === 3, `a refused split still names both populations, got ${JSON.stringify(spShort)}`);

    /* The scored half's own counts reach the result, so `narrowN` has a denominator. */
    ok(res.nLagsB != null && res.nLagsB <= res.nB, `the paired count rides the result: ${res.nLagsB} of ${res.nB}`);
    ok(res.nBSharedFoot != null, 'the shared-foot count rides the result');
    ok(res.fIn != null && res.fIn > 0, 'the overlap foot count rides the result');
    ok(res.nLagsA != null && res.nA != null, 'the mode arm reports its own population too');
  }

  /* THE CONTROL THAT MATTERS: feet with NO relation to R must NOT be recovered. */
  const Fnoise = R.map((r, i) => r + ((i * 6151) % 1900)).sort((a, b) => a - b);
  const res2 = oracleNight(R, Fnoise, 100);
  ok(res2 !== null, 'noise night yields a result');
  ok(
    band(res2.narrowSd, res2.nullSd) !== 'SIGNAL RECOVERED',
    `pure noise must NOT read RECOVERED, got ${band(res2.narrowSd, res2.nullSd)} (sd ${res2?.narrowSd?.toFixed(1)} vs null ${res2?.nullSd?.toFixed(1)})`
  );

  /* Uniform fill over the full window must reproduce 450/sqrt12, or the comparison arm is broken. */
  const u = [];
  for (let i = 0; i < 20000; i++) u.push(200 + (450 * i) / 20000);
  ok(Math.abs(sd(u) - 450 / Math.sqrt(12)) < 1.0, `uniform fill SD must be ~129.9, got ${sd(u).toFixed(2)}`);

  /* circShift preserves count and ordering. */
  const s = circShift([0, 100, 200, 300], 150);
  ok(s.length === 4 && s.every((x, i) => i === 0 || x >= s[i - 1]), 'circShift keeps count and sort order');

  /* ── ARTIFACT REFUSAL: a TIGHT lag outside PHYS must refuse, not read as a quotable verdict. ──
     The low plant is the load-bearing control, and it is asserted from BOTH sides: the band layer
     WOULD have said SIGNAL RECOVERED (proving the plant is tight enough that only the refusal — not
     an incidental score failure — is what catches it), and the verdict layer refuses it anyway. */
  const Flow = R.map((r) => r + 100 + rnd() * 14).sort((a, b) => a - b); // 100 ms < PHYS_LO
  const resLow = oracleNight(R, Flow, 100);
  ok(resLow !== null, 'low-plant night yields a result');
  ok(
    resLow !== null && band(resLow.narrowSd, resLow.nullSd) === 'SIGNAL RECOVERED',
    `low plant must be tight enough that the BAND layer alone would quote it (plant is seen), got ${resLow && band(resLow.narrowSd, resLow.nullSd)}`
  );
  const vLow = oracleVerdict(resLow);
  ok(vLow !== null && vLow.refused === true && /ARTIFACT REFUSAL/.test(vLow.label), `mode ${resLow?.mode?.toFixed(0)} < PHYS_LO must REFUSE, got ${vLow?.label}`);
  ok(vLow !== null && vLow.label.includes(`${resLow.mode.toFixed(0)} ms`), 'the refusal quotes the mode as diagnostic');
  /* The high plant needs lag < min RR or nearest-forward matching aliases it mod RR (beat trains
     align only mod one heartbeat): lag 1240 against RR 900±260 modes at ~285, not 1240. A slower
     train (RR 1500±300) makes a 700 ms lag — outside PHYS_HI, inside every interval — reachable. */
  const R2 = [];
  let t2 = 0;
  for (let i = 0; i < 900; i++) {
    t2 += 1500 + rnd() * 300;
    R2.push(t2);
  }
  const Fhigh = R2.map((r) => r + 700 + rnd() * 14).sort((a, b) => a - b); // 700 ms > PHYS_HI
  const resHigh = oracleNight(R2, Fhigh, 100);
  const vHigh = oracleVerdict(resHigh);
  ok(vHigh !== null && vHigh.refused === true, `mode ${resHigh?.mode?.toFixed(0)} > PHYS_HI must REFUSE, got ${vHigh?.label}`);
  /* In-band verdicts carry the mode + halves-invariance, and are NOT refused. */
  const vGood = oracleVerdict(res);
  ok(vGood !== null && vGood.refused === false && vGood.label.includes('mode') && vGood.label.includes('halves'), `in-PHYS verdict carries mode + invariance status, got ${vGood?.label}`);
  ok(res.modeB != null && Math.abs(res.modeB - res.mode) <= BIN_MS, `planted night's halves agree within one bin, got ${res.mode}→${res.modeB}`);

  /* ── THE DRIFTING PLANT: the halves check must FIRE, not merely be printed ────────────────────
     The assertion above is the only test of `modeB` in the tree, and it runs on a lag that is
     CONSTANT by construction (`r + 700 + rnd()*14`). `papers/null-calibration.html`'s addendum names
     that exact failure — *"a known-answer planted under the model's own assumptions is guaranteed to
     pass, however wrong the model is"* — and prescribes *"plant your known-answer under a model you
     are not assuming."* So a constant plant can tell us the diagnostic AGREES when the lag is fixed;
     it cannot tell us the diagnostic can SEE the lag move, which is the only thing it is for.

     That distinction stopped being academic on 2026-09-14: measured over both capture trees,
     `halves ≡` holds on 3/30 and 5/35 nights, median |modeB−mode| 130 / 120 ms, and EVERY
     SIGNAL RECOVERED night disagrees by 80–160 ms. The corpus says this quantity moves on ~90 % of
     nights while the one test of the machinery that reports it could not see movement at all.

     The plant drifts 300 → 620 ms over 900 beats — both endpoints inside PHYS, so the night is not
     refused for an unrelated reason, and the observed corpus magnitude is reproduced rather than an
     arbitrary one. Because the two half-modes sit near the centroids of their halves (~beat 225 and
     ~675), the expected separation is roughly half the total drift, ~160 ms. */
  const Fdrift = R2.map((r, i) => r + 300 + (i * 320) / 900 + rnd() * 14).sort((a, b) => a - b);
  const resDrift = oracleNight(R2, Fdrift, 100);
  ok(resDrift != null && !resDrift.refusal, `drifting plant yields a scored night, got ${resDrift?.refusal}`);
  ok(resDrift?.modeB != null, 'drifting plant yields a second-half mode');
  const dDrift = resDrift && resDrift.modeB != null ? Math.abs(resDrift.modeB - resDrift.mode) : 0;
  ok(dDrift > BIN_MS, `a DRIFTING lag must break halves-invariance — got ${resDrift?.mode}→${resDrift?.modeB} (Δ${dDrift})`);
  /* Magnitude, not merely direction: a check that fired on any 11 ms wobble would pass here by luck
     and still be blind to the 80–160 ms the corpus actually shows. */
  ok(dDrift >= 80, `…and by the planted magnitude, not a wobble — expected ~160 ms, got Δ${dDrift}`);
  /* The verdict LABEL is what a consumer reads, so assert the escalation reaches it. */
  const vDrift = oracleVerdict(resDrift);
  ok(vDrift != null && /halves \d+→\d+ ⚠/.test(vDrift.label), `the drift must reach the verdict label, got ${vDrift?.label}`);
  /* ANTI-VACUITY: the constant plant above must still read ≡, or this pair proves nothing — a
     `halves` field stuck on ⚠ would satisfy the three assertions above and be just as useless. */
  ok(oracleVerdict(res)?.label.includes('halves ≡'), 'the CONSTANT plant must still read halves ≡ (else the check is stuck on)');

  /* ── THE ADMISSIBILITY PLANT: the half-dependence must be CLASSIFIED, not merely printed ──────
     The drifting plant above moves 300 -> 620 ms with BOTH endpoints inside PHYS, so it exercises
     the halves ⚠ and never the thing residue `2026-09-14-oracle-mode-not-stable-across-halves` is
     about: a night whose ADMISSIBILITY — whether it is scored at all, or refused as an alignment
     artifact — depends on which half the mode was estimated from. The corpus case is 2026-08-12,
     315 ms admissible on the first half and 195 ms below PHYS_LO on the second. This plant drifts
     380 -> 90 ms so the two half-centroid modes straddle PHYS_LO at ~307 and ~163, reproducing that
     crossing rather than an arbitrary one. */
  const Fcross = R2.map((r, i) => r + 380 - (i * 290) / 900 + rnd() * 14).sort((a, b) => a - b);
  const resCross = oracleNight(R2, Fcross, 100);
  ok(resCross != null && !resCross.refusal, `the crossing plant yields a scored night, got ${resCross?.refusal}`);
  ok(
    resCross?.modeInPhys === true && resCross?.modeBInPhys === false,
    `A inside PHYS and B outside it, got ${resCross?.mode}→${resCross?.modeB} (inPhys ${resCross?.modeInPhys}/${resCross?.modeBInPhys})`
  );
  const vCross = oracleVerdict(resCross);
  ok(vCross?.admissibility === 'A-in-B-out', `the class must be NAMED, got ${JSON.stringify(vCross?.admissibility)}`);
  ok(/PHYS admissibility is HALF-DEPENDENT/.test(vCross?.label || ''), `…and must reach the label a consumer reads, got ${vCross?.label}`);
  /* ANTI-VACUITY, the same pair as the halves check above: the constant plant is admissible on BOTH
     halves, so a class stuck on a flip would satisfy the two assertions above and say nothing. */
  ok(oracleVerdict(res)?.admissibility === 'both-in', `the CONSTANT plant must read both-in, got ${JSON.stringify(oracleVerdict(res)?.admissibility)}`);
  /* §∅ — a second-half mode that does not exist is an ABSENCE, so the class is null and not an
     agreement; and a run that never measured the population carries null, not a row of zeros. */
  ok(oracleVerdict({ refusal: 'planted' })?.admissibility === null, 'a refused night carries no admissibility class');
  ok(
    runVerdict(sampleTally(), {}).result.halvesAdmissibility === null,
    `an UNMEASURED admissibility population is null, never zeros — got ${JSON.stringify(runVerdict(sampleTally(), {}).result.halvesAdmissibility)}`
  );

  /* ── NAMED REFUSALS: a refusing night must propagate its NAME, not a generic skip. ──
     The planted refusal is disjoint trains (feet 10^8 ms after the last R): structurally
     unscoreable, and the assertion is on the REASON STRING reaching the verdict layer — the
     silent-swallow class (#2047's 08-18) is precisely a real reason dying before the report. */
  const Ffar = R.map((r) => r + 1e8);
  const resFar = oracleNight(R, Ffar, 100);
  ok(
    resFar !== null && /^no overlap between the two trains \(R .* vs feet .*; disjoint by \d+ min\)$/.test(resFar.refusal || ''),
    `disjoint trains refuse BY NAME **with both extents and the gap**, got ${JSON.stringify(resFar)}`
  );
  const vFar = oracleVerdict(resFar);
  ok(
    vFar !== null && vFar.refused === true && vFar.tallyKey === 'REFUSED' && vFar.label.includes('no overlap between the two trains'),
    `the refusal NAME survives to the verdict line, got ${vFar?.label}`
  );
  const resShort = oracleNight(R.slice(0, 50), F.slice(0, 50), 100);
  ok(resShort !== null && /^too few beats \(r=50, f=50/.test(resShort.refusal || ''), `a short night names its counts, got ${JSON.stringify(resShort)}`);
  ok(resShort.mode === undefined && resShort.narrowSd === undefined, 'a refusal carries NO score fields a caller could mistakenly consume');

  /* ── Root-layout refusals (2026-09-02). Anti-vacuity: these four assertions cannot pass against
     the pre-fix tool, which exports no `rootLayoutVerdict` at all — verified by running this exact
     selftest against origin/main's copy before the fix landed. */
  /* 2026-09-22: a flat root is ACCEPTED AS SESSIONS, not refused. The assertion below used to
     require `ok === false`; it was changed deliberately with the decision (residue
     `2026-09-02-oracle-flat-root-policy`), not edited to match a regression. What must NOT weaken
     is the part #2106 bought: the mode says `sessions`, never `nights`, so no caller can tally a
     flat root as nights. */
  const vFlat = rootLayoutVerdict([], ['Polar_H10_02849638_20260627_235834_ECG.txt'], []);
  ok(
    vFlat.ok === true && vFlat.mode === 'sessions' && /NEVER[\s\S]*as nights/.test(vFlat.note) && /_ECG\.txt/.test(vFlat.note),
    `a flat root is accepted AS SESSIONS and says so, got ${JSON.stringify(vFlat)}`
  );
  ok(rootLayoutVerdict([], ['x_ECG.txt'], []).mode !== 'nights', 'PLANT: a flat root is never scored as nights');
  const vMixed = rootLayoutVerdict(['2026-07-24'], ['a_ECG.txt', 'b_PPG.txt'], []);
  ok(vMixed.ok === false && /MIXED layout/.test(vMixed.reason) && /silently drop/.test(vMixed.reason), `a MIXED root refuses rather than scoring the dirs, got ${JSON.stringify(vMixed)}`);
  ok(rootLayoutVerdict(['2026-07-24', '2026-08-17'], []).ok === true, 'a well-formed root passes');
  ok(rootLayoutVerdict([], []).ok === true, 'a genuinely empty root is NOT a layout refusal');
  ok(rootLayoutVerdict(['2026-07-24'], []).mode === 'nights', 'a root with night dirs and nothing loose stays in NIGHTS mode');

  /* ── A REFUSED night-shaped directory is still a night-shaped directory (2026-10-26, row
     2026-10-25-a-refused-night-shaped-directory-reads-as-a-flat-root). The MIXED guard used to read
     the ADMITTED count, which any narrower night rule can drive to zero, so the guard went
     quiet exactly where the rule reopened the hazard. PLANT: drop the third argument at the call
     site, or restore the two-parameter signature, and the first two assertions below go red. */
  const vHidden = rootLayoutVerdict([], ['a_ECG.txt'], ['2027-01-02']);
  ok(
    vHidden.ok === false && /MIXED layout \(night directories the NIGHT RULE refused\)/.test(vHidden.reason),
    `a refused night dir beside loose files refuses as MIXED, got ${JSON.stringify(vHidden)}`
  );
  ok(
    vHidden.mode !== 'sessions' && /2027-01-02/.test(vHidden.reason) && /a_ECG\.txt/.test(vHidden.reason),
    `the refusal NAMES the hidden directory and the loose file rather than scoring sessions, got ${JSON.stringify(vHidden)}`
  );
  /* ∅: an absent census refuses on its OWN reason. Borrowing the MIXED reason would claim a
     measurement, and borrowing the flat one would publish a tally over a tree nobody enumerated. */
  const vBlind = rootLayoutVerdict([], ['a_ECG.txt'], null);
  ok(vBlind.ok === false && /LAYOUT UNDECIDABLE/.test(vBlind.reason) && !/MIXED layout/.test(vBlind.reason), `an absent refused-census refuses under its own name, got ${JSON.stringify(vBlind)}`);
  /* CONTROL, and it is the decided policy: no night-shaped name anywhere means the flat branch
     still runs. Without this leg the fix could pass by refusing every flat root. */
  const vStillFlat = rootLayoutVerdict([], ['a_ECG.txt'], []);
  ok(vStillFlat.ok === true && vStillFlat.mode === 'sessions', `a truly flat root still scores as SESSIONS, got ${JSON.stringify(vStillFlat)}`);
  /* CONTROL: two conventions are the hazard, so a refused directory with nothing loose beside it
     is not one. */
  ok(rootLayoutVerdict([], [], ['2027-01-02']).ok === true, 'a refused night dir with NO loose files is not a layout refusal');
  /* The already-MIXED case accounts for the refusals too, rather than reporting half the census. */
  const vBoth = rootLayoutVerdict(['2026-07-24'], ['a_ECG.txt'], ['2027-01-02']);
  ok(
    vBoth.ok === false && /1 night director\(ies\) BESIDE/.test(vBoth.reason) && /also refused 1 night-shaped name\(s\): 2027-01-02/.test(vBoth.reason),
    `a MIXED root names BOTH censuses, got ${JSON.stringify(vBoth)}`
  );
  /* FAIL-CLOSED, and this leg is the one the measurement bought. The third parameter defaults to
     the ABSENT census, so a caller who never took one cannot score a flat root; it refuses under
     the same name the failed-walk case uses. Planting `= []` as the default makes this leg green
     again while the end-to-end plant drops a refused directory in silence. */
  const vNoArg = rootLayoutVerdict([], ['x_ECG.txt']);
  ok(vNoArg.ok === false && /LAYOUT UNDECIDABLE/.test(vNoArg.reason), `an argument-less caller gets the absent census, not an empty one, got ${JSON.stringify(vNoArg)}`);

  /* ── sessionUnits: the flat-root grouper (2026-09-22) ─────────────────────────────────────────
     The session key is the recording's OWN token. The census in rootLayoutVerdict is why it cannot
     be a date: on the measured tree a raw-date key fuses 06-16's 01:06 tail with 06-17's 22:23
     start, and a noon-shift fuses six evening recordings with daytime ones. These plants pin the
     key at full YYYYMMDD_HHMMSS so a later reader cannot quietly truncate it to a date. */
  const flatFiles = [
    'Polar_H10_02849638_20260616_223000_ECG.txt',
    'Polar_Sense_0C301E3F_20260616_223004_PPG.txt',
    'Polar_H10_02849638_20260617_010615_ECG.txt',
    'Polar_Sense_0C301E3F_20260617_010620_PPG.txt',
    'Polar_H10_02849638_20260617_222300_ECG.txt',
    'README.txt'
  ];
  const su = sessionUnits(flatFiles);
  ok(su.units.length === 3 && su.unkeyed.length === 0, `one unit per keyed _ECG.txt, got ${su.units.length}/${su.unkeyed.length}`);
  ok(su.units.map((u) => u.key).join(',') === '20260616_223000,20260617_010615,20260617_222300', `keys are the full YYYYMMDD_HHMMSS token, in order, got ${su.units.map((u) => u.key).join(',')}`);
  /* PLANT — the whole point of the decision: the 01:06 tail of the 06-16 night and the 22:23 start
     of the 06-17 night share a DATE and must remain two units. A date key would fuse them. */
  const sameDate = su.units.filter((u) => u.key.startsWith('20260617'));
  ok(sameDate.length === 2, `two recordings on one calendar date stay two sessions, got ${sameDate.length}`);
  ok(
    su.units.every((u) => u.files.filter((f) => /_PPG\.txt$/.test(f)).length === 2),
    'every unit is offered EVERY loose PPG — pairing is pickPair\u2019s measured overlap, not a token join'
  );
  /* PLANT — an ECG whose name carries no token is reported, never dropped. */
  const noTok = sessionUnits(['weird_ECG.txt', 'a_20260617_010620_PPG.txt']);
  ok(noTok.units.length === 0 && noTok.unkeyed.length === 1, `an unkeyed _ECG.txt is reported, got ${JSON.stringify(noTok)}`);

  /* The SPLIT must travel with the result (2026-09-02). Without this, a consumer has no way to score
     the same half the mode was fitted against except by recomputing it — which is the defect that
     survived #2034 in two sibling tools for a week. Asserted on the success object AND on a refusal,
     because the consumers' guard is `orc.refusal` and a refusal carrying score-shaped fields would
     let a caller read a split that was never computed. */
  ok(
    Number.isFinite(res.lo) && Number.isFinite(res.mid) && Number.isFinite(res.hi) && res.lo <= res.mid && res.mid <= res.hi,
    `the overlap split travels with the result, got lo=${res?.lo} mid=${res?.mid} hi=${res?.hi}`
  );
  ok(resShort.lo === undefined && resShort.mid === undefined && resShort.hi === undefined, 'a refusal carries NO split fields — the refusal object stays field-free');

  /* pickPair is the SINGLE picker (2026-09-02). Four tools were choosing input files four ways;
     these assert the contract the callers rely on, since the failure mode of a shared helper is a
     caller quietly re-implementing it. The `missing` shape is asserted because it is the one thing
     that differed between the copies — each reported absence its own way, so the helper must RETURN
     the reason and never print it. */
  const vMissing = pickPair('/nowhere', ['only_ECG.txt']);
  ok(vMissing.missing !== undefined && /_PPG\.txt/.test(vMissing.missing) && vMissing.eF === undefined, `pickPair NAMES the absent stream and returns no pair, got ${JSON.stringify(vMissing)}`);
  const vNone = pickPair('/nowhere', []);
  ok(vNone.missing !== undefined && /_ECG\.txt/.test(vNone.missing), 'an empty directory names the ECG too');

  /* ── the run as ONE tepna.verdict/1 object (2026-09-22) ──────────────────────────────────────
     Every arm, because a status nobody has seen emitted is a status nobody has checked. The
     criterion is the tool's own BAND_RECOVERED, so these pin a mapping, never a new threshold. */
  {
    const V = createRequire(import.meta.url)(join(HERE, '..', 'verdict.js'));
    const arm = (t) => runVerdict(t);
    ok(arm({ 'SIGNAL RECOVERED': 3 }).status === 'PASS', 'every scored unit inside the band → PASS');
    ok(arm({ 'SIGNAL RECOVERED': 3 }).reason === null, 'a PASS carries no reason — a PASS that needs explaining is not one');
    ok(arm({ PARTIAL: 2 }).status === 'FAIL', 'no unit inside the band → FAIL');
    const sh = arm(sampleTally());
    ok(sh.status === 'SHORTFALL' && /2 of 3/.test(sh.reason), `a mixed corpus → SHORTFALL naming the sub-population, got ${sh.status}: ${sh.reason}`);
    ok(sh.population.checked + sh.population.excluded === sh.population.eligible, 'population is an EQUALITY, refusals excluded not averaged');
    ok(sh.population.excluded === 1, 'a named refusal is EXCLUDED, never folded into the data verdict');
    ok(arm({ REFUSED: 4 }).status === 'UNDERPOWERED', 'units offered and none scorable → UNDERPOWERED, not FAIL');
    ok(arm({}).status === 'NOT_RUN', 'no units at all → NOT_RUN, not an empty PASS');
    /* PLANT — the validator caught this on the NOT_RUN arm's first run, and it is pinned so the
       next edit cannot quietly attach a result to a verdict that examined nothing. */
    ok(arm({}).result === null, 'PLANT: NOT_RUN carries result null — nothing examined, nothing measured');
    ok(arm({ UNDEFINED: 1, 'SIGNAL RECOVERED': 1 }).status === 'UNKNOWN', 'an UNDEFINED band → UNKNOWN, never a quotable band');
    ok(V.validate(sh).ok && V.validate(arm({})).ok, 'every emitted arm validates under verdict.js');
  }

  /* ── THE JSON ROW IS COMPARABLE ACROSS RUNS ────────────────────────────────────────────────
     The row is the API (§🧾). These legs hold it to carrying (a) the count behind every spread and
     (b) the knobs that decide the number, because the defect they close published `narrowSd` alone
     and a reader compared two axes as one quantity. */
  {
    const resJ = { mode: 405, modeB: 325, modeBInPhys: true, modeN: 495, modeInPhys: true, modeNInPhys: true, narrowN: 1462, narrowSd: 15.1, fullN: 2910, fullSd: 39.0, nullN: 1301, nullSd: 61.1 };
    const vJ = { admissibility: 'both-in', tallyKey: 'SIGNAL RECOVERED', refused: false };
    const runIdx = { searchMax: 2000, halfWidth: 100, fiducial: 'foot', ecgAxis: 'linear', refine: true };
    const rowIdx = jsonRow('2026-07-24', false, resJ, vJ, runIdx);
    const POP_KEYS = ['narrowN', 'narrowSd', 'fullN', 'fullSd', 'nullN', 'nullSd'];
    const KNOB_KEYS = ['ecgAxis', 'halfWidth', 'fiducial', 'refine', 'searchMax'];
    /* ANTI-VACUITY: the two lists are the subject of this leg, so an empty one would pass every
       assertion below while checking nothing. */
    ok(POP_KEYS.length === 6 && KNOB_KEYS.length === 5, `the key lists must be populated, got ${POP_KEYS.length}/${KNOB_KEYS.length}`);
    for (const k of POP_KEYS) ok(rowIdx[k] === resJ[k], `the row must carry ${k} from the night's own result, got ${rowIdx[k]}`);
    for (const k of KNOB_KEYS) ok(rowIdx[k] === runIdx[k], `the row must carry ${k} from the run, got ${rowIdx[k]}`);
    ok(rowIdx.night === '2026-07-24' && rowIdx.session === undefined, 'a night row keys on night');
    ok(jsonRow('s1', true, resJ, vJ, runIdx).session === 's1', 'a session row keys on session');
    /* THE KNOBS COME FROM THE RUN, never from a default this function restates: a second run with
       every knob changed must change every knob field, and no population field. */
    const runCnt = { searchMax: 1500, halfWidth: 300, fiducial: 'cfd', ecgAxis: 'counter', refine: false };
    const rowCnt = jsonRow('2026-07-24', false, resJ, vJ, runCnt);
    for (const k of KNOB_KEYS) ok(rowCnt[k] === runCnt[k] && rowCnt[k] !== rowIdx[k], `${k} must travel from the run, got ${rowCnt[k]} against ${rowIdx[k]}`);
    for (const k of POP_KEYS) ok(rowCnt[k] === rowIdx[k], `${k} is the night's, not the run's — it must not move with a knob`);
    /* §∅ AN ABSENT FIELD IS null, NEVER undefined: `JSON.stringify` DROPS an undefined value, so a
       row that lost a count would publish as a row that never had one. */
    const bare = jsonRow('x', false, { mode: 1 }, vJ, null);
    for (const k of POP_KEYS.concat(KNOB_KEYS)) ok(bare[k] === null, `an absent ${k} must serialise as null, got ${String(bare[k])}`);
    ok(Object.keys(JSON.parse(JSON.stringify(bare))).length === Object.keys(bare).length, 'no field may vanish through JSON — an undefined would');
  }

  /* ── THE COHERENCE CENSUS ────────────────────────────────────────────────────────────────────
     Trains built to make the pairing unambiguous: RR runs 1200 to 1600 ms and every planted lag
     stays under 1200 ms, so the nearest-forward foot is always the beat's own and no leg below can
     pass on a mispairing. */
  {
    let cs = 11;
    const crnd = () => {
      cs = (cs * 1103515245 + 12345) & 0x7fffffff;
      return (cs / 0x7fffffff - 0.5) * 2;
    };
    const trainR = (nBeats) => {
      const out = [];
      let tt = 0;
      for (let i = 0; i < nBeats; i++) {
        tt += 1400 + crnd() * 200;
        out.push(tt);
      }
      return out;
    };
    const TIGHT = (i) => 700 + crnd() * 8;
    const WIDE = (i) => 700 + 500 * Math.sin(i / 40);
    const feet = (rs, lagOf, fromIdx = 0) => rs.map((r, i) => r + (i < fromIdx ? TIGHT(i) : lagOf(i))).sort((x, y) => x - y);

    /* A WHOLLY COHERENT NIGHT: every bin under the bar, no incoherent bin, and the longest run is
       the whole covered stretch. */
    const Rc = trainR(5000);
    const cohC = coherenceCensus(Rc, feet(Rc, TIGHT), { mid: null });
    ok(cohC.ok === true && cohC.reason === null, `a paired train must census, got ${cohC.reason}`);
    ok(cohC.binsTotal >= 7, `5000 beats at ~1.4 s must fill at least 7 quarter hours, got ${cohC.binsTotal}`);
    ok(cohC.binsIncoherent === 0, `an 8 ms-jitter train has no incoherent bin, got ${cohC.binsIncoherent}`);
    ok(cohC.binsCoherent === cohC.binsTotal, `every bin must be coherent, got ${cohC.binsCoherent} of ${cohC.binsTotal}`);
    ok(cohC.longestRunMin === cohC.coherentMin, `one unbroken run must equal the coherent total, got ${cohC.longestRunMin} against ${cohC.coherentMin}`);
    ok(Math.abs(cohC.bins[0].median - 700) < 20, `the planted 700 ms lag must be the bin median, got ${cohC.bins[0].median}`);
    ok(cohC.bins[0].iqr < 20, `an 8 ms jitter must read a tight IQR, got ${cohC.bins[0].iqr}`);

    /* A WHOLLY INCOHERENT NIGHT: the same procedure, a lag that wanders 200 to 1200 ms. */
    const Ri = trainR(5000);
    const cohI = coherenceCensus(Ri, feet(Ri, WIDE), {});
    ok(cohI.ok === true && cohI.binsCoherent === 0, `a wandering lag must leave no coherent bin, got ${cohI.binsCoherent}`);
    ok(cohI.binsIncoherent === cohI.binsTotal, `every judged bin must be incoherent, got ${cohI.binsIncoherent} of ${cohI.binsTotal}`);
    ok(cohI.longestRunMin === 0 && cohI.coherentMin === 0, `no coherent stretch means zero minutes, got ${cohI.longestRunMin}/${cohI.coherentMin}`);

    /* THE 08-17 SHAPE: coherent at the start, incoherent after. This is the leg the unit exists for
       — the night the oracle publishes ONE spread over. */
    const Rm = trainR(5000);
    const cohM = coherenceCensus(Rm, feet(Rm, WIDE, 640), {});
    ok(cohM.binsCoherent > 0 && cohM.binsIncoherent > 0, `a two-regime night must show both, got ${cohM.binsCoherent}/${cohM.binsIncoherent}`);
    ok(cohM.coherentMin < cohM.coveredMin / 2, `the coherent stretch must be the minority here, got ${cohM.coherentMin} of ${cohM.coveredMin}`);
    ok(cohM.bins[0].coherent === true && cohM.bins[cohM.binsTotal - 1].coherent === false, 'the census must place the coherent stretch at the start');

    /* THE POPULATION IDENTITY, on all three (§🧾 `checked + excluded = eligible`). */
    for (const [nm, c] of [
      ['coherent', cohC],
      ['incoherent', cohI],
      ['mixed', cohM]
    ]) {
      ok(
        c.binsCoherent + c.binsIncoherent + c.binsUnjudgeable === c.binsTotal,
        `${nm}: the three bin counts must sum to the total, got ${c.binsCoherent}+${c.binsIncoherent}+${c.binsUnjudgeable} against ${c.binsTotal}`
      );
      ok(c.bins.length === c.binsTotal, `${nm}: binsTotal must be the rows it reports, got ${c.binsTotal} against ${c.bins.length}`);
      /* 🔴 NO MINUTE FIGURE MAY EXCEED THE SPAN IT DESCRIBES. The first live run of this census
         printed `longest run 180 min of 166 covered` on the control night, because a partial last
         bin counted as a full quarter hour. These two bounds are that defect's guard. */
      ok(c.coherentMin <= c.coveredMin, `${nm}: coherent minutes cannot exceed the covered span, got ${c.coherentMin} of ${c.coveredMin}`);
      ok(c.longestRunMin <= c.coveredMin, `${nm}: the longest run cannot exceed the covered span, got ${c.longestRunMin} of ${c.coveredMin}`);
      ok(
        c.bins.every((b) => b.spanMin <= c.binMs / 60000),
        `${nm}: no bin may span more than its own width`
      );
    }

    /* §∅ A SPARSE BIN IS `null`, NEVER INCOHERENT. The tail bin below holds 40 lags of the SAME
       tight jitter, so a detector that judged it would call it coherent and a detector that
       guessed would call it incoherent; the right answer is that it was not measured. */
    const Rs = trainR(683);
    const cohS = coherenceCensus(Rs, feet(Rs, TIGHT), {});
    const tail = cohS.bins[cohS.binsTotal - 1];
    ok(tail.n < cohS.minN, `the leg needs a sparse tail bin, got ${tail.n} lags against the ${cohS.minN} floor`);
    ok(tail.coherent === null, `a sparse bin must read null, got ${String(tail.coherent)}`);
    ok(cohS.binsUnjudgeable === 1 && cohS.binsIncoherent === 0, `the sparse bin counts as unjudgeable, never incoherent, got ${cohS.binsUnjudgeable}/${cohS.binsIncoherent}`);

    /* A GAP BREAKS THE RUN. Two coherent bins, a missing quarter hour, then three more: the longest
       run is three bins, not five — §∅'s discontinuity at bin resolution. */
    const Rg = trainR(5000).filter((t) => t < 2 * COH_BIN_MS || t >= 3 * COH_BIN_MS);
    const cohG = coherenceCensus(Rg, feet(Rg, TIGHT), {});
    ok(cohG.binsCoherent >= 4, `the gap leg needs coherent bins either side, got ${cohG.binsCoherent}`);
    ok(cohG.longestRunMin < cohG.coherentMin, `a gap must leave the longest run short of the total, got ${cohG.longestRunMin} against ${cohG.coherentMin}`);

    /* THE BAR IS A KNOB THAT TRAVELS WITH THE ANSWER, not a constant this function restates: the
       coherent train read against a 2 ms bar must flip, and the census must say which bar it used. */
    const cohTight = coherenceCensus(Rc, feet(Rc, TIGHT), { iqrBar: 2 });
    ok(cohTight.iqrBar === 2 && cohTight.binsCoherent === 0, `a 2 ms bar must flip the coherent train, got ${cohTight.binsCoherent} coherent at bar ${cohTight.iqrBar}`);
    ok(cohC.iqrBar === COH_IQR_MAX && cohC.binMs === COH_BIN_MS && cohC.minN === COH_BIN_MIN_N, 'the default census must report the pre-stated bar, bin and floor');

    /* THE SCORED STRETCH. With no split the census cannot say which bins the spread covered, and
       §∅ makes that `null` rather than all of them or none. */
    ok(cohC.scoredBins === null && cohC.bins.every((b) => b.inScored === null), 'with no split every scored field must be null');
    const mid = Rc[Math.floor(Rc.length / 2)];
    const cohSplit = coherenceCensus(Rc, feet(Rc, TIGHT), { mid });
    ok(cohSplit.scoredBins > 0 && cohSplit.scoredBins < cohSplit.binsTotal, `a mid-train split must claim some bins and not all, got ${cohSplit.scoredBins} of ${cohSplit.binsTotal}`);
    ok(cohSplit.scoredCoherent === cohSplit.scoredBins, `on the coherent train every scored bin is coherent, got ${cohSplit.scoredCoherent} of ${cohSplit.scoredBins}`);
    ok(cohSplit.bins.filter((b) => b.inScored === true).length === cohSplit.scoredBins, 'the scored count must be the rows that say so');

    /* AN EMPTY TRAIN REFUSES AND NAMES THE REASON — it does not report zero coherent bins, which a
       reader would hold against a bar. */
    const cohE = coherenceCensus([], feet(Rc, TIGHT), {});
    ok(cohE.ok === false && cohE.reason === 'empty-train', `an empty train must refuse by name, got ${cohE.reason}`);
    ok(cohE.binsTotal === null && cohE.binsCoherent === null && cohE.coveredMin === null, 'a refused census nulls every count');
    ok(coherenceCensus([1, 2, 3], [0], {}).reason === 'no-paired-lags', 'two trains that pair nothing must refuse by their own name');
    ok(String(cohLine(cohE)).includes('empty-train'), 'the human line must carry the refusal reason');
    ok(String(cohLine(cohC)).includes(`${cohC.binsCoherent} of ${cohC.binsTotal}`), 'the human line must carry the coherent count beside its population');

    /* THE ROW CARRIES THE CENSUS. Same discipline as the population and knob fields above: the
       values travel from the census, an absent census serialises as nulls, and the key list is
       asserted populated so an empty one cannot pass this leg. */
    const resC = { mode: 300, narrowN: 10, narrowSd: 5, fullN: 20, fullSd: 6, nullN: 10, nullSd: 50 };
    const vC = { tallyKey: 'SIGNAL RECOVERED', refused: false, admissibility: 'A-in-B-in' };
    const COH_ROW = {
      cohBinMs: 'binMs',
      cohIqrBar: 'iqrBar',
      cohMinN: 'minN',
      cohBins: 'binsTotal',
      cohCoherent: 'binsCoherent',
      cohIncoherent: 'binsIncoherent',
      cohUnjudgeable: 'binsUnjudgeable',
      cohScoredBins: 'scoredBins',
      cohScoredCoherent: 'scoredCoherent',
      cohCoveredMin: 'coveredMin',
      cohCoherentMin: 'coherentMin',
      cohLongestRunMin: 'longestRunMin',
      cohReason: 'reason'
    };
    const COH_ROW_KEYS = Object.keys(COH_ROW);
    ok(COH_ROW_KEYS.length === 13, `the census key list must be populated, got ${COH_ROW_KEYS.length}`);
    const rowM = jsonRow('2026-08-17', false, resC, vC, null, cohSplit);
    for (const k of COH_ROW_KEYS) ok(rowM[k] === cohSplit[COH_ROW[k]], `the row must carry ${k} from the census, got ${String(rowM[k])} against ${String(cohSplit[COH_ROW[k]])}`);
    const rowNo = jsonRow('2026-08-17', false, resC, vC, null);
    for (const k of COH_ROW_KEYS) ok(rowNo[k] === null, `an absent census must serialise ${k} as null, got ${String(rowNo[k])}`);
    ok(Object.keys(JSON.parse(JSON.stringify(rowNo))).length === Object.keys(rowNo).length, 'no census field may vanish through JSON — an undefined would');
    /* THE CENSUS IS ADDITIVE: it must not move a figure the row already published. */
    for (const k of ['narrowN', 'narrowSd', 'fullN', 'fullSd', 'nullN', 'nullSd', 'mode', 'verdict'])
      ok(rowM[k] === rowNo[k], `${k} must not move with the census, got ${String(rowM[k])} against ${String(rowNo[k])}`);
  }

  /* THE COUNT IS INCREMENTED BY THE ASSERTION HELPER, never typed. It used to be `const TOTAL = 45`
     interpolated into the print, which reads as a computed figure and is not one: adding the seven
     admissibility assertions below left it printing 45/45, and `selftest-all.mjs`'s static half
     cannot see it because the print line carries no digit — the literal sits one hop away in a
     variable. Residue `2026-10-19-selftest-count-static-check-misses-a-one-hop-literal`. */
  ok(
    ['--nope', 'word', '--dir'].every((a) => !checkArgv([a], ARGV_SPEC).ok),
    'an unknown flag, a stray word and a flag with no value stop the run'
  );
  ok(checkArgv(['--dir', 'x', '--half-width', '9', '--fiducial', 'foot', '--ecg-axis', 'linear', '--search-max', '9', '--json', '--no-ecg-refine'], ARGV_SPEC).ok, 'each flag of the tool is accepted');
  ok(widthOk(100) && widthOk(0.5) && ![0, -1, Number.NaN, Number.POSITIVE_INFINITY].some(widthOk), 'a width is a number above 0');
  withOwnRuns((run) => {
    const nope = run('--nope');
    ok(nope.code === 2 && /unknown flag --nope/.test(nope.err), 'the tool itself refuses an unknown flag');
    for (const flag of ['--half-width', '--search-max']) {
      for (const bad of ['abc', '0']) {
        const r = run(flag, bad);
        ok(r.code === 2 && r.err.includes(`${flag} must be`), `the tool itself refuses ${flag} ${bad}`);
      }
    }
    const none = run('--search-max', '900');
    ok(none.code === 2 && /1 night\(s\) offered/.test(none.err + none.out), 'a run that scores no night exits 2');
    ok(none.out.includes('mode search 0–900 ms'), 'the header prints the search limit of this run');
  });
  console.log(fails.length ? `SELFTEST FAIL (${fails.length}/${ran})\n  ${fails.join('\n  ')}` : `SELFTEST PASS (${ran}/${ran})`);
  return fails.length === 0;
}

/* ── Root layout: a root holding RECORDINGS but no night directories must REFUSE ──────────────
   `nights` below filters `readdirSync(DIR)` on `NIGHT_RE`, so a root whose recordings sit FLAT
   (`Polar_H10_<serial>_YYYYMMDD_HHMMSS_ECG.txt`) yields an empty night list, an empty TALLY and
   **exit 0** — the tool reporting success about a tree it never examined. Measured 2026-09-02 on
   `uploads/Ecg nightly`: 50 `_ECG.txt` present, `TALLY: {}`, exit 0. This brief's own status header
   already documented the identical shape one directory level up (`uploads/trio` -> `TALLY: {}`), so
   the warning existed as prose and the failure recurred anyway; hence a refusal in the tool.

   ⚠️ The MIXED case (loose recordings BESIDE night dirs) refuses too, and that is the more dangerous
   half: scoring the dirs and dropping the files yields a PLAUSIBLE tally over part of the tree,
   where the flat case at least yields an obviously empty one. Green-and-wrong beats red-and-blind
   only in the wrong direction. `uploads/Ecg nightly` is in fact mixed (3 subdirectories beside its
   flat files), so this is the live case, not a hypothetical.

   DECIDED 2026-09-22 (residue `2026-09-02-oracle-flat-root-policy`), by census rather than by
   argument: a flat root is ACCEPTED as **SESSIONS, and refused as nights**. Two measurements, both
   on the root this tool refuses (`.../uploads/Ecg nightly`, 50 flat `_ECG.txt`, 33 distinct date
   tokens; filename token vs each file's FIRST data row, `head -2` per file):

   (1) **The filename stamp is FAITHFUL here** — first row minus filename stamp: min 1 s, median
   2 s, **max 2 s**; 0 of 50 over 60 s; 0 whose filename date differs from its first-row date. The
   sibling finding on the BOX tree (`2026-09-22-capture-filename-stamp-disagrees-with-content`:
   39 files on 14 nights up to **18.7 h** out, 8 far enough to move the night key) therefore does
   NOT transfer — same token, opposite reliability, because PSL names the file at recording start
   on the same device that writes the timestamps and the capture daemon does not. This author came
   in carrying that box-tree objection; the census inverted it.

   (2) **But no DATE-derived key is a NIGHT key on this tree**, which is the real obstacle and the
   reason a later reader must not "improve" sessions into nights. 42 of 50 recordings are nocturnal
   (4 of them starting after midnight) and **8 are daytime** (08, 09, 09, 11, 12, 17, 18, 19 h).
     · raw date fuses TWO different nights under one key, twice:
       `2026-06-17` = 01:06 (tail of the 06-16 night) + 22:23 (start of the 06-17 night);
       `2026-06-20` = 02:52 + 03:08 + 03:16 (tail of 06-19) + 18:13 (daytime) + 22:44 + 22:55.
     · a noon-shift (start − 12 h) fixes those two and fuses an evening recording with a DAYTIME
       one in **six** other keys (06-11, 06-12, 06-13, 06-20, 07-04, 07-10).
   Each rule mis-assigns a different set; the night-DIRECTORY layout carries the grouping as data
   and a filename cannot reconstruct it.

   So the session key is the recording's own full `YYYYMMDD_HHMMSS` token — an IDENTIFIER, not a
   night — and the pairing stays `pickPair`'s measured temporal overlap. Nothing is fused, no
   cross-night overlap is manufactured, and 50 scorable recordings stop being refused for a
   grouping the filenames were never able to carry. The MIXED case still refuses: two conventions
   in one tree means a recording may be reachable twice, and a plausible partial tally is the more
   dangerous half.

   2026-10-26: MIXED is decided on the night-shaped names the TREE holds, not on the ones the
   caller's rule ADMITTED. A refusal that drives the admitted count to zero would otherwise disarm
   the guard keyed on that count, and the two-convention hazard this paragraph describes does not
   care which rule hid the directory. The refused census arrives as the third argument and is
   `null` when nobody took it, which refuses on its own reason rather than borrowing the flat one. */
export function rootLayoutVerdict(nightDirs, looseRecordings, refusedNightShaped = null) {
  if (looseRecordings.length === 0) return { ok: true, mode: 'nights' };
  const shown = looseRecordings.slice(0, 3).join(', ');
  const more = looseRecordings.length > 3 ? `, +${looseRecordings.length - 3} more` : '';
  const nRef = refusedNightShaped === null ? null : refusedNightShaped.length;
  /* ∅: `null` is the census nobody took — `snapshotNights` returns it when the walk itself failed,
     and it is also what an argument-less caller gets. An empty list says the rule refused nothing,
     which is a measurement; `null` says the question was never asked. Only the first may license
     the flat branch. The DEFAULT is the absent one, measured rather than chosen: with `[]` as the
     default, reverting the census at the call site made this function print `ZERO night-shaped
     names the rule refused` over a root holding `2027-01-02/`. A default that asserts a clean
     census is the very defect this function was fixed for, one layer up. */
  if (nRef === null)
    return {
      ok: false,
      reason:
        `LAYOUT UNDECIDABLE — ${looseRecordings.length} recording file(s) at depth 1 and NO census ` +
        `of the night-shaped names this tool's night rule refused. A root that offered no night ` +
        `directory and a walk that never looked are different trees, and only the first may score ` +
        `as SESSIONS. Found loose: ${shown}${more}.`
    };
  const refShown = refusedNightShaped.slice(0, 3).join(', ');
  const refMore = nRef > 3 ? `, +${nRef - 3} more` : '';
  if (nightDirs.length === 0 && nRef > 0)
    return {
      ok: false,
      reason:
        `MIXED layout (night directories the NIGHT RULE refused) — ${nRef} night-shaped ` +
        `director(ies) refused by this tool's own rule, BESIDE ${looseRecordings.length} recording ` +
        `file(s) at depth 1. Scoring the loose files as SESSIONS would silently drop the ` +
        `directories and report a plausible tally over part of the tree. The flat-root policy does ` +
        `not reach this tree: it carries BOTH conventions, and the rule rather than the layout is ` +
        `what hid one. Refused: ${refShown}${refMore}. Found loose: ${shown}${more}.`
    };
  if (nightDirs.length === 0)
    return {
      ok: true,
      mode: 'sessions',
      note:
        `flat root — ${looseRecordings.length} recording file(s) at depth 1, ZERO night directories ` +
        `(${String(NIGHT_RE)}) and ZERO night-shaped names the rule refused. Scored as SESSIONS keyed on each ` +
        `recording's own YYYYMMDD_HHMMSS token, NEVER as nights. Found loose: ${shown}${more}.`
    };
  return {
    ok: false,
    reason:
      `MIXED layout — ${nightDirs.length} night director(ies) BESIDE ${looseRecordings.length} ` +
      `recording file(s) at depth 1. Scoring the directories would silently drop the loose files ` +
      `and report a plausible tally over part of the tree.` +
      (nRef > 0 ? ` The rule also refused ${nRef} night-shaped name(s): ${refShown}${refMore}.` : '') +
      ` Found loose: ${shown}${more}.`
  };
}

/* ── THE RUN AS ONE tepna.verdict/1 OBJECT (docs/VERDICT-CONTRACT.md) ─────────────────────────
   The table above is the prose; this is the API. Nothing here invents a threshold: the criterion
   is the tool's OWN pre-stated band (`BAND_RECOVERED`, printed in the header of every run), and the
   status comes from how the checked population sits against it.

     PASS          every checked unit meets SD <= BAND_RECOVERED
     SHORTFALL     some meet it, some do not — the reason names the sub-population that missed
     FAIL          none meet it
     UNDERPOWERED  units were offered and NONE could be scored (all refused)
     NOT_RUN       no units at all — an empty root, not an empty result
     UNKNOWN       a unit scored to an UNDEFINED band: the instrument could not decide

   `population` is UNITS: `excluded` are the named refusals (`REFUSED`, `ARTIFACT REFUSAL`), which
   is why they have their own tally buckets in the first place — a refusal is not a data verdict and
   must not be averaged into one. PURE. */
export function runVerdict(tally, { commit = null, evidence = [], admissibility = null } = {}) {
  const Verdict = createRequire(import.meta.url)(join(HERE, '..', 'verdict.js'));
  const n = (k) => tally[k] || 0;
  const excluded = n('REFUSED') + n('ARTIFACT REFUSAL');
  const recovered = n('SIGNAL RECOVERED');
  const undef = n('UNDEFINED');
  const eligible = Object.values(tally).reduce((a, b) => a + b, 0);
  const checked = eligible - excluded;
  const missed = checked - recovered;
  let status;
  let reason;
  if (eligible === 0) {
    status = 'NOT_RUN';
    reason = 'no units — the root offered nothing to score';
  } else if (checked === 0) {
    status = 'UNDERPOWERED';
    reason = `all ${eligible} unit(s) refused before scoring (minimum to decide: 1 scored unit) — ${JSON.stringify(tally)}`;
  } else if (undef > 0) {
    status = 'UNKNOWN';
    reason = `${undef} of ${checked} scored unit(s) landed in the UNDEFINED band — the instrument could not decide`;
  } else if (missed === 0) {
    status = 'PASS';
    reason = null;
  } else if (recovered === 0) {
    status = 'FAIL';
    reason = `0 of ${checked} scored unit(s) reach SD <= ${BAND_RECOVERED} ms — ${JSON.stringify(tally)}`;
  } else {
    status = 'SHORTFALL';
    reason = `${recovered} of ${checked} scored unit(s) reach SD <= ${BAND_RECOVERED} ms; ${missed} did not — ${JSON.stringify(tally)}`;
  }
  const v = Verdict.make({
    gate: 'pat-window-oracle',
    status,
    scope: 'internal',
    population: { checked, eligible, excluded },
    criterion: { name: 'narrow_out_of_sample_sd_ms', threshold: BAND_RECOVERED, unit: 'ms', direction: 'lte' },
    /* NOT_RUN carries result: null by contract — nothing was examined, so nothing was measured.
       The validator caught this on the first run of the NOT_RUN arm; it is not a style choice. */
    /* `halvesAdmissibility` is the counted population behind the half-dependence, not a second
       criterion: the status and the threshold above are untouched by it. A caller that did not
       measure it passes nothing and the field reads `null` — §∅, because a run that never looked is
       not a run that found zero flips. */
    result: status === 'NOT_RUN' ? null : { tally, recovered, scored: checked, refused: excluded, halvesAdmissibility: admissibility },
    evidence: ['tools/pat-window-oracle.mjs', ...evidence],
    reason,
    producedBy: producedByOf('tools/pat-window-oracle.mjs', commit)
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`pat-window-oracle: verdict invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return v;
}

function gitCommitShort() {
  try {
    return (
      execSync('git rev-parse --short HEAD', { cwd: join(HERE, '..'), stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() || null
    );
  } catch {
    return null; // \u00a7\u2205: not in a git tree is an ABSENCE; the verdict says so in commitReason
  }
}

/** The corpus-free sample the adoption gate runs: a mixed corpus — two recovered, one partial, one
 *  refused — which is the SHORTFALL arm, the one a real run most often lands in. */
export function sampleTally() {
  return { 'SIGNAL RECOVERED': 2, PARTIAL: 1, REFUSED: 1 };
}

/** Group a FLAT root's loose recordings into SESSIONS. PURE (names only, no fs).
 *  One unit per `_ECG.txt` carrying a `YYYYMMDD_HHMMSS` token, keyed on that token and offered
 *  EVERY loose `_PPG.txt` as a candidate — `pickPair` then chooses by measured temporal overlap,
 *  because the PPG's own token trails the ECG's by seconds (the streams start separately inside one
 *  PSL session: 4 s on 2026-06-10, 4 s on 06-11, 3 s on 06-12), so an exact-token join would pair
 *  nothing. An ECG with no token is REPORTED, never silently dropped — an unparseable name is an
 *  absence of a key, not an absence of a recording. */
export function sessionUnits(looseFiles) {
  const tok = (f) => (/_(\d{8}_\d{6})_(?:ECG|PPG)\.txt$/i.exec(f) || [])[1] || null;
  const ppg = looseFiles.filter((f) => /_PPG\.txt$/i.test(f)).sort();
  const units = [];
  const unkeyed = [];
  for (const f of looseFiles.filter((x) => /_ECG\.txt$/i.test(x)).sort()) {
    const k = tok(f);
    if (k === null) unkeyed.push(f);
    else units.push({ key: k, ecg: f, files: [f, ...ppg] });
  }
  units.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { units, unkeyed };
}

/* ── ONE PICKER, EXPORTED — three tools were choosing their input files three ways ────────────
   #2082 fixed this pairing inside `main()` and left `pat-residual-structure.mjs` and
   `pat-drift-attribution.mjs` each carrying their OWN copy of the pre-fix version: two independent
   size-sorts plus a `readFileSync(b).length` comparator that fully re-read every candidate
   O(n log n) times. Both copies were still live on main after #2082 and after #2111.

   **Three instances in one family is not three bugs, it is one absent abstraction.** Fixing the two
   copies would have been the THIRD correct fix of one defect while leaving the mechanism that
   produced copies 2 and 3 fully intact — the next tool needing a picker writes a fourth. So the
   picker is exported and imported; the pairing behaviour is merely what it carries.

   Returns `{ eF, pF }`, or `{ missing }` naming which stream is absent so the CALLER decides how to
   report it (the oracle tallies a named refusal, the analysis tools skip) — the one thing that
   differed between the copies, and the reason a shared helper must not report for its callers. */
export function pickPair(dir, files) {
  /* ── PAIR THE FRAGMENTS BY TIME, NOT BY SIZE (FOLLOWUPS §5 lead, inverted) ──────────────────
     This used to take the LARGEST `_ECG.txt` and the LARGEST Verity `_PPG.txt` in two INDEPENDENT
     size-sorts. On a fragmented night the two winners are from different hours, so the trains do
     not overlap and `oracleNight` refuses "no overlap between the two trains" — a TOOL artifact
     reported as a data verdict. Measured on the 48-night box tree: 15 nights refused that way, and
     EVERY one has an overlapping pair available (2026-08-28: largest-pair 0.00 h, best-pair
     6.31 h; 08-16: 0.00 vs 6.02 across 237 PPG fragments). #2052 made those refusals visible and I
     then filed them as a capture-session fact; they were this function.

     So: choose the (ECG, PPG) pair with the greatest temporal OVERLAP. Spans come from the first
     and last timestamp in each file — an 8 KB read at each end, never a parse.

     ⚠️ NOT concatenating fragments per stream: a concatenated train spans the inter-fragment gaps
     and a lag computed across a gap is meaningless. Per-pair scoring is the honest shape;
     gap-aware segmentation would be its own unit.
     ⚠️ A night whose best pair is genuinely 0 still refuses by the same name — the fix removes the
     artifact, not the refusal. And it cannot manufacture beats: 2026-08-20's best pair is 0.04 h
     (~140 R at 60 bpm) and is expected to refuse on the ≥200-in-overlap bar instead, which is a
     different and defensible reason. */
  const fragSpan = (p) => {
    try {
      const sz = statSync(p).size;
      if (!sz) return null;
      const fd = openSync(p, 'r');
      const CH = 8192;
      const head = Buffer.alloc(Math.min(CH, sz));
      readSync(fd, head, 0, head.length, 0);
      const tail = Buffer.alloc(Math.min(CH, sz));
      readSync(fd, tail, 0, tail.length, Math.max(0, sz - tail.length));
      closeSync(fd);
      const stamp = (s) => {
        const m = s.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
        return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
      };
      const hs = head
        .toString('latin1')
        .split('\n')
        .filter((l) => /\d{4}-\d{2}-\d{2}/.test(l));
      const ts = tail
        .toString('latin1')
        .split('\n')
        .filter((l) => /\d{4}-\d{2}-\d{2}/.test(l));
      if (!hs.length || !ts.length) return null;
      const a = stamp(hs[0]);
      const b = stamp(ts[ts.length - 1]);
      return a != null && b != null && b >= a ? { path: p, a, b, size: sz } : null;
    } catch {
      return null;
    }
  };
  /* `statSync(p).size`, not `readFileSync(p).length`: the old comparator FULLY READ every candidate
     O(n log n) times just to learn its length — 237 PPG fragments on 2026-08-16, read repeatedly. */
  const cands = (re) =>
    files
      .filter((f) => re.test(f))
      .map((f) => join(dir, f))
      .sort((a, b) => statSync(b).size - statSync(a).size);
  const eC = cands(/_ECG\.txt$/);
  // Verity-first preference preserved exactly: fall back to any _PPG.txt only when no Verity exists.
  const pC = cands(/Verity.*_PPG\.txt$/i).length ? cands(/Verity.*_PPG\.txt$/i) : cands(/_PPG\.txt$/);
  if (!eC.length || !pC.length)
    return {
      missing: `missing ${eC.length ? '' : '_ECG.txt'}${!eC.length && !pC.length ? ' and ' : ''}${pC.length ? '' : '_PPG.txt'}`
    };
  /* Default: the largest of each, i.e. exactly today's choice — so a single-fragment night, and a
     night whose spans cannot be read, are byte-identical to the old behaviour. */
  let eF = eC[0];
  let pF = pC[0];
  if (eC.length > 1 || pC.length > 1) {
    const eS = eC.map(fragSpan).filter(Boolean);
    const pS = pC.map(fragSpan).filter(Boolean);
    let bestOv = 0; // only a POSITIVE overlap displaces the default
    let bestSize = -1;
    for (const e of eS) {
      for (const p of pS) {
        const ov = Math.min(e.b, p.b) - Math.max(e.a, p.a);
        const size = e.size + p.size;
        // strictly greater overlap wins; equal overlap breaks on combined size, so the pick is
        // deterministic across runs and independent of readdir order
        if (ov > bestOv || (ov === bestOv && ov > 0 && size > bestSize)) {
          bestOv = ov;
          bestSize = size;
          eF = e.path;
          pF = p.path;
        }
      }
    }
  }
  return { eF, pF };
}

/* ── THE MACHINE-READABLE ROW CARRIES ITS POPULATION AND ITS KNOBS ─────────────────────────────
   §🧾 the object is the API and the prose explains it, but this row published `narrowSd` with no
   count beside it, no untruncated `fullSd`, and no word of which ECG axis, half-width or fiducial
   produced it. `narrowSd` is a spread over the lags inside ±halfWidth of the mode, so the
   POPULATION is one of the things a knob changes, and two rows from two runs can state two
   numbers measured over two different beat sets while reading as one quantity.

   Measured 2026-11-07 over the six frozen box nights (board #4036): 2026-07-24 reads narrowSd 15.1
   over 1462 lags on the index axis and 20.7 over 1653 on the counter axis — and at a half-width
   where both axes admit the IDENTICAL 2910 lags the counter axis is the better of the two, 39.9
   against 35.3. The night's `fullSd`, which truncates nothing, improves 39.0 → 35.3. A pre-stated
   bar read that first pair as a regression, because the row it compared carried neither the count
   nor the full spread nor the axis. The human table printed narrowN and fullSd all along.

   ADDITIVE: every field the row already carried keeps its name and its value, and `run` supplies
   the knobs rather than this function restating a default. */
export function jsonRow(label, isSession, res, v, run, coh, leg) {
  const r = run || {};
  const c = coh || {};
  return {
    [isSession ? 'session' : 'night']: label,
    searchMax: r.searchMax ?? null,
    /* THE KNOBS THAT DECIDE THE NUMBER, so a reader never compares two axes as one. */
    ecgAxis: r.ecgAxis ?? null,
    halfWidth: r.halfWidth ?? null,
    fiducial: r.fiducial ?? null,
    refine: r.refine ?? null,
    /* The optical leg's reference: `false` says that it placed no plausible cadence, `null` unread. */
    refVoted: leg?.refVoted ?? null,
    nVoters: leg?.nVoters ?? null,
    mode: res.mode ?? null,
    modeB: res.modeB ?? null,
    modeBInPhys: res.modeBInPhys ?? null,
    admissibility: v.admissibility,
    modeN: res.modeN ?? null,
    modeInPhys: res.modeInPhys ?? null,
    modeNInPhys: res.modeNInPhys ?? null,
    /* THE POPULATION BESIDE EVERY SPREAD. `narrowN` is what `narrowSd` describes, `fullN` what
       `fullSd` describes, `nullN` what `nullSd` describes — §∅, a spread with no count states
       nothing a later reader can hold a bar against. */
    /* The beats the two spreads above were measured over, and the ones that produced no lag at all:
       a rate with no denominator is the defect this row already names for `narrowSd`. */
    nB: res.nB ?? null,
    nLagsB: res.nLagsB ?? null,
    nBNoFootAfter: res.nBNoFootAfter ?? null,
    nBBeyondMax: res.nBBeyondMax ?? null,
    nBSharedFoot: res.nBSharedFoot ?? null,
    fIn: res.fIn ?? null,
    narrowN: res.narrowN ?? null,
    narrowSd: res.narrowSd ?? null,
    fullN: res.fullN ?? null,
    fullSd: res.fullSd ?? null,
    nullN: res.nullN ?? null,
    nullSd: res.nullSd ?? null,
    /* WHAT STRETCH THE SPREADS ABOVE DESCRIBE. A night that holds the quantity for 75 minutes of
       five hours gives a real narrowSd over a population that is not one regime, and nothing in
       this row said so before these fields (board #4051). The three bin counts sum to `cohBins` by
       construction, so a reader can check the census against itself. */
    cohBinMs: c.binMs ?? null,
    cohIqrBar: c.iqrBar ?? null,
    cohMinN: c.minN ?? null,
    cohBins: c.binsTotal ?? null,
    cohCoherent: c.binsCoherent ?? null,
    cohIncoherent: c.binsIncoherent ?? null,
    cohUnjudgeable: c.binsUnjudgeable ?? null,
    cohScoredBins: c.scoredBins ?? null,
    cohScoredCoherent: c.scoredCoherent ?? null,
    cohCoveredMin: c.coveredMin ?? null,
    cohCoherentMin: c.coherentMin ?? null,
    cohLongestRunMin: c.longestRunMin ?? null,
    cohReason: c.reason ?? null,
    verdict: v.tallyKey,
    refused: v.refused
  };
}

/** PURE. A run that scored no unit, whether none was offered or each one was refused, examined nothing. */
export const runExit = (v) => (v.population.checked ? exitFor(v.status) : exitFor('NOT_RUN', { couldNotLook: true }));

const ARGV_SPEC = {
  valued: ['--dir', '--half-width', '--fiducial', '--ecg-axis', '--search-max'],
  boolean: ['--json', '--no-ecg-refine', '--selftest', '--verdict-sample']
};

async function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'pat-window-oracle' });
  if (argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  const DIR = argv[argv.indexOf('--dir') + 1];
  const HW = Number(argv.includes('--half-width') ? argv[argv.indexOf('--half-width') + 1] : 100);
  /* --fiducial: which PPG train the oracle scores. `foot` (default) is byte-identical to the
     pre-flag tool; `cfd` / `half` are the alternative fiducials `ppgFootTimes` computes on the
     same beats (PPG-FOOT-PLACEMENT §3 / EXTERNAL-METHODS-SURVEY §1). The alternatives are
     index-parallel-with-NaN by contract; the oracle scores a train of event TIMES, so the NaNs
     (edge-unusable beats) are dropped here — order is preserved, no correspondence is consumed. */
  const FID = argv.includes('--fiducial') ? argv[argv.indexOf('--fiducial') + 1] : 'foot';
  /* --ecg-axis: which time axis the ECG train rides (H_axis P2, PPG-FOOT-PLACEMENT-FOLLOWUPS §1
     frozen pre-registration). `linear` (default) is byte-identical to the pre-flag tool; `piecewise`
     asks ecgRpeakTimes for the DSP's host-disciplined tMsAt map. Per the frozen conditions the
     correction is consumed ONLY when the DSP reports it live (`tMsCorrected` — which already
     requires an independent second clock); otherwise the night is ANNOTATED and skipped, never
     scored on a silent zero-correction axis wearing the piecewise label. */
  const AXIS = argv.includes('--ecg-axis') ? argv[argv.indexOf('--ecg-axis') + 1] : 'linear';
  /* Sub-sample R times (`ECGDSP.refinePeaks`) on the ECG leg — ON by default since 2026-09-21, to match
     the shipped `pat-feasibility-worker.js` (#2487). Measured paired over 58 scored box nights: 20 modes
     move (18 by exactly one 10-ms bin, the 7.7 ms whole-sample quantisation), 2 verdicts flip, and the
     two pre-registered invariant nights hold (07-24 405→405, 08-17 215→215). `--no-ecg-refine`
     reproduces every number published before that date. PAT-FORENSICS-AXIS-LEG-ASYMMETRY, last box. */
  const REFINE = !argv.includes('--no-ecg-refine');
  /* `--search-max` varies the interval the MODE IS SEARCHED IN — not `--half-width`, which is the band
     drawn AROUND the mode and is what §4a already swept. The two are independent and only the second
     has ever been varied. `--json` emits the per-night record including `modeN`, the null's own mode,
     which the human table does not print and which is the only way to ask whether a circularly-shifted
     train reaches PHYS as readily as a real one. */
  const SMAX = Number(argv.includes('--search-max') ? argv[argv.indexOf('--search-max') + 1] : MODE_SEARCH_MAX);
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(runVerdict(sampleTally(), { commit: gitCommitShort(), evidence: ['<sample>'] }), null, 2));
    return;
  }
  for (const [flag, v] of [
    ['--half-width', HW],
    ['--search-max', SMAX]
  ]) {
    if (widthOk(v)) continue;
    console.error(`pat-window-oracle: ${flag} must be a number of ms above 0, not "${argv[argv.indexOf(flag) + 1]}".`);
    process.exit(2);
  }
  const JSON_OUT = argv.includes('--json');
  /* ONE record of the knobs, so every row states the run that produced it. */
  const RUN = { searchMax: SMAX, halfWidth: HW, fiducial: FID, ecgAxis: AXIS, refine: REFINE };
  const jsonRows = [];
  if (!DIR || !existsSync(DIR) || !['foot', 'cfd', 'half'].includes(FID) || !['linear', 'counter', 'piecewise'].includes(AXIS)) {
    console.error('usage: node tools/pat-window-oracle.mjs --selftest | --dir <captures root> [--half-width 100] [--fiducial foot|cfd|half] [--ecg-axis linear|counter|piecewise] [--no-ecg-refine]');
    process.exit(2);
  }
  const { getDsps, ecgRpeakTimes, axisOpts, ppgFootTimes } = await import(join(HERE, 'pat-matchrate-strict.mjs'));
  getDsps();
  const entries = readdirSync(DIR);
  /* THE NIGHT WALK IS THE POPULATION. `NIGHT_RE` is the shared NIGHT RULE and travels as the
     snapshot's `re`, so every night-shaped name the rule REFUSED is named in the printed rule line;
     inside a bare `.filter()` the refusal left no trace. `entries` is still read because the flat
     mirror below counts loose recordings, which are not nights.
     Row 2026-10-25-a-hard-coded-year-rule-refuses-a-night-and-the-verdict-reads-eligible-one.

     FIXED 2026-10-26 (row 2026-10-25-a-refused-night-shaped-directory-reads-as-a-flat-root): the
     refused census travels to `rootLayoutVerdict` as its third argument, so a root holding
     `2027-01-02/` beside loose `_ECG.txt` refuses as MIXED instead of scoring as SESSIONS and
     dropping the directory. The decided flat policy (residue 2026-09-02-oracle-flat-root-policy)
     is untouched: a root with no night-shaped child at all still scores as sessions. What changed
     is which roots count as flat — a name the RULE hid is not a name the TREE lacked. */
  const popBefore = snapshotNights(DIR, { re: NIGHT_RE });
  const nights = popBefore.nights.slice().sort();
  const scoredNights = [];
  console.error(`input: ${DIR} \u2014 ${nights.length} night folder(s) offered`);
  /* Refuse a root whose recordings sit outside night directories — see rootLayoutVerdict. */
  const loose = entries.filter((e) => /_(ECG|PPG)\.txt$/i.test(e) && statSync(join(DIR, e)).isFile());
  const layout = rootLayoutVerdict(nights, loose, popBefore.rejectedNightShaped);
  if (!layout.ok) {
    console.error(`\u26d4 REFUSED (${DIR}): ${layout.reason}`);
    process.exit(3);
  }
  console.log(
    `half-width ±${HW} ms · fiducial ${FID} · ecg-axis ${AXIS}${REFINE ? '+refine' : ' (whole-sample R)'} · mode search 0–${SMAX} ms · bands: <=${BAND_RECOVERED} RECOVERED, <${BAND_PARTIAL} PARTIAL, else NO RECOVERY; null must be beaten\n`
  );
  /* A SESSION IS NOT A NIGHT, and the output must not let a reader spend it as one: the banner
     says so, the column is headed `session`, and the JSON row carries `session` instead of
     `night`. See rootLayoutVerdict's census for why no date-derived night key exists here. */
  const SESSIONS = layout.mode === 'sessions';
  if (SESSIONS) console.log(`\u26a0 SESSIONS MODE \u2014 ${layout.note}`);
  /* `n` is the ACCEPTED lag count, and `paired` is the beats of the scored half that produced a lag
     at all — the denominator the column lacked (Shrike report 390 A1). `shared` counts the beats
     that took the next beat's foot, which is a neighbour's measurement, not this beat's. */
  console.log(`${SESSIONS ? 'session' : 'night  '}      mode    n   paired  shared   narrowSD    fullSD     nullSD   verdict`);
  const tally = {};
  /* EVERY skip path is NAMED and TALLIED. The bare `continue`s this replaces are the silent-swallow
     class in this tool's own report: a refusal eaten by a catch (2026-08-18's 8.6 s mid-file step
     vanished from H_axis P2's first run, #2047), a missing-file night that never printed at all, and
     one fixed "too few beats" line covering five different oracleNight causes. A corpus line count
     that doesn't reconcile with the directory count is a filter nobody stated. */
  const refuse = (n, reason) => {
    console.log(`${n}  ⊘ REFUSED — ${reason}`);
    tally.REFUSED = (tally.REFUSED || 0) + 1;
  };
  /* One iteration list for both layouts: a night unit reads its directory, a session unit carries
     its own file list (its ECG plus every loose PPG, paired by overlap below). */
  let units;
  if (SESSIONS) {
    const g = sessionUnits(loose);
    for (const f of g.unkeyed) refuse(f, 'loose _ECG.txt with no YYYYMMDD_HHMMSS token \u2014 no session key');
    units = g.units.map((u) => ({ label: u.key, dir: DIR, files: u.files }));
  } else {
    units = nights.map((n) => ({ label: n, dir: join(DIR, n), files: null }));
  }
  /* One counter per class, so the report says which DIRECTION the half-dependence runs in. A night
     with no second-half mode is counted apart (`bModeAbsent`) and never folded into agreement. */
  const adm = { bothIn: 0, aInBOut: 0, aOutBIn: 0, bothOut: 0, bModeAbsent: 0 };
  const ADM_KEY = { 'both-in': 'bothIn', 'A-in-B-out': 'aInBOut', 'A-out-B-in': 'aOutBIn', 'both-out': 'bothOut' };
  const admFlipped = [];
  const refVote = { scored: 0, notVoted: 0 };
  for (const u of units) {
    const n = u.label;
    const dir = u.dir;
    let files = u.files;
    if (files === null) {
      try {
        files = readdirSync(dir);
      } catch (e) {
        refuse(n, `unreadable night dir (${String(e.message).slice(0, 60)})`);
        continue;
      }
    }
    const paired = pickPair(dir, files);
    if (paired.missing) {
      refuse(n, paired.missing);
      continue;
    }
    const { eF, pF } = paired;
    let E;
    let P;
    try {
      E = ecgRpeakTimes(readFileSync(eF, 'utf8'), runsOf(eF, 'ECG'), axisOpts(AXIS, { refine: REFINE }));
      P = ppgFootTimes(readFileSync(pF, 'utf8'), runsOf(pF, 'PPG'));
    } catch (e) {
      /* The catch cannot narrow WHAT the parse/transform layer throws (it is another module's
         surface), so it narrows what it is allowed to DO with it: name the night, quote the message,
         count it. Under --ecg-axis piecewise this is additionally a P2 denominator exclusion (e.g.
         the sortedness assertion on a large mid-file step), which the wording preserves. */
      refuse(n, `${AXIS === 'piecewise' ? 'piecewise-axis exclusion: ' : ''}${String(e.message).slice(0, 70)}`);
      continue;
    }
    if (AXIS === 'piecewise' && !E.tMsCorrected) {
      refuse(n, `piecewise axis refused (tMsCorrected=false, independent=${E.independent}) — excluded from the P2 denominator`);
      continue;
    }
    const train = FID === 'foot' ? P.times : FID === 'cfd' ? P.cfdTimes : P.halfTimes;
    const fTimes = Array.from(train).filter(Number.isFinite);
    const res = oracleNight(Array.from(E.times), fTimes, HW, SMAX);
    const v = oracleVerdict(res);
    if (v.refused && v.tallyKey === 'REFUSED') {
      refuse(n, res.refusal);
      continue;
    }
    tally[v.tallyKey] = (tally[v.tallyKey] || 0) + 1;
    /* ROWS, NOT NAMES: `notANight` keys on `row.night` and refuses a bare name (board #4054). */
    if (!SESSIONS) scoredNights.push({ night: n, ok: true });
    adm[v.admissibility == null ? 'bModeAbsent' : ADM_KEY[v.admissibility]] += 1;
    if (v.admissibility === 'A-in-B-out' || v.admissibility === 'A-out-B-in') admFlipped.push(`${n} ${v.admissibility} ${res.mode.toFixed(0)}→${res.modeB.toFixed(0)}`);
    /* THE CENSUS RUNS ON THE SAME TWO TRAINS THE SPREAD WAS MEASURED OVER, and takes the split
       back off the result so the two agree by construction rather than by a recomputation that the
       next fix here would desynchronise (the lesson `oracleNight` records above its own split). */
    const coh = coherenceCensus(Array.from(E.times), fTimes, { mid: res.mid });
    if (JSON_OUT) jsonRows.push(jsonRow(n, SESSIONS, res, v, RUN, coh, P));
    /* maxStepMs beside every piecewise row (frozen condition c): a mid-file step smears across one
       anchor gap under piecewise and can itself move a half-mode — discovered here, not post-hoc. */
    const axisNote = AXIS === 'piecewise' ? `  [maxStep ${E.maxStepMs == null ? 'n/a' : E.maxStepMs.toFixed(0) + ' ms'}]` : '';
    console.log(
      `${n}  ${res.mode.toFixed(0).padStart(5)}  ${String(res.narrowN).padStart(5)}  ${String(res.nLagsB ?? '—').padStart(6)}  ${String(res.nBSharedFoot ?? '—').padStart(6)}  ${res.narrowSd.toFixed(1).padStart(8)}  ${res.fullSd.toFixed(1).padStart(8)}  ${res.nullSd.toFixed(1).padStart(8)}   ${v.label}${axisNote}`
    );
    console.log('    ' + cohLine(coh));
    refVote.scored++;
    if (P.refVoted === false) {
      refVote.notVoted++;
      console.log(`    reference channel ${P.refpick.idx} placed no plausible cadence (${P.nVoters} channel(s) voted)`);
    }
  }
  /* THE POPULATION THIS RUN COVERED, printed beside the tally it qualifies. `status` labels MOVEMENT
     of the night population under the run, never coverage; the rule line names what the rule refused.
     In SESSIONS mode the scored units are sessions by the decided policy, so the night offer is the
     population and the line says no night was scored. */
  const population = populationVerdict(popBefore, snapshotNights(DIR, { re: NIGHT_RE }), {
    tool: 'tools/pat-window-oracle.mjs',
    evidence: ['tools/pat-window-oracle.mjs']
  });
  const unscoredNights = notANight({ n: nights.length, nights }, scoredNights);
  /* THE IDENTITY BINDS THE PRINTED FIGURE TO THE ARITHMETIC (board #4088). Sessions mode prints no
     night count, so it passes none. */
  coverageIdentity({ n: nights.length, nights }, scoredNights, unscoredNights, { printedScored: SESSIONS ? null : scoredNights.length });
  console.log(
    `\npopulation: ${popBefore.ok ? popBefore.n + ' night(s) offered under ' + DIR : 'NOT ENUMERATED — ' + popBefore.reason} · ${SESSIONS ? units.length + ' session(s) scored, 0 nights (sessions mode)' : scoredNights.length + ' scored'} · movement ${population.status}${population.reason ? ' — ' + population.reason : ''}`
  );
  const popRuleLine = ruleLine(population);
  if (popRuleLine) console.log('  ' + popRuleLine);
  if (!SESSIONS) console.log(`  offered but not scored: ${unscoredNights.length ? unscoredNights.join(', ') : 'none'}`);
  console.log('POPULATION ' + JSON.stringify(population));
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
  console.log('\nTALLY:', JSON.stringify(tally));
  console.log(`REFERENCE VOTE: ${refVote.notVoted} of ${refVote.scored} scored ${SESSIONS ? 'session' : 'night'}(s) read a reference that did not vote`);
  console.log('HALVES-ADMISSIBILITY:', JSON.stringify(adm));
  for (const line of admFlipped) console.log('  half-dependent: ' + line);
  /* One object beside the prose — the reader above is a human, this one is a machine. */
  const verdict = runVerdict(tally, { commit: gitCommitShort(), evidence: [DIR], admissibility: adm });
  console.log('VERDICT ' + JSON.stringify(verdict));
  if (JSON_OUT) console.log('JSONROWS ' + JSON.stringify({ searchMax: SMAX, rows: jsonRows }));
  process.exitCode = runExit(verdict);
}

if (isCliEntry(import.meta.url)) await main();
