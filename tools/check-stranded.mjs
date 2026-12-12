#!/usr/bin/env node
/*
 * tools/check-stranded.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * DID YOUR WORK ACTUALLY REACH `main`? — the stranded-commit detector.
 *
 * A squash merge collapses a PR's diff AS OF MERGE TIME. Anything pushed to the branch afterwards
 * stays on the branch ref and is never on `main`. Nothing goes red: `git log origin/main..HEAD` still
 * lists the commits, the branch pushes fine, `gh pr view` says MERGED, and the work is gone.
 *
 * Measured 2026-08-11: #1163 squash-merged carrying NINE files while its branch was FIFTEEN commits
 * ahead. Twelve commits — killcheck, the work list, the whole extreme-mutation tool, the resumable
 * sweep — had never reached `main`. It surfaced only because an unrelated cherry-pick reported `DU`
 * on files that had just been written.
 *
 * ── WHY NOT THE TWO OBVIOUS CHECKS ───────────────────────────────────────────────────────────
 * BOTH BAD_READ HERE, in opposite directions, and each looks authoritative:
 *
 * · `git cherry origin/main <branch>` compares PATCH-IDs. A squash merge collapses N commits into
 *   one, so NO individual patch-id survives — it marks every commit `+` (missing upstream) even for a
 *   PR that merged perfectly. 100 % false positives on the exact workflow this repo uses.
 *
 * · COMPARING TIMESTAMPS — branch head date vs the PR's `mergedAt` — is a proxy for the question, and
 *   a fragile one. A sibling session wrote exactly that check tonight and compared `git log %cI`
 *   (local, EDT) against `gh pr view --json mergedAt` (UTC): a uniform −4 h offset on every row, so
 *   all six PRs printed "ok". It was the RIGHT ANSWER FROM A BROKEN COMPARISON — a push landing up to
 *   four hours after a merge would have read clean. That variant is nastier than the usual
 *   false-green, because nothing looks wrong.
 *
 * ── WHAT THIS DOES INSTEAD: COMPARE CONTENT, THREE WAYS ──────────────────────────────────────
 * Squash-safe and clock-free. For every path the branch touched relative to its merge-base:
 *
 *     base   = merge-base(origin/main, branch)      what the branch started from
 *     branch = the branch tip                        what you wrote
 *     main   = origin/main                           what actually shipped
 *
 *   main ≡ branch          →  LANDED     the content is on main, however it got there
 *   main ≡ base ≠ branch   →  STRANDED   main never saw your change. This is the bug.
 *   all three differ       →  DIVERGED   main has a THIRD version — someone else edited it, or you
 *                                        landed part of it. Needs eyes; not automatically a failure.
 *
 * The middle case is the only one that fires on the failure, and it cannot fire on a healthy squash
 * merge: if the PR merged your change, main's blob equals the branch's.
 *
 * ⚠️ DIVERGED IS NOT A PASS. It is "I cannot tell", and this tool says so rather than picking. A tool
 * that resolved it by guessing would be the third instrument in this file's list of ones that answer
 * a question they never asked.
 *
 * USAGE
 *   node tools/check-stranded.mjs                     # current branch vs origin/main
 *   node tools/check-stranded.mjs --branch claude/foo
 *   node tools/check-stranded.mjs --json
 *   node tools/check-stranded.mjs --selftest
 *
 * Exit 0 = nothing stranded, or no merged PR to check · 1 = stranded paths found · 2 = could not
 *   determine: gh could not answer, the fetch failed, or any git read failed (an `unreadable` row).
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { isCliEntry } from './argv-guard.mjs';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const IS_MAIN = isCliEntry(import.meta.url);

/* THE WHOLE DECISION, as a pure function of three blob identities. Pure because this is the part that
   must be pinned: every wrong version of this check was wrong in the comparison, not in the plumbing.
   A missing file is `null` — a path the branch ADDED has no base blob, and a path it DELETED has no
   branch blob, and both are ordinary cases rather than errors. */
