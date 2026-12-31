// Tepna — tests/ecgdex-stager-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The built-in stage network of ECGDex (ecgdex-stager.js) and its shipped file
   (ecg-klimbat-feature-net-v0.4.0-f16.json), held four ways:

   1. THE FILE IS THE PINNED ONE, and it names its five release weight files by checksum.
   2. PARITY. The page's half-precision file against the mean posterior that the release's own
      network code gave with the UNROUNDED weights, on four synthetic tables. This one leg holds the
      JS port, the conversion and the rounding. A file that fails it goes back to 32-bit storage.
   3. THE WIRING, FROM THE SERIES. The vector's seeded night is regenerated here, its BEATS go in,
      and every published epoch must take the reference's stage.
   4. §∅ — each refusal by name, on both sides of each rule, and the two doors the node calls.

   No recording is involved: every input is a seeded synthetic series. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
/* The feature block is a classic script that assigns `ECGFEAT` to the global: a side-effect import. */
import '../ecgdex-stage-features.js';
import {
  ECG_NET_BLOCKS,
  ECG_NET_COMPARES,
  ECG_NET_EPOCH_S,
  ECG_NET_LIMITS,
  ecgNetStages,
  makeStageNight,
  netMeanPosterior,
  parseNet,
  readBuiltinNet,
  stageNight,
  tensoriseByNames
} from '../ecgdex-stager.js';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const F = /** @type {any} */ (globalThis).ECGFEAT;
const read = (rel) => readFileSync(new URL(rel, import.meta.url));
const pin = JSON.parse(read('./vectors/ecgdex-klimbat-net.json').toString('utf8'));
const feat = JSON.parse(read('./vectors/ecgdex-stage-features.json').toString('utf8'));
/* THE NODE'S REFUSAL RULING, read from the vector that already holds it for the formula path
   (board #10180), so this file retypes no threshold. */
const POLICY = JSON.parse(read('./vectors/ecgdex-stage-model.json').toString('utf8')).refusal;
const K_IN = pin.parity.columns;
const NAMES = feat.names.slice(0, K_IN);

/* ── 1 · THE FILE ──────────────────────────────────────────────────────────────────────────────── */
const bytes = read('../' + pin.model.file);
const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
ok(digest === pin.model.sha256_16, `the shipped network file is the pinned one: ${digest} against ${pin.model.sha256_16}`);
const file = JSON.parse(bytes.toString('utf8'));
ok(file.id === pin.model.id && file.format === 'tepna-seqnet/2' && file.storage === 'f16', `id, format and storage are the pinned ones: ${file.id} ${file.format} ${file.storage}`);
ok(
  JSON.stringify(file.members.map((m) => ({ file: m.file, sha256: m.sha256 }))) === JSON.stringify(pin.model.members) && file.members.length === 5,
  'the file names its five release weight files, each with the checksum of the release manifest'
);
ok(
  file.source.licence === 'CC-BY-4.0' && file.source.project === 'Klimbat' && file.source.release === 'v0.4.0' && file.source.member === 'strap/feature-net',
  `the file states its source and licence: ${JSON.stringify(file.source).slice(0, 110)}`
);
ok(K_IN === 261 && JSON.stringify(file.inputs.names) === JSON.stringify(NAMES), 'the network reads the first 261 columns of the committed vector, by the same names in the same order');
const layout = [...F.blockLayout(ECG_NET_BLOCKS[0]), ...F.blockLayout(ECG_NET_BLOCKS[1]), 'time_of_night'];
ok(JSON.stringify(layout) === JSON.stringify(file.inputs.names), 'the feature module makes those 261 columns from the two blocks this node hands the network');
ok(!file.inputs.names.some((n) => n.startsWith('resp.')), 'the network reads no breathing column');
const net = parseNet(file);
ok(
  net.members.length === 5 && net.classes.join() === 'wake,light,deep,rem' && net.prefixes.join() === 'ecg.,ecgd.',
  `parsed: ${net.members.length} members, classes ${net.classes.join()}, blocks ${net.prefixes.join()}`
);

