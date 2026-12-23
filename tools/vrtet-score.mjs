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

const require_ = createRequire(import.meta.url);
const DexBuild = require_('./build-core.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/vrtet-score.mjs';

/* ── the lines of the pre-statement ─────────────────────────────────────────────────────────── */
export const EPOCH_SEC = 300;
export const LABEL_SEC = 30;
export const GATES = Object.freeze({
  q1: { pass: 0.4, passLower: 0.2, fail: 0.2 },
  q2: { pass: 0.3, passLower: 0 },
  q3: { pass: 0.9, fail: 0.75 }
});
export const SPLIT_COUNT = 93;
export const SPLIT_STEP = 5;
export const BOOT_DRAWS = 2000;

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
export function splitByName(names, expect = SPLIT_COUNT) {
  const base = names.map((n) => basename(String(n)));
  if (new Set(base).size !== base.length) return { refused: 'two recordings have one base name' };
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
export function voteNight(realm, { acc, fs, durSec, stages = null }) {
  const epochs = [];
  for (let t = 0; t + EPOCH_SEC <= durSec; t += EPOCH_SEC) epochs.push({ tMin: t / 60 });
  const st = stages || epochs.map((e) => ({ tMin: e.tMin, stage: 'N2' }));
  const t0 = acc.length && Number.isFinite(acc[0].tsMs) ? acc[0].tsMs : null;
  if (t0 == null) return { refused: 'the first sample has no stamp', rows: [], epochs: epochs.length };
  const ex = realm.ECGDSP.accExtras(acc, fs, t0, durSec, epochs, st);
  if (!ex) return { refused: 'the shipped function returned no result', rows: [], epochs: epochs.length };
  if (!ex.consensus) return { refused: `no consensus block${ex.offReason ? `: ${ex.offReason}` : ''}`, rows: [], epochs: epochs.length };
  const rows = ex.consensus.voteRows.map((r) => ({
    tMin: r.tMin,
    vote: r.vote === 'Wake (motion)' ? 'wake' : r.vote === 'Sleep (still)' ? 'sleep' : null,
    raw: r.vote
  }));
  return { refused: null, rows, epochs: epochs.length, rate: ex.consensus.rate };
}

/* ── the 2 × 2 table and kappa ──────────────────────────────────────────────────────────────────
   a: vote wake, ref wake · b: vote wake, ref sleep · c: vote sleep, ref wake · d: both sleep. */
export function tableOf(voteRows, refRows) {
  const refBy = new Map(refRows.map((r) => [r.tMin.toFixed(1), r.ref]));
  const t = { a: 0, b: 0, c: 0, d: 0, abstained: 0, noReference: 0, noVote: 0 };
  const seen = new Set();
  for (const v of voteRows) {
    const key = v.tMin.toFixed(1);
    seen.add(key);
    const ref = refBy.get(key);
    if (ref == null) t.noReference++;
    else if (v.vote == null) t.abstained++;
    else if (v.vote === 'wake') ref === 'wake' ? t.a++ : t.b++;
    else ref === 'wake' ? t.c++ : t.d++;
  }
  for (const r of refRows) if (r.ref != null && !seen.has(r.tMin.toFixed(1))) t.noVote++;
  return t;
}
export const addTables = (ts) => ts.reduce((s, t) => ({ a: s.a + t.a, b: s.b + t.b, c: s.c + t.c, d: s.d + t.d }), { a: 0, b: 0, c: 0, d: 0 });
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

/* ── the interval: a bootstrap over recordings ──────────────────────────────────────────────── */
export function bootstrap(items, stat, draws = BOOT_DRAWS, seed = 20261222) {
  if (items.length < 2) return { lo: null, hi: null, used: 0, reason: 'fewer than two recordings' };
  const rnd = mulberry32(seed);
  const vals = [];
  for (let k = 0; k < draws; k++) {
    const pick = [];
    for (let i = 0; i < items.length; i++) pick.push(items[Math.floor(rnd() * items.length)]);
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
    if (realm.MOTIONDSP.classifyGravity(v[0], v[1], v[2]) === r.ref) same++;
  }
  return { same, n, share: n ? same / n : null };
}
export function bestRotation(realm, rows) {
  const all = ROTATIONS.map((R, i) => ({ i, name: rotationName(R), ...postureAgreement(realm, rows, R) }));
  if (!all.some((r) => r.n > 0)) return { refused: 'no epoch has a posture reference and three axes', all };
  const top = Math.max(...all.map((r) => r.share ?? -1));
  const ties = all.filter((r) => r.share === top);
  return { refused: ties.length > 1 ? `${ties.length} rotations give the same agreement` : null, best: ties[0], ties: ties.map((t) => t.name), all };
}

/* ── the gates ──────────────────────────────────────────────────────────────────────────────── */
export function judgeQ1(kappa, lo) {
  if (kappa == null) return 'not run';
  if (kappa < GATES.q1.fail) return 'fail';
  if (kappa >= GATES.q1.pass && lo != null && lo >= GATES.q1.passLower) return 'pass';
  return 'not decided';
}
export function judgeQ2(rho, lo, hi) {
  if (rho == null || lo == null || hi == null) return 'not run';
  if (lo <= 0 && hi >= 0) return 'fail';
  if (rho >= GATES.q2.pass && lo > GATES.q2.passLower) return 'pass';
  return 'not decided';
}
export function judgeQ3(share) {
  if (share == null) return 'not run';
  if (share >= GATES.q3.pass) return 'pass';
  if (share < GATES.q3.fail) return 'fail';
  return 'not decided';
}

/* ── question 1 over a set of recordings ────────────────────────────────────────────────────── */
export function scoreQ1(nights) {
  const scored = nights.filter((n) => !n.refused);
  const pooled = kappa2(addTables(scored.map((n) => n.table)));
  const ci = bootstrap(scored, (pick) => kappa2(addTables(pick.map((n) => n.table))).kappa);
  const sum = (k) => scored.reduce((s, n) => s + n.table[k], 0);
  return {
    eligible: nights.length,
    scored: scored.length,
    refused: nights.filter((n) => n.refused).map((n) => ({ id: n.id, why: n.refused })),
    kappa: pooled.kappa,
    kappaReason: pooled.reason,
    lo: ci.lo,
    hi: ci.hi,
    ciReason: ci.reason,
    sens: pooled.sens ?? null,
    spec: pooled.spec ?? null,
    epochs: pooled.n,
    abstained: sum('abstained'),
    noReference: sum('noReference'),
    noVote: sum('noVote'),
    result: judgeQ1(pooled.kappa, ci.lo)
  };
}
export function scoreQ2(nights) {
  const rows = nights.filter((n) => !n.refused && n.rate != null && n.stageKappa != null);
  if (rows.length < 3) return { n: rows.length, rho: null, lo: null, hi: null, result: 'not run', reason: 'fewer than three recordings have a rate and a stage kappa' };
  const stat = (pick) =>
    spearman(
      pick.map((r) => r.rate),
      pick.map((r) => r.stageKappa)
    );
  const rho = stat(rows);
  const ci = bootstrap(rows, stat);
  return { n: rows.length, rho, lo: ci.lo, hi: ci.hi, result: judgeQ2(rho, ci.lo, ci.hi), reason: ci.reason };
}

/* ── the verdict ────────────────────────────────────────────────────────────────────────────── */
export function verdictObject(q1, { commit, commitReason, at } = {}) {
  const notRun = q1.result === 'not run';
  return makeVerdict({
    gate: 'vrtet-score',
    status: notRun ? 'NOT_RUN' : q1.result === 'pass' ? 'PASS' : q1.result === 'fail' ? 'FAIL' : 'UNKNOWN',
    scope: 'internal',
    population: { checked: notRun ? 0 : q1.scored, eligible: q1.eligible, excluded: notRun ? q1.eligible : q1.eligible - q1.scored },
    criterion: { name: 'pooled kappa of the motion vote against laboratory wake and sleep (question 1)', threshold: GATES.q1.pass, unit: 'kappa', direction: 'gte' },
    result: notRun ? null : { kappa: q1.kappa, lo: q1.lo, hi: q1.hi, sens: q1.sens, spec: q1.spec, epochs: q1.epochs, abstained: q1.abstained },
    evidence: [TOOL],
    reason: notRun ? q1.kappaReason || 'no recording was scored' : q1.result === 'pass' ? null : `question 1: ${q1.result}`,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}
export function verdictSample() {
  const q1 = { eligible: 74, scored: 72, result: 'not decided', kappa: 0.31, lo: 0.24, hi: 0.38, sens: 0.35, spec: 0.95, epochs: 6100, abstained: 900 };
  return verdictObject(q1, { commit: null, commitReason: '--verdict-sample: made-up summary, no code identity claimed', at: '2026-12-22T00:00:00Z' });
}

/* ── made-up nights for the known-answer test ───────────────────────────────────────────────── */
export function madeUpNight({ hours = 3, fs = 20, wakeEpochs = [], noise = 0.002, gap = null, seed = 1, gravity = [0, 0, 1] }) {
  const rnd = mulberry32(seed);
  const durSec = hours * 3600;
  const N = durSec * fs;
  const acc = new Array(N);
  const moving = new Set(wakeEpochs);
  for (let i = 0; i < N; i++) {
    const t = i / fs;
    const e = Math.floor(t / EPOCH_SEC);
    const amp = moving.has(e) ? 0.25 : noise;
    const inGap = gap && t >= gap[0] && t < gap[1];
    acc[i] = {
      tsMs: 1700000000000 + Math.round(t * 1000),
      x: inGap ? NaN : gravity[0] + (rnd() - 0.5) * amp,
      y: inGap ? NaN : gravity[1] + (rnd() - 0.5) * amp,
      z: inGap ? NaN : gravity[2] + (rnd() - 0.5) * amp
    };
  }
  return { acc, fs, durSec };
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

  // 2 · the reference
  const per = EPOCH_SEC / LABEL_SEC;
  const lab = [...Array(per).fill('W'), ...Array(5).fill('W'), ...Array(5).fill('N2'), ...Array(6).fill('N3'), ...Array(4).fill('W'), ...Array(8).fill(null), 'W', 'W'];
  const ref = referenceEpochs(lab);
  ok('ten wake labels give wake', ref[0].ref === 'wake');
  ok('five wake and five sleep labels are a tie with no reference', ref[1].ref === null);
  ok('six sleep labels of ten give sleep', ref[2].ref === 'sleep');
  ok('two labels of ten give no reference', ref[3].ref === null);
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

  // 4 · the gates
  ok('kappa 0.45 with a lower limit of 0.25 passes', judgeQ1(0.45, 0.25) === 'pass');
  ok('kappa 0.45 with a lower limit of 0.15 is not decided', judgeQ1(0.45, 0.15) === 'not decided');
  ok('kappa 0.30 is not decided', judgeQ1(0.3, 0.25) === 'not decided');
  ok('kappa 0.19 fails', judgeQ1(0.19, 0.1) === 'fail');
  ok('no kappa is not run', judgeQ1(null, null) === 'not run');
  ok('a correlation of 0.4 with an interval above 0 passes', judgeQ2(0.4, 0.05, 0.7) === 'pass');
  ok('an interval that holds 0 fails', judgeQ2(0.4, -0.05, 0.7) === 'fail');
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
  /* A night with no stamp is refused. */
  const nS = madeUpNight({ wakeEpochs: wake, hours: 1 });
  nS.acc[0] = { ...nS.acc[0], tsMs: null };
  ok('a night with no start stamp is refused', /no stamp/.test(voteNight(realm, nS).refused || ''));
  /* A night of noise only: the reference has one class, so kappa has no value. */
  const nN = voteNight(realm, madeUpNight({ wakeEpochs: [], seed: 3 }));
  const kN = kappa2(tableOf(nN.rows, referenceEpochs(labelsFor(3, []))));
  ok('a night of noise with no wake in the reference has no kappa', kN.kappa === null && /one class/.test(kN.reason), String(kN.kappa));
  /* The shipped scale is per night (median to 0, 95th percentile to 100), so a night with no motion
     also gets wake votes: 11 of 36 epochs on this made-up night. The test pins that property. It sets
     a floor under the false wake votes of a still night, and the read must not hide it. */
  const amb = nN.rows.filter((r) => r.raw === 'Ambiguous');
  ok('an Ambiguous vote of the shipped function is no vote', amb.length >= 1 && amb.every((r) => r.vote === null), String(amb.length));
  const tN = tableOf(nN.rows, referenceEpochs(labelsFor(3, [])));
  ok('…and the per-night scale gives a still night wake votes on 5 to 18 of its 36 epochs', tN.b >= 5 && tN.b <= 18 && tN.a === 0 && tN.d >= 10, JSON.stringify(tN));

  // 6 · question 1 over recordings, with the interval
  const nights = [];
  for (let s = 0; s < 8; s++) {
    const w = [2 + s, 3 + s, 20, 21, 28];
    const v = voteNight(realm, madeUpNight({ wakeEpochs: w, seed: 10 + s }));
    nights.push({ id: `n${s}`, refused: v.refused, table: tableOf(v.rows, referenceEpochs(labelsFor(3, s % 2 ? [...w, 10, 11] : w))) });
  }
  nights.push({ id: 'bad', refused: 'made-up refusal', table: null });
  const q1 = scoreQ1(nights);
  ok('question 1 counts 9 recordings, 8 scored and 1 refused', q1.eligible === 9 && q1.scored === 8 && q1.refused.length === 1);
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
  const q2 = scoreQ2(Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, refused: null, rate: 50 + 3 * i, stageKappa: 0.1 + 0.05 * i })));
  ok('a rate that ranks the stage kappa gives a correlation of 1 and a pass', near(q2.rho, 1) && q2.result === 'pass', `${q2.rho} ${q2.result}`);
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
  const named = postures.map((g) => ({ g, ref: realm.MOTIONDSP.classifyGravity(g[0], g[1], g[2]) }));
  ok('the five postures of the shipped function occur in the made-up set', new Set(named.map((n) => n.ref)).size === 5, [...new Set(named.map((n) => n.ref))].join(','));
  const R0 = ROTATIONS[13];
  /* The recorder frame holds each vector under the inverse of R0, so R0 is the map to find. */
  const inv = ROTATIONS.find((R) => postures.every((g) => rotate(rotate(g, R), R0).every((c, i) => near(c, g[i]))));
  ok('each rotation has its inverse in the list', Boolean(inv));
  const br = bestRotation(
    realm,
    named.map((n) => ({ g: rotate(n.g, inv), ref: n.ref }))
  );
  ok('the tool finds the known rotation', br.refused === null && br.best.name === rotationName(R0) && br.best.share === 1, `${br.refused} ${br.best && br.best.name} want ${rotationName(R0)}`);
  ok('…and it states the agreement of each of the 24', br.all.length === 24 && br.all.every((r) => r.n === named.length));
  ok('a set with one posture only gives a tie, and the tool refuses the map', /rotations give the same agreement/.test(bestRotation(realm, [{ g: [0, 0, 1], ref: 'supine' }]).refused || ''));
  ok('a set with no reference is refused', /no epoch/.test(bestRotation(realm, [{ g: [0, 0, 1], ref: null }]).refused || ''));

  return { pass, fails };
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
  const v = verdictObject(
    { eligible: 0, scored: 0, result: 'not run', kappaReason: 'this tool has no reader of a real set yet: the read waits for the stamp of the pre-statement' },
    { commit: null, commitReason: 'no read', at: new Date().toISOString() }
  );
  console.log(JSON.stringify(v));
  console.error('vrtet-score: no read. Use --selftest or --verdict-sample.');
  return exitFor(v);
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
