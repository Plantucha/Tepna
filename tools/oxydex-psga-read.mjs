#!/usr/bin/env node
/*
 * tools/oxydex-psga-read.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE OXYDEX STAGE NETWORK ON PSG-AUDIO — gate B1, then one read, in one command.
 *
 *   node tools/oxydex-psga-read.mjs --set <dir>
 *   node tools/oxydex-psga-read.mjs --measure           # what gate B1 misses and how often it fails right labels, on made-up nights
 *   node tools/oxydex-psga-read.mjs --selftest
 *   node tools/oxydex-psga-read.mjs --verdict-sample
 *
 * Gate B1 runs no network. It asks if the scored stages sit where the pulse is: the pulse is higher
 * in wake, so the difference between wake and sleep must be largest at a shift near zero. Read B2 runs
 * the road of the page (`oxyNetStages`) on each night, and it runs only when B1 passes. The method is in
 * the pre-statement (PRE below). The tool opens no record until that text has stamps that verify and
 * names the deciding files by SHA-256. It prints totals only: no record name and no figure of one night.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OXY_STAGE_EPOCH_S, oxyNetStages, parseNet } from '../oxydex-stager.js';
import { mulberry32 } from './af-screen-rhythm-study.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { edfHeader, findFiles, firstSignal } from './breathing-rate-study.mjs';
import { edfChannelFd, joinHours, LABELS, rmlScoring, to1Hz } from './oxydex-event-study.mjs';
import { armFigures, confusion, pairedIntervals, quantile } from './oxydex-solo-nights-read.mjs';
import { verify } from './pre-statement-stamp.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/oxydex-psga-read.mjs';
/* The stamp gives the file its date. Until then this name matches no file, and each read refuses. */
const PRE = 'pre-statements/oxydex-psga-read.md';
const MODEL = 'oxy-klimbat-feature-net-v0.4.0-f16.json';
export const NAMED = [
  TOOL,
  'tools/oxydex-solo-nights-read.mjs',
  'tools/oxydex-event-study.mjs',
  'tools/breathing-rate-study.mjs',
  'tools/af-screen-rhythm-study.mjs',
  'oxydex-stager.js',
  'tools/seqnet-infer.mjs',
  'tools/stage-lab-core.mjs',
  MODEL
];

export const RULE = Object.freeze({
  RECORDS: 287,
  MIN_LABELLED: 240, // epochs with a human stage: 2 h
  SECOND_VIEW_SLEEP: 480, // epochs of scored sleep: 4 h
  MAX_SHIFT: 20, // epochs, to each side
  NEAR: 2, // epochs, the band around zero
  MIN_EACH: 10, // epochs of wake and of sleep, at each shift
  MIN_NIGHTS: 100,
  MIN_SECONDS: 15, // measured pulse seconds of an epoch
  START_SLACK: 15, // seconds between the header start of an hour file and the end of the files before it
  DRAWS: 2000,
  DRAW_SHARE: 0.95,
  SEED: 1
});
const NS = 2 * RULE.MAX_SHIFT + 1;
const CLASS = { wake: 0, nonrem1: 1, nonrem2: 1, nonrem3: 2, nonrem4: 2, rem: 3 };
const PAGE_CLASS = { wake: 0, light: 1, deep: 2, rem: 3 };

/* ── one record ──────────────────────────────────────────────────────────────────────────── */

/**
 * The class of each epoch from the stage marks: the mark that covers the middle of the epoch. The files
 * give no end of a stage, so nobody scored the length of the LAST one: an epoch after its start has no
 * label. `afterLastMark` counts those epochs.
 */
export function epochLabels(marks, nEpochs) {
  const s = [...marks].sort((a, b) => a.startSec - b.startSec);
  const out = new Int8Array(nEpochs).fill(-1);
  let at = -1;
  for (let t = 0; t < nEpochs; t++) {
    const mid = (t + 0.5) * OXY_STAGE_EPOCH_S;
    for (const m of s.slice(at + 1)) {
      if (m.startSec > mid) break;
      at++;
    }
    if (at >= 0 && at < s.length - 1) out[t] = s[at].cls;
  }
  return out;
}

export function afterLastMark(marks, nEpochs) {
  const last = marks.reduce((m, x) => Math.max(m, x.startSec), Number.NEGATIVE_INFINITY);
  let n = 0;
  for (let t = 0; t < nEpochs; t++) if ((t + 0.5) * OXY_STAGE_EPOCH_S >= last) n++;
  return n;
}

/** The stage marks of a person. `rmlScoring` decides if the block is usable, and it gives no class. */
export function stageMarks(text) {
  const sc = rmlScoring(text);
  if (sc.why) return { why: sc.why };
  const block = /<UserStaging\b[^>]*>([\s\S]*?)<\/UserStaging>/.exec(text)[1];
  const attr = (tag, name) => (new RegExp(`\\b${name}="([^"]*)"`).exec(tag) || [])[1];
  const marks = Array.from(block.matchAll(/<Stage\b([^>]*)>/g), (m) => {
    const cls = CLASS[String(attr(m[1], 'Type')).toLowerCase()];
    return { startSec: Number(attr(m[1], 'Start')), cls: cls === undefined ? -1 : cls };
  });
  if (marks.length !== sc.stages.length) return { why: 'the two readers of the stage list disagree' };
  return { marks, otherMarks: marks.filter((m) => m.cls < 0).length };
}

