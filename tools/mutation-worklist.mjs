#!/usr/bin/env node
/*
 * tools/mutation-worklist.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * THE RANKED REMAINING WORK — regenerated, never transcribed.
 *
 * The target is 99 % OF DISTINGUISHABLE (owner-ratified 2026-08-11, raised from 90 %). The arithmetic
 * of that number is the whole reason this tool exists:
 *
 *     at ANY kill/classify split, ~98.5 % of the outstanding survivors must be RESOLVED —
 *     killed if killable, classified if not. There is no ratio that avoids the work.
 *
 *         equivalents found    kills needed    survivors resolved
 *              0 %                5497            5497 / 5590   98.3 %
 *             30 %                3837            5514 / 5590   98.6 %
 *             60 %                2177            5531 / 5590   98.9 %
 *
 * So the work list is EVERY SURVIVOR, grouped by the function that holds it, ranked by count. A static
 * list of that goes stale the moment a test lands — and this programme has already been bitten twice
 * by transcribed numbers (the fleet map's sampled column; `mutate-equivalence.json` entries orphaned
 * by a line move). So it is computed from the sweeps and the ledger every time it is asked.
 *
 * WHAT IT IS NOT. A survivor count is a measure of SIZE, not of value or of difficulty. Measured
 * conversion rates on this fleet run 16 % (`cvhrFromNN`) to 88 % (`applySessionCorrections`), and the
 * most valuable capture-host find was the SMALLEST family in its module. Rank orders the queue; it
 * does not promise a return.
 *
 * USAGE
 *   node tools/mutation-worklist.mjs                 # the ranked list + the projection
 *   node tools/mutation-worklist.mjs --top 40
 *   node tools/mutation-worklist.mjs --file oxydex-dsp.js
 *   node tools/mutation-worklist.mjs --json          # machine-readable, for tracking progress
 *   node tools/mutation-worklist.mjs --sweep-dir D   # read sweeps from D (also: DEX_SWEEP_DIR)
 *   node tools/mutation-worklist.mjs --selftest
 *
 * SWEEPS LIVE IN `.mutation-sweeps/` (gitignored), NOT `/tmp` — a tmpfs loses them on reboot, and
 * this tool then reported a FINISHED queue rather than a lost one. It now EXITS 2 with `NO SWEEP
 * DATA` instead of printing `0/0 = NaN%`. Regenerate one with:
 *
 *     node tools/mutate.mjs --file ppgdex-dsp.js --json > .mutation-sweeps/ppgdex-dsp.json
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executedLines, findRecord, partitionSurvivors } from './mutation-reach.mjs';
import { resolveStateDir, resolveStatePath, stateDirs } from './mutation-map.mjs';
import { blockingSurvivors, classifySurvivors } from './mutate.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const IS_MAIN = isCliEntry(import.meta.url);
if (IS_MAIN) refuseUnknownArgvOrExit(argv, { valued: ['--cov', '--file', '--sweep-dir', '--top'], boolean: ['--json', '--selftest'] }, { tool: 'mutation-worklist' });

/* Where each file's newest sweep lives. A sweep is a large JSON that is NOT committed (it is a
   measurement, not a source), so this resolves the agreed scratch paths. A missing sweep is
   reported, never silently skipped — an absent file must not read as "no work left".

   🔴 NOT `/tmp`, AND THAT IS THE WHOLE POINT OF THIS BLOCK. Until 2026-08-14 these were eight
   hard-coded `/tmp/*-sweep*.json` paths. `/tmp` is a tmpfs: a reboot wipes it. On 2026-08-14 a box
   restart destroyed all eight at once, and the failure presented as SUCCESS — the tool warned about
   the missing files, then printed

       ▸ FLEET  0/0 distinguishable = NaN%   0 survivors unresolved   target 99%
       0 functions hold 0 unresolved survivors.

   which reads as a finished queue rather than a lost one. The equivalence LEDGER survived (it is
   committed), so only the survivor inventory was lost — the cheap half to rebuild, but only if
   somebody notices it is gone. See §NO-SWEEP below for the refusal that now replaces `NaN%`.

   The paths were also DRIFTING: three of the eight carried ad-hoc suffixes (`-fresh`, `2`) accreted
   by whoever last re-swept that file, which is the usual sign that a hand-maintained path list has
   started to rot. A directory has no such failure mode — the name is derived, so it cannot drift.

   `.mutation-sweeps/` sits in the repo root and is gitignored, exactly as `.mutation-crawl/` already
   is. Override with `DEX_SWEEP_DIR` or `--sweep-dir` for a scratch volume elsewhere. */
