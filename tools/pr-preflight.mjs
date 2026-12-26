#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * pr-preflight.mjs — the three gates a local `npm run check` cannot see, before the push.
 *
 * WHY THIS EXISTS. Measured 2026-12-02 (Kestrel, board #11325): 91 PRs merged that day and 27 of them
 * took more than two commits. Most of that rework came from gates a bird can run BEFORE the push —
 * `tools/pr-compliance.mjs` over the body, and the writing rules over each changeset. The local gate
 * reads the TREE, and a PR body is not in the tree, so `npm run check` greens a body CI then refuses.
 * The rejected option was one more CI gate: CI already catches each fault, but only after a push and
 * a queue slot.
 *
 *   node tools/pr-preflight.mjs <body.md>            # before `gh pr create`
 *   node tools/pr-preflight.mjs --pr 6626            # before each push to an open PR: body from GitHub
 *   node tools/pr-preflight.mjs <body.md> --base origin/main --json
 *   node tools/pr-preflight.mjs --selftest | --verdict-sample
 *
 * THREE STEPS, EVERY ONE RUN. The first failure does not stop the rest, because a bird wants one list
 * and one push, not three rounds:
 *   1. `tools/pr-compliance.mjs` with THIS body and the PR's own range. The required context of every
 *      PR. It reads the Rule 0 line, the `Fleet-Session:` trailer, a changeset when code moved, the
 *      writing rules over the body and over every NEW Markdown file, the closing keywords and the
 *      build outputs. Wiring it by hand is what birds forget: with no `PR_BODY` it bins `NOT_RUN`.
 *   2. The writing rules over every changeset the range ADDS OR MODIFIES. Check 1 reads a new file;
 *      an edit to a changeset already on the branch is this step's own ground.
 *   3. `tools/commit-shape.mjs` over the same range: a blanket-add or a ref-move shape.
 *
 * It is a pre-flight, never a verdict about the PR: GitHub decides. `--pr` is the only step that
 * reads the network, and it reads one body and the branch name of that PR. The branch must be the
 * local one. The commit is not compared: before a push the local commit is ahead of the PR.
 *
 * Exit 0 PASS · 1 a step failed · 2 it could not look (no body, bad range, a PR of another branch, no
 * step examined, or `pr-compliance` itself could not look: it is the required gate, so the two other
 * steps do not stand in for it).
 * ════════════════════════════════════════════════════════════════════════ */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { findings as steFindings, readGlossary } from './ste-lint.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require_ = createRequire(import.meta.url);
const TOOL = 'tools/pr-preflight.mjs';
const CRITERION = { name: 'preflight_failures', threshold: 0, unit: 'failures', direction: 'lte' };
const STEPS = ['pr-compliance', 'changeset-writing-rules', 'commit-shape'];

/* ── the pure half: one object out of the three steps' states ─────────────────────────────────────
   A step is `ok`, `failed` or `excluded`. EXCLUDED is a step that could not look — a shallow clone
   for `commit-shape`, a range with no changeset — and it stays inside `eligible` with its reason, so
   `checked + excluded = eligible` describes what this run actually examined (§🧾). Nothing examined
   at all is NOT_RUN, never a PASS. */
export function decide(steps) {
  const checked = steps.filter((s) => s.state === 'ok' || s.state === 'failed');
  const excluded = steps.filter((s) => s.state === 'excluded');
  const failed = steps.filter((s) => s.state === 'failed');
  const failures = failed.flatMap((s) => s.failures.map((f) => `${s.name}: ${f}`));
  const population = { checked: checked.length, eligible: steps.length, excluded: excluded.length };
  const result = {
    failures,
    steps: steps.map((s) => ({ name: s.name, state: s.state, failures: s.failures.length, reason: s.reason || null }))
  };
  /* NOT_RUN EXAMINED NOTHING, so it measured nothing: `result` is null, never a shell of zeroes that
     reads like a clean pre-flight (the contract refuses the shell). The step list still prints. */
  if (!checked.length)
    return {
      status: 'NOT_RUN',
      reason: `no step examined anything: ${excluded.map((s) => `${s.name} — ${s.reason || 'no reason given'}`).join('; ') || 'no step ran'}`,
      population,
      result: null
    };
  if (failures.length)
    return {
      status: 'FAIL',
      reason: `${failures.length} finding(s) CI would refuse: ${failures.slice(0, 4).join(' | ')}${failures.length > 4 ? ' | …' : ''}`,
      population,
      result
    };
  if (excluded.length)
    return {
      status: 'SHORTFALL',
      reason: `${checked.length} of ${steps.length} step(s) examined the branch; ${excluded.map((s) => `${s.name} — ${s.reason || 'no reason given'}`).join('; ')}`,
      population,
      result
    };
  return { status: 'PASS', reason: null, population, result };
}

/* ── the three steps ─────────────────────────────────────────────────────────────────────────────── */
function git(args) {
  return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', timeout: 30000 }).trim();
}

export function stepCompliance(body, { baseSha, headSha, headRef = null, run = spawnSync } = {}) {
  /* `PR_HEAD_REF` goes with the range, as `tools/pr-open.mjs` passes it: check 10 reads the branch
     name. An unread branch name is absent from the environment, never an empty text. */
  const env = { ...process.env, PR_BODY: body, PR_BASE_SHA: baseSha, PR_HEAD_SHA: headSha };
  if (headRef) env.PR_HEAD_REF = headRef;
  else delete env.PR_HEAD_REF;
  const r = run(process.execPath, [join(ROOT, 'tools', 'pr-compliance.mjs')], { encoding: 'utf8', timeout: 180000, env });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error) return { name: STEPS[0], state: 'excluded', reason: `the gate would not start: ${r.error.message}`, failures: [], out };
  /* A SIGNAL IS NOT A FAILURE OF THE BODY (CLAUDE.md §4c): the watchdog stops a child under memory
     pressure, and the status is then `null`. The step could not look, and it names the signal. */
  if (r.signal) return { name: STEPS[0], state: 'excluded', reason: `a signal stopped the gate: ${r.signal}`, failures: [], out };
  const lines = out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  /* EXIT 2 IS THE GATE'S OWN "IT COULD NOT LOOK": no check failed and one or more were blind. The
     reason is the gate's line, cut at 300 characters. */
  if (r.status === 2) {
    const why = lines.find((l) => /UNEXAMINED|could not look/.test(l)) || lines[0] || 'the gate printed no reason';
    return { name: STEPS[0], state: 'excluded', reason: `the gate exited 2, it could not look: ${why.replace(/^pr-compliance:\s*/, '').slice(0, 300)}`, failures: [], out };
  }
  /* ITS OWN LINES, never a guess from the exit code: the gate names each failed check, and a bird
     fixes a named check. The code alone says "something", which costs the next read. THE MARK IS THE
     ONE THE GATE PRINTS, U+2715. This filter read U+2717 until 2026-12-26, so no line of the real
     gate had a name (board #26983 PF-1); a selftest leg now reads a line from the gate itself. */
  const named = lines.filter((l) => /^(✕|✗|FAIL|- )/.test(l) && l.length > 2).map((l) => l.replace(/^(✕|✗|FAIL:?|- )\s*/, ''));
  if (r.status === 0) return { name: STEPS[0], state: 'ok', reason: null, failures: [], out };
  return {
    name: STEPS[0],
    state: 'failed',
    reason: null,
    failures: named.length ? named : [`the gate exited ${r.status} — read its output`],
    out
  };
}

