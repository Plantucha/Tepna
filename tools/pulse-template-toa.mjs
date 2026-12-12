#!/usr/bin/env node
/*
 * tools/pulse-template-toa.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FOURIER-DOMAIN TEMPLATE TIME-OF-ARRIVAL for the PPG pulse — CROSS-DOMAIN-METHODS §2.
 *
 * WHY NOW. Allan deviation (2026-08-12) put the host↔device clock at 0.023–0.094 ms, ~100× inside
 * PAT's 10 ms budget. The systolic foot, measured between the THREE co-located LEDs of one device —
 * same clock, same pulse, so detection error and nothing else — is 12.7 ms σ. The bottleneck moved,
 * and this attacks the term that now dominates.
 *
 * THE METHOD, from pulsar timing (Taylor 1992, "FFTFIT"). Build a template by averaging aligned
 * pulses, then estimate each pulse's arrival by fitting the PHASE GRADIENT of the cross-power
 * spectrum against that template. A time shift τ is a linear phase ramp in the Fourier domain:
 *
 *     X(f) · conj(T(f))  has phase  φ(f) = -2π f τ        ⇒  τ = -slope(φ)/2π
 *
 * so τ falls out of a weighted line fit through φ(f), and NOTHING quantises it to a sample. Phase
 * resolution imposes no floor; time-domain cross-correlation, by contrast, is limited to about ten
 * times WORSE than the data resolution (Taylor 1992).
 *
 * WHY THIS SHOULD BEAT INTERSECTING TANGENTS, and why the repo's own flat result is not evidence
 * against it. `PPG-SAMPLE-RATE-AND-PAT` §3 measured residIQR flat from 25→176 Hz and concluded rate
 * buys nothing. That is what theory predicts FOR A POINT-BASED FIDUCIAL: `refineFeet` uses ~3 local
 * samples (trough, steepest rise, their crossing) and discards the rest of the pulse, so extra samples
 * cannot reach it. A matched filter integrates the WHOLE pulse, so its effective SNR grows with
 * samples-per-pulse — σ_TOA ≈ W/(S/N). Both measurements are correct; they describe different
 * estimators, and only one of them can spend a higher rate.
 *
 * ⚠️ THIS TOOL PROVES NOTHING BY ITSELF. A TOA estimator can always be made to look precise by
 * becoming self-consistent — the classic circular-analysis failure this repo keeps hitting
 * (Kriegeskorte et al. 2009; CROSS-DOMAIN-METHODS §3). So the acceptance test is EXTERNAL: three
 * co-located LEDs share one clock and one pulse, so their pairwise TOA scatter is detection error and
 * nothing else. If this method is better, that scatter falls. If it merely agrees with itself, it will
 * not. `--compare` reports both methods on that same measure, side by side.
 *
 * USAGE
 *   node tools/pulse-template-toa.mjs --ppg <file> [--beats 4000] [--compare]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry } from './argv-guard.mjs';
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

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/* ── pure numerics: a small DFT is enough. The pulse window is ~1 s, so at 55–176 Hz that is 64–256
      bins and we only ever use the lowest few harmonics — an FFT would be faster and is not needed. ── */

/** Discrete Fourier transform of a real window, returning only bins 1..kMax (bin 0 is the mean and
 *  carries no timing). Returns {re, im} arrays indexed from k=1. */
export function dftLow(x, kMax) {
  const n = x.length;
  const re = new Float64Array(kMax + 1);
  const im = new Float64Array(kMax + 1);
  for (let k = 1; k <= kMax; k++) {
    let sr = 0,
      si = 0;
    const w = (-2 * Math.PI * k) / n;
    for (let i = 0; i < n; i++) {
      sr += x[i] * Math.cos(w * i);
      si += x[i] * Math.sin(w * i);
    }
    re[k] = sr;
    im[k] = si;
  }
  return { re, im };
}

/** Unwrap a phase sequence so a line can be fitted through it — a ramp that crosses ±π must not be
 *  read as a jump back. This is the step whose absence makes a naive phase fit useless. */
export function unwrap(ph) {
  const out = ph.slice();
  for (let i = 1; i < out.length; i++) {
    let d = out[i] - out[i - 1];
    while (d > Math.PI) {
      out[i] -= 2 * Math.PI;
      d = out[i] - out[i - 1];
    }
    while (d < -Math.PI) {
      out[i] += 2 * Math.PI;
      d = out[i] - out[i - 1];
    }
  }
  return out;
}

