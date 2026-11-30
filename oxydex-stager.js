/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * oxydex-stager.js — sleep stages for an OxyDex night from the control net: the night's 1 Hz SpO₂ and
 * pulse series → the stage-lab feature layout → a `tepna-seqnet/1` weights file the user loads → the
 * JS port of the net → Viterbi → one stage per 30 s epoch.
 *
 * THE WEIGHTS ARE NOT IN THIS REPO. The control net is trained on data under access agreements, so the
 * instrument carries the MECHANISM only: a user loads a weights file through the "Load stager weights"
 * input, every loaded night is staged in the browser, and the card says "control model — not shipped"
 * with the file's own provenance (training tag, fold, inner-validation κ). Nothing is fetched.
 *
 * WHAT THE NET SEES, AND WHAT IT DOES NOT. SpO₂ (harmonised the lab's way: 8 s centred mean, whole
 * percent, 50–100 else missing) and pulse (30–200 bpm else missing). The ring's motion byte is NOT fed:
 * the lab's motion block was trained on wrist-accelerometer activity and no training cohort carries the
 * ring byte, so feeding it would be an untrained input dressed as a measurement. The motion block is
 * ABSENT (its presence flag is 0 and its columns are missing), exactly as for the PSG cohorts the net
 * learned on. The columns the net consumes are selected BY NAME from the weights file's own list; a
 * name the layout does not produce is a refusal, never a zero.
 *
 * AND A SECOND STAGE SOURCE, BEHIND A SWITCH THAT IS OFF. Below the control net this module also
 * carries the FITTED STAGE FORMULA: coefficients of the `tepna.stage-formula/1` schema that the page
 * DOES ship, inlined as a data block and read by `stage-formula.js`. The two are two sources and
 * never one, the control net stays the default, and the `off` option is the one the markup marks
 * selected (`briefs/OXYDEX-STAGE-FORMULA-2026-11-29-BRIEF.md` §3b). See the banner above
 * `OXY_STAGE_POLICY` for the refusal ruling and for why the selection is by NAME.
 *
 * Pure except the DOM wiring at the bottom, which only runs inside a page. Exports through one list
 * (the owned bundler leaves `export function` in place and strips `export const`'s binding).
 */
import { EPOCH_S, STAGES, harmonizeSpo2, nightFeatures } from './tools/stage-lab-core.mjs';
import { loadWeights, seqnetForward, viterbi } from './tools/seqnet-infer.mjs';
import { fromIndexed, summarize } from './hypno-export.js';

const BLOCKS_USED = ['spo2', 'pulse', 'motion'];
const BLOCK_PREFIXES = ['spo2.', 'pulse.', 'motion.'];
const WEIGHTS_FORMAT = 'tepna-seqnet/1';
const CLIP = 8;

/** A 1 Hz series (OxyDex: numbers or null per second) → Float64Array with NaN for missing/out-of-range. */
function seriesToSignal(series, lo, hi) {
  const n = series ? series.length : 0;
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = series[i];
    d[i] = typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : NaN;
  }
  return d;
}

/**
 * The stage-lab night contract from OxyDex's per-night series. `nEpochs` is the whole-epoch count;
 * a trailing partial epoch is dropped (the lab does the same). Motion is deliberately absent (header).
 */
function nightFromSeries(spo2Series, hrSeries) {
  const len = Math.max(spo2Series ? spo2Series.length : 0, hrSeries ? hrSeries.length : 0);
  const nEpochs = Math.floor(len / EPOCH_S);
  if (nEpochs < 1) return null;
  const signals = {};
  if (spo2Series && spo2Series.length) signals.spo2 = { fs: 1, data: harmonizeSpo2(seriesToSignal(spo2Series, 50, 100)) };
  if (hrSeries && hrSeries.length) signals.pulse = { fs: 1, data: seriesToSignal(hrSeries, 30, 200) };
  return { nEpochs, signals };
}

