#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * pat-seams.mjs — the clock seams that the box recorded beside an ECG and PPG pair.
 * ----------------------------------------------------------------------------
 * A clock seam is a DISCONTINUITY: a window that holds one no longer describes one continuous stretch
 * of signal, so the window refuses (owner ruling 2026-09-17). The PAT tools pair R peaks with feet
 * from beat trains, and a train carries no seam. So each tool that pairs reads the two sidecars here.
 *
 * ∅ AN ABSENT SIDECAR IS NOT A SEAM-FREE STREAM. `unknown` names each leg with no readable list, and
 * `tMs` is null when no leg was read. A reader therefore never takes silence for continuity.
 *
 * USAGE   import { pairSeams, seamTimes, seamsInside } from './pat-seams.mjs'
 *         node tools/pat-seams.mjs --selftest
 * ════════════════════════════════════════════════════════════════════════════ */
import { createRequire } from 'node:module';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { readSeamsSidecar } from './trio-fold-validity.mjs';

const require = createRequire(import.meta.url);
const clockModule = require('../clock.js');
const DexClock = clockModule.DexClock || clockModule.default || clockModule;

/** The seam instants of one sidecar, floating wall-clock ms. `tMs: null` is UNKNOWN, with a reason.
 *  A row with no readable stamp counts in `nBad` and never becomes a time. When no row has one, the
 *  list is unknown too: a file of unreadable seams is not a clean clock. PURE. */
export function seamTimes(text) {
  if (typeof text !== 'string') return { tMs: null, nBad: null, reason: 'no seam sidecar' };
  if (!text.trim()) return { tMs: null, nBad: null, reason: 'seam sidecar present and empty' };
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const head = lines.findIndex((l) => /^phone_ts;/i.test(l));
  if (head < 0) return { tMs: null, nBad: null, reason: 'seam sidecar has no column line' };
  const tMs = [];
  let nBad = 0;
  for (const line of lines.slice(head + 1)) {
    if (!line || line.startsWith('#') || /^phone_ts;/i.test(line)) continue;
    const p = DexClock.parseTimestamp(line.split(';')[0], {});
    if (p && Number.isFinite(p.tMs)) tMs.push(p.tMs);
    else nBad++;
  }
  /* The words of `parseEcgSeams` and `parsePpgSeams`, which refuse the same file. */
  if (nBad && !tMs.length) return { tMs: null, nBad, reason: 'seam sidecar rows unplaced: unparsed host stamp' };
  return { tMs: tMs.sort((a, b) => a - b), nBad, reason: null };
}

/** Both legs of one pair. `legs` is [{ path, stream }]. The instants are the union over the legs that
 *  were read, and `unknown` names the others. `nBad` counts the unreadable rows of every leg whose rows
 *  were examined, so a leg can be unknown and still add to it. Null when no leg had rows to examine. */
export function pairSeams(legs, opts = {}) {
  const unknown = [];
  const all = [];
  let nRead = 0;
  let nBad = null;
  for (const { path, stream } of legs) {
    const s = seamTimes(readSeamsSidecar(path, stream, { io: opts.io, tally: opts.tally }).seamsText);
    if (s.nBad !== null) nBad = (nBad ?? 0) + s.nBad;
    if (s.tMs === null) {
      unknown.push(`${stream}: ${s.reason}`);
      continue;
    }
    nRead++;
    all.push(...s.tMs);
  }
  return { tMs: nRead ? all.sort((a, b) => a - b) : null, nRead, nBad, unknown };
}

/** The unreadable seam rows of a run. `counts` holds one `nBad` for each pair. Null when no pair had
 *  rows to examine: that is not a count of zero. PURE. */
export function badRowTotal(counts) {
  const read = counts.filter((n) => Number.isFinite(n));
  return read.length ? read.reduce((a, b) => a + b, 0) : null;
}

/** The line a text run prints, at zero also. PURE. */
export function badRowLine(counts) {
  const n = badRowTotal(counts);
  if (n === null) return 'seam rows with no readable time: not counted, no pair had a seam sidecar with a column line';
  return `seam rows with no readable time: ${n}, over ${counts.filter((c) => Number.isFinite(c)).length} pair(s) that had a seam sidecar with a column line`;
}

/** The recorded seams inside (lo, hi). Null when no leg was read. PURE. */
export const seamsInside = (seams, lo, hi) => (seams.tMs === null ? null : seams.tMs.filter((t) => t > lo && t < hi));

/** The stretch both trains cover. Null when they share none. PURE. */
export function sharedSpan(rTimes, fTimes) {
  if (!rTimes.length || !fTimes.length) return null;
  const lo = Math.max(rTimes[0], fTimes[0]);
  const hi = Math.min(rTimes[rTimes.length - 1], fTimes[fTimes.length - 1]);
  return hi > lo ? { lo, hi } : null;
}