export function stepChangesets(paths, read, glossary) {
  if (!paths.length) return { name: STEPS[1], state: 'excluded', reason: 'the range adds or changes no changeset', failures: [] };
  const failures = [];
  for (const p of paths) {
    const f = steFindings(read(p), glossary);
    for (const x of f.slice(0, 3)) failures.push(`${p}:${x.line} ${x.rule} — ${x.detail}`);
    if (f.length > 3) failures.push(`${p}: ${f.length - 3} more finding(s)`);
  }
  return { name: STEPS[1], state: failures.length ? 'failed' : 'ok', reason: null, failures };
}

export function stepCommitShape(range, { run = spawnSync } = {}) {
  const r = run(process.execPath, [join(ROOT, 'tools', 'commit-shape.mjs'), '--json', '--range', range], { encoding: 'utf8', timeout: 120000 });
  if (r.error) return { name: STEPS[2], state: 'excluded', reason: `the gate would not start: ${r.error.message}`, failures: [] };
  let v = null;
  try {
    v = JSON.parse(String(r.stdout || '').trim());
  } catch {
    /* reported as an exclusion below: an unparseable object is a gate that did not decide */
  }
  if (!v || !v.status) return { name: STEPS[2], state: 'excluded', reason: `the gate printed no verdict (exit ${r.status})`, failures: [] };
  /* NOT_RUN could not look, and that is an exclusion. NOT_APPLICABLE LOOKED and the rule does not
     bind — an ordinary range deletes no changeset and adds no root file — so the step is ok, with the
     gate's own sentence kept beside it. Reading the two the same way would print SHORTFALL on nearly
     every pull request, and a reader would learn to ignore it. */
  if (v.status === 'NOT_RUN') return { name: STEPS[2], state: 'excluded', reason: v.reason || 'the gate reports NOT_RUN', failures: [] };
  if (v.status === 'PASS' || v.status === 'NOT_APPLICABLE')
    return { name: STEPS[2], state: 'ok', reason: v.status === 'NOT_APPLICABLE' ? v.reason || 'no shape rule binds on this range' : null, failures: [] };
  return { name: STEPS[2], state: 'failed', reason: null, failures: [v.reason || `the gate reports ${v.status}`] };
}

