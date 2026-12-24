#!/usr/bin/env node
/*
 * tools/mutate-triage.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE TRIAGE HALF OF MUTATION TESTING — the part that turns a percentage into a work list.
 *
 * `tools/mutate.mjs` answers "what fraction of mutants does the suite kill?". That number alone does
 * not tell you what to write next, and on a 40–80 minute sweep you cannot afford to re-run to find
 * out. The Python side has had this for a while (`mutmut results` → survivor list → `mutmut apply
 * <id>` → write a test → verify by id); the JS side had the sweep and nothing else, so raising a kill
 * rate meant re-reading a truncated survivor list and hand-editing source to reproduce one.
 *
 * WHAT THIS ADDS, and why each piece exists:
 *
 *   --list        enumerate every mutant with a STABLE ID, without testing any of them. This is
 *                 mutmut's `--dry-run`: cheap, and it is what makes an id meaningful across runs.
 *
 *   --apply <id>  write exactly that mutant to disk (with a backup) and print the diff, so a survivor
 *                 can be reproduced in seconds instead of by hand-editing. `--revert` restores.
 *                 Reproduction is the step that decides whether a survivor is a real test gap or
 *                 legitimately untestable, and it was the missing one.
 *
 *   --report      group survivors from a `mutate.mjs --json` run by ENCLOSING FUNCTION, ranked by
 *                 count. A flat survivor list of 34 reads as 34 problems; grouped, it is usually
 *                 three or four functions the suite never exercises — which is one test each, not 34.
 *                 This is the piece that actually moves a kill rate toward 90 %.
 *
 * IT DOES NOT RE-IMPLEMENT THE OPERATORS. Every mutant comes from `mutate.mjs --dry-run --json`, run
 * as a subprocess. A second copy of `OPS` would drift from the first, and this repo has already been
 * bitten by exactly that (a divergent `tchSigmas` copy in the power tool). The ids and the `after`
 * text come from the one generator, so `--apply` reproduces byte-for-byte what the sweep tested.
 *
 * SAFETY. `--apply` refuses if the target is already dirty in git, writes a `.mutate-triage-backup`
 * beside the file, and `--revert` restores from it. A mutated source left on disk is how a "green"
 * run becomes a lie, so the backup is not optional and the tool says loudly what is dirty.
 *
 * USAGE
 *   node tools/mutate-triage.mjs --file clock.js --list
 *   node tools/mutate-triage.mjs --file clock.js --apply clock.js:38:4
 *   node tools/mutate-triage.mjs --revert
 *   node tools/mutate.mjs --file clock.js --json > /tmp/run.json
 *   node tools/mutate-triage.mjs --report /tmp/run.json
 *   node tools/mutate-triage.mjs --selftest
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). `--apply` plants a mutant in
 * a TRACKED source file, and `--revert` restores every backed-up file beside it. Both land on code a
 * PR carries. A run launched from another worktree would plant the mutant in a tree nobody asked
 * about, and leave it mutated there under a gate that reads green. Both branches resolve the write
 * tree through `writeRootOrDie` before they touch a file. `--list` and `--report` write nothing and
 * keep their own reach.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry } from './argv-guard.mjs';
import { dropCallerGitEnv } from './git-env.mjs';
import { measuredDenominator } from './mutate.mjs';
import { writeRootOrDie } from './write-root.mjs';

/* Every read keeps its own reach, so this starts at the tool's own checkout. The two branches that
   WRITE reassign it to the agreed write tree, or `writeRootOrDie` refuses for both of them. */
const SELF_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let ROOT = SELF_ROOT;
const BACKUP_SUFFIX = '.mutate-triage-backup';

/* ── enclosing-function attribution ─────────────────────────────────────────────────────────────
   Scan BACKWARDS from the mutant's line for the nearest declaration. Deliberately syntactic and
   approximate: it groups survivors well enough to see a cluster, and a wrong attribution costs a
   mislabelled group, never a wrong verdict. Nothing downstream depends on it being exact. */
