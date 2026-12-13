#!/usr/bin/env node
/*
 * tools/ci-tree-reuse.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *
 * A PUSH TO MAIN SKIPS THE HEAVY JOBS WHEN A PULL-REQUEST RUN ALREADY TESTED THE SAME TREE GREEN.
 *
 * Mergify tests a batch of PRs on a `mergify/merge-queue/*` branch, then squash-merges each PR onto
 * main, and each merge starts a push run on main. Measured 2026-11-26 over 4.1 days (board #9312):
 * 199 of 361 main push runs of `tests`, `capture-host-ci` and `local-steps` tested a tree that a
 * green queue run of the SAME workflow had already tested. Those repeats cost about 1,560
 * run-minutes a day. Of the 199, `capture-host-ci` failed on 2, both on a tree that had passed, so
 * the repeats caught flakes and no defect.
 *
 * THE MATCH (Kestrel #9314 conditions 1, 2 and 5; #9407). This job runs first, on a push to main
 * only. It reuses a run only when ALL of these hold, and otherwise the full workflow runs:
 *   - the run belongs to the SAME workflow file (the API path is per workflow);
 *   - its event is `pull_request`: a merge-queue batch or a PR head (#9407 dropped the `mergify/`
 *     branch rule, measured in #9405: 171 of 1069 main pushes had a green twin on a PR head only);
 *   - its conclusion is `success`;
 *   - its head commit's tree equals the tree of the commit this push tested. The match is on the
 *     TREE, never the head SHA (#9407 condition 1). A pull_request run tests the merge ref, and the
 *     PR head's tree equals the squash tree only when the head already holds main, in which case the
 *     merge ref's tree is that same tree.
 *   - THE SUITE RAN (#9407 condition 2, board #9523). A workflow whose jobs behave differently by
 *     event names its proof step in SUITE_PROOF. capture-host-ci runs its full pytest on every push
 *     but skips it on a pull_request that its relevance filter calls irrelevant, and that skipped run
 *     still reads green. So a capture-host-ci run counts only when the pytest step passed on every
 *     test leg. That closes the same gap in the queue reuse of #6009. tests defers its six shards on a
 *     draft pull_request (Crane D2, #11235) and its `test` gate still reads green, so a tests run
 *     counts only when every shard of the matrix ran the suite step to success (Shrike 513). The
 *     shard total comes from the job name, so a run with fewer shard legs than that total fails.
 *     local-steps carries no event branch. The selftest reads each calling workflow, and it fails
 *     when a workflow with a pull_request branch in an `if:` has no SUITE_PROOF entry.
 * On a reuse the heavy jobs read `skipped`, never `success`: a skipped job reports no pass that
 * examined nothing. This job alone reads success, and its summary names the reused run (URL, head
 * commit, tree). CodeQL, biome, no-network and types keep their full run.
 *
 * IT FAILS OPEN. Any error (no token, an API failure, an unreadable tree) writes `reused=false` and
 * exits 0, so the full workflow runs. A broken reuse check costs runner time, never a check.
 *
 * THE READERS OF MAIN'S RESULTS (board #9328). `tools/ci-timing.mjs` drops a reused run from its
 * sample (`isReusedRun`), because its critical path would read as the reuse job's few seconds. The
 * red-main view in `tools/board.mjs` reads the conclusion, and a reused run concludes success.
 *
 * WRITE-ROOT READING (briefs/WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md §3): `ROOT` is only the cwd of
 * the one `git rev-parse` call. Every write lands OUTSIDE the work tree: the two files the runner names
 * in GITHUB_OUTPUT and GITHUB_STEP_SUMMARY. So no checkout can lose a tracked artifact.
 *
 * USAGE
 *   node tools/ci-tree-reuse.mjs --workflow tests.yml   # in a workflow job; needs GH_TOKEN, actions: read
 *   node tools/ci-tree-reuse.mjs --selftest             # known-answer; makes no network call
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';

export const REUSABLE_EVENT = 'pull_request';
/** At most this many candidate runs get a jobs read, so a busy tree costs a bounded API spend. */
export const MAX_PROOF_READS = 5;
/** Pages of 100 green runs read before the check gives up on a twin. */
export const RUN_PAGES = 3;

/** A workflow whose jobs examine less on a pull_request names the step that proves the suite ran. */
export const SUITE_PROOF = {
  'capture-host-ci.yml': { job: /^test \(py\d/, step: /^Unit tests \+ coverage/ },
  // `total` reads the shard count out of each leg name, so all of that many legs must be present.
  'tests.yml': { job: /^suite \(shard \d+\/\d+\)$/, step: /^GanglioR test suite — shard \d+\/\d+$/, total: /\/(\d+)\)$/ }
};

