#!/usr/bin/env node
/*
 * tools/ecg-apnea-correlate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE STANDING APNEA-CORRELATE HARNESS (ECGDEX-CARDIOPULMONARY-COUPLING §9 / -FOLLOWUPS §4).
 *
 * Correlates every candidate in ECGDex's `apnea` block against the CPAP's OWN device-scored
 * `residualAHI`, across the nights where both exist. That label is the whole reason this line of
 * work can conclude anything: every earlier attempt was scored against an OxyDex desaturation, which
 * is a delayed, threshold-gated CONSEQUENCE of apnea (DEEP-STAGE-DESAT-CONFOUND §9.6).
 *
 * WHY THIS EXISTS AS A COMMITTED TOOL. §9 published `cpcHfc` r = −0.408 and `cvhrIndex` r = −0.151
 * from a script that was not committed — the same failure §11/§12 hit, where a quoted result could
 * not be re-run without rebuilding the harness from prose. So §9's numbers are now a **CONTROL** this
 * tool reproduces on every run: if the `hfcPct` row does not come back at −0.408, the corpus moved,
 * or this harness is wrong, or the two sides cover different nights — and all three are things you
 * want to know BEFORE reading a new row. §9 computed every control over 39 paired nights, so a run
 * pairing some other number reports that instead of calling the difference drift (row
 * 2026-10-22-the-apnea-controls-are-compared-across-two-populations).
 *
 * WHY NOT A DSP CHANGE. Reads two already-emitted export sets and computes no new signal — no bundle,
 * no manifestHash. Read-only: writes nothing.
 *
 * INPUTS
 *   --dir <trio>    `uploads/trio/<night>/ECGDex_<night>.node-export.json` (tools/trio-batch.mjs output)
 *   --cpap <json>   output of `node tools/cpap-corpus.mjs --root <SD>/DATALOG --out <file>`
 *
 * WHAT POPULATION A ROW IS ABOUT. The trio root is re-tiered and re-folded between runs, so a
 * correlation that moved because a night arrived reads exactly like one that moved because a
 * candidate changed. Every run now snapshots the root before the walk and again after it, publishes
 * that comparison as a `tepna.verdict/1` under the gate `corpus-population`, and names the offered
 * nights the read could not pair (row 2026-10-21-forty-one-corpus-enumerators-report-no-population).
 *
 * USAGE
 *   node tools/ecg-apnea-correlate.mjs --cpap /tmp/cpap-exports.json [--dir uploads/trio] [--json]
 *     --selftest         known-answer checks for the correlation math (no corpus, no I/O)
 *     --verdict-sample   the population verdict alone, for `verify:verdict-adoption`
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { eraCoverage, eraCoverageLine, eraOfNights } from './fold-generation.mjs';
import { trioFoldDir } from './trio-dir.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const AS_JSON = argv.includes('--json');
const SELFTEST = argv.includes('--selftest');
const DIR = opt('--dir', trioFoldDir(ROOT, { flag: '--dir' }));
const CPAP = opt('--cpap', null);

/* ── stats ────────────────────────────────────────────────────────────────── */
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

function pearson(x, y) {
  const n = x.length;
  if (n < 3) return null;
  const mx = mean(x),
    my = mean(y);
  let sxy = 0,
    sxx = 0,
    syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx,
      dy = y[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx <= 0 || syy <= 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/* |r| = 1 up to rounding. Fisher's z is infinite there and the t statistic divides by zero, so neither
   an interval nor a p exists. The rank form reaches it on any monotone set of three nights. */
const isPerfect = (r) => 1 - r * r <= 1e-12;

/* Fisher z transform → CI. The r distribution is skewed, so a ±1.96·SE band on r itself would be
   wrong at the tails; Fisher's z is the standard fix and is what §9's published intervals used. */
function fisherCI(r, n) {
  if (r == null || n < 4 || isPerfect(r)) return null;
  const z = 0.5 * Math.log((1 + r) / (1 - r));
  const se = 1 / Math.sqrt(n - 3);
  const lo = z - 1.96 * se,
    hi = z + 1.96 * se;
  const back = (v) => (Math.exp(2 * v) - 1) / (Math.exp(2 * v) + 1);
  return { lo: back(lo), hi: back(hi) };
}

/* Two-sided p for Pearson r, from Student's t with n − 2 degrees of freedom. The closed form for a
   whole number of degrees of freedom (Abramowitz & Stegun 26.7.3 and 26.7.4) needs the angle whose
   tangent is t/√ν, and for a correlation the sine of that angle IS |r|, so no t is formed.
   This was a normal tail, which at n = 3 and r = 0.999 reads p = 0.0000 where the t answer is 0.028.
   A perfect fit has no p here: the model's answer is 0 at every n, three nights included. */
function pValue(r, n) {
  if (r == null || n < 3 || isPerfect(r)) return null;
  const nu = n - 2;
  const sin = Math.abs(r);
  const cos2 = 1 - r * r;
  let term = nu % 2 ? Math.sqrt(cos2) : 1;
  let sum = nu === 1 ? 0 : term;
  for (let k = nu % 2 ? 3 : 2; k <= nu - 2; k += 2) {
    term *= (cos2 * (k - 1)) / k;
    sum += term;
  }
  const inside = nu % 2 ? (2 / Math.PI) * (Math.asin(sin) + sin * sum) : sin * sum;
  return Math.max(0, 1 - inside);
}

const rank = (a) => {
  const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]);
  const r = new Array(a.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const mid = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k][1]] = mid;
    i = j + 1;
  }
  return r;
};
const spearman = (x, y) => pearson(rank(x), rank(y));

