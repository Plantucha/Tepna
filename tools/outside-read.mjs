#!/usr/bin/env node
/*
 * outside-read.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * A PERSON READ ONE COMMIT OF A PULL REQUEST FROM A FORK, AND SAYS SO (board #33698, #33705).
 *
 *   node tools/outside-read.mjs <PR> <full commit>     the commit that you read, all 40 characters
 *   node tools/outside-read.mjs --selftest
 *
 * It writes the commit status `outside-read` on that commit, and then it adds the label
 * `outside-reviewed`. The queue wants both (`.mergify.yml`). A status stands on one commit, so a new
 * push has none, and the pull request waits for a reader again.
 *
 * It asks GitHub only. It does not fetch the code of the pull request, and it runs none of it.
 *
 * Exit 0: the status and the label are there. Exit 1: refused. Exit 2: it could not look or write.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { OUTSIDE_LABEL, OUTSIDE_STATUS } from './pr-walker.mjs';

const USAGE = 'usage: node tools/outside-read.mjs <PR> <full commit of 40 characters> | --selftest';
const firstLine = (e) =>
  String(e.stderr || e.message || e)
    .split('\n')[0]
    .slice(0, 160);

/** The two arguments, or the reason to refuse them. */
export function readArgs(argv) {
  if (argv.length !== 2) return { error: USAGE };
  const [pr, commit] = argv;
  if (!/^[1-9][0-9]*$/.test(pr)) return { error: `not a pull request number: ${pr}. ${USAGE}` };
  if (!/^[0-9a-f]{40}$/.test(commit)) return { error: `not a full commit: ${commit}. Give all 40 characters of the commit that you read.` };
  return { pr, commit };
}

/** Why this pull request gets no mark for this commit, or null. */
export function refusal(view, commit) {
  if (view.isCrossRepository === false) return 'this pull request is not from a fork, so it needs no outside reader';
  if (view.state !== 'OPEN') return `this pull request is not open (${view.state})`;
  if (view.headRefOid !== commit) return `the newest commit is ${view.headRefOid}, not the one that you read. Read the new commits first.`;
  return null;
}

