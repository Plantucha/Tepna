#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * DOES THE MOTION VOTE OF ECGDex AGREE WITH A SLEEP LABORATORY? (study 6, Vrtet)
 *
 *   node tools/vrtet-score.mjs --selftest
 *   node tools/vrtet-score.mjs --verdict-sample
 *
 * The scoring core of the Vrtet pre-statement, with its known-answer test on made-up input. It
 * opens NO recording: the reader of the open sets is a later step, after the stamp.
 *
 * THREE RULES THAT THE TOOL KEEPS
 *
 *   1 · IT DOES NOT COPY THE RULE. Each vote comes from `ECGDSP.accExtras`, and each posture from
 *       `MOTIONDSP.classifyGravity`, both loaded from the shipped source into a vm realm. The tool
 *       holds no cut line of the vote and no cut line of the posture.
 *   2 · AN ABSENT VALUE IS NOT A NUMBER. An epoch with no vote, a tie in the reference and a kappa
 *       with one class in the reference are each `null` with a count or a reason.
 *   3 · THE SPLIT READS THE FILE NAME ONLY. `splitByName` sorts base names as byte strings.
 *
 * The lines of the gates are the lines of the pre-statement. A change there changes them here in
 * the same commit, before the stamp.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join, basename } from 'node:path';
import vm from 'node:vm';
import { mulberry32, spearman } from './af-screen-rhythm-study.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { verify as verifyStamps } from './pre-statement-stamp.mjs';

const require_ = createRequire(import.meta.url);
const DexBuild = require_('./build-core.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/vrtet-score.mjs';

/* ── the lines of the pre-statement ─────────────────────────────────────────────────────────── */
export const EPOCH_SEC = 300;
export const LABEL_SEC = 30;
export const GATES = Object.freeze({
  q1: { pass: 0.4, passLower: 0.2, fail: 0.2, failUpper: 0.4, votedShare: 0.5, coveredShare: 0.5, minRecordings: 50 },
  q2: { pass: 0.3, passLower: 0, minRecordings: 50 },
  q3: { pass: 0.9, fail: 0.75 }
});
export const SPLIT_COUNT = 93;
export const SPLIT_STEP = 5;
export const BOOT_DRAWS = 2000;
export const BOOT_SEED = 20261222;

/* ── the shipped code, in a realm ───────────────────────────────────────────────────────────── */
export function makeRealm() {
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.__DEX_NAMESPACED__ = true;
  const ctx = vm.createContext(sandbox);
  for (const f of ['clock.js', 'kernel-constants.js', 'ecgdex-dsp.js', 'motiondex-dsp.js']) {
    const p = join(ROOT, f);
    if (!existsSync(p)) throw new Error('module not found: ' + f);
    vm.runInContext(DexBuild.classicify(readFileSync(p, 'utf8')), ctx, { filename: f });
  }
  if (!ctx.ECGDSP || typeof ctx.ECGDSP.accExtras !== 'function') throw new Error('vrtet-score: ECGDSP.accExtras did not load');
  if (!ctx.MOTIONDSP || typeof ctx.MOTIONDSP.classifyGravity !== 'function') throw new Error('vrtet-score: MOTIONDSP.classifyGravity did not load');
  return ctx;
}

/* ── the split ──────────────────────────────────────────────────────────────────────────────── */
export function splitByName(names, expect = SPLIT_COUNT, personOf = null) {
  const base = names.map((n) => basename(String(n)));
  if (new Set(base).size !== base.length) return { refused: 'two recordings have one base name' };
  /* A person in the tuning part and in the test part makes the test part not new. The public page
     gives one night for each person, so a second recording of a person is a refusal, not a case. */
  if (personOf && new Set(base.map((b) => String(personOf(b)))).size !== base.length) return { refused: 'two recordings have one person' };
  if (base.length !== expect) return { refused: `the count of recordings is ${base.length}, not ${expect}` };
  const sorted = base.slice().sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return {
    refused: null,
    tuning: sorted.filter((_, i) => i % SPLIT_STEP === 0),
    test: sorted.filter((_, i) => i % SPLIT_STEP !== 0)
  };
}

/* ── the reference ──────────────────────────────────────────────────────────────────────────────
   `labels` holds one label for each 30 s: 'W', a sleep stage ('N1' 'N2' 'N3' 'R'), or null for a
   label that the hypnogram does not have. An epoch is wake or sleep when MORE THAN HALF of its ten
   labels say so. A tie and an epoch with too few labels have no reference. */
const SLEEP_LABELS = new Set(['N1', 'N2', 'N3', 'R']);
export function referenceEpochs(labels) {
  const per = EPOCH_SEC / LABEL_SEC;
  const out = [];
  for (let e = 0; (e + 1) * per <= labels.length; e++) {
    let w = 0;
    let s = 0;
    for (let i = e * per; i < (e + 1) * per; i++) {
      if (labels[i] === 'W') w++;
      else if (SLEEP_LABELS.has(labels[i])) s++;
    }
    out.push({ tMin: (e * EPOCH_SEC) / 60, ref: w > per / 2 ? 'wake' : s > per / 2 ? 'sleep' : null });
  }
  return out;
}

/* ── the vote of the shipped function ───────────────────────────────────────────────────────────
   `accExtras` votes only on an epoch that has a stage of the heartbeat. The vote does not read the
   stage, so question 1 gives each epoch a placeholder stage. Question 2 passes the true stages. */
/* The span that enters the shipped function: from the first label to the end of the last full
   5-minute epoch of the hypnogram. The vote scales by the median and the 95th percentile of its
   input, so motion outside the scored night must not enter. */
export function labelSpan(labelStartMs, labelCount) {
  if (!Number.isFinite(labelStartMs)) return { refused: 'the hypnogram has no start time' };
  const epochs = Math.floor(labelCount / (EPOCH_SEC / LABEL_SEC));
  if (epochs < 1) return { refused: 'the hypnogram has no full epoch' };
  return { refused: null, t0Ms: labelStartMs, durSec: epochs * EPOCH_SEC };
}
export const cutToSpan = (acc, t0Ms, durSec) => acc.filter((r) => Number.isFinite(r.tsMs) && r.tsMs >= t0Ms && r.tsMs < t0Ms + durSec * 1000);

/* ONE GRID BY STAMP (board #20121, finding 1). The shipped function puts sample i at i / fs. A row
   that is absent in the middle of a recording then moves each later epoch to an earlier time, and a
   good vote can read as a bad one. This function puts each row in the slot of its own stamp. A slot
   with no row holds NaN, which the shipped function reads as absent.
   A ROW THAT FINDS A FULL SLOT IS LOST (board #20217, finding 3). Stamps with jitter put two rows in
   one slot and leave the next slot empty: at 0.1 s of jitter and 25 Hz, half of the rows left. The
   tool states the share of such rows, and above MAX_SECOND_SHARE it refuses the recording. */
export const MAX_SECOND_SHARE = 0.01;
export const MIN_RATE_BLOCKS = 5;
/* THE TWO RATES MUST AGREE (board #20297, finding 2). A recording that loses each second row measures
   half of its rate, fills the grid with no hole, and reads as complete. The real pairs of #20220 are
   1.4 % apart (25 and 25.35, 50 and 50.71, 200 and 202.77), so 5 % refuses none of them. */
export const MAX_RATE_DIFF = 0.05;
/* THE RATE HAS A LIMIT (row 2026-12-23-vrtet-edge-rule-can-move-a-row-backward; Heron, board #20652).
   The 1 ms edge rule of gridByStamp needs a slot wider than 2 ms. At 500 Hz and above `edge` is 0 or
   less, and a row with a full slot can then go to the slot before the slot of the row before it. The
   tool refuses such a rate by name. The real rates of #20220 are 202.77 Hz and below. */
export const MAX_GRID_FS = 500;
export const rateDiff = (fsMeasured, fsStated) => (Number.isFinite(fsMeasured) && Number.isFinite(fsStated) && fsStated > 0 ? Math.abs(fsMeasured - fsStated) / fsStated : null);
/* The median rate of the 10 s blocks of `rows`, or null under 5 blocks. It is the rule of the shipped
   parser (`_accBlockRate` in ecgdex-dsp.js at fcd8a5395, which the node does not export), written
   again here. The rate of a block is the count of its kept steps divided by their sum. A longer step
   is a loss, and the rule leaves it out. On the clock of the device (`onDevice` true) the limit is 1.5
   median steps, because one lost row makes a step of two. On host stamps the limit is two median
   steps, and the step must also be longer than 0.5 s: the jitter of arrival makes long steps. A step
   back makes the sum smaller, so the rule leaves it out above the same floor (0 and 0.5 s). A stamp
   before the start of its block starts a new block, and a row with no stamp counts as a row. The node
   also holds its rate inside 1 to 500 Hz, and this copy does not: a rate outside that range is a
   refusal here, because it is more than 5 % from each stated rate of the pre-statement.
   THE CLOCK HAS NO DEFAULT (board #20371, finding 1). The flag selects the limit and the floor, so a
   caller states it for each recording. It is true only when each row holds a stamp that the recorder
   wrote. The node reads the same fact from the rows (`allOnDevice`).
   THE NODE HAS A SECOND CONDITION (board #20428, note 1). When the rows also hold host stamps, the node
   asks for no step between the two clocks: more than 60 s between two rows is a step
   (`ECG_RESYNC_BOUND_MS`). With one step the node keeps the host stamp of each row. The tool gets one
   stamp for each row and cannot compare two clocks. So for such a recording the reader gives the host
   stamps and states `onDevice: false`. */
export const HOST_LOSS_FLOOR_MS = 500;
export function blockRate(rows, onDevice) {
  if (typeof onDevice !== 'boolean') throw new TypeError('blockRate: state the clock of the rows, onDevice true or false');
  const rates = [];
  const floorMs = onDevice ? 0 : HOST_LOSS_FLOOR_MS;
  let dt = [],
    n = [],
    t0 = null,
    prev = -1;
  const close = () => {
    const per = dt.map((d, k) => d / n[k]).sort((a, b) => a - b);
    const lim = (onDevice ? 1.5 : 2) * per[per.length >> 1];
    let count = 0,
      sum = 0;
    for (const [k, d] of dt.entries()) {
      if (d < 0 ? -d > floorMs : lim > 0 && d > floorMs && d / n[k] > lim) continue;
      count += n[k];
      sum += d;
    }
    if (sum > 0) rates.push((count * 1000) / sum);
  };
  for (const [i, r] of rows.entries()) {
    const t = r.tsMs;
    if (!Number.isFinite(t)) continue;
    if (t0 != null && t >= t0) {
      dt.push(t - rows[prev].tsMs);
      n.push(i - prev);
      prev = i;
      if (t - t0 < 10000) continue;
      close();
    }
    t0 = t;
    prev = i;
    dt = [];
    n = [];
  }
  if (rates.length < MIN_RATE_BLOCKS) return null;
  rates.sort((a, b) => a - b);
  return rates[rates.length >> 1];
}

export function gridByStamp(acc, fs, t0Ms, durSec) {
  const N = Math.round(durSec * fs);
  const out = new Array(N);
  /* A stamp is a whole number of ms. A row within 1 ms of an edge of its slot can belong to the slot
     on the other side of that edge: the next slot, or the slot before. It takes that slot when its
     own is full and that one is empty. The 1e-9 keeps a row at exactly 1 ms inside the rule.
     At 500 Hz and above `edge` is 0 or less, so voteNight refuses that rate (MAX_GRID_FS).
     A row with a stamp before the start of the span has pos < 0 and is outside the span. Without
     this condition, a row up to half a slot before the start rounds to slot 0. */
  const edge = 0.5 - fs / 1000 - 1e-9;
  let placed = 0,
    outside = 0,
    second = 0,
    moved = 0;
  for (const r of acc) {
    const pos = Number.isFinite(r.tsMs) ? ((r.tsMs - t0Ms) * fs) / 1000 : -1;
    const i = Math.round(pos);
    const j = pos - i >= edge ? i + 1 : i - pos >= edge ? i - 1 : -1;
    if (pos < 0 || i < 0 || i >= N) outside++;
    else if (!out[i]) {
      out[i] = r;
      placed++;
    } else if (j >= 0 && j < N && !out[j]) {
      out[j] = r;
      placed++;
      moved++;
    } else second++;
  }
  for (let i = 0; i < N; i++) if (!out[i]) out[i] = { tsMs: t0Ms + (i * 1000) / fs, x: NaN, y: NaN, z: NaN };
  return { acc: out, slots: N, placed, holes: N - placed, outside, second, moved, secondShare: placed + second > 0 ? second / (placed + second) : null };
}

export function voteNight(realm, { acc: rawAcc, fs: fsStated, durSec, stages = null, t0Ms = null, onDevice }) {
  /* The rate comes from the stamps, as in the shipped parser. The stated rate serves under 5 blocks.
     `onDevice` is true only when each row has the stamp of the clock of the recorder. */
  const fsMeasured = blockRate(rawAcc, onDevice);
  const fs = fsMeasured ?? fsStated;
  const fsDiff = rateDiff(fsMeasured, fsStated);
  const epochs = [];
  for (let t = 0; t + EPOCH_SEC <= durSec; t += EPOCH_SEC) epochs.push({ tMin: t / 60 });
  const st = stages || epochs.map((e) => ({ tMin: e.tMin, stage: 'N2' }));
  const t0 = Number.isFinite(t0Ms) ? t0Ms : rawAcc.length && Number.isFinite(rawAcc[0].tsMs) ? rawAcc[0].tsMs : null;
  if (t0 == null) return { refused: 'the first sample has no stamp', rows: [], epochs: epochs.length };
  if (fsDiff != null && fsDiff > MAX_RATE_DIFF)
    return {
      refused: `the rate from the stamps is ${fsMeasured.toFixed(2)} Hz and the stated rate is ${fsStated} Hz (difference ${fsDiff.toFixed(4)}, limit ${MAX_RATE_DIFF}): rows are absent at equal steps, or the stated rate is wrong`,
      rows: [],
      epochs: epochs.length
    };
  if (fs >= MAX_GRID_FS) return { refused: `the rate of ${fs.toFixed(2)} Hz is ${MAX_GRID_FS} Hz or more: the 1 ms edge rule of the grid has no room at this rate`, rows: [], epochs: epochs.length };
  const grid = gridByStamp(rawAcc, fs, t0, durSec);
  if (grid.placed === 0) return { refused: 'no sample has a stamp in the span', rows: [], epochs: epochs.length };
  if (grid.secondShare > MAX_SECOND_SHARE)
    return {
      refused: `${grid.second} of ${grid.placed + grid.second} rows in the span found a full slot (share ${grid.secondShare.toFixed(4)}, limit ${MAX_SECOND_SHARE}): the stamps do not follow the rate of ${fs.toFixed(2)} Hz`,
      rows: [],
      epochs: epochs.length
    };
  const acc = grid.acc;
  const ex = realm.ECGDSP.accExtras(acc, fs, t0, durSec, epochs, st);
  if (!ex) return { refused: 'the shipped function returned no result', rows: [], epochs: epochs.length };
  const gridOut = {
    slots: grid.slots,
    placed: grid.placed,
    holes: grid.holes,
    outside: grid.outside,
    second: grid.second,
    moved: grid.moved,
    secondShare: grid.secondShare,
    fsStated,
    fsMeasured,
    fsDiff,
    fs,
    onDevice
  };
  if (!ex.consensus && ex.consensusReason === 'no-motion-range') {
    /* The night has no movement range, so the shipped function gives no vote (board #19855). Each epoch
       with more than 30 s of samples is covered and has no vote; an epoch with fewer has no row. */
    const rows = [];
    for (const e of epochs) {
      const s0 = Math.round(e.tMin * 60 * fs),
        s1 = Math.round((e.tMin * 60 + EPOCH_SEC) * fs);
      let c = 0;
      for (const r of acc.slice(Math.max(0, s0), Math.min(acc.length, s1))) if (Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.z)) c++;
      if (c > fs * 30) rows.push({ tMin: e.tMin, vote: null, raw: 'no-motion-range' });
    }
    return { refused: null, rows, epochs: epochs.length, rate: null, cause: 'no-motion-range', grid: gridOut };
  }
  if (!ex.consensus) {
    const why = ex.consensusReason || ex.offReason;
    return { refused: `no consensus block${why ? `: ${why}` : ''}`, rows: [], epochs: epochs.length };
  }
  const rows = ex.consensus.voteRows.map((r) => ({
    tMin: r.tMin,
    vote: r.vote === 'Wake (motion)' ? 'wake' : r.vote === 'Sleep (still)' ? 'sleep' : null,
    raw: r.vote
  }));
  return {
    refused: null,
    rows,
    epochs: epochs.length,
    rate: ex.consensus.rate,
    cause: null,
    grid: gridOut
  };
}

