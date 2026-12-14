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
 * It CHECKS BEFORE IT WRITES, and it writes both files or neither. The tensor shapes are held to
 * `hidden` and to the one layout the evaluator computes. The fixture is held to the model: the same
 * 38 inputs in order, the same class order, one posterior of 4 probabilities and one stage per epoch.
 * An absent fixture field is a refusal. `tests/make-eeg-stage-net-tests.mjs` holds the builders.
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

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const N_INPUTS = 38;
const N_CLASSES = 4;
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/* EVERY CHECK THROWS, AND THE CLI WRITES LAST (reviewer item 791). The two builders below are pure: they
   read the two hand-off objects and return the two artefacts, or they throw the reason. The CLI builds
   BOTH before it writes EITHER, so a refused fixture leaves no model file behind without the vector
   that pins it. */
const refuse = (msg) => {
  throw new Error(msg);
};

/* 6 SIGNIFICANT DIGITS, and a zero stays an exact zero: `toPrecision` would write it as
   "0.00000", which parses back to the same number but adds 5 bytes to every one of them. */
const roundWith = (digits) => (x) => {
  if (!finite(x)) refuse('a weight is not a finite number: ' + JSON.stringify(x));
  if (x === 0) return 0;
  return digits >= 17 ? x : Number(x.toPrecision(digits));
};

/* A TENSOR KEEPS ITS SHAPE, because the evaluator reads the shape and never assumes one: a
   transposed weight matrix of the same length still multiplies, and still gives four finite
   probabilities per epoch. */
