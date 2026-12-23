#!/usr/bin/env node
/**
 * tools/prist-score.mjs — the scoring tool of the study Prist (row Prist of
 * briefs/DEX-STUDY-SERIES-2026-12-22-BRIEF.md)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DO THE SPINDLE DETECTIONS OF EEGDex AGREE WITH THE SPINDLE MARKS OF SLEEP EXPERTS ON AN OPEN SET?
 *
 * The code under test is `EEGDSP.detectSpindles(sig, fs, hypnogram)` in `eegdex-dsp.js`, with the
 * SHA-256 that the stamped text names. The reference is the marks of expert 1 of the DREAMS Sleep
 * Spindles Database. The text `pre-statements/2026-12-23-prist-spindle-count.md` fixes the input
 * path, the match rule, the statistics, the lines and the statuses. This tool applies that text and
 * nothing else.
 *
 *   node tools/prist-score.mjs --selftest
 *   node tools/prist-score.mjs --verdict-sample
 *   node tools/prist-score.mjs --unpack --archive-dir DIR --to NEWDIR
 *   node tools/prist-score.mjs --run --archive-dir DIR --set NEWDIR [--json]
 *
 * THE ORDER OF THE STUDY
 *   1 · The stamp, the stamp check and the GO of the coordinator come first. This tool cannot see
 *       the GO, so the person who runs it owns that step.
 *   2 · `--unpack` checks the four stamped digests and unpacks the archive into a new, empty
 *       directory outside each git worktree. It then checks the four digests again.
 *   3 · `--run` checks the stamp files, the digest of the code under test and the four digests. It
 *       reads the set in place and prints the result. It writes no file.
 *
 * WHAT THIS TOOL MUST NOT DO (the licence of the set, section "The data")
 *   1 · IT WRITES NO FILE OF THE SET AND NO CONVERTED COPY. `--unpack` is the only write. Its target
 *       must be new, and it must be outside each git worktree. `--run` writes nothing.
 *   2 · IT PRINTS NO SIGNAL AND NO MARK. It prints counts, rates and statistics. The positions of
 *       the marks never leave the process.
 *   3 · IT OPENS NO CLOSED FILE. The `Automatic_detection_*` files and the text copy `excerpt*.txt`
 *       are closed. The tool names them with their size from `lstat`, and it never opens them. Thus
 *       the result gives a digest for each file that the tool reads, and a size for each closed file.
 *
 * READINGS OF THE TEXT THAT TERN CHECKS (each is a choice of the author of this tool)
 *   a · A mark is outside the full excerpt when it starts before 0 s or ends more than one sample
 *       period after the last sample. The tolerance of one sample is for the rounding of the marks.
 *   b · The two experts against each other: each list of marks goes through the same merge, span cut
 *       and removal of step 5. Thus expert 2 stands in the place of the rule, which reads NREM only.
 *   c · "Fewer than six values" counts the 5 s values that the hypnogram file holds for the epoch.
 *   d · The bootstrap uses the generator mulberry32 with the seed of the text.
 *   e · "The marks of expert 1 that start after 1,000 s" reads the raw list, before the merge.
 *   f · The second set with the removed marks as FN adds each removed mark to the FN count. It runs
 *       no new match, so no removed mark can turn an FP into a TP.
 *   g · The channel is the signal whose whole label is the name in the stamped text: C3-A1 for
 *       excerpts 1 and 3, CZ-A1 for the other six. Case and outer spaces do not count. No such label,
 *       or two of them, is a refusal. Note 2 gives this reading; it replaces reading g of note 1.
 *   h · A closed file gets its size and no digest. The text asks for the digest of each unpacked
 *       file, and it also closes some of these files. The closed list wins (Tern #21571).
 *
 * THE REPAIRS OF TERN #21571 (each one has a leg in the self-test)
 *   F1 · `--run` prints the full report on each run; `--json` prints it with no plain lines.
 *   F2 · The report carries the credit, the name of the set, the licence name and the first lines.
 *   F3 · `--run` starts the self-test first; a red leg refuses. The legs go to no stdout.
 *   F4 · `--unpack` checks the stamp files first.
 *   F5 · A first line that starts with a digit, a sign or a point is data, never a header.
 *   F6 · The overlap limit and the tie order use a tolerance of 1e-9.
 *   F7 · A refusal of `--run` prints a NOT_RUN verdict with the reason.
 *   F8 · Each excerpt reports `noBaselineEpochs`, `shortEpochs` and the `truncated` flag of the EDF.
 *   F9 · `--unpack` refuses a target inside the archive directory before it writes.
 */
import { readFileSync, existsSync, lstatSync, readdirSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve, basename, relative, isAbsolute } from 'node:path';
import { makeRealm as makeIngestRealm, toArrayBuffer } from './nsrr-eeg-ingest.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry, checkArgv } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/prist-score.mjs';

/* ── the stamped facts ───────────────────────────────────────────────────────────────────────── */
export const PRE = 'pre-statements/2026-12-23-prist-spindle-count.md';
export const PRE_SHA256 = '14cdfc9cd7262e9a7a4feb7632d72ac3b3538c06f41347a2bdaae2b32fbda5df';
export const PRE_STAMPS = ['.digicert.tsr', '.sectigo.tsr'];
export const DSP_FILE = 'eegdex-dsp.js';
export const DSP_COMMIT = '1a87fc771';
export const DSP_SHA256 = 'c9b370742c1b832dd641dd92ddedd007146ab6ec14074ac2536f442f20890cfa';
/** The four files of the download, with the bytes and the SHA-256 of the stamped text. */
export const SET_FILES = Object.freeze({
  'DatabaseSpindles.rar': [47193215, '4eee1f20141a3496c45b241c6b8cee7701774596c9a717c4c6a9e0f347b45818'],
  'Dreams License.txt': [16125, 'e030564aa40b253ae5f3cca57344ea66d81e3a360b70c2a951985498f8cc08e4'],
  'readme.txt': [3467, 'd9b556900d0308cd9d23d13229055472525e7e1c6380ec187c329286e3588f39'],
  'The DREAMS Databases and Assessment Algorithm.pdf': [1551338, 'ac4cc4560c7afb75b58cd5c04a6a88854738a5835d5fdde1d3b0d439e0e69fa2']
});
export const ARCHIVE = 'DatabaseSpindles.rar';
export const EXCERPTS = [1, 2, 3, 4, 5, 6, 7, 8];
/** The sample rate of each excerpt (PDF pp. 19 and 20). */
export const RATE = Object.freeze({ 1: 100, 2: 200, 3: 50, 4: 200, 5: 200, 6: 200, 7: 200, 8: 200 });
/** The label of the channel that the experts scored (PDF pp. 19 and 20). */
export const CHANNEL = Object.freeze({ 1: 'C3-A1', 2: 'CZ-A1', 3: 'C3-A1', 4: 'CZ-A1', 5: 'CZ-A1', 6: 'CZ-A1', 7: 'CZ-A1', 8: 'CZ-A1' });
/** Expert 2 scored excerpts 1 to 6 only (PDF p. 19). */
export const EXPERT2 = [1, 2, 3, 4, 5, 6];
export const FS_FLOOR = 40;
export const EPOCH_SEC = 30;
export const HYP_STEP_SEC = 5;
export const VALUES_PER_EPOCH = EPOCH_SEC / HYP_STEP_SEC;
export const SPAN_TEST_SEC = 1000;
export const IOU = 0.2;
export const IOU_EXTRA = [0.1, 0.25, 0.3];
export const LINES = Object.freeze({ L1: 0.4, L2: 0.3, L3: 0.3, L5lo: 0.67, L5hi: 1.5 });
/** The upper 0.975 point of t with m − 1 degrees of freedom. The text fixes this table. */
export const T_TABLE = Object.freeze({ 6: 2.571, 7: 2.447, 8: 2.365 });
export const MIN_EXCERPTS = 6;
export const MIN_MARKS = 200;
export const L5_MIN_MARKS = 5;
export const SEED = 20261223;
export const BOOT = 2000;
export const SHORT_MARK_SEC = 0.4;
export const IOU_EPS = 1e-9;

/* ── refusals ────────────────────────────────────────────────────────────────────────────────── */
class Refusal extends Error {
  constructor(reason, detail) {
    super(reason + (detail ? ': ' + detail : ''));
    this.reason = reason;
    this.detail = detail || null;
  }
}
const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

/* ── the closed sets (section "The closed sets") ─────────────────────────────────────────────── */
const CLOSED_NAMES = [
  'shhs',
  'mesa',
  'cfs',
  'stages',
  'isruc',
  'dreamt',
  'nsrdb',
  'incart',
  'svdb',
  'ltafdb',
  'shdb-af',
  'fantasia',
  'butqdb',
  'but-qdb',
  'mimic-perform-af',
  'cinc2017',
  'slpdb',
  'dcsm',
  'edb',
  'qtdb',
  'eesm17',
  'eesm19',
  'eesm23',
  'cmeeg-osf-gx36m',
  'sleep-edfx',
  'popane',
  'mass',
  'moda'
];
const CLOSED_RE = new RegExp('(^|[^a-z0-9])(' + CLOSED_NAMES.map((s) => s.replace(/-/g, '\\-')).join('|') + ')([^a-z0-9]|$)');
/** The files of the archive that the tool never opens. */
export const CLOSED_FILE_RE = /^(automatic_detection.*|excerpt\d+\.txt)$/i;
/** Each other DREAMS archive of the record. Only `DatabaseSpindles.rar` is open. */
const OTHER_DREAMS_RE = /^database(?!spindles)[a-z]+\.rar$/i;

