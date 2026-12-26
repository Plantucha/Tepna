#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * release-due — cut the release AUTOMATICALLY when it is due, and NAME the distance when it is not.
 *
 * THE RULE (owner, 2026-09-23, verbatim: "It should be automatic, Make it bite" · "Probably 1 week or
 * 100 commits. Whatever comes first"): a release is DUE when EITHER
 *
 *     days since the last release tag  >= RELEASE_MAX_DAYS    (7)
 *     commits on origin/main since it  >= RELEASE_MAX_COMMITS (100)
 *
 * and when it is due this tool launches `node tools/release.mjs --full` — the one-command unattended
 * chain (stamp → build → docs → gate → PR → merge → tag → GitHub Release → cleanup, detached in
 * tools/release-land.mjs). It replaces the previous cadence ("≥25 pending changesets or weekly"),
 * which was a rule someone had to remember: measured at the moment this was written, the last release
 * (v2.13.0, 2026-09-21) was 172 commits and 140 changesets behind origin/main and nothing had fired.
 * A cadence that depends on a session noticing is the "passive mechanism waiting on an event that
 * never arrives" shape queue-doctor exists for, one layer up.
 *
 * WHY A TIMER AND NOT A REMINDER. Same reason as queue-doctor: the failure happens when nobody is
 * running anything. `tools/systemd/tepna-release-due.{service,timer}` runs this hourly from a
 * checkout the timer owns and fast-forwards itself; the tool's own decision is a PURE function
 * (`decide`) so the thresholds are pinned by a selftest without git, a clock or a network.
 *
 * WHAT IT DOES NOT DO. It never bypasses the wall: `release.mjs` still runs the suite, the manifest
 * gate and `verify-fixtures --check` before stamping, and refuses (exit 3) on a red tree — that
 * refusal lands in release-land's state file, which `--status` shows. It never launches a second
 * chain while one is recorded as unfinished (`hold`), and it never guesses an unreadable input: no
 * tag, no fetch, no count, or a tag dated after the clock ⇒ `refuse`, exit 2 — a timer that cannot
 * read the distance must not report "not due", and must not start a release from an old count.
 *
 *   node tools/release-due.mjs               # decide, and LAUNCH the release chain (detached) when due
 *   node tools/release-due.mjs --foreground  # decide, and RUN the chain attached — the timer's mode
 *   node tools/release-due.mjs --report      # decide only; exit 1 when due (nothing launched)
 *   node tools/release-due.mjs --json      # …plus ONE tepna.verdict/1 object on stdout
 *   node tools/release-due.mjs --selftest
 *   node tools/release-due.mjs --verdict-sample   # ONE verdict from a planted snapshot, no git (the adoption gate reads this)
 *
 * Exit codes: 0 not due / launched / chain finished green · 1 due but not launched (`--report`, or
 * `hold`), or the attached chain failed · 2 refused.
 *
 * ⚠️ UNDER systemd THE CHAIN MUST RUN ATTACHED. The first timer tick (2026-09-23 13:02:56) decided
 * RELEASE, spawned `release.mjs --full` detached, printed a PASS verdict with `launched: true`, and
 * the oneshot unit FINISHED at 13:02:57 — `KillMode=control-group` then killed the detached child
 * with the unit's cgroup. Its log was empty, no state file was written, and the verdict had read
 * green about a chain that ran for under a second. So `--foreground` runs `release-land.mjs
 * --foreground` in this process (45–90 min; the unit is oneshot with no start timeout) and the verdict
 * is the CHAIN's exit status, never the spawn's: "launched" is not "ran", and this tool no longer
 * says PASS for a launch alone. A detached launch is UNKNOWN: nobody has seen the chain end.
 *
 * THE JUDGE READING (WRITE-ROOT-ADOPTION §6). The tool counts the commits since the last tag in the
 * tree it resolves, and it starts the release chain of that tree. A run launched from another worktree
 * would cut a release from a checkout that the operator did not stand in. Every mode that reads git now
 * refuses that run with exit 2. The timer sets its working directory to its own checkout, so it passes.
 * `--verdict-sample` and `--selftest` read no repository, so they keep their reach.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isCliEntry } from './argv-guard.mjs';
