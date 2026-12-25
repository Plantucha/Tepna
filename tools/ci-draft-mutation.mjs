#!/usr/bin/env node
/*
 * tools/ci-draft-mutation.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *
 * THE UNDRAFT RUN SKIPS A MUTATION JOB ONLY WHEN THE EARLIER RUN OF THE SAME HEAD PASSED IT.
 *
 * `capture-host-ci.yml` runs its two mutation jobs on a draft pull request, and it runs them again
 * on the same head when the walker undrafts the PR (`ready_for_review`). Rook measured 264
 * job-minutes of that repeat in 26 PRs (board #25641 section 5, decision #25646).
 *
 * THE RULE. On a `ready_for_review` event this tool reads the runs of this workflow on the head
 * commit of the PR. It takes the NEWEST earlier run, and no other. A job is DONE only when ALL hold:
 *   - that run's event is `pull_request` and its head SHA is this head SHA;
 *   - that run is `completed` with the conclusion `success`;
 *   - the run holds exactly ONE job with the name of the mutation job;
 *   - that job is `completed` with the conclusion `success`.
 * Each other state gives the full job: no earlier run, a red run, a cancelled run, a run that still
 * runs, a job that was skipped or is absent, a job list that the API cut short.
 *
 * A SKIP NEVER STANDS FOR A RED JOB. GitHub counts a skipped required job as a pass. So the answer
 * `true` goes out only for the one state above, and each other state writes `false`.
 *
 * THE NEWEST RUN, NEVER ANY GREEN ONE. An older green run of the head does not speak when a newer
 * run of the same head is red. The newer run is the last word on that head.
 *
 * IT FAILS OPEN, TO THE FULL JOB. Any error (no token, an API failure, an event file that does not
 * parse) writes `false` for both jobs and exits 0. A broken check costs runner time, never a check.
 *
 * WHAT A SKIP DOES NOT RE-EXAMINE. The head is the same, so the merge base of the PR is the same
 * and the mutants are the same. Main can move between the two runs, and the earlier run killed
 * the mutants with the tests of the earlier main. Two facts bound that:
 *   - A PR that merges in a merge-queue batch. The batch is a `synchronize` or `opened` event on a
 *     `mergify/merge-queue/` head, never `ready_for_review`, so `mutation (diff-scoped)` runs in
 *     full there.
 *   - A PR that merges with no batch: 102 of 787 merged PRs (board #25652). Its head already holds
 *     main, so the earlier run of that head tested the same tree.
 *
 * THE BASE BRANCH IS NOT COMPARED (Tern, board #25666 section 1). If a PR changes its base branch
 * between the two runs, the earlier run read another difference, and this tool still gives a skip.
 * That is rare. It is a known limit, and no code guards it.
 *
 * WRITE-ROOT READING (briefs/WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md §3): this tool takes no root
 * for a write. Every write lands OUTSIDE the work tree: the two files the runner names in
 * GITHUB_OUTPUT and GITHUB_STEP_SUMMARY. The selftest reads one workflow file beside this module.
 *
 * USAGE
 *   node tools/ci-draft-mutation.mjs              # in the `changes` job; needs GH_TOKEN, actions: read
 *   node tools/ci-draft-mutation.mjs --selftest   # known-answer; makes no network call
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { isCliEntry } from './argv-guard.mjs';

export const WORKFLOW = 'capture-host-ci.yml';
export const SKIP_ACTION = 'ready_for_review';
/** Workflow job id → { the job's `name:`, the output key that the job's `if:` reads }. */
export const JOBS = {
  'mutation-diff': { name: 'mutation (diff-scoped)', output: 'mutation_diff_done' },
  'mutation-lines': { name: 'mutation of changed lines (advisory)', output: 'mutation_lines_done' }
};
const SHA = /^[0-9a-f]{40}$/;

/** Each job id with `false`: the answer of every state that is not the one proven pass. */
function allFull() {
  return Object.fromEntries(Object.keys(JOBS).map((id) => [id, false]));
}

