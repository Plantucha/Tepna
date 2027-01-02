#!/usr/bin/env node
/*
 * run-tests.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 */
/* ════════════════════════════════════════════════════════════════════════
   tests/run-tests.mjs — headless CI runner for the Tepna suite
   ────────────────────────────────────────────────────────────────────────
   Runs the SAME assertions as Dex-Test-Suite.html, with no browser, so
   GitHub Actions (or `node tests/run-tests.mjs` locally) can gate merges —
   the JS analogue of `python3 -m pytest`. Exit code 0 = all green, 1 = a
   failing assertion, 2 = a load/setup error. Zero npm dependencies: the
   browser modules are loaded into a `vm` sandbox with minimal window/
   document/localStorage shims.
   ════════════════════════════════════════════════════════════════════════ */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  classify as rebaseClassify,
  parsePorcelain as rebaseParsePorcelain,
  classifyStamps as rebaseClassifyStamps,
  duplicateLedgerKeys as rebaseDuplicateLedgerKeys,
  generatedSet as rebaseGeneratedSet,
  docsOutputFromText as rebaseDocsOutputFromText,
  quotedVerdictKeys as rebaseQuotedVerdictKeys,
  parseOwnedListing as rebaseParseOwnedListing,
  classifyOwnedFixtures as rebaseClassifyOwnedFixtures,
  unrestoredFrom as rebaseUnrestoredFrom,
  heldGoldens as rebaseHeldGoldens,
  resolvePlan as rebaseResolvePlan,
  rebuildAdvice as rebaseRebuildAdvice,
  driveRebaseStops as rebaseDriveStops,
  trackedOracle as rebaseTrackedOracle,
  corpusOracle as rebaseCorpusOracle,
  staleStamps as rebaseStaleStamps,
  carryBranchRecords as rebaseCarryBranchRecords,
  unexaminedBackstop as rebaseUnexaminedBackstop
} from '../tools/rebase-safe.mjs';
/* AND THIS IMPORT IS ITSELF AN ASSERTION. `tools/pr-compliance.mjs` ended in a bare
   `process.exit(main())`, so importing it ran the whole gate and exited the importer before the
   import resolved — measured 2026-10-20. An unguarded entry takes this SUITE down, loudly, which is
   the right failure for a module whose exported surface other tools now depend on. */
import { extractVerdicts as prExtractVerdicts, QUEUE_BRANCH_PREFIX as PC_QUEUE_BRANCH_PREFIX, queueBatch as pcQueueBatch } from '../tools/pr-compliance.mjs';
import { decide as landDecide, requiredContexts as landRequired } from '../tools/land-pr.mjs';
import { corpusSearch, ownedListing as regenOwnedListing } from '../tools/regen-goldens-core.mjs';
import { dropCallerGitEnv, withoutCallerGitEnv } from '../tools/git-env.mjs';
import {
  classify as qdClassify,
  pick as qdPick,
  classifyAll as qdClassifyAll,
  reportExit as qdReportExit,
  attention as qdAttention,
  kodiakConfigSaysUnarmed as qdKodiakConfig,
  drainOwnerFrom as qdDrainOwner,
  staleRequiredRuns as qdStaleRuns,
  runIdFromUrl as qdRunIdFromUrl,
  redLedger as qdRedLedger,
  readChecks as qdReadChecks,
  readQueuedPages as qdReadQueuedPages,
  AWAITING_MIN as QD_AWAITING_MIN,
  LIST_CAP as QD_LIST_CAP,
  DRAIN_EVIDENCE_H as QD_DRAIN_EVIDENCE_H,
  dirtyVerdict as qdDirtyVerdict,
  parseMergeTree as qdParseMergeTree,
  probeMerge as qdProbeMerge,
  unexpandedRuns as qdUnexpandedRuns,
  unclaimableRuns as qdUnclaimableRuns,
  poolPend as qdPoolPend,
  IDLE_MIN as QD_IDLE_MIN,
  STARVED_MIN as QD_STARVED_MIN,
  UNEXPANDED_MIN as QD_UNEXPANDED_MIN,
  STALE_QUEUED_H as QD_STALE_QUEUED_H,
  requiredContexts as qdRequired
} from '../tools/queue-doctor.mjs';
import {
  classify as pwClassify,
  cleanWorktree as pwCleanWorktree,
  plan as pwPlan,
  runIdOf as pwRunIdOf,
  landingPage as pwLandingPage,
  preconditionState as pwPreconditionState,
  blockedPage as pwBlockedPage,
  signature as pwSignature,
  act as pwAct,
  freshAlerts as pwFreshAlerts,
  journalText as pwJournalText,
  parseResidueFixed as pwParseResidueFixed,
  planClosures as pwPlanClosures,
  newestMerges as pwNewestMerges,
  MERGED_SCAN as pwMergedScan,
  MERGED_WINDOW as pwMergedWindow,
  QUEUE_BRANCH_PREFIX as PW_QUEUE_BRANCH_PREFIX,
  queueBotOf as pwQueueBotOf,
  closureWaitsOn as pwClosureWaitsOn,
  residuePrInFlight as pwResiduePrInFlight,
  planWakes as pwPlanWakes,
  parseBirds as pwParseBirds,
  closeRowsText as pwCloseRowsText,
  closureBody as pwClosureBody,
  fallbackDrift as pwFallbackDrift,
  FALLBACK_REQUIRED as PW_FALLBACK,
  CAP as PW_CAP,
  REGEN_REQUEUES_PER_HEAD as PW_REGEN_REQUEUES,
  KODIAK_IDLE_MIN as PW_IDLE_MIN,
  STALE_PENDING_MIN as PW_STALE_MIN,
  HOLD_LABEL as PW_HOLD_LABEL
} from '../tools/pr-walker.mjs';
import { classify as commitShape, classifyRootAdd as commitShapeRootAdd, KNOWN_ROOT_ZERO_BYTE as commitShapeBaseline } from '../tools/commit-shape.mjs';
import { parseStamps as tpParseStamps, STAMP_ROOTS as TP_ROOTS, STAMP_FILES as TP_FILES, rootAccepts as tpRootAccepts, sha12 as tpSha12 } from '../tools/table-provenance-core.mjs';
import { docsConstantsPins, pinnedByDocsConstants, resolveSourcedClaim } from '../tools/claim-source.mjs';
import * as claimSource from '../tools/claim-source.mjs';
import * as verifiedByCore from '../tools/verified-by-core.mjs';
import { CHECKS as DOCS_CONSTANTS_CHECKS } from '../tools/docs-constants.mjs';
import * as probeEquivalence from '../tools/probe-equivalence.mjs';
import * as adoptionDelta from '../tools/mutation-adoption-delta.mjs';
import { elementBlocks, stripElement, stripTags } from '../tools/strip-markup.mjs';
/* The node-lane dissent core, imported so the suite can hold the BROWSER lane's labelling
   (`consensus-dissent.js`) equal to it. Two lanes name the same five abstentions or the suite reds —
   row 2026-11-05-the-two-bundle-workers-still-discard-the-polarity-return. */
import { DISSENT_SHAPES as CORE_DISSENT_SHAPES, dissentOf as coreDissentOf } from '../tools/consensus-dissent-core.mjs';
import * as argvReads from '../tools/argv-reads.mjs';
import { checkLooseArgv, isCliEntry } from '../tools/argv-guard.mjs';
import * as corpusReads from '../tools/corpus-reads.mjs';
import * as trioNightsMod from '../tools/trio-eligible-nights.mjs';
import { TRIO_REL, readFoldIndex } from '../tools/trio-fold-index.mjs';
import * as foldGenMod from '../tools/fold-generation.mjs';
import * as argvSurvey from '../tools/argv-survey.mjs';
import * as importerFlagProbe from '../tools/importer-flag-probe.mjs';
import * as YieldPin from '../tools/treatment-response-yield-pin.mjs';
import * as captureRecapture from '../tools/capture-recapture.mjs';
import { estimate as beatCrEstimate, estSummary as beatCrSummary } from '../tools/beat-capture-recapture.mjs';
import { attenuateAndRecover, buildTemplate as beatBuildTemplate } from '../tools/beat-injection-recovery.mjs';
import * as deviceStability from '../tools/device-stability.mjs';
import * as beatCorrespondence from '../tools/beat-correspondence.mjs';
import * as circularStats from '../tools/circular-stats.mjs';
import { captureChild, firstFolderLine, lateDeclarationCount, suiteVerdict, undecidedChildren, undeclaredSkipCount, unionVerdict } from '../tools/run-tests-verdict.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { basename, dirname, join, resolve } from 'node:path';
import vm from 'node:vm';
import { spawnSync, execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { autoJobsHere } from './auto-jobs.mjs';
/* Node-only handles for the `tools · wt-done · self-match` gate: it drives `usersOfPath`
   against a SYNTHETIC /proc, so it needs real fs/os/path plus the tool. The browser lane
   skips the group rather than receiving these. */
import * as _nodeCrypto from 'node:crypto';
import * as _nodeFs from 'node:fs';
import * as _nodeOs from 'node:os';
import * as _nodePath from 'node:path';
import * as _wtDone from '../tools/wt-done.mjs';
import { rootTrackedFiles, walkRepoPaths, walkRepoPathsAll } from './docs-ledger-fs.mjs';
import { lateDeclarations, planShards, partitionViolations, readTimings } from './shard-plan.mjs';
/* THE ONE LEXER, handed to the suite rather than re-implemented in it. `tests/dex-tests.js` asserts
   the three-class partition and the comment projection `verdict-adoption.mjs` gates on; the browser lane
   cannot load a module path, so the group there skips by name. */
import * as jsLex from '../tools/js-lex.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

/* Corpus root (G1 · EFFICIENCY-AUDIT-FINDINGS-2026-07-12). The raw recordings under uploads/ are
   GITIGNORED (personal medical data), so a fresh clone — CI, and the worktree CLAUDE.md §👥 mandates —
   simply does not have them, and every leg that needs one degrades to a ⊘ SKIP. A skip is neither pass
   nor fail, so the gate goes GREEN having never run them: measured, CI verifies 2087 assertions and
   10 of 23 GATE-B fixtures where a full-corpus run does 2107 and 23/23.
   DEX_UPLOADS=<path> points the runner at a real corpus (e.g. the main checkout's uploads/ from inside
   a worktree), so the mandated workflow can run the gate it claims to run. It is ALSO how you reproduce
   CI's exact coverage locally — point it at a dir holding only the tracked fixtures. */
const UPLOADS = process.env.DEX_UPLOADS ? resolve(process.env.DEX_UPLOADS) : join(ROOT, 'uploads');
/* AN INPUT IS A SEARCH OVER THE RAILS, NEVER ONE PATH — `FIXTURE-CORPUS-REACHABILITY`'s own search
   order, applied PER FILE instead of once per run. `corpusSearch` picks the first rail that exists as a
   DIRECTORY, which is the right answer for a whole-corpus consumer and the wrong one here: a recording
   is gitignored and lives only in the corpus, while a COMMITTED input (`tools/make-synthetic-edf.mjs`,
   `tools/gen-maskoff-twin.mjs`) is a repo artifact that lives only in a checkout — so whichever rail
   wins the directory test hides the other half. Measured 2026-10-19 with
   `DEX_UPLOADS=/srv/data/tepna-corpus/uploads`, the canonical corpus root: the CPAPDex measured-window
   group RED on its own "present in every environment" message, and in a worktree the stored-`.dat`
   equiv leg read as absent because a worktree's `uploads/` holds no gitignored symlink.
   The rail LIST is single-sourced from `corpusSearch`, so the two halves of the fixture workflow cannot
   drift apart. `UPLOADS` — the one rail this runner resolved against until today — stays at the HEAD of
   it, so every input that resolves today resolves to the same bytes tomorrow and the change is a
   widening only; the remaining rails are `corpusSearch`'s, in its order. The FIXTURE rail is untouched:
   an answer key is always `ROOT/uploads`. */
/* `--first-folder-only` KEEPS THE SEARCH IN THE FIRST RAIL (board #32612, #32613). An empty DEX_UPLOADS
   looks like a run with no corpus, but each absent input then goes to the next rail, and the links of
   the primary checkout's `uploads/` lead to a network mount. With the mount away, a test run waited there.
   The default stays the full search. INPUT_SEEN holds the answer for each input the run looked for, so
   the report can say how many were absent: such a run is no full pass. */
const FIRST_FOLDER_ONLY = process.argv.slice(2).some((a) => /^--?first-folder-only$/i.test(a));
const INPUT_RAILS = [UPLOADS, ...(FIRST_FOLDER_ONLY ? [] : corpusSearch(ROOT).candidates.map((c) => c.dir))].filter((d, i, a) => a.indexOf(d) === i);
const INPUT_SEEN = new Map();
function inputPath(name) {
  for (const rail of INPUT_RAILS) {
    const p = join(rail, name);
    if (existsSync(p)) {
      INPUT_SEEN.set(name, true);
      return p;
    }
  }
  INPUT_SEEN.set(name, false);
  /* No rail holds it: name the rail this runner has always used, so an "absent" message still says
     where the file was looked for. */
  return join(UPLOADS, name);
}

/* The declared skip budget (G1). Missing/corrupt file → an EMPTY allow-list, which means every skip is
   undeclared and the run reds — deliberately fail-closed: a lost allow-list must not silently re-open
   the door it was added to close. */
const EXPECTED_SKIPS = (() => {
  try {
    return JSON.parse(readFileSync(join(__dirname, 'expected-skips.json'), 'utf8'));
  } catch (_) {
    return { allow: [] };
  }
})();
const require = createRequire(import.meta.url);
// shared with verify-manifest.mjs + verify-provenance.html — one projection, three consumers
const ManifestGate = require(join(ROOT, 'manifest-gate.js'));
// P3 — reassemble the per-app provenance/ fragments into the combined ledger shapes dex-tests.js parses.
const ProvenanceLedger = require(join(ROOT, 'provenance-ledger.js'));
// ESM-MIGRATION Phase 2 — classic-load ESM co-load modules (a converted DSP) into the shared vm realm.
const DexBuild = require(join(ROOT, 'tools', 'build-core.js'));

const C = { reset: '\x1b[0m', red: '\x1b[31m', green: '\x1b[32m', dim: '\x1b[2m', bold: '\x1b[1m', yellow: '\x1b[33m', cyan: '\x1b[36m' };
const paint = (s, c) => (process.stdout.isTTY ? c + s + C.reset : s);

/* ════ EVERY TOKEN THIS RUNNER READS, IN ONE TABLE — AND A REFUSAL FOR THE REST ═══════════════════
   Row 2026-11-08-release-and-run-tests-never-call-the-argv-guard. Each flag below was read by its own
   hand-rolled regex and nothing held the SET, so a token no regex matched was indistinguishable from
   an absent one: `node tests/run-tests.mjs --help` ran the whole suite, and a mistyped `--grup=oxydex`
   ran it too, 20 minutes of work reported as a clean green over a filter the caller never got.
   `checkArgv` cannot judge this grammar — it refuses the joined `--flag=value` form, which is this
   runner's own idiom (`--shard=1/6` is what CI's matrix passes) — so `checkLooseArgv` does, and the
   table is the single declaration both it and `--help` read. A new flag goes HERE first; a read with
   no row refuses the flag it reads. ════ */
const RUN_TESTS_FLAGS = [
  { names: ['group', 'g', 'only'], value: 'required', help: '<pat>      only matching groups (comma = OR) — a dev convenience, never the gate' },
  { names: ['group-index'], value: 'required', help: '<n[,n]>    groups by 0-based declaration index' },
  { names: ['shard'], value: 'required', help: '<i/N>      shard i of N; the union of all N IS the full gate' },
  { names: ['jobs', 'job'], value: 'optional', valuePattern: /^(\d+|auto)$/i, help: '[N|auto]   fork N children over the shard plan CI uses' },
  { names: ['interval-coverage'], value: 'required', help: '<out.json> per-group interval coverage via the V8 inspector' },
  { names: ['json'], help: '           machine-readable results instead of the human report' },
  { names: ['list'], help: '           declare every group, execute none' },
  { names: ['timings', 'timing'], help: '           report the slowest groups' },
  { names: ['quiet', 'q'], help: '           failures only (the default under CI)' },
  { names: ['verbose', 'no-quiet'], help: '           the whole tree, even under CI' },
  { names: ['no-progress'], help: '           no live progress line' },
  { names: ['first-folder-only'], help: 'look for inputs in DEX_UPLOADS (or uploads/ of this checkout) only — never the full gate' },
  { names: ['verify-drafts'], help: "           run the draft-surface verifier in this suite's realm" },
  { names: ['help', 'h'], help: '           this list' }
];
if (isCliEntry(import.meta.url)) {
  /* `tests/dex-tests.js` runs `git init` in scratch trees and cannot import the helper, because a browser
     loads it also. With a `GIT_DIR` of the caller, those calls would write to the repository of the caller. */
  dropCallerGitEnv();
  const rtArgv = process.argv.slice(2);
  const spell = (f) => f.names.map((n) => (n.length === 1 ? '-' : '--') + n).join('/');
  if (rtArgv.some((a) => /^--?h(elp)?$/i.test(a))) {
    console.log('usage: node tests/run-tests.mjs [flags]      # with no flag: the whole suite, which IS the gate');
    for (const f of RUN_TESTS_FLAGS) console.log('  ' + spell(f).padEnd(26) + f.help);
    console.log('  DEX_GROUP / DEX_SHARD / DEX_JOBS / DEX_TIMINGS / DEX_PROGRESS carry the same values.');
    process.exit(0);
  }
  const rtCheck = checkLooseArgv(rtArgv, RUN_TESTS_FLAGS);
  if (!rtCheck.ok) {
    console.error('✗ tests/run-tests.mjs: ' + rtCheck.reason);
    console.error('  accepted: ' + RUN_TESTS_FLAGS.map(spell).join(' '));
    console.error('  NO group ran — this is a usage error (exit 2), not a failing suite (exit 1).');
    process.exit(2);
  }
}

/* Section filter (SECTION-SCOPED-RUNS 2026-07-01): `node tests/run-tests.mjs --group=oxydex`
   (aliases -g / --only, or the DEX_GROUP env var) runs ONLY the groups whose title/tag match
   (comma = OR, regex-or-substring, via the shared dexGroupMatcher). A filtered run is a DEV
   CONVENIENCE, never the canonical CI gate — it prints a loud banner and the unfiltered run stays
   the merge gate. */
const GROUP_FILTER = (() => {
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    const m = a[i].match(/^--?(?:group|g|only)=(.+)$/i);
    if (m) return m[1];
    if (/^--?(?:group|g|only)$/i.test(a[i]) && a[i + 1]) return a[i + 1];
  }
  return process.env.DEX_GROUP || process.env.DEX_GROUPS || '';
})();

/* CI shard (CI-SHARDING): `node tests/run-tests.mjs --shard=1/4` (or DEX_SHARD=1/4) runs one shard of
   N — 1-based on the CLI (`1/4`..`4/4`) because a CI matrix reads naturally 1-based; converted to
   0-based for dexShardSelector. Unlike --group, a sharded run IS part of the canonical gate: every
   group lands in exactly one shard, so the union of all N shards is the full suite (proven by
   tests/verify-shard-union.mjs, which CI runs).

   ⚠️ THIS COMMENT USED TO SAY "DECLARATION INDEX ≡ (shard-1) mod N" AND THAT HAS BEEN FALSE SINCE
   CI-SHARDING added tests/shard-plan.mjs. The assignment is an LPT bin-pack over measured per-group
   times (see :3104 — `planShards(inv, readTimings(), SHARD.total)`), and round-robin was replaced
   precisely because it was badly unbalanced here. The stale text cost real diagnosis time on
   2026-10-05: a shard-imbalance investigation was opened against "assignment by declaration index",
   which is not what the code does. A comment describing a superseded mechanism is worse than none —
   it reads as documentation and answers a question nobody can otherwise check cheaply. */
const SHARD = (() => {
  const a = process.argv.slice(2);
  let raw = '';
  for (let i = 0; i < a.length; i++) {
    const m = a[i].match(/^--?shard=(.+)$/i);
    if (m) raw = m[1];
    else if (/^--?shard$/i.test(a[i]) && a[i + 1]) raw = a[i + 1];
  }
  raw = raw || process.env.DEX_SHARD || '';
  if (!raw) return null;
  const m = String(raw).match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!m) {
    console.error(`✗ bad --shard "${raw}" — want i/N, 1-based (e.g. 1/4)`);
    process.exit(2);
  }
  const index = Number(m[1]) - 1,
    total = Number(m[2]);
  if (total < 1 || index < 0 || index >= total) {
    console.error(`✗ bad --shard "${raw}" — need 1 ≤ i ≤ N`);
    process.exit(2);
  }
  return { index, total, label: `${index + 1}/${total}` };
})();

/* ── PROGRESS + ETA ─────────────────────────────────────────────────────────────────────────
   The full suite runs >10 min and a filtered one can still take minutes (`--group=clock` is 58
   groups / 853 assertions / 295 s), and until now it printed NOTHING until it was done. That is
   not merely unfriendly: with no measured figure to hand, waiting gets estimated by guess, and a
   guess of "10–15 min" was published here against a true 78 min.

   The denominator is REAL, not a mean: `tests/group-timings.json` carries per-group wall times, so
   the ETA is the sum of the times of the groups still to run. Where a group is absent from that
   file (new, or renamed) it falls back to the observed mean and the line says `~` so the reader
   knows which number they are looking at.

   ⚠️ Matching is by TITLE only — the timings file stores no tags — so a tag-scoped filter may plan
   against a superset. It over-estimates in that case, which is the harmless direction.

   Goes to STDERR so TAP/log parsers on stdout are untouched, and is OFF under CI (hundreds of
   lines) — `--no-progress` disables it locally. */
function progressReporter() {
  let plan = null;
  try {
    /* 🔴 THE DENOMINATOR IS THE EXECUTED SET, NOT THE TIMINGS FILE. The first version planned by
       matching `group-timings.json` TITLES, but selection also matches TAGS — so `--group=clock`
       planned 36 groups while 58 actually ran, and the line read `[55/36]`. A progress counter whose
       numerator can exceed its denominator is not merely ugly: the ETA derived from it is wrong by
       the same ratio, and it is wrong in the optimistic direction.

       `listOnly` declares every group WITHOUT executing any (each body is skipped, so it costs
       ~0.1 s), and it carries the TAG — so applying the real matcher to it yields exactly the set
       `onGroup` will fire for. The timings file is then used only for the per-group COST, which is
       what it is actually authoritative about; a group missing from it falls back to the mean of the
       ones present. */
    const { runDexTests: _list, dexGroupMatcher } = createRequire(import.meta.url)(join(ROOT, 'tests/dex-tests.js'));
    const raw = JSON.parse(readFileSync(join(ROOT, 'tests/group-timings.json'), 'utf8'));
    const match = GROUP_FILTER ? dexGroupMatcher(GROUP_FILTER) : null;
    const declared = _list({ listOnly: true }).groups;
    const selected = match ? declared.filter((g) => match(g.title, g.tag)) : declared;
    const known = selected.map((g) => raw.groups?.[g.title]).filter((x) => typeof x === 'number');
    const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
    const per = new Map();
    let total = 0;
    for (const g of selected) {
      const ms = typeof raw.groups?.[g.title] === 'number' ? raw.groups[g.title] : mean;
      per.set(g.title, ms);
      total += ms;
    }
    if (selected.length) plan = { per, total, count: selected.length, priced: known.length };
  } catch {
    plan = null; /* no list or no timings → running mean, and say so */
  }
  const t0 = Date.now();
  let done = 0;
  let plannedDone = 0;
  if (plan) {
    process.stderr.write(
      '  ⏱  plan: ' + plan.count + ' groups will run, ~' + (plan.total / 1000).toFixed(0) + 's' + (plan.priced < plan.count ? '  (' + (plan.count - plan.priced) + ' unpriced — mean used)' : '') + '\n'
    );
  } else {
    process.stderr.write('  ⏱  group plan unavailable — ETA will be a running mean\n');
  }
  const fmt = (x) => (!Number.isFinite(x) ? '?' : x >= 60 ? Math.floor(x / 60) + 'm' + String(Math.round(x % 60)).padStart(2, '0') + 's' : Math.round(x) + 's');
  return (G) => {
    done++;
    const elapsed = (Date.now() - t0) / 1000;
    let left = Number.NaN;
    let exact = false;
    if (plan) {
      plannedDone += plan.per.has(G.title) ? plan.per.get(G.title) : plan.total / Math.max(1, plan.count);
      /* Scale the remaining PLAN by how wrong it has been so far — the timings file is a hint from
         another machine, so trusting it unadjusted repeats the "78 min" error at group scale.
         ⚠️ BUT NOT FROM ONE SAMPLE. Unguarded, this divided a real elapsed by a 1 ms first group and
         printed `ETA 146m24s` for a run that took 5 — the same cold-sample error it exists to fix,
         re-created one level up. The correction only engages once enough of the plan has actually
         run to mean something, and is clamped: a hint that is out by more than 5x is not a hint
         worth scaling by. */
      const seen = plannedDone / Math.max(1, plan.total);
      let ratio = 1;
      if (seen >= 0.05 && elapsed > 2 && plannedDone > 0) {
        ratio = elapsed / (plannedDone / 1000);
        if (!Number.isFinite(ratio) || ratio <= 0) ratio = 1;
        ratio = Math.min(5, Math.max(0.2, ratio));
      }
      left = Math.max(0, ((plan.total - plannedDone) / 1000) * ratio);
      exact = plan.per.has(G.title);
    }
    process.stderr.write(
      '  [' +
        String(done).padStart(3) +
        (plan ? '/' + plan.count : '') +
        ']  ' +
        (G.ms >= 1000 ? String((G.ms / 1000).toFixed(1)) + 's' : String(G.ms) + 'ms').padStart(7) +
        '  ' +
        'elapsed ' +
        fmt(elapsed) +
        '  ' +
        (exact ? 'ETA ' : 'ETA ~') +
        fmt(left) +
        '  ' +
        String(G.title).slice(0, 58) +
        '\n'
    );
  };
}

/* `DEX_MUTATION_RUN=1` is set by tools/mutate.mjs and by nothing else. A mutant is in a `*-dsp.js`, and
   the built page is not rebuilt for it. So the groups that compare a fixture with the BUILT PAGE can kill
   no mutant, and on main the page is older than its source until the regen PR merges. They then red the
   clean baseline, and the sweep of OxyDex, PpgDex and ECGDex refused every night from 2026-12-22.
   Without the identity each such group skips by name. Nothing but a mutation run may set this. */
const MUTATION_RUN = process.env.DEX_MUTATION_RUN === '1';
/* Declared HERE and not in tests/expected-skips.json, because that list holds for the gate also, and the
   gate must red when it loses the identity of a built page. */
if (MUTATION_RUN)
  for (const app of ['OxyDex', 'ECGDex', 'PpgDex'])
    EXPECTED_SKIPS.allow = (EXPECTED_SKIPS.allow || []).concat({
      group: 'measurement · fixture code identity — committed ' + app + ' blocks name the SHIPPED bundle',
      test: app + '.html code identity readable',
      why: 'known-drift',
      detail: 'env.bundleCodeIdentity not wired'
    });
/* `DEX_PROGRESS=1` keeps the per-group stderr line under CI. tools/mutate.mjs sets it: its no-progress
   watchdog hears a mutant run only through these lines, because the results reach stdout in one
   write at the end (residue 2026-10-20-the-no-progress-bound-is-shorter-than-the-clean-run-it-guards). */
const PROGRESS = (process.env.DEX_PROGRESS === '1' || !process.env.CI) && !process.argv.slice(2).some((a) => /^--?no-progress$/i.test(a));

const SHOW_TIMINGS = process.argv.slice(2).some((s) => /^--?timings?$/i.test(s)) || !!process.env.DEX_TIMINGS;

/* --group-index=N[,M…] — execute EXACTLY these declaration indices, nothing else.
   `--group=` selects by title/tag substring-or-regex, which is right for a human and wrong for a
   machine: titles here contain regex metacharacters and commas (the filter's own OR separator), so
   a tool that enumerates groups and feeds them back cannot address one unambiguously. Indices are
   what `--list` already emits and what the shard planner already partitions on, so this reuses
   `dexShardSelector` rather than adding a second selection mechanism.
   Built for tools/per-group-coverage.mjs, which must run each group in isolation to learn which
   lines it executes — the per-test coverage MUTATION-PROGRAM-FOLLOWUPS §6 names as the prerequisite
   for test selection, and which tools/mutate.mjs §INCREMENTAL SWEEPS names as the reason a SURVIVED
   verdict cannot be soundly reused. */
const GROUP_INDICES = (() => {
  const a = process.argv.slice(2);
  const hit = a.find((s) => /^--?group-index(=|$)/i.test(s));
  if (!hit) return null;
  const raw = hit.includes('=') ? hit.split('=').slice(1).join('=') : a[a.indexOf(hit) + 1] || '';
  const idx = String(raw)
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 0);
  if (!idx.length) {
    console.error(`✗ bad --group-index "${raw}" — want one or more 0-based integers, e.g. 12 or 12,13`);
    process.exit(2);
  }
  return new Set(idx);
})();

/* --interval-coverage=<out.json> — per-group INTERVAL coverage via the V8 inspector
   (MUTATION-SUITE-FOLLOWUPS §3c). c8's per-group runs attributed ONLY the load-time baseline to the
   DSPs (188 of 494 groups read as executing nothing; six real kills were manufactured into
   survivors), and §3a proved the collected data cannot be re-interpreted around that. This changes
   what is COLLECTED: `Profiler.takePreciseCoverage` RESETS ON READ on this Node, so each snapshot IS
   an interval — take once after load and DISCARD (that is the baseline), run the group, take again:
   the second snapshot is the group's own execution with the baseline already gone.
   ⚠️ RESET-ON-READ MAKES THE COUNTER A SHARED, DESTRUCTIVE RESOURCE — never compose this flag with
   c8 or any other in-process coverage reader: whoever reads the interval consumes it, and c8 would
   then report whatever the last interval happened to contain, LOWER, without erroring. */
const INTERVAL_COV = (() => {
  const a = process.argv.slice(2);
  const hit = a.find((x) => /^--?interval-coverage(=|$)/i.test(x));
  if (!hit) return null;
  const raw = hit.includes('=') ? hit.split('=').slice(1).join('=') : a[a.indexOf(hit) + 1] || '';
  if (!raw) {
    console.error('✗ --interval-coverage needs an output path');
    process.exit(2);
  }
  return raw;
})();
let __covPost = null;
if (INTERVAL_COV) {
  /* ⚠️ PIN EVERY VM CONTEXT UNTIL THE FINAL TAKE — this is the §3 root cause, unified. V8 DROPS a
     script's coverage when its context is garbage-collected, and several groups build short-lived
     realms (a fresh co-load per group), so their entire execution vanished from c8 AND from the
     inspector takes alike: counts existed (a no-discard probe read maxCount 12) and the take
     reported the script ABSENT once the realm was collectable. Keeping a reference until after the
     take is the whole fix; the array is released immediately after the interval is written. */
  const __vm = await import('node:vm');
  const __keepAlive = [];
  globalThis.__covKeepAlive = __keepAlive;
  const __origCreate = __vm.default.createContext;
  __vm.default.createContext = function (...a) {
    const c = __origCreate.apply(this, a);
    __keepAlive.push(c);
    return c;
  };
  const { Session } = await import('node:inspector');
  const ses = new Session();
  ses.connect();
  __covPost = (method, params) => new Promise((resv, rej) => ses.post(method, params || {}, (e, r) => (e ? rej(e) : resv(r))));
  await __covPost('Profiler.enable');
  /* Started HERE — before any DSP loads — so the first take captures the entire load phase. */
  await __covPost('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
}

/** Offset-range V8 coverage → executed LINE set, per file under ROOT. Exported-shape helper kept
 *  local: paint outer-to-inner so a count-0 sub-block correctly unmarks its lines (an else-branch
 *  inside an executed function must not read as executed). Offsets are into the COMPILED source —
 *  `classicify` rewrites line contents in place, so when disk offsets disagree we re-derive the
 *  transformed text rather than mis-map. */
/* COUNT-DIFF MODE (§3d): the discard-take approach loses re-entries into pre-baseline vm scripts in
   this runner (measured: a no-discard take shows hrvdex maxCount 12 for a group whose interval take
   reports the script ABSENT — V8 counts the calls, the post-reset take drops the script). Instead of
   fighting that, run WITHOUT discard and subtract a once-measured BASELINE COUNT per line: the load
   phase is deterministic (§3a measured identical line sets across groups; counts inherit that), so
   `count > baselineCount` ⇔ the group itself executed the line. */
function intervalToCounts(v8result) {
  const files = {};
  for (const scr of v8result.result || []) {
    const url = String(scr.url || '');
    const p = url.startsWith('file://') ? url.slice(7) : url;
    if (!p.startsWith(ROOT) || !p.endsWith('.js') || p.includes('node_modules')) continue;
    let src;
    try {
      src = readFileSync(p, 'utf8');
    } catch {
      continue;
    }
    const ranges = [];
    let maxEnd = 0;
    for (const fn of scr.functions || [])
      for (const r of fn.ranges || []) {
        ranges.push(r);
        if (r.endOffset > maxEnd) maxEnd = r.endOffset;
      }
    if (!ranges.length) continue;
    if (maxEnd > src.length + 8) {
      try {
        src = DexBuild.classicify(src);
      } catch {}
    }
    const lineOfOffset = [];
    {
      let line = 1;
      for (let i = 0; i < src.length; i++) {
        lineOfOffset[i] = line;
        if (src[i] === '\n') line++;
      }
      lineOfOffset[src.length] = line;
    }
    ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    const lineCount = {};
    for (const r of ranges) {
      const a = lineOfOffset[Math.min(r.startOffset, src.length)] || 1;
      const b = lineOfOffset[Math.max(0, Math.min(r.endOffset - 1, src.length))] || a;
      for (let ln = a; ln <= b; ln++) lineCount[ln] = r.count;
    }
    const rel = p.slice(ROOT.length).replace(/^\/+/, '');
    files[rel] = lineCount;
  }
  return files;
}

function intervalToLines(v8result) {
  const files = {};
  for (const scr of v8result.result || []) {
    const url = String(scr.url || '');
    const p = url.startsWith('file://') ? url.slice(7) : url;
    if (!p.startsWith(ROOT) || !p.endsWith('.js') || p.includes('node_modules')) continue;
    let src;
    try {
      src = readFileSync(p, 'utf8');
    } catch {
      continue;
    }
    const ranges = [];
    let maxEnd = 0;
    for (const fn of scr.functions || [])
      for (const r of fn.ranges || []) {
        ranges.push(r);
        if (r.endOffset > maxEnd) maxEnd = r.endOffset;
      }
    if (!ranges.length) continue;
    if (maxEnd > src.length + 8) {
      try {
        src = DexBuild.classicify(src);
      } catch {
        /* keep disk source; worst case is a clipped tail line */
      }
    }
    const lineOfOffset = [];
    {
      let line = 1;
      for (let i = 0; i < src.length; i++) {
        lineOfOffset[i] = line;
        if (src[i] === '\n') line++;
      }
      lineOfOffset[src.length] = line;
    }
    /* outer-to-inner: wider ranges first, then nested overrides repaint. */
    ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    const lineCount = new Map();
    for (const r of ranges) {
      const a = lineOfOffset[Math.min(r.startOffset, src.length)] || 1;
      const b = lineOfOffset[Math.max(0, Math.min(r.endOffset - 1, src.length))] || a;
      for (let ln = a; ln <= b; ln++) lineCount.set(ln, r.count);
    }
    const rel = p.slice(ROOT.length).replace(/^\//, '');
    const lines = [...lineCount.entries()]
      .filter(([, c]) => c > 0)
      .map(([ln]) => ln)
      .sort((x, y) => x - y);
    if (lines.length) files[rel] = lines;
  }
  return files;
}

/* --quiet / -q (D3 · EFFICIENCY-AUDIT-FINDINGS-2026-07-12): collapse the full per-assertion tree —
   print a header + assertions ONLY for failing groups, and always a trailing FAILURES recap. A red
   run otherwise emits ~169 KB and names the failure once, mid-log, so `| tail` yields nothing
   actionable. Default-ON in CI (env CI); --verbose / --no-quiet forces the full tree even in CI. */
const QUIET = (() => {
  const a = process.argv.slice(2);
  if (a.some((s) => /^--?(verbose|no-quiet)$/i.test(s))) return false;
  if (a.some((s) => /^--?(quiet|q)$/i.test(s))) return true;
  return !!process.env.CI;
})();
/* --list: declare every group, execute NONE (inventory only, ~0 s) — the cheap input to the
   shard-partition proof. --json: emit machine-readable results instead of the human report; it is
   what verify-shard-union.mjs --deep diffs full-run vs shard-union with. */
/* --jobs=N (D1 · EFFICIENCY-AUDIT-FINDINGS-2026-07-12): fork N children over the SAME shard plan CI
   uses and merge their verdicts. The partition proof (tests/verify-shard-union.mjs) already guarantees
   the union of the shards IS the full gate, so this is the full gate — just on all your cores. The
   suite was still single-threaded locally (102 s on 1 of 6 cores) while CI finished in 78 s: your
   laptop was slower than CI at the same work. `--jobs` (or `npm run test:par`) closes that.
   N defaults to the CI shard count; --jobs=auto sizes to the CPU count and the free memory. */
const JOBS = (() => {
  const a = process.argv.slice(2);
  let raw = '';
  for (let i = 0; i < a.length; i++) {
    const m = a[i].match(/^--?jobs?=(.+)$/i);
    if (m) raw = m[1];
    else if (/^--?jobs?$/i.test(a[i])) raw = a[i + 1] && /^\d+$/.test(a[i + 1]) ? a[i + 1] : 'auto';
  }
  raw = raw || process.env.DEX_JOBS || '';
  if (!raw) return 0;
  if (/^auto$/i.test(raw)) return autoJobsHere(); /* CPU and free memory: tests/auto-jobs.mjs */
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`✗ bad --jobs "${raw}" — want a positive integer, or "auto"`);
    process.exit(2);
  }
  return n;
})();

const LIST_ONLY = process.argv.slice(2).some((s) => /^--?list$/i.test(s));
const AS_JSON = process.argv.slice(2).some((s) => /^--?json$/i.test(s));

/* ── 1 · build a browser-ish sandbox and load the real modules ───────────── */
function makeSandbox() {
  const noop = () => {};
  const el = () => ({
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    append: noop,
    removeChild: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop
  });
  const documentStub = {
    getElementById: () => null,
    createElement: el,
    createTextNode: () => ({}),
    querySelector: () => null,
    querySelectorAll: () => [],
    head: el(),
    body: el(),
    documentElement: el(),
    addEventListener: noop,
    readyState: 'complete'
  };
  const store = new Map();
  const localStorageStub = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.document = documentStub;
  sandbox.localStorage = localStorageStub;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.addEventListener = noop; // RENDER-HARNESS §RN: ECGScope._bindEvents calls window.addEventListener
  sandbox.removeEventListener = noop;
  /* CAPTURE-NIGHT-SEAL phase C — the Web APIs the in-page seal reader uses, lent from the host realm so
     the node lane runs night-seal.js for REAL on the committed vector (WebCrypto, DecompressionStream,
     TextEncoder/Decoder, atob, Response). Node ≥ 18 has them all as globals. Lent, not stubbed: a stub
     would make the reader's green a vacuous one. */
  for (const w of ['TextEncoder', 'TextDecoder', 'crypto', 'DecompressionStream', 'CompressionStream', 'Response', 'atob', 'btoa', 'Blob'])
    if (typeof globalThis[w] !== 'undefined' && sandbox[w] === undefined) sandbox[w] = globalThis[w];
  return vm.createContext(sandbox);
}