/** Parse + validate a weights file. Throws with a plain reason; never returns a half-loaded model. */
function parseWeights(json) {
  if (!json || json.format !== WEIGHTS_FORMAT) throw new Error(`not a ${WEIGHTS_FORMAT} weights file`);
  const meta = json.meta || {};
  if (!Array.isArray(meta.names) || !meta.names.length) throw new Error('weights file carries no feature-name list (meta.names)');
  if (!Array.isArray(meta.logT) || !Array.isArray(meta.logPrior)) throw new Error('weights file carries no HMM priors (meta.logT / meta.logPrior)');
  const model = loadWeights(json);
  if (!model.w['stem.weight']) throw new Error('weights file has no stem.weight');
  const kin = model.w['stem.weight'].shape[1];
  const prefixes = meta.block_prefixes || BLOCK_PREFIXES;
  if (kin !== meta.names.length + 1 + prefixes.length) throw new Error(`stem width ${kin} ≠ ${meta.names.length} names + 1 missing-fraction + ${prefixes.length} presence flags`);
  return { model, meta, prefixes };
}

/**
 * seqnet.py's tensorise, by NAME: the kept columns in the model's order, the per-epoch missing fraction,
 * one presence flag per block (1 when any epoch of any of the block's kept columns is finite), NaN → 0,
 * clip ±8. A name the layout does not produce is a refusal.
 */
function tensoriseByNames(feat, names, prefixes) {
  const idx = new Map(feat.names.map((nm, j) => [nm, j]));
  const cols = names.map((nm) => {
    const j = idx.get(nm);
    if (j === undefined) throw new Error(`the weights file expects feature "${nm}", which this layout does not produce`);
    return j;
  });
  const T = feat.X.length / feat.k;
  const kk = cols.length;
  const kin = kk + 1 + prefixes.length;
  const presence = prefixes.map((pre) => {
    let seen = false;
    for (let c = 0; c < kk && !seen; c++) {
      if (!names[c].startsWith(pre)) continue;
      for (let t = 0; t < T; t++)
        if (Number.isFinite(feat.X[t * feat.k + cols[c]])) {
          seen = true;
          break;
        }
    }
    return seen ? 1 : 0;
  });
  const X = new Float32Array(T * kin);
  for (let t = 0; t < T; t++) {
    let miss = 0;
    for (let c = 0; c < kk; c++) {
      let v = feat.X[t * feat.k + cols[c]];
      if (!Number.isFinite(v)) {
        miss++;
        v = 0;
      }
      X[t * kin + c] = v > CLIP ? CLIP : v < -CLIP ? -CLIP : v;
    }
    X[t * kin + kk] = miss / kk;
    for (let b = 0; b < prefixes.length; b++) X[t * kin + kk + 1 + b] = presence[b];
  }
  return { X, kin, T, presence };
}

/** Stage one night with a parsed weights file. Returns null when the night has no whole epoch. */
function stageNight(parsed, night) {
  if (!night) return null;
  const { model, meta, prefixes } = parsed;
  const feat = nightFeatures(night, BLOCKS_USED);
  const { X, T, presence } = tensoriseByNames(feat, meta.names, prefixes);
  const r = seqnetForward(model, X, T);
  const K = r.K;
  const logT = Float64Array.from(meta.logT.flat());
  const logPrior = Float64Array.from(meta.logPrior);
  const stages = viterbi(r.proba, T, K, logT, logPrior);
  // Per-epoch confidence: the posterior of the DECODED stage (hypno-export.js), never the arg-max's.
  const hyp = fromIndexed(stages, { proba: r.proba, K, names: STAGES, epochSec: EPOCH_S });
  const hs = summarize(hyp);
  const counts = new Array(K).fill(0);
  for (let t = 0; t < T; t++) counts[stages[t]]++;
  const minutes = {};
  STAGES.forEach((s, i) => {
    minutes[s.toLowerCase()] = (counts[i] * EPOCH_S) / 60;
  });
  return {
    epochSec: EPOCH_S,
    nEpochs: T,
    stages,
    proba: r.proba,
    confidence: hyp.confidence,
    meanConfidence: hs.meanConfidence,
    lowConfidencePct: hs.lowConfidencePct,
    minutes,
    presence: { spo2: presence[0], pulse: presence[1], motion: presence[2] },
    model: {
      tag: meta.tag || null,
      fold: meta.fold != null ? meta.fold : null,
      innerValKappa: meta.inner_val_kappa != null ? meta.inner_val_kappa : null,
      classWeight: meta.class_weight || null,
      cohorts: typeof meta.cohorts === 'string' ? meta.cohorts.split(',').length : null,
      random: !!meta.random
    }
  };
}

