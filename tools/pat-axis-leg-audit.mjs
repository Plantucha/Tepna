/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * pat-axis-leg-audit.mjs — PAT-ROOT-CAUSE-FORENSICS §2/§3/§5: do the two legs of a PAT measurement
 * ride the SAME time axis?
 *
 * ┌─ THE ASYMMETRY THIS MEASURES ────────────────────────────────────────────────────────────────┐
 * │ Both fiducials are SUB-SAMPLE. `refinePeaks` (ECG) and `refineFeet` (PPG) each return a       │
 * │ FRACTIONAL sample index — `refineFeet` computes `cross = ms - (bp[ms]-mv)/msv`, clamped but   │
 * │ never rounded. The two legs then convert index→time by different means:                      │
 * │                                                                                              │
 * │   ECG  ecgdex-dsp.js `tMsAt(i)`   → t0Ms + i*msPerSample + corrAt(devMs)     ARITHMETIC       │
 * │   PPG  pat-feasibility-worker.js  → rel[idx] ?? idx/fs                       ARRAY SUBSCRIPT  │
 * │                                                                                              │
 * │ `tMsAt` accepts a fractional `i` by construction and its own comment says sub-sample R        │
 * │ positions "must not be rounded before the correction is applied". `rel[93.3275]` is           │
 * │ `undefined` for every array, so `rel[idx] != null` is FALSE for every fractional foot and the │
 * │ expression falls through to `idx / fs` — the raw device axis, host correction discarded.      │
 * │                                                                                              │
 * │ So the ECG leg is host-disciplined and the PPG leg is not. The differential is a genuine      │
 * │ cross-device timing error, and Tepna introduces it — the devices did not.                    │
 * └──────────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * ⚠️ REPORT THE WITHIN-BIN RESIDUAL, NOT THE RAW ERROR. The discarded correction is a smooth RAMP
 * (measured beat-to-beat |Δ| median 0.05 ms, max 0.44), not jitter. `coupledPAT` bins at
 * `BIN_MIN = 5` minutes and centres within a bin, so a bin absorbs the ramp's offset and keeps only
 * its SLOPE. Quoting the fragment-wide error (median 34.5 ms on part07) would overstate what PAT
 * actually eats by ~3x. The honest quantity is the spread WITHIN one 5-minute bin.
 *
 * ⚠️ WHAT IS DISCARDED IS THE DEVICE'S MEASURED AXIS, NOT A HOST CORRECTION. Measured 2026-08-28 over
 * this corpus: `hostAxis.independent` is FALSE on 8/8 fragments (`spreadMs` 0.98-1.00 ms, the phone
 * signature) and `ppm` is ~0, so `correctionAt` contributes < 1 ms over 24 minutes. `relSec` is
 * therefore ~= the device's own per-sample timestamps, and `idx / fs` replaces them with a synthesized
 * constant rate. The tool prints the provenance fields alongside the error so the two can never again
 * be conflated: `ok` means the axis block RAN, `independent` means a second clock EXISTS.
 *
 * NOMINAL-vs-REAL threshold: `2 ms`, adopted from `DexClock.hostAxis`'s own `independent` test
 * (`spreadMs > 2 ms`, twice the stamp quantum) rather than invented here — a fresh constant in a
 * forensic tool is an unagreed threshold, and this one already has a ratified meaning.
 *
 * WHAT IT DECIDES, AND OVER WHAT (Shrike 595). The run emits one tepna.verdict/1, gate
 * `pat-axis-leg-audit`. The criterion is the median, over the checked files, of each file's
 * within-bin residual median, against NOMINAL_MAX_MS (2 ms, the same stated quantum). PASS: the
 * discarded axis costs PAT under one stamp quantum inside a bin. FAIL: it costs more. A file leaves
 * the population by name: parse failed, no t0Ms/relSec, axis UNKNOWN, or no step-free bin. No checked
 * file is NOT_RUN. Exit 0 PASS, 1 FAIL, 2 otherwise.
 *
 * ⚠️ THE EXPRESSION UNDER TEST IS THE PRE-FIX WORKER. `pat-feasibility-worker.js` interpolates relSec
 * since 2026-09-14 (see the comment above its foot loop). This tool keeps the old expression
 * verbatim in `workerFootSec`, so the verdict sizes what that fallback costs PAT on the named files.
 * A FAIL says the fallback would cost more than the quantum there, which is the asymmetry the fix
 * removed. It does not say the live worker carries it.
 *
 * THREE GUARDS THE OLD FILE LACKED.
 *   · An axis shorter than the record, or with a non-finite sample, is UNKNOWN (`nominal: null`).
 *     The old loop read `rel[i]` past the end as NaN, and NaN never beat the running maximum, so an
 *     empty axis printed NOMINAL at 0.0 ms.
 *   · The attribution sentence has five arms (`attributionOf`). A host axis that did not run is
 *     "not measurable", never "material". A deviation under the quantum has nothing to attribute.
 *   · A relSec step over STEP_TOL_S is a clock STEP. It is counted, a bin that holds it is dropped,
 *     and the attribution is not decided. Why not `clock-seam.js` seamScan: it reads one column
 *     and classes a forward step on a whole number of cadences as a dropout. A +3600 s step on a
 *     10 ms cadence is on phase, so seamScan would pass it. relSec is a per-sample axis of known
 *     rate (1/fs), so the bound is stated directly: a sample step off 1/fs by more than 1 s is a step.
 *
 * Usage:
 *   node tools/pat-axis-leg-audit.mjs --selftest
 *   node tools/pat-axis-leg-audit.mjs --verdict-sample
 *   node tools/pat-axis-leg-audit.mjs <ppg-file> [...]
 * ══════════════════════════════════════════════════════════════════════════════════════════════ */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dissentStampLine, dissentStampOf, dissentTallyLine, refpickOf, refpickStampLine, refpickTallyLine } from './consensus-dissent-core.mjs';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { makeVerdict } from './verdict-emit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const NOMINAL_MAX_MS = 2; // hostAxis `independent` threshold — see header
