#!/usr/bin/env node
/**
 * tools/oxydex-event-study.mjs — study 4 of briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md (Modrat)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DO THE OXYDEX EVENT INDICES AGREE WITH THE SCORING OF A SLEEP LABORATORY?
 *
 * The code under test is the shipped night function of `oxydex-dsp.js` (`processNight`), and the
 * shipped `OXY_DEFS.pbIndex` of `oxydex-cross.js`. The reference is the scoring that a technologist
 * wrote on the same recording. The pre-statement fixes the data, the references, the statistics, the
 * gates and the grade rule. This tool applies that text and nothing else.
 *
 *   node tools/oxydex-event-study.mjs --selftest
 *   node tools/oxydex-event-study.mjs --verdict-sample
 *   node tools/oxydex-event-study.mjs --challenge DIR --psg-audio DIR [--ucddb DIR] [--json]
 *   node tools/oxydex-event-study.mjs --challenge DIR --psg-audio DIR --smoke N
 *
 * WHAT THIS TOOL MUST NOT DO
 *   1 · IT MUST NOT READ A RECORD BEFORE THE STAMP. A run on data needs the pre-statement and its two
 *       stamp files. Without them the tool opens no record and exits 2.
 *   2 · IT MUST NOT COPY AN INDEX. Each index comes from the shipped code on the 1 Hz series.
 *   3 · IT MUST NOT FILL AN ABSENT SAMPLE. A saturation outside 50 to 100 % is absent and stays absent.
 *   4 · IT MUST NOT LET THE COUNT PASS FOR THE INDEX. Each index of H and P must order nights better
 *       than `odi4`. It must not read two primary sets as two tries: one proposal needs each set.
 *   5 · `--smoke` PRINTS NO INDEX AND NO CORRELATION. It prints time and counts.
 *   6 · IT MUST NOT HOLD TWO RECORDS. It reads one record, scores it and frees it.
 *
 * The self-test writes made-up files to a temporary folder and removes them. A run on data writes no
 * file. The tool downloads nothing. It prints pooled figures only, and no record name.
 */
import { readFileSync, existsSync, readdirSync, openSync, readSync, closeSync, fstatSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { parseHea } from './ecg-physionet-differential.mjs';
import { mulberry32, spearman } from './af-screen-rhythm-study.mjs';
import { parseWfdbAnnotations } from './stage-lab.mjs';
import { makeRealm } from './nsrr-oxydex-odi.mjs';
import { edfHeader, findFiles, firstSignal } from './breathing-rate-study.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { snapshotEntries, populationVerdict } from './corpus-scope-core.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { verify } from './pre-statement-stamp.mjs';

const require_ = createRequire(import.meta.url);
const DexBuild = require_('./build-core.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/oxydex-event-study.mjs';
/** The stamp gives the file its date. Until then this name matches no file, and each run on data refuses. */
export const PRE = 'pre-statements/2026-12-23-oxydex-event-indices-study.md';

export const SEED = 20261222;
export const BOOT = 2000;
export const MIN_RECORDS = 60;
export const MIN_REFERENCE_SHARE = 50; // percent of the read records that must have a reference

/** The sets of the pre-statement. `expected` is the count of records that the tool must find. */
export const SETS = Object.freeze({
  challenge: { role: 'primary', expected: 993 }, // 994 less the one record with a failed checksum
  'psg-audio': { role: 'primary', expected: 287 },
  ucddb: { role: 'secondary', expected: 25 }
});
/** `challenge`: one file of this record failed its checksum (docs/CORPUS-LOCATIONS.md). */
export const CHALLENGE_EXCLUDED = Object.freeze(['tr07-0231']);

/** The constants of the references. The pre-statement gives the reason of each one. */
export const REF = Object.freeze({
  LO: 50, // a saturation under 50 % is absent
  HI: 100, // a saturation over 100 % is absent
  BASE_SEC: 100, // the baseline is the maximum in the 100 s before the event end
  AFTER_SEC: 60, // the fixed window ends 60 s after the event end
  MIN_SLEEP_SAT_SEC: 4 * 3600, // the floor of valid saturation in scored sleep
  EPOCH_SEC: 30,
  PB_SCREEN: 10, // scored minutes of periodic breathing in one hour of sleep
  CENTRAL_SCREEN: 5, // central apnoeas in one hour of sleep, where a set scores no periodic breathing
  EPISODE_HALF: 0.5, // an episode is a hit when at least half of it lies inside the other scoring
  LATE_TOL: 0.15 // gate L
});

/** The rules of the pre-statement that hold a count or a share. No data chose a value. */
export const RULE = Object.freeze({
  GAIN_SMALL: 0.05, // gate C missed and the upper limit of the gain under this: the count says as much
  PB_SET_RECORDS: 20, // a set scores periodic breathing when this many records hold a scored episode
  CLASS_FLOOR: 20, // gate S needs this many positive records and this many negative records
  D_MIN_EVENTS: 20, // family D needs this many scored events and this many detected nadirs
  DRAW_DROP_MAX: 0.01, // an interval exists only when at most this share of its draws gave no value
  H_ABSENT_SHARE: 0.1 // H has no reference above this share of events with no baseline, or of absent window seconds
});

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
function median(a) {
  const s = Array.from(a).sort((x, y) => x - y),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function tally(counts, key, n = 1) {
  counts[key] = (counts[key] || 0) + n; // absence-ok: a tally starts at zero for a key not yet counted, never a measured value
}

/* ── the input path ──────────────────────────────────────────────────────────────────────────── */
/** Pure: the median of each second. A second with no sample inside `lo` to `hi` is `null`. */
export function to1Hz(data, fs, lo = REF.LO, hi = REF.HI) {
  if (!(fs >= 1)) return null;
  const n = Math.floor(data.length / fs),
    out = new Array(n).fill(null);
  for (const s of out.keys()) {
    const v = [];
    for (let i = Math.round(s * fs); i < Math.round((s + 1) * fs); i++) if (data[i] >= lo && data[i] <= hi) v.push(data[i]);
    if (v.length) out[s] = median(v);
  }
  return out;
}

/** Pure: one flag for each second, from `[{ startSec, sleep }]`. `null` stages make each second count. */
export function sleepMask(stages, durSec) {
  const m = new Uint8Array(durSec);
  if (!stages) return m.fill(1);
  const st = stages.slice().sort((a, b) => a.startSec - b.startSec);
  for (const [k, s] of st.entries()) {
    if (!s.sleep) continue;
    const to = k + 1 < st.length ? st[k + 1].startSec : durSec;
    m.fill(1, Math.max(0, Math.round(s.startSec)), Math.min(durSec, Math.max(0, Math.round(to))));
  }
  return m;
}

/* ── the references ──────────────────────────────────────────────────────────────────────────── */
const isBreathEvent = (e) => e.type === 'obstructive' || e.type === 'central' || e.type === 'mixed' || e.type === 'hypopnoea';

/**
 * Pure: the event-linked burden with a fixed window, in %·min for each hour.
 * The baseline of an event is the maximum saturation in the 100 s before its end (Azarbarzin 2019,
 * doi:10.1093/eurheartj/ehy624). The window is fixed, which is the stated difference from that paper.
 * A second inside two windows counts one time, with the larger deficit.
 */
export function refBurden(sp, events, hours) {
  const none = { value: null, used: 0, noBaseline: 0, windowSec: 0, absentSec: 0 };
  if (!(hours > 0)) return { ...none, why: 'no hour of sleep' };
  const deficit = new Float64Array(sp.length),
    inWindow = new Uint8Array(sp.length),
    breath = events.filter(isBreathEvent);
  let used = 0,
    noBaseline = 0;
  for (const e of breath) {
    const end = Math.floor(e.endSec);
    let base = null;
    for (let t = Math.max(0, end - REF.BASE_SEC); t <= Math.min(sp.length - 1, end); t++) if (sp[t] != null && (base == null || sp[t] > base)) base = sp[t];
    if (base == null) {
      noBaseline++;
      continue;
    }
    used++;
    for (let t = Math.max(0, Math.floor(e.startSec)); t <= Math.min(sp.length - 1, end + REF.AFTER_SEC); t++) {
      inWindow[t] = 1;
      if (sp[t] != null && base - sp[t] > deficit[t]) deficit[t] = base - sp[t];
    }
  }
  let windowSec = 0,
    absentSec = 0;
  for (const [t, w] of inWindow.entries()) {
    if (!w) continue;
    windowSec++;
    if (sp[t] == null) absentSec++;
  }
  /* An absent area is not a measured 0. Above the stated share the night has no H reference. */
  const counts = { used, noBaseline, windowSec, absentSec };
  if (breath.length && noBaseline / breath.length > RULE.H_ABSENT_SHARE) return { value: null, ...counts, why: 'events with no baseline' };
  if (windowSec && absentSec / windowSec > RULE.H_ABSENT_SHARE) return { value: null, ...counts, why: 'absent seconds in the event windows' };
  return { value: deficit.reduce((s, v) => s + v, 0) / 60 / hours, ...counts, why: null };
}

/** Pure: the share of scored events that start in the second half. No event, no share. */
export function refLateShare(events, durSec) {
  const ev = events.filter(isBreathEvent);
  return ev.length ? ev.filter((e) => e.startSec >= durSec / 2).length / ev.length : null;
}

function mark(intervals, durSec) {
  const m = new Uint8Array(durSec);
  for (const e of intervals) m.fill(1, Math.max(0, Math.round(e.startSec)), Math.min(durSec, Math.max(0, Math.round(e.endSec))));
  return m;
}

/** Pure: the two night references of periodic breathing, for each hour of sleep. */
export function refPeriodic(events, pb, hours, durSec) {
  if (!(hours > 0)) return { pbMinPerHour: null, centralPerHour: null };
  return { pbMinPerHour: mark(pb, durSec).reduce((s, v) => s + v, 0) / 60 / hours, centralPerHour: events.filter((e) => e.type === 'central').length / hours };
}

/** Pure: the share of episodes in `a` that lie at least half inside the episodes of `b`. */
export function hitShare(a, b, durSec) {
  if (!a.length) return null;
  const m = mark(b, durSec);
  let hits = 0;
  for (const e of a) {
    const s = Math.max(0, Math.round(e.startSec)),
      t = Math.min(durSec, Math.round(e.endSec));
    let inside = 0;
    for (let i = s; i < t; i++) inside += m[i];
    if (t > s && inside / (t - s) >= REF.EPISODE_HALF) hits++;
  }
  return hits / a.length;
}

/* ── the shipped path ────────────────────────────────────────────────────────────────────────── */
export function makeStudyRealm() {
  const ctx = makeRealm();
  for (const f of ['oxydex-registry.js', 'crossnight-envelope.js', 'oxydex-cross.js']) {
    vm.runInContext(DexBuild.classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  }
  const ns = ctx.OxyDex && (ctx.OxyDex._bare || ctx.OxyDex);
  if (!ns || typeof ns.processNight !== 'function') throw new Error(TOOL + ': processNight did not load');
  if (!ctx.OXYCross || !ctx.OXYCross.OXY_DEFS || typeof ctx.OXYCross.OXY_DEFS.pbIndex.get !== 'function') throw new Error(TOOL + ': OXY_DEFS.pbIndex did not load');
  return ctx;
}

/**
 * The shipped indices of one 1 Hz night. `sp` and `hr` hold `null` for an absent second.
 * The time axis starts at `t0Ms`; the self-test proves that the indices do not read the hour.
 */
export function shippedIndices(ctx, sp, hr, t0Ms = 0) {
  const ns = ctx.OxyDex._bare || ctx.OxyDex;
  const rows = sp.map((v, i) => ({ tMs: t0Ms + i * 1000, t: new Date(t0Ms + i * 1000), spo2: v == null ? null : Math.round(v), hr: hr && hr[i] != null ? Math.round(hr[i]) : null }));
  const n = ns.processNight(rows, 'study');
  if (!n) return { why: 'the shipped code gave no night' };
  const g = (o, k) => num(o ? o[k] : null);
  return {
    hypoxicBurden: g(n.hb, 'rate'),
    odi4: g(n.odi4, 'rate'),
    pbIndex: num(ctx.OXYCross.OXY_DEFS.pbIndex.get(n)),
    csScore: g(n.patScore, 'csScore'),
    clusteringIdx: g(n.slopes, 'clusteringIdx'),
    oscEpisodeCount: g(n.osc, 'episodeCount'),
    pbDivergeCount: g(n.cross, 'divergeCount'),
    dipSlope: g(n.slopes, 'meanDipSlope'),
    recoverySlope: g(n.slopes, 'meanRecSlope'),
    desatAsym: g(n.desatAsym, 'desatAsym'),
    nadirs: g(n.slopes, 'firstHalfNadirs') == null || g(n.slopes, 'lastHalfNadirs') == null ? null : n.slopes.firstHalfNadirs + n.slopes.lastHalfNadirs,
    episodes: (Array.isArray(n.oscEpisodes) ? n.oscEpisodes : [])
      .filter((e) => e && num(e.tMs) != null && num(e.windowSec) != null)
      .map((e) => ({ startSec: (e.tMs - t0Ms) / 1000, endSec: (e.tMs - t0Ms) / 1000 + e.windowSec }))
  };
}

/**
 * One record through the references and the shipped code. No figure leaves this function by name.
 * `rec` = { spo2: { data, fs }, pulse: { data, fs } | null, events, pb, stages | null } or { why }.
 */
export function scoreRecord(ctx, rec, t0Ms = 0) {
  if (rec.why) return { refused: rec.why };
  const sp = to1Hz(rec.spo2.data, rec.spo2.fs);
  if (!sp) return { refused: 'a saturation rate under 1 Hz' };
  const dur = sp.length,
    mask = sleepMask(rec.stages, dur);
  let sleepSec = 0,
    satSec = 0,
    anySat = false;
  for (const [s, v] of sp.entries()) {
    if (v != null) anySat = true;
    if (!mask[s]) continue;
    sleepSec++;
    if (v != null) satSec++;
  }
  /* One refusal, three causes, three names (Tern #21876, item 4). Their sum is the count of the one
     reason of note 1; the floor of 4 h and the range of 50 to 100 % do not move. */
  if (!anySat) return { refused: 'no saturation sample from 50 to 100 % in the record' };
  if (sleepSec < REF.MIN_SLEEP_SAT_SEC) return { refused: 'under 4 h of scored sleep' };
  if (satSec < REF.MIN_SLEEP_SAT_SEC) return { refused: 'under 4 h of valid saturation in scored sleep' };
  const hours = sleepSec / 3600,
    pb = rec.pb || [],
    burden = refBurden(sp, rec.events, hours),
    per = refPeriodic(rec.events, pb, hours, dur),
    hr = rec.pulse ? to1Hz(rec.pulse.data, rec.pulse.fs, 30, 200) : null;
  const est = shippedIndices(ctx, sp, hr, t0Ms);
  if (est.why) return { refused: est.why };
  const { episodes, ...indices } = est;
  return {
    ref: { burden: burden.value, lateShare: refLateShare(rec.events, dur), pbMinPerHour: per.pbMinPerHour, centralPerHour: per.centralPerHour },
    est: indices,
    scoredPb: pb.length,
    scoredEvents: rec.events.filter(isBreathEvent).length,
    noBaseline: burden.noBaseline,
    absentWindowSec: burden.absentSec,
    noBurdenWhy: burden.why,
    noStages: !rec.stages,
    level2: pb.length
      ? {
          shipped: episodes.length,
          scored: pb.length,
          hit: hitShare(episodes, pb, dur),
          found: hitShare(pb, episodes, dur),
          /* the chance level of a hit: the share of the night that the union of the scored episodes fills */
          scoredShare: mark(pb, dur).reduce((t, v) => t + v, 0) / dur,
          shippedShare: mark(episodes, dur).reduce((t, v) => t + v, 0) / dur
        }
      : null
  };
}

/* ── statistics ──────────────────────────────────────────────────────────────────────────────── */
/** Pure: the area under the curve of a score for a yes/no label. `null` when one class is empty. */
export function auc(scores, labels) {
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
  let pos = 0,
    rankSum = 0;
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1]] === scores[idx[i]]) j++;
    for (let k = i; k <= j; k++) {
      if (labels[idx[k]]) {
        pos++;
        rankSum += (i + j) / 2 + 1;
      }
    }
    i = j + 1;
  }
  const neg = idx.length - pos;
  return pos && neg ? (rankSum - (pos * (pos + 1)) / 2) / (pos * neg) : null;
}

