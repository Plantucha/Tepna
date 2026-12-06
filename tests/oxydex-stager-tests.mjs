// Tepna — tests/oxydex-stager-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The OxyDex stager's plumbing (oxydex-stager.js), with a tiny random model built HERE: the series →
   night contract, selection of columns BY NAME from the weights file, the presence flags (motion
   absent by design), the refusal on an unknown name or a malformed file, the stage/minute bookkeeping
   and the hypnogram markup. The arithmetic of the net is proven in seqnet-port-tests; nothing here
   asserts a κ. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
/* The evaluator is a classic script that assigns `DexStageFormula` to the global: a side-effect
   import, evaluated before the stager module below, because the stager resolves the name at CALL
   time and this file calls it. */
import '../stage-formula.js';
import { EPOCH_S, nightFeatures, STAGES } from '../tools/stage-lab-core.mjs';
import {
  BLOCKS_USED,
  formulaForNight,
  formulaSvg,
  hypnogramSvg,
  netMeanPosterior,
  netPeek,
  netQueue,
  nightFromSeries,
  OXY_NET_LIMITS,
  oxyNetStages,
  parseNet,
  readBuiltinNet,
  OXY_STAGE_EPOCH_S,
  OXY_STAGE_POLICY,
  oxyFormulaStages,
  parseWeights,
  readBuiltinModel,
  stageFromSeries,
  tensoriseByNames
} from '../oxydex-stager.js';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};

// a seeded random tepna-seqnet/1 file, ch 8, over six named oxy1 columns (kin 6 + 1 + 3 = 10)
let seed = 3;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296 - 0.5;
};
const NAMES = ['spo2.mean@60s', 'spo2.sd@60s', 'pulse.mean@60s', 'pulse.sd@60s', 'mbit.mean@60s', 'time_of_night'];
function randomWeights(names, ch = 8, K = 4) {
  const kin = names.length + 1 + 3;
  const layer = (shape, scale = 0.3) => ({ shape, data: Array.from({ length: shape.reduce((a, b) => a * b, 1) }, () => rnd() * scale) });
  const layers = { 'stem.weight': layer([ch, kin, 1]), 'stem.bias': layer([ch]) };
  for (let i = 0; i < 6; i++) {
    layers[`blocks.${i}.c1.weight`] = layer([ch, ch, 5]);
    layers[`blocks.${i}.c1.bias`] = layer([ch]);
    layers[`blocks.${i}.n.weight`] = { shape: [ch], data: Array(ch).fill(1) };
    layers[`blocks.${i}.n.bias`] = layer([ch]);
    layers[`blocks.${i}.c2.weight`] = layer([ch, ch, 1]);
    layers[`blocks.${i}.c2.bias`] = layer([ch]);
  }
  for (const sfx of ['', '_reverse']) {
    layers[`gru.weight_ih_l0${sfx}`] = layer([3 * ch, ch]);
    layers[`gru.weight_hh_l0${sfx}`] = layer([3 * ch, ch]);
    layers[`gru.bias_ih_l0${sfx}`] = layer([3 * ch]);
    layers[`gru.bias_hh_l0${sfx}`] = layer([3 * ch]);
  }
  layers['out.weight'] = layer([K, 2 * ch]);
  layers['out.bias'] = layer([K]);
  const u = Math.log(1 / K);
  return {
    format: 'tepna-seqnet/1',
    arch: { K, ch, k: 5, dilations: [1, 2, 4, 8, 16, 32], groupnorm_groups: 8, gn_eps: 1e-5 },
    meta: {
      names,
      block_prefixes: ['spo2.', 'pulse.', 'motion.'],
      logT: Array.from({ length: K }, () => Array(K).fill(u)),
      logPrior: Array(K).fill(u),
      tag: 'test',
      fold: 0,
      inner_val_kappa: 0.5,
      class_weight: 'none',
      cohorts: 'a,b',
      random: true
    },
    layers
  };
}

// ── series → night ─────────────────────────────────────────────────────────────────────────────────
{
  const n = 40;
  const spo2 = Array.from({ length: EPOCH_S * n + 17 }, (_, i) => (i % 97 === 0 ? null : 94 + Math.sin(i / 50)));
  const hr = Array.from({ length: EPOCH_S * n + 17 }, (_, i) => (i % 101 === 0 ? 250 : 58 + Math.cos(i / 70) * 4));
  const night = nightFromSeries(spo2, hr);
  ok(night.nEpochs === n, `a trailing partial epoch is dropped: ${night.nEpochs} epochs`);
  ok(Number.isNaN(night.signals.spo2.data[0]) && Number.isInteger(night.signals.spo2.data[1]), 'SpO₂: a null second stays missing, the rest is harmonised to whole percent');
  ok(Number.isNaN(night.signals.pulse.data[101]) && night.signals.pulse.data[1] > 50, 'pulse: 250 bpm is out of range → missing');
  ok(!('motion' in night.signals), 'motion is ABSENT by design (the ring byte was never a training input)');
  ok(nightFromSeries([], []) === null && nightFromSeries(Array(29).fill(95), null) === null, 'fewer than one whole epoch → null, never a one-epoch guess');
}

// ── weights: format, names, width ──────────────────────────────────────────────────────────────────
{
  const good = randomWeights(NAMES);
  const parsed = parseWeights(good);
  ok(parsed.meta.names.length === 6 && parsed.model.arch.ch === 8, 'a valid file parses');
  const thrown = (f) => {
    try {
      f();
      return null;
    } catch (e) {
      return e.message;
    }
  };
  ok(/not a tepna-seqnet\/1/.test(thrown(() => parseWeights({ format: 'x' }))), 'wrong format is refused');
  ok(/meta\.names/.test(thrown(() => parseWeights({ ...good, meta: { ...good.meta, names: [] } }))), 'a file without names is refused');
  const bad = randomWeights(NAMES);
  bad.layers['stem.weight'].shape = [8, 11, 1];
  ok(/stem width/.test(thrown(() => parseWeights(bad))), 'a stem width that does not match names + flags is refused');
  const unknown = randomWeights([...NAMES.slice(0, 5), 'spo2.no-such-column@1s']);
  const n = 20;
  const spo2 = Array(EPOCH_S * n).fill(95);
  const hr = Array(EPOCH_S * n).fill(60);
  ok(/does not produce/.test(thrown(() => stageFromSeries(parseWeights(unknown), spo2, hr))), 'an unknown feature name is a refusal, never a zero column');
}

