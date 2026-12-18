#!/usr/bin/env node
/**
 * tools/eeg-night-summary-study.mjs — study 1 of briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DO THE NIGHT SUMMARIES OF EEGDex AGREE WITH THE SUMMARIES OF A LABORATORY SCORING?
 *
 * The code under test is `EEGDSP.sleepArchitecture` in `eegdex-dsp.js`, fed by the stage series of
 * the built-in stage network. The reference is the stage series of a laboratory scorer for the same
 * night. The SAME shipped function reads both series. The difference of each summary is the error
 * of the night. The pre-statement `pre-statements/2026-12-18-eeg-night-summary-study.md` fixes the
 * margins, the statistics and the rule. This tool applies that text and nothing else.
 *
 *   node tools/eeg-night-summary-study.mjs --selftest
 *   node tools/eeg-night-summary-study.mjs --verdict-sample
 *   node tools/eeg-night-summary-study.mjs --pairs FILE [--json]
 *   node tools/eeg-night-summary-study.mjs --stage-edf FILE [--channel LABEL]
 *
 * THE PAIR FILE
 *   One JSON object for each line and each night: {"set": "name", "pred": [...], "ref": [...]}.
 *   `pred` holds the stage of each 30 s epoch as the shipped path gives it: 'wake', 'light', 'deep',
 *   'REM' or null. `ref` holds the label of the scorer for the same epoch as a string: W, N1, N2,
 *   N3, N4, R, or one of the four names above. Each other string, and null, is an unscored epoch.
 *   The tool reads no other field of the line but `pageCheck` (see below).
 *
 * WHAT THIS TOOL MUST NOT DO
 *   1 · IT MUST NOT COPY THE SUMMARIES. Each of the 12 values comes from the shipped function. The
 *       tool checks that its list of keys equals the list of the shipped function. A difference
 *       makes the result UNKNOWN.
 *   2 · IT MUST NOT PRINT A NIGHT. Every figure is a figure of the pool or of a set. A cell with
 *       fewer than 5 nights prints its count and no value. No option prints a row of one night.
 *   3 · IT MUST NOT SCORE THE STAGER. The tool gives no agreement of epochs: no kappa, no accuracy,
 *       no confusion table. The stager has its own reads, and those reads are final.
 *   4 · IT MUST NOT GUESS A LABEL. A reference label that is a number is refused, because a number
 *       has more than one coding. The night is then a refusal with its reason.
 *
 * `--stage-edf` runs the shipped path on one EDF file and prints the `pred` series as one JSON
 * line. It reads no label. The maker of the pair file adds `ref` and `set`. The line has a field
 * `pageCheck`: true when the 12 values of the page for that file equal the 12 values that this tool
 * computes from the series. One scored pair with `pageCheck: false` makes the result UNKNOWN.
 *
 * The tool writes no file. It downloads nothing.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { makeRealm as makeIngestRealm, toArrayBuffer } from './nsrr-eeg-ingest.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry } from './argv-guard.mjs';

const require_ = createRequire(import.meta.url);
const DexBuild = require_('./build-core.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/eeg-night-summary-study.mjs';
const PRE = 'pre-statements/2026-12-18-eeg-night-summary-study.md';
/** The stage modules load beside the DSP, in the order of the EEGDex self-test. */
const STAGE_FILES = ['eegdex-stage-features.js', 'stage-formula.js', 'eegdex-stage-model.js', 'eegdex-stage-net.js'];
/** The global that each stage module attaches, in the same order. */
const STAGE_GLOBALS = ['EEGFEAT', 'DexStageFormula', 'EEGSTAGE', 'EEGNET'];
/** The model file that the page carries. */
export const MODEL_FILE = 'eeg-stage-net-p88-2026-11-28.json';

export const SEED = 20261218;
export const BOOT = 2000;
/** Two series of one night may differ by this number of epochs at the end. The tool cuts both to the shorter. */
export const MAX_LEN_DIFF = 2;
/** A cell with fewer nights than this prints its count and no value. */
export const SMALL_CELL = 5;
/** The rule of the pre-statement for one summary. */
export const RULE = { minNights: 30, coverMin: 90, insideMin: 80, insideLowerMin: 70, biasShare: 0.5 };
/** With more than this share of refused pairs the result is UNKNOWN. */
export const REFUSED_MAX_PCT = 5;
/**
 * The 12 summaries, each with the margin of the pre-statement. The difference is predicted minus
 * reference, in the unit of the summary. For a `relative` summary the difference is in percent of
 * the reference value. The four `primary` summaries decide the status.
 */
export const KEYS = [
  { key: 'TST', unit: 'h', margin: 0.5, primary: true },
  { key: 'SE', unit: 'points', margin: 5, primary: true },
  { key: 'latencySleepMin', unit: 'min', margin: 15, primary: true },
  { key: 'wasoMin', unit: 'min', margin: 30, primary: true },
  { key: 'latencyRemMin', unit: 'min', margin: 30, primary: false },
  { key: 'wakePct', unit: 'points', margin: 5, primary: false },
  { key: 'lightPct', unit: 'points', margin: 10, primary: false },
  { key: 'deepPct', unit: 'points', margin: 5, primary: false },
  { key: 'remPct', unit: 'points', margin: 5, primary: false },
  { key: 'awakenings', unit: 'count', margin: 5, primary: false },
  { key: 'stageShifts', unit: '% of reference', margin: 25, primary: false, relative: true },
  { key: 'remPeriods', unit: 'count', margin: 1, primary: false }
];
export const ARMS = ['shipped', 'masked'];
const NAMES = ['wake', 'light', 'deep', 'REM'];
const REF_MAP = { W: 'wake', WAKE: 'wake', N1: 'light', N2: 'light', LIGHT: 'light', N3: 'deep', N4: 'deep', DEEP: 'deep', R: 'REM', REM: 'REM' };

