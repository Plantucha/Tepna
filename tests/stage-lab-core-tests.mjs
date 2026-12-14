// Tepna — tests/stage-lab-core-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The sleep-stage lab's feature core (tools/stage-lab-core.mjs), pinned where a drift would read as
   a result: the oxy1 column LAYOUT (466 names, their order, the per-block counts — a trained model's
   weights are indexed by it), the harmonisation known answers, absence as NaN columns, the 1-bit
   motion rule, and the learners' non-vacuity (a toy they must learn, and shuffled labels they must
   not). The lab's results stay in the private brief; nothing here asserts a κ on real nights. */
import { createHash } from 'node:crypto';
import {
  BLOCKS,
  CONTEXT_EPOCHS,
  EPOCH_S,
  MOTION_BIT_G,
  STAGES,
  blockLayout,
  confusion,
  fitGBDT,
  harmonizeSpo2,
  harmonizeSpo2Covered,
  kappa,
  kappaN,
  kappaRead,
  bootstrapKappa,
  matrixTotal,
  meanN,
  nightFeatures,
  predictProba,
  viterbi,
  withContext
} from '../tools/stage-lab-core.mjs';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const sig = (v, n) => ({ fs: 1, data: new Float64Array(EPOCH_S * n).fill(v) });

// ── the oxy1 layout is a contract: a trained model indexes its weights by these names in this order ──
{
  const n = 4;
  const f = nightFeatures({ nEpochs: n, signals: { spo2: sig(96, n), pulse: sig(60, n), motion: sig(0.01, n) } }, ['spo2', 'pulse', 'motion']);
  ok(f.k === 466 && f.names.length === 466 && f.X.length === n * 466, `oxy1 layout: k ${f.k}, names ${f.names.length}, X ${f.X.length}`);
  const sha = createHash('sha256').update(f.names.join('\n')).digest('hex').slice(0, 16);
  ok(sha === '165151a3bd817327', `oxy1 name list sha256 ${sha} (pinned 165151a3bd817327; a changed layout invalidates every trained weights file)`);
  ok(blockLayout('spo2').length === 135 && blockLayout('pulse').length === 120 && blockLayout('motion').length === 210, 'per-block counts 135 / 120 / 210');
  ok(f.names[0] === 'spo2.mean@60s' && f.names[f.names.length - 1] === 'time_of_night', 'first and last names');
  ok(STAGES.length === 4 && STAGES[1] === 'Light' && EPOCH_S === 30 && CONTEXT_EPOCHS.join(',') === '2,10,30', 'constants: four stages, 30 s epochs, context 2/10/30');
  /* `ecg-hrv` was declared-but-pending until the lab's beat-series block landed; `eeg` still is.
     155 columns: the layout is the contract a trained weights file is keyed to. */
  ok(BLOCKS['ecg-hrv'].implemented && blockLayout('ecg-hrv').length === 155, 'the ecg-hrv block is implemented, 155 columns wide');
  ok(!BLOCKS.eeg.implemented, 'a declared-but-unimplemented block stays declared');
  let threw = false;
  try {
    nightFeatures({ nEpochs: 1, signals: {} }, ['eeg']);
  } catch {
    threw = true;
  }
  ok(threw, 'asking for an unimplemented block is a refusal, not NaN columns');
}