export function classifyPath({ base, main, branch }) {
  if (main === branch) return 'landed';
  /* main still holds exactly what the branch started from, and the branch moved away from it. Nothing
     of this change reached main — including the case where the branch ADDED the file (base === null)
     and main still does not have it. */
  if (main === base) return 'stranded';
  return 'diverged';
}

/* ── RESOLVING `DIVERGED`, because it is the verdict that gets skimmed ────────────────────────
   A sibling session ran this algorithm over six merged PRs: DIVERGED was the MAJORITY of non-trivial
   rows — 5 of 6 branches had one — and every instance was benign, a later PR having touched the same
   file. `polar_pmd.py`, `webmon.py`, `DOCS-INDEX.md` are exactly the files several sessions touch in
   one night. A verdict that is usually benign and occasionally not is the shape nobody reads.

   So: ask whether the branch's OWN added lines are present in main's current blob. Present ⇒ the
   change landed and main merely moved on around it. Absent ⇒ the divergence is hiding a real loss.

   PRESENCE IN THE CURRENT BLOB, not `git log -S`. A history search would answer "main saw this line
   once", which stays true after a later commit removed it — the wrong question by one word.

   Distinctive lines only. A `+}` or a blank matches everywhere and would resolve every row to LANDED,
   which is the failure mode that matters here: this refinement can only ever turn a loud verdict
   quiet, so its bar has to be high. Fewer than two usable lines ⇒ it declines and DIVERGED stands. */
export function distinctiveAdded(diffText, min = 24) {
  return String(diffText || '')
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1).trim())
    .filter((l) => l.length >= min && /[A-Za-z]/.test(l))
    .filter((l, i, a) => a.indexOf(l) === i);
}

export function refineDiverged(lines, mainText) {
  if (!lines || lines.length < 2) return { verdict: 'diverged', reason: 'too few distinctive lines to probe' };
  const src = String(mainText || '');
  const absent = lines.filter((l) => !src.includes(l));
  if (absent.length === 0) return { verdict: 'landed-with-evidence', reason: `all ${lines.length} added lines present on main` };
  if (absent.length === lines.length) return { verdict: 'stranded', reason: `none of ${lines.length} added lines are on main` };
  return { verdict: 'diverged', reason: `${absent.length}/${lines.length} added lines missing from main`, absent: absent.slice(0, 3) };
}

/* Seconds between a push and the merge that was supposed to carry it. Kept as a DIAGNOSTIC beside the
   content verdict, never as the verdict — see the header. Both inputs are forced to epoch seconds
   before subtraction, because the one thing known to go wrong here is comparing a local-time string
   to a UTC one and getting a uniform offset that reads as clean. */
export function pushedAfterMergeSec(headEpochSec, mergedAtISO) {
  const h = Number(headEpochSec);
  const m = Math.floor(Date.parse(mergedAtISO) / 1000);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h - m;
}

const git = (args, d = null) => {
  try {
    /* stderr IGNORED, deliberately. `rev-parse <rev>:<path>` prints a `fatal:` line for a path that
       is absent at that rev, and absence is a NORMAL state here — a path the branch added, or one
       main never received. Leaking those makes a clean run look like a catastrophe. */
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (_) {
    return d;
  }
};
/* ── ABSENT IS NOT UNREADABLE (Shrike report 504) ─────────────────────────────────────────────
   `git()` above returns the caller's default on ANY failure, so "the ref holds nothing here" and
   "the ref could not be read" were one value. A failed diff then gave zero paths and the clean line
   at exit 0; a failed read of main's blob turned every added line "absent" and the row STRANDED;
   two failed blob reads were equal nulls and the row LANDED. The readers below answer
   `{ ok, … }`, and a failed read is a row verdict of its own, `unreadable`, which exits 2. */
/* MAX_BUFFER: Node's default is 1 MiB, and `git show origin/main:tests/dex-tests.js` is several
   times that. Measured on PR 7708: the read failed with ENOBUFS, and the old `git()` turned that
   into an empty main copy, so the row would have read STRANDED. 256 MiB is a ceiling, not an
   allocation; a larger blob still fails, and the row then says `unreadable`. */
const MAX_BUFFER = 256 * 1024 * 1024;
const gitRun = (args) => {
  try {
    return { ok: true, out: execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_BUFFER }).trim() };
  } catch (e) {
    return {
      ok: false,
      err: String((e && e.stderr) || (e && e.message) || e)
        .trim()
        .split('\n')[0]
    };
  }
};