const DECL = [
  /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>)/,
  /^\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?function/,
  /^\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/
];
/* `if (x) {`, `for (…) {`, `while (…) {` all match the bare `name(args) {` shape above, and without
   this the report cheerfully attributes survivors to a function called "if". Caught on the first real
   report run — the grouping was right, the label was nonsense. */
const NOT_A_FN = new Set(['if', 'for', 'while', 'switch', 'catch', 'do', 'else', 'try', 'function', 'return', 'typeof', 'await', 'with']);
export function enclosingFn(lines, lineNo) {
  for (let i = Math.min(lineNo - 1, lines.length - 1); i >= 0; i--) {
    for (const re of DECL) {
      const m = re.exec(lines[i]);
      if (m && !NOT_A_FN.has(m[1])) return m[1];
    }
  }
  return '(top level)';
}

/* Group survivors by enclosing function, ranked by count then first line. The ORDER is the product:
   it is the sequence a person should write tests in. */
export function groupSurvivors(survivors, srcText) {
  const lines = (srcText || '').split('\n');
  const by = new Map();
  for (const s of survivors) {
    const fn = enclosingFn(lines, s.line);
    if (!by.has(fn)) by.set(fn, { fn, n: 0, firstLine: s.line, ops: new Map(), items: [] });
    const g = by.get(fn);
    g.n++;
    g.firstLine = Math.min(g.firstLine, s.line);
    g.ops.set(s.op, (g.ops.get(s.op) || 0) + 1);
    g.items.push(s);
  }
  return [...by.values()].map((g) => ({ ...g, ops: [...g.ops.entries()].sort((a, b) => b[1] - a[1]) })).sort((a, b) => b.n - a.n || a.firstLine - b.firstLine);
}

