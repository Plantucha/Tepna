#!/usr/bin/env node
/*
 * tools/oxydex-solo-nights-read.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE OXYDEX STAGE NETWORK ON NIGHTS SCORED ALONE — one pre-stated read of Challenge 2018.
 *
 *   node tools/oxydex-solo-nights-read.mjs --tables <dir> --batched <dir> --full <model file>
 *   node tools/oxydex-solo-nights-read.mjs --selftest [--full <model file>]
 *   node tools/oxydex-solo-nights-read.mjs --verdict-sample
 *
 * Two arms on the same nights: the networks of the page on one night at a time, and the stored mean of
 * the same five networks from batches of nights. The alone arm runs `netMeanPosterior`. The page itself
 * runs `netOpen`, `netStep` and `netFinish`, and the selftest holds the two roads together. `--full`
 * names the same networks in full precision (`tools/klimbat-seqnet-convert.mjs`, storage f32). It
 * serves one count with no label: how many classes the half precision of the page moves. The method, its order and its stops are in the pre-statement
 * (PRE below). The tool opens no table until that text has stamps that verify, and until the text
 * names this file, the page's stager and the model file by SHA-256. It prints totals only: no night id
 * and no figure of one night.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOCKS_USED, netMeanPosterior, nightFromSeries, OXY_STAGE_POLICY, oxyNetStages, parseNet } from '../oxydex-stager.js';
import { isCliEntry } from './argv-guard.mjs';
import { verify } from './pre-statement-stamp.mjs';
import { halfToNumber } from './seqnet-infer.mjs';
import { nightFeatures } from './stage-lab-core.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/oxydex-solo-nights-read.mjs';
const PRE = 'pre-statements/2026-12-26-oxydex-solo-nights.md';
const MODEL = 'oxy-klimbat-feature-net-v0.4.0-f16.json';
/* The files whose bytes decide a figure. The text must name each one by its full SHA-256. */
export const NAMED = [TOOL, 'oxydex-stager.js', 'tools/seqnet-infer.mjs', 'tools/stage-lab-core.mjs', MODEL];

export const RULE = { NIGHTS: 994, TAG: 'oxy1', PREFIX: 'challenge~', PUBLIC_BATCHED: 0.475, MAX_CHANGED: 0.05, SEARCH_AT: 0.01, DRAWS: 2000, SEED: 1 };
const CLASSES = ['wake', 'light', 'deep', 'REM'];
const K = 4;

/** A stop of the pre-stated order. Its message holds counts and reasons, never a night. */
export class Stop extends Error {
  constructor(step, reason, share = null) {
    super(reason);
    this.step = step;
    this.share = share;
  }
}

/* ── readers ─────────────────────────────────────────────────────────────────────────────── */

/** A two-dimensional little-endian float `.npy`, row-major. Any other shape or type is an error. */
export function parseNpy(buf) {
  if (buf.length < 12 || buf.toString('latin1', 0, 6) !== '\x93NUMPY') throw new Error('not an npy file');
  const v1 = buf[6] === 1;
  const at = v1 ? 10 : 12;
  const len = v1 ? buf.readUInt16LE(8) : buf.readUInt32LE(8);
  const head = buf.toString('latin1', at, at + len);
  const descr = (/'descr':\s*'([^']+)'/.exec(head) || [])[1];
  const shape = (/'shape':\s*\((\d+),\s*(\d+)\)/.exec(head) || []).slice(1).map(Number);
  if (!/'fortran_order':\s*False/.test(head)) throw new Error('npy order is not row-major');
  if (shape.length !== 2) throw new Error('npy is not two-dimensional');
  const width = { '<f2': 2, '<f4': 4, '<f8': 8 }[descr];
  if (!width) throw new Error('npy type is not <f2, <f4 or <f8');
  const n = shape[0] * shape[1];
  if (buf.length !== at + len + n * width) throw new Error('npy length does not match its shape');
  const data = new Float64Array(n);
  const value = { 2: (o) => halfToNumber(buf.readUInt16LE(o)), 4: (o) => buf.readFloatLE(o), 8: (o) => buf.readDoubleLE(o) }[width];
  for (let i = 0; i < n; i++) data[i] = value(at + len + i * width);
  return { rows: shape[0], cols: shape[1], data };
}

/** The feature table of one night. The labels are not part of the answer: steps 1 and 2 use none. */
export function readTable(dir, id) {
  const meta = JSON.parse(readFileSync(join(dir, `${id}.${RULE.TAG}.json`), 'utf8'));
  if (meta.skipped) throw new Error('the table is marked as skipped');
  const { n, k, names } = meta;
  if (!Array.isArray(names) || names.length !== k) throw new Error('the column names do not match the width');
  const buf = readFileSync(join(dir, `${id}.${RULE.TAG}.f32`));
  if (!(n > 0) || buf.length !== n * k * 4) throw new Error('the table size does not match n by k');
  const X = new Float32Array(n * k);
  for (let i = 0; i < X.length; i++) X[i] = buf.readFloatLE(i * 4);
  return { X, k, n, names };
}