/* ── 2 · PARITY AGAINST THE RELEASE CODE ───────────────────────────────────────────────────────── */
const full = new Float32Array(feat.features.length * K_IN);
for (let t = 0; t < feat.features.length; t++)
  for (let j = 0; j < K_IN; j++) {
    const v = feat.features[t][j];
    full[t * K_IN + j] = v == null ? NaN : v;
  }
const blanked = (lo, hi) => {
  const Y = Float32Array.from(full);
  for (let t = 0; t < Y.length / K_IN; t++) for (let j = lo; j < hi; j++) Y[t * K_IN + j] = NaN;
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
  ok(nan === c.not_measured_cells && X.length === c.epochs * K_IN, `${name}: the table is the reference's own (${nan} cells not measured, ${c.epochs} epochs)`);
  const { mean, T, K } = netMeanPosterior(net, { X, k: K_IN, names: NAMES });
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
{
  /* CONTROL · THE PARITY LEG CAN FAIL. One member dropped is the smallest wrong file. */
  const four = { ...net, members: net.members.slice(0, 4) };
  const { mean, T, K } = netMeanPosterior(four, { X: full, k: K_IN, names: NAMES });
  let worst = 0;
  const ref = pin.parity.cases.synthetic_full.mean_posterior;
  for (let t = 0; t < T; t++) for (let cc = 0; cc < K; cc++) worst = Math.max(worst, Math.abs(mean[t * K + cc] - ref[t][cc]));
  ok(worst > tol, `CONTROL · four members of five are outside the tolerance (worst ${worst.toExponential(2)}), so the parity leg can fail`);
}
{
  /* THE TWO BLANKED TABLES MOVE THE PRESENCE FLAGS, so the flags are an input the parity leg read. */
  const a = tensoriseByNames({ X: full, k: K_IN, names: NAMES }, net.names, net.prefixes);
  const b = tensoriseByNames({ X: blanked(155, 260), k: K_IN, names: NAMES }, net.names, net.prefixes);
  const c = tensoriseByNames({ X: blanked(0, 155), k: K_IN, names: NAMES }, net.names, net.prefixes);
  ok(
    a.presence.join() === '1,1' && b.presence.join() === '1,0' && c.presence.join() === '0,1' && a.kin === 264,
    `presence flags follow the measured blocks: ${a.presence} · ${b.presence} · ${c.presence}`
  );
  let threw = '';
  try {
    tensoriseByNames({ X: full, k: K_IN, names: NAMES.map((n, i) => (i === 3 ? 'ecg.renamed' : n)) }, net.names, net.prefixes);
  } catch (e) {
    threw = e.message;
  }
  ok(/does not produce/.test(threw), `a column the layout does not make is a refusal, never a zero column: ${threw.slice(0, 80)}`);
}

/* ── 3 · THE WIRING, FROM THE SERIES ───────────────────────────────────────────────────────────── */
/* The seeded night of `ecgdex-stage-features.json`, beats only. The generator draws the beats before
   the effort series, so stopping here leaves the beats as the vector made them. */
function synthBeats(nEpochs, seed) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => {
    let u = 0;
    for (let k = 0; k < 12; k++) u += rnd();
    return u - 6;
  };
  const TT = nEpochs * 30;
  const TWO_PI = 2 * Math.PI;
  const seg = (t) => {
    const e = Math.floor(t / 30);
    return e < 30 ? 0 : e < 70 ? 1 : e < 100 ? 2 : e < 130 ? 3 : 4;
  };
  const BASE = [850, 1000, 1100, 950, 900];
  const RSA = [15, 40, 60, 25, 30];
  const FR = [0.27, 0.25, 0.2, 0.3, 0.25];
  const NOISE = [25, 12, 6, 30, 15];
  const t = [];
  const nn = [];
  const good = [];
  const amp = [];
  let tb = 0.5;
  let ar = 0;
  for (;;) {
    const s = seg(tb);
    ar = 0.9 * ar + 0.45 * NOISE[s] * gauss();
    let v = BASE[s] + RSA[s] * Math.sin(TWO_PI * FR[s] * tb) + 30 * Math.sin(TWO_PI * 0.1 * tb) + 20 * Math.sin(TWO_PI * 0.02 * tb) + ar;
    if (tb >= 2000 && tb < 2008) v -= 200;
    let next = tb + v / 1000;
    let gap = false;
    if (tb < 3300 && next >= 3300) {
      next = 3420 + rnd();
      gap = true;
    }
    if (next >= TT) break;
    const ep = Math.floor(next / 30);
    let g = 1;
    if (gap) g = 0;
    if (ep === 50 || ep === 51) g = 0;
    if (rnd() < 0.01) g = 0;
    t.push(next);
    nn.push(gap ? (next - tb) * 1000 : v);
    good.push(g);
    amp.push(1000 * (1 + 0.15 * Math.sin(TWO_PI * FR[s] * next)) + 20 * gauss());
    tb = next;
  }
  return { t: Float64Array.from(t), nn: Float64Array.from(nn), ok: Uint8Array.from(good), amp: Float64Array.from(amp) };
}
const N = feat.nEpochs;
const beats = synthBeats(N, feat.seed);
const gc = feat.generator_check;
const sum12 = (v) =>
  Number(
    Array.from(v)
      .reduce((s, x) => s + x, 0)
      .toPrecision(12)
  );
