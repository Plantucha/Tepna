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
 * not be re-run without rebuilding the harness from prose. So §9's numbers are now a **CONTROL**: a run
 * over 39 nights says if each figure comes back. §9 computed every control over 39 paired nights. A run
 * over another number says `population-differs`, and it does not call the difference drift (row
 * 2026-10-22-the-apnea-controls-are-compared-across-two-populations).
 *
 * WHY NOT A DSP CHANGE. Reads two already-emitted export sets and computes no new signal — no bundle,
 * no manifestHash. It writes no file, and only the self-test makes a temp folder.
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
 * WHICH NIGHTS A RUN READS. Only the nights of the `--nights` file, one YYYY-MM-DD on each line. A
 * run without that file refuses, because the root grows and "all nights" is another set each week.
 *
 * THE SMALLEST COUNT IS 38 (`MIN_NIGHTS`, owner 2026-12-27). One night of the 39 of §9 has no fold: its
 * sampling rates disagree. Below 38 the run refuses, before it prints a coefficient.
 * 🔴 A RUN OVER 38 NIGHTS GIVES r FOR THOSE 38 NIGHTS ONLY. It cannot say if the figures of §9 come back,
 * so no control passes and no control fails. `CONTROL_N` stays 39, because it is a fact of the old table.
 * Each listed night must pair. One that does not is a refusal with its name, not a smaller n.
 *
 * USAGE
 *   node tools/ecg-apnea-correlate.mjs --nights <list.txt> --cpap /tmp/cpap-exports.json [--dir uploads/trio] [--json]
 *     --count            opens no night and no CPAP export: prints the folder and the counts of names
 *     --selftest         known-answer checks, and runs of this file on a made-up root in the temp folder
 *     --verdict-sample   the population verdict alone, for `verify:verdict-adoption`
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { eraCoverage, eraCoverageLine, eraOfNights } from './fold-generation.mjs';
import { trioFoldDir } from './trio-dir.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const argv = process.argv.slice(2);
const ARGV_SPEC = { valued: ['--dir', '--cpap', '--nights'], boolean: ['--count', '--json', '--selftest', '--verdict-sample'] };
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'ecg-apnea-correlate' });
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const AS_JSON = argv.includes('--json');
const SELFTEST = argv.includes('--selftest');
/* The self-test reads no folder, so a wrong variable in the shell must not stop it. */
const DIR = SELFTEST ? null : opt('--dir', trioFoldDir(ROOT, { flag: '--dir' }));
const CPAP = opt('--cpap', null);
const NIGHTS = opt('--nights', null);
const COUNT_ONLY = argv.includes('--count');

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
/* The smallest count that a run may use. It is not the population of §9: see the head of this file. */
const MIN_NIGHTS = 38;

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

/* ── which nights, and is that enough ─────────────────────────────────────────────── */
/* A real calendar day. `Date.UTC` rolls 2026-02-30 into March, so the round trip is the test. */
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).getTime() > 0 && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/* The list a run is about. A line that is no date, or a date given twice, refuses the whole list: a
   dropped line would change the population without a word. `#` starts a comment. */
