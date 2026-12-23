#!/usr/bin/env node
/*
 * tools/oracle-ecg-model.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * HOLDS ECGDEX AND PULSEDEX AGAINST AN ECG WHOSE BEATS AND RHYTHM ARE KNOWN BY CONSTRUCTION
 *
 * A recorded ECG has an annotator. A modelled ECG has the truth: the model places each beat, and the
 * caller sets the mean rate, the spread, the LF/HF ratio and the breathing frequency. This tool makes
 * such records from the published equations, gives them to the two nodes, and compares every figure
 * with the value that went in (PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md, row 5).
 *
 * ── THE MODEL ───────────────────────────────────────────────────────────────────────────────────
 * McSharry, Clifford, Tarassenko & Smith 2003 (IEEE Trans Biomed Eng 50:289, doi:10.1109/TBME.2003.808805),
 * read from the authors' own account of the software (McSharry & Clifford 2004, arXiv physics/0406017):
 *   · the spectrum of the RR series is two Gaussians, at the LF and the HF frequency, and their powers have
 *     the set ratio. The phases are random. The series then gets the set mean and spread;
 *   · the angular velocity is 2π over the current RR interval, so one turn of the cycle is one beat;
 *   · z falls back to a baseline that moves with breathing, and P, Q, R, S and T each push it at their angle.
 * On the limit cycle the x and y equations only turn the angle, so the code integrates the angle directly
 * and z with a fourth-order Runge–Kutta step. No line comes from the authors' program, and no run of this
 * tool says anything about that program.
 *
 * ── THE RULE, SET BEFORE THE RUN ────────────────────────────────────────────────────────────────
 * LIMITS below. They were set after a prototype on seeds 7 to 9 and before the first run of GRID, which
 * holds other seeds and other settings. The run never changes them.
 *   · every beat found, none added, and each within BEAT_MS of the modelled beat after one fixed offset;
 *   · mean RR, SDNN and RMSSD against the same statistic of the modelled beats;
 *   · LF/HF against a direct periodogram of the modelled beats, on the same 5-minute windows;
 *   · over the whole grid, the median of LF/HF over the SET ratio: the only figure that asks the model
 *     and not a second computation;
 *   · breathing rate against the set HF frequency.
 *
 * ── WHAT IT DOES NOT DECIDE ─────────────────────────────────────────────────────────────────────
 * How far ONE 5-minute window strays from the set ratio. The run prints that spread and judges nothing on it.
 *
 * The model is clean: no muscle noise, no lead-off, no ectopy. A pass is a floor for the arithmetic and
 * says nothing about a worn strap. `ecg-physionet-differential.mjs` reads recorded ECG.
 *
 *   node tools/oracle-ecg-model.mjs [--json] [--modules <repo root>]
 *   node tools/oracle-ecg-model.mjs --selftest | --verdict-sample
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/oracle-ecg-model.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DexBuild = createRequire(import.meta.url)('./build-core.js');

const FS = 130; // Hz — the rate of the chest strap
const SPAN_SEC = 6000; // 100 min, above the 90 min where ECGDex publishes a median over windows
const WINDOW_SEC = 300;
const BEAT_MS = 25;
/* The median shift of the found beats. The R peak of the model is at angle zero, so a correct detector moves it by
   the filter delay only. `matchBeats` removes this shift before it pairs, so no other figure sees it. The limit is
   the tolerance of one beat. A shift above half an interval pairs with the next beat, so this limit cannot see it. */
const OFFSET_MS = BEAT_MS;
const MIN_RECORDS = 6;
const LIMITS = { meanRR: 0.1, sdnn: 2, rmssd: 2, lfhf: 5, resp: 1 }; // percent, and breaths/min for resp
const POOLED_RATIO_PCT = 10;

/* Each mean RR meets each breathing frequency once, and each ratio comes three times. */
const GRID = [0.8, 1.0, 1.2, 0.9].flatMap((mean, i) => [0.2, 0.25, 0.3].map((breathHz, j) => ({ mean, breathHz, ratio: [0.5, 1, 2, 4][(i + j) % 4], spread: 0.04, seed: 100 + 3 * i + j })));

/* ── the model ───────────────────────────────────────────────────────────────────────────────── */

