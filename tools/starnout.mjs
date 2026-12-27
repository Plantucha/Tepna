#!/usr/bin/env node
/**
 * tools/starnout.mjs — the read tool of the study Starnout
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * IS THE "EXPECTED rMSSD FOR YOUR AGE" THE MEDIAN OF HEALTHY PEOPLE, IN A SHORT RECORD AWAKE?
 *
 * Two candidates stand against the same persons: `old`, the formula `expectedRmssd` in the two
 * shipped profile files, and `table`, the medians by age of Voss 2015 (PMC4378923, S1, tables C and E).
 * The pre-statement fixes the window, the filter, the lines and the results. This tool applies that
 * text and nothing else. No person decides anything during the run.
 *
 *   node tools/starnout.mjs --selftest
 *   node tools/starnout.mjs --verdict-sample
 *   node tools/starnout.mjs --run --fantasia DIR --aging DIR [--json]
 *
 * THE ORDER OF `--run` (one command, so no person can change the order)
 *   1 · The self-test. A red leg refuses.
 *   2 · The stamp: the text has the stamped digest, its two stamp files are there, and a stamped note
 *       names the SHA-256 of this file. The code under test has the stamped digests. The GO of the
 *       coordinator is a step of the person who starts the run, because no tool can see it.
 *   3 · Fantasia: digests, counts, then gate 2. A failed gate 2 ends the study. The second set stays shut.
 *   4 · Autonomic Aging: digests and counts first, then the one read.
 *
 * WHAT IT MUST NOT DO
 *   · It writes no file, except made-up sets of the self-test in a temporary folder.
 *   · It prints no row of a person and no signal. It prints counts and pooled figures only (ODbL).
 *   · It never turns a signal over, and it never repairs a header.
 */
import { readFileSync, existsSync, openSync, readSync, closeSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { makeRealm, readAtr, BEAT_CODES } from './ecg-physionet-differential.mjs';
import { mulberry32 } from './prist-score.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry, checkArgv } from './argv-guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const TOOL = 'tools/starnout.mjs';

/* ── the stamped values ──────────────────────────────────────────────────────────────────────── */
/** Null until the stamp exists. With null, `--run` refuses, so no set can open before the stamp. */
export const PRE_SHA256 = 'caf32a9a00f9f8008f7b55f236814b8891d3b48338d4dc053204715102706acb';
export const PRE_PATH = 'pre-statements/2026-12-26-starnout-expected-rmssd.md';
export const NOTE_PATH = 'pre-statements/2026-12-26-starnout-expected-rmssd.note-1.md';
/** The code under test. The stamp replaces the values with those of its own commit. */
export const CODE_SHA256 = {
  'clock.js': '14cfe2fde372afd0cd717e082f90392bb4189ca7615ad0ec42afbf6d1e9be511',
  'kernel-constants.js': 'a76d3b2e939794c74cb371ed46c6570c79e742862ed907ea5c41cf748804d492',
  'ecgdex-dsp.js': '8d2d06fdbb1e7c58688ebb01dce83175e17dd1f7999f49e516fc9b1b716ab4d4',
  'ecgdex-profile.js': '9c44a85f0a0d914f033147101e2fcc546948c410af881f72bb26414575ee82f9',
  'ppgdex-profile.js': '6faa4a44575ffa7596357c2cb13c2416f05b9ce757b7e1c28b0a6984758a4a2e',
  'tools/ecg-physionet-differential.mjs': '12e075953c56f82931d7e06dd31b8a3f071333c6b99698014476caebe4e7f512',
  'tools/prist-score.mjs': '0d0ff71351b6ccf7eb5d158fa4a963de0224e927d68b21372b294d06b463aaec',
  'tools/build-core.js': '9637af0e5607780106437e060852ac79aa8ca53e1a05d4810b9cb2b080940c4f'
};
/** Each file whose code makes a figure. A stamp that does not name all of them refuses. */
export const CODE_FILES = [
  'clock.js',
  'kernel-constants.js',
  'ecgdex-dsp.js',
  'ecgdex-profile.js',
  'ppgdex-profile.js',
  'tools/ecg-physionet-differential.mjs',
  'tools/prist-score.mjs',
  'tools/build-core.js'
];

export const LO = 0.85;
export const HI = 1.15;
export const RED = 0.7;
export const SEED = 20261226;
export const DRAWS = 2000;
export const FLOOR_N = 30;
export const FLOOR_SHARE = 0.75;
export const CLEAN_SEC = 240;
export const MAX_CORRECTION = 5;
export const WIN_START = 120;
export const WIN_SEC = 300;
export const FS_OUT = 130;
export const CUT_HZ = 50;
export const GATE2_TOL = 0.1;
export const GATE2_NEED = 36;

export const AGE_MID = [18.5, 22, 27, 32, 37, 42, 47, 52, 57, 62, 67, 72, 77, 82, 88.5];
export const BANDS = [
  { name: '18-29', groups: [1, 2, 3], verdict: false },
  { name: '30-39', groups: [4, 5], verdict: true },
  { name: '40-49', groups: [6, 7], verdict: true },
  { name: '50-59', groups: [8, 9], verdict: true },
  { name: '60-69', groups: [10, 11], verdict: true },
  { name: '70+', groups: [12, 13, 14, 15], verdict: false }
];
const VERDICT_BANDS = BANDS.filter((b) => b.verdict);

/** Each set: the digest of its own checksum list, and the counts that the public pages give. */
export const FANTASIA = { name: 'Fantasia', sums: '2bb7ba43abd719ab0814061976b25117f878f2f19e0b56acf2faf6d04630165f', records: 40, signals: 40 };
export const AGING = {
  name: 'Autonomic Aging',
  sums: 'e28d7b0dec258039a7ffebebe91189c2e2f0b6197add0b97b63428ef48ba85ca',
  records: 1121,
  signals: 1120,
  bands: { '18-29': 697, '30-39': 148, '40-49': 100, '50-59': 68, '60-69': 43, '70+': 39 },
  noAge: 25
};

class Refusal extends Error {}
const refuse = (m) => {
  throw new Refusal(m);
};
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
/** The digest of a file, read in blocks, so a large signal file does not fill the memory. */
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

/* ── the two candidates ──────────────────────────────────────────────────────────────────────── */
/** `expectedRmssd` is private in each profile file. The tool takes its text, and refuses if it is not there once. */
export function formulaFrom(src, name) {
  const all = [...String(src).matchAll(/^ {2}function expectedRmssd\(age\) \{\n([\s\S]*?)\n {2}\}/gm)];
  if (all.length !== 1) refuse(`${name}: expected one expectedRmssd, found ${all.length}`);
  return new Function('age', all[0][1]);
}
export function loadOld(root = ROOT) {
  const [a, b] = ['ecgdex-profile.js', 'ppgdex-profile.js'].map((f) => formulaFrom(readFileSync(join(root, f), 'utf8'), f));
  return { a, b };
}
/** Loads the detector and both copies of the formula. A source that does not load is a refusal (gate 7). */
export function sources(realm = makeRealm, old = loadOld) {
  try {
    return { ctx: realm(), f: old() };
  } catch (e) {
    refuse('a source file does not load: ' + String((e && e.message) || e));
  }
}
/** The medians of women and of men, in ms, at the centre of each age group. */
export const VOSS = [
  [29.5, 38.4, 36.2],
  [39.5, 30.5, 28.7],
  [49.5, 23.7, 21.5],
  [59.5, 18.9, 17.5],
  [69.5, 16.9, 16.7]
];
export function tableRmssd(age) {
  if (!Number.isFinite(age) || age < VOSS[0][0] || age > VOSS[VOSS.length - 1][0]) return null;
  const lg = VOSS.map(([, w, m]) => (Math.log(w) + Math.log(m)) / 2);
  let i = 0;
  while (i < VOSS.length - 2 && age > VOSS[i + 1][0]) i++;
  const t = (age - VOSS[i][0]) / (VOSS[i + 1][0] - VOSS[i][0]);
  return Math.exp(lg[i] * (1 - t) + lg[i + 1] * t);
}

/* ── the reader ──────────────────────────────────────────────────────────────────────────────── */
/** One header. The unit of the gain is necessary here, because ECGDSP reads microvolts. */
export function header(text) {
  const L = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const h = (L[0] || '').split(/\s+/);
  const nsig = Number(h[1]);
  const fs = Number(String(h[2]).split('/')[0]);
  if (!Number.isInteger(nsig) || nsig < 1 || !(fs > 0) || L.length < nsig + 1) throw new Error('header-malformed');
  const signals = L.slice(1, nsig + 1).map((l) => {
    const f = l.split(/\s+/);
    const g = /^([+-]?[\d.]+(?:[eE][+-]?\d+)?)(?:\(([+-]?\d+)\))?(?:\/(\S+))?$/.exec(f[2] || '200');
    if (!g) throw new Error('gain-malformed');
    const uv = { mv: 1000, uv: 1, v: 1e6 }[(g[3] || 'mV').toLowerCase()];
    const adc = Number(f[4]);
    return { file: f[0], format: f[1], gain: Number(g[1]) || 200, zero: g[2] !== undefined ? Number(g[2]) : Number.isFinite(adc) ? adc : 0, uv, desc: f.slice(8).join(' ') };
  });
  return { fs, nsig, signals };
}
/** Lead II, else the first channel with ECG in its name, else -1. */
export function pickLead(signals) {
  const ii = signals.findIndex((s) => /^((ecg|lead)[\s_:-]*)*ii$/i.test(s.desc.trim()));
  return ii >= 0 ? ii : signals.findIndex((s) => /ecg/i.test(s.desc));
}
/** One channel in microvolts. An absent sample (the lowest code of the format) is NaN, never a number. */
export function readChannel(buf, nsig, ch, sig) {
  if (!(sig.uv > 0)) throw new Error('unit-not-a-voltage');
  const bad = sig.format === '16' ? -32768 : -2048;
  let n, raw;
  if (sig.format === '16') {
    n = Math.floor(buf.length / 2 / nsig);
    raw = (i) => buf.readInt16LE((i * nsig + ch) * 2);
  } else if (sig.format === '212') {
    n = Math.floor((Math.floor(buf.length / 3) * 2) / nsig);
    raw = (i) => {
      const j = i * nsig + ch;
      const o = (j >> 1) * 3;
      const v = j & 1 ? ((buf[o + 1] & 0xf0) << 4) | buf[o + 2] : ((buf[o + 1] & 0x0f) << 8) | buf[o];
      return v > 2047 ? v - 4096 : v;
    };
  } else throw new Error('format-not-read');
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = raw(i);
    x[i] = v === bad ? NaN : ((v - sig.zero) / sig.gain) * sig.uv;
  }
  return x;
}
/** The first `WIN_SEC` seconds after `WIN_START` with no absent sample, as a first index, or null. */
export function findWindow(x, fs) {
  const need = Math.round(WIN_SEC * fs);
  let start = Math.round(WIN_START * fs);
  for (let i = start; i < x.length; i++) {
    if (Number.isNaN(x[i])) start = i + 1;
    else if (i - start + 1 === need) return start;
  }
  return null;
}
/** The longest part with no absent sample, as [first, end). */
export function longestPart(x) {
  let best = [0, 0];
  let a = 0;
  for (let i = 0; i <= x.length; i++) {
    if (i < x.length && !Number.isNaN(x[i])) continue;
    if (i - a > best[1] - best[0]) best = [a, i];
    a = i + 1;
  }
  return best;
}
const medianOf = (v) => {
  if (!v.length) return null;
  const s = Float64Array.from(v).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clip16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));
