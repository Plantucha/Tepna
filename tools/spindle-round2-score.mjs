#!/usr/bin/env node
/**
 * tools/spindle-round2-score.mjs — the scoring tool of the study Prist 2
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DO THE EVENTS OF THE DETECTOR A7 IN EEGDex AGREE WITH AN EXPERT, IN N2, ON A PREFRONTAL HEADBAND?
 *
 * The code under test is `EEGFEAT.detectSpindles(x, fs)` in `eegdex-stage-features.js` with its default
 * thresholds. Reference 1 is the expert AT of the set prefSLEEP-8 v1.3. The pre-statement fixes the
 * input path, the lines and the statuses. The match rule, the jackknife and L5 are the functions of
 * round one, imported from `tools/prist-score.mjs`, so they cannot differ from round one.
 *
 *   node tools/spindle-round2-score.mjs --selftest
 *   node tools/spindle-round2-score.mjs --verdict-sample
 *   node tools/spindle-round2-score.mjs --unpack --archive FILE --to NEWDIR
 *   node tools/spindle-round2-score.mjs --run --archive FILE --set NEWDIR [--json]
 *
 * THE ORDER OF THE STUDY
 *   1 · The stamp, the stamp check and the GO of the coordinator come first. This tool cannot see the
 *       GO, so the person who runs it owns that step. While `PRE_SHA256` is null the text has no stamp,
 *       and `--unpack` and `--run` refuse.
 *   2 · `--unpack` checks the digest of the archive and takes 32 named files out of it: 8 recordings,
 *       8 segment lists and 16 mark lists. Each other file stays in the archive, `recordings.csv`
 *       (counts of marks) and the program of the authors included.
 *   3 · `--run` reads and checks ALL files of ALL nights before it runs a detector once. Thus a refusal
 *       comes before any score, and a repair of the path after a refusal has seen no result.
 *
 * WHAT THIS TOOL MUST NOT DO
 *   1 · It writes no file of the set, except `--unpack` into a new directory outside each git worktree.
 *   2 · It prints no signal and no position of a mark. It prints counts, rates and statistics.
 *   3 · It runs and loads no program or model of the set.
 */
import { readFileSync, existsSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { makeRealm, toArrayBuffer } from './nsrr-eeg-ingest.mjs';
import { matchEvents, pooled, jackknife, lineL5, mergeMarks, mulberry32, LINES, IOU, IOU_EXTRA, MIN_MARKS } from './prist-score.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry, checkArgv } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/spindle-round2-score.mjs';

/* ── the stamped facts ───────────────────────────────────────────────────────────────────────── */
/** Both stay null until the owner names the study and the text has its stamp. Null refuses the run. */
export const PRE = 'pre-statements/2026-12-25-prist-2-spindle-events.md';
export const PRE_SHA256 = '8771661a1bfc93cd7b9a0a23dcc1f22ba2c708bc6d2b2cf2979e9b7d3b36e7ac';
export const PRE_STAMPS = ['.digicert.tsr', '.sectigo.tsr'];
/** The code that makes the result: the detector, the rule of the page, the EDF reader and the statistics. */
export const CODE = Object.freeze({
  'eegdex-stage-features.js': '18c39c9e92507acfea1bc1a84b36b61d4bd0c620a7fa2bbcb025bca150446c4a',
  'eegdex-dsp.js': 'b7585c500386ec222cc16c1f23873ca078618ec9c6793fd4ef25c3be7ea030dd',
  'cpapdex-edf.js': 'd9e3078c30ba951a4681f5263eaf79808264c16589d4656d78ff46f24774a6ee',
  'tools/prist-score.mjs': '0d0ff71351b6ccf7eb5d158fa4a963de0224e927d68b21372b294d06b463aaec'
});
export const ARCHIVE = Object.freeze({ bytes: 186534139, sha256: '0fc6887d76f48c8a8e8e9144bdc97b20f924d7c9ebf254374751ea6e3e17b73b' });
export const SET_NAME = 'prefSLEEP-8 v1.3, Zenodo record 22975566';
export const LICENCE = 'Creative Commons Attribution 4.0 International (CC BY 4.0)';
/** The channel that the experts saw (README of the set). */
export const CHANNEL = Object.freeze({
  alpha: 'EEG L',
  charlie: 'EEG L',
  delta: 'EEG R',
  echo: 'EEG L',
  hotel: 'EEG L',
  india: 'EEG L',
  juliett: 'EEG L',
  kilo: 'EEG L'
});
export const NIGHTS = Object.freeze(Object.keys(CHANNEL));
export const FS = 256;
export const SEGMENTS = 10;
export const SEGMENT_SAMPLES = 46080;
export const N2_CODE = 2;
export const EPOCH_SEC = 30;
/** A piece that a segment edge cuts to less than this leaves the score: the shortest event of A7. */
export const MIN_PIECE_SEC = 0.3;
/** One value for this long is not a signal. The number is `EEG_FLAT_RUN_SEC` of the page. */
export const FLAT_RUN_SEC = 0.5;
export const MIN_NIGHTS = 6;
/** The context test of the paper: log10 of the power 0.5-8 Hz over 16-32 Hz, 30 s around the event. */
export const CONTEXT = Object.freeze({ low: [0.5, 8], high: [16, 32], spanSec: 30, min: 0.9 });
export const SLOPE = Object.freeze({ fit: [2, 30], leave: [10, 17] });
/** Microvolts per unit of the header. Each other unit, or none, is a refusal. */
export const UNIT_UV = Object.freeze({ uV: 1, µV: 1, μV: 1, mV: 1e3, V: 1e6 });

const EPS = 1e-9;

export const edfName = (id) => `eeg/${id}.edf`;
export const segName = (id) => `annotations/spindles/n2_segments/${id}_n2_segments.csv`;
export const markName = (id, who) => `annotations/spindles/events/${id}_spindles_${who}.csv`;
/** The 32 files that leave the archive, and no other. */
export const OPEN_FILES = Object.freeze(NIGHTS.flatMap((id) => [edfName(id), segName(id), markName(id, 'at'), markName(id, 'js')]).sort());

/* ── refusals ────────────────────────────────────────────────────────────────────────────────── */
class Refusal extends Error {
  constructor(reason, detail) {
    super(reason + (detail ? ': ' + detail : ''));
    this.reason = reason;
  }
}
const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** The refusal reason when the text has no stamp or moved after it, else null. */
export function stampCheck({ root = ROOT, pre = PRE, digest = PRE_SHA256 } = {}) {
  if (!pre || !digest) return 'text-has-no-stamp';
  if (!existsSync(join(root, pre))) return 'stamp-text-absent';
  for (const s of PRE_STAMPS) if (!existsSync(join(root, pre + s))) return 'stamp-file-absent';
  return sha256(readFileSync(join(root, pre))) === digest ? null : 'stamp-text-digest-moved';
}

/** The first file of the code whose digest moved, else null. */
export function codeCheck({ root = ROOT, table = CODE } = {}) {
  for (const [f, want] of Object.entries(table)) if (!existsSync(join(root, f)) || sha256(readFileSync(join(root, f))) !== want) return 'code-digest-moved: ' + f;
  return null;
}

export function archiveCheck(file, want = ARCHIVE) {
  if (!file || !existsSync(file)) return 'archive-absent';
  if (lstatSync(file).size !== want.bytes) return 'archive-size-moved';
  return sha256(readFileSync(file)) === want.sha256 ? null : 'archive-digest-moved';
}

/* ── the lists of the set ────────────────────────────────────────────────────────────────────── */
const SEG_HEAD = ['segment_id', 'start_epoch', 'start_sample', 'end_sample', 'duration_seconds', 'sleep_stage'];
const MARK_HEAD = ['event_id', 'start_sample', 'end_sample'];

/** PURE. The rows of a comma list with exactly the header `head`. */
export function parseCsv(text, head) {
  const lines = String(text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
  if (
    !lines.length ||
    lines[0]
      .split(',')
      .map((c) => c.trim())
      .join() !== head.join()
  )
    refuse('list-header-differs', head[0]);
  return lines.slice(1).map((l) => {
    const c = l.split(',').map((v) => v.trim());
    if (c.length !== head.length) refuse('list-row-unreadable', head[0]);
    return Object.fromEntries(head.map((h, i) => [h, c[i]]));
  });
}

/** PURE. Samples `start..end` of the set (from 1, both ends inside) as seconds [s, e), the end one sample later. */
export function span(row) {
  const a = row.start_sample,
    b = row.end_sample;
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b) || Number(a) < 1 || Number(b) < Number(a)) refuse('list-sample-index-unreadable');
  return { s: (Number(a) - 1) / FS, e: Number(b) / FS };
}

