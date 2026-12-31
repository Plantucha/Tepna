#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * pr-open.mjs — one command that gates the body, pushes, opens the draft PR and posts the note.
 *
 * WHY. A bird closes a unit with four calls: the writing lint, the push, `gh pr create` and the board
 * post. Each call is one turn, and a turn costs the whole window. This is those four in one call, and
 * a body that CI would refuse stops before the push.
 *
 *   node tools/pr-open.mjs --as <bird> --title "<title>" <body.md> [--note note.md] [--thread 7] [--second] [--relay]
 *   node tools/pr-open.mjs --dry-run --as <bird> --title "<title>" <body.md>     # the checks alone
 *   node tools/pr-open.mjs --selftest
 *
 * In order, and the first failure stops it:
 *   1. The branch is not main, and no tracked file is modified: a PR carries commits only.
 *      The branch suffix is in `SUFFIX_BIRDS` of `tools/fleet-names.mjs`, and its bird is the `--as`
 *      bird. `--relay` is the one exception: `--as` then names the bird that pushes for the bird of
 *      the suffix, and the note names the two birds. `--as` is also compared with the name of the herdr
 *      pane (`tools/pane-name.mjs`): a difference is a warning or a refusal, as the setting there says.
 *   2. No open PR has this branch already. The open PRs of this BIRD, over each suffix it owns, stay
 *      under the cap in `tools/pr-caps.mjs` (an adult bird and a junior bird have different caps, and
 *      that file holds both numbers). `--second` passes over the cap, for the RESIDUE-only PR that
 *      the rule exempts.
 *   3. `tools/pr-compliance.mjs` on the body against `origin/main`, the required gate of the PR.
 *      Then `tools/secret-scan.mjs`, whose exit code is the verdict: a pushed secret is public.
 *   4. The note passes `tools/ste-lint.mjs`. `{PR}` in the note becomes `#<number>`. With no `--note`
 *      the note is one line: the number and the title.
 *   5. `git push -u origin HEAD`. No force: a rejected push means another session owns the name (§2d).
 *   6. `gh pr create --draft`.  7. The board post.
 *
 * Exit 2: a check refused, and nothing left the machine. Exit 1: the push or the PR failed. Exit 3: the
 * PR is open and the post failed, so post by hand.
 * ════════════════════════════════════════════════════════════════════════ */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isCliEntry } from './argv-guard.mjs';
import { lintNote, parseArgs as parseNoteArgs, postNote } from './board-note.mjs';
import { SESSION_BIRDS, SUFFIX_BIRDS, birdOfSuffix } from './fleet-names.mjs';
import { asFinding, paneName, settingOf } from './pane-name.mjs';
import { capForSuffix } from './pr-caps.mjs';
import { branchSuffix } from './unit-start.mjs';

const USAGE = 'usage: node tools/pr-open.mjs --as <bird> --title "<title>" <body.md> [--note note.md] [--thread 7] [--second] [--relay] [--dry-run]';

export function parseArgs(argv) {
  const o = { as: null, title: null, body: null, note: null, thread: '7', second: false, relay: false, dry: false, err: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const key = { '--as': 'as', '--title': 'title', '--note': 'note', '--thread': 'thread' }[a];
    if (key) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) return { ...o, err: `${a} needs a value` };
      o[key] = v;
    } else if (a === '--second') o.second = true;
    else if (a === '--relay') o.relay = true;
    else if (a === '--dry-run') o.dry = true;
    else if (a.startsWith('--')) return { ...o, err: `unknown flag ${a}` };
    else if (o.body) return { ...o, err: `one body file only, got a second: ${a}` };
    else o.body = a;
  }
  if (!o.title) return { ...o, err: '--title "<title>" is required' };
  if (!o.body) return { ...o, err: 'name the body file' };
  /* The bird and the thread are board-note's rules, so board-note judges them. */
  const n = parseNoteArgs(['--as', o.as ?? '', '--thread', o.thread, 'note.md']);
  return n.err ? { ...o, err: n.err } : o;
}

/** The bird of a branch: the roster's bird for its suffix, or `null` for no suffix and for an unknown one. */
export const birdOfBranch = (branch) => birdOfSuffix(branchSuffix(branch));

/**
 * Open PRs of the bird of `branch` on its other branches, over EVERY suffix that bird owns. A branch
 * whose suffix the roster does not hold has no bird, so it matches none: the caller refuses it first.
 */