/* The calendar date of a CPAP day folder, or null for anything that is not eight digits. */
const dayOf = (day) => (typeof day === 'string' && /^\d{8}$/.test(day) ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}` : null);

/* ── the §9 controls and the population they were computed over ────────────────────── */
/* 🔴 A CONTROL IS A NUMBER PLUS THE NIGHTS IT WAS COMPUTED OVER. §9 computed all four published
   figures over one set: "CPC was computed on all 39 merged nights … and paired to its ResMed night"
   (`briefs/ECGDEX-CARDIOPULMONARY-COUPLING-2026-07-30-BRIEF.md` §9). The selftest PROVES that count
   rather than quoting it, because each published CI reproduces from `fisherCI(r, 39)` and from no
   other n. Without it the `vs §9` cell compared a run over 31 nights against a figure over 39 and
   called the gap drift, which is the one thing that comparison cannot distinguish (row
   2026-10-22-the-apnea-controls-are-compared-across-two-populations). */
const CONTROL_N = 39;
const CONTROL_TOL = 0.02;

/* Three-valued on purpose. An equal population earns `reproduces` or `drifted`. An unequal one earns
   neither: the same r over a different set is a different measurement, so a 0.000 delta there would
   read as agreement when nothing was compared. `null` means the candidate has no published control,
   which is not a failure to judge. */
function controlCompare(r, n, control, controlN, tol = CONTROL_TOL) {
  const cn = controlN == null ? null : controlN;
  if (control == null || r == null) return { verdict: null, delta: null, n, controlN: cn };
  if (cn == null || n !== cn) return { verdict: 'population-differs', delta: Math.abs(r - control), n, controlN: cn };
  const delta = Math.abs(r - control);
  return { verdict: delta <= tol ? 'reproduces' : 'drifted', delta, n, controlN: cn };
}

/* ── selftest ─────────────────────────────────────────────────────────────── */
if (SELFTEST) {
  let bad = 0,
    ran = 0;
  const near = (l, got, want, tol) => {
    ran++;
    const ok = got != null && Math.abs(got - want) <= tol;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${l}: got ${got}, want ${want} ±${tol}`);
  };
  const is = (l, got, want) => {
    ran++;
    const ok = got === want;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${l}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  near('pearson perfect +1', pearson([1, 2, 3, 4], [2, 4, 6, 8]), 1, 1e-12);
  near('pearson perfect −1', pearson([1, 2, 3, 4], [8, 6, 4, 2]), -1, 1e-12);
  near('pearson zero on symmetric', pearson([1, 2, 3, 4, 5], [2, 1, 3, 1, 2]), 0, 0.35);
  // spearman is rank-based → a MONOTONE-but-curved relation is 1 where pearson is not
  near('spearman 1 on a monotone curve', spearman([1, 2, 3, 4], [1, 4, 9, 16]), 1, 1e-12);
  near('pearson < 1 on that same curve', pearson([1, 2, 3, 4], [1, 4, 9, 16]), 0.984, 0.01);
  // Fisher CI must be ASYMMETRIC about r — the whole reason to use it
  const ci = fisherCI(-0.408, 39);
  near('§9 cpcHfc CI lo (published −0.641)', Math.round(ci.lo * 1000) / 1000, -0.641, 1e-9);
  near('§9 cpcHfc CI hi (published −0.106)', Math.round(ci.hi * 1000) / 1000, -0.106, 1e-9);
  near('§9 cvhrIndex CI lo (published −0.445)', Math.round(fisherCI(-0.151, 39).lo * 1000) / 1000, -0.445, 1e-9);
  /* THE CONTROL POPULATION IS PROVEN HERE, NOT QUOTED. §9's other two published intervals reproduce
     from the same n, so `CONTROL_N` is a measured property of the published table rather than a
     number read off its prose. The LFC lower bound lands 0.001 away because §9 published r rounded
     to three places, which is the only slack any of the four needs. */
  near('§9 vlfcPct CI lo (published +0.046)', Math.round(fisherCI(0.356, CONTROL_N).lo * 1000) / 1000, 0.046, 1e-9);
  near('§9 vlfcPct CI hi (published +0.604)', Math.round(fisherCI(0.356, CONTROL_N).hi * 1000) / 1000, 0.604, 1e-9);
  near('§9 lfcPct CI lo (published −0.356, r rounded)', fisherCI(-0.045, CONTROL_N).lo, -0.356, 2e-3);
  near('§9 lfcPct CI hi (published +0.274)', Math.round(fisherCI(-0.045, CONTROL_N).hi * 1000) / 1000, 0.274, 1e-9);
  /* And the n itself has to BITE: the same r at a different population must not reproduce §9's CI. */
  is("a CI at n = 31 is not §9's published interval", Math.round(fisherCI(-0.408, 31).lo * 1000) / 1000 === -0.641, false);

  /* THE COMPARISON IS THREE-VALUED (row 2026-10-22-the-apnea-controls-are-compared-across-two-populations) */
  is('equal population, inside tolerance → reproduces', controlCompare(-0.4, 39, -0.408, 39).verdict, 'reproduces');
  is('equal population, outside tolerance → drifted', controlCompare(-0.2, 39, -0.408, 39).verdict, 'drifted');
  /* THE LEG THAT IS THE WHOLE ROW: an IDENTICAL r over a different set is still not a reproduction. */
  is('identical r, 31 nights against 39 → population-differs', controlCompare(-0.408, 31, -0.408, 39).verdict, 'population-differs');
  near('and that case still reports its delta', controlCompare(-0.408, 31, -0.408, 39).delta, 0, 1e-12);
  is('one night short is already a different population', controlCompare(-0.408, 38, -0.408, 39).verdict, 'population-differs');
  is('a control with no population cannot be judged', controlCompare(-0.408, 39, -0.408, null).verdict, 'population-differs');
  /* CONTROL ON THE CONTROL: a candidate with no published figure is not an unjudged control. */
  is('no published control → no verdict', controlCompare(-0.408, 39, null, null).verdict, null);
  is('no computed r → no verdict', controlCompare(null, 39, -0.408, 39).verdict, null);
  /* The bound is inclusive, and it is read off a delta the float grid holds exactly. ✕ Measured:
     `|-0.428 - -0.408|` is 0.020000000000000018, so a decimal pair AT the tolerance can land either
     side of it. No published control sits near the edge, so the edge is pinned here and never read
     off two three-place figures. */
  is('a delta exactly at the tolerance reproduces', controlCompare(0.02, 39, 0, 39).verdict, 'reproduces');
  is('just past the tolerance is drift', controlCompare(0.0201, 39, 0, 39).verdict, 'drifted');

  /* THE TAIL IS STUDENT'S, NOT THE NORMAL. Reference values: scipy.stats.t.sf, both parities of n. */
  near('p at n = 3, r = 0.999', pValue(0.999, 3), 0.028472, 1e-6);
  near('p at n = 4, r = 0.95 is 1 − |r|', pValue(0.95, 4), 0.05, 1e-12);
  near('p at n = 5, r = 0.9', pValue(0.9, 5), 0.037386, 1e-6);
  near('p at n = 39, r = −0.408', pValue(-0.408, 39), 0.0099275, 1e-6);
  near('p at n = 40, r = 0.3', pValue(0.3, 40), 0.0600018, 1e-6);
  near('p at r = 0 is 1', pValue(0, 12), 1, 1e-12);
  /* A PERFECT FIT CARRIES NO p AND NO INTERVAL, in both directions and at a rounded 1. */
  is('r = +1 has no p', pValue(1, 5), null);
  is('r = −1 has no p', pValue(-1, 5), null);
  is('r = +1 has no interval', fisherCI(1, 5), null);
  is('r = −1 has no interval', fisherCI(-1, 5), null);
  is('r one rounding step from 1 is the same case', pValue(1 - 2 ** -53, 5), null);
  is('a strong fit that is not perfect keeps its p', pValue(0.9999, 5) > 0, true);
  is('a day folder is a date', dayOf('20260610'), '2026-06-10');
  is('a numeric day is not read', dayOf(20260610), null);
  is('a dashed day is not read', dayOf('2026-06-10'), null);
  console.log(bad ? `\n${bad} FAILED of ${ran}` : `\nall ${ran} selftests passed`);
  process.exit(bad ? 1 : 0);
}

