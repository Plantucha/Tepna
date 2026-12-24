#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * THE READER OF THE OPEN SETS OF STUDY 6 (Vrtet)
 *
 * The pre-statement `2026-12-24-vrtet-motion-vote-and-position.md` (stamped, board #22109) names
 * `tools/vrtet-score.mjs` at d31c136b5 with SHA-256 f2f1a2d7…a546. That tool has no reader of a real
 * set. This file is that reader, in a separate file, so the scoring tool keeps its stamped digest
 * (board #22125). This file does not edit and does not copy a line of the scoring: it imports the
 * span, the split and the reference of the tool, and it reads each EDF with the shipped
 * `readEDF` of `cpapdex-edf.js`.
 *
 *   1 · THE NAMES COME FROM THE TEXT. The text read the channel names of one COVISLEEP header and
 *       the first line of one DualSleep file (board #19737): `X Axis` `Y Axis` `Z Axis`, and
 *       `back_x` `back_y` `back_z` `label`. The reader asks for these names and for no other. A
 *       recording without one of them is refused (Limits: "The tool refuses a recording with other
 *       channel names").
 *   2 · NO NAME THAT THE TEXT DOES NOT STATE. The text names no ECG channel and no time column of
 *       DualSleep. The caller states the ECG label (`ecgLabel`); with none, the recording has no
 *       ECG and question 2 lists it. A DualSleep file is refused: its stated header has no time
 *       column, and the reader writes no stamp from the index of a row.
 *   3 · THE CLOCK OF AN EDF. An EDF sample has no stamp of its own. The recorder writes the start of
 *       the file, and the format places each sample by its record and its index: EDF and EDF+C by
 *       the record duration, EDF+D by the onset that the recorder wrote in each record. Each sample
 *       time thus comes from the recorder, and the reader states `onDevice: true` with that reason.
 *       The rate from the stamps then equals the stated rate by construction.
 *   4 · THE HYPNOGRAM IS AN EDF+ ANNOTATION FILE. The text does not state the format of the 93
 *       hypnogram files, and the author opened none. The reader knows the EDF+ stage texts below. A
 *       file with no stage text that the reader knows is refused, and the refusal lists the texts.
 *       The tuning part proves the reader on real files; a repair is a dated note (text, "The order
 *       of the read").
 *   5 · ONE RECORDING AT A TIME. Each call reads one file pair. The caller holds no more than one
 *       recording in memory (lazy-load rule, 8 GB).
 *
 * The reader opens no recording in this file. `--selftest` writes made-up EDF bytes in memory.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { mulberry32 } from './af-screen-rhythm-study.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { EPOCH_SEC, LABEL_SEC, SPLIT_COUNT, SPLIT_STEP, cutToSpan, kappa2, labelSpan, labelsFor, madeUpNight, makeRealm, referenceEpochs, tableOf, voteNight } from './vrtet-score.mjs';

/* The shipped EDF reader, in a realm with no `process`: under `--selftest` a plain require also runs
   the selftest of `cpapdex-edf.js`, which reads the same flag. */
const CpapEdf = (() => {
  const sandbox = {};
  sandbox.window = sandbox;
  const f = join(dirname(fileURLToPath(import.meta.url)), '..', 'cpapdex-edf.js');
  vm.runInContext(readFileSync(f, 'utf8'), vm.createContext(sandbox), { filename: 'cpapdex-edf.js' });
  if (!sandbox.CpapEdf || typeof sandbox.CpapEdf.readEDF !== 'function') throw new Error('vrtet-reader: CpapEdf.readEDF did not load');
  return sandbox.CpapEdf;
})();

/* ── the names of the text ──────────────────────────────────────────────────────────────────── */
export const SETS = Object.freeze({
  covisleep: Object.freeze({
    axes: Object.freeze(['X Axis', 'Y Axis', 'Z Axis']),
    count: SPLIT_COUNT,
    /* "If the file gives none, the public text of the set must say that the labels start with the
       recording". The author did not read such a sentence, so this stays false. */
    labelsStartWithRecording: false
  }),
  dualsleep: Object.freeze({
    axes: Object.freeze(['back_x', 'back_y', 'back_z']),
    label: 'label',
    timeColumn: null
  })
});

/* The code of a COVISLEEP recording, from its file name. The archive has three forms
   (Kestrel #22553): `S<n>` (long COVID, `edfs/S2_PSG.edf`), `T1_<n>` and `T2_<n>`
   (`edfs/T1_5_PSG.edf`). The code pairs a recording with its hypnogram. The number is read as a
   number, so `S02` and `S2` are one code and the split refuses them. The function keeps its old name
   for its callers: it gives the code of a recording, not a person. The person question stays open
   (note-1r), and the split reads the group of `groupOfCovisleep`. */
const COVI_NAME = /^(S|T[12]_)0*(\d+)_PSG\.edf$/i;
export function personOfCovisleep(name) {
  const m = COVI_NAME.exec(basename(String(name)));
  return m ? `${m[1].toUpperCase()}${m[2]}` : null;
}
/* The GROUP of a COVISLEEP recording (Kestrel #22591). Each `S<n>` is one group, and `T1_<n>` with
   `T2_<n>` is one group `T<n>`. The public text does not say if the two `T` nights of one number
   are one person, so the split and the bootstrap keep them together. The rule is safe for both
   answers. 31 + 31 = 62 groups. */
export const COVI_GROUPS = 62;
export function groupOfCovisleep(name) {
  const code = personOfCovisleep(name);
  return code == null ? null : code.replace(/^T[12]_/, 'T');
}
/* The group of a scored row of the run: the row holds the base name in `id`. */
export const groupOfRow = (row) => groupOfCovisleep(row && row.id);
/* The 93 names of the archive in their real forms, for the self-tests: 31 of each form. */
export function covisleepNames(dir = 'edfs/') {
  const out = [];
  for (const p of ['S', 'T1_', 'T2_']) for (let k = 1; k <= 31; k++) out.push(`${dir}${p}${k}_PSG.edf`);
  return out;
}
const DUAL_NAME = /^PSG_0*(\d+)\.csv$/i;
export function personOfDualSleep(name) {
  const m = DUAL_NAME.exec(basename(String(name)));
  return m ? `P${m[1]}` : null;
}

/* THE SPLIT OF COVISLEEP BY GROUP (Kestrel #22591; note-1r). This rule replaces the rule by name of
   the stamped pre-statement. Each name must give a code, and no two names may give one code. The
   tool needs 93 recordings in 62 groups. It sorts the 62 group keys as byte strings and numbers
   them from 0. A group with a number that divides by 5 goes to the tuning part with all its
   recordings. The other groups go to the test part. */
const byteSort = (arr) => arr.slice().sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
export function splitCovisleep(names, step = SPLIT_STEP) {
  const base = names.map((n) => basename(String(n)));
  const bad = base.filter((n) => personOfCovisleep(n) == null);
  if (bad.length) return { refused: `${bad.length} names give no code: ${bad.slice(0, 3).join(', ')}` };
  if (new Set(base).size !== base.length) return { refused: 'two recordings have one base name' };
  if (new Set(base.map(personOfCovisleep)).size !== base.length) return { refused: 'two recordings have one code' };
  if (base.length !== SETS.covisleep.count) return { refused: `the count of recordings is ${base.length}, not ${SETS.covisleep.count}` };
  const byGroup = new Map();
  for (const n of base) {
    const g = groupOfCovisleep(n);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(n);
  }
  if (byGroup.size !== COVI_GROUPS) return { refused: `the count of groups is ${byGroup.size}, not ${COVI_GROUPS}` };
  const keys = byteSort([...byGroup.keys()]);
  const tuningGroups = keys.filter((_, i) => i % step === 0);
  const testGroups = keys.filter((_, i) => i % step !== 0);
  const take = (gs) => byteSort(gs.flatMap((g) => byGroup.get(g)));
  return { refused: null, tuning: take(tuningGroups), test: take(testGroups), tuningGroups, testGroups };
}

/* ── the EDF of a recording ─────────────────────────────────────────────────────────────────── */
const toArrayBuffer = (b) => (b instanceof ArrayBuffer ? b : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

function readEdf(buf) {
  try {
    return { rec: CpapEdf.readEDF(toArrayBuffer(buf)), refused: null };
  } catch (e) {
    return { rec: null, refused: `the EDF does not read: ${e.message}` };
  }
}

/* The time of sample j of record r, in floating ms. Plain EDF and EDF+C: the record duration places
   the record. EDF+D: the onset that the recorder wrote in the record. A record with no onset gives
   null, and the caller refuses. */
function recordStarts(rec) {
  const t0 = rec.clock ? rec.clock.t0Ms : null;
  if (!Number.isFinite(t0)) return { refused: 'the EDF header has no start time' };
  const n = rec.recordsRead;
  if (rec.continuity === 'D') {
    const on = rec.recordOnsets || [];
    const bad = on.findIndex((x) => !Number.isFinite(x));
    if (on.length !== n || bad >= 0) return { refused: `record ${bad >= 0 ? bad : on.length} of the EDF+D file has no onset` };
    return { refused: null, starts: on.map((s) => t0 + s * 1000) };
  }
  if (!(rec.recDurSec > 0)) return { refused: `the record duration is ${rec.recDurSec} s` };
  return { refused: null, starts: Array.from({ length: n }, (_, r) => t0 + r * rec.recDurSec * 1000) };
}

function stampsOf(sig, starts) {
  const per = sig.data.length / starts.length;
  const ts = new Float64Array(sig.data.length);
  for (let i = 0; i < ts.length; i++) ts[i] = starts[Math.floor(i / per)] + ((i % per) * 1000) / sig.fs;
  return ts;
}

/* Read the three axes (and the ECG when the caller names it) of one COVISLEEP EDF. */
export function readCovisleepPsg(buf, { ecgLabel = null } = {}) {
  const { rec, refused } = readEdf(buf);
  if (refused) return { refused };
  const names = SETS.covisleep.axes;
  const absent = names.filter((n) => !rec.signals[n]);
  if (absent.length) return { refused: `the EDF has no channel ${absent.map((n) => `"${n}"`).join(', ')}; it has ${Object.keys(rec.signals).length} other channels` };
  const dup = (rec.duplicateLabels || []).filter((d) => names.includes(String(d).replace(/#\d+$/, '')) || names.includes(d));
  if (dup.length) return { refused: `the EDF holds the channel ${dup.join(', ')} two times` };
  const sig = names.map((n) => rec.signals[n]);
  const fs = sig[0].fs;
  if (!(fs > 0) || sig.some((s) => s.fs !== fs || s.data.length !== sig[0].data.length))
    return { refused: `the three axes have the rates ${sig.map((s) => s.fs).join(', ')} Hz: they make no common row` };
  const uncal = names.filter((_, k) => sig[k].calibrated === false);
  if (uncal.length) return { refused: `the channel ${uncal.join(', ')} has no calibration: each of its samples is absent` };
  const st = recordStarts(rec);
  if (st.refused) return { refused: st.refused };
  const ts = stampsOf(sig[0], st.starts);
  const rows = new Array(ts.length);
  for (let i = 0; i < ts.length; i++) rows[i] = { tsMs: ts[i], x: sig[0].data[i], y: sig[1].data[i], z: sig[2].data[i] };
  let ecg = null;
  let ecgReason = null;
  if (ecgLabel == null) ecgReason = 'the text names no ECG channel, and the caller named none';
  else if (!rec.signals[ecgLabel]) ecgReason = `the EDF has no channel "${ecgLabel}"`;
  else if (!(rec.signals[ecgLabel].fs > 0)) ecgReason = `the channel "${ecgLabel}" has no rate`;
  else if (rec.signals[ecgLabel].calibrated === false) ecgReason = `the channel "${ecgLabel}" has no calibration: each of its samples is absent`;
  else ecg = { fs: rec.signals[ecgLabel].fs, dim: rec.signals[ecgLabel].dim, data: rec.signals[ecgLabel].data, tsMs: stampsOf(rec.signals[ecgLabel], st.starts) };
  return {
    refused: null,
    rows,
    fs,
    onDevice: true,
    clock: `EDF${rec.continuity ? `+${rec.continuity}` : ''}: the recorder wrote the start and the place of each record`,
    truncated: !!rec.truncated,
    ecg,
    ecgReason
  };
}

/* ── the hypnogram ──────────────────────────────────────────────────────────────────────────── */
/* EDF+ stage texts. 'Sleep stage 4' is N3 (R&K 3 and 4 make AASM N3). A text that says the epoch is
   not scored gives null: the epoch keeps its slot and has no label. */
const STAGE = new Map([
  ['sleep stage w', 'W'],
  ['sleep stage 1', 'N1'],
  ['sleep stage n1', 'N1'],
  ['sleep stage 2', 'N2'],
  ['sleep stage n2', 'N2'],
  ['sleep stage 3', 'N3'],
  ['sleep stage 4', 'N3'],
  ['sleep stage n3', 'N3'],
  ['sleep stage r', 'R'],
  ['sleep stage rem', 'R'],
  ['sleep stage ?', null],
  ['movement time', null]
]);
const NEAR = 1e-6;
const onGrid = (s) => Math.abs(s / LABEL_SEC - Math.round(s / LABEL_SEC)) < NEAR;

export function readHypnogram(buf, { recordingStartMs = null } = {}) {
  const { rec, refused } = readEdf(buf);
  if (refused) return { refused: `the hypnogram: ${refused.replace(/^the EDF /, '')}` };
  const other = new Map();
  const unknownStage = new Set();
  const stages = [];
  for (const a of rec.annotations || []) {
    const key = String(a.text).trim().toLowerCase();
    if (STAGE.has(key)) stages.push({ on: a.onsetSec, dur: a.durSec, label: STAGE.get(key), text: a.text });
    else if (key.startsWith('sleep stage')) unknownStage.add(a.text);
    else other.set(a.text, (other.get(a.text) || 0) + 1);
  }
  /* A stage text that the map does not hold is refused, never read as an empty slot (Tern #22158 R1):
     an empty slot would drop the epoch from the reference and show only in `otherTexts`. */
  if (unknownStage.size)
    return {
      refused: `the hypnogram holds a stage text that the reader does not know: ${[...unknownStage]
        .slice(0, 8)
        .map((t) => JSON.stringify(t))
        .join(', ')}`
    };
  if (!stages.length)
    return {
      refused: `the hypnogram has no stage text that the reader knows; its texts: ${
        [...other.keys()]
          .slice(0, 8)
          .map((t) => JSON.stringify(t))
          .join(', ') || 'none'
      }`
    };
  stages.sort((a, b) => a.on - b.on);
  const noDur = stages.find((s) => !(s.dur > 0));
  if (noDur) return { refused: `the stage "${noDur.text}" at ${noDur.on} s has no duration` };
  const first = stages[0].on;
  const off = stages.find((s) => !onGrid(s.on - first) || !onGrid(s.dur));
  if (off) return { refused: `the stage "${off.text}" at ${off.on} s for ${off.dur} s is not on the 30 s grid of the first label` };
  const end = Math.round((stages[stages.length - 1].on + stages[stages.length - 1].dur - first) / LABEL_SEC);
  const labels = new Array(end).fill(null);
  const set = new Array(end).fill(false);
  let gaps = 0;
  for (const s of stages) {
    const i0 = Math.round((s.on - first) / LABEL_SEC);
    for (let i = i0; i < i0 + Math.round(s.dur / LABEL_SEC); i++) {
      if (set[i]) return { refused: `two stages hold the slot at ${first + i * LABEL_SEC} s` };
      set[i] = true;
      labels[i] = s.label;
    }
  }
  for (const v of set) if (!v) gaps++;
  /* The start of the first label: the hypnogram file gives it with its own header. If the header has
     none, the text allows the start of the recording only when the public text of the set says that
     the labels start with the recording. */
  let labelStartMs = rec.clock && Number.isFinite(rec.clock.t0Ms) ? rec.clock.t0Ms + first * 1000 : null;
  let startFrom = 'the header of the hypnogram';
  if (labelStartMs == null && SETS.covisleep.labelsStartWithRecording && Number.isFinite(recordingStartMs)) {
    labelStartMs = recordingStartMs;
    startFrom = 'the header of the recording';
  }
  if (labelStartMs == null) return { refused: 'the hypnogram has no start time' };
  return { refused: null, labels, labelStartMs, startFrom, emptySlots: gaps, otherTexts: Object.fromEntries(other) };
}

/* ── the COVISLEEP hypnogram: a CSV file ────────────────────────────────────────────────────── */
/* The real files are CSV, not EDF+ (the tuning run of 2026-12-24 refused 19 of 19, board #22704).
   The layout comes from the 19 tuning files (#22713, #22725): one header, 4 fields, LF, one row each
   30 s. `Time` is `YYYY-MM-DD HH:MM:SS` in 13 files and `HH:MM:SS` in 6. The stamped text: "The time
   of the first label comes from the start time that the hypnogram file gives." The `Time` of a row is
   that time (Tern #22719 point 1). The rules of Tern #22719 and #22727:
   - Inside one file, `Time` moves 30 s for each step of `Epoch ID`; else the file refuses. Two rows
     with one `Epoch ID` refuse. An `Epoch ID` absent between two rows is an empty slot, with a count.
   - The date of a time-only file: the date that puts the first `Time` nearest to EDF start plus
     (`Epoch ID` - 1) x 30 s. Each later row adds 30 s for each step of `Epoch ID`.
   - EDF start plus (`Epoch ID` - 1) x 30 s against the first `Time` is a fact in seconds, never a
     refusal here (`edfStartOffsetSec`). Note 2 sets its limit from the tuning part.
   - R-first: an empty cell is no label, so the grid starts at the first row with a word.
   - A word compares with no regard to case or outer spaces. The map holds the five words of the
     files and the five AASM stages, and nothing else. Any other word refuses the file. */
export const CSV_HEADER = ',Time,Epoch ID,Sleep Stage';
export const CSV_STAGE = new Map([
  ['wake', 'W'],
  ['w', 'W'],
  ['n1', 'N1'],
  ['n2', 'N2'],
  ['n3', 'N3'],
  ['rem', 'R'],
  ['r', 'R']
]);
const DAY_MS = 86400000;
const CSV_DT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const CSV_T = /^(\d{2}):(\d{2}):(\d{2})$/;
const CSV_ID = /^\d{1,9}$/;
const todOk = (h, m, s) => h <= 23 && m <= 59 && s <= 59;
const STEP_MS = LABEL_SEC * 1000;

export function readHypnogramCsv(buf, { recordingStartMs = null } = {}) {
  let text;
  try {
    text = typeof buf === 'string' ? buf : new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return { refused: 'the hypnogram is not UTF-8 text' };
  }
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (lines[0] !== CSV_HEADER) return { refused: `the hypnogram header is ${JSON.stringify(String(lines[0] ?? '').slice(0, 60))}, not ${JSON.stringify(CSV_HEADER)}` };
  if (lines.length < 2) return { refused: 'the hypnogram has no row' };
  if (!Number.isFinite(recordingStartMs)) return { refused: 'the recording gives no start, so no time of the hypnogram can be held against it' };
  const ids = [];
  const raw = []; // dated: ms; time-only: ms of the day
  const labels0 = [];
  const unknown = new Set();
  let form = null;
  for (let k = 1; k < lines.length; k++) {
    const c = lines[k].split(',');
    if (c.length !== 4) return { refused: `the hypnogram row ${k} has ${c.length} fields, not 4` };
    if (!CSV_ID.test(c[2])) return { refused: `the hypnogram row ${k} has the Epoch ID ${JSON.stringify(c[2].slice(0, 20))}, which is not a whole number` };
    let m = CSV_DT.exec(c[1]);
    let f = 'date+time';
    if (!m) {
      m = CSV_T.exec(c[1]);
      f = 'time';
    }
    if (!m) return { refused: `the hypnogram row ${k} has the time ${JSON.stringify(c[1].slice(0, 30))}, in no known form` };
    if (form != null && f !== form) return { refused: `the hypnogram mixes the time forms ${form} and ${f}` };
    form = f;
    let t;
    if (f === 'date+time') {
      const [Y, Mo, D, h, mi, s] = m.slice(1).map(Number);
      t = Date.UTC(Y, Mo - 1, D, h, mi, s);
      const back = new Date(t);
      if (!todOk(h, mi, s) || back.getUTCFullYear() !== Y || back.getUTCMonth() !== Mo - 1 || back.getUTCDate() !== D)
        return { refused: `the hypnogram row ${k} has the time ${JSON.stringify(c[1])}, which does not exist` };
    } else {
      const [h, mi, s] = m.slice(1).map(Number);
      if (!todOk(h, mi, s)) return { refused: `the hypnogram row ${k} has the time ${JSON.stringify(c[1])}, which does not exist` };
      t = (h * 3600 + mi * 60 + s) * 1000;
    }
    const w = c[3].trim().toLowerCase();
    if (w !== '' && !CSV_STAGE.has(w)) unknown.add(c[3]);
    ids.push(Number(c[2]));
    raw.push(t);
    labels0.push(w === '' ? null : CSV_STAGE.get(w));
  }
  /* A word that the map does not hold refuses the file (Tern #22158 R1), never an empty slot. */
  if (unknown.size)
    return {
      refused: `the hypnogram holds a stage word that the reader does not know: ${[...unknown]
        .slice(0, 8)
        .map((t) => JSON.stringify(t))
        .join(', ')}`
    };
  for (let k = 1; k < ids.length; k++) {
    const dId = ids[k] - ids[k - 1];
    if (dId === 0) return { refused: `the hypnogram rows ${k} and ${k + 1} have one Epoch ID, ${ids[k]}` };
    if (dId < 0) return { refused: `the Epoch ID of hypnogram row ${k + 1} is ${-dId} below the row before it` };
    const dT = raw[k] - raw[k - 1];
    const fits = form === 'date+time' ? dT === dId * STEP_MS : (((dT - dId * STEP_MS) % DAY_MS) + DAY_MS) % DAY_MS === 0;
    if (!fits) return { refused: `the hypnogram row ${k + 1} is ${dT / 1000} s after the row before it, not 30 s for each of its ${dId} steps of Epoch ID` };
  }
  /* The place of the first row by its Epoch ID (Tern #22719 point 5). */
  const placeMs = recordingStartMs + (ids[0] - 1) * STEP_MS;
  let t0 = raw[0];
  if (form === 'time') {
    const anchor = Math.floor(placeMs / DAY_MS) * DAY_MS;
    t0 = [anchor - DAY_MS, anchor, anchor + DAY_MS].map((d) => d + raw[0]).reduce((a, b) => (Math.abs(b - placeMs) < Math.abs(a - placeMs) ? b : a));
  }
  const msOf = (k) => t0 + (ids[k] - ids[0]) * STEP_MS;
  const first = labels0.findIndex((l) => l != null); // R-first
  if (first < 0) return { refused: 'the hypnogram has no stage word' };
  const labelStartMs = msOf(first);
  const n = ids[ids.length - 1] - ids[first] + 1;
  const labels = new Array(n).fill(null);
  const set = new Array(n).fill(false);
  for (let k = first; k < ids.length; k++) {
    const i = ids[k] - ids[first];
    set[i] = true;
    labels[i] = labels0[k];
  }
  return {
    refused: null,
    labels,
    labelStartMs,
    startFrom: form === 'time' ? 'the Time column of the hypnogram, with the date that its Epoch ID gives' : 'the Time column of the hypnogram',
    emptySlots: labels.filter((l) => l == null).length,
    holeSlots: set.filter((v) => !v).length,
    rowsBeforeFirstLabel: first,
    edfStartOffsetSec: (t0 - placeMs) / 1000,
    otherTexts: {}
  };
}

/* ── one COVISLEEP recording, ready for the tool ────────────────────────────────────────────── */
export function readCovisleepRecording(name, psgBuf, hypBuf, opts = {}) {
  const id = basename(String(name));
  const person = personOfCovisleep(id);
  const out = { id, person, refused: null };
  if (person == null) return { ...out, refused: 'the name gives no person' };
  if (hypBuf == null) return { ...out, refused: 'the recording has no hypnogram file' };
  const psg = readCovisleepPsg(psgBuf, opts);
  if (psg.refused) return { ...out, refused: psg.refused };
  const hyp = readHypnogramCsv(hypBuf, { recordingStartMs: psg.rows.length ? psg.rows[0].tsMs : null });
  if (hyp.refused) return { ...out, refused: hyp.refused };
  const span = labelSpan(hyp.labelStartMs, hyp.labels.length);
  if (span.refused) return { ...out, refused: span.refused };
  const labels = hyp.labels.slice(0, (span.durSec / EPOCH_SEC) * (EPOCH_SEC / LABEL_SEC));
  const acc = cutToSpan(psg.rows, span.t0Ms, span.durSec);
  let ecg = null;
  if (psg.ecg) {
    const lo = span.t0Ms;
    const hi = span.t0Ms + span.durSec * 1000;
    const keep = [];
    for (let i = 0; i < psg.ecg.tsMs.length; i++) if (psg.ecg.tsMs[i] >= lo && psg.ecg.tsMs[i] < hi) keep.push(i);
    ecg = { fs: psg.ecg.fs, dim: psg.ecg.dim, tsMs: Float64Array.from(keep, (i) => psg.ecg.tsMs[i]), data: Float32Array.from(keep, (i) => psg.ecg.data[i]) };
  }
  return {
    ...out,
    input: { acc, fs: psg.fs, durSec: span.durSec, t0Ms: span.t0Ms, onDevice: psg.onDevice },
    labels,
    reference: referenceEpochs(labels),
    ecg,
    ecgReason: psg.ecgReason,
    facts: {
      clock: psg.clock,
      truncated: psg.truncated,
      startFrom: hyp.startFrom,
      emptySlots: hyp.emptySlots,
      holeSlots: hyp.holeSlots,
      rowsBeforeFirstLabel: hyp.rowsBeforeFirstLabel,
      edfStartOffsetSec: hyp.edfStartOffsetSec,
      otherTexts: hyp.otherTexts,
      rowsInFile: psg.rows.length,
      rowsInSpan: acc.length,
      rowsBeforeSpan: psg.rows.filter((r) => r.tsMs < span.t0Ms).length,
      /* Tern #22158 R4: the header of the hypnogram is the source of the time, so a shift is not a
         refusal. These two facts show a wrong clock in the tuning part. */
      firstRowToFirstLabelSec: psg.rows.length ? (span.t0Ms - psg.rows[0].tsMs) / 1000 : null,
      spanShareWithRows: span.durSec > 0 ? acc.length / (span.durSec * psg.fs) : null
    }
  };
}

/* ── one DualSleep file ─────────────────────────────────────────────────────────────────────── */
export function readDualSleepCsv(name, text) {
  const id = basename(String(name));
  const person = personOfDualSleep(id);
  if (person == null) return { id, person, refused: 'the name gives no person' };
  const nl = text.indexOf('\n');
  const head = (nl < 0 ? text : text.slice(0, nl))
    .replace(/\r$/, '')
    .split(',')
    .map((s) => s.trim().replace(/^"|"$/g, ''));
  const need = [...SETS.dualsleep.axes, SETS.dualsleep.label];
  const absent = need.filter((n) => !head.includes(n));
  if (absent.length) return { id, person, refused: `the header has no column ${absent.join(', ')}` };
  if (SETS.dualsleep.timeColumn == null || !head.includes(SETS.dualsleep.timeColumn))
    return { id, person, refused: `the header (${head.join(', ')}) has no time column that the text names: the reader writes no stamp from the index of a row` };
  return { id, person, refused: 'the reader of the DualSleep rows waits for a dated note that names the time column' };
}

/* ── made-up EDF bytes, for the selftest ────────────────────────────────────────────────────── */
/* signals: [{ label, spr, physMin, physMax, values: number[] | null (annotation lane), tals: string[] }]
   One TAL string list for each record of an annotation lane. */
export function writeEdf({ startDate = '24.12.26', startTime = '22.00.00', recDur = 1, records, signals, plus = 'C', digMinMax = [-32768, 32767] }) {
  const ns = signals.length;
  const headerBytes = 256 + ns * 256;
  const bytesPerRecord = signals.reduce((s, g) => s + g.spr * 2, 0);
  const buf = Buffer.alloc(headerBytes + bytesPerRecord * records, 0x20);
  const put = (str, at, len) => buf.write(String(str).padEnd(len, ' ').slice(0, len), at, len, 'latin1');
  put('0', 0, 8);
  put('X X X X', 8, 80);
  put('Startdate X X X X', 88, 80);
  put(startDate, 168, 8);
  put(startTime, 176, 8);
  put(headerBytes, 184, 8);
  put(plus ? `EDF+${plus}` : '', 192, 44);
  put(records, 236, 8);
  put(recDur, 244, 8);
  put(ns, 252, 4);
  const field = (w, f) => {
    signals.forEach((g, i) => put(f(g), o + i * w, w));
    o += ns * w;
  };
  let o = 256;
  field(16, (g) => g.label);
  field(80, () => '');
  field(8, (g) => (g.tals ? '' : g.dim || 'g'));
  field(8, (g) => (g.tals ? -1 : g.physMin));
  field(8, (g) => (g.tals ? 1 : g.physMax));
  field(8, (g) => (g.tals ? -32768 : (g.dig || digMinMax)[0]));
  field(8, (g) => (g.tals ? 32767 : (g.dig || digMinMax)[1]));
  field(80, () => '');
  field(8, (g) => g.spr);
  field(32, () => '');
  let p = headerBytes;
  for (let r = 0; r < records; r++) {
    for (const g of signals) {
      if (g.tals) {
        buf.fill(0, p, p + g.spr * 2);
        buf.write(g.tals[r] || '', p, g.spr * 2, 'latin1');
      } else {
        const [d0, d1] = g.dig || digMinMax;
        for (let j = 0; j < g.spr; j++) {
          const v = g.values[r * g.spr + j];
          const d = Math.round(((v - g.physMin) / (g.physMax - g.physMin)) * (d1 - d0) + d0);
          buf.writeInt16LE(Math.max(-32768, Math.min(32767, d)), p + j * 2);
        }
      }
      p += g.spr * 2;
    }
  }
  return buf;
}
const tal = (on, dur, text) => `+${on}${dur != null ? `\x15${dur}` : ''}\x14${text}\x14\x00`;
const keepTal = (on) => `+${on}\x14\x14\x00`;

/* A hypnogram as one EDF+ record that holds only an annotation lane. */
export function writeHypnogram(stages, { startDate = '24.12.26', startTime = '22.30.00' } = {}) {
  const text = keepTal(0) + stages.map((s) => tal(s.on, s.dur, s.text)).join('');
  return writeEdf({ startDate, startTime, recDur: 0, records: 1, plus: 'C', signals: [{ label: 'EDF Annotations', spr: Math.ceil(text.length / 2) + 1, tals: [text] }] });
}
/* A made-up COVISLEEP hypnogram in the real layout (#22725): the CSV header, a row each 30 s from
   `startTime` (`HH.MM.SS`) on the date `date`, and the time with its date or without it. A null label
   is an empty cell. `lead` empty cells come before the first label. */
const WORD = { W: 'Wake', N1: 'N1', N2: 'N2', N3: 'N3', R: 'REM' };
export function hypCsv(labels, { startTime = '22.30.00', date = '2026-12-24', dated = true, lead = 0, epochId = 1 } = {}) {
  const [h, mi, s] = startTime.split('.').map(Number);
  const [Y, Mo, D] = date.split('-').map(Number);
  const t0 = Date.UTC(Y, Mo - 1, D, h, mi, s) - lead * LABEL_SEC * 1000;
  const p2 = (v) => String(v).padStart(2, '0');
  const all = [...new Array(lead).fill(null), ...labels];
  const rows = all.map((l, i) => {
    const d = new Date(t0 + i * LABEL_SEC * 1000);
    const tod = `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
    const time = dated ? `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${tod}` : tod;
    return `${i + 1},${time},${epochId + i},${l == null ? '' : WORD[l]}`;
  });
  return Buffer.from(`${[CSV_HEADER, ...rows].join('\n')}\n`, 'utf8');
}
export const hypFrom = (labels, startTime) => hypCsv(labels, { startTime });

/* A made-up COVISLEEP EDF from the rows of `madeUpNight`, with a lead of `leadSec` before them.
   `ecgValues(i, fs)` gives the ECG sample i, counted from the end of the lead, in the unit `ecgDim`. */
export function psgFrom(
  night,
  {
    leadSec = 0,
    leadAmp = 0,
    labelsOver = null,
    ecg = false,
    ecgDig = null,
    ecgFs = 200,
    ecgDim = 'mV',
    ecgRange = 5,
    ecgValues = null,
    plus = 'C',
    startTime = '22.30.00',
    recordOnsets = null,
    drop = null
  } = {}
) {
  const fs = night.fs;
  const lead = [];
  const rnd = mulberry32(7);
  for (let i = 0; i < leadSec * fs; i++) lead.push({ x: (rnd() - 0.5) * leadAmp, y: (rnd() - 0.5) * leadAmp, z: 1 + (rnd() - 0.5) * leadAmp });
  const rows = [...lead, ...night.acc];
  const records = Math.floor(rows.length / fs);
  const ax = (k) => rows.slice(0, records * fs).map((r) => r[k]);
  const names = labelsOver || SETS.covisleep.axes;
  const signals = [
    { label: names[0], spr: fs, physMin: -4, physMax: 4, values: ax('x') },
    { label: names[1], spr: fs, physMin: -4, physMax: 4, values: ax('y') },
    { label: names[2], spr: fs, physMin: -4, physMax: 4, values: ax('z') }
  ];
  if (ecg)
    signals.push({
      label: 'ECG',
      spr: ecgFs,
      dim: ecgDim,
      physMin: -ecgRange,
      physMax: ecgRange,
      dig: ecgDig,
      values: Array.from({ length: records * ecgFs }, (_, i) => (ecgValues ? ecgValues(i - leadSec * ecgFs, ecgFs) : Math.sin(i / 10)))
    });
  if (plus === 'D') signals.push({ label: 'EDF Annotations', spr: 16, tals: Array.from({ length: records }, (_, r) => (recordOnsets ? recordOnsets(r) : keepTal(r))) });
  return writeEdf({ startTime, records, signals, plus, ...(drop || {}) });
}

/* ── selftest ───────────────────────────────────────────────────────────────────────────────── */
export function selftest() {
  const fails = [];
  let pass = 0;
  const ok = (name, cond, detail = '') => (cond ? pass++ : fails.push(`${name}${detail ? ` — ${detail}` : ''}`));

  // 1 · the person and the split
  ok('S2_PSG.edf is the code S2', personOfCovisleep('edfs/S2_PSG.edf') === 'S2');
  ok('T1_5_PSG.edf is the code T1_5', personOfCovisleep('edfs/T1_5_PSG.edf') === 'T1_5');
  ok('T2_31_PSG.edf is the code T2_31', personOfCovisleep('T2_31_PSG.edf') === 'T2_31');
  ok('T1_1 and T1_10 are two codes', personOfCovisleep('T1_1_PSG.edf') === 'T1_1' && personOfCovisleep('T1_10_PSG.edf') === 'T1_10');
  ok('T3_5 and a bare T41 give no code', personOfCovisleep('T3_5_PSG.edf') === null && personOfCovisleep('T41_PSG.edf') === null);
  ok('a name with no S or T gives no code', personOfCovisleep('X2_PSG.edf') === null);
  const names = covisleepNames();
  ok('the real forms give 93 codes', names.length === 93 && new Set(names.map(personOfCovisleep)).size === 93 && !names.some((n) => personOfCovisleep(n) == null));
  ok('T1_5 and T2_5 are the group T5, S2 is the group S2', groupOfCovisleep('T1_5_PSG.edf') === 'T5' && groupOfCovisleep('edfs/T2_5_PSG.edf') === 'T5' && groupOfCovisleep('S2_PSG.edf') === 'S2');
  ok('a row of the run gives its group from its id', groupOfRow({ id: 'T2_10_PSG.edf' }) === 'T10' && groupOfRow({}) === null);
  ok('the real forms give 62 groups', new Set(names.map(groupOfCovisleep)).size === COVI_GROUPS);
  const sp = splitCovisleep(names);
  ok(
    '62 groups split into 13 and 49, with 19 and 74 recordings',
    sp.refused === null && sp.tuningGroups.length === 13 && sp.testGroups.length === 49 && sp.tuning.length === 19 && sp.test.length === 74,
    sp.refused || ''
  );
  const tuneSet = new Set(sp.tuning || []);
  ok(
    'no T number has a night in each part',
    Array.from({ length: 31 }, (_, i) => i + 1).every((k) => tuneSet.has(`T1_${k}_PSG.edf`) === tuneSet.has(`T2_${k}_PSG.edf`)),
    (sp.tuning || []).join(' ')
  );
  ok('the tuning groups are the sorted keys 0, 5, 10 and on', (sp.tuningGroups || []).join(' ') === 'S1 S14 S19 S23 S28 S4 S9 T13 T18 T22 T27 T31 T8', (sp.tuningGroups || []).join(' '));
  ok(
    'refusal: 93 recordings in 63 groups',
    /63, not 62/.test(splitCovisleep([...names.filter((n) => !/T2_31_/.test(n)), 'edfs/T2_32_PSG.edf']).refused || ''),
    splitCovisleep([...names.filter((n) => !/T2_31_/.test(n)), 'edfs/T2_32_PSG.edf']).refused
  );
  ok('refusal: a count that is not 93', /92, not 93/.test(splitCovisleep(names.slice(1)).refused || ''));
  ok(
    'refusal: one code has two recordings (S02 and S2)',
    /one code/.test(splitCovisleep([...names.slice(1), 'edfs/S02_PSG.edf']).refused || ''),
    splitCovisleep([...names.slice(1), 'edfs/S02_PSG.edf']).refused
  );
  ok('refusal: a name that gives no code', /give no code/.test(splitCovisleep([...names.slice(1), 'edfs/notes.edf']).refused || ''));
  ok('PSG_06.csv is the person P6', personOfDualSleep('PSG_06.csv') === 'P6');

  // 2 · a good recording, read back from its bytes
  const wake = [3, 4, 15, 16, 30, 31];
  const night = madeUpNight({ wakeEpochs: wake });
  const labels = labelsFor(3, wake);
  const r = readCovisleepRecording('edfs/S2_PSG.edf', psgFrom(night), hypFrom(labels, '22.30.00'));
  ok('a made-up recording reads', r.refused === null, r.refused || '');
  ok('…with 216000 rows in the span at 20 Hz', r.input?.acc.length === 216000 && r.input.fs === 20, `${r.input?.acc.length} ${r.input?.fs}`);
  ok('…and the stamps step by 50 ms from 22:30:00', r.input?.acc[0].tsMs === Date.UTC(2026, 11, 24, 22, 30, 0) && r.input.acc[1].tsMs - r.input.acc[0].tsMs === 50);
  ok('…the clock is the recorder', r.input?.onDevice === true && /recorder/.test(r.facts?.clock || ''));
  ok('…36 reference epochs and 6 of them wake', r.reference?.length === 36 && r.reference.filter((e) => e.ref === 'wake').length === 6);
  ok('…the person comes from the name', r.person === 'S2');
  const realm = makeRealm();
  const v = voteNight(realm, r.input);
  const t = v.refused ? null : tableOf(v.rows, r.reference);
  ok('end to end: bytes → reader → shipped vote gives kappa 1 on three wake blocks', t && Math.abs(kappa2(t).kappa - 1) < 1e-9, v.refused || JSON.stringify(t));

  // 3 · the span of the labels
  const lead = readCovisleepRecording('S2_PSG.edf', psgFrom(night, { leadSec: 1800, leadAmp: 2.5, startTime: '22.00.00' }), hypFrom(labels, '22.30.00'));
  ok(
    '30 minutes of set-up motion before the first label stay out of the span',
    lead.refused === null && lead.facts.rowsBeforeSpan === 36000 && lead.input.acc[0].tsMs === Date.UTC(2026, 11, 24, 22, 30, 0),
    lead.refused || ''
  );
  const vl = voteNight(realm, lead.input);
  ok('…and the vote over the span still gives kappa 1', !vl.refused && Math.abs(kappa2(tableOf(vl.rows, lead.reference)).kappa - 1) < 1e-9, vl.refused || '');
  const odd = readCovisleepRecording('S2_PSG.edf', psgFrom(night), hypFrom([...labels, 'N2', 'N2', 'N2'], '22.30.00'));
  ok('a last epoch with fewer than 10 labels is not an epoch', odd.refused === null && odd.reference.length === 36 && odd.labels.length === 360);

  // 4 · the refusals of the channels
  const half = madeUpNight({ hours: 1, fs: 20 });
  const other = readCovisleepRecording('S2_PSG.edf', psgFrom(night, { labelsOver: ['Accel X', 'Y Axis', 'Z Axis'] }), hypFrom(labels));
  ok('refusal: a recording with other channel names', /no channel "X Axis"/.test(other.refused || ''), other.refused);
  const dupl = readCovisleepPsg(
    writeEdf({
      records: 10,
      signals: ['X Axis', 'X Axis', 'Y Axis', 'Z Axis'].map((label) => ({ label, spr: 20, physMin: -4, physMax: 4, values: half.acc.map((q) => q.z) }))
    })
  );
  ok('refusal: an axis channel two times', /"?X Axis"? two times|X Axis two times/.test(dupl.refused || ''), dupl.refused);
  const mixed = writeEdf({
    records: 10,
    signals: [
      { label: 'X Axis', spr: 20, physMin: -4, physMax: 4, values: half.acc.map((q) => q.x) },
      { label: 'Y Axis', spr: 10, physMin: -4, physMax: 4, values: half.acc.map((q) => q.y) },
      { label: 'Z Axis', spr: 20, physMin: -4, physMax: 4, values: half.acc.map((q) => q.z) }
    ]
  });
  ok('refusal: three axes with two rates', /make no common row/.test(readCovisleepPsg(mixed).refused || ''), readCovisleepPsg(mixed).refused);
  const uncal = readCovisleepPsg(psgFrom(madeUpNight({ hours: 1 }), { drop: { digMinMax: [0, 0] } }));
  ok('refusal: an axis with no calibration (each sample absent, never 0)', /no calibration/.test(uncal.refused || ''), uncal.refused);
  ok('refusal: bytes that are not an EDF', /does not read/.test(readCovisleepPsg(Buffer.from('not an edf')).refused || ''));
  const noTime = readCovisleepPsg(psgFrom(madeUpNight({ hours: 1 }), { startTime: '25.00.00' }));
  ok('refusal: an EDF header with no start time', /no start time/.test(noTime.refused || ''), noTime.refused);

  // 5 · EDF+D: the onset that the recorder wrote places each record
  const n1 = madeUpNight({ hours: 1 });
  const dGap = readCovisleepPsg(psgFrom(n1, { plus: 'D', recordOnsets: (rr) => keepTal(rr < 1800 ? rr : rr + 600) }));
  ok('EDF+D: a gap of 600 s between two records stays in the stamps', dGap.refused === null && dGap.rows[1800 * 20].tsMs - dGap.rows[1800 * 20 - 1].tsMs === 600050, dGap.refused || '');
  const dBad = readCovisleepPsg(psgFrom(n1, { plus: 'D', recordOnsets: (rr) => (rr === 5 ? '\x14\x14\x00' : keepTal(rr)) }));
  ok('refusal: an EDF+D record with no onset', /record 5 .*no onset/.test(dBad.refused || ''), dBad.refused);
  const dRead = readCovisleepRecording('S2_PSG.edf', psgFrom(madeUpNight({ wakeEpochs: wake }), { plus: 'D', recordOnsets: (rr) => keepTal(rr < 3600 ? rr : rr + 600) }), hypFrom(labels));
  ok('…and the span cuts the rows after the gap by their stamps', dRead.refused === null && dRead.facts.rowsInSpan === 216000 - 600 * 20, `${dRead.refused} ${dRead.facts?.rowsInSpan}`);

  // 6 · the ECG
  ok('no ECG label: no ECG, with the reason', r.ecg === null && /names no ECG/.test(r.ecgReason));
  const withEcg = readCovisleepRecording('S2_PSG.edf', psgFrom(night, { ecg: true, leadSec: 600 }), hypFrom(labels, '22.40.00'), { ecgLabel: 'ECG' });
  ok(
    'a named ECG is cut to the span',
    withEcg.ecg && withEcg.ecg.data.length === 3 * 3600 * 200 && withEcg.ecg.tsMs[0] === Date.UTC(2026, 11, 24, 22, 40, 0),
    `${withEcg.refused} ${withEcg.ecg?.data.length}`
  );
  ok('an ECG label that the file does not have: no ECG, with the reason', /no channel "EKG"/.test(readCovisleepPsg(psgFrom(n1, { ecg: true }), { ecgLabel: 'EKG' }).ecgReason || ''));

  // 7 · the refusals of the hypnogram
  ok('refusal: no hypnogram file', /no hypnogram/.test(readCovisleepRecording('S2_PSG.edf', psgFrom(n1), null).refused || ''));
  const unknown = readHypnogram(
    writeHypnogram([
      { on: 0, dur: 30, text: 'sleep-wake' },
      { on: 30, dur: 30, text: 'Arousal' }
    ])
  );
  ok('refusal: no stage text that the reader knows, and the refusal lists the texts', /no stage text.*"sleep-wake".*"Arousal"/.test(unknown.refused || ''), unknown.refused);
  ok('refusal: a stage with no duration', /no duration/.test(readHypnogram(writeHypnogram([{ on: 0, dur: null, text: 'Sleep stage W' }])).refused || ''));
  ok(
    'refusal: a stage off the 30 s grid',
    /not on the 30 s grid/.test(
      readHypnogram(
        writeHypnogram([
          { on: 0, dur: 30, text: 'Sleep stage W' },
          { on: 45, dur: 30, text: 'Sleep stage 2' }
        ])
      ).refused || ''
    )
  );
  ok(
    'refusal: two stages for one slot',
    /two stages/.test(
      readHypnogram(
        writeHypnogram([
          { on: 0, dur: 60, text: 'Sleep stage W' },
          { on: 30, dur: 30, text: 'Sleep stage 2' }
        ])
      ).refused || ''
    )
  );
  const noStart = readHypnogram(writeHypnogram([{ on: 0, dur: 30, text: 'Sleep stage W' }], { startDate: '31.02.26' }));
  ok('refusal: a hypnogram with no start time (the public text does not allow the start of the recording)', noStart.refused === 'the hypnogram has no start time', noStart.refused);
  const gap = readHypnogram(
    writeHypnogram([
      { on: 60, dur: 150, text: 'Sleep stage W' },
      { on: 270, dur: 30, text: 'Sleep stage ?' },
      { on: 330, dur: 30, text: 'Sleep stage 4' },
      { on: 360, dur: 30, text: 'Arousal' }
    ])
  );
  ok(
    'a slot with no stage and a slot not scored hold null; stage 4 is N3; the first stage sets the start',
    gap.refused === null && gap.labels.join() === 'W,W,W,W,W,,,,,N3' && gap.emptySlots === 3 && gap.labelStartMs === Date.UTC(2026, 11, 24, 22, 31, 0) && gap.otherTexts.Arousal === 1,
    JSON.stringify(gap)
  );
  const tie = referenceEpochs(['W', 'W', 'W', 'W', 'W', 'N2', 'N2', 'N2', 'N2', 'N2']);
  ok('5 wake and 5 sleep labels give no reference (the rule of the tool)', tie[0].ref === null);

  const mixedStage = readHypnogram(
    writeHypnogram([
      { on: 0, dur: 30, text: 'Sleep stage W' },
      { on: 30, dur: 30, text: 'Sleep stage N' },
      { on: 60, dur: 30, text: 'Arousal' }
    ])
  );
  ok('refusal: one known and one unknown stage text (Tern R1), and an event text stays allowed', /does not know: "Sleep stage N"$/.test(mixedStage.refused || ''), mixedStage.refused);
  const uncalEcg = readCovisleepPsg(psgFrom(n1, { ecg: true, ecgDig: [0, 0] }), { ecgLabel: 'ECG' });
  ok(
    'an ECG with no calibration: the axes read, no ECG, with the reason (Tern R2)',
    uncalEcg.refused === null && uncalEcg.ecg === null && /"ECG" has no calibration/.test(uncalEcg.ecgReason || ''),
    `${uncalEcg.refused} ${uncalEcg.ecgReason}`
  );

  // 7b · the place of the first label (Tern R4): a shifted hypnogram header is read, and two facts show it
  const shifted = readCovisleepRecording('S2_PSG.edf', psgFrom(night), hypFrom(labels, '23.30.00'));
  ok('a hypnogram header one hour after the recording start is not refused', shifted.refused === null, shifted.refused);
  ok(
    '…the seconds from the first row to the first label are 3600',
    r.facts.firstRowToFirstLabelSec === 0 && shifted.facts.firstRowToFirstLabelSec === 3600,
    `${r.facts.firstRowToFirstLabelSec} ${shifted.facts.firstRowToFirstLabelSec}`
  );
  ok(
    '…and the span holds rows for 2 of its 3 hours',
    r.facts.spanShareWithRows === 1 && Math.abs(shifted.facts.spanShareWithRows - 2 / 3) < 1e-9,
    `${r.facts.spanShareWithRows} ${shifted.facts.spanShareWithRows}`
  );

  // 7b · the CSV hypnogram of the real layout (#22704, #22725)
  const S0 = Date.UTC(2026, 11, 24, 22, 30, 0);
  const bounds = { recordingStartMs: S0 };
  const csv = (txt, at = bounds) => readHypnogramCsv(Buffer.from(txt, 'utf8'), at);
  const H = `${CSV_HEADER}\n`;
  const dated = csv(`${H}1,2026-12-24 22:30:00,181,Wake\n2,2026-12-24 22:30:30,182,N1\n3,2026-12-24 22:31:00,183,N2\n4,2026-12-24 22:31:30,184,N3\n5,2026-12-24 22:32:00,185,REM\n`);
  ok('csv · the five words read as W N1 N2 N3 R, from the Time column', dated.refused === null && dated.labels.join(' ') === 'W N1 N2 N3 R' && dated.labelStartMs === S0, dated.refused);
  ok('csv · the source of the start is the Time column of the hypnogram', dated.startFrom === 'the Time column of the hypnogram');
  ok('csv · Epoch ID 181 at the EDF start is a fact of -5400 s, not a refusal', dated.edfStartOffsetSec === -5400, dated.edfStartOffsetSec);
  const cased = csv(`${H}1,2026-12-24 22:30:00,1, wake \n2,2026-12-24 22:30:30,2,rem\n3,2026-12-24 22:31:00,3,W\n4,2026-12-24 22:31:30,4,R\n5,2026-12-24 22:32:00,5,n2\n`);
  ok('csv · a word compares with no regard to case or outer spaces, and W and R are known', cased.refused === null && cased.labels.join(' ') === 'W R W R N2', cased.refused);
  const night2 = csv(`${H}1,23:59:30,1,Wake\n2,00:00:00,2,N2\n3,00:00:30,3,N2\n`);
  ok(
    'csv · a time-only file takes the date of its Epoch ID and crosses midnight by Epoch ID',
    night2.refused === null &&
      night2.labelStartMs === Date.UTC(2026, 11, 24, 23, 59, 30) &&
      night2.labels.length === 3 &&
      /date that its Epoch ID gives/.test(night2.startFrom) &&
      night2.edfStartOffsetSec === 5370,
    JSON.stringify(night2)
  );
  const S1 = Date.UTC(2026, 11, 24, 23, 50, 0);
  const afterMidnight = csv(`${H}1,00:10:00,41,Wake\n2,00:10:30,42,N2\n`, { recordingStartMs: S1 });
  ok(
    'csv · a recording from 23:50 with a time-only Epoch ID 41 at 00:10 puts the label on the next day, 0 s from its place',
    afterMidnight.refused === null && afterMidnight.labelStartMs === Date.UTC(2026, 11, 25, 0, 10, 0) && afterMidnight.edfStartOffsetSec === 0,
    JSON.stringify(afterMidnight)
  );
  const S2 = Date.UTC(2026, 11, 24, 22, 30, 7);
  const early = csv(`${H}1,22:30:00,1,Wake\n`, { recordingStartMs: S2 });
  ok(
    'csv · a time-only first label 7 s before the EDF start keeps the date of the start, with a fact of -7 s (Tern #22727)',
    early.refused === null && early.labelStartMs === S0 && early.edfStartOffsetSec === -7,
    JSON.stringify(early)
  );
  const S3 = Date.UTC(2026, 11, 24, 12, 30, 0);
  const id1 = csv(`${H}1,01:00:00,1,Wake\n`, { recordingStartMs: S3 });
  const id1501 = csv(`${H}1,01:00:00,1501,Wake\n`, { recordingStartMs: S3 });
  ok(
    'csv · one time-only Time, two Epoch IDs, two dates: the Epoch ID decides the date',
    id1.labelStartMs === Date.UTC(2026, 11, 24, 1, 0, 0) && id1501.labelStartMs === Date.UTC(2026, 11, 25, 1, 0, 0) && id1501.edfStartOffsetSec === 0,
    `${id1.labelStartMs} ${id1501.labelStartMs}`
  );
  const nextDay = csv(`${H}1,00:00:00,1,Wake\n`, { recordingStartMs: Date.UTC(2026, 11, 24, 23, 59, 50) });
  const prevDay = csv(`${H}1,23:59:55,1,Wake\n`, { recordingStartMs: Date.UTC(2026, 11, 25, 0, 0, 5) });
  ok(
    'csv · a time-only row takes the next day or the day before when that day is nearest to its place',
    nextDay.labelStartMs === Date.UTC(2026, 11, 25, 0, 0, 0) && nextDay.edfStartOffsetSec === 10 && prevDay.labelStartMs === Date.UTC(2026, 11, 24, 23, 59, 55) && prevDay.edfStartOffsetSec === -10,
    `${nextDay.edfStartOffsetSec} ${prevDay.edfStartOffsetSec}`
  );
  const late = csv(`${H}1,2026-12-25 03:30:30,1,Wake\n`);
  ok('csv · a dated first label after the recording is read, with its fact in seconds', late.refused === null && late.edfStartOffsetSec === 18030, JSON.stringify(late));
  const leadCsv = csv(`${H}1,2026-12-24 22:29:00,1,\n2,2026-12-24 22:29:30,2,\n3,2026-12-24 22:30:00,3,Wake\n4,2026-12-24 22:30:30,4,\n5,2026-12-24 22:31:00,5,N2\n`);
  ok(
    'csv · an empty cell is no label: the grid starts at the first word, and a later empty cell is an empty slot (R-first)',
    leadCsv.refused === null &&
      leadCsv.labelStartMs === S0 &&
      JSON.stringify(leadCsv.labels) === '["W",null,"N2"]' &&
      leadCsv.rowsBeforeFirstLabel === 2 &&
      leadCsv.emptySlots === 1 &&
      leadCsv.edfStartOffsetSec === -60,
    JSON.stringify(leadCsv)
  );
  const hole = csv(`${H}1,2026-12-24 22:30:00,1,Wake\n2,2026-12-24 22:33:00,7,N2\n`);
  ok(
    'csv · Epoch ID +6 over 180 s leaves 5 slots with no row, each one empty (as S9)',
    hole.refused === null && hole.labels.length === 7 && hole.holeSlots === 5 && hole.emptySlots === 5 && hole.labels[6] === 'N2',
    JSON.stringify(hole)
  );
  const holeT = csv(`${H}1,23:58:30,1,Wake\n2,00:01:30,7,N2\n`);
  ok('csv · the same hole across midnight in a time-only file', holeT.refused === null && holeT.holeSlots === 5 && holeT.labels.length === 7, JSON.stringify(holeT));
  const unknownWord = csv(`${H}1,2026-12-24 22:30:00,1,Wake\n2,2026-12-24 22:30:30,2,Sleep stage 2\n`);
  ok('csv · a word that the map does not hold refuses, and names the word', /does not know: "Sleep stage 2"/.test(unknownWord.refused || ''), unknownWord.refused);
  ok('csv · a header that is not the real header refuses', /header is/.test(csv('Time,Sleep Stage\n2026-12-24 22:30:00,Wake\n').refused || ''));
  ok('csv · a mix of the two time forms refuses', /mixes the time forms/.test(csv(`${H}1,2026-12-24 22:30:00,1,Wake\n2,22:30:30,2,Wake\n`).refused || ''));
  ok('csv · a row with 5 fields refuses', /5 fields/.test(csv(`${H}1,2026-12-24 22:30:00,1,Wake,x\n`).refused || ''));
  ok('csv · an Epoch ID that is not a whole number refuses', /not a whole number/.test(csv(`${H}1,2026-12-24 22:30:00,1.5,Wake\n`).refused || ''));
  ok('csv · two rows with one Epoch ID refuse', /have one Epoch ID/.test(csv(`${H}1,2026-12-24 22:30:00,4,Wake\n2,2026-12-24 22:30:30,4,Wake\n`).refused || ''));
  ok('csv · an Epoch ID that goes down refuses', /below the row before it/.test(csv(`${H}1,2026-12-24 22:30:00,4,Wake\n2,2026-12-24 22:30:30,3,Wake\n`).refused || ''));
  ok('csv · a step of 45 s for one Epoch ID refuses', /not 30 s for each/.test(csv(`${H}1,2026-12-24 22:30:00,1,Wake\n2,2026-12-24 22:30:45,2,Wake\n`).refused || ''));
  ok('csv · a step of 60 s for one Epoch ID refuses', /not 30 s for each/.test(csv(`${H}1,2026-12-24 22:30:00,1,Wake\n2,2026-12-24 22:31:00,2,Wake\n`).refused || ''));
  ok('csv · a time-only step of 60 s for one Epoch ID refuses', /not 30 s for each/.test(csv(`${H}1,22:30:00,1,Wake\n2,22:31:00,2,Wake\n`).refused || ''));
  ok('csv · a time that does not exist refuses', /does not exist/.test(csv(`${H}1,2026-02-30 22:30:00,1,Wake\n`).refused || ''));
  ok('csv · a file with only empty cells refuses', /no stage word/.test(csv(`${H}1,2026-12-24 22:30:00,1,\n`).refused || ''));
  ok('csv · a recording with no start refuses', /gives no start/.test(csv(`${H}1,22:30:00,1,Wake\n`, {}).refused || ''));
  ok('csv · an EDF hypnogram is not the COVISLEEP layout and refuses', /header is/.test(readHypnogramCsv(writeHypnogram([{ on: 0, dur: 30, text: 'Sleep stage W' }]), bounds).refused || ''));
  const undated = readCovisleepRecording('S2_PSG.edf', psgFrom(night), hypCsv(labels, { startTime: '22.30.00', dated: false }));
  ok(
    'csv · a recording with a time-only hypnogram reads the same reference as the dated one',
    undated.refused === null && JSON.stringify(undated.reference) === JSON.stringify(r.reference),
    undated.refused
  );

  // 8 · DualSleep
  const dual = readDualSleepCsv('PSG_06.csv', 'back_x,back_y,back_z,thigh_x,thigh_y,thigh_z,temp_back,temp_thigh,label\n0,0,1,0,0,1,30,30,W\n');
  ok('refusal: the stated DualSleep header has no time column, so the reader writes no stamp', /no time column/.test(dual.refused || '') && dual.person === 'P6', dual.refused);
  ok('refusal: a DualSleep file without an axis column', /no column back_y/.test(readDualSleepCsv('PSG_06.csv', 'back_x,back_z,label\n').refused || ''));

  return { pass, fails };
}

function main(argv) {
  if (argv.includes('--selftest')) {
    const r = selftest();
    for (const f of r.fails) console.error(`✕ ${f}`);
    console.log(r.fails.length ? `${r.fails.length} of ${r.pass + r.fails.length} selftests FAILED` : `all ${r.pass} selftests passed`);
    return r.fails.length ? 1 : 0;
  }
  console.error('vrtet-reader: this file opens no recording. Use --selftest. The read waits for the GO of the coordinator.');
  return 2;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