/* ── the shipped function ────────────────────────────────────────────────────────────────────── */
let REALM = null;
function realm() {
  if (REALM) return REALM;
  const ctx = { Math, console, isFinite, Float64Array, Float32Array, Object, Array, Number, JSON };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of STAGE_FILES.concat(['eegdex-dsp.js'])) vm.runInContext(DexBuild.classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  if (!ctx.EEGDSP || typeof ctx.EEGDSP.sleepArchitecture !== 'function') throw new Error(TOOL + ': EEGDSP.sleepArchitecture did not load');
  REALM = ctx;
  return ctx;
}

/** The 12 values of one stage series and the reason of each absent value, from the shipped function. */
export function summaries(series) {
  const out = realm().EEGDSP.sleepArchitecture(series);
  const value = {},
    reason = {};
  for (const k of Object.keys(out.arch)) {
    value[k] = out.arch[k] == null ? null : out.arch[k];
    reason[k] = out.arch[k] == null ? String(out.absence[k]) : null;
  }
  return { value, reason, keys: Object.keys(out.arch) };
}

/** True when the keys of this tool are the keys of the shipped function, no more and no fewer. */
export function keysMatch() {
  const theirs = summaries([]).keys.slice().sort();
  const mine = KEYS.map((k) => k.key).sort();
  return theirs.length === mine.length && theirs.every((k, i) => k === mine[i]);
}

/* ── one night ───────────────────────────────────────────────────────────────────────────────── */
/** The class of one reference label. `null` is an unscored epoch. A caller refuses a number before this. */
export function mapReference(x) {
  if (typeof x !== 'string') return null;
  if (NAMES.includes(x)) return x;
  const m = REF_MAP[x.trim().toUpperCase()];
  return m === undefined ? null : m;
}

function bump(map, k) {
  map.set(k, map.has(k) ? map.get(k) + 1 : 1);
}

/** The two arms of one night, or a refusal with its reason. No field of the pair but `set`, `pred` and `ref` is read. */
export function scoreNight(pair) {
  if (!pair || !Array.isArray(pair.pred) || !Array.isArray(pair.ref)) return { refused: 'pair-without-two-series' };
  for (const x of pair.ref) if (x != null && typeof x !== 'string') return { refused: 'reference-label-not-a-string' };
  for (const x of pair.pred) if (x != null && typeof x !== 'string') return { refused: 'predicted-label-not-a-string' };
  const cut = Math.abs(pair.pred.length - pair.ref.length);
  if (cut > MAX_LEN_DIFF) return { refused: 'series-lengths-differ' };
  const n = Math.min(pair.pred.length, pair.ref.length);
  if (!n) return { refused: 'empty-series' };
  const pred = pair.pred.slice(0, n).map((x) => (x == null ? null : x));
  const unmapped = new Map();
  const ref = pair.ref.slice(0, n).map((x) => {
    const m = mapReference(x);
    if (m == null && x != null) bump(unmapped, x.trim().toUpperCase().slice(0, 12));
    return m;
  });
  const maskedPred = pred.map((x, i) => (ref[i] == null ? null : x));
  const maskedRef = ref.map((x, i) => (pred[i] == null ? null : x));
  return {
    refused: null,
    set: typeof pair.set === 'string' ? pair.set : null,
    pageCheck: typeof pair.pageCheck === 'boolean' ? pair.pageCheck : null,
    epochs: n,
    cut,
    predUnscored: pred.filter((x) => x == null).length,
    refUnscored: ref.filter((x) => x == null).length,
    unmapped,
    arms: {
      shipped: { p: summaries(pred), r: summaries(ref) },
      masked: { p: summaries(maskedPred), r: summaries(maskedRef) }
    }
  };
}

/* ── statistics ──────────────────────────────────────────────────────────────────────────────── */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (a) => a.reduce((p, x) => p + x, 0) / a.length;
const r3 = (x) => (x == null || !isFinite(x) ? null : +x.toFixed(3));

