#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * tch-estimator-bakeoff.mjs — INTEGRATOR-TCH-ML-ESTIMATOR §2 bake-off
 *
 * QUESTION (from the brief): does a MAXIMUM-LIKELIHOOD TCH or a GROSLAMBERT /
 * two-sample COVARIANCE estimator recover the quiet-corner σ closer to truth than
 * the shipped min-ρ clamp on the negative-variance / quiet-order regime — WITHOUT
 * degrading positive-variance nights or the culprit ranking? If neither beats the
 * clamp materially, STOP and keep the heuristic (a valid, recorded outcome).
 *
 * Candidates run on a PLANTED-TRUTH synthetic corpus (same factor model as
 * tools/tch-multinight.mjs, so "closer to truth" is measurable):
 *   BASE  — the shipped IntegratorTCH.threeCorneredHat (classic → min-ρ `correlated`)
 *   GCOV  — Groslambert covariance: σ²_A = Cov(A−B, A−C)  (Vernotte/Calosso)
 *   NNLS  — constrained maximum-likelihood proxy: non-negative least-squares over
 *           the pairwise-sum system σ²_i+σ²_j = V_ij (active-set, 3 vars)
 *   ORACLE— threeCorneredHat with opts.rho = the PLANTED common-mode ρ (the
 *           external-ρ path; "what good looks like" when ρ is known)
 *
 * Deterministic (seeded LCG), no I/O beyond stdout, no Date.now/Math.random.
 * ANALYSIS ONLY — does NOT modify integrator-tch.js (per brief §2/§3: ship code
 * only if a candidate wins, and then additively behind a flag).
 *
 * USAGE:  node tools/tch-estimator-bakeoff.mjs
 * ════════════════════════════════════════════════════════════════════════ */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { printVerdict, undeclaredVerdict, verdictSample } from './verdict-undeclared.mjs';
import { isCliEntry } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TCH = createRequire(import.meta.url)(join(ROOT, 'integrator-tch.js'));
const LABELS = ['ECGDex', 'PpgDex', 'OxyDex'];

/* ── deterministic normals ───────────────────────────────────────────────── */
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normals(seed, n) {
  const r = mulberry32(seed),
    o = [];
  for (let i = 0; i < n; i += 2) {
    const u1 = Math.max(r(), 1e-12),
      u2 = r();
    const m = Math.sqrt(-2 * Math.log(u1));
    o.push(m * Math.cos(2 * Math.PI * u2), m * Math.sin(2 * Math.PI * u2));
  }
  return o.slice(0, n);
}

/* ── stats ───────────────────────────────────────────────────────────────── */
const finite = (v) => typeof v === 'number' && isFinite(v);
function mean(a) {
  let s = 0,
    n = 0;
  for (const v of a)
    if (finite(v)) {
      s += v;
      n++;
    }
  return n ? s / n : null;
}
function covariance(x, y) {
  const px = [],
    py = [];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++)
    if (finite(x[i]) && finite(y[i])) {
      px.push(x[i]);
      py.push(y[i]);
    }
  if (px.length < 2) return null;
  const mx = mean(px),
    my = mean(py);
  let s = 0;
  for (let i = 0; i < px.length; i++) s += (px[i] - mx) * (py[i] - my);
  return s / px.length; // population (÷N), matching integrator-tch's variance
}
function sub(a, b) {
  const n = Math.min(a.length, b.length),
    o = [];
  for (let i = 0; i < n; i++) o.push(a[i] - b[i]);
  return o;
}

