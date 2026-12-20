#!/usr/bin/env node
/*
 * tools/sigma-night-bootstrap.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ══════════════════════════════════════════════════════════════════════════
 * HOW FAR TO TRUST A POOLED THREE-CORNERED-HAT SIGMA: an interval that resamples NIGHTS.
 *
 * WHY. `tools/tch-pooled-hat.mjs` gives one pooled sigma for each device and no interval. The paper
 * `papers/sigma-no-reference.html` withdrew every fused-hat sigma on 2026-10-12 and has stated none
 * since. Before it states the unweighted ones it needs to say how much each number moves when the
 * nights change. A resample of SECONDS would answer a different question and answer it too narrowly:
 * the seconds of one night share a posture, a perfusion and a sensor placement, so the independent
 * unit is the night.
 *
 * WHAT IT COMPUTES, over the nights `solveNight` solves:
 *   - the pooled-seconds hat, the seconds-weighted hat and the median over nights (the three
 *     estimators of `tch-pooled-hat.mjs`, through its own `estimators`, never a second solve);
 *   - for each corner, the count of nights whose own hat variance is positive;
 *   - a percentile interval from `--reps` resamples of the nights with replacement, taken on the
 *     VARIANCE, with the share of replicates whose variance is not positive counted and printed.
 *
 * THE CRITERIA WERE STATED BEFORE THE RUN (board entry #12929, handoffs/sv3-sigma-v3.md):
 *   - a corner is published only when its own hat is positive on at least MIN_SOLVED nights;
 *   - an interval whose lower bound is not above zero publishes no sigma for that corner.
 *
 * DETERMINISTIC. A seeded generator (mulberry32) draws the nights; no clock and no Math.random
 * enters a number. One corpus and one seed give one record.
 *
 * PRIVACY. The record holds aggregates. No night name and no value of one night leaves this tool.
 *
 * THE WRITE READING. `--record` writes a tracked published-number record, and a relative path there
 * belongs to the checkout the caller stands in. A run from another worktree would put the record in
 * one tree and stamp the commit of another, so that form resolves its write tree through
 * `writeRootOrDie`. A run with no `--record`, the selftest and the sample write nothing.
 *
 * Usage:
 *   node tools/sigma-night-bootstrap.mjs --dir uploads/trio [--reps 2000] [--seed 1] [--record out.json]
 *   node tools/sigma-night-bootstrap.mjs --selftest
 *   node tools/sigma-night-bootstrap.mjs --decision-sample
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { gitCommitOf, populationVerdict, snapshotNights } from './corpus-scope-core.mjs';
import { PRODUCER_COMMIT_NOTE, corpusBlock, corpusIdentity, repoRelative } from './fold-generation.mjs';
import { solveNight } from './tch-fused-corpus.mjs';
import { estimators } from './tch-pooled-hat.mjs';
import { writeRootOrDie } from './write-root.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const Verdict = require(join(ROOT, 'verdict.js'));

const TOOL = 'tools/sigma-night-bootstrap.mjs';
const KEYS = ['h10', 'verity', 'o2'];
export const MIN_SOLVED = 115; // nights, of the 127 the fold admits; stated before the run
export const DEFAULT_REPS = 2000;

export function mulberry32(a) {
  let s = a >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pct = (sorted, p) => sorted[Math.max(0, Math.min(sorted.length - 1, Math.round(p * (sorted.length - 1))))];
const root = (v) => (v == null || !(v > 0) ? null : Math.sqrt(v));
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

/* The whole measurement over rows that carry `pairs` (the per-night pairwise moments). */
export function bootstrap(rows, { reps = DEFAULT_REPS, seed = 1 } = {}) {
  const point = estimators(rows);
  const rnd = mulberry32(seed);
  const pooled = { h10: [], verity: [], o2: [] };
  const med = { h10: [], verity: [], o2: [] };
  for (let i = 0; i < reps; i++) {
    const draw = [];
    for (let j = 0; j < rows.length; j++) draw.push(rows[Math.floor(rnd() * rows.length)]);
    const e = estimators(draw);
    for (const k of KEYS) {
      pooled[k].push(e.pooled[k]);
      if (e.med[k] != null) med[k].push(e.med[k]);
    }
  }
  const out = {};
  for (const k of KEYS) {
    const pv = pooled[k].slice().sort((a, b) => a - b);
    const mv = med[k].slice().sort((a, b) => a - b);
    const lo = pct(pv, 0.025);
    const hi = pct(pv, 0.975);
    const solvedNights = point.perNight.filter((p) => p[k] > 0).length;
    const enoughNights = solvedNights >= MIN_SOLVED;
    const aboveZero = lo > 0;
    out[k] = {
      solvedNights,
      negativeNights: rows.length - solvedNights,
      pooledVariance: point.pooled[k],
      pooledSigma: r3(root(point.pooled[k])),
      pooledSigmaLo: r3(root(lo)), // null when the lower bound of the variance is not above zero
      pooledSigmaHi: r3(root(hi)),
      weightedSigma: r3(root(point.weighted[k])),
      medianSigma: r3(point.med[k]),
      medianSigmaLo: mv.length ? r3(pct(mv, 0.025)) : null,
      medianSigmaHi: mv.length ? r3(pct(mv, 0.975)) : null,
      nonPositiveReplicates: pv.filter((v) => !(v > 0)).length,
      enoughNights,
      aboveZero,
      published: enoughNights && aboveZero
    };
  }
  return { nights: rows.length, pooledSeconds: point.P.N, reps, seed, corners: out };
}

