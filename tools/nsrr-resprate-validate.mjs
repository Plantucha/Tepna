#!/usr/bin/env node
/*
 * tools/nsrr-resprate-validate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * IS OXYDEX'S PROXY RESPIRATION RATE RIGHT? — a POOL SCORER, not a tool.
 *
 * `2026-09-03-oxydex-proxy-resprate-unattributed` (OPEN) records that OxyDex computes a proxy
 * respiration rate from heart-rate spectral content, writes it into the node export as
 * `newMetrics.respRate` carrying a `basis` (the WINDOWING) and no estimator attribution, and that
 * its sibling row found it reaches NO consumer — so the risk is latent rather than live. Neither
 * row asks the question this one answers: IS THE NUMBER RIGHT? Nothing had ever checked it.
 *
 * SHHS1 carries the reference at 100 % coverage, twice over: THOR RES and ABDO RES, two independent
 * inductance belts measuring the same breathing directly rather than inferring it from pulse.
 *
 * ── THE CONTROL IS THE POINT OF USING BOTH BELTS ──────────────────────────────────────────────
 * A derived reference needs its own validation or the comparison is one unvalidated estimator
 * against another. THOR and ABDO supply it for free: they are independent sensors, so their
 * agreement bounds the reference's own error. If the belts agree with each other and disagree with
 * the proxy, the disagreement is the proxy's. That control is reported on every record
 * (`ctrlAbsDiff`) and is never assumed — a record whose belts disagree is excluded from the verdict
 * by `liveStat`, because there the reference itself is not trustworthy.
 *
 * ── THE BAND IS THE FINDING TO WATCH FOR ──────────────────────────────────────────────────────
 * `_respRateProxyWindow` (`oxydex-dsp.js`) scans 20 bins over 0.13–0.33 Hz, so the proxy can only
 * ever report 7.8–19.8 brpm. Two consequences, both checked here rather than argued:
 *
 *   1. `respRateLabel` emits 'Fast (>20)' above 20 brpm, and the maximum representable value is
 *      19.8 — so that label is UNREACHABLE BY CONSTRUCTION. Asserted in the selftest against the
 *      real exported function, not against a copy of its arithmetic.
 *   2. A true rate above the band cannot be reported as itself; it can only pile up at the edge.
 *      `proxyAtEdge` counts that, because an estimate pinned to its own search boundary is a
 *      fabricated value in the §∅ sense — it means ">= 19.8, or not measurable here", and reports
 *      a number.
 *
 * The reference band is deliberately WIDER (0.1–0.5 Hz = 6–30 brpm) than the proxy's. A reference
 * confined to the same band could not detect the truncation it exists to detect.
 *
 * ── THIS IS A SCORER MODULE ───────────────────────────────────────────────────────────────────
 *     node tools/nsrr-score-pool.mjs --scorer ./nsrr-resprate-validate.mjs --limit 300
 *
 * so it inherits the pool's parallelism, checkpoint/`--resume`, SIGKILL-survivability and heartbeat
 * (§2.9 of `briefs/TOOL-BUILD-STANDARD-2026-09-13-BRIEF.md`).
 *
 * §2.6 — parallelism measured, not assumed: this scorer does NOT call `processNight` (4040 ms/record
 * for the AAI scorer), because `computeRespRateProxy` is exported and is the same function
 * `processNight` itself calls. Per-record cost is the EDF read plus two spectral scans.
 * §2.11 — nothing is GPU-accelerated; the per-window arrays are far too small for dispatch to pay.
 *
 * ⚠️ The belts are decimated 10 Hz → 2 Hz through a 5-sample box filter before the scan. Plain
 * every-5th-sample decimation would ALIAS cardiac content near 1 Hz straight into the respiratory
 * band; the box filter's first null sits at 2 Hz, which is the point of using one. 2 Hz retains
 * Nyquist 1 Hz against a 0.5 Hz ceiling.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ODI = await import('./nsrr-oxydex-odi.mjs');

/* the pool builds one realm per worker and reuses it */
export function makeRealm() {
  return ODI.makeRealm ? ODI.makeRealm() : ODI.buildRealm();
}

