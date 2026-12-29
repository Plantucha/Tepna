#!/usr/bin/env node
/*
 * tools/combinator.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * THE COMBINATOR: raw signals of one night in, one table of quantities with σ out.
 * Brief: briefs/COMBINATOR-2026-11-14-BRIEF.md, phases 1 and 2, and the variability and PAT of phase 3. The mathematics is in
 * `tools/combinator-core.mjs`; this file reads the raw streams through the shipped DSP engines.
 *
 *   node tools/combinator.mjs --night DIR [--date YYYYMMDD] [--cpap DIR] [--offset SEC]
 *   node tools/combinator.mjs --pool DIR [--from YYYYMMDD] [--to YYYYMMDD] [--cache DIR]
 *   node tools/combinator.mjs --study DIR --cpap DIR [--cache DIR] [--tuning YYYYMMDD]
 *   node tools/combinator.mjs --pat DIR [--date YYYYMMDD]
 *   node tools/combinator.mjs --verdict-sample | --selftest
 *
 * ONE WINDOW is five minutes of the wall clock, the epoch of the signal-quality table. A source gives a
 * value to a window only when it covers 80 % of it. Every other window is null.
 *
 * SOURCES. Heart rate: H10 ECG, Verity PPG, ring raw PPG. The onboard rate of a device is never a source.
 * Breathing rate: CPAP `RespRate`, chest acceleration, the RSA of each beat series, and the ECG amplitude.
 * The RSA of two beat series reads one modulation of one heart, so their errors share a cause: each such
 * pair is DECLARED, and its equation leaves the hat. SpO₂ has one source, so its σ is null, `single-source`.
 *
 * Heart-rate variability: the RMSSD and the SDNN of the same three beat series, as natural logarithms,
 * because their errors grow with the value. Both pulse sensors see the travel time of the pulse vary, and the
 * ECG does not. So the two pulse sources share an error, three sources hold no spare equation, and no σ
 * exists. The tool gives LIMITS in place of σ (`cornerLimits`), and the ECG stays the measured corner.
 *
 * Pulse arrival time (`--pat`): the delay from the H10 R peak to the Verity foot, with each stream on the host
 * clock through its own radio delay floor (`tools/pat-floor-delay.mjs`). One pair of sources gives no spare
 * equation, so no σ. Two LIMITS bracket the error of a window (`patLimits`). The ring carries no device
 * counter, so no floor line places its feet, and it gives no pulse arrival time (`no-device-counter`).
 *
 * THE CPAP CLOCK. This tool holds no offset estimator (CPAP-CLOCK-CONSUMER §6). `--study` takes the lock of
 * `RespAccAnalysis.recoverOffset` per night and the drift line of `fitDrift` over the nights. A night whose
 * lock leaves that line gets no CPAP corner, with the reason `offset-off-drift-line`.
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The one write is the table of a
 * night, into the directory that the caller names with `--cache`. No run writes a tracked file, and no
 * run writes under a checkout by default. So it keeps its reach and calls no wrapper.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { allanPairs, combine, cornerHat, cornerLimits, glsWeights, pairKey, pairLag, plant, poolPairs, seeded, selftestCore, signTestUpper, solveHat } from './combinator-core.mjs';
import { readRunsSidecar } from './trio-fold-validity.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotEntries, snapshotNights } from './corpus-scope-core.mjs';
import { nightUnits } from './pat-floor-delay.mjs';
import { loadDsps } from './pat-host-offset.mjs';

const TOOL = 'tools/combinator.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const V = require('../verdict.js');
/* The date and time of a file name have one reader, which also checks each component. */
const { fileStamp } = require('../clock.js');

export const WIN_MS = 300000;
export const MIN_COVER = 0.8;
/** Nights below this number give no answer to the study question. */
export const MIN_NIGHTS = 12;
/** The tolerance of one night lock against the drift line, in seconds: the rule of `onDriftModel`. */
const LOCK_TOL_S = 5;
const LOCK_MIN_R = 0.4;
/* The epoch of the MotionDex actigraphy. */
const EPOCH_MS = 30000;
const has = (o, k) => Object.hasOwn(o, k);
/** The quantities, the sources of each, and the pairs whose errors share a cause. A quantity with a `corner`
    has no σ: its sources get limits against that corner. */
const RSA = ['ecg-rsa', 'verity-rsa', 'ring-rsa'];
const variability = (stat) => {
  const of = (who) => who + '-' + stat;
  return { unit: 'ln ms', sources: ['ecg', 'verity', 'ring'].map(of), reference: of('ecg'), corner: of('ecg'), declared: [pairKey(of('verity'), of('ring'))] };
};
export const QUANTITIES = {
  heartRate: { unit: 'bpm', sources: ['ecg', 'verity', 'ring'], reference: 'ecg', declared: [] },
  breathingRate: {
    unit: '/min',
    sources: ['cpap', 'chest-acc', 'ecg-rsa', 'ecg-amplitude', 'verity-rsa', 'ring-rsa'],
    reference: 'chest-acc',
    declared: [pairKey(RSA[0], RSA[1]), pairKey(RSA[0], RSA[2]), pairKey(RSA[1], RSA[2])]
  },
  rmssd: variability('rmssd'),
  sdnn: variability('sdnn')
};

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/* ── the shipped engines, in one realm ─────────────────────────────────────────────────────────── */
export function makeRealm() {
  const B = require('./build-core.js');
  const quiet = { log() {}, warn() {}, error() {} };
  const sb = { console: quiet, setTimeout, clearTimeout, TextEncoder, TextDecoder, __DEX_NAMESPACED__: true };
  sb.window = sb.self = sb.globalThis = sb;
  const c = vm.createContext(sb);
  for (const f of ['kernel-constants.js', 'clock.js', 'clock-seam.js', 'crossnight-envelope.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js', 'motiondex-dsp.js', 'resp-acc-analysis.js'])
    vm.runInContext(B.classicify(readFileSync(join(ROOT, f), 'utf8')), c, { filename: f });
  return c;
}

/* ── one window of one beat series. PURE ───────────────────────────────────────────────────────── */

/** The windows that a stream touches: the first index and the number of them. */
export const windowSpan = (aMs, zMs) => ({ first: Math.floor(aMs / WIN_MS), count: Math.floor((zMs - 1) / WIN_MS) - Math.floor(aMs / WIN_MS) + 1 });

/**
 * The beats of each window. A beat belongs to the window of its time, and it covers its own interval. Two
 * kinds of interval cover nothing: one that the engine `replaced` with a local median, because that value is
 * an interpolation, and one that does not match its own time step, because a removed beat or a gap is in it.
 * `omit` marks those intervals, one flag per beat of the window, for a statistic that needs neighbours.
 * @returns {Map<number, {from: number, to: number, cover: number, kept: number[], omit: boolean[]}>}
 */
export function beatWindows(tMs, nn, replaced = null) {
  const out = new Map();
  for (let i = 0; i < tMs.length; i++) {
    const w = Math.floor(tMs[i] / WIN_MS);
    const o = out.get(w) || { from: i, to: i, cover: 0, kept: [], omit: [] };
    out.set(w, o);
    o.to = i + 1;
    const step = i ? tMs[i] - tMs[i - 1] : nn[i];
    const gone = !finite(nn[i]) || step >= 1.5 * nn[i] || !!(replaced && replaced[i]);
    o.omit.push(gone);
    if (gone) continue;
    o.cover += nn[i] / WIN_MS;
    o.kept.push(nn[i]);
  }
  return out;
}

/** The values of a window, kept only when the source covers enough of it. The wider cover wins. */
function put(table, source, w, value, cover) {
  if (!table[source]) table[source] = {};
  const had = table[source][w];
  if (had && had.cover >= cover) return;
  table[source][w] = { v: cover >= MIN_COVER && finite(value) && value > 0 ? value : null, cover };
}

/* ── the readers ───────────────────────────────────────────────────────────────────────────────── */
const tally = {};
/** The bytes of the sidecar that names the held samples, or null when no such file reads. */
const runsOf = (file, stream) => readRunsSidecar(file, stream, { tally }).runsText;

function fromBeats(R, table, names, t0Ms, { tt, nn, nnCorrected }, amplitudeOf) {
  const tMs = Array.from(tt, (s) => t0Ms + s * 1000);
  for (const [w, o] of beatWindows(tMs, nn, nnCorrected)) {
    const seg = Array.from(nn.slice(o.from, o.to)),
      times = Array.from(tt.slice(o.from, o.to), (s) => s - tt[o.from]);
    if (o.kept.length < 60) continue;
    put(table, names.rate, w, 60000 / (o.kept.reduce((a, b) => a + b, 0) / o.kept.length), o.cover);
    if (o.cover < MIN_COVER) continue;
    /* One function gives the statistics of every source, so a difference lies in the beats alone. */
    const td = R.PPGDSP.timeDomain(seg, null, o.omit);
    if (td) for (const stat of ['rmssd', 'sdnn']) put(table, names.rate + '-' + stat, w, td[stat] > 0 ? Math.log(td[stat]) : null, o.cover);
    const ls = R.ECGDSP.lombScargle(seg, times);
    put(table, names.rsa, w, ls ? ls.respRate : null, o.cover);
    if (amplitudeOf) put(table, 'ecg-amplitude', w, amplitudeOf(seg, times, o), o.cover);
  }
}

function readEcg(R, table, file) {
  const r = R.ECGDSP.parseECG(readFileSync(file, 'utf8'), { runsText: runsOf(file, 'ECG') });
  if (!r || !r.int16 || !finite(r.t0Ms)) return 'no-ecg-clock';
  const a = R.ECGDSP.analyze(r);
  if (!a || !a.nn || a.nn.length < 60) return 'no-beats';
  /* The amplitude needs the sample of each KEPT beat. `analyze` gives the sample and the time of every
     beat, and the kept times are a subset of those in the same order, so one walk finds each of them. */
  const sample = [];
  for (let i = 0, k = 0; i < a.tt.length; i++) {
    while (k < a.timesSec.length && a.timesSec[k] < a.tt[i] - 1e-6) k++;
    sample.push(k < a.timesSec.length && Math.abs(a.timesSec[k] - a.tt[i]) < 1e-6 ? a.refIdx[k] : null);
  }
  fromBeats(R, table, { rate: 'ecg', rsa: 'ecg-rsa' }, r.t0Ms, a, (seg, times, o) => {
    const idx = sample.slice(o.from, o.to);
    if (idx.includes(null)) return null;
    const c = R.ECGDSP.cardiorespCoupling(seg, times, r.int16, idx, r.fs);
    return c ? c.respFromEDR : null;
  });
  return null;
}

