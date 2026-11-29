#!/usr/bin/env node
/*
 * tools/make-eeg-stage-net.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * Writes the two committed artefacts of the EEG stage NET from the hand-off
 * files, and prints the hash of every file it read and every file it wrote.
 *
 *   node tools/make-eeg-stage-net.mjs --weights <w.json> --fixture <f.json>
 *   …--digits 17   measures the alternative; it writes beside the committed names
 *
 * ── WHY A TOOL AND NOT A COPY ────────────────────────────────────────────────
 * The hand-off weights carry every digit of a 32-bit float, which is 286,048 B
 * for 4,652 numbers that a page must inline. This tool rounds each one to 6
 * SIGNIFICANT DIGITS, which costs 138,661 B and moves the worst posterior of
 * the known answer by 6.764e-07 against a stated tolerance of 1e-4 (board
 * #9705, #9707). A rounding by hand is not reproducible and not reviewable, so
 * the rounding lives here: a second run over the same hand-off file gives the
 * same bytes, and no hand edit ever touches a weight.
 *
 * ── WHAT STAYS OUT ──────────────────────────────────────────────────────────
 * The hand-off file's `source_description` holds the settings of the fit — the
 * learning rate, the pass count, the nights per step and the seed list. None of
 * them is readable by this port and none of them changes a number it computes,
 * so the committed file carries the RULE OF USE and the hash pin and leaves the
 * settings in the lab. The one lab name it keeps is the source model's own file
 * name, which is the pin's other half and follows the formula model file's
 * `source.file`. No lab path and no agreement figure reaches the repository.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { writeRootOrDie } from './write-root.mjs';

const argv = process.argv.slice(2);
/* THE FLAG NAMES ARE LITERAL at every read site, and the tool refuses an unknown one. A
   `'--' + name` read would hide the names from the argv gate of `tests/dex-tests.js`, which then
   excludes the tool from the judged set as `[dynamic-flag-name]` — a tool that leaves that set
   owes a reason, and this tool has none. */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  refuseUnknownArgvOrExit(argv, { valued: ['--weights', '--fixture', '--digits'] }, { tool: 'make-eeg-stage-net' });
}
function opt(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}
/* THE WRITE ROOT IS THE CHECKOUT THIS RUN BELONGS TO, and `writeRootOrDie` decides it. Both
   outputs are TRACKED artifacts of a work unit: the model the bundle inlines, and the test
   vector the suite holds it against. A run from another worktree would write them into a tree
   that no PR of this unit carries, and the loss is silent. A library import takes the default
   and refuses nothing, because it writes nothing. */
