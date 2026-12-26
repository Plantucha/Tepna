#!/usr/bin/env node
/*
 * tools/fleet-names.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * THE ONE LIST OF FLEET NAMES (FL-1, board #12924).
 *
 * `board-note.mjs`, `compute-feeder.mjs`, `pr-walker.mjs` and `pr-caps.mjs` each kept a hand-written copy
 * of the roster, and every copy ended at `tern`. A bird the roster added was refused by `pr-open` (which
 * posts through `board-note`), left out of the merge wake, and never counted by the feeder. This module
 * holds the list once. A bird joins the fleet in this file and in the CLAUDE.md §👥.0 table, in one commit.
 *
 * ⚠️ Names stay hyphenated (`crane-sonnet`) until each bird's rename restart. A rename adds a name to
 * `SESSION_BIRDS` and a suffix to `SUFFIX_BIRDS`; it removes nothing until the old pane is gone.
 *
 * ⚠️ `RIG_BIRDS` is the set whose pane sits in the herdr of the machine the walker runs on. Finch and
 * Wren sit elsewhere, so no merge wake reaches them. Where a new bird runs is the roster's fact, not a
 * guess made here: the six birds added by FL-1 are listed as rig birds because the board names no other
 * host for them.
 */
import { isCliEntry } from './argv-guard.mjs';

/** The named birds. `board-note --as` and the compute feeder read this list. */
export const BIRDS = Object.freeze([
  'kestrel',
  'heron',
  'osprey',
  'magpie',
  'finch',
  'wren',
  'crane',
  'plover',
  'tern',
  'rook',
  'lark',
  'kite',
  'ibis',
  'swift',
  'egret',
  'petrel',
  'grebe',
  'avocet',
  'jay',
  'dipper'
]);

/** The sonnet sessions: a second session under one bird's name, told apart by branch suffix. */
export const SESSION_BIRDS = Object.freeze(['crane-sonnet', 'magpie-sonnet', 'osprey-sonnet']);

/** Every name a board note may address. */
export const NOTE_BIRDS = Object.freeze([...BIRDS, ...SESSION_BIRDS]);

/** The birds whose pane sits in this machine's herdr. */
export const OFF_RIG_BIRDS = Object.freeze(['finch', 'wren']);
export const RIG_BIRDS = Object.freeze(NOTE_BIRDS.filter((b) => !OFF_RIG_BIRDS.includes(b)));

/** The branch suffix that names a session. `rok` is measured (#7112, trailer `Fleet-Session: Rook`);
 *  `lrk`, `kit`, `ibs`, `swf` and `egr` come from the roster and have no branch on main yet.
 *  `ptr` is Petrel's suffix (Fable, launched 2026-12-05 for the KL units, board #12986).
 *  `hro`, `ptl`, `dip`, `jay` and `fnc` are measured on the 400 newest PRs of 2026-12-26 (37, 12, 14, 9
 *  and 3 branches, each with the one trailer Heron, Petrel, Dipper, Jay and Finch; board #27013).
 *  `kst` is measured on the 1000 newest PRs of 2026-12-26 (6 branches; `kes` has none there; board #27572).
 *  A BIRD MAY OWN TWO SUFFIXES (`kes` and `kst`, `hrn` and `hro`, `ptr` and `ptl`), so a count of open PRs goes by BIRD:
 *  `suffixesOf` gives every suffix of one bird. A junior session keeps one suffix. */
export const SUFFIX_BIRDS = Object.freeze({
  kes: 'kestrel',
  hrn: 'heron',
  osp: 'osprey',
  osn: 'osprey-sonnet',
  mgp: 'magpie',
  mgs: 'magpie-sonnet',
  crn: 'crane',
  cr1: 'crane-sonnet',
  plv: 'plover',
  trn: 'tern',
  wrn: 'wren',
  rok: 'rook',
  lrk: 'lark',
  kit: 'kite',
  ibs: 'ibis',
  swf: 'swift',
  egr: 'egret',
  ptr: 'petrel',
  grb: 'grebe',
  avc: 'avocet',
  hro: 'heron',
  ptl: 'petrel',
  dip: 'dipper',
  jay: 'jay',
  fnc: 'finch',
  kst: 'kestrel'
});

/** The bird of one branch suffix, or `null` when the roster does not hold it. Never a guess. */
export function birdOfSuffix(suffix) {
  const s = String(suffix ?? '');
  return Object.hasOwn(SUFFIX_BIRDS, s) ? SUFFIX_BIRDS[s] : null;
}

/** Every suffix of one bird, in roster order. An unknown bird has none. */
export function suffixesOf(bird) {
  return Object.keys(SUFFIX_BIRDS).filter((s) => SUFFIX_BIRDS[s] === bird);
}