function tensor(t, name, round) {
  if (!t || !Array.isArray(t.shape) || !Array.isArray(t.data)) refuse('tensor ' + name + ' carries no shape or no data');
  const want = t.shape.reduce((a, b) => a * b, 1);
  if (t.data.length !== want) refuse('tensor ' + name + ' holds ' + t.data.length + ' numbers, ' + want + ' expected');
  return { shape: t.shape.slice(), data: t.data.map(round) };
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

/* THE ONE LAYOUT THE EVALUATOR COMPUTES: a gated recurrent unit in two directions with three gate rows
   per hidden unit. The shapes below follow from it, so a hand-off that states another layout is a
   refusal and not a file whose shapes no reader can test. */
const LAYOUT_RE = /gated recurrent unit, two directions; gate rows in the order reset, update, new/;

/**
 * The shape each tensor of one net must have: three gate rows per hidden unit, 38 inputs, and a head
 * that reads the two directions.
 * @param {number} hidden the hidden width the hand-off states
 * @returns {Record<string, number[]>} tensor name → shape
 */
export function expectedShapes(hidden) {
  const g = 3 * hidden;
  /** @type {Record<string, number[]>} */
  const e = {};
  for (const d of ['', '_reverse']) {
    e['g.weight_ih_l0' + d] = [g, N_INPUTS];
    e['g.weight_hh_l0' + d] = [g, hidden];
    e['g.bias_ih_l0' + d] = [g];
    e['g.bias_hh_l0' + d] = [g];
  }
  e['o.weight'] = [N_CLASSES, 2 * hidden];
  e['o.bias'] = [N_CLASSES];
  return e;
}

/**
 * The committed model object from the hand-off weights. Throws the reason on the first check that fails.
 * @param {any} W the parsed hand-off weights file
 * @param {number} [digits] significant digits of each weight
 * @returns {any} the model object, in the key order the committed file has
 */
export function buildModel(W, digits = 6) {
  if (!W || W.schema !== W_SCHEMA) refuse('the weights file reads schema ' + (W && W.schema) + ', not ' + W_SCHEMA);
  if (typeof W.source_model_sha256 !== 'string' || !W.source_model_sha256) refuse('the weights file names no source model');
  const round = roundWith(digits);
  const D = W.source_description || {};
  const names = (Array.isArray(D.inputs) ? D.inputs : []).slice();
  if (names.length !== N_INPUTS) refuse('the hand-off names ' + names.length + ' inputs, 38 expected');
  const BLOCK = names.slice(0, 35);
  if (names[35] !== 'time_of_night' || names[36] !== 'miss' || names[37] !== 'present') refuse('inputs 36 to 38 are not time_of_night, miss, present');
  if (!Array.isArray(W.mu) || W.mu.length !== N_INPUTS || !Array.isArray(W.sd) || W.sd.length !== N_INPUTS) refuse('mu or sd does not hold 38 numbers');
  if (!Array.isArray(W.nets) || W.nets.length < 1) refuse('the hand-off carries no net');
  for (const s of W.sd) if (!(finite(s) && s > 0)) refuse('an sd is not a positive number: ' + s);
  const classes = (Array.isArray(D.classes) ? D.classes : []).slice();
  if (classes.length !== N_CLASSES) refuse('the hand-off names ' + classes.length + ' classes, 4 expected');
  if (!Number.isInteger(W.hidden) || W.hidden < 1) refuse('hidden is not a positive whole number: ' + JSON.stringify(W.hidden));
  if (!W.layout || !D.rule) refuse('the hand-off carries no layout or no rule, and the committed file may not invent one');
  if (typeof W.layout !== 'string' || !LAYOUT_RE.test(W.layout)) refuse('the hand-off states a layout the evaluator does not compute: ' + JSON.stringify(W.layout).slice(0, 80));
  if (!D.fit_names) refuse('the hand-off carries no fit names, and the licence table is keyed by them');
  /* THE SHAPES ARE HELD TO `hidden` (reviewer item 791). The length check of `tensor` compares the data
     with the shape the hand-off itself states, so it cannot see a gate matrix of another width. */
  const want = expectedShapes(W.hidden);

  return {
    schema: W_SCHEMA,
    id: MODEL_ID,
    signal: 'one EEG derivation',
    epoch_seconds: 30,
    classes,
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
      /** @type {Record<string, {shape: number[], data: number[]}>} */
      const out = {};
      for (const k of TENSORS) {
        if (!n || !n[k]) refuse('net ' + i + ' carries no tensor ' + k);
        out[k] = tensor(n[k], k + ' of net ' + i, round);
        if (!sameList(out[k].shape, want[k])) refuse('tensor ' + k + ' of net ' + i + ' has the shape [' + out[k].shape + '], and hidden ' + W.hidden + ' gives [' + want[k] + ']');
      }
      for (const k of Object.keys(n)) if (!TENSORS.includes(k)) refuse('net ' + i + ' carries an unknown tensor ' + k);
      return out;
    }),
    rule: D.rule,
    fit: { names: D.fit_names, target: 'expert stage labels of open corpora' },
    precision: {
      significant_digits: digits,
      applies_to: 'the weights of the nets; mu and sd carry every digit',
      why: 'the page inlines these numbers, and 6 digits cost 140,140 B rather than 286,665 B',
      measured: 'the worst posterior of tests/vectors/eegdex-stage-net.json sits 7.0e-07 from the fit, against the stated tolerance of 1e-4'
    },
    source: { file: basename(D.model_file || ''), sha256_16: W.source_model_sha256.slice(0, 16) }
  };
}

/**
 * Hold the known answer of a fixture to the model it is for. Throws the reason on the first check that fails.
 * An absent field is a refusal: `JSON.stringify` drops a key whose value is `undefined`, so a copy without
 * a test writes a vector that lacks the field and reports success.
 * @param {any} F the fixture fields: note, inputs_order, classes, epochs, tolerance_abs, inputs, expected_posterior, expected_stage
 * @param {any} model the model object the vector pins
 */