import { judgeRootOrDie } from './write-root.mjs';

let ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

export const RELEASE_MAX_DAYS = 7;
export const RELEASE_MAX_COMMITS = 100;
const DAY_MS = 86400000;
/* Two machines can differ by some seconds, so a tag a little after the clock is legal. Past this
   limit one of the two clocks is wrong, and the distance has no meaning. */
export const MAX_TAG_AHEAD_MS = 3600000;

/* The PURE decision. `snap` = { fetched, now, lastReleaseAt, commitsSince, running }:
 *   fetched              false ⇒ the commit count comes from an old origin/main, so it is unreadable
 *   now / lastReleaseAt  ISO strings or epoch ms; lastReleaseAt null ⇒ unreadable
 *   commitsSince         integer, null ⇒ unreadable
 *   running              true when release-land records an UNFINISHED run (in progress or crashed)
 * Returns { action, due, why, distance } with action ∈ release · wait · hold · refuse.
 * `due` is decided BEFORE `running` is consulted, so a held release still reads as due. */
export function decide(snap) {
  const s = snap || {};
  const nowMs = toMs(s.now);
  const lastMs = toMs(s.lastReleaseAt);
  const commits = Number.isInteger(s.commitsSince) && s.commitsSince >= 0 ? s.commitsSince : null;
  if (s.fetched === false) {
    return { action: 'refuse', due: null, why: 'distance unreadable: the fetch of origin/main failed, so the commit count is from an old ref', distance: null };
  }
  if (nowMs === null || lastMs === null || commits === null) {
    return { action: 'refuse', due: null, why: 'distance unreadable: ' + describeMissing(nowMs, lastMs, commits), distance: null };
  }
  if (lastMs - nowMs > MAX_TAG_AHEAD_MS) {
    const ahead = round2((lastMs - nowMs) / 3600000);
    return { action: 'refuse', due: null, why: `distance unreadable: the last release tag is ${ahead} h after the clock of this machine — one of the two clocks is wrong`, distance: null };
  }
  const days = (nowMs - lastMs) / DAY_MS;
  const byDays = days >= RELEASE_MAX_DAYS;
  const byCommits = commits >= RELEASE_MAX_COMMITS;
  const distance = {
    days: round2(days),
    commits,
    daysLeft: round2(Math.max(0, RELEASE_MAX_DAYS - days)),
    commitsLeft: Math.max(0, RELEASE_MAX_COMMITS - commits)
  };
  if (!byDays && !byCommits) {
    return { action: 'wait', due: false, why: `not due: ${distance.days} d of ${RELEASE_MAX_DAYS}, ${commits} of ${RELEASE_MAX_COMMITS} commits`, distance };
  }
  const trigger = byDays && byCommits ? 'days and commits' : byDays ? 'days' : 'commits';
  if (s.running) {
    return { action: 'hold', due: true, why: `due by ${trigger}, but a release-land run is recorded unfinished — not launching a second chain`, distance };
  }
  return { action: 'release', due: true, why: `due by ${trigger}: ${distance.days} d, ${commits} commits since the last release`, distance };
}

function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}
function round2(x) {
  return Math.round(x * 100) / 100;
}
function describeMissing(nowMs, lastMs, commits) {
  const m = [];
  if (nowMs === null) m.push('now');
  if (lastMs === null) m.push('last release tag date');
  if (commits === null) m.push('commit count');
  return m.join(', ');
}

