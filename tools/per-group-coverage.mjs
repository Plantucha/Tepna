#!/usr/bin/env node
/*
 * tools/per-group-coverage.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * WHICH GROUP EXECUTES WHICH LINE — the map two separate optimisations have been blocked on.
 *
 * Aggregate coverage (`npm run coverage:json`, read by tools/mutation-reach.mjs) answers "does ANY
 * test execute this line". That is enough to skip the unreachable — measured at only ~4.8 % of lines
 * on this fleet, so worth ~5 % of a sweep, not the quarter an optimistic reading of the 77.3 %
 * statement-coverage figure suggests. It is NOT enough for either of the two things that matter:
 *
 *   1. TEST SELECTION. A mutant on line N can only be killed by a test that EXECUTES line N, so with
 *      this map a sweep runs 3 groups instead of 300. MUTATION-PROGRAM-FOLLOWUPS §6 estimates 10–100×
 *      and calls it "the ONE optimisation worth building before more tests".
 *   2. SOUND REUSE OF A SURVIVED VERDICT. tools/mutate.mjs §INCREMENTAL SWEEPS is explicit that only
 *      KILLED verdicts are safely reusable today — 3702 of 9996 — because "a newly added group can
 *      kill any survivor anywhere, and without per-test coverage there is no way to know which".
 *      With this map you know which: a survivor is invalidated only by a group that executes its line.
 *
 * PRIOR ART, and the reason this is worth building rather than adopting. Coverage-directed mutant
 * execution is standard; the Python lane here gets it for free because mutmut "tests each mutant
 * against only the tests covering the mutated function" (capture-host/tools/mutate.py). The JS lane
 * has a bespoke runner and therefore has to build it.
 *   Petrović, G. & Ivanković, M. (2018). "State of Mutation Testing at Google."
 *   ICSE-SEIP '18, pp. 163–171. doi:10.1145/3183519.3183521
 *
 * METHOD — one c8 run per GROUP, in parallel. Not an in-process V8 inspector hook, deliberately:
 * that would need `group()` in tests/dex-tests.js to grow start/end callbacks, and that file is the
 * one every parallel PR already conflicts in (CLAUDE.md §👥.2c). Running each group as its own
 * process needs NO change to the shared suite — only `--group-index`, which addresses a group by the
 * index `--list` already emits rather than by a title containing regex metacharacters and commas.
 * Cost is ~(full suite) + (N × 0.21 s startup) under instrumentation, and it is embarrassingly
 * parallel, so it is minutes on this box rather than the hours an in-process rewrite would take to
 * get right.
 *
 * ⚠️ FAILS CLOSED, for the same reason tools/mutation-reach.mjs does. A group whose coverage cannot
 * be read is recorded as `unknown: true` and every consumer must treat it as EXECUTING EVERY LINE —
 * i.e. always select it. A selection map that silently drops a group stops running tests that would
 * have killed mutants, and reports the resulting survivors as findings. That is manufactured
 * blindness, and it is worse than running everything.
 *
 * USAGE
 *   node tools/per-group-coverage.mjs                       # all groups → .mutation-sweeps/per-group.json
 *   node tools/per-group-coverage.mjs --limit 20            # first N groups (a smoke run)
 *   node tools/per-group-coverage.mjs --jobs 12
 *   node tools/per-group-coverage.mjs --out PATH
 *   node tools/per-group-coverage.mjs --selftest
 *
 * RESUME — each completed group is checkpointed beside the map (`.pgc-tmp/checkpoint.json`,
 * written atomically). Re-running the same command verifies the checkpoint's identity (source,
 * suite and runner hashes) and skips the groups it already holds; a source edit between the kill
 * and the resume discards the checkpoint and starts fresh. A finished build deletes the checkpoint
 * with the rest of the tmp dir.
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The map and
 * its checkpoint go to the state folder that all checkouts share, through `mapCandidates`, or to the
 * path of `--out`. The map carries the hash of each source file, so a reader in another checkout
 * refuses a map of other code. The row stays pending, as the brief asks. */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executedLines, findRecord } from './mutation-reach.mjs';
