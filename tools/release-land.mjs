#!/usr/bin/env node
/*
 * tools/release-land.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ───────────────────────────────────────────────────────────────────────────────────────────────
 * THE WHOLE RELEASE, ONE COMMAND, NO OPERATOR MEMORY — stamp → build → gate → PR → merge → tag →
 * GitHub Release → cleanup. `tools/release.mjs` is the STAMP (version, changelog, ledgers); this is
 * everything after it, which used to live in a session's memory and was reconstructed by hand each
 * time.
 *
 * WHY IT EXISTS (v2.10.0, 2026-09-07). The stamp ran fine; the eleven steps after it were each done
 * by hand, and four were done wrong or late: `node tools/build.mjs` with no argument builds NOTHING
 * (it needs `--all`); the deleted changesets were staged three different ways before one passed the
 * shared-tree guard; the tag was cut but the GitHub *Release* object was not, so the repo's "Latest"
 * badge kept reading the previous version until the owner asked "did you tag it?"; and the worktree
 * was left behind. None of that is judgement — it is a checklist, and a checklist that lives in
 * memory is re-derived every release with a different error each time. So it is a program now.
 *
 *     node tools/release.mjs --full             # ← the entry point: launches THIS, detached
 *     node tools/release-land.mjs --status      # what step the running/last release is on
 *     node tools/release-land.mjs --dry-run     # plan only: version, branch, worktree; writes nothing
 *     node tools/release-land.mjs --resume      # continue the last run from its first unfinished step
 *     node tools/release-land.mjs --restamp     # main moved below the stamp: retire the stale tree, start at `plan`
 *     (`release.mjs` sends this tool a `--foreground` token and NOTHING here reads it. This tool is
 *      always attached; the detaching is the launcher's. A refusal spec added here must still declare
 *      the token, or the launcher's own invocation becomes the first thing it refuses.)
 *
 * IT DETACHES BY DEFAULT, and the reason is measured, not stylistic. The chain is ~45–90 minutes
 * (stamp gate ~2 min · build+docs · `npm run check` 10+ min · CI + Mergify's serial queue 10–60 min),
 * and the operator's tool loop caps a foreground command at 10 minutes. Every hand-written waiter
 * around that cap has been wrong in one of CLAUDE.md §👥.4's four ways. So the launcher forks this
 * process as its own session leader, points stdout/stderr at a log, and returns in under a second;
 * progress is a STATE FILE (`--status`), not a process to poll. Nothing is hidden: the log path and
 * the PID are printed at launch and the state file names every step, its outcome and its evidence.
 *
 * STEPS — each is idempotent-by-detection where GitHub is the store of record (a tag that already
 * points at the merge sha is skipped, an existing Release is skipped), so `--resume` after a crash
 * never double-creates and never re-stamps:
 *   plan      release.mjs --dry-run --skip-gates → the version this fold will produce
 *   worktree  a private checkout off origin/main (§👥.1); node_modules symlinked from the primary
 *   stamp     node tools/build.mjs --all, then node tools/release.mjs (runs THE WALL: verify-fixtures
 *             --check; refuses on red). The build comes first because an author PR carries no bundle, so
 *             between a merge and the walker's regen PR main holds a stale one (v2.37.0, 2026-11-24)
 *   build     node tools/build.mjs --all  (⚠ bare build.mjs builds nothing — measured)
 *   docs      node tools/build-docs.mjs   (served copies; `verify:docs` reds until this runs)
 *   timings   price every test group (tests/group-timings.json) before the gate reads the untimed share.
 *             Never blocking: a refusal keeps the committed file, and the log names the reason
 *   gate      npm run check — the FULL gate, on the final tree, once
 *   scan      the new CHANGELOG section is leak-scanned BEFORE it is committed (see leakScan)
 *   commit    stage by EXPLICIT PATH from `git status --porcelain`; deleted changesets via
 *             `git rm --cached`; REFUSES on any untracked path — a release produces none
 *   push      plain push of a new branch; never any --force
 *   pr        gh pr create — a 2-line body; Mergify queues every non-draft, unlabelled PR
 *   merge     poll until MERGED; after a grace period hand the PR to land-pr.mjs (the fallback
 *             CLAUDE.md §👥.5 names) rather than assume the queue is moving
 *   tag       at the MERGE sha (never the branch tip — squash rewrites it); `-s` when a signing
 *             key is configured, `-a` otherwise; pushed with a plain `git push origin v<X>`
 *   release   gh release create v<X> --title "Tepna v<X>" --notes-file <changelog section>
 *             --verify-tag — the object GitHub's "Latest" badge reads; a tag alone is not a release.
 *             Then it attaches every owned bundle plus `Tepna-v<X>-offline.zip`, read at the merge
 *             sha (`--attach v<X>` backfills an existing Release; a resume uploads only what is missing)
 *   cleanup   tools/wt-done.mjs on the worktree (refuses if in use — reported, not forced) and a
 *             fast-forward of the primary checkout's main when it is clean
 *
 * WHAT IT DOES NOT DO. It does not decide WHEN to release (owner ruling 2026-09-07: ≥25 pending
 * changesets or weekly). It does not touch a dirty tree, a checked-out branch ref, or a worktree it
 * did not create. It does not read the README's narrative prose — release.mjs prints which numbers
 * it could not check; those lines are echoed into the log for a human to read, and the release does
 * not wait for them (a stale sentence is a docs fix; a stale ledger is what the gate is for).
 *
 * THE PURE PARTS ARE GATE-BACKED (`--selftest`, run by CI's tool-selftest step): porcelain
 * classification, changelog-section extraction, the leak scan, tag/PR text, and the resume plan.
 * Everything that touches git/gh/the filesystem is in the step runners.
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
 * state, the logs and the assets go to `tepna-release-land` under `os.tmpdir()`. A write into a
 * checkout goes to the release worktree that the run makes and names in its state. The row stays
 * pending, as the brief asks.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { classify as classifyPath, generatedSet } from './rebase-safe.mjs';
import { escapeRe } from './regex-escape-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = join(tmpdir(), 'tepna-release-land');
const LATEST = join(STATE_DIR, 'latest.json');

/* ── pure core ────────────────────────────────────────────────────────────────────────────────── */

export const STEPS = ['plan', 'worktree', 'stamp', 'build', 'docs', 'timings', 'gate', 'scan', 'commit', 'push', 'pr', 'merge', 'tag', 'release', 'cleanup'];

/* The record of a failed child. Its STDERR comes first and whole up to the cap, because that is where a
   refusal names itself; the stdout tail is context and takes what is left. `(err + out).slice(-3000)`
   kept the end of a long stdout and dropped the one line that named the gate (v2.37.0, 2026-11-24). */
export function failureText(what, r, logFile = null, cap = 3000) {
  const how = r.signal ? `killed by ${r.signal}, no verdict` : `exit ${r.code}`;
  const err = r.err.trim().slice(-cap);
  const room = cap - err.length;
  const out = room > 0 ? r.out.trim().slice(-room) : '';
  return [`${what} ${how}:`, err, out && `--- stdout tail\n${out}`, logFile && `full output: ${logFile}`].filter(Boolean).join('\n');
}

/* What a refused pre-flight gate says about itself, in one short text for stderr: the command, how it
   ended, every failing line and the last lines. A gate that a SIGNAL ended gave no verdict, so it is
   never called red. Measured 2026-11-24: the v2.37.0 stamp refused and its record named no gate and no
   failing assertion, because `process.exit` right after a large write to a pipe drops what is unflushed. */
export function gateFailure(cmd, r) {
  const how = r.error ? `did not start: ${r.error.message}` : r.status === null ? `was killed by ${r.signal || 'an unnamed signal'} and gave NO VERDICT` : `exited ${r.status}`;
  const lines = (r.stdout || '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .filter((l) => l.trim());
  const red = lines.filter((l) => /^\s*(✕|✗|✖|not ok\b|FAIL\b)/.test(l));
  const part = (head, ls) => (ls.length ? `\n  ${head}:\n${ls.map((l) => `    ${l.trim().slice(0, 300)}`).join('\n')}` : '');
  return `Gate failed: ${cmd.join(' ')} ${how} — refusing to release. (--skip-gates is dev-only.)${part(`${red.length} failing line(s)${red.length > 20 ? ', the first 20' : ''}`, red.slice(0, 20))}${part('the last lines', lines.slice(-8))}`;
}

/* What a `--resume` keeps. A run that never finished its stamp wrote nothing into the release, so its
   plan and its base are re-read: main has moved since, and the changesets that moved with it belong in
   this cut. From the stamp on, every finished step stays finished. */
export const resumeDone = (done) => (done.includes('stamp') ? done : []);

/* Does a resume read main before its first step? Only between the commit and the merge: before the
   commit the steps `gate` and `commit` read it, and after the merge the release is on main. */
export const resumeGuards = (done, pr = 'NONE') => done.includes('commit') && !done.includes('merge') && pr !== 'MERGED';

/* RL-1 (Tern, #26777). Is the run that the state names alive on this host? The state holds the
   process number and the host of its run. `alive(pid)` is injected, so the selftest has no process.
   The state folder belongs to one machine, so a different host name is a renamed machine: its
   process numbers name nothing here. */
export function runLive(st, { host, self, alive }) {
  return Boolean(st && st.pid && st.pid !== self && st.host === host && alive(st.pid));
}

/* ── transient API failures ─────────────────────────────────────────────────────────────────────
   Measured 2026-11-12: one transient GitHub error at the `pr` step killed the v2.32.0 chain AFTER
   it had committed and pushed. `gh pr create` returned `GraphQL: Something went wrong while
   executing your query`. `release-due.mjs` then HELD on every later run, because a recorded
   unfinished run belongs to the operator and not to the timer — so the cadence stopped until a
   person acted, and the fleet banner stays quiet for the first 12 h of that.

   The set below is PRE-STATED and narrow, and every member names what the SERVER said. An
   unrecognised failure is never retried: a real refusal — a protected branch, a bad token, a PR
   that already exists — must still stop the chain on the first attempt. */
export const TRANSIENT_PATTERNS = [
  /Something went wrong while executing your query/i,
  /\b(Bad Gateway|Service Unavailable|Gateway Time-?out|Internal Server Error)\b/i,
  /\bHTTP (?:429|50[0234])\b/i,
  /was submitted too quickly|secondary rate limit/i,
  /\b(ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENETUNREACH)\b/,
  /Connection reset by peer|Could not resolve host|Operation timed out|Empty reply from server/i,
  /The remote end hung up unexpectedly|RPC failed|early EOF/i
];

/* True only for a failure text the list above names. A non-string and an empty text are false —
   absence of a message is not evidence of a transient server, and a silent failure must stop. */
export function isTransientApiError(text) {
  if (typeof text !== 'string' || !text) return false;
  return TRANSIENT_PATTERNS.some((re) => re.test(text));
}

/* Deterministic, capped, 1-based: 2 s, 4 s, 8 s, 16 s, … There is no jitter, because this chain is
   the only client of its own steps and a readable sequence is what the log has to show. The default
   four tries therefore wait 2 + 4 + 8 = 14 s in total before they give up. */
export function backoffMs(attempt, baseMs = 2000, capMs = 30000) {
  return Math.min(capMs, baseMs * 2 ** (Math.max(1, attempt) - 1));
}

/* Which steps remain, given what the state file says finished. Order is STEPS' order; a step is
   never re-run once recorded done, so a crash between two steps resumes at the second.
   A run that recorded the LAST step is finished, whatever STEPS holds now. A step added after that
   run never ran for it and never will: `timings` joined in #5785, and the finished v2.37.0 run then
   read 3 on `--status`, so `release-due` held the next release (2026-11-26 03:03 UTC). */
export function remaining(done) {
  const d = new Set(done || []);
  if (d.has(STEPS[STEPS.length - 1])) return [];
  return STEPS.filter((s) => !d.has(s));
}

/* `git status --porcelain` → what to `git add`, what to `git rm --cached`, and what to REFUSE on.
   A release touches only tracked files: the stamp edits ledgers, the builders rewrite bundles and
   served copies, and the fold DELETES changesets. An untracked path therefore cannot be the
   release's — it is a concurrent session's, or a builder writing somewhere new — and staging it by
   accident is exactly the §👥.2 blanket-add failure this classification exists to prevent. Renames
   and conflicts are refused for the same reason: the release never produces them. */
export function classifyStatus(porcelain) {
  const out = { add: [], del: [], untracked: [], other: [] };
  for (const raw of String(porcelain || '').split('\n')) {
    if (!raw.trim()) continue;
    const xy = raw.slice(0, 2);
    const path = raw.slice(3).replace(/^"(.*)"$/, '$1');
    if (xy === '??') out.untracked.push(path);
    else if (/^[ MA][MA]$|^[MA] $|^ [MA]$/.test(xy)) out.add.push(path);
    else if (/^[ D]D$|^D $/.test(xy)) out.del.push(path);
    else out.other.push(raw);
  }
  return out;
}

/* The `## [X.Y.Z] — date` section of CHANGELOG.md, up to the next `## [` heading, trimmed.
   `null` when the version has no section — the caller must refuse, never publish an empty release. */
export function changelogSection(text, version) {
  const lines = String(text || '').split('\n');
  /* `escapeRe`, never a dot-only escape: a replace that escapes dots and leaves backslashes builds a
     pattern whose meaning depends on the literal (CodeQL `js/incomplete-sanitization`, alert 233, open
     from 2026-09-07). The home for that escape is `regex-escape-core.mjs`, under the closed row
     `2026-10-30-the-regex-escaper-is-copied-seven-times-and-exported-twice`. */
  const esc = escapeRe(version);
  const head = new RegExp('^## \\[' + esc + '\\]');
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return null;
  const body = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## \[/.test(lines[i])) break;
    body.push(lines[i]);
  }
  const s = body.join('\n').trim();
  return s ? s : null;
}

/* GENERIC leak patterns — things that must never reach a public Release body. Deliberately generic:
   an absolute home path, a push-notification topic URL, a long opaque token inside a URL, a Windows
   user path. Anything project-specific (a device serial, a vendor name that must stay out of public
   artifacts) belongs in an EXTERNAL denylist file (`TEPNA_RELEASE_DENYLIST`, one regex per line),
   because writing the forbidden string into the repo to check for it is the leak. */
