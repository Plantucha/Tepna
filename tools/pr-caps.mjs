#!/usr/bin/env node
/*
 * tools/pr-caps.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE OPEN-PR CAP, IN ONE PLACE — every reader imports the number from here.
 *
 * The cap moved three times in four weeks, and on 2026-12-03 three artefacts disagreed at once:
 * `tools/pr-open.mjs` refused a second PR citing CLAUDE.md §5, `land-through-the-queue` stated two,
 * and Kestrel's decision #11342 stated five. The measurement is board #11967, and the ruling that
 * answered it is board #11972. A number written in three places drifts in two of them, so it is
 * written here once and `tools/docs-constants.mjs` holds the skill text to it.
 *
 * DRAFTS COUNT. A draft skips the heavy CI legs since #6637, so it costs little; it still holds a
 * slot, and the walker readies it without asking. Counting only the ready PRs would let one bird
 * hold every slot of the fleet WIP cap the moment its drafts turn green.
 *
 * A JUNIOR BIRD STAYS AT ONE (#11342 item 2, and #11344 for osprey-fable). The branch suffix is the
 * only self-applied evidence of which bird did a piece of work, so the suffix is what this file
 * keys on — never a PR author, which is one GitHub login for the whole fleet.
 *
 * AN UNKNOWN SUFFIX DOES NOT REACH THIS FILE FROM `tools/pr-open.mjs` (board #27013, 2026-12-26). That
 * tool refuses a branch whose suffix `SUFFIX_BIRDS` does not hold, with exit 2, before it counts. Until
 * then an unknown suffix got the adult cap here, and the count went by the last word of the branch:
 * `claude/thing-fix` counted the `-fix` branches of other birds. `capForSuffix` still answers the adult
 * cap for an unknown suffix, so a reader other than `pr-open` is not capped at one by a typed error.
 *
 * NOT HERE: the fleet WIP cap of 8 non-draft PRs (CLAUDE.md §5). That one guards the CI jobs and the
 * walker owns it, so it lives with the walker.
 *
 *   node tools/pr-caps.mjs            # print the caps
 *   node tools/pr-caps.mjs --selftest # the table and its edges
 */
import { isCliEntry } from './argv-guard.mjs';
import { JUNIOR_SUFFIXES } from './fleet-names.mjs';

/** Open PRs an adult bird may hold at once, drafts included (board #11342, #11972). */
export const ADULT_CAP = 5;

/** Open PRs a junior bird may hold at once, drafts included (board #11342 item 2, #11344). */
export const JUNIOR_CAP = 1;

/**
 * The junior branch suffixes: magpie-sonnet, crane-sonnet and osprey-fable. Lower-case, no dash.
 * A bird joins this list in the commit that gives it a suffix, never by a reader's guess.
 */
export { JUNIOR_SUFFIXES };

/**
 * The cap for one branch suffix. An absent or unknown suffix reads as an adult bird (see the banner).
 *
 * @param {string|null} suffix  the value `branchSuffix()` returned, e.g. `hrn`
 * @returns {number} open PRs that bird may hold, drafts included
 */
export function capForSuffix(suffix) {
  const s = String(suffix ?? '')
    .trim()
    .toLowerCase();
  return JUNIOR_SUFFIXES.includes(s) ? JUNIOR_CAP : ADULT_CAP;
}

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (why, cond) => {
    ran += 1;
    if (!cond) fail.push(why);
  };
  ok('an adult suffix gets the adult cap', capForSuffix('hrn') === ADULT_CAP);
  ok(
    'every junior suffix gets the junior cap',
    JUNIOR_SUFFIXES.every((s) => capForSuffix(s) === JUNIOR_CAP)
  );
  ok('the suffix reads case-insensitively', capForSuffix('MGS') === JUNIOR_CAP);
  ok('a padded suffix still reads', capForSuffix(' cr1 ') === JUNIOR_CAP);
  ok('an unknown suffix reads as an adult bird', capForSuffix('zzz') === ADULT_CAP);
  ok('null reads as an adult bird, and never as 0', capForSuffix(null) === ADULT_CAP);
  ok('an empty suffix reads as an adult bird', capForSuffix('') === ADULT_CAP);
  ok('the junior cap sits below the adult cap', JUNIOR_CAP < ADULT_CAP);
  ok('both caps are positive integers', Number.isInteger(ADULT_CAP) && Number.isInteger(JUNIOR_CAP) && JUNIOR_CAP > 0);
  ok('the junior list refuses a write', Object.isFrozen(JUNIOR_SUFFIXES));
  return { ok: fail.length === 0, fail, line: fail.length ? `${fail.length} of ${ran} selftests failed` : `all ${ran} selftests passed` };
}

if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--selftest')) {
    const r = selftest();
    console.log(r.line);
    for (const f of r.fail) console.log(`  ✕ ${f}`);
    process.exit(r.ok ? 0 : 1);
  }
  console.log(`adult ${ADULT_CAP} · junior ${JUNIOR_CAP} · junior suffixes ${JUNIOR_SUFFIXES.join(', ')}`);
}