// ── absence is NaN columns of the right width, never zeros ────────────────────────────────────────
{
  const n = 3;
  const f = nightFeatures({ nEpochs: n, signals: { spo2: sig(95, n) } }, ['spo2', 'pulse', 'motion']);
  ok(f.k === 466, 'an absent block keeps the layout width');
  const pulseCols = f.names.map((nm, j) => (nm.startsWith('pulse.') ? j : -1)).filter((j) => j >= 0);
  const allNaN = pulseCols.every((j) => Number.isNaN(f.X[j]) && Number.isNaN(f.X[(n - 1) * 466 + j]));
  ok(allNaN && pulseCols.length === 120, 'absent pulse → its 120 columns are NaN in every epoch');
  const n12 = 12;
  const g = nightFeatures({ nEpochs: n12, signals: { spo2: sig(95, n12) } }, ['spo2']);
  const spo2Mean = g.names.indexOf('spo2.mean@60s');
  ok(Number.isFinite(g.X[spo2Mean]) && Math.abs(g.X[spo2Mean]) < 1e-9, 'present SpO₂ → a finite per-night z (0 for a flat night), never NaN');
  ok(
    nightFeatures({ nEpochs: 4, signals: { spo2: sig(95, 4) } }, ['spo2'])
      .X.slice(0, 135)
      .every(Number.isNaN),
    'a night with under 10 measured epochs has no z (NaN), not a fabricated 0'
  );
}

// ── harmonisation: 8 s centred mean over the MEASURED seconds, whole percent, missing stays missing ──
{
  const d = Float64Array.from([96, 96, 96, 96, NaN, 92, 92, 92, 92, 92]);
  const h = harmonizeSpo2(d);
  ok(Number.isNaN(h[4]), 'a missing second stays missing');
  ok(h[0] === 96 && h[9] === 92, 'flat runs are unchanged');
  ok(Number.isInteger(h[3]) && h[3] < 96 && h[3] > 92, `the edge second is the rounded local mean (${h[3]})`);
  ok(harmonizeSpo2(new Float64Array(5).fill(NaN)).every(Number.isNaN), 'all-missing stays all-missing');
}

/* ∅ — THE COVERED COUNT LEAVES THE FUNCTION (row 2026-12-06-harmonizespo2-publishes-an-8s-mean-with-no-count).
   `q` used to die at `Math.round(s / q)`, so a second whose centred window held ONE measured neighbour
   published a number that reads as an 8 s mean. The value stays, because reduced coverage annotates;
   the count travels beside it. These legs pin the arithmetic, and the back-compatible 2-argument call. */
{
  // One measured second with three missing on each side: the window can hold 8, and 1 second backs it.
  const lone = Float64Array.from([NaN, NaN, NaN, NaN, 93, NaN, NaN, NaN, NaN, NaN]);
  const hc = harmonizeSpo2Covered(lone);
  ok(hc.data[4] === 93 && hc.covered[4] === 1, `a lone measured second keeps its value and reads covered=1 (value=${hc.data[4]}, covered=${hc.covered[4]})`);
  ok(hc.window[4] === 8 && hc.avgS === 8, `the window it could hold is 8 (window=${hc.window[4]}, avgS=${hc.avgS})`);
  ok(
    [0, 1, 2, 3, 5, 6, 7, 8, 9].every((i) => hc.covered[i] === 0 && Number.isNaN(hc.data[i])),
    'covered is 0 exactly where the value is absent'
  );

  // A fully measured night: every interior second is backed by the whole window.
  const full = Float64Array.from({ length: 20 }, () => 95);
  const hf = harmonizeSpo2Covered(full);
  ok(hf.covered[10] === 8 && hf.window[10] === 8, `an interior second of a measured night reads covered=8 (covered=${hf.covered[10]})`);
  ok(hf.covered[0] === hf.window[0] && hf.window[0] === 4, `the first second's window is the half-window only, and it is fully covered (window=${hf.window[0]}, covered=${hf.covered[0]})`);
  ok(
    Array.from(hf.covered).every((q, i) => q === hf.window[i]),
    'a night with no absence reads covered === window at every second'
  );

  // The partial window is the defect's own shape: 3 measured seconds behind an "8 s" mean.
  const part = Float64Array.from([96, 96, 96, NaN, NaN, NaN, NaN, NaN, NaN, NaN]);
  const hp = harmonizeSpo2Covered(part);
  ok(hp.covered[1] === 3 && hp.data[1] === 96, `a 3-of-8 window publishes its count (covered=${hp.covered[1]})`);
  ok(hp.covered[1] < hp.window[1], `…and the count is below the window it could hold (${hp.covered[1]} of ${hp.window[1]})`);

  // Back-compatible: the old 2-argument call still returns the plain series, byte for byte.
  const d2 = Float64Array.from([96, 96, 96, 96, NaN, 92, 92, 92, 92, 92]);
  ok(
    Array.from(harmonizeSpo2(d2)).every((v, i) => (Number.isNaN(v) ? Number.isNaN(harmonizeSpo2Covered(d2).data[i]) : v === harmonizeSpo2Covered(d2).data[i])),
    'harmonizeSpo2 returns exactly harmonizeSpo2Covered().data'
  );
  const hz = harmonizeSpo2Covered(new Float64Array(0));
  ok(hz.data.length === 0 && hz.covered.length === 0, 'an empty series gives empty arrays, not a fabricated second');
  const h4 = harmonizeSpo2Covered(Float64Array.from([95, 95, 95, 95, 95, 95]), 4);
  ok(h4.avgS === 4 && h4.covered[3] === 4 && h4.window[3] === 4, `a 4 s averaging time reports its own window (avgS=${h4.avgS}, covered=${h4.covered[3]})`);
}

