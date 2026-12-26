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
 * FIVE SUCCESS TEXTS THAT WERE NOT TRUE (board #26790, ruling #26799), and what holds each one now:
 *   · `--apply` wrote the `after` field, which the generator cuts at 100 characters. A longer line did
 *     not parse, each gate failed, and that read as a kill. It writes `mutated`, the full line, and
 *     refuses a record that has none.
 *   · a second `--apply --force` put the first mutant in the backup. `--apply` refuses while a backup
 *     of that file is there, with `--force` also. The way out is `--revert`.
 *   · `--revert` wrote an old backup over a later edit. `--apply` writes the hash of the mutated file
 *     beside the backup (`.mutate-triage-backup.sha256`), and `--revert` keeps a source with another
 *     hash and names it. `--revert --force` restores it after a comparison by a person.
 *   · `--report` dropped a line that did not parse. It counts those lines and prints the count.
 *   · `--report` printed "No survivors" for a run of error records. That text now needs one measured
 *     file or more and no record that was not read. If not, exit 2: it could not look.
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
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry } from './argv-guard.mjs';
import { dropCallerGitEnv } from './git-env.mjs';
import { measuredDenominator } from './mutate.mjs';
import { writeRootOrDie } from './write-root.mjs';

/* Every read keeps its own reach, so it starts at the tool's own checkout. The two branches that
   WRITE take the agreed write tree from `writeRootOrDie`, or it refuses for both of them. */
