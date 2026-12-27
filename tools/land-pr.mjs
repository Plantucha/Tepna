#!/usr/bin/env node
/*
 * tools/land-pr.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * LAND A PR WITHOUT HAND-POLLING — and without any of the four traps that make hand-polling lie.
 *
 * THE RACE THIS EXISTS FOR (measured 2026-08-09). `main` moves a median 7.2 min between merges
 * (min 1.2, max 120; only 8 of 19 recent gaps were >= 12 min), CI is ~10-12 min over 7 required
 * checks, and the `protect-main` ruleset sets `required_status_checks.strict = true` — the branch
 * must be up to date AT MERGE TIME, and GitHub's auto-merge does NOT update it for you. So a PR has
 * to hold "all checks green" and "main stood still" in the same instant, a window open well under
 * half the time. Every session therefore hand-writes a polling loop, and the loops keep being wrong
 * in the same four ways CLAUDE.md §👥.4/4b already catalogues:
 *
 *   1. `until ! pgrep -f "<cmd>"` waits on ITSELF (§4). This owns its own loop and matches nothing.
 *   2. Reading a verdict off `| tail -N` (§4b). This AGGREGATES buckets and never truncates.
 *   3. Treating BEHIND as failure, or BLOCKED as fatal — they need opposite responses.
 *   4. Spinning forever on a REQUIRED context that will never arrive (a skipped matrix job reports
 *      an unexpanded literal name, so the required check is never reported at all). Detected here
 *      and reported as `stuck`, rather than burning the timeout.
 *
 * THE DECISION IS A PURE FUNCTION. `decide()` takes a snapshot and returns an action; everything
 * that touches the network is in `main()`. That is what makes it gateable — `tests/dex-tests.js`
 * group `land-pr` drives the state machine with no `gh` and no clock, the same shape as
 * `rebase-safe.mjs`'s exported `classify`.
 *
 *   node tools/land-pr.mjs 1095
 *   node tools/land-pr.mjs 1095 --timeout-min 60 --interval-s 45
 *   node tools/land-pr.mjs 1095 --dry-run          # print the decision each tick, act on nothing
 *
 * ⚠️ THIS DOES NOT REPLACE WORKING FEWER RACES. The cadence lever is bigger than the polling lever:
 * one work-unit shipped as five PRs pays this cost five times. See CLAUDE.md §👥.5 — land one PR per
 * work-unit, run the full gate ONCE, and push before writing the prose so CI runs underneath it.
 * This tool removes the busywork of the race; it does not make entering five of them a good idea.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isCliEntry } from './argv-guard.mjs';
import { requiredChecks } from './required-contexts.mjs';

/* ── the pure core ──────────────────────────────────────────────────────────────────────────────
   `snap` is { state, mergeState, buckets, required, reported }:
     state       'OPEN' | 'MERGED' | 'CLOSED'
     mergeState  'CLEAN' | 'BEHIND' | 'BLOCKED' | 'DIRTY' | 'UNKNOWN' | 'UNSTABLE'
     buckets     { pass, pending, fail, skipping, cancel } — COUNTS, aggregated, never a tail
     required    [context]  — from the ruleset; [] when it could not be read
     reported    [name]     — every check run that exists on the PR, whatever its state
     unconcluded [name]     — optional: reported names whose only runs were SKIPPED or CANCELLED.
                              A name here exists but never concluded, so it does not satisfy a
                              required context (Shrike 552: such a check ran no assertion)

   Returns { action, why } where action is one of:
     'done'   merged — stop, success           'fail'   a check failed — stop, do not retry
     'closed' closed unmerged — stop           'stuck'  a required context will never arrive
     (an UNREADABLE snapshot — API error — is 'wait', never 'stuck': see decide())
     'update' branch is behind — update it     'wait'   checks still running — keep waiting
     'merge'  green and current — merge now
   ──────────────────────────────────────────────────────────────────────────────────────────── */