function stageFromSeries(parsed, spo2Series, hrSeries) {
  return stageNight(parsed, nightFromSeries(spo2Series, hrSeries));
}

/* ════ THE FITTED STAGE FORMULA — A SECOND STAGE SOURCE, AND THE SWITCH STARTS OFF ════════════════
   `briefs/OXYDEX-STAGE-FORMULA-2026-11-29-BRIEF.md` §3b. Everything above this line is the CONTROL
   NET: a `tepna-seqnet/1` weights file a reader loads, which this repository does not ship. The
   formula below is the other thing: coefficients of the `tepna.stage-formula/1` schema that the page
   DOES carry, read by `stage-formula.js`, which no node owns.

   THE TWO ARE TWO SOURCES AND NEVER ONE. They share the four class names because both answer in
   them, and they share nothing else — a different engine, a different fit and a different file. The
   control net stays the node's default, and the `off` option of the switch is the one the markup
   marks `selected`, so a reader who loads the page and touches nothing sees exactly what they see
   today. Nothing persists the choice: a stored preference would make the default a property of the
   browser rather than of the node.

   THE MODEL IS DATA. The page carries the file as an inlined `application/json` block, so no
   coefficient is written in code and a better fit later is a new file and no new code.

   NO NEW FEATURE CODE. `nightFeatures` above already computes every column the file reads. The node
   asks for THREE blocks (`spo2`, `pulse`, `motion`) and the file reads two, so the column indices
   differ from the file's own order — and the selection is BY NAME, so the cells do not. A selection
   by INDEX would read motion columns into SpO₂ coefficients and every posterior would be wrong while
   nothing threw. */

/* 30 s, from `stage-lab-core.mjs` and not retyped: the epoch width is the layout's fact. */
const OXY_STAGE_EPOCH_S = EPOCH_S;

/* @kestrel's ruling, board #10184 items 1 and 2 (brief §4). `tests/vectors/oxydex-stage-model.json`
   carries the same numbers under `refusal`, and the suite holds this object against them — so the
   test reads the ruling and never a retyped copy of it.

   THE ORDER OF THE TWO NIGHT RULES IS PART OF THE DECLARATION. The engine takes the FIRST rule that
   fires, so a night missing both blocks reads `no-spo2-block`.

   AND AN ABSENT PULSE BLOCK REFUSES, which is where this node parts from ECGDex, whose absent effort
   block keeps the stages. The ground is the input contract and not doubt: an oximeter always writes
   both series, so a night without the pulse block is a broken file, and no read of this fit covers
   that case on unseen data. §∅ supports both — a DISCONTINUITY refuses and reduced COVERAGE
   annotates, and a required series that is wholly absent is not reduced coverage. */
const OXY_STAGE_POLICY = {
  epoch: { prefix: 'spo2.', threshold: 0.5, reason: 'spo2-unmeasured' },
  night: [
    { prefix: 'spo2.', reason: 'no-spo2-block' },
    { prefix: 'pulse.', reason: 'no-pulse-block' }
  ]
};

/* THE LIMITS, IN THE APP TEXT AND NOT ONLY IN A BRIEF (@finch's `SPEC.md` §4). Every sentence is a
   limit a reader needs BEFORE they read the strip, and the deep line is @kestrel's ruling of
   2026-11-29 (board #10184 item 3) carried verbatim into the surface. The list rides out on the
   answer itself, so the renderer holds no second copy to drift. */
const OXY_STAGE_LIMITS = [
  'The coefficients were fitted on the oximeter channels of open sleep-laboratory and wearable corpora.',
  'A pulse oximeter separates the stages less well than an electroencephalogram.',
  'It scores after the night and not during it.',
  'Deep amount not validated. The strip shows where the formula places deep sleep, and this node publishes no deep minute count and no deep share.',
  'The ring motion byte is not an input. No cohort of the fit carried it.',
  'A research aid, and not a diagnosis.'
];