export const SWEEP_FILES = ['oxydex-dsp.js', 'ecgdex-dsp.js', 'integrator-dsp.js', 'ppgdex-dsp.js', 'glucodex-dsp.js', 'cpapdex-dsp.js', 'hrvdex-dsp.js', 'motiondex-dsp.js', 'pulsedex-dsp.js'];

export function sweepDir() {
  const flag = opt('--sweep-dir', '');
  /* MUTATION-SUITE-FOLLOWUPS §1: shared-first through the git COMMON dir, so the queue is ONE queue
     no matter which worktree asks; in-tree `.mutation-sweeps` stays as legacy READ fallback. Flag
     and env still outrank both — an explicit override is an explicit override. */
  return flag || process.env.DEX_SWEEP_DIR || resolveStateDir(ROOT);
}

/* Derived, never hand-written: `ppgdex-dsp.js` -> `<dir>/ppgdex-dsp.json`.

   ⚠️ RESOLUTION IS PER-FILE, NOT PER-DIRECTORY — the first draft of this migration picked one dir
   and looked for every sweep inside it, and that reintroduced the exact failure §NO-SWEEP documents:
   the shared `tepna-mutation/` dir EXISTS (the drafts live there), so it won the dir-level race
   while the sweep JSONs still sat in the legacy in-tree location — and eight present sweeps would
   have read as a lost queue. Existence of a directory says nothing about which files are in it. */
export function sweepPathFor(file, dir) {
  const name = String(file).replace(/\.js$/, '') + '.json';
  if (dir) return join(dir, name);
  const flag = opt('--sweep-dir', '');
  const explicit = flag || process.env.DEX_SWEEP_DIR;
  if (explicit) return join(explicit, name);
  return resolveStatePath(ROOT, name);
}

export function resolveSweeps(dir) {
  /* No explicit dir ⇒ PER-FILE resolution (see sweepPathFor's warning). Forcing sweepDir() here
     would resurrect the dir-grain bug through the back door — the first draft did exactly that. */
  const out = {};
  for (const f of SWEEP_FILES) out[f] = sweepPathFor(f, dir);
  return out;
}

/* ── PRODUCTION vs NOT ────────────────────────────────────────────────────────────────────────
   The queue ranks by SURVIVOR COUNT, and this file's own header says count measures SIZE, not
   value. Two of the top four entries are a synthetic-data generator and a self-check: killing
   those mutants asserts something about a FIXTURE, not about analysis a user sees. #1196 measured
   that population at 15.4 % of the fleet.

   FAIL-CLOSED, and the direction matters. Default is PRODUCTION; a function is set aside only
   after someone read it and wrote down why (`tools/mutation-nonproduction.json`). A wrong
   exclusion silently deletes real work from the queue; a missing one merely leaves noise in the
   ranking. The name pattern used to FIND candidates is not evidence and is not applied here —
   `sampleHz` matches /^sample[A-Z]/ and is real production code, called three times in its file.

   NOTHING IS DROPPED SILENTLY. The excluded rows are reported beside the ranked list with their
   total, so a reader who disagrees can see exactly what was set aside. They also stay in the
   DENOMINATOR — this is a ranking aid, not an equivalence claim. */
export function loadNonProduction() {
  try {
    const j = JSON.parse(readFileSync(join(ROOT, 'tools/mutation-nonproduction.json'), 'utf8'));
    const out = new Set();
    for (const [file, list] of Object.entries(j.functions || {})) for (const e of list || []) if (e && e.fn) out.add(file + '::' + e.fn);
    return out;
  } catch {
    return new Set(); // unreadable ⇒ everything is production ⇒ nothing hidden
  }
}
export function isNonProduction(set, file, fn) {
  return !!(set && set.has(file + '::' + fn));
}

/* Same shape as the old literal — `tools/killcheck.mjs` reads `SWEEPS[file]`. */
export const SWEEPS = resolveSweeps();

/* Innermost enclosing `function NAME(` for every line. Brace-counting rather than a parser: the same
   approach probe-equivalence uses, so a function this cannot see is invisible to BOTH and the two
   never disagree about what a range is. */
