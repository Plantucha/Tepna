#!/usr/bin/env node
/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * klimbat-seqnet-convert.mjs — turn the feature-network files of one Klimbat release member into ONE
 * `tepna-seqnet/2` model file that a Dex bundle can inline.
 *
 * Usage:
 *   node tools/klimbat-seqnet-convert.mjs --weights <folder with MANIFEST.json> --member oximeter/feature-net \
 *        --id <model id> --storage f16|f32 --release v0.4.0 --out <file.json>
 *
 * `--release` is the tag of the Klimbat release whose `MANIFEST.json` the folder holds. The tool cannot
 * read the tag from the manifest, which does not state it, so the caller states it and the file
 * carries it. Two releases with the same weight files give two files that differ in that tag only.
 *
 * It CHECKS BEFORE IT WRITES, and refuses on the first miss:
 *   - the SHA-256 of `config.json` and of every weight file against `MANIFEST.json`;
 *   - every tensor is 32-bit float, and its byte range fits its shape;
 *   - the tensors of each weight file are EXACTLY the tensors of the network, by name and by shape: an
 *     absent tensor, a tensor the network does not have and a tensor of another shape are each a refusal.
 *     The count of `MANIFEST.json` cannot decide that, because a manifest written from a damaged file
 *     states the damaged count;
 *   - `MANIFEST.json` states the format this tool reads, and the member folder holds no weight file that
 *     the manifest does not list;
 *   - the stem width is inputs + 1 (`miss`) + one presence flag per block;
 *   - the block columns of `config.json` are exactly the inputs that start with the block's prefix, so a
 *     consumer that selects by PREFIX reads the same columns the fit flagged by INDEX.
 *
 * `--storage f16` rounds every weight to IEEE 754 half precision (round to nearest, ties to even). That is
 * a change of the numbers, so the consumer's parity test, against posteriors of the UNROUNDED weights,
 * decides whether a bundle may carry it. This tool states the largest rounding step it made and no more.
 *
 * The weights are Klimbat release files (CC BY 4.0). Nothing here fetches: the folder is a local argument.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const DILATIONS = [1, 2, 4, 8, 16, 32]; // klimbat_nets.py `SeqNet`: Block(ch, d) for d in (1, 2, 4, 8, 16, 32)
const GROUPS = 8; // nn.GroupNorm(8, ch)
const GN_EPS = 1e-5; // torch's default
const MANIFEST_FORMAT = 'klimbat-manifest-1'; // the one manifest layout this tool reads

/** The tensors of one `SeqNet` (klimbat_nets.py), name → shape: the stem, six blocks, a two-way GRU, the head. */
function expectedTensors(kin, ch, k, K) {
  const e = { 'stem.weight': [ch, kin, 1], 'stem.bias': [ch], 'out.weight': [K, 2 * ch], 'out.bias': [K] };
  DILATIONS.forEach((_, i) => {
    const p = `blocks.${i}.`;
    e[p + 'c1.weight'] = [ch, ch, k];
    e[p + 'c1.bias'] = [ch];
    e[p + 'c2.weight'] = [ch, ch, 1];
    e[p + 'c2.bias'] = [ch];
    e[p + 'n.weight'] = [ch];
    e[p + 'n.bias'] = [ch];
  });
  for (const dir of ['', '_reverse']) {
    e['gru.weight_ih_l0' + dir] = [3 * ch, ch];
    e['gru.weight_hh_l0' + dir] = [3 * ch, ch];
    e['gru.bias_ih_l0' + dir] = [3 * ch];
    e['gru.bias_hh_l0' + dir] = [3 * ch];
  }
  return e;
}

function fail(msg) {
  console.error('✗ ' + msg);
  process.exit(1);
}
/* THE FLAG NAMES ARE LITERAL at every read site, and an unknown flag is a refusal: the argv gate of
   `tests/dex-tests.js` reads the names from this source. */