/* ── the inputs, read from git; every failure is null, never a default ─────────────────────────── */
function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}
export function snapshot() {
  const fetched = git(['fetch', '-q', 'origin', 'main', '--tags']) !== null;
  const tags = git(['for-each-ref', '--sort=-creatordate', '--format=%(refname:short) %(creatordate:iso-strict)', 'refs/tags/v*']);
  const first = tags ? tags.split('\n').find((l) => /^v\d+\.\d+\.\d+ /.test(l)) : null;
  const tag = first ? first.split(' ')[0] : null;
  const lastReleaseAt = first ? first.split(' ').slice(1).join(' ') : null;
  const count = tag ? git(['rev-list', '--count', tag + '..origin/main']) : null;
  const commitsSince = count !== null && /^\d+\s*$/.test(count) ? +count : null;
  return { fetched, tag, lastReleaseAt, commitsSince, now: new Date().toISOString(), running: releaseLandUnfinished() };
}
/* release-land's state file, via its own --status. The whole exit map: 0 = the chain is done,
   1 = the recorded run FAILED, 2 = a usage error (the argv guard, board #5153), 3 = steps remain
   (in progress or crashed), 4 = no state file on this machine. A crashed run is the operator's to
   `--resume`, not this timer's to overwrite, so every code but 0 and 4 holds. */
export function landStateUnfinished(status, stdout) {
  /* Exit 4 says the read EXAMINED NOTHING, so nothing is unfinished. Exit 1 answered for an absent
     state file as well until `release-land.mjs` split the two. The printed line stays as the second
     rail for a copy that predates that split. */
  if (status === 4) return false;
  if (status === 1 && /no release-land run recorded/.test(stdout || '')) return false;
  return status !== 0;
}

function releaseLandUnfinished() {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'release-land.mjs'), '--status'], { cwd: ROOT, encoding: 'utf8' });
  return landStateUnfinished(r.status, r.stdout);
}

/* Attached: the chain runs in THIS process and its exit code is the outcome. Used by the timer unit,
   where a detached child does not outlive the oneshot (see the header). */
function runAttached() {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'release-land.mjs'), '--foreground'], { cwd: ROOT, stdio: 'inherit' });
  return { attached: true, exit: r.status === null ? 1 : r.status };
}