function medianOf(a) {
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Wilson 95 % interval of k of n, in percent. */
export function wilson(k, n) {
  if (!n) return { k, n, pct: null, lo: null, hi: null };
  const z = 1.959964,
    p = k / n,
    den = 1 + (z * z) / n,
    mid = (p + (z * z) / (2 * n)) / den,
    half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return { k, n, pct: 100 * p, lo: 100 * Math.max(0, mid - half), hi: 100 * Math.min(1, mid + half) };
}

function ranks(a) {
  const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const out = new Array(a.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) out[idx[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation with average ranks. `null` under 3 pairs or when one series is constant. */
export function spearman(x, y) {
  if (x.length < 3 || x.length !== y.length) return null;
  const a = ranks(x),
    b = ranks(y),
    ma = mean(a),
    mb = mean(b);
  let sab = 0,
    saa = 0,
    sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) * (a[i] - ma);
    sbb += (b[i] - mb) * (b[i] - mb);
  }
  if (!(saa > 0) || !(sbb > 0)) return null;
  return sab / Math.sqrt(saa * sbb);
}

/** Percentile interval of the mean and of the mean absolute value of `d`, over resampled nights. */
export function bootstrap(d, seed) {
  const rnd = mulberry32(seed),
    n = d.length,
    means = new Array(BOOT),
    maes = new Array(BOOT);
  for (let b = 0; b < BOOT; b++) {
    let s = 0,
      sa = 0;
    for (let i = 0; i < n; i++) {
      const v = d[Math.floor(rnd() * n)];
      s += v;
      sa += Math.abs(v);
    }
    means[b] = s / n;
    maes[b] = sa / n;
  }
  means.sort((x, y) => x - y);
  maes.sort((x, y) => x - y);
  const lo = Math.floor(0.025 * BOOT),
    hi = Math.ceil(0.975 * BOOT) - 1;
  return { bias: [means[lo], means[hi]], mae: [maes[lo], maes[hi]] };
}

/** Bias, limits of agreement and absolute error of a list of differences. */
export function agreement(d) {
  const n = d.length;
  if (!n) return { n, bias: null, sd: null, loaLow: null, loaHigh: null, mae: null, medianAe: null };
  const bias = mean(d);
  const sd = n < 2 ? null : Math.sqrt(d.reduce((p, x) => p + (x - bias) * (x - bias), 0) / (n - 1));
  const abs = d.map((x) => Math.abs(x));
  return {
    n,
    bias,
    sd,
    loaLow: sd == null ? null : bias - 1.96 * sd,
    loaHigh: sd == null ? null : bias + 1.96 * sd,
    mae: mean(abs),
    medianAe: medianOf(abs)
  };
}

/** The pooled table of one summary in one arm. */
export function keyTable(nights, spec, arm, seed) {
  const d = [],
    pv = [],
    rv = [],
    predReasons = new Map(),
    refReasons = new Map();
  let both = 0,
    refOnly = 0,
    predOnly = 0,
    neither = 0,
    refZero = 0;
  for (const nt of nights) {
    const p = nt.arms[arm].p.value[spec.key],
      r = nt.arms[arm].r.value[spec.key];
    if (p == null) bump(predReasons, nt.arms[arm].p.reason[spec.key]);
    if (r == null) bump(refReasons, nt.arms[arm].r.reason[spec.key]);
    if (p == null && r == null) neither++;
    else if (p == null) refOnly++;
    else if (r == null) predOnly++;
    else if (spec.relative && r === 0) refZero++;
    else {
      both++;
      d.push(spec.relative ? (100 * (p - r)) / r : p - r);
      pv.push(p);
      rv.push(r);
    }
  }
  const refValued = both + refOnly;
  const t = {
    key: spec.key,
    unit: spec.unit,
    margin: spec.margin,
    primary: spec.primary,
    both,
    refOnly,
    predOnly,
    neither,
    refZero,
    coveragePct: refValued ? r3((100 * both) / refValued) : null,
    predReasons: Object.fromEntries([...predReasons].sort()),
    refReasons: Object.fromEntries([...refReasons].sort()),
    small: both < SMALL_CELL,
    stats: null
  };
  if (t.small) return t;
  const a = agreement(d),
    inside = wilson(d.filter((x) => Math.abs(x) <= spec.margin + 1e-9).length, both),
    bs = bootstrap(d, seed),
    rho = spearman(pv, rv);
  t.stats = {
    bias: r3(a.bias),
    biasLow: r3(bs.bias[0]),
    biasHigh: r3(bs.bias[1]),
    sd: r3(a.sd),
    loaLow: r3(a.loaLow),
    loaHigh: r3(a.loaHigh),
    mae: r3(a.mae),
    maeLow: r3(bs.mae[0]),
    maeHigh: r3(bs.mae[1]),
    medianAe: r3(a.medianAe),
    rho: r3(rho),
    inside: inside.k,
    insidePct: r3(inside.pct),
    insideLow: r3(inside.lo),
    insideHigh: r3(inside.hi)
  };
  return t;
}

/** The rule of the pre-statement for one table: `agrees` is true, false, or null for too few nights. */
export function keyRule(t) {
  const refValued = t.both + t.refOnly;
  if (refValued < RULE.minNights) return { agrees: null, why: ['under-' + RULE.minNights + '-nights-with-a-reference-value'] };
  if ((100 * t.both) / refValued < RULE.coverMin) return { agrees: false, why: ['coverage'] };
  if (t.both < RULE.minNights || !t.stats) return { agrees: null, why: ['under-' + RULE.minNights + '-nights-with-two-values'] };
  const why = [];
  if (t.stats.insidePct < RULE.insideMin) why.push('inside-share');
  if (t.stats.insideLow < RULE.insideLowerMin) why.push('inside-lower-bound');
  if (Math.abs(t.stats.bias) > RULE.biasShare * t.margin) why.push('bias');
  return { agrees: why.length === 0, why };
}

/* ── the run ─────────────────────────────────────────────────────────────────────────────────── */
function tablesOf(nights) {
  const out = {};
  for (const arm of ARMS) {
    out[arm] = {};
    KEYS.forEach((spec, i) => {
      const t = keyTable(nights, spec, arm, SEED + i);
      t.rule = keyRule(t);
      out[arm][spec.key] = t;
    });
  }
  return out;
}

/** Reads the pairs and makes the pooled tables. `pairs` is a list of parsed lines, or of `{bad: true}`. */
export function runStudy(pairs) {
  const nights = [],
    refused = new Map(),
    unmapped = new Map();
  for (const p of pairs) {
    const nt = p && p.bad ? { refused: 'line-not-json' } : scoreNight(p);
    if (nt.refused) bump(refused, nt.refused);
    else {
      nights.push(nt);
      for (const [k, v] of nt.unmapped) unmapped.set(k, unmapped.has(k) ? unmapped.get(k) + v : v);
    }
  }
  const sets = [...new Set(nights.map((n) => (n.set == null ? '(no set name)' : n.set)))].sort();
  const bySet = {};
  if (sets.length > 1) for (const s of sets) bySet[s] = tablesOf(nights.filter((n) => (n.set == null ? '(no set name)' : n.set) === s));
  const sum = (f) => nights.reduce((p, n) => p + f(n), 0);
  return {
    pairs: pairs.length,
    scored: nights.length,
    refused: Object.fromEntries([...refused].sort()),
    refusedCount: pairs.length - nights.length,
    keysMatch: keysMatch(),
    pageCheck: { passed: nights.filter((n) => n.pageCheck === true).length, failed: nights.filter((n) => n.pageCheck === false).length, absent: nights.filter((n) => n.pageCheck === null).length },
    census: {
      epochs: sum((n) => n.epochs),
      predUnscored: sum((n) => n.predUnscored),
      refUnscored: sum((n) => n.refUnscored),
      nightsCut: nights.filter((n) => n.cut > 0).length,
      unmappedLabels: Object.fromEntries([...unmapped].sort()),
      nightsBySet: Object.fromEntries(sets.map((s) => [s, nights.filter((n) => (n.set == null ? '(no set name)' : n.set) === s).length]))
    },
    tables: tablesOf(nights),
    bySet
  };
}

/** The status of the run by the rule of the pre-statement. The arm `shipped` decides. */
export function judge(run) {
  const base = { pairs: run ? run.pairs : 0, scored: run ? run.scored : 0, primary: [], failed: [], open: [] };
  if (!run || !run.scored) return { ...base, status: 'NOT_RUN', reason: 'no pair scored' };
  const prim = KEYS.filter((k) => k.primary).map((k) => ({ key: k.key, agrees: run.tables.shipped[k.key].rule.agrees, why: run.tables.shipped[k.key].rule.why }));
  const failed = prim.filter((p) => p.agrees === false).map((p) => p.key),
    open = prim.filter((p) => p.agrees === null).map((p) => p.key);
  const out = { ...base, primary: prim, failed, open };
  if (!run.keysMatch) return { ...out, status: 'UNKNOWN', reason: 'the keys of the tool are not the keys of the shipped function' };
  if (run.pageCheck.failed) return { ...out, status: 'UNKNOWN', reason: 'the values of the page differ from the values of the tool on ' + run.pageCheck.failed + ' night(s)' };
  if ((100 * run.refusedCount) / run.pairs > REFUSED_MAX_PCT)
    return { ...out, status: 'UNKNOWN', reason: run.refusedCount + ' of ' + run.pairs + ' pairs were refused, above ' + REFUSED_MAX_PCT + ' %' };
  if (run.scored < RULE.minNights) return { ...out, status: 'UNDERPOWERED', reason: run.scored + ' nights scored, under ' + RULE.minNights };
  if (failed.length) return { ...out, status: 'FAIL', reason: 'primary summaries that do not agree: ' + failed.join(', ') };
  if (open.length) return { ...out, status: 'UNDERPOWERED', reason: 'primary summaries with too few nights: ' + open.join(', ') };
  return { ...out, status: 'PASS', reason: null };
}

export function verdictObject(j, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'eeg-night-summary-study',
    status: j.status,
    scope: 'internal',
    population: {
      checked: j.status === 'NOT_RUN' ? 0 : j.scored,
      eligible: j.pairs,
      excluded: j.status === 'NOT_RUN' ? j.pairs : j.pairs - j.scored
    },
    criterion: {
      name: 'primary night summaries that do not agree with the reference (TST, SE, latencySleepMin, wasoMin)',
      threshold: 0,
      unit: 'summaries',
      direction: 'lte'
    },
    result: j.status === 'NOT_RUN' ? null : { failed: j.failed.length, primary: j.primary },
    evidence: [TOOL, PRE],
    reason: j.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/* ── made-up nights, for the self-test and the sample ────────────────────────────────────────── */
function rep(name, n) {
  return new Array(n).fill(name);
}

/** One made-up night of four sleep cycles. It is not a model of sleep. */
export function synthNight(rnd) {
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  let s = rep('wake', ri(10, 40));
  for (let c = 0; c < 4; c++) s = s.concat(rep('light', ri(40, 80)), rep('deep', ri(20, 40)), rep('light', ri(10, 30)), rep('REM', ri(10, 40)), rep('wake', ri(1, 4)));
  return s.concat(rep('light', ri(10, 20)), rep('wake', ri(5, 20)));
}

function synthPairs(n, seed, change) {
  const rnd = mulberry32(seed),
    out = [];
  for (let i = 0; i < n; i++) {
    const ref = synthNight(rnd);
    out.push({ set: i % 2 ? 'made-up-b' : 'made-up-a', pred: change ? change(ref.slice(), rnd) : ref.slice(), ref });
  }
  return out;
}

export function verdictSample() {
  return verdictObject(judge(runStudy(synthPairs(40, SEED, null))), {
    commit: null,
    commitReason: '--verdict-sample: made-up nights, no code identity claimed',
    at: '2026-12-18T00:00:00Z'
  });
}

/* ── the report ──────────────────────────────────────────────────────────────────────────────── */
const f = (x, w) => (x == null ? '—' : String(x)).padStart(w);

function renderTables(tables, arm) {
  const out = [];
  out.push(
    '  ' +
      'summary'.padEnd(18) +
      f('both', 5) +
      f('refOnly', 8) +
      f('predOnly', 9) +
      f('cover%', 8) +
      f('bias', 9) +
      f('LoA low', 9) +
      f('LoA high', 9) +
      f('MAE', 8) +
      f('rho', 7) +
      f('inside%', 8) +
      f('low', 7) +
      '  rule'
  );
  for (const spec of KEYS) {
    const t = tables[arm][spec.key],
      s = t.stats,
      rule = t.rule.agrees === true ? 'agrees' : t.rule.agrees === false ? 'does not agree: ' + t.rule.why.join(', ') : 'too few nights';
    out.push(
      '  ' +
        (spec.key + (spec.primary ? ' *' : '')).padEnd(18) +
        f(t.both, 5) +
        f(t.refOnly, 8) +
        f(t.predOnly, 9) +
        f(t.coveragePct, 8) +
        (s ? f(s.bias, 9) + f(s.loaLow, 9) + f(s.loaHigh, 9) + f(s.mae, 8) + f(s.rho, 7) + f(s.insidePct, 8) + f(s.insideLow, 7) : '   (fewer than ' + SMALL_CELL + ' nights: no value)') +
        '  ' +
        rule
    );
  }
  return out;
}

export function render(run, j) {
  const out = [];
  out.push('EEG night summaries against a laboratory scoring (study 1)');
  out.push('pairs ' + run.pairs + ' · scored ' + run.scored + ' · refused ' + run.refusedCount + ' ' + JSON.stringify(run.refused));
  out.push(
    'epochs ' +
      run.census.epochs +
      ' · unscored by the shipped path ' +
      run.census.predUnscored +
      ' · unscored by the reference ' +
      run.census.refUnscored +
      ' · nights cut at the end ' +
      run.census.nightsCut
  );
  out.push('nights by set ' + JSON.stringify(run.census.nightsBySet));
  out.push('check of the page values: passed ' + run.pageCheck.passed + ' · failed ' + run.pageCheck.failed + ' · not stated ' + run.pageCheck.absent);
  out.push('reference labels read as unscored ' + JSON.stringify(run.census.unmappedLabels));
  out.push('difference = predicted minus reference. * marks a primary summary. Margins: ' + KEYS.map((k) => k.key + ' ' + k.margin + ' ' + k.unit).join('; '));
  for (const arm of ARMS) {
    out.push('');
    out.push(arm === 'shipped' ? 'arm shipped (the series as the page reads it; this arm decides)' : 'arm masked (an epoch unscored on one side is unscored on both; report only)');
    for (const l of renderTables(run.tables, arm)) out.push(l);
  }
  for (const s of Object.keys(run.bySet)) {
    out.push('');
    out.push('set ' + s + ' · arm shipped (report only)');
    for (const l of renderTables(run.bySet[s], 'shipped')) out.push(l);
  }
  out.push('');
  out.push('absent values, arm shipped, by reason:');
  for (const spec of KEYS) {
    const t = run.tables.shipped[spec.key];
    if (Object.keys(t.predReasons).length || Object.keys(t.refReasons).length || t.refZero)
      out.push('  ' + spec.key.padEnd(16) + ' predicted ' + JSON.stringify(t.predReasons) + ' · reference ' + JSON.stringify(t.refReasons) + (t.refZero ? ' · reference value 0: ' + t.refZero : ''));
  }
  out.push('');
  out.push('status: ' + j.status + (j.reason ? ' — ' + j.reason : ''));
  return out.join('\n');
}

/* ── the shipped path on one EDF file ────────────────────────────────────────────────────────── */
function stageEdf(file, channel) {
  const ctx = makeIngestRealm();
  STAGE_FILES.forEach((sf, i) => {
    if (!ctx[STAGE_GLOBALS[i]]) vm.runInContext(DexBuild.classicify(readFileSync(join(ROOT, sf), 'utf8')), ctx, { filename: sf });
  });
  for (const g of STAGE_GLOBALS) if (!ctx[g]) throw new Error(TOOL + ': the stage module ' + g + ' did not load');
  const modelText = readFileSync(join(ROOT, MODEL_FILE));
  const model = JSON.parse(modelText.toString('utf8'));
  const res = ctx.EEGDSP.ingestEDF(toArrayBuffer(readFileSync(file)), channel ? { channel } : {});
  if (!res || !res.ok) return { pred: null, refused: res && res.reason ? String(res.reason) : 'ingest-failed' };
  /* `compute` is the call of the page: it hands the frame of the reader to `analyze` with the range of the header. */
  const out = ctx.EEGDSP.compute(res, { model });
  if (!out || out.err || !Array.isArray(out.hypnogram)) return { pred: null, refused: out && out.err ? String(out.err) : 'compute-failed' };
  const pred = out.hypnogram.map((h) => (h.stage == null ? null : h.stage));
  const mine = summaries(pred).value;
  return {
    pred,
    refused: null,
    /* The 12 values that the page shows for this file equal the 12 values that this tool computes from the series. */
    pageCheck: !!out.architecture && KEYS.every((k) => (out.architecture[k.key] == null ? null : out.architecture[k.key]) === mine[k.key]),
    epochs: out.hypnogram.length,
    epochSec: out.epochSec,
    fs: res.fs,
    channel: res.channel,
    channelRule: res.channelRule,
    modelSha256: createHash('sha256').update(modelText).digest('hex')
  };
}

/* ── self-test ───────────────────────────────────────────────────────────────────────────────── */
function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass++;
      console.log('  ✓ ' + name);
    } else {
      fail++;
      console.log('  ✗ ' + name + (detail === undefined ? '' : '  — ' + detail));
    }
  };
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol === undefined ? 1e-9 : tol);
  console.log('eeg-night-summary-study · self-test (made-up series only)\n');

  // 1 · the shipped function and a hand count
  ok('shipped function: the keys of the tool are its 12 keys', keysMatch() && KEYS.length === 12);
  const A = [].concat(rep('wake', 10), rep('light', 20), rep('deep', 10), rep('wake', 4), rep('REM', 20), rep('wake', 6));
  const a = summaries(A).value;
  ok(
    'known night: the 12 values equal the hand count',
    a.TST === 0.417 &&
      a.SE === 71.4 &&
      a.wakePct === 28.6 &&
      a.lightPct === 40 &&
      a.deepPct === 20 &&
      a.remPct === 40 &&
      a.latencySleepMin === 5 &&
      a.latencyRemMin === 17 &&
      a.wasoMin === 2 &&
      a.awakenings === 1 &&
      a.stageShifts === 5 &&
      a.remPeriods === 1,
    JSON.stringify(a)
  );
  const e = summaries([]);
  ok(
    'known night: an empty series gives 12 absent values, each with a reason',
    KEYS.every((k) => e.value[k.key] === null && typeof e.reason[k.key] === 'string' && e.reason[k.key].length > 0)
  );

  // 2 · the reference labels
  ok('labels: W, N1, N2, N3, N4 and R map to the four classes', ['W', 'N1', 'N2', 'N3', 'N4', 'R', ' n2 ', 'rem'].map(mapReference).join() === 'wake,light,light,deep,deep,REM,light,REM');
  ok(
    'labels: the four names map to themselves',
    NAMES.every((n) => mapReference(n) === n)
  );
  ok('labels: an unknown string and null are unscored', mapReference('M') === null && mapReference('?') === null && mapReference(null) === null && mapReference('') === null);
  ok('labels: a number in the reference refuses the night', scoreNight({ pred: A, ref: A.map(() => 2) }).refused === 'reference-label-not-a-string');
  ok('labels: a number in the predicted series refuses the night', scoreNight({ pred: A.map(() => 1), ref: A }).refused === 'predicted-label-not-a-string');

  // 3 · the two series of a night
  const cut2 = scoreNight({ pred: A.concat(['wake', 'wake']), ref: A });
  ok('alignment: a difference of 2 epochs is cut to the shorter series', cut2.refused === null && cut2.epochs === A.length && cut2.cut === 2);
  ok('alignment: a difference of 3 epochs refuses the night', scoreNight({ pred: A.concat(['wake', 'wake', 'wake']), ref: A }).refused === 'series-lengths-differ');
  ok(
    'alignment: a pair with one series, and an empty pair, are refused',
    scoreNight({ pred: A }).refused === 'pair-without-two-series' && scoreNight({ pred: [], ref: [] }).refused === 'empty-series'
  );
  const B = A.map((x, i) => (i >= 40 && i < 44 ? 'light' : x));
  const nb = scoreNight({ pred: B, ref: A.map((x) => ({ wake: 'W', light: 'N2', deep: 'N3', REM: 'R' })[x]) });
  const dv = (k) => nb.arms.shipped.p.value[k] - nb.arms.shipped.r.value[k];
  ok(
    'difference: 4 wake epochs read as light give +2 min of sleep, -2 min of WASO and -1 awakening',
    near(dv('TST'), 0.033, 1e-9 + 0.0005) && dv('wasoMin') === -2 && dv('awakenings') === -1 && dv('latencySleepMin') === 0
  );
  const C = A.map((x, i) => (i < 3 ? null : x));
  const nc = scoreNight({ pred: C, ref: A.map((x, i) => (i === 20 ? 'M' : x)) });
  ok(
    'masked arm: an epoch unscored on one side is unscored on both',
    nc.predUnscored === 3 &&
      nc.refUnscored === 1 &&
      nc.unmapped.get('M') === 1 &&
      nc.arms.masked.p.value.TST === nc.arms.masked.r.value.TST &&
      nc.arms.shipped.p.value.TST !== nc.arms.shipped.r.value.TST,
    JSON.stringify([nc.arms.masked.p.value.TST, nc.arms.shipped.p.value.TST, nc.arms.shipped.r.value.TST])
  );
  const un = scoreNight({ pred: A.map((x, i) => (i === 5 ? 'N2' : x)), ref: A });
  ok(
    'refusal of the shipped function: an unknown predicted name leaves every value absent with its reason',
    un.refused === null && KEYS.every((k) => un.arms.shipped.p.value[k.key] === null && un.arms.shipped.p.reason[k.key] === 'unknown-stage-name')
  );

  // 4 · statistics
  const ag = agreement([1, 2, 3, 4, 5]);
  ok(
    'statistics: bias, SD, limits of agreement and absolute error of 1 to 5',
    ag.bias === 3 && near(ag.sd, Math.sqrt(2.5)) && near(ag.loaLow, 3 - 1.96 * Math.sqrt(2.5)) && near(ag.loaHigh, 3 + 1.96 * Math.sqrt(2.5)) && ag.mae === 3 && ag.medianAe === 3
  );
  const ag2 = agreement([-2, 2]);
  ok('statistics: a bias of 0 keeps its absolute error', ag2.bias === 0 && ag2.mae === 2 && near(ag2.sd, Math.sqrt(8)));
  ok(
    'statistics: rank correlation is 1, -1 and 0.8 on known orders',
    near(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1) && near(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1) && near(spearman([1, 2, 3, 4], [1, 3, 2, 4]), 0.8)
  );
  ok('statistics: rank correlation is absent for a constant series and under 3 pairs', spearman([1, 2, 3], [5, 5, 5]) === null && spearman([1, 2], [1, 2]) === null);
  ok('statistics: rank correlation gives tied values their average rank', near(spearman([1, 1, 2, 3], [1, 1, 2, 3]), 1) && near(spearman([1, 1, 2], [1, 2, 2]), 0.5));
  const w = wilson(8, 10);
  ok('statistics: the Wilson interval of 8 of 10 is 49.0 to 94.3', near(w.pct, 80) && near(w.lo, 49.0, 0.05) && near(w.hi, 94.3, 0.05) && wilson(0, 0).pct === null);
  const b1 = bootstrap([1, 2, 3, 4, 5, 6, 7, 8], 7),
    b2 = bootstrap([1, 2, 3, 4, 5, 6, 7, 8], 7);
  ok(
    'statistics: the resampled interval repeats for one seed and holds the mean',
    b1.bias[0] === b2.bias[0] && b1.bias[1] === b2.bias[1] && b1.bias[0] < 4.5 && b1.bias[1] > 4.5 && b1.mae[0] <= b1.mae[1]
  );

  // 5 · one table and its rule
  const fake = (p, r) => ({
    arms: {
      shipped: {
        p: { value: { TST: p, stageShifts: p }, reason: { TST: 'made-up-reason', stageShifts: 'made-up-reason' } },
        r: { value: { TST: r, stageShifts: r }, reason: { TST: 'made-up-reason', stageShifts: 'made-up-reason' } }
      }
    }
  });
  const TSTK = KEYS[0],
    SHK = KEYS.find((k) => k.key === 'stageShifts');
  const t1 = keyTable([fake(7.5, 7), fake(6.4, 7), fake(7, 7), fake(7.6, 7), fake(8, 7), fake(null, 7), fake(7, null), fake(null, null)], TSTK, 'shipped', 1);
  ok(
    'table: the four counts of presence, the reasons and the coverage',
    t1.both === 5 && t1.refOnly === 1 && t1.predOnly === 1 && t1.neither === 1 && near(t1.coveragePct, 83.333, 0.001) && t1.predReasons['made-up-reason'] === 2 && t1.refReasons['made-up-reason'] === 2
  );
  ok('table: a difference equal to the margin is inside, a larger one is outside', t1.stats.inside === 2 && t1.stats.insidePct === 40, JSON.stringify(t1.stats));
  const t2 = keyTable([fake(110, 100), fake(80, 100), fake(100, 100), fake(130, 100), fake(100, 100), fake(5, 0)], SHK, 'shipped', 1);
  ok(
    'table: a relative summary reads the difference in percent of the reference, and counts a reference of 0 apart',
    t2.both === 5 && t2.refZero === 1 && t2.stats.bias === 4 && t2.stats.inside === 4
  );
  const t3 = keyTable([fake(7, 7), fake(7, 7), fake(7, 7), fake(7, 7)], TSTK, 'shipped', 1);
  ok('table: a cell with fewer than 5 nights gives its count and no value', t3.both === 4 && t3.small === true && t3.stats === null);
  const many = (n, dfn, miss) => {
    const rows = [];
    for (let i = 0; i < n; i++) rows.push(fake(i < miss ? null : 7 + dfn(i), 7));
    return keyTable(rows, TSTK, 'shipped', 1);
  };
  ok('rule: 40 nights with no difference agree', keyRule(many(40, () => 0, 0)).agrees === true);
  ok('rule: 29 nights are too few', keyRule(many(29, () => 0, 0)).agrees === null);
  ok(
    'rule: a coverage under 90 % does not agree',
    keyRule(many(40, () => 0, 5)).agrees === false && keyRule(many(40, () => 0, 5)).why[0] === 'coverage' && keyRule(many(40, () => 0, 4)).agrees === true
  );
  ok('rule: an inside share under 80 % does not agree', keyRule(many(40, (i) => (i < 10 ? (i % 2 ? 1 : -1) : 0), 0)).why.includes('inside-share'));
  ok('rule: an inside share of 80 % with a lower bound under 70 % does not agree', keyRule(many(40, (i) => (i < 8 ? (i % 2 ? 1 : -1) : 0), 0)).why.join() === 'inside-lower-bound');
  ok('rule: a bias above half the margin does not agree', keyRule(many(40, () => 0.3, 0)).why.join() === 'bias' && keyRule(many(40, () => 0.25, 0)).agrees === true);

  // 6 · the run, the status and the report
  const same = runStudy(synthPairs(40, 11, null));
  const jSame = judge(same);
  ok(
    'run: 40 made-up nights with equal series give no difference and PASS',
    jSame.status === 'PASS' && KEYS.every((k) => same.tables.shipped[k.key].stats.mae === 0 && same.tables.shipped[k.key].rule.agrees === true),
    jSame.reason
  );
  const late = runStudy(
    synthPairs(40, 11, (s) => {
      const first = s.findIndex((x) => x !== 'wake');
      for (let i = first; i < first + 60; i++) s[i] = 'wake';
      return s;
    })
  );
  const jLate = judge(late);
  ok(
    'run: 60 epochs of sleep read as wake at onset give +30 min of latency and FAIL on that summary',
    jLate.status === 'FAIL' && jLate.failed.includes('latencySleepMin') && late.tables.shipped.latencySleepMin.stats.bias === 30,
    jLate.reason + ' ' + JSON.stringify(late.tables.shipped.latencySleepMin.stats)
  );
  ok('status: 29 nights are UNDERPOWERED', judge(runStudy(synthPairs(29, 11, null))).status === 'UNDERPOWERED');
  ok('status: no pair is NOT_RUN', judge(runStudy([])).status === 'NOT_RUN' && judge(null).status === 'NOT_RUN');
  const withBad = synthPairs(40, 11, null).concat([{ bad: true }, { bad: true }, { pred: ['wake'] }]);
  const jBad = judge(runStudy(withBad));
  ok(
    'status: more than 5 % of refused pairs is UNKNOWN, with the count of each reason',
    jBad.status === 'UNKNOWN' && runStudy(withBad).refused['line-not-json'] === 2 && runStudy(withBad).refused['pair-without-two-series'] === 1
  );
  ok('status: 2 refused pairs of 42 keep the decision', judge(runStudy(synthPairs(40, 11, null).concat([{ bad: true }, { bad: true }]))).status === 'PASS');
  const pc = synthPairs(40, 11, null).map((p, i) => ({ ...p, pageCheck: i !== 7 }));
  ok(
    'status: one night with a failed check of the page values is UNKNOWN',
    judge(runStudy(pc)).status === 'UNKNOWN' && runStudy(pc).pageCheck.failed === 1 && runStudy(pc).pageCheck.passed === 39 && same.pageCheck.absent === 40
  );
  ok('run: two set names give one table for each set', Object.keys(same.bySet).join() === 'made-up-a,made-up-b' && same.bySet['made-up-a'].shipped.TST.both === 20);
  const named = synthPairs(40, 11, null).map((p, i) => ({ ...p, id: 'SECRET-NIGHT-' + i, file: '/secret/path/' + i }));
  const rn = runStudy(named);
  const text = render(rn, judge(rn)) + JSON.stringify({ run: rn, verdict: verdictObject(judge(rn), { commit: null, commitReason: 'self-test', at: '2026-12-18T00:00:00Z' }) });
  ok('report: no field of a pair but the set name reaches the text or the JSON', !/SECRET|secret/.test(text) && /made-up-a/.test(text));
  ok('report: the text names the status and marks the four primary summaries', /status: PASS/.test(text) && render(rn, judge(rn)).split(' * ').length - 1 >= 4);
  const vs = verdictSample();
  ok(
    'verdict: the sample is a valid object with status PASS over 40 made-up nights',
    vs.schema === 'tepna.verdict/1' && vs.status === 'PASS' && vs.population.checked === 40 && vs.population.eligible === 40
  );
  const vn = verdictObject(judge(null), { commit: null, commitReason: 'self-test', at: '2026-12-18T00:00:00Z' });
  ok('verdict: NOT_RUN has no checked night and a reason', vn.status === 'NOT_RUN' && vn.population.checked === 0 && typeof vn.reason === 'string');

  console.log('\n  ⚠ No figure of the stager on a real night is in this output. The self-test proves the scoring, not the summaries.');
  if (fail) {
    console.log('\n' + fail + ' of ' + (pass + fail) + ' selftests FAILED');
    return 1;
  }
  console.log('\nall ' + pass + ' selftests passed');
  return 0;
}