export function decide(snap) {
  const b = snap.buckets || {};
  /* `pending` counts runs still running. A skipped or cancelled run will not conclude on its own, so it
     is not pending; it is read through `unconcluded` below, never as a pass. */
  const pending = b.pending || 0; // absence-ok: a bucket key is absent when no check run sits in it, so 0 is that count
  const unconcluded = new Set(snap.unconcluded || []);
  /* A required context counts as reported only when a run of it CONCLUDED. */
  const concluded = new Set((snap.reported || []).filter((n) => !unconcluded.has(n)));
  const absentWhy = (names) => names.map((n) => (unconcluded.has(n) ? `${n} (skipped or cancelled, never concluded)` : n)).join(', ');
  const failed = b.fail || 0;

  if (snap.state === 'MERGED') return { action: 'done', why: 'already merged' };
  if (snap.state === 'CLOSED') return { action: 'closed', why: 'PR was closed without merging' };

  /* FAILURE BEATS EVERYTHING ELSE — WHEN IT CAN BLOCK. A failing REQUIRED check with a BEHIND
     branch is still a failure, and updating the branch would re-run CI and hide it behind a fresh
     pending, so it is checked first.

     ⚠️ BUT AN ADVISORY RED IS NOT A FAILURE, and treating it as one strands a PR that was mergeable
     the whole time. Measured on #1285: `mutation (diff-scoped)` failed, this tool printed
     `fail: 1 check(s) failed` and exited 1, and GitHub's auto-merge landed the PR minutes later
     without help. The operator is then sent to "fix" a PR that needed nothing.

     This is the SAME ASYMMETRY the pending branch already carries: a pending non-required check must
     not cause a wait, and a failing non-required check must not cause a stop. Both were wrong for
     the same reason — the tool was reasoning about check STATE without asking whether the check can
     block the merge. `mutation` is advisory by design (§👥 and mutation.yml's `continue-on-error`)
     precisely so a survivor cannot force someone to delete a `# pragma: no cover` to go green.

     FAIL-CLOSED: if the ruleset could not be read, `required` is empty and EVERY failure is treated
     as blocking. An unreadable ruleset must not silently downgrade a real red to advisory — that is
     the direction that merges broken code. */
  if (failed > 0) {
    const rf = snap.requiredFailed;
    if (rf == null) return { action: 'fail', why: `${failed} check(s) failed; required set unknown so all treated as blocking` };
    if (rf > 0) {
      /* Only a REQUIRED name goes into the list of required failures. An advisory red stands apart,
         so the operator does not repair a check that could not block (board #26929, LP-3). */
      const reqSet = new Set(snap.required || []);
      const names = snap.failedNames || [];
      const blocking = names.filter((n) => reqSet.has(n));
      const advisory = names.filter((n) => !reqSet.has(n));
      return { action: 'fail', why: `required check(s) failed: ${blocking.join(', ') || rf}` + (advisory.length ? ` (advisory, not blocking: ${advisory.join(', ')})` : '') };
    }
    /* ADVISORY-ONLY RED: fall through and keep landing. Deliberately no logging here — `decide` is
       PURE, which is what makes it gate-backable, and the caller's per-poll line already prints the
       bucket counts, so `fail:1` remains visible beside the action it did not cause. */
  }

  /* A REQUIRED CONTEXT THAT WAS NEVER REPORTED. Distinct from "pending": pending means a check run
     exists and is running; this means no run exists at all, which is what a skipped matrix job
     produces (it reports the unexpanded literal name, so `test (py3.12)` never arrives). Waiting
     cannot fix it — the tool must say so instead of burning 45 minutes proving it. Only conclusive
     once nothing is pending, because a run that has not started yet is also absent. */
  /* ⚠️ AN UNREADABLE SNAPSHOT IS NOT AN EMPTY ONE, and conflating them produces this tool's most
     severe verdict for its most transient cause. Measured 2026-08-12 on #1183: a
     `net/http: TLS handshake timeout` from the GraphQL API made `gh pr checks` throw, the snapshot
     fell back to an empty list, and `stuck: required check never reported: test, no-network,
     typecheck, biome, …` was printed for a PR that was green and merged four minutes later on a
     re-run. `stuck` means WAITING CANNOT HELP; waiting was exactly the right response.

     So a snapshot that could not be read is `wait`, checked BEFORE the missing-context rule. The
     asymmetry is deliberate: a spurious `wait` costs one more poll, a spurious `stuck` abandons a
     landable PR. Same family as everything else in this toolchain — an absence being read as
     evidence when it was really a failed measurement. */
  if (snap.readable === false) return { action: 'wait', why: 'could not read checks (API error) — an unreadable snapshot is not an empty one' };

  if (pending === 0 && (snap.required || []).length) {
    const missing = snap.required.filter((r) => !concluded.has(r));
    if (missing.length) return { action: 'stuck', why: `required check never reported: ${absentWhy(missing)}` };
  }

  /* BEHIND is the common case and is NOT an error — it is the race. Update and let CI re-run.
     Deliberately checked BEFORE `pending`: a branch can be behind while checks are still green from
     the previous head, and updating early starts the new CI sooner, which is the whole point. */
  if (snap.mergeState === 'BEHIND') return { action: 'update', why: 'branch is behind main' };

  if (snap.mergeState === 'DIRTY') return { action: 'fail', why: 'merge conflict — rebase by hand (see CLAUDE.md §👥.2c)' };

  /* AN ADVISORY PENDING CHECK CANNOT HOLD A GREEN PR. Measured across #1259 and #1269: both timed
     out here at 45 minutes with `mutation (diff-scoped)` running, both were mergeable throughout,
     and #1259 merged INSTANTLY once auto-merge was armed with that check still pending. ~90 minutes
     spent proving a check could not block. `pending` counted every context; the required set was
     already read for the missing-context rule and simply was not consulted here.

     FAIL-CLOSED: if we could not work out how many PENDING checks are required, wait. A spurious
     wait costs one poll; a spurious merge lands past a check that could have blocked. */
  let advisoryNote = '';
  if (pending > 0) {
    const rp = snap.requiredPending;
    if (rp == null) return { action: 'wait', why: `${pending} check(s) still running (required set unknown — waiting is the safe direction)` };
    if (rp > 0) return { action: 'wait', why: `${rp} required check(s) still running` };
    /* ⚠️ ADVISORY-PENDING IS NOT ENOUGH TO MERGE — EVERY REQUIRED CONTEXT MUST HAVE REPORTED.
       Measured on #1293: `suite (shard 1/6)` was pending and is NOT itself required, so
       requiredPending was 0 — but the required `test` rollup only lands once all six shards finish
       and had therefore never reported at all. Falling through here made `decide` return `merge`,
       the tool ran a bare `gh pr merge`, and GitHub refused with its help text.

       A required context that is ABSENT reads identically to one that is SATISFIED if you only count
       buckets: zero failures and zero required-pendings both look green when the missing one is
       simply not enumerated. So the fall-through is gated on the reported SET, not on counts.

       This is deliberately a WAIT, not the `stuck` verdict below. `stuck` means waiting cannot help,
       and it is only sound once nothing is pending; here something IS pending, so the absent context
       is LATE rather than never-coming, and waiting is exactly right. */
    const req = snap.required || [];
    const unreported = req.filter((c) => !concluded.has(c));
    if (unreported.length) return { action: 'wait', why: `${pending} advisory check(s) running and required context(s) not yet reported: ${absentWhy(unreported)}` };
    advisoryNote = ` (${pending} advisory check(s) still in flight)`;
  }

  /* UNKNOWN is GitHub still computing mergeability — transient, and NOT a reason to merge or fail.
     Observed on #1095: `mergeable=UNKNOWN` for minutes while every check was green. */
  if (snap.mergeState === 'UNKNOWN') return { action: 'wait', why: 'GitHub still computing mergeability' };

  /* A DRAFT IS NOT THIS TOOL'S TO MERGE. The walker undrafts a PR, never a person and never this
     tool. GitHub can report a draft as CLEAN, so the flag `isDraft` is read beside the merge state. */
  if (snap.isDraft === true || snap.mergeState === 'DRAFT') return { action: 'wait', why: 'the PR is a draft: the walker undrafts it, this tool does not' };

  /* BLOCKED WITH GREEN CHECKS IS A WAIT. GitHub holds the merge for a reason outside the checks: a
     review, a rule or the queue. A merge call then gets a refusal each time, and three refusals
     ended the run as `stuck` with the PR open and nobody beside it (board #26929, LP-2). The
     deadline ends this wait with exit 3. */
  if (snap.mergeState === 'BLOCKED') return { action: 'wait', why: 'GitHub blocks the merge with green checks (a review, a rule or the queue)' };

  /* THE DEFERRED GREENS ARE NOT A FULL RUN. A draft defers its heavy legs, an undraft starts no run,
     and the ruleset does not name `full-run`. So GitHub shows a CLEAN head whose suite never ran. The
     merge-queue batch runs it, and this tool must not merge ahead of that. `false` only: a snapshot
     always writes the flag, from the checks of the head. */
  if (snap.fullRun === false)
    return { action: 'wait', why: 'no green `full-run` on this head: its heavy legs were deferred, and the merge-queue batch runs them (a push to the open PR runs them on the head)' };

  return { action: 'merge', why: 'green and up to date' + advisoryNote };
}