export const BIN_SEC = 300; // coupledPAT BIN_MIN = 5 min
/** A relSec sample step that differs from 1/fs by more than this is a clock STEP. One second is
 *  100 sample periods at 100 Hz and about 2000× the largest ramp step measured (0.44 ms). */
export const STEP_TOL_S = 1;
export const GATE = 'pat-axis-leg-audit';

const srt = (a) => a.slice().sort((x, y) => x - y);
const q = (a, p) => (a.length ? srt(a)[Math.min(a.length - 1, Math.floor((a.length - 1) * p))] : Number.NaN);

/* The worker's expression, verbatim — this is the thing under test, not a paraphrase of it. */
export function workerFootSec(rel, idx, fs) {
  return rel && rel[idx] != null && Number.isFinite(rel[idx]) ? rel[idx] : idx / fs;
}

/* What it INTENDED: interpolate relSec across the fractional index, as tools/pat-matchrate-strict.mjs
   `timeAt` already does and as ecgdex's `tMsAt` does arithmetically on the ECG leg. */
export function intendedFootSec(rel, idx, fs) {
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const ok = (k) => rel && rel[k] != null && Number.isFinite(rel[k]);
  if (!ok(lo) || !ok(hi)) return idx / fs;
  return rel[lo] + (idx - lo) * (rel[hi] - rel[lo]);
}

/** Sample indices i where relSec steps off 1/fs by more than STEP_TOL_S. PURE. */
export function axisSteps(rel, fs) {
  const out = [];
  if (!rel) return out;
  for (let i = 1; i < rel.length; i++) {
    const d = rel[i] - rel[i - 1];
    if (Number.isFinite(d) && Math.abs(d - 1 / fs) > STEP_TOL_S) out.push(i);
  }
  return out;
}

