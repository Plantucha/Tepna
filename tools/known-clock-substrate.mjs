/*
 * tools/known-clock-substrate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * BUILD THE SUBSTRATE OF THE KNOWN-CLOCK PAPER FROM A CAPTURES TREE.
 *
 * `experiments/known-clock/results-2026-08-14.json` names its substrate as a directory under `/tmp`.
 * A reboot removes that directory, and nothing in the tree said how to build it. The record does
 * name each arrival sidecar that it read. This tool reads those names, finds each file in a
 * captures tree, and links it into a new directory under the name of its night folder.
 *
 * WHAT IT GUARANTEES. The built directory holds each file that the record names, and no other
 * file. It refuses when a name is absent from the tree, and when two files in the tree carry one
 * name with different sizes. A partial substrate is not a substrate, so a refusal builds nothing.
 *
 * WHAT IT DOES NOT GUARANTEE. It does not compare bytes with the run of 2026-08-14, because the
 * record keeps no hash of its inputs. The check for that is the producer: run
 * `tools/known-clock-recovery.mjs` on the built directory and compare its output with the record.
 *
 * It prints counts only. It prints no file name and no night.
 *
 * Usage
 *   node tools/known-clock-substrate.mjs --from <captures-dir> --to <new-dir> [--record <results.json>]
 *   node tools/known-clock-substrate.mjs --from <captures-dir> --dry-run      find the files, link nothing
 *   node tools/known-clock-substrate.mjs --selftest                           planted trees in a temp dir
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_RECORD = 'experiments/known-clock/results-2026-08-14.json';
/** A captures tree is `<root>/<night>/<file>`. One level more covers a tree with a device folder. */
const MAX_DEPTH = 3;

/**
 * @param {any} record the parsed results file
 * @returns {string[]} the distinct file names, sorted
 */
export function wantedNames(record) {
  const rows = record && Array.isArray(record.results) ? record.results : [];
  /** @type {Set<string>} */
  const set = new Set();
  for (const r of rows) if (r && typeof r.file === 'string' && r.file !== '' && basename(r.file) === r.file) set.add(r.file);
  return [...set].sort();
}

/**
 * @param {string} root
 * @param {Set<string>} want
 * @returns {Map<string, { path: string, size: number }[]>}
 */
export function find(root, want) {
  /** @type {Map<string, { path: string, size: number }[]>} */
  const found = new Map();
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH) walk(p, depth + 1);
      } else if (want.has(e.name)) {
        const list = found.get(e.name) ?? [];
        list.push({ path: p, size: statSync(p).size });
        found.set(e.name, list);
      }
    }
  };
  walk(root, 0);
  return found;
}

/**
 * @param {string[]} names
 * @param {Map<string, { path: string, size: number }[]>} found
 * @returns {{ ok: boolean, reason: string, absent: number, conflicting: number, picks: { name: string, path: string }[] }}
 */
export function plan(names, found) {
  if (names.length === 0) return { ok: false, reason: 'the record names no file', absent: 0, conflicting: 0, picks: [] };
  let absent = 0;
  let conflicting = 0;
  const picks = [];
  for (const n of names) {
    const hits = found.get(n);
    if (!hits || hits.length === 0) {
      absent += 1;
      continue;
    }
    /* The same night can sit in the tree twice, as a copy. Copies of one size are one file. */
    if (new Set(hits.map((h) => h.size)).size > 1) {
      conflicting += 1;
      continue;
    }
    picks.push({ name: n, path: hits[0].path });
  }
  if (absent || conflicting) {
    return { ok: false, reason: `${absent} of ${names.length} files are absent from the tree, and ${conflicting} have copies of different sizes`, absent, conflicting, picks: [] };
  }
  return { ok: true, reason: '', absent, conflicting, picks };
}

/**
 * @param {{ name: string, path: string }[]} picks
 * @param {string} to a directory that does not exist yet
 * @returns {{ files: number, folders: number }}
 */
export function link(picks, to) {
  mkdirSync(to, { recursive: true });
  /** @type {Set<string>} */
  const folders = new Set();
  for (const p of picks) {
    const folder = basename(dirname(p.path));
    folders.add(folder);
    mkdirSync(join(to, folder), { recursive: true });
    symlinkSync(resolve(p.path), join(to, folder, p.name));
  }
  return { files: picks.length, folders: folders.size };
}