const ROOT = IS_CLI ? writeRootOrDie(import.meta.url) : join(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_OUT = 'eeg-stage-net-p88-2026-11-28.json';
const VECTOR_OUT = join('tests', 'vectors', 'eegdex-stage-net.json');
const MODEL_ID = 'eeg-net-f6g-mix-2026-11-28';
const DIGITS = Number(opt('--digits') || 6);
const W_SCHEMA = 'tepna.stage-net/1';
const F_SCHEMA = 'tepna.stage-net-fixture/1';

function die(msg) {
  console.error('make-eeg-stage-net: ' + msg);
  process.exit(2);
}

const wPath = opt('--weights');
const fPath = opt('--fixture');
if (!wPath || !fPath) die('usage: --weights <hand-off weights.json> --fixture <hand-off fixture.json>');

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const wBuf = readFileSync(wPath);
const fBuf = readFileSync(fPath);
const W = JSON.parse(wBuf.toString('utf8'));
const FX = JSON.parse(fBuf.toString('utf8'));
if (W.schema !== W_SCHEMA) die('the weights file reads schema ' + W.schema + ', not ' + W_SCHEMA);
if (FX.schema !== F_SCHEMA) die('the fixture file reads schema ' + FX.schema + ', not ' + F_SCHEMA);
if (W.source_model_sha256 !== FX.source_model_sha256) die('the two hand-off files name different source models');

/* 6 SIGNIFICANT DIGITS, and a zero stays an exact zero: `toPrecision` would write it as
   "0.00000", which parses back to the same number but adds 5 bytes to every one of them. */
const round = (x) => {
  if (typeof x !== 'number' || !Number.isFinite(x)) die('a weight is not a finite number: ' + JSON.stringify(x));
  if (x === 0) return 0;
  return DIGITS >= 17 ? x : Number(x.toPrecision(DIGITS));
};
const roundAll = (a) => a.map(round);

/* A TENSOR KEEPS ITS SHAPE, because the evaluator reads the shape and never assumes one: a
   transposed weight matrix of the same length still multiplies, and still gives four finite
   probabilities per epoch. */
function tensor(t, name) {
  if (!t || !Array.isArray(t.shape) || !Array.isArray(t.data)) die('tensor ' + name + ' carries no shape or no data');
  const want = t.shape.reduce((a, b) => a * b, 1);
  if (t.data.length !== want) die('tensor ' + name + ' holds ' + t.data.length + ' numbers, ' + want + ' expected');
  return { shape: t.shape.slice(), data: roundAll(t.data) };
}

const TENSORS = [
  'g.weight_ih_l0',
  'g.weight_hh_l0',
  'g.bias_ih_l0',
  'g.bias_hh_l0',
  'g.weight_ih_l0_reverse',
  'g.weight_hh_l0_reverse',
  'g.bias_ih_l0_reverse',
  'g.bias_hh_l0_reverse',
  'o.weight',
  'o.bias'
];

const D = W.source_description || {};
const names = (D.inputs || []).slice();
if (names.length !== 38) die('the hand-off names ' + names.length + ' inputs, 38 expected');
const BLOCK = names.slice(0, 35);
if (names[35] !== 'time_of_night' || names[36] !== 'miss' || names[37] !== 'present') die('inputs 36 to 38 are not time_of_night, miss, present');
if (!Array.isArray(W.mu) || W.mu.length !== 38 || !Array.isArray(W.sd) || W.sd.length !== 38) die('mu or sd does not hold 38 numbers');
if (!Array.isArray(W.nets) || W.nets.length < 1) die('the hand-off carries no net');
for (const s of W.sd) if (!(typeof s === 'number' && Number.isFinite(s) && s > 0)) die('an sd is not a positive number: ' + s);

const model = {
  schema: W_SCHEMA,
  id: MODEL_ID,
  signal: 'one EEG derivation',
  epoch_seconds: 30,
  classes: (D.classes || []).slice(),
  inputs: {
    block: 'eeg',
    names: BLOCK,
    then: 'time_of_night = epoch index / number of epochs of the night'
  },
  needs_whole_night: true,
  why_whole_night: 'the net reads the night in both directions, so the posterior of an epoch depends on every epoch after it as well as before it',
  prepare:
    'NaN and infinities to 0; cut to [-8, 8]; miss = share of the 36 inputs of the epoch that are NaN; present = 1 if any block value of the night is measured; then each of the 38 inputs standardised as (x - mu) / sd',
  kind: 'net',
  variant: D.variant || null,
  hidden: W.hidden,
  layout: W.layout,
  /* MU AND SD KEEP EVERY DIGIT, and only the 4,652 weights round. They are 76 numbers, so
     rounding them saves 0.6 % of the file, and the standardisation DIVIDES by sd, so an error
     there is amplified by 1 / sd on every input of every epoch: measured, rounding these two
     as well moves the worst posterior of the known answer from 7.0e-07 to 3.7e-06. */
  mu: W.mu.slice(),
  sd: W.sd.slice(),
  nets: W.nets.map((n, i) => {
    const out = {};
    for (const k of TENSORS) {
      if (!n[k]) die('net ' + i + ' carries no tensor ' + k);
      out[k] = tensor(n[k], k + ' of net ' + i);
    }
    for (const k of Object.keys(n)) if (!TENSORS.includes(k)) die('net ' + i + ' carries an unknown tensor ' + k);
    return out;
  }),
  rule: D.rule || null,
  fit: { names: D.fit_names || null, target: 'expert stage labels of open corpora' },
  precision: {
    significant_digits: DIGITS,
    applies_to: 'the weights of the nets; mu and sd carry every digit',
    why: 'the page inlines these numbers, and 6 digits cost 140,140 B rather than 286,665 B',
    measured: 'the worst posterior of tests/vectors/eegdex-stage-net.json sits 7.0e-07 from the fit, against the stated tolerance of 1e-4'
  },
  source: { file: basename(D.model_file || ''), sha256_16: W.source_model_sha256.slice(0, 16) }
};
if (model.classes.length !== 4) die('the hand-off names ' + model.classes.length + ' classes, 4 expected');
if (!(model.hidden > 0)) die('hidden is not a positive number');
if (!model.layout || !model.rule) die('the hand-off carries no layout or no rule, and the committed file may not invent one');
if (!model.fit.names) die('the hand-off carries no fit names, and the licence table is keyed by them');

/* A RUN WITH ANOTHER DIGIT COUNT MEASURES, it does not commit: the committed file is the
   6-digit one, and `--digits 17` exists to price the alternative rather than to ship it. */
const SUFFIX = DIGITS === 6 ? '' : '.d' + DIGITS;
const modelText = JSON.stringify(model);
const modelHash = sha(Buffer.from(modelText, 'utf8'));
writeFileSync(join(ROOT, MODEL_OUT + SUFFIX), modelText);

/* THE VECTOR PINS THE MODEL FILE BY ITS HASH, and this tool writes both, so the pin cannot
   disagree with the file. The inputs and the expected values are the hand-off's OWN bytes: a
   rounding of an input would move the answer it is held against, and a regeneration of the
   expected values would compare the port with itself. */
const vector = {
  what: "The known answer of the EEG stage NET. `net` pins the committed model file by its hash. `fixture` is the hand-off's own synthetic known answer: 240 epochs of the 38 PREPARED inputs (random numbers around the model mu and sd, seed 88; no recording and no label), the posterior the fit's own net gives for each epoch, and the stage. The inputs and the expected values are the hand-off's bytes and this repository regenerates them never — a vector regenerated by the port would compare the port with itself. The weights of the committed model file are rounded, so the tolerance holds the ROUNDING as well as the port.",
  net: { file: MODEL_OUT, sha256_16: modelHash.slice(0, 16), id: MODEL_ID },
  fixture: {
    note: FX.note,
    inputs_order: FX.inputs_order,
    classes: FX.classes,
    epochs: FX.epochs,
    tolerance_abs: FX.tolerance_abs,
    produced_by: "the fit's own net class, over inputs a seeded generator drew; the hand-off reports three independent computations of it that agree below 1e-5",
    inputs: FX.inputs,
    expected_posterior: FX.expected_posterior,
    expected_stage: FX.expected_stage
  }
};
if (vector.fixture.epochs !== vector.fixture.inputs.length) die('the fixture names ' + vector.fixture.epochs + ' epochs and carries ' + vector.fixture.inputs.length);
if (vector.fixture.inputs.length !== vector.fixture.expected_posterior.length || vector.fixture.inputs.length !== vector.fixture.expected_stage.length)
  die('the fixture does not hold one expected posterior and one stage per epoch');
for (const row of vector.fixture.inputs) if (row.length !== 38) die('a fixture epoch does not hold 38 inputs');
if (!(vector.fixture.tolerance_abs > 0)) die('the fixture states no tolerance');

const vectorText = JSON.stringify(vector);
writeFileSync(join(ROOT, VECTOR_OUT + SUFFIX), vectorText);

const row = (label, p, hash) => console.log('  ' + label.padEnd(26) + String(statSync(p).size).padStart(9) + ' B  ' + hash.slice(0, 16) + '  ' + basename(p));
console.log('read (the hand-off, outside this repository):');
row('weights', wPath, sha(wBuf));
row('fixture', fPath, sha(fBuf));
console.log('wrote (' + DIGITS + ' significant digits):');
row('model file', join(ROOT, MODEL_OUT + SUFFIX), modelHash);
row('test vector', join(ROOT, VECTOR_OUT + SUFFIX), sha(Buffer.from(vectorText, 'utf8')));
console.log('source model pin: ' + model.source.sha256_16 + '  ' + model.source.file);
