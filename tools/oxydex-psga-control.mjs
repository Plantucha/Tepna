#!/usr/bin/env node
/*
 * tools/oxydex-psga-control.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE CONTROL OF GATE B1 — the gate of `tools/oxydex-psga-read.mjs`, on sets whose labels sit right.
 *
 *   node tools/oxydex-psga-control.mjs --covisleep <dir> --isleeps <dir> --isleeps2 <dir> --ucddb <dir> --capslpdb <dir> --lists <dir>
 *   node tools/oxydex-psga-control.mjs --measure           # how often the control passes, on made-up nights
 *   node tools/oxydex-psga-control.mjs --selftest
 *   node tools/oxydex-psga-control.mjs --verdict-sample
 *
 * Gate B1 has five arms here: the labels as they are, and the same labels 5 and 3 epochs late and early.
 * The labels as they are must pass, and the two arms of 5 epochs must fail. The two arms of 3 epochs decide
 * no pass: they say how small an error of the labels B1 can claim to see. No network runs. The method is in
 * the pre-statement (PRE below), and the tool opens no file of a set until that text has stamps that verify
 * and names the deciding files by SHA-256. It prints totals only: no name of a night and no figure of one night.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OXY_STAGE_EPOCH_S } from '../oxydex-stager.js';
import { mulberry32 } from './af-screen-rhythm-study.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { edfHeader, firstSignal } from './breathing-rate-study.mjs';
import { edfChannelFd, LABELS, to1Hz } from './oxydex-event-study.mjs';
import { bestShift, epochPulse, gateB1, headerStart, madeUpNight, nightCurve, RULE } from './oxydex-psga-read.mjs';
import { verify } from './pre-statement-stamp.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/oxydex-psga-control.mjs';
/* The stamped text. While it is absent, each run refuses. */
const PRE = 'pre-statements/2026-12-27-oxydex-psga-control.md';
export const NAMED = [
  TOOL,
  'tools/oxydex-psga-read.mjs',
  'tools/oxydex-solo-nights-read.mjs',
  'tools/oxydex-event-study.mjs',
  'tools/breathing-rate-study.mjs',
  'tools/af-screen-rhythm-study.mjs',
  'oxydex-stager.js'
];

export const CONTROL = Object.freeze({
  MUST_FAIL: 5, // epochs late and early: B1 must fail both
  CLAIM: 3, // epochs late and early: what B1 can claim to see
  PULSE_LO: 30,
  PULSE_HI: 200,
  LENGTH_SLACK: 2, // epochs between the label list and the pulse of a night
  SAME_REACH: 20, // epochs, to each side, when two nights are compared
  SAME_BPM: 0.5,
  SAME_SHARE: 0.9,
  SAME_MIN: 240, // epochs that both nights measured
  MIN_SHOWN: 5 // nights, before a set gets a curve in the result
});

/* `list` is the SHA-256 of the hash list that the fit release holds for the set; `nights` is the count of the set. */
export const SETS = Object.freeze({
  covisleep: { kind: 'prepared', nights: 89, list: '0c72ecdf63ff9e9d2d1f97332d47982e023f08f1e738277d86de1a3db9cb8577' },
  isleeps: { kind: 'prepared', nights: 38, list: '42cd8d5682d6ead2437eb1458a5d7a3ba257b7817bbfbca05ce6d9c026e0868d' },
  isleeps2: { kind: 'prepared', nights: 60, list: '0a14da7660a0370e61cc7c0eefdbe21846e3f4f580716f14b7d429bdcc146c29' },
  ucddb: { kind: 'ucddb', nights: 25 },
  capslpdb: { kind: 'capslpdb', nights: 108 }
});

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inRange = (v) => (v >= CONTROL.PULSE_LO && v <= CONTROL.PULSE_HI ? v : null);

/* ── the three readers: a file → { labels, pulse at 1 Hz } or { why } ────────────────────── */

/** A night that the preparation script of the fit wrote: `<id>.json` and `<id>.pulse.f64`. */
export function preparedNight(dir, id) {
  const m = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'));
  if (m.id !== id || !Array.isArray(m.labels) || m.labels.length !== m.n) return { why: 'the label file does not agree with itself' };
  const p = join(dir, `${id}.pulse.f64`);
  if (!existsSync(p)) return { why: 'no pulse channel' };
  const b = readFileSync(p);
  return { labels: m.labels, pulse: Array.from({ length: Math.floor(b.length / 8) }, (_, i) => inRange(b.readDoubleLE(8 * i))) };
}

/** The pulse channel of an EDF at 1 Hz. The declared digital range blanks no sample. */
function edfPulse(path) {
  const fd = openSync(path, 'r');
  try {
    const h = Buffer.alloc(65536);
    const head = h.subarray(0, readSync(fd, h, 0, h.length, 0));
    /* A header that ends early is a fault of the copy, so it stops the run. */
    if (head.length < 256 || head.length < 256 * (1 + Number.parseInt(head.toString('latin1', 252, 256), 10))) throw new Error('short file');
    const hd = edfHeader(head);
    if (!hd) return { why: 'an EDF header that the tool cannot read' };
    const s = firstSignal(hd.signals, LABELS.pulse);
    if (!s) return { why: 'no pulse channel' };
    const c = edfChannelFd(fd, hd, s);
    const pulse = to1Hz(c.data, c.fs, CONTROL.PULSE_LO, CONTROL.PULSE_HI);
    return pulse ? { pulse, startSec: headerStart(head.toString('latin1', 176, 184)) } : { why: 'a pulse channel below 1 Hz' };
  } finally {
    closeSync(fd);
  }
}

