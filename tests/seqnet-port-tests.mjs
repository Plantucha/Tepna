// Tepna — tests/seqnet-port-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The JS port of the stage-lab control net (tools/seqnet-infer.mjs) held to PyTorch on COMMITTED golden
   vectors (STAGE-LAB brief §24). A wrong port fails silently — it still produces plausible stage
   posteriors — so the only honest check is numerical: every intermediate tap of a seeded random
   SeqNet (ch 16, kin 6, T 40, tests/fixtures/seqnet/) must agree with torch to 1e-4, and the pieces that
   have closed forms (erf, the fold hash, Viterbi on a hand-worked case) are pinned on their own. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARITY, labelsOf, parityVerdict } from '../tools/seqnet-eval.mjs';
import { b64ToBytes, bytesToFloats, erf, foldOf, halfToNumber, loadMembers, loadWeights, seqnetForward, viterbi } from '../tools/seqnet-infer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const maxAbs = (a, b) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};
const flat = (m) => Float32Array.from(m.flat());

// ── golden parity, every tap ───────────────────────────────────────────────────────────────────
const model = loadWeights(JSON.parse(readFileSync(join(HERE, 'fixtures/seqnet/random-ch16-weights.json'), 'utf8')));
const g = JSON.parse(readFileSync(join(HERE, 'fixtures/seqnet/random-ch16-golden.json'), 'utf8'));
const r = seqnetForward(model, flat(g.x), g.T, { taps: true });
for (const [name, got, want] of [
  ['stem', r.taps.stem, flat(g.stem)],
  ['block0', r.taps.block0, flat(g.block0)],
  ['blocks', r.taps.blocks, flat(g.blocks)],
  ['gru', r.hidden, flat(g.gru)],
  ['logits', r.logits, flat(g.logits)],
  ['proba', r.proba, flat(g.proba)]
]) {
  const d = maxAbs(got, want);
  ok(got.length === want.length && d < 1e-4, `${name}: max |Δ| ${d} over ${got.length} values (band 1e-4)`);
}
ok(model.arch.ch === 16 && model.meta.kin === 6, 'the committed fixture is the SMALL model (ch 16, kin 6), not a 4 MB export');
for (let t = 0; t < g.T; t++) {
  let s = 0;
  for (let c = 0; c < r.K; c++) s += r.proba[t * r.K + c];
  if (Math.abs(s - 1) > 1e-5) fails.push(`softmax row ${t} sums to ${s}`);
}
pass++;

// ── a wrong input width is a refusal, never a silent reshape ───────────────────────────────────
let threw = false;
try {
  seqnetForward(model, new Float32Array(g.T * (model.meta.kin + 1)), g.T);
} catch {
  threw = true;
}
ok(threw, 'X with the wrong kin is refused');

// ── reviewer item 685: weights that do not fill their shapes, and a posterior that is not a number ──
{
  const refusal = (f) => {
    try {
      f();
      return '';
    } catch (e) {
      return e.message;
    }
  };
  const one = (layer) => ({ format: 'tepna-seqnet/1', arch: {}, meta: {}, layers: { 'stem.weight': layer } });
  ok(/holds 3 values, and its shape asks for 4/.test(refusal(() => loadWeights(one({ shape: [2, 2, 1], data: [1, 2, 3] })))), 'loadWeights refuses a layer whose data does not fill its shape');
  ok(/not a finite number at 1/.test(refusal(() => loadWeights(one({ shape: [2], data: [1, null] })))), 'loadWeights refuses a null value, which a float32 cast turns into 0');
  ok(/not a finite number at 0/.test(refusal(() => loadWeights(one({ shape: [1], data: [1e39] })))), 'loadWeights refuses a value that a float32 cast turns into Infinity');
  ok(/not a whole positive number/.test(refusal(() => loadWeights(one({ shape: [2, 0.5], data: [1] })))), 'loadWeights refuses a shape with a size that is not a whole positive number');
  ok(/has no shape list/.test(refusal(() => loadWeights(one({ data: [1] })))), 'loadWeights refuses a layer with no shape');
  ok(
    /holds no layers/.test(refusal(() => loadWeights({ format: 'tepna-seqnet/1', arch: {}, layers: {} }))) &&
      /not a tepna-seqnet\/1 file/.test(refusal(() => loadWeights(null))) &&
      /not a tepna-seqnet\/1 file/.test(refusal(() => loadWeights({ layers: { a: { shape: [1], data: [1] } } }))),
    'loadWeights refuses a file with no layers, an absent file and a file of another format'
  );
  ok(loadWeights(one({ shape: [2, 1], data: [1, -2.5] })).w['stem.weight'].data.join() === '1,-2.5', 'loadWeights still loads a layer that fills its shape');
  const bad = flat(g.x);
  bad[model.meta.kin * 2 + 1] = NaN;
  ok(/input of epoch 2 /.test(refusal(() => seqnetForward(model, bad, g.T))), 'seqnetForward refuses an input value that is not a finite number, and names the epoch');
  const big = { arch: model.arch, meta: model.meta, w: { ...model.w, 'out.bias': { shape: model.w['out.bias'].shape, data: model.w['out.bias'].data.map(() => Infinity) } } };
  ok(/posterior of epoch 0 /.test(refusal(() => seqnetForward(big, flat(g.x), g.T))), 'seqnetForward refuses a posterior that is not a finite number');
  const lt = Float64Array.from([Math.log(0.5), Math.log(0.5), Math.log(0.5), Math.log(0.5)]);
  const lp = Float64Array.from([Math.log(0.5), Math.log(0.5)]);
  ok(/epoch 1 .*not a probability/.test(refusal(() => viterbi(Float32Array.from([0.9, 0.1, NaN, 0.6]), 2, 2, lt, lp))), 'viterbi refuses a NaN posterior, which gave class 0 for every epoch');
  ok(/epoch 0 .*not a probability/.test(refusal(() => viterbi(Float32Array.from([-0.1, 1.1, 0.4, 0.6]), 2, 2, lt, lp))), 'viterbi refuses a negative posterior');
}

