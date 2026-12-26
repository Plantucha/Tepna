#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * cgm-variability-check.mjs — does GlucoDex's variability family actually need a ROBUST scale?
 * ----------------------------------------------------------------------------
 * `TCH-FUSED-ROBUST-HAT-FOLLOWUPS` §5 / Do 4 carries a transfer hypothesis: RMSSD/SDNN/CV/MAGE are
 * all variance-family estimators with breakdown point 0, so the artifact fix built for the
 * three-cornered hat should transfer to GlucoDex — "compression lows inflate CV/SD/MAGE".
 *
 * It is a HYPOTHESIS, marked "principle-transfer" in that brief, and it had never been measured.
 * This tool measures it, because a robust estimator swapped in on principle is a compute-path change
 * to `validated`-tier headline KPIs bought with no evidence.
 *
 * ── THE TEST ────────────────────────────────────────────────────────────────────────────────────
 *
 * A breakdown-point-0 estimator is only WRONG when the data has a tail for it to break on. The
 * discriminator is `SD / MADn` (MADn = 1.4826 · median|x − median|, the Gaussian-consistent robust
 * scale): it is 1.00 on a clean Gaussian and rises with tail mass. If it sits at ~1, a robust swap
 * moves nothing and the hypothesis does not apply to this signal — which is a real answer, not a
 * failure to find one.
 *
 * The ratio does not know the SIDE of the tail, and the hypothesis is about LOWS. A tail of meals drives
 * it up as well. So the tool also gives each side its own ratio about the median, on the same MADn and
 * scaled to 1.00 on a clean Gaussian. When SD / MADn reaches 1.2, at least one side does too.
 *
 * A `LOW` or `HIGH` cell is a reading with a side and no value. It takes its rank in the median and in
 * MADn. The scale counts it at the lowest or the highest number of the file, so with such cells the ratio
 * is a LOWER BOUND: "at least 1.2" stays true, and "under 1.2" is not decided.
 *
 * The tool ALSO splits the day, because a nocturnal artifact can shift the LEVEL without adding
 * VARIANCE, and those two land on completely different metric families: level → mean/GMI/TIR/TBR/LBGI
 * (the validated-tier headline numbers), variance → SD/CV/MAGE. Reporting only the variance answer
 * would have said "no problem here" while leaving the actual exposure unnamed.
 *
 * ── WHAT IT WILL NOT DO ─────────────────────────────────────────────────────────────────────────
 *
 * It does not LABEL compression lows. Without reference glucose that is unfalsifiable from the trace
 * alone, and this suite does not upgrade an inference to a finding by naming it confidently. It
 * reports the nocturnal enrichment and says what would be needed to call it.
 *
 * VERDICT  the last line is one `tepna.verdict/1`. PASS: SD / MADn is under 1.2. FAIL: a heavy tail is
 * present, and `result.tailSide` names its side. UNKNOWN: the file does not decide it. NOT_RUN: the file
 * could not be read. The exit code comes from `verdict-exit.mjs`.
 *
 * USAGE  node tools/cgm-variability-check.mjs [--csv <cgm csv>]     (`--csv -` reads stdin)
 *        node tools/cgm-variability-check.mjs --selftest
 *        node tools/cgm-variability-check.mjs --verdict-sample   # the verdict alone, over a planted file
 * ════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exitFor } from './verdict-exit.mjs';