/* `git ls-tree <rev> -- <path>` SUCCEEDS with empty output when the path is absent at that rev, and
   FAILS only when the rev itself cannot be read — the one distinction `rev-parse <rev>:<path>` erases. */
export function parseLsTree(out) {
  const line = String(out || '')
    .split('\n')
    .find((l) => l.trim());
  if (!line) return null;
  const m = /^\d+ (\w+) ([0-9a-f]{7,64})\t/.exec(line);
  return m ? m[2] : undefined;
}
const blobOf = (rev, path) => {
  const r = gitRun(['ls-tree', rev, '--', path]);
  if (!r.ok) return { ok: false, err: r.err };
  const oid = parseLsTree(r.out);
  return oid === undefined ? { ok: false, err: 'unparseable ls-tree line' } : { ok: true, oid };
};
const showOf = (rev, path) => {
  const r = gitRun(['show', `${rev}:${path}`]);
  return r.ok ? { ok: true, text: r.out } : { ok: false, err: r.err };
};

/* ONE ROW, FROM INJECTED READERS, so the selftest drives the call site and not only the helpers.
   `read.blob(rev, path)` → `{ ok, oid }` and `read.show(rev, path)` / `read.diff(path)` →
   `{ ok, text }`. Any failed read makes the row `unreadable` with the read it could not make. */
export function examineRow(path, base, branch, read) {
  const b = read.blob(base, path),
    m = read.blob('origin/main', path),
    h = read.blob(branch, path);
  for (const [name, r] of [
    ['merge-base', b],
    ['origin/main', m],
    ['branch', h]
  ]) {
    if (!r.ok) return { path, verdict: 'unreadable', reason: 'could not read the ' + name + ' blob: ' + (r.err || 'read failed') };
  }
  const row = { path, verdict: classifyPath({ base: b.oid, main: m.oid, branch: h.oid }) };
  if (row.verdict !== 'diverged') return row;
  const d = read.diff(path);
  if (!d.ok) return { path, verdict: 'unreadable', reason: 'could not read the branch diff: ' + (d.err || 'read failed') };
  /* main deleted the path: its text is truly empty. main holds a blob: its text must be READ, and a
     failed read is unreadable, never an empty file that holds none of the branch's lines. */
  let mainText = '';
  if (m.oid != null) {
    const sh = read.show('origin/main', path);
    if (!sh.ok) return { path, verdict: 'unreadable', reason: 'could not read main’s copy: ' + (sh.err || 'read failed') };
    mainText = sh.text;
  }
  const ref = refineDiverged(distinctiveAdded(d.text), mainText);
  row.verdict = ref.verdict;
  row.reason = ref.reason;
  if (ref.absent) row.absent = ref.absent;
  return row;
}

/* THE POPULATION, every bucket named, so `paths` reconciles: landed + landedWithEvidence + stranded
   + diverged + unreadable = paths. The exit follows the worst bucket: unreadable 2, stranded 1. */
export function tally(rows) {
  const by = (v) => rows.filter((r) => r.verdict === v);
  const t = { paths: rows.length, landed: by('landed'), landedWithEvidence: by('landed-with-evidence'), stranded: by('stranded'), diverged: by('diverged'), unreadable: by('unreadable') };
  t.exit = t.unreadable.length ? 2 : t.stranded.length ? 1 : 0;
  return t;
}

/* `gh pr view <branch>` FAILS for two reasons that need opposite answers: the branch has no PR
   (not applicable, exit 0) or gh could not answer (no gh, no auth, no network — could not
   determine, exit 2). Only gh's own "no pull requests found" text is the first. */
export function ghSaysNoPr(stderr) {
  return /no (open )?pull requests? found/i.test(String(stderr || ''));
}

