// Tepna — tests/make-eeg-stage-net-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The two builders of tools/make-eeg-stage-net.mjs, held to the COMMITTED artefacts and to planted
   hand-offs (reviewer item 791). The controls rebuild the committed model file and the committed vector
   byte for byte from their own content, so a change of the builders that moves a byte of either is a
   failure here. Each plant is one defect of a hand-off, and the builder must refuse it by its cause. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildModel, buildVector, checkFixture, expectedShapes } from '../tools/make-eeg-stage-net.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const sha = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const clone = (o) => JSON.parse(JSON.stringify(o));
/** The reason a call throws, or '' when it returns. */
const reason = (fn) => {
  try {
    fn();
    return '';
  } catch (e) {
    return String(e && e.message);
  }
};

const modelText = readFileSync(join(ROOT, 'eeg-stage-net-p88-2026-11-28.json'), 'utf8');
const vectorText = readFileSync(join(ROOT, 'tests/vectors/eegdex-stage-net.json'), 'utf8');
const M = JSON.parse(modelText);
const V = JSON.parse(vectorText);

/* A hand-off rebuilt from the committed files. The weights of the model file are rounded already, and a
   second rounding to the same digit count returns the same number, so the builder must give the file back. */
const SRC = 'a'.repeat(48);
const handoffW = () => ({
  schema: 'tepna.stage-net/1',
  source_model_sha256: M.source.sha256_16 + SRC,
  hidden: M.hidden,
  layout: M.layout,
  mu: M.mu.slice(),
  sd: M.sd.slice(),
  nets: clone(M.nets),
  source_description: {
    inputs: [...M.inputs.names, 'time_of_night', 'miss', 'present'],
    classes: M.classes.slice(),
    variant: M.variant,
    rule: M.rule,
    fit_names: clone(M.fit.names),
    model_file: M.source.file
  }
});
const handoffF = () => ({ schema: 'tepna.stage-net-fixture/1', source_model_sha256: M.source.sha256_16 + SRC, ...clone(V.fixture) });

// ── controls: the committed bytes come back ─────────────────────────────────────────────────────
const built = buildModel(handoffW());
const builtText = JSON.stringify(built);
ok(builtText === modelText.trimEnd(), 'control: the builder gives the committed model file back byte for byte');
ok(sha(builtText).slice(0, 16) === V.net.sha256_16, 'control: the rebuilt model has the hash the committed vector pins');
ok(JSON.stringify(buildVector(handoffF(), handoffW(), built, sha(builtText))) === vectorText.trimEnd(), 'control: the builder gives the committed vector back byte for byte');
ok(reason(() => checkFixture(V.fixture, M)) === '', 'control: the committed fixture passes each check against the committed model');
const shapes = expectedShapes(M.hidden);
ok(
  M.nets.every((n) => Object.keys(shapes).every((k) => JSON.stringify(n[k].shape) === JSON.stringify(shapes[k]))) && Object.keys(shapes).length === 10,
  'control: each of the 10 tensors of each committed net has the shape that hidden gives'
);

// ── S1: an absent field of the fixture is a refusal, never a vector without the key ─────────────
const fixtureWithout = (key) => {
  const f = handoffF();
  delete f[key];
  return f;
};
const vec = (f) => reason(() => buildVector(f, handoffW(), built, sha(builtText)));
ok(/no classes/.test(vec(fixtureWithout('classes'))), 'a fixture without classes is refused');
ok(/no inputs_order/.test(vec(fixtureWithout('inputs_order'))), 'a fixture without inputs_order is refused');
ok(/no note/.test(vec(fixtureWithout('note'))), 'a fixture without a note is refused');
ok(/no inputs, no expected posterior or no expected stage/.test(vec(fixtureWithout('expected_stage'))), 'a fixture without the expected stages is refused');
ok(/states no tolerance/.test(vec({ ...handoffF(), tolerance_abs: 0 })), 'a tolerance of zero is refused');

// ── S2: a fixture or a tensor that disagrees with the model is a refusal ────────────────────────
{
  const f = handoffF();
  f.classes = [f.classes[1], f.classes[0], f.classes[3], f.classes[2]];
  ok(/orders its classes/.test(vec(f)), 'a fixture with a permuted class order is refused');
  const g = handoffF();
  [g.inputs_order[0], g.inputs_order[1]] = [g.inputs_order[1], g.inputs_order[0]];
  ok(/inputs_order of the fixture is not the 38 inputs of the model/.test(vec(g)), 'a fixture with two inputs exchanged is refused');
  const h = handoffF();
  h.expected_stage[0] = (h.expected_stage[0] + 1) % 4;
  ok(/expected stage of epoch 0 is class \d, and that class does not hold the largest posterior/.test(vec(h)), 'an expected stage that is not the largest posterior is refused');
  const p = handoffF();
  p.expected_posterior[3] = p.expected_posterior[3].slice(0, 3);
  ok(/expected posterior of epoch 3 does not hold 4 probabilities/.test(vec(p)), 'a posterior row of 3 numbers is refused');

  const w = handoffW();
  w.hidden = 8;
  ok(/of net 0 has the shape \[42,38\], and hidden 8 gives \[24,38\]/.test(reason(() => buildModel(w))), 'a gate matrix that hidden does not give is refused with both shapes');
  const t = handoffW();
  const m = t.nets[1]['o.weight'];
  m.shape = [m.shape[1], m.shape[0]];
  ok(/o\.weight of net 1 has the shape \[28,4\]/.test(reason(() => buildModel(t))), 'a transposed head of the same length is refused');
  const l = handoffW();
  l.layout = 'long short-term memory, one direction';
  ok(/layout the evaluator does not compute/.test(reason(() => buildModel(l))), 'a layout the evaluator does not compute is refused');
  const n = handoffW();
  n.nets[0]['g.bias_hh_l0'].data[0] = null;
  ok(/not a finite number/.test(reason(() => buildModel(n))), 'a weight that is not a number is refused');
  const s = handoffF();
  s.source_model_sha256 = 'b'.repeat(64);
  ok(/name different source models/.test(vec(s)), 'two hand-off files of different source models are refused');
}

if (fails.length) {
  console.error(`make-eeg-stage-net: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`make-eeg-stage-net: ${pass} passed`);