// ── context windows: mean over ±w epochs, and the layout names say so ─────────────────────────────
{
  const n = 12;
  const raw = { names: ['a'], cols: [Float32Array.from({ length: n }, (_, i) => i)] };
  const c = withContext(raw, n);
  ok(c.names.join(',') === 'a,a@±2ep,a@±10ep,a@±30ep,a-ctx30', `context names: ${c.names.join(',')}`);
  const z = c.cols[0],
    col2 = c.cols[1];
  ok(Math.abs(z[5] - (5 - 5.5) / 5.5) < 1e-9, `per-night robust z: (v − median) / IQR (got ${z[5]})`);
  ok(
    Math.abs(col2[5] - (z[3] + z[4] + z[5] + z[6] + z[7]) / 5) < 1e-9 && Math.abs(col2[0] - (z[0] + z[1] + z[2]) / 3) < 1e-9,
    'the ±2-epoch context is the centred mean over the finite neighbours, truncated at the edges'
  );
  const ctx = c.cols[4];
  ok(Math.abs(ctx[5] - (z[5] - c.cols[3][5])) < 1e-9, 'the -ctx30 column is z minus its ±30 context');
}

// ── 1-bit motion: the stated threshold, not a tuned one ───────────────────────────────────────────
ok(MOTION_BIT_G === 0.02, `MOTION_BIT_G is 0.02 g (got ${MOTION_BIT_G})`);
{
  const n = 12;
  // first half still (0.001 g < threshold), second half moving (0.2 g): the 1-bit mean separates them
  const d = Float64Array.from({ length: EPOCH_S * n }, (_, i) => (i < (EPOCH_S * n) / 2 ? 0.001 : 0.2));
  const f = nightFeatures({ nEpochs: n, signals: { motion: { fs: 1, data: d } } }, ['motion']);
  const bit = f.names.indexOf('mbit.mean@60s');
  ok(bit >= 0, 'mbit.mean@60s exists');
  ok(f.X[1 * f.k + bit] < f.X[10 * f.k + bit], `still epochs sit below moving epochs on the 1-bit mean (${f.X[1 * f.k + bit]} < ${f.X[10 * f.k + bit]})`);
}

