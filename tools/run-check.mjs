// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * tools/run-check.mjs — Tepna
 *
 * `npm run check` used to be a 16-step `&&` chain. That is fine when a step fails on its merits and
 * useless when one fails for an unrelated reason: the shell stops, npm prints the failure, and the
 * TEN steps after it never execute — silently. Nothing in the output says which ones, so the run
 * reads as "the gate failed" when the honest reading is "one step failed and ten were never asked".
 *
 * Measured 2026-09-05 (residue `2026-09-05-check-chain-aborts-on-load-timeout`): under load 26.74 on
 * a shared box, step 6 `test:tools` timed out `dsp-review-qwen.mjs` at 120 s — a selftest that takes
 * 6.7 s and reports `21 ok, 0 failed` when run alone. The chain aborted there, so `lint`, `test:par`
 * (the whole suite), `build:check` and seven others never ran. Splitting the chain by hand is what
 * then surfaced `verify:tools-index` as genuinely RED — on `origin/main` as well — which the abort
 * had been hiding behind a timeout. That is CLAUDE.md §4b one level up: a check that reported a
 * verdict about what it never examined.
 *
 * So this runner executes the same steps in the same order and NAMES every step a run did not ask.
 *
 * IT CONTINUES PAST A FAILURE (owner, 2026-11-17: "do #3", the unit `checkall`). One run used to
 * show only the FIRST red: a fix, then a 20-minute re-run, then the next red. Measured 2026-11-17 on
 * a GlucoDex unit: step 46 `verify:analysis` red, and steps 47 to 71 never ran, so step 68
 * `verify:fixture-currency` surfaced only on the second run. Now every step whose prerequisites
 * passed runs, and the summary names every failure with its exit code. The exit code is the FIRST
 * failure's, as before. `--fail-fast` keeps the old abort for a caller that wants it.
 *
 * A step that needs an earlier step green declares it in STEP_DEPENDS. When a prerequisite fails or
 * is skipped, the dependent step does not run, and the summary names it with the prerequisite that
 * blocked it. The map is EMPTY by measurement on 2026-11-17: every STEPS entry is a `--check`, a
 * `--selftest` or a read-only scan, and none of them reads a file another step writes. The two
 * shard verifiers read the group inventory (`run-tests --list`), never a `test:par` run. The
 * old header named `build:check` after the builders as a dependency, but no builder is a step.
 *
 * ⚠️ STEPS IS THE SINGLE SOURCE OF ORDER. The `&&` chain is gone from package.json on purpose: two
 * copies of an ordered list is a drift bug waiting to happen, and there is no gate that could
 * compare them once `check` calls this file. The selftest asserts every name here resolves to a real
 * npm script, so a typo fails loudly instead of silently never running.
 *
 * THE STEP `verify:fixture-currency` IS BLOCKING HERE AND INFORMATIONAL IN CI, DELIBERATELY. (It is
 * named, not numbered: the list below grows, and a comment naming a position goes stale with nothing
 * reading it.) The comparison it runs — each fixture's `verifiedUnder` against the `computeHash` of
 * the bundle on disk — is `tools/verify-fixtures.mjs --check`, and it has run in `tests.yml` under
 * `continue-on-error: true` all along, because an outside contributor has no corpus to FIX a red
 * with. Measured 2026-10-13 on #3543 (residue
 * `2026-10-27-the-ci-fixture-currency-step-reported-to-nobody`): an edit to `dex-export.js`
 * moved the compute closure of eight bundles, CI printed all 19 fixtures by name as UNVERIFIED, and
 * the `tests` run still concluded `success` — so `gh pr checks` read 25 pass and no reviewer saw it.
 * The one party who HAS the corpus is the author, and the author's gate is this file, which never
 * ran the check at all. So the detector stays where it was and gains the one reader who can act.
 *
 *   node tools/run-check.mjs             # the gate
 *   node tools/run-check.mjs --list      # print the ordered steps, run nothing
 *   node tools/run-check.mjs --fail-fast # stop at the first red, and name every step not run
 *   node tools/run-check.mjs --json      # the gate, plus ONE tepna.verdict/1 object on stdout (log → stderr)
 *   node tools/run-check.mjs --steps=typecheck,lint   # a DECLARED subset — the object is `filtered`
 *   node tools/run-check.mjs --verdict-sample         # the object over a scratch step list, no gate run
 *   node tools/run-check.mjs --selftest
 *
 * RUN IT FROM THE CHECKOUT YOU MEAN. Every step is `npm run <step>` with `cwd: ROOT`, and `ROOT` used
 * to come from `import.meta.url` alone, so `node <other checkout>/tools/run-check.mjs` from a worktree
 * ran all 50 steps against the OTHER tree and then reported the result as this one's. `judgeRoot`
 * (tools/write-root.mjs) now resolves the tree inside the CLI block and refuses a disagreement with
 * exit 2. Residue `2026-11-05-verdict-gates-still-judge-the-checkout-they-live-in`, whose own
 * measurement hid this file: it reached 49 sites by also requiring the literal word `git`, and this
 * one hands its root to npm.
 *
 * VERDICT — the first RUNNER adopter of VERDICT-CONTRACT §3d. The object is a projection of what this
 * file already computes (ran · notRun · failedIdx · each child's exit code) through the shared
 * aggregation `aggregateChildren` (tools/verdict-emit.mjs): population = the steps (eligible = STEPS,
 * checked = ran to an exit, excluded = never asked after an abort + a `--steps=` exclusion); status by
 * precedence FAIL > SHORTFALL > UNKNOWN > PASS. ⚠️ EVERY STEP IS STILL AN EXIT CODE, so on a real run a
 * green step is UNKNOWN BY PROVENANCE and the run-level object reads **UNKNOWN** until the steps adopt —
 * that is the point (§3d: a runner can never read greener than its least-adopted child); a red step is
 * FAIL. The EXIT CODE STAYS: the shell and CI keep reading process.exit until the consumer switches.
 *
 * DIFF-SCOPED STEPS — THE SUMMARY NAMES THEM NOW. Nine of the steps below pass `--base origin/main`,
 * so they diff two COMMITTED trees and read `origin/main..HEAD`. An uncommitted change is not in
 * HEAD, so a run over a dirty tree examines none of the new lines and still ends `all 72 steps
 * passed`. Measured 2026-10-18 (#3646): 38 steps green over the finished tree, twice, and the first
 * commit then redded `verify:xss-sink` on two `innerHTML` sinks that unit had introduced. Step 1
 * `gate:subject` already names the dirty tree, 71 steps earlier, so the run HELD the answer and the
 * summary dropped it — §4b one level up, like the abort this file exists for. `renderScopeNote`
 * repeats the subject under the verdict and names each scoped step whose range held no added lines.
 * THE SCOPED SET IS READ FROM package.json BY THE `--base` FLAG, never listed here: a second copy of
 * an ordered list is the drift bug the STEPS warning above records. It is a REPORTER, not a gate —
 * no status, no exit code, and silence when those steps did read your work, because a reporter that
 * fires on every run is switched off within a day (`gate-subject.mjs` records that reasoning for its
 * own fail-open). Residue `2026-11-22-nine-check-steps-read-a-range-a-dirty-tree-has-not-written`.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregateChildren, makeVerdict } from './verdict-emit.mjs';
import { checkArgv, isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { describeSubject, formatSubject } from './gate-subject.mjs';
import { declaresSelftest } from './selftest-all.mjs';
import { WriteRootRefusal, judgeRoot, verdictRefusalReason } from './write-root.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/* THE DEFAULT ONLY. It serves `--list`, `--verdict-sample`, the selftest and a library import, which
   all examine no tree. A real run replaces it with the checkout it was RUN FROM — see the CLI block. */
let ROOT = join(HERE, '..');

/* Order matters and is the chain's own: cheap/fast first so a one-line type error is caught before
   anything spends minutes (CLAUDE.md §🔏 "FORMAT BEFORE YOU BUNDLE"). */
export const STEPS = [
  'gate:subject',
  'typecheck',
  'verify:build-first',
  'verify:commit-shape',
  'verify:residue-ids',
  'verify:residue-claims',
  'verify:residue-citations',
  'verify:residue-cite-drift',
  'verify:residue-cite-delta',
  'verify:detector-advisory',
  'verify:bus-conf-provenance',
  'verify:git-env-selftests',
  'verify:sidecar-census',
  'verify:defect-pins',
  'verify:survivor-ratchet',
  'verify:flag-exit',
  'verify:flag-drive',
  'verify:absence',
  'verify:seals',
  'verify:port-parity',
  'verify:consensus-polarity',
  'verify:hook-contract',
  'test:tools',
  'lint',
  'verify:shellcheck',
  'verify:shellcheck-logic',
  'verify:pre-statement-stamp-logic',
  'verify:copied-bodies-logic',
  'test:par',
  'verify:shard-union',
  'verify:shard-union-logic',
  'verify:auto-jobs-logic',
  'verify:shard-timings',
  'verify:shard-timings-logic',
  'verify:no-names',
  'verify:integrator-surface',
  'test:build-core',
  'test:trio-anchor',
  'test:fold-provenance',
  'test:trio-fold-clock',
  'test:trio-fold-validity',
  'test:trio-fold-export',
  'test:cpap-oxy-couple',
  'test:glucodex-battery',
  'test:trio-fold-merge',
  'test:trio-fold-flush',
  'test:read-lines-bounded',
  'test:verdict-parity',
  'test:release-readme-stamp',
  'test:seqnet-port',
  'test:make-eeg-stage-net',
  'test:stage-lab-core',
  'test:oxydex-stager',
  'test:ecgdex-stager',
  'test:hypno-export',
  'test:reconcile',
  'build:check',
  'verify:analysis',
  'verify:docs',
  'verify:codegen',
  'verify:tools-index',
  'verify:workflow-timeouts',
  'verify:required-contexts',
  'verify:ci-step-parity',
  'verify:no-network-surface',
  'verify:absence-regression',
  'verify:absence-backlog',
  'verify:astgrep',
  'verify:xss-sink',
  'verify:docs-constants',
  'verify:brief-header-claims',
  'verify:brief-verified-by',
  'verify:paper-references',
  'verify:paper-claim-markers',
  'verify:record-privacy',
  'verify:module-carriers',
  'verify:trio-cache',
  'verify:edge-settle',
  'verify:ecg-night-pair',
  'verify:pr-compliance',
  'verify:verdict-adoption',
  'verify:write-root-adoption',
  'verify:manifest',
  'verify:manifest-logic',
  'verify:fixture-currency',
  'verify:check-dex-logic',
  'verify:browser-gate-selftest',
  'verify:page-export-legs',
  'test:hooks'
];

/* ── THE REVERSE DIRECTION ─────────────────────────────────────────────────────────────────────
   The selftest below asserts that every STEPS entry resolves to a real npm script, which catches a
   typo. It cannot catch the opposite: a gate script that `package.json` DECLARES and STEPS OMITS.
   Such a script runs in no `npm run check`, reds nothing, and reads as covered because its name
   sits in `package.json` beside the ones that do run. Residue
   `2026-11-07-run-check-misses-a-verify-script-absent-from-steps`, logged from Muse's hunt.

   A gate script is one the suite entry point owns: the `verify:` family plus `build:check`. The
   other families are deliberately outside this runner — `test:` steps appear in STEPS by their own
   names, and `gates:browser`, `pseudo:check` or `release` are not part of the unattended gate.
   `verify:browser-gate-selftest` IS: it runs `tests/browser-gates.mjs --selftest`, which launches
   no browser and needs no server, so the browser gate's own decision logic — its verdict aggregation
   and its skip budget — is judged here while the lane itself stays a CI job. Nothing ran that
   selftest before 2026-11-10, so the budget it guards would have been a number nobody tested.
   The step carried the name `verify:browser-gate-logic` until 2026-11-12. Three sessions read that
   name inside a green step list and heard browser coverage in one night, so `-selftest` now says
   in the name what the step judges. A green round here still proves nothing about the browser
   realm; only the `browser-gates` CI job or `npm run gates:browser:local` reaches it.
   An omission that is DELIBERATE goes in STEPS_EXEMPT with its reason written here. The set is
   empty today, because every declared gate script is in STEPS. A count stood here and no gate read
   it, so two diffs in one day each corrected it by one and it still went stale:
   `gateScriptsMissingFromSteps` computes the only number that decides anything. */
export const GATE_SCRIPT_RE = /^(?:verify:|build:check$)/;
export const STEPS_EXEMPT = new Set([]);

/* STEP -> the earlier steps it needs GREEN. Empty by measurement (see the header). The selftest
   requires every key and every prerequisite to be a STEPS entry, and every prerequisite to come
   BEFORE its dependent, so a declaration can never point at a step that has not run yet. */
export const STEP_DEPENDS = Object.freeze({});

/** The prerequisites of `step` that failed or were blocked, in declaration order. Pure. */
export function blockedBy(step, depends, bad) {
  return (depends[step] || []).filter((d) => bad.has(d));
}

/** Declarations that break the ordering rule. Sorted, so the failure message is stable. Pure. */
export function badDependencies(steps = STEPS, depends = STEP_DEPENDS) {
  const out = [];
  for (const [k, deps] of Object.entries(depends)) {
    if (!steps.includes(k)) out.push(`${k}: not a step`);
    for (const d of deps) {
      if (!steps.includes(d)) out.push(`${k} -> ${d}: not a step`);
      else if (steps.includes(k) && steps.indexOf(d) >= steps.indexOf(k)) out.push(`${k} -> ${d}: prerequisite does not come first`);
    }
  }
  return out.sort();
}

/** Gate scripts that `scripts` declares, STEPS omits, and no exemption excuses. Sorted, so the
    failure message is stable. Pure, so the selftest can plant one. */
export function gateScriptsMissingFromSteps(scripts = {}, steps = STEPS, exempt = STEPS_EXEMPT) {
  const inSteps = new Set(steps);
  return Object.keys(scripts)
    .filter((s) => GATE_SCRIPT_RE.test(s) && !inSteps.has(s) && !exempt.has(s))
    .sort();
}

/* ── THE THIRD DIRECTION ────────────────────────────────────────────────────────────
   Both legs above read the SCRIPT list. One asks whether every STEPS name is a real script; the
   other asks whether every gate script is a step. Neither reads `tests/`. So a file there can
   declare a `--selftest` handler that NO script passes the flag to, and both legs stay green.

   Measured 2026-11-10 on `0cdc9211c`: six files under `tests/` declared a handler, and
   `tests/check-dex.mjs`, `tests/verify-manifest.mjs` and `tests/verify-shard-timings.mjs` ran only
   WITHOUT the flag, so their 33 assertions decided nothing. Each of those three files IS a gate,
   and its selftest is what proves the gate's own verdict logic. Residue
   `2026-11-10-three-tests-mjs-selftests-run-under-no-loop-and-no-script`.

   `tools/` needs no such leg. `tools/selftest-all.mjs` globs `tools/*.mjs` for the
   handler and runs every hit. It is a STEPS entry, and CI's "Analysis-tool selftests" step runs the
   same command behind a grow-only count. Nothing globs `tests/`, because each file there is its
   own gate and carries its own npm name, so the wiring is per file and a glob would hide it again.

   The declaration reader is `declaresSelftest` from `tools/selftest-all.mjs`. One reader, so a
   usage comment cannot enrol a file here while a near miss drops it there. */
export const SELFTEST_EXEMPT = new Set([]);

/** Paths under `tests/` that declare a `--selftest` handler which no npm script passes
    `--selftest` to. Takes the declaring paths, so the caller owns the directory read. Sorted, so
    the failure message is stable. Pure, so the selftest can plant one. */
export function selftestsRunByNoScript(declaring = [], scripts = {}, exempt = SELFTEST_EXEMPT) {
  const flagged = Object.values(scripts).filter((c) => typeof c === 'string' && c.includes('--selftest'));
  return declaring.filter((f) => !exempt.has(f) && !flagged.some((c) => c.includes(f))).sort();
}

/** The declaring population under `tests/`, as `tests/<file>` paths. A path, not a bare name, so a
    same-named file in another directory cannot satisfy the match. */
export function declaringTests(dir = join(ROOT, 'tests')) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.mjs'))
    .filter((f) => declaresSelftest(readFileSync(join(dir, f), 'utf8')))
    .map((f) => 'tests/' + f)
    .sort();
}

/* The real executor. Exported so the selftest can prove the default path is THIS and not a stub —
   an injected collaborator and an injected no-op are the same syntax, and only one of them means
   the caller is wired up. */
export function defaultExec(step, { toStderr = false } = {}) {
  /* Under --json stdout carries ONE object and nothing else, so the children write to stderr. */
  /* `run-step.mjs` runs `npm run <step>` in a group of its own and stops that group when this process ends. A
     handler here would not run: `spawnSync` blocks the event loop for as long as the step takes. */
  const r = spawnSync(process.execPath, [join(HERE, 'run-step.mjs'), String(process.pid), step], { cwd: ROOT, stdio: toStderr ? [0, 2, 2] : 'inherit', encoding: 'utf8' });
  return { code: r.status == null ? 1 : r.status };
}

/* Pure: given the step list and the index that failed, what did NOT run. Separated from execution so
   the reporting can be tested without spending 20 minutes of gate to produce one failure. */
export function planAfterFailure(steps, failedIdx) {
  if (failedIdx < 0 || failedIdx >= steps.length) return { failed: null, ran: steps.slice(), notRun: [] };
  return {
    failed: steps[failedIdx],
    ran: steps.slice(0, failedIdx),
    notRun: steps.slice(failedIdx + 1)
  };
}

export function renderAbort(steps, failedIdx, code) {
  const p = planAfterFailure(steps, failedIdx);
  const lines = [];
  lines.push(`\n✗ check FAILED at step ${failedIdx + 1}/${steps.length} — ${p.failed} (exit ${code})`);
  if (p.notRun.length) {
    lines.push(
      `⚠ ${p.notRun.length} step(s) NOT RUN — this run says NOTHING about them, pass or fail:`,
      '    ' + p.notRun.join(' · '),
      '  Re-run them individually before concluding the tree is green:',
      '    ' + p.notRun.map((s) => `npm run ${s}`).join(' ; ')
    );
  } else {
    lines.push('  (it was the last step — every other step ran)');
  }
  return lines.join('\n');
}

/* The summary of a run that continued. Pure: `failures` is [{ name, idx, code }], `blocked` maps a
   skipped step to the prerequisites that stopped it. */
export function renderSummary(steps, failures, blocked) {
  const lines = [];
  const skipped = Object.keys(blocked);
  lines.push(`\n✗ check FAILED — ${failures.length} of ${steps.length} step(s) red:`);
  for (const f of failures) lines.push(`    step ${f.idx + 1}/${steps.length} ${f.name} (exit ${f.code})`);
  if (skipped.length) {
    lines.push(`⚠ ${skipped.length} step(s) NOT RUN, because a prerequisite failed — this run says NOTHING about them:`);
    for (const s of skipped) lines.push(`    ${s}  (needs ${blocked[s].join(', ')})`);
  } else {
    lines.push(`  Every other step ran: ${steps.length - failures.length} green.`);
  }
  lines.push('  Re-run the red steps alone after a fix:', '    ' + failures.map((f) => `npm run ${f.name}`).join(' ; '));
  return lines.join('\n');
}

/* ── WHAT THE DIFF-SCOPED STEPS ACTUALLY READ ──────────────────────────────────────────────────────
   Nine of the steps above do not scan the tree: they diff a COMMITTED RANGE (`--base origin/main`),
   so they read `origin/main..HEAD` and never the file you edited a minute ago. Step 1 `gate:subject`
   already names the dirty tree, 71 lines of output earlier, and then the last line of a green run
   says `all 72 steps passed` — which is true of the tree for 63 of them and true of nothing at all
   for the other nine. Measured 2026-10-18 (#3646): 38 steps green over an uncommitted tree, and the
   commit then redded `verify:xss-sink` on two `innerHTML` sinks that unit had just written.

   So the summary repeats the subject and names the scoped steps whose range held no added lines.
   Residue `2026-11-22-nine-check-steps-read-a-range-a-dirty-tree-has-not-written`. */

/** Which steps diff a committed range, read from each step's OWN npm script text. */
export function diffScopedSteps(scripts, steps = STEPS) {
  const out = [];
  for (const name of steps) {
    /* `--base <ref>` and `--base=<ref>`. `--baseline` is a DIFFERENT flag (`pseudo:check` passes a
       mutation baseline file, not a git ref), and the character class is what keeps it out. */
    const m = /--base[= ]([^\s"']+)/.exec(String((scripts || {})[name] || ''));
    if (m) out.push({ name, base: m[1] });
  }
  return out;
}

/* THE CODE A RUN EARNS, in one named place (report 425 A2, residue
   `2026-12-08-run-check-a-declared-step-subset-exits-zero-like-the-full-gate`). A `--steps=` subset
   that passed used to exit 0, the code of a full green, so a shell saw the gate where no gate ran.

   A SUBSET NEVER ANSWERED THE GATE'S QUESTION. The gate asks whether the whole tree passes every
   step; a declared subset examined a smaller question and answered that one. So it earns 2, the code
   `tools/verdict-exit.mjs` gives a run that could not look, rather than the 1 of a measured failure.
   The green line above says the same thing in words.

   A FAIL OUTRANKS THE SUBSET, as the shared map requires: a red step inside a subset is a real
   finding, so its own code reaches the caller. The unfiltered gate keeps 0 and 1 exactly as the
   shell and CI read them today (§3d). */
export function runExit(r, { declaredExcluded = [] } = {}) {
  if (!r || !r.ok) return (r && r.code) || 1;
  return declaredExcluded.length ? 2 : 0;
}

/** `git diff --numstat` → `{ added, paths }`. Pure, so the binary row can be planted. */
export function parseNumstat(text) {
  let added = 0;
  const paths = [];
  for (const row of String(text || '').split('\n')) {
    if (!row.trim()) continue;
    const cols = row.split('\t');
    /* A BINARY file is `-\t-\t<path>`. The dash is not a zero: it means "not counted in lines",
       and the path was still examined — so it counts as seen and adds nothing. */
    const n = Number.parseInt(cols[0], 10);
    if (Number.isFinite(n)) added += n;
    const p = cols[cols.length - 1];
    if (p) paths.push(p);
  }
  return { added, paths };
}

/* Pure. `subject` is gate-subject's own reader; `scoped` is diffScopedSteps; `ranges` is one
   `{ base, resolved, added, paths }` per distinct base.

   IT STAYS SILENT WHEN THE SCOPED STEPS DID READ YOUR WORK — a reporter that fires on every run is
   switched off within a day, which is the reasoning `gate-subject.mjs` records for its own fail-open.
   A dirty path the range already holds is therefore not named: those steps diffed an older version
   of that path, and step 1 has already said the tree is dirty. Untracked paths are named only when
   the note fires for another reason, because a checkout nearly always carries some. */
export function renderScopeNote({ steps = STEPS, subject, scoped, ranges }) {
  if (!subject || !scoped || !scoped.length) return '';
  const byBase = new Map((ranges || []).map((r) => [r.base, r]));
  const out = [];
  for (const base of [...new Set(scoped.map((s) => s.base))]) {
    const names = scoped.filter((s) => s.base === base).map((s) => s.name);
    const r = byBase.get(base) || { resolved: false, added: 0, paths: [] };
    const held = new Set(r.paths || []);
    const unseen = subject.clean ? [] : (subject.tracked || []).filter((p) => !held.has(p));
    if (r.resolved && r.added > 0 && !unseen.length && !subject.unread) continue;
    out.push(`⚠ ${names.length} of ${steps.length} step(s) read the COMMITTED RANGE ${base}..HEAD, never this tree:`);
    /* Shrike 425 A1: a refused `git status` is not a clean tree. The note says the tree is unread. */
    if (subject.unread) out.push(`    ${subject.unread}, so whether this tree holds uncommitted work is UNKNOWN`);
    else for (const l of formatSubject(subject)) out.push('  ' + l);
    if (!r.resolved) {
      out.push(`    ${base} does NOT resolve here, so what these steps examined is UNKNOWN, not green`);
    } else if (r.added === 0) {
      out.push(`    the range holds 0 added line(s) over ${(r.paths || []).length} path(s) — these steps read none of your new lines`);
    }
    if (unseen.length) {
      out.push(`    ${unseen.length} uncommitted tracked path(s) absent from the range, so no step below read them:`);
      for (const p of unseen.slice(0, 12)) out.push(`      ${p}`);
      if (unseen.length > 12) out.push(`      … and ${unseen.length - 12} more`);
    }
    if (subject.untrackedCount) {
      out.push(`    … plus ${subject.untrackedCount} untracked path(s), which no committed range can hold`);
    }
    out.push(`    scoped steps: ${names.join(' · ')}`);
    out.push(`  Commit, then re-run them: ${names.map((n) => `npm run ${n}`).join(' ; ')}`);
  }
  return out.join('\n');
}

/* THE READ SITS IN A FUNCTION BODY ON PURPOSE. A module-scope `readFileSync` below a flag's exit is
   what `tools/flag-exit-scan.mjs` counts as a risk — an importer, or a `--selftest` run, reaches a
   side effect the flag was supposed to preempt. The first draft of this note read package.json in
   the CLI block itself and joined that census (step 15, the ratchet, threshold 0 NEW tools). */
function readScripts(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts || {};
  } catch {
    /* The note is a reporter: an unreadable package.json names no scoped step, and reds nothing. */
    return {};
  }
}

/* IMPURE, and only the CLI block calls it: it asks git about the range the scoped steps diff. A base
   that does not resolve — no `origin/main` in a fresh or shallow clone — is reported as UNKNOWN
   scope, never as silence. A step reporting about what it never read is the whole defect here. */
function scopeFactsAt(base) {
  const r = spawnSync('git', ['-C', ROOT, 'diff', '--numstat', `${base}..HEAD`], { encoding: 'utf8' });
  if (r.status !== 0) return { base, resolved: false, added: 0, paths: [] };
  return { base, resolved: true, ...parseNumstat(String(r.stdout || '')) };
}

export function runAll(opts) {
  const o = opts || {};
  const steps = o.steps || STEPS;
  const exec = o.exec || defaultExec;
  const log = o.log || console.log;
  const depends = o.depends || STEP_DEPENDS;
  const failures = [];
  const blocked = {};
  const bad = new Set();
  const codes = {};
  const ran = [];
  for (let i = 0; i < steps.length; i++) {
    const why = blockedBy(steps[i], depends, bad);
    if (why.length) {
      blocked[steps[i]] = why;
      bad.add(steps[i]);
      log(`▸ [${i + 1}/${steps.length}] ${steps[i]} — NOT RUN, needs ${why.join(', ')}`);
      continue;
    }
    log(`▸ [${i + 1}/${steps.length}] ${steps[i]}`);
    const { code } = exec(steps[i]);
    codes[steps[i]] = code;
    ran.push(steps[i]);
    if (code === 0) continue;
    if (o.failFast) {
      const text = renderAbort(steps, i, code);
      log(text);
      if (o.scopeNote) log(o.scopeNote);
      return {
        ok: false,
        failedIdx: i,
        ...planAfterFailure(steps, i),
        failures: [{ name: steps[i], idx: i, code }],
        blocked,
        codes,
        text,
        scopeNote: o.scopeNote || '',
        code
      };
    }
    failures.push({ name: steps[i], idx: i, code });
    bad.add(steps[i]);
  }
  if (!failures.length) {
    /* Shrike 425 A1: when the scope note fires, the green line says so, so it never reads alone. */
    /* A DECLARED SUBSET NEVER WEARS THE GATE'S SENTENCE (report 425 A2). `✓ check — all N steps
       passed` is the line a reader and a `grep` each take for the whole gate, and a `--steps=` run
       earned that same line over as few as one step. The subset line drops the words `check` and
       `all`, names the eligible total beside the checked one, and states the code it leaves. */
    const excludedCount = (o.declaredExcluded || []).length;
    const green = excludedCount
      ? `\n✓ ${steps.length} of ${steps.length + excludedCount} DECLARED step(s) passed — a SUBSET, and NOT the gate, so this run exits 2`
      : `\n✓ check — all ${steps.length} steps passed`;
    log(`${green}${o.scopeNote ? ' — but the ⚠ note below names steps that did not read this tree' : ''}`);
    /* THE GREEN LINE IS THE ONE THAT OVERSTATES. 9 of the 72 steps diffed a committed range, so a
       dirty tree makes that sentence true of 63 of them and true of nothing for the other nine. */
    if (o.scopeNote) log(o.scopeNote);
    return { ok: true, failedIdx: -1, failed: null, ran, notRun: [], failures, blocked, codes, text: '', scopeNote: o.scopeNote || '', code: 0 };
  }
  const text = renderSummary(steps, failures, blocked);
  log(text);
  if (o.scopeNote) log(o.scopeNote);
  const first = failures[0];
  return {
    ok: false,
    failedIdx: first.idx,
    failed: first.name,
    ran,
    notRun: Object.keys(blocked),
    failures,
    blocked,
    codes,
    text,
    scopeNote: o.scopeNote || '',
    code: first.code
  };
}

/* ── the §3d object ───────────────────────────────────────────────────────────────────────────────
   `r` is runAll's result; `steps` the steps this invocation ran (the plan); `declaredExcluded` the
   STEPS a `--steps=` subset left out. `childVerdict(step)` may hand a child's own object (none of the
   steps emits one yet — the hook exists so the plants can prove every §3d table row, and so the day a
   step prints an object the runner can read it instead of the exit code). */
export function runVerdict(r, { steps = STEPS, declaredExcluded = [], excludedBy = null, codes = {}, childVerdict = null, commit, commitReason, at } = {}) {
  const children = steps.map((name) => {
    if (r.notRun.includes(name)) return { name, provenance: 'not-run' };
    const own = childVerdict ? childVerdict(name) : null;
    if (own && own.status) return { name, provenance: 'object', status: own.status };
    const own_code = r.codes && r.codes[name] != null ? r.codes[name] : codes[name];
    return { name, provenance: 'exit-code', code: name === r.failed ? r.code : own_code == null ? 0 : own_code };
  });
  const agg = aggregateChildren(children, { eligible: steps.length + declaredExcluded.length, declaredExcluded, excludedBy });
  return makeVerdict({
    gate: 'run-check',
    status: agg.status,
    population: agg.population,
    criterion: {
      name: 'children_failing (any FAIL ⇒ FAIL; SHORTFALL ⇒ SHORTFALL; an UNKNOWN or exit-code-only child, or an unplanned NOT_RUN, is never green; a declared exclusion is filtered)',
      threshold: 0,
      unit: 'failing children',
      direction: 'eq'
    },
    result: agg.result,
    evidence: children.filter((c) => c.provenance !== 'not-run').map((c) => `npm run ${c.name}`),
    reason: agg.reason,
    tool: 'tools/run-check.mjs',
    commit,
    commitReason,
    at
  });
}

/* A scratch step list, every step exit 0 — the honest shape of the first adopted runner: UNKNOWN by
   provenance over 5/5, no gate run, no code identity claimed. */
export function verdictSample() {
  const S = ['scratch:a', 'scratch:b', 'scratch:c', 'scratch:d', 'scratch:e'];
  const r = runAll({ steps: S, exec: () => ({ code: 0 }), log: () => {} });
  return runVerdict(r, { steps: S, commit: null, commitReason: '--verdict-sample: a scratch step list, no gate run, no code identity claimed', at: '2026-09-22T00:00:00Z' });
}

/* A REFUSAL OWES A VERDICT (§🧾). A run whose cwd and whose own copy do not resolve to one checkout
   examined no tree, so the object says `NOT_RUN` over zero children and carries `result: null`. The
   whole step list is the exclusion, which keeps `checked + excluded = eligible` true. */
export function refusalVerdict(reason, { at } = {}) {
  return makeVerdict({
    gate: 'run-check',
    status: 'NOT_RUN',
    population: { checked: 0, eligible: STEPS.length, excluded: STEPS.length },
    criterion: { name: 'children_failing', threshold: 0, unit: 'failing children', direction: 'eq' },
    result: null,
    evidence: ['tools/write-root.mjs'],
    reason,
    tool: 'tools/run-check.mjs',
    at
  });
}

const IS_MAIN = isCliEntry(import.meta.url);

/* AN UNKNOWN TOKEN REFUSES BEFORE THE FIRST STEP (Tern #24459). The entry looked for five flags and
   ignored each other token, so `--help` and `--step=lint` started all 86 steps. `argv-guard.mjs` judges
   each token except `--steps=`: it refuses the joined form, so the rule for that one flag stands here. */
const STEPS_FORM = '--steps=<step>,<step>';
// `valued` holds the FORM of the list, for the help lines only: no typed token is equal to it.
const CLI_SPEC = { valued: [STEPS_FORM], boolean: ['--list', '--fail-fast', '--json', '--verdict-sample', '--selftest'] };
const isStepsList = (tok) => tok.startsWith('--steps=');

/** @param {string[]} argv @returns {string | null} what is wrong with the use of `--steps`, or null */
function stepsRefusal(argv) {
  if (argv.includes('--steps')) return `--steps needs its list in the same token: ${STEPS_FORM}`;
  const lists = argv.filter(isStepsList);
  if (lists.length > 1) return '--steps= is given more than once, and only the first one would run';
  if (lists.length && !lists[0].slice('--steps='.length).split(',').filter(Boolean).length) return '--steps= names no step';
  return null;
}

/** @param {string[]} argv the tokens after the script path @returns {string | null} the refusal, or null */
export function argvRefusal(argv) {
  const steps = stepsRefusal(argv);
  if (steps) return steps;
  const rest = checkArgv(
    argv.filter((tok) => !isStepsList(tok)),
    CLI_SPEC
  );
  return rest.ok ? null : rest.reason;
}

if (IS_MAIN) {
  const steps = stepsRefusal(process.argv.slice(2));
  if (steps) {
    console.error(`✕ run-check: ${steps}. No step ran.\n  accepted: ${[...CLI_SPEC.boolean, ...CLI_SPEC.valued].join(' ')}`);
    process.exit(2);
  }
  refuseUnknownArgvOrExit(
    process.argv.slice(2).filter((tok) => !isStepsList(tok)),
    CLI_SPEC,
    { tool: 'run-check' }
  );
}

if (IS_MAIN && process.argv.includes('--selftest')) {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass++;
      console.log('  ✓ ' + name);
    } else {
      fail++;
      console.log('  ✗ ' + name + (detail ? '  — ' + detail : ''));
    }
  };

  /* THE PLANT, --fail-fast — force step 2 to fail and require the report to name steps 3..N. Without
     this the whole file could return an empty notRun list and every other assertion would still pass. */
  const S = ['a', 'b', 'c', 'd', 'e'];
  const planted = runAll({ steps: S, exec: (s) => ({ code: s === 'b' ? 3 : 0 }), log: () => {}, failFast: true });
  ok('plant · a failure at step 2 is reported as step 2', planted.failedIdx === 1 && planted.failed === 'b');
  ok('plant · steps 3..N are listed as NOT RUN', JSON.stringify(planted.notRun) === JSON.stringify(['c', 'd', 'e']), JSON.stringify(planted.notRun));
  ok(
    'plant · the rendered text NAMES each unrun step',
    ['c', 'd', 'e'].every((s) => planted.text.includes(s)),
    planted.text
  );
  ok('plant · it says how many were skipped', /3 step\(s\) NOT RUN/.test(planted.text), planted.text);
  ok('plant · the failing step exit code is propagated', planted.code === 3);
  ok('plant · steps before the failure are reported as ran', JSON.stringify(planted.ran) === JSON.stringify(['a']));

  /* ANTI-VACUITY — the same code on an all-green run must report NOTHING as unrun. If `notRun` were
     hardcoded or always-full, the assertions above would pass and this one would not. */
  const green = runAll({ steps: S, exec: () => ({ code: 0 }), log: () => {} });
  ok('control · an all-green run lists no unrun steps', green.ok && green.notRun.length === 0);
  ok('control · …and reports no failed step', green.failed === null && green.code === 0);

  /* A failure on the LAST step has nothing after it — the report must not claim otherwise. */
  const last = runAll({ steps: S, exec: (s) => ({ code: s === 'e' ? 1 : 0 }), log: () => {}, failFast: true });
  ok('edge · failing the last step lists zero unrun', last.notRun.length === 0 && /every other step ran/.test(last.text));

  /* THE DEFAULT CONTINUES — two planted reds, and every step still runs. */
  const execd = [];
  const two = runAll({ steps: S, exec: (s) => (execd.push(s), { code: s === 'b' ? 3 : s === 'd' ? 5 : 0 }), log: () => {} });
  ok('continue · every step runs past two reds', JSON.stringify(execd) === JSON.stringify(S), JSON.stringify(execd));
  ok(
    'continue · both failures are named with their exit codes',
    JSON.stringify(two.failures.map((f) => [f.name, f.code])) ===
      JSON.stringify([
        ['b', 3],
        ['d', 5]
      ])
  );
  ok('continue · the summary names both red steps', /2 of 5 step\(s\) red/.test(two.text) && /b \(exit 3\)/.test(two.text) && /d \(exit 5\)/.test(two.text), two.text);
  ok('continue · the exit code is the FIRST failure', two.code === 3 && two.failed === 'b' && !two.ok);
  ok('continue · no step is NOT RUN when nothing depends on a red', two.notRun.length === 0 && /Every other step ran: 3 green/.test(two.text), two.text);
  const vTwo = runVerdict(two, { steps: S, commit: null, commitReason: 'selftest', at: '2026-11-17T00:00:00Z' });
  ok('continue · the verdict is FAIL over 5 checked, with 2 failing children', vTwo.status === 'FAIL' && vTwo.result.fail === 2 && vTwo.population.checked === 5, JSON.stringify(vTwo.population));
  ok('continue · the verdict carries each red step exit code', JSON.stringify(vTwo.result.children.filter((c) => c.status === 'FAIL').map((c) => c.code)) === JSON.stringify([3, 5]));

  /* A DECLARED DEPENDENCY BLOCKS, AND THE BLOCK IS TRANSITIVE. */
  const execd2 = [];
  const dep = runAll({ steps: S, depends: { c: ['b'], e: ['c'] }, exec: (s) => (execd2.push(s), { code: s === 'b' ? 3 : 0 }), log: () => {} });
  ok('depends · a step whose prerequisite failed does not run', !execd2.includes('c') && !execd2.includes('e') && execd2.includes('d'), JSON.stringify(execd2));
  ok('depends · the block is named with its prerequisite', JSON.stringify(dep.blocked) === JSON.stringify({ c: ['b'], e: ['c'] }), JSON.stringify(dep.blocked));
  ok('depends · the summary says NOT RUN and names what blocked each', /2 step\(s\) NOT RUN/.test(dep.text) && /c {2}\(needs b\)/.test(dep.text), dep.text);
  const vDep = runVerdict(dep, { steps: S, commit: null, commitReason: 'selftest', at: '2026-11-17T00:00:00Z' });
  ok(
    'depends · blocked steps are NOT_RUN and EXCLUDED, never green',
    vDep.status === 'FAIL' && JSON.stringify(vDep.population) === JSON.stringify({ checked: 3, eligible: 5, excluded: 2 }),
    JSON.stringify(vDep.population)
  );
  const depGreen = runAll({ steps: S, depends: { c: ['b'] }, exec: () => ({ code: 0 }), log: () => {} });
  ok('control · a green prerequisite blocks nothing', depGreen.ok && depGreen.ran.length === 5);

  /* THE DECLARATION ITSELF — every name a step, every prerequisite earlier than its dependent. */
  ok('STEP_DEPENDS names only steps, each prerequisite first', badDependencies().length === 0, badDependencies().join('; '));
  ok('plant · a prerequisite AFTER its dependent is NAMED', JSON.stringify(badDependencies(S, { b: ['d'] })) === JSON.stringify(['b -> d: prerequisite does not come first']));
  ok('plant · an unknown name is NAMED', JSON.stringify(badDependencies(S, { z: ['a'] })) === JSON.stringify(['z: not a step']));

  /* NON-VACUITY OF THE STEP LIST — a typo'd name would never run and never be reported as missing,
     which is the same silence this tool exists to remove. Every step must be a real npm script. */
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const missing = STEPS.filter((s) => !pkg.scripts || !pkg.scripts[s]);
  ok('every STEPS entry resolves to a real npm script', missing.length === 0, 'missing: ' + missing.join(', '));
  ok('STEPS is non-empty and has no duplicates', STEPS.length > 0 && new Set(STEPS).size === STEPS.length);

  /* THE REVERSE LEG — a gate script declared in package.json and absent from STEPS runs in no
     `npm run check`. The forward leg above cannot see it, because it reads STEPS and never the
     script list. */
  const unrun = gateScriptsMissingFromSteps(pkg.scripts || {});
  ok('every declared gate script appears in STEPS (the reverse direction)', unrun.length === 0, 'declared but run by no step: ' + unrun.join(', '));
  ok(
    'plant · a declared verify: script absent from STEPS is NAMED',
    JSON.stringify(gateScriptsMissingFromSteps({ 'verify:docs': 'x', 'verify:__planted__': 'x', lint: 'x' }, ['verify:docs', 'lint'])) === JSON.stringify(['verify:__planted__'])
  );
  ok('plant · build:check absent from STEPS is NAMED', JSON.stringify(gateScriptsMissingFromSteps({ 'build:check': 'x' }, [])) === JSON.stringify(['build:check']));
  ok('control · a script outside the gate family is NOT named', gateScriptsMissingFromSteps({ release: 'x', 'pseudo:check': 'x', 'check:dex': 'x', 'test:par': 'x' }, []).length === 0);
  ok(
    'plant · an exempt name is withheld and its neighbour is still named',
    JSON.stringify(gateScriptsMissingFromSteps({ 'verify:a': 'x', 'verify:b': 'x' }, [], new Set(['verify:a']))) === JSON.stringify(['verify:b'])
  );
  /* A tripwire on the exemption itself: a stale exempt name would excuse a script nobody declares
     any more, so the first exemption written here is held to a real script. */
  const staleExempt = [...STEPS_EXEMPT].filter((s) => !(pkg.scripts && pkg.scripts[s]));
  ok('every STEPS_EXEMPT entry is still a declared script', staleExempt.length === 0, 'stale: ' + staleExempt.join(', '));

  /* THE THIRD LEG — a `tests/` selftest that no script passes `--selftest` to. The two legs above
     read the script list and never the directory, so neither one can see it. */
  const declaring = declaringTests();
  ok('the tests/ selftest population is non-empty, so this leg examined something', declaring.length > 0, 'declaring: ' + declaring.length);
  ok('the population reader finds the shard-union gate, which declares one by construction', declaring.includes('tests/verify-shard-union.mjs'), declaring.join(', '));
  const unflagged = selftestsRunByNoScript(declaring, pkg.scripts || {});
  ok('every tests/ selftest is run by a script that passes --selftest', unflagged.length === 0, 'declared but run by no script with the flag: ' + unflagged.join(', '));
  ok(
    'plant · a tests/ selftest a script runs WITHOUT the flag is NAMED',
    JSON.stringify(selftestsRunByNoScript(['tests/a.mjs', 'tests/b.mjs'], { 'verify:a': 'node tests/a.mjs --selftest', 'verify:b': 'node tests/b.mjs' })) === JSON.stringify(['tests/b.mjs'])
  );
  ok(
    'plant · a file no script names is NAMED, and an exempt neighbour is withheld',
    JSON.stringify(selftestsRunByNoScript(['tests/a.mjs', 'tests/b.mjs'], {}, new Set(['tests/a.mjs']))) === JSON.stringify(['tests/b.mjs'])
  );
  ok('control · a path match is whole, so tools/a.mjs does not satisfy tests/a.mjs', selftestsRunByNoScript(['tests/a.mjs'], { x: 'node tools/a.mjs --selftest' }).length === 1);
  ok('edge · an EMPTY population names nothing, so the non-vacuity leg above owns that case', selftestsRunByNoScript([], {}).length === 0);
  const staleSelftestExempt = [...SELFTEST_EXEMPT].filter((f) => !declaring.includes(f));
  ok('every SELFTEST_EXEMPT entry still declares a selftest', staleSelftestExempt.length === 0, 'stale: ' + staleSelftestExempt.join(', '));

  ok('package.json check delegates to this runner', /run-check\.mjs/.test((pkg.scripts && pkg.scripts.check) || ''), pkg.scripts && pkg.scripts.check);

  /* THE DEFAULT EXECUTOR IS REAL. Injecting `exec` in every test above proves the reporting works;
     it cannot prove the shipped path uses a real runner rather than a stub. Running a step that does
     not exist must FAIL through the default — a no-op default would return 0 and pass. */
  const viaDefault = runAll({ steps: ['__tepna_no_such_script__'], log: () => {} });
  ok('the DEFAULT executor really runs npm (a missing script fails)', !viaDefault.ok && viaDefault.code !== 0, 'code=' + viaDefault.code);

  /* ── §3d PLANTS, one per table row — each object is built through makeVerdict, so an invalid one
     THROWS here rather than passing. */
  const AT = { commit: null, commitReason: 'selftest', at: '2026-09-22T00:00:00Z' };
  const obj = (map) => (name) => (map[name] ? { status: map[name] } : null);
  const allPass = obj({ a: 'PASS', b: 'PASS', c: 'PASS', d: 'PASS', e: 'PASS' });
  const vGreenExit = runVerdict(green, { steps: S, ...AT });
  ok('§3d · every child green by EXIT CODE only ⇒ run UNKNOWN by provenance', vGreenExit.status === 'UNKNOWN' && vGreenExit.result.exitCodeOnly === 5, vGreenExit.reason);
  ok('§3d · …population 5 checked / 5 eligible / 0 excluded', JSON.stringify(vGreenExit.population) === JSON.stringify({ checked: 5, eligible: 5, excluded: 0 }));
  ok('§3d · …the reason says UNKNOWN by provenance and names the children', /UNKNOWN by provenance/.test(vGreenExit.reason) && /a · b · c · d · e/.test(vGreenExit.reason), vGreenExit.reason);
  const vFail = runVerdict(planted, { steps: S, ...AT });
  ok('§3d plant · a FAIL child ⇒ run FAIL, first failure named with its exit', vFail.status === 'FAIL' && vFail.result.firstFailure === 'b' && /b \(exit 3\)/.test(vFail.reason), vFail.reason);
  ok(
    '§3d plant · …steps after the abort are NOT_RUN and counted EXCLUDED, never green',
    vFail.result.notRun === 3 && JSON.stringify(vFail.population) === JSON.stringify({ checked: 2, eligible: 5, excluded: 3 }),
    JSON.stringify(vFail.population)
  );
  const vAllObj = runVerdict(green, { steps: S, childVerdict: allPass, ...AT });
  ok('§3d plant · every child a PASS object ⇒ run PASS (the only way to green)', vAllObj.status === 'PASS' && vAllObj.reason === null && vAllObj.result.exitCodeOnly === 0);
  const vUnk = runVerdict(green, { steps: S, childVerdict: obj({ a: 'PASS', b: 'PASS', c: 'UNKNOWN', d: 'PASS', e: 'PASS' }), ...AT });
  ok('§3d plant · one UNKNOWN child among PASS objects ⇒ UNKNOWN (precedence, not a vote)', vUnk.status === 'UNKNOWN' && /1 UNKNOWN: c/.test(vUnk.reason), vUnk.reason);
  /* A child whose status is not one of the seven told the runner nothing, so the run is not green. */
  const vWord = runVerdict(green, { steps: S, childVerdict: obj({ a: 'PASS', b: 'ok', c: 'PASS', d: 'PASS', e: 'PASS' }), ...AT });
  ok('a child with an unreadable status ⇒ UNKNOWN that names it', vWord.status === 'UNKNOWN' && /\bb \(unreadable status "ok"\)/.test(vWord.reason || ''), vWord.status + ' ' + vWord.reason);
  const noStatus = aggregateChildren([{ name: 'a', status: 'PASS' }, { name: 'b' }]);
  ok(
    'a child with no status ⇒ UNKNOWN, never PASS over it',
    noStatus.status === 'UNKNOWN' && noStatus.result.unknown === 1 && /b \(no status\)/.test(noStatus.reason || ''),
    noStatus.status + ' ' + noStatus.reason
  );
  const vSf = runVerdict(green, { steps: S, childVerdict: obj({ a: 'PASS', b: 'SHORTFALL', c: 'PASS', d: 'PASS', e: 'PASS' }), ...AT });
  ok('§3d plant · a SHORTFALL child with no FAIL ⇒ SHORTFALL', vSf.status === 'SHORTFALL' && /b/.test(vSf.reason));
  const vNa = runVerdict(green, { steps: S, childVerdict: obj({ a: 'PASS', b: 'NOT_APPLICABLE', c: 'PASS', d: 'PASS', e: 'PASS' }), ...AT });
  ok('§3d plant · a NOT_APPLICABLE child is checked-not-binding: run PASS, counted, never evidence', vNa.status === 'PASS' && vNa.result.notApplicable === 1 && vNa.population.checked === 5);
  const abortObj = runVerdict(planted, { steps: S, childVerdict: obj({ a: 'PASS' }), ...AT });
  ok('§3d plant · an abort keeps FAIL precedence even with PASS objects before it', abortObj.status === 'FAIL');
  const unplanned = runVerdict({ ...green, notRun: ['e'], ran: ['a', 'b', 'c', 'd'] }, { steps: S, childVerdict: allPass, ...AT });
  ok(
    '§3d plant · an UNPLANNED NOT_RUN child with everything else PASS ⇒ UNKNOWN, never green',
    unplanned.status === 'UNKNOWN' && /NOT_RUN without a declared exclusion/.test(unplanned.reason),
    unplanned.reason
  );
  const sub = ['a', 'b'];
  const subRun = runAll({ steps: sub, exec: () => ({ code: 0 }), log: () => {} });
  const vFilt = runVerdict(subRun, { steps: sub, declaredExcluded: ['c', 'd', 'e'], excludedBy: '--steps=a,b', childVerdict: allPass, ...AT });
  ok(
    '§3d plant · a DECLARED exclusion ⇒ PASS over the smaller checked, filtered:true, excludedBy named',
    vFilt.status === 'PASS' &&
      vFilt.result.filtered === true &&
      vFilt.result.excludedBy === '--steps=a,b' &&
      JSON.stringify(vFilt.population) === JSON.stringify({ checked: 2, eligible: 5, excluded: 3 }),
    JSON.stringify(vFilt.population)
  );
  ok('§3d plant · …and carries the consumer rule: a filtered PASS is NOT the gate', /NOT the gate/.test(vFilt.result.consumerRule || ''));
  ok('§3d control · an unfiltered run has filtered:false and no consumer rule', vAllObj.result.filtered === false && vAllObj.result.consumerRule === undefined);
  const vNone = runVerdict({ ...planted, notRun: S.slice(), ran: [], failed: null, code: 0 }, { steps: S, ...AT });
  ok('§3d plant · checked = 0 ⇒ NOT_RUN', vNone.status === 'NOT_RUN' && vNone.population.checked === 0);
  const sample = verdictSample();
  ok(
    '§3d · --verdict-sample is the honest first shape: UNKNOWN by provenance over 5/5, no commit',
    sample.status === 'UNKNOWN' && sample.population.checked === 5 && sample.producedBy.commit === null
  );
  ok('§3d · the exit code is unchanged by adoption (a red run still propagates its code)', planted.code === 3 && green.code === 0);

  /* ── the run's tree, not the file's (residue 2026-11-05-verdict-gates-still-judge-…) ──────────── */
  const vRef = refusalVerdict('cwd-not-a-checkout here', AT);
  ok('a refusal is NOT_RUN and carries result: null', vRef.status === 'NOT_RUN' && vRef.result === null, JSON.stringify(vRef.result));
  ok(
    '…over an honest population: nothing checked, every step excluded',
    vRef.population.checked === 0 && vRef.population.excluded === STEPS.length && vRef.population.eligible === STEPS.length,
    JSON.stringify(vRef.population)
  );
  ok('…and names a reason, because every non-PASS owes one', /cwd-not-a-checkout/.test(vRef.reason || ''), String(vRef.reason));
  const SELF_TEXT = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  ok("ANTI-VACUITY · the CLI resolves the run's tree through judgeRoot", /ROOT = judgeRoot\(import\.meta\.url\)/.test(SELF_TEXT));
  ok('CONTROL · the children still take that root as their cwd, so the resolution reaches them', /'run-step\.mjs'\), String\(process\.pid\), step\], \{ cwd: ROOT/.test(SELF_TEXT));
  ok('CONTROL · the default root is still DERIVED, never read from the cwd', /^let ROOT = join\(HERE, '\.\.'\);$/m.test(SELF_TEXT));

  /* ── the diff-scoped steps (residue 2026-11-22-nine-check-steps-read-a-range-a-dirty-tree-has-not-written) ── */
  const SCRIPTS = {
    'gate:subject': 'node tools/gate-subject.mjs',
    typecheck: 'tsc -p tsconfig.json --noEmit',
    'verify:xss-sink': 'node tools/xss-sink-scan.mjs --check --base origin/main',
    'verify:residue-ids': 'node tools/residue-ids.mjs --check --base=origin/main',
    'pseudo:check': 'node tools/pseudo-gate.mjs --baseline audits/pseudo.json'
  };
  const SKEYS = Object.keys(SCRIPTS);
  const SC = diffScopedSteps(SCRIPTS, SKEYS);
  ok(
    'diff-scope · a step is scoped by its OWN script text, both spellings of --base, never a list here',
    SC.length === 2 && SC.every((x) => x.base === 'origin/main') && SC.map((x) => x.name).join(',') === 'verify:xss-sink,verify:residue-ids',
    JSON.stringify(SC)
  );
  ok('diff-scope CONTROL · `--baseline` is not `--base`, and a tree scan is not scoped at all', !SC.some((x) => /pseudo|typecheck|subject/.test(x.name)));
  const NS = parseNumstat('3\t1\ta.js\n-\t-\tb.png\n');
  ok('diff-scope · numstat adds the added column and keeps a BINARY row as a path it examined', NS.added === 3 && NS.paths.join(',') === 'a.js,b.png', JSON.stringify(NS));
  const DIRTY = describeSubject({ head: 'abc1234', branch: 'claude/x', porcelain: ' M tools/run-check.mjs\n?? scratch/' });
  const EMPTY_RANGE = [{ base: 'origin/main', resolved: true, added: 0, paths: [] }];
  const note = renderScopeNote({ steps: SKEYS, subject: DIRTY, scoped: SC, ranges: EMPTY_RANGE });
  ok(
    'diff-scope PLANT · a dirty tree over an empty range repeats the subject and names every scoped step',
    /HEAD abc1234 \(claude\/x\)/.test(note) && /0 added line/.test(note) && /tools\/run-check\.mjs/.test(note) && /verify:xss-sink · verify:residue-ids/.test(note),
    note
  );
  ok('diff-scope PLANT · …and says what to do: commit, then re-run those steps by name', /Commit, then re-run them: npm run verify:xss-sink ; npm run verify:residue-ids/.test(note), note);
  ok('diff-scope PLANT · …and names the untracked count, which no committed range can hold', /1 untracked path/.test(note), note);
  const seen = renderScopeNote({ steps: SKEYS, subject: DIRTY, scoped: SC, ranges: [{ base: 'origin/main', resolved: true, added: 9, paths: ['tools/run-check.mjs'] }] });
  ok('diff-scope CONTROL · a dirty path the range already holds raises NOTHING (a reporter that always fires gets switched off)', seen === '', seen);
  const cleanNote = renderScopeNote({
    steps: SKEYS,
    subject: describeSubject({ head: 'a', branch: 'b', porcelain: '' }),
    scoped: SC,
    ranges: [{ base: 'origin/main', resolved: true, added: 9, paths: ['x.js'] }]
  });
  ok('diff-scope CONTROL · a clean tree over a range with added lines prints no note', cleanNote === '', cleanNote);
  const cleanEmpty = renderScopeNote({ steps: SKEYS, subject: describeSubject({ head: 'a', branch: 'b', porcelain: '' }), scoped: SC, ranges: EMPTY_RANGE });
  ok('diff-scope PLANT · a CLEAN tree whose range holds nothing is still an examined-nothing run', /0 added line/.test(cleanEmpty) && /verify:xss-sink/.test(cleanEmpty), cleanEmpty);
  /* Shrike 425 A1: a refused `git status` is not a clean tree, so the note fires and says UNKNOWN. */
  const unreadSubject = { ...describeSubject({ head: 'a', branch: 'b', porcelain: '' }), clean: false, unread: '`git status --porcelain` was refused' };
  const unreadNote = renderScopeNote({ steps: SKEYS, subject: unreadSubject, scoped: SC, ranges: [{ base: 'origin/main', resolved: true, added: 9, paths: ['x.js'] }] });
  ok(
    '425 PLANT · a refused git status over a range with added lines still raises the note, as UNKNOWN',
    /was refused, so whether this tree holds uncommitted work is UNKNOWN/.test(unreadNote),
    unreadNote
  );
  const greenLog = [];
  runAll({ steps: ['a'], exec: () => ({ code: 0 }), log: (l) => greenLog.push(l), scopeNote: '⚠ note' });
  ok(
    '425 PLANT · the green line names the scope note when it fires',
    greenLog.some((l) => /all 1 steps passed — but the ⚠ note below/.test(l)),
    greenLog.join('|')
  );
  const plainLog = [];
  runAll({ steps: ['a'], exec: () => ({ code: 0 }), log: (l) => plainLog.push(l) });
  ok(
    '425 CONTROL · with no scope note the green line stays plain',
    plainLog.some((l) => /all 1 steps passed$/.test(l)),
    plainLog.join('|')
  );
  /* ══ A DECLARED SUBSET IS NOT THE GATE (report 425 A2) ════════════════════════════════════════ */
  const subLog = [];
  const subGreen = runAll({ steps: ['a', 'b'], declaredExcluded: ['c', 'd'], exec: () => ({ code: 0 }), log: (l) => subLog.push(l) });
  ok(
    '425 A2 PLANT · a declared subset drops the gate sentence, names the eligible total, and says it exits 2',
    subLog.some((l) => /2 of 4 DECLARED step\(s\) passed — a SUBSET, and NOT the gate, so this run exits 2/.test(l)) && !subLog.some((l) => /all 2 steps passed/.test(l)),
    subLog.join('|')
  );
  ok('425 A2 · and the subset exits 2, never the 0 of a full green', runExit(subGreen, { declaredExcluded: ['c', 'd'] }) === 2);
  ok(
    '425 A2 CONTROL · an unfiltered green keeps the gate sentence',
    plainLog.some((l) => /✓ check — all 1 steps passed$/.test(l)),
    plainLog.join('|')
  );
  ok('425 A2 CONTROL · and an unfiltered green exits 0', runExit({ ok: true, code: 0 }) === 0);
  ok('425 A2 · a red step inside a subset exits on its own code, because a FAIL outranks the subset', runExit({ ok: false, code: 3 }, { declaredExcluded: ['c'] }) === 3);
  ok('425 A2 · a red run that carries no code still exits 1, never 0', runExit({ ok: false, code: 0 }) === 1);
  ok('425 A2 EDGE · a result object the caller never built exits 1, rather than reading as a pass', runExit(null) === 1);
  /* EACH PIN IS SPLIT, because a leg that holds the whole literal MATCHES ITSELF: the positive pin
     would pass over its own text with the CLI line deleted, and the negative pin reds on nothing but
     its own argument. The fragments join at run time and never appear whole in the file. */
  ok('425 A2 PINNED · the CLI exits through `runExit`', SELF_TEXT.includes('process.exit(runExit(r, { declared' + 'Excluded }));'));
  ok('425 A2 PINNED · no bare `r.ok` ternary ends the CLI any more', !SELF_TEXT.includes('process.exit(r.ok ? 0 : r' + '.code || 1);'));
  /* THE WIRING NEEDS ITS OWN PIN: every leg above hands `declaredExcluded` to `runAll` by hand, so
     dropping it from the CLI call would leave the subset line silent and no leg would fail. */
  ok('425 A2 PINNED · the CLI hands the declared exclusion to `runAll`', SELF_TEXT.includes('    declared' + 'Excluded,\n    failFast:'));
  const unres = renderScopeNote({ steps: SKEYS, subject: DIRTY, scoped: SC, ranges: [{ base: 'origin/main', resolved: false, added: 0, paths: [] }] });
  ok('diff-scope · a base that does not resolve is UNKNOWN scope, never silence', /does NOT resolve here/.test(unres) && /UNKNOWN, not green/.test(unres), unres);
  ok(
    'diff-scope EDGE · no scoped step and no subject each give an empty note, not a crash',
    renderScopeNote({ steps: SKEYS, subject: DIRTY, scoped: [], ranges: EMPTY_RANGE }) === '' && renderScopeNote({ steps: SKEYS, scoped: SC, ranges: EMPTY_RANGE }) === ''
  );
  const sink = [];
  const noted = runAll({ steps: ['a'], exec: () => ({ code: 0 }), log: (...m) => sink.push(m.join(' ')), scopeNote: 'SCOPE-NOTE-PLANT' });
  ok(
    'diff-scope PLANT · a GREEN run logs the note AFTER its green line, and carries it in the result',
    noted.ok === true && noted.scopeNote === 'SCOPE-NOTE-PLANT' && sink.indexOf('SCOPE-NOTE-PLANT') === sink.length - 1 && /steps passed/.test(sink[sink.length - 2]),
    JSON.stringify(sink)
  );
  const sinkRed = [];
  const notedRed = runAll({ steps: ['a', 'b'], exec: (st) => ({ code: st === 'a' ? 3 : 0 }), log: (...m) => sinkRed.push(m.join(' ')), scopeNote: 'SCOPE-NOTE-PLANT' });
  ok(
    'diff-scope PLANT · a RED run logs it too — the scope is not a property of the verdict',
    notedRed.ok === false && sinkRed.indexOf('SCOPE-NOTE-PLANT') === sinkRed.length - 1,
    JSON.stringify(sinkRed)
  );
  ok('diff-scope CONTROL · no note means no extra line (the plant above is what makes that readable)', !runAll({ steps: ['a'], exec: () => ({ code: 0 }), log: () => {} }).scopeNote);
  ok(
    'diff-scope ANTI-VACUITY · the CLI derives the scoped steps from package.json and hands the note to runAll',
    /diffScopedSteps\(scripts, steps\)/.test(SELF_TEXT) && /scopeNote = renderScopeNote\(/.test(SELF_TEXT) && /^\s+scopeNote$/m.test(SELF_TEXT),
    'the wiring is what makes the pure functions reach a reader'
  );
  ok('diff-scope ANTI-VACUITY · the real STEPS still hold a --base step, so this is not a note about nothing', diffScopedSteps(readScripts(join(HERE, '..')), STEPS).length > 0);

  /* THE ARGV RULE (Tern #24459), first as a table and then through the real file. A stub `npm` comes
     first on the PATH and records each call, so a lost refusal runs the stub and never a real gate. */
  for (const [argv, want] of [
    [['--help'], /unknown flag --help/],
    [['-h'], /unknown flag -h/],
    [['--step=lint'], /unknown flag --step=lint/],
    [['lint'], /unexpected argument "lint"/],
    [['--step', 'lint'], /did you mean --steps=<step>,<step>/],
    [['--steps', 'lint'], /same token/],
    [['--steps'], /same token/],
    [['--steps=lint', '--steps=typecheck'], /more than once/],
    [['--steps='], /names no step/],
    [['--steps=,'], /names no step/],
    [['--selftest', '--help'], /unknown flag --help/],
    [['--list=1'], /--list=1/]
  ])
    ok(`argv · ${argv.join(' ')} refuses`, want.test(String(argvRefusal(argv))), String(argvRefusal(argv)));
  for (const argv of [[], ['--steps=lint'], ['--json', '--fail-fast', '--steps=typecheck,lint'], ['--list'], ['--verdict-sample'], ['--selftest']])
    ok(`argv CONTROL · ${argv.join(' ') || '(no flag)'} stands`, argvRefusal(argv) === null, String(argvRefusal(argv)));
  // `--selftest` is not driven here: without the refusal it would start itself with no end.
  const stubDir = mkdtempSync(join(tmpdir(), 'run-check-argv-'));
  try {
    const calls = join(stubDir, 'calls');
    writeFileSync(join(stubDir, 'npm'), `#!/bin/sh\necho "$@" >> '${calls}'\nexit 0\n`);
    chmodSync(join(stubDir, 'npm'), 0o755);
    const drive = (...argv) => {
      rmSync(calls, { force: true });
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...argv], {
        cwd: join(HERE, '..'),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}` }
      });
      return { code: r.status, err: r.stderr, steps: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [] };
    };
    for (const argv of [['--help'], ['--steps', 'lint'], ['--steps=lint', '--steps=typecheck'], ['--list', '--help']]) {
      const got = drive(...argv);
      ok(
        `argv CLI · ${argv.join(' ')} exits 2, lists the flags and starts no step`,
        got.code === 2 && got.err.includes('--fail-fast') && got.err.includes('--steps=<step>,<step>') && got.steps.length === 0,
        JSON.stringify(got)
      );
    }
    const sub = drive('--steps=lint');
    ok('argv CLI CONTROL · --steps=lint still starts that one step, through the stub', sub.steps.join() === 'run lint', JSON.stringify(sub));
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }

  console.log(fail ? `\n✗ ${fail} failed, ${pass} passed` : `\n✓ all ${pass} selftests passed`);
  process.exit(fail ? 1 : 0);
}

if (IS_MAIN && !process.argv.includes('--selftest')) {
  if (process.argv.includes('--list')) {
    STEPS.forEach((s, i) => console.log(`${i + 1}/${STEPS.length}  ${s}`));
    process.exit(0);
  }
  if (process.argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    process.exit(0);
  }
  const json = process.argv.includes('--json');
  const stepsArg = process.argv.find((a) => a.startsWith('--steps='));
  const selected = stepsArg ? stepsArg.slice('--steps='.length).split(',').filter(Boolean) : null;
  const unknownStep = (selected || []).filter((s) => !STEPS.includes(s));
  if (unknownStep.length) {
    console.error(`--steps names step(s) not in STEPS: ${unknownStep.join(', ')}`);
    process.exit(2);
  }
  const steps = selected ? STEPS.filter((s) => selected.includes(s)) : STEPS;
  const declaredExcluded = selected ? STEPS.filter((s) => !selected.includes(s)) : [];
  /* THE TREE THIS RUN GATES IS THE ONE IT WAS RUN FROM. Every step below is `npm run <step>` with
     `cwd: ROOT`, so a run by this file's absolute path from another checkout gated the tree the FILE
     lives in and then printed a verdict about it. */
  try {
    ROOT = judgeRoot(import.meta.url);
  } catch (e) {
    if (!(e instanceof WriteRootRefusal)) throw e;
    console.error(e.message);
    const reason = verdictRefusalReason(e.reason, { tool: 'tools/run-check.mjs', verb: 'gate' });
    console.error('✕ run-check: ' + reason);
    if (json) console.log(JSON.stringify(refusalVerdict(reason)));
    process.exit(2);
  }
  /* The scope note is a REPORTER beside the verdict, not a judgement of it: the run-level object
     already reads UNKNOWN by provenance (§3d), and nothing here moves a status or an exit code. */
  let scopeNote = '';
  try {
    const scripts = readScripts(ROOT);
    const scoped = diffScopedSteps(scripts, steps);
    if (scoped.length) {
      /* Shrike 425 A1: `g` records a refused `git status`, so the tree reads unread, never clean. The
         record lives in this helper: a second spawn at entry scope joined the flag-exit census. */
      let statusRefused = false;
      const g = (args, raw) => {
        const out = spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' });
        if (out.status !== 0) {
          if (args[0] === 'status') statusRefused = true;
          return '';
        }
        return raw ? String(out.stdout).replace(/\n$/, '') : String(out.stdout).trim();
      };
      const subject = describeSubject({
        head: g(['rev-parse', '--short', 'HEAD']) || '(unknown)',
        branch: g(['rev-parse', '--abbrev-ref', 'HEAD']),
        /* NEVER trim porcelain: it is columnar and a leading space is DATA (gate-subject.mjs). */
        porcelain: g(['status', '--porcelain'], true)
      });
      if (statusRefused) {
        subject.clean = false;
        subject.unread = '`git status --porcelain` was refused';
      }
      const bases = [...new Set(scoped.map((x) => x.base))];
      scopeNote = renderScopeNote({ steps, subject, scoped, ranges: bases.map((b) => scopeFactsAt(b)) });
    }
  } catch {
    /* An unreadable package.json or an absent git is the GATE's problem, not the note's. */
    scopeNote = '';
  }
  const r = runAll({
    steps,
    declaredExcluded,
    failFast: process.argv.includes('--fail-fast'),
    exec: (step) => defaultExec(step, { toStderr: json }),
    log: json ? (...a) => console.error(...a) : console.log,
    scopeNote
  });
  if (json) console.log(JSON.stringify(runVerdict(r, { steps, declaredExcluded, excludedBy: selected ? stepsArg : null })));
  /* THE EXIT CODE STAYS FOR THE GATE — the shell and CI read it until the consumer reads the object
     (§3d). A DECLARED SUBSET is the one run that code cannot stand for, so `runExit` gives it 2. */
  process.exit(runExit(r, { declaredExcluded }));
}