/* ── the 2 × 2 table and kappa ──────────────────────────────────────────────────────────────────
   a: vote wake, ref wake · b: vote wake, ref sleep · c: vote sleep, ref wake · d: both sleep. */
export function tableOf(voteRows, refRows) {
  const refBy = new Map(refRows.map((r) => [r.tMin.toFixed(1), r.ref]));
  const t = { a: 0, b: 0, c: 0, d: 0, abstained: 0, abstainedWake: 0, abstainedSleep: 0, noReference: 0, noVote: 0 };
  const seen = new Set();
  for (const v of voteRows) {
    const key = v.tMin.toFixed(1);
    seen.add(key);
    const ref = refBy.get(key);
    if (ref == null) t.noReference++;
    else if (v.vote == null) {
      t.abstained++;
      ref === 'wake' ? t.abstainedWake++ : t.abstainedSleep++;
    } else if (v.vote === 'wake') ref === 'wake' ? t.a++ : t.b++;
    else ref === 'wake' ? t.c++ : t.d++;
  }
  for (const r of refRows) if (r.ref != null && !seen.has(r.tMin.toFixed(1))) t.noVote++;
  return t;
}
const TABLE_KEYS = ['a', 'b', 'c', 'd', 'abstained', 'abstainedWake', 'abstainedSleep', 'noReference', 'noVote'];
export const addTables = (ts) => {
  const s = Object.fromEntries(TABLE_KEYS.map((k) => [k, 0]));
  for (const t of ts) for (const k of TABLE_KEYS) s[k] += t[k];
  return s;
};
/* The strict table: an epoch with a reference and no sure vote counts as a WRONG vote. */
export const strictTable = (t) => ({ a: t.a, b: t.b + t.abstainedSleep, c: t.c + t.abstainedWake, d: t.d });
/* The share of the epochs with a reference and a vote row where the vote is sure (not Ambiguous). */
export const votedShare = (t) => {
  const n = t.a + t.b + t.c + t.d;
  return n + t.abstained > 0 ? n / (n + t.abstained) : null;
};
/* The share of the epochs with a reference that have a vote row of one of the three kinds. An epoch
   with a reference and no vote row is an epoch that the vote did not cover (board #20121, finding 2). */
export const coveredShare = (t) => {
  const withRow = t.a + t.b + t.c + t.d + t.abstained;
  return withRow + t.noVote > 0 ? withRow / (withRow + t.noVote) : null;
};
export function kappa2(t) {
  const n = t.a + t.b + t.c + t.d;
  if (n === 0) return { kappa: null, reason: 'no voted epoch with a reference', n };
  const po = (t.a + t.d) / n;
  const pe = ((t.a + t.b) * (t.a + t.c) + (t.c + t.d) * (t.b + t.d)) / (n * n);
  const sens = t.a + t.c > 0 ? t.a / (t.a + t.c) : null;
  const spec = t.b + t.d > 0 ? t.d / (t.b + t.d) : null;
  /* A reference with one class gives po = pe for each vote, so the formula returns 0 (or 0/0). That 0
     is not a measurement of agreement: there was no second class to agree on. */
  if (t.a + t.c === 0 || t.b + t.d === 0) return { kappa: null, reason: 'the reference has one class only', n, sens, spec };
  return { kappa: (po - pe) / (1 - pe), reason: null, n, sens, spec };
}

/* The largest kappa that the two marginal shares of a table allow. The shipped scale is per night, so
   it fixes a part of the wake votes. A low kappa with a low ceiling comes from the scale, and a low
   kappa with a high ceiling comes from wrong votes. */
export function kappaMax(t) {
  const n = t.a + t.b + t.c + t.d;
  if (n === 0 || t.a + t.c === 0 || t.b + t.d === 0) return null;
  const p = (t.a + t.b) / n;
  const q = (t.a + t.c) / n;
  const pe = p * q + (1 - p) * (1 - q);
  return (Math.min(p, q) + Math.min(1 - p, 1 - q) - pe) / (1 - pe);
}

/* The kappa of the heartbeat stage: the stage of ECGDex in two classes ('Wake' is wake, each other
   stage is sleep) against the reference, on EACH 5-minute epoch that has a stage and a reference. */
export function stageKappa(stageRows, refRows) {
  const rows = stageRows.filter((r) => typeof r.stage === 'string' && r.stage).map((r) => ({ tMin: r.tMin, vote: r.stage === 'Wake' ? 'wake' : 'sleep' }));
  const t = tableOf(rows, refRows);
  return { ...kappa2(t), table: t };
}
/* The scored wake share of a recording: wake epochs of the reference over its epochs with a class. */
export function wakeShare(refRows) {
  const w = refRows.filter((r) => r.ref === 'wake').length;
  const n = w + refRows.filter((r) => r.ref === 'sleep').length;
  return n ? w / n : null;
}

/* Median and quartiles (linear between the two nearest ranks). */
export function quartiles(values) {
  const v = values.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  if (!v.length) return { n: 0, q1: null, median: null, q3: null };
  const at = (p) => {
    const h = (v.length - 1) * p;
    const lo = Math.floor(h);
    return v[lo] + (h - lo) * (v[Math.min(v.length - 1, lo + 1)] - v[lo]);
  };
  return { n: v.length, q1: at(0.25), median: at(0.5), q3: at(0.75) };
}

/* The rank correlation of x and y with z held (first-order partial of three Spearman values). */
export function partialSpearman(x, y, z) {
  const rxy = spearman(x, y);
  const rxz = spearman(x, z);
  const ryz = spearman(y, z);
  if (rxy == null || rxz == null || ryz == null) return null;
  const den = (1 - rxz * rxz) * (1 - ryz * ryz);
  return den > 1e-12 ? (rxy - rxz * ryz) / Math.sqrt(den) : null;
}

/* ── the interval: a percentile bootstrap over PERSONS ──────────────────────────────────────────
   `personOf` gives the person of an item. Without it each item is its own person. One draw takes
   persons with replacement, and each drawn person brings all the recordings of that person. */