/** The names whose every run is SKIPPED or CANCELLED. A name that also has a pass, a fail or a pending
    run is not here, because a newer run of it exists. PURE. */
export function unconcludedNames(checks) {
  const by = new Map();
  for (const c of checks || []) {
    if (!c || !c.name) continue;
    const open = c.bucket === 'skipping' || c.bucket === 'cancel';
    by.set(c.name, (by.get(c.name) ?? true) && open);
  }
  return [...by].filter(([, v]) => v).map(([n]) => n);
}

/** A numeric flag, or its default when absent. A value that is not a finite number above 0 throws. PURE. */
export function numArg(argv, k, d) {
  const i = argv.indexOf(k);
  if (i < 0) return d;
  const v = Number(argv[i + 1]);
  if (argv[i + 1] == null || argv[i + 1] === '' || !Number.isFinite(v) || v <= 0) throw new Error(`${k} needs a number above 0, not ${JSON.stringify(argv[i + 1] ?? null)}`);
  return v;
}

/** The flags of this tool. A flag in `VALUE_FLAGS` takes the next argument as its value. */
export const VALUE_FLAGS = ['--timeout-min', '--interval-s'];
export const BOOL_FLAGS = ['--dry-run'];

/** The PR number of a command line. PURE. The value of a flag is never the PR number, so
    `--timeout-min 60 1095` reads 1095 and not 60 (board #26929, LP-1). No number, two numbers or an
    argument that is not a number and not a known flag gives `error` and no number. */