/* ── main ────────────────────────────────────────────────────────────────────────────────────── */
const VALUED = ['--pairs', '--stage-edf', '--channel'];
const BOOLEAN = ['--selftest', '--verdict-sample', '--json'];

function main(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (VALUED.includes(argv[i])) i++;
    else if (!BOOLEAN.includes(argv[i])) {
      console.error(TOOL + ': unknown argument ' + argv[i] + '. Known: ' + VALUED.concat(BOOLEAN).join(' '));
      return 2;
    }
  }
  const has = (x) => argv.includes(x);
  const val = (x) => (argv.indexOf(x) >= 0 ? argv[argv.indexOf(x) + 1] : null);
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  if (val('--stage-edf')) {
    if (!existsSync(val('--stage-edf'))) {
      console.error(TOOL + ': --stage-edf file does not exist');
      return 2;
    }
    console.log(JSON.stringify(stageEdf(val('--stage-edf'), val('--channel'))));
    return 0;
  }
  const json = has('--json');
  const file = val('--pairs');
  if (!file) {
    const v = verdictObject(judge(null));
    if (json) console.log(JSON.stringify(v, null, 2));
    else console.log('⊘ NOT RUN: no pair file named. Give --pairs FILE. A skip is not a pass.');
    return 0;
  }
  if (!existsSync(file)) {
    console.error(TOOL + ': --pairs file does not exist');
    return 2;
  }
  const bytes = readFileSync(file);
  const pairs = bytes
    .toString('utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { bad: true };
      }
    });
  const run = runStudy(pairs);
  const j = judge(run);
  const v = verdictObject(j);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (json) console.log(JSON.stringify({ pairFileSha256: digest, run, verdict: v }, null, 2));
  else {
    console.log(render(run, j));
    console.log('pair file SHA-256 ' + digest);
  }
  return exitFor(v.status);
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