/** PURE. The ten N2 segments of a night, checked against the stated facts of the set. */
export function parseSegments(text, nSamples, id) {
  const rows = parseCsv(text, SEG_HEAD);
  if (rows.length !== SEGMENTS) refuse('segment-count-differs', id);
  const segs = rows.map((r) => {
    if (Number(r.sleep_stage) !== N2_CODE) refuse('segment-stage-not-n2', id);
    const g = span(r);
    if (Math.round((g.e - g.s) * FS) !== SEGMENT_SAMPLES) refuse('segment-length-differs', id);
    if (Math.round(g.e * FS) > nSamples) refuse('segment-outside-recording', id);
    return g;
  });
  segs.sort((x, y) => x.s - y.s);
  for (let i = 1; i < segs.length; i++) if (segs[i].s < segs[i - 1].e - EPS) refuse('segments-overlap', id);
  return segs;
}

export function parseMarkList(text, nSamples, id) {
  return parseCsv(text, MARK_HEAD).map((r) => {
    const m = span(r);
    if (Math.round(m.e * FS) > nSamples) refuse('mark-outside-recording', id);
    return m;
  });
}

/* ── the signal ──────────────────────────────────────────────────────────────────────────────── */
/** PURE. The one signal with the exact label. Case counts: the README writes the label in this form. */
export function pickChannel(signals, want, id) {
  /* `readEDF` keys a second signal with the same label as `<label> #2`. */
  const hits = Object.keys(signals).filter((l) => l.replace(/ #\d+$/, '').trim() === want);
  if (hits.length !== 1) refuse('channel-label-not-one', `${id}: ${hits.length} signals have the label ${want}`);
  return hits[0];
}

/** PURE. The signal in microvolts, with NaN for each sample that is absent: not finite, or in a flat run. */
export function toMicrovolts(data, unit, id, fs = FS) {
  const k = unit == null ? null : UNIT_UV[String(unit).trim()];
  if (!k) refuse('unit-absent-or-unknown', id);
  const x = Float64Array.from(data, (v) => v * k);
  const need = Math.round(FLAT_RUN_SEC * fs);
  let from = 0,
    flat = 0;
  for (let i = 1; i <= x.length; i++) {
    if (i < x.length && data[i] === data[from]) continue;
    if (i - from >= need) {
      x.fill(NaN, from, i);
      flat += i - from;
    }
    from = i;
  }
  return { x, flatSamples: flat };
}

/** PURE. Splits the segments: `kept` holds a full signal, `absent` holds one absent sample or more. */
export function splitSegments(x, segs) {
  const kept = [],
    absent = [];
  for (const g of segs) {
    const full = x.subarray(Math.round(g.s * FS), Math.round(g.e * FS)).every((v) => Number.isFinite(v));
    (full ? kept : absent).push(g);
  }
  return { kept, absent };
}

/**
 * PURE. The part of each interval that lies in a kept segment. A piece that the edge cuts to less than
 * 0.3 s leaves, with a count. An interval that no edge cuts keeps its length, short or not.
 */
export function clipTo(list, segs) {
  const out = [];
  let cut = 0,
    dropped = 0,
    outside = 0;
  for (const m of list) {
    let hit = false;
    for (const g of segs) {
      const s = Math.max(m.s, g.s),
        e = Math.min(m.e, g.e);
      if (!(e - s > EPS)) continue;
      hit = true;
      const whole = m.s >= g.s - EPS && m.e <= g.e + EPS;
      if (!whole && e - s < MIN_PIECE_SEC - EPS) {
        dropped++;
        continue;
      }
      if (!whole) cut++;
      out.push({ s, e });
    }
    if (!hit) outside++;
  }
  return { list: out, cut, dropped, outside };
}

/* ── the power spectrum, for two descriptions ────────────────────────────────────────────────── */
const NFFT = 4 * FS;
const HANN = Float64Array.from({ length: NFFT }, (_, i) => 0.5 * (1 - Math.cos((2 * Math.PI * i) / NFFT)));
/** The power of the 4 s Hann window from sample `a`, bins of 0.25 Hz, or null when a sample is absent. */
export function windowPower(x, a) {
  if (a < 0 || a + NFFT > x.length) return null;
  const re = new Float64Array(NFFT),
    im = new Float64Array(NFFT);
  let mean = 0;
  for (let i = 0; i < NFFT; i++) mean += x[a + i] / NFFT;
  if (!Number.isFinite(mean)) return null;
  const bits = Math.log2(NFFT);
  for (let i = 0; i < NFFT; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    re[r] = (x[a + i] - mean) * HANN[i];
  }
  for (let len = 2; len <= NFFT; len *= 2) {
    const h = len / 2;
    for (let k = 0; k < h; k++) {
      const c = Math.cos((2 * Math.PI * k) / len),
        s = -Math.sin((2 * Math.PI * k) / len);
      for (let i = k; i < NFFT; i += len) {
        const p = re[i + h] * c - im[i + h] * s,
          q = re[i + h] * s + im[i + h] * c;
        re[i + h] = re[i] - p;
        im[i + h] = im[i] - q;
        re[i] += p;
        im[i] += q;
      }
    }
  }
  return Float64Array.from({ length: NFFT / 2 }, (_, i) => re[i] * re[i] + im[i] * im[i]);
}
/** The powers of all windows of 4 s with a step of 2 s inside [s, e). */
function windowsIn(x, s, e) {
  const out = [];
  for (let a = Math.round(s * FS); a + NFFT <= Math.round(e * FS); a += NFFT / 2) {
    const p = windowPower(x, a);
    if (p) out.push(p);
  }
  return out;
}
const median = (v) => {
  if (!v.length) return null;
  const a = Float64Array.from(v).sort(),
    k = a.length >> 1;
  return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2;
};

/** The slope of a night: minus the gradient of log power on log frequency, 2-30 Hz without 10-17 Hz. */
export function slopeOf(x, segs) {
  const w = segs.flatMap((g) => windowsIn(x, g.s, g.e));
  if (!w.length) return null;
  const pts = [];
  for (let i = 1; i < NFFT / 2; i++) {
    const f = (i * FS) / NFFT;
    if (f < SLOPE.fit[0] || f > SLOPE.fit[1] || (f >= SLOPE.leave[0] && f <= SLOPE.leave[1])) continue;
    pts.push([Math.log10(f), Math.log10(median(w.map((p) => p[i])))]);
  }
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length,
    my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const g = pts.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
  return Number.isFinite(g) ? -g : null;
}

/** The context value of one event, or null when the 30 s around it hold no full window. */
export function contextOf(x, ev) {
  const mid = (ev.s + ev.e) / 2;
  const w = windowsIn(x, Math.max(0, mid - CONTEXT.spanSec / 2), Math.min(x.length / FS, mid + CONTEXT.spanSec / 2));
  if (!w.length) return null;
  const sum = ([lo, hi]) => w.reduce((s, p) => s + p.reduce((q, v, i) => q + ((i * FS) / NFFT >= lo && (i * FS) / NFFT <= hi ? v : 0), 0), 0);
  const r = Math.log10(sum(CONTEXT.low) / sum(CONTEXT.high));
  return Number.isFinite(r) ? r : null;
}

/* ── the detectors ───────────────────────────────────────────────────────────────────────────── */
/** Each list holds full intervals in seconds, before the cut to the segments. */
export function detect(realm, x, segs) {
  const F = realm.EEGFEAT;
  const list = (o) => Array.from(o, (e) => ({ s: e.t0, e: e.t1 }));
  const a7 = list(F.detectSpindles(x, FS));
  const noAbs = list(F.detectSpindles(x, FS, { ...F.A7.thr, abs: -Infinity }));
  const f = F.a7Features(x, FS);
  const inside = [];
  for (const g of segs) for (let w = Math.ceil(g.s / f.stepS - EPS); w < f.n && w * f.stepS + f.winS <= g.e + EPS; w++) if (Number.isFinite(f.abs[w])) inside.push(f.abs[w]);
  /* The rule of the page: `light` in each epoch of 30 s that lies wholly in a segment, no stage elsewhere. */
  const hyp = Array.from({ length: Math.ceil(x.length / (EPOCH_SEC * FS)) }, (_, k) => ({
    stage: segs.some((g) => k * EPOCH_SEC >= g.s - EPS && (k + 1) * EPOCH_SEC <= g.e + EPS) ? 'light' : null
  }));
  const pg = realm.EEGDSP.detectSpindles(x, FS, hyp);
  return {
    a7,
    noAbs,
    context: a7.filter((e) => {
      const c = contextOf(x, e);
      return c != null && c > CONTEXT.min;
    }),
    page: pg.reason ? null : Array.from(pg.spindles, (e) => ({ s: e.atSec, e: e.atSec + e.durSec })),
    pageReason: pg.reason || null,
    pageEpochs: hyp.filter((h) => h.stage).length,
    sigma: { median: median(inside), limit: F.A7.thr.abs, shareAtLimit: inside.length ? inside.filter((v) => v >= F.A7.thr.abs).length / inside.length : null }
  };
}

/* ── one night ───────────────────────────────────────────────────────────────────────────────── */
const cell = (id, m) => ({ id, tp: m.tp, fp: m.fp, fn: m.fn });

export function scoreNight(realm, night, { detectFn = detect } = {}) {
  const { id, x } = night;
  const { kept, absent } = splitSegments(x, night.segs);
  const row = {
    id,
    segments: night.segs.length,
    segmentsAbsent: absent.length,
    minutes: (kept.length * SEGMENT_SAMPLES) / FS / 60,
    flatSamples: night.flatSamples,
    truncated: night.truncated,
    cell1: null,
    reason: null
  };
  if (!kept.length) return { ...row, reason: 'no-segment-with-a-full-signal' };
  const ref = (raw) => {
    const g = mergeMarks(raw.map((m) => ({ s: m.s, d: m.e - m.s })));
    const c = clipTo(g.marks, kept);
    return { ...c, raw: raw.length, merged: g.merged, outsideAll: clipTo(g.marks, night.segs).outside };
  };
  const r1 = ref(night.at),
    r2 = ref(night.js);
  const d = detectFn(realm, x, kept);
  const main = clipTo(d.a7, kept);
  const m1 = matchEvents(main.list, r1.list, IOU);
  const found = new Set(m1.taken.map((p) => p.j));
  const extra = matchEvents(clipTo(d.noAbs, kept).list, r1.list, IOU).taken.filter((p) => !found.has(p.j)).length;
  const counts = (c) => ({ n: c.list.length, cut: c.cut, droppedShort: c.dropped });
  return {
    ...row,
    cell1: cell(id, m1),
    dets: main.list.length,
    marks: r1.list.length,
    detections: counts(main),
    ref1: { ...counts(r1), raw: r1.raw, merged: r1.merged, outsideAllSegments: r1.outsideAll },
    ref2: { ...counts(r2), raw: r2.raw, merged: r2.merged, outsideAllSegments: r2.outsideAll },
    extra: Object.fromEntries(IOU_EXTRA.map((t) => [t, cell(id, matchEvents(main.list, r1.list, t))])),
    cell2: cell(id, matchEvents(main.list, r2.list, IOU)),
    experts: cell(id, matchEvents(r2.list, r1.list, IOU)),
    context: cell(id, matchEvents(clipTo(d.context, kept).list, r1.list, IOU)),
    page: d.page ? cell(id, matchEvents(clipTo(d.page, kept).list, r1.list, IOU)) : null,
    pageReason: d.pageReason,
    pageEpochs: d.pageEpochs,
    lostToAbsoluteLimit: { marks: extra, missed: m1.fn, shareOfMissed: m1.fn ? extra / m1.fn : null },
    sigma: d.sigma,
    slope: slopeOf(x, kept)
  };
}

/* ── the judgement ───────────────────────────────────────────────────────────────────────────── */
const QUANTITY = { L1: 'f1', L2: 'recall', L3: 'precision' };

export function judge(rows) {
  const checked = rows.filter((r) => r.cell1);
  const cells = checked.map((r) => r.cell1);
  const marks = checked.reduce((s, r) => s + r.marks, 0);
  const set = (k) => {
    const c = checked.map((r) => r[k]).filter(Boolean);
    return { nights: c.length, ...pooled(c) };
  };
  const base = {
    eligible: rows.length,
    checked: checked.length,
    marks1: marks,
    excluded: rows.filter((r) => !r.cell1).map((r) => ({ id: r.id, reason: r.reason })),
    description: {
      overlaps: Object.fromEntries(IOU_EXTRA.map((t) => [t, pooled(checked.map((r) => r.extra[t]))])),
      reference2: set('cell2'),
      expertsAgainstEachOther: set('experts'),
      contextTest: set('context'),
      ruleOfThePage: set('page'),
      lostToAbsoluteLimit: { marks: checked.reduce((s, r) => s + r.lostToAbsoluteLimit.marks, 0), missed: checked.reduce((s, r) => s + r.cell1.fn, 0) },
      nights: rows.map((r) => (r.cell1 ? { ...r, own: pooled([r.cell1]) } : r))
    }
  };
  if (checked.length < MIN_NIGHTS || marks < MIN_MARKS)
    return {
      ...base,
      status: 'UNDERPOWERED',
      reason: checked.length < MIN_NIGHTS ? `fewer than ${MIN_NIGHTS} nights with a score` : `fewer than ${MIN_MARKS} marks of expert AT`,
      lines: null,
      failed: null
    };
  const lines = {};
  for (const [k, q] of Object.entries(QUANTITY)) {
    const j = jackknife(cells, q);
    lines[k] = { quantity: q, q: j.q, se: j.se, t: j.t, lower: j.lower, nullAt: j.nullAt, limit: LINES[k], pass: j.lower != null && j.lower >= LINES[k] };
  }
  lines.L5 = lineL5(checked.map((r) => ({ id: r.id, dets: r.dets, marks: r.marks })));
  const failed = Object.keys(lines).filter((k) => !lines[k].pass);
  return { ...base, status: failed.length ? 'FAIL' : 'PASS', reason: failed.length ? 'lines that do not pass: ' + failed.join(', ') : null, lines, failed };
}

/** A run with no score. `NOT_RUN` before the stamp, `UNKNOWN` for each refusal after it. */
export const noScore = (status, reason) => ({ status, reason, eligible: NIGHTS.length, checked: 0, marks1: null, excluded: [], description: null, lines: null, failed: null });

export function verdictObject(j, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'prist-2-spindle-events',
    status: j.status,
    scope: 'internal',
    population: { checked: j.checked, eligible: j.eligible, excluded: j.eligible - j.checked },
    criterion: { name: 'lines L1, L2, L3 and L5 of the Prist 2 text that do not pass', threshold: 0, unit: 'lines', direction: 'lte' },
    result: j.lines ? { failed: j.failed.length, lines: j.failed } : null,
    evidence: [TOOL],
    reason: j.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/** The sentence that the result text repeats beside a PASS (Tern, board #25465). */
export const SEEN_LIMIT = 'The set does not say if an expert saw the output of a detector. If an expert saw it, the agreement can read too high.';

const f4 = (v) => (v == null ? 'null' : v.toFixed(4));
export function render(j) {
  const out = [`Prist 2, the spindle events of A7 on a headband · status ${j.status}`];
  if (j.reason) out.push('reason: ' + j.reason);
  if (j.status === 'PASS') out.push(SEEN_LIMIT);
  out.push(`nights: ${j.checked} with a score of ${j.eligible}; marks of expert AT: ${j.marks1 == null ? 'none read' : j.marks1}`);
  if (j.lines) {
    for (const k of Object.keys(QUANTITY)) {
      const l = j.lines[k];
      out.push(`${k} ${l.quantity}: pooled ${f4(l.q)} · SE ${f4(l.se)} · t ${l.t} · lower ${f4(l.lower)} · limit ${l.limit} · ${l.pass ? 'PASS' : 'FAIL'}`);
    }
    const l5 = j.lines.L5;
    out.push(`L5 median ratio: ${f4(l5.median)} · leave-one-out ${f4(l5.looMin)} to ${f4(l5.looMax)} · ${l5.pass ? 'PASS' : 'FAIL'}`);
  }
  out.push(`Data: ${SET_NAME}. Licence: ${LICENCE}.`);
  return out.join('\n');
}

/* ── the files ───────────────────────────────────────────────────────────────────────────────── */
function walk(dir, base = dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n),
      st = lstatSync(p);
    if (st.isDirectory()) return walk(p, base);
    if (!st.isFile()) refuse('set-holds-a-link-or-special-file', relative(base, p));
    return [relative(base, p)];
  });
}
function insideGitWorkTree(p) {
  const d = resolve(p);
  return existsSync(join(d, '.git')) || (dirname(d) !== d && insideGitWorkTree(dirname(d)));
}

