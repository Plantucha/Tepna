#!/usr/bin/env node
/*
 * tools/ci-flake-census.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * IS A RED CI RUN A FLAKE? — failed attempts, split by what passed on the same commit.
 *
 * Unit FL-1 (decision #12579). A failed run reads as a flake only when a later attempt of the same run,
 * or another run on the same commit, PASSED WITH THE GATE JOB RUN. The qualifier is the whole point.
 * A draft pull request defers the heavy jobs: the shards and the browser-gates job conclude `skipped`,
 * and the run still concludes `success`. Measured 2026-11-20 → 2026-12-04: 13 browser-gates runs that
 * failed had a "success" on the same commit, and all 13 of those successes had skipped the gate job. A
 * census that counts the run conclusion reads those 13 as flakes. They were deterministic failures.
 *
 * Cancels get their own split, because one word covers four causes:
 *   supersede     — a newer run of the same workflow on the same branch started first (concurrency).
 *   no-runner     — the job never started a step; it waited for a runner and got none.
 *   held-open     — every step finished, then the runner held the job open for ≥ 60 s until the cap.
 *                   Measured 2026-12-04 00:30–01:15Z: five tests runs, the trivial `test` job too.
 *   mid-step      — a step was running when the cancel came (a timeout or a hang). The report names it.
 * Only a supersede is harmless. Any other cancel is a red the author sees, so it counts as a failed attempt.
 *
 * Queue time (job `started_at` − `created_at`) rides in the result for unit RB-1.
 *
 * THE CRITERION, STATED BEFORE THE RUN. The decision this census informs is an automatic retry. A retry
 * re-runs every failure to rescue the flakes among them, so below 1 flake in 10 failures it re-runs nine
 * or more deterministic failures for each rescue. So the verdict is PASS (no retry owed) while
 * flakes / failed attempts ≤ 0.10, and FAIL above it. Fewer than 20 failed attempts is UNDERPOWERED.
 *
 *   node tools/ci-flake-census.mjs                          # the last 14 days, tests + browser-gates
 *   node tools/ci-flake-census.mjs --since 2026-11-20 --until 2026-12-05 --workflow tests.yml   # UTC days; --until is exclusive
 *   node tools/ci-flake-census.mjs --json                   # the tepna.verdict/1 object alone
 *   node tools/ci-flake-census.mjs --verdict-sample         # the object over a built-in fixture, no network
 *   node tools/ci-flake-census.mjs --selftest               # no network
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

export const FLAKE_SHARE_MAX = 0.1;
export const MIN_FAILED = 20;
export const HELD_OPEN_MIN_S = 60;
export const DEFAULT_WORKFLOWS = ['tests.yml', 'browser-gates.yml'];

/** The jobs that ARE the gate, per workflow file. A pass counts only when one of them concluded
    `success`: a `skipped` gate job is a deferred run, not a passing one. An unknown workflow has no
    entry, so none of its passes counts, and the report says so under `noGateRule`. */
export const GATE_JOBS = {
  'tests.yml': [/^suite \(shard \d+\/\d+\)$/, /^full-run$/],
  'browser-gates.yml': [/^browser-gates$/]
};

const ms = (s) => (s ? Date.parse(s) : NaN);

/** Did the gate job run and pass in this attempt? `null` when the workflow has no gate rule. */
export function gateRan(workflow, jobs) {
  const rule = GATE_JOBS[workflow];
  if (!rule) return null;
  return (jobs || []).some((j) => j.conclusion === 'success' && rule.some((re) => re.test(j.name)));
}

/** One cancelled job → `no-runner` | `held-open` | `mid-step`, with the step that was running. */
export function classifyCancelledJob(job) {
  const steps = (job.steps || []).filter((s) => s.started_at);
  if (!steps.length) return { cls: 'no-runner', step: null };
  const body = steps.filter((s) => !/^Post /.test(s.name) && s.name !== 'Complete job');
  const open = body.find((s) => s.conclusion !== 'success' && s.conclusion !== 'skipped');
  if (open) return { cls: 'mid-step', step: open.name };
  const last = Math.max(...body.map((s) => ms(s.completed_at)).filter(Number.isFinite));
  const gap = (ms(job.completed_at) - last) / 1000;
  if (Number.isFinite(gap) && gap >= HELD_OPEN_MIN_S) return { cls: 'held-open', step: null, heldS: Math.round(gap) };
  return { cls: 'mid-step', step: null };
}