import { buildIdentity, mapCandidates } from './mutation-map.mjs';
import { isCliEntry } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const IS_MAIN = isCliEntry(import.meta.url);

export const DSP_FILES = ['oxydex-dsp.js', 'ecgdex-dsp.js', 'integrator-dsp.js', 'ppgdex-dsp.js', 'glucodex-dsp.js', 'cpapdex-dsp.js', 'hrvdex-dsp.js', 'motiondex-dsp.js', 'pulsedex-dsp.js'];

/* ── THE CONSUMER SIDE, pure and gateable without a coverage run ─────────────────────────────
   Given the map, which group indices must run to have a chance of killing a mutant at file:line?
   A group is selected if it executes the line, OR if its coverage is unknown (fail-closed). */
export function groupsForLine(map, file, line) {
  const out = [];
  if (!map || !Array.isArray(map.groups)) return out;

  /* ── BASELINE LINES SELECT EVERY GROUP, and getting this backwards would be the whole bug ────
     `tests/run-tests.mjs` loads EVERY DSP through `vm.runInContext` before any group runs, so a
     module's top-level code executes even when zero groups are selected. Measured 2026-08-14:
     853 of ppgdex-dsp.js's lines execute with `--group-index=999999` (no group matches), and the
     first version of this tool therefore reported all 12 smoke-test groups touching all 9 DSPs —
     identical output for every group, which is §8's "check the battery produced varied output
     before believing a verdict". Group 4's honest attributable count is 487, not 1340.

     So each group's `files` holds only what it added OVER that baseline. But a line IN the baseline
     is executed by every group's process, so ANY group could kill a mutant there — it must select
     ALL of them. Returning none (the naive reading of "not attributable to any group") would skip
     those mutants entirely, which is the unrecoverable direction this file exists to avoid. */
  const base = map.baseline && map.baseline[file];
  if (Array.isArray(base) && base.includes(line)) return map.groups.map((g) => g.index);

  for (const g of map.groups) {
    if (g.unknown) {
      out.push(g.index);
      continue;
    }
    const lines = g.files && g.files[file];
    if (Array.isArray(lines) && lines.includes(line)) out.push(g.index);
  }
  return out;
}

/* The saving this map buys, as a plain ratio — reported rather than assumed, because an estimate
   nobody measured is how §1's 60-mutant sample went wrong. */
export function selectionRatio(map, file, line) {
  const total = map && Array.isArray(map.groups) ? map.groups.length : 0;
  if (!total) return 1;
  return groupsForLine(map, file, line).length / total;
}