export function bootstrap(items, stat, draws = BOOT_DRAWS, seed = BOOT_SEED, personOf = null) {
  /* `Map.groupBy` needs Node 21, and `package.json` allows Node 18. */
  const byPerson = new Map();
  if (personOf)
    for (const it of items) {
      const key = String(personOf(it));
      if (!byPerson.has(key)) byPerson.set(key, []);
      byPerson.get(key).push(it);
    }
  const groups = personOf ? [...byPerson.values()] : items.map((it) => [it]);
  if (groups.length < 2) return { lo: null, hi: null, used: 0, reason: 'fewer than two persons' };
  const rnd = mulberry32(seed);
  const vals = [];
  for (let k = 0; k < draws; k++) {
    const pick = [];
    for (let i = 0; i < groups.length; i++) pick.push(...groups[Math.floor(rnd() * groups.length)]);
    const v = stat(pick);
    if (v != null && Number.isFinite(v)) vals.push(v);
  }
  if (vals.length < draws / 2) return { lo: null, hi: null, used: vals.length, reason: 'under half of the draws gave a value' };
  vals.sort((x, y) => x - y);
  const q = (p) => vals[Math.min(vals.length - 1, Math.max(0, Math.floor(p * vals.length)))];
  return { lo: q(0.025), hi: q(0.975), used: vals.length, reason: null };
}

/* ── the axis map ───────────────────────────────────────────────────────────────────────────────
   The 24 rotations of a cube: each signed permutation of the axes with determinant +1. */
export const ROTATIONS = (() => {
  const out = [];
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0]
  ];
  const parity = [1, -1, -1, 1, 1, -1];
  perms.forEach((p, pi) => {
    for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) if (parity[pi] * sx * sy * sz === 1) out.push({ perm: p, sign: [sx, sy, sz] });
  });
  return out;
})();
export const rotate = (g, R) => [R.sign[0] * g[R.perm[0]], R.sign[1] * g[R.perm[1]], R.sign[2] * g[R.perm[2]]];
export const rotationName = (R) => R.perm.map((p, i) => `${R.sign[i] < 0 ? '-' : '+'}${'xyz'[p]}`).join(' ');

/* `rows`: { g: [x, y, z] in g, ref: a posture name or null }. */
export function postureAgreement(realm, rows, R) {
  let same = 0;
  let n = 0;
  for (const r of rows) {
    if (r.ref == null || !r.g.every(Number.isFinite)) continue;
    const v = rotate(r.g, R);
    n++;
    if (realm.MOTIONDSP.classifyGravity(v[0], v[1], v[2], 'h10-strap') === r.ref) same++;
  }
  return { same, n, share: n ? same / n : null };
}
/* The rule names no left and no right, and upright takes both signs of X. So a half turn about Z changes
   no label, and each map has one twin that agrees with it on every vector. The twin is no second answer. */
const isTwin = (a, b) => a.perm.every((p, i) => p === b.perm[i]) && a.sign[0] === -b.sign[0] && a.sign[1] === -b.sign[1] && a.sign[2] === b.sign[2];
/* The names that the shipped rule gives to a strap. Another reference name, for example `left`, can agree
   with no vector, so it would lower the share with no reason. The search refuses it. */
export const POSTURE_NAMES = ['supine', 'prone', 'lateral', 'upright'];
export function bestRotation(realm, rows) {
  const foreign = [...new Set(rows.map((r) => r.ref).filter((ref) => ref != null && !POSTURE_NAMES.includes(ref)))];
  if (foreign.length) return { refused: `the rule has no posture with the name ${foreign.join(', ')}`, best: null, ties: [], all: [] };
  const all = ROTATIONS.map((R, i) => ({ i, name: rotationName(R), ...postureAgreement(realm, rows, R) }));
  if (!all.some((r) => r.n > 0)) return { refused: 'no epoch has a posture reference and three axes', all };
  const top = Math.max(...all.map((r) => r.share ?? -1));
  const ties = all.filter((r) => r.share === top);
  const one = ties.length === 1 || (ties.length === 2 && isTwin(ROTATIONS[ties[0].i], ROTATIONS[ties[1].i]));
  return { refused: !one ? `${ties.length} rotations give the same agreement` : null, best: ties[0], ties: ties.map((t) => t.name), all };
}

/* ── the gates ──────────────────────────────────────────────────────────────────────────────── */
/* Pass and fail each read the point AND the interval. Each other result is 'not decided'.
   THE FLOORS COME FIRST (board #20121, finding 3): a voted share or a covered share below its floor
   gives 'underpowered', before pass and before fail. An absent share is below its floor. */
export function judgeQ1(kappa, lo, hi, voted, covered) {
  if (kappa == null) return 'not run';
  if (!(voted >= GATES.q1.votedShare) || !(covered >= GATES.q1.coveredShare)) return 'underpowered';
  if (kappa < GATES.q1.fail && hi != null && hi < GATES.q1.failUpper) return 'fail';
  if (kappa >= GATES.q1.pass && lo != null && lo >= GATES.q1.passLower && voted != null && voted >= GATES.q1.votedShare) return 'pass';
  return 'not decided';
}
/* A lower limit at or below 0 is a fail: the interval holds 0, or all of it is below 0. */
export function judgeQ2(rho, lo, hi) {
  if (rho == null || lo == null || hi == null) return 'not run';
  if (lo <= 0) return 'fail';
  if (rho >= GATES.q2.pass && lo > GATES.q2.passLower) return 'pass';
  return 'not decided';
}
export function judgeQ3(share) {
  if (share == null) return 'not run';
  if (share >= GATES.q3.pass) return 'pass';
  if (share < GATES.q3.fail) return 'fail';
  return 'not decided';
}

/* The sentence of the registry citation for question 2. A fail says "does not rank" only when the
   whole interval is below the pass line. Each other fail did not show a rank, and that is all. */
export function citationQ2(result, hi) {
  if (result === 'pass') return null;
  if (result === 'fail') return hi != null && hi < GATES.q2.pass ? 'the rate does not rank nights' : 'the study did not show that the rate ranks nights';
  return 'the study did not decide if the rate ranks nights';
}

/* ── question 1 over a set of recordings ────────────────────────────────────────────────────── */
const cells = (t) => t.a + t.b + t.c + t.d;
export function scoreQ1(nights, { minRecordings = GATES.q1.minRecordings, personOf = null } = {}) {
  /* A scored recording is not refused and has one voted epoch with a reference or more. */
  const scored = nights.filter((n) => !n.refused && cells(n.table) > 0);
  const sumT = addTables(scored.map((n) => n.table));
  const pooled = kappa2(sumT);
  const ci = bootstrap(scored, (pick) => kappa2(addTables(pick.map((n) => n.table))).kappa, BOOT_DRAWS, BOOT_SEED, personOf);
  /* The two shares read each recording that is not refused. A night with no movement range has no
     voted epoch, and its epochs count in the shares as covered with no vote. */
  const shareT = addTables(nights.filter((n) => !n.refused && n.table).map((n) => n.table));
  const voted = votedShare(shareT);
  /* The strict kappa reads each recording that is not refused (board #20307). A night with no movement
     range is only epochs with no sure vote, and the strict table counts each of them as a wrong vote. */
  const strict = kappa2(strictTable(shareT));
  const noRange = nights.filter((n) => !n.refused && n.table && n.cause === 'no-motion-range');
  const noRangeT = addTables(noRange.map((n) => n.table));
  const each = scored.map((n) => kappa2(n.table).kappa);
  const covered = coveredShare(shareT);
  const judged = judgeQ1(pooled.kappa, ci.lo, ci.hi, voted, covered);
  /* The order: no scored recording, then the floor of the count, then no kappa, then the floors of
     the two shares, then fail and pass. */
  const result = scored.length === 0 ? 'not run' : scored.length < minRecordings ? 'underpowered' : pooled.kappa == null ? 'unknown' : judged;
  const pct = (v) => (v == null ? 'absent' : v.toFixed(3));
  const underReason =
    result !== 'underpowered'
      ? null
      : scored.length < minRecordings
        ? `${scored.length} scored recordings, and the minimum of the pre-statement is ${minRecordings}`
        : `voted share ${pct(voted)} against a floor of ${GATES.q1.votedShare}, covered share ${pct(covered)} against a floor of ${GATES.q1.coveredShare}`;
  return {
    minRecordings,
    votedShare: voted,
    coveredShare: covered,
    underReason,
    kappaStrict: strict.kappa,
    kappaMax: kappaMax(sumT),
    perRecording: { ...quartiles(each), noKappa: each.filter((k) => k == null).length, kappaMax: quartiles(scored.map((n) => kappaMax(n.table))) },
    eligible: nights.length,
    scored: scored.length,
    /* TWO LISTS (board #20371, finding 3). `refused` holds the recordings that the tool refused. `notScored`
       holds the recordings that it did not refuse and that have no voted epoch with a reference: they are
       in the two shares and in `shareRecordings`. */
    refused: nights.filter((n) => n.refused).map((n) => ({ id: n.id, why: n.refused })),
    notScored: nights.filter((n) => !n.refused && cells(n.table) === 0).map((n) => ({ id: n.id, why: n.cause === 'no-motion-range' ? 'no movement range' : 'no voted epoch with a reference' })),
    kappa: pooled.kappa,
    kappaReason: pooled.reason,
    lo: ci.lo,
    hi: ci.hi,
    ciReason: ci.reason,
    draws: ci.used,
    sens: pooled.sens ?? null,
    spec: pooled.spec ?? null,
    epochs: pooled.n,
    abstained: shareT.abstained,
    noReference: shareT.noReference,
    noVote: shareT.noVote,
    shareRecordings: nights.filter((n) => !n.refused && n.table).length,
    /* The nights with no movement range are in the two shares and in no kappa (board #20297, finding 1).
       The tool counts their epochs with a reference, and the wake epochs among them. */
    noRange: { recordings: noRange.length, epochs: noRangeT.abstained, wakeEpochs: noRangeT.abstainedWake },
    result
  };
}
/* Question 2. The gate reads the PARTIAL rank correlation of the rate with the stage kappa, with the
   scored wake share of the night held. The raw correlation and the two correlations with the wake
   share are figures. */
export function scoreQ2(nights, { minRecordings = GATES.q2.minRecordings, personOf = null } = {}) {
  const whyLeft = (n) => n.refused || (n.rate == null ? 'no consensus rate' : n.stageKappa == null ? 'no kappa of the stage' : n.wakeShare == null ? 'no wake share' : null);
  const rows = nights.filter((n) => whyLeft(n) == null);
  const left = nights.filter((n) => whyLeft(n) != null).map((n) => ({ id: n.id, why: whyLeft(n) }));
  const none = { eligible: nights.length, n: rows.length, left, draws: 0, minRecordings, rho: null, lo: null, hi: null, rawRho: null, rateVsWake: null, kappaVsWake: null };
  if (rows.length < 3) return { ...none, result: 'not run', reason: 'fewer than three recordings have a rate, a stage kappa and a wake share' };
  const col = (pick, k) => pick.map((r) => r[k]);
  const stat = (pick) => partialSpearman(col(pick, 'rate'), col(pick, 'stageKappa'), col(pick, 'wakeShare'));
  const rho = stat(rows);
  const ci = bootstrap(rows, stat, BOOT_DRAWS, BOOT_SEED, personOf);
  const judged = judgeQ2(rho, ci.lo, ci.hi);
  return {
    eligible: nights.length,
    n: rows.length,
    left,
    draws: ci.used,
    minRecordings,
    rho,
    lo: ci.lo,
    hi: ci.hi,
    rawRho: spearman(col(rows, 'rate'), col(rows, 'stageKappa')),
    rateVsWake: spearman(col(rows, 'rate'), col(rows, 'wakeShare')),
    kappaVsWake: spearman(col(rows, 'stageKappa'), col(rows, 'wakeShare')),
    result: judged === 'not run' || rows.length >= minRecordings ? judged : 'underpowered',
    reason: rho == null ? 'the partial correlation has no value' : ci.reason
  };
}