function readPpg(R, table, file, who) {
  const r = R.PPGDSP.parsePPG(readFileSync(file, 'utf8'), { runsText: runsOf(file, 'PPG') });
  if (!r || !finite(r.t0Ms)) return 'no-ppg-clock';
  const a = R.PPGDSP.analyze(r);
  if (!a || !a.tt || a.tt.length < 60) return 'no-beats';
  fromBeats(R, table, { rate: who, rsa: who + '-rsa' }, r.t0Ms, { tt: a.tt, nn: a.nn, nnCorrected: a.ppiClean ? Array.from(a.ppiClean, (c) => !c) : null }, null);
  return null;
}

/** The series of the chest estimator, one value per hop: the median of a window that the hops cover. */
export function windowMedians(series, hopMs) {
  const by = new Map();
  for (const e of series || []) {
    if (!e || !finite(e.tMs) || !finite(e.brpm)) continue;
    const w = Math.floor(e.tMs / WIN_MS);
    if (!by.has(w)) by.set(w, []);
    by.get(w).push(e.brpm);
  }
  return new Map([...by].map(([w, v]) => [w, { value: median(v), cover: Math.min(1, (v.length * hopMs) / WIN_MS) }]));
}

/**
 * The state of each window, from the 30 s epochs of the MotionDex actigraphy. One moving epoch makes the
 * window `moved`. A window is `still` only when the epochs that were measured cover enough of it.
 * @returns {Map<number, {moved: boolean|null, cover: number}>}
 */
export function motionWindows(epochs) {
  const by = new Map();
  for (const e of epochs || []) {
    if (!e || !finite(e.tStartMs) || typeof e.moving !== 'boolean') continue;
    const w = Math.floor(e.tStartMs / WIN_MS),
      o = by.get(w) || { n: 0, moved: false };
    o.n++;
    o.moved = o.moved || e.moving;
    by.set(w, o);
  }
  return new Map(
    [...by].map(([w, o]) => {
      const cover = Math.min(1, (o.n * EPOCH_MS) / WIN_MS);
      return [w, { moved: cover >= MIN_COVER ? o.moved : null, cover }];
    })
  );
}

/**
 * The posture of each window, from the 30 s epochs of `bodyPosition`. One posture must hold enough of the
 * window. A window with a turn in it, or with unknown epochs, has no posture.
 * @returns {Map<number, {pos: string|null, cover: number}>}
 */
export function postureWindows(track) {
  const by = new Map();
  for (const e of track || []) {
    if (!e || !finite(e.tStartMs) || !e.pos || e.pos === 'unknown') continue;
    const w = Math.floor(e.tStartMs / WIN_MS),
      o = by.get(w) || {};
    o[e.pos] = (has(o, e.pos) ? o[e.pos] : 0) + 1;
    by.set(w, o);
  }
  return new Map(
    [...by].map(([w, o]) => {
      const [pos, n] = Object.entries(o).sort((x, y) => y[1] - x[1])[0],
        cover = Math.min(1, (n * EPOCH_MS) / WIN_MS);
      return [w, { pos: cover >= MIN_COVER ? pos : null, cover }];
    })
  );
}

/**
 * The chest acceleration of one file: its breathing rate and the motion state of each window. The parser
 * names the unit on `_unit`. Without a unit the actigraphy refuses, so a refusal travels out with its reason.
 */
export function readAccText(R, table, text, runsText = null, mount = null) {
  const rows = R.MOTIONDSP.parseSensorXYZ(text, { runsText });
  if (!rows || rows.length < 400 || !finite(rows[0].tMs)) return { why: 'no-acc-clock', noMotion: null, rows: null };
  const durSec = (rows[rows.length - 1].tMs - rows[0].tMs) / 1000,
    act = R.MOTIONDSP.actigraphy(rows, rows[0].tMs, durSec, rows._unit),
    lie = R.MOTIONDSP.bodyPosition(rows, rows[0].tMs, durSec, rows._unit, mount),
    noMotion = act && act.hasData ? null : 'no motion state: ' + ((act && act.reason) || 'no-data');
  if (!table.motion) table.motion = {};
  for (const [w, o] of motionWindows(act && act.epochs)) if (!has(table.motion, w) || table.motion[w].cover < o.cover) table.motion[w] = o;
  if (!table.posture) table.posture = {};
  for (const [w, o] of postureWindows(lie && lie.track)) if (!has(table.posture, w) || table.posture[w].cover < o.cover) table.posture[w] = o;
  const q = R.MOTIONDSP.respiratoryRate(rows, rows[0].tMs, rows._unit);
  if (!q || !q.hasData) return { why: (q && q.reason) || 'no-rate', noMotion, rows };
  const hop = q.series.length > 1 ? median(q.series.slice(1).map((e, i) => e.tMs - q.series[i].tMs)) : null;
  if (!(hop > 0)) return { why: 'no-hop', noMotion, rows };
  for (const [w, o] of windowMedians(q.series, hop)) put(table, 'chest-acc', w, o.value, o.cover);
  return { why: null, noMotion, rows };
}

/** The `acc` kind takes the files of the H10 alone (`KINDS`), so its mount is known. */
export const readAcc = (R, table, file) => readAccText(R, table, readFileSync(file, 'utf8'), runsOf(file, 'ACC'), 'h10-strap');

/** The device rate, on the host clock. A rate of 0 is the mask off or no breath, so it covers nothing. */
export function cpapWindows(data, fs, startMs, offsetSec) {
  const by = new Map(),
    need = (WIN_MS / 1000) * fs;
  for (let i = 0; i < data.length; i++) {
    if (!(data[i] > 0)) continue;
    const w = Math.floor((startMs - offsetSec * 1000 + (i / fs) * 1000) / WIN_MS);
    const o = by.get(w) || { s: 0, n: 0 };
    o.s += data[i];
    o.n++;
    by.set(w, o);
  }
  return new Map([...by].map(([w, o]) => [w, { value: o.s / o.n, cover: Math.min(1, o.n / need) }]));
}

/* ── which files are the night ─────────────────────────────────────────────────────────────────── */
const STREAM = /_(ECG|PPG|ACC)\.txt$/;
const KIND = [
  [/H10/, 'ECG', 'ecg'],
  [/H10/, 'ACC', 'acc'],
  [/Verity|Polar_Sense/i, 'PPG', 'verity'],
  [/O2Ring/i, 'PPG', 'ring']
];
/** The night of a recording is the date twelve hours before it starts. */
export const nightOf = (tMs) => new Date(tMs - 43200000).toISOString().slice(0, 10).replace(/-/g, '');
export function nightsOf(files) {
  const out = {};
  for (const f of files) {
    const m = STREAM.exec(f),
      at = m ? fileStamp(f) : null;
    if (!at) continue;
    const base = f.slice(f.lastIndexOf('/') + 1),
      k = KIND.find(([re, s]) => s === m[1] && re.test(base));
    if (!k) continue;
    const night = nightOf(at.tMs);
    if (!out[night]) out[night] = { ecg: [], acc: [], verity: [], ring: [] };
    out[night][k[2]].push(f);
  }
  return out;
}
const list = (dir) => readdirSync(dir).map((f) => join(dir, f));

function cpapSets(dir, night) {
  const d = join(dir, night);
  if (!existsSync(d)) return [];
  return list(d)
    .filter((f) => /_PLD\.edf$/.test(f))
    .map((pld) => ({ pld, brp: pld.replace(/_PLD\.edf$/, '_BRP.edf') }));
}

/** One night through the engines: the value of each source in each window, and the CPAP lock. */
export function readNight(R, files, { cpapDir = null, night, smallest = 200000 } = {}) {
  const table = {},
    reasons = [];
  const each = (kind, fn) => {
    for (const f of files[kind]) {
      if (statSync(f).size < smallest) {
        reasons.push({ kind, why: 'file-too-short' });
        continue;
      }
      try {
        const why = fn(f);
        if (why) reasons.push({ kind, why });
      } catch (e) {
        reasons.push({ kind, why: 'engine-threw: ' + String(e.message).slice(0, 80) });
      }
    }
  };
  each('ecg', (f) => readEcg(R, table, f));
  each('verity', (f) => readPpg(R, table, f, 'verity'));
  each('ring', (f) => readPpg(R, table, f, 'ring'));
  const A = R.RespAccAnalysis,
    cpap = [];
  let lock = null,
    flows = null;
  each('acc', (f) => {
    const { why, noMotion, rows } = readAcc(R, table, f);
    if (noMotion) reasons.push({ kind: 'acc', why: noMotion });
    if (!cpapDir || !rows) return why;
    if (!flows) flows = cpapSets(cpapDir, night).map((s) => readCpap(A, s));
    const rc = A.respChannel(rows);
    for (const s of flows) {
      if (!rc || !s.flow) continue;
      const l = A.recoverOffset(rc.channel, (rows[0].tMs - s.startMs) / 1000, s.flow, 90, 25, { absent: rc.absent });
      if (l && (!lock || l.r > lock.r)) lock = { off: l.off, r: l.r };
    }
    return why;
  });
  for (const s of flows || []) if (s.rate) cpap.push({ startMs: s.startMs, fs: s.fs, rate: Array.from(s.rate) });
  return { night, table, lock, cpap, reasons };
}
function readCpap(A, set) {
  const take = (file, name) => {
    if (!existsSync(file)) return null;
    const e = A.readEDF(new Uint8Array(readFileSync(file)), [name]);
    return e && e.signals && e.signals[name] && finite(e.startMs) ? { startMs: e.startMs, ...e.signals[name] } : null;
  };
  const brp = take(set.brp, 'Flow.40ms'),
    pld = take(set.pld, 'RespRate.2s');
  return { startMs: brp ? brp.startMs : pld ? pld.startMs : null, flow: brp ? A.flowChannel(brp.data, brp.fs) : null, rate: pld ? pld.data : null, fs: pld ? pld.fs : null };
}

/* ── from windows to quantities. PURE ──────────────────────────────────────────────────────────── */

/** One array per source over one window axis. */
export function series(table, sources) {
  const all = sources.flatMap((s) => Object.keys(table[s] || {}).map(Number));
  if (!all.length) return { first: null, count: 0, values: Object.fromEntries(sources.map((s) => [s, []])) };
  const first = all.reduce((a, b) => Math.min(a, b)),
    count = all.reduce((a, b) => Math.max(a, b)) - first + 1;
  return {
    first,
    count,
    values: Object.fromEntries(sources.map((s) => [s, Array.from({ length: count }, (_, i) => (table[s] && table[s][first + i] ? table[s][first + i].v : null))]))
  };
}

