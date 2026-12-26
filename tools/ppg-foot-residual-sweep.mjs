#!/usr/bin/env node
/*
 * tools/ppg-foot-residual-sweep.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE RESIDUAL 2.2–13.2 ms — per-night inter-LED foot dispersion against PRE-REGISTERED candidates.
 *
 * PPG-FOOT-PLACEMENT §0's polarity fix left a milder, non-bimodal spread: phone nights span
 * 2.2–13.2 ms inter-LED pairwise IQR and nothing yet says why. This tool measures, per night:
 *
 *   ESTIMAND   per-pair same-beat foot-difference dispersion (SD and IQR — the brief's figure is
 *              IQR), physiology cancelled by construction (same beat, same instant — pat-per-led).
 *   C1         noise-over-slope: robust additive-noise RMS (MAD of SECOND differences /0.6745/√6)
 *              divided by the median foot→peak upstroke slope, per channel; pair predictor
 *              √(p_i² + p_j²). The physical model σ_foot ≈ RMS(noise)/slope.
 *   C2         amplitude-to-noise ratio (median foot→peak amplitude / noiseRms) — the coarse form
 *              of C1. ⚠ The pre-registration named `channelSNR`; that function is LOCAL to
 *              ppgdex-dsp.js and NOT on the PPGDSP namespace — `pat-per-led.mjs`'s guarded read
 *              (`P.channelSNR ? … : NaN`) printed n/a from its birth until 2026-09-01, the
 *              half-wired-mechanism shape again (pat-per-led now delegates to the exported
 *              bandpass/std — FOLLOWUPS §2). Exporting it would move every bundle's
 *              manifestHash for a probe, so C2 is instrumented in-tool instead: same quantity
 *              (signal over noise), substitution recorded in the brief, thresholds unchanged.
 *   C3         motion proxy: same-beat match yield per pair.
 *   C4         beat alternation: lag-1 autocorrelation r1 of the pairwise difference series, plus
 *              the dispersion after a 2-beat average (alternation collapses; noise halves only).
 *
 * The acceptance thresholds live in the brief's pre-registration block, COMMITTED BEFORE this tool
 * first ran on the corpus — this tool prints Spearman ρ per candidate and takes no view on their
 * DIRECTION. It does emit one verdict about the table's POPULATION (`sweepVerdict`): how many
 * nights each ρ was computed over, and whether any ρ exists at all. A run that scored no night
 * refuses the table and exits 2.
 *
 * Polarity is CONSENSUS-FORCED via applyConsensusPolarity (PPG-FOOT-PLACEMENT §0's wiring half):
 * a no-op on the phone tree (orient is never wrong there), real on the box tree.
 *
 *   node tools/ppg-foot-residual-sweep.mjs --selftest
 *   node tools/ppg-foot-residual-sweep.mjs --dir <captures root> [--site ankle|ring] [--json <out>]
 *   node tools/ppg-foot-residual-sweep.mjs --dir <root> --within 2026-06-10   (rule-1 beat probe)
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
 * writes only to the path that the caller gives to `--json`. No default lands in a checkout. The row
 * stays pending, as the brief asks. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dissentStampOf, dissentTallyLine } from './consensus-dissent-core.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { exitFor } from './verdict-exit.mjs';
import { NIGHT_RE, coverageIdentity, notANight, populationVerdict, producedByOf, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the detectors
   below as signal — a flat rail is a plausible diastole, and no reader can tell it from one.
   `readRunsSidecar` names which of four things happened per stream, and the tally prints beside the
   numbers: §∅, reduced coverage annotates, and an ABSENT sidecar is validity UNKNOWN for that
   stream, never a clean one. Most of this corpus predates the writer, so most streams read `absent`
   and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)('../verdict.js');
const DexBuild = createRequire(import.meta.url)(path.join(ROOT, 'tools', 'build-core.js'));
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

export const MATCH_TOL_MS = 150; // same-beat matching across LEDs — mirrored from pat-per-led.mjs

/* ── small stats, exported for the selftest ───────────────────────────────────────────────────── */
export const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
export function sd(a) {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1));
}
export function quantile(a, q) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const i = q * (s.length - 1);
  const lo = Math.floor(i);
  return s[lo] + (i - lo) * ((s[Math.ceil(i)] ?? s[lo]) - s[lo]);
}
export const iqr = (a) => quantile(a, 0.75) - quantile(a, 0.25);
export function lag1(a) {
  if (a.length < 3) return NaN;
  const m = mean(a);
  let num = 0;
  let den = 0;
  for (let i = 0; i < a.length; i++) {
    den += (a[i] - m) ** 2;
    if (i > 0) num += (a[i] - m) * (a[i - 1] - m);
  }
  return den > 0 ? num / den : NaN;
}
/* Spearman rank correlation, average ranks on ties. */
export function spearman(x, y) {
  const n = Math.min(x.length, y.length);
  if (n < 3) return NaN;
  const rank = (v) => {
    const idx = v.map((val, i) => [val, i]).sort((a, b) => a[0] - b[0]);
    const r = new Array(n);
    for (let i = 0; i < n; ) {
      let j = i;
      while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(x.slice(0, n));
  const ry = rank(y.slice(0, n));
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : NaN;
}

/* RANK CORRELATION WITH ITS POPULATION. A printed ρ is a rate, and `spearman` alone reports no
   denominator, so a ρ over three nights read exactly like a ρ over thirty (report 479.3). It also
   ranked a non-finite predictor beside a measured one, which is a fabricated rank. A pair is
   dropped when either value was not measured, the drop is counted, and under three live pairs the
   correlation is `null` with its own reason — never 0 and never NaN dressed as a figure. */
export function rankCorrelation(x, y) {
  const offered = Math.min(x.length, y.length);
  const xs = [];
  const ys = [];
  let dropped = 0;
  for (let i = 0; i < offered; i++) {
    if (Number.isFinite(x[i]) && Number.isFinite(y[i])) {
      xs.push(x[i]);
      ys.push(y[i]);
    } else dropped++;
  }
  if (xs.length < 3)
    return {
      rho: null,
      n: xs.length,
      dropped,
      offered,
      reason: offered === 0 ? 'no night was scored, so the correlation has no population' : `under 3 night(s) carry both values (${xs.length} of ${offered})`
    };
  const rho = spearman(xs, ys);
  return {
    rho: Number.isFinite(rho) ? rho : null,
    n: xs.length,
    dropped,
    offered,
    reason: Number.isFinite(rho) ? null : 'one series has no spread over the scored nights, so a rank correlation is undefined'
  };
}

/* Robust additive-noise RMS: MAD of SECOND differences. First differences do NOT work — the
   selftest caught it: a pulse's diastolic decay is most of the beat and near-constant-slope, so the
   median |Δ| reads the CARDIAC slope, not the noise (2.62 on a noiseless synthetic pulse). Second
   differences vanish on locally-linear segments (rise interior, decay, baseline) and are sparse
   only at the corners, which a median ignores. For white noise Var(Δ²) = 6σ², so
   σ ≈ MAD(Δ²)/0.6745/√6. */
export function noiseRms(sig) {
  const d = [];
  for (let i = 2; i < sig.length; i++) d.push(Math.abs(sig[i] - 2 * sig[i - 1] + sig[i - 2]));
  const m = quantile(d, 0.5);
  return m / 0.6745 / Math.sqrt(6);
}

/* Median foot→peak amplitude in signal units (fractional indices honoured) — C2's numerator. */
export function medianAmp(bp, feet, peaks) {
  const at = (i) => {
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    if (lo < 0 || hi > bp.length - 1) return NaN;
    return lo === hi ? bp[lo] : bp[lo] + (i - lo) * (bp[hi] - bp[lo]);
  };
  const a = [];
  const n = Math.min(feet.length, peaks.length);
  for (let k = 0; k < n; k++) {
    const dv = at(peaks[k]) - at(feet[k]);
    if (dv > 0) a.push(dv);
  }
  return a.length ? quantile(a, 0.5) : NaN;
}

/* Median foot→peak upstroke slope in signal-units per ms (fractional indices honoured). */
export function medianSlope(bp, feet, peaks, fs) {
  const at = (i) => {
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    if (lo < 0 || hi > bp.length - 1) return NaN;
    return lo === hi ? bp[lo] : bp[lo] + (i - lo) * (bp[hi] - bp[lo]);
  };
  const s = [];
  const n = Math.min(feet.length, peaks.length);
  for (let k = 0; k < n; k++) {
    const dv = at(peaks[k]) - at(feet[k]);
    const dtMs = ((peaks[k] - feet[k]) / fs) * 1000;
    if (dv > 0 && dtMs > 0) s.push(dv / dtMs);
  }
  return s.length ? quantile(s, 0.5) : NaN;
}

/* THE RISE CENSUS. `medianAmp` and `medianSlope` fold `min(feet, peaks)` rises, while the pairing
   below uses every foot, so two beat sets feed one night's row (report 479, extra 1). This counts
   the feet that had no peak, so the run can print the gap instead of dropping it in silence. */
export function riseCensus(feet, peaks) {
  const used = Math.min(feet.length, peaks.length);
  return { used, dropped: Math.max(feet.length, peaks.length) - used, feet: feet.length, peaks: peaks.length };
}

/* Same-beat pairing across two foot trains — nearest within tol, one-to-one, monotone
   (pat-per-led's rule, kept identical so the two tools measure the same thing). */
export function pairSame(A, B, tol = MATCH_TOL_MS) {
  const d = [];
  let j = 0;
  for (const a of A) {
    while (j < B.length && B[j] < a - tol) j++;
    if (j >= B.length) break;
    if (Math.abs(B[j] - a) <= tol) d.push(B[j] - a);
  }
  return d;
}

/* Same-beat pairing that returns INDEX pairs — the within-night probe needs to look up each
   matched beat's own upstroke slope, and a compacted diff list cannot recover that correspondence
   (the halfTimes lesson). Same rule as pairSame; kept separate so pairSame stays byte-stable. */
export function pairSameIdx(A, B, tol = MATCH_TOL_MS) {
  const out = [];
  let j = 0;
  for (let i = 0; i < A.length; i++) {
    while (j < B.length && B[j] < A[i] - tol) j++;
    if (j >= B.length) break;
    if (Math.abs(B[j] - A[i]) <= tol) out.push([i, j]);
  }
  return out;
}

/* WITHIN-NIGHT signature probe (pre-registration rule 1's second conjunct): bin matched beats by
   the pair's per-beat MIN upstroke slope (the worse edge governs a difference), report median
   |Δfoot| per tertile. C1/C2's mechanism predicts |Δ| FALLS from the low-slope to the high-slope
   tertile. Pure function of per-beat arrays so the selftest can plant it. */
export function withinNight(slopeMinPerBeat, absDiffPerBeat) {
  const n = Math.min(slopeMinPerBeat.length, absDiffPerBeat.length);
  const rows = [];
  for (let i = 0; i < n; i++) if (isFinite(slopeMinPerBeat[i]) && isFinite(absDiffPerBeat[i])) rows.push([slopeMinPerBeat[i], absDiffPerBeat[i]]);
  if (rows.length < 300) return null;
  rows.sort((a, b) => a[0] - b[0]);
  const t = Math.floor(rows.length / 3);
  const medOf = (seg) =>
    quantile(
      seg.map((r) => r[1]),
      0.5
    );
  const lo = medOf(rows.slice(0, t));
  const mid = medOf(rows.slice(t, 2 * t));
  const hi = medOf(rows.slice(2 * t));
  return { n: rows.length, lo, mid, hi, falls: lo > mid && mid > hi };
}

/* 2-beat average of a difference series — C4's collapse probe: alternation cancels, noise halves. */
export const avg2 = (d) => {
  const o = [];
  for (let i = 0; i + 1 < d.length; i += 2) o.push((d[i] + d[i + 1]) / 2);
  return o;
};

/* ── sample index → wall-clock ms (Shrike 611) ─────────────────────────────────────────────────
   A record with no per-sample stamps runs on its nominal rate, so `i / fs` is its axis. A record
   WITH stamps that holds none at this index is a blank or a seam: the old `i / fs` fallback placed
   that foot on a time no clock measured. It is null now, and the caller counts what it drops. */
export function sampleMs(rec, i) {
  const rel = rec.relSec;
  if (!rel) return rec.t0Ms + (i / rec.fs) * 1000;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  const okI = (k) => rel[k] != null && Number.isFinite(rel[k]);
  if (!(okI(lo) && okI(hi))) return null;
  return rec.t0Ms + (rel[lo] + (i - lo) * (rel[hi] - rel[lo])) * 1000;
}
/* THE LAYOUT'S OWN OFFER. The flat mirror holds no night directories, so its offer is the set of
   nights its filenames name; the empty directory list read as an offer of 0 beside k scored. */
export function layoutOffer(dateDirs, perNight) {
  return dateDirs.length ? [...dateDirs] : [...perNight.keys()].sort();
}

/* ── per-night measurement, DSP-free core (trains + channel stats in, row out) ────────────────── */
export function nightRow(chans) {
  // chans: [{ feetMs, snr, noise, slope }] — ≥2 channels with ≥200 feet each
  const usable = chans.filter((c) => c.feetMs.length >= 200);
  if (usable.length < 2) return null;
  const pairs = [];
  /* Shrike report 887 S1: a pair under 100 matched beats left with a bare `continue`, so the
     worst-pair pick could rest on a remainder the run never named. The thin pairs travel. */
  const pairsThin = [];
  for (let i = 0; i < usable.length; i++)
    for (let j = i + 1; j < usable.length; j++) {
      const d = pairSame(usable[i].feetMs, usable[j].feetMs);
      if (d.length < 100) {
        pairsThin.push({ pair: `${i}-${j}`, n: d.length });
        continue;
      }
      const pi = usable[i].noise / usable[i].slope;
      const pj = usable[j].noise / usable[j].slope;
      pairs.push({
        pair: `${i}-${j}`,
        n: d.length,
        yield: d.length / Math.min(usable[i].feetMs.length, usable[j].feetMs.length),
        sd: sd(d),
        iqr: iqr(d),
        r1: lag1(d),
        sdAvg2: sd(avg2(d)),
        c1: Math.sqrt(pi * pi + pj * pj),
        snrPair: Math.min(usable[i].snr, usable[j].snr)
      });
    }
  return { pairs, pairsThin };
}

/* Shrike report 887 F2: the `--json` file carried the night rows alone, so a reader of the file could
   not state the population or the verdict. Each row is a `night` record, and the last line is the
   `summary` record the console prints. */
function jsonLines(rows, summary) {
  return [...rows.map((r) => JSON.stringify({ kind: 'night', ...r })), JSON.stringify({ kind: 'summary', ...summary })].join('\n') + '\n';
}

function selftest() {
  let fail = 0;
  const ok = (name, cond, detail) => {
    console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
    if (!cond) fail++;
  };
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2;

  console.log('\n### the estimand — pairwise dispersion recovers planted per-channel jitter');
  // three channels see the SAME 1000 beats; per-channel jitter 2 / 4 / 8 ms
  const base = [];
  let t = 0;
  for (let i = 0; i < 1000; i++) {
    t += 900 + rnd() * 200;
    base.push(t);
  }
  const chan = (j) => base.map((b) => b + rnd() * j * Math.sqrt(3)); // uniform, SD = j
  const A = chan(2);
  const B = chan(4);
  const C = chan(8);
  const dAB = pairSame(A, B);
  const dAC = pairSame(A, C);
  ok('same-beat pairing keeps ~every beat', dAB.length > 950, `${dAB.length}/1000`);
  const expAB = Math.sqrt(2 * 2 + 4 * 4);
  const expAC = Math.sqrt(2 * 2 + 8 * 8);
  ok('pair SD ≈ √(σi²+σj²) for 2⊕4', Math.abs(sd(dAB) - expAB) < 0.6, `${sd(dAB).toFixed(2)} vs ${expAB.toFixed(2)}`);
  ok('pair SD ≈ √(σi²+σj²) for 2⊕8', Math.abs(sd(dAC) - expAC) < 0.9, `${sd(dAC).toFixed(2)} vs ${expAC.toFixed(2)}`);

  console.log('\n### C4 — planted ALTERNATION is visible in r1 and collapses under a 2-beat average');
  const alt = base.map((b, i) => b + (i % 2 ? 6 : -6) + rnd() * 1);
  const clean = base.map((b) => b + rnd() * 1);
  const dAlt = pairSame(clean, alt);
  ok('alternating night reads r1 ≤ −0.3', lag1(dAlt) <= -0.3, `r1=${lag1(dAlt).toFixed(2)}`);
  ok('non-alternating night does not', Math.abs(lag1(pairSame(clean, chan(3)))) < 0.2, `r1=${lag1(pairSame(clean, chan(3))).toFixed(2)}`);
  ok('2-beat average collapses alternation ≥60 %', sd(avg2(dAlt)) < 0.4 * sd(dAlt), `${sd(dAlt).toFixed(2)} → ${sd(avg2(dAlt)).toFixed(2)}`);
  const dNoise = pairSame(clean, chan(6));
  ok('…but only halves plain noise (the discriminator)', sd(avg2(dNoise)) > 0.55 * sd(dNoise), `${sd(dNoise).toFixed(2)} → ${sd(avg2(dNoise)).toFixed(2)}`);

  console.log('\n### C1 — noiseRms and medianSlope read a synthetic pulse correctly');
  const fs2 = 100;
  const bp = new Float64Array(fs2 * 60);
  const feet = [];
  const peaks = [];
  for (let b = 0; b < 59; b++) {
    const f = b * fs2 + 10;
    const p = f + 20; // 200 ms rise
    for (let i = f; i <= p; i++) bp[i] = ((i - f) / (p - f)) * 100;
    for (let i = p + 1; i < f + fs2 && i < bp.length; i++) bp[i] = Math.max(0, 100 - (i - p) * 2.5);
    feet.push(f);
    peaks.push(p);
  }
  ok('medianSlope of a 100-unit/200 ms ramp is 0.5 u/ms', Math.abs(medianSlope(bp, feet, peaks, fs2) - 0.5) < 1e-9, `${medianSlope(bp, feet, peaks, fs2)}`);
  ok('medianAmp of the same pulse is 100', Math.abs(medianAmp(bp, feet, peaks) - 100) < 1e-9, `${medianAmp(bp, feet, peaks)}`);
  const noisy = bp.map((v) => v + rnd() * 3 * Math.sqrt(3)); // uniform, σ=3
  const nr = noiseRms(noisy);
  ok('noiseRms recovers planted σ=3 within 40 %', nr > 1.8 && nr < 4.2, `${nr.toFixed(2)}`);
  ok('noiseRms is robust to the pulse itself (clean pulse ≪ planted σ)', noiseRms(bp) < 1.0, `${noiseRms(bp).toFixed(3)}`);

  console.log('\n### withinNight — a planted slope→jitter law is seen, and its absence is not');
  {
    const slopes = [];
    const diffs = [];
    for (let i = 0; i < 900; i++) {
      const s = 0.2 + ((i * 7919) % 900) / 900; // deterministic spread of slopes 0.2–1.2
      slopes.push(s);
      diffs.push(Math.abs(rnd()) * (1 / s)); // |Δ| ∝ 1/slope — the C1 mechanism
    }
    const w = withinNight(slopes, diffs);
    ok('planted 1/slope law ⇒ falls across tertiles', w && w.falls, w ? `${w.lo.toFixed(2)} > ${w.mid.toFixed(2)} > ${w.hi.toFixed(2)}` : 'null');
    const flat = withinNight(
      slopes,
      slopes.map(() => Math.abs(rnd()))
    );
    ok('slope-independent jitter ⇒ does NOT report falls', flat && !flat.falls, flat ? `${flat.lo.toFixed(2)} / ${flat.mid.toFixed(2)} / ${flat.hi.toFixed(2)}` : 'null');
    ok('under 300 usable beats refuses', withinNight(slopes.slice(0, 100), diffs.slice(0, 100)) === null);
  }

  console.log('\n### Spearman — exact on monotone, ~0 on independent, sign on reversed');
  ok('monotone ⇒ +1', spearman([1, 2, 3, 4, 5], [10, 20, 30, 40, 50]) === 1);
  ok('reversed ⇒ −1', spearman([1, 2, 3, 4, 5], [5, 4, 3, 2, 1]) === -1);
  const xs = [];
  const ys = [];
  for (let i = 0; i < 200; i++) {
    xs.push(rnd());
    ys.push(rnd());
  }
  ok('independent ⇒ |ρ| < 0.15', Math.abs(spearman(xs, ys)) < 0.15, `${spearman(xs, ys).toFixed(3)}`);

  console.log('\n### nightRow — the C1 predictor orders nights the way the planted noise does');
  const mk = (noise) => ({
    feetMs: base.map((b) => b + rnd() * noise * Math.sqrt(3)),
    snr: 10 / noise,
    noise,
    slope: 1
  });
  const quiet = nightRow([mk(1), mk(1), mk(1)]);
  const loud = nightRow([mk(6), mk(6), mk(6)]);
  ok(
    'quiet night < loud night on every pair',
    quiet.pairs.every((p) => p.sd < Math.min(...loud.pairs.map((q) => q.sd)))
  );
  ok('C1 predictor orders with it', quiet.pairs[0].c1 < loud.pairs[0].c1);
  ok('fewer than 2 usable channels refuses', nightRow([mk(1)]) === null);
  /* Shrike report 887 S1: a channel that starts after the others end matches no beat, and both its pairs are named. */
  const far = { ...mk(1), feetMs: mk(1).feetMs.map((t) => t + 1e9) };
  const thin = nightRow([mk(1), mk(1), far]);
  ok(
    'a pair under 100 matched beats is named, never dropped in silence',
    thin.pairs.length === 1 && thin.pairsThin.length === 2 && thin.pairsThin.every((t) => t.n < 100),
    JSON.stringify(thin.pairsThin)
  );
  ok('CONTROL · three matching channels name no thin pair', quiet.pairsThin.length === 0, quiet.pairsThin.length);
  /* Shrike report 887 F2: the file states its population and its verdict. */
  const jl = jsonLines([{ night: '2026-01-01' }], { population: { scored: 1 }, verdict: { status: 'PASS' } })
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  ok('the json file ends with the summary record', jl.length === 2 && jl[0].kind === 'night' && jl[1].kind === 'summary' && jl[1].verdict.status === 'PASS', JSON.stringify(jl));

  /* ∅ THE POPULATION OF A RATE, AND A SWEEP THAT SCORED NOTHING (reports 479.2 and 479.3) */
  const rc = rankCorrelation([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]);
  ok('a rank correlation states the pairs it used', rc.n === 5 && rc.dropped === 0 && Math.abs(rc.rho - 1) < 1e-12);
  const rcDrop = rankCorrelation([1, NaN, 3, 4, 5], [2, 4, 6, null, 10]);
  ok('a pair with an unmeasured value is dropped and counted', rcDrop.n === 3 && rcDrop.dropped === 2 && rcDrop.offered === 5);
  const rcShort = rankCorrelation([1, 2], [2, 4]);
  ok('under 3 live pairs the correlation is null with a reason', rcShort.rho === null && /under 3 night/.test(rcShort.reason));
  const rcNone = rankCorrelation([], []);
  ok('no scored night names itself, never a zero', rcNone.rho === null && rcNone.n === 0 && /no night was scored/.test(rcNone.reason));
  const rcFlat = rankCorrelation([5, 5, 5, 5], [1, 2, 3, 4]);
  ok('a flat predictor is undefined, not 0', rcFlat.rho === null && /no spread/.test(rcFlat.reason));

  const emptyTable = [
    ['C1', rankCorrelation([], [])],
    ['C2', rankCorrelation([], [])],
    ['C3', rankCorrelation([], [])],
    ['C4', rankCorrelation([], [])]
  ];
  const vNone = sweepVerdict({ offered: 4, scored: 0, table: emptyTable });
  ok('a sweep that scored no night is NOT_RUN with a null result', vNone.status === 'NOT_RUN' && vNone.result === null && vNone.population.checked === 0);
  ok('and the refusal names the offer', /of 4 offered/.test(vNone.reason));
  const liveTable = [
    ['C1', rankCorrelation([1, 2, 3, 4], [1, 2, 3, 4])],
    ['C2', rankCorrelation([1, 2, 3, 4], [4, 3, 2, 1])],
    ['C3', rankCorrelation([1, 2, 3, 4], [1, 3, 2, 4])],
    ['C4', rankCorrelation([1, 2, 3, 4], [2, 1, 4, 3])]
  ];
  const vAll = sweepVerdict({ offered: 5, scored: 4, table: liveTable });
  ok('four candidates over four nights PASS with no reason', vAll.status === 'PASS' && vAll.reason === null && vAll.population.eligible === 5);
  const mixed = [liveTable[0], liveTable[1], ['C3', rankCorrelation([1, 2], [1, 2])], ['C4', rankCorrelation([], [])]];
  ok('a partly estimated table is SHORTFALL, not PASS', sweepVerdict({ offered: 4, scored: 4, table: mixed }).status === 'SHORTFALL');
  const blind = [
    ['C1', rankCorrelation([1, 2], [1, 2])],
    ['C2', rankCorrelation([1, 2], [1, 2])],
    ['C3', rankCorrelation([1, 2], [1, 2])],
    ['C4', rankCorrelation([1, 2], [1, 2])]
  ];
  ok('no candidate with a ρ over scored nights is UNKNOWN', sweepVerdict({ offered: 2, scored: 2, table: blind }).status === 'UNKNOWN');
  /* Shrike report 1069 S1: UNKNOWN could not look, the same as NOT_RUN, so both exit 2. */
  ok('an UNKNOWN sweep exits 2', sweepExit(sweepVerdict({ offered: 2, scored: 2, table: blind })) === 2);
  const wr = (o) => withinRefusal({ target: 'T', offered: true, nights: 3, read: 1, estimates: 1, ...o });
  ok('within · a night the layout never offered says so', /not among the 3/.test(wr({ offered: false, read: 0, estimates: 0 })));
  ok('within · an offered night that did not parse is not called unoffered', /gave no readable record/.test(wr({ read: 0, estimates: 0 })));
  ok('within · a night with no estimate is a refusal', /no estimate/.test(wr({ estimates: 0 })));
  ok('within · CONTROL: one estimate is an answer', wr({}) === null);
  ok('a NOT_RUN sweep exits 2', sweepExit({ status: 'NOT_RUN' }) === 2);
  ok('a SHORTFALL or PASS sweep exits 0', sweepExit({ status: 'SHORTFALL' }) === 0 && sweepExit({ status: 'PASS' }) === 0);
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'foot-sweep-'));
  const cli = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--dir', emptyRoot], { encoding: 'utf8' });
  fs.rmSync(emptyRoot, { recursive: true, force: true });
  ok('the CLI over a root with no night exits through the verdict map', cli.status === 2 && /"status":"NOT_RUN"/.test(cli.stdout), `exit ${cli.status}`);
  ok(
    'every verdict shape is a valid tepna.verdict/1',
    [vNone, vAll, sweepVerdict({ offered: 4, scored: 4, table: mixed }), sweepVerdict({ offered: 2, scored: 2, table: blind })].every((v) => Verdict.validate(v).ok)
  );

  const cen = riseCensus([1, 2, 3, 4], [1, 2, 3]);
  ok('the rise census counts the feet that had no peak', cen.used === 3 && cen.dropped === 1 && cen.feet === 4);
  ok('an equal-length pair drops nothing', riseCensus([1, 2], [1, 2]).dropped === 0);
  /* Shrike 611: a stamped record never invents a time for an unstamped sample. */
  ok('a record with no stamps runs on its nominal rate', sampleMs({ t0Ms: 1000, fs: 50, relSec: null }, 25) === 1500);
  ok('a stamped sample interpolates between its stamps', Math.abs(sampleMs({ t0Ms: 0, fs: 50, relSec: [0, 0.02, 0.06] }, 1.5) - 40) < 1e-9);
  ok('an unstamped sample in a stamped record is null, never i / fs', sampleMs({ t0Ms: 0, fs: 50, relSec: [0, null, 0.06] }, 1) === null);
  ok('a half-stamped interval is null too', sampleMs({ t0Ms: 0, fs: 50, relSec: [0, 0.02, null] }, 1.5) === null);
  ok('the directory layout offers its directories', layoutOffer(['2026-07-02', '2026-07-01'], new Map([['x', []]])).join() === '2026-07-02,2026-07-01');
  ok(
    'the flat layout offers the nights its filenames name',
    layoutOffer(
      [],
      new Map([
        ['2026-06-11', []],
        ['2026-06-10', []]
      ])
    ).join() === '2026-06-10,2026-06-11'
  );

  console.log(`\n${fail === 0 ? 'PASS — estimand, plants, predictors and refusals all hold' : `FAIL — ${fail} problem(s)`}`);
  return fail > 0 ? 1 : 0;
}

