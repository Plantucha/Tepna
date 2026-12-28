#!/usr/bin/env node
/*
 * tools/af-run-rule-study.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * A RUN RULE FOR THE AF SCREEN OF ECGDEX — what it removes, and what it costs.
 *
 *   node tools/af-run-rule-study.mjs --half-a DIR --half-a-list FILE --half-a-list-sha HEX \
 *        --ages FILE --ages-sha HEX --afdb DIR --afdb-list FILE --afdb-list-sha HEX [--json]
 *   node tools/af-run-rule-study.mjs --headers  (the same inputs: it reads headers only, and opens no signal)
 *   node tools/af-run-rule-study.mjs --selftest
 *   node tools/af-run-rule-study.mjs --verdict-sample
 *
 * The base is the shipped screen. The candidate counts a flagged window only in a run of RUN_N or
 * more neighbour windows that are all scored and all flagged. It can only remove an alarm.
 *
 * WHAT THIS TOOL MUST NOT DO
 *   1 · IT MUST NOT COPY THE WINDOW RULE. Each flag comes from `ECGMorph.afWindows`. The two limits of
 *       the answer (30 % and 8 %) are here, because the candidate needs them. Each record holds them to
 *       the answer that the shipped path published. One record that differs makes the result UNKNOWN.
 *   2 · IT MUST NOT READ A SET THAT IS NOT THE NAMED SET. It holds the hash of each list, and then the
 *       hash of each file of that list, before it reads one record.
 *   3 · IT MUST NOT PRINT A HEART RATE, AN RMSSD OR A SPREAD OF THE INTERVALS, AND NO COUNT THAT GIVES
 *       ONE. For half A it prints no window count, because windows over time are a heart rate.
 *   4 · IT WRITES NO FILE and downloads nothing.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEAT_CODES, parseHea, readDat } from './ecg-physionet-differential.mjs';
import {
  W,
  burden,
  classifySpan,
  makeStudyRealm,
  mulberry32,
  pipelineSpan,
  pooledRate,
  readAnn,
  recordClass,
  rhythmSegments,
  runPipeline,
  toMicrovolts,
  wholeCheck,
  windowVerdicts
} from './af-screen-rhythm-study.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/af-run-rule-study.mjs';

/** The one candidate. The smallest run that one odd window cannot make through a mean over five. */
export const RUN_N = 6;
/** The table of other lengths. It describes, and it chooses nothing. */
export const TABLE_N = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const SEED = 20261227;
const BOOT = 2000;
const EXPECTED = { halfA: 560, afdb: 23 };
const GATE = { r1Lower: 1 / 3, r3Points: 5, r3Upper: 10, minBaseAlarms: 20, minBaseFound: 8, maxUnread: 0.01 };
/** The owner's limit for false alarms: the exact one-sided 95 % upper limit is 2 % of the people or less. */
const OWNER_SHARE = 0.02;
const LENGTHS = [
  { name: '1 to 5', from: 1, to: 5 },
  { name: '6 to 11', from: 6, to: 11 },
  { name: '12 to 23', from: 12, to: 23 },
  { name: '24 or more', from: 24, to: Infinity }
];
/** The two halves of the channel rule of half A, in their order. */
const CHANNEL_RULES = ['lead II', 'ECG in the name'];
const ANSWERS = ['possible-af', 'occasional-irregular', 'no-af', 'insufficient'];
/** The code under test and each module that reads a signal, builds the realm or makes the interval of R3. */
export const CODE = {
  'ecgdex-morph.js': 'e18b22b215e456d5e1ee3a708a8a3702565878e2068110a25e143dfb2832a9f7',
  'ecgdex-dsp.js': '8d2d06fdbb1e7c58688ebb01dce83175e17dd1f7999f49e516fc9b1b716ab4d4',
  'clock.js': '14cfe2fde372afd0cd717e082f90392bb4189ca7615ad0ec42afbf6d1e9be511',
  'kernel-constants.js': 'a76d3b2e939794c74cb371ed46c6570c79e742862ed907ea5c41cf748804d492',
  'analysis-stats.js': '0a065f964d62c4d0c4dcff766e19d98d17e5454bc8d231030e5abfa8710b3b31',
  'tools/build-core.js': '9637af0e5607780106437e060852ac79aa8ca53e1a05d4810b9cb2b080940c4f',
  'tools/ecg-physionet-differential.mjs': '12e075953c56f82931d7e06dd31b8a3f071333c6b99698014476caebe4e7f512',
  'tools/af-screen-rhythm-study.mjs': '8a5bd8c86b140cdb693faf8d05585add20d39220d3f289603635c9a0e5f4424e'
};

/* ── the candidate ───────────────────────────────────────────────────────────────────────────── */
/** Pure: the answer for a share, by the limits of the shipped screen. */
export function answerOf(share) {
  if (share == null) return 'insufficient';
  if (share >= 30) return 'possible-af';
  return share >= 8 ? 'occasional-irregular' : 'no-af';
}

/** Pure: rows of neighbour windows that `test` accepts, as [first, last] positions. */
export function rowsOf(wins, test) {
  const out = [];
  let a = -1;
  for (const [i, w] of wins.entries()) {
    if (test(w)) {
      if (a < 0) a = i;
      if (i === wins.length - 1) out.push([a, i]);
    } else if (a >= 0) {
      out.push([a, i - 1]);
      a = -1;
    }
  }
  return out;
}
const lengthOf = ([a, b]) => b - a + 1;
const isScored = (w) => w.state === 'scored';
const isFlagged = (w) => isScored(w) && w.flagged;

/** Pure: the candidate over the windows of one record. `counted[i]` says that window i counts. */
export function runRule(wins, n = RUN_N) {
  const counted = new Array(wins.length).fill(false);
  const scored = wins.filter(isScored).length;
  if (!wins.some((w) => isScored(w) && w.cv != null)) return { share: null, answer: 'insufficient', reason: 'no-window-read', counted };
  if (!rowsOf(wins, isScored).some((r) => lengthOf(r) >= n)) return { share: null, answer: 'insufficient', reason: 'no-stretch-of-' + n, counted };
  for (const r of rowsOf(wins, isFlagged)) if (lengthOf(r) >= n) counted.fill(true, r[0], r[1] + 1);
  const share = +((counted.filter(Boolean).length / scored) * 100).toFixed(1);
  return { share, answer: answerOf(share), reason: null, counted };
}

/** Pure: where the runs of flagged windows end. */
export function runEnds(wins) {
  const ends = { gap: 0, sparse: 0, noFlag: 0, recordEnd: 0 };
  for (const [, b] of rowsOf(wins, isFlagged)) {
    const next = wins[b + 1];
    if (!next) ends.recordEnd++;
    else if (next.state === 'gap') ends.gap++;
    else if (next.state === 'sparse') ends.sparse++;
    else ends.noFlag++;
  }
  return ends;
}

/** Pure: neighbour spans with one label become one span. A repeated label does not cut an episode. */
export function joinSegments(segs) {
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && last.label === s.label && last.to === s.from) last.to = s.to;
    else out.push({ ...s });
  }
  return out;
}

/* ── one record ──────────────────────────────────────────────────────────────────────────────── */
/* The capture reads the beat types that the shipped call returned. The capture of the first study
   types the beats a second time, without the per-beat type floor that the path passes today. */
export function installOwnCapture(ctx) {
  const M = ctx.ECGMorph;
  const orig = M.analyze;
  const box = { last: null };
  M.analyze = function (_int16, _bp, _fs, refIdx, rr, sqi, spansGap) {
    const m = orig.apply(this, arguments);
    box.last = {
      rr: Array.from(rr),
      sqi: Array.from(sqi),
      types: m ? Array.from(m.types) : [],
      refIdx: Array.from(refIdx),
      spansGap: spansGap ? Array.from(spansGap) : null,
      af: m ? m.af : null
    };
    return m;
  };
  return box;
}

/** The row of one record. `segs` is null for a set with no rhythm labels. */
export function scoreRecord(morph, cap, segs) {
  const wins = windowVerdicts(morph, cap.rr, cap.sqi, cap.types, cap.spansGap);
  const { whole, consistent } = wholeCheck(morph, cap.rr, cap.sqi, cap.types, cap.spansGap, wins, cap.af);
  return rowOf(wins, whole, consistent, segs, (s) => pipelineSpan(cap.refIdx, s));
}

/** Pure: the row from the windows, the published answer and the rhythm spans. */
export function rowOf(wins, whole, consistent, segs, spanOf) {
  const cand = runRule(wins);
  const row = {
    base: whole.verdict,
    cand: cand.answer,
    reason: cand.reason,
    baseOk: consistent && answerOf(whole.suspiciousPct) === whole.verdict,
    onlyRemoves: cand.share == null || (whole.suspiciousPct != null && cand.share <= whole.suspiciousPct),
    ends: runEnds(wins),
    byN: Object.fromEntries(TABLE_N.map((n) => [n, runRule(wins, n).answer])),
    cls: null,
    af: null
  };
  if (!segs) return row;
  row.cls = recordClass(burden(segs));
  const spans = wins.map((w) => spanOf(w.s));
  const kinds = wins.map((w, i) => (isScored(w) ? classifySpan(segs, spans[i][0], spans[i][1]) : null));
  const inAf = wins.map((_, i) => i).filter((i) => kinds[i] === 'AF');
  const countedBy = Object.fromEntries(TABLE_N.map((n) => [n, runRule(wins, n).counted]));
  const episodes = joinSegments(segs)
    .filter((s) => s.label === '(AFIB')
    .map((s) => {
      const inside = inAf.filter((i) => spans[i][0] >= s.from && spans[i][1] <= s.to);
      return { windows: inside.length, base: inside.some((i) => wins[i].flagged), cand: inside.some((i) => cand.counted[i]) };
    });
  row.af = {
    windows: inAf.length,
    base: inAf.filter((i) => wins[i].flagged).length,
    cand: inAf.filter((i) => cand.counted[i]).length,
    byN: Object.fromEntries(TABLE_N.map((n) => [n, inAf.filter((i) => countedBy[n][i]).length])),
    episodes,
    other: Object.fromEntries(['AFL', 'mixed', 'unknown', 'nonAF'].map((k) => [k, kinds.filter((x) => x === k).length]))
  };
  return row;
}