/* ── the verdict ────────────────────────────────────────────────────────────────────────────── */
export function verdictObject(q1, { commit, commitReason, at } = {}) {
  const notRun = q1.result === 'not run';
  const under = q1.result === 'underpowered';
  /* The tool examined the recordings and could not compute a kappa. That is UNKNOWN with the reason;
     NOT_RUN says that the tool examined nothing (board #20121, finding 4). */
  const unknown = q1.result === 'unknown';
  return makeVerdict({
    gate: 'vrtet-score',
    status: notRun ? 'NOT_RUN' : under ? 'UNDERPOWERED' : q1.result === 'pass' ? 'PASS' : q1.result === 'fail' ? 'FAIL' : 'UNKNOWN',
    scope: 'internal',
    population: { checked: notRun ? 0 : q1.scored, eligible: q1.eligible, excluded: notRun ? q1.eligible : q1.eligible - q1.scored },
    criterion: { name: 'pooled kappa of the motion vote against laboratory wake and sleep (question 1)', threshold: GATES.q1.pass, unit: 'kappa', direction: 'gte' },
    result: notRun
      ? null
      : {
          kappa: q1.kappa,
          lo: q1.lo,
          hi: q1.hi,
          sens: q1.sens,
          spec: q1.spec,
          epochs: q1.epochs,
          abstained: q1.abstained,
          votedShare: q1.votedShare ?? null,
          coveredShare: q1.coveredShare ?? null,
          kappaStrict: q1.kappaStrict ?? null,
          kappaMax: q1.kappaMax ?? null
        },
    evidence: [TOOL],
    reason: notRun
      ? q1.eligible === 0
        ? q1.kappaReason || 'no recording was examined'
        : `question 1: no scored recording. ${q1.shareRecordings ?? 0} of ${q1.eligible} recordings are not refused, and none of them has a voted epoch with a reference`
      : under
        ? `question 1: ${q1.underReason || `${q1.scored} scored recordings, and the minimum of the pre-statement is ${q1.minRecordings}`}`
        : q1.result === 'pass'
          ? null
          : unknown
            ? `question 1: ${q1.scored} scored recordings and no kappa: ${q1.kappaReason}`
            : `question 1: ${q1.result}`,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}
export function verdictSample() {
  const q1 = {
    eligible: 74,
    scored: 72,
    minRecordings: 50,
    result: 'not decided',
    kappa: 0.31,
    lo: 0.24,
    hi: 0.38,
    sens: 0.35,
    spec: 0.95,
    epochs: 6100,
    abstained: 900,
    votedShare: 0.87,
    kappaStrict: 0.24,
    kappaMax: 0.62
  };
  return verdictObject(q1, { commit: null, commitReason: '--verdict-sample: made-up summary, no code identity claimed', at: '2026-12-22T00:00:00Z' });
}

/* ── made-up nights for the known-answer test ───────────────────────────────────────────────── */
export function madeUpNight({ hours = 3, fs = 20, wakeEpochs = [], strongEpochs = [], mildEpochs = [], noise = 0.002, gap = null, drop = null, seed = 1, gravity = [0, 0, 1] }) {
  const rnd = mulberry32(seed);
  const durSec = hours * 3600;
  const N = durSec * fs;
  const acc = new Array(N);
  const moving = new Set(wakeEpochs);
  const strong = new Set(strongEpochs);
  const mild = new Set(mildEpochs);
  for (let i = 0; i < N; i++) {
    const t = i / fs;
    const e = Math.floor(t / EPOCH_SEC);
    const amp = strong.has(e) ? 2.5 : moving.has(e) ? 0.25 : mild.has(e) ? 0.03 : noise;
    const inGap = gap && t >= gap[0] && t < gap[1];
    acc[i] = {
      tsMs: 1700000000000 + Math.round(t * 1000),
      x: inGap ? NaN : gravity[0] + (rnd() - 0.5) * amp,
      y: inGap ? NaN : gravity[1] + (rnd() - 0.5) * amp,
      z: inGap ? NaN : gravity[2] + (rnd() - 0.5) * amp
    };
  }
  /* `drop` removes the rows of a span: the file then holds no row there, and no NaN. */
  return { acc: drop ? acc.filter((_, i) => i / fs < drop[0] || i / fs >= drop[1]) : acc, fs, durSec, onDevice: false };
}
export const labelsFor = (hours, wakeEpochs) => {
  const per = EPOCH_SEC / LABEL_SEC;
  const w = new Set(wakeEpochs);
  return Array.from({ length: (hours * 3600) / LABEL_SEC }, (_, i) => (w.has(Math.floor(i / per)) ? 'W' : 'N2'));
};

/* ── selftest ───────────────────────────────────────────────────────────────────────────────── */
export function selftest() {
  let pass = 0;
  const fails = [];
  const ok = (name, cond, detail = '') => {
    if (cond) {
      pass++;
      console.log(`✓ ${name}`);
    } else fails.push(`${name}${detail ? ` — ${detail}` : ''}`);
  };
  const near = (a, b, tol = 1e-9) => a != null && Math.abs(a - b) <= tol;

  // 1 · the arithmetic, against hand values
  const k1 = kappa2({ a: 20, b: 5, c: 10, d: 15 });
  ok('kappa of 20/5/10/15 is 0.4', near(k1.kappa, 0.4), String(k1.kappa));
  ok('sensitivity of that table is 20 of 30', near(k1.sens, 20 / 30));
  ok('specificity of that table is 15 of 20', near(k1.spec, 0.75));
  ok('a perfect table has kappa 1', near(kappa2({ a: 6, b: 0, c: 0, d: 30 }).kappa, 1));
  ok('a table of chance has kappa 0', near(kappa2({ a: 5, b: 5, c: 5, d: 5 }).kappa, 0));
  const k0 = kappa2({ a: 0, b: 0, c: 0, d: 36 });
  ok('one class only gives null and a reason, never 0 or 1', k0.kappa === null && /one class/.test(k0.reason));
  ok('an empty table gives null and a reason', kappa2({ a: 0, b: 0, c: 0, d: 0 }).kappa === null);
  ok('a vote with one class against a reference with two classes has kappa 0, not null', kappa2({ a: 0, b: 0, c: 6, d: 30 }).kappa === 0);
  ok('the largest kappa of the margins of 20/5/10/15 is 0.8', near(kappaMax({ a: 20, b: 5, c: 10, d: 15 }), 0.8), String(kappaMax({ a: 20, b: 5, c: 10, d: 15 })));
  ok('…it is 1 when the two margins are the same, and 0 when the vote has one class', near(kappaMax({ a: 5, b: 5, c: 5, d: 5 }), 1) && near(kappaMax({ a: 0, b: 0, c: 6, d: 30 }), 0));
  ok('…and it has no value when the reference has one class', kappaMax({ a: 0, b: 4, c: 0, d: 32 }) === null);
  const qs = quartiles([5, 1, 3, 2, 4, null]);
  ok('the quartiles of 1 to 5 are 2, 3 and 4, and a null is not a value', qs.n === 5 && qs.q1 === 2 && qs.median === 3 && qs.q3 === 4, JSON.stringify(qs));

  const hand = tableOf(
    [
      { tMin: 0, vote: 'wake' },
      { tMin: 5, vote: 'wake' },
      { tMin: 10, vote: 'sleep' },
      { tMin: 15, vote: 'sleep' },
      { tMin: 20, vote: null },
      { tMin: 25, vote: 'wake' }
    ],
    [
      { tMin: 0, ref: 'wake' },
      { tMin: 5, ref: 'sleep' },
      { tMin: 10, ref: 'wake' },
      { tMin: 15, ref: 'sleep' },
      { tMin: 20, ref: 'sleep' },
      { tMin: 25, ref: null },
      { tMin: 30, ref: 'wake' }
    ]
  );
  ok('a hand table puts one epoch in each cell', hand.a === 1 && hand.b === 1 && hand.c === 1 && hand.d === 1, JSON.stringify(hand));
  ok('…an epoch with no vote is counted and gets no cell', hand.abstained === 1, JSON.stringify(hand));
  ok('…a vote with no reference and a reference with no vote are each counted', hand.noReference === 1 && hand.noVote === 1, JSON.stringify(hand));
  ok('…the voted share of the hand table is 4 of 5', near(votedShare(hand), 0.8), String(votedShare(hand)));
  const st = strictTable({ a: 20, b: 5, c: 10, d: 15, abstained: 10, abstainedWake: 4, abstainedSleep: 6 });
  ok('the strict table counts an epoch with no sure vote as a wrong vote', st.a === 20 && st.b === 11 && st.c === 14 && st.d === 15, JSON.stringify(st));
  ok('…so the strict kappa is below the kappa of the sure votes', kappa2(st).kappa < 0.4 && near(kappa2(st).kappa, (35 / 60 - (31 * 34 + 29 * 26) / 3600) / (1 - (31 * 34 + 29 * 26) / 3600)));
  const sum2 = addTables([hand, hand]);
  ok('the sum of two tables keeps each count', sum2.a === 2 && sum2.abstained === 2 && sum2.abstainedSleep === 2 && sum2.noVote === 2, JSON.stringify(sum2));

  // 2 · the reference
  const per = EPOCH_SEC / LABEL_SEC;
  const lab = [...Array(per).fill('W'), ...Array(5).fill('W'), ...Array(5).fill('N2'), ...Array(6).fill('N3'), ...Array(4).fill('W'), ...Array(8).fill(null), 'W', 'W'];
  const ref = referenceEpochs(lab);
  ok('ten wake labels give wake', ref[0].ref === 'wake');
  ok('five wake and five sleep labels are a tie with no reference', ref[1].ref === null);
  ok('six sleep labels of ten give sleep', ref[2].ref === 'sleep');
  ok('two labels of ten give no reference', ref[3].ref === null);
  ok(
    'four wake, three sleep and three absent labels give no reference: the rule reads all ten',
    referenceEpochs([...Array(4).fill('W'), ...Array(3).fill('N2'), ...Array(3).fill(null)])[0].ref === null
  );
  ok('a part epoch at the end is not an epoch', referenceEpochs([...lab, 'W', 'W']).length === 4);

  // 3 · the split
  const names = Array.from({ length: 93 }, (_, i) => `edfs/S${i + 1}_PSG.edf`);
  const sp = splitByName(names);
  ok('93 names give 19 for the map and 74 for the read', sp.tuning.length === 19 && sp.test.length === 74);
  ok('the split sorts byte strings: S10 comes before S2', sp.tuning[0] === 'S10_PSG.edf' && !sp.tuning.includes('S2_PSG.edf'));
  ok(
    'the split does not depend on the order or the folder',
    JSON.stringify(
      splitByName(
        names
          .slice()
          .reverse()
          .map((n) => `x/${basename(n)}`)
      ).tuning
    ) === JSON.stringify(sp.tuning)
  );
  ok('92 names are refused', /92, not 93/.test(splitByName(names.slice(1)).refused || ''));
  ok('a name that occurs two times is refused', /one base name/.test(splitByName([...names.slice(1), 'other/S5_PSG.edf']).refused || ''));
  const person = (b) => b.replace(/_.*/, '');
  ok('one recording for each person splits as before', JSON.stringify(splitByName(names, 93, person).tuning) === JSON.stringify(sp.tuning));
  ok('two recordings of one person are refused', /one person/.test(splitByName([...names.slice(1), 'S5_second.edf'], 93, person).refused || ''));

  // 4 · the gates
  ok('kappa 0.45 with a lower limit of 0.25 and a voted share of 0.8 passes', judgeQ1(0.45, 0.25, 0.6, 0.8, 1) === 'pass');
  ok('kappa 0.45 with a lower limit of 0.15 is not decided', judgeQ1(0.45, 0.15, 0.6, 0.8, 1) === 'not decided');
  ok('kappa 0.45 with a voted share of 0.4 is underpowered', judgeQ1(0.45, 0.25, 0.6, 0.4, 1) === 'underpowered');
  ok('kappa 0.45 with a covered share of 0.4 is underpowered', judgeQ1(0.45, 0.25, 0.6, 0.8, 0.4) === 'underpowered');
  ok('kappa 0.45 with a covered share of exactly 0.5 passes', judgeQ1(0.45, 0.25, 0.6, 0.8, 0.5) === 'pass');
  ok('a fail figure with a voted share of 0.05 is underpowered, not a fail', judgeQ1(0.1, 0.0, 0.3, 0.05, 1) === 'underpowered');
  ok('a kappa with no share is underpowered', judgeQ1(0.45, 0.25, 0.6, null, null) === 'underpowered');
  ok('kappa 0.45 with a voted share of exactly 0.5 passes', judgeQ1(0.45, 0.25, 0.6, 0.5, 1) === 'pass');
  ok('kappa 0.30 is not decided', judgeQ1(0.3, 0.25, 0.35, 0.8, 1) === 'not decided');
  ok('kappa 0.19 with an upper limit of 0.30 fails', judgeQ1(0.19, 0.1, 0.3, 0.8, 1) === 'fail');
  ok('kappa 0.19 with an upper limit of 0.45 is not decided', judgeQ1(0.19, 0.05, 0.45, 0.8, 1) === 'not decided');
  ok('kappa 0.19 with an upper limit of exactly 0.40 is not decided', judgeQ1(0.19, 0.05, 0.4, 0.8, 1) === 'not decided');
  ok('no kappa is not run', judgeQ1(null, null, null, null, null) === 'not run');
  ok('a correlation of 0.4 with an interval above 0 passes', judgeQ2(0.4, 0.05, 0.7) === 'pass');
  ok('an interval that holds 0 fails', judgeQ2(0.4, -0.05, 0.7) === 'fail');
  ok('a negative correlation with an interval below 0 fails', judgeQ2(-0.4, -0.6, -0.1) === 'fail');
  ok('a lower limit of exactly 0 fails', judgeQ2(0.4, 0, 0.7) === 'fail');
  ok('a correlation of 0.2 with an interval above 0 is not decided', judgeQ2(0.2, 0.02, 0.4) === 'not decided');
  ok('90 % of the same posture passes, 80 % is not decided, 70 % fails', judgeQ3(0.9) === 'pass' && judgeQ3(0.8) === 'not decided' && judgeQ3(0.7) === 'fail');

  // 5 · the shipped vote on made-up nights
  const realm = makeRealm();
  const wake = [3, 4, 15, 16, 30, 31];
  const nA = voteNight(realm, madeUpNight({ wakeEpochs: wake }));
  ok('the shipped function votes on a made-up night', nA.refused === null && nA.rows.length === 36, `${nA.refused} ${nA.rows.length}`);
  const tA = tableOf(nA.rows, referenceEpochs(labelsFor(3, wake)));
  ok('three known wake blocks: each moving epoch votes wake', tA.a === 6 && tA.c === 0, JSON.stringify(tA));
  ok('…and no still epoch votes wake', tA.b === 0, JSON.stringify(tA));
  ok('…so kappa is 1', near(kappa2(tA).kappa, 1));
  /* The reference also calls four STILL epochs wake: quiet wake, which a motion vote cannot see. */
  const tB = tableOf(nA.rows, referenceEpochs(labelsFor(3, [...wake, 8, 9, 20, 21])));
  const kB = kappa2(tB);
  const handPo = (tB.a + tB.d) / kB.n;
  ok('quiet wake lowers the sensitivity to 6 of 10', tB.a === 6 && tB.c === 4 && near(kB.sens, 0.6), JSON.stringify(tB));
  ok('…and kappa is below 1 and above 0.6', kB.kappa < 1 && kB.kappa > 0.6 && handPo < 1, String(kB.kappa));
  /* An absent hour: the epochs with no sample get no vote, and the table counts them. */
  const nG = voteNight(realm, madeUpNight({ wakeEpochs: wake, gap: [3600, 7200], seed: 2 }));
  const tG = tableOf(nG.rows, referenceEpochs(labelsFor(3, wake)));
  ok(
    'an absent hour gives no vote for its 12 epochs',
    nG.rows.filter((r) => r.tMin >= 60 && r.tMin < 120 && r.vote != null).length === 0,
    JSON.stringify(nG.rows.filter((r) => r.tMin >= 60 && r.tMin < 120).slice(0, 2))
  );
  ok('…and the table counts them and gives them no cell', tG.noVote + tG.abstained >= 12 && tG.a + tG.b + tG.c + tG.d <= 24, JSON.stringify(tG));
  /* ROWS THAT ARE ABSENT IN THE MIDDLE (board #20121, finding 1). The file holds no row for 10
     minutes, and no NaN. Each row keeps the slot of its own stamp, so no later epoch moves. Without
     the grid the same recording gave a kappa of 0.19. */
  const wakeM = [3, 4, 15, 16, 30, 31];
  const mid = madeUpNight({ wakeEpochs: wakeM, drop: [1500, 2100], seed: 5 });
  const nM = voteNight(realm, mid);
  const tM = tableOf(nM.rows, referenceEpochs(labelsFor(3, wakeM)));
  ok('10 minutes of absent rows in the middle leave 12,000 empty slots', nM.grid.holes === 12000 && nM.grid.placed === mid.acc.length && nM.grid.second === 0, JSON.stringify(nM.grid));
  ok('…and no later epoch moves: 6 wake epochs of 6, no false wake vote, kappa 1', tM.a === 6 && tM.b === 0 && tM.c === 0 && near(kappa2(tM).kappa, 1), JSON.stringify(tM));
  ok('…and the 2 epochs of the hole have no sure vote', nM.rows.filter((r) => r.tMin >= 25 && r.tMin < 35 && r.vote != null).length === 0);
  /* Stamps with jitter (board #20217, finding 3). Half of the rows find a full slot, and the tool refuses. */
  const jit = madeUpNight({ wakeEpochs: wakeM, seed: 5 });
  const rj = mulberry32(9);
  let lastJ = -Infinity;
  jit.acc = jit.acc.map((r) => {
    lastJ = Math.max(lastJ, r.tsMs + Math.round((rj() - 0.5) * 200));
    return { ...r, tsMs: lastJ };
  });
  const nJ = voteNight(realm, jit);
  ok('stamps with a jitter of 0.1 s are refused: too many rows find a full slot', /found a full slot/.test(nJ.refused || '') && nJ.rows.length === 0, String(nJ.refused));
  /* A share at the limit passes: 1 row of 100 has the stamp of the row before it, in the first 10 minutes. */
  const few = madeUpNight({ wakeEpochs: wakeM, seed: 5 });
  const nDup = Math.floor(few.acc.length * MAX_SECOND_SHARE);
  for (let k = 0; k < nDup; k++) few.acc[k * 5 + 1] = { ...few.acc[k * 5 + 1], tsMs: few.acc[k * 5].tsMs };
  const nF = voteNight(realm, few);
  ok(
    'a share of rows in a full slot at the limit of 0.01 is not refused',
    nF.refused === null && nF.grid.second === nDup && nF.grid.secondShare <= MAX_SECOND_SHARE,
    JSON.stringify(nF.grid || nF.refused)
  );
  few.acc[nDup * 5 + 1] = { ...few.acc[nDup * 5 + 1], tsMs: few.acc[nDup * 5].tsMs };
  ok('…and one more such row is refused', /found a full slot/.test(voteNight(realm, few).refused || ''));
  const gS = gridByStamp(
    [
      { tsMs: 1000, x: 1 },
      { tsMs: 1050, x: 2 },
      { tsMs: 1052, x: 3 },
      { tsMs: 1200, x: 4 },
      { tsMs: 900, x: 5 },
      { tsMs: NaN, x: 6 },
      { tsMs: 1250, x: 7 }
    ],
    20,
    1000,
    0.25
  );
  ok(
    'the grid puts each row in the slot of its stamp, and counts the second row of a slot and the rows outside',
    gS.slots === 5 &&
      gS.acc[0].x === 1 &&
      gS.acc[1].x === 2 &&
      Number.isNaN(gS.acc[2].x) &&
      Number.isNaN(gS.acc[3].x) &&
      gS.acc[4].x === 4 &&
      gS.placed === 3 &&
      gS.holes === 2 &&
      gS.second === 1 &&
      gS.outside === 3,
    JSON.stringify(gS)
  );
  /* The covered share (finding 2): 110 of 180 minutes hold no row, so 22 of 36 epochs have no vote. */
  const far = madeUpNight({ wakeEpochs: [1, 2, 30, 31], drop: [1500, 8100], seed: 6 });
  const tFar = tableOf(voteNight(realm, far).rows, referenceEpochs(labelsFor(3, [1, 2, 30, 31])));
  ok('a recording with 110 of 180 minutes absent has a covered share of 14 of 36', near(coveredShare(tFar), 14 / 36) && tFar.noVote === 22, JSON.stringify(tFar));
  ok('…and its voted share alone does not show the hole', votedShare(tFar) > 0.5, String(votedShare(tFar)));
  /* The span. A made-up recording starts 30 minutes before the first label, with strong motion
     in those 30 minutes. Only the span of the labels must enter the shipped function. */
  const pre = madeUpNight({ hours: 3.5, strongEpochs: [0, 1, 2, 3, 4, 5], wakeEpochs: wake.map((e) => e + 6), seed: 5 });
  const span = labelSpan(pre.acc[0].tsMs + 1800000, labelsFor(3, wake).length + 4);
  ok('the span goes from the first label to the end of the last full epoch', span.refused === null && span.t0Ms === pre.acc[0].tsMs + 1800000 && span.durSec === 10800, JSON.stringify(span));
  ok('a hypnogram with no start time is refused', /no start time/.test(labelSpan(null, 360).refused || '') && /no full epoch/.test(labelSpan(0, 9).refused || ''));
  const cut = cutToSpan(pre.acc, span.t0Ms, span.durSec);
  ok('the cut keeps the samples of the span only', cut.length === 10800 * pre.fs && cut[0].tsMs === span.t0Ms, String(cut.length));
  const tCut = tableOf(voteNight(realm, { acc: cut, fs: pre.fs, durSec: span.durSec, t0Ms: span.t0Ms, onDevice: false }).rows, referenceEpochs(labelsFor(3, wake)));
  ok('with the span of the labels the six wake epochs vote wake', tCut.a === 6 && tCut.b === 0 && tCut.c === 0, JSON.stringify(tCut));
  const full = voteNight(realm, pre)
    .rows.filter((r) => r.tMin >= 30)
    .map((r) => ({ ...r, tMin: r.tMin - 30 }));
  const tFull = tableOf(full, referenceEpochs(labelsFor(3, wake)));
  ok('with the full recording the strong motion before the labels moves the scale, and no wake vote stays', tFull.a === 0, JSON.stringify(tFull));
  /* The grid stays on the first label when the first samples are absent. */
  const late = voteNight(realm, { acc: cut.slice(600 * pre.fs), fs: pre.fs, durSec: span.durSec, t0Ms: span.t0Ms, onDevice: false });
  const tLate = tableOf(late.rows, referenceEpochs(labelsFor(3, wake)));
  ok('absent samples at the start do not move the grid', tLate.a === 6 && tLate.b === 0 && tLate.noVote + tLate.abstained >= 2, JSON.stringify(tLate));
  /* A night with no stamp is refused. */
  const nS = madeUpNight({ wakeEpochs: wake, hours: 1 });
  nS.acc[0] = { ...nS.acc[0], tsMs: null };
  ok('a night with no start stamp is refused', /no stamp/.test(voteNight(realm, nS).refused || ''));
  /* A night of noise only has no movement range. The shipped function gives no vote there (board
     #19855), and the tool reads each epoch with samples as covered with no vote. */
  const nN = voteNight(realm, madeUpNight({ wakeEpochs: [], seed: 3 }));
  const tN = tableOf(nN.rows, referenceEpochs(labelsFor(3, [])));
  ok('a night of noise is not refused, and its cause is no-motion-range', nN.refused === null && nN.cause === 'no-motion-range' && nN.rate === null, `${nN.refused} ${nN.cause}`);
  ok('…each of its 36 epochs is covered and has no vote', nN.rows.length === 36 && tN.abstained === 36 && tN.noVote === 0 && tN.a + tN.b + tN.c + tN.d === 0, JSON.stringify(tN));
  ok('…and it has no kappa', kappa2(tN).kappa === null, String(kappa2(tN).kappa));
  /* The same night with no row from 60 to 120 min: the 12 epochs of the hole have no row. */
  const nNh = voteNight(realm, madeUpNight({ wakeEpochs: [], seed: 3, drop: [3600, 7200] }));
  const tNh = tableOf(nNh.rows, referenceEpochs(labelsFor(3, [])));
  ok('a night of noise with 60 minutes absent has 24 covered epochs and 12 with no row', nNh.cause === 'no-motion-range' && tNh.abstained === 24 && tNh.noVote === 12, JSON.stringify(tNh));
  /* Two epochs with strong motion lift the scale, so the four moving epochs get the middle vote. */
  const ambRows = voteNight(realm, madeUpNight({ wakeEpochs: [3, 4, 15, 16], strongEpochs: [30, 31], seed: 7 })).rows.filter((r) => r.raw === 'Ambiguous');
  ok('an Ambiguous vote of the shipped function is no vote', ambRows.length === 4 && ambRows.every((r) => r.vote === null), String(ambRows.length));
  /* A night with movement under a reference with one class: kappa has no value. */
  const nW = voteNight(realm, madeUpNight({ wakeEpochs: wake, mildEpochs: [20, 21, 22], seed: 3 }));
  const tW = tableOf(nW.rows, referenceEpochs(labelsFor(3, [])));
  const kW = kappa2(tW);
  ok('a night with no wake in the reference has no kappa', kW.kappa === null && /one class/.test(kW.reason) && tW.b === wake.length && tW.a === 0, JSON.stringify([kW.kappa, kW.reason, tW]));

  /* The rate comes from the stamps (the head fcd8a5395 of the node branch). */
  const odd = (fsTrue) => {
    const base = madeUpNight({ wakeEpochs: wakeM, seed: 5, fs: 1 });
    const rnd = mulberry32(5);
    const w = new Set(wakeM);
    const acc = Array.from({ length: Math.round(base.durSec * fsTrue) }, (_, i) => {
      const t = i / fsTrue;
      const amp = w.has(Math.floor(t / EPOCH_SEC)) ? 0.25 : 0.002;
      return { tsMs: 1700000000000 + Math.round(t * 1000), x: (rnd() - 0.5) * amp, y: (rnd() - 0.5) * amp, z: 1 + (rnd() - 0.5) * amp };
    });
    return { acc, durSec: base.durSec, onDevice: false };
  };
  const o25 = odd(25.35);
  const n25 = voteNight(realm, { ...o25, fs: 25 });
  const t25 = tableOf(n25.rows, referenceEpochs(labelsFor(3, wakeM)));
  ok(
    'a night at 25.35 Hz with a stated rate of 25 is not refused: the rate comes from the stamps',
    n25.refused === null && near(n25.grid.fsMeasured, 25.35, 0.02) && n25.grid.fsStated === 25,
    JSON.stringify(n25.grid || n25.refused)
  );
  ok('…and its motion stays in its epochs: 6 wake epochs of 6 and no false wake vote', t25.a === 6 && t25.b === 0 && t25.c === 0, JSON.stringify(t25));
  ok('…and a grid at the stated rate of 25 leaves more than 1 row of 100 with no slot', gridByStamp(o25.acc, 25, 1700000000000, o25.durSec).secondShare > MAX_SECOND_SHARE);
  const o50 = odd(50.71);
  const n50 = voteNight(realm, { ...o50, fs: 50 });
  ok(
    'a night at 50.71 Hz is not refused: a row within 1 ms of the edge takes the empty next slot',
    n50.refused === null && n50.grid.moved > 0 && n50.grid.secondShare <= MAX_SECOND_SHARE,
    JSON.stringify(n50.grid || n50.refused)
  );
  /* 25 Hz exactly: a block ends on the row 10 s after its first row, so 5 blocks need 1251 rows. */
  const even = Array.from({ length: 1251 }, (_, i) => ({ tsMs: 1700000000000 + i * 40 }));
  ok(
    '4 blocks of 10 s give no rate, and 5 blocks give the rate',
    blockRate(even.slice(0, 1250), false) === null && blockRate(even, false) === 25,
    `${blockRate(even.slice(0, 1250), false)} ${blockRate(even, false)}`
  );
  /* The copy of the rate rule against the parser of the node, on the same made-up rows (finding 3). */
  /* The text of a made-up recording, which the tool writes itself: no box wrote a sidecar beside it. */
  function synthAccText(rows, device = true) {
    const head = `Phone timestamp;${device ? 'sensor timestamp [ns];' : ''}X [mg];Y [mg];Z [mg]`;
    const body = rows.map(
      (r) => `${new Date(r.tsMs).toISOString().replace('Z', '')};${device ? `${(r.tsMs - 1700000000000) * 1e6};` : ''}${(r.x * 1000).toFixed(1)};${(r.y * 1000).toFixed(1)};${(r.z * 1000).toFixed(1)}`
    );
    return [head, ...body].join('\n');
  }
  const parsed25 = realm.ECGDSP.parseDeviceACC(synthAccText(o25.acc), {});
  ok(
    'the rate of the tool is the rate of the parser of the node on the same rows',
    parsed25 != null && near(parsed25.accFs ?? parsed25.fs, blockRate(o25.acc, true), 1e-9),
    `${parsed25 && (parsed25.accFs ?? parsed25.fs)} ${blockRate(o25.acc, true)}`
  );
  /* Losses at equal steps (board #20296): 0.9 s or 0.2 s absent in each 5 s. */
  const lossy = (lostMs) => o25.acc.filter((r) => (r.tsMs - 1700000000000) % 5000 >= lostMs);
  const parsedLoss = realm.ECGDSP.parseDeviceACC(synthAccText(lossy(900)), {});
  ok(
    '…also with 0.9 s lost in each 5 s, on the clock of the device',
    near(parsedLoss.accFs ?? parsedLoss.fs, blockRate(lossy(900), true), 1e-9),
    `${parsedLoss.accFs ?? parsedLoss.fs} ${blockRate(lossy(900), true)}`
  );
  ok(
    'with 0.9 s lost in each 5 s the rate stays 25.35 on each clock',
    near(blockRate(lossy(900), true), 25.35, 0.02) && near(blockRate(lossy(900), false), 25.35, 0.02),
    `${blockRate(lossy(900), true)} ${blockRate(lossy(900), false)}`
  );
  ok(
    'with 0.2 s lost in each 5 s the rate stays 25.35 on the clock of the device, and on host stamps it is lower',
    near(blockRate(lossy(200), true), 25.35, 0.02) && blockRate(lossy(200), false) < 25,
    `${blockRate(lossy(200), true)} ${blockRate(lossy(200), false)}`
  );
  const nLoss = voteNight(realm, { acc: lossy(900), fs: 25, durSec: o25.durSec, t0Ms: 1700000000000, onDevice: false });
  const tLoss = tableOf(nLoss.rows, referenceEpochs(labelsFor(3, wakeM)));
  ok(
    'a night with 0.9 s lost in each 5 s is not refused, and its 6 wake epochs stay',
    nLoss.refused === null && tLoss.a === 6 && tLoss.b === 0 && tLoss.c === 0,
    `${nLoss.refused} ${JSON.stringify(tLoss)}`
  );
  /* One row lost in each 100 (board #20318), with exact stamps: a step of two median steps. */
  const exact = Array.from({ length: 6000 }, (_, i) => ({ tsMs: 1700000000000 + (i * 1000) / 25.35 }));
  const oneLost = exact.filter((_, i) => i % 100 !== 50);
  ok(
    'with one row lost in each 100 the rate stays 25.35 on the clock of the device, and on host stamps it is lower',
    near(blockRate(oneLost, true), 25.35, 0.005) && near(blockRate(oneLost, false), 25.05, 0.05),
    `${blockRate(oneLost, true)} ${blockRate(oneLost, false)}`
  );
  /* A stamp that steps back inside a block (board #20328): each row after the step is `backMs` early. */
  const back = (backMs) => exact.map((r, i) => ({ tsMs: r.tsMs - Math.floor((r.tsMs - 1700000000000 - 2500) / 5000 + 1) * backMs }));
  ok('with a step of 0.2 s back in each 5 s the rate stays 25.35 on the clock of the device', near(blockRate(back(200), true), 25.35, 0.02), `${blockRate(back(200), true)}`);
  ok(
    'with a step of 1 s back in each 5 s the rate stays 25.35 on host stamps, and a step of 0.4 s back makes it higher',
    near(blockRate(back(1000), false), 25.35, 0.02) && blockRate(back(400), false) > 26,
    `${blockRate(back(1000), false)} ${blockRate(back(400), false)}`
  );
  const parsedBack = realm.ECGDSP.parseDeviceACC(synthAccText(back(200).map((r) => ({ tsMs: Math.round(r.tsMs), x: 0, y: 0, z: 1 }))), {});
  ok(
    '…and the parser of the node gives the same rate on the rows with the step back',
    parsedBack != null &&
      near(
        parsedBack.accFs ?? parsedBack.fs,
        blockRate(
          back(200).map((r) => ({ tsMs: Math.round(r.tsMs) })),
          true
        ),
        1e-9
      ),
    `${parsedBack && (parsedBack.accFs ?? parsedBack.fs)}`
  );
  /* The host arm against the parser (board #20371, finding 2): a text with no column of the device. */
  const hostFs = (rows) => {
    const p = realm.ECGDSP.parseDeviceACC(synthAccText(rows, false), {});
    return p == null ? null : (p.accFs ?? p.fs);
  };
  const backHost = back(1000).map((r) => ({ tsMs: Math.round(r.tsMs), x: 0, y: 0, z: 1 }));
  ok(
    'on host stamps the parser of the node gives the rate of the tool with 0.2 s lost in each 5 s',
    near(hostFs(lossy(200)), blockRate(lossy(200), false), 1e-9) && !near(hostFs(lossy(200)), blockRate(lossy(200), true), 0.5),
    `${hostFs(lossy(200))} ${blockRate(lossy(200), false)} ${blockRate(lossy(200), true)}`
  );
  ok('…and with a step of 1 s back in each 5 s', near(hostFs(backHost), blockRate(backHost, false), 1e-9) && near(hostFs(backHost), 25.35, 0.02), `${hostFs(backHost)} ${blockRate(backHost, false)}`);
  const noClock = (f) => {
    try {
      f();
      return false;
    } catch (e) {
      return e instanceof TypeError;
    }
  };
  ok(
    'a caller that does not state the clock gets an error, from the rate and from the night',
    noClock(() => blockRate(even)) && noClock(() => voteNight(realm, { acc: o25.acc, fs: 25, durSec: o25.durSec })),
    ''
  );
  /* On host stamps the rate of this night is 24.35, and its rows then find full slots. */
  const byClock = (onDevice) => voteNight(realm, { acc: lossy(200), fs: 25, durSec: o25.durSec, t0Ms: 1700000000000, onDevice });
  ok(
    'the night takes the rule of its clock',
    byClock(true).refused === null && near(byClock(true).grid.fsMeasured, 25.35, 0.02) && /the rate of 24\.\d\d Hz/.test(byClock(false).refused || ''),
    `${byClock(true).refused} | ${byClock(false).refused}`
  );
  /* The two rates must agree within 5 % (finding 2). */
  ok(
    'a rate 5 % from the stated rate passes, and a rate above 5 % does not',
    rateDiff(26.25, 25) <= MAX_RATE_DIFF && rateDiff(26.26, 25) > MAX_RATE_DIFF && rateDiff(23.75, 25) <= MAX_RATE_DIFF && rateDiff(23.74, 25) > MAX_RATE_DIFF
  );
  ok('no rate from the stamps, or no stated rate, gives no difference', rateDiff(null, 25) === null && rateDiff(25, null) === null);
  const half = voteNight(realm, { acc: o25.acc.filter((_, i) => i % 2 === 0), fs: 25, durSec: o25.durSec, onDevice: false });
  ok('a night that loses each second row is refused: the two rates differ', /stated rate is 25 Hz/.test(half.refused || ''), String(half.refused));
  /* The edge rule at 50 Hz: a slot is 20 ms, and slot 10 has its middle at 200 ms and its edges at 190 and 210 ms. */
  const g50 = (ms) => gridByStamp([{ tsMs: 200 }, { tsMs: ms }], 50, 0, 1);
  ok('a row 1 ms before the next slot takes that slot when its own is full', g50(209).moved === 1 && Number.isFinite(g50(209).acc[11].tsMs) && g50(209).acc[11].tsMs === 209);
  ok('…and a row 2 ms before the next slot does not', g50(208).moved === 0 && g50(208).second === 1);
  ok('a row 1 ms after the slot before takes that slot when its own is full', g50(191).moved === 1 && g50(191).acc[9].tsMs === 191);
  ok('…and a row 2 ms after the slot before does not', g50(192).moved === 0 && g50(192).second === 1);
  ok('a row moves to no full slot', gridByStamp([{ tsMs: 200 }, { tsMs: 220 }, { tsMs: 209 }], 50, 0, 1).second === 1);
  ok('a row with a stamp before the start of the span is outside the span', gridByStamp([{ tsMs: -5 }, { tsMs: 0 }], 50, 0, 1).outside === 1);
  /* 10 minutes at 500 Hz: a slot is 2 ms, so the edge rule has no room (Heron, board #20652). */
  const n500 = voteNight(realm, { acc: Array.from({ length: 300000 }, (_, i) => ({ tsMs: 1700000000000 + i * 2, x: 0, y: 0, z: 1 })), fs: 500, durSec: 600, onDevice: false });
  ok('a rate of 500 Hz is refused by name: the edge rule of the grid has no room', /500\.00 Hz is 500 Hz or more/.test(n500.refused || '') && n500.rows.length === 0, String(n500.refused));
  /* The stamp check of the read (Kestrel, board #20490). */
  const passed = () => ({ verdict: { status: 'PASS' }, rows: [{ why: [] }] });
  const failed = () => ({ verdict: { status: 'FAIL' }, rows: [{ why: ['no service stamp'] }] });
  ok('a text whose stamp check passes is not refused', stampRefusal('/x/PRE.md', passed) === null);
  ok('a text whose stamp check fails is refused, and the refusal names the reason', /PRE\.md gives FAIL: no service stamp/.test(stampRefusal('/x/PRE.md', failed) || ''));
  ok('no text path is refused', /no pre-statement path/.test(stampRefusal(null, passed) || ''));
  ok(
    'a stamp check that throws is refused',
    /threw: boom/.test(
      stampRefusal('/x/PRE.md', () => {
        throw new Error('boom');
      }) || ''
    )
  );
  ok('the real check refuses an absent text', stampRefusal(join(ROOT, 'pre-statements', 'no-such-text.md')) !== null);

  // 6 · question 1 over recordings, with the interval
  const nights = [];
  for (let s = 0; s < 8; s++) {
    const w = [2 + s, 3 + s, 20, 21, 28];
    const v = voteNight(realm, madeUpNight({ wakeEpochs: w, seed: 10 + s }));
    nights.push({ id: `n${s}`, refused: v.refused, table: tableOf(v.rows, referenceEpochs(labelsFor(3, s % 2 ? [...w, 10, 11] : w))) });
  }
  nights.push({ id: 'bad', refused: 'made-up refusal', table: null });
  nights.push({ id: 'empty', refused: null, table: tableOf([], referenceEpochs(labelsFor(3, [2]))) });
  const q1 = scoreQ1(nights, { minRecordings: 8 });
  /* A night with no movement range is not scored, and its 36 epochs lower the voted share. */
  const tNw = tableOf(nN.rows, referenceEpochs(labelsFor(3, [2, 3])));
  const q1s = scoreQ1([...nights, { id: 'still', refused: null, cause: nN.cause, table: tNw }], { minRecordings: 8 });
  ok(
    '…and the tool counts its 36 epochs and its 2 reference wake epochs',
    q1s.noRange.recordings === 1 &&
      q1s.noRange.epochs === 36 &&
      q1s.noRange.wakeEpochs === 2 &&
      q1.noRange.recordings === 0 &&
      q1s.notScored.some((r) => r.id === 'still' && r.why === 'no movement range') &&
      !q1s.refused.some((r) => r.id === 'still'),
    JSON.stringify(q1s.noRange)
  );
  const strictOf = (ns) => kappa2(strictTable(addTables(ns.map((n) => n.table)))).kappa;
  ok(
    '…and the strict kappa reads it: its 2 wake epochs count as wrong votes',
    near(q1s.kappaStrict, strictOf([...nights.filter((n) => n.table), { table: tNw }])) && q1s.kappaStrict < q1.kappaStrict,
    `${q1s.kappaStrict} ${q1.kappaStrict}`
  );
  const vNone = verdictObject(
    scoreQ1([
      { id: 'x', refused: 'r', table: null },
      { id: 'still', refused: null, cause: nN.cause, table: tNw }
    ]),
    { commit: null, commitReason: 'selftest', at: '2026-12-22T00:00:00Z' }
  );
  ok('NOT_RUN with a recording that the tool did not refuse names the count of such recordings', vNone.status === 'NOT_RUN' && /1 of 2 recordings are not refused/.test(vNone.reason), vNone.reason);
  const cellsQ1 = q1.epochs;
  ok(
    'a night with no movement range is not scored, and the voted share counts its 36 epochs',
    q1s.scored === 8 && q1s.shareRecordings === 10 && near(q1s.kappa, q1.kappa) && near(q1s.votedShare, cellsQ1 / (cellsQ1 + q1.abstained + 36)) && q1s.votedShare < q1.votedShare,
    `${q1s.scored} ${q1s.shareRecordings} ${q1s.votedShare} ${q1.votedShare}`
  );
  ok(
    'question 1 counts 10 recordings, 8 scored and 2 not',
    q1.eligible === 10 && q1.scored === 8 && q1.refused.length === 1 && q1.refused[0].id === 'bad' && q1.notScored.length === 1 && q1.notScored[0].id === 'empty',
    JSON.stringify([q1.refused, q1.notScored])
  );
  ok(
    '…it gives the voted share, the strict kappa and the largest kappa of the margins',
    q1.votedShare > 0.5 && q1.votedShare <= 1 && q1.kappaStrict <= q1.kappa && q1.kappaMax >= q1.kappa - 1e-9,
    `${q1.votedShare} ${q1.kappaStrict} ${q1.kappaMax}`
  );
  ok(
    '…and the median and the quartiles of the 8 recordings',
    q1.perRecording.n === 8 && q1.perRecording.q1 <= q1.perRecording.median && q1.perRecording.median <= q1.perRecording.q3 && q1.perRecording.noKappa === 0,
    JSON.stringify(q1.perRecording)
  );
  const q1u = scoreQ1(nights, { minRecordings: 9 });
  ok('8 scored recordings under a minimum of 9 are underpowered', q1u.result === 'underpowered' && scoreQ1(nights).result === 'underpowered', q1u.result);
  const vu = verdictObject(q1u, { commit: null, commitReason: 'selftest', at: '2026-12-22T00:00:00Z' });
  ok('…and the verdict is UNDERPOWERED with the two counts', vu.status === 'UNDERPOWERED' && /8 scored/.test(vu.reason) && /is 9/.test(vu.reason), `${vu.status} ${vu.reason}`);
  /* The floors of the two shares come before pass and fail (findings 2 and 3). */
  const holed = Array.from({ length: 8 }, (_, i) => ({ id: `h${i}`, refused: null, table: tFar }));
  const q1h = scoreQ1(holed, { minRecordings: 8 });
  const vh = verdictObject(q1h, { commit: null, commitReason: 'selftest', at: '2026-12-22T00:00:00Z' });
  ok('8 recordings with a covered share of 14 of 36 are underpowered', q1h.result === 'underpowered' && near(q1h.coveredShare, 14 / 36), `${q1h.result} ${q1h.coveredShare}`);
  ok(
    '…and the verdict is UNDERPOWERED and names the two shares and the two floors',
    vh.status === 'UNDERPOWERED' && /covered share 0\.389 against a floor of 0\.5/.test(vh.reason) && /voted share/.test(vh.reason),
    `${vh.status} ${vh.reason}`
  );
  /* A reference with one class (finding 4): the tool examined the recordings, so NOT_RUN is wrong. */
  const oneClass = Array.from({ length: 60 }, (_, i) => ({
    id: `o${i}`,
    refused: null,
    table: { a: 0, b: 2, c: 0, d: 30, abstained: 4, abstainedWake: 0, abstainedSleep: 4, noReference: 0, noVote: 0 }
  }));
  const q1o = scoreQ1(oneClass);
  const vo = verdictObject(q1o, { commit: null, commitReason: 'selftest', at: '2026-12-22T00:00:00Z' });
  ok('60 scored recordings with one class in the reference are unknown', q1o.result === 'unknown' && q1o.scored === 60 && q1o.kappa === null, q1o.result);
  ok(
    '…and the verdict is UNKNOWN with 60 checked and the reason',
    vo.status === 'UNKNOWN' && vo.population.checked === 60 && vo.population.excluded === 0 && /one class/.test(vo.reason),
    `${vo.status} ${JSON.stringify(vo.population)} ${vo.reason}`
  );
  /* The interval draws persons: two recordings of one person go together into a draw. */
  const pair = [1, 2, 3, 4].flatMap((p) => [
    { p, v: p },
    { p, v: p }
  ]);
  const meanOf = (pick) => pick.reduce((s2, x) => s2 + x.v, 0) / pick.length;
  const bRec = bootstrap(pair, meanOf, 2000, BOOT_SEED);
  const bPer = bootstrap(pair, meanOf, 2000, BOOT_SEED, (x) => x.p);
  ok('an interval over persons is wider than an interval over their recordings', bPer.hi - bPer.lo > bRec.hi - bRec.lo, `${bPer.lo}..${bPer.hi} ${bRec.lo}..${bRec.hi}`);
  ok('…and one person only gives no interval', bootstrap(pair.slice(0, 2), meanOf, 2000, BOOT_SEED, (x) => x.p).lo === null);
  ok('…its interval holds the pooled kappa', q1.lo <= q1.kappa && q1.kappa <= q1.hi, `${q1.lo} ${q1.kappa} ${q1.hi}`);
  ok('…and the same seed gives the same interval', scoreQ1(nights).lo === q1.lo && scoreQ1(nights).hi === q1.hi);
  ok('…and the made-up set passes', q1.result === 'pass', `${q1.result} ${q1.kappa} ${q1.lo}`);
  const v1 = verdictObject(q1, { commit: null, commitReason: 'selftest', at: '2026-12-22T00:00:00Z' });
  ok('the verdict has checked + excluded = eligible', v1.population.checked + v1.population.excluded === v1.population.eligible && v1.status === 'PASS');
  ok(
    'no scored recording gives NOT_RUN and a null result',
    verdictObject(scoreQ1([{ id: 'x', refused: 'r', table: null }]), { commit: null, commitReason: 'selftest', at: '2026-12-22T00:00:00Z' }).status === 'NOT_RUN'
  );

  // 7 · question 2
  /* The wake share is not related to the rate here, so the partial correlation stays high. */
  const zs = [5, 11, 2, 8, 0, 9, 3, 10, 1, 7, 4, 6];
  const q2 = scoreQ2(
    Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, refused: null, rate: 50 + 3 * i, stageKappa: 0.1 + 0.05 * i, wakeShare: 0.05 + 0.02 * zs[i] })),
    { minRecordings: 10 }
  );
  ok('a rate that ranks the stage kappa gives a correlation of 1 and a pass', near(q2.rho, 1, 1e-6) && near(q2.rawRho, 1) && q2.result === 'pass', `${q2.rho} ${q2.result}`);
  /* The rate and the stage kappa each follow the wake share, with small noise that is not shared.
     The raw correlation is high. With the wake share held, the interval holds 0. */
  const rz = mulberry32(7);
  const conf = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, refused: null, wakeShare: i / 60, rate: i + (rz() - 0.5) * 8, stageKappa: i + (rz() - 0.5) * 8 }));
  const q2c = scoreQ2(conf);
  ok('a correlation that comes through the wake share alone is high raw', q2c.rawRho > 0.9, String(q2c.rawRho));
  ok('…and it fails with the wake share held', q2c.rho < 0.5 && q2c.lo <= 0 && q2c.result === 'fail', `${q2c.rho} ${q2c.lo} ${q2c.hi} ${q2c.result}`);
  ok(
    'the partial correlation of a hand case is (0.6 - 0.8 × 0.8) / 0.36',
    near(partialSpearman([1, 2, 3, 4], [2, 1, 4, 3], [2, 1, 3, 4]) ?? NaN, (0.6 - 0.64) / 0.36, 1e-9),
    String(partialSpearman([1, 2, 3, 4], [2, 1, 4, 3], [2, 1, 3, 4]))
  );
  ok('12 recordings under the minimum of 50 are underpowered', scoreQ2(Array.from({ length: 12 }, (_, i) => ({ rate: i, stageKappa: i, wakeShare: zs[i] }))).result === 'underpowered');
  ok(
    'each question prints its count of used draws: one draw of 2,000 gave no value in the set of 12',
    q1.draws === BOOT_DRAWS && q2.draws === 1999 && q2c.draws === BOOT_DRAWS,
    `${q1.draws} ${q2.draws}`
  );
  const q2l = scoreQ2([
    { id: 'a', refused: 'made-up refusal' },
    { id: 'b', refused: null, rate: null, stageKappa: 0.2, wakeShare: 0.1 },
    { id: 'c', refused: null, rate: 60, stageKappa: null, wakeShare: 0.1 },
    { id: 'd', refused: null, rate: 60, stageKappa: 0.2, wakeShare: null },
    { id: 'e', refused: null, rate: 60, stageKappa: 0.2, wakeShare: 0.1 }
  ]);
  ok(
    'question 2 names each recording that left, with its reason',
    q2l.eligible === 5 && q2l.n === 1 && q2l.left.map((l) => l.id + ':' + l.why).join('|') === 'a:made-up refusal|b:no consensus rate|c:no kappa of the stage|d:no wake share',
    JSON.stringify(q2l.left)
  );
  ok('…and the recordings that left plus the ones that stay are all of them', q2c.left.length + q2c.n === q2c.eligible && q2c.left.length === 0);
  ok('a fail with an upper limit below 0.30 says that the rate does not rank nights', citationQ2('fail', 0.29) === 'the rate does not rank nights');
  ok('a fail with an upper limit of 0.30 or more says that the study did not show it', /did not show/.test(citationQ2('fail', 0.3)) && /did not show/.test(citationQ2('fail', 0.52)));
  ok(
    'no fail and no pass says that the study did not decide',
    /did not decide/.test(citationQ2('not decided', 0.2)) && /did not decide/.test(citationQ2('underpowered', 0.1)) && citationQ2('pass', 0.7) === null
  );
  ok(
    'a recording with no wake share does not count',
    scoreQ2([
      { rate: 1, stageKappa: 1, wakeShare: null },
      { rate: 2, stageKappa: 2, wakeShare: 0.1 },
      { rate: 3, stageKappa: 3, wakeShare: 0.2 }
    ]).n === 2
  );
  /* The kappa of the heartbeat stage, in two classes, on each epoch with a stage and a reference. */
  const sk = stageKappa(
    [
      { tMin: 0, stage: 'Wake' },
      { tMin: 5, stage: 'Light' },
      { tMin: 10, stage: 'REM' },
      { tMin: 15, stage: 'Wake' },
      { tMin: 20, stage: null },
      { tMin: 25, stage: 'Deep' }
    ],
    [
      { tMin: 0, ref: 'wake' },
      { tMin: 5, ref: 'sleep' },
      { tMin: 10, ref: 'wake' },
      { tMin: 15, ref: 'sleep' },
      { tMin: 20, ref: 'wake' },
      { tMin: 25, ref: 'sleep' }
    ]
  );
  ok('the stage kappa reads Wake as wake and each other stage as sleep', sk.table.a === 1 && sk.table.b === 1 && sk.table.c === 1 && sk.table.d === 2, JSON.stringify(sk.table));
  ok('…an epoch with no stage is no epoch of it', sk.n === 5 && sk.table.noVote === 1 && near(sk.kappa, (0.6 - (2 * 2 + 3 * 3) / 25) / (1 - 13 / 25)), String(sk.kappa));
  ok('the wake share reads the epochs with a class only', near(wakeShare([{ ref: 'wake' }, { ref: 'sleep' }, { ref: 'sleep' }, { ref: null }]), 1 / 3));
  ok(
    'two recordings do not run question 2',
    scoreQ2([
      { rate: 1, stageKappa: 1 },
      { rate: 2, stageKappa: 2 }
    ]).result === 'not run'
  );

  // 8 · the axis map
  ok('there are 24 rotations, each one time', ROTATIONS.length === 24 && new Set(ROTATIONS.map(rotationName)).size === 24);
  const postures = [
    [0, 0, 1],
    [0, 0, -1],
    [-1, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0.3, 0.2, 0.93],
    [-0.9, 0.3, 0.3]
  ];
  const named = postures.map((g) => ({ g, ref: realm.MOTIONDSP.classifyGravity(g[0], g[1], g[2], 'h10-strap') }));
  ok('the four postures of the shipped function occur in the made-up set', new Set(named.map((n) => n.ref)).size === 4, [...new Set(named.map((n) => n.ref))].join(','));
  const R0 = ROTATIONS[13];
  /* The recorder frame holds each vector under the inverse of R0, so R0 is the map to find. */
  const inv = ROTATIONS.find((R) => postures.every((g) => rotate(rotate(g, R), R0).every((c, i) => near(c, g[i]))));
  ok('each rotation has its inverse in the list', Boolean(inv));
  const br = bestRotation(
    realm,
    named.map((n) => ({ g: rotate(n.g, inv), ref: n.ref }))
  );
  ok(
    'the tool finds the known rotation and its twin, a half turn about Z',
    br.refused === null && br.ties.length === 2 && br.ties.includes(rotationName(R0)) && br.best.share === 1,
    `${br.refused} ${br.best && br.best.name} want ${rotationName(R0)}`
  );
  ok('…and it states the agreement of each of the 24', br.all.length === 24 && br.all.every((r) => r.n === named.length));
  ok(
    'each of the 24 maps has one twin, and no map is its own twin',
    ROTATIONS.every((a) => ROTATIONS.filter((b) => isTwin(a, b)).length === 1 && !isTwin(a, a))
  );
  ok('a set with one posture only gives a tie, and the tool refuses the map', /rotations give the same agreement/.test(bestRotation(realm, [{ g: [0, 0, 1], ref: 'supine' }]).refused || ''));
  const left = bestRotation(realm, [...named.map((n) => ({ g: rotate(n.g, inv), ref: n.ref })), { g: [0, 1, 0], ref: 'left' }]);
  ok('a reference with the name left is refused by name, and it gives no share', /no posture with the name left$/.test(left.refused || '') && left.best === null, String(left.refused));
  ok('the list of names is the set that the shipped function gives', [...new Set(named.map((n) => n.ref))].sort().join() === [...POSTURE_NAMES].sort().join());
  ok('a set with no reference is refused', /no epoch/.test(bestRotation(realm, [{ g: [0, 0, 1], ref: null }]).refused || ''));

  return { pass, fails };
}