/* ── CLI ─────────────────────────────────────────────────────────────────────────────────────────── */
/**
 * The body and the branch of one PR, out of the text `gh pr view --json body,headRefName` printed.
 * An answer that is not that object, an empty body and an absent branch name each give a reason.
 */
export function prAnswer(n, text) {
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* reported below: an unreadable answer is not an empty body */
  }
  if (!j || typeof j !== 'object') return { body: null, headRef: null, reason: `gh printed no object for PR #${n}` };
  if (typeof j.body !== 'string' || !j.body.trim()) return { body: null, headRef: null, reason: `PR #${n} has an empty body` };
  if (typeof j.headRefName !== 'string' || !j.headRefName) return { body: null, headRef: null, reason: `gh named no branch for PR #${n}` };
  return { body: j.body, headRef: j.headRefName, reason: null };
}

/**
 * Why the body of PR `n` may not be judged with the local range, or `null`. THE BRANCH NAME ONLY
 * (board #27013): this tool runs before each push to an open PR, so the local commit is ahead of the
 * head of the PR in normal use, and a comparison of the commit would refuse each correct run.
 */
export function prBranchRefusal(n, prRef, localRef) {
  if (!localRef) return `the checkout is on no branch, so PR #${n} (branch ${prRef}) cannot be held against it`;
  if (prRef !== localRef) return `PR #${n} is the branch ${prRef}, and the checkout is on ${localRef}: the body of one PR and the range of another is no pair`;
  return null;
}

function bodyFromPr(n) {
  const r = spawnSync('gh', ['pr', 'view', String(n), '--json', 'body,headRefName'], { encoding: 'utf8', timeout: 60000 });
  if (r.error || r.status !== 0) return { body: null, headRef: null, reason: `gh would not read PR #${n}: ${(r.stderr || (r.error && r.error.message) || '').trim().slice(0, 160)}` };
  return prAnswer(n, String(r.stdout || ''));
}

/** The local branch name, or `null` on a detached head and when git names none. */
function localBranch() {
  try {
    const b = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    return b && b !== 'HEAD' ? b : null;
  } catch {
    return null;
  }
}

function verdictOf(d, { commit, commitReason, evidence }) {
  const V = require_(join(ROOT, 'verdict.js'));
  return V.make({
    gate: 'pr-preflight',
    status: d.status,
    reason: d.reason,
    criterion: CRITERION,
    population: d.population,
    result: d.result,
    evidence,
    producedBy: { tool: TOOL, commit, commitReason }
  });
}