ok(
  beats.t.length === gc.beats && Array.from(beats.ok).filter(Boolean).length === gc.usable_beats && sum12(beats.t) === gc.sum_beat_time_s && sum12(beats.amp) === gc.sum_amp,
  `the regenerated beat series is the one the vector was made from: ${beats.t.length} beats, ${Array.from(beats.ok).filter(Boolean).length} usable`
);
const span = N * ECG_NET_EPOCH_S;
const ans = ecgNetStages(net, beats, span, POLICY);
ok(!ans.err && ans.engine === 'net' && ans.nEpochs === N && ans.epochSec === 30 && ans.members === 5, `the series path answers ${ans.nEpochs} epochs of ${ans.epochSec} s: ${ans.err || 'no refusal'}`);
const refCase = pin.parity.cases.synthetic_full;
{
  const scored = ans.epochs.filter((e) => e.stage != null);
  const same = ans.epochs.every((e, t) => e.stage == null || LET[net.classes.indexOf(e.stage)] === refCase.stages[t]);
  let worst = 0;
  ans.epochs.forEach((e, t) => {
    if (e.posterior) for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(e.posterior[c] - refCase.mean_posterior[t][c]));
  });
  ok(same && scored.length === ans.scored && ans.scored + ans.refused === N, `every published epoch takes the reference's stage (${ans.scored} scored, ${ans.refused} refused)`);
  ok(worst <= tol, `and its posterior is within ${tol} of the reference (worst ${worst.toExponential(2)})`);
  /* THE REFUSED EPOCHS ARE THE ONES THE RULING NAMES, counted on the COMMITTED table and not on the
     answer: half or more of the 155 `ecg.` columns not measured. */
  const want = [];
  for (let t = 0; t < N; t++) {
    let miss = 0;
    for (let j = 0; j < 155; j++) if (feat.features[t][j] == null) miss++;
    if (miss / 155 >= POLICY.epoch.threshold) want.push(t);
  }
  const got = ans.epochs.map((e, t) => (e.stage == null ? t : -1)).filter((t) => t >= 0);
  ok(
    JSON.stringify(got) === JSON.stringify(want) && want.length === 0,
    `the vector's night crosses the ruled share on no epoch, and none is refused: ${JSON.stringify(got)} against ${JSON.stringify(want)}`
  );
  ok(
    ans.epochs.every((e) => (e.stage == null) !== (e.reason == null)) &&
      ans.epochs.every((e) => (e.stage == null ? e.posterior === null : e.posterior.length === 4 && Math.abs(e.posterior.reduce((x, y) => x + y, 0) - 1) < 1e-5)),
    '§∅ every epoch carries a stage OR the named reason, and a scored epoch carries a posterior that sums to 1'
  );
  ok(new Set(scored.map((e) => e.stage)).size >= 2, `CONTROL · the night takes more than one stage (${[...new Set(scored.map((e) => e.stage))].join()}), so "same stage" is not a constant`);
}
ok(
  ans.release === 'Klimbat v0.4.0' && ans.licence === 'CC-BY-4.0' && ans.limits === ECG_NET_LIMITS && ans.storage === 'f16',
  `the answer names the release and the licence, and carries the limits: ${ans.release} ${ans.licence}`
);
ok(!('stageMin' in ans) && !('deepMin' in ans) && !Object.keys(ans).some((k) => /min|share|pct/i.test(k)), 'the answer publishes no stage amount');
for (const phrase of [
  'Klimbat strap feature network, release v0.4.0',
  'waveform networks',
  'feature networks only',
  'padded batches',
  'one night alone',
  'A chest strap is another device',
  'Deep amount not validated. The chart shows where the network places deep sleep',
  'compare this recording only with itself',
  'awake and still can read as asleep',
  'A daytime recording is outside the test of the model',
  'reads no breathing series',
  'not a diagnosis'
]) {
  ok(
    ECG_NET_LIMITS.some((l) => l.indexOf(phrase) >= 0),
    `the network's limits state: ${phrase}`
  );
}