export function readLabels(dir, id, n) {
  const { labels } = JSON.parse(readFileSync(join(dir, `${id}.${RULE.TAG}.json`), 'utf8'));
  if (!Array.isArray(labels) || labels.length !== n) throw new Error('the label list does not match the epochs');
  if (labels.some((v) => v !== -1 && v !== 0 && v !== 1 && v !== 2 && v !== 3)) throw new Error('a label is outside -1 to 3');
  return Int8Array.from(labels);
}

/** The night ids of a folder, from its file names. */
export function listIds(dir, prefix, suffix) {
  return readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(suffix))
    .map((f) => f.slice(prefix.length, f.length - suffix.length))
    .sort();
}

/* ── the figures ─────────────────────────────────────────────────────────────────────────── */

export function argmaxRows(p, T) {
  const out = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    let b = 0;
    for (let c = 0; c < K; c++) {
      if (!Number.isFinite(p[t * K + c])) throw new Error('a posterior is not a finite number');
      if (p[t * K + c] > p[t * K + b]) b = c;
    }
    out[t] = b;
  }
  return out;
}

/** 1 where the page shows a stage. The rule is `OXY_STAGE_POLICY` of the page, read and not copied. */
export function shownEpochs(feat) {
  const T = feat.X.length / feat.k;
  const colsOf = (prefix) => feat.names.flatMap((nm, j) => (nm.startsWith(prefix) ? [j] : []));
  const shown = new Uint8Array(T);
  for (const rule of OXY_STAGE_POLICY.night) {
    const cols = colsOf(rule.prefix);
    let any = false;
    for (let t = 0; t < T && !any; t++) any = cols.some((j) => Number.isFinite(feat.X[t * feat.k + j]));
    if (!any) return { shown, nightReason: rule.reason };
  }
  const ruled = colsOf(OXY_STAGE_POLICY.epoch.prefix);
  for (let t = 0; t < T; t++) {
    const miss = ruled.filter((j) => !Number.isFinite(feat.X[t * feat.k + j])).length;
    shown[t] = miss / ruled.length >= OXY_STAGE_POLICY.epoch.threshold ? 0 : 1;
  }
  return { shown, nightReason: null };
}

export function confusion(labels, pred, keep = null) {
  const C = new Float64Array(K * K);
  for (let t = 0; t < labels.length; t++) if (labels[t] >= 0 && (!keep || keep[t])) C[labels[t] * K + pred[t]]++;
  return C;
}

const sum = (a) => a.reduce((s, v) => s + v, 0);
const rowSum = (C, r) => C[r * K] + C[r * K + 1] + C[r * K + 2] + C[r * K + 3];
const colSum = (C, c) => C[c] + C[K + c] + C[2 * K + c] + C[3 * K + c];

/** Cohen's kappa of a confusion table, or null where it is not defined. */
export function kappa(C) {
  const n = sum(C);
  if (!n) return null;
  let po = 0;
  let pe = 0;
  for (let c = 0; c < K; c++) {
    po += C[c * K + c] / n;
    pe += (rowSum(C, c) * colSum(C, c)) / (n * n);
  }
  return pe < 1 ? (po - pe) / (1 - pe) : null;
}

export function quantile(xs, q) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const h = (s.length - 1) * q;
  const lo = Math.floor(h);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (h - lo);
}

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pool(Cs, pick) {
  const C = new Float64Array(K * K);
  for (const i of pick) for (let j = 0; j < K * K; j++) C[j] += Cs[i][j];
  return C;
}

/** Both arms over nights drawn again. One draw picks the same nights for both arms. */
export function pairedIntervals(alone, batched, draws = RULE.DRAWS, seed = RULE.SEED) {
  const rnd = mulberry32(seed);
  const N = alone.length;
  const out = { alone: [], batched: [], difference: [] };
  let undefinedDraws = 0;
  for (const _ of Array(draws).keys()) {
    const pick = Array.from({ length: N }, () => Math.floor(rnd() * N));
    const a = kappa(pool(alone, pick));
    const b = kappa(pool(batched, pick));
    if (a === null || b === null) {
      undefinedDraws++;
      continue;
    }
    out.alone.push(a);
    out.batched.push(b);
    out.difference.push(a - b);
  }
  const mid = (xs) => [quantile(xs, 0.025), quantile(xs, 0.975)];
  return { alone: mid(out.alone), batched: mid(out.batched), difference: mid(out.difference), undefinedDraws };
}

