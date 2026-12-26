#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * integrator-block-precision.mjs — JOINT-UNWRAP-ATTEMPT §4's one open item
 * ------------------------------------------------------------------------------------------------
 * The brief's remaining box:
 *
 *     "Get per-block residual scatter well below ~450 ms. Estimator problem: more beats per block
 *      trades against drift within the block. `concentration` is the metric."
 *
 * §2 established the blocker is not the unwrap algorithm but the PRECISION OF THE PER-BLOCK OFFSET
 * relative to one RR: concentration rose monotonically with block length across a 3x3 sweep, which is
 * what "more beats ⇒ better offset" predicts. The named obstacle to simply lengthening blocks is that
 * the true offset DRIFTS inside a longer block, smearing the very correspondence peak being centroided.
 *
 * THE TRADE IS BREAKABLE, AND THAT IS WHAT THIS MEASURES. Within-block drift is not noise — it is a
 * known linear ramp whose slope the coarse fit already reports. Remove it from the B timebase first and
 * a long block no longer smears, so beats-per-block and within-block drift stop being opposed. Three
 * arms are measured on the same nights, same corpus, same estimator:
 *
 *   raw        `fitClockDrift(A, B)` as shipped, swept over blockMs
 *   dedrift    coarse ppm fitted once, removed from B, then the identical sweep
 *   dedrift2   the same, iterated a second time (does the first pass leave anything?)
 *
 * WHAT IS REPORTED, and why it is not `concentration` alone. Concentration is a phase statistic on the
 * wrapped residuals and answers "is there a phase to regress"; the brief's target is stated in
 * MILLISECONDS against a ~595 ms half-tooth. So the primary endpoint here is the robust SCATTER of the
 * per-block offsets about their own regression line — the quantity the ~450 ms target names — with
 * concentration reported beside it because a fit can be tight and still wrap.
 *
 * Robust scatter is the IQR-based sigma (IQR/1.349), not the sd: one badly-locked block is exactly the
 * failure mode under study and must not be allowed to set the number that decides whether unwrapping is
 * viable. §3.5 of the brief was RETRACTED once for a slip-inflated residual; this reports both the
 * robust scatter and the raw sd so the gap between them is visible rather than chosen.
 *
 * NO DETECTOR CHANGE. Everything runs through the exported `fitClockDrift` / `_wrappedSlopeFit`; the
 * only new code is the de-drift transform and the sweep bookkeeping, exercised corpus-free by
 * `--selftest` against a synthesised pair with a planted offset and a planted ppm.
 *
 * A NIGHT WITHOUT CORRESPONDENCE HAS NO PRECISION. The fit searches every block for its best offset,
 * so two unrelated beat trains still return one, and their scatter is 1 to 3 s of search noise. The
 * fit reports its own control beside it: the correspondence at a deliberately wrong alignment. A night
 * is pooled only when its correspondence clears that control by the engine's own rule. The figure over
 * every fitted night is printed on the next line, because the briefs quote that one.
 *
 * THE ARMS POOL DIFFERENT NIGHTS. A night with a high drift is at chance in `raw`, and it clears chance
 * once the drift is removed. So each de-drift arm also prints both figures over the nights that the two
 * arms pool, and only that line compares them. A night whose coarse fit is at chance has no de-drift arm:
 * its ppm is search noise.
 *
 * A FIT CAN CLEAR CHANCE AND STILL HAVE A WRONG SLOPE. The search reaches 3 s to each side, so a high drift
 * leaves it during the night. The engine refuses such a fit. The tool keeps the slope and prints the reason
 * of the engine beside it, with the reach. Each pooled cell gives the count of its refused fits.
 *
 * EXIT 0 at least one night was pooled · 2 nothing was, or an argument is refused.
 *
 * USAGE
 *   node tools/integrator-block-precision.mjs --dir <trio-dir> [--max-nights 12] [--target-ms 450]
 *        [--blocks 300,600,900,1200,1800]
 *   node tools/integrator-block-precision.mjs --selftest
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
import { rayleighP } from './circular-stats.mjs';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { median, quantile } from './ppi-match.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d;
};
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(argv, { valued: ['--dir', '--max-nights', '--target-ms', '--blocks'], boolean: ['--selftest'] }, { tool: 'integrator-block-precision' });
const SELFTEST = has('--selftest');
const DIR = opt('--dir', null);
/* PURE. The positive whole numbers of a comma list, or null when any part is not one. */
export function positiveInts(raw) {
  const parts = String(raw).split(',');
  return parts.every((p) => /^[1-9]\d*$/.test(p)) ? parts.map(Number) : null;
}
function oneOrExit(flag, d, many = false) {
  const raw = opt(flag, d);
  const v = positiveInts(raw);
  if (v && (many || v.length === 1)) return v;
  console.error(`integrator-block-precision: ${flag} takes ${many ? 'a comma list of' : 'one'} positive whole number${many ? 's' : ''}, got ${JSON.stringify(raw)}`);
  process.exit(2);
}
const [MAX_NIGHTS] = oneOrExit('--max-nights', '12');
const [TARGET_MS] = oneOrExit('--target-ms', '450'); // the brief's own bar
const BLOCKS = oneOrExit('--blocks', '300,600,900,1200,1800', true);
/* The block the coarse drift is fitted at. It is the fit's own default and is fitted on every run, so
   a `--blocks` list without it keeps its two de-drift arms. */
