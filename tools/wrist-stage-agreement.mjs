// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/**
 * wrist-stage-agreement — should PpgDex publish sleep stages, and under which motion treatment?
 * Runs the design frozen in `briefs/WRIST-STAGER-AGREEMENT-2026-11-29-BRIEF.md` §4–§5.
 *
 * WHY. `MULTI-SENSOR-DERIVATIONS-FOLLOWUPS-2026-07-18` §6 leaves one remainder: the wrist leg. The
 * shipped stager `ECGDSP.stageSleep` consumes exactly the fields a PpgDex epoch carries, and PpgDex
 * publishes no stages. §6 measured on a synthetic that the naive wiring FABRICATES REM, because the
 * stager's veto is the absolute `m >= 60` and PpgDex motion is 0..1. This tool measures the three
 * motion treatments on the real corpus against the frozen rule in §5.
 *
 * 🔴 THE CHEST HYPNOGRAM IS THE COMPARATOR, NEVER GROUND TRUTH. There is no PSG here, so every
 * number this tool prints is CONCORDANCE BETWEEN TWO UNVALIDATED STAGERS. No number may be reported
 * as wrist accuracy, and a low kappa does not locate the error on the wrist.
 *
 * It reads the already-computed trio node-exports and RE-RUNS NO DSP, so it moves no bundle and no
 * manifestHash. The only DSP surface it calls is the shipped `stageSleep`, in a vm realm.
 *
 *   node tools/wrist-stage-agreement.mjs --selftest          the pure legs, no corpus
 *   node tools/wrist-stage-agreement.mjs --trio <dir>        run, print the report
 *   node tools/wrist-stage-agreement.mjs --trio <dir> --json print the tepna.verdict/1 object
 */
import vm from 'node:vm';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, snapshotNights } from './corpus-scope-core.mjs';

const require_ = createRequire(import.meta.url);
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const Verdict = require_(join(ROOT, 'verdict.js'));
const TOOL = 'tools/wrist-stage-agreement.mjs';
const BRIEF = 'briefs/WRIST-STAGER-AGREEMENT-2026-11-29-BRIEF.md';

/* The refusal fires for the CLI ONLY: `process.argv` belongs to whoever runs, and a module-scope
   read would refuse the IMPORTER's flags — the suite's own `--jobs=auto` among them. */
const IS_CLI = isCliEntry(import.meta.url);
const ARGV_SPEC = { boolean: ['--selftest', '--json', '--verdict-sample', '--help', '-h'], valued: ['--trio', '--limit'] };
if (IS_CLI) refuseUnknownArgvOrExit(process.argv.slice(2), ARGV_SPEC, { tool: 'wrist-stage-agreement' });

/* ── the frozen constants of §4–§5. Changing one invalidates the pre-state. ───────────────── */
export const PAIR_TOL_MS = 150_000; // half of the 5-min epoch grid
export const KAPPA_SHIP = 0.4; // Landis-Koch "fair to moderate"
export const REM_SHARE_LO = 0.5;
export const REM_SHARE_HI = 2.0;
export const H1_NIGHT_SHARE = 2 / 3;
export const MIN_NIGHTS = 10;
export const MIN_PAIRED_EPOCHS = 500;
export const ARMS = ['none', 'raw', 'normalised'];
/* The stager's two motion gates, read from `ecgdex-dsp.js` `stageSleep` and NOT re-derived here:
   `m >= 60` is the Wake veto, `m >= 35` the narrower REM veto. They are mirrored for the CENSUS
   only — the arms call the shipped stager, which applies its own. */
export const GATE_WAKE = 60;
export const GATE_REM_VETO = 35;
export const STAGES = ['Wake', 'REM', 'Light', 'Deep'];

/* ── pure numerics. A refusal is null, never 0 (CLAUDE.md §∅). ─────────────────────────────── */
export function median(a) {
  const v = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
export function quantile(a, p) {
  const v = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.floor(v.length * p))];
}

/* ── ARM C · the stager's own convention, mirrored ─────────────────────────────────────────────
   `epochMotion` normalises chest motion median → 0, p95 → 100, clamped. That transform cannot be
   CALLED here: it takes raw ACC, and the wrist index is already computed. So it is mirrored, and
   the formula is pinned by a known-answer leg in `selftest`.
   A null index stays null — "no accelerometer observed this epoch" is not "the body was still". */
export function normaliseToStagerScale(vals) {
  const known = vals.filter((v) => v != null && Number.isFinite(v));
  const floor = median(known);
  if (floor == null) return vals.map(() => null);
  const span = Math.max(quantile(known, 0.95) - floor, 1e-6);
  return vals.map((v) => (v == null || !Number.isFinite(v) ? null : +Math.max(0, Math.min(100, ((v - floor) / span) * 100)).toFixed(1)));
}

/* ── Cohen's kappa over a pooled confusion matrix (rows = chest, cols = wrist) ─────────────────
   A single-class matrix has pe == 1 and no kappa to report: null, never 0 or 1. */
