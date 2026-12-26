/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * pat-drift-attribution.mjs — PAT-ROOT-CAUSE-FORENSICS §14: is the slow lag trend INSTRUMENTAL?
 *
 * §14 established that the 20–40 ms residual is a SLOW TREND on 8/8 nights — not white, not
 * respiratory, no coherent HR dependence. It did NOT establish the trend's ORIGIN: an uncorrected
 * inter-device clock (error) and a slow physiological trend (signal) both produce that shape.
 *
 * ┌─ WHY THE OBVIOUS TEST CANNOT WORK ───────────────────────────────────────────────────────────┐
 * │ Comparing the cross-device lag drift against each device's internal intervals is circular,     │
 * │ because it is an ALGEBRAIC IDENTITY:                                                          │
 * │                                                                                              │
 * │   lag_n − lag_0 = (foot_n − R_n) − (foot_0 − R_0) = Σ(footIntervals) − Σ(RR)                  │
 * │                                                                                              │
 * │ That holds whatever the cause, so it discriminates nothing. A clock-rate difference and a     │
 * │ physiological PAT trend BOTH appear as Σff − Σrr. The identity must be recognised rather than  │
 * │ measured, or the pass produces a confident number that means nothing.                         │
 * └──────────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * SO THE TEST NEEDS A THIRD REFERENCE, and on box captures there is one: the capture HOST. Each
 * device carries its own `hostAxis.ppm` — its measured rate against that host. If the trend is
 * instrumental, it is the DIFFERENCE of the two devices' rates and is therefore PREDICTABLE:
 *
 *     predicted lag drift rate  =  (ppm_PPG − ppm_ECG) × 1e-6      [ms of lag per ms elapsed]
 *
 * and the test is whether the OBSERVED slope of lag-vs-time matches it. This works only where the
 * host is a real second clock — `independent === true` — which is exactly the box corpus §17
 * labelled (ECG `independent === false` on 0/448). On a phone capture there is no third reference
 * and the tool REFUSES rather than reporting a comparison it cannot make.
 *
 * ⚠️ READ `hostAxis` FROM THE PARSER, NEVER FROM A WRAPPER. `pat-matchrate-strict.mjs`'s
 * `ecgRpeakTimes`/`ppgFootTimes` RESHAPE the parser record and drop everything they do not name —
 * `rec.hostAxis` is one of the casualties, and reading it through them returns `undefined` on every
 * night, which this tool first reported as "no host reference" on 8 of 8. That is the same
 * drops-what-it-does-not-name trap `ppgdex-dsp.js` documents beside its own forwarding block, hit
 * one layer further out. Parse once and take the axis from the record.
 *
 * ⚠️ THE PPG LEG'S CORRECTION *DOES* REACH THE LAG **HERE** — and this block asserted the opposite
 * until 2026-09-05. It read that the correction "is computed and then discarded" because
 * `ppgFootTimes` indexed `relSec` with a FRACTIONAL foot index that returned `undefined` and fell
 * back to `idx / fs`, citing PAT-FORENSICS-AXIS-LEG-ASYMMETRY's `0/8948 feet`.
 *
 * That was a MIS-ATTRIBUTION ACROSS TWO CONSUMERS, not a stale number. The `0/8948` measurement is
 * live and correct — but it is about **`pat-feasibility-worker.js`**, which still reads
 * `rel[idx] ?? idx / fs`, a RAW SUBSCRIPT that a fractional index can never hit. This tool does not
 * use that path: it imports `ppgFootTimes` from `pat-matchrate-strict.mjs`, whose `timeAt`
 * INTERPOLATES — `rel[lo] + fr * (rel[hi] - rel[lo])` — and has since #1649 (2026-08-23). Two
 * functions, two behaviours, one citation applied to both.
 *
 * Re-measured 2026-09-05 through the exact function this file calls, over the three largest Verity
 * nights in `smoketest-captures`: **72514 of 72514 consensus feet resolve through `relSec`, 0 fall
 * back**, every one a fractional index. So the drift really has been divided out of the beat times
 * this tool measures, and `applied: true` on that record is truthful rather than a discarded
 * correction. The worker's defect is untouched by that and AXIS-LEG-ASYMMETRY remains open on it.
 *
 * The `fs` path is a third thing again, and it is where the correction genuinely IS erased —
 * `ppgdex-dsp.js:556` divides `fs` by (1 + ppm/1e6) and `:557` rounds `fs` to 2 dp, a 181.8 ppm step
 * at 55 Hz. True of `fs`, and not an observation about the lag: foot times come from `relSec` on
 * 100 % of the beats measured. Do not re-derive the discarded-correction conclusion from it.
 *
 * ⚠️ A DEVICE WHOSE CORRECTION WAS APPLIED CONTRIBUTES ~0, NOT ITS ppm. If `applied === true` the
 * rate was already divided out of that device's axis, so its residual contribution is ~0. Using the
 * raw ppm there would predict a drift that the pipeline has already removed — double-counting a
 * correction, which is the mirror of the §🔏 stale-fixture error.
 *
 * PRE-STATED BANDS (closed, on |observed − predicted| / |observed|):
 *   <= 0.30  -> CLOCK EXPLAINS
 *   0.30–0.70 -> PARTIAL
 *   >  0.70  -> CLOCK DOES NOT EXPLAIN  (the trend is physiological or something unnamed)
 *   observed slope ~ 0 -> UNDEFINED (no trend to attribute; reported, never forced into a band)
 *
 * THREE STATES READ NO BAND. A rate its producer declined (a span under 40 min) is never spent. Two legs
 * that both corrected their rate leave nothing to compare: TREND REMAINS. A clock step inside the
 * fitted span refuses: one line through a step reports the step as a slope.
 *
 * 🔴 MEASURE THE SLOPE UNCENSORED. The oracle's accepted set keeps only beats inside mode±halfWidth,
 * so a drifting lag is TRUNCATED: the slope is biased toward zero, and where the window is
 * mis-centred the surviving beats are selected against the drift direction, which can flip the
 * apparent SIGN. Comparing an uncensored prediction against a censored observation is not a fair
 * test, and the first version of this tool did exactly that and reported a confident 8/8. Both arms
 * are now reported — `censored` (the oracle's accepted set) and `raw` (every nearest-forward lag
 * within the mode search) — and the RAW arm is the one the verdict uses.
 *
 * SECONDARY CUE — LINEARITY. A crystal offset is a FIXED ppm, so its drift is straight; a vasomotor
 * or BP trend need not be. R² of the linear fit is reported: high R² is consistent with (but does
 * not prove) a fixed-rate instrumental cause, and low R² argues against one.
 *
 * Usage:
 *   node tools/pat-drift-attribution.mjs --selftest
 *   node tools/pat-drift-attribution.mjs --dir <captures root> [--only a,b,c] [--ecg-axis linear|counter|piecewise]
 * ══════════════════════════════════════════════════════════════════════════════════════════════ */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { coverageIdentity, NIGHT_RE, notANight, populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { clockSteps, stepsInside, unplacedLine } from './pat-window-gates.mjs';
import { readRunsSidecar, readSeamsSidecar, validityLine } from './trio-fold-validity.mjs';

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
const SEAM_VALIDITY = {};
const seamsOf = (streamPath, stream) => readSeamsSidecar(streamPath, stream, { tally: SEAM_VALIDITY }).seamsText;

const HERE = dirname(fileURLToPath(import.meta.url));
export const BAND_EXPLAINS = 0.3;
export const BAND_PARTIAL = 0.7;
export const MIN_SLOPE_MS_PER_MS = 1e-6; // below this there is no trend worth attributing

/* Least-squares slope of y on x, plus R². */
export function linfit(xs, ys) {
  const n = xs.length;
  if (n < 20) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  if (sxx <= 0 || syy <= 0) return null;
  const slope = sxy / sxx;
  return { slope, r2: (sxy * sxy) / (sxx * syy) };
}

/* A device contributes its ppm only if the correction was NOT already applied.
   THE NUMBER AND THE REASON COME OUT OF ONE FUNCTION so they cannot drift apart: `effectivePpm` is a
   projection of this, and every refusal below is named rather than left to the caller to infer from a
   `null`. Before 2026-09-27 a drawn axis printed the BORROWED verdict 'UNDEFINED (no host reference)' —
   §∅'s rule is a NAMED reason, never one belonging to a different gate. */
export function ppmContribution(hostAxis) {
  if (!hostAxis || !hostAxis.ok || !Number.isFinite(hostAxis.ppm)) return { ppm: null, reason: 'axis refused' + (hostAxis && hostAxis.reason ? ' — ' + hostAxis.reason : '') };
  /* ── A DRAWN DEVICE COLUMN HAS NO CRYSTAL, SO IT HAS NO OUTSTANDING DRIFT TO PREDICT ─────────────
     `independent` below cannot catch this and reads the WRONG WAY on it: it compares two COLUMNS, so a
     counter synthesised as `index × an assumed rate` produces a huge residual spread and reads MORE
     independent the coarser the fabrication (a real O2Ring segment: independent:true, deviceDrawn:true,
     ppm −22.83 at a 99.3 % drawn-delta share — a textbook-plausible crystal from a stream with no
     oscillator). Spending that ppm here is not a small error: `pred` is differenced against the other
     leg and `attribute()` then reports CLOCK EXPLAINS, attributing real observed lag drift to a clock
     that does not exist. §7's line is that a drawn axis may be PLACED on a host timeline but never
     SPENT as a second clock, and predicting a rate from it is spending it.
     ORDER: drawn is tested FIRST, matching `device-stability.mjs classifyStability`'s documented
     precedence — "a drawing is disqualified for a stronger reason than an absent second clock" — so the
     reason a reader gets names the stronger fault. Both refusals precede the `applied` contract check
     for the reason the `independent` arm always has: on a refused leg the ppm is never spent, so a
     missing `applied` cannot double-count anything here. */
  if (hostAxis.deviceDrawn === true)
    return { ppm: null, reason: 'device axis drawn — ' + (hostAxis.drawnReason || 'inter-anchor deltas concentrate on one value; a synthesised counter, not a clock, whatever ppm it reports') };
  if (hostAxis.independent === false) return { ppm: null, reason: 'host column is not a second clock' + (hostAxis.inertReason ? ' — ' + hostAxis.inertReason : '') }; // cannot predict
  /* ⚠️ A MISSING `applied` IS A CONTRACT BREACH, NOT A FALSE. The old line was
     `hostAxis.applied === true ? 0 : hostAxis.ppm`, so an absent key fell to the ppm branch —
     "this device's drift is still outstanding". That was correct for ECGDex, which has always
     written the key, and WRONG for PpgDex, which applies the correction
     (`relSec = devMs + correctionAt(devMs)`) and never wrote it: its already-absorbed drift was
     counted a second time. The reader looked right because the only node it was tested against
     happened to emit the key.
     `applied` is owned by the DSP THAT APPLIES THE AXIS, and both nodes now write it with the same
     meaning. So absence is no longer a defensible state: refuse rather than guess a direction,
     because both guesses are wrong half the time and neither is visible. */
  if (typeof hostAxis.applied !== 'boolean') {
    throw new Error(
      'hostAxis.applied missing — the emitting DSP must state whether the correction was applied. ' + 'Guessing it silently double-counts (absent→ppm) or silently discards (absent→0) a real drift.'
    );
  }
  /* A RATE ITS OWN PRODUCER DECLINED IS NOT A RATE. ECGDex writes `applied: false` with the gate that
     fired: under 40 min the ppm measures host-stamp jitter, never a crystal. Spending it here made a
     short night read CLOCK DOES NOT EXPLAIN against a fabricated prediction. */
  if (hostAxis.applied === false && hostAxis.reason) return { ppm: null, reason: 'rate declined by its producer — ' + hostAxis.reason };
  return { ppm: hostAxis.applied === true ? 0 : hostAxis.ppm, reason: null };
}

/* The pre-2026-09-27 surface, unchanged for every caller: the contribution's number alone. */
export function effectivePpm(hostAxis) {
  return ppmContribution(hostAxis).ppm;
}

/* The rate's own qualification: how many anchors, over how long. A ppm never prints without them, and
   an axis that does not say prints `?`, never 0. */
export function ppmBasis(hostAxis) {
  const n = Number.isFinite(hostAxis?.anchors) ? String(hostAxis.anchors) : '?';
  const h = Number.isFinite(hostAxis?.spanMs) ? (hostAxis.spanMs / 3600000).toFixed(1) : '?';
  return `${n}@${h}h`;
}

/* `corrected` is true when BOTH legs already divided their rate out. Then nothing is outstanding and
   there is no prediction to compare: the band would read |obs - 0| / |obs| = 1 on every night and
   print a comparison that never ran. `nSteps` counts the clock steps inside the fitted span; one line
   through a step reports the step as a slope, so the night refuses. */
export function attribute(observedSlope, predictedSlope, { corrected = false, nSteps = 0 } = {}) {
  if (nSteps > 0) return { verdict: `REFUSED (clock-seam: ${nSteps} in the fitted span)`, frac: Number.NaN };
  if (!Number.isFinite(observedSlope) || Math.abs(observedSlope) < MIN_SLOPE_MS_PER_MS) return { verdict: 'UNDEFINED (no trend)', frac: Number.NaN };
  if (!Number.isFinite(predictedSlope)) return { verdict: 'UNDEFINED (no host reference)', frac: Number.NaN };
  if (corrected) return { verdict: 'TREND REMAINS (both rates already corrected, nothing to compare)', frac: Number.NaN };
  const frac = Math.abs(observedSlope - predictedSlope) / Math.abs(observedSlope);
  if (frac <= BAND_EXPLAINS) return { verdict: 'CLOCK EXPLAINS', frac };
  if (frac <= BAND_PARTIAL) return { verdict: 'PARTIAL', frac };
  return { verdict: 'CLOCK DOES NOT EXPLAIN', frac };
}

function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (c, m) => {
    ran += 1;
    if (!c) fails.push(m);
  };
  /* A planted pure clock drift must be attributed to the clock. */
  const t = Array.from({ length: 500 }, (_, i) => i * 900);
  const ppmDiff = 120; // ppm
  const lag = t.map((x) => 300 + x * ppmDiff * 1e-6);
  const f = linfit(t, lag);
  ok(f && Math.abs(f.slope - ppmDiff * 1e-6) < 1e-9, `slope recovers the planted ppm, got ${f?.slope}`);
  ok(f.r2 > 0.999, `a pure ramp is near-perfectly linear, got r2 ${f?.r2}`);
  ok(attribute(f.slope, ppmDiff * 1e-6).verdict === 'CLOCK EXPLAINS', 'planted clock drift => CLOCK EXPLAINS');

  /* A drift the host cannot account for must NOT be attributed to the clock. */
  ok(attribute(f.slope, 5 * 1e-6).verdict === 'CLOCK DOES NOT EXPLAIN', 'a 24x mismatch => CLOCK DOES NOT EXPLAIN');
  ok(attribute(f.slope, 100 * 1e-6).verdict === 'CLOCK EXPLAINS', '120 vs 100 ppm is within 30% => EXPLAINS');
  ok(attribute(f.slope, 60 * 1e-6).verdict === 'PARTIAL', '120 vs 60 ppm is 50% => PARTIAL');

  /* Flat lag => nothing to attribute, and it must not be forced into a band. */
  ok(attribute(0, 1e-5).verdict.startsWith('UNDEFINED'), 'a flat lag yields UNDEFINED, not a verdict');

  /* effectivePpm: applied correction contributes 0; a non-independent host refuses. */
  ok(effectivePpm({ ok: true, ppm: 50, applied: true, independent: true }) === 0, 'applied correction contributes 0');
  ok(effectivePpm({ ok: true, ppm: 50, applied: false, independent: true }) === 50, 'unapplied correction contributes its ppm');
  ok(effectivePpm({ ok: true, ppm: 50, applied: false, independent: false }) === null, 'no independent host => null');

  /* ── A DRAWN AXIS IS NOT A CRYSTAL (residue 2026-09-20-drawn-axis-discriminator-landed-consumers-did-not) ──
     The shape measured on a real O2Ring segment: independent TRUE, deviceDrawn TRUE, a plausible-looking
     ppm. Every assertion here FAILS on origin/main, where the drawn arm does not exist. */
  const drawnAx = { ok: true, ppm: -22.83, applied: false, independent: true, deviceDrawn: true, drawnShare: 0.993, drawnReason: '99.30 % of deltas share one value (>= 67 %)' };
  ok(effectivePpm(drawnAx) === null, `a DRAWN axis contributes no ppm, got ${effectivePpm(drawnAx)}`);
  ok(ppmContribution(drawnAx).reason != null, 'and the refusal carries a reason rather than a bare null');
  /* THE REASON IS ITS OWN, NEVER BORROWED (CLAUDE.md §∅: "a named reason, not a borrowed one"). Before
     this landed the drawn case printed `attribute()`'s 'UNDEFINED (no host reference)' — the NON-INDEPENDENT
     gate's words on a fault that is not independence. This fails if the two ever collapse again. */
  ok(/drawn/i.test(ppmContribution(drawnAx).reason), `the reason names DRAWN, got ${ppmContribution(drawnAx).reason}`);
  ok(!/no host reference/i.test(ppmContribution(drawnAx).reason), 'the drawn reason is not the borrowed independence reason');
  ok(ppmContribution(drawnAx).reason !== ppmContribution({ ok: true, ppm: 50, applied: false, independent: false }).reason, 'drawn and not-independent are DISTINGUISHABLE reasons, not one string');
  /* The spine's own wording is forwarded when it is there, so the cut and the share are not re-derived. */
  ok(ppmContribution(drawnAx).reason.includes('99.30 %'), 'the spine drawnReason is forwarded, not paraphrased');
  /* PRECEDENCE: drawn outranks a derived host column (device-stability.mjs classifyStability). */
  ok(/drawn/i.test(ppmContribution({ ...drawnAx, independent: false }).reason), 'drawn outranks not-independent when BOTH hold');
  /* ANTI-VACUITY — the guard must not refuse everything. A REAL H10 axis (measured drawnShare
     0.0038-0.0677 over 25 files) still contributes its ppm, so a plant cannot pass by blanket refusal. */
  const realAx = { ok: true, ppm: -20.4, applied: false, independent: true, deviceDrawn: false, drawnShare: 0.0677 };
  ok(effectivePpm(realAx) === -20.4, `a real crystal still contributes its ppm, got ${effectivePpm(realAx)}`);
  ok(ppmContribution(realAx).reason === null, 'and a real axis carries no refusal reason');
  /* A drawn axis whose correction was ALREADY APPLIED still refuses — the 0 arm is not a back door. */
  ok(effectivePpm({ ...drawnAx, applied: true }) === null, 'drawn + applied still refuses, rather than contributing 0');
  /* effectivePpm stays a pure projection of the contribution: one source for number and reason. */
  ok(effectivePpm(realAx) === ppmContribution(realAx).ppm && effectivePpm(drawnAx) === ppmContribution(drawnAx).ppm, 'effectivePpm is exactly ppmContribution().ppm');

  /* A declined rate, a corrected pair and a seam each refuse under their own name. */
  const declined = { ok: true, ppm: 1208, applied: false, independent: true, reason: 'span 1500 s < 2400 s' };
  ok(effectivePpm(declined) === null && /span 1500 s/.test(ppmContribution(declined).reason), 'a rate its producer declined is never spent, and its reason travels');
  ok(ppmBasis({ anchors: 12, spanMs: 7200000 }) === '12@2.0h' && ppmBasis({}) === '?@?h', 'the basis names the anchors and the span, and an absent one never reads 0');
  const corr = attribute(f.slope, 0, { corrected: true });
  ok(corr.verdict.startsWith('TREND REMAINS') && Number.isNaN(corr.frac), 'two corrected legs leave no prediction, so no band is read');
  ok(attribute(0, 0, { corrected: true }).verdict === 'UNDEFINED (no trend)', 'a flat lag stays UNDEFINED on a corrected pair');
  ok(attribute(f.slope, ppmDiff * 1e-6, { nSteps: 1 }).verdict.startsWith('REFUSED (clock-seam'), 'a seam in the span refuses a slope that would have matched');

  /* THE IDENTITY, asserted so nobody re-derives the circular test: lag drift IS sum(ff) - sum(rr). */
  const R = [0, 900, 1800, 2700];
  const F = [310, 1215, 2122, 3031];
  const lagDelta = F[3] - R[3] - (F[0] - R[0]);
  const ffSum = F[3] - F[0];
  const rrSum = R[3] - R[0];
  ok(Math.abs(lagDelta - (ffSum - rrSum)) < 1e-9, 'lag drift IS sum(ff)-sum(rr) — identically, so it cannot discriminate');

  console.log(fails.length ? `SELFTEST FAIL (${fails.length})\n  ${fails.join('\n  ')}` : `SELFTEST PASS (${ran}/${ran})`);
  return fails.length === 0;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  /* The sample sits ABOVE the two refusals below: `verify:verdict-adoption` reads it on a box with
     no corpus mounted, and a refusal placed first would refuse the one caller that has nothing to
     refuse over (residue `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample(), null, 2));
    return;
  }
  /* A flag with no value reads as absent: `indexOf` gives -1 for a missing flag, and -1 + 1 is argv[0]. */
  const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const DIR = valueOf('--dir');
  if (argv.includes('--only') && !valueOf('--only')) {
    console.error('--only needs a comma-separated list of nights');
    process.exit(2);
  }
  const ONLY = argv.includes('--only') ? new Set(valueOf('--only').split(',')) : null;
  /* --ecg-axis: the ECG leg's timing. Default `counter`, the H10's own sample counter, since 2026-12-19
     (owner ruling). The predicted slope below models only the host RATE difference. A `linear` axis takes
     one whole-file `fs`, which mixes the worn and off-body sample rates, so it shows a trend that this
     test attributes to "not the clock": 68 ppm on 2026-09-25, measured 2026-09-26. `--ecg-axis linear`
     reproduces a number from before that date. */
  const ECG_AXIS = argv.includes('--ecg-axis') ? argv[argv.indexOf('--ecg-axis') + 1] : 'counter';
  if (!['linear', 'counter', 'piecewise'].includes(ECG_AXIS)) {
    console.error('--ecg-axis must be linear|counter|piecewise');
    process.exit(2);
  }
  if (!DIR || !existsSync(DIR)) {
    console.error('usage: node tools/pat-drift-attribution.mjs --selftest | --dir <root> [--only a,b] [--ecg-axis linear|counter|piecewise]');
    process.exit(2);
  }
  const { getDsps, ecgRpeakTimes, axisOpts, ppgFootTimes, rPeakTimesOnAxis } = await import(join(HERE, 'pat-matchrate-strict.mjs'));
  const { oracleNight, pickPair } = await import(join(HERE, 'pat-window-oracle.mjs'));
  const { acceptedSeries } = await import(join(HERE, 'pat-residual-structure.mjs'));
  const { ECGDSP, PPGDSP } = getDsps();
  console.log(`ecg-axis ${ECG_AXIS}\n`);
  console.log(`bands on |obs-pred|/|obs|: <=${BAND_EXPLAINS} CLOCK EXPLAINS · <=${BAND_PARTIAL} PARTIAL · else CLOCK DOES NOT EXPLAIN\n`);
  console.log('night         ppmECG  ppmPPG   predicted   censored      RAW  |o-p|/o  rawR2   anchors@span ECG PPG   verdict');
  let seamsUnknown = 0;
  let stepsUnplaced = 0;
  let gapNights = 0;
  /* THE SCORED SET IS THE SNAPSHOT THIS RUN REPORTS, never a second walk. `NIGHT_RE` is the SHARED NIGHT
     RULE and goes to `snapshotNights`, which measures it over the same listing;
     `--only` is a SELECTION over that offer and stays here, named by the count it left unread. In
     one `.filter()` the two were indistinguishable, so a narrowed root read exactly like a
     deliberate selection. The three bare `continue`s below drop a night from the attribution table
     with no line, so the offer is what names them at the end rather than a count nobody can chase. */
  const popBefore = snapshotNights(DIR, { re: NIGHT_RE });
  const selected = popBefore.nights.filter((x) => !ONLY || ONLY.has(x));
  const covered = [];
  for (const n of selected) {
    const dir = join(DIR, n);
    let files;
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    /* The oracle's picker, imported — NOT a third local copy. This file used to carry its own
       pre-#2082 version (two independent size-sorts, `readFileSync` in the comparator), so on a
       fragmented night it paired the largest ECG with the largest PPG from a different hour and
       then scored the result. See `pickPair`'s header. */
    const paired = pickPair(dir, files);
    if (paired.missing) continue;
    const { eF, pF } = paired;
    let E;
    let P;
    let eAx;
    let pAx;
    let eClock;
    let pClock;
    let nGaps = 0;
    try {
      const eTxt = readFileSync(eF, 'utf8');
      const pTxt = readFileSync(pF, 'utf8');
      const eRuns = runsOf(eF, 'ECG');
      const pRuns = runsOf(pF, 'PPG');
      E = ecgRpeakTimes(eTxt, eRuns, axisOpts(ECG_AXIS));
      P = ppgFootTimes(pTxt, pRuns);
      /* Straight from the parser — the wrappers above drop `hostAxis` (see header). These two reads
         take the SAME sidecar bytes the wrappers got, held in a const rather than read twice, so the
         tally counts each stream once and the two reads of one night cannot disagree about it. */
      const eSeams = seamsOf(eF, 'ECG');
      const pSeams = seamsOf(pF, 'PPG');
      const eRec = ECGDSP.parseECG(eTxt, { runsText: eRuns, seamsText: eSeams });
      const pRec = PPGDSP.parsePPG(pTxt, { runsText: pRuns, seamsText: pSeams });
      eAx = eRec.hostAxis;
      pAx = pRec.hostAxis;
      eClock = clockSteps(eRec, { at: (i) => rPeakTimesOnAxis(eRec, [i], { axis: ECG_AXIS })[0] });
      pClock = clockSteps(pRec, { at: (i) => pRec.t0Ms + pRec.relSec[i] * 1000 });
      nGaps = (eRec.gaps || []).length;
    } catch {
      continue;
    }
    const R = Array.from(E.times);
    const F = Array.from(P.times);
    const orc = oracleNight(R, F, 100);
    if (!orc || orc.refusal) continue; // a named refusal is a truthy object — skip it explicitly
    /* The oracle's OWN split, not a recomputed one — it derives `mid` from the two trains' overlap
       and its second half is bounded by `hi`, so scoring `t >= mid` over all of R would re-admit the
       beats after the PPG ends that #2034 removed. */
    const rB = R.filter((t) => t >= orc.mid && t <= orc.hi);
    const { lags } = acceptedSeries(rB, F, orc.mode, 100);
    if (lags.length < 50) continue;
    /* time axis = the accepted beats' own R times */
    const times = [];
    {
      let j = 0;
      let k = 0;
      for (let i = 1; i < rB.length && k < lags.length; i++) {
        while (j < F.length && F[j] < rB[i]) j++;
        if (j >= F.length) break;
        const lg = F[j] - rB[i];
        if (lg >= orc.mode - 100 && lg <= orc.mode + 100) {
          times.push(rB[i]);
          k++;
        }
      }
    }
    const fit = linfit(times, lags);
    /* UNCENSORED arm: every nearest-forward lag, no window — see header. */
    const rawT = [];
    const rawL = [];
    {
      let j = 0;
      for (const r of rB) {
        while (j < F.length && F[j] < r) j++;
        if (j >= F.length) break;
        const lg = F[j] - r;
        if (lg >= 0 && lg <= 2000) {
          rawT.push(r);
          rawL.push(lg);
        }
      }
    }
    const rawFit = linfit(rawT, rawL);
    /* Read the CONTRIBUTION, not just the number, so a refusal arrives with its own reason attached
       and prints beside the row it killed rather than as an unexplained `-`. */
    const cE = ppmContribution(eAx);
    const cP = ppmContribution(pAx);
    const pE = cE.ppm;
    const pP = cP.ppm;
    const why = [cE.reason ? 'ECG ' + cE.reason : null, cP.reason ? 'PPG ' + cP.reason : null].filter(Boolean).join('; ');
    const pred = pE == null || pP == null ? Number.NaN : (pP - pE) * 1e-6;
    const nSteps = stepsInside([...eClock.steps, ...pClock.steps], orc.mid, orc.hi).length;
    if (eClock.recorded == null || pClock.recorded == null) seamsUnknown++;
    stepsUnplaced += eClock.unplaced + pClock.unplaced;
    if (ECG_AXIS === 'linear' && nGaps) gapNights++;
    const a = attribute(rawFit?.slope ?? Number.NaN, pred, { corrected: eAx?.applied === true && pAx?.applied === true, nSteps }); // RAW arm decides
    covered.push({ night: n, ok: true });
    console.log(
      `${n}  ${(pE == null ? '-' : pE.toFixed(1)).padStart(7)} ${(pP == null ? '-' : pP.toFixed(1)).padStart(7)}  ${(Number.isFinite(pred) ? (pred * 1e6).toFixed(1) : '-').padStart(10)}  ${(fit ? (fit.slope * 1e6).toFixed(1) : '-').padStart(9)} ${(rawFit ? (rawFit.slope * 1e6).toFixed(1) : '-').padStart(8)}  ${(Number.isFinite(a.frac) ? a.frac.toFixed(2) : '-').padStart(6)}  ${(rawFit ? rawFit.r2.toFixed(2) : '-').padStart(5)}   ${ppmBasis(eAx)} ${ppmBasis(pAx)}   ${a.verdict}${why ? '   [' + why + ']' : ''}`
    );
  }
  console.log('\n(ppm columns and predicted/observed slopes are in ppm, i.e. ms of lag per 1e6 ms elapsed)');
  const population = populationVerdict(popBefore, snapshotNights(DIR, { re: NIGHT_RE }), {
    tool: 'tools/pat-drift-attribution.mjs',
    evidence: ['tools/pat-drift-attribution.mjs']
  });
  /* Named against the SELECTED set: under `--only` the rest of the offer was never a candidate, and
     the line above already states how many nights the selection left unread. */
  const unscored = notANight({ n: selected.length, nights: selected }, covered);
  /* THE PRINTED FIGURE ANSWERS TO THE ARITHMETIC (#4506). The identity holds the scored count to the
     members this run actually read: a short difference, a duplicate night or a member the offer never
     held stops the run, where before the line printed and said nothing. */
  coverageIdentity({ n: selected.length, nights: selected }, covered, unscored, { printedScored: covered.length });
  /* The status labels MOVEMENT, not coverage: `checked` is the intersection of the two snapshots,
     and reading it as a scored count would publish the whole offer as scored. */
  console.log(
    `population: ${popBefore.n} offered under ${DIR} · ${selected.length} selected · ${covered.length} scored · movement ${population.status}${ONLY ? ` · --only left ${popBefore.n - selected.length} offered night(s) unread` : ''}${population.reason ? ' — ' + population.reason : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`selected but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
  console.log('POPULATION ' + JSON.stringify(population));
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
  const seamValidity = validityLine(SEAM_VALIDITY);
  if (seamValidity) console.log('  seam channel: ' + seamValidity);
  if (seamsUnknown) console.log(`  ${seamsUnknown} scored night(s) hold a stream with no readable seam sidecar: recorded seams UNKNOWN there, parser resyncs still counted`);
  console.log(`  ${unplacedLine(stepsUnplaced)}`);
  if (gapNights) console.log(`  ${gapNights} scored night(s) hold an ECG dropout on the linear axis, which folds no dead time: read those slopes on --ecg-axis counter`);
}

/* One synthetic pair of snapshots, so the shape `verify:verdict-adoption` parses needs no corpus.
   The two lists are identical: a sample can state the STABLE case honestly and nothing else. */
function verdictSample() {
  const at = '2026-10-22T00:00:00Z';
  const nights = ['2026-06-10', '2026-06-11'];
  const snap = {
    ok: true,
    root: 'uploads/trio',
    reason: null,
    n: nights.length,
    nights,
    digest: null,
    maxCtimeMs: null,
    at,
    rule: String(NIGHT_RE),
    ruleIsDefault: true,
    rejectedNightShaped: [],
    admittedNonNight: []
  };
  return populationVerdict(snap, snap, { tool: 'tools/pat-drift-attribution.mjs', at, evidence: ['tools/pat-drift-attribution.mjs'] });
}

if (isCliEntry(import.meta.url)) await main();