export function armFigures(Cs) {
  const C = pool(Cs, Cs.keys());
  const nightly = Cs.filter((c) => [0, 1, 2, 3].filter((r) => rowSum(c, r) > 0).length > 1).map(kappa);
  const share = (a, b) => (b ? a / b : null);
  return {
    kappa: kappa(C),
    perNight: { q1: quantile(nightly, 0.25), median: quantile(nightly, 0.5), q3: quantile(nightly, 0.75), nights: nightly.length, leftOut: Cs.length - nightly.length },
    classes: CLASSES.map((name, c) => ({ name, recall: share(C[c * K + c], rowSum(C, c)), precision: share(C[c * K + c], colSum(C, c)) })),
    confusion: CLASSES.map((_, r) => Array.from(C.slice(r * K, r * K + K)))
  };
}

function view(labels, nights, keep, draws) {
  const of = (arm) => nights.map((n, i) => confusion(labels[i], n[arm], keep ? n.shown : null));
  const a = of('alone');
  const b = of('batched');
  const alone = armFigures(a);
  const batched = armFigures(b);
  const difference = alone.kappa === null || batched.kappa === null ? null : alone.kappa - batched.kappa;
  return { epochs: sum(a.map(sum)), nights: a.filter((c) => sum(c) > 0).length, alone, batched, difference, interval95: pairedIntervals(a, b, draws) };
}

/* ── the read, in the pre-stated order ───────────────────────────────────────────────────── */

/** The full-precision file must hold the same released networks, in the same order. */
export function fullModelFault(model, full) {
  const src = (m) => JSON.stringify((m.members || []).map((x) => x.sha256 || null));
  if (full.storage !== 'f32') return 'the full model file is not stored as f32';
  if (src(model).includes('null') || src(model) !== src(full)) return 'the full model file does not come from the same weight files';
  return null;
}

export function read({ tables, batched, model, full, rule = RULE, scoreAlone = netMeanPosterior }) {
  const parsed = parseNet(model);
  const fault = fullModelFault(model, full);
  if (fault) throw new Stop(1, fault);
  const parsedFull = parseNet(full);
  /* Step 1: names and sizes, with no label. Every night is checked before one is scored. */
  const ids = listIds(tables, '', `.${rule.TAG}.json`);
  const stored = new Set(listIds(batched, rule.PREFIX, '.npy'));
  const missing = ids.filter((id) => !stored.has(id)).length;
  if (ids.length !== rule.NIGHTS) throw new Stop(1, `the folder holds ${ids.length} tables, and the text says ${rule.NIGHTS}`);
  if (missing || stored.size !== ids.length) throw new Stop(1, `${missing} tables have no batched file, and ${stored.size} batched files stand beside ${ids.length} tables`);
  const faults = {};
  for (const id of ids) {
    try {
      const f = readTable(tables, id);
      const absent = parsed.names.filter((nm) => !f.names.includes(nm)).length;
      if (absent) throw new Error('the table does not hold all columns of the model file');
      const p = parseNpy(readFileSync(join(batched, `${rule.PREFIX}${id}.npy`)));
      if (p.cols !== K) throw new Error('the batched file does not hold four classes');
      if (p.rows !== f.n) throw new Error('the batched file and the table differ in epochs');
    } catch (e) {
      /* A system error message can hold a path, and a path holds a night. Its code does not. */
      const why = e.code || e.message;
      const key = e instanceof SyntaxError ? 'the table description is not valid JSON' : why;
      faults[key] = (faults[key] || 0) + 1; // absence-ok: a tally starts at zero, never a measured value
    }
  }
  if (Object.keys(faults).length)
    throw new Stop(
      1,
      Object.entries(faults)
        .map(([why, n]) => `${n} nights: ${why}`)
        .join('; ')
    );

  /* Step 2: both arms, with no label. */
  let epochs = 0;
  let changed = 0;
  let changedByHalf = 0;
  let notFinite = 0;
  let epochsNotShown = 0;
  const nightsNotShown = {};
  const nights = ids.map((id) => {
    const f = readTable(tables, id);
    const T = f.n;
    const posts = [scoreAlone(parsed, f).mean, parseNpy(readFileSync(join(batched, `${rule.PREFIX}${id}.npy`))).data, scoreAlone(parsedFull, f).mean];
    /* The first class wins every comparison with a value that is not a number, so one such value
       stops the read before a label opens. */
    if (posts.some((p) => p.some((v) => !Number.isFinite(v)))) {
      notFinite++;
      return null;
    }
    const [alone, stored, aloneFull] = posts.map((p) => argmaxRows(p, T));
    const n = { alone, batched: stored };
    const s = shownEpochs(f);
    n.shown = s.shown;
    if (s.nightReason) nightsNotShown[s.nightReason] = (nightsNotShown[s.nightReason] || 0) + 1; // absence-ok: a tally starts at zero, never a measured value
    epochs += T;
    for (let t = 0; t < T; t++) {
      if (n.alone[t] !== n.batched[t]) changed++;
      if (n.alone[t] !== aloneFull[t]) changedByHalf++;
      if (!n.shown[t]) epochsNotShown++;
    }
    return n;
  });
  if (notFinite) throw new Stop(2, `${notFinite} nights hold a mean posterior that is not a finite number`);
  const agreement = { epochs, changed, share: changed / epochs, changedByHalfPrecision: changedByHalf, epochsNotShown, nightsNotShown };
  if (agreement.share > rule.MAX_CHANGED)
    throw new Stop(
      2,
      `the two arms differ more than the plan expected: ${changed} of ${epochs} epochs change class (${(100 * agreement.share).toFixed(2)} %), and the plan expected at most ${100 * rule.MAX_CHANGED} %. Half precision alone changes ${changedByHalf} epochs`,
      agreement.share
    );

  /* Step 3: the labels, and the batched arm alone. */
  let labels;
  try {
    labels = ids.map((id, i) => readLabels(tables, id, nights[i].alone.length));
  } catch (e) {
    throw new Stop(3, e.code || e.message);
  }
  const again = kappa(
    pool(
      nights.map((n, i) => confusion(labels[i], n.batched)),
      nights.keys()
    )
  );
  if (again === null || Math.round(again * 1000) !== Math.round(rule.PUBLIC_BATCHED * 1000))
    throw new Stop(3, `the batched arm gives ${again === null ? 'no kappa' : again.toFixed(4)}, and the public figure is ${rule.PUBLIC_BATCHED}`);

  /* Step 4: the figures. */
  const all = view(labels, nights, false, rule.DRAWS);
  return { nights: ids.length, agreement, allEpochs: all, shownEpochs: view(labels, nights, true, rule.DRAWS), epochsWithNoStage: epochs - all.epochs };
}