export function kappaOf(matrix, labels) {
  const n = labels.length;
  let N = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) N += matrix[i][j];
  if (!N) return { kappa: null, po: null, n: 0, reason: 'no paired epochs' };
  let agree = 0;
  for (let i = 0; i < n; i++) agree += matrix[i][i];
  const po = agree / N;
  let pe = 0;
  for (let i = 0; i < n; i++) {
    let row = 0,
      col = 0;
    for (let j = 0; j < n; j++) {
      row += matrix[i][j];
      col += matrix[j][i];
    }
    pe += (row / N) * (col / N);
  }
  if (1 - pe < 1e-12) return { kappa: null, po: +po.toFixed(4), n: N, reason: 'expected agreement is 1 — one class only' };
  return { kappa: +((po - pe) / (1 - pe)).toFixed(4), po: +po.toFixed(4), pe: +pe.toFixed(4), n: N, reason: null };
}

export function emptyMatrix(labels) {
  return labels.map(() => labels.map(() => 0));
}

/* ── the vm realm. Only the SHIPPED stager is called; nothing is patched. ───────────────────── */
export function loadStager() {
  const DexBuild = require_(join(ROOT, 'tools/build-core.js'));
  const noop = () => {};
  const s = {
    console: { log: noop, warn: noop, error: noop },
    Math,
    Date,
    JSON,
    isNaN,
    isFinite,
    parseFloat,
    parseInt,
    Number,
    String,
    Object,
    Array,
    RegExp,
    Error,
    TypeError,
    Map,
    Set,
    TextDecoder,
    Uint8Array,
    Int8Array,
    Int16Array,
    Int32Array,
    Float32Array,
    Float64Array,
    performance,
    setTimeout,
    clearTimeout,
    addEventListener: noop,
    removeEventListener: noop
  };
  s.window = s;
  s.self = s;
  s.globalThis = s;
  const el = () => ({ style: {}, setAttribute: noop, appendChild: noop, textContent: '', id: '' });
  s.document = {
    addEventListener: noop,
    removeEventListener: noop,
    createElement: el,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    head: el(),
    body: el(),
    documentElement: el()
  };
  const ctx = vm.createContext(s);
  for (const f of ['clock.js', 'kernel-constants.js', 'ecgdex-dsp.js']) {
    vm.runInContext(DexBuild.classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  }
  const ECG = ctx.ECGDSP || ctx.ECGDex;
  if (!ECG || typeof ECG.stageSleep !== 'function') throw new Error('wrist-stage-agreement: ECGDSP.stageSleep did not load into the realm');
  return ECG.stageSleep;
}

/* ── ONE night: pair the two nodes' epochs on absolute wall-clock ms ──────────────────────────
   Each node's `tMin` is relative to its OWN `recording.startEpochMs`, so a tMin-to-tMin join would
   silently shift the hypnograms by the start offset between the two devices. */
export function pairEpochs(chestExport, wristExport, { tolMs = PAIR_TOL_MS } = {}) {
  const cRec = chestExport.recording || {};
  const wRec = wristExport.recording || {};
  const cTs = chestExport.timeseries || {};
  const wTs = wristExport.timeseries || {};
  const cStages = cTs.sleepStages || [];
  const wEpochs = wTs.epochs || [];
  if (cRec.startEpochMs == null || wRec.startEpochMs == null) return { pairs: [], reason: 'a node carries no startEpochMs — the two grids cannot be placed on one axis' };
  if (!cStages.length) return { pairs: [], reason: 'the chest export carries no sleepStages' };
  if (!wEpochs.length) return { pairs: [], reason: 'the wrist export carries no epochs' };
  const chest = cStages.map((s) => ({ tMs: cRec.startEpochMs + s.tMin * 60000, stage: s.stage == null ? null : s.stage }));
  const wrist = wEpochs.map((e) => ({ tMs: wRec.startEpochMs + e.tMin * 60000, e }));
  const pairs = [];
  let unpaired = 0;
  for (const w of wrist) {
    let best = null,
      bestD = Infinity;
    for (const c of chest) {
      const d = Math.abs(c.tMs - w.tMs);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best && bestD <= tolMs) pairs.push({ chestStage: best.stage, wrist: w.e, dMs: bestD });
    else unpaired += 1;
  }
  return { pairs, unpaired, chestEpochs: chest.length, wristEpochs: wrist.length, reason: null };
}

/* ── ONE night, ONE arm: stage the wrist epochs with the shipped stager ───────────────────────
   A null motion index hands the stager `undefined`, which takes its documented `m == null` branch.
   It is NEVER coerced to 0: absence of an observation is not evidence of stillness. */
export function stageWrist(stageSleep, wristEpochs, arm) {
  const epochs = wristEpochs.map((e) => ({ tMin: e.tMin, hr: e.hr, rmssd: e.rmssd, lfhf: e.lfhf }));
  let motionByTMin = null;
  if (arm === 'raw' || arm === 'normalised') {
    const raw = wristEpochs.map((e) => (e.motionIndex == null ? null : e.motionIndex));
    const vals = arm === 'raw' ? raw : normaliseToStagerScale(raw);
    motionByTMin = new Map();
    for (let i = 0; i < wristEpochs.length; i++) if (vals[i] != null) motionByTMin.set(wristEpochs[i].tMin.toFixed(1), vals[i]);
  }
  const out = stageSleep(epochs, motionByTMin);
  const byTMin = new Map();
  for (const o of out) byTMin.set(o.tMin, o.stage == null ? null : o.stage);
  /* WHY A CENSUS AND NOT AN INFERENCE. Two arms reporting the same minutes is consistent with an
     inert motion map AND with a map that fires and changes nothing. Counting the epochs that reach
     each gate separates the two, so "the veto never fires" is measured rather than deduced. */
  const census = { withMotion: 0, nullMotion: 0, reachWake: 0, reachRemVeto: 0 };
  for (const e of wristEpochs) {
    const v = motionByTMin ? motionByTMin.get(e.tMin.toFixed(1)) : undefined;
    if (v == null) census.nullMotion += 1;
    else {
      census.withMotion += 1;
      if (v >= GATE_WAKE) census.reachWake += 1;
      if (v >= GATE_REM_VETO) census.reachRemVeto += 1;
    }
  }
  return { byTMin, census };
}

export function stageMinutes(stages) {
  const m = {};
  for (const s of STAGES) m[s] = 0;
  let unstaged = 0;
  for (const s of stages) {
    if (s == null) unstaged += 5;
    else if (m[s] != null) m[s] += 5;
  }
  return { minutes: m, unstagedMin: unstaged };
}

/* ── the corpus walk ─────────────────────────────────────────────────────────────────────────── */
export function collect(trioDir, stageSleep, { limit = null } = {}) {
  const at = new Date().toISOString();
  const snap = snapshotNights(trioDir, { at });
  const nights = [];
  let skipped = [];
  const names = readdirSync(trioDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const night of names) {
    if (limit != null && nights.length >= limit) break;
    const dir = join(trioDir, night);
    const files = readdirSync(dir);
    const cf = files.find((f) => /^ECGDex_.*\.node-export\.json$/.test(f));
    const wf = files.find((f) => /^PpgDex_.*\.node-export\.json$/.test(f));
    if (!cf || !wf) {
      skipped.push({ night, reason: !cf && !wf ? 'neither node exported' : !cf ? 'no ECGDex export' : 'no PpgDex export' });
      continue;
    }
    let chestExport, wristExport;
    try {
      chestExport = JSON.parse(readFileSync(join(dir, cf), 'utf8'));
      wristExport = JSON.parse(readFileSync(join(dir, wf), 'utf8'));
    } catch (e) {
      skipped.push({ night, reason: 'an export did not parse: ' + String(e && e.message).slice(0, 80) });
      continue;
    }
    const p = pairEpochs(chestExport, wristExport);
    if (!p.pairs.length) {
      skipped.push({ night, reason: p.reason || 'no epoch paired within the tolerance' });
      continue;
    }
    const row = { night, chestEpochs: p.chestEpochs, wristEpochs: p.wristEpochs, unpaired: p.unpaired, paired: 0, chestUnstaged: 0, arms: {} };
    const wristStaged = {};
    const wristCensus = {};
    for (const arm of ARMS) {
      const r = stageWrist(
        stageSleep,
        p.pairs.map((x) => x.wrist),
        arm
      );
      wristStaged[arm] = r.byTMin;
      wristCensus[arm] = r.census;
    }
    for (const arm of ARMS) {
      const matrix = emptyMatrix(STAGES);
      const chestSeq = [];
      const wristSeq = [];
      let paired = 0,
        chestUnstaged = 0,
        wristUnstaged = 0;
      for (const pr of p.pairs) {
        const cs = pr.chestStage;
        const ws = wristStaged[arm].get(pr.wrist.tMin) ?? null;
        chestSeq.push(cs);
        wristSeq.push(ws);
        /* A refused stage on either side leaves the agreement denominator. Scoring a refusal as a
           class would turn "nothing could classify this epoch" into an agreement or a disagreement,
           and both are fabrications. */
        if (cs == null) {
          chestUnstaged += 1;
          continue;
        }
        if (ws == null) {
          wristUnstaged += 1;
          continue;
        }
        const i = STAGES.indexOf(cs),
          j = STAGES.indexOf(ws);
        if (i < 0 || j < 0) continue;
        matrix[i][j] += 1;
        paired += 1;
      }
      const k = kappaOf(matrix, STAGES);
      row.arms[arm] = {
        matrix,
        paired,
        chestUnstagedEpochs: chestUnstaged,
        wristUnstagedEpochs: wristUnstaged,
        kappa: k.kappa,
        po: k.po,
        chest: stageMinutes(chestSeq),
        wrist: stageMinutes(wristSeq),
        motionCensus: wristCensus[arm]
      };
      row.paired = Math.max(row.paired, paired);
      row.chestUnstaged = chestUnstaged;
    }
    nights.push(row);
  }
  const population = populationVerdict(snap, snap, { tool: TOOL, at, evidence: [TOOL] });
  return { trioDir, nights, skipped, population, at };
}

/* ── the pooled answer and the three frozen hypotheses ──────────────────────────────────────── */
export function study(c) {
  const pooled = {};
  for (const arm of ARMS) {
    const matrix = emptyMatrix(STAGES);
    let chestRem = 0,
      wristRem = 0,
      chestSleep = 0,
      wristSleep = 0,
      paired = 0;
    for (const n of c.nights) {
      const a = n.arms[arm];
      if (!a) continue;
      for (let i = 0; i < STAGES.length; i++) for (let j = 0; j < STAGES.length; j++) matrix[i][j] += a.matrix[i][j];
      paired += a.paired;
      chestRem += a.chest.minutes.REM;
      wristRem += a.wrist.minutes.REM;
      for (const s of STAGES) {
        chestSleep += a.chest.minutes[s];
        wristSleep += a.wrist.minutes[s];
      }
    }
    const census = { withMotion: 0, nullMotion: 0, reachWake: 0, reachRemVeto: 0 };
    for (const n of c.nights) {
      const mc = n.arms[arm] && n.arms[arm].motionCensus;
      if (!mc) continue;
      for (const k2 of Object.keys(census)) census[k2] += mc[k2];
    }
    const k = kappaOf(matrix, STAGES);
    pooled[arm] = {
      matrix,
      motionCensus: census,
      pairedEpochs: paired,
      kappa: k.kappa,
      po: k.po,
      kappaReason: k.reason,
      chestRemMin: chestRem,
      wristRemMin: wristRem,
      chestRemShare: chestSleep ? +(chestRem / chestSleep).toFixed(4) : null,
      wristRemShare: wristSleep ? +(wristRem / wristSleep).toFixed(4) : null
    };
  }
  const nNights = c.nights.length;
  const totalPaired = pooled.normalised.pairedEpochs;
  const underpowered = nNights < MIN_NIGHTS || totalPaired < MIN_PAIRED_EPOCHS;

  /* H1 — arm B reports MORE REM than arm C on >= 2/3 of the paired nights. */
  let h1More = 0,
    h1Cmp = 0;
  for (const n of c.nights) {
    const b = n.arms.raw,
      cc = n.arms.normalised;
    if (!b || !cc) continue;
    h1Cmp += 1;
    if (b.wrist.minutes.REM > cc.wrist.minutes.REM) h1More += 1;
  }
  const h1Share = h1Cmp ? +(h1More / h1Cmp).toFixed(4) : null;
  const H1 = {
    name: 'the §6 trap reproduces: raw 0..1 motion stages MORE REM than the normalised arm',
    nightsCompared: h1Cmp,
    nightsRawHigher: h1More,
    share: h1Share,
    threshold: +H1_NIGHT_SHARE.toFixed(4),
    call: underpowered ? 'UNDERPOWERED' : h1Share == null ? 'NOT_RUN' : h1Share >= H1_NIGHT_SHARE ? 'CONFIRMED' : 'NOT_CONFIRMED'
  };

  /* H2 — pooled kappa, arm C over arm B. */
  const kB = pooled.raw.kappa,
    kC = pooled.normalised.kappa;
  const H2 = {
    name: 'the normalisation raises pooled agreement over the raw arm',
    kappa_raw: kB,
    kappa_normalised: kC,
    call: underpowered ? 'UNDERPOWERED' : kB == null || kC == null ? 'NOT_RUN' : kC > kB ? 'CONFIRMED' : 'NOT_CONFIRMED'
  };

  /* H3 — the ship criterion. BOTH legs, on arm C. */
  const share = pooled.normalised.chestRemShare && pooled.normalised.wristRemShare != null ? pooled.normalised.wristRemShare / pooled.normalised.chestRemShare : null;
  const kappaLeg = kC != null && kC >= KAPPA_SHIP;
  const remLeg = share != null && share >= REM_SHARE_LO && share <= REM_SHARE_HI;
  const H3 = {
    name: 'the ship criterion for a PpgDex sleep block: pooled kappa >= 0.40 AND the wrist REM share within [0.5x, 2x] the chest share',
    kappa_normalised: kC,
    kappa_threshold: KAPPA_SHIP,
    kappa_leg: kC == null ? null : kappaLeg,
    rem_share_ratio: share == null ? null : +share.toFixed(4),
    rem_share_band: [REM_SHARE_LO, REM_SHARE_HI],
    rem_leg: share == null ? null : remLeg,
    call: underpowered ? 'UNDERPOWERED' : kC == null || share == null ? 'NOT_RUN' : kappaLeg && remLeg ? 'MET' : 'NOT_MET'
  };
  return { pooled, nNights, totalPaired, underpowered, H1, H2, H3 };
}

export function verdictFor(c, s, { commit = null, at = new Date().toISOString() } = {}) {
  const hyps = [s.H1, s.H2, s.H3];
  const decided = hyps.filter((h) => !['UNDERPOWERED', 'NOT_RUN'].includes(h.call));
  const notRun = hyps.filter((h) => h.call === 'NOT_RUN');
  /* Shrike 452 A3 — the status follows the CALLS, not only decidedness. The criterion is the H3 ship
     criterion, so a NOT_MET H3 is a FAIL. Before, it read PASS and the run exited 0. */
  const status = s.underpowered ? 'UNDERPOWERED' : s.H3.call === 'NOT_MET' ? 'FAIL' : decided.length === hyps.length ? 'PASS' : 'SHORTFALL';
  const fmt = (x) => (x == null ? 'null' : String(x));
  const reason =
    status === 'UNDERPOWERED'
      ? `${s.nNights} nights and ${s.totalPaired} paired epochs — under the §5 floor of ${MIN_NIGHTS} nights and ${MIN_PAIRED_EPOCHS} epochs`
      : status === 'FAIL'
        ? `the ship criterion is NOT_MET on the normalised arm: kappa ${fmt(s.H3.kappa_normalised)} against ${KAPPA_SHIP} (leg ${fmt(s.H3.kappa_leg)}), wrist/chest REM share ratio ${fmt(s.H3.rem_share_ratio)} against [${REM_SHARE_LO}, ${REM_SHARE_HI}] (leg ${fmt(s.H3.rem_leg)})`
        : status === 'SHORTFALL'
          ? `${notRun.length} of ${hyps.length} hypotheses NOT_RUN: ${notRun.map((h) => h.name).join('; ')}`
          : null;
  return {
    schema: 'tepna.verdict/1',
    gate: 'wrist-stage-agreement',
    status,
    scope: 'internal',
    /* Shrike 452 A2 — the population is the NIGHTS the kappa was computed over, never the hypotheses. */
    population: { checked: s.nNights, eligible: s.nNights + c.skipped.length, excluded: c.skipped.length },
    criterion: { name: 'pooled_cohens_kappa_chest_vs_wrist_normalised_motion', threshold: KAPPA_SHIP, unit: 'kappa', direction: 'gte' },
    result: {
      comparator: 'the ECGDex chest hypnogram — a COMPARATOR, never ground truth; there is no PSG in this corpus, so this is concordance between two unvalidated stagers',
      nights_paired: s.nNights,
      nights_skipped: c.skipped.length,
      paired_epochs: s.totalPaired,
      min_nights: MIN_NIGHTS,
      min_paired_epochs: MIN_PAIRED_EPOCHS,
      arms: Object.fromEntries(
        ARMS.map((a) => [
          a,
          {
            kappa: s.pooled[a].kappa,
            observed_agreement: s.pooled[a].po,
            paired_epochs: s.pooled[a].pairedEpochs,
            wrist_rem_min: s.pooled[a].wristRemMin,
            chest_rem_min: s.pooled[a].chestRemMin,
            wrist_rem_share: s.pooled[a].wristRemShare,
            chest_rem_share: s.pooled[a].chestRemShare,
            motion_epochs_with_a_value: s.pooled[a].motionCensus.withMotion,
            motion_epochs_null: s.pooled[a].motionCensus.nullMotion,
            epochs_reaching_the_wake_veto: s.pooled[a].motionCensus.reachWake,
            epochs_reaching_the_rem_veto: s.pooled[a].motionCensus.reachRemVeto
          }
        ])
      ),
      hypotheses: { H1: s.H1, H2: s.H2, H3: s.H3 },
      hypotheses_decided: decided.length,
      ships_ppgdex_sleep_block: s.H3.call === 'MET',
      population_scope: c.population ?? null
    },
    evidence: [TOOL, BRIEF, '<trio>/<night>/ECGDex_*.node-export.json', '<trio>/<night>/PpgDex_*.node-export.json'],
    reason,
    producedBy: { tool: TOOL, commit, ...(commit ? {} : { commitReason: 'not run inside a git tree' }) },
    at
  };
}

function headCommit() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function pct(x) {
  return x == null ? '—' : (x * 100).toFixed(1) + ' %';
}

export function report(c, s, v) {
  const L = [];
  L.push('WRIST STAGE AGREEMENT — ' + BRIEF);
  L.push('');
  L.push('THE CHEST HYPNOGRAM IS THE COMPARATOR, NEVER GROUND TRUTH. No PSG in this corpus, so every');
  L.push('number below is concordance between two unvalidated stagers, not wrist accuracy.');
  L.push('');
  L.push(`nights paired ${s.nNights} · skipped ${c.skipped.length} · paired epochs ${s.totalPaired}`);
  L.push('');
  L.push('arm           kappa   agree        N    wrist REM   chest REM   wrist share  chest share');
  for (const a of ARMS) {
    const p = s.pooled[a];
    L.push(
      `${a.padEnd(13)} ${(p.kappa == null ? '—' : p.kappa.toFixed(4)).padStart(6)}  ${pct(p.po).padStart(7)}  ${String(p.pairedEpochs).padStart(7)}  ${String(p.wristRemMin + ' min').padStart(10)}  ${String(p.chestRemMin + ' min').padStart(10)}  ${pct(p.wristRemShare).padStart(11)}  ${pct(p.chestRemShare).padStart(11)}`
    );
  }
  L.push('');
  L.push('THE VETO CENSUS — how many epochs reach each of the stager`s two motion gates');
  L.push('arm           motion value   null   >= 60 (Wake)   >= 35 (REM veto)');
  for (const a of ARMS) {
    const m = s.pooled[a].motionCensus;
    L.push(`${a.padEnd(13)} ${String(m.withMotion).padStart(12)}  ${String(m.nullMotion).padStart(5)}  ${String(m.reachWake).padStart(13)}  ${String(m.reachRemVeto).padStart(16)}`);
  }
  L.push('');
  for (const h of [s.H1, s.H2, s.H3]) L.push(`${h.call.padEnd(14)} ${h.name}`);
  L.push('');
  L.push(`H1 raw-higher on ${s.H1.nightsRawHigher} of ${s.H1.nightsCompared} nights (share ${s.H1.share}, floor ${s.H1.threshold})`);
  L.push(`H3 kappa ${s.H3.kappa_normalised} vs ${KAPPA_SHIP} · REM share ratio ${s.H3.rem_share_ratio} in [${REM_SHARE_LO}, ${REM_SHARE_HI}]`);
  L.push('');
  L.push(`CONSEQUENCE (§5, pre-committed): PpgDex ${s.H3.call === 'MET' ? 'PUBLISHES' : 'DOES NOT PUBLISH'} a sleep block.`);
  L.push('');
  L.push(`verdict ${v.status} · checked ${v.population.checked} of ${v.population.eligible}`);
  if (c.skipped.length) {
    const by = new Map();
    // absence-ok: a tally, not a measurement — a reason seen for the first time has genuinely been counted zero times, and `?? null` would make the increment NaN.
    for (const sk of c.skipped) by.set(sk.reason, (by.get(sk.reason) ?? 0) + 1);
    L.push('');
    L.push('skipped nights, by reason:');
    for (const [r, n] of [...by].sort((x, y) => y[1] - x[1])) L.push(`  ${String(n).padStart(4)}  ${r}`);
  }
  return L.join('\n');
}

/* ── known answers. No corpus is read. ───────────────────────────────────────────────────────── */
function selftest() {
  let fails = 0;
  /* The helper counts. A TYPED total cannot fall when an assertion is deleted (selftest-all.mjs). */
  let legs = 0;
  const ok = (what, got, want) => {
    legs += 1;
    const g = JSON.stringify(got),
      w = JSON.stringify(want);
    if (g === w) console.log(`  ok   ${what}`);
    else {
      fails += 1;
      console.log(`  FAIL ${what}\n       got  ${g}\n       want ${w}`);
    }
  };

  ok('median of an even list', median([4, 1, 3, 2]), 2.5);
  ok('median of nothing is null, never 0', median([]), null);
  ok('a quantile of nothing is null', quantile([], 0.95), null);

  /* ARM C's transform, pinned against `epochMotion`'s documented convention. */
  const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const n9 = normaliseToStagerScale(nine);
  ok('the median maps to 0', n9[4], 0);
  ok('values at or below the median clamp to 0, never negative', [n9[0], n9[3]], [0, 0]);
  ok('p95 and above map to 100', [n9[8], normaliseToStagerScale([0, 0, 0, 50])[3]], [100, 100]);
  ok('a null index stays null through the normalisation', normaliseToStagerScale([0.1, null, 0.9])[1], null);
  ok('an all-null series normalises to all null, not to zeros', normaliseToStagerScale([null, null]), [null, null]);
  ok('a flat series does not divide by zero', normaliseToStagerScale([5, 5, 5]), [0, 0, 0]);

  /* kappa. */
  const perfect = [
    [10, 0, 0, 0],
    [0, 10, 0, 0],
    [0, 0, 10, 0],
    [0, 0, 0, 10]
  ];
  ok('a diagonal matrix is kappa 1', kappaOf(perfect, STAGES).kappa, 1);
  const chance = [
    [5, 5, 0, 0],
    [5, 5, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  ok('a chance matrix is kappa 0 with observed agreement 50 %', [kappaOf(chance, STAGES).kappa, kappaOf(chance, STAGES).po], [0, 0.5]);
  ok('an empty matrix REFUSES with its reason, rather than reporting 0', [kappaOf(emptyMatrix(STAGES), STAGES).kappa, kappaOf(emptyMatrix(STAGES), STAGES).n], [null, 0]);
  const oneClass = [
    [20, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  ok('one class only has no kappa to report — null, never 1', kappaOf(oneClass, STAGES).kappa, null);

  /* Pairing on absolute wall-clock ms, not on tMin. */
  const mk = (start, arr, key) => ({ recording: { startEpochMs: start }, timeseries: key === 'stages' ? { sleepStages: arr } : { epochs: arr } });
  const chest = mk(
    1000 * 60 * 10,
    [
      { tMin: 0, stage: 'Wake' },
      { tMin: 5, stage: 'Light' }
    ],
    'stages'
  );
  const wristSame = mk(1000 * 60 * 10, [{ tMin: 0 }, { tMin: 5 }], 'epochs');
  ok(
    'two grids on the same start pair exactly',
    pairEpochs(chest, wristSame).pairs.map((p) => [p.chestStage, p.dMs]),
    [
      ['Wake', 0],
      ['Light', 0]
    ]
  );
  /* The device starts differ by 20 min: a tMin-to-tMin join would pair epoch 0 with epoch 0 and
     shift the whole hypnogram. On the wall clock, nothing pairs inside the tolerance. */
  const wristLate = mk(1000 * 60 * 30, [{ tMin: 0 }, { tMin: 5 }], 'epochs');
  ok('a 20-min start offset pairs NOTHING inside the tolerance, rather than pairing by tMin', [pairEpochs(chest, wristLate).pairs.length, pairEpochs(chest, wristLate).unpaired], [0, 2]);
  ok(
    'an export with no startEpochMs refuses with a named reason',
    pairEpochs({ recording: {}, timeseries: { sleepStages: [] } }, wristSame).reason,
    'a node carries no startEpochMs — the two grids cannot be placed on one axis'
  );
  ok('a chest export with no sleepStages refuses with its own reason', pairEpochs(mk(0, [], 'stages'), wristSame).reason, 'the chest export carries no sleepStages');

  ok('stage minutes count 5 min an epoch and keep the unstaged span separate', stageMinutes(['Wake', 'Wake', null, 'REM']), { minutes: { Wake: 10, REM: 5, Light: 0, Deep: 0 }, unstagedMin: 5 });

  /* The three arms over a planted night, through the SHIPPED stager. Every 5th epoch moves, and the
     moving epochs carry the REM signature — the §6 plant, on both motion scales at once. */
  const stageSleep = loadStager();
  const ep = [];
  for (let i = 0; i < 60; i++) {
    const moving = i % 5 === 0;
    ep.push({ tMin: i * 5, hr: moving ? 72 : 58, rmssd: moving ? 18 : 40, lfhf: moving ? 2.6 : 0.6, motionIndex: moving ? 0.62 : 0.03 });
  }
  const raw = stageWrist(stageSleep, ep, 'raw').byTMin;
  const norm = stageWrist(stageSleep, ep, 'normalised').byTMin;
  const remOf = (m) => [...m.values()].filter((v) => v === 'REM').length;
  ok('on a 0..1 scale the absolute veto never fires, so the movement epochs stage REM', remOf(raw) > 0, true);
  ok('the normalised arm vetoes those same epochs — fewer REM epochs than the raw arm', remOf(norm) < remOf(raw), true);
  ok('arm `none` hands the stager a null map and still returns a stage for every epoch', stageWrist(stageSleep, ep, 'none').byTMin.size, 60);
  ok('arm `none` has no motion value to census, and reaches neither gate', stageWrist(stageSleep, ep, 'none').census, { withMotion: 0, nullMotion: 60, reachWake: 0, reachRemVeto: 0 });
  ok('a 0..1 motion map carries a value on every epoch and reaches NEITHER absolute gate', stageWrist(stageSleep, ep, 'raw').census, { withMotion: 60, nullMotion: 0, reachWake: 0, reachRemVeto: 0 });
  ok(
    'the normalised arm reaches both gates on the planted movement epochs',
    [stageWrist(stageSleep, ep, 'normalised').census.reachWake, stageWrist(stageSleep, ep, 'normalised').census.reachRemVeto],
    [12, 12]
  );
  /* A null index must not become a 0 the veto reads as stillness. */
  const withNull = ep.map((e, i) => (i % 5 === 0 ? { ...e, motionIndex: null } : e));
  ok('a null motion index is absent from the map handed to the stager, never 0', stageWrist(stageSleep, withNull, 'normalised').byTMin.size, 60);
  ok('…and the census counts it as null, not as a zero that reaches no gate', stageWrist(stageSleep, withNull, 'normalised').census.nullMotion, 12);

  /* The verdict shape, under verdict.js. */
  const v = sampleVerdict({ commit: null, at: '2026-11-29T00:00:00.000Z' });
  const chk = Verdict.validate(v);
  ok('the sample verdict validates under verdict.js', chk.ok, true);
  ok('the population arithmetic holds', v.population.checked + v.population.excluded, v.population.eligible);
  /* Shrike 452 A2/A3 — the status follows the calls, the population is nights, the exit is not 0. */
  const armStub = {
    kappa: 0.2,
    po: 0.5,
    pairedEpochs: 1440,
    wristRemMin: 10,
    chestRemMin: 20,
    wristRemShare: 0.1,
    chestRemShare: 0.2,
    motionCensus: { withMotion: 0, nullMotion: 0, reachWake: 0, reachRemVeto: 0 }
  };
  const mkS = (h3, h1 = 'CONFIRMED') => ({
    pooled: Object.fromEntries(ARMS.map((a) => [a, armStub])),
    nNights: 12,
    totalPaired: 1440,
    underpowered: false,
    H1: { name: 'h1', call: h1 },
    H2: { name: 'h2', call: 'CONFIRMED' },
    H3: { name: 'h3', call: h3, kappa_normalised: 0.2, kappa_leg: false, rem_share_ratio: 0.5, rem_leg: true }
  });
  const cStub = { skipped: [{}, {}], population: null };
  const at = '2026-12-08T00:00:00.000Z';
  const vNot = verdictFor(cStub, mkS('NOT_MET'), { at });
  ok('a NOT_MET ship criterion is a FAIL with its reason, and it validates', [vNot.status, /NOT_MET/.test(vNot.reason), Verdict.validate(vNot).ok, exitOf(vNot.status)], ['FAIL', true, true, 1]);
  ok('the population is the nights, never the hypotheses', vNot.population, { checked: 12, eligible: 14, excluded: 2 });
  const vShort = verdictFor(cStub, mkS('MET', 'NOT_RUN'), { at });
  ok(
    'a NOT_RUN hypothesis is a SHORTFALL that names it, validates, and exits 2',
    [vShort.status, /h1/.test(vShort.reason), Verdict.validate(vShort).ok, exitOf(vShort.status)],
    ['SHORTFALL', true, true, 2]
  );
  const vPass = verdictFor(cStub, mkS('MET'), { at });
  ok('only a MET criterion with every hypothesis decided is a PASS, and only it exits 0', [vPass.status, vPass.reason, exitOf(vPass.status), exitOf('UNDERPOWERED')], ['PASS', null, 0, 2]);
  ok('…and no night folder or capture path rides in the evidence', !/uploads|srv|\/home\//.test(JSON.stringify(v.evidence)), true);

  console.log(fails ? `${fails} failed of ${legs}` : `all ${legs} selftests passed`);
  return fails ? 1 : 0;
}

/* The adoption gate's corpus-free probe: one synthetic run, no directory read. */
export function sampleVerdict({ commit = null, at = new Date().toISOString() } = {}) {
  const nights = [];
  for (let n = 0; n < 12; n++) {
    const arms = {};
    for (const a of ARMS) {
      const matrix = emptyMatrix(STAGES);
      matrix[0][0] = 20;
      matrix[2][2] = 50;
      matrix[1][1] = a === 'raw' ? 2 : 6;
      matrix[0][1] = a === 'raw' ? 8 : 2;
      arms[a] = {
        matrix,
        paired: 80,
        chestUnstagedEpochs: 0,
        wristUnstagedEpochs: 0,
        kappa: null,
        po: null,
        chest: stageMinutes(['Wake', 'Light', 'REM']),
        wrist: stageMinutes(a === 'raw' ? ['REM', 'REM', 'REM'] : ['Wake', 'Light', 'REM']),
        motionCensus: { withMotion: a === 'none' ? 0 : 80, nullMotion: a === 'none' ? 80 : 0, reachWake: a === 'normalised' ? 6 : 0, reachRemVeto: a === 'normalised' ? 9 : 0 }
      };
    }
    nights.push({ night: `n${n}`, chestEpochs: 80, wristEpochs: 80, unpaired: 0, paired: 80, chestUnstaged: 0, arms });
  }
  const c = { trioDir: '<sample>', nights, skipped: [], population: { nights: ['sample'] }, at };
  return verdictFor(c, study(c), { commit, at });
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`${TOOL} — see ${BRIEF}\n  --selftest | --trio <dir> [--json] [--limit n] | --verdict-sample`);
    return 0;
  }
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    const v = sampleVerdict({ commit: headCommit() });
    const chk = Verdict.validate(v);
    if (!chk.ok) throw new Error(`wrist-stage-agreement: the sample verdict is invalid — ${chk.errors.join(' | ')}`);
    console.log(JSON.stringify(v, null, 2));
    return 0;
  }
  const i = argv.indexOf('--trio');
  const dir = i >= 0 ? argv[i + 1] : process.env.DEX_TRIO;
  if (!dir) {
    console.error('wrist-stage-agreement: --trio <dir> (or DEX_TRIO) is required — it refuses to guess a corpus');
    return 2;
  }
  if (!existsSync(dir)) {
    console.error(`wrist-stage-agreement: ${dir} does not exist`);
    return 2;
  }
  const li = argv.indexOf('--limit');
  const limit = li >= 0 ? Number(argv[li + 1]) : null;
  const c = collect(dir, loadStager(), { limit: Number.isFinite(limit) ? limit : null });
  const s = study(c);
  const v = verdictFor(c, s, { commit: headCommit() });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`wrist-stage-agreement: the verdict is invalid under verdict.js — ${chk.errors.join(' | ')}`);
  console.log(argv.includes('--json') ? JSON.stringify(v, null, 2) : report(c, s, v));
  return exitOf(v.status);
}

/* Shrike 452 A3 — PASS 0, FAIL 1, and every other status 2: none of them is a decided pass. */
export function exitOf(status) {
  if (status === 'PASS') return 0;
  return status === 'FAIL' ? 1 : 2;
}

if (IS_CLI) process.exit(main(process.argv.slice(2)));