const COARSE_S = 300;

/* PURE. Does this fit measure an offset, or the search's best chance peak? The bar is the
   correspondence half of `fitClockDrift`'s own `confident`. Its other half refuses a walk that is not
   linear, which is a fact about drift and not about correspondence, so it does not unpool a night. */
export function clearsChance(r) {
  const c = r.medianCorrespondence;
  const chance = r.chanceCorrespondence;
  return c != null && chance != null && c >= 2 * chance && c >= 0.5;
}

/* PURE. One summary cell: the pooled figure over the nights that clear chance, with the blocks each
   sigma came from, and the same figure over every fitted night. */
export function poolCell(cells) {
  const fitted = cells.filter((c) => c && c.robust != null);
  const pooled = fitted.filter((c) => c.clears);
  const stat = (a) =>
    a.length
      ? {
          nights: a.length,
          median: median(a.map((c) => c.robust)),
          q1: quantile(
            a.map((c) => c.robust),
            0.25
          ),
          q3: quantile(
            a.map((c) => c.robust),
            0.75
          ),
          under: a.filter((c) => c.robust < TARGET_MS).length
        }
      : null;
  const ns = pooled.map((c) => c.n);
  return { offered: cells.length, fitted: stat(fitted), pooled: stat(pooled), blocks: ns.length ? { min: Math.min(...ns), max: Math.max(...ns) } : null, list: pooled };
}

/* PURE. The coarse drift to remove, or null when its fit is at chance and the ppm is search noise. */
export function coarsePpm(armCells) {
  const c = armCells && armCells[COARSE_S];
  return c && c.clears && c.ppm != null ? c.ppm : null;
}

/* The three arms of one night. `run(beats, label)` measures one arm, and each de-drift arm starts from the
   coarse fit of the arm before it. */
export function armsOf(run, beats) {
  const t0 = beats[0];
  const raw = run(beats, 'raw');
  const coarse = coarsePpm(raw);
  const once = coarse != null ? dedrift(beats, coarse, t0) : null;
  const de1 = once && run(once, 'de1');
  const second = coarsePpm(de1);
  const de2 = second != null ? run(dedrift(once, second, t0), 'de2') : null;
  return { raw, de1, de2, coarse };
}

/* PURE. The coarse drift of a night as text, with the reason of the engine when it refuses that fit. */
export function coarseText(raw) {
  const ppm = coarsePpm(raw);
  if (ppm == null) return 'coarse fit at chance or absent, so no de-drift arm';
  const c = raw[COARSE_S];
  const reach = c.maxPpm != null ? `; the search reaches ${c.maxPpm.toFixed(0)} ppm` : '';
  return `coarse ${ppm.toFixed(1).padStart(7)} ppm${c.refusedWhy ? `   the engine refuses this fit: ${c.refusedWhy}${reach}` : ''}`;
}

