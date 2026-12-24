#!/usr/bin/env node
/*
 * tools/brief-verified-by.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * A NEW DONE STAMP NAMES THE TEST THAT PROVES IT — the requirement half of BRIEF-TEST-LINKS
 * (briefs/BRIEF-TEST-LINKS-2026-12-04-BRIEF.md).
 *
 * `tests/dex-tests.js` §8d¹ RESOLVES every `VERIFIED-BY <path>#<needle>` line in `briefs/` and reds
 * when the test is gone. A link nobody writes is never resolved, so this tool is the other half: a
 * brief that moves to DONE must carry at least one `VERIFIED-BY` line. A brief with no executable
 * claim carries `VERIFIED-BY none — <reason>`, and a reviewer reads the reason. This tool never
 * resolves a pointer, so the repository keeps ONE resolver (`tools/verified-by-core.mjs`).
 *
 *   node tools/brief-verified-by.mjs                    # the date rule only
 *   node tools/brief-verified-by.mjs --base origin/main # …and every brief this diff moves to DONE
 *   node tools/brief-verified-by.mjs --json             # one tepna.verdict/1
 *   node tools/brief-verified-by.mjs --selftest
 *
 * ⚠️ A RATCHET, NOT A BACK-FILL. 494 briefs read DONE on 2026-12-04, and none carries a link. The
 * requirement binds two populations and exempts the rest:
 *   1 · THE DATE RULE — a DONE stamp dated on or after `FROM` (the brief's own date). It needs no git,
 *       so it holds on main after the merge as well as on the PR.
 *   2 · THE DIFF RULE (`--base`) — a brief that reads DONE here and did not read DONE at the base.
 *       This catches a stamp that carries an older date than the day it was written.
 * A REFERENCE or CHECKPOINT brief is a living document, not a finished claim, so neither rule reads it.
 *
 * ⚠️ PRESENCE ONLY, BY DESIGN. A malformed line is not a link, so it does not satisfy the
 * requirement. Whether a well-formed link still names a test is §8d¹'s question, not this tool's.
 *
 * THE JUDGE READING (`WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md` §6.4). The tool reads `briefs/` and
 * asks git for the base copy of each brief and for `producedBy.commit`. A run from another checkout
 * would judge that work-unit's briefs and stamp this tree's commit, so the root comes from
 * `judgeRootOrDie`.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVerifiedBy } from './verified-by-core.mjs';
import { mergeBaseOf, withMadeUpHistory } from './merge-base.mjs';
import { judgeRootOrDie } from './write-root.mjs';

/* The tool's own checkout until main() judges the run. The selftest judges planted rows
   only, so it needs no judged root, and a caller's `GIT_DIR` cannot refuse it (residue
   `2026-12-23-two-brief-gate-selftests-fail-when-git-dir-is-set`). */
let ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

/** The first DONE date the requirement binds. It is the date of BRIEF-TEST-LINKS itself. */
export const FROM = '2026-12-04';

/** The `**Status:**` line of a brief, or null. */
export function statusLine(text) {
  const m = String(text || '').match(/^[ \t]*\*\*Status:\*\*.*$/m);
  return m ? m[0] : null;
}

/** `{ done, date }` for a status line: `done` when the status word is DONE, `date` its first date or null. */
export function doneOf(line) {
  const m = String(line || '').match(/^[ \t]*\*\*Status:\*\*\s*DONE\b(.*)$/);
  if (!m) return { done: false, date: null };
  const d = m[1].match(/\b(\d{4}-\d{2}-\d{2})\b/);
  return { done: true, date: d ? d[1] : null };
}

/** True when a brief carries a link or a none-form line with a reason. */
export function hasLink(text) {
  return parseVerifiedBy(text).some((r) => r.kind === 'link' || r.kind === 'none');
}

/**
 * Judge a corpus. `briefs` is `[{ file, text }]`; `baseDone` is null (no --base) or a Set of the
 * files that read DONE at the base. Returns the bound rows, the misses and the population.
 */
export function judge(briefs, baseDone) {
  const bound = [];
  let eligible = 0;
  for (const { file, text } of briefs) {
    const st = doneOf(statusLine(text));
    if (!st.done) continue;
    eligible += 1;
    const byDate = st.date != null && st.date >= FROM;
    const byDiff = baseDone != null && !baseDone.has(file);
    if (!byDate && !byDiff) continue;
    bound.push({ file, date: st.date, rule: byDate ? (byDiff ? 'date+diff' : 'date') : 'diff', linked: hasLink(text) });
  }
  const missing = bound.filter((b) => !b.linked);
  return { bound, missing, eligible, excluded: eligible - bound.length };
}

