#!/usr/bin/env node
/**
 * tools/breathing-rate-round2.mjs — round 2 of study 2 of briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * IS THE MEDIAN OF THE EPOCH RATES OF PPGDEX A BETTER RECORD RATE THAN THE RATE THAT PPGDEX SHIPS?
 *
 * The pre-statement `pre-statements/2026-12-22-ppgdex-resp-rate-round-2.md` fixes the estimator, the
 * set, the six lines and the status rule. This tool applies that text and nothing else. The reference,
 * the statistics, the seed and the draw count are the exports of the tool of round 1,
 * `tools/breathing-rate-study.mjs`. This tool does not edit that file, so its hash stays the hash that
 * the two pre-statements name.
 *
 *   node tools/breathing-rate-round2.mjs --selftest
 *   node tools/breathing-rate-round2.mjs --verdict-sample
 *   node tools/breathing-rate-round2.mjs --isleeps DIR [--json]
 *   node tools/breathing-rate-round2.mjs --isleeps DIR --smoke N
 *
 * THE ONE NEW COMPUTATION is `epochMedian`: the median of `epochs[].respRate` of `PPGDSP.analyze` over
 * the epochs that have a rate. A record with fewer than 12 such epochs has no rate.
 *
 * WHAT THIS TOOL MUST NOT DO
 *   1 · IT MUST NOT READ A SIGNAL BEFORE THE STAMP. A run on data needs the two stamp files of the
 *       pre-statement of round 2. Without them the tool opens no record and exits 2.
 *   2 · IT MUST NOT SCORE DIFFERENT CODE. `ppgdex-dsp.js` and the tool of round 1 must have the
 *       SHA-256 that the pre-statement names. If not, the tool opens no record and the status is UNKNOWN.
 *   3 · IT MUST NOT SCORE A DIFFERENT SET. The digest of the `.edf` files must be the digest of the
 *       pre-statement. The tool hashes the bytes that it reads. A different digest is UNKNOWN.
 *   4 · IT MUST NOT COPY AN ESTIMATOR. The shipped rate and the epoch rates come from one call of the
 *       shipped analysis of the record.
 *   5 · `--smoke` PRINTS NO RATE AND NO ERROR. It prints time and counts, and it checks no digest.
 *
 * The tool writes no file and downloads nothing. It prints pooled figures only, and no record name.
 */
import { readFileSync, existsSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import {
  SEED,
  BOOT,
  REF,
  GATES,
  MIN_RECORDS,
  ISLEEPS_LABELS,
  agreement,
  judgeMetric,
  makeStudyRealm,
  ppgEstimates,
  recordReference,
  findFiles,
  edfHeader,
  edfChannel,
  firstSignal,
  withPopulation
} from './breathing-rate-study.mjs';
import { mulberry32 } from './af-screen-rhythm-study.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/breathing-rate-round2.mjs';
export const PRE = 'pre-statements/2026-12-22-ppgdex-resp-rate-round-2.md';
/** The code that the pre-statement names. */
export const CODE = Object.freeze({
  'ppgdex-dsp.js': 'dd810fb1e7f54f89e11d8d2cfd022899860e25e63244bc1e34afed27b7c20291',
  'tools/breathing-rate-study.mjs': '6f475c91c29c2a898f92221749fbf71ced39ff8dc25d509320beb40dd618b336'
});
/** The set that the pre-statement names: 97 `.edf` files, of which 90 hold two belts. */
export const SET = Object.freeze({ files: 97, records: 90, digest: '84fc64ca3ef2686284b3f31bd96aeb870615ce03aa8d825ffa24ff1ac54f2a00' });
export const MIN_EPOCHS = REF.MIN_WINS; // 12, the floor that the reference of round 1 uses for its windows
export const NO_RATE = 'under-12-epochs-with-a-rate';
/* The band of the epoch rate is 0.15 to 0.4 Hz on a grid of 0.002 Hz, which is 0.12 per minute.
   A rate within one grid step of an end counts as "at the end of the band". */
export const BAND_END = Object.freeze({ low: 9, high: 24, step: 0.12 });

const sha = (b) => createHash('sha256').update(b).digest('hex');
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const median = (a) => {
  const s = [...a].sort((x, y) => x - y),
    h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/* ── the estimator ───────────────────────────────────────────────────────────────────────────── */
/** Pure: the record rate of round 2 from the epochs of the shipped analysis. Absence is `null`. */
export function epochMedian(epochs) {
  const rates = (epochs || []).map((e) => e.rate).filter((v) => Number.isFinite(v));
  return rates.length >= MIN_EPOCHS ? { rate: median(rates), n: rates.length, reason: null } : { rate: null, n: rates.length, reason: NO_RATE };
}

/* ── line D ──────────────────────────────────────────────────────────────────────────────────── */
/** Pure: d is the absolute error of the shipped rate minus that of the new rate, one for each record. */
export function lineD(rows, seed = SEED, B = BOOT) {
  const withRef = rows.filter((r) => r.ref != null),
    d = withRef.filter((r) => r.shipped != null && r.fresh != null).map((r) => Math.abs(r.shipped - r.ref) - Math.abs(r.fresh - r.ref));
  const out = {
    withReference: withRef.length,
    n: d.length,
    noShipped: withRef.filter((r) => r.shipped == null).length,
    noFresh: withRef.filter((r) => r.fresh == null).length
  };
  if (d.length < 3) return { ...out, mean: null, ci: null, ok: false };
  const rnd = mulberry32(seed),
    draws = [];
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < d.length; i++) s += d[Math.floor(rnd() * d.length)];
    draws.push(s / d.length);
  }
  draws.sort((x, y) => x - y);
  const ci = [draws[Math.floor(0.025 * (draws.length - 1))], draws[Math.ceil(0.975 * (draws.length - 1))]];
  return { ...out, mean: mean(d), ci, ok: ci[0] > 0 };
}