/* THE SWEEP'S OWN VERDICT — the population of its candidate table, never the direction of the
   four hypotheses (those thresholds live in the brief's pre-registration block, and this tool
   still takes no view on them). The only machine-readable object the corpus path used to emit was
   the population-MOVEMENT verdict, which reads green over a sweep that scored no night (report
   479.2). This one states how many nights the table was computed over, and how many candidates
   carry a ρ at all. */
/* THE CODE THE SWEEP'S VERDICT EARNS (Shrike report 1069 S1). UNKNOWN — scored nights
   and no candidate with a ρ — exited 0 beside NOT_RUN's 2, so a caller read a table of n/a as a clean
   run. Both mean the sweep could not look, so both earn 2 through the one shared map. */
/** PURE. Why the within-night probe has no answer, or `null` when at least one pair gave an estimate. */
export function withinRefusal({ target, offered, nights, read, estimates }) {
  if (!offered) return `⊘ ${target} is not among the ${nights} night(s) this layout offers, so the within-night probe read nothing`;
  if (!read) return `⊘ ${target} is offered and gave no readable record (the line above has the reason), so the within-night probe read nothing`;
  if (!estimates) return `⊘ ${target} was read and no channel pair holds 300 usable beats, so the within-night probe has no estimate`;
  return null;
}
export function sweepExit(sweep) {
  return exitFor(sweep.status, { couldNotLook: true });
}

