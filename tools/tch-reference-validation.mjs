/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * See briefs/TCH-REFERENCE-VALIDATION-2026-07-12-BRIEF.md
 * ════════════════════════════════════════════════════════════════════════════ */
/* P6 — validate the reference-free σ (three-cornered-hat) estimator against a TRUE reference.
 *
 * The σ programme exists BECAUSE there is no reference: you cannot measure a device's error
 * without a truth signal, so you triangulate three devices and hope the estimator is sound.
 * Nobody has ever been able to check whether it is.
 *
 * CPAP changes that. Its PLD channel writes MEASURED respiration from a calibrated flow sensor
 * in the therapy path. So on the quad-modal nights we have, for RESPIRATORY RATE:
 *
 *   CPAP RespRate  — measured (ResMed flow sensor)      ← treat as TRUTH
 *   ECG  respRate  — Lomb-Scargle HF peak of NN (H10)   ← estimate
 *   PPG  respRate  — Lomb-Scargle HF peak of PPI (Verity) ← estimate
 *
 * Then:
 *   σ_measured(X) = std(X − CPAP)                      the ACTUAL error, because we have truth
 *   σ_TCH(X)      = threeCorneredHat(CPAP, ECG, PPG)   the REFERENCE-FREE estimate
 *
 * If TCH is sound, σ_TCH ≈ σ_measured. That is the validation the programme could never run.
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
 * writes only to the path in `$OUT`, and the default of that path is under `/tmp`. No default lands in a
 * checkout.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { NIGHT_RE, populationVerdict, producedByOf, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { trioFoldDir } from './trio-dir.mjs';

// ESM-MIGRATION: shed cpapdex-dsp.js's top-level export/import via the single classicify source before
// vm-loading (else "Unexpected token 'export'"). build-core.js is required relative to THIS tool (not
// the stale REPO below), so it always resolves to the real sibling. No-op on classic files.
const DexBuild = createRequire(import.meta.url)('./build-core.js');
/* REPO is THIS TOOL'S OWN CHECKOUT. It used to be a literal `/media/…/GENOME/Michal/Tepna`, a mount
   that does not exist — so every module load ENOENT'd and the tool did nothing but print warnings.
   The comment directly above already called it "the stale REPO below" and routed `build-core.js`
   around it; the DSP loads were left pointing at the dead path anyway. A comment recording a defect
   is not a fix (ENGINE-VERIFICATION §0), and gated now by `tools · source-scan · portability`. */
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/tch-reference-validation.mjs';
const TRIO = trioFoldDir(REPO);

/* Before the absent-input refusal below, which exits 2 on a volume that is not mounted: the
   adoption gate runs this command in CI, where neither volume exists. */
if (process.argv.slice(2).includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample(), null, 2));
  process.exit(0);
}
/* DATA, not code — overridable, and defaulted to where the corpus actually lives on this deployment. */
const EN = process.env.DEX_ECG_NIGHTLY || '/run/media/michal/647A504F7A50205A/Ecg nightly';
/* AN ABSENT INPUT PATH IS NOT A MEASUREMENT. The default below points at a removable volume that
   is not always mounted (and is no longer where the primary checkout lives), so the common failure
   is that the directory simply is not there. Without this, this run printed "no data" and exited 0 — a caller reading the exit
   code sees success, and the output reads as a finding about the data rather than about the path.
   Refuse with exit 2, the convention `tools/hostaxis-estimator-bakeoff.mjs` already uses. This is
   §∅ one layer out: absence must stay visible, never be reported as a value. */
/* ── THE POPULATION REPORT BELONGS TO EVERY EXIT PATH ──────────────────────────────────────────
   The scoring path at the bottom reports the night population. The refusal below did not, and on a
   box without the volume the refusal is the ONLY path that runs — so the wiring this tool carries
   had never run anywhere, and the run said one thing about a mount and nothing about the corpus
   (RESIDUE 2026-10-21-the-reference-validation-population-path-runs-on-no-box-here). ONE printer,
   called from both paths, so the two cannot drift apart again. */