export function auditFeet(rel, feet, fs, steps = []) {
  let branchTaken = 0;
  let fractional = 0;
  const pts = [];
  for (const idx of feet) {
    if (idx !== Math.floor(idx)) fractional++;
    if (rel && rel[idx] != null && Number.isFinite(rel[idx])) branchTaken++;
    const e = (intendedFootSec(rel, idx, fs) - workerFootSec(rel, idx, fs)) * 1000;
    if (Number.isFinite(e)) pts.push({ t: idx / fs, e });
  }
  const bins = new Map();
  for (const p of pts) {
    const b = Math.floor(p.t / BIN_SEC);
    if (!bins.has(b)) bins.set(b, []);
    bins.get(b).push(p);
  }
  /* A bin that holds a clock step measures the step, not the ramp (Shrike 595 F2). */
  const stepBins = new Set(steps.map((i) => Math.floor(i / fs / BIN_SEC)));
  let binsWithStep = 0;
  const withinBin = [];
  for (const [b, arr] of bins) {
    if (arr.length < 10) continue;
    if (stepBins.has(b)) {
      binsWithStep++;
      continue;
    }
    const es = srt(arr.map((x) => x.e));
    withinBin.push(es[es.length - 1] - es[0]);
  }
  const all = pts.map((p) => p.e);
  const d = [];
  for (let i = 1; i < pts.length; i++) d.push(Math.abs(pts[i].e - pts[i - 1].e));
  return {
    n: feet.length,
    fractional,
    branchTaken,
    fragmentSpreadMs: all.length ? q(all, 1) - q(all, 0) : Number.NaN,
    withinBinMedianMs: q(withinBin, 0.5),
    withinBinP90Ms: q(withinBin, 0.9),
    withinBinMaxMs: withinBin.length ? Math.max(...withinBin) : Number.NaN,
    beatToBeatMedianMs: q(d, 0.5),
    bins: withinBin.length,
    binsWithStep,
    steps: steps.length
  };
}

export function axisIsNominal(rel, n, fs) {
  if (!rel || !(n >= 3) || rel.length < n) {
    return { nominal: null, maxDevMs: null, reason: !rel ? 'no axis' : !(n >= 3) ? `record of ${n} sample(s) — under 3` : `axis of ${rel.length} sample(s) is shorter than the record (${n})` };
  }
  let maxDev = 0;
  for (let i = 0; i < n; i++) {
    const dv = Math.abs(rel[i] - i / fs);
    if (!Number.isFinite(dv)) return { nominal: null, maxDevMs: null, reason: `axis sample ${i} is not finite` };
    if (dv > maxDev) maxDev = dv;
  }
  return { nominal: maxDev * 1000 < NOMINAL_MAX_MS, maxDevMs: maxDev * 1000, reason: null };
}

/** The attribution sentence, decided in five arms. PURE. `predictedMs` is NaN when the host axis did not run. */
export function attributionOf({ ax, predictedMs, steps }) {
  if (ax.nominal == null) return { arm: 'axis-unknown', text: `axis UNKNOWN (${ax.reason}) — attribution not decidable` };
  if (steps > 0) return { arm: 'clock-step', text: `the axis carries ${steps} clock step(s) — attribution not decidable` };
  if (ax.maxDevMs < NOMINAL_MAX_MS) return { arm: 'under-quantum', text: `the axis deviates ${ax.maxDevMs.toFixed(1)} ms, under the ${NOMINAL_MAX_MS} ms quantum — nothing to attribute` };
  if (!Number.isFinite(predictedMs)) return { arm: 'no-host-axis', text: 'host axis did not run — the correction is not measurable' };
  return predictedMs < ax.maxDevMs / 10
    ? { arm: 'device-axis', text: `host correction can explain ${predictedMs.toFixed(1)} ms of the ${ax.maxDevMs.toFixed(1)} ms observed -> DEVICE-MEASURED axis is what is discarded` }
    : { arm: 'material', text: `host correction can explain ${predictedMs.toFixed(1)} ms of the ${ax.maxDevMs.toFixed(1)} ms observed -> host correction is material` };
}