/* ── the reference ════════════════════════════════════════════════════════════════════════════
   Box-filter decimate, then scan. `lo`/`hi` in Hz; returns brpm, or null when the window is too
   short to resolve the band (never a default — §∅). */
export function decimate(data, factor) {
  const out = [];
  for (let i = 0; i + factor <= data.length; i += factor) {
    let s = 0;
    for (let j = 0; j < factor; j++) s += data[i + j];
    out.push(s / factor);
  }
  return out;
}

export function spectralPeakBrpm(data, fs, lo, hi, bins) {
  const n = data.length;
  if (!n || !(fs > 0)) return null;
  /* need at least three full cycles of the SLOWEST frequency to call it a peak rather than a trend */
  if (n / fs < 3 / lo) return null;
  let m = 0;
  for (let i = 0; i < n; i++) m += data[i];
  m /= n;
  let bestP = -1,
    bestF = null;
  const B = bins || 200;
  for (let k = 0; k <= B; k++) {
    const f = lo + (k * (hi - lo)) / B;
    let re = 0,
      im = 0;
    const w = (2 * Math.PI * f) / fs;
    for (let i = 0; i < n; i++) {
      const a = w * i,
        v = data[i] - m;
      re += v * Math.cos(a);
      im += v * Math.sin(a);
    }
    const p = re * re + im * im;
    if (p > bestP) {
      bestP = p;
      bestF = f;
    }
  }
  /* Shrike report 810 S1: a flat window has zero power in every bin, and power 0 beat the -1 seed, so
     the first bin won and a dead belt read 6.00 brpm. Two dead belts then agreed and passed the
     control. No power anywhere is no peak, so the window is null. */
  if (!(bestP > 0)) return null;
  return bestF == null ? null : +(bestF * 60).toFixed(2);
}

/* whole-night reference: median over 30-min windows, mirroring the proxy's own `basis` so the two
   numbers describe the same quantity over the same windows */
export function referenceBrpm(sig) {
  if (!sig || !sig.data || !(sig.fs > 0)) return null;
  const fac = Math.max(1, Math.round(sig.fs / 2));
  const d = decimate(Array.from(sig.data), fac);
  const fs2 = sig.fs / fac;
  const W = Math.round(30 * 60 * fs2);
  const per = [];
  for (let i = 0; i + W <= d.length; i += W) {
    const v = spectralPeakBrpm(d.slice(i, i + W), fs2, 0.1, 0.5, 200);
    if (v != null) per.push(v);
  }
  if (!per.length) return null;
  return median(per);
}

/* Shrike report 810 S2: the causes of an exclusion, first match wins, so they sum to it. */
export function exclusionCauses(rows) {
  const out = { errored: 0, noBelt: 0, noProxy: 0, oneBelt: 0, disagree: 0 };
  for (const r of rows || []) {
    if (!r) continue;
    if (r.err) out.errored++;
    else if (r.ref == null) out.noBelt++;
    else if (r.proxy == null || r.delta == null) out.noProxy++;
    else if (r.ctrlAbsDiff == null) out.oneBelt++;
    else if (r.ctrlAbsDiff > CTRL_MAX_BRPM) out.disagree++;
  }
  return out;
}

export function median(v) {
  const s = [...v].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : +((s[m - 1] + s[m]) / 2).toFixed(4);
}

/* the proxy's search band, read off the shipped kernel rather than retyped */
export const PROXY_LO_BRPM = +(0.13 * 60).toFixed(1); /* 7.8 */
export const PROXY_HI_BRPM = +(0.33 * 60).toFixed(1); /* 19.8 */