/* WHICH REF DOES `--pr <N>` INSPECT? Pure, because this is the decision the whole mode exists to
   make and it must be pinned: **the OID, never the branch name.** A merged branch is reaped by
   `delete_branch_on_merge`, so the name is gone while the head commit remains retrievable — the
   failure this replaces was a lookup keyed on a name that no longer exists, not a closed window and
   not an unfetchable commit. A future refactor that "simplifies" this back to `headRefName` would
   restore the exact bug with every test still green, which is why the assertion is on the CHOICE
   rather than on the output. */
export function prRefChoice(pr) {
  if (!pr || typeof pr.headRefOid !== 'string' || !/^[0-9a-f]{7,40}$/.test(pr.headRefOid)) return { refuse: 'PR has no usable headRefOid' };
  return {
    ref: pr.headRefOid,
    label: '#' + pr.number + ' (' + (pr.headRefName || '<branch deleted>') + ' @ ' + pr.headRefOid.slice(0, 9) + ')',
    usedName: false
  };
}

if (IS_MAIN && has('--selftest')) {
  let pass = 0,
    fail = 0;
  const eq = (n, a, e) => {
    if (String(a) === String(e)) {
      pass++;
      console.log('  ✓ ' + n);
    } else {
      fail++;
      console.log('  ✗ ' + n + '  — got ' + a + ' · want ' + e);
    }
  };

  eq('main has the branch content — landed', classifyPath({ base: 'A', main: 'B', branch: 'B' }), 'landed');
  eq('main still holds the base and the branch moved — STRANDED', classifyPath({ base: 'A', main: 'A', branch: 'B' }), 'stranded');
  eq('a file the branch ADDED that main does not have — STRANDED', classifyPath({ base: null, main: null, branch: 'B' }), 'stranded');
  eq('a file the branch DELETED that main still has — STRANDED', classifyPath({ base: 'A', main: 'A', branch: null }), 'stranded');
  eq('three different blobs — DIVERGED, not a pass', classifyPath({ base: 'A', main: 'C', branch: 'B' }), 'diverged');
  eq('…and diverged is never reported as landed', classifyPath({ base: 'A', main: 'C', branch: 'B' }) === 'landed', false);
  eq('an untouched file reads landed, not stranded', classifyPath({ base: 'A', main: 'A', branch: 'A' }), 'landed');
  /* The healthy squash merge, which the patch-id check gets WRONG: the branch's commits have no
     upstream equivalents, but every blob matches. Content sees it; `git cherry` cannot. */
  eq('a squash-merged PR reads landed on every path', ['x', 'y', 'z'].map((b) => classifyPath({ base: 'A', main: b, branch: b })).join(','), 'landed,landed,landed');

  /* The timezone bug, pinned so it cannot come back. Same instant, two spellings. */
  const MERGED = '2026-08-11T20:22:11Z';
  const AT_MERGE = Math.floor(Date.parse(MERGED) / 1000);
  eq('a push at the merge instant is 0 s, not ±14400', pushedAfterMergeSec(AT_MERGE, MERGED), 0);
  eq('a push 30 min AFTER the merge is positive', pushedAfterMergeSec(AT_MERGE + 1800, MERGED), 1800);
  eq('a push 30 min BEFORE is negative', pushedAfterMergeSec(AT_MERGE - 1800, MERGED), -1800);
  /* A 4 h offset is EXACTLY the magnitude of the EDT/UTC mistake, and it must not be silently
     absorbed: a push 2 h after a merge has to read positive, not "clean". */
  eq('a push 2 h after a merge is NOT absorbed by a 4 h timezone slip', pushedAfterMergeSec(AT_MERGE + 7200, MERGED) > 0, true);
  eq('a non-date returns null rather than NaN-compares as safe', pushedAfterMergeSec(AT_MERGE, 'not a date'), null);
  eq('a non-numeric head returns null', pushedAfterMergeSec('nope', MERGED), null);

  /* ── THE DIVERGED PROBE ───────────────────────────────────────────────────────────────────── */
  const DIFF = ['+++ b/x.js', '+  const distinctiveIdentifierOne = 1;', '+}', '+', '+  const distinctiveIdentifierTwo = 2;', '-  gone();'].join('\n');
  eq('only distinctive ADDED lines are probed', distinctiveAdded(DIFF).join('|'), 'const distinctiveIdentifierOne = 1;|const distinctiveIdentifierTwo = 2;');
  eq(
    '…the +++ header is not a code line',
    distinctiveAdded(DIFF).some((l) => l.includes('+++')),
    false
  );
  eq('…and a bare `+}` is excluded — it would match everywhere and resolve every row to LANDED', distinctiveAdded(DIFF).includes('}'), false);
  eq(
    'removed lines are not added lines',
    distinctiveAdded(DIFF).some((l) => l.includes('gone')),
    false
  );

  const L = distinctiveAdded(DIFF);
  eq('every added line present on main — resolves to landed WITH EVIDENCE', refineDiverged(L, L.join('\n')).verdict, 'landed-with-evidence');
  eq('none present — the divergence was hiding a real loss', refineDiverged(L, 'unrelated content').verdict, 'stranded');
  eq('some present — stays DIVERGED rather than being resolved either way', refineDiverged(L, L[0]).verdict, 'diverged');
  eq('…and names what is missing', refineDiverged(L, L[0]).absent.length, 1);
  /* The refinement can only ever turn a LOUD verdict quiet, so it must decline when it cannot see
     enough. One line is not a sample. */
  eq('fewer than two distinctive lines — DECLINES, diverged stands', refineDiverged(['x'], 'x').verdict, 'diverged');
  eq('no lines at all — declines rather than declaring landed', refineDiverged([], 'anything').verdict, 'diverged');

  /* THE DELETED-BRANCH CASE — the only case `--pr` exists for, and the one the pre-existing tests
     structurally could not reach because every one of them addressed a branch by NAME. */
  {
    var gone = prRefChoice({ number: 2102, headRefOid: '363a09271312c83fe2e2bc65e3dbbb4b935173f3', headRefName: null });
    eq('a reaped branch resolves to its head OID', gone.ref, '363a09271312c83fe2e2bc65e3dbbb4b935173f3');
    eq('the ref is the OID, never the branch name', gone.usedName, false);
    eq('the label says the branch is gone rather than printing null', /<branch deleted>/.test(gone.label), true);
    var live = prRefChoice({ number: 7, headRefOid: 'abc1234def5', headRefName: 'claude/x' });
    eq('a live branch still resolves by OID — one path, not two', live.ref, 'abc1234def5');
    eq('the label keeps the branch name when there is one', /claude\/x/.test(live.label), true);
    eq('no usable OID REFUSES rather than falling back to the name', !!prRefChoice({ number: 1, headRefOid: null }).refuse, true);
    eq('a missing payload refuses', !!prRefChoice(null).refuse, true);
  }

  /* ── ABSENT IS NOT UNREADABLE (Shrike report 504) — driven through examineRow, the call site ── */
  eq('ls-tree output names the blob', parseLsTree('100644 blob 0123456789abcdef0123456789abcdef01234567\tx.js'), '0123456789abcdef0123456789abcdef01234567');
  eq('empty ls-tree output is an ABSENT path (null)', parseLsTree(''), null);
  eq('a garbled ls-tree line is not absence', parseLsTree('garbage'), undefined);
  const ok = (oid) => ({ ok: true, oid });
  const BAD_READ = { ok: false, err: 'fatal: bad object' };
  const reader = (blobs, extra) =>
    Object.assign(
      {
        blob: (rev) => blobs[rev === 'origin/main' ? 'main' : rev === 'BASE' ? 'base' : 'branch'],
        show: () => ({ ok: true, text: '' }),
        diff: () => ({ ok: true, text: '' })
      },
      extra || {}
    );
  eq('two FAILED reads are not two equal nulls — unreadable, never landed', examineRow('x.js', 'BASE', 'BR', reader({ base: ok('A'), main: BAD_READ, branch: BAD_READ })).verdict, 'unreadable');
  eq('…the row names the read it could not make', /origin\/main blob/.test(examineRow('x.js', 'BASE', 'BR', reader({ base: ok('A'), main: BAD_READ, branch: BAD_READ })).reason), true);
  eq('an ABSENT path still classifies — a file the branch added is stranded', examineRow('x.js', 'BASE', 'BR', reader({ base: ok(null), main: ok(null), branch: ok('B') })).verdict, 'stranded');
  const DIV = { base: ok('A'), main: ok('C'), branch: ok('B') };
  const DIFF2 = ['+  const distinctiveIdentifierOne = 1;', '+  const distinctiveIdentifierTwo = 2;'].join('\n');
  eq(
    'a FAILED read of main’s copy is unreadable, not "none of the lines are on main"',
    examineRow('x.js', 'BASE', 'BR', reader(DIV, { diff: () => ({ ok: true, text: DIFF2 }), show: () => BAD_READ })).verdict,
    'unreadable'
  );
  eq(
    '…while a READ copy that lacks the lines is stranded',
    examineRow('x.js', 'BASE', 'BR', reader(DIV, { diff: () => ({ ok: true, text: DIFF2 }), show: () => ({ ok: true, text: 'other' }) })).verdict,
    'stranded'
  );
  eq(
    '…and a path main DELETED reads as empty without a show (a failing show is never called)',
    examineRow('x.js', 'BASE', 'BR', reader({ base: ok('A'), main: ok(null), branch: ok('B') }, { diff: () => ({ ok: true, text: DIFF2 }), show: () => BAD_READ })).verdict,
    'stranded'
  );
  eq('a failed branch diff is unreadable', examineRow('x.js', 'BASE', 'BR', reader(DIV, { diff: () => BAD_READ })).verdict, 'unreadable');
  const T1 = tally([{ verdict: 'landed' }, { verdict: 'landed' }, { verdict: 'stranded' }, { verdict: 'unreadable' }, { verdict: 'landed-with-evidence' }]);
  eq('the population reconciles: every bucket sums to paths', T1.landed.length + T1.landedWithEvidence.length + T1.stranded.length + T1.diverged.length + T1.unreadable.length, T1.paths);
  eq('an unreadable row exits 2, ahead of a stranded one', T1.exit, 2);
  eq('stranded alone exits 1', tally([{ verdict: 'stranded' }, { verdict: 'landed' }]).exit, 1);
  eq('all landed exits 0', tally([{ verdict: 'landed' }]).exit, 0);
  eq('gh’s own "no pull requests found" is NO PR', ghSaysNoPr('no pull requests found for branch "claude/x"'), true);
  eq('an auth failure is NOT "no PR" — it is could-not-determine', ghSaysNoPr('gh: To get started with GitHub CLI, please run: gh auth login'), false);
  eq('a missing gh binary is NOT "no PR"', ghSaysNoPr('spawnSync gh ENOENT'), false);
  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

if (IS_MAIN && !has('--selftest')) {
  /* ── `--pr <N>`: ask by NUMBER, resolve by OID ────────────────────────────────────────────────
     `delete_branch_on_merge` is true repo-wide, so the branch this tool wants to inspect is usually
     GONE by the time anyone runs it — and every path below addressed it by NAME, so the check was
     unavailable for exactly the merges it exists to audit.

     ⚠️ The cause is none of the three things it looks like. It is **not a closed window** (nothing
     expires), **not an unfetchable commit** (the head SHA is still retrievable long after the branch
     is reaped), and not a permissions problem. It is **a lookup keyed on a name that no longer
     exists** — `gh pr view <branch>` cannot resolve a deleted ref, so `state` came back UNKNOWN and
     the tool correctly declined on its own terms.

     `gh pr view` already accepts a PR NUMBER, so this is one invocation rather than a new
     integration: the same call that answers `state`/`mergedAt` also yields `headRefOid`, which is
     fetched by SHA and used everywhere a branch ref was. A deleted branch is unreachable by NAME,
     not by OID. */
  const prNum = opt('--pr', null);
  let branch = null;
  let prState = null,
    prMergedAt = null,
    prLabel = null;
  if (prNum != null) {
    if (!/^\d+$/.test(String(prNum))) {
      console.error('✗ --pr takes a PR NUMBER, got: ' + prNum);
      process.exit(2);
    }
    let j = null;
    try {
      j = JSON.parse(
        execFileSync('gh', ['pr', 'view', String(prNum), '--json', 'state,mergedAt,headRefOid,headRefName'], {
          encoding: 'utf8'
        })
      );
    } catch (_) {
      console.error(`✗ could not read PR #${prNum} from gh — is it a real PR, and is gh authenticated?`);
      process.exit(2);
    }
    prState = j.state;
    prMergedAt = j.mergedAt;
    /* Fetch the head by SHA. This is the step that makes a reaped branch inspectable, so a failure
       here is a REFUSAL naming what it wanted, never a silent fallback to the branch name — falling
       back would re-introduce the exact name lookup this mode exists to replace. */
    git(['fetch', '-q', 'origin', j.headRefOid]);
    if (!git(['cat-file', '-t', j.headRefOid], null)) {
      console.error(`✗ PR #${prNum}: head ${String(j.headRefOid).slice(0, 12)} is not retrievable from origin — cannot inspect it.`);
      process.exit(2);
    }
    const choice = prRefChoice({ ...j, number: prNum });
    if (choice.refuse) {
      console.error(`✗ PR #${prNum}: ${choice.refuse}`);
      process.exit(2);
    }
    branch = choice.ref;
    prLabel = choice.label;
  } else {
    branch = opt('--branch', git(['rev-parse', '--abbrev-ref', 'HEAD'], null));
  }
  if (!branch || branch === 'HEAD') {
    console.error('✗ cannot determine the branch — pass --branch <name> or --pr <N>.');
    process.exit(2);
  }
  /* ⚠️ THE QUESTION ONLY MEANS ANYTHING FOR A MERGED PR. An in-flight branch legitimately holds
     content that is not on main — that is what a branch IS. Reporting it as "stranded" would fire on
     every healthy PR in the repo, and a gate that is red by default gets switched off, taking the
     real finding with it (the same argument that kept a coverage threshold out of #1163). So the
     merge state is a PRECONDITION, checked first, and an unmerged branch is reported as
     not-applicable rather than as a pass — those are different answers. */
  let state = prState,
    mergedAt = prMergedAt;
  if (prNum == null) {
    try {
      const j = JSON.parse(execFileSync('gh', ['pr', 'view', branch, '--json', 'state,mergedAt'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      state = j.state;
      mergedAt = j.mergedAt;
    } catch (e) {
      const err = String((e && e.stderr) || (e && e.message) || e);
      if (!ghSaysNoPr(err)) {
        console.error(`✗ could not read the PR state of ${branch} from gh — ${err.trim().split('\n')[0]}`);
        console.error('  Nothing was compared. Is gh installed and authenticated? Or pass --pr <N>.');
        process.exit(2);
      }
      state = 'NO-PR';
    }
  }
  const shown = prLabel || branch;
  if (!state) {
    console.error(`✗ ${shown}: gh answered with no PR state — could not determine whether it merged. Nothing was compared.`);
    process.exit(2);
  }
  if (state !== 'MERGED') {
    console.log(`\n▸ ${shown}: PR state ${state} — nothing to check.`);
    console.log('  Content missing from main is EXPECTED on an unmerged branch. This tool answers');
    console.log('  "did the merge carry everything", which only has an answer after a merge.');
    process.exit(0);
  }
  const fetched = gitRun(['fetch', '-q', 'origin', 'main']);
  if (!fetched.ok) {
    console.error('✗ could not fetch origin/main — ' + fetched.err);
    console.error('  A stale origin/main would answer for a main that has since moved. Nothing was compared.');
    process.exit(2);
  }
  const base = git(['merge-base', 'origin/main', branch], null);
  if (!base) {
    console.error('✗ no merge-base between origin/main and ' + branch + ' — refusing to guess.');
    process.exit(2);
  }

  const listed = gitRun(['diff', '--name-only', base, branch]);
  if (!listed.ok) {
    console.error('✗ could not list the paths ' + branch + ' touched since ' + base.slice(0, 9) + ' — ' + listed.err);
    console.error('  Nothing was compared; an empty list here would have read as "every touched path is on main".');
    process.exit(2);
  }
  const paths = listed.out.split('\n').filter(Boolean);
  const read = {
    blob: blobOf,
    show: showOf,
    diff: (p) => {
      const r = gitRun(['diff', base, branch, '--', p]);
      return r.ok ? { ok: true, text: r.out } : { ok: false, err: r.err };
    }
  };
  const rows = paths.map((p) => examineRow(p, base, branch, read));
  const T = tally(rows);
  const stranded = T.stranded,
    landedEv = T.landedWithEvidence,
    diverged = T.diverged,
    unreadable = T.unreadable;

  /* THE DIAGNOSTIC, printed beside the verdict and never as it. A positive value means the branch was
     pushed after its PR merged, which is the MECHANISM of the failure — but it is not the failure,
     and the two disagree in both directions: a post-merge push that changed nothing is harmless, and
     a pre-merge push can still be excluded if the PR merged an older SHA. Reported so the content
     verdict has a plausible cause attached; the content verdict stands on its own. */
  const headSec = git(['log', '-1', '--format=%ct', branch], null);
  const delta = pushedAfterMergeSec(headSec, mergedAt);
  // §∅ — an absent diagnostic says WHY it is absent, so "no post-merge push" never stands in for it
  const deltaWhy = delta != null ? null : headSec == null ? 'head-commit-time-unreadable' : 'mergedAt-unparseable';

  if (has('--json')) {
    console.log(
      JSON.stringify(
        {
          branch,
          base,
          mergedAt,
          pushedAfterMergeSec: delta,
          pushedAfterMergeReason: deltaWhy,
          paths: paths.length,
          landed: T.landed.length,
          stranded,
          diverged,
          landedWithEvidence: landedEv,
          unreadable
        },
        null,
        2
      )
    );
  } else {
    console.log(`\n▸ ${branch} vs origin/main · ${paths.length} path(s) touched since ${base.slice(0, 9)}`);
    console.log(`  landed ${T.landed.length} · landed by probe ${landedEv.length} · stranded ${stranded.length} · diverged ${diverged.length} · unreadable ${unreadable.length}`);
    if (delta == null) console.log('  push time vs merge: not computed (' + deltaWhy + ')');
    else {
      const mins = Math.round(delta / 60);
      console.log(`  head was pushed ${mins >= 0 ? mins + ' min AFTER' : -mins + ' min before'} the merge at ${mergedAt}` + (delta > 0 ? '  ← the mechanism' : ''));
    }
    if (stranded.length) {
      console.log(`\n  ✗ ${stranded.length} STRANDED — origin/main still holds the merge-base version:`);
      for (const r of stranded) console.log('      ' + r.path);
      console.log('\n  These are on the branch and NOT on main. If the PR is already merged, they are');
      console.log('  invisible: nothing is red, the branch pushes, and gh reports MERGED. Recover with');
      console.log('    node tools/wt-new.mjs <task>-<sfx>          # a worktree on a volume with room');
      console.log('    git cherry-pick <the stranded commits, in order>');
    }
    if (landedEv.length) {
      console.log(`\n  ✓ ${landedEv.length} was DIVERGED, resolved by probe — main holds a later version that still contains this branch's lines:`);
      for (const r of landedEv) console.log('      ' + r.path + '  (' + r.reason + ')');
    }
    if (diverged.length) {
      console.log(`\n  ? ${diverged.length} DIVERGED — main holds a THIRD version. Not a verdict; look:`);
      for (const r of diverged) console.log('      ' + r.path + '  — ' + (r.reason || '') + (r.absent ? '\n          missing: ' + r.absent.join(' | ') : ''));
    }
    if (unreadable.length) {
      console.log(`\n  ⊘ ${unreadable.length} UNREADABLE — a read failed, so these rows hold no verdict:`);
      for (const r of unreadable) console.log('      ' + r.path + '  — ' + r.reason);
    }
    if (!paths.length) console.log('  ∅ the branch touched no path since the merge-base — nothing to compare');
    else if (!stranded.length && !diverged.length && !unreadable.length) console.log(`  ✓ every touched path is on main (${paths.length} of ${paths.length})`);
  }
  process.exit(T.exit);
}
