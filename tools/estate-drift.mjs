#!/usr/bin/env node
/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * estate-drift — config truth for the fleet's systemd estate: the unit files
 * the repo tracks against the unit files actually installed, per host.
 *
 *   node tools/estate-drift.mjs              # the findings, one line each
 *   node tools/estate-drift.mjs --json       # one tepna.verdict/1 on stdout
 *   node tools/estate-drift.mjs --post       # also post to board thread 7 when the finding set CHANGED
 *   node tools/estate-drift.mjs --selftest   # the pure rules below
 *
 * WHY (owner's infra review 2026-10-31, item 5; Kestrel ruling, board #2564).
 * Production behaviour lived in hand-edited unit files on the boxes, and the
 * repo did not know half of them: the rig ran about ten tepna-* units that
 * tools/systemd never tracked (the archive pull among them), and vigil runs
 * the capture daemon from a unit file capture-host/systemd does not hold.
 * tools/unit-health.mjs watches the runtime health of LOADED timers; it
 * cannot see a unit file that was never loaded, and it never compares
 * content against the repo. This tool is the other half: config truth.
 * The two verdicts stay in two tools, so a red says which kind of red it is.
 *
 * THE COMPARISON, per host (rig local, vigil over ssh):
 *   tracked   — the unit files in the repo (rig: tools/systemd;
 *               vigil: capture-host/systemd), by name, with sha256.
 *   installed — the unit files on the box (rig: ~/.config/systemd/user,
 *               override TEPNA_ESTATE_RIG_UNITS; vigil: /etc/systemd/system,
 *               tepna-* only), by name, with sha256, plus each unit's
 *               enable state from `list-unit-files`.
 *   drop-ins  — <unit>.d/*.conf files compare the same way, per unit.
 *
 * FINDINGS (a finding is a fact for a human ruling, never an auto-fix;
 * this tool reports only and converges nothing):
 *   untracked — installed, not tracked, and not on the by-design list.
 *   absent    — tracked, not installed.
 *   differs   — tracked and installed, content hashes apart.
 *   disabled  — tracked and installed, and the unit file state is disabled.
 *   script    — an installed unit names a host-local script (ExecStart)
 *               that cannot be read for hashing.
 *   host      — the vigil leg could not be read at all (ssh or systemctl).
 * Vigil's tepna-capture.service is the standing first finding until its
 * unit file is tracked: the capture daemon runs from an untracked file.
 * Report only — vigil itself is never written to.
 *
 * BY DESIGN (Kestrel #2564). Some installed units are host-local on
 * purpose: session launchers, the board software's own units, desktop
 * services. BY_DESIGN below names each one with its reason. A name absent
 * from that list and from the repo is a finding. Host-local SCRIPTS stay
 * host-local too — some carry secrets (an ntfy topic, a health-check URL) —
 * so the tool hashes each script an installed unit names into the verdict
 * and never copies its content anywhere. Secrets live in host-local
 * EnvironmentFiles; the tracked tree names none.
 *
 * EXITS: 0 no findings · 1 findings · 2 NOT_RUN (the local inventory
 * could not be read at all: no units dir, no systemctl).
 * Env: TEPNA_ESTATE_RIG_UNITS (installed units dir on the rig),
 * TEPNA_ESTATE_VIGIL=off skips the vigil leg, TEPNA_ESTATE_VIGIL_HOST
 * names the ssh host (default vigil).
 *
 * JUDGE-ROOT READING (2026-11-15, brief WRITE-ROOT-ADOPTION §6.4): THIS TOOL JUDGES NO TREE. The one
 * child it spawns asks `git rev-parse` for a commit stamp at the tool root, and that stamp names the code
 * which produced the verdict, so it is right in the checkout of the tool itself. The judge-root wrapper is
 * not owed here, and `tools/write-root-adoption.json` carries the row under `arms.judge.exempt`.
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-19). The one write
 * is the last finding set, under `--post`. `resolveStatePath` puts it in the state folder that the
 * worktrees of one clone share. The row stays pending, as the brief asks.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { resolveStatePath } from './mutation-map.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
const BOARD_THREAD = '7';
/** The post is the timer's own, so it carries the timer's name and never the name of a bird (board #32474). */
export const postArgv = () => ['--as', 'estate-drift', 'post', BOARD_THREAD, '--kind', 'finding', '-'];
const ARGV_SPEC = { valued: [], boolean: ['--json', '--post', '--selftest'] };
export const UNIT_SUFFIXES = ['.service', '.timer', '.path'];

/** Installed on purpose, per host scope ('rig' user units). name → reason.
 *  Exact names only: a near-miss name is a finding, not a blessing. */
export const BY_DESIGN = new Map([
  ['cups.service', 'desktop printing session service'],
  ['gvfs-daemon.service', 'desktop session service (GNOME virtual filesystem)'],
  ['gvfsd-network.service', 'desktop session service (GNOME virtual filesystem)'],
  ['agent-board-nudge.service', "the board software's own unit, installed from the agent-message-board repo"],
  ['agent-board-tick.service', "the board software's own unit, installed from the agent-message-board repo"],
  ['agent-board-tick.timer', "the board software's own unit, installed from the agent-message-board repo"],
  ['agent-board-web.service', "the board software's own unit, installed from the agent-message-board repo"],
  ['claude-heron.service', 'fleet session launcher; host-local wiring'],
  ['claude-kestrel.service', 'fleet session launcher; host-local wiring'],
  ['claude-magpie.service', 'fleet session launcher; host-local wiring'],
  ['claude-osprey.service', 'fleet session launcher; host-local wiring'],
  ['herdr.service', "herdr's own unit"],
  ['openclaw-gateway.service', "the claw gateway's own unit"],
  ['finch-labbackup-daily.service', "Finch's lab backup; Finch-owned, not Tepna estate"],
  ['finch-labbackup-daily.timer', "Finch's lab backup; Finch-owned, not Tepna estate"],
  ['finch-gpu-health.service', "Finch's GPU health probe; Finch-owned, not Tepna estate"],
  ['finch-gpu-health.timer', "Finch's GPU health probe; Finch-owned, not Tepna estate"],
  ['finch-mirror-open-datasets.service', "Finch's open-datasets NAS mirror; Finch-owned, not Tepna estate"],
  ['finch-mirror-open-datasets.timer', "Finch's open-datasets NAS mirror; Finch-owned, not Tepna estate"],
  ['disk-watch.service', 'rig disk headroom watchdog; host-local script carries the ntfy topic'],
  ['disk-watch.timer', 'rig disk headroom watchdog; host-local script carries the ntfy topic'],
  ['hc-ping.service', 'dead-man switch ping; host-local script carries the health-check URL'],
  ['hc-ping.timer', 'dead-man switch ping; host-local script carries the health-check URL'],
  ['ntfy-board-bridge.service', 'ntfy-to-board alert bridge; host-local script carries the ntfy topic'],
  ['smart-log.service', 'rig SMART trend log (owner, 2026-11-07); host ops, not Tepna estate'],
  ['smart-log.timer', 'rig SMART trend log (owner, 2026-11-07); host ops, not Tepna estate'],
  ['snt-update.service', 'sibling project index refresh; another project, not Tepna estate'],
  ['snt-update.timer', 'sibling project index refresh; another project, not Tepna estate'],
  ['homelab-health.service', 'home-network health checks to ntfy (owner, 2026-11-07); host ops, not Tepna estate'],
  ['homelab-health.timer', 'home-network health checks to ntfy (owner, 2026-11-07); host ops, not Tepna estate']
]);

export const isUnitFile = (name) => UNIT_SUFFIXES.some((s) => name.endsWith(s));

/** systemctl list-unit-files text → Map name → state. Pure. */
export function parseUnitStates(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    const m = /^(\S+\.(?:service|timer|path))\s+(enabled|disabled|static|indirect|generated|transient|masked|bad)\b/.exec(line.trim());
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

/** Script paths an ExecStart line names, wrappers stripped. Pure.
 *  A token counts as a script when it carries a script suffix (.sh, .mjs,
 *  .cjs, .js, .py) or sits in a bin dir (.local/bin, /usr/local/bin) — so a
 *  mount path handed to mountpoint is not mistaken for one.
 *  `/bin/bash /opt/x.sh %i` yields the script; `/bin/sh -c '...'` yields
 *  nothing (the command lives in the unit file, which is already compared). */
export function execStartPaths(text) {
  const out = new Set();
  for (const line of text.split('\n')) {
    const m = /^ExecStart(?:Pre|Post)?=\s*(.+)$/.exec(line.trim());
    if (!m) continue;
    for (let tok of m[1].split(/\s+/)) {
      tok = tok.replace(/^[-@+!]+/, '').replace(/^['"]|['"]$/g, '');
      const absolute = tok.startsWith('%h/') || (tok.startsWith('/') && !tok.startsWith('/bin/') && !tok.startsWith('/usr/bin/') && !tok.startsWith('/usr/sbin/') && !tok.startsWith('/sbin/'));
      const scriptish = /\.(?:sh|mjs|cjs|js|py)$/.test(tok) || tok.includes('/.local/bin/') || tok.startsWith('/usr/local/bin/');
      if (absolute && scriptish) out.add(tok);
    }
  }
  return [...out].sort();
}

/**
 * The three-way compare for one host. Pure.
 * tracked / installed: Map name → { hash, dropins: Map rel → hash }.
 * states: Map name → list-unit-files state. byDesign: Map name → reason.
 * Returns { findings, compared, byDesignSeen }.
 */
export function compareHost(host, { tracked, installed, states, byDesign }) {
  const findings = [];
  const names = new Set([...tracked.keys(), ...installed.keys()]);
  let byDesignSeen = 0;
  for (const name of [...names].sort()) {
    const t = tracked.get(name);
    const i = installed.get(name);
    if (i && !t) {
      if (byDesign.has(name)) {
        byDesignSeen++;
        continue;
      }
      findings.push({ host, unit: name, kind: 'untracked', detail: `${host}: ${name} is installed and not tracked` });
      continue;
    }
    if (t && !i) {
      findings.push({ host, unit: name, kind: 'absent', detail: `${host}: ${name} is tracked and not installed` });
      continue;
    }
    if (t.hash !== i.hash) findings.push({ host, unit: name, kind: 'differs', detail: `${host}: ${name} content differs from the tracked copy` });
    const dropNames = new Set([...t.dropins.keys(), ...i.dropins.keys()]);
    for (const rel of [...dropNames].sort()) {
      if (!t.dropins.has(rel)) findings.push({ host, unit: name, kind: 'untracked', detail: `${host}: ${name} drop-in ${rel} is installed and not tracked` });
      else if (!i.dropins.has(rel)) findings.push({ host, unit: name, kind: 'absent', detail: `${host}: ${name} drop-in ${rel} is tracked and not installed` });
      else if (t.dropins.get(rel) !== i.dropins.get(rel)) findings.push({ host, unit: name, kind: 'differs', detail: `${host}: ${name} drop-in ${rel} content differs from the tracked copy` });
    }
    if (states.get(name) === 'disabled') findings.push({ host, unit: name, kind: 'disabled', detail: `${host}: ${name} is installed and disabled` });
  }
  /* A BY-DESIGN UNIT USED TO SIT IN BOTH CELLS (report 494.3). `compared` was the whole union, and
     `main` then read `excluded = byDesignSeen`, so `checked + excluded` counted each by-design unit
     twice and `eligible` grew by the same amount. The identity closed by construction either way,
     which is why only the arithmetic shows it. */
  return { findings, compared: names.size - byDesignSeen, byDesignSeen };
}

/** The post-on-change key: findings plus the script-hash map, so a
 *  host-local script edit re-posts even when no finding changed. Pure. */
export const findingKey = (findings, scripts) => [...findings.map((f) => `${f.kind}:${f.host}:${f.unit}:${f.detail}`), ...Object.entries(scripts).map(([p, h]) => `script:${p}:${h}`)].sort().join('|');

export function diffFindings(prev, cur) {
  const key = (f) => `${f.kind}:${f.host}:${f.unit}:${f.detail}`;
  const p = new Set(prev.map(key));
  const c = new Set(cur.map(key));
  return { added: cur.filter((f) => !p.has(key(f))), cleared: prev.filter((f) => !c.has(key(f))) };
}

// An unread host is not drift: nothing on it was compared, so it cannot fail the criterion.
// It goes to result.unread. With no drift finding the gate cannot decide, so the status is UNKNOWN.
export function statusOf(findings, unread = [], shortfalls = []) {
  const hosts = unread.map((u) => u.host).join(', ');
  const missed = (shortfalls || []).map((x) => (typeof x === 'string' ? x : x.detail || x.host)).filter(Boolean);
  const missedTail = missed.length ? `; ${missed.length} part(s) of the estate went unexamined (${missed.join('; ')})` : '';
  if (findings.length) {
    const tail = unread.length ? `; ${unread.length} host(s) unread (${hosts})` : '';
    return { status: 'FAIL', reason: `${findings.length} drift finding(s) across the estate${tail}${missedTail}` };
  }
  if (unread.length)
    return {
      status: 'UNKNOWN',
      reason: `no drift on the hosts that were read, but ${unread.length} host(s) could not be read (${hosts}), so the estate is undecided${missedTail}`
    };
  /* A DECLARED SKIP IS STILL A SMALLER ESTATE (report 494.3). `TEPNA_ESTATE_VIGIL=off` left `unread`
     empty, so the gate read PASS over the rig alone and no field said a host went unseen. The verdict
     contract PERMITS a PASS over a declared exclusion. This gate takes SHORTFALL instead, because a
     reader of a PASS from a drift gate reads it as the whole estate (Heron decision, 2026-12-08). */
  if (missed.length) return { status: 'SHORTFALL', reason: `no drift on what was examined, but${missedTail.slice(1)}` };
  return { status: 'PASS', reason: null };
}

/**
 * The post-on-change record, read as a RECORD rather than as a value (§∅). A half-written file used
 * to land in the same branch as a first run, so `prev` read empty and the whole finding set posted
 * again as new. `parsed: false` keeps the two apart, and the caller then refuses the post, keeps the
 * bytes for repair and says so in the verdict (report 494, the §∅ shape).
 */
export function readPostState(text) {
  const empty = { findings: [], scripts: {} };
  if (text == null) return { prev: empty, present: false, parsed: true, why: null };
  try {
    const p = JSON.parse(text);
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('the record holds no object');
    return { prev: { findings: p.findings || [], scripts: p.scripts || {} }, present: true, parsed: true, why: null };
  } catch (e) {
    return {
      prev: empty,
      present: true,
      parsed: false,
      why: String(e.message || e)
        .split('\n')[0]
        .slice(0, 120)
    };
  }
}

export function verdictOf({ status, findings, checked, excluded, scripts, reason, unread = [], shortfalls = [] }) {
  const failReason = status === 'FAIL' && !reason && findings.length ? `${findings.length} finding(s); first: ${findings[0].detail}` : reason;
  const v = Verdict.make({
    gate: 'estate-drift',
    status,
    population: { checked, eligible: checked + excluded, excluded },
    criterion: { name: 'installed-units-match-tracked-copies', threshold: 0, unit: 'findings', direction: 'eq' },
    result: status === 'NOT_RUN' ? null : { findings, scripts, unread, shortfalls },
    evidence: ['tools/estate-drift.mjs', 'tools/systemd', 'capture-host/systemd', 'systemctl list-unit-files'],
    reason: failReason ?? null,
    producedBy: { tool: 'tools/estate-drift.mjs', commit: gitHead() },
    at: new Date().toISOString()
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`estate-drift produced an invalid verdict: ${check.errors.join('; ')}`);
  return v;
}

function gitHead() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', cwd: ROOT });
  return r.status === 0 ? r.stdout.trim() : null;
}

export async function selftest() {
  const fail = [];
  let ran = 0;
  const t = (name, cond) => {
    ran++;
    if (!cond) fail.push(name);
  };
  const H = (s) => createHash('sha256').update(s).digest('hex');
  const unit = (body, dropins = {}) => ({ hash: H(body), dropins: new Map(Object.entries(dropins).map(([k, v]) => [k, H(v)])) });
  const base = () => ({
    tracked: new Map([
      ['a.service', unit('A')],
      ['a.timer', unit('T')],
      ['gone.service', unit('G')]
    ]),
    installed: new Map([
      ['a.service', unit('A')],
      ['a.timer', unit('T')]
    ]),
    states: new Map([
      ['a.service', 'enabled'],
      ['a.timer', 'enabled']
    ]),
    byDesign: BY_DESIGN
  });

  const okRun = compareHost('rig', base());
  t('tracked-but-absent is the only finding on an otherwise clean estate', okRun.findings.length === 1 && okRun.findings[0].kind === 'absent' && okRun.findings[0].unit === 'gone.service');

  const b2 = base();
  b2.installed.set('rogue.service', unit('R'));
  const r2 = compareHost('rig', b2);
  t(
    'an installed unit the repo does not track is an untracked finding',
    r2.findings.some((f) => f.kind === 'untracked' && f.unit === 'rogue.service')
  );

  const b3 = base();
  b3.installed.set('cups.service', unit('C'));
  const r3 = compareHost('rig', b3);
  t('a by-design unit is no finding and counts as excluded', !r3.findings.some((f) => f.unit === 'cups.service') && r3.byDesignSeen === 1);

  const b4 = base();
  b4.installed.set('a.service', unit('A2'));
  t(
    'a content difference is a differs finding',
    compareHost('rig', b4).findings.some((f) => f.kind === 'differs' && f.unit === 'a.service')
  );

  const b5 = base();
  b5.tracked.set('a.service', unit('A', { 'override.conf': 'O' }));
  b5.installed.set('a.service', unit('A', { 'override.conf': 'O2' }));
  t(
    'a drop-in difference is a differs finding naming the drop-in',
    compareHost('rig', b5).findings.some((f) => f.kind === 'differs' && f.detail.includes('override.conf'))
  );

  const b6 = base();
  b6.states.set('a.timer', 'disabled');
  t(
    'a disabled tracked unit is a disabled finding',
    compareHost('rig', b6).findings.some((f) => f.kind === 'disabled' && f.unit === 'a.timer')
  );
  const b7 = base();
  b7.states.set('a.timer', 'static');
  t('a static unit is no finding', !compareHost('rig', b7).findings.some((f) => f.unit === 'a.timer'));

  const states = parseUnitStates('UNIT FILE STATE PRESET\na.service enabled enabled\ntepna-btattach@.service indirect -\nb.timer disabled enabled\nrun-123.scope transient -\n');
  t(
    'list-unit-files text parses to states',
    states.get('a.service') === 'enabled' && states.get('tepna-btattach@.service') === 'indirect' && states.get('b.timer') === 'disabled' && !states.has('run-123.scope')
  );

  const paths = execStartPaths(
    "[Service]\nExecStart=/bin/bash /opt/tepna/capture-host/systemd/x.sh %i\nExecStart=/bin/sh -c 'echo hi'\nExecStart=-%h/.local/bin/tool --flag\nExecStartPre=/usr/bin/mountpoint -q /mnt/x\n"
  );
  t('ExecStart paths come out with wrappers and system binaries stripped', paths.length === 2 && paths.includes('/opt/tepna/capture-host/systemd/x.sh') && paths.includes('%h/.local/bin/tool'));

  const f1 = [{ host: 'rig', unit: 'a.service', kind: 'differs', detail: 'd' }];
  const keyA = findingKey(f1, { '/h/s.sh': 'aa' });
  const keyA2 = findingKey(f1, { '/h/s.sh': 'aa' });
  t('the finding key moves when a script hash moves', keyA !== findingKey(f1, { '/h/s.sh': 'bb' }) && keyA === keyA2);
  const d = diffFindings([...f1, { host: 'vigil', unit: 'c.service', kind: 'untracked', detail: 'u' }], f1);
  t('a cleared finding reads as cleared', d.added.length === 0 && d.cleared.length === 1);

  const v = verdictOf({ status: 'NOT_RUN', findings: [], checked: 0, excluded: 0, scripts: {}, reason: 'no units dir' });
  t('a NOT_RUN verdict validates and carries no result', Verdict.validate(v).ok && v.result === null);
  const vf = verdictOf({ status: 'FAIL', findings: f1, checked: 3, excluded: 1, scripts: {} });
  t('a FAIL verdict validates and carries its findings', Verdict.validate(vf).ok && vf.result.findings.length === 1);

  // Tern F7: the Shrike probe read the rig (5 compared, 2 by design) and timed out on vigil.
  const u1 = [{ host: 'vigil', detail: 'vigil: the installed set could not be read (timeout)' }];
  const su = statusOf([], u1);
  const vu = verdictOf({ ...su, findings: [], checked: 5, excluded: 2, scripts: {}, unread: u1 });
  t(
    'an unread vigil host alone is UNKNOWN over the rig units, held in result.unread',
    Verdict.validate(vu).ok &&
      vu.status === 'UNKNOWN' &&
      /vigil/.test(vu.reason) &&
      vu.population.checked === 5 &&
      vu.population.eligible === 7 &&
      vu.population.excluded === 2 &&
      vu.result.findings.length === 0 &&
      vu.result.unread?.length === 1 &&
      vu.result.unread?.[0]?.host === 'vigil'
  );
  const sf = statusOf(f1, u1);
  t('drift plus an unread host stays FAIL and names the unread host', sf.status === 'FAIL' && /1 drift finding/.test(sf.reason) && /vigil/.test(sf.reason));
  const sp = statusOf([], []);
  t('no drift and no unread host is PASS', sp.status === 'PASS' && sp.reason === null);

  /* REPORT 494 — the population arithmetic, the unread host and the declared skip. */
  const bd = compareHost('rig', {
    tracked: new Map([['a.service', unit('A')]]),
    installed: new Map([
      ['a.service', unit('A')],
      ['extra.service', unit('X')]
    ]),
    states: new Map(),
    byDesign: new Map([['extra.service', 'by design']])
  });
  t('a by-design unit leaves the compared count', bd.compared === 1);
  t('…and it counts once as by-design', bd.byDesignSeen === 1);
  t('…so checked plus excluded names each unit once', bd.compared + bd.byDesignSeen === 2);
  t('a clean estate reads PASS with no reason', statusOf([], [], []).status === 'PASS' && statusOf([], [], []).reason === null);
  t('a skipped host reads SHORTFALL, never PASS', statusOf([], [], [{ host: 'vigil', detail: 'vigil: skipped' }]).status === 'SHORTFALL');
  t('…and the reason names what went unexamined', /vigil: skipped/.test(statusOf([], [], [{ host: 'vigil', detail: 'vigil: skipped' }]).reason));
  t('an unread host still outranks a skip', statusOf([], [{ host: 'vigil', detail: 'd' }], [{ host: 'x', detail: 'y' }]).status === 'UNKNOWN');
  t('a drift finding outranks both', statusOf([{ kind: 'differs', host: 'rig', unit: 'a', detail: 'd' }], [{ host: 'v', detail: 'u' }], [{ host: 'x', detail: 'y' }]).status === 'FAIL');
  t('…and its reason still names the skip', /went unexamined/.test(statusOf([{ kind: 'differs', host: 'rig', unit: 'a', detail: 'd' }], [], [{ host: 'x', detail: 'y' }]).reason));
  const vSkip = verdictOf({ status: 'SHORTFALL', findings: [], checked: 3, excluded: 0, scripts: {}, reason: 'skipped', shortfalls: [{ host: 'vigil', detail: 'vigil: skipped' }] });
  t('the verdict carries the skipped part of the estate', vSkip.result.shortfalls.length === 1);
  t('…and the population still closes', vSkip.population.checked + vSkip.population.excluded === vSkip.population.eligible);

  /* THE WALK ITSELF, over a tree this leg builds and removes. A dangling symlink makes `stat` fail
     for any user, so the leg reads the same as root and as a plain account. */
  const tmp = mkdtempSync(join(tmpdir(), 'edr-selftest-'));
  try {
    const absent = await readUnitDir(join(tmp, 'no-such-dir'));
    t('an unreadable unit directory says it was not read', absent.read === false);
    t('…and it names why', typeof absent.why === 'string' && absent.why.length > 0);
    t('…and it reports no unit at all, rather than an empty estate', absent.units.size === 0);
    writeFileSync(join(tmp, 'good.service'), '[Unit]\n');
    symlinkSync(join(tmp, 'gone'), join(tmp, 'broken.service'));
    symlinkSync(join(tmp, 'gone-too'), join(tmp, 'good.service.d'));
    writeFileSync(join(tmp, 'dropin.service'), '[Unit]\n');
    mkdirSync(join(tmp, 'dropin.service.d'));
    writeFileSync(join(tmp, 'dropin.service.d', '10-x.conf'), '[Service]\n');
    const walked = await readUnitDir(tmp);
    t('a readable directory says it was read', walked.read === true && walked.why === null);
    t('…and the unit it could open is there', walked.units.has('good.service'));
    t(
      '…and the unit it could not stat rides the unreadable list',
      walked.unreadable.some((u) => u.startsWith('broken.service:'))
    );
    t(
      '…and so does the drop-in directory it could not stat',
      walked.unreadable.some((u) => u.startsWith('good.service.d:'))
    );
    t('a drop-in it could read rides its own unit', walked.units.get('dropin.service').dropins.has('10-x.conf'));
    t('…and no entry of it reads as a drift finding', compareHost('rig', { tracked: walked.units, installed: walked.units, states: new Map(), byDesign: new Map() }).findings.length === 0);
    const denied = await readUnitDir(tmp, {
      readFile: (f) => {
        if (f.endsWith('good.service')) {
          const e = new Error('permission denied');
          e.code = 'EACCES';
          return Promise.reject(e);
        }
        return readFile(f);
      }
    });
    t(
      'a unit that stats and will not open rides the unreadable list',
      denied.unreadable.some((u) => u === 'good.service: read EACCES')
    );
    t('…and it is not reported as an installed unit either', !denied.units.has('good.service'));
    t('…and the walk still says it read the directory', denied.read === true);
    const deniedConf = await readUnitDir(tmp, {
      readFile: (f) => {
        if (f.endsWith('10-x.conf')) {
          const e = new Error('permission denied');
          e.code = 'EACCES';
          return Promise.reject(e);
        }
        return readFile(f);
      }
    });
    t(
      'a drop-in that will not open rides the unreadable list',
      deniedConf.unreadable.some((u) => u === 'dropin.service.d/10-x.conf: read EACCES')
    );
    t('…and its unit reports no drop-in rather than a drop-in-free unit', deniedConf.units.get('dropin.service').dropins.size === 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  /* THE POST-ON-CHANGE RECORD, as a record (§∅). */
  t('an absent record is a first run, never a broken one', readPostState(null).present === false && readPostState(null).parsed === true);
  t('…and its prev set is empty', readPostState(null).prev.findings.length === 0);
  const halfWritten = readPostState('{"findings": [{"host"');
  t('a half-written record says it is present', halfWritten.present === true);
  t('…and says it would not parse', halfWritten.parsed === false);
  t('…and names why', typeof halfWritten.why === 'string' && halfWritten.why.length > 0);
  t('…and never reads as a first run with an empty prev set it could not verify', halfWritten.present && !halfWritten.parsed);
  t('a bare array is no record', readPostState('[]').parsed === false);
  const whole = readPostState('{"findings":[{"host":"rig","unit":"a.service","kind":"differs","detail":"d"}],"scripts":{"s":"h"}}');
  t('a whole record parses and carries its finding set', whole.parsed === true && whole.prev.findings.length === 1);
  t('…and its script map', whole.prev.scripts.s === 'h');
  /* Shrike 2140 A3: the remote walk names what it could not read. */
  const rw = parseRemoteWalk('a.service\th1\n!\t/etc/systemd/system/x\tPermission denied\nb.timer\th2\n');
  t('the remote walk keeps every file it hashed', rw.map.size === 2 && rw.map.get('b.timer') === 'h2');
  t('…and names the path it could not read, never as a file', rw.unreadable.length === 1 && rw.unreadable[0] === '/etc/systemd/system/x: Permission denied' && !rw.map.has('!'));
  t('the remote walker reports a walk error and an open error', /onerror=refused/.test(REMOTE_WALKER) && /except OSError/.test(REMOTE_WALKER));
  t('the timer posts under its own name', postArgv().join(' ') === '--as estate-drift post 7 --kind finding -');
  const line = fail.length ? `estate-drift selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ran, fail, line };
}

/* ── I/O ── */

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/* AN UNREADABLE DIRECTORY IS NOT AN EMPTY ONE (report 494.1). This used to return a bare Map, and the
   `catch` returned it empty, so `compareHost` reported every tracked unit as `absent` — "the box does
   not have it" — when the run had simply not been allowed to read the directory. The same residue
   family reads on four other enumerators (`2026-10-28-four-single-root-enumerators-read-an-unreadable-
   root-as-empty-or-threw`, `2026-10-28-the-wearable-walk-swallows-an-unreadable-subdirectory`). The
   record now carries `read`, so the caller can tell the two apart, and `unreadable` names every entry
   the walk could not stat or open. A per-file error used to throw out of `main`: no verdict, exit 1. */
async function readUnitDir(dir, io = {}) {
  /* `io` is the reader seam, LAST and optional, so every caller is unchanged. A file that STATS as a
     file and then will not open is the one failure a built tree cannot stage without a permission
     bit, and a permission bit tests the account rather than the code. The seam makes that leg read
     the same for every account. */
  const readFileFn = io.readFile || readFile;
  const out = new Map();
  const unreadable = [];
  let names;
  try {
    names = await readdir(dir);
  } catch (e) {
    return { units: out, read: false, why: e.code || e.message, unreadable };
  }
  const isFile = async (p) => {
    try {
      return (await stat(p)).isFile();
    } catch (e) {
      unreadable.push(`${p.slice(p.lastIndexOf('/') + 1)}: stat ${e.code || e.message}`);
      return false;
    }
  };
  const isDir = async (p) => {
    try {
      return (await stat(p)).isDirectory();
    } catch (e) {
      unreadable.push(`${p.slice(p.lastIndexOf('/') + 1)}: stat ${e.code || e.message}`);
      return false;
    }
  };
  // stat, not the dirent: an installed unit is often a symlink into the repo,
  // and a dirent calls a symlink neither file nor directory.
  for (const name of names) {
    if (isUnitFile(name) && (await isFile(join(dir, name)))) {
      let buf;
      try {
        buf = await readFileFn(join(dir, name));
      } catch (e) {
        unreadable.push(`${name}: read ${e.code || e.message}`);
        continue;
      }
      out.set(name, { hash: sha256(buf), text: buf.toString('utf8'), dropins: new Map() });
    }
  }
  for (const name of names) {
    if (name.endsWith('.d') && (await isDir(join(dir, name)))) {
      const unitName = name.slice(0, -2);
      if (!out.has(unitName)) continue;
      let dropNames;
      try {
        dropNames = await readdir(join(dir, name));
      } catch (e) {
        unreadable.push(`${name}: readdir ${e.code || e.message}`);
        continue;
      }
      for (const f of dropNames) {
        if (f.endsWith('.conf') && (await isFile(join(dir, name, f)))) {
          try {
            out.get(unitName).dropins.set(f, sha256(await readFileFn(join(dir, name, f))));
          } catch (e) {
            unreadable.push(`${name}/${f}: read ${e.code || e.message}`);
          }
        }
      }
    }
  }
  return { units: out, read: true, why: null, unreadable };
}

function systemctlStates(user) {
  const args = user ? ['--user', 'list-unit-files', '--no-pager'] : ['list-unit-files', '--no-pager'];
  const r = spawnSync('systemctl', args, { encoding: 'utf8', timeout: 20000 });
  if (r.error || r.status !== 0) return null;
  return parseUnitStates(r.stdout);
}

export const REMOTE_WALKER = `
import hashlib, os, sys
root = sys.argv[1]
def refused(e):
    where = getattr(e, 'filename', None) or root
    print('!\\t' + str(where) + '\\t' + str(e.strerror or e).replace('\\t', ' ').replace('\\n', ' '))
for dirpath, dirnames, filenames in os.walk(root, onerror=refused):
    dirnames.sort()
    for name in sorted(filenames):
        if name.endswith('.part') or name.endswith('.tmp'):
            continue
        p = os.path.join(dirpath, name)
        if not os.path.isfile(p) or os.path.islink(p):
            continue
        h = hashlib.sha256()
        try:
            with open(p, 'rb') as f:
                for chunk in iter(lambda: f.read(1 << 20), b''):
                    h.update(chunk)
        except OSError as e:
            refused(e)
            continue
        print(os.path.relpath(p, root) + '\\t' + h.hexdigest())
`;

function sshRun(host, remoteCmd) {
  return new Promise((resolve, reject) => {
    execFile('ssh', ['-F', join(homedir(), '.ssh', 'config'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, remoteCmd], { timeout: 120000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(new Error(`ssh ${host}: exit ${err.code ?? '?'}`)) : resolve(stdout)
    );
  });
}

/* Shrike 2140 A3: the remote walk names each directory and file it could not read, on a line that
   starts `!`, so an unreadable subtree is never an installed set with fewer units in it. PURE. */
export function parseRemoteWalk(out) {
  const map = new Map();
  const unreadable = [];
  for (const line of String(out).split('\n')) {
    if (line.startsWith('!\t')) {
      const [, where, why] = line.split('\t');
      unreadable.push(`${where}: ${why || 'unreadable'}`);
      continue;
    }
    const tab = line.indexOf('\t');
    if (tab > 0) map.set(line.slice(0, tab), line.slice(tab + 1));
  }
  return { map, unreadable };
}

async function hashRemoteDir(host, root, unreadable) {
  const b64 = Buffer.from(REMOTE_WALKER).toString('base64');
  const out = await sshRun(host, `echo ${b64} | base64 -d | python3 - ${root}`);
  const r = parseRemoteWalk(out);
  for (const u of r.unreadable) unreadable.push(u);
  return r.map;
}

/** Vigil's installed set from the remote /etc/systemd/system hash map. */
function remoteInstalled(map) {
  const out = new Map();
  for (const [rel, hash] of map) {
    const parts = rel.split('/');
    if (parts.length === 1 && rel.startsWith('tepna-') && isUnitFile(rel)) out.set(rel, { hash, text: '', dropins: new Map() });
    else if (parts.length === 2 && parts[0].endsWith('.d') && parts[1].endsWith('.conf')) {
      const unitName = parts[0].slice(0, -2);
      if (out.has(unitName)) out.get(unitName).dropins.set(parts[1], hash);
    }
  }
  return out;
}

const homeKey = (absPath) => (absPath.startsWith(homedir()) ? `%h${absPath.slice(homedir().length)}` : absPath);

/** Hash the host-local scripts the rig's installed units name. */
async function rigScripts(installed) {
  const scripts = {};
  const findings = [];
  for (const [name, u] of installed) {
    for (const tok of execStartPaths(u.text)) {
      const abs = tok.startsWith('%h/') ? join(homedir(), tok.slice(3)) : tok;
      if (abs.startsWith(ROOT) || abs.startsWith('/opt/')) continue;
      try {
        scripts[homeKey(abs)] = sha256(await readFile(abs));
      } catch {
        findings.push({ host: 'rig', unit: name, kind: 'script', detail: `rig: ${name} names a script that cannot be read: ${homeKey(abs)}` });
      }
    }
  }
  return { scripts, findings };
}

function post(added, cleared, findings, scriptNote) {
  const lines = ['Estate drift (`tools/estate-drift.mjs`). The tracked-vs-installed comparison changed on the rig.', ''];
  if (added.length) lines.push('New:', ...added.map((f) => `- ${f.detail}.`), '');
  if (cleared.length) lines.push('Cleared:', ...cleared.map((f) => `- ${f.detail}.`), '');
  if (scriptNote) lines.push(scriptNote, '');
  lines.push(`Now: ${findings.length} finding(s). The checker reports only; it converges nothing.`);
  const bin = process.env.AGENT_BOARD_BIN || join(process.env.HOME || '', '.local/bin/agent-board');
  const r = spawnSync(bin, postArgv(), { input: `${lines.join('\n')}\n`, encoding: 'utf8' });
  return r.status === 0;
}

async function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'estate-drift' });
  if (argv.includes('--selftest')) {
    const r = await selftest();
    console.log(r.line);
    for (const f of r.fail) console.log(`  ✕ ${f}`);
    process.exit(r.fail.length ? 1 : 0);
  }
  const asJson = argv.includes('--json');

  const installedDir = process.env.TEPNA_ESTATE_RIG_UNITS || join(homedir(), '.config', 'systemd', 'user');
  const states = systemctlStates(true);
  if (!existsSync(installedDir) || !states) {
    const reason = !existsSync(installedDir) ? `rig units dir does not exist: ${homeKey(installedDir)}` : 'no systemd user manager answered `systemctl --user list-unit-files`';
    const v = verdictOf({ status: 'NOT_RUN', findings: [], checked: 0, excluded: 0, scripts: {}, reason });
    if (asJson) process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
    else console.log(`estate-drift: NOT_RUN — ${reason}`);
    process.exit(2);
  }

  const rigTrackedR = await readUnitDir(join(ROOT, 'tools', 'systemd'));
  const rigInstalledR = await readUnitDir(installedDir);
  const unread = [];
  const shortfalls = [];
  let findings = [];
  let checked = 0;
  let excluded = 0;
  const scripts = {};
  /* NEITHER SIDE MAY BE GUESSED. A tracked side the run could not read makes every installed unit
     `untracked`; an installed side it could not read makes every tracked unit `absent`. Both are the
     same wrong answer to "is the box in drift", so the host goes to `unread` and nothing is compared. */
  if (!rigTrackedR.read || !rigInstalledR.read) {
    const which = !rigTrackedR.read ? `the tracked set (${rigTrackedR.why})` : `the installed set (${rigInstalledR.why})`;
    unread.push({ host: 'rig', detail: `rig: ${which} could not be read, so no unit on this host was compared` });
  } else {
    const rigCmp = compareHost('rig', { tracked: rigTrackedR.units, installed: rigInstalledR.units, states, byDesign: BY_DESIGN });
    const rs = await rigScripts(rigInstalledR.units);
    Object.assign(scripts, rs.scripts);
    findings = [...rigCmp.findings, ...rs.findings];
    checked = rigCmp.compared;
    excluded = rigCmp.byDesignSeen;
  }
  for (const u of [...rigTrackedR.unreadable, ...rigInstalledR.unreadable]) shortfalls.push({ host: 'rig', detail: `rig: ${u}` });

  if (process.env.TEPNA_ESTATE_VIGIL === 'off') {
    shortfalls.push({ host: 'vigil', detail: 'vigil: skipped by TEPNA_ESTATE_VIGIL=off, so this run read one host of two' });
  } else {
    const host = process.env.TEPNA_ESTATE_VIGIL_HOST || 'vigil';
    try {
      const vigilTrackedR = await readUnitDir(join(ROOT, 'capture-host', 'systemd'));
      if (!vigilTrackedR.read) throw new Error(`the tracked set would not read (${vigilTrackedR.why})`);
      for (const u of vigilTrackedR.unreadable) shortfalls.push({ host: 'vigil', detail: `vigil: ${u}` });
      const sysUnread = [];
      const sysMap = await hashRemoteDir(host, '/etc/systemd/system', sysUnread);
      for (const u of sysUnread) shortfalls.push({ host: 'vigil', detail: `vigil: could not read ${u}` });
      const vigilInstalled = remoteInstalled(sysMap);
      const stateText = await sshRun(host, 'systemctl list-unit-files --no-pager');
      const vigilCmp = compareHost('vigil', { tracked: vigilTrackedR.units, installed: vigilInstalled, states: parseUnitStates(stateText), byDesign: new Map() });
      findings = [...findings, ...vigilCmp.findings];
      checked += vigilCmp.compared;
      // Vigil scripts under the deployed checkout's systemd dir (tepna-btattach.sh).
      const checkoutUnread = [];
      const checkoutMap = await hashRemoteDir(host, '/opt/tepna/capture-host/systemd', checkoutUnread);
      for (const u of checkoutUnread) shortfalls.push({ host: 'vigil', detail: `vigil: could not read ${u}` });
      for (const [rel, hash] of checkoutMap) {
        if (rel.endsWith('.sh')) scripts[`/opt/tepna/capture-host/systemd/${rel}`] = hash;
      }
    } catch (e) {
      unread.push({ host: 'vigil', detail: `vigil: the installed set could not be read (${e.message})` });
    }
  }

  findings.sort((a, b) => `${a.host}:${a.unit}:${a.kind}`.localeCompare(`${b.host}:${b.unit}:${b.kind}`));
  /* A STATE FILE THAT WILL NOT PARSE IS NOT A FIRST RUN (§∅). The catch used to read a half-written
     file as "no finding was ever posted", so the whole set posted again as new. The run keeps the
     bytes for repair, posts nothing and says so. */
  const statePath = resolveStatePath(ROOT, 'estate-drift.json');
  const stateNote = readPostState(existsSync(statePath) ? readFileSync(statePath, 'utf8') : null);
  const prev = stateNote.prev;
  if (!stateNote.parsed && argv.includes('--post')) shortfalls.push({ host: 'rig', detail: `the post-on-change record would not parse (${stateNote.why}), so this run posted nothing` });

  const { status, reason } = statusOf(findings, unread, shortfalls);

  if (argv.includes('--post') && stateNote.parsed) {
    const p = statePath;
    if (findingKey(prev.findings || [], prev.scripts || {}) !== findingKey(findings, scripts)) {
      const { added, cleared } = diffFindings(prev.findings || [], findings);
      const scriptNote = added.length === 0 && cleared.length === 0 ? 'A host-local script hash changed; the finding set did not.' : null;
      if (post(added, cleared, findings, scriptNote)) {
        writeFileSync(p, `${JSON.stringify({ at: new Date().toISOString(), findings, scripts }, null, 1)}\n`);
      }
    }
  }

  const v = verdictOf({ status, findings, checked, excluded, scripts, reason, unread, shortfalls });
  if (asJson) process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
  else {
    console.log(`estate-drift · ${checked} unit(s) compared · ${excluded} by-design · ${Object.keys(scripts).length} script(s) hashed · ${findings.length} finding(s)`);
    for (const f of findings) console.log(`  ✕ ${f.kind.padEnd(9)} ${f.detail}`);
    for (const u of unread) console.log(`  ? unread    ${u.detail}`);
    for (const x of shortfalls) console.log(`  ⚠ unseen    ${x.detail}`);
  }
  process.exit(status === 'FAIL' ? 1 : status === 'UNKNOWN' ? 2 : 0);
}

if (isCliEntry(import.meta.url)) {
  await main();
}