ok(ans.compares === ECG_NET_COMPARES && ECG_NET_LIMITS.filter((l) => l === ans.compares).length === 1, 'the answer carries the text about the comparison, and the limits hold the same text one time');

/* ── 4 · §∅ — EVERY REFUSAL BY NAME, AND BOTH SIDES OF EACH RULE ───────────────────────────────── */
{
  /* THE EPOCH RULE, ON A PLANT THAT CROSSES IT. The beats of 1200 s to 3000 s are marked unusable.
     The ruled set is counted HERE on the feature table, and the answer must refuse exactly that set. */
  const holed = { t: beats.t, nn: beats.nn, ok: Uint8Array.from(beats.ok, (g, i) => (beats.t[i] >= 1200 && beats.t[i] < 3000 ? 0 : g)), amp: beats.amp };
  const table = F.nightFeatures({ nEpochs: N, signals: { ecg: holed } }, ECG_NET_BLOCKS);
  const ecgCols = table.names.map((n, j) => (n.startsWith(POLICY.epoch.prefix) ? j : -1)).filter((j) => j >= 0);
  const want = [];
  for (let t = 0; t < N; t++) {
    let miss = 0;
    for (const j of ecgCols) if (!Number.isFinite(table.X[t * table.k + j])) miss++;
    if (miss / ecgCols.length >= POLICY.epoch.threshold) want.push(t);
  }
  const h = ecgNetStages(net, holed, span, POLICY);
  const got = h.epochs.map((e, t) => (e.stage == null ? t : -1)).filter((t) => t >= 0);
  ok(
    ecgCols.length === 155 && want.length > 0 && want.length < N && JSON.stringify(got) === JSON.stringify(want),
    `§∅ the refused epochs are the ruled ones, ${want.length} of ${N}: ${got[0]} to ${got[got.length - 1]}`
  );
  ok(
    h.refused === want.length && h.scored === N - want.length && h.epochs.every((e) => (e.stage == null ? e.reason === 'ecg-unmeasured' && e.posterior === null : e.reason === null)),
    `§∅ each refused epoch names the ruled reason, and the tally is the count of them: ${h.refused}`
  );
  {
    /* BOTH SIDES OF THE THRESHOLD. One step above the ruled share keeps every epoch of this plant. */
    const loose = { ...POLICY, epoch: { ...POLICY.epoch, threshold: 1.01 } };
    ok(ecgNetStages(net, holed, span, loose).refused === 0, 'CONTROL · the same plant under a share nothing can reach refuses no epoch, so the rule is the cause');
  }
  const dead = { t: beats.t, nn: beats.nn, ok: new Uint8Array(beats.t.length), amp: beats.amp };
  const a = ecgNetStages(net, dead, span, POLICY);
  ok(
    !a.err && a.refused === N && a.scored === 0 && a.epochs.every((e) => e.reason === 'ecg-unmeasured' && e.posterior === null),
    `§∅ a night with no usable beat refuses every epoch by name: ${a.err || a.epochs[0].reason}`
  );
  /* THE NIGHT RULE fires when no `ecg.` cell is measured at all. The feature module is handed in
     here: a block that answers nothing but absent columns. */
  const absentF = { nightFeatures: (night) => ({ names: file.inputs.names, k: K_IN, X: new Float32Array(night.nEpochs * K_IN).fill(NaN) }) };
  const nb = ecgNetStages(net, beats, span, POLICY, absentF);
  ok(
    !nb.err && nb.refused === N && nb.epochs.every((e) => e.reason === 'no-beat-block' && e.posterior === null),
    `§∅ a night with no measured beat column names the night rule on every epoch: ${nb.err || nb.epochs[0].reason}`
  );
  ok(/no stage network/.test(ecgNetStages(null, beats, span, POLICY).err), 'no network → a named refusal');
  ok(/no refusal policy/.test(ecgNetStages(net, beats, span, null).err), 'no policy → a named refusal, never an unruled strip');
  ok(/no beat series/.test(ecgNetStages(net, null, span, POLICY).err) && /no beat series/.test(ecgNetStages(net, { t: [] }, span, POLICY).err), 'no beats → a named refusal');
  ok(/no measured span/.test(ecgNetStages(net, beats, null, POLICY).err) && /no measured span/.test(ecgNetStages(net, beats, 0, POLICY).err), 'an absent span and a zero span → a named refusal');
  ok(/shorter than one 30 s epoch/.test(ecgNetStages(net, beats, 29.9, POLICY).err), 'under one epoch → a named refusal');
  ok(!ecgNetStages(net, beats, 30, POLICY).err || /feature block refused/.test(ecgNetStages(net, beats, 30, POLICY).err), 'exactly one epoch is past the length floor');
  const noF = (() => {
    const keep = globalThis.ECGFEAT;
    delete globalThis.ECGFEAT;
    try {
      return ecgNetStages(net, beats, span, POLICY);
    } finally {
      globalThis.ECGFEAT = keep;
    }
  })();
  ok(/ecgdex-stage-features\.js\) did not load/.test(noF.err || ''), `an absent feature module → a named refusal: ${noF.err}`);
  const bad = (patch, re, what) => {
    let msg = '';
    try {
      parseNet({ ...file, ...patch });
    } catch (e) {
      msg = e.message;
    }
    ok(re.test(msg), `${what}: ${msg.slice(0, 90)}`);
  };
  bad({ format: 'tepna-seqnet/1' }, /not a tepna-seqnet\/2/, 'another format is refused');
  bad({ decode: 'viterbi' }, /knows mean-argmax only/, 'another decode is refused');
  bad({ epoch_seconds: 300 }, /reads 300 s epochs/, 'another epoch width is refused');
  bad({ inputs: { ...file.inputs, names: file.inputs.names.slice(1) } }, /stem width/, 'a name list of another length is refused');
  bad({ inputs: { ...file.inputs, block_prefixes: [] } }, /names no input blocks/, 'a file with no blocks is refused');
  bad({ classes: ['wake', 'sleep'] }, /class list/, 'a class list of another length is refused');
}