/** The junior suffixes: one open PR each, drafts included. A bird joins here in the commit that names it. */
export const JUNIOR_SUFFIXES = Object.freeze(['mgs', 'cr1', 'osn', 'swf', 'egr']);

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (why, cond) => {
    ran += 1;
    if (!cond) fail.push(why);
  };
  const dup = (a) => new Set(a).size !== a.length;
  ok('no bird is listed twice', !dup(BIRDS) && !dup(SESSION_BIRDS));
  ok(
    'the six new birds are on the list',
    ['rook', 'lark', 'kite', 'ibis', 'swift', 'egret'].every((b) => BIRDS.includes(b))
  );
  ok('every note name is a bird or a session', NOTE_BIRDS.length === BIRDS.length + SESSION_BIRDS.length);
  ok(
    'every rig bird is a note bird',
    RIG_BIRDS.every((b) => NOTE_BIRDS.includes(b))
  );
  ok('finch and wren are off the rig', !RIG_BIRDS.includes('finch') && !RIG_BIRDS.includes('wren'));
  ok(
    'every suffix maps to a note bird',
    Object.values(SUFFIX_BIRDS).every((b) => NOTE_BIRDS.includes(b))
  );
  /* It read "no bird owns two suffixes" until 2026-12-26. Heron and Petrel each have two on merged PRs,
     so the rule that stays is the one the junior cap needs: one suffix for each junior session. */
  ok(
    'a junior session owns one suffix',
    JUNIOR_SUFFIXES.every((s) => suffixesOf(SUFFIX_BIRDS[s]).length === 1)
  );
  ok('kestrel, heron and petrel own two suffixes each', suffixesOf('kestrel').join() === 'kes,kst' && suffixesOf('heron').join() === 'hrn,hro' && suffixesOf('petrel').join() === 'ptr,ptl');
  ok(
    'the five measured suffixes of 2026-12-26 name their birds',
    birdOfSuffix('hro') === 'heron' && birdOfSuffix('ptl') === 'petrel' && birdOfSuffix('dip') === 'dipper' && birdOfSuffix('jay') === 'jay' && birdOfSuffix('fnc') === 'finch'
  );
  ok(
    'none of the five is junior',
    ['hro', 'ptl', 'dip', 'jay', 'fnc'].every((s) => !JUNIOR_SUFFIXES.includes(s))
  );
  ok(
    'an unknown suffix, no suffix and a property name of Object give null',
    birdOfSuffix('zzz') === null && birdOfSuffix(null) === null && birdOfSuffix('') === null && birdOfSuffix('constructor') === null
  );
  ok('an unknown bird has no suffix', suffixesOf('nobody').length === 0);
  ok(
    'every suffix is three lower-case characters',
    Object.keys(SUFFIX_BIRDS).every((s) => /^[a-z0-9]{3}$/.test(s))
  );
  ok(
    'every junior suffix is a known suffix',
    JUNIOR_SUFFIXES.every((s) => Object.hasOwn(SUFFIX_BIRDS, s))
  );
  ok(
    'swift and egret are junior',
    ['swf', 'egr'].every((s) => JUNIOR_SUFFIXES.includes(s))
  );
  ok(
    'no named adult bird is junior',
    ['kes', 'kst', 'hrn', 'osp', 'mgp', 'crn', 'plv', 'trn', 'wrn', 'rok'].every((s) => !JUNIOR_SUFFIXES.includes(s))
  );
  ok('petrel is an adult bird with suffix ptr', BIRDS.includes('petrel') && SUFFIX_BIRDS.ptr === 'petrel' && !JUNIOR_SUFFIXES.includes('ptr'));
  /* Board #19543 item 7: `pr-open --as grebe` was refused, and `avocet`, `jay` and `dipper` were absent
     also. `grb` and `avc` are measured on the 120 newest PRs of 2026-12-22 (1 and 2 branches, with the
     trailers Grebe and Avocet). Jay and Dipper have no branch on origin, so they get no suffix here. */
  ok(
    'the four research birds of 2026-12-22 are on the list',
    ['grebe', 'avocet', 'jay', 'dipper'].every((b) => BIRDS.includes(b) && RIG_BIRDS.includes(b))
  );
  ok('grebe and avocet have their measured suffixes', SUFFIX_BIRDS.grb === 'grebe' && SUFFIX_BIRDS.avc === 'avocet' && !JUNIOR_SUFFIXES.includes('grb') && !JUNIOR_SUFFIXES.includes('avc'));
  ok('the lists refuse a write', [BIRDS, SESSION_BIRDS, NOTE_BIRDS, RIG_BIRDS, SUFFIX_BIRDS, JUNIOR_SUFFIXES].every(Object.isFrozen));
  return { ok: fail.length === 0, fail, line: fail.length ? `${fail.length} of ${ran} selftests failed` : `all ${ran} selftests passed` };
}

if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--selftest')) {
    const r = selftest();
    console.log(r.line);
    for (const f of r.fail) console.log(`  ✕ ${f}`);
    process.exit(r.ok ? 0 : 1);
  }
  console.log(`birds ${BIRDS.join(', ')}\nsessions ${SESSION_BIRDS.join(', ')}\njunior suffixes ${JUNIOR_SUFFIXES.join(', ')}`);
}