export function checkFixture(F, model) {
  if (!F || typeof F.note !== 'string' || !F.note) refuse('the fixture carries no note');
  const order = [...model.inputs.names, 'time_of_night', 'miss', 'present'];
  if (!Array.isArray(F.inputs_order)) refuse('the fixture carries no inputs_order');
  if (!sameList(F.inputs_order, order)) refuse('the inputs_order of the fixture is not the 38 inputs of the model, in order');
  if (!Array.isArray(F.classes)) refuse('the fixture carries no classes');
  if (!sameList(F.classes, model.classes)) refuse('the fixture orders its classes ' + F.classes.join(',') + ', and the model orders them ' + model.classes.join(','));
  if (!Array.isArray(F.inputs) || !Array.isArray(F.expected_posterior) || !Array.isArray(F.expected_stage)) refuse('the fixture carries no inputs, no expected posterior or no expected stage');
  if (!Number.isInteger(F.epochs) || F.epochs < 1 || F.epochs !== F.inputs.length) refuse('the fixture names ' + F.epochs + ' epochs and carries ' + F.inputs.length);
  if (F.inputs.length !== F.expected_posterior.length || F.inputs.length !== F.expected_stage.length) refuse('the fixture does not hold one expected posterior and one stage per epoch');
  F.inputs.forEach((row, t) => {
    if (!Array.isArray(row) || row.length !== N_INPUTS || !row.every(finite)) refuse('fixture epoch ' + t + ' does not hold 38 finite inputs');
  });
  F.expected_posterior.forEach((row, t) => {
    if (!Array.isArray(row) || row.length !== N_CLASSES || !row.every((p) => finite(p) && p >= 0 && p <= 1)) refuse('the expected posterior of epoch ' + t + ' does not hold 4 probabilities');
    const s = F.expected_stage[t];
    if (!Number.isInteger(s) || s < 0 || s >= N_CLASSES) refuse('the expected stage of epoch ' + t + ' is not a class index: ' + JSON.stringify(s));
    if (row[s] < Math.max(...row)) refuse('the expected stage of epoch ' + t + ' is class ' + s + ', and that class does not hold the largest posterior');
  });
  if (!(finite(F.tolerance_abs) && F.tolerance_abs > 0)) refuse('the fixture states no tolerance');
}

/**
 * The committed vector object from the hand-off fixture. Throws the reason on the first check that fails.
 * @param {any} FX the parsed hand-off fixture file
 * @param {any} W the parsed hand-off weights file
 * @param {any} model the model object of `buildModel`
 * @param {string} modelHash the SHA-256 of the model file text
 * @returns {any} the vector object, in the key order the committed file has
 */
export function buildVector(FX, W, model, modelHash) {
  if (!FX || FX.schema !== F_SCHEMA) refuse('the fixture file reads schema ' + (FX && FX.schema) + ', not ' + F_SCHEMA);
  if (W.source_model_sha256 !== FX.source_model_sha256) refuse('the two hand-off files name different source models');
  checkFixture(FX, model);
  /* THE VECTOR PINS THE MODEL FILE BY ITS HASH, and this tool writes both, so the pin cannot
     disagree with the file. The inputs and the expected values are the hand-off's OWN bytes: a
     rounding of an input would move the answer it is held against, and a regeneration of the
     expected values would compare the port with itself. */
  return {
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
}

function main() {
  const wPath = opt('--weights');
  const fPath = opt('--fixture');
  if (!wPath || !fPath) die('usage: --weights <hand-off weights.json> --fixture <hand-off fixture.json>');
  const wBuf = readFileSync(wPath);
  const fBuf = readFileSync(fPath);
  let modelText = '';
  let vectorText = '';
  let model = null;
  try {
    const W = JSON.parse(wBuf.toString('utf8'));
    const FX = JSON.parse(fBuf.toString('utf8'));
    model = buildModel(W, DIGITS);
    modelText = JSON.stringify(model);
    vectorText = JSON.stringify(buildVector(FX, W, model, sha(Buffer.from(modelText, 'utf8'))));
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
  /* A RUN WITH ANOTHER DIGIT COUNT MEASURES, it does not commit: the committed file is the
     6-digit one, and `--digits 17` exists to price the alternative rather than to ship it. */
  const SUFFIX = DIGITS === 6 ? '' : '.d' + DIGITS;
  writeFileSync(join(ROOT, MODEL_OUT + SUFFIX), modelText);
  writeFileSync(join(ROOT, VECTOR_OUT + SUFFIX), vectorText);

  const row = (label, p, hash) => console.log('  ' + label.padEnd(26) + String(statSync(p).size).padStart(9) + ' B  ' + hash.slice(0, 16) + '  ' + basename(p));
  console.log('read (the hand-off, outside this repository):');
  row('weights', wPath, sha(wBuf));
  row('fixture', fPath, sha(fBuf));
  console.log('wrote (' + DIGITS + ' significant digits):');
  row('model file', join(ROOT, MODEL_OUT + SUFFIX), sha(Buffer.from(modelText, 'utf8')));
  row('test vector', join(ROOT, VECTOR_OUT + SUFFIX), sha(Buffer.from(vectorText, 'utf8')));
  console.log('source model pin: ' + model.source.sha256_16 + '  ' + model.source.file);
}
if (IS_CLI) main();