/** The repo root, so a git call reads this checkout whatever the working directory is. */
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The green pull_request runs of ONE workflow file that tested this tree, newest first as given. */
export function reuseCandidates({ event, ref, tree, runs }) {
  if (event !== 'push' || ref !== 'refs/heads/main' || !tree) return [];
  return (runs || []).filter((r) => r && r.conclusion === 'success' && r.event === REUSABLE_EVENT && r.head_commit?.tree_id === tree);
}

/** The green pull_request runs that carry no head-commit tree, so no tree match can test them. */
export function treelessRuns(runs) {
  return (runs || []).filter((r) => r && r.conclusion === 'success' && r.event === REUSABLE_EVENT && !r.head_commit?.tree_id).length;
}

/**
 * True when every job that `proof.job` names ran the `proof.step` to success, and one such job exists.
 * With `proof.total`, every leg names the same total and exactly that many distinct legs are present.
 */
export function suiteRan(jobs, proof) {
  const legs = (jobs || []).filter((j) => j && proof.job.test(j.name || ''));
  if (!legs.length) return false;
  if (proof.total) {
    const totals = new Set(legs.map((j) => (proof.total.exec(j.name) || [])[1]));
    const n = Number([...totals][0]);
    if (totals.size !== 1 || !Number.isInteger(n) || n < 1 || new Set(legs.map((j) => j.name)).size !== n) return false;
  }
  return legs.every((j) => (j.steps || []).some((st) => proof.step.test(st.name || '') && st.conclusion === 'success'));
}

/** The candidates whose jobs get read. The job and the decision both call it, so the two read one set. */
export function proofReads(cands) {
  return cands.slice(0, MAX_PROOF_READS);
}

/**
 * The calling workflows that branch on a pull_request in an `if:` and name no SUITE_PROOF entry.
 * `files` maps a workflow file name to its text.
 */
export function workflowsLackingProof(files, proof = SUITE_PROOF) {
  const branch = /^\s*(?:-\s*)?if:.*(?:event_name\s*==\s*'pull_request'|github\.event\.pull_request)/m;
  return Object.entries(files)
    .filter(([name, text]) => text.includes(`ci-tree-reuse.mjs --workflow ${name}`) && branch.test(text) && !proof[name])
    .map(([name]) => name);
}

/** A thrown value as a message that names something, for a non-Error throw too. */
export function errText(e) {
  if (e instanceof Error && e.message) return e.message;
  const t = String(e);
  return t && t !== 'undefined' ? t : 'an error with no message';
}

/**
 * The decision, a pure function. `runs` are GitHub workflow-run objects of ONE workflow file.
 * `jobsOf(run)` returns that run's jobs; it is read only when `proof` is set.
 */
export function pickReuse({ event, ref, tree, runs, proof = null, jobsOf = () => [] }) {
  if (event !== 'push' || ref !== 'refs/heads/main') return { reused: false, run: null, reason: `not a push to main (event=${event}, ref=${ref})` };
  if (!tree) return { reused: false, run: null, reason: 'the tree of this commit is unknown' };
  const cands = reuseCandidates({ event, ref, tree, runs });
  if (!cands.length) {
    const n = (runs || []).length;
    const tl = treelessRuns(runs);
    const blind = tl ? `; ${tl} green ${REUSABLE_EVENT} run(s) carried no head-commit tree to compare` : '';
    return { reused: false, run: null, reason: `no green ${REUSABLE_EVENT} run of this workflow tested tree ${tree} among the ${n} green run(s) read${blind}` };
  }
  if (!proof) return { reused: true, run: cands[0], reason: null };
  const read = proofReads(cands);
  const run = read.find((r) => suiteRan(jobsOf(r), proof));
  return run
    ? { reused: true, run, reason: null }
    : { reused: false, run: null, reason: `${read.length} green ${REUSABLE_EVENT} run(s) tested tree ${tree}, but none ran the suite step on every leg` };
}

/** The job-summary lines (condition 2): the reused run's URL, its head commit and the tree. */
export function summaryLines(d, { sha, tree, workflow }) {
  if (!d.reused) return [`### ${workflow}: full run`, '', `Reason: ${d.reason}.`, ''];
  return [
    `### ${workflow}: heavy jobs skipped — a ${d.run.event} run passed on this tree`,
    '',
    `- reused run: ${d.run.html_url} (event \`${d.run.event}\`)`,
    `- reused run head commit: \`${d.run.head_sha}\` on \`${d.run.head_branch}\``,
    `- tree: \`${tree}\``,
    `- this commit: \`${sha}\``,
    ''
  ];
}