export function unpack(archive, to, { stamp = stampCheck(), want = ARCHIVE } = {}) {
  if (stamp) refuse(stamp);
  if (!isAbsolute(to)) refuse('unpack-target-not-absolute', to);
  if (existsSync(to)) refuse('unpack-target-exists', to);
  if (insideGitWorkTree(dirname(to))) refuse('unpack-target-inside-a-repository', to);
  const a = archiveCheck(archive, want);
  if (a) refuse(a);
  mkdirSync(to, { mode: 0o700 });
  const r = spawnSync('unzip', ['-q', '-n', archive, ...OPEN_FILES, '-d', to], { encoding: 'utf8' });
  if (r.status !== 0) refuse('unpack-failed', 'unzip exit ' + r.status);
  const got = walk(to).sort();
  if (got.join() !== OPEN_FILES.join()) refuse('unpacked-files-differ', got.length + ' files');
  return { files: got.length };
}

/**
 * Sample `s` of the set is index `s - 1` only while no record is absent before it. The set does not say how it
 * counts over an absent record, so a file that states one is refused (Swift #25533, Tern #25535).
 */
function indexRefusal(res) {
  if (res.recordTime && res.recordTime.reason) return 'edf-record-times-unreadable';
  if (res.recordTime && res.recordTime.gapCount > 0) return 'edf-declares-a-gap';
  if (res.truncated === true && res.lossPosition == null) return 'edf-lost-records-at-an-unknown-place';
  return null;
}
/** The one signal of a night from the bytes of its file, in microvolts, or a refusal. */
export function readSignal(realm, buf, id) {
  const edf = realm.CpapEdf.readEDF(buf);
  if (!edf || !edf.signals) refuse('edf-unreadable', id);
  const channel = pickChannel(edf.signals, CHANNEL[id], id);
  if (!edf.signals[channel].calibrated) refuse('channel-has-no-calibration', id);
  const res = realm.EEGDSP.ingestEDF(buf, { channel });
  if (!res || !res.ok) refuse('edf-ingest-refused', id + ' ' + (res && res.reason));
  const why = indexRefusal(res);
  if (why) refuse(why, id);
  if (res.fs !== FS) refuse('sample-rate-differs', id);
  return { channel, unit: res.unit, truncated: res.truncated === true, ...toMicrovolts(res.samples, res.unit, id) };
}