/** Median pulse of each epoch, NaN when too few seconds are measured. */
export function epochPulse(series, nEpochs) {
  const out = new Float64Array(nEpochs).fill(Number.NaN);
  for (let t = 0; t < nEpochs; t++) {
    const v = series.slice(t * OXY_STAGE_EPOCH_S, (t + 1) * OXY_STAGE_EPOCH_S).filter((x) => x !== null && Number.isFinite(x));
    if (v.length >= RULE.MIN_SECONDS) out[t] = quantile(v, 0.5);
  }
  return out;
}

/* ── gate B1 ─────────────────────────────────────────────────────────────────────────────── */

/**
 * The curve of one night: at each shift, mean pulse in wake minus mean pulse in sleep, in standard
 * deviations of the night. Shift s reads the label of epoch t + s for the pulse of epoch t, so labels
 * that sit L epochs LATE have their best shift at +L. Null when a shift has too few epochs.
 */
export function nightCurve(labels, pulse, part = 'all') {
  const E = RULE.MAX_SHIFT;
  const T = labels.length;
  const half = Math.floor(T / 2);
  const inner = [];
  for (let t = E; t < T - E; t++) if (Number.isFinite(pulse[t])) inner.push(t);
  if (!inner.length) return null;
  const mean = inner.reduce((s, t) => s + pulse[t], 0) / inner.length;
  const sd = Math.sqrt(inner.reduce((s, t) => s + (pulse[t] - mean) ** 2, 0) / inner.length);
  if (!(sd > 0)) return null;
  const use = part === 'all' ? inner : inner.filter((t) => (part === 'first' ? t < half : t >= half));
  const out = new Float64Array(NS);
  for (let s = -E; s <= E; s++) {
    let nw = 0;
    let ns = 0;
    let w = 0;
    let z = 0;
    for (const t of use) {
      const c = labels[t + s];
      if (c === 0) {
        nw++;
        w += pulse[t];
      } else if (c > 0) {
        ns++;
        z += pulse[t];
      }
    }
    if (nw < RULE.MIN_EACH || ns < RULE.MIN_EACH) return null;
    out[s + E] = (w / nw - z / ns) / sd;
  }
  return out;
}

export function bestShift(curve) {
  let b = 0;
  for (let i = 1; i < curve.length; i++) if (curve[i] > curve[b]) b = i;
  return b - RULE.MAX_SHIFT;
}

function meanCurve(curves, pick) {
  const m = new Float64Array(NS);
  for (const i of pick) for (let s = 0; s < NS; s++) m[s] += curves[i][s];
  return m.map((v) => v / pick.length);
}

/** The gate on one group of curves: where the mean curve is largest, over nights drawn again. */
export function judgeCurves(curves, { draws = RULE.DRAWS, seed = RULE.SEED, near: band = RULE.NEAR } = {}) {
  const n = curves.length;
  if (n < RULE.MIN_NIGHTS) return { nights: n, enough: false, near: false, rises: false };
  const rnd = mulberry32(seed);
  const all = meanCurve(curves, [...curves.keys()]);
  const atZero = [];
  let near = 0;
  for (const _ of Array(draws).keys()) {
    const m = meanCurve(
      curves,
      Array.from({ length: n }, () => Math.floor(rnd() * n))
    );
    if (Math.abs(bestShift(m)) <= band) near++;
    atZero.push(m[RULE.MAX_SHIFT]);
  }
  const zero95 = [quantile(atZero, 0.025), quantile(atZero, 0.975)];
  return {
    nights: n,
    enough: true,
    bestShift: bestShift(all),
    drawsNear: near / draws,
    near: near / draws >= RULE.DRAW_SHARE,
    atZero: all[RULE.MAX_SHIFT],
    zero95,
    rises: zero95[0] > 0,
    ownNear: curves.filter((c) => Math.abs(bestShift(c)) <= band).length / n
  };
}

/** `nights` = [{ labels, pulse }]. Status is one of PASS, FAIL and UNDERPOWERED. */
export function gateB1(nights, opt = {}) {
  const parts = {};
  for (const part of ['all', 'first', 'second']) {
    const curves = nights.map((n) => nightCurve(n.labels, n.pulse, part)).filter(Boolean);
    parts[part] = { ...judgeCurves(curves, opt), leftOut: nights.length - curves.length };
  }
  return decideB1(parts);
}

/** The rule of gate B1 over the three groups of curves. */
export function decideB1(parts) {
  const missed = [];
  for (const [part, g] of Object.entries(parts)) {
    if (!g.enough) continue;
    if (!g.near) missed.push(`${part}: the best shift is not near zero in ${100 * RULE.DRAW_SHARE} % of the draws`);
    if (part === 'all' && !g.rises) missed.push('all: the pulse does not rise in wake at shift zero');
  }
  const short = Object.entries(parts).filter(([, g]) => !g.enough);
  const status = missed.length ? 'FAIL' : short.length ? 'UNDERPOWERED' : 'PASS';
  return { status, missed, short: short.map(([p, g]) => `${p}: ${g.nights} nights, and the floor is ${RULE.MIN_NIGHTS}`), parts };
}

/* ── the read: B1, then B2 ───────────────────────────────────────────────────────────────── */

const tally = (o, k) => {
  o[k] = (o[k] || 0) + 1;
};