function printPopulation(v, snap) {
  /* A STABILITY VERDICT IS NOT A COVERAGE FIGURE (residue
     `2026-12-08-nine-tools-print-a-stability-verdict-as-a-coverage-figure`). `populationVerdict`
     counts the nights that STAYED in the root between the two snapshots, and never the nights this
     run covered. `tools/tch-multinight.mjs` carries the first repair of this sentence. */
  console.log(`\n  root stability: ${v.status} — ${v.population.checked} of ${v.population.eligible} night(s) stayed in the root through the run${v.reason ? ` · ${v.reason}` : ''}`);
  /* `ruleLine` formats three fields. A refusal has no before/after comparison, so it hands over the
     snapshot's own copies rather than inventing a `result` the run never produced. */
  const rl = ruleLine(v.result ? v : { result: { rule: snap.rule, ruleRejectedNightShaped: snap.rejectedNightShaped, ruleAdmittedNonNight: snap.admittedNonNight } });
  if (rl) console.log(rl);
  /* §🧾 THE OBJECT IS THE API, THE PROSE IS THE EXPLANATION. Both exit paths built and validated
     this verdict and then printed only the sentence, so no reader could take the population
     machine-readably and the `producedBy` identity above reached nobody at all. */
  console.log('POPULATION ' + JSON.stringify(v));
}

/* ONE COVERAGE PRINTER, CALLED BEFORE THE `no data` GUARD, so the refusal and the scoring path
   report the same split and cannot drift apart — the same reason `printPopulation` is one printer.
   An outcome count is never inferred from a subtraction: each night lands in exactly one of the
   three sets at the site that decided it, so `scored + unreadable + noEpoch` equals the walk.
   The per-night `✓`, `!` and `∘` lines above name the nights; this line counts them. */
function printCoverage() {
  const walked = scored.length + unreadable.length + noEpoch.length;
  console.log(`  epoch coverage: ${scored.length} of ${walked} walked night(s) produced an epoch` + ` · ${unreadable.length} unreadable · ${noEpoch.length} with no usable epoch`);
  if (walked !== ONLY.length) {
    console.log(`  ⚠ the walk offered ${ONLY.length} night(s) and ${walked} reached an outcome — the split above is incomplete`);
  }
}

/* AN ABSENT INPUT IS NOT A SMALLER MEASUREMENT. `checked` is 0 and the status is NOT_RUN, the one
   status that says this run examined nothing (§🧾). `eligible` is still readable, because the night
   root is in the checkout, so the report names what a mounted volume would have covered — and the
   report itself is what proves the wiring runs on a box with no volume. */
function refuseWithPopulation(reason) {
  const Verdict = createRequire(import.meta.url)(path.join(REPO, 'verdict.js'));
  const snap = snapshotNights(TRIO, { re: NIGHT_RE });
  const v = Verdict.make({
    gate: 'corpus-population',
    status: 'NOT_RUN',
    scope: 'internal',
    population: { checked: 0, eligible: snap.n, excluded: snap.n },
    criterion: { name: 'nights_added_or_removed', threshold: 0, unit: 'nights', direction: 'lte' },
    result: null,
    evidence: [TOOL, 'tools/corpus-scope.mjs'],
    reason,
    /* THE IDENTITY OF A REFUSAL IS STILL AN IDENTITY. This stamped `commit: null` under a reason
       that was false of every run of it — the night root it reads sits in the checkout, so the tool
       is always inside a git tree. The shared reader answers the commit, and a reason appears only
       when the lookup itself fails. */
    producedBy: producedByOf(TOOL),
    at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`${TOOL}: verdict invalid under verdict.js — ${chk.errors.join(' | ')}`);
  printPopulation(v, snap);
  process.exit(2);
}

if (!fs.existsSync(EN)) {
  console.error(`✗ input path does not exist: ${EN}\n  Set DEX_ECG_NIGHTLY=<dir>, or mount the volume.`);
  refuseWithPopulation(`input path absent (${EN}), so no night was read — set DEX_ECG_NIGHTLY or mount the volume`);
}

const CLIP_MIN = +(process.env.CLIP_MIN || 30); // minutes of each raw signal to analyse
const EPOCH_MIN = 5;

/* ── realm ── */
const noop = () => {};
const el = () => ({
  style: {},
  dataset: {},
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  setAttribute: noop,
  getAttribute: () => null,
  appendChild: noop,
  append: noop,
  removeChild: noop,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop
});
const sb = {
  console,
  setTimeout,
  clearTimeout,
  TextEncoder,
  TextDecoder,
  crypto: globalThis.crypto,
  document: {
    getElementById: () => null,
    createElement: el,
    createTextNode: () => ({}),
    querySelector: () => null,
    querySelectorAll: () => [],
    head: el(),
    body: el(),
    documentElement: el(),
    addEventListener: noop,
    readyState: 'complete'
  },
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop, clear: noop }
};
sb.window = sb;
sb.self = sb;
sb.globalThis = sb;
const ctx = vm.createContext(sb);
ctx.__DEX_NAMESPACED__ = true;
for (const f of [
  'kernel-constants.js',
  'clock.js',
  'crossnight-envelope.js',
  'cpapdex-edf.js',
  'cpapdex-dsp.js',
  'ecgdex-dsp.js',
  'ppgdex-dsp.js',
  'ecgdex-morph.js',
  'ppgdex-morph.js',
  'integrator-tch.js'
]) {
  try {
    vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  } catch (e) {
    console.error('  ! load ' + f + ': ' + e.message);
  }
}
const ECG = ctx.ECGDSP,
  PPG = ctx.PPGDSP,
  EDF = ctx.CpapEdf,
  CD = ctx.CpapDsp;