/* ── candidate estimators ────────────────────────────────────────────────── */
// GCOV — Groslambert / two-sample covariance. σ²_A = Cov(A−B, A−C) (both diffs carry A with +sign).
function gcov(A, B, C) {
  const s2 = { ECGDex: covariance(sub(A, B), sub(A, C)), PpgDex: covariance(sub(B, A), sub(B, C)), OxyDex: covariance(sub(C, A), sub(C, B)) };
  return sigmaFromS2(s2);
}
// NNLS — non-negative least-squares over σ²_i+σ²_j = V_ij (ML proxy: the maximum-likelihood
// σ²≥0 under Gaussian pairwise-difference residuals). Active-set over 3 vars (8 subsets).
function nnls(Vab, Vac, Vbc) {
  const eqs = [
    ['ECGDex', 'PpgDex', Vab],
    ['ECGDex', 'OxyDex', Vac],
    ['PpgDex', 'OxyDex', Vbc]
  ];
  const resid = (s) =>
    eqs.reduce((acc, [i, j, v]) => {
      const d = (s[i] || 0) + (s[j] || 0) - v;
      return acc + d * d;
    }, 0);
  const subsets = [['ECGDex', 'PpgDex', 'OxyDex'], ['ECGDex', 'PpgDex'], ['ECGDex', 'OxyDex'], ['PpgDex', 'OxyDex'], ['ECGDex'], ['PpgDex'], ['OxyDex'], []];
  let best = null,
    bestR = Infinity;
  for (const F of subsets) {
    const s = solveFree(F, eqs);
    if (!s) continue;
    if (F.some((k) => s[k] < -1e-9)) continue; // infeasible active set
    const clamped = {};
    for (const k of LABELS) clamped[k] = Math.max(s[k] || 0, 0);
    const r = resid(clamped);
    if (r < bestR) {
      bestR = r;
      best = clamped;
    }
  }
  /* No active set solved, so the estimate is absent, never three zeros in the column of a measured
     zero (Shrike 708 §5). */
  return sigmaFromS2(best || { ECGDex: null, PpgDex: null, OxyDex: null });
}
// least-squares over the free variables F (others fixed 0) for the pairwise-sum system
function solveFree(F, eqs) {
  if (F.length === 0) return { ECGDex: 0, PpgDex: 0, OxyDex: 0 };
  // build normal equations A s = b for free vars
  const idx = Object.fromEntries(F.map((k, n) => [k, n]));
  const A = F.map(() => F.map(() => 0)),
    b = F.map(() => 0);
  for (const [i, j, v] of eqs) {
    const fi = i in idx,
      fj = j in idx;
    if (fi) {
      A[idx[i]][idx[i]] += 1;
      b[idx[i]] += v;
      if (fj) A[idx[i]][idx[j]] += 1;
    }
    if (fj) {
      A[idx[j]][idx[j]] += 1;
      b[idx[j]] += v;
      if (fi) A[idx[j]][idx[i]] += 1;
    }
  }
  const x = solveLin(A, b);
  if (!x) return null;
  const out = { ECGDex: 0, PpgDex: 0, OxyDex: 0 };
  F.forEach((k, n) => {
    out[k] = x[n];
  });
  return out;
}
function solveLin(A, b) {
  // forward elimination (partial pivot) + back-substitution
  const n = b.length,
    M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let k = i + 1; k < n; k++) s -= M[i][k] * x[k];
    x[i] = s / M[i][i];
  }
  return x;
}
/* σ² → σ, WITH A NEGATIVE σ² KEPT APART (Shrike 1090). The old line `Math.max(s2[k], 0)` published a
   negative variance as σ 0.00, which reads as a sensor with no noise, and the quiet-corner MAE took
   `|0 − truth|` as a real error. A negative σ² is the degeneracy this tool studies: its σ is null, the
   signed value rides in `negVar`, and `reason` names the corners. */
function sigmaFromS2(s2) {
  const sigma = {};
  const negVar = {};
  for (const k of LABELS) {
    const v = s2[k];
    if (v == null || !Number.isFinite(v)) sigma[k] = null;
    else if (v < 0) {
      sigma[k] = null;
      negVar[k] = v;
    } else sigma[k] = Math.sqrt(v);
  }
  const negKeys = Object.keys(negVar);
  let culprit = null,
    cv = -Infinity;
  for (const k of LABELS)
    if (s2[k] != null && s2[k] > cv) {
      cv = s2[k];
      culprit = k;
    }
  return { sigma, sigma2: s2, culprit, negVar, reason: negKeys.length ? `σ² < 0 on ${negKeys.join(', ')} (signed value in negVar), so no σ` : null };
}