/** A cancelled attempt is a supersede when a newer run of the same workflow on the same branch was
    created after the run and before THIS ATTEMPT ended. The run's own `updated_at` is the wrong bound: it
    moves with every re-run, so a rerun hours later made an unrelated push read as the cause. */
export function isSuperseded(run, allRuns, untilMs = ms(run.updated_at)) {
  return allRuns.some((o) => o.id !== run.id && o.workflow === run.workflow && o.head_branch === run.head_branch && ms(o.created_at) > ms(run.created_at) && ms(o.created_at) <= untilMs);
}

/** When an attempt ended: its last job's `completed_at`, else the run's `updated_at`. */
export function attemptEnd(attempt, run) {
  const t = (attempt.jobs || []).map((j) => ms(j.completed_at)).filter(Number.isFinite);
  return t.length ? Math.max(...t) : ms(run && run.updated_at);
}

/** One failed attempt → its class. `passes` lists every passing attempt on the same commit and
    workflow, each `{ runId, attempt, gateRan }`. */
export function classifyFailure(fail, passes) {
  const real = passes.filter((p) => p.gateRan === true);
  if (real.some((p) => p.runId === fail.runId && p.attempt > fail.attempt)) return 'flake-rerun';
  if (real.length) return 'flake-same-commit';
  if (passes.length) return 'deferred-pass-only';
  return 'no-pass';
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

/** Queue seconds over every job that started. `null` figures when no job started. */
export function queueStats(jobs) {
  const q = jobs
    .filter((j) => j.started_at && j.created_at)
    .map((j) => (ms(j.started_at) - ms(j.created_at)) / 1000)
    .filter((x) => Number.isFinite(x) && x >= 0)
    .sort((a, b) => a - b);
  return { n: q.length, p50S: quantile(q, 0.5), p95S: quantile(q, 0.95), maxS: q.length ? q[q.length - 1] : null };
}

/** The whole census over already-fetched data. `attempts` holds every attempt the fetcher read:
    `{ runId, attempt, workflow, head_sha, conclusion, jobs }`. `unread` lists failed attempts whose jobs
    did not come back; they are EXCLUDED, never classified. */
export function census({ runs, attempts, unread = [] }) {
  const runOf = new Map(runs.map((r) => [r.id, r]));
  /* A cancel with no newer run behind it is a red the author sees (a timeout, a hang, a held-open job),
     so it is a failed attempt. A superseded cancel is the concurrency group at work and is no failure. */
  const superseded = new Set();
  for (const a of attempts) {
    const run = runOf.get(a.runId);
    if (a.conclusion === 'cancelled' && run && isSuperseded(run, runs, attemptEnd(a, run))) superseded.add(a);
  }
  const failures = attempts.filter((a) => a.conclusion === 'failure' || (a.conclusion === 'cancelled' && !superseded.has(a)));
  const passes = attempts.filter((a) => a.conclusion === 'success').map((a) => ({ ...a, gateRan: gateRan(a.workflow, a.jobs) }));
  const byClass = { 'flake-rerun': 0, 'flake-same-commit': 0, 'deferred-pass-only': 0, 'no-pass': 0 };
  const flakes = [];
  for (const f of failures) {
    const same = passes.filter((p) => p.workflow === f.workflow && p.head_sha === f.head_sha);
    const cls = classifyFailure(f, same);
    byClass[cls]++;
    if (cls.startsWith('flake')) flakes.push({ runId: f.runId, attempt: f.attempt, workflow: f.workflow, conclusion: f.conclusion, cls });
  }
  const cancels = { supersede: superseded.size, 'no-runner': 0, 'held-open': 0, 'mid-step': 0 };
  const midSteps = {};
  for (const a of attempts) {
    if (superseded.has(a)) continue;
    for (const j of a.jobs || []) {
      if (j.conclusion !== 'cancelled') continue;
      const c = classifyCancelledJob(j);
      cancels[c.cls]++;
      if (c.cls === 'mid-step' && c.step) midSteps[c.step] = (midSteps[c.step] || 0) + 1; // absence-ok: a tally starts at zero; an unseen step has no row, never a 0 row
    }
  }
  const noGateRule = [...new Set(attempts.map((a) => a.workflow))].filter((w) => !GATE_JOBS[w]);
  return {
    failed: failures.length,
    unread: unread.length,
    flakes: flakes.length,
    flakeShare: failures.length ? flakes.length / failures.length : null,
    byClass,
    flakeRuns: flakes,
    cancels,
    midSteps,
    queue: queueStats(attempts.flatMap((a) => a.jobs || [])),
    noGateRule
  };
}

function headCommit() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch (_) {
    return null;
  }
}

