#!/usr/bin/env node
/*
 * tools/pat-hrv-windows.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * PAT THE WAY HRV IS DONE — 5-minute windows, artifact segments discarded, report the DISTRIBUTION.
 *
 * Every PAT verdict in this repo was computed over a WHOLE NIGHT. `pat-window-scaling.mjs` measured
 * why that is the wrong unit: residual IQR grows ×3.96 from 1 min (51 ms) to 60 min (201 ms), so a
 * whole-night figure summarises a non-stationary quantity with one number and lands far above the
 * 60 ms bar by construction. Short-term HRV solved this problem in 1996 and the convention is
 * settled: analyse 5-minute segments, reject artefactual ones, report the distribution.
 *
 * WHY THIS IS NOT THE CIRCULARITY §3c.4 WARNS ABOUT. That warning is about choosing the window that
 * SCORES BEST — selection on the outcome. Nothing here looks at lag, coupling, or scatter when
 * deciding what to keep:
 *   · the window grid is FIXED (5 min, tiled from the overlap start) — every window is scored;
 *   · rejection is on SIGNAL QUALITY ONLY — beat rate plausibility on each stream independently,
 *     and the Malik artefact fraction from PulseDex's own `artifactClean`, the gate this repo
 *     already uses for HRV;
 *   · the reject rule is applied per-stream BEFORE the two are ever compared.
 * A window discarded here would be discarded by an HRV analysis of the same data, for the same
 * reason, without knowing PAT exists.
 *
 * WHAT IS REPORTED. Within each surviving window the window's OWN median lag is removed — the same
 * thing the strict statistic's leave-one-block-out centre does, and the same thing HRV does by
 * working on differences rather than absolute RR. What remains is within-window scatter: the honest
 * comparator for the 60 ms bar. The absolute median lag is reported separately, because it is the
 * physiological quantity (chest→periphery transit) and it must stay in a plausible band.
 *
 *   node tools/pat-hrv-windows.mjs --dir <captures root> [--night 2026-08-03] [--win 5]
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { NIGHT_RE, notANight, populationVerdict, ruleLine, snapshotNights, coverageIdentity } from './corpus-scope-core.mjs';
import { artifactShare, clockSteps, stepsInside } from './pat-window-gates.mjs';
import { readRunsSidecar, readSeamsSidecar, validityLine } from './trio-fold-validity.mjs';
/* The ECG axis arithmetic is single-sourced in `pat-matchrate-strict.mjs` for row
   2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock: this tool held a private `t0 + i/fs`,
   so no axis request could reach it. `rPeakTimesOnAxis` is pure in the parsed record, so this
   import loads no second DSP spine beside the realm below. */
import { rPeakTimesOnAxis } from './pat-matchrate-strict.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DexBuild = createRequire(import.meta.url)(path.join(ROOT, 'tools', 'build-core.js'));
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const DIR = arg('--dir', null);
const ONLY = arg('--night', null);
const WIN_MIN = +arg('--win', 5); // the HRV convention
const BAR_MS = 60; // pat-gate.js BEAT_IQR_MAX_MS — mirrored, not re-derived
const ECG_AXIS = arg('--ecg-axis', 'counter'); /* THE DEFAULT IS THE H10 SAMPLE COUNTER since 2026-12-19, by
   owner ruling, after a run over 46 nights (`RADIO-DELAY-FLOOR-2026-11-03` §5g). `linear` takes one rate for the
   whole file, so inside a night its beats walk from the counter by a median of 554 ms, and it widens
   the hour IQR of the pulse delay by 81 ms. The numbers that this tool published before that date
   stand on `linear`: give `--ecg-axis linear` to reproduce one. */

/* A typoed axis must refuse at the front door. Both night loops below absorb a throw out of
   `beatsECG` and attribute it to the detector, so without this check `--ecg-axis bogus` reads as a
   night whose detector failed and the run still exits 0 over 0 scored windows — a verdict about
   something never examined. */