/** PURE. The reason when a path names a closed set, else null. */
export function closedPath(p) {
  const low = String(p).toLowerCase();
  if (CLOSED_RE.test(low)) return 'closed-set-path';
  const b = basename(low);
  if (CLOSED_FILE_RE.test(b)) return 'closed-file';
  if (OTHER_DREAMS_RE.test(b)) return 'other-dreams-archive';
  return null;
}

/** Every read of a file of the set goes through here, so no closed file is ever opened. */
function readSetFile(p) {
  const why = closedPath(p);
  if (why) refuse(why, basename(p));
  return readFileSync(p);
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/* ── the stamp and the code under test ───────────────────────────────────────────────────────── */
/** The refusal reason when the stamped text or one of its stamps is absent or moved, else null. */
export function stampCheck(prePath) {
  if (!existsSync(prePath)) return 'stamp-text-absent';
  for (const s of PRE_STAMPS) if (!existsSync(prePath + s)) return 'stamp-file-absent';
  if (sha256(readFileSync(prePath)) !== PRE_SHA256) return 'stamp-text-digest-moved';
  return null;
}

/** The refusal reason when the code under test is not the stamped code, else null. */
export function codeCheck(dspPath, { gitRoot = null } = {}) {
  if (!existsSync(dspPath)) return 'code-under-test-absent';
  if (sha256(readFileSync(dspPath)) !== DSP_SHA256) return 'code-under-test-digest-moved';
  if (gitRoot) {
    const r = spawnSync('git', ['-C', gitRoot, 'merge-base', '--is-ancestor', DSP_COMMIT, 'HEAD'], { encoding: 'utf8' });
    if (r.status !== 0) return 'stamped-commit-not-in-history';
  }
  return null;
}

/** The refusal reason when the download directory is not the stamped one, else null. */
export function downloadCheck(dir, table = SET_FILES) {
  if (!dir || !existsSync(dir)) return 'download-dir-absent';
  const names = readdirSync(dir).filter((n) => !n.startsWith('.'));
  const want = Object.keys(table);
  if (names.length !== want.length) return 'download-file-count-moved';
  for (const n of want) {
    const p = join(dir, n);
    if (!existsSync(p)) return 'download-file-absent';
    const st = lstatSync(p);
    if (!st.isFile()) return 'download-file-not-regular';
    if (st.size !== table[n][0]) return 'download-file-size-moved';
    if (sha256(readFileSync(p)) !== table[n][1]) return 'download-file-digest-moved';
  }
  return null;
}

/* ── the files of the set ────────────────────────────────────────────────────────────────────── */
/**
 * PURE. A marks file: start and duration in seconds (PDF p. 20). The first line that is not blank can
 * be a header, unless it starts with a digit, a sign or a point (F5). Each other line holds two finite numbers and a duration above 0, else a refusal.
 */
const DATA_START_RE = /^[-+.\d]/;
export function parseMarks(text) {
  const marks = [];
  let first = true;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[\s,;]+/);
    const nums = parts.map(Number);
    const numeric = parts.length >= 2 && nums.slice(0, 2).every((x) => Number.isFinite(x));
    if (first && !numeric && !DATA_START_RE.test(line)) {
      first = false;
      continue;
    }
    first = false;
    if (!numeric || parts.length !== 2) refuse('marks-line-unreadable');
    if (!(nums[1] > 0)) refuse('marks-duration-not-positive');
    marks.push({ s: nums[0], d: nums[1] });
  }
  return marks;
}

const HYP_CODES = new Set([5, 4, 3, 2, 1, 0, -1, -2, -3]);
const INT_RE = /^-?\d+$/;
/** PURE. A hypnogram file: one R&K code for each 5 s (PDF pp. 20 and 21). A header line is allowed. */
export function parseHypnogram(text) {
  const out = [];
  let first = true;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (first && !INT_RE.test(line) && !DATA_START_RE.test(line)) {
      first = false;
      continue;
    }
    first = false;
    if (!INT_RE.test(line) || !HYP_CODES.has(Number(line))) refuse('hypnogram-code-unknown');
    out.push(Number(line));
  }
  return out;
}

/** PURE. The map of each 5 s code (section "The input path", step 4). */
export function mapCode(c) {
  if (c === 3 || c === 2) return 'light';
  if (c === 1 || c === 0) return 'deep';
  if (c === 5) return 'wake';
  if (c === 4) return 'rem';
  return null;
}

/**
 * PURE. The 30 s stage of each of `nEpochs` epochs, by the four rules of the vote (Tern #21457).
 * Movement and unknown vote as "no stage". A tie of `light` and `deep` alone gives `light`. Each
 * other tie gives no stage. An epoch with fewer than six values gets no stage.
 */
export function vote30(codes, nEpochs) {
  const hyp = [];
  const c = { lightDeepTie: 0, threeWayTie: 0, otherTie: 0, fewerThanSix: 0, noStage: 0 };
  for (let k = 0; k < nEpochs; k++) {
    const vals = codes.slice(k * VALUES_PER_EPOCH, (k + 1) * VALUES_PER_EPOCH);
    let stage = null;
    if (vals.length < VALUES_PER_EPOCH) {
      c.fewerThanSix++;
    } else {
      const n = new Map();
      for (const v of vals) {
        const key = mapCode(v) || 'none';
        n.set(key, n.has(key) ? n.get(key) + 1 : 1);
      }
      const top = Math.max(...n.values());
      const win = [...n.keys()].filter((k2) => n.get(k2) === top).sort();
      if (win.length === 1) stage = win[0] === 'none' ? null : win[0];
      else if (win.length === 2 && win[0] === 'deep' && win[1] === 'light') {
        stage = 'light';
        c.lightDeepTie++;
      } else if (win.length >= 3) c.threeWayTie++;
      else c.otherTie++;
    }
    if (stage == null) c.noStage++;
    hyp.push({ stage });
  }
  return { hyp, counts: c };
}

/** PURE. Two marks of one expert that overlap become one. Two marks that only touch stay two. */
export function mergeMarks(marks) {
  const a = marks.map((m) => ({ s: m.s, e: m.s + m.d })).sort((x, y) => x.s - y.s || x.e - y.e);
  const out = [];
  let merged = 0;
  for (const m of a) {
    const last = out[out.length - 1];
    if (last && m.s < last.e) {
      last.e = Math.max(last.e, m.e);
      merged++;
    } else out.push({ s: m.s, e: m.e });
  }
  return { marks: out, merged };
}

/** PURE. The span edge: a mark that starts at or after the edge leaves; a mark that crosses it is cut. */
export function cutToSpan(marks, spanSec) {
  const out = [];
  let afterEdge = 0,
    cut = 0;
  for (const m of marks) {
    if (m.s >= spanSec) {
      afterEdge++;
      continue;
    }
    if (m.e > spanSec) cut++;
    out.push({ s: m.s, e: Math.min(m.e, spanSec) });
  }
  return { marks: out, afterEdge, cut };
}

const NREM = { light: 1, deep: 1 };
/** PURE. Step 5: a mark whose start falls in a wake, REM or unstaged epoch leaves the reference. */
export function removeOutsideNrem(marks, hyp) {
  const kept = [];
  let removed = 0;
  for (const m of marks) {
    const ep = Math.floor(m.s / EPOCH_SEC);
    const st = hyp[ep] ? hyp[ep].stage : null;
    if (st && NREM[st]) kept.push(m);
    else removed++;
  }
  return { marks: kept, removed };
}

/** PURE. The NREM minutes inside the span [0, spanSec). */
export function nremMinutes(hyp, spanSec) {
  let sec = 0;
  for (let k = 0; k < hyp.length; k++) {
    const a = k * EPOCH_SEC;
    if (a >= spanSec) break;
    if (hyp[k].stage && NREM[hyp[k].stage]) sec += Math.min(a + EPOCH_SEC, spanSec) - a;
  }
  return sec / 60;
}

/* ── the match rule (section "The statistics") ───────────────────────────────────────────────── */
/** PURE. Intersection over union of two intervals {s, e}. */
export function iou(a, b) {
  const inter = Math.min(a.e, b.e) - Math.max(a.s, b.s);
  if (!(inter > 0)) return 0;
  return inter / (Math.max(a.e, b.e) - Math.min(a.s, b.s));
}

/**
 * PURE. The greedy match. All pairs with an overlap of `thr` or more, largest first; a tie goes to
 * the earlier start of the detection, then to the earlier mark. Both the limit and the tie read the
 * overlap with a tolerance of IOU_EPS, so an overlap of exactly 0.20 on a grid passes (F6).
 */