const LF_HZ = 0.1;
const BAND_SD_HZ = 0.01;
const BASELINE = 0.005; // model units; a choice of this tool, so that breathing moves the trace a little
const TAU = 2 * Math.PI;

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The RR interval (s) as a function of time: a sum of cosines whose powers follow the two Gaussians. */
export function rrSeries({ mean, spread, ratio, breathHz, seed }, spanSec) {
  const rnd = random(seed),
    lines = [],
    bump = (f, at) => Math.exp(-((f - at) ** 2) / (2 * BAND_SD_HZ ** 2));
  for (let k = 1; k / spanSec < 0.5; k++) {
    const f = k / spanSec,
      power = (ratio * bump(f, LF_HZ) + bump(f, breathHz)) / (1 + ratio),
      phase = TAU * rnd();
    if (power > 1e-9) lines.push([TAU * f, Math.sqrt(2 * power), phase]);
  }
  const gain = spread / Math.sqrt(lines.reduce((s, l) => s + (l[1] * l[1]) / 2, 0));
  return (t) => mean + gain * lines.reduce((s, [w, a, p]) => s + a * Math.cos(w * t + p), 0);
}

/** The modelled record: µV samples at FS, and the second at which each R wave turns through angle zero. */
export function modelEcg(setting, spanSec = SPAN_SEC) {
  const rr = rrSeries(setting, spanSec),
    beats = [0];
  while (beats[beats.length - 1] < spanSec + 2) beats.push(beats[beats.length - 1] + rr(beats[beats.length - 1]));
  // Table 1 of the paper: angle, size and width of P, Q, R, S and T, with the rate factor h on angle and width.
  const h = Math.sqrt(1 / setting.mean),
    waves = [
      [(-Math.PI / 3) * Math.sqrt(h), 1.2, 0.25 * h],
      [(-Math.PI / 12) * h, -5, 0.1 * h],
      [0, 30, 0.1 * h],
      [(Math.PI / 12) * h, -7.5, 0.1 * h],
      [Math.PI / 2, 0.75, 0.4 * h]
    ];
  let beat = 0;
  const push = (t) => {
    while (t >= beats[beat + 1]) beat++;
    const angle = (TAU * (t - beats[beat])) / (beats[beat + 1] - beats[beat]);
    let d = BASELINE * Math.sin(TAU * setting.breathHz * t);
    for (const [at, size, width] of waves) {
      const off = angle - at - TAU * Math.round((angle - at) / TAU);
      d -= size * off * Math.exp(-(off * off) / (2 * width * width));
    }
    return d;
  };
  const n = Math.floor(spanSec * FS),
    sub = 8, // steps per sample, so the step is about 1 ms
    dt = 1 / (FS * sub),
    raw = new Float64Array(n);
  let z = 0,
    here = push(0);
  for (let i = 0; i < n; i++) {
    raw[i] = z;
    for (let j = 0; j < sub; j++) {
      const t = (i * sub + j) * dt,
        mid = push(t + dt / 2),
        next = push(t + dt),
        k1 = here - z,
        k2 = mid - (z + (dt / 2) * k1),
        k3 = mid - (z + (dt / 2) * k2),
        k4 = next - (z + dt * k3);
      z += (dt / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
      here = next;
    }
  }
  let lo = Infinity,
    hi = -Infinity;
  for (const v of raw) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  // The trace runs from −0.4 mV to 1.2 mV.
  return { uv: Int16Array.from(raw, (v) => Math.round((1600 * (v - lo)) / (hi - lo) - 400)), beats: beats.filter((b) => b < spanSec) };
}

/* ── the reference ───────────────────────────────────────────────────────────────────────────── */

const median = (x) => {
  const s = [...x].sort((a, b) => a - b),
    m = s.length >> 1;
  return !s.length ? null : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (v, d) => (v === null ? null : +v.toFixed(d));

function bandPower(x, t, lo, hi) {
  const m = x.reduce((p, c) => p + c, 0) / x.length,
    step = 0.0005;
  let sum = 0;
  for (let f = lo + step / 2; f < hi; f += step) {
    let a = 0,
      b = 0;
    for (let i = 0; i < x.length; i++) {
      a += (x[i] - m) * Math.cos(TAU * f * t[i]);
      b += (x[i] - m) * Math.sin(TAU * f * t[i]);
    }
    sum += a * a + b * b;
  }
  return sum;
}

/** The figures of a beat list (s): mean RR, SDNN and RMSSD in ms, and the median LF/HF over whole windows. */
export function referenceOf(beats, spanSec = SPAN_SEC) {
  const x = beats.slice(1).map((b, i) => 1000 * (b - beats[i])),
    mean = x.reduce((p, c) => p + c, 0) / x.length,
    ratios = [];
  for (let at = 0; at + WINDOW_SEC <= spanSec; at += WINDOW_SEC) {
    const pick = x.map((_, i) => i).filter((i) => beats[i] >= at && beats[i] < at + WINDOW_SEC),
      v = pick.map((i) => x[i]),
      t = pick.map((i) => beats[i]);
    ratios.push(bandPower(v, t, 0.04, 0.15) / bandPower(v, t, 0.15, 0.4));
  }
  return {
    meanRR: mean,
    sdnn: Math.sqrt(x.reduce((p, c) => p + (c - mean) ** 2, 0) / (x.length - 1)),
    rmssd: Math.sqrt(x.slice(1).reduce((p, c, i) => p + (c - x[i]) ** 2, 0) / (x.length - 1)),
    lfhf: median(ratios),
    windows: ratios
  };
}

/** Pairs two beat lists after their median offset. A beat at the edge of the record is not judged. */
export function matchBeats(truth, found, spanSec = SPAN_SEC) {
  const near = (list, t) => {
      let lo = 0,
        hi = list.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (list[m] <= t) lo = m;
        else hi = m;
      }
      return Math.abs(list[lo] - t) <= Math.abs(list[hi] - t) ? list[lo] : list[hi];
    },
    inside = (t) => t > 3 && t < spanSec - 3;
  if (found.length < 2) return { offsetMs: null, missed: truth.filter(inside).length, added: 0 };
  const offset = median(truth.filter(inside).map((t) => near(found, t) - t)),
    far = (list) => (t) => Math.abs(near(list, t) - t) * 1000 > BEAT_MS,
    moved = found.map((t) => t - offset);
  return { offsetMs: 1000 * offset, missed: truth.filter(inside).filter(far(moved)).length, added: moved.filter(inside).filter(far(truth)).length };
}

/* ── the nodes ───────────────────────────────────────────────────────────────────────────────── */

export function loadNodes(root = ROOT) {
  const box = { console, setTimeout, clearTimeout, __DEX_NAMESPACED__: true };
  box.window = box;
  box.self = box;
  box.globalThis = box;
  const ctx = vm.createContext(box);
  for (const f of ['clock.js', 'kernel-constants.js', 'clock-seam.js', 'pulsedex-dsp.js', 'ecgdex-dsp.js'])
    vm.runInContext(DexBuild.classicify(readFileSync(join(root, f), 'utf8')), ctx, { filename: f });
  return {
    ecg: (uv, spanSec) => {
      const r = ctx.ECGDSP.analyze({ int16: uv, fs: FS, t0Ms: 0, durSec: spanSec, gaps: [] });
      return { beats: Array.from(r.timesSec), meanRR: r.meanRR, sdnn: r.sdnn, rmssd: r.rmssd, lfhf: r.lfhf, resp: r.respRate, basis: r.specBasis };
    },
    pulse: (ms) => {
      const r = ctx.PulseDex._bare.pdComputeResult(ms);
      return { meanRR: r.meanRR, sdnn: r.sdnn, rmssd: r.rmssd, lfhf: r.lfhf, basis: r.specBasis };
    }
  };
}

/* ── the comparison ──────────────────────────────────────────────────────────────────────────── */

const has = (v) => typeof v === 'number' && Number.isFinite(v);

/** One record: every figure of the two nodes beside the value it must hold. */
export function compareRecord(setting, nodes, spanSec = SPAN_SEC, m = modelEcg(setting, spanSec), truth = referenceOf(m.beats, spanSec)) {
  const ref = { ...truth, resp: 60 * setting.breathHz },
    got = { ECGDex: nodes.ecg(m.uv, spanSec), PulseDex: nodes.pulse(m.beats.slice(1).map((b, i) => 1000 * (b - m.beats[i]))) },
    rows = [];
  for (const node of ['ECGDex', 'PulseDex'])
    for (const key of ['meanRR', 'sdnn', 'rmssd', 'lfhf', ...(node === 'ECGDex' ? ['resp'] : [])]) {
      const v = got[node][key],
        off = !has(v) ? null : key === 'resp' ? v - ref.resp : (100 * (v - ref[key])) / ref[key];
      rows.push({ node, key, off, ok: off !== null && Math.abs(off) <= LIMITS[key] });
    }
  const beats = matchBeats(m.beats, got.ECGDex.beats, spanSec);
  return {
    setting,
    rows,
    beats,
    modelled: m.beats.length,
    windowOverSet: truth.windows.map((v) => v / setting.ratio),
    overSet: { ECGDex: has(got.ECGDex.lfhf) ? got.ECGDex.lfhf / setting.ratio : null, PulseDex: has(got.PulseDex.lfhf) ? got.PulseDex.lfhf / setting.ratio : null }
  };
}

export function judge(records, { evidence = [TOOL], at = undefined } = {}) {
  const wrong = [],
    figures = {};
  for (const r of records)
    for (const x of r.rows) {
      const k = `${x.node} ${x.key}`;
      if (!figures[k]) figures[k] = { unit: x.key === 'resp' ? 'breaths/min' : '%', limit: LIMITS[x.key], outside: 0, offs: [] };
      if (!x.ok) figures[k].outside++;
      if (x.off !== null) figures[k].offs.push(x.off);
    }
  for (const [k, f] of Object.entries(figures)) {
    f.median = round(median(f.offs), 2);
    f.worst = f.offs.length
      ? round(
          f.offs.reduce((p, c) => (Math.abs(c) > Math.abs(p) ? c : p), 0),
          2
        )
      : null;
    delete f.offs;
    if (f.outside) wrong.push(`${k} on ${f.outside}`);
  }
  const sum = (k) => records.reduce((s, r) => s + r.beats[k], 0),
    beats = { modelled: records.reduce((s, r) => s + r.modelled, 0), missed: sum('missed'), added: sum('added') },
    pooled = {};
  const shifts = records.map((r) => r.beats.offsetMs).filter(has);
  beats.largestOffsetMs = shifts.length
    ? round(
        shifts.reduce((p, c) => (Math.abs(c) > Math.abs(p) ? c : p), 0),
        1
      )
    : null;
  const shifted = shifts.filter((v) => Math.abs(v) > OFFSET_MS).length;
  if (shifted) wrong.push(`the beat offset on ${shifted}, at most ${beats.largestOffsetMs} ms against ${OFFSET_MS} ms`);
  if (beats.missed) wrong.push(`${beats.missed} beat(s) not found`);
  if (beats.added) wrong.push(`${beats.added} beat(s) added`);
  for (const node of ['ECGDex', 'PulseDex']) {
    const v = median(records.map((r) => r.overSet[node]).filter(has));
    pooled[node] = round(v, 3);
    if (v === null || Math.abs(v - 1) * 100 > POOLED_RATIO_PCT) wrong.push(`${node} LF/HF over the set ratio, pooled, is ${pooled[node]}`);
  }
  const each = records.flatMap((r) => r.windowOverSet).sort((a, b) => a - b),
    share = (q) => round(each[Math.round(q * (each.length - 1))], 2);
  const status = !records.length ? 'NOT_RUN' : wrong.length ? 'FAIL' : records.length < MIN_RECORDS ? 'UNDERPOWERED' : 'PASS';
  return makeVerdict({
    gate: 'oracle-ecg-model',
    status,
    population: { checked: records.length, eligible: records.length, excluded: 0 },
    criterion: { name: 'figures_outside_the_limit_set_before_the_run', threshold: 0, unit: 'figures', direction: 'lte' },
    result: records.length ? { figuresOutside: wrong.length, beats, figures, lfhfOverSetRatio: pooled, oneWindowOverSetRatio: { windows: each.length, p10: share(0.1), p90: share(0.9) } } : null,
    reason: {
      NOT_RUN: 'no modelled record was made',
      FAIL: `${wrong.length} figure(s) outside the limit over ${records.length} record(s): ${wrong.join(', ')}`,
      UNDERPOWERED: `${records.length} record(s) read, and ${MIN_RECORDS} are the least this tool judges`,
      PASS: null
    }[status],
    evidence,
    tool: TOOL,
    ...(at ? { at } : {})
  });
}

/* ── command line ────────────────────────────────────────────────────────────────────────────── */

/* Two nodes that answer with the truth. A plant then breaks one answer at a time. */
function truthful(setting, m, ref, plant = {}) {
  return {
    ecg: () => ({ beats: m.beats.map((b) => b + 0.012), ...ref, resp: 60 * setting.breathHz, ...plant.ecg }),
    pulse: () => ({ ...ref, ...plant.pulse })
  };
}

function selftest() {
  let n = 0;
  const ok = (c, what) => {
      n++;
      if (!c) throw new Error('selftest: ' + what);
    },
    span = 600,
    set = { mean: 1, breathHz: 0.25, ratio: 2, spread: 0.04, seed: 5 },
    m = modelEcg(set, span),
    ref = referenceOf(m.beats, span),
    rr = rrSeries(set, span);
  ok(Math.abs(ref.meanRR - 1000) < 3, 'the beats hold the set mean');
  ok(Math.abs(ref.sdnn - 40) < 1, 'the beats hold the set spread');
  ok(Math.abs(m.beats[1] - m.beats[0] - rr(0)) < 1e-12, 'the first turn takes the first interval');
  const even = Array.from({ length: span * 4 }, (_, i) => i / 4),
    long = bandPower(even.map(rr), even, 0.04, 0.15) / bandPower(even.map(rr), even, 0.15, 0.4);
  ok(Math.abs(long - 2) < 0.02, 'the whole series holds the set ratio, read ' + long);
  let top = 0;
  for (let i = 0; i < m.uv.length; i++) if (m.uv[i] > m.uv[top]) top = i;
  const nearest = Math.min(...m.beats.map((b) => Math.abs(b - top / FS)));
  ok(m.uv[top] === 1200 && nearest < 0.02, 'the tallest sample is an R wave at its beat');
  ok(Math.min(...m.uv) === -400, 'the trace starts its range at -0.4 mV');
  const [first, again, other] = [5, 5, 6].map((seed) => modelEcg({ ...set, seed }, 60).uv.join());
  ok(first === again, 'one seed gives one record');
  ok(first !== other, 'another seed gives another record');

  const drop = m.beats.filter((_, i) => i !== 100),
    add = [...m.beats, m.beats[200] + 0.4].sort((a, b) => a - b),
    late = m.beats.map((b, i) => (i === 300 ? b + 0.04 : b));
  ok(JSON.stringify(matchBeats(m.beats, m.beats, span)) === '{"offsetMs":0,"missed":0,"added":0}', 'a list matches itself');
  ok(matchBeats(m.beats, drop, span).missed === 1 && matchBeats(m.beats, drop, span).added === 0, 'a dropped beat is missed');
  ok(matchBeats(m.beats, add, span).added === 1 && matchBeats(m.beats, add, span).missed === 0, 'an extra beat is added');
  ok(matchBeats(m.beats, late, span).missed === 1 && matchBeats(m.beats, late, span).added === 1, 'a beat 40 ms late is not that beat');
  ok(matchBeats(m.beats, [], span).missed > 500, 'a detector with no beat misses them all');

  const six = (plant) => Array.from({ length: MIN_RECORDS }, () => compareRecord(set, truthful(set, m, ref, plant), span, m, ref)),
    good = judge(six());
  // The set ratio is asked of many records. One short record repeats its own chance, so the plant sets it aside.
  const level = (rs) => rs.map((r) => ({ ...r, overSet: { ECGDex: 1, PulseDex: 1 } }));
  ok(good.result.lfhfOverSetRatio.ECGDex === +(ref.lfhf / 2).toFixed(3), 'the pooled ratio is the figure over the set ratio');
  ok(judge(level(six())).status === 'PASS', 'truthful nodes pass');
  ok(good.result.oneWindowOverSetRatio.windows === 2 * MIN_RECORDS, 'ten minutes hold two windows');
  ok(judge(level(six()).slice(0, MIN_RECORDS - 1)).status === 'UNDERPOWERED', 'five records do not decide');
  ok(judge([]).status === 'NOT_RUN' && judge([]).result === null, 'no record gives no verdict');
  for (const [key, node] of [
    ['meanRR', 'ecg'],
    ['sdnn', 'ecg'],
    ['rmssd', 'pulse'],
    ['lfhf', 'ecg'],
    ['lfhf', 'pulse']
  ]) {
    const v = judge(level(six({ [node]: { [key]: ref[key] * 1.06 } })));
    ok(v.status === 'FAIL' && v.reason.includes(`${node === 'ecg' ? 'ECGDex' : 'PulseDex'} ${key} on 6`), `a ${key} that is 6 % high fails on ${node}`);
  }
  ok(judge(level(six({ ecg: { resp: 17 } }))).reason.includes('ECGDex resp on 6'), 'a breathing rate 2 too high fails');
  ok(judge(level(six({ ecg: { lfhf: null } }))).reason.includes('ECGDex lfhf on 6'), 'a refused figure is not a pass');
  ok(judge(level(six({ ecg: { beats: drop } }))).reason.includes('6 beat(s) not found'), 'a lost beat fails');
  const shiftedBy = (sec) => judge(level(six({ ecg: { beats: m.beats.map((b) => b + sec) } })));
  ok(shiftedBy(0.3).status === 'FAIL' && shiftedBy(0.3).reason.includes('the beat offset on 6, at most 300 ms') && shiftedBy(0.3).result.beats.missed === 0, 'beats that are all 300 ms late fail');
  ok(shiftedBy(-0.03).status === 'FAIL' && shiftedBy(-0.03).result.beats.largestOffsetMs === -30, 'an early shift keeps its sign and fails');
  ok(shiftedBy(0.02).status === 'PASS' && shiftedBy(0.02).result.beats.largestOffsetMs === 20, 'a shift of 20 ms passes, and the verdict prints it');
  const off = level(six()).map((r) => ({ ...r, overSet: { ECGDex: 0.85, PulseDex: 1 } }));
  ok(judge(off).reason.includes('ECGDex LF/HF over the set ratio, pooled, is 0.85'), 'a pooled ratio 15 % low fails');

  const real = compareRecord(set, loadNodes(), span, m, ref);
  ok(real.beats.missed === 0 && real.beats.added === 0, 'ECGDex finds every modelled beat');
  ok(
    real.rows.filter((r) => ['meanRR', 'sdnn', 'rmssd'].includes(r.key)).every((r) => r.ok),
    'both nodes hold the time-domain figures'
  );
  console.log(`oracle-ecg-model selftest: ${n} assertions passed`);
}

function main(argv) {
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--verdict-sample', '--json'], valued: ['--modules'] });
  if (argv.includes('--selftest')) {
    selftest();
    return 0;
  }
  if (argv.includes('--verdict-sample')) {
    const set = GRID[0],
      m = modelEcg(set, 600),
      ref = referenceOf(m.beats, 600);
    console.log(JSON.stringify(judge([compareRecord(set, truthful(set, m, ref), 600, m, ref)])));
    return 0;
  }
  const nodes = loadNodes(argv.includes('--modules') ? argv[argv.indexOf('--modules') + 1] : ROOT),
    records = GRID.map((s) => compareRecord(s, nodes)),
    verdict = judge(records, { evidence: [TOOL, ...GRID.map((s) => `modelled record, seed ${s.seed}`)] });
  if (argv.includes('--json')) console.log(JSON.stringify(verdict));
  else {
    const r = verdict.result;
    console.log(`beats: ${r.beats.modelled} modelled, ${r.beats.missed} not found, ${r.beats.added} added`);
    for (const [k, f] of Object.entries(r.figures)) console.log(`${k.padEnd(16)} median ${f.median} ${f.unit}, worst ${f.worst}, limit ${f.limit}, outside on ${f.outside} of ${records.length}`);
    for (const [k, v] of Object.entries(r.lfhfOverSetRatio)) console.log(`${k.padEnd(16)} LF/HF over the set ratio, median of the grid: ${v}`);
    const w = r.oneWindowOverSetRatio;
    console.log(`one 5-minute window of the modelled beats over the set ratio: ${w.p10} to ${w.p90} (10 % to 90 % of ${w.windows} windows), not judged`);
    printVerdict(verdict);
  }
  return verdict.status === 'PASS' ? 0 : 1;
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