/* ── the population statement ─────────────────────────────────────────────── */
/* A planted pair of snapshots, printed ALONE because `verify:verdict-adoption` parses stdout as
   JSON. The sample population MOVED on purpose: a sample showing only the stable case would not
   show the reader the one shape they have to act on. */
const snapshotOf = (nights) => ({
  ok: true,
  root: '/corpus/trio',
  reason: null,
  n: nights.length,
  nights,
  digest: null,
  maxCtimeMs: null,
  at: '2026-10-22T00:00:00Z',
  rule: '/^\\d{4}-\\d{2}-\\d{2}$/',
  ruleIsDefault: true,
  rejectedNightShaped: [],
  admittedNonNight: []
});
if (argv.includes('--verdict-sample')) {
  console.log(
    JSON.stringify(
      populationVerdict(snapshotOf(['2026-06-10', '2026-06-11', '2026-06-12']), snapshotOf(['2026-06-10', '2026-06-11']), {
        commit: null,
        at: '2026-10-22T00:00:00Z',
        tool: 'tools/ecg-apnea-correlate.mjs',
        evidence: ['tools/ecg-apnea-correlate.mjs']
      }),
      null,
      2
    )
  );
  process.exit(0);
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    /* not a checkout → commit null, and the verdict's own commitReason is then the true one */
    return null;
  }
}

