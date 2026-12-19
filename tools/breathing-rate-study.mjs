#!/usr/bin/env node
/**
 * tools/breathing-rate-study.mjs — study 2 of briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DOES A BREATHING RATE THAT WE DERIVE FROM ECG OR PULSE AGREE WITH TWO EFFORT BELTS?
 *
 * The code under test is the shipped path: `ECGDSP.analyze` for ECGDex and `PPGDSP.analyze` for
 * PpgDex. The reference is the pair of effort belts of a sleep laboratory. The pre-statement
 * `pre-statements/2026-12-19-breathing-rate-study.md` fixes the data, the reference, the statistics,
 * the gates and the grade rule. This tool applies that text and nothing else.
 *
 *   node tools/breathing-rate-study.mjs --selftest
 *   node tools/breathing-rate-study.mjs --verdict-sample
 *   node tools/breathing-rate-study.mjs --challenge DIR --isleeps DIR [--json]
 *   node tools/breathing-rate-study.mjs --challenge DIR --isleeps DIR --smoke N
 *
 * WHAT THIS TOOL MUST NOT DO
 *   1 · IT MUST NOT READ A SIGNAL BEFORE THE STAMP. A run on data needs the two stamp files of the
 *       pre-statement. Without them the tool opens no record and exits 2.
 *   2 · IT MUST NOT COPY AN ESTIMATOR. Each estimate comes from the shipped analysis of the record.
 *   3 · IT MUST NOT TRUST ONE BELT. A minute counts only when two belts give the same rate.
 *   4 · IT MUST NOT LET A CONSTANT PASS. Sleep breathing is nearly constant, so a fixed number has a
 *       small error. An estimator must beat the best constant of the other records.
 *   5 · `--smoke` PRINTS NO RATE AND NO ERROR. It prints time and counts.
 *
 * The tool writes no file and downloads nothing. It prints pooled figures only, and no record name.
 */
import { readFileSync, existsSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { parseHea, makeRealm } from './ecg-physionet-differential.mjs';
import { mulberry32, spearman } from './af-screen-rhythm-study.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { snapshotEntries, populationVerdict } from './corpus-scope-core.mjs';
import { isCliEntry } from './argv-guard.mjs';

const require_ = createRequire(import.meta.url);
const DexBuild = require_('./build-core.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/breathing-rate-study.mjs';
export const PRE = 'pre-statements/2026-12-19-breathing-rate-study.md';

export const SEED = 20261219;
export const BOOT = 2000;
/** Records with the needed channels, counted from the file headers on 2026-12-19. */
export const EXPECTED = { challenge: 994, isleeps: 90 };

/* ── the reference ───────────────────────────────────────────────────────────────────────────── */
/** The constants of the reference. The pre-statement gives the reason of each one. */
export const REF = Object.freeze({
  SEG_SEC: 60, // one rate for each minute and belt
  WIN_SEC: 300, // the epoch of both shipped paths
  LO_HZ: 0.1, // 6 br/min
  HI_HZ: 0.6, // 36 br/min
  STEP_HZ: 0.0025, // 0.15 br/min
  FS_HZ: 4, // the belts are averaged down to about this rate
  PEAK_HALF_HZ: 0.035, // the main lobe of a 60 s Hann window
  MIN_SHARE: 0.5, // the peak holds at least half of the band power
  SUB_RATIO: 0.25, // power at half of the peak rate, against the peak
  MAX_BELT_DIFF: 1, // br/min
  MIN_SEGS: 3, // of 5 minutes
  MIN_WINS: 12 // one hour
});

export const median = (v) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/** Pure: box-average to about REF.FS_HZ. A block with a non-finite sample is NaN. */
export function decimate(x, fs) {
  const k = Math.max(1, Math.round(fs / REF.FS_HZ)),
    n = Math.floor(x.length / k),
    out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < k; j++) s += x[i * k + j];
    out[i] = s / k;
  }
  return { x: out, fs: fs / k };
}

/** Pure: the rate of one belt over one minute, or the reason for none. */
export function beltRate(seg, fs) {
  const n = seg.length;
  for (const v of seg) if (!Number.isFinite(v)) return { rate: null, why: 'absent-samples' };
  /* a straight line is removed, so a slow drift does not fill the low end of the band */
  const mx = (n - 1) / 2,
    my = mean(Array.from(seg));
  let sxy = 0,
    sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (i - mx) * (seg[i] - my);
    sxx += (i - mx) * (i - mx);
  }
  const b = sxy / sxx,
    y = new Float64Array(n);
  let dev = 0,
    top = 0;
  for (let i = 0; i < n; i++) {
    const r = seg[i] - my - b * (i - mx);
    dev = Math.max(dev, Math.abs(r));
    top = Math.max(top, Math.abs(seg[i]));
    y[i] = r * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  if (!(dev > 1e-9 * Math.max(1, top))) return { rate: null, why: 'flat-belt' };
  const powerAt = (f) => {
    let re = 0,
      im = 0;
    for (const [i, v] of y.entries()) {
      const a = (2 * Math.PI * f * i) / fs;
      re += v * Math.cos(a);
      im += v * Math.sin(a);
    }
    return re * re + im * im;
  };
  const K = Math.round((REF.HI_HZ - REF.LO_HZ) / REF.STEP_HZ),
    p = new Float64Array(K + 1);
  let k = 0,
    all = 0;
  for (let i = 0; i <= K; i++) {
    p[i] = powerAt(REF.LO_HZ + i * REF.STEP_HZ);
    all += p[i];
    if (p[i] > p[k]) k = i;
  }
  if (k === 0 || k === K) return { rate: null, why: 'peak-at-band-edge' };
  const f = REF.LO_HZ + k * REF.STEP_HZ,
    h = Math.round(REF.PEAK_HALF_HZ / REF.STEP_HZ);
  let near = 0;
  for (let i = Math.max(0, k - h); i <= Math.min(K, k + h); i++) near += p[i];
  if (near / all < REF.MIN_SHARE) return { rate: null, why: 'no-dominant-breath' };
  /* A deep breath between two shallow ones puts the peak on the second harmonic, on both belts. */
  if (powerAt(f / 2) > REF.SUB_RATIO * p[k]) return { rate: null, why: 'half-rate-power' };
  return { rate: 60 * f, why: null };
}