// ── selftest ────────────────────────────────────────────────────────────────────────────────
const CLI = isCliEntry(import.meta.url);
if (CLI && process.argv.includes('--selftest')) {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond) => {
    if (cond) pass++;
    else {
      fail++;
      console.log(`✗ ${name}`);
    }
  };
  const T = 'a'.repeat(40);
  const R = (o) =>
    Object.assign(
      { conclusion: 'success', event: 'pull_request', id: 1, head_branch: 'mergify/merge-queue/abc', head_sha: 'b'.repeat(40), html_url: 'https://example.invalid/run/1', head_commit: { tree_id: T } },
      o
    );
  const base = { event: 'push', ref: 'refs/heads/main', tree: T };
  ok('a green queue run on the same tree is reused', pickReuse({ ...base, runs: [R({})] }).reused === true);
  ok('a pull_request event never reuses', pickReuse({ ...base, event: 'pull_request', runs: [R({})] }).reused === false);
  ok('a push to another branch never reuses', pickReuse({ ...base, ref: 'refs/heads/claude/x', runs: [R({})] }).reused === false);
  ok('a different tree is not reused', pickReuse({ ...base, runs: [R({ head_commit: { tree_id: 'c'.repeat(40) } })] }).reused === false);
  ok('a failed queue run is not reused', pickReuse({ ...base, runs: [R({ conclusion: 'failure' })] }).reused === false);
  ok('a cancelled queue run is not reused', pickReuse({ ...base, runs: [R({ conclusion: 'cancelled' })] }).reused === false);
  ok('a green PR-head run on the same tree is reused (#9407)', pickReuse({ ...base, runs: [R({ head_branch: 'claude/foo' })] }).reused === true);
  ok('a green push run on main itself is not reused', pickReuse({ ...base, runs: [R({ head_branch: 'main', event: 'push' })] }).reused === false);
  ok('a green merge_group or schedule run is not reused', pickReuse({ ...base, runs: [R({ event: 'merge_group' }), R({ event: 'schedule' })] }).reused === false);
  ok('a run with the same head SHA but another tree is not reused', pickReuse({ ...base, runs: [R({ head_commit: { tree_id: 'e'.repeat(40) } })] }).reused === false);
  const P = SUITE_PROOF['capture-host-ci.yml'];
  const leg = (py, c) => ({ name: `test (py${py})`, steps: [{ name: 'Unit tests + coverage (pytest)', conclusion: c }] });
  const ran = [leg('3.12', 'success'), leg('3.13', 'success'), leg('3.14', 'success'), { name: 'relevance (capture-host)', steps: [] }];
  const irrelevant = [leg('3.12', 'skipped'), leg('3.13', 'skipped'), leg('3.14', 'skipped')];
  ok('suiteRan: pytest passed on every leg', suiteRan(ran, P) === true);
  ok('suiteRan: a run that skipped pytest as irrelevant did not run the suite', suiteRan(irrelevant, P) === false);
  ok('suiteRan: one leg that skipped pytest fails the proof', suiteRan([leg('3.12', 'success'), leg('3.13', 'skipped')], P) === false);
  ok('suiteRan: no test leg at all fails the proof', suiteRan([{ name: 'relevance (capture-host)', steps: [] }], P) === false);
  ok('suiteRan: the unexpanded matrix literal is no leg', suiteRan([{ name: 'test (py${{ matrix.python-version }})', steps: [] }], P) === false);
  const twoRuns = [R({ id: 7, html_url: 'https://example.invalid/run/7' }), R({ id: 8, html_url: 'https://example.invalid/run/8' })];
  const jobsOf = (r) => (r.id === 7 ? irrelevant : ran);
  ok('with a proof, an irrelevant green twin is passed over for one that ran the suite', pickReuse({ ...base, runs: twoRuns, proof: P, jobsOf }).run?.id === 8);
  const none = pickReuse({ ...base, runs: [twoRuns[0]], proof: P, jobsOf });
  ok('with a proof and no run that ran the suite, the full run goes ahead and names why', none.reused === false && /none ran the suite step/.test(none.reason));
  ok(
    'the proof reads at most MAX_PROOF_READS runs',
    (() => {
      let n = 0;
      pickReuse({ ...base, runs: Array.from({ length: 9 }, (_, i) => R({ id: i })), proof: P, jobsOf: () => (n++, irrelevant) });
      return n === MAX_PROOF_READS;
    })()
  );
  // Shrike 513: tests.yml defers its six shards on a draft, and that run still reads green.
  const TP = SUITE_PROOF['tests.yml'];
  const shard = (k, c, n = 6) => ({ name: `suite (shard ${k}/${n})`, steps: [{ name: `GanglioR test suite — shard ${k}/${n}`, conclusion: c }] });
  const six = [1, 2, 3, 4, 5, 6].map((k) => shard(k, 'success'));
  const deferred = [
    { name: 'suite (shard ${{ matrix.shard }}/6)', conclusion: 'skipped', steps: [] },
    { name: 'shard-union + build + provenance', steps: [] },
    { name: 'test', steps: [] }
  ];
  ok('tests.yml: six shards that ran the suite prove it', suiteRan(six, TP) === true);
  ok('tests.yml: a deferred draft run (the skipped matrix literal) proves nothing', suiteRan(deferred, TP) === false);
  ok('tests.yml: five of six shard legs fail the proof', suiteRan(six.slice(0, 5), TP) === false);
  ok('tests.yml: one shard listed twice does not stand in for a missing one', suiteRan([...six.slice(0, 5), six[0]], TP) === false);
  ok('tests.yml: legs that disagree on the total fail the proof', suiteRan([...six.slice(0, 5), shard(6, 'success', 7)], TP) === false);
  ok('tests.yml: one shard that skipped its suite step fails the proof', suiteRan([...six.slice(0, 5), shard(6, 'skipped')], TP) === false);
  ok('tests.yml: a deferred draft twin is passed over for a run that ran every shard', pickReuse({ ...base, runs: twoRuns, proof: TP, jobsOf: (r) => (r.id === 7 ? deferred : six) }).run?.id === 8);
  ok('tests.yml: a deferred draft twin alone never reuses', pickReuse({ ...base, runs: [twoRuns[0]], proof: TP, jobsOf: () => deferred }).reused === false);
  ok(
    'proofReads is the set the decision reads',
    (() => {
      const seen = [];
      const cands = Array.from({ length: 9 }, (_, i) => R({ id: i }));
      pickReuse({ ...base, runs: cands, proof: P, jobsOf: (r) => (seen.push(r.id), irrelevant) });
      return (
        seen.join() ===
        proofReads(cands)
          .map((r) => r.id)
          .join()
      );
    })()
  );
  const ifPr = "jobs:\n  a:\n    if: ${{ github.event_name == 'pull_request' }}\n    run: node tools/ci-tree-reuse.mjs --workflow w.yml\n";
  ok('a calling workflow with a pull_request if: and no proof is named', workflowsLackingProof({ 'w.yml': ifPr }, {}).join() === 'w.yml');
  ok('a calling workflow with a proof entry is not named', workflowsLackingProof({ 'w.yml': ifPr }, { 'w.yml': P }).length === 0);
  ok(
    'a pull_request test outside an if: (concurrency) does not name a workflow',
    workflowsLackingProof({ 'w.yml': "cancel-in-progress: ${{ github.event_name == 'pull_request' }}\nrun: node tools/ci-tree-reuse.mjs --workflow w.yml\n" }, {}).length === 0
  );
  ok('a workflow that does not call the tool is not named', workflowsLackingProof({ 'w.yml': ifPr.replace('w.yml', 'x.yml') }, {}).length === 0);
  const callers = {};
  for (const w of ['tests.yml', 'local-steps.yml', 'capture-host-ci.yml']) callers[w] = readFileSync(new URL(`../.github/workflows/${w}`, import.meta.url), 'utf8');
  ok('every calling workflow that branches on a pull_request names its proof', workflowsLackingProof(callers).length === 0);
  ok('without the tests.yml entry the guard names tests.yml', workflowsLackingProof(callers, { 'capture-host-ci.yml': P }).join() === 'tests.yml');
  ok('a treeless run is counted in the refusal', /1 green pull_request run\(s\) carried no head-commit tree/.test(pickReuse({ ...base, runs: [R({ head_commit: null })] }).reason));
  ok(
    'the refusal names how many runs it read',
    /among the 3 green run\(s\) read/.test(pickReuse({ ...base, runs: [R({ conclusion: 'failure' }), R({ event: 'push' }), R({ event: 'schedule' })] }).reason)
  );
  ok('a refusal with no treeless run says nothing of one', !/head-commit/.test(pickReuse({ ...base, runs: [] }).reason));
  ok('errText: an Error gives its message', errText(new Error('boom')) === 'boom');
  ok('errText: a thrown string names itself', errText('the API is down') === 'the API is down');
  ok('errText: a thrown undefined never reads as undefined', errText(undefined) === 'an error with no message');
  ok('an unknown tree never reuses', pickReuse({ ...base, tree: null, runs: [R({})] }).reused === false);
  ok('a run with no head_commit is not reused', pickReuse({ ...base, runs: [R({ head_commit: null })] }).reused === false);
  ok('no runs gives a named reason', /no green pull_request run/.test(pickReuse({ ...base, runs: [] }).reason));
  ok('the match picks the green twin among others', pickReuse({ ...base, runs: [R({ conclusion: 'failure' }), R({ html_url: 'https://example.invalid/run/2' })] }).run.html_url.endsWith('/2'));
  const s = summaryLines(pickReuse({ ...base, runs: [R({})] }), { sha: 'd'.repeat(40), tree: T, workflow: 'tests.yml' }).join('\n');
  ok('the summary names the run URL, head commit and tree', s.includes('example.invalid/run/1') && s.includes('b'.repeat(40)) && s.includes(T) && s.includes('event `pull_request`'));
  ok(
    'a full run names its reason in the summary',
    summaryLines(pickReuse({ ...base, runs: [] }), { sha: 'd', tree: T, workflow: 'w' })
      .join('\n')
      .includes('Reason: no green')
  );
  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