export function functionRanges(src) {
  const lines = String(src || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    /* §8: arrow consts included. Two alternatives, two capture groups — the name is whichever hit. */
    const m = lines[i].match(/(?:^|[^\w$.])(?:function\s+(\w+)\s*\(|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>))/);
    if (!m) continue;
    const fnName = m[1] || m[2];
    if (/=>\s*[^\s{]/.test(lines[i])) {
      out.push({ fn: fnName, start: i + 1, end: i + 1 }); // concise arrow: its own line
      continue;
    }
    let depth = 0,
      seen = false;
    for (let j = i; j < lines.length; j++) {
      for (const ch of lines[j]) {
        if (ch === '{') {
          depth++;
          seen = true;
        } else if (ch === '}') {
          depth--;
          if (seen && depth === 0) {
            out.push({ fn: fnName, start: i + 1, end: j + 1 });
            j = lines.length;
            break;
          }
        }
      }
      if (out.length && out[out.length - 1].start === i + 1) break;
    }
  }
  return out;
}

/* Attribute a line to the SMALLEST range containing it — a helper nested inside a big function is
   its own work item, not part of its parent's count. */
export function attribute(ranges, line) {
  let best = null;
  for (const r of ranges) {
    if (line < r.start || line > r.end) continue;
    if (!best || r.end - r.start < best.end - best.start) best = r;
  }
  return best ? best.fn : '(top level)';
}

/* WHAT THE LEDGER EXCUSES IN ONE SWEEP. PURE.

   The match is `mutate.mjs`'s own, imported and never restated. This file once keyed on `(line, op,
   before)`, and one line can carry two mutants of one operator, so an entry written for one excused the
   other and the second left the queue unread.

   `excused` counts the survivors that an entry removed, never the length of the ledger. An entry that
   matched nothing excused nothing: its line moved, or its mutant died, or this sweep is older than it.
   Those are `unmatched`, and they are printed, because subtracting them made the headline read 0
   survivors above a list that held one. */
export function excuse(entries, survivors) {
  const c = classifySurvivors(entries, survivors, survivors, []);
  const open = blockingSurvivors(c, survivors);
  return { open, excused: survivors.length - open.length, unmatched: c.orphaned.length };
}

/* The counts of one sweep, or the reason they cannot be read. PURE.
   ∅ A missing count is not a 0: `T += undefined` is NaN, and a missing survivor list read as a file with
   no work left. */
export function sweepFault(d) {
  if (!d || typeof d !== 'object') return 'it holds no object';
  for (const k of ['tested', 'killed']) if (!(Number.isInteger(d[k]) && d[k] >= 0)) return `its \`${k}\` count is ${JSON.stringify(d[k]) ?? 'absent'}`;
  if (!Array.isArray(d.survivors)) return 'it holds no survivor list';
  return null;
}

/* The ledger's entries for one file, or the reason they cannot be read. A file with no key has no entry,
   which is an answer. A key that holds anything but a list is damage, and reading it as no entry brings
   every excused mutant back as work. PURE. */
export function ledgerFault(led, files) {
  if (!led || typeof led !== 'object' || Array.isArray(led)) return 'it holds no object';
  const bad = files.filter((f) => led[f] !== undefined && !Array.isArray(led[f]));
  return bad.length ? `the key for ${bad.join(', ')} does not hold a list` : null;
}

/* The projection. PURE so the arithmetic behind the target is testable without a sweep. */
export function project(killed, distinguishable, survivors, targetPct, equivFrac) {
  const eqFound = survivors * equivFrac;
  const newDis = distinguishable - eqFound;
  const killsNeeded = Math.max(0, (targetPct / 100) * newDis - killed);
  return { eqFound, killsNeeded, resolved: killsNeeded + eqFound };
}

// ── selftest ────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && has('--selftest')) {
  let pass = 0,
    fail = 0;
  const ok = (n, c, d) => {
    if (c) {
      pass++;
      console.log('  ✓ ' + n + (d ? '  — ' + d : ''));
    } else {
      fail++;
      console.log('  ✗ ' + n + (d ? '  — ' + d : ''));
    }
  };
  const SRC = ['function outer(a) {', '  var x = 1;', '  function inner(b) {', '    return b;', '  }', '  return x;', '}', 'function other() { return 2; }'].join('\n');
  const R = functionRanges(SRC);
  ok('every declaration gets a range', R.length === 3, JSON.stringify(R.map((r) => r.fn)));
  ok('a line in the nested function attributes to the INNER one', attribute(R, 4) === 'inner', attribute(R, 4));
  ok('…and a sibling line attributes to the outer', attribute(R, 2) === 'outer', attribute(R, 2));
  ok('a line in no function is (top level)', attribute(R, 99) === '(top level)');
  ok('a one-line function is found', attribute(R, 8) === 'other', attribute(R, 8));

  /* The load-bearing arithmetic: at any equivalence rate the resolved count barely moves, which is
     the argument that 99 % means "resolve everything". */
  const a = project(3702, 9292, 5590, 99, 0);
  const b = project(3702, 9292, 5590, 99, 0.6);
  ok('at 0 % equivalence, ~5497 kills are needed', Math.round(a.killsNeeded) === 5497, String(Math.round(a.killsNeeded)));
  ok('at 60 % equivalence, far fewer kills — but…', Math.round(b.killsNeeded) === 2177, String(Math.round(b.killsNeeded)));
  ok('…the RESOLVED count is within 1 % either way', Math.abs(a.resolved - b.resolved) / 5590 < 0.01, `${Math.round(a.resolved)} vs ${Math.round(b.resolved)}`);
  {
    /* Two mutants of one operator on one line, and a ledger that excuses one of them. */
    const mu = (line, after) => ({ line, op: 'num → n', before: 'a = 1;', after });
    const en = (line, after) => ({ ...mu(line, after), class: 'equivalent' });
    const X = excuse([en(7, 'a = 2;')], [mu(7, 'a = 2;'), mu(7, 'a = 0;')]);
    ok('an entry excuses its own mutant and not its twin on the line', X.open.length === 1 && X.open[0].after === 'a = 0;' && X.excused === 1, JSON.stringify(X));
    const Y = excuse([en(3, 'a = 2;')], [mu(7, 'a = 2;')]);
    ok('an entry whose line moved excuses nothing and is counted as unmatched', Y.open.length === 1 && Y.excused === 0 && Y.unmatched === 1, JSON.stringify(Y));
    const Z = excuse([{ ...mu(7, 'a = 2;'), class: 'real-gap' }], [mu(7, 'a = 2;')]);
    ok('an entry that records a real gap keeps its survivor in the queue', Z.open.length === 1 && Z.excused === 0, JSON.stringify(Z));
    ok('a sweep with no survivor list is refused, never a finished file', /no survivor list/.test(sweepFault({ tested: 1, killed: 1 })));
    ok('a sweep with no tested count is refused, never NaN', /tested/.test(sweepFault({ killed: 1, survivors: [] })));
    ok('a readable sweep has no fault', sweepFault({ tested: 1, killed: 1, survivors: [] }) === null);
    ok('a ledger key that holds no list is named', /a\.js/.test(ledgerFault({ 'a.js': null }, ['a.js', 'b.js'])));
    ok('a file the ledger does not name is an answer, not a fault', ledgerFault({ 'a.js': [] }, ['a.js', 'b.js']) === null);
  }
  ok('a target already met needs no kills', project(100, 100, 0, 99, 0).killsNeeded === 0);

  /* ── sweep-path resolution (2026-08-14) ────────────────────────────────────────────────────
     The regression these pin is not a wrong number, it is a wrong PLACE: eight `/tmp` paths that a
     reboot wiped, after which the tool reported a finished queue. */
  ok('all NINE DSPs are expected — pulsedex was the missing ninth for the whole first programme', SWEEP_FILES.length === 9, String(SWEEP_FILES.length));
  ok('a sweep path is DERIVED from the filename, not hand-written', sweepPathFor('ppgdex-dsp.js', '/d') === '/d/ppgdex-dsp.json', sweepPathFor('ppgdex-dsp.js', '/d'));
  ok('…so the ad-hoc suffixes that had accreted cannot come back', !SWEEP_FILES.some((f) => /-fresh|2\.json/.test(sweepPathFor(f, '/d'))));
  /* §1 migration contract: with no flag/env, the SHARED location is tried first — one queue for
     every worktree. Asserted on the candidate ORDER (pure), not on what happens to exist here. */
  ok('sweepDir tries the git-common tepna-mutation location FIRST', /tepna-mutation$/.test(stateDirs(ROOT)[0]) && (sweepDir() === stateDirs(ROOT)[0] || sweepDir() === stateDirs(ROOT)[1]), sweepDir());
  ok('…and the in-tree path survives only as the fallback candidate', /\.mutation-sweeps$/.test(stateDirs(ROOT)[1]), stateDirs(ROOT)[1]);
  ok('NO sweep path lives in /tmp — a tmpfs loses the queue on reboot', !Object.values(resolveSweeps()).some((p) => p.startsWith('/tmp/')), Object.values(resolveSweeps())[0]);
  /* REWRITTEN for §1 (was: "inside the repo, beside .mutation-crawl" — the pre-migration contract).
     From a linked worktree the git COMMON dir lives under the MAIN checkout, so "inside ROOT" is
     exactly what the migration abolishes. The surviving invariant: wherever it resolves, it is one
     of the two declared candidates and never an invented third place. */
  // §8 — arrow consts are visible to the scanner
  const AR = ['function plain(a) {', '  return a;', '}', 'const rmssd = (x) => {', '  return x + 1;', '};', 'const tiny = () => 1;'].join('\n');
  {
    const rs = functionRanges(AR);
    ok(
      'an arrow const appears in functionRanges',
      rs.some((r) => r.fn === 'rmssd' && r.start === 4 && r.end === 6),
      JSON.stringify(rs)
    );
    ok(
      'a concise arrow is a single-line range, never file-long',
      rs.some((r) => r.fn === 'tiny' && r.start === 7 && r.end === 7),
      JSON.stringify(rs.filter((r) => r.fn === 'tiny'))
    );
    ok(
      'plain functions still resolve beside them',
      rs.some((r) => r.fn === 'plain' && r.end === 3)
    );
  }
  ok('the default dir is one of the two declared candidates, nothing invented', stateDirs(ROOT).includes(sweepDir()), sweepDir());
  ok('DEX_SWEEP_DIR overrides it', sweepPathFor('oxydex-dsp.js', '/elsewhere') === '/elsewhere/oxydex-dsp.json');
  ok('every expected file resolves to a distinct path', new Set(Object.values(resolveSweeps())).size === SWEEP_FILES.length);

  /* The honesty property, stated as arithmetic: a zero denominator must not become a percentage.
     `0/0` is NaN, and `NaN.toFixed(1)` is the string "NaN" — which printed beside "target 99%" and
     read as a finished programme. */
  ok('a zero denominator is not a percentage', Number.isNaN((100 * 0) / 0), 'the NaN% that shipped');
  /* Bound to locals: biome's noSelfCompare reads a literal `0 > 0` as a mistake, and it is normally
     right — the same accommodation the suite's comparator group makes for `ser(x) === ser(x)`. */
  const zeroDis = 0,
    negDis = -29;
  ok('…and the guard catches it (dis>0 is false for 0 and for negatives)', !(zeroDis > 0) && !(negDis > 0));

  /* ABSENT and DEGENERATE are different failures with different fixes, and a single `dis > 0` guard
     reported both as missing data. Caught by testing the HAPPY path: a sweep of 100 tested against
     ppgdex's 129 committed equivalents gives dis = −29, and the tool blamed a file that was present.
     `loaded` is what separates them, so these pin the decision rather than the message. */
  const verdict = (loadedN, disN) => (loadedN === 0 ? 'NO SWEEP DATA' : disN <= 0 ? 'DEGENERATE DENOMINATOR' : 'ok');
  ok('nothing read ⇒ absent, not degenerate', verdict(0, 0) === 'NO SWEEP DATA', verdict(0, 0));
  ok('read but ledger ≥ tested ⇒ DEGENERATE, not absent', verdict(1, -29) === 'DEGENERATE DENOMINATOR', verdict(1, -29));
  ok('…and exactly zero distinguishable is degenerate too, not a 0 % rate', verdict(1, 0) === 'DEGENERATE DENOMINATOR', verdict(1, 0));
  ok('a healthy sweep reports normally', verdict(8, 1060) === 'ok', verdict(8, 1060));
  ok('the two failures are never the same verdict', verdict(0, 0) !== verdict(1, 0));

  /* ── production partition (2026-08-15) ────────────────────────────────────────────────────
     The property that matters is the DIRECTION of failure: an unreadable or malformed ledger must
     exclude NOTHING, because a wrong exclusion silently deletes real work from the queue while a
     missing one merely leaves noise in the ranking. */
  const NP = new Set(['a.js::genSynthetic', 'b.js::selfTest']);
  ok('a listed function is non-production', isNonProduction(NP, 'a.js', 'genSynthetic'));
  ok('…and the SAME name in another file is NOT', !isNonProduction(NP, 'z.js', 'genSynthetic'), 'the key is file::fn, not fn');
  ok('an unlisted function is production', !isNonProduction(NP, 'a.js', 'analyze'));
  ok('an EMPTY set excludes nothing (fail-closed)', !isNonProduction(new Set(), 'a.js', 'genSynthetic'));
  ok('a null set excludes nothing (fail-closed)', !isNonProduction(null, 'a.js', 'genSynthetic'));
  /* The real ledger must load and must not be empty — an exclusion list that silently became empty
     would restore the misleading ranking without any signal. */
  const real = loadNonProduction();
  ok('the committed ledger loads and is non-empty', real.size > 0, String(real.size) + ' entries');
  ok('…and cpapdex selfTest is in it', isNonProduction(real, 'cpapdex-dsp.js', 'selfTest'));
  ok('…while motiondex sampleHz is NOT — a name pattern is not evidence', !isNonProduction(real, 'motiondex-dsp.js', 'sampleHz'), 'sampleHz is production; it must never be set aside');

  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && !has('--selftest')) {
  const only = opt('--file', '');
  const top = Number(opt('--top', '60'));
  if (!(Number.isInteger(top) && top > 0)) {
    console.error(`--top needs a whole number above 0, and got ${JSON.stringify(opt('--top', '60'))}`);
    process.exit(2);
  }
  /* `--json` carries a refusal as an object, as the two refusals further down do. */
  const refuse = (error, detail) => {
    if (has('--json')) console.log(JSON.stringify({ error, detail }, null, 2));
    else console.log(`🔴 ${error} — ${detail}`);
    process.exit(2);
  };
  const readJson = (path, error) => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      return refuse(error, `${path}: ${e.message}`);
    }
  };
  const LEDGER = join(ROOT, 'tools/mutate-equivalence.json');
  const led = readJson(LEDGER, 'EQUIVALENCE LEDGER UNREADABLE');
  const ledFault = ledgerFault(led, Object.keys(SWEEPS));
  if (ledFault) refuse('EQUIVALENCE LEDGER UNREADABLE', `${LEDGER}: ${ledFault}`);

  const rows = [];
  const missing = [];
  const noSource = [];
  let loaded = 0; // sweeps actually READ — distinguishes "absent" from "present but degenerate"
  let T = 0,
    K = 0,
    I = 0,
    E = 0,
    ORPHANS = 0;

  /* OPTIONAL reachability split. Without --cov the tool behaves exactly as before; a survivor count
     is then a single undifferentiated number, which is what makes 5885 of them unplannable. With it,
     each survivor is additionally UNREACHED (no test executes the line — write a test) or UNASSERTED
     (tests execute it and do not notice — strengthen an assertion). Those have opposite fixes, so
     fusing them is a planning error, not just a reporting one.
     Fails closed via mutation-reach: absent or unresolvable coverage ⇒ everything UNASSERTED, i.e.
     nothing is ever quietly written off as unreachable. */
  const NONPROD = loadNonProduction();
  const covPath = opt('--cov', '');
  if (covPath && !existsSync(covPath)) {
    console.error(`coverage file not found: ${covPath} — the reached/unreached split was asked for and cannot be made`);
    process.exit(2);
  }
  const COV = covPath ? readJson(covPath, 'COVERAGE REPORT UNREADABLE') : null;
  let UNREACHED = 0,
    UNASSERTED = 0,
    NO_LINE = 0;
  const covUnresolved = [];
  for (const [file, sweep] of Object.entries(SWEEPS)) {
    if (only && file !== only) continue;
    if (!existsSync(join(ROOT, file))) {
      noSource.push(file);
      continue;
    }
    if (!existsSync(sweep)) {
      missing.push(file);
      continue;
    }
    const d = readJson(sweep, 'SWEEP UNREADABLE');
    const fault = sweepFault(d);
    if (fault) refuse('SWEEP UNREADABLE', `${sweep}: ${fault}`);
    loaded++;
    const src = readFileSync(join(ROOT, file), 'utf8');
    const ranges = functionRanges(src);
    T += d.tested;
    K += d.killed;
    I += d.invalid || 0;
    const X = excuse(led[file] || [], d.survivors);
    const unclassified = X.open;
    E += X.excused;
    ORPHANS += X.unmatched;
    const per = new Map();
    for (const m of unclassified) {
      const fn = attribute(ranges, m.line);
      per.set(fn, (per.get(fn) || 0) + 1);
    }
    for (const [fn, n] of per) rows.push({ file, fn, n, nonProd: isNonProduction(NONPROD, file, fn) });

    if (COV) {
      const rec = findRecord(COV, file);
      if (!rec) covUnresolved.push(file);
      const P = partitionSurvivors(unclassified, executedLines(rec));
      UNREACHED += P.unreached.length;
      UNASSERTED += P.unasserted.length;
      NO_LINE += P.excluded.length;
    }
  }
  rows.sort((a, b) => b.n - a.n);
  /* Split for REPORTING only. Both halves stay in the survivor total and the denominator — this
     changes what the ranked list points at, not what the programme owes. */
  const prodRows = rows.filter((r) => !r.nonProd);
  const skipRows = rows.filter((r) => r.nonProd);
  const skipN = skipRows.reduce((a, r) => a + r.n, 0);

  // Under --json stdout carries the object alone, so the notice goes to stderr there.
  if (missing.length) (has('--json') ? console.error : console.log)(`  ⚠ NO SWEEP for ${missing.length} file(s): ${missing.join(', ')} — their work is NOT counted below.\n`);
  if (noSource.length)
    (has('--json') ? console.error : console.log)(`  ⚠ NO SOURCE for ${noSource.length} file(s): ${noSource.join(', ')} — the module is not in this tree, so its sweep was not read.\n`);

  /* ── §NO-SWEEP · AN EMPTY DENOMINATOR IS AN UNKNOWN QUEUE, NOT A FINISHED ONE ─────────────────
     With every sweep absent this printed `0/0 distinguishable = NaN%   0 survivors unresolved`
     beside `target 99%`, and `0 functions hold 0 unresolved survivors` — the exact shape of a
     completed programme. It also exited 0, so nothing downstream could tell the difference either.
     That is CLAUDE.md §👥.4b's family: the check ran and reported success about something it never
     examined. Measured 2026-08-14, after a reboot wiped the eight `/tmp` sweeps.

     Refuse instead. There is no percentage to report when nothing was measured, and printing one
     anyway is the failure — `NaN` is not a small number, it is the absence of a measurement wearing
     the shape of one. Exit 2 so a script cannot mistake it for a clean queue. */
  const dis = T - I - E;
  const surv = rows.reduce((a, r) => a + r.n, 0);
  const where = sweepDir();

  /* TWO DISTINCT FAILURES, and collapsing them hides the second. "No sweep was read" and "a sweep
     was read but its denominator is not positive" have different causes and different fixes, and a
     single `dis > 0` guard reports both as missing data. Caught 2026-08-14 testing the HAPPY path,
     when the ledger's LENGTH was the subtrahend and a stale sweep could take it below zero. It now
     counts matches, so this fires when a sweep tested nothing, or when every mutant it tested either
     never ran or is excused. */
  if (dis <= 0 && loaded > 0) {
    const m = {
      error: 'DEGENERATE DENOMINATOR',
      loaded,
      tested: T,
      invalid: I,
      equivalent: E,
      distinguishable: dis,
      detail: 'every mutant the sweep tested either never ran or is excused by tools/mutate-equivalence.json, so no distinguishable mutant is left to rate. Re-sweep; do not read a rate off this.'
    };
    if (has('--json')) console.log(JSON.stringify(m, null, 2));
    else {
      console.log(`🔴 DEGENERATE DENOMINATOR — ${T} tested − ${I} invalid − ${E} equivalent = ${dis}.\n`);
      console.log('   A sweep was read, so this is NOT missing data. Every mutant it tested either never');
      console.log('   ran or is excused by the ledger. Re-sweep — a rate computed here is meaningless.');
    }
    process.exit(2);
  }

  if (loaded === 0) {
    const msg = {
      error: 'NO SWEEP DATA',
      swept: 0,
      expected: only ? [only] : SWEEP_FILES,
      sweepDir: where,
      detail: 'the queue is UNKNOWN, not empty — re-sweep before reading any progress from this tool'
    };
    if (has('--json')) console.log(JSON.stringify(msg, null, 2));
    else {
      console.log('🔴 NO SWEEP DATA — the queue is UNKNOWN, not empty.\n');
      console.log(`   Looked in: ${where}`);
      console.log(`   Expected:  ${(only ? [only] : SWEEP_FILES).map((f) => sweepPathFor(f, where).split('/').pop()).join(', ')}\n`);
      console.log('   A sweep is a MEASUREMENT and is not committed, so an absent one means it was');
      console.log('   never run or was destroyed — never that the work is done. Regenerate with');
      console.log(`   \`node tools/mutate.mjs --file <f> --json > ${where}/<f-without-.js>.json\`.\n`);
      console.log('   The equivalence LEDGER (tools/mutate-equivalence.json) is committed and is not');
      console.log('   affected by this — only the survivor inventory needs rebuilding.');
    }
    process.exit(2);
  }

  if (has('--json')) {
    console.log(JSON.stringify({ fleet: { tested: T, killed: K, invalid: I, equivalent: E, unresolved: surv, ledgerEntriesUnmatched: ORPHANS }, work: rows }, null, 2));
    process.exit(0);
  }

  console.log(`▸ FLEET  ${K}/${dis} distinguishable = ${((100 * K) / dis).toFixed(1)}%   ${surv} survivors unresolved   target 99%\n`);
  if (ORPHANS) console.log(`  ⚠ ${ORPHANS} ledger entr(ies) match no survivor of these sweeps and excuse nothing: the line moved, the mutant died, or the sweep is older than the entry.\n`);

  if (COV) {
    const tot = UNREACHED + UNASSERTED;
    const pct = tot ? ((100 * UNREACHED) / tot).toFixed(1) : '0.0';
    console.log(`  SPLIT   UNREACHED ${UNREACHED} (${pct}%) — no test executes the line; write a test that reaches it`);
    console.log(`          UNASSERTED ${UNASSERTED} — tests execute it and do not notice; strengthen an assertion\n`);
    if (NO_LINE) console.log(`  ⚠ ${NO_LINE} survivor(s) name no line and are in neither bucket.\n`);
    if (covUnresolved.length) console.log(`  ⚠ coverage did not resolve for ${covUnresolved.length} file(s): ${covUnresolved.join(', ')} — counted UNASSERTED (fail-closed).\n`);
  }

  if (skipN) {
    console.log(`  SET ASIDE  ${skipN} survivors in ${skipRows.length} NON-PRODUCTION function(s) — a fixture generator or a`);
    console.log('             self-check, so killing them asserts nothing a user sees. Still in the denominator;');
    console.log('             reasons in tools/mutation-nonproduction.json. Ranked list below EXCLUDES them.');
    for (const r of skipRows) console.log(`               ${String(r.n).padStart(4)}  ${r.file}  ${r.fn}`);
    console.log('');
  }
  console.log('  THE TARGET IN ONE LINE: at any kill/classify split, ~98.5% of those survivors must be');
  console.log('  RESOLVED — killed if killable, classified if not. No ratio avoids the work.\n');
  console.log('    rank   n   file                 function                     cumulative   % of work');
  let cum = 0;
  const tot = rows.reduce((s, r) => s + r.n, 0);
  prodRows.slice(0, top).forEach((r, i) => {
    cum += r.n;
    console.log(`    ${String(i + 1).padStart(4)} ${String(r.n).padStart(4)}   ${r.file.padEnd(20)} ${r.fn.padEnd(28)} ${String(cum).padStart(6)}      ${((100 * cum) / tot).toFixed(1)}%`);
  });
  const rest = prodRows.length - top;
  if (rest > 0) console.log(`\n    …and ${rest} more functions holding ${tot - skipN - cum} survivors (${((100 * (tot - skipN - cum)) / tot).toFixed(1)}% of the work)`);
  console.log(`\n  ${rows.length} functions hold ${tot} unresolved survivors.`);
}