/** Add to a tally. */
function tally(counts, key, n = 1) {
  counts[key] = (counts[key] || 0) + n; // absence-ok: a tally starts at zero for a key not yet counted, never a measured value
}

/** Pure: the reference of one five-minute window from two decimated belts. */
export function windowReference(a, b, startSec) {
  const why = {};
  const no = (w) => tally(why, w);
  const kept = [];
  for (let s = 0; s < REF.WIN_SEC / REF.SEG_SEC; s++) {
    const r = [a, b].map((c) => {
      const i0 = Math.round((startSec + s * REF.SEG_SEC) * c.fs),
        n = Math.round(REF.SEG_SEC * c.fs);
      return i0 + n > c.x.length ? { rate: null, why: 'belt-ends' } : beltRate(c.x.subarray(i0, i0 + n), c.fs);
    });
    const bad = r.find((q) => q.rate == null);
    if (bad) no(bad.why);
    else if (Math.abs(r[0].rate - r[1].rate) > REF.MAX_BELT_DIFF) no('belts-disagree');
    else kept.push((r[0].rate + r[1].rate) / 2);
  }
  return { rate: kept.length >= REF.MIN_SEGS ? median(kept) : null, minutes: kept.length, why };
}

/** Pure: every window of a record, and the rate of the record. */
export function recordReference(beltA, beltB, durSec) {
  const a = decimate(beltA.data, beltA.fs),
    b = decimate(beltB.data, beltB.fs),
    wins = [],
    why = {};
  for (let w = 0; (w + 1) * REF.WIN_SEC <= durSec; w++) {
    const r = windowReference(a, b, w * REF.WIN_SEC);
    wins.push({ startSec: w * REF.WIN_SEC, rate: r.rate });
    for (const [k, v] of Object.entries(r.why)) tally(why, k, v);
  }
  const ok = wins.filter((w) => w.rate != null).map((w) => w.rate);
  return {
    wins,
    windows: wins.length,
    kept: ok.length,
    rate: ok.length >= REF.MIN_WINS ? median(ok) : null,
    reason: ok.length >= REF.MIN_WINS ? null : 'under ' + REF.MIN_WINS + ' windows with a belt rate',
    refusedMinutes: why
  };
}

/* ── the shipped paths ───────────────────────────────────────────────────────────────────────── */
export function makeStudyRealm() {
  const ctx = makeRealm();
  const p = join(ROOT, 'ppgdex-dsp.js');
  vm.runInContext(DexBuild.classicify(readFileSync(p, 'utf8')), ctx, { filename: 'ppgdex-dsp.js' });
  if (!ctx.PPGDSP || typeof ctx.PPGDSP.analyze !== 'function') throw new Error(TOOL + ': PPGDSP.analyze did not load');
  return ctx;
}

const num = (v) => (Number.isFinite(v) ? v : null);

/** ECGDex: `edrResp` is `crc.respFromEDR`. `epochs[].resp` is the rate that the ACC card compares. */
export function ecgEstimates(ctx, uv, fs) {
  const int16 = new Int16Array(uv.length);
  for (let i = 0; i < uv.length; i++) int16[i] = Math.max(-32768, Math.min(32767, Math.round(uv[i])));
  const o = ctx.ECGDSP.analyze({ int16, fs, t0Ms: 0, durSec: uv.length / fs, gaps: [] });
  return {
    edrResp: num(o && o.crc ? o.crc.respFromEDR : null),
    ecgRespRate: num(o ? o.respRate : null),
    epochs: ((o && o.epochs) || []).map((e) => ({ startSec: e.startSec, rate: num(e.resp) }))
  };
}

/** PpgDex: `respRate` is `freq.respRate`, the field behind `hrv.frequency.respRate`. */
export function ppgEstimates(ctx, x, fs) {
  const n = x.length,
    relSec = new Float64Array(n);
  for (let i = 0; i < n; i++) relSec[i] = i / fs;
  const o = ctx.PPGDSP.analyze({ fs, n, ch: [Float32Array.from(x)], relSec, durSec: n / fs, t0Ms: 0, site: 'finger' });
  return {
    ppgRespRate: num(o && o.freq ? o.freq.respRate : null),
    epochs: ((o && o.epochs) || []).map((e) => ({ startSec: e.startSec, rate: num(e.respRate) }))
  };
}

/* ── statistics ──────────────────────────────────────────────────────────────────────────────── */
/** Pure: the mean absolute error of the best constant. Each record gets the median of the others. */
export function constantErrors(refs) {
  return refs.map((r, i) => Math.abs(median(refs.filter((_, j) => j !== i)) - r));
}

function point(rows) {
  const d = rows.map((r) => r.est - r.ref),
    bias = mean(d),
    sd = d.length > 1 ? Math.sqrt(d.reduce((s, v) => s + (v - bias) * (v - bias), 0) / (d.length - 1)) : null;
  return {
    bias,
    loa: sd == null ? null : [bias - 1.96 * sd, bias + 1.96 * sd],
    mae: mean(d.map(Math.abs)),
    within2: (100 * d.filter((v) => Math.abs(v) <= 2).length) / d.length,
    within3: (100 * d.filter((v) => Math.abs(v) <= 3).length) / d.length,
    rho: spearman(
      rows.map((r) => r.est),
      rows.map((r) => r.ref)
    ),
    gain: mean(rows.map((r) => r.constErr)) - mean(d.map(Math.abs))
  };
}