function commitOf() {
  try {
    const sha = git(['rev-parse', '--short', 'HEAD']);
    return sha ? { commit: sha, commitReason: undefined } : { commit: null, commitReason: 'git named no HEAD for the tool directory' };
  } catch (e) {
    return { commit: null, commitReason: `git would not read the tool directory: ${String((e && e.code) || e).slice(0, 80)}` };
  }
}

function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--base', '--pr'], boolean: ['--json', '--selftest', '--verdict-sample'], positional: true }, { tool: 'pr-preflight' });
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    const d = decide([
      { name: STEPS[0], state: 'ok', failures: [] },
      { name: STEPS[1], state: 'ok', failures: [] },
      { name: STEPS[2], state: 'ok', failures: [] }
    ]);
    process.stdout.write(`${JSON.stringify(verdictOf(d, { commit: null, commitReason: '--verdict-sample: synthetic steps, no code identity claimed', evidence: [TOOL] }))}\n`);
    return;
  }
  const val = (f) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : null;
  };
  const asJson = argv.includes('--json');
  const prNum = val('--pr');
  /* `positionalArgs` owns the arity: a bare dash test reads a flag's VALUE as the body path when the
     value repeats a positional, and the hand-rolled equality that stood here covered one flag each
     (gate `tools · argv-guard · source-scan`). The two lists stay LITERAL, because the flag-declaration
     gate reads `valued: [` out of this source text, and the selftest pins the behaviour they share. */
  const file = positionalArgs(argv, { valued: ['--base', '--pr'] })[0] || null;

  let body = null;
  const headRef = localBranch();
  if (file) {
    if (!existsSync(file)) {
      process.stderr.write(`pr-preflight: no such body file: ${file}\n`);
      process.exit(2);
    }
    body = readFileSync(file, 'utf8');
  } else if (prNum) {
    const got = bodyFromPr(prNum);
    if (!got.body) {
      process.stderr.write(`pr-preflight: ${got.reason}\n`);
      process.exit(2);
    }
    const other = prBranchRefusal(prNum, got.headRef, headRef);
    if (other) {
      process.stderr.write(`pr-preflight: ${other}\n`);
      process.exit(2);
    }
    body = got.body;
  } else {
    process.stderr.write('usage: node tools/pr-preflight.mjs <body.md> | --pr <n> [--base origin/main] [--json]\n');
    process.exit(2);
  }

  const base = val('--base') || 'origin/main';
  let baseSha;
  let headSha;
  try {
    headSha = git(['rev-parse', 'HEAD']);
    baseSha = git(['merge-base', base, 'HEAD']);
  } catch (e) {
    process.stderr.write(`pr-preflight: the range ${base}..HEAD would not resolve: ${String((e && e.message) || e).slice(0, 160)}\n`);
    process.exit(2);
  }

  const changesets = git(['diff', '--name-only', '--diff-filter=AM', `${baseSha}...${headSha}`, '--', 'changes'])
    .split('\n')
    .filter((p) => p.endsWith('.md'));
  const glossary = readGlossary(ROOT);
  const steps = [stepCompliance(body, { baseSha, headSha, headRef }), stepChangesets(changesets, (p) => readFileSync(join(ROOT, p), 'utf8'), glossary), stepCommitShape(`${baseSha}..${headSha}`)];
  const d = decide(steps);
  const v = verdictOf(d, { ...commitOf(), evidence: [TOOL, 'tools/pr-compliance.mjs', 'tools/commit-shape.mjs', 'tools/ste-lint.mjs'] });

  if (asJson) process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
  else {
    process.stdout.write(`pr-preflight · body ${file ? file : `PR #${prNum}`} · range ${baseSha.slice(0, 9)}..${headSha.slice(0, 9)} · ${changesets.length} changeset(s)\n`);
    for (const s of steps) {
      const mark = s.state === 'ok' ? '✓' : s.state === 'failed' ? '✗' : '⊘';
      process.stdout.write(`  ${mark} ${s.name}${s.state === 'excluded' ? ` — ${s.reason}` : ''}\n`);
      for (const f of s.failures) process.stdout.write(`      ${f}\n`);
    }
    process.stdout.write(`VERDICT (tepna.verdict/1): ${JSON.stringify(v)}\n`);
  }
  process.exit(exitFor(d.status, steps));
}

