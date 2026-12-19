// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/defect-bench.mjs — the frozen benchmark of past defects, built

       node tools/defect-bench.mjs                      # enumerate, classify, write the set (the default)
       node tools/defect-bench.mjs --prove 8            # …and prove up to 8 more candidates
       node tools/defect-bench.mjs --prove 200 --reprove   # discard the proof cache and run it again
       node tools/defect-bench.mjs --json               # the verdict alone
       node tools/defect-bench.mjs --selftest
       node tools/defect-bench.mjs --verdict-sample

   Brief: `briefs/DEFECT-BENCHMARK-2026-10-12-BRIEF.md`. The tasks are defects this repo already
   found and fixed, so nobody writes a task by hand and nobody grades a model on a puzzle the fleet
   never met.

   ── THE POPULATION IS THE STATE CELL, NOT THE LINE ──────────────────────────────────────────────
   A closed residue row is one whose STATE cell reads exactly `fixed #N`. The brief's §population
   counted 367 closed rows and 295 fix PRs; a line-wide `fixed #\d+` match gives that number and it
   over-counts, because a row still OPEN can quote another row's closure in its defect or evidence
   text. Measured 2026-10-12 on 569 rows: 344 rows and 275 PRs by the state cell, 372 rows and 296
   PRs line-wide. The state cell is the field `docs-ledger` check8b validates, so it is the one with
   a gate behind it.

   ── THE ORACLE IS A SET OF TEST IDS, NOT A FILE'S EXIT CODE ─────────────────────────────────────
   A task is valid only when named tests FAIL on the parent commit and PASS on the fix commit. Both
   halves are run here, from `git archive` extracts rather than a checkout: a worktree would register
   in the shared repo and a `git checkout` would step on another session's tree (CLAUDE.md §👥.2).

   The first version of this tool graded the whole test FILE and threw away 38 of 91 proven-eligible
   candidates as `no-pass-at-fix`. Measured 2026-10-12: 19 of those 38 showed the SAME ~31 failures
   at the parent and at the fix, and the other 19 failed on tests that assert a property of the
   surrounding repository — a git-tracked file mode, a shebang on a root script, a module outside
   `capture-host/`. None of that is the task; all of it is what a bare extract cannot carry. So the
   oracle is the DIFFERENCE between the two id sets, and the background is counted and published
   beside each task instead of deciding it.

   `pytest`'s exit code still separates two things prose confuses:
     · 1 — tests FAILED and pytest named them. The ids that fail at the parent and not at the fix
           are the task; ids failing at both ends are background.
     · 2 — collection ERRORED, so pytest named no id. The fix's test cannot even import against the
           parent's source, which is a real task with the whole file as its grade — kept, with
           `granularity: 'file'`, and only when the file is green at the fix.
     · 0 — the file passes on the parent already. The fix changed no behaviour the test can see
           (a comment, a doc, a rename), so there is nothing to solve. Excluded.

   Every proven pair is then re-run on the ids ALONE at both commits. A test that fails only inside
   its file is order-dependent, and grading a solver on it would score the order rather than the fix.

   ── A CACHED PROOF IS SOMEBODY ELSE'S RUN, AND THE STATUS SAYS SO ──────────────────────────────
   `--prove` defaults to 0, so the DEFAULT build runs no pytest at all and every included task rests
   on a proof an earlier invocation recorded. Main counted all of them as caught. Measured
   2026-12-08 on `b54a8d785` with a cache covering every candidate: `PASS`, `population.checked` 97,
   `producedBy.commit` today's HEAD, and 0 proof lines printed — no pytest process in that invocation
   touched any of the 97. Every proof in the shipped set is dated 2026-10-13 and carries no commit.

   So each proof now records the `provenCommit` and the `oracleId` it was derived under, and
   `proofStanding` reads one of five answers per task. PASS needs every included task at
   `this-commit`; a reused proof reads SHORTFALL — the set is valid as of another commit and this run
   did not re-derive it. The cache stays, because the sweep costs ~13 min over 145 candidates and
   nothing here re-pays it silently; what changes is the status over proofs this code never ran.

   `oracleId` hashes the proving CLOSURE (`extract`, `runPytest`, `failingIds`, `failToPass`,
   `proveTask`) through `Function.prototype.toString`, not the file: a comment in this header must
   not discard 145 proofs, and a module-scope self-read would join the flag-exit census.

   ── ONE ORACLE LANE IS IMPLEMENTED, AND THE REST ARE NAMED EXCLUSIONS ───────────────────────────
   `capture-host/tests/test_*.py` runs as `python3 -m pytest -q <files>` inside the extract, in about
   a second for most files. The JS lanes are excluded BY NAME rather than silently: `tests/dex-tests.js`
   is one shared file behind a 755-group runner, so its narrowest check is a group filter this tool
   cannot derive from a diff yet (`oracle-shared-suite`), and a `tests/*.mjs` oracle needs the whole
   tree plus `node_modules` in the extract (`oracle-js-tree`). An unimplemented lane that reports
   itself is a measurement; one that drops out of the count is the §🧾 "examined nothing" failure.

   ── THE SPLIT IS STATED BEFORE ANYTHING IS SCORED ───────────────────────────────────────────────
   `sha256(row key)[0:8]` as an integer: even → `dev`, odd → `heldout`. It depends on the key alone,
   so it is stable across rebuilds and across anyone who recomputes it, and no tuning pass can move a
   task between halves by changing the tool. Nobody tunes a hook, a skill or a prompt against the
   held-out half.
   ── THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`) ──────────────────────────
   A build writes the tracked benchmark `audits/DEFECT-BENCHMARK.json`, which `defect-bench-solve` and
   `residue-citations` read. A run launched from another worktree would write the set into a tree no
   PR of this unit carries. It resolves the write tree through `writeRootOrDie` at the write site.

   ── THE JUDGE READING (§6 of the same brief) ─────────────────────────────────────────────────────
   A build reads the residue rows and the history of the tree it resolves, and its verdict speaks for
   both. The write refusal came after the proof sweep, so a run from another worktree paid for the sweep
   first. The build now refuses with exit 2 before it reads a row. `--selftest` and `--verdict-sample`
   examine no tree and keep their reach.
   ════════════════════════════════════════════════════════════════════════ */
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
/* ⚠️ THE CELL READER IS `residue-ids.mjs`'s, NOT A SECOND COPY OF IT — the same reason `rebase-safe.mjs`
   imports `parseRows` rather than re-deriving a row. A bare pipe split is escape-BLIND, and the row
   contract mandates the escape, so `closedRows` below used to shift its cells on any row quoting a
   regex or an alternation: `c[5]` then held part of the evidence, the `fixed #N` match failed, and the
   row left this benchmark's population in silence. Measured 2026-10-20: 30 of the ledger's 543 closed
   rows carried that escape. */
