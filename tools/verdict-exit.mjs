#!/usr/bin/env node
/*
 * tools/verdict-exit.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE EXIT CODE A `tepna.verdict/1` STATUS EARNS — one map, so a decision reaches a caller that
 * reads nothing else.
 *
 * Shrike reports 401, 402, 405, 408 and 409 (2026-12-06) each found one shape in a different tool:
 * the tool computed a verdict, printed it, and exited 0. An unattended caller — `run-check.mjs`, a CI
 * step, a systemd unit — reads the CODE alone, so a FAIL nobody watched passed.
 *
 * THE AUDIT ALSO FOUND WHY. Every one of those tools hand-rolled its own ternary, and the tree holds
 * at least four maps that disagree:
 *
 *     tools/archive-manifest.mjs:917              PASS ? 0 : NOT_RUN ? 2 : 1
 *     tools/measurement-emitter-perf-oxydex.mjs:441   FAIL ? 1 : NOT_RUN ? 2 : 0
 *     tools/flag-exit-drive.mjs:577               PASS ? 0 : UNKNOWN ? 2 : 1
 *     tools/board-share.mjs:409                   FAIL ? 1 : 0
 *
 * The first three answer SHORTFALL differently, and only one of the four detects a status it cannot
 * read. An author who copies the nearest neighbour inherits whichever answer that neighbour picked.
 *
 * ⚠ NOT_RUN IS TWO FACTS, AND THE STATUS ALONE CANNOT SEPARATE THEM. Report 405 asks for 2 over an
 * absent corpus root, because a run that scored nothing is not a successful run. Report 409 asks for
 * 0 over a census whose root held no eligible night, because an empty set is not a refusal. Both are
 * right, so the CALLER states which fact it holds. `tools/absence-regression.mjs:662` split the
 * question that way first, and this module keeps its argument.
 *
 * SHORTFALL KEEPS 0 BY MEASUREMENT, not by taste: `tools/secret-scan.mjs` publishes SHORTFALL with
 * exit 0 as its documented pass, because an un-configured private-term list under-populates one rule
 * and fails none. UNDERPOWERED keeps 0 for the same reason, and report 408 names it the expected
 * state of the solid stratum.
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/**
 * The seven statuses of `verdict.js`, held here so an UNREADABLE status is detected rather than
 * defaulted. A selftest leg asserts this list equals `verdict.js`'s own, so the duplicate cannot
 * drift; the copy keeps this module PURE, with no filesystem read and no `ROOT`.
 */
export const STATUSES = Object.freeze(['PASS', 'FAIL', 'SHORTFALL', 'UNDERPOWERED', 'NOT_RUN', 'NOT_APPLICABLE', 'UNKNOWN']);

/**
 * PURE. The process exit code a verdict status earns.
 *
 * 1 means it looked and a rule failed. 2 means it could not look, or could not decide, or carries a
 * status this contract does not name. 0 means it looked and no rule failed.
 *
 * THREE STATUSES MEAN DIFFERENT THINGS IN DIFFERENT TOOLS, so a caller DECLARES them rather than
 * inheriting a default it never read:
 *
 *   · NOT_RUN — `couldNotLook` separates a refusal from an empty eligible set. Report 405 wants 2
 *     over an absent corpus root; report 409 wants 0 over a tree holding no qualifying night.
 *   · SHORTFALL — `tools/secret-scan.mjs` publishes it as a documented pass, while
 *     `tools/fold-generation.mjs` publishes it when live records stop re-resolving. The first keeps
 *     0; the second names it in `failOn`.
 *   · UNKNOWN — it reads as 2 by default, because a run that decided nothing never passes. A tool
 *     whose own pre-stated criterion makes UNKNOWN an expected MEASUREMENT state names it in
 *     `tolerate`, with the reason in that tool's header.
 *
 * WHAT NO CALLER MAY MOVE: FAIL always earns 1, and a status outside `STATUSES` always earns 2.
 * Those two are the whole point, and `tolerate` cannot reach either.
 *
 * @param {string} status one of `STATUSES`; anything else earns 2
 * @param {{couldNotLook?: boolean, failOn?: string[], tolerate?: string[]}} [opts]
 * @returns {0|1|2}
 */
export function exitFor(status, { couldNotLook = false, failOn = [], tolerate = [] } = {}) {
  /* FAIL OUTRANKS EVERY OPTION, so a real violation is never reported as unexaminable or spared. */
  if (status === 'FAIL') return 1;
  if (!STATUSES.includes(status)) return 2;
  /* A STATUS IN BOTH LISTS IS AN UNDECIDABLE CONFIGURATION, and this refuses rather than picking a
     winner (§∅). A caller that reads both ways about one status has a bug in its declaration, and a
     silent choice here would hide it behind whichever branch ran first. */
  const spared = tolerate.filter((t) => t !== 'FAIL');
  const raised = failOn.filter((f) => f !== 'FAIL');
  const both = raised.filter((f) => spared.includes(f));
  if (both.length) throw new TypeError(`verdict-exit: ${both.join(', ')} named in both failOn and tolerate — one declaration, not two`);
  if (raised.includes(status)) return 1;
  if (spared.includes(status)) return 0;
  if (status === 'UNKNOWN') return 2;
  if (status === 'NOT_RUN') return couldNotLook ? 2 : 0;
  return 0;
}

/**
 * PURE. The code a whole run earns when it published more than one verdict, as
 * `tools/tch-reference-record.mjs` does. The WORST code wins, so one FAIL among four PASSes is
 * visible. An empty list could not look, so it earns 2 rather than a pass over nothing.
 *
 * @param {Array<{status: string}>} verdicts
 * @param {{couldNotLook?: boolean, failOn?: string[], tolerate?: string[]}} [opts]
 * @returns {0|1|2}
 */