/* ── planted-correlation factor model (matches tch-multinight synthNight) ──── */
function synthNight(spec) {
  const N = spec.n || 120,
    seed = spec.seed;
  const Zg = normals(seed + 1, N),
    Zq = normals(seed + 2, N);
  const Z = { ECGDex: normals(seed + 11, N), PpgDex: normals(seed + 22, N), OxyDex: normals(seed + 33, N) };
  const L = (() => {
    const w = normals(seed, N),
      v = [];
    let acc = 58;
    for (let i = 0; i < N; i++) {
      acc += w[i] * 0.6;
      v.push(acc);
    }
    return v;
  })();
  const s = spec.sigma,
    ld = spec.load,
    series = {};
  for (const lab of LABELS) {
    const g = ld[lab].g,
      q = ld[lab].q,
      indep = Math.max(0, 1 - g - q);
    series[lab] = [];
    for (let i = 0; i < N; i++) series[lab].push(L[i] + s[lab] * (Math.sqrt(g) * Zg[i] + Math.sqrt(q) * Zq[i] + Math.sqrt(indep) * Z[lab][i]));
  }
  return { label: spec.label, series, truth: { ...s }, regime: spec.regime, holdOut: !!spec.holdOut, plantedRho: spec.plantedRho };
}
function corpus() {
  const PV = { ECGDex: { g: 0.4, q: 0 }, PpgDex: { g: 0.4, q: 0 }, OxyDex: { g: 0.4, q: 0 } }; // ρ≈0.40 all pairs
  const QO = { ECGDex: { g: 0.6, q: 0 }, PpgDex: { g: 0.6, q: 0 }, OxyDex: { g: 0.6, q: 0 } }; // ρ≈0.60, OxyDex smallest σ
  return [
    { label: 'PV-1', seed: 101, regime: 'positive', load: PV, plantedRho: 0.4, sigma: { ECGDex: 0.9, PpgDex: 2.8, OxyDex: 1.4 } },
    { label: 'PV-2', seed: 202, regime: 'positive', load: PV, plantedRho: 0.4, sigma: { ECGDex: 1.0, PpgDex: 3.2, OxyDex: 1.6 } },
    { label: 'QO-1', seed: 404, regime: 'quiet-order', load: QO, plantedRho: 0.6, sigma: { ECGDex: 1.0, PpgDex: 2.9, OxyDex: 0.5 } },
    { label: 'QO-2', seed: 505, regime: 'quiet-order', load: QO, plantedRho: 0.6, sigma: { ECGDex: 1.1, PpgDex: 3.4, OxyDex: 0.5 } },
    { label: 'QO-3', seed: 606, regime: 'quiet-order', load: QO, plantedRho: 0.6, sigma: { ECGDex: 0.9, PpgDex: 2.6, OxyDex: 0.45 } },
    /* HELD OUT (Shrike 708 S1). The rule selects on QO-1 to QO-3 and never reads these two nights.
       A candidate that wins in-sample must also beat BASE here before the run names it. */
    { label: 'QO-4', seed: 707, regime: 'quiet-order', holdOut: true, load: QO, plantedRho: 0.6, sigma: { ECGDex: 1.05, PpgDex: 3.1, OxyDex: 0.55 } },
    { label: 'QO-5', seed: 808, regime: 'quiet-order', holdOut: true, load: QO, plantedRho: 0.6, sigma: { ECGDex: 0.95, PpgDex: 2.8, OxyDex: 0.48 } }
  ].map(synthNight);
}

/* ── run all estimators on one night ─────────────────────────────────────── */
function runNight(night) {
  const A = night.series.ECGDex.map((o, i) => o),
    B = night.series.PpgDex,
    C = night.series.OxyDex;
  // integrator-tch aligns via alignTriplet on {tMin,v}; here series are already index-aligned plain arrays
  const aA = A,
    aB = B,
    aC = C;
  const pAB = TCH.pairDiffVar(aA, aB),
    pAC = TCH.pairDiffVar(aA, aC),
    pBC = TCH.pairDiffVar(aB, aC);
  const Vab = pAB.v,
    Vac = pAC.v,
    Vbc = pBC.v;

  const base = TCH.threeCorneredHat(aA, aB, aC, { labels: LABELS, minN: 12 });
  const oracle = TCH.threeCorneredHat(aA, aB, aC, { labels: LABELS, minN: 12, rho: night.plantedRho });
  return {
    label: night.label,
    regime: night.regime,
    holdOut: night.holdOut,
    truth: night.truth,
    plantedRho: night.plantedRho,
    _A: aA,
    _B: aB,
    _C: aC,
    est: {
      BASE: { sigma: base.sigma, culprit: base.culprit, method: base.method },
      GCOV: gcov(aA, aB, aC),
      NNLS: nnls(Vab, Vac, Vbc),
      ORACLE: { sigma: oracle.sigma, culprit: oracle.culprit, method: oracle.method }
    }
  };
}