export function prArg(argv) {
  const nums = [];
  for (let i = 0; i < (argv || []).length; i++) {
    const a = argv[i];
    if (VALUE_FLAGS.includes(a)) {
      i += 1;
      continue;
    }
    if (BOOL_FLAGS.includes(a)) continue;
    if (/^[1-9]\d*$/.test(a)) nums.push(a);
    else return { pr: null, error: `unknown argument ${JSON.stringify(a)}` };
  }
  if (nums.length === 0) return { pr: null, error: 'no PR number' };
  if (nums.length > 1) return { pr: null, error: `more than one PR number: ${nums.join(', ')}` };
  return { pr: nums[0], error: null };
}

/** What a `gh pr merge` that exited 0 achieved, read from the PR state AFTER it. PURE.
    Exit 0 also means "queued" (merge queue, or auto-merge armed), so only MERGED is landed. */
export function mergeOutcome(state) {
  if (state === 'MERGED') return { landed: true, line: '✓ merged' };
  return { landed: false, line: `     merge accepted, but the PR reads ${state || 'unreadable'}: queued, not landed — still tending` };
}

/* ── I/O ────────────────────────────────────────────────────────────────────────────────────── */
const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

/* `run` and `required` are arguments so that the selftest can give made-up replies. A field that
   `decide()` reads must be in the query AND in the return value, and only a run of both shows it. */