function selftest() {
  let pass = 0;
  const fails = [];
  /** @param {string} label @param {unknown} got @param {unknown} want */
  const eq = (label, got, want) => {
    if (JSON.stringify(got) === JSON.stringify(want)) pass += 1;
    else fails.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  const tmp = mkdtempSync(join(tmpdir(), 'kcs-selftest-'));
  try {
    const src = join(tmp, 'src');
    /** @param {string} rel @param {string} body */
    const put = (rel, body) => {
      mkdirSync(dirname(join(src, rel)), { recursive: true });
      writeFileSync(join(src, rel), body);
    };
    put('n1/a_PMDARRIVAL.csv', 'aaaa');
    put('n1/other_PMDARRIVAL.csv', 'zz');
    put('n2/b_PMDARRIVAL.csv', 'bb');
    put('copy/n2/b_PMDARRIVAL.csv', 'bb');
    const record = { results: [{ file: 'a_PMDARRIVAL.csv' }, { file: 'a_PMDARRIVAL.csv' }, { file: 'b_PMDARRIVAL.csv' }, { file: '../x' }, { file: 7 }] };
    const names = wantedNames(record);
    eq('two streams of one file are one name, and a path is not a name', names, ['a_PMDARRIVAL.csv', 'b_PMDARRIVAL.csv']);
    const good = plan(names, find(src, new Set(names)));
    eq('copies of one size are one file', [good.ok, good.picks.length], [true, 2]);
    const made = link(good.picks, join(tmp, 'out'));
    eq('each file is linked under its night folder', made, { files: 2, folders: 2 });
    eq('the link reads the bytes of the source', readFileSync(join(tmp, 'out', 'n1', 'a_PMDARRIVAL.csv'), 'utf8'), 'aaaa');
    eq('a file that the record does not name stays out', existsSync(join(tmp, 'out', 'n1', 'other_PMDARRIVAL.csv')), false);
    const miss = plan([...names, 'c_PMDARRIVAL.csv'], find(src, new Set([...names, 'c_PMDARRIVAL.csv'])));
    eq('an absent file refuses and picks nothing', [miss.ok, miss.absent, miss.picks.length], [false, 1, 0]);
    put('copy2/n1/a_PMDARRIVAL.csv', 'aaaaXX');
    const clash = plan(names, find(src, new Set(names)));
    eq('copies of different sizes refuse', [clash.ok, clash.conflicting], [false, 1]);
    eq('an empty record refuses', plan([], new Map()).ok, false);
    eq('a record with no results names nothing', wantedNames({}), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  for (const f of fails) console.log(`  differs: ${f}`);
  console.log(`known-clock-substrate selftest: ${pass} passed, ${fails.length} failed`);
  return fails.length === 0;
}

function main() {
  const argv = process.argv.slice(2);
  const valued = new Set(['--from', '--to', '--record']);
  const flags = new Set(['--dry-run', '--selftest']);
  /** @type {Record<string, string>} */
  const opt = {};
  /** @type {Set<string>} */
  const on = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (valued.has(a) && i + 1 < argv.length) {
      opt[a] = argv[i + 1];
      i += 1;
    } else if (flags.has(a)) on.add(a);
    else {
      console.error(`known-clock-substrate: cannot read the argument ${a}. Usage: --from <captures-dir> --to <new-dir> [--record <results.json>] | --from <captures-dir> --dry-run | --selftest`);
      process.exit(2);
    }
  }
  if (on.has('--selftest')) process.exit(selftest() ? 0 : 1);
  const dry = on.has('--dry-run');
  if (!opt['--from'] || (!dry && !opt['--to']) || (dry && opt['--to'])) {
    console.error('known-clock-substrate: give --from <captures-dir> and one of --to <new-dir> or --dry-run.');
    process.exit(2);
  }
  const recordPath = opt['--record'] ? resolve(opt['--record']) : join(ROOT, DEFAULT_RECORD);
  const names = wantedNames(JSON.parse(readFileSync(recordPath, 'utf8')));
  const from = resolve(opt['--from']);
  if (!existsSync(from) || !statSync(from).isDirectory()) {
    console.error('known-clock-substrate: the --from directory is absent. Nothing was read.');
    process.exit(2);
  }
  const p = plan(names, find(from, new Set(names)));
  if (!p.ok) {
    console.error(`known-clock-substrate: REFUSED. ${p.reason}. Nothing was built.`);
    process.exit(1);
  }
  if (dry) {
    console.log(`known-clock-substrate: the tree holds all ${names.length} files that the record names. Dry run: nothing was built.`);
    return;
  }
  const to = resolve(opt['--to']);
  if (existsSync(to)) {
    console.error('known-clock-substrate: the --to directory exists. Give a new directory, so that the result holds only the files of the record.');
    process.exit(2);
  }
  const made = link(p.picks, to);
  console.log(`known-clock-substrate: linked ${made.files} files of ${names.length} in ${made.folders} night folders.`);
}

if (isCliEntry(import.meta.url)) main();
