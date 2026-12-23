#!/usr/bin/env node
/*
 * tools/trio-dir.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * ONE ANSWER TO "WHERE ARE THE TRIO FOLDS" (TRIO-OUT-OF-GIT §9, option C).
 *
 * The folds are tracked at `uploads/trio` today and move to the NAS. Each study tool spelled that
 * folder itself, so a move needed one edit in each of them. They now ask `trioFoldDir`.
 *
 * ORDER.
 *   1. `TEPNA_TRIO_DIR`, when it is set: a folder that holds the night folders, such as one snapshot
 *      of `tools/trio-to-nas.mjs`. It must be an absolute path. A relative one would name a different
 *      folder for each place a person starts the tool from. The tool then prints one line and ends
 *      with exit 2. A tool names its own folder argument in `flag`, and a run that gives that
 *      argument does not depend on the variable, so a wrong value does not stop it.
 *   2. The `fallback` of the caller, for a tool that already has its own root rule.
 *   3. The folds of this checkout, `<repo>/uploads/trio`.
 *
 * The answer is always a path, and it can be absent. The caller owes the refusal for an absent folder:
 * this module never reads the folder and never takes a second place when the named one is empty.
 * The folder argument of a tool (`--dir`, `--trio` or `--root`) wins. A tool that another module
 * imports asks only when it is the program that runs, so an import never ends the importer.
 *
 * THIS MODULE IMPORTS NO WRITER AND STARTS NO PROCESS, and that must stay so. A test starts each study
 * tool that can neither write nor start a process, and it reads the imports to decide. One such import
 * here removes each caller from that test. So a tool that wants the corpus search passes its answer as
 * the `fallback`.
 *
 * NOT FOR A GATE OVER THE TRACKED FOLDS (`trio-cache-audit`, `fold-generation`, `trio-eligible-nights`)
 * AND NOT FOR THE WRITER (`trio-batch`). Those judge or change the copy of one checkout, and a variable
 * in the shell must not send them to another copy.
 *
 *   node tools/trio-dir.mjs              print the folder
 *   node tools/trio-dir.mjs --selftest
 */
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

export const TRIO_ENV = 'TEPNA_TRIO_DIR';
export const TRIO_REL = 'uploads/trio';

function refuseAndExit(message) {
  console.error(`refused: ${message}`);
  process.exit(2);
}

/** The folder that holds the night folders of the trio folds. Always a path; it can be absent. */
export function trioFoldDir(repo, { env = process.env, fallback = null, flag = null, argv = process.argv, refuse = refuseAndExit } = {}) {
  const local = fallback ?? join(repo, TRIO_REL);
  const named = env[TRIO_ENV];
  if (!named) return local;
  if (isAbsolute(named)) return resolve(named);
  // The run gives its own folder, so the caller drops this answer.
  if (flag && argv[argv.indexOf(flag) + 1] && argv.includes(flag)) return local;
  return refuse(`${TRIO_ENV} must be an absolute path, and it is "${named}"`);
}

/** The name of a fold folder for a verdict or a report: no part of a private path goes out. */
export function trioFoldLabel(dir) {
  const parts = resolve(dir).split(sep);
  return parts.slice(-2).join('/') === TRIO_REL ? TRIO_REL : `${TRIO_ENV}/${parts.at(-1)}`;
}

function selftest() {
  let fail = 0;
  let n = 0;
  const eq = (label, got, want) => {
    n++;
    if (got === want) console.log(`  ✓ ${label}`);
    else {
      fail++;
      console.log(`  ✕ ${label}\n      got  ${got}\n      want ${want}`);
    }
  };
  const repo = '/made-up/repo';
  const local = '/made-up/repo/uploads/trio';
  const nas = '/made-up/nas/abc';
  eq('no variable: the folds of the checkout', trioFoldDir(repo, { env: {} }), local);
  eq('an empty variable is no variable', trioFoldDir(repo, { env: { [TRIO_ENV]: '' } }), local);
  eq('the variable wins, and a named folder that is absent is still the answer', trioFoldDir(repo, { env: { [TRIO_ENV]: nas } }), nas);
  eq('a trailing slash gives the same path', trioFoldDir(repo, { env: { [TRIO_ENV]: `${nas}/` } }), nas);
  eq('the fallback of the caller comes before the checkout', trioFoldDir(repo, { env: {}, fallback: '/x/trio' }), '/x/trio');
  eq('the variable comes before the fallback', trioFoldDir(repo, { env: { [TRIO_ENV]: nas }, fallback: '/x/trio' }), nas);
  const bad = { [TRIO_ENV]: 'rel/trio' };
  const said = [];
  const refuse = (m) => said.push(m);
  trioFoldDir(repo, { env: bad, refuse });
  trioFoldDir(repo, { env: bad, refuse, flag: '--dir', argv: ['node', 'tool'] });
  trioFoldDir(repo, { env: bad, refuse, flag: '--dir', argv: ['node', 'tool', '--dir'] });
  trioFoldDir(repo, { env: bad, refuse, argv: ['node', 'tool', '--dir', '/x'] });
  eq('a relative path is refused by name', said[0], `${TRIO_ENV} must be an absolute path, and it is "rel/trio"`);
  eq('refused: no flag given, a flag with no value, and a flag that the tool did not name', said.length, 4);
  eq('a run that gives its own folder does not depend on a wrong variable', trioFoldDir(repo, { env: bad, refuse, flag: '--dir', argv: ['node', 'tool', '--dir', '/x'] }), local);
  eq('… and it asked for no refusal', said.length, 4);
  eq('the label of the folds of a checkout', trioFoldLabel(local), TRIO_REL);
  eq('the label of a snapshot names its last folder only', trioFoldLabel(nas), `${TRIO_ENV}/abc`);
  console.log(fail ? `\n${fail} of ${n} selftests failed` : `\nall ${n} selftests passed`);
  return fail === 0;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: [], boolean: ['--selftest'] }, { tool: 'tools/trio-dir.mjs' });
  if (argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  console.log(trioFoldDir(join(dirname(fileURLToPath(import.meta.url)), '..')));
}
