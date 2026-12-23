#!/usr/bin/env node
/*
 * tools/oxy-hr-bias.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * R5-HR-TRIPLET-REFERENCE §5 — "Investigate OxyDex's −0.36 bpm bias."
 *
 * R5 measured that OxyDex under-reads HR against the raw-ECG Pan–Tompkins leg, and that the offset
 * SURVIVES artifact gating, so it is not contamination. It named three candidates: (a) OxyDex's own
 * pulse-oximetry HR path (rolling median / smoothing), (b) a 1 Hz bucketing bias, (c) a genuine device
 * offset. This tool runs the two measurements that separate them, so the number is reproducible rather
 * than quoted.
 *
 * LEG 1 — does OXYDEX add anything? Mean of the raw `Pulse Rate` CSV column vs `computeNight().stats
 * .meanHr`, per night. If they agree, candidate (a) is out and the bias is upstream of OxyDex.
 *
 * LEG 2 — is it QUANTIZATION or the DEVICE? Per-5-min-epoch `hr` from the folded trio corpus, OxyDex
 * minus ECGDex, pooled. The discriminator is a prediction, not a vibe:
 *     the O2Ring writes `Pulse Rate` as an INTEGER at 1 Hz, so if it TRUNCATES, the mean of the
 *     reported values sits exactly 0.5 bpm below the mean of the true ones — and averaging over an
 *     epoch does NOT wash that out, because every sample is biased the same way.
 *     truncation ⇒ −0.500 · rounding ⇒ 0.000
 * A measured value between the two means neither mechanism alone accounts for it.
 *
 * ⚠ What this CANNOT do, and R5 says why: the raw-ECG leg is one of the three corners, so it is the
 * assumed-unbiased reference here rather than an independent one. Splitting a residual device offset
 * from a quantization rule needs the FOURTH corner R5's first two items ask for (the ResMed oximeter).
 * This tool bounds the question; it does not close it.
 *
 * TWO POPULATIONS, TWO OBJECTS. LEG 1 scores O2Ring CSV FILES under the uploads root; legs 2 and 3
 * score NIGHT DIRECTORIES under `uploads/trio`. No arithmetic relates the two sets, so each half
 * publishes its own `tepna.verdict/1` population object and the run refuses rather than exiting 0
 * over a half it never read (row 2026-10-28-oxy-hr-bias-holds-a-file-population-and-a-night-\
 * population-at-once).
 *
 * Usage:
 *   node tools/oxy-hr-bias.mjs [--uploads <dir>]      (default: $DEX_UPLOADS or ./uploads)
 *   node tools/oxy-hr-bias.mjs --selftest             # pure core, no corpus, no git
 *   node tools/oxy-hr-bias.mjs --verdict-sample       # the file population object alone, no corpus
 * Needs the gitignored corpus: O2Ring CSVs for leg 1, uploads/trio/<date>/ exports for leg 2.
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { eraCoverage, eraCoverageLine, eraOfNights } from './fold-generation.mjs';
import { coverageIdentity, gitCommitOf, notCovered, populationVerdict, ruleLine, snapshotEntries, snapshotNights } from './corpus-scope-core.mjs';
import { trioFoldDir, trioFoldLabel } from './trio-dir.mjs';

const req = createRequire(import.meta.url);
/* DERIVE the root from this file, never `process.cwd()` (the PR #686 class, gate-enforced): a tool run
   from another directory would otherwise co-load a DIFFERENT checkout's DSP and report its numbers
   under this one's name — the worst kind of wrong, because every path in the output still looks right. */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const uArg = process.argv.indexOf('--uploads');
const UP = uArg > 0 ? process.argv[uArg + 1] : process.env.DEX_UPLOADS || path.join(ROOT, 'uploads');
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/* PAIR BY NEAREST TIME, ONE-TO-ONE, UNDER A PRE-STATED TOLERANCE (Shrike ABS-gate 592 F1). The old pairing
   rounded each epoch's start onto a 300 s bucket. Two 5-minute grids offset by 150 s then landed in one
   bucket or the next by rounding alone, and a stable signal read a bias of a whole beat. The tolerance
   comes from window overlap, not from the figure: at 60 s two 5-minute windows share at least 80 % of
   their span. A night whose grids sit further apart pairs NOTHING and counts as a refusal. */