/** Reads and checks all nights. No detector runs here. */
export function readSet(realm, dir) {
  if (!dir || !existsSync(dir)) refuse('set-dir-absent');
  if (walk(dir).sort().join() !== OPEN_FILES.join()) refuse('set-files-differ', 'the directory must hold the 32 named files and no other');
  const digests = {};
  const read = (name) => {
    const b = readFileSync(join(dir, name));
    digests[name] = sha256(b);
    return b;
  };
  const nights = NIGHTS.map((id) => {
    const sig = readSignal(realm, toArrayBuffer(read(edfName(id))), id);
    return {
      id,
      ...sig,
      segs: parseSegments(read(segName(id)).toString('utf8'), sig.x.length, id),
      at: parseMarkList(read(markName(id, 'at')).toString('utf8'), sig.x.length, id),
      js: parseMarkList(read(markName(id, 'js')).toString('utf8'), sig.x.length, id)
    };
  });
  return { nights, digests };
}

export function runReal(archive, dir, json, { stamp = stampCheck(), code = codeCheck(), want = ARCHIVE, selftestFn = selftest } = {}) {
  const emit = (j, extra = {}) => {
    const rep = { set: SET_NAME, licence: LICENCE, pre: { path: PRE, sha256: PRE_SHA256 }, code: CODE, ...extra, judgement: j, verdict: verdictObject(j) };
    return (json ? [] : [render(j)]).concat(JSON.stringify(rep, null, 2));
  };
  if (stamp) return { code: 2, out: emit(noScore('NOT_RUN', 'refused: ' + stamp)) };
  try {
    if (code) refuse(code);
    const legs = [];
    if (selftestFn({ log: (l) => legs.push(l) }) !== 0) refuse('selftest-red', legs.filter((l) => l.startsWith('✗')).join('; '));
    const a = archiveCheck(archive, want);
    if (a) refuse(a);
    const rlm = makeRealm();
    const set = readSet(rlm, dir);
    const j = judge(set.nights.map((n) => scoreNight(rlm, n)));
    return { code: exitFor(j.status), out: emit(j, { channels: Object.fromEntries(set.nights.map((n) => [n.id, [n.channel, n.unit]])), files: set.digests }) };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return { code: 2, out: emit(noScore('UNKNOWN', 'refused: ' + e.message)) };
  }
}