const argv = process.argv.slice(2);
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) refuseUnknownArgvOrExit(argv, { valued: ['--weights', '--member', '--id', '--storage', '--release', '--out'] }, { tool: 'klimbat-seqnet-convert' });
function arg(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** A safetensors file → { name: { dtype, shape, bytes } }. */
function readSafetensors(buf) {
  const n = Number(buf.readBigUInt64LE(0));
  const head = JSON.parse(buf.subarray(8, 8 + n).toString('utf8'));
  delete head.__metadata__;
  const data = buf.subarray(8 + n);
  const out = {};
  for (const [name, d] of Object.entries(head)) {
    const [a, b] = d.data_offsets;
    out[name] = { dtype: d.dtype, shape: d.shape, bytes: data.subarray(a, b) };
  }
  return out;
}

/** One float32 → the nearest IEEE 754 half, ties to even. A value past the half range is a refusal. */
const f32buf = new Float32Array(1);
const u32buf = new Uint32Array(f32buf.buffer);
function toHalf(v) {
  f32buf[0] = v;
  const x = u32buf[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 255;
  let frac = x & 0x7fffff;
  if (exp === 255) throw new Error('a weight is not a finite number');
  let e = exp - 127 + 15;
  if (e >= 31) throw new Error(`a weight (${v}) is past the half-precision range`);
  if (e <= 0) {
    // subnormal half, or zero: shift the 24-bit significand right, round to nearest even
    if (e < -10) return sign;
    frac |= 0x800000;
    const shift = 14 - e;
    const half = 1 << (shift - 1);
    const rest = frac & ((1 << shift) - 1);
    let q = frac >>> shift;
    if (rest > half || (rest === half && (q & 1) === 1)) q++;
    return sign | q;
  }
  const rest = frac & 0x1fff;
  let q = (e << 10) | (frac >>> 13);
  if (rest > 0x1000 || (rest === 0x1000 && (q & 1) === 1)) q++; // a carry into the exponent is the right answer
  if (q >= 0x7c00) throw new Error(`a weight (${v}) rounds past the half-precision range`);
  return sign | q;
}
function halfToNumber(h) {
  const s = h & 0x8000 ? -1 : 1,
    e = (h >>> 10) & 31,
    f = h & 1023;
  return e === 0 ? s * f * 2 ** -24 : s * (1 + f / 1024) * 2 ** (e - 15);
}

const weightsDir = arg('--weights');
const member = arg('--member');
const storage = arg('--storage');
const outPath = arg('--out');
const id = arg('--id');
const release = arg('--release');
if (IS_CLI && !/^v\d+\.\d+\.\d+$/.test(release || '')) fail('give --release as the tag of the Klimbat release, for example v0.4.0');
if (!weightsDir || !member || !outPath || !id || (storage !== 'f16' && storage !== 'f32')) {
  fail('usage: --weights <folder with MANIFEST.json> --member <line/member> --id <model id> --storage f16|f32 --release <tag> --out <file.json>');
}

const manifest = JSON.parse(readFileSync(join(weightsDir, 'MANIFEST.json'), 'utf8'));
if (manifest.format !== MANIFEST_FORMAT) fail(`MANIFEST.json states the format ${JSON.stringify(manifest.format)}, and this tool reads ${MANIFEST_FORMAT} only`);
if (!Array.isArray(manifest.files)) fail('MANIFEST.json holds no list of weight files');
const cfgRow = (manifest.configs || []).find((c) => c.file === member + '/config.json');
if (!cfgRow) fail(`MANIFEST.json lists no ${member}/config.json`);
const cfgBytes = readFileSync(join(weightsDir, cfgRow.file));
if (sha256(cfgBytes) !== cfgRow.sha256) fail(`${cfgRow.file}: the checksum is not the manifest's`);
const cfg = JSON.parse(cfgBytes.toString('utf8'));
const rows = manifest.files.filter((f) => f.file.startsWith(member + '/')).sort((a, b) => (a.file < b.file ? -1 : 1));
if (!rows.length) fail(`MANIFEST.json lists no weight file under ${member}/`);
const listed = new Set(rows.map((row) => row.file));
const unlisted = readdirSync(join(weightsDir, member))
  .filter((f) => f.endsWith('.safetensors') && !listed.has(member + '/' + f))
  .sort();
if (unlisted.length) fail(`${member}/ holds ${unlisted.length} weight file(s) that MANIFEST.json does not list, the first is ${unlisted[0]}`);

const names = cfg.inputs;
const prefixes = cfg.input_blocks;
if (!cfg.presence_flags) fail('this member has no presence flags; the consumer builds one per block');
prefixes.forEach((pre, b) => {
  const byPrefix = names.map((nm, j) => (nm.startsWith(pre) ? j : -1)).filter((j) => j >= 0);
  if (JSON.stringify(byPrefix) !== JSON.stringify(cfg.input_block_columns[b])) fail(`block ${pre}: the columns by prefix are not the columns config.json lists`);
});
const kin = names.length + 1 + prefixes.length;

let worstStep = 0;
let stored = 0;
let arch = null;
const members = rows.map((row) => {
  const buf = readFileSync(join(weightsDir, row.file));
  if (sha256(buf) !== row.sha256) fail(`${row.file}: the checksum is not the manifest's`);
  const tensors = readSafetensors(buf);
  const layers = {};
  let count = 0;
  for (const name of Object.keys(tensors).sort()) {
    const t = tensors[name];
    if (t.dtype !== 'F32') fail(`${row.file} ${name}: dtype ${t.dtype}, and this tool reads F32 only`);
    const n = t.shape.reduce((a, b) => a * b, 1);
    if (t.bytes.length !== n * 4) fail(`${row.file} ${name}: ${t.bytes.length} bytes for ${n} values`);
    count += n;
    if (storage === 'f32') {
      layers[name] = { shape: t.shape, b64: Buffer.from(t.bytes).toString('base64') };
    } else {
      const out = Buffer.alloc(n * 2);
      for (let i = 0; i < n; i++) {
        const v = t.bytes.readFloatLE(i * 4);
        const h = toHalf(v);
        out.writeUInt16LE(h, i * 2);
        const step = Math.abs(halfToNumber(h) - v);
        if (step > worstStep) worstStep = step;
      }
      layers[name] = { shape: t.shape, b64: out.toString('base64') };
    }
  }
  if (count !== row.parameters) fail(`${row.file}: ${count} values, and the manifest states ${row.parameters}`);
  const stem = tensors['stem.weight'];
  if (!stem || stem.shape[1] !== kin) fail(`${row.file}: stem width ${stem && stem.shape[1]}, expected ${names.length} inputs + 1 + ${prefixes.length} flags = ${kin}`);
  const head = tensors['out.weight'];
  const conv = tensors['blocks.0.c1.weight'];
  if (!head || !conv) fail(`${row.file}: no tensor ${head ? 'blocks.0.c1.weight' : 'out.weight'}, so the file does not state its architecture`);
  const a = { K: head.shape[0], ch: stem.shape[0], k: conv.shape[2], dilations: DILATIONS, groupnorm_groups: GROUPS, gn_eps: GN_EPS };
  /* THE TENSOR SET IS THE NETWORK'S, NAME BY NAME (reviewer item 790). The count above compares the file
     with the manifest, and a manifest written from a damaged file agrees with it. */
  const want = expectedTensors(kin, a.ch, a.k, a.K);
  const wantNames = Object.keys(want);
  for (const name of wantNames) {
    const got = tensors[name];
    if (!got) fail(`${row.file}: no tensor ${name}; the network has ${wantNames.length} tensors and the file holds ${Object.keys(tensors).length}`);
    if (JSON.stringify(got.shape) !== JSON.stringify(want[name])) fail(`${row.file} ${name}: shape [${got.shape}], and the network has [${want[name]}]`);
  }
  const known = new Set(wantNames);
  const extra = Object.keys(tensors)
    .filter((name) => !known.has(name))
    .sort();
  if (extra.length) fail(`${row.file}: ${extra.length} tensor(s) that the network does not have, the first is ${extra[0]}`);
  if (arch && JSON.stringify(arch) !== JSON.stringify(a)) fail(`${row.file}: another architecture than the first file`);
  arch = a;
  stored += count;
  return { file: row.file.slice(member.length + 1), sha256: row.sha256, seed: row.seed ?? null, fold: row.fold ?? null, layers };
});
if (arch.K !== cfg.classes.length) fail(`the head gives ${arch.K} numbers and config.json names ${cfg.classes.length} classes`);

const model = {
  format: 'tepna-seqnet/2',
  id,
  what: 'The feature networks of one Klimbat release member, converted without a re-fit. Each member reads the per-epoch input table; the posterior of the file is the plain mean of the member posteriors, and the stage of an epoch is the class with the largest mean posterior.',
  epoch_seconds: 30,
  classes: cfg.classes,
  inputs: { names, block_prefixes: prefixes },
  prepare:
    'a value that is not measured enters as 0; every value is cut to [-8, 8]; then miss = the share of the epoch’s inputs that are not measured; then one flag per block, 1 if any input of the block is measured anywhere in the night',
  decode: 'mean-argmax',
  needs_whole_night: true,
  arch,
  storage,
  storage_note:
    storage === 'f16'
      ? 'each weight is rounded to IEEE 754 half precision, little-endian, base64; the release files hold 32-bit floats'
      : 'each weight is the 32-bit float of the release file, little-endian, base64',
  source: {
    project: 'Klimbat',
    release,
    member,
    manifest_format: manifest.format,
    config_sha256: cfgRow.sha256,
    licence: 'CC-BY-4.0',
    fit_corpora: cfg.fit_corpora,
    class_weight: cfg.class_weight
  },
  members
};
const text = JSON.stringify(model) + '\n';
writeFileSync(outPath, text);
console.log(
  `✓ ${members.length} member(s), ${stored} numbers, storage ${storage}, ${Buffer.byteLength(text)} bytes` +
    (storage === 'f16' ? `, largest rounding step ${worstStep.toExponential(3)}` : '') +
    ` · sha256 ${sha256(Buffer.from(text)).slice(0, 16)}`
);