export function sweepVerdict({ offered, scored, table, commit = null, commitReason = null, at = null }) {
  const candidates = table.map(([name, v]) => ({ name, rho: v.rho, n: v.n, dropped: v.dropped, reason: v.reason }));
  const withRho = candidates.filter((c) => c.rho != null).length;
  const status = scored === 0 ? 'NOT_RUN' : withRho === table.length ? 'PASS' : withRho === 0 ? 'UNKNOWN' : 'SHORTFALL';
  const reason =
    status === 'PASS'
      ? null
      : status === 'NOT_RUN'
        ? `no night was scored of ${offered} offered by the layout, so the candidate table has no population`
        : `${withRho} of ${table.length} candidate(s) carry a ρ over ${scored} scored night(s); the rest name their own reason`;
  return {
    schema: 'tepna.verdict/1',
    gate: 'ppg-foot-residual-sweep',
    scope: 'internal',
    status,
    population: { checked: scored, eligible: offered, excluded: Math.max(0, offered - scored) },
    criterion: { name: 'candidates_with_a_population', threshold: table.length, unit: 'candidates', direction: 'gte' },
    result: status === 'NOT_RUN' ? null : { scoredNights: scored, candidates },
    reason,
    evidence: ['tools/ppg-foot-residual-sweep.mjs', 'briefs/PPG-FOOT-PLACEMENT-2026-08-12-BRIEF.md'],
    producedBy: producedByOf('tools/ppg-foot-residual-sweep.mjs', commit, commitReason),
    at: at || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
}

/* ── corpus runner ────────────────────────────────────────────────────────────────────────────── */
/* THE SAMPLE THE ADOPTION GATE READS — two identical fabricated snapshots, so the object is
   complete and no corpus is touched. */
function verdictSample() {
  const at = '2026-10-25T00:00:00Z';
  const nights = ['2026-08-03', '2026-08-04'];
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
  return populationVerdict(snap, snap, {
    tool: 'tools/ppg-foot-residual-sweep.mjs',
    at,
    evidence: ['tools/ppg-foot-residual-sweep.mjs']
  });
}
export { verdictSample };

async function main() {
  if (argv.includes('--selftest')) process.exit(selftest());
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    process.exit(0);
  }
  const DIR = arg('--dir', null);
  const SITE = arg('--site', 'ankle');
  const JSON_OUT = arg('--json', null);
  const WITHIN = arg('--within', null); // one night: beat-level slope-tertile probe (pre-reg rule 1)
  if (!DIR || !fs.existsSync(DIR)) {
    console.error('usage: node tools/ppg-foot-residual-sweep.mjs --selftest | --dir <captures root> [--site ankle|ring] [--json <out>]');
    process.exit(2);
  }
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Math,
    JSON,
    Date,
    Uint8Array,
    Int16Array,
    Float32Array,
    Float64Array,
    Array,
    Object,
    Number,
    String,
    isFinite,
    isNaN,
    parseInt,
    parseFloat
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  for (const f of ['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-dsp.js']) vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(ROOT, f), 'utf8')), ctx, { filename: f });
  const P = ctx.PPGDSP;
  const RE = { ring: /o2ring.*_PPG\.txt$/i, ankle: /veritysense.*_PPG\.txt$|polar_sense.*_PPG\.txt$/i };
  /* Two corpus layouts, auto-detected: the box tree keeps date-named subdirectories
     (2026-07-17/…), the phone-tree mirror (`Ecg-nightly-archive`) is FLAT with the date only in
     the filename stamp (…_20260610_211539_PPG.txt). Both resolve to one candidate file per night —
     the largest, the convention every sibling uses. */
  /* ONE WALK FOR THE NIGHT LAYOUT, AND THAT WALK IS THE POPULATION. `NIGHT_RE` is the shared
     NIGHT RULE and travels as the walk's `re`, so `snapshotNights` names every night-shaped name it
     refused rather than dropping it inside a `.filter()`. Row
     2026-10-25-a-hard-coded-year-rule-refuses-a-night-and-the-verdict-reads-eligible-one. The flat
     mirror below carries no night directories at all, so the population there reads 0 night-shaped
     names and the layout word beside it says which branch ran. */
  const popBefore = snapshotNights(DIR, { re: NIGHT_RE });
  const entries = fs.readdirSync(DIR);
  const dateDirs = popBefore.nights.filter((n) => fs.statSync(path.join(DIR, n)).isDirectory());
  const perNight = new Map(); // night -> [{f,s}]
  if (dateDirs.length) {
    for (const n of dateDirs) {
      const dir = path.join(DIR, n);
      const c = fs
        .readdirSync(dir)
        .filter((f) => RE[SITE].test(f))
        .map((f) => ({ f: path.join(dir, f), s: fs.statSync(path.join(dir, f)).size }));
      if (c.length) perNight.set(n, c);
    }
  } else {
    for (const f of entries.filter((f) => RE[SITE].test(f))) {
      const m = /_(\d{8})\d{6}_|_(\d{8})_/.exec(f);
      if (!m) continue;
      const d = m[1] || m[2];
      const night = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
      if (!perNight.has(night)) perNight.set(night, []);
      perNight.get(night).push({ f: path.join(DIR, f), s: fs.statSync(path.join(DIR, f)).size });
    }
  }
  const rows = [];
  let withinSeen = 0;
  let withinEstimates = 0;
  if (!WITHIN) console.log('night        pair    n    yield    SD      IQR     r1    SD(avg2)   C1(n/s)  ANRmin');
  for (const n of [...perNight.keys()].sort()) {
    if (WITHIN && n !== WITHIN) continue;
    const cand = perNight.get(n).sort((a, b) => b.s - a.s)[0];
    if (!cand) continue;
    let rec;
    try {
      const txt = fs.readFileSync(cand.f, 'utf8');
      const runsText = runsOf(cand.f, 'PPG');
      rec = runsText ? P.parsePPG(txt, { runsText }) : P.parsePPG(txt);
    } catch (e) {
      console.log(`${n}  ⊘ parse failed (${String(e.message).slice(0, 60)})`);
      continue;
    }
    /* every skip prints its reason — a silent `continue` is an invisible filter, and a count
       without its filter is not a fact */
    if (!rec || !rec.ch || rec.ch.length < 2 || rec.t0Ms == null) {
      console.log(`${n}  ⊘ ${!rec || !rec.ch ? 'no channels' : rec.ch.length < 2 ? `only ${rec.ch.length} channel` : 'no timestamp'}`);
      continue;
    }
    const per = rec.ch.map((c) => P.detectChannel(c, rec.fs));
    /* ∅ THE RETURN IS THE ONLY RECORD THAT THIS NIGHT MOVED, and the signs are read BEFORE the pass:
       after it the dissenter carries the majority sign and every night reads unanimous (row
       2026-11-04-pat-figures-were-published-under-the-overruled-polarity). The stamp rides the night
       row, so `--json` carries it too. */
    const vote = P.polarityVote(per, rec.fs);
    const signsBefore = vote.signs;
    const pol = dissentStampOf(
      signsBefore,
      P.applyConsensusPolarity(per, (i, sgn) => P.detectChannel(rec.ch[i], rec.fs, sgn), rec.fs),
      vote.maj
    );
    let unstamped = 0;
    const chans = per.map((p) => {
      const noise = noiseRms(p.bp);
      const feetMs = [];
      for (const f of p.feet) {
        const t = sampleMs(rec, f);
        if (t == null) unstamped++;
        else feetMs.push(t);
      }
      return {
        feetMs,
        snr: medianAmp(p.bp, p.feet, p.peaks) / noise, // in-tool ANR — see the C2 header note
        noise,
        slope: medianSlope(p.bp, p.feet, p.peaks, rec.fs),
        rise: riseCensus(p.feet, p.peaks)
      };
    });
    /* THE TWO BEAT SETS, NAMED. The amplitude and slope statistics fold one rise per foot that has
       a peak; the pairing below uses every foot. The gap is printed, so a reader never reads the
       predictors and the estimand as one population. */
    const riseDropped = chans.reduce((a, c) => a + c.rise.dropped, 0);
    if (riseDropped > 0) console.log(`${n}  ⚠ ${riseDropped} foot/feet with no peak: the C1 and C2 predictors fold fewer beats than the pairing`);
    if (WITHIN) {
      /* Per-beat upstroke slope per channel, index-parallel with its feet. */
      const slopeOf = (p) => {
        const at = (i) => {
          const lo = Math.floor(i);
          const hi = Math.ceil(i);
          if (lo < 0 || hi > p.bp.length - 1) return NaN;
          return lo === hi ? p.bp[lo] : p.bp[lo] + (i - lo) * (p.bp[hi] - p.bp[lo]);
        };
        return p.feet.map((f, k) => {
          const pk = p.peaks[k];
          const dv = at(pk) - at(f);
          const dtMs = ((pk - f) / rec.fs) * 1000;
          return dv > 0 && dtMs > 0 ? dv / dtMs : NaN;
        });
      };
      const slopes = per.map(slopeOf);
      withinSeen++;
      console.log(`${n} — within-night slope-tertile probe (median |Δfoot| ms per per-beat MIN-slope tertile)`);
      for (let i = 0; i < chans.length; i++)
        for (let j = i + 1; j < chans.length; j++) {
          const idx = pairSameIdx(chans[i].feetMs, chans[j].feetMs);
          const sMin = idx.map(([a, b]) => Math.min(slopes[i][a], slopes[j][b]));
          const aDiff = idx.map(([a, b]) => Math.abs(chans[j].feetMs[b] - chans[i].feetMs[a]));
          const w = withinNight(sMin, aDiff);
          if (w) withinEstimates++;
          console.log(
            w
              ? `  ${i}-${j}  n=${w.n}  loSlope ${w.lo.toFixed(2)} · mid ${w.mid.toFixed(2)} · hiSlope ${w.hi.toFixed(2)}  ${w.falls ? 'FALLS ✓' : 'does not fall'}`
              : `  ${i}-${j}  ⊘ under 300 usable beats`
          );
        }
      continue;
    }
    const row = nightRow(chans);
    if (!row) {
      console.log(`${n}  ⊘ fewer than 2 pairable channels`);
      continue;
    }
    const thinLine = row.pairsThin.map((t) => `${t.pair} (${t.n})`).join(', ');
    if (!row.pairs.length) {
      console.log(`${n}  ⊘ every pair matched under 100 beats: ${thinLine}`);
      continue;
    }
    if (row.pairsThin.length) console.log(`${n}  ${row.pairsThin.length} pair(s) under 100 matched beats left the worst-pair pick: ${thinLine}`);
    for (const p of row.pairs)
      console.log(
        `${n}  ${p.pair}  ${String(p.n).padStart(6)}  ${(100 * p.yield).toFixed(0).padStart(4)}%  ${p.sd.toFixed(2).padStart(6)}  ${p.iqr.toFixed(2).padStart(6)}  ${p.r1.toFixed(2).padStart(5)}  ${p.sdAvg2.toFixed(2).padStart(7)}  ${p.c1.toFixed(3).padStart(8)}  ${isFinite(p.snrPair) ? p.snrPair.toFixed(2).padStart(6) : '     —'}`
      );
    if (unstamped) console.log(`${n}  ${unstamped} foot/feet fell on a sample with no stamp and left the trains`);
    rows.push({ night: n, fs: rec.fs, pol, rises: chans.map((c) => c.rise), unstampedFeet: unstamped, ...row });
  }
  /* THE POPULATION THIS RUN COVERED, printed before the cross-night figures it qualifies. The
     status labels MOVEMENT of the night population under the run, never coverage. */
  const population = populationVerdict(popBefore, snapshotNights(DIR, { re: NIGHT_RE }), {
    tool: 'tools/ppg-foot-residual-sweep.mjs',
    evidence: ['tools/ppg-foot-residual-sweep.mjs']
  });
  /* ROWS, NOT NAMES: `notANight` keys on `row.night` and refuses a bare name (board #4054). */
  const scored = rows.map((r) => ({ night: r.night, ok: true }));
  const offer = layoutOffer(dateDirs, perNight);
  const unscored = notANight({ n: offer.length, nights: offer }, scored);
  /* THE IDENTITY BINDS THE PRINTED FIGURE TO THE ARITHMETIC (board #4088). */
  coverageIdentity({ n: offer.length, nights: offer }, scored, unscored, { printedScored: scored.length });
  console.log(
    `\n  population: ${popBefore.n} night-shaped name(s) under ${DIR} · layout ${dateDirs.length ? 'night directories' : 'flat mirror'} · ${perNight.size} night(s) offered by the layout · ${scored.length} scored · movement ${population.status}${population.reason ? ' — ' + population.reason : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log('  ' + rl);
  console.log(dissentTallyLine(rows.map((r) => r.pol)));
  console.log(`  offered nights not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
  /* PASSING THE SIDECAR IS NOT REPORTING ITS ABSENCE (§∅). `null` over an empty tally, because four
     zeros read exactly like a sweep where every sidecar was there. */
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
  console.log('POPULATION ' + JSON.stringify(population));
  /* THE WITHIN-NIGHT PROBE IS ITS OWN ANSWER. Every night but the target is skipped before the
     row push, so the cross-night table has no population in this mode by construction, and a
     target the layout never offered is a refusal, not an empty probe. */
  if (WITHIN) {
    const refusal = withinRefusal({ target: WITHIN, offered: perNight.has(WITHIN), nights: perNight.size, read: withinSeen, estimates: withinEstimates });
    if (refusal) console.log(refusal);
    process.exit(refusal ? exitFor('NOT_RUN', { couldNotLook: true }) : 0);
  }
  /* Cross-night Spearman per pre-registered candidate — worst pair per night, IQR as the estimand
     (the brief's figure), SD reported beside it. THE SCORED NIGHTS ARE THE TABLE'S POPULATION: the
     four-candidate heading over `n/a` used to print with no night scored at all, which reads as an
     estimate that was computed and came out undecided (report 479.2). Each ρ now carries the count
     of nights it was computed over, and a run that scored nothing refuses the table by name. */
  const CANDIDATES = [
    ['C1 noise/slope (expect ρ ≥ +0.7)', (p) => p.c1],
    ['C2 ANRmin (expect ρ ≤ −0.7)', (p) => p.snrPair],
    ['C3 yield (expect ρ ≤ −0.7)', (p) => p.yield],
    ['C4 r1 (expect top-half concentration at r1 ≤ −0.3)', (p) => p.r1]
  ];
  const per = rows.map((r) => r.pairs.reduce((a, b) => (b.iqr > a.iqr ? b : a)));
  const y = per.map((p) => p.iqr);
  const table = CANDIDATES.map(([name, of]) => [name, rankCorrelation(per.map(of), y)]);
  if (!rows.length) {
    console.log(`\n⊘ no night was scored, so the cross-night candidate table has no population and no ρ is printed`);
  } else {
    console.log(`\nCross-night Spearman vs worst-pair IQR (${rows.length} night(s) scored):`);
    for (const [k, v] of table)
      console.log(
        `  ${k}: ρ = ${v.rho == null ? `null — ${v.reason}` : v.rho.toFixed(3)}  (n=${v.n} of ${v.offered} scored night(s)${v.dropped ? `, ${v.dropped} dropped for an unmeasured predictor` : ''})`
      );
  }
  const sweep = sweepVerdict({ offered: perNight.size, scored: rows.length, table });
  console.log('VERDICT ' + JSON.stringify(sweep));
  const thinNights = rows.filter((r) => r.pairsThin.length).length;
  if (thinNights) console.log(`  ${thinNights} of ${rows.length} scored night(s) took the worst pair from a reduced pair set`);
  if (JSON_OUT)
    fs.writeFileSync(
      JSON_OUT,
      jsonLines(rows, {
        population: { status: population.status, reason: population.reason || null, namesUnderDir: popBefore.n, offered: perNight.size, scored: rows.length, unscored },
        nightsWithThinPairs: thinNights,
        table: table.map(([name, v]) => ({ name, rho: v.rho, n: v.n, offered: v.offered, dropped: v.dropped, reason: v.rho == null ? v.reason : null })),
        verdict: sweep
      })
    );
  /* A SWEEP THAT SCORED NOTHING IS NOT A GREEN SWEEP (report 479.2): the honest sentence above was
     printed under exit 0, so a caller could not tell it from a clean run. UNKNOWN joins it. */
  process.exit(sweepExit(sweep));
}

if (isCliEntry(import.meta.url)) await main();
