// Tepna — tests/oxydex-stager-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The OxyDex stager (oxydex-stager.js): the series → night contract, and the built-in stage network
   from its model file to the strip. The page holds ONE stage source since unit KL-4a of
   `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`; the legs of the loaded control net and of the fitted
   formula left with them. The arithmetic of the net is proven in seqnet-port-tests; nothing here
   asserts a κ. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { serialize } from 'node:v8';
import { EPOCH_S, nightFeatures } from '../tools/stage-lab-core.mjs';
import { BLOCKS_USED, netMeanPosterior, netPeek, netQueue, nightFromSeries, OXY_NET_LIMITS, OXY_STAGE_POLICY, oxyNetStages, parseNet, readBuiltinNet, stageStripSvg } from '../oxydex-stager.js';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};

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

/* ════ THE BUILT-IN NETWORK ═══════════════════════════════════════════════════════════════════════
   `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, units KL-1 and KL-4a. The page's one stage source is
   the Klimbat oximeter feature network, five members, stored in HALF precision.

   THE PARITY LEGS DECIDE WHETHER HALF PRECISION MAY SHIP. The reference posteriors come from the
   release's own network code over the UNROUNDED weights, so these legs hold three things at once:
   the JS port, the conversion, and the rounding. A file that fails them goes back to 32-bit storage.

   AND THE WIRING IS HELD FROM THE SERIES: the seeded night's two series go in,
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
    file.source.licence === 'CC-BY-4.0' && file.source.project === 'Klimbat' && file.source.release === 'v0.4.0',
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
    ans.release === 'Klimbat v0.4.0' && ans.licence === 'CC-BY-4.0' && ans.limits === OXY_NET_LIMITS,
    `the answer names the release and the licence, and carries the limits: ${ans.release} ${ans.licence}`
  );
  for (const phrase of [
    'Klimbat oximeter feature network, release v0.4.0',
    'This page carries the five only',
    'scores each night alone',
    'these five networks alone agreed with the sleep laboratory at a kappa of 0.30 (95 % interval 0.28 to 0.32)',
    'the laboratory scored wake in only about one in four of the epochs that they called wake',
    'A ring is another device',
    'Deep amount not validated. The chart shows where the network places deep sleep',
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
    `§∅ a ten-minute SpO2 outage refuses 16 epochs, as spo2-unmeasured: ${long.refused} at ${at[0]}..${at[at.length - 1]}`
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

  /* THE WORKER OF THE PAGE GIVES THE BYTES OF THE PAGE (Kestrel #32178). The body of the worker is cut from the
     app, and each message is copied as a browser copies it. The two nights are the scored one and the refused one. */
  {
    const app = readFileSync(new URL('../oxydex-app.js', import.meta.url), 'utf8');
    const from = app.indexOf('function stageBody(w) {');
    const cut = app.slice(from, app.indexOf('\n}\n', from) + 3);
    ok(from > 0 && cut.includes('oxyNetStages'), 'ANTI-VACUITY: the body of the worker was cut from oxydex-app.js');
    const scored = (change) => {
      const out = [];
      const w = { performance, postMessage: (m) => out.push(structuredClone(m)), __dexEsm: { require: () => ({ readBuiltinNet, oxyNetStages }) } };
      new Function(`return ${cut}`)()(w);
      const send = (data) => w.onmessage({ data: structuredClone(data) });
      send({ net: bytes.toString('utf8') });
      for (const n of [nightA, nightB]) send({ spo2: change ? change(n.spo2Series) : n.spo2Series, hr: n.hrSeries });
      return out.slice(1).map((m) => serialize(m.out));
    };
    const page = [nightA, nightB].map((n) => serialize(structuredClone(n._stageNet))); // the encoder writes a copy and its original differently
    const lane = scored();
    ok(
      page.every((b, i) => b.equals(lane[i])),
      `the worker and the page give the same bytes for both nights: ${page.map((b) => b.length)} and ${lane.map((b) => b.length)}`
    );
    ok(!page[0].equals(scored((v) => v.slice().reverse())[0]), 'CONTROL: the same night with its SpO₂ turned round gives other bytes');
  }
  let again = 0;
  netQueue(nightA, () => again++, d, defer);
  ok(again === 1 && ticks.length === 0, 'a night that holds its answer calls back at once and queues nothing');

  /* ── MEASURED SECONDS BESIDE EACH EPOCH (Tern #26883, Lark #26878) ─────────────────────────────
     A feature window is longer than an epoch, so an epoch inside a hole keeps finite columns and can
     keep a stage. The record now counts the seconds of the signal inside the epoch, and the page
     states how many scored epochs hold none. All input is made up. */
  {
    const T = 240,
      AT = 120;
    let sd = 7;
    const rnd3 = () => {
      sd = (Math.imul(sd, 1103515245) + 12345) & 0x7fffffff;
      return sd / 0x7fffffff;
    };
    const sp = [],
      hr = [];
    for (let i = 0; i < T * EPOCH_S; i++) {
      sp.push(Math.round(95 + 1.5 * Math.sin(i / 47) + rnd3()));
      hr.push(Math.round(58 + 5 * Math.sin(i / 300) + 3 * rnd3()));
    }
    const cut = (a, sec) => a.map((v, i) => (i >= AT * EPOCH_S && i < AT * EPOCH_S + sec ? null : v));
    /* The stage each epoch takes from the feature table alone, on a path that holds no count. */
    const stagesOf = (a, b) => {
      const f = nightFeatures(nightFromSeries(a, b), BLOCKS_USED);
      const { mean, K } = netMeanPosterior(net, f);
      return Array.from({ length: T }, (_, t) => {
        let arg = 0;
        for (let c = 1; c < K; c++) if (mean[t * K + c] > mean[t * K + arg]) arg = c;
        return net.classes[arg];
      });
    };
    const inner = (() => {
      const r = readFileSync(new URL('../oxydex-render.js', import.meta.url), 'utf8');
      const src = r.slice(r.indexOf('function _ntAxis('), r.indexOf('/** Asleep/Awake strip')) + r.slice(r.indexOf('var OXY_NO_STAGE = '), r.indexOf('function oxyStageNetSection('));
      const w = {
        OxyDexStager: { netPeek: (n) => n._stageNet },
        DexParts: { hatchDef: () => '<hatch/>', hatchRect: (_id, _a, _b, _c, _d, why) => `<gap>${why}</gap>`, hatchNote: (_x, why) => `<note>${why}</note>` }
      };
      return new Function('window', 'escHTML', '_oxyBadgeById', '_ntPhone', 'C', '_ntClock', 'makeSVG', src + '\nreturn oxyStageNetInner;')(
        w,
        String,
        (id) => `<b data-badge="${id}"></b>`,
        () => false,
        {},
        String,
        (_w, _h, g) => `<svg >${g}</svg>`
      );
    })();
    const page = (r) => inner({ _stageNet: r });
    const line = (sN, pN, n) => `scored epochs with no measured second of their own: SpO₂ ${sN} · pulse ${pN} (of ${n};`;
    const cases = [
      { name: 'no hole', a: sp, b: hr, ep: 0, spo2: 0, pulse: 0 },
      { name: 'a 30 s hole in both', a: cut(sp, 30), b: cut(hr, 30), ep: 1, spo2: 1, pulse: 1 },
      { name: 'a 300 s hole in both', a: cut(sp, 300), b: cut(hr, 300), ep: 10, spo2: 10, pulse: 10 },
      { name: 'a 1 h pulse hole', a: sp, b: cut(hr, 3600), ep: 120, spo2: 0, pulse: 120 }
    ];
    for (const c of cases) {
      const r = oxyNetStages(net, c.a, c.b);
      const raw = (series, t) => series.slice(t * EPOCH_S, (t + 1) * EPOCH_S).filter((v) => v != null).length;
      ok(
        !r.err && r.epochs.every((e, t) => e.secondsByBlock && e.secondsByBlock.spo2 === raw(c.a, t) && e.secondsByBlock.pulse === raw(c.b, t)),
        `${c.name}: each of the ${T} records counts the measured seconds of its own epoch`
      );
      const hole = r.epochs.slice(AT, AT + c.ep);
      ok(hole.length === c.ep && hole.every((e) => e.stage != null && e.secondsByBlock.pulse === 0), `${c.name}: ${c.ep} hole epochs keep a stage and state 0 pulse seconds`);
      ok(
        r.scoredWithoutSeconds.spo2 === c.spo2 && r.scoredWithoutSeconds.pulse === c.pulse,
        `${c.name}: the night counts them, SpO₂ ${r.scoredWithoutSeconds.spo2} want ${c.spo2}, pulse ${r.scoredWithoutSeconds.pulse} want ${c.pulse}`
      );
      ok(page(r).includes('data-badge="stageNet"></b>' + line(c.spo2, c.pulse, T)), `${c.name}: the page states both counts beside a badge`);
      const ref = stagesOf(c.a, c.b);
      ok(r.scored === T && r.epochs.every((e, t) => e.stage === ref[t]), `${c.name}: every stage equals the stage of a path that holds no count`);
    }
    /* A REFUSED EPOCH IS NOT A SCORED ONE: a 30 min hole refuses its middle, and the count takes the scored ones only. */
    const long = oxyNetStages(net, cut(sp, 1800), cut(hr, 1800));
    const kept = long.epochs.filter((e) => e.stage != null && e.secondsByBlock.spo2 === 0).length;
    ok(
      long.refused > 0 && kept > 0 && kept < 60 && long.scoredWithoutSeconds.spo2 === kept,
      `a 30 min hole: ${long.refused} refused, and ${long.scoredWithoutSeconds.spo2} of 60 counted, want ${kept}`
    );
    /* A night with no pulse signal is refused whole. An absent signal has no second count, and 0 is for a signal that is there. */
    const none = oxyNetStages(net, sp, null);
    ok(
      none.scored === 0 && none.epochs.every((e) => e.reason === 'no-pulse-block' && e.secondsByBlock.pulse === null && e.secondsByBlock.spo2 === EPOCH_S),
      'an absent pulse signal gives a null second count, and the measured SpO₂ seconds are still counted'
    );
    ok(!page(none).includes('no measured second of their own'), 'a night with no scored epoch makes no statement about scored epochs');
    const short = oxyNetStages(net, sp, hr.slice(0, AT * EPOCH_S));
    ok(short.epochs[AT].secondsByBlock.pulse === 0 && short.scoredWithoutSeconds.pulse === AT, `a pulse series that ends early counts 0 after its end: ${short.scoredWithoutSeconds.pulse}`);

    /* ── THE TWO SMALL GAPS (row 2026-12-25-two-small-gaps-in-the-answer-of-the-oxydex-stager) ───── */
    const tail = oxyNetStages(net, sp.concat(Array(29).fill(95)), hr.concat(Array(29).fill(60)));
    ok(
      tail.nEpochs === T && tail.droppedSec === 29 && page(tail).includes('the last 29 s are shorter than one epoch and have no stage'),
      `the answer and the page state the dropped seconds: ${tail.droppedSec}`
    );
    const whole = oxyNetStages(net, sp, hr);
    ok(whole.droppedSec === 0 && !page(whole).includes('shorter than one epoch'), 'CONTROL · a night of whole epochs drops 0 s, and the page has no line about it');
    ok(oxyNetStages({ ...net, source: { licence: 'x' } }, sp, hr).release === null, 'a source with no project and no release gives a null release');
    ok(typeof whole.release === 'string' && whole.release.length > 0, 'CONTROL · the shipped file still names its release');
  }

  /* ── THE STRIP NAMES ITS SOURCE ──────────────────────────────────────────────────────────────── */
  const strip = stageStripSvg(qa.epochs, qa.classes, 100, 40, 'built-in stage network strip');
  ok(/aria-label="built-in stage network strip, 160 epochs"/.test(strip) && (strip.match(/<rect /g) || []).length === 160, 'the strip carries its own label and one bar per scored epoch');
  ok(
    /aria-label="built-in stage network strip, 0 epochs"/.test(stageStripSvg([], ['wake'], 100, 40)),
    'the strip names the network when no label is passed, since the page holds no other stage source'
  );
  /* §∅ A REFUSED EPOCH DRAWS NOTHING. These legs came with the fitted formula's strip, and the
     strip outlived the formula, so they stay with it. */
  const five = stageStripSvg([{ stage: 'wake' }, { stage: 'light' }, { stage: null, reason: 'spo2-unmeasured' }, { stage: 'deep' }, { stage: 'REM' }], net.classes, 100, 40);
  ok(five.startsWith('<svg') && (five.match(/<rect /g) || []).length === 4, `one rect per SCORED epoch and none for the refused one: ${(five.match(/<rect /g) || []).length}`);
  ok(/wake/.test(five) && /rem/.test(five) && !/unknown/i.test(five), 'the lanes are the file’s own four classes and there is no fifth lane for absence');
  ok(stageStripSvg([], net.classes, 100, 40).indexOf('<rect') < 0, 'CONTROL · an empty night draws no bar at all');
}

if (fails.length) {
  console.error(`oxydex-stager: ${fails.length} failed, ${pass} ok`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`oxydex-stager: all ${pass} checks ok`);