/** One loaded record → a night, or `{ why }`. */
export function admit(rec) {
  if (rec.why) return { why: rec.why };
  if (!rec.spo2) return { why: 'no blood oxygen series' };
  if (!rec.pulse) return { why: 'no pulse series' };
  const nEpochs = Math.floor(Math.max(rec.spo2.length, rec.pulse.length) / OXY_STAGE_EPOCH_S);
  const labels = epochLabels(rec.marks, nEpochs);
  const labelled = labels.filter((v) => v >= 0).length;
  if (labelled < RULE.MIN_LABELLED) return { why: `fewer than ${RULE.MIN_LABELLED} epochs with a human stage` };
  return {
    labels,
    labelled,
    sleep: labels.filter((v) => v > 0).length,
    spo2: rec.spo2,
    hr: rec.pulse,
    pulse: epochPulse(rec.pulse, nEpochs),
    otherMarks: rec.otherMarks || 0,
    afterLast: afterLastMark(rec.marks, nEpochs),
    noClock: rec.noClock ? 1 : 0
  };
}

function viewOf(rows) {
  const Cs = rows.map((r) => r.C);
  const n = Cs.reduce((s, C) => s + C.reduce((a, b) => a + b, 0), 0);
  return n ? { nights: rows.length, epochs: n, ...armFigures(Cs), interval95: pairedIntervals(Cs, Cs, RULE.DRAWS, RULE.SEED).alone } : { nights: rows.length, epochs: 0 };
}

export function readB2(nights, parsed, score = oxyNetStages) {
  const refusedNights = {};
  const refusedEpochs = {};
  let errors = 0;
  const rows = [];
  for (const n of nights) {
    const a = score(parsed, n.spo2, n.hr);
    if (a.err || a.epochs.length !== n.labels.length) {
      errors++;
      continue;
    }
    const pred = new Uint8Array(n.labels.length);
    const shown = new Uint8Array(n.labels.length);
    a.epochs.forEach((e, t) => {
      if (e.stage === null) {
        if (n.labels[t] >= 0) tally(refusedEpochs, e.reason);
        return;
      }
      shown[t] = 1;
      pred[t] = PAGE_CLASS[e.stage.toLowerCase()];
    });
    if (!shown.some(Boolean)) {
      tally(refusedNights, a.epochs[0].reason);
      continue;
    }
    rows.push({ C: confusion(n.labels, pred, shown), sleep: n.sleep });
  }
  return { errors, refusedNights, refusedEpochs, main: viewOf(rows), longSleep: viewOf(rows.filter((r) => r.sleep >= RULE.SECOND_VIEW_SLEEP)) };
}

/** `records` = an iterable of functions that load one record. A wrong count of them opens no file. */
export function read(records, model, { score = oxyNetStages, draws = RULE.DRAWS, expect = RULE.RECORDS } = {}) {
  const loads = [...records];
  if (loads.length !== expect) return { found: loads.length, admitted: 0, out: {}, b1: null, b2: null };
  const parsed = parseNet(model);
  const out = {};
  const nights = [];
  for (const load of loads) {
    let n;
    try {
      n = admit(load());
    } catch (e) {
      /* A system error message can hold a path, and a path holds a record name. */
      n = { why: `a file that the tool cannot read (${e.code || e.name})` };
    }
    if (n.why) tally(out, n.why);
    else nights.push(n);
  }
  const sum = (k) => nights.reduce((a, n) => a + n[k], 0);
  const base = { found: loads.length, admitted: nights.length, out, otherMarks: sum('otherMarks'), epochsAfterLastMark: sum('afterLast'), nightsWithNoHeaderClock: sum('noClock') };
  const b1 = gateB1(nights, { draws });
  return { ...base, b1, b2: b1.status === 'PASS' ? readB2(nights, parsed, score) : null };
}

/* ── the files of the set ────────────────────────────────────────────────────────────────── */

/** The start in an EDF header, `hh.mm.ss`, as a second of the day. Null when it is no clock time. */
export function headerStart(text) {
  const m = /^(\d\d)\.(\d\d)\.(\d\d)$/.exec(text);
  return m && +m[1] < 24 && +m[2] < 60 && +m[3] < 60 ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
}

/**
 * Do the hour files follow each other? `parts` = [{ startSec, durSec }] in order. 'gap' when a start is
 * more than START_SLACK away from the end of the files before it, to either side. 'no clock' when a start
 * is absent, or when all files hold the SAME start, which is then the start of the recording. One file
 * needs no check. A gap of whole days does not show, because the header date is not read.
 */
export function hourJoin(parts) {
  if (parts.length < 2) return 'ok';
  if (parts.some((p) => p.startSec === null) || parts.every((p) => p.startSec === parts[0].startSec)) return 'no clock';
  let at = parts[0].startSec;
  for (const p of parts) {
    const off = (((p.startSec - at) % 86400) + 86400) % 86400;
    if (Math.min(off, 86400 - off) > RULE.START_SLACK) return 'gap';
    at += p.durSec;
  }
  return 'ok';
}

const isFirstHour = (path) => {
  const m = /\[(\d+)\]\.edf$/i.exec(path);
  return !m || Number(m[1]) === 1;
};

function edfSeries(path) {
  const fd = openSync(path, 'r');
  try {
    const h = Buffer.alloc(65536);
    const head = h.subarray(0, readSync(fd, h, 0, h.length, 0));
    const hd = edfHeader(head);
    if (!hd) return { why: 'an EDF header that the tool cannot read' };
    const one = (labels, lo, hi) => {
      const s = firstSignal(hd.signals, labels);
      if (!s) return null;
      const c = edfChannelFd(fd, hd, s);
      return to1Hz(c.data, c.fs, lo, hi);
    };
    return { startSec: headerStart(head.toString('latin1', 176, 184)), durSec: hd.blocks * hd.blockSec, spo2: one(LABELS.spo2, 50, 100), pulse: one(LABELS.pulse, 30, 200) };
  } finally {
    closeSync(fd);
  }
}