if (ECG_AXIS !== 'linear' && ECG_AXIS !== 'piecewise' && ECG_AXIS !== 'counter') {
  console.error(`--ecg-axis is linear, piecewise or counter, never ${ECG_AXIS}`);
  process.exit(2);
}
/* THE SAMPLE SITS ABOVE THE `--dir` REFUSAL, because the adoption gate has to read one verdict
   object on a box holding no nights, and this file decides at module evaluation. */
if (argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample(), null, 2));
  process.exit(0);
}
if (!DIR) {
  console.error('need --dir <captures root>');
  process.exit(1);
}

const ECG_AXIS_MIN_SPAN_MS = 2400e3;
const RATE_LO = 30,
  RATE_HI = 120;
const PHYS_LO = 100,
  PHYS_HI = 700;
const MIN_BEATS_WIN = 100; // ~35 bpm floor over 5 min — a coverage test, not a lag test
const MAX_ARTIFACT = 0.2; // Malik-corrected fraction; HRV practice rejects well below this

const ctx = vm.createContext({
  console: { log() {}, warn() {}, error() {} },
  Math,
  JSON,
  Date,
  Uint8Array,
  Int16Array,
  Float32Array,
  Float64Array,
  Array,
  Object,
  Number,
  String,
  isFinite,
  isNaN,
  parseInt,
  parseFloat
});
ctx.window = ctx;
ctx.self = ctx;
ctx.globalThis = ctx;
for (const f of ['clock.js', 'clock-seam.js', 'kernel-constants.js', 'metric-registry.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js', 'pulsedex-dsp.js']) {
  try {
    vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(ROOT, f), 'utf8')), ctx, { filename: f });
  } catch (e) {
    console.error('load fail', f, e.message.slice(0, 120));
  }
}
const ECG = ctx.ECGDSP || ctx.ECGDex,
  PPG = ctx.PPGDSP || ctx.PpgDex,
  PULSE = ctx.PulseDex;
if (!ECG || !PPG) {
  console.error('DSP unavailable');
  process.exit(1);
}
const artifactClean = PULSE && PULSE._bare && PULSE._bare.artifactClean ? PULSE._bare.artifactClean : null;

const med = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const iqr = (a) => {
  if (a.length < 4) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length * 0.75)] - s[Math.floor(s.length * 0.25)];
};
const pct = (a, p) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

/* artefact fraction on a beat-time series, via the repo's own Malik filter. Falls back to a
   plain physiologic-range test if PulseDex is not loadable — and SAYS SO, never silently. */
const artifactMode = artifactClean ? 'Malik (PulseDex.artifactClean)' : 'physiologic-range fallback';
/* The share itself is `artifactShare`, shared with `pat-three-corner.mjs`. */

function spanOf(file) {
  const sz = fs.statSync(file).size;
  const head = Buffer.alloc(Math.min(sz, 8192));
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, head, 0, head.length, 0);
  const tailN = Math.min(sz, 65536);
  const tail = Buffer.alloc(tailN);
  fs.readSync(fd, tail, 0, tailN, sz - tailN);
  fs.closeSync(fd);
  const col = (buf, back) => {
    const L = buf.toString('utf8').split('\n');
    const rng = back ? [...L].reverse() : L;
    for (const line of rng) {
      const p = line.split(';');
      if (p.length > 1 && /^\d{10,}$/.test((p[1] || '').trim())) return Number(BigInt(p[1].trim()) / 1000000n);
    }
    return null;
  };
  const a = col(head, false),
    z = col(tail, true);
  return a != null && z != null ? { a, z, span: z - a } : null;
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
/* A clock step is a DISCONTINUITY, so a window that holds one refuses under its own name (owner ruling
   2026-09-17). `clockSteps` reads the box's seam sidecar and the parser's own resyncs. */
const SEAM_VALIDITY = {};
const seamsOf = (streamPath, stream) => readSeamsSidecar(streamPath, stream, { tally: SEAM_VALIDITY }).seamsText;