const PAIR_TOL_MS = 60000;
function pairEpochs(epE, t0E, epX, t0X, tolMs = PAIR_TOL_MS) {
  const pts = (ep, t0) =>
    ep
      .filter((e) => e && e.hr != null && Number.isFinite(e.hr) && Number.isFinite(e.tMin))
      .map((e) => ({ t: t0 + e.tMin * 60000, hr: e.hr }))
      .sort((a, b) => a.t - b.t);
  const a = pts(epE, t0E),
    b = pts(epX, t0X);
  const cand = [];
  let lo = 0;
  for (const [i, ea] of a.entries()) {
    while (lo < b.length && b[lo].t < ea.t - tolMs) lo++;
    for (let j = lo; j < b.length && b[j].t <= ea.t + tolMs; j++) cand.push({ i, j, dt: Math.abs(b[j].t - ea.t) });
  }
  cand.sort((x, y) => x.dt - y.dt || x.i - y.i || x.j - y.j);
  const usedA = new Set(),
    usedB = new Set(),
    diffs = [];
  for (const c of cand) {
    if (usedA.has(c.i) || usedB.has(c.j)) continue;
    usedA.add(c.i);
    usedB.add(c.j);
    diffs.push(b[c.j].hr - a[c.i].hr);
  }
  return { diffs, pairs: diffs.length, unpairedECG: a.length - usedA.size, unpairedOxy: b.length - usedB.size };
}

/* A POOL WITH NO VARIANCE HAS NO σ (592 F3). `m / 0` printed `Infinityσ` and `0 / 0` printed `NaNσ`. */
function sigmaLine(m, sd, n) {
  if (!(n >= 2) || !(sd > 0)) return 'pool has no variance — σ from zero is undefined';
  return `${Math.abs(m / (sd / Math.sqrt(n))).toFixed(1)}σ from zero`;
}

/* LEG 2 QUOTES WHAT LEG 3 MEASURED IN THIS RUN, never a figure typed from an older run (592 F2). */
function leg3Line(r) {
  if (!r) return '   …LEG 3 did not run, so this run holds no estimator figure to compare.';
  return `   …and LEG 3 measured the estimator mismatch alone at ${r.mean.toFixed(3)} bpm over ${r.blocks} block(s). Compare it with this number.`;
}

/* READ THE HR COLUMN BY ITS HEADER NAME (592 repair 4), as tools/o2ring-finger-validate-batch.mjs does.
   A file whose header has no `Pulse Rate` column contributes nothing, and the run counts it. */
function hrColumn(headerLine) {
  /* `trim()` strips a byte-order mark too (U+FEFF is ECMAScript white space), so no separate strip. */
  return String(headerLine)
    .split(',')
    .map((h) => h.trim())
    .indexOf('Pulse Rate');
}

/* ── THE TWO POPULATIONS, AND WHY NEITHER MAY SPEAK FOR THE OTHER ────────────────────────────
   Row 2026-10-28-oxy-hr-bias-holds-a-file-population-and-a-night-population-at-once. LEG 1 reads
   `O2Ring*.csv` FILES lying directly under the uploads root; LEGS 3 and 2 read NIGHT DIRECTORIES
   under `uploads/trio`. The two sets share no member and no arithmetic relates them — the run
   behind the committed figures read 42 files and 95 nights — so a single count published as "this
   run's population" would misdescribe whichever half a reader came for. Each half therefore
   publishes its own object carrying its own unit, under its own leg's name.
   🔴 AND LEG 1's HEADLINE SAID `night(s)` OVER A FILE COUNT, which is where one population wore
   the other's unit in the one place a reader looks. Two O2Ring CSVs from one calendar night are two
   members of this population, so the borrowed word was also the wrong word. */
const O2RING_CSV = /^O2Ring.*\.csv$/;
const CSV_UNIT = 'O2Ring CSV files';
const TOOL = 'tools/oxy-hr-bias.mjs';
const EV = [TOOL, 'tools/corpus-scope-core.mjs'];
const TRIO = trioFoldDir(ROOT, { fallback: path.join(UP, 'trio') });
/* A NAMED LISTER IS THE RULE: `snapshotEntries` publishes `rule: null` for an inline arrow, which
   would state that nobody chose the rule this run applied. */