/* ── made-up files, for the self-test and the sample ─────────────────────────────────────────── */
const SYN_GAP = 30;
const SYN_SEGS = Array.from({ length: SEGMENTS }, (_, i) => SYN_GAP + i * (SEGMENT_SAMPLES / FS + SYN_GAP));
const SYN_SEC = SYN_SEGS[SEGMENTS - 1] + SEGMENT_SAMPLES / FS + SYN_GAP;
/** Three bursts of 1 s in each segment: 30 for a night, 240 for the set. */
const SYN_BURSTS = SYN_SEGS.flatMap((s, i) => [30, 85, 140].map((d) => s + d + (i % 4)));

/** Made-up noise whose power falls with the square of the frequency, with 13 Hz bursts at `bursts`. */
export function synthNight(seed, bursts = SYN_BURSTS, sec = SYN_SEC) {
  const rnd = mulberry32(seed),
    x = new Float64Array(Math.round(sec * FS));
  let v = 0;
  for (let i = 0; i < x.length; i++) {
    v = 0.985 * v + 2.4 * (rnd() + rnd() + rnd() - 1.5);
    x[i] = v;
  }
  for (const b of bursts) for (let k = 0; k < FS; k++) x[Math.round(b * FS) + k] += 25 * Math.sin((2 * Math.PI * 13 * k) / FS) * Math.sin((Math.PI * k) / FS) ** 2;
  return x;
}

