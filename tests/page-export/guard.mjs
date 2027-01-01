// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Loaded before each program of the test. A read below uploads/ stops the program, because that folder can hold a recorded night.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLOSED = path.resolve(import.meta.dirname, '../../uploads');
const refuse = (f) => {
  if (typeof f !== 'string' && !(f instanceof URL) && !Buffer.isBuffer(f)) return;
  const at = path.resolve(f instanceof URL ? fileURLToPath(f) : String(f));
  let real = at;
  try {
    real = fs.realpathSync.native(at);
  } catch {
    // The file is absent, so its name alone decides.
  }
  for (const x of [at, real]) if (x === CLOSED || x.startsWith(CLOSED + path.sep) || /[\\/]uploads([\\/]|$)/.test(x)) throw Error('CLOSED: this test reads no file below uploads/');
};
for (const o of [fs, fs.promises])
  for (const k of ['readFile', 'readFileSync', 'open', 'openSync', 'createReadStream', 'readdir', 'readdirSync', 'opendir', 'opendirSync', 'copyFile', 'copyFileSync', 'cp', 'cpSync']) {
    const was = o[k];
    if (typeof was !== 'function') continue;
    o[k] = (f, ...a) => {
      refuse(f);
      return was.call(o, f, ...a);
    };
  }
syncBuiltinESMExports();
/** Starts one Node program with the same guard. */
export const node = (args, o = {}) => cp.execFileSync(process.execPath, ['--import', import.meta.url, ...args], { maxBuffer: 1 << 28, ...o });
