#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * pr-walker — the landing pipeline runs ITSELF: every open PR is classified each pass and the walker
 * takes the one action its state calls for, with nobody typing a number into a queue file.
 *
 * THE FAILURE THIS ENDS (measured 2026-10-13 over the last 40 merged PRs). Kodiak merged a ready PR in
 * a median 0.2 h. The same PRs had sat a median 1.65 h — one for 13.1 h — as DRAFTS, because the old
 * walker undrafted only numbers the owner had appended to `undraft-queue.txt`, only while two or fewer
 * PRs were out of draft, one per four-minute pass. Sixteen green PRs queued while Kodiak sat idle. The
 * owner's verdict: "I want automatic system" — so every rule that needed a person is gone.
 *
 * One pass. Snapshot every open PR (draft flag, labels, merge state, checks, head SHA), read the
 * REQUIRED set from the `protect-main` ruleset, classify each PR as exactly one of
 *   held · conflict · red · cancelled · pending · stuck · unknown · green
 * and plan actions from the classification alone:
 *   ready   a green draft is marked ready while fewer than CAP (8, CLAUDE.md §👥.5; owner 2026-12-02) are out of draft,
 *           oldest number first
 *   rerun   a PR red on a REQUIRED check gets its failed jobs re-run ONCE per head SHA; red again is
 *           a coder's, and the walker says so instead of looping
 *   rerun-all a PR whose REQUIRED check was CANCELLED gets the whole run re-run, never `--failed`,
 *           because a cancelled run's jobs conclude `cancelled` and `--failed` would re-run nothing
 *   rebase  a conflicting PR is rebased with `tools/rebase-safe.mjs` in the walker's OWN worktree and
 *           pushed with `--force-with-lease` against the SHA it observed, ONCE per head SHA; a
 *           source-file conflict stops rebase-safe, and the walker reports "hand rebase" and moves on
 *   update  a green non-draft PR BEHIND main while Kodiak has been quiet for KODIAK_IDLE_MIN is
 *           updated (`gh pr update-branch`), one per pass — queue-doctor's rule, same reason
 *   merge   a green, current, non-draft PR Kodiak has left for KODIAK_IDLE_MIN is merged by SHA
 *   alert   stuck, red-after-rerun, hand-rebase and a required check pending over STALE_PENDING_MIN
 *           are written to the landing page the board shows and, ONCE per (PR, kind, head), to the
 *           journal — a pass that changed nothing prints one line (`journalText`)
 *   close   a merged PR whose body carries `Residue-fixed: <key>` for a row that reads `OPEN` on
 *           main gets a RESIDUE-only draft PR writing `fixed #<that PR>` in the state cell, one
 *           walker closure PR in flight at a time (`planClosures`, `closeRowsText`)
 *   wake    a rig bird whose PR merged, and whose pane then sits idle for WAKE_IDLE_MIN with no new turn,
 *           gets one addressed board note; the board nudge types it into the pane (`planWakes`)
 * SIGNED. Every action that changed a PR leaves one comment on it naming the walker, the action, the UTC
 * time and the reason (owner, 2026-11-01: "it will sign everything what it does … It will increase
 * visibility"). A failed or dry-run action signs nothing; a comment that cannot post never changes the
 * action's result, it only reads `signed: false` on the landing page.
 * A `do-not-merge` label HOLDS a PR: the walker never readies, reruns or merges it. It still REBASES a
 * held PR that CONFLICTS (once per head, owner 2026-11-02), and it UPDATES a held non-draft PR that falls BEHIND main, at once and with no idleness gate, because Kodiak never
 * updates a held PR and the owner's merge button otherwise reads "out-of-date" after every merge to
 * main (owner, 2026-10-13: "let the walker update held PRs too"). Kodiak keeps the merge; `update` and
 * `merge` on a green PR are fallbacks for the hours Kodiak is down, gated on its idleness, never a race.
 * THE FALLBACK BELONGS TO KODIAK ALONE (GENERATED-OUT-OF-PRS §3.2). `snapshot()` reads whether
 * `.kodiak.toml` is on main. Only `queueBot === 'kodiak'` plans `update` or `merge` on a green PR.
 * After the Mergify cutover removes that file, the walker would otherwise read Kodiak as quiet
 * forever and merge one PR around every batch. An unreadable answer plans no merge.
 * A PR THAT MERGIFY DEQUEUED IS REQUEUED ONCE PER HEAD. Mergify keeps a PR out of its queue after a
 * batch failure, even when the PR's own checks turn green later (measured 2026-11-19 on 5325 and
 * 5337). Under `queueBot === 'none'`, a green non-draft PR whose `Mergify Merge Queue` check run reads
 * `Dequeued` gets one `@mergifyio queue` comment per head SHA. A `Checks aborted` title gets a PROBE
 * instead, which spends no requeue (see `REQUEUE_PROBE_MIN`). A second dequeue of the same head is an
 * alert, because a coder owns a head that fails the batch twice, and the PR goes back to draft with
 * that alert so its pool slot frees. The head stays draft until a coder pushes a new one.
 * A WALKER REGEN PR HAS NO CODER, so it gets `REGEN_REQUEUES_PER_HEAD` requeues per head before the
 * alert (residue `2026-11-23-a-dequeued-regen-pr-has-no-coder-to-requeue-it`). A batch failure on a
 * regen PR is usually another PR's red, and every build output waits behind the one open regen PR.
 * A MERGE-QUEUE BRANCH IS NOT A PR TO WALK. Mergify tests a batch on a draft PR whose head starts
 * with `QUEUE_BRANCH_PREFIX`. Readying it, rebasing it or merging it would take the batch from the
 * queue, so `plan()` drops it before it counts the pool.
 *
 * THE DECISION IS PURE. `classify()` and `plan()` take snapshots and return actions; `tests/dex-tests.js`
 * group `tools · pr-walker` pins them without `gh`, a network or a clock (the land-pr / queue-doctor
 * shape). Everything that touches GitHub or git lives in `act()` and `snapshot()`; the wake pass reads
 * herdr in `readBirds()` and writes the board in `postWake()`.
 *
 * Fails closed. An unreadable ruleset makes EVERY reported check required. An unreadable check list is
 * `unknown`, never green. A dirty walker worktree skips the rebase and says why.
 *
 *   node tools/pr-walker.mjs                       # one pass, act
 *   node tools/pr-walker.mjs --dry-run             # one pass, print the plan, act on nothing
 *   node tools/pr-walker.mjs --loop --interval-s 90
 *   node tools/pr-walker.mjs --print-install       # the owner's install commands (timer-owned worktree)
 *   node tools/pr-walker.mjs --clean-worktree    # restore the generated paths a rebase rebuilt here
 *   node tools/pr-walker.mjs --selftest
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgv, isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { JUNIOR_SUFFIXES, NOTE_BIRDS, RIG_BIRDS, SUFFIX_BIRDS } from './fleet-names.mjs';
import { withoutCallerGitEnv } from './git-env.mjs';
import { REGEN_BRANCH_PREFIX } from './pr-compliance.mjs';
import { classify as classifyPath, generatedSet, isBuildOutput, rebuildAdvice } from './rebase-safe.mjs';
import { requiredChecks } from './required-contexts.mjs';

const ManifestGate = createRequire(import.meta.url)('../manifest-gate.js');

export const CAP = 8;
/* How many of the newest merges the closure pass reads. A `Residue-fixed:` line a body gains AFTER
   its merge is honoured only while that PR stays inside this window — the span of the 30 newest merges
   read between 8.1 h and 8.6 h across 2026-11-09, so the life of a late line is hours, not days.
   `tools/residue-promises.mjs` imports this constant and reports every declaration that has left the
   window with its row still OPEN, so the two cannot drift. */
export const MERGED_WINDOW = 30;
/* How many merged PRs a pass reads to find the `MERGED_WINDOW` newest BY MERGE TIME. `gh pr list
   --state merged` sorts by creation, not by merge (WK-1, board #11730): #6443 opened 2026-12-01 10:40Z
   and merged 2026-12-02 00:06Z, after 52 PRs opened later had merged, so a 30-row read never held it
   and its `Residue-fixed:` row stayed OPEN. A PR that waits longer than this many creations is still
   lost; `tools/residue-promises.mjs` reads the same depth and reports it as `dropped`. */
export const MERGED_SCAN = 200;
export const KODIAK_IDLE_MIN = 20;
/* The birds whose pane sits in this machine's herdr. A bird on another host, a person, the walker
   itself and an agent of another vendor are outside the set, so no merge ever prompts them. */
export { RIG_BIRDS };
/* The board names an author note may address. A note needs no pane read (the board nudge wakes the
   pane), so a bird on another host is inside this set even though no merge wake reaches it. */
export { NOTE_BIRDS };
/* THE BRANCH SUFFIX NAMES THE SESSION; THE TRAILER NAMES ONLY THE BIRD. Two sessions share one bird
   name: `crane` and `crane-sonnet` both sign `Fleet-Session: Crane`. So a note for a `-cr1` branch went
   to @crane, and crane-sonnet never heard of its own merge (#11149) or its own red (#11165). The roster
   gives each session a 3-character suffix (CLAUDE.md §👥.0, §👥.1), and the suffix is the one piece of
   self-applied evidence that tells the two apart. Measured 2026-12-02 over the newest 300 PRs: each
   suffix below carried its session's trailer or its bird's trailer, never another bird's.
   An unknown suffix falls back to the trailer. The names are herdr pane names and board names. */
export { SUFFIX_BIRDS };
/* The junior cap (Kestrel decision #11320, from an owner directive relayed in #11319): a junior
   sonnet session holds at most ONE open PR, and a draft counts. The walker enforces the part it
   owns: it never undrafts a junior's draft while another open PR of that junior is out of draft. The
   suffixes are the roster's (SUFFIX_BIRDS); a branch with no known junior suffix is not capped. */
export { JUNIOR_SUFFIXES };
export function juniorSuffix(branch) {
  const m = /-([a-z0-9]{3})$/.exec(String(branch || ''));
  return m && JUNIOR_SUFFIXES.includes(m[1]) ? m[1] : null;
}
/* The session a PR belongs to: its branch suffix when the roster knows it, else its trailer. */
export function prBird(branch, body) {
  const m = /-([a-z0-9]{3})$/.exec(String(branch || ''));
  if (m && Object.hasOwn(SUFFIX_BIRDS, m[1])) return SUFFIX_BIRDS[m[1]];
  return trailerBird(body);
}
/* The alert kinds that end in "a coder owns it": the walker can do no more, so the author hears of it. */
export const OWNER_KINDS = ['red', 'cancelled', 'dequeued', 'hand-rebase', 'junior-cap'];
export const WAKE_IDLE_MIN = 20;
/* A merge this pass first sees after more than this many minutes wakes nobody, so a first run, or a
   walker that was down for a night, does not prompt the fleet about old merges. */
export const WAKE_FRESH_MIN = 120;
const WAKE_THREAD = '8';
/* Mergify's default `queue_branch_prefix`. `.mergify.yml` leaves the key unset, so the two agree. */
export const QUEUE_BRANCH_PREFIX = 'mergify/merge-queue/';
export const STALE_PENDING_MIN = 180;
export const MAX_RERUNS_PER_SHA = 1;
export const HOLD_LABEL = 'do-not-merge';
/* A PR FROM A FORK IS NOT THE WALKER'S (Kestrel #33698). A person must read its code first, so the
   walker only names it on the page. `isOutside` fails closed: a PR whose `isCrossRepository` GitHub did
   not send is outside, because an unread field is not a `false`.
   ONE EXCEPTION (Tern #33705): a label on a head with no `outside-read` status is old, so the walker
   takes it off. That is only for order. The queue wants the status itself (`.mergify.yml`), and
   `tools/outside-read.mjs` writes both. */
export const OUTSIDE_LABEL = 'outside-reviewed';
export const OUTSIDE_STATUS = 'outside-read';
export const OUTSIDE_WHY = 'outside, needs a reader';
export function isOutside(p) {
  return !p || p.isCrossRepository !== false;
}
/** Our own merges. Only the body of our own PR closes a row or wakes a bird. */
export const ownMerges = (merges) => (merges || []).filter((x) => !isOutside(x));
/* true or false from the combined status of a commit; null when nobody could read it. */
export function outsideRead(read) {
  try {
    const list = JSON.parse(read()).statuses;
    return Array.isArray(list) ? list.some((s) => s.context === OUTSIDE_STATUS && s.state === 'success') : null;
  } catch {
    return null;
  }
}
/* The `protect-main` required contexts, read 2026-10-31. A MIRROR, and a mirror lags: protection
   gained `secret-scan` and `test (py3.14)` between 2026-10-13 and 2026-10-31 while this list stood
   still, and nothing said so. Worse, the list was dead — `classify` substituted the REPORTED check
   names in the degraded path, so the one thing the old comment promised (naming a context that never
   arrived) was the one thing it could not do. Two mechanisms keep it honest now: the degraded path
   UNIONS this list with the reported checks, and `fallbackDrift` names the difference on every pass
   where the ruleset DOES read. `local-steps` joined protection on 2026-11-18 (owner order). */
export const FALLBACK_REQUIRED = [
  'biome',
  'browser-gates',
  'local-steps',
  'mutation (diff-scoped)',
  'no-network',
  'secret-scan',
  'stale-file',
  'test',
  'test (py3.12)',
  'test (py3.13)',
  'test (py3.14)',
  'typecheck'
];

/* ── pure core ─────────────────────────────────────────────────────────────────────────────────
   pr: { number, isDraft, mergeState, labels, checks:[{name,bucket,link}], readable, headSha, updatedAtMs, branch }
   required: [context] from the ruleset, [] when unreadable. fallback stands in for the ruleset ONLY
   when it is unreadable, and even then it only ADDS to the reported names. */
/* §∅ — A STAMP THAT DID NOT PARSE IS `null`, NEVER 0. `Date.parse` answers NaN on a stamp it cannot
   read, and `NaN || 0` is epoch zero: the OLDEST possible update. Measured 2026-11-22 against the code
   this replaces — an unparseable `updatedAt` planned `merge` with "Kodiak quiet 29922480 min", so the
   `KODIAK_IDLE_MIN` wait that lets the queue bot act first was skipped whole. This tests PARSEABILITY
   and not plausibility: a literal numeric 0 would still read as 1970, GitHub sends no such stamp, and
   a floor nobody measured is not invented here. */
export function stampMs(raw) {
  if (raw === null || raw === undefined) return null;
  const ms = typeof raw === 'number' ? raw : Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}

/** The newest readable `mergedAt`, or null. An unreadable stamp is absent, never epoch 0, and an
    empty or all-unreadable list is null, so `plan` reads "main moved at an unknown time" (∅ rule). */
export function newestMergeMs(merges) {
  const ms = (merges || []).map((x) => stampMs(x && x.mergedAt)).filter((v) => v !== null);
  return ms.length ? Math.max(...ms) : null;
}

/** The `window` newest merges by `mergedAt`, newest first, from a list in any order (WK-1). An
    unreadable stamp cannot be ranked, so it sorts after every readable one and is never epoch 0. A
    tie on the stamp falls back to the higher number, so the order is total. */
export function newestMerges(list, window = MERGED_WINDOW) {
  const rank = (x) => stampMs(x && x.mergedAt);
  return [...(list || [])]
    .sort((a, b) => {
      const ra = rank(a),
        rb = rank(b);
      if (ra === null || rb === null) return ra === rb ? (b && b.number) - (a && a.number) : ra === null ? 1 : -1;
      return rb - ra || (b && b.number) - (a && a.number);
    })
    .slice(0, window);
}

export function classify(pr, required, fallback = FALLBACK_REQUIRED) {
  const base = {
    number: pr.number,
    draft: !!pr.isDraft,
    headSha: pr.headSha,
    branch: pr.branch,
    bird: pr.bird ?? null,
    updatedAtMs: stampMs(pr.updatedAtMs),
    behind: pr.mergeState === 'BEHIND',
    dirty: pr.mergeState === 'DIRTY',
    failed: [],
    cancelled: [],
    runIds: [],
    queueTitle: pr.queueTitle ?? null
  };
  /* Before the hold: a held PR still gets `update` and `rebase`. No bird owns the PR, whatever its text says. */
  if (pr.outside) return { ...base, bird: null, state: 'outside', why: OUTSIDE_WHY, staleLabel: (pr.labels || []).includes(OUTSIDE_LABEL) && pr.outsideRead === false };
  if ((pr.labels || []).includes(HOLD_LABEL)) return { ...base, state: 'held', why: `${HOLD_LABEL} label` };
  if (pr.readable === false) return { ...base, state: 'unknown', why: 'checks unreadable (API error) — not an empty list' };
  if (pr.mergeState === 'DIRTY') return { ...base, state: 'conflict', why: 'conflicts with main' };
  const checks = pr.checks || [];
  const ruleset = (required || []).length > 0;
  /* Fail closed in BOTH directions when the ruleset does not read. Every reported check counts, so
     an advisory red blocks; and the mirror adds the contexts that never arrived, which a set built
     from the report alone cannot see — an absent required check leaves no name to miss. */
  const req = ruleset ? new Set(required) : new Set([...(fallback || []), ...checks.map((c) => c.name)]);
  const isReq = (c) => req.has(c.name);
  const failed = checks.filter((c) => c.bucket === 'fail' && isReq(c));
  if (failed.length) {
    const runIds = [...new Set(failed.map((c) => runIdOf(c.link)).filter(Boolean))];
    return {
      ...base,
      state: 'red',
      failed: failed.map((c) => c.name),
      runIds,
      why: `required red: ${failed.map((c) => c.name).join(', ')}${ruleset ? '' : ' (ruleset unreadable — every check counts)'}`
    };
  }
  /* 🔴 A CANCELLED REQUIRED CHECK USED TO READ AS GREEN TO THE TOOL THAT ACTS. `gh pr checks` puts
     it in bucket `cancel`, which is neither `fail` nor `pending`, and the context DID report, so
     `unreported` below cannot see it either: every rung fell through and the PR classified `green`.
     This tool then UNDRAFTS it and merges it once Kodiak is idle, while nothing re-runs a cancelled
     run, so the required context never becomes a success and the merge waits on it forever.
     `classify` in `tools/queue-doctor.mjs` has held this rung since 2026-10-19 (#3688: `biome` and
     `typecheck` cancelled by a supersede-on-push group, seven other workflows green on the same
     head). The rung sat in the tool that only REPORTS and was absent from the one that ACTS. It
     ranks below `red`, because a red is a code question and a cancellation is a queue question. */
  const cancelled = checks.filter((c) => c.bucket === 'cancel' && isReq(c));
  if (cancelled.length) {
    return {
      ...base,
      state: 'cancelled',
      cancelled: cancelled.map((c) => c.name),
      runIds: [...new Set(cancelled.map((c) => runIdOf(c.link)).filter(Boolean))],
      why: `required cancelled: ${cancelled.map((c) => c.name).join(', ')} — terminal, so nothing re-runs them`
    };
  }
  const pending = checks.filter((c) => c.bucket === 'pending');
  const reqPending = pending.filter(isReq);
  const seen = new Set(checks.map((c) => c.name));
  const unreported = [...req].filter((n) => !seen.has(n));
  if (reqPending.length) return { ...base, state: 'pending', why: `${reqPending.length} required running` };
  if (unreported.length && pending.length) return { ...base, state: 'pending', why: `required not yet reported: ${unreported.join(', ')}` };
  if (unreported.length) return { ...base, state: 'stuck', why: `required never reported: ${unreported.join(', ')}` };
  /* An empty check list over an empty required set examined NOTHING, and `unreported` cannot see it: no
     name is required, so none is missing (Tern batch 104 A3). */
  if (checks.length === 0 && req.size === 0) return { ...base, state: 'stuck', why: 'no check reported and no required set — nothing was examined' };
  if (pr.mergeState === 'UNKNOWN') return { ...base, state: 'unknown', why: 'GitHub still computing mergeability' };
  return { ...base, state: 'green', why: base.behind ? 'green, behind main' : 'green, current' };
}

/* The mirror's tripwire. `missing` is what protection requires and the mirror omits — the lag that
   made this row. `extra` is what the mirror still names after protection dropped it, which strands a
   degraded pass on a context that can never arrive. An unreadable ruleset judges nothing: `[]` is
   absence, not an empty required set, so it reports `readable: false` rather than eleven `extra`. */
export function fallbackDrift(required, fallback = FALLBACK_REQUIRED) {
  const live = new Set(required || []);
  const mirror = new Set(fallback || []);
  if (live.size === 0) return { readable: false, missing: [], extra: [] };
  return { readable: true, missing: [...live].filter((c) => !mirror.has(c)).sort(), extra: [...mirror].filter((c) => !live.has(c)).sort() };
}

export function runIdOf(link) {
  const m = /\/actions\/runs\/(\d+)/.exec(link || '');
  return m ? m[1] : null;
}

/* state: { reruns:{sha:n}, rebased:{sha:'pushed:<sha>'|'stopped'|'dirty'|…}, firstPending:{number:ms} }
   ctx:   { nowMs, mainMovedAtMs, cap, queueBot?, strict? }  queueBot: 'kodiak' | 'none' | 'unknown'; absent reads 'kodiak'
          strict: the ruleset's `strict_required_status_checks_policy`; only `false` turns it off, so an
          absent or unreadable value keeps the old behaviour */
/* One rebase per head SHA; a head that already stopped once is a coder's, named by the step. */
/* The title of the `Mergify Merge Queue` check run says that Mergify threw the PR out of the queue. */
/* Requeues per head for a walker regen PR. A coder's PR gets one; see the header. */
export const REGEN_REQUEUES_PER_HEAD = 3;

/* A requeue sent while the title reads `Checks aborted` is a PROBE. Mergify posts that title while it
   still bisects a failed batch and the PR is still queued, so the comment gets "already queued" and the
   one requeue per head is spent for nothing (#6233, 2026-11-29: sent 23:18Z, Mergify dequeued the PR
   at 23:24Z, the PR then held a pool slot for two days). A probe never counts against the budget; it
   is rate-limited and capped per head instead. */
export const REQUEUE_PROBE_MIN = 10;
export const REQUEUE_PROBES_PER_HEAD = 6;

/* Only `Dequeued` says the PR has left the queue. */
export function mergifyDequeuedFinal(title) {
  return /^Dequeued\b/.test(String(title || ''));
}

export function mergifyDequeued(title) {
  return /^(Dequeued|Checks aborted)\b/.test(String(title || ''));
}

/* ONE REBASE PER PASS. `rebase-safe --earn` can run the full suite through verify-fixtures (measured
   ~8 min on 2026-11; over 20 min under load on 2026-12-22), and the unit's TimeoutStartSec is 20 min,
   so two earns in one pass could kill the pass mid-push. The earn step has its own limit,
   `REBASE_LIMIT_S`. A second conflicting PR is left unplanned, not marked: `state.rebased` stays empty for its
   head, so the next pass (90 s on) plans it. */
function planRebase(r, state, actions, alerts, why) {
  const st = (state.rebased || {})[r.headSha];
  if (!st && actions.some((a) => a.op === 'rebase')) return;
  if (!st) actions.push({ op: 'rebase', number: r.number, headSha: r.headSha, branch: r.branch, why });
  else alerts.push({ number: r.number, kind: 'hand-rebase', why: `rebase ${st} on ${String(r.headSha).slice(0, 9)} — rebase by hand` });
}