/* THE READ NEEDS THE STAMPS (Kestrel, board #20490). Before the one read, the tool checks the stamped
   text with `verify` of tools/pre-statement-stamp.mjs. It refuses unless that check gives PASS. The
   self-test gives `check` a made-up result. Returns null or the reason of the refusal. */
export function stampRefusal(textPath, check = (f) => verifyStamps([f])) {
  if (!textPath) return 'no pre-statement path: the read needs the stamped text (--pre <path>)';
  let r;
  try {
    r = check(textPath);
  } catch (e) {
    return `the stamp check threw: ${e.message}`;
  }
  const st = r?.verdict?.status;
  if (st === 'PASS') return null;
  const why = (r?.rows || []).flatMap((x) => x.why || []);
  return `the stamp check of ${basename(textPath)} gives ${st || 'no status'}${why.length ? `: ${why.join('; ')}` : ''}`;
}

/* ── cli ────────────────────────────────────────────────────────────────────────────────────── */
function main(argv) {
  if (argv.includes('--selftest')) {
    const r = selftest();
    for (const f of r.fails) console.error(`✕ ${f}`);
    console.log(r.fails.length ? `${r.fails.length} of ${r.pass + r.fails.length} selftests FAILED` : `all ${r.pass} selftests passed`);
    return r.fails.length ? 1 : 0;
  }
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  const i = argv.indexOf('--pre');
  const refusal = i >= 0 ? stampRefusal(argv[i + 1] || null) : null;
  if (refusal) console.error(`vrtet-score: ${refusal}`);
  const v = verdictObject(
    { eligible: 0, scored: 0, result: 'not run', kappaReason: refusal || 'this tool has no reader of a real set yet: the read waits for the stamp of the pre-statement' },
    { commit: null, commitReason: 'no read', at: new Date().toISOString() }
  );
  console.log(JSON.stringify(v));
  console.error('vrtet-score: no read. Use --selftest or --verdict-sample.');
  return exitFor(v);
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