function loadInto(ctx, file) {
  const p = join(ROOT, file);
  if (!existsSync(p)) throw new Error('module not found: ' + file);
  // ESM-MIGRATION Phase 2: a converted co-load DSP (glucodex-dsp.js) ships top-level import/export the
  // shared vm realm can't eval. classicify() sheds the module syntax (the IIFE + window attaches remain),
  // so the DSP loads exactly as before. No-op on classic files, so it is safe to run on every module.
  const code = DexBuild.classicify(readFileSync(p, 'utf8'));
  /* ABSOLUTE path as the vm filename. V8 attributes coverage to this URL, and c8 keeps only files
     that resolve under the project root — with the RELATIVE name it kept none of them, so a coverage
     run reported on the harness and silently omitted every DSP it had just exercised. classicify()
     replaces line CONTENTS in place (^…$ with /gm), so line numbers still match the file on disk. */
  vm.runInContext(code, ctx, { filename: p });
}

/* ── 2 · gather sources (static checks) and fixtures (export completeness) ── */
const SHIPPED_INLINED = new Set(); // every .js the owned bundles inline — the lint's scope floor
/* Populated by readSources(); read by the drawn-axis consumer-population gate. See the block there. */
let TOOL_TEXTS = null;
let HOOK_TEXTS = null;
/* Populated by readSources(); read by any ban whose subject is a DEFECT SHAPE rather than a tools/
   convention. See the block there. */
let HARNESS_TEXTS = null;

function readSources() {
  const wanted = [
    'tools/regen-goldens.mjs', // §F1.5 — the dispatcher must keep naming every node with a regen path
    // The fold itself is gated by source scan: it routes the O2Ring finger pleth and owns the trio
    // completeness count, and neither is reachable by executing anything from here.
    'tools/trio-batch.mjs',
    /* The two night merges moved out of trio-batch on 2026-11-06 so a second tool could call them.
       `tests/trio-fold-merge-tests.mjs` executes them; the provenance-carry scan reads them here,
       because a fold drops every field its fresh object does not name and that is a TEXT property. */
    'tools/trio-fold-merge.mjs',
    /* CROSS-DEVICE-DRIFT-AND-CLOSURE §5 — `closeTriple` mirrors `fitClockClosure`'s tolerance rule
       because one is bundled and the other is not. Two copies of a threshold drift apart silently, so
       the closure-identity gate reads the rule out of BOTH files as text and compares them. */
    'tools/drift-report.js',
    /* KNOWN-CLOCK-FOLLOWUPS §3 — the drawn-axis refusal lives in this tool's CLI loop, not its exported
       surface, so it is gated as TEXT. Its PAT target is the Wellue finger PPG, the one device whose
       axis is drawn on every stream measured (20/20). */
    'tools/pat-host-offset.mjs',
    /* The cross-checkout guard is a process-level exit in this tool's preamble — it cannot be
       imported, so it is gated as TEXT. Every git call in the tool is bound to its own ROOT, so a
       future edit that resolves ROOT from the cwd instead would make the refusal unreachable and the
       tool would silently act on whichever tree you happen to stand in. */
    'tools/rebase-safe.mjs',
    /* The secret gate's argv guard and its scanner argv are read as TEXT as well as driven: the guard
       must sit INSIDE main() so an import judges nothing, and `--log-opts=` must have ONE spelling so
       the selftest drives the argv the scan actually runs. Neither is visible from the exports. */
    'tools/secret-scan.mjs',
    /* The §∅ pin-constant parity gate reads BOTH sides as text.  asks for exactly
       this — "that constant must be asserted equal to this one by a gate that has been shown to RED
       on a mismatch" — and a Python constant cannot be imported into the JS lane, so the pairing is
       necessarily a source scan. */
    'capture-host/writers.py',
    'capture-host/nightqc.py',
    'tools/regen-integrator-goldens.mjs',
    /* §4.3 — the §3.1 bootstrap exemption is a CONTRACT BETWEEN TWO FILES: this tool matches the
       §3.1 assertion's label to recognise a first-generation fixture. A rename in dex-tests.js would
       silently re-close the deadlock, so the label is read out of the tool as text and compared. */
    'tools/verify-fixtures.mjs',
    /* CLOCK-AXIS-AND-RENDER-SURFACE-FOLLOWUPS §3 — the cohort desat-recall matcher is implemented TWICE
       (cohort-regression.js + cohort-runner.html), independently, with the same [-10s,+60s] window. No
       executable entry spans both, so cross-site agreement is asserted by source scan (the DA-II §2.2
       DesSev pattern). MUST be listed in BOTH lanes: the browser lane's SOURCE_FILES needs the same two
       entries or the scan reads nothing there — exactly the motiondex-dsp.js hole noted in that file. */
    'cohort-regression.js',
    'cohort-runner.html',
    /* GBZ-1 — BOTH LANES OR NEITHER. `verify-provenance.html` composes the machine-readable
       verdict CLAUDE.md §🔏 tells every reader to use (`__gateA_ok` / `__gateB_ok`), and that
       composition is the half `pickProvenanceBanner` cannot see: the page decides an empty
       population, the banner only writes the sentence. Nothing imports a page, so the rule is read
       as TEXT. */
    'verify-provenance.html',
    /* CR-1 F2 — the headless driver's gate is read as TEXT, because the driver needs `playwright`
       and this checkout does not carry it. Listed in BOTH lanes; the browser lane's SOURCE_FILES
       carries the same entry, or the F2 legs there read nothing and the group reds on its own
       readability assertion instead of passing by silence. */
    'tools/cohort-runner-headless.mjs',
    'clock.js',
    'sq-table.js',
    'clock-seam.js',
    'radio-clock.js',
    'oxydex-util.js',
    'pulsedex-dsp.js',
    'oxydex-dsp.js',
    /* OXYDEX-ACCURACY-HARNESS: listed in BOTH lanes. The browser lane's SOURCE_FILES scans it, so
       readSources() must too — otherwise the id-emission ratchet sees a different `body` per lane
       and the undeclared baseline can't be equal in both (ct90 is name-referenced here). */
    'oxydex-accuracy.js',
    'hrvdex-dsp.js',
    'integrator-dsp.js',
    'ppgdex-dsp.js',
    'glucodex-dsp.js',
    'ecgdex-dsp.js',
    'ecgdex-cross.js',
    'oxydex-cross.js',
    'pulsedex-cross.js',
    'ppgdex-cross.js',
    'hrvdex-cross.js',
    'glucodex-cross.js',
    'motiondex-cross.js',
    'cpapdex-cross.js',
    'event-coupling.js', // §9.5 — pin its LCG multiply too (it carries the same 1103515245 clone)
    'crossnight-envelope.js',
    'integrator-app.js',
    'integrator-render.js',
    'integrator-report.js',
    'ecgdex-app.js',
    'ppgdex-app.js',
    'pulsedex-app.js',
    'pulsedex-render.js',
    /* MotionDex's APP, the last node app missing from either lane (2026-11-06). Every other node's
       `*-app.js` is listed in BOTH lanes; this one was in NEITHER, so a source-mirror assertion about
       the node's drop lane read nothing anywhere and passed VACUOUSLY — the same hole
       `motiondex-dsp.js` had above, one file later. Listed here and in Dex-Test-Suite.html's
       SOURCE_FILES together; both lanes or neither. */
    'motiondex-app.js',
    'motiondex-render.js',
    'motiondex-night-render.js',
    'motiondex-workstation.css',
    /* EEGDex's staging engine. Added with the file itself: the `no NEW unscannable source layer`
       ratchet exists precisely so a new runtime source cannot ship invisible to every lane, and it
       caught this one on its first build. */
    'eegdex-dsp.js',
    /* The shared raw device frame reader, read by EEGDex here and by PpgDex next. Listed in BOTH
       lanes with the file itself: `Dex-Test-Suite.html` keeps its own source list and its own env
       table, and a file in one lane only has a scan reading bytes in one realm and nothing in the
       other — measured four times now, most recently on EEGDex's own equivalence leg (#5053). */
    'muse-frame.js',
    /* The browser EDF+D writer behind the ECGDex and PpgDex "EDF" buttons, listed in BOTH lanes
       with the file itself. */
    'edf-writer.js',
    /* EEGDex's RENDER and APP, added with the files themselves and listed in BOTH lanes. Every other
       node's `*-render.js` / `*-app.js` is in both, and `motiondex-app.js` measured what one lane
       buys: a source-mirror assertion about the node read nothing anywhere and passed VACUOUSLY. */
    'eegdex-render.js',
    'eegdex-night-render.js',
    'eegdex-app.js',
    /* EEGDex's stage-formula FEATURE BLOCK, listed in BOTH lanes with the file itself. It is a port
       whose only guarantee is that it reproduces the numbers the coefficients were fitted on, so the
       lane that reads its TEXT and the lane that EXECUTES it are both load-bearing: the parity group
       below runs the module, and the source scans read it for the absence rule. */
    'eegdex-stage-features.js',
    /* EEGDex's stage-formula EVALUATOR, listed in BOTH lanes with the file itself, for the same
       reason as the feature block above: it reads the fit's coefficients out of a data file, so the
       lane that EXECUTES it holds the posteriors against the committed vector, and the lane that
       reads its TEXT holds its absence rule. */
    'eegdex-stage-model.js',
    /* EEGDex's stage NET, the node's second model, listed in BOTH lanes for the same two reasons
       as the formula's evaluator above: the lane that EXECUTES it holds its posteriors against the
       hand-off's own known answer, and the lane that reads its TEXT holds the absence rule it
       delegates. */
    'eegdex-stage-net.js',
    /* ECGDex's stage-formula FEATURE BLOCKS, listed in BOTH lanes with the file itself, for the reason
       EEGDex's block above is: it is a port whose only guarantee is that it reproduces the numbers the
       coefficients were fitted on, so the lane that reads its TEXT and the lane that EXECUTES it are
       both load-bearing — the parity group below runs the module, and the source scans read it for the
       absence rule. */
    'ecgdex-stage-features.js',
    /* THE ENGINE OF A STAGE-FORMULA MODEL FILE, node-agnostic, in BOTH lanes for the same reason:
       the parity group RUNS it over the shipped ECG coefficients, and the source scans read its TEXT
       for the absence rule. It holds the ONLY copy of `prepare`, `pfeat55` and `softmax` since
       2026-11-30, and the group below reads the TEXT of `eegdex-stage-model.js` to assert that no
       second copy came back — a leg that needs both files in THIS lane. */
    'stage-formula.js',
    'hrvdex-app.js',
    'oxydex-app.js',
    'oxydex-render.js',
    'oxydex-fusion.js',
    /* DEEP-SCOUT-HOLLOW-GATES-FOLLOWUPS §AD — the ANALYSIS lane's two OxyDex consumers, read by the
       'no bare OxyDex._bare helper' scan. Neither file's TEXT was loaded in either lane, which is why a
       bare `processNight(...)` in both went unseen after the back-compat global spray was removed. */
    /* BLANK-ON-PRINT-FLEET §3 — the entrance-guard parity gate reads BOTH: the required selector
       set is DERIVED from ans-design.css's from-opacity:0 keyframes, so a newly-animated selector
       fails until it is guarded. Must be listed in BOTH lanes or the scan reads nothing in one. */
    'ans-design.css',
    'capture-host/monitor.html',
    'entrance-guard.js',
    'nsrr-adapter.js',
    'odi-bias-analysis.js',
    'dex-escape.js',
    'dex-forget.js',
    'dex-actions.js',
    'dex-profile.js',
    // FIXTURE-VERIFICATION-GATE §2 — the fixture-verification group SCANS these two. build.mjs must
    // NEVER write `verifiedUnder` (it does not run the app, so it cannot know that a fixture still
    // reproduces — auto-writing that claim is exactly how a stale GlucoDex fixture shipped to users).
    // verify-fixtures.mjs is the only tool allowed to author it, and only after a green real run.
    'tools/build.mjs',
    'tools/verify-fixtures.mjs',
    /* REGEN-CORPUS-PATH-FOLLOWUPS §3.4 — the corpus-resolution scan reads the WHOLE regen family plus
       verify-fixtures above. These two tools are the write half and the verify half of one workflow and
       they silently disagreed about where uploads/ is; a scan that covered only the core would miss a
       per-node tool that re-hardcodes the path, which is exactly how the divergence arose. Listed in
       BOTH lanes — the browser lane fetches the same set or the scan reads nothing there. */
    'tools/regen-goldens-core.mjs',
    'tools/regen-oxydex-goldens.mjs',
    'tools/regen-ecgdex-goldens.mjs',
    'tools/regen-ppgdex-goldens.mjs',
    'tools/regen-pulsedex-goldens.mjs',
    'tools/regen-hrvdex-goldens.mjs',
    'tools/regen-glucodex-goldens.mjs',
    'tools/regen-cpap-goldens.mjs',
    'tools/regen-motiondex-goldens.mjs',
    // The release-hygiene leg scans these two: build-docs.mjs owns the list of deploy paths it
    // rewrites, and release.mjs must NOT carry a second copy of it (its hardcoded copy had drifted
    // and omitted sitemap.xml / feed.xml / llms-full.txt / docs/index.html).
    'tools/release.mjs',
    'tools/build-docs.mjs',
    'tools/build-analysis.mjs',
    'manifest-gate.js',
    'sensor-trio-worker.js',
    'sensor-trio-power-analysis.js',
    /* The monitor's per-night landing page (2026-09-22). Added with the file itself, as eegdex-dsp.js
       was: the `no NEW unscannable source layer` ratchet reds a runtime source no lane can read, and it
       caught this one on its first build too. */
    'sensor-trio-night.js',
    /* The GENERATED published-number record the card composes its pooled note from
       (TCH-REFERENCE-POPULATIONS §5.3). Listed in BOTH lanes with the file itself: until it is here the
       `published-record` group reads nothing, and the whole point of the record is that the card's
       figures are checkable against it rather than typed. */
    'codegen/generated/tch-reference-record.js',
    'sensor-trio-gpu.js',
    'hrvdex-render.js',
    /* The HRVDex chart-badge decorator, listed in BOTH lanes with the group that reads it
       (`hrvdex · chartbadges · ABSENCE-SURVEY`). The group builds its realm from this text with
       `new Function`, so the text is the only thing it needs, and a lane that misses the entry
       reads an empty string and skips. */
    'hrvdex-chartbadges.js',
    /* The HRVDex canvas engine, in BOTH lanes from HT-1. Its same-day group runs this text in a
       `new Function` realm with a recording canvas, so the text is all it needs. */
    'hrvdex-chart.js',
    'pat-gate.js',
    'pat-align.js',
    /* The browser lane's dissent labelling, listed in BOTH lanes the day it was written. The
       source-visibility ratchet counts a root `*.js` in neither lane as invisible BY CONSTRUCTION,
       and it red on the day this file appeared: `build-analysis.mjs` inlines it into the PAT pages
       through `workerSource()`, which emits a blob string rather than a `data-inline-src` block, so
       the bundle walk that reads a spine file for free cannot see it. */
    'consensus-dissent.js',
    /* The sensor-trio worker's beat reference (residue 2026-09-26-tch-hat-misattributes-shared-optical-error),
       listed in BOTH lanes for the same reason: it reaches a page only through a blob worker. */
    'trio-reference.js',
    'tools/oracle-ecg-firmware-rr.mjs',
    // Worker SOURCE text for the anti-inertness scan: pat-gate's clock refusals are only as real as the
    // arguments its one runtime caller passes, and that caller is a Web Worker no behavioural test can
    // drive (O2RING-PHASE4-PREMISE-REVIEW §4).
    'pat-feasibility-worker.js',
    /* The RENDERER, added 2026-09-02. The worker above was scanned and this file was not, and that
       asymmetry is exactly how `vdCorr` was published, carried across the worker boundary and dropped
       at the render step while every test stayed green. A layer nothing reads is a layer nothing
       checks. */
    'pat-feasibility.js',
    /* The new PAT classic-vs-fused page. Listed in BOTH lanes the day it was written, because until it
       is here it is invisible to every source scan (`ratchet 12` names it an unscannable layer).
       ⚠️ It reads the worker's new `fused`/`threeFused` keys, and being listed HERE does not make that
       read count: `no UNDECLARED dead key crosses the boundary` keeps its own hand-written consumer list
       in `tests/dex-tests.js`, and reported both keys DEAD until the file was named THERE too. Measured,
       not assumed — I registered the inventory first and the dead-key red survived unchanged. Two lists,
       two edits; one omission does not explain both reds. */
    'pat-classic-vs-fused.js',
    'dex-coload.js',
    'provenance-ledger.js',
    /* RESIDUE 2026-09-27-load-bearing-sources-no-gate-can-read — five more of the eight, wired in BOTH lanes
       (SOURCE_FILES in Dex-Test-Suite.html carries the same five). `cohort-worker.js` is NOT here: the
       worker-boundary gate pins it INVENTORY_ABSENT and scanning it is its own triage unit. */
    'cohort-full.js',
    'dex-contracts.js',
    'provenance-banner.js',
    'support.js',
    'xmt-fixture.js',
    /* The cohort HARNESS page — its authored boot script is the realm tripwire (refuse rather than serve
       nulls, #2572); the gate drives it in a vm with the node's global absent and present, and pins its
       two maps equal so a node cannot slip past the check unexamined. The DSP blocks inlined above the
       tail are not evaluated by that gate. */
    'cohort-harness.html',
    'qrs-equiv-analysis.js',
    'signal-orchestrate.js',
    'dex-ingest.js',
    'cpapdex-dsp.js',
    'cpapdex-edf.js',
    'cpapdex-app.js',
    'index.html', // the start page: its demo links are held against the apps
    'cpapdex-fusion.js',
    'ecgdex-morph.js',
    'ecgdex-busit.js',
    'ecgdex-klopytat.js',
    'ppgdex-morph.js',
    // TEST-COVERAGE-FOLLOWUPS-II §4 — worker SOURCE text for the reconstruction rig (a real Worker file,
    // not a blob): the rig evals it in a `new Function` realm with deps passed as params + drives init/job.
    'qrs-equiv-worker.js',
    'qrs-yield-worker.js',
    'export-schema.js',
    'dex-export.js',
    'ganglior-provenance.js',
    'signal-frame.js',
    'measurement-block.js',
    'verdict.js',
    'night-seal.js',
    'glucodex-render.js',
    'glucodex-pages-render.js',
    'glucodex-app.js',
    'glucodex-fusion.js',
    'cpapdex-render.js',
    'cpapdex-night-render.js',
    'cpapdex-workstation.css',
    'pulsedex-overview.js',
    'pulsedex-look-render.js',
    'oxydex-look-render.js',
    'hrvdex-look-render.js',
    'integrator-look-render.js',
    /* The four display files of the badge guard that a built page alone brought in (2026-12-28, board
       #30164). The union below reads the pages on disk, and main holds a page from before a new file
       until the walker builds it. So the guard skipped these files on a fresh tree. */
    'dex-ui-render.js',
    'dex-parts-render.js',
    'dex-load-render.js',
    'dex-timeline-render.js',
    'dex-doctor-render.js',
    'dex-forms-render.js',
    'dex-around-render.js',
    'ecgdex-night-render.js',
    'ppgdex-night-render.js',
    'ecgdex-hrv-render.js',
    'ecgdex-freq-render.js',
    'ecgdex-beats-render.js',
    'ecgdex-sleep-render.js',
    'ecgdex-numbers-render.js',
    'ecgdex-nights-render.js',
    'ecgdex-checks-render.js',
    'ecgdex-profile.js',
    'glucodex-profile.js',
    'ppgdex-profile.js',
    'overdex-app.js',
    /* DEEP-AUDIT-III-FOLLOWUPS-II §6.9 — the OTHER host-booting orchestrator. `overdex-app.js` was
       listed and `data-unifier-app.js` was not, so a source scan over "every host-booting surface"
       would have read one of the two and reported itself clean. Both §10.1 consumers mutation-tested
       BLIND; a scan that closes them has to be able to see both. */
    'data-unifier-app.js',
    // TEST-COVERAGE-ANALYSIS 2026-07-15 — the analysis-page controllers, so the statistics-kernel
    // group can assert each one delegates to AnalysisStats (delegation-parity leg).
    'analysis-stats.js',
    'nights-icc-analysis.js',
    'sigma-no-reference-analysis.js',
    'cgm-hrv-coupling-analysis.js',
    'treatment-response-analysis.js',
    'odi-bias-analysis.js',
    'hrv-confound-analysis.js',
    /* The shared four-corner panel the three fused night pages load (#6162, unit `fusedui`). Added
       here on 2026-11-29 because the file arrived outside both lanes: its own group loads it with
       `require`, which registers nothing in `env.sources`, so the `no NEW unscannable source layer`
       ratchet counted a 371-line runtime layer invisible and RED on origin/main. A `require` inside
       one group is not source visibility — this list is. */
    'fused-night-ui.js',
    'clock-agreement-night.js',
    'night-windows.js',
    'event-response-night.js',
    'mask-leak-night.js',
    'breathing-rate-night.js',
    /* THE ONLY PYTHON IN THIS LIST, and it is here because one rule has three implementations in two
       languages. `allan.py classify`, `clock.js CK_ALLAN_NOISE` and `ppgdex-dsp.js ALLAN_NOISE` all
       name a power-law noise type from an ADEV slope, and NOTHING compared them — the same shape as
       the closure-identity gate above, and as `registry-defs-parity`, both of which exist because two
       copies of one truth drift. Loaded as TEXT only; nothing here executes Python. */
    'capture-host/allan.py'
  ];
  const out = {};
  for (const f of wanted) {
    const p = join(ROOT, f);
    if (existsSync(p)) out[f] = readFileSync(p, 'utf8');
  }
  /* ── EVERY `tools/*.mjs`, SO A CONSUMER GATE CAN HAVE A REAL DENOMINATOR (2026-09-27) ────────────
     The drawn-axis refusal gate below used to name TWO tools by hand while its title claimed "every
     tool that spends a clock", so `pat-drift-attribution.mjs` — which reads a hostAxis rate and had no
     drawn guard — was outside the population and its absence looked exactly like passing. A curated
     list cannot express "every", so the tools tree is read whole and the gate derives its own
     candidates from it. Kept SEPARATE from `out` on purpose: adding 220 files to `env.sources` would
     silently move the populations of every other source-scanning gate (the visibility ratchet, the
     Clock lint), and a scope change smuggled in under a different gate's fix is how those ratchets
     stop meaning anything. FAILS CLOSED — an unreadable or implausibly small tools tree throws,
     because walking nothing is indistinguishable from a clean tree (CLAUDE.md §4b). */
  TOOL_TEXTS = (() => {
    const dir = join(ROOT, 'tools');
    if (!existsSync(dir)) throw new Error('readSources: tools/ is unreadable — refusing to derive a consumer population from nothing');
    const names = readdirSync(dir).filter((f) => f.endsWith('.mjs'));
    if (names.length < 100) throw new Error('readSources: only ' + names.length + ' tools/*.mjs found — refusing a population that short');
    const t = {};
    for (const f of names) t['tools/' + f] = readFileSync(join(dir, f), 'utf8');
    return t;
  })();
  /* ── EVERY `.claude/hooks/*.sh`, SO THE HATCH GATE CAN HAVE A REAL DENOMINATOR (2026-10-21) ─────
     Residue `2026-10-21-the-guard-hatch-disarms-the-guards-own-selftest`: a hook's escape hatch is an
     EXPORTED environment variable, so a gate launched from the same command runs the hook's OWN
     self-test with the hatch set, and every leg that expects a DENY scores ALLOW. Measured over all
     eleven hatch-reading hooks: NINE self-tests moved from PASS to RED that way, each reporting a
     disarmed instrument as broken legs rather than as a disarmed instrument.
     THE POPULATION MUST BE DERIVED. `guard-trailer.test.sh` already carried the `unset`, and a
     hand-written list would have been written from the nine that did not — the same shape as the
     drawn-axis gate that named two tools by hand while claiming "every". Kept SEPARATE from `out` for
     the reason `TOOL_TEXTS` is: adding these files to `env.sources` would silently move the population
     of every other source-scanning gate. FAILS CLOSED — an unreadable or implausibly small hooks
     directory throws, because walking nothing reads exactly like a clean tree (CLAUDE.md §4b). */
  HOOK_TEXTS = (() => {
    const dir = join(ROOT, '.claude', 'hooks');
    if (!existsSync(dir)) throw new Error('readSources: .claude/hooks/ is unreadable — refusing to derive a hook population from nothing');
    const names = readdirSync(dir).filter((f) => f.endsWith('.sh'));
    if (names.length < 20) throw new Error('readSources: only ' + names.length + ' .claude/hooks/*.sh found — refusing a population that short');
    const t = {};
    for (const f of names) t['.claude/hooks/' + f] = readFileSync(join(dir, f), 'utf8');
    return t;
  })();
  /* ── THE GATE HARNESS IS A SOURCE LAYER, AND IT WAS IN NO POPULATION ────────────────────────────
     Residue `2026-10-26-the-tool-text-population-holds-tools-mjs-alone`. `TOOL_TEXTS` is `tools/*.mjs`
     alone, so a ban over it reads clean while a file under `tests/` carries the banned literal in
     plain sight. That happened: seven sites named a cause their own lookup never stated, and the one
     in `tests/verify-shard-timings.mjs` was invisible in EITHER spelling — blind by denominator, not
     by regex. The leg that caught it then read that ONE file by name, which is a hand-maintained list
     of one and goes stale at the next carrier (DEEP-AUDIT-III §1.4).
     MEASURED BEFORE CHOOSING THIS SHAPE (2026-10-26, at 82838d478): widening `TOOL_TEXTS` itself to
     the 17 `tests/*.mjs` takes it 287 → 304 and reds NOTHING — 830 groups, 14,407 assertions, all
     green. Safe is not the same as right: 13 legs read that map, and most state a tools/ CLI
     convention (an argv guard, a usage line, a bare-dash stdin). Enrolling the harness in a rule
     written for tools is the scope change smuggled under another gate's fix that `TOOL_TEXTS`'s own
     block refuses. So this is a SEPARATE population a leg opts into, exactly as `HOOK_TEXTS` is.
     FAILS CLOSED — an unreadable or implausibly small tests tree throws, because walking nothing
     reads exactly like a clean tree (CLAUDE.md §4b). */
  HARNESS_TEXTS = (() => {
    const dir = join(ROOT, 'tests');
    if (!existsSync(dir)) throw new Error('readSources: tests/ is unreadable — refusing to derive a harness population from nothing');
    const names = readdirSync(dir).filter((f) => f.endsWith('.mjs'));
    if (names.length < 10) throw new Error('readSources: only ' + names.length + ' tests/*.mjs found — refusing a population that short');
    const t = {};
    for (const f of names) t['tests/' + f] = readFileSync(join(dir, f), 'utf8');
    return t;
  })();
  /* DEEP-AUDIT-III §1.4 — the scope must be DERIVED, not hand-maintained. The list above is curated,
     and nothing kept it in sync with what the bundler actually inlines, so the house-invariant Clock
     lint printed "clean across 70 files" while 44 SHIPPED files sat outside its scope — a gate
     failing OPEN by omission, and one of them (integrator-longitudinal.js) carried a live Date.parse.
     Take the union of every `data-inline-src` in the owned bundles: "any source" now means "any code
     we ship". Files are ADDED to the curated set, never removed, so no assertion that names a file
     can lose its input. */
  /* ── EVERY OWNED BUNDLE FAMILY, NOT JUST THE APPS (2026-09-27) ──────────────────────────────────
     The 11 owned app bundles were walked and the 14 ANALYSIS TOOL bundles were not, so the visibility
     gate's published rationale — "readSources() walks every bundle's data-inline-src, so anything
     inlined is readable for free" — was true of apps and false of the tools. Measured: 4 of its 12
     invisible files (cohort-gen.js, qrs-yield-analysis.js, resp-acc-analysis.js,
     resp-acc-analysis-app.js) are inlined into analysis bundles and were invisible for THIS reason, not
     for being the "un-bundled tail" the comment described. Walking them makes the claim true and takes
     the ratchet 12 → 8 by fixing a scope bug rather than by hand-registering files.
     The list comes from the BUILDER, like rebase-safe's, and FAILS CLOSED: an unreadable TOOLS array
     throws rather than silently walking nothing, because walking nothing is indistinguishable from a
     clean tree here (CLAUDE.md §4b). */
  const ANALYSIS_TOOLS = (() => {
    const src = readFileSync(join(ROOT, 'tools/build-analysis.mjs'), 'utf8');
    const m = /const TOOLS = \[([\s\S]*?)\];/.exec(src);
    if (!m) throw new Error('readSources: tools/build-analysis.mjs TOOLS array unreadable — refusing to walk an empty bundle list');
    const names = [...m[1].matchAll(/'([^']+\.html)'/g)].map((x) => x[1]);
    if (names.length < 5) throw new Error('readSources: only ' + names.length + ' analysis tool(s) parsed from TOOLS — refusing a list that short');
    return names;
  })();
  for (const b of ManifestGate.MANIFEST_BUNDLES.concat(['Data Unifier.html', 'OverDex.html'], ANALYSIS_TOOLS)) {
    const bp = join(ROOT, b);
    if (!existsSync(bp)) continue;
    const html = readFileSync(bp, 'utf8');
    for (const m of html.matchAll(/data-inline-src="([^"]+)"/g)) {
      const f = m[1];
      if (!/\.(?:js|mjs)$/.test(f)) continue;
      SHIPPED_INLINED.add(f);
      if (out[f]) continue;
      const fp = join(ROOT, f);
      if (existsSync(fp)) out[f] = readFileSync(fp, 'utf8');
    }
  }
  return out;
}

// manifests (raw text) for the §6 well-formed structural assertion (ECG-INGEST-FOLLOWUPS). The same
// files verify-provenance.html GATE A/B read; a parse failure here is a RED CI test (and a visible
// hard-fail on the verify page), closing the silent-degradation gap a stray-quote corruption caused.
function readManifests() {
  const out = {};
  try {
    // P3: the two ledgers now live as per-app provenance/ fragments; reassemble the combined shape
    // (byte-equivalent at the parsed level to the retired monoliths) under the same env keys, so the
    // structural well-formed assertions in dex-tests.js are unchanged.
    const led = ProvenanceLedger.loadNode({ readFileSync }, { join }, ROOT);
    out['BUILD-MANIFEST.json'] = JSON.stringify(led.buildManifest, null, 2);
    out['FIXTURE-PROVENANCE.json'] = JSON.stringify(led.fixtureProvenance, null, 2);
  } catch (_e) {
    /* leave absent → the "Manifest JSON well-formed" group flags the missing/broken ledger */
  }
  return out;
}

/* GENERATED-OUT-OF-PRS §6.4 step 1 — the known-answer hash of a fixture with its code identity masked.
   Each value is a real `fixtureSha16` / `sha16` over bytes built here; the group in dex-tests.js judges. */
async function readFixtureHashProbe() {
  const enc = (t) => new TextEncoder().encode(t);
  const A = { mh: '0123456789ab', ch: 'ba9876543210' };
  const B = { mh: 'aaaaaaaaaaaa', ch: 'bbbbbbbbbbbb' };
  const code = (c) => ({ manifestHash: c.mh, computeHash: c.ch });
  const doc = (c, v) => JSON.stringify({ measurement: { hr: { value: v, code: code(c) }, rmssd: { value: 40, code: code(c) } }, manifestHash: '0123456789ab' }, null, 2);
  const F = (t) => ManifestGate.fixtureSha16(typeof t === 'string' ? enc(t) : t);
  const R = (t) => ManifestGate.sha16(typeof t === 'string' ? enc(t) : t);
  const bad = Uint8Array.from([...enc(doc(A, 60)), 0xff]);
  const bad2 = Uint8Array.from([...enc(doc(A, 60)), 0xfe]);
  const csv = 'Time,Oxygen Level\n22:00:00,97\n';
  return {
    a: await F(doc(A, 60)),
    b: await F(doc(B, 60)),
    aRaw: await R(doc(A, 60)),
    bRaw: await R(doc(B, 60)),
    onlyCompute: await F(doc({ mh: A.mh, ch: B.ch }, 60)),
    onlyManifest: await F(doc({ mh: B.mh, ch: A.ch }, 60)),
    answer: await F(doc(A, 61)),
    compact: await F(JSON.stringify(JSON.parse(doc(A, 60)))),
    compactB: await F(JSON.stringify(JSON.parse(doc(B, 60)))),
    nullCode: await F(doc(A, 60).replace(/"code": \{[^}]*\}/, '"code": null')),
    nullHash: await F(doc(A, 60).replace('"computeHash": "ba9876543210"', '"computeHash": null')),
    thirdKey: await F(doc(A, 60).replace('"computeHash": "ba9876543210"', '"computeHash": "ba9876543210", "x": 1')),
    outside: await F(doc(A, 60).replace(/"manifestHash": "0123456789ab"\n\}$/, '"manifestHash": "aaaaaaaaaaaa"\n}')),
    csv: await F(csv),
    csvRaw: await R(csv),
    bom: await F('\ufeff' + doc(A, 60)),
    bad: await F(bad),
    badRaw: await R(bad),
    bad2: await F(bad2)
  };
}

/* FIXTURE-VERIFICATION-GATE §1 — the computeHash discrimination probe.
   computeHash is manifestHash's projection over the export's COMPUTE CLOSURE, so a display edit must NOT
   move it and a DSP edit MUST. That is the entire premise of "export-inert is a computed value, not a
   claim" — so it is self-tested on synthetic bundles rather than trusted. The hashes are async
   (crypto.subtle) while the assertion harness is sync, so the probe is computed here and asserted there. */
async function readComputeHashProbe() {
  const MG = ManifestGate;
  if (!MG || typeof MG.computeHashFromText !== 'function') return null;
  const mk = (dsp, render) =>
    '<script data-inline-src="kernel-constants.js">var K=1;</script>' +
    `<script data-inline-src="glucodex-dsp.js">${dsp}</script>` +
    `<script data-inline-src="glucodex-render.js">${render}</script>` +
    '<style data-inline-src="ans-design.css">body{}</style>';
  const of = async (text) => ({ m: await MG.manifestHashFromText(text), c: await MG.computeHashFromText(text) });
  // One edit inside one app block. Two apps build a part of the export, and glucodex-app.js is the control.
  const ofApp = async (name) => {
    const page = (body) => mk('compute(1)', 'paint(1)') + `<script data-inline-src="${name}">${body}</script>`;
    return { before: await of(page('durMin=1')), after: await of(page('durMin=0')) };
  };
  /* One changed constant in each part that left glucodex-app.js (board #31393), over the REAL sources. */
  const real = (f) => readFileSync(join(ROOT, f), 'utf8');
  const parts = { 'glucodex-dsp.js': real('glucodex-dsp.js'), 'glucodex-fusion.js': real('glucodex-fusion.js'), 'glucodex-app.js': real('glucodex-app.js') };
  const glPage = (t) =>
    Object.keys(t)
      .map((f) => `<script data-inline-src="${f}">${t[f].replace(/<\/script/g, '<\\/script')}</script>`)
      .join('');
  const glucoParts = [];
  for (const [name, f, from, to] of [
    ['the lab offset', 'glucodex-dsp.js', 'Math.round(28.7 * profile.a1c', 'Math.round(28.8 * profile.a1c'],
    ['the event list', 'glucodex-fusion.js', "FUSION_IMPULSES = ['glucose_autonomic_correlation', ", 'FUSION_IMPULSES = ['],
    ['a flag word of the cleaned CSV', 'glucodex-dsp.js', "1: 'warmup'", "1: 'ok'"]
  ]) {
    const t = parts[f].replace(from, to);
    glucoParts.push({ name, edited: t !== parts[f], before: (await of(glPage(parts))).c, after: (await of(glPage({ ...parts, [f]: t }))).c });
  }
  return {
    glucoParts,
    base: await of(mk('compute(1)', 'paint(1)')),
    render: await of(mk('compute(1)', 'paint(2)')), // display-only edit
    dsp: await of(mk('compute(2)', 'paint(1)')), // compute-path edit
    appBuilds: { pulsedex: await ofApp('pulsedex-app.js'), ecgdex: await ofApp('ecgdex-app.js'), glucodex: await ofApp('glucodex-app.js'), glucofusion: await ofApp('glucodex-fusion.js') }
  };
}

/* A committed JSON artifact, or null when it is absent or unparseable — the two are the same thing to
   a consumer that must SKIP by name rather than pass over a file it never read. */