/** The verdict over a census. `reason` is required for every status but PASS. */
export function verdictOf(c, window, { notRunReason = null } = {}) {
  let status;
  let reason = null;
  if (notRunReason) {
    status = 'NOT_RUN';
    reason = notRunReason;
  } else if (c.failed - c.unread < MIN_FAILED) {
    status = 'UNDERPOWERED';
    reason = `${c.failed - c.unread} failed attempts read in the window, below the floor of ${MIN_FAILED}`;
  } else if (c.flakes / (c.failed - c.unread) <= FLAKE_SHARE_MAX) {
    status = 'PASS';
  } else {
    status = 'FAIL';
    reason = `${c.flakes} of ${c.failed - c.unread} failed attempts passed on the same commit with the gate job run — above ${FLAKE_SHARE_MAX}, so a retry rescues more than it wastes`;
  }
  const eligible = notRunReason ? 0 : c.failed;
  const excluded = notRunReason ? 0 : c.unread;
  const v = Verdict.make({
    gate: 'ci-flake-census',
    status,
    population: { checked: eligible - excluded, eligible, excluded },
    criterion: { name: 'failed_attempts_passing_on_same_commit_with_gate_run_share', threshold: FLAKE_SHARE_MAX, unit: 'fraction', direction: 'lte' },
    result: notRunReason ? null : { window, ...c, flakeShare: c.failed - c.unread ? c.flakes / (c.failed - c.unread) : null },
    evidence: ['tools/ci-flake-census.mjs', ...Object.keys(GATE_JOBS).map((w) => `.github/workflows/${w}`)],
    reason,
    producedBy: { tool: 'tools/ci-flake-census.mjs', commit: headCommit() },
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`ci-flake-census produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

/* ── fixtures (selftest + --verdict-sample) ─────────────────────────────────────────────────────── */
const T = (min) => new Date(Date.UTC(2026, 11, 1, 0, min)).toISOString();
const job = (name, conclusion, extra = {}) => ({ name, conclusion, created_at: T(0), started_at: T(1), completed_at: T(9), steps: [], ...extra });
const step = (name, conclusion, a, b) => ({ name, conclusion, started_at: T(a), completed_at: T(b) });

function sampleData(nFail) {
  const runs = [];
  const attempts = [];
  for (let i = 0; i < nFail; i++) {
    const id = 1000 + i;
    runs.push({ id, workflow: 'tests.yml', head_branch: `b${i}`, created_at: T(0), updated_at: T(10) });
    attempts.push({ runId: id, attempt: 1, workflow: 'tests.yml', head_sha: `s${i}`, conclusion: 'failure', jobs: [job('suite (shard 1/6)', 'failure')] });
  }
  /* one real rerun pass, one deferred same-commit pass */
  attempts.push({ runId: 1000, attempt: 2, workflow: 'tests.yml', head_sha: 's0', conclusion: 'success', jobs: [job('suite (shard 1/6)', 'success')] });
  runs.push({ id: 2001, workflow: 'tests.yml', head_branch: 'b1', created_at: T(1), updated_at: T(2) });
  attempts.push({ runId: 2001, attempt: 1, workflow: 'tests.yml', head_sha: 's1', conclusion: 'success', jobs: [job('suite (shard 1/6)', 'skipped')] });
  return { runs, attempts };
}

export function selftest() {
  let ran = 0;
  const fails = [];
  const ok = (name, cond) => {
    ran++;
    if (!cond) fails.push(name);
  };

  ok('a skipped shard is not a gate run', gateRan('tests.yml', [job('suite (shard 1/6)', 'skipped'), job('test', 'success')]) === false);
  ok('a passing shard is a gate run', gateRan('tests.yml', [job('suite (shard 3/6)', 'success')]) === true);
  ok('full-run success is a gate run', gateRan('tests.yml', [job('full-run', 'success')]) === true);
  ok('the browser-gates job is the gate there', gateRan('browser-gates.yml', [job('browser-gates', 'success')]) === true);
  ok('relevance alone is no browser-gates run', gateRan('browser-gates.yml', [job('relevance (browser-gates)', 'success')]) === false);
  ok('an unknown workflow has no gate rule (null, not false)', gateRan('x.yml', [job('a', 'success')]) === null);

  ok('no started step → no-runner', classifyCancelledJob(job('j', 'cancelled')).cls === 'no-runner');
  const held = classifyCancelledJob(job('j', 'cancelled', { completed_at: T(20), steps: [step('Run suite', 'success', 1, 8), step('Complete job', 'cancelled', 8, 20)] }));
  ok('all steps done, job closed 12 min later → held-open', held.cls === 'held-open' && held.heldS === 720);
  const brief = classifyCancelledJob(job('j', 'cancelled', { completed_at: T(8), steps: [step('Run suite', 'success', 1, 8)] }));
  ok('all steps done, closed at once → not held-open', brief.cls !== 'held-open');
  const mid = classifyCancelledJob(job('j', 'cancelled', { steps: [step('Install Playwright', 'cancelled', 1, 20)] }));
  ok('a cancelled step → mid-step, named', mid.cls === 'mid-step' && mid.step === 'Install Playwright');

  const r1 = { id: 1, workflow: 'tests.yml', head_branch: 'b', created_at: T(0), updated_at: T(5) };
  const r2 = { id: 2, workflow: 'tests.yml', head_branch: 'b', created_at: T(3), updated_at: T(9) };
  const r3 = { id: 3, workflow: 'tests.yml', head_branch: 'c', created_at: T(3), updated_at: T(9) };
  ok('a newer run on the same branch supersedes', isSuperseded(r1, [r1, r2]) === true);
  ok('a newer run on another branch does not', isSuperseded(r1, [r1, r3]) === false);
  ok('an older run does not supersede a newer one', isSuperseded(r2, [r1, r2]) === false);
  ok('a newer run after the attempt ended does not supersede it', isSuperseded(r1, [r1, r2], ms(T(2))) === false);
  ok('attempt end is its last job', attemptEnd({ jobs: [job('a', 'success'), job('b', 'success', { completed_at: T(30) })] }, r1) === ms(T(30)));
  ok('attempt with no job ends at the run update', attemptEnd({ jobs: [] }, r1) === ms(T(5)));
  {
    const runs = [
      { id: 7, workflow: 'tests.yml', head_branch: 'h', created_at: T(0), updated_at: T(59) },
      { id: 8, workflow: 'tests.yml', head_branch: 'h', created_at: T(40), updated_at: T(50) }
    ];
    const heldJob = job('suite (shard 3/6)', 'cancelled', { completed_at: T(20), steps: [step('Run suite', 'success', 1, 8)] });
    const at = [
      { runId: 7, attempt: 1, workflow: 'tests.yml', head_sha: 'x', conclusion: 'cancelled', jobs: [heldJob] },
      { runId: 7, attempt: 2, workflow: 'tests.yml', head_sha: 'x', conclusion: 'success', jobs: [job('suite (shard 3/6)', 'success', { completed_at: T(59) })] }
    ];
    const hc = census({ runs, attempts: at });
    ok('an unsuperseded cancel is a failed attempt', hc.failed === 1);
    ok('its rerun pass rescues it as a flake', hc.byClass['flake-rerun'] === 1 && hc.flakeRuns[0].conclusion === 'cancelled');
    ok('a run created after the attempt ended is no supersede', hc.cancels.supersede === 0 && hc.cancels['held-open'] === 1);
    const sc = census({ runs: [runs[0], { ...runs[1], created_at: T(10) }], attempts: at });
    ok('a run created during the attempt supersedes it, and it is no failure', sc.cancels.supersede === 1 && sc.failed === 0);
  }

  const f = { runId: 9, attempt: 1 };
  ok('a later real attempt → flake-rerun', classifyFailure(f, [{ runId: 9, attempt: 2, gateRan: true }]) === 'flake-rerun');
  ok('a real pass on another run → flake-same-commit', classifyFailure(f, [{ runId: 8, attempt: 1, gateRan: true }]) === 'flake-same-commit');
  ok('a deferred pass only → deferred-pass-only', classifyFailure(f, [{ runId: 8, attempt: 1, gateRan: false }]) === 'deferred-pass-only');
  ok('an EARLIER real attempt is no rerun rescue', classifyFailure({ runId: 9, attempt: 2 }, [{ runId: 9, attempt: 1, gateRan: true }]) === 'flake-same-commit');
  ok('no pass → no-pass', classifyFailure(f, []) === 'no-pass');

  const q = queueStats([job('a', 'success'), job('b', 'success', { started_at: null }), job('c', 'success', { started_at: T(5) })]);
  ok('queue reads only started jobs', q.n === 2 && q.maxS === 300 && q.p50S === 300);
  ok('queue over no started job is null, never 0', queueStats([]).p50S === null && queueStats([]).maxS === null);

  const c = census(sampleData(25));
  ok('census counts the failed attempts', c.failed === 25);
  ok('census finds the one rerun flake', c.byClass['flake-rerun'] === 1 && c.flakes === 1);
  ok('the deferred pass is no flake', c.byClass['deferred-pass-only'] === 1);
  ok('the rest have no pass', c.byClass['no-pass'] === 23);

  const pass = verdictOf(c, { since: 'a', until: 'b' });
  ok('1 of 25 → PASS', pass.status === 'PASS' && Verdict.validate(pass).ok === true);
  ok('population arithmetic holds', pass.population.checked + pass.population.excluded === pass.population.eligible);
  const under = verdictOf(census(sampleData(5)), { since: 'a', until: 'b' });
  ok('5 failed → UNDERPOWERED with a reason', under.status === 'UNDERPOWERED' && !!under.reason);
  const ex = verdictOf({ ...c, unread: 2 }, { since: 'a', until: 'b' });
  ok('an unread attempt is excluded, not checked', ex.population.excluded === 2 && ex.population.checked === 23);
  const heavy = verdictOf({ ...c, flakes: 5 }, { since: 'a', until: 'b' });
  ok('5 of 25 → FAIL with a reason', heavy.status === 'FAIL' && !!heavy.reason);
  const nr = verdictOf(c, null, { notRunReason: 'gh failed' });
  ok('NOT_RUN carries a null result and validates', nr.status === 'NOT_RUN' && nr.result === null && Verdict.validate(nr).ok === true);
  ok('CONTROL: validate rejects a FAIL with no reason', Verdict.validate({ ...heavy, reason: null }).ok === false);

  if (fails.length) {
    console.error(`✗ ci-flake-census selftest — ${fails.length} failed:`);
    for (const n of fails) console.error('  ✗ ' + n);
    process.exit(1);
  }
  console.log(`✓ ci-flake-census — all ${ran} selftests passed`);
}

/* ── network half ────────────────────────────────────────────────────────────────────────────────── */
/* Read in `main`, never at module scope: an import of this module must not see the importer's flags. */
let argv = [];
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

/* The repo slug is DERIVED, never literal — the same order and the same refusal as `ci-timing.mjs`. */
function resolveRepo() {
  const explicit = opt('--repo', '');
  if (explicit) return explicit;
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const url = execFileSync('git', ['-C', ROOT, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    const m = url.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
    if (m) return m[1];
  } catch (_) {}
  return null;
}

const gh = (path) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

/** Every run of one workflow in [since, until), one UTC day per query: a query lists at most 1000 runs,
    and a busy week holds more than that. */
function listRuns(repo, workflow, since, until) {
  const out = [];
  for (let d = ms(since); d < ms(until); d += 86400000) {
    const day = new Date(d).toISOString().slice(0, 10);
    for (let page = 1; page <= 10; page++) {
      const r = gh(`repos/${repo}/actions/workflows/${workflow}/runs?created=${day}&per_page=100&page=${page}`);
      for (const w of r.workflow_runs || []) {
        out.push({ id: w.id, workflow, head_branch: w.head_branch, head_sha: w.head_sha, created_at: w.created_at, updated_at: w.updated_at, run_attempt: w.run_attempt, conclusion: w.conclusion });
      }
      if ((r.workflow_runs || []).length < 100) break;
    }
  }
  return out;
}

function readAttempt(repo, run, n) {
  const meta = n === run.run_attempt ? { conclusion: run.conclusion } : gh(`repos/${repo}/actions/runs/${run.id}/attempts/${n}`);
  const jobs = gh(`repos/${repo}/actions/runs/${run.id}/attempts/${n}/jobs?per_page=100`).jobs || [];
  return { runId: run.id, attempt: n, workflow: run.workflow, head_sha: run.head_sha, conclusion: meta.conclusion, jobs };
}

/** Reads the attempts that decide something: every attempt of a run that failed or was cancelled at any
    attempt, and every passing attempt on a commit that has a failure. A run with one passing attempt on a
    clean commit decides nothing and costs no call. */
function fetchCensus(repo, workflows, since, until) {
  const runs = workflows.flatMap((w) => listRuns(repo, w, since, until));
  const attempts = [];
  const unread = [];
  const touched = runs.filter((r) => r.conclusion === 'failure' || r.conclusion === 'cancelled' || r.run_attempt > 1);
  for (const r of touched) {
    for (let n = 1; n <= r.run_attempt; n++) {
      try {
        attempts.push(readAttempt(repo, r, n));
      } catch (_) {
        unread.push({ runId: r.id, attempt: n });
      }
    }
  }
  const failShas = new Set(attempts.filter((a) => a.conclusion === 'failure' || a.conclusion === 'cancelled').map((a) => `${a.workflow} ${a.head_sha}`));
  const seen = new Set(attempts.map((a) => `${a.runId}/${a.attempt}`));
  for (const r of runs) {
    if (r.conclusion !== 'success' || !failShas.has(`${r.workflow} ${r.head_sha}`) || seen.has(`${r.id}/${r.run_attempt}`)) continue;
    try {
      attempts.push(readAttempt(repo, r, r.run_attempt));
    } catch (_) {
      /* an unread PASS leaves a failure unrescued: the census errs toward "deterministic", and says so */
      unread.push({ runId: r.id, attempt: r.run_attempt, pass: true });
    }
  }
  const unreadFailures = unread.filter((u) => !u.pass);
  const c = census({ runs, attempts, unread: unreadFailures });
  /* an unread failed attempt never reached `attempts`, so `failed` misses it: add it back as eligible */
  c.failed += unreadFailures.length;
  c.unreadPasses = unread.length - unreadFailures.length;
  c.runsListed = runs.length;
  return c;
}

function printHuman(v) {
  const r = v.result;
  console.log(`ci-flake-census ${v.status}${v.reason ? ' — ' + v.reason : ''}`);
  if (!r) return;
  console.log(`window ${r.window.since} → ${r.window.until} · workflows ${r.window.workflows.join(', ')} · ${r.runsListed} runs listed`);
  console.log(`failed attempts ${r.failed} (unread ${r.unread}) · flakes ${r.flakes} · share ${r.flakeShare === null ? 'null' : r.flakeShare.toFixed(3)} (max ${FLAKE_SHARE_MAX})`);
  for (const [k, n] of Object.entries(r.byClass)) console.log(`  ${k.padEnd(20)} ${n}`);
  console.log('cancelled jobs (a superseded run counts once):');
  for (const [k, n] of Object.entries(r.cancels)) console.log(`  ${k.padEnd(20)} ${n}`);
  for (const [s, n] of Object.entries(r.midSteps)) console.log(`    mid-step in "${s}": ${n}`);
  const q = r.queue;
  console.log(`queue over ${q.n} started jobs: p50 ${q.p50S ?? 'null'} s · p95 ${q.p95S ?? 'null'} s · max ${q.maxS ?? 'null'} s`);
  if (r.noGateRule.length) console.log(`no gate rule (no pass counts): ${r.noGateRule.join(', ')}`);
  for (const f of r.flakeRuns) console.log(`  flake ${f.workflow} run ${f.runId} attempt ${f.attempt} (${f.cls})`);
}

function main() {
  argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--since', '--until', '--workflow', '--repo'], boolean: ['--json', '--selftest', '--verdict-sample'] }, { tool: 'ci-flake-census' });
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictOf(census(sampleData(25)), { since: 'fixture', until: 'fixture', workflows: ['tests.yml'] }), null, 2));
    return;
  }
  const until = opt('--until', new Date().toISOString().slice(0, 10));
  const since = opt('--since', new Date(ms(until) - 14 * 86400000).toISOString().slice(0, 10));
  const workflows = (opt('--workflow', '') || DEFAULT_WORKFLOWS.join(',')).split(',').filter(Boolean);
  const window = { since, until, workflows };
  const repo = resolveRepo();
  let v;
  if (!repo) v = verdictOf(null, window, { notRunReason: 'cannot resolve the repository — pass --repo <owner/name>' });
  else {
    try {
      v = verdictOf(fetchCensus(repo, workflows, since, until), window);
    } catch (e) {
      v = verdictOf(null, window, { notRunReason: 'gh failed: ' + String(e && e.message).slice(0, 200) });
    }
  }
  if (has('--json')) console.log(JSON.stringify(v, null, 2));
  else printHuman(v);
  process.exit(v.status === 'PASS' ? 0 : v.status === 'NOT_RUN' ? 2 : 1);
}

if (isCliEntry(import.meta.url)) main();
