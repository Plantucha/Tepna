/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * oxydex-stager.js — sleep stages for an OxyDex night from ONE stager, the built-in network: the
 * night's 1 Hz SpO₂ and pulse series → the stage-lab feature layout → the Klimbat oximeter feature
 * network the page carries as a `tepna-seqnet/2` data block → five members, averaged → the class with
 * the largest mean posterior, one stage per 30 s epoch.
 *
 * ONE STAGER, AND NO SECOND SOURCE (owner order of 2026-12-10, unit KL-4a). This module carried three
 * until that order: a control net that a reader loaded as a weights file, a fitted stage formula
 * behind a switch, and the built-in network. The first two are gone with their controls, their
 * registry entries and their model file. A reader of this page meets one strip and one set of limits.
 *
 * WHAT THE NETWORK SEES, AND WHAT IT DOES NOT. SpO₂ (harmonised the lab's way: 8 s centred mean, whole
 * percent, 50–100 else missing) and pulse (30–200 bpm else missing). The ring's motion byte is NOT fed:
 * no cohort of the fit carried it, so feeding it would be an untrained input dressed as a measurement.
 * The columns the network consumes are selected BY NAME from the model file's own list; a name the
 * layout does not produce is a refusal, never a zero.
 *
 * THE WEIGHTS ARE OPEN (CC BY 4.0), SO THEY SHIP. They are the weights of Klimbat release v0.4.0. The
 * manifest of that release holds the same SHA-256 for each weight file as release v0.1.0 did, so the
 * numbers of the model file did not change when the release number did; the file states the new tag.
 * See the banner above `OXY_NET_LIMITS`, and the banner above `OXY_STAGE_POLICY` for the refusal ruling.
 *
 * Pure except the window binding at the bottom, which only runs inside a page. Exports through one
 * list (the owned bundler leaves `export function` in place and strips `export const`'s binding).
 */
import { EPOCH_S, harmonizeSpo2Covered, nightFeatures } from './tools/stage-lab-core.mjs';
import { loadMembers, seqnetForward } from './tools/seqnet-infer.mjs';

const BLOCKS_USED = ['spo2', 'pulse', 'motion'];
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

/* 30 s, from `stage-lab-core.mjs` and not retyped: the epoch width is the layout's fact. */
const OXY_STAGE_EPOCH_S = EPOCH_S;

/* @kestrel's ruling, board #10184 items 1 and 2 (`briefs/OXYDEX-STAGE-FORMULA-2026-11-29-BRIEF.md`
   §4). The ruling was made for the fitted formula this node carried then, and its ground is the
   input contract and not the engine, so it governs the network too.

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

/**
 * The stage strip, as inline SVG: one lane per class in the FILE's own class order, one bar per
 * 30 s epoch. §∅ — A REFUSED EPOCH DRAWS NOTHING. A gap in the strip is the absence itself; a bar
 * in any lane for an epoch the node refused would be a stage this node never computed, and a bar in
 * a fifth "unknown" lane would make absence a class the fit never had.
 */
function stageStripSvg(epochs, classes, width, height, label) {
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
  return `<svg class="hypnogram" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${String(label || 'built-in stage network strip').replace(/[<>&"]/g, '')}, ${T} epochs">${bars}${labels}</svg>`;
}

/* ════ THE BUILT-IN NETWORK — THE NODE'S ONE STAGE SOURCE ═════════════════════════════════════════
   `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, units KL-1 and KL-4a. The page carries the Klimbat
   oximeter feature network (the weights of release v0.4.0, unchanged since v0.1.0) as an inlined
   `application/json` block of format `tepna-seqnet/2`. The forward pass is `seqnetForward` of
   `tools/seqnet-infer.mjs`.

   THREE RULES OF THE DECODE, AND EACH IS THE RELEASE'S OWN RULE.
   1. FIVE MEMBERS, AVERAGED. The posterior is the plain mean of the member posteriors.
   2. NO VITERBI. The stage is the class with the largest mean posterior. The release states that its
      published figures take the largest posterior and that the stored transition table chose a fit
      pass and nothing else, so a Viterbi pass here would be a stager nobody measured.
   3. TWO BLOCKS, NOT THREE. The file names `spo2.` and `pulse.`; the node still computes its three
      blocks and the columns are selected BY NAME.

   THE ABSENCE RULE IS THE NODE'S ONE RULE. `OXY_STAGE_POLICY` above is @kestrel's ruling for this
   node, and its ground is the input contract and not the engine: an oximeter writes both series. A
   second policy for a second engine would let one night score under one and refuse under the other
   for no reason a reader could see. The network still READS a refused epoch (it reads the whole
   night, with `miss` and the presence flags as it was fitted); this node publishes no stage for it.

   THE WEIGHTS ARE STORED IN HALF PRECISION. `tests/oxydex-stager-tests.mjs` holds the page's file
   against posteriors of the UNROUNDED release weights and states the tolerance. */
const NET_FORMAT = 'tepna-seqnet/2';
const NET_DECODE = 'mean-argmax';

/* THE LIMITS RIDE ON THE ANSWER, so the renderer holds no second copy.
   Sentence 2 is the one a reader cannot guess: the headline figure of the release is for the whole
   oximeter line, and this page carries one part of that line. Since release v0.3.0 the release scores
   each night alone, which is what this page does, so the earlier sentence about padded batches is
   gone. */
const OXY_NET_LIMITS = [
  'The weights are the Klimbat oximeter feature network, release v0.4.0, five members averaged. They were fitted on the oximeter channels of open sleep-laboratory and wearable corpora.',
  'The headline agreement of the release is for its oximeter line, which averages these five networks with fifteen larger ones. This page carries the five only. The release scores each night alone, as this page does.',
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
     ruled family. Neither count enters the tensor. */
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
 * The page's own network, read from a DATA block and never from code. The element's type is not
 * JavaScript, so nothing in it was ever evaluated. An absent, empty or unreadable block leaves the
 * network null with a stated reason.
 *
 * IN THE DEVELOPMENT `.src.html` FORM THE BLOCK IS EMPTY. A `type="application/json"` script's `src`
 * is not fetched by the browser and this node's CSP forbids the fetch anyway, so the unbundled page
 * carries no network and says so. The bundler inlines the file's bytes, so the built page carries it.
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

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const w = /** @type {any} */ (window);
  w.OxyDexStager = {
    nightFromSeries,
    stageStripSvg,
    OXY_STAGE_POLICY,
    parseNet,
    oxyNetStages,
    readBuiltinNet,
    netPeek,
    netQueue,
    OXY_NET_LIMITS
  };
}

export {
  BLOCKS_USED,
  seriesToSignal,
  nightFromSeries,
  tensoriseByNames,
  OXY_STAGE_EPOCH_S,
  OXY_STAGE_POLICY,
  stageStripSvg,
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