/* ── corpus ───────────────────────────────────────────────────────────────── */
if (!CPAP || !existsSync(CPAP)) {
  console.error(`ecg-apnea-correlate: --cpap <exports.json> is required and must exist.\n  Generate it with:\n    node tools/cpap-corpus.mjs --root <SD-card>/DATALOG --out /tmp/cpap-exports.json\n`);
  process.exit(2);
}
if (!existsSync(DIR)) {
  console.error(`ecg-apnea-correlate: ${DIR} does not exist (run tools/trio-batch.mjs first).\n`);
  process.exit(2);
}

// device-scored residual AHI per night. cpap-corpus stamps the source day folder as `_day` (YYYYMMDD).
const cpapRaw = JSON.parse(readFileSync(CPAP, 'utf8'));
const cpapNights = Array.isArray(cpapRaw) ? cpapRaw : cpapRaw.nights || cpapRaw.exports || [];
const ahiByDate = new Map();
let cpapUndated = 0;
let cpapUnscored = 0;
for (const n of cpapNights) {
  const day = n._day || (n.recording && n.recording._day);
  const m = n.metrics || {};
  const ahi = m.residualAHI != null ? m.residualAHI : n.residualAHI;
  const date = dayOf(day);
  if (date === null) cpapUndated++;
  else if (typeof ahi !== 'number' || !Number.isFinite(ahi)) cpapUnscored++;
  else ahiByDate.set(date, ahi);
}

/* Candidates. `hfcPct` and `cvhrIndex` are CONTROLS with published values (§9); the rest are the
   open questions. Everything in the apnea block that carries a number is included on purpose —
   testing only the favourite is how a fishing expedition looks respectable. */
const CANDIDATES = [
  { key: 'cpc.hfcPct', of: (a) => a.cpc && a.cpc.hfcPct, control: -0.408, controlN: CONTROL_N },
  { key: 'cpc.lfcPct', of: (a) => a.cpc && a.cpc.lfcPct, control: -0.045, controlN: CONTROL_N },
  { key: 'cpc.vlfcPct', of: (a) => a.cpc && a.cpc.vlfcPct, control: 0.356, controlN: CONTROL_N },
  { key: 'cvhrIndex', of: (a) => a.cvhrIndex, control: -0.151, controlN: CONTROL_N },
  { key: 'cvhrEvents', of: (a) => a.cvhrEvents },
  { key: 'surgeEscalationPct', of: (a) => a.surgeEscalationPct }
];