/* PURE. One arm beside `raw`, over the nights that both of them pool at this block. */
export function sharedPool(rows, armName, b) {
  const both = rows.filter((r) => [r.raw, r[armName]].every((o) => o && o[b] && o[b].clears && o[b].robust != null));
  return both.length ? { nights: both.length, raw: median(both.map((r) => r.raw[b].robust)), arm: median(both.map((r) => r[armName][b].robust)) } : null;
}

/* Robust sigma from the IQR. 1.349 is the IQR of a unit normal, so this reads on the same scale as an
   sd for clean data and ignores the outlying block that an sd would let dominate. */
export function robustSigma(a) {
  if (!a || a.length < 4) return null;
  return (quantile(a, 0.75) - quantile(a, 0.25)) / 1.349;
}
export function sd(a) {
  if (!a || a.length < 2) return null;
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1));
}

/* Least-squares line through (x,y); returns residuals in y units. */
export function lineResiduals(x, y) {
  const n = x.length;
  if (n < 3) return null;
  let sx = 0,
    sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / n,
    my = sy / n;
  let num = 0,
    den = 0;
  for (let i = 0; i < n; i++) {
    num += (x[i] - mx) * (y[i] - my);
    den += (x[i] - mx) * (x[i] - mx);
  }
  const slope = den === 0 ? 0 : num / den;
  const res = [];
  for (let i = 0; i < n; i++) res.push(y[i] - (my + slope * (x[i] - mx)));
  return { slope, res };
}

/* Remove a linear rate from a timebase: b'(t) = b - ppm*1e-6*(b - t0). Pure; t0 anchors the
   correction at the first beat so the transform is identity at the start and grows, matching the
   convention `hostAxis` uses (CLAUDE.md §7). */
export function dedrift(times, ppm, t0) {
  if (!ppm) return times.slice();
  const k = ppm * 1e-6;
  return times.map((t) => t - k * (t - t0));
}