/** A source that gives a value to fewer than half of the windows of the fullest one leaves the hat. */
export function admitted(values, sources) {
  const n = Object.fromEntries(sources.map((s) => [s, values[s].filter(finite).length])),
    most = Math.max(0, ...Object.values(n));
  return { counts: n, names: sources.filter((s) => n[s] > 0 && n[s] >= most / 2) };
}

/** One quantity of one night. `without` names the sources that the caller holds back as a check. */
export function quantity(table, key, { without = [], boot = 400 } = {}) {
  const q = QUANTITIES[key],
    sources = q.sources.filter((s) => !without.includes(s)),
    { first, count, values } = series(table, sources),
    { counts, names } = admitted(values, sources),
    declared = q.declared.filter((k) => k.split('|').every((s) => names.includes(s))),
    hat = cornerHat(values, names, { declared, boot }),
    reference = names.includes(q.reference) ? q.reference : names[0],
    combined = hat.ok ? combine(values, hat, reference) : [],
    usable = hat.ok ? names.filter((s) => hat.variance[s] > 0) : [],
    g = usable.length ? glsWeights(hat, usable) : null;
  return { key, unit: q.unit, first, count, values, counts, names, declared, hat, reference, combined, weights: g ? g.weights : {} };
}

/** σ of each source against averaging time, from the Allan variance of the pair differences. */
export function sigmaByTime(q, steps = [1, 2, 4, 8]) {
  return steps.map((m) => {
    const p = allanPairs(q.values, q.names, m),
      h = solveHat(p.pairs, q.names, q.declared);
    return {
      minutes: (m * WIN_MS) / 60000,
      n: p.n,
      reason: h.ok ? null : h.reason,
      sigma: Object.fromEntries(q.names.map((s) => [s, h.ok && finite(h.variance[s]) ? Math.sqrt(h.variance[s]) : null]))
    };
  });
}

/* ── many nights, no reference ─────────────────────────────────────────────────────────────────── */
/**
 * σ of each source over many nights, from their pair differences alone. The interval resamples whole
 * nights, because the windows of one night share a placement of the sensors.
 */
export function poolNights(tables, key, { boot = 400 } = {}) {
  const q = QUANTITIES[key],
    nights = tables.map((t) => quantity(t, key, { boot: 0 })).filter((n) => Object.values(n.hat.pairs).some((p) => finite(p.variance))),
    names = q.sources.filter((s) => nights.filter((n) => n.names.includes(s)).length >= nights.length / 2),
    solve = (set) => {
      const all = poolPairs(set.map((n) => n.hat.pairs)),
        keys = names.flatMap((a, i) => names.slice(i + 1).map((b) => pairKey(a, b)));
      if (keys.some((k) => !all[k])) return { ok: false, reason: 'a-pair-shares-no-night', variance: {}, negative: [] };
      return {
        ...solveHat(
          Object.fromEntries(keys.map((k) => [k, all[k]])),
          names,
          q.declared.filter((k) => keys.includes(k))
        ),
        pairs: all
      };
    },
    hat = nights.length ? solve(nights) : { ok: false, reason: 'no-night', variance: {}, negative: [] },
    interval = {};
  if (hat.ok && nights.length >= 5) {
    const rnd = seeded(1),
      draws = Object.fromEntries(names.map((s) => [s, []]));
    for (let b = 0; b < boot; b++) {
      const h = solve(nights.map(() => nights[Math.floor(rnd() * nights.length)]));
      if (h.ok) for (const s of names) draws[s].push(finite(h.variance[s]) ? Math.sqrt(h.variance[s]) : 0);
    }
    for (const s of names) if (draws[s].length >= boot / 2) interval[s] = [0.025, 0.975].map((p) => draws[s].sort((x, y) => x - y)[Math.floor(p * (draws[s].length - 1))]);
  }
  const usable = hat.ok && !hat.negative.length ? names : [];
  return { key, unit: q.unit, nights: nights.length, windows: nights.reduce((t, n) => t + n.hat.n, 0), names, hat, interval, weights: usable.length ? glsWeights(hat, names) : null };
}

/**
 * The limits of a quantity without a σ, over many nights: each state of movement on its own. The ratio is the
 * geometric mean of a source over the corner. Every interval resamples whole nights.
 */
export function poolLimits(tables, key, { boot = 1000, minNights = 5 } = {}) {
  const q = QUANTITIES[key],
    others = q.sources.filter((s) => s !== q.corner),
    side = (pick) => tables.map((t) => quantity(pick(t), key, { boot: 0 })).filter((n) => q.sources.every((s) => n.names.includes(s)) && Object.keys(n.hat.pairs).length === 3),
    of = (set) => {
      const pairs = poolPairs(set.map((n) => n.hat.pairs)),
        limits = cornerLimits(pairs, q.sources, q.corner),
        bias = {};
      for (const s of others) {
        const b = set.map((n) => n.hat.pairs[pairKey(s, q.corner)]).map((p) => (p.a === s ? p.bias : -p.bias));
        bias[s] = b.reduce((a, x) => a + x, 0) / b.length;
      }
      return { limits, bias };
    },
    out = {};
  for (const [state, pick] of [
    ['all', (t) => t],
    ['still', (t) => inState(t, false)],
    ['moved', (t) => inState(t, true)]
  ]) {
    const set = side(pick),
      base = { nights: set.length, windows: set.reduce((t, n) => t + n.hat.n, 0) };
    if (set.length < minNights) {
      out[state] = { ...base, ok: false, reason: 'too-few-nights', rows: {} };
      continue;
    }
    const got = of(set),
      rnd = seeded(1),
      draws = Array.from({ length: boot }, () => of(set.map(() => set[Math.floor(rnd() * set.length)]))),
      span = (f) => {
        const d = draws
          .map(f)
          .filter(finite)
          .sort((x, y) => x - y);
        return d.length >= 0.95 * boot ? [d[Math.floor(0.025 * (d.length - 1))], d[Math.floor(0.975 * (d.length - 1))]] : null;
      };
    out[state] = {
      ...base,
      ok: true,
      reason: null,
      rows: Object.fromEntries(
        q.sources.map((s) => [
          s,
          {
            ...got.limits[s],
            upperInterval: span((d) => d.limits[s].upper),
            ratio: s === q.corner ? null : Math.exp(got.bias[s]),
            ratioInterval: s === q.corner ? null : span((d) => Math.exp(d.bias[s]))
          }
        ])
      )
    };
  }
  return { key, unit: q.unit, corner: q.corner, states: out };
}

/**
 * How a pair of sources spreads over the windows, each night less its own median. A few large windows can carry
 * a standard deviation, so a robust spread (1.4826 times the median distance) and the share of windows more than
 * `far` away stand beside it. Only a night that holds all sources in `minWindows` windows counts.
 */
export function pairTails(tables, key, { far = 0.3, minWindows = 24 } = {}) {
  const q = QUANTITIES[key],
    d = {};
  for (const t of tables) {
    const at = Object.keys(t[q.corner] || {}).filter((w) => q.sources.every((s) => has(t[s] || {}, w) && finite(t[s][w].v)));
    if (at.length < minWindows) continue;
    for (let i = 0; i < q.sources.length; i++)
      for (let j = i + 1; j < q.sources.length; j++) {
        const [a, b] = [q.sources[j], q.sources[i]],
          x = at.map((w) => t[a][w].v - t[b][w].v),
          m = median(x),
          k = a + ' less ' + b;
        if (!has(d, k)) d[k] = [];
        d[k].push(...x.map((v) => v - m));
      }
  }
  return Object.fromEntries(
    Object.entries(d).map(([k, x]) => [
      k,
      {
        n: x.length,
        sd: Math.sqrt(x.reduce((t, v) => t + v * v, 0) / x.length),
        robust: 1.4826 * median(x.map(Math.abs)),
        low: x.filter((v) => v < -far).length / x.length,
        high: x.filter((v) => v > far).length / x.length
      }
    ])
  );
}

/** A date as the night groups spell it: 8 digits. Another spelling sorts below or above every night in silence. */
const isDay = (x) => typeof x === 'string' && x.length === 8 && [...x].every((c) => c >= '0' && c <= '9');

/* ── σ by motion state. PURE ───────────────────────────────────────────────────────────────────── */

/** The windows of one state. A window whose state nobody measured belongs to neither. */
export function inState(table, moved) {
  const m = table.motion || {};
  return Object.fromEntries(
    Object.entries(table)
      .filter(([s]) => s !== 'motion' && s !== 'posture')
      .map(([s, by]) => [s, Object.fromEntries(Object.entries(by).filter(([w]) => has(m, w) && m[w].moved === moved))])
  );
}

/**
 * The error variance of each source in moved windows less the one in still windows. A night counts when
 * BOTH states give it a hat, so one set of nights and of sleepers stands on each side. The interval
 * resamples whole nights, and each draw takes both states of a night together. The difference is of
 * variances and not of σ, because a small variance can read negative.
 */
export function motionContrast(tables, key, { boot = 1000 } = {}) {
  const q = QUANTITIES[key],
    sides = [false, true].map((m) => tables.map((t) => quantity(inState(t, m), key, { boot: 0 }))),
    has3 = (n) => n.names.length >= 3 && Object.values(n.hat.pairs).some((p) => finite(p.variance)),
    both = tables.map((_, i) => i).filter((i) => has3(sides[0][i]) && has3(sides[1][i])),
    names = q.sources.filter((s) => both.length && both.filter((i) => sides.every((x) => x[i].names.includes(s))).length >= both.length / 2),
    keys = names.flatMap((a, i) => names.slice(i + 1).map((b) => pairKey(a, b))),
    declared = q.declared.filter((k) => keys.includes(k)),
    solve = (side, set) => {
      const all = poolPairs(set.map((i) => side[i].hat.pairs));
      if (keys.some((k) => !all[k])) return null;
      const h = solveHat(Object.fromEntries(keys.map((k) => [k, all[k]])), names, declared);
      return h.ok ? h.raw : null;
    },
    windows = sides.map((side) => both.reduce((t, i) => t + side[i].hat.n, 0)),
    base = { key, unit: q.unit, nights: both.length, windows: { still: windows[0], moved: windows[1] }, names };
  if (both.length < 5 || names.length < 3) return { ...base, ok: false, reason: 'too-few-nights-with-both-states', rows: {} };
  const still = solve(sides[0], both),
    moved = solve(sides[1], both);
  if (!still || !moved) return { ...base, ok: false, reason: 'a-state-gives-no-hat', rows: {} };
  const rnd = seeded(1),
    draws = Object.fromEntries(names.map((s) => [s, []]));
  for (let b = 0; b < boot; b++) {
    const set = both.map(() => both[Math.floor(rnd() * both.length)]),
      a = solve(sides[0], set),
      c = solve(sides[1], set);
    if (a && c) for (const s of names) draws[s].push(c[s] - a[s]);
  }
  const rows = {};
  for (const s of names) {
    const d = draws[s].sort((x, y) => x - y),
      at = (p) => d[Math.floor(p * (d.length - 1))];
    rows[s] = { still: still[s], moved: moved[s], difference: moved[s] - still[s], interval: d.length >= boot / 2 ? [at(0.025), at(0.975)] : null };
  }
  return { ...base, ok: true, reason: null, rows };
}