function launch() {
  const dir = join(tmpdir(), 'tepna-release-land');
  mkdirSync(dir, { recursive: true });
  const logFile = join(dir, 'due-launch-' + new Date().toISOString().replace(/[:.]/g, '-') + '.log');
  const fd = openSync(logFile, 'a');
  const child = spawn(process.execPath, [join(ROOT, 'tools', 'release.mjs'), '--full'], { cwd: ROOT, detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  return { pid: child.pid, log: logFile };
}

/* ONE tepna.verdict/1 per run. PASS = not due, or due and the ATTACHED chain ended with exit 0;
   FAIL = due and NOT launched (`--report`, or `hold`), or the attached chain failed — a report that
   reads green about an overdue release is the failure being abolished; UNKNOWN = the distance could
   not be read (result null, reason says what), or the chain was launched DETACHED, so this run did
   not see its end (result holds the distance, reason names the log and the status command).
   The criterion is stated on the days axis with the commits bound in its name; `result` carries the
   measured position on BOTH axes, so a reader can re-derive the verdict from the record alone. */
function verdictFor(d, snap, launched, report, commit) {
  const V = require(join(ROOT, 'verdict.js'));
  const ran = launched && launched.attached && launched.exit === 0;
  const unseen = launched && !launched.attached;
  const status = d.action === 'refuse' || unseen ? 'UNKNOWN' : d.action === 'wait' || ran ? 'PASS' : 'FAIL';
  const pass = status === 'PASS';
  const examined = status === 'UNKNOWN' ? 0 : 1;
  const why = unseen
    ? `the chain was launched detached and this run did not see its end — log ${launched.log}, status \`release-land.mjs --status\``
    : launched && launched.exit !== 0
      ? `release-land exited ${launched.exit} — see \`release-land.mjs --status\``
      : d.why;
  return V.make({
    gate: 'release-due',
    status,
    population: { checked: examined, eligible: 1, excluded: 1 - examined },
    criterion: {
      name: `release distance — due at ${RELEASE_MAX_DAYS} d since the last tag OR ${RELEASE_MAX_COMMITS} commits on main since it, whichever first; a due release is launched`,
      direction: 'lte',
      threshold: RELEASE_MAX_DAYS,
      unit: 'd'
    },
    result: d.distance
      ? {
          ...d.distance,
          tag: snap.tag,
          action: d.action,
          launched: !!launched,
          chainExit: launched && launched.attached ? launched.exit : null,
          mode: report ? 'report' : launched ? (launched.attached ? 'attached' : 'detached') : null
        }
      : null,
    reason: pass ? null : why,
    evidence: [snap.tag ? `tag ${snap.tag} @ ${snap.lastReleaseAt}` : 'no v* tag readable', `origin/main fetched: ${snap.fetched}`, 'tools/release-land.mjs --status'],
    producedBy: commit ? { tool: 'tools/release-due.mjs', commit } : { tool: 'tools/release-due.mjs', commit: null, commitReason: 'HEAD unreadable in this checkout' }
  });
}
function headSha() {
  const s = git(['rev-parse', 'HEAD']);
  return s && /^[0-9a-f]{7,40}\s*$/.test(s) ? s.trim() : null;
}

/* The exit map of the header, pure. A detached launch is 0: the launch is what the run was asked for,
   and the verdict says UNKNOWN about the chain. */
export function exitFor(d, launched) {
  if (d.action === 'refuse') return 2;
  if (d.action === 'wait') return 0;
  if (launched && launched.attached) return launched.exit === 0 ? 0 : 1;
  return launched ? 0 : 1;
}

function main(argv) {
  const REPORT = argv.includes('--report');
  const ATTACHED = argv.includes('--foreground');
  const JSON_OUT = argv.includes('--json');
  /* The verdict judges the checkout of the run, so a run from another checkout refuses here. */
  ROOT = judgeRootOrDie(import.meta.url);
  const snap = snapshot();
  const d = decide(snap);
  let launched = null;
  if (d.action === 'release' && !REPORT) launched = ATTACHED ? runAttached() : launch();
  const out = JSON_OUT ? console.error : console.log;
  out(`release-due: ${d.action.toUpperCase()} — ${d.why}` + (snap.tag ? ` (last: ${snap.tag} @ ${snap.lastReleaseAt})` : ''));
  if (launched && launched.attached) out(`  release-land finished with exit ${launched.exit} — status: node tools/release-land.mjs --status`);
  else if (launched) out(`  launched release.mjs --full, pid ${launched.pid}\n  log:    ${launched.log}\n  status: node tools/release-land.mjs --status`);
  if (JSON_OUT) console.log(JSON.stringify(verdictFor(d, snap, launched, REPORT, headSha())));
  return exitFor(d, launched);
}

/* ── selftest: the pure decision, pinned ─────────────────────────────────────────────────────── */
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) {
  let ran = 0;
  const ok = (c, m) => {
    ran++;
    if (!c) {
      console.error('SELFTEST FAIL:', m);
      process.exit(1);
    }
  };
  const T0 = '2026-09-21T18:24:14Z';
  const at = (days) => new Date(Date.parse(T0) + days * DAY_MS).toISOString();
  const D = (days, commits, running) => decide({ now: at(days), lastReleaseAt: T0, commitsSince: commits, running: !!running });
  ok(D(2, 40).action === 'wait', 'inside both bounds → wait');
  ok(D(2, 40).distance.daysLeft === 5 && D(2, 40).distance.commitsLeft === 60, 'wait names the distance left on BOTH axes');
  ok(D(7, 3).action === 'release' && /by days/.test(D(7, 3).why), 'exactly 7 days → due by days (>=, "1 week")');
  ok(D(6.99, 3).action === 'wait', '6.99 days is not a week');
  ok(D(0.5, 100).action === 'release' && /by commits/.test(D(0.5, 100).why), 'exactly 100 commits → due by commits (>=)');
  ok(D(0.5, 99).action === 'wait', '99 commits is not 100');
  ok(/days and commits/.test(D(9, 172).why), 'both exceeded → both named (the state this tool was written in)');
  ok(D(9, 172, true).action === 'hold' && D(9, 172, true).due === true, 'an unfinished release-land run HOLDS, and the release still reads as due');
  ok(D(2, 40, true).action === 'wait', 'running with nothing due is just wait');
  ok(decide({ now: at(1), lastReleaseAt: null, commitsSince: 5 }).action === 'refuse', 'no tag date → refuse, never "not due"');
  ok(decide({ now: at(1), lastReleaseAt: T0, commitsSince: null }).action === 'refuse', 'no commit count → refuse');
  ok(decide({ now: at(1), lastReleaseAt: T0, commitsSince: -1 }).action === 'refuse', 'a negative count is unreadable, not zero');
  ok(decide({ now: 'garbage', lastReleaseAt: T0, commitsSince: 5 }).action === 'refuse', 'an unparseable clock refuses');
  ok(decide(null).action === 'refuse', 'no snapshot at all refuses');
  ok(decide({ now: Date.parse(at(8)), lastReleaseAt: Date.parse(T0), commitsSince: 0 }).action === 'release', 'epoch-ms inputs are accepted');
  const F = (days, commits) => decide({ fetched: false, now: at(days), lastReleaseAt: T0, commitsSince: commits });
  ok(F(2, 3).action === 'refuse' && /fetch/.test(F(2, 3).why), 'a failed fetch inside both bounds → refuse naming the fetch, never "not due"');
  ok(F(8, 172).action === 'refuse' && /fetch/.test(F(8, 172).why), 'a failed fetch past both bounds → refuse, never a release from an old count');
  ok(decide({ fetched: true, now: at(8), lastReleaseAt: T0, commitsSince: 3 }).action === 'release', 'CONTROL · a good fetch past the bound still releases');
  ok(D(-3, 0).action === 'refuse' && /clock/.test(D(-3, 0).why) && D(-3, 0).distance === null, 'a tag 3 days after the clock → refuse naming the clock');
  ok(D(-3, 172).action === 'refuse', 'a tag after the clock refuses with 172 commits also');
  ok(D(-1 / 24, 0).action === 'wait', 'a tag exactly one hour after the clock stays legal');
  ok(D(-1 / 24 - 1 / 86400, 0).action === 'refuse', 'a tag one hour and one second after the clock refuses');
  /* The land-state read is PURE above its spawn, so the exit map is testable against a literal
     list — row `2026-11-10-release-land-status-answers-one-for-a-failed-run-and-for-no-run`. */
  ok(landStateUnfinished(0, 'the chain is done') === false, 'exit 0: the chain is done, so nothing is unfinished');
  ok(landStateUnfinished(4, 'no release-land run recorded on this machine') === false, 'exit 4: this read examined nothing, so nothing is unfinished');
  ok(landStateUnfinished(1, 'FAILED at step stamp') === true, 'exit 1: the recorded run FAILED, and a failed run HOLDS');
  ok(landStateUnfinished(3, 'remaining: tag, github-release') === true, 'exit 3: steps remain, so the run is unfinished');
  ok(landStateUnfinished(2, 'unknown flag') === true, 'exit 2: a usage error is no licence to start a second chain');
  ok(landStateUnfinished(1, 'no release-land run recorded on this machine') === false, 'CONTROL · the printed line still reads absent under the old exit 1');
  // the verdict shape validates under the contract, in every action
  const V = require(join(ROOT, 'verdict.js'));
  for (const [snap, launched] of [
    [{ now: at(2), lastReleaseAt: T0, commitsSince: 40, tag: 'v2.13.0', fetched: true }, null],
    [
      { now: at(9), lastReleaseAt: T0, commitsSince: 172, tag: 'v2.13.0', fetched: true },
      { pid: 1, log: 'x' }
    ],
    [{ now: at(9), lastReleaseAt: T0, commitsSince: 172, tag: 'v2.13.0', fetched: true, running: true }, null],
    [{ now: at(1), lastReleaseAt: null, commitsSince: null, tag: null, fetched: false }, null]
  ]) {
    const v = verdictFor(decide(snap), snap, launched, false, 'abcdef1');
    const chk = V.validate(v);
    ok(chk.ok, 'verdict validates for ' + decide(snap).action + ': ' + (chk.errors || []).join('; '));
  }
  ok(
    verdictFor(decide({ now: at(9), lastReleaseAt: T0, commitsSince: 172 }), { tag: 'v', fetched: true }, null, true, 'abcdef1').status === 'FAIL',
    'due and NOT launched is FAIL — a report that reads green about an overdue release is the failure being abolished'
  );
  ok(verdictFor(decide({ now: at(2), lastReleaseAt: T0, commitsSince: 1 }), { tag: 'v', fetched: true }, null, false, 'abcdef1').status === 'PASS', 'not due is PASS');
  const DUE = decide({ now: at(9), lastReleaseAt: T0, commitsSince: 172 });
  const att = (exit) => verdictFor(DUE, { tag: 'v', fetched: true }, { attached: true, exit }, false, 'abcdef1');
  ok(att(0).status === 'PASS' && att(0).result.chainExit === 0 && att(0).result.mode === 'attached', 'attached chain exit 0 is PASS, and the record says so');
  ok(att(3).status === 'FAIL' && /exited 3/.test(att(3).reason), 'attached chain exit 3 (the wall) is FAIL naming the exit — a launch is not a run');
  const DET = { pid: 1, log: '/made-up/due-launch.log' };
  const det = verdictFor(DUE, { tag: 'v', fetched: true }, DET, false, 'abcdef1');
  ok(det.result.mode === 'detached', 'a detached launch is recorded as such, never as a run');
  ok(det.status === 'UNKNOWN' && det.population.checked === 0, 'a detached launch is UNKNOWN — this run did not see the chain end');
  ok(det.reason.includes(DET.log) && det.reason.includes('release-land.mjs --status'), 'the reason of a detached launch names its log and the status command');
  ok(exitFor(DUE, DET) === 0, 'a detached launch exits 0, as the header says');
  ok(
    exitFor(DUE, null) === 1 && exitFor(DUE, { attached: true, exit: 3 }) === 1 && exitFor(DUE, { attached: true, exit: 0 }) === 0,
    'due and not launched exits 1, and an attached chain gives its own result'
  );
  ok(exitFor(F(8, 172), null) === 2 && exitFor(D(2, 40), null) === 0, 'refuse exits 2 and wait exits 0');
  const modeOf = (d, report) => verdictFor(d, { tag: 'v', fetched: true }, null, report, 'abcdef1').result.mode;
  ok(modeOf(D(2, 40), false) === null && modeOf(D(9, 172, true), false) === null, 'a run that launched nothing has mode null (wait and hold)');
  ok(modeOf(DUE, true) === 'report', 'a report run keeps the mode report');
  ok(verdictFor(decide({ now: at(2), lastReleaseAt: null, commitsSince: 1 }), { tag: null, fetched: false }, null, false, 'abcdef1').status === 'UNKNOWN', 'refuse is UNKNOWN with result null');
  console.log(`all ${ran} selftests passed`);
  process.exit(0);
}

/* The adoption gate (tools/verdict-adoption.mjs) runs this to READ the object without a repository,
   a clock or a network: the planted snapshot is the state this tool was written in — due by commits,
   not launched — so the sample is the FAIL shape, the one the gate must be able to see. */
if (process.argv.includes('--verdict-sample')) {
  const snap = { now: '2026-09-23T12:00:00Z', lastReleaseAt: '2026-09-21T18:24:14Z', commitsSince: 172, tag: 'v2.13.0', fetched: true, running: false };
  console.log(JSON.stringify(verdictFor(decide(snap), snap, null, true, 'abcdef1234567')));
  process.exit(0);
}

if (isCliEntry(import.meta.url) && !process.argv.includes('--selftest')) {
  process.exit(main(process.argv.slice(2)));
}