/**
 * The model's own inputs, selected BY NAME out of the node's three-block layout, one row an epoch.
 * Throws when the layout does not produce a name the file reads — a refusal, never a zero.
 */
function formulaRows(night, names) {
  const feat = nightFeatures(night, BLOCKS_USED);
  const idx = names.map((nm) => {
    const j = feat.names.indexOf(nm);
    if (j < 0) throw new Error(`the model file reads feature "${nm}", which this layout does not produce`);
    return j;
  });
  const T = feat.X.length / feat.k;
  const rows = [];
  for (let t = 0; t < T; t++) {
    const r = new Float64Array(idx.length);
    for (let j = 0; j < idx.length; j++) r[j] = feat.X[t * feat.k + idx[j]];
    rows.push(r);
  }
  return rows;
}

/**
 * The formula path: a night's 1 Hz SpO₂ and pulse series in, one answer per 30 s epoch out.
 * Returns `{ err }` and never throws — a reader who sees no strip reads WHY, and every refusal
 * names itself. §∅: an epoch the evaluator refused carries `stage: null` and the evaluator's own
 * reason; this function invents no stage for it and drops no epoch.
 */
function oxyFormulaStages(model, spo2Series, hrSeries) {
  /* RESOLVED AT CALL TIME AND GUARDED. `stage-formula.js` is not a spine file, and a bare reference
     to a module the page did not load is a `ReferenceError` at module evaluation rather than a
     refusal a reader can read. The guard is NOT a silent disablement — the arm below refuses by
     name. */
  const S = typeof DexStageFormula !== 'undefined' ? DexStageFormula : null;
  if (!S) return { err: 'this page did not load stage-formula.js, so no night can be scored' };
  if (!model) return { err: 'this page carries no stage model' };
  if (model.schema !== S.SCHEMA) return { err: `the model file reads schema ${model.schema || 'none'}, not ${S.SCHEMA}` };
  if (!model.inputs || !Array.isArray(model.inputs.names) || !model.inputs.names.length) return { err: 'the model file names no inputs' };
  const night = nightFromSeries(spo2Series, hrSeries);
  if (!night) return { err: 'the recording holds no whole 30 s epoch' };
  /* THE SECOND PASS'S REACH IS THE SCHEMA'S, AND ONE NUMBER. A reach the engine and the node state
     separately can disagree, and the disagreement reads as a night that scores on one and refuses on
     the other. */
  if (S.hasSecondPass(model) && night.nEpochs < S.SECOND_PASS_REACH) {
    return {
      err: 'a two-pass model reads ' + S.SECOND_PASS_REACH + ' epochs of context, and this recording holds ' + night.nEpochs + ' — too short to score'
    };
  }
  let rows;
  try {
    rows = formulaRows(night, model.inputs.names);
  } catch (e) {
    return { err: (e && e.message) || String(e) };
  }
  let out;
  try {
    out = S.stages(model, rows, OXY_STAGE_POLICY);
  } catch (e) {
    /* A throw here is a model the page cannot evaluate, never a night it cannot score. */
    return { err: 'the evaluator refused the model: ' + ((e && e.message) || String(e)) };
  }
  return {
    // WHICH ENGINE READ THE FILE, on the answer itself, exactly as ECGDex and EEGDex publish it.
    engine: 'formula',
    id: out.id,
    classes: out.classes,
    epochs: out.epochs,
    scored: out.scored,
    refused: out.refused,
    nEpochs: night.nEpochs,
    epochSec: OXY_STAGE_EPOCH_S,
    limits: OXY_STAGE_LIMITS,
    modelSha16: (model.source && model.source.sha256_16) || null
  };
}

/**
 * The page's own model, read from a DATA block and never from code. The element's type is not
 * JavaScript, so nothing in it was ever evaluated; this is the only thing that parses it, and a
 * block that is absent or unparseable leaves the model null with a stated reason rather than a
 * half-read model.
 *
 * IN THE DEVELOPMENT `.src.html` FORM THE BLOCK IS EMPTY. A `type="application/json"` script's `src`
 * is not fetched by the browser and this node's CSP forbids the fetch anyway, so the unbundled page
 * carries no model and says so. The bundler inlines the file's bytes, so the built page carries it.
 */