export function plan(classified, state, ctx) {
  const cap = ctx.cap || CAP;
  const now = ctx.nowMs;
  const idleMs = KODIAK_IDLE_MIN * 60000;
  const actions = [];
  const alerts = [];
  const kodiakRuns = (ctx.queueBot ?? 'kodiak') === 'kodiak';
  /* An outside PR leaves here, before each test of a branch name: it holds no pool slot. */
  for (const r of classified) {
    if (r.state !== 'outside') continue;
    alerts.push({ number: r.number, kind: 'outside', why: r.why });
    if (r.staleLabel) actions.push({ op: 'unlabel', number: r.number, headSha: r.headSha, why: 'no reader has read the newest commit' });
  }
  const rows = classified.filter((r) => r.state !== 'outside' && !String(r.branch || '').startsWith(QUEUE_BRANCH_PREFIX)).sort((a, b) => a.number - b.number);
  let nonDraft = rows.filter((r) => !r.draft).length;
  const readiedJunior = new Set(); // a junior readied THIS pass counts against its cap at once

  for (const r of rows) {
    if (r.state === 'held') {
      /* The one thing a hold permits: keep the branch current, so the owner's merge is one click. A
         held PR BEHIND main gets `update`. A held PR that CONFLICTS gets the same once-per-head rebase
         as an unheld one, because update-branch cannot merge a conflict (owner, 2026-11-02: "Fix
         walker. Everything is idle" — three held PRs sat DIRTY with no action). A rebase moves no
         label and merges nothing, so the hold still decides the landing. */
      /* A held DRAFT is not updated: no merge button is live on a draft, so keeping it current buys the
         owner nothing, and each update re-ran the full CI (#4783 took 35 merges of main in one day). It
         is updated on the first pass after it leaves draft. */
      /* The update exists only because a strict ruleset blocks a BEHIND merge. The Mergify cutover
         turned strict off (owner, 2026-11-18), so a held PR BEHIND main is mergeable as it stands, and
         an update would only re-run the full CI. Only an explicit `strict: false` skips it. */
      if (r.behind && !r.draft && ctx.strict !== false && !actions.some((a) => a.op === 'update'))
        actions.push({ op: 'update', number: r.number, why: 'held, behind main — updated so the owner can merge' });
      else if (r.dirty) planRebase(r, state, actions, alerts, 'held, conflicts with main — rebase-safe once so the owner can merge');
      continue;
    }
    if (r.state === 'green' && r.draft) {
      /* A head the walker returned to draft stays there until a coder pushes a new head. */
      if ((state.drafted || {})[r.headSha]) continue;
      const jr = juniorSuffix(r.branch);
      const other = jr ? rows.find((o) => o.number !== r.number && !o.draft && juniorSuffix(o.branch) === jr) : null;
      if (other || (jr && readiedJunior.has(jr))) {
        alerts.push({
          number: r.number,
          kind: 'junior-cap',
          why: `green draft, but junior -${jr} already holds ${other ? `#${other.number}` : 'a PR readied this pass'} out of draft (cap 1, #11320)`
        });
        continue;
      }
      if (nonDraft < cap) {
        actions.push({ op: 'ready', number: r.number, why: `green draft, pool ${nonDraft}/${cap}` });
        nonDraft++;
        if (jr) readiedJunior.add(jr);
      } else alerts.push({ number: r.number, kind: 'waiting-for-slot', why: `green draft, pool ${nonDraft}/${cap}` });
      continue;
    }
    if (r.state === 'red') {
      const n = (state.reruns || {})[r.headSha] || 0;
      if (n < MAX_RERUNS_PER_SHA && r.runIds.length)
        actions.push({ op: 'rerun', number: r.number, headSha: r.headSha, runIds: r.runIds, why: `required red (${r.failed.join(', ')}), rerun ${n + 1}/${MAX_RERUNS_PER_SHA}` });
      else alerts.push({ number: r.number, kind: 'red', why: `${r.failed.join(', ')} red after ${n} rerun(s) — a coder owns it` });
      continue;
    }
    if (r.state === 'cancelled') {
      /* A FULL re-run, never `--failed`: a cancelled run's jobs conclude `cancelled`, not `failure`,
         so `gh run rerun --failed` would re-run nothing and the walker would report an action that
         changed the PR not at all. Measured 2026-11-02 over the five most recent cancelled runs in
         this repo: FOUR carried zero jobs concluding `failure` (3 cancelled · 1 cancelled + 1 success
         · 5 + 2 · 1 + 6), and only one had a single failed job beside seven cancelled ones.
         The per-head counter is shared with the red rerun above on purpose. The bound is re-runs per
         HEAD, so a cancellation followed by a red cannot spin one head twice. */
      const n = (state.reruns || {})[r.headSha] || 0;
      if (n < MAX_RERUNS_PER_SHA && r.runIds.length)
        actions.push({ op: 'rerun-all', number: r.number, headSha: r.headSha, runIds: r.runIds, why: `required cancelled (${r.cancelled.join(', ')}), full rerun ${n + 1}/${MAX_RERUNS_PER_SHA}` });
      else alerts.push({ number: r.number, kind: 'cancelled', why: `${r.cancelled.join(', ')} cancelled${r.runIds.length ? ` after ${n} rerun(s)` : ' with no run id to re-run'} — a coder owns it` });
      continue;
    }
    if (r.state === 'conflict') {
      planRebase(r, state, actions, alerts, 'conflicts with main — rebase-safe once');
      continue;
    }
    if (r.state === 'stuck') {
      alerts.push({ number: r.number, kind: 'stuck', why: r.why });
      continue;
    }
    if (r.state === 'pending') {
      const since = (state.firstPending || {})[r.number];
      if (since && now - since > STALE_PENDING_MIN * 60000) alerts.push({ number: r.number, kind: 'stale-pending', why: `required check pending ${Math.round((now - since) / 60000)} min` });
      continue;
    }
    if (r.state === 'green' && !r.draft) {
      if (!kodiakRuns) {
        if (ctx.queueBot === 'none' && mergifyDequeued(r.queueTitle)) {
          const n = (state.requeued || {})[r.headSha] || 0;
          const regen = String(r.branch || '').startsWith(REGEN_BRANCH_PREFIX);
          const cap = regen ? REGEN_REQUEUES_PER_HEAD : 1;
          const final = mergifyDequeuedFinal(r.queueTitle);
          if (!final) {
            const pr = (state.probed || {})[r.headSha] || { n: 0, at: 0 };
            if (pr.n < REQUEUE_PROBES_PER_HEAD && now - pr.at >= REQUEUE_PROBE_MIN * 60000)
              actions.push({
                op: 'requeue',
                number: r.number,
                headSha: r.headSha,
                counts: false,
                why: `Mergify reads "${r.queueTitle}", not yet Dequeued — a probe that spends no requeue (${pr.n + 1} of ${REQUEUE_PROBES_PER_HEAD})`
              });
          } else if (n < cap)
            actions.push({ op: 'requeue', number: r.number, headSha: r.headSha, why: `green, Mergify reads "${r.queueTitle}"${regen ? ` (walker regen PR, requeue ${n + 1} of ${cap})` : ''}` });
          else {
            /* No requeue left. The PR holds a pool slot and Mergify will not take it, so it goes back
               to draft with one alert and the slot frees. A new head resets every counter. */
            const h = String(r.headSha).slice(0, 9);
            const why = regen
              ? `Mergify dequeued walker regen head ${h} ${cap + 1} times — no coder owns it; close it and the walker builds the next main`
              : `Mergify dequeued head ${h} again after a requeue — a coder owns it`;
            if (!(state.drafted || {})[r.headSha]) {
              actions.push({ op: 'draft', number: r.number, headSha: r.headSha, why: 'Mergify dequeued it and no requeue is left — back to draft so its pool slot frees' });
              nonDraft--;
            }
            alerts.push({ number: r.number, kind: 'dequeued', why });
          }
        }
        continue;
      }
      /* §∅ + §4c: AN UNREADABLE UPDATE STAMP CANNOT SAY THE QUEUE WENT QUIET, so this refuses and
         names it. A non-finite stamp reaching `|| 0` here read as an update in 1970, which passes every
         quiet test by about 57 years: measured 2026-11-22, the plan was `merge` at "Kodiak quiet
         29922480 min", with the idle wait skipped whole. */
      if (!Number.isFinite(r.updatedAtMs)) {
        alerts.push({ number: r.number, kind: 'stamp-unreadable', why: 'the updatedAt stamp did not parse, so no quiet window can be measured — a coder owns it' });
        continue;
      }
      /* §∅ — AN ABSENT MAIN-MOVE ADDS NO CONSTRAINT, and it must not read as a measured zero.
         The producer sends a finite ms, or 0 for a window that holds no merge. A caller that omits
         the field says "I did not look", which is the same absence. Either reading starts the quiet
         window at the PR's own update, so the ternary states the absence instead of fabricating 1970. */
      const mainMoved = Number.isFinite(ctx.mainMovedAtMs) ? ctx.mainMovedAtMs : null;
      const quietSince = mainMoved === null ? r.updatedAtMs : Math.max(r.updatedAtMs, mainMoved);
      const quiet = now - quietSince > idleMs;
      if (!quiet) continue;
      const mins = Math.round((now - quietSince) / 60000);
      if (r.behind) {
        if (!actions.some((a) => a.op === 'update')) actions.push({ op: 'update', number: r.number, why: `green, behind, Kodiak quiet ${mins} min` });
      } else if (!actions.some((a) => a.op === 'merge')) actions.push({ op: 'merge', number: r.number, headSha: r.headSha, why: `green, current, Kodiak quiet ${mins} min` });
    }
  }
  return { actions, alerts, nonDraft, cap };
}

/* ── I/O ────────────────────────────────────────────────────────────────────────────────────── */
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const gh = (args, opts) => sh('gh', args, opts);

const liveRules = () => {
  const repo = gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();
  return JSON.parse(gh(['api', `repos/${repo}/rules/branches/main`]));
};

export function requiredContexts(rules = liveRules) {
  try {
    return requiredChecks(rules()).contexts;
  } catch {
    return [];
  }
}

/* true or false from the ruleset; null when unreadable, which plan() reads as strict. */
export function strictPolicy(rules = liveRules) {
  try {
    return requiredChecks(rules()).strict;
  } catch {
    return null;
  }
}

export function snapshot() {
  const list = JSON.parse(gh(['pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number,isDraft,mergeStateStatus,labels,headRefOid,headRefName,updatedAt,title,body,isCrossRepository']));
  const prs = list.map((p) => {
    let checks = [];
    let readable = true;
    try {
      checks = JSON.parse(gh(['pr', 'checks', String(p.number), '--json', 'name,bucket,link']));
    } catch (e) {
      /* non-zero exit with parseable stdout is a verdict (a red check); no stdout is an API error */
      try {
        checks = JSON.parse(String(e.stdout || ''));
      } catch {
        checks = [];
        readable = false;
      }
    }
    return {
      number: p.number,
      title: p.title,
      isDraft: p.isDraft,
      mergeState: p.mergeStateStatus,
      labels: (p.labels || []).map((l) => l.name),
      headSha: p.headRefOid,
      branch: p.headRefName,
      outside: isOutside(p),
      outsideRead: isOutside(p) && (p.labels || []).some((l) => l.name === OUTSIDE_LABEL) ? outsideRead(() => gh(['api', `repos/{owner}/{repo}/commits/${p.headRefOid}/status?per_page=100`])) : null,
      bird: prBird(p.headRefName, p.body),
      updatedAtMs: stampMs(p.updatedAt),
      checks,
      readable,
      queueTitle: p.isDraft ? null : mergifyQueueTitle(p.headRefOid)
    };
  });
  let mainMovedAtMs = null;
  /* The newest `MERGED_WINDOW` merges carry the `Residue-fixed:` declarations; null (never []) when
     unreadable, so a failed read plans no closure instead of reading as "nothing merged". */
  let merged = null;
  let older = null;
  try {
    const all = JSON.parse(gh(['pr', 'list', '--state', 'merged', '--limit', String(MERGED_SCAN), '--json', 'number,body,mergedAt,headRefName,isCrossRepository']));
    mainMovedAtMs = newestMergeMs(all);
    const row = (x) => ({ number: x.number, body: x.body || '', branch: x.headRefName || '', mergedAtMs: stampMs(x.mergedAt) });
    const own = ownMerges(all);
    merged = newestMerges(own, MERGED_WINDOW).map(row);
    older = newestMerges(own, MERGED_SCAN).slice(MERGED_WINDOW).map(row); // for `mergesToClose` only: no wake may read an old merge
  } catch {
    mainMovedAtMs = null;
  }
  return { prs, required: requiredContexts(), mainMovedAtMs, merged, older, queueBot: queueBot(), strict: strictPolicy() };
}

/* Which bot merges: 'kodiak' while `.kodiak.toml` is on main, 'none' on a 404, 'unknown' on any
   other failure. Only 'kodiak' turns on the green-PR fallback, so an API error merges nothing.
   🔴 THIS CONFIG READ IS AN ERA MARKER, NOT A CLAIM ABOUT WHO MERGES, and the difference is what
   kept it honest through the Mergify cutover. `tools/queue-doctor.mjs` asked "does a bot drain here"
   of the same file and read an absent file as `false`, so it asserted a human merger over a repo four
   bot merges had just drained (fixed 2026-11-23 by reading the MERGER instead). The value here only
   NARROWS an action, and every action behind it carries its own per-PR evidence: the fallback merge
   needs an explicit 'kodiak', and the requeue path needs 'none' AND a `Mergify Merge Queue` check run
   whose title reads a dequeue. So the next cutover removes the evidence rather than inverting it —
   with no such check run the title reads null and `plan()` acts on nothing, which the suite pins.
   Read a config file for WHICH ERA this is; never for WHO acted. */
export function queueBotOf(read) {
  try {
    read();
    return 'kodiak';
  } catch (e) {
    return /HTTP 404/.test(String(e.stderr || e.message || '')) ? 'none' : 'unknown';
  }
}
/* The output title of the head's `Mergify Merge Queue` check run, or null when none reads. */
function mergifyQueueTitle(sha) {
  try {
    return gh(['api', `repos/{owner}/{repo}/commits/${sha}/check-runs?check_name=Mergify%20Merge%20Queue`, '--jq', '.check_runs[0].output.title // ""']).trim() || null;
  } catch {
    return null;
  }
}
function queueBot() {
  return queueBotOf(() => gh(['api', 'repos/{owner}/{repo}/contents/.kodiak.toml?ref=main', '--jq', '.sha']));
}

const STATE_DIR = path.join(homedir(), '.local', 'state', 'tepna', 'pr-walker');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
/* ONE LIVE PASS AT A TIME. systemd keeps one pass of the unit, but nothing stopped a pass by hand beside it
   (residue 2026-12-23-pr-walker-has-no-lock-against-a-second-live-pass). Both read one state file and act
   on one list of pull requests, so the second can undraft, rebase or push what the first is halfway through. */
const LOCK_FILE = path.join(STATE_DIR, 'live.lock');
export const LOCK_BUSY = 75;

/** True when this call can act: a live pass, a loop, or the restore of the worktree. In the order of the entry. */
export function needsLock(argv) {
  if (['--selftest', '--print-install', '--build-first'].some((f) => argv.includes(f))) return false;
  return argv.includes('--clean-worktree') || !argv.includes('--dry-run');
}

/**
 * Take the kernel lock on `file`, or say why not: `{ fd }`, or `{ code, why }` with code 75 for a lock that
 * another pass holds and 2 for a lock that could not be tried. `flock(1)` locks the open file that it gets as
 * descriptor 3, and this process shares that open file, so the lock lives as long as this process and no
 * longer. A killed pass thus leaves no stale lock. Node opens files close-on-exec: no child keeps the lock.
 * The limit of that: after a `kill -9` of a pass by hand, a git child that still runs works on with no lock.
 * systemd ends the whole control group, so a pass of the timer has no such child.
 */
export function takeLock(file, note, flockBin = 'flock') {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, 'a');
  const r = spawnSync(flockBin, ['-n', '-E', String(LOCK_BUSY), '3'], { stdio: ['ignore', 'ignore', 'pipe', fd], encoding: 'utf8', timeout: 20000 });
  if (r.status === 0) {
    ftruncateSync(fd);
    writeSync(fd, `${note}\n`);
    return { fd };
  }
  closeSync(fd);
  if (r.status === LOCK_BUSY) return { code: LOCK_BUSY, why: `another live pass holds ${file} (${readFileSync(file, 'utf8').trim() || 'it left no note'})` };
  const cause = r.error?.message || (r.stderr || '').trim() || `flock ended with ${r.status ?? r.signal}`;
  return { code: 2, why: `the lock ${file} could not be tried: ${cause}` };
}

const BOARD_DIR = path.join(homedir(), '.local', 'share', 'tepna', 'board');

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { reruns: {}, rebased: {}, firstPending: {}, requeued: {}, probed: {}, drafted: {} };
  }
}
function saveState(s) {
  mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 1));
  renameSync(tmp, STATE_FILE);
}

/* The rebase runs in a worktree the walker OWNS (`--worktree`), never in a bird's checkout. rebase-safe
   refuses a dirty tree and stops on a source conflict; both leave the branch untouched upstream.
   DETACHED, never `checkout -B <branch>`: git refuses a branch name another worktree holds (rc 128,
   "already used by worktree"), and the owning bird holds the worktree for every PR under active work.
   Measured 2026-11-02 (board #2901): #4233, #4242 and #4245 each alerted `rebase-safe stopped` when
   rebase-safe had never run. A detached HEAD needs no branch name, and the push names the ref. */
/* 🔴 THE FIRST LINE WAS FETCH NOISE. `rebase-safe` fetches before it rebases, and git writes that
   fetch's progress to stderr, so the first line of a stopped rebase read `From https://github.com/…`
   and the reason sat further down, unread. Measured 2026-11-16 (board #6786, #6787): #5132 at 04:50Z
   and #5126 at 01:15Z both recorded only that line. A `✕` line is the tool's own verdict and wins;
   otherwise the first line that is not fetch progress. */