/** A run number that orders two runs, or null when the API gave none. */
function runOrder(r) {
  return Number.isInteger(r?.run_number) ? r.run_number : null;
}

/**
 * The newest earlier run of this workflow on this head: a `pull_request` run that is not this run.
 * Null when there is none. A run with no run number cannot be ordered, so it makes the answer null.
 */
export function newestEarlierRun({ runs, runId, headSha }) {
  const cands = (runs || []).filter((r) => r && r.event === 'pull_request' && r.head_sha === headSha && String(r.id) !== String(runId));
  if (!cands.length || cands.some((r) => runOrder(r) === null)) return null;
  return cands.reduce((a, b) => (runOrder(b) > runOrder(a) ? b : a));
}

/** True when the job list holds exactly one job of that name and it is completed with success. */
export function jobPassed(jobs, name) {
  const hits = (jobs || []).filter((j) => j && j.name === name);
  return hits.length === 1 && hits[0].status === 'completed' && hits[0].conclusion === 'success';
}

/**
 * The decision, a pure function. `runs` are GitHub workflow-run objects of this workflow on the head.
 * `jobsOf(run)` returns `{ jobs, complete }`; `complete` is false when the API cut the list short.
 * Returns `{ done: { <job id>: boolean }, run, reason }`. `done` is true ONLY for a proven pass.
 */
export function decide({ event, action, headSha, runId, runs, jobsOf = () => ({ jobs: [], complete: false }) }) {
  const full = (reason, run = null) => ({ done: allFull(), run, reason });
  if (event !== 'pull_request' || action !== SKIP_ACTION) return full(`not an undraft (event=${event}, action=${action})`);
  if (!SHA.test(String(headSha || ''))) return full('the head SHA of the pull request is unknown');
  if (runId === null || runId === undefined || runId === '') return full('the id of this run is unknown');
  const run = newestEarlierRun({ runs, runId, headSha });
  if (!run) return full(`no earlier run of this workflow on head ${headSha} that can be ordered, among the ${(runs || []).length} run(s) read`);
  if (run.status !== 'completed') return full(`the earlier run of this head did not end (status=${run.status})`, run);
  if (run.conclusion !== 'success') return full(`the earlier run of this head ended with ${run.conclusion}`, run);
  const { jobs, complete } = jobsOf(run) || {};
  if (complete !== true) return full('the job list of the earlier run is not complete', run);
  const done = Object.fromEntries(Object.entries(JOBS).map(([id, j]) => [id, jobPassed(jobs, j.name)]));
  const ran = Object.keys(done).filter((id) => !done[id]);
  return { done, run, reason: ran.length ? `the earlier run did not pass: ${ran.map((id) => JOBS[id].name).join(', ')}` : null };
}

/** The `key=value` lines for GITHUB_OUTPUT. */
export function outputLines(d) {
  return Object.entries(JOBS).map(([id, j]) => `${j.output}=${d.done[id] === true}`);
}

/** The job-summary lines: each job's answer, the earlier run, and the reason for a full job. */
export function summaryLines(d, { headSha }) {
  const lines = [`### ${WORKFLOW}: the mutation jobs at the undraft`, ''];
  for (const [id, j] of Object.entries(JOBS)) lines.push(`- \`${j.name}\`: ${d.done[id] === true ? 'skipped, the earlier run of this head passed it' : 'full run'}`);
  if (d.run) lines.push(`- earlier run: ${d.run.html_url} (status \`${d.run.status}\`, conclusion \`${d.run.conclusion}\`)`);
  lines.push(`- head: \`${headSha}\``);
  if (d.reason) lines.push('', `Reason: ${d.reason}.`);
  lines.push('');
  return lines;
}

/** A thrown value as a message that names something, for a non-Error throw too. */
export function errText(e) {
  if (e instanceof Error && e.message) return e.message;
  const t = String(e);
  return t && t !== 'undefined' ? t : 'an error with no message';
}