export function snapshot(pr, { run = gh, required = requiredContexts } = {}) {
  const view = JSON.parse(run(['pr', 'view', String(pr), '--json', 'state,mergeStateStatus,isDraft']));
  let checks = [];
  let readable = true;
  try {
    checks = JSON.parse(run(['pr', 'checks', String(pr), '--json', 'name,bucket']));
  } catch {
    /* A throw here means that the check list could not be read: the network, the API or the JSON.
       With `--json`, `gh pr checks` exits 0 for a PR with failed or pending checks (measured
       2026-12-26 on open PRs, board #26929 and #26937), so a red PR does not come this way. The
       snapshot is then UNREADABLE and not empty: see the `readable` guard in `decide()`. */
    checks = [];
    readable = false;
  }
  const rq = required();
  const req = rq.list;
  const reqSet = new Set(req);
  const buckets = {};
  for (const c of checks) buckets[c.bucket] = (buckets[c.bucket] || 0) + 1;
  return {
    state: view.state,
    mergeState: view.mergeStateStatus,
    isDraft: view.isDraft === true,
    buckets,
    readable,
    reported: checks.map((c) => c.name),
    unconcluded: unconcludedNames(checks),
    /* A pass of the job `full-run` (tests.yml), which a deferred run SKIPS. Absent reads as false. */
    fullRun: checks.some((c) => c.name === 'full-run' && c.bucket === 'pass') && !checks.some((c) => c.name === 'full-run' && (c.bucket === 'fail' || c.bucket === 'pending')),
    requiredReadable: rq.readable,
    /* WHICH checks failed, not just how many. `buckets` is a count, and a count cannot answer
       "is this failure blocking?" — the question the fail branch has to ask. */
    failedNames: checks.filter((c) => c.bucket === 'fail').map((c) => c.name),
    /* HOW MANY of the pending/failing checks can actually BLOCK. `buckets` is a count over ALL
       contexts and cannot answer that — which is why the tool waited on advisory checks for 90
       minutes and stopped on advisory reds. `null` when the ruleset could not be read, so `decide`
       can tell "none are required" from "we do not know" and fail closed on the second. */
    requiredPending: req.length ? checks.filter((c) => c.bucket === 'pending' && reqSet.has(c.name)).length : null,
    requiredFailed: req.length ? checks.filter((c) => c.bucket === 'fail' && reqSet.has(c.name)).length : null,
    required: req
  };
}

/* Only a SUCCESSFUL read is cached. A failed read FAILS OPEN to [] for this poll only (unknown
   requirements must not manufacture a `stuck` verdict), and the next poll reads the ruleset again. */