/** Pure: one row for each record, `{ ref, est }`. The interval resamples records. */
export function agreement(pairs, seed = SEED, B = BOOT) {
  const withRef = pairs.filter((p) => p.ref != null),
    rows0 = withRef.filter((p) => p.est != null);
  const out = { withReference: withRef.length, n: rows0.length, answeredPct: withRef.length ? (100 * rows0.length) / withRef.length : null };
  if (rows0.length < 3) return { ...out, stats: null, ci: null };
  const ce = constantErrors(rows0.map((r) => r.ref)),
    rows = rows0.map((r, i) => ({ ref: r.ref, est: r.est, constErr: ce[i] })),
    rnd = mulberry32(seed),
    draws = { bias: [], mae: [], within2: [], rho: [], gain: [] };
  for (let b = 0; b < B; b++) {
    const s = rows.map(() => rows[Math.floor(rnd() * rows.length)]),
      q = point(s);
    for (const k of Object.keys(draws)) if (Number.isFinite(q[k])) draws[k].push(q[k]);
  }
  const ci = {};
  for (const [k, v] of Object.entries(draws)) {
    v.sort((x, y) => x - y);
    ci[k] = v.length ? [v[Math.floor(0.025 * (v.length - 1))], v[Math.ceil(0.975 * (v.length - 1))]] : null;
  }
  return { ...out, stats: { ...point(rows), constantMae: mean(ce) }, ci };
}

/* ── the gates ───────────────────────────────────────────────────────────────────────────────── */
export const MIN_RECORDS = 60;
export const MIN_REFERENCE_SHARE = 50; // percent of the read records that must get a belt rate
export const GATES = Object.freeze([
  { id: 'A', what: 'the estimator answers on at least 80 % of the records with a belt rate', ok: (a) => a.answeredPct >= 80 },
  { id: 'B', what: 'bias within 1 br/min', ok: (a) => Math.abs(a.stats.bias) <= 1 },
  { id: 'W', what: 'at least 80 % of records within 2 br/min, lower limit at least 70 %', ok: (a) => a.stats.within2 >= 80 && a.ci.within2[0] >= 70 },
  { id: 'C', what: 'the error is smaller than the error of the best constant, lower limit above 0', ok: (a) => a.ci.gain[0] > 0 },
  { id: 'R', what: 'rank correlation at least 0.6, lower limit at least 0.4', ok: (a) => a.stats.rho >= 0.6 && a.ci.rho != null && a.ci.rho[0] >= 0.4 }
]);
/** The two metrics that the open sets can test, each on its primary set. */
export const PRIMARY = Object.freeze([
  { metric: 'ecgdex.edrResp', set: 'challenge', field: 'edrResp' },
  { metric: 'ppgdex.respRate', set: 'isleeps', field: 'ppgRespRate' }
]);

/** Pure: the gates and the grade proposal of one metric. */
export function judgeMetric(a, read) {
  const refShare = read ? (100 * a.withReference) / read : 0;
  if (!a.stats || a.n < MIN_RECORDS) return { status: 'UNDERPOWERED', missed: [], refShare, proposal: null, reason: a.n + ' records, the floor is ' + MIN_RECORDS };
  if (refShare < MIN_REFERENCE_SHARE) return { status: 'UNKNOWN', missed: [], refShare, proposal: null, reason: 'the belts gave a rate on ' + refShare.toFixed(0) + ' % of records' };
  const missed = GATES.filter((g) => !g.ok(a)).map((g) => g.id);
  const proposal = !missed.length ? 'emerging' : missed.includes('C') ? 'heuristic' : 'experimental';
  return { status: missed.length ? 'FAIL' : 'PASS', missed, refShare, proposal, reason: missed.length ? 'gate(s) missed: ' + missed.join(', ') : null };
}

/** Pure: the verdict of the study. A partial set is never a pass. */
export function judge(metrics, counts, moved = []) {
  const eligible = EXPECTED.challenge + EXPECTED.isleeps,
    scored = metrics ? metrics.reduce((s, m) => s + m.a.n, 0) : 0;
  if (!metrics || !scored) return { status: 'NOT_RUN', reason: 'no set was read', scored: 0, eligible, metrics: [] };
  const by = (s) => metrics.filter((m) => m.j.status === s);
  const short = Object.keys(EXPECTED).filter((s) => counts[s] !== EXPECTED[s]);
  let status = 'PASS',
    reason = null;
  const say = (l) => l.map((m) => m.metric + ': ' + m.j.reason).join('; ');
  if (moved.length) {
    status = 'UNKNOWN';
    reason = 'the files changed during the run: ' + moved.join(', ');
  } else if (short.length) {
    status = 'UNKNOWN';
    reason = 'partial data: ' + short.map((s) => s + ' ' + (counts[s] == null ? 'no record' : counts[s]) + ' of ' + EXPECTED[s]).join(', ');
  } else if (by('FAIL').length) {
    status = 'FAIL';
    reason = say(by('FAIL'));
  } else if (by('UNKNOWN').length) {
    status = 'UNKNOWN';
    reason = say(by('UNKNOWN'));
  } else if (by('UNDERPOWERED').length) {
    status = 'UNDERPOWERED';
    reason = say(by('UNDERPOWERED'));
  }
  return { status, reason, scored, eligible, metrics };
}