/* ── statistics ──────────────────────────────────────────────────────────────────────────────── */
/** Pure: P(X <= k) for n trials at rate p. */
function binomialCdf(k, n, p) {
  if (k >= n) return 1;
  if (k < 0 || p >= 1) return 0;
  if (p <= 0) return 1;
  let log = n * Math.log1p(-p),
    sum = Math.exp(log);
  for (let i = 1; i <= k; i++) {
    log += Math.log((n - i + 1) / i) + Math.log(p) - Math.log1p(-p);
    sum += Math.exp(log);
  }
  return Math.min(1, sum);
}
function bisect(f) {
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (f(m)) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** Pure: the exact one-sided 95 % lower limit of k of n. Null for no trial. */
export function lower95(k, n) {
  if (!n) return null;
  return k === 0 ? 0 : bisect((p) => 1 - binomialCdf(k - 1, n, p) < 0.05);
}
/** Pure: the exact one-sided 95 % upper limit of k of n. Null for no trial. */
export function upper95(k, n) {
  if (!n) return null;
  return k >= n ? 1 : bisect((p) => binomialCdf(k, n, p) > 0.05);
}

/** Pure: the largest count of alarms whose upper limit stays inside the limit of the owner. */
export function permittedAlarms(n) {
  let k = -1;
  while (k < n && upper95(k + 1, n) <= OWNER_SHARE) k++;
  return k < 0 ? null : k;
}

/* ── the result ──────────────────────────────────────────────────────────────────────────────── */
const alarm = (a) => a === 'possible-af';
function transitions(rows) {
  const t = Object.fromEntries(ANSWERS.map((b) => [b, Object.fromEntries(ANSWERS.map((c) => [c, 0]))]));
  for (const r of rows) t[r.base][r.cand]++;
  return t;
}
function alarmLine(rows) {
  const base = rows.filter((r) => alarm(r.base));
  const removed = base.filter((r) => r.cand === 'no-af' || r.cand === 'occasional-irregular').length;
  const insufficient = base.filter((r) => r.cand === 'insufficient').length;
  return { records: rows.length, base: base.length, cand: rows.filter((r) => alarm(r.cand)).length, removed, insufficient, lost: removed + insufficient };
}

/** Pure: every figure and the status. `rows` = { halfA, afdb }, `unread` = a list, `expected` = the counts of the plan. */
export function summarize(rows, unread, { ages = null, expected = EXPECTED } = {}) {
  const halfA = alarmLine(rows.halfA);
  const high = alarmLine(rows.afdb.filter((r) => r.cls === 'H'));
  const low = alarmLine(rows.afdb.filter((r) => r.cls === 'L'));
  const none = alarmLine(rows.afdb.filter((r) => r.cls !== 'H' && r.cls !== 'L'));
  const withAf = rows.afdb.filter((r) => r.af.windows > 0);
  const loss = pooledRate(withAf, (r) => [r.af.base - r.af.cand, r.af.windows], SEED, BOOT);
  const mean = withAf.length ? (100 * withAf.reduce((s, r) => s + (r.af.base - r.af.cand) / r.af.windows, 0)) / withAf.length : null;
  const episodes = rows.afdb.flatMap((r) => r.af.episodes);
  const count = (list) => ({ all: list.length, base: list.filter((e) => e.base).length, cand: list.filter((e) => e.cand).length });
  const total = (list, pick) => list.reduce((s, r) => s + pick(r), 0);
  const ends = (list) => ({ gap: total(list, (r) => r.ends.gap), sparse: total(list, (r) => r.ends.sparse) });
  const age = (test) => alarmLine(rows.halfA.filter((r) => test(ages && ages.has(r.id) ? ages.get(r.id) : null)));
  const gates = [
    { id: 'R1', what: 'share of the base alarms of half A that the candidate removes', k: halfA.removed, n: halfA.base, lower: lower95(halfA.removed, halfA.base) },
    { id: 'R2', what: 'records with 30 % or more fibrillation that lose their alarm', k: high.lost, n: high.base, upper: upper95(high.lost, high.base) },
    { id: 'R3', what: 'fibrillation windows that lose their flag, in points', k: loss.k, n: loss.n, points: loss.pct, upper: loss.hi, recordMean: mean }
  ];
  gates[0].met = gates[0].lower != null && gates[0].lower >= GATE.r1Lower;
  gates[1].met = high.lost === 0;
  gates[2].met = loss.pct != null && loss.hi != null && loss.pct <= GATE.r3Points && loss.hi <= GATE.r3Upper;
  const wanted = expected.halfA + expected.afdb;
  const read = rows.halfA.length + rows.afdb.length;
  const s = {
    wanted,
    read,
    unread,
    gates,
    table: { halfA, high, low, none },
    /* No gate reads this split. The first run read the lead II part, so its line must not move. */
    channels: Object.fromEntries(CHANNEL_RULES.map((c) => [c, alarmLine(rows.halfA.filter((r) => r.rule === c))])),
    episodes: LENGTHS.map((l) => ({ length: l.name, ...count(episodes.filter((e) => e.windows >= l.from && e.windows <= l.to)) })),
    episodesUnseen: episodes.filter((e) => e.windows === 0).length,
    transitions: { halfA: transitions(rows.halfA), afdb: transitions(rows.afdb) },
    cut: { halfA: rows.halfA.filter((r) => r.cut).length, afdb: rows.afdb.filter((r) => r.cut).length },
    noStretch: { halfA: rows.halfA.filter((r) => r.reason === 'no-stretch-of-' + RUN_N).length, afdb: rows.afdb.filter((r) => r.reason === 'no-stretch-of-' + RUN_N).length },
    owner: { alarms: halfA.cand, permitted: permittedAlarms(expected.halfA) },
    ages: ages ? { under60: age((g) => g != null && g < 10), from60: age((g) => g != null && g >= 10), absent: age((g) => g == null) } : null,
    ends: { halfA: ends(rows.halfA), afdb: ends(rows.afdb) },
    otherWindows: Object.fromEntries(['AFL', 'mixed', 'unknown', 'nonAF'].map((k) => [k, total(rows.afdb, (r) => r.af.other[k])])),
    byN: TABLE_N.map((n) => ({
      n,
      falseAlarms: rows.halfA.filter((r) => alarm(r.byN[n])).length,
      highFound: rows.afdb.filter((r) => r.cls === 'H' && alarm(r.byN[n])).length,
      lowFound: rows.afdb.filter((r) => r.cls === 'L' && alarm(r.byN[n])).length,
      windowsCounted: total(rows.afdb, (r) => r.af.byN[n])
    }))
  };
  const all = rows.halfA.concat(rows.afdb);
  const badBase = all.filter((r) => !r.baseOk).length;
  const adds = all.filter((r) => !r.onlyRemoves).length;
  if (badBase) return { ...s, status: 'UNKNOWN', reason: 'the check of the base failed for ' + badBase + ' records' };
  if (adds) return { ...s, status: 'UNKNOWN', reason: 'the candidate share is above the base share for ' + adds + ' records' };
  if (read !== wanted && Math.abs(wanted - read) > GATE.maxUnread * wanted) return { ...s, status: 'UNKNOWN', reason: 'read ' + read + ' records of ' + wanted };
  if (halfA.base < GATE.minBaseAlarms || high.base < GATE.minBaseFound)
    return {
      ...s,
      status: 'UNDERPOWERED',
      reason: 'the base gives ' + halfA.base + ' alarms in half A (' + GATE.minBaseAlarms + ' needed) and finds ' + high.base + ' records of afdb (' + GATE.minBaseFound + ' needed)'
    };
  const missed = gates.filter((g) => !g.met).map((g) => g.id);
  if (missed.length) return { ...s, status: 'FAIL', reason: 'missed: ' + missed.join(', ') };
  return { ...s, status: 'PASS', reason: null };
}

/** A result with no figure, for a run that stopped before the first record. */
const stopped = (status, reason, expected = EXPECTED) => ({ status, reason, read: 0, wanted: expected.halfA + expected.afdb, gates: null, unread: [] });

export function verdictObject(s, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'af-run-rule-study',
    status: s.status,
    scope: 'internal',
    population: { checked: Math.min(s.read, s.wanted), eligible: s.wanted, excluded: Math.max(0, s.wanted - s.read) },
    criterion: { name: 'gates of the plan missed (R1, R2, R3)', threshold: 0, unit: 'gates', direction: 'lte' },
    result: s.gates ? { missed: s.gates.filter((g) => !g.met).length, gates: s.gates, lostAlarmsUnder30: s.table.low.lost } : null,
    evidence: [TOOL],
    reason: s.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/* ── the sets. `io` gives read(name) → Buffer, has(name) and sha(name). ──────────────────────── */
/** Pure: the lines of a sha256sum list, as name → hash. Another line is an error. */
export function parseList(text) {
  const out = new Map();
  for (const l of text.split(/\r?\n/).filter((x) => x.trim())) {
    const m = /^([0-9a-f]{64}) [ *](?:\.\/)?([^/]+)$/.exec(l);
    if (!m) throw new Error('a line of the list is not "hash  name"');
    if (out.has(m[2])) throw new Error('the list names ' + m[2] + ' twice');
    out.set(m[2], m[1]);
  }
  return out;
}

/** The files of a list that are absent or differ. The files stay unread by the study when one is here. */
export function checkFiles(io, list) {
  const bad = [];
  for (const [name, sha] of list) if (!io.has(name) || io.sha(name) !== sha) bad.push(name);
  return bad;
}

/** A reader that refuses each file that the list does not name. */
export function listed(io, list) {
  return {
    has: (n) => list.has(n) && io.has(n),
    read: (n) => {
      if (!list.has(n)) throw new Error(n + ' is not in the list of the set');
      return io.read(n);
    }
  };
}

function folder(dir) {
  return {
    has: (n) => existsSync(join(dir, n)),
    read: (n) => readFileSync(join(dir, n)),
    sha: (n) => fileSha(join(dir, n))
  };
}
/** SHA-256 of one file, in pieces, so that no large file sits in memory whole. */
function fileSha(path) {
  const h = createHash('sha256');
  const fd = openSync(path, 'r');
  const buf = Buffer.alloc(1 << 22);
  try {
    for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) h.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}

/** Pure: a value that does not fit into 16 bits. The reader cuts it, and the result counts the record. */
const outOfRange = (uv) => Math.round(uv) > 32767 || Math.round(uv) < -32768;

/** Pure: a windowed-sinc low-pass at 100 Hz for 1000 Hz, then each fourth sample. An end repeats the last sample. */
export function toQuarterRate(x, seen = { cut: 0 }) {
  const half = 32;
  const h = [];
  for (let i = -half; i <= half; i++) {
    const t = (2 * 100 * i) / 1000;
    h.push((i === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos((Math.PI * i) / (half + 1))));
  }
  const sum = h.reduce((a, b) => a + b, 0);
  const y = new Int16Array(Math.ceil(x.length / 4));
  for (let i = 0; i < y.length; i++) {
    let a = 0;
    for (let k = -half; k <= half; k++) a += (h[k + half] / sum) * x[Math.max(0, Math.min(x.length - 1, 4 * i + k))];
    if (outOfRange(a)) seen.cut++;
    y[i] = Math.max(-32768, Math.min(32767, Math.round(a)));
  }
  return y;
}

/** Pure: the longest stretch with no absent sample. */
export function longestStretch(x) {
  let best = [0, 0],
    a = 0;
  for (let i = 0; i <= x.length; i++)
    if (i === x.length || Number.isNaN(x[i])) {
      if (i - a > best[1] - best[0]) best = [a, i];
      a = i + 1;
    }
  return x.subarray(best[0], best[1]);
}

/** Pure: the microvolts of one gain unit. A gain with no unit is per millivolt, as WFDB defines. */
export function unitMicrovolts(gainField) {
  const unit = (String(gainField).split('/')[1] || 'mV').toLowerCase();
  if (unit === 'mv') return 1000;
  if (unit === 'uv') return 1;
  throw new Error('the gain of the channel has the unit ' + unit);
}

/**
 * Pure: the channel of a record of half A, by the rule of the false-alarm study of 2026-12-19:
 * "The tool takes lead II. If no lead has that name, it takes the first channel with ECG in its name."
 * The first run of this study had the first half of the rule only, and 256 records stayed unread.
 */
export function pickChannel(signals) {
  const first = (re) => signals.findIndex((s) => re.test(s.desc.trim()));
  const two = first(/^(ecg|ekg)?[ _-]*(lead)?[ _-]*(ii|2)$/i);
  if (two >= 0) return { at: two, rule: CHANNEL_RULES[0] };
  const named = first(/ecg/i);
  return named >= 0 ? { at: named, rule: CHANNEL_RULES[1] } : null;
}

/** All that the header of a record of half A decides. It opens no signal, and the run uses it too. */
export function headHalfA(io, id) {
  const text = io.read(id + '.hea').toString('latin1');
  const head = parseHea(text);
  if (head.fs !== 1000) throw new Error('sampling rate ' + head.fs + ', and the plan has 1000');
  const pick = pickChannel(head.signals);
  if (!pick) throw new Error('no usable channel: no lead II, and no ECG in a name');
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const uv = unitMicrovolts(lines[1 + pick.at].split(/\s+/)[2] || '');
  const sig = head.signals[pick.at];
  const group = head.signals.filter((s) => s.file === sig.file);
  if (group.some((s) => s.format !== sig.format)) throw new Error('two formats in one signal file');
  if (!io.has(sig.file)) throw new Error('the signal file of the header is not in the set');
  return { sig, group, uv, rule: pick.rule };
}

/** The ECG channel of one record of half A, at 250 Hz in microvolts. */
export function loadHalfA(io, id) {
  const { sig, group, uv, rule } = headHalfA(io, id);
  const raw = readDat(io.read(sig.file), group.length, sig.format)[group.indexOf(sig)];
  const absent = sig.format === '16' ? -32768 : -2048;
  const x = Float64Array.from(raw, (v) => (v === absent ? NaN : ((v - sig.zero) / sig.gain) * uv));
  const seen = { cut: 0 };
  return { int16: toQuarterRate(longestStretch(x), seen), fs: 250, segs: null, cut: seen.cut, rule };
}

/** All that the header and the file names of a record of afdb decide. */
export function headAfdb(io, id) {
  const head = parseHea(io.read(id + '.hea').toString('latin1'));
  for (const n of [id + '.dat', id + '.atr', io.has(id + '.qrsc') ? id + '.qrsc' : id + '.qrs']) if (!io.has(n)) throw new Error('no file ' + n.slice(id.length));
  return { head, rule: 'signal 1' };
}

/** The records that the headers permit, by the rule of the channel, and the others with the reason. */
export function headerCensus(sets) {
  const byRule = { halfA: {}, afdb: {} };
  const unread = [];
  for (const [set, headOf] of [
    ['halfA', headHalfA],
    ['afdb', headAfdb]
  ]) {
    const io = listed(sets[set].io, sets[set].list);
    for (const id of recordIds(sets[set].list)) {
      try {
        const { rule } = headOf(io, id);
        byRule[set][rule] = (byRule[set][rule] || 0) + 1; // absence-ok: a tally, the first record of a rule counts from 0
      } catch (e) {
        unread.push({ record: set + '/' + id, why: e.message });
      }
    }
  }
  return { byRule, unread };
}
/** Pure: the lines of a census. A reason has its count, and no record has a line. */
export function censusLines(c) {
  const lines = Object.entries(c.byRule).map(
    ([set, by]) =>
      set +
      ' headers: ' +
      (Object.entries(by)
        .map(([rule, n]) => n + ' by ' + rule)
        .join(', ') || 'none usable')
  );
  const why = new Map();
  for (const u of c.unread) why.set(u.why, (why.get(u.why) || 0) + 1); // absence-ok: a tally, the first record of a reason counts from 0
  return [...lines, 'headers that the tool cannot use: ' + c.unread.length, ...[...why].map(([w, n]) => '  ' + n + ' · ' + w)];
}

/** Signal 1 and the rhythm labels of one record of afdb, as the first study read them. */
export function loadAfdb(io, id) {
  const { head } = headAfdb(io, id);
  const beats = readAnn(io.read(id + (io.has(id + '.qrsc') ? '.qrsc' : '.qrs'))).filter((a) => BEAT_CODES.has(a.code));
  if (!beats.length) throw new Error('no reference beat');
  const last = beats[beats.length - 1].sample;
  const sig = readDat(io.read(id + '.dat'), head.nsig, head.signals[0].format)[0];
  const s0 = head.signals[0];
  const end = last + Math.round(head.fs);
  return {
    int16: toMicrovolts(sig, s0, end),
    cut: sig.slice(0, end).filter((v) => outOfRange(((v - s0.zero) / s0.gain) * 1000)).length,
    fs: head.fs,
    segs: rhythmSegments(readAnn(io.read(id + '.atr')), head.nsamp > 0 ? head.nsamp : last)
  };
}

/** Pure: the age group, 1 to 15, of each record. A cell that is not one gives null. */
export function ageGroups(csv) {
  const rows = csv
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.split(/[,;\t]/).map((c) => c.replace(/"/g, '').trim()));
  const id = rows[0].findIndex((c) => /^id$/i.test(c));
  const age = rows[0].findIndex((c) => /^age/i.test(c));
  if (id < 0 || age < 0) throw new Error('the age table has no ID column or no age column');
  return new Map(rows.slice(1).map((r) => [String(Number(r[id])).padStart(4, '0'), /^([1-9]|1[0-5])$/.test(r[age]) ? Number(r[age]) : null]));
}

/** The records of a list: each header that has a signal file. */
export function recordIds(list) {
  return [...list.keys()]
    .filter((n) => n.endsWith('.hea') && list.has(n.slice(0, -4) + '.dat'))
    .map((n) => n.slice(0, -4))
    .sort();
}

/** One record at a time. A record that cannot be read keeps its name and its reason. */
export function runSets(sets, log = () => {}) {
  const ctx = makeStudyRealm();
  const box = installOwnCapture(ctx);
  const rows = { halfA: [], afdb: [] };
  const unread = [];
  for (const [set, load] of [
    ['halfA', loadHalfA],
    ['afdb', loadAfdb]
  ]) {
    const ids = recordIds(sets[set].list);
    const io = listed(sets[set].io, sets[set].list);
    for (const [i, id] of ids.entries()) {
      try {
        const rec = load(io, id);
        const run = runPipeline(ctx, box, rec.int16, rec.fs);
        if (!run.cap) throw new Error(run.why);
        rows[set].push({ id, rule: rec.rule ?? null, cut: rec.cut > 0, ...scoreRecord(ctx.ECGMorph, run.cap, rec.segs) });
      } catch (e) {
        unread.push({ record: set + '/' + id, why: e.message });
      }
      if ((i + 1) % 20 === 0 || i + 1 === ids.length) log(set + ': ' + (i + 1) + ' of ' + ids.length + ' records');
    }
  }
  return { rows, unread };
}

/* ── print ───────────────────────────────────────────────────────────────────────────────────── */
const pc = (v) => (v == null ? '—' : (100 * v).toFixed(1) + ' %');
const pt = (v) => (v == null ? '—' : v.toFixed(1));

/** Pure: the text of a result. It holds no figure of the heart rate and no window count of half A. */
export function report(s) {
  const L = ['AF run rule, N = ' + RUN_N + ' · status ' + s.status + (s.reason ? ' · ' + s.reason : '')];
  if (!s.gates) return L.join('\n');
  const [r1, r2, r3] = s.gates;
  const t = s.table;
  const line = (name, a) =>
    '  ' + name.padEnd(46) + String(a.records).padStart(8) + String(a.base).padStart(8) + String(a.cand).padStart(11) + String(a.lost).padStart(7) + String(a.insufficient).padStart(20);
  for (const i of s.inputs || []) L.push('  ' + i);
  L.push(s.read + ' of ' + s.wanted + ' records read', '', '  ' + 'alarms (possible-af)'.padEnd(46) + ' records    base  candidate   lost  of it insufficient');
  L.push(
    line('false alarms, half A', t.halfA),
    line('true alarms, fibrillation 30 % or more', t.high),
    line('true alarms, fibrillation under 30 %', t.low),
    line('afdb records with no fibrillation label', t.none),
    ''
  );
  const met = (g) => (g.met ? 'met' : 'MISSED');
  L.push('  R1 ' + met(r1) + ': ' + r1.k + ' of ' + r1.n + ' false alarms removed; 95 % lower limit ' + pc(r1.lower) + ' (33.3 % needed)');
  L.push('  R2 ' + met(r2) + ': ' + r2.k + ' of ' + r2.n + ' records lost; the true loss can be up to ' + pc(r2.upper));
  L.push('  R3 ' + met(r3) + ': ' + r3.k + ' of ' + r3.n + ' fibrillation windows lost, ' + pt(r3.points) + ' points; 95 % upper limit ' + pt(r3.upper) + '; mean over records ' + pt(r3.recordMean));
  L.push('  No gate sees the records under 30 %: they lost ' + t.low.lost + ' of ' + t.low.base + ' true alarms.', '');
  L.push('  episodes by scored windows    all    base  candidate');
  for (const e of s.episodes) L.push('  ' + e.length.padEnd(26) + String(e.all).padStart(7) + String(e.base).padStart(8) + String(e.cand).padStart(11));
  L.push('  with no scored window inside: ' + s.episodesUnseen, '');
  for (const [set, m] of Object.entries(s.transitions)) {
    L.push('  ' + set + ', base (row) against candidate (column): ' + ANSWERS.join(' · '));
    for (const b of ANSWERS) L.push('    ' + b.padEnd(24) + ANSWERS.map((c) => String(m[b][c]).padStart(6)).join(''));
  }
  L.push('  no stretch of ' + RUN_N + ' scored windows: ' + s.noStretch.halfA + ' in half A, ' + s.noStretch.afdb + ' in afdb');
  L.push('  records with a sample cut at 16 bits: ' + s.cut.halfA + ' in half A, ' + s.cut.afdb + ' in afdb');
  for (const [c, a] of Object.entries(s.channels))
    L.push(
      '  half A, channel by ' + c + ': ' + a.records + ' records, ' + a.base + ' alarms in the base, ' + a.cand + ' in the candidate, ' + a.removed + ' removed, ' + a.insufficient + ' insufficient'
    );
  L.push('  candidate alarms in half A: ' + s.owner.alarms + '; the limit of the owner permits ' + s.owner.permitted);
  if (s.ages) for (const [k, a] of Object.entries(s.ages)) L.push('  age ' + k + ': ' + a.records + ' people, ' + a.base + ' alarms in the base, ' + a.cand + ' in the candidate');
  L.push('  runs that end at a dropout: ' + s.ends.halfA.gap + ' in half A, ' + s.ends.afdb.gap + ' in afdb; at a window with few beats: ' + s.ends.halfA.sparse + ' and ' + s.ends.afdb.sparse);
  L.push(
    '  afdb windows in no gate: ' +
      Object.entries(s.otherWindows)
        .map(([k, n]) => k + ' ' + n)
        .join(', '),
    ''
  );
  L.push('   N  false alarms  found, 30 % or more  found, under 30 %  fibrillation windows that count');
  for (const r of s.byN)
    L.push('  ' + String(r.n).padStart(2) + String(r.falseAlarms).padStart(14) + String(r.highFound).padStart(21) + String(r.lowFound).padStart(19) + String(r.windowsCounted).padStart(33));
  for (const u of s.unread) L.push('  unread ' + u.record + ': ' + u.why);
  return L.join('\n');
}

/* ── made-up input ───────────────────────────────────────────────────────────────────────────── */
/** Windows from a text: F flagged, s scored, g dropout, x too few beats. */
const winsOf = (text) => [...text].map((c, i) => ({ s: i * W, state: c === 'g' ? 'gap' : c === 'x' ? 'sparse' : 'scored', flagged: c === 'F', cv: c === 'g' || c === 'x' ? null : 0.1 }));
const wholeOf = (wins) => {
  const sc = wins.filter(isScored);
  const share = sc.length ? +((100 * sc.filter((w) => w.flagged).length) / sc.length).toFixed(1) : null;
  return { suspiciousPct: share, verdict: answerOf(share) };
};
const madeRow = (id, text, segs = null) => {
  const wins = winsOf(text);
  return { id, ...rowOf(wins, wholeOf(wins), true, segs, (s) => [s, s + W]) };
};
const span = (from, to, label) => ({ from: from * W, to: to * W, label });
const sampleRows = () => {
  const long = 'F'.repeat(20);
  const odd = 'FFFFFsssss';
  return {
    halfA: Array.from({ length: 560 }, (_, i) => madeRow(String(i), i < 25 ? odd : i < 30 ? long : 'ssssssssss')),
    afdb: Array.from({ length: 23 }, (_, i) => (i < 11 ? madeRow('h' + i, long, [span(0, 20, '(AFIB')]) : madeRow('l' + i, 's'.repeat(20) + 'FFFFFF', [span(0, 20, '(N'), span(20, 26, '(AFIB')])))
  };
};
export function verdictSample() {
  return verdictObject(summarize(sampleRows(), []), { commit: null, commitReason: '--verdict-sample: made-up rows, no code identity claimed', at: '2026-12-27T00:00:00Z' });
}

/** WFDB annotation bytes for a made-up record. */
function packAnn(list) {
  const words = [];
  let t = 0;
  for (const a of list) {
    let d = a.sample - t;
    if (d > 1023) {
      words.push(59 << 10, (d >>> 16) & 0xffff, d & 0xffff);
      d = 0;
    }
    words.push((a.code << 10) | d);
    t = a.sample;
    if (a.aux) {
      const text = Buffer.from(a.aux + '\0', 'latin1');
      words.push((63 << 10) | text.length);
      const even = Buffer.concat([text, Buffer.alloc(text.length % 2)]);
      for (let i = 0; i < even.length; i += 2) words.push(even.readUInt16LE(i));
    }
  }
  words.push(0);
  const buf = Buffer.alloc(words.length * 2);
  words.forEach((w, i) => buf.writeUInt16LE(w & 0xffff, i * 2));
  return buf;
}
/** Beat times in seconds. `irregular(t)` says where the intervals are random. */
function beatTimes(seconds, irregular, rnd) {
  const out = [];
  for (let t = 1; t < seconds - 1; t += irregular(t) ? 0.45 + 0.75 * rnd() : 0.8 + 0.01 * (rnd() - 0.5)) out.push(t);
  return out;
}
function madeSignal(beats, seconds, fs, rnd) {
  const x = new Int16Array(seconds * fs);
  for (let i = 0; i < x.length; i++) x[i] = Math.round((rnd() - 0.5) * 20);
  const add = (at, sd, height) => {
    for (let i = Math.max(0, Math.floor((at - 5 * sd) * fs)); i < Math.min(x.length, (at + 5 * sd) * fs); i++) x[i] += Math.round(height * Math.exp(-(((i / fs - at) / sd) ** 2) / 2));
  };
  for (const b of beats) {
    add(b, 0.009, 1200);
    add(b + 0.25, 0.045, 220);
  }
  return x;
}
/** A set in memory: files by name, and its list. */
function memorySet(files) {
  const sha = (n) => createHash('sha256').update(files.get(n)).digest('hex');
  const io = { has: (n) => files.has(n), read: (n) => files.get(n), sha };
  return { io, list: new Map([...files.keys()].map((n) => [n, sha(n)])) };
}
const int16Bytes = (channels) => {
  const n = channels[0].length;
  const b = Buffer.alloc(2 * n * channels.length);
  for (let i = 0; i < n; i++) channels.forEach((c, k) => b.writeInt16LE(c[i], 2 * (i * channels.length + k)));
  return b;
};

function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) pass++;
    else fail++;
    console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || detail === undefined ? '' : '  — ' + detail));
  };
  console.log('af-run-rule-study · self-test (made-up input only)\n');
  const rule = (t, n) => runRule(winsOf(t), n);

  // 1 · the rule
  ok('a run of 5 does not count', rule('FFFFFsssss').share === 0 && rule('FFFFFsssss').answer === 'no-af');
  ok('a run of 6 counts, and it counts whole', rule('FFFFFFssss').share === 60 && rule('FFFFFFssss').answer === 'possible-af');
  ok('a run at the end of the record counts', rule('ssssFFFFFF').share === 60);
  ok('two runs of 5 with one window between them do not count', rule('FFFFFsFFFFF').share === 0);
  ok('a dropout ends a run, and 3 + 3 is not 6', rule('ssssssFFFgFFF').share === 0);
  ok('a window with too few beats ends a run', rule('ssssssFFFxFFF').share === 0);
  ok('a dropout window is not in the share', rule('FFFFFFgFFFFFFssssssssssss').share === 50);
  const none = rule('FFFFFgFFFFFgFFFFF');
  ok('no 6 scored windows in a row: null, a reason and insufficient', none.share === null && none.reason === 'no-stretch-of-6' && none.answer === 'insufficient');
  ok('no window at all: null with its own reason', rule('gxg').share === null && rule('gxg').reason === 'no-window-read' && rule('').reason === 'no-window-read');
  ok(
    'the share has one decimal before the test: 29.96 % reads possible-af',
    answerOf(rule('F'.repeat(749) + 's'.repeat(1751)).share) === 'possible-af' && rule('F'.repeat(749) + 's'.repeat(1751)).share === 30
  );
  ok('29.9 % does not', rule('F'.repeat(299) + 's'.repeat(701)).answer === 'occasional-irregular');
  ok('the limit of 8 %', answerOf(8) === 'occasional-irregular' && answerOf(7.9) === 'no-af' && answerOf(null) === 'insufficient');
  ok('the ends of the runs have their counts', JSON.stringify(runEnds(winsOf('FFgFxFsFF'))) === JSON.stringify({ gap: 1, sparse: 1, noFlag: 1, recordEnd: 1 }));
  const rnd = mulberry32(7);
  let above = 0,
    unlike = 0;
  for (let i = 0; i < 400; i++) {
    const wins = winsOf(Array.from({ length: 1 + Math.floor(40 * rnd()) }, () => 'FFFFFFssgx'[Math.floor(10 * rnd())]).join(''));
    const base = wholeOf(wins);
    let before = base.suspiciousPct;
    for (const n of TABLE_N) {
      const c = runRule(wins, n);
      if (c.share != null && c.share > before) above++;
      if (c.share != null) before = c.share;
    }
    if (runRule(wins, 1).share !== base.suspiciousPct) unlike++;
  }
  ok('400 random records: the share never rises with N, and never above the base', above === 0, above);
  ok('400 random records: N = 1 is the base', unlike === 0, unlike);

  // 2 · one odd window in the shipped function
  const ctx = makeStudyRealm();
  const shipped = (rr) =>
    windowVerdicts(
      ctx.ECGMorph,
      rr,
      rr.map(() => 1),
      rr.map(() => 'N'),
      null
    );
  let longest = 0;
  for (const size of [100, 200, 300, 400, 500, 600, 700]) {
    const r = mulberry32(size);
    const wins = shipped(Array.from({ length: 21 * W }, (_, i) => (Math.floor(i / W) === 10 ? 1000 + size * (2 * r() - 1) : 900)));
    longest = Math.max(longest, ...rowsOf(wins, isFlagged).map(lengthOf), 0);
  }
  ok('one odd window flags no more than five windows of the shipped screen', longest <= 5, longest);
  const r2 = mulberry32(11);
  const six = shipped(Array.from({ length: 30 * W }, (_, i) => (Math.floor(i / W) >= 10 && Math.floor(i / W) < 22 ? 500 + 700 * r2() : 900)));
  ok('twelve irregular windows make a run that counts', runRule(six).counted.filter(Boolean).length >= 6);

  // 3 · labels and episodes
  ok('a repeated label does not cut an episode', joinSegments([span(0, 5, '(AFIB'), span(5, 9, '(AFIB'), span(9, 12, '(N')]).length === 2);
  const ep = madeRow('e', 'FFFsssFFFFFFssF', [span(0, 3, '(AFIB'), span(3, 6, '(N'), span(6, 12, '(AFIB'), span(12, 14, '(AFL'), span(14.2, 14.8, '(AFIB')]);
  ok(
    'episodes: length, found by the base and found by the candidate, and flutter is none',
    ep.af.episodes.length === 3 &&
      JSON.stringify(ep.af.episodes.slice(0, 2)) ===
        JSON.stringify([
          { windows: 3, base: true, cand: false },
          { windows: 6, base: true, cand: true }
        ]),
    JSON.stringify(ep.af.episodes)
  );
  ok('an episode with no window inside has length 0', ep.af.episodes[2].windows === 0);
  ok('flutter and mixed windows are in no gate', ep.af.windows === 9 && ep.af.other.AFL === 2 && ep.af.other.unknown + ep.af.other.mixed === 1, JSON.stringify(ep.af));

  // 4 · statistics
  ok('R1 in numbers: 17 of 35 and 13 of 25 meet one third, 16 and 12 do not', lower95(17, 35) >= 1 / 3 && lower95(16, 35) < 1 / 3 && lower95(13, 25) >= 1 / 3 && lower95(12, 25) < 1 / 3);
  ok('R2 in numbers: 0 of 11 gives 23.8 %, and 0 of 8 gives 31.2 %', pc(upper95(0, 11)) === '23.8 %' && pc(upper95(0, 8)) === '31.2 %');
  ok('no trial gives no limit', lower95(0, 0) === null && upper95(0, 0) === null);

  // 5 · the gates and the status
  const good = summarize(sampleRows(), []);
  ok('sample: PASS, 25 of 30 removed, no record lost', good.status === 'PASS' && good.gates[0].k === 25 && good.gates[0].n === 30 && good.gates[1].k === 0);
  const change = (f) => {
    const r = sampleRows();
    f(r);
    return summarize(r, []);
  };
  const few = change((r) => {
    for (let i = 0; i < 20; i++) r.halfA[i] = madeRow(String(i), 'F'.repeat(20));
  });
  const near = change((r) => {
    for (let i = 0; i < 18; i++) r.halfA[i] = madeRow(String(i), 'F'.repeat(20));
    for (let i = 18; i < 30; i++) r.halfA[i] = madeRow(String(i), 'FFFFFsssss');
  });
  ok('R1 reads the limit and not the share: 12 of 30 is a miss', near.gates[0].k === 12 && near.gates[0].n === 30 && near.reason === 'missed: R1', near.reason);
  const twenty = change((r) => r.halfA.forEach((_, i) => i >= 20 && (r.halfA[i] = madeRow(String(i), 'ssssssssss'))));
  ok('20 base alarms are enough', twenty.status === 'PASS' && twenty.gates[0].n === 20, twenty.status);
  ok('few removed alarms: FAIL by R1 alone', few.status === 'FAIL' && few.reason === 'missed: R1', few.reason);
  const cut = change((r) => {
    for (let i = 0; i < 25; i++) r.halfA[i] = madeRow(String(i), 'FFFFFgFFFFF');
  });
  ok('an alarm that turns insufficient is not a removed alarm', cut.status === 'FAIL' && cut.table.halfA.removed === 0 && cut.table.halfA.insufficient === 25);
  const lost = change((r) => {
    r.afdb[0] = madeRow('h0', 'FFFgssss', [span(0, 3, '(AFIB'), span(3, 8, '(N')]);
  });
  ok('one lost record: FAIL by R2, and insufficient is a lost alarm there', lost.status === 'FAIL' && lost.reason === 'missed: R2' && lost.gates[1].k === 1, lost.reason);
  const windows = change((r) => {
    for (let i = 0; i < 11; i++) r.afdb[i] = madeRow('h' + i, 'F'.repeat(10) + 'sFFFFsFFFF', [span(0, 20, '(AFIB')]);
  });
  ok('lost windows: FAIL by R3 with the record count intact', windows.status === 'FAIL' && windows.reason === 'missed: R3' && windows.gates[1].k === 0, windows.reason);
  const even = change((r) => {
    for (let i = 0; i < 11; i++) r.afdb[i] = madeRow('h' + i, 'F'.repeat(44) + 'sFFF', [span(0, 48, '(AFIB')]);
  });
  ok('R3: a small even loss over 5 points is a miss, with its limit under 10', even.reason === 'missed: R3' && even.gates[2].upper < 10, JSON.stringify(even.gates[2]));
  const lone = change((r) => {
    r.afdb[0] = madeRow('h0', 'FFFFFFsFFFFFsFFFFF', [span(0, 18, '(AFIB')]);
  });
  ok('R3: a loss in one record is a miss by the limit, with its points under 5', lone.reason === 'missed: R3' && lone.gates[2].points < 5, JSON.stringify(lone.gates[2]));
  ok('R3: the mean over records counts each record once', Math.abs(lone.gates[2].recordMean - 1000 / 18 / 23) < 1e-9, lone.gates[2].recordMean);
  const low = change((r) => {
    for (let i = 11; i < 23; i++) r.afdb[i] = madeRow('l' + i, 'FFFFFsssss'.repeat(1) + 's', [span(0, 3, '(AFIB'), span(3, 11, '(N')]);
  });
  ok(
    'a lost alarm under 30 % has its own count, and the text gives it',
    low.table.low.base === 12 && low.table.low.lost === 12 && report(low).includes('they lost 12 of 12 true alarms'),
    JSON.stringify(low.table.low)
  );
  ok('R2 does not read the records under 30 %', low.gates[1].n === 11 && low.gates[1].k === 0 && low.reason === 'missed: R3', low.reason);
  ok('too few base alarms: UNDERPOWERED', change((r) => r.halfA.forEach((_, i) => i > 18 && (r.halfA[i] = madeRow(String(i), 'ssssssssss')))).status === 'UNDERPOWERED');
  ok('too few found records: UNDERPOWERED', change((r) => [0, 1, 2, 3].forEach((i) => (r.afdb[i] = madeRow('h' + i, 'ssssssssss', [span(0, 10, '(AFIB')])))).status === 'UNDERPOWERED');
  ok('a failed base check: UNKNOWN', change((r) => (r.halfA[3].baseOk = false)).status === 'UNKNOWN');
  ok('a candidate share above the base: UNKNOWN', change((r) => (r.halfA[3].onlyRemoves = false)).status === 'UNKNOWN');
  ok('5 absent records of 583 are allowed, 6 are not', change((r) => r.halfA.splice(500, 5)).status === 'PASS' && change((r) => r.halfA.splice(500, 6)).status === 'UNKNOWN');
  const wrongAnswer = rowOf(winsOf('FFFFFFssss'), { suspiciousPct: 60, verdict: 'no-af' }, true, null, null);
  ok('a published answer that the two limits do not give fails the base check', wrongAnswer.baseOk === false);
  ok('a window cut that differs from the shipped answer fails the base check', rowOf(winsOf('FFFFFFssss'), { suspiciousPct: 60, verdict: 'possible-af' }, false, null, null).baseOk === false);
  ok(
    'a candidate share above the published share is seen',
    rowOf(winsOf('FFFFFFssss'), { suspiciousPct: 10, verdict: 'occasional-irregular' }, true, null, null).onlyRemoves === false && madeRow('m', 'FFFFFFssss').onlyRemoves
  );
  const at = (n) => good.byN.find((x) => x.n === n);
  ok('the table of N: 30 false alarms at 5 and 5 at 6', at(5).falseAlarms === 30 && at(6).falseAlarms === 5 && at(6).highFound === 11 && at(6).lowFound === 0, JSON.stringify(at(6)));
  ok('the table of N: windows that count at 6 and at 7', at(6).windowsCounted === 292 && at(7).windowsCounted === 220, at(6).windowsCounted + ' ' + at(7).windowsCounted);
  const odds = change((r) => {
    r.halfA[0] = { ...madeRow('0', 'FFgFFgFsFxsssssss'), cut: true };
    r.halfA[1] = madeRow('1', 'gxg');
    r.halfA[2] = madeRow('2', 'FFFFFgFFFFF');
    r.afdb[0] = madeRow('h0', 'FFFFFFxssssss', [span(0, 13, '(AFIB')]);
    const parts = [5, 6, 11, 12, 23, 24, 1].flatMap((n) => [
      ['F'.repeat(n), '(AFIB'],
      ['s', '(N']
    ]);
    let t = 0;
    const segs = parts.map(([text, label]) => span(t, (t += text.length), label));
    r.afdb[1] = madeRow('h1', parts.map((x) => x[0]).join('') + 'gs', [...segs, span(t, t + 1, '(AFIB'), span(t + 1, t + 2, '(N')]);
  });
  ok('the runs that a dropout or a sparse window ends', JSON.stringify(odds.ends) === JSON.stringify({ halfA: { gap: 3, sparse: 1 }, afdb: { gap: 0, sparse: 1 } }), JSON.stringify(odds.ends));
  ok('no stretch of 6 is apart from no window at all', odds.noStretch.halfA === 1 && odds.transitions.halfA.insufficient.insufficient === 1, JSON.stringify(odds.noStretch));
  ok('the records with a cut sample have their count, and the text gives it', odds.cut.halfA === 1 && report(odds).includes('cut at 16 bits: 1 in half A, 0 in afdb'));
  const lengths = Object.fromEntries(odds.episodes.map((e) => [e.length, e.all]));
  // the sample has 9 long episodes of 20 and 12 short ones of 6; h0 has one of 12 scored windows
  ok('episodes: each edge of the lengths is in its own group', JSON.stringify(lengths) === JSON.stringify({ '1 to 5': 2, '6 to 11': 14, '12 to 23': 12, '24 or more': 1 }), JSON.stringify(lengths));
  ok('episodes: one with no scored window is apart from one with a single window', odds.episodesUnseen === 1, odds.episodesUnseen);
  ok('a window over a change of rhythm is mixed, and no AF window', (({ af }) => af.windows === 3 && af.other.mixed === 1)(madeRow('m', 'FFFFFF', [span(0, 2.5, '(N'), span(2.5, 6, '(AFIB')])));
  ok('a dropout window has no label', (({ af }) => af.windows === 2 && af.other.AFL === 0)(madeRow('m', 'FFgg', [span(0, 3, '(AFIB'), span(3, 4, '(AFL')])));
  ok('the verdict object counts the missed gates', verdictObject(few, { commit: null, commitReason: 'self-test' }).result.missed === 1);
  const aged = summarize(sampleRows(), [], {
    ages: new Map([
      ['0', 9],
      ['1', 10],
      ['2', null]
    ])
  });
  ok('ages: under 60, from 60 and absent are apart', aged.ages.under60.base === 1 && aged.ages.from60.base === 1 && aged.ages.absent.records === 558);
  const groups = ageGroups('ID,Age_group,Sex\n1,3,0\n"0002",NaN,1\n3,15,1\n4,,1\n5,16,1');
  ok(
    'the age table: an absent or a wrong cell is null',
    groups.get('0001') === 3 && groups.get('0002') === null && groups.get('0003') === 15 && groups.get('0004') === null && groups.get('0005') === null
  );
  ok(
    'the limit of the owner permits 5 alarms in 560 people, and it needs 149 people for none',
    good.owner.permitted === 5 && permittedAlarms(148) === null && permittedAlarms(149) === 0,
    good.owner.permitted
  );

  // 6 · the lists and the readers
  const hex = 'a'.repeat(64);
  ok('a list line gives its name and its hash', parseList(hex + '  0003.dat\n').get('0003.dat') === hex);
  let refused = '';
  try {
    parseList(hex + '  ../0003.dat\n');
  } catch (e) {
    refused = e.message;
  }
  ok('a list line with a folder is refused', refused !== '');
  ok(
    'units: mV, uV, no unit, and another unit is refused',
    unitMicrovolts('200(0)/mV') === 1000 && unitMicrovolts('200/uV') === 1 && unitMicrovolts('200') === 1000 && throws(() => unitMicrovolts('200/mmHg'))
  );
  const tone = (hz) => Math.max(...toQuarterRate(Float64Array.from({ length: 4000 }, (_, i) => 1000 * Math.sin((2 * Math.PI * hz * i) / 1000))).subarray(100, 900));
  ok('the filter keeps 20 Hz and stops 200 Hz', tone(20) > 980 && tone(200) < 20, tone(20) + ' ' + tone(200));
  ok(
    'a constant stays, to the last sample',
    toQuarterRate(new Float64Array(4001).fill(500)).every((v) => v === 500)
  );
  ok('the longest stretch has no absent sample', longestStretch(Float64Array.from([1, NaN, 2, 3, 4, NaN, 5])).join() === '2,3,4');

  // 7 · the whole path on made-up records
  const r7 = mulberry32(5);
  const secs = 900;
  const steady = beatTimes(secs, () => false, r7);
  const wild = beatTimes(secs, (t) => t > 300, r7);
  const a = madeSignal(steady, secs, 1000, r7);
  const a2 = madeSignal(wild, secs, 1000, r7);
  const flat = new Int16Array(a.length);
  const heaA = (id, fs = 1000) => Buffer.from(id + ' 2 ' + fs + ' ' + a.length + '\n' + id + '.dat 16 1000(0)/mV 16 0 0 0 0 ECG_I\n' + id + '.dat 16 1000(0)/mV 16 0 0 0 0 ECG_II\n');
  const setA = new Map([
    ['0001.hea', heaA('0001')],
    ['0001.dat', int16Bytes([flat, a])],
    ['0002.hea', heaA('0002')],
    ['0002.dat', int16Bytes([flat, a2])],
    ['0003.hea', heaA('0003', 500)],
    ['0003.dat', int16Bytes([flat, a])]
  ]);
  const b = madeSignal(wild, secs, 250, r7);
  const setB = new Map([
    ['04000.hea', Buffer.from('04000 2 250 ' + b.length + '\n04000.dat 16 1000 16 0 0 0 0 ECG1\n04000.dat 16 1000 16 0 0 0 0 ECG2\n')],
    ['04000.dat', int16Bytes([b, new Int16Array(b.length)])],
    ['04000.qrs', packAnn(wild.map((t) => ({ sample: Math.round(t * 250), code: 1 })))],
    [
      '04000.atr',
      packAnn([
        { sample: 10, code: 28, aux: '(N' },
        { sample: 300 * 250, code: 28, aux: '(AFIB' }
      ])
    ],
    ['00735.hea', Buffer.from('00735 0 250 100\n')]
  ]);
  const sets = { halfA: memorySet(setA), afdb: memorySet(setB) };
  const run = runSets(sets);
  const [p1, p2] = run.rows.halfA;
  const [q] = run.rows.afdb;
  ok('path: a steady record reads no-af by both rules, from lead II', p1?.id === '0001' && p1.base === 'no-af' && p1.cand === 'no-af' && p1.baseOk);
  ok('path: a long irregular stretch keeps its alarm', p2?.base === 'possible-af' && p2.cand === 'possible-af' && p2.baseOk);
  ok(
    'path: the labelled record is class H, with one episode that both rules find',
    q?.cls === 'H' && q.baseOk && q.af.episodes.length === 1 && q.af.episodes[0].base && q.af.episodes[0].cand,
    JSON.stringify(q?.af)
  );
  ok('path: a wrong sampling rate is unread, with its reason', run.unread.length === 1 && run.unread[0].record === 'halfA/0003' && /500/.test(run.unread[0].why), JSON.stringify(run.unread));
  ok('path: a header with no signal file is no record', recordIds(sets.afdb.list).join() === '04000');
  ok(
    'a listed file that differs or is absent is named',
    checkFiles(
      sets.halfA.io,
      new Map([
        ['0001.dat', hex],
        ['0001.hea', sets.halfA.list.get('0001.hea')],
        ['0009.dat', hex]
      ])
    ).join() === '0001.dat,0009.dat'
  );
  ok(
    'a file outside the list is refused',
    throws(() => listed(sets.halfA.io, new Map()).read('0001.dat'))
  );

  const small = (values, field) => {
    const files = new Map([
      ['0004.hea', Buffer.from('0004 2 1000 ' + values.length + '\n0004.dat 16 ' + field + ' 16 0 0 0 0 ECG_I\n0004.dat 16 ' + field + ' 16 0 0 0 0 ECG_II\n')],
      ['0004.dat', int16Bytes([new Int16Array(values.length), Int16Array.from(values)])]
    ]);
    return loadHalfA(memorySet(files).io, '0004');
  };
  const cutUp = small([...Array(200).fill(900), ...Array(100).fill(-32768), ...Array(4000).fill(700)], '1000(500)/mV');
  ok(
    'reader: the zero, lead II and the longest stretch between absent samples',
    cutUp.int16.length === 1000 && cutUp.int16.every((v) => v === 200) && cutUp.cut === 0,
    cutUp.int16.length + ' ' + cutUp.int16[0]
  );
  const loud = small(Array(400).fill(700), '1(0)/mV');
  ok('reader: a sample over 16 bits is cut and counted', loud.cut === 100 && loud.int16[0] === 32767, loud.cut);
  const deep = small(Array(400).fill(-700), '1(0)/mV');
  ok('reader: a sample under the lower limit is cut and counted', deep.cut === 100 && deep.int16[0] === -32768, deep.cut);
  const lab = loadAfdb(sets.afdb.io, '04000');
  ok('reader: the last label goes to the end of the record, and no sample is cut', lab.segs[1].to === b.length && lab.cut === 0, lab.segs[1].to);
  const peaks = new Map([
    ['0001.hea', Buffer.from(heaA('0001').toString().replaceAll('1000(0)/mV', '36(0)/mV'))],
    ['0001.dat', setA.get('0001.dat')]
  ]);
  const peaksRun = runSets({ halfA: memorySet(peaks), afdb: memorySet(new Map()) });
  ok('path: a record with a cut sample has its mark, and the others have none', peaksRun.rows.halfA[0]?.cut === true && p1?.cut === false, JSON.stringify(peaksRun.unread));
  ok('the text names each input folder', report({ ...good, inputs: ['halfA: 560 records in /A'] }).includes('560 records in /A'));
  const both = new Map([
    ...setB,
    [
      '04000.qrsc',
      packAnn([
        { sample: 500, code: 1 },
        { sample: 1000, code: 1 }
      ])
    ]
  ]);
  ok('reader: the corrected beats come first, and the signal ends one second after the last', loadAfdb(memorySet(both).io, '04000').int16.length === 1250);
  both.set('04000.hea', Buffer.from('04000 2 250 ' + b.length + '\n04000.dat 16 0.001 16 0 0 0 0 ECG1\n04000.dat 16 1000 16 0 0 0 0 ECG2\n'));
  const late = Int16Array.from(b);
  late[5000] = 30000;
  const after = new Map([...both, ['04000.dat', int16Bytes([late, new Int16Array(b.length)])]]);
  after.set('04000.hea', Buffer.from('04000 2 250 ' + b.length + '\n04000.dat 16 500 16 0 0 0 0 ECG1\n04000.dat 16 1000 16 0 0 0 0 ECG2\n'));
  ok('reader: a sample over the limit after the end of the signal is not counted', loadAfdb(memorySet(after).io, '04000').cut === 0);
  ok('reader: a cut sample of afdb is counted', loadAfdb(memorySet(both).io, '04000').cut > 0);
  const fake = { ECGMorph: { analyze: () => ({ types: ['N', 'V'], af: { verdict: 'no-af' } }) } };
  const seen = installOwnCapture(fake);
  fake.ECGMorph.analyze(null, null, 250, [1, 2, 3], [800, 810], [1, 0.5], [0, 1], {});
  ok('capture: the types, the quality and the dropout mask are those of the shipped call', JSON.stringify([seen.last.types, seen.last.sqi, seen.last.spansGap]) === '[["N","V"],[1,0.5],[0,1]]');

  // 8 · every check before the first signal
  const paths = new Map([
    ['/a.list', [...sets.halfA.list].map(([n, x]) => x + '  ' + n).join('\n')],
    ['/b.list', [...sets.afdb.list].map(([n, x]) => x + '  ' + n).join('\n')],
    ['/ages', 'ID,Age_group\n1,3\n2,NaN\n']
  ]);
  const hash = (t) => createHash('sha256').update(t).digest('hex');
  // as on the disk, the hash of a file that does not exist is an error
  const shaOf = (now, x) => {
    if (now.has(x)) return hash(now.get(x));
    if (x.startsWith(ROOT)) return 'code';
    throw new Error('no such file: ' + x);
  };
  const tryOpen = ({ files = {}, flags = {}, code = {}, change: broken = null, expected = { halfA: 3, afdb: 1 }, maxUnread = 1, headersOnly = false, viaMain = false } = {}) => {
    // `null` leaves the limit to the default of the tool
    const limit = maxUnread == null ? {} : { maxUnread };
    const now = new Map([...paths, ...Object.entries(files)]);
    const args = { '--half-a': '/A', '--half-a-list': '/a.list', '--afdb': '/B', '--afdb-list': '/b.list', '--ages': '/ages' };
    for (const f of ['--half-a-list', '--afdb-list', '--ages']) args[f + '-sha'] = hash(now.get(args[f]));
    Object.assign(args, flags);
    const opened = [];
    const reads = [];
    const wrap = (io, dir) => ({ ...io, read: (n) => (reads.push(n), io.read(n)), sha: (n) => (opened.push(dir + n), n === broken ? hex : io.sha(n)) });
    const d = { has: (x) => now.has(x), text: (x) => now.get(x), sha: (x) => shaOf(now, x), folder: (x) => wrap(x === '/A' ? sets.halfA.io : sets.afdb.io, x) };
    if (viaMain) {
      const said = [];
      const { log, error } = console;
      console.log = (l) => said.push(l);
      console.error = console.log;
      try {
        const exit = main([...(viaMain === 'run' ? [] : ['--headers']), ...Object.entries(args).flat()], d, { code, expected, ...limit });
        return { exit, said, opened, reads };
      } finally {
        Object.assign(console, { log, error });
      }
    }
    return { ...openRun((f) => args[f], d, { code, expected, ...limit, headersOnly }), opened, reads };
  };
  const why = (x) => (x.stop ? x.stop.status + ' ' + x.stop.reason : 'open');
  const fine = tryOpen();
  ok(
    'open: correct input names both folders, their counts and the known ages',
    !fine.stop && fine.inputs.join('|').startsWith('halfA: 3 records in /A|afdb: 1 records in /B|age group known for 1 of 3 people|'),
    why(fine)
  );
  const stops = [
    ['a changed module', { code: { 'clock.js': hex } }, /a hash differs: clock\.js/],
    ['a changed list', { flags: { '--half-a-list-sha': hex } }, /a hash differs: \/a\.list/],
    ['a list that does not exist', { flags: { '--afdb-list': '/none' } }, /a hash differs: \/none/],
    ['a changed age table', { flags: { '--ages-sha': hex } }, /a hash differs: \/ages/],
    ['a list with too many people', { expected: { halfA: 2, afdb: 1 } }, /halfA gives 3 records, and the plan has 2/],
    ['a list of afdb with too few records', { expected: { halfA: 3, afdb: 23 } }, /afdb gives 1 records/],
    ['a list line with no hash', { files: { '/a.list': 'no hash here' } }, /no usable form/],
    ['an age table with no age column', { files: { '/ages': 'ID,Sex\n1,0' } }, /no usable form/],
    ['an age table for other people', { files: { '/ages': 'ID,Age_group\n77,3' } }, /no age group/]
  ];
  for (const [name, change2, want] of stops) {
    const x = tryOpen(change2);
    ok('open: ' + name + ' stops the run, and no file of a set is open', want.test(why(x)) && why(x).startsWith('UNKNOWN') && x.opened.length === 0, why(x));
  }
  // the channel rule, and the headers before the first signal
  const named = (...names) => pickChannel(names.map((desc) => ({ desc })));
  ok('channel: lead II wins over an ECG that stands first', named('ECG', 'II').at === 1 && named('ECG_I', 'ECG_II').at === 1 && named('ECG', 'II').rule === 'lead II');
  ok('channel: with no lead II, the first name with ECG in it', named('ECG').at === 0 && named('RESP', 'ECG', 'ECG_V5').at === 1 && named('NIBP', 'my_ecg').at === 1);
  ok('channel: a pressure, a breath or another lead gives none', named('NIBP', 'RESP') === null && named('I', 'III') === null && named() === null);
  const oneName = (name) => {
    const files = new Map([
      ['0007.hea', Buffer.from('0007 2 1000 ' + a.length + '\n0007.dat 16 1000(0)/mV 16 0 0 0 0 ' + name + '\n0007.dat 16 1000(0)/mV 16 0 0 0 0 NIBP\n')],
      ['0007.dat', int16Bytes([a2, flat])]
    ]);
    return memorySet(files);
  };
  const runOne = (name) => runSets({ halfA: oneName(name), afdb: { ...sets.afdb, list: new Map() } });
  const byEcg = runOne('ECG');
  ok(
    'path: a record with one channel of the name ECG reads as with lead II',
    byEcg.unread.length === 0 && byEcg.rows.halfA[0].base === p2.base && byEcg.rows.halfA[0].cand === p2.cand && byEcg.rows.halfA[0].baseOk
  );
  const both2 = summarize({ halfA: [...run.rows.halfA, ...byEcg.rows.halfA], afdb: [] }, [], { expected: { halfA: 3, afdb: 0 } });
  const split = both2.channels;
  ok(
    'the split of half A by channel has its own line for each half of the rule',
    split['lead II'].records === 2 &&
      split['lead II'].base === 1 &&
      split['ECG in the name'].records === 1 &&
      split['ECG in the name'].base === 1 &&
      /channel by ECG in the name: 1 records, 1 alarms/.test(report(both2)),
    JSON.stringify(split)
  );
  const noEcg = runOne('RESP');
  ok('path: a record with no usable channel is unread, with its reason', noEcg.rows.halfA.length === 0 && noEcg.unread.length === 1 && /no usable channel/.test(noEcg.unread[0].why));
  const mixed = memorySet(
    new Map([
      ['0008.hea', Buffer.from('0008 2 1000 10\n0008.dat 16 200/mmHg 16 0 0 0 0 ART\n0008.dat 16 200/uV 16 0 0 0 0 ECG\n')],
      ['0008.dat', Buffer.alloc(40)]
    ])
  );
  ok('channel: the unit is that of the channel, not of the first line', headHalfA(mixed.io, '0008').uv === 1);
  ok('channel: a lead II that stands first wins over an ECG after it', named('II', 'ECG').at === 0 && named('II', 'ECG').rule === 'lead II');
  const headA =
    (body, has = true) =>
    () =>
      headHalfA(memorySet(new Map([['0009.hea', Buffer.from('0009 2 1000 10\n' + body)], ...(has ? [['0009.dat', Buffer.alloc(40)]] : [])])).io, '0009');
  const saysWhy = (f, re) => {
    try {
      f();
    } catch (e) {
      return re.test(e.message);
    }
    return false;
  };
  const lineOf = (name, format = 16) => '0009.dat ' + format + ' 200/mV 16 0 0 0 0 ' + name + '\n';
  ok(
    'header: a signal file that is not in the set is refused',
    headA(lineOf('ECG') + lineOf('NIBP'))().sig.desc === 'ECG' && saysWhy(headA(lineOf('ECG') + lineOf('NIBP'), false), /signal file of the header/)
  );
  ok('header: two formats in one signal file are refused', saysWhy(headA(lineOf('ECG') + lineOf('NIBP', 212)), /two formats/));
  const afdbLess = (gone) => () => headAfdb(memorySet(new Map([...both].filter(([n]) => !n.includes(gone)))).io, '04000');
  ok(
    'header: a record of afdb with no signal, no labels or no beats is refused',
    ['.dat', '.atr', '.qrs'].every((x) => saysWhy(afdbLess(x), new RegExp('no file \\' + x))) && afdbLess('.none')().rule === 'signal 1'
  );
  ok(
    'headers: each reason has its count',
    censusLines({ byRule: { halfA: {}, afdb: {} }, unread: [{ why: 'a' }, { why: 'b' }, { why: 'a' }] })
      .slice(-3)
      .join('|') === 'headers that the tool cannot use: 3|  2 · a|  1 · b'
  );
  const isHead = (n) => n.endsWith('.hea');
  const heads = tryOpen({ headersOnly: true });
  ok(
    'headers: the count by rule, and each reason',
    heads.census.byRule.halfA['lead II'] === 2 && heads.census.byRule.afdb['signal 1'] === 1 && heads.census.unread.length === 1 && heads.inputs.includes('halfA headers: 2 by lead II'),
    heads.inputs?.join('|')
  );
  ok(
    'headers: no signal file is open, for its hash or for its samples',
    heads.opened.length > 0 && heads.opened.every(isHead) && heads.reads.length > 0 && heads.reads.every(isHead),
    heads.opened.join()
  );
  const tooMany = tryOpen({ maxUnread: 0.01 });
  ok(
    'open: over 1 % of records with no usable header stops the run, and no signal is open',
    /the headers permit 3 records of 4/.test(why(tooMany)) && why(tooMany).startsWith('UNKNOWN') && tooMany.opened.every(isHead) && tooMany.reads.every(isHead),
    why(tooMany)
  );
  ok('open: the limit of a run is 1 % when nobody names one', /the headers permit 3 records of 4/.test(why(tryOpen({ maxUnread: null }))));
  const go = tryOpen({ viaMain: true });
  ok(
    'main --headers: it reads headers only, and it exits 0',
    go.exit === 0 && /No signal was open/.test(go.said.at(-1)) && go.opened.length > 0 && go.opened.every(isHead) && go.reads.length > 0 && go.reads.every(isHead),
    go.exit + ' ' + go.opened.join()
  );
  const halt = tryOpen({ viaMain: true, maxUnread: null });
  ok(
    'main --headers: a stop exits 2, says why, and opens no signal',
    halt.exit === 2 && /^STOP: the headers permit 3/.test(halt.said.at(-1)) && halt.said.some((l) => /1 · sampling rate 500/.test(l)) && halt.opened.every(isHead) && halt.reads.every(isHead),
    halt.exit + ' ' + halt.said.at(-1)
  );
  const noRun = tryOpen({ viaMain: 'run', maxUnread: null });
  ok(
    'main: a run with over 1 % of unusable headers is UNKNOWN, and no signal is open',
    noRun.exit !== 0 && /"status":"UNKNOWN"/.test(noRun.said.at(-1)) && noRun.opened.every(isHead) && noRun.reads.every(isHead),
    noRun.exit + ' ' + noRun.opened.join()
  );
  ok('open: the limit is over, not at', !tryOpen({ maxUnread: 0.25 }).stop && !!tryOpen({ maxUnread: 0.249 }).stop);
  ok('open: a changed header stops the run before the census', /1 headers are absent or differ from the list, the first is 0002\.hea/.test(why(tryOpen({ change: '0002.hea' }))));
  ok('headers: the census and the run agree on each unread record', JSON.stringify(headerCensus(sets).unread) === JSON.stringify(run.unread));
  ok('open: a changed signal file stops the run', /1 files are absent or differ from the list, the first is 0002\.dat/.test(why(tryOpen({ change: '0002.dat' }))));
  ok(
    'open: each module of the realm has a hash in the tool',
    ['ecgdex-morph.js', 'ecgdex-dsp.js', 'clock.js', 'kernel-constants.js', 'tools/build-core.js', 'tools/af-screen-rhythm-study.mjs', 'tools/ecg-physionet-differential.mjs'].every((f) =>
      /^[0-9a-f]{64}$/.test(CODE[f])
    )
  );

  // 9 · what the result must not hold
  const text = report(good) + JSON.stringify(good) + report(summarize(run.rows, run.unread, { expected: { halfA: 3, afdb: 1 } }));
  ok('the result holds no RMSSD, no heart rate and no spread', !/rmssd|sdnn|bpm|heart|"cv"|entropy|interval/i.test(text));
  ok('the result holds no window count of half A', !/"windows"/.test(JSON.stringify(good.table)) && good.otherWindows.nonAF === 12 * 20, good.otherWindows.nonAF);
  ok(
    'the verdict object is valid for each status',
    [good, few, stopped('NOT_RUN', 'no set named'), stopped('UNKNOWN', 'a hash differs')].every((s) => verdictObject(s, { commit: null, commitReason: 'self-test' }).status === s.status)
  );

  if (fail) {
    console.log('\n' + fail + ' of ' + (pass + fail) + ' selftests FAILED');
    return 1;
  }
  console.log('\nall ' + pass + ' selftests passed');
  return 0;
}
function throws(f) {
  try {
    f();
  } catch {
    return true;
  }
  return false;
}

