/*
 * wt-done.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * CLOSE THE WORKTREE LOOP. `git worktree add` is cheap and correct, and the REMOVAL is the half that
 * gets skipped — the PR merging feels like the end of the work-unit, and it is not. Measured
 * 2026-08-18: 329 worktrees registered, 0 prunable (every registration had a live directory), ~288
 * siblings at the volume root ≈ 55–60 GB on a drive at 90 %. Every one of them is that gap, accumulated.
 *
 * The tool verifies the two facts a removal must rest on, FROM THE AUTHORITATIVE SOURCES, then removes:
 *   1. the branch's PR is MERGED — read from GitHub via `gh`, never from memory or `git branch --merged`
 *      (squash-merge strands the branch: after `gh pr merge` the branch never appears merged to git —
 *      see the 12-commits-stranded incident). No PR, or PR still open ⇒ REFUSE — except `--pushed`
 *      (2026-09-26): a PR-less branch whose every local commit is contained in a freshly fetched
 *      origin/<branch> may go, because the branch is the copy — or whose HEAD is contained in origin/main
 *      (no commits of its own: nothing to land); a CLOSED-unmerged PR with the same containment proof
 *      may go too (the branch on origin is the copy; the branch itself is never deleted). OPEN stays.
 *   2. the tree is CLEAN — `git status --porcelain` empty. Dirty ⇒ REFUSE and say what is dirty;
 *      per CLAUDE.md §👥.2 those files may be someone's only copy.
 *      A `gh` call that FAILED is a state of its own, UNREAD, and it refuses under every flag: an
 *      unread PR can be an open one (WD-1 of board #27423).
 *   3. the tree is IDLE — no process has its cwd inside it, none holds a file open there, and none
 *      names a path inside it as an argument (a program that runs from the tree with its cwd outside).
 *      MERGED + CLEAN DOES NOT MEAN IDLE, and that gap was nearly paid for: on 2026-09-07 a sweep of
 *      ten merged, clean trees included one where a peer had said 40 minutes earlier that a ~16-minute
 *      gate was running. It had finished, so nothing was lost — but every guard the tool had read
 *      green, and removing a tree out from under a live run destroys the run silently.
 *   4. NO UNIT CLAIMS IT — no installed systemd user unit names the tree. A periodic consumer checks
 *      its tree out at every firing and holds no process in between, so fact 3 reads idle for all but
 *      a few minutes a day (row 2026-10-21-the-idle-check-cannot-see-a-periodic-consumer).
 * Removal is `git worktree remove` WITHOUT --force, so git's own guard stays the last line: if git
 * refuses after both checks passed, something raced us — stop, do not escalate to --force.
 *
 * Usage:
 *   node tools/wt-done.mjs --list            # read-only: every worktree, branch, PR state, dirty count
 *   node tools/wt-done.mjs <path> [...]      # verify + remove each named worktree
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { dropCallerGitEnv } from './git-env.mjs';

/* ONE spec, read twice: the guard refuses an undeclared flag with it, and `positionalArgs`
   skips each valued flag's VALUE with it, so a flag written before the positional cannot be
   mistaken for the positional (residue `2026-10-21-a-dash-test-picker-takes-a-valued-flags-value`). */
const ARGV_SPEC = { valued: ['--pr'], boolean: ['--list', '--pushed', '--landed', '--selftest'], positional: true };

/* EVERY GIT CALL HERE READS INTO A BUFFER, AND THE DEFAULT ONE IS 1 MB (row
   2026-10-29-the-landed-hatch-reads-a-rebundled-diff-into-a-one-megabyte-buffer). Measured 2026-10-29 on
   `claude/pbeat-hrn`: the three-dot diff `--landed` reads ran 32,301,331 bytes, so the hatch died as
   ENOBUFS on every branch that re-bundled an app. That is precisely where a merged bundle PR leaves a
   worktree behind, so the only hatch for those trees was unreachable. The cap is named rather than
   implied, and `landedElsewhereFor` no longer hands it a generated diff at all. */
export const RUN_MAX_BUFFER = 64 * 1024 * 1024;

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: RUN_MAX_BUFFER, ...opts });

/* THE TOOL KNOWS WHERE IT LIVES (row 2026-10-12-wt-done-resolves-the-repo-from-the-shell-cwd). The two
   repo-level git calls (`worktree list`, `worktree remove`) used to read the SHELL's cwd, so an
   invocation by absolute path from outside any repository died in a node stack trace. They now name the
   repository this file belongs to with `-C`; every per-tree call already did, through the tree's path. */
/* AN OLD `../wt-x` STILL NAMES ITS TREE (Kestrel #11220). `wt-new.mjs` puts new trees on a data
   volume, so the habit `node tools/wt-done.mjs ../wt-x` names a path where no tree sits. A path that
   is registered wins as before. Otherwise a target whose basename is `wt-<…>` resolves to the ONE
   registered worktree with that basename; none, or two, refuses — the tool never guesses between
   two trees. Pure: `wts` is the parsed `git worktree list`. */
export function resolveTarget(t, wts, resolve = path.resolve) {
  const abs = resolve(t);
  const exact = (wts || []).find((x) => resolve(x.path) === abs);
  if (exact) return { w: exact, moved: false };
  const base = path.basename(String(t || '').replace(/\/+$/, ''));
  if (!/^wt-./.test(base)) return { why: 'not a registered worktree' };
  const same = (wts || []).filter((x) => path.basename(x.path) === base);
  if (same.length === 1) return { w: same[0], moved: true };
  if (same.length > 1) return { why: `not a registered worktree, and ${same.length} registered trees are named ${base}: ${same.map((x) => x.path).join(', ')} — name the full path` };
  return { why: 'not a registered worktree' };
}

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ONE FETCH PER PROCESS, IN THE CALLER'S OWN CHECKOUT (row 2026-11-08-wt-done-fetches-inside-every-worktree).
   Every worktree shares one object store and one `refs/remotes` namespace, so a fetch from REPO_ROOT
   updates `origin/main` for every tree. The tool used to fetch inside each tree it measured, so one
   session's `--list` started a git process in every peer's worktree, and the peer's own `wt-done`
   read that process as IN USE and refused (Osprey: six refusals, one fetch that ran 277 s). The cache
   holds a failure too, so an unreachable origin costs one round trip, not one per tree. */
export const MAIN_FETCH = { result: null };
export function fetchMainOnce(runner = run, cache = MAIN_FETCH) {
  if (cache.result === null) {
    try {
      runner('git', ['-C', REPO_ROOT, 'fetch', '-q', 'origin', 'main']);
      cache.result = { ok: true };
    } catch (e) {
      cache.result = { ok: false, err: e };
    }
  }
  if (!cache.result.ok) throw cache.result.err;
}

export function parseWorktrees(porcelain) {
  /* `git worktree list --porcelain` → [{path, branch}] — branch null for detached/bare. A locked tree
     also carries `locked`, the reason text ('' when the lock gives none). */
  const out = [];
  let cur = null;
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur) out.push(cur);
      cur = { path: line.slice(9), branch: null };
    } else if (line.startsWith('branch ') && cur) {
      cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    } else if (cur && (line === 'locked' || line.startsWith('locked '))) {
      cur.locked = line.slice(7);
    }
  }
  if (cur) out.push(cur);
  return out;
}

/* WHO IS USING THIS TREE — by `/proc` inspection, NEVER by matching a command line.

   ⚠️ A COMMAND-LINE GREP CANNOT ANSWER THIS QUESTION. The scanner's own argv contains the path it is
   scanning, so it always matches itself: measured 2026-09-07, `pgrep -af <path>` exited 0 with its
   only hit being the scanning shell. CLAUDE.md §4 documents that self-match as a waiter that hangs
   forever; wired as a GUARD the same defect inverts — it refuses on nothing — so the fail-safe
   direction depends entirely on which way the check is pointed, and neither direction is correct.
   `/proc/<pid>/cwd` and `/proc/<pid>/fd/*` are readlinks to real kernel state and cannot self-match.

   THE ARGUMENTS ARE READ AS PATHS, WHICH IS NOT A GREP (WD-3 of board #27423). A program started as
   `node <tree>/tools/x.mjs` from another folder has its cwd outside, and node closes each module file
   after the load, so cwd and fd both read idle and the removal killed the run at its next import. Each
   argument is one NUL-separated word that must BE a path at or below the tree, so a sibling with a
   longer name does not match. The self-match cannot occur, because the invocation is skipped first.
   A path inside a longer word (`bash -c "cd <tree> && …"`) is not seen here; its child has the cwd.

   Returns `{ ok:true, users:[{pid, cmd}] }`, or `{ ok:false, why }` when the scan could not be made —
   which is UNKNOWN, not idle. An absence of evidence spent as evidence of absence is the shape that
   makes a missing tool read as a passing gate. */
/* THE INVOCATION IS NOT A USER. `self` alone is not enough: the scanner's own CALLER — a shell that
   `cd`'d into the worktree to run this tool from inside it — has `/proc/<pid>/cwd` under the target and
   was reported as a user, so the removal was refused by the act of asking. Measured 2026-09-11 running
   the scanner with cwd = the target: it correctly skipped itself and flagged BOTH its parent shell and
   a SIBLING in the same pipeline (`… | tail -3`), which is one process wider than the residue row
   described.
   So the exclusion is the scanner's ANCESTOR CHAIN plus its PROCESS GROUP: a parent is the invocation
   by definition, and a same-pgid sibling is the same shell job. Both are "this command", not a tenant.
   ⚠️ It is deliberately NOT "same session" or "same user" — a peer session working in the tree has its
   own pgid and its own ancestry, and must still refuse. Narrow the exemption to the invocation or it
   stops being a guard. */
function invocationPids(procRoot, self) {
  const skip = new Set([self]);
  const statOf = (pid) => {
    try {
      return readFileSync(`${procRoot}/${pid}/stat`, 'utf8');
    } catch {
      return null;
    }
  };
  /* `comm` can contain spaces and parentheses, so ppid/pgid are read AFTER the final ')' — parsing
     from the left breaks on a process named `(tail -3)`. */
  const fields = (raw) => (raw ? raw.slice(raw.lastIndexOf(')') + 2).split(' ') : null);
  const own = fields(statOf(self));
  const ownPgid = own ? own[2] : null;
  // ancestors: walk ppid to init, bounded so a cycle cannot hang the scan
  let cur = self;
  for (let hop = 0; hop < 64; hop++) {
    const f = fields(statOf(cur));
    if (!f) break;
    const ppid = Number(f[1]);
    if (!ppid || ppid === cur || skip.has(ppid)) break;
    skip.add(ppid);
    cur = ppid;
  }
  return { skip, ownPgid, fields, statOf };
}

export function usersOfPath(dir, { procRoot = '/proc', self = process.pid } = {}) {
  const { skip, ownPgid, fields, statOf } = invocationPids(procRoot, self);
  let pids;
  try {
    pids = readdirSync(procRoot).filter((d) => /^\d+$/.test(d));
  } catch (e) {
    return { ok: false, why: `cannot read ${procRoot} (${e.code || e.message}) — the tree may be in use` };
  }
  const root = path.resolve(dir);
  const prefix = root + path.sep;
  const under = (t) => t === root || t.startsWith(prefix);
  const users = [];
  for (const pid of pids) {
    if (skip.has(Number(pid))) continue; // the scanner or one of its ancestors — the invocation
    if (ownPgid !== null) {
      const f = fields(statOf(pid));
      if (f && f[2] === ownPgid) continue; // same shell job (a pipeline sibling), not a tenant
    }
    let cwd = null;
    try {
      cwd = readlinkSync(`${procRoot}/${pid}/cwd`);
    } catch {
      /* process exited mid-scan, or is another user's: its command line can still be readable */
    }
    let hit = (cwd !== null && under(cwd)) || argvPaths(pid, procRoot, cwd).some(under);
    if (!hit && cwd !== null) {
      try {
        for (const fd of readdirSync(`${procRoot}/${pid}/fd`)) {
          let tgt;
          try {
            tgt = readlinkSync(`${procRoot}/${pid}/fd/${fd}`);
          } catch {
            continue;
          }
          if (under(tgt)) {
            hit = true;
            break;
          }
        }
      } catch {
        /* fd dir unreadable — cwd was already checked, which is the load-bearing half */
      }
    }
    if (hit) users.push({ pid: Number(pid), cmd: cmdlineOf(pid, procRoot) });
  }
  return { ok: true, users };
}

/* Each argument of a process as an absolute path, and the part after `=` of a `--flag=<path>` too. A
   relative argument counts from the cwd of THAT process; with no readable cwd only an absolute one is
   a path. An unreadable command line names nothing. */
function argvPaths(pid, procRoot, cwd) {
  let raw;
  try {
    raw = readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const arg of raw.split('\0')) {
    const eq = arg.indexOf('=');
    for (const word of eq < 0 ? [arg] : [arg, arg.slice(eq + 1)]) {
      if (!word) continue;
      if (path.isAbsolute(word)) out.push(path.resolve(word));
      else if (cwd !== null) out.push(path.resolve(cwd, word));
    }
  }
  return out;
}