export const LEAK_PATTERNS = [
  ['absolute home path', /\/home\/[A-Za-z0-9_-]+\//],
  ['windows user path', /[A-Za-z]:\\Users\\/],
  ['ntfy topic URL', /ntfy\.sh\//i],
  ['long token in URL', /https?:\/\/\S*[A-Za-z0-9_-]{32,}/]
];

export function leakScan(text, extra = []) {
  const hits = [];
  const pats = LEAK_PATTERNS.concat(extra.map((re, i) => ['denylist #' + (i + 1), re]));
  String(text || '')
    .split('\n')
    .forEach((line, n) => {
      for (const [name, re] of pats) if (re.test(line)) hits.push({ line: n + 1, rule: name, text: line.slice(0, 120) });
    });
  return hits;
}

/* Denylist file → regexes. Blank lines and `#` comments skipped; a line that is not a valid regex is
   matched literally, so a typo tightens the scan rather than silently loosening it. */
export function parseDenylist(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    try {
      out.push(new RegExp(l, 'i'));
    } catch {
      out.push(new RegExp(escapeRe(l), 'i'));
    }
  }
  return out;
}

/* `-s` only when a key is configured — a signed-tag attempt with no key fails AFTER the merge, which
   is the worst place to stop. v1.8.0 was the last signed tag; rig-x870 carries no key. */
export function tagArgs(version, signingKey) {
  return ['tag', signingKey ? '-s' : '-a', 'v' + version, '-m', 'v' + version];
}

export function commitMessage(version, session) {
  return `release: v${version}\n\nFleet-Session: ${session}`;
}

/* 1–2 lines, per the house rule for internal tooling PRs. The changelog is the long form. */
/**
 * The release PR body. Opens with a `Rule 0:` line because `tools/pr-compliance.mjs` has been a REQUIRED
 * context since #3368 and reds any PR without one — so **every release PR reded**, and v2.18.0 (#3423)
 * had the line prepended by hand before it could land. A generated body that cannot satisfy a required
 * gate makes the one unattended command in the repo attended.
 *
 * 🔴 THE LINE NAMES WHAT THE RELEASE ACTUALLY READ, and says plainly that it is not a doc-search.
 * A release is a mechanical fold of pending changesets; it investigates nothing, so there is no prior
 * work to find and no query to quote. Writing a plausible `doc-search` invocation here to satisfy the
 * gate would be a fabricated evidence line in the one place nobody re-reads — the same class the gate
 * exists to prevent, wearing the gate's own clothes. Naming `changes/*.md` is true and checkable: the
 * changesets it folds are listed underneath.
 */
export function prBody(version, level, n, session, changesets) {
  const names = Array.isArray(changesets) ? changesets.filter(Boolean) : [];
  const listed = names.length ? `\n\n${names.map((c) => `- \`${c}\``).join('\n')}` : '';
  return [
    `Rule 0: the release reads \`changes/*.md\` — the ${n} pending changeset(s) folded here, listed below. A release is a mechanical fold and performs no investigative search, so no doc-search query is quoted (tools/release-land.mjs).`,
    '',
    `Fold of ${n} changeset(s) → v${version} (${level}). Cut by tools/release-land.mjs.${listed}`,
    '',
    `Fleet-Session: ${session}`
  ].join('\n');
}

/* ── MTX-2b · THE PUBLISHED SET IS THE SET THE RELEASE FOLDED ──────────────────────────────────────
   `plan` is step 1 and `worktree` is step 2, and the fetch lives in step 2. So `st.to`, `st.level`,
   `st.n` and `st.names` described whatever HEAD the operator held, while the release is stamped in a
   tree cut from `origin/main`. `stamp` catches a version mismatch below, and nothing derived the NAMES
   again. `prBody` then publishes them as the evidence for its own Rule 0 line, so two trees that fold
   to the same version with different pending sets — a changeset on main that does not move the level,
   or a local changeset on the primary — made the body name a set this release never folded. The Rule 0
   line exists so a reader can check that claim, and the check is what broke.
   `release.mjs` prunes each consumed changeset in the worktree, so the fold leaves its own record:
   the deleted paths under `changes/`. That record is the release, not a plan read from another tree. */
export function foldedNames(gitDiffNameOnly) {
  return (
    String(gitDiffNameOnly || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('changes/'))
      .map((l) => l.slice('changes/'.length))
      /* The same predicate `release.mjs` reads a changeset by (`isChangeset`): a README or a dot file
       under `changes/` is not one, and a deleted one would not have been folded. */
      .filter((f) => f.endsWith('.md') && f !== 'README.md' && !/^[._]/.test(f))
      .sort()
  );
}

/* What the plan said against what the fold did. Both lists, because either direction is a wrong
   claim: a planned name the fold did not consume, and a consumed name the plan never saw. */
export function nameDrift(planned, folded) {
  const P = new Set(planned || []),
    F = new Set(folded || []);
  return {
    plannedOnly: (planned || []).filter((x) => !F.has(x)).sort(),
    foldedOnly: (folded || []).filter((x) => !P.has(x)).sort()
  };
}

export function parsePlan(dryRunStdout) {
  const m = /DRY RUN: (\d+\.\d+\.\d+) → (\d+\.\d+\.\d+) \((major|minor|patch)\)/.exec(dryRunStdout || '');
  if (!m) return null;
  const consume = /Would consume: (.*)/.exec(dryRunStdout || '');
  /* The NAMES, not just the count. `parsePlan` already split this line to count it and threw the names
     away, so the PR body could say "40 changeset(s)" and nothing about which — and the Rule 0 line
     added above claims the release read `changes/*.md`, which is only checkable if the body says what
     it found there. */
  const names = consume
    ? consume[1]
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
  return { from: m[1], to: m[2], level: m[3], n: names.length, names };
}

/* Minutes the chain leaves a PR to the merge queue before it acts: `batch_max_wait_time` (10) plus
   `checks_timeout` (90) for the first batch and for each of its `max_checks_retries` (1) in
   `.mergify.yml`. Past that, the queue itself has given up on the batch. A limit of 100 gives a
   release to land-pr while the one retry of its batch can still run (2026-12-25). */
export const QUEUE_HOLD_MAX_MIN = 190;

/* Mergify holds the PR while its check run is not complete. Measured 2026-11-24 on PR 5706: the queue
   was 17 min into a batch check when the grace ended, `land-pr` merged the PR directly, and Mergify
   then checked the other PR of that batch again. UNSTABLE is the normal state of a queued PR, so
   `mergeStateStatus` cannot say this. */
export function queueHolds(view) {
  const runs = (view && view.statusCheckRollup) || [];
  return runs.some((c) => c && c.name === 'Mergify Merge Queue' && c.status !== 'COMPLETED');
}

/* The two clocks of the wait. `idleSince` restarts whenever the queue holds the PR, so the grace counts
   time OUTSIDE the queue. `heldSince` is the start of the current hold. An unreadable view moves neither. */
export function queueClock(clock, view, nowMs) {
  if (!view) return clock;
  if (!queueHolds(view)) return { idleSince: clock.idleSince, heldSince: null };
  return { idleSince: nowMs, heldSince: clock.heldSince == null ? nowMs : clock.heldSince };
}

/* Merge polling verdict from `gh pr view --json state,mergeCommit,mergeStateStatus,statusCheckRollup`.
   `idleMin` is the time outside the queue, `heldMin` the length of the current hold. */
export function mergeVerdict(view, idleMin, graceMin, heldMin = 0) {
  if (!view) return { action: 'wait', why: 'unreadable — an unreadable snapshot is not a closed PR' };
  if (view.state === 'MERGED') return { action: 'done', sha: view.mergeCommit && view.mergeCommit.oid };
  if (view.state === 'CLOSED') return { action: 'fail', why: 'PR closed without merging' };
  if (view.mergeStateStatus === 'DIRTY') return { action: 'fail', why: 'merge conflict — rebase by hand (§👥.2c)' };
  if (queueHolds(view)) {
    const why = `${view.mergeStateStatus}; in the Mergify queue for ${Math.floor(heldMin)} min`;
    if (heldMin < QUEUE_HOLD_MAX_MIN || graceMin === Infinity) return { action: 'wait', why };
    return { action: 'land', why: `${why}, its limit is ${QUEUE_HOLD_MAX_MIN} — handing to land-pr` };
  }
  if (idleMin >= graceMin) return { action: 'land', why: `still ${view.mergeStateStatus} after ${graceMin} min outside the queue — handing to land-pr` };
  return { action: 'wait', why: `${view.mergeStateStatus}; not in the Mergify queue` };
}

/* ── I/O helpers ──────────────────────────────────────────────────────────────────────────────── */

/* ── release assets ──────────────────────────────────────────────────────────────────────────────
 * Owner 2026-10-31: "pack html dexes so people with phones dont have to crawl thru repo". A Release
 * carried notes and no files (v2.25.0: 0 assets), so an offline copy meant cloning the repo. The
 * release step now attaches each owned bundle as its own download, plus one offline zip that also
 * holds the two reader pages whose relative links (sibling bundles, screenshots, licence CSS) break
 * when a page is downloaded alone. Every byte comes from the MERGE sha, so the files match the tag. */
export const OFFLINE_DOCS = ['How to Collect Data.html', 'Why This Exists.html'];
export const OFFLINE_DOC_ASSETS = ['how-to-collect/', 'licensing/dex-license.css', 'dex-badges.css'];
/* The owner opened the v3.11.0 zip and found dead links (Kestrel, board 15670). Every app links its
   `<App> Reference.html` guide and `index.html`, and the zip carried neither. It carried no LICENSE or
   NOTICE either. Each guide is a top-level `docs/` page named for its app, so the layout reads them
   off the tree: a new guide joins the zip with no edit here. */
export const OFFLINE_GUIDE_RE = /^docs\/[^/]+ Reference\.html$/;
export const OFFLINE_ROOT_FILES = ['LICENSE', 'NOTICE'];
/* A zipped reader page links site pages that the zip does not carry (`Science.html` links twelve
   papers). An ANCHOR to one of them points at the published page instead, in the site's canonical
   form. Nothing else rewrites: a stylesheet, script or image the zip lacks stays a dead link. */
export const OFFLINE_SITE = 'https://tepna.net/';