/* ── the study: does the combination beat the best single source? ──────────────────────────────── */
const spread = (d) => {
  const m = d.reduce((a, b) => a + b, 0) / d.length;
  return { bias: m, sd: Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (d.length - 1)), mae: d.reduce((a, b) => a + Math.abs(b), 0) / d.length };
};
/** The pair differences of one night without the CPAP rate: what the other nights of the study learn from. */
export const nightPairs = (table) => quantity(table, 'breathingRate', { without: ['cpap'], boot: 0 });

/**
 * One night of the study. The hat never sees the CPAP rate, and σ comes from the OTHER nights, so this
 * night sets neither its weights nor the choice of the best single source. Its own pairs give the bias
 * alone. The best single source has the least σ. Both are scored on the same windows.
 */
export function scoreNight(table, others, { minWindows = 24 } = {}) {
  const q = nightPairs(table);
  if (q.names.length < 3) return { ok: false, reason: 'fewer-than-three-sources' };
  if (!q.hat.ok) return { ok: false, reason: q.hat.reason };
  const pool = poolPairs(others),
    keys = Object.keys(q.hat.pairs);
  if (keys.some((k) => !pool[k])) return { ok: false, reason: 'no-other-night-holds-the-pair' };
  const hat = solveHat(Object.fromEntries(keys.map((k) => [k, pool[k]])), q.names, q.declared);
  if (!hat.ok) return { ok: false, reason: hat.reason };
  if (hat.negative.length) return { ok: false, reason: 'negative-variance-in-the-pool' };
  q.hat = { ...hat, names: q.names, pairs: Object.fromEntries(keys.map((k) => [k, { ...q.hat.pairs[k], variance: pool[k].variance }])) };
  q.combined = combine(q.values, q.hat, q.reference);
  const sig = q.names.filter((s) => q.hat.variance[s] > 0).sort((a, b) => q.hat.variance[a] - q.hat.variance[b]);
  if (sig.length < 2) return { ok: false, reason: 'one-weighted-source' };
  const best = sig[0],
    cp = table.cpap || {},
    at = [];
  let withReference = 0,
    disagree = 0;
  for (let i = 0; i < q.count; i++) {
    const c = cp[q.first + i];
    if (!c || !finite(c.v)) continue;
    withReference++;
    if (q.combined[i].reason === 'sources-disagree') disagree++;
    if (finite(q.combined[i].value) && finite(q.values[best][i])) at.push([q.combined[i].value - c.v, q.values[best][i] - c.v, c.v]);
  }
  if (at.length < minWindows) return { ok: false, reason: 'too-few-reference-windows', n: at.length };
  const measured = {};
  for (const s of q.names) {
    const d = [];
    for (let i = 0; i < q.count; i++) {
      const c = cp[q.first + i];
      if (c && finite(c.v) && finite(q.values[s][i])) d.push(q.values[s][i] - c.v);
    }
    measured[s] = d.length >= minWindows ? spread(d).sd : null;
  }
  return {
    ok: true,
    reason: null,
    n: at.length,
    withReference,
    disagree,
    best,
    combined: spread(at.map((x) => x[0])),
    single: spread(at.map((x) => x[1])),
    constant: spread(at.map((x) => x[2])).sd,
    hatSigma: Object.fromEntries(q.names.map((s) => [s, finite(q.hat.variance[s]) ? Math.sqrt(q.hat.variance[s]) : null])),
    measured,
    negative: q.hat.negative
  };
}

export function studyVerdict(rows, eligible, { commit = null, commitReason = null } = {}) {
  const good = rows.filter((r) => r.ok),
    wins = good.filter((r) => r.combined.sd < r.single.sd).length,
    p = good.length ? signTestUpper(wins, good.length) : null;
  const status = !good.length ? 'NOT_RUN' : good.length < MIN_NIGHTS ? 'UNDERPOWERED' : p <= 0.05 ? 'PASS' : 'SHORTFALL';
  const v = V.make({
    gate: 'combinator-breathing-rate',
    tool: TOOL,
    status,
    scope: 'internal',
    population: { eligible, checked: good.length, excluded: eligible - good.length },
    criterion: { name: 'sign_test_p_of_combined_over_best_single_spread', threshold: 0.05, unit: 'p', direction: 'lte' },
    result: good.length
      ? {
          p,
          nightsCombinedWins: wins,
          medianSpreadRatio: median(good.map((r) => r.combined.sd / r.single.sd)),
          medianCombinedSd: median(good.map((r) => r.combined.sd)),
          medianSingleSd: median(good.map((r) => r.single.sd)),
          medianConstantSd: median(good.map((r) => r.constant))
        }
      : null,
    evidence: [TOOL, 'tools/combinator-core.mjs', 'briefs/COMBINATOR-2026-11-14-BRIEF.md'],
    reason:
      status === 'PASS'
        ? null
        : status === 'NOT_RUN'
          ? 'no night gave a hat without the CPAP rate and 24 windows with it'
          : status === 'UNDERPOWERED'
            ? good.length + ' nights, and the criterion asks for ' + MIN_NIGHTS
            : 'the combination has the lower spread against the CPAP rate on ' + wins + ' of ' + good.length + ' nights',
    producedBy: { tool: TOOL, commit, ...(commit ? {} : { commitReason: commitReason || 'no code identity claimed' }) }
  });
  const c = V.validate(v);
  if (!c.ok) throw new Error('invalid verdict: ' + c.errors.join('; '));
  return v;
}

/** The σ claim of one quantity of one night. */
export function sigmaVerdict(q, { commit = null, commitReason = null } = {}) {
  const n = q.hat.n,
    nul = q.hat.ok ? q.names.filter((s) => !finite(q.hat.variance[s])) : [];
  const status = !q.count || !n ? 'NOT_RUN' : !q.hat.ok ? (q.hat.reason === 'too-few-windows' ? 'UNDERPOWERED' : 'NOT_APPLICABLE') : nul.length ? 'SHORTFALL' : 'PASS';
  const v = V.make({
    gate: 'combinator-sigma-' + { heartRate: 'heart-rate', breathingRate: 'breathing-rate', rmssd: 'rmssd', sdnn: 'sdnn' }[q.key],
    tool: TOOL,
    status,
    scope: 'internal',
    population: { eligible: q.count, checked: n, excluded: q.count - n },
    criterion: { name: 'sources_without_sigma', threshold: 0, unit: 'sources', direction: 'lte' },
    result: status === 'NOT_RUN' || status === 'NOT_APPLICABLE' ? null : { withoutSigma: q.hat.ok ? nul.length : q.names.length, sources: q.names.length, windowSec: WIN_MS / 1000 },
    evidence: [TOOL, 'tools/combinator-core.mjs'],
    reason: status === 'PASS' ? null : status === 'NOT_RUN' ? 'no window holds every source' : q.hat.ok ? 'negative variance: ' + nul.join(', ') : q.hat.reason,
    producedBy: { tool: TOOL, commit, ...(commit ? {} : { commitReason: commitReason || 'no code identity claimed' }) }
  });
  const c = V.validate(v);
  if (!c.ok) throw new Error('invalid verdict: ' + c.errors.join('; '));
  return v;
}

/* ── PULSE ARRIVAL TIME ────────────────────────────────────────────────────────────────────────────
   One unit is one H10 connection and one Verity connection that overlap on the floor axis. Its 5-min
   bins are [bin, median delay, median RR, beats, MAD of the delay]. Two limits bracket the error of
   the delay of one window, because one pair of sources holds no spare equation for a hat:
   · the LOWER is the standard error of the window median over its beats. An error that every beat of
     the window shares (a change of the pulse shape, a slow drift of the foot) stays out of it;
   · the UPPER is the Allan deviation of the window series at one window. A slow change of the body
     adds to it and never takes away, so the true error of a window is not larger.
   The criteria stood on the work thread of the fleet board (entry 18187) before the first run. */
/** √(π/2): the standard error of a median over that of a mean, for a normal spread. */
export const PAT_SE_MEDIAN = Math.sqrt(Math.PI / 2);
/** The MAD of a normal spread times this number gives its standard deviation. */
export const PAT_MAD_SIGMA = 1.4826;
/** A unit with fewer steps of one window between full bins gives no upper limit. */
export const PAT_MIN_STEPS = 6;
export const PAT_MIN_UNITS = 20;
/** The pooled median of the upper limit that passes, in ms. */
export const PAT_UPPER_MS = 10;
/** Above this share of units with the lower limit over the upper, the two limits do not bracket one error. */
export const PAT_CROSSED_SHARE = 0.1;
/** The sources of a heart rate that give no pulse arrival time, with the reason. */
export const PAT_REFUSED_SOURCES = { ring: 'no-device-counter' };

/** The Allan deviation of a bin series at `m` windows: overlapping means of `m` full bins, side by side. */
export function binAllan(bins, m) {
  const at = new Map(bins.map((b) => [b[0], b[1]]));
  const mean = (w) => {
    let sum = 0;
    for (let k = 0; k < m; k++) {
      if (!at.has(w + k)) return null;
      sum += at.get(w + k);
    }
    return sum / m;
  };
  const sq = [];
  for (const [w] of bins) {
    const a = mean(w),
      b = a === null ? null : mean(w + m);
    if (b !== null) sq.push((b - a) ** 2);
  }
  return { step: m, n: sq.length, ms: sq.length ? Math.sqrt(sq.reduce((x, y) => x + y, 0) / sq.length / 2) : null };
}