/* ── THE TWO DOORS THE NODE CALLS ──────────────────────────────────────────────────────────────────
   `stageNight` is the door of the page: it reads the network block of the document once. A tool
   realm has no document, so it builds its door from the file with `makeStageNight`. */
{
  const text = bytes.toString('utf8');
  const doc = (t) => ({ getElementById: (id) => (id === 'ecBuiltinNet' && t != null ? { textContent: t } : null) });
  ok(/carries no built-in stage network block/.test(readBuiltinNet(doc(null)).why), 'no block → the reason says so');
  ok(/unbundled development page/.test(readBuiltinNet(doc('  ')).why), 'an empty block → the reason names the unbundled page');
  ok(/not readable JSON/.test(readBuiltinNet(doc('{')).why), 'a broken block → the reason says so');
  ok(/was refused: not a tepna-seqnet\/2/.test(readBuiltinNet(doc('{"format":"x"}')).why), 'another format in the block → the reason says so');
  ok(!!readBuiltinNet(doc(text)).net && !readBuiltinNet(doc(text)).why, 'CONTROL · the real file in the block is read, with no reason');
  const door = makeStageNight(file);
  const viaDoor = door(beats, span, POLICY);
  ok(
    !viaDoor.err && viaDoor.scored === ans.scored && JSON.stringify(viaDoor.epochs.map((e) => e.stage)) === JSON.stringify(ans.epochs.map((e) => e.stage)),
    'the door built from the file gives the one-call answer, epoch for epoch'
  );
  let refusedAt = null;
  try {
    makeStageNight({ format: 'x' });
  } catch (e) {
    refusedAt = e;
  }
  ok(refusedAt && /not a tepna-seqnet\/2/.test(String(refusedAt.message)), 'a door over another format is refused when the realm is built, not at the first night');
  const none = stageNight(beats, span, POLICY);
  ok(
    !!none && typeof none.err === 'string' && /carries no built-in stage network block/.test(none.err) && !('epochs' in none),
    `the door of the page, in a realm with no page, names the reason and gives no stage: ${none && none.err}`
  );
  ok(stageNight(beats, span, POLICY).err === none.err, 'the absent block is read once, and the next night gets the same reason');
}