export function otherPrs(prs, branch) {
  const bird = birdOfBranch(branch);
  return bird ? (prs || []).filter((p) => p.headRefName !== branch && birdOfBranch(p.headRefName) === bird) : [];
}

/**
 * Why this `--as` may not open a PR from this branch, or `null`. `--as` is the board name, and the
 * branch suffix is the only self-applied mark of who did the work, so the two must name one bird. A
 * session bird (`crane-sonnet`) posts under the name of its bird, because the board holds no other.
 */
export function suffixRefusal(o, branch) {
  const suffix = branchSuffix(branch);
  const bird = birdOfSuffix(suffix);
  if (!bird)
    return `the branch ${branch} has ${suffix ? `the suffix \`${suffix}\`, which` : 'no suffix that'} \`SUFFIX_BIRDS\` in tools/fleet-names.mjs holds (${Object.keys(SUFFIX_BIRDS).join(', ')}); name the branch with your suffix, or add the suffix there`;
  const own = bird === o.as || (SESSION_BIRDS.includes(bird) && bird.startsWith(`${o.as}-`));
  if (o.relay && own) return `--relay is for a branch of another bird, and the suffix \`${suffix}\` is ${bird}: leave the flag out`;
  if (!o.relay && !own) return `the suffix \`${suffix}\` is ${bird}, and --as is ${o.as}: use your own name, or --relay when you push for ${bird}`;
  return null;
}

/** The note. A relay names the two birds on its first line: the bird that pushes and the bird of the branch. */
export const noteText = (o, pr, noteBody) =>
  `${o.relay && o.for ? `Relay: ${o.as} pushes this PR for ${o.for}.\n\n` : ''}${noteBody ?? `Opened {PR}: ${o.title.replace(/\.$/, '')}.\n`}`.replaceAll('{PR}', `#${pr}`);

/**
 * The whole sequence over injected effects, so the selftest reads the order and what never ran.
 * `run(cmd, args, env)` → `{status, stdout, stderr}`; `lint(text)` → `{ok, report}`; `post(text)` → `{ok, out}`.
 * `pane` is the name of the herdr pane, or `null` for a terminal with no name; `nameCheck` is off, warn or refuse.
 */