/* Mutants for one file, from the ONE generator — never re-derived here. */
export function enumerate(file) {
  const out = execFileSync('node', [join(ROOT, 'tools/mutate.mjs'), '--file', file, '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const j = JSON.parse(out.slice(out.indexOf('{')));
  const f = (j.files || []).find((x) => x.file === file) || (j.files || [])[0];
  if (!f || f.error) throw new Error('enumerate: ' + file + ' → ' + (f ? f.error : 'no result'));
  return f.mutants || [];
}

/* THE SWEEP'S OWN DENOMINATOR. `measuredDenominator` drops INVALID, QUARANTINED and VOID mutants, so a
   rate over `tested` read 20 % where the sweep printed 50 % for the same record (Shrike 798). The sweep
   writes all three counts; a record that lacks `invalid` has no honest denominator, and no rate. */
export function killRate(r) {
  const of = Number.isFinite(r.tested) && Number.isFinite(r.invalid) ? measuredDenominator(r) : null;
  const excluded = of === null ? null : r.tested - of;
  return { killed: r.killed, of, excluded, pct: of > 0 && Number.isFinite(r.killed) ? (r.killed / of) * 100 : null };
}
export function rateLine(file, r) {
  const k = killRate(r);
  if (k.of === null) return `${file}   killed ${r.killed} of ${r.tested} tested — no rate: the record does not say how many mutants were invalid`;
  const out = k.excluded ? `, ${k.excluded} of ${r.tested} tested excluded as invalid, quarantined or void` : '';
  return `${file}   killed ${k.killed}/${k.of} measured = ${k.pct === null ? '—' : k.pct.toFixed(0) + '%'}${out}`;
}

/* `clean`, `dirty`, or the reason git gave no answer. "Could not check" used to read as clean, and the
   mutant then landed on top of edits that the backup cannot tell from the original (Shrike 798). */
export function dirtyState(file, root, { run = execFileSync } = {}) {
  try {
    return run('git', ['status', '--porcelain', '--', file], { cwd: root, encoding: 'utf8' }).trim().length > 0 ? 'dirty' : 'clean';
  } catch (e) {
    return 'unknown: ' + String((e && e.message) || e).split('\n')[0];
  }
}

/* Every backup on disk, tracked neighbour or not. The list of TRACKED files missed a backup whose
   source had left the index, and the tool said "nothing to revert" over it (Shrike 798). No exclude
   file is given to git, so an ignored backup is listed too. */
export function pendingBackups(root, { run = execFileSync } = {}) {
  const ask = (...a) =>
    run('git', ['ls-files', '-z', ...a, '--', '*' + BACKUP_SUFFIX], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean);
  return [...new Set([...ask('--others'), ...ask('--cached')])]
    .filter((b) => existsSync(join(root, b)))
    .map((b) => b.slice(0, -BACKUP_SUFFIX.length))
    .sort();
}

/* Restore each one whose source is in this tree. A backup with no source beside it belongs to another
   branch, so it stays and the caller hears about it. */
export function revertAll(root, deps) {
  const reverted = [];
  const orphaned = [];
  for (const f of pendingBackups(root, deps)) {
    const b = join(root, f + BACKUP_SUFFIX);
    if (!existsSync(join(root, f))) {
      orphaned.push(f);
      continue;
    }
    writeFileSync(join(root, f), readFileSync(b, 'utf8'));
    rmSync(b, { force: true });
    reverted.push(f);
  }
  return { reverted, orphaned };
}

function selftest() {
  /* A caller can hold `GIT_DIR`, and `git init` below would then write to that repository (`git-env.mjs`). */
  dropCallerGitEnv();
  let pass = 0;
  let fail = 0;
  const ck = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++;
    else {
      fail++;
      console.log(`  x ${name}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
    }
  };
  const rec = { killed: 8, tested: 40, invalid: 24, quarantined: 0, inputVoid: null };
  ck('the rate divides by what the sweep measured', [killRate(rec).of, killRate(rec).pct], [16, 50]);
  ck('...and the line names the excluded mutants', rateLine('a.js', rec), 'a.js   killed 8/16 measured = 50%, 24 of 40 tested excluded as invalid, quarantined or void');
  ck('quarantined and void mutants leave the denominator too', killRate({ killed: 5, tested: 20, invalid: 2, quarantined: 3, inputVoid: 5 }).of, 10);
  ck('CONTROL: a record with none excluded keeps its rate', rateLine('a.js', { killed: 1, tested: 4, invalid: 0 }), 'a.js   killed 1/4 measured = 25%');
  ck('a record with no invalid count gets no rate', killRate({ killed: 1, tested: 4 }), { killed: 1, of: null, excluded: null, pct: null });
  ck('a file whose mutants were all invalid gets no rate', killRate({ killed: 0, tested: 4, invalid: 4 }).pct, null);
  ck(
    '...and the two lines say so',
    [rateLine('a.js', { killed: 1, tested: 4 }), rateLine('a.js', { killed: 0, tested: 4, invalid: 4 })],
    ['a.js   killed 1 of 4 tested — no rate: the record does not say how many mutants were invalid', 'a.js   killed 0/0 measured = —, 4 of 4 tested excluded as invalid, quarantined or void']
  );

  const boom = () => {
    throw new Error('fatal: not a git repository\nmore');
  };
  ck('a git that cannot answer is not a clean tree', dirtyState('a.js', '/x', { run: boom }), 'unknown: fatal: not a git repository');
  ck('an edited file is dirty', dirtyState('a.js', '/x', { run: () => ' M a.js\n' }), 'dirty');
  ck('CONTROL: no output is clean', dirtyState('a.js', '/x', { run: () => '' }), 'clean');

  const T = mkdtempSync(join(tmpdir(), 'mutate-triage-'));
  try {
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: T, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    git('init', '-q');
    mkdirSync(join(T, 'sub'));
    writeFileSync(join(T, '.gitignore'), '*' + BACKUP_SUFFIX + '\n');
    for (const f of ['tracked.js', 'sub/left the index.js']) {
      writeFileSync(join(T, f), 'mutant');
      writeFileSync(join(T, f + BACKUP_SUFFIX), 'original');
    }
    writeFileSync(join(T, 'gone.js' + BACKUP_SUFFIX), 'original');
    git('add', '.gitignore', 'tracked.js');
    const got = revertAll(T);
    ck('a backup beside an untracked source is restored', got.reverted, ['sub/left the index.js', 'tracked.js']);
    ck('...with the original bytes', readFileSync(join(T, 'sub/left the index.js'), 'utf8'), 'original');
    ck('a backup with no source is named and kept', [got.orphaned, existsSync(join(T, 'gone.js' + BACKUP_SUFFIX)), existsSync(join(T, 'gone.js'))], [['gone.js'], true, false]);
    ck('a second revert finds only that one', revertAll(T), { reverted: [], orphaned: ['gone.js'] });
  } finally {
    rmSync(T, { recursive: true, force: true });
  }
  console.log(fail ? `selftest: ${fail} FAILED` : `selftest: all ${pass} selftests passed`);
  return fail ? 1 : 0;
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  const has = (k) => argv.includes(k);
  const FILE = opt('--file', null);
  const JSON_OUT = has('--json');

  if (has('--selftest')) process.exit(selftest());

  if (has('--revert')) {
    ROOT = writeRootOrDie(import.meta.url);
    const { reverted, orphaned } = revertAll(ROOT);
    for (const f of reverted) console.log('  reverted ' + f);
    for (const f of orphaned) console.error('  ⛔ kept ' + f + BACKUP_SUFFIX + ': its source file is not in this tree. Check out the branch that has it, then revert again.');
    if (reverted.length) console.log(reverted.length + ' file(s) restored from backup.');
    else if (!orphaned.length) console.log('nothing to revert (no ' + BACKUP_SUFFIX + ' found).');
    process.exit(orphaned.length ? 2 : 0);
  }

  if (has('--report')) {
    const runPath = opt('--report', null);
    if (!runPath || !existsSync(runPath)) {
      console.error('usage: --report <mutate.mjs --json output>');
      process.exit(2);
    }
    /* `mutate.mjs --json` emits NDJSON — ONE OBJECT PER FILE, not a wrapper with a `files` array.
       The first version of this reader assumed the wrapper shape and reported "no survivors" on a run
       carrying 34 of them: a triage tool that silently finds nothing is worse than one that errors,
       because "nothing to triage" reads like good news. Accept both shapes, and refuse loudly if
       neither parses. */
    const raw = readFileSync(runPath, 'utf8');
    const files = [];
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      let o;
      try {
        o = JSON.parse(t);
      } catch {
        continue;
      }
      if (Array.isArray(o.files)) files.push(...o.files);
      else if (Array.isArray(o.results)) files.push(...o.results);
      else if (o.file) files.push(o);
    }
    if (!files.length) {
      console.error('--report: no per-file records found in ' + runPath + ' — expected NDJSON from `mutate.mjs --json`');
      process.exit(2);
    }
    const rows = [];
    for (const f of files) {
      const surv = f.survivors || [];
      if (!surv.length) continue;
      const abs = join(ROOT, f.file);
      const src = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
      const { of, excluded, pct } = killRate(f);
      rows.push({ file: f.file, killed: f.killed, tested: f.tested, measured: of, excluded, killPct: pct, line: rateLine(f.file, f), groups: groupSurvivors(surv, src) });
    }
    if (JSON_OUT) {
      console.log(JSON.stringify({ files: rows }, null, 2));
      process.exit(0);
    }
    if (!rows.length) {
      console.log('No survivors in that run — nothing to triage.');
      process.exit(0);
    }
    console.log('\nSURVIVOR TRIAGE — where the suite cannot see a change, grouped by function\n');
    for (const r of rows) {
      console.log(r.line);
      for (const g of r.groups) {
        console.log(`   ${String(g.n).padStart(3)} survivor(s)  ${g.fn}  (from L${g.firstLine})`);
        console.log(`        ops: ${g.ops.map(([o, c]) => o + '×' + c).join(', ')}`);
        for (const it of g.items.slice(0, 2)) console.log(`        L${it.line}  ${it.before.slice(0, 88)}`);
        if (g.items.length > 2) console.log(`        …${g.items.length - 2} more`);
      }
      const top = r.groups[0];
      if (top) {
        const share = ((top.n / r.groups.reduce((a, g) => a + g.n, 0)) * 100).toFixed(0);
        console.log(`\n   → start with ${top.fn}: ${top.n} of ${r.groups.reduce((a, g) => a + g.n, 0)} survivors (${share}%) live there.`);
      }
      console.log('');
    }
    process.exit(0);
  }

  if (!FILE) {
    console.error('usage: --file <f> --list | --file <f> --apply <id> | --revert | --report <run.json>');
    process.exit(2);
  }

  if (has('--apply')) {
    const id = opt('--apply', null);
    ROOT = writeRootOrDie(import.meta.url);
    const abs = join(ROOT, FILE);
    if (!existsSync(abs)) {
      console.error('no such file: ' + FILE);
      process.exit(2);
    }
    const state = dirtyState(FILE, ROOT);
    if (state.startsWith('unknown') && !has('--force')) {
      console.error(`refusing: git cannot say whether ${FILE} has uncommitted changes (${state}).\nA mutant written over real edits is unrecoverable from the backup. Fix git first, or pass --force.`);
      process.exit(2);
    }
    if (state === 'dirty' && !has('--force')) {
      console.error(`refusing: ${FILE} already has uncommitted changes.\nA mutant written over real edits is unrecoverable from the backup. Commit or stash first, or pass --force.`);
      process.exit(2);
    }
    const mu = enumerate(FILE).find((m) => m.id === id);
    if (!mu) {
      console.error('no mutant with id ' + id + ' in ' + FILE + ' — run --list');
      process.exit(2);
    }
    const src = readFileSync(abs, 'utf8');
    const lines = src.split('\n');
    const idx = mu.line - 1;
    const orig = lines[idx];
    /* `before`/`after` are TRIMMED by the generator, so splice on the trimmed body and keep the
       original indentation — writing the trimmed form would reindent the line and show up as noise
       in the diff (and in `biome ci`). */
    const lead = orig.slice(0, orig.length - orig.trimStart().length);
    lines[idx] = lead + mu.after;
    writeFileSync(abs + BACKUP_SUFFIX, src);
    writeFileSync(abs, lines.join('\n'));
    console.log(`applied ${mu.id}   [${mu.op}]  ${FILE}:${mu.line}`);
    console.log(`  -  ${orig.trim()}`);
    console.log(`  +  ${lines[idx].trim()}`);
    console.log(`\nbackup: ${FILE}${BACKUP_SUFFIX}`);
    console.log('run a scoped gate, then:  node tools/mutate-triage.mjs --revert');
    process.exit(0);
  }

  // default: --list
  const ms = enumerate(FILE);
  if (JSON_OUT) {
    console.log(JSON.stringify({ file: FILE, generated: ms.length, mutants: ms }, null, 2));
    process.exit(0);
  }
  console.log(`\n${FILE} — ${ms.length} mutant(s), none tested (enumeration only)\n`);
  const src = existsSync(join(ROOT, FILE)) ? readFileSync(join(ROOT, FILE), 'utf8') : '';
  const lines = src.split('\n');
  for (const m of ms) console.log(`  ${m.id.padEnd(24)} [${m.op.padEnd(14)}] ${enclosingFn(lines, m.line).padEnd(22)} ${m.before.slice(0, 60)}`);
  console.log(`\napply one:  node tools/mutate-triage.mjs --file ${FILE} --apply <id>`);
}