function readBuiltinModel(doc) {
  const el = doc && doc.getElementById ? doc.getElementById('oxBuiltinModel') : null;
  if (!el) return { model: null, why: 'this page carries no built-in stage model block' };
  const txt = String(el.textContent || '').trim();
  if (!txt) return { model: null, why: 'the built-in stage model block is empty — this is the unbundled development page' };
  let m = null;
  try {
    m = JSON.parse(txt);
  } catch (e) {
    return { model: null, why: 'the built-in stage model block is not readable JSON: ' + ((e && e.message) || String(e)) };
  }
  const want = (typeof DexStageFormula !== 'undefined' && DexStageFormula.SCHEMA) || 'tepna.stage-formula/1';
  if (!m || m.schema !== want) return { model: null, why: 'the built-in stage model block reads schema ' + ((m && m.schema) || 'none') + ', not ' + want };
  return { model: m, why: null };
}

/**
 * ONE EVALUATION PER NIGHT, cached on the night object. The renderer calls this while the switch is
 * on; flipping the switch twice must not score the night twice, and a night loaded while the switch
 * is already on must be scored on its first render rather than left blank until a reader flips the
 * control again. A new parse builds a new night object, so the cache cannot outlive the series it
 * described.
 */
function formulaForNight(night, doc) {
  if (!night) return null;
  if (night._stageFormula) return night._stageFormula;
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const built = readBuiltinModel(d);
  const out = built.model ? oxyFormulaStages(built.model, night.spo2Series, night.hrSeries) : { err: built.why };
  night._stageFormula = out;
  return out;
}

/**
 * The formula's own strip, as inline SVG: one lane per class in the FILE's own class order, one bar
 * per 30 s epoch. §∅ — A REFUSED EPOCH DRAWS NOTHING. A gap in the strip is the absence itself; a
 * bar in any lane for an epoch the evaluator refused would be a stage this node never computed, and
 * a bar in a fifth "unknown" lane would make absence a class the fit never had.
 */
function formulaSvg(epochs, classes, width, height) {
  const T = epochs ? epochs.length : 0;
  const cl = classes && classes.length ? classes : ['wake', 'light', 'deep', 'REM'];
  const W = width || 640;
  const H = height || 56;
  const laneH = H / cl.length;
  const colours = ['#c0392b', '#2980b9', '#1f4e79', '#8e44ad'];
  const lane = new Map(cl.map((c, i) => [String(c).toLowerCase(), i]));
  let bars = '';
  for (let t = 0; t < T; t++) {
    const st = epochs[t] && epochs[t].stage != null ? String(epochs[t].stage).toLowerCase() : null;
    const i = st == null ? undefined : lane.get(st);
    if (i === undefined) continue;
    const x = (t / T) * W;
    const w = Math.max(W / T, 0.5);
    bars += `<rect x="${x.toFixed(2)}" y="${(i * laneH).toFixed(2)}" width="${w.toFixed(2)}" height="${laneH.toFixed(2)}" fill="${colours[i % colours.length]}"/>`;
  }
  const labels = cl
    .map((c, i) => `<text x="2" y="${(i * laneH + laneH * 0.72).toFixed(2)}" font-size="${Math.min(10, laneH - 2).toFixed(1)}" fill="#fff" opacity="0.85">${String(c).replace(/[<>&]/g, '')}</text>`)
    .join('');
  return `<svg class="hypnogram" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="fitted stage formula strip, ${T} epochs">${bars}${labels}</svg>`;
}

/* ── DOM wiring: the switch sets the flag and redraws; it recomputes nothing itself ──────────────── */
function wireStageFormula(doc, win) {
  const sel = doc.getElementById('oxStageOn');
  if (!sel || sel._wired) return;
  sel._wired = 1;
  sel.addEventListener('change', function () {
    win._oxyStageFormulaOn = this.value === 'formula';
    try {
      if (typeof win.renderAll === 'function') win.renderAll();
    } catch (_e) {
      /* the section appears on the next render */
    }
  });
}