/** The two limits of one unit, or a named refusal. */
export function patLimits(bins, steps = [1, 2, 4, 8]) {
  const full = (bins || []).filter((b) => finite(b[1]) && finite(b[3]) && b[3] > 0 && finite(b[4]));
  const allan = steps.map((m) => binAllan(full, m));
  const lower = median(full.map((b) => (PAT_SE_MEDIAN * PAT_MAD_SIGMA * b[4]) / Math.sqrt(b[3])));
  if (allan[0].n < PAT_MIN_STEPS) return { ok: false, reason: 'too-few-steps', windows: full.length, lower, upper: null, allan };
  return { ok: true, reason: null, windows: full.length, lower, upper: allan[0].ms, allan };
}

/** The pooled verdict over units `[{ floor, limits }]`. */
export function patVerdict(units, { commit = null, commitReason = null } = {}) {
  const held = units.filter((u) => u.floor && u.floor.ok && u.limits && u.limits.ok);
  const crossed = held.filter((u) => u.limits.lower > u.limits.upper).length;
  const upper = median(held.map((u) => u.limits.upper)),
    lower = median(held.map((u) => u.limits.lower));
  const status = !units.length ? 'NOT_RUN' : held.length < PAT_MIN_UNITS ? 'UNDERPOWERED' : crossed > PAT_CROSSED_SHARE * held.length ? 'UNKNOWN' : upper <= PAT_UPPER_MS ? 'PASS' : 'FAIL';
  const reason = {
    PASS: null,
    NOT_RUN: 'no unit holds an H10 and a Verity connection on the floor axis',
    UNDERPOWERED: held.length + ' units hold both limits, fewer than ' + PAT_MIN_UNITS,
    UNKNOWN: 'the lower limit exceeds the upper limit in ' + crossed + ' of ' + held.length + ' units',
    FAIL: 'the median upper limit exceeds ' + PAT_UPPER_MS + ' ms'
  }[status];
  const v = V.make({
    gate: 'combinator-pat-limits',
    tool: TOOL,
    status,
    scope: 'internal',
    population: { eligible: units.length, checked: held.length, excluded: units.length - held.length },
    criterion: { name: 'pat_window_upper_limit_median', threshold: PAT_UPPER_MS, unit: 'ms', direction: 'lte' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            units: held.length,
            crossed,
            lowerMedianMs: lower,
            upperMedianMs: upper,
            allanMedianMs: held.length ? held[0].limits.allan.map((a, k) => ({ step: a.step, ms: median(held.map((u) => u.limits.allan[k].ms).filter(finite)) })) : [],
            windowSec: WIN_MS / 1000,
            refusedSources: PAT_REFUSED_SOURCES
          },
    evidence: [TOOL, 'tools/pat-floor-delay.mjs'],
    reason,
    producedBy: { tool: TOOL, commit, ...(commit ? {} : { commitReason: commitReason || 'no code identity claimed' }) }
  });
  const c = V.validate(v);
  if (!c.ok) throw new Error('invalid verdict: ' + c.errors.join('; '));
  return v;
}

/* ── the command line ──────────────────────────────────────────────────────────────────────────── */
const headCommit = () => {
  const { execFileSync } = require('node:child_process');
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short=9', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch (_e) {
    return null;
  }
};
const f2 = (x, d = 2) => (finite(x) ? x.toFixed(d) : 'null');

function printQuantity(q) {
  console.log('\n' + q.key + ' (' + q.unit + ') · ' + q.count + ' windows of 5 minutes, ' + q.hat.n + ' hold every source');
  for (const s of QUANTITIES[q.key].sources) {
    if (!(s in q.counts)) continue;
    const va = q.hat.ok ? q.hat.variance[s] : null,
      iv = q.hat.interval && q.hat.interval[s],
      why = q.counts[s] === 0 ? 'no-window' : !q.names.includes(s) ? 'covers-too-little' : !q.hat.ok ? q.hat.reason : finite(va) ? null : 'negative-variance';
    console.log(
      '  ' +
        s.padEnd(14) +
        String(q.counts[s]).padStart(4) +
        ' windows · σ ' +
        (finite(va) ? f2(Math.sqrt(va)) : 'null') +
        (iv ? ' [' + f2(iv[0]) + ', ' + f2(iv[1]) + ']' : '') +
        (finite(q.weights[s]) ? ' · weight ' + f2(q.weights[s]) : '') +
        (why ? ' · ' + why : '')
    );
  }
  if (QUANTITIES[q.key].corner) printLimits(QUANTITIES[q.key].sources.every((s) => q.names.includes(s)) ? cornerLimits(q.hat.pairs, q.names, q.reference) : null, q.reference);
  if (!q.hat.ok) return;
  const got = q.combined.filter((c) => c.value !== null),
    by = {};
  for (const c of q.combined) if (c.reason) by[c.reason] = has(by, c.reason) ? by[c.reason] + 1 : 1;
  console.log(
    '  combined      ' +
      String(got.length).padStart(4) +
      ' windows · σ ' +
      f2(median(got.map((c) => c.sigma))) +
      ' · scale of ' +
      q.reference +
      (Object.keys(by).length ? ' · null: ' + JSON.stringify(by) : '')
  );
  console.log(
    '  misfit ' +
      (q.hat.misfit === null ? 'not measurable, no spare equation' : f2(100 * q.hat.misfit, 0) + ' % of the mean pair variance') +
      (q.declared.length ? ' · declared pairs: ' + q.declared.join(', ').replace(/\|/g, ' with ') : '')
  );
  for (const t of sigmaByTime(q)) console.log('  Allan ' + String(t.minutes).padStart(2) + ' min (' + t.n + '): ' + (t.reason || q.names.map((s) => s + ' ' + f2(t.sigma[s])).join(' · ')));
}

const percent = (x) => (finite(x) ? f2(100 * x, 0) + ' %' : 'null');
/** The limits of one night. An error in ln is a share of the value, so it prints as a percentage. */
function printLimits(limits, corner) {
  if (!limits) {
    console.log('  limits: null · a source is absent');
    return;
  }
  for (const [s, l] of Object.entries(limits)) console.log('  ' + s.padEnd(14) + ' error from ' + percent(l.lower) + ' to ' + percent(l.upper) + (s === corner ? ' · the measured corner' : ''));
}
function printPoolLimits(p, total) {
  for (const [state, o] of Object.entries(p.states)) {
    console.log(
      (state === 'all' ? '\n' + p.key + ' (' + p.unit + ', limits and no σ) · ' : '  ' + state + ' · ') +
        o.nights +
        ' of ' +
        total +
        ' nights, ' +
        o.windows +
        ' windows of 5 minutes' +
        (o.ok ? '' : ' · ' + o.reason)
    );
    for (const [s, r] of Object.entries(o.rows))
      console.log(
        '    ' +
          s.padEnd(14) +
          'error from ' +
          percent(r.lower) +
          ' to ' +
          percent(r.upper) +
          (r.upperInterval ? ' [' + r.upperInterval.map(percent).join(', ') + ']' : '') +
          (r.ratio === null ? ' · the measured corner' : ' · ratio to the corner ' + f2(r.ratio) + ' [' + r.ratioInterval.map((x) => f2(x)).join(', ') + ']')
      );
  }
}

function printPairTails(tails) {
  for (const [k, r] of Object.entries(tails))
    console.log('    ' + k + ' · ' + r.n + ' windows · spread ' + percent(r.sd) + ', robust ' + percent(r.robust) + ' · more than 0.3 low ' + percent(r.low) + ', high ' + percent(r.high));
}

/** The lag of each heart-rate pair, in windows. A σ over streams that are out of step reads the lag. */
function printLags(q) {
  const out = [];
  for (let i = 0; i < q.names.length; i++)
    for (let j = i + 1; j < q.names.length; j++) {
      const l = pairLag(q.values[q.names[i]], q.values[q.names[j]], 3, 24);
      out.push(q.names[i] + ' to ' + q.names[j] + ': ' + (l ? l.lag + ' window(s), r ' + f2(l.r) : 'null'));
    }
  if (out.length) console.log('  lag ' + out.join(' · '));
}

/** The files of a directory: those that lie in it, then those of each night folder. */
export function allFiles(dir) {
  const loose = readdirSync(dir, { withFileTypes: true }).filter((f) => !f.isDirectory());
  return [...loose.map((f) => join(dir, f.name)), ...snapshotNights(dir).nights.flatMap((night) => list(join(dir, night)))];
}

/**
 * The recordings of a directory by night, with the population that the run can name. `close` lists the
 * directory again after the work: a file that arrives during a long run changes the population.
 */
export function corpus(dir) {
  const rule = { list: allFiles, unit: 'capture files' },
    before = snapshotEntries(dir, rule);
  if (!before.ok) throw new Error(TOOL + ': ' + before.reason);
  return {
    groups: nightsOf(before.members),
    close: (say = console.log) => {
      const p = populationVerdict(before, snapshotEntries(dir, rule), { tool: TOOL, evidence: [TOOL] });
      say('population: ' + before.n + ' files listed · ' + p.status + (p.status === 'PASS' ? '' : ' · the list moved during the run'));
      return p;
    }
  };
}

/** The CPAP corner of each night, placed by the drift line that the night locks agree on. */
export function placeCpap(A, nights) {
  const locked = nights
    .map((n) => ({ n, dayNum: Date.UTC(+n.night.slice(0, 4), +n.night.slice(4, 6) - 1, +n.night.slice(6)) / 86400000, lock: n.lock }))
    .filter((x) => x.lock && x.lock.r >= LOCK_MIN_R);
  /* One lock on a wrong peak bends a line that every other night agrees on, so the line is fitted again
     after the nights that left it. The rule for a night is the same in both passes. */
  const centre = median(locked.map((x) => x.lock.off)),
    first = A.fitDrift(
      locked.filter((x) => Math.abs(x.lock.off - centre) <= 60),
      LOCK_MIN_R
    ),
    kept = first ? locked.filter((x) => A.onDriftModel(x.lock.off, first.predict(x.dayNum), LOCK_TOL_S)) : [],
    line = kept.length >= 3 ? A.fitDrift(kept, LOCK_MIN_R) : null;
  const why = {};
  for (const n of nights) {
    const x = locked.find((l) => l.n === n);
    why[n.night] = !n.cpap.length ? 'no-cpap-rate' : !x ? 'no-cpap-lock' : !line || !A.onDriftModel(x.lock.off, line.predict(x.dayNum), LOCK_TOL_S) ? 'offset-off-drift-line' : null;
    if (why[n.night]) continue;
    for (const s of n.cpap) for (const [w, o] of cpapWindows(s.rate, s.fs, s.startMs, x.lock.off)) put(n.table, 'cpap', w, o.value, o.cover);
  }
  return { why, line };
}