function listO2RingCsv(root) {
  return fs.readdirSync(root).filter((f) => O2RING_CSV.test(f));
}
const fileSnap = () => snapshotEntries(UP, { list: listO2RingCsv, unit: CSV_UNIT });
const nightSnap = () => snapshotNights(TRIO);

/* THE SAMPLE TOUCHES NO CORPUS, because the adoption check parses stdout as JSON on every box. The
   lister is INJECTED, so `snapshotEntries` runs for real and nothing is read from disk; it is not
   named `listO2RingCsv`, because a sample that read no corpus must not publish the production
   rule's name. It carries the FILE unit — the unit this tool added — while the night half publishes
   the `nights_added_or_removed` criterion that 20 other runs already carry. */
function verdictSample() {
  const at = '2026-10-28T00:00:00Z';
  function sampleFiles() {
    return ['O2Ring S 2100_20260503210952.csv', 'O2Ring S 2100_20260504202108.csv', 'O2Ring S 2100_20260505202850.csv'];
  }
  const snap = snapshotEntries('<uploads>', { list: sampleFiles, unit: CSV_UNIT, at });
  return populationVerdict(snap, snap, { tool: TOOL, at, evidence: EV });
}
if (flag('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}

/* ── ONE PUBLISHER, CALLED BEFORE EVERY EXIT ─────────────────────────────────────────
   Same row: the trio-absent branch and the no-paired-epochs branch each `process.exit(0)`, so a run
   that read the file half and never opened a night exited the way a complete run exits. Both legs'
   read sets are declared HERE rather than beside their legs, because an exit before a leg starts
   still publishes that leg's population, and a `const` declared further down would be unreachable
   from this function at that moment. */
const leg1Files = [];
const leg3Nights = [];
const leg2Nights = [];
const POP = {
  files: { label: 'LEG 1 — O2Ring CSV files directly under the uploads root', open: null, close: fileSnap, key: 'file', reads: [{ leg: 'LEG 1', names: leg1Files }] },
  nights: {
    label: `LEGS 3 and 2 — night directories under ${trioFoldLabel(TRIO)}`,
    open: null,
    close: nightSnap,
    key: 'night',
    reads: [
      { leg: 'LEG 3', names: leg3Nights },
      { leg: 'LEG 2', names: leg2Nights }
    ]
  }
};
/* THE EXIT CODE IS DERIVED FROM THE OBJECTS, pure so the selftest can fire both arms. A SHORTFALL
   exits 0 on purpose: a moved population still describes one continuous set, its intersection, so
   reduced coverage annotates where a discontinuity refuses (owner ruling 2026-09-17, §∅). */
function exitCodeFor(rows) {
  return rows.some((r) => r.population.status === 'NOT_RUN' || r.examinedNothing) ? 2 : 0;
}
let exitCode = null;
function publishAndExit() {
  /* A second call — a later leg exiting after the publisher already ran — repeats the code the
     objects gave rather than a bare 0, so the only literal `process.exit(0)` left in this file is
     the adoption sample's, which reads no corpus at all. */
  if (exitCode !== null) process.exit(exitCode);
  console.log('\n▸ POPULATIONS — one object per unit, and neither of them describes the other half\n');
  const rows = [];
  for (const k of Object.keys(POP)) {
    const p = POP[k];
    /* An exit before the leg opened still walks the root, so the object reports a real enumeration
       rather than a fabricated one — and an unreadable root arrives here as `ok: false`, which is
       the NOT_RUN the exit code reads. */
    const open = p.open || p.close();
    const population = populationVerdict(open, p.close(), { commit: commitOf.commit, commitReason: commitOf.reason, tool: TOOL, evidence: EV });
    const examinedNothing = population.status !== 'NOT_RUN' && p.reads.every((r) => r.names.length === 0);
    rows.push({ key: k, population, examinedNothing });
    console.log(`   ${p.label}`);
    console.log(
      `   population: ${population.population.checked} ${open.unit || 'nights'} this leg can report over, of ${population.population.eligible} it saw · movement ${population.status}${population.reason ? ` — ${population.reason}` : ''}`
    );
    const rl = ruleLine(population);
    if (rl) console.log(` ${rl}`);
    for (const r of p.reads) {
      const miss = notCovered(
        open,
        r.names.map((x) => ({ [p.key]: x })),
        { key: p.key }
      );
      console.log(`   ${r.leg} scored ${r.names.length} of the ${open.n} offered`);
      if (miss.length) console.log(`   ${r.leg} did not score ${miss.length}, by name: ${miss.slice(0, 8).join(' · ')}${miss.length > 8 ? ` (+${miss.length - 8} more)` : ''}`);
      /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506), ONCE PER LEG. Each leg carries its own
         offer and its own key, so the identity is per population and never shared: the figure this
         leg printed is the figure this leg is held to. */
      coverageIdentity(
        open,
        r.names.map((x) => ({ [p.key]: x })),
        miss,
        { key: p.key, printedScored: r.names.length }
      );
    }
    /* The object beside the prose, per §🧾 — the prose explains, this is the API. */
    console.log('POPULATION ' + JSON.stringify(population));
    console.log('');
  }
  exitCode = exitCodeFor(rows);
  if (exitCode !== 0) {
    const half = rows.filter((r) => r.population.status === 'NOT_RUN' || r.examinedNothing).map((r) => r.key);
    console.log(`   ⚠ this run reports over no ${half.join(' and no ')} at all, so it exits ${exitCode} rather than looking complete`);
  }
  process.exit(exitCode);
}

if (flag('--selftest')) {
  let ran = 0;
  let fail = 0;
  const A = (what, cond) => {
    ran++;
    if (!cond) {
      fail++;
      console.log(`  ✗ ${what}`);
    }
  };
  const smp = verdictSample();
  A('the sample publishes the contract schema', smp.schema === 'tepna.verdict/1');
  A('the sample carries the FILE unit in its criterion, never the night one', smp.criterion.name === 'O2Ring CSV files_added_or_removed');
  A('the sample is a PASS over the three files it listed', smp.status === 'PASS' && smp.population.checked === 3);
  A('the sample names this tool as the producer', smp.producedBy.tool === TOOL);
  /* THE LISTER TRAVELS AS THE RULE. An inline arrow would publish `rule: null`, and `tools/` is a
     readable root that holds no O2Ring CSV, so the rule refuses instead of inventing a member. */
  const named = snapshotEntries(path.join(ROOT, 'tools'), { list: listO2RingCsv, unit: CSV_UNIT });
  A('the production lister travels as the snapshot rule, by name', named.rule === 'listO2RingCsv');
  A('…and a root holding no O2Ring CSV enumerates to an empty population, not to a failure', named.ok === true && named.n === 0);
  /* AN UNREADABLE ROOT IS A NOT_RUN WITH THE ROOT NAMED, never a measured zero (§∅). */
  const gone = path.join(ROOT, 'no-such-oxy-hr-bias-root');
  const nr = populationVerdict(snapshotNights(gone), snapshotNights(gone), { tool: TOOL, at: '2026-10-28T00:00:00Z', evidence: EV });
  A('an absent trio root publishes NOT_RUN, never a population of zero', nr.status === 'NOT_RUN' && nr.population.checked === 0);
  A('…and names why the walk could not enumerate', /not enumerable/.test(String(nr.reason)));
  A('…under the night criterion, which is not the file one', nr.criterion.name === 'nights_added_or_removed');
  A(
    'a run whose night half never enumerated exits 2',
    exitCodeFor([
      { population: { status: 'PASS' }, examinedNothing: false },
      { population: { status: 'NOT_RUN' }, examinedNothing: false }
    ]) === 2
  );
  A('a leg that scored nothing over a root that offered something exits 2 as well', exitCodeFor([{ population: { status: 'PASS' }, examinedNothing: true }]) === 2);
  A(
    'CONTROL · two halves that both enumerated and both scored exit 0, SHORTFALL included',
    exitCodeFor([
      { population: { status: 'PASS' }, examinedNothing: false },
      { population: { status: 'SHORTFALL' }, examinedNothing: false }
    ]) === 0
  );
  /* ── 592 F1 · nearest-time pairing under the pre-stated tolerance ── */
  const grid = (n, hr = 60) => Array.from({ length: n }, (_, k) => ({ tMin: 5 * k, hr }));
  const T0 = Date.UTC(2026, 5, 10, 22, 0, 0);
  const al = pairEpochs(grid(20, 60), T0, grid(20, 60), T0);
  A('CONTROL · two aligned 5-minute grids pair all 20 epochs with none left over', al.pairs === 20 && al.unpairedECG === 0 && al.unpairedOxy === 0);
  A(
    'CONTROL · an aligned constant signal reads a zero difference',
    al.diffs.every((d) => d === 0)
  );
  const half = pairEpochs(grid(20, 60), T0, grid(20, 60), T0 + 150000);
  A('a 150 s grid offset pairs NOTHING rather than manufacture a bias', half.pairs === 0 && half.unpairedECG === 20 && half.unpairedOxy === 20);
  const near = pairEpochs(grid(20, 60), T0, grid(20, 61), T0 + 30000);
  A('a 30 s grid offset sits inside the tolerance and pairs all 20', near.pairs === 20 && near.diffs.every((d) => d === 1));
  const edge = pairEpochs(grid(4), T0, grid(4), T0 + PAIR_TOL_MS);
  A('an offset of exactly the tolerance still pairs', edge.pairs === 4);
  const over = pairEpochs(grid(4), T0, grid(4), T0 + PAIR_TOL_MS + 1);
  A('an offset one millisecond past the tolerance refuses', over.pairs === 0);
  const dense = pairEpochs(
    grid(10),
    T0,
    Array.from({ length: 20 }, (_, k) => ({ tMin: 2.5 * k, hr: 60 })),
    T0
  );
  A('pairing is one-to-one: a twice-dense grid pairs each ECGDex epoch once', dense.pairs === 10 && dense.unpairedECG === 0 && dense.unpairedOxy === 10);
  const gaps = pairEpochs(
    [
      { tMin: 0, hr: null },
      { tMin: 5, hr: 60 }
    ],
    T0,
    [
      { tMin: 0, hr: 70 },
      { tMin: 5, hr: 61 }
    ],
    T0
  );
  A('an epoch with no hr is not a member of either side', gaps.pairs === 1 && gaps.diffs[0] === 1 && gaps.unpairedECG === 0 && gaps.unpairedOxy === 1);
  const close = pairEpochs(
    [{ tMin: 0, hr: 60 }],
    T0,
    [
      { tMin: 0.5, hr: 99 },
      { tMin: 0.1, hr: 61 }
    ],
    T0
  );
  A('the nearest candidate wins, not the first listed', close.pairs === 1 && close.diffs[0] === 1);
  const cross = pairEpochs(
    [
      { tMin: 0, hr: 50 },
      { tMin: 1, hr: 60 }
    ],
    T0,
    [{ tMin: 40 / 60, hr: 61 }],
    T0
  );
  A('one OxyDex epoch goes to the NEAREST ECGDex epoch, not the earlier one', cross.pairs === 1 && cross.diffs[0] === 1 && cross.unpairedECG === 1);
  /* ── 592 F3 · a pool with no variance prints no σ ── */
  const flat = sigmaLine(-1, 0, 40);
  A('a zero-SD pool says the σ is undefined', /undefined/.test(flat) && !/NaN|Infinity/.test(flat));
  A('a one-member pool says the σ is undefined', /undefined/.test(sigmaLine(-1, NaN, 1)));
  A('CONTROL · a pool with variance prints its σ', sigmaLine(-0.3, 2, 400) === '3.0σ from zero');
  /* ── 592 F2 · LEG 2 quotes what LEG 3 measured in this run ── */
  A('LEG 3 that did not run is named, not replaced by a number', /did not run/.test(leg3Line(null)) && !/\d\.\d/.test(leg3Line(null)));
  const l3 = leg3Line({ mean: -0.4123, blocks: 7 });
  A('LEG 2 quotes the measured LEG 3 mean and its block count', l3.includes('-0.412') && l3.includes('7 block(s)'));
  /* ── 592 repair 4 · the HR column by header name ── */
  A('the HR column reads by name through a byte-order mark', hrColumn('\uFEFFTime,Oxygen Level,Pulse Rate,Motion') === 2);
  A('a byte-order mark on a first-column HR header still matches', hrColumn('\uFEFFPulse Rate,Time') === 0);
  A('a reordered header moves the HR column with it', hrColumn('Time,Pulse Rate,Oxygen Level') === 1);
  A('a header with no HR column reads -1, never column 2', hrColumn('Time,Oxygen Level,Motion') === -1);
  console.log(fail ? `SELFTEST FAIL (${fail})` : `SELFTEST PASS (${ran}/${ran})`);
  process.exit(fail ? 1 : 0);
}

const commitOf = gitCommitOf(ROOT);
if (!fs.existsSync(UP)) {
  console.error(`✕ corpus not found: ${UP}\n  set DEX_UPLOADS or pass --uploads <dir>`);
  publishAndExit();
}

/* ── LEG 1 ─────────────────────────────────────────────────────────────────────────────────── */
function oxyRealm() {
  const DB = req(path.join(ROOT, 'tools', 'build-core.js'));
  const noop = () => {};
  const el = () => ({
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop },
    appendChild: noop,
    setAttribute: noop,
    addEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    innerHTML: '',
    textContent: ''
  });
  const ctx = {
    console: { log: noop, warn: noop, error: noop },
    setTimeout,
    clearTimeout,
    addEventListener: noop,
    removeEventListener: noop,
    document: {
      getElementById: () => null,
      createElement: el,
      createTextNode: () => ({}),
      querySelector: () => null,
      querySelectorAll: () => [],
      head: el(),
      body: el(),
      documentElement: el(),
      addEventListener: noop,
      readyState: 'complete'
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop }
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of [
    'kernel-constants.js',
    'clock.js',
    'clock-seam.js',
    'metric-registry.js',
    'dex-escape.js',
    'dex-export.js',
    'oxydex-registry.js',
    'signal-spec.js',
    'signal-frame.js',
    'oxydex-util.js',
    'oxydex-dsp.js'
  ]) {
    vm.runInContext(DB.classicify(fs.readFileSync(path.join(ROOT, f), 'utf8')), ctx, { filename: f });
  }
  return ctx.OxyDex;
}