/** One tepna.verdict/1 over the named files. `rows` ran; `dropped` did not, each with a reason. PURE but for the commit. */
export function auditVerdict({ eligible, rows, dropped, commit, commitReason }) {
  const excludedBy = {};
  const bump = (k) => (excludedBy[k] = (excludedBy[k] || 0) + 1); // absence-ok: a tally starts at zero
  for (const d of dropped) bump(d.reason);
  const meds = [];
  for (const r of rows) {
    if (r.ax.nominal == null) bump('axis-unknown');
    else if (!Number.isFinite(r.a.withinBinMedianMs)) bump('no-step-free-bin');
    else meds.push(r.a.withinBinMedianMs);
  }
  const checked = meds.length;
  const excluded = eligible - checked;
  const median = checked ? q(meds, 0.5) : null;
  const status = !checked ? 'NOT_RUN' : median <= NOMINAL_MAX_MS ? 'PASS' : 'FAIL';
  const reason =
    status === 'NOT_RUN'
      ? `no file reached a step-free within-bin residual (${
          Object.entries(excludedBy)
            .map(([k, v]) => `${v} ${k}`)
            .join(', ') || 'none offered'
        })`
      : status === 'FAIL'
        ? `the pre-fix fallback (idx / fs) costs a median within-bin residual of ${median.toFixed(2)} ms, over the ${NOMINAL_MAX_MS} ms quantum — the asymmetry the 2026-09-14 worker fix removed, not a defect of the live worker`
        : null;
  return makeVerdict({
    gate: GATE,
    status,
    population: { checked, eligible, excluded },
    criterion: { name: 'pat_within_bin_axis_residual_ms', threshold: NOMINAL_MAX_MS, unit: 'ms', direction: 'lte' },
    result: status === 'NOT_RUN' ? null : { medianWithinBinMs: median, excludedBy, steps: rows.reduce((s, r) => s + r.a.steps, 0), binsWithStep: rows.reduce((s, r) => s + r.a.binsWithStep, 0) }, // NOT_RUN carries result null (contract); the tally is in `reason`
    evidence: ['tools/pat-axis-leg-audit.mjs', 'pat-feasibility-worker.js'],
    reason,
    tool: 'tools/pat-axis-leg-audit.mjs',
    commit,
    commitReason
  });
}

/** A synthetic sample for verdict-adoption: two clean files under the quantum and one dropped. */
export function verdictSample() {
  const ax = { nominal: false, maxDevMs: 20, reason: null };
  const a = (m) => ({ withinBinMedianMs: m, steps: 0, binsWithStep: 0 });
  return auditVerdict({
    eligible: 3,
    rows: [
      { ax, a: a(0.4) },
      { ax, a: a(0.6) }
    ],
    dropped: [{ reason: 'parse-failed' }],
    commit: null,
    commitReason: '--verdict-sample: a synthetic population, no code identity claimed'
  });
}

