/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * host-updates-core — does a Debian or Ubuntu host still take its package updates? `tools/unit-health.mjs`
 * asks this of each host on its 15-minute timer.
 *
 * WHY (2026-12-20). On 2026-12-13 a manual upgrade on the capture box installed its packages, and its last
 * step then asked a question on a terminal that soon closed. The command kept the package lock for 7 days.
 * The daily update job found the lock and stopped with exit code 0, so systemd read a success each day.
 * `apt list --upgradable` printed nothing, because the package lists were 7 days old. 16 security notices
 * waited. Nothing on the host was red.
 *
 * So the questions here are about WORK DONE, never about an exit code:
 *   lists    — when did the host last fetch its package lists? apt touches a stamp only after a fetch.
 *   install  — when did the automatic install last run to its end?
 *   command  — does an apt or dpkg command still run after a day? The stamps alone came late: the hung
 *              command had fetched the lists itself, so the age started on the day of the hang.
 *   reboot   — how long has an installed update waited for a reboot?
 *
 * Each age is the host's own clock minus the host's own file time, so two clocks never meet.
 */

export const DAY_S = 86400;
export const LISTS_MAX_DAYS = 3;
export const COMMAND_MAX_DAYS = 1;
export const REBOOT_MAX_DAYS = 7;

const P = '/var/lib/apt/periodic';
/* Debian writes `update-stamp` alone; Ubuntu writes `update-success-stamp` too, also for a fetch by hand. */
const LISTS = [`${P}/update-success-stamp`, `${P}/update-stamp`];
const INSTALL = [`${P}/unattended-upgrades-stamp`];
const REBOOT = ['/var/run/reboot-required'];

/** The one read, as a POSIX shell line. It changes nothing and needs no root. */
export const PROBE = `date '+now %s'; stat -c 'file %Y %n' ${[...LISTS, ...INSTALL, ...REBOOT].join(' ')} 2>/dev/null; ps -eo etimes=,args= | sed 's/^ */ps /'; echo end`;

const COMMAND = /(?:^|\/|\s)(?:apt|apt-get|aptitude|dpkg|needrestart|unattended-upgrade)(?:\s|$)/;

/** The probe's text → ages in seconds, or null when the read did not reach its last line. An age is null
 *  when the host holds no such file. Pure. */
export function parseProbe(text) {
  const lines = String(text ?? '').split('\n');
  const at = Number(lines.find((l) => l.startsWith('now '))?.slice(4));
  if (!at || !lines.includes('end')) return null;
  const files = new Map();
  const commands = [];
  for (const l of lines) {
    const f = /^file (\d+) (.+)$/.exec(l);
    if (f) files.set(f[2], at - Number(f[1]));
    const p = /^ps (\d+) (.+)$/.exec(l);
    if (p && COMMAND.test(p[2])) commands.push({ ageS: Number(p[1]), args: p[2] });
  }
  const youngest = (names) => {
    const ages = names.filter((n) => files.has(n)).map((n) => files.get(n));
    return ages.length ? Math.min(...ages) : null;
  };
  return { listsS: youngest(LISTS), installS: youngest(INSTALL), rebootS: youngest(REBOOT), commands };
}

const days = (s) => (s / DAY_S).toFixed(1);

/** One host's state → its findings. A host with no stamp at all has no automatic updates, and that is a
 *  finding too: it is the state this check exists for. Pure. */
export function judgeHost(s) {
  const out = [];
  const add = (unit, kind, detail) => out.push({ unit: `packages:${unit}`, kind, detail });
  if (s.listsS == null) add('lists', 'never', 'the host holds no stamp of a package list fetch, so nothing shows that it takes updates');
  else if (s.listsS > LISTS_MAX_DAYS * DAY_S) add('lists', 'old', `the package lists are ${days(s.listsS)} days old (limit ${LISTS_MAX_DAYS}), so an empty upgrade list proves nothing`);
  if (s.installS != null && s.installS > LISTS_MAX_DAYS * DAY_S) add('install', 'old', `the automatic install last finished ${days(s.installS)} days ago (limit ${LISTS_MAX_DAYS})`);
  const held = s.commands.filter((c) => c.ageS > COMMAND_MAX_DAYS * DAY_S).sort((a, b) => b.ageS - a.ageS);
  if (held.length) add('command', 'hung', `\`${held[0].args.slice(0, 60)}\` has run for ${days(held[0].ageS)} days (limit ${COMMAND_MAX_DAYS}) and can hold the package lock`);
  if (s.rebootS != null && s.rebootS > REBOOT_MAX_DAYS * DAY_S) add('reboot', 'waits', `an installed update has waited ${days(s.rebootS)} days for a reboot (limit ${REBOOT_MAX_DAYS})`);
  return out;
}

/** The hosts to ask, beside this one. `TEPNA_UPDATE_HOSTS` is a comma list of ssh names; `off` asks none. */
export function updateHosts(env) {
  const v = env.TEPNA_UPDATE_HOSTS ?? 'vigil,scale,moxie';
  return v === 'off' ? [] : v.split(',').filter(Boolean);
}

/** Every host, through `read(host)` → probe text or null; `null` is this host. A host that gives no answer
 *  is unread, never clean. The findings keep the bare unit; the caller adds the host. */
export function readHosts(hosts, read) {
  const asked = [null, ...hosts].map((host) => ({ host, state: parseProbe(read(host)) }));
  return {
    read: asked.filter((h) => h.state).length,
    findings: asked.flatMap((h) => (h.state ? judgeHost(h.state).map((f) => ({ host: h.host, finding: f })) : [])),
    unread: asked.filter((h) => !h.state).map((h) => `${h.host ?? 'this host'}: its package update state went unread`)
  };
}