/* ── command line ────────────────────────────────────────────────────────────────────────────── */
const VALUED = ['--half-a', '--half-a-list', '--half-a-list-sha', '--ages', '--ages-sha', '--afdb', '--afdb-list', '--afdb-list-sha'];
const BOOLEAN = ['--selftest', '--verdict-sample', '--json', '--headers'];

const disk = {
  has: existsSync,
  text: (p) => readFileSync(p, 'utf8'),
  sha: fileSha,
  folder
};

/**
 * Every check that comes before the first signal. It gives a stop with its reason, or the sets, the
 * ages and the lines that name the input. The order counts: no file of a set is open before the
 * hash of its list and its count of records are correct.
 */
export function openRun(val, d, { code = CODE, expected = EXPECTED, maxUnread = GATE.maxUnread, headersOnly = false } = {}) {
  const stop = (why) => ({ stop: stopped('UNKNOWN', why, expected) });
  const differs = Object.keys(code).filter((f) => d.sha(join(ROOT, f)) !== code[f]);
  for (const f of ['--half-a-list', '--ages', '--afdb-list']) if (!d.has(val(f)) || d.sha(val(f)) !== val(f + '-sha')) differs.push(val(f));
  if (differs.length) return stop('a hash differs: ' + differs.join(', '));
  const sets = {};
  const inputs = [];
  let ages;
  try {
    for (const [set, flag] of [
      ['halfA', '--half-a'],
      ['afdb', '--afdb']
    ]) {
      const list = parseList(d.text(val(flag + '-list')));
      const n = recordIds(list).length;
      if (n !== expected[set]) return stop('the list of ' + set + ' gives ' + n + ' records, and the plan has ' + expected[set]);
      sets[set] = { io: d.folder(val(flag)), list };
      inputs.push(set + ': ' + n + ' records in ' + val(flag));
    }
    ages = ageGroups(d.text(val('--ages')));
  } catch (e) {
    return stop('an input list has no usable form: ' + e.message);
  }
  const known = recordIds(sets.halfA.list).filter((id) => ages.get(id) != null).length;
  if (!known) return stop('the age table gives no age group for a listed person');
  inputs.push('age group known for ' + known + ' of ' + expected.halfA + ' people');
  /* The headers come first, alone. The first run read each signal before it knew that 256 records had no
     channel for it. A set with too many unusable headers now stops here, and no signal is open. */
  const headers = Object.values(sets).flatMap((s) => checkFiles(s.io, new Map([...s.list].filter(([n]) => n.endsWith('.hea')))));
  if (headers.length) return stop(headers.length + ' headers are absent or differ from the list, the first is ' + headers[0]);
  const census = headerCensus(sets);
  inputs.push(...censusLines(census));
  const wanted = expected.halfA + expected.afdb;
  if (census.unread.length > maxUnread * wanted) return { ...stop('the headers permit ' + (wanted - census.unread.length) + ' records of ' + wanted), inputs };
  if (headersOnly) return { census, inputs };
  const bad = Object.values(sets).flatMap((s) => checkFiles(s.io, s.list));
  if (bad.length) return stop(bad.length + ' files are absent or differ from the list, the first is ' + bad[0]);
  return { sets, ages, inputs };
}