export function verdictObject(j, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'breathing-rate-study',
    status: j.status,
    scope: 'internal',
    population: { checked: j.scored, eligible: j.eligible, excluded: j.eligible - j.scored },
    criterion: { name: 'gates of the pre-statement missed by the two testable metrics (A, B, W, C, R)', threshold: 0, unit: 'gates', direction: 'lte' },
    result:
      j.status === 'NOT_RUN'
        ? null
        : {
            missed: j.metrics.reduce((s, m) => s + m.j.missed.length, 0),
            metrics: j.metrics.map((m) => ({ metric: m.metric, status: m.j.status, missed: m.j.missed, proposal: m.j.proposal }))
          },
    evidence: [TOOL, PRE],
    reason: j.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/** Made-up pairs. `mode` names the estimator. */
export function madeUpPairs(n, mode, seed = 7) {
  const rnd = mulberry32(seed),
    g = () => rnd() + rnd() + rnd() + rnd() - 2;
  return Array.from({ length: n }, () => {
    const ref = 15 + 2.5 * g();
    const est = { good: ref + 0.4 * g(), biased: ref + 1.6 + 0.2 * g(), constant: 15 + 0.01 * g(), noise: 15 + 5 * g() }[mode];
    return { ref, est };
  });
}

export function verdictSample() {
  const metrics = PRIMARY.map((p) => {
    const a = agreement(madeUpPairs(EXPECTED[p.set], 'good'), SEED, 200);
    return { metric: p.metric, a, j: judgeMetric(a, EXPECTED[p.set]) };
  });
  return verdictObject(judge(metrics, EXPECTED), {
    commit: null,
    commitReason: '--verdict-sample: made-up pairs, no code identity claimed',
    at: '2026-12-19T00:00:00Z'
  });
}

/* ── the sets ────────────────────────────────────────────────────────────────────────────────── */
/** Pure: named channels of a WFDB header with the format `16+24`, in physical units. */
export function readMatChannels(hea, buf, names) {
  const out = {};
  for (const want of names) {
    const c = hea.signals.findIndex((s) => s.desc === want);
    if (c < 0) return { why: 'no channel ' + want };
    const s = hea.signals[c];
    const m = /^16\+(\d+)$/.exec(s.format);
    if (!m) return { why: 'format ' + s.format };
    const off = Number(m[1]),
      n = Math.floor((buf.length - off) / 2 / hea.nsig);
    if (n < hea.nsamp) return { why: 'short file' };
    const x = new Float64Array(hea.nsamp);
    for (let i = 0; i < hea.nsamp; i++) {
      const v = buf.readInt16LE(off + 2 * (i * hea.nsig + c));
      x[i] = v === -32768 ? NaN : (v - s.zero) / s.gain;
    }
    out[want] = { data: x, fs: hea.fs };
  }
  return { ch: out };
}

/** The belt and signal labels of the iSLEEPS files, in order of preference. */
export const ISLEEPS_LABELS = Object.freeze({
  thorax: [/^RIP Thorax$/i, /^Thorax$/i],
  abdomen: [/^RIP Abdomen$/i, /^Abdomen$/i],
  ecg: [/^ECG 2$/i],
  pleth: [/^Pleth$/i]
});

/** A pulse or ECG path reads numbers only. An absent sample refuses the record and is never a zero. */
const whole = (c) => c.data.every(Number.isFinite);

function* challengeRecords(dir) {
  const base = existsSync(join(dir, 'training')) ? join(dir, 'training') : dir;
  for (const id of readdirSync(base).sort()) {
    const h = join(base, id, id + '.hea');
    if (!existsSync(h)) continue;
    yield () => {
      const hea = parseHea(readFileSync(h, 'latin1'));
      const r = readMatChannels(hea, readFileSync(join(base, id, id + '.mat')), ['ECG', 'CHEST', 'ABD']);
      if (!r.ch) return { why: r.why };
      const ecg = { fs: hea.fs, data: r.ch.ECG.data.map((v) => v * 1000) };
      return { belts: [r.ch.CHEST, r.ch.ABD], ecg };
    };
  }
}

export function findFiles(dir, re) {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((d) => (d.isDirectory() ? findFiles(join(dir, d.name), re) : re.test(d.name) ? [join(dir, d.name)] : []));
}

/** Pure: the signals of an EDF header. `null` for a file with no length or with gaps between its blocks. */
export function edfHeader(head) {
  const ns = parseInt(head.toString('latin1', 252, 256), 10),
    blocks = parseInt(head.toString('latin1', 236, 244), 10),
    blockSec = parseFloat(head.toString('latin1', 244, 252));
  if (!(ns > 0 && blocks > 0 && blockSec > 0) || head.length < 256 * (ns + 1) || /^EDF\+D/.test(head.toString('latin1', 192, 197))) return null;
  const at = (off, w, i) => head.toString('latin1', 256 + ns * off + i * w, 256 + ns * off + (i + 1) * w).trim();
  const signals = [];
  let pos = 0;
  for (let i = 0; i < ns; i++) {
    const n = parseInt(at(216, 8, i), 10);
    signals.push({ label: at(0, 16, i), unit: at(96, 8, i), pmin: +at(104, 8, i), pmax: +at(112, 8, i), dmin: +at(120, 8, i), dmax: +at(128, 8, i), n, pos });
    pos += 2 * n;
  }
  return { blocks, blockSec, blockBytes: pos, dataAt: 256 * (ns + 1), signals };
}

/** The first label that the file holds, in order of preference. `null` when it holds none. */
export function firstSignal(signals, labels) {
  for (const re of labels) {
    const s = signals.find((q) => re.test(q.label));
    if (s) return s;
  }
  return null;
}

/** The signal files under one root, as paths from that root. */
export function listSignalFiles(root) {
  return findFiles(root, /\.(edf|mat)$/i).map((p) => p.slice(root.length));
}
/** Run the read between two lists of the files, and name each set whose files changed. */
export function withPopulation(roots, run, list = listSignalFiles) {
  const snap = () => Object.fromEntries(Object.entries(roots).map(([k, d]) => [k, snapshotEntries(d, { list })]));
  const before = snap(),
    res = run(),
    after = snap(),
    files = {},
    moved = [];
  for (const k of Object.keys(roots)) {
    const v = populationVerdict(before[k], after[k], { tool: TOOL });
    files[k] = { status: v.status, files: after[k].ok ? after[k].n : null };
    if (v.status !== 'PASS') moved.push(k);
  }
  return { res, files, moved };
}
function readHeader(path) {
  const fd = openSync(path, 'r');
  try {
    const h = Buffer.alloc(65536),
      n = readSync(fd, h, 0, h.length, 0);
    return edfHeader(h.subarray(0, n));
  } finally {
    closeSync(fd);
  }
}

/** Pure: one channel in physical units. A block that the file does not hold refuses the record. */
export function edfChannel(buf, hd, s) {
  if (buf.length < hd.dataAt + hd.blocks * hd.blockBytes) throw new Error('short file');
  const x = new Float64Array(hd.blocks * s.n),
    k = (s.pmax - s.pmin) / (s.dmax - s.dmin);
  for (let b = 0; b < hd.blocks; b++) {
    const at = hd.dataAt + b * hd.blockBytes + s.pos;
    for (let i = 0; i < s.n; i++) x[b * s.n + i] = s.pmin + (buf.readInt16LE(at + 2 * i) - s.dmin) * k;
  }
  return { data: x, fs: s.n / hd.blockSec };
}

/** Microvolts from the unit field of the EDF header. `null` for a unit that the tool does not know. */
export function ecgScale(unit) {
  const u = String(unit).trim().toLowerCase();
  return u === 'mv' ? 1000 : u === 'uv' || u === 'µv' ? 1 : u === 'v' ? 1e6 : null;
}

function* isleepsRecords(dir) {
  for (const p of findFiles(dir, /\.edf$/i)) {
    const hd = readHeader(p),
      pick = (k) => (hd ? firstSignal(hd.signals, ISLEEPS_LABELS[k]) : null),
      [t, a, e, g] = ['thorax', 'abdomen', 'ecg', 'pleth'].map(pick);
    /* 90 of 97 files hold two belts. The other seven are not eligible, by their header. */
    if (!t || !a) continue;
    yield () => {
      const buf = readFileSync(p),
        ch = (s) => edfChannel(buf, hd, s),
        k = e ? ecgScale(e.unit) : null;
      const ecg = k ? ch(e) : null;
      if (ecg) for (let i = 0; i < ecg.data.length; i++) ecg.data[i] *= k;
      return { belts: [ch(t), ch(a)], ecg, pleth: g ? ch(g) : null };
    };
  }
}

/** One record through the belts and the shipped paths. No figure leaves this function by name. */
export function scoreRecord(ctx, rec) {
  if (rec.why) return { refused: rec.why };
  const dur = Math.min(...rec.belts.map((b) => b.data.length / b.fs)),
    ref = recordReference(rec.belts[0], rec.belts[1], dur),
    row = { ref: ref.rate, windows: ref.windows, kept: ref.kept, refusedMinutes: ref.refusedMinutes, est: {}, epochs: {}, refusedInput: {} };
  const join_ = (eps) => {
    const at = new Map(ref.wins.map((w) => [w.startSec, w.rate]));
    return eps.filter((e) => at.get(e.startSec) != null && e.rate != null).map((e) => e.rate - at.get(e.startSec));
  };
  for (const [name, sig, run] of [
    ['ecg', rec.ecg, ecgEstimates],
    ['pleth', rec.pleth, ppgEstimates]
  ]) {
    if (!sig) continue;
    if (!whole(sig)) {
      row.refusedInput[name] = 'absent-samples';
      continue;
    }
    const { epochs, ...vals } = run(ctx, sig.data, sig.fs);
    Object.assign(row.est, vals);
    row.epochs[name] = join_(epochs);
  }
  return row;
}

export function runStudy(sources, { limit = Infinity, log = () => {} } = {}) {
  const ctx = makeStudyRealm(),
    out = {};
  for (const [set, it] of Object.entries(sources)) {
    const rows = [],
      refused = {};
    let found = 0;
    for (const open of it) {
      if (found >= limit) break;
      found++;
      const t = Date.now();
      let r;
      try {
        r = scoreRecord(ctx, open());
      } catch (e) {
        r = { refused: 'threw: ' + String(e && e.message).slice(0, 60) };
      }
      if (r.refused) tally(refused, r.refused);
      else rows.push(r);
      log(set + ' ' + found + ': ' + ((Date.now() - t) / 1000).toFixed(1) + ' s');
    }
    out[set] = { found, rows, refused };
  }
  return out;
}

/** Pure: the epoch differences of all records, for the description only. No gate reads them. */
export function epochSummary(rows, name) {
  const per = rows.map((r) => r.epochs[name] || []).filter((d) => d.length >= REF.MIN_WINS);
  if (!per.length) return null;
  const abs = per.map((d) => mean(d.map(Math.abs)));
  return {
    records: per.length,
    epochs: per.reduce((s, d) => s + d.length, 0),
    medianRecordMae: median(abs),
    medianRecordBias: median(per.map((d) => mean(d))),
    medianShareOver3: median(per.map((d) => (100 * d.filter((v) => Math.abs(v) > 3).length) / d.length))
  };
}

export function summarize(res) {
  const metrics = PRIMARY.filter((p) => res[p.set]).map((p) => {
    const rows = res[p.set].rows,
      a = agreement(rows.map((r) => ({ ref: r.ref, est: r.est[p.field] ?? null })));
    return { metric: p.metric, set: p.set, a, j: judgeMetric(a, rows.length) };
  });
  const second = [];
  for (const [set, field] of [
    ['isleeps', 'edrResp'],
    ['challenge', 'ecgRespRate'],
    ['isleeps', 'ecgRespRate']
  ])
    if (res[set]) second.push({ set, field, a: agreement(res[set].rows.map((r) => ({ ref: r.ref, est: r.est[field] ?? null }))) });
  const epochs = [];
  for (const [set, name] of [
    ['challenge', 'ecg'],
    ['isleeps', 'ecg'],
    ['isleeps', 'pleth']
  ])
    if (res[set]) epochs.push({ set, name, s: epochSummary(res[set].rows, name) });
  return { metrics, second, epochs };
}

/* ── the stamp ───────────────────────────────────────────────────────────────────────────────── */
/** The reason why a run on data is not allowed, or `null`. */
export function stampRefusal(root = ROOT, exists = existsSync) {
  const p = join(root, PRE);
  for (const f of [p, p + '.digicert.tsr', p + '.sectigo.tsr']) if (!exists(f)) return 'no file ' + f.slice(root.length + 1) + '. The pre-statement has no stamp, so the tool reads no record.';
  return null;
}

/* ── self-test: made-up signals only ─────────────────────────────────────────────────────────── */
function madeUpBelt(sec, fs, rateAt, { noise = 0, amp = 1, seed = 1, shape = (p) => Math.sin(p) } = {}) {
  const rnd = mulberry32(seed),
    x = new Float64Array(Math.round(sec * fs));
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    ph += (2 * Math.PI * rateAt(i / fs)) / 60 / fs;
    x[i] = amp * shape(ph) + noise * (rnd() + rnd() + rnd() - 1.5);
  }
  return { data: x, fs };
}