export function poolScoreRecord(ctx, rec) {
  const edf = ctx.CpapEdf.readEDF(ODI.toArrayBuffer(readFileSync(rec.edf)));
  const sig = edf.signals || {};
  const thor = referenceBrpm(sig['THOR RES']);
  const abdo = referenceBrpm(sig['ABDO RES']);

  /* the proxy, through the SHIPPED exported function — never a reimplementation */
  const conv = ctx.NSRR.edfToOxyRows(edf);
  /* ⚠️ `.rows`, not the object itself — the trap the AAI scorer's header records */
  const rows = conv && conv.rows;
  let proxy = null;
  if (rows && rows.length) {
    const p = ctx.OxyDex._bare.computeRespRateProxy(rows);
    proxy = p && p.respRateBpm != null ? p.respRateBpm : null;
  }

  const ctrlAbsDiff = thor != null && abdo != null ? +Math.abs(thor - abdo).toFixed(3) : null;
  const ref = thor != null && abdo != null ? +((thor + abdo) / 2).toFixed(3) : thor != null ? thor : abdo;
  return {
    id: rec.id,
    proxy,
    thor,
    abdo,
    ref,
    ctrlAbsDiff,
    delta: proxy != null && ref != null ? +(proxy - ref).toFixed(3) : null,
    proxyAtEdge: proxy == null ? null : proxy <= PROXY_LO_BRPM || proxy >= PROXY_HI_BRPM,
    refAboveBand: ref == null ? null : ref > PROXY_HI_BRPM,
    hours: rows && rows.length ? +(rows.length / 3600).toFixed(2) : null
  };
}

/* ── the live statistic ═══════════════════════════════════════════════════════════════════════
   CTRL_MAX_BRPM gates on the CONTROL, not on the answer: a record whose two belts disagree has an
   untrustworthy reference, and including it would blame the proxy for the reference's error. It is
   a property of the instrument pair, chosen as one proxy grid-step (0.63 brpm) so it cannot be
   tuned to a desired verdict. */
export const CTRL_MAX_BRPM = 0.63;

/* ── RANK AGREEMENT, AND THE CONTROL BESIDE IT ════════════════════════════
   A median bias says HOW FAR the estimate sits from the reference. It cannot say whether the
   estimate TRACKS the reference at all. A near-constant output against a varying truth gives a bias
   that looks like a calibration offset and is not one: no offset repairs it. Measured on the
   held-out slice of 2026-12-01 — bias -4.64 brpm, rank agreement -0.03, belt-to-belt control 0.99.
   Those are two different findings with two different remedies, and the bias alone cannot separate
   them.

   The control is what makes this reportable. The two belts are independent sensors of the same
   breathing, so their own rank agreement bounds the reference's error. A low estimate-to-reference
   agreement BESIDE a high belt-to-belt agreement puts the absence on the estimate.

   Ties are averaged. The estimate lands on a 20-point grid, so ties are the common case, and a
   tie-naive rank reports an agreement the data does not carry. Zero variance in either series gives
   `null`: the coefficient does not exist there, and ∅ forbids reporting that as 0. */
export function averageRanks(xs) {
  const idx = xs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(xs.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j += 1;
    const r = (i + j) / 2 + 1; /* 1-based average rank over the tie run */
    for (let k = i; k <= j; k++) out[idx[k][1]] = r;
    i = j + 1;
  }
  return out;
}

export function spearman(xs, ys) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 3) return null;
  if (xs.some((v) => !Number.isFinite(v)) || ys.some((v) => !Number.isFinite(v))) return null;
  const a = averageRanks(xs);
  const b = averageRanks(ys);
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) * (a[i] - ma);
    db += (b[i] - mb) * (b[i] - mb);
  }
  if (da === 0 || db === 0) return null; /* a constant series has no rank agreement to report */
  return +(num / Math.sqrt(da * db)).toFixed(3);
}