/* read only the first N minutes of a huge raw file (they are 180–330 MB each) */
function readClip(file, approxBytes) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(approxBytes);
  const n = fs.readSync(fd, buf, 0, approxBytes, 0);
  fs.closeSync(fd);
  let s = buf.subarray(0, n).toString('utf8');
  return s.slice(0, s.lastIndexOf('\n')); // drop the partial last row
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/* §∅: the RUNS sidecar beside each raw stream carries the blanking the samples cannot state — `0` is a
   legal ECG sample and a resting ACC axis. An absent sidecar is validity UNKNOWN for that stream, never
   a clean one, so the tally prints beside the epoch totals. `readClip` takes a PREFIX from offset 0, so
   the sidecar's SAMPLE INDICES still address the clipped text; a span beyond the clip turns into a
   second past the record's end and is harmless. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

/* ── per-night: three respiration series on a shared epoch grid ── */
function night(dateISO) {
  const ymd = dateISO.replace(/-/g, '');
  const out = { date: dateISO };

  // 1 · CPAP — MEASURED respiration (the reference)
  const cdir = path.join(EN, 'CPAP', ymd);
  if (!fs.existsSync(cdir)) return null;
  const pld = fs.readdirSync(cdir).find((f) => /_PLD\.edf$/.test(f));
  if (!pld) return null;
  const b = fs.readFileSync(path.join(cdir, pld));
  const rec = EDF.readEDF(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const rrCh = CD.chan(rec, 'RespRate');
  const prCh = CD.chan(rec, 'Press');
  if (!rrCh || !prCh) return null;
  const cT0 = rec.clock.t0Ms,
    cFs = rrCh.fs;

  // 2 · ECG — Lomb-Scargle HF peak of the NN series
  const ecgF = fs.readdirSync(EN).find((f) => f.includes(ymd) && /_ECG\.txt$/.test(f));
  if (!ecgF) return null;
  const eClip = path.join(EN, ecgF);
  const eRuns = runsOf(eClip, 'ECG');
  const eText = readClip(eClip, CLIP_MIN * 60 * 130 * 60);
  const eRec = eRuns ? ECG.parseECG(eText, { runsText: eRuns }) : ECG.parseECG(eText);
  if (!eRec || !eRec.int16 || !eRec.int16.length) return null;
  // detectPeaks returns a plain array of R-peak SAMPLE INDICES; build the NN series from it.
  const eIdx = ECG.detectPeaks(eRec.int16, ECG.bandpass(eRec.int16, eRec.fs), eRec.fs);
  const eNN = { nn: [], times: [] };
  for (let i = 1; i < eIdx.length; i++) {
    const v = ((eIdx[i] - eIdx[i - 1]) / eRec.fs) * 1000;
    if (v > 300 && v < 2000) {
      eNN.nn.push(v);
      eNN.times.push(eIdx[i] / eRec.fs);
    }
  }
  out.eT0 = eRec.t0Ms;

  // 3 · PPG — same estimator, on the PPI series (independent device)
  const ppgF = fs.readdirSync(EN).find((f) => f.includes(ymd) && /_PPG\.txt$/.test(f));
  if (!ppgF) return null;
  const pClip = path.join(EN, ppgF);
  const pRuns = runsOf(pClip, 'PPG');
  const pText = readClip(pClip, CLIP_MIN * 60 * 135 * 100);
  const pRec = pRuns ? PPG.parsePPG(pText, { runsText: pRuns }) : PPG.parsePPG(pText);
  if (!pRec) return null;
  const pAn = PPG.analyze(pRec); // → { nn, tt, ... } (Malik-corrected PPI)
  const ppi = pAn && pAn.nn && pAn.tt ? { rr: pAn.nn, tt: pAn.tt } : null;
  out.pT0 = pRec.t0Ms;

  // ── shared epoch grid, on the FLOATING clock (all three are Clock-Contract tMs) ──
  const t0 = Math.max(cT0, eRec.t0Ms, pRec.t0Ms);
  const tEnd = t0 + CLIP_MIN * 60000;
  const rows = [];
  for (let e = t0; e + EPOCH_MIN * 60000 <= tEnd; e += EPOCH_MIN * 60000) {
    const e1 = e + EPOCH_MIN * 60000;

    // CPAP: median RespRate over the epoch, mask-on only
    const i0 = Math.max(0, Math.floor(((e - cT0) / 1000) * cFs));
    const i1 = Math.min(rrCh.data.length, Math.ceil(((e1 - cT0) / 1000) * cFs));
    const cv = [];
    for (let i = i0; i < i1; i++) if (prCh.data[i] > 0 && rrCh.data[i] > 4 && rrCh.data[i] < 40) cv.push(rrCh.data[i]);
    if (cv.length < 20) continue;
    const cpap = +mean(cv).toFixed(2);

    // ECG: NN within the epoch → Lomb-Scargle
    const en = [],
      et = [];
    for (let i = 0; i < eNN.nn.length; i++) {
      const tms = eRec.t0Ms + eNN.times[i] * 1000;
      if (tms >= e && tms < e1) {
        en.push(eNN.nn[i]);
        et.push(eNN.times[i]);
      }
    }
    if (en.length < 40) continue;
    const eLs = ECG.lombScargle(en, et);
    if (!eLs || !(eLs.respRate > 5 && eLs.respRate < 35)) continue;

    // PPG: PPI within the epoch → same estimator
    if (!ppi || !ppi.rr || !ppi.tt) continue;
    const pn = [],
      pt = [];
    for (let i = 0; i < ppi.rr.length; i++) {
      const tms = pRec.t0Ms + ppi.tt[i] * 1000;
      if (tms >= e && tms < e1) {
        pn.push(ppi.rr[i]);
        pt.push(ppi.tt[i]);
      }
    }
    if (pn.length < 40) continue;
    // NB: PPGDSP.lombScargle returns {vlf,lf,hf,totalPower,lfhf,lfnu,hfnu} — it never tracks the HF
    // PEAK FREQUENCY, so it cannot yield respRate (which is exactly why PpgDex's epochs hardcode
    // respRate:null). ECGDSP's version does (respRate = peakF*60). Use the SAME estimator on both
    // interbeat series, so any difference is DEVICE error, not method error — which is what TCH needs.
    const pLs = ECG.lombScargle(pn, pt);
    if (!pLs || !(pLs.respRate > 5 && pLs.respRate < 35)) continue;

    rows.push({ tMs: e, cpap, ecg: eLs.respRate, ppg: pLs.respRate });
  }
  out.rows = rows;
  return out;
}

/* ── run ── */
/* ONE walk, and the walk is the population. The `^2026-` rule is this tool's own and it stays:
   a wider rule here would report a population the run never scored, and re-scoring the published
   figures is not a side effect a rename of a constant gets to have.
   (RESIDUE 2026-10-21-forty-one-corpus-enumerators-report-no-population)

   🔴 WHAT CHANGED IS THAT THE RULE NOW SAYS WHAT IT COST, every run, on its own line — residue
   `2026-10-21-the-reference-validation-night-filter-is-pinned-to-one-year`. Before this the rule
   ran inside the walk, so the verdict's `eligible` WAS the narrowed set and a refused night left
   no trace anywhere. Measured 2026-10-21 over `uploads/trio`: 147 directories, 147 night-shaped,
   147 under 2026, so the rule refuses nothing today. That is a measurement and not a reason to
   drop it — the line reads `none` until the day it does not. */
const popBefore = snapshotNights(TRIO, { re: NIGHT_RE });
const DATES = popBefore.nights;
const ONLY = process.env.ONLY ? [process.env.ONLY] : DATES;
const all = [];
/* ── A COUNT OF EPOCHS IS NOT A COUNT OF NIGHTS ────────────────────────────────────────────────
   Residue `2026-12-08-the-tch-validation-run-prints-epochs-with-no-night-population`. The repair
   above took the coverage claim OFF the root-stability sentence, which was right, and left this
   run with no coverage figure at all: a `total epochs` figure reads the same over one night of the
   185 in this root as over all 185. The three outcomes of the walk are counted here, where the
   walk knows them. */
const scored = [];
const unreadable = [];
const noEpoch = [];
for (const d of ONLY) {
  let r = null;
  try {
    r = night(d);
  } catch (e) {
    console.log(`  ! ${d}: ${e.message}`);
    unreadable.push(d);
    continue;
  }
  if (!r || !r.rows || !r.rows.length) {
    console.log(`  ∘ ${d}: no usable epochs`);
    noEpoch.push(d);
    continue;
  }
  scored.push(d);
  console.log(
    `  ✓ ${d}: ${r.rows.length} epochs  (CPAP ${mean(r.rows.map((x) => x.cpap)).toFixed(1)} · ECG ${mean(r.rows.map((x) => x.ecg)).toFixed(1)} · PPG ${mean(r.rows.map((x) => x.ppg)).toFixed(1)} br/min)`
  );
  all.push(...r.rows);
}
const population = populationVerdict(popBefore, snapshotNights(TRIO, { re: NIGHT_RE }), { tool: TOOL, evidence: [TOOL] });
printPopulation(population, popBefore);
printCoverage();
if (process.env.ONLY) console.log(`  ONLY=${process.env.ONLY} narrowed this run to 1 of ${popBefore.n} night(s) in the root.`);

/* A PRESENT INPUT PATH HOLDING NO READABLE RECORDING IS STILL AN ABSENT INPUT. The guard above
   tests whether the directory EXISTS, and a mounted-but-empty volume, a wrong directory or a
   volume holding another year passes it — then every night reads `no usable epochs` and this
   branch printed `no data` and exited 0. The comment on that guard already named the hazard
   ("a caller reading the exit code sees success") and only the missing-directory half was fixed.
   Measured 2026-10-22: an empty directory in DEX_ECG_NIGHTLY walked all 147 nights and exited 0.
   RESIDUE 2026-10-22-a-present-but-empty-input-path-still-exits-zero. */
if (!all.length) {
  console.log(`\n  no data — 0 usable epoch(s) over ${ONLY.length} night(s); the input path holds no readable recording for them`);
  process.exit(2);
}

fs.writeFileSync(process.env.OUT || '/tmp/p6.json', JSON.stringify(all));
console.log(`\n  total epochs: ${all.length}`);
const validity = validityLine(VALIDITY);
if (validity) console.log('  ' + validity);

/* THE CORPUS-FREE SAMPLE THE ADOPTION GATE RUNS. Two identical fabricated snapshots, so the object
   is complete, the movement criterion is met, and no corpus is touched — CI mounts none
   (`docs/VERDICT-CONTRACT.md`: an `emits.cmd` must be cheap and corpus-free). The rule below is the
   rule this tool really walks with, so the sample cannot claim a population shape the run does not
   use. */
function verdictSample() {
  const at = '2026-10-26T00:00:00Z';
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
  return populationVerdict(snap, snap, { tool: TOOL, at, evidence: [TOOL] });
}