function cmdlineOf(pid, procRoot = '/proc') {
  /* The refusal must NAME the process. "Tree in use" sends the next session hunting; "in use by PID
     12345 running check.sh" ends the question in one line. */
  try {
    const raw = readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
    return raw ? raw.slice(0, 120) : '(no cmdline)';
  } catch {
    return '(unreadable)';
  }
}

/* ── A DECLARED CONSUMER IS NOT A LIVE PROCESS ───────────────────────────────────────────────────
   Row 2026-10-21-the-idle-check-cannot-see-a-periodic-consumer. `usersOfPath` answers "is anything
   running in here THIS SECOND", and a periodic consumer answers that with "no" for all but a few
   minutes a day. Four installed user units check a tree out at every firing (`WorkingDirectory=%h/…`
   plus a `git checkout --detach origin/main` in ExecStartPre), which leaves the tree detached, clean,
   0 commits ahead and empty of processes — the exact shape the `landless.kind === 'empty'` clause
   removes with NO flag. Measured 2026-10-21 against main's own copy of this tool: a detached probe
   worktree of that shape was removed at exit 0, while `--list` printed `keep` for the same shape, so
   the dashboard a session would consult sits on the safe side of a run that removes.
   The removal therefore needs a second piece of evidence, and the unit text carries it: a tree a unit
   NAMES is claimed whatever the process table says this second.
   ⚠️ THE UNITS DO NOT WRITE THE PATH. They write systemd's `%h` specifier, so a literal-path search
   over the unit text matches nothing and reports every timer tree as unclaimed. Expanding `%h` is
   what makes the scan see the four. `%%h` is systemd's escape for a literal `%h` and expands here
   too, which can only over-claim a tree — the refusing direction.
   UNKNOWN IS NEVER UNCLAIMED: a unit source that exists and cannot be read makes the scan
   indeterminate (`ok:false`) and the verdict refuses, the same discipline as the idle scan. An ABSENT
   path names nothing, so a machine with no user units scans clean and nothing changes.
   The scanned set is the two USER unit directories a unit of ours installs into, plus one level of
   `*.d` drop-ins; the distro tree (`/usr/lib/systemd/user`) is deliberately out, and a scan reports
   which directories it read, so the refusal and the clean answer are both about a named population. */