// ── staging: shapes, presence, minutes ─────────────────────────────────────────────────────────────
{
  const parsed = parseWeights(randomWeights(NAMES));
  const n = 24;
  const spo2 = Array.from({ length: EPOCH_S * n }, (_, i) => 93 + (((i / 300) | 0) % 4));
  const hr = Array.from({ length: EPOCH_S * n }, (_, i) => 55 + (((i / 200) | 0) % 9));
  const r = stageFromSeries(parsed, spo2, hr);
  ok(r.nEpochs === n && r.stages.length === n && r.proba.length === n * 4, `one stage per epoch: ${r.stages.length}`);
  ok(
    Array.from(r.stages).every((s) => s >= 0 && s < STAGES.length),
    'every stage is one of the four'
  );
  ok(r.presence.spo2 === 1 && r.presence.pulse === 1 && r.presence.motion === 0, `presence flags spo2/pulse/motion = ${r.presence.spo2}/${r.presence.pulse}/${r.presence.motion}`);
  const total = Object.values(r.minutes).reduce((a, b) => a + b, 0);
  ok(Math.abs(total - (n * EPOCH_S) / 60) < 1e-9, `stage minutes sum to the night: ${total}`);
  ok(r.model.tag === 'test' && r.model.fold === 0 && r.model.innerValKappa === 0.5 && r.model.cohorts === 2 && r.model.random === true, 'the model provenance travels with the result');
  /* ── EGS-1 · THE CONTROL PATH OBEYS THE NODE'S ONE RULE (Shrike report 365) ────────────────────
     `stageNight` read no policy, so a night with a wholly absent ruled block reached the card as
     four stage minutes. The net path refuses such a night by name, and this path now refuses it
     under the SAME object. The leg below asserted the old answer, and it states the new one. */
  const r2 = stageFromSeries(parsed, spo2, null);
  ok(
    r2.stages === null && r2.minutes === null && r2.refusedReason === 'no-pulse-block' && r2.presence.pulse === 0 && r2.presence.spo2 === 1 && r2.nEpochs === n,
    `no pulse series → the night refuses by name, and the flags are measured: ${r2.refusedReason}, spo2 ${r2.presence.spo2}`
  );
  const r3 = stageFromSeries(parsed, null, hr);
  ok(
    r3.stages === null && r3.minutes === null && r3.refusedReason === 'no-spo2-block' && r3.refused === r3.nEpochs && r3.scored === 0,
    `no SpO₂ series → no stage minute, and the card is told why: ${r3.refusedReason}`
  );
  ok(
    r.minutesBasis === 'every-decoded-epoch' && r.scored + r.refused === r.nEpochs && r.scored === n && r.refused === 0,
    `a scored night names the basis of its minutes and counts the epochs behind them: ${r.minutesBasis}, ${r.scored} of ${r.nEpochs}`
  );
  ok(
    OXY_STAGE_POLICY.night.map((x) => x.prefix).join() === 'spo2.,pulse.',
    `the two refusals above are the node's own night rules, in its order: ${OXY_STAGE_POLICY.night.map((x) => x.prefix).join()}`
  );
  // tensorise by name: the missing-fraction column and the clip
  const feat = { k: 2, names: ['a', 'b'], X: Float32Array.from([NaN, 9, 1, -9]) };
  const t = tensoriseByNames(feat, ['b', 'a'], ['a', 'b']);
  ok(
    t.kin === 5 && t.X[0] === 8 && t.X[1] === 0 && t.X[2] === 0.5 && t.X[5] === -8 && t.X[6] === 1 && t.X[7] === 0,
    `by-name order, clip ±8, missing fraction, presence: ${Array.from(t.X).join(',')}`
  );
}

// ── hypnogram markup ────────────────────────────────────────────────────────────────────────────────
{
  const svg = hypnogramSvg(Int32Array.from([0, 0, 1, 1, 1, 2, 3, 3]), 100, 40);
  ok(svg.startsWith('<svg') && (svg.match(/<rect /g) || []).length === 4 && /Wake/.test(svg) && /REM/.test(svg), `one rect per run of equal stages (4), lane labels present`);
}