const R = new URL('..', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const Verdict = require(R + 'verdict.js');
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

/* The tool runs on planted exports through its own command line, because all of it is the main block. */
if (argv.includes('--selftest')) {
  let pass = 0,
    fail = 0;
  const ok = (n, c, d) => {
    c ? pass++ : fail++;
    console.log(`  ${c ? '✓' : '✗'} ${n}${c || !d ? '' : '  — ' + d}`);
  };
  const row = (day, h, min, g) => `2026-05-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}+00:00,${g}`;
  const drive = (hours, extra = []) => {
    const L = ['time,glucose'];
    for (let d = 1; d <= 4; d++) for (const h of hours) for (const m of [0, 15, 30, 45]) L.push(row(d, h, m, 60 + ((h * 7 + m + d * 5) % 90)));
    return spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--csv', '-'], { input: L.concat(extra).join('\n'), encoding: 'utf8' });
  };
  const all = [...Array(24).keys()];
  const full = drive(all);
  ok('CONTROL · a full export gives a number for the enrichment', full.status === 0 && /enrichment: \d+\.\d+x/.test(full.stdout), full.stdout.slice(-300) + full.stderr);
  const dayOnly = drive(all.filter((h) => h >= 6));
  ok('509 · no overnight reading gives no enrichment, never 0.00x', /enrichment: n\/a .*no overnight reading/.test(dayOnly.stdout), dayOnly.stdout.slice(-300));
  ok('509 · …and the verdict does not read one', /There is no nocturnal enrichment to read/.test(dayOnly.stdout) && !/If a nocturnal/.test(dayOnly.stdout));
  const one = drive(
    all.filter((h) => h >= 6),
    [row(2, 3, 0, 80)]
  );
  ok('509 · one reading has no CV, never 0', /overnight 00-06 +1 +80\.0 +n\/a /.test(one.stdout), one.stdout.slice(0, 900));
  const bad = drive(all, [row(5, 1, 0, ''), row(5, 2, 0, 'ERR'), 'not a time,90']);
  ok('509 · a row with no glucose and a row with no time are counted apart', /\(1 row\(s\) with no readable time, 2 with no glucose\)/.test(bad.stdout), bad.stdout.slice(0, 200));
  ok('509 · too few readings exits 2', drive([1]).status === 2);

  /* Residue 2026-12-26 · five cases that got a wrong or incomplete answer. Every file here is planted. */
  const plant = (f) => {
    const L = ['time,glucose'];
    for (let d = 1; d <= 4; d++)
      for (const h of all)
        for (const m of [0, 15, 30, 45]) {
          const g = f(h, m, d);
          if (g != null) L.push(row(d, h, m, g));
        }
    const p = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--csv', '-'], { input: L.join('\n'), encoding: 'utf8' });
    let v = null;
    try {
      v = JSON.parse(p.stdout.trim().split('\n').pop());
    } catch {}
    return { p, v, r: (v && v.result) || {} };
  };
  const level = (h, m, d) => 84 + ((h * 7 + m + d * 5) % 13);
  const flat = plant(level);
  ok('CONTROL · a level file is a PASS, exit 0', flat.p.status === 0 && flat.v?.status === 'PASS' && flat.r.tailSide === null, flat.p.stdout.slice(-400));
  const cens = plant((h, m, d) => (h === 2 || h === 3 ? 'LOW' : level(h, m, d)));
  ok('V1 · 32 LOW cells of 96 overnight are 33.3 % under both limits', /overnight 00-06 +96 .* 33\.3 +33\.3/.test(cens.p.stdout), cens.p.stdout.slice(0, 1500));
  ok('V1 · …and they are readings, not cells with no glucose', cens.r.low === 32 && cens.v?.population.excluded === 0);
  ok('V1 · …and a ratio under 1.2 with LOW cells is not decided', cens.v?.status === 'UNKNOWN' && cens.p.status === 2, JSON.stringify(cens.v));
  const half = plant((h, m, d) => (h < 13 ? 'LOW' : level(h, m, d)));
  ok('V1 · …and a median inside the LOW cells is null, never a number', half.v?.status === 'UNKNOWN' && half.r.sdOverMadn === null && half.r.medianMgdl === null, JSON.stringify(half.v));
  const highCell = plant((h, m, d) => (h === 13 ? 'HIGH' : level(h, m, d)));
  ok('V1 · a HIGH cell is a reading that is not low', highCell.r.high === 16 && highCell.r.daytimeLowPct === 0 && highCell.r.overnightLowPct === 0);
  const meals = plant((h, m, d) => (h === 8 || h === 13 || h === 19 ? 120 + m + d * 2 : level(h, m, d)));
  ok('V2 · a tail of meals is a heavy tail on the high side', meals.v?.status === 'FAIL' && meals.r.tailSide === 'high' && meals.p.status === 1, JSON.stringify(meals.v));
  ok('V2 · …and the text does not tie it to compression lows', /high side only/.test(meals.p.stdout) && !/a robust scale is worth costing/.test(meals.p.stdout));
  const lows = plant((h, m, d) => (h === 2 || h === 3 ? 45 + ((m + d) % 7) : level(h, m, d)));
  ok('V2 · a tail of lows is on the low side, and the robust scale is worth costing', lows.r.tailSide === 'low' && /a robust scale is worth costing/.test(lows.p.stdout), JSON.stringify(lows.v));
  const two = plant((h, m, d) => (h === 2 || h === 3 ? 45 : h === 8 || h === 13 ? 140 : level(h, m, d)));
  ok('V2 · two tails name both sides', two.r.tailSide === 'both', JSON.stringify(two.v));
  const mmol = plant((h, m, d) => (level(h, m, d) / 18.018).toFixed(1));
  ok('V3 · a level file in mmol/L is not 100 % low', mmol.r.unit === 'mmol/L' && mmol.r.overnightLowPct === 0 && mmol.r.daytimeLowPct === 0, JSON.stringify(mmol.v));
  const edge = plant((h, m, d) => (h === 14 ? 3.9 : h === 15 ? 3.89 : (level(h, m, d) / 18.018).toFixed(1)));
  ok('V3 · …and 3.9 mmol/L is not under the limit, and 3.89 is', Math.abs(edge.r.daytimeLowPct - (100 * 16) / 288) < 0.06, JSON.stringify(edge.r));
  const pooled = plant((h, m, d) => (h >= 6 && h < 12 ? (d === 1 && h === 6 && m === 0 ? 60 : null) : level(h, m, d)));
  ok('V4 · the daytime figure pools the readings: 1 low in 193', /vs daytime 0\.5 %/.test(pooled.p.stdout) && Math.abs(pooled.r.daytimeLowPct - 100 / 193) < 0.06, pooled.p.stdout.slice(-900));
  const short = plant((h, m, d) => (d === 1 && h < 5 ? level(h, m, d) : null));
  ok('V5 · a file with too few readings is a NOT_RUN with a reason', short.v?.status === 'NOT_RUN' && !!short.v.reason && short.p.status === 2, short.p.stdout + short.p.stderr);
  ok(
    'V5 · each planted file ends with one valid verdict',
    [flat, cens, half, highCell, meals, lows, two, mmol, edge, pooled, short].every((x) => x.v && Verdict.validate(x.v).ok)
  );
  console.log(fail ? `\n✗ ${fail} failed, ${pass} passed` : `\n✓ all ${pass} selftests passed`);
  process.exit(fail ? 1 : 0);
}

const SAMPLE = argv.includes('--verdict-sample');
const CSV = opt('--csv', R + 'uploads/lingo-glucose-data-2026-MAY-23.csv');
const say = (t) => {
  if (!SAMPLE) console.log(t);
};

/* The limit is the one this tool always had. It is stated here, before any file is read. */
const TAIL_MAX = 1.2;
const commit = (() => {
  const g = spawnSync('git', ['-C', R, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  return g.status === 0 ? g.stdout.trim() : null;
})();
function publish(status, population, result, reason) {
  const v = Verdict.make({
    gate: 'cgm-variability-robust-scale',
    status,
    scope: 'internal',
    population,
    criterion: { name: 'sdOverMadn', threshold: TAIL_MAX, unit: 'ratio', direction: 'lte' },
    result,
    evidence: ['tools/cgm-variability-check.mjs', 'glucodex-dsp.js'],
    reason,
    producedBy: { tool: 'tools/cgm-variability-check.mjs', commit, ...(commit ? {} : { commitReason: 'git gave no commit for this tree' }) },
    at: new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error('cgm-variability-check: invalid verdict: ' + JSON.stringify(chk));
  console.log(SAMPLE ? JSON.stringify(v, null, 2) : JSON.stringify(v));
}
/** The file could not be judged. The reason goes to the reader and into the verdict. */
function refuse(why, eligible) {
  console.error(why);
  publish('NOT_RUN', { checked: 0, eligible, excluded: eligible }, null, why);
  process.exit(exitFor('NOT_RUN', { couldNotLook: true }));
}

if (!SAMPLE && CSV !== '-' && !fs.existsSync(CSV)) refuse('no CGM csv at the given path (the real Lingo export is gitignored: pass --csv <path>)', 0);

/* ── READ THROUGH THE SHIPPED PARSER ────────────────────────────────────────────────────────────
   `GLUDSP.parseCSV` finds the columns, reads the stamps by the Clock Contract, tells mmol/L from mg/dL,
   and keeps each `Low` and `High` cell with its side. A second reader in this file did none of the last
   three. The limits under which a reading is low come from the same module, for the unit of the file. */
const ctx = { console, Math, Date, JSON, isFinite, isNaN, parseFloat, parseInt, Number, String, Array, Object, RegExp, Error, Map, Set, Symbol };
ctx.globalThis = ctx;
ctx.window = ctx;
ctx.self = ctx;
vm.createContext(ctx);
const DexBuild = require(R + 'tools/build-core.js');
for (const f of ['kernel-constants.js', 'glucodex-dsp.js']) vm.runInContext(DexBuild.classicify(fs.readFileSync(R + f, 'utf8'), f), ctx, { filename: f });
const GLU = ctx.GLUDSP;

/** A level planted file for `--verdict-sample`: two days, one reading each 15 minutes. */
const sampleText = () =>
  ['time,glucose', ...Array.from({ length: 192 }, (_, i) => `${new Date(Date.UTC(2026, 4, 1) + i * 900000).toISOString().slice(0, 16)}+00:00,${84 + ((i * 7) % 13)}`)].join('\n');
const text = SAMPLE ? sampleText() : fs.readFileSync(CSV === '-' ? 0 : CSV, 'utf8');
const dataLines = Math.max(0, text.split(/\r?\n/).filter((l) => l.trim()).length - 1);
let parsed;
try {
  parsed = GLU.parseCSV(text);
} catch (e) {
  refuse(`the GlucoDex parser refused the file: ${e.message}`, dataLines);
}
const hourOf = (tMs) => new Date(tMs).getUTCHours();
/* `g` is null on a LOW or HIGH cell, and `side` says which. A stated 0 names no reading. */
const nums = parsed.tMs.map((tMs, i) => ({ tMs, h: hourOf(tMs), g: parsed.vMgdl[i], side: null })).filter((r) => GLU._isReading(r.g));
const cens = parsed.censored.map((c) => ({ tMs: c.tMs, h: hourOf(c.tMs), g: null, side: c.side }));
const rows = nums.concat(cens).sort((a, b) => a.tMs - b.tMs);
const unparsed = parsed.rowsDropped.stamp + parsed.rowsDropped.dayOrder;
const noGlucose = dataLines - rows.length - unparsed;
if (rows.length < 100) refuse(`only ${rows.length} readings parsed (${unparsed} with no readable time, ${noGlucose} with no glucose) — not enough to judge`, dataLines);
const nLow = cens.filter((r) => r.side === 'low').length,
  nHigh = cens.length - nLow;
const CUT = GLU.cutsFor(parsed.unit);

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const std = (a) => {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1));
};
const med = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  const k = s.length >> 1;
  const v = s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
  return isFinite(v) ? v : null; // the middle rank is a LOW or HIGH cell, which has no value
};
const madn = (a) => {
  const m = med(a);
  const d = m == null ? null : med(a.map((x) => Math.abs(x - m)));
  return d == null ? null : 1.4826 * d;
};

const vals = nums.map((r) => r.g);
/* For a rank, a LOW cell lies under every number and a HIGH cell over every number. For a scale, each
   sits at the end of the numbers: its true value is further out, so the scale is a lower bound. */
const ranked = rows.map((r) => (r.side ? (r.side === 'low' ? -Infinity : Infinity) : r.g));
const gMin = vals.reduce((a, b) => Math.min(a, b), Infinity),
  gMax = vals.reduce((a, b) => Math.max(a, b), -Infinity);
const bounded = rows.map((r) => (r.side ? (r.side === 'low' ? gMin : gMax) : r.g));
const spanD = (rows[rows.length - 1].tMs - rows[0].tMs) / 86400000;
say(`CGM variability — ${rows.length} readings over ${spanD.toFixed(1)} d  (${unparsed} row(s) with no readable time, ${noGlucose} with no glucose)`);
say(`  unit ${parsed.unit}${parsed.unit === 'mmol/L' ? ', shown here in mg/dL' : ''} · ${nLow} LOW and ${nHigh} HIGH cell(s), which have a side and no value\n`);

const M = mean(vals),
  S = std(vals),
  Mr = med(ranked),
  Sr = madn(ranked);
const ratio = Sr > 0 ? std(bounded) / Sr : null;
/* The part of the spread on one side of the median, doubled, so that a symmetric file gives the ratio on each side. */
const sideRatio = (f) => (ratio == null ? null : Math.sqrt((2 * bounded.filter(f).reduce((a, x) => a + (x - Mr) * (x - Mr), 0)) / (bounded.length - 1)) / Sr);
const lowRatio = sideRatio((x) => x < Mr),
  highRatio = sideRatio((x) => x > Mr);
const atLeast = cens.length ? 'at least ' : '';
const f2 = (v, d = 2) => (v == null ? 'n/a' : v.toFixed(d));
const notDefined = Sr === 0 ? 'more than half of the readings share one value, so MADn is 0' : 'a middle rank falls on a LOW or HIGH cell, which has no value';
say('── does the variance family need a ROBUST scale? ──');
say(`  classical   mean ${M.toFixed(1)}  SD ${S.toFixed(2)}  CV ${((100 * S) / M).toFixed(1)} %${cens.length ? `   (over the ${vals.length} readings with a number)` : ''}`);
say(`  robust      med  ${f2(Mr, 1)}  MADn ${f2(Sr)}  CV ${Mr == null || Sr == null ? 'n/a' : ((100 * Sr) / Mr).toFixed(1) + ' %'}`);
say(`  SD / MADn = ${ratio == null ? `not defined (${notDefined})` : atLeast + ratio.toFixed(3)}   (1.00 on a clean Gaussian; a heavy tail drives it up)`);
if (ratio != null) {
  say(`  by side     low ${nLow ? 'at least ' : ''}${lowRatio.toFixed(2)}   high ${nHigh ? 'at least ' : ''}${highRatio.toFixed(2)}   (each 1.00 on a clean Gaussian)`);
  if (!cens.length) say(`  ⇒ swapping to a robust scale would move CV by ${Math.abs((100 * S) / M - (100 * Sr) / Mr).toFixed(2)} percentage points.`);
}

/* ── the level/variance split ───────────────────────────────────────────────────────────────────
   Dayparts mirror GlucoDex's own `daypart` windows so the two are directly comparable. */
const parts = [
  ['overnight 00-06', (h) => h >= 0 && h < 6],
  ['morning   06-12', (h) => h >= 6 && h < 12],
  ['afternoon 12-18', (h) => h >= 12 && h < 18],
  ['evening   18-24', (h) => h >= 18 && h < 24]
];
const isLow = (r, cut) => (r.side ? r.side === 'low' : r.g < cut); // the app counts a LOW cell under both limits
const lowPct = (list, cut) => (list.length ? (100 * list.filter((r) => isLow(r, cut)).length) / list.length : null);
const lim = parsed.unit === 'mmol/L' ? ['<3.9%', '<3.0%'] : [' <70%', ' <54%'];
say('\n── level vs variance, by daypart (a nocturnal artifact can move one without the other) ──');
say(`  window            n     mean    CV%   ${lim[0]}   ${lim[1]}   LOW  HIGH`);
for (const [name, f] of parts) {
  const all = rows.filter((r) => f(r.h));
  if (!all.length) continue;
  const v = all.filter((r) => !r.side).map((r) => r.g);
  const m = v.length ? mean(v) : null;
  const count = (side) => String(all.filter((r) => r.side === side).length).padStart(4);
  say(
    `  ${name}  ${String(all.length).padStart(5)}  ${f2(m, 1).padStart(6)}  ${(v.length < 2 ? 'n/a' : ((100 * std(v)) / m).toFixed(1)).padStart(5)}   ${lowPct(all, CUT.low).toFixed(1).padStart(5)}   ${lowPct(all, CUT.vlow).toFixed(1).padStart(5)}  ${count('low')}  ${count('high')}`
  );
}
/* ∅ A part of the day with no reading has no share. It read as 0 %, a measured absence of lows.
   The daytime share POOLS its readings. The mean of three part shares let one reading outweigh 192. */
const night = lowPct(
  rows.filter((r) => r.h < 6),
  CUT.low
);
const dayTbr = lowPct(
  rows.filter((r) => r.h >= 6),
  CUT.low
);
const pctOr = (v, what) => (v == null ? `n/a, no ${what} reading` : v.toFixed(1) + ' %');
say(`\n  nocturnal low enrichment: ${night != null && dayTbr > 0 ? (night / dayTbr).toFixed(2) + 'x' : 'n/a'}  (overnight ${pctOr(night, 'overnight')} vs daytime ${pctOr(dayTbr, 'daytime')})`);

say('\n── verdict ──');
let status, reason, tailSide;
if (ratio == null) {
  status = 'UNKNOWN';
  tailSide = null;
  reason = `SD/MADn is not defined: ${notDefined}`;
  say(`  SD/MADn is not defined: ${notDefined}.`);
  say('  This file does not say whether a robust scale is worth costing.');
} else if (ratio < TAIL_MAX && cens.length) {
  status = 'UNKNOWN';
  tailSide = null;
  reason = `SD/MADn is at least ${ratio.toFixed(2)}, and ${cens.length} LOW or HIGH cell(s) have no value, so the file does not show that it is under ${TAIL_MAX}`;
  say(`  SD/MADn is at least ${ratio.toFixed(2)}. ${cens.length} LOW or HIGH cell(s) have no value, so the true ratio can be higher.`);
  say('  This file does not say whether a robust scale is worth costing.');
} else if (ratio < TAIL_MAX) {
  status = 'PASS';
  tailSide = null;
  reason = null;
  say(`  The variance family is NOT tail-dominated here (SD/MADn ${ratio.toFixed(2)} < ${TAIL_MAX}), so a robust`);
  say(
    night == null || dayTbr == null
      ? '  scale has nothing to fix. There is no nocturnal enrichment to read, because a part of the day has no reading, and'
      : '  scale has nothing to fix. If a nocturnal enrichment is present it is a LEVEL shift, and'
  );
  say('  the exposed metrics are mean / GMI / TIR / TBR / LBGI — not SD / CV / MAGE.');
} else {
  status = 'FAIL';
  tailSide = lowRatio >= TAIL_MAX ? (highRatio >= TAIL_MAX ? 'both' : 'low') : 'high';
  reason = `SD/MADn is ${atLeast}${ratio.toFixed(2)}: a heavy tail is present, on ${tailSide === 'both' ? 'both sides' : `the ${tailSide} side`}`;
  if (tailSide === 'high') {
    say(`  SD/MADn ${atLeast}${ratio.toFixed(2)} — a heavy tail IS present, on the high side only. Meals make such a tail,`);
    say(
      nLow
        ? '  and a meal is glucose, not an artifact. The LOW cells have no value, so the low side is not decided.'
        : '  and a meal is glucose, not an artifact. It gives no reason to change the scale for compression lows.'
    );
  } else {
    say(`  SD/MADn ${atLeast}${ratio.toFixed(2)} — a heavy tail IS present, on ${tailSide === 'both' ? 'both sides' : 'the low side'}; a robust scale is worth costing.`);
  }
}
say('\n  NOT CLAIMED: that the nocturnal readings are compression lows. From the trace alone that is');
say('  unfalsifiable — it needs concurrent reference glucose, or a second sensor on the other arm.\n');
const r3 = (v) => (v == null ? null : +v.toFixed(3));
publish(
  status,
  { checked: rows.length, eligible: dataLines, excluded: dataLines - rows.length },
  {
    // Not rounded: the PASS is held against the limit, and 1.1996 must not read as 1.2.
    sdOverMadn: ratio,
    lowerBound: cens.length > 0,
    tailSide,
    lowSideRatio: r3(lowRatio),
    highSideRatio: r3(highRatio),
    medianMgdl: r3(Mr),
    unit: parsed.unit,
    low: nLow,
    high: nHigh,
    overnightLowPct: r3(night),
    daytimeLowPct: r3(dayTbr)
  },
  reason
);
process.exitCode = exitFor(status);