const O = oxyRealm();
/* THE READ ITERATES THE SNAPSHOT'S OWN MEMBERS, so the population and the figures cannot be over
   two different listings of one root. */
POP.files.open = fileSnap();
const csvs = POP.files.open.members;
console.log('▸ LEG 1 — does OxyDex itself add bias?  (raw `Pulse Rate` column mean vs stats.meanHr)\n');
console.log('   raw mean   OxyDex meanHr        Δ   samples  file');
const leg1 = [];
let nonInt = 0;
let noHrCol = 0;
/* Shrike 2190 A4: each file LEG 1 skips is counted by its cause. */
let noReading = 0;
let noOxy = 0;
for (const f of csvs) {
  const txt = fs.readFileSync(path.join(UP, f), 'utf8');
  const lines = txt.split('\n');
  const iHr = hrColumn((lines[0] || '').replace(/\r$/, ''));
  if (iHr < 0) {
    noHrCol++;
    continue;
  }
  let s = 0,
    n = 0;
  for (const line of lines.slice(1)) {
    const p = line.split(',');
    if (p.length <= iHr) continue;
    const v = Number(p[iHr]);
    if (!isFinite(v) || v <= 0) continue; // -1/0 are the device's "no reading" fills
    if (v !== Math.floor(v)) nonInt++;
    s += v;
    n++;
  }
  if (!n) {
    noReading++;
    continue;
  }
  const raw = s / n;
  let oxy = null;
  try {
    const night = O.computeNight(O.parseCSV(txt), {});
    oxy = night && night.stats ? night.stats.meanHr : null;
  } catch {}
  if (oxy == null) {
    noOxy++;
    continue;
  }
  leg1.push(oxy - raw);
  leg1Files.push(f);
  console.log(`   ${raw.toFixed(3).padStart(8)} ${oxy.toFixed(3).padStart(14)} ${(oxy - raw).toFixed(3).padStart(8)} ${String(n).padStart(9)}  ${f.slice(0, 30)}`);
}
if (leg1.length) {
  console.log(`\n   mean Δ over ${leg1.length} file(s) = ${mean(leg1).toFixed(4)} bpm`);
  console.log(`   non-integer raw HR values seen: ${nonInt} — the column is integer-quantized at 1 Hz`);
  console.log(`   ⇒ candidate (a) "OxyDex's HR path" is ${Math.abs(mean(leg1)) < 0.06 ? 'EXCLUDED — the residual is its 1-dp output rounding' : 'NOT excluded'}`);
} else console.log(csvs.length ? `   (none of ${csvs.length} O2Ring CSV(s) gave a comparison)` : '   (no O2Ring CSVs found)');
if (noHrCol) console.log(`   ${noHrCol} file(s) carry no \`Pulse Rate\` header column and contribute nothing`);
if (noReading) console.log(`   ${noReading} file(s) carry no valid \`Pulse Rate\` reading and contribute nothing`);
if (noOxy) console.log(`   ${noOxy} file(s) OxyDex did not score (no meanHr, or the parse refused) and contribute nothing`);