/* THE OFFER, UNDER THE DEFAULT NIGHT RULE. `trio-batch.mjs` writes `YYYY-MM-DD` folders, so the
   default rule is the one this tool wants and it declares none of its own. A directory the rule
   refuses could only have been dropped one line below by the ECGDex-export test anyway, so the
   scored set does not move — measured on the real root, where the rule and the hand walk offered
   the same nights. */
const snap = snapshotNights(DIR);
/* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. Reading 147 exports takes long
   enough for a commit to land in this worktree, and Node loaded this module at the start. */
const commit = gitCommit();
const paired = [];
const skipped = [];
for (const night of snap.nights) {
  const f = join(DIR, night, `ECGDex_${night}.node-export.json`);
  if (!existsSync(f)) {
    skipped.push(`${night}: no ECGDex export`);
    continue;
  }
  if (!ahiByDate.has(night)) {
    skipped.push(`${night}: no paired CPAP night`);
    continue;
  }
  let j;
  try {
    j = JSON.parse(readFileSync(f, 'utf8'));
  } catch (e) {
    skipped.push(`${night}: unparseable (${e.message})`);
    continue;
  }
  if (!j.apnea) {
    skipped.push(`${night}: no apnea block (short/ambulatory, or folded before the rich export)`);
    continue;
  }
  paired.push({ night, ahi: ahiByDate.get(night), apnea: j.apnea });
}

const rows = CANDIDATES.map((c) => {
  const xs = [],
    ys = [];
  for (const p of paired) {
    const v = c.of(p.apnea);
    if (v == null || !isFinite(v)) continue;
    xs.push(v);
    ys.push(p.ahi);
  }
  const r = pearson(xs, ys);
  return {
    key: c.key,
    n: xs.length,
    r,
    ci: fisherCI(r, xs.length),
    p: pValue(r, xs.length),
    rho: spearman(xs, ys),
    /* ∅ ABSENCE IS NULL, on BOTH halves of the control: a candidate with no published figure reads
       `null` for the figure and `null` for its population, never an absent key. */
    control: c.control == null ? null : c.control,
    controlN: c.controlN == null ? null : c.controlN,
    controlCheck: controlCompare(r, xs.length, c.control, c.controlN)
  };
});

/* THE SET MAY HAVE MOVED WHILE THIS RAN, and the closing walk is what says so. Without it a
   correlation that moved because the corpus gained a night is indistinguishable from one that moved
   because a candidate changed. */
const population = populationVerdict(snap, snapshotNights(DIR), {
  commit,
  tool: 'tools/ecg-apnea-correlate.mjs',
  evidence: ['tools/ecg-apnea-correlate.mjs', 'tools/corpus-scope.mjs']
});

/* A PARTIAL-LEG READ CANNOT REACH THE THREE-LEG STAMP RULE, so it owes the era of ITS OWN nights
   (row 2026-10-27-partial-leg-consumers-read-exports-with-no-recorded-code-era). §∅: the data is
   present and the PROVENANCE is absent, so the number stands and the line names what is unrecorded. */
const ERA = eraCoverage(
  eraOfNights(
    DIR,
    paired.map((x) => x.night),
    { cwd: ROOT, commit }
  )
);

/* THE OTHER HALF OF THE POPULATION. The verdict above is about MOVEMENT — what arrived or left
   while the run read. It says nothing about the offered nights this run could not pair, and a count
   of them names nothing to chase, so the removals go out by name with the reason each one carries.
   The cap keeps a 147-night root readable; the `--json` form carries every one. */
function printPopulation() {
  console.log(
    `\n  population: ${population.status} — ${population.population.checked} offered night(s) the run can report over, of ${population.population.eligible} it saw${population.reason ? ` · ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`  the read paired ${paired.length} of the ${snap.n} offered under ${DIR}${snap.ok ? '' : ` · ${snap.reason}`}`);
  console.log(`  the CPAP export offered ${cpapNights.length} night(s): ${ahiByDate.size} scored date(s), ${cpapUndated} with no readable day, ${cpapUnscored} with no residual AHI`);
  console.log(`  ${eraCoverageLine(ERA)}`);
  if (skipped.length) console.log(`  it removed ${skipped.length}, by name: ${skipped.slice(0, 8).join(' · ')}${skipped.length > 8 ? ` · … (+${skipped.length - 8})` : ''}`);
}

const computed = rows.filter((r) => r.r != null).length;
const perfect = rows.filter((r) => r.r != null && isPerfect(r.r));