function beatsECG(file) {
  const runsText = runsOf(file, 'ECG');
  const text = fs.readFileSync(file, 'utf8');
  const seamsText = seamsOf(file, 'ECG');
  const rec = runsText || seamsText ? ECG.parseECG(text, { runsText, seamsText }) : ECG.parseECG(text);
  if (!rec || !rec.int16 || !rec.int16.length || !rec.t0Ms) return null;
  const idx = ECG.detectPeaks(rec.int16, ECG.bandpass(rec.int16, rec.fs), rec.fs);
  if (!idx || idx.length < 100) return null;
  return {
    times: Array.from(rPeakTimesOnAxis(rec, idx, { axis: ECG_AXIS })),
    /* `linear` counts samples, so a dropout steps it by the dead time. The two device axes hold. */
    clock: clockSteps(rec, { at: (i) => rPeakTimesOnAxis(rec, [i], { axis: ECG_AXIS })[0], stepAtGaps: ECG_AXIS === 'linear' })
  };
}
function beatsPPG(file) {
  const runsText = runsOf(file, 'PPG');
  const text = fs.readFileSync(file, 'utf8');
  const seamsText = seamsOf(file, 'PPG');
  const rec = runsText || seamsText ? PPG.parsePPG(text, { runsText, seamsText }) : PPG.parsePPG(text);
  if (!rec) return null;
  const an = PPG.analyze(rec);
  if (!an || !an.tt || an.tt.length < 100) return null;
  return { times: an.tt.map((s) => rec.t0Ms + s * 1000), clock: clockSteps(rec, { at: (i) => rec.t0Ms + rec.relSec[i] * 1000 }) };
}

console.log(`PAT on ${WIN_MIN}-MINUTE WINDOWS — the HRV convention: fixed grid, artefact windows discarded, distribution reported`);
console.log(`  reject on SIGNAL QUALITY only (rate ${RATE_LO}-${RATE_HI}/min per stream · artefact <${(MAX_ARTIFACT * 100) | 0}% · >=${MIN_BEATS_WIN} beats) — never on lag`);
console.log(`  artefact gate: ${artifactMode}`);
console.log(`  ECG beat axis: ${ECG_AXIS}\n`);
console.log('  night        win  kept  rej   medLag   IQR  p25  p75   %win<=60ms');
console.log('  ' + '-'.repeat(78));

/* THE SCORED SET IS THE SNAPSHOT THIS RUN REPORTS, never a second walk, and the two filters in the
   old one-line `.filter()` are DIFFERENT KINDS of statement. `NIGHT_RE` is the SHARED NIGHT RULE and goes to
   `snapshotNights`, which measures it over the same listing and names what it
   refused and what it swallowed; `--night` is a SELECTION over that offer, so it stays here and is
   named by the count it left unread. The quality gates below are COVERAGE rules over the offer, not
   night rules, so they ride `notANight` at the end. */
const popBefore = snapshotNights(DIR, { re: NIGHT_RE });
const nights = popBefore.nights.filter((d) => !ONLY || d === ONLY);
const covered = [];
const allIQR = [],
  allLag = [];
/* WHY A WINDOW LEFT, one count per reason, so a reader sees which gate did the work. */
const rejBy = { 'clock step': 0, beats: 0, rate: 0, artefact: 0, 'artefact share not measured': 0, 'too few lags': 0 };
let seamsUnknown = 0,
  stepsUnplaced = 0,
  tailMin = 0;
let totKept = 0,
  totRej = 0,
  totPass = 0;