let _req = null;
const liveRules = () => {
  const repo = JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner;
  return JSON.parse(gh(['api', `repos/${repo}/rules/branches/main`]));
};
export function requiredContexts(rules = liveRules) {
  if (_req) return { list: _req, readable: true };
  try {
    _req = requiredChecks(rules()).contexts;
    return { list: _req, readable: true };
  } catch {
    return { list: [], readable: false };
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const parsed = prArg(argv);
  const pr = parsed.pr;
  if (!pr) {
    console.error(`✗ ${parsed.error}`);
    console.error('usage: node tools/land-pr.mjs <PR#> [--timeout-min N] [--interval-s N] [--dry-run]');
    process.exit(2);
  }
  let timeoutMin;
  let intervalS;
  try {
    timeoutMin = numArg(argv, '--timeout-min', 45);
    intervalS = numArg(argv, '--interval-s', 60);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(2);
  }
  const DRY = argv.includes('--dry-run');
  const deadline = Date.now() + timeoutMin * 60_000;
  /* Bounded so a refusal we cannot learn from does not become an infinite merge loop. */
  const MAX_REFUSALS = 3;
  let refusals = 0;
  const interval = intervalS * 1000;

  console.log(`▸ landing #${pr}${DRY ? ' (dry run)' : ''}`);
  for (;;) {
    const snap = snapshot(pr);
    const { action, why } = decide(snap);
    const counts = Object.entries(snap.buckets)
      .map(([k, v]) => `${k}:${v}`)
      .join(' ');
    console.log(
      `  ${new Date().toISOString().slice(11, 19)}  ${snap.state}/${snap.mergeState}  ${counts || 'no checks'}${snap.requiredReadable === false ? ' · required set unreadable' : ''}  → ${action} (${why})`
    );

    if (action === 'done') return console.log('✓ merged');
    if (action === 'fail' || action === 'closed' || action === 'stuck') {
      console.error(`✗ ${action}: ${why}`);
      process.exit(1);
    }
    if (!DRY) {
      if (action === 'update') {
        try {
          gh(['pr', 'update-branch', String(pr)]);
        } catch (e) {
          console.log(`     update-branch declined (${String(e.message).split('\n')[0].slice(0, 80)})`);
        }
      } else if (action === 'merge') {
        /* A REFUSED MERGE MUST NOT ABANDON THE PR — a SECOND defect, independent of the decide() gate
           above and not fixed by it. This call throws when GitHub disagrees with our snapshot ("the
           base branch policy prohibits the merge"), and that throw used to escape the poll loop
           entirely, so the tool exited LOOKING LIKE IT HAD FINISHED while the PR was left with
           nothing tending it. Measured 2026-08-16: three of four runs in one session died this way
           and the operator believed all four were being looked after — worse than never running it,
           because a dead lander and a quiet one are indistinguishable.

           A refusal means OUR MODEL WAS WRONG, not that the PR is bad, so re-snapshot and keep
           tending; the deadline still bounds the loop. Bounded, because a refusal we cannot learn
           from must not become an infinite merge-attempt loop. */
        try {
          gh(['pr', 'merge', String(pr), '--squash']);
          /* Exit 0 is not a landing: read the PR state, and keep tending a queued merge. */
          let state = null;
          try {
            state = JSON.parse(gh(['pr', 'view', String(pr), '--json', 'state'])).state;
          } catch {
            state = null;
          }
          const out = mergeOutcome(state);
          console.log(out.line);
          if (out.landed) return;
        } catch (e) {
          refusals += 1;
          const first =
            String(e.message || e)
              .split('\n')
              .find((l) => l.trim()) || 'no reason given';
          console.log(`     ⚠ merge REFUSED (${first.trim().slice(0, 96)})`);
          console.log(`       snapshot disagreed with GitHub — still tending this PR (refusal ${refusals}/${MAX_REFUSALS})`);
          if (refusals >= MAX_REFUSALS) {
            console.error(`✗ stuck: merge refused ${refusals}× — GitHub disagrees with the check snapshot; PR left OPEN and UNTENDED`);
            process.exit(1);
          }
        }
      }
    }
    if (Date.now() >= deadline) {
      console.error(`✗ timeout after ${timeoutMin} min — still ${snap.mergeState}`);
      process.exit(3);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

/* Same guard `rebase-safe.mjs` uses so the module can be imported by the test lane without running.
   ⚠️ That tool's guard is `endsWith('rebase-safe.mjs')`, which makes it a SILENT NO-OP under any
   other filename — measured when `npm run rebase` shelled out to a renamed copy and exited 0 having
   done nothing. Compare the resolved path instead, so a rename breaks loudly rather than quietly. */
if (isCliEntry(import.meta.url) && process.argv.includes('--selftest')) {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond) => {
    if (cond) pass++;
    else {
      fail++;
      console.log(`✗ ${name}`);
    }
  };
  const throws = (f) => {
    try {
      f();
      return false;
    } catch {
      return true;
    }
  };
  ok('numArg: an absent flag gives the default', numArg([], '--timeout-min', 45) === 45);
  ok('numArg: a number is read', numArg(['--timeout-min', '60'], '--timeout-min', 45) === 60);
  ok(
    'numArg: a non-number throws (Shrike 552: a NaN deadline never expires)',
    throws(() => numArg(['--timeout-min', 'abc'], '--timeout-min', 45))
  );
  ok(
    'numArg: a flag with no value throws',
    throws(() => numArg(['--interval-s'], '--interval-s', 60))
  );
  ok('numArg: zero or a negative value throws', throws(() => numArg(['--interval-s', '0'], '--interval-s', 60)) && throws(() => numArg(['--interval-s', '-5'], '--interval-s', 60)));
  ok('mergeOutcome: MERGED is landed', mergeOutcome('MERGED').landed === true && mergeOutcome('MERGED').line === '✓ merged');
  ok('mergeOutcome: OPEN after exit 0 is queued, not landed', mergeOutcome('OPEN').landed === false && /queued, not landed/.test(mergeOutcome('OPEN').line));
  ok('mergeOutcome: an unreadable state is not landed', mergeOutcome(null).landed === false && /unreadable/.test(mergeOutcome(null).line));
  const C = (name, bucket) => ({ name, bucket });
  ok('unconcludedNames: a skipped and a cancelled check are named', unconcludedNames([C('a', 'skipping'), C('b', 'cancel'), C('c', 'pass')]).join() === 'a,b');
  ok('unconcludedNames: a cancelled run beside a newer pass is concluded', unconcludedNames([C('a', 'cancel'), C('a', 'pass')]).length === 0);
  ok('unconcludedNames: a cancelled run beside a pending one is not unconcluded', unconcludedNames([C('a', 'pending'), C('a', 'cancel')]).length === 0);
  const S = (buckets, extra) => Object.assign({ state: 'OPEN', mergeState: 'CLEAN', buckets, required: ['test', 'typecheck'], reported: ['test', 'typecheck'] }, extra);
  ok('decide: a SKIPPED required check is stuck, never merged', decide(S({ skipping: 2 }, { unconcluded: ['test', 'typecheck'] })).action === 'stuck');
  ok('decide: a CANCELLED required check is stuck and says so', /test \(skipped or cancelled/.test(decide(S({ pass: 1, cancel: 1 }, { unconcluded: ['test'] })).why));
  ok('decide: an unconcluded required check with advisory pending waits', decide(S({ pass: 1, skipping: 1, pending: 1 }, { requiredPending: 0, unconcluded: ['test'] })).action === 'wait');
  ok('decide: a skipped ADVISORY check does not hold a green PR', decide(S({ pass: 2, skipping: 1 }, { reported: ['test', 'typecheck', 'mutation'], unconcluded: ['mutation'] })).action === 'merge');
  ok('decide: required checks that concluded still merge', decide(S({ pass: 2 }, { unconcluded: [] })).action === 'merge');
  /* LP-1 to LP-3 of board #26929, one leg for each row. */
  ok('prArg: the number before the flags is the PR', prArg(['1095', '--timeout-min', '60']).pr === '1095');
  ok('prArg: the value of --timeout-min is not the PR', prArg(['--timeout-min', '60', '1095']).pr === '1095');
  ok('prArg: the values of two flags are not the PR', prArg(['--interval-s', '45', '--timeout-min', '60', '1095']).pr === '1095');
  ok('prArg: `undefined` beside a flag gives no PR', prArg(['undefined', '--timeout-min', '5']).pr === null && /unknown argument "undefined"/.test(prArg(['undefined', '--timeout-min', '5']).error));
  ok('prArg: no number gives no PR', prArg(['--timeout-min', '60']).pr === null && prArg(['--timeout-min', '60']).error === 'no PR number' && prArg([]).pr === null);
  ok('prArg: two numbers give no PR and name both', prArg(['12', '34']).pr === null && /12, 34/.test(prArg(['12', '34']).error));
  ok('prArg: an unknown flag gives no PR', prArg(['1095', '--force']).pr === null && /--force/.test(prArg(['1095', '--force']).error));
  ok('prArg: --dry-run is a known flag', prArg(['1095', '--dry-run']).pr === '1095' && prArg(['--dry-run', '1095']).pr === '1095');
  ok('prArg: zero is not a PR number', prArg(['0']).pr === null);
  const blocked = decide(S({ pass: 2 }, { mergeState: 'BLOCKED' }));
  ok('decide: BLOCKED with green checks waits', blocked.action === 'wait');
  ok('decide: the BLOCKED wait has its own reason', /GitHub blocks the merge/.test(blocked.why));
  ok(
    'decide: CLEAN, UNSTABLE and HAS_HOOKS with green checks merge',
    ['CLEAN', 'UNSTABLE', 'HAS_HOOKS'].every((m) => decide(S({ pass: 2 }, { mergeState: m })).action === 'merge')
  );
  ok('decide: the merge state DRAFT waits', decide(S({ pass: 2 }, { mergeState: 'DRAFT' })).action === 'wait' && /draft/.test(decide(S({ pass: 2 }, { mergeState: 'DRAFT' })).why));
  ok('decide: a draft that GitHub calls CLEAN waits', decide(S({ pass: 2 }, { isDraft: true })).action === 'wait');
  ok('decide: isDraft false does not hold a green PR', decide(S({ pass: 2 }, { isDraft: false })).action === 'merge');
  /* The made-up `gh` answers only the fields that the query names, as the real one does. */
  const viewed = (view, checks = [C('test', 'pass'), C('full-run', 'pass')]) =>
    snapshot(1, {
      run: (args) => {
        if (args[1] === 'checks') return JSON.stringify(checks);
        return JSON.stringify(Object.fromEntries(args[args.indexOf('--json') + 1].split(',').map((k) => [k, view[k]])));
      },
      required: () => ({ list: ['test'], readable: true })
    });
  const cleanView = { state: 'OPEN', mergeStateStatus: 'CLEAN', isDraft: false };
  const draftSnap = viewed({ ...cleanView, isDraft: true });
  ok('snapshot: the draft flag of GitHub reaches decide, and the draft waits', draftSnap.isDraft === true && decide(draftSnap).action === 'wait');
  ok('snapshot: CONTROL a PR that is not a draft merges from the same replies', decide(viewed(cleanView)).action === 'merge');
  /* PR W: an undraft starts no run, so the deferred greens of the draft stay on an open head. */
  const fr = (...buckets) => viewed(cleanView, [C('test', 'pass'), ...buckets.map((b) => C('full-run', b))]);
  ok('full-run: a SKIPPED one waits, and the reason names it', decide(fr('skipping')).action === 'wait' && /full-run/.test(decide(fr('skipping')).why));
  ok('full-run: an ABSENT one waits', fr().fullRun === false && decide(fr()).action === 'wait');
  ok('full-run: a failed or a pending run beside an older pass is no pass', fr('pass', 'fail').fullRun === false && fr('pass', 'pending').fullRun === false);
  ok('full-run: a pass beside an older skip merges', decide(fr('skipping', 'pass')).action === 'merge');
  ok('full-run: a merged PR is done with no full-run on its head', decide(viewed({ ...cleanView, state: 'MERGED' }, [C('test', 'pass')])).action === 'done');
  /* THE THREE HALVES HOLD TOGETHER OR NOT AT ALL. An undraft run with no queue line wastes a run; a
     queue line with no undraft run holds each PR out of the queue; a batch with no line merges a
     deferral. So one place reads the workflows and the queue file. */
  const at = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const code = (t) => t.replace(/^\s*#.*$/gm, '');
  const wfs = ['browser-gates', 'capture-host-ci', 'codeql', 'tests'].map((n) => code(at(`.github/workflows/${n}.yml`)));
  ok(
    'wiring: no workflow that defers on a draft starts on the undraft, and each still starts on a push',
    wfs.every((t) => /types: \[opened, synchronize, reopened\]/.test(t) && !/ready_for_review/.test(t))
  );
  const q = code(at('.mergify.yml'));
  const cut = q.indexOf('merge_conditions:');
  ok(
    'wiring: the queue does not ask the PR head for full-run',
    q.includes('queue_conditions:') && cut > q.indexOf('queue_conditions:') && !q.slice(q.indexOf('queue_conditions:'), cut).includes('full-run')
  );
  ok('wiring: the batch must hold a green full-run', /^merge_conditions:\s+- check-success=full-run\s/.test(q.slice(cut)));
  const mixed = decide(S({ pass: 1, fail: 2 }, { reported: ['test', 'typecheck', 'mutation (diff-scoped)'], requiredFailed: 1, requiredPending: 0, failedNames: ['test', 'mutation (diff-scoped)'] }));
  ok('decide: the failure text names the required check alone as required', mixed.action === 'fail' && /^required check\(s\) failed: test( |$)/.test(mixed.why));
  ok('decide: the failure text gives the advisory check apart', /\(advisory, not blocking: mutation \(diff-scoped\)\)$/.test(mixed.why));
  const reqOnly = decide(S({ pass: 1, fail: 1 }, { requiredFailed: 1, requiredPending: 0, failedNames: ['test'] }));
  ok('decide: a required failure alone has no advisory part', reqOnly.why === 'required check(s) failed: test');
  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

if (isCliEntry(import.meta.url) && !process.argv.includes('--selftest')) {
  main().catch((e) => {
    console.error(String(e.message || e));
    process.exit(1);
  });
}