export function matchEvents(dets, marks, thr = IOU) {
  const pairs = [];
  for (let i = 0; i < dets.length; i++) {
    for (let j = 0; j < marks.length; j++) {
      const o = iou(dets[i], marks[j]);
      if (o >= thr - IOU_EPS) pairs.push({ i, j, o });
    }
  }
  pairs.sort((p, q) => (Math.abs(q.o - p.o) > IOU_EPS ? q.o - p.o : 0) || dets[p.i].s - dets[q.i].s || p.i - q.i || marks[p.j].s - marks[q.j].s || p.j - q.j);
  const di = new Set(),
    mj = new Set(),
    taken = [];
  for (const p of pairs) {
    if (di.has(p.i) || mj.has(p.j)) continue;
    di.add(p.i);
    mj.add(p.j);
    taken.push(p);
  }
  return { tp: taken.length, fp: dets.length - taken.length, fn: marks.length - taken.length, taken };
}

/** PURE. Recall, precision and F1 of pooled counts. No mark gives no recall; no detection no precision. */
export function pooled(cells) {
  let tp = 0,
    fp = 0,
    fn = 0;
  for (const c of cells) {
    tp += c.tp;
    fp += c.fp;
    fn += c.fn;
  }
  const recall = tp + fn > 0 ? tp / (tp + fn) : null;
  const precision = tp + fp > 0 ? tp / (tp + fp) : null;
  let f1 = null;
  if (recall != null && precision != null) f1 = recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0;
  return { tp, fp, fn, recall, precision, f1 };
}

/**
 * PURE. The delete-one jackknife with a t factor. `cells` carry an `id`. A leave-one-out value with
 * no value gives no lower end, and the result names the excerpt.
 */
export function jackknife(cells, key) {
  const m = cells.length;
  const q = pooled(cells)[key];
  const t = T_TABLE[m] == null ? null : T_TABLE[m];
  const loo = cells.map((_, i) => pooled(cells.filter((__, k) => k !== i))[key]);
  const nullAt = cells.filter((_, i) => loo[i] == null).map((c) => c.id);
  if (q == null || nullAt.length || t == null) return { m, q, t, se: null, lower: null, loo, nullAt };
  const mean = loo.reduce((s, x) => s + x, 0) / m;
  const ss = loo.reduce((s, x) => s + (x - mean) * (x - mean), 0);
  const se = Math.sqrt(((m - 1) / m) * ss);
  return { m, q, t, se, lower: q - t * se, loo, nullAt };
}

const median = (v) => {
  const a = v.slice().sort((x, y) => x - y);
  if (!a.length) return null;
  const k = a.length >> 1;
  return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2;
};