/* ── LEG 3 — THE ESTIMATOR, which turns out to be the whole story ───────────────────────────────
   Legs 1 and 2 chase the bias through OxyDex and through the device. It is in neither. The two nodes
   summarise an epoch's heart rate with DIFFERENT statistics of the same physiology:
       ECGDex   `hr = 60000 / mean(RR)`      — the rate of the mean interval (a harmonic mean of rate)
       OxyDex   `hr = median(1 Hz rate)`     — the median of instantaneous rates
   Those are not the same number, and the gap is not small next to the effect being hunted. This leg
   measures it with NO DEVICE INVOLVED: one RR series, both estimators, per 300-beat block. Any residual
   after subtracting it is the only part that could be a sensor property.
   ── */
/* A PARTIAL-LEG READ CANNOT REACH THE THREE-LEG STAMP RULE, so it owes the era of ITS OWN nights
   (row 2026-10-27-partial-leg-consumers-read-exports-with-no-recorded-code-era). §∅: the data is
   present and the PROVENANCE is absent, so the number stands and the line names what is unrecorded. */
/* ONE WALK PER POPULATION: the offered names come from the snapshot this run publishes, never from
   a second `readdirSync` of the same root. A night arriving between the two walks would otherwise be
   scored into a figure whose population never saw it (row
   2026-10-21-the-reference-validation-population-path-runs-on-no-box-here's sibling finding). */