export function openPr(o, { run, lint, post, body, noteBody = null, pane = null, nameCheck = 'warn', log = () => {} }) {
  const stop = (code, why) => ({ code, why });
  const out = (r) => `${r.stdout || ''}${r.stderr || ''}`.trim();
  const git = (...a) => run('git', a);
  const br = git('rev-parse', '--abbrev-ref', 'HEAD');
  const branch = String(br.stdout || '').trim();
  if (br.status !== 0 || !branch) return stop(2, `cannot read the branch: ${out(br)}`);
  if (branch === 'main' || branch === 'HEAD') return stop(2, `the checkout is on ${branch}; open the PR from a branch`);
  const st = git('status', '--porcelain', '--untracked-files=no');
  if (st.status !== 0) return stop(2, `cannot read the tree: ${out(st)}`);
  if (String(st.stdout).trim()) return stop(2, `tracked files are modified and not committed:\n${String(st.stdout).trimEnd()}`);
  const refusal = suffixRefusal(o, branch);
  if (refusal) return stop(2, refusal);
  const other = nameCheck === 'off' ? null : asFinding(o.as, pane);
  if (other && nameCheck === 'refuse') return stop(2, other);
  if (other) log(`pr-open: name check (a warning, the work goes on): ${other}`);
  o = { ...o, for: birdOfBranch(branch) };
  /* The list is read with `--second` too: the PR of this same branch is not a question of the cap. */
  const ls = run('gh', ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,headRefName']);
  let prs = null;
  try {
    prs = ls.status === 0 ? JSON.parse(ls.stdout) : null;
  } catch {
    /* an unreadable list is not an empty list: it refuses below */
  }
  if (!Array.isArray(prs)) return stop(2, `cannot list the open PRs: ${out(ls)}`);
  /* A PR ON THIS BRANCH (board #26978 PO-1). The push went out and `gh pr create` then failed with
     exit 1, after something left the machine. A push to an open PR is a plain `git push`. */
  const same = prs.filter((p) => p.headRefName === branch);
  if (same.length) return stop(2, `the branch ${branch} has an open PR already: ${same.map((p) => `#${p.number}`).join(', ')}; push to it with git, this tool opens a new PR only`);
  if (!o.second) {
    const mine = otherPrs(prs, branch);
    /* The cap is ONE number, in `tools/pr-caps.mjs`. It read `mine.length` against a literal 1 here
       until 2026-12-03, by which time the skill said two and board #11342 said five — three
       artefacts, three numbers, and the tool was the one that bound (board #11967, #11972). */
    const cap = capForSuffix(branchSuffix(branch));
    if (mine.length >= cap)
      return stop(
        2,
        `the open-PR cap for ${o.for} (suffix \`${branchSuffix(branch)}\`) is ${cap}, and ${mine.length} already open: ${mine
          .map((p) => `#${p.number} ${p.headRefName}`)
          .join(', ')} (\`--second\` for the RESIDUE-only PR)`
      );
  }
  const f = git('fetch', '-q', 'origin', 'main');
  if (f.status !== 0) return stop(2, `cannot fetch origin/main: ${out(f)}`);
  const c = run(process.execPath, ['tools/pr-compliance.mjs'], { PR_BODY: body, PR_BASE_SHA: 'origin/main', PR_HEAD_SHA: 'HEAD', PR_HEAD_REF: branch });
  if (c.status !== 0) return stop(2, out(c) || `pr-compliance exit ${c.status}`);
  log(out(c));
  const s = run(process.execPath, ['tools/secret-scan.mjs']);
  if (s.status !== 0) return stop(2, out(s) || `secret-scan exit ${s.status}`);
  const l = lint(noteText(o, 1, noteBody));
  if (!l.ok) return stop(2, `the note has writing-rule findings:\n${l.report}`);
  if (o.dry) return { code: 0, why: 'dry run: every check passed, and nothing was pushed' };
  const p = git('push', '-u', 'origin', 'HEAD');
  if (p.status !== 0) return stop(1, `the push failed (a rejection means another session owns the name, §2d):\n${out(p)}`);
  const g = run('gh', ['pr', 'create', '--draft', '--title', o.title, '--body-file', o.body]);
  const n = /\/pull\/(\d+)/.exec(String(g.stdout || ''))?.[1];
  if (g.status !== 0 || !n) return stop(1, `the branch is pushed and gh opened no PR:\n${out(g)}`);
  const url = String(g.stdout).trim().split('\n').pop();
  const b = post(noteText(o, n, noteBody));
  if (!b.ok) return { code: 3, url, why: `${url} is open and the board refused the post; post by hand:\n${b.out}` };
  return { code: 0, url, why: `${url}\n${b.out}` };
}

function main(argv) {
  const o = parseArgs(argv);
  if (o.err) {
    console.error(`pr-open: ${o.err}\n${USAGE}`);
    return 2;
  }
  for (const f of [o.body, o.note].filter(Boolean))
    if (!fs.existsSync(f)) {
      console.error(`pr-open: no such file: ${f}`);
      return 2;
    }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-open-'));
  const file = path.join(dir, 'note.md');
  const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout?.trim() || process.cwd();
  const body = path.resolve(o.body);
  try {
    const r = openPr(
      { ...o, body },
      {
        run: (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 1 << 26 }),
        lint: (t) => (fs.writeFileSync(file, t), lintNote(file)),
        post: (t) => (fs.writeFileSync(file, t), postNote({ as: o.as, thread: o.thread, kind: 'note', file })),
        body: fs.readFileSync(body, 'utf8'),
        noteBody: o.note ? fs.readFileSync(o.note, 'utf8') : null,
        pane: paneName(),
        nameCheck: settingOf(),
        log: (t) => console.log(t)
      }
    );
    (r.code ? console.error : console.log)(`pr-open: ${r.why}`);
    return r.code;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (c, w) => {
    ran += 1;
    if (!c) fail.push(w);
  };
  const A = ['--as', 'kestrel', '--title', 'T', 'b.md'];
  ok(!parseArgs(A).err && parseArgs(A).thread === '7' && parseArgs(A).body === 'b.md', 'a bird, a title and a body parse');
  for (const [argv, re] of [
    [['--as', 'kestrel', 'b.md'], /--title/],
    [['--title', 'T', 'b.md'], /--as|needs a value|fleet name/],
    [['--as', 'nobody', '--title', 'T', 'b.md'], /fleet name/],
    [['--as', 'kestrel', '--title', 'T'], /body file/],
    [[...A, 'c.md'], /one body file/],
    [[...A, '--force'], /unknown flag/],
    [[...A, '--thread', 'x'], /thread number/],
    [['--as', 'kestrel', 'b.md', '--title'], /needs a value/]
  ])
    ok(re.test(parseArgs(argv).err || ''), `refuses: ${argv.join(' ')}`);

  ok(otherPrs([{ number: 1, headRefName: 'claude/a-kes' }], 'claude/b-kes').length === 1, 'another branch with the same suffix is mine');
  ok(otherPrs([{ number: 1, headRefName: 'claude/b-kes' }], 'claude/b-kes').length === 0, 'the same branch is not another PR');
  ok(otherPrs([{ number: 1, headRefName: 'claude/a-osp' }], 'claude/b-kes').length === 0, 'CONTROL: the PR of another coder does not count');
  /* THE COUNT GOES BY BIRD (board #27013 condition 3): Heron owns `hrn` and `hro`. */
  ok(
    otherPrs(
      [
        { number: 1, headRefName: 'claude/a-hro' },
        { number: 2, headRefName: 'claude/c-hrn' }
      ],
      'claude/b-hrn'
    ).length === 2,
    'a PR on the second suffix of one bird is mine also'
  );
  ok(otherPrs([{ number: 1, headRefName: 'claude/a-fix' }], 'claude/thing-fix').length === 0, 'a last word that is no suffix of the roster counts nothing');
  ok(parseArgs([...A, '--relay']).relay === true && parseArgs(A).relay === false, '--relay parses, and it is off without the flag');
  const R = (as, branch, relay = false) => suffixRefusal({ as, relay }, branch);
  ok(R('kestrel', 'claude/x-kes') === null && R('kestrel', 'claude/x-kst') === null && R('heron', 'claude/x-hro') === null, 'CONTROL: a bird on a branch with its own suffix passes');
  ok(/`fix`.*SUFFIX_BIRDS.*fleet-names.*\bkes\b/.test(R('kestrel', 'claude/thing-fix') || ''), 'an unknown suffix refuses, and the text names the list and its suffixes');
  ok(/no suffix that `SUFFIX_BIRDS`/.test(R('kestrel', 'claude/x-DIP') || '') && /no suffix that/.test(R('kestrel', 'claude/longword') || ''), 'no suffix refuses, and an upper-case one is no suffix');
  ok(/`dip` is dipper, and --as is kestrel/.test(R('kestrel', 'claude/x-dip') || ''), '--as must be the bird of the suffix');
  ok(R('kestrel', 'claude/x-dip', true) === null, '--relay lets one bird push the branch of another');
  ok(/leave the flag out/.test(R('dipper', 'claude/x-dip', true) || ''), '--relay on a branch of the same bird refuses');
  ok(R('crane', 'claude/x-cr1') === null && R('magpie', 'claude/x-cr1') !== null, 'a session bird posts under the name of its own bird only');
  ok(noteText({ title: 'T', as: 'kestrel', relay: true, for: 'wren' }, 5, null) === 'Relay: kestrel pushes this PR for wren.\n\nOpened #5: T.\n', 'the note of a relay names the two birds');
  ok(noteText({ title: 'T', as: 'kestrel', relay: false, for: 'kestrel' }, 5, null) === 'Opened #5: T.\n', 'CONTROL: a plain note names no relay');
  ok(noteText({ title: 'Fix it.' }, 5, null) === 'Opened #5: Fix it.\n', 'the default note has one period');
  ok(noteText({ title: 'T' }, 5, 'See {PR} and {PR}.') === 'See #5 and #5.', 'every {PR} becomes the number');

  /* FIVE open PRs on this branch's suffix: the adult cap of `tools/pr-caps.mjs`, one short of which
     every open must still pass. `slice(1)` is the four-PR world. */
  const atCap = [1, 2, 3, 4, 5].map((n) => ({ number: n, headRefName: `claude/y${n}-kes` }));

  /* A world whose every step passes; one leg breaks one step and reads what ran after it. */
  const drive = (over = {}, opts = {}) => {
    const ran2 = [];
    const replies = {
      'git rev-parse': { status: 0, stdout: 'claude/x-kes\n' },
      'git status': { status: 0, stdout: '' },
      'gh pr list': { status: 0, stdout: '[]' },
      'git fetch': { status: 0, stdout: '' },
      compliance: { status: 0, stdout: 'clean' },
      secrets: { status: 0, stdout: '' },
      'git push': { status: 0, stdout: '' },
      'gh pr create': { status: 0, stdout: 'https://github.com/o/r/pull/77\n' },
      ...over
    };
    let env = null;
    let posted = null;
    const logs = [];
    const r = openPr(
      { as: 'kestrel', title: 'T', body: '/b.md', thread: '7', second: false, dry: false, ...opts },
      {
        run: (cmd, args, e) => {
          const k = args[0] === 'tools/pr-compliance.mjs' ? 'compliance' : args[0] === 'tools/secret-scan.mjs' ? 'secrets' : `${cmd} ${cmd === 'gh' ? args.slice(0, 2).join(' ') : args[0]}`;
          if (e) env = e;
          ran2.push(k === 'git push' || k === 'gh pr create' ? `${k} ${args.join(' ')}` : k);
          return replies[k];
        },
        lint: (t) => over.lint?.(t) ?? { ok: true },
        post: (t) => {
          posted = t;
          return over.post ?? { ok: true, out: 'Posted entry #9' };
        },
        body: 'BODY',
        pane: over.pane ?? null,
        ...(over.nameCheck ? { nameCheck: over.nameCheck } : {}),
        log: (t) => logs.push(t)
      }
    );
    return { r, ran: ran2, env, posted, warned: logs.some((t) => /name check/.test(t)), sent: ran2.some((k) => /^(git push|gh pr create)/.test(k)) || posted !== null };
  };
  const good = drive();
  ok(good.r.code === 0 && good.r.url.endsWith('/77') && good.posted === 'Opened #77: T.\n', 'CONTROL: every step passes, the PR opens and the note names its number');
  ok(good.env.PR_BODY === 'BODY' && good.env.PR_BASE_SHA === 'origin/main' && good.env.PR_HEAD_REF === 'claude/x-kes', 'the gate reads this body against origin/main');
  ok(good.ran.indexOf('compliance') < good.ran.findIndex((k) => k.startsWith('git push')), 'the gate runs before the push');
  ok(!good.ran.some((k) => /--force/.test(k)) && good.ran.some((k) => /gh pr create.*--draft/.test(k)), 'the push is never forced and the PR is a draft');
  for (const [name, over, opts] of [
    ['main', { 'git rev-parse': { status: 0, stdout: 'main\n' } }],
    ['a detached head', { 'git rev-parse': { status: 0, stdout: 'HEAD\n' } }],
    ['a modified tracked file', { 'git status': { status: 0, stdout: ' M a.js\n' } }],
    ['an unreadable tree', { 'git status': { status: 128, stdout: '' } }],
    ['an adult bird AT its cap', { 'gh pr list': { status: 0, stdout: JSON.stringify(atCap) } }],
    [
      'a junior bird at its cap of one',
      { 'git rev-parse': { status: 0, stdout: 'claude/x-cr1\n' }, 'gh pr list': { status: 0, stdout: '[{"number":3,"headRefName":"claude/y-cr1"}]' } },
      { as: 'crane' }
    ],
    ['a branch that has an open PR already', { 'gh pr list': { status: 0, stdout: '[{"number":7,"headRefName":"claude/x-kes"}]' } }],
    ['a branch that has an open PR already, with --second', { 'gh pr list': { status: 0, stdout: '[{"number":7,"headRefName":"claude/x-kes"}]' } }, { second: true }],
    ['an unreadable PR list with --second', { 'gh pr list': { status: 1, stdout: '' } }, { second: true }],
    ['a branch with a suffix that the roster does not hold', { 'git rev-parse': { status: 0, stdout: 'claude/thing-fix\n' } }],
    ['a branch with no suffix', { 'git rev-parse': { status: 0, stdout: 'claude/longword\n' } }],
    ['a branch of another bird without --relay', { 'git rev-parse': { status: 0, stdout: 'claude/x-wrn\n' } }],
    ['an unreadable PR list', { 'gh pr list': { status: 1, stdout: '' } }],
    ['a PR list that is not JSON', { 'gh pr list': { status: 0, stdout: 'oops' } }],
    ['a failed fetch', { 'git fetch': { status: 1, stdout: '' } }],
    ['a body the gate refuses', { compliance: { status: 1, stdout: '', stderr: 'red: no Rule 0' } }],
    ['a secret in the diff', { secrets: { status: 1, stdout: 'red' } }],
    ['a note with findings', { lint: () => ({ ok: false, report: 'R' }) }]
  ]) {
    const d = drive(over, opts);
    ok(d.r.code === 2 && !d.sent, `${name} refuses, and nothing left the machine`);
  }
  ok(drive({ 'gh pr list': { status: 0, stdout: JSON.stringify(atCap) } }, { second: true }).r.code === 0, '--second passes over the cap');
  /* UNDER the cap is the case the one-PR rule could not express: an adult bird at four open PRs
     opens the fifth. A cap read as `mine.length` against 1 refused here. */
  ok(drive({ 'gh pr list': { status: 0, stdout: JSON.stringify(atCap.slice(1)) } }).r.code === 0, 'an adult bird under its cap opens the next PR');
  ok(
    drive({ 'gh pr list': { status: 0, stdout: JSON.stringify(atCap.map((p) => ({ ...p, headRefName: `${p.headRefName}-osp` }))) } }).r.code === 0,
    'CONTROL: another coder at its cap blocks nothing'
  );
  ok(/cap for kestrel \(suffix `kes`\) is 5/.test(drive({ 'gh pr list': { status: 0, stdout: JSON.stringify(atCap) } }).r.why || ''), 'the refusal names the bird, the suffix and the cap');
  ok(
    /open PR already: #7;/.test(drive({ 'gh pr list': { status: 0, stdout: '[{"number":7,"headRefName":"claude/x-kes"}]' } }).r.why || ''),
    'the refusal of a second PR on one branch names the number'
  );
  {
    /* Heron at four on `hrn` and one on `hro` is at the cap of five: a count by suffix read four. */
    const heron = [1, 2, 3, 4].map((n) => ({ number: n, headRefName: `claude/y${n}-hrn` })).concat([{ number: 5, headRefName: 'claude/z-hro' }]);
    const two = drive({ 'git rev-parse': { status: 0, stdout: 'claude/x-hro\n' }, 'gh pr list': { status: 0, stdout: JSON.stringify(heron) } }, { as: 'heron' });
    ok(two.r.code === 2 && !two.sent && /cap for heron/.test(two.r.why), 'the cap counts the two suffixes of one bird together');
    const relay = drive({ 'git rev-parse': { status: 0, stdout: 'claude/x-wrn\n' } }, { relay: true });
    ok(relay.r.code === 0 && relay.posted === 'Relay: kestrel pushes this PR for wren.\n\nOpened #77: T.\n', 'a relay opens the PR, and its post names the two birds');
  }
  {
    /* THE NAME CHECK (board #32485): `--as` against the name of the herdr pane. */
    const same = drive({ pane: 'kestrel', nameCheck: 'refuse' });
    ok(same.r.code === 0 && !same.warned, 'CONTROL: --as with the name of the pane opens the PR and warns of nothing');
    const warn = drive({ pane: 'heron' });
    ok(warn.r.code === 0 && warn.sent && warn.warned, 'the default setting warns about another name, and the PR opens');
    const refuse = drive({ pane: 'heron', nameCheck: 'refuse' });
    ok(refuse.r.code === 2 && !refuse.sent && /pane is heron/.test(refuse.r.why), 'refuse stops another name before the push');
    const off = drive({ pane: 'heron', nameCheck: 'off' });
    ok(off.r.code === 0 && !off.warned, 'off compares nothing');
    ok(drive({ nameCheck: 'refuse' }).r.code === 0, 'a terminal with no pane name behaves as before, also under refuse');
    const rel = { 'git rev-parse': { status: 0, stdout: 'claude/x-wrn\n' }, nameCheck: 'refuse' };
    ok(drive({ ...rel, pane: 'kestrel' }, { relay: true }).r.code === 0 && drive({ ...rel, pane: 'wren' }, { relay: true }).r.code === 2, 'in a relay the pane is the bird that pushes');
  }
  const dry = drive({}, { dry: true });
  ok(dry.r.code === 0 && !dry.sent && dry.ran.includes('compliance'), '--dry-run runs every check and sends nothing');
  const rej = drive({ 'git push': { status: 1, stdout: '', stderr: 'non-fast-forward' } });
  ok(rej.r.code === 1 && rej.posted === null && !rej.ran.some((k) => k.startsWith('gh pr create')), 'a rejected push opens no PR and posts nothing');
  ok(drive({ 'gh pr create': { status: 0, stdout: 'no url' } }).r.code === 1, 'an answer with no PR number is a failure');
  const np = drive({ post: { ok: false, out: 'down' } });
  ok(np.r.code === 3 && /\/77/.test(np.r.why), 'a refused post exits 3 and names the open PR');
  return { ok: fail.length === 0, fail, line: fail.length ? `${fail.length} of ${ran} selftests failed` : `all ${ran} selftests passed` };
}

if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--selftest')) {
    const r = selftest();
    console.log(r.line);
    for (const f of r.fail) console.log(`  ✕ ${f}`);
    process.exit(r.ok ? 0 : 1);
  }
  process.exit(main(process.argv.slice(2)));
}