const UCD_CODE = { 0: 0, 1: 3, 2: 1, 3: 1, 4: 2, 5: 2 };
/** One code for each 30 s from the start of the recording. */
export function ucdLabels(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .map((c) => (c in UCD_CODE ? UCD_CODE[c] : -1));
}
export function ucdNight(dir, id) {
  const p = edfPulse(join(dir, `${id}.rec`));
  if (p.why) return p;
  return { labels: ucdLabels(readFileSync(join(dir, `${id}_stage.txt`), 'latin1')), pulse: p.pulse };
}

const CAP_CODE = { W: 0, S1: 1, S2: 1, S3: 2, S4: 2, R: 3, REM: 3 };
/**
 * The stage rows of a CAP text file on the epochs of the recording. Each row has a clock time and a
 * length. `gridSec` = where the first epoch starts after the start of the recording: all rows must share it.
 */
export function capLabels(text, startSec, seconds) {
  const E = OXY_STAGE_EPOCH_S;
  const rows = [];
  let col = null;
  for (const line of text.split(/\r?\n/)) {
    const c = line.split('\t').map((v) => v.trim());
    if (!col) {
      if (/^Sleep Stage/i.test(c[0])) col = { t: c.findIndex((h) => /^Time/i.test(h)), ev: c.findIndex((h) => /^Event/i.test(h)), du: c.findIndex((h) => /^Duration/i.test(h)) };
      continue;
    }
    const at = /^(\d{1,2})[:.](\d\d)[:.](\d\d)$/.exec(c[col.t] || '');
    if (!at || !/^SLEEP-/.test(c[col.ev] || '')) continue;
    let off = +at[1] * 3600 + +at[2] * 60 + +at[3] - startSec;
    if (off < -43200) off += 86400;
    const len = Number(c[col.du]);
    /* A row with no length covers nothing that a person scored: it stays without a label. */
    if (len > 0) rows.push({ off, epochs: Math.max(1, Math.round(len / E)), cls: c[0] in CAP_CODE ? CAP_CODE[c[0]] : -1 });
  }
  if (!rows.length) return { why: 'no stage row' };
  const phase = (r) => ((r.off % E) + E) % E;
  const gridSec = phase(rows[0]);
  if (rows.some((r) => phase(r) !== gridSec)) return { why: 'the stage rows do not share one grid' };
  const labels = new Array(Math.max(0, Math.floor((seconds - gridSec) / E))).fill(-1);
  for (const r of rows)
    for (let k = 0; k < r.epochs; k++) {
      const e = (r.off - gridSec) / E + k;
      if (e >= 0 && e < labels.length) labels[e] = r.cls;
    }
  return { labels, gridSec };
}
export function capNight(dir, id) {
  const p = edfPulse(join(dir, `${id}.edf`));
  if (p.why) return p;
  if (p.startSec === null) return { why: 'no clock time in the header' };
  const l = capLabels(readFileSync(join(dir, `${id}.txt`), 'latin1'), p.startSec, p.pulse.length);
  return l.why ? l : { labels: l.labels, pulse: p.pulse.slice(l.gridSec) };
}

/** One read night → labels and pulse for each epoch, or `{ why }`. */
export function admitNight(n) {
  if (n.why) return { why: n.why };
  const T = Math.floor(n.pulse.length / OXY_STAGE_EPOCH_S);
  if (Math.abs(T - n.labels.length) > CONTROL.LENGTH_SLACK) return { why: 'the label list and the pulse do not have the same length' };
  const labels = Int8Array.from({ length: Math.min(T, n.labels.length) }, (_, t) => n.labels[t]);
  if (labels.filter((v) => v >= 0).length < RULE.MIN_LABELLED) return { why: `fewer than ${RULE.MIN_LABELLED} epochs with a human stage` };
  return { labels, pulse: epochPulse(n.pulse, labels.length) };
}

/* ── the sets ────────────────────────────────────────────────────────────────────────────── */

const READERS = {
  prepared: { re: /\.json$/, load: preparedNight },
  ucddb: { re: /^ucddb\d+\.rec$/, load: ucdNight, scoring: (id) => `${id}_stage.txt` },
  capslpdb: { re: /\.edf$/, load: capNight, scoring: (id) => `${id}.txt` }
};

/**
 * The names of a set, and what is wrong with the folder. It reads no signal. A prepared folder must hold
 * the very files of the fit: each label file and pulse file has the SHA-256 of the list, and no other is there.
 */
export function openSet(set, dir, listFile) {
  try {
    return checkSet(set, dir, listFile);
  } catch (e) {
    return { why: `a folder or a file that the tool cannot read (${e.code || e.name})` };
  }
}

