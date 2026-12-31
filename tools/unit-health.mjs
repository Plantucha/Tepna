#!/usr/bin/env node
/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * unit-health — the dead-man's switch for the fleet's systemd user timers, on the rig and on the
 * capture box. It names every scheduled job that stopped doing its work, and posts the change to the
 * board.
 *
 *   node tools/unit-health.mjs               # the findings, one line each
 *   node tools/unit-health.mjs --json        # one tepna.verdict/1 on stdout
 *   node tools/unit-health.mjs --post        # also post to board thread 7 when the finding set CHANGED
 *   node tools/unit-health.mjs --selftest    # the pure rules below
 *
 * THE JUDGE READING (§6 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The verdict judges the timers of the
 * host and the primary checkout, which Git names from any worktree. The other Git calls compare this file's
 * own copy with `origin/main`, so a stale judge names itself. The service runs this file by its full path
 * from no checkout, and a refusal there would stop the dead-man's switch. So this tool keeps its reach.
 *
 * THE PACKAGE LEG (2026-12-20). `host-updates-core.mjs` asks this host, the capture box and the two
 * virtualization hosts when they last took their package updates. Its findings start `packages:`. A hung
 * upgrade held the package lock of the capture box for 7 days, and every unit there read success.
 *
 * ⚠️ PRIMARY DEV MACHINE ONLY. It reads `systemctl --user`, so CI and a fresh clone get NOT_RUN (exit 2),
 * never a PASS over nothing.
 *
 * WHY (owner, 2026-10-31; audit F2, decision #2441). Three jobs failed for days and nothing said so:
 *   - `bge-reindex` embedded nothing from 10-11 to 10-31. The unit exited 0, so only a job-specific
 *     check could see it; this tool does not, and says so here rather than claiming it.
 *   - `qwen-idle` failed 564 times from 10-26 09:48: `cd` into a retired worktree.
 *   - `tepna-corpus-tier` exited 3 on 10-20, and its timer stopped firing.
 *   - `disk-watch.timer` last fired on 10-18 and holds no next elapse. This tool found that one.
 * And 8 failed `run-*` benchmark scopes sat in `systemctl --user --failed` beside them, so the list that
 * should have shown the failures was noise. This tool reads only service units that a timer activates,
 * plus the timers themselves, and it counts the transient scopes apart.
 *
 * THE FOUR FINDINGS, each a reading of systemd's own state, never a guess:
 *   failed   — the service a timer activates is in the `failed` state (its last run did not succeed).
 *   stopped  — an ENABLED timer has no next elapse: it will never fire again (corpus-tier).
 *              Not while the timer's own service RUNS: systemd arms the next elapse only when the
 *              service exits, so a running timer (`SubState=running`) holds `next: null` for the whole
 *              run. On 2026-11-10 that read `tepna-unit-health.timer` as stopped on each of its own
 *              runs, and the walker and board timers whenever a run overlapped the sample (board #5401).
 *              Nor when the run ENDED between the two reads: `list-timers` comes first and each timer's
 *              `show` later, so a service that runs under 1 s can be mid-run for the first read (no
 *              next) and back at `waiting` for the second. `show` therefore also reads the next elapse,
 *              and a timer it finds armed is not stopped. On 2026-11-28 that race read
 *              `agent-board-tick.timer` as stopped while it fired every 5 min (board #9641, #9642).
 *   overdue  — the timer's last trigger is older than 2× its own interval + 5 min. The interval is
 *              `next − last`, read from systemd, so a calendar timer needs no parsing here.
 *              (disk-watch on 2026-10-31: `OnUnitActiveSec` with no next elapse since 10-18.)
 *   never    — an enabled timer that has no last trigger and whose unit has been loaded for over a day.
 *
 * THE FLEET MEMORY rides in the same set (2026-11-24). The memory repo is private and holds its own
 * `tools/health.mjs`, which judges the green pull request that nobody lands, the note that waits unsent
 * and the state head over its cap. This tool runs it when the checkout is there and adds its findings,
 * with units that start `memory:`. A rig without that checkout adds nothing. An answer that cannot be
 * read is a finding of kind `unread`, never a silent pass. The timer population does not count them.
 *
 * THE PRIMARY CHECKOUT rides in it too (2026-11-24). `tepna-sync-main.timer` fast-forwards it every 15
 * minutes and skips while a tracked path is modified; its unit counts that skip as success. From
 * 2026-11-09 to 2026-11-20 one path parked the checkout, and every timer read as healthy while the board
 * and this tool ran old code. So a checkout whose oldest missing commit is over PARKED_AFTER_MS old is
 * `parked`. The age is the commit's, never the count: one commit missing for a day is parked, thirty in
 * a burst are not. It reads the LOCAL `origin/main`, which each fetch in any worktree moves.
 *
 * PROVENANCE OF THE RUN'S OWN CODE. A timer runs this tool out of whatever checkout its unit names, so
 * a finding can predate its own fix. On 2026-11-10 the shared checkout read `tepna-unit-health.timer`
 * as stopped from code that did not carry the `SubState=running` guard beside it (board #5401, #5527).
 * Every read therefore states the commit it ran from and whether its own rules are the ref's. The note
 * rides in the printed line and in the board post, never in the dedupe key, so a tree that moves
 * re-posts nothing.
 *
 * THE BOX LEG (row `2026-12-09-the-user-timer-watch-covers-the-rig-and-never-the-box`). This tool read
 * the LOCAL user manager only, so the capture box's own user timers sat outside every surface: its
 * nightly `tepna-sniff.service` failed on 57 days from 2026-10-14 and nothing said so. `systemctl
 * --failed` on the box reads SYSTEM scope, where the count is 0, so the box's own red list stays clean
 * while a user unit sits failed; `tools/estate-drift.mjs` reads unit FILES and never a failed RUN. So
 * the rig reads the box over ssh, read-only, under the same rules. The leg installs nothing on the box
 * and writes nothing there.
 *   - ONE `systemctl show` covers every box timer, because a remote call costs a round trip. `Id`
 *     rides along: `show` prints its blocks in argument order, and a reader that trusts an order
 *     cannot say WHICH timer a block describes.
 *   - A unit name repeats across hosts, so a box finding carries its host in the unit
 *     (`vigil:tepna-sniff.service`). Without that the rig's `tepna-sync-main.timer` and the box's
 *     share one dedupe key, and one would cancel the other.
 *   - A LEG THAT DID NOT ANSWER IS NEVER A PASS. An ssh that refuses, a box with no user manager, and
 *     `TEPNA_UNIT_HEALTH_VIGIL=off` all read SHORTFALL with the host named. The population stays in
 *     timers, because an unread host contributes an unknown count, and the unread host rides the
 *     --post key beside the findings: a board that heard "2 findings" must not hear silence when a
 *     whole host stops answering.
 *
 * Env: TEPNA_UNIT_HEALTH_VIGIL=off skips the box leg, TEPNA_UNIT_HEALTH_VIGIL_HOST names the ssh host
 * (default vigil). The sibling `tools/estate-drift.mjs` reads the same box the same way.
 *
 * --post DEDUPES on the finding set, kept in `<git common dir>/tepna-mutation/unit-health.json`. A
 * job that stays failed posts once; a job that recovers posts its recovery once. Silence on the board
 * means "nothing changed", and the verdict says what is true now.
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The one
 * write is the last finding set. `resolveStatePath` puts it in the state folder that all checkouts
 * share, so a run from any checkout reads and writes one file. The row stays pending, as the brief
 * asks.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { judgeHost, PROBE, parseProbe, readHosts, updateHosts } from './host-updates-core.mjs';
import { resolveStatePath } from './mutation-map.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
export const SLACK_US = 5 * 60 * 1e6;
export const NEVER_GRACE_US = 24 * 3600 * 1e6;
export const PARKED_AFTER_MS = 2 * 3600 * 1e3;
const BOARD_THREAD = '7';
/** The post is the timer's own, so it carries the timer's name and never the name of a bird (board #32474). */
export const postArgv = () => ['--as', 'unit-health', 'post', BOARD_THREAD, '--kind', 'finding', '-'];

/** One timer row (systemctl list-timers --output=json) plus its states → zero or one finding. Pure.
 *  `t` = { unit, activates, last, next } in µs (0 or null = absent); `s` = { serviceState, enabled,
 *  loadedSinceUs, timerSub, nextArmed }; `timerSub` is the timer's own SubState and `nextArmed` whether
 *  its `show` (read after `list-timers`) found a next elapse (null = not read); `now` in µs. */
export function judgeTimer(t, s, now) {
  const svc = t.activates || t.unit.replace(/\.timer$/, '.service');
  if (s.serviceState === 'failed') return { unit: svc, kind: 'failed', detail: `${svc} is in the failed state` };
  if (!s.enabled) return null;
  const last = Number(t.last) || 0;
  const next = Number(t.next) || 0;
  if (!next && (s.timerSub === 'running' || s.nextArmed === true)) return null;
  if (!next) return { unit: t.unit, kind: 'stopped', detail: `${t.unit} is enabled and has no next elapse` };
  if (!last) {
    if (s.loadedSinceUs && now - s.loadedSinceUs > NEVER_GRACE_US) return { unit: t.unit, kind: 'never', detail: `${t.unit} has never fired` };
    return null;
  }
  const interval = next - last;
  if (interval > 0 && now - last > 2 * interval + SLACK_US) {
    return { unit: t.unit, kind: 'overdue', detail: `${t.unit} last fired ${Math.round((now - last) / 6e7)} min ago against a ${Math.round(interval / 6e7)} min interval` };
  }
  return null;
}

/** The primary checkout against the local `origin/main` → zero or one finding. Pure.
 *  `c` = { path, branch, behind, oldestMissingMs, modified }; null = there is no primary checkout to judge
 *  (a bare repository). An absent count or stamp is `unread`, never a pass. */
export function judgeCheckout(c, nowMs) {
  if (c === null) return null;
  const unit = 'checkout:primary';
  if (c.behind === null) return { unit, kind: 'unread', detail: `git did not count how far ${c.path} sits behind \`origin/main\`` };
  if (c.behind === 0) return null;
  if (c.oldestMissingMs === null) return { unit, kind: 'unread', detail: `git gave no date for the oldest commit that ${c.path} misses` };
  const age = nowMs - c.oldestMissingMs;
  if (age <= PARKED_AFTER_MS) return null;
  const why = [];
  if (c.branch !== 'main') why.push(`it is on \`${c.branch ?? 'an unread branch'}\`, not \`main\``);
  if (c.modified === null) why.push('its modified paths did not answer');
  else if (c.modified.length)
    why.push(
      `uncommitted tracked path(s): ${c.modified
        .slice(0, 5)
        .map((p) => `\`${p}\``)
        .join(', ')}${c.modified.length > 5 ? ` and ${c.modified.length - 5} more` : ''}`
    );
  return {
    unit,
    kind: 'parked',
    detail: `the checkout ${c.path} sits ${c.behind} commit(s) behind \`origin/main\`, and the oldest is ${(age / 3600e3).toFixed(1)} h old; ${why.length ? why.join('; ') : 'the tree shows no cause, so read `journalctl --user -u tepna-sync-main`'}`
  };
}

/** The finding set as a stable key, so --post can tell a change from a repeat. Pure. */
export const findingKey = (fs) =>
  fs
    .map((f) => `${f.kind}:${f.unit}`)
    .sort()
    .join('|');

/** What changed between two finding sets: { added, cleared }. Pure. */
export function diffFindings(prev, cur) {
  const p = new Set(prev.map((f) => `${f.kind}:${f.unit}`));
  const c = new Set(cur.map((f) => `${f.kind}:${f.unit}`));
  return { added: cur.filter((f) => !p.has(`${f.kind}:${f.unit}`)), cleared: prev.filter((f) => !c.has(`${f.kind}:${f.unit}`)) };
}

/** Findings for failed units that no LOADED timer names — a service whose timer is disabled or gone
 *  (corpus-tier on 2026-10-31: timer disabled, service failed since 10-20). Transient scopes are noise,
 *  counted apart. Pure. */
/* The findings of the memory repo's `health.mjs --json`. It exits 1 when it has findings, so the exit
   code is not the verdict: the JSON is. */
export function memoryFindings(stdout, why = '') {
  try {
    const d = JSON.parse(stdout);
    if (!Array.isArray(d.findings)) throw new Error('no findings list');
    return d.findings.map(({ unit, kind, detail }) => {
      if (!unit || !kind) throw new Error('a finding without a unit or a kind');
      return { unit, kind, detail: detail || '' };
    });
  } catch (e) {
    return [{ unit: 'memory:health', kind: 'unread', detail: `the memory health check gave no readable answer (${(why || e.message).slice(0, 120)})` }];
  }
}

function readMemory() {
  const tool = process.env.TEPNA_MEMORY_HEALTH || join(process.env.HOME || '', 'Tepna-memory/tools/health.mjs');
  if (!existsSync(tool)) return [];
  const r = spawnSync(process.execPath, [tool, '--json'], { encoding: 'utf8', timeout: 60000 });
  return memoryFindings(r.stdout || '', r.error ? r.error.message : '');
}

export function orphanFailures(failedUnits, findings) {
  const named = new Set(findings.map((f) => f.unit));
  return failedUnits.filter((u) => !isTransient(u) && !named.has(u)).map((u) => ({ unit: u, kind: 'failed', detail: `${u} is in the failed state, and no loaded timer activates it` }));
}

/** A failed unit that no timer activates and that is a transient scope is noise, counted apart. Pure. */
export const isTransient = (name) => /^run-[^/]+\.(scope|service)$/.test(name);

/** The files whose TEXT can change a finding — this tool's judgment surface. `judgeTimer` and
 *  `orphanFailures` hold every rule, so the set is this one file. The three imported modules decide no
 *  finding: `verdict.js` validates the object, `argv-guard.mjs` guards the CLI entry and
 *  `mutation-map.mjs` resolves the state path. Widen this list when a rule moves out of here. */
export const JUDGMENT_SOURCES = ['tools/unit-health.mjs', 'tools/host-updates-core.mjs'];

/** This run's own code identity → { producedBy, note }. Pure.
 *  THE CRITERION IS THE FILE, NEVER THE COMMIT COUNT (`.claude/hooks/guard-stale-ledger.sh:32`): the
 *  tree a timer runs from is behind most of the time, and nearly every commit it is behind on never
 *  touches this tool. So `drifted` carries the judgment sources whose working copy differs from the
 *  local `origin/main` ref, and `behindRef` rides along as a diagnostic that decides nothing.
 *  The word is DIFFERS, not stale: a worktree holding its own edit differs too, and no comparison can
 *  tell an edit from a lag. `refReadable: false` means the comparison never happened — never a match. */
export function provenanceOf({ commit, commitReason, behind, drifted, refReadable }) {
  const sha = commit ? `\`${commit}\`` : `an unknown commit (${commitReason})`;
  const lag = behind === null ? '' : `, which this tree sits ${behind} commit(s) behind`;
  let note;
  if (!refReadable) note = `This read ran from ${sha}. The local \`origin/main\` ref did not answer, so the tool cannot say whether its own rules are the ref's.`;
  else if (drifted.length)
    note = `⚠ This read ran from ${sha}. Its own judgment source(s) differ from the local \`origin/main\` ref: ${drifted.map((f) => `\`${f}\``).join(', ')}. A finding may apply a rule the ref no longer holds, or one it does not hold yet.`;
  else note = `This read ran from ${sha}. Every judgment source matches the local \`origin/main\` ref${lag}.`;
  const producedBy = { tool: 'tools/unit-health.mjs', commit: commit ?? null, behindRef: behind ?? null, driftedSources: drifted, refReadable };
  if (producedBy.commit === null) producedBy.commitReason = commitReason;
  return { producedBy, note };
}

/** The verdict. `unread` names the hosts this run could not look at: the population stays in TIMERS,
 *  because an unread host contributes an unknown count, and an empty list is a measured emptiness —
 *  every leg answered. `evidence` names the reads that actually ran. */
export function verdictOf({ status, findings, checked, transient, reason, prov, unread = [], evidence = null }) {
  const v = Verdict.make({
    gate: 'unit-health',
    status,
    population: { checked, eligible: checked, excluded: 0 },
    criterion: { name: 'timer-jobs-failed-stopped-overdue-or-never', threshold: 0, unit: 'jobs', direction: 'eq' },
    result: status === 'NOT_RUN' ? null : { findings, failedTransientScopes: transient, unreadHosts: unread },
    evidence: evidence ?? ['tools/unit-health.mjs', 'systemctl --user list-timers --all --output=json'],
    reason: reason ?? null,
    producedBy: (prov ?? readProvenance()).producedBy,
    at: new Date().toISOString()
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`unit-health produced an invalid verdict: ${check.errors.join('; ')}`);
  return v;
}

/** The ssh argv for one read on the box. Pure, and the only place the remote form lives.
 *  `BatchMode=yes` keeps it non-interactive: a host that wants a passphrase refuses here rather than
 *  hanging a timer run. A shell runs the remote string, so an argument carrying anything outside the
 *  safe set is single-quoted. */
export function sshArgv(host, args) {
  const remote = ['systemctl', '--user', '--no-pager', ...args].map((a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)).join(' ');
  return ['-F', join(process.env.HOME || '', '.ssh', 'config'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, remote];
}

/** The box leg's configuration, read from the environment. Pure. A DECLARED SKIP IS STILL A SMALLER
 *  POPULATION, so it carries its own reason rather than reading as a host with nothing wrong. */
export function boxLeg(env) {
  const host = env.TEPNA_UNIT_HEALTH_VIGIL_HOST || 'vigil';
  if (env.TEPNA_UNIT_HEALTH_VIGIL === 'off') return { host, skip: true, reason: `${host}: skipped by TEPNA_UNIT_HEALTH_VIGIL=off, so this run read one host of two` };
  return { host, skip: false, reason: null };
}

/** `systemctl show a.timer b.timer` output -> one property object per unit, keyed by its `Id`. Pure.
 *  Blocks are blank-line separated. A block with no `Id` is DROPPED: the caller asks by name, so a
 *  nameless block cannot be matched to one, and matching it by position would be a guess. */
export function parseShowBlocks(text) {
  const out = {};
  for (const block of text.split(/\n\s*\n/)) {
    const prop = Object.fromEntries(
      block
        .split('\n')
        .filter((l) => l.includes('='))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
    );
    if (prop.Id) out[prop.Id] = prop;
  }
  return out;
}

/** Qualify a finding with the host it was read on. Pure. The kind and the detail stay as the rule
 *  wrote them, so one rule reads the same on both hosts. The host rides in the UNIT, which is what the
 *  dedupe key and the board line read, and in its own field, which is what the printed line reads: a
 *  detail naming a bare unit on two machines tells a reader nothing about which one failed. */
export const onHost = (host, f) => ({ ...f, unit: `${host}:${f.unit}`, host });

/** The --post dedupe key. Pure. An unread host is not a finding: it is a population this run could
 *  not look at, so it rides the key beside the finding set instead of inside it. */
export const postKey = (findings, unread) => `${findingKey(findings)}#${[...unread].sort().join('|')}`;

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (cond, what) => {
    ran += 1;
    if (!cond) fail.push(what);
  };
  const H = 3600e6;
  const now = 1000 * H;
  const t = (last, next) => ({ unit: 'x.timer', activates: 'x.service', last, next });
  const on = { serviceState: 'inactive', enabled: true, loadedSinceUs: now - 48 * H };
  ok(judgeTimer(t(now - H / 2, now + H / 2), on, now) === null, 'an hourly timer that fired 30 min ago is healthy');
  ok(judgeTimer(t(now - H / 2, now + H / 2), { ...on, serviceState: 'failed' }, now)?.kind === 'failed', 'a failed service is a finding, whatever the timer says');
  ok(judgeTimer(t(now - H / 2, now + H / 2), { ...on, serviceState: 'failed' }, now)?.unit === 'x.service', 'a failed finding names the service, not the timer');
  ok(judgeTimer(t(now - 11 * 24 * H, 0), on, now)?.kind === 'stopped', 'an enabled timer with no next elapse is stopped (corpus-tier)');
  ok(judgeTimer(t(now - 60e6, null), { ...on, timerSub: 'running' }, now) === null, 'a timer whose service runs holds no next elapse and is not stopped (#5401)');
  ok(judgeTimer(t(now - 60e6, null), { ...on, timerSub: 'waiting', nextArmed: true }, now) === null, 'a run that ended between list-timers and show leaves the timer armed, not stopped (#9641)');
  ok(judgeTimer(t(now - 11 * 24 * H, null), { ...on, timerSub: 'waiting', nextArmed: false }, now)?.kind === 'stopped', 'a waiting timer that show also finds unarmed is stopped');
  ok(judgeTimer(t(now - 11 * 24 * H, null), { ...on, timerSub: 'waiting', nextArmed: null }, now)?.kind === 'stopped', 'an unread show is no evidence of an armed timer');
  ok(nextArmedOf({ NextElapseUSecRealtime: '', NextElapseUSecMonotonic: '5d 56.246959s' }) === true, 'a monotonic timespan is armed');
  ok(nextArmedOf({ NextElapseUSecRealtime: '@1795907740', NextElapseUSecMonotonic: 'infinity' }) === true, 'a realtime stamp is armed');
  ok(nextArmedOf({ NextElapseUSecRealtime: '', NextElapseUSecMonotonic: 'infinity' }) === false, 'an infinite monotonic and no realtime is unarmed');
  ok(nextArmedOf({}) === null, 'absent properties are unread, not unarmed');
  ok(judgeTimer(t(now - 11 * 24 * H, null), { ...on, timerSub: 'dead' }, now)?.kind === 'stopped', 'a dead timer with no next elapse is stopped (qwen-idle)');
  ok(judgeTimer(t(now - 11 * 24 * H, null), { ...on, timerSub: 'elapsed' }, now)?.kind === 'stopped', 'an elapsed one-shot timer with no next elapse is stopped');
  ok(judgeTimer(t(now - 11 * 24 * H, 0), { ...on, enabled: false }, now) === null, 'a disabled timer is not a finding');
  ok(judgeTimer(t(now - 3 * H, now - 2 * H), on, now)?.kind === 'overdue', 'a timer three intervals late is overdue');
  ok(judgeTimer(t(now - 2 * H, now + 1), on, now) === null, 'a timer inside 2 intervals + slack is not overdue');
  ok(judgeTimer(t(0, now + H), on, now)?.kind === 'never', 'a timer loaded two days ago that never fired is a finding');
  ok(judgeTimer(t(0, now + H), { ...on, loadedSinceUs: now - H }, now) === null, 'a timer loaded an hour ago gets its grace day');
  ok(judgeTimer(t(0, now + H), { ...on, loadedSinceUs: 0 }, now) === null, 'an unknown load time is no evidence of never');
  const a = [{ kind: 'failed', unit: 'a.service' }];
  const b = [
    { kind: 'failed', unit: 'a.service' },
    { kind: 'stopped', unit: 'b.timer' }
  ];
  ok(findingKey(a) === findingKey([...a]) && findingKey(a) !== findingKey(b), 'the key is stable and tells sets apart');
  ok(findingKey([b[1], b[0]]) === findingKey(b), 'the key ignores order');
  const d = diffFindings(b, a);
  ok(d.added.length === 0 && d.cleared.length === 1 && d.cleared[0].unit === 'b.timer', 'a recovery reads as cleared');
  ok(diffFindings([], a).added.length === 1, 'a new failure reads as added');
  ok(isTransient('run-p1596859-i223774905.scope') && !isTransient('qwen-idle.service') && !isTransient('tepna-run.service'), 'only run-* transients count apart');
  const orph = orphanFailures(['a.service', 'run-p1-i2.scope', 'b.service'], [{ unit: 'a.service', kind: 'failed' }]);
  ok(orph.length === 1 && orph[0].unit === 'b.service', 'a failed service no timer names is a finding, once; a transient is not');
  const mem = memoryFindings(JSON.stringify({ findings: [{ unit: 'memory:pr-9', kind: 'open', detail: 'd', extra: 1 }], checked: 4 }));
  ok(mem.length === 1 && mem[0].unit === 'memory:pr-9' && mem[0].extra === undefined, 'a memory finding joins the set with the three shared fields');
  ok(memoryFindings('{"findings":[],"checked":4}').length === 0, 'a clean memory answer adds nothing');
  ok(
    ['', 'not json', '{}', '{"findings":[{"kind":"x"}]}'].every(
      (t) =>
        memoryFindings(t)
          .map((f) => f.kind)
          .join() === 'unread'
    ),
    'an empty, malformed or shapeless memory answer is one unread finding, never a pass'
  );
  const M = 3600e3;
  const C = (o) => ({ path: '/repo', branch: 'main', behind: 3, oldestMissingMs: 1000 * M - 3 * M, modified: ['a.js'], ...o });
  const parked = judgeCheckout(C({}), 1000 * M);
  ok(
    parked?.kind === 'parked' && parked.detail.includes('`a.js`') && parked.detail.includes('3 commit(s)'),
    'a checkout whose oldest missing commit is 3 h old is parked, and the finding names the path'
  );
  ok(judgeCheckout(C({ oldestMissingMs: 1000 * M - PARKED_AFTER_MS }), 1000 * M) === null, 'a lag of exactly the limit is not parked');
  ok(judgeCheckout(C({ oldestMissingMs: 1000 * M - PARKED_AFTER_MS - 1 }), 1000 * M)?.kind === 'parked', 'one millisecond past the limit is parked');
  ok(judgeCheckout(C({ behind: 0, oldestMissingMs: null }), 1000 * M) === null, 'a checkout at the ref is healthy');
  ok(judgeCheckout(C({ behind: 400, oldestMissingMs: 1000 * M - M }), 1000 * M) === null, 'a large burst inside the limit is not parked: the age decides, never the count');
  ok(judgeCheckout(C({ behind: null }), 1000 * M)?.kind === 'unread' && judgeCheckout(C({ oldestMissingMs: null }), 1000 * M)?.kind === 'unread', 'an unread count or date is a finding, never a pass');
  ok(judgeCheckout(null, 1000 * M) === null, 'no primary checkout is nothing to judge');
  ok(judgeCheckout(C({ branch: 'claude/x', modified: [] }), 1000 * M)?.detail.includes('claude/x'), 'a checkout on another branch names the branch');
  ok(judgeCheckout(C({ modified: [] }), 1000 * M)?.detail.includes('shows no cause'), 'a parked clean checkout says that the tree shows no cause');
  ok(judgeCheckout(C({ modified: ['1', '2', '3', '4', '5', '6', '7'] }), 1000 * M)?.detail.includes('and 2 more'), 'a long modified list is five names and a count');
  ok(judgeCheckout(C({ modified: null }), 1000 * M)?.detail.includes('did not answer'), 'an unread modified list says so');
  ok(!judgeCheckout(C({}), 1000 * M).detail.endsWith('.'), 'the detail carries no closing period, because the post adds one');
  const P = (o) => provenanceOf({ commit: 'abc1234', commitReason: null, behind: 3, drifted: [], refReadable: true, ...o });
  const v = verdictOf({ status: 'NOT_RUN', findings: [], checked: 0, transient: 0, reason: 'no user systemd', prov: P({}) });
  ok(Verdict.validate(v).ok && v.result === null, 'a NOT_RUN verdict validates and carries no result');
  ok(v.producedBy.commit === 'abc1234' && v.producedBy.behindRef === 3 && v.producedBy.refReadable === true, 'the verdict states the commit the run read from, and what it compared');
  const drift = P({ drifted: ['tools/unit-health.mjs'] });
  ok(/^⚠/.test(drift.note) && drift.note.includes('tools/unit-health.mjs'), 'a judgment source that differs from the ref warns and names the file');
  ok(!/⚠/.test(P({}).note) && P({}).note.includes('Every judgment source matches'), 'a tree whose rules are the ref\u2019s carries no warning');
  ok(drift.producedBy.driftedSources.length === 1 && P({}).producedBy.driftedSources.length === 0, 'the drifted set is machine-readable beside the prose');
  const blind = P({ refReadable: false, drifted: [] });
  ok(blind.note.includes('cannot say') && !blind.note.includes('matches'), 'an unreadable ref says the comparison never happened, and never reads as a match');
  ok(P({}).note.includes('3 commit(s) behind') && !P({ behind: null }).note.includes('commit(s) behind'), 'the behind count rides along as a diagnostic, and an absent count prints nothing');
  const noSha = P({ commit: null, commitReason: 'git did not answer' });
  ok(
    noSha.producedBy.commit === null && noSha.producedBy.commitReason === 'git did not answer' && noSha.note.includes('unknown commit (git did not answer)'),
    'a null commit carries its measured reason into the verdict and the note'
  );
  ok(Verdict.validate(verdictOf({ status: 'NOT_RUN', findings: [], checked: 0, transient: 0, reason: 'r', prov: noSha })).ok, 'a verdict with no commit validates while the reason is there');
  let refused = false;
  try {
    verdictOf({ status: 'NOT_RUN', findings: [], checked: 0, transient: 0, reason: 'r', prov: P({ commit: null, commitReason: '' }) });
  } catch {
    refused = true;
  }
  ok(refused, 'a null commit with no reason is refused, so the leg above is not vacuous');
  const sa = sshArgv('vigil', ['list-timers', '--all', '--output=json']);
  ok(sa.includes('BatchMode=yes') && sa[sa.length - 1] === 'systemctl --user --no-pager list-timers --all --output=json', 'the box read is one non-interactive ssh carrying the same systemctl line');
  ok(sshArgv('vigil', ['show', 'a b.timer']).slice(-1)[0].endsWith("'a b.timer'"), 'an argument holding a space is quoted for the remote shell');
  ok(boxLeg({}).host === 'vigil' && boxLeg({}).skip === false, 'the box leg runs by default against vigil');
  ok(boxLeg({ TEPNA_UNIT_HEALTH_VIGIL_HOST: 'box2' }).host === 'box2', 'the host override names another box');
  const off = boxLeg({ TEPNA_UNIT_HEALTH_VIGIL: 'off' });
  ok(off.skip === true && off.reason.includes('one host of two'), 'a declared skip carries its own reason, so it never reads as a clean host');
  const blocks = parseShowBlocks('SubState=waiting\nId=b.timer\n\nId=a.timer\nSubState=running\n');
  ok(blocks['a.timer'].SubState === 'running' && blocks['b.timer'].SubState === 'waiting', 'show blocks are keyed by their own Id, never by position');
  ok(Object.keys(parseShowBlocks('SubState=waiting\nUnitFileState=enabled\n')).length === 0, 'a block with no Id is dropped rather than matched by a guess');
  const qualified = onHost('vigil', { unit: 'tepna-sniff.service', kind: 'failed', detail: 'd' });
  ok(
    qualified.unit === 'vigil:tepna-sniff.service' && qualified.host === 'vigil' && qualified.kind === 'failed' && qualified.detail === 'd',
    'a box finding carries its host in the unit and in its own field, and keeps the rule\u2019s own words'
  );
  const both = [{ unit: 'tepna-sync-main.timer', kind: 'stopped' }, onHost('vigil', { unit: 'tepna-sync-main.timer', kind: 'stopped' })];
  ok(findingKey(both).split('|').length === 2, 'one unit name failing on both hosts is two findings, not one');
  ok(postKey([], ['vigil: unread']) !== postKey([], []), 'a host that stopped answering changes the post key, so the board is told');
  ok(postKey(both, ['b', 'a']) === postKey(both, ['a', 'b']), 'the post key does not move with the order of the unread hosts');
  /* The package leg, on the state of 2026-12-20: the hung upgrade of the capture box. */
  const hung = `now 1797778923\nfile 1797114310 /var/lib/apt/periodic/update-stamp\nfile 1797163643 /var/lib/apt/periodic/update-success-stamp\nfile 1797096738 /var/lib/apt/periodic/unattended-upgrades-stamp\nfile 1796838024 /var/run/reboot-required\nps 615272 apt-get -y full-upgrade\nps 2300000 /usr/bin/python3 /usr/share/unattended-upgrades/unattended-upgrade-shutdown --wait-for-signal\nend\n`;
  const box = judgeHost(parseProbe(hung));
  ok(box.map((f) => `${f.unit} ${f.kind}`).join() === 'packages:lists old,packages:install old,packages:command hung,packages:reboot waits', 'the hung upgrade gives all four findings');
  ok(box[0].detail.includes('7.1 days') && box[2].detail.includes('`apt-get -y full-upgrade` has run for 7.1 days'), 'the younger list stamp counts, and the detail names the command');
  const young = parseProbe('now 1000000\nfile 990000 /var/lib/apt/periodic/update-stamp\nps 40 apt-get update\nend\n');
  ok(judgeHost(young).length === 0 && young.installS === null && young.rebootS === null, 'a fresh Debian host is clean, and an absent file is null');
  ok(
    judgeHost(parseProbe('now 1000000\nps 4000000 /usr/bin/python3 unattended-upgrade-shutdown --wait-for-signal\nend\n'))[0].kind === 'never',
    'a host with no stamp is a finding, and the shutdown helper is no apt command'
  );
  ok(parseProbe('now 1000000\nfile 990000 /var/lib/apt/periodic/update-stamp\n') === null && parseProbe(null) === null, 'a read that stopped early is unread');
  const asked = readHosts(['vigil', 'b'], (h) => (h === 'b' ? null : h ? hung : 'now 1000000\nfile 990000 /var/lib/apt/periodic/update-stamp\nend\n'));
  ok(asked.read === 2 && asked.findings.length === 4 && asked.findings.every((f) => f.host === 'vigil'), 'each finding keeps the host that gave it');
  ok(asked.unread.length === 1 && asked.unread[0].startsWith('b: '), 'a host with no answer is unread, never clean');
  ok(
    updateHosts({}).includes('vigil') && updateHosts({ TEPNA_UPDATE_HOSTS: 'off' }).length === 0 && updateHosts({ TEPNA_UPDATE_HOSTS: 'x,y' }).length === 2,
    'the host list comes from the environment'
  );
  ok(postArgv().join(' ') === '--as unit-health post 7 --kind finding -', 'the timer posts under its own name');
  const line = fail.length ? `unit-health selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ok: fail.length === 0, ran, fail, line };
}

/* ── everything below is I/O ── */

function gitOut(args) {
  const r = spawnSync('git', args, { encoding: 'utf8', cwd: ROOT, timeout: 20000 });
  return r.error || r.status !== 0 ? null : r.stdout;
}

/** Read this run's own code identity. The reason for a null commit is DERIVED from the lookup that
 *  failed, never a literal — a reason naming a cause the run cannot have had is its own defect
 *  (`tests/dex-tests.js`, row 2026-10-22-the-population-verdict-stamps-a-cause-it-never-checked). */
function readProvenance() {
  const head = gitOut(['rev-parse', '--short', 'HEAD']);
  const commit = head ? head.trim() : null;
  const commitReason = commit ? null : `\`git rev-parse --short HEAD\` did not answer in this tool's own tree`;
  const refReadable = gitOut(['rev-parse', '--verify', '--quiet', 'origin/main']) !== null;
  let behind = null;
  const drifted = [];
  if (refReadable) {
    const n = gitOut(['rev-list', '--count', 'HEAD..origin/main']);
    behind = n !== null && /^\d+$/.test(n.trim()) ? Number(n.trim()) : null;
    for (const f of JUDGMENT_SOURCES) {
      const atRef = gitOut(['show', `origin/main:${f}`]);
      let onDisk = null;
      try {
        onDisk = readFileSync(join(ROOT, f), 'utf8');
      } catch {
        onDisk = null;
      }
      if (atRef === null || onDisk === null || atRef !== onDisk) drifted.push(f);
    }
  }
  return provenanceOf({ commit, commitReason, behind, drifted, refReadable });
}

/** Read the primary checkout: the tree that holds the common git directory, whichever worktree runs this. */
function readCheckout() {
  const common = gitOut(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common === null) return { path: ROOT, branch: null, behind: null, oldestMissingMs: null, modified: null };
  if (basename(common.trim()) !== '.git') return null;
  const path = dirname(common.trim());
  const at = (args) => gitOut(['-C', path, ...args]);
  const branch = at(['rev-parse', '--abbrev-ref', 'HEAD']);
  const missing = at(['log', '--format=%ct', 'HEAD..origin/main']);
  const status = at(['status', '--porcelain', '--untracked-files=no']);
  const stamps = missing === null ? null : missing.split('\n').filter(Boolean).map(Number);
  return {
    path,
    branch: branch === null ? null : branch.trim(),
    behind: stamps === null ? null : stamps.length,
    oldestMissingMs: stamps?.length && stamps.every(Number.isFinite) ? Math.min(...stamps) * 1000 : null,
    modified:
      status === null
        ? null
        : status
            .split('\n')
            .filter(Boolean)
            .map((l) => l.slice(3))
  };
}

/* ONE reader for both hosts: the rig's own user manager, or the box's over ssh. A non-zero exit and a
   spawn error both read null — the caller says what an unanswered read means, and never calls it a
   pass. The remote bound is the wider one, because a round trip is in it. */
function sysctl(args, host = null) {
  const r = host ? spawnSync('ssh', sshArgv(host, args), { encoding: 'utf8', timeout: 45000 }) : spawnSync('systemctl', ['--user', '--no-pager', ...args], { encoding: 'utf8', timeout: 20000 });
  if (r.error || r.status !== 0) return null;
  return r.stdout;
}

/** The package update state of one host; `null` is this one. Null when the host gave no answer. */
function probeHost(host) {
  const r = host ? spawnSync('ssh', ['-n', ...sshArgv(host, []).slice(0, -1), PROBE], { encoding: 'utf8', timeout: 20000 }) : spawnSync('sh', ['-c', PROBE], { encoding: 'utf8', timeout: 20000 });
  return r.error || r.status !== 0 ? null : r.stdout;
}

/* One `show` per timer reads its state and its next elapse together, after `list-timers` (#9641). */
const SHOW_PROPS = ['UnitFileState', 'InactiveExitTimestampMonotonic', 'ActiveEnterTimestamp', 'SubState', 'NextElapseUSecRealtime', 'NextElapseUSecMonotonic'];

/* The box leg asks for `Id` as well, and reads every timer in ONE `show` (see the header). */
export const BOX_SHOW_PROPS = ['Id', ...SHOW_PROPS];

/** Every box timer's properties in ONE remote call, keyed by unit. It takes the timers the caller
 *  already read, so the leg costs two round trips and not one per timer. No timer means no call:
 *  `show` with no unit names is an error, never an empty answer. */
function remoteShows(host, timers) {
  const units = timers.map((t) => t.unit).filter(Boolean);
  return units.length ? parseShowBlocks(sysctl(['show', ...units, '-p', BOX_SHOW_PROPS.join(','), '--timestamp=unix'], host) ?? '') : {};
}

/** Read systemd; null when there is no user manager to read (CI, a container, a fresh clone) or when
 *  the box did not answer over ssh. `host` null reads this machine. */
function readSystem(host = null) {
  const timersRaw = sysctl(['list-timers', '--all', '--output=json'], host);
  if (timersRaw == null) return null;
  let timers;
  try {
    timers = JSON.parse(timersRaw);
  } catch {
    return null;
  }
  const failedRaw = sysctl(['list-units', '--failed', '--all', '--output=json'], host) ?? '[]';
  let failedUnits = [];
  try {
    failedUnits = JSON.parse(failedRaw).map((u) => u.unit);
  } catch {
    failedUnits = [];
  }
  const rows = [];
  const shows = host ? remoteShows(host, timers) : null;
  for (const t of timers) {
    if (!t.unit) continue;
    const svc = t.activates || t.unit.replace(/\.timer$/, '.service');
    const show = shows ? '' : (sysctl(['show', t.unit, '-p', SHOW_PROPS.join(','), '--timestamp=unix']) ?? '');
    const prop = shows
      ? (shows[t.unit] ?? {})
      : Object.fromEntries(
          show
            .split('\n')
            .filter(Boolean)
            .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
        );
    const since = /^@(\d+)/.exec(prop.ActiveEnterTimestamp || '');
    rows.push({
      t,
      s: {
        serviceState: failedUnits.includes(svc) ? 'failed' : 'ok',
        enabled: prop.UnitFileState === 'enabled' || prop.UnitFileState === 'static',
        loadedSinceUs: since ? Number(since[1]) * 1e6 : 0,
        timerSub: prop.SubState || null,
        nextArmed: nextArmedOf(prop)
      }
    });
  }
  return { rows, failedUnits, transient: failedUnits.filter(isTransient).length };
}

/** Whether a timer's `systemctl show` properties hold a next elapse. Pure. Realtime reads `@<s>` under
 *  `--timestamp=unix` or is empty; monotonic is a timespan, `infinity` or empty. Neither property
 *  present = not read (null), never a pass and never a finding. */
export function nextArmedOf(prop) {
  const rt = prop.NextElapseUSecRealtime;
  const mono = prop.NextElapseUSecMonotonic;
  if (rt === undefined && mono === undefined) return null;
  if (/^@\d+/.test(rt || '')) return true;
  return !!mono && mono !== 'infinity' && mono !== '0';
}

function statePath() {
  return resolveStatePath(ROOT, 'unit-health.json');
}

function post(added, cleared, findings, prov, unread = []) {
  const lines = ['Unit health (`tools/unit-health.mjs`, the 15-min timer). The finding set changed. A unit prefixed with a host name was read on that box.', ''];
  if (added.length) lines.push('New:', ...added.map((f) => `- \`${f.unit}\` — ${f.kind}: ${f.detail}.`), '');
  if (cleared.length) lines.push('Cleared:', ...cleared.map((f) => `- \`${f.unit}\` — ${f.kind}.`), '');
  if (unread.length) lines.push('Unread, so this run looked at less than the whole estate:', ...unread.map((u) => `- ${u}`), '');
  lines.push(`Now: ${findings.length} finding(s). Read the journal with \`journalctl --user -u <unit> -n 20\`, on the box named by the prefix.`, '', prov.note);
  const bin = process.env.AGENT_BOARD_BIN || join(process.env.HOME || '', '.local/bin/agent-board');
  const r = spawnSync(bin, postArgv(), { input: `${lines.join('\n')}\n`, encoding: 'utf8' });
  return r.status === 0;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) {
    const r = selftest();
    console.log(r.line);
    for (const f of r.fail) console.log(`  ✕ ${f}`);
    process.exit(r.ok ? 0 : 1);
  }
  const asJson = argv.includes('--json');
  const prov = readProvenance();
  const sys = readSystem();
  if (!sys) {
    const v = verdictOf({ status: 'NOT_RUN', findings: [], checked: 0, transient: 0, reason: 'no systemd user manager answered `systemctl --user list-timers`', prov });
    if (asJson) process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
    else console.log(`unit-health: NOT_RUN — no systemd user manager to read (CI or a fresh clone)\n${prov.note}`);
    process.exit(2);
  }
  const now = Date.now() * 1000;
  const timerFindings = sys.rows.map(({ t, s }) => judgeTimer(t, s, now)).filter(Boolean);
  const jobFindings = [...timerFindings, ...orphanFailures(sys.failedUnits, timerFindings)];
  /* THE BOX LEG. It runs after the local NOT_RUN guard above, so CI and a fresh clone never ssh
     anywhere. The rules are the same rules; only the reader moves. */
  const box = boxLeg(process.env);
  const unread = [];
  let boxSys = null;
  if (box.skip) unread.push(box.reason);
  else {
    boxSys = readSystem(box.host);
    if (!boxSys) unread.push(`${box.host}: its user manager did not answer \`systemctl --user list-timers\` over ssh, so its timers went unread`);
  }
  const boxRows = boxSys ? boxSys.rows : [];
  const boxTimerFindings = boxRows.map(({ t, s }) => judgeTimer(t, s, now)).filter(Boolean);
  const boxFindings = [...boxTimerFindings, ...orphanFailures(boxSys ? boxSys.failedUnits : [], boxTimerFindings)].map((f) => onHost(box.host, f));
  const memory = readMemory();
  const checkout = judgeCheckout(readCheckout(), now / 1000);
  const packages = readHosts(updateHosts(process.env), probeHost);
  const packageFindings = packages.findings.map((p) => (p.host ? onHost(p.host, p.finding) : p.finding));
  unread.push(...packages.unread);
  const findings = [...jobFindings, ...boxFindings, ...memory, ...packageFindings, ...(checkout ? [checkout] : [])];
  const checked = sys.rows.length + boxRows.length;
  /* A FINDING OUTRANKS AN UNREAD HOST, and an unread host outranks a pass: a run that could not look
     everywhere has no business reporting PASS over the part it did see. */
  const status = checked === 0 ? 'NOT_APPLICABLE' : findings.length ? 'FAIL' : unread.length ? 'SHORTFALL' : 'PASS';
  const unreadNote = unread.length ? `; ${unread.join('; ')}` : '';
  const reason =
    checked === 0
      ? 'no user timer is loaded'
      : findings.length
        ? `${jobFindings.length + boxFindings.length} timer job(s) failed, stopped, overdue or never ran, ${memory.length} fleet memory finding(s), ${packageFindings.length} package update finding(s), and ${checkout ? 1 : 0} parked or unread checkout${unreadNote}`
        : unread.length
          ? unread.join('; ')
          : null;
  if (argv.includes('--post')) {
    const p = statePath();
    let prev = [];
    let prevUnread = [];
    try {
      const held = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {};
      prev = held.findings || [];
      prevUnread = held.unread || [];
    } catch {
      prev = [];
      prevUnread = [];
    }
    if (postKey(prev, prevUnread) !== postKey(findings, unread)) {
      const { added, cleared } = diffFindings(prev, findings);
      /* The state moves only when the post landed, so a board that is down re-posts next tick. */
      if (post(added, cleared, findings, prov, unread)) writeFileSync(p, `${JSON.stringify({ at: new Date().toISOString(), findings, unread }, null, 1)}\n`);
    }
  }
  const transient = sys.transient + (boxSys ? boxSys.transient : 0);
  const evidence = ['tools/unit-health.mjs', 'systemctl --user list-timers --all --output=json', ...(boxSys ? [`ssh ${box.host} systemctl --user list-timers --all --output=json`] : [])];
  const v = verdictOf({ status, findings, checked, transient, reason, prov, unread, evidence });
  if (asJson) process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
  else {
    console.log(
      `unit-health · ${checked} timer(s) read over ${1 + (boxSys ? 1 : 0)} host(s) · package updates of ${packages.read} host(s) · ${findings.length} finding(s) · ${transient} failed transient scope(s) counted apart`
    );
    for (const f of findings) console.log(`  ✕ ${f.kind.padEnd(8)} ${f.host ? `${f.host}: ` : ''}${f.unit.startsWith('memory:') ? `${f.unit} ` : ''}${f.detail}`);
    for (const u of unread) console.log(`  ⚠ unread   ${u}`);
    console.log(prov.note);
  }
  process.exit(findings.length ? 1 : 0);
}

if (isCliEntry(import.meta.url)) main();