/** Status first, label last, so a stop between the two leaves the pull request out of the queue. */
export function mark({ pr, commit }, gh) {
  const look = () => JSON.parse(gh(['pr', 'view', pr, '--json', 'state,headRefOid,isCrossRepository']));
  const judge = () => {
    try {
      const why = refusal(look(), commit);
      return why && { exit: 1, text: `REFUSED #${pr}: ${why}` };
    } catch (e) {
      return { exit: 2, text: `COULD NOT READ #${pr}: ${firstLine(e)}` };
    }
  };
  const before = judge();
  if (before) return before;
  try {
    gh(['api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${commit}`, '-f', 'state=success', '-f', `context=${OUTSIDE_STATUS}`, '-f', 'description=A person read this commit']);
  } catch (e) {
    return { exit: 2, text: `NO STATUS, so no label on #${pr}: ${firstLine(e)}` };
  }
  const after = judge();
  if (after) return { ...after, text: `${after.text} The status stands on ${commit}, and the label is not added.` };
  try {
    gh(['pr', 'edit', pr, '--add-label', OUTSIDE_LABEL]);
  } catch (e) {
    return { exit: 2, text: `NO LABEL on #${pr}, so it stays out of the queue: ${firstLine(e)}` };
  }
  return { exit: 0, text: `#${pr}: status ${OUTSIDE_STATUS} on ${commit}, label ${OUTSIDE_LABEL} added` };
}

/* ── selftest ─────────────────────────────────────────────────────────────────────────────────── */
/* Reads the `queue_conditions` of `.mergify.yml` into nested lists. It knows only the forms that the
   file uses. An unknown form throws, so a new condition needs a new line here. */
function conditionTree(yml) {
  const lines = yml.split('\n').filter((l) => l.trim() && !/^\s*#/.test(l));
  const start = lines.findIndex((l) => /^ {4}queue_conditions:$/.test(l));
  if (start < 0) throw new Error('no queue_conditions');
  const root = { all: true, kids: [] };
  const stack = [{ at: 4, node: root }];
  for (const l of lines.slice(start + 1)) {
    const m = /^( *)- (.*)$/.exec(l);
    if (!m || m[1].length <= 4) break;
    while (stack[stack.length - 1].at >= m[1].length) stack.pop();
    const group = /^(or|and):$/.exec(m[2]);
    const node = group ? { all: group[1] === 'and', kids: [] } : m[2];
    stack[stack.length - 1].node.kids.push(node);
    if (group) stack.push({ at: m[1].length, node });
  }
  return root;
}
function holds(node, pr) {
  if (typeof node !== 'string') return node.all ? node.kids.every((k) => holds(k, pr)) : node.kids.some((k) => holds(k, pr));
  const m = /^(-?)(base|label|check-success|files|draft|from-fork)(?:(=|!=|~=)(.+))?$/.exec(node);
  if (!m) throw new Error(`unknown condition: ${node}`);
  const [, not, name, op, value] = m;
  const have = pr[name];
  const hit = op === undefined ? have === true : op === '~=' ? have.some((v) => new RegExp(value).test(v)) : have.includes(value) === (op === '=');
  return not ? !hit : hit;
}

function selftest() {
  let n = 0;
  const eq = (got, want, what) => {
    n++;
    if (got !== want) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);

  /* The arguments. */
  eq(readArgs(['12', A]).commit, A, 'args: a number and a full commit pass');
  for (const [argv, what] of [
    [[], 'no argument'],
    [['12'], 'no commit'],
    [['12', A.slice(0, 9)], 'a short commit'],
    [['12', `${A}a`], 'a commit that is too long'],
    [['12', 'HEAD'], 'a name in place of a commit'],
    [['x', A], 'a PR that is no number'],
    [['--force', A], 'an unknown flag'],
    [['12', A, '--force'], 'a third argument']
  ])
    eq(typeof readArgs(argv).error, 'string', `args: refuses ${what}`);

  /* A stand-in for the GitHub CLI: `heads` is the head at each look, `fail` is the call that throws. */
  const drive = (view, heads = [A, A], fail = null) => {
    const calls = [];
    let look = 0;
    const r = mark({ pr: '12', commit: A }, (args) => {
      const kind = args[1] === 'view' ? 'view' : args[0] === 'api' ? 'status' : 'label';
      calls.push(kind);
      if (kind === fail) throw new Error('HTTP 500');
      if (kind !== 'view') {
        const want = kind === 'status' ? `repos/{owner}/{repo}/statuses/${A} -f state=success -f context=${OUTSIDE_STATUS}` : `pr edit 12 --add-label ${OUTSIDE_LABEL}`;
        eq(args.join(' ').includes(want), true, `mark: the ${kind} call names its target`);
      }
      return kind === 'view' ? JSON.stringify({ state: 'OPEN', isCrossRepository: true, ...view, headRefOid: heads[look++] }) : '';
    });
    return `${r.exit} ${calls.join(',')}`;
  };
  eq(drive({}), '0 view,status,view,label', 'mark: status first, then a second look, label last');
  eq(drive({ isCrossRepository: false }), '1 view', 'mark: refuses a PR of our own');
  eq(drive({ isCrossRepository: undefined }), '0 view,status,view,label', 'mark: an absent field counts as a fork');
  eq(drive({ state: 'MERGED' }), '1 view', 'mark: refuses a PR that is not open');
  eq(drive({}, [B, B]), '1 view', 'mark: refuses a push between the read and the command');
  eq(drive({}, [A, B]), '1 view,status,view', 'mark: a push during the command gets no label');
  eq(drive({}, [A, A], 'view'), '2 view', 'mark: an unread PR gets nothing');
  eq(drive({}, [A, A], 'status'), '2 view,status', 'mark: no status, no label');
  eq(drive({}, [A, A], 'label'), '2 view,status,view,label', 'mark: a failed label is not a success');

  /* The queue, from the file itself. */
  const yml = readFileSync(new URL('../.mergify.yml', import.meta.url), 'utf8');
  const live = yml.replace(/^\s*#.*$/gm, '');
  eq((live.match(/queue_conditions:/g) || []).length, 1, 'queue: one list of conditions, so no second way in');
  eq((live.match(/^ {2}- name:/gm) || []).length, 1, 'queue: one queue rule');
  eq(/pull_request_rules:/.test(live), false, 'queue: no other rule can act on a PR');
  const tree = conditionTree(yml);
  const ours = { base: ['main'], draft: false, label: [], 'from-fork': false, 'check-success': [], files: ['.github/workflows/x.yml'] };
  const read = { ...ours, 'from-fork': true, label: [OUTSIDE_LABEL], 'check-success': [OUTSIDE_STATUS], files: ['a.js', 'docs/.github/x'] };
  for (const [pr, want, what] of [
    [ours, true, 'our own PR enters, also with a change below .github/'],
    [{ ...ours, draft: true }, false, 'our own draft stays out'],
    [{ ...ours, label: ['do-not-merge'] }, false, 'our own held PR stays out'],
    [read, true, 'a fork PR that a person read enters'],
    [{ ...read, label: [] }, false, 'a fork PR with no label stays out'],
    [{ ...read, 'check-success': [] }, false, 'a fork PR with no status on its head stays out'],
    [{ ...read, files: ['a.js', '.github/workflows/x.yml'] }, false, 'a fork PR with a change below .github/ stays out'],
    [{ ...read, label: [], 'check-success': [] }, false, 'a fork PR that nobody read stays out'],
    [{ ...read, draft: true }, false, 'a fork draft stays out'],
    [{ ...read, label: [OUTSIDE_LABEL, 'do-not-merge'] }, false, 'a held fork PR stays out'],
    [{ ...read, base: ['other'] }, false, 'a fork PR against another branch stays out']
  ])
    eq(holds(tree, pr), want, `queue: ${what}`);
  console.log(`all ${n} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest'], positional: true }, { tool: 'outside-read' });
  if (argv.length === 1 && argv[0] === '--selftest') selftest();
  else {
    const args = readArgs(argv);
    if (args.error) {
      console.error(args.error);
      process.exitCode = 2;
    } else {
      const r = mark(args, (a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      (r.exit ? console.error : console.log)(r.text);
      process.exitCode = r.exit;
    }
  }
}