const UNIT_DIRS = [path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user'), '/etc/systemd/user'];
const UNIT_FILE = /\.(service|timer|path|socket|target|mount|slice)$/;

/* A path token ends at a character that cannot continue a file name, so a unit naming a SIBLING whose
   name merely starts with this tree's name does not declare this tree. A unit naming a path INSIDE
   the tree does declare it — an output file or a log under the tree is a claim on the tree. */
export function unitDeclaresPath(unitText, dir, { home = os.homedir() } = {}) {
  const root = path.resolve(dir).replace(/\/+$/, '');
  if (!root || root === '/') return false;
  const text = String(unitText).split('%h').join(home);
  for (let from = 0; ; ) {
    const i = text.indexOf(root, from);
    if (i < 0) return false;
    const next = text[i + root.length];
    if (next === undefined || !/[A-Za-z0-9._-]/.test(next)) return true;
    from = i + 1;
  }
}

let unitSourceCache = null;
/* Read once per process: `--list` asks this question for every registered worktree, and the unit
   directories do not change mid-run. */
export function readUnitSources({ unitDirs = UNIT_DIRS } = {}) {
  const key = unitDirs.join('\n');
  if (unitSourceCache && unitSourceCache.key === key) return unitSourceCache.val;
  const sources = [];
  const unreadable = [];
  const readOne = (file, name) => {
    try {
      sources.push({ name, text: readFileSync(file, 'utf8') });
    } catch (e) {
      /* ENOENT is an ABSENT file — a dangling enable symlink names nothing. Any other failure is a
         unit source that exists and may name the tree, which is not an empty answer. */
      if (e.code !== 'ENOENT') unreadable.push(`${name} (${e.code || e.message})`);
    }
  };
  for (const d of unitDirs) {
    let ents;
    try {
      ents = readdirSync(d, { withFileTypes: true });
    } catch (e) {
      if (e.code !== 'ENOENT') unreadable.push(`${d} (${e.code || e.message})`);
      continue;
    }
    for (const ent of ents) {
      const full = path.join(d, ent.name);
      let isDir = ent.isDirectory();
      if (ent.isSymbolicLink()) {
        try {
          isDir = statSync(full).isDirectory();
        } catch {
          isDir = false; /* dangling: readOne decides, and its ENOENT names nothing */
        }
      }
      if (isDir) {
        if (!ent.name.endsWith('.d')) continue; // `.wants`/`.requires` hold symlinks to units already read
        let confs;
        try {
          confs = readdirSync(full);
        } catch (e) {
          unreadable.push(`${ent.name} (${e.code || e.message})`);
          continue;
        }
        for (const c of confs) if (c.endsWith('.conf')) readOne(path.join(full, c), `${ent.name}/${c}`);
        continue;
      }
      if (UNIT_FILE.test(ent.name)) readOne(full, ent.name);
    }
  }
  const val = unreadable.length
    ? { ok: false, why: `${unreadable.length} unit source(s) exist and could not be read: ${unreadable.slice(0, 3).join('; ')} — one of them may name this tree`, scanned: unitDirs }
    : { ok: true, sources, scanned: unitDirs };
  unitSourceCache = { key, val };
  return val;
}

export function declaredConsumers(dir, { unitDirs = UNIT_DIRS, home = os.homedir() } = {}) {
  const src = readUnitSources({ unitDirs });
  if (!src.ok) return { ok: false, why: src.why, scanned: src.scanned };
  const units = src.sources.filter((u) => unitDeclaresPath(u.text, dir, { home })).map((u) => u.name);
  return { ok: true, units: units.sort(), scanned: src.scanned };
}

export function verdict({ prState, dirtyCount, isMain, inUse, unlanded, addedAbsent, pushed, landless, landedElsewhere, declared, ignored, prWhy, locked }) {
  /* Pure decision core, so the refusals are testable without a repo. `inUse` is the result of
     `usersOfPath`: omitted entirely means the caller did not scan (older callers keep working);
     `{ok:false}` means the scan FAILED, which refuses — unknown is not idle. */
  if (isMain) return { ok: false, why: 'holds main/master — never remove the primary checkout' };
  /* UNREAD IS NOT "NO PR" (WD-1 of board #27423). A `gh` outage read as a branch with no PR, and
     `--pushed` then removed the tree of an OPEN PR. No proof below may stand in for the answer, so
     this refuses before each of them: the empty tree, --pushed and --landed alike. */
  if (prState === 'UNREAD')
    return { ok: false, why: `cannot read the PR state from GitHub (${prWhy || 'no reason given'}) — an unread PR can be an open one, so no flag applies; run again when gh answers` };
  /* `locked` is the reason text of `git worktree lock`, and '' is a lock with no reason. Git refuses
     to remove a locked tree, so the list must not offer it. */
  if (typeof locked === 'string') return { ok: false, why: `LOCKED${locked ? ` (${locked})` : ''} — someone keeps this tree on purpose; \`git worktree unlock\` is for the owner of the lock` };
  /* READ BEFORE THE TRANSIENT FACTS, because a declared consumer is the durable one: dirt washes out
     at the next commit and a process exits, while a unit claims the tree at every firing. `declared`
     omitted entirely means the caller did not scan, so older callers keep their verdict text. */
  if (declared && declared.ok === false) return { ok: false, why: `cannot prove no unit claims this tree: ${declared.why}` };
  if (declared && declared.units && declared.units.length)
    return {
      ok: false,
      why: `DECLARED by ${declared.units.join(', ')} — that unit names this tree and checks it out at its next firing, so holding no process right now is not idle; disable the unit or edit its path before removing the tree`
    };
  if (dirtyCount > 0) return { ok: false, why: `${dirtyCount} dirty/untracked path(s) — may be someone's only copy` };
  /* `ignored` omitted entirely means the caller did not scan, so older callers keep their verdict.
     `{ok:false}` means the scan FAILED, which refuses: an unread tree is not an empty one. */
  if (ignored && ignored.ok === false) return { ok: false, why: `cannot list the ignored files of this tree: ${ignored.why}` };
  if (ignored && ignored.kept && ignored.kept.length)
    return {
      ok: false,
      why: `${ignored.kept.length} ignored path(s) that git status does not count, and the removal deletes them: ${ignored.kept.slice(0, 4).join(', ')}${ignored.kept.length > 4 ? ` (+${ignored.kept.length - 4} more)` : ''} — move them out of the tree or delete them, then run again`
    };
  /* --pushed (2026-09-26): a tree whose branch has NO PR but whose every local commit is CONTAINED in
     origin/<branch> loses nothing on removal — the branch is the copy. This is the state measurement
     trees and WIP branches sit in (three of Heron's, ~1.5 GB, refused for want of a PR). `pushed` is
     the result of that containment check, computed by the caller only when the flag is given; it
     applies ONLY when there is no PR — an OPEN PR's tree stays (its fixes may still be made here),
     and a MERGED PR keeps the stricter post-merge scan below. Absent flag ⇒ unchanged refusal. */
  /* A CLOSED (not merged) PR is the same proof one step on: the branch carried the work to origin and
     the PR was declined, so the TREE is not the only copy — remove it, never the branch (dropping an
     abandoned branch is the owner's call). OPEN stays out: its fixes may still be made here. */
  if ((prState === null || prState === 'CLOSED') && pushed) {
    if (pushed.ok === false) return { ok: false, why: `no PR, and cannot prove the branch is on origin: ${pushed.why}` };
    if (pushed.ok === true) {
      if (inUse && inUse.ok === false) return { ok: false, why: `cannot prove idle: ${inUse.why}` };
      if (inUse && inUse.users && inUse.users.length) {
        const who = inUse.users.map((u) => `PID ${u.pid} (${u.cmd})`).join('; ');
        return { ok: false, why: `IN USE by ${who} — removing it would destroy that run` };
      }
      return { ok: true, why: `${prState === 'CLOSED' ? 'PR closed unmerged' : 'no PR'}; every commit is on ${pushed.remote} + tree clean` + (inUse ? ' + idle' : '') };
    }
  }
  /* ── A TREE THAT HOLDS NOTHING NEEDS NO FLAG (2026-09-28) ────────────────────────────────────────
     `landless` is `pushedFor`'s answer computed REGARDLESS of --pushed — the same one decision path, not
     a twin. Only its `empty` kind is honoured here: 0 commits of its own means a removal cannot be the
     last copy of anything, so there is no judgement to opt into. `contained` stays behind the flag,
     because trading a tree for a copy on origin IS a judgement.
     ⚠️ WHY THIS EXISTS, and it is a naming defect rather than a missing capability: `pushedFor` has
     handled the empty case since 2026-09-26 (Heron, wt-qcstall-hrn) — but the flag is named for the
     WEAKER of its two cases, and the refusal below used to hint `--pushed` at every PR-less tree. On
     2026-09-28 that hint sent a session and its coordinator to remove an empty worktree BY HAND, five
     commands and an escalation, because the branch had never been pushed so the hint read as "not your
     case". The capability was complete and its description was wrong. A hint that excludes the case it
     solves is worse than no hint, so the refusal now NAMES WHAT IT MEASURED and offers the flag only to
     a tree the flag can actually help. */
  /* ⚠️ AND IT OUTRANKS BOTH LANDED PROOFS, not only the missing-PR refusal (row
     2026-10-21-the-landed-hatch-of-wt-done-cannot-be-met-by-an-emptied-branch). `--landed` scores the
     proof by the identifiers a branch ADDS, and a branch contained in origin/main adds none — so the
     strongest evidence that nothing can be lost scored LOWEST and the floor refused it. The floor is
     right (a zero must never read as a pass, §4b); the ladder was missing the rung above it. 0 commits
     ahead of a freshly fetched origin/main means every commit in HEAD is reachable from main, which is
     the question the post-merge DATE count only approximates: measured 2026-10-21 on `claude/lexkw-osp`,
     the 7 commits it counted were MAIN's, carried in by the rebase that emptied the branch. OPEN stays
     out, because an open PR's tree may still be used for its fixes. */
  if (prState !== 'OPEN' && landless && landless.ok === true && landless.kind === 'empty') {
    if (inUse && inUse.ok === false) return { ok: false, why: `cannot prove idle: ${inUse.why}` };
    if (inUse && inUse.users && inUse.users.length) {
      const who = inUse.users.map((u) => `PID ${u.pid} (${u.cmd})`).join('; ');
      return { ok: false, why: `IN USE by ${who} — removing it would destroy that run` };
    }
    /* The PR-less wording is kept byte-for-byte; a PR state only replaces its first clause. */
    const head = prState === null ? 'no PR and nothing to land' : `PR ${String(prState).toLowerCase()} and nothing to land`;
    return {
      ok: true,
      why:
        `${head} — 0 commits ahead of origin/main, tree clean, ${landless.remoteRef === null ? 'the branches of origin were not read' : landless.remoteRef ? 'branch on origin' : 'no branch on origin'}` +
        (inUse ? ' + idle' : '')
    };
  }
  /* ── THE WORK IS ON MAIN UNDER ANOTHER NAME (--landed) ───────────────────────────────────────
     Opt-in, like --pushed, and for the same reason: trading a tree for a copy elsewhere is a
     judgement. This clause is the PR-LESS case — `--pr` already covers a renamed branch whose new
     name is a prefix of the old, and an OPEN PR's tree stays whatever the flag says, because its
     fixes may still be made here. What is left is the case all three refuse: a branch rebuilt under
     an unrelated name. The same proof is read once more further down, for a MERGED PR whose
     post-merge commit count would otherwise refuse. */
  if (prState === null && landedElsewhere) {
    if (landedElsewhere.ok === false) return { ok: false, why: `no PR for this branch, and ${landedElsewhere.why}` };
    if (landedElsewhere.ok === true) {
      if (inUse && inUse.ok === false) return { ok: false, why: `cannot prove idle: ${inUse.why}` };
      if (inUse && inUse.users && inUse.users.length) {
        const who = inUse.users.map((u) => `PID ${u.pid} (${u.cmd})`).join('; ');
        return { ok: false, why: `IN USE by ${who} — removing it would destroy that run` };
      }
      return { ok: true, why: `no PR for this branch; ${landedElsewhere.why} + tree clean` + (inUse ? ' + idle' : '') };
    }
  }
  if (prState === null) {
    /* NAME THE STATE THAT WAS MEASURED. "cannot prove the work landed" alone does not say what work, and
       the flag hint is only true for a branch that IS on origin. */
    const st =
      landless && typeof landless.commitsAhead === 'number'
        ? ` (${landless.commitsAhead} commit(s) ahead of origin/main; ${landless.remoteRef === null ? 'the branches of origin could not be read' : `branch ${landless.remoteRef ? 'is' : 'is not'} on origin`})`
        : '';
    /* OFFER A FLAG ONLY TO A TREE IT CAN HELP — the 2026-09-28 lesson, applied to the second flag:
       `--landed` is useless for a branch with nothing of its own and is the only answer for one whose
       commits exist nowhere on origin under this name. */
    /* An unread origin (`null`) offers no flag: which one can help is not known. */
    const hint =
      landless && landless.remoteRef === null
        ? ''
        : landless && landless.remoteRef
          ? ' — a pushed, PR-less branch: --pushed'
          : landless && landless.commitsAhead > 0
            ? ' — work landed under another branch name: --landed'
            : '';
    return { ok: false, why: `no PR found for branch — cannot prove the work landed${st}${hint}` };
  }
  if (prState !== 'MERGED') return { ok: false, why: `PR is ${prState}, not MERGED` };
  /* MERGED answers "did a PR from this branch merge", NOT "is every commit on this branch landed",
     and under squash nothing in the graph distinguishes them (row 2026-09-22-wt-done-merged-is-not-landed).
     `unlanded` supplies the missing question. Omitted ⇒ older callers unchanged. */
  if (unlanded && unlanded.ok === false) return { ok: false, why: `cannot count the commits dated after the merge: ${unlanded.why}` };
  /* ── ABSENCE IS NOT A DATE, AND IT FIRES WHERE THE DATE COUNT READS 0 ──────────────────────────
     The count above is the one signal that survived measurement, and its own blind spot is a commit
     written BEFORE the merge and left out of the PR. `addedAbsent` closes that half at file level:
     a path this branch added, absent from the base, whose base history holds no commit for it. The
     tree is then its only copy, so the removal destroys it. `--landed` outranks this, because its
     identifier proof answers the same question with content. Omitted ⇒ older callers unchanged. */
  if (addedAbsent && !(landedElsewhere && landedElsewhere.ok === true)) {
    if (addedAbsent.ok === false && addedAbsent.paths && addedAbsent.paths.length)
      return { ok: false, why: `${addedAbsent.why}; commit them, move them to a branch, or prove the content landed: --landed${landedElsewhere ? ` (tried: ${landedElsewhere.why})` : ''}` };
    if (addedAbsent.ok === false) return { ok: false, why: `cannot prove this branch's added paths landed: ${addedAbsent.why}` };
  }
  /* ── A DATE IS NOT THE CONTENT QUESTION (row 2026-10-12-wt-done-tests-the-date-not-the-content) ──
     The scan above counts commits STAMPED after the merge, and that count refused four reclaimable
     trees of mine on 2026-10-12 — two of them over commits that change zero files (`cd5df27e`,
     `8956b879`, both CI re-triggers). No flag overrode it: `--pr` answers which PR to read and
     `--pushed` answers a PR-less branch, so the only remaining move was removing the tree by hand.
     `--landed` now answers it with the content, and it is a DIFFERENT instrument from the content
     residual this file's own comment records as discarded: the residual asks whether the branch's
     touched paths still differ from main, which a moving base makes non-empty 18 times in 20; the
     identifier proof asks whether every identifier the branch ADDED is on main, and a moving base
     cannot take an added identifier away. The count stays in the message — it is what prompted the
     question — but it no longer decides, and without the flag nothing changes. */
  if (unlanded && unlanded.count > 0) {
    if (!landedElsewhere)
      return {
        ok: false,
        why: `${unlanded.count} commit(s) dated after the PR merged — work continued here and did not land; open a PR for them or move them to a branch before removing — or prove the content landed: --landed`
      };
    if (landedElsewhere.ok !== true) return { ok: false, why: `${unlanded.count} commit(s) dated after the PR merged, and ${landedElsewhere.why}` };
  }
  if (inUse && inUse.ok === false) return { ok: false, why: `cannot prove idle: ${inUse.why}` };
  if (inUse && inUse.users && inUse.users.length) {
    const who = inUse.users.map((u) => `PID ${u.pid} (${u.cmd})`).join('; ');
    return { ok: false, why: `IN USE by ${who} — removing it would destroy that run` };
  }
  const dated = unlanded && unlanded.count > 0 ? ` + ${unlanded.count} commit(s) dated after it, ${landedElsewhere.why}` : unlanded ? ' + no commit dated after the merge' : '';
  /* NAMED ONLY WHEN MEASURED, so a caller that omits the scan keeps its older verdict text. A count
     of 0 added paths is still a measurement and says so. */
  const absent = addedAbsent && addedAbsent.ok === true ? ` + ${addedAbsent.checked} added path(s) present in the base` : '';
  return { ok: true, why: (inUse ? 'PR merged + tree clean + idle' : 'PR merged + tree clean') + dated + absent };
}

/* A RETRIED BRANCH CARRIES ITS PREDECESSOR'S NAME AS A PREFIX, and that is what makes `--pr` PROOF
   rather than an override (row 2026-09-23-wt-done-cannot-be-told-the-pr-landed). Measured case:
   `claude/p3-w2-gap-counters-hrn-v2` holds the work of PR #2627, merged as
   `claude/p3-w2-gap-counters-hrn` — the tool looks PRs up by branch name, finds none, and refuses
   with `no PR found for branch`, which `--force` deliberately does not override.
   `--pr` does not weaken any check: the PR must still be MERGED, the tree still clean and idle, and
   the post-merge commit scan still runs against THAT PR's merge time. All the flag supplies is which
   PR to read, and this relation is what stops an unrelated number being accepted.
   MIN_RELATED_CHARS exists because every branch here begins `claude/` (7 chars): without a floor the
   shared stem alone could satisfy a prefix test on a short enough name. */
const MIN_RELATED_CHARS = 12;
export function namesRelated(branch, prHead) {
  if (!branch || !prHead) return false;
  const [shortName, longName] = branch.length <= prHead.length ? [branch, prHead] : [prHead, branch];
  if (shortName.length < MIN_RELATED_CHARS) return false;
  return longName.startsWith(shortName);
}

/* EVERY `gh` CALL GOES THROUGH HERE (WD-1 of board #27423). `gh` finds the repository from its cwd, so
   a call from outside a checkout failed, and each caller read that failure as "no PR". The cwd is now
   REPO_ROOT, and a failure is `UNREAD` with its reason. `null` keeps ONE meaning: GitHub answered, and
   the answer holds no PR. `runner` is injectable, so an outage can be planted without a network. */
function firstLine(e) {
  return String((e && e.stderr) || (e && e.message) || e)
    .trim()
    .split('\n')[0];
}
const NO_PR = { state: null, mergedAt: null, headRefName: null };
const unread = (why) => ({ state: 'UNREAD', mergedAt: null, headRefName: null, why });
function ghJson(args, runner = run) {
  try {
    return { ok: true, js: JSON.parse(runner('gh', args, { cwd: REPO_ROOT })) };
  } catch (e) {
    return { ok: false, why: firstLine(e) };
  }
}

export function prByNumber(num, runner = run) {
  const r = ghJson(['pr', 'view', String(num), '--json', 'state,mergedAt,headRefName'], runner);
  if (!r.ok) return unread(r.why);
  if (!r.js || !r.js.state) return unread('gh returned no state for that PR');
  return { state: r.js.state, mergedAt: r.js.mergedAt || null, headRefName: r.js.headRefName ?? null };
}

/* A RELAY TREE'S TIP IS THE MERGED PR'S HEAD, under a branch name that never reached origin (or no
   branch at all: a detached relay). Measured 2026-10-22: Kestrel's `wt-acqfix-k9a` sat detached at
   `2a6c0b2f3`, exactly #3855's `headRefOid` after it merged as `claude/acqvocab-hrn`, and the tool
   refused with `no PR found for branch` until a hand check licensed `--landed`. The proof is EQUALITY
   of the tip and a merged PR's head oid — never ancestry, never a name — so nothing weaker is accepted.
   Pure, so --selftest can plant the PR list. */
export function prMatchingTip(prs, tip) {
  if (!tip || !Array.isArray(prs)) return null;
  const hit = prs.find((p) => p && p.state === 'MERGED' && p.headRefOid === tip);
  return hit ? { state: 'MERGED', mergedAt: hit.mergedAt || null, number: hit.number, headRefName: hit.headRefName ?? null } : null;
}

const PR_FIELDS = 'number,state,mergedAt,headRefOid,headRefName';
/* The run asks GitHub for one tip. The search API allows 30 calls a minute, so the list cannot. */
export function searchTip(tip, runner = run) {
  const r = ghJson(['pr', 'list', '--search', tip, '--state', 'merged', '--json', PR_FIELDS, '--limit', '5'], runner);
  if (!r.ok) return unread(r.why);
  if (!Array.isArray(r.js)) return unread('gh returned no list of PRs');
  return prMatchingTip(r.js, tip) || NO_PR;
}
/* The list reads ONE batch of the newest merged PRs and applies the same equality test. An older PR is
   outside the batch, so the list can say `keep` where the run finds the PR; it cannot say the reverse. */
export const LIST_PR_BATCH = 1000;
export function tipFinder(runner = run) {
  let batch = null;
  return (tip) => {
    if (!batch) {
      const r = ghJson(['pr', 'list', '--state', 'merged', '--limit', String(LIST_PR_BATCH), '--json', PR_FIELDS], runner);
      batch = !r.ok ? unread(r.why) : Array.isArray(r.js) ? { prs: r.js } : unread('gh returned no list of PRs');
    }
    return batch.prs ? prMatchingTip(batch.prs, tip) || NO_PR : batch;
  };
}

export function prFor(branch, runner = run) {
  if (!branch) return NO_PR;
  const r = ghJson(['pr', 'list', '--head', branch, '--state', 'all', '--json', 'state,mergedAt', '--limit', '1'], runner);
  if (!r.ok) return unread(r.why);
  if (!Array.isArray(r.js)) return unread('gh returned no list of PRs');
  return r.js.length ? { state: r.js[0].state, mergedAt: r.js[0].mergedAt || null, headRefName: branch } : NO_PR;
}

/* The PR of a tree: by the name of its branch, then by its tip. A failed read of either is UNREAD. */
function prOfTree(w, byTip) {
  const pr = prFor(w.branch);
  if (pr.state !== null) return pr;
  let tip;
  try {
    tip = run('git', ['-C', w.path, 'rev-parse', 'HEAD']).trim();
  } catch (e) {
    return unread(`the tip of the tree could not be read: ${firstLine(e)}`);
  }
  return byTip(tip);
}

/* COMMITS DATED AFTER THE MERGE, which is the one signal that survived measurement. Two cheaper
   candidates were measured on the 20 merged worktrees present on this box, 2026-09-23, and BOTH
   were discarded — recorded here so they are not re-attempted:
     · PR headRefOid ancestry — the oid is ABSENT from this object store in 8 of 12 merged cases
       (Kodiak's base-update commits are never fetched), so refusing on "cannot prove" would block
       two thirds of legitimate reclaims.
     · content residual on the branch's touched paths — 18 of 20 merged branches show a non-empty
       residual, because `main` moves on those same paths after the merge. It cannot tell unlanded
       work from a moving base.
   Commit date is local, needs no remote object, and read 0 on all 20 (no false positives); the
   `--since` mechanism itself was positive-controlled at 91 commits over a one-day window, so the
   zeros are a measurement rather than a broken query. Its residual blind spot is a commit made
   BEFORE the merge yet left out of the PR — the tool catches NONE of these today, so this is
   strictly an improvement, never a proof. */
function unlandedFor(wtPath, mergedAt) {
  if (!mergedAt) return { ok: false, why: 'no merge timestamp from gh' };
  try {
    const n = Number(run('git', ['-C', wtPath, 'rev-list', '--count', '--since', mergedAt, 'HEAD']).trim());
    if (!Number.isFinite(n)) return { ok: false, why: 'rev-list returned no count' };
    return { ok: true, count: n };
  } catch {
    return { ok: false, why: 'rev-list failed' };
  }
}

/* THE FILE-LEVEL QUESTION THE DATE COUNT CANNOT ASK (row
   2026-11-04-wt-done-removes-a-tree-over-a-commit-stamped-before-the-merge). `unlandedFor` counts
   commits STAMPED after the merge, so a commit written minutes BEFORE the merge and never pushed
   counts zero. The tree is then the only place its files exist, and the removal is the last copy.

   THE NAIVE RULE IS UNUSABLE, AND THE MEASUREMENT IS WHY. Heron, 2026-11-04, over the 8 worktrees on
   rig-x870 holding a MERGED PR: "a path the branch ADDED that is absent from the base" refused ALL 8,
   and all 8 are false. Every one refuses over its own `changes/*.md` changeset, which a release
   consumes and deletes. File-level absence alone cannot tell unlanded work from a release doing its
   job, exactly as the content residual in the comment above cannot tell it from a moving base.

   THE DISCRIMINATOR IS THE BASE'S OWN HISTORY. `git rev-list --count <base> -- <path>` reads 2 on each
   of those 8 consumed changesets, which names the add and the delete. It read 0 for the never-pushed
   `handoffs/` file of the row's measured case. So the arm is narrow: an added path, absent from the
   base, whose base history holds NO commit at all. Over the 8 merged trees that is 0 refusals.

   TWO LIMITS, both stated rather than hidden. The history test moves with the base, so a file rescued
   by a later PR reads 1 afterwards and would pass — the rule is right at the moment of the removal,
   never retroactively. And this is a FILE-level test: a path present in the base under different
   content passes here, because content is `--landed`'s question and this one is absence. */
/* `fetch` is an option rather than a fact of the function, so the suite can drive the real git
   commands against a temp repository that has no origin. Every production caller keeps the fetch. */
export function addedAbsentFor(wtPath, base = 'refs/remotes/origin/main', { fetch = true } = {}) {
  if (fetch) {
    try {
      fetchMainOnce();
    } catch {
      return { ok: false, why: `cannot reach ${base} — no base to test this branch's added paths against` };
    }
  }
  let names;
  try {
    names = run('git', ['-C', wtPath, 'diff', '--diff-filter=A', '--name-only', `${base}...HEAD`]);
  } catch (e) {
    return { ok: false, why: `cannot list the paths this branch added (${String(e.message || e).split('\n')[0]})` };
  }
  const added = names
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const absent = [];
  for (const p of added) {
    let inBase = true;
    try {
      run('git', ['-C', wtPath, 'cat-file', '-e', `${base}:${p}`]);
    } catch {
      inBase = false;
    }
    if (inBase) continue;
    /* ABSENT NOW — so ask whether the base ever carried it. A non-finite count reads as "cannot
       look", which keeps the path on the refusing side rather than guessing it landed. */
    let everThere = null;
    try {
      everThere = Number(run('git', ['-C', wtPath, 'rev-list', '--count', base, '--', p]).trim());
    } catch {
      everThere = null;
    }
    if (everThere === null || !Number.isFinite(everThere) || everThere === 0) absent.push(p);
  }
  if (absent.length)
    return {
      ok: false,
      checked: added.length,
      paths: absent,
      why: `${absent.length} path(s) this branch added are absent from ${base} and its history holds no commit for them — this tree is their only copy: ${absent.slice(0, 4).join(', ')}${absent.length > 4 ? ` (+${absent.length - 4} more)` : ''}`
    };
  return { ok: true, checked: added.length, paths: [] };
}

/* --pushed proof: every local commit of the worktree's branch is contained in origin/<branch>, read
   from a FRESH fetch of that one branch (never from a stale remote-tracking ref). Detached ⇒ cannot
   prove; a fetch failure ⇒ cannot prove; the tip not an ancestor ⇒ commits exist only here. */
export function onOrigin(branch, runner = run) {
  try {
    const ref = `refs/heads/${branch}`;
    return runner('git', ['-C', REPO_ROOT, 'ls-remote', 'origin', ref])
      .split('\n')
      .some((l) => l.split('\t')[1] === ref);
  } catch {
    return null;
  }
}
function pushedFor(wtPath, branch, { emptyOnly = false } = {}) {
  /* Strongest case first (Heron, 2026-09-26, wt-qcstall-hrn): a branch with NO commits of its own —
     HEAD contained in a freshly fetched origin/main — has nothing to land and nothing to prove; the
     tree was a measurement bench. Checked before the branch fetch so it holds for a branch that was
     never pushed and even for a detached HEAD sitting on main. */
  /* THE TWO CASES ARE NOT THE SAME TRADE, so they are labelled. `empty` LOSES NOTHING — there are no
     commits, so there is nothing a removal could be the last copy of. `contained` trades a tree for a
     copy on origin, which is a judgement and stays opt-in behind --pushed. The caller reads `kind`; it
     is the reason the no-flag path can be a caller of this function rather than a twin of it.
     `remoteRef` and `commitsAhead` are published for the REFUSAL TEXT: a refusal that names the state
     it measured is what was missing (see the header note on the flag's name).
     `remoteRef` is null when origin did not answer: that is not "not on origin". The read names the
     repository with `-C` and the ref in full, because `ls-remote … x` also matches `other/x`. */
  const remoteRef = branch ? onOrigin(branch) : false;
  /* MEASURE FIRST, DECIDE AFTER — and measure on EVERY path, because the refusal quotes these numbers.
     A first cut computed `commitsAhead` only inside the success branch, so the commonest refusal (a
     local branch with commits, never pushed) printed no state at all: exactly the uninformative message
     this change exists to remove, reintroduced one level down. Caught by running it, not by reading it. */
  let commitsAhead = null;
  try {
    fetchMainOnce();
    commitsAhead = Number(run('git', ['-C', wtPath, 'rev-list', '--count', 'refs/remotes/origin/main..HEAD']).trim());
    if (!Number.isFinite(commitsAhead)) commitsAhead = null;
  } catch {
    commitsAhead = null; // cannot reach origin/main — the refusal says so rather than guessing 0
  }
  if (commitsAhead === 0) return { ok: true, kind: 'empty', remote: 'origin/main (no commits of its own)', commitsAhead, remoteRef };
  /* `emptyOnly` stops here instead of proving containment in origin/<branch>: the caller that asks for
     it honours the `empty` kind alone, and the branch fetch below would cost a round trip (a failing one
     for a merged branch Kodiak has deleted) to answer a question nobody reads. ONE function still takes
     the measurement, so the two call sites can never disagree about what was measured. */
  if (emptyOnly) return { ok: false, why: `${commitsAhead === null ? 'unknown' : commitsAhead} commit(s) ahead of origin/main`, remoteRef, commitsAhead };
  if (!branch) return { ok: false, why: 'detached HEAD not on origin/main — no branch to compare with origin', remoteRef, commitsAhead };
  try {
    run('git', ['-C', REPO_ROOT, 'fetch', '-q', 'origin', branch]); // shared refs; never a process in the tree
  } catch (e) {
    return { ok: false, why: `fetch origin ${branch} failed (${firstLine(e)}) — ${remoteRef === false ? 'the branch is not on origin' : 'origin did not give the branch'}`, remoteRef, commitsAhead };
  }
  try {
    run('git', ['-C', wtPath, 'merge-base', '--is-ancestor', 'HEAD', `refs/remotes/origin/${branch}`]);
  } catch {
    return { ok: false, why: `local HEAD is not contained in origin/${branch} — commits exist only in this tree`, remoteRef, commitsAhead };
  }
  return { ok: true, kind: 'contained', remote: `origin/${branch}`, remoteRef, commitsAhead };
}
/* ── A BRANCH NAME IS NOT THE WORK (row 2026-09-28-wt-done-cannot-retire-a-worktree-whose-branch-was-rebuilt)
   Measured: `wt-ringwit-hrn` held `claude/ring-stall-witness-hrn`, abandoned before being pushed and
   rebuilt as `claude/ring-stall-witness2-hrn`, which landed as #3168. The tool refused three ways and
   every answer was RIGHT — "no PR found for branch", "the branch is not on origin", "#3168 merged as
   '…witness2-hrn', which is not a rename of '…witness-hrn'". None of them can express "this work is on
   main under another name", so the tree stayed on a volume at 89 % until someone removed it by hand.
   ⚠️ BYTE-IDENTITY OF THE TOUCHED FILES IS TOO STRICT, measured on that very case: 2 of its 3 files
   differ because what landed is a LATER revision of the same work (post-format, post-survivor-drain)
   and only the changeset matched byte-for-byte. The checkable property is weaker and still sufficient:
   every IDENTIFIER the branch's commits added is present on the base. */
const MIN_LANDED_IDS = 3;
/**
 * Identifier-shaped tokens a unified diff ADDS. Not words: a token must be ≥6 chars and carry an
 * underscore or an inner capital, which is what separates `witness_judges` and `RING_WITNESS_TOL_S`
 * from the English in a comment. Prose tokens would make the check either vacuous (nothing to find) or
 * unsatisfiable (a comment word absent from main), and both failures read as a verdict.
 */
export function addedIdentifiers(diffText) {
  const ids = new Set();
  for (const line of String(diffText || '').split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const m of line.slice(1).matchAll(/[A-Za-z_][A-Za-z0-9_]{5,}/g)) {
      const tok = m[0];
      if (!/_/.test(tok) && !/[a-z][A-Z]/.test(tok) && !/^[A-Z0-9_]+$/.test(tok)) continue;
      ids.add(tok);
    }
  }
  return [...ids].sort();
}
/**
 * Pure decision over a presence predicate, so it is testable without a repo.
 * ⚠️ A FLOOR, because "no identifiers added" must not read as "all of them landed" — that is §4b's
 * success reported about something never examined, in a tool that then DELETES a directory.
 */