function checkSet(set, dir, listFile) {
  const { re, load, scoring } = READERS[set.kind];
  const names = readdirSync(dir)
    .filter((f) => re.test(f))
    .sort();
  const nights = names.map((f) => f.replace(/\.[^.]+$/, ''));
  if (nights.length !== set.nights) return { why: `the folder holds ${nights.length} nights, and the text says ${set.nights}` };
  const unscored = scoring ? nights.filter((id) => !existsSync(join(dir, scoring(id)))).length : 0;
  if (unscored) return { why: `${unscored} recordings have no scoring file` };
  if (set.kind === 'prepared') {
    const list = readFileSync(listFile);
    if (sha256(list) !== set.list) return { why: 'the hash list is not the one that the text names' };
    const want = list
      .toString('utf8')
      .split('\n')
      .map((l) => /^([0-9a-f]{64}) [ *](.+\.(?:json|pulse\.f64))$/.exec(l.trim()))
      .filter(Boolean);
    const there = readdirSync(dir).filter((f) => /\.(json|pulse\.f64)$/.test(f));
    const known = new Set(want.map((w) => w[2]));
    if (there.length !== want.length || there.some((f) => !known.has(f))) return { why: 'the folder does not hold the files of the list' };
    if (want.some((w) => sha256(readFileSync(join(dir, w[2]))) !== w[1])) return { why: 'a file is not the one that the fit used' };
  }
  return { loads: nights.map((id) => () => load(dir, id)) };
}

/** Do two nights hold the same recording? The epoch pulse of both, at each offset up to SAME_REACH. */
export function sameNight(a, b) {
  for (let s = -CONTROL.SAME_REACH; s <= CONTROL.SAME_REACH; s++) {
    let both = 0;
    let same = 0;
    for (let t = Math.max(0, -s); t < a.length && t + s < b.length; t++) {
      if (!Number.isFinite(a[t]) || !Number.isFinite(b[t + s])) continue;
      both++;
      if (Math.abs(a[t] - b[t + s]) <= CONTROL.SAME_BPM) same++;
    }
    if (both >= CONTROL.SAME_MIN && same / both >= CONTROL.SAME_SHARE) return true;
  }
  return false;
}

/* ── the arms ────────────────────────────────────────────────────────────────────────────── */

/** The same labels, `by` epochs late, or early when `by` is below zero. An epoch with no source has no label. */
export const moveLabels = (labels, by) => Int8Array.from(labels, (_, t) => (t - by >= 0 && t - by < labels.length ? labels[t - by] : -1));

const MOVED = Object.freeze({
  mustFailLate: CONTROL.MUST_FAIL,
  mustFailEarly: -CONTROL.MUST_FAIL,
  claimLate: CONTROL.CLAIM,
  claimEarly: -CONTROL.CLAIM
});

/** Gate B1 on the labels as they are, and on each moved copy. */
export function runArms(nights, opt) {
  const arm = (by) =>
    gateB1(
      nights.map((n) => ({ labels: by ? moveLabels(n.labels, by) : n.labels, pulse: n.pulse })),
      opt
    );
  const arms = { asTheyAre: arm(0), ...Object.fromEntries(Object.entries(MOVED).map(([k, by]) => [k, arm(by)])) };
  return { arms, ...decideControl(arms) };
}

/**
 * The rule of the control. A moved arm fails here only by its shift: over all epochs, the best shift is not
 * near zero. `claim` is null unless the control passes. `cannotSee` names each direction in which labels
 * 3 epochs away still pass, or in which the arm has too few nights to say.
 */
export function decideControl(arms) {
  const { asTheyAre } = arms;
  const end = (status, missed = [], short = [], claim = null) => ({ status, missed, short, claim });
  if (asTheyAre.status !== 'PASS')
    return end(
      asTheyAre.status,
      asTheyAre.missed.map((m) => `labels as they are: ${m}`),
      asTheyAre.short
    );
  const must = [
    ['late', arms.mustFailLate.parts.all],
    ['early', arms.mustFailEarly.parts.all]
  ];
  const missed = must.filter(([, g]) => g.enough && g.near).map(([d]) => `labels ${CONTROL.MUST_FAIL} epochs ${d} also have their best shift near zero`);
  const short = must.filter(([, g]) => !g.enough).map(([d, g]) => `labels ${CONTROL.MUST_FAIL} epochs ${d}: ${g.nights} nights, and the floor is ${RULE.MIN_NIGHTS}`);
  if (missed.length) return end('FAIL', missed, short);
  if (short.length) return end('UNDERPOWERED', [], short);
  const sees = (g) => g.enough && !g.near;
  const cannotSee = [
    ['late', arms.claimLate.parts.all],
    ['early', arms.claimEarly.parts.all]
  ]
    .filter(([, g]) => !sees(g))
    .map(([d]) => d);
  return end('PASS', [], [], { seconds: (cannotSee.length ? CONTROL.MUST_FAIL : CONTROL.CLAIM) * OXY_STAGE_EPOCH_S, cannotSee });
}

function setSummary(nights) {
  const curves = nights.map((n) => nightCurve(n.labels, n.pulse)).filter(Boolean);
  if (curves.length < CONTROL.MIN_SHOWN) return { withCurve: curves.length, curve: null, bestShift: null };
  const curve = Array.from(curves[0], (_, s) => curves.reduce((a, c) => a + c[s], 0) / curves.length);
  return { withCurve: curves.length, curve, bestShift: bestShift(curve) };
}

/**
 * `opened` = { <set>: { loads } or { why } }. A folder that is not as the text says stops the run before a
 * night, and a file that the tool cannot read stops it before gate B1.
 */