/* ════════════════════════════════════════════ SELFTEST ═════════════════════════════════════════ */
function selftest() {
  let fail = 0;
  const ok = (c, m) => {
    console.log((c ? '  ok   ' : '  FAIL ') + m);
    if (!c) fail++;
  };
  ok(Math.abs(robustSigma([1, 2, 3, 4, 5, 6, 7, 8, 9]) - 4 / 1.349) < 1e-9, 'robustSigma is IQR/1.349');
  const withOutlier = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10000];
  ok(robustSigma(withOutlier) < sd(withOutlier) / 10, 'one wild block moves the sd by >10x and the robust sigma barely at all');

  const x = [],
    y = [];
  for (let i = 0; i < 20; i++) {
    x.push(i * 1000);
    y.push(500 + 0.03 * (i * 1000)); // exact line
  }
  const lr = lineResiduals(x, y);
  ok(Math.abs(lr.slope - 0.03) < 1e-9, 'lineResiduals recovers a planted slope');
  ok(Math.max(...lr.res.map(Math.abs)) < 1e-6, '…and an exact line leaves ~0 residual');

  const t0 = 1000000;
  const t = [t0, t0 + 3600000]; // one hour apart
  const d = dedrift(t, 100, t0); // 100 ppm over 3600 s = 360 ms
  ok(Math.abs(d[0] - t0) < 1e-9, 'dedrift is identity at the anchor');
  ok(Math.abs(t[1] - d[1] - 360) < 1e-6, `…and removes 360 ms over an hour at 100 ppm (got ${(t[1] - d[1]).toFixed(3)})`);
  ok(Math.abs(dedrift(t, 0, t0)[1] - t[1]) < 1e-9, 'zero ppm is a no-op');

  ok(clearsChance({ medianCorrespondence: 0.8, chanceCorrespondence: 0.3 }), 'a correspondence of twice chance clears it');
  ok(!clearsChance({ medianCorrespondence: 0.55, chanceCorrespondence: 0.3 }), '…and one under twice chance does not');
  ok(!clearsChance({ medianCorrespondence: 0.4, chanceCorrespondence: 0.1 }), '…nor one that matches under half the beats');
  ok(!clearsChance({ medianCorrespondence: 0.9, chanceCorrespondence: null }), 'a fit with no chance control does not clear it');
  const cell = poolCell([{ n: 40, robust: 18, clears: true }, { n: 47, robust: 2365, clears: false }, null]);
  ok(cell.pooled.median === 18 && cell.pooled.nights === 1 && cell.pooled.under === 1, 'the chance night leaves the pooled figure');
  ok(cell.fitted.nights === 2 && cell.fitted.median > 1000, '…and stays in the figure over every fitted night');
  ok(cell.offered === 3 && cell.blocks.min === 40 && cell.blocks.max === 40, '…and the cell carries the nights offered and the blocks pooled');
  const none = poolCell([{ n: 47, robust: 2365, clears: false }]);
  ok(none.pooled === null && none.blocks === null && none.fitted.nights === 1, 'a cell with only chance nights has no pooled figure');
  const night = (raw, de1) => ({ raw: { 1800: raw }, de1: de1 && { 1800: de1 } });
  const c = (robust, clears = true) => ({ robust, clears });
  const arms = [night(c(3), c(0)), night(c(4), c(0)), night(c(639, false), c(203)), night(c(656, false), c(767)), night(c(5), null)];
  const sh = sharedPool(arms, 'de1', 1800);
  ok(sh.nights === 2 && sh.raw === 3.5 && sh.arm === 0, 'the arms are compared over the nights that both pool');
  ok(poolCell(arms.map((r) => r.de1 && r.de1[1800])).pooled.median > sh.raw, 'CONTROL: the own pool of the arm holds the nights that raw left out');
  ok(sharedPool([night(c(639, false), c(203))], 'de1', 1800) === null, 'no shared night gives no comparison');
  ok(coarsePpm({ 300: { ppm: 60, clears: true } }) === 60 && coarsePpm({ 300: { ppm: -27.6, clears: false } }) === null, 'a coarse drift at chance is not removed');
  ok(coarsePpm({ 300: null }) === null && coarsePpm(null) === null, '...and an absent coarse fit gives none');
  ok(rayleighP(12, 1.0000000000000002) !== null, 'a perfect lock with a rounding excess keeps its p');
  const fake = (clears) => (_, label) => ({ 300: { ppm: 50, clears: clears[label] } });
  const beats = [0, 1e6];
  ok(armsOf(fake({ raw: false }), beats).de1 === null, 'a raw fit at chance starts no de-drift arm');
  const stop = armsOf(fake({ raw: true, de1: false }), beats);
  ok(stop.de1 && stop.de2 === null, '...and a first de-drift fit at chance starts no second arm');
  const seen = [];
  armsOf((b) => (seen.push(b[1]), { 300: { ppm: 100, clears: true } }), beats);
  ok(String(seen.map(Math.round)) === '1000000,999900,999800', 'each arm removes the drift that the arm before it found');

  /* THE COMMAND over four made-up nights: two low drifts, two unrelated trains, and a drift out of the search. */
  const root = mkdtempSync(join(tmpdir(), 'block-precision-'));
  try {
    let seed = 11;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647 - 0.5;
    };
    const train = () => {
      const a = [5];
      while (a.length < 20000) a.push(a[a.length - 1] + 0.95 + 0.12 * rnd() + 0.05 * Math.sin(a.length / 7));
      return a;
    };
    const night = (name, ppm) => {
      const a = train(),
        b = ppm == null ? train() : a.map((x) => x + 0.25 + x * ppm * 1e-6 + 0.01 * rnd());
      mkdirSync(join(root, name));
      const put = (node, key, tSec) => writeFileSync(join(root, name, node + '.json'), JSON.stringify({ recording: { startEpochMs: 1767308400000 }, timeseries: { [key]: { tSec } } }));
      put('ECGDex', 'rr', a);
      put('PpgDex', 'ppi', b);
    };
    night('low', 60);
    night('low2', 40);
    night('none', null);
    night('far', 350);
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--dir', root, '--blocks', '300'], { encoding: 'utf8' });
    const block = (name) => run.stdout.split(new RegExp(`^${name}  `, 'm'))[1].split(/\n\S/)[0] + '\n';
    ok(run.status === 0 && /^coarse +60\.\d ppm\n/.test(block('low')) && /dedrift2/.test(block('low')), 'a night with a low drift has its three arms and no refusal');
    ok(/^coarse fit at chance or absent, so no de-drift arm\n/.test(block('none')) && !/dedrift/.test(block('none')), 'two unrelated trains have no de-drift arm');
    ok(/the engine refuses this fit: .+; the search reaches \d+ ppm/.test(block('far')), 'a drift out of the search prints the reason of the engine and the reach');
    ok(/1 night\(s\) have no de1/.test(run.stdout), '...and the night with no de-drift arm is counted');
    const [, raw] = run.stdout.split(/^ {2}raw\n/m);
    ok(/the engine refuses the fit of 1 of these night/.test(raw.split(/^ {2}de1\n/m)[0]), '...and the pooled cell counts the refused fit');
    const [rawMs, de1Ms] = (/raw pools too: raw ([\d.]+) ms, de1 ([\d.]+) ms/.exec(run.stdout) || []).slice(1).map(Number);
    ok(rawMs !== undefined && rawMs !== de1Ms, 'the line of the shared nights compares two arms');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const gone = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--dir', join(ROOT, 'no-such-folder')], { encoding: 'utf8' });
  ok(gone.status === 2 && /cannot be read/.test(gone.stderr), 'a folder that is not there is refused with exit 2');
  ok(
    String(positiveInts('300,600')) === '300,600' && [positiveInts('abc'), positiveInts('300,'), positiveInts('0'), positiveInts('-5')].every((v) => v === null),
    'a list of positive whole numbers is read, other text is refused'
  );

  console.log(fail ? `\nselftest: ${fail} FAILURE(S)` : '\nselftest: all green');
  return fail;
}