function legEstimator(T, offered, nightsOut, skipped = null) {
  if (!fs.existsSync(T)) return null;
  const blocks = [];
  for (const n of offered) {
    let E;
    try {
      E = JSON.parse(fs.readFileSync(path.join(T, n, `ECGDex_${n}.node-export.json`), 'utf8'));
    } catch {
      if (skipped) skipped.unread++;
      continue;
    }
    const rr = E.timeseries && E.timeseries.rr;
    if (!rr || !rr.ms || rr.ms.length < 300) {
      if (skipped) skipped.short++;
      continue;
    }
    nightsOut.push(n);
    const ms = rr.ms.filter((v) => v > 300 && v < 2000); // Malik-plausible only
    for (let i = 0; i + 300 <= ms.length; i += 300) {
      const seg = ms.slice(i, i + 300);
      const harm = 60000 / mean(seg); // ECGDex
      const rates = seg.map((v) => 60000 / v).sort((a, b) => a - b);
      blocks.push({ harm, med: rates[rates.length >> 1], arith: mean(rates) });
    }
  }
  return blocks;
}

POP.nights.open = nightSnap();
const leg3Skip = { unread: 0, short: 0 };
const blocks = legEstimator(TRIO, POP.nights.open.nights, leg3Nights, leg3Skip);
let leg3 = null;
console.log('\n\u25b8 LEG 3 \u2014 estimator only: median(rate) vs 60000/mean(RR), ONE series, no device\n');
if (!blocks || !blocks.length) console.log('   (no ECG rr series in the folded corpus)');
else {
  const dm = blocks.map((b) => b.med - b.harm),
    da = blocks.map((b) => b.arith - b.harm);
  const sd = (a) => {
    const u = mean(a);
    return Math.sqrt(a.reduce((x, y) => x + (y - u) * (y - u), 0) / a.length);
  };
  leg3 = { mean: mean(dm), blocks: blocks.length };
  console.log(`   blocks = ${blocks.length} (300 beats each)`);
  console.log(`   median(rate)  \u2212 60000/mean(RR) = ${mean(dm).toFixed(3)} bpm  SD ${sd(dm).toFixed(2)}   \u2190 OxyDex \u2212 ECGDex, by construction`);
  console.log(`   mean(rate)    \u2212 60000/mean(RR) = ${mean(da).toFixed(3)} bpm  SD ${sd(da).toFixed(2)}`);
  console.log(`   ${eraCoverageLine(eraCoverage(eraOfNights(TRIO, leg3Nights)), { label: 'fold era' })}`);
  console.log('   Compare LEG 2. If these match, the "device bias" is an ESTIMATOR MISMATCH and no');
  console.log('   sensor, firmware or aggregation change can remove it \u2014 only agreeing on one statistic.');
}
if (leg3Skip.unread || leg3Skip.short) {
  console.log(`   ${leg3Skip.unread} night(s) carry no readable ECGDex export · ${leg3Skip.short} night(s) hold no series of 300 RR intervals`);
}