function madeUpPulse(sec, fs, perMin) {
  const x = new Float64Array(sec * fs);
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    ph += 1 / (fs * (0.95 + 0.05 * Math.sin((2 * Math.PI * perMin * i) / fs / 60)));
    const p = ph % 1;
    x[i] = 1000 * (Math.exp(-((p - 0.2) ** 2) / 0.005) + 0.35 * Math.exp(-((p - 0.5) ** 2) / 0.012));
  }
  return x;
}

export function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, got) => {
    if (cond) pass++;
    else fail++;
    console.log((cond ? '✓ ' : '✕ ') + name + (cond || got === undefined ? '' : ' — got ' + JSON.stringify(got)));
  };
  const win = (f, g, oa, ob) => {
    const a = madeUpBelt(300, 32, f, oa),
      b = madeUpBelt(300, 32, g, { seed: 2, ...ob });
    return windowReference(decimate(a.data, 32), decimate(b.data, 32), 0);
  };
  for (const r of [8, 12, 18, 24, 30]) {
    const w = win(
      () => r,
      () => r,
      { noise: 0.4 },
      { noise: 0.4, amp: -0.3 }
    );
    ok('two belts at ' + r + ' /min give ' + r + ' /min', w.rate != null && Math.abs(w.rate - r) <= 0.3, w);
  }
  const only = (w, why) => w.rate == null && w.why[why] === 5;
  const c12 = () => 12;
  let w = win(c12, () => 18);
  ok('belts at 12 and 18 /min are refused as belts-disagree', only(w, 'belts-disagree'), w);
  w = win(c12, c12, {}, { amp: 0 });
  ok('a flat belt is refused as flat-belt', only(w, 'flat-belt'), w);
  w = win(c12, c12, { amp: 0, noise: 1 }, { amp: 0, noise: 1, seed: 1 });
  ok('two equal noise belts give no rate, so equal belts alone do not pass', w.rate == null, w);
  const deep = { shape: (p) => Math.sin(p) + 0.7 * Math.sin(p / 2) };
  w = win(
    () => 20,
    () => 20,
    deep,
    deep
  );
  ok('a deep breath after each shallow breath is refused as half-rate-power', only(w, 'half-rate-power'), w);
  w = win(
    () => 3,
    () => 3
  );
  ok('a rate under the band gives no rate', w.rate == null, w);
  const step = (t) => (t < 120 ? 12 : 15);
  w = win(step, step);
  ok('the window rate is the middle minute, not the mean', w.rate != null && Math.abs(w.rate - 15) <= 0.3, w);
  const gap = madeUpBelt(300, 32, c12);
  gap.data.fill(NaN, 0, 32 * 150);
  w = windowReference(decimate(gap.data, 32), decimate(madeUpBelt(300, 32, c12).data, 32), 0);
  ok('three minutes with absent samples refuse the window', w.rate == null && w.why['absent-samples'] === 3, w);
  const long = (m) => recordReference(madeUpBelt(m * 60, 8, c12), madeUpBelt(m * 60, 200, c12), m * 60);
  ok('a record with 12 windows has a rate, at 8 Hz and 200 Hz belts', Math.abs(long(60).rate - 12) <= 0.3, long(60).rate);
  ok('a record with 11 windows has no rate and a reason', long(55).rate == null && /under 12/.test(long(55).reason), long(55).rate);

  const s3 = agreement(
    [
      { ref: 10, est: 12 },
      { ref: 14, est: 14 },
      { ref: 18, est: 17 },
      { ref: 16, est: null },
      { ref: null, est: 15 }
    ],
    1,
    50
  );
  ok('bias, error and counts match a hand calculation', Math.abs(s3.stats.bias - 1 / 3) < 1e-9 && s3.stats.mae === 1 && s3.n === 3 && s3.withReference === 4 && s3.answeredPct === 75, s3);
  /* others of 10 are 14 and 18, so 16; others of 14 give 14; others of 18 give 12 */
  ok('the constant comes from the other records', JSON.stringify(constantErrors([10, 14, 18])) === '[6,0,6]', constantErrors([10, 14, 18]));
  const J = (mode, n = 200, read = n) => judgeMetric(agreement(madeUpPairs(n, mode), 3, 400), read);
  let j = J('good');
  ok('a good estimator passes each gate and proposes emerging', j.status === 'PASS' && j.proposal === 'emerging', j);
  j = J('biased');
  ok('a biased estimator misses gate B and keeps its rank', j.missed.includes('B') && !j.missed.includes('R'), j);
  j = J('constant');
  ok('a constant has a small error and still misses C and R', j.missed.includes('C') && j.missed.includes('R') && !j.missed.includes('B') && j.proposal === 'heuristic', j);
  j = J('noise');
  ok(
    'a random estimator misses W, C and R',
    ['W', 'C', 'R'].every((g) => j.missed.includes(g)),
    j
  );
  ok('a study under 60 records is UNDERPOWERED', J('good', 59).status === 'UNDERPOWERED');
  ok('belts that answer on under half of the records give UNKNOWN', J('good', 200, 401).status === 'UNKNOWN');
  const half = madeUpPairs(200, 'good').map((p, i) => (i % 4 ? p : { ref: p.ref, est: null }));
  j = judgeMetric(agreement(half, 3, 400), 200);
  ok('an estimator that answers on 75 % misses gate A', j.missed.join() === 'A' && j.proposal === 'experimental', j);

  ok('the verdict of no data is NOT_RUN', verdictObject(judge(null, {})).status === 'NOT_RUN');
  const sample = verdictSample();
  ok('the verdict sample is a PASS with closed counts', sample.status === 'PASS' && sample.population.checked + sample.population.excluded === sample.population.eligible, sample);
  const m1 = PRIMARY.map((p) => ({ metric: p.metric, a: agreement(madeUpPairs(90, 'good'), 1, 50), j: { status: 'PASS', missed: [], reason: null } }));
  ok('a partial set is UNKNOWN, also when each gate passes', judge(m1, { challenge: 993, isleeps: 90 }).status === 'UNKNOWN');

  const listed = { a: ['1', '2'], b: ['1', '2'] };
  const steady = withPopulation(
    { a: 'a', b: 'b' },
    () => 7,
    (d) => listed[d]
  );
  ok('a set that does not change during the run is steady', steady.res === 7 && steady.moved.length === 0 && steady.files.a.files === 2, steady);
  const grown = withPopulation(
    { a: 'a', b: 'b' },
    () => listed.b.push('3'),
    (d) => listed[d]
  );
  ok('a set that gets a file during the run is named', grown.moved.join() === 'b', grown);
  ok('a set that changed is UNKNOWN, also when each gate passes', judge(m1, EXPECTED, ['isleeps']).status === 'UNKNOWN' && judge(m1, EXPECTED).status === 'PASS');

  const hea = parseHea('x 3 4 3\nx.mat 16+24 1000/mV 16 0 0 0 0 ECG\nx.mat 16+24 2(1)/uV 16 0 0 0 0 CHEST\nx.mat 16+24 1/uV 16 0 0 0 0 ABD');
  const buf = Buffer.alloc(24 + 18, 0x7f);
  [1000, 5, 7, -2000, 9, -32768, 0, 1, 8].forEach((v, i) => buf.writeInt16LE(v, 24 + 2 * i));
  const mat = readMatChannels(hea, buf, ['ECG', 'CHEST', 'ABD']).ch;
  ok(
    'the record reader skips 24 bytes, scales each channel and marks an absent sample',
    mat && mat.ECG.data.join() === '1,-2,0' && mat.CHEST.data.join() === '2,4,0' && Number.isNaN(mat.ABD.data[1]) && mat.ABD.data[2] === 8,
    mat && Object.values(mat).map((c) => Array.from(c.data))
  );
  ok('a record with no belt channel is refused by name', readMatChannels(hea, buf, ['NASAL']).why === 'no channel NASAL');
  const head = Buffer.alloc(768, ' '),
    put = (at, v) => head.write(String(v), at, 'latin1');
  [
    [236, 2],
    [244, 1],
    [252, 2],
    [256, 'Thorax'],
    [272, 'ECG 2'],
    [448, 'x'],
    [456, 'mV']
  ].forEach(([at, v]) => put(at, v));
  [
    [464, -1],
    [472, -2],
    [480, 1],
    [488, 2],
    [496, -100],
    [504, -100],
    [512, 100],
    [520, 100],
    [688, 1],
    [696, 2]
  ].forEach(([at, v]) => put(at, v));
  const data = Buffer.alloc(12);
  [50, 100, -100, 0, 1, 50].forEach((v, i) => data.writeInt16LE(v, 2 * i));
  const hd = edfHeader(head),
    edf = Buffer.concat([head, data]),
    ecg2 = hd && edfChannel(edf, hd, hd.signals[1]);
  ok(
    'the EDF reader finds a channel across blocks and scales it',
    ecg2 && ecg2.fs === 2 && ecg2.data.map((v) => Math.round(v * 1e9) / 1e9).join() === '2,-2,0.02,1' && hd.signals[1].unit === 'mV',
    ecg2 && Array.from(ecg2.data)
  );
  let threw = null;
  try {
    edfChannel(edf.subarray(0, 778), hd, hd.signals[0]);
  } catch (e) {
    threw = e.message;
  }
  ok('a short EDF file is refused', threw === 'short file', threw);
  put(192, 'EDF+D');
  ok('an EDF file with gaps between blocks is refused', edfHeader(head) === null);
  const holds = (names) => names.map((label) => ({ label }));
  ok('a respiratory inductance belt goes before the second thorax channel', firstSignal(holds(['Thorax', 'RIP Thorax']), ISLEEPS_LABELS.thorax).label === 'RIP Thorax');
  ok('a file with one thorax channel uses that channel', firstSignal(holds(['Flow Th', 'Thorax']), ISLEEPS_LABELS.thorax).label === 'Thorax');
  ok('an ECG unit that the tool does not know has no scale', ecgScale('mV') === 1000 && ecgScale('uV') === 1 && ecgScale('') === null);

  ok('no stamp, no data: the tool refuses', stampRefusal('/r', (f) => !f.endsWith('.sectigo.tsr')) !== null && stampRefusal('/r', () => true) === null);

  const ctx = makeStudyRealm();
  for (const r of [15, 18]) {
    const g = ctx.ECGDSP.genSynthetic({ durSec: 3900, fs: 200, respHz: r / 60, seed: 42 });
    const row = scoreRecord(ctx, {
      belts: [madeUpBelt(3900, 32, () => r, { noise: 0.2 }), madeUpBelt(3900, 32, () => r, { noise: 0.2, seed: 5 })],
      ecg: { fs: 200, data: Float64Array.from(g.int16) },
      pleth: { fs: 64, data: madeUpPulse(3900, 64, r) }
    });
    ok('the belts of a made-up night read ' + r + ' /min', Math.abs(row.ref - r) <= 0.3, row.ref);
    ok('the shipped ECG path reads ' + r + ' /min within 1.5', row.est.edrResp != null && Math.abs(row.est.edrResp - r) <= 1.5, row.est);
    ok('the shipped pulse path reads ' + r + ' /min within 0.5', row.est.ppgRespRate != null && Math.abs(row.est.ppgRespRate - r) <= 0.5, row.est);
    ok('epochs of both paths join the belt windows at ' + r + ' /min', row.epochs.ecg.length >= 12 && row.epochs.pleth.length >= 12, [row.epochs.ecg.length, row.epochs.pleth.length]);
  }
  const holed = { fs: 64, data: madeUpPulse(600, 64, 15) };
  holed.data[5] = NaN;
  const hr = scoreRecord(ctx, { belts: [madeUpBelt(600, 32, c12), madeUpBelt(600, 32, c12)], pleth: holed });
  ok('a signal with an absent sample is refused and is not a zero', hr.refusedInput.pleth === 'absent-samples' && hr.est.ppgRespRate === undefined, hr.refusedInput);
  console.log(fail ? '\n' + fail + ' of ' + (pass + fail) + ' selftests FAILED' : '\nall ' + pass + ' selftests passed');
  return fail ? 1 : 0;
}

