#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * pane-name.mjs — compares the name that a session signs with the name of its herdr pane.
 *
 * WHY. All birds push with one GitHub login, so the `Fleet-Session:` line and the branch suffix are the
 * only marks of who did the work, and a session writes both itself. The herdr pane has a name that the
 * session does not write (board #32474, #32485). Two callers use this one comparison:
 * `.claude/hooks/guard-trailer.sh` on a commit message, and `tools/pr-open.mjs` on `--as`.
 *
 *   node tools/pane-name.mjs --trailer < message     # prints the finding, or nothing
 *   node tools/pane-name.mjs --selftest
 *
 * `NAME_CHECK` has three settings: `off`, `warn` and `refuse`. It starts with `warn`. `TEPNA_NAME_CHECK`
 * overrides it for one command. Exit 0: no finding, or a finding under `warn`. Exit 3: a finding under `refuse`.
 *
 * NO PANE NAME IS NOT A FINDING. Outside herdr, with a herdr that gives no answer, or in a pane with no
 * name, there is nothing to compare, so the caller behaves as it did before this check.
 *
 * WHAT IT DOES NOT PROVE. A person or a bird can type into the pane of another bird, and a terminal
 * outside herdr has no name. The check finds a wrong name, not a false one.
 * ════════════════════════════════════════════════════════════════════════ */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { isCliEntry } from './argv-guard.mjs';
import { SESSION_BIRDS } from './fleet-names.mjs';

export const NAME_CHECK = 'warn';
const SETTINGS = ['off', 'warn', 'refuse'];

/** The setting for this run. An override that is not one of the three settings changes nothing. */
export const settingOf = (env = process.env) => (SETTINGS.includes(env.TEPNA_NAME_CHECK) ? env.TEPNA_NAME_CHECK : NAME_CHECK);

/** The bird that a name signs as: `crane-sonnet` signs as `crane` (`tools/fleet-names.mjs`). */
export function signsAs(name) {
  const n = String(name ?? '').toLowerCase();
  return SESSION_BIRDS.includes(n) ? n.slice(0, n.indexOf('-')) : n;
}

const askHerdr = (env) => spawnSync(env.HERDR_BIN_PATH || 'herdr', ['agent', 'list'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });

/** The name of this terminal's herdr pane, or `null` when nothing names it. */
export function paneName(env = process.env, ask = askHerdr) {
  if (!env.HERDR_PANE_ID) return null;
  const r = ask(env);
  if (r?.status !== 0) return null;
  try {
    const row = JSON.parse(r.stdout).result.agents.find((a) => a.pane_id === env.HERDR_PANE_ID);
    return row?.name ? String(row.name).toLowerCase() : null;
  } catch {
    return null; /* an unreadable answer names no pane */
  }
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Each `Fleet-Session:` line of a message, as `{ author, relay }` in lower case. */
export function trailersOf(text) {
  const re = /(?:^|\s)Fleet-Session:[ \t]*([A-Za-z][A-Za-z-]*)(?:[ \t]*\(relay:[ \t]*([A-Za-z][A-Za-z-]*)[ \t]*\))?/g;
  return [...String(text).matchAll(re)].map((m) => ({ author: m[1].toLowerCase(), relay: m[2]?.toLowerCase() ?? null }));
}

/**
 * Why the trailer does not agree with the pane, or `null`. The bird that commits is the relay when the
 * line names one, else the author. One line that agrees is enough: a message can quote another trailer.
 */
export function trailerFinding(text, pane) {
  const all = trailersOf(text);
  if (!pane || !all.length) return null;
  const me = signsAs(pane);
  if (all.some((t) => signsAs(t.relay ?? t.author) === me)) return null;
  const t = all.at(-1);
  return `the commit message says \`Fleet-Session: ${cap(t.author)}${t.relay ? ` (relay: ${cap(t.relay)})` : ''}\`, and the name of this pane is ${pane}. For your own work write \`Fleet-Session: ${cap(me)}\`. For the work of another bird write \`Fleet-Session: ${cap(signsAs(t.author) === me ? '<Author>' : t.author)} (relay: ${cap(me)})\`.`;
}

/** Why `--as` does not agree with the pane, or `null`. */
export function asFinding(as, pane) {
  if (!pane || signsAs(as) === signsAs(pane)) return null;
  return `--as is ${as}, and the name of this pane is ${pane}. Use \`--as ${signsAs(pane)}\`, and add \`--relay\` when the branch belongs to another bird.`;
}

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (c, w) => {
    ran += 1;
    if (!c) fail.push(w);
  };
  const list = (...agents) => ({ status: 0, stdout: JSON.stringify({ result: { agents } }) });
  const E = { HERDR_PANE_ID: 'w1:p3' };
  const two = list({ pane_id: 'w1:p1', name: 'kestrel' }, { pane_id: 'w1:p3', name: 'Heron' });
  ok(paneName(E, () => two) === 'heron', 'the name comes from the row of this pane, in lower case');
  const asked = [];
  ok(paneName({}, (e) => (asked.push(e), two)) === null && asked.length === 0, 'outside herdr there is no name, and nothing asks herdr');
  for (const [why, r] of [
    ['a herdr that fails', { status: 1, stdout: two.stdout }],
    ['a herdr that is absent', { status: null, error: new Error('ENOENT') }],
    ['an answer that is not JSON', { status: 0, stdout: 'oops' }],
    ['an answer of another shape', { status: 0, stdout: '{}' }],
    ['a pane that is not in the list', list({ pane_id: 'w1:p1', name: 'kestrel' })],
    ['a pane with no name', list({ pane_id: 'w1:p3' })]
  ])
    ok(paneName(E, () => r) === null, `${why} gives no name`);

  const T = (line, pane) => trailerFinding(`fix: x\n\nFleet-Session: ${line}\n`, pane);
  ok(T('Heron', 'heron') === null, 'CONTROL: the name of the pane passes');
  ok(T('Wren (relay: Heron)', 'heron') === null, 'a relay passes when the relay is the pane');
  const wrong = T('Kestrel', 'heron') ?? '';
  ok(/says `Fleet-Session: Kestrel`.*pane is heron/.test(wrong), 'another name is a finding, and the text gives both names');
  ok(wrong.includes('`Fleet-Session: Heron`') && wrong.includes('`Fleet-Session: Kestrel (relay: Heron)`'), '…and it gives the two correct lines');
  ok(T('Heron (relay: Kestrel)', 'heron')?.includes('<Author> (relay: Heron)'), 'a relay of another bird is a finding, also when the author is the pane');
  ok(T('Crane', 'crane-sonnet') === null && T('Crane', 'crane') === null, 'a session bird signs with the name of its bird');
  ok(T('Osprey', 'crane-sonnet')?.includes('`Fleet-Session: Crane`'), '…and its correct line has that name');
  ok(T('Kestrel', null) === null, 'no pane name is no finding');
  ok(trailerFinding('fix: x', 'heron') === null, 'a message with no trailer is the matter of the other check');
  ok(trailerFinding('Fleet-Session: Kestrel\n\nFleet-Session: Heron\n', 'heron') === null, 'one line that agrees is enough');
  ok(trailerFinding('git commit -m "fix\n\nFleet-Session: Kestrel"', 'heron') !== null, 'a closing quote does not hide the name');

  ok(asFinding('heron', 'heron') === null && asFinding('crane', 'crane-sonnet') === null && asFinding('kestrel', null) === null, 'CONTROL: --as agrees with the pane, or there is no pane');
  ok(/--as is kestrel.*pane is heron.*`--as heron`.*`--relay`/.test(asFinding('kestrel', 'heron') ?? ''), 'another --as is a finding with the correct command');

  ok(NAME_CHECK === 'warn' && settingOf({}) === 'warn', 'the check starts with warn');
  ok(settingOf({ TEPNA_NAME_CHECK: 'refuse' }) === 'refuse' && settingOf({ TEPNA_NAME_CHECK: 'yes' }) === NAME_CHECK, 'the override takes one of the three settings only');
  return { ok: fail.length === 0, fail, line: fail.length ? `${fail.length} of ${ran} selftests failed` : `all ${ran} selftests passed` };
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--selftest') {
    const r = selftest();
    console.log(r.line);
    for (const f of r.fail) console.log(`  ✕ ${f}`);
    process.exit(r.ok ? 0 : 1);
  }
  if (argv.length !== 1 || argv[0] !== '--trailer') {
    console.error('usage: node tools/pane-name.mjs --trailer < message | --selftest');
    process.exit(2);
  }
  const text = fs.readFileSync(0, 'utf8');
  const setting = settingOf();
  const why = setting === 'off' ? null : trailerFinding(text, paneName());
  if (why) console.log(why);
  process.exit(why && setting === 'refuse' ? 3 : 0);
}