/**
 * Sub-sample shift between a pulse and a template, in SAMPLES, by the phase-gradient of the
 * cross-power spectrum. Positive means `x` arrives LATER than `tpl`.
 *
 * Weighted by |T(f)|·|X(f)| — the amplitude at each harmonic IS itsreliability, so a bin where the
 * pulse has no energy contributes no phase. An unweighted fit lets an empty high harmonic, whose phase
 * is pure noise, drag the answer; that is the usual way this method is got wrong.
 */
export function phaseShift(x, tpl, kMax) {
  const n = Math.min(x.length, tpl.length);
  const X = dftLow(x.slice(0, n), kMax);
  const T = dftLow(tpl.slice(0, n), kMax);
  const ks = [],
    phs = [],
    ws = [];
  for (let k = 1; k <= kMax; k++) {
    // cross-power X · conj(T)
    const cr = X.re[k] * T.re[k] + X.im[k] * T.im[k];
    const ci = X.im[k] * T.re[k] - X.re[k] * T.im[k];
    const magX = Math.hypot(X.re[k], X.im[k]);
    const magT = Math.hypot(T.re[k], T.im[k]);
    if (magX <= 0 || magT <= 0) continue;
    ks.push(k);
    phs.push(Math.atan2(ci, cr));
    ws.push(magX * magT);
  }
  if (ks.length < 2) return null;
  const un = unwrap(phs);
  // weighted least squares through the ORIGIN: φ(k) = -2π k τ / n, so slope alone gives τ.
  let sww = 0,
    swx = 0;
  for (let i = 0; i < ks.length; i++) {
    sww += ws[i] * ks[i] * ks[i];
    swx += ws[i] * ks[i] * un[i];
  }
  if (sww <= 0) return null;
  const slope = swx / sww; // dφ/dk
  return (-slope * n) / (2 * Math.PI); // shift in samples
}

/** Mean of aligned windows — the template. Windows are pre-aligned by their coarse fiducial, so this
 *  is the ensemble average whose SNR grows as √N and against which each pulse is then fitted. */
export function buildTemplate(windows) {
  if (!windows.length) return null;
  const n = windows[0].length;
  const t = new Float64Array(n);
  for (const w of windows) for (let i = 0; i < n; i++) t[i] += w[i];
  for (let i = 0; i < n; i++) t[i] /= windows.length;
  // remove the mean: bin 0 carries no timing and a DC step would bias the low harmonics
  let m = 0;
  for (let i = 0; i < n; i++) m += t[i];
  m /= n;
  for (let i = 0; i < n; i++) t[i] -= m;
  return t;
}

/** Extract a mean-removed window of `len` samples starting at `start`, or null if out of range. */
export function windowAt(sig, start, len) {
  if (start < 0 || start + len > sig.length) return null;
  const w = new Float64Array(len);
  let m = 0;
  for (let i = 0; i < len; i++) {
    w[i] = sig[start + i];
    m += w[i];
  }
  m /= len;
  for (let i = 0; i < len; i++) w[i] -= m;
  return w;
}

/**
 * Template TOAs for one channel: coarse fiducial → template → per-pulse sub-sample refinement.
 * Returns times in ms on the same axis the coarse feet were given on.
 */
export function templateToa(sig, feet, fsHz, opts = {}) {
  const pre = opts.preMs != null ? opts.preMs : 200;
  const post = opts.postMs != null ? opts.postMs : 600;
  const kMax = opts.kMax != null ? opts.kMax : 8;
  const len = Math.round(((pre + post) * fsHz) / 1000);
  const off = Math.round((pre * fsHz) / 1000);
  if (len < 8) return null;
  const idx = [],
    wins = [];
  for (const f of feet) {
    const s = Math.round(f) - off;
    const w = windowAt(sig, s, len);
    if (w) {
      idx.push(f);
      wins.push(w);
    }
  }
  if (wins.length < 20) return null;
  const tpl = buildTemplate(wins);
  const out = [];
  /* A FAILED FIT IS COUNTED, NEVER SILENTLY DROPPED (Shrike 631 F2): `toas.length` alone cannot tell a
     channel with few pulses from a channel whose fits failed. */
  let refused = 0;
  for (let i = 0; i < wins.length; i++) {
    const d = phaseShift(wins[i], tpl, kMax);
    // a shift larger than the window is a failed fit, not a measurement
    if (d == null || Math.abs(d) > len / 4) {
      refused++;
      continue;
    }
    out.push({ coarse: idx[i], refined: idx[i] + d, shiftSamples: d });
  }
  return { toas: out, refused, template: tpl, nWindows: wins.length, len, kMax };
}