function point(rows, opt) {
  const est = rows.map((r) => r.est),
    ref = rows.map((r) => r.ref),
    rho = spearman(est, ref),
    out = {
      rho,
      rhoOdi4: spearman(
        rows.map((r) => r.cmp),
        ref
      )
    };
  /* An absent correlation is not a correlation of 0: `null - x` is a number in this language. */
  out.gain = out.rho == null || out.rhoOdi4 == null ? null : out.rho - out.rhoOdi4;
  if (opt.screen != null) {
    const yes = ref.map((v) => v >= opt.screen);
    out.auc = auc(est, yes);
    out.positives = yes.filter(Boolean).length;
    out.negatives = yes.length - out.positives;
  }
  if (opt.limits) {
    const d = rows.map((r) => r.est - r.ref);
    out.bias = mean(d);
    const sd = d.length > 1 ? Math.sqrt(d.reduce((s, v) => s + (v - out.bias) ** 2, 0) / (d.length - 1)) : null;
    out.loa = sd == null ? null : [out.bias - 1.96 * sd, out.bias + 1.96 * sd];
    out.within = (100 * d.filter((v) => Math.abs(v) <= REF.LATE_TOL).length) / d.length;
  }
  return out;
}

const CI_KEYS = Object.freeze(['rho', 'rhoOdi4', 'gain', 'auc', 'bias']);

/** Pure: one row for each record, `{ ref, est, cmp }`. `cmp` is `odi4`. The interval resamples records. */
export function agreement(pairs, opt = {}, seed = SEED, B = BOOT) {
  const withRef = pairs.filter((p) => p.ref != null),
    rows = withRef.filter((p) => p.est != null && p.cmp != null);
  const out = { withReference: withRef.length, n: rows.length, answeredPct: withRef.length ? (100 * rows.length) / withRef.length : null };
  if (rows.length < 3) return { ...out, stats: null, ci: null };
  const rnd = mulberry32(seed),
    draws = {};
  for (let b = 0; b < B; b++) {
    const q = point(
      rows.map(() => rows[Math.floor(rnd() * rows.length)]),
      opt
    );
    for (const [k, v] of Object.entries(q)) {
      if (!CI_KEYS.includes(k) || !Number.isFinite(v)) continue;
      if (!draws[k]) draws[k] = [];
      draws[k].push(v);
    }
  }
  /* Paired draws: one draw of records gives the index, `odi4` and the gain. The interval is the percentile one.
     A draw with no value for a key is left out and counted. The dropped draws are not a random part of
     the draws, so above the stated share the key has no interval. */
  const stats = point(rows, opt),
    ci = {},
    droppedDraws = {};
  for (const k of CI_KEYS.filter((key) => key in stats)) {
    const v = draws[k] ? draws[k].sort((x, y) => x - y) : [];
    droppedDraws[k] = B - v.length;
    ci[k] = droppedDraws[k] / B > RULE.DRAW_DROP_MAX ? null : [v[Math.floor(0.025 * (v.length - 1))], v[Math.ceil(0.975 * (v.length - 1))]];
  }
  const zeros = { ref: rows.filter((r) => r.ref === 0).length, est: rows.filter((r) => r.est === 0).length },
    distinct = { ref: new Set(rows.map((r) => r.ref)).size, est: new Set(rows.map((r) => r.est)).size };
  const noAreaDraws = opt.screen != null ? droppedDraws.auc : null;
  return { ...out, zeros, distinct, droppedDraws, noAreaDraws, stats, ci };
}

/* ── the gates ───────────────────────────────────────────────────────────────────────────────── */
const lower = (a, k) => (a.ci && a.ci[k] ? a.ci[k][0] : null);
const upper = (a, k) => (a.ci && a.ci[k] ? a.ci[k][1] : null);
export const GATES = Object.freeze({
  A: { what: 'the index answers on at least 80 % of the records with a reference', ok: (a) => a.answeredPct >= 80 },
  R: { what: 'rank correlation at least 0.6, lower limit at least 0.4', ok: (a) => a.stats.rho >= 0.6 && lower(a, 'rho') >= 0.4 },
  C: { what: 'the gain over odi4 has a lower limit above 0', ok: (a) => lower(a, 'gain') > 0 },
  S: { what: 'area under the curve at least 0.80, lower limit at least 0.70', ok: (a) => a.stats.auc >= 0.8 && lower(a, 'auc') >= 0.7 },
  L: {
    what: 'the two 95 % limits of agreement lie within 0.15 of 0 (point value, no interval)',
    ok: (a) => Array.isArray(a.stats.loa) && a.stats.loa[0] >= -REF.LATE_TOL && a.stats.loa[1] <= REF.LATE_TOL
  }
});
/** The four metrics with gates, and the metrics with figures only. */
export const METRICS = Object.freeze([
  { metric: 'oxydex.hypoxicBurden', family: 'H', field: 'hypoxicBurden', gates: 'ARC' },
  { metric: 'oxydex.pbIndex', family: 'P', field: 'pbIndex', gates: 'ARCS' },
  { metric: 'oxydex.csScore', family: 'P', field: 'csScore', gates: 'ARCS' },
  /* no gate C for D: `odi4` is a rate and holds no time of the night, so each index would pass it */
  { metric: 'oxydex.clusteringIdx', family: 'D', field: 'clusteringIdx', gates: 'ARL' }
]);
export const FIGURES = Object.freeze([
  { family: 'P', field: 'oscEpisodeCount' },
  { family: 'P', field: 'pbDivergeCount' },
  { family: 'D', field: 'dipSlope' },
  { family: 'D', field: 'recoverySlope' },
  { family: 'D', field: 'desatAsym' }
]);

/** Pure: the gates and the grade proposal of one metric on one set. */
export function judgeMetric(a, read, gates, role = 'primary') {
  const refShare = read ? (100 * a.withReference) / read : 0;
  const no = (status, reason) => ({ status, missed: [], refShare, outcome: null, reason });
  if (role !== 'primary') return no('NOT_APPLICABLE', 'a secondary set gives figures and no gate');
  if (!a.stats || a.n < MIN_RECORDS) return no('UNDERPOWERED', a.n + ' records, the floor is ' + MIN_RECORDS);
  if (refShare < MIN_REFERENCE_SHARE) return no('UNKNOWN', 'a reference exists on ' + refShare.toFixed(0) + ' % of records');
  if (gates.includes('S') && !(a.stats.positives >= RULE.CLASS_FLOOR && a.stats.negatives >= RULE.CLASS_FLOOR))
    return no('UNKNOWN', 'gate S: ' + a.stats.positives + ' positive and ' + a.stats.negatives + ' negative records, the floor is ' + RULE.CLASS_FLOOR + ' of each');
  /* One value on each record gives no order of nights. That is a named outcome, and not "no gain". */
  /* No order of nights is no rank correlation, so each gate that reads one is missed. The FAIL then holds its missed gates. */
  if (a.distinct.est < 2) {
    const unread = gates.split('').filter((g) => g in GATE_INTERVAL);
    return { status: 'FAIL', missed: unread, refShare, outcome: 'no-answer', reason: 'the index did not answer: it has one value on each record, gate(s) missed: ' + unread.join(', ') };
  }
  if (a.distinct.ref < 2) return no('UNKNOWN', 'the reference has one value on each record');
  for (const [g, k] of Object.entries(GATE_INTERVAL)) {
    if (gates.includes(g) && !a.ci[k]) return no('UNKNOWN', 'no interval for ' + k + ': ' + a.droppedDraws[k] + ' draws gave no value, the limit is ' + 100 * RULE.DRAW_DROP_MAX + ' % of the draws');
  }
  const missed = gates.split('').filter((g) => !GATES[g].ok(a));
  /* A missed gate C is no proof of no gain. `no-gain` needs the upper limit of the gain under the stated small value. */
  const outcome = !missed.length ? 'met' : missed.includes('C') && upper(a, 'gain') != null && upper(a, 'gain') < RULE.GAIN_SMALL ? 'no-gain' : 'not-met';
  return { status: missed.length ? 'FAIL' : 'PASS', missed, refShare, outcome, reason: missed.length ? 'gate(s) missed: ' + missed.join(', ') : null };
}

/** The interval that each gate reads. Gate A and gate L read none. */
const GATE_INTERVAL = Object.freeze({ R: 'rho', C: 'gain', S: 'auc' });

/**
 * Pure: the one grade proposal of a metric, from its outcome on each primary set. `list` holds
 * `{ set, role, j }`. A set decides when its gates ran. The proposal needs the same outcome on each
 * set that decides, so a metric has one try and not two.
 */
export function proposeAcrossSets(list) {
  const deciding = list.filter((q) => q.role === 'primary' && q.j.outcome != null),
    kinds = Array.from(new Set(deciding.map((q) => q.j.outcome)));
  const out = (proposal, reason) => ({ proposal, reason, sets: deciding.map((q) => q.set + ': ' + q.j.outcome) });
  if (!deciding.length) return out(null, 'no primary set decides');
  if (kinds.length > 1) return out(null, 'not decided: the primary sets disagree');
  if (kinds[0] === 'met') return out('emerging', 'each gate is met on each primary set that decides');
  if (kinds[0] === 'no-gain') return out('heuristic', 'the gain over odi4 has an upper limit under ' + RULE.GAIN_SMALL + ' on each primary set that decides');
  if (kinds[0] === 'no-answer') return out(null, 'the index did not answer; the grade stays');
  return out(null, 'a gate is missed; the grade stays');
}

/** Pure: the verdict of one family on one set. A partial set is never a pass. */
export function judgeFamily(set, family, metrics, found, moved = false, expected = SETS[set].expected) {
  const scored = metrics.length ? Math.max(...metrics.map((m) => m.a.n)) : 0,
    eligible = found ? Math.max(expected, found) : expected,
    base = { set, family, scored, eligible, metrics };
  if (!found) return { ...base, status: 'NOT_RUN', reason: 'the set ' + set + ' was not read' };
  const by = (s) => metrics.filter((m) => m.j.status === s);
  const say = (l) => l.map((m) => m.metric + ': ' + m.j.reason).join('; ');
  if (moved) return { ...base, status: 'UNKNOWN', reason: 'the files of ' + set + ' changed during the run' };
  if (found !== expected) return { ...base, status: 'UNKNOWN', reason: 'partial data: ' + set + ' ' + found + ' of ' + expected };
  for (const s of ['NOT_APPLICABLE', 'FAIL', 'UNKNOWN', 'UNDERPOWERED']) if (by(s).length) return { ...base, status: s, reason: say(by(s)) };
  return { ...base, status: 'PASS', reason: null };
}