/** The signal around its own median, as int16 microvolts at its own rate. */
export function toInt16(x) {
  const m = medianOf(x);
  return Int16Array.from(x, (v) => clip16(v - m));
}
/** A 50 Hz low-pass (Hamming, 0.2 s long, no delay), then linear steps to 130 Hz. */
export function toStrapRate(x, fs) {
  const half = Math.round(0.1 * fs);
  const h = new Float64Array(2 * half + 1);
  const fc = CUT_HZ / fs;
  let sum = 0;
  for (let i = 0; i < h.length; i++) {
    const k = i - half;
    h[i] = (k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k)) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (2 * half)));
    sum += h[i];
  }
  const n = x.length;
  const med = medianOf(x);
  const at = (j) => {
    let q = 0;
    for (let k = 0; k < h.length; k++) q += h[k] * (x[Math.min(n - 1, Math.max(0, j + k - half))] - med);
    return q / sum;
  };
  const m = Math.floor((n * FS_OUT) / fs);
  const out = new Int16Array(m);
  for (let i = 0; i < m; i++) {
    const p = (i * fs) / FS_OUT;
    const j = Math.floor(p);
    const f = p - j;
    out[i] = clip16(f > 0 ? at(j) * (1 - f) + at(Math.min(n - 1, j + 1)) * f : at(j));
  }
  return out;
}

/* ── one person ──────────────────────────────────────────────────────────────────────────────── */
export function analyze(ctx, int16, fs) {
  return ctx.ECGDSP.analyze({ int16, fs, gaps: [], t0Ms: 0, durSec: int16.length / fs }, () => {});
}
/** The reason that a result does not count, or null. An absent rate is an exclusion: `null <= 5` is true in JavaScript. */
export function unusable(r) {
  if (!Number.isFinite(r.rmssd) || !(r.rmssd > 0)) return 'no-rmssd';
  if (!Number.isFinite(r.correctionRate)) return 'correction-rate-absent';
  if (r.correctionRate > MAX_CORRECTION) return 'corrected-above-5-percent';
  if (!r.nn || !r.nnCorrected || r.nnCorrected.length !== r.nn.length) return 'no-interval-marks';
  let ms = 0;
  for (let i = 0; i < r.nn.length; i++) if (!r.nnCorrected[i] && Number.isFinite(r.nn[i])) ms += r.nn[i];
  return ms >= CLEAN_SEC * 1000 ? null : 'under-4-clean-minutes';
}
/** One recording → { rmssd | null, reason, start, fs }. With `extra`, the two descriptions as well. */
export function person(ctx, dir, id, { extra = false } = {}) {
  const none = (reason) => ({ id, rmssd: null, reason });
  let h, x;
  try {
    h = header(readFileSync(join(dir, id + '.hea'), 'utf8'));
    const ch = pickLead(h.signals);
    if (ch < 0) return none('no-ecg-channel');
    const sig = h.signals[ch];
    if (h.signals.some((s) => s.file !== sig.file)) return none('channels-in-two-files');
    const p = join(dir, sig.file);
    if (!existsSync(p)) return none('no-signal-file');
    x = readChannel(readFileSync(p), h.nsig, ch, sig);
  } catch (e) {
    return none(/^[a-z-]+$/.test(e.message) ? e.message : 'reader-error');
  }
  const start = findWindow(x, h.fs);
  if (start === null) return none('no-window-of-5-minutes');
  const w = x.subarray(start, start + Math.round(WIN_SEC * h.fs));
  const run = (sig, fs) => {
    try {
      const r = analyze(ctx, sig, fs);
      const why = unusable(r);
      return why ? { rmssd: null, reason: why } : { rmssd: r.rmssd, reason: null };
    } catch {
      return { rmssd: null, reason: 'ecgdsp-throw' };
    }
  };
  const out = { id, ...run(toStrapRate(w, h.fs), FS_OUT), start, fs: h.fs };
  if (extra && out.rmssd !== null) {
    out.native = run(toInt16(w), h.fs).rmssd;
    const [a, b] = longestPart(x);
    out.whole = run(toStrapRate(x.subarray(a, b), h.fs), FS_OUT).rmssd;
  }
  return out;
}