/* ── the status ──────────────────────────────────────────────────────────────────────────────── */
/** Pure: the six lines and the status of the pre-statement. `guard` names a reason for UNKNOWN. */
export function judgeRound(rows, { guard = null, seed = SEED, B = BOOT } = {}) {
  const pairs = (k) => rows.map((r) => ({ ref: r.ref, est: r[k] })),
    fresh = agreement(pairs('fresh'), seed, B),
    shipped = agreement(pairs('shipped'), seed, B),
    d = lineD(rows, seed, B),
    jf = judgeMetric(fresh, rows.length),
    js = judgeMetric(shipped, rows.length);
  let status = jf.status,
    reason = jf.reason,
    missed = [...jf.missed];
  if (guard) {
    status = 'UNKNOWN';
    reason = guard;
    missed = [];
  } else if (status === 'PASS' || status === 'FAIL') {
    if (!d.ok) missed.push('D');
    status = missed.length ? 'FAIL' : 'PASS';
    reason = missed.length ? 'line(s) missed: ' + missed.join(', ') : null;
  }
  return { status, reason, missed, fresh, shipped, d, shippedStatus: js.status, shippedMissed: js.missed, refShare: jf.refShare };
}

/** Pure: the figures that have no line. */
export function describe(rows) {
  const counts = rows.filter((r) => r.epochsWithRate != null).map((r) => r.epochsWithRate),
    got = rows.filter((r) => r.fresh != null),
    atEnd = got.filter((r) => r.fresh <= BAND_END.low + BAND_END.step || r.fresh >= BAND_END.high - BAND_END.step).length;
  return {
    epochsWithRate: counts.length ? { records: counts.length, least: Math.min(...counts), median: median(counts), largest: Math.max(...counts) } : null,
    atBandEnd: got.length ? { records: got.length, count: atEnd, pct: (100 * atEnd) / got.length } : null
  };
}