/* ════ THE FITTED STAGE FORMULA'S WIRING ══════════════════════════════════════════════════════════
   `briefs/OXYDEX-STAGE-FORMULA-2026-11-29-BRIEF.md` §3b. Pull request 1 held `stage-formula.js` over
   these coefficients and reproduced the fit's own posteriors from the COMMITTED feature vector. This
   block holds the WIRING: the node's own path from two 1 Hz series to a stage, over the real model
   file, and the refusals @kestrel ruled in board #10184.

   THE PARITY LEG IS THE POINT. It regenerates the vector's own seeded night, hands the SERIES to
   `oxyFormulaStages` — not the features — and holds every epoch against the stage the fit stored. A
   wiring that selected columns by INDEX, harmonised the wrong series, or dropped an epoch would
   still pass every leg of pull request 1 and fail here.

   AND EVERY REFUSAL LEG ASSERTS BOTH SIDES. A policy that refuses everything passes a one-sided
   test: each case below is paired with a control that must NOT refuse. */
{
  const model = JSON.parse(readFileSync(new URL('../oxy-two-pass-f4-dis-2026-11-24.json', import.meta.url), 'utf8'));
  const vec = JSON.parse(readFileSync(new URL('./vectors/oxydex-stage-model.json', import.meta.url), 'utf8'));
  const feat = JSON.parse(readFileSync(new URL('./vectors/oxydex-stage-features.json', import.meta.url), 'utf8'));

  /* THE RULED POLICY IS READ AND NEVER RETYPED. @kestrel ruled the thresholds and the ORDER of the
     two night rules (board #10184 items 1 and 2); the vector carries the ruling, so this leg
     compares the node against the ruling itself. A node that drifts from it reds here and not in a
     reader's hypnogram. */
  const ruled = vec.refusal;
  ok(
    OXY_STAGE_POLICY.epoch.prefix === ruled.epoch.prefix && OXY_STAGE_POLICY.epoch.threshold === ruled.epoch.threshold && OXY_STAGE_POLICY.epoch.reason === ruled.epoch.reason,
    `the node's epoch rule is the ruled one: ${JSON.stringify(OXY_STAGE_POLICY.epoch)}`
  );
  ok(JSON.stringify(OXY_STAGE_POLICY.night) === JSON.stringify(ruled.night), `the node's night rules are the ruled ones, IN THE RULED ORDER: ${JSON.stringify(OXY_STAGE_POLICY.night)}`);
  ok(OXY_STAGE_EPOCH_S === EPOCH_S && OXY_STAGE_EPOCH_S === 30, `the node's epoch is the layout's own 30 s: ${OXY_STAGE_EPOCH_S}`);

  /* THE VECTOR'S OWN SEEDED NIGHT, regenerated here from the same seed and the same steps. The
     generator is pinned against the vector's `generator_check` BEFORE any stage is read: a drift in
     the generator would otherwise read as a drift in the wiring, and the test would name the wrong
     file. */
  const synthNight = () => {
    let seedA = 20261130 >>> 0;
    const rnd = () => {
      seedA = (seedA + 0x6d2b79f5) >>> 0;
      let t = seedA;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const gauss = () => {
      let u = 0;
      for (let k = 0; k < 12; k++) u += rnd();
      return u - 6;
    };
    const nEp = 160,
      nSec = nEp * 30,
      TWO_PI = 2 * Math.PI;
    const seg = (t) => {
      const e = Math.floor(t / 30);
      return e < 30 ? 0 : e < 60 ? 1 : e < 100 ? 2 : e < 130 ? 3 : 4;
    };
    const spo2 = new Float64Array(nSec),
      depth = new Float64Array(nSec);
    for (let t = 1800; t < 3000; t += 45) {
      const dd = 4 + 3 * rnd();
      for (let j = 0; j < 20; j++) depth[t + j] = dd * (1 - Math.abs(j - 10) / 10);
    }
    let ar = 0;
    for (let t = 0; t < nSec; t++) {
      ar = 0.8 * ar + 0.3 * gauss();
      spo2[t] = Math.round((96 + Math.sin((TWO_PI * t) / 900) + ar - depth[t]) * 10) / 10;
    }
    for (let t = 3000; t < 3090; t++) spo2[t] = NaN;
    for (let t = 4200; t < 4215; t++) spo2[t] = NaN;
    const BASE = [62, 56, 52, 60, 58],
      NOISE = [1.5, 0.8, 0.5, 1.8, 1.0],
      pulse = new Float64Array(nSec);
    let ap = 0;
    for (let t = 0; t < nSec; t++) {
      const sg = seg(t);
      ap = 0.9 * ap + NOISE[sg] * gauss();
      const rise = t >= 1800 && t < 3000 && (t - 1800) % 45 >= 20 && (t - 1800) % 45 < 30 ? 8 : 0;
      pulse[t] = Math.round(BASE[sg] + 3 * Math.sin(TWO_PI * 0.02 * t) + 2 * Math.sin(TWO_PI * 0.1 * t) + ap + rise);
    }
    for (let t = 1500; t < 1530; t++) pulse[t] = NaN;
    for (let t = 3000; t < 3090; t++) pulse[t] = NaN;
    return { nEpochs: nEp, spo2: Array.from(spo2), pulse: Array.from(pulse) };
  };
  const sumOf = (v) => {
    let s = 0,
      q = 0;
    for (const x of v)
      if (Number.isFinite(x)) {
        s += x;
        q++;
      }
    return [q, Number(s.toPrecision(12))];
  };
  const raw = synthNight();
  const gc = feat.generator_check;
  ok(JSON.stringify(sumOf(raw.spo2)) === JSON.stringify(gc.spo2_raw_measured_and_sum), `the regenerated SpO2 series is the one the vector was made from: ${JSON.stringify(sumOf(raw.spo2))}`);
  ok(JSON.stringify(sumOf(raw.pulse)) === JSON.stringify(gc.pulse_measured_and_sum), `…and the regenerated pulse series matches too: ${JSON.stringify(sumOf(raw.pulse))}`);

  /* ── PARITY · THE WIRING REPRODUCES THE FIT, FROM THE SERIES ─────────────────────────────────── */
  const full = oxyFormulaStages(model, raw.spo2, raw.pulse);
  ok(!full.err, `the node scores the night: ${full.err || 'no refusal'}`);
  const want = feat.expected[model.id].full.stages;
  const LETTER = { wake: 'W', light: 'L', deep: 'D', REM: 'R' };
  const got = (full.epochs || []).map((e) => (e.stage == null ? '.' : LETTER[e.stage] || '?')).join('');
  ok(got === want, `every one of the ${want.length} epochs takes the stage the fit stored, from the SERIES and not the committed features\n      want ${want}\n      got  ${got}`);
  ok(full.nEpochs === 160 && full.scored === 160 && full.refused === 0, `a clean night scores every epoch: ${full.scored}/${full.nEpochs}, ${full.refused} refused`);
  ok(
    full.engine === 'formula' && full.id === model.id && full.modelSha16 === model.source.sha256_16,
    `the answer names its engine, its model id and the file digest: ${full.engine} ${full.id} ${full.modelSha16}`
  );
  ok(full.epochSec === 30 && Array.isArray(full.limits) && full.limits.length > 0, 'the answer carries the epoch width and the limits the surface must state');
  ok(
    full.epochs.every((e) => (e.stage == null) !== (e.reason == null)),
    '§∅ · every epoch carries a stage OR a named reason, never both and never neither'
  );
  ok(
    full.limits.some((l) => l.indexOf('Deep amount not validated') === 0),
    `the limits carry the ruled deep sentence verbatim: ${JSON.stringify(full.limits)}`
  );
  /* EVERY LIMIT @finch's `SPEC.md` §4 asks for, named one by one. A list that lost a sentence is a
     surface that overclaims, and a length check would not see it. */
  for (const phrase of ['fitted on the oximeter channels', 'less well than an electroencephalogram', 'after the night and not during it', 'ring motion byte is not an input', 'not a diagnosis']) {
    ok(
      full.limits.some((l) => l.indexOf(phrase) >= 0),
      `the limits state: ${phrase}`
    );
  }

  /* ── §∅ · THE TWO NIGHT RULES, AND THEIR ORDER ───────────────────────────────────────────────── */
  const noPulse = oxyFormulaStages(model, raw.spo2, null);
  ok(
    !noPulse.err && noPulse.scored === 0 && noPulse.refused === 160 && noPulse.epochs.every((e) => e.reason === 'no-pulse-block'),
    `§∅ a night with no pulse series refuses every epoch by name: ${noPulse.err || noPulse.epochs[0].reason}`
  );
  const noSpo2 = oxyFormulaStages(model, null, raw.pulse);
  ok(
    !noSpo2.err && noSpo2.scored === 0 && noSpo2.refused === 160 && noSpo2.epochs.every((e) => e.reason === 'no-spo2-block'),
    `§∅ a night with no SpO2 series refuses every epoch by name: ${noSpo2.err || noSpo2.epochs[0].reason}`
  );
  const dead = Array(160 * 30).fill(null);
  const both = oxyFormulaStages(model, dead, dead);
  ok(
    !both.err && both.refused === 160 && both.epochs[0].reason === 'no-spo2-block',
    `§∅ the engine takes the FIRST ruled rule, so a night missing both blocks reads no-spo2-block: ${both.err || both.epochs[0].reason}`
  );

  /* ── §∅ · THE EPOCH RULE, AND A CONTROL THAT MUST NOT FIRE ───────────────────────────────────
     MEASURED, not assumed: 135 `spo2.` columns reach far past their own epoch, so a short outage
     leaves most of them measured and the epoch keeps its stage. A ten-minute outage is the first
     one in this night that crosses the ruled half, and it refuses only the epochs INSIDE it. That
     is exactly §∅'s line — reduced coverage annotates, a discontinuity refuses — and a rule that
     refused the five-minute hole as well would be "refuse when in doubt". */
  const holed = (epochs) => {
    const sp = raw.spo2.slice();
    const a = Math.floor((160 - epochs) / 2) * 30;
    for (let t = a; t < a + epochs * 30; t++) sp[t] = null;
    return oxyFormulaStages(model, sp, raw.pulse);
  };
  const short = holed(10);
  ok(!short.err && short.refused === 0, `§∅ CONTROL · a five-minute SpO2 outage refuses NO epoch — reduced coverage annotates: ${short.err || short.refused + ' refused'}`);
  const long = holed(20);
  const refusedAt = long.epochs.map((e, i) => (e.reason ? i : -1)).filter((i) => i >= 0);
  ok(
    !long.err && long.refused === 16 && long.epochs.every((e) => !e.reason || e.reason === 'spo2-unmeasured'),
    `§∅ a ten-minute SpO2 outage refuses 16 epochs as spo2-unmeasured: ${long.err || long.refused + ' refused'}`
  );
  ok(refusedAt[0] === 72 && refusedAt[refusedAt.length - 1] === 87, `§∅ …and every refusal sits INSIDE the outage [70,90): ${refusedAt[0]}..${refusedAt[refusedAt.length - 1]}`);
  ok(
    long.epochs.every((e) => e.stage != null || e.posterior === null),
    '§∅ …and a refused epoch carries no posterior, so no surface can read a stage out of one'
  );

  /* ── THE SECOND PASS'S REACH IS THE SCHEMA'S, AND BOTH SIDES OF IT ───────────────────────────
     A reach the node copied would drift from the engine's, and the drift reads as a night that
     scores on one and refuses on the other. */
  ok(DexStageFormula.SECOND_PASS_REACH === 160 && DexStageFormula.hasSecondPass(model) === true, `the engine states the reach and reads this file as two-pass: ${DexStageFormula.SECOND_PASS_REACH}`);
  ok(readFileSync(new URL('../oxydex-stager.js', import.meta.url), 'utf8').indexOf('SECOND_PASS_REACH = ') < 0, 'the node declares no second copy of the reach');
  const at159 = oxyFormulaStages(model, raw.spo2.slice(0, 159 * 30), raw.pulse.slice(0, 159 * 30));
  ok(!!at159.err && at159.err.indexOf('160 epochs of context') > 0 && at159.err.indexOf('159') > 0, `a 159-epoch night refuses and names the reach: ${at159.err}`);
  const at160 = oxyFormulaStages(model, raw.spo2.slice(0, 160 * 30), raw.pulse.slice(0, 160 * 30));
  ok(!at160.err && at160.scored === 160, `BOTH SIDES · a 160-epoch night scores: ${at160.err || at160.scored + ' scored'}`);

  /* ── EVERY OTHER REFUSAL NAMES ITSELF, AND NOTHING THROWS ────────────────────────────────────── */
  ok(oxyFormulaStages(null, raw.spo2, raw.pulse).err === 'this page carries no stage model', 'an absent model refuses by name');
  ok(
    /reads schema none, not tepna\.stage-formula\/1/.test(oxyFormulaStages({}, raw.spo2, raw.pulse).err),
    `a file of another schema refuses and names both: ${oxyFormulaStages({}, raw.spo2, raw.pulse).err}`
  );
  ok(/holds no whole 30 s epoch/.test(oxyFormulaStages(model, [95, 95], [60, 60]).err), 'a recording under one epoch refuses rather than guessing one epoch');
  const renamed = JSON.parse(JSON.stringify(model));
  renamed.inputs.names[7] = 'spo2.blorp@never';
  ok(
    /this layout does not produce/.test(oxyFormulaStages(renamed, raw.spo2, raw.pulse).err),
    `a column name the layout never produces refuses, never zero-fills: ${oxyFormulaStages(renamed, raw.spo2, raw.pulse).err}`
  );

  /* ── THE MODEL BLOCK IS READ FROM THE PAGE, AND AN ABSENT ONE NAMES ITSELF ───────────────────── */
  const docOf = (txt) => ({ getElementById: (id) => (id === 'oxBuiltinModel' && txt !== null ? { textContent: txt } : null) });
  ok(readBuiltinModel(docOf(null)).why === 'this page carries no built-in stage model block', 'no block at all names itself');
  ok(/unbundled development page/.test(readBuiltinModel(docOf('   ')).why), 'the empty block of the development page names itself rather than reading as a broken model');
  ok(/not readable JSON/.test(readBuiltinModel(docOf('{oops')).why), 'an unparseable block names itself');
  ok(/reads schema tepna\.other\/9, not/.test(readBuiltinModel(docOf('{"schema":"tepna.other/9"}')).why), 'a block of the wrong schema names both schemas');
  const read = readBuiltinModel(docOf(JSON.stringify(model)));
  ok(read.why === null && read.model.id === model.id, 'and the real file reads back as the model it is');

  /* ── THE STRIP · §∅ A REFUSED EPOCH DRAWS NOTHING ────────────────────────────────────────────── */
  const strip = formulaSvg([{ stage: 'wake' }, { stage: 'light' }, { stage: null, reason: 'spo2-unmeasured' }, { stage: 'deep' }, { stage: 'REM' }], model.classes, 100, 40);
  ok(strip.startsWith('<svg') && (strip.match(/<rect /g) || []).length === 4, `one rect per SCORED epoch and none for the refused one: ${(strip.match(/<rect /g) || []).length}`);
  ok(/wake/.test(strip) && /REM/.test(strip) && !/unknown/i.test(strip), 'the lanes are the file’s own four classes and there is no fifth lane for absence');
  ok(formulaSvg([], model.classes, 100, 40).indexOf('<rect') < 0, 'an empty night draws no bar at all');

  /* ── ONE EVALUATION PER NIGHT ────────────────────────────────────────────────────────────────── */
  const night = { spo2Series: raw.spo2, hrSeries: raw.pulse };
  const d = docOf(JSON.stringify(model));
  const a1 = formulaForNight(night, d);
  const a2 = formulaForNight(night, d);
  ok(a1 === a2 && night._stageFormula === a1, 'the answer is cached on the night, so a second render scores nothing twice');
  ok(formulaForNight(null, d) === null, 'and an absent night is null, never an empty answer');
}

/* ════ THE BUILT-IN NETWORK ═══════════════════════════════════════════════════════════════════════
   `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, unit KL-1. The page's default stage source is the
   Klimbat oximeter feature network, five members, stored in HALF precision.

   THE PARITY LEGS DECIDE WHETHER HALF PRECISION MAY SHIP. The reference posteriors come from the
   release's own network code over the UNROUNDED weights, so these legs hold three things at once:
   the JS port, the conversion, and the rounding. A file that fails them goes back to 32-bit storage.

   AND THE WIRING IS HELD FROM THE SERIES, as for the formula: the seeded night's two series go in,
   and every epoch must take the stage the reference gave from the committed features. */
{
  const pin = JSON.parse(readFileSync(new URL('./vectors/oxydex-klimbat-net.json', import.meta.url), 'utf8'));
  const feat = JSON.parse(readFileSync(new URL('./vectors/oxydex-stage-features.json', import.meta.url), 'utf8'));
  const bytes = readFileSync(new URL('../' + pin.model.file, import.meta.url));
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  ok(digest === pin.model.sha256_16, `the shipped network file is the pinned one: ${digest} against ${pin.model.sha256_16}`);
  const file = JSON.parse(bytes.toString('utf8'));
  ok(file.id === pin.model.id && file.format === 'tepna-seqnet/2' && file.storage === pin.model.storage, `id, format and storage are the pinned ones: ${file.id} ${file.format} ${file.storage}`);
  ok(
    JSON.stringify(file.members.map((m) => ({ file: m.file, sha256: m.sha256 }))) === JSON.stringify(pin.model.members) && file.members.length === 5,
    'the file names its five release weight files, each with the checksum of the release manifest'
  );
  ok(
    file.source.licence === 'CC-BY-4.0' && file.source.project === 'Klimbat' && file.source.release === 'v0.1.0',
    `the file states its source and licence: ${JSON.stringify(file.source).slice(0, 120)}`
  );
  ok(JSON.stringify(file.inputs.names) === JSON.stringify(feat.names), 'the network reads the 256 columns of the committed vector, by the same names in the same order');
  const net = parseNet(file);
  ok(net.members.length === 5 && net.classes.join() === 'wake,light,deep,rem' && net.prefixes.join() === 'spo2.,pulse.', `parsed: ${net.members.length} members, classes ${net.classes.join()}`);

  // the tables: the committed night, two blanked copies, and the seeded random table
  const k = feat.names.length;
  const full = Float32Array.from(feat.features.flat(), (v) => (v == null ? NaN : v));
  const blanked = (lo, hi) => {
    const Y = Float32Array.from(full);
    for (let t = 0; t < Y.length / k; t++) for (let j = lo; j < hi; j++) Y[t * k + j] = NaN;
    return Y;
  };
  const rt = pin.parity.random_table;
  const randomTable = () => {
    let a = rt.seed >>> 0;
    const r = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const X = new Float32Array(rt.epochs * rt.columns);
    for (let i = 0; i < X.length; i++) {
      let u = 0;
      for (let q = 0; q < 12; q++) u += r();
      u -= 6;
      X[i] = r() < 0.05 ? NaN : u * 1.5;
    }
    return X;
  };
  const tol = pin.parity.tolerance_abs;
  const LET = 'WLDR';
  let cells = 0;
  let worstAll = 0;
  for (const [name, c] of Object.entries(pin.parity.cases)) {
    const X = name.startsWith('random') ? randomTable() : c.blank_columns ? blanked(c.blank_columns[0], c.blank_columns[1]) : full;
    let nan = 0;
    for (const v of X) if (Number.isNaN(v)) nan++;
    ok(nan === c.not_measured_cells && X.length === c.epochs * k, `${name}: the table is the reference's own (${nan} cells not measured, ${c.epochs} epochs)`);
    const { mean, T, K } = netMeanPosterior(net, { X, k, names: feat.names });
    let worst = 0;
    let stages = '';
    for (let t = 0; t < T; t++) {
      let arg = 0;
      for (let cc = 0; cc < K; cc++) {
        worst = Math.max(worst, Math.abs(mean[t * K + cc] - c.mean_posterior[t][cc]));
        if (mean[t * K + cc] > mean[t * K + arg]) arg = cc;
      }
      stages += LET[arg];
    }
    cells += T * K;
    worstAll = Math.max(worstAll, worst);
    ok(worst <= tol, `${name}: the half-precision file is within ${tol} of the unrounded release weights on every mean posterior (worst ${worst.toExponential(2)})`);
    ok(stages === c.stages, `${name}: every one of the ${T} epochs takes the reference's stage`);
  }
  ok(
    cells === 2720 && worstAll > 1e-7,
    `CONTROL · ${cells} posterior cells compared, and the worst difference ${worstAll.toExponential(2)} is not zero — the rounding is real and the legs above measured it`
  );
  /* CONTROL · THE PARITY LEG CAN FAIL. One member dropped is the smallest wrong file. */
  {
    const four = { ...net, members: net.members.slice(0, 4) };
    const { mean, T, K } = netMeanPosterior(four, { X: full, k, names: feat.names });
    let worst = 0;
    for (let t = 0; t < T; t++) for (let cc = 0; cc < K; cc++) worst = Math.max(worst, Math.abs(mean[t * K + cc] - pin.parity.cases.synthetic_full.mean_posterior[t][cc]));
    ok(worst > tol, `CONTROL · four members instead of five miss the tolerance (${worst.toExponential(2)}), so the leg reads the mean of FIVE`);
  }

  /* ── THE WIRING, FROM THE SERIES ─────────────────────────────────────────────────────────────── */
  const synth = (() => {
    let seedA = 20261130 >>> 0;
    const rnd2 = () => {
      seedA = (seedA + 0x6d2b79f5) >>> 0;
      let t = seedA;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const gauss = () => {
      let u = 0;
      for (let q = 0; q < 12; q++) u += rnd2();
      return u - 6;
    };
    const nSec = 160 * 30,
      TWO_PI = 2 * Math.PI;
    const seg = (t) => {
      const e = Math.floor(t / 30);
      return e < 30 ? 0 : e < 60 ? 1 : e < 100 ? 2 : e < 130 ? 3 : 4;
    };
    const spo2 = new Float64Array(nSec),
      depth = new Float64Array(nSec);
    for (let t = 1800; t < 3000; t += 45) {
      const dd = 4 + 3 * rnd2();
      for (let j = 0; j < 20; j++) depth[t + j] = dd * (1 - Math.abs(j - 10) / 10);
    }
    let ar = 0;
    for (let t = 0; t < nSec; t++) {
      ar = 0.8 * ar + 0.3 * gauss();
      spo2[t] = Math.round((96 + Math.sin((TWO_PI * t) / 900) + ar - depth[t]) * 10) / 10;
    }
    for (let t = 3000; t < 3090; t++) spo2[t] = NaN;
    for (let t = 4200; t < 4215; t++) spo2[t] = NaN;
    const BASE = [62, 56, 52, 60, 58],
      NOISE = [1.5, 0.8, 0.5, 1.8, 1.0],
      pulse = new Float64Array(nSec);
    let ap = 0;
    for (let t = 0; t < nSec; t++) {
      const sg = seg(t);
      ap = 0.9 * ap + NOISE[sg] * gauss();
      const rise = t >= 1800 && t < 3000 && (t - 1800) % 45 >= 20 && (t - 1800) % 45 < 30 ? 8 : 0;
      pulse[t] = Math.round(BASE[sg] + 3 * Math.sin(TWO_PI * 0.02 * t) + 2 * Math.sin(TWO_PI * 0.1 * t) + ap + rise);
    }
    for (let t = 1500; t < 1530; t++) pulse[t] = NaN;
    for (let t = 3000; t < 3090; t++) pulse[t] = NaN;
    return { spo2: Array.from(spo2), pulse: Array.from(pulse) };
  })();
  const NAME_LET = { wake: 'W', light: 'L', deep: 'D', rem: 'R' };
  const ans = oxyNetStages(net, synth.spo2, synth.pulse);
  ok(!ans.err && ans.engine === 'net' && ans.id === pin.model.id && ans.members === 5, `the node scores the night with the built-in network: ${ans.err || ans.id}`);
  const got = (ans.epochs || []).map((e) => (e.stage == null ? '.' : NAME_LET[e.stage] || '?')).join('');
  ok(got === pin.parity.cases.synthetic_full.stages, `from the SERIES, every epoch takes the reference's stage\n      want ${pin.parity.cases.synthetic_full.stages}\n      got  ${got}`);
  ok(ans.nEpochs === 160 && ans.scored === 160 && ans.refused === 0, `a clean night scores every epoch: ${ans.scored}/${ans.nEpochs}`);
  /* ── EGS-1 · THE POPULATION BESIDE EACH EPOCH (Shrike report 365) ──────────────────────────────
     The epoch rule weighs `spo2.` alone, so an epoch whose pulse columns are all absent cleared it
     and reached the strip with `reason: null`. Each record now counts the measured columns of every
     family a night rule names, and the counts are held against the feature table itself. */
  {
    const table = nightFeatures(nightFromSeries(synth.spo2, synth.pulse), BLOCKS_USED);
    const famCols = {};
    for (const b of BLOCKS_USED) {
      const c = [];
      for (let j = 0; j < table.k; j++) if (table.names[j].startsWith(b + '.')) c.push(j);
      famCols[b] = c;
    }
    const bi = ans.blockInputs || {};
    ok(
      ans.ruledPrefix === OXY_STAGE_POLICY.epoch.prefix && ans.ruledInputs === famCols.spo2.length && ans.presenceScope === 'night-global',
      `the answer names the family it weighs and the reach of the presence flags: ${ans.ruledPrefix} over ${ans.ruledInputs} columns, ${famCols.spo2.length} counted`
    );
    ok(bi.spo2 === famCols.spo2.length && bi.pulse === famCols.pulse.length && bi.motion === undefined, `the answer sizes each ruled family: spo2 ${bi.spo2}, pulse ${bi.pulse}`);
    const want = { spo2: [], pulse: [] };
    for (const b of ['spo2', 'pulse'])
      for (let t = 0; t < ans.nEpochs; t++) {
        let m = 0;
        for (const j of famCols[b]) if (Number.isFinite(table.X[t * table.k + j])) m++;
        want[b].push(m);
      }
    ok(
      ans.epochs.every(
        (e, t) => e.nMeasured === want.spo2[t] && e.nInputs === famCols.spo2.length && (e.measuredByBlock || {}).spo2 === want.spo2[t] && (e.measuredByBlock || {}).pulse === want.pulse[t]
      ),
      `every record counts its own measured columns, family by family over ${ans.nEpochs} epochs`
    );
    /* THE SHAPE THE REPORT NAMES: a ten-minute island of pulse passes the night rule, and the
       epochs away from it then score on SpO2 alone. The stage does not move, and the record says how much pulse
       the epoch held. */
    const thin = oxyNetStages(
      net,
      synth.spo2,
      synth.pulse.map((v, i) => (i >= 1800 && i < 2400 ? v : null))
    );
    const blind = (thin.epochs || []).filter((e) => e.stage != null && (e.measuredByBlock || {}).pulse === 0);
    ok(!thin.err && blind.length > 0, `a scored epoch with no measured pulse column says so: ${thin.err || blind.length + ' of ' + thin.scored + ' scored'}`);
    ok(
      !thin.err && thin.epochs.every((e, t) => e.stage == null || e.stage === ans.epochs[t].stage || (e.measuredByBlock || {}).pulse !== want.pulse[t]),
      'the counts travel beside the answer and no count enters the network'
    );
  }
  ok(
    ans.epochs.every((e) => (e.stage == null) !== (e.reason == null)) && ans.epochs.every((e) => e.posterior.length === 4 && Math.abs(e.posterior.reduce((a, b) => a + b, 0) - 1) < 1e-5),
    '§∅ · every epoch carries a stage OR a named reason, and a scored epoch carries a posterior that sums to 1'
  );
  ok(
    ans.release === 'Klimbat v0.1.0' && ans.licence === 'CC-BY-4.0' && ans.limits === OXY_NET_LIMITS,
    `the answer names the release and the licence, and carries the limits: ${ans.release} ${ans.licence}`
  );
  for (const phrase of [
    'Klimbat oximeter feature network, release v0.1.0',
    'padded batches',
    'one night alone',
    'A ring is another device',
    'Deep amount not validated',
    'ring motion byte is not an input',
    'not a diagnosis'
  ]) {
    ok(
      OXY_NET_LIMITS.some((l) => l.indexOf(phrase) >= 0),
      `the network's limits state: ${phrase}`
    );
  }

  /* ── §∅ · THE NODE'S ONE POLICY GOVERNS THIS ENGINE TOO, AND BOTH SIDES OF EACH RULE ─────────── */
  const noPulse = oxyNetStages(net, synth.spo2, null);
  ok(
    !noPulse.err && noPulse.refused === 160 && noPulse.epochs.every((e) => e.reason === 'no-pulse-block' && e.posterior === null),
    `§∅ no pulse series refuses every epoch by name: ${noPulse.err || noPulse.epochs[0].reason}`
  );
  const noSpo2 = oxyNetStages(net, null, synth.pulse);
  ok(!noSpo2.err && noSpo2.refused === 160 && noSpo2.epochs.every((e) => e.reason === 'no-spo2-block'), `§∅ no SpO2 series refuses every epoch by name: ${noSpo2.err || noSpo2.epochs[0].reason}`);
  const dead = Array(160 * 30).fill(null);
  const both = oxyNetStages(net, dead, dead);
  ok(!both.err && both.refused === 160 && both.epochs[0].reason === 'no-spo2-block', `§∅ the FIRST ruled rule names a night missing both blocks: ${both.err || both.epochs[0].reason}`);
  const holed = (epochs) => {
    const sp = synth.spo2.slice();
    const a = Math.floor((160 - epochs) / 2) * 30;
    for (let t = a; t < a + epochs * 30; t++) sp[t] = null;
    return oxyNetStages(net, sp, synth.pulse);
  };
  const short = holed(10);
  ok(!short.err && short.refused === 0, `§∅ CONTROL · a five-minute SpO2 outage refuses NO epoch: ${short.err || short.refused + ' refused'}`);
  const long = holed(20);
  const at = long.epochs.map((e, i) => (e.reason ? i : -1)).filter((i) => i >= 0);
  ok(
    !long.err && long.refused === 16 && at[0] === 72 && at[at.length - 1] === 87 && long.epochs.every((e) => !e.reason || e.reason === 'spo2-unmeasured'),
    `§∅ a ten-minute SpO2 outage refuses the same 16 epochs the formula refuses, as spo2-unmeasured: ${long.refused} at ${at[0]}..${at[at.length - 1]}`
  );
  ok(long.scored === 144 && long.epochs[71].stage != null && long.epochs[88].stage != null, '§∅ …and the epochs beside the outage keep their stage — reduced coverage annotates');

  /* ── EVERY OTHER REFUSAL NAMES ITSELF ────────────────────────────────────────────────────────── */
  const thrown = (f) => {
    try {
      f();
      return null;
    } catch (e) {
      return e.message;
    }
  };
  ok(oxyNetStages(null, synth.spo2, synth.pulse).err === 'this page carries no stage network', 'an absent network refuses by name');
  ok(/holds no whole 30 s epoch/.test(oxyNetStages(net, [95], [60]).err), 'a recording under one epoch refuses');
  ok(/not a tepna-seqnet\/2/.test(thrown(() => parseNet({ format: 'tepna-seqnet/1' }))), 'a file of the other format is refused by name');
  ok(/knows mean-argmax only/.test(thrown(() => parseNet({ ...file, decode: 'viterbi' }))), 'a file that asks for another decode is refused — this node runs no Viterbi on this network');
  ok(/stem width/.test(thrown(() => parseNet({ ...file, inputs: { ...file.inputs, names: file.inputs.names.slice(1) } }))), 'a name list that does not fit the stem is refused');
  ok(/class list/.test(thrown(() => parseNet({ ...file, classes: ['wake', 'sleep'] }))), 'a class list that does not fit the head is refused');
  const renamed = { ...net, names: net.names.map((nm, i) => (i === 7 ? 'spo2.blorp@never' : nm)) };
  ok(/this layout does not produce/.test(oxyNetStages(renamed, synth.spo2, synth.pulse).err), 'a column the layout never produces refuses, never zero-fills');

  /* ── THE BLOCK IS READ FROM THE PAGE ─────────────────────────────────────────────────────────── */
  const docOf = (txt) => ({ getElementById: (id) => (id === 'oxBuiltinNet' && txt !== null ? { textContent: txt } : null) });
  ok(readBuiltinNet(docOf(null)).why === 'this page carries no built-in stage network block', 'no block at all names itself');
  ok(/unbundled development page/.test(readBuiltinNet(docOf(' ')).why), 'the empty block of the development page names itself');
  ok(/not readable JSON/.test(readBuiltinNet(docOf('{oops')).why), 'an unparseable block names itself');
  ok(/was refused: not a tepna-seqnet\/2/.test(readBuiltinNet(docOf('{"format":"x"}')).why), 'a block of another format names the refusal');

  /* ── THE QUEUE: ONE MEMBER A TICK, THE ANSWER ON THE NIGHT, ONE CALL BACK ────────────────────── */
  const ticks = [];
  const defer = (fn) => ticks.push(fn);
  const d = docOf(bytes.toString('utf8'));
  const nightA = { spo2Series: synth.spo2, hrSeries: synth.pulse };
  const nightB = { spo2Series: synth.spo2, hrSeries: null };
  let calledA = 0;
  let calledB = 0;
  netQueue(nightA, () => calledA++, d, defer);
  netQueue(nightB, () => calledB++, d, defer);
  // a second render of the same night: the LATEST callback owns the slot
  netQueue(
    nightA,
    () => {
      calledA += 10;
    },
    d,
    defer
  );
  ok(netPeek(nightA) === null && ticks.length === 1, 'asking for a night scores nothing in the caller’s own turn');
  let ran = 0;
  while (ticks.length && ran < 50) {
    ticks.shift()();
    ran++;
  }
  ok(ran === 8, `night A takes one tick to open and five for its members, night B one to refuse, and one last tick finds the queue empty: ${ran} ticks`);
  ok(calledA === 10 && calledB === 1, `each night calls back once, through its latest callback: A=${calledA} B=${calledB}`);
  const qa = netPeek(nightA);
  ok(!!qa && !qa.err && qa.epochs.map((e) => NAME_LET[e.stage]).join('') === pin.parity.cases.synthetic_full.stages, 'the queued answer is the one-call answer, epoch for epoch');
  ok(netPeek(nightB).epochs[0].reason === 'no-pulse-block', 'and a refused night is answered through the same queue');
  let again = 0;
  netQueue(nightA, () => again++, d, defer);
  ok(again === 1 && ticks.length === 0, 'a night that holds its answer calls back at once and queues nothing');

  /* ── THE STRIP NAMES ITS SOURCE ──────────────────────────────────────────────────────────────── */
  const strip = formulaSvg(qa.epochs, qa.classes, 100, 40, 'built-in stage network strip');
  ok(/aria-label="built-in stage network strip, 160 epochs"/.test(strip) && (strip.match(/<rect /g) || []).length === 160, 'the strip carries its own label and one bar per scored epoch');
  ok(/aria-label="fitted stage formula strip, 0 epochs"/.test(formulaSvg([], ['wake'], 100, 40)), 'CONTROL · the formula’s strip keeps its own label when no label is passed');
}

if (fails.length) {
  console.error(`oxydex-stager: ${fails.length} failed, ${pass} ok`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`oxydex-stager: all ${pass} checks ok`);