function readJsonOrNull(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/* TREATMENT-RESPONSE YIELD PIN — the SHA of every source the page's detector realms actually load.
   The realm list is DERIVED from `cohort-worker.js`'s own `SCRIPTS` table, never hand-copied: the pin
   exists because the qualifying cohort moved twice under a stable configuration, and a hand-listed
   closure that silently stopped covering a new realm file would reproduce exactly that blindness one
   layer up. Node lane only (it reads files); the browser lane gets null and the group SKIPs by name. */
function readDetectorRealmDigests(realms) {
  const crypto = require('node:crypto');
  const sha12 = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex').slice(0, 12);
  const wf = join(ROOT, 'cohort-worker.js');
  if (!existsSync(wf)) return null;
  let src;
  try {
    src = readFileSync(wf, 'utf8');
  } catch {
    return null;
  }
  const out = {};
  for (const realm of realms) {
    /* The table entry as written, e.g. `oxy: ['synth-gen.js', …],` — a miss returns null for that
       realm rather than an empty object, so "the table moved" and "the realm has no files" cannot
       arrive at the assertion wearing the same shape. */
    const m = src.match(new RegExp('\\b' + realm + ':\\s*\\[([^\\]]*)\\]'));
    if (!m) {
      out[realm] = null;
      continue;
    }
    const files = (m[1].match(/'[^']+'/g) || []).map((x) => x.slice(1, -1));
    if (!files.length) {
      out[realm] = null;
      continue;
    }
    const d = {};
    for (const f of files) {
      const fp = join(ROOT, f);
      d[f] = existsSync(fp) ? sha12(readFileSync(fp, 'utf8')) : null;
    }
    out[realm] = d;
  }
  return out;
}

/* EVERY BUILDER-INLINED SCRIPT BLOCK MUST PARSE — the gate that was missing on 2026-09-28.
   `oxydex-dsp.js` carries the comment ``only the anchored `$` keeps them apart``, and
   `build-analysis.mjs` injected its 1.9 MB blob-worker shim with a replacement STRING, so
   `String.replace` read that ``$` `` as "the text before the match" and spliced the whole document into
   the middle of a JS string literal. Four analysis tools shipped a SyntaxError; `__mkWorker` was never
   defined; every one of them hung forever at "booting … realms" and published nothing.

   ⚠️ WHY NOTHING CAUGHT IT. `npm run verify:analysis` compares the built file to what the builder
   produces — and the builder produced the corrupted file deterministically, so build output matched
   build output and the check passed. A byte comparison of a generator against itself examines nothing
   about the artifact. This census asks the only question that would have failed: does it PARSE.

   POPULATION: blocks carrying `data-inline-src`, which is exactly what the builders inline, and which
   keeps a tag regex out of prose — `cohort-harness.html:39` writes `<script src>` inside an HTML
   comment, and scanning every tag reported that sentence as unparseable JavaScript.
   Measured: 481 blocks · 33.6 MB · ~200 ms · ~150 MB RSS, so it runs every time. */
/* A CHILD THAT DIED BEFORE IT GAVE AN EXIT CODE EXAMINED NOTHING. Both child helpers of `env` refuse it
   here, so a leg that reads `status` cannot report the stop as a fault of the tool. The group goes red
   and names the cause. Measured 2026-12-27 (Rook, board #29512): one tool needed 1.5 s of CPU and
   took 19 s on a busy rotating disk, so a short limit judged the disk. `mayDie` is for the group
   that kills a child on purpose. */
function refuseDeadChild(rel, r, timeoutMs) {
  if (r.status !== null && r.status !== undefined) return;
  const timedOut = r.error && r.error.code === 'ETIMEDOUT';
  const why = timedOut
    ? `the limit of ${timeoutMs / 1000} s stopped the child`
    : r.signal
      ? `the child died on ${r.signal}`
      : `the child did not start (${(r.error && r.error.code) || 'no reason given'})`;
  throw new Error(`⏱ UNEXAMINED ${rel} — could not look: ${why}. This is no verdict on the tool.`);
}
function readInlineParseCensus() {
  const vm = require('node:vm');
  const out = { artifacts: 0, blocks: 0, bytes: 0, skipped: 0, bad: [], files: [] };
  const roots = [ROOT, join(ROOT, 'docs')];
  /* ⚠️ THE SCAN IS `strip-markup.mjs`'s, NOT A REGEX OF OUR OWN — and that module's header is the
     reason. It records three regex attempts at this exact problem, each closing the end-tag spelling the
     previous CodeQL alert named and leaving the class open, and concludes: "that is the tell that the
     TOOL was wrong rather than the pattern — a third variant would have been a third patch." This gate
     shipped the third variant before the search surfaced that file. `elementBlocks` is the index scan,
     extended there to hand back the OPEN tag's attributes (which `stripElement` discards and which this
     census needs for `data-inline-src` and `type`), so the repo keeps ONE answer to "where does an
     element end" instead of four. */
  for (const r of roots) {
    let names;
    try {
      names = readdirSync(r).filter((n) => n.endsWith('.html'));
    } catch {
      continue;
    }
    for (const n of names) {
      const f = join(r, n);
      let h;
      try {
        h = readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      out.artifacts++;
      out.files.push(f.slice(ROOT.length + 1));
      for (const { attrs, body } of elementBlocks(h, 'script')) {
        if (!body.trim()) continue;
        if (!/data-inline-src="/i.test(attrs)) {
          out.skipped++;
          continue;
        }
        /* a module block is not classic script and `vm.Script` cannot judge it — counted, never guessed at */
        if (/type\s*=\s*"(?!text\/javascript|application\/javascript)/i.test(attrs)) {
          out.skipped++;
          continue;
        }
        out.blocks++;
        out.bytes += body.length;
        try {
          new vm.Script(body, { filename: f });
        } catch (e) {
          out.bad.push({ file: f.slice(ROOT.length + 1), label: (attrs.match(/data-inline-src="([^"]+)"/) || [undefined, '(unlabelled)'])[1], message: String(e.message).slice(0, 120) });
        }
      }
    }
  }
  return out;
}

/* MEASUREMENT-PROVENANCE-ROADMAP §3 — the SHIPPED bundles' code identity, read off the artifacts by the
   same projection GATE A uses. The `measurement · fixture code identity` group asserts a committed
   OxyDex fixture's `measurement.*.code.computeHash` equals the bundle's — the roadmap's literal done-when
   ("code.computeHash matches the shipped bundle"). Async (crypto.subtle) → computed here, asserted there;
   an unbuilt or non-plain-inline bundle reads null and the group SKIPs by name rather than passing. */
async function readBundleCodeIdentity() {
  const MG = ManifestGate;
  if (!MG || typeof MG.computeHashFromText !== 'function') return null;
  const out = {};
  for (const b of MG.MANIFEST_BUNDLES || []) {
    const f = join(ROOT, b);
    if (!existsSync(f)) continue;
    try {
      const text = readFileSync(f, 'utf8');
      out[b] = { manifestHash: await MG.manifestHashFromText(text), computeHash: await MG.computeHashFromText(text) };
    } catch {
      /* unreadable → absent → the group skips by name */
    }
  }
  return out;
}

// demo-inputs gate (CPAP-REAL-CORPUS-FOLLOWUPS-II §3): the git-tracked path set, so the group can
// assert every uploads/ file a shipped demo fetches is committed (never a gitignored personal recording).
// `git ls-files` is the authority for "tracked"; a missing git (tarball checkout) → null → group SKIPs.
function readTrackedFiles() {
  try {
    const out = execSync('git ls-files -z', { cwd: ROOT, encoding: 'buffer', maxBuffer: 128 * 1024 * 1024 });
    return out.toString('utf8').split('\0').filter(Boolean);
  } catch (_) {
    return null;
  }
}

/* THE TRIO-ELIGIBLE POPULATION (row `2026-10-25-the-trio-eligible-claim-resolves-to-an-unproduced-list`)
   — the committed artifact BESIDE a live classification of the tracked corpus by the producer's own
   classifier. The claims group proves the prose copies the artifact; only this can say the artifact
   still describes the tree. No git (a tarball checkout) or no corpus ⇒ `live` is null and the group
   SKIPs by name rather than passing over nothing. */
function readTrioNights() {
  const committed = readJsonOrNull(join(ROOT, 'analysis', 'tri_device_nights.json'));
  let live = null;
  try {
    /* The folds are not in git. The committed index lists the same paths and holds each stamp. */
    const index = readFoldIndex(ROOT);
    const paths = index ? index.paths : [];
    const stamps = {};
    for (const p of paths) {
      const m = /^uploads\/trio\/(\d{4}-\d{2}-\d{2})\/\.trio-stamp$/.exec(p);
      if (m) stamps[m[1]] = JSON.parse(index.stampText(p));
    }
    if (paths.length) live = trioNightsMod.classify(paths, stamps);
  } catch (_e) {
    live = null;
  }
  return { committed, live, mod: trioNightsMod };
}

/* WHICH EXPORTS CARRY A RECORDED CODE ERA (row
   `2026-10-12-rejected-trio-nights-keep-exports-no-fold-rewrites`) — the committed census BESIDE a live
   one taken by the producer over the tracked tree now. The stamp is the only record of the code that
   wrote an export, so an export in an unstamped night has no era at all, and the count of those is a
   published number rather than a tidiness note. No git (a tarball checkout) or no corpus ⇒ `live` is
   null and the group SKIPs by name rather than passing over nothing. */
function readTrioEra() {
  const committed = readJsonOrNull(join(ROOT, 'analysis', 'trio-export-era.json'));
  let live = null;
  try {
    const census = foldGenMod.eraCensus(undefined, { cwd: ROOT });
    live = census && census.ok ? census : null;
  } catch (_e) {
    live = null;
  }
  return { committed, live, mod: foldGenMod };
}

function readFixtures() {
  const dir = join(__dirname, 'fixtures');
  const out = {};
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      out[f.replace(/\.json$/, '')] = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch (e) {
      out[f.replace(/\.json$/, '')] = null;
      console.error(paint('  ! fixture parse error: ' + f + ' — ' + e.message, C.yellow));
    }
  }
  return out;
}

/* The stage-formula parity vectors. A directory of its own rather than tests/fixtures/, because the
   two membership gates over that directory read every file in it as an EXPORT to validate, and this
   is neither an export nor a golden any regenerator in this repo owns: it holds the numbers the
   coefficients were FITTED on. Regenerating it from this repo's port would make the parity group
   compare the port with itself, so the file is read and never written here. */
function readStageVectors() {
  const dir = join(__dirname, 'vectors');
  const out = {};
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const k = f.replace(/\.json$/, '');
    try {
      out[k] = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch (e) {
      out[k] = null;
      console.error(paint('  ! stage vector parse error: ' + f + ' — ' + e.message, C.yellow));
    }
  }
  return out;
}

// -II §1 / -IV §3 equivalence gate: a committed raw INPUT + its committed ganglior-export
// fixture per node, so the suite can assert Node.compute(input) ≡ the shipped export.
// VI §1 extended this from OxyDex-only to PulseDex + HRVDex (the gate does the per-node
// input prep — PulseDex parses RR text first; OxyDex/HRVDex take {text}).
/* PAPER-ODI4-REPRODUCIBILITY §8 — the SubjectA pilot corpus, read as a PAIR OF INPUTS.
   NOT routed through readEquiv/pairCommitted: that puts a file in the "fixture" slot, and the
   `every equiv leg points at a fixture the ledger actually records` gate correctly reds on it —
   `ground_truth_nightN.json` is a second INPUT (the planted truth), not a derived export fixture, so
   FIXTURE-PROVENANCE.json rightly does not record it. The gate caught this on the first run; the fix is
   to stop mislabelling the file, not to widen the ledger. */
function readOdiPilot() {
  const out = {};
  const CSV = ['O2Ring S 2100_20260511231000.csv', 'O2Ring S 2100_20260512235500.csv', 'O2Ring S 2100_20260513225000.csv', 'O2Ring S 2100_20260514230500.csv', 'O2Ring S 2100_20260515232000.csv'];
  for (let n = 1; n <= 5; n++) {
    const inP = join(ROOT, 'uploads', CSV[n - 1]);
    const gtP = join(ROOT, 'uploads', 'ground_truth_night' + n + '.json');
    const rec = {};
    if (existsSync(inP)) {
      try {
        rec.input = readFileSync(inP, 'utf8');
      } catch {
        /* unreadable → absent */
      }
    }
    if (existsSync(gtP)) {
      try {
        rec.truth = JSON.parse(readFileSync(gtP, 'utf8'));
      } catch {
        /* unreadable → absent */
      }
    }
    if (rec.input || rec.truth) out[n] = rec;
  }
  return out;
}
/* residue 2026-10-06-no-committed-fixture-pairs-an-ecg — a PAIR OF INPUTS plus the fixture derived from
   both. NOT routed through readEquiv/pairCommitted: those carry ONE input, and this fixture is computed
   from the committed O2Ring CSV *and* a committed ECG node-export (tools/gen-ecg-night-pair.mjs built the
   ECG side to overlap that night). All three are committed, so this leg runs on a fresh clone. Each half
   loads independently — a reader that cannot read one says so by name instead of skipping vacuously. */
function readOxyEcgPair() {
  const rec = { fixtureFile: 'OxyDex_synthetic_ecg_paired_summary.json' };
  const txt = (f) => {
    const q = join(ROOT, 'uploads', f);
    if (!existsSync(q)) return undefined;
    try {
      return readFileSync(q, 'utf8');
    } catch {
      return undefined; /* unreadable → absent, never a default */
    }
  };
  const csv = txt('synthetic_oxydex_o2ring.csv');
  if (csv !== undefined) rec.csv = csv;
  for (const [k, f] of [
    ['ecg', 'synthetic_ecg_night.node-export.json'],
    ['fixture', 'OxyDex_synthetic_ecg_paired_summary.json']
  ]) {
    const raw = txt(f);
    if (raw === undefined) continue;
    try {
      rec[k] = JSON.parse(raw);
    } catch {
      /* malformed → absent */
    }
  }
  return rec.csv !== undefined || rec.ecg !== undefined || rec.fixture !== undefined ? rec : null;
}
function readEquiv() {
  const out = {};
  // uploads/ raw INPUTS are gitignored (personal medical data — absent on a fresh CI clone); the
  // derived *.node-export.json FIXTURES are committed (tracked by exact name in .gitignore). Load
  // each half INDEPENDENTLY: a fixture-only consumer (e.g. the GlucoDex §3 integrator-ingest test)
  // still gets its committed fixture in CI, while the input+fixture equiv DIFF (needs both —
  // dex-tests.js's CASES loop) self-skips via T.skip when only the input half is missing. Coupling
  // them (the old behavior) silently starved the fixture-only consumers too, and made the diff
  // hard-FAIL instead of skip on a fresh CI clone.
  const pairFrom = (base, key, inFile, fixFile) => {
    const inP = base === UPLOADS ? inputPath(inFile) : join(base, inFile),
      // ⚠️ The FIXTURE always comes from the REPO, never from DEX_UPLOADS.
      //
      // A fixture is a COMMITTED repo artifact — the reference this checkout's code is being diffed
      // against. DEX_UPLOADS points at a corpus of gitignored RECORDINGS (often another checkout's
      // uploads/), and resolving the fixture there means diffing your code against SOMEONE ELSE'S
      // committed reference. That is not a weaker gate, it is a WRONG one: it produced a false FAILURE
      // the moment it was tried (a checkout one merge behind still had `metrics.mode:"APAP"` where HEAD
      // says `null`), and a checkout stale in the other direction would produce a false PASS.
      //
      // The same reasoning already fixed committed INPUTS (see pairCommitted below); fixtures were the
      // half that got missed. DEX_UPLOADS supplies RECORDINGS. It must never supply the ANSWER KEY.
      fxP = fixFile ? join(ROOT, 'uploads', fixFile) : null; // adversarial twins carry NO golden
    const rec = {};
    if (existsSync(inP)) {
      try {
        rec.input = readFileSync(inP, 'utf8');
      } catch {
        /* unreadable → treat as absent */
      }
    }
    if (fxP && existsSync(fxP)) {
      try {
        rec.fixture = JSON.parse(readFileSync(fxP, 'utf8'));
      } catch {
        /* unreadable → treat as absent */
      }
    }
    // WHICH committed fixture file this leg re-runs. Single-sourced here (the runner is the only
    // place that knows the filename) so the fixture-reproducibility gate can check the ledger's
    // code-gated set against the set that something actually reproduces, with no third list to drift.
    if (fixFile) rec.fixtureFile = fixFile;
    if (rec.input !== undefined || rec.fixture !== undefined) out[key] = rec;
  };
  const pair = (key, inFile, fixFile) => pairFrom(UPLOADS, key, inFile, fixFile);
  // A COMMITTED input is a repo artifact, not a recording: it lives in the checkout's uploads/ and is
  // there in every environment. Resolve it against ROOT so DEX_UPLOADS — which points at a REAL corpus —
  // cannot make it "absent" and turn a gate with teeth into an (undeclared, and now fail-closed) skip.
  const pairCommitted = (key, inFile, fixFile) => pairFrom(join(ROOT, 'uploads'), key, inFile, fixFile);
  /* PAPER-ODI4-REPRODUCIBILITY §4 — the SubjectA pilot corpus behind papers/odi4-ahi-bias.html, now
     COMMITTED (synthetic, seed 424242, synth-gen/2.1). `pairCommitted` because these live in the repo,
     not in DEX_UPLOADS: they are the paper's reference bytes, not somebody's recordings. Committed
     inputs mean CI re-runs this every push — the FIXTURE-VERIFICATION-GATE argument for why an
     adversarial COMMITTED twin beats a real one. Table 1 silently stopped reproducing for months
     precisely because nothing re-ran it. */
  pair('oxydex', 'O2Ring S 2100_20260612230016.csv', 'OxyDex_2026-06-13_1056_summary.json');
  // FIXTURE-REPRODUCIBILITY §1: OxyDex's SECOND committed summary was code-gated (it carries a
  // manifestHash claim) but nothing ever re-ran it — CLAUDE.md even says so in prose ("only _1056 has
  // an equiv leg, but _0439 shares the same code"), which is an instruction to a human, not a gate.
  // It has a leg now, so the claim is checked rather than asserted.
  pair('oxydex_0439', 'O2Ring S 2100_20260624222730.csv', 'OxyDex_2026-06-25_0439_summary.json');
  /* The stored .dat night WITH its acquisition envelope (residue 2026-09-21-measurement-envelope-hop-
     unexercised). A .dat is BYTES, not text, and the fixture's envelopeRef is joined from the sidecar,
     so this pair carries both halves: `input = { bytes, fname, meta }`. Corpus-backed like the two
     CSV summaries (real recording, gitignored) — ⊘ in CI, real locally. */
  {
    const datFile = 'Wellue_O2Ring-S_20260919224526_STORED.dat',
      metaFile = datFile + '.meta.json';
    const datP = inputPath(datFile),
      metaP = inputPath(metaFile),
      fxP = join(ROOT, 'uploads', 'OxyDex_2026-09-19_2245_stored_summary.json');
    const rec = {};
    if (existsSync(datP) && existsSync(metaP)) {
      try {
        rec.input = { bytes: new Uint8Array(readFileSync(datP)), fname: datFile, meta: JSON.parse(readFileSync(metaP, 'utf8')) };
      } catch {
        /* unreadable → absent */
      }
    }
    if (existsSync(fxP)) {
      try {
        rec.fixture = JSON.parse(readFileSync(fxP, 'utf8'));
      } catch {
        /* unreadable → absent */
      }
    }
    rec.fixtureFile = 'OxyDex_2026-09-19_2245_stored_summary.json';
    if (rec.input !== undefined || rec.fixture !== undefined) out.oxydex_stored = rec;
  }
  pair('pulsedex', 'Polar_H10_AAAAAAAA_20260613_204448_RR.txt', 'PulseDex_2026-06-25_equiv.node-export.json');
  pair('hrvdex', 'WELLTORY_HRV_DATA_EXPORT_20_May_2026_12_00_AM-17_Jun_2026_11_59_PM.csv', 'HRVDex_2026-06-25_equiv.node-export.json');
  // VII §2: event-byte-coverage cases (purpose-built inputs that emit ≥1 event of each impulse;
  // the equiv cases above carry empty ganglior_events).
  pair('hrvdex_events', 'HRVDex_2026-06-25_events.csv', 'HRVDex_2026-06-25_events.node-export.json');
  pair('pulsedex_events', 'PulseDex_2026-06-25_events_RR.txt', 'PulseDex_2026-06-25_events.node-export.json');
  // GlucoDex Phase-9 CGM leg (SIGNAL-ADAPTER-PHASE9-REMAINING-NODES §1G): real Abbott Lingo vendor CSV.
  pair('glucodex', 'lingo-glucose-data-2026-MAY-23.csv', 'GlucoDex_2026-06-27_equiv.node-export.json');
  // PpgDex Phase-9 raw-PPG leg (SIGNAL-ADAPTER-PHASE9-REMAINING-NODES, node 2/4): real Polar Verity Sense *_PPG.txt.
  pair('ppgdex', 'Polar_Sense_BBBBBBBB_20260621_060523_PPG.txt', 'PpgDex_2026-06-27_equiv.node-export.json');
  // ECGDex Phase-9 raw-ECG leg (SIGNAL-ADAPTER-PHASE9-REMAINING-NODES, node 3/4): real Polar H10 *_ECG.txt clip (~6 min, 130 Hz).
  pair('ecgdex', 'Polar_H10_AAAAAAAA_20260617_010615_ECG_clip.txt', 'ECGDex_2026-06-27_equiv.node-export.json');
  // ── P9: a SYNTHETIC, COMMITTED twin for every node above ─────────────────────────────────────
  // The pairs above use REAL recordings, which are gitignored — so on a fresh clone (i.e. in CI)
  // every one of their diffs ⊘ skips and the equivalence gate asserts NOTHING. These twins are
  // generated by tools/make-synthetic-inputs.mjs in the exact vendor format each parser expects,
  // carry no personal data, and are therefore COMMITTED — so the diff runs everywhere.
  // They ADD to the real legs (which still exercise genuine vendor quirks locally), never replace them.
  pair('oxydex_synth', 'synthetic_oxydex_o2ring.csv', 'synthetic_oxydex_golden.node-export.json');
  /* The gapped twin now has a COMMITTED OUTPUT, so it gets a dynamic leg like any other golden: the
     equivalence gate re-runs `compute` on the input and compares. Until 2026-10-11 this input was
     paired with `null` — no output — which is why no fixture exercised a night carrying absent
     seconds, and why #3408's `null < 90` regression in the CT counters passed every gate. The
     `oxydex_odibasis` pairing stays as it was: other groups reference it by that key. */
  pair('oxydex_gap', 'synthetic_oxydex_o2ring_gap.csv', 'synthetic_oxydex_gap_golden.node-export.json');
  // The RICH night over the same input: the pair isolates what `opts.rich` adds (signalQuality).
  pairCommitted('oxydex_rich', 'synthetic_oxydex_o2ring_gap.csv', 'synthetic_oxydex_rich_golden.node-export.json');
  /* ADVERSARIAL twins (DEEP-AUDIT-2026-07-11 §1/§8/§9) — input only, NO golden. The point is not to pin
     bytes but to assert INVARIANTS the clean inputs cannot express: an MDY file must compute IDENTICALLY
     to its DMY twin; a dropped-row night must place every event on its OWN parsed stamp; a long night's
     window metrics must describe the whole night. See the dex-tests.js group. */
  pairCommitted('oxydex_dmy', 'synthetic_oxydex_o2ring_dmy.csv', null);
  pairCommitted('oxydex_mdy', 'synthetic_oxydex_o2ring_mdy.csv', null);
  pairCommitted('oxydex_lossy', 'synthetic_oxydex_o2ring_lossy.csv', null);
  pairCommitted('oxydex_longnight', 'synthetic_oxydex_o2ring_longnight.csv', null);
  // §10 LONG-CYCLE (OXYDEX-PB-DETECTOR-FOLLOWUPS §5): 8 cycles at 110 s — the 90-130 s upper band,
  // which no other committed input reaches (the others run at 20 s, 50 s and ~420 s drift).
  pairCommitted('oxydex_longcycle', 'synthetic_oxydex_o2ring_longcycle.csv', null);
  pairCommitted('oxydex_odibasis', 'synthetic_oxydex_o2ring_gap.csv', null); // §5: a gap+artifact night that diverges the two ODI time bases
  pair('pulsedex_synth', 'synthetic_pulsedex_rr.txt', 'synthetic_pulsedex_golden.node-export.json');
  pair('hrvdex_synth', 'synthetic_hrvdex_welltory.csv', 'synthetic_hrvdex_golden.node-export.json');
  pair('glucodex_synth', 'synthetic_glucodex_lingo.csv', 'synthetic_glucodex_golden.node-export.json');
  pair('ppgdex_synth', 'synthetic_ppgdex_verity.txt', 'synthetic_ppgdex_golden.node-export.json');
  // ADVERSARIAL PpgDex FINGER twin (PPGDEX-O2RING-FINGER-SITE §6) — input only, NO golden. Its job is
  // not to pin bytes but to assert the invariants the WRIST twin structurally cannot express: a
  // single-optical-column file must parse at all; its LED agreement must be null and never 100; the
  // in-band 156 sentinel must split into rejected-vs-kept by ISOLATION rather than by value; and a
  // beat whose span touches a gap must be dropped, not filled. pairCommitted so a DEX_UPLOADS
  // real-corpus override cannot hide it.
  pairCommitted('ppgdex_finger', 'synthetic_ppgdex_o2ring_finger.txt', 'synthetic_ppgdex_o2ring_finger_golden.node-export.json');
  // PPG-FOOT-PLACEMENT §0 — the INVERTED-convention twin, the polarity the real hardware produces.
  pairCommitted('ppgdex_inverted', 'synthetic_ppgdex_verity_inverted.txt', 'synthetic_ppgdex_inverted_golden.node-export.json');
  // The FRAGMENTED Verity twin (INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS §2.2). Every other committed
  // PpgDex input is contiguous, so `coverage()` returns null on all of them and NOTHING committed
  // exercised the emitter — the gap derivation was gated only by inputs hand-built inside the test,
  // which is weaker in exactly the way the parent brief's §5 warns about. pairCommitted (not pair):
  // a repo artifact, so a DEX_UPLOADS real-corpus override cannot turn this gate into a silent skip.
  pairCommitted('ppgdex_gapped', 'synthetic_ppgdex_verity_gapped.txt', 'synthetic_ppgdex_gapped_golden.node-export.json');
  /* INTEGRATOR-OXYDEX-ADAPTER-GAP-FOLLOWUPS §1 — the INTEGRATOR-FACING rich export. Same committed
     input as `ppgdex_synth`; only `compute`'s `{rich:true}` differs, so the pair isolates that flag. */
  pairCommitted('ppgdex_rich', 'synthetic_ppgdex_verity.txt', 'synthetic_ppgdex_rich_golden.node-export.json');
  /* The TWO-CLOCK Verity twin (residue 2026-10-29-no-committed-ppgdex-fixture-carries-a-host-axis).
     Every other committed PpgDex input stamps its host column from the device time, so
     `DexClock.hostAxis` reads `independent:false` on all of them and the three goldens carrying the
     block pinned only the refusal. This twin changes ONE column — the Phone stamp lags the sample by
     9 ms between 14 s and 22 s — so the disciplined branch has committed bytes. pairCommitted, so a
     DEX_UPLOADS real-corpus override cannot turn the leg into a silent skip. */
  pairCommitted('ppgdex_twoclock', 'synthetic_ppgdex_verity_twoclock.txt', 'synthetic_ppgdex_twoclock_golden.node-export.json');
  /* ECGDEX-EDR-RESP-ACCURACY §7.4 — the ECGDex half of the same hole. Same committed input as
     `ecgdex_synth`; only `compute`'s `{rich:true}` differs, so the pair isolates that flag. */
  pairCommitted('ecgdex_rich', 'synthetic_ecgdex_h10.txt', 'synthetic_ecgdex_rich_golden.node-export.json');
  pair('ecgdex_synth', 'synthetic_ecgdex_h10.txt', 'synthetic_ecgdex_golden.node-export.json');
  // ADVERSARIAL ECGDex twin — a COMMITTED FRAGMENTED recording (INTEGRATOR-GAP-AWARE-OVERLAP part 2).
  // The clean twin above is contiguous, so nothing committed exercised `recording.coverage` — which is
  // exactly how §5 describes the defect surviving every gate: "the equiv/GATE-C fixtures are
  // single-recording and gapless, so the envelope IS the coverage there". pairCommitted (not pair):
  // the input is a repo artifact, so a DEX_UPLOADS real-corpus override cannot hide it.
  pairCommitted('ecgdex_gapped', 'synthetic_ecgdex_h10_gapped.txt', 'synthetic_ecgdex_gapped_golden.node-export.json');
  // MotionDex IMU leg (MOTIONDEX-BUILD-2026-07-17 §5): a COMMITTED synthetic Polar ACC stream →
  // buildNodeExport(compute({acc,chestAcc})) ≡ the committed golden. pairCommitted (repo artifact,
  // resolved against ROOT/uploads) so a DEX_UPLOADS real-corpus override cannot hide it.
  pairCommitted('motiondex', 'synthetic_motiondex_acc.txt', 'synthetic_motiondex_golden.node-export.json');
  // The RICH session over the same input: the pair isolates what `opts.rich` adds (signalQuality).
  pairCommitted('motiondex_rich', 'synthetic_motiondex_acc.txt', 'synthetic_motiondex_rich_golden.node-export.json');
  // ADVERSARIAL GlucoDex twin — a COMMITTED 14 h sensor-change gap (FIXTURE-VERIFICATION-GATE-2026-07-14 §4).
  // The clean twin above trips NO FLAG.GAP_LONG, so nothing committed exercised the long-gap path — which is
  // exactly how DEEP-AUDIT-2026-07-14 §1 came back byte-identical on it, shipped as "export-inert", and left
  // the REAL Lingo night's fixture stale. pairCommitted (not pair): the input is a repo artifact, so it
  // resolves against ROOT/uploads and cannot be hidden by a DEX_UPLOADS override aimed at a real corpus —
  // same reasoning as the OxyDex adversarial twins.
  pairCommitted('glucodex_gap', 'synthetic_glucodex_lingo_gap.csv', 'synthetic_glucodex_gap_golden.node-export.json');
  // The RICH wear over the same input: the pair isolates what `opts.rich` adds (signalQuality).
  pairCommitted('glucodex_rich', 'synthetic_glucodex_lingo_gap.csv', 'synthetic_glucodex_rich_golden.node-export.json');
  // DEEP-AUDIT-VI F6 — the Clarity COLUMN-PICK twin: a serial Index counter + "Low" cells. One Low
  // cell used to flip the glucose pick to the Index column (headline metrics on ROW NUMBERS).
  pairCommitted('glucodex_clarity_low', 'synthetic_glucodex_clarity_low.csv', 'synthetic_glucodex_clarity_low_golden.node-export.json');
  // FOLLOWUPS §1.10 — the DEGENERATE-EDR twin: input only, no golden. Its job is an INVARIANT (a
  // rate that cannot be measured is refused, never substituted), not a byte pin.
  pairCommitted('ecgdex_flat_edr', 'synthetic_ecgdex_flat_edr.txt', null);
  // EEGDex RAW-FRAME leg (2026-11-26) — a COMMITTED synthetic headband `_RAW.txt` → its golden. It is
  // the node's SECOND ingest and the only committed input in the repo that carries TWO clocks, so it
  // is the only gated path that reaches the frame tokeniser, the tick unwrap across the 2^28 ns fold,
  // `DexClock.hostAxis` over the row anchors and the epoch placement that spends it. The EDF leg
  // below carries no host column at all. pairCommitted (not pair): the input is a repo artifact, so a
  // DEX_UPLOADS real-corpus override cannot turn this leg into a silent skip.
  pairCommitted('eegdex_frames', 'synthetic_eegdex_frames_RAW.txt', 'synthetic_eegdex_frames_golden.node-export.json');

  // ── EEGDex BINARY-EDF equivalence leg (2026-11-15) ──────────────────────────────
  // `provenance/EEGDex.json` read `fixtures: {}` until this leg, so EEGDex's compute path was pinned
  // only by the in-suite groups — assertions that move with the code they judge. The input is a
  // COMMITTED single-channel EEG EDF (tools/make-synthetic-eeg-edf.mjs: closed-form bytes around the
  // engine's own genSynthetic signal, identity fields 'X', no recording of any person), so this diff
  // RUNS IN CI like the CPAPDex one below and unlike every real-recording leg above.
  //
  // Joined against ROOT/uploads rather than `inputPath`, for pairCommitted's reason: both halves are
  // repo artifacts, so a DEX_UPLOADS corpus override cannot turn this leg into a silent skip.
  {
    const eegP = join(ROOT, 'uploads', 'synthetic_eegdex_c4.edf');
    const fxP = join(ROOT, 'uploads', 'synthetic_eegdex_golden.node-export.json');
    const rec = {};
    if (existsSync(eegP)) {
      const b = readFileSync(eegP); // binary: no 'utf8'
      rec.input = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
    if (existsSync(fxP)) {
      try {
        rec.fixture = JSON.parse(readFileSync(fxP, 'utf8'));
      } catch {
        /* unreadable → treat as absent */
      }
    }
    rec.fixtureFile = 'synthetic_eegdex_golden.node-export.json';
    if (rec.input !== undefined || rec.fixture !== undefined) out.eegdex = rec;
  }

  // ── CPAPDex BINARY-EDF equivalence leg (CPAP-REAL-CORPUS-2026-07-11-BRIEF §P2) ──────────────
  // The fleet's FIRST equiv input that is actually COMMITTED — and therefore the first one whose
  // diff RUNS IN CI. Every leg above skips on a fresh clone: its input is a real recording, so it
  // is gitignored, so CI never executes the diff (read the ⊘ reasons). This input is SYNTHETIC
  // (tools/make-synthetic-edf.mjs — closed-form waveforms, no recording of any person, header
  // identity fields blank), so it ships in git and the gate has teeth in CI.
  //
  // It also retires the FIXTURE-PROVENANCE claim that CPAPDex "can't join" this gate because its
  // input is a binary multi-file EDF set: an input is just bytes, and readEDF takes an ArrayBuffer.
  {
    const KINDS = ['BRP', 'PLD', 'SA2', 'EVE', 'CSL'];
    const inp = {};
    let complete = true;
    for (const k of KINDS) {
      const p = inputPath(`20260613_231433_${k}.edf`);
      if (!existsSync(p)) {
        complete = false;
        break;
      }
      const b = readFileSync(p); // binary: no 'utf8'
      inp[k] = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
    const fxP = join(ROOT, 'uploads', 'cpapdex_synthetic_edf_golden.node-export.json'); // fixture = repo artifact
    const rec = {};
    if (complete) rec.input = inp;
    if (existsSync(fxP)) {
      try {
        rec.fixture = JSON.parse(readFileSync(fxP, 'utf8'));
      } catch {
        /* unreadable → treat as absent */
      }
    }
    rec.fixtureFile = 'cpapdex_synthetic_edf_golden.node-export.json';
    if (rec.input !== undefined || rec.fixture !== undefined) out.cpapdex_edf = rec;

    // The RICH night over the same five files: the pair isolates what `opts.rich` adds (signalQuality).
    const richP = join(ROOT, 'uploads', 'cpapdex_synthetic_edf_rich_golden.node-export.json');
    if (complete && existsSync(richP)) out.cpapdex_edf_rich = { input: inp, fixture: JSON.parse(readFileSync(richP, 'utf8')), fixtureFile: 'cpapdex_synthetic_edf_rich_golden.node-export.json' };

    /* FOLLOWUPS §1.9 — the MASK-OFF twin: a 20-min set whose mask is on for only the first 10 min.
       Input only, no golden: the assertion is an INVARIANT (a breaths/min is divided by the MEASURED
       window, not the recording length), and the real corpus cannot express it — mask-on was 1.000 on
       all 24 nights §1.5 folded, so every real night has wall ≡ mask-on and is silent by construction. */
    {
      const mo = {};
      let ok2 = true;
      for (const k of ['BRP', 'PLD']) {
        /* `inputPath`, not a bare corpus join: this twin is a generated repo artifact
           (`tools/gen-maskoff-twin.mjs` writes it into the checkout's `uploads/`), so a corpus root
           outside a checkout held no copy and the group RED with its own "present in every
           environment" message. */
        const p2 = inputPath(`cpapdex_maskoff_twin_${k}.edf`);
        if (!existsSync(p2)) {
          ok2 = false;
          break;
        }
        const b2 = readFileSync(p2);
        mo[k] = b2.buffer.slice(b2.byteOffset, b2.byteOffset + b2.byteLength);
      }
      if (ok2) out.cpapdex_maskoff = { input: mo };
    }
  }

  // ── CPAPDex LIVE-vs-SD COMPARATOR leg (CPAPDEX-LIVE-SD-COMPARATOR brief) ──────────────────────
  // The comparator golden is code-gated (a manifestHash claim), so it needs a dynamic leg or it is the
  // decoration the fixture-reproducibility gate abolishes. Its inputs are a SYNTHETIC pin-twin pair
  // (tools/gen-comparator-twin.mjs — one wall-clock flow sampled into two files, no recording of any
  // person), so both ship in git and this leg RUNS IN CI. The consuming assertion (comparator group)
  // readEDFs both and re-runs CPAPCross.compareChannel, diffing against the committed golden.
  {
    const liveP = inputPath('cpapdex_comparator_live_twin_BRP.edf');
    const sdP = inputPath('cpapdex_comparator_sd_twin_BRP.edf');
    const fxP = join(ROOT, 'uploads', 'cpapdex_comparator_golden.json');
    const rec = {};
    if (existsSync(liveP) && existsSync(sdP)) {
      const bl = readFileSync(liveP);
      const bs = readFileSync(sdP);
      rec.input = {
        live: bl.buffer.slice(bl.byteOffset, bl.byteOffset + bl.byteLength),
        sd: bs.buffer.slice(bs.byteOffset, bs.byteOffset + bs.byteLength)
      };
    }
    if (existsSync(fxP)) {
      try {
        rec.fixture = JSON.parse(readFileSync(fxP, 'utf8'));
      } catch {
        /* unreadable → treat as absent */
      }
    }
    rec.fixtureFile = 'cpapdex_comparator_golden.json';
    if (rec.input !== undefined || rec.fixture !== undefined) out.cpapdex_comparator = rec;
  }

  // ── CPAPDex REAL-EDF legs (FIXTURE-REPRODUCIBILITY §1) ──────────────────────────────────────
  // These two fixtures were CODE-GATED — each carries a `manifestHash` claiming "reproducible under
  // this code" — while NOTHING re-ran them. FIXTURE-PROVENANCE even said so out loud ("this real-EDF
  // fixture is NOT in the live equiv gate"), and `build.mjs` silently RE-STAMPED that claim onto a new
  // manifestHash every time the CPAPDex bundle moved. A reproducibility claim that nothing reproduces
  // is not provenance; it is decoration. They have legs now.
  //
  // Their inputs are REAL recordings (gitignored), so these skip on a fresh clone — exactly like every
  // other real-recording leg — and run locally where the EDFs exist. The synthetic twin above is what
  // gives CI its teeth; this is what makes the ledger's claim about THESE fixtures checkable at all.
  // A session = one stamped group of per-stream EDFs; a night may hold several (06-12 has two).
  const cpapReal = (key, sessions, fixFile) => {
    const sets = [];
    let complete = true;
    for (const sess of sessions) {
      const set = {};
      for (const [kind, file] of Object.entries(sess)) {
        const p = inputPath(file);
        if (!existsSync(p)) {
          complete = false;
          break;
        }
        const b = readFileSync(p); // binary
        set[kind] = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      }
      if (!complete) break;
      sets.push(set);
    }
    const fxP = join(ROOT, 'uploads', fixFile); // fixture = repo artifact, never DEX_UPLOADS
    const rec = {};
    if (complete && sets.length) rec.input = sets;
    if (existsSync(fxP)) {
      try {
        rec.fixture = JSON.parse(readFileSync(fxP, 'utf8'));
      } catch {
        /* unreadable → treat as absent */
      }
    }
    rec.fixtureFile = fixFile;
    if (rec.input !== undefined || rec.fixture !== undefined) out[key] = rec;
  };
  cpapReal(
    'cpapdex_real_0612',
    [
      { BRP: '20260612_222830_BRP.edf', PLD: '20260612_222830_PLD.edf', SA2: '20260612_222830_SA2.edf', EVE: '20260612_222819_EVE.edf', CSL: '20260612_222819_CSL.edf' },
      { BRP: '20260613_045505_BRP.edf', PLD: '20260613_045505_PLD.edf', SA2: '20260613_045505_SA2.edf', EVE: '20260613_045457_EVE.edf', CSL: '20260613_045457_CSL.edf' }
    ],
    'cpapdex-2026-06-12.node-export.json'
  );
  cpapReal(
    'cpapdex_real_0616',
    [{ BRP: '20260616_213618_BRP.edf', PLD: '20260616_213618_PLD.edf', SA2: '20260616_213618_SA2.edf', EVE: '20260616_213611_EVE.edf', CSL: '20260616_213611_CSL.edf' }],
    'cpapdex-2026-06-16.json'
  );
  // CPAPDex GOLDEN reference (CPAPDEX-PHASE9-FOLLOWUPS-II §1): no INPUT file — the gate rebuilds the
  // deterministic synthetic night from CpapDsp._synthEdfSet in-code; only the committed golden EXPORT is
  // wired. (Retained: it pins the DECODED-set path, while cpapdex_edf above pins the BINARY-parser path.)
  {
    const fxP = join(ROOT, 'uploads', 'cpapdex_synthetic_golden.node-export.json'); // fixture = repo artifact
    if (existsSync(fxP)) {
      try {
        out.cpapdex_golden = { fixture: JSON.parse(readFileSync(fxP, 'utf8')), fixtureFile: 'cpapdex_synthetic_golden.node-export.json' };
      } catch {
        /* gate self-skips */
      }
    }
  }
  // CPAPDex CLOCK GOLDEN (CPAP-CLOCK-CONSUMER §4): fixture-only; the gate rebuilds the synthetic set and
  // its tepna.cpap-clock/1 companion in-code and diffs CPAPDex.compute against the committed export.
  {
    const fxP = join(ROOT, 'uploads', 'cpapdex_synthetic_clock_golden.node-export.json'); // fixture = repo artifact
    if (existsSync(fxP)) {
      try {
        out.cpapdex_clock_golden = { fixture: JSON.parse(readFileSync(fxP, 'utf8')), fixtureFile: 'cpapdex_synthetic_clock_golden.node-export.json' };
      } catch {
        /* gate self-skips */
      }
    }
  }
  // CPAPDex MULTI-NIGHT GOLDEN (CPAPDEX-PHASE9-FOLLOWUPS-III §1): pins exportNight's >=3-night
  // crossnight-wrapper envelope (the only fixture exercising it, cpapdex-multi17, was retired in -I).
  // No INPUT file — the gate rebuilds >=3 deterministic day-shifted synthetic nights in-code (needs
  // env.CPAPCross / cpapdex-cross.js co-loaded above); only the committed golden EXPORT is wired.
  {
    const fxP = join(ROOT, 'uploads', 'cpapdex_synthetic_multinight_golden.node-export.json'); // fixture = repo artifact
    if (existsSync(fxP)) {
      try {
        out.cpapdex_multinight_golden = { fixture: JSON.parse(readFileSync(fxP, 'utf8')), fixtureFile: 'cpapdex_synthetic_multinight_golden.node-export.json' };
      } catch {
        /* gate self-skips */
      }
    }
  }
  // Integrator TCH-HR GOLDEN (INTEGRATOR-THREE-CORNERED-HAT-FOLLOWUPS-II §2): first code-gated Integrator
  // fixture — fixture-only, the gate rebuilds the three staggered synthetic node-exports in-code and fuses them.
  {
    const fxP = join(ROOT, 'uploads', 'integrator_tch_golden.node-export.json'); // fixture = repo artifact
    if (existsSync(fxP)) {
      try {
        out.integrator_tch_golden = { fixture: JSON.parse(readFileSync(fxP, 'utf8')), fixtureFile: 'integrator_tch_golden.node-export.json' };
      } catch {
        /* gate self-skips */
      }
    }
  }
  // residue 2026-09-02-respiration-fusion-no-fixture — the respiration-fusion twins. Fixture-only:
  // the gate rebuilds all four cases in-code from tests/respiration-fusion-twins.js.
  {
    const fxR = join(ROOT, 'uploads', 'integrator_respiration_fusion_twins.node-export.json');
    if (existsSync(fxR)) {
      try {
        out.integrator_respiration_fusion_twins = {
          fixture: JSON.parse(readFileSync(fxR, 'utf8')),
          fixtureFile: 'integrator_respiration_fusion_twins.node-export.json'
        };
      } catch {
        /* gate self-skips */
      }
    }
  }
  // Night-level fusion twins (residue `2026-09-05-integrator-fusion-no-code-gated-fixture`): the
  // ONLY code-gated fixture that re-runs `runFusion` -> `buildFusionExport`. Fixture-only; the gate
  // rebuilds every night in-code, so CI reproduces it with no corpus.
  {
    const fxN = join(ROOT, 'uploads', 'integrator_fusion_night_twins.node-export.json');
    if (existsSync(fxN)) {
      try {
        out.integrator_fusion_night_twins = { fixture: JSON.parse(readFileSync(fxN, 'utf8')), fixtureFile: 'integrator_fusion_night_twins.node-export.json' };
      } catch {
        /* gate asserts presence — a parse failure surfaces there, not as a silent skip */
      }
    }
  }

  // D3 — the hrStat comparability twins. Fixture-only: the gate rebuilds both nights in-code.
  {
    const fxH = join(ROOT, 'uploads', 'integrator_hrstat_class_twins.node-export.json');
    if (existsSync(fxH)) {
      try {
        out.integrator_hrstat_class_twins = { fixture: JSON.parse(readFileSync(fxH, 'utf8')), fixtureFile: 'integrator_hrstat_class_twins.node-export.json' };
      } catch {
        /* gate self-skips */
      }
    }
  }
  // §4.3 — the apnea chance-null twins. Fixture-only: the gate rebuilds all four nights in-code.
  {
    const fxA = join(ROOT, 'uploads', 'integrator_apnea_null_twins.node-export.json');
    if (existsSync(fxA)) {
      try {
        out.integrator_apnea_null_twins = { fixture: JSON.parse(readFileSync(fxA, 'utf8')), fixtureFile: 'integrator_apnea_null_twins.node-export.json' };
      } catch {
        /* gate self-skips */
      }
    }
  }
  /* The SpO2-plus-ECG pair belongs in equiv for ONE reason: the fixture-reproducibility gate builds
     its "something re-runs this" registry out of `equiv[*].fixtureFile`, so a leg that lives anywhere
     else reads as an orphaned code claim. It carries no `input`, because its fixture needs TWO, and the
     CASES table keys by node — so the one-input diff never picks it up. The two-input leg is the
     dex-tests.js group that recomputes the fusion block. */
  {
    const pairRec = readOxyEcgPair();
    if (pairRec) out.oxydex_ecg_pair = pairRec;
  }
  /* THE SUMMARY/SERIES EXPORT ROAD — what the app's JSON button writes, through the headless
     `pdBuildSummaryExport`. BOTH inputs are committed, so these legs run everywhere including CI and
     a skip here is a wiring defect rather than an absent recording.
     `inputs` and not `input`: the one-input CASES diff keys by node, and it would compare a summary
     payload (a lastResult object, no envelope) against a node-export. The dynamic leg is the
     dex-tests.js group that rebuilds both payloads. */
  {
    const pdText = (f) => {
      const q = join(ROOT, 'uploads', f);
      return existsSync(q) ? readFileSync(q, 'utf8') : null;
    };
    const pdFixture = (f) => {
      const q = join(ROOT, 'uploads', f);
      if (!existsSync(q)) return undefined;
      try {
        return JSON.parse(readFileSync(q, 'utf8'));
      } catch {
        return undefined; // unreadable → the leg self-skips rather than asserting on a parse error
      }
    };
    const pdN1 = pdText('synthetic_pulsedex_rr.txt');
    const pdN2 = pdText('synthetic_pulsedex_series_n2_rr.txt');
    const pdSummary = pdFixture('synthetic_pulsedex_summary.export.json');
    const pdSeries = pdFixture('synthetic_pulsedex_series.export.json');
    if (pdN1 && pdSummary !== undefined) out.pulsedex_summary_export = { inputs: [pdN1], fixture: pdSummary, fixtureFile: 'synthetic_pulsedex_summary.export.json' };
    if (pdN1 && pdN2 && pdSeries !== undefined) out.pulsedex_series_export = { inputs: [pdN1, pdN2], fixture: pdSeries, fixtureFile: 'synthetic_pulsedex_series.export.json' };
  }
  /* THE ECGDex SUMMARY EXPORT ROAD — the 505-line payload the app's JSON button writes, through the
     headless `ecgBuildSummaryExport`. The input is the SAME committed synthetic H10 stream the rich
     golden uses, so a skip here is a wiring defect and never an absent recording. `inputs` and not
     `input`: the one-input CASES diff keys by node and would compare this payload against a
     node-export. */
  {
    const ecgOne = (f) => {
      const q = join(ROOT, 'uploads', f);
      return existsSync(q) ? readFileSync(q, 'utf8') : null;
    };
    const ecgFix = (f) => {
      const q = join(ROOT, 'uploads', f);
      if (!existsSync(q)) return undefined;
      try {
        return JSON.parse(readFileSync(q, 'utf8'));
      } catch {
        return undefined; // unreadable → the leg self-skips rather than asserting on a parse error
      }
    };
    const ecgIn = ecgOne('synthetic_ecgdex_h10.txt');
    const ecgSummary = ecgFix('synthetic_ecgdex_summary.export.json');
    if (ecgIn && ecgSummary !== undefined) out.ecgdex_summary_export = { inputs: [ecgIn], fixture: ecgSummary, fixtureFile: 'synthetic_ecgdex_summary.export.json' };
  }
  /* THE PpgDex SUMMARY EXPORT ROAD — the payload the app's JSON button writes, through the headless
     `ppgBuildSummaryExport`. The input is the SAME committed synthetic Verity stream the clean and
     rich goldens use, so a skip here is a wiring defect and never an absent recording. `inputs` and
     not `input`: the one-input CASES diff keys by node and would compare this payload against a
     node-export. */
  {
    const ppgOne = (f) => {
      const q = join(ROOT, 'uploads', f);
      return existsSync(q) ? readFileSync(q, 'utf8') : null;
    };
    const ppgFix = (f) => {
      const q = join(ROOT, 'uploads', f);
      if (!existsSync(q)) return undefined;
      try {
        return JSON.parse(readFileSync(q, 'utf8'));
      } catch {
        return undefined; // unreadable → the leg self-skips rather than asserting on a parse error
      }
    };
    const ppgIn = ppgOne('synthetic_ppgdex_verity.txt');
    const ppgSummary = ppgFix('synthetic_ppgdex_summary.export.json');
    if (ppgIn && ppgSummary !== undefined) out.ppgdex_summary_export = { inputs: [ppgIn], fixture: ppgSummary, fixtureFile: 'synthetic_ppgdex_summary.export.json' };
  }
  /* GlucoDex's ⬇ JSON summary payload — the same argument one node over. Both the input and the
     fixture are COMMITTED, so a skip here is a wiring defect and never an absent recording. */
  {
    const gluOne = (f) => {
      const q = join(ROOT, 'uploads', f);
      return existsSync(q) ? readFileSync(q, 'utf8') : null;
    };
    const gluFix = (f) => {
      const q = join(ROOT, 'uploads', f);
      if (!existsSync(q)) return undefined;
      try {
        return JSON.parse(readFileSync(q, 'utf8'));
      } catch {
        return undefined; // unreadable → the leg self-skips rather than asserting on a parse error
      }
    };
    const gluIn = gluOne('synthetic_glucodex_lingo.csv');
    const gluSummary = gluFix('synthetic_glucodex_summary.export.json');
    if (gluIn && gluSummary !== undefined) out.glucodex_summary_export = { inputs: [gluIn], fixture: gluSummary, fixtureFile: 'synthetic_glucodex_summary.export.json' };
  }
  /* MotionDex's SERIES wrapper — the last node on the row, and the only one whose per-session items
     already came from the DSP. Both inputs are COMMITTED, so a skip here is a wiring defect and never
     an absent recording. `inputs` and not `input`: the one-input CASES diff keys by node and would
     compare this wrapper against a node-export. */
  {
    const mxOne = (f) => {
      const q = join(ROOT, 'uploads', f);
      return existsSync(q) ? readFileSync(q, 'utf8') : null;
    };
    const mxFix = (f) => {
      const q = join(ROOT, 'uploads', f);
      if (!existsSync(q)) return undefined;
      try {
        return JSON.parse(readFileSync(q, 'utf8'));
      } catch {
        return undefined; // unreadable → the leg self-skips rather than asserting on a parse error
      }
    };
    const mxA = mxOne('synthetic_motiondex_acc.txt');
    const mxB = mxOne('synthetic_motiondex_series_n2_acc.txt');
    const mxSeries = mxFix('synthetic_motiondex_series.export.json');
    if (mxA && mxB && mxSeries !== undefined) out.motiondex_series_export = { inputs: [mxA, mxB], fixture: mxSeries, fixtureFile: 'synthetic_motiondex_series.export.json' };
  }
  return out;
}

// host realms for the co-load-manifest gate (PPGDEX-FOLLOWUPS §5) — each must co-load every
// dex-coload module; the gate reds if a future add misses a host (the -IV §5 silent-drop class).
function readHosts() {
  const wanted = ['Data Unifier.html', 'OverDex.html', 'Dex-Test-Suite.html', 'tests/run-tests.mjs'];
  const out = {};
  for (const f of wanted) {
    const p = join(ROOT, f);
    if (existsSync(p)) out[f] = readFileSync(p, 'utf8');
  }
  return out;
}

// app bundle SOURCES for the Co-load §1 exhaustiveness gate (CROSS-MODULE-RUNTIME-COVERAGE-FOLLOWUPS
// §1) — each *.src.html's <script src> list records which cross/coimport aux modules it bundles; the
// gate asserts dex-coload.js's nodeModules: leg EQUALS that fleet set (browser fetches the same files).
function readSrcHtml() {
  /* ── DERIVED FROM THE TREE, NOT CURATED (2026-09-27) ────────────────────────────────────────────
     The hand-written list omitted `MotionDex.src.html` while including `Integrator.src.html`, so it held
     EIGHT names and was missing one of the nine authored shells. SEVEN gate groups read `env.srcHtml`
     — the CSP gate, the csp-strict gate, the §3 source gate, the shells gate and two co-load legs — so
     none of them had ever examined MotionDex's shell. The omission survived because the shells gate
     guards its input with `names.length >= 8`: a FLOOR, met by the wrong eight. A floor cannot detect
     exclusion, since the excluded member is exactly the one it does not count.
     Found 2026-09-27 by a population EQUALITY in the co-load order group, which expected CLAUDE.md's
     five delegating apps and got four. Deriving removes the class rather than re-curating the list, and
     it FAILS CLOSED on an implausibly short result, because reading zero shells is indistinguishable
     from nine clean ones here (§4b). */
  /* ⚠️ THE ORCHESTRATOR SHELLS ARE EXCLUDED, WITH A REASON, and the exclusion is a finding not a
     preference. Deriving ALL 11 shells pulls in `Data Unifier.src.html` and `OverDex.src.html`, whose
     bundled modules have never been classified by `Co-load §1b`: adding them reds it with 19 UNCLASSIFIED
     names (every signal adapter, signal-orchestrate/spec/adapters, night-seal.js, overdex-walk.js,
     verdict.js …). That is a real gap and a unit of its own — classifying 19 modules is a per-module
     judgement between "co-load it + RESOLVE" and "RUNTIME_EXEMPT with a reason" — so it is logged as
     residue 2026-09-27-orchestrator-shells-unclassified-by-coload rather than resolved inside a unit
     about load ORDER. The defect actually found here was the MotionDex omission; the orchestrators are a
     scope expansion discovered alongside it, and conflating the two would make this PR unreviewable. */
  /* The orchestrator shells were excluded here while their bundled modules were unclassified (17 names
     reddening `Co-load §1b`). They are classified as of 2026-09-27 — six RESOLVE entries for the modules
     that expose a global, eleven vendor adapters exempt under §5's adapter-id equality — so the list is
     now every authored shell with no carve-out. */
  const wanted = readdirSync(ROOT)
    .filter((f) => /^[A-Za-z][A-Za-z0-9 ]*\.src\.html$/.test(f))
    .sort();
  /* THE FLOOR FOLLOWS THE TREE: 12 shells since EEGDex.src.html landed 2026-11-10. A floor left at 11
     cannot notice the newest shell disappearing, which is the one failure a floor is here to catch. */
  if (wanted.length < 12) throw new Error('readSrcHtml: only ' + wanted.length + ' *.src.html found — refusing a list that short rather than reporting clean over it');
  const out = {};
  for (const f of wanted) {
    const p = join(ROOT, f);
    if (existsSync(p)) out[f] = readFileSync(p, 'utf8');
  }
  return out;
}

/* DEAD-FIELD-HINTS-FLEET §5 — the dead-field-hint gate resolves each node's `lbl_*` writes against
   the ids that node's OWN .src.html defines, so it needs both halves together. Returns the surface
   text too (rather than leaning on readSrcHtml) because that list omits MotionDex and carries
   Integrator: a node missing from it would contribute zero ids and read as trivially clean, which is
   the vacuous-pass this gate exists to prevent. The JS list is READ FROM the <script src> block the
   bundler inlines — never globbed — so a module added to a node is covered automatically. */
function readNodeSurfaces() {
  const out = {};
  for (const node of ['CPAPDex', 'ECGDex', 'GlucoDex', 'HRVDex', 'MotionDex', 'OxyDex', 'PpgDex', 'PulseDex']) {
    const p = join(ROOT, node + '.src.html');
    if (!existsSync(p)) continue;
    const html = readFileSync(p, 'utf8');
    const js = {};
    for (const m of html.matchAll(/<script[^>]*src="([^"]+\.js)"/g)) {
      if (/^https?:/i.test(m[1])) continue;
      const jp = join(ROOT, m[1]);
      if (existsSync(jp)) js[m[1]] = readFileSync(jp, 'utf8');
    }
    out[node] = { html: html, js: js };
  }
  return out;
}

/* CLAUDE.md wins on every conflict and is the first thing a session reads — so a FALSE claim in it
   misleads more reliably than a bug does. Nothing checked its factual assertions, and one had rotted:
   it said `clock.js` is "inlined by the owned bundler into every bundle" when three of the eight app
   bundles do not carry it at all, leaving `DexClock` undefined there. Nothing in CI could see it.

   The gatable subset is narrow ON PURPOSE. Auto-extracting every path CLAUDE.md names and asserting it
   exists was measured first and REJECTED: 11 of 75 read as "missing", nearly all legitimately so
   (ledgers deliberately retired into `provenance/` fragments, corpus suffixes like `_ECG.txt`, the
   `Foo.html` placeholder, two `*-list.txt` files killed in July) — ~15 % false positives, which is the
   noisy red that gets routed around rather than read.

   So claims are OPT-IN and carry their own value: CLAUDE.md writes `CLAIM <name> = <number>` inline and
   this reads the tree for the same number. Prose stays prose; only the number is load-bearing, so the
   gate cannot drift into policing wording. Node-lane only (fs reads) — the browser lane has no readdir,
   so `env.claudeMdClaims` is undefined there and the group SKIPs, mirroring docs-ledger/release-ledger. */
/* TABLE PROVENANCE — PUBLISHED-NUMBER-PROVENANCE-2026-09-15 §4, phase 2.
   `CLAIM` is right for a number in a sentence and far too heavy for a 20-number table. A table wants
   ONE footer carrying GATE-B's triple — producer, inputs, output — in a form Markdown already holds:

     <!-- TABLE-PROVENANCE producer=<path> invocation="<argv>" inputs=<path|12hex> [inputsDigest=<12hex>] [foldGeneration=<12hex>] [foldNights=<n>] [foldStamped=<n>] [foldScope=all|only-<n>] output=<12hex> generated=<YYYY-MM-DD> -->
   `inputsDigest=` (beside a resolvable `inputs=` path) is the upstream-DAG hash: recomputed over the
   git-tracked files under that path on every run, so the stamp can CLEAR, not only flag.

   THE OUTPUT HASH IS OVER THE TABLE TEXT ITSELF, and that is the load-bearing part. It makes the
   exact failure the decay sweep measured — prose drifting from the artifact it reports — mechanically
   visible, because hand-editing a cell without re-running the producer changes the text and breaks
   the hash. Nothing else here needs the corpus, so it works in CI.

   ⚠️ DO NOT extend this into a prose scanner. §2 of that brief BUILT one, measured it (45 flags, and
   every one of 4 sampled a false positive, from four DISTINCT mechanisms), and refused it: statcheck's
   precision comes from NHST's rigid convention, not from the checking, and discursive prose has
   nothing for a parser to grip. The marker is not the cheaper option — it is the only one that works,
   because it CREATES the stereotypy the method depends on. */
/* CAPTURE-NIGHT-SEAL phase C — the committed tepna-seal/1 vector and its four sealer-built plants, as
   bytes, so the node lane judges the in-page reader on the SAME bytes the Python and Node readers are
   judged on. Node-lane only (fs); the browser lane runs the same reader through browser-gates. */
function readSealVectors() {
  try {
    const dir = join(ROOT, 'capture-host', 'tests', 'vectors', 'tepna-seal-1');
    const exp = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
    const plantsExp = JSON.parse(readFileSync(join(dir, 'plants', 'expected.json'), 'utf8'));
    const plants = {};
    for (const [name, rec] of Object.entries(plantsExp)) plants[name] = { expect: rec.expect, bytes: new Uint8Array(readFileSync(join(dir, 'plants', rec.file))) };
    return { expected: exp, vector: new Uint8Array(readFileSync(join(dir, exp.seal))), plants, kindsSource: readFileSync(join(ROOT, 'tools', 'verify-seals.mjs'), 'utf8') };
  } catch (_) {
    return null;
  }
}

/* The harness is synchronous and WebCrypto is promise-only, so the reader RUNS HERE, in the same
   co-loaded realm the suite tests (ctx.NightSeal), and the group asserts on what it returned. The
   seven plants: four sealer-built (committed under plants/), three built here from the base vector
   exactly as the browser-gates leg builds them (a wrong card key · a stale known revision · a forged
   header). Nothing is stubbed: a failure to run is a result with `error`, not a skip. */
async function runSealReader(ctx) {
  const V = readSealVectors();
  const NS = ctx.NightSeal;
  if (!V || !NS) return null;
  const exp = V.expected;
  const good = { cardKey: NS.fromHex(exp.cardKeyHex), pinnedFingerprint: exp.boxKeyFingerprint };
  const run = async (bytes, opts) => {
    try {
      const r = await NS.unseal(bytes, opts);
      const tampered = [];
      for (const name of Object.keys(r.files)) {
        try {
          await r.verify(name);
        } catch (e) {
          tampered.push({ name, kind: e.kind });
        }
      }
      return { ok: true, consent: r.consent, files: Object.keys(r.files).sort(), oxum: r.bagInfo['Payload-Oxum'], tampered, header: r.header };
    } catch (e) {
      return { ok: false, kind: e && e.kind ? e.kind : null, detail: e && e.detail ? e.detail : String((e && e.message) || e), refused: !!(e && e.refused) };
    }
  };
  const out = { expected: exp, kinds: NS.KINDS, kindsSource: V.kindsSource, vector: await run(V.vector, good), plants: {} };
  for (const [name, pl] of Object.entries(V.plants)) out.plants[name] = { expect: pl.expect, ...(await run(pl.bytes, good)) };
  out.plants['wrong card key'] = { expect: 'card-key', ...(await run(V.vector, { cardKey: NS.fromHex('101112131415161718191a1b1c1d1e1f'), pinnedFingerprint: exp.boxKeyFingerprint })) };
  out.plants['stale revision'] = { expect: 'revision', ...(await run(V.vector, { ...good, knownRevision: 2 })) };
  // Bytes after the payload sit outside the signature, so all three readers refuse them (Tern #23753).
  const withTail = (extra) => {
    const b = new Uint8Array(V.vector.length + extra.length);
    b.set(V.vector);
    b.set(extra, V.vector.length);
    return b;
  };
  out.tails = { size: V.vector.length, zeros: await run(withTail(new Uint8Array(4096)), good), copy: await run(withTail(V.vector), good) };
  const blob = V.vector;
  const n = 10,
    dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const hlen = dv.getUint32(n);
  const hdr = JSON.parse(new TextDecoder().decode(blob.subarray(n + 4, n + 4 + hlen)));
  hdr.night = '2026-09-21';
  const nh = new TextEncoder().encode(JSON.stringify(hdr, Object.keys(hdr).sort()));
  const forged = new Uint8Array(n + 4 + nh.length + (blob.length - (n + 4 + hlen)));
  forged.set(blob.subarray(0, n), 0);
  new DataView(forged.buffer).setUint32(n, nh.length);
  forged.set(nh, n + 4);
  forged.set(blob.subarray(n + 4 + hlen), n + 4 + nh.length);
  out.plants['forged header'] = { expect: 'signature', ...(await run(forged, good)) };
  // the verdict objects the page would emit, validated by the co-loaded verdict.js
  out.verdicts = {
    pass: NS.verdict({ status: 'PASS', header: out.vector.header || exp.header, consent: null, streams: { opened: 3, verified: 3, tampered: [] }, file: exp.seal }),
    fail: NS.verdict({ status: 'FAIL', kind: 'manifest:data/x.csv', detail: '1 stream', header: exp.header, streams: { opened: 3, verified: 2, tampered: ['x.csv'] }, file: exp.seal }),
    notRun: NS.verdict({ status: 'NOT_RUN', detail: 'no card key', streams: { opened: 0, verified: 0, tampered: [] }, file: exp.seal })
  };
  out.badges = {
    pass: NS.badge({ status: 'PASS', header: exp.header, streams: { opened: 3, verified: 3, tampered: [] } }),
    tampered: NS.badge({ status: 'FAIL', kind: 'manifest:data/a.csv', streams: { opened: 3, verified: 2, tampered: ['a.csv'] } }),
    unknownKey: NS.badge({ status: 'FAIL', kind: 'fingerprint' }),
    unlisted: NS.badge({ status: 'FAIL', kind: 'manifest:data/a.csv', detail: 'present in data/ and not listed in manifest-sha256.txt', streams: { opened: 0, verified: 0, tampered: [] } }),
    legacy: NS.badge(null)
  };
  return out;
}

/* Re-resolve every `analysis/published-numbers/*.json` record against the committed corpus it
   names. A record records the files it read; it does not record WHICH FOLD produced them, and the
   2026-09-22 whole-corpus re-fold moved 288 of 288 comparable exports without changing one path.
   An import failure is returned as an ERROR the group reds on, never as an absent env that skips. */
async function readPublishedCorpus() {
  try {
    const M = await import('../tools/fold-generation.mjs');
    const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
    const { identity, rows } = M.auditRecords({ cwd: ROOT });
    const verdict = M.allVerdict(rows, identity, { commit: null });
    return {
      error: null,
      identity,
      rows,
      verdict,
      verdictErrors: Verdict.validate(verdict).errors || [],
      supersededName: M.supersededName,
      trio: M.TRIO,
      recordIndent: M.recordIndent,
      /* The record FILES, text and all. The cut-tree legs read strings only — no corpus walk. */
      records: M.readRecords(M.RECORD_DIR, { cwd: ROOT }).map((r) => ({ ...r, text: readFileSync(join(ROOT, M.RECORD_DIR, r.name), 'utf8') })),
      compare: (record, cut) => M.compareRecord(record, identity, cut),
      /* THE PRODUCERS THAT WRITE `producerCommit`, as TEXT. Population DERIVED, never curated: every
         `tools/*.mjs` carrying a `producerCommit:` property at statement position. The owner module is
         excluded BY NAME because it holds the shared note and names the field in prose and in its own
         selftest objects, so a scan including it would be reading its own documentation; `ownerHits`
         reports what that exclusion actually dropped, so the choice stays measurable. The DIRECTORY
         scope is measured, not assumed: on 2026-11-01 a tree-wide scan over `*.js`, `*.mjs`, `*.py`
         and `*.html` found all six write sites under `tools/`, so this walk sees the whole set. */
      producers: (() => {
        const OWNER = 'fold-generation.mjs';
        const dir = join(ROOT, 'tools');
        const out = { owner: `tools/${OWNER}`, note: M.PRODUCER_COMMIT_NOTE, files: [], ownerHits: 0 };
        for (const f of readdirSync(dir)
          .filter((x) => /\.mjs$/.test(x))
          .sort()) {
          const text = readFileSync(join(dir, f), 'utf8');
          if (f === OWNER) {
            out.ownerHits = (text.match(/^[ \t]*producerCommit:/gm) || []).length;
            continue;
          }
          if (!/^[ \t]*producerCommit:/m.test(text)) continue;
          out.files.push({ name: `tools/${f}`, text });
        }
        return out;
      })(),
      scoped: (nights) => M.corpusIdentity(identity.root || M.TRIO, { cwd: ROOT, nights })
    };
  } catch (e) {
    return { error: String((e && e.message) || e), identity: null, rows: [], verdict: null, verdictErrors: [] };
  }
}

function readTableProvenance() {
  /* THE PARSE, THE ROOT LIST AND THE TABLE-ABOVE WALK LIVE IN `tools/table-provenance-core.mjs`, so a
     leg can plant a document instead of needing a stamp committed somewhere. Row
     `2026-11-08-twenty-papers-carry-no-claim-marker-and-the-resolver-skips-papers` measured what the
     closure cost: this scan omitted `papers/` and no leg could say so. What stays here is what needs
     the tree and git — the upstream-dag digest. */
  const sha12 = tpSha12;
  const out = { stamps: [], malformed: [], sha12, roots: TP_ROOTS, parse: tpParseStamps, files: [] };
  const files = [];
  for (const root of TP_ROOTS) {
    const d = join(ROOT, root.dir);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) if (tpRootAccepts(root, f)) files.push(join(root.dir, f));
  }
  for (const f of TP_FILES) if (existsSync(join(ROOT, f))) files.push(f);
  out.files = files;
  for (const rel of files) {
    const text = readFileSync(join(ROOT, rel), 'utf8');
    const got = tpParseStamps(text, rel);
    out.malformed.push(...got.malformed);
    for (const st of got.stamps) {
      const attrs = st;
      if (attrs.inputsDigest) {
        if (!attrs.inputs || attrs.inputs.indexOf('/') < 0) st.inputsDigestReason = 'inputsDigest= needs a resolvable inputs= path';
        else {
          /* The trio folds are not in git. The committed index gives the same `path\0sha12` list for them. */
          const index = attrs.inputs === TRIO_REL ? readFoldIndex(ROOT) : null;
          const tracked = index ? index.paths : trackedUnder(attrs.inputs);
          if (tracked == null) st.inputsDigestReason = 'git ls-files unavailable — the tracked set cannot be enumerated';
          else if (!tracked.length) st.inputsDigestReason = 'no git-tracked file under ' + attrs.inputs;
          else {
            try {
              st.actualInputsDigest = index
                ? sha12(tracked.map((f) => f + '\0' + index.sha256Of(f).slice(0, 12)).join('\n'))
                : digestOver(tracked.map((f) => ({ path: f, bytes: readFileSync(join(ROOT, f)) })));
              st.inputsTracked = tracked.length;
            } catch (e) {
              st.inputsDigestReason = 'unreadable input: ' + String((e && e.message) || e).slice(0, 80);
            }
          }
        }
      }
      out.stamps.push(st);
    }
  }
  out.digestOver = digestOver;
  return out;

  function digestOver(entries) {
    return sha12(entries.map((e) => e.path + '\0' + sha12(e.bytes)).join('\n'));
  }
  function trackedUnder(rel) {
    try {
      const out = execSync('git ls-files -z -- ' + JSON.stringify(rel), { cwd: ROOT, encoding: 'buffer', maxBuffer: 128 * 1024 * 1024 });
      return out.toString('utf8').split('\0').filter(Boolean);
    } catch (_) {
      return null;
    }
  }
}

function readClaudeMdClaims() {
  const cm = join(ROOT, 'CLAUDE.md');
  if (!existsSync(cm)) return undefined;
  const claudeMd = readFileSync(cm, 'utf8');

  /* The number pattern is DELIBERATELY permissive, and the gate rejects what it should not have
     matched. `(\d+)` alone silently TRUNCATES: `CLAIM x = 5.5` yielded 5, so a fractional claim could
     pass a check it should fail — in the gate whose whole job is stopping CLAUDE.md from lying.
     Tightening to `(?!\.\d)` fixes the truncation and replaces it with SILENCE: the claim stops being
     parsed at all, and a claim nobody checks is the same defect one level up. So it matches the
     decimal, and `claimsMalformed` carries it to an assertion that reds by name. */
  const claims = {};
  const claimsMalformed = [];
  for (const m of claudeMd.matchAll(/CLAIM\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*(-?\d+(?:\.\d+)?)/g)) {
    const raw = m[2];
    if (!/^\d+$/.test(raw)) {
      claimsMalformed.push(m[1] + ' = ' + raw);
      continue;
    }
    claims[m[1]] = Number(raw);
  }

  /* Read from the SHIPPED bundle, not from source or a builder list: the question this claim answers is
     what a user's browser actually gets. `data-inline-src` is the owned bundler's marker.

     ⚠ THIS LIST IS HAND-WRITTEN, SO A NEW APP MUST JOIN IT. EEGDex shipped its bundle on 2026-11-14
     and this list still held eight names on 2026-11-15, so the claim counted carriers over EIGHT app
     bundles and read health about a ninth it never opened. A count over a stale population is the
     shape of a gate that examines nothing. The `missingBundles` leg below reds a name that vanishes;
     nothing but this comment reds a name that was never added. */
  const APP_BUNDLES = ['OxyDex.html', 'PulseDex.html', 'HRVDex.html', 'ECGDex.html', 'PpgDex.html', 'GlucoDex.html', 'CPAPDex.html', 'MotionDex.html', 'EEGDex.html'];
  const clockBundles = [];
  const missingBundles = [];
  for (const b of APP_BUNDLES) {
    const p = join(ROOT, b);
    if (!existsSync(p)) {
      missingBundles.push(b);
      continue;
    }
    if (/data-inline-src="clock\.js"/.test(readFileSync(p, 'utf8'))) clockBundles.push(b);
  }

  // What the builder says it owns, read FROM the builder rather than restated here.
  let ownedBundles = null,
    orchestrators = null;
  try {
    const src = readFileSync(join(ROOT, 'tools', 'build.mjs'), 'utf8');
    const om = src.match(/ORCHESTRATORS\s*=\s*\[([^\]]*)\]/);
    if (om)
      orchestrators = om[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean).length;
    const mg = readFileSync(join(ROOT, 'manifest-gate.js'), 'utf8');
    const bm = mg.match(/MANIFEST_BUNDLES\s*=\s*\[([^\]]*)\]/);
    if (bm && orchestrators != null) {
      ownedBundles =
        bm[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean).length + orchestrators;
    }
  } catch {
    /* unreadable ⇒ leave null. `null` means UNKNOWN and the assertion reports that; it must never
       collapse to 0, which would read as "the builder owns nothing" and pass a wrong CLAIM. */
  }

  /* ── SOURCED CLAIMS: `CLAIM <name> = <value> FROM <path>#<pointer>` ──────────────────────────────
     The three claims above each need a BESPOKE resolver written into the gate, which is why there are
     three of them and not thirty. A sourced claim carries its own resolver: the marker names the
     committed artifact and the key inside it, so one generic checker covers any number any tool can
     be made to emit.

     WHY THIS SHAPE AND NOT A PROSE SCANNER. Measured 2026-09-15 over `briefs/ audits/ docs/`: a
     statcheck-style scan for a ratio beside its percentage found 213 candidates and flagged 45, and
     every one of the four sampled was a FALSE POSITIVE — a threshold (`28 of 28 fail the 80 % floor`),
     a sequence (`nf = 219/220/221 — a 16 % swing`), a transition (`61/319 -> 118/319 = 36 %`, where the
     percentage belongs to the second pair), and an adjacent table column supplying a different
     denominator (15/179 = 8.4 %, not 15/164). Tightening until those die leaves 14 candidates and ZERO
     disagreements — precise and empty. statcheck works because NHST reporting is rigidly stereotyped;
     its precision comes from the CONVENTION, not from the checking. Tepna's briefs have no such
     convention, so a marker that CREATES one is not the cheaper option, it is the only one that works.

     REFUSAL IS LOUD AND IS THE POINT. An unresolvable source reds; it never skips. A claim whose
     artifact vanished is exactly the stale number this exists to catch, and a checker that fell silent
     there would report health about something it never examined. */
  const sourced = [];
  const CLAIM_FROM = /CLAIM\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*(-?\d+(?:\.\d+)?)\s+FROM\s+([^\s#`]+)#([A-Za-z0-9_./-]+)/g;
  /* ONE REACH, TWO READERS. This scan listed `briefs/*.md` plus `CLAUDE.md`, and `papers/*.html` since
     2026-09-22 (the preprints state a re-cut correction block as sourced CLAIMs against
     analysis/published-numbers/*.json, owner ruling D9.1). The stamp reader beside it declares its reach
     as DATA in `tools/table-provenance-core.mjs`, over four roots. So the two readers disagreed, and a
     marker under `docs/` went unread: measured 2026-11-15 at f1d3eb0bd, `docs/CLAUDE-MD-RATIONALE.md`
     carries 1 sourced marker, which resolves and agrees, and `audits/*.md` carries none. One marker is
     the whole population today, and the asymmetry is the defect, because `CLAUDE.md` names that file as
     the record behind every rule. Both readers now enumerate `STAMP_ROOTS` + `STAMP_FILES`.
     NON-RECURSIVE IS LOAD-BEARING HERE. `docs/papers/*.html` holds 119 further markers, and
     `build-docs.mjs --list-owned` declares those files GENERATED copies of `papers/*.html`, which this
     scan already reads. A recursive walk would resolve each twin twice and report a population that
     double-counts one artifact. `docs/` accepts `.md` only, so the served bundles under `docs/` stay out
     by the same root list. */
  const claimRootCounts = {};
  const claimFiles = [];
  for (const root of TP_ROOTS) {
    claimRootCounts[root.dir] = { files: 0, markers: 0 };
    const d = join(ROOT, root.dir);
    if (!existsSync(d)) continue;
    try {
      for (const f of readdirSync(d)) {
        if (!tpRootAccepts(root, f)) continue;
        const rel = root.dir + '/' + f;
        claimFiles.push([rel, readFileSync(join(ROOT, rel), 'utf8')]);
        claimRootCounts[root.dir].files++;
      }
    } catch {
      /* unreadable root ⇒ the other roots stand. `claimRootCounts` then reports 0 files for this one,
         so the shortfall is visible as a count and never as a silent pass. */
    }
  }
  for (const f of TP_FILES) {
    claimRootCounts[f] = { files: 0, markers: 0 };
    if (!existsSync(join(ROOT, f))) continue;
    claimFiles.push([f, f === 'CLAUDE.md' ? claudeMd : readFileSync(join(ROOT, f), 'utf8')]);
    claimRootCounts[f].files++;
  }
  for (const [where, text] of claimFiles) {
    const rootKey = where.indexOf('/') < 0 ? where : where.slice(0, where.indexOf('/'));
    for (const m of text.matchAll(CLAIM_FROM)) {
      const [, name, raw, file, pointer] = m;
      if (claimRootCounts[rootKey]) claimRootCounts[rootKey].markers++;
      const rec = { name, where, file, pointer, stated: Number(raw), actual: null, reason: null };
      /* A `.json` pointer and a `.js`/`.mjs` IDENTIFIER both resolve here (`tools/claim-source.mjs`).
         The JSON-only resolver read a code source as `unreadable/invalid JSON` — a refusal about the
         file FORMAT, worded as a broken artifact — so #3389 could not bind a number that lives in
         `clock.js` without publishing it into a JSON first, which is a second source of truth for a
         constant that already has one. */
      const got = resolveSourcedClaim({ file, pointer }, (f) => {
        const a = join(ROOT, f);
        if (!existsSync(a)) return null;
        try {
          return readFileSync(a, 'utf8');
        } catch {
          return null;
        }
      });
      rec.kind = got.kind;
      rec.actual = got.actual;
      rec.reason = got.reason;
      /* ONE NUMBER, ONE MECHANISM. `docs-constants.mjs` CHECKS pins a number whose doc side carries no
         marker; a CLAIM pins one whose doc side does. A code-sourced CLAIM on a constant CHECKS already
         pins is the overlap the row names — two gates on one number, and which one bites decided by
         whichever a session reached for. */
      if (!rec.reason && got.kind === 'code') {
        const pin = pinnedByDocsConstants(DOCS_CONSTANTS_CHECKS, file, pointer);
        if (pin.pinned) rec.reason = 'already pinned by tools/docs-constants.mjs CHECKS (' + pin.by + ') — one number gets one mechanism: drop this marker or drop that check';
      }
      sourced.push(rec);
    }
  }

  /* ── VERIFIED-BY: a DONE brief names the test that proves it (BRIEF-TEST-LINKS) ─────────────────
     The same reach as the sourced claims, narrowed to `briefs/`: a link names a test, and only a brief
     makes the "this holds" statement the link backs. `tools/verified-by-core.mjs` is the one parser
     and the one resolver; `tools/brief-verified-by.mjs` asks only whether a link is present. A link
     whose file or test is gone REDS here, never skips — that is the rot this exists to catch. */
  const verifiedBy = [];
  let verifiedByFiles = 0;
  const readRepo = (f) => {
    const a = join(ROOT, f);
    if (!existsSync(a)) return null;
    try {
      return readFileSync(a, 'utf8');
    } catch {
      return null;
    }
  };
  for (const [where, text] of claimFiles) {
    if (where.indexOf('briefs/') !== 0) continue;
    verifiedByFiles++;
    for (const link of verifiedByCore.parseVerifiedBy(text)) {
      const got = verifiedByCore.resolveVerifiedBy(link, readRepo);
      verifiedBy.push({ where, line: link.line, kind: link.kind, path: link.path, needle: link.needle, matches: got.matches, reason: got.reason });
    }
  }

  return {
    claudeMd,
    claims,
    claimsMalformed,
    clockBundles,
    missingBundles,
    appBundles: APP_BUNDLES,
    ownedBundles,
    orchestrators,
    sourced,
    verifiedBy,
    verifiedByFiles,
    verifiedByCore,
    claimFilesScanned: claimFiles.length,
    claimRootCounts,
    docsConstantsPins: docsConstantsPins(DOCS_CONSTANTS_CHECKS)
  };
}

/* N1 (PRIVACY-SECURITY-AUDIT-FINDINGS-2026-07-13): the standalone, unbundled analysis/research pages +
   the landing page are same-origin surfaces that ingest recordings and persist checkpoints. They must
   carry the CSP egress/injection backstop the 10 owned bundles do. Node-lane only (fs read); the browser
   lane has no readdir, so env.nonBundleCsp is undefined there and the group SKIPs. `self` = pages that
   fetch the local corpus (connect-src 'self'); the rest lock connect-src 'none'. */
const NON_BUNDLE_CSP_NONE = [
  'cgm-hrv-coupling-analysis.html',
  'hrv-confound-analysis.html',
  'nights-icc-analysis.html',
  'sensor-trio-power-analysis.html',
  'sensor-trio-night.html',
  'clock-agreement-night.html',
  'event-response-night.html',
  'mask-leak-night.html',
  'breathing-rate-night.html',
  'treatment-response-analysis.html',
  'sigma-no-reference-analysis.html',
  'qrs-equiv-analysis.html',
  'qrs-yield-analysis.html',
  'cohort-harness.html',
  'cohort-runner.html',
  'cohort-regression.html',
  'PAT Feasibility.html',
  'index.html'
];
/* PAPER-ODI4-REPRODUCIBILITY §6.3 — `odi-bias-analysis.html` moved from 'none' to 'self' because its
     SubjectA path FETCHES five committed LOCAL sample files, and under 'none' the browser refused every
     one: the page rendered an EMPTY TABLE with no error a reader would see, so the paper's own recipe
     could not be followed by anyone. Measured: 'none' -> 0 rows / 10 CSP errors; 'self' -> 5 nights,
     5 rows, 0 errors. 'self' still blocks every REMOTE origin, so the no-network invariant holds —
     same-origin cannot reach a CDN, a DOI or a dataset. Identical reasoning to CPAPDex.src.html, which
     already takes 'self' for exactly this reason. A page belongs in `self` ONLY if it demonstrably
     fetches a committed local corpus; the default for everything else stays 'none'. */
const NON_BUNDLE_CSP_SELF = ['PpgDex Fusion Prototype.html', 'odi-bias-analysis.html'];

/* THE POPULATION IS DERIVED, BECAUSE A HAND-WRITTEN ONE CANNOT REPORT A PAGE IT NEVER SAW. Residue
   `2026-11-08-two-bundles-carry-connect-src-self` states the harm of an unbounded relaxation: later
   code in a relaxed surface reaches the whole served origin. The two lists above are the DECLARED
   classification, and `existsSync` guarded them, so a renamed page left this gate in silence, and a
   new page that relaxes `connect-src` entered the tree unexamined.
   This function reads the tree instead. Every root `*.html` that carries a CSP meta, is not a
   `*.src.html`, and has no `*.src.html` beside it, must sit in exactly one declared class. The
   `*.src.html` test is what makes a page a BUILT bundle, and group 8d covers those.
   Only 20 kB of each head is read, because the meta sits in `<head>` and a bundle is megabytes. */
/* A NEW PAGE HAS NO BUILD IN ITS OWN PR. An author PR carries no build output, so the walker commits the
   first build after the merge. Until then the page is read from its template, so its CSP is examined in the
   PR that adds it, and a page that is in no class reds there and not on main. */
const analysisSource = (f) => join(ROOT, 'analysis-src', f + '.src');
const pagePath = (f) => (existsSync(join(ROOT, f)) ? join(ROOT, f) : analysisSource(f));

function readNonBundleCspAudit() {
  const declared = NON_BUNDLE_CSP_NONE.concat(NON_BUNDLE_CSP_SELF);
  const missing = declared.filter((f) => !existsSync(pagePath(f)));
  const unbuilt = readdirSync(join(ROOT, 'analysis-src'))
    .filter((n) => n.endsWith('.html.src'))
    .map((n) => n.slice(0, -4))
    .filter((n) => !existsSync(join(ROOT, n)));
  const cspBearing = [];
  const unclassified = [];
  for (const f of readdirSync(ROOT)
    .filter((n) => n.endsWith('.html'))
    .concat(unbuilt)
    .sort()) {
    if (f.endsWith('.src.html')) continue;
    if (existsSync(join(ROOT, f.replace(/\.html$/, '.src.html')))) continue;
    const fd = openSync(pagePath(f), 'r');
    let head = '';
    try {
      const buf = Buffer.alloc(20000);
      head = buf.subarray(0, readSync(fd, buf, 0, 20000, 0)).toString('utf8');
    } finally {
      closeSync(fd);
    }
    if (!/http-equiv=["']Content-Security-Policy/i.test(head)) continue;
    cspBearing.push(f);
    if (!declared.includes(f)) unclassified.push(f);
  }
  return { declared, missing, cspBearing, unclassified, none: NON_BUNDLE_CSP_NONE.slice(), self: NON_BUNDLE_CSP_SELF.slice() };
}

function readNonBundleCsp() {
  const out = {};
  for (const f of NON_BUNDLE_CSP_NONE) {
    const p = pagePath(f);
    if (existsSync(p)) out[f] = { html: readFileSync(p, 'utf8'), connect: 'none' };
  }
  for (const f of NON_BUNDLE_CSP_SELF) {
    const p = pagePath(f);
    if (existsSync(p)) out[f] = { html: readFileSync(p, 'utf8'), connect: 'self' };
  }
  return out;
}

/* CAPTURE-FILENAME SUFFIX PARITY (#2215 · #2219 · #2221) — every reader of the capture-host layout, as
   TEXT. `writers.capture_filename` upper-cases the stream tag, and three readers written from a brief's
   lowercase spelling (`*_rtclog.csv`) matched NOTHING on any real night; the gate that covered one of
   them asserted the same lowercase literal, so it encoded the defect. The group derives the EMITTED set
   from the writer's own call sites and checks every comparison in every reader against it — writers and
   readers both, because the class is "nobody compared the two". Scope is DERIVED (every root `*.js`,
   `tools/`, `capture-host/` + its `tools/`), never curated: a curated list is how `trio-batch.mjs` sat
   outside `env.sources` for its first months. Tests are out — they name a wrong form on purpose.
   Node-lane only; the browser lane SKIPs (mirrors docs-ledger / release-ledger). */
/* CODEGEN MANIFESTS — the authored manifests the three generators project from. Read as RAW TEXT
   as well as parsed, because the `status` retirement is asserted on the presence of the KEY: a
   re-added `"status": null` would parse to a falsy value and slip a value-based check, which is the
   same shape as the field it replaced — a claim nothing examines. */
/* SERVED MARKDOWN TWINS — every `docs/**.md` that also exists at the repo root. build-docs.mjs
   writes a docs/ file only where a root twin exists AND the extension survives its asset filter,
   which drops Markdown entirely — so an `.md` twin is a SERVED COPY that no builder maintains,
   sitting beside an `.html` twin that one does. Report the whole population, not just the twins,
   so the gate can pin the set as an equality rather than trusting a floor. */
function readDocsMdTwins() {
  const dir = join(ROOT, 'docs');
  if (!existsSync(dir)) return null;
  const out = [];
  let total = 0;
  const walkMd = (d) => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      if (statSync(abs).isDirectory()) walkMd(abs);
      else if (name.endsWith('.md')) {
        total++;
        const rel = abs.slice(join(ROOT, 'docs').length + 1);
        const rootTwin = join(ROOT, rel);
        if (existsSync(rootTwin)) out.push({ rel, equal: readFileSync(abs, 'utf8') === readFileSync(rootTwin, 'utf8') });
      }
    }
  };
  walkMd(dir);
  return { total, twins: out };
}

function readCodegenManifests() {
  const dir = join(ROOT, 'codegen/manifests');
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.manifest.json'))
    .map((f) => {
      const text = readFileSync(join(dir, f), 'utf8');
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* a malformed manifest is a different gate's finding — report the raw text either way */
      }
      const metrics = ((json && json.sections) || []).flatMap((s) => s.metrics || []).map((m) => ({ id: m.id, fullName: m.fullName, formula: m.formula, cite: m.cite }));
      return { name: f, warning: (json && json.warning) || null, hasStatusKey: /"status"\s*:/.test(text), metrics };
    });
  /* The page that `dex-gen.js` writes from the EEGDex manifest. `verify:codegen` holds it to the
     manifest, so the authored guide at the root has to agree with this page alone. */
  const gen = join(ROOT, 'codegen/generated/eegdex-reference.html');
  return { dir: 'codegen/manifests', files, eegdexGenerated: existsSync(gen) ? readFileSync(gen, 'utf8') : null };
}

/* codegen frozen-copy comparator — runs `dex-gen.js --check` (byte-compare, writes nothing) of a
   manifest against a committed page, optionally against a copy with one byte appended. cwd is a scratch
   dir so a generator that ignores --check still cannot litter the repo. */
function codegenCheck(manifestRel, generatedRel, tamper) {
  const scratch = mkdtempSync(join(tmpdir(), 'tepna-codegen-'));
  try {
    let target = join(ROOT, generatedRel);
    if (tamper) {
      target = join(scratch, 'tampered.html');
      writeFileSync(target, Buffer.concat([readFileSync(join(ROOT, generatedRel)), Buffer.from('\n<!-- drift -->')]));
    }
    const r = spawnSync(process.execPath, [join(ROOT, 'codegen/dex-gen.js'), join(ROOT, manifestRel), '--check', target], { cwd: scratch, encoding: 'utf8' });
    return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function readCaptureFilenameScan() {
  const pick = (dir, re) => {
    const d = join(ROOT, dir);
    if (!existsSync(d)) return [];
    return readdirSync(d)
      .filter((f) => re.test(f))
      .map((f) => (dir ? `${dir}/${f}` : f));
  };
  const files = [...pick('', /\.js$/), ...pick('tools', /\.(?:m?js|py)$/), ...pick('capture-host', /\.py$/), ...pick('capture-host/tools', /\.py$/)];
  const out = {};
  for (const f of files) out[f] = readFileSync(join(ROOT, f), 'utf8');
  return out;
}

/* DRAWN-AXIS FLAG RATCHET (residue 2026-09-25-drawn-consumers-closure-unverified) — every authored JS
   source that could consume `hostAxis`, as TEXT. The gate in dex-tests.js pins the set of files that
   DECIDE on an `.independent` field while carrying no `deviceDrawn` site, so a new consumer written
   against the column-comparison flag instead of the provenance flag reds. Population is derived, not
   curated: root `*.js` (the bundled runtime sources) + `tools/*.{js,mjs}` (the fleet tooling that
   reads the same axis). `experiments/**` is deliberately out — the probes there read the flag to
   demonstrate its false positive. Node-lane only (fs read); the browser lane SKIPs. */
function readDrawnFlagScan() {
  const pick = (dir, re) => {
    const d = join(ROOT, dir);
    if (!existsSync(d)) return [];
    return readdirSync(d)
      .filter((f) => re.test(f))
      .map((f) => (dir ? `${dir}/${f}` : f));
  };
  const files = [...pick('', /\.js$/), ...pick('tools', /\.m?js$/)];
  const out = {};
  for (const f of files) out[f] = readFileSync(join(ROOT, f), 'utf8');
  return out;
}

/* EXPORT-KIND CENSUS (EXPORT-HYGIENE §2.3) — every authored root `*.js` source, as TEXT, so the suite
   can parse each `exportName(` call site and hold its `kind` against EXPORT_KINDS. `exportName` itself
   never consults the array, so the vocabulary is enforced over the SITES or nowhere. Population is
   derived, not curated: root `*.js` is where all 26 sites live (measured 2026-11-16 over the 522
   tracked `*.js`/`*.mjs` files; nothing under `tools/`, `adapters/` or `experiments/` calls it).
   `dex-export.js` is excluded — it DEFINES the function and names the kinds in prose.
   Node-lane only (fs read); the browser lane SKIPs. */
function readExportKindScan() {
  const out = {};
  for (const f of readdirSync(ROOT).filter((f) => /\.js$/.test(f) && f !== 'dex-export.js')) {
    out[f] = readFileSync(join(ROOT, f), 'utf8');
  }
  return out;
}

/* VALIDITY-SIDECAR READ RATCHET (SAMPLE-VALIDITY-ENVELOPE done-when 4) — every authored JS source that
   can call a sample parser that accepts `runsText`, as TEXT. Root `*.js` (the bundled runtime sources and
   workers), `adapters/*.js` (the SignalAdapters the Unifier routes through) and `tools/*.{js,mjs}` (the fleet
   tooling that parses the same captures). `tools/probe-batteries/**` is out: those are mutation batteries
   that drive a parser on planted text, not readers of a capture. Node-lane only (fs read). */
function readValiditySidecarScan() {
  const pick = (dir, re) => {
    const d = join(ROOT, dir);
    if (!existsSync(d)) return [];
    return readdirSync(d)
      .filter((f) => re.test(f))
      .map((f) => (dir ? `${dir}/${f}` : f));
  };
  const files = [...pick('', /\.js$/), ...pick('adapters', /\.js$/), ...pick('tools', /\.m?js$/)];
  const out = {};
  for (const f of files) out[f] = readFileSync(join(ROOT, f), 'utf8');
  return out;
}

/* §∅ — does `ProvenanceLedger.loadBrowser` REPORT a fragment that did not arrive, or assemble around it?
   `loadNode` throws on an absent `provenance/<App>.json`; the browser loader filtered it and returned a
   smaller view (residue 2026-09-27-loadbrowser-filters-an-absent-fragment-silently). `loadBrowser` is a
   Promise and the assertion harness is synchronous, so the probe is awaited HERE and asserted there (the
   readComputeHashProbe pattern). The fetcher serves the REAL committed fragments off disk and returns null
   for ONE app, the way a deploy that missed a file does — no synthetic ledger, so a change to the real
   fragment set cannot pass the probe while failing the page. */
async function readLedgerBrowserProbe() {
  try {
    const dir = join(ROOT, 'provenance');
    /* A MIDDLE app, deliberately: `provenance/index.json` ends with MotionDex, so probing the LAST app
       would be named correctly even by an implementation that counted after the null-filter — the exact
       positional bug the helper exists to avoid. Both are probed. */
    const miss = 'PpgDex';
    const lastApp = 'MotionDex';
    const serve = (name) => readFileSync(join(dir, name.replace(/^provenance\//, '')), 'utf8');
    const whole = await ProvenanceLedger.loadBrowser(serve);
    const gone = await ProvenanceLedger.loadBrowser((name) => (name === `provenance/${miss}.json` ? null : serve(name)));
    const noIndex = await ProvenanceLedger.loadBrowser((name) => (name === 'provenance/index.json' ? null : serve(name)));
    const lastGone = await ProvenanceLedger.loadBrowser((name) => (name === `provenance/${lastApp}.json` ? null : serve(name)));
    return {
      miss,
      wholeMissing: whole.missing,
      wholeBundles: Object.keys(whole.buildManifest.bundles).length,
      wholeKeys: Object.keys(whole).sort(),
      goneMissing: gone.missing,
      goneBundles: Object.keys(gone.buildManifest.bundles).length,
      goneKeys: Object.keys(gone).sort(),
      goneHasBundle: Object.prototype.hasOwnProperty.call(gone.buildManifest.bundles, `${miss}.html`),
      noIndexMissing: noIndex.missing,
      lastApp,
      lastMissing: lastGone.missing,
      lastBundles: Object.keys(lastGone.buildManifest.bundles).length
    };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

// analysis-tools self-contained gate (LOCAL-DOWNLOAD / file:// fix): the 9 science tools are bundled to
// self-contained single-file HTML by tools/build-analysis.mjs so they run when downloaded to disk. This
// reads each committed tool HTML so the group can assert the file://-safe invariant (no external <script
// src>, no `new Worker('file.js')`). Node-lane only (fs read); browser lane SKIPs.
function readAnalysisTools() {
  const wanted = [
    'cgm-hrv-coupling-analysis.html',
    'hrv-confound-analysis.html',
    'nights-icc-analysis.html',
    'odi-bias-analysis.html',
    'qrs-equiv-analysis.html',
    'qrs-yield-analysis.html',
    'sensor-trio-power-analysis.html',
    'sensor-trio-night.html',
    'sigma-no-reference-analysis.html',
    'treatment-response-analysis.html'
  ];
  const out = {};
  for (const f of wanted) {
    const p = join(ROOT, f);
    if (existsSync(p)) out[f] = readFileSync(p, 'utf8');
  }
  return out;
}

// security · csp-strict (SECURITY-CSP-STRICT-SCRIPT-SRC-2026-07-11): the COMMITTED bundle .html CSP metas,
// so the gate can assert each shipped script-src carries a 'sha256-' hash and NOT 'unsafe-inline'. Only the
// <meta> is kept (not the megabyte body). Node lane has full fs; the browser lane fetches the same slice.
function readBundleCsp() {
  const wanted = ['CPAPDex.html', 'ECGDex.html', 'GlucoDex.html', 'HRVDex.html', 'Integrator.html', 'OxyDex.html', 'PpgDex.html', 'PulseDex.html', 'Data Unifier.html', 'OverDex.html'];
  const out = {};
  for (const f of wanted) {
    const p = join(ROOT, f);
    if (!existsSync(p)) continue;
    const html = readFileSync(p, 'utf8');
    const meta = (html.match(/<meta[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i) || [''])[0];
    if (meta) out[f] = (meta.match(/content="([^"]*)"/i) || ['', ''])[1];
  }
  return out;
}

// docs-ledger gate (DOCS-LEDGER-GATE-2026-07-03): the brief lifecycle, machine-checked. Node-lane only
// (the lane CI runs) — full fs truth: read every briefs/*.md, DOCS-INDEX.md, the root *-BRIEF.md set, and
// recompute the whole-tree path inventory from disk. No committed list mirror: the browser lane can't list
// a directory, so it SKIPs this gate rather than carry a snapshot every PR would have to regenerate
// (CPAP-REAL-CORPUS-FOLLOWUPS-II §4).
/* TOOL-INVOCABILITY SCOPE — DERIVED from the filesystem, never hand-curated (DEEP-AUDIT-III §1.4:
   a curated scope silently stops covering what it was written for). Node-lane only, like docsLedger:
   the browser lane cannot list a directory, so that group SKIPs there. */
function readToolSources() {
  const tdir = join(ROOT, 'tools');
  if (!existsSync(tdir)) return null;
  const out = {};
  for (const n of readdirSync(tdir)
    .filter((f) => f.endsWith('.mjs'))
    .sort())
    out[n] = readFileSync(join(tdir, n), 'utf8');
  return out;
}

/* CITATION-ATTRIBUTION-FOLLOWUPS §3 — hand the gate the ledger and the reader-facing SOURCE, and let
   the gate own the predicate (a precomputed boolean here would move the check out of the gate).
   SCOPE is editable, reader-facing source. FOLLOWUPS-II §2 settled the three surfaces the first cut
   left undecided, by measuring each rather than reasoning about it:
     · `papers/**` (html+md)   — IN. 32 DOI occurrences, ZERO problems. These are the published
       artifacts, so a wrong author list matters most here — the link still resolves and still lands on
       the paper being described, which is the defect a reader cannot detect. Gating a clean surface
       costs nothing today and is the whole point: it pins it against drift.
     · `docs/**.md`            — IN. 4 occurrences, zero problems. Authored specs no builder writes.
       `docs/*.html` stays OUT: those are served COPIES of root pages already gated at their source,
       so including them would double-report every finding.
     · `briefs/`               — OUT, and this is measured, not assumed. 49 occurrences, **17
       problems, all of them false** — a brief quotes a wrong attribution *in order to say it is
       wrong*. `CITATION-ATTRIBUTION-FOLLOWUPS` itself trips four times on the very defects it fixed.
       Gating briefs would make the gate loudest exactly where the repo is doing its job.
   Generated bundles remain excluded: their text is a copy of the DSP's, so including them reports every
   finding twice and names a file you must not edit. Node-lane only.

   ROOT `*.md` IN, decided 2026-11-11 (row 2026-11-11-the-citation-gate-skips-the-root-markdown-files).
   The three surfaces above were settled by measurement and the root Markdown files were never named.
   Silence about a surface reads as coverage. Measured at `6c5786da5` over all ten root `*.md` files:
   two carry a DOI at all, and the other eight are now pinned against the drift that kept seven DOIs in
   `DOCS-INDEX.md` until #4864 rewrote that file hours before this read.
     · `CHANGELOG.md` OUT, measured rather than assumed: 4 author problems, and each one sits in the
       release entry that RECORDS the fix of that same misattribution ("credited Straczkiewicz …
       actually Brond"). That is the `briefs/` mechanism exactly. The file is also the generated human
       view of the release ledger, so a red there asks a session to edit release history.
     · THE REPO'S OWN ZENODO DEPOSIT is excluded as a DOI, never as a surface. `README.md`'s badge
       names `10.5281/zenodo.22068939`, which is this software's deposit and not a paper, so the
       citation ledger carries no author for it and never should. The set is READ FROM `CITATION.cff`,
       the record CLAUDE.md §licensing makes authoritative, so a new version DOI is excluded only once
       the repo records it there. An unreadable `CITATION.cff` leaves the set EMPTY and the DOI reds —
       the gate states which of the two it read. */
function readCitations() {
  const lp = join(ROOT, 'audits', 'CITATION-VERIFICATION-2026-08-05.json');
  if (!existsSync(lp)) return null;
  let ledger;
  try {
    ledger = JSON.parse(readFileSync(lp, 'utf8'));
  } catch {
    return null;
  }
  if (!ledger || !ledger.dois) return null;
  const surfaces = [];
  const add = (rel) => {
    let text;
    try {
      text = readFileSync(join(ROOT, rel), 'utf8');
    } catch {
      return;
    }
    if (!/10\.\d{4,9}\//.test(text)) return;
    surfaces.push({ file: rel, text });
  };
  for (const f of readdirSync(ROOT).sort()) {
    if (!/ Reference\.html$/.test(f) && !/^[^/]+\.js$/.test(f)) continue;
    add(f);
  }
  /* Root Markdown, minus the one name the scope note measures out. The name is DECLARED so the gate can
     judge the exclusion itself: a name whose file is gone is a stale exemption, and one whose file no
     longer carries a DOI is a spent one. */
  const ROOT_MD_OUT = ['CHANGELOG.md'];
  const rootMdOut = ROOT_MD_OUT.map((f) => {
    let text = null;
    try {
      text = readFileSync(join(ROOT, f), 'utf8');
    } catch {
      text = null;
    }
    return { file: f, present: text !== null, dois: text === null ? 0 : (text.match(/10\.\d{4,9}\//g) || []).length };
  });
  for (const f of readdirSync(ROOT).sort()) {
    if (!/\.md$/.test(f) || ROOT_MD_OUT.includes(f)) continue;
    add(f);
  }
  /* The repo's own deposit DOIs, read from the authoritative record rather than spelled here. A read
     that fails says so through `selfSource: null`, and the gate reds rather than skipping a DOI. */
  let selfDois = [];
  let selfSource = null;
  try {
    const cff = readFileSync(join(ROOT, 'CITATION.cff'), 'utf8');
    selfSource = 'CITATION.cff';
    selfDois = [...new Set((cff.match(/10\.\d{4,9}\/[A-Za-z0-9._;:()/-]+/g) || []).map((d) => d.replace(/[.,;:]+$/, '')))];
  } catch {
    selfSource = null;
  }
  /* papers/** (html+md) and docs/**.md — see the scope note above. Walked, not globbed, so a paper in
     a subdirectory cannot silently fall outside the gate. */
  const walk = (rel, keep) => {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) return;
    for (const e of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel + '/' + e.name;
      if (e.isDirectory()) walk(r, keep);
      else if (keep.test(e.name)) add(r);
    }
  };
  walk('papers', /\.(html|md)$/);
  walk('docs', /\.md$/);
  return { ledger, surfaces, rootMdOut, selfDois, selfSource };
}

/* WHAT BIOME ACTUALLY LOOKED AT — because for months it silently looked at everything except the
   biggest file in the repo.

   `biome ci` skips any file over `files.maxSize` and reports the skip as a WARNING, which does not
   fail the job. `tests/dex-tests.js` passed 1 MiB long ago, so the lint+format gate had been green on
   34,653 lines it never opened — a green that meant "checked 0 files" while reading like "checked".
   Two PRs in one day stated "biome clean" about edits to that file on the strength of it.

   Raising the cap fixes it once. This makes it stay fixed: the runner reports every includable file's
   size next to the configured cap, so the day the file grows past the new limit the suite says so
   instead of going quiet again. Node-lane only (it stats the tree), like docsLedger. */
function readBiomeCoverage() {
  const cfgP = join(ROOT, 'biome.json');
  if (!existsSync(cfgP)) return null;
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(cfgP, 'utf8'));
  } catch {
    return { parseError: true };
  }
  const inc = (cfg.files && cfg.files.includes) || [];
  // Mirror biome's own selection closely enough to be honest: the positive globs are extensions, the
  // negative ones are prefixes/segments. Anything uncertain is INCLUDED, so this over-reports rather
  // than under-reports — the same fail-loud direction rebase-safe uses.
  const exts = inc.filter((g) => !g.startsWith('!')).map((g) => g.replace(/^\*\*\//, '').replace(/^\*/, ''));
  const negs = inc.filter((g) => g.startsWith('!')).map((g) => g.slice(1).replace(/\*\*/g, '').replace(/\/+$/, ''));
  const files = [];
  for (const rel of walkRepoPaths(ROOT)) {
    if (!exts.some((e) => rel.endsWith(e))) continue;
    if (negs.some((n) => n && (rel.startsWith(n.replace(/^\//, '')) || rel.includes(n.replace(/^\//, ''))))) continue;
    try {
      files.push({ path: rel, bytes: statSync(join(ROOT, rel)).size });
    } catch {
      /* vanished between walk and stat — not our business */
    }
  }
  /* A rule's configured level is either the bare string or `{ level, options }`. `recommended: true`
     sits beside the groups and is not a group, so a non-object member is skipped rather than read. */
  const flatten = (rules) => {
    const out = {};
    for (const [grp, members] of Object.entries(rules || {})) {
      if (!members || typeof members !== 'object') continue;
      for (const [name, val] of Object.entries(members)) {
        out[`${grp}/${name}`] = typeof val === 'string' ? val : val && typeof val === 'object' ? val.level || null : null;
      }
    }
    return out;
  };
  const overrides = (Array.isArray(cfg.overrides) ? cfg.overrides : []).map((o) => ({
    includes: Array.isArray(o.includes) ? o.includes.slice() : [],
    rules: flatten(o.linter && o.linter.rules)
  }));
  return {
    maxSize: (cfg.files && cfg.files.maxSize) || null,
    defaultMaxSize: 1048576,
    files,
    rules: flatten(cfg.linter && cfg.linter.rules),
    overrides
  };
}

function readDocsLedger() {
  const bdir = join(ROOT, 'briefs');
  if (!existsSync(bdir)) return null;
  const fsBriefNames = readdirSync(bdir)
    .filter((f) => f.endsWith('.md'))
    .sort();
  const briefs = {};
  for (const n of fsBriefNames) briefs[n] = readFileSync(join(bdir, n), 'utf8');
  const idxP = join(ROOT, 'DOCS-INDEX.md');
  const indexText = existsSync(idxP) ? readFileSync(idxP, 'utf8') : '';
  const rootBriefNames = readdirSync(ROOT)
    .filter((f) => /-BRIEF\.md$/.test(f))
    .sort();
  // fsPaths — the whole-tree link inventory recomputed from disk (F2); check4b resolves DOCS-INDEX +
  // root-doc links against it.
  const fsPaths = walkRepoPaths(ROOT);
  // fsPathsAll — the same walk with dot-entries admitted, for check8d's DIFFERENT question: a residue
  // source cell asks "does this repo path exist?", not "is this a link target?". `.claude/hooks/*` and
  // `.github/workflows/*` are tracked and are where the guards and CI gates live, so resolving them
  // against the LINK inventory made every guard uncitable (measured 2026-09-10).
  const fsPathsAll = walkRepoPathsAll(ROOT);
  // X3 (EFFICIENCY-AUDIT-FINDINGS-2026-07-12): the OTHER root docs, so check4b's markdown-link
  // resolution extends from DOCS-INDEX.md to the whole constitution set (a moved target the prose
  // missed is otherwise ungated).
  const rootDocs = {};
  for (const f of ['README.md', 'CLAUDE.md', 'ARCHITECTURE-PRINCIPLES.md', 'ORIENTATION.md', 'CONTRIBUTING.md', 'AUDIT-PROMPT.md']) {
    const p = join(ROOT, f);
    if (existsSync(p)) rootDocs[f] = readFileSync(p, 'utf8');
  }
  /* CROSSNIGHT-ENVELOPE-SPEC §7's adoption table drifted from the filesystem twice (it omitted CPAPDex,
     then listed no non-emitters at all, so it read as full adoption). Hand it to the gate so the table
     is checked against `ls *-cross.js` rather than maintained by hand. */
  const csP = join(ROOT, 'docs/CROSSNIGHT-ENVELOPE-SPEC.md');
  const crossSpec = existsSync(csP) ? readFileSync(csP, 'utf8') : '';
  const longP = join(ROOT, 'integrator-longitudinal.js');
  const longHeader = existsSync(longP) ? readFileSync(longP, 'utf8').slice(0, 1600) : '';
  /* The root's tracked file names — the population for the root-set check. null when git is
     unreadable, which the check SKIPs on rather than reading as a clean root. */
  const rootFiles = rootTrackedFiles(ROOT);
  return { briefs, indexText, rootBriefNames, fsBriefNames, fsPaths, fsPathsAll, rootDocs, rootFiles, crossSpec, longHeader };
}

// release-ledger gate (CONTROLLED-RELEASES-2026-07-05): controlled releases machine-checked. Node-lane
// only (the lane CI runs) — fs truth: read suite.manifest.json, RELEASE-MANIFEST.json, CHANGELOG.md and
// every real changes/*.md. No committed changes-list.txt mirror (CPAP-REAL-CORPUS-FOLLOWUPS-II §4): the
// browser lane can't list changes/, so it SKIPs this gate rather than carry a per-PR-regenerated snapshot.
function readReleaseLedger() {
  const manP = join(ROOT, 'suite.manifest.json'),
    relP = join(ROOT, 'RELEASE-MANIFEST.json');
  if (!existsSync(manP) || !existsSync(relP)) return null;
  const manifestText = readFileSync(manP, 'utf8');
  const releaseText = readFileSync(relP, 'utf8');
  const clP = join(ROOT, 'CHANGELOG.md');
  const changelogText = existsSync(clP) ? readFileSync(clP, 'utf8') : '';
  const cdir = join(ROOT, 'changes');
  const isChangeset = (f) => f.endsWith('.md') && f !== 'README.md' && !/^[._]/.test(f);
  const changeFiles = {};
  let fsChangeNames = [];
  if (existsSync(cdir)) {
    fsChangeNames = readdirSync(cdir).filter(isChangeset).sort();
    for (const n of fsChangeNames) changeFiles[n] = readFileSync(join(cdir, n), 'utf8');
  }
  // check-6 surfaces (CONTROLLED-RELEASES-FOLLOWUPS F2/F3/F4): raw text of every version-carrying surface;
  // the gate extracts + compares to canonical (single-sourced there so this lane and the browser lane can't drift).
  const surfaceTexts = {};
  for (const s of ['CITATION.cff', 'README.md', 'index.html', 'docs/about.json']) {
    const sp = join(ROOT, s);
    if (existsSync(sp)) surfaceTexts[s] = readFileSync(sp, 'utf8');
  }
  return { manifestText, releaseText, changelogText, changeFiles, fsChangeNames, surfaceTexts };
}

// discoverability-cohesion (REPO-DISCOVERABILITY-FOLLOWUPS §5.2) — suite.manifest.json roster ≡
// the generated docs/sitemap.xml. fs truth for both; the group asserts every deployed surface resolves.
/* PRE-PUSH PARITY (`preflight-parity` group) — the `npm run check` script and the CI drift-guard job
   must run the same guards. They drifted, and it cost five red CI round-trips: `check` ran
   `build.mjs --check` but neither `build-analysis --check` nor `build-docs --check`, so a DSP edit
   passed locally and failed in CI at ~12 s, repeatedly. Both texts are fed in so the gate can compare
   them rather than trusting a comment. */
function readPreflight() {
  const pkgP = join(ROOT, 'package.json'),
    ciP = join(ROOT, '.github', 'workflows', 'tests.yml'),
    rcP = join(ROOT, 'tools', 'run-check.mjs');
  if (!existsSync(pkgP) || !existsSync(ciP)) return null;
  /* `check` delegates to run-check.mjs, whose STEPS is the single source of order (the `&&` chain was
     removed so two ordered lists could not drift). The parity gate therefore needs that file too —
     it reads the real list, exactly as it reads the CI workflow rather than a copy of it. Absent is
     tolerated so the gate can say WHICH input is missing instead of silently comparing to ''. */
  return {
    pkgText: readFileSync(pkgP, 'utf8'),
    ciText: readFileSync(ciP, 'utf8'),
    runCheckText: existsSync(rcP) ? readFileSync(rcP, 'utf8') : null
  };
}

function readDiscoverability() {
  const manP = join(ROOT, 'suite.manifest.json'),
    smP = join(ROOT, 'docs', 'sitemap.xml'),
    /* The README node table is the one discoverability surface a person edits by hand, and the
       group's own header already names it. It stayed out of the env, so no leg could read it, and
       the manifest's `device` field drifted from it on two nodes
       (2026-11-08-the-suite-manifest-device-fields-omit-two-devices). */
    rmP = join(ROOT, 'README.md');
  if (!existsSync(manP) || !existsSync(smP) || !existsSync(rmP)) return null;
  /* about.json and llms.txt come from the same roster and carry the only URLs built from a per-node
     field, so they are the surfaces where a null guide can be published as `<site>/null`. Absent is
     tolerated: the group says WHICH surface it could not read rather than passing over nothing. */
  const abP = join(ROOT, 'docs', 'about.json'),
    llP = join(ROOT, 'docs', 'llms.txt'),
    /* The FRONT PAGE is the second hand-edited roster, and it stayed out of the env exactly as the
       README table did. Its nine `a.dev` cards answered to no gate, so MotionDex reached the served
       site with no card while every gate stayed green
       (2026-11-15-index-node-cards-unheld-against-the-node-roster). */
    ixP = join(ROOT, 'index.html');
  return {
    manifestText: readFileSync(manP, 'utf8'),
    sitemapText: readFileSync(smP, 'utf8'),
    readmeText: readFileSync(rmP, 'utf8'),
    frontPageText: existsSync(ixP) ? readFileSync(ixP, 'utf8') : null,
    generated: {
      'docs/about.json': existsSync(abP) ? readFileSync(abP, 'utf8') : null,
      'docs/llms.txt': existsSync(llP) ? readFileSync(llP, 'utf8') : null
    }
  };
}

function readDocs() {
  // text artifacts the cohesion-badge group diffs against the engine
  const wanted = [
    'dex-badges.css',
    'eegdex-workstation.css',
    'dex-ui.css',
    'dex-load.css',
    'dex-forms.css',
    'dex-around.css',
    'ecgdex-workstation.css',
    'glucodex-workstation.css',
    'pulsedex-workstation.css',
    'oxydex-workstation.css',
    'dex-ui-render.js',
    'ecgdex-night-render.js',
    'ppgdex-night-render.js',
    'ecgdex-hrv-render.js',
    'ecgdex-freq-render.js',
    'ecgdex-beats-render.js',
    'ecgdex-sleep-render.js',
    'ecgdex-numbers-render.js',
    'ecgdex-nights-render.js',
    'ecgdex-checks-render.js',
    'OxyDex Reference.html',
    'ECGDex Reference.html',
    'PpgDex Reference.html',
    'CPAPDex Reference.html',
    'PulseDex Reference.html',
    'HRVDex Reference.html',
    'GlucoDex Reference.html',
    'MotionDex Reference.html',
    'EEGDex Reference.html',
    'ORIENTATION.md',
    /* THE LICENCE TABLE OF THE EEG STAGE MODELS. `EEGDex.src.html` carries an attribution notice
       that two of the three data licences REQUIRE beside the fitted numbers the page inlines, and
       this file is the authority for every name in it. Reading both lets one group hold them
       against each other: a corpus named on the page and absent from the table is a notice this
       repository cannot support, and the page is the copy a reader keeps. */
    'THIRD-PARTY.md',
    /* TRIO-POWER-N15-FINDINGS §181 — the sigma-triple gate calls the planted σ and this paper's
       published tables "ONE ATOMIC UNIT … change both, or neither", but it only ever compared three
       CODE copies to a hardcoded literal. Reading the paper lets it compare against the artifact it
       claims atomicity with, which is the half that was aspirational. */
    'papers/sensor-trio-nights.html'
  ];
  const out = {};
  /* An unreadable artifact is recorded as `null`, never left out (CLAUDE.md §∅). Omitting the key
     shrinks the population each guide lane reads its own anti-vacuity leg against, so a lost guide
     used to make every leg below it read green over a smaller set. */
  for (const f of wanted) {
    const p = join(ROOT, f);
    out[f] = existsSync(p) ? readFileSync(p, 'utf8') : null;
  }
  /* 2026-11-15 — the EEGDex guide is AUTHORED at the repo root like its eight siblings, so it reads
     through the loop above. The generator's own output at `codegen/generated/eegdex-reference.html`
     stays as the scaffold it is: it carries a paste-the-design-system placeholder, no licence
     stylesheet and no intended-use block, so it can never serve. */
  return out;
}

/* ── 3 · run ─────────────────────────────────────────────────────────────── */
/* D1 · run the shard plan across N forked children and merge their verdicts.
   Correctness rides entirely on the partition proof: every declared group lands in exactly one shard,
   so concatenating the children's groups reconstructs the full run — same groups, same assertions,
   same verdicts (verify-shard-union.mjs --deep proves this empirically). A child that dies without
   parseable JSON is a HARD failure, never a silent gap: a lost shard would be a silently shrunken
   gate, which is the exact failure class G1 is about. */
async function runForked(jobs) {
  const self = fileURLToPath(import.meta.url);
  const passthru = process.argv.slice(2).filter((a) => !/^--?(jobs?|json|timings?|quiet|q|verbose|no-quiet)(=|$)/i.test(a));
  const t0 = Date.now();
  const say = AS_JSON ? (m) => console.error(m) : (m) => console.log(m); // --json: stdout carries ONE payload
  say(paint(`▸ --jobs=${jobs}`, C.cyan) + paint(`  forking ${jobs} shard(s) over the same partition CI uses…`, C.dim));

  const child = (i) => captureChild([self, `--shard=${i}/${jobs}`, '--json', ...passthru]).then((r) => ({ i, ...r }));

  const results = await Promise.all(Array.from({ length: jobs }, (_, k) => child(k + 1)));
  const groups = [];
  const shards = []; // §3d: each shard's OWN object (or null when it died) — the union aggregates these
  let dead = null;
  for (const r of results) {
    let j = null;
    try {
      j = JSON.parse(r.out);
    } catch (_) {
      /* fall through to the hard failure below */
    }
    if (!j || !Array.isArray(j.groups)) {
      shards.push({ i: r.i, code: r.code, verdict: null });
      dead = dead || r;
      continue;
    }
    shards.push({ i: r.i, code: r.code, verdict: j.verdict || null });
    groups.push(...j.groups);
  }
  const verdict = unionVerdict(shards, jobs, { groupFilter: GROUP_FILTER || null });
  if (dead) {
    /* UNCHANGED failure path — exit 2, never a pass over the shards that finished. The union object
       says the same thing in the contract's shape: the dead shard is an undeclared NOT_RUN child and
       the union is UNKNOWN (§3d, §4c made structural). */
    console.error(paint(`\n✗ shard ${dead.i}/${jobs} produced no parseable result (exit ${dead.code}) — refusing to report a partial gate as a pass.`, C.red));
    console.error((dead.err || dead.out || '').split('\n').slice(0, 15).join('\n'));
    console.error(paint(`  tepna.verdict/1: ${verdict.status} — ${verdict.reason}`, C.yellow));
    if (AS_JSON) console.log(JSON.stringify({ verdict }));
    process.exit(2);
  }
  groups.sort((a, b) => a.index - b.index); // declaration order, so the report reads like a serial run
  say(paint(`  ${groups.length} groups in ${((Date.now() - t0) / 1000).toFixed(1)} s\n`, C.dim));
  return { groups, verdict };
}

/* LAZY (2026-11-22) — this block used to run inside main() for EVERY suite invocation, including
   a one-group mutation run that never asks for it. Measured on rig-x870 with `--group-index=0`:
   the `pulse` boot plus its one job cost 108.7 MB of the run's 258.5 MB peak and 4.98 s of its
   7.0 s wall clock. The six-kind loop that follows costs 12 MB and 0.05 s, so the job is the cost,
   exactly as the comment below says. Two groups read it (`--group=cohort`), so a worker that runs
   anything else now pays nothing. Memoised on the function object rather than a module-level let,
   because a `let` below a caller sits in its temporal dead zone.
   Measured over the pool as a matched pair, in one worktree with this file swapped between the two
   legs: eight concurrent `--group=oxydex-dsp` workers peak at 6.30 GiB in one cgroup before this
   change and 5.87 GiB after it. That is under eight times the per-worker saving, because the
   workers desynchronise and a peak reads one instant. */
function buildCohortWorker() {
  if (buildCohortWorker._done) return buildCohortWorker._v;
  buildCohortWorker._done = true;
  buildCohortWorker._v = null;
  /* ── THE COHORT WORKER, IN A RECONSTRUCTED REALM (DEEP-AUDIT-V-FOLLOWUPS Tier-4) ─────────────
     `cohort-worker.js` is 644 lines with zero test-group mentions, and Tier-4's own re-measurement
     found it the ONE row a grep count would have wrongly cleared: the single hit in tests/ is prose
     in a comment calling it a documented gap. So it is executed here rather than mentioned.
     The `pulse` KIND is the lean one — synth-gen + cohort-gen + kernel + clock + pulsedex-dsp — which
     is enough to prove the realm boots, the DSPs co-load without colliding, and a job returns a real
     envelope. ~4 s for one seed.
     ⚠️ `importScripts` must CLASSICIFY. The browser hands the worker classic scripts; in Node a
     dual-mode ESM source throws under plain eval, `loadScript` falls through to its served-only
     XHR path, and the boot fails with "XMLHttpRequest is not defined" — which is a fact about the
     harness, not the worker. Measured while writing this. */
  try {
    /* The four dynamic imports this block used are now the module's own top-level bindings,
       because a getter cannot await. Same objects, no second copy of build-core. */
    const _rf = readFileSync;
    const _join = join;
    const _vm = vm;
    const _DexBuild = DexBuild;
    const _root = new URL('..', import.meta.url).pathname;
    const boot = (kind) => {
      const posted = [];
      const ctx = _vm.createContext({});
      ctx.globalThis = ctx;
      ctx.self = ctx;
      ctx.postMessage = (m) => posted.push(m);
      ctx.performance = { now: () => Date.now() };
      ctx.console = { log() {}, warn() {}, error() {} };
      ctx.setTimeout = setTimeout;
      ctx.clearTimeout = clearTimeout;
      ctx.importScripts = (...urls) => {
        for (const u of urls) _vm.runInContext(_DexBuild.classicify(_rf(_join(_root, u), 'utf8')), ctx, { filename: u });
      };
      _vm.runInContext(_rf(_join(_root, 'cohort-worker.js'), 'utf8'), ctx, { filename: 'cohort-worker.js' });
      ctx.onmessage({ data: { type: 'init', kind } });
      return { posted, ctx };
    };
    const w = boot('pulse');
    const ready = w.posted[0];
    let done = null;
    if (ready && !ready.err) {
      w.ctx.onmessage({ data: { type: 'job', seed: 1, reqId: 7 } });
      done = w.posted[1];
    }
    /* An UNKNOWN kind exercises the failure path, so the assertions can show the ready/err contract
       discriminates rather than merely reporting success on the happy path. */
    const bad = boot('no-such-kind');
    /* ── EVERY KIND, NOT ONE (#3462) ────────────────────────────────────────────────────────────
       The group above proved the realm mechanism works by booting the LEAN kind. `pulse` loads no
       profile module and never names `escapeHTML`, so when `SCRIPTS.oxy` was missing
       `dex-escape.js` the oxy realm died at `importScripts` — before any job — and this suite was
       green. The failure reached main and presented as a 5-minute timeout, not a throw, because the
       caller just waits for a worker that never answers.
       The kind list is read from the booted realm's OWN `SCRIPTS` table, never hand-listed: a kind
       added to the worker is covered the day it is added. All six boot in ~34 ms together. */
    const kinds = Object.keys((w.ctx && w.ctx.SCRIPTS) || {});
    const kindReady = {};
    for (const k of kinds) {
      try {
        kindReady[k] = boot(k).posted[0];
      } catch (e) {
        /* A throw out of boot() is NOT the contract's `err` field — record it as its own shape so
           "the realm refused" and "the harness broke" cannot reach the assertion looking alike. */
        kindReady[k] = { type: 'threw', err: String((e && e.message) || e) };
      }
    }
    /* …and the STATIC half, which holds even if a call stops being reached at boot: a realm whose
       files call `escapeHTML` must also load the file that defines it. This is the #3462 defect
       stated as an invariant over the table rather than as one night's symptom. */
    const escapeClosure = kinds.map((k) => {
      const files = (w.ctx.SCRIPTS[k] || []).slice();
      const callers = files.filter((f) => {
        if (f === 'dex-escape.js') return false;
        try {
          return /\bescapeHTML\s*\(/.test(_rf(_join(_root, f), 'utf8'));
        } catch {
          return false;
        }
      });
      return { kind: k, callers, definerLoaded: files.indexOf('dex-escape.js') >= 0 };
    });
    const oxyBoot = kinds.indexOf('oxy') >= 0 ? boot('oxy') : null;
    buildCohortWorker._v = {
      ready,
      done,
      badReady: bad.posted[0],
      kinds,
      kindReady,
      escapeClosure,
      oxyEscapeHTML: oxyBoot ? typeof oxyBoot.ctx.escapeHTML : 'no-oxy-kind',
      /* The window-local hypo detector, reached as the realm's own binding rather than re-typed into
         the suite: the lean `pulse` boot evaluates the whole file, so every top-level function of
         `cohort-worker.js` is a property of its context. A missing binding arrives as `null` and the
         group FAILS on it instead of skipping. */
      winHypoFromCSV: typeof w.ctx.winHypoFromCSV === 'function' ? w.ctx.winHypoFromCSV : null,
      /* The oxy realm's own stamp builder and its whole per-night path, so a leg can drive a night
         whose clock OxyDex refuses through the real parser and read what the score publishes. */
      desatStamps: typeof w.ctx.desatStamps === 'function' ? w.ctx.desatStamps : null,
      // COH-L1 — the pulse kind's own night path, over the PulseDex its realm loads.
      runPulse: typeof w.ctx.runPulse === 'function' ? w.ctx.runPulse : null,
      runOxy: oxyBoot && typeof oxyBoot.ctx.runOxy === 'function' ? oxyBoot.ctx.runOxy : null,
      /* The file's own TEXT, read here and not through readSources(): `cohort-worker.js` is
         deliberately absent from that list (INVISIBLE_SET / INVENTORY_ABSENT in the suite), and
         adding it there would move the worker-boundary gate's denominators. This realm already
         reads the file to boot it. */
      src: _rf(_join(_root, 'cohort-worker.js'), 'utf8')
    };
  } catch (e) {
    console.error(paint('  ! cohort-worker realm failed to build: ' + e.message, C.yellow));
  }
  return buildCohortWorker._v;
}

async function main() {
  let ctx;
  try {
    ctx = makeSandbox();
    [
      'kernel-constants.js',
      'clock.js',
      'sq-table.js',
      'clock-seam.js',
      'radio-clock.js',
      'metric-registry.js',
      'dex-escape.js', // RENDER-HARNESS (§RN): escapeHTML — a top-level dep of the *-render.js review builders
      'dex-profile.js',
      'oxydex-registry.js',
      'ecgdex-registry.js',
      'ppgdex-registry.js',
      'cpapdex-registry.js',
      'pulsedex-registry.js',
      'hrvdex-registry.js',
      'glucodex-registry.js',
      'codegen/generated/eegdex-registry.js',
      'crossnight-envelope.js',
      'ecgdex-cross.js',
      'oxydex-cross.js',
      'pulsedex-cross.js',
      'ppgdex-cross.js',
      'hrvdex-cross.js',
      'glucodex-cross.js',
      'motiondex-cross.js',
      'ecgdex-dsp.js',
      'ppgdex-dsp.js',
      'integrator-dsp.js',
      'integrator-tch.js',
      'pat-align.js',
      'signal-spec.js',
      'signal-frame.js',
      'measurement-block.js',
      'verdict.js',
      'night-seal.js',
      'export-schema.js',
      'dex-export.js',
      'signal-adapters.js',
      'adapters/polar-rr.js',
      'adapters/coospo-rr.js',
      'adapters/wahoo-rr.js',
      'adapters/oxydex-spo2.js',
      'adapters/welltory-summary.js',
      'adapters/libre-cgm.js',
      'adapters/polar-sense-ppg.js',
      // ENGINE-VERIFICATION-FINDINGS §1.4 — the O2Ring finger pleth's own adapter (breaks the
      // oxydex-spo2 0.95 / polar-sense-ppg 0.85 tie that routed it 'ambiguous' and unanalyzed).
      'adapters/o2ring-ppg.js',
      'adapters/o2ring-ppg2w.js',
      'adapters/polar-h10-ecg.js',
      'adapters/resmed-edf.js',
      'adapters/polar-acc.js',
      // WITHINGS-ADAPTERS (2026-11-29): the shared block grammar, then the four adapters over it.
      'withings-blocks.js',
      'adapters/withings-bed-sleep.js',
      'adapters/withings-bed-hr.js',
      'adapters/withings-watch-sleep.js',
      'adapters/withings-watch-spo2.js',
      'quantity.js',
      'dex-ingest.js',
      'provenance-banner.js',
      'event-coupling.js'
    ].forEach((f) => loadInto(ctx, f));
    // §3 NAMESPACED CO-LOAD (SIGNAL-ADAPTER-FOLLOWUPS): the migrated DSPs now ship a
    // namespaced build, so — exactly like the Data Unifier / OverDex / Dex-Test-Suite host
    // pages — set the flag and co-load all three in this ONE vm realm. They hang their public
    // surface off PulseDex/OxyDex/HRVDex and (flag set) leak NO bare names, so they don't
    // collide with integrator-dsp.js's bare parseTimestamp/mean (loaded above). This is what
    // lets the Phase-9 compute() FUNCTIONAL floor run in Node CI, not just the browser rig (-II §3).
    ctx.__DEX_NAMESPACED__ = true;
    [
      'oxydex-util.js',
      'pulsedex-dsp.js',
      'oxydex-dsp.js',
      'oxydex-accuracy.js',
      'hrvdex-dsp.js',
      'glucodex-dsp.js',
      'pat-gate.js',
      'consensus-dissent.js',
      'signal-orchestrate.js',
      'dex-coload.js'
    ].forEach((f) => loadInto(ctx, f));
  } catch (e) {
    console.error(paint('SETUP ERROR: ' + e.message, C.red));
    process.exit(2);
  }

  // Optional/leaf modules — gated by the shared suite but not required for setup.
  // Loaded in their OWN guard so a load failure becomes a RED test (missing in
  // env → the self-test group fails), never a dead runner. Morph loads BEFORE the
  // tests run so ECGDSP/PPGDSP `analyze` exercise it morph-active, matching the
  // browser suite (both DSP modules call global.ECGMorph/PPGMorph inside try/catch).
  [
    'ecgdex-morph.js',
    'ecgdex-busit.js',
    'ecgdex-klopytat.js',
    'ppgdex-morph.js',
    'cpapdex-edf.js',
    'cpapdex-dsp.js',
    'cpapdex-fusion.js',
    'cpapdex-cross.js',
    'cpapdex-coimport.js',
    // MotionDex DSP (MOTIONDEX-BUILD-2026-07-17) — a clean IIFE that leaks no bare names + delegates
    // DexClock (loaded above); sets env.MotionDex/MOTIONDSP for its equiv leg (env.equiv.motiondex).
    'motiondex-dsp.js',
    // MOTIONDEX badge fail-open gate (DEEP-AUDIT-II §7.8) needs the real resolver in BOTH lanes.
    'motiondex-registry.js',
    /* EEGDex's staging engine. Residue 2026-11-08-the-eegdex-selftest-is-wired-to-no-gate: its text
       was in this lane's readSources list and NOTHING EXECUTED IT, so a throw in `analyze` left every
       lane green and only `tools/eegdex-selftest.mjs`, which no gate runs, could see it. A source scan
       reads what a file SAYS; an executed module answers what it DOES. Sets env.EEGDSP, which the
       eegdex groups assert on directly. */
    'eegdex-dsp.js',
    /* EEGDex's stage-formula feature block. Executed, not only scanned: the parity group holds all 35
       of its columns against the committed vector, and a module that only had its text read would
       leave that group skipping and report the skip as a pass. Sets env.EEGFEAT. */
    'eegdex-stage-features.js',
    /* The generic parts of a stage-formula model, listed HERE, before the EEG evaluator below, which
       delegates its `prepare`, `pfeat55` and `softmax` to it. The evaluator resolves
       `DexStageFormula` at call time and refuses by name without it, so this order is for the
       reader rather than for the loader. Executed, not only scanned: the net's parity group runs
       `prepare` through it. It needs nothing loaded first — it
       attaches only `DexStageFormula`. Sets env.DexStageFormula. */
    'stage-formula.js',
    /* EEGDex's stage-formula evaluator. Executed for the same reason: the parity group runs the
       shipped model over the committed night and holds all 4 posterior columns of all 60 epochs,
       and a module whose text was only read would leave that group skipping. Sets env.EEGSTAGE. */
    'eegdex-stage-model.js',
    /* EEGDex's stage NET. Executed, and it must come AFTER the formula's evaluator in this list:
       it resolves `EEGSTAGE` for the prepared inputs and for the refusal rule, and a realm that
       holds one without the other refuses by name. Sets env.EEGNET. */
    'eegdex-stage-net.js',
    /* ECGDex's stage-formula feature blocks. Executed, not only scanned: the parity group holds all
       357 of its columns against the committed vector, and a module that only had its text read would
       leave that group skipping and report the skip as a pass. It needs nothing loaded first — it
       attaches only `ECGFEAT`. Sets env.ECGFEAT. */
    'ecgdex-stage-features.js',
    /* The shared raw device frame reader. It must be EXECUTED, not only read: `ingestMuseRaw`
       resolves `global.MuseFrame` at call time and refuses by name without it, so a lane that only
       scanned the text would skip every muse group and report that as a pass. */
    'muse-frame.js',
    /* The browser EDF+D writer. Executed, not only scanned: `edf · writer · round-trip` builds a
       file with it and reads it back through `CpapEdf.readEDF`. Sets env.DexEdf. */
    'edf-writer.js',
    'synth-gen.js',
    'cohort-gen.js',
    'cohort-full.js',
    // glucodex-dsp.js is loaded in the __DEX_NAMESPACED__ co-load block above; re-listing it here
    // re-runs its classicified `export const GLUDSP` as a top-level `const` in the SAME realm → an
    // "Identifier 'GLUDSP' already declared" throw (caught, but a noisy false alarm that would recur
    // for every DSP as the ESM fan-out proceeds). Load-once — the namespaced block already sets env.GLUDSP.
    'dex-patient-gen.js',
    'integrator-longitudinal.js',
    // TEST-COVERAGE-ANALYSIS 2026-07-15 — the analysis-page statistics kernels, single-sourced so the
    // 'Analysis-page statistics kernels — known-answer' group (dex-tests.js) can execute the paper-figure
    // math. Load failure → env.AnalysisStats undefined → that group's availability assert reds.
    'analysis-stats.js',
    // TEST-COVERAGE-FOLLOWUPS §1 — the per-node PROFILE engines (cited VO₂/HRV/apnea/eAG physiology).
    // They attach window.ECGProfile / GLUProfile / PPGProfile; load failure → those env keys undefined →
    // the 'Per-node profile personalization — known-answer' availability assert reds. DexProfile + all
    // node DSPs (incl. glucodex-dsp above) are already in the realm, so personalize() resolves.
    'ecgdex-profile.js',
    'glucodex-profile.js',
    'ppgdex-profile.js',
    // TEST-COVERAGE-FOLLOWUPS §2 — the NSRR PSG ingest adapter (channel matching · 1 Hz resample ·
    // Clock-Contract EDF→OxyDex rows · severity bands). Attaches window.NSRR; the XML annotation
    // parser (parseNsrrXml) needs DOMParser and is exercised in the browser lane only.
    'nsrr-adapter.js',
    // TEST-COVERAGE-FOLLOWUPS §5 — OverDex's recursive folder walker (junk-filter + relPath tagging).
    // DOM-free, attaches globalThis.OverDexWalk; the sync fromInput/relOf surface is pinned headlessly.
    'overdex-walk.js',
    // TEST-COVERAGE-FOLLOWUPS-II §3 (Route A) — the cohort-regression analysis page now exposes its pure
    // OLS kernel as window.CohortRegression.olsR2 (+ a DOM guard so it loads headless). Tests the SHIPPED
    // function, not a copy. Load failure → env.CohortRegression undefined → the known-answer assert reds.
    'cohort-regression.js',
    // TEST-COVERAGE-FOLLOWUPS-II §3 (Route A) — qrs-equiv exposes window.QrsEquiv (pearson · Bland-Altman ·
    // sd · mean) + DOM guards so it loads headless. It is INLINED by build-analysis, so the .html was
    // re-bundled (build-analysis --check is the staleness net). Load failure → env.QrsEquiv undefined → red.
    'qrs-equiv-analysis.js',
    /* MOTIONDEX-RESPIRATORY-RATE-FOLLOWUPS §2/§3/§4 — the ACC↔flow clock-recovery + resampling layer
       (`window.RespAccAnalysis`). It was in NEITHER lane: `nativeHz`, `toGrid` and the channel
       constructors each carry a separately-documented SILENT failure, all three fixed and none of them
       gated — so every one of those fixes rested on a comment. DOM-free and side-effect-free at load.
       Load failure → env.RespAccAnalysis undefined → that group's availability assert reds rather than
       the group quietly vanishing. */
    'resp-acc-analysis.js',
    // TEST-COVERAGE-FOLLOWUPS-II §1b — HRVDex's personalization already leaks its pure cited kernels as
    // bare globals (Object.assign(window,{…})) and loads headless, so NO source edit / NO re-bundle is
    // owed (the brief's "no seam" premise was wrong). Load it last so env can grab calcVo2Cat/getAgeBand.
    'hrvdex-profile.js',
    // §1b OxyDex sibling — ALSO test-only (no re-bundle): oxydex-profile.js's up* functions are top-level
    // globals and it loads headless once oxydex-util.js (sv/gv, DOM-guarded) is present, which it is (above).
    // Its initProfile() DOM init no-ops headless (sv guards on getElementById). env grabs upKarvonenZone/upBMILabel.
    'oxydex-profile.js',
    /* WEARABLE-HOST-AXIS-FOLLOWUPS §F5 — trio-batch's clock LINES. `printDriftFit`/`printClockFit` had
       zero coverage because nothing in trio-batch.mjs is callable (its night loop runs at import), so
       the one place a ppm becomes a sentence was the one place no assertion could reach. The formatters
       are pure and live here now; load failure → env.DriftReport undefined → that group's assert reds. */
    'tools/drift-report.js',
    'tools/tch-corpus.js',
    /* CGA-1A · `buildReference` is the one place a firmware reference refuses, and nothing could
       reach it: the file was in `env.sources` as TEXT alone, so a refusal reason was readable and
       never callable. The module is DOM-free and side-effect-free at load (it attaches
       `TrioReference` on `globalThis`). Load failure → env.TrioReference undefined → that group's
       reachability assert reds rather than the group quietly vanishing. */
    'trio-reference.js'
  ].forEach((f) => {
    try {
      loadInto(ctx, f);
    } catch (e) {
      console.error(paint('  ! optional module failed to load: ' + f + ' — ' + e.message, C.yellow));
    }
  });

  // RENDER-HARNESS (DEEP-SCOUT-HOLLOW-GATES-FOLLOWUPS §RN) — the *-render.js DISPLAY layer was previously
  // loaded ONLY as raw text (env.sources) and NEVER executed, so no test could pin a surfaced render value
  // (a ~325× mmol glucose error, a green-painted hypoxic SpO₂, "well controlled" on a severe AHI all shipped
  // green). Execute them here so their globals become assertable. They must load in an ISOLATED scope: their
  // top-level `const {fmtDate,fmtClock,…} = window.OxyDex._bare` destructures would otherwise collide with the
  // same bare names already in the shared realm (classicify leaks top-level decls). Wrapping each in an IIFE
  // scopes those decls while the `window.X`/`global.X` attaches (GluDisp · OxyDex.reviewView · CpapRender ·
  // PulseDex.reviewView) still escape to the sandbox. Deps (their DSP · dex-escape) are already loaded above.
  /* motiondex-render.js JOINED THE LIST on 2026-11-08 (residue
     2026-11-08-motiondex-render-is-executed-by-no-gate). Its text was in both lanes' SOURCE_FILES and
     its name was in this group's own label, and no lane EXECUTED it: a throw planted at the top of
     renderSummary left 104 render groups and the full lane green. A source-text scan reads what a file
     SAYS; only an executed module answers what it DOES. It is a clean `(function(global){…})(window)`
     IIFE over MotionRegistry, and `document.getElementById` returns null here, so every fill() no-ops
     and the module paints nothing — the harness can call renderSummary for its THROW, and the pure
     builders it exports for their VALUES. */
  [
    'glucodex-render.js',
    'oxydex-render.js',
    'cpapdex-render.js',
    'hrvdex-render.js',
    'pulsedex-render.js',
    'pulsedex-overview.js',
    /* The shared page parts (2026-12-29). `ecgdex-render.js` takes its number cards and charts from
       `window.DexParts`, so this file runs before it. */
    'dex-parts-render.js',
    'dex-timeline-render.js',
    'dex-doctor-render.js',
    'dex-forms-render.js',
    'dex-around-render.js',
    'ecgdex-render.js',
    'ppgdex-render.js',
    'motiondex-render.js',
    /* eegdex-render.js joins at birth rather than after a residue row: motiondex-render.js spent its
       first months in both lanes' SOURCE_FILES with no lane EXECUTING it, and a throw planted at the
       top of renderSummary left 104 render groups green. */
    'eegdex-render.js',
    /* integrator-render.js was the LAST *-render.js in neither execution lane (2026-11-10). Its text
       sits in readSources() above, so a source scan read it and no lane ran it - the hole this list's
       header records for motiondex-render.js and eegdex-render.js, one file later. The absent-event
       tick geometry is pinned through the function it now exports. */
    'integrator-render.js',
    'integrator-report.js',
    'oxydex-fusion.js',
    /* The compute part of the ECG fusion of GlucoDex. Executed, not only read: the JSON export holds its
       results. Its import of GLUDSP becomes a top-level `const`, which the shared realm holds already, so
       it needs the function scope of this list. Sets env.GLUFUSION. */
    'glucodex-fusion.js'
  ].forEach((f) => {
    try {
      const p = join(ROOT, f);
      if (!existsSync(p)) return;
      const code = DexBuild.classicify(readFileSync(p, 'utf8'));
      vm.runInContext('(function(){\n' + code + '\n})();', ctx, { filename: f });
    } catch (e) {
      console.error(paint('  ! render module failed to load: ' + f + ' — ' + e.message, C.yellow));
    }
  });

  /* PAT-UNDER-PERBLOCK-ALIGNMENT §4 — the strict-matchRate statistics. NODE-ONLY (an .mjs
     orchestrator, not a bundled module), so the browser lane skips the group. The tool guards its
     CLI behind an entry-point check precisely so this import stays INERT — importing a tool that
     executes at module scope would start a full corpus run inside the test process. */
  /* REM-STAGING-FOLLOWUPS §2b — the expert-label join/scoring. NODE-ONLY (.mjs tool). Import is inert:
     the tool guards its CLI behind an entry-point check, so this does not start a scoring run. */
  /* Mutation TRIAGE — the pure attribution/grouping half. NODE-ONLY (.mjs tool); the import is inert
     because the tool guards its CLI behind an entry-point check. */
  let MutTriage = null;
  try {
    MutTriage = await import(new URL('../tools/mutate-triage.mjs', import.meta.url).href);
  } catch (e) {
    console.error(paint('  ! mutate-triage failed to load: ' + e.message, C.yellow));
  }

  /* RESIDUE ROW SHAPE — check8b's parser lives in `tools/residue-ids.mjs` (`rowShape`, 2026-11-30), so
     the Docs-ledger group and the residue-ids gate read one definition. The import is inert: the tool
     guards its CLI behind an entry-point check. */
  let ResidueIds = null;
  try {
    ResidueIds = await import(new URL('../tools/residue-ids.mjs', import.meta.url).href);
  } catch (e) {
    console.error(paint('  ! residue-ids failed to load: ' + e.message, C.yellow));
  }

  /* THE ECG STAGE NETWORK IN THE SHARED REALM (unit KL-4c-2). `ECGDSP.analyze` reads it through a
     global at call time. Without it every long recording of the suite would hold no stage, and the
     groups that read stages would test the absence path only. The browser lane installs the same. */
  try {
    const _S = await import(new URL('../ecgdex-stager.js', import.meta.url).href);
    ctx.ECGDexStager = { stageNight: _S.makeStageNight(JSON.parse(readFileSync(join(ROOT, 'ecg-klimbat-feature-net-v0.4.0-f16.json'), 'utf8'))) };
  } catch (e) {
    console.error(paint('  ! the ECG stage network failed to load: ' + e.message, C.yellow));
  }

  let NsrrStage = null;
  try {
    NsrrStage = await import(new URL('../tools/nsrr-stage-validate.mjs', import.meta.url).href);
  } catch (e) {
    console.error(paint('  ! nsrr-stage-validate failed to load: ' + e.message, C.yellow));
  }

  let PatHostOffset = null;
  let PatStrict = null;

  let StageLab = null;
  try {
    StageLab = {
      core: await import(new URL('../tools/stage-lab-core.mjs', import.meta.url).href),
      cli: await import(new URL('../tools/stage-lab.mjs', import.meta.url).href)
    };
  } catch (e) {
    console.error(paint('  ! stage-lab failed to load: ' + e.message, C.yellow));
  }

  let PatFiducial = null;
  try {
    PatFiducial = await import(new URL('../tools/pat-fiducial.mjs', import.meta.url).href);
  } catch (e) {
    console.error(paint('  ! pat-fiducial failed to load: ' + e.message, C.yellow));
  }
  try {
    PatStrict = await import(new URL('../tools/pat-matchrate-strict.mjs', import.meta.url).href);
  } catch (e) {
    console.error(paint('  ! pat-matchrate-strict failed to load: ' + e.message, C.yellow));
  }
  /* The parsers of two tools that build a flag name from the token. The usage-line group runs them, because a
     scan of the text cannot decide such a read. The import is inert: each tool runs under `isCliEntry` only. */
  const flagParsers = {};
  for (const name of ['oxydex-psga-control', 'oxydex-solo-nights-read']) {
    try {
      flagParsers[`tools/${name}.mjs`] = (await import(new URL(`../tools/${name}.mjs`, import.meta.url).href)).parseArgs;
    } catch (e) {
      console.error(paint(`  ! ${name} failed to load: ` + e.message, C.yellow));
    }
  }
  try {
    PatHostOffset = await import(new URL('../tools/pat-host-offset.mjs', import.meta.url).href);
  } catch (e) {
    console.error(paint('  ! pat-host-offset failed to load: ' + e.message, C.yellow));
  }

  /* The secret gate's pure halves — the scanner argv builder and the verdict. The import is inert:
     the CLI tail is behind isCliEntry, so nothing here reads a commit or spawns a scanner. */
  let SecretScan = null;
  try {
    SecretScan = await import(new URL('../tools/secret-scan.mjs', import.meta.url).href);
  } catch (e) {
    console.error(paint('  ! secret-scan failed to load: ' + e.message, C.yellow));
  }

  /* §∅ cross-language constant parity reads SOURCE TEXT on both sides — the Python file cannot be
     imported here, and the JS constants are module-private. `nightqc.py` is optional: absent, the
     gate still pins the JS half and asserts the Python side carries NONE of the names, so a partial
     landing cannot slip through as a skip. */
  const _readOpt = (rel) => {
    try {
      return readFileSync(join(ROOT, rel), 'utf8');
    } catch {
      return null;
    }
  };
  const env = {
    ppgdexDspSource: _readOpt('ppgdex-dsp.js'),
    /* .gitignore text and the trio folds that git tracks, for the `gitignore · disclosure-claims` gate. */
    gitignoreSource: _readOpt('.gitignore'),
    trioTracked: () => {
      const all = readTrackedFiles();
      return all && all.filter((p) => p.startsWith(TRIO_REL + '/'));
    },
    nodeFs: _nodeFs,
    nodeOs: _nodeOs,
    nodePath: _nodePath.default || _nodePath,
    wtDone: _wtDone,
    nodeSpawnSync: spawnSync,
    /* THE BUILT-IN NETWORK's file (KLIMBAT-STAGERS, unit KL-1), WITHOUT its weights: the wiring
       group reads what the file SAYS about itself (source, licence, fit corpora), and the numbers
       are held by `tests/oxydex-stager-tests.mjs` against the release's own posteriors. */
    oxyNetModel: (() => {
      try {
        const j = JSON.parse(_readOpt('oxy-klimbat-feature-net-v0.4.0-f16.json'));
        return { ...j, members: (j.members || []).map((mm) => ({ file: mm.file, sha256: mm.sha256 })) };
      } catch {
        return null;
      }
    })(),
    /* ECGDex's built-in network file (KLIMBAT-STAGERS, unit KL-2), WITHOUT its weights, for the
       same reason: the wiring group reads what the file says about itself, and
       `tests/ecgdex-stager-tests.mjs` holds the numbers against the release's own posteriors. */
    ecgNetModel: (() => {
      try {
        const j = JSON.parse(_readOpt('ecg-klimbat-feature-net-v0.4.0-f16.json'));
        return { ...j, members: (j.members || []).map((mm) => ({ file: mm.file, sha256: mm.sha256 })) };
      } catch {
        return null;
      }
    })(),
    /* THE NET'S MODEL FILE, the third shipped artefact of this node and the second KIND. It is a
       separate handle for the same reason as the two formula files: the groups hold the two kinds
       against each other over the same prepared input. Each lane computes its own digest, as
       above, and the committed vector carries the pin both lanes are held against. */
    stageNetDigest: (() => {
      try {
        return _nodeCrypto
          .createHash('sha256')
          .update(_nodeFs.readFileSync(join(ROOT, 'eeg-stage-net-p88-2026-11-28.json')))
          .digest('hex')
          .slice(0, 16);
      } catch {
        return null;
      }
    })(),
    stageNet: (() => {
      try {
        return JSON.parse(_readOpt('eeg-stage-net-p88-2026-11-28.json'));
      } catch {
        return null;
      }
    })(),
    repoRoot: ROOT, // the checkout this runner stands in — lets a group re-derive a tool's answer from the files on disk
    /* §timingSource vocabulary gate — the EMITTERS' source, scanned for `timingSource` string
       literals so a value added without a vocabulary entry reds. Source text rather than imports
       because the literals live inside functions the suite never calls on every path. */
    ecgdexDspSource: _readOpt('ecgdex-dsp.js'),
    /* TASK 32 — the GlucoDex profile's two render surfaces (the hero disclosure and the app's
       provenance/QTc/TBR rows) sit behind a DOM this harness cannot drive, so the group reads the
       shipped text. Same trade as `ecgdexDspSource`, and said out loud in the group. */
    glucodexProfileSource: _readOpt('glucodex-profile.js'),
    glucodexAppSource: _readOpt('glucodex-app.js'),
    oxydexDspSource: _readOpt('oxydex-dsp.js'),
    nightqcSource: _readOpt('capture-host/nightqc.py'),
    /* The pull script's header is a CLAIM about the box, so a group reads it like one. Row
       2026-11-01-the-pull-script-header-denies-the-box-archive-push: the header denied a push the
       box has made nightly since. The live config is not tracked, so the leg pins the retraction
       and the citation, never a config value. */
    archivePullScript: _readOpt('capture-host/deploy/archive-pull.sh'),
    PatStrict: PatStrict,
    flagParsers: flagParsers,
    PatFiducial: PatFiducial,
    StageLab: StageLab,
    get CohortWorker() {
      return buildCohortWorker(); // LAZY: see buildCohortWorker
    },
    NsrrStage: NsrrStage,
    MutTriage: MutTriage,
    ResidueIds: ResidueIds,
    PatHostOffset: PatHostOffset,
    SecretScan: SecretScan,
    DexKernel: ctx.DexKernel,
    MetricRegistry: ctx.MetricRegistry,
    DexProfile: ctx.DexProfile,
    ECGProfile: ctx.ECGProfile,
    GLUProfile: ctx.GLUProfile,
    PPGProfile: ctx.PPGProfile,
    NSRR: ctx.NSRR,
    OverDexWalk: ctx.OverDexWalk,
    CohortRegression: ctx.CohortRegression,
    /* CGA-1A · the firmware-reference builder, so a named refusal is an assertion rather than a comment. */
    TrioReference: ctx.TrioReference,
    QrsEquiv: ctx.QrsEquiv,
    HrvCalcVo2Cat: ctx.calcVo2Cat,
    HrvGetAgeBand: ctx.getAgeBand,
    /* HPD-1 · the derived PANEL, pure. Every figure it returns was unreachable here, because
       `updateProfile` returns at `getElementById('profileDerived')` before it computes any of
       them, so each §∅ gate on the panel could only be asserted by regex over the file's own
       source. `getProfile` travels beside it: the row set must be read over the REAL cascade,
       which is the one thing a source pin cannot see (BPD-1). */
    HrvDerivedRows: ctx.hrvDerivedRows,
    HrvGetProfile: ctx.getProfile,
    /* PFN-1 · the two pure halves of the HRVDex profile banner, and the OxyDex pool phrase. Each
       surfaced figure names the population behind it, and each of these is reachable with no DOM. */
    HrvDaySpan: ctx.hrvDaySpan,
    HrvSpanPhrase: ctx.hrvSpanPhrase,
    OxyPoolPhrase: ctx.oxyPoolPhrase,
    OxyAutoDetect: ctx.oxyAutoDetect,
    OxyKarvonenZone: ctx.upKarvonenZone,
    /* ABSENCE-SURVEY profile group — the resting-HR source decision, the chip text, the two recompute paths, and a
       NARROW accessor for the three realm globals they read (UP, allNights, _upHRrest) so a test can set and restore them. */
    OxyRestingHR: ctx.upRestingHR,
    OxyZoneChipText: ctx.upZoneChipText,
    OxyHRrestCaveat: ctx.upHRrestCaveat,
    OxyUpFromDOM: ctx.upFromDOM,
    OxyRecomputeFromProfile: ctx.recomputeFromProfile,
    oxyProfileRealm: {
      get: function (k) {
        /* `upGivenBy` joined the list 2026-11-30: the pop-avg caption's origin word is a top-level
           function, and the suite has to call it to prove a population default is never called
           "entered" (residue 2026-11-29-the-population-average-caption-calls-a-default-age-entered). */
        return ['UP', 'allNights', '_upHRrest', 'upGivenBy', 'upVO2category'].indexOf(k) >= 0 ? ctx[k] : undefined;
      },
      set: function (k, v) {
        if (['UP', 'allNights', '_upHRrest'].indexOf(k) >= 0) ctx[k] = v;
      }
    },
    /* A non-positive body measure is not a measurement (§∅ task 31). EIGHT seams stood here —
       upBMILabel · upVO2abs · upBMI · upBSA · upBMR · upIBW and their two siblings. The formulas are
       GONE (2026-11-29, DEEP-AUDIT-II §13.3): each fed one `pd_*` tile or `profile*Sub` sublabel, all
       writing to ids no page defines. `upIdealWt` is the one that survived, because the pop-avg hint
       paints it, so it is the one that still needs the refusal proven here. */
    OxyIdealWt: ctx.upIdealWt,
    OxyUP: ctx.UP,
    CrossNightEnvelope: ctx.CrossNightEnvelope,
    ECGCross: ctx.ECGCross,
    OXYCross: ctx.OXYCross,
    PulseCross: ctx.PulseCross,
    PPGCross: ctx.PPGCross,
    HRVCross: ctx.HRVCross,
    GluCross: ctx.GluCross,
    MotionCross: ctx.MotionCross,
    ECGDSP: ctx.ECGDSP,
    ECGDex: ctx.ECGDex,
    PPGDSP: ctx.PPGDSP,
    PpgDex: ctx.PpgDex,
    GLUDSP: ctx.GLUDSP,
    GlucoDex: ctx.GlucoDex,
    // RENDER-HARNESS (§RN) — executed render globals (OxyDex/PulseDex above already carry .reviewView +
    // PulseDex.tanakaHRmax); GluDisp/CpapRender + the hoisted classifiers hang off bare window.
    GluDisp: ctx.GluDisp,
    GLUUI: ctx.GLUUI,
    CpapRender: ctx.CpapRender,
    /* The Integrator's render layer joins the env with the module (2026-11-10): the realm executes it
       now, and the absent-confidence tick geometry is pinned through the pure function it exports. */
    IntegratorRender: ctx.IntegratorRender,
    IntegratorReport: ctx.IntegratorReport,
    HrvRmssdClass: ctx.hrvRmssdClass,
    /* §RN — the five HRVDex render decisions Shrike ABS-hrvdex-render-app named (A1, A2, A6, A9,
       A12). Each one is a hoisted pure function, so the node lane reads the value the page paints.
       The clear helpers take a stub document, because this harness resolves every id to null. */
    HrvHeroTier: ctx.hrvHeroTier,
    HrvHeroCss: ctx.hrvHeroCss,
    HrvHeroNote: ctx.hrvHeroNote,
    HrvRestingHrClass: ctx.hrvRestingHrClass,
    HrvKpiRows: ctx.hrvKpiRows,
    HrvBaselineSub: ctx.hrvBaselineSub,
    HrvBandRects: ctx.hrvBandRects,
    HrvRowDay: ctx.hrvRowDay,
    HrvClearSurfaces: ctx.hrvClearSurfaces,
    HrvClearReviewCard: ctx.hrvClearReviewCard,
    HrvDestroyCharts: ctx.hrvDestroyCharts,
    HrvPaintEmptyScope: ctx.hrvPaintEmptyScope,
    HrvEmptyScopeMsg: ctx.HRV_EMPTY_SCOPE_MSG,
    HrvClearedIds: ctx.HRV_CLEARED_IDS,
    /* §RN — the five HRVDex surface decisions Shrike named next (A3, A4, A7, A8, A10). Each one
       is a hoisted pure function, and `HrvRegistry` rides along so a leg can read the tier the page
       paints rather than the tier a label was expected to resolve to. */
    HrvTableCountText: ctx.hrvTableCountText,
    HrvTableCap: ctx.HRV_TABLE_CAP,
    HrvFillFor: ctx.hrvFillFor,
    HrvAbsentFill: ctx.HRV_ABSENT_FILL,
    HrvPatDiagonal: ctx._patDiagonal,
    HrvPatHeatHeader: ctx._patHeatHeader,
    HrvPatPearson: ctx._patPearson,
    HrvPatLabel: ctx._patLabel,
    HrvPatMinPairs: ctx.PAT_MIN_PAIRS,
    HrvHeatmapMetrics: ctx.HEATMAP_METRICS,
    OxySpo2NightCV: ctx.oxySpo2NightCV,
    /* §∅ — `spikeTimeline` is a PURE SVG builder, so the harness can drive the desaturation dot
       layer and read the discs it draws. That layer read a field no producer ever wrote, and no
       lane executed it (row 2026-11-18-oxydex-desaturation-dots-read-a-field-no-producer-writes). */
    OxySpikeTimeline: ctx.spikeTimeline,
    ECGScope: ctx.ECGUI && ctx.ECGUI.ECGScope, // §RN: canvas waveform explorer (axis-tick label drive)
    // §RN last finding — the two ECGScope time-axis helpers, hoisted out of the canvas draw so the
    // node lane can pin the tick spacing and the label text without a canvas shim.
    ECGUI: ctx.ECGUI,
    DexParts: ctx.DexParts,
    DexTimeline: ctx.DexTimeline,
    DexDoctor: ctx.DexDoctor,
    MOTIONUI: ctx.MOTIONUI, // §RN: MotionDex's render layer — executed above, so a throw in it reds
    EEGFEAT: ctx.EEGFEAT, // EEGDex's stage-formula feature block — EXECUTED here, so its parity group runs
    ECGFEAT: ctx.ECGFEAT, // ECGDex's stage-formula feature blocks — EXECUTED here, so its 357-column parity group runs
    DexStageFormula: ctx.DexStageFormula, // the shared stage-formula parts — EXECUTED here, so the net's parity group runs
    EEGSTAGE: ctx.EEGSTAGE, // EEGDex's stage-formula evaluator — EXECUTED here too, so its parity group runs
    EEGNET: ctx.EEGNET, // EEGDex's stage NET — EXECUTED after the evaluator, so the 240-epoch parity group runs
    EEGDSP: ctx.EEGDSP, // EEGDex's staging engine — EXECUTED in this realm, so a throw in it reds
    MuseFrame: ctx.MuseFrame, // the shared raw device frame reader — executed in this realm too
    DexEdf: ctx.DexEdf, // the browser EDF+D writer — executed in this realm too
    EEGUI: ctx.EEGUI, // EEGDex's render layer — executed above, same reason
    PPGUI: ctx.PPGUI, // PPGScope's per-window y-scale (owner report 2026-11-07: a flat Verity trace)
    IntegratorDSP: ctx.IntegratorDSP,
    IntegratorTCH: ctx.IntegratorTCH,
    PATAlign: ctx.PATAlign,
    IntegratorLong: ctx.IntegratorLong,
    DexPatientGen: ctx.DexPatientGen,
    parseTimestamp: ctx.parseTimestamp,
    // dex-escape.js's canonical escaper, surfaced so a test can CALL it rather than only read its
    // source. It matters for ATTRIBUTE sinks specifically: escaping &<> stops a tag but not an
    // attribute breakout, which needs the QUOTE — so "the fix delegates to the shared escaper" is
    // only worth asserting if the shared escaper is known to close that hole.
    escapeHTML: ctx.escapeHTML || (ctx.DexEsc && ctx.DexEsc.escapeHTML),
    DexClock: ctx.DexClock,
    SQTable: ctx.SQTable,
    DexSeam: ctx.DexSeam,
    DexRadio: ctx.DexRadio,
    /* THE REALM GLOBAL — the object the co-loaded modules actually hang their globals on. The suite
       runs in the HOST context here (`require('./dex-tests.js')`) while the modules run inside the vm,
       so a group that must recompute the way a BUNDLE computes cannot reach them through its own
       `globalThis`: it hid nothing and the co-loaded answer came back unchanged (measured 2026-10-24,
       caught by that group's own anti-vacuity leg). The browser lane passes `window`, where the two
       are the same object. Consumed by `inBundleRealm` in tests/dex-tests.js. */
    realmGlobal: ctx,
    PulseDex: ctx.PulseDex,
    PXKPI: ctx.PXKPI,
    OxyDex: ctx.OxyDex,
    OxyAccuracy: ctx.OxyAccuracy,
    HRVDex: ctx.HRVDex,
    MotionDex: ctx.MotionDex,
    MOTIONDSP: ctx.MOTIONDSP,
    SignalFrame: ctx.SignalFrame,
    MeasurementBlock: ctx.MeasurementBlock,
    Verdict: ctx.Verdict, // VERDICT-CONTRACT §2 — the tepna.verdict/1 validator
    NightSeal: ctx.NightSeal, // CAPTURE-NIGHT-SEAL phase C — the in-page tepna-seal/1 reader (Node runs it for real: crypto.subtle + DecompressionStream are globals)
    sealRun: await runSealReader(ctx), // the in-page reader RUN on the committed vector + all seven plants, results for the (synchronous) group (Node-lane only)
    DexExport: ctx.DexExport,
    ExportSchema: ctx.ExportSchema,
    exportName: ctx.exportName,
    EXPORT_KINDS: ctx.EXPORT_KINDS,
    SignalSpec: ctx.SignalSpec,
    SignalAdapters: ctx.SignalAdapters,
    EventCoupling: ctx.EventCoupling,
    PATGate: ctx.PATGate,
    ConsensusDissent: ctx.ConsensusDissent,
    /* Node-lane only: the browser suite has no `tools/` import, so a group comparing the two lanes
       skips there rather than asserting over an absent half. */
    coreDissent: { dissentOf: coreDissentOf, SHAPES: CORE_DISSENT_SHAPES },
    SignalOrchestrate: ctx.SignalOrchestrate,
    DexCoload: ctx.DexCoload,
    WithingsBlocks: ctx.WithingsBlocks, // WITHINGS-ADAPTERS — the Health Mate block grammar the four withings-* adapters share
    DexIngest: ctx.DexIngest,
    pickProvenanceBanner: ctx.pickProvenanceBanner,
    Quantity: ctx.Quantity,
    DexUnits: ctx.DexUnits,
    /* Run `fn` with a global temporarily REMOVED from the module realm, then put it back.
       Some code paths are guarded by `typeof X !== 'undefined'` and only execute when a module is
       ABSENT — the quantity.js fallback arms in hrvdex-dsp's computeDerived, for instance. The
       harness always loads quantity.js, so those arms are dead under test and no fixture can reach
       them; mutants inside them are unkillable for a reason that has nothing to do with the tests.
       The DSPs run in a vm context the assertions cannot see, so the toggle has to be handed in from
       the runner. Restoration is in a `finally`; the caller should ASSERT it afterwards, because a
       global left mutated by one group fails in an unrelated one. */
    /* Construct a Date INSIDE the module realm. `instanceof` is realm-scoped: the DSPs run in a vm
       context with its own intrinsics, so a host-constructed `new Date(ms)` fails
       `x instanceof Date` there and any code guarded that way silently takes its else-branch.
       hrvdex-dsp L718 does exactly that — `r._date instanceof Date ? r._date.getUTCHours() : 8` —
       so a fixture passing a host Date gets hour 8 at every hour, and three "different" hours pin
       one arm three times. Nothing errors; the branch just never runs. */
    realmDate: function (ms) {
      /* The factory is EVALUATED INSIDE the context. `ctx.Date` is not reachable — a contextified
         sandbox does not expose the realm's intrinsics as own properties, and reading it gives
         undefined ("ctx.Date is not a constructor"). Running the arrow inside the realm returns a
         constructor that belongs to it. */
      if (!ctx.__realmDate) ctx.__realmDate = vm.runInContext('(ms) => new Date(ms)', ctx);
      return ctx.__realmDate(ms);
    },
    withGlobalRemoved: function (name, fn) {
      var saved = ctx[name];
      try {
        ctx[name] = undefined;
        return fn();
      } finally {
        ctx[name] = saved;
      }
    },
    adaptEnvelopeNode: ctx.adaptEnvelopeNode,
    recWindow: ctx.recWindow,
    overlapInterval: ctx.overlapInterval,
    fuseHRVConsensus: ctx.fuseHRVConsensus,
    // §4.3 — the apnea fusion, so the twins' equiv leg drives the same seam the regen tool does.
    fuseApneaEvents: ctx.fuseApneaEvents,
    fuseRespirationRate: ctx.fuseRespirationRate,
    fusePeriodicBreathing: ctx.fusePeriodicBreathing,
    dedupeRecs: ctx.dedupeRecs,
    runFusion: ctx.runFusion,
    buildFusionExport: ctx.buildFusionExport,
    fusePulseCrossCheck: ctx.fusePulseCrossCheck,
    fuseHrvResource: ctx.fuseHrvResource,
    fuseCvhrCorroboration: ctx.fuseCvhrCorroboration,
    oxyComputeFusion: ctx.oxyComputeFusion,
    /* ABSENCE-SURVEY fusion group — two more of fusion's PUBLISHED surface, plus the one realm global
       oxyEcgForNight reads (`window` IS the sandbox here). A setter, not the realm: a test cannot reach past it. */
    oxyEcgFusionSection: ctx.oxyEcgFusionSection,
    oxyHeroBenchCard: ctx.oxyHeroBenchCard,
    oxyEcgForNight: ctx.oxyEcgForNight,
    oxyLimitsFor: ctx.oxyLimitsFor,
    oxySeriesNight: ctx.oxySeriesNight,
    oxyShownNight: ctx.oxyShownNight, // the night as the page may show it under a limit of the profile (#29280)
    oxyLimitNote: ctx.oxyLimitNote,
    // Sets the one question that each adult class asks, and gives back the former answer.
    swapUpClassOk: function (f) {
      const old = ctx.upClassOk;
      ctx.upClassOk = f;
      return old;
    },
    oxyConfirmedApneaCsv: ctx.oxyConfirmedApneaCsv, // the CSV lines of the confirmed-apnea count (Tern #23957)
    buildFullMetricsTable: ctx.buildFullMetricsTable,
    oxyEcgFusionBlock: ctx.oxyEcgFusionBlock, // the export-block mapping, extracted out of oxydex-app.js so a headless regen can build it
    setEcgByDate: function (m) {
      ctx._ecgByDate = m;
    },
    // §∅ behavioural handle: the ceiling baseline, so a DROPOUT can be tested for real and not
    // merely regex-matched in the source. Additive — a new key, no existing one touched.
    computeCeilingBaselineArr: ctx.computeCeilingBaselineArr,
    reconstructEventTMs: ctx.reconstructEventTMs,
    pearson: ctx.pearson,
    labelPositionalApnea: ctx.labelPositionalApnea,
    _ecgPostureSeries: ctx._ecgPostureSeries,
    corroborateDesat: ctx.corroborateDesat,
    pickHRAuthority: ctx.pickHRAuthority,
    normalizeFile: ctx.normalizeFile,
    OXY_REGISTRY: ctx.OXY_REGISTRY,
    OxyRegistry: ctx.OxyRegistry,
    ECG_REGISTRY: ctx.ECG_REGISTRY,
    EcgRegistry: ctx.EcgRegistry,
    PPG_REGISTRY: ctx.PPG_REGISTRY,
    PpgRegistry: ctx.PpgRegistry,
    CPAP_REGISTRY: ctx.CPAP_REGISTRY,
    CpapRegistry: ctx.CpapRegistry,
    PULSE_REGISTRY: ctx.PULSE_REGISTRY,
    PulseRegistry: ctx.PulseRegistry,
    HRV_REGISTRY: ctx.HRV_REGISTRY,
    HrvRegistry: ctx.HrvRegistry,
    GLU_REGISTRY: ctx.GLU_REGISTRY,
    GlucoRegistry: ctx.GlucoRegistry,
    MOTION_REGISTRY: ctx.MOTION_REGISTRY,
    MotionRegistry: ctx.MotionRegistry,
    EEG_REGISTRY: ctx.EEG_REGISTRY,
    EegRegistry: ctx.EegRegistry,
    CpapDsp: ctx.CpapDsp,
    CpapEdf: ctx.CpapEdf,
    CPAPDex: ctx.CPAPDex,
    CpapFusion: ctx.CpapFusion,
    GLUFUSION: ctx.GLUFUSION,
    CPAPCross: ctx.CPAPCross,
    CpapCoimport: ctx.CpapCoimport,
    ECGMorph: ctx.ECGMorph,
    ECGBusit: ctx.ECGBusit,
    ECGKlopytat: ctx.ECGKlopytat,
    klopytatNet: JSON.parse(_readOpt('ecg-klopytat-plan15-net.json') || 'null'),
    PPGMorph: ctx.PPGMorph,
    /* ∅ — one group must prove that an ABSENT optional module is reported with a named reason,
       rather than a bare null. That group needs the realm's own binding removed and put back. The
       realm itself stays private: this swaps ONE name from a frozen allowlist of optional
       leaf-module globals, returns the previous value. A write of `undefined` is what an absent module reads, and
       the guards under test are truthiness tests. A `delete` is NOT used: Node's vm global
       proxy did not honour one, so the binding survived and the leg passed over a live builder. */
    swapOptionalGlobal: (name, value) => {
      if (!['PPGMorph', 'ECGMorph'].includes(name)) {
        throw new Error('swapOptionalGlobal: ' + name + ' is not an optional leaf-module global');
      }
      const prev = ctx[name];
      ctx[name] = value;
      return prev;
    },
    SYNTH: ctx.SYNTH,
    CohortGen: ctx.CohortGen,
    CohortFull: ctx.CohortFull,
    AnalysisStats: ctx.AnalysisStats,
    RespAccAnalysis: ctx.RespAccAnalysis,
    /* The TOOL's source, for the single-source scan beside the parser's own gate. Node-lane only —
       the browser lane cannot read a file off disk, and that group SKIPs there. */
    respAccHeadlessSrc: (() => {
      try {
        return readFileSync(join(ROOT, 'tools', 'resp-acc-headless.mjs'), 'utf8');
      } catch {
        return null;
      }
    })(),
    DriftReport: ctx.DriftReport,
    TchCorpus: ctx.TchCorpus,
    /* The rebase classifier decides GENERATED-vs-SOURCE for every conflicted path, and being wrong
       toward GENERATED reverts someone's work silently. It shipped with a `--classify` entry point
       documented as "used by the self-test" and no self-test — no group, nothing in `npm run check`,
       nothing calling it. Node-lane only (an ESM import of a tool), so the browser lane SKIPs, exactly
       like docsLedger. */
    /* device-stability's PURE decision cores — the per-stream verdict, the common-τ read, and the
       is-it-a-crystal test. Same shape and same reason as rebaseClassify below: the tool walks a
       corpus that CI does not have, so what can be gated is the reasoning, driven by value. Node-lane
       only (an ESM import of a tool), so the browser lane SKIPs. */
    deviceStability: deviceStability,
    /* beat-correspondence's PURE core (vpAlign, nccAnchor) — same shape and reason as deviceStability. */
    beatCorrespondence: beatCorrespondence,
    circularStats: circularStats,
    rebaseClassify: rebaseClassify,
    /* The REAL generated set, passed as a FUNCTION so nothing pays for it unless the group runs (it
       shells out to `build-docs.mjs --list-owned`). The classifier group drives `classify` with a
       hand-made set, which is right for the ambiguous forms and useless for the question "is this
       actual path in the actual set" — and that gap is what let `docs/TOOLS-INDEX.md` read as source
       for months. Both are needed: one pins the reasoning, the other pins the population. */
    rebaseGeneratedSet: rebaseGeneratedSet,
    /* How a builder is ASKED for its one `docs/` output, separated from the file read so the gate can
       drive the two fail-closed cases — no declaration, and more than one — by value. */
    rebaseDocsOutputFromText: rebaseDocsOutputFromText,
    /* the porcelain parse, separated from the I/O so the gate can drive it by value — see the group */
    rebaseParsePorcelain: rebaseParsePorcelain,
    /* The verification-stamp guard's decision core. Pure, so the gate drives it by value rather than
       running a rebase. The three-way split IS the content: a guard alarming on every stale stamp would
       fire on any branch with a deliberately-unverified fixture, and a warning that cries when nothing
       is wrong is one people scroll past — leaving the failure where it was, plus noise. */
    rebaseClassifyStamps: rebaseClassifyStamps,
    /* The union-merge blind spot's detector. `rebase-safe`'s model is CONFLICT-driven, and a
       `merge=union` path never conflicts — so the STOP branch cannot fire and the tool reports success
       over a corrupted ledger. Pure, so the suite can hold both controls. */
    rebaseDuplicateLedgerKeys: rebaseDuplicateLedgerKeys,
    /* Which quoted verdicts a rebase is allowed to speak about. Pure, so the suite drives the two
       directions that matter by value: a body quoting nothing yields `null` rather than an empty
       all-clear, and a verdict this guard cannot be right about — no commit, a sha-shaped nothing —
       is dropped rather than guessed at. */
    rebaseQuotedVerdictKeys: rebaseQuotedVerdictKeys,
    /* THE GOLDEN RAILS. `uploads/*.node-export.json` fixtures are owned by
       `tools/regen-<node>-goldens.mjs`, and a rebase that calls them SOURCE stops on a path no human
       can resolve (#3765). They are not all restorable here, though: a corpus-backed fixture reads an
       input this checkout does not ship. So the decision is a two-rail one and both rails are pure,
       driven by value below — `ownedListing` produces the rows, `parseOwnedListing` reads them back,
       `classifyOwnedFixtures` splits them, and `unrestoredFrom` is the proof the restore happened. */
    regenOwnedListing: regenOwnedListing,
    rebaseParseOwnedListing: rebaseParseOwnedListing,
    rebaseClassifyOwnedFixtures: rebaseClassifyOwnedFixtures,
    rebaseUnrestoredFrom: rebaseUnrestoredFrom,
    /* The REAL two-rail split, a FUNCTION so nothing pays for the nine recipe spawns unless the group
       runs — the population half of the same pair as rebaseGeneratedSet. */
    rebaseHeldGoldens: rebaseHeldGoldens,
    /* The remedy's DECISION half, pure and driven by value: which named paths the builders may
       restore, and what each refusal says. The CLI writes bytes; this decides. */
    rebaseResolvePlan: rebaseResolvePlan,
    rebaseRebuildAdvice: rebaseRebuildAdvice,
    rebaseDriveStops: rebaseDriveStops,
    rebaseTrackedOracle: rebaseTrackedOracle,
    /* The --earn rail (walker only): the corpus membership test and the stale-stamp reader. */
    rebaseCorpusOracle: rebaseCorpusOracle,
    rebaseStaleStamps: rebaseStaleStamps,
    /* The ledger auto-resolve keeps the branch's own fixture records (Wren #11126). */
    rebaseCarryBranchRecords: rebaseCarryBranchRecords,
    /* A backstop that could not look prints UNEXAMINED (Shrike 392 A2). */
    rebaseUnexaminedBackstop: rebaseUnexaminedBackstop,
    /* The gate's own verdict extractor, single-sourced: `rebase-safe` reads a PR body with the same
       parser that judges it, so the two cannot disagree about what a quoted verdict is. */
    prExtractVerdicts: prExtractVerdicts,
    /* land-pr's PURE decision core. Same shape and same reason as rebaseClassify above: the tool's
       value is a state machine that must not be re-derived by hand in every session, and a state
       machine is only trustworthy if something drives it. Node-lane only (an ESM import of a tool),
       so the browser lane SKIPs. No `gh`, no network, no clock — decide() is a pure function. */
    landDecide: landDecide,
    qdClassify: qdClassify,
    qdRequired: qdRequired,
    landRequired: landRequired,
    qdPick: qdPick,
    qdClassifyAll: qdClassifyAll,
    qdReportExit: qdReportExit,
    qdAttention: qdAttention,
    qdKodiakConfig: qdKodiakConfig,
    qdDrainOwner: qdDrainOwner,
    qdStaleRuns: qdStaleRuns,
    qdRunIdFromUrl: qdRunIdFromUrl,
    qdRedLedger: qdRedLedger,
    qdReadChecks: qdReadChecks,
    qdReadQueuedPages: qdReadQueuedPages,
    qdAwaitingMin: QD_AWAITING_MIN,
    qdListCap: QD_LIST_CAP,
    qdDrainEvidenceH: QD_DRAIN_EVIDENCE_H,
    qdRoot: ROOT,
    qdDirtyVerdict: qdDirtyVerdict,
    qdParseMergeTree: qdParseMergeTree,
    qdProbeMerge: qdProbeMerge,
    qdUnexpandedRuns: qdUnexpandedRuns,
    qdUnclaimableRuns: qdUnclaimableRuns,
    qdPoolPend: qdPoolPend,
    qdIdleMin: QD_IDLE_MIN,
    qdStarvedMin: QD_STARVED_MIN,
    qdUnexpandedMin: QD_UNEXPANDED_MIN,
    qdStaleQueuedH: QD_STALE_QUEUED_H,
    /* pr-walker's PURE core: classify() and plan() decide every action the timer takes on a PR, and
       the group `tools · pr-walker` pins them with planted snapshots — no `gh`, no clock. */
    pwClassify: pwClassify,
    pwCleanWorktree: pwCleanWorktree,
    pwPlan: pwPlan,
    pwRunIdOf: pwRunIdOf,
    pwLandingPage: pwLandingPage,
    pwPreconditionState: pwPreconditionState,
    pwBlockedPage: pwBlockedPage,
    pwSignature: pwSignature,
    pwAct: pwAct,
    pwFreshAlerts: pwFreshAlerts,
    pwJournalText: pwJournalText,
    pwParseResidueFixed: pwParseResidueFixed,
    pwPlanClosures: pwPlanClosures,
    pwNewestMerges: pwNewestMerges,
    pwMergedScan: pwMergedScan,
    pwMergedWindow: pwMergedWindow,
    pwQueueBranchPrefix: PW_QUEUE_BRANCH_PREFIX,
    pwQueueBotOf: pwQueueBotOf,
    pcQueueBranchPrefix: PC_QUEUE_BRANCH_PREFIX,
    pcQueueBatch: pcQueueBatch,
    pwClosureWaitsOn: pwClosureWaitsOn,
    pwResiduePrInFlight: pwResiduePrInFlight,
    pwPlanWakes: pwPlanWakes,
    pwParseBirds: pwParseBirds,
    pwCloseRowsText: pwCloseRowsText,
    pwClosureBody: pwClosureBody,
    pwFallbackDrift: pwFallbackDrift,
    pwFallbackRequired: PW_FALLBACK,
    pwCap: PW_CAP,
    pwRegenRequeues: PW_REGEN_REQUEUES,
    pwIdleMin: PW_IDLE_MIN,
    pwStaleMin: PW_STALE_MIN,
    pwHoldLabel: PW_HOLD_LABEL,
    /* A RESOLVER FOR DECLARED NESTED BINDINGS (`emittedAt` in a registry). The resolvability gate must
       be able to prove a declared path is REAL, or `emittedAt` becomes a second excuse list beside the
       baseline it exists to shrink. Lazily parses the committed node exports (31 files, 1.2 MB) on the
       first call and walks the dotted path, returning WHERE it resolved so a failure names a file
       rather than a boolean. Node lane only; the browser lane has no fs and the gate skips there. */
    exportPathExists: (() => {
      let cache = null;
      return (dotted) => {
        if (!cache) {
          cache = [];
          try {
            const dir = join(ROOT, 'uploads');
            for (const f of readdirSync(dir)) {
              if (!/\.json$/.test(f)) continue;
              try {
                cache.push([f, JSON.parse(readFileSync(join(dir, f), 'utf8'))]);
              } catch {
                /* an unparseable fixture is not this resolver's business */
              }
            }
          } catch {
            cache = [];
          }
        }
        const parts = String(dotted || '').split('.');
        for (const [name, doc] of cache) {
          let cur = doc;
          let ok = true;
          for (const k of parts) {
            if (cur && typeof cur === 'object' && k in cur) cur = cur[k];
            else {
              ok = false;
              break;
            }
          }
          if (ok && cur !== undefined) return { ok: true, where: name, value: cur };
        }
        return { ok: false, where: null, value: undefined, scanned: cache.length };
      };
    })(),
    commitShape: commitShape,
    /* The SECOND pure core (the 0-byte-root-add detector) and its declared historical baseline, wired
       the same way: the suite drives the pure function, so no git, no network, no clock. */
    commitShapeRootAdd: commitShapeRootAdd,
    commitShapeBaseline: commitShapeBaseline,
    captureRecapture: captureRecapture,
    beatCrEstimate: beatCrEstimate,
    beatCrSummary: beatCrSummary,
    attenuateAndRecover: attenuateAndRecover,
    beatBuildTemplate: beatBuildTemplate,
    /* REGEN-CORPUS-PATH-FOLLOWUPS-II §1 — A2's OWN scope. The SPDX lint used to read `env.sources`,
       a list curated to serve OTHER source-scan gates, so a file was licence-checked iff some unrelated
       scan happened to want its text. `CLAUDE.md` §📜 states the invariant as universal. This walks the
       tree instead (same walker docs-ledger uses, same exclusions) and hands the gate the first 4 KB of
       every .js/.mjs — headers live at the top, and 203 × 4 KB is cheap. The gate keeps its own regexes;
       handing it a precomputed boolean would move the predicate out of the gate. Node-lane only. */
    /* WALKER · nested repositories. `walkRepoPaths` feeds BOTH the A2 SPDX gate and the docs-ledger
       link inventory, and a git worktree placed inside the checkout (the house rule puts them at
       ../wt-<task>, but sessions do nest them) carries a `.git` entry that `isExcluded` skips as a
       dot-entry — so the marker was invisible while the whole worktree was walked as this repo's
       source. Observed 2026-08-04: A2 reported 10 missing SPDX headers, all inside other sessions'
       worktrees at older commits, a RED that CI cannot reproduce because CI clones clean.

       Verified against a SYNTHETIC fixture rather than against whatever worktrees happen to exist —
       a check that only fires when someone nests one is a check that is vacuous in CI, which is the
       failure mode this repo keeps meeting. Built and torn down here; the assertions live in the
       house-lint group. */
    walkerNestedRepo: (() => {
      let tmp = null;
      try {
        tmp = mkdtempSync(join(tmpdir(), 'tepna-walk-'));
        mkdirSync(join(tmp, 'normal'));
        writeFileSync(join(tmp, 'normal', 'keep.js'), '// keep\n');
        mkdirSync(join(tmp, 'nested'));
        writeFileSync(join(tmp, 'nested', '.git'), 'gitdir: /elsewhere\n'); // linked-worktree marker
        writeFileSync(join(tmp, 'nested', 'inside.js'), '// must not be walked\n');
        mkdirSync(join(tmp, 'nested', 'deep'));
        writeFileSync(join(tmp, 'nested', 'deep', 'deeper.js'), '// nor this\n');
        const paths = walkRepoPaths(tmp);
        return {
          sawNormalDir: paths.indexOf('normal') >= 0,
          sawNormalFile: paths.indexOf('normal/keep.js') >= 0,
          sawNestedDir: paths.indexOf('nested') >= 0,
          sawNestedFile: paths.indexOf('nested/inside.js') >= 0,
          sawNestedDeep: paths.indexOf('nested/deep/deeper.js') >= 0,
          n: paths.length
        };
      } catch (_e) {
        return null;
      } finally {
        try {
          if (tmp) rmSync(tmp, { recursive: true, force: true });
        } catch {}
      }
    })(),
    authoredJsHeads: (() => {
      try {
        const out = {};
        for (const rel of walkRepoPaths(ROOT)) {
          if (!/\.(?:js|mjs)$/.test(rel)) continue;
          try {
            const fd = openSync(join(ROOT, rel), 'r');
            const buf = Buffer.alloc(4096);
            const n = readSync(fd, buf, 0, 4096, 0);
            closeSync(fd);
            out[rel] = buf.slice(0, n).toString('utf8');
          } catch {}
        }
        return out;
      } catch {
        return null;
      }
    })(),
    /* BADGE-COVERAGE-AUDIT (corrected) — every node's UI-layer source, so the badge gate can read the
       literal ids each `evBadge(...)` call site passes and resolve them against that node's OWN
       registry. Node-lane only (readdir); the browser lane SKIPs, as docs-ledger does. */
    /* WHICH SOURCE LAYERS CAN A SCAN READ AT ALL? Measured 2026-09-02: 38 of 112 root-level runtime
       `*.js` are in NEITHER lane's source list, so no text-reading assertion can see them — including
       all eight `*-registry.js` (CLAUDE.md §🎫's "Grade source of truth") and the spine modules
       `kernel-constants.js` / `metric-registry.js`.

       That blind spot is not hypothetical: `pat-feasibility.js` was outside both lists while its
       WORKER was in them 5 times, and that asymmetry is exactly how a published `vdCorr` reached no
       surface with the whole suite green. A layer nothing reads is a layer nothing checks.

       The NODE side is taken from the runner's own assembled sources rather than re-parsed, so it
       cannot drift from what the lane actually has. Node-lane only (readdir); the browser SKIPs. */
    sourceVisibility: (() => {
      try {
        const files = readdirSync(ROOT).filter((f) => /^[a-z0-9][a-z0-9-]*\.js$/.test(f));
        const suite = readFileSync(join(ROOT, 'Dex-Test-Suite.html'), 'utf8');
        /* The DECLARATION, not the first mention. `indexOf('SOURCE_FILES')` matched any prose that
           named the identifier, and a comment added ABOVE line 221 (2026-10-06, explaining that
           dex-escape.js was listed but not loaded) made this slice a comment instead of the array —
           `browser: []`, which is a POPULATION OF ZERO that would read as "no file is listed in the
           browser lane". The anti-vacuity leg caught it (`> 20 entries`); without that leg every
           visibility verdict would have been computed over an empty list. Matching the declaration
           makes prose about the list harmless. */
        const j = suite.indexOf('const SOURCE_FILES');
        const seg = j >= 0 ? suite.slice(j, suite.indexOf('];', j)) : '';
        const browser = [...seg.matchAll(/'([A-Za-z0-9_.\-]+\.(?:js|mjs|html|css))'/g)].map((m) => m[1]);
        return { files, browser };
      } catch {
        return null;
      }
    })(),
    /* RESIDUE 2026-10-06-the-test-lanes-two-inventories-disagree-undetected — the browser lane keeps
       TWO inventories: `SOURCE_FILES` (the text a scan can READ) and the `<script src>` tags, the
       `fetchText(…)` + `(0, eval)` loads and a dynamic `import()` (what it EVALUATES). Parsed here so
       a group can compare them;
       `sourceVisibility.browser` above drops `/` paths, so this parse keeps them. Node-lane only (fs). */
    browserLaneInventories: (() => {
      try {
        const suite = readFileSync(join(ROOT, 'Dex-Test-Suite.html'), 'utf8');
        const j = suite.indexOf('const SOURCE_FILES');
        const seg = j >= 0 ? suite.slice(j, suite.indexOf('];', j)) : '';
        const listed = [...seg.matchAll(/'([A-Za-z0-9_./-]+\.(?:js|mjs|html|css))'/g)].map((m) => m[1]);
        const tags = [...suite.matchAll(/^[ \t]*<script src="([^"]+\.js)"><\/script>/gm)].map((m) => m[1]);
        const evals = [...suite.matchAll(/await fetchText\('([^']+\.js)'\); if\(\w+\) \(0, eval\)/g)].map((m) => m[1]);
        const loop = /for \(const (\w+) of \[([^\]]*)\]\) \{\s*const (\w+) = await fetchText\(\1\); if\(\3\) \(0, eval\)/.exec(suite);
        const looped = loop ? [...loop[2].matchAll(/'([^']+\.js)'/g)].map((m) => m[1]) : [];
        /* RESIDUE 2026-11-25-the-lane-inventory-gate-cannot-see-a-dynamic-import — THE FOURTH LOAD
           FORM. A bare `import('./f.js')` evaluates the module with no tag, no `fetchText` and no
           eval, so the three parses above read it as nothing and the comparison below cleared a file
           the lane had already evaluated. `Dex-Test-Suite.html` loaded `ppgdex-render.js` that way
           from 2026-11-18, and `browser-gates` reported `NEW: [meanSqi]` on PR #5719 rather than the
           omission. The suite writes the specifier with a `./` prefix and `SOURCE_FILES` holds the
           bare name, so strip that prefix; a real subdirectory path survives, as the note above asks.
           Matching without `await` keeps a non-awaited import inside the population: the module
           evaluates either way, and the stricter population is the honest one. */
        const dyn = [...suite.matchAll(/\bimport\('([^']+\.js)'\)/g)].map((m) => m[1].replace(/^\.\//, ''));
        return {
          listed,
          evaluated: [...new Set(tags.concat(evals, looped, dyn))],
          tags: tags.length,
          evals: evals.length,
          looped: looped.length,
          dyn: dyn.length
        };
      } catch {
        return null;
      }
    })(),
    nodeUiSources: (() => {
      try {
        const out = {};
        for (const f of readdirSync(ROOT)) {
          const m = /^([a-z0-9]+)-(?:render|app|fusion|overview|chartbadges)\.js$/.exec(f);
          if (!m) continue;
          (out[m[1]] = out[m[1]] || {})[f] = readFileSync(join(ROOT, f), 'utf8');
        }
        return out;
      } catch {
        return null;
      }
    })(),
    /* WEARABLE-DRIFT-DIRECT §6 — the pure decision predicate from tools/dual-clock-rate.mjs, so the
       "is there a second clock at all" rule is gated on VALUES rather than only source-scanned. The
       module guards its own main, so importing it fires no I/O. Node-lane only; the browser lane has
       no ESM tool import and SKIPs, as docs-ledger does. */
    DualClock: await (async () => {
      try {
        return await import('../tools/dual-clock-rate.mjs');
      } catch {
        return null;
      }
    })(),
    /* PAT-GEOMETRY-PROBE §2 — the five geometric signatures every timeline defect in this project has
       turned out to be (saturation · sawtooth · censoring · drawn · step), as pure detectors. The group
       plants each shape and asserts the SPECIFICITY MATRIX: own probe fires, other four silent. Same
       module the tool runs, so detector and CLI cannot drift. Node-lane only; the browser lane has no
       ESM tool import and SKIPs, as docs-ledger does. */
    GeomProbe: await (async () => {
      try {
        return await import('../tools/geometry-probe.mjs');
      } catch {
        return null;
      }
    })(),
    /* PAT-GEOMETRY-PROBE §6 — the PASSTHROUGH test. GeomProbe's group tests the DETECTORS; this tests
       the alignment FUNCTIONS, which is the actual mutation analogue: a synthetic ECG+PPG whose lag is
       flat by construction goes through the production chain, and any shape in the output was put
       there by the code. Then each planted input defect must reach the output, or the chain is blind
       rather than clean. Node-lane only. */
    GeomPass: await (async () => {
      try {
        return await import('../tools/geometry-passthrough.mjs');
      } catch {
        return null;
      }
    })(),
    /* RUN A TOOL AND READ ITS EXIT CODE — residue 2026-09-28-five-tools-consume-an-unknown-flag-as-an-input-path
       and 2026-10-11-help-flag-made-a-directory. A source scan cannot tell a refusal from a stack
       trace: both "name the token", and the difference IS the exit code and whether anything was
       written. Runs in a fresh temp cwd and reports what appeared there, so a tool that writes on its
       way to an error leaves the evidence where the assertion can see it — `--help` became a DIRECTORY
       once, and that is the shape this catches. */
    /* `viaSymlink` launches node on a SYMLINK to the tool, which is how `~/.local/bin` and
       `node_modules/.bin` reach one. Node resolves the entry through the link, so `import.meta.url` is
       the real path while `process.argv[1]` stays as written: a CLI predicate that compares them raw
       decides it was imported, runs no main and exits 0 (Heron, 2026-10-21, board #685). The link lives
       in the probe cwd and is filtered out of `wrote`, so a tool that writes nothing still reads []. */
    /* `isolateTmp` gives the child a private, empty TMPDIR. `tools/release-land.mjs` keeps its run state
       under `tmpdir()`, so a probe of `--status` without it reads THIS MACHINE's real release run, and
       reports exit 2 whenever one is in progress — which is always true inside release-land's own gate
       step. So the release cut red on its own state at every gate run. */
    probeToolArgv: (rel, args, { timeoutMs = 90000, viaSymlink = false, isolateTmp = false, seedTmp = null, mayDie = false } = {}) => {
      const cwd = mkdtempSync(join(tmpdir(), 'argv-probe-'));
      const tmp = isolateTmp || seedTmp ? mkdtempSync(join(tmpdir(), 'argv-probe-tmp-')) : null;
      if (seedTmp) seedTmp(tmp);
      const env = tmp ? { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } : process.env;
      const linkName = `link-${basename(rel)}`;
      try {
        let entry = join(ROOT, rel);
        if (viaSymlink) {
          entry = join(cwd, linkName);
          symlinkSync(join(ROOT, rel), entry);
        }
        const r = spawnSync(process.execPath, [entry, ...args], { cwd, env, encoding: 'utf8', timeout: timeoutMs });
        if (!mayDie) refuseDeadChild(rel, r, timeoutMs);
        return {
          status: r.status,
          signal: r.signal,
          out: `${r.stdout || ''}${r.stderr || ''}`,
          wrote: readdirSync(cwd)
            .filter((n) => !(viaSymlink && n === linkName))
            .sort()
        };
      } finally {
        rmSync(cwd, { recursive: true, force: true });
        if (tmp) rmSync(tmp, { recursive: true, force: true });
      }
    },
    /* BUILD-DOCS DRIFT PROBE — Shrike MUT build-docs (2026-12-01). `build-docs --check` only ever ran on a
       tree expected to pass, so each of its drift detectors could be deleted with every gate green. This
       copies the tool's inputs into a temp tree (docs/, each root twin, the root .json and .md files),
       SETTLES it with one write run so the base is current by construction, then plants one drift at a
       time, runs `--check`, and restores the bytes. Copies, never hardlinks: the settle run writes. */
    buildDocsDriftProbe: (plants, { timeoutMs = 60000 } = {}) => {
      const base = mkdtempSync(join(tmpdir(), 'build-docs-probe-'));
      const put = (rel, buf) => {
        mkdirSync(dirname(join(base, rel)), { recursive: true });
        writeFileSync(join(base, rel), buf);
      };
      const walkRel = (dir, pre = '') => readdirSync(join(ROOT, dir, pre), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walkRel(dir, join(pre, d.name)) : [join(pre, d.name)]));
      const run = (args) => {
        const r = spawnSync(process.execPath, [join(base, 'tools/build-docs.mjs'), ...args], { cwd: base, encoding: 'utf8', timeout: timeoutMs });
        return { status: r.status, signal: r.signal, out: `${r.stdout || ''}${r.stderr || ''}` };
      };
      try {
        put('tools/build-docs.mjs', readFileSync(join(ROOT, 'tools/build-docs.mjs')));
        /* THE SETTLE RUN RESOLVES ITS WRITE TREE (`writeRootOrDie`, brief WRITE-ROOT-ADOPTION §3), so the
           probe copies that module with its own import, and makes the copy a CHECKOUT. In a plain temp
           directory the settle run refuses with `cwd-not-a-checkout` and exits 2. That refusal is the
           wrapper's whole point, so the fixture answers it rather than bypassing it: `--check` plants
           need no git, and the one run that WRITES gets a tree it can agree with. */
        put('tools/write-root.mjs', readFileSync(join(ROOT, 'tools/write-root.mjs')));
        put('tools/argv-guard.mjs', readFileSync(join(ROOT, 'tools/argv-guard.mjs')));
        spawnSync('git', ['init', '-q', base], { encoding: 'utf8', env: withoutCallerGitEnv() });
        for (const rel of walkRel('docs')) {
          put(join('docs', rel), readFileSync(join(ROOT, 'docs', rel)));
          if (existsSync(join(ROOT, rel))) put(rel, readFileSync(join(ROOT, rel)));
        }
        for (const f of readdirSync(ROOT)) if (/\.(json|md)$/.test(f) && statSync(join(ROOT, f)).isFile()) put(f, readFileSync(join(ROOT, f)));
        // The demo files of CPAPDex: the builder reads their list from the app and copies them to docs/.
        put('cpapdex-app.js', readFileSync(join(ROOT, 'cpapdex-app.js')));
        for (const f of readdirSync(join(ROOT, 'uploads'))) if (/^20260613_231433_\w+\.edf$/.test(f)) put(join('uploads', f), readFileSync(join(ROOT, 'uploads', f)));
        const settle = run([]);
        const control = run(['--check']);
        const results = plants.map((pl) => {
          const abs = join(base, pl.rel);
          const orig = readFileSync(abs);
          writeFileSync(abs, pl.edit(orig));
          try {
            return { name: pl.name, ...run(['--check']) };
          } finally {
            writeFileSync(abs, orig);
          }
        });
        const after = run(['--check']);
        return { settle, control, results, after };
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
    /* IMPORT A TOOL IN A CHILD PROCESS and read exported values out of it — never in this process.
       `tools/argv-survey.mjs` used to run its 45-tool sweep and then `process.exit()` at import, so an
       `import` of it TERMINATED the importer; asserting its guard from inside the suite would therefore
       kill the shard with no verdict (§4c) the moment the guard regressed. In a child, the same
       regression is a timeout or a non-zero exit — an assertion that names the file. */
    importToolInChild: (rel, names, { timeoutMs = 90000, mayDie = false } = {}) => {
      const url = pathToFileURL(join(ROOT, rel)).href;
      const src = `import * as m from ${JSON.stringify(url)};\nconsole.log('__READ__' + JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((k) => [k, m[k] === undefined ? null : m[k]]))));`;
      const t0 = Date.now();
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { encoding: 'utf8', timeout: timeoutMs });
      if (!mayDie) refuseDeadChild(rel, r, timeoutMs);
      const out = `${r.stdout || ''}${r.stderr || ''}`;
      const line = out.split('\n').find((l) => l.startsWith('__READ__'));
      let read = null;
      try {
        read = line ? JSON.parse(line.slice(8)) : null;
      } catch {
        read = null;
      }
      return { status: r.status, signal: r.signal, out, read, ms: Date.now() - t0 };
    },
    argvReads,
    claimSource,
    /* THE PROBE-SAFETY PREDICATE, read from the gate that owns it rather than restated. It is
       already in this process's import graph — `tools/importer-flag-probe.mjs` imports
       `closureHazards` from it — so naming it here adds no module, only a handle. The module
       guards its own sweep behind `IS_MAIN`, which the group below re-asserts in a child. */
    argvSurvey,
    corpusReads,
    importerFlagProbe,
    // Must come AFTER `sources:` — readSources() is what fills TOOL_TEXTS.
    get toolTexts() {
      void env.sources; // LAZY ENV: readSources() is what fills TOOL_TEXTS, and nothing else forces it
      return TOOL_TEXTS;
    },
    // Must come AFTER `sources:` too — readSources() is what fills HARNESS_TEXTS.
    get harnessTexts() {
      void env.sources; // LAZY ENV: readSources() is what fills HARNESS_TEXTS, and nothing else forces it
      return HARNESS_TEXTS;
    },
    // Must come AFTER `sources:` too — readSources() is what fills HOOK_TEXTS.
    get hookTexts() {
      void env.sources; // LAZY ENV: readSources() is what fills HOOK_TEXTS, and nothing else forces it
      return HOOK_TEXTS;
    },
    jsLex,
    adoptionDelta, // MAD-6: the module is importable now, so a group can call its pure functions
    probeEquivalence, // Tern batch 19 unit B — `stripNonCode` and `batteryIsDegenerate` had no group that executes them
    stripElement, // the same file's element remover; only its sibling `elementBlocks` was driven before
    // §F1.5 — the TCH golden's input builder, shared with tools/regen-integrator-goldens.mjs
    tchGoldenInputs: (() => {
      try {
        return require(join(ROOT, 'tests', 'tch-golden-inputs.js')).tchGoldenInputs;
      } catch {
        return null;
      }
    })(),
    // §4.3 — the apnea-null twins' input builder, shared with tools/regen-integrator-goldens.mjs so
    // the gate and the tool cannot drift (the sibling-divergence class §F1.5 fixed for the TCH golden).
    // Night-level fusion twins' input builder, shared with tools/regen-integrator-goldens.mjs so the
    // gate and the tool cannot drift — the sibling-divergence class §F1.5 fixed for the TCH golden.
    fusionNightTwins: (() => {
      try {
        return require(join(ROOT, 'tests', 'fusion-night-twins.js')).fusionNightTwins;
      } catch {
        return null;
      }
    })(),
    hrStatClassTwins: (() => {
      try {
        globalThis.tchGoldenInputs = require(join(ROOT, 'tests', 'tch-golden-inputs.js')).tchGoldenInputs;
        return require(join(ROOT, 'tests', 'hrstat-class-twins.js')).hrStatClassTwins;
      } catch {
        return null;
      }
    })(),
    apneaNullTwins: (() => {
      try {
        return require(join(ROOT, 'tests', 'apnea-null-twins.js')).apneaNullTwins;
      } catch {
        return null;
      }
    })(),
    respirationFusionTwins: (() => {
      try {
        return require(join(ROOT, 'tests', 'respiration-fusion-twins.js')).respirationFusionTwins;
      } catch {
        return null;
      }
    })(),
    /* THE TWIN BUILDERS' BROWSER SHAPE — the one property `require` structurally hides.
       Residue `2026-09-06-twin-builders-three-export-shapes`. The four entries above load these files
       as CommonJS, where `module.exports` answers whatever the file put on the global, so the Node
       lane could not tell a bare global from a namespace object from a leak. The browser loads the
       SAME files as classic scripts, where that difference is the whole contract — and it surfaced as
       `(intermediate value)(...) is not a function` on `browser-gates` alone, naming neither the
       builder nor the lane.
       Evaluated here in a bare `vm` context, which is classic-script semantics with no `module` and no
       `require`, so `Object.keys(ctx)` IS what a `<script src>` tag would put on `window`.
       ⚠️ BOTH lists are READ FROM THE LOADERS, never hand-kept: the registry from this file's own
       `require(join(ROOT, 'tests', …))` sites, the load order from `Dex-Test-Suite.html`'s script
       tags. A fifth builder wired into either is picked up with no edit here, and one wired into only
       ONE of them is exactly what the cross-check reports. */
    twinBuilders: (() => {
      try {
        const selfSrc = readFileSync(join(ROOT, 'tests', 'run-tests.mjs'), 'utf8');
        const htmlSrc = readFileSync(join(ROOT, 'Dex-Test-Suite.html'), 'utf8');
        const htmlFiles = Array.from(htmlSrc.matchAll(/<script src="tests\/([a-z0-9-]+\.js)"><\/script>/g), (m) => m[1]);
        const seen = new Set();
        return Array.from(selfSrc.matchAll(/require\(join\(ROOT, 'tests', '([a-z0-9-]+\.js)'\)\)\.(\w+)/g))
          .filter((m) => !seen.has(m[1]) && seen.add(m[1]))
          .map((m) => {
            const file = m[1],
              name = m[2];
            const ctx = vm.createContext({});
            let threw = null;
            try {
              vm.runInContext(readFileSync(join(ROOT, 'tests', file), 'utf8'), ctx, { filename: file });
            } catch (e) {
              threw = String((e && e.message) || e);
            }
            return { file: file, name: name, globals: Object.keys(ctx), threw: threw, inHtml: htmlFiles.indexOf(file) >= 0 };
          });
      } catch {
        return null;
      }
    })(),
    // §1.4 — the scope FLOOR: every .js the owned bundles inline. The lint asserts its scanned set
    // covers this, so the coverage can never silently shrink back to a hand-maintained list again.
    /* LAZY ENV: readSources() is what fills SHIPPED_INLINED (it walks every bundle's
       data-inline-src), so an eager read here returns an EMPTY floor — a scope floor that every
       scanned set covers trivially. A getter that forces `env.sources` first keeps it a floor. */
    get shippedInlined() {
      void env.sources;
      return Array.from(SHIPPED_INLINED).sort();
    },
    // FIXTURE-VERIFICATION-GATE §1 — computeHash is async (crypto.subtle) and the assertion harness is
    // synchronous, so the discrimination probe is computed HERE and asserted there. ManifestGate itself
    // is passed for the (sync) closure-membership self-tests.
    ManifestGate,
    computeHashProbe: await readComputeHashProbe(),
    fixtureHashProbe: await readFixtureHashProbe(), // GATE B's file hash is async too; the group asserts over these values
    bundleCodeIdentity: MUTATION_RUN ? null : await readBundleCodeIdentity(), // roadmap §3 — shipped bundles' {manifestHash, computeHash}
    detectorRealmDigests: readDetectorRealmDigests(['oxy', 'pulse']), // treatment-response yield pin — the detector closure, derived from cohort-worker.js SCRIPTS
    treatmentYieldPin: readJsonOrNull(join(ROOT, 'analysis', 'treatment-response-yield-pin.json')),
    YieldPin, // the pin's own selection replay + closure comparator, executed by the suite rather than re-implemented
    elementBlocks, // strip-markup's index scan — the group drives it over every end-tag spelling
    stripTags, // the same file's text extractor — a group reading rendered markup back never writes its own tag pattern
    ProvenanceLedger, // the pure `missingFragments` / `fragmentFileFor` self-tests (browser lane: the global)
    ledgerBrowserProbe: await readLedgerBrowserProbe(), // does loadBrowser REPORT an absent fragment by name?
    codegenCheck,
    publishedCorpus: await readPublishedCorpus(),
    /* Does this repo-relative path exist in the tree? Used by the TABLE-PROVENANCE gate to red on a
       dead producer or an unresolvable committed input, rather than skipping — a stamp naming a tool
       that no longer exists is the stale attribution the gate is for. */
    treeHas: (rel) => {
      try {
        if (typeof rel !== 'string' || !rel.length) return false;
        /* The folds are not in git, so a checkout can hold no such directory. The committed index names
           the bytes of each fold, and `inputsDigest=` is computed again over it. */
        if (rel === TRIO_REL) return !!readFoldIndex(ROOT);
        return existsSync(join(ROOT, rel));
      } catch {
        return false;
      }
    },
    onGroup: PROGRESS ? progressReporter() : undefined,
    /* XMT GROUND TRUTH (analysis/xmt-fixture.js) — loaded through the SAME `loadInto` path the DSPs
       use, so c8 attributes per-function coverage to it exactly as it does for a DSP. That matters:
       `tools/extreme-mutate.mjs` reads those counts, and Descartes' rule makes coverage a
       PRECONDITION for the pseudo-tested verdict — a fixture c8 cannot see would classify
       `not-covered` and the validation would fail for a reason that is not about the tool.
       Its own realm, so nothing it defines can reach the DSP sandbox. */
    xmtFixture: (() => {
      try {
        const c = makeSandbox();
        loadInto(c, 'xmt-fixture.js');
        return c.XmtFixture || (c.globalThis && c.globalThis.XmtFixture) || null;
      } catch {
        return null;
      }
    })(),
    groupFilter: GROUP_FILTER || null,
    listOnly: LIST_ONLY
  };

  /* LAZY ENV (2026-11-22) — a worker that runs ONE group used to pay for EVERY static scan.
     Measured on rig-x870 with `--group-index=0`: the eager fields below cost 736 MB of the run's
     1 147 MB peak, and `tableProvenance` alone cost 397 MB in 498 ms. Each one feeds a handful of
     static-scan groups, so a DSP group never reads it. These are memoised getters: the first read
     pays, later reads are free, and a group that never names the field pays nothing.
     ⚠️ A SPREAD EVALUATES A GETTER. `{ ...env }` would force all of them and undo this, so the two
     inventory calls below use `Object.create(env, …)`, which keeps the getters on the prototype and
     invokes them only on access. Never reintroduce a spread of `env`. */
  for (const [__k, __read] of [
    ['docs', readDocs],
    ['docsLedger', readDocsLedger],
    ['biomeCoverage', readBiomeCoverage],
    ['citations', readCitations],
    ['toolSources', readToolSources],
    ['sources', readSources],
    ['trackedFiles', readTrackedFiles],
    ['inlineParseCensus', readInlineParseCensus], // every builder-inlined block must PARSE (2026-09-28)
    ['trioNights', readTrioNights], // row 2026-10-25 — the produced trio population, committed + live
    ['trioEra', readTrioEra], // row 2026-10-12 — which trio exports carry a recorded code era, committed + live
    ['fixtures', readFixtures],
    ['stageVectors', readStageVectors], // the stage-formula parity vectors (tests/vectors/)
    ['equiv', readEquiv],
    ['odiPilot', readOdiPilot],
    ['hosts', readHosts],
    ['srcHtml', readSrcHtml],
    ['nodeSurfaces', readNodeSurfaces],
    ['nonBundleCsp', readNonBundleCsp],
    ['nonBundleCspAudit', readNonBundleCspAudit],
    ['captureFilenameScan', readCaptureFilenameScan],
    ['drawnFlagScan', readDrawnFlagScan],
    ['exportKindScan', readExportKindScan],
    ['validitySidecarScan', readValiditySidecarScan],
    ['codegenManifests', readCodegenManifests],
    ['docsMdTwins', readDocsMdTwins],
    ['claudeMdClaims', readClaudeMdClaims],
    ['tableProvenance', readTableProvenance],
    ['analysisTools', readAnalysisTools],
    ['bundleCsp', readBundleCsp],
    ['manifests', readManifests],
    ['releaseLedger', readReleaseLedger],
    ['discoverability', readDiscoverability],
    ['preflight', readPreflight]
  ]) {
    let __v,
      __done = false;
    Object.defineProperty(env, __k, {
      enumerable: true,
      configurable: true,
      get() {
        if (!__done) {
          __v = __read();
          __done = true;
        }
        return __v;
      }
    });
  }
  // Exact index selection. Set before the SHARD block so the two never both apply.
  if (GROUP_INDICES) env.shardIndices = GROUP_INDICES;

  const { runDexTests, auditSkips, dexRerunIndices } = require('./dex-tests.js');

  /* Sharding is a TWO-PASS run, and it is cheap because pass 1 costs nothing: an inventory pass
     (listOnly) declares all N groups while executing ZERO of them (~0.07 s — every group body is
     skipped), which hands the planner the full group list. The planner then LPT-packs that list
     into balanced bins, and pass 2 executes only THIS shard's indices. Every shard process runs
     the same pure planner over the same inventory, so they agree on the partition with no
     coordination — and no group can fall between two shards. */
  /* VERIFY-DRAFTS SUITE MODE (2026-08-27, ledger d9dc764b324f). The standalone verifier built
     its own co-load realm and certified two drafts the suite then failed — "verified against a
     realm SHAPED LIKE the suite's" is not "verified in the suite's realm", and no imitation
     loader can promise otherwise. This hook removes the imitation: the suite loads everything
     exactly as it will for the gate, then hands ITS OWN ctx to the verifier and exits. The
     realm is authoritative by construction, not by replication. */
  if (process.argv.includes('--verify-drafts')) {
    const vd = await import('../tools/verify-drafts.mjs');
    process.exit(vd.verifyPile(ctx, undefined, { realmLabel: 'suite (run-tests.mjs --verify-drafts)' }));
  }
  /* HOISTED, because two readers want the same list: the shard planner below, and the
     late-declaration tripwire further down. The shard path already pays for this pass. */
  let INVENTORY = null;
  if (SHARD) {
    INVENTORY = runDexTests(Object.create(env, { listOnly: { value: true, enumerable: true } })).groups.map((g) => ({ index: g.index, title: g.title }));
    const inv = INVENTORY;
    const { bins, weights, unknown } = planShards(inv, readTimings(), SHARD.total);
    const errs = partitionViolations(inv, bins);
    if (errs.length) {
      console.error(paint('✗ shard plan is not a partition — refusing to run a gate that could silently skip a group:', C.red));
      for (const e of errs) console.error('   · ' + e);
      process.exit(2);
    }
    env.shardIndices = bins[SHARD.index];
    SHARD.plannedMs = weights[SHARD.index];
    SHARD.unknown = unknown.length;
  }

  if (__covPost && !process.env.DEX_IV_NODISCARD && !process.env.DEX_IV_COUNTS) await __covPost('Profiler.takePreciseCoverage'); // DISCARD: the load-time baseline (skipped in COUNTS mode — see intervalToCounts)
  const forked = JOBS && !SHARD && !LIST_ONLY && !INTERVAL_COV ? await runForked(JOBS) : null;
  const { groups, totalGroups, groupFilter } = forked ? { groups: forked.groups, totalGroups: forked.groups.length, groupFilter: GROUP_FILTER || null } : runDexTests(env);
  /* §3d — ONE object per process. A forked run's object is the UNION over its shard objects; any other
     run's is over the groups it ran (a --group= or --shard= run is a declared exclusion ⇒ filtered).
     The skip budget is judged here for the object; the human lane judges it again below for the exit. */
  /* ── A GROUP DECLARED AT EXECUTION TIME IS IN NO SHARD ──────────────────────────────────────
     (residue 2026-11-08-a-group-declared-only-at-execution-is-dropped-by-every-shard.)
     `verify-shard-union` proves the plan partitions the `--list` inventory, and `--list` skips every
     group BODY — so a `group()` call nested inside one is invisible to it. The plan is then a true
     partition of a suite that is short by that group, every shard drops it, and the union gate goes
     green. Muse planted one: `--jobs=6` reproduced the baseline exactly and never ran it, and only
     `--deep` caught it, which CI does not run.

     The execution pass DOES reach the nested call, so this run declares one group more than the
     inventory holds. The comparison is free, it is pure (tests/shard-plan.mjs), and it runs in every
     shard on every push. Two runs compare nothing: a forked run, whose children each judge their own
     pass, and `--list`, which IS the inventory. */
  const INV_FOR_LATE =
    forked || LIST_ONLY ? null : INVENTORY || runDexTests(Object.create(env, { listOnly: { value: true, enumerable: true } })).groups.map((g) => ({ index: g.index, title: g.title }));
  const lateViolations = INV_FOR_LATE
    ? lateDeclarations(
        INV_FOR_LATE,
        totalGroups,
        groups.map((g) => ({ index: g.index, title: g.title }))
      )
    : [];

  const verdict = forked
    ? forked.verdict
    : LIST_ONLY
      ? null
      : suiteVerdict({
          groups,
          totalGroups,
          groupFilter: groupFilter || null,
          groupIndices: GROUP_INDICES ? [...GROUP_INDICES] : null,
          shard: SHARD ? SHARD.label : null,
          skipViolations: auditSkips(groups, EXPECTED_SKIPS.allow || []).violations,
          lateViolations,
          inputs: FIRST_FOLDER_ONLY ? { looked: INPUT_SEEN.size, absent: [...INPUT_SEEN.values()].filter((v) => !v).length } : null
        });
  /* Said in each lane: stdout of `--json` carries one payload, so there the line goes to stderr. */
  if (FIRST_FOLDER_ONLY && !LIST_ONLY) (AS_JSON ? console.error : console.log)(paint('▸ ' + firstFolderLine(verdict, UPLOADS), C.yellow));
  if (__covPost && process.env.DEX_IV_COUNTS) {
    const iv = await __covPost('Profiler.takePreciseCoverage');
    writeFileSync(INTERVAL_COV, JSON.stringify({ groupIndices: GROUP_INDICES ? [...GROUP_INDICES] : null, counts: intervalToCounts(iv) }));
    if (globalThis.__covKeepAlive) globalThis.__covKeepAlive.length = 0;
  } else if (__covPost) {
    const iv = await __covPost('Profiler.takePreciseCoverage'); // the GROUP interval, baseline-free
    if (process.env.DEX_IV_DEBUG)
      writeFileSync(
        INTERVAL_COV + '.raw',
        JSON.stringify(
          (iv.result || [])
            .filter((r) => r.url && !/node:|node_modules/.test(r.url))
            .map((r) => ({ url: r.url, fns: (r.functions || []).length, maxCount: Math.max(0, ...(r.functions || []).flatMap((f) => (f.ranges || []).map((x) => x.count))) }))
        )
      );
    writeFileSync(INTERVAL_COV, JSON.stringify({ groupIndices: GROUP_INDICES ? [...GROUP_INDICES] : null, files: intervalToLines(iv) }));
    if (globalThis.__covKeepAlive) globalThis.__covKeepAlive.length = 0;
  }

  // Machine-readable lanes (--list inventory / --json results) — no human report, no colour.
  if (AS_JSON || LIST_ONLY) {
    console.log(
      JSON.stringify({
        totalGroups,
        listOnly: LIST_ONLY,
        shard: SHARD ? SHARD.label : null,
        groupFilter: groupFilter || null,
        /* DECLARED so a consumer can refuse a scoped run. `tests/gen-group-timings.mjs` refuses a shard
           and a filter, and would otherwise have recorded an index-selected run as the full planner
           input — one group's time written over the other 866. */
        groupIndices: GROUP_INDICES ? [...GROUP_INDICES] : null,
        verdict, // §3d — the tepna.verdict/1 object; a superset of the shape verify-shard-union reads
        groups: groups.map((g) => ({
          index: g.index,
          title: g.title,
          tag: g.tag,
          ms: g.ms == null ? null : g.ms,
          tests: LIST_ONLY ? undefined : g.tests.map((t) => ({ name: t.name, pass: !!t.pass, skip: !!t.skip, detail: t.detail || '' }))
        }))
      })
    );
    /* A GROUP THAT DECIDED NOTHING IS NOT A PASS (residue
       2026-11-08-a-zero-assertion-group-reads-unknown-and-exits-0). The reduce counts a failing
       ASSERTION; a group gutted to an early return emits none, so this lane exited 0 over an UNKNOWN
       object — in a filtered run, under --jobs, and in the CI shard shape. */
    /* AN UNDECLARED SKIP REDS THIS LANE TOO (residue 2026-11-08-the-json-lane-exits-0-on-an-undeclared-skip).
       The human lane below adds each skip-budget violation to `fail`; this lane did not, so the same
       input exited 0 here and 1 there, under an object that reads FAIL. */
    /* A LATE DECLARATION REDS THIS LANE TOO, for the reason the skip budget does: the human lane
       adds it to `fail`, so this lane must read it off the object or the same input exits 0 here and 1
       there. */
    const failed =
      (LIST_ONLY ? 0 : groups.reduce((a, g) => a + g.tests.filter((t) => !t.pass && !t.skip).length, 0)) +
      undecidedChildren(verdict).length +
      undeclaredSkipCount(verdict) +
      lateDeclarationCount(verdict);
    // exitCode + return, NOT process.exit(): Node's stdout is ASYNC to a pipe (sync only to a file/TTY),
    // so process.exit() right after a ~140 KB console.log TRUNCATES it mid-write. Redirecting to a file
    // hid this; spawnSync (a pipe) got a half-written payload and "valid run, unparseable JSON". Setting
    // exitCode lets the event loop drain stdout, then exits with the same status.
    process.exitCode = failed ? 1 : 0;
    return;
  }

  if (SHARD) {
    const est = SHARD.plannedMs ? ' · planned ~' + (SHARD.plannedMs / 1000).toFixed(1) + ' s' : '';
    const unk = SHARD.unknown ? paint('  (' + SHARD.unknown + ' group(s) had no committed timing — balance is a guess for those, coverage is not)', C.yellow) : '';
    console.log('\n' + paint('▸ SHARD ' + SHARD.label, C.cyan) + paint('  →  ' + groups.length + ' of ' + totalGroups + ' groups' + est, C.dim));
    console.log(paint('  (cost-balanced partition — the union of all ' + SHARD.total + ' shards IS the full gate; every group runs in exactly one)', C.dim) + unk);
    if (!groups.length) {
      console.log(paint('  ✗ shard selected ZERO groups — N exceeds the group count?', C.red));
      process.exit(2);
    }
  }
  /* A SCOPED RUN SAYS SO. `--group=` and `--shard=` both announce themselves; `--group-index=` ran
     867 groups' worth of banner-free output over one group, so a green index run read exactly like
     the gate. The footer now hands this flag to a human, so it owes the same loud marking. */
  if (GROUP_INDICES && !groupFilter) {
    console.log('\n' + paint('▸ SCOPED RUN', C.yellow) + paint('  --group-index=' + [...GROUP_INDICES].join(',') + '  →  ' + groups.length + ' of ' + totalGroups + ' groups', C.dim));
    console.log(paint('  (dev convenience — NOT the canonical gate; run with no selection for the merge-gate pass)', C.dim));
  }
  if (groupFilter) {
    console.log('\n' + paint('▸ FILTERED RUN', C.yellow) + paint('  --group="' + groupFilter + '"  →  ' + groups.length + ' of ' + totalGroups + ' groups', C.dim));
    console.log(paint('  (dev convenience — NOT the canonical gate; run with no filter for the merge-gate pass)', C.dim));
    if (!groups.length) {
      console.log(paint('  ✗ filter matched ZERO groups — check the pattern', C.red));
      console.log(paint('    A title is not a pattern: --group= compiles each term as a regex, so parens, a plus or a dot', C.yellow));
      console.log(paint('    stop matching the title they came from, and a comma splits it into OR-terms. Address the group by', C.yellow));
      console.log(paint('    its declaration index instead — node tests/run-tests.mjs --list names every index.', C.yellow));
      process.exit(2);
    }
  }

  let pass = 0,
    fail = 0,
    skip = 0,
    n = 0;
  /* ── PASSING assertions whose DETAIL reads as absence ─────────────────────────────────────────
     `T.ok(name, cond, detail)` prints `detail` on PASS as well as on failure, and authors write it
     as the FAILURE explanation. So a green run prints lines like "✓ the worker catch-fallback exists
     — catch block not found", which are correct and read as broken.
     WHY THIS MATTERS BEYOND TIDINESS: hunting VACUOUS gates by reading suite output is one of this
     repo's main defect-finding methods, and 255 such lines drown the one signal that would identify a
     genuinely vacuous assertion. Measured 2026-09-03 while chasing exactly that, and the chase cost a
     retraction.
     ⚠️ COUNTED AT RENDER, NOT SCANNED FROM SOURCE, and that is the whole design. Of 4189 `T.ok` call
     sites only 509 pass a LITERAL detail; 3680 are computed expressions and invisible to any static
     scan. A source-level gate would therefore police 12 % of the population while reporting on all of
     it — measuring a proxy, not the thing. The rendered string is the thing. */
  const ABSENCE_DETAIL = /\b(not found|no [a-z-]+ found|did the [a-z ]+ change shape)\b/i;
  let absenceOnPass = 0;
  const lines = [];
  const failures = []; // D3: collected for the tail recap
  for (const g of groups) {
    // skip-aware tally, mirroring Dex-Test-Suite.html's render-coverage ⊘ convention: a skipped
    // test counts as NEITHER pass nor fail, so a gitignored-input SKIP never reds the merge gate.
    const gskip = g.tests.filter((t) => t.skip).length;
    const gp = g.tests.filter((t) => t.pass && !t.skip).length;
    const gf = g.tests.length - gp - gskip;
    pass += gp;
    fail += gf;
    skip += gskip;
    n += g.tests.length;
    // QUIET (D3): print a group header only for FAILING groups; full run prints every header.
    if (!QUIET || gf) {
      lines.push(
        '\n' + paint('▸ ' + g.title, C.bold) + paint('  [' + g.tag + ']', C.dim) + '  ' + paint(gp + '/' + (g.tests.length - gskip) + (gskip ? ' · ' + gskip + '⊘' : ''), gf ? C.red : C.green)
      );
    }
    for (const t of g.tests) {
      if (!t.pass && !t.skip) failures.push({ group: g.title, name: t.name, detail: t.detail || '' });
      // QUIET (D3): only failing assertions get a line; the passing/skip tree is suppressed.
      if (QUIET && (t.pass || t.skip)) continue;
      const mk = t.skip ? paint('  ⊘', C.yellow) : t.pass ? paint('  ✓', C.green) : paint('  ✕', C.red);
      if (t.pass && !t.skip && t.detail && ABSENCE_DETAIL.test(String(t.detail))) absenceOnPass++;
      const detail = t.detail ? paint('  — ' + t.detail, t.skip ? C.yellow : t.pass ? C.dim : C.yellow) : '';
      lines.push(mk + ' ' + t.name + detail);
    }
  }
  if (lines.length) console.log(lines.join('\n'));

  // --timings: the slowest groups, and what they cost. This is how the CI shard count gets sized —
  // a shard can never be faster than its single slowest group, so that number is the real floor.
  if (SHOW_TIMINGS) {
    const timed = groups.filter((g) => g.ms != null).sort((a, b) => b.ms - a.ms);
    const totalMs = timed.reduce((a, g) => a + g.ms, 0);
    console.log('\n' + paint('▸ slowest groups', C.bold) + paint('  (' + (totalMs / 1000).toFixed(1) + ' s in ' + timed.length + ' groups)', C.dim));
    for (const g of timed.slice(0, 15)) {
      const pct = totalMs ? ((100 * g.ms) / totalMs).toFixed(1) : '0.0';
      console.log('  ' + String(g.ms).padStart(7) + ' ms  ' + paint((pct + '%').padStart(6), C.dim) + '  ' + g.title);
    }
  }

  /* ── SKIP BUDGET (G1) ──────────────────────────────────────────────────────────────────────
     A ⊘ is neither pass nor fail, so a leg that stops running does not red the gate — it just
     stops being checked, silently. Every skip must therefore be DECLARED in expected-skips.json.
     An undeclared skip is a FAILURE: shrinking the gate has to be a deliberate, reviewable act.
     Declared by NAME **and by REASON**: an entry carries a `detail` substring of the text the leg
     hands T.skip, so a leg that keeps its name and skips for something new reds as `reason-drift`.
     Shard-safe — it judges only the groups that ran in this process. */
  const { violations: skipViolations, counted: skipCounted } = auditSkips(groups, EXPECTED_SKIPS.allow || []);
  if (skipViolations.length) {
    fail += skipViolations.length;
    console.log('\n' + paint('▸ SKIP BUDGET — ' + skipViolations.length + ' UNDECLARED skip(s)', C.red));
    console.log(paint('  A skip is neither pass nor fail: this leg stopped being checked and the gate would still be green.', C.dim));
    for (const v of skipViolations)
      console.log(paint('  ✕ ', C.red) + '[' + v.group + '] ' + v.test + (v.kind ? paint('  (' + v.kind + ')', C.dim) : '') + (v.detail ? paint('  — ' + v.detail, C.yellow) : ''));
    console.log(paint('  → If this skip is intended, declare it in tests/expected-skips.json (and justify it — you are shrinking the gate).', C.yellow));
  }

  /* ── UNDECIDED GROUPS ─────────────────────────────────────────────────────────────────────
     A group with no assertions decided nothing: the object calls it UNKNOWN, and UNKNOWN is never
     green. The tally above counts a failing ASSERTION, so a group gutted to an early return added
     nothing to it and the run exited 0 (residue
     2026-11-08-a-zero-assertion-group-reads-unknown-and-exits-0, measured by Muse in a filtered run,
     under --jobs, and in the CI shard shape --shard=3/6). Counted into `fail` exactly as the skip
     budget is, so the footer and the exit code say the same thing. */
  const undecided = undecidedChildren(verdict);
  if (undecided.length) {
    fail += undecided.length;
    console.log('\n' + paint('▸ UNDECIDED — ' + undecided.length + ' group(s) emitted ZERO assertions', C.red));
    console.log(paint('  A group that decided nothing is not a pass: it stopped being a gate, and the object reads UNKNOWN.', C.dim));
    for (const c of undecided.slice(0, 10)) console.log(paint('  ✕ ', C.red) + c.name + paint('  — ' + c.status, C.yellow));
    if (undecided.length > 10) console.log(paint('    … and ' + (undecided.length - 10) + ' more', C.dim));
    console.log(paint('  → A leg that cannot run owes a DECLARED skip (tests/expected-skips.json), never an empty group body.', C.yellow));
  }

  /* ── LATE DECLARATION ─────────────────────────────────────────────────────────────────────
     A group the `--list` inventory cannot see is in no shard, so CI's six shards all go green having
     never run it. Counted into `fail` exactly as the skip budget and the undecided groups are, so the
     footer, the object and the exit code say one thing. */
  if (lateViolations.length) {
    fail += lateViolations.length;
    console.log('\n' + paint('▸ LATE DECLARATION — ' + lateViolations.length + ' finding(s): a group the --list inventory cannot see', C.red));
    console.log(paint('  Every shard plans from that inventory, so such a group runs in NO shard and the union gate stays green.', C.dim));
    for (const v of lateViolations) console.log(paint('  ✕ ', C.red) + v);
    console.log(paint('  → Declare every group at the top level of runDexTests (tests/dex-tests.js), never inside another group body.', C.yellow));
  }

  /* ── COVERAGE (G1) ────────────────────────────────────────────────────────────────────────
     Say out loud what this run did NOT verify. The whole G1 finding is that CI silently ran a
     weaker gate than local for want of one line of output. */
  if (skipCounted['corpus-absent']) {
    console.log(
      '\n' +
        paint('▸ COVERAGE — ' + skipCounted['corpus-absent'] + ' leg(s) NOT verified: the raw recording is absent', C.yellow) +
        paint(
          '\n  uploads/ raw recordings are gitignored, so a fresh clone (CI, or a worktree) cannot run them —' +
            '\n  including the real-recording equivalence legs (the GATE-C surface). This run is NOT the full gate.' +
            '\n  → Point DEX_UPLOADS=<path> at a real corpus to actually run them.',
          C.dim
        )
    );
  }

  /* ── FAILURES recap (D3 · EFFICIENCY-AUDIT-FINDINGS-2026-07-12) ────────────────────────────────
     A red run otherwise names each failure ONCE, deep in a ~169 KB log — `| tail` sees only the
     count. Recap every failure at the tail: group ▸ assertion ▸ detail, then the exact --group
     re-run line per failing group, so the actionable read is < 1 KB regardless of suite size. */
  if (failures.length) {
    console.log('\n' + paint('▸ FAILURES (' + failures.length + ')', C.red));
    for (const f of failures) {
      console.log(paint('  ✕ ', C.red) + paint('[' + f.group + ']', C.bold) + ' ' + f.name + (f.detail ? paint('  — ' + f.detail, C.yellow) : ''));
    }
    /* ADDRESS THE GROUP BY ITS DECLARATION INDEX, not by its title (residue
       2026-11-02-the-failing-group-rerun-line-cannot-rerun-a-third-of-the-groups). `--group=` compiles
       each term as a regex and only falls back to a substring when that regex THROWS, so 265 of the
       867 titles stop matching themselves: parens, a plus, a dot, or a comma that splits the title
       into OR-terms. The runner refuses a zero-match filter, so the pasted line cost a whole cycle.
       `--group-index=` is what `--list` emits and what the shard planner already selects on. A title
       the inventory cannot address falls back to the old form rather than going unsaid. */
    const failGroups = [...new Set(failures.map((f) => f.group))];
    const rerun = dexRerunIndices(failGroups, groups);
    console.log(paint('  → re-run just the failing group(s):', C.dim));
    if (rerun.indices.length) {
      console.log(paint('      node tests/run-tests.mjs --group-index=' + rerun.indices.join(','), C.cyan));
      for (const i of rerun.indices) {
        const g = groups.find((x) => x.index === i);
        console.log(paint('        ' + String(i).padStart(4) + '  ' + (g ? g.title : '?'), C.dim));
      }
    }
    for (const gt of rerun.unresolved) {
      console.log(paint('      node tests/run-tests.mjs --group=' + JSON.stringify(gt), C.cyan) + paint("   (no declaration index — this group was not in this run's inventory)", C.yellow));
    }
  }

  // TAP-ish footer for CI log parsers
  console.log('\n' + paint('1..' + n, C.dim));
  const summary = fail
    ? paint('✕ ' + fail + ' failing', C.red) + paint('  ·  ' + pass + ' passing', C.dim) + (skip ? paint('  ·  ' + skip + ' skipped', C.yellow) : '')
    : paint('✓ all ' + pass + ' assertions passed', C.green) + (skip ? paint('  ·  ' + skip + ' skipped', C.yellow) : '');
  console.log(
    paint('Tepna test suite', C.cyan) +
      '  ' +
      summary +
      paint('  (' + groups.length + ' groups)', C.dim) +
      (groupFilter ? paint('  [FILTERED — not the full gate]', C.yellow) : GROUP_INDICES ? paint('  [SCOPED — not the full gate]', C.yellow) : '') +
      (FIRST_FOLDER_ONLY ? paint('  [FIRST FOLDER ONLY — not the full gate]', C.yellow) : '')
  );
  /* §3d — the object's one-line reading, so the human lane cannot say "all green" without it. The
     object itself is on stdout under --json; the exit code below is unchanged. */
  if (verdict) {
    const p = verdict.population;
    console.log(
      paint(
        `  tepna.verdict/1: ${verdict.status}  ·  ${p.checked} checked / ${p.eligible} eligible / ${p.excluded} excluded${verdict.result && verdict.result.filtered ? '  ·  FILTERED (' + verdict.result.excludedBy + ') — not the gate' : ''}`,
        verdict.status === 'PASS' ? C.green : verdict.status === 'FAIL' ? C.red : C.yellow
      ) + (verdict.reason ? paint('  — ' + verdict.reason.slice(0, 200), C.dim) : '')
    );
  }
  /* PUBLISH THE DEBT, then RATCHET it. Printing the count is what makes the number falsifiable —
     a cap with no visible measurement is a claim. The cap is the count as measured on a full green
     run; it may only ever go DOWN, and lowering it when the debt shrinks is the point. A run that
     covers only some groups (a shard, a --group filter) sees fewer and must not red on that, so the
     ratchet applies to a FULL run only. */
  if (absenceOnPass) {
    console.log(
      paint('  ' + absenceOnPass + ' passing assertion(s) print an absence-shaped detail', C.dim) +
        paint('  — green output that reads as broken; see residue 2026-09-03-pass-detail-reads-as-absence', C.dim)
    );
  }
  // exitCode, not process.exit() — stdout is async to a PIPE, and CI captures stdout through one, so
  // exiting immediately after printing the full report can truncate its tail (incl. the summary line).
  process.exitCode = fail ? 1 : 0;
}

main();