export function verdictObject(j, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'oxydex-event-study-' + j.family + '-' + j.set,
    status: j.status,
    scope: 'internal',
    population: { checked: j.scored, eligible: j.eligible, excluded: j.eligible - j.scored },
    criterion: { name: 'gates of the pre-statement missed by the metrics of family ' + j.family + ' on ' + j.set, threshold: 0, unit: 'gates', direction: 'lte' },
    /* NOT_RUN and NOT_APPLICABLE carry no result: the criterion does not bind (verdict contract).
       The status of each metric stays in `sets` of the output. Residue of the read of 2026-12-24: a
       secondary set gave NOT_APPLICABLE and the old test wrote a result, so makeVerdict threw after 5 h. */
    result:
      j.status === 'NOT_RUN' || j.status === 'NOT_APPLICABLE'
        ? null
        : {
            missed: j.metrics.reduce((s, m) => s + m.j.missed.length, 0),
            metrics: j.metrics.map((m) => ({ metric: m.metric, status: m.j.status, missed: m.j.missed, outcome: m.j.outcome }))
          },
    evidence: [TOOL, PRE],
    reason: j.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/** Pure: the figures of one set, from the rows of its records. */
export function summarize(set, res, seed = SEED, B = BOOT) {
  const rows = res.rows.filter((r) => !r.refused),
    role = SETS[set].role,
    withEpisode = rows.filter((r) => r.scoredPb > 0).length,
    scoresPb = withEpisode >= RULE.PB_SET_RECORDS,
    inD = (r) => r.scoredEvents >= RULE.D_MIN_EVENTS && r.est.nadirs != null && r.est.nadirs >= RULE.D_MIN_EVENTS,
    refOf = { H: (r) => r.ref.burden, P: (r) => (scoresPb ? r.ref.pbMinPerHour : r.ref.centralPerHour), D: (r) => (r.scoredEvents >= RULE.D_MIN_EVENTS ? r.ref.lateShare : null) },
    optOf = { H: {}, P: { screen: scoresPb ? REF.PB_SCREEN : REF.CENTRAL_SCREEN }, D: { limits: true } };
  /* Family D: gate A reads each record with enough scored events. An index over too few nadirs is no answer there. */
  const pairs = (family, field) => rows.map((r) => ({ ref: refOf[family](r), est: family === 'D' && !inD(r) ? null : r.est[field], cmp: r.est.odi4 }));
  const metrics = METRICS.map((m) => {
    const a = agreement(pairs(m.family, m.field), optOf[m.family], seed, B);
    return { ...m, set, a, j: judgeMetric(a, rows.length, m.gates, role) };
  });
  const cs = pairs('P', 'csScore').filter((p) => p.ref != null && p.est != null),
    yes = cs.filter((p) => p.ref >= optOf.P.screen),
    not = cs.filter((p) => p.ref < optOf.P.screen);
  const l2 = rows.filter((r) => r.level2),
    share = (k) => (l2.filter((r) => r.level2[k] != null).length ? mean(l2.filter((r) => r.level2[k] != null).map((r) => r.level2[k])) : null);
  return {
    set,
    role,
    periodicReference: scoresPb ? 'scored minutes of periodic breathing in one hour' : 'central apnoea index',
    recordsWithScoredEpisode: withEpisode,
    burdenWithNoReference: rows.filter((r) => r.noBurdenWhy).length,
    familyD: {
      entered: rows.filter(inD).length,
      fewScoredEvents: rows.filter((r) => r.scoredEvents < RULE.D_MIN_EVENTS).length,
      fewDetectedNadirs: rows.filter((r) => r.scoredEvents >= RULE.D_MIN_EVENTS && !inD(r)).length
    },
    metrics,
    figures: FIGURES.map((f) => {
      const p = pairs(f.family, f.field).filter((q) => q.ref != null && q.est != null);
      return {
        ...f,
        n: p.length,
        median: p.length ? median(p.map((q) => q.est)) : null,
        rho:
          p.length >= 3
            ? num(
                spearman(
                  p.map((q) => q.est),
                  p.map((q) => q.ref)
                )
              )
            : null
      };
    }),
    csScreen: {
      positives: yes.length,
      negatives: not.length,
      sensitivity: yes.length ? yes.filter((p) => p.est >= 1).length / yes.length : null,
      specificity: not.length ? not.filter((p) => p.est < 1).length / not.length : null
    },
    level2: { records: l2.length, hitShare: share('hit'), scoredShareOfNight: share('scoredShare'), foundShare: share('found'), shippedShareOfNight: share('shippedShare') },
    families: ['H', 'P', 'D'].map((f) =>
      judgeFamily(
        set,
        f,
        metrics.filter((m) => m.family === f),
        res.found,
        res.moved,
        res.expected ?? SETS[set].expected
      )
    )
  };
}

/** Made-up pairs. `mode` names the index. `near` is an index as good as `odi4` and not a copy of it. */
export function madeUpPairs(n, mode, seed = 7) {
  const rnd = mulberry32(seed),
    g = () => rnd() + rnd() + rnd() + rnd() - 2;
  return Array.from({ length: n }, () => {
    const ref = Math.abs(10 + 6 * g()),
      cmp = ref + 5 * g();
    return { ref, cmp, est: { good: ref + 0.5 * g(), count: cmp, noise: 10 + 6 * g(), silent: rnd() < 0.5 ? null : ref, near: ref + 5 * g() }[mode] };
  });
}

export function verdictSample() {
  const m = METRICS[0],
    a = agreement(madeUpPairs(SETS.challenge.expected, 'good'), {}, SEED, 200),
    j = judgeFamily('challenge', 'H', [{ ...m, a, j: judgeMetric(a, SETS.challenge.expected, m.gates) }], SETS.challenge.expected);
  return verdictObject(j, { commit: null, commitReason: '--verdict-sample: made-up pairs, no code identity claimed', at: '2026-12-22T00:00:00Z' });
}

/* ── the sets ────────────────────────────────────────────────────────────────────────────────── */
/** Read one channel of a WFDB `.mat` file in pieces. The other channels never reach memory. */
function matChannel(path, hea, c) {
  const s = hea.signals[c],
    m = /^16\+(\d+)$/.exec(s.format);
  if (!m) return { why: 'format ' + s.format };
  const off = Number(m[1]),
    step = Math.max(1, Math.round(hea.fs) * 600),
    x = new Float64Array(hea.nsamp),
    b = Buffer.alloc(step * hea.nsig * 2),
    fd = openSync(path, 'r');
  try {
    for (let s0 = 0; s0 < hea.nsamp; s0 += step) {
      const k = Math.min(step, hea.nsamp - s0);
      if (readSync(fd, b, 0, k * hea.nsig * 2, off + s0 * hea.nsig * 2) < k * hea.nsig * 2) return { why: 'short file' };
      for (let i = 0; i < k; i++) {
        const v = b.readInt16LE((i * hea.nsig + c) * 2);
        x[s0 + i] = v === -32768 ? NaN : (v - s.zero) / s.gain;
      }
    }
  } finally {
    closeSync(fd);
  }
  return { data: x, fs: hea.fs };
}

const CHALLENGE_TYPES = Object.freeze([
  [/^resp_centralapnea$/, 'central'],
  [/^resp_obstructiveapnea$/, 'obstructive'],
  [/^resp_mixedapnea$/, 'mixed'],
  [/^resp_hypopnea$/, 'hypopnoea'],
  [/^resp_cheynestokes/, 'pb']
]);
const typeOf = (table, name) => (table.find(([re]) => re.test(name)) || [])[1] || null;

/** Pure: the scoring of a `challenge` record from its annotations. `(name` opens and `name)` closes.
    A label with no bracket is a stage. A stage outside the five ends the sleep, and `otherStages`
    counts it (Tern #21876, item 2): before, the tool let the sleep run on past it. */
export function challengeScoring(anns, fs) {
  const open = new Map(),
    events = [],
    pb = [],
    stages = [],
    other = {},
    otherStages = {};
  for (const a of anns) {
    const aux = String(a.aux || '').trim(),
      sec = a.sample / fs;
    if (/^(W|N1|N2|N3|R)$/.test(aux)) stages.push({ startSec: sec, sleep: aux !== 'W' });
    else if (aux && !aux.startsWith('(') && !aux.endsWith(')')) {
      stages.push({ startSec: sec, sleep: false });
      tally(otherStages, aux);
    } else if (aux.startsWith('(')) open.set(aux.slice(1), sec);
    else if (aux.endsWith(')') && open.has(aux.slice(0, -1))) {
      const name = aux.slice(0, -1),
        type = typeOf(CHALLENGE_TYPES, name),
        e = { type, startSec: open.get(name), endSec: sec };
      open.delete(name);
      if (type === 'pb') pb.push(e);
      else if (type) events.push(e);
      else tally(other, name);
    }
  }
  return { events, pb, stages: stages.length ? stages : null, unclosed: open.size, other, otherStages };
}

function* challengeRecords(dir) {
  const base = existsSync(join(dir, 'training')) ? join(dir, 'training') : dir;
  for (const id of readdirSync(base).sort()) {
    const h = join(base, id, id + '.hea');
    if (!existsSync(h)) continue;
    if (CHALLENGE_EXCLUDED.includes(id)) {
      yield { excluded: 'a file of the record failed its checksum' };
      continue;
    }
    yield {
      load() {
        const hea = parseHea(readFileSync(h, 'latin1')),
          c = hea.signals.findIndex((s) => s.desc === 'SaO2'),
          ann = join(base, id, id + '.arousal');
        if (c < 0) return { why: 'no channel SaO2' };
        if (!existsSync(ann)) return { why: 'no scoring file' };
        const sc = challengeScoring(parseWfdbAnnotations(readFileSync(ann)), hea.fs);
        if (!sc.stages) return { why: 'no scored stage' };
        const spo2 = matChannel(join(base, id, id + '.mat'), hea, c);
        return spo2.why ? { why: spo2.why } : { spo2, pulse: null, ...sc };
      }
    };
  }
}

/** Read one EDF signal block by block. The other signals never reach memory. */
export function edfChannelFd(fd, hd, s) {
  if (fstatSync(fd).size < hd.dataAt + hd.blocks * hd.blockBytes) throw new Error('short file');
  const x = new Float64Array(hd.blocks * s.n),
    k = (s.pmax - s.pmin) / (s.dmax - s.dmin),
    b = Buffer.alloc(2 * s.n);
  for (let blk = 0; blk < hd.blocks; blk++) {
    readSync(fd, b, 0, b.length, hd.dataAt + blk * hd.blockBytes + s.pos);
    for (let i = 0; i < s.n; i++) x[blk * s.n + i] = s.pmin + (b.readInt16LE(2 * i) - s.dmin) * k;
  }
  return { data: x, fs: s.n / hd.blockSec };
}

export const LABELS = Object.freeze({ spo2: [/^SpO2$/i, /^SaO2$/i], pulse: [/^Pulse ?Rate$/i, /^PulseRate$/i, /^Pulse$/i, /^PR$/i] });

/** The saturation and the pulse rate of one EDF file, with the clock time of its start in seconds. */
function edfOximetry(path) {
  const fd = openSync(path, 'r');
  try {
    const h = Buffer.alloc(65536),
      head = h.subarray(0, readSync(fd, h, 0, h.length, 0)),
      hd = edfHeader(head);
    if (!hd) return { why: 'an EDF header that the tool cannot read' };
    const s = firstSignal(hd.signals, LABELS.spo2),
      p = firstSignal(hd.signals, LABELS.pulse),
      t = /^(\d\d)\.(\d\d)\.(\d\d)$/.exec(head.toString('latin1', 176, 184));
    if (!s) return { why: 'no saturation channel' };
    return { spo2: edfChannelFd(fd, hd, s), pulse: p ? edfChannelFd(fd, hd, p) : null, startOfDaySec: t ? +t[1] * 3600 + +t[2] * 60 + +t[3] : null };
  } finally {
    closeSync(fd);
  }
}

const attrs = (tag) => Object.fromEntries(Array.from(tag.matchAll(/(\w+)="([^"]*)"/g), (m) => [m[1], m[2]]));
const RML_TYPES = Object.freeze([
  [/^CentralApnea$/i, 'central'],
  [/^ObstructiveApnea$/i, 'obstructive'],
  [/^MixedApnea$/i, 'mixed'],
  [/Hypopnea$/i, 'hypopnoea'],
  [/Periodic|CheyneStokes/i, 'pb']
]);

/** Pure: the scoring of a `psg-audio` recording from its RML text. Times are seconds from the start. */
export function rmlScoring(text) {
  const events = [],
    pb = [],
    other = {};
  for (const m of text.matchAll(/<Event\b([^>]*)>/g)) {
    const a = attrs(m[1]),
      start = Number(a.Start),
      len = Number(a.Duration);
    if (a.Family !== 'Respiratory' || !Number.isFinite(start) || !Number.isFinite(len)) continue;
    const type = typeOf(RML_TYPES, (a.Type || '').replace(/[^A-Za-z]/g, '')),
      e = { type, startSec: start, endSec: start + len };
    if (type === 'pb') pb.push(e);
    else if (type) events.push(e);
    else tally(other, a.Type || 'no type');
  }
  /* The reference is what a technologist scored, so only `UserStaging` counts: a record without it is
     refused, and no machine stage enters (Tern #22567, F5 and F6). More than one staging block gives no
     single scoring. A stage outside the five ends the sleep, and `otherStages` counts it; a stage with
     no `Type` does the same as "no type" (F3). `NonREM4` of the old rules is sleep, as `NonREM3` (F4). */
  const users = Array.from(text.matchAll(/<UserStaging\b[^>]*?(?:\/>|>([\s\S]*?)<\/UserStaging>)/g), (u) => u[1] || ''),
    blocks = users.reduce((n, u) => n + Array.from(u.matchAll(/<(\w*Staging)\b[^>]*>/g)).length, 0),
    marks = Array.from((users[0] || '').matchAll(/<Stage\b([^>]*)>/g), (m) => attrs(m[1])),
    readable = (a) => /\S/.test(a.Start || '') && Number.isFinite(Number(a.Start)),
    otherStages = {},
    stages = marks.filter(readable).map((a) => {
      const known = /^(Wake|NonREM[1-4]|REM)$/i.test(a.Type || '');
      if (!known) tally(otherStages, a.Type || 'no type');
      return { startSec: Number(a.Start), sleep: known && !/^Wake$/i.test(a.Type) };
    });
  const out = { events, pb, stages: stages.length ? stages : null, other, otherStages };
  if (!users.length) out.why = 'no UserStaging block';
  else if (users.length > 1 || blocks > 1) out.why = 'more than one staging block in UserStaging';
  else if (!marks.every(readable)) out.why = 'a stage with no readable start';
  else if (!stages.length) out.why = 'no scored stage';
  return out;
}

/** Pure: the hour files of each recording, in order. `complete` is false when an hour is absent. */
export function joinHours(paths) {
  const by = new Map();
  for (const p of paths) {
    const m = /^(.*?)(?:\[(\d+)\])?\.edf$/i.exec(basename(p));
    if (!m) continue;
    const key = join(dirname(p), m[1]);
    if (!by.has(key)) by.set(key, []);
    by.get(key).push({ path: p, hour: m[2] == null ? 1 : Number(m[2]) });
  }
  return Array.from(by.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, f]) => {
      f.sort((a, b) => a.hour - b.hour);
      return { key, files: f.map((q) => q.path), complete: f.every((q, i) => q.hour === f[0].hour + i) };
    });
}