function verdictOf(res, { offered, commit, commitReason = null }) {
  const refused = KEYS.filter((k) => !res.corners[k].published);
  return Verdict.make({
    gate: 'sigma-night-bootstrap',
    status: refused.length ? 'SHORTFALL' : 'PASS',
    population: { checked: res.nights, eligible: offered, excluded: offered - res.nights },
    criterion: { name: 'min_solved_nights_per_corner', threshold: MIN_SOLVED, unit: 'nights', direction: 'gte' },
    result: {
      corners: res.corners,
      reps: res.reps,
      seed: res.seed,
      pooledSeconds: res.pooledSeconds,
      secondCriterion: 'the 2.5 % bound of the pooled variance over night resamples is above zero'
    },
    evidence: [TOOL, 'tools/tch-pooled-hat.mjs', 'tools/tch-fused-corpus.mjs'],
    reason: refused.length
      ? `no sigma is published for ${refused.join(', ')}: ${refused.map((k) => `${k} ${res.corners[k].enoughNights ? 'has an interval that reaches zero' : `solves on ${res.corners[k].solvedNights} night(s), under ${MIN_SOLVED}`}`).join('; ')}`
      : null,
    producedBy: commit ? { tool: TOOL, commit } : { tool: TOOL, commit: null, commitReason: commitReason || 'git could not name the commit of this checkout' }
  });
}

/* ── planted nights, for the selftest and the sample ───────────────────────────────────────────── */
function plantedRows(n, sig, seed) {
  // Independent errors with known sigma: Var(A−B) = σ²_A + σ²_B, so the hat returns the plant.
  const rnd = mulberry32(seed);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const jitter = () => 1 + (rnd() - 0.5) * 0.2;
    const s = { h10: sig.h10 * jitter(), verity: sig.verity * jitter(), o2: sig.o2 * jitter() };
    const secs = 10000 + Math.floor(rnd() * 10000);
    const pair = (a, b) => ({ n: secs, mu: (rnd() - 0.5) * 0.1, var: a * a + b * b });
    rows.push({ pairs: { hv: pair(s.h10, s.verity), ho: pair(s.h10, s.o2), vo: pair(s.verity, s.o2) } });
  }
  return rows;
}