export function verdictObject(j, scored, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'breathing-rate-round2',
    status: j.status,
    scope: 'internal',
    population: { checked: scored, eligible: SET.records, excluded: SET.records - scored },
    criterion: { name: 'lines of the pre-statement that the median of the epoch rates misses (A, B, W, C, R, D)', threshold: 0, unit: 'lines', direction: 'lte' },
    /* Only PASS and FAIL judged the lines. For each other status the count of missed lines is absent, not 0. */
    result: j.status === 'PASS' || j.status === 'FAIL' ? { missed: j.missed.length, lines: j.missed } : null,
    evidence: [TOOL, PRE],
    reason: j.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/* ── the refusals before a read ──────────────────────────────────────────────────────────────── */
/** The reason why a run on data is not allowed, or `null`. */
export function stampRefusal(root = ROOT, exists = existsSync) {
  const p = join(root, PRE);
  for (const f of [p, p + '.digicert.tsr', p + '.sectigo.tsr']) if (!exists(f)) return 'no file ' + f.slice(root.length + 1) + '. The pre-statement has no stamp, so the tool reads no record.';
  return null;
}

/** The files of `code` whose bytes are not the bytes of the pre-statement. The self-test gives a made-up table. */
export function codeDrift(root = ROOT, read = readFileSync, code = CODE) {
  return Object.entries(code)
    .filter(([f, want]) => sha(read(join(root, f))) !== want)
    .map(([f]) => f);
}

/** Pure: the digest of a set from `[name, sha256]` pairs: the SHA-256 of the sorted `sha256sum` lines.
    The lines have the form of `find . -name '*.edf'`, so each name starts with `./`. Round 1 used that form. */
export function setDigest(sums) {
  return sha(
    sums
      .map(([name, h]) => h + '  ./' + name + '\n')
      .sort()
      .join('')
  );
}

/* ── the set ─────────────────────────────────────────────────────────────────────────────────── */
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

export const PULSE_THREW = 'pulse-path-threw';
export const ERR_CHARS = 60;
/**
 * One record through the belts and the shipped pulse path. No figure leaves this function by name.
 * `rec.pleth` is the pulse channel, `null`, or a function that reads it. `estimate` is the shipped
 * analysis; the self-test replaces it. A throw of the belt path leaves this function, and the record
 * then has no reference. A throw of the pulse path does not: the record keeps its belt rate and is a
 * row with no rate, so line A counts it as a record with no answer. The row keeps the first 60
 * characters of that throw in `err`, so a fault of the tool does not look the same as a fault of the
 * record. `err` is text for the counts of a full run. It is never a rate, and `--smoke` does not print it.
 */
export function scoreRecord(ctx, rec, estimate = ppgEstimates) {
  const dur = Math.min(...rec.belts.map((b) => b.data.length / b.fs)),
    ref = recordReference(rec.belts[0], rec.belts[1], dur),
    row = { ref: ref.rate, shipped: null, fresh: null, epochsWithRate: null, why: null, err: null };
  try {
    const pleth = typeof rec.pleth === 'function' ? rec.pleth() : rec.pleth;
    if (!pleth) row.why = 'no-pulse-channel';
    else if (!pleth.data.every(Number.isFinite)) row.why = 'absent-samples';
    else {
      const est = estimate(ctx, pleth.data, pleth.fs),
        m = epochMedian(est.epochs);
      row.shipped = est.ppgRespRate;
      row.fresh = m.rate;
      row.epochsWithRate = m.n;
      row.why = m.reason;
    }
  } catch (e) {
    row.shipped = null;
    row.fresh = null;
    row.epochsWithRate = null;
    row.why = PULSE_THREW;
    row.err = String(e && e.message).slice(0, ERR_CHARS);
  }
  return row;
}

/** Pure: the count of rows for each reason of no rate. A pulse path that threw has its text in the key. */
export function noRateCounts(rows) {
  const why = {};
  for (const r of rows) {
    if (!r.why) continue;
    const k = r.why + (r.err ? ': ' + r.err : '');
    why[k] = (why[k] || 0) + 1; // absence-ok: a tally starts at zero for a key not yet counted, never a measured value
  }
  return why;
}

/** Pure: the one line of `--smoke`. It holds counts only: no rate and no text of an error. */
export function smokeLine(res) {
  const threw = Object.values(res.refused).reduce((s, n) => s + n, 0);
  return 'isleeps: ' + res.found + ' opened, ' + res.rows.length + ' read, ' + threw + ' with a belt path that threw. No rate and no error text is printed. No digest is checked.';
}

/** The readers of `runRound`. The self-test replaces each one, so it opens no file. */
const IO = Object.freeze({ realm: makeStudyRealm, find: findFiles, header: readHeader, read: readFileSync, channel: edfChannel, score: scoreRecord });

/** Read the set. With no limit each `.edf` file is hashed, so the digest covers all 97 files. */
export function runRound(dir, { limit = Infinity, log = () => {}, io = IO } = {}) {
  const ctx = io.realm(),
    rows = [],
    refused = {},
    sums = [],
    all = io.find(dir, /\.edf$/i);
  let found = 0;
  for (const p of all) {
    if (found >= limit) break;
    const hd = io.header(p),
      pick = (k) => (hd ? firstSignal(hd.signals, ISLEEPS_LABELS[k]) : null),
      [t, a, g] = ['thorax', 'abdomen', 'pleth'].map(pick);
    const buf = io.read(p);
    sums.push([relative(dir, p), sha(buf)]);
    /* 90 of 97 files hold two belts. The other seven are not eligible, by their header. */
    if (!t || !a) continue;
    found++;
    const t0 = Date.now();
    try {
      const ch = (s) => io.channel(buf, hd, s);
      rows.push(io.score(ctx, { belts: [ch(t), ch(a)], pleth: g ? () => ch(g) : null }));
    } catch (e) {
      /* Only the belt path can throw here. The record has no reference, so it is no row. */
      const k = 'the belt path threw: ' + String(e && e.message).slice(0, ERR_CHARS);
      refused[k] = (refused[k] || 0) + 1; // absence-ok: a tally starts at zero for a key not yet counted, never a measured value
    }
    log('isleeps ' + found + ': ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  }
  const full = limit === Infinity;
  return { found, rows, refused, files: full ? sums.length : null, digest: full ? setDigest(sums) : null };
}

/** Pure: the reason for UNKNOWN from the guards of the run, or `null`. */
export function runGuard({ moved = [], files, digest, found }) {
  if (moved.length) return 'a file changed during the run';
  if (files !== SET.files || digest !== SET.digest) return 'the digest of the set differs: ' + files + ' files, digest ' + String(digest).slice(0, 16);
  if (found !== SET.records) return 'partial data: ' + found + ' of ' + SET.records + ' records with two belts';
  return null;
}

/* ── self-test: made-up numbers only ─────────────────────────────────────────────────────────── */
export function madeUpRows(n, mode, seed = 7) {
  const rnd = mulberry32(seed);
  return Array.from({ length: n }, () => {
    const ref = 12 + 8 * rnd(),
      noise = () => rnd() - 0.5;
    return { ref, shipped: ref - 1.5 + 4 * noise(), fresh: mode === 'better' ? ref + 0.6 * noise() : ref - 1.5 + 4 * noise(), epochsWithRate: 60 };
  });
}

export function verdictSample() {
  const j = judgeRound(madeUpRows(SET.records, 'better'), { B: 200 });
  return verdictObject(j, j.fresh.n, { commit: null, commitReason: '--verdict-sample: made-up rows, no code identity claimed', at: '2026-12-22T00:00:00Z' });
}

export function selftest() {
  let fail = 0;
  let ran = 0;
  const ok = (c, m) => {
    ran++;
    if (!c) fail++;
    console.log((c ? '  ✓ ' : '  ✗ ') + m);
  };
  const ep = (list) => list.map((rate, i) => ({ startSec: 300 * i, rate }));
  const twelve = ep([14, 15, 16, 14, 15, 16, 14, 15, 16, 14, 15, 30]);
  ok(epochMedian(twelve).rate === 15 && epochMedian(twelve).n === 12, '12 epochs with a rate give their median');
  const eleven = epochMedian(ep([14, 15, 16, 14, 15, 16, 14, 15, 16, 14, 15, null, null]));
  ok(eleven.rate === null && eleven.n === 11 && eleven.reason === NO_RATE, '11 epochs with a rate give no rate and the reason');
  ok(epochMedian(ep([...Array(12).fill(10), ...Array(12).fill(20)])).rate === 15, 'an even count gives the mean of the two middle rates');
  ok(epochMedian(null).rate === null && epochMedian([]).n === 0, 'no epoch gives no rate, never a zero');

  const better = madeUpRows(90, 'better'),
    same = madeUpRows(90, 'same'),
    d1 = lineD(better, SEED, 400),
    d0 = lineD(same, SEED, 400);
  ok(d1.ok && d1.mean > 0 && d1.ci[0] > 0 && d1.n === 90, 'line D is met when the new rate has the smaller error');
  ok(!d0.ok && d0.ci[0] <= 0, 'line D is not met when the two rates have the same error');
  const holes = [...better.slice(0, 10).map((r) => ({ ...r, fresh: null })), ...better.slice(10, 15).map((r) => ({ ...r, shipped: null })), { ref: null, shipped: 15, fresh: 15 }, ...better.slice(15)];
  const dh = lineD(holes, SEED, 200);
  ok(dh.n === 75 && dh.noFresh === 10 && dh.noShipped === 5 && dh.withReference === 90, 'a record with one rate absent is out of the mean and in its count');
  ok(lineD(better.slice(0, 2)).ok === false && lineD(better.slice(0, 2)).mean === null, 'under 3 records give no figure and line D is not met');
  const again = lineD(madeUpRows(90, 'better'), 5, 300);
  ok(JSON.stringify(lineD(better, 5, 300)) === JSON.stringify(again), 'the same seed gives the same interval');

  const jp = judgeRound(better, { B: 400 }),
    jf = judgeRound(same, { B: 400 });
  ok(jp.status === 'PASS' && jp.missed.length === 0, 'the better rate passes the six lines');
  ok(jf.status === 'FAIL' && jf.missed.includes('B') && jf.missed.includes('D'), 'a rate with the bias of the shipped rate misses B and D');
  ok(judgeRound(better.slice(0, MIN_RECORDS - 1), { B: 200 }).status === 'UNDERPOWERED', 'under 60 records is UNDERPOWERED');
  const noRef = better.map((r, i) => (i < 30 ? r : { ...r, ref: null }));
  ok(judgeRound([...noRef, ...noRef, ...noRef], { B: 200 }).status === 'UNKNOWN', 'a belt rate on under half of the records is UNKNOWN');
  const jg = judgeRound(better, { guard: 'a file changed during the run', B: 200 });
  ok(jg.status === 'UNKNOWN' && jg.missed.length === 0, 'a guard gives UNKNOWN and never a pass');
  ok(GATES.map((g) => g.id).join('') === 'ABWCR', 'the five gates of round 1 are the first five lines');

  ok(runGuard({ files: SET.files, digest: SET.digest, found: SET.records }) === null, 'the set of the pre-statement has no guard');
  ok(/digest/.test(runGuard({ files: SET.files, digest: 'x', found: SET.records })), 'a different digest is a guard');
  ok(/digest/.test(runGuard({ files: 96, digest: SET.digest, found: SET.records })), 'a different file count is a guard');
  ok(/partial/.test(runGuard({ files: SET.files, digest: SET.digest, found: 89 })), 'a record count below 90 is a guard');
  ok(/changed/.test(runGuard({ moved: ['isleeps'], files: SET.files, digest: SET.digest, found: SET.records })), 'a moved file is a guard');
  const two = [
    ['b.edf', '2'.repeat(64)],
    ['a.edf', '1'.repeat(64)]
  ];
  ok(setDigest(two) === setDigest([two[1], two[0]]) && setDigest(two) === sha('1'.repeat(64) + '  ./a.edf\n' + '2'.repeat(64) + '  ./b.edf\n'), 'the digest is the hash of the sorted sum lines');

  ok(/no stamp/.test(stampRefusal('/x', () => false)) && stampRefusal('/x', () => true) === null, 'a run needs the two stamp files');
  ok(/sectigo/.test(stampRefusal('/x', (f) => !/sectigo/.test(f))), 'one stamp is not enough');
  const good = (p) => (p.endsWith('ppgdex-dsp.js') ? 'dsp' : 'tool');
  ok(codeDrift('/x', good).length === 2, 'different code is named, file by file');
  const table = { 'a.js': sha('bytes of a'), 'b.js': sha('bytes of b') },
    oneRight = (p) => (p.endsWith('a.js') ? 'bytes of a' : 'other bytes'),
    bothRight = (p) => (p.endsWith('a.js') ? 'bytes of a' : 'bytes of b');
  ok(JSON.stringify(codeDrift('/x', oneRight, table)) === '["b.js"]', 'a file with the right bytes is not named, and the other file is');
  ok(codeDrift('/x', bothRight, table).length === 0, 'the code of the pre-statement gives no name');

  const de = describe([
    { fresh: 9.06, epochsWithRate: 20 },
    { fresh: 15, epochsWithRate: 40 },
    { fresh: 23.94, epochsWithRate: 90 },
    { fresh: null, epochsWithRate: 3 }
  ]);
  ok(de.atBandEnd.count === 2 && de.atBandEnd.records === 3 && de.epochsWithRate.least === 3 && de.epochsWithRate.largest === 90, 'the description counts the band ends and the epochs');
  const vu = verdictObject(jg, 90),
    vp = verdictObject(judgeRound(better.slice(0, MIN_RECORDS - 1), { B: 200 }), MIN_RECORDS - 1),
    vf = verdictObject(jf, 90);
  ok(vu.status === 'UNKNOWN' && vu.result === null && vp.status === 'UNDERPOWERED' && vp.result === null, 'a status that judged no line has no result, never 0 missed lines');
  ok(vf.status === 'FAIL' && vf.result.missed === jf.missed.length && verdictObject(jp, 90).result.missed === 0, 'PASS and FAIL hold the count of missed lines');
  const belt = (hz) => ({ fs: 10, data: Float64Array.from({ length: 10 * 3600 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 10)) }),
    belts = [belt(0.25), belt(0.25)],
    pulse = { fs: 10, data: new Float64Array(100) },
    est = () => ({ ppgRespRate: 14, epochs: ep(Array(12).fill(15)) }),
    boom = () => {
      throw new Error('made-up');
    };
  const r0 = scoreRecord(null, { belts, pleth: pulse }, est),
    r1 = scoreRecord(null, { belts, pleth: pulse }, boom),
    r2 = scoreRecord(null, { belts, pleth: boom }, est);
  ok(r0.ref != null && r0.fresh === 15 && r0.shipped === 14 && r0.why === null, 'a made-up record gives its belt rate and the two rates');
  ok(r1.ref === r0.ref && r1.fresh === null && r1.shipped === null && r1.why === PULSE_THREW, 'a pulse path that throws gives a row with the belt rate and no rate');
  ok(r2.ref === r0.ref && r2.fresh === null && r2.why === PULSE_THREW, 'a pulse channel that can not be read gives a row with no rate');
  ok(scoreRecord(null, { belts, pleth: () => pulse }, est).fresh === 15, 'a pulse channel given as a function is read');
  let beltThrew = false;
  try {
    scoreRecord(null, { belts: [belts[0], null], pleth: pulse }, est);
  } catch {
    beltThrew = true;
  }
  ok(beltThrew, 'a belt path that throws leaves the function, so the record is no row');
  ok(r0.err === null && r1.err === 'made-up' && r2.err === 'made-up', 'a pulse path that throws keeps the text of its error in the row');
  const long = 'e'.repeat(ERR_CHARS + 30),
    nr = noRateCounts([r0, r1, r2, { why: NO_RATE, err: null }, { why: PULSE_THREW, err: long.slice(0, ERR_CHARS) }]);
  ok(
    nr[PULSE_THREW + ': made-up'] === 2 && nr[NO_RATE] === 1 && nr[PULSE_THREW + ': ' + 'e'.repeat(ERR_CHARS)] === 1 && Object.keys(nr).length === 3,
    'the counts of no rate name the error of a pulse path, and a row with a rate is in no count'
  );
  const longThrow = scoreRecord(null, { belts, pleth: pulse }, () => {
    throw new Error(long);
  });
  ok(longThrow.err.length === ERR_CHARS, 'the row keeps 60 characters of a long error and no more');

  /* runRound on made-up files: five names, three with two belts, one with one belt, one with no header. */
  const sig = (...labels) => ({ signals: labels.map((label) => ({ label })) }),
    heads = { 'a.edf': sig('Thorax', 'Abdomen', 'Pleth'), 'b.edf': sig('RIP Thorax', 'RIP Abdomen'), 'c.edf': sig('Thorax', 'Pleth'), 'd.edf': null, 'e.edf': sig('Thorax', 'Abdomen') },
    name = (p) => p.slice(p.lastIndexOf('/') + 1),
    opened = [],
    io = {
      realm: () => null,
      find: () => Object.keys(heads).map((n) => '/set/' + n),
      header: (p) => heads[name(p)],
      read: (p) => (opened.push(name(p)), Buffer.from('bytes of ' + name(p))),
      channel: (buf, hd, s) => {
        if (String(buf) === 'bytes of e.edf') throw new Error('short file');
        return s.label;
      },
      score: (ctx, rec) => {
        if (rec.belts[0] === 'RIP Thorax') throw new Error(long);
        return { ref: 15, shipped: null, fresh: null, epochsWithRate: null, why: rec.pleth ? null : 'no-pulse-channel', err: null };
      }
    };
  const full = runRound('/set', { io }),
    wantSums = Object.keys(heads).map((n) => [n, sha('bytes of ' + n)]);
  ok(full.found === 3 && full.rows.length === 1 && full.rows[0].why === null, 'the count of records is the count of files with two belts, and a record whose belt path throws is no row');
  ok(
    full.refused['the belt path threw: ' + 'e'.repeat(ERR_CHARS)] === 1 && full.refused['the belt path threw: short file'] === 1 && Object.keys(full.refused).length === 2,
    'each throw of the belt path is in the count of records with no reference, with 60 characters of its text'
  );
  ok(full.files === 5 && full.digest === setDigest(wantSums) && opened.length === 5, 'a full read hashes each file, also a file with one belt or with no header');
  opened.length = 0;
  const part = runRound('/set', { limit: 1, io });
  ok(
    part.found === 1 && part.rows.length === 1 && part.files === null && part.digest === null && opened.join() === 'a.edf',
    'a limit stops the read after that count of records and gives no digest and no file count'
  );
  const noPulse = runRound('/set', { io: { ...io, header: () => sig('Thorax', 'Abdomen') } });
  ok(noPulse.rows.every((r) => r.why === 'no-pulse-channel') && noPulse.found === 5, 'a record with no pulse channel is a row with its reason');
  const line = smokeLine(full);
  ok(/^isleeps: 3 opened, 1 read, 2 with a belt path that threw\./.test(line) && !/short file|eee/.test(line), 'the smoke line holds counts and no text of an error');
  const holed = agreement([...better.slice(0, 80).map((r) => ({ ref: r.ref, est: r.fresh })), ...Array.from({ length: 10 }, () => ({ ref: r0.ref, est: r1.fresh }))], SEED, 100);
  ok(holed.withReference === 90 && holed.n === 80 && Math.abs(holed.answeredPct - (100 * 80) / 90) < 1e-9, 'line A counts a row with no rate as a record with no answer');
  const v = verdictSample();
  ok(v.schema === 'tepna.verdict/1' && v.gate === 'breathing-rate-round2' && v.population.checked + v.population.excluded === v.population.eligible, 'the sample verdict has the contract shape');
  console.log(fail ? `✗ ${fail} failed of ${ran}` : `all ${ran} selftests passed`);
  return fail ? 1 : 0;
}

/* ── main ────────────────────────────────────────────────────────────────────────────────────── */
const ARGV_SPEC = { valued: ['--isleeps', '--smoke'], boolean: ['--selftest', '--verdict-sample', '--json'] };
const f2 = (v) => (v == null ? 'none' : v.toFixed(2));
const rng = (c) => (c ? ' (' + f2(c[0]) + ' to ' + f2(c[1]) + ')' : '');

function printAgreement(name, a) {
  console.log('\n' + name + ': ' + a.n + ' records, ' + a.withReference + ' with a belt rate, answered ' + f2(a.answeredPct) + ' %');
  if (!a.stats) return console.log('  too few records');
  const s = a.stats;
  console.log('  bias ' + f2(s.bias) + rng(a.ci.bias) + ', limits ' + f2(s.loa[0]) + ' to ' + f2(s.loa[1]));
  console.log('  mean error ' + f2(s.mae) + rng(a.ci.mae) + ', best constant ' + f2(s.constantMae) + ', gain ' + f2(s.gain) + rng(a.ci.gain));
  console.log('  within 2: ' + f2(s.within2) + ' %' + rng(a.ci.within2) + ', within 3: ' + f2(s.within3) + ' %, rank ' + f2(s.rho) + rng(a.ci.rho));
}

function main(argv) {
  const has = (f) => argv.includes(f);
  const val = (f) => (has(f) ? argv[argv.indexOf(f) + 1] : null);
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  const json = has('--json'),
    dir = val('--isleeps'),
    none = { status: 'NOT_RUN', reason: 'no set was read', missed: [] };
  if (!has('--isleeps')) {
    const v = verdictObject(none, 0);
    console.log(json ? JSON.stringify(v, null, 2) : '⊘ NOT RUN: no set named. Give --isleeps DIR. A skip is not a pass.');
    return 0;
  }
  const no = stampRefusal();
  if (no) {
    console.error(TOOL + ': ' + no);
    return 2;
  }
  const drift = codeDrift();
  if (drift.length) {
    const v = verdictObject({ status: 'UNKNOWN', reason: 'a hash of the code differs: ' + drift.join(', ') + '. No record was read.', missed: [] }, 0);
    console.log(json ? JSON.stringify(v, null, 2) : v.status + ': ' + v.reason);
    return exitFor(v.status);
  }
  if (!dir || !existsSync(dir)) {
    console.error(TOOL + ': --isleeps ' + dir + ' does not exist');
    return 2;
  }
  const limit = has('--smoke') ? Number(val('--smoke')) : Infinity;
  if (!(limit > 0) || (has('--smoke') && !Number.isInteger(limit))) {
    console.error(TOOL + ': --smoke needs a whole number above 0');
    return 2;
  }
  const { res, files, moved } = withPopulation({ isleeps: dir }, () => runRound(dir, { limit, log: (m) => console.error('  ' + m) }));
  if (has('--smoke')) {
    console.log(smokeLine(res));
    return 0;
  }
  const guard = runGuard({ moved, files: res.files, digest: res.digest, found: res.found }),
    j = judgeRound(res.rows, { guard }),
    v = verdictObject(j, j.fresh.n),
    why = noRateCounts(res.rows);
  const counts = { found: res.found, read: res.rows.length, refused: res.refused, noRate: why, files: res.files, digest: res.digest, population: files },
    extra = describe(res.rows);
  if (json)
    console.log(
      JSON.stringify(
        { verdict: v, counts, lines: { missed: j.missed, refShare: j.refShare }, fresh: j.fresh, shipped: j.shipped, shippedStatus: j.shippedStatus, shippedMissed: j.shippedMissed, d: j.d, ...extra },
        null,
        1
      )
    );
  else {
    console.log('breathing-rate-round2 · the median of the epoch rates of PpgDex against two effort belts (br/min)');
    console.log(JSON.stringify(counts, null, 1));
    printAgreement('respRateEpochMedian on isleeps', j.fresh);
    console.log('  records with no reference because the belt path threw (not in line A): ' + Object.values(res.refused).reduce((s, n) => s + n, 0));
    console.log('  lines A, B, W, C, R missed: ' + (j.missed.filter((m) => m !== 'D').join(', ') || 'none'));
    console.log('\nline D: ' + j.d.n + ' records with a belt rate and the two rates. No shipped rate: ' + j.d.noShipped + '. No new rate: ' + j.d.noFresh + '.');
    console.log('  mean of d ' + f2(j.d.mean) + rng(j.d.ci) + ', ' + (j.d.ok ? 'met' : 'not met'));
    printAgreement('no line · the shipped respRate on isleeps', j.shipped);
    console.log('  ' + j.shippedStatus + ', lines missed: ' + (j.shippedMissed.join(', ') || 'none'));
    console.log('\nno line · epochs with a rate for each record: ' + JSON.stringify(extra.epochsWithRate));
    console.log('no line · records with the new rate at an end of the band: ' + JSON.stringify(extra.atBandEnd));
    console.log('\n' + v.status + (v.reason ? ': ' + v.reason : ''));
  }
  return exitFor(v.status);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: TOOL });
  process.exitCode = main(argv);
}
