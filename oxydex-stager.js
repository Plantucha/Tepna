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
 * THE BUILT-IN NETWORK IS THE NODE'S DEFAULT STAGE SOURCE (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`,
 * unit KL-1). The page carries the Klimbat oximeter feature network, release v0.1.0, as a
 * `tepna-seqnet/2` data block: five members, averaged, the class with the largest mean posterior. Those
 * weights are open (CC BY 4.0), so they ship; the loaded-weights path above stays for a control file a
 * reader brings. See the banner above `OXY_NET_LIMITS`.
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
import { EPOCH_S, STAGES, harmonizeSpo2Covered, nightFeatures } from './tools/stage-lab-core.mjs';
import { loadMembers, loadWeights, seqnetForward, viterbi } from './tools/seqnet-infer.mjs';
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
  if (spo2Series && spo2Series.length) {
    // ∅ — the harmoniser's per-second covered count travels ON the signal. A second whose centred
    // window holds one measured neighbour is still a value, and `covered` is how many seconds back it.
    const hs = harmonizeSpo2Covered(seriesToSignal(spo2Series, 50, 100));
    signals.spo2 = { fs: 1, data: hs.data, covered: hs.covered, window: hs.window, avgS: hs.avgS };
  }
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

/**
 * Stage one night with a parsed weights file. Returns null when the night has no whole epoch.
 *
 * THE CONTROL PATH OBEYS THE NODE'S ONE RULE (Shrike report 365). It read no policy, so a night with
 * no measured SpO2 column reached the card as four stage minutes. A night rule now refuses the whole
 * night by name, and the epoch rule counts the refusals beside the minutes. The minutes stay the
 * count over every DECODED epoch, and `minutesBasis` says so.
 */
function stageNight(parsed, night) {
  if (!night) return null;
  const { model, meta, prefixes } = parsed;
  const feat = nightFeatures(night, BLOCKS_USED);
  const nEpochsIn = feat.X.length / feat.k;
  for (const rule of OXY_STAGE_POLICY.night) {
    if (!blockMeasured(feat, rule.prefix)) {
      /* THE FLAGS OF A REFUSED NIGHT ARE MEASURED HERE, never written as zeros: the tensor that
         usually carries them never runs on this arm (CLAUDE.md §∅). */
      const pres = {};
      for (const b of BLOCKS_USED) pres[b] = blockMeasured(feat, b + '.') ? 1 : 0;
      return {
        epochSec: EPOCH_S,
        nEpochs: nEpochsIn,
        stages: null,
        proba: null,
        confidence: null,
        meanConfidence: null,
        lowConfidencePct: null,
        minutes: null,
        minutesBasis: 'refused',
        scored: 0,
        refused: nEpochsIn,
        refusedReason: rule.reason,
        presence: { spo2: pres.spo2, pulse: pres.pulse, motion: pres.motion },
        model: controlModelFacts(meta)
      };
    }
  }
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
  /* THE EPOCH RULE OF THE NODE, COUNTED ON THIS PATH TOO. The decoder answers every epoch, so the
     minutes above hold every epoch; `refused` states how many of them the node's own rule would not
     publish. A reader of four minute figures needs that count beside them. */
  const ruled = [];
  for (let j = 0; j < feat.k; j++) if (feat.names[j].startsWith(OXY_STAGE_POLICY.epoch.prefix)) ruled.push(j);
  let refused = 0;
  if (ruled.length)
    for (let t = 0; t < T; t++) {
      let miss = 0;
      for (const j of ruled) if (!Number.isFinite(feat.X[t * feat.k + j])) miss++;
      if (miss / ruled.length >= OXY_STAGE_POLICY.epoch.threshold) refused++;
    }
  return {
    epochSec: EPOCH_S,
    nEpochs: T,
    stages,
    proba: r.proba,
    confidence: hyp.confidence,
    meanConfidence: hs.meanConfidence,
    lowConfidencePct: hs.lowConfidencePct,
    minutes,
    minutesBasis: 'every-decoded-epoch',
    scored: T - refused,
    refused,
    refusedReason: refused ? OXY_STAGE_POLICY.epoch.reason : null,
    presence: { spo2: presence[0], pulse: presence[1], motion: presence[2] },
    model: controlModelFacts(meta)
  };
}