/* ── main ────────────────────────────────────────────────────────────────────────────────────── */
const VALUED = ['--challenge', '--isleeps', '--smoke'];
const BOOLEAN = ['--selftest', '--verdict-sample', '--json'];
const f2 = (v) => (v == null ? 'none' : v.toFixed(2));
const rng = (c) => (c ? ' (' + f2(c[0]) + ' to ' + f2(c[1]) + ')' : '');

function printAgreement(name, a) {
  console.log('\n' + name + ': ' + a.n + ' records, ' + a.withReference + ' with a belt rate');
  if (!a.stats) return console.log('  too few records');
  const s = a.stats;
  console.log('  bias ' + f2(s.bias) + rng(a.ci.bias) + ', limits ' + f2(s.loa[0]) + ' to ' + f2(s.loa[1]));
  console.log('  mean error ' + f2(s.mae) + rng(a.ci.mae) + ', best constant ' + f2(s.constantMae) + ', gain ' + f2(s.gain) + rng(a.ci.gain));
  console.log('  within 2: ' + f2(s.within2) + ' %' + rng(a.ci.within2) + ', within 3: ' + f2(s.within3) + ' %, rank ' + f2(s.rho) + rng(a.ci.rho));
}

function main(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (VALUED.includes(argv[i])) i++;
    else if (!BOOLEAN.includes(argv[i])) {
      console.error(TOOL + ': unknown argument ' + argv[i] + '. Known: ' + VALUED.concat(BOOLEAN).join(' '));
      return 2;
    }
  }
  const has = (f) => argv.includes(f);
  const val = (f) => (has(f) ? argv[argv.indexOf(f) + 1] : null);
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  const json = has('--json'),
    dirs = { challenge: val('--challenge'), isleeps: val('--isleeps') };
  if (!has('--challenge') && !has('--isleeps')) {
    const v = verdictObject(judge(null, {}));
    console.log(json ? JSON.stringify(v, null, 2) : '⊘ NOT RUN: no set named. Give --challenge DIR and --isleeps DIR. A skip is not a pass.');
    return 0;
  }
  const no = stampRefusal();
  if (no) {
    console.error(TOOL + ': ' + no);
    return 2;
  }
  const sources = {};
  for (const [k, d] of Object.entries(dirs)) {
    if (!has('--' + k)) continue;
    if (!d || !existsSync(d)) {
      console.error(TOOL + ': --' + k + ' ' + d + ' does not exist');
      return 2;
    }
    sources[k] = k === 'challenge' ? challengeRecords(d) : isleepsRecords(d);
  }
  const limit = has('--smoke') ? Number(val('--smoke')) : Infinity;
  if (!(limit > 0) || (has('--smoke') && !Number.isInteger(limit))) {
    console.error(TOOL + ': --smoke needs a whole number above 0');
    return 2;
  }
  const roots = Object.fromEntries(Object.keys(sources).map((k) => [k, dirs[k]]));
  const { res, files, moved } = withPopulation(roots, () => runStudy(sources, { limit, log: (m) => console.error('  ' + m) }));
  if (has('--smoke')) {
    for (const [s, r] of Object.entries(res)) console.log(s + ': ' + r.found + ' opened, ' + r.rows.length + ' read, refused ' + JSON.stringify(r.refused) + '. No rate is printed.');
    return 0;
  }
  const sum = summarize(res),
    v = verdictObject(judge(sum.metrics, Object.fromEntries(Object.entries(res).map(([s, r]) => [s, r.found])), moved));
  const counts = Object.fromEntries(
    Object.entries(res).map(([s, r]) => {
      const why = {};
      for (const row of r.rows) for (const [k, n] of Object.entries(row.refusedMinutes)) tally(why, k, n);
      return [
        s,
        { found: r.found, read: r.rows.length, refused: r.refused, windows: r.rows.reduce((t, q) => t + q.windows, 0), keptWindows: r.rows.reduce((t, q) => t + q.kept, 0), refusedMinutes: why }
      ];
    })
  );
  if (json) console.log(JSON.stringify({ verdict: v, files, counts, ...sum }, null, 1));
  else {
    console.log('breathing-rate-study · the shipped breathing rates against two effort belts (br/min)');
    console.log('files before and after the run: ' + JSON.stringify(files));
    console.log(JSON.stringify(counts, null, 1));
    for (const m of sum.metrics) {
      printAgreement(m.metric + ' on ' + m.set, m.a);
      console.log('  ' + m.j.status + (m.j.reason ? ', ' + m.j.reason : '') + '. Proposed grade: ' + (m.j.proposal || 'none'));
    }
    for (const m of sum.second) printAgreement('no gate · ' + m.field + ' on ' + m.set, m.a);
    for (const e of sum.epochs) console.log('no gate · epochs · ' + e.name + ' on ' + e.set + ': ' + JSON.stringify(e.s));
    console.log('\n' + v.status + (v.reason ? ': ' + v.reason : ''));
  }
  return exitFor(v.status);
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