/** The `if:` line of one job of a workflow text, or null. */
export function jobIf(text, id) {
  const m = new RegExp(`^  ${id}:\\n(?:    .*\\n|\\n)*?    if: (.*)$`, 'm').exec(text);
  return m ? m[1] : null;
}

/** What the workflow text lacks for this tool to decide and for each job to obey it. Empty when wired. */
export function wiringGaps(text) {
  const gaps = [];
  for (const [id, j] of Object.entries(JOBS)) {
    const cond = jobIf(text, id);
    if (cond === null) gaps.push(`job ${id} has no if:`);
    else if (!cond.includes(`needs.changes.outputs.${j.output} != 'true'`)) gaps.push(`job ${id} does not read ${j.output}`);
    /* The name is compared as a string: a literal never goes into a RegExp here, so nothing needs an escape. */
    const nm = new RegExp(`^  ${id}:\\n(?:    .*\\n|\\n)*?    name: (.*)$`, 'm').exec(text);
    if (!nm || nm[1].trim() !== j.name) gaps.push(`job ${id} is not named "${j.name}"`);
    if (!new RegExp(`^      ${j.output}: \\$\\{\\{ steps\\.draftmut\\.outputs\\.${j.output} \\}\\}`, 'm').test(text)) gaps.push(`the changes job does not export ${j.output}`);
  }
  const step = /^      - id: draftmut\n((?: {8}.*\n)+)/m.exec(text);
  if (!step) gaps.push('no draftmut step');
  else {
    if (!step[1].includes(`github.event.action == '${SKIP_ACTION}'`)) gaps.push(`the draftmut step does not test for ${SKIP_ACTION}`);
    if (!step[1].includes('run: node tools/ci-draft-mutation.mjs')) gaps.push('the draftmut step does not run this tool');
    if (!/GH_TOKEN: \$\{\{ github\.token \}\}/.test(step[1])) gaps.push('the draftmut step has no GH_TOKEN');
  }
  const changes = /^  changes:\n((?:    .*\n|\n)*?)(?=^  [a-z][a-z-]*:\n)/m.exec(text);
  const body = changes ? changes[1] : '';
  if (!/^      actions: read$/m.test(body)) gaps.push('the changes job has no actions: read');
  if (!/^      contents: read$/m.test(body)) gaps.push('the changes job has no contents: read');
  for (const f of ['/tools/ci-draft-mutation.mjs', '/tools/argv-guard.mjs']) if (!body.split('\n').includes(`            ${f}`)) gaps.push(`the changes job does not check out ${f}`);
  if (!new RegExp(`types: \\[[^\\]]*\\b${SKIP_ACTION}\\b`).test(text)) gaps.push(`the workflow does not start on ${SKIP_ACTION}`);
  return gaps;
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
  const H = 'a'.repeat(40);
  const R = (o) => Object.assign({ id: 7, run_number: 70, event: 'pull_request', head_sha: H, status: 'completed', conclusion: 'success', html_url: 'https://example.invalid/run/7' }, o);
  const J = (name, conclusion, status = 'completed') => ({ name, status, conclusion });
  const D = JOBS['mutation-diff'].name;
  const L = JOBS['mutation-lines'].name;
  const green = { jobs: [J(D, 'success'), J(L, 'success'), J('relevance (capture-host)', 'success')], complete: true };
  const base = { event: 'pull_request', action: 'ready_for_review', headSha: H, runId: 9 };
  const both = (d, v) => d.done['mutation-diff'] === v && d.done['mutation-lines'] === v;

  // The four cases of decision #25646.
  const pass1 = decide({ ...base, runs: [R({})], jobsOf: () => green });
  ok('SUCCESS: the earlier run of the head passed both jobs, so both are done', both(pass1, true) && pass1.reason === null && pass1.run.id === 7);
  const absent = decide({ ...base, runs: [], jobsOf: () => green });
  ok('ABSENT: no earlier run of the head gives the full jobs', both(absent, false) && /no earlier run/.test(absent.reason));
  const red = decide({ ...base, runs: [R({ conclusion: 'failure' })], jobsOf: () => green });
  ok('RED: an earlier run that ended with failure gives the full jobs', both(red, false) && /ended with failure/.test(red.reason));
  const running = decide({ ...base, runs: [R({ status: 'in_progress', conclusion: null })], jobsOf: () => green });
  ok('STILL RUNS: an earlier run that did not end gives the full jobs', both(running, false) && /did not end \(status=in_progress\)/.test(running.reason));

  ok('a queued earlier run gives the full jobs', both(decide({ ...base, runs: [R({ status: 'queued', conclusion: null })], jobsOf: () => green }), false));
  ok('a cancelled earlier run gives the full jobs', both(decide({ ...base, runs: [R({ conclusion: 'cancelled' })], jobsOf: () => green }), false));
  ok('a skipped earlier run gives the full jobs', both(decide({ ...base, runs: [R({ conclusion: 'skipped' })], jobsOf: () => green }), false));
  ok('a run with a null conclusion and the status completed gives the full jobs', both(decide({ ...base, runs: [R({ conclusion: null })], jobsOf: () => green }), false));
  const redJob = decide({ ...base, runs: [R({})], jobsOf: () => ({ jobs: [J(D, 'failure'), J(L, 'success')], complete: true }) });
  ok('a red job in a green run is not done, and its green twin is', redJob.done['mutation-diff'] === false && redJob.done['mutation-lines'] === true && redJob.reason.includes(D));
  const skipJob = decide({ ...base, runs: [R({})], jobsOf: () => ({ jobs: [J(D, 'skipped'), J(L, 'skipped')], complete: true }) });
  ok('a job that the earlier run skipped is not done: a skip is no pass', both(skipJob, false));
  ok('a job absent from the earlier run is not done', both(decide({ ...base, runs: [R({})], jobsOf: () => ({ jobs: [], complete: true }) }), false));
  ok('a job that still runs in a run that reads completed is not done', jobPassed([J(D, 'success', 'in_progress')], D) === false);
  ok('two jobs of one name are not done', jobPassed([J(D, 'success'), J(D, 'success')], D) === false);
  ok('two jobs of one name, one red, are not done', jobPassed([J(D, 'success'), J(D, 'failure')], D) === false);
  ok('a job list that the API cut short gives the full jobs', both(decide({ ...base, runs: [R({})], jobsOf: () => ({ ...green, complete: false }) }), false));
  ok('a job list with no word on its completeness gives the full jobs', both(decide({ ...base, runs: [R({})], jobsOf: () => ({ jobs: green.jobs }) }), false));
  ok('with no job reader the answer is the full jobs', both(decide({ ...base, runs: [R({})] }), false));
  ok('a job reader that returns nothing gives the full jobs', both(decide({ ...base, runs: [R({})], jobsOf: () => null }), false));

  // The newest earlier run is the last word.
  const newerRed = decide({ ...base, runs: [R({ id: 5, run_number: 50 }), R({ id: 6, run_number: 60, conclusion: 'failure' })], jobsOf: () => green });
  ok('an older green run does not speak when the newer run of the head is red', both(newerRed, false) && newerRed.run.id === 6);
  const newerGreen = decide({ ...base, runs: [R({ id: 6, run_number: 60 }), R({ id: 5, run_number: 50, conclusion: 'failure' })], jobsOf: () => green });
  ok('the newer green run speaks over an older red one, in any list order', both(newerGreen, true) && newerGreen.run.id === 6);
  ok('this run itself is never its own earlier run', both(decide({ ...base, runs: [R({ id: 9 })], jobsOf: () => green }), false));
  ok('this run is excluded when the id is a string', both(decide({ ...base, runId: '9', runs: [R({ id: 9 })], jobsOf: () => green }), false));
  ok('a run of another head is no earlier run', both(decide({ ...base, runs: [R({ head_sha: 'b'.repeat(40) })], jobsOf: () => green }), false));
  ok('a push run of the same head is no earlier run', both(decide({ ...base, runs: [R({ event: 'push' })], jobsOf: () => green }), false));
  ok('a run with no run number cannot be ordered, so the jobs run in full', both(decide({ ...base, runs: [R({}), R({ id: 8, run_number: undefined })], jobsOf: () => green }), false));
  let reads = 0;
  decide({ ...base, runs: [R({ conclusion: 'failure' })], jobsOf: () => (reads++, green) });
  ok('a red run costs no job read', reads === 0);

  // Only the undraft event asks.
  for (const action of ['opened', 'synchronize', 'reopened', undefined]) ok(`action ${action} never skips`, both(decide({ ...base, action, runs: [R({})], jobsOf: () => green }), false));
  ok('a push event never skips', both(decide({ ...base, event: 'push', runs: [R({})], jobsOf: () => green }), false));
  ok('an unknown head SHA never skips', both(decide({ ...base, headSha: undefined, runs: [R({ head_sha: undefined })], jobsOf: () => green }), false));
  ok('a short head SHA never skips', both(decide({ ...base, headSha: 'abc', runs: [R({ head_sha: 'abc' })], jobsOf: () => green }), false));
  ok('an unknown run id never skips', both(decide({ ...base, runId: undefined, runs: [R({})], jobsOf: () => green }), false));
  ok('an empty run id never skips', both(decide({ ...base, runId: '', runs: [R({})], jobsOf: () => green }), false));

  // What the runner reads.
  ok('the output of a pass is true for both keys', outputLines(pass1).join() === 'mutation_diff_done=true,mutation_lines_done=true');
  ok('the output of a red run is false for both keys', outputLines(red).join() === 'mutation_diff_done=false,mutation_lines_done=false');
  ok('the output of a mixed run names each job', outputLines(redJob).join() === 'mutation_diff_done=false,mutation_lines_done=true');
  ok('a done value that is not the boolean true writes false', outputLines({ done: { 'mutation-diff': 'true', 'mutation-lines': 1 } }).join() === 'mutation_diff_done=false,mutation_lines_done=false');
  const s = summaryLines(pass1, { headSha: H }).join('\n');
  ok(
    'the summary of a skip names the earlier run and the head',
    s.includes('example.invalid/run/7') && s.includes(H) && s.includes('skipped, the earlier run of this head passed it') && !s.includes('Reason:')
  );
  const sr = summaryLines(red, { headSha: H }).join('\n');
  ok('the summary of a full run names its reason and no skip', sr.includes('Reason: the earlier run of this head ended with failure.') && !sr.includes('skipped,'));
  ok('the summary of an absent run names no run', !summaryLines(absent, { headSha: H }).join('\n').includes('earlier run:'));
  ok('errText: an Error gives its message', errText(new Error('boom')) === 'boom');
  ok('errText: a thrown string names itself', errText('the API is down') === 'the API is down');
  ok('errText: a thrown undefined never reads as undefined', errText(undefined) === 'an error with no message');

  // The workflow obeys the answer.
  const wf = readFileSync(new URL(`../.github/workflows/${WORKFLOW}`, import.meta.url), 'utf8');
  const gaps = wiringGaps(wf);
  ok(`the workflow is wired to this tool (${gaps.join('; ') || 'no gap'})`, gaps.length === 0);
  for (const [id, j] of Object.entries(JOBS)) {
    const cut = wf.replace(` && needs.changes.outputs.${j.output} != 'true'`, '');
    ok(`a ${id} job that does not read its key is a gap`, cut !== wf && wiringGaps(cut).join() === `job ${id} does not read ${j.output}`);
    ok(`a ${id} job under another name is a gap`, wiringGaps(wf.replace(`    name: ${j.name}`, `    name: x ${j.name}`)).includes(`job ${id} is not named "${j.name}"`));
    ok(`a changes job that does not export ${j.output} is a gap`, wiringGaps(wf.replace(`      ${j.output}: `, `      x_${j.output}: `)).includes(`the changes job does not export ${j.output}`));
  }
  ok(
    'a step with no undraft test is a gap',
    wiringGaps(wf.replace(`github.event.action == '${SKIP_ACTION}'`, "github.event.action == 'opened'")).includes(`the draftmut step does not test for ${SKIP_ACTION}`)
  );
  ok('a workflow with no step is a gap', wiringGaps(wf.replace('      - id: draftmut\n', '      - id: other\n')).includes('no draftmut step'));
  ok('a changes job with no actions: read is a gap', wiringGaps(wf.replace(/(  changes:\n(?:.*\n)*?)      actions: read\n/, '$1')).includes('the changes job has no actions: read'));
  ok(
    'a changes job that does not check this tool out is a gap',
    wiringGaps(wf.replace('            /tools/ci-draft-mutation.mjs\n', '')).includes('the changes job does not check out /tools/ci-draft-mutation.mjs')
  );
  ok('a workflow that does not start on the undraft is a gap', wiringGaps(wf.replace(/, ready_for_review\]/, ']')).includes(`the workflow does not start on ${SKIP_ACTION}`));
  ok('jobIf: an absent job has no if', jobIf(wf, 'no-such-job') === null);

  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