function listGroups() {
  const out = execFileSync(process.execPath, [join(ROOT, 'tests/run-tests.mjs'), '--list'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out).groups;
}

function coverOne(index, tmpDir) {
  return new Promise((res) => {
    /* INTERVAL COVERAGE (MUTATION-SUITE-FOLLOWUPS §3c) replaces c8 here. c8's per-group report
       attributed only the load-time baseline to the DSPs — 188 of 494 groups read as executing
       nothing, six real kills were manufactured into survivors, and §3a proved the collected data
       could not be re-interpreted around it. The runner now collects the group's OWN interval via
       the V8 inspector (`--interval-coverage`): baseline take discarded after load, second take is
       the group's execution alone. Validated: a certain-execution group attributes 243 hrvdex lines
       where c8 attributed the baseline-only 384-line load set to everything. */
    const f = join(tmpDir, 'g' + index + '.json');
    const ch = spawn(process.execPath, [join(ROOT, 'tests/run-tests.mjs'), '--group-index=' + index, '--interval-coverage=' + f], {
      cwd: ROOT,
      stdio: 'ignore'
    });
    const kill = setTimeout(() => ch.kill('SIGKILL'), 900000);
    ch.on('close', () => {
      clearTimeout(kill);
      if (!existsSync(f)) return res({ index, unknown: true, reason: 'no interval report' });
      let cov;
      try {
        cov = JSON.parse(readFileSync(f, 'utf8'));
      } catch (e) {
        return res({ index, unknown: true, reason: 'unparseable: ' + e.message });
      }
      const files = {};
      for (const df of DSP_FILES) {
        const lines = (cov.files && cov.files[df]) || [];
        if (lines.length) files[df] = lines;
      }
      rmSync(f, { force: true });
      res({ index, files });
    });
    ch.on('error', (e) => {
      clearTimeout(kill);
      res({ index, unknown: true, reason: 'spawn: ' + e.message });
    });
  });
}

/* ── CHECKPOINT: a killed map build resumes instead of restarting ──────────────────────────────
   The build is one c8 run per group — minutes of embarrassingly parallel work with no intermediate
   output. Killed at 90 % it previously restarted from zero (measured: two runtime restarts, 2h14m
   and 54m, both lost). Each completed group is now checkpointed beside the map it builds; a re-run
   verifies the checkpoint's identity and skips the groups it already holds.

   The identity check is the whole safety case: group coverage is keyed on LINE NUMBERS, so a
   checkpoint written before a source edit would attribute stale lines. A mismatch discards the
   checkpoint and starts fresh — fail-closed, the same direction as verifyFor. */
export function checkpointDecision(ckpt, ident) {
  if (!ckpt || typeof ckpt !== 'object') return { use: false, reason: 'no checkpoint' };
  if (!Array.isArray(ckpt.results)) return { use: false, reason: 'checkpoint has no results array' };
  const id = ckpt.identity;
  if (!id || typeof id !== 'object') return { use: false, reason: 'checkpoint carries no identity' };
  const ws = ident.sources || {};
  const cs = id.sources || {};
  if (Object.keys(ws).length !== Object.keys(cs).length) return { use: false, reason: 'checkpoint stamps a different file set' };
  for (const f of Object.keys(ws)) {
    if (!(f in cs)) return { use: false, reason: 'checkpoint predates ' + f + ' (unstamped)' };
    if (cs[f] !== ws[f]) return { use: false, reason: f + ' changed since the checkpoint — line numbers moved' };
  }
  if (id.tests !== ident.tests) return { use: false, reason: 'tests/dex-tests.js changed since the checkpoint — group indices may have shifted' };
  if (id.runner !== ident.runner) return { use: false, reason: 'tests/run-tests.mjs changed since the checkpoint — it enumerates the group indices' };
  return { use: true, reason: 'checkpoint identity matches' };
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
  const MAP = {
    groups: [
      { index: 0, files: { 'ppgdex-dsp.js': [10, 11, 12] } },
      { index: 1, files: { 'ppgdex-dsp.js': [50] } },
      { index: 2, files: { 'oxydex-dsp.js': [10] } },
      { index: 3, unknown: true, reason: 'timeout' }
    ]
  };
  ok('a line selects only the groups that execute it', JSON.stringify(groupsForLine(MAP, 'ppgdex-dsp.js', 10)) === '[0,3]', JSON.stringify(groupsForLine(MAP, 'ppgdex-dsp.js', 10)));
  ok('…and the SAME line in another file does not select it', !groupsForLine(MAP, 'oxydex-dsp.js', 10).includes(0));
  ok('an UNKNOWN group is ALWAYS selected (fail-closed)', groupsForLine(MAP, 'ppgdex-dsp.js', 999).includes(3), JSON.stringify(groupsForLine(MAP, 'ppgdex-dsp.js', 999)));
  ok('a line nothing executes still selects the unknown group, never nothing-at-all', groupsForLine(MAP, 'ppgdex-dsp.js', 999).length === 1);
  ok('a null map selects nothing but does not throw', groupsForLine(null, 'x.js', 1).length === 0);
  ok('a malformed map does not throw', groupsForLine({ groups: 'nope' }, 'x.js', 1).length === 0);
  ok('the ratio is groups-selected over total', selectionRatio(MAP, 'ppgdex-dsp.js', 50) === 2 / 4, String(selectionRatio(MAP, 'ppgdex-dsp.js', 50)));
  ok('an empty map cannot claim a saving', selectionRatio({ groups: [] }, 'x.js', 1) === 1);

  /* The baseline rule. A line executed at MODULE LOAD is executed by every group's process, so it
     must select all of them — returning none would skip those mutants entirely. */
  const BMAP = { baseline: { 'ppgdex-dsp.js': [7] }, groups: MAP.groups };
  ok('a BASELINE line selects EVERY group', groupsForLine(BMAP, 'ppgdex-dsp.js', 7).length === 4, JSON.stringify(groupsForLine(BMAP, 'ppgdex-dsp.js', 7)));
  ok('…including groups that touch no DSP at all', groupsForLine(BMAP, 'ppgdex-dsp.js', 7).includes(2));
  ok('a NON-baseline line still selects narrowly', JSON.stringify(groupsForLine(BMAP, 'ppgdex-dsp.js', 10)) === '[0,3]');
  ok('a baseline for ANOTHER file does not widen this one', groupsForLine({ baseline: { 'oxydex-dsp.js': [10] }, groups: MAP.groups }, 'ppgdex-dsp.js', 10).length === 2);
  ok('a map with NO baseline behaves as before (un-subtracted, over-selects)', JSON.stringify(groupsForLine(MAP, 'ppgdex-dsp.js', 10)) === '[0,3]');
  /* THE MAP MUST BE STAMPED OVER THE FILES IT IS ABOUT, not only those some group attributed.
     Building the set from per-group attributions alone stamped ZERO sources whenever no group
     attributed a line, and every consumer then refused the map — fail-safe but silently useless.
     Caught on a 2-group probe in one second instead of after a ten-minute build; the baseline is the
     honest scope because it records every DSP the realm loaded, measured, before any group ran. */
  {
    const base = { 'a-dsp.js': [1, 2], 'b-dsp.js': [3] };
    const res = [{ files: { 'c-dsp.js': [9] } }, { files: {} }];
    const set = new Set(Object.keys(base));
    for (const r of res) for (const f of Object.keys((r && r.files) || {})) set.add(f);
    ok('the stamp set covers baseline files no group attributed', set.has('a-dsp.js') && set.has('b-dsp.js'));
    ok('…and still covers files a group DID attribute', set.has('c-dsp.js'));
    ok(
      '…so a run where nothing was attributed still stamps every DSP',
      (() => {
        const s2 = new Set(Object.keys(base));
        for (const r of [{ files: {} }]) for (const f of Object.keys(r.files)) s2.add(f);
        return s2.size === 2;
      })()
    );
  }
  ok('§1: the default --out IS the shared candidate mutation-map reads first', /tepna-mutation\/per-group\.json$/.test(mapCandidates(ROOT)[0]), mapCandidates(ROOT)[0]);

  /* checkpointDecision — a killed build resumes; a stale checkpoint is discarded, never trusted. */
  const CID = { sources: { 'a-dsp.js': 'AAA', 'b-dsp.js': 'BBB' }, tests: 'TTT', runner: 'RRR' };
  const cks = (over) => ({ identity: { ...CID, ...(over || {}) }, results: [], baseline: null });
  ok('checkpoint: none → fresh', checkpointDecision(null, CID).use === false);
  ok('checkpoint: unparseable shape → fresh', checkpointDecision({ nope: 1 }, CID).use === false);
  ok('checkpoint: no results array → fresh', checkpointDecision({ identity: CID }, CID).use === false);
  ok('checkpoint: no identity → fresh', checkpointDecision({ results: [] }, CID).use === false);
  ok('checkpoint: matching identity → resume', checkpointDecision(cks(), CID).use === true);
  ok('checkpoint: moved source → discard', checkpointDecision(cks({ sources: { 'a-dsp.js': 'OLD', 'b-dsp.js': 'BBB' } }), CID).use === false);
  ok('checkpoint: …saying the file moved', /a-dsp\.js changed/.test(checkpointDecision(cks({ sources: { 'a-dsp.js': 'OLD', 'b-dsp.js': 'BBB' } }), CID).reason));
  ok('checkpoint: different file set → discard', checkpointDecision(cks({ sources: { 'a-dsp.js': 'AAA' } }), CID).use === false);
  ok('checkpoint: moved suite → discard', checkpointDecision(cks({ tests: 'OLD' }), CID).use === false);
  ok('checkpoint: moved runner → discard', checkpointDecision(cks({ runner: 'OLD' }), CID).use === false);
  ok('checkpoint: null runner on either side → discard', checkpointDecision(cks({ runner: null }), CID).use === false);

  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && !has('--selftest')) {
  const jobs = Math.max(1, Number(opt('--jobs', String(Math.max(1, Math.min(16, cpus().length - 2))))) || 1);
  const limit = Number(opt('--limit', '0')) || 0;
  /* §1: the map's default home is the SHARED location — the exact first candidate
     `mutation-map.resolveMapPath` reads — so a map built anywhere serves every worktree.
     (The in-tree path was how a 1.76 MB map sat invisible to every sweep for three days.) */
  const out = opt('--out', mapCandidates(ROOT)[0]);
  mkdirSync(dirname(out), { recursive: true });
  const tmpDir = join(dirname(opt('--out', mapCandidates(ROOT)[0])), '.pgc-tmp'); /* beside the map it builds */
  mkdirSync(tmpDir, { recursive: true });

  let groups = listGroups();
  if (limit) groups = groups.slice(0, limit);
  console.log(`▸ per-group coverage — ${groups.length} group(s), ${jobs} worker(s)\n`);

  /* ── RESUME ────────────────────────────────────────────────────────────────────────────────
     A checkpoint beside the map holds { identity, baseline, results } — one entry per completed
     group, written atomically after each. On re-run the identity is verified before anything is
     reused: coverage is keyed on line numbers, so a source edit between the kill and the resume
     must discard the checkpoint, not poison the map with stale attributions. */
  const ckptPath = join(tmpDir, 'checkpoint.json');
  const ckptIdent = buildIdentity(ROOT, DSP_FILES);
  let ckpt = null;
  try {
    ckpt = JSON.parse(readFileSync(ckptPath, 'utf8'));
  } catch {
    ckpt = null; /* absent or unparseable → fresh run; an unparseable checkpoint is discarded, never half-trusted */
  }
  const ckDec = checkpointDecision(ckpt, ckptIdent);
  const doneIdx = new Set();
  let results = [];
  let baseline = null;
  let resumed = false;
  if (ckDec.use) {
    for (const r of ckpt.results) {
      results.push(r);
      doneIdx.add(r.index);
    }
    baseline = ckpt.baseline;
    resumed = true;
    console.log(`  ↻ resuming checkpoint: ${results.length} group(s) already covered, ${groups.length - results.length} to go`);
  } else if (ckpt) {
    console.log(`  checkpoint present but unusable (${ckDec.reason}) — starting fresh`);
  }
  /* Atomic write: temp file + rename, so a kill mid-write never leaves a half-written checkpoint
     for the next run to half-trust. */
  const writeCkpt = () => {
    const tmp = ckptPath + '.tmp';
    writeFileSync(tmp, JSON.stringify({ identity: ckptIdent, baseline, results }));
    renameSync(tmp, ckptPath);
  };

  /* BASELINE FIRST — the load-time coverage every group pays. `--group-index=999999` matches no
     group, so zero group bodies run while every DSP is still loaded. If it fails we do NOT subtract:
     an un-subtracted map over-selects, which costs time; a wrongly-subtracted one under-selects,
     which skips tests that would have killed mutants. Skipped on resume — the checkpoint already
     holds the baseline it was measured under. */
  if (!resumed) {
    console.log('  measuring load-time baseline (no group executes)…');
    const baseRes = await coverOne(999999, tmpDir);
    baseline = baseRes.unknown ? null : baseRes.files;
    if (!baseline) console.log(`  ⚠ baseline FAILED (${baseRes.reason}) — not subtracting; the map will over-select (safe, slower).`);
    else
      console.log(
        `  baseline: ${Object.entries(baseline)
          .map(([f, l]) => f.replace('-dsp.js', '') + ' ' + l.length)
          .join(' · ')}\n`
      );
  } else if (baseline) {
    console.log(
      `  baseline (from checkpoint): ${Object.entries(baseline)
        .map(([f, l]) => f.replace('-dsp.js', '') + ' ' + l.length)
        .join(' · ')}\n`
    );
  }
  const baseSets = {};
  for (const f of Object.keys(baseline || {})) baseSets[f] = new Set(baseline[f]);

  let done = results.length;
  const queue = groups.filter((g) => !doneIdx.has(g.index));
  const t0 = Date.now();
  const worker = async () => {
    for (;;) {
      const g = queue.shift();
      if (!g) return;
      const r = await coverOne(g.index, tmpDir);
      if (!r.unknown && r.files) {
        // Attributable = what this group added OVER the load-time baseline. See groupsForLine.
        for (const f of Object.keys(r.files)) {
          const b = baseSets[f];
          if (b) r.files[f] = r.files[f].filter((l) => !b.has(l));
          if (!r.files[f].length) delete r.files[f];
        }
      }
      results.push({ ...r, title: g.title, tag: g.tag });
      done++;
      writeCkpt(); /* checkpoint every completed group — a kill loses at most the in-flight ones */
      if (done % 10 === 0 || done === groups.length) {
        const el = Math.round((Date.now() - t0) / 1000);
        console.log(`  ${done}/${groups.length}  (${el}s elapsed)`);
      }
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  results.sort((a, b) => a.index - b.index);

  const unknown = results.filter((r) => r.unknown);
  /* ── STAMP IT, OR A LATER SWEEP CANNOT TELL WHETHER IT STILL APPLIES ───────────────────────────
     This record used to be written with `generated: null` and no hashes at all, which made a stale
     map indistinguishable from a fresh one. That asymmetry matters: an ABSENT map costs time (the
     consumer falls back to the tag filter), while a PRESENT, STALE map selects groups that do not
     execute the mutant's line — and a mutant no test executes SURVIVES. Staleness therefore
     manufactures findings, arriving disguised as a speedup.
     A map is a function of LINE NUMBERS, and lines move for reasons as trivial as a comment: #1422
     inserted 16 comment lines into oxydex-dsp.js and shifted everything below line 1023. The suite
     hash is in there too because the map's values are group INDICES — insert a group and every
     later index shifts, which no per-file source hash would catch. */
  /* STAMP THE FILES THE MAP IS ABOUT, NOT ONLY THE ONES SOME GROUP HAPPENED TO ATTRIBUTE.
     The first version built this set from `r.files` alone — the per-group attributions — so a run in
     which no group attributed a line stamped ZERO sources, and `verifyFor` then refused every file:
     fail-safe, but silently useless, and the map gave no clue why. Caught on a 2-group probe that
     wrote `identity.sources = {}` in one second rather than after a ten-minute build.
     The BASELINE is the honest scope: it records every DSP the realm loaded, measured, before any
     group ran. Union it with the attributions so a file that IS covered is never missed either. */
  const mapped = new Set(Object.keys(baseline || {}));
  for (const r of results) for (const f of Object.keys((r && r.files) || {})) mapped.add(f);
  const identity = buildIdentity(ROOT, [...mapped]);
  if (!Object.keys(identity.sources).length) console.log('  ⚠ NO SOURCE FILES STAMPED — every consumer will refuse this map. It is not usable for selection.');
  const map = {
    generated: new Date().toISOString(),
    identity,
    totalGroups: results.length,
    unknownGroups: unknown.length,
    baselineSubtracted: !!baseline,
    baseline: baseline || null,
    groups: results
  };
  writeFileSync(out, JSON.stringify(map));
  rmSync(tmpDir, { recursive: true, force: true });

  console.log(`\n✓ wrote ${out}`);
  if (unknown.length) {
    console.log(`  ⚠ ${unknown.length} group(s) produced NO usable coverage. They are marked unknown and`);
    console.log('    every consumer must select them for EVERY line — fail-closed, so they cost time, not blindness.');
    for (const u of unknown.slice(0, 8)) console.log(`      · [${u.index}] ${String(u.title).slice(0, 60)} — ${u.reason}`);
  }
  const covered = results.filter((r) => !r.unknown && r.files && Object.keys(r.files).length);
  console.log(`  ${covered.length}/${results.length} group(s) execute at least one DSP line.`);
}