for (const n of nights) {
  const dir = path.join(DIR, n),
    files = fs.readdirSync(dir);
  const cand = (re) =>
    files
      .filter((f) => re.test(f))
      .map((f) => {
        const p = path.join(dir, f);
        let s = null;
        try {
          s = spanOf(p);
        } catch {}
        return s ? { f: p, ...s } : null;
      })
      .filter(Boolean)
      .filter((x) => x.span >= ECG_AXIS_MIN_SPAN_MS)
      .sort((a, b) => b.span - a.span);
  const E = cand(/Polar_H10_.*_ECG\.txt$/i),
    P = cand(/veritysense.*_PPG\.txt$/i);
  if (!E.length || !P.length) {
    console.log(`  ${n}  ⊘ no gated fragment pair`);
    continue;
  }
  let best = null;
  for (const e of E)
    for (const p of P) {
      const ov = Math.min(e.z, p.z) - Math.max(e.a, p.a);
      if (ov > 0 && (!best || ov > best.ov)) best = { e, p, ov };
    }
  if (!best || best.ov < WIN_MIN * 60000 * 2) {
    console.log(`  ${n}  ⊘ overlap under two windows`);
    continue;
  }
  let eBeats = null,
    pBeats = null;
  let detErr = null;
  try {
    eBeats = beatsECG(best.e.f);
    pBeats = beatsPPG(best.p.f);
  } catch (e) {
    detErr = e;
  }
  if (!eBeats || !pBeats) {
    /* Name the throw. A bare `⊘ detector failed` reported an axis refusal as a detector problem. */
    console.log(`  ${n}  ⊘ detector failed${detErr ? `: ${detErr.message.slice(0, 120)}` : ''}`);
    continue;
  }

  const R = eBeats.times,
    F = pBeats.times;
  const steps = [...eBeats.clock.steps, ...pBeats.clock.steps];
  if (eBeats.clock.recorded == null || pBeats.clock.recorded == null) seamsUnknown++;
  stepsUnplaced += eBeats.clock.unplaced + pBeats.clock.unplaced;
  const wm = WIN_MIN * 60000;
  const t0 = Math.max(R[0], F[0]),
    tEnd = Math.min(R[R.length - 1], F[F.length - 1]);
  let kept = 0,
    rej = 0;
  const wIQR = [],
    wLag = [];
  tailMin += ((tEnd - t0) % wm) / 60000;
  for (let s = t0; s + wm <= tEnd; s += wm) {
    if (stepsInside(steps, s, s + wm).length) {
      rej++;
      rejBy['clock step']++;
      continue;
    }
    const rw = R.filter((t) => t >= s && t < s + wm);
    const fw = F.filter((t) => t >= s && t < s + wm);
    /* ── QUALITY GATE — computed per stream, before the two are compared ── */
    if (rw.length < MIN_BEATS_WIN || fw.length < MIN_BEATS_WIN) {
      rej++;
      rejBy.beats++;
      continue;
    }
    const rBpm = rw.length / WIN_MIN,
      fBpm = fw.length / WIN_MIN;
    if (rBpm < RATE_LO || rBpm > RATE_HI || fBpm < RATE_LO || fBpm > RATE_HI) {
      rej++;
      rejBy.rate++;
      continue;
    }
    const shares = [artifactShare(rw, artifactClean), artifactShare(fw, artifactClean)];
    if (shares.includes(null) || Math.max(...shares) > MAX_ARTIFACT) {
      rej++;
      rejBy[shares.includes(null) ? 'artefact share not measured' : 'artefact']++;
      continue;
    }
    /* ── only now is a lag computed ── */
    const lags = [];
    let j = 0;
    for (const r of rw) {
      while (j < fw.length && fw[j] < r + PHYS_LO) j++;
      if (j >= fw.length) break;
      const d = fw[j] - r;
      if (d >= PHYS_LO && d <= PHYS_HI) lags.push(d);
    }
    if (lags.length < 30) {
      rej++;
      rejBy['too few lags']++;
      continue;
    }
    const m = med(lags);
    wIQR.push(iqr(lags));
    wLag.push(m);
    kept++;
  }
  totRej += rej;
  if (!kept) {
    console.log(`  ${n}  ⊘ every window rejected on quality (${rej})`);
    continue;
  }
  const passN = wIQR.filter((v) => v <= BAR_MS).length;
  totKept += kept;
  totPass += passN;
  allIQR.push(...wIQR);
  allLag.push(...wLag);
  covered.push({ night: n, ok: true });
  console.log(
    `  ${n}  ${String(kept + rej).padStart(4)} ${String(kept).padStart(5)} ${String(rej).padStart(4)}  ` +
      `${med(wLag).toFixed(0).padStart(6)}ms ${med(wIQR).toFixed(0).padStart(5)} ${pct(wIQR, 0.25).toFixed(0).padStart(4)} ${pct(wIQR, 0.75).toFixed(0).padStart(4)}   ` +
      `${((100 * passN) / kept).toFixed(0).padStart(3)}%`
  );
}
if (allIQR.length) {
  console.log('  ' + '-'.repeat(78));
  console.log(`\n  CORPUS — ${allIQR.length} surviving ${WIN_MIN}-min windows (${totRej} rejected on quality, ${((100 * totRej) / (totKept + totRej)).toFixed(0)}%)`);
  console.log(`    within-window IQR : median ${med(allIQR).toFixed(0)} ms   p25 ${pct(allIQR, 0.25).toFixed(0)}   p75 ${pct(allIQR, 0.75).toFixed(0)}`);
  console.log(`    median lag        : ${med(allLag).toFixed(0)} ms  (p25 ${pct(allLag, 0.25).toFixed(0)} · p75 ${pct(allLag, 0.75).toFixed(0)}) — chest→periphery transit`);
  console.log(`    windows clearing the ${BAR_MS} ms bar : ${totPass}/${allIQR.length}  (${((100 * totPass) / allIQR.length).toFixed(1)}%)`);
} else console.log('\n  no window survived — that is the result.');