// ── κ, confusion, Viterbi known answers ───────────────────────────────────────────────────────────
{
  const y = Int8Array.from([0, 1, 2, 3, 0, 1, 2, 3]);
  const M = confusion(y, y);
  ok(Math.abs(kappa(M) - 1) < 1e-12, 'κ of a perfect confusion is 1');
  const Mbad = confusion(y, Int8Array.from([1, 2, 3, 0, 1, 2, 3, 0]));
  ok(kappa(Mbad) < 0, 'κ of a cyclic mislabel is negative');
  ok(Math.abs(kappa([Float64Array.from([20, 5]), Float64Array.from([10, 15])]) - 0.4) < 1e-12, 'kappa known answer: [[20,5],[10,15]] = 0.4');
  const lp = [Math.log(0.5), Math.log(0.5)];
  const Tm = [
    [Math.log(0.99), Math.log(0.01)],
    [Math.log(0.01), Math.log(0.99)]
  ];
  const path = Array.from(viterbi(Float64Array.from([0.9, 0.1, 0.9, 0.1, 0.4, 0.6, 0.9, 0.1, 0.9, 0.1]), 5, 2, Tm, lp)).join('');
  ok(path === '00000', `a sticky chain smooths a one-epoch blip: ${path}`);
}

// ── the GBDT learns a toy where one class is known only by a MISSING value, and not shuffled labels ─
{
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const n = 2000,
    k = 3,
    X = new Float32Array(n * k),
    y = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    const c = i % 4;
    y[i] = c;
    X[i * k] = c < 3 ? c + rnd() * 0.8 : rnd() * 3;
    X[i * k + 1] = rnd();
    X[i * k + 2] = c === 3 ? NaN : rnd();
  }
  const acc = (m, labels) => {
    const Pm = predictProba(m, X, n, k);
    let hit = 0;
    for (let r = 0; r < n; r++) {
      let b = 0;
      for (let q = 1; q < 4; q++) if (Pm[r * 4 + q] > Pm[r * 4 + b]) b = q;
      if (b === labels[r]) hit++;
    }
    return hit / n;
  };
  const m = fitGBDT(X, y, n, k, { iters: 25, minLeaf: 20 });
  ok(acc(m, y) > 0.97, `GBDT learns the toy incl. the NaN-only class: acc ${acc(m, y).toFixed(3)}`);
  const ys = Int8Array.from(y);
  for (let i = ys.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [ys[i], ys[j]] = [ys[j], ys[i]];
  }
  const ms = fitGBDT(X, ys, n, k, { iters: 25, minLeaf: 20 });
  ok(acc(ms, y) < 0.45, `non-vacuity: a model fitted to shuffled labels scores near chance on the true ones: acc ${acc(ms, y).toFixed(3)}`);
}

// ── Shrike 407 A3: a published statistic carries the sample behind it ───────────────────────────────
{
  const m3 = meanN([2, 4, 6]);
  ok(m3.mean === 4 && m3.n === 3, `meanN reports the mean and its count (${m3.mean}, n=${m3.n})`);
  const m0 = meanN([]);
  ok(Number.isNaN(m0.mean) && m0.n === 0, 'a mean over nothing is NaN, and the count says why');
  const M = [Float64Array.from([8, 2]), Float64Array.from([2, 8])];
  ok(matrixTotal(M) === 20, `matrixTotal counts every cell (${matrixTotal(M)})`);
  const kn = kappaN(M);
  ok(kn.kappa === kappa(M) && kn.n === 20, `kappaN agrees with kappa and adds the epoch count (n=${kn.n})`);
  const zero = [Float64Array.from([0, 0]), Float64Array.from([0, 0])];
  ok(Number.isNaN(kappaN(zero).kappa) && kappaN(zero).n === 0, 'an empty matrix reads NaN with a count of 0');
  /* THE PLANT THIS GUARDS: a published `n` of NIGHTS cannot size the agreement. These two matrices
     hold the identical kappa over 20 epochs and over 200, and only the count separates them. */
  const big = M.map((r) => Float64Array.from(r, (v) => v * 10));
  ok(Math.abs(kappa(big) - kappa(M)) < 1e-12, 'a tenfold matrix holds the identical kappa');
  ok(kappaN(big).n === 200 && kappaN(M).n === 20, `only the count separates them (${kappaN(big).n} vs ${kappaN(M).n})`);
  /* Reviewer item 692: a kappa over nothing is an absence with a cause, never a figure. */
  const rz = kappaRead(zero);
  ok(rz.kappa === null && rz.n === 0 && rz.reason === 'no scored epoch', 'kappaRead over a zero total reads null and names the cause');
  const one = [Float64Array.from([0, 0]), Float64Array.from([0, 5])];
  const r1 = kappaRead(one);
  ok(r1.kappa === null && r1.n === 5 && /one class only/.test(r1.reason), 'kappaRead over one class reads null with the count and the cause');
  const rg = kappaRead(M);
  ok(rg.kappa === kappa(M) && rg.n === 20 && rg.reason === null, 'CONTROL · kappaRead over a scored matrix agrees with kappa and gives no reason');
  const bz = bootstrapKappa([zero, zero], 50);
  ok(Number.isNaN(bz[0]) && Number.isNaN(bz[1]), 'a bootstrap over nights with no scored epoch has no interval');
  const bm = bootstrapKappa([M, zero, zero, zero], 200);
  ok(Number.isFinite(bm[0]) && Number.isFinite(bm[1]) && Math.abs(bm[0] - kappa(M)) < 1e-12, 'an unscored night does not move the interval of the scored night');
}