/* ── LEG 2 ─────────────────────────────────────────────────────────────────────────────────── */
console.log('\n▸ LEG 2 — quantization or device?  (per-epoch OxyDex hr − ECGDex hr, folded trio corpus)\n');
if (!fs.existsSync(TRIO)) {
  console.log(`   (${trioFoldLabel(TRIO)} absent — fold it with tools/trio-batch.mjs first)`);
  publishAndExit();
}
const epochs = (o) => (o.timeseries && o.timeseries.epochs) || [];
let all = [];
let nights = 0;
let unE = 0,
  unX = 0,
  refused = 0,
  short = 0,
  unread2 = 0,
  noStart = 0;
/* The same snapshot LEG 3 read, for the same reason: one walk, one population. */
for (const n of POP.nights.open.nights) {
  let E, X;
  try {
    E = JSON.parse(fs.readFileSync(path.join(TRIO, n, `ECGDex_${n}.node-export.json`), 'utf8'));
    X = JSON.parse(fs.readFileSync(path.join(TRIO, n, `OxyDex_${n}.node-export.json`), 'utf8'));
  } catch {
    unread2++;
    continue;
  }
  const t0E = E.recording && E.recording.startEpochMs,
    t0X = X.recording && X.recording.startEpochMs;
  if (t0E == null || t0X == null) {
    noStart++;
    continue;
  }
  const pr = pairEpochs(epochs(E), t0E, epochs(X), t0X);
  if (!pr.pairs && (pr.unpairedECG || pr.unpairedOxy)) {
    refused++;
    continue;
  }
  unE += pr.unpairedECG;
  unX += pr.unpairedOxy;
  const ds = pr.diffs;
  if (ds.length < 12) {
    short++;
    continue;
  }
  // an hour of overlap is the floor for a night to contribute
  nights++;
  leg2Nights.push(n);
  all = all.concat(ds);
}
/* Shrike 2190 A4 and 2626: EVERY skip prints BEFORE the no-pair exit, which is where a reader needs
   the cause. The refused and short counts used to print after it, so that exit lost them. */