/** A run that examined nothing says so, and its exit code is 2. A caller that reads the code alone sees no pass. */
function couldNotLook(why) {
  console.error(TOOL + ': could not look: ' + why);
  return 2;
}

function runNight(R, o) {
  const { groups, close } = corpus(o.dir),
    size = (d) =>
      Object.values(groups[d])
        .flat()
        .reduce((t, f) => t + statSync(f).size, 0),
    night = o.date || Object.keys(groups).sort((x, y) => size(y) - size(x))[0];
  if (!night || !groups[night]) {
    console.log('⊘ NOT RUN: no H10, Verity or ring recording' + (o.date ? ' of that date' : '') + ' in the directory. A skip is not a pass.');
    close();
    return couldNotLook('no recording to read');
  }
  const n = readNight(R, groups[night], { cpapDir: o.cpap, night });
  if (o.cpap && finite(o.offset)) for (const s of n.cpap) for (const [w, x] of cpapWindows(s.rate, s.fs, s.startMs, o.offset)) put(n.table, 'cpap', w, x.value, x.cover);
  if (o.cpap && !finite(o.offset)) console.log('  cpap: no window, because one night places no CPAP clock. Give --offset, or use --study.');
  for (const r of n.reasons) console.log('  ' + r.kind + ': ' + r.why);
  for (const key of Object.keys(QUANTITIES)) {
    const q = quantity(n.table, key);
    printQuantity(q);
    if (key === 'heartRate') printLags(q);
    console.log('  ' + JSON.stringify(sigmaVerdict(q, { commit: headCommit() })));
  }
  console.log('\noxygenSaturation · σ null · single-source');
  console.log('validity sidecars: ' + JSON.stringify(tally));
  close();
  return 0;
}

/** The nights of a directory through the engines, with one saved file per night. */
function readMany(R, groups, todo, o) {
  if (o.cache) mkdirSync(o.cache, { recursive: true });
  return todo.map((d, i) => {
    const c = o.cache ? join(o.cache, d + '.json') : null;
    let n = c && existsSync(c) ? JSON.parse(readFileSync(c, 'utf8')) : null;
    if (!n) {
      n = readNight(R, groups[d], { cpapDir: o.cpap || null, night: d });
      if (c) writeFileSync(c, JSON.stringify(n));
    }
    console.error(i + 1 + ' of ' + todo.length);
    return n;
  });
}

function runPool(R, o) {
  const { groups, close } = corpus(o.dir),
    todo = Object.keys(groups)
      .sort()
      .filter((d) => (!o.from || d >= o.from) && (!o.to || d <= o.to) && ['ecg', 'acc', 'verity', 'ring'].every((k) => groups[d][k].length)),
    nights = readMany(R, groups, todo, o);
  if (!todo.length) {
    close();
    return couldNotLook('no night has the ECG, the chest acceleration, the Verity and the ring');
  }
  for (const key of Object.keys(QUANTITIES)) {
    if (QUANTITIES[key].corner) {
      printPoolLimits(
        poolLimits(
          nights.map((n) => n.table),
          key
        ),
        todo.length
      );
      printPairTails(
        pairTails(
          nights.map((n) => n.table),
          key
        )
      );
      continue;
    }
    const p = poolNights(
      nights.map((n) => n.table),
      key
    );
    console.log('\n' + key + ' (' + p.unit + ') · ' + p.nights + ' of ' + todo.length + ' nights, ' + p.windows + ' windows of 5 minutes' + (p.hat.ok ? '' : ' · ' + p.hat.reason));
    for (const s of p.names) {
      const va = p.hat.variance[s],
        iv = p.interval[s];
      console.log(
        '  ' +
          s.padEnd(14) +
          'σ ' +
          (finite(va) ? f2(Math.sqrt(va)) : 'null') +
          (iv ? ' [' + f2(iv[0]) + ', ' + f2(iv[1]) + ']' : '') +
          (p.weights ? ' · weight ' + f2(p.weights.weights[s]) : '') +
          (p.hat.negative.includes(s) ? ' · negative-variance' : '')
      );
    }
    if (p.weights) console.log('  combined      σ ' + f2(p.weights.sigma));
    if (finite(p.hat.misfit)) console.log('  misfit ' + f2(100 * p.hat.misfit, 0) + ' % of the mean pair variance');
    for (const [k, c] of Object.entries(p.hat.covariance || {})) console.log('  shared variance of ' + k.split('|').join(' and ') + ': ' + f2(c));
    printContrast(
      motionContrast(
        nights.map((n) => n.table),
        key
      )
    );
  }
  close();
  return 0;
}

function runPat(o) {
  const base = o.dir;
  loadDsps();
  const before = snapshotNights(base);
  const units = [],
    why = new Map();
  for (const night of before.nights.filter((d) => !o.date || d.split('-').join('') === o.date)) {
    const r = nightUnits(base, night);
    for (const u of r.units) units.push({ floor: u.floor, limits: u.floor.ok ? patLimits(u.bins) : null });
    if (!r.units.length) for (const x of r.refused) why.set(x, why.has(x) ? why.get(x) + 1 : 1);
  }
  const population = populationVerdict(before, snapshotNights(base), { tool: TOOL, evidence: [TOOL] });
  const v = patVerdict(units, { commit: headCommit() });
  console.log('pulse arrival time · ' + units.length + ' unit(s) of one H10 and one Verity connection');
  for (const [k, c] of why) console.log('  ' + c + ' × ' + k);
  for (const [s, r] of Object.entries(PAT_REFUSED_SOURCES)) console.log('  ' + s + ': no pulse arrival time · ' + r);
  const res = v.result;
  if (res) {
    console.log('  window of ' + res.windowSec + ' s · lower limit ' + f2(res.lowerMedianMs, 1) + ' ms · upper limit ' + f2(res.upperMedianMs, 1) + ' ms (medians over ' + res.units + ' units)');
    console.log('  Allan deviation by step: ' + res.allanMedianMs.map((a) => a.step + ' → ' + f2(a.ms, 1) + ' ms').join(' · '));
  }
  console.log(ruleLine(population));
  console.log(JSON.stringify(v));
  return v.status === 'PASS' ? 0 : v.status === 'FAIL' ? 1 : 2;
}

const root = (v) => (v < 0 ? 'null (negative variance)' : f2(Math.sqrt(v)));
function printContrast(m) {
  console.log('  by motion state · ' + m.nights + ' nights with both states · still ' + m.windows.still + ' windows, moved ' + m.windows.moved + (m.ok ? '' : ' · ' + m.reason));
  for (const [s, o] of Object.entries(m.rows))
    console.log(
      '    ' +
        s.padEnd(14) +
        'σ still ' +
        root(o.still) +
        ' · moved ' +
        root(o.moved) +
        ' · variance difference ' +
        f2(o.difference) +
        (o.interval ? ' [' + f2(o.interval[0]) + ', ' + f2(o.interval[1]) + ']' : '')
    );
}

function runStudy(R, o) {
  const { groups, close } = corpus(o.dir),
    todo = Object.keys(groups)
      .sort()
      .filter((d) => groups[d].ecg.length && groups[d].acc.length && cpapSets(o.cpap, d).length),
    nights = readMany(R, groups, todo, o);
  const { why, line } = placeCpap(R.RespAccAnalysis, nights);
  const judged = nights.filter((n) => n.night !== o.tuning),
    pairsOf = nights.map((n) => nightPairs(n.table).hat.pairs),
    rows = judged.map((n) =>
      why[n.night]
        ? { ok: false, reason: why[n.night] }
        : scoreNight(
            n.table,
            pairsOf.filter((_, i) => nights[i] !== n)
          )
    ),
    out = {};
  for (const r of rows) if (!r.ok) out[r.reason] = has(out, r.reason) ? out[r.reason] + 1 : 1;
  const good = rows.filter((r) => r.ok),
    of = (f) => {
      const a = good.map(f).filter(finite);
      return a.length ? f2(median(a)) + ' (' + a.length + ' nights)' : 'null';
    };
  console.log('nights with ECG, chest acceleration and CPAP: ' + judged.length + ' · scored ' + good.length + ' · left out ' + JSON.stringify(out));
  console.log('CPAP clock line: ' + (line ? line.n + ' nights, residual SD ' + f2(line.residSD) + ' s' : 'null'));
  console.log('spread against the CPAP rate, median over nights: combined ' + of((r) => r.combined.sd) + ' · best single ' + of((r) => r.single.sd) + ' · a constant ' + of((r) => r.constant));
  console.log('absolute error, median over nights: combined ' + of((r) => r.combined.mae) + ' · best single ' + of((r) => r.single.mae));
  for (const s of QUANTITIES.breathingRate.sources.slice(1))
    console.log(
      '  ' +
        s.padEnd(14) +
        'σ of the hat ' +
        of((r) => r.hatSigma[s]) +
        ' · spread against the CPAP rate ' +
        of((r) => r.measured[s]) +
        ' · best single on ' +
        good.filter((r) => r.best === s).length +
        ' · negative on ' +
        good.filter((r) => r.negative.includes(s)).length
    );
  console.log(
    'windows with a CPAP rate that the combination refuses as a disagreement: ' +
      f2(
        (100 * good.reduce((a, r) => a + r.disagree, 0)) /
          Math.max(
            1,
            good.reduce((a, r) => a + r.withReference, 0)
          ),
        1
      ) +
      ' %'
  );
  const v = studyVerdict(rows, judged.length, { commit: headCommit() });
  close();
  console.log(JSON.stringify(v));
  if (v.status === 'NOT_RUN') return couldNotLook('no night of the study gives a score');
  return v.status === 'PASS' ? 0 : v.status === 'SHORTFALL' ? 1 : 2;
}