/** The layout of the set: `V3/APNEA_EDF/<recording>/` holds hour files, `V3/APNEA_RML/<recording>.rml` the scoring. */
export function* setRecords(dir) {
  const base = existsSync(join(dir, 'V3')) ? join(dir, 'V3') : dir;
  for (const r of joinHours(findFiles(join(base, 'APNEA_EDF'), /\.edf$/i)))
    yield () => {
      if (!isFirstHour(r.files[0])) return { why: 'the first hour file is absent' };
      if (!r.complete) return { why: 'an hour file is absent' };
      const rml = join(base, 'APNEA_RML', `${basename(r.key)}.rml`);
      if (!existsSync(rml)) return { why: 'no scoring file' };
      const m = stageMarks(readFileSync(rml, 'utf8'));
      if (m.why) return m;
      const parts = r.files.map(edfSeries);
      const bad = parts.find((p) => p.why);
      if (bad) return bad;
      const joined = hourJoin(parts);
      if (joined === 'gap') return { why: 'the hour files do not follow each other' };
      const join1 = (k) => (parts.some((p) => !p[k]) ? null : parts.flatMap((p) => p[k]));
      return { ...m, noClock: joined === 'no clock', spo2: join1('spo2'), pulse: join1('pulse') };
    };
}

/* ── verdict and lock ────────────────────────────────────────────────────────────────────── */