if (SELFTEST) process.exit(selftest() ? 1 : 0);
if (!DIR) {
  console.error('need --dir <trio-dir>  (or --selftest)');
  process.exit(2);
}

/* ═══════════════════════════════════════════ CORPUS RUN ════════════════════════════════════════ */
const B = await import(join(ROOT, 'tools/build-core.js'));
const classicify = B.classicify || B.default?.classicify;
function realm(files) {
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
  for (const f of files) vm.runInContext(classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return sb;
}
const I = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'integrator-dsp.js']).IntegratorDSP;
if (!I || typeof I.fitClockDrift !== 'function') {
  console.error('IntegratorDSP.fitClockDrift unavailable');
  process.exit(2);
}

let entries;
try {
  entries = readdirSync(DIR);
} catch (e) {
  console.error(`integrator-block-precision: --dir ${DIR} cannot be read (${e.code || e.name})`);
  process.exit(2);
}
const nights = entries
  .filter((d) => {
    try {
      return statSync(join(DIR, d)).isDirectory();
    } catch {
      return false;
    }
  })
  .sort();

/* The beat times, or the reason there are none. */
function beatsOf(dir, node, key) {
  try {
    const f = readdirSync(join(DIR, dir)).find((x) => x.startsWith(node) && x.endsWith('.json'));
    if (!f) return { why: `no ${node} export` };
    const j = JSON.parse(readFileSync(join(DIR, dir, f), 'utf8'));
    const t0 = j.recording && j.recording.startEpochMs;
    const ts = j.timeseries && j.timeseries[key] && j.timeseries[key].tSec;
    if (t0 == null) return { why: `the ${node} export has no start time` };
    if (!ts) return { why: `the ${node} export has no ${key} series` };
    if (ts.length < 500) return { why: `the ${node} export has ${ts.length} beats, under 500` };
    return { beats: ts.map((s) => t0 + s * 1000) };
  } catch (e) {
    return { why: `the ${node} export cannot be read (${e.code || e.name})` };
  }
}