if (unread2 || noStart) {
  console.log(`   ${unread2} night(s) lack a readable ECGDex or OxyDex export · ${noStart} night(s) carry no start stamp in one of the two`);
}
console.log(`   ${refused} night(s) refused (no epoch pair within the tolerance) · ${short} night(s) under the 12-pair floor`);
if (!all.length) {
  console.log('   (no paired epochs)');
  publishAndExit();
}
const m = mean(all);
const sd = Math.sqrt(all.reduce((a, b) => a + (b - m) ** 2, 0) / (all.length - 1));
const sem = sd / Math.sqrt(all.length);
const fx = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');
console.log(`   n = ${all.length} paired epochs over ${nights} night(s) \u00b7 pairing tolerance ${PAIR_TOL_MS / 1000} s`);
console.log(`   unpaired epochs in the nights that paired: ${unE} ECGDex · ${unX} OxyDex epoch(s)`);
console.log(`   ${eraCoverageLine(eraCoverage(eraOfNights(TRIO, leg2Nights)))}`);
console.log(`   mean Δ(OxyDex − ECGDex) = ${m.toFixed(3)} bpm · SD ${fx(sd, 2)} · SEM ${fx(sem, 3)} · ${sigmaLine(m, sd, all.length)}`);
console.log('   prediction if the device TRUNCATES: −0.500 · if it ROUNDS: 0.000');
console.log(`   ⇒ measured sits ${m < -0.45 ? 'at truncation' : m > -0.05 ? 'at rounding' : 'BETWEEN the two — so neither quantisation mechanism explains it'}`);
console.log(leg3Line(leg3));
console.log('   Quantisation was the wrong question. See LEG 3.');
console.log('\n   The per-epoch SD dwarfs the offset: this is a small SYSTEMATIC bias on a noisy');
console.log('   difference, visible only in pooling. Do not read a single night as evidence.');

publishAndExit();