/** The control file's own facts, read by both arms of `stageNight`. */
function controlModelFacts(meta) {
  return {
    tag: meta.tag || null,
    fold: meta.fold != null ? meta.fold : null,
    innerValKappa: meta.inner_val_kappa != null ? meta.inner_val_kappa : null,
    classWeight: meta.class_weight || null,
    cohorts: typeof meta.cohorts === 'string' ? meta.cohorts.split(',').length : null,
    random: !!meta.random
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
function formulaSvg(epochs, classes, width, height, label) {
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
  return `<svg class="hypnogram" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${String(label || 'fitted stage formula strip').replace(/[<>&"]/g, '')}, ${T} epochs">${bars}${labels}</svg>`;
}

/* ════ THE BUILT-IN NETWORK — THE NODE'S DEFAULT STAGE SOURCE ═════════════════════════════════════
   `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, unit KL-1. The page carries the Klimbat oximeter
   feature network (release v0.1.0) as an inlined `application/json` block of format
   `tepna-seqnet/2`. It is the SAME architecture the control-net path above runs, so the forward pass
   is `seqnetForward` and nothing new computes a posterior.

   THREE THINGS DIFFER FROM THE CONTROL-NET PATH, AND EACH IS THE RELEASE'S OWN RULE.
   1. FIVE MEMBERS, AVERAGED. The posterior is the plain mean of the member posteriors.
   2. NO VITERBI. The stage is the class with the largest mean posterior. The release states that its
      published figures take the largest posterior and that the stored transition table chose a fit
      pass and nothing else, so a Viterbi pass here would be a stager nobody measured.
   3. TWO BLOCKS, NOT THREE. The file names `spo2.` and `pulse.`; the node still computes its three
      blocks and the columns are selected BY NAME, exactly as for the formula.

   THE ABSENCE RULE IS THE NODE'S ONE RULE. `OXY_STAGE_POLICY` above is @kestrel's ruling for this
   node, and its ground is the input contract and not the engine: an oximeter writes both series. A
   second policy for a second engine would let one night score under one and refuse under the other
   for no reason a reader could see. The network still READS a refused epoch (it reads the whole
   night, with `miss` and the presence flags as it was fitted); this node publishes no stage for it.

   THE WEIGHTS ARE STORED IN HALF PRECISION. `tests/oxydex-stager-tests.mjs` holds the page's file
   against posteriors of the UNROUNDED release weights and states the tolerance. */
const NET_FORMAT = 'tepna-seqnet/2';
const NET_DECODE = 'mean-argmax';

/* THE LIMITS RIDE ON THE ANSWER, as the formula's do, so the renderer holds no second copy.
   Sentence 2 is the one a reader cannot guess: the release measured this network on nights scored in
   padded batches, and states that the agreement of a night scored alone is not measured. This page
   scores a night alone. */
const OXY_NET_LIMITS = [
  'The weights are the Klimbat oximeter feature network, release v0.1.0, five members averaged. They were fitted on the oximeter channels of open sleep-laboratory and wearable corpora.',
  'The published agreement of this network was measured with the nights scored in padded batches. This page scores one night alone, and the agreement of that way is not measured.',
  'The published test used clinic oximeters. A ring is another device, and its agreement is not measured here.',
  'A pulse oximeter separates the stages less well than an electroencephalogram.',
  'It scores after the night and not during it.',
  'Deep amount not validated. The strip shows where the network places deep sleep, and this node publishes no deep minute count and no deep share.',
  'The ring motion byte is not an input. No cohort of the fit carried it.',
  'A research aid, and not a diagnosis.'
];

/** Parse + validate a `tepna-seqnet/2` model file. Throws with a plain reason; never a half-read model. */
function parseNet(json) {
  if (!json || json.format !== NET_FORMAT) throw new Error(`not a ${NET_FORMAT} model file`);
  const names = json.inputs && json.inputs.names;
  const prefixes = json.inputs && json.inputs.block_prefixes;
  if (!Array.isArray(names) || !names.length) throw new Error('the model file names no inputs');
  if (!Array.isArray(prefixes) || !prefixes.length) throw new Error('the model file names no input blocks');
  if (json.decode !== NET_DECODE) throw new Error(`the model file asks for decode "${json.decode}", and this node knows ${NET_DECODE} only`);
  if (json.epoch_seconds !== EPOCH_S) throw new Error(`the model file reads ${json.epoch_seconds} s epochs, and this layout makes ${EPOCH_S} s ones`);
  const members = loadMembers(json);
  const stem = members[0].w['stem.weight'];
  if (!stem) throw new Error('the model file has no stem.weight');
  const kin = stem.shape[1];
  if (kin !== names.length + 1 + prefixes.length) throw new Error(`stem width ${kin} ≠ ${names.length} names + 1 missing-fraction + ${prefixes.length} presence flags`);
  const K = json.arch && json.arch.K;
  if (!Array.isArray(json.classes) || json.classes.length !== K) throw new Error('the class list is not as long as the head is wide');
  return { id: json.id || null, members, names, prefixes, classes: json.classes, source: json.source || null, storage: json.storage || null };
}

/** The file's own columns BY NAME, then `miss` and one presence flag per block of the FILE. */
function netTensor(parsed, feat) {
  return tensoriseByNames(feat, parsed.names, parsed.prefixes);
}
/** The mean posterior of the members over one feature table (`{ X, k, names }`, NaN = not measured): Float64Array [T][K]. */
function netMeanPosterior(parsed, feat) {
  const { X, T } = netTensor(parsed, feat);
  const K = parsed.classes.length;
  const mean = new Float64Array(T * K);
  for (const m of parsed.members) {
    const r = seqnetForward(m, X, T);
    for (let i = 0; i < T * K; i++) mean[i] += r.proba[i] / parsed.members.length;
  }
  return { mean, T, K };
}

/** Is any cell of the columns that start with `prefix` measured anywhere in the night? */
function blockMeasured(feat, prefix) {
  const T = feat.X.length / feat.k;
  for (let j = 0; j < feat.k; j++) {
    if (!feat.names[j].startsWith(prefix)) continue;
    for (let t = 0; t < T; t++) if (Number.isFinite(feat.X[t * feat.k + j])) return true;
  }
  return false;
}

/**
 * Open one night as a JOB: the features, the tensor and the refusals, with no member run yet.
 * Returns `{ answer }` when the night is decided without the network (a refusal that names itself),
 * else `{ job }`. `netStep(job)` runs one member and returns true while members remain;
 * `netFinish(job)` gives the answer. A page spreads the steps over ticks; `oxyNetStages` runs them
 * in one call.
 */
function netOpen(parsed, spo2Series, hrSeries) {
  if (!parsed) return { answer: { err: 'this page carries no stage network' } };
  const night = nightFromSeries(spo2Series, hrSeries);
  if (!night) return { answer: { err: 'the recording holds no whole 30 s epoch' } };
  let feat;
  let tensor;
  try {
    feat = nightFeatures(night, BLOCKS_USED);
    tensor = netTensor(parsed, feat);
  } catch (e) {
    return { answer: { err: (e && e.message) || String(e) } };
  }
  const T = tensor.T;
  /* THE RULED COLUMN FAMILIES, READ BEFORE ANY ANSWER (Shrike report 365). `ruled` is the family the
     epoch rule weighs, and `fams` is every family a night rule names. The epoch rule weighs `spo2.`
     alone, so an epoch whose pulse columns are all absent cleared it and reached the strip with
     `reason: null`. The counts below say what each epoch rests on; the rule itself is unchanged. */
  const ruled = [];
  for (let j = 0; j < feat.k; j++) if (feat.names[j].startsWith(OXY_STAGE_POLICY.epoch.prefix)) ruled.push(j);
  if (!ruled.length)
    return {
      answer: {
        err: 'the refusal policy weighs the column family "' + OXY_STAGE_POLICY.epoch.prefix + '", which this layout does not produce'
      }
    };
  const fams = OXY_STAGE_POLICY.night.map((rule) => {
    const name = rule.prefix.replace(/\.$/, '');
    const cols = [];
    for (let j = 0; j < feat.k; j++) if (feat.names[j].startsWith(rule.prefix)) cols.push(j);
    return { name, cols };
  });
  const blockInputs = {};
  for (const f of fams) blockInputs[f.name] = f.cols.length;
  const base = {
    engine: 'net',
    id: parsed.id,
    classes: parsed.classes,
    nEpochs: T,
    epochSec: OXY_STAGE_EPOCH_S,
    /* THE POPULATION OF THE RULE, beside the answers it rules. `presenceScope` names the reach of the
       presence flags the network reads: one flag per block for the WHOLE night. */
    ruledPrefix: OXY_STAGE_POLICY.epoch.prefix,
    ruledInputs: ruled.length,
    blockInputs: blockInputs,
    presenceScope: 'night-global',
    limits: OXY_NET_LIMITS,
    members: parsed.members.length,
    release: parsed.source ? `${parsed.source.project || ''} ${parsed.source.release || ''}`.trim() : null,
    licence: (parsed.source && parsed.source.licence) || null,
    storage: parsed.storage
  };
  /* THE NIGHT RULES, IN THE RULED ORDER, and the first that fires names every epoch. */
  for (const rule of OXY_STAGE_POLICY.night) {
    if (!blockMeasured(feat, rule.prefix)) {
      /* A NIGHT RULE FIRES BEFORE THE EPOCH RULE RUNS, so no epoch of this answer holds a measured
         count. `nMeasured` travels as `null` rather than as a 0 that reads as a measurement. */
      const epochs = Array.from({ length: T }, () => ({ stage: null, posterior: null, reason: rule.reason, nMeasured: null, nInputs: ruled.length, measuredByBlock: null }));
      return { answer: { ...base, epochs, scored: 0, refused: T } };
    }
  }
  /* THE EPOCH RULE: the share of the ruled block's columns that are not measured in the epoch.
     `measuredAt` and `byBlock` hold the other half of that fraction, one count per epoch and one per
     ruled family. The fitted formula of this node already carries the pair (`nMeasured`, `nInputs`
     in `stage-formula.js`); the network path dropped both. Neither count enters the tensor. */
  const refusedAt = new Uint8Array(T);
  const measuredAt = new Int32Array(T);
  const byBlock = fams.map(() => new Int32Array(T));
  for (let t = 0; t < T; t++) {
    for (let b = 0; b < fams.length; b++) {
      let m = 0;
      for (const j of fams[b].cols) if (Number.isFinite(feat.X[t * feat.k + j])) m++;
      byBlock[b][t] = m;
    }
    let miss = 0;
    for (const j of ruled) if (!Number.isFinite(feat.X[t * feat.k + j])) miss++;
    measuredAt[t] = ruled.length - miss;
    if (miss / ruled.length >= OXY_STAGE_POLICY.epoch.threshold) refusedAt[t] = 1;
  }
  return {
    job: {
      parsed,
      base,
      X: tensor.X,
      T,
      K: parsed.classes.length,
      refusedAt,
      measuredAt,
      nInputs: ruled.length,
      famNames: fams.map((f) => f.name),
      byBlock,
      sum: new Float64Array(T * parsed.classes.length),
      next: 0
    }
  };
}
function netStep(job) {
  const m = job.parsed.members[job.next];
  const r = seqnetForward(m, job.X, job.T);
  for (let i = 0; i < job.sum.length; i++) job.sum[i] += r.proba[i];
  job.next++;
  return job.next < job.parsed.members.length;
}
function netFinish(job) {
  const { T, K, sum, refusedAt, measuredAt, nInputs, famNames, byBlock, parsed } = job;
  const n = parsed.members.length;
  const epochs = new Array(T);
  let scored = 0;
  for (let t = 0; t < T; t++) {
    /* EVERY RECORD CARRIES ITS OWN POPULATION, refused or scored (Shrike report 365). `nMeasured`
       counts the ruled family in THIS epoch, and `measuredByBlock` counts every family a night rule
       names. An epoch with no measured pulse column now says so, and the rule still weighs `spo2.`
       alone, so no stage moves. */
    const mb = {};
    for (let b = 0; b < famNames.length; b++) mb[famNames[b]] = byBlock[b][t];
    const pop = { nMeasured: measuredAt[t], nInputs: nInputs, measuredByBlock: mb };
    if (refusedAt[t]) {
      epochs[t] = { stage: null, posterior: null, reason: OXY_STAGE_POLICY.epoch.reason, ...pop };
      continue;
    }
    const post = new Array(K);
    let arg = 0;
    for (let c = 0; c < K; c++) {
      post[c] = sum[t * K + c] / n;
      if (post[c] > post[arg]) arg = c;
    }
    epochs[t] = { stage: parsed.classes[arg], posterior: post, reason: null, ...pop };
    scored++;
  }
  return { ...job.base, epochs, scored, refused: T - scored };
}

/**
 * The network path in one call: a night's 1 Hz SpO₂ and pulse series in, one answer per 30 s epoch
 * out. Returns `{ err }` and never throws. §∅: a refused epoch carries `stage: null` and its reason.
 */
function oxyNetStages(parsed, spo2Series, hrSeries) {
  const o = netOpen(parsed, spo2Series, hrSeries);
  if (o.answer) return o.answer;
  try {
    while (netStep(o.job)) {
      /* one member a step */
    }
    return netFinish(o.job);
  } catch (e) {
    return { err: 'the network could not be evaluated: ' + ((e && e.message) || String(e)) };
  }
}

/**
 * The page's own network, read from a DATA block. Same contract as `readBuiltinModel`: an absent,
 * empty or unreadable block leaves the network null with a stated reason.
 */
function readBuiltinNet(doc) {
  const el = doc && doc.getElementById ? doc.getElementById('oxBuiltinNet') : null;
  if (!el) return { net: null, why: 'this page carries no built-in stage network block' };
  const txt = String(el.textContent || '').trim();
  if (!txt) return { net: null, why: 'the built-in stage network block is empty — this is the unbundled development page' };
  let j = null;
  try {
    j = JSON.parse(txt);
  } catch (e) {
    return { net: null, why: 'the built-in stage network block is not readable JSON: ' + ((e && e.message) || String(e)) };
  }
  try {
    return { net: parseNet(j), why: null };
  } catch (e) {
    return { net: null, why: 'the built-in stage network block was refused: ' + ((e && e.message) || String(e)) };
  }
}

/* ── THE PAGE'S QUEUE: ONE MEMBER A TICK, ONE NIGHT AT A TIME ─────────────────────────────────────
   The renderer draws every loaded night, and one member over a whole night costs a fraction of a
   second. Scoring inside the render would hold the page for that time on every night, so the
   renderer asks for a night and draws a "scoring" line; this queue runs one member a tick and calls
   back when the night's answer is on the night object. The 2.9 MB block is parsed ONCE, on the
   first job and never at page load.

   The answer is cached on the night (`_stageNet`), so a second render scores nothing twice, and a
   new parse builds a new night object, so the cache cannot outlive the series it described. */
const NET_QUEUE = { built: null, jobs: [], running: false };
function netPeek(night) {
  return night ? night._stageNet || null : null;
}
function netQueue(night, done, doc, defer) {
  if (!night) return;
  if (night._stageNet) {
    if (done) done();
    return;
  }
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const later = defer || ((fn) => setTimeout(fn, 0));
  const have = NET_QUEUE.jobs.find((j) => j.night === night);
  if (have) {
    have.done = done || have.done; // the LATEST render owns the slot; an older one's element is gone
    return;
  }
  NET_QUEUE.jobs.push({ night, done: done || null, job: null });
  if (NET_QUEUE.running) return;
  NET_QUEUE.running = true;
  const settle = (entry, answer) => {
    entry.night._stageNet = answer;
    NET_QUEUE.jobs.shift();
    try {
      if (entry.done) entry.done();
    } catch (_e) {
      /* the slot is redrawn from the cache on the next render */
    }
  };
  const tick = () => {
    const entry = NET_QUEUE.jobs[0];
    if (!entry) {
      NET_QUEUE.running = false;
      return;
    }
    try {
      if (!NET_QUEUE.built) NET_QUEUE.built = readBuiltinNet(d);
      if (!NET_QUEUE.built.net) settle(entry, { err: NET_QUEUE.built.why });
      else if (!entry.job) {
        const o = netOpen(NET_QUEUE.built.net, entry.night.spo2Series, entry.night.hrSeries);
        if (o.answer) settle(entry, o.answer);
        else entry.job = o.job;
      } else if (!netStep(entry.job)) settle(entry, netFinish(entry.job));
    } catch (e) {
      settle(entry, { err: 'the network could not be evaluated: ' + ((e && e.message) || String(e)) });
    }
    later(tick);
  };
  later(tick);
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
  w.OxyDexStager = {
    parseWeights,
    stageFromSeries,
    stageNight,
    nightFromSeries,
    hypnogramSvg,
    formulaSvg,
    formulaForNight,
    oxyFormulaStages,
    readBuiltinModel,
    OXY_STAGE_POLICY,
    OXY_STAGE_LIMITS,
    parseNet,
    oxyNetStages,
    readBuiltinNet,
    netPeek,
    netQueue,
    OXY_NET_LIMITS
  };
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
  wireStageFormula,
  NET_FORMAT,
  OXY_NET_LIMITS,
  parseNet,
  netMeanPosterior,
  netOpen,
  netStep,
  netFinish,
  oxyNetStages,
  readBuiltinNet,
  netPeek,
  netQueue
};