function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (name, cond) => {
    ran++;
    if (!cond) fails.push(name);
  };
  const HEAD = '# stream=ppg rule=clock-seam bound_ms=60000\nphone_ts;idx;device_step_ms\n';
  const T = Date.UTC(2026, 8, 27, 6, 26, 57, 632);
  const one = seamTimes(HEAD + '2026-09-27T06:26:57.632;1;8.0\n# final stream=ppg seams=1 examined=10\n');
  ok('a row gives its instant on the floating axis', one.tMs.length === 1 && one.tMs[0] === T && one.nBad === 0);
  const clean = seamTimes(HEAD + '# final stream=ppg seams=0 examined=10\n');
  ok('a sidecar with no row reads as an empty list, not as unknown', Array.isArray(clean.tMs) && clean.tMs.length === 0 && clean.reason === null);
  ok('no sidecar is unknown', seamTimes(null).tMs === null && /no seam/.test(seamTimes(null).reason));
  ok('an empty file is unknown', seamTimes('  \n').tMs === null);
  ok('a file with no column line is unknown', seamTimes('# stream=ppg\n').tMs === null);
  const bad = seamTimes(HEAD + 'garbage;1;2\n2026-09-27T06:26:57.632;1;8.0\n');
  ok('a row with no stamp is counted, not dropped', bad.nBad === 1 && bad.tMs.length === 1);
  const allBad = seamTimes(HEAD + 'garbage;1;2\n# final stream=ppg seams=1 examined=10\n');
  ok('a file whose rows are all unreadable is unknown, never an empty list', allBad.tMs === null && allBad.nBad === 1 && allBad.reason === 'seam sidecar rows unplaced: unparsed host stamp');
  const io = {
    readFileSync: (p) => {
      if (/ECGSEAMS/.test(p)) return HEAD + '2026-09-27T06:26:57.632;1;8.0\n';
      throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    }
  };
  const legs = [
    { path: '/x/a_ECG.txt', stream: 'ECG' },
    { path: '/x/a_PPG.txt', stream: 'PPG' }
  ];
  const half = pairSeams(legs, { io });
  ok('one read leg gives its seams and names the other leg', half.nRead === 1 && half.tMs[0] === T && half.unknown.length === 1 && /^PPG/.test(half.unknown[0]));
  const none = pairSeams([legs[1]], { io });
  ok('no read leg gives null, never an empty list', none.tMs === null && none.nBad === null);
  const badLeg = (ecg) => ({ readFileSync: (p) => HEAD + (/ECGSEAMS/.test(p) ? ecg : '') });
  const dead = pairSeams(legs, { io: badLeg('garbage;1;2\n') });
  ok(
    'a leg of unreadable rows goes in unknown, and its rows are counted',
    dead.nRead === 1 && dead.nBad === 1 && dead.unknown.length === 1 && /^ECG: seam sidecar rows unplaced/.test(dead.unknown[0])
  );
  const mixed = pairSeams(legs, { io: badLeg('garbage;1;2\n2026-09-27T06:26:57.632;1;8.0\n') });
  ok('a bad row beside a good row is counted and does not refuse the leg', mixed.nBad === 1 && mixed.tMs.length === 1 && !mixed.unknown.length);
  ok('two clean legs count 0 bad rows', pairSeams(legs, { io: badLeg('') }).nBad === 0);
  ok('the run total adds the pairs that were read', badRowTotal([2, null, 0, undefined, 1]) === 3 && badRowTotal([0]) === 0);
  ok('a run with no read pair has no total', badRowTotal([null, undefined]) === null && badRowTotal([]) === null);
  ok('the line prints a zero, and it does not print one for an unread run', /: 0, over 1 pair/.test(badRowLine([0])) && /not counted/.test(badRowLine([null])));
  ok('a seam inside the span is found', seamsInside(half, T - 1, T + 1).length === 1);
  ok('a seam outside the span is not', seamsInside(half, T + 1, T + 9).length === 0);
  ok('an unread pair cannot say that its span is clean', seamsInside(none, 0, 1) === null);
  const sp = sharedSpan([0, 5, 10], [3, 20]);
  ok('the shared span is the overlap of the trains', sp.lo === 3 && sp.hi === 10);
  ok('disjoint or empty trains share none', sharedSpan([0, 1], [5, 6]) === null && sharedSpan([], [5]) === null);
  if (fails.length) console.error('pat-seams --selftest FAILED:\n  ' + fails.join('\n  '));
  else console.log(`all ${ran} selftests passed`);
  return fails.length ? 1 : 0;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest'] }, { tool: 'pat-seams' });
  if (argv.includes('--selftest')) process.exit(selftest());
  console.error('pat-seams is a library. Run it with --selftest.');
  process.exit(2);
}