export function landedByIdentifiers(all, isOnBase, { base = 'origin/main', min = MIN_LANDED_IDS, wasAtFork = null } = {}) {
  if (!Array.isArray(all)) return { ok: false, why: 'no diff to read — cannot tell what this branch added' };
  /* ONLY A NAME THAT THE BRANCH MADE IS EVIDENCE (board #19269 F2). A name that was in the tree at
     the fork point is on the base whether or not this branch landed, so a logic change that uses old
     names again read "all 5 identifier(s) are present" for work that was not on main. `wasAtFork`
     drops those names BEFORE the floor. A caller that passes no predicate keeps the older count. */
  let ids = all;
  if (wasAtFork) {
    ids = [];
    for (const id of all) {
      let old;
      try {
        old = wasAtFork(id) === true;
      } catch (e) {
        return { ok: false, why: `cannot search the fork point for ${id}: ${String((e && e.message) || e).split('\n')[0]}`, checked: 0 };
      }
      if (!old) ids.push(id);
    }
  }
  const reused = all.length - ids.length;
  const reusedNote = reused ? `; ${reused} more were in the tree at the fork point, so they prove nothing` : '';
  if (ids.length < min)
    return { ok: false, why: `only ${ids.length} identifier(s) ${wasAtFork ? 'new to' : 'added by'} this branch — too few to prove the work landed (floor ${min})${reusedNote}`, checked: ids.length };
  const absent = [];
  for (const id of ids) {
    let present;
    try {
      present = isOnBase(id) === true;
    } catch (e) {
      return { ok: false, why: `cannot search ${base} for ${id}: ${String((e && e.message) || e).split('\n')[0]}`, checked: ids.length };
    }
    if (!present) absent.push(id);
  }
  if (absent.length)
    return {
      ok: false,
      why: `${absent.length} of ${ids.length} identifier(s) this branch added are NOT on ${base}: ${absent.slice(0, 4).join(' ')}${absent.length > 4 ? ' …' : ''}`,
      checked: ids.length,
      absent
    };
  return { ok: true, why: `all ${ids.length} identifier(s) ${wasAtFork ? 'new to this branch' : 'this branch added'} are present on ${base}`, checked: ids.length, absent: [] };
}
/**
 * `verdict\tpath` lines from `rebase-safe --classify` → a Map. Returns null when a line does not carry
 * exactly one tab and one of the two verdicts, because a listing we cannot read is not a classification.
 */