/* ── EGS-1 · THE POPULATION BESIDE EACH ANSWER (Shrike report 342) ──────────────────────────────
   `tensoriseByNames` wrote the epoch's miss share into the network's own channel and dropped it, so
   a stage over an epoch at 49 % absent reached the strip with `reason: null`, which reads as
   measured. Each record now counts the ruled family's measured columns, and the ruled prefix is held
   against the layout's own names: two modules hold that pair, and no leg held them together. */
{
  const table = F.nightFeatures({ nEpochs: N, signals: { ecg: beats } }, ECG_NET_BLOCKS);
  const ruled = [];
  for (let j = 0; j < table.k; j++) if (table.names[j].startsWith(POLICY.epoch.prefix)) ruled.push(j);
  ok(
    ruled.length > 0 && ans.ruledInputs === ruled.length && ans.ruledPrefix === POLICY.epoch.prefix,
    `the answer names the family it weighs: ${ans.ruledPrefix} over ${ans.ruledInputs} columns, ${ruled.length} counted on the table`
  );
  ok(ans.presenceScope === 'night-global' && ans.spanSec === span, `the answer names the presence flags' reach and its own span: ${ans.presenceScope}, ${ans.spanSec} s`);
  const wantM = [];
  for (let t = 0; t < N; t++) {
    let m = 0;
    for (const j of ruled) if (Number.isFinite(table.X[t * table.k + j])) m++;
    wantM.push(m);
  }
  ok(
    ans.epochs.every((e, t) => e.nMeasured === wantM[t] && e.nInputs === ruled.length),
    `every record counts its own measured columns, cell for cell over ${N} epochs`
  );
  ok(
    ans.epochs.every((e, t) => (e.stage == null) === (ruled.length - wantM[t]) / ruled.length >= POLICY.epoch.threshold),
    'a published stage and the counts agree on the ruling, epoch for epoch'
  );
  const partial = ans.epochs.filter((e) => e.stage != null && e.nMeasured < e.nInputs);
  ok(partial.length > 0, `a scored epoch can rest on fewer than every ruled column, and the record says so: ${partial.length} of ${ans.scored} scored`);
  /* THE RULED PREFIX AGAINST THE LAYOUT. The old guard read `cols.length &&`, so a family the
     layout never produces refused NO epoch and every epoch reached the strip unruled. */
  const odd = { epoch: { prefix: 'zzz.', threshold: POLICY.epoch.threshold, reason: POLICY.epoch.reason }, night: POLICY.night };
  const oddAns = ecgNetStages(net, beats, span, odd);
  ok(/does not produce/.test(oddAns.err || ''), `a ruled family the layout never produces refuses by name: ${oddAns.err || 'NO REFUSAL, ' + oddAns.scored + ' scored'}`);
  /* A NIGHT RULE FIRES BEFORE THE EPOCH RULE RUNS, so `nMeasured` is absent, never a 0. */
  const absent = { nightFeatures: () => ({ names: table.names, k: table.k, X: new Float32Array(N * table.k).fill(NaN) }) };
  const nb = ecgNetStages(net, beats, span, POLICY, absent);
  ok(
    nb.refused === N && nb.epochs.every((e) => e.nMeasured === null && e.nInputs === ruled.length),
    `§∅ a night refused before the epoch rule ran carries nMeasured null on every record: ${nb.epochs[0].nMeasured}`
  );
}

if (fails.length) {
  console.error(`ecgdex-stager: ${fails.length} failed, ${pass} ok`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`ecgdex-stager: all ${pass} checks ok`);