export function liveStat(rows) {
  const all = (rows || []).filter((r) => r && !r.err);
  const p = all.filter((r) => r.delta != null && r.ctrlAbsDiff != null && r.ctrlAbsDiff <= CTRL_MAX_BRPM);
  const d = p.map((r) => r.delta);
  /* Shrike report 810 F1: this was 1.96 sd/sqrt(n), the interval of the MEAN, beside a MEDIAN. It is
     now the median's standard error by the pool's estimator (`medianHalfWidth` in
     nsrr-score-pool.mjs: 1.253 sigma/sqrt(n), sigma from the IQR). The pool is not imported: a pool
     worker loads this scorer. A zero IQR refuses rather than claim infinite precision. */
  let hw = null;
  if (d.length >= 5) {
    const v = d.slice().sort((a, b) => a - b);
    const q = (f) => v[Math.min(v.length - 1, Math.floor(f * v.length))];
    const sigma = (q(0.75) - q(0.25)) / 1.349;
    hw = sigma > 0 ? +((1.253 * sigma) / Math.sqrt(v.length)).toFixed(4) : null;
  }
  const det = [];
  if (p.length) {
    det.push('proxy median ' + median(p.map((r) => r.proxy)) + ' brpm  ·  belt reference median ' + median(p.map((r) => r.ref)) + ' brpm');
    const edge = p.filter((r) => r.proxyAtEdge).length;
    const above = p.filter((r) => r.refAboveBand).length;
    det.push('proxy pinned to its band edge ' + edge + '/' + p.length + '  ·  true rate above the band ' + above + '/' + p.length);
    /* the pair that separates a biased estimate from an uninformative one */
    const rho = spearman(
      p.map((r) => r.proxy),
      p.map((r) => r.ref)
    );
    const ctrl = spearman(
      p.map((r) => r.thor),
      p.map((r) => r.abdo)
    );
    const say = (v) => (v == null ? 'not computable (under 3 records, or a constant series)' : String(v));
    det.push('rank agreement estimate-to-reference ' + say(rho) + '  ·  CONTROL belt-to-belt ' + say(ctrl));
  }
  /* Shrike report 810 S2: every exclusion read "belts disagree". A record with one belt, no proxy or
     no belt fell in the same count, and a record that errored had no count here. Each cause now has
     its own count, and the causes sum to the exclusions. */
  const why = exclusionCauses(rows);
  const drop = all.length - p.length;
  if (drop > 0 || why.errored > 0)
    det.push(
      drop +
        ' record(s) excluded — ' +
        why.disagree +
        ' belts disagree > ' +
        CTRL_MAX_BRPM +
        ' brpm · ' +
        why.oneBelt +
        ' one belt, no control · ' +
        why.noProxy +
        ' no proxy · ' +
        why.noBelt +
        ' no belt reference; ' +
        why.errored +
        ' record(s) errored before scoring'
    );
  return { label: 'median (proxy − belt reference), brpm', value: median(d), halfWidth: hw, n: d.length, detail: det };
}

/* ── THE PRE-STATED BAND ════════════════════════════════════════════════
   `preStated` names the commit that FROZE this band, and that commit landed before this run scored
   its first record. The order is checkable from git, which is the whole point: a band written after
   the number is a number and not a test (HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF §2.1, §2.3).
   The run also scores only records this scorer has never seen — the pool's `--skip` names that
   slice — because a band written by someone who has seen a record's number does not test it.
   THE BAND, AS FROZEN: PASS when the median (proxy - belt) bias is within +/-2 brpm, else FAIL,
   over CONTROL-CLEAN records only. `liveStat` already excludes a record whose two belts disagree by
   more than CTRL_MAX_BRPM, so `stat.n` IS the control-clean count the minimum is stated over. */
export const CRITERION = Object.freeze({
  name: 'median_abs_proxy_minus_belt_bias_control_clean',
  threshold: 2,
  unit: 'brpm',
  direction: 'lte',
  minN: 100,
  preStated: 'de6f819bd — briefs/HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md §5a'
});

export function verdict(stat) {
  const n = stat && stat.n ? stat.n : 0;
  if (n < CRITERION.minN) return { status: 'UNDERPOWERED', reason: 'the pre-stated minimum is ' + CRITERION.minN + ' control-clean records and this run scored ' + n };
  if (stat.value == null) return { status: 'UNKNOWN', reason: 'the median bias is null over ' + n + ' control-clean record(s) \u2014 there is no number to hold against the band' };
  const t = CRITERION.threshold;
  if (Math.abs(stat.value) <= t) return { status: 'PASS', reason: null };
  return { status: 'FAIL', reason: 'median proxy-minus-belt bias ' + stat.value + ' brpm exceeds the pre-stated +/-' + t + ' brpm' };
}