/** GitHub rewrites a space in an asset name to a dot; name it ourselves so the URL is predictable. */
export function assetName(path) {
  return basename(path).replace(/\s+/g, '-');
}
export function offlineZipName(version) {
  return `Tepna-v${version}-offline.zip`;
}
/** The bundle downloads, in fleet order, de-duplicated. An empty list is a refusal, never a release with no files. */
export function bundleAssets(bundles, orchestrators) {
  const out = [];
  for (const b of [...(bundles || []), ...(orchestrators || [])]) if (b && !out.includes(b)) out.push(b);
  if (!out.length) throw new Error('no bundles to attach — the fleet list read empty');
  return out;
}
/** Zip layout: bundles at the root, docs pages, guides and their assets beside them (the paths they link), LICENSE and NOTICE. */
export function offlineLayout(bundles, docsTree) {
  const files = bundles.map((b) => ({ from: b, to: b }));
  for (const d of OFFLINE_DOCS) files.push({ from: 'docs/' + d, to: d });
  for (const f of docsTree || []) {
    const rel = f.replace(/^docs\//, '');
    if (OFFLINE_GUIDE_RE.test(f)) files.push({ from: f, to: rel });
    else if (OFFLINE_DOC_ASSETS.some((a) => (a.endsWith('/') ? rel.startsWith(a) : rel === a))) files.push({ from: f, to: rel });
  }
  for (const r of OFFLINE_ROOT_FILES) files.push({ from: r, to: r });
  return files;
}

/* ── the zip's own links ─────────────────────────────────────────────────────────────────────────
   Only MARKUP links are read. A script or style body is left out, because an inline module carries
   `data-inline-src="x.js"` and string literals that look like attributes but load nothing. */
const SKIP_BLOCK_RE = /<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->/gi;
/** Apply `fn` to each markup stretch of `html`, and keep each script, style and comment body verbatim. */
export function mapMarkup(html, fn) {
  let out = '',
    at = 0;
  for (const m of html.matchAll(SKIP_BLOCK_RE)) {
    const open = m[0].match(/^<(script|style)\b[^>]*>/i);
    out += fn(html.slice(at, m.index) + (open ? open[0] : ''));
    out += open ? m[0].slice(open[0].length) : m[0];
    at = m.index + m[0].length;
  }
  return out + fn(html.slice(at));
}
const ATTR_RE = /(?<![\w-])(href|src)\s*=\s*(["'])([^"']*)\2/gi;
/** The zip path a relative reference names from page `pageTo`, or null when it names nothing in a zip (an external URL, a fragment). */
export function zipTarget(pageTo, ref) {
  const u = (ref || '').trim();
  if (!u || /^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(u)) return null;
  let p = u.replace(/[?#].*$/, '');
  if (!p) return null;
  try {
    p = decodeURIComponent(p);
  } catch {
    /* a malformed escape stays as written, so it fails to resolve and reads as dead */
  }
  const parts = (pageTo.includes('/') ? pageTo.slice(0, pageTo.lastIndexOf('/') + 1) : '') + p;
  const out = [];
  for (const seg of parts.split('/')) {
    if (seg === '..') {
      if (!out.length) return '../' + p; // it climbs out of the zip, so no zip entry can answer it
      out.pop();
    } else if (seg !== '.' && seg !== '') out.push(seg);
  }
  return out.join('/');
}
/** Every relative `href`/`src` in `pages` ([{ to, text }]) that names no entry in `have`. */
export function deadLinks(pages, have) {
  const dead = [];
  for (const pg of pages) {
    mapMarkup(pg.text, (chunk) => {
      for (const m of chunk.matchAll(ATTR_RE)) {
        const t = zipTarget(pg.to, m[3]);
        if (t != null && !have.has(t)) dead.push({ page: pg.to, ref: m[3] });
      }
      return chunk;
    });
  }
  return dead;
}
/** Point each `<a href>` to a page the zip lacks at that page on the site. Other references keep their dead target. */
export function siteLinks(pageTo, html, have) {
  return mapMarkup(html, (chunk) =>
    chunk.replace(/<a\b[^>]*>/gi, (tag) =>
      tag.replace(/(?<![\w-])href\s*=\s*(["'])([^"']*)\1/i, (attr, q, ref) => {
        const t = zipTarget(pageTo, ref);
        if (t == null || have.has(t) || t.startsWith('../') || !/\.html$/.test(t)) return attr;
        const frag = (ref.match(/#.*$/) || [''])[0];
        return `href=${q}${OFFLINE_SITE}${encodeURI(t.replace(/\.html$/, ''))}${frag}${q}`;
      })
    )
  );
}
const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hrefOf = (to) => encodeURI(to);
/** The zip's start page. It links only entries of `layout`, so it can carry no dead link of its own. */
export function offlineIndex(version, layout) {
  const tos = layout.map((f) => f.to);
  const apps = tos.filter((t) => /\.html$/.test(t) && !t.includes('/') && !/ Reference\.html$/.test(t) && !OFFLINE_DOCS.includes(t));
  const guides = tos.filter((t) => / Reference\.html$/.test(t));
  const guideOf = (app) => guides.find((g) => g === app.replace(/\.html$/, '') + ' Reference.html');
  const li = (to, label) => `<a href="${hrefOf(to)}">${escHtml(label)}</a>`;
  const rows = apps
    .map((a) => {
      const g = guideOf(a);
      return `      <li>${li(a, a.replace(/\.html$/, ''))}${g ? ` · ${li(g, 'reference guide')}` : ''}</li>`;
    })
    .join('\n');
  const reading = OFFLINE_DOCS.filter((d) => tos.includes(d))
    .map((d) => `      <li>${li(d, d.replace(/\.html$/, ''))}</li>`)
    .join('\n');
  const legal = OFFLINE_ROOT_FILES.filter((r) => tos.includes(r))
    .map((r) => `      <li>${li(r, r)}</li>`)
    .join('\n');
  const css = tos.includes('licensing/dex-license.css') ? '\n<link rel="stylesheet" href="licensing/dex-license.css">' : '';
  return `<!DOCTYPE html>
<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- Copyright 2026 Michal Planicka. Tepna offline start page, written by tools/release-land.mjs. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tepna v${escHtml(version)} — offline</title>${css}
<style>
  body { font: 15px/1.55 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; max-width: 760px; margin: 32px auto; padding: 0 18px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 26px 0 6px; text-transform: uppercase; letter-spacing: .06em; }
  ul { margin: 0; padding-left: 20px; }
  li { margin: 3px 0; }
</style>
</head>
<body>
<h1>Tepna v${escHtml(version)}</h1>
<p>Open an app below in your browser. Each app runs from this folder, with no network.</p>
<h2>Apps</h2>
<ul>
${rows}
</ul>
<h2>Read first</h2>
<ul>
${reading}
</ul>
<h2>Licence</h2>
<ul>
${legal}
</ul>
<div class="dxl-notice">
  <div class="dxl-k">Intended use &amp; safety</div>
  <p><b>Tepna</b> computes biometric patterns from your wearable and sensor data to support personal self-quantification. It is <b>not a medical device</b>, does not <b>diagnose, treat, cure, screen for, or prevent</b> any disease or condition, and is <b>not a substitute for professional clinical evaluation</b>. Always consult a qualified healthcare provider about your health. For research and personal use only. 100% local — no data leaves your device.</p>
</div>
</body>
</html>
`;
}
/** The zip's files as bytes: the layout read through `read(from)`, each docs page with its site links, and the start page. */
export function offlineFiles(version, layout, read) {
  const have = new Set(layout.map((f) => f.to).concat(['index.html']));
  const out = layout.map((f) => {
    const bytes = read(f.from);
    if (f.from.startsWith('docs/') && /\.html$/.test(f.to)) return { to: f.to, bytes: Buffer.from(siteLinks(f.to, bytes.toString('utf8'), have), 'utf8') };
    return { to: f.to, bytes };
  });
  out.push({ to: 'index.html', bytes: Buffer.from(offlineIndex(version, layout), 'utf8') });
  return out;
}
/** The dead links of a file set from `offlineFiles`, over every HTML page in it. */
export function offlineDeadLinks(files) {
  const have = new Set(files.map((f) => f.to));
  return deadLinks(
    files.filter((f) => /\.html$/.test(f.to)).map((f) => ({ to: f.to, text: f.bytes.toString('utf8') })),
    have
  );
}
/** Asset names still to upload. A name already on the Release is kept, so a resume never re-uploads. */
export function missingAssets(wanted, have) {
  const h = new Set(have || []);
  return wanted.filter((n) => !h.has(n));
}

/* ── THE UNTIMED SHARE IS PAID HERE, ONCE PER RELEASE ─────────────────────────────────────────────
   `verify:shard-timings` caps the groups that carry no committed time at 5 % of the suite. Its header
   says that a new group must not red the pull request that adds it, and nothing in the repo priced the
   backlog. So the set climbed to the cap and the next bird paid: #4920 at 48 of 949, and #5782 at 56
   of 1106 on 2026-11-25, eight days after the last refresh. A refresh inside a code pull request also
   rewrites the whole table, so it conflicts with every other refresh (board #6993).

   The table is a HINT to the shard planner, so this step NEVER blocks a release. It keeps the committed
   bytes when the suite did not pass (the `gate` step judges the suite, on its own run), when the
   generator refuses, and when the planner's own proof refuses the new table. A run on a loaded box
   can give one group an outlier time, and that proof is what reads it.
   Every effect is injected, so the selftest drives each branch with no suite run. */
export function refreshTimings({ suite, gen, prove, read, write }) {
  const before = read();
  const kept = (why) => {
    if (read() !== before) write(before);
    return { refreshed: false, why };
  };
  const s = suite();
  if (s.code !== 0) return kept(s.signal ? `the suite was killed by ${s.signal}` : `the suite exited ${s.code}`);
  const g = gen(s.out);
  if (g.code !== 0) return kept(`the generator exited ${g.code}`);
  const p = prove();
  if (p.code !== 0) return kept(`the shard planner's proof exited ${p.code} over the new table`);
  return { refreshed: read() !== before, why: read() === before ? 'the table did not move' : null };
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  return { code: r.status === null ? 1 : r.status, signal: r.signal || null, out: r.stdout || '', err: r.stderr || '' };
}
function must(cmd, args, opts = {}) {
  const r = sh(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(' ')} → exit ${r.code}\n${r.err.slice(-2000)}${r.out.slice(-2000)}`);
  return r.out;
}

/* `must()` that retries ONLY a pre-stated transient failure, with a bounded backoff. `run` and
   `wait` are injected, so the selftest drives every branch of this loop with no process and no
   clock. A caller that wants the old behaviour keeps calling `must`. */
export function mustRetrying(cmd, args, opts = {}, cfg = {}) {
  const tries = cfg.tries || 4;
  const run = cfg.run || sh;
  const wait = cfg.wait || ((ms) => spawnSync('sleep', [String(Math.max(1, Math.ceil(ms / 1000)))]));
  const onRetry = cfg.onRetry || (() => {});
  let last = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const r = run(cmd, args, opts);
    if (r.code === 0) return r.out;
    const text = `${r.err || ''}${r.out || ''}`;
    last = new Error(`${cmd} ${args.join(' ')} → exit ${r.code}\n${(r.err || '').slice(-2000)}${(r.out || '').slice(-2000)}`);
    if (attempt === tries || !isTransientApiError(text)) throw last;
    const ms = backoffMs(attempt, cfg.baseMs, cfg.capMs);
    onRetry(attempt, ms, (text.trim().split('\n').pop() || '').slice(0, 200));
    wait(ms);
  }
  throw last;
}
/* One line per retry, into the release log a human reads on `--status`. A retry that nothing
   records is indistinguishable from a step that was simply slow. */
function retryLog(st, what) {
  return { onRetry: (attempt, ms, line) => log(st, `${what}: attempt ${attempt} hit a transient error — retrying in ${ms} ms · ${line}`) };
}
function nowIso() {
  return new Date().toISOString();
}

function loadState(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}
function saveState(st) {
  mkdirSync(STATE_DIR, { recursive: true });
  st.updated = nowIso();
  writeFileSync(st.file, JSON.stringify(st, null, 2) + '\n');
  writeFileSync(LATEST, JSON.stringify({ file: st.file }) + '\n');
}

function log(st, line) {
  const s = `[${nowIso().slice(11, 19)}] ${line}`;
  console.log(s);
  st.log.push(s);
  if (st.log.length > 400) st.log.splice(0, st.log.length - 400);
}

/* ── steps ────────────────────────────────────────────────────────────────────────────────────── */

/* Reads the fleet list from this checkout's builders (the list `build.mjs` and the provenance gate
   own) and the bytes from `sha`. A bundle absent at `sha` refuses rather than shipping a partial set. */
/** The fleet's bundles: the manifest list, then the orchestrators that tools/build.mjs declares. */
function fleetBundles() {
  const MG = createRequire(import.meta.url)(join(ROOT, 'manifest-gate.js'));
  const orchSrc = readFileSync(join(ROOT, 'tools/build.mjs'), 'utf8').match(/const\s+ORCHESTRATORS\s*=\s*\[([\s\S]*?)\]/);
  const orch = orchSrc ? (orchSrc[1].match(/['"]([^'"]+\.html)['"]/g) || []).map((q) => q.slice(1, -1)) : null;
  if (!orch || !orch.length) throw new Error('could not read ORCHESTRATORS from tools/build.mjs');
  return bundleAssets(MG.MANIFEST_BUNDLES, orch);
}
function attachAssets(st, tag, sha, version) {
  const bundles = fleetBundles();
  const zipName = offlineZipName(version);
  const wanted = bundles.map(assetName).concat([zipName]);
  const view = JSON.parse(must('gh', ['release', 'view', tag, '--json', 'assets'], { cwd: ROOT }));
  const missing = missingAssets(
    wanted,
    (view.assets || []).map((a) => a.name)
  );
  if (!missing.length) {
    log(st, `assets: all ${wanted.length} already on ${tag}`);
    return;
  }
  const dir = join(STATE_DIR, `assets-${tag}`);
  const zipDir = join(dir, 'offline');
  mkdirSync(zipDir, { recursive: true });
  const blob = (path) => {
    const r = spawnSync('git', ['show', `${sha}:${path}`], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`${path} is absent at ${sha.slice(0, 8)} — refusing a partial asset set`);
    return r.stdout;
  };
  const upload = [];
  for (const b of bundles) {
    const out = join(dir, assetName(b));
    writeFileSync(out, blob(b));
    if (missing.includes(assetName(b))) upload.push(out);
  }
  if (missing.includes(zipName)) {
    const tree = must('git', ['ls-tree', '-r', '--name-only', sha, '--', 'docs'], { cwd: ROOT }).split('\n').filter(Boolean);
    const files = offlineFiles(version, offlineLayout(bundles, tree), blob);
    const dead = offlineDeadLinks(files);
    if (dead.length) throw new Error(`the offline zip would ship ${dead.length} dead link(s), first ${dead[0].page} → ${dead[0].ref} — refusing it`);
    for (const f of files) {
      const out = join(zipDir, f.to);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, f.bytes);
    }
    const zipPath = join(dir, zipName);
    rmSync(zipPath, { force: true });
    must('zip', ['-q', '-r', '-X', zipPath, '.'], { cwd: zipDir });
    upload.push(zipPath);
  }
  must('gh', ['release', 'upload', tag, ...upload], { cwd: ROOT });
  log(st, `assets: uploaded ${upload.length} to ${tag} (${missing.join(', ')})`);
}

/* ── main moved below a stamped run ───────────────────────────────────────────────────────────────
   The stamp reads main ONCE: the bundles, the ledgers and the changelog of a release hold the bytes of
   the base commit. The second run of v5.0.0 failed after main moved below it (board #26623 §2.2), and
   the tool said nothing before the queue did. So the tool reads main again before the gate, before the
   commit and at each resume after the stamp, and it stops when the stamp is stale (Tern, #26628 §2):

     shared      a path that main changed and that the release tree changed also;
     input       a path that main changed and that a build reads: a file that a bundle inlines, a
                 `*.src.html`, a root runtime file, a codegen manifest, or a builder tool with its imports.

   A changeset that main ADDED stops nothing. It goes into the next release, and the log prints its name.
   A path outside the three sets (a capture-host file, a brief) stops nothing. */

/* The tools that write a release tree. The import closure of these is a build input also. */
export const BUILD_TOOL_ENTRIES = ['tools/build.mjs', 'tools/build-docs.mjs', 'tools/build-analysis.mjs', 'tools/release.mjs'];

/* The files that `release.mjs` and the `timings` step write by name. The builders' outputs come from
   `rebase-safe.mjs` (`generatedSet`), so this list holds only what no builder owns. */
export const RELEASE_WRITES = [
  'suite.manifest.json',
  'CITATION.cff',
  'RELEASE-MANIFEST.json',
  'CHANGELOG.md',
  'README.md',
  'tests/group-timings.json',
  /* `build-docs.mjs` puts the version into these two, and its `--list-owned` names neither: the front
     page is a hand-written file, and the served Science page is a copy that it does not sync. Without
     them `--restamp` refused each real release tree as `foreign-file`. */
  'index.html',
  'docs/Science.html'
];

const isChangeset = (p) => /^changes\/[^/]+\.md$/.test(p);

/* `git grep -o 'data-inline-src="…"'` text → the repo files that some bundle inlines. A value that names no
   file (`inline:style:0`, `__file-local-workers`, a template token) is not a path, so it leaves. */
export function inlinedSources(grepText) {
  const out = new Set();
  for (const m of String(grepText || '').matchAll(/data-inline-src="([^"]+)"/g)) {
    const v = m[1].replace(/^\.\//, '');
    if (!v || /^inline:|^__|[\${}\s]/.test(v) || v.startsWith('/') || v.split('/').includes('..')) continue;
    out.add(v);
  }
  return [...out].sort();
}

/* The files that the entries load by a relative specifier, followed to the end. `read(path)` gives
   the text or null, so the selftest drives it with no disk. A file that is absent stays in the set:
   main may be the side that added it. */
/* `release.mjs` imports one text helper from this file. This file builds nothing, so the closure
   does not enter it: a change to the landing tool is not a change to a bundle. */
export const BUILD_TOOL_SKIP = ['tools/release-land.mjs'];

export function importClosure(entries, read, skip = BUILD_TOOL_SKIP) {
  const seen = new Set();
  const todo = [...entries];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || skip.includes(f)) continue;
    seen.add(f);
    const text = read(f);
    if (text == null) continue;
    const dir = f.includes('/') ? f.split('/').slice(0, -1) : [];
    for (const m of String(text).matchAll(
      /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*(?:join\s*\(\s*(?:ROOT|__dirname)\s*,\s*)?)['"]((?:\.{1,2}\/)?[\w./-]+\.(?:mjs|cjs|js|json))['"]/g
    )) {
      const spec = m[1];
      /* `require(join(ROOT, 'manifest-gate.js'))` names a root file; a bare name elsewhere is a package. */
      const rooted = /join\s*\(\s*ROOT/.test(m[0]);
      /* `require(join(__dirname, 'build-core.js'))` names a file beside the tool. */
      const beside = /join\s*\(\s*__dirname/.test(m[0]);
      if (!rooted && !beside && !spec.startsWith('.')) continue;
      const parts = rooted ? [] : [...dir];
      for (const seg of spec.split('/')) {
        if (seg === '.' || seg === '') continue;
        if (seg === '..') parts.pop();
        else parts.push(seg);
      }
      todo.push(parts.join('/'));
    }
  }
  return [...seen].sort();
}

/* `git diff --name-status --no-renames` text → [{ status, path }]. */
export function parseNameStatus(text) {
  return String(text || '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf('\t');
      return { status: l.slice(0, i).trim(), path: l.slice(i + 1).replace(/^"(.*)"$/, '$1') };
    });
}

/* RL-3 (Tern, #26777): what `build-docs.mjs` reads and no other rule names. `git ls-files` text and
   the text of `suite.manifest.json` → the paths that have a twin below `docs/` (the builder copies
   them; it copies no Markdown), and each `authoritativeContext` path (it goes into `llms-full.txt`). */
export function docInputs(lsFilesText, manifestText) {
  const files = new Set(
    String(lsFilesText || '')
      .split('\n')
      .filter(Boolean)
  );
  const out = new Set();
  for (const f of files) {
    const twin = f.startsWith('docs/') ? f.slice(5) : '';
    if (twin && files.has(twin) && !/\.md$/i.test(twin)) out.add(twin);
  }
  let ctx = [];
  try {
    ctx = JSON.parse(manifestText).authoritativeContext || [];
  } catch {
    /* An unreadable manifest names no path here. The manifest is a root file, so main's change to it stops the run by itself. */
  }
  for (const d of Array.isArray(ctx) ? ctx : []) if (d && typeof d.repoPath === 'string' && d.repoPath) out.add(d.repoPath);
  return [...out].sort();
}

export function isBuildInput(path, inlined, tools, docs = []) {
  if (inlined.includes(path) || tools.includes(path) || docs.includes(path)) return true;
  if (/\.src\.html$/.test(path) || /^codegen\//.test(path)) return true;
  return !path.includes('/') && /\.(js|mjs|cjs|css|json|html)$/.test(path);
}

/* THE DECISION, pure. `changed` is what main changed since the base, `release` is what the release
   tree changed since the base. */
export function mainMoved({ changed, release, inlined, tools, docs }) {
  const rel = new Set(release || []);
  const out = { shared: [], inputs: [], changesets: [], other: 0, stop: false };
  for (const c of changed || []) {
    if (rel.has(c.path)) out.shared.push(c.path);
    else if (c.status === 'A' && isChangeset(c.path)) out.changesets.push(c.path);
    else if (isBuildInput(c.path, inlined || [], tools || [], docs || [])) out.inputs.push(c.path);
    else out.other++;
  }
  out.stop = out.shared.length + out.inputs.length > 0;
  return out;
}

export function mainMovedText(m, base, head) {
  const part = (name, ls) =>
    ls.length
      ? '\n  ' +
        name +
        ' (' +
        ls.length +
        '):\n' +
        ls
          .slice(0, 40)
          .map((p) => '    ' + p)
          .join('\n') +
        (ls.length > 40 ? '\n    … ' + (ls.length - 40) + ' more' : '')
      : '';
  return (
    'main-moved: origin/main went ' +
    String(base).slice(0, 10) +
    ' → ' +
    String(head).slice(0, 10) +
    ' below this stamped run, and the stamp is stale.' +
    part('shared with the release tree', m.shared) +
    part('build inputs', m.inputs) +
    '\n  next: close the release PR if one is open, then: node tools/release-land.mjs --restamp'
  );
}

/* WHY `--restamp` MAY NOT RUN, pure. The first reason that holds is the answer; null lets it run.
   An answer that could not be read (`pr` or `tag` null) refuses: absent is not "none". */
export function restampRefusal(f) {
  const no = (reason, why) => ({ reason, why });
  if (!f || !f.state) return no('no-run', 'no release-land run with a worktree is recorded on this machine');
  if (f.live) return no('run-live', 'the run of v' + f.to + ' is alive (process ' + f.pid + '); stop it first');
  if (f.merged) return no('merged', 'the release PR of this run is merged; continue with --resume');
  if (f.pr == null) return no('pr-unreadable', 'the PR state of ' + f.branch + ' could not be read');
  if (f.pr === 'OPEN') return no('pr-open', f.branch + ' has an open PR; close it first (this tool uses no force push)');
  if (f.pr === 'MERGED') return no('pr-merged', f.branch + ' has a merged PR; continue with --resume');
  if (f.tag == null) return no('tag-unreadable', 'the tag v' + f.to + ' could not be read on origin');
  if (f.tag) return no('tag-exists', 'the tag v' + f.to + ' exists; this version is released');
  /* RL-4: before the worktree test. The branch can hold a commit when its worktree is gone, and the
     restamp removes the branch. */
  if (f.foreign.length) {
    const heads = f.foreign.slice(0, 4).map((c) => c.slice(0, 10));
    return no('foreign-commit', 'the branch holds ' + f.foreign.length + ' commit(s) that this run did not make: ' + heads.join(' '));
  }
  if (!f.worktree) return null;
  if (!f.branchOk) return no('not-my-worktree', f.path + ' is not on ' + f.branch);
  if (f.untracked.length) return no('untracked', 'the worktree holds ' + f.untracked.length + ' untracked path(s): ' + f.untracked.slice(0, 8).join(' '));
  if (f.strange.length) return no('foreign-file', 'the worktree changed ' + f.strange.length + ' path(s) that a release cannot produce: ' + f.strange.slice(0, 8).join(' '));
  return null;
}

/* Can the release write this path? A deleted changeset, a named write, or a builder's output. `gen`
   null (the builder list is unreadable) answers false for a builder's output: fail closed. */
export function releaseProduces(path, gen) {
  return isChangeset(path) || RELEASE_WRITES.includes(path) || classifyPath(path, gen) === 'generated';
}

/* A refusal that carries its reason beside its text, so the state and a caller read a name. */
function refusal(reason, text) {
  const e = new Error(text);
  e.reason = reason;
  return e;
}

const RUN = {
  plan(st) {
    const r = sh('node', ['tools/release.mjs', '--dry-run', '--skip-gates'], { cwd: ROOT });
    const plan = parsePlan(r.out);
    if (!plan) throw new Error('release.mjs --dry-run did not report a version:\n' + (r.err || r.out).slice(-1500));
    if (st.to && st.to !== plan.to) throw new Error(`this run is v${st.to}, and the changesets on main now make v${plan.to} — retire ${st.worktree} and start a new run`);
    Object.assign(st, plan);
    st.branch = st.branch || `claude/release-${plan.to}-${st.suffix}`;
    st.worktree = st.worktree || resolve(ROOT, '..', `wt-release-${plan.to}`);
    st.file = join(STATE_DIR, `v${plan.to}.json`);
    log(st, `plan: ${plan.from} → ${plan.to} (${plan.level}, ${plan.n} changesets) branch=${st.branch} wt=${st.worktree}`);
  },
  worktree(st) {
    must('git', ['fetch', '-q', 'origin', 'main'], { cwd: ROOT });
    if (!existsSync(st.worktree)) {
      must('git', ['worktree', 'add', st.worktree, '-b', st.branch, 'origin/main'], { cwd: ROOT });
    } else {
      const b = must('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: st.worktree }).trim();
      if (b !== st.branch) throw new Error(`${st.worktree} exists on branch ${b}, not ${st.branch} — not mine, refusing`);
      /* A resume before the stamp: take main's later commits. A tree that holds an edit, or a branch that
         holds a commit, may be the operator's fix, so it stays as it is and the log says so. */
      const dirty = must('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: st.worktree }).split('\n').filter(Boolean).length;
      const ff = dirty ? null : sh('git', ['merge', '--ff-only', '-q', 'origin/main'], { cwd: st.worktree });
      log(st, dirty ? `base not advanced: ${dirty} modified path(s) in ${st.worktree}` : ff.code === 0 ? 'base advanced to origin/main' : `base not advanced: ${ff.err.trim().split('\n')[0]}`);
    }
    const nm = join(st.worktree, 'node_modules');
    if (!existsSync(nm) && existsSync(join(ROOT, 'node_modules'))) symlinkSync(join(ROOT, 'node_modules'), nm);
    /* The commit that the stamp will read. `guardMain` measures main against it; a tree that was not
       advanced keeps the base that it has. */
    st.base = must('git', ['merge-base', 'HEAD', 'origin/main'], { cwd: st.worktree }).trim();
    log(st, `worktree ready: ${st.worktree} [${st.branch}] base ${st.base.slice(0, 10)}`);
  },
  stamp(st) {
    must('node', ['tools/build.mjs', '--all'], { cwd: st.worktree });
    const logFile = join(STATE_DIR, `v${st.to}-stamp.log`);
    const r = sh('node', ['tools/release.mjs'], { cwd: st.worktree });
    writeFileSync(logFile, r.out + r.err);
    st.stampOut = r.out.slice(-6000);
    if (r.code !== 0) throw new Error(failureText('release.mjs', r, logFile));
    const v = JSON.parse(readFileSync(join(st.worktree, 'suite.manifest.json'), 'utf8')).version;
    if (v !== st.to) throw new Error(`stamped ${v}, planned ${st.to}`);
    /* README rows release.mjs could NOT check are a human's to read — echoed, never blocking. */
    const prose = r.out.split('\n').filter((l) => /README|prose|cannot|can't/i.test(l));
    for (const l of prose.slice(0, 12)) log(st, `  readme: ${l.trim()}`);
    /* MTX-2b · the fold's own record, read in the tree that cut it. The deletions are unstaged here,
       so a bare `git diff` reads them against this worktree's HEAD, which is `origin/main`. */
    const planned = Array.isArray(st.names) ? st.names.slice().sort() : [];
    const folded = foldedNames(must('git', ['diff', '--name-only', '--diff-filter=D', '--', 'changes/'], { cwd: st.worktree }));
    if (!folded.length) throw new Error(`release.mjs stamped v${v} and pruned no changeset in ${st.worktree} — the fold left no record, so the PR body can name no set`);
    const drift = nameDrift(planned, folded);
    st.names = folded;
    st.n = folded.length;
    if (drift.plannedOnly.length || drift.foldedOnly.length) {
      log(st, `changesets: the plan read ${planned.length} in the primary checkout, the fold consumed ${folded.length} here — the PR body names the fold`);
      if (drift.plannedOnly.length) log(st, `  planned, not folded: ${drift.plannedOnly.join(', ')}`);
      if (drift.foldedOnly.length) log(st, `  folded, not planned: ${drift.foldedOnly.join(', ')}`);
    } else {
      log(st, `changesets: ${folded.length} folded, and the plan named the same set`);
    }
    log(st, `stamped v${v}`);
  },
  build(st) {
    must('node', ['tools/build.mjs', '--all'], { cwd: st.worktree });
    log(st, 'build.mjs --all done');
  },
  docs(st) {
    must('node', ['tools/build-docs.mjs'], { cwd: st.worktree });
    log(st, 'build-docs.mjs done');
  },
  timings(st) {
    /* A state file older than this step can hold a finished commit. A refresh then leaves a dirty tree
       that nothing stages, and `cleanup` refuses it. */
    if (st.done.includes('commit')) return log(st, 'group timings kept: the release is already committed');
    const file = join(st.worktree, 'tests', 'group-timings.json');
    const at = { cwd: st.worktree };
    const r = refreshTimings({
      suite: () => sh('node', ['tests/run-tests.mjs', '--json'], at),
      gen: (json) => sh('node', ['tests/gen-group-timings.mjs'], { ...at, input: json }),
      prove: () => sh('node', ['tests/verify-shard-union.mjs'], at),
      read: () => readFileSync(file, 'utf8'),
      write: (b) => writeFileSync(file, b)
    });
    log(st, r.refreshed ? 'group timings refreshed' : `group timings kept: ${r.why}`);
  },
  gate(st) {
    guardMain(st);
    const logFile = join(STATE_DIR, `v${st.to}-check.log`);
    const r = sh('node', ['tools/run-check.mjs'], { cwd: st.worktree });
    writeFileSync(logFile, r.out + r.err);
    if (r.code !== 0) throw new Error(`npm run check FAILED (exit ${r.code}) — log: ${logFile}\n${(r.out + r.err).slice(-2500)}`);
    log(st, `npm run check green — log: ${logFile}`);
  },
  scan(st) {
    const section = changelogSection(readFileSync(join(st.worktree, 'CHANGELOG.md'), 'utf8'), st.to);
    if (!section) throw new Error(`CHANGELOG.md carries no [${st.to}] section`);
    const hits = leakScan(section, denylist());
    if (hits.length) throw new Error('leak scan REFUSED the changelog section:\n' + hits.map((h) => `  L${h.line} ${h.rule}: ${h.text}`).join('\n'));
    st.notesFile = join(STATE_DIR, `v${st.to}-notes.md`);
    writeFileSync(st.notesFile, section + '\n');
    log(st, `changelog section clean (${section.split('\n').length} lines) → ${st.notesFile}`);
  },
  commit(st) {
    guardMain(st);
    const cls = classifyStatus(must('git', ['status', '--porcelain'], { cwd: st.worktree }));
    if (cls.untracked.length || cls.other.length) {
      throw new Error(
        `refusing to stage — a release produces no untracked/renamed paths:\n${cls.untracked
          .map((p) => '  ?? ' + p)
          .concat(cls.other.map((l) => '  ' + l))
          .join('\n')}`
      );
    }
    if (!cls.add.length) throw new Error('nothing modified — the stamp did not land?');
    for (let i = 0; i < cls.add.length; i += 200) must('git', ['add', '--'].concat(cls.add.slice(i, i + 200)), { cwd: st.worktree });
    for (let i = 0; i < cls.del.length; i += 200) must('git', ['rm', '-q', '--cached', '--'].concat(cls.del.slice(i, i + 200)), { cwd: st.worktree });
    must('git', ['commit', '-q', '-m', commitMessage(st.to, st.session)], { cwd: st.worktree });
    st.commit = must('git', ['rev-parse', 'HEAD'], { cwd: st.worktree }).trim();
    log(st, `committed ${st.commit.slice(0, 8)}: +${cls.add.length} modified, −${cls.del.length} changesets`);
  },
  push(st) {
    mustRetrying('git', ['push', '-q', '-u', 'origin', st.branch], { cwd: st.worktree }, retryLog(st, 'git push'));
    log(st, `pushed ${st.branch}`);
  },
  /* Both calls here retry a transient server error, because this step is the one that wedged the
     cadence on 2026-11-12 and because its idempotence already holds: the lookup is a read, and
     GitHub itself refuses a second open PR for one head. So a create that the server performed and
     then failed to report cannot double — the retry is refused with a message this file does not
     call transient, and the catch below adopts the PR that exists. */
  pr(st) {
    const find = () =>
      JSON.parse(mustRetrying('gh', ['pr', 'list', '--head', st.branch, '--state', 'all', '--json', 'number,state', '--limit', '1'], { cwd: st.worktree }, retryLog(st, 'gh pr list')));
    const adopt = (rows) => {
      if (!rows.length) return false;
      st.pr = rows[0].number;
      log(st, `PR #${st.pr} already exists (${rows[0].state})`);
      return true;
    };
    if (adopt(find())) return;
    let url;
    try {
      url = mustRetrying(
        'gh',
        ['pr', 'create', '--title', `release: v${st.to}`, '--body', prBody(st.to, st.level, st.n, st.session, st.names)],
        { cwd: st.worktree },
        retryLog(st, 'gh pr create')
      ).trim();
    } catch (e) {
      if (adopt(find())) return;
      throw e;
    }
    st.pr = +(/\/pull\/(\d+)/.exec(url) || [])[1];
    if (!st.pr) throw new Error('gh pr create returned no PR number: ' + url);
    log(st, `opened PR #${st.pr}`);
  },
  merge(st) {
    const t0 = Date.now();
    let landed = false;
    let clock = { idleSince: t0, heldSince: null };
    for (;;) {
      let view = null;
      try {
        view = JSON.parse(must('gh', ['pr', 'view', String(st.pr), '--json', 'state,mergeCommit,mergeStateStatus,statusCheckRollup'], { cwd: st.worktree }));
      } catch {
        view = null;
      }
      const now = Date.now();
      const el = (now - t0) / 60000;
      clock = queueClock(clock, view, now);
      const held = clock.heldSince == null ? 0 : (now - clock.heldSince) / 60000;
      const v = mergeVerdict(view, (now - clock.idleSince) / 60000, landed ? Infinity : st.graceMin, held);
      if (v.action === 'done') {
        st.mergeSha = v.sha;
        if (!st.mergeSha) throw new Error('merged but no merge commit reported');
        log(st, `PR #${st.pr} MERGED as ${st.mergeSha.slice(0, 8)}`);
        return;
      }
      if (v.action === 'fail') throw new Error(`PR #${st.pr}: ${v.why}`);
      if (v.action === 'land') {
        log(st, v.why);
        landed = true;
        const left = Math.max(5, Math.round(st.timeoutMin - el));
        const r = sh('node', ['tools/land-pr.mjs', String(st.pr), '--timeout-min', String(left)], { cwd: st.worktree });
        log(st, `land-pr exit ${r.code}: ${(r.out + r.err).trim().split('\n').slice(-2).join(' | ').slice(0, 200)}`);
        continue;
      }
      if (el >= st.timeoutMin) throw new Error(`PR #${st.pr} not merged after ${st.timeoutMin} min (${v.why})`);
      log(st, `waiting: ${v.why}`);
      saveState(st);
      spawnSync('sleep', [String(st.pollSec)]);
    }
  },
  tag(st) {
    const tag = 'v' + st.to;
    must('git', ['fetch', '-q', 'origin', 'main', '--tags'], { cwd: ROOT });
    const have = sh('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`], { cwd: ROOT });
    if (have.code === 0) {
      if (have.out.trim() !== st.mergeSha) throw new Error(`tag ${tag} already exists at ${have.out.trim().slice(0, 8)}, not the merge sha ${st.mergeSha.slice(0, 8)} — not moving a tag`);
      log(st, `tag ${tag} already at merge sha`);
    } else {
      const key = sh('git', ['config', '--get', 'user.signingkey'], { cwd: ROOT }).out.trim();
      must('git', tagArgs(st.to, key).concat([st.mergeSha]), { cwd: ROOT });
      log(st, `tagged ${tag} (${key ? 'signed' : 'annotated, unsigned — no user.signingkey'}) at ${st.mergeSha.slice(0, 8)}`);
    }
    must('git', ['push', '-q', 'origin', tag], { cwd: ROOT });
    st.tag = tag;
    log(st, `pushed ${tag}`);
  },
  release(st) {
    const tag = 'v' + st.to;
    const exists = sh('gh', ['release', 'view', tag, '--json', 'url'], { cwd: ROOT });
    if (exists.code === 0) {
      st.release = JSON.parse(exists.out).url;
      log(st, `Release already exists: ${st.release}`);
      attachAssets(st, tag, st.mergeSha, st.to);
      return;
    }
    /* Re-scan from the MERGED changelog, not the worktree copy — what main carries is what ships. */
    const section = changelogSection(must('git', ['show', `${st.mergeSha}:CHANGELOG.md`], { cwd: ROOT }), st.to);
    if (!section) throw new Error(`merged CHANGELOG.md carries no [${st.to}] section`);
    const hits = leakScan(section, denylist());
    if (hits.length) throw new Error('leak scan REFUSED the merged section:\n' + hits.map((h) => `  L${h.line} ${h.rule}: ${h.text}`).join('\n'));
    writeFileSync(st.notesFile, section + '\n');
    const url = must('gh', ['release', 'create', tag, '--title', `Tepna ${tag}`, '--notes-file', st.notesFile, '--verify-tag'], { cwd: ROOT }).trim();
    st.release = url;
    log(st, `GitHub Release created: ${url}`);
    attachAssets(st, tag, st.mergeSha, st.to);
  },
  cleanup(st) {
    /* MTX-2b · `wt-done` refusing is deliberate (the header: "refuses if in use — reported, not
       forced"). What was absent is the OUTCOME: the exit code reached the log line's text or nothing,
       an empty output left the line as `wt-done: `, and `--status` then showed the step done with
       `failed` null. The state now carries the code, so a worktree this run did not remove is
       readable without the log. */
    const r = sh('node', ['tools/wt-done.mjs', st.worktree], { cwd: ROOT });
    const last = (r.out + r.err).trim().split('\n').pop();
    st.worktreeRemoved = r.code === 0;
    log(st, r.code === 0 ? `wt-done: ${last || '(no output)'}` : `wt-done REFUSED (exit ${r.code}), ${st.worktree} stays: ${last || '(no output)'}`);
    /* MTX-2b · the ff below reads `origin/main`, and nothing in this step refreshed it. A stale
       remote-tracking ref made the merge a no-op that returned 0, and the log then read
       "fast-forwarded". The fetch is what makes the next line true. */
    const fe = sh('git', ['fetch', '-q', 'origin', 'main'], { cwd: ROOT });
    if (fe.code !== 0) log(st, `origin/main NOT refreshed (fetch exit ${fe.code}): ${fe.err.trim().slice(0, 120)}`);
    /* ff the primary checkout only when it is on main with no tracked modifications. Untracked files
       are someone's and are left alone; git refuses on its own if a merge would collide with one. */
    const onMain = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT }).out.trim() === 'main';
    const tracked = classifyStatus(sh('git', ['status', '--porcelain'], { cwd: ROOT }).out);
    if (onMain && !tracked.add.length && !tracked.del.length && !tracked.other.length) {
      const ff = sh('git', ['merge', '-q', '--ff-only', 'origin/main'], { cwd: ROOT });
      log(
        st,
        ff.code !== 0
          ? `primary checkout NOT synced: ${ff.err.trim().slice(0, 120)}`
          : fe.code === 0
            ? 'primary checkout fast-forwarded to origin/main'
            : 'primary checkout merged a remote-tracking ref this step could not refresh'
      );
    } else {
      log(st, 'primary checkout left alone (not on main, or carries tracked changes)');
    }
  }
};

function denylist() {
  const f = process.env.TEPNA_RELEASE_DENYLIST;
  return f && existsSync(f) ? parseDenylist(readFileSync(f, 'utf8')) : [];
}

/* ── driver ───────────────────────────────────────────────────────────────────────────────────── */

/* ── the guard and the restamp (impure halves) ────────────────────────────────────────────────── */

/* The base of the run. An old state holds none, so the branch answers; the read needs no worktree. */
function baseOf(st) {
  return st.base || must('git', ['merge-base', 'refs/heads/' + st.branch, 'origin/main'], { cwd: ROOT }).trim();
}

/* Does this process number name a live release-land run? A number that the kernel gave to another
   program is not one. Where /proc gives no answer, a live number counts as the run. */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if (!e || e.code !== 'EPERM') return false;
  }
  try {
    return readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('release-land');
  } catch {
    return true;
  }
}
const liveRun = (st) => runLive(st, { host: hostname(), self: process.pid, alive: pidAlive });

/* Read main again and stop when the stamp is stale. `mainMoved` decides; this half only reads. */
function guardMain(st) {
  must('git', ['fetch', '-q', 'origin', 'main'], { cwd: ROOT });
  const base = baseOf(st);
  const head = must('git', ['rev-parse', 'origin/main'], { cwd: ROOT }).trim();
  if (head === base) return log(st, 'main did not move since the base ' + base.slice(0, 10));
  const changed = parseNameStatus(must('git', ['diff', '--name-status', '--no-renames', base, head], { cwd: ROOT }));
  const release = must('git', ['diff', '--name-only', '--no-renames', base], { cwd: st.worktree }).split('\n').filter(Boolean);
  /* exit 1 = no bundle carries the attribute; the list is then empty, and the other sets still hold. */
  const inlined = inlinedSources(sh('git', ['grep', '-h', '-o', '-E', 'data-inline-src="[^"]+"', '--', '*.html'], { cwd: st.worktree }).out);
  const tools = importClosure(BUILD_TOOL_ENTRIES, (f) => (existsSync(join(st.worktree, f)) ? readFileSync(join(st.worktree, f), 'utf8') : null));
  const manifest = join(st.worktree, 'suite.manifest.json');
  const docs = docInputs(must('git', ['ls-files'], { cwd: st.worktree }), existsSync(manifest) ? readFileSync(manifest, 'utf8') : '');
  const m = mainMoved({ changed, release, inlined, tools, docs });
  if (m.changesets.length) log(st, 'main added ' + m.changesets.length + ' changeset(s); they go into the next release: ' + m.changesets.join(' '));
  if (m.stop) throw refusal('main-moved', mainMovedText(m, base, head));
  log(st, 'main moved ' + base.slice(0, 10) + ' → ' + head.slice(0, 10) + ' (' + changed.length + ' path(s)); none is shared and none is a build input');
}

/* The state of the PRs that have this head: OPEN before MERGED before CLOSED, NONE for no PR, null
   when the read failed. */
function prStateOf(branch) {
  const r = sh('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state'], { cwd: ROOT });
  if (r.code !== 0) return null;
  let rows;
  try {
    rows = JSON.parse(r.out);
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  const has = (s) => rows.some((x) => x && x.state === s);
  return has('OPEN') ? 'OPEN' : has('MERGED') ? 'MERGED' : rows.length ? 'CLOSED' : 'NONE';
}

function restampFacts(st) {
  if (!st || !st.worktree || !st.branch || !st.to) return { state: false };
  const f = { state: true, to: st.to, branch: st.branch, path: st.worktree, merged: (st.done || []).includes('merge'), untracked: [], foreign: [], strange: [] };
  f.pr = prStateOf(st.branch);
  const remote = sh('git', ['ls-remote', '--tags', 'origin', 'refs/tags/v' + st.to], { cwd: ROOT });
  const local = sh('git', ['tag', '-l', 'v' + st.to], { cwd: ROOT });
  f.tag = remote.code !== 0 || local.code !== 0 ? null : Boolean(remote.out.trim() || local.out.trim());
  f.live = liveRun(st);
  f.pid = st.pid || null;
  if (sh('git', ['rev-parse', '--verify', '-q', 'refs/heads/' + st.branch], { cwd: ROOT }).code === 0) {
    f.foreign = must('git', ['log', '--format=%H', baseOf(st) + '..refs/heads/' + st.branch], { cwd: ROOT })
      .split('\n')
      .filter((c) => c && c !== st.commit);
  }
  f.worktree = existsSync(st.worktree);
  if (!f.worktree) return f;
  f.branchOk = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: st.worktree }).out.trim() === st.branch;
  if (!f.branchOk) return f;
  const cls = classifyStatus(must('git', ['status', '--porcelain'], { cwd: st.worktree }));
  f.untracked = cls.untracked;
  const base = baseOf(st);
  const gen = generatedSet();
  const touched = new Set(cls.add.concat(cls.del, must('git', ['diff', '--name-only', '--no-renames', base], { cwd: st.worktree }).split('\n').filter(Boolean)));
  f.strange = [...touched].filter((p) => !releaseProduces(p, gen)).concat(cls.other);
  return f;
}

/* `--restamp`: retire the stale tree of the recorded run and start a new run at `plan`. The new run has a
   new suffix, so it has a new branch name, and nothing is pushed over an old head. The removal forces
   only after `restampRefusal` showed that each changed path is one that the release writes again. */
function restamp(argv) {
  const ptr = loadState(LATEST);
  const old = ptr && loadState(ptr.file);
  let facts;
  try {
    facts = restampFacts(old);
  } catch (e) {
    console.error('restamp refused (unreadable): ' + String(e.message || e).split('\n')[0]);
    return 1;
  }
  const no = restampRefusal(facts);
  if (no) {
    console.error('restamp refused (' + no.reason + '): ' + no.why);
    return 1;
  }
  const st = newState(argv);
  if (!argv.includes('--session') && old.session) st.session = old.session;
  /* The new run takes the place of the old one in the state file now. `plan` gives the file its name,
     so a run that fails at `plan` had none, and `--resume` then read the retired run. */
  st.file = ptr.file;
  try {
    if (facts.worktree) must('git', ['worktree', 'remove', '--force', old.worktree], { cwd: ROOT });
    if (sh('git', ['rev-parse', '--verify', '-q', 'refs/heads/' + old.branch], { cwd: ROOT }).code === 0) must('git', ['branch', '-D', old.branch], { cwd: ROOT });
  } catch (e) {
    console.error('RESTAMP FAILED: ' + String(e.message || e));
    return 1;
  }
  st.log.push('[' + nowIso().slice(11, 19) + '] restamp: retired ' + old.worktree + ' [' + old.branch + '] of v' + old.to + (old.failed ? ' (stopped at ' + old.failed.step + ')' : ''));
  console.log(st.log[0]);
  return run(st);
}

function newState(argv) {
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  return {
    file: null,
    started: nowIso(),
    session: opt('--session', process.env.FLEET_SESSION || 'Kestrel'),
    suffix: Math.random().toString(36).slice(2, 5),
    timeoutMin: +opt('--timeout-min', 120),
    graceMin: +opt('--grace-min', 20),
    pollSec: +opt('--interval-s', 60),
    done: [],
    failed: null,
    log: []
  };
}

/* The run writes its process number and its host into the state, and takes them out at its end. A
   run that died left its number; `runLive` then finds no such process. */
function run(st) {
  st.pid = process.pid;
  st.host = hostname();
  if (st.file) saveState(st);
  try {
    return runSteps(st);
  } finally {
    st.pid = null;
    if (st.file) saveState(st);
  }
}

function runSteps(st) {
  for (const step of remaining(st.done)) {
    st.current = step;
    log(st, `▸ ${step}`);
    try {
      RUN[step](st);
    } catch (e) {
      st.failed = { step, why: String(e.message || e), at: nowIso() };
      if (e && e.reason) st.failed.reason = e.reason;
      log(st, `✗ FAILED at ${step}: ${st.failed.why.split('\n')[0]}`);
      if (st.file) saveState(st);
      console.error(st.failed.why);
      console.log(`RELEASE-LAND FAILED at ${step} — fix, then: node tools/release-land.mjs --resume`);
      return 1;
    }
    st.done.push(step);
    st.failed = null;
    st.current = null;
    saveState(st);
  }
  log(st, `✓ RELEASE-LAND DONE v${st.to} — PR #${st.pr} · ${st.tag} · ${st.release}`);
  saveState(st);
  return 0;
}

function status() {
  const ptr = loadState(LATEST);
  const st = ptr && loadState(ptr.file);
  if (!st) {
    console.log('no release-land run recorded on this machine');
    /* 4, never 1: this read EXAMINED NOTHING, and 1 is what a release that FAILED means. A caller acts
       on the two differently — one may start a release, the other needs a human — and `board.mjs` had
       to regex the printed line to tell them apart (row
       2026-11-10-release-land-status-answers-one-for-a-failed-run-and-for-no-run). The whole map:
       0 the chain is done · 1 the recorded run failed · 2 a usage error, the argv guard's (board #5153)
       · 3 steps remain · 4 no state file on this machine. */
    return 4;
  }
  const rem = remaining(st.done);
  console.log(`${st.to ? 'v' + st.to : 'no version yet'}  started ${st.started}  updated ${st.updated}`);
  console.log(`done:      ${st.done.join(' ') || '-'}`);
  console.log(`current:   ${st.current || '-'}`);
  console.log(`remaining: ${rem.join(' ') || '-'}`);
  if (st.pr) console.log(`pr:        #${st.pr}${st.mergeSha ? ' merged ' + st.mergeSha.slice(0, 8) : ''}`);
  if (st.tag) console.log(`tag:       ${st.tag}`);
  if (st.release) console.log(`release:   ${st.release}`);
  if (st.failed) console.log(`FAILED at ${st.failed.step} (${st.failed.at}):\n  ${st.failed.why.split('\n').join('\n  ')}`);
  console.log('--- last log lines');
  for (const l of st.log.slice(-8)) console.log(l);
  /* 3, never 2, for steps that remain: the argv guard exits 2 for a usage error, and a caller that
     reads 2 as "refused" must never meet the same code on a report (board #5153). */
  return st.failed ? 1 : rem.length ? 3 : 0;
}

/* THE FLAGS THIS TOOL READS, held as one set so a token outside it is refused before anything runs.
   Every read below falls through to `newState` → `run`, so `--statu` used to START THE WHOLE CHAIN
   (Osprey, board #4749). `--foreground` and `--skip-gates` are read by nothing here; release.mjs
   forwards them (`launchFull`, `delegateToLand`), so they pass rather than refuse a launch. */
const ARGV_SPEC = {
  boolean: ['--status', '--dry-run', '--resume', '--restamp', '--selftest', '--foreground', '--skip-gates'],
  valued: ['--attach', '--session', '--timeout-min', '--grace-min', '--interval-s']
};

function main(argv) {
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'tools/release-land.mjs' });
  if (argv.includes('--status')) return status();
  const ai = argv.indexOf('--attach');
  if (ai !== -1) {
    /* Backfill an existing Release: `--attach v2.25.0` attaches whatever it lacks, read at the tag. */
    const tag = argv[ai + 1] || '';
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) {
      console.error('usage: release-land.mjs --attach v<X.Y.Z>');
      return 2;
    }
    const st = { log: [] };
    try {
      const sha = must('git', ['rev-list', '-n', '1', tag], { cwd: ROOT }).trim();
      attachAssets(st, tag, sha, tag.slice(1));
    } catch (e) {
      console.error(String(e.message || e));
      return 1;
    }
    return 0;
  }
  if (argv.includes('--dry-run')) {
    const st = newState(argv);
    try {
      RUN.plan(st);
    } catch (e) {
      console.error(String(e.message || e));
      return 1;
    }
    console.log(`DRY RUN — would run: ${STEPS.join(' → ')}`);
    console.log(`  state: ${st.file}\n  session trailer: ${st.session}\n  nothing written`);
    return 0;
  }
  if (argv.includes('--restamp')) return restamp(argv);
  let st;
  if (argv.includes('--resume')) {
    const ptr = loadState(LATEST);
    st = ptr && loadState(ptr.file);
    if (!st) {
      console.error('nothing to resume');
      return 1;
    }
    if (liveRun(st)) {
      console.error('resume refused (run-live): the run of v' + st.to + ' is alive (process ' + st.pid + '); stop it first');
      return 1;
    }
    st.failed = null;
    st.done = resumeDone(st.done);
    st.log.push(`[${nowIso().slice(11, 19)}] resume from ${remaining(st.done)[0] || 'nothing'}`);
    /* A resume after the commit meets no step that reads main, so the read is here. `gate` and `commit`
       read main themselves. A merged release is past the question: main moved BECAUSE it merged. */
    const prNow = st.done.includes('pr') && !st.done.includes('merge') ? prStateOf(st.branch) : 'NONE';
    if (prNow == null) st.log.push(`[${nowIso().slice(11, 19)}] the PR state of ${st.branch} could not be read; main is read without it`);
    if (resumeGuards(st.done, prNow)) {
      try {
        guardMain(st);
      } catch (e) {
        st.failed = { step: remaining(st.done)[0], why: String(e.message || e), at: nowIso() };
        if (e && e.reason) st.failed.reason = e.reason;
        saveState(st);
        console.error(st.failed.why);
        console.log(`RELEASE-LAND FAILED at ${st.failed.step} on resume`);
        return 1;
      }
    }
  } else {
    st = newState(argv);
  }
  return run(st);
}