if (AS_JSON) {
  console.log(
    JSON.stringify(
      {
        dir: DIR,
        cpap: CPAP,
        nights: paired.length,
        cpapNights: { offered: cpapNights.length, used: ahiByDate.size, undated: cpapUndated, unscored: cpapUnscored },
        skipped,
        rows,
        corpusPopulation: population,
        era: ERA
      },
      null,
      2
    )
  );
  /* A RUN THAT COMPUTED NOTHING IS NOT A SUCCESSFUL RUN, and the exit code is the only thing an
     unattended caller reads. 2 keeps a refusal distinct from a computed row. Nights can pair and
     still give no coefficient: fewer than three, or a column that never varies. */
  process.exit(computed ? 0 : 2);
}

const f3 = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(3));
if (!paired.length) {
  /* `Math.min(...[])` is `Infinity`, so the heading below used to publish `AHI Infinity–-Infinity`
     over an empty set and exit 0 — a range printed about nothing examined
     (row 2026-10-22-the-apnea-correlate-empty-run-publishes-an-infinite-ahi-range). */
  printPopulation();
  console.error(`\necg-apnea-correlate: not one of the ${snap.n} offered night(s) paired with a device-scored CPAP night, so no correlation was computed.`);
  console.log(JSON.stringify(population, null, 2));
  process.exit(2);
}
console.log(`\necg-apnea-correlate — ${paired.length} paired night(s), AHI ${Math.min(...paired.map((p) => p.ahi)).toFixed(1)}–${Math.max(...paired.map((p) => p.ahi)).toFixed(1)}`);
printPopulation();
console.log('\n  predictor'.padEnd(24) + 'n'.padEnd(5) + 'Pearson r'.padEnd(12) + '95% CI'.padEnd(22) + 'p'.padEnd(9) + 'Spearman'.padEnd(11) + 'vs §9');
for (const row of rows) {
  const ci = row.ci ? `[${f3(row.ci.lo)}, ${f3(row.ci.hi)}]` : '—';
  /* THE CELL NAMES BOTH POPULATIONS WHENEVER IT CANNOT JUDGE. A bare ✕ read as drift on every run
     where this corpus and §9 cover different nights, and that is the row's whole defect. */
  const cc = row.controlCheck || { verdict: null };
  let ctl = '';
  if (cc.verdict === 'reproduces') ctl = `✓ ${row.control} over ${row.controlN}`;
  else if (cc.verdict === 'drifted') ctl = `✕ drifted (was ${row.control} over ${row.controlN})`;
  else if (cc.verdict === 'population-differs') ctl = `? ${row.control} over ${row.controlN} night(s), this run ${row.n}`;
  console.log(`  ${row.key}`.padEnd(24) + String(row.n).padEnd(5) + f3(row.r).padEnd(12) + ci.padEnd(22) + (row.p == null ? '—' : row.p.toFixed(3)).padEnd(9) + f3(row.rho).padEnd(11) + ctl);
}
/* A READER MUST NOT HAVE TO COUNT THE `?` CELLS. The table says what each control did; this line
   says how many of them this run could judge at all, which is the number a drifted-control alarm
   would otherwise be read off. */
const controlRows = rows.filter((r) => r.control != null);
const judgedRows = controlRows.filter((r) => r.controlCheck.verdict === 'reproduces' || r.controlCheck.verdict === 'drifted');
const spans = [...new Set(controlRows.map((r) => r.n))].sort((a, b) => a - b);
console.log(
  `\n  §9 controls judged: ${judgedRows.length} of ${controlRows.length}` +
    (judgedRows.length < controlRows.length
      ? ` — §9 published over ${CONTROL_N} paired night(s) and these rows span ${spans.join(', ')}, so a delta there mixes drift with a different denominator`
      : '')
);
/* Bonferroni over the candidates actually tested — stated, not left for the reader to apply, because
   an unadjusted p on the best of six rows is exactly how a null result gets published as a finding. */
const k = computed;
if (!k) {
  console.error(`\necg-apnea-correlate: ${paired.length} night(s) paired and no predictor gave a coefficient (fewer than three values, or a column that never varies).`);
  console.log(JSON.stringify(population, null, 2));
  process.exit(2);
}
console.log(`\n  Bonferroni over ${k} predictors: α = ${(0.05 / k).toFixed(4)}`);
for (const row of perfect) console.log(`    ${row.key} is a perfect fit over ${row.n} night(s): no p and no interval exist, so it is not tested`);
for (const row of rows) {
  if (row.p != null && row.p < 0.05 / k) console.log(`    ${row.key} SURVIVES (p = ${row.p.toFixed(4)})`);
}
console.log('');
console.log(JSON.stringify(population, null, 2));