function joinSignal(parts) {
  if (parts.some((p) => !p) || new Set(parts.map((p) => p.fs)).size !== 1) return null;
  const x = new Float64Array(parts.reduce((s, p) => s + p.data.length, 0));
  let at = 0;
  for (const p of parts) {
    x.set(p.data, at);
    at += p.data.length;
  }
  return { data: x, fs: parts[0].fs };
}

/*
 * The layout is that of the set's own README: `V3/APNEA_EDF/<recording>/` holds the hour files and
 * `V3/APNEA_RML/<recording>.rml` holds the scoring of the medical team. `APNEA_RML_clean` is that
 * scoring after an automatic rejection of apnoeas, for 194 recordings; the tool does not read it,
 * because it is not the scoring of the laboratory. `V1` and `V2` are not read.
 */
function* psgAudioRecords(dir) {
  const base = existsSync(join(dir, 'V3')) ? join(dir, 'V3') : dir,
    edfDir = join(base, 'APNEA_EDF'),
    rmlDir = join(base, 'APNEA_RML');
  if (!existsSync(edfDir) || !existsSync(rmlDir)) return;
  for (const r of joinHours(findFiles(edfDir, /\.edf$/i))) {
    const rml = join(rmlDir, basename(r.key) + '.rml');
    yield {
      load() {
        if (!r.complete) return { why: 'an hour file is absent' };
        if (!existsSync(rml)) return { why: 'no scoring file' };
        const parts = r.files.map(edfOximetry),
          bad = parts.find((p) => p.why),
          spo2 = bad ? null : joinSignal(parts.map((p) => p.spo2));
        if (bad) return { why: bad.why };
        if (!spo2) return { why: 'the hour files do not share one rate' };
        return { spo2, pulse: joinSignal(parts.map((p) => p.pulse)), ...rmlScoring(readFileSync(rml, 'utf8')) };
      }
    };
  }
}

const UCDDB_TYPES = Object.freeze([
  [/^APNEA-C/i, 'central'],
  [/^APNEA-O/i, 'obstructive'],
  [/^APNEA-M/i, 'mixed'],
  [/^HYP/i, 'hypopnoea'],
  [/^(PB|CS)$/i, 'pb']
]);

/**
 * Pure: the scoring of a `ucddb` record. Each row starts with a clock time, then the type, the
 * periodic-breathing column and the length in seconds. A row with a mark in that column also counts
 * as periodic breathing for its length.
 */
export function ucddbScoring(eventText, stageText, startOfDaySec) {
  const events = [],
    pb = [],
    other = {};
  for (const line of eventText.split(/\r?\n/)) {
    const m = /^\s*(\d\d):(\d\d):(\d\d)\s+(\S+)\s+(\S+)\s+(\d+(?:\.\d+)?)\b/.exec(line);
    if (!m) continue;
    const start = (+m[1] * 3600 + +m[2] * 60 + +m[3] - startOfDaySec + 86400) % 86400,
      e = { type: typeOf(UCDDB_TYPES, m[4]), startSec: start, endSec: start + Number(m[6]) };
    if (e.type === 'pb') pb.push(e);
    else if (e.type) events.push(e);
    else tally(other, m[4]);
    if (e.type !== 'pb' && /^(PB|CS)$/i.test(m[5])) pb.push({ type: 'pb', startSec: e.startSec, endSec: e.endSec });
  }
  /* One line for each 30 s: 0 wake, 1 REM, 2 to 5 the stages of sleep, 6 and above not scored.
     Each line keeps its 30 s. A line that is not one digit from 0 to 5 is no sleep, and `otherStages`
     counts it; a deleted line moved each later epoch (Tern #22567, F1). Empty lines at the end of the
     file are no epochs, and a file with no epoch refuses the record (F2). The scores end 30 s after the
     start of the last line: a later second has no score, so it is no sleep (Tern #22612). */
  const otherStages = {},
    lines = stageText.trimEnd() ? stageText.trimEnd().split(/\r?\n/) : [],
    stages = lines.map((line, i) => {
      const l = line.trim();
      if (!/^[0-5]$/.test(l)) tally(otherStages, l ? 'stage ' + l : 'an empty line');
      return { startSec: i * REF.EPOCH_SEC, sleep: /^[1-5]$/.test(l) };
    });
  const out = { events, pb, stages: stages.length ? stages : null, other, otherStages };
  if (!stages.length) out.why = 'no scored stage';
  else stages.push({ startSec: lines.length * REF.EPOCH_SEC, sleep: false });
  return out;
}

function* ucddbRecords(dir) {
  for (const p of findFiles(dir, /\.(rec|edf)$/i)) {
    const stem = p.replace(/(_lifecard)?\.(rec|edf)$/i, '');
    if (/_lifecard\./i.test(p)) continue;
    yield {
      load() {
        if (!existsSync(stem + '_respevt.txt') || !existsSync(stem + '_stage.txt')) return { why: 'no scoring file' };
        const o = edfOximetry(p);
        if (o.why) return { why: o.why };
        if (o.startOfDaySec == null) return { why: 'no start time in the header' };
        return { spo2: o.spo2, pulse: o.pulse, ...ucddbScoring(readFileSync(stem + '_respevt.txt', 'latin1'), readFileSync(stem + '_stage.txt', 'latin1'), o.startOfDaySec) };
      }
    };
  }
}

const READERS = Object.freeze({ challenge: challengeRecords, 'psg-audio': psgAudioRecords, ucddb: ucddbRecords });

/** The files under one root, as paths from that root. */
function listFiles(root) {
  return findFiles(root, /\.(edf|rec|mat|rml|arousal|txt)$/i).map((p) => p.slice(root.length));
}

/** Read the named sets, one record at a time. `limit` is the count of records to load in each set. */
export function readSets(roots, ctx, limit = Infinity, readers = READERS) {
  const out = {};
  for (const [set, dir] of Object.entries(roots)) {
    const before = snapshotEntries(dir, { list: listFiles }),
      res = { found: 0, excluded: 0, rows: [], refused: {}, other: {}, otherStages: {}, sec: 0 },
      t0 = Date.now();
    for (const rec of readers[set](dir)) {
      if (rec.excluded) {
        res.excluded++;
        continue;
      }
      res.found++;
      if (res.rows.length >= limit) continue;
      let row;
      try {
        const loaded = rec.load();
        for (const [k, n] of Object.entries(loaded.other || {})) tally(res.other, k, n);
        for (const [k, n] of Object.entries(loaded.otherStages || {})) tally(res.otherStages, k, n);
        row = scoreRecord(ctx, loaded);
      } catch (e) {
        row = { refused: 'error: ' + String((e && e.message) || e).slice(0, 60) };
      }
      if (row.refused) tally(res.refused, row.refused);
      res.rows.push(row);
    }
    res.sec = (Date.now() - t0) / 1000;
    res.moved = populationVerdict(before, snapshotEntries(dir, { list: listFiles }), { tool: TOOL }).status !== 'PASS';
    out[set] = res;
  }
  return out;
}

/** The stamps must belong to the text (RESIDUE 2026-12-23-the-study-tools-do-not-compare-the-stamped-text-with-its-stamp).
    `verify` of pre-statement-stamp.mjs runs `openssl ts -verify` on each `.tsr` against the bytes of the text,
    and it sends nothing. Only a PASS lets the tool read a record; an edit after the stamp is a FAIL. */
export function stampDigestRefusal(p, check = verify) {
  const { verdict, rows } = check([p]);
  if (verdict.status === 'PASS') return null;
  const why = rows.length && rows[0].why.length ? rows[0].why.join('; ') : verdict.reason || 'openssl is absent';
  return 'the stamps do not verify against the text (' + verdict.status + ': ' + why + '), so the tool reads no record.';
}

export function stampRefusal(root = ROOT, exists = existsSync, check = verify) {
  const p = join(root, PRE);
  for (const f of [p, p + '.digicert.tsr', p + '.sectigo.tsr']) if (!exists(f)) return 'no file ' + f.slice(root.length + 1) + '. The pre-statement has no stamp, so the tool reads no record.';
  return stampDigestRefusal(p, check);
}

/* ── self-test: made-up signals and made-up files only ───────────────────────────────────────── */
/** A made-up night at 1 Hz: a flat 96 %, with dips of a triangle shape. Returns the planted area. */
function madeUpNight(hours, dips = []) {
  const n = hours * 3600,
    x = new Float64Array(n).fill(96);
  let area = 0;
  for (const d of dips) {
    for (let i = 0; i < d.len; i++) {
      const drop = Math.round(d.depth * (1 - Math.abs(2 * i - d.len + 1) / d.len));
      x[d.at + i] -= drop;
      area += drop / 60;
    }
  }
  return { x, area };
}

function writeEdf(path, signals, startClock = '22.00.00') {
  const ns = signals.length,
    blocks = Math.floor(signals[0].data.length / signals[0].fs),
    pad = (v, w) => String(v).padEnd(w).slice(0, w),
    col = (w, f) => signals.map((s) => pad(f(s), w)).join('');
  const head =
    pad('0', 8) +
    pad('made-up', 80) +
    pad('made-up', 80) +
    pad('01.01.26', 8) +
    pad(startClock, 8) +
    pad(256 * (ns + 1), 8) +
    pad('', 44) +
    pad(blocks, 8) +
    pad(1, 8) +
    pad(ns, 4) +
    col(16, (s) => s.label) +
    col(80, () => '') +
    col(8, () => '%') +
    col(8, () => 0) +
    col(8, () => 327.67) +
    col(8, () => 0) +
    col(8, () => 32767) +
    col(80, () => '') +
    col(8, (s) => s.fs) +
    col(32, () => '');
  const per = signals.reduce((t, s) => t + s.fs, 0),
    body = Buffer.alloc(blocks * per * 2);
  let at = 0;
  for (let b = 0; b < blocks; b++) {
    for (const s of signals) {
      for (let i = 0; i < s.fs; i++) {
        body.writeInt16LE(Math.round(s.data[b * s.fs + i] * 100), at);
        at += 2;
      }
    }
  }
  writeFileSync(path, Buffer.concat([Buffer.from(head, 'latin1'), body]));
}

function writeAnnotations(path, list) {
  const bytes = [];
  let t = 0;
  for (const a of list.slice().sort((p, q) => p.sample - q.sample)) {
    const d = a.sample - t;
    t = a.sample;
    bytes.push(0, 59 << 2, (d >> 16) & 255, (d >> 24) & 255, d & 255, (d >> 8) & 255, 0, 22 << 2);
    const s = Buffer.from(a.aux, 'latin1');
    bytes.push(s.length & 255, (63 << 2) | (s.length >> 8), ...s, ...(s.length & 1 ? [0] : []));
  }
  writeFileSync(path, Buffer.from([...bytes, 0, 0]));
}