/* One arm: run the shipped fit at each blockMs and report the robust scatter of the per-block offsets
   about their own line, plus the wrapped-phase concentration. */
const threw = [];
function arm(A, Bt, label) {
  const out = {};
  for (const blockSec of new Set([COARSE_S, ...BLOCKS])) {
    let r = null;
    try {
      r = I.fitClockDrift(A, Bt, { blockMs: blockSec * 1000 });
    } catch (e) {
      threw.push(`${label} at ${blockSec} s: ${e.message}`);
    }
    /* `blocks` is a COUNT; the rows are `perBlock` (each { tMs, off, frac, iqr }). Reading `blocks`
       as the array yields undefined and every night silently scores n/a — checked, not assumed. */
    if (!r || !Array.isArray(r.perBlock) || r.perBlock.length < 5) {
      out[blockSec] = null;
      continue;
    }
    const x = r.perBlock.map((b) => b.tMs),
      y = r.perBlock.map((b) => b.off);
    const lr = lineResiduals(x, y);
    out[blockSec] = lr
      ? {
          n: r.perBlock.length,
          clears: clearsChance(r),
          robust: robustSigma(lr.res.slice().sort((a, b) => a - b)),
          sd: sd(lr.res),
          ppm: r.driftPpm,
          refusedWhy: r.confident ? null : r.reason || 'it gives no reason',
          maxPpm: r.maxDriftPpm != null ? r.maxDriftPpm : null,
          conc: r.wrappedConcentration != null ? r.wrappedConcentration : null,
          /* THE NULL THE CONCENTRATION LACKED (INTERDISCIPLINARY-LITERATURE §13h.1): concentration IS
             the mean resultant length, and the Rayleigh test says whether THIS value over THIS many
             blocks is distinguishable from a uniform phase. §5 of the parent brief read 0.15–0.38 as
             noise and 0.79 as lock by eye; this is that judgement with the n attached. */
          rayleighP: r.wrappedConcentration != null ? rayleighP(r.perBlock.length, r.wrappedConcentration) : null
        }
      : null;
  }
  return out;
}

console.log('JOINT-UNWRAP-ATTEMPT §4 — per-block offset precision: can the block/drift trade be broken?');
console.log(`target: robust scatter well below ${TARGET_MS} ms (half-tooth ~595 ms)   blocks(s): ${BLOCKS.join(', ')}\n`);

const rows = [];
const skipped = [];
let examined = 0;
/* The cap counts nights that were READ. Counted over directories, it was spent on the oldest ones,
   and the first six of the real root hold no pair at all. */
for (const n of nights) {
  if (rows.length >= MAX_NIGHTS) break;
  examined++;
  const ecg = beatsOf(n, 'ECGDex', 'rr');
  const ppg = beatsOf(n, 'PpgDex', 'ppi');
  if (!ecg.beats || !ppg.beats) {
    skipped.push(`${n}: ${[ecg.why, ppg.why].filter(Boolean).join(', ')}`);
    continue;
  }
  const A = ecg.beats;
  const Bt = ppg.beats;
  const { raw, de1, de2, coarse } = armsOf((beats, label) => arm(A, beats, `${n} ${label}`), Bt);
  rows.push({ n, raw, de1, de2, coarse });

  const g = (o, b) => (o && o[b] ? o[b].robust : null);
  const f = (v) => (v == null ? '   n/a' : v.toFixed(0).padStart(6));
  const atChance = (o) => {
    const bad = BLOCKS.filter((b) => o[b] && !o[b].clears);
    return bad.length ? `   at chance, not pooled: ${bad.join(', ')} s` : '';
  };
  console.log(`${n}  ${coarseText(raw)}`);
  console.log(`     raw     ${BLOCKS.map((b) => f(g(raw, b))).join(' ')}   ms robust scatter${atChance(raw)}`);
  if (de1) console.log(`     dedrift ${BLOCKS.map((b) => f(g(de1, b))).join(' ')}${atChance(de1)}`);
  if (de2) console.log(`     dedrift2${BLOCKS.map((b) => f(g(de2, b))).join(' ')}${atChance(de2)}`);
}