export function parseClassify(text) {
  const out = new Map();
  for (const line of String(text == null ? '' : text).split('\n')) {
    if (!line.trim()) continue;
    const i = line.indexOf('\t');
    if (i < 1) return null;
    const verdict = line.slice(0, i);
    const path = line.slice(i + 1);
    if ((verdict !== 'source' && verdict !== 'generated') || !path) return null;
    out.set(path, verdict);
  }
  return out;
}
/**
 * Split a `git diff --name-only` listing into the SOURCE paths this proof can read, the GENERATED
 * artifacts it must not, and the paths nobody classified. Returns null when there are no verdicts.
 *
 * ⚠️ AN UNCLASSIFIED PATH IS NOT EVIDENCE EITHER WAY, so it is counted rather than assumed. The
 * caller refuses on both null and a non-empty `unknown`. `rebase-safe` fails closed by calling
 * everything SOURCE, because its unsafe act is auto-resolving a file; this tool's unsafe act is
 * DELETING a directory, and reading everything as source is what made the hatch unreachable.
 *
 * A generated artifact's identifiers are a function of source, so excluding them removes no evidence.
 * Widening the buffer alone would have traded the ENOBUFS for a HANG: measured 2026-10-30 on
 * `claude/pbeat-hrn`, the whole diff adds 5225 identifiers and the source diff 62, and
 * `landedByIdentifiers` runs one `git grep` per identifier.
 */
export function splitDiffPaths(nameOnlyText, verdicts) {
  if (!verdicts) return null;
  const source = [];
  const generated = [];
  const unknown = [];
  for (const line of String(nameOnlyText == null ? '' : nameOnlyText).split('\n')) {
    const path = line.trim();
    if (!path) continue;
    const v = verdicts.get(path);
    if (v === 'generated') generated.push(path);
    else if (v === 'source') source.push(path);
    else unknown.push(path);
  }
  return { source, generated, unknown };
}
/* THE CLASSIFIER IS ANOTHER TOOL'S, AND IT IS SPAWNED RATHER THAN IMPORTED. `rebase-safe.mjs` reads the
   generated set from the builders that own it (§2c), which is the list this proof needs — but it refuses
   a cross-checkout invocation in a MODULE-LEVEL block, so `import`ing it exits 4 before this file runs.
   That refusal is right for its own CLI and wrong for a tool invoked by absolute path from anywhere
   (row 2026-10-12-wt-done-resolves-the-repo-from-the-shell-cwd). So it runs as a child, in ITS own
   checkout, and one call classifies every path. */
function classifyPaths(paths) {
  const script = path.join(REPO_ROOT, 'tools', 'rebase-safe.mjs');
  if (!existsSync(script)) return null;
  try {
    return parseClassify(run(process.execPath, [script, '--classify', ...paths], { cwd: REPO_ROOT }));
  } catch {
    /* exit 2 is its fail-closed refusal — the builders' owned sets were unreadable. */
    return null;
  }
}
/* The impure half: the diff against the base, then one `git grep` per identifier over the base TREE
   (never the working tree, which is the thing being retired). */
function landedElsewhereFor(wtPath, mergedAt = null, base = 'origin/main') {
  try {
    fetchMainOnce();
  } catch {
    return { ok: false, why: `cannot reach ${base} — no base to compare this branch's work with` };
  }
  /* NAMES FIRST — a listing is small whatever the branch re-bundled, and it is what tells source from
     generated. The content diff then names those paths explicitly. */
  let names;
  try {
    names = run('git', ['-C', wtPath, 'diff', '--name-only', `refs/remotes/origin/main...HEAD`]);
  } catch (e) {
    return { ok: false, why: `diff against ${base} failed (${String(e.message || e).split('\n')[0]})` };
  }
  const split = splitDiffPaths(
    names,
    classifyPaths(
      names
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    )
  );
  if (!split)
    return {
      ok: false,
      why: `cannot read the builders' owned sets, so a generated artifact cannot be told from source — refusing rather than reading a re-bundled diff`
    };
  if (split.unknown.length)
    return {
      ok: false,
      why: `${split.unknown.length} path(s) in this branch's diff were classified neither source nor generated — refusing rather than guessing`
    };
  if (!split.source.length)
    return {
      ok: false,
      why: `this branch changed ${split.generated.length} generated artifact(s) and no source file — nothing this proof can read`
    };
  let diff;
  try {
    diff = run('git', ['-C', wtPath, 'diff', '-U0', `refs/remotes/origin/main...HEAD`, '--', ...split.source]);
  } catch (e) {
    return {
      ok: false,
      why: `diff against ${base} over ${split.source.length} source path(s) failed (${String(e.message || e).split('\n')[0]})`
    };
  }
  let fork;
  try {
    fork = run('git', ['-C', wtPath, 'merge-base', 'refs/remotes/origin/main', 'HEAD']).trim();
  } catch (e) {
    return { ok: false, why: `no merge base with ${base} (${String(e.message || e).split('\n')[0]}) — cannot tell a new name from an old one` };
  }
  if (!/^[0-9a-f]{40,64}$/.test(fork)) return { ok: false, why: `no merge base with ${base} — cannot tell a new name from an old one` };
  const whole = landedByIdentifiers(addedIdentifiers(diff), (id) => treeHolds(wtPath, 'refs/remotes/origin/main', id), { base, wasAtFork: (id) => treeHolds(wtPath, fork, id) });
  if (!whole.ok || !mergedAt) return whole;
  const later = laterCommitsLanded(wtPath, mergedAt);
  return later.ok ? { ...whole, why: `${whole.why}; ${later.why}` } : later;
}
/* THE NAMES OF THE PR DO NOT PROVE THE COMMITS AFTER IT (WD-2 of board #27423). The proof above reads
   the whole branch, so the names that the merged PR brought to main also "proved" a commit made after
   the merge and never pushed. This one reads ONLY the branch's own commits dated after the merge. Each
   of them that changes a source file must add a name that its parent does not hold, or it refuses by
   its sha; then all those names must be on the base. A commit that changes no file (a CI re-trigger)
   or only generated files has no content to lose, so it needs no name.
   `--since-as-filter` reads every commit: plain `--since` stops at the first older one it meets. */
export function laterCommitsLanded(wtPath, mergedAt, { base = 'refs/remotes/origin/main', classify = classifyPaths, min = MIN_LANDED_IDS } = {}) {
  const git = (...a) => run('git', ['-C', wtPath, ...a]);
  const lines = (t) => t.split('\n').filter(Boolean);
  try {
    const shas = lines(git('rev-list', `--since-as-filter=${mergedAt}`, `${base}..HEAD`));
    const names = new Set();
    let read = 0;
    for (const sha of shas) {
      const short = sha.slice(0, 9);
      const listing = git('show', '--format=', '--name-only', sha);
      const paths = lines(listing);
      if (!paths.length) continue;
      const split = splitDiffPaths(listing, classify(paths));
      if (!split || split.unknown.length) return { ok: false, why: `cannot tell source from generated in commit ${short}, dated after the merge` };
      if (!split.source.length) continue;
      read++;
      const fresh = addedIdentifiers(git('show', '--format=', '-U0', sha, '--', ...split.source)).filter((id) => !treeHolds(wtPath, `${sha}^`, id));
      if (!fresh.length) return { ok: false, why: `commit ${short}, dated after the merge, changes ${split.source.length} source file(s) and adds no new name — nothing proves that it landed` };
      for (const id of fresh) names.add(id);
    }
    if (!read) return { ok: true, why: `${shas.length} later commit(s) of this branch, none with a source change` };
    const v = landedByIdentifiers([...names].sort(), (id) => treeHolds(wtPath, base, id), { min });
    return { ...v, why: `in the ${read} later commit(s) with a source change: ${v.why}` };
  } catch (e) {
    return { ok: false, why: `cannot read the commits dated after the merge (${firstLine(e)})` };
  }
}
/* Is this text somewhere in the tree of that commit. `git grep` exits 1 for "no match", which is
   absent and not an error; each other exit code throws, so a search that could not run never reads
   as a name that is absent. */
export function treeHolds(wtPath, rev, id) {
  try {
    run('git', ['-C', wtPath, 'grep', '-q', '-F', '-e', id, rev]);
    return true;
  } catch (e) {
    if (e && e.status === 1) return false;
    throw e;
  }
}
/* One spelling of "this is the primary checkout", read by the list and by the removal path.
   WD-1 A3 (Tern batch 108): the branch name alone missed a DETACHED primary, which read REMOVABLE.
   The primary is now the FIRST tree in `git worktree list`: git always lists the main working tree
   first, also on a detached HEAD. REPO_ROOT is not the test, because it is the location of the tool
   that runs, so a copy run from a linked tree would call that tree the primary (decision #11940).
   The branch test stays, so no tree the old rule kept goes. */
export function isMainWt(w, wts) {
  if (w.branch === 'main' || w.branch === 'master') return true;
  return !!(wts && wts.length && path.resolve(w.path) === path.resolve(wts[0].path));
}
/* WD-1 A1: `--untracked-files=all`, because `status.showUntrackedFiles=no` in a peer's config hid an
   untracked only-copy file from a bare `--porcelain`, and the removal then ran. The flag overrides
   the config, and `all` also counts each file inside an untracked directory. */
export function dirtyCountFor(wtPath) {
  return run('git', ['-C', wtPath, 'status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean).length;
}
/* THE FILES THAT `git status` DOES NOT COUNT AND THE REMOVAL DELETES (board #19269 F1). The ignore
   file names the folders where measurement output lands (`uploads/*`, `ppg-nights/`, `scraps/`), so
   a bench tree read "clean" and `git worktree remove` then deleted its results.

   THE EXEMPT LIST IS MEASURED. On 2026-12-22 the 118 linked trees on rig-x870 held 5 kinds of
   ignored entry: a link (`node_modules`, `.venv`), a tool cache, a coverage file, a gate verdict and
   a mutation journal. Tern measured the short list on #19311: with only the two links exempt the
   tool refuses 47 of 108 trees. Each exempt entry below is a thing that its tool writes again. A
   mutation journal is hours of results, so it is NOT exempt. A LINK is exempt under any name,
   because the removal deletes the link and not the target. */
export const IGNORED_EXEMPT = [
  /(^|\/)node_modules\/?$/,
  /(^|\/)\.venv\/?$/,
  /(^|\/)__pycache__\/$/,
  /\.pyc$/,
  /(^|\/)\.(cache|ruff_cache|pytest_cache|mypy_cache|hypothesis)\/$/,
  /^capture-host\/\.coverage(\.[^/]+)?$/,
  /^capture-host\/\.mypy-latest\.txt$/,
  /^capture-host\/\.[a-z]+-verdict\.json$/
];
/* The ignored entries of a `git status --porcelain -z --ignored` listing. A rename record holds two
   names, so the name after it is skipped and is never read as a status line. */
export function parseIgnored(zText) {
  const out = [];
  const recs = String(zText || '').split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.length < 4) continue;
    if (r[0] === 'R' || r[0] === 'C') i++;
    else if (r.startsWith('!! ')) out.push(r.slice(3));
  }
  return out;
}
export function ignoredKept(entries, isLink = () => false) {
  return entries.filter((e) => !IGNORED_EXEMPT.some((re) => re.test(e)) && !isLink(e));
}
export function ignoredFor(wtPath) {
  let listing;
  try {
    listing = run('git', ['-C', wtPath, 'status', '--porcelain', '-z', '--ignored', '--untracked-files=normal']);
  } catch (e) {
    return {
      ok: false,
      why: String((e && e.stderr) || (e && e.message) || e)
        .trim()
        .split('\n')[0]
    };
  }
  const entries = parseIgnored(listing);
  const isLink = (e) => {
    try {
      return lstatSync(path.join(wtPath, e.replace(/\/$/, ''))).isSymbolicLink();
    } catch {
      return false; // a name that cannot be read is not shown to be a link, so it stays on the list
    }
  };
  return { ok: true, entries: entries.length, kept: ignoredKept(entries, isLink) };
}
/* WD-1 A2: what the tree on disk is, as a NAMED state. A registered tree with no directory read
   `dirty=-1`, which `Math.max(0, …)` turned into a clean count. A status read that fails refuses in
   a sentence, never a stack.
     { state: 'present', dirty } · { state: 'absent' } · { state: 'unreadable', why } */
export function treeState(wtPath) {
  if (!existsSync(wtPath)) return { state: 'absent' };
  try {
    return { state: 'present', dirty: dirtyCountFor(wtPath) };
  } catch (e) {
    return {
      state: 'unreadable',
      why: String((e && e.stderr) || (e && e.message) || e)
        .trim()
        .split('\n')[0]
    };
  }
}
/* The sentence a non-present tree prints, in the list and in the refusal alike. */
export function treeStateWhy(ts) {
  if (ts.state === 'absent') return 'the registered directory is absent, so nothing was measured (`git worktree prune` clears the entry)';
  return `git status could not read the tree (${ts.why}), so nothing was measured`;
}

/* THE FACTS AND THE VERDICT OF ONE TREE, FOR THE LIST AND FOR THE RUN (WD-5 of board #27423). The two
   gathered their facts apart, and the list lacked the added-path scan, so it printed REMOVABLE for a
   tree that the run refused. One function cannot disagree with itself. The flags are the only
   difference, and a list passes none.
   `land` is computed once for two roles: `landless` decides the empty case with no flag, `pushed`
   carries the opt-in containment. `emptyOnly` whenever nobody reads the containment. The primary
   checkout is refused first, and its ignored corpus is large, so nothing is scanned there. */