/* ════ INTER-LED SCATTER ═══════════════════════════════════════════════════════════════════════ */

export const LED_PAIRS = [
  [0, 1],
  [0, 2],
  [1, 2]
];
export function quantile(a, p) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(p * (s.length - 1))];
}
/* Nearest-neighbour differences between two LEDs' times (ms), and their IQR. Below `minN` matched
   differences the IQR is null, with the count beside it — never dropped from the list. */
export function pairIqr(A, B, { tolMs = 200, minN = 51 } = {}) {
  const d = [];
  let k = 0;
  for (const t of A) {
    while (k + 1 < B.length && Math.abs(B[k + 1] - t) < Math.abs(B[k] - t)) k++;
    if (B.length && Math.abs(B[k] - t) < tolMs) d.push(B[k] - t);
  }
  return { iqr: d.length >= minN ? quantile(d, 0.75) - quantile(d, 0.25) : null, n: d.length };
}
/* THE SAME PAIRS ON BOTH SIDES (Shrike 631 F1). The old means averaged whichever pairs each method
   happened to keep, so a gain could compare a 3-pair mean against a 1-pair mean, and an empty side
   printed NaN. Only a pair scored by both methods enters the gain; no such pair refuses it. */
export function scatterComparison(coarse, refined) {
  const pairs = LED_PAIRS.map(([a, b]) => ({ pair: `${a}-${b}`, coarse: pairIqr(coarse[a], coarse[b]), refined: pairIqr(refined[a], refined[b]) }));
  const both = pairs.filter((p) => p.coarse.iqr != null && p.refined.iqr != null);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  if (!both.length) return { pairs, common: 0, meanCoarse: null, meanRefined: null, gainPct: null, reason: 'no LED pair holds a scatter under both methods' };
  const meanCoarse = mean(both.map((p) => p.coarse.iqr)),
    meanRefined = mean(both.map((p) => p.refined.iqr));
  if (!(meanCoarse > 0)) return { pairs, common: both.length, meanCoarse, meanRefined, gainPct: null, reason: 'the shipped scatter is zero, so no ratio exists' };
  return { pairs, common: both.length, meanCoarse, meanRefined, gainPct: (1 - meanRefined / meanCoarse) * 100, reason: null };
}

function selftest() {
  let n = 0,
    bad = 0;
  const ok = (name, cond) => {
    n++;
    if (!cond) bad++;
    console.log(`${cond ? '✓' : '✗'} ${name}`);
  };
  const ramp = (k, off) => Array.from({ length: k }, (_, i) => i * 1000 + off(i));
  const jit = (amp) => (i) => (i % 2 ? amp : -amp);
  const flat = () => 0;
  ok(
    'two LEDs with no match within tolerance score null with n = 0',
    (() => {
      const r = pairIqr([0, 1000], [500.5, 1500.5], { tolMs: 200 });
      return r.iqr === null && r.n === 0;
    })()
  );
  ok('50 matched differences stay under the floor', pairIqr(ramp(50, flat), ramp(50, flat)).iqr === null);
  ok('51 matched differences score an IQR', pairIqr(ramp(51, flat), ramp(51, jit(2))).iqr === 4);
  const A = ramp(60, flat),
    J = ramp(60, jit(2)),
    H = ramp(60, jit(1));
  const one = scatterComparison([A, J, J], [A, H, []]);
  ok('a pair scored by one method only stays out of the gain', one.common === 1 && one.pairs[0].refined.iqr === 2 && one.pairs[1].refined.iqr === null);
  ok('and the gain compares that one pair alone', one.meanCoarse === 4 && one.meanRefined === 2 && one.gainPct === 50);
  const none = scatterComparison([A, J, J], [[], [], []]);
  ok('an empty refined side refuses the gain, never NaN', none.gainPct === null && none.common === 0 && /both methods/.test(none.reason));
  const zero = scatterComparison([A, A, A], [A, J, J]);
  ok('a zero shipped scatter refuses the ratio', zero.gainPct === null && /zero/.test(zero.reason));
  /* A failed fit is counted: a template from 20 identical pulses, then one window of noise. */
  const fs = 100;
  const pulse = (i) => Math.exp(-(((i % 100) - 30) ** 2) / 40);
  const sig = Float64Array.from({ length: 4000 }, (_, i) => pulse(i));
  const feet = Array.from({ length: 30 }, (_, k) => 50 + k * 100);
  const tt = templateToa(sig, feet, fs, {});
  ok('templateToa returns refused beside toas', tt && Number.isInteger(tt.refused) && tt.refused + tt.toas.length === tt.nWindows);
  console.log(`${bad ? '✗' : '✓'} pulse-template-toa selftest: ${n - bad}/${n} assertions passed`);
  return bad ? 1 : 0;
}