console.log(
  `\n${rows.length} night(s) read of ${examined} directories examined` +
    (examined < nights.length ? `; --max-nights ${MAX_NIGHTS} left ${nights.length - examined} of the ${nights.length} unexamined` : ` (every directory under the root)`)
);
for (const s of skipped) console.log(`  not read: ${s}`);
if (threw.length) console.log(`  ${threw.length} fit(s) threw, first: ${threw[0]}`);
for (const [name, from] of [
  ['de1', () => true],
  ['de2', (r) => r.de1]
]) {
  const none = rows.filter((r) => from(r) && !r[name]).length;
  if (none) console.log(`  ${none} night(s) have no ${name}: the coarse fit before it is at chance or absent`);
}
if (!rows.length) {
  console.error('\nno night scored.');
  process.exit(2);
}
console.log('');
let pooledCells = 0;
const summarise = (armName) => {
  console.log(`  ${armName}`);
  for (const b of BLOCKS) {
    const at = String(b).padStart(4);
    const cell = poolCell(rows.map((r) => (r[armName] ? r[armName][b] : null)));
    if (!cell.fitted) {
      console.log(`    ${at} s   n/a: no fit on any of ${cell.offered} night(s)`);
      continue;
    }
    const show = (s) => `${s.median.toFixed(0).padStart(5)} ms (IQR ${s.q1.toFixed(0)}–${s.q3.toFixed(0)})   ${s.under}/${s.nights} night(s) under ${TARGET_MS} ms`;
    if (cell.pooled) {
      pooledCells++;
      const c = cell.list.map((x) => x.conc).filter((x) => x != null);
      const no = cell.list.filter((x) => x.refusedWhy).length;
      const ps = cell.list.map((x) => x.rayleighP).filter((x) => x != null);
      console.log(
        `    ${at} s   robust ${show(cell.pooled)}   ${cell.blocks.min}–${cell.blocks.max} blocks per night   concentration ${c.length ? median(c).toFixed(2) : 'n/a'}` +
          (ps.length ? `   Rayleigh p<0.01 on ${ps.filter((x) => x < 0.01).length}/${ps.length}` : '') +
          (no ? `   the engine refuses the fit of ${no} of these night(s)` : '')
      );
    } else console.log(`    ${at} s   no figure: none of ${cell.fitted.nights} fitted night(s) clears chance`);
    console.log(`           every fitted night ${show(cell.fitted)}; ${cell.fitted.nights} of ${cell.offered} fitted`);
    if (armName !== 'raw') {
      const s = sharedPool(rows, armName, b);
      console.log(
        s
          ? `           on the ${s.nights} night(s) that raw pools too: raw ${s.raw.toFixed(1)} ms, ${armName} ${s.arm.toFixed(1)} ms`
          : '           no night is pooled in both raw and this arm, so nothing compares them'
      );
    }
  }
};
summarise('raw');
summarise('de1');
summarise('de2');
console.log('\n  de1 = coarse ppm removed once before blocking · de2 = removed twice');
console.log('  Compare the arms on the line of the shared nights only; their own pools hold different nights.');
console.log('  If dedrift does not beat raw there at long blocks, within-block drift was NOT the limit and');
console.log('  the residual is genuine per-block estimation noise — which would close the box with a');
console.log('  negative rather than leave it open on an untried idea.');
/* Nights were read and none of them measured an offset: that is not a completed run. */
if (!pooledCells) {
  console.error('\nno night clears chance at any block length, so there is no precision to report.');
  process.exit(2);
}