/* ── planted cases ─────────────────────────────────────────────────────────────────────────────── */
function selftest() {
  let n = 0,
    bad = 0;
  const ok = (name, pass, got) => {
    n++;
    if (!pass) {
      bad++;
      console.log('  ✕ ' + name + (got === undefined ? '' : ' · got ' + JSON.stringify(got)));
    }
  };
  selftestCore(ok);

  ok('a night that starts after midnight keeps the evening date', nightOf(Date.UTC(2026, 0, 2, 0, 30)) === '20260101' && nightOf(Date.UTC(2026, 0, 1, 22, 45)) === '20260101');
  const g = nightsOf([
    '/x/Polar_H10_AAAAAAAA_20260101_230000_ECG.txt',
    '/x/Polar_Sense_AAAAAAAA_20260102_001000_PPG.txt',
    '/x/Wellue_O2Ring-S_AA_20260101230000_PPG.txt',
    '/x/Polar_Sense_AAAAAAAA_20260101_230000_ACC.txt',
    '/x/Polar_H10_AAAAAAAA_20260101_256100_ECG.txt'
  ]);
  ok(
    'each stream finds its place, the wrist acceleration is no chest source, and an impossible time names no night',
    Object.keys(g).length === 1 && g['20260101'].ecg.length === 1 && g['20260101'].verity.length === 1 && g['20260101'].ring.length === 1 && g['20260101'].acc.length === 0,
    g
  );

  const t = [],
    nn = [];
  for (let s = 1000; s <= 2 * WIN_MS; s += 1000) {
    if (s > WIN_MS && s < WIN_MS + 200000) continue;
    t.push(s);
    nn.push(1000);
  }
  const bw = beatWindows(t, nn);
  ok('a full window is covered and a window with a dropout states its share', bw.get(0).cover > 0.99 && bw.get(1).cover < 0.4, [...bw]);

  const rp = beatWindows(
    t,
    nn.map((x, i) => (i % 4 ? x : 500)),
    nn.map((_, i) => i % 4 === 0)
  ).get(0);
  ok('a beat that the engine replaced covers nothing and moves no rate', Math.abs(rp.cover - 0.75) < 0.01 && rp.kept.every((x) => x === 1000), rp.cover);

  const cw = cpapWindows(
    Array.from({ length: 600 }, (_, i) => (i < 300 ? 14 : 0)),
    0.5,
    0,
    -600
  );
  ok('the CPAP rate moves by its offset, and the mask off is no rate', cw.size === 2 && cw.get(2).value === 14 && cw.get(2).cover === 1 && cw.get(3).cover === 1, [...cw]);
  const wm = windowMedians(
    [
      { tMs: 0, brpm: 12 },
      { tMs: 30000, brpm: null },
      { tMs: 60000, brpm: 16 }
    ],
    30000
  );
  ok('a hop without a rate covers nothing', wm.get(0).value === 14 && Math.abs(wm.get(0).cover - 0.2) < 1e-9, [...wm]);

  const toTable = (p) => Object.fromEntries(Object.entries(p).map(([s, v]) => [s, Object.fromEntries(v.map((x, i) => [i, { v: x, cover: 1 }]))]));
  const made = (seed, sig) => {
    const p = plantRate(seed, sig);
    return toTable(p);
  };
  const even = { cpap: 0.05, 'chest-acc': 1, 'ecg-rsa': 1.1, 'ecg-amplitude': 1.2, 'verity-rsa': 1.1 };
  const past = [11, 12, 13].map((k) => nightPairs(made(k, even)).hat.pairs),
    r = scoreNight(made(3, even), past);
  ok('four sources of like quality combine to less than the best one', r.ok && r.combined.sd < 0.8 * r.single.sd, r);
  ok('a night with no other night to learn from gives no score', scoreNight(made(3, even), []).reason === 'no-other-night-holds-the-pair');
  const same = scoreNight(Object.fromEntries(Object.entries(made(3, even)).filter(([s]) => s !== 'cpap')), past);
  ok('a night without the CPAP rate gives no score', same.reason === 'too-few-reference-windows', same);
  const q = quantity(made(3, even), 'breathingRate', { without: ['cpap'], boot: 0 });
  ok('the hat of the study never holds the CPAP rate', !q.names.includes('cpap') && q.declared.join() === pairKey('ecg-rsa', 'verity-rsa'), q.names);
  const lone = quantity({ ecg: made(3, even)['chest-acc'] }, 'heartRate', { boot: 0 });
  ok('a night with one source states no σ', lone.hat.reason === 'single-source' && sigmaVerdict(lone).status === 'NOT_APPLICABLE', lone.hat);
  ok('a night with no source is not a pass', sigmaVerdict(quantity({}, 'heartRate')).status === 'NOT_RUN');
  const thin = { ecg: { 0: { v: 60, cover: 1 }, 1: { v: 60, cover: 1 }, 2: { v: 60, cover: 1 } }, ring: { 0: { v: 60, cover: 1 } } };
  ok('a source below half of the fullest one leaves the hat', quantity(thin, 'heartRate', { boot: 0 }).names.join() === 'ecg');

  const pn = poolNights(
    [21, 22, 23, 24, 25].map((k) => made(k, even)),
    'breathingRate',
    { boot: 40 }
  );
  ok(
    'five nights give one σ per source, with an interval',
    pn.nights === 5 && pn.names.length === 5 && pn.hat.ok && pn.interval['chest-acc'].length === 2 && Math.abs(Math.sqrt(pn.hat.variance['chest-acc']) - 0.25) < 0.04,
    [pn.hat.variance, pn.interval]
  );
  ok('no night gives no σ', poolNights([], 'heartRate').hat.reason === 'no-night');

  const epochs = (w, n, at) => Array.from({ length: n }, (_, i) => ({ tStartMs: w * WIN_MS + i * EPOCH_MS, moving: i === at }));
  const mw = motionWindows([...epochs(0, 10, 4), ...epochs(1, 10, -1), ...epochs(2, 7, -1), ...epochs(3, 7, 2), { tStartMs: 4 * WIN_MS, moving: null }]);
  ok('one moving epoch makes the window moved, and ten still ones make it still', mw.get(0).moved === true && mw.get(1).moved === false, [...mw]);
  ok('a window that the epochs cover too little has no state, with or without a movement', mw.get(2).moved === null && mw.get(3).moved === null && !mw.has(4), [...mw]);

  /* The second half of each night moves, and the chest errs three times as much there. */
  const loud = { ...even, 'chest-acc': 3 };
  const halves = (seed, after) => {
    const a = made(seed, even),
      b = made(seed + 500, after),
      tab = { motion: {} };
    for (const s of Object.keys(a)) tab[s] = Object.fromEntries(Object.keys(a[s]).map((w) => [w, (+w < 200 ? a : b)[s][w]]));
    for (let w = 0; w < 400; w++) tab.motion[w] = { moved: w === 0 ? null : w >= 200, cover: 1 };
    return tab;
  };
  const five = [31, 32, 33, 34, 35],
    mc = motionContrast(
      five.map((k) => halves(k, loud)),
      'breathingRate',
      { boot: 200 }
    ),
    chest = mc.ok ? mc.rows['chest-acc'] : null;
  ok('a window without a state belongs to neither side', mc.windows.still === 5 * 199 && mc.windows.moved === 5 * 200, mc.windows);
  ok('a source that errs more in movement shows it', mc.ok && chest.interval[0] > 0 && Math.abs(Math.sqrt(chest.moved) - 0.75) < 0.1 && Math.abs(Math.sqrt(chest.still) - 0.25) < 0.05, mc.rows);
  const level = motionContrast(
    five.map((k) => halves(k, even)),
    'breathingRate',
    { boot: 200 }
  );
  ok('a source that errs the same in both states shows no difference', level.ok && level.rows['chest-acc'].interval[0] < 0 && level.rows['chest-acc'].interval[1] > 0, level.rows);
  ok(
    'four nights are too few for a contrast, and a table without a motion channel gives none',
    motionContrast(
      five.slice(0, 4).map((k) => halves(k, loud)),
      'breathingRate'
    ).reason === 'too-few-nights-with-both-states' && motionContrast([made(3, even)], 'breathingRate').nights === 0
  );

  /* Variability: 5 sleepers, two pulse sources that share an error, and one that reads 20 % high. */
  const ln = (seed, moreOf) => {
      const p = plant({ 'ecg-rmssd': 0.2, 'verity-rmssd': 0.4, 'ring-rmssd': 0.6 }, { n: 400, seed, shared: { of: ['verity-rmssd', 'ring-rmssd'], sigma: 0.4 } }),
        tab = toTable(Object.fromEntries(Object.entries(p).map(([s, v]) => [s, v.map((x) => 3.5 + (x - 60) / 4 + (s === 'ring-rmssd' ? Math.log(1.2) : 0))])));
      tab.motion = Object.fromEntries(Array.from({ length: 400 }, (_, w) => [w, { moved: w >= moreOf, cover: 1 }]));
      return tab;
    },
    vl = poolLimits(
      [41, 42, 43, 44, 45].map((k) => ln(k, 200)),
      'rmssd',
      { boot: 100 }
    ),
    va = vl.states.all.rows;
  ok(
    'the limits of the variability hold the planted errors',
    vl.states.all.ok && va['verity-rmssd'].lower < Math.hypot(0.1, 0.1) && va['verity-rmssd'].upper > Math.hypot(0.1, 0.1) && va['ecg-rmssd'].upper > 0.05,
    va
  );
  ok('a source that reads 20 % high shows it as a ratio, with the sign', Math.abs(va['ring-rmssd'].ratio - 1.2) < 0.02 && va['ring-rmssd'].ratioInterval[0] > 1.1, va['ring-rmssd']);
  ok('each state of movement has its own windows', vl.states.still.windows === 1000 && vl.states.moved.windows === 1000 && vl.states.moved.ok, vl.states.still);
  ok(
    'four nights give no limit',
    poolLimits(
      [41, 42, 43, 44].map((k) => ln(k, 200)),
      'rmssd',
      { boot: 10 }
    ).states.all.reason === 'too-few-nights'
  );
  /* Four quiet windows in five, and one in five where the corner reads 0.5 above both others. */
  const jumpy = Object.fromEntries(
      [
        ['ecg-rmssd', (w) => (w % 5 === 0 ? 0.5 : 0) + (w % 2 ? 0.02 : -0.02)],
        ['verity-rmssd', () => 0],
        ['ring-rmssd', () => 0.1]
      ].map(([s, f]) => [s, Object.fromEntries(Array.from({ length: 100 }, (_, w) => [w, { v: 3.4 + f(w), cover: 1 }]))])
    ),
    jt = pairTails([jumpy], 'rmssd')['verity-rmssd less ecg-rmssd'],
    jq = pairTails([jumpy], 'rmssd')['ring-rmssd less verity-rmssd'];
  ok('a few large windows carry the spread and not the robust one', jt.n === 100 && jt.low === 0.2 && jt.high === 0 && jt.sd > 0.2 && jt.robust < 0.07, jt);
  ok('a constant offset between two sources is no spread', jq.sd < 1e-9 && jq.low === 0, jq);
  ok('a night with too few common windows has no tails', Object.keys(pairTails([jumpy], 'rmssd', { minWindows: 101 })).length === 0);
  ok('a date with dashes is no night key', isDay('20260102') && !isDay('2026-01-02') && !isDay('2026010'));
  const nv = quantity(ln(41, 200), 'rmssd', { boot: 0 });
  ok(
    'one night of variability states no σ, and the verdict says why',
    sigmaVerdict(nv).status === 'NOT_APPLICABLE' && sigmaVerdict(nv).reason === 'not-identifiable' && nv.combined.length === 0,
    nv.hat.reason
  );

  /* Three beat trains through the shipped statistic: a known alternation, and one replaced beat in each 50. */
  const alt = Array.from({ length: 299 }, (_, i) => (i % 2 ? 1020 : 980)),
    tt = [];
  for (const x of alt) tt.push((tt.length ? tt[tt.length - 1] : 0) + x / 1000);
  const bt = {},
    RR = makeRealm();
  fromBeats(RR, bt, { rate: 'ecg', rsa: 'ecg-rsa' }, 0, { tt, nn: alt.map((x, i) => (i % 50 === 25 ? 1500 : x)), nnCorrected: alt.map((_, i) => i % 50 === 25) }, null);
  ok('an alternation of 40 ms gives an RMSSD of 40, and a replaced beat moves nothing', Math.abs(Math.exp(bt['ecg-rmssd'][0].v) - 40) < 0.2 && Math.abs(Math.exp(bt['ecg-sdnn'][0].v) - 20) < 0.3, bt);

  /* Through the shipped engine: 20 minutes of a chest at 14 breaths, with one minute of hard movement. */
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 23),
    t0 = 100 * WIN_MS,
    lines = ['Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]'],
    rnd = seeded(5);
  for (let i = 0; i < 20 * 60 * 25; i++) {
    const sec = i / 25,
      shake = sec >= 420 && sec < 480 ? 600 * (rnd() - 0.5) : 0,
      at = t0 + i * 40 + (i % 3);
    lines.push(
      [
        stamp(at),
        String(BigInt(i) * 40000000n + 7n),
        Math.round(30 * Math.sin((2 * Math.PI * 14 * sec) / 60) + 4 * rnd() + shake),
        Math.round(20 + 4 * rnd() + shake),
        Math.round(1000 + 4 * rnd())
      ].join(';')
    );
  }
  const at = {},
    got = readAccText(makeRealm(), at, lines.join('\n'));
  ok('a chest file gives each window its motion state', got.noMotion === null && at.motion[100].moved === false && at.motion[101].moved === true && at.motion[102].moved === false, [
    got.why,
    got.noMotion,
    at.motion
  ]);
  const pw = postureWindows(
    [...Array(8).fill('lateral'), 'upright', 'upright', ...Array(7).fill('lateral'), ...Array(3).fill('upright'), ...Array(10).fill('unknown')].map((pos, i) => ({ tStartMs: i * EPOCH_MS, pos }))
  );
  ok('a window has a posture only when one posture holds 80 % of it', pw.get(0).pos === 'lateral' && pw.get(1).pos === null && !pw.has(2), [...pw]);
  ok('the chest file gives each window one posture', !!at.posture[100].pos && at.posture[100].pos === at.posture[102].pos, at.posture);
  ok('the same file gives the breathing rate', got.why === null && Math.abs(at['chest-acc'][102].v - 14) < 1, [got.why, at['chest-acc']]);

  /* pulse arrival time: two limits around the error of one window */
  const patRnd = seeded(11);
  const patBins = (n, { noise = 0, drift = 0, beats = 300, beatMad = 12, gapAt = -1 } = {}) =>
    Array.from({ length: n }, (_, w) => [w, 300 + drift * w + noise * (patRnd() - 0.5) * 3.4641, 1000, beats, beatMad]).filter((b) => b[0] !== gapAt);
  const flat = patLimits(patBins(40));
  ok('a constant delay gives an upper limit of zero', flat.ok && flat.upper === 0 && flat.allan.every((a) => a.ms === 0), flat);
  ok('the lower limit is the standard error of a median of the beats', Math.abs(flat.lower - (Math.sqrt(Math.PI / 2) * 1.4826 * 12) / Math.sqrt(300)) < 1e-9, flat.lower);
  const white = patLimits(patBins(4000, { noise: 5 }));
  ok('white window noise of 5 ms gives an upper limit near 5 ms', Math.abs(white.upper - 5) < 0.3, white.upper);
  ok('white noise falls with the step', white.allan[3].ms < white.allan[0].ms / 2, white.allan);
  const ramp = patLimits(patBins(40, { drift: 1 }));
  ok('a drift of 1 ms per window gives an upper limit of 1/√2 ms', Math.abs(ramp.upper - Math.SQRT1_2) < 1e-9, ramp.upper);
  const holed = binAllan(patBins(10, { gapAt: 4 }), 1);
  ok('a missing bin takes its two steps out', holed.n === 7, holed);
  const short = patLimits(patBins(6));
  ok('five steps give no upper limit, by name', !short.ok && short.reason === 'too-few-steps' && short.upper === null, short);
  ok('a bin without its MAD leaves both limits', patLimits([[0, 300, 1000, 300]]).windows === 0);
  const patUnit = (up, lo = 1) => ({ floor: { ok: true }, limits: { ok: true, lower: lo, upper: up, allan: [{ step: 1, ms: up }] } });
  ok('20 units under 10 ms pass', patVerdict(Array.from({ length: 20 }, () => patUnit(6))).status === 'PASS');
  ok('20 units over 10 ms fail', patVerdict(Array.from({ length: 20 }, () => patUnit(14))).status === 'FAIL');
  ok('19 units are too few', patVerdict(Array.from({ length: 19 }, () => patUnit(6))).status === 'UNDERPOWERED');
  ok('no unit is not a pass', patVerdict([]).status === 'NOT_RUN');
  const crossedV = patVerdict([...Array.from({ length: 17 }, () => patUnit(6)), ...Array.from({ length: 3 }, () => patUnit(2, 5))]);
  ok('limits that cross in 3 of 20 units decide nothing', crossedV.status === 'UNKNOWN' && crossedV.result.crossed === 3, crossedV.reason);
  const someOut = patVerdict([...Array.from({ length: 20 }, () => patUnit(6)), { floor: { ok: false }, limits: null }, { floor: { ok: true }, limits: { ok: false } }]);
  ok('a refused floor and a short unit leave the count by name', someOut.population.eligible === 22 && someOut.population.excluded === 2 && someOut.status === 'PASS', someOut.population);
  ok('the ring gives no pulse arrival time, by name', someOut.result.refusedSources.ring === 'no-device-counter');

  const row = (c, s) => ({ ok: true, combined: { sd: c }, single: { sd: s }, constant: 2 });
  const many = (a, b) => [...Array(a).fill(row(0.8, 1)), ...Array(b).fill(row(1.2, 1))];
  ok('12 of 12 nights pass', studyVerdict(many(12, 0), 12).status === 'PASS');
  ok('7 of 12 nights fall short', studyVerdict(many(7, 5), 12).status === 'SHORTFALL');
  ok('11 of 11 nights are too few', studyVerdict(many(11, 0), 14).status === 'UNDERPOWERED');
  ok('no night is not a pass', studyVerdict([], 3).status === 'NOT_RUN');

  /* THE EXIT CODE, THROUGH THE REAL CLI: a run that examined nothing exits 2 and says so. */
  const empty = mkdtempSync(join(tmpdir(), 'combinator-empty-'));
  try {
    const cli = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a], { encoding: 'utf8', timeout: 60000 });
    for (const [name, a] of [
      ['no directory', []],
      ['a night of an empty directory', ['--night', empty]],
      ['a pool of an empty directory', ['--pool', empty]],
      ['a study of an empty directory', ['--study', empty, '--cpap', empty, '--tuning', '20000101']]
    ]) {
      const r = cli(...a);
      ok(name + ' could not look, and exits 2', r.status === 2 && /could not look/.test(r.stderr), { code: r.status, err: String(r.stderr).slice(0, 200) });
    }
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }

  console.log(bad ? '✗ combinator selftest — ' + bad + ' of ' + n + ' assertions failed' : '✓ combinator selftest — all ' + n + ' assertions passed');
  return bad ? 1 : 0;
}
/* A breathing rate that wanders around 14, with the stated error of each source. */
function plantRate(seed, sig) {
  const p = plant(sig, { n: 400, seed });
  return Object.fromEntries(Object.entries(p).map(([s, v]) => [s, v.map((x) => 14 + (x - 60) / 4)]));
}

