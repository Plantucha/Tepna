// Tepna — tests/seqnet-port-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The JS port of the stage-lab control net (tools/seqnet-infer.mjs) held to PyTorch on COMMITTED golden
   vectors (STAGE-LAB brief §24). A wrong port fails silently — it still produces plausible stage
   posteriors — so the only honest check is numerical: every intermediate tap of a seeded random
   SeqNet (ch 16, kin 6, T 40, tests/fixtures/seqnet/) must agree with torch to 1e-4, and the pieces that
   have closed forms (erf, the fold hash, Viterbi on a hand-worked case) are pinned on their own. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

// ── a half-precision export: the vectors come from the weights the file holds (reviewer item 836) ──
/* tools/seqnet-export.py rounds the model itself, before the export and before the vector pass. The pair
   below is a seeded random net (ch 8, kin 4, T 16) from that tool. Before the fix the vectors of a
   half-precision export came from the unrounded model: the same run on a ch 64 net missed this band
   (worst tap 1.4e-3). */
const isHalf = (v) => {
  if (v === 0) return true;
  const e = Math.floor(Math.log2(Math.abs(v)));
  return e <= 15 && Number.isInteger(v / 2 ** (Math.max(e, -14) - 10));
};
const allHalf = (file) => Object.values(file.layers).every((l) => l.data.every(isHalf));
const w16Bytes = readFileSync(join(HERE, 'fixtures/seqnet/random-ch8-fp16-weights.json'));
const w16 = JSON.parse(w16Bytes.toString('utf8'));
const model16 = loadWeights(w16);
const g16 = JSON.parse(readFileSync(join(HERE, 'fixtures/seqnet/random-ch8-fp16-golden.json'), 'utf8'));
const r16 = seqnetForward(model16, flat(g16.x), g16.T, { taps: true });
for (const [name, got, want] of [
  ['stem', r16.taps.stem, flat(g16.stem)],
  ['block0', r16.taps.block0, flat(g16.block0)],
  ['blocks', r16.taps.blocks, flat(g16.blocks)],
  ['gru', r16.hidden, flat(g16.gru)],
  ['logits', r16.logits, flat(g16.logits)],
  ['proba', r16.proba, flat(g16.proba)]
]) {
  const d = maxAbs(got, want);
  ok(got.length === want.length && d < 1e-4, `half precision ${name}: max |Δ| ${d} over ${got.length} values (band 1e-4)`);
}
ok(model16.arch.ch === 8 && model16.meta.fp16 === true && allHalf(w16), 'the half-precision fixture holds float16 values only');
ok(!allHalf(JSON.parse(readFileSync(join(HERE, 'fixtures/seqnet/random-ch16-weights.json'), 'utf8'))), 'control: the full-precision fixture holds a value that is not a float16 value');
ok(g16.export.weightsSha256 === createHash('sha256').update(w16Bytes).digest('hex'), 'the vector set names its weights file by hash');
ok(g16.export.fp16 === true && g16.export.seed === 5 && g16.export.random === true, 'the vector set names its seed and its precision');
ok(
  /^[0-9a-f]{64}$/.test(w16.meta.export.trainerSha256) && w16.meta.export.trainerSha256 === g16.export.trainerSha256 && typeof w16.meta.export.torch === 'string',
  'both files name the trainer module by hash, and the weights file names the torch version'
);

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

