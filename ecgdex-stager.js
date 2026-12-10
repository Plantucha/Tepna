/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * ecgdex-stager.js — sleep stages for an ECGDex night from the BUILT-IN STAGE NETWORK: the night's
 * beat series → the 261 columns of `ECGFEAT.nightFeatures` (blocks `ecg-hrv` and `ecg-delta`, with
 * context, then `time_of_night`) → the five members of the Klimbat strap feature network → the plain
 * mean of their posteriors → the class with the largest mean. One answer per 30 s epoch, four
 * classes: wake, light, deep, REM.
 *
 * THE WEIGHTS SHIP. They are the member `strap/feature-net` of Klimbat release v0.4.0 (CC BY 4.0), in
 * the `tepna-seqnet/2` file `ecg-klimbat-feature-net-v0.4.0-f16.json`, which the page inlines as a
 * data block. `tools/klimbat-seqnet-convert.mjs` made the file and checked each weight file against
 * the release manifest. The page stores half precision; `tests/ecgdex-stager-tests.mjs` holds that
 * file against posteriors of the unrounded weights.
 *
 * THE NETWORK READS NO BREATHING SERIES. The strap member was fitted without a belt block, so the
 * strap accelerometer is no input here. The fitted formula of this node does read it; the two are
 * two sources with two input sets.
 *
 * IT IS A THIRD SERIES, AND IT RENAMES NO CLASS. The rule stager (`ECGDSP.stageSleep`, 300 s epochs)
 * and the fitted formula (30 s, behind its switch) stay as they are. This module maps no class onto
 * the rule stager's vocabulary: `light` is not N1 or N2.
 *
 * EACH EPOCH RECORD NAMES ITS OWN POPULATION (Shrike report 342). `nMeasured` and `nInputs` count
 * the ruled block's measured columns in that epoch against the whole ruled block, and the answer
 * carries `ruledPrefix`, `ruledInputs`, `spanSec` and `presenceScope`. The presence flags the network
 * reads are night-global, so `presenceScope` says so rather than leaving a reader to assume an epoch
 * scope. A policy prefix the layout does not produce refuses the night by name: the rule weighs no
 * column, and a rule that cannot run publishes no stage.
 *
 * THE REFUSAL POLICY IS THE NODE'S AND IT IS HANDED IN. `ECGDSP.ECG_STAGE_POLICY` is the ruling the
 * formula path already obeys (board #10180). The caller passes that object, so the two engines
 * cannot refuse under two rules, and this file holds no second copy of a threshold. §∅: a refused
 * epoch carries `stage: null` and its reason; the network still READ that epoch, with `miss` and the
 * presence flags as it was fitted.
 *
 * THE ARITHMETIC OF `tensorise` AND `parseNet` IS THE SAME AS IN `oxydex-stager.js`. It is repeated
 * here and not shared, because a shared copy would live in a module that OxyDex inlines, and one
 * line there moves OxyDex's code identity. Each copy is held by its own parity test against the
 * release code. `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md` logs the lift as an open item.
 *
 * Pure except the last block, which only runs inside a page.
 */
import { loadMembers, seqnetForward } from './tools/seqnet-infer.mjs';

const ECG_NET_FORMAT = 'tepna-seqnet/2';
const ECG_NET_DECODE = 'mean-argmax';
const ECG_NET_EPOCH_S = 30;
const ECG_NET_BLOCKS = ['ecg-hrv', 'ecg-delta'];
const ECG_NET_BLOCK_ID = 'ecBuiltinNet';
const CLIP = 8;

/* THE LIMITS RIDE ON THE ANSWER, so the page holds no second copy. Sentences 2 to 4 are the ones a
   reader cannot guess, and each is a statement of the release itself. */
const ECG_NET_LIMITS = [
  'The weights are the Klimbat strap feature network, release v0.4.0, five members averaged. They were fitted on the beat series of sleep-laboratory electrocardiogram leads of open corpora.',
  'The published agreement of the strap line was measured for these networks averaged with the electrocardiogram waveform networks. This page carries the feature networks only. The paper gives them alone a lower figure, on an earlier fit.',
  'The published agreement was measured with the nights scored in padded batches. This page scores one night alone, and the agreement of that way is not measured.',
  'The published test used sleep-laboratory leads. A chest strap is another device, and its agreement is not measured here.',
  'A heart signal separates the stages less well than an electroencephalogram.',
  'It scores after the night and not during it.',
  'Deep amount not validated. The strip shows where the network places deep sleep, and this node publishes no deep minute count and no deep share.',
  'The network reads no breathing series.',
  'A research aid, and not a diagnosis.'
];

/** Parse + validate a `tepna-seqnet/2` model file. Throws with a plain reason; never a half-read model. */
function parseNet(json) {
  if (!json || json.format !== ECG_NET_FORMAT) throw new Error(`not a ${ECG_NET_FORMAT} model file`);
  const names = json.inputs && json.inputs.names;
  const prefixes = json.inputs && json.inputs.block_prefixes;
  if (!Array.isArray(names) || !names.length) throw new Error('the model file names no inputs');
  if (!Array.isArray(prefixes) || !prefixes.length) throw new Error('the model file names no input blocks');
  if (json.decode !== ECG_NET_DECODE) throw new Error(`the model file asks for decode "${json.decode}", and this node knows ${ECG_NET_DECODE} only`);
  if (json.epoch_seconds !== ECG_NET_EPOCH_S) throw new Error(`the model file reads ${json.epoch_seconds} s epochs, and this layout makes ${ECG_NET_EPOCH_S} s ones`);
  const members = loadMembers(json);
  const stem = members[0].w['stem.weight'];
  if (!stem) throw new Error('the model file has no stem.weight');
  const kin = stem.shape[1];
  if (kin !== names.length + 1 + prefixes.length) throw new Error(`stem width ${kin} ≠ ${names.length} names + 1 missing-fraction + ${prefixes.length} presence flags`);
  const K = json.arch && json.arch.K;
  if (!Array.isArray(json.classes) || json.classes.length !== K) throw new Error('the class list is not as long as the head is wide');
  return { id: json.id || null, members, names, prefixes, classes: json.classes, source: json.source || null, storage: json.storage || null };
}

/**
 * The file's columns BY NAME in the file's order, then `miss` (the share of the epoch's columns that
 * are not measured), then one presence flag per block (1 when any cell of the block is measured in
 * the night). Not measured → 0, values cut to ±8. A name the layout does not make is a refusal.
 */
function tensoriseByNames(feat, names, prefixes) {
  const idx = new Map(feat.names.map((nm, j) => [nm, j]));
  const cols = names.map((nm) => {
    const j = idx.get(nm);
    if (j === undefined) throw new Error(`the model file expects feature "${nm}", which this layout does not produce`);
    return j;
  });
  const T = feat.X.length / feat.k;
  const kk = cols.length;
  const kin = kk + 1 + prefixes.length;
  const presence = prefixes.map((pre) => {
    for (let c = 0; c < kk; c++) {
      if (!names[c].startsWith(pre)) continue;
      for (let t = 0; t < T; t++) if (Number.isFinite(feat.X[t * feat.k + cols[c]])) return 1;
    }
    return 0;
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

/** The mean posterior of the members over one feature table (`{ X, k, names }`, NaN = not measured): Float64Array [T][K]. */
function netMeanPosterior(parsed, feat) {
  const { X, T } = tensoriseByNames(feat, parsed.names, parsed.prefixes);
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
 * `netFinish(job)` gives the answer.
 *
 * `beats` is `analyze().stageBeats`. `spanSec` is the span the beats cover, which sets the epoch
 * count — never the file's nominal duration. `policy` is `ECGDSP.ECG_STAGE_POLICY`. `F` is the
 * feature module (`ECGFEAT`); it resolves through the global at CALL time when the caller hands none.
 */
function netOpen(parsed, beats, spanSec, policy, F) {
  const feats = F || (typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis).ECGFEAT : null);
  if (!parsed) return { answer: { err: 'this page carries no stage network' } };
  if (!feats) return { answer: { err: 'the stage feature block (ecgdex-stage-features.js) did not load' } };
  if (!policy || !policy.epoch || !Array.isArray(policy.night)) return { answer: { err: 'the node handed no refusal policy, so no epoch can be published' } };
  if (!beats || !beats.t || !beats.t.length) return { answer: { err: 'the night holds no beat series to score' } };
  if (!(spanSec > 0)) return { answer: { err: 'the beats carry no measured span, so the epoch count is unknown' } };
  const nEpochs = Math.floor(spanSec / ECG_NET_EPOCH_S);
  if (nEpochs < 1) return { answer: { err: 'the recording is shorter than one ' + ECG_NET_EPOCH_S + ' s epoch' } };
  let feat;
  let tensor;
  try {
    feat = feats.nightFeatures({ nEpochs, signals: { ecg: beats } }, ECG_NET_BLOCKS);
    tensor = tensoriseByNames(feat, parsed.names, parsed.prefixes);
  } catch (e) {
    return { answer: { err: 'the feature block refused the night: ' + ((e && e.message) || String(e)) } };
  }
  const T = tensor.T;
  /* THE RULED COLUMN FAMILY, READ BEFORE ANY ANSWER (Shrike report 342). Two modules hold this pair:
     the node writes the prefix into the policy, and the feature block names the columns. The old
     epoch loop guarded the division with `cols.length &&`, so a prefix the layout never produces
     refused NO epoch and every epoch reached the strip with `reason: null`. A rule that cannot run
     refuses the night here instead (CLAUDE.md §∅), and `tests/ecgdex-stager-tests.mjs` holds the pair. */
  const cols = [];
  for (let j = 0; j < feat.k; j++) if (feat.names[j].startsWith(policy.epoch.prefix)) cols.push(j);
  if (!cols.length)
    return {
      answer: {
        err: 'the refusal policy weighs the column family "' + policy.epoch.prefix + '", which this layout does not produce'
      }
    };
  const base = {
    engine: 'net',
    id: parsed.id,
    classes: parsed.classes,
    nEpochs: T,
    epochSec: ECG_NET_EPOCH_S,
    spanSec: spanSec,
    /* THE POPULATION OF THE EPOCH RULE, beside the answers it rules. `presenceScope` names the reach
       of the presence flags the network reads: one flag per block for the WHOLE night, so an epoch
       inside a wholly absent stretch still carries its block's night-global flag. */
    ruledPrefix: policy.epoch.prefix,
    ruledInputs: cols.length,
    presenceScope: 'night-global',
    limits: ECG_NET_LIMITS,
    members: parsed.members.length,
    release: parsed.source ? `${parsed.source.project || ''} ${parsed.source.release || ''}`.trim() : null,
    licence: (parsed.source && parsed.source.licence) || null,
    storage: parsed.storage
  };
  /* THE NIGHT RULES, IN THE RULED ORDER, and the first that fires names every epoch. */
  for (const rule of policy.night) {
    if (!blockMeasured(feat, rule.prefix)) {
      /* A NIGHT RULE FIRES BEFORE THE EPOCH RULE RUNS, so no epoch of this answer holds a measured
         count. `nMeasured` travels as `null` rather than as a 0 that reads as a measurement. */
      const epochs = Array.from({ length: T }, () => ({ stage: null, posterior: null, reason: rule.reason, nMeasured: null, nInputs: cols.length }));
      return { answer: { ...base, epochs, scored: 0, refused: T } };
    }
  }
  /* THE EPOCH RULE: the share of the ruled block's columns that are not measured in the epoch.
     `measuredAt` holds the other half of that fraction, and the fitted formula of this node already
     publishes it (`nMeasured` and `nInputs`, `stage-formula.js`). The tensor wrote `miss / kk` into
     the network's own miss channel and then dropped it, so a stage over an epoch at 49 % absent
     reached the strip with `reason: null`, which reads as measured. The network reads the same
     tensor it was fitted on, and neither count enters it. */
  const refusedAt = new Uint8Array(T);
  const measuredAt = new Int32Array(T);
  for (let t = 0; t < T; t++) {
    let miss = 0;
    for (const j of cols) if (!Number.isFinite(feat.X[t * feat.k + j])) miss++;
    measuredAt[t] = cols.length - miss;
    if (miss / cols.length >= policy.epoch.threshold) refusedAt[t] = 1;
  }
  return {
    job: { parsed, base, X: tensor.X, T, K: parsed.classes.length, refusedAt, measuredAt, nInputs: cols.length, reason: policy.epoch.reason, sum: new Float64Array(T * parsed.classes.length), next: 0 }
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
  const { T, K, sum, refusedAt, measuredAt, nInputs, parsed } = job;
  const n = parsed.members.length;
  const epochs = new Array(T);
  let scored = 0;
  for (let t = 0; t < T; t++) {
    /* EVERY RECORD CARRIES ITS OWN POPULATION, refused or scored (Shrike report 342). `nMeasured`
       counts the ruled block's measured columns in THIS epoch, and `nInputs` is the whole ruled
       block. A reader needs no threshold to see how much of the epoch the answer rests on. */
    const pop = { nMeasured: measuredAt[t], nInputs: nInputs };
    if (refusedAt[t]) {
      epochs[t] = { stage: null, posterior: null, reason: job.reason, ...pop };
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
 * The network path in one call: a night's beat series in, one answer per 30 s epoch out. Returns
 * `{ err }` and never throws. §∅: a refused epoch carries `stage: null` and its reason.
 */
function ecgNetStages(parsed, beats, spanSec, policy, F) {
  const o = netOpen(parsed, beats, spanSec, policy, F);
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
 * The page's own network, read from a DATA block. An absent, empty or unreadable block leaves the
 * network null with a stated reason. In the development `.src.html` form the block is empty: a
 * `type="application/json"` script's `src` is not fetched, so the unbundled page carries no network
 * and says so.
 */
function readBuiltinNet(doc) {
  const el = doc && doc.getElementById ? doc.getElementById(ECG_NET_BLOCK_ID) : null;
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
   One member over a whole night costs a fraction of a second, and scoring inside the render would
   hold the page for five of them. The page asks for a night and draws a "scoring" line; this queue
   runs one member a tick and calls back when the answer is cached. The 2.9 MB block is parsed ONCE,
   on the first job and never at page load.

   THE CACHE IS KEYED ON THE ANALYSIS OBJECT, in a WeakMap, so the answer never rides on an object
   the export reads, a second render scores nothing twice, and a new recording cannot show the old
   night's strip. */
const NET_QUEUE = { built: null, jobs: [], running: false, answers: new WeakMap() };
function netPeek(key) {
  return key ? NET_QUEUE.answers.get(key) || null : null;
}
/** `key` = the analysis object; `night` = `{ beats, spanSec, policy }`; `done` is called once the answer is cached. */
function netQueue(key, night, done, doc, defer) {
  if (!key) return;
  if (NET_QUEUE.answers.has(key)) {
    if (done) done();
    return;
  }
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const later = defer || ((fn) => setTimeout(fn, 0));
  const have = NET_QUEUE.jobs.find((j) => j.key === key);
  if (have) {
    have.done = done || have.done; // the LATEST render owns the slot
    return;
  }
  NET_QUEUE.jobs.push({ key, night: night || {}, done: done || null, job: null });
  if (NET_QUEUE.running) return;
  NET_QUEUE.running = true;
  const settle = (entry, answer) => {
    NET_QUEUE.answers.set(entry.key, answer);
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
        const o = netOpen(NET_QUEUE.built.net, entry.night.beats, entry.night.spanSec, entry.night.policy);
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

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const w = /** @type {any} */ (window);
  w.ECGDexStager = { parseNet, ecgNetStages, readBuiltinNet, netPeek, netQueue, ECG_NET_LIMITS, ECG_NET_EPOCH_S };
}

export { ECG_NET_FORMAT, ECG_NET_EPOCH_S, ECG_NET_BLOCKS, ECG_NET_LIMITS, parseNet, tensoriseByNames, netMeanPosterior, netOpen, netStep, netFinish, ecgNetStages, readBuiltinNet, netPeek, netQueue };