export function readControl(opened, { draws = RULE.DRAWS } = {}) {
  const wrong = Object.entries(opened)
    .filter(([, o]) => o.why)
    .map(([k, o]) => `${k}: ${o.why}`);
  if (wrong.length) return { found: 0, wrong, sets: {}, arms: null };
  const pool = [];
  const faults = [];
  const sets = {};
  for (const [name, { loads }] of Object.entries(opened)) {
    const out = {};
    const drop = (why) => {
      out[why] = (out[why] || 0) + 1; // absence-ok: a tally starts at zero, never a measured value
    };
    const mine = [];
    for (const load of loads) {
      let n;
      try {
        n = admitNight(load());
      } catch (e) {
        /* A fault of the disk or of a copy must not make the pool smaller. The message can hold a path, so only the code shows. */
        faults.push(e.code || e.name);
        continue;
      }
      if (!n.why && pool.some((p) => sameNight(p.pulse, n.pulse))) n = { why: 'a night that is already in the pool' };
      if (n.why) drop(n.why);
      else {
        mine.push(n);
        pool.push(n);
      }
    }
    sets[name] = { found: loads.length, admitted: mine.length, out, ...setSummary(mine) };
  }
  if (faults.length) return { found: 0, wrong: [`${faults.length} nights have a file that the tool cannot read (${[...new Set(faults)].sort().join(', ')})`], sets: {}, arms: null };
  const awayFromZero = Object.entries(sets)
    .filter(([, s]) => s.bestShift !== null && s.bestShift !== 0)
    .map(([k, s]) => `${k}: best shift ${s.bestShift}`);
  return { found: Object.values(sets).reduce((a, s) => a + s.found, 0), wrong, draws, sets, awayFromZero, ...runArms(pool, { draws }) };
}

