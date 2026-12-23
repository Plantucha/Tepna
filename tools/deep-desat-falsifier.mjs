#!/usr/bin/env node
/*
 * tools/deep-desat-falsifier.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THE STANDING CROSS-SIGNAL FALSIFIER for called sleep stages (DEEP-STAGE-DESAT-CONFOUND-2026-07-29
 * §6 item 4 / REM-STAGING-REDESIGN §5): "REM/Deep should carry a stage-appropriate desaturation
 * rate, and OxyDex + ECGDex already publish enough per night to check it, for free." This maps
 * every OxyDex `desat_event` onto the ECGDex stage epoch covering it and reports:
 *   1) the per-stage desat-rate table with exact (Garwood) Poisson 95% CIs
 *   2) the per-night Deep-vs-Light ratio + one-sided exact sign test
 *   3) the settling test: does Deep collapse once desat-overlapping epochs are excluded?
 *
 * WHY THIS EXISTS. The original REM investigation's "6.5% median REM" figure came from a hand-rolled
 * harness that merged every file in a calendar-date folder — no night key, no nocturnal-majority
 * gate, no concurrent-session-only rule. Re-run on the project's OWN night definition, the number
 * moved (to 4.8%) and one conclusion had to be withdrawn. This tool cannot repeat that mistake by
 * construction: it reads ALREADY-COMPUTED `tools/trio-batch.mjs` output — the night key
 * (date of start−12h), majority-nocturnal gate, and concurrent-sessions-only rule are enforced ONCE,
 * upstream, by the tool that owns them. This script adds no night-folding logic of its own.
 *
 * WHY A SEPARATE TOOL (not a DSP change). It reads two nodes' ALREADY-EMITTED exports and computes
 * no new signal — it moves no bundle and no manifestHash. Read-only: writes nothing, ever.
 *
 * INPUT. `uploads/trio/<night>/{ECGDex,OxyDex}_<night>.node-export.json` — gitignored personal
 * recordings, present only on a machine that has run `tools/trio-batch.mjs`. A night missing either
 * file, or missing `timeseries.sleepStages` (ECGDex must be long enough to stage), is skipped and
 * counted, never silently dropped from the printed total.
 *
 * USAGE
 *   node tools/deep-desat-falsifier.mjs [--dir <trio-output-dir>] [--json]
 *     --dir <dir>   trio output root (default: uploads/trio)
 *     --json        machine-readable output instead of the printed report
 *     --selftest    known-answer checks for the CI/sign-test math (no corpus, no I/O)
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { gitShort } from './verdict-emit.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { eraCoverage, eraCoverageLine, eraOfNights } from './fold-generation.mjs';
import { trioFoldDir } from './trio-dir.mjs';
const Verdict = createRequire(import.meta.url)('../verdict.js');

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const TOOL = 'tools/deep-desat-falsifier.mjs';

/* ── args ─────────────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);
function opt(flag, def) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : def;
}
const AS_JSON = argv.includes('--json');
const SELFTEST = argv.includes('--selftest');
const DIR = opt('--dir', trioFoldDir(ROOT, { flag: '--dir' }));
/* --cpap <exports.json> — output of `node tools/cpap-corpus.mjs --root <SD>/DATALOG --out <file>`.
   Supplies device-scored residual AHI per night, which is the x-axis DEEP-STAGE-DESAT-CONFOUND §3
   could not test on: ODI-4 across the trio corpus runs 0.4→5.2 with EVERY night in the normal band,
   so a dose-response was unmeasurable for want of dynamic range, not for want of an effect. */
const CPAP = opt('--cpap', null);

/* ── stats: inverse normal CDF (Acklam), Wilson–Hilferty chi² quantile,
   exact (Garwood) Poisson CI, exact one-sided binomial sign-test p-value ──── */
function invNorm(p) {
  // Acklam's algorithm — accurate to ~1.15e-9 over (0,1). Standard, dependency-free.
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const plow = 0.02425,
    phigh = 1 - plow;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  let q, r;
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > phigh) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  q = p - 0.5;
  r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