/* ════ CLI ════════════════════════════════════════════════════════════════════════════════════ */

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  const arg = (n, d) => {
    const i = process.argv.indexOf('--' + n);
    return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
  };
  if (process.argv.includes('--selftest')) process.exit(selftest());
  const ppgPath = arg('ppg', null);
  if (!ppgPath) {
    console.error('usage: node tools/pulse-template-toa.mjs --ppg <file> [--beats N] [--compare]');
    process.exit(2);
  }
  const maxBeats = Number(arg('beats', 4000));

  const DexBuild = require(join(ROOT, 'tools', 'build-core.js'));
  const ctx = vm.createContext({
    console,
    Math,
    JSON,
    Date,
    Array,
    Object,
    Number,
    String,
    isFinite,
    isNaN,
    parseInt,
    parseFloat,
    Infinity,
    NaN,
    Uint8Array,
    Int16Array,
    Float32Array,
    Float64Array,
    setTimeout,
    clearTimeout
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  for (const f of ['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-dsp.js']) vm.runInContext(DexBuild.classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  const P = ctx.PPGDSP;

  const ppgText = readFileSync(ppgPath, 'utf8');
  const ppgRuns = runsOf(ppgPath, 'PPG');
  const rec = ppgRuns ? P.parsePPG(ppgText, { runsText: ppgRuns }) : P.parsePPG(ppgText);
  const fs = rec.fs;
  console.log(`PPG ${rec.ch.length} channels · fs=${fs.toFixed(2)} Hz · ${rec.ch[0].length} samples`);
  /* PASSING THE SIDECAR IS NOT REPORTING ITS ABSENCE (§∅). One stream, so the tally prints beside
     the stream's own line. */
  const validity = validityLine(VALIDITY);
  if (validity) console.log(validity);

  const toMs = (i) => {
    const k = Math.round(i);
    const s = rec.relSec && isFinite(rec.relSec[k]) ? rec.relSec[k] : k / fs;
    return rec.t0Ms + s * 1000 + (i - k) * (1000 / fs);
  };

  const perCh = [0, 1, 2].map((c) => {
    const det = P.detectChannel(rec.ch[c], fs);
    const feet = det.feet.slice(0, maxBeats);
    const tt = templateToa(det.bp, feet, fs, {});
    return { det, feet, tt };
  });

  /* THE ACCEPTANCE TEST — inter-LED scatter. Three co-located LEDs, one clock, one pulse: whatever
     differs between them is detection error. A method that is merely self-consistent cannot move it. */
  const coarseT = perCh.map((c) => c.feet.map(toMs));
  const refinedT = perCh.map((c) => (c.tt ? c.tt.toas.map((t) => toMs(t.refined)) : []));
  const cmp = scatterComparison(coarseT, refinedT);
  const cell = (r) => (r.iqr == null ? `— (n=${r.n})` : `${r.iqr.toFixed(2)} (n=${r.n})`);

  console.log(`\ntemplate: ${perCh[0].tt ? perCh[0].tt.nWindows : 0} windows of ${perCh[0].tt ? perCh[0].tt.len : 0} samples, ${perCh[0].tt ? perCh[0].tt.kMax : 0} harmonics`);
  console.log(`failed template fits per LED: ${perCh.map((c) => (c.tt ? c.tt.refused : 'no template')).join(' · ')}`);
  console.log('\nINTER-LED SCATTER (IQR, ms) — same clock, same pulse ⇒ detection error alone');
  for (const p of cmp.pairs) console.log(`  LED ${p.pair}: intersecting tangents (shipped) ${cell(p.coarse)} · Fourier template TOA ${cell(p.refined)}`);
  if (cmp.gainPct == null) {
    console.log(`\n  change: not computed — ${cmp.reason}`);
    process.exitCode = 2;
  } else {
    const gain = cmp.gainPct;
    console.log(`  mean over the ${cmp.common} pair(s) both methods scored: shipped ${cmp.meanCoarse.toFixed(2)} · template ${cmp.meanRefined.toFixed(2)}`);
    console.log(
      `\n  change: ${gain > 0 ? '-' : '+'}${Math.abs(gain).toFixed(1)} %` +
        (gain > 0 ? '  (scatter reduced — detection error genuinely removed)' : '  (no improvement; the method is not paying for itself here)')
    );
  }
}