const VALUED = ['--from', '--to', '--pool', '--night', '--study', '--pat', '--cpap', '--date', '--offset', '--cache', '--tuning'];
const BOOLEAN = ['--selftest', '--verdict-sample'];
export function main(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (BOOLEAN.includes(argv[i])) a[argv[i]] = true;
    else if (VALUED.includes(argv[i]) && i + 1 < argv.length) a[argv[i]] = argv[++i];
    else {
      console.error(TOOL + ': unknown argument, or no value for it: ' + argv[i]);
      return 2;
    }
  }
  if (a['--selftest']) return selftest();
  if (a['--verdict-sample']) {
    console.log(JSON.stringify(studyVerdict([], 0, { commitReason: '--verdict-sample: no night, no code identity claimed' })));
    return 0;
  }
  const dir = a['--night'] || a['--pool'] || a['--study'] || a['--pat'];
  if (!dir) {
    console.log('⊘ NOT RUN: no directory named. Give --night DIR, --pool DIR, --pat DIR, or --study DIR with --cpap DIR. A skip is not a pass.');
    return couldNotLook('no directory named');
  }
  for (const d of [dir, a['--cpap']])
    if (d && !existsSync(d)) {
      console.error(TOOL + ': a directory that the command names does not exist');
      return 2;
    }
  const odd = ['--from', '--to', '--date'].find((f) => a[f] !== undefined && !isDay(a[f]));
  if (odd) {
    console.error(TOOL + ': ' + odd + ' needs a date of 8 digits, year then month then day. Another form would match no night');
    return 2;
  }
  if (a['--study'] && !a['--cpap']) {
    console.error(TOOL + ': --study needs --cpap DIR');
    return 2;
  }
  const R = makeRealm();
  if (a['--pat']) return runPat({ dir, date: a['--date'] });
  if (a['--pool']) return runPool(R, { dir, from: a['--from'], to: a['--to'], cache: a['--cache'] });
  if (a['--study']) return runStudy(R, { dir, cpap: a['--cpap'], cache: a['--cache'], tuning: a['--tuning'] });
  return runNight(R, { dir, date: a['--date'], cpap: a['--cpap'], offset: a['--offset'] === undefined ? null : Number(a['--offset']) });
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