function judgeTree(w, wts, ts, pr, { pushed = false, landed = false } = {}) {
  const isMain = isMainWt(w, wts);
  if (isMain || pr.state === 'UNREAD') return verdict({ prState: pr.state, prWhy: pr.why, dirtyCount: ts.dirty, isMain });
  const merged = pr.state === 'MERGED';
  const usePushed = pushed && !merged;
  const land = pr.state === 'OPEN' ? undefined : pushedFor(w.path, w.branch, { emptyOnly: !usePushed });
  return verdict({
    prState: pr.state,
    dirtyCount: ts.dirty,
    isMain,
    locked: w.locked,
    ignored: ignoredFor(w.path),
    inUse: usersOfPath(w.path),
    declared: declaredConsumers(w.path),
    unlanded: merged ? unlandedFor(w.path, pr.mergedAt) : undefined,
    addedAbsent: merged ? addedAbsentFor(w.path) : undefined,
    pushed: usePushed ? land : undefined,
    landless: land,
    landedElsewhere: landed ? landedElsewhereFor(w.path, merged ? pr.mergedAt : null) : undefined
  });
}

function main(argv) {
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'wt-done' });
  let wts;
  try {
    wts = parseWorktrees(run('git', ['-C', REPO_ROOT, 'worktree', 'list', '--porcelain']));
  } catch (e) {
    /* Name the reason rather than print a stack: a refusal is a sentence. */
    console.error(
      `✕ cannot list worktrees of ${REPO_ROOT}: ${
        String((e && e.stderr) || (e && e.message) || e)
          .trim()
          .split('\n')[0]
      }`
    );
    return 2;
  }
  if (argv.includes('--list')) {
    console.log(`DENOMINATOR: ${wts.length} worktree(s) registered`);
    const byTip = tipFinder();
    for (const w of wts) {
      const ts = treeState(w.path);
      if (ts.state !== 'present') {
        console.log(`keep       ${w.path}  [${w.branch ?? 'detached'}]  dirty=${ts.state} — ${treeStateWhy(ts)}`);
        continue;
      }
      const pr = prOfTree(w, byTip);
      const v = judgeTree(w, wts, ts, pr);
      console.log(`${v.ok ? 'REMOVABLE ' : 'keep      '} ${w.path}  [${w.branch ?? 'detached'}]  pr=${pr.state ?? '-'} dirty=${ts.dirty} — ${v.why}`);
    }
    return 0;
  }
  const prFlagAt = argv.indexOf('--pr');
  const prArg = prFlagAt >= 0 ? argv[prFlagAt + 1] : null;
  if (prFlagAt >= 0 && !/^[0-9]+$/.test(prArg ?? '')) {
    console.error('usage: --pr <number>');
    return 2;
  }
  const pushedFlag = argv.includes('--pushed');
  const landedFlag = argv.includes('--landed');
  const targets = positionalArgs(argv, ARGV_SPEC);
  if (prArg && targets.length !== 1) {
    console.error(`✕ --pr names ONE PR, so it applies to ONE worktree (got ${targets.length})`);
    return 2;
  }
  if (!targets.length) {
    console.error('usage: node tools/wt-done.mjs --list | [--pushed] [--landed] [--pr <n>] <worktree-path> [...]');
    return 2;
  }
  let fail = 0;
  for (const t of targets) {
    const found = resolveTarget(t, wts);
    if (found.why) {
      console.error(`✕ ${t}: ${found.why}`);
      fail++;
      continue;
    }
    const w = found.w;
    if (found.moved) console.log(`  ${t} is registered at ${w.path} (a wt-new root); that tree is the one judged`);
    /* WD-1 A2 — measure the tree first. An absent directory or a failed status read refuses here in
       a sentence, so no verdict is reached over a tree nobody measured. */
    const ts = treeState(w.path);
    if (ts.state !== 'present') {
      console.error(`✕ REFUSE ${t}: ${treeStateWhy(ts)}`);
      fail++;
      continue;
    }
    let pr;
    if (prArg) {
      const named = prByNumber(prArg);
      if (named.state !== 'UNREAD' && !namesRelated(w.branch, named.headRefName)) {
        console.error(`✕ REFUSE ${t}: PR #${prArg} merged as '${named.headRefName ?? '(unknown)'}', which is not a rename of '${w.branch}' — supply the PR that carries THIS branch's work`);
        fail++;
        continue;
      }
      if (named.state !== 'UNREAD') console.log(`  proof: PR #${prArg} is ${named.state} as '${named.headRefName}' (this branch is a rename of it)`);
      pr = named;
    } else {
      pr = prOfTree(w, searchTip);
      if (pr.number) console.log(`  proof: PR #${pr.number} merged as '${pr.headRefName}' with this tree's tip as its head`);
    }
    const v = judgeTree(w, wts, ts, pr, { pushed: pushedFlag, landed: landedFlag });
    if (!v.ok) {
      console.error(`✕ REFUSE ${t}: ${v.why}`);
      fail++;
      continue;
    }
    /* Git can still refuse (a race, a lock set a moment ago). That is a refusal of ONE target: it is
       printed as a sentence, and the next target is still examined. */
    try {
      run('git', ['-C', REPO_ROOT, 'worktree', 'remove', w.path]); // no --force, deliberately
    } catch (e) {
      console.error(`✕ REFUSE ${t}: git did not remove it: ${firstLine(e)}`);
      fail++;
      continue;
    }
    console.log(`✓ removed ${t} (${v.why})`);
  }
  return fail ? 1 : 0;
}