// ── the job ─────────────────────────────────────────────────────────────────────────────────
async function main() {
  function emit(lines, d) {
    const out = process.env.GITHUB_OUTPUT;
    const sum = process.env.GITHUB_STEP_SUMMARY;
    const kv = outputLines(d);
    if (out) appendFileSync(out, kv.join('\n') + '\n');
    if (sum) appendFileSync(sum, lines.join('\n') + '\n');
    console.log(lines.join('\n'));
    console.log(kv.join('\n'));
  }

  const { GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: eventPath, GITHUB_RUN_ID: runId, GITHUB_REPOSITORY: repo, GH_TOKEN: token } = process.env;
  const apiBase = process.env.GITHUB_API_URL || 'https://api.github.com';
  let headSha = null;
  try {
    if (!eventPath) throw new Error('GITHUB_EVENT_PATH is required');
    const payload = JSON.parse(readFileSync(eventPath, 'utf8'));
    const action = payload?.action;
    headSha = payload?.pull_request?.head?.sha ?? null;
    if (event !== 'pull_request' || action !== SKIP_ACTION) {
      const d = decide({ event, action, headSha, runId, runs: [] });
      emit(summaryLines(d, { headSha }), d);
      process.exit(0);
    }
    if (!token || !repo || !runId) throw new Error('GH_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID are required');
    if (!SHA.test(String(headSha || ''))) throw new Error('the event names no head SHA of the pull request');
    const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
    const get = async (path) => {
      const res = await fetch(`${apiBase}/repos/${repo}/${path}`, { headers });
      if (!res.ok) throw new Error(`the API answered ${res.status} for ${path.split('?')[0]}`);
      return res.json();
    };
    const page = await get(`actions/workflows/${WORKFLOW}/runs?head_sha=${headSha}&event=pull_request&per_page=100`);
    const runs = page.workflow_runs || [];
    if (!Number.isInteger(page.total_count) || page.total_count > runs.length) throw new Error('the list of runs on this head is not complete');
    const run = newestEarlierRun({ runs, runId, headSha });
    let jobs = { jobs: [], complete: false };
    if (run && run.status === 'completed' && run.conclusion === 'success') {
      const jp = await get(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
      const list = jp.jobs || [];
      jobs = { jobs: list, complete: Number.isInteger(jp.total_count) && jp.total_count === list.length };
    }
    const d = decide({ event, action, headSha, runId, runs, jobsOf: () => jobs });
    emit(summaryLines(d, { headSha }), d);
  } catch (e) {
    const d = { done: allFull(), run: null, reason: `the check could not decide (${errText(e)}), so the mutation jobs run in full` };
    emit(summaryLines(d, { headSha }), d);
  }
  process.exit(0);
}
if (CLI) await main();