export function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, got) => {
    if (cond) pass++;
    else fail++;
    console.log((cond ? '✓ ' : '✕ ') + name + (cond || got === undefined ? '' : ' — got ' + JSON.stringify(got)));
  };
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= tol;

  /* the input path */
  const hz = to1Hz([96, 97, 98, 0, 96, 250, 49, 101, 0, 90, 91, 200], 3);
  ok('the median of each second, and a sample outside 50 to 100 % is absent', hz[0] === 97 && hz[1] === 96 && hz[2] === null && hz[3] === 90.5, hz);
  ok('a rate under 1 Hz has no series', to1Hz([96, 96], 0.5) === null);
  const mask = sleepMask(
    [
      { startSec: 0, sleep: false },
      { startSec: 30, sleep: true },
      { startSec: 90, sleep: false }
    ],
    120
  );
  ok('the sleep flags follow the scored stages', mask[29] === 0 && mask[30] === 1 && mask[89] === 1 && mask[90] === 0);
  ok(
    'a set with no scored stage counts each second',
    sleepMask(null, 5).every((v) => v === 1)
  );

  /* the references */
  const ev = (type, startSec, endSec) => ({ type, startSec, endSec });
  const one = new Array(400).fill(96);
  for (let t = 200; t < 230; t++) one[t] = 92;
  ok('one dip of 4 % for 30 s is 2 %·min', near(refBurden(one, [ev('obstructive', 190, 210)], 1).value, 2, 1e-9));
  ok(
    'the baseline is the maximum in the 100 s before the event end',
    near(
      refBurden(
        one.map((v, t) => (t < 105 ? 99 : v)),
        [ev('obstructive', 190, 210)],
        1
      ).value,
      2,
      1e-9
    )
  );
  ok('a second inside two windows counts one time', near(refBurden(one, [ev('obstructive', 190, 210), ev('hypopnoea', 195, 215)], 1).value, 2, 1e-9));
  const holeOf = (n) =>
    refBurden(
      one.map((v, t) => (t >= 205 && t < 205 + n ? null : v)),
      [ev('obstructive', 190, 210)],
      1
    );
  ok('absent seconds under the stated share add no area and are counted', near(holeOf(5).value, (4 * 25) / 60, 1e-9) && holeOf(5).absentSec === 5 && holeOf(5).windowSec === 81, holeOf(5));
  ok('absent seconds above the stated share: the night has no H reference', holeOf(10).value === null && /absent seconds/.test(holeOf(10).why), holeOf(10));
  const noBase = refBurden(new Array(400).fill(null), [ev('obstructive', 190, 210)], 1);
  ok(
    'an event with no valid baseline is counted, and above the stated share the night has no H reference',
    noBase.noBaseline === 1 && noBase.used === 0 && noBase.value === null && /no baseline/.test(noBase.why)
  );
  const eleven = Array.from({ length: 11 }, (_, k) => ev('obstructive', 190 + k, 210 + k));
  ok(
    'one event of eleven with no baseline stays under the share, and the reference stays',
    refBurden(
      one.map((v, t) => (t < 100 ? null : v)),
      [ev('obstructive', 0, 60), ...eleven.slice(1)],
      1
    ).value !== null
  );
  ok('no hour of sleep, no burden', refBurden(one, [], 0).value === null);
  ok('three of four events start in the second half', refLateShare([ev('central', 10, 20), ev('mixed', 60, 70), ev('hypopnoea', 70, 80), ev('obstructive', 90, 99)], 100) === 0.75);
  ok('no scored event, no share', refLateShare([], 100) === null);
  const per = refPeriodic([ev('central', 10, 20), ev('central', 50, 60), ev('obstructive', 70, 80)], [ev('pb', 0, 1800), ev('pb', 900, 2700)], 2, 7200);
  ok('two scored episodes that overlap count each minute one time', near(per.pbMinPerHour, 22.5, 1e-9) && per.centralPerHour === 1, per);
  ok('an episode half inside the scoring is a hit, and less is not', hitShare([ev('x', 0, 100), ev('x', 150, 250)], [ev('pb', 50, 180)], 300) === 0.5);
  ok('no episode, no hit share', hitShare([], [ev('pb', 0, 9)], 10) === null);

  /* statistics */
  ok('the area under the curve of a perfect score is 1, and of ties is 0.5', auc([1, 2, 3, 4], [false, false, true, true]) === 1 && auc([1, 1, 1, 1], [false, true, false, true]) === 0.5);
  ok('one class alone has no area', auc([1, 2], [true, true]) === null);
  const N = SETS.challenge.expected,
    judgeOf = (mode, gates, opt = {}, n = N, read = n) => judgeMetric(agreement(madeUpPairs(n, mode), opt, SEED, 200), read, gates);
  const good = judgeOf('good', 'ARC');
  ok('a good index meets A, R and C, and the outcome is met', good.status === 'PASS' && good.outcome === 'met', good);
  const count = judgeOf('count', 'ARC');
  ok('an index that copies odi4 misses C with no gain, and the outcome is no-gain', count.missed.includes('C') && count.outcome === 'no-gain', count);
  const wide = judgeMetric(agreement(madeUpPairs(70, 'near'), {}, SEED, 200), 70, 'ARC');
  ok('a missed gate C with a wide interval is no proof of no gain, and the outcome is not-met', wide.missed.includes('C') && wide.outcome === 'not-met', wide);
  const noise = judgeOf('noise', 'ARC');
  ok('noise misses R', noise.status === 'FAIL' && noise.missed.includes('R'), noise);
  const silent = judgeOf('silent', 'ARC');
  ok('an index that answers on half of the records misses A', silent.missed.includes('A') && silent.outcome === 'not-met', silent);
  ok('under 60 records there is no proposal', judgeOf('good', 'ARC', {}, 59).status === 'UNDERPOWERED');
  ok('a reference on under half of the records is UNKNOWN', judgeOf('good', 'ARC', {}, N, 3 * N).status === 'UNKNOWN');
  ok('a secondary set has no gate', judgeMetric(agreement(madeUpPairs(25, 'good'), {}, SEED, 50), 25, 'ARC', 'secondary').status === 'NOT_APPLICABLE');
  const screen = agreement(madeUpPairs(N, 'good'), { screen: 10 }, SEED, 200),
    limits = agreement(
      madeUpPairs(N, 'good').map((p) => ({ ...p, ref: p.ref / 30, est: p.ref / 30 + 0.01 })),
      { limits: true },
      SEED,
      200
    );
  ok('a good index meets the screen gate', GATES.S.ok(screen), screen.stats);
  ok('the screen prints its two classes and the draws with no area', screen.stats.positives + screen.stats.negatives === N && screen.noAreaDraws === 0, screen.stats);
  const fewPos = judgeMetric(
    agreement(
      madeUpPairs(200, 'good').map((q, i) => ({ ...q, ref: i < 19 ? 50 : 1, est: i < 19 ? 50 : 1 + (i % 7) / 10, cmp: (i * 7) % 13 })),
      { screen: 10 },
      SEED,
      100
    ),
    200,
    'ARCS'
  );
  ok('under 20 positive records gate S gives UNKNOWN and no outcome', fewPos.status === 'UNKNOWN' && fewPos.outcome === null && /19 positive/.test(fewPos.reason), fewPos);
  const z = agreement(
    [0, 0, 0, 1, 2, 3].map((v, i) => ({ ref: v, est: i < 2 ? 0 : i, cmp: i })),
    {},
    SEED,
    20
  );
  ok('the result prints the count of records at 0 on each side', z.zeros.ref === 3 && z.zeros.est === 2, z.zeros);
  ok('tied values get the mean rank', near(spearman([1, 1, 2], [1, 1, 2]), 1, 1e-12) && near(spearman([0, 0, 0, 5], [0, 0, 0, 9]), 1, 1e-12));
  /* an absent correlation is not 0 */
  const flatIdx = madeUpPairs(70, 'good').map((q) => ({ ...q, est: 0 })),
    flatA = agreement(flatIdx, {}, SEED, 200),
    flatJ = judgeMetric(flatA, 70, 'ARC');
  ok('an index with one value on each record has no correlation and no gain', flatA.stats.rho === null && flatA.stats.gain === null && flatA.droppedDraws.gain === 200 && flatA.ci.gain === null, [
    flatA.stats,
    flatA.droppedDraws
  ]);
  ok(
    'and its outcome is "the index did not answer", not no-gain',
    flatJ.outcome === 'no-answer' && /did not answer/.test(flatJ.reason) && flatJ.status === 'FAIL' && flatJ.missed.join() === 'R,C',
    flatJ
  );
  /* 12 records, 2 with a value over 0: about 9 % of the draws hold only zeros */
  const mostZero = agreement(
    Array.from({ length: 12 }, (_, i) => ({ ref: 1 + i, cmp: 12 - i, est: i > 9 ? i : 0 })),
    {},
    SEED,
    400
  );
  ok(
    'a draw with one index value gives no gain, and the tool counts it for each key',
    mostZero.droppedDraws.gain > 4 && mostZero.droppedDraws.gain === mostZero.droppedDraws.rho && mostZero.droppedDraws.rhoOdi4 === 0,
    mostZero.droppedDraws
  );
  ok(
    'above 1 % of dropped draws the key has no interval, and a key with no dropped draw keeps it',
    mostZero.ci.gain === null && mostZero.ci.rho === null && Array.isArray(mostZero.ci.rhoOdi4),
    mostZero.ci
  );
  const noCi = judgeMetric({ ...agreement(madeUpPairs(70, 'good'), {}, SEED, 100), ci: { rho: [0.5, 0.9], gain: null }, droppedDraws: { rho: 0, gain: 9 } }, 70, 'ARC');
  ok('a gate with no interval gives UNKNOWN and no outcome', noCi.status === 'UNKNOWN' && noCi.outcome === null && /no interval for gain: 9 draws/.test(noCi.reason), noCi);
  const J = (outcome) => ({ outcome }),
    across = (a, b) =>
      proposeAcrossSets([
        { set: 'challenge', role: 'primary', j: J(a) },
        { set: 'psg-audio', role: 'primary', j: J(b) },
        { set: 'ucddb', role: 'secondary', j: J('met') }
      ]);
  ok('the gates met on each primary set: emerging', across('met', 'met').proposal === 'emerging');
  ok('the gates met on one primary set of two: not decided, no proposal', across('met', 'not-met').proposal === null && /not decided/.test(across('met', 'not-met').reason));
  ok('no gain on each primary set: heuristic, and on one of two: no proposal', across('no-gain', 'no-gain').proposal === 'heuristic' && across('no-gain', 'not-met').proposal === null);
  ok(
    'an index that did not answer on each primary set: no proposal, with that name',
    across('no-answer', 'no-answer').proposal === null && /did not answer/.test(across('no-answer', 'no-answer').reason)
  );
  ok('a primary set that does not decide leaves the answer to the other, and a secondary set never decides', across('met', null).proposal === 'emerging' && across(null, null).proposal === null);
  ok('an index 0.01 from the reference share meets gate L, and the bias reads 0.01', GATES.L.ok(limits) && near(limits.stats.bias, 0.01, 1e-9), limits.stats);
  const spread = agreement(
    madeUpPairs(N, 'good').map((q, i) => ({ ...q, ref: 0.5, est: 0.5 + (i % 25 === 0 ? 0.6 : 0) })),
    { limits: true },
    SEED,
    20
  );
  ok('gate L reads the limits of agreement and not a count: 96 % of records at 0 and 4 % at 0.6 miss it', !GATES.L.ok(spread) && spread.stats.within >= 95 && spread.stats.loa[1] > 0.15, spread.stats);
  ok(
    'an index 0.3 from the reference share misses gate L',
    !GATES.L.ok(
      agreement(
        madeUpPairs(N, 'good').map((p) => ({ ...p, ref: p.ref / 30, est: p.ref / 30 + 0.3 })),
        { limits: true },
        SEED,
        50
      )
    )
  );
  const twice = [5, 5, 6].map((seed) => JSON.stringify(agreement(madeUpPairs(80, 'good'), {}, seed, 100).ci));
  ok('the same seed gives the same interval, and a different seed does not', twice[0] === twice[1] && twice[0] !== twice[2]);

  /* the family verdict */
  const fam = (mode, found, moved) => {
    const m = METRICS[0],
      a = agreement(madeUpPairs(N, mode), {}, SEED, 100);
    return judgeFamily('challenge', 'H', [{ ...m, a, j: judgeMetric(a, N, m.gates) }], found, moved);
  };
  const stamp = { commit: null, commitReason: 'self-test', at: '2026-12-22T00:00:00Z' };
  ok('a full set and a good index is a PASS', verdictObject(fam('good', N), stamp).status === 'PASS');
  ok('a missed gate is a FAIL with its reason', /gate\(s\) missed: .*C/.test(verdictObject(fam('count', N), stamp).reason));
  ok('a partial set is UNKNOWN', verdictObject(fam('good', N - 1), stamp).status === 'UNKNOWN');
  ok('a set that changed during the run is UNKNOWN', verdictObject(fam('good', N, true), stamp).status === 'UNKNOWN');
  ok('a set that was not read is NOT_RUN', verdictObject(fam('good', 0), stamp).status === 'NOT_RUN');
  const sample = verdictSample();
  ok(
    'the sample verdict holds checked + excluded = eligible',
    sample.schema === 'tepna.verdict/1' && sample.population.checked + sample.population.excluded === sample.population.eligible,
    sample.population
  );
  const passCheck = () => ({ verdict: { status: 'PASS' }, rows: [] });
  ok('no stamp, no data: the tool refuses', stampRefusal('/r', (f) => !f.endsWith('.sectigo.tsr'), passCheck) !== null && stampRefusal('/r', () => true, passCheck) === null);
  {
    /* An edit after the stamp: a made-up text, stamped by no service, then a stub check that fails as verify does. */
    const failCheck = () => ({ verdict: { status: 'FAIL', reason: null }, rows: [{ why: ['digicert: the stamp does not verify against this file'] }] });
    const noOpenssl = () => ({ verdict: { status: 'NOT_RUN', reason: null }, rows: [] });
    const a = stampRefusal('/r', () => true, failCheck);
    const b = stampRefusal('/r', () => true, noOpenssl);
    ok('a text edited after its stamp: the three files exist and the tool still refuses', a !== null && /FAIL/.test(a) && /does not verify/.test(a), a);
    ok('no openssl: the tool cannot compare the stamp, so it refuses', b !== null && /NOT_RUN/.test(b), b);
  }
  {
    /* The real check on a made-up text with a stamp of a different text: verify must give FAIL. */
    const dir = mkdtempSync(join(tmpdir(), 'oxy-stamp-'));
    try {
      const real = join(ROOT, PRE);
      const fake = join(dir, basename(PRE));
      writeFileSync(fake, readFileSync(real, 'utf8') + '\nAn edit after the stamp.\n');
      for (const s of ['.digicert.tsr', '.sectigo.tsr']) writeFileSync(fake + s, readFileSync(real + s));
      const r = stampDigestRefusal(fake);
      ok('the real check: two true stamps of the text do not verify against an edited copy', r !== null && !/PASS/.test(r), r);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  ok('the pre-statement and its two stamps are in the repo, and they verify, so the tool does not refuse', stampRefusal() === null, stampRefusal());

  /* the rules of a set, on made-up rows */
  const rowOf = (k, o = {}) => ({
    ref: { burden: 1 + k, lateShare: (k % 10) / 10, pbMinPerHour: k % 3, centralPerHour: k % 5 },
    est: {
      hypoxicBurden: 1 + k,
      odi4: (k * 7) % 11,
      pbIndex: k % 3,
      csScore: k % 2,
      clusteringIdx: (k % 10) / 10,
      nadirs: 30,
      oscEpisodeCount: 1,
      pbDivergeCount: 1,
      dipSlope: 1,
      recoverySlope: 1,
      desatAsym: 1
    },
    scoredPb: 0,
    scoredEvents: 30,
    noBaseline: 0,
    noBurdenWhy: null,
    level2: null,
    ...o
  });
  const setOf = (rows) => summarize('ucddb', { rows, found: rows.length, moved: false }, SEED, 10);
  const nineteen = setOf(Array.from({ length: 40 }, (_, k) => rowOf(k, { scoredPb: k < 19 ? 1 : 0 }))),
    twenty = setOf(Array.from({ length: 40 }, (_, k) => rowOf(k, { scoredPb: k < 20 ? 1 : 0 })));
  ok(
    'a set scores periodic breathing from 20 records with an episode, and not from 19',
    nineteen.periodicReference === 'central apnoea index' && twenty.periodicReference.startsWith('scored minutes')
  );
  const dSet = setOf(Array.from({ length: 40 }, (_, k) => rowOf(k, k < 5 ? { scoredEvents: 19 } : k < 8 ? { est: { ...rowOf(k).est, nadirs: 19 } } : {})));
  ok(
    'family D: gate A reads each record with 20 scored events, and the statistics read those with 20 detected nadirs also',
    dSet.familyD.entered === 32 &&
      dSet.familyD.fewScoredEvents === 5 &&
      dSet.familyD.fewDetectedNadirs === 3 &&
      dSet.metrics.find((m) => m.family === 'D').a.withReference === 35 &&
      dSet.metrics.find((m) => m.family === 'D').a.n === 32 &&
      near(dSet.metrics.find((m) => m.family === 'D').a.answeredPct, (100 * 32) / 35, 1e-9),
    dSet.familyD
  );
  ok('family D has no gate C', METRICS.find((m) => m.family === 'D').gates === 'ARL');

  /* the scoring formats, on made-up text */
  const ch = challengeScoring(
    [
      { sample: 0, aux: 'W' },
      { sample: 600, aux: 'N2' },
      { sample: 2000, aux: '(resp_centralapnea' },
      { sample: 2400, aux: 'resp_centralapnea)' },
      { sample: 3000, aux: '(arousal_rera' },
      { sample: 3100, aux: 'arousal_rera)' },
      { sample: 4000, aux: '(resp_cheynestokesbreath' },
      { sample: 9000, aux: 'resp_cheynestokesbreath)' },
      { sample: 9500, aux: '(resp_hypopnea' }
    ],
    10
  );
  ok(
    'a challenge record gives its events, its episodes, its stages and its open event',
    ch.events.length === 1 && ch.events[0].type === 'central' && ch.events[0].endSec === 240 && ch.pb.length === 1 && ch.stages.length === 2 && ch.unclosed === 1 && ch.other.arousal_rera === 1,
    ch
  );
  const rml = rmlScoring(
    '<UserStaging><NeuroAdultAASMStaging><Stage Type="Wake" Start="0" /><Stage Type="NonREM2" Start="300" /></NeuroAdultAASMStaging></UserStaging>' +
      '<Event Family="Respiratory" Type="Obstructive Apnea" Start="400.5" Duration="20"></Event><Event Family="Respiratory" Type="Hypopnea" Start="500" Duration="30" />' +
      '<Event Family="Respiratory" Type="PeriodicRespiration" Start="600" Duration="900" /><Event Family="Neuro" Type="Arousal" Start="1" Duration="3" /><Event Family="Respiratory" Type="Snore" Start="2" Duration="1" />'
  );
  ok(
    'an RML text gives its events, its episodes and its stages',
    rml.events.length === 2 && rml.events[0].endSec === 420.5 && rml.pb.length === 1 && rml.stages[1].sleep === true && rml.stages[0].sleep === false && rml.other.Snore === 1,
    rml
  );
  const uc = ucddbScoring('Time Type PB/CS Duration\n23:59:50 HYP-C - 20 91 3\n00:10:00 APNEA-O PB 30 88 5\n00:20:00 PB - 600\n', '0\n0\n2\n1\n7\n', 23 * 3600 + 3000);
  ok(
    'a ucddb text gives its events past midnight, its episodes and its stages',
    uc.events.length === 2 && uc.events[0].startSec === 590 && uc.events[1].type === 'obstructive' && uc.pb.length === 2 && uc.stages[2].sleep && !uc.stages[4].sleep,
    uc
  );
  ok('a ucddb digit outside 0 to 5 is counted as a stage outside the five', uc.otherStages['stage 7'] === 1 && Object.keys(uc.otherStages).length === 1, uc.otherStages);

  /* Tern #21876, items 1 to 3: the reader on made-up text. Each leg failed on the tool of note 1. */
  const heaSig = (g) => {
    try {
      return parseHea('rec 2 200 1000\nrec.mat 16 ' + g + ' 16 0 0 0 0 SaO2\nrec.mat 16 100(0)/mV 16 0 0 0 0 ECG\n').signals[0];
    } catch (e) {
      return { threw: String(e.message) };
    }
  };
  const g1 = heaSig('6.5535e+02(-32768)/%');
  ok('1 · parseHea reads the gain 6.5535e+02(-32768)/% as 655.35 with the zero -32768', g1.gain === 655.35 && g1.zero === -32768, g1);
  ok('1 · parseHea reads a capital E', heaSig('6.5535E2(0)/%').gain === 655.35, heaSig('6.5535E2(0)/%'));
  ok('1 · a gain that parseHea cannot read in full is refused by name', heaSig('6.5x5(0)/%').threw === 'a gain that the tool cannot read in full', heaSig('6.5x5(0)/%'));
  ok(
    '1 · CONTROL · the gains 100(0)/%, 200/mV and 200 keep their value',
    heaSig('100(0)/%').gain === 100 && heaSig('100(0)/%').zero === 0 && heaSig('200/mV').gain === 200 && heaSig('200').gain === 200,
    [heaSig('100(0)/%'), heaSig('200/mV')]
  );
  const chX = challengeScoring(
    [
      { sample: 0, aux: 'W' },
      { sample: 200, aux: 'N2' },
      { sample: 400, aux: 'undefined' }
    ],
    1
  );
  ok(
    '2 · a challenge label outside the five ends the sleep and is counted',
    chX.stages.length === 3 && chX.stages[2].startSec === 400 && chX.stages[2].sleep === false && chX.otherStages.undefined === 1,
    chX
  );
  ok('2 · CONTROL · the challenge record above counts no stage outside the five', Object.keys(ch.otherStages).length === 0, ch.otherStages);
  const rmlStages = (t) =>
    '<UserStaging><NeuroAdultAASMStaging><Stage Type="Wake" Start="0" /><Stage Type="NonREM2" Start="300" /><Stage Type="' + t + '" Start="600" /></NeuroAdultAASMStaging></UserStaging>';
  const rX = rmlScoring(rmlStages('Artifact'));
  ok('2 · an RML stage outside the five ends the sleep and is counted', rX.stages[2].sleep === false && rX.otherStages.Artifact === 1, rX);
  const rR = rmlScoring(rmlStages('REM'));
  ok('2 · CONTROL · an RML REM stays sleep and counts nothing', rR.stages[2].sleep === true && Object.keys(rR.otherStages).length === 0, rR);
  const rTwo = rmlScoring(
    '<UserStaging><NeuroAdultAASMStaging><Stage Type="Wake" Start="0" /><Stage Type="NonREM2" Start="300" /></NeuroAdultAASMStaging><NeuroAdultAASMStaging><Stage Type="NotScored" Start="0" /></NeuroAdultAASMStaging></UserStaging>'
  );
  ok('3 · two blocks in UserStaging refuse the record by name', rTwo.why === 'more than one staging block in UserStaging', rTwo.why);
  ok('3 · CONTROL · one block in UserStaging refuses nothing', rR.why === undefined && rml.why === undefined, [rR.why, rml.why]);
  /* Tern #22567: the six repairs of the stage readers. */
  const st = (t, at) => '<Stage Type="' + t + '" Start="' + at + '" />',
    block = (x) => '<NeuroAdultAASMStaging>' + x + '</NeuroAdultAASMStaging>',
    user = (x) => '<UserStaging>' + block(x) + '</UserStaging>',
    machine = (x) => '<MachineStaging>' + block(x) + '</MachineStaging>',
    asleepSec = (q, dur) => sleepMask(q.stages, dur).reduce((t, v) => t + v, 0),
    slept = st('NonREM2', 0);
  const f1 = ucddbScoring('', ['W', '', '10', '2', '2', '6', '0', '', ''].join('\n'), 0);
  ok('F1 · each ucddb line keeps its 30 s', f1.stages.length === 8 && f1.stages.find((q) => q.sleep).startSec === 90 && asleepSec(f1, 300) === 60, f1.stages);
  ok('F1 · each ucddb line outside 0 to 5 is counted', JSON.stringify(f1.otherStages) === '{"stage W":1,"an empty line":1,"stage 10":1,"stage 6":1}', f1.otherStages);
  ok(
    'F1 · the digits 1 to 5 are sleep, and 0 and 6 to 9 are not',
    ucddbScoring('', '0123456789'.split('').join('\n'), 0)
      .stages.map((q) => +q.sleep)
      .join('') === '01111100000'
  );
  ok('F1 · a ucddb file with CRLF ends reads the same', JSON.stringify(ucddbScoring('', '0\r\n2\r\n\r\n', 0).stages) === JSON.stringify(ucddbScoring('', '0\n2\n', 0).stages));
  const f1End = ucddbScoring('', new Array(480).fill('2').join('\n') + '\n', 0);
  ok(
    'F1 · the ucddb scores end after the last line: 4 h of lines beside 8 h give 4 h',
    asleepSec(f1End, 8 * 3600) === 4 * 3600 && Object.keys(f1End.otherStages).length === 0,
    asleepSec(f1End, 8 * 3600)
  );
  ok('F1 · a ucddb stage file longer than the recording stops at its end', asleepSec(f1End, 3 * 3600) === 3 * 3600 && sleepMask(f1End.stages, 3 * 3600).length === 3 * 3600);
  ok('F2 · an empty ucddb stage file refuses the record', ucddbScoring('', '\n \n', 0).why === 'no scored stage' && uc.why === undefined, uc.why);
  ok(
    'F2 · an empty UserStaging refuses the record, also beside machine stages',
    ['<UserStaging></UserStaging>', '<UserStaging/>', user('')].every((t) => rmlScoring(t + machine(slept)).why === 'no scored stage')
  );
  const f3 = rmlScoring(user(slept + '<Stage Start="300" />'));
  ok('F3 · a stage with no type ends the sleep and is counted', f3.why === undefined && asleepSec(f3, 900) === 300 && f3.otherStages['no type'] === 1, f3);
  ok(
    'F3 · a stage with no readable start refuses the record',
    [st('Wake', '0:05:00'), st('Wake', ''), '<Stage Type="Wake" />'].every((t) => rmlScoring(user(slept + t)).why === 'a stage with no readable start')
  );
  const f4 = rmlScoring(user(st('NonREM4', 0) + st('Wake', 300)));
  ok('F4 · NonREM4 is sleep and is not counted', asleepSec(f4, 900) === 300 && Object.keys(f4.otherStages).length === 0, f4);
  ok(
    'F5 · a record with no UserStaging is refused, and no machine stage enters',
    [machine(slept), slept, ''].every((t) => rmlScoring(t).why === 'no UserStaging block' && rmlScoring(t).stages === null)
  );
  const f6 = rmlScoring(user(slept + st('Wake', 300)).replace('<UserStaging>', '<UserStaging id="1">') + machine(st('NonREM2', 330)));
  ok('F6 · a UserStaging tag with an attribute is read, and the machine stages are not', f6.why === undefined && f6.stages.length === 2 && asleepSec(f6, 900) === 300, f6);
  ok('3 · two UserStaging parts with one staging block in total refuse the record', rmlScoring(user(slept) + '<UserStaging></UserStaging>').why === 'more than one staging block in UserStaging');

  const jh = joinHours(['/d/a[002].edf', '/d/a[001].edf', '/d/b[001].edf', '/d/b[003].edf', '/d/c.edf']);
  ok('the hour files join in order, and an absent hour is seen', jh[0].complete && jh[0].files[0] === '/d/a[001].edf' && !jh[1].complete && jh[2].complete, jh);

  /* the known answers of the pre-statement, through the shipped code */
  const ctx = makeStudyRealm();
  const flat = scoreRecord(ctx, { spo2: { data: madeUpNight(5).x, fs: 1 }, pulse: null, events: [], pb: [], stages: null });
  ok('a flat night with no event: the burden reads 0 events, and the share refuses', flat.ref.burden === 0 && flat.ref.lateShare === null && flat.ref.pbMinPerHour === 0, flat.ref);
  ok('a flat night: the shipped code reads no desaturation', flat.est.odi4 === 0 && flat.est.hypoxicBurden === 0, flat.est);

  const dips = [900, 4500, 8100, 11700, 12600, 13500, 14400, 15300, 16200, 17100, 18000, 18900].map((at) => ({ at: at + 10, len: 40, depth: 6 })),
    night = madeUpNight(6, dips),
    events = dips.map((d) => ev('obstructive', d.at - 10, d.at + 20)),
    rec = { spo2: { data: night.x, fs: 1 }, pulse: null, events, pb: [], stages: null },
    row = scoreRecord(ctx, rec);
  ok('planted dips: the reference burden equals the planted area within 1 %', near(row.ref.burden, night.area / 6, 0.01 * (night.area / 6)), [row.ref.burden, night.area / 6]);
  ok('planted dips: the reference share equals the planted share', row.ref.lateShare === 0.75, row.ref.lateShare);
  ok('planted dips: the shipped code answers each index of H and D', row.est.hypoxicBurden > 0 && row.est.odi4 > 0 && row.est.clusteringIdx != null, row.est);
  /* Tern #21876, item 4: three causes of the one refusal of note 1, each by its own name. */
  const flatAt = (h, v) => ({ data: new Float64Array(h * 3600).fill(v), fs: 1 }),
    asleep = [{ startSec: 0, sleep: true }],
    halfLow = flatAt(6, 95).data.map((v, i) => (i < 3 * 3600 ? 30 : v));
  ok(
    '4 · no sample from 50 to 100 % has its own reason',
    scoreRecord(ctx, { spo2: flatAt(6, 30), pulse: null, events: [], pb: [], stages: asleep }).refused === 'no saturation sample from 50 to 100 % in the record'
  );
  ok(
    '4 · under 4 h of scored sleep has its own reason',
    scoreRecord(ctx, {
      spo2: flatAt(6, 95),
      pulse: null,
      events: [],
      pb: [],
      stages: [
        { startSec: 0, sleep: true },
        { startSec: 3 * 3600, sleep: false }
      ]
    }).refused === 'under 4 h of scored sleep'
  );
  ok(
    '4 · 6 h of sleep with 3 h of valid saturation keeps the reason of note 1',
    scoreRecord(ctx, { spo2: { data: halfLow, fs: 1 }, pulse: null, events: [], pb: [], stages: asleep }).refused === 'under 4 h of valid saturation in scored sleep'
  );
  const until = (sec) => scoreRecord(ctx, { spo2: flatAt(6, 95), pulse: null, events: [], pb: [], stages: [...asleep, { startSec: sec, sleep: false }] }).refused;
  ok('4 · exactly 4 h of scored sleep passes, and 1 s less does not', until(4 * 3600) === undefined && until(4 * 3600 - 1) === 'under 4 h of scored sleep', until(4 * 3600));
  ok('4 · CONTROL · 6 h of sleep at 95 % is no refusal', scoreRecord(ctx, { spo2: flatAt(6, 95), pulse: null, events: [], pb: [], stages: asleep }).refused === undefined);
  const later = scoreRecord(ctx, rec, Date.UTC(2026, 0, 1, 22, 0, 0));
  ok('the shipped indices do not read the hour of the start', JSON.stringify(later.est) === JSON.stringify(row.est), later.est);
  ok(
    'under 4 h of valid saturation in scored sleep, the record has no result',
    scoreRecord(ctx, {
      ...rec,
      stages: [
        { startSec: 0, sleep: true },
        { startSec: 3 * 3600, sleep: false }
      ]
    }).refused !== undefined
  );
  ok('a record that a reader refused keeps its reason', scoreRecord(ctx, { why: 'no scoring file' }).refused === 'no scoring file');

  const cyc = [];
  for (let at = 4 * 3600; at < 5 * 3600; at += 60) cyc.push({ at, len: 40, depth: 5 });
  const pbNight = madeUpNight(6, cyc),
    scored = [ev('pb', 4 * 3600, 5 * 3600)],
    pbRec = { spo2: { data: pbNight.x, fs: 1 }, pulse: { data: new Float64Array(6 * 3600).fill(60), fs: 1 }, events: [], pb: scored, stages: null },
    pbRow = scoreRecord(ctx, pbRec);
  ok('a planted 60 s cycle for one hour: the reference reads that hour', near(pbRow.ref.pbMinPerHour, 10, 1e-9), pbRow.ref);
  ok('the shipped code finds an episode inside the scored hour', pbRow.level2 && pbRow.level2.shipped >= 1 && pbRow.level2.hit === 1 && pbRow.level2.found === 1, pbRow.level2);
  const moved = scoreRecord(ctx, { ...pbRec, pb: [ev('pb', 3600, 2 * 3600)] });
  ok('the same night with the scoring moved to a different hour: the hit share falls to 0', moved.level2 && moved.level2.hit === 0 && moved.level2.found === 0, moved.level2);

  /* the readers, on made-up files */
  const dir = mkdtempSync(join(tmpdir(), 'oxydex-event-study-'));
  try {
    const fs = 2,
      up = (x) => Float64Array.from({ length: x.length * fs }, (_, i) => x[Math.floor(i / fs)]);
    /* challenge: one record with the planted dips, one record with no scoring file, one excluded record */
    for (const id of ['tr00-0001', 'tr00-0002', CHALLENGE_EXCLUDED[0]]) {
      mkdirSync(join(dir, 'ch', 'training', id), { recursive: true });
      const x = up(night.x),
        mat = Buffer.alloc(24 + x.length * 4);
      for (const [i, v] of x.entries()) {
        mat.writeInt16LE(Math.round(v * 100), 24 + i * 4);
        mat.writeInt16LE(-32768, 24 + i * 4 + 2);
      }
      writeFileSync(join(dir, 'ch', 'training', id, id + '.mat'), mat);
      writeFileSync(join(dir, 'ch', 'training', id, id + '.hea'), id + ' 2 ' + fs + ' ' + x.length + '\n' + id + '.mat 16+24 100(0)/% 16 0 0 0 0 SaO2\n' + id + '.mat 16+24 1/mV 16 0 0 0 0 ECG\n');
      if (id !== 'tr00-0002') {
        writeAnnotations(join(dir, 'ch', 'training', id, id + '.arousal'), [
          { sample: 0, aux: 'N2' },
          ...events.flatMap((e) => [
            { sample: e.startSec * fs, aux: '(resp_obstructiveapnea' },
            { sample: e.endSec * fs, aux: 'resp_obstructiveapnea)' }
          ])
        ]);
      }
    }
    /* psg-audio: one recording of six hour files, and one recording with an absent hour */
    const pa = join(dir, 'pa', 'V3');
    for (const d of ['APNEA_EDF/rec1', 'APNEA_EDF/rec2', 'APNEA_RML', 'APNEA_RML_clean']) mkdirSync(join(pa, d), { recursive: true });
    mkdirSync(join(dir, 'pa', 'V1', 'APNEA_EDF', 'rec9'), { recursive: true });
    for (let h = 0; h < 6; h++) {
      const cut = (x) => ({ data: up(x.subarray(h * 3600, (h + 1) * 3600)), fs });
      writeEdf(join(pa, 'APNEA_EDF', 'rec1', 'rec1[00' + (h + 1) + '].edf'), [
        { label: 'Mic', ...cut(new Float64Array(6 * 3600)) },
        { label: 'SpO2', ...cut(pbNight.x) },
        { label: 'PulseRate', ...cut(new Float64Array(6 * 3600).fill(60)) }
      ]);
      if (h !== 1) writeEdf(join(pa, 'APNEA_EDF', 'rec2', 'rec2[00' + (h + 1) + '].edf'), [{ label: 'SpO2', ...cut(pbNight.x) }]);
      if (h === 0) writeEdf(join(dir, 'pa', 'V1', 'APNEA_EDF', 'rec9', 'rec9[001].edf'), [{ label: 'SpO2', ...cut(pbNight.x) }]);
    }
    const rmlText = '<UserStaging><Stage Type="NonREM2" Start="0" /></UserStaging><Event Family="Respiratory" Type="Cheyne Stokes Respiration" Start="14400" Duration="3600" />';
    writeFileSync(join(pa, 'APNEA_RML', 'rec1.rml'), rmlText);
    writeFileSync(join(pa, 'APNEA_RML', 'rec2.rml'), rmlText);
    /* decoys: a scoring with no episode in the folder that the tool must not read, and a recording in `V1` */
    writeFileSync(join(pa, 'APNEA_RML_clean', 'rec1.rml'), '<Stage Type="NonREM2" Start="0" />');
    writeFileSync(join(dir, 'pa', 'V1', 'APNEA_EDF', 'rec9', 'rec9.rml'), rmlText);
    /* ucddb: one record with the planted dips and a clock that starts at 22:00:00 */
    mkdirSync(join(dir, 'uc'));
    writeEdf(join(dir, 'uc', 'ucddb002.rec'), [{ label: 'SpO2', data: up(night.x), fs }]);
    writeEdf(join(dir, 'uc', 'ucddb002_lifecard.edf'), [{ label: 'SpO2', data: up(night.x), fs }]);
    const clock = (s) => [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60].map((v) => String(v).padStart(2, '0')).join(':');
    writeFileSync(join(dir, 'uc', 'ucddb002_respevt.txt'), 'Time Type PB/CS Duration\n' + events.map((e) => clock(22 * 3600 + e.startSec) + ' APNEA-O - ' + (e.endSec - e.startSec)).join('\n') + '\n');
    writeFileSync(join(dir, 'uc', 'ucddb002_stage.txt'), new Array(720).fill('2').join('\n') + '\n6\n');

    const res = readSets({ challenge: join(dir, 'ch'), 'psg-audio': join(dir, 'pa'), ucddb: join(dir, 'uc') }, ctx);
    const c = res.challenge,
      got = c.rows.find((r) => !r.refused);
    ok('challenge files: two records found, one excluded by name, one with no scoring file', c.found === 2 && c.excluded === 1 && c.refused['no scoring file'] === 1 && !c.moved, c.refused);
    ok(
      'challenge files: the record gives the references and the indices of the same night in memory',
      got && near(got.ref.burden, row.ref.burden, 1e-9) && got.ref.lateShare === 0.75 && JSON.stringify(got.est) === JSON.stringify(row.est),
      got && got.ref
    );
    const p = res['psg-audio'],
      joined = p.rows.find((r) => !r.refused);
    ok('psg-audio files: two recordings found, and the one with an absent hour is refused', p.found === 2 && p.refused['an hour file is absent'] === 1, p.refused);
    ok(
      'psg-audio files: six hour files join to the night in memory',
      joined && near(joined.ref.pbMinPerHour, 10, 1e-9) && JSON.stringify(joined.est) === JSON.stringify(pbRow.est) && joined.level2.hit === 1,
      joined && joined.ref
    );
    const u = res.ucddb.rows[0];
    ok(
      'ucddb files: one record, and the second recorder file is not a record',
      res.ucddb.found === 1 && u && !u.refused && near(u.ref.burden, row.ref.burden, 1e-9) && u.ref.lateShare === 0.75,
      u && (u.refused || u.ref)
    );
    ok('ucddb files: the digit 6 reaches the printed counts', JSON.stringify(setCounts('ucddb', res.ucddb).stageLabelsOutsideTheFive) === '{"stage 6":1}', setCounts('ucddb', res.ucddb));
    ok(
      'the printed counts say how many records have the recording for the sleep',
      setCounts('ucddb', res.ucddb).sleepIsTheWholeRecording === 0 && setCounts('ucddb', { ...res.ucddb, rows: [row, { refused: 'x' }] }).sleepIsTheWholeRecording === 1
    );
    ok('a limit of records loads that count and still counts the set', readSets({ challenge: join(dir, 'ch') }, ctx, 1).challenge.rows.length === 1);
    const sum = summarize('challenge', c, SEED, 20);
    ok(
      'a set of two records is UNKNOWN as partial data',
      sum.families.every((f) => f.status === 'UNKNOWN' && /partial data/.test(f.reason)),
      sum.families.map((f) => f.status)
    );
    const psum = summarize('psg-audio', p, SEED, 20);
    ok(
      'a set with one scored episode keeps the central index as its reference',
      psum.periodicReference === 'central apnoea index' && psum.recordsWithScoredEpisode === 1 && sum.periodicReference === 'central apnoea index',
      psum.periodicReference
    );
    ok('level 2 prints the share of the night that the scored episodes fill', near(psum.level2.scoredShareOfNight, 1 / 6, 1e-9) && psum.level2.hitShare === 1, psum.level2);

    /* The verdict step, through `summarize` and `main`, on the made-up files of the three sets. The read of
       2026-12-24 threw here after 5 h: a secondary set gave NOT_APPLICABLE and the verdict carried a result. */
    const roots = ['--challenge', join(dir, 'ch'), '--psg-audio', join(dir, 'pa'), '--ucddb', join(dir, 'uc')],
      full = { challenge: 2, 'psg-audio': 2, ucddb: 1 },
      drive = (argv, expected = full, digest = () => 'made-up') => {
        const lines = [];
        let code,
          threw = null;
        try {
          code = main(argv, { stamp: () => null, realm: () => ctx, expected, out: (l) => lines.push(l), digest });
        } catch (e) {
          threw = e.message;
        }
        return { code, threw, lines, json: argv.includes('--json') && !threw && lines.length ? JSON.parse(lines[0]) : null };
      };
    const sumsFile = join(dir, 'sums.json'),
      run = drive([...roots, '--json', '--sums', sumsFile]);
    const byGate = run.json ? Object.fromEntries(run.json.verdicts.map((v) => [v.gate, v])) : {},
      gateOf = (f, s) => byGate['oxydex-event-study-' + f + '-' + s],
      uc = ['H', 'P', 'D'].map((f) => gateOf(f, 'ucddb'));
    ok('main on the three made-up sets builds each verdict and does not throw', !run.threw && run.json && run.json.verdicts.length === 9, run.threw || run.code);
    ok(
      'the secondary set gives NOT_APPLICABLE with result null on each family',
      uc.every((v) => v && v.status === 'NOT_APPLICABLE' && v.result === null),
      uc.map((v) => v && [v.status, v.result])
    );
    ok(
      'a primary set with the expected count reaches a gate status, and its verdict carries a result',
      ['challenge', 'psg-audio'].every((s) => ['H', 'P', 'D'].every((f) => gateOf(f, s) && !['NOT_APPLICABLE', 'UNKNOWN', 'NOT_RUN'].includes(gateOf(f, s).status) && gateOf(f, s).result != null)),
      run.json && run.json.verdicts.map((v) => v.gate + ':' + v.status)
    );
    ok('the status of each metric of the secondary set stays in `sets` of the output', run.json && run.json.sets.find((s) => s.set === 'ucddb').metrics.every((m) => m.j.status === 'NOT_APPLICABLE'));
    const partial = drive([...roots, '--json'], {});
    ok(
      'the true expected counts give UNKNOWN for partial data on each set, before any metric status',
      partial.json && partial.json.verdicts.every((v) => v.status === 'UNKNOWN' && /^partial data/.test(v.reason)),
      partial.threw || (partial.json && partial.json.verdicts.map((v) => v.status))
    );
    ok('the sums file is written with mode 600', existsSync(sumsFile) && (statSync(sumsFile).mode & 0o777) === 0o600, existsSync(sumsFile) && (statSync(sumsFile).mode & 0o777).toString(8));
    const again = drive([...roots, '--json', '--sums', sumsFile]);
    ok('a second run refuses a sums file that exists, before it reads a record', again.code === 2 && !again.lines.length, again.code);
    const back = drive(['--from-sums', sumsFile, '--json']),
      bare = (o) => o && JSON.stringify({ v: o.verdicts.map(({ at, ...v }) => v), p: o.proposals });
    ok('--from-sums builds the same verdicts and proposals as the read that wrote the file', !back.threw && back.code === run.code && bare(back.json) === bare(run.json), back.threw || back.code);
    const other = drive(['--from-sums', sumsFile, '--json'], full, () => 'other code');
    ok('--from-sums refuses a file that other code wrote', other.code === 2 && !other.lines.length, other.code);
    const smoke = drive([...roots, '--smoke', '1']),
      gates = smoke.lines.filter((l) => /^oxydex-event-study-[HPD]-/.test(l));
    ok('--smoke builds the verdicts too, and prints one status line for each gate', !smoke.threw && smoke.code === 0 && gates.length === 9, smoke.threw || smoke.lines);
    ok('--smoke prints the gate and its status only, and no reason or figure', gates.length && gates.every((l) => /^oxydex-event-study-[HPD]-[a-z-]+: [A-Z_]+$/.test(l)), gates);

    /* verdictObject for each status that judgeFamily gives, on each role */
    for (const [role, set] of [
      ['primary', 'challenge'],
      ['secondary', 'ucddb']
    ]) {
      for (const status of ['NOT_RUN', 'NOT_APPLICABLE', 'UNKNOWN', 'FAIL', 'UNDERPOWERED', 'PASS']) {
        const j = {
          set,
          family: 'H',
          scored: status === 'NOT_RUN' ? 0 : 3,
          eligible: 3,
          metrics: status === 'NOT_RUN' ? [] : [{ metric: 'odi4', j: { status, missed: status === 'FAIL' ? ['R'] : [], outcome: null } }],
          status,
          reason: status === 'PASS' ? null : status === 'UNDERPOWERED' ? 'made-up: 3 records, under the minimum of 10' : 'made-up ' + status
        };
        let v = null,
          threw = null;
        try {
          v = verdictObject(j);
        } catch (e) {
          threw = e.message;
        }
        const none = status === 'NOT_RUN' || status === 'NOT_APPLICABLE';
        ok(
          'verdictObject, ' + role + ' set, ' + status + ': ' + (none ? 'result null' : 'a result'),
          !threw && v.status === status && (none ? v.result === null : v.result != null),
          threw || v.result
        );
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(fail ? '\n' + fail + ' of ' + (pass + fail) + ' selftests FAILED' : '\nall ' + pass + ' selftests passed');
  return fail ? 1 : 0;
}

/* ── command line ────────────────────────────────────────────────────────────────────────────── */
const VALUED = ['--challenge', '--psg-audio', '--ucddb', '--smoke', '--sums', '--from-sums'];
const BOOLEAN = ['--selftest', '--verdict-sample', '--json'];
const WORST = ['FAIL', 'UNKNOWN', 'UNDERPOWERED', 'NOT_RUN', 'PASS'];

/** Pure: the counts of one set that the smoke run and the full run print. */
export function setCounts(set, r) {
  const scored = r.rows.filter((q) => !q.refused);
  return {
    found: r.found,
    expected: r.expected ?? SETS[set].expected,
    excluded: r.excluded,
    read: r.rows.length,
    refused: r.refused,
    withScoredPeriodicBreathing: scored.filter((q) => q.scoredPb > 0).length,
    eventsWithNoBaseline: scored.reduce((t, q) => t + q.noBaseline, 0),
    /* the records where the recording stands for the sleep, because the set scores no stage */
    sleepIsTheWholeRecording: scored.filter((q) => q.noStages).length,
    scoredTypesNotUsed: r.other,
    stageLabelsOutsideTheFive: r.otherStages,
    filesChanged: r.moved,
    seconds: Math.round(r.sec)
  };
}

/**
 * The verdicts and the proposals from the summed sets. `main` calls it after a read and after
 * `--from-sums`, so the two give the same objects from the same sums.
 */
export function buildOutput(sums) {
  const verdicts = sums.flatMap((s) => s.families.map((f) => verdictObject(f))),
    proposals = METRICS.map((m) => ({ metric: m.metric, ...proposeAcrossSets(sums.map((s) => ({ set: s.set, role: s.role, j: s.metrics.find((q) => q.metric === m.metric).j }))) }));
  return { verdicts, proposals };
}

/** The SHA-256 of this tool. The sums file carries it, and `--from-sums` refuses a file of other code. */
export function toolDigest(file = fileURLToPath(import.meta.url)) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export const SUMS_SCHEMA = 'oxydex-event-study.sums/1';

/**
 * The command line. `inject` replaces the stamp check, the realm, the expected counts of the sets and
 * the printer, so the selftest drives the whole path on made-up files. A run gives no `inject`.
 */
export function main(argv, inject = {}) {
  const out = inject.out || console.log,
    stamp = inject.stamp || stampRefusal,
    realm = inject.realm || makeStudyRealm,
    expected = inject.expected || {};
  const has = (f) => argv.includes(f),
    val = (f) => argv[argv.indexOf(f) + 1];
  for (const [i, a] of argv.entries()) {
    if (a.startsWith('--') && !VALUED.includes(a) && !BOOLEAN.includes(a)) {
      console.error(TOOL + ': unknown flag ' + a);
      return 2;
    }
    if (VALUED.includes(a) && (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))) {
      console.error(TOOL + ': ' + a + ' needs a value');
      return 2;
    }
  }
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    out(JSON.stringify(verdictSample(), null, 2));
    return 0;
  }
  const json = has('--json');
  if (has('--from-sums')) {
    const file = val('--from-sums');
    let saved;
    try {
      saved = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      console.error(TOOL + ': cannot read the sums file ' + file + ': ' + e.message);
      return 2;
    }
    if (saved.schema !== SUMS_SCHEMA || !Array.isArray(saved.sets) || saved.counts == null) {
      console.error(TOOL + ': ' + file + ' is no ' + SUMS_SCHEMA + ' file');
      return 2;
    }
    if (saved.tool !== (inject.digest || toolDigest)()) {
      console.error(TOOL + ': the sums file was written by other code (SHA-256 ' + saved.tool + '), so the tool builds no verdict from it');
      return 2;
    }
    return report(saved.sets, saved.counts, json, out);
  }
  const roots = Object.fromEntries(
    Object.keys(SETS)
      .filter((s) => has('--' + s))
      .map((s) => [s, val('--' + s)])
  );
  if (!Object.keys(roots).length) {
    const v = Object.keys(SETS)
      .filter((s) => SETS[s].role === 'primary')
      .map((s) => verdictObject(judgeFamily(s, 'H', [], 0)));
    out(json ? JSON.stringify(v, null, 2) : '⊘ NOT RUN: no set named. Give --challenge DIR and --psg-audio DIR. A skip is not a pass.');
    return exitFor('NOT_RUN');
  }
  const limit = has('--smoke') ? Number(val('--smoke')) : Infinity;
  if (!(limit > 0) || (has('--smoke') && !Number.isInteger(limit))) {
    console.error(TOOL + ': --smoke needs a whole number above 0');
    return 2;
  }
  const sumsFile = has('--sums') ? val('--sums') : null;
  if (sumsFile && existsSync(sumsFile)) {
    console.error(TOOL + ': the sums file ' + sumsFile + ' exists. The tool writes a new file only, and never over a read.');
    return 2;
  }
  const refusal = stamp();
  if (refusal) {
    console.error(TOOL + ': ' + refusal);
    return 2;
  }
  for (const [s, d] of Object.entries(roots)) {
    if (!existsSync(d)) {
      console.error(TOOL + ': no folder ' + d + ' for the set ' + s);
      return 2;
    }
  }
  const res = readSets(roots, realm(), limit);
  for (const [s, n] of Object.entries(expected)) if (res[s]) res[s].expected = n;
  const counts = Object.fromEntries(Object.entries(res).map(([s, r]) => [s, setCounts(s, r)]));
  const sums = Object.keys(res).map((s) => summarize(s, res[s]));
  if (has('--smoke')) {
    /* The smoke run builds the verdicts too, so a defect there shows on a few records. It prints the status of each gate and no figure. */
    const { verdicts } = buildOutput(sums);
    out('smoke of ' + limit + ' records in each set. No index and no correlation is printed.');
    out(JSON.stringify({ counts, peakMemoryMb: Math.round(process.resourceUsage().maxRSS / 1024) }, null, 1));
    for (const v of verdicts) out(v.gate + ': ' + v.status);
    return 0;
  }
  /* The sums go to disk before the verdicts, so a later throw loses no read. Mode 600, and `wx` writes a new file only. */
  if (sumsFile) {
    try {
      writeFileSync(sumsFile, JSON.stringify({ schema: SUMS_SCHEMA, tool: (inject.digest || toolDigest)(), counts, sets: sums }), { mode: 0o600, flag: 'wx' });
    } catch (e) {
      console.error(TOOL + ': cannot write the sums file ' + sumsFile + ': ' + e.message);
      return 2;
    }
  }
  return report(sums, counts, json, out);
}

/** Prints the verdicts, the proposals and the figures of the summed sets, and gives the exit code. */
function report(sums, counts, json, out) {
  const { verdicts, proposals } = buildOutput(sums);
  if (json) out(JSON.stringify({ verdicts, proposals, counts, sets: sums }, null, 1));
  else {
    out('oxydex-event-study · the shipped event indices against the scoring of a sleep laboratory');
    out(JSON.stringify(counts, null, 1));
    for (const s of sums) {
      out('\n' + s.set + ' (' + s.role + ') · reference of periodic breathing: ' + s.periodicReference);
      for (const m of s.metrics) {
        out(
          m.metric +
            ': ' +
            JSON.stringify({
              withReference: m.a.withReference,
              n: m.a.n,
              answeredPct: m.a.answeredPct,
              zeros: m.a.zeros,
              distinct: m.a.distinct,
              droppedDraws: m.a.droppedDraws,
              stats: m.a.stats,
              ci: m.a.ci
            })
        );
        out('  ' + m.j.status + (m.j.reason ? ', ' + m.j.reason : '') + '. Outcome on this set: ' + (m.j.outcome || 'none'));
      }
      out('records with a scored episode: ' + s.recordsWithScoredEpisode + ' · records with no H reference: ' + s.burdenWithNoReference + ' · family D: ' + JSON.stringify(s.familyD));
      out('no gate · figures: ' + JSON.stringify(s.figures));
      out('no gate · csScore of 1 or more as a screen: ' + JSON.stringify(s.csScreen));
      out('no gate · level 2, episodes: ' + JSON.stringify(s.level2));
    }
    for (const v of verdicts) out(v.gate + ': ' + v.status + (v.reason ? ', ' + v.reason : ''));
    for (const q of proposals) out(q.metric + ' · proposed grade: ' + (q.proposal || 'none') + ' (' + q.reason + '; ' + (q.sets.join(', ') || 'no set') + ')');
  }
  const primary = verdicts.filter((v) => v.status !== 'NOT_APPLICABLE').map((v) => v.status);
  return exitFor(WORST.find((s) => primary.includes(s)) || 'NOT_RUN');
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