export function verdictObject(r, { commit, commitReason, at } = {}) {
  const whole = !r.wrong.length;
  const checked = whole ? r.arms.asTheyAre.parts.all.nights : 0;
  return makeVerdict({
    gate: 'oxydex-psga-control',
    status: whole ? r.status : 'UNKNOWN',
    scope: 'internal',
    population: { checked, eligible: r.found, excluded: r.found - checked },
    criterion: { name: 'conditions of the control that the arms of gate B1 miss', threshold: 0, unit: 'conditions', direction: 'lte' },
    result: { missed: whole ? r.missed.length : null, claimSeconds: whole && r.claim ? r.claim.seconds : null },
    evidence: [TOOL, PRE],
    reason: (whole ? [...r.missed, ...r.short] : r.wrong).join('; ') || null,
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
  for (const f of NAMED) if (!text.includes(sha256(readFileSync(join(root, f))))) return `the pre-statement does not name the present bytes of ${f}`;
  for (const [k, s] of Object.entries(SETS)) if (s.list && !text.includes(s.list)) return `the pre-statement does not name the hash list of ${k}`;
  const { verdict, rows } = check([p]);
  if (verdict.status === 'PASS') return null;
  return `the stamps do not verify against the text (${verdict.status}: ${rows.length && rows[0].why.length ? rows[0].why.join('; ') : verdict.reason || 'no reason given'})`;
}

/* ── made-up nights ──────────────────────────────────────────────────────────────────────── */

const madeUpPool = (seed, n, opt) => {
  const rnd = mulberry32(seed);
  return Array.from({ length: n }, () => madeUpNight(rnd, opt));
};

/**
 * How often the control passes when the labels sit right. `slowFall` = the time constant, in epochs, of a
 * pulse that falls slowly after wake. `after` = the pulse follows the stage by so many epochs, and below zero it leads.
 */
export function measureControl({
  sizes = [141, 201],
  rises = [1, 0.5, 0.25],
  shapes = [{}, { slowFall: 2 }, { slowFall: 5 }, { after: 1 }, { after: 2 }, { after: -1 }],
  reps = 40,
  draws = 400
} = {}) {
  const table = [];
  for (const nights of sizes)
    for (const rise of rises)
      for (const shape of shapes) {
        const c = { pass: 0, rightArmFails: 0, claims90: 0, cannotSeeLate: 0, cannotSeeEarly: 0 };
        for (let i = 0; i < reps; i++) {
          const r = runArms(madeUpPool(1000 * nights + i, nights, { rise, tail: shape.slowFall || 0, late: -(shape.after || 0) }), { draws, seed: i + 1 }); // absence-ok: a shape that is not named has no such effect
          if (r.status === 'PASS') c.pass++;
          if (r.arms.asTheyAre.status !== 'PASS') c.rightArmFails++;
          if (r.claim && !r.claim.cannotSee.length) c.claims90++;
          if (r.claim && r.claim.cannotSee.includes('late')) c.cannotSeeLate++;
          if (r.claim && r.claim.cannotSee.includes('early')) c.cannotSeeEarly++;
        }
        table.push({ nights, rise, ...shape, sets: reps, ...c });
      }
  return table;
}

/** An EDF with made-up signals of `fs` samples each second, in blocks of 1 s. `dmax` is what the header declares. */
function writeEdf(path, signals, clock) {
  const pad = (v, w) => String(v).padEnd(w).slice(0, w);
  const col = (w, f) => signals.map((s) => pad(f(s), w)).join('');
  const seconds = signals[0].data.length;
  const head =
    pad('0', 8) +
    pad('made-up', 80) +
    pad('made-up', 80) +
    pad('01.01.26', 8) +
    pad(clock, 8) +
    pad(256 * (signals.length + 1), 8) +
    pad('', 44) +
    pad(seconds, 8) +
    pad(1, 8) +
    pad(signals.length, 4) +
    col(16, (s) => s.label) +
    col(80, () => '') +
    col(8, () => '') +
    col(8, () => 0) +
    col(8, (s) => (s.dmax || 25000) / 100) +
    col(8, () => 0) +
    col(8, (s) => s.dmax || 25000) +
    col(80, () => '') +
    col(8, (s) => s.fs || 1) +
    col(32, () => '');
  const v = [];
  for (let t = 0; t < seconds; t++) for (const s of signals) for (let i = 0; i < (s.fs || 1); i++) v.push(Math.round(s.data[t] * 100));
  const b = Buffer.alloc(2 * v.length);
  for (const [i, x] of v.entries()) b.writeInt16LE(x, 2 * i);
  writeFileSync(path, Buffer.concat([Buffer.from(head, 'latin1'), b]));
}

function selftest() {
  let bad = 0;
  let n = 0;
  const ok = (name, cond) => {
    n++;
    if (!cond) bad++;
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
  };
  const fast = { draws: 200 };
  const E = OXY_STAGE_EPOCH_S;
  const seconds = (pulse) => Array.from(pulse).flatMap((v) => Array.from({ length: E }, () => v));

  /* the rule */
  const right = runArms(madeUpPool(1, 120, {}), fast);
  const best = (r) => Object.values(r.arms).map((g) => g.parts.all.bestShift);
  ok('labels that sit right pass, and each moved arm has its best shift where it was moved', right.status === 'PASS' && String(best(right)) === '0,5,-5,3,-3');
  ok(
    'each of the four moved arms fails gate B1, and the claim is 90 seconds',
    Object.keys(MOVED).every((k) => right.arms[k].status === 'FAIL') && right.claim.seconds === 90 && !right.claim.cannotSee.length
  );
  const isAt = (late) => runArms(madeUpPool(2, 120, { late }), fast);
  ok(
    'labels that sit 5 epochs late or early fail the control, with no claim',
    [5, -5].every((d) => isAt(d).status === 'FAIL' && isAt(d).claim === null)
  );
  const follows = isAt(-1);
  ok(
    'a pulse one epoch after the stage passes, and the claim is 150 seconds with the late direction named',
    follows.status === 'PASS' && follows.claim.seconds === 150 && String(follows.claim.cannotSee) === 'late'
  );
  const leads = isAt(1);
  ok('a pulse one epoch before the stage passes, and the claim names the early direction', leads.status === 'PASS' && leads.claim.seconds === 150 && String(leads.claim.cannotSee) === 'early');
  ok('99 nights are UNDERPOWERED', runArms(madeUpPool(4, 99, {}), fast).status === 'UNDERPOWERED');
  ok(
    'the counts of the five sets are those of the text',
    Object.values(SETS)
      .map((x) => x.nights)
      .join() === '89,38,60,25,108'
  );
  const arm = (g) => ({ parts: { all: { enough: true, near: false, nights: 120, ...g } } });
  const decide = (o) => decideControl({ ...right.arms, ...o });
  const off = decide({ asTheyAre: { status: 'FAIL', missed: ['a condition'], short: [], parts: right.arms.asTheyAre.parts } });
  ok('labels as they are that fail B1 fail the control, whatever the other arms do', off.status === 'FAIL' && off.missed.length === 1 && off.claim === null);
  const half = decide({ asTheyAre: { status: 'UNDERPOWERED', missed: [], short: ['second: 99 nights'], parts: right.arms.asTheyAre.parts } });
  ok('labels as they are with 99 nights in one half are UNDERPOWERED', half.status === 'UNDERPOWERED' && half.claim === null);
  for (const [k, d] of [
    ['mustFailLate', 'late'],
    ['mustFailEarly', 'early']
  ]) {
    const near = decide({ [k]: arm({ near: true }) });
    ok(
      `labels 5 epochs ${d} that pass the shift condition fail the control, and it names the direction`,
      near.status === 'FAIL' && near.missed.length === 1 && near.missed[0].includes(`5 epochs ${d}`) && near.claim === null
    );
    ok(`an arm 5 epochs ${d} with too few nights is UNDERPOWERED`, decide({ [k]: arm({ enough: false, nights: 99 }) }).status === 'UNDERPOWERED');
  }
  for (const [k, d] of [
    ['claimLate', 'late'],
    ['claimEarly', 'early']
  ]) {
    const near = decide({ [k]: arm({ near: true }) });
    ok(`labels 3 epochs ${d} that pass change the claim and not the status`, near.status === 'PASS' && near.claim.seconds === 150 && String(near.claim.cannotSee) === d);
    ok(`an arm 3 epochs ${d} with too few nights makes no claim of 90 seconds`, decide({ [k]: arm({ enough: false, nights: 99 }) }).claim.seconds === 150);
  }
  ok('labels move late and early, and an epoch with no source has no label', String(moveLabels([0, 1, 2, 3, 0], 3)) === '-1,-1,-1,0,1' && String(moveLabels([0, 1, 2, 3, 0], -3)) === '3,0,-1,-1,-1');

  /* the readers */
  ok('the UCD codes give the four classes, and 6 and 7 have no label', String(ucdLabels('0\r\n1\n2\n3\n4\n5\n6\n7\n')) === '0,3,1,1,2,2,-1,-1');
  const capText = (rows, head = 'Sleep Stage\tPosition\tTime [hh:mm:ss]\tEvent\tDuration[s]\tLocation') => ['a line before the table', head, ...rows.map((r) => r.join('\t'))].join('\n');
  const cap = capLabels(
    capText([
      ['W', 'x', '23:59:10', 'SLEEP-S0', '30', 'a'],
      ['S1', 'x', '23:59:40', 'SLEEP-S1', '60', 'a'],
      ['S2', 'x', '23:59:50', 'MCAP-A1', '7', 'a'],
      ['S4', 'x', '00:01:10', 'SLEEP-S4', '30', 'a'],
      ['REM', 'x', '00:01:40', 'SLEEP-REM', '', 'a'],
      ['MT', 'x', '00:02:10', 'SLEEP-MT', '30', 'a']
    ]),
    86400 - 60,
    240
  );
  ok('CAP rows go by clock time past midnight, on their own grid, and a gap and a row with no length have no label', cap.gridSec === 10 && String(cap.labels) === '0,1,1,-1,2,-1,-1');
  ok('CAP columns are found by name', String(capLabels(capText([['S3', '22:00:00', 'SLEEP-S3', '30']], 'Sleep Stage\tTime [hh:mm:ss]\tEvent\tDuration[s]'), 79200, 60).labels) === '2,-1');
  ok(
    'CAP rows on two grids are refused',
    /one grid/.test(
      capLabels(
        capText([
          ['W', 'x', '22:00:00', 'SLEEP-S0', '30'],
          ['W', 'x', '22:00:31', 'SLEEP-S0', '30']
        ]),
        79200,
        90
      ).why
    )
  );
  ok('a CAP text with no stage row is refused', /no stage row/.test(capLabels('nothing', 0, 90).why));
  const flat = { labels: new Array(300).fill(1), pulse: new Array(300 * E).fill(60) };
  ok(
    'a label list 2 epochs longer than the pulse stays in, and 3 epochs is out',
    !admitNight({ ...flat, labels: new Array(302).fill(1) }).why && /same length/.test(admitNight({ ...flat, labels: new Array(303).fill(1) }).why)
  );
  ok('a pulse 3 epochs longer than the label list is out', /same length/.test(admitNight({ ...flat, labels: new Array(297).fill(1) }).why));
  ok('a night with fewer than 240 labels is out', /fewer than 240/.test(admitNight({ ...flat, labels: flat.labels.map((v, i) => (i < 239 ? v : -1)) }).why));

  /* the same night two times */
  const [a, b] = madeUpPool(5, 2, { T: 500 }).map((x) => x.pulse);
  ok('one night cut 4 epochs later is the same night, to both sides', sameNight(a, a.slice(4)) && sameNight(a.slice(4), a));
  ok('two nights are not the same night', !sameNight(a, b));
  ok('two nights with few epochs in common are not called the same', !sameNight(a.slice(0, 200), a.slice(0, 200)));

  const root = mkdtempSync(join(tmpdir(), 'psga-control-'));
  try {
    /* a whole run from files */
    const T = 900;
    const pool = madeUpPool(6, 125, { T });
    const at = (k) => {
      mkdirSync(join(root, k));
      return join(root, k);
    };
    const lists = at('lists');
    const prepare = (k, nights) => {
      const dir = at(k);
      const lines = [];
      const put = (f, bytes) => {
        writeFileSync(join(dir, f), bytes);
        lines.push(`${sha256(bytes)}  ${f}`);
      };
      for (const [i, x] of nights.entries()) {
        const id = `${k}-secretname${i}`;
        put(`${id}.json`, Buffer.from(JSON.stringify({ id, n: T, labels: Array.from(x.labels) })));
        if (x.pulse) put(`${id}.pulse.f64`, Buffer.from(Float64Array.from(seconds(x.pulse)).buffer));
      }
      lines.push(`${'0'.repeat(64)}  ${k}-secretname0.ecg.f32`);
      const list = join(lists, `prepared-${k}.sha256`);
      writeFileSync(list, `${lines.join('\n')}\n`);
      return { set: { kind: 'prepared', nights: nights.length, list: sha256(readFileSync(list)) }, dir, list };
    };
    const one = prepare('isleeps', pool.slice(0, 60));
    const two = prepare('isleeps2', [...pool.slice(60, 110), pool[7], { labels: pool[0].labels }]);
    const ucd = at('ucddb');
    const UCD_OF = ['0', '2', '4', '1'];
    for (const [i, x] of pool.slice(110, 118).entries()) {
      writeEdf(
        join(ucd, `ucddb00${i}.rec`),
        [
          { label: 'SpO2', data: seconds(x.pulse).map(() => 96) },
          { label: 'Pulse', fs: 8, dmax: 50, data: seconds(x.pulse) }
        ],
        '22.00.00'
      );
      writeFileSync(join(ucd, `ucddb00${i}_stage.txt`), Array.from(x.labels, (v) => (v < 0 ? '7' : UCD_OF[v])).join('\r\n'));
    }
    const capDir = at('capslpdb');
    const CAP_OF = ['W', 'S2', 'S3', 'R'];
    const hms = (s) => [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60].map((v) => String(v).padStart(2, '0')).join(':');
    for (const [i, x] of pool.slice(118, 125).entries()) {
      /* The signals start 10 s before the first row. One recording has an ECG and one has a rate named HR only. */
      const label = i === 5 ? 'ECG1-ECG2' : i === 6 ? 'HR' : i === 4 ? 'PR' : 'Pulse';
      const p = seconds(x.pulse);
      writeEdf(join(capDir, `n${i}.edf`), [{ label, data: [...new Array(10).fill(p[0]), ...p] }], '22.00.00');
      writeFileSync(join(capDir, `n${i}.txt`), capText(Array.from(x.labels, (v, t) => [v < 0 ? 'MT' : CAP_OF[v], 'x', hms(79210 + t * E), 'SLEEP-S', '30', 'a'])));
    }
    const U = { kind: 'ucddb', nights: 8 };
    const C = { kind: 'capslpdb', nights: 7 };
    const all = () => ({ isleeps: openSet(one.set, one.dir, one.list), isleeps2: openSet(two.set, two.dir, two.list), ucddb: openSet(U, ucd), capslpdb: openSet(C, capDir) });
    const r = readControl(all(), fast);
    ok('a run from files of the three formats passes', r.status === 'PASS' && r.found === 127);
    ok(
      'each set gives its night count and a curve with its best shift at zero',
      Object.values(r.sets).every((s) => s.curve.length === 2 * RULE.MAX_SHIFT + 1 && s.bestShift === 0) && !r.awayFromZero.length
    );
    ok('a repeated night of the second release counts one time', r.sets.isleeps2.out['a night that is already in the pool'] === 1 && r.sets.isleeps.admitted + r.sets.isleeps2.admitted === 110);
    ok('a night with no pulse file is out by name of the reason', r.sets.isleeps2.out['no pulse channel'] === 1);
    ok('UCD samples past the declared digital range stay', r.sets.ucddb.admitted === 8 && r.sets.ucddb.withCurve === 8);
    ok('CAP takes Pulse and PR, and never an ECG or a rate named HR', r.sets.capslpdb.admitted === 5 && r.sets.capslpdb.out['no pulse channel'] === 2);
    const c0 = capNight(capDir, 'n0');
    ok('the pulse of a CAP night starts at its first stage row', c0.pulse.length === T * E && c0.pulse[E - 1] !== c0.pulse[E] && c0.labels.length === T);
    const odd = at('odd');
    writeFileSync(join(odd, 'a.json'), JSON.stringify({ id: 'a', n: 2, labels: [0, 1] }));
    writeFileSync(join(odd, 'b.json'), JSON.stringify({ id: 'a', n: 2, labels: [0, 1] }));
    writeFileSync(join(odd, 'c.json'), JSON.stringify({ id: 'c', n: 3, labels: [0, 1] }));
    writeFileSync(join(odd, 'a.pulse.f64'), Buffer.from(Float64Array.from([29, 30, 200, 201, Number.NaN]).buffer));
    ok('a prepared pulse outside 30 to 200 is absent', String(preparedNight(odd, 'a').pulse) === ',30,200,,');
    ok('a label file for another night, or with another count of labels, is refused', /agree/.test(preparedNight(odd, 'b').why) && /agree/.test(preparedNight(odd, 'c').why));
    ok('the result holds no name of a night', !/secretname|ucddb00|"n\d"/.test(JSON.stringify(r)));
    const small = readControl({ x: { loads: pool.slice(0, 4).map((x) => () => ({ labels: x.labels, pulse: seconds(x.pulse) })) } }, fast);
    ok('a set with fewer than 5 nights gives a count and no curve', small.sets.x.withCurve === 4 && small.sets.x.curve === null);
    const late2 = readControl({ x: { loads: pool.slice(0, 40).map((x) => () => ({ labels: moveLabels(x.labels, 2), pulse: seconds(x.pulse) })) } }, fast);
    ok('a set with its best shift away from zero is named', late2.awayFromZero.length === 1 && late2.awayFromZero[0] === 'x: best shift 2');
    const thrown = readControl({ ...all(), x: { loads: [() => readFileSync(join(root, 'secretname'))] } }, fast);
    ok(
      'a file that the tool cannot read stops the run before gate B1, and its path does not show',
      thrown.arms === null &&
        thrown.wrong[0] === '1 nights have a file that the tool cannot read (ENOENT)' &&
        verdictObject(thrown, { commit: null, commitReason: 'selftest', at: '2026-12-27T00:00:00Z' }).status === 'UNKNOWN'
    );
    ok(
      'a run that a file fault stops shows no set, no curve and no figure',
      Object.keys(thrown).sort().join() === 'arms,found,sets,wrong' && thrown.found === 0 && !Object.keys(thrown.sets).length && !/curve|bestShift|admitted/.test(JSON.stringify(thrown))
    );
    const whole = readFileSync(join(ucd, 'ucddb000.rec'));
    const cut = (to) => {
      writeFileSync(join(odd, 'cut.rec'), whole.subarray(0, to));
      return readControl({ x: { loads: [() => ucdNight(odd, 'cut')] } }, fast);
    };
    ok(
      'a recording that ends early, in its data or in its header, stops the run',
      [whole.length - 1, 500, 100].every((to) => /^1 nights/.test(cut(to).wrong[0]))
    );
    const threeLate = readControl({ x: { loads: madeUpPool(8, 110, {}).map((x) => () => ({ labels: moveLabels(x.labels, 3), pulse: seconds(x.pulse) })) } });
    ok('labels 3 epochs late fail through the whole run, with the draws of the rule', threeLate.status === 'FAIL' && threeLate.draws === RULE.DRAWS && threeLate.arms.asTheyAre.parts.all.enough);
    writeEdf(join(odd, 'q.edf'), [{ label: 'Pulse', data: seconds(pool[0].pulse) }], 'unknown');
    writeFileSync(join(odd, 'q.txt'), capText([['W', 'x', '22:00:00', 'SLEEP-S0', '30', 'a']]));
    ok('a CAP header with no clock time puts the night out', /no clock time/.test(capNight(odd, 'q').why));
    ok('a folder that is not there is refused, and its path does not show', openSet(one.set, join(root, 'secretname'), one.list).why === 'a folder or a file that the tool cannot read (ENOENT)');
    const noScore = at('noscore');
    for (const f of ['ucddb001.rec', 'ucddb002.rec', 'ucddb002_stage.txt']) writeFileSync(join(noScore, f), '');
    for (const f of ['n1.edf', 'n2.edf', 'n2.txt']) writeFileSync(join(noScore, f), '');
    ok(
      'a recording with no scoring file refuses the folder, with the count',
      ['ucddb', 'capslpdb'].every((kind) => openSet({ kind, nights: 2 }, noScore).why === '1 recordings have no scoring file')
    );

    /* folders that are not as the text says */
    const stop = { ...all(), ucddb: openSet({ ...U, nights: 9 }, ucd) };
    let opened = 0;
    stop.isleeps.loads = [() => opened++];
    const s = readControl(stop, fast);
    ok('a wrong count of nights stops the run before a night is read', /^ucddb: the folder holds 8/.test(s.wrong[0]) && opened === 0 && s.arms === null);
    ok('another hash list is refused', /hash list/.test(openSet({ ...one.set, list: 'x' }, one.dir, one.list).why));
    writeFileSync(join(two.dir, 'extra.pulse.f64'), '');
    ok('a pulse file that the list does not name is refused', /files of the list/.test(openSet(two.set, two.dir, two.list).why));
    const f = join(one.dir, 'isleeps-secretname3.pulse.f64');
    const bytes = readFileSync(f);
    bytes[100] ^= 1;
    writeFileSync(f, bytes);
    ok('one changed byte of a prepared file is refused', /not the one that the fit used/.test(openSet(one.set, one.dir, one.list).why));

    /* the lock */
    const lock = at('lock');
    for (const d of ['pre-statements', 'tools']) mkdirSync(join(lock, d));
    for (const g of NAMED) writeFileSync(join(lock, g), basename(g));
    const pass = () => ({ verdict: { status: 'PASS' }, rows: [] });
    ok('with no text the tool refuses', /absent/.test(lockRefusal(lock, pass)));
    const lines = [...NAMED.map((g) => sha256(basename(g))), ...Object.values(SETS).flatMap((x) => (x.list ? [x.list] : []))];
    const each = lines.map((l) => {
      writeFileSync(join(lock, PRE), lines.filter((x) => x !== l).join('\n'));
      return lockRefusal(lock, pass);
    });
    ok('each named file and each hash list is in the lock', each.length === 10 && each.every((w) => /does not name/.test(w)));
    writeFileSync(join(lock, PRE), lines.join('\n'));
    ok('a text with all names and a good stamp opens the run', lockRefusal(lock, pass) === null);
    ok('a stamp for other bytes locks the run', /other bytes/.test(lockRefusal(lock, () => ({ verdict: { status: 'FAIL' }, rows: [{ why: ['other bytes'] }] }))));

    const stamp = { commit: null, commitReason: 'selftest', at: '2026-12-27T00:00:00Z' };
    const v = verdictObject(r, stamp);
    ok(
      'the verdict counts the nights with a curve, and the others are excluded',
      v.status === 'PASS' && v.result.claimSeconds === 90 && v.population.checked === r.arms.asTheyAre.parts.all.nights && v.population.checked + v.population.excluded === 127
    );
    ok('a folder that is not as the text says gives UNKNOWN, and no condition was examined', verdictObject(s, stamp).status === 'UNKNOWN' && verdictObject(s, stamp).result.missed === null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  ok('the command needs each folder', parseArgs(['--ucddb', 'x']).error !== undefined && parseArgs(['--sets', 'x']).error !== undefined);
  console.log(`${bad ? 'FAIL' : 'PASS'} ${n - bad} of ${n} legs`);
  return bad ? 1 : 0;
}

/* ── command line ────────────────────────────────────────────────────────────────────────── */

export function verdictSample() {
  const nights = madeUpPool(1, 120, {});
  return verdictObject(
    { found: 120, wrong: [], ...runArms(nights, { draws: 50 }) },
    { commit: null, commitReason: '--verdict-sample: made-up nights, no code identity claimed', at: '2026-12-27T00:00:00Z' }
  );
}

export function parseArgs(argv) {
  const folders = [...Object.keys(SETS), 'lists'];
  const o = {};
  const rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    const k = a.replace(/^--/, '');
    if (a === '--selftest' || a === '--verdict-sample' || a === '--measure') o[k] = true;
    else if (a.startsWith('--') && folders.includes(k) && rest.length && !rest[0].startsWith('--')) o[k] = rest.shift();
    else return { error: `unread argument: ${a}` };
  }
  const absent = folders.filter((k) => !o[k]);
  if (!o.selftest && !o.measure && !o['verdict-sample'] && absent.length) return { error: `the run needs ${absent.map((k) => `--${k} <dir>`).join(' ')}` };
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
    console.log(JSON.stringify(measureControl(), null, 1));
    return 0;
  }
  const locked = lockRefusal();
  if (locked) {
    console.error(`REFUSED: ${locked}. The tool opened no file of a set.`);
    return 2;
  }
  const r = readControl(Object.fromEntries(Object.entries(SETS).map(([k, s]) => [k, openSet(s, o[k], s.list && join(o.lists, `prepared-${k}.sha256`))])));
  const verdict = verdictObject(r);
  console.log(JSON.stringify({ ...r, verdict }, null, 1));
  return exitFor(verdict.status);
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
