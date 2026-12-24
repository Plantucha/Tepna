// Tepna — tests/verdict-parity-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* One list of made-up `tepna.verdict/1` objects holds the two validators to the same answer.

   `verdict.js` got four rules on 2026-12-23 that `capture-host/verdict.py` did not have, and no test
   could see it: each validator had its own cases (board #20915, #20933). The list is
   `capture-host/tests/vectors/verdict-cases.json`. This file reads it for `verdict.js`, and
   `capture-host/tests/test_verdict_parity.py` reads it for `verdict.py`.

   Each case states `ok`, the one answer for the two validators. The list has no form for a case
   where the two differ (Tern, board #21000): such a case is a defect in one validator. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
const LIST = 'capture-host/tests/vectors/verdict-cases.json';
const doc = JSON.parse(readFileSync(join(ROOT, LIST), 'utf8'));

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};

/** The object of one case: its base, then each `set`, then each `drop`. */
export function build(c, bases) {
  if (Object.hasOwn(c, 'obj')) return c.obj;
  const o = structuredClone(bases[c.base]);
  const walk = (path) => {
    const keys = path.split('.');
    let at = o;
    for (const k of keys.slice(0, -1)) at = at[k];
    return [at, keys[keys.length - 1]];
  };
  for (const [path, value] of Object.entries(c.set || {})) {
    const [at, k] = walk(path);
    at[k] = value;
  }
  for (const path of c.drop || []) {
    const [at, k] = walk(path);
    delete at[k];
  }
  return o;
}

const names = doc.cases.map((c) => c.name);
ok(doc.cases.length >= 100, `the list holds ${doc.cases.length} cases, and the floor is 100`);
ok(new Set(names).size === names.length, 'each case has its own name');
const KEYS = ['name', 'base', 'set', 'drop', 'obj', 'ok'];
for (const c of doc.cases) ok(typeof c.ok === 'boolean' && Object.keys(c).every((k) => KEYS.includes(k)), `"${c.name}" states one answer, and no key outside ${KEYS.join(', ')}`);

let refused = 0;
for (const c of doc.cases) {
  ok(Object.hasOwn(c, 'obj') || Object.hasOwn(doc.bases, c.base), `"${c.name}" names a base that exists`);
  const want = c.ok;
  const got = Verdict.validate(build(c, doc.bases));
  if (!got.ok) refused++;
  ok(got.ok === want, `"${c.name}": verdict.js says ${got.ok ? 'valid' : 'refused (' + got.errors.join(' · ') + ')'}, and the list says ${want ? 'valid' : 'refused'}`);
}
/* A list where each case passes, or each case is refused, holds nothing. */
ok(refused >= 60 && doc.cases.length - refused >= 30, `verdict.js refused ${refused} of ${doc.cases.length} cases`);

if (fails.length) {
  console.error(`verdict-parity: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`verdict-parity: ✓ ${pass} assertions — verdict.js gives the listed answer for ${doc.cases.length} cases (${refused} refused)`);