/** PURE. L5: the median ratio detections / marks over the excerpts with 5 marks or more, and its m leave-one-out medians. */
export function lineL5(rows) {
  const ratioOf = (r) => (r.marks >= L5_MIN_MARKS ? r.dets / r.marks : null);
  const vals = (rs) => rs.map(ratioOf).filter((x) => x != null);
  const med = median(vals(rows));
  const loo = rows.map((_, i) => median(vals(rows.filter((__, k) => k !== i))));
  const inRange = (x) => x != null && x >= LINES.L5lo && x <= LINES.L5hi;
  return {
    median: med,
    looMin: loo.some((x) => x == null) ? null : Math.min(...loo),
    looMax: loo.some((x) => x == null) ? null : Math.max(...loo),
    fewerThan5: rows.filter((r) => r.marks < L5_MIN_MARKS).length,
    nullAt: rows.filter((_, i) => loo[i] == null).map((r) => r.id),
    pass: inRange(med) && loo.every(inRange),
    outside: rows.filter((_, i) => !inRange(loo[i])).map((r) => r.id)
  };
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** PURE. The percentile bootstrap, a description only: 2,000 draws of m excerpts with replacement. */
export function bootstrap(cells, seed = SEED, draws = BOOT) {
  const rnd = mulberry32(seed);
  const m = cells.length;
  const acc = { recall: [], precision: [], f1: [] };
  const noValue = { recall: 0, precision: 0, f1: 0 };
  if (!m) return { draws: 0, seed, noValue, recall: null, precision: null, f1: null };
  for (let b = 0; b < draws; b++) {
    const pick = [];
    for (let i = 0; i < m; i++) pick.push(cells[Math.floor(rnd() * m)]);
    const p = pooled(pick);
    for (const k of Object.keys(acc)) {
      if (p[k] == null) noValue[k]++;
      else acc[k].push(p[k]);
    }
  }
  const ci = (v) => {
    if (!v.length) return null;
    const a = v.slice().sort((x, y) => x - y);
    const k = Math.ceil(0.025 * a.length);
    return [a[k - 1], a[a.length - k]];
  };
  return { draws, seed, noValue, recall: ci(acc.recall), precision: ci(acc.precision), f1: ci(acc.f1) };
}

/** PURE. The Spearman correlation, with average ranks for ties. Fewer than 3 pairs or no spread gives null. */
export function spearman(x, y) {
  const n = x.length;
  if (n < 3) return null;
  const rank = (v) => {
    const idx = v.map((val, i) => [val, i]).sort((p, q) => p[0] - q[0]);
    const r = new Array(n);
    /* Each run of equal values takes the mean of its ranks. */
    const runs = [];
    for (const [k, pair] of idx.entries()) {
      const last = runs[runs.length - 1];
      if (last && idx[last.to][0] === pair[0]) last.to = k;
      else runs.push({ from: k, to: k });
    }
    for (const run of runs) for (let k = run.from; k <= run.to; k++) r[idx[k][1]] = (run.from + run.to) / 2 + 1;
    return r;
  };
  const rx = rank(x),
    ry = rank(y);
  const mx = rx.reduce((s, v) => s + v, 0) / n,
    my = ry.reduce((s, v) => s + v, 0) / n;
  let sxy = 0,
    sxx = 0,
    syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (rx[i] - mx) * (ry[i] - my);
    sxx += (rx[i] - mx) ** 2;
    syy += (ry[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/* ── the span test (section "The span test") ─────────────────────────────────────────────────── */
/**
 * PURE. `lists` maps excerpt → raw marks of one expert. The span is 1,000 s when no mark in any
 * excerpt starts after 1,000 s, else the full excerpt. When the span stays full, the excerpts with no
 * mark after 1,000 s are named as a limit.
 */
export function spanTest(lists) {
  const after = {};
  for (const [n, marks] of Object.entries(lists)) after[n] = marks.filter((m) => m.s > SPAN_TEST_SEC).length;
  const all0 = Object.values(after).every((c) => c === 0);
  return {
    afterCounts: after,
    span: all0 ? SPAN_TEST_SEC : 'full',
    stopAt1000Only: all0
      ? []
      : Object.keys(after)
          .filter((n) => after[n] === 0)
          .map(Number)
  };
}

/* ── one excerpt ─────────────────────────────────────────────────────────────────────────────── */
/** The detections of the shipped rule on the signal cut to [0, spanSec), as intervals. One run for each span. */
function runRule(realm, ex, spanSec, hyp, cache) {
  const key = String(spanSec);
  if (cache.has(key)) return cache.get(key);
  const n = Math.min(ex.sig.length, Math.round(spanSec * ex.fs));
  const sig = ex.sig.subarray ? ex.sig.subarray(0, n) : ex.sig.slice(0, n);
  const nEp = Math.ceil(n / Math.round(EPOCH_SEC * ex.fs));
  const out = realm.EEGDSP.detectSpindles(sig, ex.fs, hyp.slice(0, nEp));
  const dets = (out.spindles || []).map((s) => ({ s: s.atSec, e: s.atSec + s.durSec }));
  const r = { dets, reason: out.reason || null, population: out.population };
  cache.set(key, r);
  return r;
}

/** The reference of one expert on one span: merge, cut, removal of step 5. */
function reference(raw, spanSec, hyp) {
  const mg = mergeMarks(raw);
  const ct = cutToSpan(mg.marks, spanSec);
  const rm = removeOutsideNrem(ct.marks, hyp);
  return { marks: rm.marks, merged: mg.merged, afterEdge: ct.afterEdge, cut: ct.cut, removed: rm.removed };
}

const cellOf = (id, mt) => ({ id, tp: mt.tp, fp: mt.fp, fn: mt.fn });

/** Scores the excerpts. Each excerpt is `{ n, fs, sig, codes, marks1, marks2 }`; `marks2` is null where expert 2 did not score. */
export function runStudy(realm, excerpts) {
  for (const ex of excerpts) {
    if (!(ex.fs > 0)) refuse('sample-rate-absent', 'excerpt ' + ex.n);
    if (ex.fs < FS_FLOOR) refuse('sample-rate-below-floor', 'excerpt ' + ex.n);
    if (!ex.marks1) refuse('expert-1-marks-absent', 'excerpt ' + ex.n);
    if (EXPERT2.includes(ex.n) && !ex.marks2) refuse('expert-2-marks-absent', 'excerpt ' + ex.n);
    ex.sigSec = ex.sig.length / ex.fs;
    const tol = 1 / ex.fs;
    for (const list of [ex.marks1, ex.marks2 || []]) {
      for (const m of list) if (m.s < 0 || m.s + m.d > ex.sigSec + tol) refuse('mark-outside-excerpt', 'excerpt ' + ex.n);
    }
    if (Math.abs(ex.codes.length * HYP_STEP_SEC - ex.sigSec) > EPOCH_SEC) refuse('hypnogram-differs-from-signal', 'excerpt ' + ex.n);
  }
  const st1 = spanTest(Object.fromEntries(excerpts.map((e) => [e.n, e.marks1])));
  const st2 = spanTest(Object.fromEntries(excerpts.filter((e) => e.marks2).map((e) => [e.n, e.marks2])));
  const spanOf = (st, ex) => (st.span === 'full' ? ex.sigSec : Math.min(st.span, ex.sigSec));

  const rows = [];
  for (const ex of excerpts) {
    const nEp = Math.ceil(ex.sig.length / Math.round(EPOCH_SEC * ex.fs));
    const v = vote30(ex.codes, nEp);
    const cache = new Map();
    const s1 = spanOf(st1, ex);
    const r1 = reference(ex.marks1, s1, v.hyp);
    const run1 = runRule(realm, ex, s1, v.hyp, cache);
    const row = {
      id: ex.n,
      fs: ex.fs,
      span1Sec: s1,
      vote: v.counts,
      nremMin1: nremMinutes(v.hyp, s1),
      ref1: {
        marks: r1.marks.length,
        merged: r1.merged,
        afterEdge: r1.afterEdge,
        cut: r1.cut,
        removed: r1.removed,
        shorterThan04: r1.marks.filter((m) => m.e - m.s < SHORT_MARK_SEC).length
      },
      reason1: run1.reason,
      dets1: run1.dets.length,
      excludedByHole1: run1.population ? run1.population.excludedByHole : null,
      noBaselineEpochs1: run1.population && run1.population.noBaselineEpochs != null ? run1.population.noBaselineEpochs : null,
      shortEpochs1: run1.population && run1.population.shortEpochs != null ? run1.population.shortEpochs : null,
      channel: ex.channel == null ? null : ex.channel,
      truncated: typeof ex.truncated === 'boolean' ? ex.truncated : null,
      cell1: null,
      extra: {},
      ref2: null,
      agree: null
    };
    if (!run1.reason) {
      row.cell1 = cellOf(ex.n, matchEvents(run1.dets, r1.marks, IOU));
      for (const thr of IOU_EXTRA) row.extra[thr] = cellOf(ex.n, matchEvents(run1.dets, r1.marks, thr));
    }
    if (ex.marks2) {
      const s2 = spanOf(st2, ex);
      const r2 = reference(ex.marks2, s2, v.hyp);
      const run2 = runRule(realm, ex, s2, v.hyp, cache);
      row.ref2 = { span2Sec: s2, marks: r2.marks.length, merged: r2.merged, afterEdge: r2.afterEdge, removed: r2.removed, reason: run2.reason, cell: null };
      if (!run2.reason) row.ref2.cell = cellOf(ex.n, matchEvents(run2.dets, r2.marks, IOU));
      const sb = Math.min(s1, s2);
      const a1 = reference(ex.marks1, sb, v.hyp),
        a2 = reference(ex.marks2, sb, v.hyp);
      row.agree = { spanSec: sb, cell: cellOf(ex.n, matchEvents(a2.marks, a1.marks, IOU)) };
    }
    rows.push(row);
  }
  return { spanTest1: st1, spanTest2: st2, rows };
}

/* ── the judgement (sections "The lines" and "The statuses") ─────────────────────────────────── */
const lineSet = (cells) => ({
  pooled: pooled(cells),
  L1: jackknife(cells, 'f1'),
  L2: jackknife(cells, 'recall'),
  L3: jackknife(cells, 'precision')
});
const passes = (ls) => ({
  L1: ls.L1.lower != null && ls.L1.lower >= LINES.L1,
  L2: ls.L2.lower != null && ls.L2.lower >= LINES.L2,
  L3: ls.L3.lower != null && ls.L3.lower >= LINES.L3
});
const lowers = (ls) => ({ L1: ls.L1.lower, L2: ls.L2.lower, L3: ls.L3.lower });

export function judge(run) {
  if (!run) return { status: 'NOT_RUN', reason: 'no run', eligible: 0, checked: 0, lines: null };
  const rows = run.rows;
  const checked = rows.filter((r) => r.cell1);
  const cells = checked.map((r) => r.cell1);
  const m = checked.length;
  const marks = checked.reduce((s, r) => s + r.ref1.marks, 0);
  const base = {
    eligible: rows.length,
    checked: m,
    excluded: rows.filter((r) => !r.cell1).map((r) => ({ id: r.id, reason: r.reason1 })),
    marks1: marks,
    description: describe(run, checked)
  };
  if (m < MIN_EXCERPTS || marks < MIN_MARKS) {
    const reason = m < MIN_EXCERPTS ? 'fewer than 6 checked excerpts' : 'fewer than 200 marks of reference 1';
    return { ...base, status: 'UNDERPOWERED', reason, lines: null };
  }
  const ls = lineSet(cells);
  const l5 = lineL5(checked.map((r) => ({ id: r.id, dets: r.dets1, marks: r.ref1.marks })));
  const p = passes(ls);
  const line = (k, quantity) => ({ quantity, q: ls[k].q, lower: ls[k].lower, se: ls[k].se, t: ls[k].t, nullAt: ls[k].nullAt, pass: p[k] });
  const lines = { L1: line('L1', 'F1'), L2: line('L2', 'recall'), L3: line('L3', 'precision'), L5: l5 };
  /* The second set with each removed mark as an FN (Tern #21411). A line that passes only with the
     removal is named in the first lines of the result. */
  const withFn = lineSet(checked.map((r) => ({ ...r.cell1, fn: r.cell1.fn + r.ref1.removed })));
  const pf = passes(withFn);
  const onlyWithRemoval = ['L1', 'L2', 'L3'].filter((k) => p[k] && !pf[k]);
  const failed = ['L1', 'L2', 'L3'].filter((k) => !p[k]).concat(l5.pass ? [] : ['L5']);
  return {
    ...base,
    status: failed.length ? 'FAIL' : 'PASS',
    reason: failed.length ? 'lines that do not pass: ' + failed.join(', ') : null,
    failed,
    lines,
    onlyWithRemoval,
    removedAsFn: { pooled: withFn.pooled, lower: lowers(withFn) }
  };
}

/** The descriptions with no line. */
function describe(run, checked) {
  const cells = checked.map((r) => r.cell1);
  const at200 = checked.filter((r) => r.fs === 200).map((r) => r.cell1);
  const ls200 = lineSet(at200);
  const extra = {};
  for (const thr of IOU_EXTRA) extra[thr] = pooled(checked.map((r) => r.extra[thr]));
  const ref2Rows = run.rows.filter((r) => r.ref2 && r.ref2.cell);
  const ref2 = ref2Rows.length ? lineSet(ref2Rows.map((r) => r.ref2.cell)) : null;
  const agreeRows = run.rows.filter((r) => r.agree);
  const rates = checked.filter((r) => r.nremMin1 > 0);
  return {
    spanTest1: run.spanTest1,
    spanTest2: run.spanTest2,
    bootstrap: bootstrap(cells),
    spearmanRates: spearman(
      rates.map((r) => r.dets1 / r.nremMin1),
      rates.map((r) => r.ref1.marks / r.nremMin1)
    ),
    spearmanN: rates.length,
    iouExtra: extra,
    at200Hz: { m: at200.length, pooled: ls200.pooled, lower: lowers(ls200) },
    reference2: ref2 ? { m: ref2Rows.length, pooled: ref2.pooled, lower: lowers(ref2) } : null,
    expertsAgainstEachOther: agreeRows.length
      ? { m: agreeRows.length, pooled: pooled(agreeRows.map((r) => r.agree.cell)), perExcerptF1: Object.fromEntries(agreeRows.map((r) => [r.id, pooled([r.agree.cell]).f1])) }
      : null,
    perExcerpt: run.rows.map((r) => ({
      id: r.id,
      fs: r.fs,
      span1Sec: r.span1Sec,
      nremMin1: +r.nremMin1.toFixed(3),
      marks1: r.ref1.marks,
      merged1: r.ref1.merged,
      afterEdge1: r.ref1.afterEdge,
      cut1: r.ref1.cut,
      removed1: r.ref1.removed,
      shorterThan04: r.ref1.shorterThan04,
      dets1: r.dets1,
      excludedByHole1: r.excludedByHole1,
      noBaselineEpochs1: r.noBaselineEpochs1,
      shortEpochs1: r.shortEpochs1,
      channel: r.channel,
      truncated: r.truncated,
      reason1: r.reason1,
      f1: r.cell1 ? pooled([r.cell1]).f1 : null,
      tp: r.cell1 ? r.cell1.tp : null,
      fp: r.cell1 ? r.cell1.fp : null,
      fn: r.cell1 ? r.cell1.fn : null,
      vote: r.vote,
      ref2: r.ref2 ? { span2Sec: r.ref2.span2Sec, marks: r.ref2.marks, merged: r.ref2.merged, removed: r.ref2.removed, reason: r.ref2.reason } : null
    }))
  };
}

export function verdictObject(j, { commit, commitReason, at } = {}) {
  const notRun = j.status === 'NOT_RUN';
  return makeVerdict({
    gate: 'prist-spindle-count',
    status: j.status,
    scope: 'internal',
    population: { checked: notRun ? 0 : j.checked, eligible: j.eligible, excluded: notRun ? j.eligible : j.eligible - j.checked },
    criterion: { name: 'lines L1, L2, L3 and L5 of the stamped Prist text that do not pass', threshold: 0, unit: 'lines', direction: 'lte' },
    result: notRun || !j.lines ? null : { failed: j.failed.length, lines: j.failed },
    evidence: [TOOL, PRE],
    reason: j.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/* ── made-up excerpts, for the self-test and the sample ──────────────────────────────────────── */
/**
 * A made-up signal: a 5 Hz background below the band, a little seeded noise, and 13.5 Hz bursts of
 * 1 s with a Hann taper at the given starts. The background keeps the envelope flat, so the shipped
 * rule finds the bursts and nothing else.
 */
export function synthSignal(fs, sec, bursts, seed = 7) {
  const rnd = mulberry32(seed);
  const n = Math.round(fs * sec);
  const sig = new Float64Array(n);
  for (let i = 0; i < n; i++) sig[i] = Math.sin((2 * Math.PI * 5 * i) / fs) + 0.05 * (rnd() - 0.5);
  const len = Math.round(fs);
  for (const b of bursts) {
    const a = Math.round(b * fs);
    for (let k = 0; k < len && a + k < n; k++) sig[a + k] += 6 * Math.sin((2 * Math.PI * 13.5 * k) / fs) * 0.5 * (1 - Math.cos((2 * Math.PI * k) / len));
  }
  return sig;
}

const BURSTS = [40, 100, 160, 220, 280, 340, 400, 460, 520, 580];
function synthExcerpt(n, { fs = 200, sec = 600, bursts = BURSTS, marks1, marks2, codes } = {}) {
  return {
    n,
    fs,
    sig: synthSignal(fs, sec, bursts, n),
    codes: codes || new Array(Math.round(sec / HYP_STEP_SEC)).fill(2),
    marks1: marks1 === undefined ? bursts.map((b) => ({ s: b, d: 1 })) : marks1,
    marks2: marks2 === undefined ? (EXPERT2.includes(n) ? bursts.map((b) => ({ s: b, d: 1 })) : null) : marks2
  };
}

/* ── the self-test (section "The known-answer test and the refusal test") ────────────────────── */
let REALM = null;
function realm() {
  if (!REALM) REALM = makeIngestRealm();
  return REALM;
}

export function selftest({ log = (line) => console.log(line) } = {}) {
  let bad = 0,
    all = 0;
  const ok = (name, cond) => {
    log((cond ? '✓ ' : '✗ ') + name);
    all++;
    if (!cond) bad++;
  };
  const refusedWith = (fn, reason) => {
    try {
      fn();
      return false;
    } catch (e) {
      return e instanceof Refusal && e.reason === reason;
    }
  };
  const near = (a, b, eps = 5e-5) => a != null && Math.abs(a - b) < eps;
  const rlm = realm();
  // A later edit of eegdex-dsp.js on main is legal: the run reads the merge commit that the note names, and a run on a
  // moved digest refuses. So the tree has two legal states here, and an absent file is still a failure.
  const treeState = codeCheck(join(ROOT, DSP_FILE));
  ok(
    `code under test: eegdex-dsp.js holds the stamped digest, or the check refuses it as moved (found: ${treeState ?? 'the stamped digest'})`,
    treeState === null || treeState === 'code-under-test-digest-moved'
  );

  /* the shipped rule on made-up bursts */
  const one = (marks1, o = {}) => runStudy(rlm, [synthExcerpt(7, { marks1, marks2: null, ...o })]).rows[0];
  const eq = one(undefined);
  const pq = pooled([eq.cell1]);
  ok('known answer: marks equal to the planted bursts give recall 1 and precision 1', pq.recall === 1 && pq.precision === 1);
  const moved = one(BURSTS.map((b) => ({ s: b + 2, d: 1 })));
  const pm = pooled([moved.cell1]);
  ok('known answer: marks moved by 2 s give TP 0, recall 0 and precision 0, not null', moved.cell1.tp === 0 && pm.recall === 0 && pm.precision === 0);
  const empty = one([]);
  ok('known answer: an empty list of marks gives recall null, and each detection is an FP', pooled([empty.cell1]).recall === null && empty.cell1.fp === BURSTS.length);
  const noBurst = one(
    BURSTS.map((b) => ({ s: b, d: 1 })),
    { bursts: [] }
  );
  ok('known answer: a signal with no burst gives precision null, and each mark is an FN', noBurst.dets1 === 0 && pooled([noBurst.cell1]).precision === null && noBurst.cell1.fn === BURSTS.length);

  /* the match rule */
  const M = [{ s: 10, e: 11 }];
  const two = matchEvents(
    [
      { s: 10, e: 11 },
      { s: 10.2, e: 10.9 }
    ],
    M
  );
  ok('match: two detections on one mark give one TP and one FP', two.tp === 1 && two.fp === 1 && two.fn === 0);
  const tie = matchEvents(
    [
      { s: 10.5, e: 11.5 },
      { s: 9.5, e: 10.5 }
    ],
    M
  );
  ok('match: two detections with the same overlap on one mark: the earlier one is the TP', tie.tp === 1 && tie.taken[0].i === 1);
  const across = matchEvents(
    [{ s: 10, e: 13 }],
    [
      { s: 10, e: 11 },
      { s: 12, e: 13 }
    ]
  );
  ok('match: one detection across two marks gives one TP and one FN', across.tp === 1 && across.fn === 1 && across.fp === 0);
  const noDet = { id: 1, tp: 0, fp: 0, fn: 5 };
  ok('match: an excerpt with marks and no detection, and a draw of that excerpt only: precision null', pooled([noDet]).precision === null && bootstrap([noDet], SEED, 10).noValue.precision === 10);
  ok('match: an overlap of 0.19 does not match', matchEvents([{ s: 0, e: 0.19 }], [{ s: 0, e: 1 }]).tp === 0);
  ok('match: an overlap of 0.20 matches', iou({ s: 0, e: 0.2 }, { s: 0, e: 1 }) === 0.2 && matchEvents([{ s: 0, e: 0.2 }], [{ s: 0, e: 1 }]).tp === 1);
  ok('match: two marks that only touch have no overlap', iou({ s: 0, e: 1 }, { s: 1, e: 2 }) === 0);

  /* the jackknife and L5 */
  const jk = jackknife(
    [2, 4, 6, 8, 2, 4, 6, 8].map((tp, i) => ({ id: i + 1, tp, fp: 0, fn: 10 - tp })),
    'recall'
  );
  ok('jackknife: 8 x 10 marks with TP 2 4 6 8 2 4 6 8 give recall 0.5, SE 0.0845 and lower end 0.3001', jk.q === 0.5 && near(jk.se, 0.0845) && near(jk.lower, 0.3001) && jk.t === 2.365);
  const jk6 = jackknife(
    new Array(8).fill(0).map((_, i) => ({ id: i + 1, tp: 6, fp: 0, fn: 4 })),
    'recall'
  );
  ok('jackknife: equal excerpts give SE 0 and a lower end equal to the pooled recall of 0.6', jk6.se === 0 && near(jk6.lower, 0.6, 1e-12));
  ok('jackknife: the t table is 2.365, 2.447 and 2.571 for m = 8, 7 and 6', T_TABLE[8] === 2.365 && T_TABLE[7] === 2.447 && T_TABLE[6] === 2.571);
  const jkNull = jackknife([{ id: 1, tp: 3, fp: 0, fn: 2 }, ...new Array(5).fill(0).map((_, i) => ({ id: i + 2, tp: 0, fp: 0, fn: 0 }))], 'recall');
  ok('jackknife: a leave-one-out value with no value gives no lower end and names the excerpt', jkNull.lower === null && jkNull.nullAt.length === 1 && jkNull.nullAt[0] === 1);
  const l5ok = lineL5(new Array(8).fill(0).map((_, i) => ({ id: i + 1, dets: 10, marks: 10 })));
  ok('L5: equal ratios of 1 pass', l5ok.pass === true && l5ok.median === 1);
  const l5bad = lineL5([1.0, 1.0, 1.0, 1.2, 1.52, 1.6, 1.6, 1.6].map((r, i) => ({ id: i + 1, dets: Math.round(r * 100), marks: 100 })));
  ok(
    'L5: one excerpt moves a leave-one-out median out of 0.67 to 1.50 and the line fails',
    near(l5bad.median, 1.36, 1e-12) && l5bad.pass === false && l5bad.outside.join() === '1,2,3,4' && near(l5bad.looMax, 1.52, 1e-12)
  );

  /* the input path */
  const v = vote30([2, 2, -2, -2, -2, -2, 2, 2, 2, 1, 1, 1, 2, 2, 1, 1, 5, 5, 2, 2, 2, 5, 5, 5, 2, 2, 2], 5);
  ok('stages: two S2 and four unknown values give no stage', v.hyp[0].stage === null);
  ok('stages: a tie of light and deep alone gives light', v.hyp[1].stage === 'light' && v.counts.lightDeepTie === 1);
  ok('stages: a tie of three values gives no stage', v.hyp[2].stage === null && v.counts.threeWayTie === 1);
  ok('stages: a tie of light and wake gives no stage', v.hyp[3].stage === null && v.counts.otherTie === 1);
  ok('stages: an epoch with fewer than six values gets no stage and is counted', v.hyp[4].stage === null && v.counts.fewerThanSix === 1);
  ok('stages: S4 maps to deep, code 4 to rem and movement to no stage', mapCode(0) === 'deep' && mapCode(4) === 'rem' && mapCode(-1) === null);
  const mg = mergeMarks([
    { s: 1, d: 1 },
    { s: 1.5, d: 1 },
    { s: 3, d: 1 },
    { s: 4, d: 1 }
  ]);
  ok('marks: two overlapping marks merge, and two that only touch stay two', mg.marks.length === 3 && mg.merged === 1 && mg.marks[0].e === 2.5);
  const ct = cutToSpan(
    [
      { s: 999, e: 1001 },
      { s: 1000, e: 1001 },
      { s: 10, e: 11 }
    ],
    1000
  );
  ok('span: a mark across the edge is cut, and a mark from the edge on leaves', ct.marks.length === 2 && ct.cut === 1 && ct.afterEdge === 1 && ct.marks[0].e === 1000);
  const rm = removeOutsideNrem(
    [
      { s: 5, e: 40 },
      { s: 35, e: 36 }
    ],
    [{ stage: 'wake' }, { stage: 'light' }]
  );
  ok('step 5: a mark that starts in wake leaves even when it ends in NREM', rm.removed === 1 && rm.marks.length === 1 && rm.marks[0].s === 35);
  ok('span test: no mark after 1,000 s in all excerpts gives the span 1,000 s', spanTest({ 1: [{ s: 999, d: 1 }], 2: [] }).span === 1000);
  const stFull = spanTest({ 1: [{ s: 1001, d: 1 }], 2: [{ s: 10, d: 1 }] });
  ok('span test: one mark after 1,000 s gives the full excerpt and names the other excerpt', stFull.span === 'full' && stFull.stopAt1000Only.length === 1 && stFull.stopAt1000Only[0] === 2);
  ok('nrem minutes: two NREM epochs cut by an edge at 45 s give 0.75 min', nremMinutes([{ stage: 'light' }, { stage: 'deep' }, { stage: 'light' }], 45) === 0.75);
  ok('spearman: average ranks for ties, and a reversed order gives -1', spearman([1, 2, 2, 4], [1, 3, 3, 4]) === 1 && spearman([1, 2, 3], [3, 2, 1]) === -1 && spearman([1, 2], [1, 2]) === null);
  ok('marks file: a header line, then start and duration', parseMarks('[vis1]\n1.5 0.8\n3 1\n').length === 2);
  ok(
    'marks file: a third column refuses',
    refusedWith(() => parseMarks('1 2 3\n'), 'marks-line-unreadable')
  );
  ok(
    'hypnogram file: an unknown code refuses',
    refusedWith(() => parseHypnogram('[h]\n2\n7\n'), 'hypnogram-code-unknown')
  );

  /* refusals */
  const ex = (o) => () => runStudy(rlm, [synthExcerpt(7, { sec: 120, bursts: [40], marks2: null, ...o })]);
  ok('refusal: a hypnogram that differs from the signal by more than one epoch', refusedWith(ex({ codes: new Array(10).fill(2) }), 'hypnogram-differs-from-signal'));
  ok('refusal: a sample rate below 40 Hz', refusedWith(ex({ fs: 32 }), 'sample-rate-below-floor'));
  ok('refusal: a mark outside the full excerpt', refusedWith(ex({ marks1: [{ s: 119.5, d: 1 }] }), 'mark-outside-excerpt'));
  ok('refusal: a signal but no marks file of expert 1', refusedWith(ex({ marks1: null }), 'expert-1-marks-absent'));
  ok(
    'refusal: no marks file of expert 2 for excerpts 1 to 6',
    refusedWith(() => runStudy(rlm, [synthExcerpt(3, { sec: 120, bursts: [], marks2: null })]), 'expert-2-marks-absent')
  );
  ok('fact of the set: no marks file of expert 2 for excerpt 8 is no refusal', runStudy(rlm, [synthExcerpt(8, { sec: 120, bursts: [40] })]).rows.length === 1);
  ok('refusal: a path in a closed set', closedPath('/data/shhs/x.edf') === 'closed-set-path' && closedPath('/srv/MASS/SS2') === 'closed-set-path');
  ok(
    'refusal: the closed files of the archive are never opened',
    closedPath('/x/AUTOMATIC_DETECTION_EXCERPT1.TXT') === 'closed-file' && closedPath('/x/excerpt1.txt') === 'closed-file' && refusedWith(() => readSetFile('/x/excerpt1.txt'), 'closed-file')
  );
  ok('refusal: each other DREAMS archive', closedPath('/x/DatabaseKcomplexes.rar') === 'other-dreams-archive' && closedPath('/x/DatabaseSpindles.rar') === null);
  ok('open path: the EDF and the marks of the set', closedPath('/srv/data/prist-dreams-2026-12-23/u/excerpt1.edf') === null && closedPath('/u/VISUAL_SCORING1_EXCERPT1.TXT') === null);
  ok('refusal: the stamp file is absent', stampCheck(join(ROOT, 'pre-statements', 'no-such-text.md')) === 'stamp-text-absent');
  ok('refusal: a moved digest of the code under test', codeCheck(join(ROOT, 'eegdex-render.js')) === 'code-under-test-digest-moved');
  ok('refusal: a download directory with another count of files', downloadCheck(join(ROOT, 'pre-statements')) === 'download-file-count-moved');

  /* the whole study on made-up excerpts */
  const j = judge(
    runStudy(
      rlm,
      EXCERPTS.map((n) => synthExcerpt(n, { fs: RATE[n] }))
    )
  );
  ok('study: 8 made-up excerpts of 10 bursts are UNDERPOWERED under 200 marks', j.status === 'UNDERPOWERED' && j.checked === 8 && j.marks1 === 80);
  const jp = sampleJudgement();
  const vs = verdictSample(jp);
  ok('study: 8 made-up excerpts of 30 bursts at the three rates PASS every line', vs.status === 'PASS' && vs.population.checked === 8 && vs.population.eligible === 8);
  const vn = verdictObject(judge(null), { commit: null, commitReason: 'self-test', at: '2026-12-23T00:00:00Z' });
  ok('verdict: NOT_RUN has no checked excerpt and a reason', vn.status === 'NOT_RUN' && vn.population.checked === 0 && typeof vn.reason === 'string');

  /* the repairs of Tern #21571 */
  const NOPE = '/nonexistent-prist-selftest';
  const quiet = () => 0;
  const plain = runReal(NOPE + '/a', NOPE + '/b', false, { selftestFn: quiet });
  const plainRep = plain.out.length === 2 ? JSON.parse(plain.out[1]) : null;
  ok('F1: the plain form of --run prints the full report after its lines', !!plainRep && !!plainRep.judgement && !!plainRep.firstLines && plain.out[0].startsWith('Prist'));
  const rep = report(jp, vs);
  ok(
    'F2: the report carries the credit, the name of the set, the licence name and the first lines',
    rep.credit === CREDIT &&
      rep.set === SET_NAME &&
      /CC BY-NC-ND 3\.0/.test(rep.licence) &&
      Array.isArray(rep.firstLines.linesThatPassOnlyWithTheRemoval) &&
      rep.firstLines.jackknifeLimit.t === T_TABLE[8] &&
      Array.isArray(rep.firstLines.excerptsThatStopAt1000Sec)
  );
  const red = runReal(NOPE + '/a', NOPE + '/b', true, {
    selftestFn: ({ log }) => {
      log('✗ a made-up red leg');
      return 1;
    }
  });
  ok(
    'F3: a red self-test refuses the run, and its legs stay off stdout',
    red.code === 2 && /^selftest-red/.test(red.refusal) && !red.out.some((l) => l.includes('✗ a made-up red leg\n') || l === '✗ a made-up red leg')
  );
  ok(
    'F4: --unpack checks the stamp files first',
    refusedWith(() => unpack(NOPE + '/a', NOPE + '/b', { prePath: NOPE + '/no-such-text.md' }), 'stamp-text-absent')
  );
  ok(
    'F5: a first line that starts with a digit is data, never a header',
    refusedWith(() => parseMarks('12.5s 0.8\n20 1\n'), 'marks-line-unreadable') &&
      refusedWith(() => parseHypnogram('2.0\n2\n2\n'), 'hypnogram-code-unknown') &&
      parseMarks('Start Duration\n20 1\n').length === 1
  );
  ok('F6: an overlap of exactly 0.20 on a 5 ms grid passes the limit', matchEvents([{ s: 0, e: 0.1 }], [{ s: 0, e: 0.02 }]).tp === 1);
  ok(
    'F6: an equal overlap on a 5 ms grid goes to the earlier detection',
    matchEvents(
      [
        { s: 0.995, e: 1.02 },
        { s: 1, e: 1.025 }
      ],
      [{ s: 1, e: 1.02 }]
    ).taken[0].i === 0
  );
  const nr = runReal(NOPE + '/a', NOPE + '/b', true, { selftestFn: quiet });
  const nrRep = nr.out.length === 1 ? JSON.parse(nr.out[0]) : null;
  ok(
    'F7: a refused run prints a NOT_RUN verdict with the reason',
    nr.code === 2 && !!nrRep && nrRep.verdict.status === 'NOT_RUN' && /^refused: /.test(nrRep.verdict.reason) && nrRep.verdict.population.eligible === 8
  );
  const zx = synthExcerpt(7, { sec: 300, bursts: [40, 200], marks2: null });
  zx.sig.fill(0, 60 * zx.fs, 90 * zx.fs);
  const zr = judge(runStudy(rlm, [zx])).description.perExcerpt[0];
  ok('F8: each excerpt reports noBaselineEpochs, shortEpochs and the truncated flag', zr.noBaselineEpochs1 >= 1 && typeof zr.shortEpochs1 === 'number' && 'truncated' in zr && zr.truncated === null);
  ok(
    'F9: --unpack refuses a target inside the archive directory before it writes',
    refusedWith(() => unpack(NOPE + '/a', NOPE + '/a/set'), 'unpack-target-inside-the-archive-dir')
  );

  /* the channel, through the EDF reader of the repository, on made-up files */
  const chan = (labels, n = 2) => pickChannel(rlm.CpapEdf.readEDF(synthEdf(labels, RATE[n])).signals, n);
  ok('channel: CZ-A1 beside CZ2-A1 gives CZ-A1, in each order', chan(['FP1-A1', 'CZ2-A1', 'CZ-A1']) === 'CZ-A1' && chan(['CZ-A1', 'CZ2-A1', 'O1-A1']) === 'CZ-A1');
  ok('channel: case and outer spaces do not count', chan(['FP1-A1', ' cz-a1']) === 'cz-a1');
  ok(
    'channel: two signals with the exact label are a refusal',
    refusedWith(() => chan(['CZ-A1', 'FP1-A1', 'CZ-A1']), 'central-channel-not-one')
  );
  ok(
    'channel: a header without the exact label is a refusal, also with one signal',
    refusedWith(() => chan(['FP1-A1', 'CZ2-A1']), 'central-channel-not-one') &&
      refusedWith(() => chan(['CZ2-A1']), 'central-channel-not-one') &&
      refusedWith(() => chan(['CZ-A1'], 1), 'central-channel-not-one')
  );
  ok(
    'channel: the reader takes the samples and the rate of the named signal at 100, 200 and 50 Hz',
    [1, 2, 3].every((n) => {
      const buf = synthEdf(['FP1-A1', 'CZ2-A1', CHANNEL[n]], RATE[n]);
      const res = rlm.EEGDSP.ingestEDF(buf, { channel: pickChannel(rlm.CpapEdf.readEDF(buf).signals, n) });
      return res.ok && res.fs === RATE[n] && res.channel === CHANNEL[n] && Math.abs(res.samples[0] - 3) < 0.01;
    })
  );

  log(bad ? `✗ ${bad} of ${all} selftests failed` : `all ${all} selftests passed`);
  return bad ? 1 : 0;
}

/** A made-up EDF of 60 s. Signal k (from 1) holds the constant k, so a wrong pick shows in the samples. */
function synthEdf(labels, fs, sec = 60) {
  const ns = labels.length;
  const pad = (v, w) => String(v).padEnd(w).slice(0, w);
  const each = (v, w) => labels.map((l, i) => pad(typeof v === 'function' ? v(l, i) : v, w)).join('');
  const head =
    pad('0', 8) +
    pad('made-up', 80) +
    pad('made-up', 80) +
    '01.01.00' +
    '00.00.00' +
    pad(256 * (ns + 1), 8) +
    pad('', 44) +
    pad(sec, 8) +
    pad(1, 8) +
    pad(ns, 4) +
    each((l) => l, 16) +
    each('', 80) +
    each('uV', 8) +
    each(-3276.8, 8) +
    each(3276.7, 8) +
    each(-32768, 8) +
    each(32767, 8) +
    each('', 80) +
    each(fs, 8) +
    each('', 32);
  const buf = Buffer.alloc(head.length + 2 * ns * fs * sec);
  buf.write(head, 'latin1');
  let o = head.length;
  for (let t = 0; t < sec; t++) for (let k = 1; k <= ns; k++) for (let i = 0; i < fs; i++) o = buf.writeInt16LE(k * 10, o);
  return toArrayBuffer(buf);
}

const BURSTS30 = Array.from({ length: 30 }, (_, i) => 30 + i * 55);
function sampleJudgement() {
  return judge(
    runStudy(
      realm(),
      EXCERPTS.map((n) => synthExcerpt(n, { fs: RATE[n], sec: 1800, bursts: BURSTS30 }))
    )
  );
}
export function verdictSample(j = sampleJudgement()) {
  return verdictObject(j, {
    commit: null,
    commitReason: '--verdict-sample: made-up excerpts, no code identity claimed',
    at: '2026-12-23T00:00:00Z'
  });
}

/* ── the real set ────────────────────────────────────────────────────────────────────────────── */
function insideGitWorkTree(p) {
  let d = resolve(p);
  for (;;) {
    if (existsSync(join(d, '.git'))) return true;
    const up = dirname(d);
    if (up === d) return false;
    d = up;
  }
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) refuse('set-holds-a-link', relative(dir, p));
    if (st.isDirectory()) out.push(...walk(p));
    else if (st.isFile()) out.push({ path: p, size: st.size });
    else refuse('set-holds-a-special-file', relative(dir, p));
  }
  return out;
}

export function unpack(archiveDir, to, { prePath = join(ROOT, PRE) } = {}) {
  const st = stampCheck(prePath);
  if (st) refuse(st, 'before the unpack');
  for (const p of [archiveDir, to]) if (closedPath(p)) refuse(closedPath(p), p);
  if (!isAbsolute(to)) refuse('unpack-target-not-absolute', to);
  if (archiveDir && (resolve(to) === resolve(archiveDir) || resolve(to).startsWith(resolve(archiveDir) + '/'))) refuse('unpack-target-inside-the-archive-dir', to);
  if (existsSync(to)) refuse('unpack-target-exists', to);
  if (insideGitWorkTree(dirname(to))) refuse('unpack-target-inside-a-repository', to);
  const pre = downloadCheck(archiveDir);
  if (pre) refuse(pre, 'before the unpack');
  mkdirSync(to, { mode: 0o700 });
  const r = spawnSync('unrar', ['x', '-idq', '-o-', '-y', join(archiveDir, ARCHIVE), to + '/'], { encoding: 'utf8' });
  if (r.status !== 0) refuse('unpack-failed', 'unrar exit ' + r.status);
  const files = walk(to);
  for (const f of files) if (!resolve(f.path).startsWith(resolve(to) + '/')) refuse('unpack-path-outside-target', f.path);
  const post = downloadCheck(archiveDir);
  if (post) refuse(post, 'after the unpack');
  return { files: files.length, names: files.map((f) => relative(to, f.path)).sort() };
}

const NAME_RE = {
  edf: /^excerpt(\d+)\.edf$/i,
  marks1: /^visual_scoring1_excerpt(\d+)\.txt$/i,
  marks2: /^visual_scoring2_excerpt(\d+)\.txt$/i,
  hyp: /^hypnogram_excerpt(\d+)\.txt$/i
};

function pickChannel(edfSignals, n) {
  const want = CHANNEL[n].toLowerCase();
  // `readEDF` keys a second signal with the same label as `<label> #2`. Without this step two equal labels read as one.
  const bare = (l) =>
    l
      .replace(/ #\d+$/, '')
      .trim()
      .toLowerCase();
  const hits = Object.keys(edfSignals).filter((l) => bare(l) === want);
  if (hits.length !== 1) refuse('central-channel-not-one', 'excerpt ' + n + ': ' + hits.length + ' signals have the label ' + CHANNEL[n]);
  return hits[0];
}

export function readSet(setDir) {
  if (closedPath(setDir)) refuse(closedPath(setDir), setDir);
  const found = {};
  const closed = [];
  const other = [];
  for (const f of walk(setDir)) {
    const b = basename(f.path);
    if (CLOSED_FILE_RE.test(b)) {
      closed.push({ name: relative(setDir, f.path), size: f.size });
      continue;
    }
    const hit = Object.entries(NAME_RE)
      .map(([k, re]) => [k, b.match(re)])
      .find(([, mm]) => mm);
    if (!hit) {
      other.push({ name: relative(setDir, f.path), size: f.size });
      continue;
    }
    const key = hit[0] + ':' + Number(hit[1][1]);
    if (found[key]) refuse('set-file-twice', b);
    found[key] = f.path;
  }
  const rlm = realm();
  const digests = [];
  const excerpts = [];
  for (const n of EXCERPTS) {
    if (!found['edf:' + n]) refuse(found['marks1:' + n] ? 'marks-but-no-signal' : 'excerpt-absent', 'excerpt ' + n);
    const read = (k) => {
      const p = found[k + ':' + n];
      if (!p) return null;
      const buf = readSetFile(p);
      digests.push({ name: relative(setDir, p), bytes: buf.length, sha256: sha256(buf) });
      return buf;
    };
    const edfBuf = read('edf');
    const edf = rlm.CpapEdf.readEDF(toArrayBuffer(edfBuf));
    if (!edf || !edf.signals) refuse('edf-unreadable', 'excerpt ' + n);
    const channel = pickChannel(edf.signals, n);
    const res = rlm.EEGDSP.ingestEDF(toArrayBuffer(edfBuf), { channel });
    if (!res || !res.ok) refuse('edf-ingest-refused', 'excerpt ' + n + ' ' + (res && res.reason));
    if (!(res.fs > 0)) refuse('sample-rate-absent', 'excerpt ' + n);
    if (Math.abs(res.fs - RATE[n]) > 1e-6) refuse('sample-rate-differs-from-the-pdf', 'excerpt ' + n);
    const m1 = read('marks1'),
      m2 = read('marks2'),
      hy = read('hyp');
    if (!hy) refuse('hypnogram-absent', 'excerpt ' + n);
    excerpts.push({
      n,
      fs: res.fs,
      channel,
      truncated: typeof edf.truncated === 'boolean' ? edf.truncated : null,
      sig: res.samples,
      codes: parseHypnogram(hy.toString('utf8')),
      marks1: m1 ? parseMarks(m1.toString('utf8')) : null,
      marks2: m2 ? parseMarks(m2.toString('utf8')) : null
    });
  }
  return { excerpts, digests, closed, other };
}

/* ── the report ──────────────────────────────────────────────────────────────────────────────── */
const f4 = (x) => (x == null ? 'null' : x.toFixed(4));
export const SET_NAME = 'DREAMS Sleep Spindles Database';
export const LICENCE = 'Creative Commons Attribution-NonCommercial-NoDerivs 3.0 Unported (CC BY-NC-ND 3.0)';
export const CREDIT = 'University of Mons, TCTS Laboratory (Stéphanie Devuyst, Thierry Dutoit), and Université Libre de Bruxelles, CHU de Charleroi Sleep Laboratory (Myriam Kerkhofs)';

/** PURE. The facts that the text puts in the first lines of the result (F2). */
export function firstLines(j) {
  const d = j.description || null;
  const st = d ? d.spanTest1 : null;
  const t = j.lines ? j.lines.L1.t : null;
  return {
    status: j.status,
    reason: j.reason || null,
    linesThatPassOnlyWithTheRemoval: j.onlyWithRemoval || [],
    spanOfReference1: st ? st.span : null,
    excerptsThatStopAt1000Sec: st ? (st.span === SPAN_TEST_SEC ? (d.perExcerpt || []).filter((r) => r.span1Sec === SPAN_TEST_SEC).map((r) => r.id) : st.stopAt1000Only) : [],
    jackknifeLimit: j.lines ? { rule: 'lower = pooled - t * SE, jackknife over the checked excerpts', m: j.checked, t } : null
  };
}

export function render(j) {
  const out = [];
  const fl = firstLines(j);
  out.push(`Prist — the EEGDex spindle counts against expert marks · status ${j.status}`);
  if (j.reason) out.push(`reason: ${j.reason}`);
  if (fl.linesThatPassOnlyWithTheRemoval.length) out.push(`⚠ these lines pass only with the removal of step 5: ${fl.linesThatPassOnlyWithTheRemoval.join(', ')}`);
  out.push(`span of reference 1: ${fl.spanOfReference1 == null ? 'none' : fl.spanOfReference1}; excerpts that stop at 1,000 s: ${fl.excerptsThatStopAt1000Sec.join(', ') || 'none'}`);
  if (fl.jackknifeLimit) out.push(`jackknife limit: ${fl.jackknifeLimit.rule}; m ${fl.jackknifeLimit.m}, t ${fl.jackknifeLimit.t}`);
  out.push(`excerpts: ${j.checked} checked of ${j.eligible}; marks of reference 1 on the checked spans: ${j.marks1 == null ? 'none read' : j.marks1}`);
  if (j.lines) {
    for (const k of ['L1', 'L2', 'L3']) {
      const l = j.lines[k];
      const nul = l.nullAt.length ? ' · no value without ' + l.nullAt.join(', ') : '';
      out.push(`${k} ${l.quantity}: pooled ${f4(l.q)} · SE ${f4(l.se)} · t ${l.t} · lower ${f4(l.lower)} · ${l.pass ? 'PASS' : 'FAIL'}${nul}`);
    }
    const l5 = j.lines.L5;
    out.push(`L5 median ratio: ${f4(l5.median)} · leave-one-out ${f4(l5.looMin)} to ${f4(l5.looMax)} · ${l5.pass ? 'PASS' : 'FAIL'} · excerpts under 5 marks ${l5.fewerThan5}`);
  }
  out.push(`Data: ${SET_NAME}, ${CREDIT}. Licence: ${LICENCE}.`);
  return out.join('\n');
}

/** PURE. The full report of one run, the same in both forms (F1, F2). */
export function report(j, v, extra = {}) {
  return {
    set: SET_NAME,
    credit: CREDIT,
    licence: LICENCE,
    firstLines: firstLines(j),
    pre: { path: PRE, sha256: PRE_SHA256 },
    code: { path: DSP_FILE, commit: DSP_COMMIT, sha256: DSP_SHA256 },
    ...extra,
    judgement: j,
    verdict: v
  };
}

/* ── the command line ────────────────────────────────────────────────────────────────────────── */
const VALUED = ['--archive-dir', '--set', '--to'];
const BOOLEAN = ['--selftest', '--verdict-sample', '--unpack', '--run', '--json'];

/** The NOT_RUN judgement of a refused run: no excerpt checked, the refusal as the reason (F7). */
export function notRun(reason) {
  return { status: 'NOT_RUN', reason: 'refused: ' + reason, eligible: EXCERPTS.length, checked: 0, marks1: null, lines: null };
}

/**
 * One real run. Returns `{ code, out }`, the exit code and the stdout lines, so the self-test can
 * read a refusal with no set (F7). The self-test runs first, with its legs off stdout (F3).
 */
export function runReal(archiveDir, setDir, json, { selftestFn = selftest, prePath = join(ROOT, PRE) } = {}) {
  const out = [];
  const emit = (j, extra) => {
    const v = verdictObject(j);
    const rep = report(j, v, extra);
    if (!json) out.push(render(j));
    out.push(JSON.stringify(rep, null, 2));
    return v;
  };
  try {
    const legs = [];
    if (selftestFn({ log: (line) => legs.push(line) }) !== 0) refuse('selftest-red', legs.filter((l) => l.startsWith('✗')).join('; '));
    const st = stampCheck(prePath);
    if (st) refuse(st);
    const cc = codeCheck(join(ROOT, DSP_FILE), { gitRoot: ROOT });
    if (cc) refuse(cc);
    const pre = downloadCheck(archiveDir);
    if (pre) refuse(pre, 'before the read');
    const set = readSet(setDir);
    const j = judge(runStudy(realm(), set.excerpts));
    const post = downloadCheck(archiveDir);
    if (post) refuse(post, 'after the read');
    const v = emit(j, {
      reader: { path: 'cpapdex-edf.js', sha256: sha256(readFileSync(join(ROOT, 'cpapdex-edf.js'))) },
      channels: Object.fromEntries(set.excerpts.map((e) => [e.n, e.channel])),
      readFiles: set.digests,
      closedFilesNotOpened: set.closed,
      otherFilesNotRead: set.other
    });
    return { code: exitFor(v.status), out };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    emit(notRun(e.message), {});
    return { code: 2, out, refusal: e.message };
  }
}

function main(argv) {
  const chk = checkArgv(argv, { valued: VALUED, boolean: BOOLEAN });
  if (!chk.ok) {
    console.error(TOOL + ': ' + chk.reason);
    return 2;
  }
  const has = (f) => argv.includes(f);
  const val = (f) => (argv.indexOf(f) >= 0 ? argv[argv.indexOf(f) + 1] : null);
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  try {
    if (has('--unpack')) {
      if (!val('--archive-dir') || !val('--to')) refuse('usage', '--unpack needs --archive-dir and --to');
      console.log(JSON.stringify(unpack(val('--archive-dir'), val('--to')), null, 2));
      return 0;
    }
    if (has('--run')) {
      if (!val('--archive-dir') || !val('--set')) refuse('usage', '--run needs --archive-dir and --set');
      const r = runReal(val('--archive-dir'), val('--set'), has('--json'));
      for (const line of r.out) console.log(line);
      if (r.refusal) console.error(TOOL + ': refused: ' + r.refusal);
      return r.code;
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error(TOOL + ': refused: ' + e.message);
    return 2;
  }
  console.error(TOOL + ': name one of --selftest, --verdict-sample, --unpack or --run');
  return 2;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