/** A made-up EDF: records of 1 s, one int16 lane for each `{ label, x }`, 0.1 unit for each count. */
export function synthEdf(signals, { unit = 'uV', fs = FS, onsets = null } = {}) {
  /* With `onsets` the file is EDF+D: a last lane of 32 bytes holds the start of each record of 1 s. */
  const lanes = onsets ? [...signals, { label: 'EDF Annotations', tal: 16 }] : signals;
  const pad = (v, w) => String(v).padEnd(w).slice(0, w);
  const each = (v, w) => lanes.map((l) => pad(typeof v === 'function' ? v(l) : v, w)).join('');
  const sec = Math.floor(lanes[0].x.length / fs);
  const head =
    pad('0', 8) +
    pad('made-up', 80) +
    pad('made-up', 80) +
    '01.01.00' +
    '00.00.00' +
    pad(256 * (lanes.length + 1), 8) +
    pad(onsets ? 'EDF+D' : '', 44) +
    pad(sec, 8) +
    pad(1, 8) +
    pad(lanes.length, 4) +
    each((l) => l.label, 16) +
    each('', 80) +
    each(unit, 8) +
    each(-3276.8, 8) +
    each(3276.7, 8) +
    each(-32768, 8) +
    each(32767, 8) +
    each('', 80) +
    each((l) => l.tal || fs, 8) +
    each('', 32);
  const buf = Buffer.alloc(head.length + 2 * sec * lanes.reduce((n, l) => n + (l.tal || fs), 0));
  let o = buf.write(head, 'latin1');
  for (let t = 0; t < sec; t++)
    for (const l of lanes) {
      if (l.tal) {
        buf.write(`+${onsets[t]}\x14\x14\x00`, o, 'latin1');
        o += 2 * l.tal;
      } else for (let i = 0; i < fs; i++) o = buf.writeInt16LE(Math.round(l.x[t * fs + i] * 10), o);
    }
  return buf;
}

const csv = (head, rows) => [head.join(), ...rows.map((r) => r.join())].join('\n') + '\n';
/** Seconds to the inclusive sample numbers of the set, from 1. */
const toRow = (m, i) => [i + 1, Math.round(m.s * FS) + 1, Math.round(m.e * FS)];
const synthSegCsv = () =>
  csv(
    SEG_HEAD,
    SYN_SEGS.map((s, i) => [i + 1, s / EPOCH_SEC + 1, s * FS + 1, s * FS + SEGMENT_SAMPLES, 179.99609375, N2_CODE])
  );
const synthMarkCsv = (list) => csv(MARK_HEAD, list.map(toRow));

/** Writes a made-up set. The bursts lie only in the channel of the README; the other lane has none. */
function writeSet(dir, signals, marksOf) {
  for (const name of OPEN_FILES) mkdirSync(dirname(join(dir, name)), { recursive: true });
  for (const id of NIGHTS) {
    const other = CHANNEL[id] === 'EEG L' ? 'EEG R' : 'EEG L';
    const lanes = [
      { label: CHANNEL[id], x: signals[id] },
      { label: other, x: signals.quiet }
    ].sort((a, b) => (a.label < b.label ? -1 : 1));
    writeFileSync(join(dir, edfName(id)), synthEdf(lanes));
    writeFileSync(join(dir, segName(id)), synthSegCsv());
    for (const who of ['at', 'js']) writeFileSync(join(dir, markName(id, who)), synthMarkCsv(marksOf(id, who)));
  }
}