/* ── verdict ─────────────────────────────────────────────────────────────────────────────── */

export function verdictObject(outcome, { commit, commitReason, at } = {}) {
  const { figures, stop, rule = RULE } = outcome;
  const d = figures ? Math.abs(figures.allEpochs.difference) : null;
  const status = stop ? 'UNKNOWN' : d <= rule.SEARCH_AT ? 'PASS' : 'FAIL';
  return makeVerdict({
    gate: 'oxydex-solo-nights-read',
    status,
    scope: 'internal',
    population: { checked: stop ? 0 : figures.nights, eligible: rule.NIGHTS, excluded: stop ? rule.NIGHTS : rule.NIGHTS - figures.nights },
    criterion: { name: 'size of the kappa difference, nights scored alone minus batches', threshold: rule.SEARCH_AT, unit: 'kappa', direction: 'lte' },
    result: stop
      ? { stoppedAtStep: stop.step, shareOfEpochsChanged: stop.share }
      : { size: d, difference: figures.allEpochs.difference, alone: figures.allEpochs.alone.kappa, batched: figures.allEpochs.batched.kappa },
    evidence: [TOOL, PRE],
    reason: stop ? `stopped at step ${stop.step}: ${stop.message}` : status === 'FAIL' ? 'the difference is above the size that starts the search for a cause' : null,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

function sampleFigures() {
  const C = [Float64Array.from([8, 2, 0, 0, 1, 9, 1, 1, 0, 1, 7, 0, 0, 2, 0, 8])];
  const arm = armFigures(C);
  return { nights: RULE.NIGHTS, allEpochs: { alone: arm, batched: arm, difference: 0 } };
}

export function verdictSample() {
  return verdictObject({ figures: sampleFigures() }, { commit: null, commitReason: '--verdict-sample: a made-up table, no code identity claimed', at: '2026-12-26T00:00:00Z' });
}

/* ── the lock ────────────────────────────────────────────────────────────────────────────── */

/** Null when the text allows the read, else the reason. */
export function lockRefusal(fullPath, root = ROOT, check = verify) {
  const p = join(root, PRE);
  if (!existsSync(p)) return `the pre-statement ${PRE} is absent`;
  const text = readFileSync(p, 'utf8');
  if (!existsSync(fullPath)) return 'the file that --full names is absent';
  for (const [f, path] of [...NAMED.map((x) => [x, join(root, x)]), ['the file that --full names', fullPath]]) {
    const h = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (!text.includes(h)) return `the pre-statement does not name the present bytes of ${f}`;
  }
  const { verdict, rows } = check([p]);
  if (verdict.status === 'PASS') return null;
  return `the stamps do not verify against the text (${verdict.status}: ${rows.length && rows[0].why.length ? rows[0].why.join('; ') : verdict.reason || 'no reason given'})`;
}

/* ── selftest: made-up tables only ───────────────────────────────────────────────────────── */

function npyBytes(data, rows, cols, { descr = '<f4', fortran = 'False' } = {}) {
  const w = descr === '<f8' ? 8 : 4;
  let head = `{'descr': '${descr}', 'fortran_order': ${fortran}, 'shape': (${rows}, ${cols}), }`;
  head = head.padEnd(Math.ceil((head.length + 11) / 64) * 64 - 11) + '\n';
  const b = Buffer.alloc(10 + head.length + data.length * w);
  b.write('\x93NUMPY\x01\x00', 0, 'latin1');
  b.writeUInt16LE(head.length, 8);
  b.write(head, 10, 'latin1');
  data.forEach((v, i) => (w === 8 ? b.writeDoubleLE(v, 10 + head.length + i * 8) : b.writeFloatLE(v, 10 + head.length + i * 4)));
  return b;
}

function selftest(realFull) {
  let bad = 0;
  let n = 0;
  const ok = (name, cond) => {
    n++;
    if (!cond) bad++;
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
  };
  const near = (a, b, e = 1e-9) => a !== null && Math.abs(a - b) < e;
  const throws = (f, re) => {
    try {
      f();
      return false;
    } catch (e) {
      return re.test(e.message);
    }
  };
  const stopsAt = (step, re, f) => {
    try {
      f();
      return false;
    } catch (e) {
      return e instanceof Stop && e.step === step && re.test(e.message) && !/night-\d/.test(e.message);
    }
  };
  const model = JSON.parse(readFileSync(join(ROOT, MODEL), 'utf8'));
  const parsed = parseNet(model);
  /* The page's own weights written as f32: the same numbers, so half precision moves nothing. */
  const asF32 = (scale = 1) => ({
    ...model,
    storage: 'f32',
    members: model.members.map((m, i) => ({
      ...m,
      layers: Object.fromEntries(
        Object.entries(m.layers).map(([nm, l]) => [nm, { shape: l.shape, b64: Buffer.from(Float32Array.from(parsed.members[i].w[nm].data, (v) => v * scale).buffer).toString('base64') }])
      )
    }))
  });
  const full = asF32();
  const names = parsed.names;
  const root = mkdtempSync(join(tmpdir(), 'solo-nights-'));
  try {
    /* figures against hand arithmetic */
    const hand = Float64Array.from([20, 5, 0, 0, 10, 15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    ok('kappa of the 20/5/10/15 table is 0.4', near(kappa(hand), 0.4));
    ok('kappa of no epoch is null', kappa(new Float64Array(16)) === null);
    ok('kappa of one class in both is null', kappa(Float64Array.from([9, ...Array(15).fill(0)])) === null);
    ok('quartile of 1 to 4 interpolates', near(quantile([4, 1, 3, 2], 0.25), 1.75));
    const arm = armFigures([hand, Float64Array.from([0, 0, 0, 0, 1, 3, 0, 0, ...Array(8).fill(0)])]);
    ok('a night with one human class is left out and counted', arm.perNight.nights === 1 && arm.perNight.leftOut === 1);
    ok('recall reads the row and precision the column', near(arm.classes[0].recall, 0.8) && near(arm.classes[0].precision, 20 / 31));
    ok('a class with no epoch has a null recall', arm.classes[3].recall === null && arm.classes[3].precision === null);
    ok('an unlabelled epoch is not counted', sum(confusion(Int8Array.from([-1, 0, 1]), Uint8Array.from([0, 0, 0]))) === 2);
    const same = pairedIntervals([hand, arm && hand], [hand, hand], 50, 1);
    ok('equal arms give a difference of zero in every draw', same.difference[0] === 0 && same.difference[1] === 0);

    /* readers */
    for (const descr of ['<f4', '<f8']) ok(`an npy of ${descr} reads back`, near(parseNpy(npyBytes([0.25, 0.5, 0.125, 0.125], 1, 4, { descr })).data[1], 0.5));
    /* half values by their bit patterns: 0.25, 1, 0.333251953125, 0 and the smallest one, 2^-24 */
    const halves = Buffer.concat([npyBytes([], 2, 4, { descr: '<f2' }), Buffer.from(Uint16Array.from([0x3400, 0x3c00, 0x3555, 0, 0x0001, 0x7e00, 0, 0]).buffer)]);
    const hv = parseNpy(halves).data;
    ok('an npy of <f2 reads back', hv[0] === 0.25 && hv[1] === 1 && hv[2] === 0.333251953125 && hv[3] === 0 && hv[4] === 2 ** -24 && Number.isNaN(hv[5]));
    ok(
      'a column-major npy is refused',
      throws(() => parseNpy(npyBytes([1, 2], 1, 2, { fortran: 'True' })), /row-major/)
    );
    ok(
      'a short npy is refused',
      throws(() => parseNpy(npyBytes([1, 2, 3], 1, 4)), /length/)
    );
    ok(
      'a posterior that is not a number is refused',
      throws(() => argmaxRows([Number.NaN, 0, 0, 0], 1), /finite/)
    );

    /* the page rule */
    const T = 40;
    const k = names.length;
    const table = (seed) => {
      const r = mulberry32(seed);
      return Float32Array.from({ length: T * k }, () => (r() - 0.5) * 2);
    };
    const spo2 = names.flatMap((nm, j) => (nm.startsWith('spo2.') ? [j] : []));
    const pulse = names.flatMap((nm, j) => (nm.startsWith('pulse.') ? [j] : []));
    const X = table(9);
    const half = Math.ceil(spo2.length / 2);
    spo2.slice(0, half).forEach((j) => (X[3 * k + j] = Number.NaN));
    spo2.slice(0, half - 1).forEach((j) => (X[5 * k + j] = Number.NaN));
    const s = shownEpochs({ X, k, names });
    ok('an epoch with half of the oxygen columns absent is not shown', s.shown[3] === 0 && s.shown[5] === 1 && sum(s.shown) === T - 1);
    const Xp = table(9);
    for (let t = 0; t < T; t++) pulse.forEach((j) => (Xp[t * k + j] = Number.NaN));
    const np = shownEpochs({ X: Xp, k, names });
    ok('a night with no pulse column shows nothing', sum(np.shown) === 0 && np.nightReason === 'no-pulse-block');

    /* the page's road and the road of this tool, on made-up series with holes */
    const secs = 30 * 60;
    const w = mulberry32(5);
    const series = (mid, wide, holes) => Array.from({ length: secs }, (_, i) => (holes.some(([a, b]) => i >= a && i < b) ? null : mid + wide * Math.sin(i / 40) + w()));
    let compared = 0;
    let hidden = 0;
    let apart = 0;
    for (const holes of [
      [],
      [[300, 700]],
      [
        [0, 200],
        [1000, 1400]
      ]
    ]) {
      const ox = series(94, 2, holes);
      const pu = series(60, 6, []);
      const page = oxyNetStages(parsed, ox, pu);
      const feat = nightFeatures(nightFromSeries(ox, pu), BLOCKS_USED);
      const cls = argmaxRows(netMeanPosterior(parsed, feat).mean, page.epochs.length);
      const vis = shownEpochs(feat).shown;
      page.epochs.forEach((e, t) => {
        if ((e.stage !== null) !== (vis[t] === 1)) apart++;
        if (e.stage === null) hidden++;
        else {
          compared++;
          if (parsed.classes[cls[t]] !== e.stage) apart++;
        }
      });
    }
    ok(`the page and this tool give the same class and hide the same epochs (${compared} shown, ${hidden} hidden)`, apart === 0 && compared > 100 && hidden > 10);

    /* a made-up corpus through the real network */
    const rule = { ...RULE, NIGHTS: 3, DRAWS: 40 };
    let serial = 0;
    const corpus = (edit = () => {}) => {
      const base = join(root, `c${serial++}`);
      const c = { nights: {} };
      for (let i = 0; i < 3; i++) {
        const F = table(i + 1);
        const alone = netMeanPosterior(parsed, { X: F, k, names });
        const post = Array.from(alone.mean);
        const pred = argmaxRows(post, T);
        /* the labels follow the network on three epochs of four, so kappa is defined and below 1 */
        c.nights[`night-${i}`] = { F, post, labels: Array.from(pred, (p, t) => (t === 0 ? -1 : t % 4 === 1 ? (p + 1) % 4 : p)), names, n: T, cols: 4 };
      }
      edit(c);
      const tables = mkdtempSync(`${base}-t-`);
      const batched = mkdtempSync(`${base}-b-`);
      for (const [id, d] of Object.entries(c.nights)) {
        writeFileSync(join(tables, `${id}.oxy1.json`), JSON.stringify({ id, n: d.n, k, names: d.names, labels: d.labels }));
        writeFileSync(join(tables, `${id}.oxy1.f32`), Buffer.from(d.F.buffer));
        if (d.post) writeFileSync(join(batched, `${RULE.PREFIX}${id}.npy`), npyBytes(d.post, d.post.length / 4, 4));
      }
      return { tables, batched, model, full };
    };
    const truth = (c) => {
      const Cs = Object.values(c.nights).map((d) => confusion(Int8Array.from(d.labels), argmaxRows(d.post, T)));
      return kappa(pool(Cs, Cs.keys()));
    };
    let pub;
    const clean = corpus((c) => (pub = truth(c)));
    const good = { ...rule, PUBLIC_BATCHED: pub };
    const r0 = read({ ...clean, rule: good });
    ok('equal arms: no epoch changes and the difference is zero', r0.agreement.changed === 0 && r0.allEpochs.difference === 0);
    ok('epochs with a human stage and without add up', r0.allEpochs.epochs === 3 * (T - 1) && r0.epochsWithNoStage === 3);
    ok('no night id is in the result', !/night-\d/.test(JSON.stringify(r0)));

    /* one epoch of the batched arm moves off the label: the alone arm must be the better one */
    const moved = corpus((c) => {
      const d = c.nights['night-0'];
      const p = argmaxRows(d.post, T)[2];
      for (let q = 0; q < 4; q++) d.post[2 * 4 + q] = q === (p + 1) % 4 ? 0.97 : 0.01;
      pub = truth(c);
    });
    const r1 = read({ ...moved, rule: { ...rule, PUBLIC_BATCHED: pub } });
    ok('the difference is alone minus batched, with its sign', r1.agreement.changed === 1 && r1.allEpochs.difference > 0);

    /* the page rule reaches the second view only */
    const blind = corpus((c) => {
      const d = c.nights['night-1'];
      spo2.forEach((j) => (d.F[7 * k + j] = Number.NaN));
      d.post = Array.from(netMeanPosterior(parsed, { X: d.F, k, names }).mean);
      pub = truth(c);
    });
    const r2 = read({ ...blind, rule: { ...rule, PUBLIC_BATCHED: pub } });
    ok('an epoch that the page hides leaves the second view only', r2.agreement.epochsNotShown === 1 && r2.allEpochs.epochs - r2.shownEpochs.epochs === 1);

    ok('half precision that moves nothing counts zero', r0.agreement.changedByHalfPrecision === 0);
    ok('other full weights change classes, and the count says so', read({ ...clean, full: asF32(0.6), rule: good }).agreement.changedByHalfPrecision > 0);

    if (realFull) {
      const fullReal = JSON.parse(readFileSync(realFull, 'utf8'));
      const real = read({ ...clean, full: fullReal, rule: good });
      ok('the real full model file passes steps 1 to 4 on the made-up tables', real.nights === 3);
      const parsedReal = parseNet(fullReal);
      let moved = 0;
      let seen = 0;
      let widest = 0;
      for (const i of Array(25).keys()) {
        const f = { X: table(100 + i), k, names };
        const a = netMeanPosterior(parsed, f).mean;
        const b = netMeanPosterior(parsedReal, f).mean;
        a.forEach((v, q) => (widest = Math.max(widest, Math.abs(v - b[q]))));
        const [ca, cb] = [argmaxRows(a, T), argmaxRows(b, T)];
        for (let t = 0; t < T; t++) if (ca[t] !== cb[t]) moved++;
        seen += T;
      }
      console.log(`     half against full precision on made-up tables: ${moved} of ${seen} epochs change class, widest posterior step ${widest.toExponential(2)}`);
    }

    /* the stops, each at its step */
    ok(
      'step 1 stops on a full model file in half precision',
      stopsAt(1, /not stored as f32/, () => read({ ...clean, full: model, rule: good }))
    );
    const other = { ...full, members: [...full.members].reverse() };
    ok(
      'step 1 stops on a full model file from other weights',
      stopsAt(1, /same weight files/, () => read({ ...clean, full: other, rule: good }))
    );
    const holed = corpus((c) => (c.nights['night-1'].post[8] = Number.NaN));
    ok(
      'step 2 stops on a posterior that is not a number',
      stopsAt(2, /1 nights hold/, () => read({ ...holed, rule: good }))
    );
    ok(
      'step 1 stops on a wrong count of nights',
      stopsAt(1, /holds 3 tables/, () => read({ ...clean, rule: { ...good, NIGHTS: 4 } }))
    );
    ok(
      'step 1 stops on an absent batched file',
      stopsAt(1, /1 tables have no batched file/, () => read({ ...corpus((c) => (c.nights['night-2'].post = null)), rule: good }))
    );
    ok(
      'step 1 stops on a different count of epochs',
      stopsAt(1, /1 nights: .*differ in epochs/, () => read({ ...corpus((c) => c.nights['night-2'].post.splice(-4)), rule: good }))
    );
    ok(
      'step 1 stops on an absent column',
      stopsAt(1, /1 nights: .*all columns/, () => read({ ...corpus((c) => (c.nights['night-2'].names = names.map((nm, j) => (j ? nm : 'other.x')))), rule: good }))
    );
    let scored = 0;
    const count = (...a) => {
      scored++;
      return netMeanPosterior(...a);
    };
    stopsAt(1, /./, () => read({ ...corpus((c) => c.nights['night-2'].post.splice(-4)), rule: good, scoreAlone: count }));
    ok('a stop at step 1 scores no night', scored === 0);
    const far = (c) => Object.values(c.nights).forEach((d) => (d.post = argmaxRows(d.post, T).reduce((o, p) => o.concat([0, 1, 2, 3].map((q) => (q === (p + 1) % 4 ? 1 : 0))), [])));
    ok(
      'step 2 stops when the arms differ too often',
      stopsAt(2, /more than the plan expected: 120 of 120 .*100\.00 %/, () => read({ ...corpus(far), rule: good }))
    );
    ok(
      'step 2 comes before the labels are read',
      stopsAt(2, /./, () =>
        read({
          ...corpus((c) => {
            far(c);
            c.nights['night-0'].labels = [9];
          }),
          rule: good
        })
      )
    );
    ok(
      'step 3 stops when the batched arm misses the public figure',
      stopsAt(3, /public figure/, () => read({ ...clean, rule: { ...good, PUBLIC_BATCHED: pub + 0.002 } }))
    );
    ok(
      'step 3 stops on a label that is not a stage',
      stopsAt(3, /outside/, () => read({ ...corpus((c) => (c.nights['night-0'].labels[4] = 5)), rule: good }))
    );

    /* the lock */
    const pass = () => ({ verdict: { status: 'PASS' }, rows: [] });
    const fail = () => ({ verdict: { status: 'FAIL', reason: null }, rows: [{ why: ['the stamp is for other bytes'] }] });
    const lock = mkdtempSync(join(root, 'lock-'));
    const fullFile = join(lock, 'full.json');
    ok('no pre-statement locks the read', /is absent/.test(lockRefusal(fullFile, lock, pass)));
    const text = join(lock, PRE);
    for (const d of ['pre-statements', 'tools']) mkdirSync(join(lock, d));
    for (const f of NAMED) writeFileSync(join(lock, f), basename(f));
    const line = (f) => createHash('sha256').update(basename(f)).digest('hex');
    writeFileSync(text, 'x');
    ok('an absent full model file locks the read', /--full names is absent/.test(lockRefusal(fullFile, lock, pass)));
    writeFileSync(fullFile, basename(fullFile));
    writeFileSync(text, NAMED.slice(1).map(line).join('\n'));
    ok('a text that does not name this tool locks the read', /present bytes of tools\/oxydex-solo/.test(lockRefusal(fullFile, lock, pass)));
    writeFileSync(text, NAMED.map(line).join('\n'));
    ok('a text that does not name the full model file locks the read', /bytes of the file that --full/.test(lockRefusal(fullFile, lock, pass)));
    writeFileSync(text, [...NAMED, 'full.json'].map(line).join('\n'));
    ok('a stamp for other bytes locks the read', /other bytes/.test(lockRefusal(fullFile, lock, fail)));
    ok('a stamped text that names all files opens the read', lockRefusal(fullFile, lock, pass) === null);

    /* the verdict */
    const stamp = { commit: null, commitReason: 'selftest', at: '2026-12-26T00:00:00Z' };
    const at = (difference) => verdictObject({ figures: { ...sampleFigures(), allEpochs: { ...sampleFigures().allEpochs, difference } } }, stamp).status;
    ok('a small difference is a PASS', at(-0.0016) === 'PASS');
    ok('a difference above 0.010 is a FAIL in both directions', at(-0.0101) === 'FAIL' && at(0.0101) === 'FAIL' && at(0.01) === 'PASS');
    const st = verdictObject({ stop: new Stop(2, 'why', 0.06) }, stamp);
    ok('a stop is UNKNOWN, with its step and no checked night', st.status === 'UNKNOWN' && /step 2: why/.test(st.reason) && st.population.checked === 0 && st.result.shareOfEpochsChanged === 0.06);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`${bad ? 'FAIL' : 'PASS'} ${n - bad} of ${n} legs`);
  return bad ? 1 : 0;
}

/* ── command line ────────────────────────────────────────────────────────────────────────── */

export function parseArgs(argv) {
  const o = {};
  const rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    if (a === '--selftest' || a === '--verdict-sample') o[a.slice(2)] = true;
    else if ((a === '--tables' || a === '--batched' || a === '--full') && rest.length && !rest[0].startsWith('--')) o[a.slice(2)] = rest.shift();
    else return { error: `unread argument: ${a}` };
  }
  return o;
}

function main(argv) {
  const o = parseArgs(argv);
  if (o.error) {
    console.error(o.error);
    return 2;
  }
  if (o.selftest) return selftest(o.full);
  if (o['verdict-sample']) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  if (!o.tables || !o.batched || !o.full) {
    console.error('usage: --tables <dir> --batched <dir> --full <model file>');
    return 2;
  }
  const locked = lockRefusal(o.full);
  if (locked) {
    console.error(`REFUSED: ${locked}. The tool opened no table.`);
    return 2;
  }
  const model = JSON.parse(readFileSync(join(ROOT, MODEL), 'utf8'));
  const full = JSON.parse(readFileSync(o.full, 'utf8'));
  let outcome;
  try {
    outcome = { figures: read({ tables: o.tables, batched: o.batched, model, full }) };
  } catch (e) {
    if (!(e instanceof Stop)) throw new Error(`the read broke outside its steps: ${e.code || e.name}`);
    outcome = { stop: e };
  }
  const verdict = verdictObject(outcome);
  console.log(JSON.stringify({ figures: outcome.figures || null, verdict }, null, 1));
  return exitFor(verdict.status);
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