function readBriefs() {
  const dir = join(ROOT, 'briefs');
  if (!existsSync(dir)) return null;
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => ({ file: `briefs/${f}`, text: readFileSync(join(dir, f), 'utf8') }));
}

/** The briefs that read DONE at `ref`, read in one `git cat-file --batch` call. Null when the ref is unreadable. */
function doneAt(ref, files, root = ROOT) {
  const from = mergeBaseOf(root, ref);
  if (!from) return null;
  const out = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: files.map((f) => `${from}:${f}`).join('\n') + '\n',
    maxBuffer: 256 * 1024 * 1024
  });
  const done = new Set();
  let at = 0;
  for (const f of files) {
    const nl = out.indexOf(10, at);
    const head = out.subarray(at, nl).toString('utf8');
    at = nl + 1;
    if (/ missing$/.test(head)) continue;
    const size = Number(head.split(' ')[2]);
    const body = out.subarray(at, at + size).toString('utf8');
    at += size + 1;
    if (doneOf(statusLine(body)).done) done.add(f);
  }
  return done;
}

function headSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function verdictOf(r, scanned, base) {
  const status = r.bound.length === 0 ? 'NOT_APPLICABLE' : r.missing.length ? 'FAIL' : 'PASS';
  const commit = headSha();
  const v = Verdict.make({
    gate: 'brief-verified-by',
    status,
    population: { checked: r.bound.length, eligible: r.eligible, excluded: r.excluded },
    criterion: { name: 'new_done_briefs_without_a_verified_by_line', threshold: 0, unit: 'briefs', direction: 'eq' },
    result:
      status === 'NOT_APPLICABLE'
        ? null
        : {
            briefsScanned: scanned,
            from: FROM,
            base: base || null,
            bound: r.bound.length,
            missing: r.missing.map((m) => m.file),
            grandfathered: r.excluded
          },
    evidence: ['tools/brief-verified-by.mjs', 'tools/verified-by-core.mjs'],
    reason:
      status === 'PASS'
        ? null
        : status === 'NOT_APPLICABLE'
          ? `no DONE brief is dated on or after ${FROM}${base ? ` or moved to DONE since ${base}` : ''}, so the requirement binds nothing`
          : `${r.missing.length} of ${r.bound.length} bound DONE brief(s) carry no VERIFIED-BY line: ${r.missing.map((m) => m.file).join(', ')}`,
    producedBy: { tool: 'tools/brief-verified-by.mjs', commit, ...(commit === null && { commitReason: 'git names no HEAD here' }) },
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`brief-verified-by produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (c, w) => {
    ran += 1;
    if (!c) fail.push(w);
  };
  const b = (file, status, body) => ({ file, text: `<!-- c -->\n\n**Status:** ${status}\n\n${body || 'body'}\n` });
  const link = 'VERIFIED-BY tests/dex-tests.js#Alpha one';

  ok(judge([b('briefs/A.md', 'DONE — 2026-12-05 · **Created:** 2026-12-01')], null).missing.length === 1, 'a DONE stamp on or after FROM with no link is refused');
  ok(judge([b('briefs/A.md', 'DONE — 2026-12-05', link)], null).missing.length === 0, 'the same stamp with a link passes');
  ok(judge([b('briefs/A.md', 'DONE — 2026-12-05', 'VERIFIED-BY none — a decision brief')], null).missing.length === 0, 'the none form with a reason passes');
  ok(judge([b('briefs/A.md', 'DONE — 2026-12-05', 'VERIFIED-BY none')], null).missing.length === 1, 'a bare none with no reason does not pass');
  ok(judge([b('briefs/A.md', 'DONE — 2026-12-05', '```\n' + link + '\n```')], null).missing.length === 1, 'a link inside a code fence does not pass');
  ok(judge([b('briefs/A.md', 'DONE — 2026-11-01')], null).bound.length === 0, 'an older DONE stamp is grandfathered without --base');
  ok(judge([b('briefs/A.md', 'DONE — 2026-11-01')], new Set(['briefs/A.md'])).bound.length === 0, 'an older stamp that was DONE at the base stays grandfathered');
  const backdated = judge([b('briefs/A.md', 'DONE — 2026-11-01')], new Set());
  ok(backdated.missing.length === 1 && backdated.bound[0].rule === 'diff', 'a back-dated stamp this diff wrote is bound by the diff rule');
  ok(judge([b('briefs/A.md', 'REFERENCE (living — last-verified 2026-12-05)')], new Set()).eligible === 0, 'a REFERENCE brief is never read');
  ok(judge([b('briefs/A.md', 'PROPOSED (core DONE 2026-12-05)')], new Set()).eligible === 0, 'a DONE inside a PROPOSED status is not a DONE stamp');
  const pop = judge([b('briefs/A.md', 'DONE — 2026-12-05', link), b('briefs/B.md', 'DONE — 2026-11-01'), b('briefs/C.md', 'PROPOSED')], null);
  ok(pop.bound.length + pop.excluded === pop.eligible && pop.eligible === 2, 'checked + excluded = eligible');
  ok(verdictOf(pop, 3, null).status === 'PASS', 'a fully linked bound set emits PASS');
  ok(verdictOf(judge([b('briefs/B.md', 'DONE — 2026-11-01')], null), 1, null).status === 'NOT_APPLICABLE', 'a corpus the rule does not bind emits NOT_APPLICABLE, never PASS');
  ok(verdictOf(judge([b('briefs/A.md', 'DONE — 2026-12-05')], null), 1, null).status === 'FAIL', 'a miss emits FAIL');

  /* A caller's `GIT_DIR` must not refuse the selftest. The child skips this leg, so it spawns no child. */
  if (process.env.BRIEF_VERIFIED_BY_CHILD !== '1') {
    const env = { ...process.env, GIT_DIR: join(ROOT, 'no-such-git-dir'), BRIEF_VERIFIED_BY_CHILD: '1' };
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--selftest'], { cwd: ROOT, env, encoding: 'utf8' });
    ok(child.status === 0, `the selftest passes with GIT_DIR set (got ${child.status})`);
  }
  /* THE OLD SIDE IS THE BRANCH POINT. */
  const old = b('briefs/A.md', 'DONE — 2026-11-01');
  const fresh = b('briefs/B.md', 'DONE — 2026-11-01');
  withMadeUpHistory({ point: { [old.file]: old.text }, main: { [old.file]: b(old.file, 'PROPOSED').text }, branch: { [fresh.file]: fresh.text } }, (dir, { tip, unrelated }) => {
    const missing = judge([old, fresh], doneAt(tip, [old.file, fresh.file], dir)).missing.map((m) => m.file);
    ok(!missing.includes(old.file), 'a brief main reopened stays grandfathered on an older branch');
    ok(missing.length === 1 && missing[0] === fresh.file, 'CONTROL: a brief the branch closes with no link is still bound');
    ok(doneAt(unrelated, [old.file], dir) === null, 'no merge base is null, never a read of the tip');
  });

  const line = fail.length ? `brief-verified-by selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ok: fail.length === 0, ran, fail, line };
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) {
    const r = selftest();
    process.stdout.write(`${r.line}\n`);
    for (const f of r.fail) process.stdout.write(`  ✕ ${f}\n`);
    process.exit(r.ok ? 0 : 1);
  }
  /* The verdict judges the checkout of the run, so a run from another checkout refuses here. */
  ROOT = judgeRootOrDie(import.meta.url);
  const briefs = readBriefs();
  if (!briefs || briefs.length === 0) {
    process.stderr.write('✕ brief-verified-by: briefs/ is unreadable or empty — a gate that examined nothing is not a pass\n');
    process.exit(1);
  }
  const bi = argv.indexOf('--base');
  const base = bi >= 0 ? argv[bi + 1] : null;
  /* WXT-18 (Shrike 2380 A2): a `--base` with no ref after it refuses. Before, the scan ran with no base. */
  if (bi >= 0 && (!base || base.startsWith('--'))) {
    process.stderr.write('✕ brief-verified-by: --base needs a ref after it, for example --base origin/main\n');
    process.exit(2);
  }
  let baseDone = null;
  if (base) {
    baseDone = doneAt(
      base,
      briefs.filter((x) => doneOf(statusLine(x.text)).done).map((x) => x.file)
    );
    if (baseDone == null) {
      process.stderr.write(`✕ brief-verified-by: --base ${base} is not a readable ref with a merge base here\n`);
      process.exit(2);
    }
  }
  const r = judge(briefs, baseDone);
  const v = verdictOf(r, briefs.length, base);
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(v)}\n`);
  } else {
    for (const m of r.missing) process.stdout.write(`  ✕ ${m.file} reads DONE (${m.date || 'no date'}, ${m.rule} rule) and carries no VERIFIED-BY line\n`);
    process.stdout.write(
      `${v.status === 'FAIL' ? '✕' : '✓'} brief-verified-by · ${r.bound.length} bound DONE brief(s), ${r.missing.length} without a link · ${r.excluded} grandfathered of ${r.eligible} DONE\n`
    );
    process.stdout.write(`VERDICT (tepna.verdict/1): ${JSON.stringify(v)}\n`);
  }
  process.exit(v.status === 'FAIL' ? 1 : 0);
}

main();