let SAMPLE = null;
/** One made-up set through the files, the reader, both detectors and the judgement. Made once for a process. */
function sample() {
  if (SAMPLE) return SAMPLE;
  const rlm = makeRealm();
  const signals = Object.fromEntries(NIGHTS.map((id, i) => [id, synthNight(100 + (i % 2))]));
  signals.quiet = synthNight(99, []);
  const bursts = SYN_BURSTS.map((b) => ({ s: b, e: b + 1 }));
  const dir = mkdtempSync(join(tmpdir(), 'spindle2-'));
  try {
    writeSet(dir, signals, () => bursts);
    const set = readSet(rlm, dir);
    /* Two signals serve the 8 nights, and the detections do not depend on the marks. So the detectors
       run once for each signal, by the content of its samples and never by the name of the night. */
    const byContent = new Map();
    const dets = new Map();
    for (const n of set.nights) {
      const key = sha256(new Uint8Array(n.x.buffer));
      if (!byContent.has(key)) byContent.set(key, detect(rlm, n.x, n.segs));
      dets.set(n.id, byContent.get(key));
    }
    const rows = set.nights.map((n) => scoreNight(rlm, n, { detectFn: () => dets.get(n.id) }));
    SAMPLE = { rlm, set, rows, dets, judgement: judge(rows) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return SAMPLE;
}
/** The same made-up nights with other marks of AT. */
const withMarks = (S, fn) => judge(S.set.nights.map((n) => scoreNight(S.rlm, { ...n, at: fn(n) }, { detectFn: () => S.dets.get(n.id) })));

export function verdictSample(j = sample().judgement) {
  return verdictObject(j, { commit: null, commitReason: '--verdict-sample: made-up nights, no code identity claimed', at: '2026-12-25T00:00:00Z' });
}

/* ── the self-test ───────────────────────────────────────────────────────────────────────────── */
export function selftest({ log = (l) => console.log(l) } = {}) {
  let bad = 0,
    all = 0;
  const ok = (name, cond) => {
    log((cond ? '✓ ' : '✗ ') + name);
    all++;
    if (!cond) bad++;
  };
  const refused = (fn, reason) => {
    try {
      fn();
      return false;
    } catch (e) {
      return e instanceof Refusal && e.reason === reason;
    }
  };
  const near = (a, b, eps = 1e-9) => a != null && Math.abs(a - b) < eps;

  /* the whole path, on made-up files */
  const S = sample();
  const J = S.judgement;
  ok('path: 8 made-up nights through files pass all four lines, 240 marks', J.status === 'PASS' && J.checked === 8 && J.marks1 === 240);
  ok(
    'path: the detector finds the bursts, so the reader took the channel of the README on each night',
    S.rows.every((r) => r.cell1.tp >= 27)
  );
  ok(
    'path: delta is EEG R and the other seven are EEG L',
    S.set.nights.every((n) => n.channel === (n.id === 'delta' ? 'EEG R' : 'EEG L'))
  );
  const cut = (n) => clipTo(S.dets.get(n.id).a7, n.segs).list;
  const same = withMarks(S, cut);
  ok('plant: the detections as marks PASS with recall 1 and precision 1', same.status === 'PASS' && same.lines.L2.q === 1 && same.lines.L3.q === 1);
  const shifted = withMarks(S, (n) => cut(n).map((m) => ({ s: m.s + 3, e: m.e + 3 })));
  ok('plant: the same marks moved by 3 s FAIL L1, L2 and L3, and not L5', shifted.status === 'FAIL' && shifted.failed.join() === 'L1,L2,L3' && shifted.lines.L2.q === 0);
  const half = withMarks(S, (n) =>
    cut(n)
      .filter((_, i) => i % 8 !== 0)
      .flatMap((m) => [m, { s: m.s + 4, e: m.e + 4 }, { s: m.s + 8, e: m.e + 8 }])
  );
  ok('plant: three times the marks FAIL L5', half.failed.includes('L5'));
  const few = withMarks(S, (n) => cut(n).slice(0, 20));
  ok('plant: 160 marks are UNDERPOWERED and give no line', few.status === 'UNDERPOWERED' && few.lines === null);
  ok('verdict: the sample is a PASS of 8 of 8 nights', verdictSample(J).status === 'PASS' && verdictSample(J).population.checked === 8);
  ok('result text: a PASS carries the sentence about a detector that an expert saw, and a FAIL does not', render(J).includes(SEEN_LIMIT) && !render(shifted).includes(SEEN_LIMIT));

  /* an absent signal */
  const alpha = S.set.nights[0];
  const holed = Float64Array.from(alpha.x);
  holed[Math.round((SYN_SEGS[0] + 60) * FS)] = NaN;
  const hr = scoreNight(S.rlm, { ...alpha, x: holed }, { detectFn: () => S.dets.get(alpha.id) });
  ok('absence: one absent sample takes its segment from both sides, with a count', hr.segmentsAbsent === 1 && hr.marks === 27 && hr.dets < S.rows[0].dets && hr.minutes === 27);
  const gone = scoreNight(S.rlm, { ...alpha, x: new Float64Array(alpha.x.length).fill(NaN) });
  ok('absence: a night with no full segment has a reason and no score', gone.cell1 === null && gone.reason === 'no-segment-with-a-full-signal');
  const flat = Float32Array.from({ length: 1000 }, (_, i) => (i >= 300 && i < 300 + 128 ? 7 : i));
  const fl = toMicrovolts(flat, 'uV', 'x');
  ok('absence: 0.5 s of one value is absent, and the samples beside it stay', fl.flatSamples === 128 && Number.isNaN(fl.x[300]) && Number.isNaN(fl.x[427]) && fl.x[299] === 299 && fl.x[428] === 428);
  flat[427] = 427.5;
  ok('absence: one sample less than 0.5 s of one value stays', toMicrovolts(flat, 'uV', 'x').flatSamples === 0);

  /* An absent run just before a segment, given to the real detectors (Swift A1, Tern #25535). */
  const seg1 = [{ s: SYN_SEGS[0], e: SYN_SEGS[0] + SEGMENT_SAMPLES / FS }];
  const early = alpha.x.slice(0, Math.round((seg1[0].e + 10) * FS));
  early.fill(NaN, Math.round((seg1[0].s - 5) * FS), Math.round((seg1[0].s - 5 + FLAT_RUN_SEC) * FS));
  const near1 = detect(S.rlm, early, seg1);
  const hits = (list) => SYN_BURSTS.filter((b) => b < seg1[0].e && (list || []).some((e) => e.s < b + 1 && e.e > b)).length;
  ok('absence: an absent run 5 s before a segment does not take the segment from A7 or from the rule of the page', hits(near1.a7) === 3 && hits(near1.page) === 3);

  /* one file at a time: the unit, and the records that a file declares absent */
  const ramp = Float64Array.from({ length: 4 * FS }, (_, i) => (i % 200) / 10);
  const fileOf = (opts) => synthEdf([{ label: CHANNEL.alpha, x: ramp }], opts);
  const readOf = (b) => readSignal(S.rlm, toArrayBuffer(b), 'alpha');
  ok('unit: a file in mV reads 1000 times the same file in uV, so the factor applies one time', near(readOf(fileOf({ unit: 'mV' })).x[50], 5000, 1e-2) && near(readOf(fileOf({})).x[50], 5, 1e-5));
  const joined = readOf(fileOf({ onsets: [0, 1, 2, 3] }));
  ok('gap: a file with a start for each record and no gap reads whole', joined.x.length === 4 * FS && joined.flatSamples === 0);
  ok(
    'refusal: a file that declares a gap between two records',
    refused(() => readOf(fileOf({ onsets: [0, 1, 5, 6] })), 'edf-declares-a-gap')
  );
  const whole = fileOf({});
  ok(
    'refusal: a file with fewer whole records than its header states',
    refused(() => readOf(whole.subarray(0, whole.length - 2 * FS)), 'edf-lost-records-at-an-unknown-place')
  );
  const tail = readOf(whole.subarray(0, whole.length - FS));
  ok('gap: a file that stops inside its last record lost its end only, and it reads with a flag', tail.truncated && tail.x.length === 3 * FS);

  /* the index, the edges */
  const sp = span({ start_sample: '1', end_sample: '256' });
  ok('index: samples 1 to 256 are the time from 0 s to 1 s', sp.s === 0 && sp.e === 1);
  const seg = [{ s: 10, e: 20 }];
  const cl = clipTo(
    [
      { s: 9, e: 10.2 },
      { s: 9, e: 10.3 },
      { s: 19.5, e: 21 },
      { s: 12, e: 12.1 },
      { s: 20, e: 21 },
      { s: 3, e: 4 }
    ],
    seg
  );
  ok('edges: a piece of 0.2 s leaves, pieces of 0.3 s and 0.5 s stay cut', cl.dropped === 1 && cl.cut === 2 && near(cl.list[0].e - cl.list[0].s, 0.3) && cl.list[1].e === 20);
  ok('edges: a short mark that no edge cuts stays, and an event outside counts for nothing', cl.list.length === 3 && near(cl.list[2].e, 12.1) && cl.outside === 2);

  /* the units and the refusals */
  ok('unit: V and mV become microvolts', near(toMicrovolts([1e-5, 2e-5], 'V', 'x').x[1], 20) && near(toMicrovolts([0.01, 0.02], 'mV', 'x').x[1], 20));
  for (const u of ['', null, 'raw'])
    ok(
      `refusal: the unit ${JSON.stringify(u)}`,
      refused(() => toMicrovolts([1, 2], u, 'x'), 'unit-absent-or-unknown')
    );
  const labels = (list) =>
    S.rlm.CpapEdf.readEDF(
      toArrayBuffer(
        synthEdf(
          list.map((label) => ({ label, x: [1, 2, 3, 4] })),
          { fs: 4 }
        )
      )
    ).signals;
  ok(
    'refusal: no signal with the exact label',
    refused(() => pickChannel(labels(['EEG L2', 'EEG R']), 'EEG L', 'x'), 'channel-label-not-one')
  );
  ok(
    'refusal: two signals with the exact label',
    refused(() => pickChannel(labels(['EEG L', 'EEG L']), 'EEG L', 'x'), 'channel-label-not-one')
  );
  const N = Math.round(SYN_SEC * FS);
  const good = synthSegCsv();
  ok('segments: the made-up list reads as ten segments', parseSegments(good, N, 'x').length === 10);
  ok(
    'refusal: nine segments',
    refused(() => parseSegments(good.trim().split('\n').slice(0, 10).join('\n'), N, 'x'), 'segment-count-differs')
  );
  ok(
    'refusal: a segment that is one sample short',
    refused(() => parseSegments(good.replace(',53760,', ',53759,'), N, 'x'), 'segment-length-differs')
  );
  ok(
    'refusal: a segment that is not N2',
    refused(() => parseSegments(good.replace(/,2\n/, ',3\n'), N, 'x'), 'segment-stage-not-n2')
  );
  ok(
    'refusal: a segment past the end of the recording',
    refused(() => parseSegments(good, N - SYN_GAP * FS - 1, 'x'), 'segment-outside-recording')
  );
  ok(
    'refusal: a mark list with another header',
    refused(() => parseMarkList('id,start_sample,end_sample\n1,1,2\n', N, 'x'), 'list-header-differs')
  );
  ok(
    'refusal: a mark whose end is before its start',
    refused(() => parseMarkList('event_id,start_sample,end_sample\n1,9,8\n', N, 'x'), 'list-sample-index-unreadable')
  );
  ok(
    'refusal: a mark past the end of the recording',
    refused(() => parseMarkList(`event_id,start_sample,end_sample\n1,1,${N + 1}\n`, N, 'x'), 'mark-outside-recording')
  );

  /* the descriptions */
  const slopes = S.rows.map((r) => r.slope);
  ok(
    'slope: made-up noise that falls with the square of the frequency reads near 2',
    slopes.every((s) => s > 1.6 && s < 2.2)
  );
  const lost = S.rows.map((r) => r.lostToAbsoluteLimit);
  const weak = toMicrovolts(
    alpha.x.map((v) => v * 0.2),
    'uV',
    'x'
  ).x;
  const wr = scoreNight(S.rlm, { ...alpha, x: weak });
  ok(
    'absolute limit: a signal of one fifth loses its marks to that limit only',
    lost.every((l) => l.marks <= 1) && wr.cell1.tp === 0 && wr.lostToAbsoluteLimit.marks >= 27 && wr.lostToAbsoluteLimit.shareOfMissed >= 0.9
  );
  ok('sigma power: one fifth of the signal moves the median by log10(25)', near(S.rows[0].sigma.median - wr.sigma.median, Math.log10(25), 1e-6));
  const tone = (f) => Float64Array.from({ length: 60 * FS }, (_, i) => Math.sin((2 * Math.PI * f * i) / FS));
  const ctx = contextOf(
    tone(4).map((v, i) => 10 * v + tone(20)[0] + Math.sin((2 * Math.PI * 20 * i) / FS)),
    { s: 29.5, e: 30.5 }
  );
  ok('context: 4 Hz of ten times the size of 20 Hz reads 2', near(ctx, 2, 1e-3));
  ok(
    'page: the rule of the page read all 60 epochs of each night',
    S.rows.every((r) => r.pageEpochs === 60 && r.page)
  );

  /* the stamp, the code and the files */
  ok('stamp: a text with no stamp gives NOT_RUN and no score', runReal('/x', '/x', true, { stamp: 'text-has-no-stamp' }).out[0].includes('"NOT_RUN"'));
  const un = runReal('/x', '/x', true, { stamp: null, code: 'code-digest-moved: x' });
  ok('stamp: moved code after the stamp gives UNKNOWN, exit 2 and no score', un.code === 2 && JSON.parse(un.out[0]).verdict.status === 'UNKNOWN');
  const red = runReal('/x', '/x', true, { stamp: null, code: null, selftestFn: () => 1 });
  ok('stamp: a red self-test gives UNKNOWN', /selftest-red/.test(JSON.parse(red.out[0]).verdict.reason));
  const noArc = runReal('/nonexistent', '/x', true, { stamp: null, code: null, selftestFn: () => 0 });
  ok('stamp: an absent archive gives UNKNOWN', /archive-absent/.test(JSON.parse(noArc.out[0]).verdict.reason));
  ok('files: 32 names leave the archive, and none of them is recordings.csv or a program', OPEN_FILES.length === 32 && !OPEN_FILES.some((f) => /recordings|sumow|\.py$|\.mat$/i.test(f)));
  ok(
    'files: the unpack refuses with no stamp, before it reads the archive',
    refused(() => unpack('/nonexistent', '/nonexistent2', { stamp: 'text-has-no-stamp' }), 'text-has-no-stamp')
  );
  ok(
    'files: the unpack refuses a target inside a repository',
    refused(() => unpack('/nonexistent', join(ROOT, 'no-such-dir'), { stamp: null }), 'unpack-target-inside-a-repository')
  );

  log(bad ? `✗ ${bad} of ${all} selftests failed` : `all ${all} selftests passed`);
  return bad ? 1 : 0;
}

/* ── the command line ────────────────────────────────────────────────────────────────────────── */
function main(argv) {
  const chk = checkArgv(argv, { valued: ['--archive', '--set', '--to'], boolean: ['--selftest', '--verdict-sample', '--unpack', '--run', '--json'] });
  if (!chk.ok) {
    console.error(TOOL + ': ' + chk.reason);
    return 2;
  }
  const has = (f) => argv.includes(f);
  const val = (f) => (has(f) ? argv[argv.indexOf(f) + 1] : null);
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  if (has('--unpack') && val('--archive') && val('--to')) {
    try {
      console.log(JSON.stringify(unpack(val('--archive'), val('--to'))));
      return 0;
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      console.error(TOOL + ': refused: ' + e.message);
      return 2;
    }
  }
  if (has('--run') && val('--archive') && val('--set')) {
    const r = runReal(val('--archive'), val('--set'), has('--json'));
    for (const l of r.out) console.log(l);
    return r.code;
  }
  console.error(TOOL + ': name --selftest, --verdict-sample, --unpack --archive FILE --to DIR, or --run --archive FILE --set DIR');
  return 2;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