/** `d` and `opts` are for the self-test, which counts the files that a mode reads. */
function main(argv, d = disk, opts = {}) {
  refuseUnknownArgvOrExit(argv, { valued: VALUED, boolean: BOOLEAN }, { tool: TOOL });
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  const val = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
  const finish = (s, opts) => {
    const v = verdictObject(s);
    console.log(argv.includes('--json') ? JSON.stringify({ verdict: v, result: s }, null, 2) : report(s) + '\n' + JSON.stringify(v));
    return exitFor(s.status, opts);
  };
  const absent = VALUED.filter((f) => val(f) == null);
  if (absent.length) return finish(stopped('NOT_RUN', 'the run needs ' + absent.join(' ')), { couldNotLook: true });
  if (argv.includes('--headers')) {
    const h = openRun(val, d, { ...opts, headersOnly: true });
    for (const l of h.inputs || []) console.log(l);
    console.log(h.stop ? 'STOP: ' + h.stop.reason : 'the headers permit a run. No signal was open.');
    return h.stop ? 2 : 0;
  }
  const open = openRun(val, d, opts);
  if (open.stop) {
    for (const i of open.inputs || []) console.error(i);
    return finish(open.stop);
  }
  const { sets, ages, inputs } = open;
  for (const i of inputs) console.error(i);
  const { rows, unread } = runSets(sets, (m) => console.error(m));
  return finish({ ...summarize(rows, unread, { ages }), inputs });
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