// ── erf: exact values, both tails, symmetry ────────────────────────────────────────────────────
ok(Math.abs(erf(0.5) - 0.5204998778130465) < 1e-12, `erf(0.5) = ${erf(0.5)}`);
ok(Math.abs(erf(-2) + 0.9953222650189527) < 1e-12, `erf(-2) = ${erf(-2)}`);
ok(Math.abs(erf(4.5) - 0.9999999998033839) < 1e-12 && erf(0) === 0 && erf(-1.3) === -erf(1.3), 'erf tails and symmetry');

// ── Viterbi: a hand-worked case ────────────────────────────────────────────────────────────────
// Two classes, four epochs. Emission favours class 1 at t=1 only; a strong stay-put transition keeps
// the path on class 0 throughout — the smoothing the control net relies on. The uniform prior cancels.
{
  const K = 2,
    T = 4;
  const P = Float32Array.from([0.9, 0.1, 0.4, 0.6, 0.9, 0.1, 0.9, 0.1]);
  const logT = Float64Array.from([Math.log(0.99), Math.log(0.01), Math.log(0.01), Math.log(0.99)]);
  const logPrior = Float64Array.from([Math.log(0.5), Math.log(0.5)]);
  const path = Array.from(viterbi(P, T, K, logT, logPrior));
  ok(path.join('') === '0000', `Viterbi smooths a one-epoch blip under a sticky transition: got ${path.join('')}`);
  const loose = Float64Array.from([Math.log(0.5), Math.log(0.5), Math.log(0.5), Math.log(0.5)]);
  ok(Array.from(viterbi(P, T, K, loose, logPrior)).join('') === '0100', 'with a flat transition the argmax posterior wins epoch by epoch');
}