/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the detectors
   below as signal — a flat rail is a plausible diastole, and no reader could tell it from one.
   `readRunsSidecar` names which of four things happened per stream, and the tally prints beside the
   numbers: §∅, reduced coverage annotates, and an ABSENT sidecar is validity UNKNOWN for that
   stream, never a clean one. Most of this corpus predates the writer, so most streams read `absent`
   and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (c, m) => {
    ran += 1;
    if (!c) fails.push(m);
  };
  const fs = 100;
  const n = 1000;
  /* A relSec that DIVERGES from i/fs by a known ramp: 20 ms over the record. */
  const rel = new Float64Array(n);
  for (let i = 0; i < n; i++) rel[i] = i / fs + (0.02 * i) / (n - 1);
  ok(!axisIsNominal(rel, n, fs).nominal, 'a 20 ms ramp must not read as NOMINAL');
  const flat = new Float64Array(n);
  for (let i = 0; i < n; i++) flat[i] = i / fs;
  ok(axisIsNominal(flat, n, fs).nominal, 'an exactly-nominal axis must read as NOMINAL');

  /* THE BUG: fractional feet never take the relSec branch. */
  const fracFeet = [10.25, 200.5, 400.75, 600.125, 800.5];
  const a = auditFeet(rel, fracFeet, fs);
  ok(a.fractional === 5, `all 5 planted feet are fractional, got ${a.fractional}`);
  ok(a.branchTaken === 0, `relSec branch must be dead for fractional feet, taken ${a.branchTaken}`);

  /* POSITIVE CONTROL — the harness must be able to see the branch TAKEN. Integer feet on the same
     data take it, so a zero above is a property of fractional indexing and not of this test. */
  const intFeet = [10, 200, 400, 600, 800];
  const b = auditFeet(rel, intFeet, fs);
  ok(b.branchTaken === 5, `integer feet must take the relSec branch, taken ${b.branchTaken}`);
  ok(b.fragmentSpreadMs < 1e-9, 'integer feet: intended == worker, so spread is 0');

  /* MAGNITUDE: with a 20 ms ramp the fractional-foot error spans ~16 ms over these five feet. */
  ok(a.fragmentSpreadMs > 10 && a.fragmentSpreadMs < 20, `planted ramp error spread ~16 ms, got ${a.fragmentSpreadMs.toFixed(2)}`);

  /* 595 S2 · an axis shorter than the record, or with a hole, is UNKNOWN — never NOMINAL at 0.0 ms. */
  ok(axisIsNominal(new Float64Array(0), 1000, fs).nominal === null, '595 S2: an empty axis is UNKNOWN');
  ok(axisIsNominal([0, 0.01], 1, fs).nominal === null, '595 S2: a one-sample record is UNKNOWN');
  ok(axisIsNominal(flat.slice(0, 10), n, fs).nominal === null, '595 S2: an axis shorter than n is UNKNOWN');
  const holed = flat.slice();
  holed[5] = Number.NaN;
  ok(axisIsNominal(holed, n, fs).nominal === null, '595 S2: a non-finite axis sample is UNKNOWN');

  /* 595 F2 · a +3600 s relSec step: counted, its bin dropped, attribution not decided. */
  const N2 = 600 * fs;
  const stepped = new Float64Array(N2);
  for (let i = 0; i < N2; i++) stepped[i] = i / fs + (0.001 * i) / N2 + (i >= 450 * fs ? 3600 : 0);
  const st = axisSteps(stepped, fs);
  ok(st.length === 1 && st[0] === 450 * fs, `595 F2: one step at sample ${450 * fs}, got ${JSON.stringify(st)}`);
  const ff = [];
  for (let k = 0; k < 590; k++) ff.push(k * fs + 0.5);
  const sa = auditFeet(stepped, ff, fs, st);
  ok(
    sa.binsWithStep === 1 && sa.bins === 1 && sa.withinBinMedianMs < 1,
    `595 F2: the step bin is dropped and the clean bin stays sub-ms, got ${JSON.stringify({ b: sa.bins, s: sa.binsWithStep, m: sa.withinBinMedianMs })}`
  );
  const sNo = auditFeet(stepped, ff, fs);
  ok(sNo.withinBinMaxMs > 3.5e6, 'positive control: without the step list the hour IS read as residual');

  /* 595 S1 / F1 · the five attribution arms. */
  const real = { nominal: false, maxDevMs: 20, reason: null };
  ok(attributionOf({ ax: { nominal: null, maxDevMs: null, reason: 'no axis' }, predictedMs: 1, steps: 0 }).arm === 'axis-unknown', '595: unknown axis arm');
  ok(attributionOf({ ax: real, predictedMs: 0.1, steps: 1 }).arm === 'clock-step', '595 F2: clock-step arm');
  ok(attributionOf({ ax: { nominal: true, maxDevMs: 0.1, reason: null }, predictedMs: 0.1, steps: 0 }).arm === 'under-quantum', '595 F1: a 0.1 ms deviation is under the quantum, not material');
  ok(attributionOf({ ax: real, predictedMs: Number.NaN, steps: 0 }).arm === 'no-host-axis', '595 S1: a host axis that did not run is not measurable');
  ok(attributionOf({ ax: real, predictedMs: 0.1, steps: 0 }).arm === 'device-axis', '595: device-axis arm');
  ok(attributionOf({ ax: real, predictedMs: 5, steps: 0 }).arm === 'material', '595: material arm');

  /* 595 S3 · the verdict: population arithmetic, exclusions by name, NOT_RUN over nothing. */
  const vs = verdictSample();
  ok(vs.status === 'PASS' && vs.population.checked === 2 && vs.population.excluded === 1 && vs.population.eligible === 3, `595 S3: sample PASS 2+1=3, got ${JSON.stringify(vs.population)}`);
  const vNone = auditVerdict({
    eligible: 2,
    rows: [{ ax: { nominal: null, maxDevMs: null, reason: 'x' }, a: { withinBinMedianMs: Number.NaN, steps: 0, binsWithStep: 0 } }],
    dropped: [{ reason: 'parse-failed' }],
    commit: null,
    commitReason: 'selftest'
  });
  ok(
    vNone.status === 'NOT_RUN' && vNone.population.checked === 0 && vNone.result === null && /1 axis-unknown/.test(vNone.reason) && /1 parse-failed/.test(vNone.reason),
    `595 S3: nothing checked is NOT_RUN, got ${vNone.status}`
  );
  const vFail = auditVerdict({ eligible: 1, rows: [{ ax: real, a: { withinBinMedianMs: 5, steps: 0, binsWithStep: 0 } }], dropped: [], commit: null, commitReason: 'selftest' });
  ok(vFail.status === 'FAIL' && /over the 2 ms/.test(vFail.reason), '595 S3: a residual over the quantum is FAIL');

  console.log(fails.length ? `SELFTEST FAIL (${fails.length})\n  ${fails.join('\n  ')}` : `SELFTEST PASS (${ran}/${ran})`);
  return fails.length === 0;
}