/* ── selftest ─────────────────────────────────────────────────────────────────────────────────── */
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) {
  let ran = 0;
  const ok = (c, m) => {
    ran++;
    if (!c) {
      console.error('SELFTEST FAIL:', m);
      process.exit(1);
    }
  };
  // resume plan
  ok(remaining([]).length === STEPS.length, 'nothing done → every step remains');
  ok(remaining(['plan', 'worktree', 'stamp'])[0] === 'build', 'resume picks the first unfinished step');
  ok(remaining(STEPS).length === 0, 'all done → nothing remains');
  ok(remaining(STEPS.filter((s) => s !== 'timings')).length === 0, 'a run that finished before a step joined STEPS stays finished');
  ok(remaining(STEPS.filter((s) => s !== 'cleanup'))[0] === 'cleanup', 'a run short of its last step still resumes there');
  ok(remaining(resumeDone(['plan', 'worktree']))[0] === 'plan', 'a resume before the stamp plans again, on the main of now');
  ok(remaining(resumeDone(['plan', 'worktree', 'stamp']))[0] === 'build', 'a resume after the stamp never plans or stamps again');
  // porcelain classification — planted: a modified ledger, a deleted changeset, an untracked file, a rename
  const cls = classifyStatus(' M CHANGELOG.md\nM  suite.manifest.json\n D changes/2026-09-01-x.md\n?? deploy/\nR  a.js -> b.js\nMM docs/OxyDex.html\n');
  ok(cls.add.length === 3 && cls.add.includes('docs/OxyDex.html'), 'modified (worktree, index, both) → add');
  ok(cls.del.length === 1 && cls.del[0] === 'changes/2026-09-01-x.md', 'deleted changeset → rm --cached');
  ok(cls.untracked.length === 1 && cls.untracked[0] === 'deploy/', 'untracked is REFUSED, never staged');
  ok(cls.other.length === 1 && /^R /.test(cls.other[0]), 'a rename is refused — a release produces none');
  ok(classifyStatus('').add.length === 0, 'empty porcelain → nothing');
  ok(classifyStatus(' M "with space.md"').add[0] === 'with space.md', 'quoted paths are unquoted');
  // changelog section
  const cl = '# Changelog\n\n## [Unreleased]\n\n---\n\n## [2.10.0] — 2026-09-07\n\n### Added\n- thing (`X`)\n\n---\n\n## [2.9.0] — 2026-08-30\n\n### Fixed\n- old\n';
  const sec = changelogSection(cl, '2.10.0');
  ok(sec && sec.includes('- thing') && !sec.includes('- old') && !sec.includes('[2.9.0]'), 'section is exactly one version, stops at the next heading');
  ok(changelogSection(cl, '2.11.0') === null, 'an absent version is null, never an empty release');
  ok(changelogSection(cl, '2.1.0') === null, 'version match is anchored — 2.1.0 must not match 2.10.0');
  // leak scan — a planted hit for every generic rule, and a clean control
  /* The home-path plant is ASSEMBLED, never written whole: the tracked tree stores no absolute
     path under a home directory (owner ruling 2026-10-28), and a scrubber fixture that holds the
     literal it scrubs is the one place the rule would be self-defeating to follow by deleting. */
  const dirty = 'ok line\nsee /home/' + 'someone' + '/x.txt\nhttps://ntfy.sh/topic\nhttps://x.y/abcdefghijklmnopqrstuvwxyz0123456789\nC:\\Users\\me\\f';
  const hits = leakScan(dirty);
  ok(hits.length === 4 && hits.every((h) => h.line >= 2), 'every generic rule fires exactly once on its plant, never on the clean line');
  ok(leakScan('## [2.10.0] — 2026-09-07\n- fix(capture-host): say WHY a night is unknown (#2004)').length === 0, 'a real changelog line is clean');
  ok(leakScan('mentions SECRETWORD here', parseDenylist('# comment\n\nsecretword\n')).length === 1, 'external denylist applies, case-insensitive');
  ok(parseDenylist('a(b').length === 1 && parseDenylist('a(b')[0].test('a(b'), 'an invalid regex is matched literally, not dropped');
  // tag / commit / pr text
  ok(tagArgs('2.11.0', '').join(' ') === 'tag -a v2.11.0 -m v2.11.0', 'no signing key → annotated');
  ok(tagArgs('2.11.0', 'ABC').join(' ') === 'tag -s v2.11.0 -m v2.11.0', 'signing key → signed');
  ok(/^release: v2\.11\.0\n\nFleet-Session: Kestrel$/.test(commitMessage('2.11.0', 'Kestrel')), 'commit message carries the trailer');
  /* 🔴 THE FIRST LINE IS NOW THE `Rule 0:` LINE, by design — `pr-compliance.mjs` has been a required
     context since #3368 and reded EVERY release PR until this change; v2.18.0 (#3423) had the line
     prepended by hand. The old assertion checked that the first line was short, which was about the
     SUMMARY line; it is re-aimed at the summary rather than deleted, so both properties stay pinned. */
  const _pb = prBody('2.11.0', 'minor', 2, 'Kestrel', ['a.md', 'b.md']);
  const _pbLines = _pb.split('\n');
  ok(/^Rule 0:/.test(_pbLines[0]), 'the release PR body OPENS with a Rule 0 line — the gate reds without one');
  ok(/^Rule 0:/m.test(_pb), "…and it matches the gate's own anchored pattern, not merely contains the words");
  ok(_pbLines[2].length < 120, 'the SUMMARY line is still one short line (the old assertion, re-aimed)');
  ok(/Fold of 2 changeset\(s\) → v2\.11\.0 \(minor\)/.test(_pb), 'the summary still names the fold, the version and the level');
  ok(/- `a\.md`/.test(_pb) && /- `b\.md`/.test(_pb), 'the changesets it folded are LISTED, so the Rule 0 claim is checkable');
  /* HONESTY PIN: the line must not invent a doc-search invocation to satisfy the gate. A release
     investigates nothing, and a plausible query nobody ran would be a fabricated evidence line in the
     one place nobody re-reads — the defect the gate exists to prevent, wearing the gate's clothes. */
  ok(!/doc-search\.mjs ['"]/.test(_pb), 'the Rule 0 line quotes NO doc-search query, because the release ran none');
  ok(/performs no investigative search/.test(_pb), '…and says so in words rather than leaving the omission unexplained');
  ok(/Fleet-Session: Kestrel/.test(_pb), 'the Fleet-Session trailer survives — also required by the same gate');
  ok(prBody('2.11.0', 'minor', 0, 'Kestrel', []).split('\n')[0].startsWith('Rule 0:'), 'CONTROL · a zero-changeset body still opens with the line');
  ok(parsePlan('DRY RUN: 2.10.0 → 2.11.0 (minor)\n\nWould consume: a.md, b.md\n').names.length === 2, 'parsePlan keeps the changeset NAMES, not just the count');
  /* MTX-2b · the published set is the fold's own record. `foldedNames` reads the deletions
     `release.mjs` left in the worktree, and `nameDrift` names both directions of a disagreement. */
  const _fd = foldedNames('changes/b.md\nchanges/a.md\nchanges/README.md\nchanges/.keep.md\ntools/x.mjs\n');
  ok(_fd.length === 2 && _fd[0] === 'a.md' && _fd[1] === 'b.md', 'foldedNames reads the deleted changesets, sorted, with the changes/ prefix stripped');
  ok(foldedNames('changes/README.md\nchanges/_draft.md\n').length === 0, "CONTROL · a README or a dot file under changes/ is not a changeset — release.mjs's own predicate");
  ok(foldedNames('').length === 0 && foldedNames(null).length === 0, 'CONTROL · no deletions reads as an EMPTY set, which the stamp step refuses rather than publishes');
  const _dr = nameDrift(['a.md', 'c.md'], ['a.md', 'b.md']);
  ok(_dr.plannedOnly.length === 1 && _dr.plannedOnly[0] === 'c.md', 'nameDrift names a planned changeset the fold never consumed');
  ok(_dr.foldedOnly.length === 1 && _dr.foldedOnly[0] === 'b.md', '…and a folded changeset the plan never saw — the case that published a wrong set');
  const _agree = nameDrift(['a.md', 'b.md'], ['b.md', 'a.md']);
  ok(_agree.plannedOnly.length === 0 && _agree.foldedOnly.length === 0, 'CONTROL · the same set in another order is NO drift');
  ok(nameDrift(undefined, ['a.md']).foldedOnly.length === 1, 'CONTROL · a plan that carried no names reads the whole fold as unplanned, never as agreement');
  // plan parse
  const plan = parsePlan('DRY RUN: 2.10.0 → 2.11.0 (minor)\n\n## [2.11.0]\n\nWould consume: a.md, b.md, c.md\n');
  ok(plan && plan.to === '2.11.0' && plan.level === 'minor' && plan.n === 3, 'plan parsed from release.mjs --dry-run');
  ok(parsePlan('No pending changesets') === null, 'no plan → null');
  // merge verdict
  ok(mergeVerdict({ state: 'MERGED', mergeCommit: { oid: 'abc' } }, 0, 20).sha === 'abc', 'merged → done with sha');
  ok(mergeVerdict({ state: 'OPEN', mergeStateStatus: 'BEHIND' }, 5, 20).action === 'wait', 'BEHIND inside grace → wait (the queue serialises)');
  ok(mergeVerdict({ state: 'OPEN', mergeStateStatus: 'BEHIND' }, 25, 20).action === 'land', 'stalled past grace → land-pr fallback');
  ok(mergeVerdict({ state: 'OPEN', mergeStateStatus: 'DIRTY' }, 1, 20).action === 'fail', 'conflict → fail, never update');
  ok(mergeVerdict(null, 1, 20).action === 'wait', 'unreadable → wait');
  ok(mergeVerdict({ state: 'CLOSED' }, 1, 20).action === 'fail', 'closed → fail');
  // the merge queue holds the PR
  const held = (status, name = 'Mergify Merge Queue') => ({ state: 'OPEN', mergeStateStatus: 'UNSTABLE', statusCheckRollup: [{ name, status }] });
  ok(queueHolds(held('IN_PROGRESS')) && queueHolds(held('QUEUED')), 'an incomplete queue check holds the PR');
  ok(!queueHolds(held('COMPLETED')), 'CONTROL · a completed queue check holds nothing');
  ok(!queueHolds(held('IN_PROGRESS', 'browser-gates')), 'CONTROL · another running check is not the queue');
  ok(!queueHolds(null) && !queueHolds({ state: 'OPEN' }), 'no view, or no checks → no hold');
  ok(mergeVerdict(held('IN_PROGRESS'), 25, 20, 25).action === 'wait', 'THE DEFECT: past the grace and in the queue → wait, never land-pr');
  ok(mergeVerdict(held('COMPLETED'), 25, 20, 0).action === 'land', 'CONTROL · past the grace and out of the queue → land-pr');
  ok(mergeVerdict(held('IN_PROGRESS'), 0, 20, QUEUE_HOLD_MAX_MIN - 1).action === 'wait', 'one minute under the hold limit → wait');
  ok(mergeVerdict(held('IN_PROGRESS'), 0, 20, QUEUE_HOLD_MAX_MIN).action === 'land', 'at the hold limit → land-pr, so a dead queue cannot hold a release');
  ok(mergeVerdict(held('IN_PROGRESS'), 0, Infinity, 500).action === 'wait', 'land-pr already ran → it runs one time only');
  ok(mergeVerdict({ ...held('IN_PROGRESS'), mergeStateStatus: 'DIRTY' }, 1, 20, 1).action === 'fail', 'a conflict in the queue → fail');
  const yml = readFileSync(join(ROOT, '.mergify.yml'), 'utf8');
  const ymlMin = (k) => +((new RegExp(`^\\s+${k}: (\\d+) minutes$`, 'm').exec(yml) || [])[1] ?? Number.NaN);
  const ymlRetries = +((/^\s+max_checks_retries: (\d+)$/m.exec(yml) || [])[1] ?? Number.NaN);
  ok(ymlRetries >= 1, 'the queue rule declares a retry, so a first PR that is up to date gets a draft batch');
  ok(/^ {4}merge_conditions:\n {6}- check-success=full-run\n(?! {6}- )/m.test(yml), 'merge_conditions holds the one line check-success=full-run');
  ok(ymlMin('batch_max_wait_time') + ymlMin('checks_timeout') * (1 + ymlRetries) === QUEUE_HOLD_MAX_MIN, 'the hold limit is the sum that .mergify.yml declares, each retry included');
  const c0 = { idleSince: 0, heldSince: null };
  const c1 = queueClock(c0, held('IN_PROGRESS'), 600000);
  ok(c1.idleSince === 600000 && c1.heldSince === 600000, 'the hold starts → both clocks start');
  const c2 = queueClock(c1, held('IN_PROGRESS'), 1200000);
  ok(c2.idleSince === 1200000 && c2.heldSince === 600000, 'the hold continues → the grace restarts, the hold does not');
  ok(queueClock(c2, null, 1800000) === c2, 'an unreadable view moves no clock');
  const c3 = queueClock(c2, held('COMPLETED'), 1800000);
  ok(c3.idleSince === 1200000 && c3.heldSince === null, 'the hold ends → the grace counts from the last time in the queue');
  // release assets
  ok(assetName('Data Unifier.html') === 'Data-Unifier.html' && assetName('OxyDex.html') === 'OxyDex.html', 'a space becomes a dash, never the dot GitHub would choose');
  ok(offlineZipName('2.26.0') === 'Tepna-v2.26.0-offline.zip', 'the zip names its version');
  ok(bundleAssets(['A.html', 'B.html'], ['B.html', 'C.html']).join() === 'A.html,B.html,C.html', 'bundles then orchestrators, de-duplicated, in order');
  let threw = false;
  try {
    bundleAssets([], []);
  } catch {
    threw = true;
  }
  ok(threw, 'an empty fleet list REFUSES — a Release with no files is the defect this step fixes');
  const lay = offlineLayout(['OxyDex.html'], ['docs/how-to-collect/img/a.png', 'docs/licensing/dex-license.css', 'docs/licensing/other.css', 'docs/how-to-collectX/b.png']);
  ok(
    lay.some((f) => f.from === 'docs/How to Collect Data.html' && f.to === 'How to Collect Data.html'),
    'a docs page lands beside the bundles it links'
  );
  ok(lay.some((f) => f.to === 'how-to-collect/img/a.png') && lay.some((f) => f.to === 'licensing/dex-license.css'), 'its screenshots and licence CSS keep their relative paths');
  ok(!lay.some((f) => /other\.css|collectX/.test(f.to)), 'CONTROL · a sibling outside the declared assets stays out');
  // the zip's own links (Kestrel, board 15670): every relative href/src in a zipped page resolves inside the zip
  {
    const have = new Set(['OxyDex.html', 'OxyDex Reference.html', 'how-to-collect/img/a.png']);
    const dl = (to, text) => deadLinks([{ to, text }], have).map((d) => d.ref);
    ok(dl('OxyDex.html', '<a href="index.html">home</a>').join() === 'index.html', 'a link to a page the zip lacks is dead');
    ok(dl('OxyDex.html', '<a href="OxyDex%20Reference.html#x">g</a>').length === 0, 'CONTROL · an escaped link to a zipped page resolves');
    ok(dl('how-to-collect/p.html', '<img src="img/a.png"><img src="../OxyDex.html">').length === 0, 'a link resolves from the page directory');
    ok(dl('OxyDex.html', '<img src="../x.png">').join() === '../x.png', 'a link that climbs out of the zip is dead');
    ok(
      dl('OxyDex.html', '<a href="https://tepna.net/">s</a><a href="#top">t</a><img src="data:image/png;base64,AA"><a href="mailto:a@b">m</a>').length === 0,
      'CONTROL · an external, fragment or data link is not a zip link'
    );
    ok(dl('OxyDex.html', '<script>var s = \'<a href="gone.html">\';</script><!-- <a href="gone.html"> --><style>a{}</style>').length === 0, 'CONTROL · a script, style or comment body loads nothing');
    ok(dl('OxyDex.html', '<script src="gone.js"></script>').join() === 'gone.js', 'a script tag src is read, though its body is not');
    const rw = siteLinks('Why This Exists.html', '<a href="Science.html#m">s</a> <a href="OxyDex.html">o</a> <link href="gone.css"> <img src="Science.html">', have);
    ok(rw.includes('href="https://tepna.net/Science#m"') && rw.includes('href="OxyDex.html"'), 'a dead page anchor points at the site, and a zipped one stays');
    ok(rw.includes('href="gone.css"') && rw.includes('src="Science.html"'), 'CONTROL · a dead stylesheet or image is never rewritten, so it stays red');
    ok(siteLinks('a.html', '<a href="Why This Exists.html">w</a>', new Set()).includes('https://tepna.net/Why%20This%20Exists'), 'the site link takes the canonical escaped form');
  }
  {
    const tracked = must('git', ['ls-files', '--', 'docs'], { cwd: ROOT }).split('\n').filter(Boolean);
    const apps = fleetBundles();
    const lay = offlineLayout(apps, tracked);
    const tos = new Set(lay.map((f) => f.to));
    const guides = lay.filter((f) => / Reference\.html$/.test(f.to));
    ok(guides.length === tracked.filter((f) => OFFLINE_GUIDE_RE.test(f)).length && guides.length >= 9, `the zip carries every Reference guide (${guides.length})`);
    ok(tos.has('LICENSE') && tos.has('NOTICE') && tos.has('Data Unifier.html'), 'the zip carries LICENSE, NOTICE and the spaced orchestrator name');
    const files = offlineFiles('0.0.0', lay, (p) => readFileSync(join(ROOT, p)));
    ok(
      files.some((f) => f.to === 'index.html'),
      'the zip carries a start page at index.html'
    );
    const dead = offlineDeadLinks(files);
    ok(
      dead.length === 0,
      `REAL · every relative link in the ${files.filter((f) => /\.html$/.test(f.to)).length} zipped pages resolves inside the zip${
        dead.length
          ? ` — dead: ${dead
              .slice(0, 5)
              .map((d) => d.page + ' → ' + d.ref)
              .join('; ')}`
          : ''
      }`
    );
    const planted = files.map((f) =>
      f.to === 'OxyDex Reference.html' ? { to: f.to, bytes: Buffer.from(f.bytes.toString('utf8').replace('</body>', '<img src="planted-missing.png"></body>'), 'utf8') } : f
    );
    const pd = offlineDeadLinks(planted);
    ok(pd.length === 1 && pd[0].ref === 'planted-missing.png', 'PLANT · one dead link planted in a real page reds the leg');
  }
  ok(missingAssets(['a', 'b', 'c'], ['b']).join() === 'a,c', 'only absent assets upload, so a resume never doubles one');
  ok(missingAssets(['a'], ['a']).length === 0, 'a complete Release uploads nothing');
  // transient classification — the measured message, a sibling class, and three controls
  ok(isTransientApiError('GraphQL: Something went wrong while executing your query'), 'the MEASURED GitHub GraphQL message is transient');
  ok(isTransientApiError('HTTP 502: Bad Gateway (https://api.github.com/graphql)'), 'a 502 Bad Gateway is transient');
  ok(isTransientApiError('fatal: unable to access ...: Connection reset by peer'), "a reset link on git's own transport is transient");
  ok(!isTransientApiError('GraphQL: Resource not accessible by integration'), 'CONTROL · a refusal naming permissions is NOT transient');
  ok(!isTransientApiError('a pull request for branch "x" into branch "main" already exists'), 'CONTROL · an existing PR is NOT transient — a retry must not loop on it');
  ok(!isTransientApiError('') && !isTransientApiError(null) && !isTransientApiError(undefined), 'CONTROL · an absent message is not evidence of a transient server');
  // backoff — the declared sequence and its cap
  ok([1, 2, 3, 4].map((a) => backoffMs(a)).join() === '2000,4000,8000,16000', 'backoff doubles from 2 s, 1-based');
  ok(backoffMs(9) === 30000 && backoffMs(99) === 30000, 'backoff is capped, so one slow step cannot stall the chain');
  // the retrying runner, driven with no process and no clock
  const runner = (codes) => {
    const seen = [];
    const run = () => {
      const c = codes[seen.length];
      seen.push(c);
      return c === 0 ? { code: 0, out: 'ok', err: '' } : { code: 1, out: '', err: c };
    };
    const waits = [];
    return { run, waits, wait: (ms) => waits.push(ms), calls: () => seen.length };
  };
  const GQL = 'GraphQL: Something went wrong while executing your query';
  let h = runner([0]);
  ok(mustRetrying('gh', ['x'], {}, { run: h.run, wait: h.wait }) === 'ok' && h.calls() === 1, 'a first-attempt success runs the command exactly once');
  h = runner([GQL, 0]);
  ok(mustRetrying('gh', ['x'], {}, { run: h.run, wait: h.wait }) === 'ok', 'a transient failure is retried and the second attempt is returned');
  ok(h.calls() === 2 && h.waits.join() === '2000', 'that retry waited once, for the declared 2 s');
  h = runner(['GraphQL: Resource not accessible by integration', 0]);
  let rthrew = false;
  try {
    mustRetrying('gh', ['x'], {}, { run: h.run, wait: h.wait });
  } catch {
    rthrew = true;
  }
  ok(rthrew && h.calls() === 1 && h.waits.length === 0, 'CONTROL · a NON-transient failure throws on attempt 1 and waits never');
  h = runner([GQL, GQL, GQL, GQL, GQL]);
  rthrew = false;
  let msg = '';
  try {
    mustRetrying('gh', ['pr', 'create'], {}, { run: h.run, wait: h.wait });
  } catch (e) {
    rthrew = true;
    msg = e.message;
  }
  ok(rthrew && h.calls() === 4, 'the retry is BOUNDED — four attempts, then it gives up');
  ok(h.waits.join() === '2000,4000,8000', 'its whole wait is the declared 14 s, never unbounded');
  ok(/gh pr create/.test(msg) && new RegExp(GQL).test(msg), "the thrown message still names the command and the server's own words");
  h = runner([GQL, GQL, 0]);
  const tr = [];
  mustRetrying('gh', ['x'], {}, { run: h.run, wait: h.wait, onRetry: (a, ms) => tr.push(`${a}/${ms}`) });
  ok(tr.join() === '1/2000,2/4000', 'every retry is reported to the log, because a silent retry reads as a slow step');
  // the record of a failed stamp
  const big = 'x'.repeat(9000);
  ok(
    failureText('release.mjs', { code: 3, signal: null, out: big, err: 'Gate failed: node a.mjs' }, '/l').includes('Gate failed: node a.mjs'),
    'a long stdout never pushes the refusal out of the record'
  );
  ok(/exit 3:/.test(failureText('release.mjs', { code: 3, signal: null, out: '', err: '' })), 'the record names the exit code');
  ok(/killed by SIGKILL, no verdict/.test(failureText('release.mjs', { code: 1, signal: 'SIGKILL', out: '', err: '' })), 'a killed child is no verdict, never an exit code');
  ok(failureText('r', { code: 3, signal: null, out: big, err: big }).length < 3100, 'the record is capped, and a stderr at the cap leaves no stdout tail');
  ok(failureText('r', { code: 3, signal: null, out: 'o', err: 'e' }, '/l').endsWith('full output: /l'), 'the record names the file that holds everything');
  // the refusal of the stamp's own gate
  const red = gateFailure(['node', 'tests/run-tests.mjs'], { status: 1, stdout: `${'  ✓ ok\n'.repeat(500)}  \x1b[31m✕ the red one\x1b[0m\n${'  ✓ ok\n'.repeat(500)}Tepna test suite  ✕ 1 failing\n` });
  ok(/run-tests\.mjs exited 1/.test(red) && red.includes('✕ the red one'), 'a refusal names the gate and the failing assertion, wherever it stands in the output');
  ok(red.includes('1 failing') && red.length < 1000, '…and the last lines, and stays short enough for the record');
  ok(/killed by SIGKILL and gave NO VERDICT/.test(gateFailure(['x'], { status: null, signal: 'SIGKILL', stdout: '' })), 'a gate that a signal ended is never called red');
  ok(/did not start: ENOENT/.test(gateFailure(['x'], { status: null, error: new Error('ENOENT') })), 'a gate that did not start says so');
  ok(/first 20/.test(gateFailure(['x'], { status: 1, stdout: '✕ a\n'.repeat(30) })), 'a long list of failures is twenty and the count');
  // the timing refresh: it keeps the committed bytes on every refusal, and never throws
  {
    const drive = (codes, genWrites = 'new') => {
      let file = 'old';
      let calls = '';
      const at = (name, code, effect) => () => {
        calls += name;
        if (effect) effect();
        return { code, signal: null, out: '{}', err: '' };
      };
      const r = refreshTimings({
        suite: at('s', codes[0]),
        gen: at('g', codes[1], () => {
          file = genWrites;
        }),
        prove: at('p', codes[2]),
        read: () => file,
        write: (b) => {
          file = b;
        }
      });
      return { ...r, file, calls };
    };
    const green = drive([0, 0, 0]);
    ok(green.refreshed && green.file === 'new' && green.calls === 'sgp', 'a green suite, generator and proof refresh the table');
    const redSuite = drive([1, 0, 0]);
    ok(!redSuite.refreshed && redSuite.file === 'old' && redSuite.calls === 's', 'a red suite prices nothing, and the generator never runs');
    const redGen = drive([0, 2, 0], 'half');
    ok(!redGen.refreshed && redGen.file === 'old' && /generator exited 2/.test(redGen.why), 'a generator that refuses leaves the committed bytes, even after a write');
    const redProof = drive([0, 0, 1]);
    ok(!redProof.refreshed && redProof.file === 'old' && /proof exited 1/.test(redProof.why), 'a table the planner refuses goes back to the committed bytes');
    const same = drive([0, 0, 0], 'old');
    ok(!same.refreshed && /did not move/.test(same.why), 'a table that did not move is not a refresh');
    ok(STEPS.indexOf('timings') > STEPS.indexOf('docs') && STEPS.indexOf('timings') < STEPS.indexOf('gate'), 'the refresh runs after the builds and before the gate that reads the share');
  }
  // main moved below a stamped run (Tern #26628 §2): one leg for each case
  {
    const inl = inlinedSources(
      'A.html:data-inline-src="oxydex-dsp.js"\ndata-inline-src="inline:style:0"\ndata-inline-src="__file-local-workers"\ndata-inline-src="${name}"\ndata-inline-src="./models/m.json"\ndata-inline-src="../x.js"'
    );
    ok(inl.join(' ') === 'models/m.json oxydex-dsp.js', 'only a value that names a repo file is an inlined source: ' + inl.join(' '));
    const fs = {
      'tools/build.mjs': "import { a } from './argv-guard.mjs';\nconst B = require(join(__dirname, 'build-core.js'));\nimport fsx from 'node:fs';",
      'tools/argv-guard.mjs': "import './deep/x.mjs';",
      'tools/release.mjs': "const L = require(join(ROOT, 'provenance-ledger.js'));\nconst m = await import('./release-land.mjs');"
    };
    const tools = importClosure(['tools/build.mjs', 'tools/release.mjs'], (f) => (f in fs ? fs[f] : null));
    ok(
      tools.join(' ') === 'provenance-ledger.js tools/argv-guard.mjs tools/build-core.js tools/build.mjs tools/deep/x.mjs tools/release.mjs',
      'the closure follows relative imports and ROOT and __dirname joins, and enters no package and not this file: ' + tools.join(' ')
    );
    const release = ['OxyDex.html', 'CHANGELOG.md', 'changes/old.md', 'suite.manifest.json'];
    const mm = (changed) => mainMoved({ changed: parseNameStatus(changed), release, inlined: inl, tools });
    const shared = mm('M\tCHANGELOG.md\nM\tcapture-host/capture.py');
    ok(shared.stop && shared.shared.join() === 'CHANGELOG.md' && !shared.inputs.length && shared.other === 1, 'a shared file stops the run');
    const input = mm('M\toxydex-dsp.js');
    ok(input.stop && input.inputs.join() === 'oxydex-dsp.js' && !input.shared.length, 'a build input alone stops the run');
    ok(
      mm('M\ttools/deep/x.mjs').stop && mm('A\tpages/New.src.html').stop && mm('M\tclock.js').stop && mm('M\tcodegen/manifests/a.json').stop,
      'a builder import, a src page, a root runtime file and a codegen manifest are build inputs'
    );
    const cs = mm('A\tchanges/new-one.md');
    ok(!cs.stop && cs.changesets.join() === 'changes/new-one.md', 'a new changeset alone stops nothing, and its name is kept');
    ok(mm('M\tchanges/old.md').stop && mm('D\tchanges/old.md').shared.length === 1, 'a changeset that the release folded and main changed is a shared file');
    const none = mm('M\tcapture-host/capture.py\nM\tbriefs/X-BRIEF.md\nM\ttools/board.mjs');
    ok(!none.stop && none.other === 3, 'a path outside the release tree and the build stops nothing');
    const text = mainMovedText(mm('M\tCHANGELOG.md\nM\toxydex-dsp.js'), 'a'.repeat(40), 'b'.repeat(40));
    ok(
      /^main-moved: /.test(text) && /shared with the release tree \(1\):\n {4}CHANGELOG\.md/.test(text) && /build inputs \(1\):\n {4}oxydex-dsp\.js/.test(text) && /--restamp/.test(text),
      'the refusal names its reason, both lists and the next command'
    );
    ok(
      resumeGuards(['plan', 'worktree', 'stamp', 'commit']) && !resumeGuards(['plan', 'worktree', 'stamp']) && !resumeGuards(STEPS.slice(0, STEPS.indexOf('merge') + 1)),
      'a resume reads main only between the commit and the merge'
    );
    // --restamp: one leg for each refusal, and the pass
    const base = {
      state: true,
      to: '5.0.0',
      branch: 'claude/release-5.0.0-abc',
      path: '/wt',
      merged: false,
      pr: 'CLOSED',
      tag: false,
      worktree: true,
      branchOk: true,
      untracked: [],
      foreign: [],
      strange: []
    };
    const why = (over) => (restampRefusal({ ...base, ...over }) || { reason: null }).reason;
    ok(why({}) === null && why({ pr: 'NONE' }) === null && why({ worktree: false, branchOk: false }) === null, 'a closed or absent PR, no tag and a clean release tree let the restamp run');
    ok(restampRefusal(null).reason === 'no-run' && why({ state: false }) === 'no-run', 'no recorded run refuses');
    ok(why({ pr: 'OPEN' }) === 'pr-open' && /close it first/.test(restampRefusal({ ...base, pr: 'OPEN' }).why), 'an open PR refuses, and the text says to close it');
    ok(why({ pr: 'MERGED' }) === 'pr-merged' && why({ merged: true }) === 'merged', 'a merged PR refuses');
    ok(why({ pr: null }) === 'pr-unreadable' && why({ tag: null }) === 'tag-unreadable', 'a PR or a tag that could not be read refuses');
    ok(why({ tag: true }) === 'tag-exists', 'an existing tag refuses');
    ok(why({ branchOk: false }) === 'not-my-worktree', 'a worktree on another branch refuses');
    ok(why({ untracked: ['x.txt'] }) === 'untracked', 'an untracked path refuses');
    ok(why({ foreign: ['c'.repeat(40)] }) === 'foreign-commit', 'a commit that the run did not make refuses');
    ok(why({ strange: ['oxydex-dsp.js'] }) === 'foreign-file', 'a changed path that a release cannot produce refuses');
    const gen = new Set(['OxyDex.html']);
    ok(
      releaseProduces('OxyDex.html', gen) && releaseProduces('changes/a.md', gen) && releaseProduces('CHANGELOG.md', null) && releaseProduces('provenance/OxyDex.json', gen),
      'a bundle, a changeset, a named write and a ledger are release paths'
    );
    ok(
      !releaseProduces('oxydex-dsp.js', gen) && !releaseProduces('OxyDex.html', null) && !releaseProduces('changes/sub/a.md', gen),
      'a source file is not, and an unreadable builder list names no bundle'
    );
    // Read from the tree, not from a second list: a page that starts to carry the version reds this leg.
    const realGen = generatedSet();
    const stamped = must('git', ['grep', '-lE', '<div data-tepna-ver|"softwareVersion": *"[0-9]', '--', '*.html'], { cwd: ROOT }).trim().split('\n');
    const notMine = stamped.filter((p) => !releaseProduces(p, realGen));
    ok(
      stamped.includes('index.html') && stamped.includes('docs/Science.html') && notMine.length === 0,
      'each page of the tree that carries the suite version is a release path' + (notMine.length ? ': ' + notMine.join(', ') : '')
    );
    // RL-1 to RL-4 (Tern #26777)
    const liveArgs = { host: 'rig', self: 10, alive: (pid) => pid === 77 };
    ok(runLive({ pid: 77, host: 'rig' }, liveArgs) && !runLive({ pid: 78, host: 'rig' }, liveArgs), 'RL-1: a run is alive when its process is, and a dead number is no run');
    ok(!runLive({ pid: 77, host: 'box' }, liveArgs) && !runLive({ pid: null, host: 'rig' }, liveArgs) && !runLive(null, liveArgs), 'RL-1: another host, no number and no state are not a live run');
    ok(!runLive({ pid: 77, host: 'rig' }, { ...liveArgs, self: 77 }), 'RL-1: the process that asks is not a second run');
    ok(why({ live: true, pid: 77 }) === 'run-live' && /process 77/.test(restampRefusal({ ...base, live: true, pid: 77 }).why), 'RL-1: a live run refuses the restamp, and the text names the process');
    const past = ['plan', 'worktree', 'stamp', 'commit', 'push', 'pr'];
    ok(resumeGuards(past, null) && resumeGuards(past, 'OPEN') && resumeGuards(past, 'CLOSED'), 'RL-2: a PR state that could not be read still reads main, as an open PR does');
    ok(!resumeGuards(past, 'MERGED'), 'RL-2: only a merged PR is past the read of main');
    const docs = docInputs(
      'docs/a/pic.png\na/pic.png\ndocs/x.md\nx.md\ndocs/only.html\nhow/image-slot.js\ndocs/how/image-slot.js\ndocs/LEXICON.md',
      '{"authoritativeContext":[{"repoPath":"ORIENTATION.md"},{"repoPath":"docs/LEXICON.md"},{"note":"none"}]}'
    );
    ok(
      docs.join(' ') === 'ORIENTATION.md a/pic.png docs/LEXICON.md how/image-slot.js',
      'RL-3: a path with a twin below docs/ and each context path are doc inputs, and a Markdown twin is not: ' + docs.join(' ')
    );
    ok(docInputs('docs/a.png\na.png', 'not json').join() === 'a.png', 'RL-3: an unreadable manifest keeps the twins');
    const withDocs = (line) => mainMoved({ changed: parseNameStatus(line), release, inlined: inl, tools, docs });
    ok(
      withDocs('M\tORIENTATION.md').stop && withDocs('M\thow/image-slot.js').inputs.length === 1 && !mm('M\tORIENTATION.md').stop && !withDocs('M\tx.md').stop,
      'RL-3: a doc input alone stops the run'
    );
    ok(why({ worktree: false, branchOk: false, foreign: ['d'.repeat(40)] }) === 'foreign-commit', 'RL-4: a foreign commit refuses when the worktree is gone also');
    ok(ARGV_SPEC.boolean.includes('--restamp'), 'the flag --restamp is one that the guard accepts');
  }
  // every step has a runner, in order
  ok(
    STEPS.every((s) => typeof RUN[s] === 'function'),
    'every declared step has a runner'
  );
  console.log(`selftest: ${ran}/${ran} ok`);
  process.exit(0);
}

if (isCliEntry(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