/** The verdict is that of gate B1. Read B2 has no pass line, so it has no verdict. */
export function verdictObject(r, { commit, commitReason, at } = {}) {
  const { b1 } = r;
  const whole = r.found === RULE.RECORDS;
  const status = whole ? b1.status : 'UNKNOWN';
  const checked = b1 ? b1.parts.all.nights : 0;
  return makeVerdict({
    gate: 'oxydex-psga-read-b1',
    status,
    scope: 'internal',
    population: { checked, eligible: r.found, excluded: r.found - checked },
    criterion: { name: 'conditions of gate B1 that the stages and the pulse miss', threshold: 0, unit: 'conditions', direction: 'lte' },
    result: { missed: b1 ? b1.missed.length : null, b2Ran: r.b2 !== null },
    evidence: [TOOL, PRE],
    reason: whole ? [...b1.missed, ...b1.short].join('; ') || null : `the folder holds ${r.found} records, and the text says ${RULE.RECORDS}`,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

export function lockRefusal(root = ROOT, check = verify) {
  const p = join(root, PRE);
  if (!existsSync(p)) return `the pre-statement ${PRE} is absent`;
  const text = readFileSync(p, 'utf8');
  for (const f of NAMED) {
    const h = createHash('sha256')
      .update(readFileSync(join(root, f)))
      .digest('hex');
    if (!text.includes(h)) return `the pre-statement does not name the present bytes of ${f}`;
  }
  const { verdict, rows } = check([p]);
  if (verdict.status === 'PASS') return null;
  return `the stamps do not verify against the text (${verdict.status}: ${rows.length && rows[0].why.length ? rows[0].why.join('; ') : verdict.reason || 'no reason given'})`;
}

/* ── made-up nights with known answers ───────────────────────────────────────────────────── */

/**
 * One made-up night. `rise` = how much higher the pulse is in wake, in standard deviations of the other
 * pulse change. `late` = how many epochs the labels sit late. `run` = extra epochs late at the end of the
 * night, for a clock that runs away. `tail` = the time constant, in epochs, of a pulse that falls slowly
 * after wake ends. The other change is a slow walk (AR 0.95) plus a trend.
 */
export function madeUpNight(rnd, { rise = 1, late = 0, run = 0, tail = 0, T = 900 } = {}) {
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const truth = new Int8Array(T);
  const onset = 20 + Math.floor(rnd() * 40);
  let t = onset;
  while (t < T) {
    const sleep = 10 + Math.floor(-Math.log(1 - rnd()) * 60);
    const wake = 1 + Math.floor(-Math.log(1 - rnd()) * 8);
    for (let i = 0; i < sleep && t < T; i++, t++) truth[t] = 1 + (Math.floor(i / 15) % 3);
    for (let i = 0; i < wake && t < T; i++, t++) truth[t] = 0;
  }
  const trend = gauss() * 0.5;
  let ar = gauss();
  let up = 0;
  const pulse = new Float64Array(T);
  for (let i = 0; i < T; i++) {
    ar = 0.95 * ar + Math.sqrt(1 - 0.95 ** 2) * gauss();
    up = truth[i] === 0 ? 1 : tail ? up * Math.exp(-1 / tail) : 0;
    pulse[i] = 60 + 4 * (ar + trend * (i / T - 0.5) + rise * up);
  }
  const labels = Int8Array.from({ length: T }, (_, i) => {
    const from = i - late - Math.round((run * i) / T);
    return from >= 0 && from < T ? truth[from] : -1;
  });
  return { labels, pulse, truth };
}

const madeUpSet = (seed, n, opt) => {
  const rnd = mulberry32(seed);
  return Array.from({ length: n }, (_, i) => madeUpNight(rnd, typeof opt === 'function' ? opt(i, rnd) : opt));
};

/**
 * How many late nights gate B1 misses. For each kind of fault, the count of late nights goes up in steps
 * of `step`, and each count gets `reps` made-up sets. The answer gives the largest count that ALL sets
 * passed and the largest count that ANY set passed.
 */
export function measureMisses({ n = 285, reps = 10, step = 10, draws = 400, rises = [1, 0.5, 0.25], kinds = [5, 10, 20, 'mixed'] } = {}) {
  const table = [];
  for (const rise of rises)
    for (const kind of kinds) {
      let all = null;
      let any = null;
      let open = true;
      const atLimit = {};
      for (let bad = 0; bad <= n && (open || bad <= any + 3 * step); bad += step) {
        let pass = 0;
        let own = 0;
        for (let r = 0; r < reps; r++) {
          const set = madeUpSet(1000 * r + 7, n, (i, rnd) => ({ rise, late: i < bad ? (kind === 'mixed' ? 5 + Math.floor(rnd() * 16) : kind) : 0 }));
          const g = gateB1(set, { draws });
          if (g.status === 'PASS') pass++;
          own += g.parts.all.ownNear / reps;
        }
        if (pass === reps && open) all = bad;
        else open = false;
        if (pass) any = bad;
        atLimit[bad] = own;
      }
      table.push({ rise, late: kind, missedInAllSets: all, missedInAnySet: any, ownNearWithNoLateNight: atLimit[0], ownNearAtLimit: atLimit[any] ?? null });
    }
  return { nights: n, sets: reps, step, table };
}

/**
 * How often labels that sit right fail gate B1. Each cell gives the share of `reps` made-up sets that do
 * not pass, for the band of the text and for a band of 4 epochs. Both bands read the same sets.
 */
export function measureFalseFails({ reps = 100, draws = 400, sizes = [285, 150], rises = [1, 0.5, 0.25, 0.1], tails = [0, 4, 10] } = {}) {
  const table = [];
  for (const n of sizes)
    for (const tail of tails)
      for (const rise of rises) {
        const row = { nights: n, tail, rise, failBand2: 0, failBand4: 0, noRise: 0, bestShifts: {} };
        for (let r = 0; r < reps; r++) {
          const set = madeUpSet(1000 * r + 13, n, { rise, tail });
          const g = gateB1(set, { draws, near: 2 });
          if (g.status !== 'PASS') row.failBand2++;
          if (gateB1(set, { draws, near: 4 }).status !== 'PASS') row.failBand4++;
          if (g.parts.all.enough && !g.parts.all.rises) row.noRise++;
          tally(row.bestShifts, g.parts.all.bestShift);
        }
        table.push(row);
      }
  return { sets: reps, table };
}

/** Every night late by the same delay: the count of `reps` made-up sets that pass, for a band of 2 and of 4. */
export function measureAllLate({ n = 285, reps = 20, draws = 400, rises = [1, 0.5, 0.25], delays = [1, 2, 3, 4, 5] } = {}) {
  const table = [];
  for (const rise of rises)
    for (const late of delays) {
      const row = { nights: n, rise, late, passBand2: 0, passBand4: 0 };
      for (let r = 0; r < reps; r++) {
        const set = madeUpSet(1000 * r + 29, n, { rise, late });
        if (gateB1(set, { draws, near: 2 }).status === 'PASS') row.passBand2++;
        if (gateB1(set, { draws, near: 4 }).status === 'PASS') row.passBand4++;
      }
      table.push(row);
    }
  return { sets: reps, table };
}

/* ── selftest ────────────────────────────────────────────────────────────────────────────── */

function writeEdf(path, signals, seconds, clock = '22.00.00', blockSec = 1) {
  const pad = (v, w) => String(v).padEnd(w).slice(0, w);
  const col = (w, f) => signals.map((s) => pad(f(s), w)).join('');
  const head =
    pad('0', 8) +
    pad('made-up', 80) +
    pad('made-up', 80) +
    pad('01.01.26', 8) +
    pad(clock, 8) +
    pad(256 * (signals.length + 1), 8) +
    pad('', 44) +
    pad(seconds / blockSec, 8) +
    pad(blockSec, 8) +
    pad(signals.length, 4) +
    col(16, (s) => s.label) +
    col(80, () => '') +
    col(8, () => '') +
    col(8, () => 0) +
    col(8, () => 250) +
    col(8, () => 0) +
    col(8, () => 25000) +
    col(80, () => '') +
    col(8, () => blockSec) +
    col(32, () => '');
  const b = Buffer.alloc(seconds * signals.length * 2);
  let at = 0;
  for (let t = 0; t < seconds; t += blockSec)
    for (const s of signals)
      for (let i = 0; i < blockSec; i++) {
        b.writeInt16LE(Math.round(s.data[t + i] * 100), at);
        at += 2;
      }
  writeFileSync(path, Buffer.concat([Buffer.from(head, 'latin1'), b]));
}

const rmlOf = (marks, extra = '') =>
  `<Doc>${extra}<UserStaging><NeuroAdultAASMStaging>${marks.map(([type, start]) => `<Stage Type="${type}" Start="${start}" />`).join('')}</NeuroAdultAASMStaging></UserStaging></Doc>`;

function selftest() {
  let bad = 0;
  let n = 0;
  const ok = (name, cond) => {
    n++;
    if (!cond) bad++;
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
  };
  const fast = { draws: 300 };
  const N = 140;

  /* gate B1 with known answers */
  const good = gateB1(madeUpSet(1, N, {}), fast);
  ok('labels that sit right pass, with the best shift at zero', good.status === 'PASS' && good.parts.all.bestShift === 0);
  const wrong = [];
  for (let late = 1; late <= RULE.MAX_SHIFT; late++) {
    const g = gateB1(madeUpSet(2, N, { late }), fast);
    if (Math.abs(g.parts.all.bestShift - late) > 1) wrong.push(`${late}: found ${g.parts.all.bestShift}`);
    if (late <= 1 && g.status !== 'PASS') wrong.push(`${late}: ${g.status}`);
    if (late >= 4 && g.status !== 'FAIL') wrong.push(`${late}: ${g.status}`);
  }
  ok(`labels 1 to 20 epochs late: the curve finds each shift, 1 passes and 4 to 20 fail ${wrong.join(', ')}`, !wrong.length);
  ok('labels 10 epochs early fail, with the other sign', ((g) => g.status === 'FAIL' && g.parts.all.bestShift < -8)(gateB1(madeUpSet(3, N, { late: -10 }), fast)));
  const flat = gateB1(madeUpSet(4, N, { rise: 0 }), fast);
  ok('a pulse with no rise in wake fails', flat.status === 'FAIL');
  ok('a pulse that falls in wake fails', gateB1(madeUpSet(5, N, { rise: -1 }), fast).status === 'FAIL');
  const runs = gateB1(madeUpSet(6, N, { run: 16 }), fast);
  ok('a clock that runs away 16 epochs fails in the second half', runs.status === 'FAIL' && runs.missed.some((m) => /^second/.test(m)) && runs.parts.second.bestShift > runs.parts.first.bestShift);
  const few = gateB1(madeUpSet(7, 99, {}), fast);
  ok('99 nights are too few', few.status === 'UNDERPOWERED' && few.short.length === 3);
  const some = gateB1(
    madeUpSet(8, N, (i) => ({ late: i < 14 ? 20 : 0 })),
    fast
  );
  ok('one night in ten with late labels is MISSED, and --measure gives the limit', some.status === 'PASS');
  const hill = (top, height, floor = 0) => Float64Array.from({ length: NS }, (_, i) => floor + height * Math.max(0, 1 - Math.abs(i - RULE.MAX_SHIFT - top) / 5));
  const below = judgeCurves(Array(120).fill(hill(0, 1, -2)), fast);
  const upright = judgeCurves(Array(120).fill(hill(0, 1)), fast);
  ok('a best shift at zero is not enough when the pulse is lower in wake', below.near && !below.rises && decideB1({ all: below, first: upright, second: upright }).status === 'FAIL');
  const split = judgeCurves(
    Array.from({ length: 120 }, (_, i) => (i < 63 ? hill(0, 1) : hill(10, 1))),
    fast
  );
  ok('a best shift near zero in fewer than 95 % of the draws fails', split.bestShift === 0 && split.drawsNear > 0.5 && !split.near);
  const loose = judgeCurves(
    Array.from({ length: 120 }, (_, i) => hill(0, 1, i % 2 ? 9 : -9.8)),
    fast
  );
  ok('a rise that the draws do not hold is not a rise', loose.near && loose.atZero > 0 && !loose.rises);
  const tenWake = (k) =>
    nightCurve(
      Int8Array.from({ length: 300 }, (_, t) => (t >= 140 && t < 140 + k ? 0 : 1)),
      madeUpNight(mulberry32(2), { T: 300 }).pulse
    );
  ok('a night needs 10 epochs of wake at each shift', tenWake(9) === null && tenWake(10) !== null);
  const allSleep = { labels: new Int8Array(900).fill(1), pulse: new Float64Array(900).fill(60) };
  ok(
    'a night with no wake or a flat pulse has no curve',
    nightCurve(allSleep.labels, madeUpNight(mulberry32(1)).pulse) === null && nightCurve(madeUpNight(mulberry32(1)).labels, allSleep.pulse) === null
  );

  /* one record */
  const L = epochLabels(
    [
      { startSec: 60, cls: 0 },
      { startSec: 130, cls: 2 }
    ],
    7
  );
  ok('an epoch takes the stage at its middle, and none before the first mark or after the last one', Array.from(L).join() === '-1,-1,0,0,-1,-1,-1');
  const last60 = [
    { startSec: 0, cls: 0 },
    { startSec: 60, cls: 2 }
  ];
  ok('a last mark at 60 s labels no later epoch, and those epochs are counted', epochLabels(last60, 100).filter((v) => v >= 0).length === 2 && afterLastMark(last60, 100) === 98);
  const hour = (startSec, durSec = 3600) => ({ startSec, durSec });
  const at = (...p) => hourJoin(p);
  ok('hour files that follow each other pass, also over midnight', at(hour(79200), hour(82800), hour(0), hour(3600)) === 'ok' && at(hour(5)) === 'ok');
  ok(
    '15 s of slack pass and 16 s do not, to either side',
    at(hour(0), hour(3615)) === 'ok' && at(hour(0), hour(3585)) === 'ok' && at(hour(0), hour(3616)) === 'gap' && at(hour(0), hour(3584)) === 'gap'
  );
  ok('a gap in a later file shows', at(hour(0), hour(3600), hour(7300)) === 'gap');
  ok('many gaps of 10 s add up to a gap', at(hour(0), hour(3610), hour(7220), hour(10830)) === 'gap');
  ok('an absent start, or one start for all files, is no clock', at(hour(0), hour(null)) === 'no clock' && at(hour(9), hour(9)) === 'no clock');
  ok('a header start is a clock time or null', headerStart('22.00.05') === 79205 && headerStart('24.00.00') === null && headerStart('xx.00.00') === null);
  const m = stageMarks(
    rmlOf(
      [
        ['Wake', 0],
        ['NonREM1', 30],
        ['NonREM2', 60],
        ['NonREM3', 90],
        ['REM', 120],
        ['NotScored', 150]
      ],
      '<MachineStaging><Stage Type="REM" Start="0" /></MachineStaging>'
    )
  ); // prettier-ignore
  ok('the stages of a person map to four classes, and a machine stage does not enter', m.marks.map((x) => x.cls).join() === '0,1,1,2,3,-1' && m.otherMarks === 1);
  ok('a file with no stages of a person is out by name', stageMarks('<Doc></Doc>').why === 'no UserStaging block');
  const p = epochPulse([...Array(15).fill(null), ...Array(15).fill(61), ...Array(16).fill(null), ...Array(14).fill(70)], 2);
  ok('an epoch needs 15 measured seconds', p[0] === 61 && Number.isNaN(p[1]));

  /* the whole road, on made-up files */
  const root = mkdtempSync(join(tmpdir(), 'psga-read-'));
  const model = JSON.parse(readFileSync(join(ROOT, MODEL), 'utf8'));
  try {
    const rnd = mulberry32(11);
    const T = 300;
    const names = ['Wake', 'NonREM2', 'NonREM3', 'REM'];
    const clockOf = (sec) => [sec / 3600, (sec / 60) % 60, sec % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join('.');
    const put = (id, { hours = [1, 2], epochs = T, pulse = true, rml = true, late = 0, second = 0, blockSec = 1 } = {}) => {
      const night = madeUpNight(rnd, { T, rise: 2, late });
      const dir = join(root, 'V3', 'APNEA_EDF', id);
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(root, 'V3', 'APNEA_RML'), { recursive: true });
      const sec = epochs * OXY_STAGE_EPOCH_S;
      const ox = Array.from({ length: sec }, (_, i) => 95 + Math.sin(i / 50) + rnd());
      const pu = Array.from({ length: sec }, (_, i) => night.pulse[Math.floor(i / OXY_STAGE_EPOCH_S)] + rnd());
      const cut = Math.floor(sec / 2);
      [
        [0, cut],
        [cut, sec]
      ].forEach(([a, b], h) => {
        const sig = [{ label: 'SpO2', data: ox.slice(a, b) }, ...(pulse ? [{ label: 'PulseRate', data: pu.slice(a, b) }] : [])];
        writeEdf(join(dir, `${id}[00${hours[h]}].edf`), sig, b - a, clockOf(h ? 79200 + (second === null ? 0 : cut + second) : 79200), blockSec);
      });
      const marks = [];
      for (let t = 0; t < epochs; t++) if (night.labels[t] >= 0 && (!t || night.labels[t] !== night.labels[t - 1])) marks.push([names[night.labels[t]], t * 30]);
      if (rml) writeFileSync(join(root, 'V3', 'APNEA_RML', `${id}.rml`), rmlOf(marks));
      return night;
    };
    /* rec-b has blocks of 2 s. */
    const nights = [1, 2].map((blockSec, i) => put(['rec-a', 'rec-b'][i], { blockSec }));
    put('rec-c', { epochs: 200 });
    put('rec-d', { pulse: false });
    put('rec-e', { rml: false });
    put('rec-f', { hours: [1, 3] });
    put('rec-g', { hours: [2, 3] });
    put('rec-h', { second: 60 });
    put('rec-i', { second: null });
    const loads = [...setRecords(root)];
    const back = admit(loads[0]());
    ok(
      'two hour files and the scoring give back the made-up night',
      back.labels.length === T &&
        back.labels.every((v, t) => v === (t < T - back.afterLast ? nights[0].labels[t] : -1)) &&
        back.afterLast > 0 &&
        back.afterLast < T / 2 &&
        back.pulse.every((v, t) => Math.abs(v - nights[0].pulse[t] - 0.5) < 0.4)
    );
    const two = admit(loads[1]());
    ok('a file with blocks of 2 s gives back the made-up night', !two.why && two.pulse.length === T && two.pulse.every((v, t) => Math.abs(v - nights[1].pulse[t] - 0.5) < 0.4));
    let ran = 0;
    const count = (...a) => {
      ran++;
      return oxyNetStages(...a);
    };
    let opened = 0;
    const wrongCount = read(
      loads.map((f) => () => {
        opened++;
        return f();
      }),
      model,
      { score: count }
    );
    ok('a folder with another count of records opens no file and runs no part', opened === 0 && ran === 0 && wrongCount.found === 9 && wrongCount.b1 === null && wrongCount.b2 === null);
    const r = read(loads, model, { score: count, draws: 50, expect: 9 });
    ok(
      'each record that is out has its reason',
      r.found === 9 &&
        r.out['an hour file is absent'] === 1 &&
        r.out['the first hour file is absent'] === 1 &&
        r.out['the hour files do not follow each other'] === 1 &&
        r.admitted === 3 &&
        r.nightsWithNoHeaderClock === 1 &&
        r.epochsAfterLastMark > 0 &&
        r.out['fewer than 240 epochs with a human stage'] === 1 &&
        r.out['no pulse series'] === 1 &&
        r.out['no scoring file'] === 1
    );
    ok('B2 does not run when B1 does not pass', r.b1.status === 'UNDERPOWERED' && r.b2 === null && ran === 0);
    ok('a file that breaks is out with no name of the record', ((q) => !/rec-/.test(JSON.stringify(q)))(read([() => readFileSync(join(root, 'rec-zz'))], model, { draws: 5, expect: 1 })));

    /* B1 passes on many nights: B2 runs once for each night, and the class of the page is what counts */
    const M = 600;
    const many = Array.from({ length: 160 }, () => {
      const night = madeUpNight(rnd, { T: M, rise: 2 });
      const spread = (f) => Array.from({ length: M * 30 }, (_, i) => f(Math.floor(i / 30)));
      return () => ({ spo2: spread(() => 95), pulse: spread((t) => night.pulse[t]), marks: Array.from(night.labels, (cls, t) => ({ startSec: 30 * t, cls })), truth: night.labels });
    });
    let k = 0;
    const page = ['wake', 'light', 'deep', 'REM'];
    const oracle = (_, spo2) => {
      const lab = many[k++]().truth;
      return { epochs: Array.from({ length: spo2.length / 30 }, (_x, t) => (t < 10 ? { stage: null, reason: 'spo2-unmeasured' } : { stage: page[lab[t]], reason: null })) };
    };
    const q = read(many, model, { score: oracle, draws: 100, expect: 160 });
    ok('B2 runs after a pass, and a stager that knows the stages has a kappa of 1', q.b1.status === 'PASS' && k === 160 && q.b2.main.kappa === 1);
    ok('a hidden epoch leaves the figures and is counted', q.b2.main.epochs === 160 * (M - 11) && q.b2.refusedEpochs['spo2-unmeasured'] === 1600);
    ok(
      'the second view holds only nights with 4 h of sleep',
      q.b2.longSleep.nights ===
        many.filter(
          (f) =>
            f()
              .truth.slice(0, -1)
              .filter((c) => c > 0).length >= 480
        ).length &&
        q.b2.longSleep.nights > 0 &&
        q.b2.longSleep.nights < 160
    );
    const real = readB2([back], parseNet(model));
    ok('the real networks answer on a made-up night', real.errors === 0 && real.main.epochs === back.labelled);

    /* lock and verdict */
    const pass = () => ({ verdict: { status: 'PASS' }, rows: [] });
    const lock = mkdtempSync(join(root, 'lock-'));
    ok('no pre-statement locks the read', /is absent/.test(lockRefusal(lock, pass)));
    for (const d of ['pre-statements', 'tools']) mkdirSync(join(lock, d));
    for (const f of NAMED) writeFileSync(join(lock, f), basename(f));
    const line = (f) => createHash('sha256').update(basename(f)).digest('hex');
    writeFileSync(join(lock, PRE), NAMED.slice(1).map(line).join('\n'));
    ok('a text that does not name this tool locks the read', /present bytes of tools\/oxydex-psga/.test(lockRefusal(lock, pass)));
    writeFileSync(join(lock, PRE), NAMED.map(line).join('\n'));
    ok('a stamp for other bytes locks the read', /other bytes/.test(lockRefusal(lock, () => ({ verdict: { status: 'FAIL' }, rows: [{ why: ['other bytes'] }] }))));
    const closers = ['tools/breathing-rate-study.mjs', 'tools/af-screen-rhythm-study.mjs'];
    const each = closers.map((f) => {
      writeFileSync(
        join(lock, PRE),
        NAMED.filter((g) => g !== f)
          .map(line)
          .join('\n')
      );
      return lockRefusal(lock, pass);
    });
    ok(
      'the EDF header reader and the random draws are in the lock',
      each.every((w, i) => w !== null && w.includes(closers[i]))
    );
    writeFileSync(join(lock, PRE), NAMED.map(line).join('\n'));
    ok('a stamped text that names all files opens the read', lockRefusal(lock, pass) === null);
    const stamp = { commit: null, commitReason: 'selftest', at: '2026-12-26T00:00:00Z' };
    const v = (o) => verdictObject({ found: RULE.RECORDS, b1: good, b2: {}, ...o }, stamp);
    ok('the verdict is that of B1', v({}).status === 'PASS' && v({ b1: flat, b2: null }).status === 'FAIL' && v({ b1: few, b2: null }).status === 'UNDERPOWERED');
    const off = v({ found: 286, b1: null, b2: null });
    ok('a folder with another count of records is UNKNOWN, and no condition was examined', off.status === 'UNKNOWN' && off.result.missed === null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`${bad ? 'FAIL' : 'PASS'} ${n - bad} of ${n} legs`);
  return bad ? 1 : 0;
}

/* ── command line ────────────────────────────────────────────────────────────────────────── */

export function verdictSample() {
  return verdictObject(
    { found: RULE.RECORDS, b1: gateB1(madeUpSet(1, 120, {}), { draws: 50 }), b2: null },
    { commit: null, commitReason: '--verdict-sample: made-up nights, no code identity claimed', at: '2026-12-26T00:00:00Z' }
  );
}

export function parseArgs(argv) {
  const o = {};
  const rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    if (a === '--selftest' || a === '--verdict-sample' || a === '--measure') o[a.slice(2)] = true;
    else if (a === '--set' && rest.length && !rest[0].startsWith('--')) o.set = rest.shift();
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
  if (o.selftest) return selftest();
  if (o['verdict-sample']) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  if (o.measure) {
    console.log(JSON.stringify({ misses: measureMisses(), falseFails: measureFalseFails(), allLate: measureAllLate() }, null, 1));
    return 0;
  }
  if (!o.set) {
    console.error('usage: --set <dir>');
    return 2;
  }
  const locked = lockRefusal();
  if (locked) {
    console.error(`REFUSED: ${locked}. The tool opened no record.`);
    return 2;
  }
  const r = read(setRecords(o.set), JSON.parse(readFileSync(join(ROOT, MODEL), 'utf8')));
  const verdict = verdictObject(r);
  console.log(JSON.stringify({ ...r, verdict }, null, 1));
  return exitFor(verdict.status);
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