async function main() {
  const args = process.argv.slice(2);
  refuseUnknownArgvOrExit(args, { boolean: ['--selftest', '--verdict-sample'], positional: true }, { tool: 'pat-axis-leg-audit' });
  if (args.includes('--selftest')) {
    process.exit(selftest() ? 0 : 1);
  }
  if (args.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return;
  }
  const files = args.filter((a) => !a.startsWith('--'));
  if (!files.length) {
    console.error('usage: node tools/pat-axis-leg-audit.mjs --selftest | <ppg-file> [...]');
    process.exit(2);
  }
  const { getDsps } = await import(join(HERE, 'pat-matchrate-strict.mjs'));
  const { PPGDSP } = getDsps();
  const rows = [];
  const dropped = [];
  for (const f of files) {
    let rec;
    try {
      const text = readFileSync(f, 'utf8');
      const runsText = runsOf(f, 'PPG');
      rec = runsText ? PPGDSP.parsePPG(text, { runsText }) : PPGDSP.parsePPG(text);
    } catch (e) {
      console.log(`${f}: parse failed — ${e.message.slice(0, 70)}`);
      dropped.push({ file: f, reason: 'parse-failed' });
      continue;
    }
    if (!rec || rec.t0Ms == null || !rec.relSec) {
      console.log(`${f}: no t0Ms/relSec`);
      dropped.push({ file: f, reason: 'no-relsec' });
      continue;
    }
    const per = rec.ch.map((c) => PPGDSP.detectChannel(c, rec.fs));
    /* CONSENSUS POLARITY — apply BEFORE the reference pick, which is the order `analyze` ships
       (`ppgdex-dsp.js` applies, then picks): a flipped dissenter's peak count moves, so a pick made
       first would ratify a reference chosen under the polarity the majority overrules. The call is a
       no-op on a unanimous set and on a 1-1 split, so no undissenting night moves. */
    /* ∅ THE RETURN IS THE ONLY RECORD THAT THIS STREAM MOVED. The signs are read BEFORE the pass,
       because after it the dissenter carries the majority sign and every record reads unanimous —
       row 2026-11-04-pat-figures-were-published-under-the-overruled-polarity. */
    const vote = PPGDSP.polarityVote(per, rec.fs);
    const signsBefore = vote.signs;
    const corrected = PPGDSP.applyConsensusPolarity(per, (i, sgn) => PPGDSP.detectChannel(rec.ch[i], rec.fs, sgn), rec.fs);
    const pol = dissentStampOf(signsBefore, corrected, vote.maj);
    /* The reference pick, NAMED at the site so the census reads a declaration rather than a loop
       shape, and a tie stops hiding: `consensus-dissent-core.mjs#refpickOf`. Same pick. */
    const refpick = refpickOf(per, 'peak-argmax');
    const refIdx = refpick.idx;
    /* @polarity-decision applies
       The feet whose index-to-time conversion this audits now come from the whole channel set. */
    const feet = PPGDSP.consensusBeats(per, refIdx, rec.fs).feet;
    const ax = axisIsNominal(rec.relSec, rec.n, rec.fs);
    const steps = axisSteps(rec.relSec, rec.fs);
    const a = auditFeet(rec.relSec, feet, rec.fs, steps);
    const h = rec.hostAxis || { ok: false };
    const durSec = rec.n / rec.fs;
    /* §17 provenance, printed beside the error so `ok` is never read as `independent`. */
    const predictedMs = h.ok && h.ppm != null ? Math.abs(h.ppm) * 1e-6 * durSec * 1000 : Number.NaN;
    rows.push({ file: f.split('/').pop(), ax, a, h, predictedMs, pol, pick: refpick });
    console.log(`${f.split('/').pop()}`);
    const axWord = ax.nominal == null ? `UNKNOWN (${ax.reason})` : `${ax.nominal ? 'NOMINAL' : 'REAL'} (max dev ${ax.maxDevMs.toFixed(1)} ms)`;
    console.log(`   axis ${axWord} · clock steps ${a.steps} · feet ${a.n} fractional ${a.fractional} · relSec branch taken ${a.branchTaken}/${a.n}`);
    console.log(
      `   within-5min-bin residual: median ${a.withinBinMedianMs.toFixed(2)} ms  p90 ${a.withinBinP90Ms.toFixed(2)}  max ${a.withinBinMaxMs.toFixed(2)}  (${a.bins} bins, ${a.binsWithStep} dropped for a step)`
    );
    console.log(`   beat-to-beat |delta| median ${a.beatToBeatMedianMs.toFixed(3)} ms  -> ramp, not jitter`);
    console.log('  ' + dissentStampLine(pol, signsBefore).trim());
    console.log('  ' + refpickStampLine(refpick).trim());
    console.log(
      `   §17 provenance: ok=${!!h.ok} independent=${h.independent} spreadMs=${h.spreadMs != null ? h.spreadMs.toFixed(2) : '-'} ppm=${h.ppm != null ? h.ppm.toFixed(1) : '-'} drawn=${h.drawn} qShare=${h.quantizedShare != null ? h.quantizedShare.toFixed(3) : '-'}`
    );
    console.log(`   ${attributionOf({ ax, predictedMs, steps: a.steps }).text}`);
  }
  {
    const wb = rows.map((r) => r.a.withinBinMedianMs).filter(Number.isFinite);
    const taken = rows.reduce((s, r) => s + r.a.branchTaken, 0);
    const tot = rows.reduce((s, r) => s + r.a.n, 0);
    const validity = validityLine(VALIDITY);
    if (validity) console.log('  ' + validity);
    console.log(dissentTallyLine(rows.map((r) => r.pol)));
    console.log(refpickTallyLine(rows.map((r) => r.pick)));
    const dropLine = dropped.length ? ` · ${dropped.length} file(s) did not run (${dropped.map((d) => d.reason).join(', ')})` : '';
    console.log(
      `\nAGGREGATE over ${rows.length} of ${files.length} files: relSec branch taken ${taken}/${tot} feet · within-bin residual median-of-medians ${wb.length ? q(wb, 0.5).toFixed(2) + ' ms' : 'n/a'}${dropLine}`
    );
  }
  const v = auditVerdict({ eligible: files.length, rows, dropped });
  console.log(JSON.stringify(v));
  process.exit(v.status === 'PASS' ? 0 : v.status === 'FAIL' ? 1 : 2);
}

if (isCliEntry(import.meta.url)) await main();