/**
 * The exit code. A failure is 1. NOT_RUN is 2. A run where `pr-compliance` could not look is 2 also,
 * with no failure: that step is the required context of every PR. An exit 0 there would let a caller
 * that reads the code push a body nothing judged. The other exclusions keep 0, as before.
 */
export function exitFor(status, steps) {
  if (status === 'FAIL') return 1;
  if (status === 'NOT_RUN') return 2;
  return steps.some((s) => s.name === STEPS[0] && s.state === 'excluded') ? 2 : 0;
}

/* ── selftest ────────────────────────────────────────────────────────────────────────────────────── */
function selftest() {
  let n = 0;
  let bad = 0;
  const ok = (m, c, detail = '') => {
    n++;
    if (c) process.stdout.write(`ok  ${m}\n`);
    else {
      bad++;
      process.stderr.write(`SELFTEST FAIL: ${m}${detail ? ` — ${detail}` : ''}\n`);
    }
  };
  const S = (name, state, failures = [], reason = null) => ({ name, state, failures, reason });

  const allOk = decide([S(STEPS[0], 'ok'), S(STEPS[1], 'ok'), S(STEPS[2], 'ok')]);
  ok('three clean steps are a PASS over three checked', allOk.status === 'PASS' && allOk.population.checked === 3 && allOk.reason === null, JSON.stringify(allOk.population));

  const oneFail = decide([S(STEPS[0], 'failed', ['body misses the Rule 0 line']), S(STEPS[1], 'ok'), S(STEPS[2], 'ok')]);
  ok(
    'a failed step is a FAIL that names the step and the finding',
    oneFail.status === 'FAIL' && oneFail.result.failures[0] === 'pr-compliance: body misses the Rule 0 line',
    JSON.stringify(oneFail.result.failures)
  );

  /* AN EXCLUDED STEP IS NOT A PASS. A range with no changeset and a shallow clone are both "it could
     not look", and a tool that greened them taught a bird to read a green as full coverage. */
  const short = decide([S(STEPS[0], 'ok'), S(STEPS[1], 'excluded', [], 'the range adds or changes no changeset'), S(STEPS[2], 'ok')]);
  ok('a step that could not look gives SHORTFALL, never PASS', short.status === 'SHORTFALL' && short.population.excluded === 1 && /no changeset/.test(short.reason), short.status);

  const none = decide([S(STEPS[0], 'excluded', [], 'the gate would not start'), S(STEPS[1], 'excluded', [], 'no changeset'), S(STEPS[2], 'excluded', [], 'shallow clone')]);
  ok(
    'nothing examined is NOT_RUN, with a null result and every reason named',
    none.status === 'NOT_RUN' && none.result === null && none.population.checked === 0 && /shallow clone/.test(none.reason),
    none.status
  );

  /* THE BODY PATH COMES AFTER A VALUED FLAG. A bare dash test read `--pr`'s own value as the body
     when that value repeated a positional, so the pick is the helper's and these two pin it. */
  ok(
    'the body path is read after a valued flag, never the flag value',
    positionalArgs(['--pr', '6646', 'body.md'], { valued: ['--base', '--pr'] })[0] === 'body.md',
    JSON.stringify(positionalArgs(['--pr', '6646', 'body.md'], { valued: ['--base', '--pr'] }))
  );
  ok(
    'a valued flag whose value repeats the positional still leaves one positional',
    positionalArgs(['--base', 'body.md', 'body.md'], { valued: ['--base', '--pr'] }).length === 1,
    JSON.stringify(positionalArgs(['--base', 'body.md', 'body.md'], { valued: ['--base', '--pr'] }))
  );

  for (const d of [allOk, oneFail, short, none]) {
    const p = d.population;
    ok(`population closes on ${d.status}`, p.checked + p.excluded === p.eligible, JSON.stringify(p));
  }

  const V = require_(join(ROOT, 'verdict.js'));
  for (const d of [allOk, oneFail, short, none]) {
    const v = verdictOf(d, { commit: null, commitReason: 'the selftest builds the object outside any checkout read', evidence: [TOOL] });
    const ck = V.validate(v);
    ok(`the ${d.status} object validates against the contract`, ck.ok, (ck.errors || []).join('; '));
  }

  /* THE CHILD-PROCESS STEPS, with an injected runner: the states a real gate hands back. */
  const fakeRun = (res) => () => res;
  ok(
    'a green pr-compliance is ok, and a red one carries its own named checks',
    stepCompliance('b', { baseSha: 'a', headSha: 'b', run: fakeRun({ status: 0, stdout: 'all checks pass' }) }).state === 'ok' &&
      stepCompliance('b', { baseSha: 'a', headSha: 'b', run: fakeRun({ status: 1, stdout: '✗ body misses the Rule 0 line\nnoise' }) }).failures[0] === 'body misses the Rule 0 line'
  );
  ok('a pr-compliance that exits red with no named line still reports a failure', stepCompliance('b', { baseSha: 'a', headSha: 'b', run: fakeRun({ status: 7, stdout: '' }) }).failures.length === 1);
  {
    /* A LINE FROM THE GATE ITSELF, not a typed copy (board #27013): the real `pr-compliance` judges a
       made-up body over an empty range, and each failure it prints must come back by name. A typed
       mark agreed with this file and not with the gate for as long as both were typed here. */
    const real = stepCompliance('A made-up body with no search line and no trailer.', { baseSha: 'HEAD', headSha: 'HEAD' });
    ok(
      'the real pr-compliance gives each failure its own name',
      real.state === 'failed' && real.failures.length >= 2 && real.failures.every((f) => !/the gate exited/.test(f)) && real.failures.some((f) => /Rule 0/.test(f)),
      `${real.state} ${JSON.stringify(real.failures).slice(0, 300)}`
    );
    const seen = [];
    const spy = (_cmd, _args, opts) => (seen.push(opts.env), { status: 0, stdout: '' });
    stepCompliance('b', { baseSha: 'a', headSha: 'b', headRef: 'claude/x-kes', run: spy });
    stepCompliance('b', { baseSha: 'a', headSha: 'b', run: spy });
    ok(
      'the step passes the branch name as PR_HEAD_REF, and passes none when it has none',
      seen[0].PR_HEAD_REF === 'claude/x-kes' && !('PR_HEAD_REF' in seen[1]),
      JSON.stringify(seen.map((e) => e.PR_HEAD_REF))
    );

    const blind = stepCompliance('b', {
      baseSha: 'a',
      headSha: 'b',
      run: fakeRun({ status: 2, stderr: 'pr-compliance: ⏱ UNEXAMINED — 1 check(s) could not look: check 3. exit 2 means the gate could not look.\n' })
    });
    ok(
      'exit 2 of pr-compliance is an exclusion with the reason of the gate, never a failure',
      blind.state === 'excluded' && blind.failures.length === 0 && /could not look: ⏱ UNEXAMINED — 1 check/.test(blind.reason),
      JSON.stringify(blind)
    );
    ok('exit 2 with no text still names an exclusion', /printed no reason/.test(stepCompliance('b', { baseSha: 'a', headSha: 'b', run: fakeRun({ status: 2 }) }).reason));
    const killed = stepCompliance('b', { baseSha: 'a', headSha: 'b', run: fakeRun({ status: null, signal: 'SIGKILL', stdout: '' }) });
    ok('a signal is an exclusion that names the signal, never a failure', killed.state === 'excluded' && killed.failures.length === 0 && /SIGKILL/.test(killed.reason), JSON.stringify(killed));
    ok('CONTROL · exit 1 with no signal stays a failure', stepCompliance('b', { baseSha: 'a', headSha: 'b', run: fakeRun({ status: 1, signal: null, stdout: '✕ body' }) }).state === 'failed');

    const others = [S(STEPS[1], 'ok'), S(STEPS[2], 'ok')];
    ok('a blind pr-compliance gives SHORTFALL and exit 2', decide([blind, ...others]).status === 'SHORTFALL' && exitFor('SHORTFALL', [blind, ...others]) === 2);
    ok('CONTROL · another excluded step keeps exit 0', exitFor('SHORTFALL', [S(STEPS[0], 'ok'), S(STEPS[1], 'excluded', [], 'no changeset'), S(STEPS[2], 'ok')]) === 0);
    ok(
      'a failure is exit 1 with a blind step beside it, NOT_RUN is 2, PASS is 0',
      exitFor('FAIL', [blind, ...others]) === 1 && exitFor('NOT_RUN', []) === 2 && exitFor('PASS', [S(STEPS[0], 'ok'), ...others]) === 0
    );

    ok('the branch of the PR and the local branch agree', prBranchRefusal(7, 'claude/x-kes', 'claude/x-kes') === null);
    ok('a PR of another branch refuses, and the text names the two', /claude\/y-osp.*claude\/x-kes/.test(prBranchRefusal(7, 'claude/y-osp', 'claude/x-kes') || ''));
    ok('a detached head refuses a PR body', /on no branch/.test(prBranchRefusal(7, 'claude/x-kes', null) || ''));
    const ans = prAnswer(7, JSON.stringify({ body: 'B', headRefName: 'claude/x-kes' }));
    ok('the answer of gh gives the body and the branch', ans.body === 'B' && ans.headRef === 'claude/x-kes' && ans.reason === null);
    ok(
      'no object, an empty body and an absent branch each give a reason and no body',
      [prAnswer(7, 'oops'), prAnswer(7, 'null'), prAnswer(7, JSON.stringify({ body: ' ', headRefName: 'b' })), prAnswer(7, JSON.stringify({ body: 'B' }))].every((a) => a.body === null && a.reason)
    );
  }
  ok(
    'commit-shape NOT_RUN is excluded with its reason, FAIL is a failure, PASS is ok',
    stepCommitShape('a..b', { run: fakeRun({ status: 2, stdout: JSON.stringify({ status: 'NOT_RUN', reason: 'shallow clone' }) }) }).reason === 'shallow clone' &&
      stepCommitShape('a..b', { run: fakeRun({ status: 1, stdout: JSON.stringify({ status: 'FAIL', reason: '2 commit(s) flagged' }) }) }).failures[0] === '2 commit(s) flagged' &&
      stepCommitShape('a..b', { run: fakeRun({ status: 0, stdout: JSON.stringify({ status: 'PASS' }) }) }).state === 'ok'
  );
  {
    /* The ordinary range: the gate LOOKED and no shape rule binds. That is a pass of the step, and a
       `SHORTFALL` on every pull request would teach a reader to ignore the word. */
    const na = stepCommitShape('a..b', { run: fakeRun({ status: 0, stdout: JSON.stringify({ status: 'NOT_APPLICABLE', reason: 'no shape rule binds' }) }) });
    ok('commit-shape NOT_APPLICABLE is a step that looked, never an exclusion', na.state === 'ok' && na.reason === 'no shape rule binds', JSON.stringify(na));
  }
  ok('an unparseable commit-shape print is an exclusion, never a green', stepCommitShape('a..b', { run: fakeRun({ status: 0, stdout: 'not json' }) }).state === 'excluded');

  const glossary = readGlossary(ROOT);
  const longLine = `---\nbump: patch\n---\n\n${'word '.repeat(40)}sentence.\n`;
  const cs = stepChangesets(['changes/x.md'], () => longLine, glossary);
  ok('a changeset that breaks the writing rules fails, by path, line and rule', cs.state === 'failed' && /changes\/x\.md:\d+ long-sentence/.test(cs.failures[0]), JSON.stringify(cs.failures));
  ok('CONTROL · a clean changeset passes the same step', stepChangesets(['changes/y.md'], () => '---\nbump: patch\n---\n\nThe gate reads the file.\n', glossary).state === 'ok');
  ok('a range with no changeset excludes the step and says so', stepChangesets([], () => '', glossary).state === 'excluded');

  if (bad) {
    process.stderr.write(`✗ ${n} assertion(s) ran, ${bad} failed\n`);
    process.exit(1);
  }
  process.stdout.write(`✓ pr-preflight selftest: ${n} assertions passed\n`);
}

if (isCliEntry(import.meta.url)) main();