import { splitRowCells } from './residue-ids.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';
import { exitFor } from './verdict-exit.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
let ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DEFAULT = 'audits/DEFECT-BENCHMARK.json';
const SCHEMA = 'tepna.defect-bench/1';
const SPLIT_RULE = 'sha256(key)[0:8] as int — even → dev, odd → heldout';
const PYTEST_TIMEOUT_MS = 300000;

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const git = (args, cwd) => {
  const r = spawnSync('git', args, { cwd: cwd || ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error('git ' + args.slice(0, 2).join(' ') + ' failed: ' + String(r.stderr || '').slice(0, 200));
  return r.stdout;
};

/* ── 1 · THE ROWS ────────────────────────────────────────────────────────────────────────────────── */
export function closedRows(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.startsWith('| 20')) continue;
    const c = splitRowCells(line)
      .slice(1, 7)
      .map((s) => s.trim());
    if (c.length < 6) continue;
    const m = /^fixed #(\d+)$/.exec(c[5]);
    if (!m) continue;
    out.push({ key: c[0], logged: c[1], source: c[2], defect: c[3], evidence: c[4], pr: Number(m[1]) });
  }
  return out;
}

/* The over-count the brief's population carries, measured rather than asserted. */
export function lineWideRows(text) {
  return String(text)
    .split('\n')
    .filter((l) => l.startsWith('| 20') && /fixed #\d+/.test(l)).length;
}

export function half(key) {
  return parseInt(createHash('sha256').update(String(key)).digest('hex').slice(0, 8), 16) % 2 === 0 ? 'dev' : 'heldout';
}

/* ── 2 · THE FIX COMMIT ──────────────────────────────────────────────────────────────────────────── */
export function prIndex(logText) {
  const by = new Map();
  for (const line of String(logText).split('\n')) {
    if (!line) continue;
    const i = line.indexOf('\0');
    if (i < 0) continue;
    const sha = line.slice(0, i);
    const m = /\(#(\d+)\)$/.exec(line.slice(i + 1).trim());
    if (!m) continue;
    const n = Number(m[1]);
    by.set(n, (by.get(n) || []).concat(sha));
  }
  return by;
}

const PYTEST_RE = /^capture-host\/tests\/test_[a-z0-9_]+\.py$/;

export function oracleFor(files) {
  const py = files.filter((f) => PYTEST_RE.test(f));
  if (py.length) return { kind: 'capture-host-pytest', testFiles: py };
  if (files.includes('tests/dex-tests.js')) return { kind: 'oracle-shared-suite', testFiles: ['tests/dex-tests.js'] };
  const mjs = files.filter((f) => /^tests\/.+\.(mjs|js)$/.test(f));
  if (mjs.length) return { kind: 'oracle-js-tree', testFiles: mjs };
  const other = files.filter((f) => f.startsWith('tests/') || f.startsWith('capture-host/tests/'));
  if (other.length) return { kind: 'oracle-other-test-path', testFiles: other };
  return { kind: 'no-test-in-fix', testFiles: [] };
}

/* ── 2b · THE ORACLE IS AN ARGV ARRAY, AND `cmd` IS ITS HUMAN VIEW ────────────────────────────────
   A pytest id carries its parameters, and a parametrized id legally holds spaces and quotes
   (`test_absence_never_a_sha[echo '']`). Joining such ids with a space reads fine and runs WRONG:
   a shell splits `[classify:an absent mutant was REFUTED]` into paths nobody has, pytest exits 4
   over zero tests, and a runner that executes the string grades a solver on a test that never ran —
   §4b's "success reported about something never examined" in its sharpest form. Measured 2026-10-12:
   4 of the 97 tasks carry an id with a space. The proof sweep ran argv, so the proofs are sound and
   only the stored string misled.

   So `oracle.ids` is what a runner executes, and `oracle.cmd` is that same list quoted for a paste.
   `cmdIds` reads the ids back out, and the selftest holds the two to each other over every task. */
const SH_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

export function shQuote(word) {
  const s = String(word);
  if (s !== '' && SH_SAFE.test(s)) return s;
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/* The POSIX-sh subset a quoted argv needs: single quotes, double quotes, and a backslash escape.
   `'a'\''b'` is one word `a'b`, which is how `shQuote` writes an id holding an apostrophe. */
export function shSplit(line) {
  const out = [];
  let cur = '';
  let open = false;
  let mode = '';
  for (let i = 0; i < String(line).length; i++) {
    const c = line[i];
    if (mode === "'") {
      if (c === "'") mode = '';
      else cur += c;
      continue;
    }
    if (mode === '"') {
      if (c === '"') mode = '';
      else if (c === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) cur += line[++i];
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      mode = c;
      open = true;
      continue;
    }
    if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      open = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (cur !== '' || open) out.push(cur);
      cur = '';
      open = false;
      continue;
    }
    cur += c;
  }
  if (cur !== '' || open) out.push(cur);
  return out;
}

const CMD_HEAD = ['python3', '-m', 'pytest', '-q'];

export function oracleCmd(ids) {
  return CMD_HEAD.concat(ids.map(shQuote)).join(' ');
}

/* The ids a `cmd` would actually run, or null when it is not one of ours. A caller that gets null
   has a command this tool did not write and must not guess at. */
export function cmdIds(cmd) {
  const words = shSplit(cmd);
  for (let i = 0; i < CMD_HEAD.length; i++) if (words[i] !== CMD_HEAD[i]) return null;
  return words.slice(CMD_HEAD.length);
}

/* ── 3 · THE PROOF — fail on the parent, pass on the fix ─────────────────────────────────────────── */
function extract(sha, paths, dir) {
  mkdirSync(dir, { recursive: true });
  const ar = spawnSync('git', ['archive', sha].concat(paths), { cwd: ROOT, maxBuffer: 1 << 30 });
  if (ar.status !== 0) throw new Error('git archive ' + sha + ' failed');
  const tar = spawnSync('tar', ['-x', '-C', dir], { input: ar.stdout, maxBuffer: 1 << 30 });
  if (tar.status !== 0) throw new Error('tar -x failed for ' + sha);
}

/* The short summary pytest prints under `-q` is the machine-readable half of the run: one
   `FAILED <id>` or `ERROR <id>` line per failure. Parsed here rather than tailed, because the tail
   holds three lines and a file can fail thirty (§4b). */
export function failingIds(stdout) {
  const seen = new Set();
  for (const line of String(stdout).split('\n')) {
    /* NOT `\S+`: a parametrized id carries its parameters, and a parameter carries spaces —
       `test_an_unusable_version_report_is_absence_never_a_sha[echo '']`. Cut at pytest's own ` - `
       separator instead, which is what divides the id from the message. A `\S+` cut selected
       `…_a_sha[echo` and pytest answered "no tests ran", which read as a task that does not
       reproduce (4 tasks, measured 2026-10-12). */
    const m = /^(?:FAILED|ERROR) (.+?)(?: - .*)?$/.exec(line);
    if (m) seen.add(m[1]);
  }
  return [...seen];
}

/* The oracle is the DIFFERENCE, not the file: the ids that fail on the parent and do not fail on the
   fix. An id failing at both ends is background — a test the bare extract cannot satisfy at either
   commit (one that reads a git-tracked file mode, or a path outside `capture-host/`) — and counting
   it against the task would throw the task away for a property of this harness. */
export function failToPass(parentIds, fixIds) {
  const f = new Set(fixIds);
  return parentIds.filter((id) => !f.has(id));
}

/* ⚠ A GREEN PYTEST RUN CAN HAVE EXECUTED NO TEST BODY. `pytest -q` exits 0 when every selected test
   SKIPS, and `failingIds` reads `FAILED`/`ERROR` lines only, so the id set is empty either way.
   Measured 2026-12-08: `pytest -q 'test_s.py::test_a'` over one `@pytest.mark.skip` test prints
   `1 skipped in 0.00s` and exits **0**. An oracle accepted on that run is the §4b family — success
   reported about something never examined. The counts come from pytest's own summary line, which is
   the one line of the tail that carries ` in <n>s`. */
export function summaryCounts(stdout) {
  const lines = String(stdout)
    .split('\n')
    .filter((l) => /\bin \d+(?:\.\d+)?s\b/.test(l));
  const last = lines.length ? lines[lines.length - 1].trim() : '';
  const c = { passed: 0, skipped: 0, failed: 0, error: 0, summary: last || null };
  for (const m of last.matchAll(/(\d+) (passed|skipped|failed|errors?)\b/g)) c[m[2].startsWith('error') ? 'error' : m[2]] += Number(m[1]);
  return c;
}

function runPytest(dir, targets) {
  const r = spawnSync('python3', ['-m', 'pytest', '-q', '-p', 'no:cacheprovider'].concat(targets.map((f) => f.replace(/^capture-host\//, ''))), {
    cwd: join(dir, 'capture-host'),
    encoding: 'utf8',
    timeout: PYTEST_TIMEOUT_MS,
    maxBuffer: 1 << 26
  });
  /* The CODE, read before any pipe (§4b): a `| tail` here would report tail's exit and the verdict
     would describe nothing. `null` is the timeout — spawnSync kills and leaves status null. */
  const stdout = String(r.stdout || '');
  return {
    code: r.status,
    timedOut: r.status === null,
    ids: r.status === null ? [] : failingIds(stdout),
    counts: summaryCounts(stdout),
    tail: stdout.trim().split('\n').slice(-3).join(' | ')
  };
}

export function proveTask(task, { keep } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'defect-bench-'));
  const fail = (reason, atParent, atFix, extra) => ({ ok: false, reason, atParent: atParent || null, atFix: atFix || null, ...(extra || {}) });
  try {
    const parentDir = join(base, 'parent');
    const fixDir = join(base, 'fix');
    extract(task.parentCommit, ['capture-host'], parentDir);
    extract(task.fixCommit, ['capture-host'], fixDir);
    /* The fix's TEST files on the parent's SOURCE — the task as a solver meets it. */
    extract(task.fixCommit, task.testFiles, parentDir);
    const atParent = runPytest(parentDir, task.testFiles);
    if (atParent.timedOut) return fail('oracle-timeout-at-parent', atParent, null);
    if (atParent.code === 0) return fail('no-fail-at-parent', atParent, null);
    if (atParent.code !== 1 && atParent.code !== 2) return fail('parent-run-error', atParent, null);
    const atFix = runPytest(fixDir, task.testFiles);
    if (atFix.timedOut) return fail('oracle-timeout-at-fix', atParent, atFix);

    /* Collection ERRORED on the parent, so pytest named no ids and the file itself is the oracle:
       the fix's test cannot even import against the parent's source. A solver's job then includes
       making it importable, and the grade is the whole file green. */
    if (atParent.code === 2) {
      if (atFix.code !== 0) return fail('file-not-green-at-fix', atParent, atFix);
      /* Green AND something ran. 0 passed with exit 0 is an all-skipped file. */
      if (atFix.counts.passed === 0) return fail('file-not-executed-at-fix', atParent, atFix);
      return {
        ok: true,
        reason: null,
        atParent,
        atFix,
        granularity: 'file',
        failToPass: task.testFiles.map((f) => f.replace(/^capture-host\//, '')),
        backgroundAtParent: 0,
        at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
      };
    }

    const ids = failToPass(atParent.ids, atFix.ids);
    const background = atParent.ids.length - ids.length;
    if (!ids.length) return fail('no-pass-at-fix', atParent, atFix, { backgroundAtParent: background });

    /* The pair re-run on the ids ALONE. A test that only fails inside its file is order-dependent,
       and grading a solver on it would score the order rather than the fix. */
    const isoFix = runPytest(fixDir, ids);
    if (isoFix.timedOut) return fail('oracle-timeout-at-fix', atParent, isoFix, { backgroundAtParent: background });
    if (isoFix.code !== 0) return fail('ids-not-green-at-fix', atParent, isoFix, { backgroundAtParent: background });
    /* EVERY oracle id must have PASSED, not merely failed to fail. Each id names one concrete test,
       so a green run over `ids` reads `ids.length` passed; anything less means an id skipped and no
       assertion in it ran. Measured over the 97 shipped tasks: `passed` covers every oracle id in
       97 of 97, and 0 of 97 record a skip, so this refuses no task the set already holds. */
    if (isoFix.counts.passed < ids.length) return fail('ids-not-executed-at-fix', atParent, isoFix, { backgroundAtParent: background });
    const isoParent = runPytest(parentDir, ids);
    if (isoParent.timedOut) return fail('oracle-timeout-at-parent', isoParent, isoFix, { backgroundAtParent: background });
    if (isoParent.code === 0) return fail('ids-pass-alone-at-parent', isoParent, isoFix, { backgroundAtParent: background });
    return {
      ok: true,
      reason: null,
      atParent: isoParent,
      atFix: isoFix,
      granularity: 'ids',
      failToPass: ids,
      backgroundAtParent: background,
      at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
    };
  } finally {
    if (!keep) rmSync(base, { recursive: true, force: true });
  }
}

/* THE ORACLE'S OWN IDENTITY, read from the functions that decide a proof rather than from the file.
   A comment elsewhere in this tool must not discard 145 cached proofs, and `Function.prototype
   .toString` reads the closure itself, so no module-scope self-read joins the flag-exit census
   (`tools/flag-exit-scan.mjs`). A change inside any of these six functions moves the id, which is
   the case `--reprove` exists for. `summaryCounts` is one of them: `proveTask` refuses a run that
   executed nothing on its counts, so a change there changes which proofs stand (report 897 F1). */
export function oracleId() {
  return createHash('sha256')
    .update([extract, runPytest, failingIds, failToPass, summaryCounts, proveTask].map((f) => String(f)).join('\n'))
    .digest('hex')
    .slice(0, 12);
}

/* WHAT THIS RUN CAN VOUCH FOR, per included task. A cached proof is a `true` another invocation
   recorded, under a commit and an oracle that this run never compared against its own. Five
   standings, and only `this-commit` is a proof this code would reproduce now. */
export function proofStanding(proof, commit, oid) {
  if (!proof || !proof.ok) return 'unproven';
  if (!proof.provenCommit || !proof.oracleId) return 'unattributed';
  if (proof.oracleId !== oid) return 'oracle-moved';
  if (proof.provenCommit !== String(commit).slice(0, 12)) return 'earlier-commit';
  return 'this-commit';
}

/* ── 4 · THE BUILD ───────────────────────────────────────────────────────────────────────────────── */
function build() {
  /* The header's judge reading: the rows and the history are those of the run's own checkout. */
  ROOT = judgeRootOrDie(import.meta.url);
  const outPath = join(ROOT, opt('--out', OUT_DEFAULT));
  const proveN = Number(opt('--prove', '0')) || 0;
  const residue = readFileSync(join(ROOT, 'briefs/RESIDUE.md'), 'utf8');
  const rows = closedRows(residue);
  const allRows = residue.split('\n').filter((l) => l.startsWith('| 20')).length;
  const by = prIndex(git(['log', '--first-parent', '--format=%H%x00%s', 'HEAD']));
  const commit = git(['rev-parse', 'HEAD']).trim();

  /* THE SWEEP IS PAID ONCE. A failed proof is cached beside a passed one: without that, a re-run
     re-pays the ~6 s per excluded candidate for an answer the tool already has, and the 2026-10-12
     sweep over 138 candidates cost 13 minutes of which 10 were exclusions. `--reprove` discards the
     cache when the oracle itself changes. */
  const oid = oracleId();
  const prior = existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : null;
  const priorProof = new Map(Object.entries((prior && prior.proofs) || {}));
  if (has('--reprove')) priorProof.clear();

  const candidates = [];
  const excluded = [];
  for (const r of rows) {
    const shas = by.get(r.pr) || [];
    if (!shas.length) {
      excluded.push({ key: r.key, pr: r.pr, reason: 'no-commit-for-pr' });
      continue;
    }
    if (shas.length > 1) {
      excluded.push({ key: r.key, pr: r.pr, reason: 'ambiguous-commit-for-pr' });
      continue;
    }
    const fixCommit = shas[0];
    const files = git(['show', '--name-only', '--format=', '-m', '--first-parent', fixCommit])
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const o = oracleFor(files);
    if (o.kind !== 'capture-host-pytest') {
      excluded.push({ key: r.key, pr: r.pr, reason: o.kind });
      continue;
    }
    candidates.push({
      key: r.key,
      pr: r.pr,
      half: half(r.key),
      fixCommit: fixCommit.slice(0, 12),
      parentCommit: git(['rev-parse', fixCommit + '^'])
        .trim()
        .slice(0, 12),
      oracle: (() => {
        const ids = o.testFiles.map((f) => f.replace(/^capture-host\//, ''));
        return { kind: o.kind, ids, cmd: oracleCmd(ids) };
      })(),
      testFiles: o.testFiles,
      srcFiles: files.filter((f) => !f.startsWith('capture-host/tests/') && !f.startsWith('tests/')),
      defect: r.defect,
      evidence: r.evidence
    });
  }

  /* Cheapest first — fewest test files, then fewest changed files — so a bounded --prove run buys
     the most tasks per minute and a later run continues where this one stopped. */
  candidates.sort((a, b) => a.testFiles.length - b.testFiles.length || a.srcFiles.length - b.srcFiles.length || a.key.localeCompare(b.key));

  const tasks = [];
  const proofs = {};
  let ran = 0;
  for (const c of candidates) {
    let pr = priorProof.get(c.key);
    if (!pr) {
      if (ran >= proveN) {
        excluded.push({ key: c.key, pr: c.pr, reason: 'unproven' });
        continue;
      }
      ran++;
      const p = proveTask(c);
      pr = {
        ok: p.ok,
        reason: p.reason,
        granularity: p.granularity || null,
        failToPass: p.failToPass || null,
        backgroundAtParent: typeof p.backgroundAtParent === 'number' ? p.backgroundAtParent : null,
        atParent: p.atParent ? p.atParent.tail : null,
        atFix: p.atFix ? p.atFix.tail : null,
        fixCounts: p.atFix ? p.atFix.counts : null,
        /* The commit and the oracle this answer was derived under, so a later run states whether it
           re-derived the proof or reused one. */
        provenCommit: commit.slice(0, 12),
        oracleId: oid,
        at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
      };
      console.log(`  ${p.ok ? '✓' : '✗'} ${c.key} — ${p.ok ? (p.failToPass || []).length + ' id(s) fail-then-pass, ' + p.backgroundAtParent + ' background' : p.reason}`);
    }
    proofs[c.key] = pr;
    if (pr.ok) {
      /* The grade a solver is held to: these ids green, and the background no larger than it was. */
      const ids = pr.failToPass || c.testFiles.map((f) => f.replace(/^capture-host\//, ''));
      tasks.push({
        ...c,
        /* `idsIsolated` false says the ids-alone re-run never happened: the `file` branch returns
           before it, so the grade is the whole file and no id was individually shown to fail. */
        oracle: { ...c.oracle, granularity: pr.granularity || 'file', ids, cmd: oracleCmd(ids), idsIsolated: (pr.granularity || 'file') !== 'file' },
        failToPass: ids,
        backgroundAtParent: pr.backgroundAtParent,
        proof: pr
      });
    } else
      excluded.push({
        key: c.key,
        pr: c.pr,
        reason: pr.reason,
        backgroundAtParent: typeof pr.backgroundAtParent === 'number' ? pr.backgroundAtParent : undefined,
        atParent: pr.atParent,
        atFix: pr.atFix
      });
  }

  const set = {
    schema: SCHEMA,
    _doc: 'A frozen benchmark of past defects. Tasks are residue rows closed `fixed #N` whose fix test FAILS on the parent commit and PASSES on the fix commit. Built by tools/defect-bench.mjs; brief briefs/DEFECT-BENCHMARK-2026-10-12-BRIEF.md.',
    builtAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    commit: commit.slice(0, 12),
    splitRule: SPLIT_RULE,
    population: { residueRows: allRows, closedRows: rows.length, closedRowsLineWide: lineWideRows(residue), closedPRs: new Set(rows.map((r) => r.pr)).size, candidates: candidates.length },
    tasks,
    excluded,
    proofs
  };
  /* The write tree is the checkout the run started in; `writeRootOrDie` refuses on a disagreement. */
  const writePath = join(writeRootOrDie(import.meta.url), opt('--out', OUT_DEFAULT));
  mkdirSync(dirname(writePath), { recursive: true });
  writeFileSync(writePath, JSON.stringify(set, null, 2) + '\n');

  const v = verdictFor(set, commit, oid);
  const ok = Verdict.validate(v);
  if (!ok.ok) throw new Error('verdict invalid: ' + ok.errors.join('; '));
  if (has('--json')) console.log(JSON.stringify(v, null, 2));
  else {
    console.log(`\ndefect-bench: ${tasks.length} task(s) proven · ${excluded.length} excluded · ${candidates.length} candidate(s) over ${rows.length} closed row(s)`);
    const byReason = {};
    for (const e of excluded) byReason[e.reason] = (byReason[e.reason] || 0) + 1;
    for (const k of Object.keys(byReason).sort()) console.log(`  ${String(byReason[k]).padStart(4)}  ${k}`);
    console.log(`  split: ${tasks.filter((t) => t.half === 'dev').length} dev / ${tasks.filter((t) => t.half === 'heldout').length} heldout — ${SPLIT_RULE}`);
    console.log(`  proofs: ${ran} re-derived here · ${v.result.provenHere} vouched at this commit · ${v.result.unvouched} this run cannot vouch for · oracle ${oid}`);
    console.log(`  → ${opt('--out', OUT_DEFAULT)}`);
    console.log(JSON.stringify(v));
  }
  /* ONE MAP FOR THE CODE (`tools/verdict-exit.mjs`). UNDERPOWERED keeps main's 1: a benchmark with
     no task grades nothing, which for THIS tool is a failure and not a documented pass. */
  return exitFor(v.status, { failOn: ['UNDERPOWERED'] });
}

/* Every INCLUDED task carries a proven fail-then-pass pair. The criterion is that property and not a
   task count: a count target would be a threshold read off the data it judges (§🧾). SHORTFALL is the
   honest status while the proof sweep is incomplete — the set is valid and not yet whole. */
export function verdictFor(set, commit, oid = oracleId()) {
  const standing = set.tasks.map((t) => proofStanding(t.proof, commit, oid));
  const n = (k) => standing.filter((x) => x === k).length;
  const unproven = n('unproven');
  const pending = set.excluded.filter((e) => e.reason === 'unproven').length;
  /* THE NUMERATOR THIS RUN CAN MOVE. `unproven` alone is structurally zero, because a task enters
     `tasks` only on `pr.ok` (report 469.3), so the FAIL arm could never fire on a real build. Every
     task whose proof this code would not reproduce now counts here instead. */
  const unvouched = standing.length - n('this-commit');
  const parts = [];
  if (unproven) parts.push(unproven + ' with no proof');
  if (n('unattributed')) parts.push(n('unattributed') + ' from a proof that names no commit');
  if (n('oracle-moved')) parts.push(n('oracle-moved') + ' proven under another oracle');
  if (n('earlier-commit')) parts.push(n('earlier-commit') + ' proven at an earlier commit');
  return Verdict.make({
    gate: 'defect-bench-build',
    /* NO TASK GRADES NOTHING, whatever waits for the sweep. A pending arm ahead of this one read an
       empty set as SHORTFALL, which exits 0 (report 897 S3). */
    status: unproven > 0 ? 'FAIL' : !set.tasks.length ? 'UNDERPOWERED' : unvouched > 0 || pending > 0 ? 'SHORTFALL' : 'PASS',
    population: { checked: set.tasks.length, eligible: set.population.closedRows, excluded: set.excluded.length },
    criterion: { name: 'included_tasks_whose_proof_this_run_cannot_vouch_for', threshold: 0, unit: 'tasks', direction: 'lte' },
    result: {
      tasks: set.tasks.length,
      unproven,
      unvouched,
      provenHere: n('this-commit'),
      fromEarlierCommit: n('earlier-commit'),
      oracleMoved: n('oracle-moved'),
      unattributed: n('unattributed'),
      pendingProof: pending,
      oracleId: oid,
      candidates: set.population.candidates,
      dev: set.tasks.filter((t) => t.half === 'dev').length,
      heldout: set.tasks.filter((t) => t.half === 'heldout').length
    },
    evidence: ['tools/defect-bench.mjs', OUT_DEFAULT, 'briefs/DEFECT-BENCHMARK-2026-10-12-BRIEF.md'],
    reason:
      unproven > 0
        ? unproven + ' included task(s) carry no proof'
        : !set.tasks.length
          ? ['no task proved a fail-then-pass pair', pending ? pending + ' candidate(s) await the proof sweep' : null].filter(Boolean).join('; ')
          : unvouched > 0 || pending > 0
            ? [parts.length ? 'of ' + set.tasks.length + ' included task(s), ' + parts.join(', ') : null, pending ? pending + ' candidate(s) await the proof sweep' : null].filter(Boolean).join('; ')
            : null,
    producedBy: { tool: 'tools/defect-bench.mjs', commit: commit ? String(commit).slice(0, 12) : null }
  });
}

const DIRECT = isCliEntry(import.meta.url);

if (DIRECT && has('--verdict-sample')) {
  const v = verdictFor({ tasks: [], excluded: [], population: { closedRows: 0, candidates: 0 } }, null);
  v.status = 'NOT_RUN';
  v.result = null;
  v.reason = 'sample only — this invocation built nothing';
  v.producedBy = { tool: 'tools/defect-bench.mjs', commit: null, commitReason: 'sample only' };
  console.log(JSON.stringify(v, null, 2));
  process.exit(0);
}

if (DIRECT && has('--selftest')) {
  let bad = 0;
  let ran = 0;
  const ck = (name, got, want) => {
    ran++;
    const g = JSON.stringify(got);
    const w = JSON.stringify(want);
    if (g !== w) {
      bad++;
      console.log(`  ✗ ${name} — got ${g} want ${w}`);
    } else console.log(`  ✓ ${name}`);
  };

  /* THE POPULATION IS THE STATE CELL. The plant is the exact shape that over-counts: an OPEN row
     quoting another row's closure in its evidence text. */
  const plant = [
    '| 2026-01-01-a | 2026-01-01 | `tools/x.mjs` | d | e | fixed #11 |',
    '| 2026-01-02-b | 2026-01-02 | `tools/y.mjs` | d | the fix landed as fixed #11 | OPEN |',
    '| 2026-01-03-c | 2026-01-03 | `#9` | d | e | → `SOME-BRIEF.md` |'
  ].join('\n');
  ck(
    'only the state cell closes a row',
    closedRows(plant).map((r) => r.key),
    ['2026-01-01-a']
  );
  ck('…and the PR comes from that cell', closedRows(plant)[0].pr, 11);
  ck('a line-wide match over-counts, which is why it is reported', lineWideRows(plant), 2);

  /* THE SPLIT IS A FUNCTION OF THE KEY ALONE — stable across rebuilds and across recomputation. */
  ck('the split is stable', [half('2026-01-01-a'), half('2026-01-01-a')], [half('2026-01-01-a'), half('2026-01-01-a')]);
  ck('the split names one of two halves', ['dev', 'heldout'].includes(half('2026-09-02-respiration-fusion-no-fixture')), true);
  ck('a different key can land in the other half', new Set(['2026-01-01-a', '2026-01-02-b', '2026-01-03-c', '2026-01-04-d', '2026-01-05-e', '2026-01-06-f'].map(half)).size, 2);
  /* KNOWN ANSWERS, because the leg above compares `half(k)` with itself and passes under ANY
     deterministic rule (measured 2026-11-04: halves swapped, 35 of 35 green, every frozen task
     moved). These answers were computed outside this tool — Python `hashlib.sha256`, first 8 hex
     digits as an int, even → dev — so a changed rule reds here instead of re-splitting the set. */
  ck('the split rule reproduces answers computed outside this tool', ['2026-01-01-a', '2026-01-02-b', '2026-01-03-c', '2026-01-04-d', '2026-01-05-e', '2026-01-06-f'].map(half), [
    'heldout',
    'dev',
    'heldout',
    'dev',
    'dev',
    'dev'
  ]);

  /* THE ORACLE LANE IS NAMED, NEVER GUESSED. */
  ck('a capture-host test file is the implemented lane', oracleFor(['capture-host/capture.py', 'capture-host/tests/test_hr_strap.py']).kind, 'capture-host-pytest');
  ck('the shared suite is excluded BY NAME', oracleFor(['oxydex-dsp.js', 'tests/dex-tests.js']).kind, 'oracle-shared-suite');
  ck('a standalone js oracle is excluded BY NAME', oracleFor(['tools/a.mjs', 'tests/verify-manifest.mjs']).kind, 'oracle-js-tree');
  ck('a fix with no test is excluded BY NAME', oracleFor(['docs/a.md']).kind, 'no-test-in-fix');
  ck('a non-test path under tests/ is not an oracle lane', oracleFor(['tests/fixtures/x.json']).kind, 'oracle-other-test-path');

  /* THE ORACLE IS AN ARGV, AND `cmd` IS A VIEW OF IT. The ids are the input a runner executes. */
  ck('a plain id needs no quoting', shQuote('tests/test_a.py::test_b'), 'tests/test_a.py::test_b');
  ck('an id holding a space is quoted', shQuote('tests/test_a.py::test_b[a b]'), "'tests/test_a.py::test_b[a b]'");
  ck('an id holding an apostrophe survives the round trip', shSplit(shQuote("tests/t.py::test[echo '']")), ["tests/t.py::test[echo '']"]);
  ck('a built cmd re-parses to the ids it was built from', cmdIds(oracleCmd(['a::b[x y]', "c::d[e '']", 'e::f'])), ['a::b[x y]', "c::d[e '']", 'e::f']);
  ck('an empty argument stays one word', shSplit("a '' b"), ['a', '', 'b']);
  ck('a command this tool did not write reads as null, never as an empty id list', cmdIds('pytest -q a::b'), null);
  ck('the unquoted join is what breaks, which is why it is gone', shSplit('python3 -m pytest -q a::b[x y]').length, 6);

  /* AND THE SET ITSELF: every stored cmd re-parses to that task's own ids. */
  const setPath = join(ROOT, OUT_DEFAULT);
  if (existsSync(setPath)) {
    const set = JSON.parse(readFileSync(setPath, 'utf8'));
    ck(
      `all ${set.tasks.length} stored cmd(s) re-parse to their own ids`,
      set.tasks.filter((t) => JSON.stringify(cmdIds(t.oracle.cmd)) !== JSON.stringify(t.oracle.ids)).map((t) => t.key),
      []
    );
    /* The frozen set is the record of the split, so the rule must still place every task where
       the set put it. A tool change that moves a task between halves reds here. */
    ck(
      'the split rule still places every frozen task in its recorded half',
      set.tasks.filter((t) => half(t.key) !== t.half).map((t) => t.key),
      []
    );
    ck(
      'every task carries an ids array',
      set.tasks.filter((t) => !Array.isArray(t.oracle.ids) || t.oracle.ids.length === 0).map((t) => t.key),
      []
    );
    const spaced = set.tasks.filter((t) => (t.oracle.ids || []).some((i) => /\s/.test(i))).length;
    console.log(`  · ${spaced} of ${set.tasks.length} task(s) carry an id with a space — the shape the quoting exists for`);
  } else console.log('  ⚠ the set is absent, so the stored-cmd round trip RAN OVER NOTHING — build it, then re-run');

  /* THE ORACLE IS THE DIFFERENCE OF TWO ID SETS, and the background is the intersection. */
  const pOut = [
    '........FF.....',
    'FAILED tests/test_a.py::test_one - AssertionError: 3 != 4',
    'FAILED tests/test_a.py::test_background - OSError: not a git repository',
    'ERROR tests/test_a.py::test_err',
    '2 failed, 13 passed in 1.21s'
  ].join('\n');
  ck('every named failure is read, not the last three lines', failingIds(pOut), ['tests/test_a.py::test_one', 'tests/test_a.py::test_background', 'tests/test_a.py::test_err']);
  ck('a passing run names nothing', failingIds('.....\n15 passed in 0.9s'), []);
  ck('a parametrized id keeps its parameters, spaces and all', failingIds("FAILED tests/test_vigil_update.py::test_absence_never_a_sha[echo ''] - AssertionError"), [
    "tests/test_vigil_update.py::test_absence_never_a_sha[echo '']"
  ]);
  ck('an id with no message is read whole', failingIds('ERROR tests/test_a.py::test_b[a b]'), ['tests/test_a.py::test_b[a b]']);
  ck('an id failing at both ends is background, not the task', failToPass(failingIds(pOut), ['tests/test_a.py::test_background', 'tests/test_a.py::test_err']), ['tests/test_a.py::test_one']);
  ck('a fix that repairs nothing leaves an empty oracle', failToPass(['a::b'], ['a::b']), []);
  ck('a failure the fix INTRODUCES is not subtracted from the task', failToPass(['a::b'], ['a::c']), ['a::b']);

  /* THE PR INDEX reads the subject, and only a trailing `(#N)`. */
  const log = ['aaa1\u0000fix(x): a thing (#11)', 'bbb2\u0000chore: no number', 'ccc3\u0000feat: another (#11)', 'ddd4\u0000docs: see (#12) in passing'].join('\n');
  ck('two commits for one PR are both recorded, so the caller can refuse', prIndex(log).get(11), ['aaa1', 'ccc3']);
  ck('a mid-subject reference is not a fix commit', prIndex(log).get(12), undefined);

  /* THE VERDICT STATUSES — the three a build can honestly reach. */
  const OID = 'abc123abc123';
  const mk = (tasks, excluded, closed) => verdictFor({ tasks, excluded, population: { closedRows: closed, candidates: tasks.length + excluded.length } }, 'abcdef123456', OID);
  const vouched = { ok: true, provenCommit: 'abcdef123456', oracleId: OID };
  ck('a whole set PASSes', mk([{ half: 'dev', proof: vouched }], [], 1).status, 'PASS');
  /* AN EMPTY GRADED SET IS UNDERPOWERED, also while candidates wait for the proof sweep (897 S3). */
  const emptyPending = mk([], [{ reason: 'unproven' }, { reason: 'unproven' }], 2);
  ck('no task and two pending proofs is UNDERPOWERED, not SHORTFALL', [emptyPending.status, exitFor(emptyPending.status, { failOn: ['UNDERPOWERED'] })], ['UNDERPOWERED', 1]);
  ck('…and the reason names both the empty set and the pending proofs', emptyPending.reason, 'no task proved a fail-then-pass pair; 2 candidate(s) await the proof sweep');
  ck('no task and nothing pending is UNDERPOWERED', mk([], [], 0).status, 'UNDERPOWERED');
  ck('one vouched task and one pending proof is still SHORTFALL', mk([{ half: 'dev', proof: vouched }], [{ reason: 'unproven' }], 2).status, 'SHORTFALL');
  /* THE ORACLE ID READS THE SUMMARY COUNTER that decides an examined-nothing run (897 F1). */
  ck('the oracle id hashes summaryCounts', /\bsummaryCounts\b/.test(String(oracleId)), true);

  /* A PASS MUST SAY WHICH CODE PROVED WHAT. Each of the three reusable proofs below is a `true`
     another invocation recorded, and main counted all three as caught (report 469.1). */
  ck('a proof that names no commit is not a PASS', mk([{ half: 'dev', proof: { ok: true } }], [], 1).status, 'SHORTFALL');
  ck('…and the count says so', mk([{ half: 'dev', proof: { ok: true } }], [], 1).result.unattributed, 1);
  ck('a proof from an earlier commit is not a PASS', mk([{ half: 'dev', proof: { ...vouched, provenCommit: '0000deadbeef' } }], [], 1).status, 'SHORTFALL');
  ck('…and the count says so', mk([{ half: 'dev', proof: { ...vouched, provenCommit: '0000deadbeef' } }], [], 1).result.fromEarlierCommit, 1);
  ck('a proof under another oracle is not a PASS', mk([{ half: 'dev', proof: { ...vouched, oracleId: 'ffffffffffff' } }], [], 1).status, 'SHORTFALL');
  ck('…and the count says so', mk([{ half: 'dev', proof: { ...vouched, oracleId: 'ffffffffffff' } }], [], 1).result.oracleMoved, 1);
  ck('the reason names the reused proofs', /proven at an earlier commit/.test(mk([{ half: 'dev', proof: { ...vouched, provenCommit: '0000deadbeef' } }], [], 1).reason), true);
  ck('a vouched proof is reported as vouched', mk([{ half: 'dev', proof: vouched }], [], 1).result.provenHere, 1);

  /* THE CRITERION'S NUMERATOR MUST BE REACHABLE. `unproven` is structurally zero on a real build,
     because a task enters `tasks` only on `pr.ok` (report 469.3). `unvouched` counts a shape a real
     build does produce, and the 2026-10-13 set is the live instance: 97 tasks, every proof from
     another commit. */
  ck(
    'the numerator counts a shape a real build produces',
    mk(
      [
        { half: 'dev', proof: { ...vouched, provenCommit: '0000deadbeef' } },
        { half: 'dev', proof: vouched }
      ],
      [],
      2
    ).result.unvouched,
    1
  );
  ck('an unproven task also counts as unvouched', mk([{ half: 'dev', proof: null }], [], 1).result.unvouched, 1);

  /* THE FIVE STANDINGS. */
  ck('no proof is unproven', proofStanding(null, 'abcdef123456', OID), 'unproven');
  ck('a failed proof is unproven', proofStanding({ ok: false }, 'abcdef123456', OID), 'unproven');
  ck('a proof with no provenance is unattributed', proofStanding({ ok: true }, 'abcdef123456', OID), 'unattributed');
  ck('a moved oracle outranks the commit', proofStanding({ ok: true, provenCommit: 'abcdef123456', oracleId: 'x' }, 'abcdef123456', OID), 'oracle-moved');
  ck('another commit is earlier-commit', proofStanding({ ok: true, provenCommit: '0000deadbeef', oracleId: OID }, 'abcdef123456', OID), 'earlier-commit');
  ck('the same commit and oracle vouch', proofStanding(vouched, 'abcdef123456', OID), 'this-commit');
  ck('a long commit is compared on its first 12', proofStanding(vouched, 'abcdef123456ffffff', OID), 'this-commit');

  /* THE ORACLE ID READS THE PROVING CLOSURE, so it is stable within one build of this file. */
  const oid1 = oracleId();
  const oid2 = oracleId();
  ck('the oracle id is 12 hex and stable', [/^[0-9a-f]{12}$/.test(oid1), oid2 === oid1], [true, true]);

  /* A GREEN PYTEST RUN THAT EXECUTED NOTHING. Measured 2026-12-08: an all-skipped selection exits 0
     and prints `1 skipped in 0.00s`, and `failingIds` reads no id either way. `proveTask` refuses on
     `counts.passed`, so the summary line is the examined-nothing detector. */
  ck('an all-skipped run passed nothing', summaryCounts('s                      [100%]\n1 skipped in 0.00s').passed, 0);
  ck('…and the skip is counted', summaryCounts('1 skipped in 0.00s').skipped, 1);
  ck('a mixed run reads both counts', [summaryCounts('1 passed, 1 skipped in 0.00s').passed, summaryCounts('1 passed, 1 skipped in 0.00s').skipped], [1, 1]);
  ck('a failing run reads its failures', summaryCounts('FAILED tests/test_a.py::test_b\n1 failed, 2 passed in 1.20s').failed, 1);
  ck('an error count is read under either spelling', [summaryCounts('1 error in 0.1s').error, summaryCounts('2 errors in 0.1s').error], [1, 2]);
  ck('a run with no tests passed nothing', [summaryCounts('no tests ran in 0.00s').passed, summaryCounts('no tests ran in 0.00s').summary], [0, 'no tests ran in 0.00s']);
  ck('the LAST summary line wins', summaryCounts('3 passed in 1.0s\n1 passed in 2.0s').passed, 1);
  ck('a run with no summary line reports none', summaryCounts('').summary, null);

  /* THE EXIT CODE COMES FROM ONE MAP, and UNDERPOWERED keeps main's 1 for this tool by declaration. */
  ck('a FAIL earns 1', exitFor('FAIL', { failOn: ['UNDERPOWERED'] }), 1);
  ck('a set with no task earns 1', exitFor('UNDERPOWERED', { failOn: ['UNDERPOWERED'] }), 1);
  ck('a PASS and a SHORTFALL earn 0', [exitFor('PASS', { failOn: ['UNDERPOWERED'] }), exitFor('SHORTFALL', { failOn: ['UNDERPOWERED'] })], [0, 0]);
  ck('a status this contract does not name earns 2', exitFor('GREEN', { failOn: ['UNDERPOWERED'] }), 2);
  ck('a progress line is not a summary', summaryCounts('s.                    [100%]').summary, null);
  ck('a set with candidates still to prove is a SHORTFALL', mk([{ half: 'dev', proof: { ok: true } }], [{ reason: 'unproven' }], 2).status, 'SHORTFALL');
  ck('an empty set is UNDERPOWERED, never a PASS over nothing', mk([], [{ reason: 'no-test-in-fix' }], 1).status, 'UNDERPOWERED');
  ck('an unproven INCLUSION is a FAIL', mk([{ half: 'dev', proof: null }], [], 1).status, 'FAIL');
  ck('the verdict validates', Verdict.validate(mk([{ half: 'dev', proof: { ok: true } }], [], 1)).ok, true);
  ck(
    'checked + excluded = eligible',
    (() => {
      const v = mk([{ half: 'dev', proof: { ok: true } }], [{ reason: 'unproven' }], 2);
      return v.population.checked + v.population.excluded === v.population.eligible;
    })(),
    true
  );

  console.log(bad ? `\n${bad} of ${ran} selftests FAILED` : `\nall ${ran} selftests passed`);
  process.exit(bad ? 1 : 0);
}

if (DIRECT && !has('--selftest') && !has('--verdict-sample')) process.exit(build());