console.log(
  `\n  rejected windows by first failing gate: ${Object.entries(rejBy)
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ')}  (${totRej} of ${totRej + totKept})`
);
console.log(`  ${tailMin.toFixed(0)} min at the night ends made no whole window and were not scored`);
if (seamsUnknown) console.log(`  ${seamsUnknown} night(s) hold a stream with no readable seam sidecar: recorded seams UNKNOWN there, parser resyncs still counted`);
if (stepsUnplaced) console.log(`  ${stepsUnplaced} clock step(s) carry no time and gate no window`);

/* THE POPULATION, REPORTED SEPARATELY FROM THE WINDOW DISTRIBUTION. The corpus block above counts
   WINDOWS; this verdict says whether the night population moved under the run. The status labels
   MOVEMENT, not coverage: `checked` is the intersection of the two snapshots, and reading it as a
   scored count would publish the whole offer as scored. */
const population = populationVerdict(popBefore, snapshotNights(DIR, { re: NIGHT_RE }), {
  tool: 'tools/pat-hrv-windows.mjs',
  evidence: ['tools/pat-hrv-windows.mjs']
});
/* Named against the SELECTED set: under `--night` the rest of the offer was never a candidate. */
const unscored = notANight({ n: nights.length, nights }, covered);
/* THE PRINTED FIGURE ANSWERS TO THE ARITHMETIC (#4506). The night loop pushes one `covered` row per
   night it scored, so the published `covered.length` IS a count of distinct scored nights; a short
   difference or a night the selection never held stops the run. */
coverageIdentity({ n: nights.length, nights }, covered, unscored, { printedScored: covered.length });
console.log(
  `\n  population: ${popBefore.n} offered under ${DIR} · ${nights.length} selected · ${covered.length} scored · movement ${population.status}${ONLY ? ` · --night left ${popBefore.n - nights.length} offered night(s) unread` : ''}${population.reason ? ' — ' + population.reason : ''}`
);
const rl = ruleLine(population);
if (rl) console.log('  ' + rl);
console.log(`  selected but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
const validity = validityLine(VALIDITY);
if (validity) console.log('  ' + validity);
const seamValidity = validityLine(SEAM_VALIDITY);
if (seamValidity) console.log('  seam channel: ' + seamValidity);
console.log('POPULATION ' + JSON.stringify(population));

/* The sample the adoption gate reads: two identical fabricated snapshots, so the object is complete
   and no corpus is touched. */
function verdictSample() {
  const at = '2026-10-22T00:00:00Z';
  const nights = ['2026-08-03', '2026-08-04'];
  const snap = {
    ok: true,
    root: 'uploads/trio',
    reason: null,
    n: nights.length,
    nights,
    digest: null,
    maxCtimeMs: null,
    at,
    rule: String(NIGHT_RE),
    ruleIsDefault: true,
    rejectedNightShaped: [],
    admittedNonNight: []
  };
  return populationVerdict(snap, snap, { tool: 'tools/pat-hrv-windows.mjs', at, evidence: ['tools/pat-hrv-windows.mjs'] });
}