function selftest() {
  let pass = 0;
  let fail = 0;
  const ok = (cond, name, detail = '') => {
    if (cond) pass++;
    else fail++;
    console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? `  — ${detail}` : ''}`);
  };
  const plant = { h10: 1.0, verity: 1.5, o2: 3.0 };
  const rows = plantedRows(127, plant, 7);
  const a = bootstrap(rows, { reps: 400, seed: 1 });
  for (const k of KEYS) {
    const c = a.corners[k];
    ok(Math.abs(c.pooledSigma - plant[k]) < 0.1, `the pooled sigma recovers the planted ${k}`, `${c.pooledSigma} against ${plant[k]}`);
    ok(c.pooledSigmaLo <= c.pooledSigma && c.pooledSigma <= c.pooledSigmaHi, `the interval of ${k} holds its point`, `${c.pooledSigmaLo} … ${c.pooledSigmaHi}`);
    ok(c.published === true && c.solvedNights === 127, `${k} is published when every night solves`);
  }
  const b = bootstrap(rows, { reps: 400, seed: 1 });
  ok(JSON.stringify(a) === JSON.stringify(b), 'one seed gives one result');
  const c2 = bootstrap(rows, { reps: 400, seed: 2 });
  ok(JSON.stringify(a) !== JSON.stringify(c2), 'CONTROL · a second seed gives a second result');
  // PLANT: a corner whose own variance is negative on most nights must be refused.
  const bad = rows.map((r, i) => (i < 40 ? r : { pairs: { ...r.pairs, vo: { ...r.pairs.vo, var: r.pairs.vo.var + 2 * 1.2 } } }));
  const d = bootstrap(bad, { reps: 400, seed: 1 });
  ok(
    d.corners.h10.solvedNights < MIN_SOLVED && d.corners.h10.enoughNights === false && d.corners.h10.published === false,
    'PLANT · a corner that solves on too few nights is not published',
    `${d.corners.h10.solvedNights} night(s)`
  );
  const v = verdictOf(d, { offered: 185, commit: 'abcdef1' });
  const vv = Verdict.validate(v);
  ok(vv.ok && v.status === 'SHORTFALL' && /h10/.test(v.reason), 'PLANT · the refused corner makes a valid SHORTFALL that names it', vv.ok ? v.reason : vv.errors.join('; '));
  const vp = verdictOf(a, { offered: 185, commit: 'abcdef1' });
  ok(Verdict.validate(vp).ok && vp.status === 'PASS' && vp.population.checked + vp.population.excluded === vp.population.eligible, 'CONTROL · three published corners make a valid PASS');
  // PLANT: an interval that reaches zero refuses, with enough nights.
  const tiny = plantedRows(127, { h10: 0.02, verity: 1.5, o2: 3.0 }, 9).map((r, i) =>
    i % 2 ? { pairs: { ...r.pairs, vo: { ...r.pairs.vo, var: r.pairs.vo.var + (i % 4 === 1 ? 0.5 : -0.0004) } } } : r
  );
  const e = bootstrap(tiny, { reps: 400, seed: 1 });
  ok(
    e.corners.h10.aboveZero === false && e.corners.h10.published === false && e.corners.h10.pooledSigmaLo === null,
    'PLANT · an interval that reaches zero publishes no sigma and no lower bound',
    `non-positive replicates ${e.corners.h10.nonPositiveReplicates} of 400`
  );
  console.log(fail ? `${pass} passed, ${fail} failed` : `${pass} passed, 0 failed`);
  process.exit(fail ? 1 : 0);
}

/* THE SAMPLE LIVES IN A NAMED HELPER: it reads no corpus, so the adoption gate needs no volume. */
function sampleObject() {
  return verdictOf(bootstrap(plantedRows(127, { h10: 1.0, verity: 1.5, o2: 3.0 }, 7), { reps: 200, seed: 1 }), { offered: 185, commit: gitCommitOf().commit, commitReason: gitCommitOf().reason });
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  if (argv.includes('--selftest')) return selftest();
  /* `--verdict-sample` is the cross-tool flag of the trio-night readers: it prints the POPULATION object,
     and the import of `tch-pooled-hat.mjs` answers it before this function runs. The decision of this
     tool is another figure, so it has its own flag, and the adoption row names that flag. */
  if (argv.includes('--decision-sample')) {
    console.log(JSON.stringify(sampleObject(), null, 2));
    return;
  }
  const dir = arg('--dir', null);
  if (!dir) {
    console.error(`usage: node ${TOOL} --dir <trio folds> [--reps ${DEFAULT_REPS}] [--seed 1] [--record out.json]`);
    process.exit(2);
  }
  const reps = Number(arg('--reps', String(DEFAULT_REPS)));
  const seed = Number(arg('--seed', '1'));
  const before = snapshotNights(dir);
  const rows = [];
  for (const night of before.nights || []) {
    const r = solveNight(dir, night);
    if (!r.skip && r.pairs) rows.push({ night, pairs: r.pairs }); // the moments alone: the series is not kept
  }
  const at = gitCommitOf();
  const population = populationVerdict(before, snapshotNights(dir), { commit: at.commit, commitReason: at.reason, tool: TOOL, evidence: [TOOL, 'tools/corpus-scope-core.mjs'] });
  const res = bootstrap(rows, { reps, seed });
  const verdict = verdictOf(res, { offered: before.n, commit: at.commit, commitReason: at.reason });
  const check = Verdict.validate(verdict);
  if (!check.ok) throw new Error(`the verdict does not validate: ${check.errors.join('; ')}`);
  for (const k of KEYS) {
    const c = res.corners[k];
    console.log(
      `${k.padEnd(7)} pooled ${c.pooledSigma} [${c.pooledSigmaLo}, ${c.pooledSigmaHi}] bpm · median over nights ${c.medianSigma} [${c.medianSigmaLo}, ${c.medianSigmaHi}] · solves on ${c.solvedNights} of ${res.nights} night(s) · ${c.nonPositiveReplicates} of ${reps} replicate(s) not positive · ${c.published ? 'published' : 'NOT published'}`
    );
  }
  console.log(`population: ${before.n} night(s) offered · ${res.nights} solved · ${res.pooledSeconds} pooled seconds · movement ${population.status}`);
  console.log(JSON.stringify(verdict));
  const out = arg('--record', null);
  if (out) {
    /* The window behind each sigma: the simultaneous seconds of one night. Sigma moves with the window
       length, so the record states the quartiles of that length over the nights, never one night's value. */
    const secs = rows.map((r) => r.pairs.hv.n).sort((a, b) => a - b);
    const quart = (q) => {
      const x = (secs.length - 1) * q;
      const lo = Math.floor(x);
      return Math.round(secs[lo] + (secs[Math.min(secs.length - 1, lo + 1)] - secs[lo]) * (x - lo));
    };
    const claims = {
      nightsOffered: before.n,
      nightsUsed: res.nights,
      pooledSeconds: res.pooledSeconds,
      reps,
      minSolvedNights: MIN_SOLVED,
      nightSecondsQ1: quart(0.25),
      nightSecondsMedian: quart(0.5),
      nightSecondsQ3: quart(0.75)
    };
    for (const k of KEYS) {
      const c = res.corners[k];
      const K = k === 'h10' ? 'H10' : k === 'verity' ? 'Verity' : 'O2';
      Object.assign(claims, {
        [`pooledSigma${K}`]: c.pooledSigma,
        [`pooledSigmaLo${K}`]: c.pooledSigmaLo,
        [`pooledSigmaHi${K}`]: c.pooledSigmaHi,
        [`medianSigma${K}`]: c.medianSigma,
        [`medianSigmaLo${K}`]: c.medianSigmaLo,
        [`medianSigmaHi${K}`]: c.medianSigmaHi,
        [`solvedNights${K}`]: c.solvedNights,
        [`negativeNights${K}`]: c.negativeNights,
        [`nonPositiveReplicates${K}`]: c.nonPositiveReplicates
      });
    }
    /* The bytes of THIS cut. The re-fold of 2026-12-19 moved every sigma and left `inputs.digest` as it
       was, because that digest reads the night names alone. Same block as `tch-pooled-hat.mjs`. */
    const root = repoRelative(dir);
    const corpus = root
      ? corpusBlock(corpusIdentity(root, { nights: rows.map((r) => r.night) }))
      : { root: null, resolvable: false, reason: 'the corpus is outside this checkout, so git cannot identify it', dataDigest: null, treeDigest: null, foldGeneration: null };
    const record = {
      schema: 'tepna.published-number-record/1',
      producer: TOOL,
      producerCommit: at.commit,
      producerCommitNote: PRODUCER_COMMIT_NOTE,
      invocation: `node ${TOOL} --dir uploads/trio --reps ${reps} --seed ${seed} --record <this file>`,
      generated: new Date().toISOString().slice(0, 10),
      inputs: {
        digest: before.digest || null,
        note: 'the digest of the NAMES of the offered nights (tools/corpus-scope-core.mjs); it does not move when a night is folded again, so corpus.dataDigest is the field that identifies the bytes'
      },
      corpus,
      publishedIn: 'papers/sigma-no-reference.html (version 3)',
      deterministic: 'a seeded generator draws the nights; one corpus and one seed give one record',
      population: { unit: 'one trio night that the unweighted hat solves', offered: before.n, used: res.nights, movement: population.status },
      criteria: {
        statedBefore: 'board entry #12929 and handoffs/sv3-sigma-v3.md, before the first run',
        minSolvedNights: MIN_SOLVED,
        interval: 'the 2.5 % bound of the pooled variance is above zero'
      },
      claims,
      verdict
    };
    // The write tree (header, THE WRITE READING): the caller's checkout and this tool's checkout must agree.
    const writeTree = writeRootOrDie(import.meta.url);
    fs.writeFileSync(resolve(writeTree, out), `${JSON.stringify(record, null, 2)}\n`);
    console.log(`record: ${out}`);
  }
}

if (isCliEntry(import.meta.url)) main();