/* --verdict-sample: synthetic rows through the REAL liveStat and the REAL band — no EDF, no corpus,
   no git. The adoption check reads this object, so it exercises the band itself and never a copy of
   it. Every control is clean, so `stat.n` is the control-clean count the minimum is stated over. */
export function sampleRows(n) {
  return Array.from({ length: n }, (_, i) => ({
    delta: ((i % 3) - 1) * 0.5,
    ctrlAbsDiff: 0.1,
    proxy: 14 + ((i % 3) - 1) * 0.5,
    ref: 14,
    proxyAtEdge: false,
    refAboveBand: false
  }));
}

async function printVerdictSample() {
  /* dynamic, CLI-only: a pool worker importing this scorer must never pull the pool in again */
  const pool = await import('./nsrr-score-pool.mjs');
  const rows = sampleRows(120);
  console.log(
    JSON.stringify(
      pool.poolVerdict(
        { CRITERION, verdict, liveStat },
        liveStat(rows),
        rows,
        { total: 120 },
        { scorerSpec: './nsrr-resprate-validate.mjs', commit: null, commitReason: '--verdict-sample: synthetic rows, no code identity claimed', at: '2026-09-22T00:00:00Z' }
      ),
      null,
      1
    )
  );
}

/* ── selftest ═════════════════════════════════════════════════════════════════════════════════ */
function selftest() {
  let bad = 0,
    good = 0;
  const A = (n, c) => {
    if (c) {
      good++;
      console.log('  ✓ ' + n);
    } else {
      bad++;
      console.log('  ✗ ' + n);
    }
  };

  /* the estimator recovers a planted rate it was not tuned for */
  const fs = 2,
    N = 3600;
  for (const trueBrpm of [9, 13.2, 16.5, 24]) {
    const f = trueBrpm / 60;
    const x = [];
    for (let i = 0; i < N; i++) x.push(Math.sin((2 * Math.PI * f * i) / fs) + 0.05 * Math.sin((2 * Math.PI * 0.011 * i) / fs));
    const got = spectralPeakBrpm(x, fs, 0.1, 0.5, 400);
    A('reference recovers a planted ' + trueBrpm + ' brpm (got ' + got + ')', got != null && Math.abs(got - trueBrpm) < 0.4);
  }

  /* §∅ — an unresolvable window is null, never a number */
  A('reference: too-short window is null, not a guess', spectralPeakBrpm([1, 2, 3, 4], 2, 0.1, 0.5, 50) === null);
  A('reference: empty input is null', spectralPeakBrpm([], 2, 0.1, 0.5, 50) === null);
  A('reference: a flat window is null, never the 6 brpm first bin (810 S1)', spectralPeakBrpm(new Array(200).fill(3), 2, 0.1, 0.5, 50) === null);
  A('reference: a flat belt gives no reference', referenceBrpm({ data: new Float32Array(2 * 3600 * 10).fill(1), fs: 10 }) === null);
  A('reference: fs of 0 is null, not a division', spectralPeakBrpm([1, 2, 3], 0, 0.1, 0.5, 50) === null);

  /* the box-filter decimator actually averages, and drops the ragged tail rather than padding it */
  const dec = decimate([0, 2, 0, 2, 0, 2, 0, 2, 9], 4);
  A('decimate: box-averages (got ' + dec.join(',') + ')', dec.length === 2 && dec[0] === 1 && dec[1] === 1);

  /* the control gate keys on the CONTROL, not on the answer */
  const mk = (delta, ctrl) => ({ delta, ctrlAbsDiff: ctrl, proxy: 10, ref: 10 - delta });
  const st = liveStat([mk(-3, 0.1), mk(-3, 0.1), mk(-3, 0.1), mk(-3, 0.1), mk(-3, 0.1), mk(+99, 5)]);
  A('liveStat: excludes a record whose belts disagree', st.n === 5 && st.value === -3);
  A('liveStat: publishes a between-record half-width once n>=5', liveStat([mk(-3, 0.1), mk(-2, 0.1), mk(-4, 0.1), mk(-3, 0.1), mk(-1, 0.1)]).halfWidth != null);
  A('liveStat: a zero-spread sample refuses a half-width', st.halfWidth === null);
  /* Shrike report 810 F1: one large difference among small ones. The mean interval read about 18. */
  const sk = liveStat([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 100].map((g) => mk(g, 0.1)));
  A('liveStat: the half-width belongs to the median, not the mean (810 F1)', sk.value === 0 && sk.halfWidth > 0 && sk.halfWidth < 1, String(sk.halfWidth));
  /* Shrike report 810 S2 */
  const causes = [mk(-3, 0.1), mk(9, 5), { ...mk(-3, null) }, { proxy: null, ref: 12, delta: null, ctrlAbsDiff: 0.1 }, { proxy: 10, ref: null, delta: null, ctrlAbsDiff: null }, { err: 'boom' }];
  const ec = exclusionCauses(causes);
  A('exclusionCauses: each absence has its own count (810 S2)', ec.disagree === 1 && ec.oneBelt === 1 && ec.noProxy === 1 && ec.noBelt === 1 && ec.errored === 1, JSON.stringify(ec));
  A(
    'liveStat: the exclusion line names every cause and sums to the drop',
    liveStat(causes).detail.some((x) => /^4 record\(s\) excluded — 1 belts disagree .* 1 one belt, no control · 1 no proxy · 1 no belt reference; 1 record\(s\) errored/.test(x)),
    JSON.stringify(liveStat(causes).detail)
  );
  A('liveStat: refuses a half-width below the floor', liveStat([mk(-3, 0.1), mk(-3, 0.1)]).halfWidth === null);
  A(
    'liveStat: reports what it excluded rather than dropping it silently',
    st.detail.some((d) => /excluded/.test(d))
  );

  /* a control that is clean under BOTH hypotheses cannot license the negative: assert the gate
     admits records when the belts DO agree, so the exclusion above is discriminating */
  A('liveStat: admits all records when every control is clean', liveStat([mk(-3, 0.1), mk(-3, 0.1), mk(-3, 0.1)]).n === 3);

  /* RANK AGREEMENT — the pair that tells a biased estimate from an uninformative one */
  A('spearman: a monotone pair ranks at +1', spearman([1, 2, 3, 4], [10, 20, 30, 40]) === 1);
  A('spearman: a reversed pair ranks at -1', spearman([1, 2, 3, 4], [40, 30, 20, 10]) === -1);
  A('spearman: ties are averaged, not resolved by input order', spearman([1, 1, 2, 2], [5, 6, 7, 8]) === spearman([1, 1, 2, 2], [6, 5, 8, 7]));
  A('spearman: average ranks over a tie run (got ' + averageRanks([7, 7, 7, 9]).join(',') + ')', averageRanks([7, 7, 7, 9]).join(',') === '2,2,2,4');
  A('spearman: ∅ a constant series yields null, never 0', spearman([3, 3, 3, 3], [1, 2, 3, 4]) === null && spearman([1, 2, 3, 4], [3, 3, 3, 3]) === null);
  A('spearman: ∅ under three records yields null, never 0', spearman([1, 2], [1, 2]) === null);
  A('spearman: ∅ an absent value yields null for the whole pair', spearman([1, 2, null], [1, 2, 3]) === null);
  {
    /* a tracking estimate and an uninformative one give the same bias and different agreement */
    const row = (proxy, ref, thor, abdo) => ({ delta: +(proxy - ref).toFixed(3), ctrlAbsDiff: 0.1, proxy, ref, thor, abdo });
    const tracks = liveStat([row(8, 11, 11, 11), row(9, 12, 12, 12), row(10, 13, 13, 13), row(11, 14, 14, 14), row(12, 15, 15, 15)]);
    const flat = liveStat([row(10, 13, 15, 15), row(10, 13, 13, 13), row(10, 13, 11, 11), row(10, 13, 14, 14), row(10, 13, 12, 12)]);
    A('liveStat: the same bias, two findings — agreement separates them', tracks.value === -3 && flat.value === -3);
    A(
      'liveStat: a tracking estimate publishes a positive agreement beside its control',
      /estimate-to-reference 1\b/.test(tracks.detail.join(' ')) && /CONTROL belt-to-belt 1\b/.test(tracks.detail.join(' ')),
      tracks.detail.join(' | ')
    );
    A(
      'liveStat: a constant estimate publishes NO agreement, and says so beside a computable control',
      /estimate-to-reference not computable/.test(flat.detail.join(' ')) && /CONTROL belt-to-belt 1\b/.test(flat.detail.join(' ')),
      flat.detail.join(' | ')
    );
  }

  /* THE BAND CLAIM, against the real shipped kernel — not a copy of its arithmetic */
  return import(pathToFileURL(join(ROOT, 'tools', 'nsrr-oxydex-odi.mjs')).href)
    .then(() => makeRealm())
    .then((ctx) => {
      const K = ctx.OxyDex._bare.computeRespRateProxy;
      /* drive it with pure tones far above and far below its band and read what it can emit */
      const mkRows = (brpm) => {
        const r = [];
        for (let i = 0; i < 2400; i++) r.push({ hr: 60 + 5 * Math.sin((2 * Math.PI * (brpm / 60) * i) / 1) });
        return r;
      };
      const fast = K(mkRows(30)),
        slow = K(mkRows(4));
      A('proxy cannot report above ' + PROXY_HI_BRPM + ' brpm even when driven at 30 (got ' + (fast && fast.respRateBpm) + ')', fast && fast.respRateBpm <= PROXY_HI_BRPM);
      A("proxy's 'Fast (>20)' label is UNREACHABLE — its own ceiling is " + PROXY_HI_BRPM, fast && fast.respRateLabel !== 'Fast (>20)');
      A('proxy cannot report below ' + PROXY_LO_BRPM + ' brpm even when driven at 4 (got ' + (slow && slow.respRateBpm) + ')', slow && slow.respRateBpm >= PROXY_LO_BRPM);

      /* ── the pre-stated band ────────────────────────────────────────────────────────────────── */
      const vs = (value, n) => verdict({ value, n }).status;
      A('band: the frozen band is +/-2 brpm and names the commit that froze it', CRITERION.threshold === 2 && CRITERION.unit === 'brpm' && /de6f819bd/.test(CRITERION.preStated));
      A('band: a bias inside the band PASSES', vs(1, 200) === 'PASS' && vs(-1, 200) === 'PASS');
      A('band: the edge is INSIDE, as frozen', vs(2, 200) === 'PASS' && vs(-2, 200) === 'PASS');
      A('band: a bias beyond either edge FAILS', vs(2.1, 200) === 'FAIL' && vs(-2.1, 200) === 'FAIL');
      A('band: the minimum is stated over CONTROL-CLEAN records, which is what liveStat counts', /control-clean/.test(verdict({ value: 1, n: 99 }).reason) && vs(1, 99) === 'UNDERPOWERED');
      A('band: the UNDERPOWERED reason names the minimum AND the count as numbers', /100/.test(verdict({ value: 1, n: 99 }).reason) && /99/.test(verdict({ value: 1, n: 99 }).reason));
      A('band: §∅ a null statistic is UNKNOWN with a reason, never a PASS at 0', vs(null, 200) === 'UNKNOWN' && verdict({ value: null, n: 200 }).reason != null);
      console.log('\n' + (bad ? '✗ ' + bad + ' failed' : '✓ all ' + good + ' assertions passed'));
      process.exit(bad ? 1 : 0);
    });
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  /* THIS TOOL IS ITS SELFTEST: the whole CLI is the planted-truth run, so the flag is accepted and
     anything else is refused rather than ignored. The read is also the DISCOVERY the gates key on —
     the CI loop finds a tool by grepping the literal `--selftest` out of `tools/*.mjs`, and this file
     carried it ZERO times, so these assertions ran in neither gate until 2026-10-21. */
  refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--selftest', '--verdict-sample'] }, { tool: 'nsrr-resprate-validate' });
  if (process.argv.includes('--verdict-sample')) {
    await printVerdictSample();
    process.exit(0);
  }
  await selftest();
}