const FETCH_NOISE = [/^From \S+$/, /^\* (branch|\[new )/, /^\+?\s*[0-9a-f]{7,}\.{2,3}[0-9a-f]{7,}\s/, /^\* \[/];
export function stepResult(step, e) {
  const lines = String((e && (e.stderr || e.message)) || (typeof e === 'string' ? e : ''))
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !FETCH_NOISE.some((re) => re.test(l)));
  const line = lines.find((l) => l.startsWith('✕')) || lines[0];
  return `stopped:${step}${line ? `: ${line.slice(0, 140)}` : ''}`;
}
/* ── THE WALKER'S OWN CHECKOUT MUST END EVERY PASS CLEAN ───────────────────────────────────────
   Measured 2026-11-05 (board #3656, #3659): `rebase-safe` REBUILDS the generated trees, so rebasing
   a branch that moves an inlined source leaves the rebuilt bundle dirty here. The old `finally` ran
   its detach inside a bare `catch {}`, so that failure was invisible, and the unit's own
   `ExecStartPre` detach then exited 1 on every later pass. 26 passes died in 36 minutes, no green
   draft was readied fleet-wide, and the pass that would have cleaned the tree was the pass that
   could not start.

   THE GENERATED SET IS ASKED FOR, NEVER GUESSED — `rebase-safe.generatedSet()` reads it from the
   builders that own it and returns null when any of them cannot answer. A null set, an untracked
   path, or any dirty path outside the set is somebody's work, so this REFUSES and names it rather
   than discarding it (CLAUDE.md §👥.2). A refusal leaves the walker down and says which path did
   it, which is the safe side of that trade.

   🔴 ONE READER OF THE WORD GENERATED, AND IT IS `rebase-safe.classify()`. Measured 2026-11-10:
   `generatedSet()` enumerates the bundles, the orchestrators, the analysis tools and the docs paths
   each builder names, and it holds NOTHING under `provenance/`, where `classify()` answers
   `generated` by a whole-prefix rule. So the rebase rebuilt `provenance/Integrator.json`, the
   membership test here read it as somebody's work, and 108 passes refused in one day while no green
   draft was readied fleet-wide. A set and a classifier are two readings of one word, and the
   classifier is the one the rebase itself used. It fails closed on a null set and on any path that
   traverses, which is what this test needs. */
/* ── A REFUSAL NAMES EVERY PATH THAT STILL BLOCKS THE STEP BESIDE IT ───────────────────────────
   Measured 2026-11-10 (row 2026-11-10-the-walker-precondition-names-one-of-the-three-paths-that-
   block-it): the unit journal carried 186 refusals in one day, and every one read `1 dirty path(s)
   outside the generated set: provenance/Integrator.json` while THREE paths held the tree. The other
   two sat inside the generated set, so the refusal left them dirty and named neither, and the
   `git checkout --detach` beside the refusal aborted over all three. A reader who clears the one
   named path gets the same abort. So a refusal names BOTH partitions, and it says when it cut a
   list short. */
export function refusalMessage(kind, other, held, heldState) {
  const list = (rows) => {
    const names = rows
      .slice(0, 4)
      .map((r) => r.path)
      .join(', ');
    return rows.length > 4 ? `${names} (+${rows.length - 4} more)` : names;
  };
  const first = `refused: ${other.length} ${kind} path(s) outside the generated set: ${list(other)}`;
  if (!held.length) return first;
  return `${first}; ${held.length} generated path(s) stay dirty and ${heldState}: ${list(held)}`;
}

/* A NEW BUILD FILE IS REMOVED, NOT RESTORED (board #29729, 2026-12-27). The regeneration wrote the first
   five files of `docs/uploads/`. A plain `git status` gives a folder with no tracked file as ONE row,
   `?? docs/uploads/`, and no builder names a folder, so the step refused until a person moved the files.
   So the status names each file, and an untracked file goes when `build-docs` names that exact path: the
   next build writes it again. Each other untracked path is still refused, one under `provenance/` too,
   because the prefix rule is no proof that a builder made the file. */
const EACH_FILE = ['status', '--porcelain', '--untracked-files=all'];
const isNewBuildDoc = (r, generated) => r.code === '??' && r.path.startsWith('docs/') && generated.has(r.path);
export function cleanWorktree(g, generated) {
  const rows = String(g(...EACH_FILE) || '')
    .split('\n')
    .filter((l) => l.trim());
  if (!rows.length) return 'clean';
  if (!generated) return 'refused: the generated set is unreadable, so every dirty path reads as source';
  const unquote = (p) => (/^".*"$/.test(p) ? p.slice(1, -1) : p);
  const parsed = rows.map((l) => ({ code: l.slice(0, 2), path: unquote(l.slice(3).split(' -> ').pop().trim()) }));
  // A renamed path is not restorable by `git checkout --`, and an untracked one goes by the rule above only.
  const restorable = (r) => !r.code.includes('?') && !r.code.includes('R') && classifyPath(r.path, generated) === 'generated';
  const fresh = parsed.filter((r) => isNewBuildDoc(r, generated));
  const tracked = parsed.filter(restorable);
  const held = parsed.filter((r) => tracked.includes(r) || fresh.includes(r));
  const other = parsed.filter((r) => !held.includes(r));
  if (other.length) return refusalMessage('dirty', other, held, 'unrestored');
  if (tracked.length) g('checkout', '--', ...tracked.map((r) => r.path));
  if (fresh.length) g('clean', '-f', '-q', '--', ...fresh.map((r) => r.path));
  const left = String(g(...EACH_FILE) || '')
    .split('\n')
    .filter((l) => l.trim());
  if (left.length) return `still-dirty: ${left.length} path(s) survived the restore`;
  return `restored: ${tracked.length} generated path(s)${fresh.length ? `; removed: ${fresh.length} new build file(s) under docs/` : ''}`;
}

/* The message is the bird's own PR history, so it says what moved and why. */
const REBUILD_COMMIT_MSG =
  'build: rebuild the generated trees this rebase auto-resolved\n\n' +
  'rebase-safe resolved every conflicting generated path to the base, then rebuilt each\n' +
  'one from source. The rebuild is no part of the rebased commits, so this commit carries\n' +
  'the provenance fragments and fixtures it moved. The build outputs stay with the\n' +
  'regeneration PR, so the checkout restored them.\n';

/* ── THE REBUILD MUST RIDE THE PUSH ────────────────────────────────────────────────────────────
   Measured 2026-11-04 (#4369): `rebase-safe` resolves a conflict in a GENERATED path to the base,
   rebuilds every generated tree from source, and then PRINTS a `git commit --amend` line. It commits
   nothing. The pass pushed the rebase without the rebuild, so `OverDex.html` reached the branch
   carrying the base bytes while the four other carriers of the same source read the change. The
   bird's own PR then reds `build:check` for a resolution the bird never made.

   The partition is cleanWorktree's: `generatedSet()` names the rebuilt paths, and a dirty path
   outside that set is somebody's work. An untracked path IS committed here, because a rebuild adds a
   generated file and nothing restores one — which is why cleanWorktree refuses the same shape. A
   rename still refuses: no rebuild renames. A refusal returns before the push, so the branch stays
   as the bird left it.

   🔴 A BUILD OUTPUT DOES NOT RIDE. Since 2026-11-18 an author PR carries none, and pr-compliance check
   10 is blocking. Measured 2026-11-25 (#5797): the pass committed 22 generated paths at 13:02, the
   PR read red over 17 of them, and main's regeneration then put the branch in conflict again, so a
   second pass at 13:14 committed 6 more and a third at 13:57 committed 18. `rebuildAdvice` is the partition `rebase-safe` prints:
   provenance and the regen fixtures are committed, a build output is restored to HEAD, and an
   untracked one is removed because nothing restores it. A regeneration branch carries every path,
   because its whole content is build outputs. */
export const rebuildMayPush = (r) => /^(nothing-to-commit|committed|restored)/.test(r);
export function commitRebuild(g, generated, branch = '', msg = REBUILD_COMMIT_MSG) {
  const carryOutputs = String(branch).startsWith(REGEN_BRANCH_PREFIX);
  const dirty = () =>
    String(g(...EACH_FILE) || '')
      .split('\n')
      .filter((l) => l.trim());
  const rows = dirty();
  if (!rows.length) return 'nothing-to-commit';
  if (!generated) return 'refused: the generated set is unreadable, so every rebuilt path reads as source';
  const unquote = (q) => (/^".*"$/.test(q) ? q.slice(1, -1) : q);
  const parsed = rows.map((l) => ({ code: l.slice(0, 2), path: unquote(l.slice(3).split(' -> ').pop().trim()) }));
  const outside = (r) => r.code.includes('R') || classifyPath(r.path, generated) !== 'generated';
  const other = parsed.filter(outside);
  if (other.length)
    return refusalMessage(
      'rebuilt',
      other,
      parsed.filter((r) => !outside(r)),
      'uncommitted'
    );
  const paths = parsed.map((r) => r.path);
  const { outputs, carry } = carryOutputs ? { outputs: [], carry: paths } : rebuildAdvice(paths, generated);
  const untracked = new Set(parsed.filter((r) => r.code.includes('?')).map((r) => r.path));
  const tracked = outputs.filter((q) => !untracked.has(q));
  const added = outputs.filter((q) => untracked.has(q));
  if (tracked.length) g('checkout', 'HEAD', '--', ...tracked);
  if (added.length) g('clean', '-f', '-q', '--', ...added);
  if (carry.length) {
    g('add', '--', ...carry);
    g('commit', '-m', msg);
  }
  const left = dirty();
  if (left.length) return `still-dirty: ${left.length} path(s) survived the commit`;
  const tail = outputs.length ? `${outputs.length} build output(s) left to the regeneration PR` : '';
  if (!carry.length) return `restored: ${tail}`;
  return `committed: ${carry.length} generated path(s)${tail ? `; ${tail}` : ''}`;
}

/* ── A FRAGMENT THE REBASE RESOLVED TO MAIN LOSES THE BRANCH'S OWN OUTPUT HASH ──────────────────
   Measured 2026-12-03 (board #11879, #11883): `rebase-safe` resolves a conflict in
   `provenance/<App>.json` to the base copy and keeps main's record for every fixture both sides hold,
   leaving "the regen pass" to refresh it. The walker never ran that pass for a fragment, so the push
   carried main's `outputHash` over the branch's regenerated golden: five GATE B reds in one day, and
   #6812 lost its repair twice. WK-2 runs the node's own regenerator for every fragment the PR itself
   changed, commits what it rewrote, and pushes only when the provenance gate reads green. */
export const REGEN_NODES = ['CPAPDex', 'ECGDex', 'EEGDex', 'GlucoDex', 'HRVDex', 'Integrator', 'MotionDex', 'OxyDex', 'PpgDex', 'PulseDex'];
/** The nodes whose `provenance/<App>.json` the PR's own diff touched, sorted. A path that is no fragment of a
 *  node with a regenerator names nothing. */
export function regenNodesFor(paths) {
  const hit = new Set();
  for (const p of paths || []) {
    const m = /^provenance\/([^/]+)\.json$/.exec(String(p).trim());
    if (m && REGEN_NODES.includes(m[1])) hit.add(m[1]);
  }
  return [...hit].sort();
}
const REGEN_COMMIT_MSG = (nodes) =>
  `regen: refresh ${nodes.join(', ')} after the rebase kept main's provenance fragment\n\n` +
  "rebase-safe resolved each fragment above to the base copy, which holds main's outputHash for every\n" +
  "fixture both sides carry. The node's own regenerator re-ran on the rebased tree, so the fragment and\n" +
  "the fixtures read the branch's code again.\n";
/** Regenerate each node over the REBUILT tree, then gate it. Returns `regen-ok: …`, `regen-skipped: …` or a
 *  `stopped:` reason. It commits nothing and restores nothing: the gate reads the bundles and the ledger that
 *  `rebase-safe` just rebuilt. WK-2 ran it after `commitRebuild` had restored the bundles to main's bytes, so
 *  every PR that moved a spine source read GATE A drift and stopped (#6844, 2026-12-03; WK-3). */
export function regenAndGate(nodes, run) {
  if (!nodes.length) return 'regen-skipped: the PR changed no provenance fragment';
  for (const n of nodes) {
    try {
      run('node', ['tools/regen-goldens.mjs', '--node', n]);
    } catch (e) {
      return stepResult(`regen:${n}`, e);
    }
  }
  try {
    run('node', ['tests/verify-manifest.mjs']);
  } catch (e) {
    return stepResult('regen-gate', e);
  }
  return `regen-ok: ${nodes.join(', ')}`;
}

/* WLK-3 · THE REBASE HAS ITS OWN LIMIT, BELOW THE UNIT'S. Measured 2026-12-22 (board #19745): five
   passes in a row stopped on the unit's 20 min with `rebase-safe --earn` open, and a stopped pass
   reports nothing. `timeout` puts the command in its own process group and signals the group, so the
   suite below `verify-fixtures` stops with it. A stop reads as a `✕` line, which `stepResult` keeps. */
export const REBASE_LIMIT_S = 12 * 60;
export function runLimited(cmd, args, limitS, opts = {}) {
  try {
    return sh('timeout', ['--kill-after=5', String(limitS), cmd, ...args], opts);
  } catch (e) {
    if (e && (e.status === 124 || e.status === 137)) {
      const stop = new Error(`✕ TIME LIMIT — ${path.basename(String(args[0] || cmd))} did not end in ${limitS} s`);
      stop.stderr = stop.message;
      stop.timedOut = true;
      throw stop;
    }
    throw e;
  }
}

/* WLK-1 · the mark a head carries while its rebase runs. A pass that the unit stops leaves this mark,
   so the next pass alerts `hand-rebase` and does not start the same rebase again. */
export const REBASE_STARTED = 'started: the pass did not report an end';

function rebaseBranch(a, wt) {
  const g = (...args) => sh('git', args, { cwd: wt });
  if (!wt || !existsSync(path.join(wt, '.git'))) return 'no-worktree';
  if (g('status', '--porcelain').trim()) {
    const pre = cleanWorktree(g, generatedSet({ earn: true }));
    console.error(`pr-walker: this checkout was dirty before the pass — ${pre}`);
    if (!/^(clean|restored)/.test(pre)) return `dirty: ${pre}`;
  }
  if (!/^claude\//.test(a.branch || '')) return 'not-a-fleet-branch';
  let step = 'fetch';
  try {
    g('fetch', '-q', 'origin', 'main', a.branch);
    step = 'checkout';
    g('checkout', '-q', '--detach', `origin/${a.branch}`);
    if (g('rev-parse', 'HEAD').trim() !== a.headSha) return 'moved';
    const own = g('diff', '--name-only', `origin/main...origin/${a.branch}`).split('\n');
    step = 'rebase-safe';
    runLimited('node', ['tools/rebase-safe.mjs', '--earn'], REBASE_LIMIT_S, { cwd: wt });
    step = 'regen';
    const nodes = regenNodesFor(own);
    const rg = regenAndGate(nodes, (c, args) => sh(c, args, { cwd: wt }));
    console.error(`pr-walker: the regen this rebase owed — ${rg}`);
    if (rg.startsWith('stopped:')) return rg;
    step = 'rebuild-commit';
    const rb = commitRebuild(g, generatedSet({ earn: true }), a.branch, nodes.length ? REGEN_COMMIT_MSG(nodes) : REBUILD_COMMIT_MSG);
    console.error(`pr-walker: the rebuild this rebase owed — ${rb}`);
    if (!rebuildMayPush(rb)) return `stopped:rebuild-commit: ${rb}`;
    step = 'push';
    g('push', '-q', `--force-with-lease=${a.branch}:${a.headSha}`, 'origin', `HEAD:refs/heads/${a.branch}`);
    return `pushed:${g('rev-parse', 'HEAD').trim()}`;
  } catch (e) {
    try {
      g('rebase', '--abort');
    } catch {}
    return stepResult(step, e);
  } finally {
    /* REPORT, NEVER SWALLOW. Both halves below used to sit inside one bare `catch {}`. */
    let post = 'unexamined';
    try {
      post = cleanWorktree(g, generatedSet({ earn: true }));
    } catch (e) {
      post = stepResult('clean', e);
    }
    if (!/^clean/.test(post)) console.error(`pr-walker: this checkout after the pass — ${post}`);
    try {
      g('checkout', '-q', '--detach', 'origin/main');
    } catch (e) {
      console.error(`pr-walker: the detach to origin/main failed — ${stepResult('detach', e)}`);
    }
  }
}

/* The closure PR is built in the walker's OWN checkout, detached at origin/main, and the checkout is
   detached back to origin/main afterwards whatever happened — the rebase step's discipline. */
export function closureCommitMessage(changed, close) {
  const by = new Map(close.map((c) => [c.key, c.number]));
  return [
    `Close ${changed.length} residue row(s) that merged PRs declared fixed`,
    '',
    ...changed.map((k) => `- ${k}: fixed #${by.get(k)}`),
    '',
    'Fleet-Session: pr-walker (unattended, tools/pr-walker.mjs)'
  ].join('\n');
}
function closeResidue(close, wt, nowMs) {
  const g = (...args) => sh('git', args, { cwd: wt });
  if (!wt || !existsSync(path.join(wt, '.git'))) return { result: 'no-worktree', changed: [] };
  if (g('status', '--porcelain').trim()) return { result: 'dirty: the walker checkout was not clean', changed: [] };
  const branch = `${CLOSE_BRANCH_PREFIX}${close[0].number}-${nowMs.toString(36).slice(-5)}`;
  let step = 'fetch';
  try {
    g('fetch', '-q', 'origin', 'main');
    step = 'checkout';
    g('checkout', '-q', '--detach', 'origin/main');
    const file = path.join(wt, 'briefs', 'RESIDUE.md');
    const r = closeRowsText(readFileSync(file, 'utf8'), close);
    if (r.refused) return { result: `refused: ${r.refused}`, changed: [] };
    if (!r.changed.length) return { result: 'nothing-to-close', changed: [] };
    writeFileSync(file, r.text);
    step = 'commit';
    g('add', '--', 'briefs/RESIDUE.md');
    g('commit', '-q', '-m', closureCommitMessage(r.changed, close));
    step = 'push';
    g('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    step = 'pr';
    const title = `Close ${r.changed.length} residue row(s) that merged PRs declared fixed`;
    const url = gh(['pr', 'create', '--draft', '--base', 'main', '--head', branch, '--title', title, '--body', closureBody(r.changed, close)]).trim();
    return { result: `opened:${url.split('/').pop()}`, changed: r.changed };
  } catch (e) {
    return { result: stepResult(step, e), changed: [] };
  } finally {
    try {
      g('checkout', '-q', '--', 'briefs/RESIDUE.md');
    } catch {}
    try {
      g('checkout', '-q', '--detach', 'origin/main');
    } catch (e) {
      console.error(`pr-walker: the detach to origin/main failed — ${stepResult('detach', e)}`);
    }
  }
}

/* ── THE REGENERATION PASS (GENERATED-OUT-OF-PRS §5.3 stage 3) ─────────────────────────────────
   After a merge the walker builds `origin/main` in its OWN checkout. When a build output differs
   from the committed bytes, it opens ONE draft PR that carries only those paths, on a branch that
   starts with `REGEN_BRANCH_PREFIX`. `pr-compliance.mjs` exempts that branch from check 10, and
   `commit-shape.mjs` exempts the `regen:` subject that Kodiak's squash takes from the PR title.

   The partition is `isBuildOutput`: a generated path minus `provenance/**` and the regen fixtures.
   A dirty path outside it refuses the whole pass, with one exception below. An author commits each
   answer, so a build that moves an answer is a defect for a person to read, never a path to carry.

   THE IDENTITY OF THE CODE IS THE EXCEPTION (§6.4 step 4 of the same brief). `manifestHash` in a
   fragment and the `code` block in a fixture name the bundle, and no author decides them. So the pass
   also runs the regenerator of each node whose fragment moved. It then carries a fragment or a fixture
   that differs from the commit in those values only. Every other difference is an answer, and it refuses. */
export const REGEN_SUBJECT = 'regen: rebuild the build outputs that main left stale';
export const REGEN_STEPS = [['tools/build.mjs', '--all'], ['tools/build-docs.mjs'], ['tools/build-analysis.mjs'], ['tools/tools-index.mjs']];
/** A fragment with each identity value of its live records taken out. A `historical` record names the bundle
 *  that produced it, so its value stays in and a change to it counts. A value that is no 12-digit hash stays in. */
function maskFragment(text) {
  const mask = (r) => {
    if (r && typeof r === 'object' && !r.historical && /^[0-9a-f]{12}$/.test(r.manifestHash)) r.manifestHash = '-';
  };
  const frag = JSON.parse(text);
  mask(frag);
  for (const k of Object.keys(frag.fixtures || {})) mask(frag.fixtures[k]);
  return JSON.stringify(frag);
}
/** Is the difference between two texts of `p` the identity of the code only? `null` for a path that holds no
 *  identity value, `false` for a moved answer, an unreadable fragment or two equal texts. */
export function identityOnly(p, before, after) {
  const node = /^provenance\/([^/]+)\.json$/.exec(p);
  if (node ? !REGEN_NODES.includes(node[1]) : !/^uploads\/[^/]+\.json$/.test(p)) return null;
  if (before === after) return false;
  try {
    const mask = node ? maskFragment : ManifestGate.maskFixtureCode;
    return mask(before) === mask(after);
  } catch {
    return false;
  }
}
export function planRegen(porcelain, generated, identity = null) {
  const rows = String(porcelain || '')
    .split('\n')
    .filter((l) => l.trim());
  if (!rows.length) return { verdict: 'current', paths: [], other: [] };
  if (!generated) return { verdict: 'refused', paths: [], other: [], reason: 'the generated set is unreadable' };
  const unquote = (q) => (/^".*"$/.test(q) ? q.slice(1, -1) : q);
  const parsed = rows.map((l) => ({ code: l.slice(0, 2), path: unquote(l.slice(3).split(' -> ').pop().trim()) }));
  /* `identity` reads a modified path only: an added or a deleted fixture is an answer. A caller that gives
     no `identity` refuses every fragment and fixture. CI's build-first step is that caller. */
  const verdicts = new Map(identity ? parsed.filter((r) => r.code === ' M').map((r) => [r.path, identity(r.path)]) : []);
  const carry = (r) => !r.code.includes('R') && (isBuildOutput(r.path, generated) || verdicts.get(r.path) === true);
  const other = parsed.filter((r) => !carry(r)).map((r) => r.path);
  const paths = parsed.filter(carry).map((r) => r.path);
  const answers = other.filter((p) => verdicts.get(p) === false);
  if (answers.length) return { verdict: 'refused', paths, other, reason: `${answers.length} file(s) hold a moved answer, and an author regenerates it: ${answers.slice(0, 5).join(', ')}` };
  if (other.length) return { verdict: 'refused', paths, other, reason: `${other.length} dirty path(s) are no build output: ${other.slice(0, 5).join(', ')}` };
  return { verdict: 'stale', paths, other: [] };
}
export function regenBody(paths, mainSha) {
  return [
    `Rule 0: generated out of PRs regeneration pass → \`briefs/GENERATED-OUT-OF-PRS-2026-10-20-BRIEF.md\``,
    '',
    `The walker built \`origin/main\` at \`${String(mainSha).slice(0, 9)}\` in its own checkout.`,
    `${paths.length} build output(s) differ from the committed bytes, and this PR carries only those paths.`,
    'A source PR that merges after that commit is not in this PR. Its bundles wait for the next regeneration.',
    ...(paths.some((p) => /^(provenance|uploads)\//.test(p))
      ? ['', 'The fragments and the fixtures below moved in the identity of the code only. The regenerator of each node ran again, and no answer moved.']
      : []),
    '',
    ...paths.slice(0, 40).map((p) => `- \`${p}\``),
    ...(paths.length > 40 ? [`- and ${paths.length - 40} more`] : []),
    '',
    'Fleet-Session: pr-walker (unattended, tools/pr-walker.mjs)'
  ].join('\n');
}
/* CI BUILD-FIRST (GENERATED-OUT-OF-PRS §5.3 stage 1). A CI job runs `pr-walker.mjs --build-first`
   before any step that reads a built page. It runs the regeneration pass's own REGEN_STEPS in the
   checkout, so CI judges the same build the walker would commit. Then it reads the dirty set with
   planRegen. A moved build output is expected: the PR may leave its bundles out. A moved path that is
   NO build output means the PR omitted a fragment that only its author can write, such as
   `provenance/<App>.json` or a regen fixture, so the step refuses and names it. The exit code is the
   verdict: 0 judged and fine, 1 judged and refused, 2 could not judge. */
/** A PR may leave the identity of the code to the regeneration pass (GENERATED-OUT-OF-PRS §6.4 step 2).
 *  `head`, `base` and `built` are the three texts of one fragment; `computeHash` is the one of the built
 *  bundle; `committed(name)` says if an input is in the repository. Returns `{ text }`, the head's fragment
 *  with the built identity in it, or `{ why }`. It takes no answer on trust:
 *    · the build moved the bundle's hash only;
 *    · the change wrote no identity of its own, so each live hash is the base's or the built one;
 *    · each fixture that CI cannot run again was verified under this very `computeHash`. */
export function leaveIdentity(p, { head, base, built, computeHash, committed }) {
  if (identityOnly(p, head, built) !== true) return { why: 'the build moved more than the identity of the code' };
  if (base == null) return { why: 'the base of this change is unreadable' };
  let h = null;
  let b = null;
  let now = null;
  try {
    h = JSON.parse(head);
    b = JSON.parse(base);
    now = JSON.parse(built).manifestHash;
  } catch {
    return { why: 'a fragment is unreadable' };
  }
  if (h.manifestHash !== b.manifestHash) return { why: `the change wrote ${h.manifestHash}, and its build gives ${now}` };
  for (const [name, r] of Object.entries(h.fixtures || {})) {
    if (r.historical) continue;
    const was = b.fixtures && b.fixtures[name] ? b.fixtures[name].manifestHash : b.manifestHash;
    if (r.manifestHash !== was && r.manifestHash !== now) return { why: `${name} records ${r.manifestHash}, which is no build of the base or of this change` };
    const inputs = Array.isArray(r.inputs) ? r.inputs : [];
    const runs = inputs.length > 0 && inputs.every((i) => committed(i));
    if (!runs && (!computeHash || r.verifiedUnder !== computeHash)) return { why: `${name} has no run under this code, and CI cannot run it: use tools/verify-fixtures.mjs` };
    r.manifestHash = now;
  }
  h.manifestHash = now;
  return { text: `${JSON.stringify(h, null, 2)}\n` };
}
export function buildFirstVerdict(plan) {
  if (!plan) return { code: 2, line: 'build-first: ⏱ UNEXAMINED — the build failed before the dirty set was read' };
  if (plan.verdict === 'current') return { code: 0, line: 'build-first: every generated tree equals the committed bytes' };
  const id = plan.identity || [];
  if (plan.verdict === 'stale')
    return {
      code: 0,
      line: `build-first: built ${plan.paths.length} build output(s) this PR leaves to the regeneration PR${id.length ? `, with the identity of ${id.length} fragment(s): ${id.join(', ')}` : ''}`
    };
  if (plan.reason === 'the generated set is unreadable') return { code: 2, line: `build-first: ⏱ UNEXAMINED — ${plan.reason}` };
  return {
    code: 1,
    line: `build-first: REFUSED — the build moved ${plan.other.length} path(s) that are no build output, so the PR must carry them: ${plan.other.slice(0, 5).join(', ')}${plan.left ? ` · ${plan.left.slice(0, 5).join(' · ')}` : ''}`
  };
}
/* A path dirty BEFORE the build is the author's own uncommitted work, never a finding: a local
   `npm run check` runs over an edited tree. CI checks out a clean tree, so there this drops nothing. */
export function dropPreDirty(porcelain, before) {
  const pre = new Set(
    String(before || '')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => l.slice(3).split(' -> ').pop().trim())
  );
  return String(porcelain || '')
    .split('\n')
    .filter((l) => l.trim() && !pre.has(l.slice(3).split(' -> ').pop().trim()))
    .join('\n');
}
/** The commit that this change sits on: the merge base with `origin/main`, or the parent when HEAD is on main.
 *  A CI checkout of a pull request holds no `origin/main`. Its HEAD is the merge commit that GitHub makes, and the
 *  first parent of that commit is the base. A HEAD with one parent can have more commits below it, so it throws. */
export function changeBase(g) {
  const head = g('rev-parse', 'HEAD').trim();
  let mb = null;
  try {
    mb = g('merge-base', 'HEAD', 'origin/main').trim();
  } catch (e) {
    const parents = g('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(/\s+/).slice(1);
    if (parents.length !== 2) throw e;
    return parents[0];
  }
  return mb === head ? g('rev-parse', 'HEAD^1').trim() : mb;
}
/** Apply `leaveIdentity` to each refused fragment. Every one must pass, or the plan stays refused. The texts then
 *  go to disk, so each later step of the job reads one identity. Nothing commits them. */
async function leaveIdentityInTree(wt, plan) {
  const g = (...args) => sh('git', args, { cwd: wt });
  const at = (ref, p) => {
    try {
      return g('show', `${ref}:${p}`);
    } catch {
      return null;
    }
  };
  let base = null;
  try {
    base = changeBase(g);
  } catch {
    return { ...plan, left: ['the base of this change is unreadable'] };
  }
  const tracked = new Set(g('ls-files', '-z', 'uploads').split('\0'));
  const texts = [];
  const why = [];
  for (const p of plan.other) {
    const built = existsSync(path.join(wt, p)) ? readFileSync(path.join(wt, p), 'utf8') : null;
    const head = at('HEAD', p);
    if (identityOnly(p, String(head), String(built)) === null || head == null || built == null) {
      why.push(`${p}: no fragment of a node`);
      continue;
    }
    const bundle = JSON.parse(built).bundle;
    const computeHash = await ManifestGate.computeHashFromText(readFileSync(path.join(wt, bundle), 'utf8'));
    const r = leaveIdentity(p, { head, base: at(base, p), built, computeHash, committed: (i) => tracked.has(`uploads/${i}`) });
    if (r.why) why.push(`${p}: ${r.why}`);
    else texts.push([p, r.text]);
  }
  if (why.length) return { ...plan, left: why };
  for (const [p, t] of texts) writeFileSync(path.join(wt, p), t);
  return { verdict: 'stale', paths: plan.paths, other: [], identity: texts.map((t) => t[0]) };
}
async function buildFirst(wt) {
  let plan = null;
  try {
    const before = sh('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: wt });
    for (const s of REGEN_STEPS) sh(process.execPath, s, { cwd: wt, stdio: ['ignore', 'ignore', 'inherit'] });
    let generated = null;
    try {
      generated = generatedSet();
    } catch {
      generated = null;
    }
    plan = planRegen(dropPreDirty(sh('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: wt }), before), generated);
    if (generated && plan.verdict === 'refused') plan = await leaveIdentityInTree(wt, plan);
  } catch (e) {
    console.error(`build-first: ${String(e.message || e).split('\n')[0]}`);
  }
  return buildFirstVerdict(plan);
}
/** Build the checkout `wt`, regenerate each node whose fragment moved, and partition what is dirty. It
 *  commits nothing. `onStep` hears the name of each step, so a throw can name where it stopped. */
export function buildAndPlan(wt, onStep = () => {}) {
  const g = (...args) => sh('git', args, { cwd: wt });
  for (const s of REGEN_STEPS) {
    onStep(`build ${s[0]}`);
    sh(process.execPath, s, { cwd: wt, stdio: ['ignore', 'ignore', 'pipe'] });
  }
  /* Each fragment that the build moved names a node. Its regenerator writes the same identity into the
     fixtures. It also recomputes every answer, so an answer that `main` left stale shows here. */
  onStep('regenerate');
  const nodes = regenNodesFor(g('diff', '--name-only').split('\n'));
  const rg = nodes.length ? regenAndGate(nodes, (c, args) => sh(c, args, { cwd: wt })) : '';
  if (rg.startsWith('stopped')) return { verdict: 'stopped', paths: [], other: [], reason: rg };
  onStep('classify');
  let generated = null;
  try {
    generated = generatedSet();
  } catch {
    generated = null;
  }
  /* latin1 keeps one character for each byte, so no decode can make two different files equal. */
  const identity = (p) => identityOnly(p, sh('git', ['show', `HEAD:${p}`], { cwd: wt, encoding: 'latin1' }), readFileSync(path.join(wt, p), 'latin1'));
  return planRegen(g('status', '--porcelain', '--untracked-files=all'), generated, identity);
}
function regenerate(wt, nowMs) {
  const g = (...args) => sh('git', args, { cwd: wt });
  if (!wt || !existsSync(path.join(wt, '.git'))) return { result: 'no-worktree' };
  if (g('status', '--porcelain').trim()) return { result: 'dirty: the walker checkout was not clean' };
  let step = 'fetch';
  let sha = null;
  let plan = null;
  try {
    g('fetch', '-q', 'origin', 'main');
    step = 'checkout';
    g('checkout', '-q', '--detach', 'origin/main');
    sha = g('rev-parse', 'HEAD').trim();
    plan = buildAndPlan(wt, (name) => (step = name));
    if (plan.verdict === 'stopped') return { result: plan.reason, sha };
    if (plan.verdict === 'current') return { result: 'current', sha };
    if (plan.verdict === 'refused') return { result: `refused: ${plan.reason}`, sha };
    step = 'commit';
    g('add', '--', ...plan.paths);
    g('commit', '-q', '-m', `${REGEN_SUBJECT}\n\nFleet-Session: pr-walker (unattended, tools/pr-walker.mjs)`);
    const branch = `${REGEN_BRANCH_PREFIX}${sha.slice(0, 9)}-${nowMs.toString(36).slice(-5)}`;
    step = 'push';
    g('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    step = 'pr';
    const url = gh(['pr', 'create', '--draft', '--base', 'main', '--head', branch, '--title', REGEN_SUBJECT, '--body', regenBody(plan.paths, sha)]).trim();
    return { result: `opened:${url.split('/').pop()}`, sha };
  } catch (e) {
    return { result: stepResult(step, e), sha };
  } finally {
    try {
      g('checkout', '-q', '--detach', '-f', 'origin/main');
    } catch (e) {
      console.error(`pr-walker: the detach to origin/main failed — ${stepResult('detach', e)}`);
    }
    // A build adds an untracked output, and no checkout removes one. Remove only the paths the
    // plan named as build outputs, never a blanket clean.
    try {
      const left = String(g('status', '--porcelain', '--untracked-files=all') || '')
        .split('\n')
        .filter((l) => l.startsWith('??'))
        .map((l) => l.slice(3).trim());
      for (const p of left) if (plan?.paths.includes(p)) rmSync(path.join(wt, p), { force: true });
    } catch {}
  }
}

/* RB-1 · ONE REGENERATION PR PER WINDOW, NOT ONE PER SOURCE MERGE (owner decision, Kestrel #12492).
   Each regen PR takes a queue slot and a full CI run. Measured over the 300 merges of 2026-12-01 → 12-04:
   33 regen PRs, 11 per 100 merges, a median 77 min apart and a median 67 min from open to merge. The
   one-in-flight rule above already spaces them. A replay of those merge times under a minimum spacing
   from one opening to the next gave regens per 100 merges of 14.3 at 0 min, 9.0 at 120 min and 6.7 at
   180 min. The replay over-counts at 0 min (43 against the 33 that merged), so read it for the ratio.
   180 min halves the regen PRs. The price is staleness: main's built outputs lag its source for longer,
   by a modelled mean of about 100 min more. CI's build-first step judges every PR on a fresh build, so
   the price falls only on a local run that skips `build.mjs`. A `current` or failed pass opens nothing,
   so it starts no window. */
export const REGEN_WINDOW_MIN = 180;

/* A REGENERATION PR IS OLD WHEN A SOURCE PR MERGES AFTER ITS BUILD (Tern #27782 §4). Git reports no
   conflict, so main then holds bundles behind their ledgers. The page says it, and no decision moves.
   The merge of the regeneration PR moves main also, so the count leaves out each regeneration commit.
   `null` means that git gave no list, which is not a count of 0. */
export function laterMerges(run, from, to) {
  if (!from || !to) return null;
  try {
    const subjects = String(run('git', ['log', '--format=%s', `${from}..${to}`])).split('\n');
    return subjects.filter((s) => s && !s.startsWith(REGEN_SUBJECT)).length;
  } catch {
    return null;
  }
}
function regenAge(last, mainSha, later) {
  if (!last?.main || last.main === mainSha || later === 0) return '';
  const count = Number.isInteger(later) ? `${later} other commit(s) merged after it` : 'the commits after it could not be counted';
  return ` — the last build read main@${last.main.slice(0, 9)}, and ${count}: run \`node tools/build.mjs --all\` before you check a committed bundle`;
}

export function regenDecision({ mainSha, last, regenOpen, dryRun, nowMs = null, windowMin = REGEN_WINDOW_MIN, later = null }) {
  if (!mainSha) return { run: false, line: 'REGEN not planned: origin/main unreadable in the walker checkout' };
  if (last?.main === mainSha) {
    /* The sha stays recorded, so a stopped build does not re-run every pass. The outcome stays on the page
       until a later main is rebuilt: a result that opened no PR and was not `current` is a standing alert
       (Tern batch 104 A1). */
    const res = last.result;
    if (typeof res !== 'string' || /^(opened:|current$)/.test(res)) return { run: false, line: null };
    return { run: false, line: `ALERT regen: main@${mainSha.slice(0, 9)} was not rebuilt — ${res} — standing until a later main builds` };
  }
  if (regenOpen) return { run: false, line: `REGEN waits: walker regeneration PR #${regenOpen.number} is open${regenAge(last, mainSha, later)}` };
  /* An unread clock or an unrecorded opening starts no wait: the window only ever delays a build. */
  const since = Number.isFinite(nowMs) && Number.isFinite(last?.openedAt) ? (nowMs - last.openedAt) / 60000 : null;
  if (since !== null && since >= 0 && since < windowMin) {
    const next = new Date(last.openedAt + windowMin * 60000).toISOString().slice(11, 16);
    return { run: false, line: `REGEN waits: the last regeneration PR opened ${Math.round(since)} min ago — one per ${windowMin} min, next at ${next}Z${regenAge(last, mainSha, later)}` };
  }
  if (dryRun) return { run: false, line: `REGEN would build main@${mainSha.slice(0, 9)}` };
  return { run: true, line: null };
}

export function act(actions, state, opts) {
  const done = [];
  /* `opts.gh` stands in for the GitHub CLI in the selftest only. */
  const run = opts.gh || gh;
  /* `opts.rebase` and `opts.save` stand in for the rebase and the state file in the selftest only. */
  const rebase = opts.rebase || rebaseBranch;
  /* WLK-2 · THE REBASE RUNS LAST. `plan` sorts by PR number, so a long rebase ran before the `ready`
     of each PR with a higher number (#19745: `rebase #8472 | ready #8480 | ready #8481`). A stop
     then costs only the rebase. The rows come back in this order. */
  const ordered = [...actions.filter((a) => a.op !== 'rebase'), ...actions.filter((a) => a.op === 'rebase')];
  for (const a of ordered) {
    let result = 'ok';
    try {
      if (opts.dryRun) result = 'dry-run';
      else if (a.op === 'ready') run(['pr', 'ready', String(a.number)]);
      else if (a.op === 'rerun') {
        /* 🔴 COUNT THE ATTEMPT BEFORE THE CALL. The counter used to follow the call, so a throw
           ("run … cannot be rerun") skipped it and the next pass retried the same head again —
           measured 2026-11-07: #4550 four failed re-runs on one head, one every pass. */
        state.reruns[a.headSha] = (state.reruns[a.headSha] || 0) + 1;
        for (const id of a.runIds) run(['run', 'rerun', id, '--failed']);
      } else if (a.op === 'rerun-all') {
        /* No `--failed`. A cancelled run has no failed jobs to re-run — see `plan`'s measurement.
           The attempt counts before the call, as in `rerun` above. */
        state.reruns[a.headSha] = (state.reruns[a.headSha] || 0) + 1;
        for (const id of a.runIds) run(['run', 'rerun', id]);
      } else if (a.op === 'rebase') {
        /* WLK-1 · THE MARK IS ON DISK BEFORE THE REBASE STARTS. The result used to reach the file
           only after `act` returned, so a stopped pass left no mark and the next pass started the
           same rebase (five times on one PR, 2026-12-22). A save that fails starts no rebase. */
        state.rebased ||= {};
        state.rebased[a.headSha] = REBASE_STARTED;
        if (opts.save) opts.save(state);
        result = rebase(a, opts.worktree);
        state.rebased[a.headSha] = result;
      } else if (a.op === 'update') run(['pr', 'update-branch', String(a.number)]);
      else if (a.op === 'requeue') {
        /* The attempt counts before the call, as in `rerun`. */
        if (a.counts === false) {
          state.probed ||= {};
          const pr = state.probed[a.headSha] || { n: 0, at: 0 };
          state.probed[a.headSha] = { n: pr.n + 1, at: opts.nowMs ?? Date.now() };
        } else {
          state.requeued ||= {};
          state.requeued[a.headSha] = (state.requeued[a.headSha] || 0) + 1; // absence-ok: a head with no requeue on record has spent zero
        }
        run(['pr', 'comment', String(a.number), '--body', '@mergifyio queue']);
      } else if (a.op === 'draft') {
        state.drafted ||= {};
        state.drafted[a.headSha] = true;
        run(['pr', 'ready', String(a.number), '--undo']);
      } else if (a.op === 'unlabel') run(['pr', 'edit', String(a.number), '--remove-label', OUTSIDE_LABEL]);
      else if (a.op === 'merge') run(['pr', 'merge', String(a.number), '--squash', '--match-head-commit', a.headSha]);
    } catch (e) {
      result = `failed: ${String(e.stderr || e.message || e)
        .split('\n')[0]
        .slice(0, 160)}`;
    }
    const row = { ...a, result };
    const body = opts.dryRun ? null : signature(row, opts.at || new Date().toISOString());
    if (body) {
      try {
        run(['pr', 'comment', String(a.number), '--body', body]);
        row.signed = true;
      } catch {
        row.signed = false;
      }
    }
    done.push(row);
  }
  return done;
}

/* The signature comment, pure. `at` is an ISO instant; the walker runs on real UTC time (it is not a
   capture stamp), so the comment says UTC. Returns null for an action that changed nothing. */
const SIGN_VERB = {
  ready: 'marked this PR ready for review (undrafted)',
  rerun: 're-ran the failed required jobs',
  'rerun-all': 're-ran every job in the cancelled required run(s)',
  rebase: 'rebased this branch onto main with `tools/rebase-safe.mjs` and pushed it',
  update: 'updated this branch from main',
  merge: 'squash-merged this PR',
  unlabel: `removed the label \`${OUTSIDE_LABEL}\``,
  requeue: 'asked Mergify to queue this PR again',
  draft: 'returned this PR to draft, because Mergify dequeued it again and no requeue is left — push a new head to try again'
};
export function signature(a, at) {
  const ok = a.result === 'ok' || /^pushed:/.test(a.result || '');
  if (!ok || !SIGN_VERB[a.op] || (a.op === 'requeue' && a.counts === false)) return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(at || '');
  const when = m ? `${m[2]} UTC, ${m[1]}` : 'an unknown time';
  const head = a.op === 'rebase' ? ` New head \`${a.result.slice(7, 16)}\`.` : '';
  return [
    `🚶 **The fleet walker ${SIGN_VERB[a.op]}** at ${when}.${head}`,
    '',
    `Reason: ${a.why}.`,
    '',
    '<sub>`tools/pr-walker.mjs` under `tepna-pr-walker.timer` on rig-x870, about every 90 s. No person took this action. A `do-not-merge` label holds a PR from the walker.</sub>'
  ].join('\n');
}

/* Orphaned queue runs (Crane decision #11235). Mergify closes a batch PR and its draft branch, but
   the runs on that branch keep their runner slots: a concurrency group cancels only when a NEW run
   enters it, and a closed PR starts none. Measured 2026-12-02 09:20Z: `tests` on the closed batch
   #6617 waited 50 min for one of the free plan's 20 slots. The plan cancels every unfinished
   pull_request run on a mergify/merge-queue/ branch whose PR is not open. The caller reads the
   runs BEFORE the open PRs, so a run it sees belongs to a PR that existed at the PR read. An
   unread open-PR list (null) cancels nothing: an unread list is not an empty queue.
   `sent` maps a run id to the ms of the walker's last cancel of it. GitHub can take many minutes to
   stop a cancelled run, and the walker sent one cancel 15 times in 17 min (2026-12-02 12:45Z-13:02Z).
   A run cancelled less than CANCEL_RESEND_MS ago is skipped; after that it is sent again, because a
   lost cancel must not hold a slot for ever. An absent or unreadable `sent` skips nothing. */
export const CANCEL_RESEND_MS = 30 * 60 * 1000;
export function planOrphanCancels(runs, openBranches, sent, now) {
  if (!Array.isArray(runs) || !Array.isArray(openBranches)) return [];
  const open = new Set(openBranches);
  const prior = sent && typeof sent === 'object' ? sent : {};
  const recent = (id) => Number.isFinite(prior[id]) && Number.isFinite(now) && now - prior[id] < CANCEL_RESEND_MS;
  return runs
    .filter((r) => r && r.status !== 'completed' && r.event === 'pull_request' && typeof r.headBranch === 'string' && r.headBranch.startsWith(QUEUE_BRANCH_PREFIX) && !open.has(r.headBranch))
    .filter((r) => !recent(r.databaseId))
    .map((r) => ({ id: r.databaseId, branch: r.headBranch, workflow: r.workflowName || '' }));
}
/* Keeps the cancel times younger than CANCEL_RESEND_MS, so the state does not grow. */
export function pruneCancels(sent, now) {
  const out = {};
  if (!sent || typeof sent !== 'object' || !Number.isFinite(now)) return out;
  for (const [id, at] of Object.entries(sent)) if (Number.isFinite(at) && now - at < CANCEL_RESEND_MS) out[id] = at;
  return out;
}
export function landingPage(rows, planned, done, meta) {
  const L = [];
  L.push(`pr-walker pass ${meta.at} · open ${rows.length} · out of draft ${planned.nonDraft}/${planned.cap} · required set: ${meta.requiredSource}`);
  const d = meta.drift;
  if (d?.readable && (d.missing.length || d.extra.length))
    L.push(
      `DRIFT FALLBACK_REQUIRED vs the ruleset · protection also requires: ${d.missing.join(', ') || 'nothing'} · the mirror still names: ${d.extra.join(', ') || 'nothing'} — edit tools/pr-walker.mjs`
    );
  if (!rows.length) L.push('READ 0 PR(s) from the open list — an empty read is not a quiet queue until the repo it named answers');
  for (const r of rows) L.push(`#${r.number} ${r.draft ? 'draft' : 'ready'} ${r.state.padEnd(8)} ${r.why}`);
  L.push(`actions: ${done.length ? done.map((d) => `${d.op} #${d.number} → ${d.result}${d.signed === false ? ' (signed: false)' : ''}`).join(' · ') : 'none'}`);
  for (const al of planned.alerts) L.push(`ALERT #${al.number} ${al.kind}: ${al.why}`);
  return `${L.join('\n')}\n`;
}

/* ── THE PRECONDITION SPEAKS, BECAUSE THE PASS CANNOT ─────────────────────────────
   Residue `2026-11-10-the-walker-precondition-fails-165-times-and-notifies-nobody`. Measured on
   rig-x870: the pre-step refused 165 times between 10:30:49 and 14:45:07 local and 80 passes
   failed. Every report the fleet reads comes from the pass, and a refused precondition means the
   pass never ran — so `landing.md` kept the last healthy page and the board showed a live queue
   for four hours. Three sessions each read the dead queue out of journals (board #5339, #5341,
   #5342). So the refusal writes the page itself. `blockedPage` carries a line that the board's own
   predicate matches (`tools/board.mjs:1702` tests /^ALERT /m), and it states that no pass ran, so
   no reader can take a blocked page for PR state. */
export function preconditionState(prev, result, nowMs) {
  const r = String(result);
  if (/^(clean|restored)/.test(r)) return null;
  if (prev && prev.refusal === r) return { refusal: r, firstMs: prev.firstMs, count: prev.count + 1 };
  return { refusal: r, firstMs: nowMs, count: 1 };
}

export function blockedPage(pre, atMs) {
  return `${[
    `pr-walker BLOCKED ${new Date(atMs).toISOString()} · no pass ran, so this page reports NO PR state`,
    `the precondition refused ${pre.count} time(s) since ${new Date(pre.firstMs).toISOString()} — nothing is readied, rebased or merged while it stands`,
    `ALERT walker-blocked: ${pre.refusal}`,
    'cure: resolve the path(s) named above in the checkout the unit passes to --worktree, then run one pass by hand'
  ].join('\n')}\n`;
}

/* ── A HELD LOCK SPEAKS TOO ────────────────────────────────────────────────────────────────────
   A pass of the timer ends after 20 minutes, and a pass by hand has no limit. One that hangs keeps the
   lock, so each tick stops with 75 and no pass writes `landing.md`. The refused call then writes the page.
   It stays silent when the holder is young, and when the page is fresh: a `--loop` holds the lock for
   hours and writes the page at each pass. A time that nobody could read is `null` and counts as old. */
export const HELD_MIN = 20;
export function heldPage(why, heldSinceMs, pageMs, nowMs) {
  const old = (ms) => ms == null || nowMs - ms > HELD_MIN * 60000;
  if (!old(heldSinceMs) || !old(pageMs)) return null;
  const since = heldSinceMs == null ? 'a time that nobody could read' : new Date(heldSinceMs).toISOString();
  return `${[
    `pr-walker BLOCKED ${new Date(nowMs).toISOString()} · no pass ran, so this page reports NO PR state`,
    `one process holds the lock since ${since} — nothing is readied, rebased or merged while it does`,
    `ALERT walker-blocked: ${why}`,
    'cure: look at that process, and end it if it hangs; the next tick then runs'
  ].join('\n')}\n`;
}

/* ── THE JOURNAL SAYS EACH THING ONCE ──────────────────────────────────────────────────────────
   Measured 2026-11-07 over 6 h of `journalctl --user -u tepna-pr-walker.service`: 221 passes wrote
   1878 lines, and the same alert for #4503 stood in 29 of them, #4526 in 22. Every bird that reads
   the journal to learn what the walker did pays for every repeat. `landing.md` keeps the FULL page,
   because it is a state view the board renders. The journal is a change log, so it gets:
     - an alert line only the first time its (PR, kind, head) is seen, then a count of standing ones;
     - one short line for a pass whose page body, after that collapse, equals the previous pass. */
export function alertKey(al, rows) {
  const r = (rows || []).find((x) => x.number === al.number);
  return `${al.number}|${al.kind}|${(r && r.headSha) || ''}`;
}
export function freshAlerts(alerts, rows, seen) {
  const open = new Set((rows || []).map((r) => r.number));
  const next = {};
  for (const [k, v] of Object.entries(seen || {})) if (open.has(Number.parseInt(k, 10))) next[k] = v;
  const fresh = [];
  for (const al of alerts || []) {
    const k = alertKey(al, rows);
    if (!(k in next)) fresh.push(al);
    next[k] = true;
  }
  return { fresh, seen: next };
}
export function journalText(page, fresh, prevBody) {
  const keep = new Set((fresh || []).map((al) => `ALERT #${al.number} ${al.kind}: ${al.why}`));
  const lines = String(page || '')
    .split('\n')
    .filter((l) => l !== '');
  const head = lines[0] || '';
  const standing = lines.filter((l) => l.startsWith('ALERT ') && !keep.has(l)).length;
  const body = lines.slice(1).filter((l) => !l.startsWith('ALERT ') || keep.has(l));
  if (standing) body.push(`(${standing} standing alert(s) unchanged — full list in landing.md)`);
  const bodyText = body.join('\n');
  const at = (/^pr-walker pass (\S+)/.exec(head) || [])[1] || '?';
  if (prevBody != null && bodyText === prevBody) return { text: `pr-walker pass ${at} · unchanged${/ · open \d+/.exec(head) ? /( · open \d+)/.exec(head)[1] : ''}\n`, body: bodyText };
  return { text: `${[head, ...body].join('\n')}\n`, body: bodyText };
}

/* ── A MERGED FIX CLOSES ITS OWN RESIDUE ROW ───────────────────────────────────────────────────
   Measured 2026-11-07: two of the five newest commits on main (#4528, #4524) were a bird's whole
   work unit spent editing one state cell after its fix merged. The fix PR now DECLARES the row on a
   `Residue-fixed: <key>` line in its body, and after the merge the walker opens the RESIDUE-only PR
   that writes `fixed #<that PR>`. Only the declaration counts — a key the body merely mentions closes
   nothing — and only a row that reads exactly `OPEN` on main is edited. Nothing else moves.

   A pull request body is markdown, so a bird decorates the WHOLE declaration line: backticks around
   it, bold marks, or a blockquote arrow. Measured 2026-11-17 over the 300 newest merged bodies
   (#4942 to #5242): one such line, on #5142, which wrapped the declaration in backticks. The old
   line-start anchor could not read it. That row stayed OPEN while its fix sat on main, and
   `tools/residue-promises.mjs` imports this parser, so it reported the window clean. The decoration
   must be the whole of the line around the declaration. A key named inside a sentence still closes
   nothing, which is what keeps the walker's own closure body from declaring a row. */
export const RESIDUE_FIXED_RE = /^[ \t>*_`-]*Residue-fixed:[ \t]*(.+?)[ \t*_`]*$/gm;
/* The same line shape, for ONE line and without the global flag: what a body MEANT as a declaration,
   whether or not a key reads out of it. */
export const RESIDUE_DECL_LINE_RE = /^[ \t>*_`-]*Residue-fixed:[ \t]*(.*?)[ \t*_`]*$/;
export const RESIDUE_KEY_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;
export const CLOSE_BRANCH_PREFIX = 'claude/residue-close-walker-';
/* THE LINES OF A BODY THAT ARE NOT INSIDE A CODE FENCE. A fence quotes text, and a quoted declaration
   is an example. A fence opens on a line that starts with three or more backticks or tildes, and the
   same mark with at least that length closes it. */
export function linesOutsideFences(body) {
  const out = [];
  let fence = null;
  for (const line of String(body || '').split(/\r?\n/)) {
    const m = /^[ \t>]*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^[ \t>]*[`~]+[ \t]*$/.test(line)) fence = null;
      continue;
    }
    if (m && !/^[ \t>]*(`{3,})[^`]*`/.test(line)) {
      fence = m[1];
      continue;
    }
    out.push(line);
  }
  return out;
}
/* A DECLARATION CLOSES A ROW ONLY WHEN EACH WORD AFTER THE COLON IS A KEY (board #19317 F2, Tern
   #19382). The older reader took each key-shaped word on the line, so `Residue-fixed: none. Not
   <key>, that row stays open.` closed the row that the line said was open, and so did `<key> (leg 1
   only)`. A line that holds one word that is not a key now closes nothing, and
   `tools/residue-promises.mjs` reports it as a declaration that no mechanism can reach. Measured by
   Tern on the live bodies: the strict rule keeps 39 of 39 declaration lines. */
export function parseResidueFixed(body) {
  const keys = [];
  for (const line of linesOutsideFences(body)) {
    const m = RESIDUE_DECL_LINE_RE.exec(line);
    if (!m) continue;
    const words = m[1]
      .split(/[\s,]+/)
      .map((w) => w.replace(/`/g, '').trim())
      .filter(Boolean);
    if (!words.length || !words.every((w) => RESIDUE_KEY_RE.test(w))) continue;
    for (const k of words) if (!keys.includes(k)) keys.push(k);
  }
  return keys;
}
/* Every line a body MEANT as a declaration, with the keys that read out of it. A line whose keys come
   back empty names a row that no mechanism can reach, and the parser above drops it in silence.
   `tools/residue-promises.mjs` reports that line instead. A line inside a code fence is a quotation,
   so it is not a declaration here either. */
export function residueDeclLines(body) {
  const out = [];
  for (const line of linesOutsideFences(body)) {
    const m = RESIDUE_DECL_LINE_RE.exec(line);
    if (m) out.push({ line: line.trim(), keys: parseResidueFixed(line) });
  }
  return out;
}
export function residueStates(text) {
  const out = new Map();
  for (const line of String(text || '').split('\n')) {
    if (!line.startsWith('| ')) continue;
    const cells = line.split(' | ');
    const key = cells[0].slice(2).trim();
    if (!RESIDUE_KEY_RE.test(key)) continue;
    out.set(key, cells[cells.length - 1].replace(/\s*\|\s*$/, '').trim());
  }
  return out;
}
/* The one outcome that used to be permanent AND silent. A `Residue-fixed:` line can land before the
   row does, because the fix PR and the RESIDUE-only PR that appends the row are separate PRs. The
   absent row then earned `note:no such row on main`, and only a `failed:` outcome ever retried, so
   the row stayed OPEN for good (residue `2026-11-08-a-walker-closure-note-is-permanent-and-then-silent`).
   An absent row is `absent:…@<ms>` now and comes back every `retryMin`; the legacy note heals on
   first pass. A row that reads anything but OPEN is terminal, and stays a one-time `note:`. */
const NOTE_NO_ROW = 'note:no such row on main';
/* merged: [{ number, body }]; done: { key: 'pr:<n>' | 'failed:…@<ms>' | 'absent:…@<ms>' | 'note:<why>' }.
   Returns the rows to close, a note for each declared key that cannot close (said once, never looped
   on), and every key whose row is absent this pass, which the caller re-stamps so it comes back. */
/* 🔴 A CLOSURE PR MUST NOT JUMP A READY PR THAT WAITS ON ITS CHECKS (measured 2026-11-16, board
   #6670). After #5108 merged, this pass opened closure PR #5112. It ran fast CI, the pass readied it,
   and Kodiak merged it while #5094 waited on the capture-host mutation job. That merge put #5094
   behind main, and the base merge cancelled the mutation run a sixth time. A `do-not-merge` hold on a
   fix PR does not cover a PR this tool opens itself. So the closure waits while any out-of-draft PR,
   other than a walker closure PR, reads `pending`. A closure costs nothing to delay; the pass after
   that PR merges opens it. Returns the row it waits on, or null. */
export function closureWaitsOn(rows) {
  return (rows || []).find((r) => r && !r.draft && r.state === 'pending' && !(r.branch || '').startsWith(CLOSE_BRANCH_PREFIX)) || null;
}

/* ONE RESIDUE-ONLY PR IS IN FLIGHT, AND A BIRD CAN OWN IT. The closure and that PR both write
   `briefs/RESIDUE.md`, and both can close the same row (residue
   `2026-12-23-the-walker-opens-a-closure-beside-an-open-residue-pr`). A draft counts, because the bird
   already wrote its rows. `filesOf(number)` gives the changed paths, and it throws when they are unreadable:
   an unread PR holds the closure and says so, because a closure costs nothing to delay.
   Returns `{ number, unread }`, or null. */
export function residuePrInFlight(prs, filesOf) {
  for (const p of prs || []) {
    if ((p.branch || '').startsWith(CLOSE_BRANCH_PREFIX)) continue;
    let files;
    try {
      files = filesOf(p.number);
    } catch {
      return { number: p.number, unread: true };
    }
    if (files.length === 1 && files[0] === 'briefs/RESIDUE.md') return { number: p.number, unread: false };
  }
  return null;
}
const prFiles = (n) => JSON.parse(gh(['pr', 'view', String(n), '--json', 'files', '--jq', '[.files[].path]']));

/* A CLOSURE THAT WAITS MUST NOT LEAVE THE WINDOW WHILE IT WAITS. `closureWaitsOn` holds a closure as
   long as any ready PR has checks in progress, and that can last a whole day: on 2026-12-23 four closures
   waited more than 5 h, and the 30 newest merges spanned 6.1 h. A key that leaves the window is lost, and its
   row stays OPEN. So a pass remembers each closure that it planned and did not write
   (`state.closeWaiting`), and these two read it.
   `mergesToClose` adds the declaring merges that are now past the window. A merge outside `MERGED_SCAN`
   is still lost. */
export function mergesToClose(merged, older, waiting) {
  const held = new Set(Object.values(waiting || {}));
  return [...(merged || []), ...(older || []).filter((m) => held.has(m.number))];
}
/* What the next pass must remember: the closures of this plan, the declared keys whose row is not on main
   yet, and the earlier ones. A row can arrive a day after its fix, so an absent row waits here too. A key
   leaves when its outcome is final (`pr:` or `note:`), or when its merge is past `MERGED_SCAN`. A
   `failed:` key stays, because its retry waits an hour. */
export function waitingAfter(waiting, plan, done, readable) {
  const seen = new Set((readable || []).map((m) => m.number));
  const all = { ...(waiting || {}) };
  for (const c of [...plan.close, ...plan.absent]) all[c.key] = c.number;
  return Object.fromEntries(Object.entries(all).filter(([k, n]) => seen.has(n) && !/^(pr|note):/.test((done || {})[k] || '')));
}

export function planClosures(merged, residueText, done, nowMs, retryMin = 60) {
  const states = residueStates(residueText);
  const close = [];
  const notes = [];
  const absent = [];
  for (const pr of merged || []) {
    for (const key of parseResidueFixed(pr.body)) {
      const d = (done || {})[key];
      if (d && !/^(failed|absent):/.test(d) && d !== NOTE_NO_ROW) continue;
      if (d && nowMs - Number(d.split('@').pop()) < retryMin * 60000) continue;
      const st = states.get(key);
      if (st === undefined) {
        if (!d) notes.push({ key, number: pr.number, why: 'no such row on main' });
        if (!absent.some((a) => a.key === key)) absent.push({ key, number: pr.number });
      } else if (st !== 'OPEN') notes.push({ key, number: pr.number, why: `row already reads ${st}` });
      else if (!close.some((c) => c.key === key)) close.push({ key, number: pr.number });
    }
  }
  return { close, notes, absent };
}
/* Edit ONLY the state cell of each named row, and refuse if any other byte would move. */
export function closeRowsText(text, close) {
  const want = new Map((close || []).map((c) => [c.key, c.number]));
  const changed = [];
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('| ')) continue;
    const key = line.slice(2).split(' | ')[0].trim();
    if (!want.has(key) || !/ \| OPEN \|$/.test(line)) continue;
    lines[i] = line.replace(/ \| OPEN \|$/, ` | fixed #${want.get(key)} |`);
    changed.push(key);
  }
  const out = lines.join('\n');
  const before = String(text).split('\n');
  const moved = lines.filter((l, i) => l !== before[i]).length;
  if (moved !== changed.length) return { text, changed: [], refused: `${moved} line(s) moved for ${changed.length} closure(s)` };
  return { text: out, changed, refused: null };
}
export function closureBody(changed, close) {
  const by = new Map(close.map((c) => [c.key, c.number]));
  return [
    `Rule 0: no search — the walker closes rows that merged PRs declared on a \`Residue-fixed:\` line → ${[...new Set(changed.map((k) => `#${by.get(k)}`))].join(' · ')}`,
    '',
    '## What this PR does',
    '',
    'This PR edits only the state cell of each row below in `briefs/RESIDUE.md`. Each merged PR named its row on a `Residue-fixed:` line, and the row read `OPEN` on main.',
    '',
    '| row | state |',
    '|---|---|',
    ...changed.map((k) => `| \`${k}\` | \`fixed #${by.get(k)}\` |`),
    '',
    'The fix PR is the evidence for each row. Revert this PR if a fix did not discharge its row.',
    '',
    'Fleet-Session: pr-walker (unattended, tools/pr-walker.mjs)'
  ].join('\n');
}

export function pass(opts) {
  const snap = snapshot();
  const state = loadState();
  state.reruns ||= {};
  state.rebased ||= {};
  state.firstPending ||= {};
  state.requeued ||= {};
  state.probed ||= {};
  state.drafted ||= {};
  const rows = snap.prs.map((p) => classify(p, snap.required));
  const ownPrs = snap.prs.filter((p) => !p.outside); // the walker looks for its own branches here
  const now = Date.now();
  for (const r of rows) {
    if (r.state === 'pending') state.firstPending[r.number] ||= now;
    else delete state.firstPending[r.number];
  }
  const planned = plan(rows, state, { nowMs: now, mainMovedAtMs: snap.mainMovedAtMs, cap: opts.cap || CAP, queueBot: snap.queueBot, strict: snap.strict });
  const done = act(planned.actions, state, { ...opts, at: new Date(now).toISOString(), save: opts.dryRun ? null : saveState });
  if (!opts.dryRun) saveState(state);
  const drift = fallbackDrift(snap.required);
  /* Residue closures: plan from the merged bodies against main's ledger, act only when no walker
     closure PR is already open (one RESIDUE-only closure PR in flight). */
  state.closed ||= {};
  const resLines = [];
  let led = null;
  try {
    led = sh('git', ['show', 'origin/main:briefs/RESIDUE.md'], { cwd: opts.worktree });
  } catch {
    led = null;
  }
  if (snap.merged && led) {
    const pc = planClosures(mergesToClose(snap.merged, snap.older, state.closeWaiting), led, state.closed, now);
    for (const n of pc.notes) {
      resLines.push(`RESIDUE #${n.number} declared ${n.key}: ${n.why} — nothing closed`);
      if (!opts.dryRun) state.closed[n.key] = `note:${n.why}`;
    }
    /* An absent row is not a verdict: re-stamp the clock so the next pass looks again. This runs
       after the notes, so a first sight writes `absent:` and not the permanent `note:`. */
    for (const a of pc.absent || []) {
      if (!opts.dryRun) state.closed[a.key] = `absent:no such row on main@${now}`;
    }
    if (pc.close.length) {
      const inFlight = ownPrs.find((p) => (p.branch || '').startsWith(CLOSE_BRANCH_PREFIX));
      const waitOn = closureWaitsOn(rows);
      /* One read for each open PR, so only a closure that nothing else holds pays for it. */
      const ledgerPr = inFlight || waitOn ? null : residuePrInFlight(ownPrs, prFiles);
      if (inFlight) resLines.push(`RESIDUE ${pc.close.length} closure(s) wait: walker closure PR #${inFlight.number} is open`);
      else if (waitOn) resLines.push(`RESIDUE ${pc.close.length} closure(s) wait: #${waitOn.number} is out of draft and its required checks run`);
      else if (ledgerPr) resLines.push(`RESIDUE ${pc.close.length} closure(s) wait: #${ledgerPr.number} ${ledgerPr.unread ? 'gave no list of its files' : 'edits only briefs/RESIDUE.md and is open'}`);
      else if (opts.dryRun) resLines.push(`RESIDUE would close: ${pc.close.map((c) => `${c.key} → fixed #${c.number}`).join(' · ')}`);
      else {
        const cr = closeResidue(pc.close, opts.worktree, now);
        const ok = /^opened:/.test(cr.result);
        for (const c of pc.close) state.closed[c.key] = ok && cr.changed.includes(c.key) ? `pr:${cr.result.slice(7)}` : `failed:${cr.result}@${now}`;
        resLines.push(`RESIDUE closure ${pc.close.map((c) => c.key).join(', ')} → ${cr.result}`);
      }
    }
    if (!opts.dryRun) state.closeWaiting = waitingAfter(state.closeWaiting, pc, state.closed, [...snap.merged, ...(snap.older || [])]);
  } else resLines.push(`RESIDUE closures not planned: ${!snap.merged ? 'merged PRs unreadable' : 'main ledger unreadable'}`);
  /* Regeneration: once per new main sha, with one walker regeneration PR in flight. */
  state.regen ||= {};
  let mainSha = null;
  try {
    mainSha = sh('git', ['rev-parse', 'origin/main'], { cwd: opts.worktree }).trim();
  } catch {
    mainSha = null;
  }
  const regenOpen = ownPrs.find((p) => (p.branch || '').startsWith(REGEN_BRANCH_PREFIX));
  const later = laterMerges((c, args) => sh(c, args, { cwd: opts.worktree }), state.regen.main, mainSha);
  const rd = regenDecision({ mainSha, last: state.regen, regenOpen, dryRun: opts.dryRun, nowMs: now, later });
  if (rd.line) resLines.push(rd.line);
  if (rd.run) {
    const rr = regenerate(opts.worktree, now);
    /* `openedAt` survives a pass that opened nothing, so the window counts from the last real opening. */
    const openedAt = /^opened:/.test(rr.result) ? now : (state.regen.openedAt ?? null);
    state.regen = { main: rr.sha || mainSha, result: rr.result, at: now, openedAt };
    resLines.push(`REGEN main@${String(rr.sha || mainSha).slice(0, 9)} → ${rr.result}`);
  }
  /* Wakes: one addressed note to a rig bird that a merge left idle. */
  const pw = planWakes(snap.merged, readBirds(), state.wakes, now);
  for (const p of pw.posts) {
    const r = opts.dryRun ? 'dry-run' : postWake(p);
    if (r === 'posted') for (const n of p.numbers) pw.next[n] = `posted@${now}`;
    resLines.push(`WAKE ${p.bird} ${p.numbers.map((n) => `#${n}`).join(', ')} → ${r}`);
  }
  for (const n of pw.unreadable) resLines.push(`ALERT #${n} merged-stamp-unreadable: mergedAt did not parse, so the wake records nothing and waits`);
  if (!opts.dryRun) state.wakes = pw.next;
  const cancels = pruneCancels(state.cancels, now);
  for (const c of planOrphanCancels(...readQueueRuns(), cancels, now)) {
    const r = opts.dryRun ? 'dry-run' : cancelRun(c.id);
    if (r === 'cancelled') cancels[c.id] = now;
    resLines.push(`CANCEL run ${c.id} ${c.workflow} on closed ${c.branch} → ${r}`);
  }
  if (!opts.dryRun) state.cancels = cancels;
  const free = rootFreeBytes();
  const dk = { ...planDiskAlarm(free, state.disk), free };
  if (dk.post) {
    const r = opts.dryRun ? 'dry-run' : postDiskAlarm(opts.worktree, dk.free);
    if (r !== 'posted') dk.next = 'armed';
    resLines.push(`DISK / below ${DISK_LOW_BYTES / 1024 ** 3} GiB → ${r}`);
  }
  if (!opts.dryRun) state.disk = dk.next;
  const page =
    landingPage(rows, planned, done, {
      at: new Date(now).toISOString(),
      drift,
      requiredSource: snap.required.length ? `ruleset(${snap.required.length})` : 'UNREADABLE — the mirror plus every reported check'
    }) + resLines.map((l) => `${l}\n`).join('');
  const fa = freshAlerts(planned.alerts, rows, state.alertSeen);
  /* Author notes: a FRESH owner alert, once per (PR, kind, head), to the bird its trailer names. */
  for (const n of planOwnerNotes(fa.fresh, rows)) {
    const r = opts.dryRun ? 'dry-run' : postOwnerNote(n);
    resLines.push(`NOTE ${n.bird} #${n.number} ${n.kind} → ${r}`);
  }
  const jt = journalText(page, fa.fresh, state.journalBody);
  if (!opts.dryRun) {
    state.alertSeen = fa.seen;
    state.journalBody = jt.body;
    saveState(state);
    try {
      mkdirSync(BOARD_DIR, { recursive: true });
      writeFileSync(path.join(BOARD_DIR, 'landing.md'), page);
    } catch {}
  }
  if (opts.json) console.log(JSON.stringify({ at: now, rows, actions: done, alerts: planned.alerts, drift, residue: resLines }));
  else process.stdout.write(opts.dryRun ? page : jt.text);
  return { rows, done, alerts: planned.alerts };
}

/* ── A MERGE WAKES AN IDLE BIRD ─────────────────────────────────────────────────────────────────
   A merge starts no turn. Measured 2026-11-25: Magpie pushed the last fix of #5676 and ended the turn
   at 22:09 EST. The PR merged at 22:42, and the pane sat idle until a hand-written post at 04:00. The
   board nudge wakes a pane for an addressed entry, so the missing part was the entry.
   A bird that starts a turn after the merge has had its chance to read the merge, so it gets no note.
   A turn that was already running at the merge is not that turn: the clock starts when it ends. */
export function trailerBird(body) {
  const all = [...String(body || '').matchAll(/^Fleet-Session:[ \t]*([A-Za-z-]+)/gm)];
  return all.length ? all[all.length - 1][1].toLowerCase() : null;
}
/* merged: [{ number, body, branch, mergedAtMs }]; birds: [{ name, status, seq }] or null when herdr did not
   answer; wakes: { number: 'old' | 'moved' | 'posted@<ms>' | { bird, seq, sinceMs } }.
   Returns the next state and one post per bird. A failed post keeps its record, so the caller retries. */
export function planWakes(merged, birds, wakes, nowMs) {
  if (!merged || !birds) return { next: wakes || {}, posts: [], unreadable: [] };
  const next = {};
  const due = {};
  const unreadable = [];
  for (const pr of merged) {
    const name = prBird(pr.branch, pr.body);
    if (!RIG_BIRDS.includes(name)) continue;
    const prior = (wakes || {})[pr.number];
    if (typeof prior === 'string') {
      next[pr.number] = prior;
      continue;
    }
    /* An unreadable merge stamp is NOT an old merge: 'old' is permanent, so it would bury a wake a later
       read could post. Record nothing and name the PR (Tern batch 104 A2). */
    if (!prior && (pr.mergedAtMs === null || pr.mergedAtMs === undefined)) {
      unreadable.push(pr.number);
      continue;
    }
    if (!prior && nowMs - pr.mergedAtMs > WAKE_FRESH_MIN * 60000) {
      next[pr.number] = 'old';
      continue;
    }
    const rec = prior || { bird: name, seq: null, sinceMs: null };
    next[pr.number] = rec;
    const b = birds.find((x) => x.name === name);
    if (!b) continue;
    if (b.status === 'working') {
      if (rec.seq !== null) next[pr.number] = 'moved';
    } else if (b.status === 'idle' || b.status === 'done') {
      if (rec.seq === null || rec.seq !== b.seq) next[pr.number] = { bird: name, seq: b.seq, sinceMs: nowMs };
      else if (nowMs - rec.sinceMs >= WAKE_IDLE_MIN * 60000) {
        due[name] ||= [];
        due[name].push(pr.number);
      }
    }
  }
  return { next, posts: Object.entries(due).map(([bird, numbers]) => ({ bird, numbers: numbers.sort((x, y) => x - y) })), unreadable: unreadable.sort((x, y) => x - y) };
}
/* Free-space tripwire on the rig root (Kestrel #11220). Worktrees of ~850 MB filled `/` twice in two
   days. Below DISK_LOW_BYTES the walker posts ONCE on the wake thread and names the trees `wt-done`
   can remove on that filesystem; it re-arms only at DISK_REARM_BYTES, so a disk that hovers at the
   line does not post every pass. An unreadable free count (null) changes nothing: absence is not a
   full disk. */
export const DISK_LOW_BYTES = 5 * 1024 ** 3;
export const DISK_REARM_BYTES = 6 * 1024 ** 3;
export function planDiskAlarm(freeBytes, prior) {
  const was = prior === 'posted' ? 'posted' : 'armed';
  if (typeof freeBytes !== 'number' || !Number.isFinite(freeBytes)) return { next: was, post: false };
  if (was === 'posted') return { next: freeBytes >= DISK_REARM_BYTES ? 'armed' : 'posted', post: false };
  return freeBytes < DISK_LOW_BYTES ? { next: 'posted', post: true } : { next: 'armed', post: false };
}
/* The REMOVABLE rows of `wt-done --list` whose path passes `keep` (same filesystem as `/`). */
export function removableOn(listText, keep = () => true) {
  const out = [];
  for (const line of String(listText || '').split('\n')) {
    const m = /^REMOVABLE\s+(\S+)/.exec(line);
    if (m && keep(m[1])) out.push(m[1]);
  }
  return out;
}
export function diskAlarmText(freeBytes, paths) {
  const gib = (freeBytes / 1024 ** 3).toFixed(1);
  const head = `The rig root disk / has ${gib} GiB free, below the ${DISK_LOW_BYTES / 1024 ** 3} GiB line. The walker posts this once, and again only after / recovers to ${DISK_REARM_BYTES / 1024 ** 3} GiB.`;
  if (paths === null) return `${head}\n\nThe walker could not read \`node tools/wt-done.mjs --list\`. Run it by hand.`;
  if (!paths.length) return `${head}\n\n\`wt-done --list\` names no removable worktree on /. New worktrees go to /srv/data/wt with \`node tools/wt-new.mjs <task>-<sfx>\`.`;
  return [head, '', `${paths.length} merged and clean worktree(s) on / that wt-done can remove. The owner of each tree runs:`, '', ...paths.map((p) => `- \`node tools/wt-done.mjs ${p}\``)].join('\n');
}
export function wakeText(numbers) {
  const list = numbers.map((n) => `#${n}`).join(', ');
  return [
    `${list} merged, and your pane shows no new turn for ${WAKE_IDLE_MIN} min. The walker posts this once for each merge.`,
    '',
    '1. Remove the worktree with `node tools/wt-done.mjs <path>`, and release the claim.',
    '2. Take the next unit: `node tools/residue-ids.mjs --open`, or the next step in your state head.',
    '3. If the fleet winds down, or no unit fits, write the handoff and stop.',
    '',
    'If a gate of yours still runs, this note changes nothing.'
  ].join('\n');
}
/* null when herdr did not answer or its JSON does not read: an unread pane wakes nobody. */
export function parseBirds(text) {
  try {
    const list = JSON.parse(text).result.agents;
    if (!Array.isArray(list)) return null;
    return list
      .filter((a) => a && a.name && a.state_change_seq !== undefined && a.state_change_seq !== null)
      .map((a) => ({ name: String(a.name), status: a.agent_status || 'unknown', seq: a.state_change_seq }));
  } catch {
    return null;
  }
}
function readBirds() {
  try {
    return parseBirds(sh(path.join(homedir(), '.local', 'bin', 'herdr'), ['--session', 'birds', 'agent', 'list'], { timeout: 20000 }));
  } catch {
    return null;
  }
}
/* Runs first, then the open queue PRs: see planOrphanCancels. Either read failing gives null. */
function readQueueRuns() {
  let runs = null;
  let open = null;
  try {
    runs = JSON.parse(gh(['run', 'list', '--limit', '200', '--json', 'databaseId,status,event,headBranch,workflowName'], { timeout: 60000 }));
    open = JSON.parse(gh(['pr', 'list', '--state', 'open', '--search', `head:${QUEUE_BRANCH_PREFIX}`, '--limit', '100', '--json', 'headRefName', '--jq', '[.[].headRefName]'], { timeout: 60000 }));
  } catch {}
  return [runs, open];
}
function cancelRun(id) {
  try {
    gh(['run', 'cancel', String(id)], { timeout: 30000 });
    return 'cancelled';
  } catch (e) {
    return `failed: ${String(e.message || e).split('\n')[0]}`;
  }
}
function rootFreeBytes() {
  try {
    const f = statfsSync('/');
    return f.bavail * f.bsize;
  } catch {
    return null;
  }
}
function postDiskAlarm(cwd, freeBytes) {
  let paths = null;
  try {
    const rootDev = statSync('/').dev;
    const onRoot = (p) => {
      try {
        return statSync(p).dev === rootDev;
      } catch {
        return false;
      }
    };
    paths = removableOn(sh(process.execPath, ['tools/wt-done.mjs', '--list'], { cwd, timeout: 180000 }), onRoot);
  } catch {}
  try {
    sh(path.join(homedir(), '.local', 'bin', 'agent-board'), ['--as', 'pr-walker', 'post', WAKE_THREAD, diskAlarmText(freeBytes, paths), '--kind', 'warning'], { timeout: 20000 });
    return 'posted';
  } catch (e) {
    return `failed: ${String(e.message || e).split('\n')[0]}`;
  }
}
function postWake(p) {
  try {
    sh(path.join(homedir(), '.local', 'bin', 'agent-board'), ['--as', 'pr-walker', 'post', WAKE_THREAD, wakeText(p.numbers), '--to', p.bird, '--kind', 'note'], { timeout: 20000 });
    return 'posted';
  } catch (e) {
    return `failed: ${String(e.message || e).split('\n')[0]}`;
  }
}

/* ── A RED THE WALKER CANNOT CLEAR REACHES ITS AUTHOR ─────────────────────────────────────────────
   Measured 2026-11-26 (board #9134): an owner alert went to the landing page and the journal only, so
   a coder heard of a red PR when a peer read the page and relayed it (Kestrel → Crane, #9077). The
   board nudge wakes the pane for an addressed entry, so the missing part was the entry. `fresh` is
   freshAlerts' list, so each (PR, kind, head) is posted once; a new push is a new head and posts again.
   A post that fails is not retried: the landing page still shows the alert. */
export function planOwnerNotes(fresh, rows) {
  const out = [];
  for (const al of fresh || []) {
    if (!OWNER_KINDS.includes(al.kind)) continue;
    const r = (rows || []).find((x) => x.number === al.number);
    if (!r || !NOTE_BIRDS.includes(r.bird)) continue;
    out.push({ bird: r.bird, number: al.number, kind: al.kind, headSha: r.headSha, why: al.why });
  }
  return out;
}
export function ownerNoteText(n) {
  return [
    `#${n.number} needs you (${n.kind}) on head ${String(n.headSha || '').slice(0, 9)}: ${n.why}.`,
    '',
    'The walker can do no more for this head. It posts this once for each PR, kind and head.',
    'Read the PR: `gh pr checks ' + n.number + '`. A new push starts a new head.'
  ].join('\n');
}
function postOwnerNote(n) {
  try {
    sh(path.join(homedir(), '.local', 'bin', 'agent-board'), ['--as', 'pr-walker', 'post', WAKE_THREAD, ownerNoteText(n), '--to', n.bird, '--kind', 'note'], { timeout: 20000 });
    return 'posted';
  } catch (e) {
    return `failed: ${String(e.message || e).split('\n')[0]}`;
  }
}

export function installText() {
  return [
    '# pr-walker — install on the primary development machine (owner runs this; the PR does not)',
    'systemctl --user disable --now tepna-walker.service 2>/dev/null; true   # the old queue-file walker',
    'git -C ~/Tepna worktree add ~/wt-walker-timer --detach origin/main      # the walker’s OWN checkout',
    'ln -s ~/Tepna/node_modules ~/wt-walker-timer/node_modules',
    'cp ~/Tepna/tools/systemd/tepna-pr-walker.{service,timer} ~/.config/systemd/user/',
    'systemctl --user daemon-reload && systemctl --user enable --now tepna-pr-walker.timer',
    'systemctl --user start tepna-pr-walker.service                          # one pass now',
    'journalctl --user -u tepna-pr-walker.service -n 30 --no-pager'
  ].join('\n');
}

function selftest() {
  const req = ['test', 'biome'];
  const G = [
    { name: 'test', bucket: 'pass' },
    { name: 'biome', bucket: 'pass' }
  ];
  const mk = (o) => ({ number: 1, isDraft: true, mergeState: 'CLEAN', labels: [], checks: G, readable: true, headSha: 'a'.repeat(40), updatedAtMs: 0, branch: 'claude/x', ...o });
  let ran = 0;
  const eq = (a, b, m) => {
    ran++;
    if (a !== b) throw new Error(`${m}: ${a} !== ${b}`);
  };
  eq(classify(mk({}), req).state, 'green', 'green draft');
  /* ── A DECLARATION THAT SAYS "NOT" CLOSES NOTHING (board #19317 F2). Each plant closed a row on main. ── */
  {
    const K = '2026-01-03-open-reachable';
    const K2 = '2026-01-04-second-row';
    const n = (body) => parseResidueFixed(body).length;
    eq(n(`Residue-fixed: ${K}`), 1, 'CONTROL: a plain declaration names its key');
    eq(n(`Residue-fixed: ${K}, ${K2}`), 2, 'CONTROL: two keys with a comma');
    eq(n(`Residue-fixed: \`${K}\` \`${K2}\``), 2, 'CONTROL: two keys in backticks');
    eq(n(`**Residue-fixed: ${K}**`), 1, 'CONTROL: a bold whole-line declaration');
    eq(n(`Residue-fixed: none. Not ${K}, that row stays open.`), 0, 'a line that says the row is NOT fixed closes nothing');
    eq(n(`Residue-fixed: ${K} (leg 1 only; leg 2 stays open)`), 0, 'a key with a condition after it closes nothing');
    eq(n(`Residue-fixed: ${K} and ${K2}`), 0, 'a word between two keys closes nothing');
    eq(n(`Text.\n\n\`\`\`\nResidue-fixed: ${K}\n\`\`\`\n`), 0, 'a declaration inside a code fence is a quotation');
    eq(n(`~~~text\nResidue-fixed: ${K}\n~~~\n\nResidue-fixed: ${K2}`), 1, 'the declaration after a closed fence is read');
    eq(parseResidueFixed(`\`\`\`\nResidue-fixed: ${K}\n\`\`\`\nResidue-fixed: ${K2}`)[0], K2, 'and it is the key outside the fence');
    eq(n(`Use \`\`\`x\`\`\` here.\nResidue-fixed: ${K}`), 1, 'a code span of three backticks on one line opens no fence');
    const decl = residueDeclLines(`Residue-fixed: none. Not ${K}.\n\n\`\`\`\nResidue-fixed: ${K2}\n\`\`\``);
    eq(decl.length, 1, 'the line that closes nothing is still reported as a declaration, and the fenced line is not');
    eq(decl[0].keys.length, 0, 'and it reads no key');
  }
  {
    /* A closure that waits stays readable after its merge leaves the window. Each step is one pass. */
    const K = '2020-01-07-a-row-that-waits';
    const L = '2020-01-08-a-row-that-arrives-late';
    const row = (k, st) => `| ${k} | 2020-01-07 | \`x\` | d | e | ${st} |\n`;
    const pr = (number, key) => ({ number, body: key ? `Residue-fixed: ${key}` : '' });
    const fresh = [pr(900), pr(901)];
    const pass = (merged, older, led, st, waits) => {
      const pc = planClosures(mergesToClose(merged, older, st.waiting), led, st.done, 1e12);
      for (const x of pc.notes) st.done[x.key] = `note:${x.why}`;
      for (const x of pc.absent) st.done[x.key] = 'absent:no such row on main@0';
      if (!waits) for (const x of pc.close) st.done[x.key] = 'pr:77';
      st.waiting = waitingAfter(st.waiting, pc, st.done, [...merged, ...older]);
      return pc.close.map((x) => `${x.key}#${x.number}`).join();
    };
    const st = { waiting: undefined, done: {} };
    eq(pass([pr(7, K)], [], row(K, 'OPEN'), st, true), `${K}#7`, 'pass 1 plans the closure, and it waits');
    eq(pass(fresh, [pr(7, K), pr(8, L)], row(K, 'OPEN'), st, true), `${K}#7`, 'pass 2 still plans it, with its merge past the window');
    eq(st.waiting[L], undefined, 'an old merge that no pass planned is not picked up');
    eq(planClosures(mergesToClose(fresh, [pr(7, K)], {}), row(K, 'OPEN'), {}, 1e12).close.length, 0, 'CONTROL: with no memory the same pass loses it');
    st.done[K] = `failed:x@${1e12 - 1000}`;
    eq(pass(fresh, [pr(7, K)], row(K, 'OPEN'), st, true), '', 'a failed closure waits for its hour');
    eq(st.waiting[K], 7, 'and the memory keeps it for the retry');
    st.done[K] = 'failed:x@0';
    eq(pass(fresh, [pr(7, K)], row(K, 'OPEN'), st, false), `${K}#7`, 'the retry writes it');
    eq(JSON.stringify(st.waiting), '{}', 'a written closure leaves the memory');
    const late = { waiting: {}, done: {} };
    eq(pass([pr(8, L)], [], '', late, true), '', 'a row that is not on main yet closes nothing');
    eq(pass(fresh, [pr(8, L)], row(L, 'OPEN'), late, false), `${L}#8`, 'and it closes when the row arrives after the window moved');
    const byHand = { waiting: { [K]: 7 }, done: {} };
    eq(pass(fresh, [pr(7, K)], row(K, 'fixed #7'), byHand, true) + JSON.stringify(byHand.waiting), '{}', 'a row that a hand closed leaves the memory');
    eq(JSON.stringify(waitingAfter({ [K]: 7 }, { close: [], absent: [] }, {}, fresh)), '{}', 'a merge past the scan leaves the memory');
    const src = readFileSync(new URL(import.meta.url), 'utf8');
    eq(src.split('planClosures(' + 'mergesToClose(snap.merged, snap.older, state.closeWaiting), led').length, 2, 'the pass plans over the memory');
    eq(src.split('if (!opts.dryRun) ' + 'state.closeWaiting = waitingAfter(').length, 2, 'the pass writes the memory, and a dry run does not');
  }
  eq(classify(mk({ labels: [HOLD_LABEL] }), req).state, 'held', 'held');
  /* A PR from a fork: each state that gives one of ours an action gives an outside PR none. */
  {
    const src = readFileSync(new URL(import.meta.url), 'utf8');
    eq(isOutside({ isCrossRepository: true }), true, 'outside: a fork');
    eq(isOutside({ isCrossRepository: false }), false, 'outside: our own branch is not');
    eq(isOutside({}), true, 'outside: an absent field counts as a fork');
    eq(isOutside({ isCrossRepository: null }), true, 'outside: a null field counts as a fork');
    const ctxO = { nowMs: 9e12, mainMovedAtMs: 0, cap: 4, queueBot: 'kodiak' };
    const redO = [{ name: 'test', bucket: 'fail', link: 'https://github.com/x/y/actions/runs/42/job/7' }, G[1]];
    for (const [op, o] of [
      ['ready', {}],
      ['rebase', { mergeState: 'DIRTY' }],
      ['rebase', { mergeState: 'DIRTY', labels: [HOLD_LABEL] }],
      ['update', { mergeState: 'BEHIND', isDraft: false }],
      ['update', { mergeState: 'BEHIND', isDraft: false, labels: [HOLD_LABEL] }],
      ['rerun', { checks: redO }],
      ['rerun-all', { checks: redO.map((c) => ({ ...c, bucket: c.bucket === 'fail' ? 'cancel' : c.bucket })) }],
      ['merge', { isDraft: false }],
      ['requeue', { isDraft: false, queueTitle: 'Dequeued' }]
    ]) {
      const cx = op === 'requeue' ? { ...ctxO, queueBot: 'none' } : ctxO;
      const ops = (x) =>
        plan([classify(mk(x), req)], {}, cx)
          .actions.map((a) => a.op)
          .join(',');
      eq(ops(o), op, `outside · control: our own PR gets ${op}`);
      eq(ops({ ...o, outside: true }), '', `outside: a fork PR gets no ${op}`);
    }
    const copied = classify(mk({ number: 8, outside: true, isDraft: false, bird: 'heron', branch: `${QUEUE_BRANCH_PREFIX}x` }), req);
    eq(copied.bird, null, 'outside: the text of a fork PR names no bird');
    for (const [read, labels, want, m] of [
      [false, [OUTSIDE_LABEL], 'unlabel', 'a label with no status on the head comes off'],
      [true, [OUTSIDE_LABEL], '', 'a label with its status stays'],
      [null, [OUTSIDE_LABEL], '', 'an unread status takes no label off'],
      [false, [], '', 'no label, nothing to take off']
    ])
      eq(
        plan([classify(mk({ outside: true, outsideRead: read, labels }), req)], {}, ctxO)
          .actions.map((a) => a.op)
          .join(','),
        want,
        `outside: ${m}`
      );
    eq(plan([classify(mk({ outsideRead: false, labels: [OUTSIDE_LABEL] }), req)], {}, ctxO).actions[0].op, 'ready', 'outside: the label on our own PR changes nothing');
    const st = (context, state) => outsideRead(() => JSON.stringify({ statuses: [{ context, state }] }));
    eq(st(OUTSIDE_STATUS, 'success'), true, 'outside: the status is read');
    eq(st(OUTSIDE_STATUS, 'pending'), false, 'outside: a status that is not success does not count');
    eq(st('other', 'success'), false, 'outside: another status does not count');
    eq(
      outsideRead(() => '{}'),
      null,
      'outside: no list is unread, not empty'
    );
    eq(
      outsideRead(() => {
        throw new Error('HTTP 502');
      }),
      null,
      'outside: an API error is unread'
    );
    const calls = [];
    const un = act([{ op: 'unlabel', number: 7, headSha: 'a', why: 'w' }], {}, { gh: (c) => calls.push(c.join(' ')) });
    eq(calls[0], `pr edit 7 --remove-label ${OUTSIDE_LABEL}`, 'outside: the action takes off that one label');
    eq(un[0].signed && /removed the label/.test(calls[1]), true, 'outside: and the walker signs it');
    eq(src.split('commits/${p.headRefOid}' + '/status?per_page=100`').length, 2, 'outside: the snapshot reads the status of the head');
    const plain = classify(mk({ number: 7, outside: true, isDraft: false }), req);
    const po = plan([plain, copied, classify(mk({ number: 9 }), req)], {}, { ...ctxO, cap: 1 });
    eq(po.nonDraft, 1, 'outside: a fork PR holds no pool slot');
    eq(po.actions.map((a) => `${a.op}:${a.number}`).join(','), 'ready:9', 'outside: our own draft still gets the slot');
    const pg = landingPage([copied], po, [], { at: 'x', requiredSource: 'y' });
    eq(pg.includes('#8 ready outside  outside, needs a reader\n'), true, 'outside: the page names the PR');
    eq(pg.includes('ALERT #8 outside: outside, needs a reader\n'), true, 'outside: the page carries the alert, whatever the branch name is');
    eq(src.split('title,body,' + "isCrossRepository'").length, 2, 'outside: the open list asks GitHub for the field');
    eq(src.split('outside: ' + 'isOutside(p),').length, 2, 'outside: the snapshot passes the field on');
    eq(src.split('mergedAt,headRefName,' + "isCrossRepository'").length, 2, 'outside: the merged list asks for the field');
    eq(
      ownMerges([{ number: 1, isCrossRepository: true }, { number: 2, isCrossRepository: false }, { number: 3 }])
        .map((x) => x.number)
        .join(','),
      '2',
      'outside: a merged fork PR closes no row and wakes no bird'
    );
    eq(src.split('const own = ' + 'ownMerges(all);').length, 2, 'outside: the snapshot filters the merged list');
    eq(src.split('newestMerges(' + 'own, ').length, 3, 'outside: both merge windows read our own merges only');
    for (const call of ['const inFlight = ' + 'ownPrs.find(', 'residuePrInFlight(' + 'ownPrs, ', 'const regenOpen = ' + 'ownPrs.find('])
      eq(src.split(call).length, 2, `outside: ${call} reads our own PRs only`);
  }
  eq(classify(mk({ mergeState: 'DIRTY' }), req).state, 'conflict', 'conflict');
  eq(classify(mk({ checks: [{ name: 'test', bucket: 'fail', link: 'https://github.com/x/y/actions/runs/42/job/7' }, G[1]] }), req).runIds[0], '42', 'run id');
  eq(classify(mk({ checks: [{ name: 'mutation', bucket: 'fail' }, ...G] }), req).state, 'green', 'advisory red');
  eq(classify(mk({ checks: [{ name: 'mutation', bucket: 'fail' }, ...G] }), []).state, 'red', 'fail closed');
  eq(classify(mk({ checks: [G[0]] }), req).state, 'stuck', 'stuck');
  eq(classify(mk({}), []).state, 'stuck', 'degraded: the mirror names what never arrived');
  eq(classify(mk({}), [], ['test', 'biome']).state, 'green', 'degraded: a satisfied mirror');
  /* The cancelled rung. A `cancel` bucket is terminal and it DID report, so before this rung every
     test fell through and the PR read `green` — which undrafts and merges it. */
  const CN = { name: 'test', bucket: 'cancel', link: 'https://github.com/x/y/actions/runs/77/job/3' };
  eq(classify(mk({ checks: [CN, G[1]] }), req).state, 'cancelled', 'a cancelled required check is not green');
  eq(classify(mk({ checks: [CN, G[1]] }), req).runIds[0], '77', 'the cancelled run id is carried, so it can be re-run');
  eq(classify(mk({ checks: [CN, G[1]] }), req).cancelled.join(','), 'test', 'the rung names the context it blocked on');
  eq(classify(mk({ checks: [{ name: 'mutation', bucket: 'cancel' }, ...G] }), req).state, 'green', "an advisory cancellation is not the queue's business");
  eq(classify(mk({ checks: [{ name: 'mutation', bucket: 'cancel' }, ...G] }), []).state, 'cancelled', 'fail closed: an unreadable ruleset makes every cancellation count');
  eq(
    classify(
      mk({
        checks: [
          { name: 'test', bucket: 'fail' },
          { name: 'biome', bucket: 'cancel' }
        ]
      }),
      req
    ).state,
    'red',
    'a red outranks a cancellation: code question before queue question'
  );
  const cn = (o) => mk({ number: 4, isDraft: false, checks: [CN, G[1]], ...o });
  const cc = plan([classify(cn({}), req)], { reruns: {}, rebased: {} }, { nowMs: 0, mainMovedAtMs: 0, cap: 4 });
  eq(cc.actions.map((a) => `${a.op}:${a.runIds.join('')}`).join(','), 'rerun-all:77', 'a cancelled required check re-runs the WHOLE run, never --failed');
  const cc2 = plan([classify(cn({}), req)], { reruns: { ['a'.repeat(40)]: 1 }, rebased: {} }, { nowMs: 0, mainMovedAtMs: 0, cap: 4 });
  eq(cc2.actions.length, 0, 'one rerun per head, a cancellation included');
  eq(cc2.alerts[0].kind, 'cancelled', 'an exhausted head alerts instead of looping');
  eq(
    signature({ op: 'rerun-all', number: 4, result: 'ok', why: 'w' }, '2026-11-02T19:45:00Z').includes('every job in the cancelled'),
    true,
    'the signature must not claim it re-ran FAILED jobs when it re-ran the whole run'
  );
  /* The unreadable update stamp, row `2026-11-21-the-walker-turns-an-unparseable-pr-stamp-into-epoch-zero`.
     A plant that restores `pr.updatedAtMs || 0` reds the last two legs, which is what makes them bite. */
  const QNOW = Date.parse('2026-11-22T12:00:00Z');
  eq(stampMs('2026-13-45T99:99Z'), null, 'an unparseable stamp is null, never 0');
  eq(stampMs(undefined), null, 'an absent stamp is null');
  eq(stampMs(Number.NaN), null, 'a NaN from Date.parse is null');
  eq(stampMs('2026-11-22T12:00:00Z'), QNOW, 'a readable stamp keeps its instant');
  eq(stampMs(QNOW), QNOW, 'a numeric stamp passes through');
  eq(newestMergeMs([{ mergedAt: '2026-11-22T12:00:00Z' }, { mergedAt: 'garbage' }]), QNOW, 'an unreadable mergedAt is skipped, not read as epoch 0');
  eq(newestMergeMs([{ mergedAt: 'garbage' }, {}]), null, 'no readable mergedAt is null, never 0');
  eq(newestMergeMs([]), null, 'no merge is null, never 0');
  eq(classify(mk({ updatedAtMs: Number.NaN }), req).updatedAtMs, null, 'classify carries the null and manufactures no zero');
  const quietPlan = (upd) => plan([classify(mk({ number: 9, isDraft: false, updatedAtMs: upd }), req)], { reruns: {}, rebased: {} }, { nowMs: QNOW, mainMovedAtMs: 0, cap: 4 });
  eq(quietPlan(QNOW - (KODIAK_IDLE_MIN + 10) * 60000).actions[0].op, 'merge', 'control: a stamp older than the idle wait still merges');
  eq(quietPlan(QNOW - 60000).actions.length, 0, 'control: a fresh stamp waits');
  eq(quietPlan(Number.NaN).actions.length, 0, 'an unreadable stamp plans NO action, where epoch zero merged');
  eq(quietPlan(Number.NaN).alerts[0].kind, 'stamp-unreadable', 'it names the refusal instead');
  const quietNoMain = plan([classify(mk({ number: 10, isDraft: false, updatedAtMs: QNOW - (KODIAK_IDLE_MIN + 10) * 60000 }), req)], { reruns: {}, rebased: {} }, { nowMs: QNOW, cap: 4 });
  eq(quietNoMain.actions.length, 1, 'an absent main-move still plans one action');
  eq(quietNoMain.actions[0]?.op, 'merge', 'an absent main-move leaves the quiet window on the PR stamp');
  {
    const jp = (prs) =>
      plan(
        prs.map((o) => classify(mk(o), req)),
        { reruns: {}, rebased: {} },
        { nowMs: QNOW, mainMovedAtMs: 0, cap: 8 }
      );
    const readied = (pl) =>
      pl.actions
        .filter((a) => a.op === 'ready')
        .map((a) => a.number)
        .join(',');
    eq(juniorSuffix('claude/x-osn'), 'osn', 'junior: -osn is a junior suffix');
    eq(juniorSuffix('claude/x-osp'), null, 'junior: a senior suffix is not capped');
    eq(juniorSuffix('claude/x-cr1-y'), null, 'junior: the suffix is the END of the branch');
    eq(juniorSuffix(undefined), null, 'junior: no branch is not a junior');
    const busy = jp([
      { number: 2, branch: 'claude/a-osn', isDraft: false },
      { number: 3, branch: 'claude/b-osn' }
    ]);
    eq(readied(busy), '', 'junior: a second PR stays draft while one is out');
    eq(busy.alerts.find((a) => a.number === 3)?.kind, 'junior-cap', 'junior: the refusal is named');
    eq(readied(jp([{ number: 3, branch: 'claude/b-osn' }])), '3', 'junior: a lone junior draft is readied');
    eq(
      readied(
        jp([
          { number: 3, branch: 'claude/b-osn' },
          { number: 4, branch: 'claude/c-osn' }
        ])
      ),
      '3',
      'junior: two green drafts ready ONE in a pass'
    );
    eq(
      readied(
        jp([
          { number: 2, branch: 'claude/a-mgs', isDraft: false },
          { number: 3, branch: 'claude/b-osn' }
        ])
      ),
      '3',
      'junior: the cap is per junior'
    );
    eq(
      readied(
        jp([
          { number: 2, branch: 'claude/a-osp', isDraft: false },
          { number: 3, branch: 'claude/b-osp' }
        ])
      ),
      '3',
      'junior: a senior lane is not capped'
    );
    eq(OWNER_KINDS.includes('junior-cap'), true, 'junior: the junior hears of the refusal once per head');
  }
  eq(fallbackDrift(['test', 'biome'], ['test']).missing.join(','), 'biome', 'drift names the lag');
  eq(fallbackDrift([], ['test']).readable, false, 'an unreadable ruleset judges no mirror');
  eq(classify(mk({ readable: false }), req).state, 'unknown', 'unreadable');
  const p = plan(
    [classify(mk({ number: 5 }), req), classify(mk({ number: 3 }), req), ...[1, 2, 3].map((n) => classify(mk({ number: 10 + n, isDraft: false }), req))],
    { reruns: {}, rebased: {} },
    { nowMs: 0, mainMovedAtMs: 0, cap: 4 }
  );
  eq(p.actions.length, 1, 'one slot');
  eq(p.actions[0].number, 3, 'oldest first');
  const held = plan([classify(mk({ number: 7, isDraft: false, labels: [HOLD_LABEL], mergeState: 'BEHIND' }), req)], { reruns: {}, rebased: {} }, { nowMs: 0, mainMovedAtMs: 0, cap: 4 });
  eq(held.actions.map((a) => `${a.op}:${a.number}`).join(','), 'update:7', 'held behind ⇒ update at once');
  eq(
    plan([classify(mk({ number: 7, labels: [HOLD_LABEL], mergeState: 'BEHIND' }), req)], { reruns: {}, rebased: {} }, { nowMs: 0, mainMovedAtMs: 0, cap: 4 }).actions.length,
    0,
    'held DRAFT behind ⇒ nothing'
  );
  eq(plan([classify(mk({ number: 7, isDraft: false, labels: [HOLD_LABEL] }), req)], { reruns: {}, rebased: {} }, { nowMs: 0, mainMovedAtMs: 0, cap: 4 }).actions.length, 0, 'held current ⇒ nothing');
  const hd = plan([classify(mk({ number: 8, labels: [HOLD_LABEL], mergeState: 'DIRTY' }), req)], { reruns: {}, rebased: {} }, { nowMs: 0, mainMovedAtMs: 0, cap: 4 });
  eq(hd.actions.map((a) => `${a.op}:${a.number}`).join(','), 'rebase:8', 'held conflicting ⇒ one rebase');
  const two = plan(
    [
      classify(mk({ number: 8, labels: [HOLD_LABEL], mergeState: 'DIRTY', headSha: 'a'.repeat(40) }), req),
      classify(mk({ number: 9, labels: [HOLD_LABEL], mergeState: 'DIRTY', headSha: 'b'.repeat(40) }), req)
    ],
    { reruns: {}, rebased: {} },
    { nowMs: 0, mainMovedAtMs: 0, cap: 4 }
  );
  eq(`${two.actions.filter((a) => a.op === 'rebase').length}:${two.alerts.length}`, '1:0', 'two conflicting PRs ⇒ one rebase this pass, and the other is neither marked nor alerted');
  const hd2 = plan(
    [classify(mk({ number: 8, labels: [HOLD_LABEL], mergeState: 'DIRTY' }), req)],
    { reruns: {}, rebased: { [mk({}).headSha]: 'stopped:rebase-safe' } },
    { nowMs: 0, mainMovedAtMs: 0, cap: 4 }
  );
  eq(`${hd2.actions.length}:${hd2.alerts[0] && hd2.alerts[0].kind}`, '0:hand-rebase', 'held conflicting, stopped once ⇒ an alert, never a second try');
  const sig = signature({ op: 'ready', number: 3, result: 'ok', why: 'green draft, pool 1/4' }, '2026-11-01T11:45:09.000Z');
  eq(/^🚶 \*\*The fleet walker marked this PR ready for review \(undrafted\)\*\* at 11:45 UTC, 2026-11-01\./.test(sig), true, 'signature names the walker, the action and the time');
  eq(signature({ op: 'ready', number: 3, result: 'failed: x', why: 'w' }, '2026-11-01T11:45:09Z'), null, 'a failed action signs nothing');
  eq(signature({ op: 'rebase', number: 3, result: 'stopped', why: 'w' }, '2026-11-01T11:45:09Z'), null, 'a stopped rebase signs nothing');
  const used = { stderr: "fatal: 'claude/x-hrn' is already used by worktree at '/w'\n" };
  eq(stepResult('checkout', used), "stopped:checkout: fatal: 'claude/x-hrn' is already used by worktree at '/w'", 'a stop names the step that failed and its first stderr line');
  eq(stepResult('rebase-safe', {}), 'stopped:rebase-safe', 'a stop with no message still names its step');
  const noisy = { stderr: 'From https://github.com/o/r\n * branch            main       -> FETCH_HEAD\n   1a2b3c4d..5e6f7a8b  main -> origin/main\nError: Command failed: git rebase --continue\n' };
  eq(stepResult('rebase-safe', noisy), 'stopped:rebase-safe: Error: Command failed: git rebase --continue', 'fetch progress never stands in for the reason a step stopped');
  const verdict = { stderr: 'From https://github.com/o/r\nwarning: x\n✕ SOURCE CONFLICT — stopping.\n' };
  eq(stepResult('rebase-safe', verdict), 'stopped:rebase-safe: ✕ SOURCE CONFLICT — stopping.', "the tool's own ✕ verdict line wins over an earlier warning");
  eq(stepResult('rebase-safe', { stderr: 'From https://github.com/o/r\n' }), 'stopped:rebase-safe', 'stderr of fetch noise alone names the step and no fake reason');
  eq(signature({ op: 'rebase', number: 3, result: 'stopped:push: x', why: 'w' }, '2026-11-01T11:45:09Z'), null, 'a step-named stop signs nothing');
  const hr = plan(
    [classify(mk({ number: 9, isDraft: false, mergeState: 'DIRTY' }), req)],
    { reruns: {}, rebased: { [mk({}).headSha]: 'stopped:rebase-safe' } },
    { nowMs: 0, mainMovedAtMs: 0, cap: 4 }
  );
  eq(hr.alerts[0].why.startsWith('rebase stopped:rebase-safe on '), true, 'the hand-rebase alert names the step, never rebase-safe by default');
  /* ── cleanWorktree: what it restores, and what it refuses to touch ── */
  const fakeGit = (before, after) => {
    const calls = [];
    let cur = before;
    const g = (...args) => {
      calls.push(args.join(' '));
      if (args[0] === 'status') return cur.join('\n');
      if (args[0] === 'checkout' || args[0] === 'clean' || args[0] === 'commit') {
        cur = after || [];
        return '';
      }
      return '';
    };
    g.calls = calls;
    return g;
  };
  const GEN = new Set(['PAT Feasibility.html', 'OxyDex.html', 'docs/TOOLS-INDEX.md']);
  const g1 = fakeGit([]);
  eq(cleanWorktree(g1, GEN), 'clean', 'an undirtied checkout needs no restore');
  eq(
    g1.calls.some((c) => c.startsWith('checkout')),
    false,
    'a clean checkout is never checked out'
  );
  const g2 = fakeGit([' M "PAT Feasibility.html"', ' M OxyDex.html']);
  eq(cleanWorktree(g2, GEN), 'restored: 2 generated path(s)', 'two dirty generated paths are restored');
  eq(g2.calls.includes('checkout -- PAT Feasibility.html OxyDex.html'), true, 'the restore is quoted out and passed by path');
  const g3 = fakeGit([' M ecgdex-dsp.js']);
  eq(cleanWorktree(g3, GEN), 'refused: 1 dirty path(s) outside the generated set: ecgdex-dsp.js', 'a dirty source file is refused by name');
  eq(
    g3.calls.some((c) => c.startsWith('checkout')),
    false,
    'a refusal discards nothing'
  );
  const g4 = fakeGit([' M OxyDex.html', ' M tests/dex-tests.js']);
  eq(/^refused: 1 /.test(cleanWorktree(g4, GEN)), true, 'one source path among generated ones refuses the whole set');
  eq(
    g4.calls.some((c) => c.startsWith('checkout')),
    false,
    'a mixed tree is not partly restored'
  );
  const g5 = fakeGit(['?? OxyDex.html']);
  eq(/^refused: /.test(cleanWorktree(g5, GEN)), true, 'an untracked path is refused — a restore cannot restore it');
  const g6 = fakeGit([' M OxyDex.html']);
  eq(cleanWorktree(g6, null), 'refused: the generated set is unreadable, so every dirty path reads as source', 'an unreadable builder list fails closed');
  eq(
    g6.calls.some((c) => c.startsWith('checkout')),
    false,
    'a fail-closed set discards nothing'
  );
  const g7 = fakeGit([' M OxyDex.html'], [' M OxyDex.html']);
  eq(cleanWorktree(g7, GEN), 'still-dirty: 1 path(s) survived the restore', 'a restore that changed nothing says so rather than reading clean');
  const g8 = fakeGit(['R  old.html -> "PAT Feasibility.html"']);
  eq(/^refused: /.test(cleanWorktree(g8, GEN)), true, 'a rename into a generated path is refused, not restored');
  /* 🔴 THE REFUSAL NAMED 1 OF 3, 2026-11-10. A refusal restores nothing, so a dirty GENERATED path
     blocks the detach beside it exactly as a source path does. The message owes both partitions. */
  const gR = fakeGit([' M tests/dex-tests.js', ' M Integrator.html', ' M docs/Integrator.html']);
  const mR = cleanWorktree(gR, new Set(['Integrator.html', 'docs/Integrator.html']));
  eq(/^refused: 1 dirty path\(s\) outside the generated set: tests\/dex-tests\.js;/.test(mR), true, 'a refusal still leads with the paths outside the set');
  eq(mR.includes('2 generated path(s) stay dirty and unrestored: Integrator.html, docs/Integrator.html'), true, 'a refusal names the generated paths it left dirty');
  eq(['tests/dex-tests.js', 'Integrator.html', 'docs/Integrator.html'].filter((q) => mR.includes(q)).length, 3, 'all three paths that abort the step beside it are named');
  eq(cleanWorktree(g3, GEN).includes('stay dirty'), false, 'a refusal over no dirty generated path adds no second clause');
  const gT = fakeGit([' M a.js', ' M b.js', ' M c.js', ' M d.js', ' M e.js', ' M f.js']);
  eq(/outside the generated set: a\.js, b\.js, c\.js, d\.js \(\+2 more\)$/.test(cleanWorktree(gT, GEN)), true, 'a cut list says how many paths it cut');
  /* 🔴 THE MEASURED WEDGE, 2026-11-10. A rebase rebuilds `provenance/<App>.json`, and no builder
     list names a path under `provenance/`, so exact membership read the fragment as somebody's work
     and refused. `rebase-safe.classify()` answers it `generated` by prefix, and it is the reader the
     rebase itself used. 108 passes refused in one day over the three paths of this first case. */
  const WEDGE = new Set([...GEN, 'Integrator.html', 'docs/Integrator.html']);
  const g9 = fakeGit([' M Integrator.html', ' M docs/Integrator.html', ' M provenance/Integrator.json']);
  eq(cleanWorktree(g9, WEDGE), 'restored: 3 generated path(s)', 'the three paths that wedged the walker are restored');
  const g10 = fakeGit([' M provenance/Integrator.json']);
  eq(cleanWorktree(g10, GEN), 'restored: 1 generated path(s)', 'a provenance fragment is generated by prefix');
  eq(GEN.has('provenance/Integrator.json'), false, 'and no builder list holds that path, so membership alone refuses it');
  const g11 = fakeGit([' M provenance/../oxydex-dsp.js']);
  eq(/^refused: /.test(cleanWorktree(g11, GEN)), true, 'a path that traverses out of provenance/ is source, so it is still refused');
  /* ── A new file of the build, in a real git tree: the fake one cannot fold a folder into one row ── */
  {
    const tmp = mkdtempSync(path.join(tmpdir(), 'walker-new-doc-'));
    const env = withoutCallerGitEnv();
    const own = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
    const rg = (...a) => execFileSync('git', [...own, ...a], { cwd: tmp, encoding: 'utf8', env });
    const put = (p, t) => {
      mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true });
      writeFileSync(path.join(tmp, p), t);
    };
    const has = (p) => existsSync(path.join(tmp, p));
    try {
      rg('init', '-q');
      put('OxyDex.html', 'v1');
      put('docs/a.md', 'a');
      rg('add', '.');
      rg('commit', '-q', '-m', 'base');
      const NEW = new Set([...GEN, 'docs/uploads/a.edf', 'docs/uploads/b.edf', 'uploads/golden.json']);
      const fill = () => {
        put('OxyDex.html', 'v2');
        put('docs/uploads/a.edf', 'a');
        put('docs/uploads/b.edf', 'b');
      };
      fill();
      eq(rg('status', '--porcelain').includes('?? docs/uploads/\n'), true, 'CONTROL: a plain status folds the new folder into one row');
      eq(cleanWorktree(rg, NEW), 'restored: 1 generated path(s); removed: 2 new build file(s) under docs/', 'the new build files of a new folder go');
      eq(rg('status', '--porcelain'), '', 'and the tree is clean for the detach');
      fill();
      put('docs/uploads/note.txt', 'the only copy');
      eq(
        cleanWorktree(rg, NEW),
        'refused: 1 dirty path(s) outside the generated set: docs/uploads/note.txt; 3 generated path(s) stay dirty and unrestored: OxyDex.html, docs/uploads/a.edf, docs/uploads/b.edf',
        'an unknown file beside them refuses the whole set by its own name'
      );
      eq(['docs/uploads/note.txt', 'docs/uploads/a.edf', 'docs/uploads/b.edf'].every(has), true, 'and the refusal removes nothing');
      rmSync(path.join(tmp, 'docs/uploads/note.txt'));
      eq(commitRebuild(rg, NEW), 'restored: 3 build output(s) left to the regeneration PR', 'the rebuild of an author branch drops the same new files');
      eq(rg('status', '--porcelain'), '', 'and it leaves none behind');
      for (const p of ['uploads/golden.json', 'provenance/New.json', 'docs/NEW-AUTHORED.md', 'new-tool.mjs']) {
        put(p, 'x');
        eq(cleanWorktree(rg, NEW), `refused: 1 dirty path(s) outside the generated set: ${p}`, `an untracked ${p} is still refused`);
        eq(has(p), true, `and ${p} stays`);
        rmSync(path.join(tmp, p));
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  /* ── commitRebuild: the rebuild rides the push, or nothing is pushed ── */
  const c1 = fakeGit([]);
  eq(commitRebuild(c1, GEN), 'nothing-to-commit', 'a rebase that moved no artifact commits nothing');
  eq(
    c1.calls.some((c) => c.startsWith('commit')),
    false,
    'a clean tree is never committed'
  );
  const c2 = fakeGit([' M "PAT Feasibility.html"', ' M OxyDex.html']);
  eq(commitRebuild(c2, GEN), 'restored: 2 build output(s) left to the regeneration PR', 'two rebuilt bundles do not ride an author PR');
  eq(c2.calls.includes('checkout HEAD -- PAT Feasibility.html OxyDex.html'), true, 'the restore is quoted out and passed by path');
  eq(
    c2.calls.some((c) => /^(add|commit)/.test(c)),
    false,
    'a rebuild of build outputs alone commits nothing'
  );
  const cReg = fakeGit([' M "PAT Feasibility.html"', ' M OxyDex.html']);
  eq(commitRebuild(cReg, GEN, `${REGEN_BRANCH_PREFIX}abc`), 'committed: 2 generated path(s)', 'the regeneration branch still carries its bundles');
  eq(cReg.calls.includes('add -- PAT Feasibility.html OxyDex.html'), true, 'the add is quoted out and passed by path');
  eq(
    cReg.calls.some((c) => c.startsWith('commit -m build: rebuild')),
    true,
    'the commit names itself as the rebuild'
  );
  eq(
    cReg.calls.some((c) => c.startsWith('checkout')),
    false,
    'and it restores none of them'
  );
  /* The #5797 shape: bundles and the fragments they move, in one rebuild. */
  const cMix = fakeGit([' M OxyDex.html', ' M provenance/OxyDex.json', '?? docs/TOOLS-INDEX.md']);
  eq(commitRebuild(cMix, GEN), 'committed: 1 generated path(s); 2 build output(s) left to the regeneration PR', 'a mixed rebuild is partitioned');
  eq(cMix.calls.includes('add -- provenance/OxyDex.json'), true, 'only the provenance fragment is added');
  eq(cMix.calls.includes('checkout HEAD -- OxyDex.html'), true, 'the tracked bundle goes back to HEAD');
  eq(cMix.calls.includes('clean -f -q -- docs/TOOLS-INDEX.md'), true, 'the untracked build output is removed by path');
  eq(cMix.calls.indexOf('checkout HEAD -- OxyDex.html') < cMix.calls.findIndex((c) => c.startsWith('commit')), true, 'the restore runs before the commit');
  const c3 = fakeGit(['?? docs/TOOLS-INDEX.md']);
  eq(commitRebuild(c3, GEN), 'restored: 1 build output(s) left to the regeneration PR', 'an untracked build output alone is removed, never committed');
  /* ── WK-2: a fragment the rebase resolved to main is regenerated before the push ── */
  eq(
    regenNodesFor([
      'provenance/OxyDex.json',
      'provenance/ECGDex.json',
      'provenance/OxyDex.json',
      'ecgdex-dsp.js',
      'provenance/index.json',
      'provenance/_meta.json',
      'provenance/sub/GlucoDex.json'
    ]).join(),
    'ECGDex,OxyDex',
    'WK-2 · the nodes of the PR-changed fragments, once each, sorted; the index, the meta file, a nested path and source name none'
  );
  eq(regenNodesFor([]).length + regenNodesFor(null).length, 0, 'WK-2 · no path names no node');
  {
    const ran = [];
    const runOk = (c, a) => ran.push(`${c} ${a.join(' ')}`);
    const ok = regenAndGate(['OxyDex'], runOk);
    eq(ran.join(' | '), 'node tools/regen-goldens.mjs --node OxyDex | node tests/verify-manifest.mjs', 'WK-3 · the node is regenerated, then the provenance gate runs, in that order');
    eq(ok, 'regen-ok: OxyDex', 'WK-3 · a green gate lets the push go');
    eq(regenAndGate([], runOk), 'regen-skipped: the PR changed no provenance fragment', 'WK-3 · a PR with no fragment runs nothing');
    eq(ran.length, 2, 'WK-3 · …and spawns nothing');
    const gate = (c, a) => {
      if (a[0] === 'tests/verify-manifest.mjs') throw Object.assign(new Error('x'), { stderr: '✕ PROVENANCE GATE FAILED — GATE B' });
    };
    const red = regenAndGate(['OxyDex'], gate);
    eq(red, 'stopped:regen-gate: ✕ PROVENANCE GATE FAILED — GATE B', 'WK-3 · a red gate stops the push and names the gate');
    eq(rebuildMayPush(red), false, 'WK-3 · …and no push reads it green');
    const boom = (c, a) => {
      if (a[0] === 'tools/regen-goldens.mjs') throw Object.assign(new Error('x'), { stderr: '✕ regenerator failed' });
    };
    eq(regenAndGate(['GlucoDex', 'OxyDex'], boom), 'stopped:regen:GlucoDex: ✕ regenerator failed', 'WK-3 · a regenerator that throws stops at its node, and the gate never runs');
  }
  /* ── Tern batch 104 A1 · A3 · A4 ── */
  {
    const rd = (res) => regenDecision({ mainSha: 'a'.repeat(40), last: { main: 'a'.repeat(40), result: res }, regenOpen: null, dryRun: false });
    eq(rd('opened:123').line, null, 'A1 · a regen that opened a PR stays silent');
    eq(rd('current').line, null, 'A1 · a current main stays silent');
    eq(
      rd('stopped:fetch: fatal: no origin').line,
      'ALERT regen: main@aaaaaaaaa was not rebuilt — stopped:fetch: fatal: no origin — standing until a later main builds',
      'A1 · a stopped build stays on the page'
    );
    for (const bad of ['no-worktree', 'dirty: the walker checkout was not clean', 'refused: x']) eq(/^ALERT regen: /.test(rd(bad).line), true, `A1 · "${bad}" holds an alert`);
    eq(rd('stopped:fetch').run, false, 'A1 · …and still does not re-run the same sha every pass');
    const e = classify(mk({ isDraft: false, checks: [] }), [], []);
    eq(e.state, 'stuck', 'A3 · an empty check list over an empty required set is not green');
    eq(e.why, 'no check reported and no required set — nothing was examined', 'A3 · …and says nothing was examined');
    eq(classify(mk({ isDraft: false, checks: [G[1]] }), [], []).state, 'green', 'A3 · control: one reported green check still reads green');
    const pg = (n) =>
      landingPage(
        Array.from({ length: n }, (_, i) => ({ number: i + 1, draft: false, state: 'green', why: 'w' })),
        { nonDraft: 0, cap: 8, alerts: [] },
        [],
        { at: 'T', requiredSource: 'r' }
      );
    eq(/^READ 0 PR\(s\)/m.test(pg(0)), true, 'A4 · an empty read says so on the page');
    eq(/^READ 0/m.test(pg(2)), false, 'A4 · control: a populated read adds no such line');
    const page0 = pg(0);
    const first = journalText(page0, [], null);
    eq(journalText(page0, [], first.body).text, 'pr-walker pass T · unchanged · open 0\n', 'A4 · the journal keeps the population when the page repeats');
  }
  const c4 = fakeGit([' M ecgdex-dsp.js']);
  eq(commitRebuild(c4, GEN), 'refused: 1 rebuilt path(s) outside the generated set: ecgdex-dsp.js', 'a dirty source file is refused by name');
  const cProv = fakeGit(['?? provenance/MotionDex.json']);
  eq(commitRebuild(cProv, GEN), 'committed: 1 generated path(s)', 'an untracked provenance fragment rides the push — a rebuild writes one');
  eq(
    c4.calls.some((c) => c.startsWith('commit')),
    false,
    'a refusal commits nothing'
  );
  const c5 = fakeGit([' M OxyDex.html', ' M tests/dex-tests.js']);
  eq(/^refused: 1 /.test(commitRebuild(c5, GEN)), true, 'one source path among rebuilt ones refuses the whole set');
  const c6 = fakeGit([' M OxyDex.html']);
  eq(commitRebuild(c6, null), 'refused: the generated set is unreadable, so every rebuilt path reads as source', 'an unreadable builder list fails closed');
  const c7 = fakeGit(['R  old.html -> "PAT Feasibility.html"']);
  eq(/^refused: /.test(commitRebuild(c7, GEN)), true, 'a rename into a generated path is refused — no rebuild renames');
  const cR = fakeGit([' M tests/dex-tests.js', ' M OxyDex.html']);
  const mC = commitRebuild(cR, GEN);
  eq(/^refused: 1 rebuilt path\(s\) outside the generated set: tests\/dex-tests\.js;/.test(mC), true, 'a rebuild refusal leads with the path outside the set');
  eq(mC.includes('1 generated path(s) stay dirty and uncommitted: OxyDex.html'), true, 'a rebuild refusal names the rebuilt path it left uncommitted');
  for (const [v, want] of [
    ['nothing-to-commit', true],
    ['committed: 1 generated path(s)', true],
    ['restored: 2 build output(s) left to the regeneration PR', true],
    ['refused: 1 rebuilt path(s) outside the generated set: a.js', false],
    ['still-dirty: 1 path(s) survived the commit', false]
  ])
    eq(rebuildMayPush(v), want, `"${v}" ${want ? 'lets' : 'stops'} the push`);
  const c8 = fakeGit([' M OxyDex.html'], [' M OxyDex.html']);
  eq(commitRebuild(c8, GEN), 'still-dirty: 1 path(s) survived the commit', 'a commit that left the path dirty says so rather than reading committed');
  {
    /* WLK-1 to WLK-3 (board #19745). On main each plant below passed: a stopped pass left no mark,
       the rebase ran before each later `ready`, and the earn step had no limit of its own. */
    const dirtySha = 'd'.repeat(40);
    const rowsW = [
      classify(mk({ number: 2, isDraft: false, mergeState: 'DIRTY', headSha: dirtySha }), req),
      classify(mk({ number: 5, headSha: '5'.repeat(40) }), req),
      classify(mk({ number: 6, headSha: '6'.repeat(40) }), req)
    ];
    const ctxW = { nowMs: 0, mainMovedAtMs: 0, cap: 8 };
    const stW = { reruns: {}, rebased: {} };
    const pW = plan(rowsW, stW, ctxW);
    eq(pW.actions.map((a) => `${a.op} #${a.number}`).join(' | '), 'rebase #2 | ready #5 | ready #6', 'WLK-2 · the plan still lists the rebase first, by PR number');
    const order = [];
    const saved = [];
    const ghW = (args) => order.push(args.slice(0, 3).join(' '));
    const doneW = act(pW.actions, stW, {
      gh: ghW,
      at: '2026-12-22T00:00:00Z',
      save: (s) => saved.push(JSON.stringify(s)),
      rebase: (a) => {
        order.push(`rebase ${a.number}`);
        return `pushed:${'e'.repeat(40)}`;
      }
    });
    eq(order.filter((o) => /^(pr ready|rebase)/.test(o)).join(' | '), 'pr ready 5 | pr ready 6 | rebase 2', 'WLK-2 · each `ready` runs before the rebase');
    eq(doneW.map((d) => d.op).join(','), 'ready,ready,rebase', 'WLK-2 · the rows come back in the order they ran');
    eq(saved.length, 1, 'WLK-1 · the state is saved one time before the rebase');
    eq(JSON.parse(saved[0]).rebased[dirtySha], REBASE_STARTED, 'WLK-1 · the saved state holds the mark of the head before the rebase starts');
    eq(stW.rebased[dirtySha], `pushed:${'e'.repeat(40)}`, 'WLK-1 · a rebase that ends replaces the mark with its result');
    /* A rebase that NEVER RETURNS is a pass that the unit stops: the file holds what the save wrote. */
    const afterStop = plan(rowsW, JSON.parse(saved[0]), ctxW);
    eq(afterStop.actions.map((a) => `${a.op} #${a.number}`).join(' | '), 'ready #5 | ready #6', 'WLK-1 · after a stopped pass the next plan starts no second rebase of that head');
    eq(afterStop.alerts.filter((a) => a.kind === 'hand-rebase' && a.number === 2).length, 1, 'WLK-1 · …and it alerts hand-rebase for that head');
    eq(
      afterStop.alerts.find((a) => a.kind === 'hand-rebase').why.startsWith('rebase started: the pass did not report an end on ddddddddd'),
      true,
      'WLK-1 · the alert says the pass did not report an end'
    );
    /* A rebase that THROWS. */
    const stT = { reruns: {}, rebased: {} };
    const savedT = [];
    const orderT = [];
    const doneT = act(plan(rowsW, stT, ctxW).actions, stT, {
      gh: (args) => orderT.push(args.slice(0, 3).join(' ')),
      at: '2026-12-22T00:00:00Z',
      save: (s) => savedT.push(JSON.stringify(s)),
      rebase: () => {
        throw new Error('the worktree is gone');
      }
    });
    eq(JSON.parse(savedT[0]).rebased[dirtySha], REBASE_STARTED, 'WLK-1 · a rebase that throws leaves a saved mark');
    eq(stT.rebased[dirtySha], REBASE_STARTED, 'WLK-1 · …and the mark stays in the state the pass saves at its end');
    eq(doneT.find((d) => d.op === 'rebase').result, 'failed: the worktree is gone', 'WLK-1 · the row of a thrown rebase names the failure');
    eq(orderT.filter((o) => o.startsWith('pr ready')).length, 2, 'WLK-2 · a rebase that throws costs no `ready`');
    /* A save that fails starts no rebase. */
    let ranRebase = false;
    const stS = { reruns: {}, rebased: {} };
    const doneS = act(plan(rowsW, stS, ctxW).actions, stS, {
      gh: () => {},
      at: '2026-12-22T00:00:00Z',
      save: () => {
        throw new Error('disk full');
      },
      rebase: () => {
        ranRebase = true;
        return 'pushed:x';
      }
    });
    eq(ranRebase, false, 'WLK-1 · a save that fails starts no rebase');
    eq(doneS.find((d) => d.op === 'rebase').result, 'failed: disk full', 'WLK-1 · …and the row names the failed save');
    /* WLK-3 · a real child that does not end, with a grandchild below it. */
    /* `timeout` returns when its own child ends. The kernel can still hold the grandchild for a moment, and
       then hold it as a zombie until its new parent reads the exit. One question at once read `alive` in CI on
       three pull requests (board #20047), so this asks again until the limit. A zombie has ended. */
    const stateAfter = (pid, limitMs) => {
      for (const end = Date.now() + limitMs; ; ) {
        try {
          process.kill(pid, 0);
          if (/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'))) return 'gone';
        } catch (e) {
          if (e.code === 'ESRCH') return 'gone';
        }
        if (Date.now() >= end) return 'alive';
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    };
    eq(REBASE_LIMIT_S < 20 * 60, true, 'WLK-3 · the limit of the earn step is below the 20 min of the unit');
    eq(runLimited('sh', ['-c', 'echo hi'], 5), 'hi\n', 'WLK-3 · a command that ends in time returns its output');
    let plain = null;
    try {
      runLimited('sh', ['-c', 'echo "✕ SOURCE CONFLICT" >&2; exit 3'], 5);
    } catch (e) {
      plain = e;
    }
    eq(`${plain && plain.status}:${Boolean(plain && plain.timedOut)}`, '3:false', 'WLK-3 · a command that fails in time keeps its own exit code');
    eq(stepResult('rebase-safe', plain), 'stopped:rebase-safe: ✕ SOURCE CONFLICT', 'WLK-3 · …and its own verdict line');
    const pidFile = path.join(tmpdir(), `pr-walker-limit-${process.pid}.pid`);
    let late = null;
    const t0 = Date.now();
    try {
      runLimited('sh', ['-c', `sleep 60 & echo $! > "${pidFile}"; wait`], 1);
    } catch (e) {
      late = e;
    }
    eq(Boolean(late && late.timedOut), true, 'WLK-3 · a command that does not end is stopped at the limit');
    eq(Date.now() - t0 < 20000, true, 'WLK-3 · …and the stop comes at the limit, not at the end of the command');
    eq(stepResult('rebase-safe', late), 'stopped:rebase-safe: ✕ TIME LIMIT — -c did not end in 1 s', 'WLK-3 · the stop reads as a `stopped:` line that names the step');
    let grandchild = 'unread';
    try {
      grandchild = stateAfter(Number(readFileSync(pidFile, 'utf8').trim()), 10000);
    } catch {}
    rmSync(pidFile, { force: true });
    eq(grandchild, 'gone', 'WLK-3 · the stop also ends the child of the child');
    /* The control: a process that nobody stopped reads as alive when the wait ends. A process that did not
       start has no number, and a question about no number also reads as alive, so ask for the number first. */
    const living = spawn('sleep', ['60'], { stdio: 'ignore' });
    living.on('error', () => {});
    try {
      eq(Number.isInteger(living.pid), true, 'WLK-3 · the control process started');
      eq(stateAfter(living.pid, 100), 'alive', 'WLK-3 · …and a process that still runs reads as alive');
      /* This test never returns to the event loop, so nothing reads the exit and the child stays a zombie. */
      living.kill('SIGKILL');
      eq(stateAfter(living.pid, 10000), 'gone', 'WLK-3 · …and a stopped process that nobody read yet has ended');
    } finally {
      living.kill('SIGKILL');
    }
  }
  {
    /* A re-run that THROWS still spends the head's one re-run, so the next pass alerts, not retries. */
    const sha = 'f'.repeat(40);
    const red = classify(mk({ isDraft: false, headSha: sha, checks: [{ name: 'test', bucket: 'fail', link: 'https://github.com/x/y/actions/runs/42/job/7' }, G[1]] }), req);
    const st = { reruns: {}, rebased: {} };
    const calls = [];
    const throwing = (args) => {
      calls.push(args.join(' '));
      throw new Error('run 42 cannot be rerun');
    };
    const first = plan([red], st, { nowMs: 0, mainMovedAtMs: 0, cap: 4 });
    eq(first.actions.map((a) => a.op).join(','), 'rerun', 'red head plans one rerun');
    const done = act(first.actions, st, { gh: throwing, at: '2026-11-07T00:00:00Z' });
    eq(/^failed: run 42 cannot be rerun/.test(done[0].result), true, 'the throw is reported as failed');
    eq(st.reruns[sha], 1, 'a failed rerun still counts against the head');
    eq(calls.length, 1, 'no signature comment for a failed rerun');
    const second = plan([red], st, { nowMs: 0, mainMovedAtMs: 0, cap: 4 });
    eq(second.actions.length, 0, 'second pass on the same head plans no rerun');
    eq(second.alerts.map((a) => a.kind).join(','), 'red', 'second pass hands the red to a coder');
  }
  // Regeneration pass (GENERATED-OUT-OF-PRS §5.3 stage 3).
  {
    // The stand-in has the type that `generatedSet` returns. Its legs run each time, so a wrong type shows with git readable too.
    const gen = new Set(['OxyDex.html', 'docs/OxyDex.html', 'provenance/OxyDex.json']);
    let genReal = null;
    try {
      genReal = generatedSet();
    } catch {
      genReal = null;
    }
    eq(planRegen('', gen).verdict, 'current', 'regen: a clean build is current');
    eq(planRegen(' M OxyDex.html\n', null).verdict, 'refused', 'regen: an unreadable set refuses');
    for (const [what, g] of [
      ['stand-in', gen],
      ['this tree', genReal]
    ]) {
      if (!g) continue; // git cannot answer here, and the stand-in legs still run
      eq(planRegen(' M oxydex-dsp.js\n', g).verdict, 'refused', `regen: a source path refuses (${what})`);
      eq(planRegen(' M provenance/OxyDex.json\n', g).verdict, 'refused', `regen: a provenance fragment is no build output (${what})`);
      const r = planRegen(' M OxyDex.html\n M docs/OxyDex.html\n', g);
      eq(r.verdict, 'stale', `regen: a moved bundle is stale (${what})`);
      eq(r.paths.join(','), 'OxyDex.html,docs/OxyDex.html', `regen: it carries exactly the moved outputs (${what})`);
      eq(planRegen('R  OxyDex.html -> X.html\n', g).verdict, 'refused', `regen: a rename refuses (${what})`);
    }
    /* §6.4 step 4 — the pass carries the identity of the code, and never an answer. */
    {
      const H1 = '0123456789ab';
      const H2 = 'ba9876543210';
      const frag = (mh, out, old = H1) =>
        JSON.stringify({ bundle: 'OxyDex.html', manifestHash: mh, fixtures: { a: { manifestHash: mh, outputHash: out }, b: { historical: true, manifestHash: old } } });
      const fix = (mh, v) => `{"v":${v},"code":{"manifestHash":"${mh}","computeHash":"${mh}"}}`;
      const F = 'provenance/OxyDex.json';
      const U = 'uploads/x.node-export.json';
      eq(identityOnly(F, frag(H1, 'aa'), frag(H2, 'aa')), true, 'identity: a fragment that moved only its bundle hash');
      eq(identityOnly(F, frag(H1, 'aa'), frag(H2, 'bb')), false, 'identity: a moved outputHash is an answer');
      eq(identityOnly(F, frag(H1, 'aa'), frag(H2, 'aa', H2)), false, 'identity: a historical record keeps the bundle that produced it');
      eq(identityOnly(F, frag(H1, 'aa'), frag(null, 'aa')), false, 'identity: an absent hash is no identity value');
      eq(identityOnly(F, frag(H1, 'aa'), '{'), false, 'identity: an unreadable fragment is no pass');
      eq(identityOnly('provenance/index.json', frag(H1, 'aa'), frag(H2, 'aa')), null, 'identity: a ledger of no node holds none');
      eq(identityOnly(U, fix(H1, 1), fix(H2, 1)), true, 'identity: a fixture that moved only its code block');
      eq(identityOnly(U, fix(H1, 1), fix(H2, 2)), false, 'identity: a moved value in a fixture is an answer');
      eq(identityOnly(U, fix(H1, 1), null), false, 'identity: an unread side is no pass');
      eq(identityOnly('oxydex-dsp.js', 'a', 'b'), null, 'identity: a source holds none');
      /* §6.4 step 2 — a PR may leave the identity out, and it may not write a wrong one. */
      {
        const H3 = 'aaaabbbbcccc';
        const V = '111122223333';
        const rec = (mh, o = {}) => ({ manifestHash: mh, inputs: ['open.csv'], outputHash: 'aa', ...o });
        const doc = (mh, fixtures) => JSON.stringify({ bundle: 'OxyDex.html', manifestHash: mh, fixtures });
        const closed = (mh, o = {}) => rec(mh, { inputs: ['closed.csv'], verifiedUnder: V, ...o });
        const committed = (i) => i === 'open.csv';
        const ask = (head, over = {}) => {
          const j = JSON.parse(head);
          return leaveIdentity(F, { head, base: doc(H1, { a: rec(H1), c: closed(H1) }), built: JSON.stringify({ ...j, manifestHash: H2 }), computeHash: V, committed, ...over });
        };
        const plain = doc(H1, { a: rec(H1), c: closed(H1), old: { historical: true, manifestHash: H3 } });
        const good = JSON.parse(ask(plain).text || '{}');
        eq([good.manifestHash, good.fixtures?.a.manifestHash, good.fixtures?.c.manifestHash].join(), [H2, H2, H2].join(), 'leave: the untouched identity becomes the built one');
        eq(good.fixtures?.old.manifestHash, H3, 'leave: a historical record keeps its bundle');
        eq(good.fixtures?.c.verifiedUnder, V, 'leave: the proof of a run is not written here');
        eq(/the change wrote/.test(ask(doc(H3, { a: rec(H1) })).why), true, 'leave: a wrong hash that the change wrote refuses');
        eq(/no build of the base/.test(ask(doc(H1, { a: rec(H3) })).why), true, 'leave: a wrong hash in one record refuses');
        eq(!!ask(doc(H1, { a: rec(H2) })).text, true, 'leave: a record that already holds the built hash passes');
        eq(!!ask(doc(H1, { a: rec(H1), n: rec(H1) })).text, true, 'leave: a new fixture on the base identity passes');
        eq(!!ask(doc(H1, { a: rec(H1, { outputHash: 'bb' }) })).text, true, 'leave: a moved answer with a committed input passes, because the suite runs it');
        eq(/c has no run under this code/.test(ask(plain, { computeHash: H3 }).why), true, 'leave: a closed fixture with no run under this code refuses');
        eq(/c has no run/.test(ask(plain, { computeHash: null }).why), true, 'leave: an absent compute hash proves no run');
        eq(/n has no run/.test(ask(doc(H1, { n: { manifestHash: H1, inputs: [] } })).why), true, 'leave: a fixture with no input owes a run');
        eq(/base/.test(ask(plain, { base: null }).why), true, 'leave: an unread base refuses');
        eq(/unreadable/.test(ask(plain, { base: '{' }).why), true, 'leave: a broken base refuses');
        eq(/more than the identity/.test(ask(plain, { built: doc(H2, {}) }).why), true, 'leave: a build that drops a record refuses');
        eq(buildFirstVerdict({ verdict: 'stale', paths: ['OxyDex.html'], other: [], identity: [F] }).line.includes(F), true, 'leave: the line names the fragment');
        eq(buildFirstVerdict({ verdict: 'refused', paths: [], other: [F], reason: 'x', left: ['why it refused'] }).line.includes('why it refused'), true, 'leave: a refusal names its cause');
      }
      if (genReal) {
        const says = (map) => (p) => (p in map ? map[p] : null);
        const both = ` M OxyDex.html\n M ${F}\n M ${U}\n`;
        const ok = planRegen(both, genReal, says({ [F]: true, [U]: true }));
        eq(ok.verdict, 'stale', 'identity: the pass carries the two files with the bundle');
        eq(ok.paths.join(','), `OxyDex.html,${F},${U}`, 'identity: and it names all three');
        const no = planRegen(both, genReal, says({ [F]: true, [U]: false }));
        eq(no.verdict, 'refused', 'identity: one moved answer refuses the whole pass');
        eq(no.reason.includes(U) && !no.reason.includes(F) && /moved answer/.test(no.reason), true, 'identity: and the reason names that file only');
        eq(planRegen(both, genReal).verdict, 'refused', 'identity: a caller with no reader refuses, as build-first does');
        eq(planRegen(`?? ${U}\n`, genReal, () => true).verdict, 'refused', 'identity: a new fixture is an answer');
        eq(planRegen(` D ${U}\n`, genReal, () => true).verdict, 'refused', 'identity: a deleted fixture is an answer');
        eq(planRegen(' M oxydex-dsp.js\n', genReal, says({})).reason.includes('no build output'), true, 'identity: a source keeps its own reason');
      }
    }
    const S = 'a'.repeat(40);
    eq(regenDecision({ mainSha: null }).run, false, 'regen: unreadable main does not build');
    eq(regenDecision({ mainSha: S, last: { main: S } }).line, null, 'regen: a built sha is silent');
    eq(regenDecision({ mainSha: S, last: {}, regenOpen: { number: 9 } }).run, false, 'regen: one PR in flight');
    eq(regenDecision({ mainSha: S, last: {}, dryRun: true }).run, false, 'regen: a dry run builds nothing');
    eq(regenDecision({ mainSha: S, last: { main: 'b' } }).run, true, 'regen: a new sha builds');
    const H = 3600000;
    eq(regenDecision({ mainSha: S, last: { main: 'b', openedAt: 10 * H }, nowMs: 11 * H }).run, false, 'regen: inside the window it waits');
    eq(/one per 180 min, next at 13:00Z/.test(regenDecision({ mainSha: S, last: { main: 'b', openedAt: 10 * H }, nowMs: 11 * H }).line), true, 'regen: the wait names the window and the next slot');
    eq(regenDecision({ mainSha: S, last: { main: 'b', openedAt: 10 * H }, nowMs: 13 * H }).run, true, 'regen: at the window edge it builds');
    eq(regenDecision({ mainSha: S, last: { main: 'b', openedAt: null }, nowMs: 11 * H }).run, true, 'regen: no recorded opening starts no wait');
    eq(regenDecision({ mainSha: S, last: { main: 'b', openedAt: 10 * H } }).run, true, 'regen: an unread clock starts no wait');
    eq(regenDecision({ mainSha: S, last: { main: 'b', openedAt: 12 * H }, nowMs: 11 * H }).run, true, 'regen: an opening in the future starts no wait');
    eq(regenDecision({ mainSha: S, last: { main: 'b', openedAt: 10 * H }, nowMs: 11 * H, windowMin: 30 }).run, true, 'regen: the window is a parameter');
    eq(regenDecision({ mainSha: S, last: {}, regenOpen: { number: 9 }, nowMs: 11 * H }).line.includes('#9'), true, 'regen: an open PR still answers before the window');
    /* THE AGE OF THE LAST BUILD (Tern #27782 §4): both wait lines say it, and no decision moves. */
    {
      const B = 'b'.repeat(40);
      const open = (x) => regenDecision({ mainSha: S, last: { main: B }, regenOpen: { number: 9 }, nowMs: 11 * H, ...x });
      const wait = (x) => regenDecision({ mainSha: S, last: { main: B, openedAt: 10 * H }, nowMs: 11 * H, ...x });
      for (const [name, f] of [
        ['open', open],
        ['window', wait]
      ]) {
        const r = f({ later: 2 });
        eq(r.run, false, `regen age: the ${name} wait still waits`);
        eq(/read main@bbbbbbbbb, and 2 other commit\(s\).*build\.mjs --all/.test(r.line), true, `regen age: the ${name} line names the build, the count and the command`);
        eq(/build\.mjs --all/.test(f({ later: 0 }).line), false, `regen age: the ${name} line is short when only the regeneration merged`);
        eq(/could not be counted/.test(f({ later: null }).line), true, `regen age: the ${name} line never reads an absent count as 0`);
      }
      eq(/build\.mjs --all/.test(open({ last: {}, later: 2 }).line), false, 'regen age: no recorded build makes no claim');
      eq(regenDecision({ mainSha: S, last: { main: B, openedAt: 10 * H }, nowMs: 13 * H, later: 2 }).run, true, 'regen age: the window edge still builds');
      const calls = [];
      const log = (c, args) => (calls.push([c, ...args].join(' ')), `${REGEN_SUBJECT} (#9)\nfix(oxydex): a source (#8)\n`);
      eq(laterMerges(log, B, S), 1, 'regen age: the count leaves out the regeneration commit');
      eq(calls.join(), `git log --format=%s ${B}..${S}`, 'regen age: and it reads the range from the build to main');
      eq(
        laterMerges(() => '', B, S),
        0,
        'regen age: an empty range is 0'
      );
      eq(laterMerges(log, null, S), null, 'regen age: no recorded build gives no count');
      const dead = () => {
        throw new Error('bad object');
      };
      eq(laterMerges(dead, B, S), null, 'regen age: a failed read gives no count');
      eq(/merges after that commit is not in this PR/.test(regenBody(['OxyDex.html'], S)), true, 'regen age: the body says what it cannot hold');
    }
    eq(REGEN_SUBJECT.startsWith('regen:'), true, 'regen: the subject carries the commit-shape prefix');
    eq(/^Rule 0: /.test(regenBody(['OxyDex.html'], S)), true, 'regen: the body opens with Rule 0');
    eq(/Fleet-Session: /.test(regenBody(['OxyDex.html'], S)), true, 'regen: the body carries the trailer');
    eq(/identity of the code/.test(regenBody(['OxyDex.html', 'provenance/OxyDex.json'], S)), true, 'identity: the body says what moved in a fragment');
    eq(/identity of the code/.test(regenBody(['OxyDex.html'], S)), false, 'identity: a body with bundles only makes no such claim');
  }
  /* BUILD-FIRST: a moved build output passes, a moved fragment refuses, an unread set cannot judge. */
  {
    const git =
      (map) =>
      (...a) => {
        const k = a.join(' ');
        if (!(k in map)) throw new Error(`no answer for ${k}`);
        return map[k];
      };
    const base = (map) => {
      try {
        return changeBase(git({ 'rev-parse HEAD': 'H\n', 'rev-parse HEAD^1': 'P1\n', ...map }));
      } catch {
        return 'THROWS';
      }
    };
    const MB = 'merge-base HEAD origin/main';
    const PAR = 'rev-list --parents -n 1 HEAD';
    eq(base({ [MB]: 'M\n', [PAR]: 'H P1 P2\n' }), 'M', 'base: the merge base wins while origin/main is present');
    eq(base({ [MB]: 'H\n' }), 'P1', 'base: HEAD on main takes its parent');
    eq(base({ [PAR]: 'H P1 P2\n' }), 'P1', 'base: a CI merge commit with no origin/main takes its first parent');
    eq(base({ [PAR]: 'H P1\n' }), 'THROWS', 'base: one parent and no origin/main has no known base');
    eq(base({ [PAR]: 'H\n' }), 'THROWS', 'base: a checkout of depth 1 shows no parent, so it has no base');
  }
  eq(buildFirstVerdict(planRegen('', new Set())).code, 0, 'build-first: a clean build passes');
  eq(buildFirstVerdict({ verdict: 'stale', paths: ['OxyDex.html'], other: [] }).code, 0, 'build-first: a PR that leaves its bundle out passes');
  eq(buildFirstVerdict({ verdict: 'refused', paths: [], other: ['provenance/OxyDex.json'], reason: 'x' }).code, 1, 'build-first: a stale provenance fragment refuses');
  eq(buildFirstVerdict({ verdict: 'refused', paths: [], other: [], reason: 'the generated set is unreadable' }).code, 2, 'build-first: an unread generated set cannot judge');
  eq(buildFirstVerdict(null).code, 2, 'build-first: a failed build cannot judge');
  eq(
    dropPreDirty(' M oxydex-dsp.js\n M provenance/OxyDex.json', ' M oxydex-dsp.js'),
    ' M provenance/OxyDex.json',
    "build-first: a path dirty before the build is the author's, and only the moved one stays"
  );
  eq(dropPreDirty(' M OxyDex.html', ''), ' M OxyDex.html', 'build-first CONTROL: a clean tree before the build drops nothing');
  {
    const T = 1_000_000_000;
    const min = (n) => T + n * 60000;
    const M = [{ number: 7, body: 'x\nFleet-Session: Magpie\n', mergedAtMs: T }];
    const at = (status, seq) => [{ name: 'magpie', status, seq }];
    eq(trailerBird('a\nFleet-Session: Wren (relay: Osprey)'), 'wren', 'wake: a relayed trailer names the author');
    eq(trailerBird('> Fleet-Session: Heron'), null, 'wake: a quoted trailer is not a trailer');
    eq(trailerBird('no trailer'), null, 'wake: no trailer, no bird');
    eq(prBird('claude/probes-cr1', 'Fleet-Session: Crane'), 'crane-sonnet', 'suffix: a -cr1 branch signed Crane belongs to crane-sonnet (#11149)');
    eq(prBird('claude/earn-crn', 'Fleet-Session: Crane'), 'crane', 'suffix: a -crn branch belongs to crane');
    eq(prBird('claude/x-crn', 'Fleet-Session: crane-sonnet'), 'crane', 'suffix: the suffix wins over a disagreeing trailer');
    eq(prBird('claude/x-zzz', 'Fleet-Session: Heron'), 'heron', 'suffix: an unknown suffix falls back to the trailer');
    eq(prBird('claude/no-suffix-here', 'no trailer'), null, 'suffix: neither gives no bird');
    eq(prBird(undefined, 'Fleet-Session: Wren'), 'wren', 'suffix: an unread branch falls back to the trailer');
    {
      /* The two IO reads must hand the branch over, or prBird falls back to the trailer everywhere. */
      const own = readFileSync(fileURLToPath(import.meta.url), 'utf8');
      eq(/bird: prBird\(p\.headRefName, p\.body\)/.test(own), true, 'suffix: the open-PR row is addressed by prBird on its branch');
      eq(/'number,body,mergedAt,headRefName'/.test(own) && /branch: x\.headRefName/.test(own), true, 'suffix: the merged read carries each branch to planWakes');
    }
    eq(prBird('claude/ck1-rok', 'Fleet-Session: Rook'), 'rook', 'suffix: a -rok branch belongs to rook');
    eq(juniorSuffix('claude/x-swf'), 'swf', 'suffix: a -swf branch is junior');
    eq(juniorSuffix('claude/x-egr'), 'egr', 'suffix: a -egr branch is junior');
    eq(juniorSuffix('claude/x-rok'), null, 'suffix: a -rok branch is not junior');
    eq(RIG_BIRDS.includes('swift') && RIG_BIRDS.includes('egret') && !RIG_BIRDS.includes('wren'), true, 'rig: the new birds get a merge wake and wren does not');
    eq(
      Object.values(SUFFIX_BIRDS).every((b) => NOTE_BIRDS.includes(b)),
      true,
      'suffix: every session the roster names may receive a note'
    );
    {
      const cr1 = [{ number: 9, body: 'Fleet-Session: Crane', branch: 'claude/probes-cr1', mergedAtMs: T }];
      const panes = [
        { name: 'crane', status: 'done', seq: 1 },
        { name: 'crane-sonnet', status: 'done', seq: 4 }
      ];
      const w1 = planWakes(cr1, panes, {}, min(1));
      const w2 = planWakes(cr1, panes, w1.next, min(1 + WAKE_IDLE_MIN));
      eq(JSON.stringify(w2.posts), '[{"bird":"crane-sonnet","numbers":[9]}]', 'suffix: the merge wake for a -cr1 PR goes to crane-sonnet, not crane');
    }
    const s1 = planWakes(M, at('done', 5), {}, min(1));
    eq(s1.posts.length, 0, 'wake: the first sight posts nothing');
    eq(s1.next[7].seq, 5, 'wake: the first sight of an idle pane starts the clock');
    eq(planWakes(M, at('done', 5), s1.next, min(20)).posts.length, 0, 'wake: 19 idle minutes post nothing');
    const s2 = planWakes(M, at('done', 5), s1.next, min(21));
    eq(JSON.stringify(s2.posts), '[{"bird":"magpie","numbers":[7]}]', 'wake: 20 idle minutes post once');
    eq(s2.next[7].seq, 5, 'wake: a post the caller did not confirm keeps its record');
    eq(planWakes(M, at('done', 5), { 7: `posted@${min(21)}` }, min(90)).posts.length, 0, 'wake: a posted merge stays posted');
    const mv = planWakes(M, at('working', 6), s1.next, min(5));
    eq(mv.next[7], 'moved', 'wake: a turn that starts after the merge settles it');
    eq(planWakes(M, at('done', 7), mv.next, min(60)).posts.length, 0, 'wake: a settled merge never posts');
    const w = planWakes(M, at('working', 4), {}, min(1));
    eq(w.next[7].seq, null, 'wake: a turn running at the merge starts no clock');
    const w2 = planWakes(M, at('done', 5), w.next, min(40));
    eq(w2.posts.length, 0, 'wake: the clock starts when that turn ends');
    eq(planWakes(M, at('done', 5), w2.next, min(60)).posts.length, 1, 'wake: idle after that turn posts');
    eq(planWakes(M, at('idle', 9), s1.next, min(30)).posts.length, 0, 'wake: a moved counter restarts the clock');
    eq(planWakes(M, at('blocked', 5), s1.next, min(60)).posts.length, 0, 'wake: a blocked pane waits on a person');
    eq(planWakes(M, [], s1.next, min(60)).next[7].seq, 5, 'wake: an absent bird keeps its record');
    eq(planWakes(M, null, s1.next, min(60)).posts.length, 0, 'wake: an unread herdr wakes nobody');
    eq(planWakes(null, at('done', 5), s1.next, min(60)).next[7].seq, 5, 'wake: an unread merge list keeps the state');
    eq(planWakes(M, at('done', 5), {}, min(121)).next[7], 'old', 'wake: an old merge wakes nobody');
    {
      const un = planWakes([{ ...M[0], mergedAtMs: null }], at('done', 5), {}, min(1));
      eq(un.next[7], undefined, 'wake: an unread merge time is recorded as nothing, never the permanent old (A2)');
      eq(un.unreadable.join(), '7', 'wake: …and the PR is named');
      eq(un.posts.length, 0, 'wake: …and nobody is woken');
      eq(planWakes([M[0]], at('done', 5), {}, min(121)).unreadable.length, 0, 'wake: a readable old stamp names nothing');
      eq(planWakes([{ ...M[0], mergedAtMs: null }], at('done', 5), { 7: 'old' }, min(1)).next[7], 'old', 'wake: a record already stored stays');
    }
    const other = (n) => [{ number: 8, body: `Fleet-Session: ${n}`, mergedAtMs: T }];
    for (const n of ['pr-walker', 'Finch', 'Wren', 'Shrike'])
      eq(Object.keys(planWakes(other(n), [{ name: n.toLowerCase(), status: 'done', seq: 1 }], {}, min(1)).next).length, 0, `wake: ${n} is outside the set`);
    const two = [...M, { number: 3, body: 'Fleet-Session: Magpie', mergedAtMs: T }];
    const t1 = planWakes(two, at('done', 5), {}, min(1));
    eq(planWakes(two, at('done', 5), t1.next, min(30)).posts[0].numbers.join(), '3,7', 'wake: two merges share one post');
    eq(parseBirds('not json'), null, 'wake: unreadable herdr output is null');
    eq(parseBirds('{"result":{"agents":[{"name":"heron","agent_status":"done","state_change_seq":4},{"agent_status":"idle"}]}}').length, 1, 'wake: a pane with no name is not a bird');
    eq(wakeText([3, 7]).startsWith('#3, #7 merged'), true, 'wake: the note names each merge');
    {
      const Q = QUEUE_BRANCH_PREFIX;
      const R = [
        { databaseId: 1, status: 'queued', event: 'pull_request', headBranch: `${Q}aaa`, workflowName: 'tests' },
        { databaseId: 2, status: 'in_progress', event: 'pull_request', headBranch: `${Q}bbb`, workflowName: 'tests' },
        { databaseId: 3, status: 'completed', event: 'pull_request', headBranch: `${Q}aaa`, workflowName: 'tests' },
        { databaseId: 4, status: 'queued', event: 'pull_request', headBranch: 'claude/x-crn', workflowName: 'tests' },
        { databaseId: 5, status: 'queued', event: 'merge_group', headBranch: `${Q}aaa`, workflowName: 'tests' },
        { databaseId: 6, status: 'waiting', event: 'pull_request', headBranch: `${Q}ccc`, workflowName: 'capture-host-ci' }
      ];
      eq(
        planOrphanCancels(R, [`${Q}bbb`])
          .map((c) => c.id)
          .join(','),
        '1,6',
        'orphan: only unfinished pull_request runs on a closed queue branch'
      );
      eq(planOrphanCancels(R, [`${Q}aaa`, `${Q}bbb`, `${Q}ccc`]).length, 0, 'orphan: an open batch keeps its runs');
      eq(planOrphanCancels(R, null).length, 0, 'orphan: an unread open-PR list cancels nothing');
      eq(planOrphanCancels(null, []).length, 0, 'orphan: an unread run list cancels nothing');
      eq(planOrphanCancels(R, [])[2].workflow, 'capture-host-ci', 'orphan: the plan names the workflow');
      eq(planOrphanCancels([{ databaseId: 7, status: 'queued', event: 'pull_request', headBranch: 'xmergify/merge-queue/a' }], []).length, 0, 'orphan: the prefix is anchored');
      const T = 1e12;
      const M = CANCEL_RESEND_MS;
      eq(
        planOrphanCancels(R, [], { 1: T - 60000 }, T)
          .map((c) => c.id)
          .join(','),
        '2,6',
        'orphan: a run cancelled 1 min ago is not sent again'
      );
      eq(
        planOrphanCancels(R, [], { 1: T - M }, T)
          .map((c) => c.id)
          .join(','),
        '1,2,6',
        'orphan: a cancel older than the resend window is sent again'
      );
      eq(planOrphanCancels(R, [], { 1: T - M + 1 }, T).length, 2, 'orphan: one ms inside the window still skips');
      eq(planOrphanCancels(R, [], { 1: T - 60000 }, undefined).length, 3, 'orphan: no clock skips nothing');
      eq(planOrphanCancels(R, [], 'junk', T).length, 3, 'orphan: an unreadable sent map skips nothing');
      eq(planOrphanCancels(R, [], { 1: null }, T).length, 3, 'orphan: a null cancel time skips nothing');
      eq(planOrphanCancels(R, [], { 1: String(T - 60000) }, T).length, 3, 'orphan: a cancel time stored as text skips nothing');
      eq(planOrphanCancels(R, [], { 1: T - 60000 }, null).length, 3, 'orphan: a null clock skips nothing');
      eq(JSON.stringify(pruneCancels({ 1: T - 60000, 2: T - M, 3: 'x' }, T)), '{"1":999999940000}', 'orphan: prune keeps only cancels inside the window');
      eq(JSON.stringify(pruneCancels(undefined, T)), '{}', 'orphan: prune of no state is empty');
    }
    {
      const G = 1024 ** 3;
      eq(JSON.stringify(planDiskAlarm(4.9 * G, undefined)), '{"next":"posted","post":true}', 'disk: below the line on an armed state posts');
      eq(JSON.stringify(planDiskAlarm(4.9 * G, 'posted')), '{"next":"posted","post":false}', 'disk: a posted state never posts twice');
      eq(JSON.stringify(planDiskAlarm(5.5 * G, 'posted')), '{"next":"posted","post":false}', 'disk: between the lines stays posted (hysteresis)');
      eq(JSON.stringify(planDiskAlarm(6 * G, 'posted')), '{"next":"armed","post":false}', 'disk: the re-arm line re-arms');
      eq(JSON.stringify(planDiskAlarm(5 * G, 'armed')), '{"next":"armed","post":false}', 'disk: exactly the line does not post');
      eq(JSON.stringify(planDiskAlarm(null, 'posted')), '{"next":"posted","post":false}', 'disk: an unread free count changes nothing');
      eq(JSON.stringify(planDiskAlarm(Number.NaN, 'armed')), '{"next":"armed","post":false}', 'disk: NaN is not a full disk');
      const H = '/home/u/'; // a root built at run time: the checkout-root gate reads literals
      const L =
        'DENOMINATOR 3\nREMOVABLE /home/u/wt-a [claude/a] pr=1 dirty=0 — merged\nkeep      /home/u/wt-b [claude/b] pr=2 dirty=3 — not REMOVABLE because dirty\nREMOVABLE /srv/data/wt/wt-c [claude/c] pr=3 dirty=0 — merged';
      eq(removableOn(L).join(','), `${H}wt-a,/srv/data/wt/wt-c`, 'disk: only REMOVABLE rows are named');
      eq(removableOn(L, (p) => p.startsWith('/home/')).join(','), H + 'wt-a', 'disk: the filter keeps trees on / only');
      eq(removableOn(undefined).length, 0, 'disk: no list text names nothing');
      eq(diskAlarmText(4.5 * G, [H + 'wt-a']).includes(`node tools/wt-done.mjs ${H}wt-a`), true, 'disk: the post names the wt-done command per tree');
      eq(diskAlarmText(4.5 * G, [H + 'wt-a']).includes('4.5 GiB free'), true, 'disk: the post names the free space');
      eq(diskAlarmText(4.5 * G, []).includes('names no removable'), true, 'disk: an empty list says so');
      eq(diskAlarmText(4.5 * G, null).includes('could not read'), true, 'disk: an unread list says so, never "none"');
    }
    const R = [
      { number: 11, headSha: 'abc123456789', bird: 'crane' },
      { number: 12, headSha: 'def', bird: null },
      { number: 13, headSha: 'f00', bird: 'wren' }
    ];
    const red = (n, kind = 'red') => ({ number: n, kind, why: 'tests red after 1 rerun(s)' });
    const on = planOwnerNotes([red(11)], R);
    eq(on.length === 1 && on[0].bird === 'crane' && on[0].headSha === 'abc123456789', true, 'note: a red after the rerun goes to its author');
    eq(planOwnerNotes([red(11, 'stale-pending'), red(11, 'waiting-for-slot')], R).length, 0, 'note: a kind the walker still handles posts nothing');
    eq(planOwnerNotes([red(12)], R).length, 0, 'note: a PR with no trailer posts nothing');
    eq(planOwnerNotes([red(13, 'hand-rebase')], R)[0].bird, 'wren', 'note: a bird off the rig is addressed too');
    eq(planOwnerNotes([red(99)], R).length, 0, 'note: an alert for a PR no row names posts nothing');
    eq(planOwnerNotes([red(14)], [{ number: 14, headSha: 'c0c', bird: 'crane-sonnet' }])[0].bird, 'crane-sonnet', 'note: a crane-sonnet row is addressed to crane-sonnet (#11165)');
    const f1 = freshAlerts([red(11)], R, {});
    eq(planOwnerNotes(freshAlerts([red(11)], R, f1.seen).fresh, R).length, 0, 'note: a standing alert posts once per head');
    eq(planOwnerNotes(freshAlerts([red(11)], [{ ...R[0], headSha: 'new' }], f1.seen).fresh, R).length, 1, 'note: a new head posts again');
    eq(ownerNoteText(on[0]).startsWith('#11 needs you (red) on head abc123456'), true, 'note: the text names the PR, kind and head');
    eq(classify({ number: 1, bird: 'heron', checks: [] }, []).bird, 'heron', 'note: classify keeps the author');
  }
  {
    /* Two rulesets on one branch give two rules. The walker holds a PR on the checks of both. */
    const rule = (names, strict) => ({
      type: 'required_status_checks',
      parameters: { required_status_checks: names.map((context) => ({ context })), ...(strict === undefined ? {} : { strict_required_status_checks_policy: strict }) }
    });
    const two = () => [rule(['test', 'biome'], false), { type: 'deletion' }, rule(['biome', 'secret-scan'], true)];
    eq(requiredContexts(two).join(','), 'test,biome,secret-scan', 'required: the contexts of both rules are read, each one time');
    eq(strictPolicy(two), true, 'required: one strict rule makes the branch strict');
    eq(
      strictPolicy(() => two().reverse()),
      true,
      'required: the order of the rules does not decide strict'
    );
    eq(
      strictPolicy(() => [rule(['test'], false)]),
      false,
      'required: a stated false stays false'
    );
    eq(
      strictPolicy(() => [rule(['test'])]),
      null,
      'required: a policy that no rule states is null'
    );
    const broken = () => [rule(['test'], false), { type: 'required_status_checks' }];
    eq(requiredContexts(broken).length, 0, 'required: a rule with no list is unreadable, so the mirror answers');
    eq(strictPolicy(broken), null, 'required: strict is null on an unreadable rule');
  }
  {
    /* The list and the reads must agree in each direction: a flag that is read and not listed cannot be used. */
    const src = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    const entry = src.slice(src.lastIndexOf('if (isCliEntry('));
    const read = (fn) => [...new Set([...entry.matchAll(new RegExp(`\\b${fn}\\('(--[a-z-]+)'`, 'g'))].map((m) => m[1]))].sort().join(' ');
    eq(read('flag'), [...ARGV_SPEC.boolean].sort().join(' '), 'argv: the flags that the entry reads are the listed ones');
    eq(read('val'), [...ARGV_SPEC.valued].sort().join(' '), 'argv: the valued flags that the entry reads are the listed ones');
    const gate = (...a) => {
      const known = checkArgv(a, ARGV_SPEC);
      return known.ok ? (badFlagValue(a, (p) => p === '/w') ?? 'pass') : known.reason;
    };
    const usageFlags = [...new Set([...USAGE.matchAll(/^ {2}(--[a-z-]+)/gm)].map((m) => m[1]))].sort().join(' ');
    eq(
      usageFlags,
      [...ARGV_SPEC.boolean, ...ARGV_SPEC.valued, '--help']
        .filter((f) => f !== '--interval-s')
        .sort()
        .join(' '),
      'argv: the usage names each flag'
    );
    eq(gate('--worktree', '/w'), 'pass', 'argv: the call of the timer passes');
    eq(gate('--clean-worktree', '--worktree', '/w'), 'pass', 'argv: the first step of the timer unit passes');
    eq(gate('--worktree', '/w', '--loop', '--interval-s', '90', '--cap', '0'), 'pass', 'argv: legal values pass, a cap of 0 also');
    /* The command lines of the unit file itself, so a stricter guard cannot stop the timer. */
    const unit = readFileSync(new URL('./systemd/tepna-pr-walker.service', import.meta.url), 'utf8');
    const calls = [...unit.matchAll(/^Exec\w+=.*?node tools\/pr-walker\.mjs((?: (?:--[a-z-]+|"\$PWD"|%h\/[\w-]+))*)/gm)].map((m) =>
      m[1]
        .trim()
        .split(' ')
        .map((t) => (t.startsWith('--') ? t : '/w'))
    );
    eq(calls.length, 2, 'argv: the unit file calls the walker two times');
    for (const c of calls) eq(gate(...c), 'pass', `argv: the unit file call passes: ${c.join(' ')}`);
    for (const [bad, names] of [
      [['--cap', 'many'], '--cap'],
      [['--cap', '1.5'], '--cap'],
      [['--cap'], '--cap'],
      [['--interval-s', '0'], '--interval-s'],
      [['--interval-s', '9s'], '--interval-s'],
      [['--worktree', '/other'], '--worktree'],
      [['--worktree'], '--worktree']
    ])
      eq(gate(...bad).startsWith(names), true, `argv: ${bad.join(' ')} is refused by name`);
    /* An empty PATH and an empty home: without the refusal the child finds no git and no gh, so a broken
       guard fails this leg and starts no live pass. */
    const env = { PATH: '/nonexistent', HOME: '/nonexistent' };
    const start = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--worktree', tmpdir(), '--dry-run', ...a], { encoding: 'utf8', timeout: 60000, env });
    for (const bad of [['--dry'], ['-n'], ['status'], ['--cap', 'many']]) {
      const r = start(...bad);
      eq(r.status, 2, `argv: ${bad.join(' ')} stops the program with exit 2`);
      eq(r.stdout, '', `argv: ${bad.join(' ')} starts no pass`);
    }
    const h = start('--dry', '--help');
    eq(h.status, 0, 'argv: --help exits 0, beside an unknown flag also');
    eq(h.stdout, `${USAGE}\n`, 'argv: --help prints the usage and nothing else');
  }

  /* THE LOCK. A second process must be refused while this one holds the file, and a killed holder must
     leave nothing behind. The program itself is started with a HOME of its own and with no `gh` to run. */
  {
    const dir = mkdtempSync(path.join(tmpdir(), 'pr-walker-lock-'));
    const file = path.join(dir, 'state', 'live.lock');
    const modes = [
      [[], true],
      [['--worktree', '/w'], true],
      [['--loop'], true],
      [['--json'], true],
      [['--clean-worktree', '--worktree', '/w'], true],
      [['--clean-worktree', '--dry-run'], true],
      [['--dry-run'], false],
      [['--dry-run', '--loop'], false],
      [['--build-first'], false],
      [['--selftest'], false],
      [['--print-install'], false]
    ];
    for (const [a, want] of modes) eq(needsLock(a), want, `lock: ${a.join(' ') || 'no flag'} ${want ? 'takes' : 'does not take'} the lock`);

    const first = takeLock(file, 'pid 1, the first pass');
    eq(typeof first.fd, 'number', 'lock: the first pass gets the lock');
    const second = takeLock(file, 'pid 2, the second pass');
    eq(second.code, LOCK_BUSY, 'lock: a second pass is refused with exit 75');
    eq(second.why, `another live pass holds ${file} (pid 1, the first pass)`, 'lock: the refusal names the holder');
    closeSync(first.fd);
    const third = takeLock(file, 'pid 3');
    eq(typeof third.fd, 'number', 'lock: a lock that was let go can be taken again');
    eq(readFileSync(file, 'utf8'), 'pid 3\n', 'lock: the note is the note of the holder only');
    closeSync(third.fd);
    const none = takeLock(file, 'pid 4', path.join(dir, 'no-such-flock'));
    eq(none.code, 2, 'lock: with no flock program the pass does not start');
    eq(/could not be tried: .*ENOENT/.test(none.why), true, 'lock: and the reason names the cause');

    /* The entry itself, against a holder in this process. */
    const home = path.join(dir, 'home');
    const live = path.join(home, '.local', 'state', 'tepna', 'pr-walker', 'live.lock');
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const flockAt = (process.env.PATH || '')
      .split(':')
      .map((d) => path.join(d, 'flock'))
      .find((f) => existsSync(f));
    symlinkSync(flockAt, path.join(bin, 'flock'));
    const run = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--worktree', dir, ...a], { encoding: 'utf8', timeout: 60000, env: { PATH: bin, HOME: home } });
    const held = takeLock(live, 'pid 5, by hand');
    for (const a of [[], ['--clean-worktree'], ['--loop']]) {
      const r = run(...a);
      eq(r.status, LOCK_BUSY, `lock: the program stops with 75 beside a live pass: ${a.join(' ') || 'no flag'}`);
      eq(r.stderr.trim(), `pr-walker: no pass starts: another live pass holds ${live} (pid 5, by hand)`, 'lock: and says who holds it');
      eq(r.stdout, '', 'lock: and does nothing else');
    }
    /* The page of a lock that stands. The lock file takes its time from the moment that the holder wrote its note. */
    const landing = path.join(home, '.local', 'share', 'tepna', 'board', 'landing.md');
    eq(existsSync(landing), false, 'lock: a young holder leaves the board page alone');
    const ago = (min) => new Date(Date.now() - min * 60000);
    utimesSync(live, ago(HELD_MIN + 5), ago(HELD_MIN + 5));
    const stuck = run('--clean-worktree');
    eq(stuck.status, LOCK_BUSY, 'lock: an old holder still refuses with 75');
    eq(/^ALERT walker-blocked: another live pass holds .*pid 5, by hand/m.test(existsSync(landing) ? readFileSync(landing, 'utf8') : ''), true, 'lock: and the board page names it');
    writeFileSync(landing, 'a fresh page of the loop\n');
    run('--clean-worktree');
    eq(readFileSync(landing, 'utf8'), 'a fresh page of the loop\n', 'lock: a holder that writes the page keeps it');
    utimesSync(landing, ago(HELD_MIN + 1), ago(HELD_MIN + 1));
    run('--clean-worktree');
    eq(/BLOCKED/.test(readFileSync(landing, 'utf8')), true, 'lock: and loses it when its page is old');
    const T0 = Date.UTC(2026, 11, 23, 9, 0);
    eq(heldPage('w', T0, null, T0 + HELD_MIN * 60000), null, 'lock: at the limit there is no page yet');
    eq(/since 2026-12-23T09:00:00.000Z/.test(heldPage('w', T0, null, T0 + HELD_MIN * 60000 + 1)), true, 'lock: past the limit the page gives the start');
    eq(/a time that nobody could read/.test(heldPage('w', null, null, T0)), true, 'lock: an absent start time is named, never a date');
    eq(run('--dry-run').status === LOCK_BUSY, false, 'lock: a dry run beside a live pass is not refused');
    closeSync(held.fd);
    eq(run().status === LOCK_BUSY, false, 'lock: with the lock free the program goes past it');
    eq(/^pid \d+, since \d{4}-/.test(readFileSync(live, 'utf8')), true, 'lock: and leaves its own note');
    /* The pre-step of the unit, with a stand-in `node` that ends with each code and a `git` that leaves a mark. */
    const pre = /^ExecStartPre=\/bin\/sh -c '(.*)'$/m.exec(readFileSync(new URL('./systemd/tepna-pr-walker.service', import.meta.url), 'utf8'))[1];
    for (const [code, exit, detached] of [
      [0, 0, true],
      [1, 0, true],
      [LOCK_BUSY, LOCK_BUSY, false]
    ]) {
      const mark = path.join(dir, `detached-${code}`);
      writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
      writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" > '${mark}'\n`, { mode: 0o755 });
      const r = spawnSync('/bin/sh', ['-c', pre], { encoding: 'utf8', timeout: 60000, env: { PATH: bin }, cwd: dir });
      eq(r.status, exit, `lock: the pre-step of the unit ends with ${exit} when the restore ends with ${code}`);
      eq(existsSync(mark), detached, `lock: and it ${detached ? 'moves' : 'does not move'} the checkout`);
    }
    const after = takeLock(live, 'pid 6');
    eq(typeof after.fd, 'number', 'lock: a program that ended keeps no lock');
    closeSync(after.fd);
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`all ${ran} selftests passed`);
}

/** Each flag that the entry below reads. A token outside this list stops the tool with exit 2. */
const ARGV_SPEC = {
  valued: ['--worktree', '--cap', '--interval-s'],
  boolean: ['--selftest', '--print-install', '--build-first', '--clean-worktree', '--dry-run', '--json', '--loop']
};

const USAGE = `pr-walker.mjs — one LIVE pass over the open pull requests, unless a flag below says otherwise
  One live pass runs at a time. A second one stops with exit 75 and names the first.
  --dry-run             print the plan and act on nothing
  --json                print the pass as JSON
  --loop                repeat the pass, with --interval-s <seconds> between two passes (default 90)
  --worktree <dir>      the worktree that the walker owns (default: the current directory)
  --cap <count>         the count of pull requests that can be out of draft (default ${CAP})
  --clean-worktree      restore the generated paths that a rebase rebuilt in the worktree
  --build-first         one build of main in the worktree
  --print-install       print the install commands of the timer
  --selftest            run the selftest
  --help                print this text`;

/**
 * The reason a flag VALUE is not legal, or null. The flags themselves pass `refuseUnknownArgvOrExit` first.
 * A cap that is not a number compares false with each count, and a bad interval gives a loop with no
 * wait, so both stop here. `isDir` is a parameter so that a test needs no directory.
 */
export function badFlagValue(argv, isDir) {
  const at = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : null);
  const cap = at('--cap');
  if (cap !== null && !/^\d+$/.test(cap)) return `--cap needs a whole number, and got ${JSON.stringify(cap)}`;
  const iv = at('--interval-s');
  if (iv !== null && !/^[1-9]\d*$/.test(iv)) return `--interval-s needs a whole number of seconds above 0, and got ${JSON.stringify(iv)}`;
  const wt = at('--worktree');
  if (wt !== null && !isDir(wt)) return `--worktree is not a directory: ${wt}`;
  return null;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  /* BEFORE ANY ACT. The default of this tool is a live pass, so a flag that nobody read, `--help` for one,
     started a second pass beside the timer's. */
  if (argv.includes('--help')) {
    console.log(USAGE);
    process.exit(0);
  }
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'pr-walker.mjs' });
  const badValue = badFlagValue(argv, (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true);
  if (badValue) {
    console.error(`pr-walker.mjs: ${badValue}`);
    process.exit(2);
  }
  if (needsLock(argv)) {
    const lock = takeLock(LOCK_FILE, `pid ${process.pid}, since ${new Date().toISOString()}, in ${process.cwd()}`);
    if (lock.why) {
      console.error(`pr-walker: no pass starts: ${lock.why}`);
      if (lock.code === LOCK_BUSY) {
        const page = path.join(BOARD_DIR, 'landing.md');
        const at = (f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? null;
        const text = heldPage(lock.why, at(LOCK_FILE), at(page), Date.now());
        if (text) {
          mkdirSync(BOARD_DIR, { recursive: true });
          writeFileSync(page, text);
          console.error('pr-walker: the board now says the queue is blocked');
        }
      }
      process.exit(lock.code);
    }
  }
  const flag = (n) => argv.includes(n);
  const val = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  if (flag('--selftest')) selftest();
  else if (flag('--print-install')) console.log(installText());
  else if (flag('--build-first')) {
    const v = await buildFirst(val('--worktree', process.cwd()));
    console.log(v.line);
    process.exit(v.code);
  } else if (flag('--clean-worktree')) {
    /* The unit's own pre-step calls this, so one dirty generated file can never again stop the pass
       that would have cleaned it. A refusal exits 1, names the path it would not discard, and writes
       the board's landing page itself — the pass that normally writes that page never runs. */
    const wt = val('--worktree', process.cwd());
    const g = (...args) => sh('git', args, { cwd: wt });
    const r = cleanWorktree(g, generatedSet({ earn: true }));
    console.log(`clean-worktree: ${r}`);
    const nowMs = Date.now();
    const st = loadState();
    const had = st.precondition || null;
    const pre = preconditionState(had, r, nowMs);
    st.precondition = pre;
    saveState(st);
    if (pre) {
      /* REPORT, NEVER SWALLOW: a page this process could not write is the silence the row names. */
      let wrote = 'the board page is unwritten';
      try {
        mkdirSync(BOARD_DIR, { recursive: true });
        writeFileSync(path.join(BOARD_DIR, 'landing.md'), blockedPage(pre, nowMs));
        wrote = 'the board now says the queue is blocked';
      } catch (e) {
        wrote = `the board page failed: ${String(e.message || e).split('\n')[0]}`;
      }
      console.error(`pr-walker: refusal ${pre.count} since ${new Date(pre.firstMs).toISOString()} — ${wrote}`);
      process.exit(1);
    }
    if (had) console.log(`clean-worktree: cleared after ${had.count} refusal(s) — the next pass writes the page`);
  } else {
    const opts = { dryRun: flag('--dry-run'), json: flag('--json'), worktree: val('--worktree', process.cwd()), cap: Number(val('--cap', CAP)) };
    if (flag('--loop')) {
      const iv = Number(val('--interval-s', 90)) * 1000;
      const tick = () => {
        try {
          pass(opts);
        } catch (e) {
          console.error(`pass failed: ${String(e.message || e).split('\n')[0]}`);
        }
        setTimeout(tick, iv);
      };
      tick();
    } else pass(opts);
  }
}