/** A hypnogram strip as inline SVG: one lane per stage (Wake top … REM bottom), one bar per epoch. */
function hypnogramSvg(stages, width, height) {
  const T = stages.length;
  const W = width || 640;
  const H = height || 56;
  const laneH = H / STAGES.length;
  const colours = ['#c0392b', '#2980b9', '#1f4e79', '#8e44ad'];
  let bars = '';
  let run = 0;
  for (let t = 0; t <= T; t++) {
    if (t === T || stages[t] !== stages[run]) {
      const s = stages[run];
      const x = (run / T) * W;
      const w = ((t - run) / T) * W;
      bars += `<rect x="${x.toFixed(2)}" y="${(s * laneH).toFixed(2)}" width="${Math.max(w, 0.5).toFixed(2)}" height="${laneH.toFixed(2)}" fill="${colours[s]}"/>`;
      run = t;
    }
  }
  const labels = STAGES.map((s, i) => `<text x="2" y="${(i * laneH + laneH * 0.72).toFixed(2)}" font-size="${Math.min(10, laneH - 2).toFixed(1)}" fill="#fff" opacity="0.85">${s}</text>`).join('');
  return `<svg class="hypnogram" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="hypnogram, ${T} epochs">${bars}${labels}</svg>`;
}

/* ── DOM wiring: the weights input stages every loaded night, then re-renders ─────────────────────── */
function wireStager(doc, win) {
  const inp = doc.getElementById('stagerWeightsInput');
  const status = doc.getElementById('stagerStatus');
  if (!inp || inp._wired) return;
  inp._wired = 1;
  const setS = (msg, ok) => {
    if (status) {
      status.textContent = msg;
      status.classList.toggle('ok', !!ok);
    }
  };
  inp.addEventListener('change', function () {
    const file = this.files && this.files[0];
    this.value = '';
    if (!file) return;
    const rd = new FileReader();
    rd.onload = () => {
      let parsed;
      try {
        parsed = parseWeights(JSON.parse(rd.result));
      } catch (e) {
        setS('⚠ ' + e.message, false);
        return;
      }
      win._stagerModel = parsed;
      const nights = win.allNights ? Object.values(win.allNights) : [];
      let staged = 0;
      for (const n of nights) {
        try {
          n.stager = stageFromSeries(parsed, n.spo2Series, n.hrSeries);
          n.stagerError = n.stager ? null : 'no whole 30 s epoch';
          if (n.stager) staged++;
        } catch (e) {
          n.stager = null;
          n.stagerError = e.message;
        }
      }
      const m = parsed.meta;
      setS(
        `✓ ${m.tag || 'weights'}${m.fold != null ? ' · fold ' + m.fold : ''}${m.inner_val_kappa != null ? ' · inner-val κ ' + Number(m.inner_val_kappa).toFixed(3) : ''} · ${staged}/${nights.length} night(s) staged · control model, not shipped`,
        true
      );
      try {
        if (typeof win.renderAll === 'function' && nights.length) win.renderAll();
      } catch (_e) {
        /* the card re-renders on the next load */
      }
    };
    rd.onerror = () => setS('⚠ could not read file', false);
    rd.readAsText(file);
  });
}
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const w = /** @type {any} */ (window);
  w.OxyDexStager = { parseWeights, stageFromSeries, stageNight, nightFromSeries, hypnogramSvg, formulaSvg, formulaForNight, oxyFormulaStages, readBuiltinModel, OXY_STAGE_POLICY, OXY_STAGE_LIMITS };
  const wireBoth = () => {
    wireStager(document, w);
    wireStageFormula(document, w);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireBoth);
  else wireBoth();
}

export {
  BLOCKS_USED,
  BLOCK_PREFIXES,
  WEIGHTS_FORMAT,
  seriesToSignal,
  nightFromSeries,
  parseWeights,
  tensoriseByNames,
  stageNight,
  stageFromSeries,
  hypnogramSvg,
  wireStager,
  OXY_STAGE_EPOCH_S,
  OXY_STAGE_POLICY,
  OXY_STAGE_LIMITS,
  formulaRows,
  formulaSvg,
  oxyFormulaStages,
  readBuiltinModel,
  formulaForNight,
  wireStageFormula
};