function logGamma(x) {
  // Lanczos approximation (g=7, n=9 coefficients) — standard, ~15 significant digits.
  const gLanczos = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1;
  let a = gLanczos[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += gLanczos[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
function gammaIncLowerReg(a, x) {
  // Regularized lower incomplete gamma P(a,x) — series (x < a+1) or continued fraction (x >= a+1).
  // Numerical Recipes §6.2, standard and reliable to double precision for the a,x ranges here.
  if (x <= 0) return 0;
  if (x < a + 1) {
    let sum = 1 / a,
      term = sum,
      n = a;
    for (let i = 0; i < 500; i++) {
      n += 1;
      term *= x / n;
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
  }
  // continued fraction for Q(a,x) = 1 - P(a,x), Lentz's method
  const FPMIN = 1e-300;
  let b = x + 1 - a,
    c = 1 / FPMIN,
    d = 1 / b,
    h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
  return 1 - q;
}
function invGammaIncLowerReg(a, p) {
  // Invert P(a,x)=p for x, via Newton–Raphson refinement of a Wilson–Hilferty seed. W-H alone is
  // only ~0.1% accurate at small df (it was off by 0.02 at k=0's df=2 case, unacceptable for a
  // tool that names itself "exact") — refining it against the exact regularized incomplete gamma
  // above is what makes this the real Garwood interval rather than an approximation to it.
  if (p <= 0) return 0;
  if (p >= 1) return Infinity;
  const z = invNorm(p);
  let x = a * Math.max(1e-8, 1 - 1 / (9 * a) + z * Math.sqrt(1 / (9 * a))) ** 3;
  if (!isFinite(x) || x <= 0) x = a;
  for (let i = 0; i < 100; i++) {
    const fx = gammaIncLowerReg(a, x) - p;
    // pdf of Gamma(a,1) at x, in log space to avoid overflow for larger a
    const logPdf = (a - 1) * Math.log(x) - x - logGamma(a);
    const pdf = Math.exp(logPdf);
    if (pdf <= 0 || !isFinite(pdf)) break;
    let step = fx / pdf;
    if (!isFinite(step)) break;
    let xNew = x - step;
    if (xNew <= 0) xNew = x / 2; // keep iterates positive; halving is a safe bisection-style fallback
    if (Math.abs(xNew - x) < 1e-12 * Math.max(1, x)) {
      x = xNew;
      break;
    }
    x = xNew;
  }
  return x;
}
function chi2Quantile(p, df) {
  // χ²(df) is Gamma(shape = df/2, scale = 2), so its quantile is 2 × the Gamma(df/2,1) quantile.
  if (df <= 0) return 0;
  return 2 * invGammaIncLowerReg(df / 2, p);
}
function poissonCI(k, alpha = 0.05) {
  // Garwood exact interval: lower = χ²(α/2, 2k)/2 (0 when k=0), upper = χ²(1-α/2, 2(k+1))/2.
  const lo = k === 0 ? 0 : chi2Quantile(alpha / 2, 2 * k) / 2;
  const hi = chi2Quantile(1 - alpha / 2, 2 * (k + 1)) / 2;
  return [lo, hi];
}
function binomPmf(k, n, p) {
  let logC = 0;
  for (let i = 0; i < k; i++) logC += Math.log(n - i) - Math.log(i + 1);
  return Math.exp(logC + k * Math.log(p) + (n - k) * Math.log(1 - p));
}
/** PURE. Can this AHI spread test a dose response? `null` when no night paired, because no axis exists. */
export function axisHasRange(spread) {
  return spread ? spread.max / Math.max(spread.min, 0.01) >= 3 && spread.nAbnormal >= 1 : null;
}

/* ── ONE tepna.verdict/1, AND IT SAYS UNKNOWN — NO ALPHA IS PRE-STATED (CLAUDE.md §🧾) ─────────────────
   This is the standing cross-signal falsifier for called sleep stages, so "falsified / survives" is
   exactly the claim it should be able to make. It cannot, and the reason is in the tree, not in the code:

   WHAT THE TOOL HAS — a per-stage desat-rate table with exact 95 % Poisson CIs, a one-sided exact
   sign-test p-value, a settling test, and a dose-response correlation. `poissonCI(k, alpha = 0.05)` is a
   CI CONVENTION, not a decision rule; no alpha and no direction-of-rejection appear anywhere else.

   WHAT THE PARENT BRIEFS HAVE, read 2026-09-27 rather than assumed:
     · `DEEP-STAGE-DESAT-CONFOUND-2026-07-29-BRIEF.md` §7.1 re-runs the sign test on 29 qualifying nights
       and gets **p = 0.1325** against §1's 11/14, p ≈ 0.03. It says "This no longer clears conventional
       significance" — applying a bar informally, in prose, once — and then DEMOTES the test: "the sign
       test was always the weaker of the two tests in §1, kept as a robustness check, not the headline",
       with the pooled rate table "the more reliable read".
     · `REM-STAGING-REDESIGN-2026-07-28-BRIEF.md` §5 states no alpha.
     · `LITERATURE-USE-POLICY-2026-07-11-BRIEF.md` states no standing alpha either.

   🔴 SO THERE IS NO PRE-STATED ALPHA WITH A DIRECTION, and picking 0.05 here would be the post-hoc
   threshold the contract routes to UNKNOWN — sharpened by the fact that the p-values are already on
   record and 0.1325 would FAIL such a bar. Wrapping this as "falsified" would also gate the hypothesis on
   the one test its own brief calls secondary. Publishing the numbers with UNKNOWN and a reason is the
   honest object; `alpha` below is the seam for the day a brief states one, never a default and never
   taken from the run. Residue 2026-09-22-deep-desat-falsifier-states-no-alpha.

   The testability rider IS a real decision and stays one: no usable x-axis range ⇒ NOT_APPLICABLE, because
   a null there is uninterpretable rather than evidence either way.
   Pure and exported so the plants drive it without a corpus. */
export function gateVerdict({ qualifying, favouringDeep, pOneSided, medianRatio, xAxisHasRange, commit, at, alpha, commitReason }) {
  const producedBy = { tool: 'tools/deep-desat-falsifier.mjs', commit: commit == null ? null : commit };
  if (commit == null) producedBy.commitReason = commitReason || 'not run inside a git checkout';
  const decided = alpha && typeof alpha.value === 'number' && typeof alpha.source === 'string';
  /* ∅ THE RIDER CAN BE UNMEASURED, and that is not the same statement as "no usable range". A run
     with no `--cpap` record never built an x-axis, so `null` here routes to UNKNOWN with its own
     reason, and never to the NOT_APPLICABLE the rider earns when the range was MEASURED and flat. */
  const riderUnmeasured = xAxisHasRange == null;
  const status = !qualifying ? 'NOT_RUN' : riderUnmeasured ? 'UNKNOWN' : !xAxisHasRange ? 'NOT_APPLICABLE' : !decided ? 'UNKNOWN' : pOneSided < alpha.value ? 'FAIL' : 'PASS';
  const inert = status === 'NOT_RUN' || status === 'NOT_APPLICABLE';
  const v = Verdict.make({
    gate: 'deep-desat-falsifier',
    status,
    population: { checked: inert ? 0 : qualifying, eligible: qualifying, excluded: inert ? qualifying : 0 },
    criterion: decided
      ? { name: 'sign_test_p_one_sided_vs_prestated_alpha', threshold: alpha.value, unit: 'p', direction: 'gte' }
      : { name: 'sign_test_p_one_sided_vs_prestated_alpha', threshold: null, thresholdReason: 'no alpha was pre-stated', unit: 'p', direction: 'gte' },
    result: inert ? null : { qualifyingNights: qualifying, favouringDeep: favouringDeep, pOneSided: pOneSided, medianRatio: medianRatio },
    evidence: ['tools/deep-desat-falsifier.mjs', 'briefs/DEEP-STAGE-DESAT-CONFOUND-2026-07-29-BRIEF.md'],
    reason: !qualifying
      ? 'no qualifying night: none had ≥ 30 min of both Deep and Light, so the per-night test had nothing to run on'
      : riderUnmeasured
        ? 'the dose-response rider was not measured: this run carried no device-scored AHI record, so the x-axis range is unknown and no alpha is pre-stated either — the sign-test numbers are published beside this reason'
        : !xAxisHasRange
          ? 'the x-axis has no usable range, so a null result here would be untestable rather than evidence — the rider the tool already computes'
          : !decided
            ? 'no pre-stated criterion — no alpha and no direction-of-rejection exists in DEEP-STAGE-DESAT-CONFOUND §7, REM-STAGING-REDESIGN §5 or the literature policy. §7.1 applies "conventional significance" in prose once (p = 0.1325 on 29 nights vs §1’s p ≈ 0.03 on 14) and demotes the sign test to a robustness check, not the headline. Choosing an alpha now, with those p-values on record, would be a threshold derived from the data it judges.'
            : status === 'FAIL'
              ? 'one-sided sign-test p = ' + pOneSided + ' < alpha ' + alpha.value + ' (' + alpha.source + ') — the stage-confound hypothesis is rejected at the pre-stated level'
              : null,
    producedBy,
    at: (at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error('deep-desat-falsifier produced an invalid verdict: ' + chk.errors.join('; '));
  return v;
}

/* ∅ AN ABSENT DESAT CHANNEL IS NOT A QUIET NIGHT (CLAUDE.md §∅). `(oxy.ganglior_events || [])`
   gave an export with no event key the same empty list a night the oximeter read and found quiet
   gives, and the rate table published `desats 0`, `rate/h 0.00` and an exact Poisson CI over it. A
   zero with a confidence interval is the most quotable form of "we looked and found nothing".
   TWO READINGS DECIDE IT, and both are the night's own: the event channel has to EXIST (an array,
   empty or not — that is the emitter saying it ran), and the oximeter has to have measured at least
   one SpO2 sample. A night that passes both and carries no desat event measured zero. Returns the
   events, or the reason this night carries no desaturation reading. */
export function desatChannel(oxy) {
  const events = oxy == null ? null : oxy.ganglior_events;
  if (!Array.isArray(events)) {
    return { events: null, reason: 'the OxyDex export carries no event channel, so this night has no desaturation reading' };
  }
  const vals = oxy.timeseries && oxy.timeseries.spo2 ? oxy.timeseries.spo2.values : null;
  const covered = Array.isArray(vals) ? vals.filter((v) => typeof v === 'number' && Number.isFinite(v)).length : 0;
  if (covered === 0) {
    return { events: null, reason: 'the OxyDex export measured no SpO2 sample, so a quiet event channel cannot be read as no desaturation' };
  }
  return { events: events.filter((e) => e.impulse === 'desat_event' && e.tMs != null), reason: null, coveredSamples: covered };
}

function signTestPGE(k, n) {
  // One-sided exact P(X >= k) under Binomial(n, 0.5) — "at least k of n nights favour the direction".
  let s = 0;
  for (let i = k; i <= n; i++) s += binomPmf(i, n, 0.5);
  return s;
}
function median(a) {
  const s = a.slice().sort((x, y) => x - y);
  const n = s.length;
  if (!n) return null;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const round3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
/* Pearson r + a two-sided p from the t-approximation, and Spearman rho on ranks. Both reported:
   Pearson answers "is there a LINEAR dose-response" (the brief's §3 question, which asked for
   `r(ODI-4, Deep %)`), Spearman answers "is there a MONOTONE one" and is the honest fallback when a
   handful of high-AHI nights would otherwise dominate a least-squares fit. */
function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return { r: null, p: null, n };
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0,
    sxx = 0,
    syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx,
      dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx <= 0 || syy <= 0) return { r: null, p: null, n };
  const r = sxy / Math.sqrt(sxx * syy);
  // two-sided p via t = r*sqrt((n-2)/(1-r^2)) against Student-t(n-2), using the incomplete beta
  // relation P(|T|>t) = I_{df/(df+t^2)}(df/2, 1/2). Implemented with the same regularized
  // incomplete gamma machinery already present? No — beta needs its own; use a normal
  // approximation on Fisher's z instead, which is well-behaved at these n and needs no new code.
  const z = 0.5 * Math.log((1 + r) / (1 - r)); // Fisher transform
  const se = 1 / Math.sqrt(n - 3);
  const zStat = Math.abs(z / se);
  // two-sided normal tail
  const p = 2 * (1 - normCdf(zStat));
  return { r: round3(r), p: round3(p), n };
}
function normCdf(z) {
  // Abramowitz & Stegun 7.1.26 error-function approximation (|ε| < 1.5e-7) — dependency-free.
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = 0.3989422804014327 * Math.exp((-z * z) / 2) * poly;
  return z >= 0 ? 1 - tail : tail;
}
function spearman(xs, ys) {
  const rank = (a) => {
    const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]);
    const r = new Array(a.length);
    let i = 0;
    while (i < idx.length) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1; // average rank for ties
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  return pearson(rank(xs), rank(ys));
}

if (SELFTEST) {
  // Known answers: Garwood CI for k=0 is [0, 3.6889/2λ-scale]; k=4 matches the brief's own figures.
  const [lo0, hi0] = poissonCI(0);
  const [lo4, hi4] = poissonCI(4);
  const okA = lo0 === 0 && Math.abs(hi0 - 3.6889) < 0.001; // χ²(0.975,2)/2 = -ln(0.025) exactly = 3.68888 — the textbook "λ upper ≈ 3.69 for 0 events observed"
  const okB = Math.abs(lo4 - 1.0899) < 0.001 && Math.abs(hi4 - 10.2416) < 0.001; // published k=4 Garwood bounds (Ulm 1990 / standard tables)
  const pSign = signTestPGE(11, 14); // brief's own figure: 11 of 14, p ≈ 0.03 one-sided
  const okC = Math.abs(pSign - 0.0287) < 0.01;
  console.log(`selftest: poissonCI(0)=[${lo0},${hi0.toFixed(4)}] ${okA ? 'OK' : 'FAIL'}`);
  console.log(`selftest: poissonCI(4)=[${lo4.toFixed(4)},${hi4.toFixed(4)}] ${okB ? 'OK' : 'FAIL'}`);
  console.log(`selftest: signTestPGE(11,14)=${pSign.toFixed(4)} ${okC ? 'OK' : 'FAIL'}`);

  /* ── THE VERDICT: what this falsifier may and may not claim ────────────────────────────────────── */
  let vBad = 0,
    vGood = 0;
  const vok = (name, cond, detail) => {
    console.log((cond ? '  ✓ ' : '  ✕ ') + name + (detail ? '  — ' + detail : ''));
    if (cond) vGood++;
    else vBad++;
  };
  /* The corpus's own current numbers (brief §7.1, 37-night fold). */
  const base = { qualifying: 29, favouringDeep: 18, pOneSided: 0.1325, medianRatio: 1.45, xAxisHasRange: true, commit: null };
  const noAlpha = gateVerdict(base);
  vok('PLANT · with no pre-stated alpha the run is UNKNOWN, never "survives"', noAlpha.status === 'UNKNOWN', 'got ' + noAlpha.status);
  vok('PLANT · …and the reason names the absent alpha, not the p-value', /no pre-stated criterion/.test(noAlpha.reason || '') && /no alpha and no direction/.test(noAlpha.reason || ''));
  /* A clean, strongly-significant run must ALSO be UNKNOWN — the §1 figures that looked decisive. */
  const clean = gateVerdict({ ...base, qualifying: 14, favouringDeep: 11, pOneSided: 0.0287, medianRatio: 3.61 });
  vok('PLANT · even §1’s p = 0.0287 is UNKNOWN without a stated alpha — a strong p cannot supply its own bar', clean.status === 'UNKNOWN', 'got ' + clean.status);
  /* CONTROL · given an alpha WITH a source, it decides — so UNKNOWN is about the briefs, not this code. */
  const given = gateVerdict({ ...base, alpha: { value: 0.05, source: 'test-only, not a brief' } });
  vok('CONTROL · given a sourced alpha, p = 0.1325 ≥ 0.05 ⇒ PASS (hypothesis survives)', given.status === 'PASS', 'got ' + given.status);
  const rejects = gateVerdict({ ...base, pOneSided: 0.0287, alpha: { value: 0.05, source: 'test-only, not a brief' } });
  vok('CONTROL · and p = 0.0287 < 0.05 ⇒ FAIL, with the level named in the reason', rejects.status === 'FAIL' && /alpha 0\.05/.test(rejects.reason || ''), rejects.reason || 'no reason');
  vok('CONTROL · an alpha without a SOURCE does not count as pre-stated', gateVerdict({ ...base, alpha: { value: 0.05 } }).status === 'UNKNOWN');
  /* The rider, which IS a decision the tool already makes. */
  const noRange = gateVerdict({ ...base, xAxisHasRange: false });
  vok('no usable x-axis range ⇒ NOT_APPLICABLE with checked:0 — a null there is uninterpretable', noRange.status === 'NOT_APPLICABLE' && noRange.population.checked === 0, noRange.status);
  const noNights = gateVerdict({ ...base, qualifying: 0, favouringDeep: 0, pOneSided: null, medianRatio: null });
  vok('no qualifying night ⇒ NOT_RUN, never a pass', noNights.status === 'NOT_RUN', 'got ' + noNights.status);
  /* THE RIDER CAN BE UNMEASURED. A run with no AHI record built no x-axis, which is a different
     statement from a range that was measured and read flat. */
  vok('a run that paired no night has no x-axis to judge', axisHasRange(null) === null, 'got ' + axisHasRange(null));
  vok('CONTROL · a flat axis is false and a wide one is true', axisHasRange({ min: 2, max: 3, nAbnormal: 0 }) === false && axisHasRange({ min: 1, max: 9, nAbnormal: 2 }) === true);
  const noRider = gateVerdict({ ...base, xAxisHasRange: null });
  vok('an UNMEASURED rider is UNKNOWN, never the NOT_APPLICABLE a flat range earns', noRider.status === 'UNKNOWN', 'got ' + noRider.status);
  vok('…and its reason says the rider was not measured, not that the range is flat', /rider was not measured/.test(noRider.reason || '') && !/no usable range/.test(noRider.reason || ''));
  vok('…and the sign-test numbers still travel with it', noRider.result != null && noRider.result.qualifyingNights === 29);
  const sampleV = gateVerdict({ ...base, commitReason: '--verdict-sample: a fabricated reading' });
  vok('a sample names its invocation in commitReason rather than claiming a commit', sampleV.producedBy.commit === null && /verdict-sample/.test(sampleV.producedBy.commitReason));

  /* ∅ THE DESAT CHANNEL: present and quiet, versus never read. */
  const quiet = desatChannel({ ganglior_events: [], timeseries: { spo2: { values: [95, 96, 97] } } });
  vok('a measured night with an empty event channel is a real zero', quiet.reason === null && quiet.events.length === 0);
  const noKey = desatChannel({ timeseries: { spo2: { values: [95, 96] } } });
  vok('an export with no event channel is refused, never read as zero desats', noKey.events === null && /no event channel/.test(noKey.reason));
  const noSpo2 = desatChannel({ ganglior_events: [], timeseries: { spo2: { values: [null, null] } } });
  vok('…and so is a night whose oximeter measured no sample', noSpo2.events === null && /measured no SpO2 sample/.test(noSpo2.reason));
  const withEvents = desatChannel({
    ganglior_events: [
      { impulse: 'desat_event', tMs: 10 },
      { impulse: 'other', tMs: 20 },
      { impulse: 'desat_event', tMs: null }
    ],
    timeseries: { spo2: { values: [95] } }
  });
  vok('the channel keeps only stamped desat events', withEvents.events.length === 1 && withEvents.events[0].tMs === 10);
  vok('…and reports the covered sample count it read', withEvents.coveredSamples === 1);

  vok(
    'every emitted object validates under verdict.js',
    [noAlpha, clean, given, rejects, noRange, noNights, noRider, sampleV].every((v) => Verdict.validate(v).ok)
  );

  const okV = vBad === 0;
  console.log(okV ? '✓ all ' + (3 + vGood) + ' selftests passed' : '✕ ' + vBad + ' of ' + (3 + vGood + vBad) + ' selftests failed');
  process.exit(okA && okB && okC && okV ? 0 : 1);
}
if (argv.includes('--verdict-sample')) {
  /* What `tools/verdict-adoption.mjs --check` RUNS. Representative, using the brief's own 37-night fold
     figures so a reader meets the UNKNOWN beside the numbers that produced it. Above the corpus work, so
     it answers without uploads/trio present. */
  /* THE SAMPLE CLAIMS NO CODE IDENTITY. With `gitShort()` the object was indistinguishable from a
     run that read 29 nights; the figures are the brief's, not a reading, so the commit is null and
     `commitReason` says which invocation produced it. */
  console.log(
    JSON.stringify(
      gateVerdict({
        qualifying: 29,
        favouringDeep: 18,
        pOneSided: 0.1325,
        medianRatio: 1.45,
        xAxisHasRange: true,
        commit: null,
        commitReason: "--verdict-sample: the brief's published 37-night figures, not a reading"
      })
    )
  );
  process.exit(0);
}

/* ── corpus discovery ─────────────────────────────────────────────────────── */
if (!existsSync(DIR)) {
  console.error(
    `deep-desat-falsifier: ${DIR} does not exist.\n\n  This tool reads gitignored personal recordings already folded by tools/trio-batch.mjs.\n  Point --dir at a trio output root, e.g.:\n    node tools/deep-desat-falsifier.mjs --dir uploads/trio\n`
  );
  process.exit(2);
}
/* THE WALK ADMITS EVERY DIRECTORY NAME, so the snapshot DECLARES that rule instead of taking the
   night-shaped default. Either silence misreports this root: the default `NIGHT_RE` would publish a
   population narrower than the set actually read, and a rule wider than night-shaped with no account
   of itself would count a non-night directory as a night invisibly. Declared, `admittedNonNight`
   names each one and `ruleLine` prints them beside the figures. */
const NIGHT_RULE = /^/;
const popBefore = snapshotNights(DIR, { re: NIGHT_RULE });
if (!popBefore.ok) {
  console.error(`deep-desat-falsifier: ${popBefore.reason} — ${DIR}`);
  process.exit(2);
}
const nightDirs = popBefore.nights;

const STAGES = ['REM', 'Light', 'Deep', 'Wake'];
const stageMinutes = Object.fromEntries(STAGES.map((s) => [s, 0]));
const stageDesats = Object.fromEntries(STAGES.map((s) => [s, 0]));
const allEpochs = []; // { stage, rmssd, hasDesat, minutes }
const perNight = []; // { night, deepRate, lightRate, deepMin, lightMin }
const nightDeepPct = new Map(); // night → Deep % of staged sleep (y-axis for the AHI dose-response)
let nightsRead = 0,
  nightsSkipped = 0;
const nightsReadList = [];
const skipReasons = [];

for (const night of nightDirs) {
  const ecgFile = join(DIR, night, `ECGDex_${night}.node-export.json`);
  const oxyFile = join(DIR, night, `OxyDex_${night}.node-export.json`);
  if (!existsSync(ecgFile) || !existsSync(oxyFile)) {
    nightsSkipped++;
    skipReasons.push(`${night}: missing ECGDex/OxyDex export`);
    continue;
  }
  let ecg, oxy;
  try {
    ecg = JSON.parse(readFileSync(ecgFile, 'utf8'));
    oxy = JSON.parse(readFileSync(oxyFile, 'utf8'));
  } catch (e) {
    nightsSkipped++;
    skipReasons.push(`${night}: unparseable export (${e.message})`);
    continue;
  }
  const stages = ecg.timeseries && ecg.timeseries.sleepStages;
  const epochs = ecg.timeseries && ecg.timeseries.epochs;
  const t0 = ecg.recording && ecg.recording.startEpochMs;
  if (!Array.isArray(stages) || !stages.length || t0 == null) {
    nightsSkipped++;
    skipReasons.push(`${night}: no ECGDex stage series (short/ambulatory night)`);
    continue;
  }
  const rmssdByTMin = new Map((epochs || []).map((e) => [e.tMin, e.rmssd]));
  const durSec = ecg.recording && ecg.recording.durSec;
  // build absolute [start,end) windows per epoch, bounded by the night's own duration
  const windows = stages.map((s, i) => {
    const start = t0 + s.tMin * 60000;
    const nextTMin = i + 1 < stages.length ? stages[i + 1].tMin : durSec != null ? durSec / 60 : s.tMin + 5;
    const durMin = Math.max(0.1, nextTMin - s.tMin);
    return { stage: s.stage, start, end: start + durMin * 60000, durMin, rmssd: rmssdByTMin.get(s.tMin) };
  });
  const channel = desatChannel(oxy);
  if (channel.reason) {
    nightsSkipped++;
    skipReasons.push(`${night}: ${channel.reason}`);
    continue;
  }
  const desats = channel.events;

  // map each desat onto the epoch whose window contains it (windows are time-ordered → linear scan is fine)
  const hasDesat = new Array(windows.length).fill(false);
  for (const d of desats) {
    const idx = windows.findIndex((w) => d.tMs >= w.start && d.tMs < w.end);
    if (idx >= 0) hasDesat[idx] = true;
  }
  windows.forEach((w, i) => {
    if (STAGES.includes(w.stage)) {
      stageMinutes[w.stage] += w.durMin;
      allEpochs.push({ stage: w.stage, rmssd: w.rmssd, hasDesat: hasDesat[i], durMin: w.durMin });
    }
  });
  // count desats per stage (a desat not landing in any window is dropped — cannot happen if it
  // fell inside the recording, but a trailing/leading desat just outside the staged span can)
  for (const d of desats) {
    const idx = windows.findIndex((w) => d.tMs >= w.start && d.tMs < w.end);
    if (idx >= 0 && STAGES.includes(windows[idx].stage)) stageDesats[windows[idx].stage]++;
  }

  // per-night Deep-vs-Light ratio (only nights with >=30 min of each, per the brief's own criterion)
  const deepMin = windows.filter((w) => w.stage === 'Deep').reduce((a, w) => a + w.durMin, 0);
  const lightMin = windows.filter((w) => w.stage === 'Light').reduce((a, w) => a + w.durMin, 0);
  const deepDesats = windows.reduce((a, w, i) => a + (w.stage === 'Deep' && hasDesat[i] ? 1 : 0), 0);
  const lightDesats = windows.reduce((a, w, i) => a + (w.stage === 'Light' && hasDesat[i] ? 1 : 0), 0);
  if (deepMin >= 30 && lightMin >= 30) {
    const deepRate = deepDesats / (deepMin / 60);
    const lightRate = lightDesats / (lightMin / 60);
    perNight.push({ night, deepRate, lightRate, deepMin, lightMin, ratio: lightRate > 0 ? deepRate / lightRate : deepRate > 0 ? Infinity : null });
  }
  // Deep % of this night's staged sleep — the y-axis for the AHI dose-response below. Computed for
  // EVERY read night (not just the >=30-min-of-each subset), since the dose-response question is
  // about Deep alone and does not need a Light comparison.
  const stagedMin = windows.filter((w) => STAGES.includes(w.stage)).reduce((a, w) => a + w.durMin, 0);
  if (stagedMin > 0) nightDeepPct.set(night, (100 * deepMin) / stagedMin);
  nightsRead++;
  nightsReadList.push(night);
}

/* ── report 1: per-stage rate table ──────────────────────────────────────── */
const rateTable = STAGES.map((s) => {
  const min = stageMinutes[s],
    k = stageDesats[s];
  const rate = min > 0 ? k / (min / 60) : null;
  const [lo, hi] = poissonCI(k);
  const ciLo = min > 0 ? lo / (min / 60) : null,
    ciHi = min > 0 ? hi / (min / 60) : null;
  return { stage: s, min: Math.round(min), desats: k, ratePerHour: rate != null ? +rate.toFixed(2) : null, ci95: ciLo != null ? [+ciLo.toFixed(2), +ciHi.toFixed(2)] : null };
});

/* ── report 2: per-night sign test ───────────────────────────────────────── */
const qualifying = perNight.filter((n) => n.ratio != null && isFinite(n.ratio));
const favouringDeep = qualifying.filter((n) => n.deepRate > n.lightRate).length;
const ratios = qualifying.map((n) => n.ratio);
const pSign = qualifying.length ? signTestPGE(favouringDeep, qualifying.length) : null;

/* ── report 3: the settling test (exclude desat-overlapping epochs) ─────── */
function settleRow(epochs) {
  const deep = epochs.filter((e) => e.stage === 'Deep');
  const light = epochs.filter((e) => e.stage === 'Light');
  const totalMin = epochs.reduce((a, e) => a + e.durMin, 0);
  const deepMin = deep.reduce((a, e) => a + e.durMin, 0);
  return {
    epochs: epochs.length,
    deepPctOfSleep: totalMin > 0 ? +((100 * deepMin) / totalMin).toFixed(1) : null,
    // rounded: an unrounded median (34.150000000000006) overran its padEnd column and collided
    // with the next one in the printed table — the numbers were right, the report was unreadable.
    medRmssdDeep: round1(median(deep.map((e) => e.rmssd).filter((v) => v != null))),
    medRmssdLight: round1(median(light.map((e) => e.rmssd).filter((v) => v != null)))
  };
}
const settleAll = settleRow(allEpochs);
const settleExcl = settleRow(allEpochs.filter((e) => !e.hasDesat));
const settleOnly = settleRow(allEpochs.filter((e) => e.hasDesat));
/* WHAT THE EXCLUSION REMOVED. With no desat event anywhere the filter keeps every epoch, so the
   `excl. desat-overlapping` row was byte-identical to `all` and the report read as the settling
   hypothesis surviving an exclusion that removed nothing. The count travels with the row. */
const epochsRemoved = allEpochs.length - settleExcl.epochs;
const gapAll = settleAll.medRmssdDeep != null && settleAll.medRmssdLight != null ? +(settleAll.medRmssdDeep - settleAll.medRmssdLight).toFixed(1) : null;
const gapExcl = settleExcl.medRmssdDeep != null && settleExcl.medRmssdLight != null ? +(settleExcl.medRmssdDeep - settleExcl.medRmssdLight).toFixed(1) : null;

/* ── report 4: the AHI dose-response — DEEP-STAGE-DESAT-CONFOUND §3's untestable question ────────
   §3 found r(ODI-4, Deep %) = 0.003 and read it honestly: not "the mechanism is absent" but "there
   is no dynamic range to detect it in" — ODI-4 across the trio corpus runs 0.4→5.2 with every night
   inside the normal band (<5). Device-scored residual AHI is the stronger x-axis the brief itself
   nominated. This block runs that test when --cpap supplies it, and reports the SPREAD alongside the
   correlation so a null can be told apart from an untestable null: a flat r over a 1.1→1.2 AHI range
   means nothing, a flat r over 1.1→8.0 with abnormal-band nights present means something. */
let doseResponse = null;
if (CPAP) {
  if (!existsSync(CPAP)) {
    console.error(`deep-desat-falsifier: --cpap ${CPAP} does not exist.\n  Generate it with:\n    node tools/cpap-corpus.mjs --root <SD-card>/DATALOG --out ${CPAP}\n`);
    process.exit(2);
  }
  let cpapJson;
  try {
    cpapJson = JSON.parse(readFileSync(CPAP, 'utf8'));
  } catch (e) {
    console.error(`deep-desat-falsifier: --cpap ${CPAP} is not parseable JSON (${e.message})`);
    process.exit(2);
  }
  const exportsArr = Array.isArray(cpapJson) ? cpapJson : cpapJson.exports || [];
  // cpap-corpus stamps each night's source folder as `_day` (YYYYMMDD); the trio corpus keys nights
  // as YYYY-MM-DD. Both are the SAME night-of-recording convention, so this is a format map only.
  const ahiByNight = new Map();
  for (const e of exportsArr) {
    const day = e && e._day;
    const ahi = e && e.metrics && e.metrics.residualAHI;
    if (day && /^\d{8}$/.test(String(day)) && ahi != null && isFinite(ahi)) ahiByNight.set(`${String(day).slice(0, 4)}-${String(day).slice(4, 6)}-${String(day).slice(6)}`, ahi);
  }
  const paired = [];
  for (const [night, deepPct] of nightDeepPct) {
    const ahi = ahiByNight.get(night);
    if (ahi != null) paired.push({ night, ahi, deepPct });
  }
  const xs = paired.map((p) => p.ahi),
    ys = paired.map((p) => p.deepPct);
  const spread = xs.length ? { min: round1(Math.min(...xs)), median: round1(median(xs)), max: round1(Math.max(...xs)), nAbnormal: xs.filter((v) => v >= 5).length } : null;
  doseResponse = {
    cpapNightsAvailable: ahiByNight.size,
    trioNightsPaired: paired.length,
    ahiSpread: spread,
    // Testability verdict, stated by the tool rather than left to the reader: the §3 null was
    // uninterpretable because its x had no range. Say whether THIS x does.
    xAxisHasRange: axisHasRange(spread),
    pearson: pearson(xs, ys),
    spearman: spearman(xs, ys),
    pairs: paired.map((p) => ({ night: p.night, ahi: round1(p.ahi), deepPct: round1(p.deepPct) }))
  };
}

/* A PARTIAL-LEG READ CANNOT REACH THE THREE-LEG STAMP RULE, so it owes the era of ITS OWN nights
   (row 2026-10-27-partial-leg-consumers-read-exports-with-no-recorded-code-era). §∅: the data is
   present and the PROVENANCE is absent, so the number stands and the line names what is unrecorded. */
const ERA = eraCoverage(eraOfNights(DIR, nightsReadList));

/* The population the run READ, closed after the last read rather than before the first: a night that
   arrived or left mid-run moves the figures and nothing else here would say so. The tool's own
   `nightsSkipped` is a different quantity — a night this run OFFERED and could not score — and the two
   are reported side by side because neither substitutes for the other. */
const population = populationVerdict(popBefore, snapshotNights(DIR, { re: NIGHT_RULE }), { tool: TOOL, evidence: [TOOL] });

/* THE TOOL'S OWN STATEMENT, ON THE CORPUS PATH. `gateVerdict` was reachable only from `--selftest`
   and `--verdict-sample`, so the honest UNKNOWN was published only by invocations that read no
   night, and a real run emitted one object about population MOVEMENT and none about the hypothesis.
   The rider is `null` when no `--cpap` record was supplied, because this run did not measure it. */
const gate = gateVerdict({
  qualifying: qualifying.length,
  favouringDeep,
  pOneSided: pSign != null ? +pSign.toFixed(4) : null,
  medianRatio: ratios.length ? +median(ratios).toFixed(2) : null,
  xAxisHasRange: doseResponse ? doseResponse.xAxisHasRange : null,
  commit: gitShort()
});

const result = {
  gate,
  population,
  nightsFound: nightDirs.length,
  nightsRead,
  era: ERA,
  nightsSkipped,
  skipReasons,
  rateTable,
  signTest: { nights: qualifying.length, favouringDeep, medianRatio: ratios.length ? +median(ratios).toFixed(2) : null, pOneSided: pSign != null ? +pSign.toFixed(4) : null },
  settling: { all: { ...settleAll, rmssdGap: gapAll }, excludingDesatOverlap: { ...settleExcl, rmssdGap: gapExcl, epochsRemoved }, onlyDesatOverlap: settleOnly },
  doseResponse
};

if (AS_JSON) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`\ndeep-desat-falsifier — ${DIR}`);
  console.log(`nights: ${nightsRead} read, ${nightsSkipped} skipped (of ${nightDirs.length} found)`);
  console.log(`  population: ${population.status} — ${population.population.checked} night(s) of ${population.population.eligible}${population.reason ? `\n  ${population.reason}` : ''}`);
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(eraCoverageLine(ERA));
  if (skipReasons.length) console.log(skipReasons.map((r) => '  · ' + r).join('\n'));
  console.log(`\n── per-stage desaturation rate (exact 95% CI) ──`);
  console.log('stage'.padEnd(8) + 'min'.padEnd(8) + 'desats'.padEnd(9) + 'rate/h'.padEnd(9) + '95% CI');
  for (const r of rateTable) console.log(r.stage.padEnd(8) + String(r.min).padEnd(8) + String(r.desats).padEnd(9) + String(r.ratePerHour).padEnd(9) + (r.ci95 ? `[${r.ci95[0]}, ${r.ci95[1]}]` : '—'));
  console.log(`\n── per-night Deep-vs-Light ratio (nights with ≥30 min of each) ──`);
  console.log(`${qualifying.length} qualifying nights · Deep>Light on ${favouringDeep} · median ratio ${result.signTest.medianRatio} · one-sided sign-test p=${result.signTest.pOneSided}`);
  console.log(`\n── settling test: exclude every epoch overlapping a desat ──`);
  console.log('set'.padEnd(24) + 'epochs'.padEnd(8) + 'Deep%sleep'.padEnd(12) + 'medRMSSD Deep'.padEnd(15) + 'Light'.padEnd(8) + 'gap');
  const rows = [
    ['all', settleAll, gapAll],
    ['excl. desat-overlapping', settleExcl, gapExcl],
    ['only desat-overlapping', settleOnly, settleOnly.medRmssdDeep != null && settleOnly.medRmssdLight != null ? +(settleOnly.medRmssdDeep - settleOnly.medRmssdLight).toFixed(1) : null]
  ];
  for (const [label, s, gap] of rows)
    console.log(label.padEnd(24) + String(s.epochs).padEnd(8) + String(s.deepPctOfSleep).padEnd(12) + String(s.medRmssdDeep).padEnd(15) + String(s.medRmssdLight).padEnd(8) + String(gap));
  console.log(
    epochsRemoved > 0
      ? `the exclusion removed ${epochsRemoved} epoch(s) of ${allEpochs.length}`
      : `⊘ the exclusion removed NO epoch of ${allEpochs.length}: no desat event overlapped a staged epoch, so the second row repeats the first and tests nothing`
  );
  if (doseResponse) {
    const d = doseResponse;
    console.log(`\n── AHI dose-response (device-scored residual AHI vs Deep % of sleep) ──`);
    console.log(`${d.trioNightsPaired} nights paired (of ${d.cpapNightsAvailable} CPAP nights available)`);
    if (d.ahiSpread) console.log(`AHI spread: min ${d.ahiSpread.min} · median ${d.ahiSpread.median} · max ${d.ahiSpread.max} · ${d.ahiSpread.nAbnormal} night(s) ≥5 (abnormal band)`);
    console.log(
      `x-axis has usable range: ${d.xAxisHasRange == null ? 'NOT MEASURED — no night pairs with a CPAP record' : d.xAxisHasRange ? 'YES — a null here is INTERPRETABLE' : 'NO — a null here would be untestable, not negative'}`
    );
    console.log(`Pearson  r=${d.pearson.r}  p=${d.pearson.p}  (n=${d.pearson.n})`);
    console.log(`Spearman r=${d.spearman.r}  p=${d.spearman.p}  (n=${d.spearman.n})`);
  }
  console.log('');
  console.log(`VERDICT (tepna.verdict/1): ${JSON.stringify(gate)}`);
  if (!nightsRead) console.log('\nReporting FAILURE: no night was read, so every figure above is null.');
  console.log('');
}
/* THE EXIT CODE CARRIES THE VERDICT. `process.exit(0)` was unconditional, so a run whose every
   export failed to parse printed a null table and was green — and so was a corpus with no
   qualifying night. NOT_RUN is the one status that says this run published no readable statement,
   and 2 is the code this tool already uses for a run it cannot make. */
process.exit(gate.status === 'NOT_RUN' ? 2 : 0);