function parseNightList(text) {
  const nights = [];
  for (const [i, line] of String(text).split(/\r?\n/).entries()) {
    const t = line.replace(/#.*$/, '').trim();
    if (!t) continue;
    if (!isDay(t)) return { nights: null, reason: `line ${i + 1} is not a date YYYY-MM-DD` };
    if (nights.includes(t)) return { nights: null, reason: `line ${i + 1} gives ${t} a second time` };
    nights.push(t);
  }
  return nights.length ? { nights, reason: null } : { nights: null, reason: 'the list names no night' };
}

/* From names alone: which listed nights have a fold. `hasFold` asks if the file exists. */
function planNights(offered, list, hasFold) {
  const here = new Set(offered);
  const ready = list.filter((n) => here.has(n) && hasFold(n));
  return { ready, missing: list.filter((n) => !ready.includes(n)) };
}

/* The refusal, or null when the run may go on. A lost night is named before the count is judged. */
function refusalOf(have, lost, min = MIN_NIGHTS) {
  if (lost.length) return `${lost.length} listed night(s) cannot be used: ${lost.join(' · ')}`;
  if (have < min) return `${have} night(s), and the smallest count that can answer is ${min}`;
  return null;
}

/* Device-scored residual AHI by date. Two different scores for one date give no score: neither one is
   known to be the right one. The same score twice is one score. */
function scoresByDate(cpapNights) {
  const byDate = new Map();
  const conflicts = new Set();
  let undated = 0;
  let unscored = 0;
  for (const n of cpapNights) {
    const day = n._day || (n.recording && n.recording._day);
    const m = n.metrics || {};
    const ahi = m.residualAHI != null ? m.residualAHI : n.residualAHI;
    const date = dayOf(day);
    if (date === null) undated++;
    else if (typeof ahi !== 'number' || !Number.isFinite(ahi)) unscored++;
    else if (byDate.has(date) && byDate.get(date) !== ahi) conflicts.add(date);
    else byDate.set(date, ahi);
  }
  for (const d of conflicts) byDate.delete(d);
  return { byDate, undated, unscored, conflicts: [...conflicts].sort() };
}

/* `readFold(night)` gives the parsed export or throws. Every listed night ends in one of two lists. */
function pairNights(nights, byDate, readFold) {
  const paired = [];
  const skipped = [];
  for (const night of nights) {
    if (!byDate.has(night)) {
      skipped.push(`${night}: no paired CPAP night`);
      continue;
    }
    let j;
    try {
      j = readFold(night);
    } catch (e) {
      skipped.push(`${night}: unparseable (${e.message})`);
      continue;
    }
    if (!j || !j.apnea) {
      skipped.push(`${night}: no apnea block (short/ambulatory, or folded before the rich export)`);
      continue;
    }
    paired.push({ night, ahi: byDate.get(night), apnea: j.apnea });
  }
  return { paired, skipped };
}

/* One candidate over the paired nights. A value that is absent leaves the row, and n says so. */
function rowOf(c, paired) {
  const xs = [],
    ys = [];
  for (const p of paired) {
    const v = c.of(p.apnea);
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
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
}

/* A RUN THAT COMPUTED NOTHING IS NOT A SUCCESSFUL RUN, and the exit code is the only thing an
   unattended caller reads. 2 keeps a refusal distinct from a computed row. Nights can pair and still
   give no coefficient: a column that never varies, or one that is absent on each night. */
const exitOfRows = (rows) => (rows.some((r) => r.r != null) ? 0 : 2);

/* START THE TOOL ITSELF on a made-up root in the temp folder. A leg over a helper stays green when nobody
   calls the helper, so these legs read the exit code AND the words of a child. `--dir` is always the
   made-up root, so a lost guard never reaches a real night. */
function withOwnRuns(use) {
  const root = mkdtempSync(join(tmpdir(), 'apnea-correlate-selftest-'));
  const put = (name, text) => {
    writeFileSync(join(root, name), text);
    return join(root, name);
  };
  try {
    const nights = Array.from({ length: CONTROL_N }, (_, i) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10));
    /* SIX FIELDS, SIX DIFFERENT ANSWERS. The score of night i is i/10, a straight line, and a parabola about
       the middle night has no correlation with it. So `mix(r)` correlates with the score at exactly r. */
    const unit = (a) => {
      const m = mean(a);
      const len = Math.sqrt(a.reduce((t, v) => t + (v - m) ** 2, 0));
      return a.map((v) => (v - m) / len);
    };
    const line = unit(nights.map((_, i) => i));
    const bow = unit(nights.map((_, i) => (i - (CONTROL_N - 1) / 2) ** 2));
    const mix = (r) => line.map((v, i) => 50 + 10 * (r * v + Math.sqrt(1 - r * r) * bow[i]));
    const [hfc, lfc, vlfc, index, surge] = [-0.408, -0.045, 0.356, -0.151, 0.25].map(mix);
    const foldFor = (i) => ({ apnea: { cpc: { hfcPct: hfc[i], lfcPct: lfc[i], vlfcPct: vlfc[i] }, cvhrIndex: index[i], cvhrEvents: i ** 4, surgeEscalationPct: surge[i] } });
    const last = nights.length - 1;
    const rootOf = (name, textFor) => {
      for (const [i, n] of nights.entries()) {
        mkdirSync(join(root, name, n), { recursive: true });
        put(join(name, n, `ECGDex_${n}.node-export.json`), textFor(i));
      }
      return join(root, name);
    };
    const trio = rootOf('trio', (i) => JSON.stringify(foldFor(i)));
    const scores = nights.map((n, i) => ({ _day: n.replace(/-/g, ''), metrics: { residualAHI: i / 10 } }));
    const flat = scores.map((x) => ({ ...x, metrics: { residualAHI: 1 } }));
    use(
      (...args) => {
        /* `--dir` is read at its first place, so a root that a leg names goes in front of the usual one. */
        const got = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args, '--dir', trio], { encoding: 'utf8', timeout: 60000 });
        return { code: got.status, err: got.stderr, out: got.stdout };
      },
      {
        /* one fold that is no JSON, so a run that opens it says so */
        badFold: rootOf('bad', (i) => (i === last ? 'not JSON' : JSON.stringify(foldFor(i)))),
        /* one column that never varies, so five predictors are tested and not six */
        fiveOnly: rootOf('five', (i) => JSON.stringify({ apnea: { ...foldFor(i).apnea, surgeEscalationPct: 5 } })),
        all: put('all.txt', nights.join('\n')),
        least: put('least.txt', nights.slice(1).join('\n')),
        short: put('short.txt', nights.slice(2).join('\n')),
        scores: put('scores.json', JSON.stringify(scores)),
        oneLost: put('lost.json', JSON.stringify(scores.slice(1))),
        flat: put('flat.json', JSON.stringify(flat))
      }
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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

  /* THE LIST */
  const L = (t) => parseNightList(t);
  is('a list with a comment and a blank line', JSON.stringify(L('2026-06-10 # first\n\n2026-06-11\r\n').nights), '["2026-06-10","2026-06-11"]');
  is('a line that is no date refuses the list', L('2026-06-10\n20260611').reason, 'line 2 is not a date YYYY-MM-DD');
  is('a day that does not exist refuses the list', L('2026-02-30').reason, 'line 1 is not a date YYYY-MM-DD');
  is('a date given twice refuses the list', L('2026-06-10\n2026-06-10').reason, 'line 2 gives 2026-06-10 a second time');
  is('an empty list is a refusal', L('# none\n').reason, 'the list names no night');
  /* THE PLAN: a night is ready only when the root offers it AND its fold exists. */
  const plan = planNights(['2026-06-10', '2026-06-11', '2026-06-13'], ['2026-06-10', '2026-06-11', '2026-06-12'], (n) => n !== '2026-06-11');
  is('ready nights: offered, listed and folded', plan.ready.join(), '2026-06-10');
  is('each other listed night is missing by name', plan.missing.join(), '2026-06-11,2026-06-12');
  /* THE FLOOR */
  is('38 nights may run', refusalOf(38, []), null);
  is('37 nights may not', refusalOf(37, []), '37 night(s), and the smallest count that can answer is 38');
  is('a lost night refuses at any count', refusalOf(60, ['2026-06-12']), '1 listed night(s) cannot be used: 2026-06-12');
  /* THE SCORES */
  const sc = scoresByDate([
    { _day: '20260610', metrics: { residualAHI: 0 } },
    { recording: { _day: '20260611' }, residualAHI: 2 },
    { _day: '20260612', metrics: { residualAHI: null } },
    { _day: null, metrics: { residualAHI: 3 } },
    { _day: '20260613', metrics: { residualAHI: 1 } },
    { _day: '20260613', metrics: { residualAHI: 4 } },
    { _day: '20260614', metrics: { residualAHI: 5 } },
    { _day: '20260614', metrics: { residualAHI: 5 } }
  ]);
  is('a score of 0 is a score', sc.byDate.get('2026-06-10'), 0);
  is('the older place of the day and the score is read', sc.byDate.get('2026-06-11'), 2);
  is('an absent score is counted and gives no entry', `${sc.unscored} ${sc.byDate.has('2026-06-12')}`, '1 false');
  is('a night with no day is counted', sc.undated, 1);
  is('two different scores for one date give no score', `${sc.conflicts.join()} ${sc.byDate.has('2026-06-13')}`, '2026-06-13 false');
  is('the same score twice is one score', sc.byDate.get('2026-06-14'), 5);
  /* THE PAIRING */
  const folds = { '2026-06-10': { apnea: { cvhrIndex: 1 } }, '2026-06-11': {}, '2026-06-14': null };
  const pr = pairNights(['2026-06-10', '2026-06-11', '2026-06-12', '2026-06-14'], sc.byDate, (n) => {
    if (folds[n] === null) throw new Error('bad text');
    return folds[n];
  });
  is('a night pairs with the score of its own date', JSON.stringify(pr.paired), '[{"night":"2026-06-10","ahi":0,"apnea":{"cvhrIndex":1}}]');
  is('each other night goes out with its reason', pr.skipped.map((t) => t.replace(/ \(.*/, '')).join('|'), '2026-06-11: no apnea block|2026-06-12: no paired CPAP night|2026-06-14: unparseable');
  /* THE ROW: 39 made-up nights on a line, and one more with an absent value. */
  const made = Array.from({ length: 39 }, (_, i) => ({ ahi: i, apnea: { v: 100 - i, w: 7 } }));
  const cand = (k, extra) => ({ key: k, of: (a) => a[k], ...extra });
  const full = rowOf(cand('v', { control: -1, controlN: 39 }), made);
  near('a falling line gives r = −1', full.r, -1, 1e-12);
  is('and its control is judged at the same n', full.controlCheck.verdict, 'reproduces');
  const gap = rowOf(cand('v', { control: -1, controlN: 39 }), [...made.slice(1), { ahi: 0, apnea: { v: null } }]);
  is('an absent value leaves the row, and it is not a 0', `${gap.n} ${gap.r.toFixed(3)} ${gap.controlCheck.verdict}`, '38 -1.000 population-differs');
  is('text is not a value', rowOf(cand('v'), [{ ahi: 1, apnea: { v: '5' } }]).n, 0);
  const flat = rowOf(cand('w'), made);
  is('a column that never varies has no r', flat.r, null);
  is('no published figure reads null, twice', `${flat.control} ${flat.controlN}`, 'null null');
  is('one coefficient is a run', exitOfRows([flat, full]), 0);
  is('no coefficient exits 2', exitOfRows([flat]), 2);
  is('no row exits 2', exitOfRows([]), 2);
  /* THE CALL SITES. Each refusal must also print no coefficient. */
  withOwnRuns((run, f) => {
    const no = (label, r, words) => is(label, `${r.code} ${r.err.includes(words)} ${r.out === ''}`, '2 true true');
    no('the tool itself refuses an unknown flag', run('--nope'), 'unknown flag --nope');
    no('a run with no list refuses', run('--cpap', f.scores), '--nights <list.txt> is required');
    no('a run with no CPAP export refuses', run('--nights', f.all), '--cpap <exports.json> is required');
    no('a list of 37 refuses', run('--nights', f.short, '--cpap', f.scores), 'smallest count that can answer is 38');
    no('a listed night with no score refuses by name', run('--nights', f.all, '--cpap', f.oneLost), '2020-01-01: no paired CPAP night');
    no('--count with no list is no pass', run('--count'), 'a run would refuse: --nights is required');
    no('--count on 37 is no pass', run('--count', '--nights', f.short), 'a run would refuse: 37 night(s)');
    is('a short list refuses before the CPAP export is read', run('--nights', f.short, '--cpap', f.scores).err.includes('CPAP night(s) offered'), false);
    const count = run('--count', '--nights', f.all);
    is(
      '--count on 39 passes and prints the folder counts',
      `${count.code} ${/39 night folder\(s\) offered, 39 listed, 39 of those with an ECGDex export · smallest count that can answer: 38/.test(count.err)} ${count.out === ''}`,
      '0 true true'
    );
    const good = run('--nights', f.all, '--cpap', f.scores, '--json');
    is('39 nights run, and stdout is one JSON object', `${good.code} ${good.code === 0 ? JSON.parse(good.out).rows.find((x) => x.key === 'cvhrIndex').n : null}`, '0 39');
    /* THE LOST SCORE IS FOUND BEFORE THE FIRST FOLD OPENS: the bad fold is there and nobody met it. */
    const lost = run('--dir', f.badFold, '--nights', f.all, '--cpap', f.oneLost);
    is(
      'a lost score refuses before a fold opens',
      `${lost.code} ${lost.err.includes('1 listed night(s) cannot be used: 2020-01-01: no paired CPAP night')} ${lost.err.includes('unparseable')}`,
      '2 true false'
    );
    no('a fold that cannot be read refuses by name', run('--dir', f.badFold, '--nights', f.all, '--cpap', f.scores), '2020-02-08: unparseable');
    /* EACH ROW, AGAINST ANSWERS THAT THIS FILE DID NOT COMPUTE. r is by construction, rho and p are from
       scipy.stats, and the figures of §9 are typed here a second time on purpose. */
    const WANT_JSON = [
      'cpc.hfcPct 39 -0.408 -0.308 0.0099 -0.408 39 reproduces',
      'cpc.lfcPct 39 -0.045 -0.038 0.7856 -0.045 39 reproduces',
      'cpc.vlfcPct 39 0.356 0.246 0.0261 0.356 39 reproduces',
      'cvhrIndex 39 -0.151 -0.112 0.3588 -0.151 39 reproduces',
      'cvhrEvents 39 0.863 1.000 0.0000 null null null',
      'surgeEscalationPct 39 0.250 0.181 0.1248 null null null'
    ].join('\n');
    const WANT_TABLE = [
      'cpc.hfcPct | 39 | -0.408 | [-0.641, -0.106] | 0.010 | -0.308 | ✓ -0.408 over 39',
      'cpc.lfcPct | 39 | -0.045 | [-0.355, +0.274] | 0.786 | -0.038 | ✓ -0.045 over 39',
      'cpc.vlfcPct | 39 | +0.356 | [+0.046, +0.604] | 0.026 | +0.246 | ✓ 0.356 over 39',
      'cvhrIndex | 39 | -0.151 | [-0.445, +0.173] | 0.359 | -0.112 | ✓ -0.151 over 39',
      'cvhrEvents | 39 | +0.863 | [+0.753, +0.926] | 0.000 | +1.000',
      'surgeEscalationPct | 39 | +0.250 | [-0.071, +0.524] | 0.125 | +0.181'
    ].join('\n');
    const told = good.code === 0 ? JSON.parse(good.out) : { rows: [], corpusPopulation: { producedBy: {} } };
    is(
      'each row of the JSON: r, rho, p, the figure of §9 and its verdict',
      told.rows.map((x) => [x.key, x.n, x.r.toFixed(3), x.rho.toFixed(3), x.p.toFixed(4), x.control, x.controlN, x.controlCheck.verdict].map(String).join(' ')).join('\n'),
      WANT_JSON
    );
    const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' });
    is('the verdict names the commit of this checkout', told.corpusPopulation.producedBy.commit, head.status === 0 ? head.stdout.trim() : null);
    const table = run('--nights', f.all, '--cpap', f.scores);
    is('a table run exits 0', table.code, 0);
    const linesOf = (t, re) =>
      t
        .split('\n')
        .filter((x) => re.test(x))
        .map((x) => x.trim().replace(/ {2,}/g, ' | '))
        .join('\n');
    is('each row of the table', linesOf(table.out, /^ {2}(cpc\.|cvhr|surge)/), WANT_TABLE);
    /* 38 NIGHTS RUN, AND THEY JUDGE NO CONTROL. The night with no score is the one the list leaves out. */
    const least = run('--nights', f.least, '--cpap', f.oneLost, '--json');
    const rows38 = least.code === 0 ? JSON.parse(least.out).rows : [];
    is(
      '38 nights: each control has another population',
      rows38.map((x) => `${x.n} ${x.controlN} ${x.controlCheck.verdict}`).join('|'),
      `${Array(4).fill('38 39 population-differs').join('|')}|38 null null|38 null null`
    );
    const table38 = run('--nights', f.least, '--cpap', f.oneLost).out;
    is(
      '38 nights: the table says that no control is judged',
      linesOf(table38, /controls judged/),
      '§9 controls judged: 0 of 4 — §9 published over 39 paired night(s) and these rows span 38, so a delta there mixes drift with a different denominator'
    );
    is(
      '38 nights: the cell of a control names both counts',
      linesOf(table38, /^ {2}cpc\.hfcPct/)
        .split(' | ')
        .pop(),
      '? -0.408 over 39 night(s), this run 38'
    );
    is('the heads of the columns', linesOf(table.out, /^ {2}predictor/), 'predictor | n | Pearson r | 95% CI | p | Spearman | vs §9');
    is('the count of judged controls', linesOf(table.out, /controls judged/), '§9 controls judged: 4 of 4');
    /* hfcPct has p = 0.0099: under 0.05 and over 0.05 / 6, so a limit that is not divided lets it through. */
    is('the limit is divided by six, and one predictor passes it', linesOf(table.out, /Bonferroni|SURVIVES/), 'Bonferroni over 6 predictors: α = 0.0083\ncvhrEvents SURVIVES (p = 0.0000)');
    is(
      'a column with no coefficient is not counted in the limit',
      linesOf(run('--dir', f.fiveOnly, '--nights', f.all, '--cpap', f.scores).out, /Bonferroni/),
      'Bonferroni over 5 predictors: α = 0.0100'
    );
    is('no coefficient exits 2, as a table', run('--nights', f.all, '--cpap', f.flat).code, 2);
    is('no coefficient exits 2, as JSON', run('--nights', f.all, '--cpap', f.flat, '--json').code, 2);
  });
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
const refuse = (why) => {
  console.error(`ecg-apnea-correlate: REFUSED — ${why}`);
  process.exit(2);
};
if (!existsSync(DIR)) refuse(`${DIR} does not exist (run tools/trio-batch.mjs first)`);
const foldOf = (night) => join(DIR, night, `ECGDex_${night}.node-export.json`);

/* THE OFFER, UNDER THE DEFAULT NIGHT RULE. `trio-batch.mjs` writes `YYYY-MM-DD` folders, so the
   default rule is the one this tool wants and it declares none of its own. This walk reads names. */
const snap = snapshotNights(DIR);
let list = null;
if (NIGHTS) {
  if (!existsSync(NIGHTS)) refuse(`--nights ${NIGHTS} does not exist`);
  const got = parseNightList(readFileSync(NIGHTS, 'utf8'));
  if (!got.nights) refuse(`--nights ${NIGHTS}: ${got.reason}`);
  list = got.nights;
}
const plan = planNights(snap.nights, list || snap.nights, (n) => existsSync(foldOf(n)));
/* On stderr, so `--json` keeps one object on stdout. */
console.error(
  `input: ${DIR} — ${snap.n} night folder(s) offered${snap.ok ? '' : ` (${snap.reason})`}, ${list ? `${list.length} listed, ${plan.ready.length} of those` : `no list, ${plan.ready.length}`} with an ECGDex export · smallest count that can answer: ${MIN_NIGHTS}`
);
if (COUNT_ONLY) {
  const no = refusalOf(plan.ready.length, list ? plan.missing : []);
  console.error(list ? (no ? `a run would refuse: ${no}` : 'the names allow a run; the CPAP side is not examined') : 'a run would refuse: --nights is required');
  process.exit(list && !no ? 0 : 2);
}
if (!list) refuse('--nights <list.txt> is required: a run names its nights');
if (!CPAP || !existsSync(CPAP)) {
  refuse(`--cpap <exports.json> is required and must exist.\n  Generate it with:\n    node tools/cpap-corpus.mjs --root <SD-card>/DATALOG --out /tmp/cpap-exports.json`);
}
const early = refusalOf(plan.ready.length, plan.missing);
if (early) refuse(early);

// device-scored residual AHI per night. cpap-corpus stamps the source day folder as `_day` (YYYYMMDD).
let cpapRaw = null;
try {
  cpapRaw = JSON.parse(readFileSync(CPAP, 'utf8'));
} catch (e) {
  refuse(`--cpap ${CPAP} cannot be read as JSON (${e.message})`);
}
const cpapNights = Array.isArray(cpapRaw) ? cpapRaw : (cpapRaw && (cpapRaw.nights || cpapRaw.exports)) || [];
const { byDate: ahiByDate, undated: cpapUndated, unscored: cpapUnscored, conflicts: cpapConflicts } = scoresByDate(cpapNights);
console.error(`input: ${CPAP} — ${cpapNights.length} CPAP night(s) offered, ${ahiByDate.size} scored date(s)`);

/* A LOST SCORE IS KNOWN HERE, so it refuses here: no fold is open yet, and the run is not spent. */
const unpaired = refusalOf(
  plan.ready.length,
  plan.ready.filter((n) => !ahiByDate.has(n)).map((n) => `${n}: no paired CPAP night`)
);
if (unpaired) refuse(unpaired);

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

/* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. Reading 147 exports takes long
   enough for a commit to land in this worktree, and Node loaded this module at the start. */
const commit = gitCommit();
const { paired, skipped } = pairNights(plan.ready, ahiByDate, (n) => JSON.parse(readFileSync(foldOf(n), 'utf8')));
/* The last reading of the floor. The names and the scores were enough, and an apnea block can
   still be absent. No coefficient exists yet, so a refusal here shows no result. */
const late = refusalOf(paired.length, skipped);
if (late) refuse(late);

const rows = CANDIDATES.map((c) => rowOf(c, paired));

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
   while the run read. A listed night that did not pair has refused the run by name before this. */
function printPopulation() {
  console.log(
    `\n  population: ${population.status} — ${population.population.checked} offered night(s) the run can report over, of ${population.population.eligible} it saw${population.reason ? ` · ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`  the read paired ${paired.length} of the ${snap.n} offered under ${DIR}${snap.ok ? '' : ` · ${snap.reason}`}`);
  console.log(
    `  the CPAP export offered ${cpapNights.length} night(s): ${ahiByDate.size} scored date(s), ${cpapUndated} with no readable day, ${cpapUnscored} with no residual AHI, ${cpapConflicts.length} with two different scores`
  );
  console.log(`  ${eraCoverageLine(ERA)}`);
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
        cpapNights: { offered: cpapNights.length, used: ahiByDate.size, undated: cpapUndated, unscored: cpapUnscored, conflicts: cpapConflicts },
        listed: list.length,
        rows,
        corpusPopulation: population,
        era: ERA
      },
      null,
      2
    )
  );
  process.exit(exitOfRows(rows));
}

const f3 = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(3));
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
if (exitOfRows(rows) !== 0) {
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