const SELF_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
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
export function enumerate(file, root = SELF_ROOT) {
  const out = execFileSync('node', [join(root, 'tools/mutate.mjs'), '--file', file, '--dry-run', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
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

/* The hash of the mutated file, written beside the backup at `--apply`. `--revert` compares the source
   with it. A source with another hash holds a later edit, and the backup would write over that edit. */
const HASH_SUFFIX = BACKUP_SUFFIX + '.sha256';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/* Restore each one whose source is in this tree. A backup with no source beside it belongs to another
   branch, so it stays and the caller hears about it. A source that is not the file `--apply` wrote
   stays too, with its backup: `changed` names it and says why. `force` restores it. Bytes in, bytes
   out: the backup is read and written as a buffer. */
export function revertAll(root, deps = {}) {
  const reverted = [];
  const orphaned = [];
  const changed = [];
  for (const f of pendingBackups(root, deps)) {
    const b = join(root, f + BACKUP_SUFFIX);
    const h = join(root, f + HASH_SUFFIX);
    if (!existsSync(join(root, f))) {
      orphaned.push(f);
      continue;
    }
    if (!deps.force) {
      const want = existsSync(h) ? readFileSync(h, 'utf8').trim() : null;
      if (want === null) {
        changed.push({ file: f, why: 'no-hash' });
        continue;
      }
      if (want !== sha256(readFileSync(join(root, f)))) {
        changed.push({ file: f, why: 'edited' });
        continue;
      }
    }
    writeFileSync(join(root, f), readFileSync(b));
    rmSync(b, { force: true });
    rmSync(h, { force: true });
    reverted.push(f);
  }
  return { reverted, orphaned, changed };
}

/* ── --apply ────────────────────────────────────────────────────────────────────────────────────
   Returns `{ code, out, err }` and exits nothing, so a test runs it in a scratch repository. */
export function applyMutant({ root, file, id, force = false, mutants }) {
  const abs = join(root, file);
  if (!existsSync(abs)) return { code: 2, out: [], err: ['no such file: ' + file] };
  /* A backup that is there holds the ORIGINAL of an earlier apply. A second apply would write the
     first mutant over it, and `--revert` would then restore a mutant. `--force` does not open this. */
  if (existsSync(abs + BACKUP_SUFFIX)) {
    return {
      code: 2,
      out: [],
      err: [`refusing: ${file}${BACKUP_SUFFIX} is there, so a mutant is applied to ${file} now.\nA second apply would put that mutant in the backup. Run --revert first. --force does not change this.`]
    };
  }
  const state = dirtyState(file, root);
  if (state.startsWith('unknown') && !force) {
    return {
      code: 2,
      out: [],
      err: [`refusing: git cannot say whether ${file} has uncommitted changes (${state}).\nA mutant written over real edits is unrecoverable from the backup. Fix git first, or pass --force.`]
    };
  }
  if (state === 'dirty' && !force) {
    return {
      code: 2,
      out: [],
      err: [`refusing: ${file} already has uncommitted changes.\nA mutant written over real edits is unrecoverable from the backup. Commit or stash first, or pass --force.`]
    };
  }
  const mu = mutants(file).find((m) => m.id === id);
  if (!mu) return { code: 2, out: [], err: ['no mutant with id ' + id + ' in ' + file + ' — run --list'] };
  /* `mutated` is the FULL line the sweep tested, with its indentation and its line end. `after` is a
     display field that the generator cuts at 100 characters (`mutate.mjs`, `mutantsFor`): a line built
     from it does not parse, each gate fails, and the reader concludes that the suite kills the mutant.
     So a record with no `mutated` is refused, and `after` is never the fallback. */
  if (typeof mu.mutated !== 'string') {
    return {
      code: 2,
      out: [],
      err: [`refusing: mutant ${id} has no \`mutated\` line, so the full line the sweep tested is not known.\nThe \`after\` field is cut at 100 characters and is never written to a file.`]
    };
  }
  const orig = readFileSync(abs);
  const lines = orig.toString('utf8').split('\n');
  const idx = mu.line - 1;
  const was = lines[idx];
  lines[idx] = mu.mutated;
  const next = Buffer.from(lines.join('\n'), 'utf8');
  writeFileSync(abs + BACKUP_SUFFIX, orig);
  writeFileSync(abs + HASH_SUFFIX, sha256(next) + '\n');
  writeFileSync(abs, next);
  return {
    code: 0,
    out: [
      `applied ${mu.id}   [${mu.op}]  ${file}:${mu.line}`,
      `  -  ${was.trim()}`,
      `  +  ${lines[idx].trim()}`,
      `\nbackup: ${file}${BACKUP_SUFFIX}`,
      'run a scoped gate, then:  node tools/mutate-triage.mjs --revert'
    ],
    err: []
  };
}

/* ── --report: the reader ───────────────────────────────────────────────────────────────────────
   `mutate.mjs --json` emits NDJSON — ONE OBJECT PER FILE, not a wrapper with a `files` array. The
   first version of this reader assumed the wrapper shape and reported "no survivors" on a run
   carrying 34 of them: a triage tool that silently finds nothing is worse than one that errors,
   because "nothing to triage" reads like good news. Accept both shapes.

   Three counts go with the records, because each one is a file the report did NOT measure:
     `unparsed`       a line that starts as an object and does not parse (a sweep stopped mid-write);
     `errorRecords`   a record that holds `error`;
     `noSurvivorsKey` a record with no `survivors` list (a dry run has none).
   `measured` is the rest. "No survivors" is true only when `measured` > 0 and the three are 0. */
export function readRun(raw) {
  const files = [];
  let unparsed = 0;
  for (const line of String(raw).split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(t);
    } catch {
      unparsed++;
      continue;
    }
    if (Array.isArray(o.files)) files.push(...o.files);
    else if (Array.isArray(o.results)) files.push(...o.results);
    else if (o.file) files.push(o);
  }
  const errorRecords = files.filter((f) => f.error).length;
  const noSurvivorsKey = files.filter((f) => !f.error && !Array.isArray(f.survivors)).length;
  return { files, unparsed, errorRecords, noSurvivorsKey, measured: files.length - errorRecords - noSurvivorsKey };
}

export function reportRun(raw, { root, json = false, name = 'that file' } = {}) {
  const run = readRun(raw);
  const { files, unparsed, errorRecords, noSurvivorsKey, measured } = run;
  if (!files.length && !unparsed) return { code: 2, out: [], err: ['--report: no per-file records found in ' + name + ' — expected NDJSON from `mutate.mjs --json`'] };
  const rows = [];
  for (const f of files) {
    const surv = !f.error && Array.isArray(f.survivors) ? f.survivors : [];
    if (!surv.length) continue;
    const abs = join(root, f.file);
    const src = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
    const { of, excluded, pct } = killRate(f);
    rows.push({ file: f.file, killed: f.killed, tested: f.tested, measured: of, excluded, killPct: pct, line: rateLine(f.file, f), groups: groupSurvivors(surv, src) });
  }
  const err = [];
  if (unparsed) err.push(`⚠ ${unparsed} line(s) of ${name} did not parse, so the file(s) on them are not in this report. A sweep that stopped in the middle of a write leaves such a line.`);
  if (errorRecords) err.push(`⚠ ${errorRecords} record(s) hold an error and were not measured.`);
  if (noSurvivorsKey) err.push(`⚠ ${noSurvivorsKey} record(s) have no \`survivors\` list and were not measured. A dry run writes such records.`);
  const unread = unparsed + errorRecords + noSurvivorsKey;
  /* With no survivor to show, the report is a verdict on the run. It is "clean" only when one file or
     more was measured and nothing was left unread. If not, it could not look: exit 2. */
  const blind = !rows.length && (unread > 0 || measured === 0);
  if (json) return { code: blind ? 2 : 0, out: [JSON.stringify({ files: rows, measuredFiles: measured, unparsedLines: unparsed, errorRecords, noSurvivorsKey }, null, 2)], err };
  if (blind) return { code: 2, out: [], err: [...err, `--report: no survivor is listed, and that is not a clean run: ${measured} file(s) measured, ${unread} line(s) or record(s) not read.`] };
  if (!rows.length) return { code: 0, out: [`No survivors in that run — nothing to triage (${measured} file(s) measured).`], err };
  const out = ['\nSURVIVOR TRIAGE — where the suite cannot see a change, grouped by function\n'];
  for (const r of rows) {
    out.push(r.line);
    for (const g of r.groups) {
      out.push(`   ${String(g.n).padStart(3)} survivor(s)  ${g.fn}  (from L${g.firstLine})`);
      out.push(`        ops: ${g.ops.map(([o, c]) => o + '×' + c).join(', ')}`);
      for (const it of g.items.slice(0, 2)) out.push(`        L${it.line}  ${String(it.before).slice(0, 88)}`);
      if (g.items.length > 2) out.push(`        …${g.items.length - 2} more`);
    }
    const top = r.groups[0];
    if (top) {
      const all = r.groups.reduce((a, g) => a + g.n, 0);
      out.push(`\n   → start with ${top.fn}: ${top.n} of ${all} survivors (${((top.n / all) * 100).toFixed(0)}%) live there.`);
    }
    out.push('');
  }
  return { code: 0, out, err };
}

/* ── the command line, as a function ────────────────────────────────────────────────────────────
   `main` returns the exit code and prints through `log` / `warn`. `root` and `mutants` are for the
   selftest only: it runs the same branches in a scratch repository, where the real generator cannot
   reach (`mutate.mjs` reads its own checkout). The CLI entry passes neither. */
export function main(argv, deps = {}) {
  const log = deps.log || ((s) => console.log(s));
  const warn = deps.warn || ((s) => console.error(s));
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  const has = (k) => argv.includes(k);
  const FILE = opt('--file', null);
  const JSON_OUT = has('--json');
  const show = (r) => {
    for (const s of r.out) log(s);
    for (const s of r.err) warn(s);
    return r.code;
  };

  if (has('--selftest')) return selftest();

  if (has('--revert')) {
    const root = deps.root || writeRootOrDie(import.meta.url);
    const { reverted, orphaned, changed } = revertAll(root, { force: has('--force') });
    for (const f of reverted) log('  reverted ' + f);
    for (const f of orphaned) warn('  ⛔ kept ' + f + BACKUP_SUFFIX + ': its source file is not in this tree. Check out the branch that has it, then revert again.');
    for (const c of changed) {
      if (c.why === 'edited')
        warn(
          `  ⛔ kept ${c.file}${BACKUP_SUFFIX}: ${c.file} is not the file that --apply wrote, so it holds a later edit. The backup would write over that edit. Compare the two, then pass --force to restore the backup.`
        );
      else
        warn(`  ⛔ kept ${c.file}${BACKUP_SUFFIX}: no hash file is beside it, so nothing says that ${c.file} is still the applied mutant. Compare the two, then pass --force to restore the backup.`);
    }
    if (reverted.length) log(reverted.length + ' file(s) restored from backup.');
    else if (!orphaned.length && !changed.length) log('nothing to revert (no ' + BACKUP_SUFFIX + ' found).');
    return orphaned.length || changed.length ? 2 : 0;
  }

  if (has('--report')) {
    const runPath = opt('--report', null);
    if (!runPath || !existsSync(runPath)) {
      warn('usage: --report <mutate.mjs --json output>');
      return 2;
    }
    return show(reportRun(readFileSync(runPath, 'utf8'), { root: deps.root || SELF_ROOT, json: JSON_OUT, name: runPath }));
  }

  if (!FILE) {
    warn('usage: --file <f> --list | --file <f> --apply <id> | --revert | --report <run.json>');
    return 2;
  }

  if (has('--apply')) {
    const root = deps.root || writeRootOrDie(import.meta.url);
    return show(applyMutant({ root, file: FILE, id: opt('--apply', null), force: has('--force'), mutants: deps.mutants || ((f) => enumerate(f, root)) }));
  }

  // default: --list
  const ms = (deps.mutants || enumerate)(FILE);
  if (JSON_OUT) {
    log(JSON.stringify({ file: FILE, generated: ms.length, mutants: ms }, null, 2));
    return 0;
  }
  log(`\n${FILE} — ${ms.length} mutant(s), none tested (enumeration only)\n`);
  const root = deps.root || SELF_ROOT;
  const src = existsSync(join(root, FILE)) ? readFileSync(join(root, FILE), 'utf8') : '';
  const lines = src.split('\n');
  for (const m of ms) log(`  ${m.id.padEnd(24)} [${m.op.padEnd(14)}] ${enclosingFn(lines, m.line).padEnd(22)} ${m.before.slice(0, 60)}`);
  log(`\napply one:  node tools/mutate-triage.mjs --file ${FILE} --apply <id>`);
  return 0;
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
      writeFileSync(join(T, f + HASH_SUFFIX), sha256(Buffer.from('mutant')) + '\n');
    }
    writeFileSync(join(T, 'gone.js' + BACKUP_SUFFIX), 'original');
    git('add', '.gitignore', 'tracked.js');
    const got = revertAll(T);
    ck('a backup beside an untracked source is restored', got.reverted, ['sub/left the index.js', 'tracked.js']);
    ck('...with the original bytes', readFileSync(join(T, 'sub/left the index.js'), 'utf8'), 'original');
    ck('a backup with no source is named and kept', [got.orphaned, existsSync(join(T, 'gone.js' + BACKUP_SUFFIX)), existsSync(join(T, 'gone.js'))], [['gone.js'], true, false]);
    ck('a second revert finds only that one', revertAll(T), { reverted: [], orphaned: ['gone.js'], changed: [] });
    ck('...and the hash file leaves with its backup', existsSync(join(T, 'tracked.js' + HASH_SUFFIX)), false);

    /* THE COMMAND LEGS (board #26790, Tern #26799). Each one runs `main` with an argument list in this
       scratch repository. The generator is injected in the shape `mutate.mjs --dry-run --json` gives:
       `after` cut at 100 characters, `mutated` the full line. The last leg holds that shape against
       the real generator. */
    rmSync(join(T, 'gone.js' + BACKUP_SUFFIX)); // the orphan of the legs above would make each revert below exit 2
    const LONG = '  const flag = alphaValue > betaValue ? gammaValue + deltaValue + alphaValue + betaValue + gammaValue + deltaValue + alphaValue : betaValue;';
    const longSrc = 'function pick(alphaValue, betaValue, gammaValue, deltaValue) {\n' + LONG + '\n  return flag;\n}\n';
    const crlfSrc = 'function f(a) {\r\n  return a > 0 ? a : 0;\r\n}\r\nmodule.exports = { f };\r\n';
    writeFileSync(join(T, 'long.js'), longSrc);
    writeFileSync(join(T, 'crlf.js'), crlfSrc);
    git('add', 'long.js', 'crlf.js');
    git('commit', '-q', '-m', 'made-up sources');
    const gen = (file) =>
      readFileSync(join(T, file), 'utf8')
        .split('\n')
        .map((L, i) => ({ L, line: i + 1 }))
        .filter((x) => x.L.includes(' > '))
        .map((x, i) => {
          const mutated = x.L.replace(' > ', ' >= ');
          return { id: file + ':' + x.line + ':' + i, line: x.line, op: 'cmp > → >=', before: x.L.trim().slice(0, 100), after: mutated.trim().slice(0, 100), mutated };
        });
    const run = (argv, mutants = gen) => {
      const out = [];
      const err = [];
      const code = main(argv, { root: T, mutants, log: (s) => out.push(s), warn: (s) => err.push(s) });
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    const read = (f) => readFileSync(join(T, f), 'utf8');

    // MT-1: the full line, not the 100 characters of `after`.
    ck('the made-up line is longer than the cut', [LONG.trim().length > 100, gen('long.js')[0].after.length], [true, 100]);
    ck(
      '--apply with no `mutated` refuses and writes nothing',
      [run(['--file', 'long.js', '--apply', 'long.js:2:0'], (f) => gen(f).map(({ mutated, ...m }) => m)).code, read('long.js') === longSrc, existsSync(join(T, 'long.js' + BACKUP_SUFFIX))],
      [2, true, false]
    );
    const a1 = run(['--file', 'long.js', '--apply', 'long.js:2:0']);
    ck('--apply writes the full mutated line', [a1.code, read('long.js').split('\n')[1]], [0, LONG.replace(' > ', ' >= ')]);
    ck(
      '...and each other line keeps its bytes',
      read('long.js')
        .split('\n')
        .filter((_, i) => i !== 1),
      longSrc.split('\n').filter((_, i) => i !== 1)
    );
    // The CR leg: `mutated` is not trimmed, so the line end stays.
    const a2 = run(['--file', 'crlf.js', '--apply', 'crlf.js:2:0']);
    ck(
      'a CRLF file keeps the CR on the mutated line',
      [
        a2.code,
        read('crlf.js')
          .split('\n')
          .filter((l) => l.endsWith('\r')).length,
        read('crlf.js').includes(' >= ')
      ],
      [0, 4, true]
    );

    // MT-2: no second apply over a backup, with --force also.
    const a3 = run(['--file', 'long.js', '--apply', 'long.js:2:0', '--force']);
    ck('a second --apply --force refuses while the backup is there', [a3.code, /Run --revert first/.test(a3.err)], [2, true]);
    ck('...and the backup is still the committed file', read('long.js' + BACKUP_SUFFIX), longSrc);

    // MT-3: revert restores the applied mutant, and refuses a source with a later edit.
    const r1 = run(['--revert']);
    ck('--revert restores both files to their bytes', [r1.code, read('long.js') === longSrc, read('crlf.js') === crlfSrc, existsSync(join(T, 'long.js' + HASH_SUFFIX))], [0, true, true, false]);
    run(['--file', 'long.js', '--apply', 'long.js:2:0']);
    const edited = longSrc + '// a later edit\n';
    writeFileSync(join(T, 'long.js'), edited);
    const r2 = run(['--revert']);
    ck(
      '--revert refuses a source with a later edit and names it',
      [r2.code, read('long.js') === edited, existsSync(join(T, 'long.js' + BACKUP_SUFFIX)), /kept long\.js\.mutate-triage-backup: long\.js is not the file/.test(r2.err), /restored/.test(r2.out)],
      [2, true, true, true, false]
    );
    rmSync(join(T, 'long.js' + HASH_SUFFIX));
    const r3 = run(['--revert']);
    ck(
      '...and a backup with no hash file is kept too, for its own reason',
      [r3.code, read('long.js') === edited, /no hash file is beside it/.test(r3.err), /later edit/.test(r3.err)],
      [2, true, true, false]
    );
    ck('--revert --force restores the backup', [run(['--revert', '--force']).code, read('long.js') === longSrc], [0, true]);

    // MT-4 and MT-5: the report counts what it did not read.
    const full = JSON.stringify({ file: 'long.js', killed: 1, tested: 2, invalid: 0, survivors: [{ line: 2, op: 'cmp > → >=', before: LONG.trim().slice(0, 100), after: 'x' }] });
    const report = (text, ...more) => {
      writeFileSync(join(T, 'run.ndjson'), text);
      return run(['--report', join(T, 'run.ndjson'), ...more]);
    };
    const p1 = report(full + '\n' + '{"file":"other.js","killed":0,"tested":9,"survivors":[{"line":1,"op":"c');
    ck('a cut record is counted and named, and the full one is reported', [p1.code, /1 line\(s\) of .* did not parse/.test(p1.err), /1 survivor\(s\) {2}pick/.test(p1.out)], [0, true, true]);
    ck('...in the JSON form too', JSON.parse(report(full + '\n{"file":"other.js","surv', '--json').out).unparsedLines, 1);
    const p2 = report('{"file":"a.js","error":"not found"}\n');
    ck('a run of error records only is not a clean run', [p2.code, /No survivors/.test(p2.out + p2.err), /1 record\(s\) hold an error/.test(p2.err)], [2, false, true]);
    const p3 = report(JSON.stringify({ dryRun: true, files: [{ file: 'a.js', generated: 3, mutants: [] }] }) + '\n');
    ck('a record with no survivors list is not a clean run', [p3.code, /No survivors/.test(p3.out + p3.err), /1 record\(s\) have no `survivors` list/.test(p3.err)], [2, false, true]);
    const clean = JSON.stringify({ file: 'a.js', killed: 4, tested: 4, invalid: 0, survivors: [] });
    ck('a clean file beside an error record is not a clean run', report(clean + '\n{"file":"b.js","error":"x"}\n').code, 2);
    ck('a cut line alone is not a clean run', [report('{"file":"a.js","surv').code, report(clean + '\n{"file":"b.js","surv').code], [2, 2]);
    const p4 = report(clean + '\n');
    ck('CONTROL: one measured file with no survivor is a clean run', [p4.code, p4.out, p4.err], [0, 'No survivors in that run — nothing to triage (1 file(s) measured).', '']);
    ck('CONTROL: a file with no record is still refused', report('not a record\n').code, 2);

    // The fixture above against the real generator: each of its mutants has the full line.
    const real = enumerate('tools/mutate-recover.mjs');
    ck(
      'the real generator gives `mutated` for each mutant',
      [real.length > 0, real.filter((m) => typeof m.mutated !== 'string').length, real.filter((m) => m.mutated.trim().slice(0, 100) !== m.after).length],
      [true, 0, 0]
    );
  } finally {
    rmSync(T, { recursive: true, force: true });
  }
  console.log(fail ? `selftest: ${fail} FAILED` : `selftest: all ${pass} selftests passed`);
  return fail ? 1 : 0;
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) process.exit(main(process.argv.slice(2)));