/* ── the sets ────────────────────────────────────────────────────────────────────────────────── */
/** Every file that the checksum list names, against the list, and the list against its stamped digest. */
export function checkSet(dir, spec) {
  const list = join(dir, 'SHA256SUMS.txt');
  if (!existsSync(list)) refuse(`${spec.name}: no SHA256SUMS.txt in the folder`);
  const text = readFileSync(list, 'utf8');
  if (sha256(text) !== spec.sums) refuse(`${spec.name}: the digest of the checksum list differs`);
  const names = [];
  for (const l of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(\S.*)$/.exec(l.trim());
    if (!m) {
      if (l.trim()) refuse(`${spec.name}: a line of the checksum list is not readable`);
      continue;
    }
    const p = join(dir, m[2]);
    if (!existsSync(p)) refuse(`${spec.name}: a listed file is absent`);
    if (fileSha(p) !== m[1]) refuse(`${spec.name}: the digest of a listed file differs`);
    names.push(m[2]);
  }
  const ids = names.filter((n) => /^[^/]+\.hea$/.test(n)).map((n) => n.slice(0, -4));
  const signals = names.filter((n) => /^[^/]+\.dat$/.test(n)).length;
  if (ids.length !== spec.records) refuse(`${spec.name}: ${ids.length} records, ${spec.records} expected`);
  if (signals !== spec.signals) refuse(`${spec.name}: ${signals} signal files, ${spec.signals} expected`);
  return ids.sort();
}
/** id → { group: 1 to 15 or null, sex: the code of the set or null }. */
export function ageTable(csv) {
  const cut = (l) => l.split(/[,;\t]/).map((c) => c.replace(/"/g, '').trim());
  const L = String(csv)
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const H = cut(L[0] || '').map((c) => c.toLowerCase());
  const [id, ag, sx] = [/^id$/, /^age/, /^sex$/].map((re) => H.findIndex((c) => re.test(c)));
  if (id < 0 || ag < 0) refuse('the age table has no id column or no age column');
  const out = new Map();
  for (const l of L.slice(1)) {
    const c = cut(l);
    const v = Number(c[ag]);
    const s = sx >= 0 && /^[01]$/.test(c[sx]) ? c[sx] : null;
    const key = String(Number(c[id]));
    if (out.has(key)) refuse('the age table names one person two times');
    out.set(key, { group: c[ag] !== '' && Number.isInteger(v) && v >= 1 && v <= 15 ? v : null, sex: s });
  }
  return out;
}
export const bandOf = (group) => BANDS.find((b) => b.groups.includes(group)) || null;

/** The count of each band over the persons with a signal file. A difference refuses before a signal opens. */
export function checkCounts(people, spec) {
  const got = Object.fromEntries(BANDS.map((b) => [b.name, people.filter((p) => b.groups.includes(p.group)).length]));
  for (const b of BANDS) if (got[b.name] !== spec.bands[b.name]) refuse(`${spec.name}: band ${b.name} has ${got[b.name]} persons, ${spec.bands[b.name]} expected`);
  const na = people.filter((p) => p.group === null).length;
  if (na !== spec.noAge) refuse(`${spec.name}: ${na} persons with no age, ${spec.noAge} expected`);
}

/* ── gate 2 ──────────────────────────────────────────────────────────────────────────────────── */
/** rMSSD from the beat marks in a window, over pairs of intervals between three normal beats in line. */
export function markRmssd(anns, fs, start) {
  const end = start + WIN_SEC * fs;
  const b = anns.filter((a) => BEAT_CODES.has(a.code) && a.sample >= start && a.sample < end);
  let s = 0;
  let n = 0;
  for (let i = 2; i < b.length; i++) {
    if (b[i].code !== 1 || b[i - 1].code !== 1 || b[i - 2].code !== 1) continue;
    const d = ((b[i].sample - 2 * b[i - 1].sample + b[i - 2].sample) / fs) * 1000;
    s += d * d;
    n++;
  }
  return n >= 100 ? Math.sqrt(s / n) : null;
}
export function gate2(ctx, dir, ids, need = GATE2_NEED) {
  let agree = 0;
  const reasons = {};
  const ratios = [];
  const count = (k) => {
    reasons[k] = (reasons[k] || 0) + 1; // absence-ok: a tally key with no entry has counted nothing
  };
  for (const id of ids) {
    const p = person(ctx, dir, id);
    if (p.rmssd === null) {
      count(p.reason);
      continue;
    }
    const ref = markRmssd(readAtr(readFileSync(join(dir, id + '.ecg'))), p.fs, p.start);
    if (ref === null) {
      count('under-100-marked-pairs');
      continue;
    }
    ratios.push(p.rmssd / ref);
    if (Math.abs(p.rmssd / ref - 1) <= GATE2_TOL) agree++;
    else count('outside-10-percent');
  }
  return { persons: ids.length, agree, need, pass: agree >= need, medianRatio: round3(medianOf(ratios)), notAgreed: reasons };
}

/* ── the lines ───────────────────────────────────────────────────────────────────────────────── */
export function percentile(sorted, q) {
  const p = (sorted.length - 1) * q;
  const i = Math.floor(p);
  return i + 1 < sorted.length ? sorted[i] + (sorted[i + 1] - sorted[i]) * (p - i) : sorted[i];
}
/**
 * PURE. rows: { group, rmssd | null }, one for each person with an age and a signal file.
 * The first condition that applies is the result: fail, UNDERPOWERED, pass, not decided.
 */
export function judge(rows, expected, { seed = SEED, draws = DRAWS } = {}) {
  const rnd = mulberry32(seed);
  const bands = [];
  const boots = [];
  for (const b of VERDICT_BANDS) {
    const all = rows.filter((r) => b.groups.includes(r.group));
    const x = all.filter((r) => Number.isFinite(r.rmssd) && r.rmssd > 0).map((r) => r.rmssd / expected(AGE_MID[r.group - 1]));
    const valid = x.length >= FLOOR_N && x.length >= FLOOR_SHARE * all.length;
    const boot = [];
    const buf = new Array(x.length);
    for (let d = 0; x.length && d < draws; d++) {
      for (let i = 0; i < x.length; i++) buf[i] = x[Math.floor(rnd() * x.length)];
      boot.push(medianOf(buf));
    }
    const s = [...boot].sort((p, q) => p - q);
    boots.push(boot);
    bands.push({ band: b.name, persons: all.length, usable: x.length, valid, median: medianOf(x), ci99: x.length ? [percentile(s, 0.005), percentile(s, 0.995)] : null });
  }
  const res = (result, reason, pooled = null) => ({ result, reason, bands, pooled });
  const out = bands.filter((b) => b.valid && (b.ci99[1] < LO || b.ci99[0] > HI));
  const thin = bands.filter((b) => !b.valid);
  let pooled = null;
  if (!thin.length) {
    const geo = (v) => Math.exp(v.reduce((a, q) => a + Math.log(q), 0) / v.length);
    const p = boots[0].map((_, d) => geo(boots.map((b) => b[d]))).sort((a, b) => a - b);
    pooled = { median: geo(bands.map((b) => b.median)), ci95: [percentile(p, 0.025), percentile(p, 0.975)] };
  }
  if (out.length) return res('fail', 'the interval is fully outside in: ' + out.map((b) => b.band).join(', '), pooled);
  if (thin.length) return res('underpowered', `minimum ${FLOOR_N} usable persons and ${FLOOR_SHARE * 100} %; ` + thin.map((b) => `${b.band} has ${b.usable} of ${b.persons}`).join(', '));
  const inside = bands.every((b) => b.median >= LO && b.median <= HI) && pooled.ci95[0] >= LO && pooled.ci95[1] <= HI;
  return inside ? res('pass', null, pooled) : res('not decided', 'no band is fully outside, and the pass condition does not hold', pooled);
}
/** What section 11 of the text proposes for each pair of results. */
export function proposal(old, table) {
  if (old === 'pass') return 'the formula stays, emerging, for short records awake';
  if (old === 'fail' && table === 'pass') return 'the table replaces the formula, emerging, for short records awake; no value outside 29.5 to 69.5 years';
  if (old === 'fail') return 'no expected value and no word such as "typical"';
  return 'no change of the grade';
}

const round3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
/** The figures with no line. Counts and medians only. */
export function describe(rows, old) {
  const ratio = (r, k = 'rmssd') => (Number.isFinite(r[k]) && r[k] > 0 ? r[k] / old(AGE_MID[r.group - 1]) : null);
  const med = (rs, k) => {
    const v = rs.map((r) => ratio(r, k)).filter((q) => q !== null);
    return { n: v.length, median: round3(medianOf(v)) };
  };
  return BANDS.map((b) => {
    const rs = rows.filter((r) => b.groups.includes(r.group));
    const why = {};
    for (const r of rs) if (r.rmssd === null) why[r.reason] = (why[r.reason] || 0) + 1; // absence-ok: a tally key with no entry has counted nothing
    return {
      band: b.name,
      old: med(rs),
      atOrBelowRed: rs.filter((r) => ratio(r) !== null && ratio(r) <= RED).length,
      sexCode0: med(rs.filter((r) => r.sex === '0')),
      sexCode1: med(rs.filter((r) => r.sex === '1')),
      nativeRate: med(rs, 'native'),
      wholeRecording: med(rs, 'whole'),
      excluded: why
    };
  });
}

/* ── the verdict ─────────────────────────────────────────────────────────────────────────────── */
const STATUS = { pass: 'PASS', fail: 'FAIL', underpowered: 'UNDERPOWERED', 'not decided': 'UNKNOWN' };
const PRE_FLOORS = 359; // persons in the four bands of the verdict: 148 + 100 + 68 + 43
/** The exact name that a PASS must carry in its result: verdict.js compares the two. */
const criterion = () => ({ name: 'bandsOutside', threshold: 0, unit: 'bands with the 99 % interval fully outside 0.85 to 1.15', direction: 'lte' });
/** The object is about `old`, the code that ships. The result of `table` is evidence beside it. */
export function verdictObject(rows, old, table, id = {}) {
  const inBands = rows.filter((r) => VERDICT_BANDS.some((b) => b.groups.includes(r.group)));
  const used = inBands.filter((r) => Number.isFinite(r.rmssd));
  const status = STATUS[old.result];
  const outside = old.bands.filter((b) => b.valid && b.ci99 && (b.ci99[1] < LO || b.ci99[0] > HI)).length;
  return makeVerdict({
    gate: 'starnout-expected-rmssd',
    status,
    population: { eligible: inBands.length, checked: used.length, excluded: inBands.length - used.length },
    criterion: criterion(),
    result: { bandsOutside: outside },
    evidence: [TOOL, PRE_PATH, `old: ${old.result}`, `table: ${table.result}`],
    reason: status === 'PASS' ? null : old.reason,
    tool: TOOL,
    ...id
  });
}
const notRun = (reason) =>
  makeVerdict({
    gate: 'starnout-expected-rmssd',
    status: 'NOT_RUN',
    population: { eligible: PRE_FLOORS, checked: 0, excluded: PRE_FLOORS },
    criterion: criterion(),
    result: null,
    evidence: [TOOL, PRE_PATH],
    reason,
    tool: TOOL
  });

/* ── the stamp and the run ───────────────────────────────────────────────────────────────────── */
/** Null when the stamped state holds, else the reason. `at` lets the self-test point at a made-up folder. */
export function stampReason({ root = ROOT, preSha = PRE_SHA256, code = CODE_SHA256, tool = fileURLToPath(import.meta.url), need = CODE_FILES } = {}) {
  if (!preSha || !code) return 'no stamp: the tool holds no stamped digest, so no set opens';
  for (const f of [PRE_PATH, NOTE_PATH].flatMap((q) => [q, q + '.digicert.tsr', q + '.sectigo.tsr'])) if (!existsSync(join(root, f))) return `no stamp: ${f} is absent`;
  if (sha256(readFileSync(join(root, PRE_PATH))) !== preSha) return 'the digest of the stamped text differs';
  if (!readFileSync(join(root, NOTE_PATH), 'utf8').includes(sha256(readFileSync(tool)))) return 'the stamped note does not name the digest of this tool';
  for (const f of need) if (!Object.hasOwn(code, f)) return `the stamp does not name the code file ${f}`;
  for (const [f, d] of Object.entries(code)) if (!existsSync(join(root, f)) || sha256(readFileSync(join(root, f))) !== d) return `the code under test differs: ${f}`;
  return null;
}
/** PURE. The two results, the proposal and the verdict from the rows. The run prints this and nothing else. */
export function conclude(rows, old, { draws = DRAWS, id = {} } = {}) {
  const results = { old: judge(rows, old, { draws }), table: judge(rows, tableRmssd, { draws }) };
  return { results, proposal: proposal(results.old.result, results.table.result), verdict: verdictObject(rows, results.old, results.table, id) };
}
/** The two sets in their order. The second set stays shut when gate 2 fails. `at.stage` names the place of a crash. */
export function study(ctx, old, dirs, { fantasia = FANTASIA, aging = AGING, need = GATE2_NEED, draws = DRAWS, id = {}, at = {} } = {}) {
  at.stage = 'the checks of Fantasia, no signal decoded';
  const fids = checkSet(dirs.fantasia, fantasia);
  at.stage = 'gate 2, Autonomic Aging still shut';
  const g = gate2(ctx, dirs.fantasia, fids, need);
  if (!g.pass) return { gate2: g, reason: `gate 2 failed: ${g.agree} of ${g.persons} agree, ${need} necessary` };
  at.stage = 'the checks of Autonomic Aging, no signal of it decoded';
  const ids = checkSet(dirs.aging, aging);
  const ages = ageTable(readFileSync(join(dirs.aging, 'subject-info.csv'), 'utf8'));
  const people = ids.map((id) => ({ id, ...(ages.get(String(Number(id))) || refuse('a record has no line in the age table')) })).filter((p) => existsSync(join(dirs.aging, p.id + '.dat')));
  checkCounts(people, aging);
  at.stage = 'the signals of Autonomic Aging, a read';
  const rows = people.filter((p) => p.group !== null).map((p) => ({ ...p, ...person(ctx, dirs.aging, p.id, { extra: true }) }));
  return { gate2: g, rows, ...conclude(rows, old, { draws, id }), noAge: people.length - rows.length, noSignalFile: ids.length - people.length, description: describe(rows, old) };
}
const show = (j) => ({
  result: j.result,
  reason: j.reason,
  pooled: j.pooled && { median: round3(j.pooled.median), ci95: j.pooled.ci95.map(round3) },
  bands: j.bands.map((b) => ({ ...b, median: round3(b.median), ci99: b.ci99 && b.ci99.map(round3) }))
});
/** The printed object of a run. A refusal and a crash each give NOT_RUN with the stage, so no run ends with no verdict. */
export function report(work, at = {}) {
  try {
    const s = work(at);
    if (!s.results) return { gate2: s.gate2, verdict: notRun(s.reason) };
    return {
      gate2: s.gate2,
      old: show(s.results.old),
      table: show(s.results.table),
      proposal: s.proposal,
      noAge: s.noAge,
      noSignalFile: s.noSignalFile,
      description: s.description,
      verdict: s.verdict
    };
  } catch (e) {
    const stage = at.stage || 'before the sets';
    if (e instanceof Refusal) return { verdict: notRun(`refused at ${stage}: ${e.message}`) };
    /* The message of a crash can hold a path with an id, so only the name and the place in the code go out. */
    const place = /([\w.-]+\.m?js:\d+)/.exec(String((e && e.stack) || ''));
    return { verdict: notRun(`crash at ${stage}: ${(e && (e.code || e.name)) || 'unknown error'} in ${place ? place[1] : 'an unknown place'}`) };
  }
}
function runReal(dirs, json) {
  const out = report((at) => {
    if (selftest(() => {})) refuse('a leg of the self-test is red');
    const why = stampReason();
    if (why) refuse(why);
    const { ctx, f } = sources();
    return study(ctx, f.a, dirs, { at });
  });
  const { verdict } = out;
  if (!json) console.log(`${TOOL}: ${verdict.status}${verdict.reason ? ' · ' + verdict.reason : ''}`);
  console.log(JSON.stringify(out, null, 2));
  return exitFor(verdict.status, { couldNotLook: verdict.status === 'NOT_RUN' });
}

/* ── made-up input ───────────────────────────────────────────────────────────────────────────── */
function gauss(rnd) {
  return Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
}
/** An ECG in microvolts with beats at known times. `beats` are in seconds. */
export function madeUpEcg({ fs, sec, rmssd, noise = 10, seed = 1, sign = 1 }) {
  const rnd = mulberry32(seed);
  const beats = [];
  for (let t = 0.7; t < sec - 0.7; t += 0.95 + 0.03 * Math.sin(2 * Math.PI * 0.05 * t) + (rmssd / 1000 / Math.SQRT2) * gauss(rnd)) beats.push(t);
  const x = new Float64Array(Math.round(sec * fs));
  const waves = [
    [-0.16, 110, 0.02],
    [-0.025, -90, 0.008],
    [0, 1100, 0.01],
    [0.028, -220, 0.01],
    [0.28, 280, 0.045]
  ];
  for (const b of beats)
    for (const [o, a, w] of waves)
      for (let i = Math.max(0, Math.ceil((b + o - 5 * w) * fs)); i <= Math.min(x.length - 1, (b + o + 5 * w) * fs); i++) x[i] += a * Math.exp(-0.5 * ((i / fs - b - o) / w) ** 2);
  for (let i = 0; i < x.length; i++) x[i] = sign * (x[i] + noise * gauss(rnd) + 100 * Math.sin((2 * Math.PI * 0.25 * i) / fs));
  return { x, beats };
}
/** The rMSSD of beat times in seconds, inside a window. The window of the text by default. */
export function trueRmssd(beats, a = WIN_START, b = WIN_START + WIN_SEC) {
  const t = beats.filter((v) => v >= a && v < b);
  let s = 0;
  for (let i = 2; i < t.length; i++) s += (t[i] - 2 * t[i - 1] + t[i - 2]) ** 2;
  return 1000 * Math.sqrt(s / (t.length - 2));
}
function writeRecord(dir, id, x, fs, { desc = 'ECG II', beats = null, dat = true, hole = null } = {}) {
  const n = x.length;
  const buf = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const gone = hole && i >= hole[0] && i < hole[1];
    buf.writeInt16LE(0, i * 4);
    buf.writeInt16LE(gone ? -32768 : clip16(x[i]), i * 4 + 2);
  }
  if (dat) writeFileSync(join(dir, id + '.dat'), buf);
  writeFileSync(join(dir, id + '.hea'), `${id} 2 ${fs} ${n}\n${id}.dat 16 1000/mV 16 0 0 0 0 NIBP\n${id}.dat 16 1000/mV 16 0 0 0 0 ${desc}\n`);
  if (beats) {
    const w = Buffer.alloc(beats.length * 2 + 2);
    let last = 0;
    beats.forEach((b, i) => {
      const at = Math.round(b * fs);
      w.writeUInt16LE((1 << 10) | (at - last), i * 2);
      last = at;
    });
    writeFileSync(join(dir, id + '.ecg'), w);
  }
}
/** Writes the checksum list and gives its digest. */
function seal(dir, names) {
  const text = names.map((n) => `${fileSha(join(dir, n))}  ${n}\n`).join('');
  writeFileSync(join(dir, 'SHA256SUMS.txt'), text);
  return sha256(text);
}
/** Made-up persons: `k` times the expected value of `f`, with a spread of the logarithm. */
export function madeUpRows(f, k, sizes, { spread = 0.1, seed = 7, lost = {} } = {}) {
  const rnd = mulberry32(seed);
  const rows = [];
  VERDICT_BANDS.forEach((b, i) => {
    for (let q = 0; q < sizes[i]; q++) {
      const group = b.groups[q % 2];
      const gone = q < (lost[b.name] || 0); // absence-ok: a band with no named loss loses nobody
      rows.push({ group, sex: String(q % 2), rmssd: gone ? null : (Array.isArray(k) ? k[i] : k) * f(AGE_MID[group - 1]) * Math.exp(spread * gauss(rnd)), reason: gone ? 'made-up' : null });
    }
  });
  return rows;
}
const SIZES = [148, 100, 68, 43];

export function verdictSample() {
  const old = sources().f.a;
  const rows = madeUpRows(old, 1, SIZES);
  return verdictObject(rows, judge(rows, old), judge(rows, tableRmssd), { commit: null, commitReason: '--verdict-sample: made-up persons, no code identity claimed', at: '2026-12-26T00:00:00Z' });
}

/* ── the self-test ───────────────────────────────────────────────────────────────────────────── */
export function selftest(say = console.log) {
  let bad = 0;
  let n = 0;
  const ok = (name, cond, got) => {
    n++;
    if (!cond) bad++;
    say(`${cond ? '✓' : '✗'} ${name}${cond || got === undefined ? '' : ' · got ' + JSON.stringify(got)}`);
  };
  const refused = (fn) => {
    try {
      fn();
    } catch (e) {
      if (e instanceof Refusal) return e.message;
      throw e;
    }
    return null;
  };
  const { ctx, f } = sources();
  const old = f.a;

  /* gate 1 */
  let worst = 0;
  let k = 0;
  for (const rm of [8, 12, 17, 25, 40, 60])
    for (const noise of [10, 60])
      for (const sign of [1, -1]) {
        const e = madeUpEcg({ fs: 1000, sec: WIN_SEC, rmssd: rm, noise, seed: 100 + k++, sign });
        const r = analyze(ctx, toStrapRate(e.x, 1000), FS_OUT);
        worst = Math.max(worst, unusable(r) ? Infinity : Math.abs(r.rmssd - trueRmssd(e.beats, 0, WIN_SEC)));
      }
  ok('gate 1: 24 made-up signals at 1000 Hz come back within 1 ms of the true rMSSD at 130 Hz', worst <= 1, worst);

  /* gate 3 */
  ok('gate 3: persons at the expected value pass', judge(madeUpRows(old, 1, SIZES), old).result === 'pass');
  ok('gate 3: persons at 0.60 of it fail', judge(madeUpRows(old, 0.6, SIZES), old).result === 'fail');
  ok('gate 3: 32 usable of 43 in the band 60-69 is underpowered', judge(madeUpRows(old, 1, SIZES, { lost: { '60-69': 11 } }), old).result === 'underpowered');
  ok('gate 3: 33 usable of 43 in the band 60-69 passes', judge(madeUpRows(old, 1, SIZES, { lost: { '60-69': 10 } }), old).result === 'pass');
  ok('gate 3: a fail in one valid band comes before an underpowered band', judge(madeUpRows(old, [0.6, 1, 1, 1], SIZES, { lost: { '60-69': 20 } }), old).result === 'fail');
  ok('gate 3: an underpowered band cannot fail', judge(madeUpRows(old, [1, 1, 1, 0.6], SIZES, { lost: { '60-69': 20 } }), old).result === 'underpowered');
  const one = judge(madeUpRows(old, [1, 1, 1, 0.82], SIZES), old);
  ok('gate 3: three good bands do not carry a band 60-69 at 0.82 to a pass', one.result !== 'pass' && one.bands[3].median < LO, one.result);
  ok('gate 3: a band with its median outside and its interval partly inside is not decided', one.result === 'not decided' && one.bands[3].ci99[1] >= LO, one);
  const high = judge(madeUpRows(old, [1, 1, 1, 1.17], SIZES), old);
  ok('gate 3: a band median above 1.15 is no pass', high.result === 'not decided' && high.bands[3].median > HI && high.bands[3].ci99[0] <= HI && high.pooled.ci95[1] <= HI, high);
  ok('gate 3: persons at 1.50 of the expected value fail', judge(madeUpRows(old, 1.5, SIZES), old).result === 'fail');
  /* Each band is moved so that its own median is 2 % above the lower limit. */
  const at = judge(madeUpRows(old, 1, SIZES, { spread: 0.3 }), old).bands.map((b) => (1.02 * LO) / b.median);
  const wide = judge(madeUpRows(old, at, SIZES, { spread: 0.3 }), old);
  ok(
    'gate 3: medians inside with a pooled interval that goes outside are no pass',
    wide.bands.every((b) => b.median >= LO && b.median <= HI) && wide.pooled.ci95[0] < LO && wide.result === 'not decided',
    wide
  );
  const top = judge(madeUpRows(old, 1, SIZES, { spread: 0.3 }), old).bands.map((b) => (0.98 * HI) / b.median);
  const wideTop = judge(madeUpRows(old, top, SIZES, { spread: 0.3 }), old);
  ok(
    'gate 3: medians inside with a pooled interval above 1.15 are no pass',
    wideTop.bands.every((b) => b.median >= LO && b.median <= HI) && wideTop.pooled.ci95[1] > HI && wideTop.pooled.ci95[0] >= LO && wideTop.result === 'not decided',
    wideTop
  );
  const four = judge(madeUpRows(old, [0.9, 1, 1.1, 1.14], SIZES, { spread: 0 }), old).pooled.median;
  ok('gate 3: the pooled median is the geometric mean of the four bands', Math.abs(four - (0.9 * 1.1 * 1.14) ** 0.25) < 1e-9, four);
  ok('ages: the 15 groups have their 15 middles', AGE_MID.join(' ') === '18.5 22 27 32 37 42 47 52 57 62 67 72 77 82 88.5');
  const redRows = [0.69, 0.7, 0.71].map((k) => ({ group: 4, sex: '0', rmssd: k * old(32), reason: null }));
  ok('describe: the count of the red line takes 0.70 and not 0.71', describe(redRows, old)[1].atOrBelowRed === 2, describe(redRows, old)[1]);

  /* The median of n normal values has a standard error of 1.2533 sd / sqrt(n). */
  const ci = judge(madeUpRows(old, 1, [2000, 2000, 2000, 2000]), old);
  const half = (c) => Math.log(c[1] / c[0]) / 2;
  const se = (1.2533 * 0.1) / Math.sqrt(2000);
  ok(
    'interval: a band has the width of 99 %, and the pooled median that of 95 %',
    Math.abs(half(ci.bands[0].ci99) / (2.576 * se) - 1) < 0.15 && Math.abs(half(ci.pooled.ci95) / ((1.96 * se) / 2) - 1) < 0.15,
    [half(ci.bands[0].ci99) / se, (2 * half(ci.pooled.ci95)) / se]
  );
  const good = { rmssd: 30, correctionRate: 1, nn: new Array(300).fill(900), nnCorrected: new Array(300).fill(0) };
  ok('usable: a clean result has no reason', unusable(good) === null);
  ok('usable: a null correction rate is an exclusion', unusable({ ...good, correctionRate: null }) === 'correction-rate-absent');
  ok('usable: 5 is inside, and 5.01 is outside', unusable({ ...good, correctionRate: 5 }) === null && unusable({ ...good, correctionRate: 5.01 }) === 'corrected-above-5-percent');
  ok('usable: under 240 s without a correction is an exclusion', unusable({ ...good, nnCorrected: good.nn.map((_, i) => (i < 40 ? 1 : 0)) }) === 'under-4-clean-minutes');
  ok('usable: a null rMSSD is an exclusion', unusable({ ...good, rmssd: null }) === 'no-rmssd');
  const again = [1, 2].map(() => JSON.stringify(judge(madeUpRows(old, 0.9, SIZES), old)));
  const other = JSON.stringify(judge(madeUpRows(old, 0.9, SIZES), old, { seed: SEED + 1 }));
  ok('the same seed gives the same result, and a different seed does not', again[0] === again[1] && again[0] !== other);

  /* gates 4 and 5 */
  const five = VOSS.map(([a]) => Math.round(tableRmssd(a) * 10) / 10);
  ok('gate 4: the table gives its five values', five.join() === '37.3,29.6,22.6,18.2,16.8', five);
  ok('gate 4: the table has no value at 29 or 70', tableRmssd(29) === null && tableRmssd(70) === null);
  ok('gate 4: 34.5 years gives the geometric mean of the two neighbors', Math.abs(tableRmssd(34.5) - Math.sqrt(tableRmssd(29.5) * tableRmssd(39.5))) < 1e-9);
  let same = true;
  for (let a = 18; a <= 92; a += 0.5) same = same && f.a(a) === f.b(a) && Number.isFinite(f.a(a));
  ok('gate 5: the two copies of the formula agree from 18 to 92', same);
  ok('gate 5: the formula gives 47 at age 32 and 25 at age 67', old(32) === 47 && old(67) === 25, [old(32), old(67)]);
  ok('gate 5: a source with no formula refuses', refused(() => formulaFrom('x', 'made-up')) !== null);

  /* the reader */
  const h = header('1 2 1000 9\n1.dat 16 200(5)/mV 16 0 0 0 0 ECG I\n1.dat 16 100/uV 16 3 0 0 0 ECG II\n');
  ok('header: the zero in parentheses wins, else the ADC zero', h.signals[0].zero === 5 && h.signals[1].zero === 3 && h.signals[0].uv === 1000 && h.signals[1].uv === 1);
  const lead = (...d) => pickLead(d.map((desc) => ({ desc })));
  ok('lead: II wins in each order, and III is not II', lead('ECG I', 'ECG II') === 1 && lead('lead II', 'ECG') === 0 && lead('ECG III', 'ECG_II') === 1);
  ok('lead: else the first channel with ECG, else none', lead('RESP', 'ECG') === 1 && lead('RESP', 'NIBP') === -1);
  const b16 = Buffer.alloc(8);
  [7, 100, 7, -32768].forEach((v, i) => b16.writeInt16LE(v, i * 2));
  const c16 = readChannel(b16, 2, 1, { format: '16', gain: 1000, zero: 0, uv: 1000 });
  ok('reader: an absent sample is NaN, and 1 unit of 1000/mV is 1 uV', c16[0] === 100 && Number.isNaN(c16[1]));
  const c212 = readChannel(Buffer.from([0x01, 0xf0, 0xfe]), 2, 1, { format: '212', gain: 1, zero: 0, uv: 1 });
  ok('reader: format 212 gives the second channel with its sign', c212[0] === -2, c212[0]);
  const long = new Float64Array(700);
  ok('window: it starts at minute 2', findWindow(long, 1) === 120);
  long[200] = NaN;
  ok('window: after an absent sample it starts at the next one', findWindow(long, 1) === 201);
  long[450] = NaN;
  ok('window: no such part gives none', findWindow(long, 1) === null);
  ok('window: 420 s is enough and 419 s is not', findWindow(new Float64Array(420), 1) === 120 && findWindow(new Float64Array(419), 1) === null);

  /* the marks: intervals of 1000 and 1040 ms in turn give an rMSSD of 40 ms. The beat 50 is early. */
  const marks = [];
  for (let i = 0, t = 0; i < 280; i++, t += i % 2 ? 1000 : 1040) marks.push({ sample: i === 50 ? t - 400 : t, code: i === 50 ? 5 : 1 });
  const shift = marks.map((m) => ({ ...m, sample: m.sample + WIN_START * 1000 }));
  ok('marks: a beat that is not normal takes its pairs away, and the rest give 40 ms', Math.abs(markRmssd(shift, 1000, WIN_START * 1000) - 40) < 1e-9, markRmssd(shift, 1000, WIN_START * 1000));
  ok('marks: 100 pairs give a value and 99 do not', markRmssd(shift.slice(60, 162), 1000, WIN_START * 1000) !== null && markRmssd(shift.slice(60, 161), 1000, WIN_START * 1000) === null);

  const broken = () => {
    throw new Error('module not found: made-up.js');
  };
  ok('gate 7: a detector that does not load refuses and names the file', /does not load: .*made-up\.js/.test(refused(() => sources(broken, loadOld)) || ''));
  ok(
    'gate 7: a formula file that is absent refuses',
    /does not load/.test(
      refused(() =>
        sources(
          () => ctx,
          () => loadOld(join(ROOT, 'no-such-folder'))
        )
      ) || ''
    )
  );

  /* the two sets, end to end */
  const tmp = mkdtempSync(join(tmpdir(), 'starnout-'));
  try {
    const fa = join(tmp, 'fantasia');
    const ag = join(tmp, 'aging');
    mkdirSync(fa);
    mkdirSync(ag);
    const names = [];
    for (let i = 0; i < 4; i++) {
      const e = madeUpEcg({ fs: 250, sec: 450, rmssd: 20 + 10 * i, seed: 40 + i });
      writeRecord(fa, 'f' + i, e.x, 250, { desc: 'ECG', beats: e.beats });
      names.push(`f${i}.hea`, `f${i}.dat`, `f${i}.ecg`);
    }
    const fs1 = { name: 'made-up Fantasia', sums: seal(fa, names), records: 4, signals: 4 };
    const g = gate2(ctx, fa, checkSet(fa, fs1), 4);
    ok('gate 2: made-up beat marks agree for each person', g.pass && g.agree === 4, g);
    writeRecord(fa, 'f0', madeUpEcg({ fs: 250, sec: 450, rmssd: 60, seed: 90 }).x, 250, { desc: 'ECG' });
    const fs2 = { ...fs1, sums: seal(fa, names) };
    const g2 = gate2(ctx, fa, checkSet(fa, fs2), 4);
    ok('gate 2: marks of other beats do not agree', !g2.pass && g2.agree === 3 && g2.notAgreed['outside-10-percent'] === 1, g2);

    /* f1 gets marks of a larger rMSSD than its signal, so its value is too low. */
    const low = madeUpEcg({ fs: 250, sec: 450, rmssd: 20, seed: 91 });
    writeRecord(fa, 'f1', low.x, 250, { desc: 'ECG', beats: madeUpEcg({ fs: 250, sec: 450, rmssd: 60, seed: 92 }).beats });
    const g3 = gate2(ctx, fa, checkSet(fa, { ...fs1, sums: seal(fa, names) }), 4);
    ok('gate 2: a value that is too low does not agree', g3.agree === 2 && g3.notAgreed['outside-10-percent'] === 2, g3);
    /* The marks of f2 and f3 jump by 250 ms before the window and after it. Inside it they stay correct. */
    const jump = (beats, out) => beats.map((t, i) => (out(t) && i % 2 ? t + 0.25 : t));
    for (const [name, seed, out] of [
      ['f2', 42, (t) => t < WIN_START - 1],
      ['f3', 43, (t) => t > WIN_START + WIN_SEC + 1]
    ]) {
      const e = madeUpEcg({ fs: 250, sec: 450, rmssd: seed === 42 ? 40 : 50, seed });
      writeRecord(fa, name, e.x, 250, { desc: 'ECG', beats: jump(e.beats, out) });
    }
    const g4 = gate2(ctx, fa, checkSet(fa, { ...fs1, sums: seal(fa, names) }), 4);
    ok('gate 2: marks before the window and after it do not count', g4.agree === 2, g4);
    fs2.sums = seal(fa, names);

    writeFileSync(join(fa, 'two.hea'), 'two 2 250 112500\nf2.dat 16 1000/mV 16 0 0 0 0 ECG\nf3.dat 16 1000/mV 16 0 0 0 0 NIBP\n');
    ok('person: channels in two files are an exclusion with its reason', person(ctx, fa, 'two').reason === 'channels-in-two-files', person(ctx, fa, 'two'));

    const groups = [4, 6, 8, 10, 'NaN', 4];
    const an = ['subject-info.csv'];
    groups.forEach((_, i) => {
      const id = String(i + 1).padStart(4, '0');
      const e = madeUpEcg({ fs: 500, sec: 450, rmssd: 30, seed: 60 + i });
      writeRecord(ag, id, e.x, 500, { dat: i !== 5, hole: i === 1 ? [100 * 500, 140 * 500] : i === 2 ? [300 * 500, 301 * 500] : null });
      an.push(id + '.hea', ...(i !== 5 ? [id + '.dat'] : []));
    });
    writeFileSync(join(ag, 'subject-info.csv'), 'ID,Age_group,Sex,BMI,Length,Device\n' + groups.map((v, i) => `${i + 1},${v},${i % 2},22,450,1`).join('\n') + '\n');
    const as = { name: 'made-up Aging', sums: seal(ag, an), records: 6, signals: 5, bands: { '18-29': 0, '30-39': 1, '40-49': 1, '50-59': 1, '60-69': 1, '70+': 0 }, noAge: 1 };
    const dirs = { fantasia: fa, aging: ag };
    const s = study(ctx, old, dirs, { fantasia: fs2, aging: as, need: 2, draws: 50, id: { commit: null, commitReason: 'self-test' } });
    const by = Object.fromEntries((s.rows || []).map((r) => [r.id, r]));
    ok('study: each result comes out, and four persons in four bands are underpowered', s.results && s.results.old.result === 'underpowered' && s.results.table.result === 'underpowered');
    ok('study: the two results are those of `conclude` on its rows', JSON.stringify(conclude(s.rows, old, { draws: 50 }).results) === JSON.stringify(s.results));
    ok('study: one person has no age, and one has no signal file', s.noAge === 1 && s.noSignalFile === 1);
    ok('study: a hole at minute 2 moves the window behind it', by['0002'] && by['0002'].start === 140 * 500 && by['0002'].rmssd > 0);
    ok('study: a hole in the only window is an exclusion with its reason', by['0003'] && by['0003'].rmssd === null && by['0003'].reason === 'no-window-of-5-minutes');
    ok('study: the native rate and the whole recording have a value', by['0001'].native > 0 && by['0001'].whole > 0);
    const printed = report(() => s);
    ok(
      'study: the printed object holds no id of a person',
      !/"[1-6]"|"[^"]*000[1-6][^"]*"/.test(JSON.stringify({ ...printed, verdict: null })) && printed.old && printed.table && printed.description,
      printed
    );
    const v = verdictObject(s.rows, s.results.old, s.results.table, { commit: null, commitReason: 'self-test' });
    ok('verdict: 3 of 4 persons are checked, and the status is UNDERPOWERED', v.status === 'UNDERPOWERED' && v.population.checked === 3 && v.population.eligible === 4);
    /* A folder that does not exist stands for the second set, so an attempt to open it is a refusal. */
    ok(
      'study: a failed gate 2 leaves the second set shut',
      refused(() => study(ctx, old, { fantasia: fa, aging: join(tmp, 'none') }, { fantasia: fs2, aging: as, need: 4 })) === null &&
        refused(() => study(ctx, old, { fantasia: fa, aging: join(tmp, 'none') }, { fantasia: fs2, aging: as, need: 2 })) !== null
    );

    /* The stage tells if a crash comes before the first signal of the second set or after it. */
    const stageOf = (over, spec = as) => {
      const q = {};
      refused(() => study(ctx, old, dirs, { fantasia: fs2, aging: spec, need: 2, draws: 50, id: { commit: null, commitReason: 'self-test' }, at: q, ...over }));
      return q.stage || 'none';
    };
    ok(
      'study: the stage names the last place that the run reached',
      stageOf({ fantasia: { ...fs2, records: 9 } }).startsWith('the checks of Fantasia') &&
        stageOf({ need: 4 }).startsWith('gate 2') &&
        stageOf({}, { ...as, noAge: 0 }).startsWith('the checks of Autonomic Aging') &&
        stageOf({}).startsWith('the signals of Autonomic Aging')
    );

    /* gate 6 */
    ok('gate 6: a wrong digest of the list refuses', /checksum list differs/.test(refused(() => checkSet(ag, { ...as, sums: fs1.sums }))));
    ok('gate 6: a wrong count of records refuses', /records/.test(refused(() => checkSet(ag, { ...as, records: 7 }))));
    ok('gate 6: a wrong count of signal files refuses', /signal files/.test(refused(() => checkSet(ag, { ...as, signals: 6 }))));
    ok(
      'gate 6: a wrong count of a band refuses before a signal opens',
      /band 60-69/.test(refused(() => study(ctx, old, dirs, { fantasia: fs2, aging: { ...as, bands: { ...as.bands, '60-69': 2 } }, need: 2 })))
    );
    ok('gate 6: a wrong count of persons with no age refuses', /no age/.test(refused(() => study(ctx, old, dirs, { fantasia: fs2, aging: { ...as, noAge: 0 }, need: 2 }))));
    const dat = readFileSync(join(ag, '0001.dat'));
    dat[999] ^= 1;
    writeFileSync(join(ag, '0001.dat'), dat);
    ok('gate 6: one changed bit in a signal file refuses', /listed file differs/.test(refused(() => checkSet(ag, as))));
    rmSync(join(ag, '0001.dat'));
    ok('gate 6: an absent file refuses', /listed file is absent/.test(refused(() => checkSet(ag, as))));

    /* the stamp */
    const st = join(tmp, 'stamp');
    mkdirSync(join(st, 'pre-statements'), { recursive: true });
    const me = fileURLToPath(import.meta.url);
    writeFileSync(join(st, 'code.js'), 'x');
    writeFileSync(join(st, PRE_PATH), 'text');
    writeFileSync(join(st, NOTE_PATH), sha256(readFileSync(me)));
    const at = { root: st, preSha: sha256('text'), code: { 'code.js': sha256('x') }, need: ['code.js'] };
    ok('stamp: no stamped digest refuses', /holds no stamped digest/.test(stampReason({ ...at, preSha: null })));
    ok('stamp: an absent stamp file refuses', /absent/.test(stampReason(at)));
    for (const q of [PRE_PATH, NOTE_PATH]) for (const e of ['.digicert.tsr', '.sectigo.tsr']) writeFileSync(join(st, q + e), 'x');
    ok('stamp: the full state gives no reason', stampReason(at) === null, stampReason(at));
    ok(
      'stamp: an empty code list refuses, and the real list has eight files',
      /does not name the code file code\.js/.test(stampReason({ ...at, code: {} })) && CODE_FILES.length === 8 && CODE_FILES.every((f) => existsSync(join(ROOT, f)))
    );
    ok('stamp: a changed text refuses', /stamped text differs/.test(stampReason({ ...at, preSha: sha256('other') })));
    ok('stamp: changed code refuses', /code under test differs/.test(stampReason({ ...at, code: { 'code.js': sha256('y') } })));
    writeFileSync(join(st, NOTE_PATH), 'other');
    ok('stamp: a changed tool refuses', /does not name the digest/.test(stampReason(at)));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  /* Persons at the table value pass the table and fail the formula, and the other way. */
  const exact = (f) => VERDICT_BANDS.flatMap((b, i) => Array.from({ length: SIZES[i] }, (_, q) => ({ group: b.groups[q % 2], sex: '0', rmssd: f(AGE_MID[b.groups[q % 2] - 1]), reason: null })));
  const id0 = { commit: null, commitReason: 'self-test' };
  const byTable = conclude(exact(tableRmssd), old, { draws: 50, id: id0 });
  const byOld = conclude(exact(old), old, { draws: 50, id: id0 });
  ok('conclude: persons at the table value fail the formula and pass the table', byTable.results.old.result === 'fail' && byTable.results.table.result === 'pass', byTable.results);
  ok('conclude: persons at the formula value pass the formula and fail the table', byOld.results.old.result === 'pass' && byOld.results.table.result === 'fail', byOld.results);
  ok('conclude: the verdict is about the formula', byTable.verdict.status === 'FAIL' && byOld.verdict.status === 'PASS');
  ok('conclude: the proposal takes the formula first', byTable.proposal.startsWith('the table replaces') && byOld.proposal.startsWith('the formula stays'), [byTable.proposal, byOld.proposal]);

  /* The printed object. Each figure has a different value, so a figure under a wrong name goes red. */
  const made = { gate2: { agree: 37 }, rows: [], ...byTable, noAge: 25, noSignalFile: 1, description: ['made-up'] };
  const out = report(() => made);
  ok(
    'report: each figure stands under its own name, and none is absent',
    Object.keys(out).join(' ') === 'gate2 old table proposal noAge noSignalFile description verdict' &&
      out.gate2.agree === 37 &&
      out.old.result === 'fail' &&
      out.old.pooled.median === round3(byTable.results.old.pooled.median) &&
      out.table.result === 'pass' &&
      out.table.pooled.median === 1 &&
      out.old.pooled.median !== 1 &&
      out.proposal === byTable.proposal &&
      out.noAge === 25 &&
      out.noSignalFile === 1 &&
      out.description[0] === 'made-up' &&
      out.verdict === byTable.verdict,
    out
  );
  const shut = report(() => ({ gate2: { agree: 35 }, reason: 'gate 2 failed: made-up' }));
  ok(
    'report: a failed gate 2 prints its counts and the reason, and no figure of the second set',
    Object.keys(shut).join(' ') === 'gate2 verdict' && shut.gate2.agree === 35 && shut.verdict.status === 'NOT_RUN' && shut.verdict.reason === 'gate 2 failed: made-up',
    shut
  );
  ok(
    'stamp: the list names these eight code files',
    [...CODE_FILES].sort().join(' ') === 'clock.js ecgdex-dsp.js ecgdex-profile.js kernel-constants.js ppgdex-profile.js tools/build-core.js tools/ecg-physionet-differential.mjs tools/prist-score.mjs'
  );

  /* a crash and a refusal */
  const boom = report((q) => {
    q.stage = 'a made-up stage';
    throw new TypeError('cannot open /sets/0003.dat');
  });
  ok(
    'run: a crash gives NOT_RUN with its stage, its place and no path of a person',
    boom.verdict.status === 'NOT_RUN' && /^crash at a made-up stage: TypeError in [\w-]+\.mjs:\d+$/.test(boom.verdict.reason),
    boom.verdict.reason
  );
  ok('run: a refusal gives NOT_RUN with its reason', /^refused at before the sets: made-up$/.test(report(() => refuse('made-up')).verdict.reason));
  ok('run: NOT_RUN stops with exit 2', exitFor('NOT_RUN', { couldNotLook: true }) === 2);
  ok(
    'proposal: the four rows of the text',
    proposal('pass', 'fail').startsWith('the formula stays') &&
      proposal('fail', 'pass').startsWith('the table replaces') &&
      proposal('fail', 'not decided').startsWith('no expected') &&
      proposal('underpowered', 'pass').startsWith('no change')
  );
  ok('verdict: the sample is a PASS with 359 persons', verdictSample().status === 'PASS' && verdictSample().population.checked === PRE_FLOORS);
  say(`${n - bad} of ${n} legs pass`);
  return bad ? 1 : 0;
}

/** A refusal outside a run also stops with exit 2. */
function guarded(argv) {
  try {
    return main(argv);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error('starnout: ' + e.message);
    return 2;
  }
}
function main(argv) {
  const chk = checkArgv(argv, { valued: ['--fantasia', '--aging'], boolean: ['--selftest', '--verdict-sample', '--run', '--json'] });
  if (!chk.ok) {
    console.error(TOOL + ': ' + chk.reason);
    return 2;
  }
  const val = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  if (argv.includes('--run') && val('--fantasia') && val('--aging')) return runReal({ fantasia: val('--fantasia'), aging: val('--aging') }, argv.includes('--json'));
  console.error(TOOL + ': name one of --selftest, --verdict-sample, or --run with --fantasia and --aging');
  return 2;
}

if (isCliEntry(import.meta.url)) process.exit(guarded(process.argv.slice(2)));