export function exitForAll(verdicts, opts = {}) {
  if (!Array.isArray(verdicts) || verdicts.length === 0) return 2;
  const codes = verdicts.map((v) => exitFor(v && v.status, opts));
  if (codes.includes(1)) return 1;
  if (codes.includes(2)) return 2;
  return 0;
}

function selftest() {
  let n = 0;
  const fail = [];
  const ok = (why, cond) => {
    n++;
    if (!cond) fail.push(why);
  };

  ok('FAIL exits 1 — it looked and a rule failed', exitFor('FAIL') === 1);
  ok('FAIL outranks the refusal flag', exitFor('FAIL', { couldNotLook: true }) === 1);
  ok('UNKNOWN exits 2 — it could not decide, so it never reads as a pass', exitFor('UNKNOWN') === 2);
  ok('NOT_RUN over a refusal exits 2 (report 405)', exitFor('NOT_RUN', { couldNotLook: true }) === 2);
  ok('NOT_RUN over an empty set keeps 0 (report 409)', exitFor('NOT_RUN') === 0);
  ok('PASS exits 0', exitFor('PASS') === 0);
  ok('SHORTFALL keeps 0 — one rule under-populated, none failed', exitFor('SHORTFALL') === 0);
  ok('UNDERPOWERED keeps 0 — the expected state of a thin stratum', exitFor('UNDERPOWERED') === 0);
  ok('NOT_APPLICABLE keeps 0 — it looked and the rule does not bind', exitFor('NOT_APPLICABLE') === 0);
  ok('an eighth status exits 2, never 0 — an unreadable verdict is not a pass', exitFor('GREEN') === 2);
  ok('a null status exits 2', exitFor(null) === 2);
  ok('a lower-case variant exits 2 — the enum is case-exact', exitFor('pass') === 2);
  ok('the refusal flag never moves a PASS', exitFor('PASS', { couldNotLook: true }) === 0);

  ok('one FAIL among passes decides the run', exitForAll([{ status: 'PASS' }, { status: 'FAIL' }, { status: 'PASS' }]) === 1);
  ok('one UNKNOWN among passes exits 2', exitForAll([{ status: 'PASS' }, { status: 'UNKNOWN' }]) === 2);
  ok('FAIL outranks UNKNOWN across a list', exitForAll([{ status: 'UNKNOWN' }, { status: 'FAIL' }]) === 1);
  ok('every verdict passing exits 0', exitForAll([{ status: 'PASS' }, { status: 'UNDERPOWERED' }]) === 0);
  ok('an empty list exits 2 — a run that published nothing could not look', exitForAll([]) === 2);
  ok('a non-array exits 2', exitForAll(null) === 2);

  ok('a pre-stated tolerance spares UNKNOWN (report 408 bias-stratum)', exitFor('UNKNOWN', { tolerate: ['UNKNOWN'] }) === 0);
  ok('a declared escalation raises SHORTFALL (report 401 recover)', exitFor('SHORTFALL', { failOn: ['SHORTFALL'] }) === 1);
  ok('a tolerance never spares FAIL', exitFor('FAIL', { tolerate: ['FAIL', 'UNKNOWN'] }) === 1);
  ok('an unreadable status cannot be tolerated into a pass', exitFor('GREEN', { tolerate: ['GREEN'] }) === 2);
  ok('a tolerance spares only what it names', exitFor('NOT_RUN', { tolerate: ['UNKNOWN'], couldNotLook: true }) === 2);
  ok(
    'naming one status both ways THROWS, never picks a winner',
    (() => {
      try {
        exitFor('UNKNOWN', { failOn: ['UNKNOWN'], tolerate: ['UNKNOWN'] });
        return false;
      } catch (e) {
        return e instanceof TypeError && /one declaration/.test(e.message);
      }
    })()
  );
  ok('CONTROL: a FAIL named both ways still exits 1 and throws nothing', exitFor('FAIL', { failOn: ['FAIL'], tolerate: ['FAIL'] }) === 1);
  ok('a list tolerance spares its status across the run', exitForAll([{ status: 'PASS' }, { status: 'UNKNOWN' }], { tolerate: ['UNKNOWN'] }) === 0);
  ok('a list escalation raises its status across the run', exitForAll([{ status: 'PASS' }, { status: 'SHORTFALL' }], { failOn: ['SHORTFALL'] }) === 1);

  /* THE DUPLICATE LIST CANNOT DRIFT. `verdict.js` is the contract and this module holds a copy, so
     the copy is asserted against it rather than trusted. `verdict.js` is a CJS browser module, which
     an ESM import cannot read, so the leg loads it through `createRequire`. A failure here means the
     contract gained a status this module answers 2 for. */
  const API = createRequire(import.meta.url)(join(dirname(fileURLToPath(import.meta.url)), '..', 'verdict.js'));
  ok('the status list equals `verdict.js`, so an eighth status cannot land in one file alone', API.STATUSES.slice().sort().join('|') === STATUSES.slice().sort().join('|'));
  ok('CONTROL: the parity leg read a real list, never an absent one', Array.isArray(API.STATUSES) && API.STATUSES.length === 7);

  return { n, fail, line: `selftest: ${n} assertions passed` };
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest'], string: [], positional: false }, { tool: 'verdict-exit' });
  if (argv.includes('--selftest')) {
    const r = selftest();
    process.stdout.write(`${r.line}\n`);
    for (const f of r.fail) process.stdout.write(`  \u2715 ${f}\n`);
    process.exit(r.fail.length === 0 ? 0 : 1);
  }
  process.stdout.write('tools/verdict-exit.mjs — a pure helper for other tools. Run with --selftest.\n');
}
