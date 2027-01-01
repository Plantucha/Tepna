// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Helpers of the input makers. Each input is made up: a formula with a fixed seed and a fixed date, or an example export of a made-up night.
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { node } from '../guard.mjs';
const HERE = import.meta.dirname;
export const REPO = path.resolve(HERE, '../../..');
export const rand = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
/** The bytes of one example export of a made-up night. The bytes stay as they are, so an input does not move when an app moves. */
export const exampleBytes = (name) => gunzipSync(fs.readFileSync(path.join(HERE, 'exports', name + '.json.gz')));
export const example = (name) => JSON.parse(exampleBytes(name));
/** Runs one maker of the repository into a new folder below `work` and gives a reader for its files. */
export function repoMaker(work, tool) {
  const dir = fs.mkdtempSync(path.join(work, 'maker-'));
  node([path.join(REPO, 'tools', tool), dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  return (name) => fs.readFileSync(path.join(dir, name));
}
/** Moves each absolute time of an export by one step, so that recording.startEpochMs is `at`. */
export function onNight(v, at) {
  const t0 = v.recording?.startEpochMs;
  if (!Number.isFinite(t0)) throw Error('the example export names no start');
  const mv = (x) =>
    Array.isArray(x)
      ? x.map(mv)
      : x && typeof x === 'object'
        ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, mv(y)]))
        : Number.isFinite(x) && Math.abs(x - t0) < 2 * 864e5
          ? x + at - t0
          : x;
  return mv(v);
}