// ── the job ─────────────────────────────────────────────────────────────────────────────────
async function main() {
  function emit(lines, reused) {
    const out = process.env.GITHUB_OUTPUT;
    const sum = process.env.GITHUB_STEP_SUMMARY;
    if (out) appendFileSync(out, `reused=${reused}\n`);
    if (sum) appendFileSync(sum, lines.join('\n') + '\n');
    console.log(lines.join('\n'));
    console.log(`reused=${reused}`);
  }

  const i = process.argv.indexOf('--workflow');
  const workflow = i > 0 ? process.argv[i + 1] : null;
  const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_SHA: sha, GITHUB_REPOSITORY: repo, GH_TOKEN: token } = process.env;
  const apiBase = process.env.GITHUB_API_URL || 'https://api.github.com';
  try {
    if (!workflow) throw new Error('--workflow <file.yml> is required');
    if (event !== 'push' || ref !== 'refs/heads/main') {
      emit(summaryLines(pickReuse({ event, ref, tree: null, runs: [] }), { sha, tree: null, workflow }), false);
      process.exit(0);
    }
    if (!token || !repo || !sha) throw new Error('GH_TOKEN, GITHUB_REPOSITORY and GITHUB_SHA are required');
    // The tree of the commit this push tested, by its SHA: never whatever the workspace checked out.
    const tree = execFileSync('git', ['rev-parse', '--verify', `${sha}^{tree}`], { encoding: 'utf8', cwd: ROOT }).trim();
    const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
    const get = async (path) => {
      const res = await fetch(`${apiBase}/repos/${repo}/${path}`, { headers });
      if (!res.ok) throw new Error(`the API answered ${res.status} for ${path.split('?')[0]}`);
      return res.json();
    };
    // A PR head run can be hours older than the merge, so read up to RUN_PAGES pages of green runs
    // and stop at the first page that holds a candidate.
    let runs = [];
    for (let page = 1; page <= RUN_PAGES; page++) {
      runs = runs.concat((await get(`actions/workflows/${encodeURIComponent(workflow)}/runs?status=success&per_page=100&page=${page}`)).workflow_runs || []);
      if (reuseCandidates({ event, ref, tree, runs }).length) break;
    }
    const proof = SUITE_PROOF[workflow] || null;
    const jobs = new Map();
    if (proof) for (const r of proofReads(reuseCandidates({ event, ref, tree, runs }))) jobs.set(r.id, (await get(`actions/runs/${r.id}/jobs?per_page=100`)).jobs || []);
    const d = pickReuse({ event, ref, tree, runs, proof, jobsOf: (r) => jobs.get(r.id) || [] });
    emit(summaryLines(d, { sha, tree, workflow }), d.reused);
  } catch (e) {
    emit([`### ${workflow || 'workflow'}: full run`, '', `Reason: the reuse check could not decide (${errText(e)}), so the full workflow runs.`, ''], false);
  }
  process.exit(0);
}
if (CLI) await main();