// ── the sample counts ride beside the columns, never inside them ────────────────────────────────────
{
  const n = 10,
    span = n * EPOCH_S,
    beats = span;
  const ecg = {
    t: Float64Array.from({ length: beats }, (_, i) => i),
    nn: Float64Array.from({ length: beats }, () => 1000),
    ok: new Uint8Array(beats).fill(1),
    amp: Float64Array.from({ length: beats }, () => 1)
  };
  const f = nightFeatures({ nEpochs: n, signals: { ecg } }, ['ecg-hrv']);
  ok(blockLayout('ecg-hrv').length === 155 && f.k === 156, `the counts add no column: layout 155, k ${f.k}`);
  const fam = f.counts.find((q) => q.family === 'ecg@60s');
  ok(fam && fam.epochs === n, `the 60 s family records its epoch span (${fam && fam.epochs})`);
  ok(fam && fam.measured > 0 && fam.intervals && fam.intervals.min >= 8, `the intervals behind the mean are counted (min ${fam && fam.intervals && fam.intervals.min})`);
  ok(fam && fam.successiveDiffs && fam.successiveDiffs.min >= 0, 'the successive differences behind lnrmssd are counted too');
  /* A signal too sparse for any window: the family record EXISTS and reports a null stat, because a
     statistic over nothing is not a statistic of 0. */
  const sparse = {
    t: Float64Array.from([0, 1, 2]),
    nn: Float64Array.from([1000, 1000, 1000]),
    ok: new Uint8Array(3).fill(1),
    amp: Float64Array.from([1, 1, 1])
  };
  const thin = nightFeatures({ nEpochs: n, signals: { ecg: sparse } }, ['ecg-hrv']).counts.find((q) => q.family === 'ecg@60s');
  ok(thin && thin.measured === 0 && thin.intervals === null && thin.successiveDiffs === null, `a family that measured nothing reports null, never a zero stat (measured ${thin && thin.measured})`);
  ok(thin && /under half its span/.test(thin.unmeasuredReason), 'and it names the window rule that left every epoch out');
  const absent = nightFeatures({ nEpochs: n, signals: {} }, ['ecg-hrv']);
  const none = absent.counts.find((q) => q.family === 'ecg-hrv');
  ok(none && none.measured === 0 && /no ecg signal/.test(none.unmeasuredReason), 'a night without the signal names the block it could not measure');
  ok(none && none.intervals === null, 'an unmeasured family reports null intervals, never a zero stat');
}

if (fails.length) {
  console.error(`stage-lab-core: ${fails.length} failed, ${pass} ok`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`stage-lab-core: all ${pass} checks ok`);