/* self-test: node tools/wt-done.mjs --selftest (pure core only — no repo, no gh) */
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) {
  /* A caller can hold `GIT_DIR`, and `git init` below would then write to that repository (`git-env.mjs`). */
  dropCallerGitEnv();
  /* COUNTED, not narrated. This line read `selftest: 6/6 ok` as a hardcoded string while the file
     carried fourteen assertions — the same defect as an advisory row that prints its baseline
     instead of its measurement: a summary that cannot be wrong is not a summary. */
  let ran = 0;
  const assert = (c, m) => {
    ran++;
    if (!c) {
      console.error('SELFTEST FAIL:', m);
      process.exit(1);
    }
  };
  assert(!verdict({ prState: 'MERGED', dirtyCount: 1, isMain: false }).ok, 'dirty must refuse even when merged');
  assert(!verdict({ prState: 'OPEN', dirtyCount: 0, isMain: false }).ok, 'open PR must refuse');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false }).ok, 'no PR must refuse');
  assert(!verdict({ prState: 'MERGED', dirtyCount: 0, isMain: true }).ok, 'main checkout must refuse');
  assert(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false }).ok, 'merged+clean must pass');
  // --pushed: a PR-less branch whose commits are all on origin may go; nothing weaker
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false }).ok, 'no PR without --pushed still refuses');
  assert(verdict({ prState: null, dirtyCount: 0, isMain: false, pushed: { ok: true, remote: 'origin/x' } }).ok, 'no PR + pushed + clean passes');
  assert(!verdict({ prState: null, dirtyCount: 1, isMain: false, pushed: { ok: true, remote: 'origin/x' } }).ok, 'pushed never overrides dirty');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, pushed: { ok: false, why: 'not contained' } }).ok, 'pushed proof failed ⇒ refuse');
  assert(!verdict({ prState: 'OPEN', dirtyCount: 0, isMain: false, pushed: { ok: true, remote: 'origin/x' } }).ok, 'an OPEN PR is not a pushed-only branch — stays');
  assert(verdict({ prState: 'CLOSED', dirtyCount: 0, isMain: false, pushed: { ok: true, remote: 'origin/x' } }).ok, 'a CLOSED PR whose commits are on origin may go (the tree is not the only copy)');
  assert(!verdict({ prState: 'CLOSED', dirtyCount: 0, isMain: false }).ok, 'a CLOSED PR without --pushed still refuses');

  /* ── THE EMPTY TREE NEEDS NO FLAG, and the refusal names what it measured (2026-09-28) ───────────
     `landless` is pushedFor's answer computed regardless of --pushed; only its `empty` kind is honoured
     without the flag, because an empty tree cannot be the last copy of anything. The wording legs are
     here because the wording is the defect this fixes: the old refusal hinted `--pushed` at every
     PR-less tree, including ones the flag cannot help, and that hint cost a manual removal. */
  const EMPTY = { ok: true, kind: 'empty', commitsAhead: 0, remoteRef: false };
  {
    const tip = '2a6c0b2f37040a33507009c495f620d560255e2b';
    const merged = { number: 3855, state: 'MERGED', mergedAt: '2026-10-22T23:13:18Z', headRefOid: tip, headRefName: 'claude/acqvocab-hrn' };
    // The positive control first: a matcher that refused everything would pass both refusals below.
    assert(prMatchingTip([merged], tip)?.number === 3855, 'a merged PR whose head IS the tip proves the relay tree landed');
    assert(prMatchingTip([{ ...merged, headRefOid: 'f'.repeat(40) }], tip) === null, 'a merged PR that only CONTAINS the tip is no proof');
    assert(prMatchingTip([{ ...merged, state: 'OPEN' }], tip) === null, 'an OPEN PR with the tip as head is no proof');
  }
  const CONTAINED = { ok: true, kind: 'contained', remote: 'origin/x', commitsAhead: 3, remoteRef: true };
  assert(verdict({ prState: null, dirtyCount: 0, isMain: false, landless: EMPTY }).ok, 'an EMPTY tree passes with no flag');
  assert(!verdict({ prState: null, dirtyCount: 1, isMain: false, landless: EMPTY }).ok, 'empty never overrides dirty');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, landless: CONTAINED }).ok, 'a CONTAINED tree still needs --pushed — trading a tree for a remote copy stays a judgement');
  assert(verdict({ prState: null, dirtyCount: 0, isMain: false, landless: CONTAINED, pushed: CONTAINED }).ok, '…and passes when the flag is given');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, landless: EMPTY, inUse: { ok: true, users: [{ pid: 7, cmd: 'node x' }] } }).ok, 'an empty tree IN USE still refuses');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, landless: { ok: false, why: 'fetch failed' } }).ok, 'an unprovable landless state refuses');
  /* THE WORDING, asserted because it is the thing that was wrong. */
  const wContained = verdict({ prState: null, dirtyCount: 0, isMain: false, landless: CONTAINED }).why;
  assert(/3 commit\(s\) ahead of origin\/main/.test(wContained), 'the refusal names the commit count it measured');
  assert(/branch is on origin/.test(wContained), '…and whether the branch is on origin');
  assert(/--pushed/.test(wContained), '…and offers the flag to a tree the flag can help');
  const wLocal = verdict({ prState: null, dirtyCount: 0, isMain: false, landless: { ok: false, why: 'not contained', commitsAhead: 2, remoteRef: false } }).why;
  assert(/branch is not on origin/.test(wLocal), 'a never-pushed branch is described as such');
  assert(!/--pushed/.test(wLocal), '…and is NOT offered a flag that cannot help it — the hint that cost a manual removal');
  assert(/0 commits ahead of origin\/main/.test(verdict({ prState: null, dirtyCount: 0, isMain: false, landless: EMPTY }).why), 'the success prints the measurements it acted on');
  assert(!verdict({ prState: 'CLOSED', dirtyCount: 0, isMain: false, pushed: { ok: false, why: 'not contained' } }).ok, 'a CLOSED PR with commits only here refuses');
  assert(/closed unmerged/.test(verdict({ prState: 'CLOSED', dirtyCount: 0, isMain: false, pushed: { ok: true, remote: 'origin/x' } }).why), 'the pass says the PR was closed, not merged');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, pushed: { ok: true, remote: 'origin/x' }, inUse: { ok: true, users: [{ pid: 7, cmd: 'x' }] } }).ok, 'pushed never overrides in-use');
  assert(/origin\/x/.test(verdict({ prState: null, dirtyCount: 0, isMain: false, pushed: { ok: true, remote: 'origin/x' } }).why), 'the pass names the remote it verified');
  /* ── the IDLE leg ─────────────────────────────────────────────────────────────────────────────
     A tree can be merged AND clean AND have a gate running in it; that combination is what this
     check exists for, so it is asserted directly rather than implied by the others. */
  assert(!verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [{ pid: 4242, cmd: 'bash ./check.sh' }] } }).ok, 'merged + clean + IN USE must refuse');
  assert(
    /PID 4242 \(bash \.\/check\.sh\)/.test(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [{ pid: 4242, cmd: 'bash ./check.sh' }] } }).why),
    'the refusal must NAME the pid and its command line, not just say "in use"'
  );
  assert(!verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: false, why: 'cannot read /proc' } }).ok, 'an INCONCLUSIVE scan must refuse — unknown is not idle');
  assert(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [] } }).ok, 'merged + clean + proven idle must pass');
  assert(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false }).why === 'PR merged + tree clean', 'a caller that does not scan keeps the old verdict text, so older callers are unchanged');
  /* The scanner must not count ITSELF. This process's cwd is inside the repo, so scanning the repo
     root would self-match if `self` were not excluded — the §4 defect this function exists to avoid. */
  {
    const here = usersOfPath(process.cwd());
    assert(here.ok, 'scanning a real path must succeed on this platform');
    assert(!here.users.some((u) => u.pid === process.pid), 'the scanner must never report itself');
    /* REGRESSION (residue `2026-09-08-wt-done-idle-check-counts-its-caller`). Excluding `self` alone
       left the scanner's CALLER — and, measured, any SIBLING in the same pipeline — reported as users
       whenever the tool was run from inside the tree, so asking the question refused the answer. The
       scan runs with cwd = the directory being scanned, which is exactly that case: every process this
       may now legitimately find is an outside tenant, and the INVOCATION must contribute none. */
    const ppid = (() => {
      try {
        const raw = readFileSync(`/proc/${process.pid}/stat`, 'utf8');
        return Number(raw.slice(raw.lastIndexOf(')') + 2).split(' ')[1]);
      } catch {
        return null;
      }
    })();
    if (ppid) assert(!here.users.some((u) => u.pid === ppid), 'the scanner must never report its own CALLER');
  }
  {
    const bad = usersOfPath('/does/not/matter', { procRoot: '/no/such/proc' });
    assert(bad.ok === false, 'an unreadable /proc must report FAILURE, never an empty user list');
  }
  const wts = parseWorktrees('worktree /a\nHEAD abc\nbranch refs/heads/x\n\nworktree /b\nHEAD def\ndetached\n');
  assert(wts.length === 2 && wts[0].branch === 'x' && wts[1].branch === null, 'porcelain parse');
  assert(isMainWt(wts[0], wts) && !isMainWt(wts[1], wts), 'the first listed tree is the primary on any branch, and a detached linked tree is not');
  assert(
    !isMainWt({ path: REPO_ROOT, branch: null }, [
      { path: '/elsewhere', branch: null },
      { path: REPO_ROOT, branch: null }
    ]),
    'the tree this tool runs from is not the primary unless git lists it first'
  );
  assert(treeState('/no/such/tree-wd1').state === 'absent', 'a registered tree with no directory is ABSENT, never a clean count');
  assert(/absent/.test(treeStateWhy({ state: 'absent' })), 'and the refusal names the absent directory');
  /* ── the UNLANDED leg (row 2026-09-22-wt-done-merged-is-not-landed) ───────────────────────────
     MERGED + clean + idle was the whole verdict, and it is satisfied by a branch whose PR merged
     and which then kept committing. Asserted directly, including the back-compat case: a caller
     that does not scan must get byte-identical text to before, or every older call site changes
     meaning silently. */
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [] }, unlanded: { ok: true, count: 2 } }).ok,
    'merged + clean + idle but 2 commits after the merge must REFUSE'
  );
  assert(
    /2 commit\(s\) dated after the PR merged/.test(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 2 } }).why),
    'the refusal NAMES how many commits did not land'
  );
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: false, why: 'no merge timestamp from gh' } }).ok,
    'an INCONCLUSIVE landed-scan must refuse — unknown is not landed'
  );
  assert(
    verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [] }, unlanded: { ok: true, count: 0 } }).ok,
    'merged + clean + idle + nothing after the merge must pass'
  );
  assert(
    verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 } }).why === 'PR merged + tree clean + no commit dated after the merge',
    'a scanning caller says so in the verdict text'
  );
  assert(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false }).why === 'PR merged + tree clean', 'a caller that does NOT scan for unlanded commits keeps the old text byte-for-byte');
  assert(!verdict({ prState: 'MERGED', dirtyCount: 1, isMain: false, unlanded: { ok: true, count: 0 } }).ok, 'dirty still outranks a clean landed-scan');
  /* ── A PATH THE BRANCH ADDED THAT THE BASE NEVER CARRIED (row
     2026-11-04-wt-done-removes-a-tree-over-a-commit-stamped-before-the-merge) ────────────────────
     The measured case: commit `333a89363` stamped 2026-11-04T08:41:20Z against a merge at
     08:43:43Z, so the date count read 0 where `origin/main..HEAD` read 2, and the tree went. */
  const ABSENT_ONE = {
    ok: false,
    checked: 3,
    paths: ['handoffs/x.md'],
    why: '1 path(s) this branch added are absent from refs/remotes/origin/main and its history holds no commit for them — this tree is their only copy: handoffs/x.md'
  };
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 }, addedAbsent: ABSENT_ONE }).ok,
    'THE DEFECT: a date count of 0 must not pass a tree holding the only copy of an added path'
  );
  assert(
    /handoffs\/x\.md/.test(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 }, addedAbsent: ABSENT_ONE }).why),
    'the refusal NAMES the path, so the reader can go and look at it'
  );
  assert(
    /--landed/.test(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 }, addedAbsent: ABSENT_ONE }).why),
    'the refusal names the hatch that answers it with content'
  );
  assert(
    verdict({
      prState: 'MERGED',
      dirtyCount: 0,
      isMain: false,
      unlanded: { ok: true, count: 0 },
      addedAbsent: ABSENT_ONE,
      landedElsewhere: { ok: true, why: 'every identifier is on origin/main' }
    }).ok,
    '--landed OUTRANKS it: the identifier proof answers absence with content'
  );
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 }, addedAbsent: { ok: false, why: 'cannot reach the base' } }).ok,
    'an INCONCLUSIVE added-path scan must refuse — unknown is not landed'
  );
  assert(
    verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 }, addedAbsent: { ok: true, checked: 2, paths: [] } }).why ===
      'PR merged + tree clean + no commit dated after the merge + 2 added path(s) present in the base',
    'a scanning caller says how many added paths it examined'
  );
  assert(
    verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 }, addedAbsent: { ok: true, checked: 0, paths: [] } }).why ===
      'PR merged + tree clean + no commit dated after the merge + 0 added path(s) present in the base',
    'A BRANCH THAT ADDED NOTHING IS STILL A MEASUREMENT, never silence'
  );
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 1, isMain: false, unlanded: { ok: true, count: 0 }, addedAbsent: { ok: true, checked: 2, paths: [] } }).ok,
    'dirty still outranks a clean added-path scan'
  );
  /* The caller's `landless` for a branch contained in a freshly fetched origin/main. */
  const EMPTY_LANDLESS = { ok: true, kind: 'empty', commitsAhead: 0, remoteRef: true };
  /* ── CONTAINMENT, the rung above both landed proofs (row
     2026-10-21-the-landed-hatch-of-wt-done-cannot-be-met-by-an-emptied-branch) ───────────────────
     The numbers are the ones measured on `claude/lexkw-osp`: 7 commits dated after the merge, 0
     identifiers added, 0 commits ahead of origin/main. */
  assert(
    verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 7 }, landless: EMPTY_LANDLESS }).ok,
    "an emptied branch passes although 7 commits are dated after the merge — those commits are main's"
  );
  assert(
    /PR merged and nothing to land — 0 commits ahead of origin\/main/.test(
      verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 7 }, landless: EMPTY_LANDLESS }).why
    ),
    'the success names the measurement it acted on, and which PR state it read'
  );
  assert(
    verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: false, why: 'no merge timestamp from gh' }, landless: EMPTY_LANDLESS }).ok,
    'containment outranks an INCONCLUSIVE date scan — the branch holds no commit for the scan to judge'
  );
  assert(!verdict({ prState: 'MERGED', dirtyCount: 1, isMain: false, unlanded: { ok: true, count: 7 }, landless: EMPTY_LANDLESS }).ok, 'containment never overrides a dirty tree');
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [{ pid: 7, cmd: 'npm run check' }] }, landless: EMPTY_LANDLESS }).ok,
    'containment never overrides a tree in use'
  );
  assert(!verdict({ prState: 'OPEN', dirtyCount: 0, isMain: false, landless: EMPTY_LANDLESS }).ok, 'an OPEN PR keeps its tree even when the branch is empty — its fixes may still be made here');
  assert(verdict({ prState: 'CLOSED', dirtyCount: 0, isMain: false, landless: EMPTY_LANDLESS }).ok, 'a CLOSED PR over an empty branch loses nothing either');
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 7 }, landless: { ok: false, why: '3 commit(s) ahead of origin/main', commitsAhead: 3 } }).ok,
    'a branch with commits of its own still refuses — the rung fires on a MEASURED emptiness, never on its absence'
  );
  assert(
    verdict({ prState: null, dirtyCount: 0, isMain: false, landless: { ok: true, kind: 'empty', commitsAhead: 0, remoteRef: false } }).why ===
      'no PR and nothing to land — 0 commits ahead of origin/main, tree clean, no branch on origin',
    'the PR-less wording is unchanged byte-for-byte'
  );
  /* ── the RETRY-RENAME relation (row 2026-09-23-wt-done-cannot-be-told-the-pr-landed) ──────────
     `--pr` is proof, not an override, and this relation is the part that makes it so. The measured
     case is asserted by name, and the floor is asserted against the shared `claude/` stem that every
     branch here carries. */
  assert(namesRelated('claude/p3-w2-gap-counters-hrn-v2', 'claude/p3-w2-gap-counters-hrn'), 'a -v2 retry IS related to the name its PR merged under');
  assert(namesRelated('claude/p3-w2-gap-counters-hrn', 'claude/p3-w2-gap-counters-hrn'), 'an identical name is related to itself');
  assert(
    !namesRelated('claude/render-sweep-mg', 'claude/absence-survey-mg'),
    'two unrelated branches are NOT related'
  ); /* test names deliberately avoid the substring `/`+`wt-`: the tool-hygiene gate reads a
        quoted string containing it as a hardcoded checkout root, and a fake branch name in a
        selftest is indistinguishable from one. Caught by that gate, not by review. */
  assert(!namesRelated('claude/', 'claude/anything'), 'the shared claude/ stem alone is below the floor');
  assert(!namesRelated('claude/x', 'claude/xy'), 'a short prefix below the floor is NOT related');
  assert(!namesRelated('claude/some-branch-name', null), 'an unreadable PR head is NOT related');
  assert(!namesRelated(null, 'claude/some-branch-name'), 'a detached worktree is NOT related');
  /* ── THE DECLARED CONSUMER (row 2026-10-21-the-idle-check-cannot-see-a-periodic-consumer) ───────
     The idle scan is a measurement of this second, and the trees three timers own sit in the removable
     shape for all but a few minutes a day: measured 2026-10-21 against main's own copy, `--list`
     printed REMOVABLE for all three, and a detached probe worktree of the same shape was removed at
     exit 0. The claim is read from the unit text, so the legs assert the two halves separately — the
     verdict's precedence, and the matcher that has to expand `%h` to see a path at all. */
  const CLAIMED = { ok: true, units: ['tepna-example.timer'], scanned: ['/dev/null'] };
  assert(!verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [] }, declared: CLAIMED }).ok, 'merged + clean + proven idle, but a unit names the tree ⇒ refuse');
  assert(
    /DECLARED by tepna-example\.timer/.test(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, declared: CLAIMED }).why),
    'the refusal NAMES the unit — "declared" alone sends the next session hunting, the cmdline lesson one level up'
  );
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, landless: EMPTY, declared: CLAIMED }).ok, 'the claim outranks the EMPTY clause — the exact shape a timer tree holds between its runs');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, landless: CONTAINED, pushed: CONTAINED, declared: CLAIMED }).ok, '…and outranks --pushed');
  assert(!verdict({ prState: null, dirtyCount: 0, isMain: false, landedElsewhere: { ok: true, why: 'every identifier is on origin/main' }, declared: CLAIMED }).ok, '…and outranks --landed');
  assert(
    !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, declared: { ok: false, why: 'one unit source could not be read' } }).ok,
    '∅ an INDETERMINATE unit scan refuses — unknown is not unclaimed'
  );
  assert(
    /cannot prove no unit claims this tree/.test(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, declared: { ok: false, why: 'x' } }).why),
    '…and says which question it could not answer'
  );
  assert(
    verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, inUse: { ok: true, users: [] }, declared: { ok: true, units: [] } }).ok,
    'CONTROL · a scan that finds no unit takes nothing away from the old answer'
  );
  assert(verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false }).why === 'PR merged + tree clean', 'CONTROL · a caller that does not scan for units keeps the old verdict text byte-for-byte');
  /* THE MATCHER. The specifier is the whole defect in the obvious implementation: every one of these
     units writes `%h`, so a literal-path search over the text matches nothing and reports every timer
     tree as unclaimed. */
  const UNIT_TEXT = 'WorkingDirectory=%h/timers/one\nExecStartPre=/usr/bin/git fetch -q origin main\n';
  assert(unitDeclaresPath(UNIT_TEXT, '/h/timers/one', { home: '/h' }), 'the %h specifier expands — a literal search over this text finds nothing');
  assert(unitDeclaresPath('WorkingDirectory=/h/timers/one\n', '/h/timers/one', { home: '/other' }), 'a unit that writes the path literally declares it too');
  assert(unitDeclaresPath('ExecStart=/bin/x --out %h/timers/one/out.json\n', '/h/timers/one', { home: '/h' }), 'a path INSIDE the tree is a claim on the tree');
  assert(unitDeclaresPath(UNIT_TEXT, '/h/timers/one/', { home: '/h' }), 'a trailing slash on the tree path reads the same');
  assert(!unitDeclaresPath(UNIT_TEXT, '/h/timers/on', { home: '/h' }), 'CONTROL · a tree whose name is a PREFIX of the declared one is NOT declared');
  assert(!unitDeclaresPath('WorkingDirectory=%h/timers/one-extra\n', '/h/timers/one', { home: '/h' }), 'CONTROL · a SIBLING whose name extends this one does NOT declare it');
  assert(!unitDeclaresPath(UNIT_TEXT, '/h/other', { home: '/h' }), 'CONTROL · a tree no line names is not declared');
  assert(!unitDeclaresPath('WorkingDirectory=/\n', '/', { home: '/h' }), 'the filesystem root is never a declared tree');
  /* THE READER, over the 23 unit sources this repository carries — a real walk over real files, so the
     clean answer below is about a population and not about an empty directory. */
  {
    const dir = path.join(REPO_ROOT, 'capture-host', 'systemd');
    const src = readUnitSources({ unitDirs: [dir] });
    assert(src.ok && src.sources.length >= 10, "ANTI-VACUITY · the walk reads the repository's own unit files");
    const claimed = declaredConsumers('/opt/tepna/capture-host', { unitDirs: [dir] });
    assert(claimed.ok && claimed.units.length >= 1, 'a path a committed unit names reads as DECLARED');
    const sibling = declaredConsumers('/opt/tepna/capture-host-x', { unitDirs: [dir] });
    assert(sibling.ok && sibling.units.length === 0, 'CONTROL · the sibling of that path reads as unclaimed over the SAME sources');
    const absent = declaredConsumers('/opt/tepna/capture-host', { unitDirs: [path.join(dir, 'no-such-unit-dir')] });
    assert(absent.ok && absent.units.length === 0, 'an ABSENT unit directory names nothing — a machine with no user units scans clean');
    const broken = declaredConsumers('/opt/tepna/capture-host', { unitDirs: [fileURLToPath(import.meta.url)] });
    assert(broken.ok === false, '∅ a unit directory that exists and cannot be read is never an empty unit list');
    assert(/could not be read/.test(broken.why), '…and the refusal says what it failed to read');
  }
  /* ── THE PROOF READS A SOURCE DIFF (row 2026-10-29-the-landed-hatch-reads-a-rebundled-diff-into-a-
     one-megabyte-buffer) ──────────────────────────────────────────────────────────────────────────
     The verdicts are injected, so these legs need no builder, no child process and no repository. */
  {
    const listing = 'oxydex-dsp.js\nOxyDex.html\nprovenance/OxyDex.json\ntests/dex-tests.js\n';
    const verdicts = parseClassify('source\toxydex-dsp.js\ngenerated\tOxyDex.html\ngenerated\tprovenance/OxyDex.json\nsource\ttests/dex-tests.js\n');
    const split = splitDiffPaths(listing, verdicts);
    assert(split.source.join(' ') === 'oxydex-dsp.js tests/dex-tests.js', 'the source paths are the ones no builder owns');
    assert(split.generated.length === 2 && split.unknown.length === 0, 'the bundle and the ledger fragment are generated');
    assert(splitDiffPaths(listing, null) === null, 'no verdicts at all REFUSES — it never reads as all-source');
    assert(splitDiffPaths('OxyDex.html\n', verdicts).source.length === 0, 'a re-bundle-only branch leaves no source path to read');
    assert(splitDiffPaths('somebody-elses.js\n', verdicts).unknown.length === 1, 'a path nobody classified is counted, not assumed');
    assert(parseClassify('source') === null, 'a line with no tab is not a classification');
    assert(parseClassify('maybe\tfoo.js') === null, 'a verdict outside the two is not a classification');
    assert(parseClassify('').size === 0, 'an empty listing classifies nothing and says so');
  }

  {
    /* ONE fetch for many trees, run in REPO_ROOT, and a failure cached rather than retried per tree. */
    const calls = [];
    const okRunner = (cmd, args) => calls.push(args);
    const c1 = { result: null };
    fetchMainOnce(okRunner, c1);
    fetchMainOnce(okRunner, c1);
    fetchMainOnce(okRunner, c1);
    assert(calls.length === 1, `three measured trees cost one fetch (got ${calls.length})`);
    assert(calls[0][0] === '-C' && calls[0][1] === REPO_ROOT, 'the fetch runs in the caller checkout, never inside a measured tree');
    let failCalls = 0;
    const badRunner = () => {
      failCalls++;
      throw new Error('unreachable');
    };
    const c2 = { result: null };
    let threw = 0;
    for (let i = 0; i < 3; i++) {
      try {
        fetchMainOnce(badRunner, c2);
      } catch {
        threw++;
      }
    }
    assert(failCalls === 1 && threw === 3, `a failed fetch is tried once and every caller still sees it fail (${failCalls} tries, ${threw} throws)`);
    const src = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    const perTree = src.split('\n').filter((l) => l.includes("'-C', wt" + "Path, 'fetch'")).length;
    assert(perTree === 0, `no git fetch runs with -C <tree> (${perTree} site(s))`);
  }
  {
    /* ── AN OLD `../wt-x` STILL NAMES ITS TREE (Kestrel #11220) ── */
    const [U, D, F] = ['/home/u/', '/srv/data/wt/', '/srv/fast/wt/']; // built at run time: the checkout-root gate reads literals
    const R = (p) => path.posix.resolve(U + 'Tepna', p);
    const W = [{ path: U + 'Tepna' }, { path: D + 'wt-a-crn' }, { path: U + 'wt-b-crn' }, { path: F + 'wt-c-crn' }, { path: D + 'wt-c-crn' }];
    const a = resolveTarget('../' + 'wt-a-crn', W, R);
    assert(a.w && a.w.path === D + 'wt-a-crn' && a.moved === true, 'a ../wt-x whose tree moved to a wt-new root resolves to it, and says so');
    const b = resolveTarget('../' + 'wt-b-crn', W, R);
    assert(b.w && b.w.path === U + 'wt-b-crn' && b.moved === false, 'a registered ../wt-x still resolves exactly, with no move');
    assert(resolveTarget('/srv/data/wt/wt-a-crn/', W, R).w?.path === D + 'wt-a-crn', 'an absolute path resolves as before');
    const c = resolveTarget('../' + 'wt-c-crn', W, R);
    assert(!c.w && /2 registered trees/.test(c.why || ''), 'two trees with one basename REFUSE and name both');
    assert(!resolveTarget('../' + 'wt-zz-crn', W, R).w, 'a basename no tree carries refuses');
    assert(!resolveTarget('../other/' + 'Tepna', W, R).w, 'a non-wt basename never matches by name');
  }
  {
    /* ── AN IGNORED FILE IS COUNTED (board #19269 F1). On main the plant tree read "clean". ── */
    const CLEAN = { prState: null, dirtyCount: 0, isMain: false, landless: { ok: true, empty: true, ahead: 0, remote: null } };
    const refused = verdict({ ...CLEAN, ignored: { ok: true, kept: ['scraps/result.txt', 'ppg-nights/'] } });
    assert(!refused.ok && /2 ignored path\(s\)/.test(refused.why) && /scraps\/result\.txt/.test(refused.why), 'a tree that holds ignored files refuses and names them');
    assert(!verdict({ ...CLEAN, ignored: { ok: false, why: 'status failed' } }).ok, 'an ignored-file scan that FAILED refuses');
    assert(
      verdict({ ...CLEAN, ignored: { ok: true, kept: [] } }).ok === verdict(CLEAN).ok && verdict({ ...CLEAN, ignored: { ok: true, kept: [] } }).why === verdict(CLEAN).why,
      'CONTROL: a scan that kept nothing changes no verdict'
    );
    assert(!verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, ignored: { ok: true, kept: ['uploads/night.csv'] } }).ok, 'a MERGED tree with an ignored file refuses also');
    assert(
      ignoredKept([
        'node_modules',
        'capture-host/.venv',
        'capture-host/__pycache__/',
        '.cache/',
        'capture-host/.coverage',
        'capture-host/.coverage.rig.pid1.X',
        `capture-host/.check-${'verdict'}.json`,
        'a/b.pyc'
      ]).length === 0,
      'the measured caches, links and gate outputs are exempt'
    );
    assert(
      ignoredKept(['scraps/', 'uploads/night.csv', '.mutate-journal/', 'capture-host/.coverage-notes/x.txt', `capture-host/my-${'verdict'}.json`]).length === 5,
      'measurement folders, a mutation journal and near-miss names are NOT exempt'
    );
    assert(ignoredKept(['data-link'], (e) => e === 'data-link').length === 0, 'a link is exempt under any name');
    assert(parseIgnored('!! scraps/\0R  new.txt\0!! old.txt\0?? x\0!! a b.csv\0').join('|') === 'scraps/|a b.csv', 'the old name of a rename record is not read as an ignored entry');

    const repo = mkdtempSync(path.join(os.tmpdir(), 'wt-done-ignored-'));
    try {
      const g = (...a) => run('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a]);
      g('init', '-q', '-b', 'main');
      writeFileSync(path.join(repo, '.gitignore'), 'scraps/\nppg-nights/\nnode_modules\n.cache/\n');
      writeFileSync(path.join(repo, 'tool.mjs'), 'export const old_name_one = 1;\nexport const old_name_two = 2;\nexport const OLD_NAME_THREE = 3;\n');
      g('add', '--', '.gitignore', 'tool.mjs');
      g('commit', '-q', '-m', 'base');
      const fork = g('rev-parse', 'HEAD').trim();
      assert(dirtyCountFor(repo) === 0 && ignoredFor(repo).kept.length === 0, 'CONTROL: a fresh tree holds no ignored file');
      mkdirSync(path.join(repo, 'scraps'));
      mkdirSync(path.join(repo, 'ppg-nights'));
      mkdirSync(path.join(repo, '.cache'));
      writeFileSync(path.join(repo, 'scraps/result.txt'), 'x\n');
      writeFileSync(path.join(repo, 'ppg-nights/synthetic.csv'), 'x\n');
      writeFileSync(path.join(repo, '.cache/c'), 'x\n');
      symlinkSync(os.tmpdir(), path.join(repo, 'node_modules'));
      const ig = ignoredFor(repo);
      assert(dirtyCountFor(repo) === 0, 'THE PLANT: git status counts 0 paths in a tree with two ignored result files');
      assert(ig.ok && ig.kept.slice().sort().join('|') === 'ppg-nights/|scraps/', `and the ignored scan names the two folders (${ig.kept.join(' ')})`);
      assert(ignoredFor(path.join(repo, 'absent-dir')).ok === false, 'a tree that cannot be read is a failed scan, not an empty one');

      /* ── ONLY A NEW NAME IS EVIDENCE (board #19269 F2). One commit that changes logic with old names only. ── */
      writeFileSync(path.join(repo, 'tool.mjs'), 'export const old_name_one = 1;\nexport const old_name_two = old_name_one > 0 && OLD_NAME_THREE > 1 ? 2 : 3;\nexport const OLD_NAME_THREE = 3;\n');
      g('add', '--', 'tool.mjs');
      g('commit', '-q', '-m', 'logic');
      const ids = addedIdentifiers(g('diff', '-U0', `${fork}...HEAD`));
      const onBase = (id) => treeHolds(repo, fork, id); // the base did not move: the change did NOT land
      assert(ids.length === 3 && landedByIdentifiers(ids, onBase).ok === true, 'THE PLANT: the older count reads 3 of 3 names present for a change that did not land');
      const strict = landedByIdentifiers(ids, onBase, { wasAtFork: (id) => treeHolds(repo, fork, id) });
      assert(
        strict.ok === false && /only 0 identifier\(s\) new to this branch/.test(strict.why) && /3 more were in the tree at the fork point/.test(strict.why),
        `with the fork point read, the same change refuses (${strict.why})`
      );
      const mixed = landedByIdentifiers([...ids, 'new_name_a', 'new_name_b', 'new_name_c'], () => true, { wasAtFork: (id) => treeHolds(repo, fork, id) });
      assert(mixed.ok === true && mixed.checked === 3, 'CONTROL: three names that the branch made, all on the base, pass, and only they are counted');
      const two = landedByIdentifiers([...ids, 'new_name_a', 'new_name_b'], () => true, { wasAtFork: (id) => treeHolds(repo, fork, id) });
      assert(two.ok === false && two.checked === 2, 'the floor of 3 applies to the new names, not to all names');
      let threwSearch = false;
      try {
        treeHolds(repo, 'no-such-rev', 'old_name_one');
      } catch {
        threwSearch = true;
      }
      assert(threwSearch, 'a search that cannot run throws and never reads as an absent name');
      assert(
        landedByIdentifiers(['a_one', 'b_two', 'c_three'], () => true, {
          wasAtFork: () => {
            throw new Error('boom');
          }
        }).ok === false,
        'a fork-point search that throws refuses'
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
    assert(
      verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 } }).why.includes('no commit dated after the merge') &&
        !verdict({ prState: 'MERGED', dirtyCount: 0, isMain: false, unlanded: { ok: true, count: 0 } }).why.includes('every commit landed'),
      'the date count is reported as a date count, never as "every commit landed"'
    );
  }
  console.log(`selftest: ${ran}/${ran} ok`);
  process.exit(0);
}
const isDirect = isCliEntry(import.meta.url);
if (isDirect && !process.argv.includes('--selftest')) process.exit(main(process.argv.slice(2)));