/* ── the decision, as pure functions ─────────────────────────────────────── */
/* A mean over values that may be absent. One absent value makes the mean absent: an estimator that
   failed on a corner has no score, and a zero never stands in for it (Shrike 708 §5). */
export const meanOrNull = (xs) => (xs.length && xs.every(Number.isFinite) ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/* THE LOWEST MAE WINS, NEVER THE FIRST IN THE LIST (Shrike 708 S2). `stats[e]` holds `sel` and `held`
   (the MAE on the selection and the held-out nights) and `culpritSel` and `culpritHeld`. A candidate
   qualifies when its selection MAE sits more than `margin` under BASE and its culprit is right. The
   qualifier with the lowest MAE is chosen, and an exact tie names no winner. The choice then must hold
   on the held-out nights (Shrike 708 S1). */
export function pickWinner(stats, cands, margin = 0.1) {
  const base = stats.BASE;
  /* Shrike 1090: an MAE that left out a corner with σ² < 0 is over fewer corners than BASE's, so it
     does not qualify. `excludedCorners` absent reads as none. */
  const qual = cands
    .filter((e) => Number.isFinite(stats[e].sel) && Number.isFinite(base.sel) && stats[e].sel < base.sel - margin && stats[e].culpritSel && !(stats[e].excludedCorners > 0))
    .sort((a, b) => stats[a].sel - stats[b].sel);
  if (!qual.length) return { winner: null, qualifiers: [], tie: null, inSample: null, heldOut: null };
  const tie = qual.filter((e) => Math.abs(stats[e].sel - stats[qual[0]].sel) < 1e-12);
  if (tie.length > 1) return { winner: null, qualifiers: qual, tie, inSample: null, heldOut: null };
  const pick = qual[0];
  const heldOut = Number.isFinite(stats[pick].held) && Number.isFinite(base.held) && stats[pick].held < base.held && stats[pick].culpritHeld;
  return { winner: heldOut ? pick : null, qualifiers: qual, tie: null, inSample: pick, heldOut };
}

/* ── report + verdict ────────────────────────────────────────────────────── */
const f2 = (x) => (x == null ? ' —  ' : x.toFixed(2));
/* One corner's σ cell: `⊘neg` where the σ² was negative, so a clamp never prints as 0.00 (Shrike 1090). */
const sigmaCell = (est, k) => (est.negVar && k in est.negVar ? '⊘neg' : f2(est.sigma[k]));
function main() {
  /* VERDICT-CONTRACT §3b — the "beat BASE by > 0.10 bpm" rule below lives in this code and was never pre-stated
     in a brief before its numbers were on record, so the object is UNKNOWN by design with the MAEs in `result`;
     `--verdict-sample` is what the adoption gate reads. */
  if (process.argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample('tools/tch-estimator-bakeoff.mjs'), null, 1));
    process.exit(0);
  }
  if (process.argv.includes('--selftest')) process.exit(selftest());
  console.log('IntegratorTCH estimator bake-off — kernel v' + TCH.VERSION + '  (INTEGRATOR-TCH-ML-ESTIMATOR §2)\n');
  const rows = corpus().map(runNight);
  const ESTS = ['BASE', 'GCOV', 'NNLS', 'ORACLE'];

  for (const r of rows) {
    console.log(`■ ${r.label}  [${r.regime}]  planted σ E/P/O = ${f2(r.truth.ECGDex)}/${f2(r.truth.PpgDex)}/${f2(r.truth.OxyDex)}  · true ρ=${r.plantedRho}`);
    for (const e of ESTS) {
      const est = r.est[e],
        cul = est.culprit,
        m = est.method ? ` (${est.method})` : '';
      const neg = est.negVar ? Object.entries(est.negVar).map(([k, v]) => `  σ²(${k}) = ${v.toFixed(3)}`) : [];
      console.log(`    ${e.padEnd(7)} σ = ${sigmaCell(est, 'ECGDex')}/${sigmaCell(est, 'PpgDex')}/${sigmaCell(est, 'OxyDex')}   culprit=${cul}${m}${neg.join('')}`);
    }
    console.log('');
  }

  // ── verdict metrics ──
  const qo = rows.filter((r) => r.regime === 'quiet-order' && !r.holdOut);
  const held = rows.filter((r) => r.holdOut);
  const sel = rows.filter((r) => !r.holdOut);
  const mae = meanOrNull;
  const f3 = (x) => (x == null ? 'n/a' : x.toFixed(3));
  // FAIR metric: mean recovery error over BOTH non-culprit (quiet) corners — captures the
  // "relocate which corner goes pathological" effect an OxyDex-only metric would hide.
  const quietCorners = (r) => LABELS.filter((k) => k !== 'PpgDex'); // ECGDex + OxyDex (planted culprit is always PpgDex)
  /* A corner with σ² < 0 has no σ, so it leaves the MAE and is counted (Shrike 1090). An absent σ for
     any other reason stays null and makes the night's mean absent. */
  const isNeg = (r, e, k) => !!(r.est[e].negVar && k in r.est[e].negVar);
  const errOn = (set) => (e) =>
    set.map((r) =>
      mae(
        quietCorners(r)
          .filter((k) => !isNeg(r, e, k))
          .map((k) => (r.est[e].sigma[k] == null ? null : Math.abs(r.est[e].sigma[k] - r.truth[k])))
      )
    );
  const negOn = (set) => (e) => set.reduce((n, r) => n + quietCorners(r).filter((k) => isNeg(r, e, k)).length, 0);
  const quietErr = errOn(qo);
  const heldErr = errOn(held);
  const culpritOn = (set) => (e) => set.every((r) => r.est[e].culprit === 'PpgDex');
  const culpritOK = culpritOn(sel);
  // GCOV should equal RAW classic (Groslambert = classic in covariance form) — the honest identity check.
  const gcovVsRawClassic = rows
    .map((r) => {
      const p = { AB: TCH.pairDiffVar(r._A, r._B).v, AC: TCH.pairDiffVar(r._A, r._C).v, BC: TCH.pairDiffVar(r._B, r._C).v };
      const cl = TCH.classic(p.AB, p.AC, p.BC);
      const raw = { ECGDex: Math.sqrt(Math.max(cl.a, 0)), PpgDex: Math.sqrt(Math.max(cl.b, 0)), OxyDex: Math.sqrt(Math.max(cl.c, 0)) };
      /* The identity is with the CLAMPED classic, so the signed GCOV σ² is clamped here, and only here. */
      return LABELS.map((k) => {
        const g = r.est.GCOV.sigma2[k];
        return g == null || !Number.isFinite(g) ? null : Math.abs(Math.sqrt(Math.max(g, 0)) - raw[k]);
      });
    })
    .flat();
  const gcovAbsent = gcovVsRawClassic.filter((x) => x == null).length;

  console.log('── quiet-corner σ recovery — mean |recovered − planted| over BOTH non-culprit corners (lower=better) ──');
  console.log(`    selection nights ${qo.map((r) => r.label).join(', ')} · held out ${held.map((r) => r.label).join(', ')} (the rule never reads them)`);
  for (const e of ESTS) {
    const nx = negOn(qo)(e) + negOn(held)(e);
    console.log(
      `    ${e.padEnd(7)} MAE = ${f3(mae(quietErr(e)))} bpm   held-out MAE = ${f3(mae(heldErr(e)))} bpm   culprit-correct-all-nights=${culpritOK(e)}` +
        (nx ? `   (${nx} quiet corner(s) with σ² < 0 left out, so not comparable with BASE)` : '')
    );
  }
  console.log(
    `\n── identity check · GCOV vs RAW classic (clamped): max |Δσ| = ${gcovAbsent ? `n/a (${gcovAbsent} absent σ)` : Math.max(...gcovVsRawClassic).toFixed(4)} bpm  (≈0 ⇒ Groslambert = classic in covariance form; no free lunch at N=3)`
  );

  // ── decision ── a candidate must beat BASE by >0.10 bpm on the fair metric without breaking culprit
  const baseMAE = mae(quietErr('BASE'));
  const stats = Object.fromEntries(
    ESTS.map((e) => [e, { sel: mae(quietErr(e)), held: mae(heldErr(e)), culpritSel: culpritOK(e), culpritHeld: culpritOn(held)(e), excludedCorners: negOn(qo)(e) + negOn(held)(e) }])
  );
  const pick = pickWinner(stats, ['GCOV', 'NNLS']);
  const winner = pick.winner;
  console.log('\n════════════════════════════════════════════════════════════════');
  if (winner) {
    console.log(
      `VERDICT: ${winner} beats the min-ρ clamp on quiet-corner recovery (MAE ${f3(stats[winner].sel)} < BASE ${f3(baseMAE)}; held out ${f3(stats[winner].held)} < BASE ${f3(stats.BASE.held)}). → ship additively per §3.`
    );
  } else {
    if (pick.tie) console.log(`VERDICT: ${pick.tie.join(' and ')} tie on the selection nights, so the rule names no winner.`);
    else if (pick.inSample) console.log(`VERDICT: ${pick.inSample} wins on the selection nights but not on the held-out nights, so the rule names no winner.`);
    else console.log(`VERDICT: no HR-only candidate beats the shipped min-ρ clamp at N=3.`);
    console.log(`  BASE(min-ρ) quiet-MAE=${f3(baseMAE)} · GCOV=${f3(mae(quietErr('GCOV')))} · NNLS=${f3(mae(quietErr('NNLS')))} · ORACLE(external ρ)=${f3(mae(quietErr('ORACLE')))}`);
    console.log('  GCOV = classic in covariance form (identity above); on negative-variance nights it and NNLS merely');
    console.log('  RELOCATE which quiet corner is driven to ~0 — they do NOT resolve the quiet-order ambiguity. Only');
    console.log('  ORACLE (external ρ) recovers both quiet corners → the N=3 single-channel regime is under-determined');
    console.log('  without external info. KEEP the min-ρ clamp + quietOrderUncertain flag + _tchRhoFromMotion; the ML/GCOV');
    console.log("  advantage is over-determination (N≥4) — fold it into §4's n-cornered hat, not a N=3 swap.");
  }
  console.log('════════════════════════════════════════════════════════════════');
  /* The object — UNKNOWN; the in-code winner rule is a field, never a status. Population = quiet-order nights. */
  printVerdict(
    undeclaredVerdict({
      tool: 'tools/tch-estimator-bakeoff.mjs',
      stat: {
        label: 'quiet-corner σ recovery MAE (bpm) per estimator, planted truth',
        maeBpm: Object.fromEntries(ESTS.map((e) => [e, stats[e].sel == null ? null : +stats[e].sel.toFixed(4)])),
        heldOutMaeBpm: Object.fromEntries(ESTS.map((e) => [e, stats[e].held == null ? null : +stats[e].held.toFixed(4)])),
        quietCornersNegVarExcluded: Object.fromEntries(ESTS.map((e) => [e, stats[e].excludedCorners])),
        selectionNights: qo.map((r) => r.label),
        heldOutNights: held.map((r) => r.label),
        inCodeRuleWinner: winner || null,
        inCodeRuleInSample: pick.inSample,
        inCodeRuleTie: pick.tie
      },
      population: { checked: qo.length + held.length, eligible: rows.length },
      evidence: ['<synthetic planted-truth corpus built in this tool: corpus()>'],
      note: 'the in-code rule (a candidate must beat BASE by > 0.10 bpm on the quiet-corner MAE without breaking the culprit) is reported as `result.inCodeRuleWinner`; it was not pre-stated in a brief'
    })
  );
}
/* ── --selftest: the decision rule, over planted MAEs. No corpus. ───────── */
function selftest() {
  let pass = 0;
  let fail = 0;
  const ok = (c, name) => {
    console.log(`  ${c ? '✓' : '✗'} ${name}`);
    c ? pass++ : fail++;
  };
  const st = (sel, held, cs = true, ch = true) => ({ sel, held, culpritSel: cs, culpritHeld: ch });
  const both = { BASE: st(0.5, 0.5), GCOV: st(0.3, 0.3), NNLS: st(0.2, 0.25) };
  ok(pickWinner(both, ['GCOV', 'NNLS']).winner === 'NNLS', '708 S2 · two qualifiers: the lower MAE wins, not the first in the list');
  ok(pickWinner(both, ['NNLS', 'GCOV']).winner === 'NNLS', '708 S2 · the list order does not change the winner');
  const tie = pickWinner({ BASE: st(0.5, 0.5), GCOV: st(0.2, 0.2), NNLS: st(0.2, 0.2) }, ['GCOV', 'NNLS']);
  ok(tie.winner === null && tie.tie.join() === 'GCOV,NNLS', '708 S2 · an exact tie names no winner');
  const over = pickWinner({ BASE: st(0.5, 0.5), GCOV: st(0.2, 0.6), NNLS: st(0.9, 0.9) }, ['GCOV', 'NNLS']);
  ok(over.winner === null && over.inSample === 'GCOV' && over.heldOut === false, '708 S1 · an in-sample win that fails on the held-out nights names no winner');
  ok(pickWinner({ BASE: st(0.5, 0.5), GCOV: st(0.2, 0.2, false), NNLS: st(0.9, 0.9) }, ['GCOV', 'NNLS']).winner === null, 'a wrong culprit disqualifies');
  ok(
    pickWinner({ BASE: st(0.5, 0.5), GCOV: st(null, 0.2), NNLS: st(0.45, 0.4) }, ['GCOV', 'NNLS']).winner === null,
    '708 §5 · an absent score never qualifies, and 0.05 under BASE is inside the margin'
  );
  /* Shrike 1090: a negative σ² is null with a reason, never σ 0. */
  const sn = sigmaFromS2({ ECGDex: -0.5, PpgDex: 4, OxyDex: null });
  ok(sn.sigma.ECGDex === null && sn.negVar.ECGDex === -0.5, '1090 · a negative σ² gives a null σ and keeps the signed value');
  ok(sn.sigma.PpgDex === 2 && sn.sigma.OxyDex === null && !('OxyDex' in sn.negVar), '1090 · CONTROL · a positive σ² still gives its root, an absent one stays absent');
  ok(/ECGDex/.test(sn.reason || '') && sigmaFromS2({ ECGDex: 1, PpgDex: 4, OxyDex: 9 }).reason === null, '1090 · the reason names the corner, and a clean solve has none');
  ok(sigmaCell(sn, 'ECGDex') === '⊘neg' && sigmaCell(sn, 'PpgDex') === '2.00', '1090 · the table prints ⊘neg, never 0.00');
  ok(
    pickWinner({ BASE: { ...st(0.5, 0.5) }, GCOV: { ...st(0.2, 0.2), excludedCorners: 3 }, NNLS: st(0.9, 0.9) }, ['GCOV', 'NNLS']).winner === null,
    '1090 · an MAE over fewer corners than BASE does not qualify'
  );
  ok(meanOrNull([0.1, null]) === null && meanOrNull([]) === null && Math.abs(meanOrNull([0.1, 0.3]) - 0.2) < 1e-12, '708 §5 · a mean over an absent value is absent, never a zero');
  console.log(fail ? `\n✗ ${pass} passed, ${fail} failed` : `\n✓ all ${pass} selftests passed`);
  return fail ? 1 : 0;
}

/* ⚠️ ENTRY GUARD — without it this file runs its CLI the moment anything imports it, and prints an analysis to stdout.
   Swept 2026-08-19 alongside `device-stability.mjs` and `beat-leg-closure.mjs`: a bare top-level
   `main()` is indistinguishable from a module until something imports it, and `tests/run-tests.mjs`
   wraps tool imports in `try { … } catch { return null }` — so the consequence surfaces as a
   SILENT SKIP or a killed parent, never as a red. No importer exists for this file today (verified:
   0 real `import` statements repo-wide, the apparent hits being prose that names it), so this is
   PREVENTIVE — the guard costs one line and the absence costs a debugging session. */
if (isCliEntry(import.meta.url)) main();