// ── the tepna-seqnet/2 decoders: base64, IEEE 754 half, and the member loader's refusals ────────
{
  const thrown = (f) => {
    try {
      f();
      return null;
    } catch (e) {
      return e.message;
    }
  };
  ok(
    Array.from(b64ToBytes('AQID')).join() === '1,2,3' && Array.from(b64ToBytes('AQI=')).join() === '1,2' && Array.from(b64ToBytes('AQ==')).join() === '1' && b64ToBytes('').length === 0,
    'base64 decodes with zero, one and two pad characters'
  );
  ok(Array.from(b64ToBytes('+/8=')).join() === '251,255', 'base64 reads the two last characters of the alphabet');
  ok(
    /not a multiple of 4/.test(thrown(() => b64ToBytes('AQI'))) && /outside the alphabet at 1/.test(thrown(() => b64ToBytes('A*ID'))) && /outside the alphabet/.test(thrown(() => b64ToBytes('A=ID'))),
    'a short string, a foreign character and a pad in the middle are each refused'
  );
  for (const [h, want] of [
    [0x0000, 0],
    [0x3c00, 1],
    [0xc000, -2],
    [0x3555, 0.333251953125],
    [0x0001, 2 ** -24],
    [0x03ff, 1023 * 2 ** -24],
    [0x0400, 2 ** -14],
    [0x7bff, 65504],
    [0x7c00, Infinity],
    [0xfc00, -Infinity]
  ]) {
    ok(halfToNumber(h) === want, `half 0x${h.toString(16).padStart(4, '0')} = ${halfToNumber(h)}, IEEE 754 says ${want}`);
  }
  ok(Number.isNaN(halfToNumber(0x7e00)) && Object.is(halfToNumber(0x8000), -0), 'a half NaN stays NaN and a half negative zero stays negative zero');
  const two = Uint8Array.from([0x00, 0x3c, 0x00, 0xc0]); // 1, -2 as little-endian halves
  ok(Array.from(bytesToFloats(two, 'f16', 2)).join() === '1,-2', 'two little-endian halves decode in order');
  ok(Array.from(bytesToFloats(Uint8Array.from([0, 0, 0x80, 0x3f]), 'f32', 1)).join() === '1', 'one little-endian float32 decodes');
  ok(
    /asks for 3 × 2/.test(thrown(() => bytesToFloats(two, 'f16', 3))) && /unknown storage "f8"/.test(thrown(() => bytesToFloats(two, 'f8', 2))),
    'a byte count that does not fit the shape, and an unknown storage, are refused'
  );
  const layer = (bytes, shape) => ({ shape, b64: Buffer.from(bytes).toString('base64') });
  const file = (members, storage = 'f16') => ({ format: 'tepna-seqnet/2', storage, arch: { ch: 1 }, members });
  const got = loadMembers(file([{ file: 'a', sha256: 'x', layers: { w: layer(two, [2]) } }, { layers: { w: layer(two, [2]) } }]));
  ok(
    got.length === 2 && Array.from(got[0].w.w.data).join() === '1,-2' && got[0].meta.file === 'a' && got[1].meta.file === null && got[0].arch.ch === 1,
    'two members load, each with its layers, its meta and the shared arch'
  );
  ok(
    /not a tepna-seqnet\/2 file/.test(thrown(() => loadMembers({ format: 'tepna-seqnet/1' }))) && /holds no member/.test(thrown(() => loadMembers(file([])))),
    'another format and an empty member list are refused'
  );
  ok(
    /member 1 does not have the layers and shapes of member 0/.test(thrown(() => loadMembers(file([{ layers: { w: layer(two, [2]) } }, { layers: { w: layer(two, [1, 2]) } }])))),
    'a member of another shape is refused: two architectures cannot be averaged'
  );
  ok(/member 0 layer w holds a value that is not a finite number/.test(thrown(() => loadMembers(file([{ layers: { w: layer([0x00, 0x7c], [1]) } }])))), 'a stored infinity is refused');
}

// ── the fold hash, pinned to seqnet.py's own answers (GROUP_SUBJECTS on) ───────────────────────
for (const [c, id, want] of [
  ['ucddb', 'ucddb002', 1],
  ['shhs', 'shhs1-900004', 2],
  ['shhs2', 'shhs2-900004', 2],
  ['boas', 'sub-001', 3],
  ['challenge', 'tr03-0005', 4]
]) {
  ok(foldOf(c, id, true) === want, `foldOf(${c}, ${id}) = ${foldOf(c, id, true)}, python says ${want}`);
}
ok(foldOf('shhs', 'shhs1-900004', true) === foldOf('shhs2', 'shhs2-900004', true), 'SHHS1/SHHS2 nights of one subject share a fold');

// ── the real-night parity verdict (tools/seqnet-eval.mjs) is pre-stated and never a pass by absence ──
{
  const AT = { commit: null, commitReason: 'test', evidence: ['test: planted deltas'] };
  const nights = [
    { cohort: 'a', id: '1', n: 10, maxDelta: PARITY.probaTol },
    { cohort: 'b', id: '2', n: 10, maxDelta: null }
  ];
  const v = parityVerdict(nights, { kappaJs: 0.6, kappaPy: 0.6, ...AT });
  ok(v.status === 'PASS' && v.population.checked === 1 && v.population.excluded === 1, 'a night AT the tolerance passes; an uncompared night is excluded, not counted');
  ok(parityVerdict([{ cohort: 'a', id: '1', n: 10, maxDelta: PARITY.probaTol * 1.01 }], { kappaJs: 0.6, ...AT }).status === 'FAIL', 'just over the tolerance fails');
  ok(parityVerdict([{ cohort: 'a', id: '1', n: 10, maxDelta: null }], { kappaJs: 0.6, ...AT }).status === 'NOT_RUN', 'nothing compared is NOT_RUN');
  const one = [{ cohort: 'a', id: '1', n: 10, maxDelta: 0 }];
  const vu = parityVerdict(one, { kappaJs: NaN, scoredEpochs: 0, unscoredEpochs: 10, ...AT });
  ok(vu.status === 'UNKNOWN' && vu.result.kappaJs === null, 'a run that scored no labelled epoch is UNKNOWN, never PASS');
  ok(parityVerdict(one, { kappaJs: 0.6, kappaPyRefusal: 'other nights', ...AT }).status === 'UNKNOWN', 'a Python kappa over other nights is UNKNOWN, never PASS');
  let refused = '';
  try {
    labelsOf([0, null, 1], 3, 4, 'a/1');
  } catch (e) {
    refused = String(e.message);
  }
  ok(/label null at epoch 1/.test(refused), 'a null label is refused by name, never read as wake');
}

if (fails.length) {
  console.error(`seqnet-port: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`seqnet-port: ${pass} passed`);