// ── reviewer item 790: the release converter refuses a member whose tensor set is not the network's ──
{
  const TOOL = join(HERE, '../tools/klimbat-seqnet-convert.mjs');
  const CH = 8;
  const KW = 5;
  const NK = 4;
  const names = ['a_x', 'a_y', 'b_z'];
  const kin = names.length + 1 + 2;
  const shapes = { 'stem.weight': [CH, kin, 1], 'stem.bias': [CH], 'out.weight': [NK, 2 * CH], 'out.bias': [NK] };
  for (let i = 0; i < 6; i++) {
    const p = `blocks.${i}.`;
    Object.assign(shapes, { [p + 'c1.weight']: [CH, CH, KW], [p + 'c1.bias']: [CH], [p + 'c2.weight']: [CH, CH, 1], [p + 'c2.bias']: [CH], [p + 'n.weight']: [CH], [p + 'n.bias']: [CH] });
  }
  for (const d of ['', '_reverse']) {
    Object.assign(shapes, { ['gru.weight_ih_l0' + d]: [3 * CH, CH], ['gru.weight_hh_l0' + d]: [3 * CH, CH], ['gru.bias_ih_l0' + d]: [3 * CH], ['gru.bias_hh_l0' + d]: [3 * CH] });
  }
  const size = (s) => s.reduce((a, b) => a * b, 1);
  const count = (sh) => Object.values(sh).reduce((a, s) => a + size(s), 0);
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  /* A synthetic safetensors file: an 8-byte header length, the JSON header, then the float32 values. */
  const safetensors = (sh) => {
    const head = {};
    const parts = [];
    let off = 0;
    for (const [name, s] of Object.entries(sh)) {
      const b = Buffer.alloc(size(s) * 4);
      for (let i = 0; i < size(s); i++) b.writeFloatLE(((i % 7) - 3) / 8, i * 4);
      head[name] = { dtype: 'F32', shape: s, data_offsets: [off, off + b.length] };
      off += b.length;
      parts.push(b);
    }
    const hj = Buffer.from(JSON.stringify(head));
    const len = Buffer.alloc(8);
    len.writeBigUInt64LE(BigInt(hj.length));
    return Buffer.concat([len, hj, ...parts]);
  };
  /* One run of the tool over a synthetic release folder. The manifest states the count OF THE FILE IT
     DESCRIBES, the reviewer's case: a manifest written from a damaged file agrees with that file. */
  const run = (sh, { format = 'klimbat-manifest-1', extraFile = false } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'klimbat-convert-'));
    try {
      mkdirSync(join(dir, 'm/net'), { recursive: true });
      const cfg = Buffer.from(
        JSON.stringify({
          inputs: names,
          input_blocks: ['a_', 'b_'],
          input_block_columns: [[0, 1], [2]],
          presence_flags: true,
          classes: ['c0', 'c1', 'c2', 'c3'],
          fit_corpora: ['synthetic'],
          class_weight: 'none'
        })
      );
      const w = safetensors(sh);
      writeFileSync(join(dir, 'm/net/config.json'), cfg);
      writeFileSync(join(dir, 'm/net/s0.safetensors'), w);
      if (extraFile) writeFileSync(join(dir, 'm/net/extra.safetensors'), w);
      const manifest = { format, configs: [{ file: 'm/net/config.json', sha256: sha(cfg) }], files: [{ file: 'm/net/s0.safetensors', sha256: sha(w), parameters: count(sh), seed: 0 }] };
      writeFileSync(join(dir, 'MANIFEST.json'), JSON.stringify(manifest));
      const out = join(dir, 'out.json');
      const r = spawnSync(process.execPath, [TOOL, '--weights', dir, '--member', 'm/net', '--id', 't', '--storage', 'f32', '--release', 'v9.9.9', '--out', out], { encoding: 'utf8' });
      return { rc: r.status, err: String(r.stderr), wrote: existsSync(out), model: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const without = (name) => Object.fromEntries(Object.entries(shapes).filter(([k]) => k !== name));
  const refused = (r, re) => r.rc === 1 && !r.wrote && re.test(r.err) && /^✗ /.test(r.err) && !/TypeError|\n\s+at /.test(r.err);

  const good = run(shapes);
  ok(good.rc === 0 && good.wrote, `control: the intact member converts (rc ${good.rc})`);
  ok(
    good.model && Object.keys(good.model.members[0].layers).length === 48 && good.model.source.release === 'v9.9.9',
    'control: the model holds the 48 tensors of the network and the stated release tag'
  );
  const dropped = run(without('blocks.3.c2.weight'));
  ok(refused(dropped, /no tensor blocks\.3\.c2\.weight/), `a member without blocks.3.c2.weight is refused by name, though the manifest states its count (rc ${dropped.rc})`);
  ok(refused(run(without('gru.bias_hh_l0_reverse')), /no tensor gru\.bias_hh_l0_reverse/), 'a member without one GRU bias is refused by name');
  ok(refused(run(without('out.weight')), /no tensor out\.weight/), 'a member without the head is a refusal line, not a thrown TypeError');
  ok(
    refused(run({ ...shapes, 'blocks.6.c1.weight': [CH, CH, KW] }), /1 tensor\(s\) that the network does not have, the first is blocks\.6\.c1\.weight/),
    'a tensor the network does not have is refused'
  );
  ok(refused(run({ ...shapes, 'gru.weight_ih_l0': [2 * CH, CH] }), /gru\.weight_ih_l0: shape \[16,8\], and the network has \[24,8\]/), 'a tensor of another shape is refused with both shapes');
  ok(refused(run(shapes, { format: 'klimbat-manifest/9' }), /states the format "klimbat-manifest\/9"/), 'a manifest of another format is refused');
  ok(refused(run(shapes, { extraFile: true }), /1 weight file\(s\) that MANIFEST\.json does not list, the first is extra\.safetensors/), 'a weight file the manifest does not list is refused');
}

if (fails.length) {
  console.error(`seqnet-port: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`seqnet-port: ${pass} passed`);
