// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/git-env-selftests.mjs — each file that runs `git init` drops the git variables of its caller

       node tools/git-env-selftests.mjs             # the gate
       node tools/git-env-selftests.mjs --json      # the verdict object alone on stdout
       node tools/git-env-selftests.mjs --selftest

   THE CLASS (board #21989, Tern #22020). With `GIT_DIR` set, `git init` in a scratch folder writes to the
   repository that the variable names. `tools/git-env.mjs` states the defect and holds the helper.

   WHAT IT READS. Each tracked and each new `.mjs`, `.cjs`, `.js`, `.sh` and `.py` file of the repository,
   with its comments blanked. It has no list of folders: a list missed `.github/` and `tests/dex-tests.js`
   (Tern #22166). A file with a `git init` call must:
     .mjs   call `dropCallerGitEnv(` or `withoutCallerGitEnv(`
     .sh    run `unset $(git rev-parse --local-env-vars)` ABOVE its first `git init`
     .py    under `capture-host/tests/`, stand beside a `conftest.py` that names `--local-env-vars`
            elsewhere, name it in its own code
   `tests/dex-tests.js` stands on the call of `dropCallerGitEnv(` in `tests/run-tests.mjs`.

   ITS LIMIT. It reads text and runs nothing. In a `.mjs` file it proves that the call exists, not that the
   call runs before the `git init`. A repository made by `git clone`, or a `git init` whose words stand in
   two variables, is outside of it. */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { bareSource } from './verdict-adoption.mjs';
import { judgeRootOrDie } from './write-root.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const SELF = 'tools/git-env-selftests.mjs';
const GATE = 'git-env-selftests';
const PY_TESTS = 'capture-host/tests/';
const CONFTEST = PY_TESTS + 'conftest.py';
/* A browser loads `tests/dex-tests.js` also, so it cannot import the helper. Its Node runner drops for it. */
const SUITE = 'tests/dex-tests.js';
const RUNNER = 'tests/run-tests.mjs';

const SH_INIT = /\bgit\s+(?:-[Cc]\s+\S+\s+)*init\b/;
const SH_UNSET = /\bunset\s+\$\(\s*git rev-parse --local-env-vars\s*\)/;
/* An ARGUMENT that is the word `init`: after `[`, `(` or `,`. A property such as `type: 'init'` is not one. */
const ARG_INIT = /[[(,]\s*(['"])init\1/;
const EXEC_INIT = /exec(?:Sync)?\(\s*['"`]git\s+(?:-[Cc]\s+\S+\s+)*init\b/;
const JS_DROP = /\b(?:dropCallerGitEnv|withoutCallerGitEnv)\(/;
const NAMES_GIT = /['"]git['"]/;

const blankSh = (/** @type {string} */ text) => text.replace(/^[ \t]*#.*$/gm, '');

/**
 * One file. PURE.
 * @param {string} path
 * @param {string | null} text null when the file cannot be read
 * @param {{conftest?: boolean, runner?: boolean}} [dropsFor] whether the file that starts the tests drops them
 * @returns {{path: string, init: boolean | null, drops: boolean | null, why: string | null}}
 */
export function judgeFile(path, text, dropsFor = {}) {
  if (text == null) return { path, init: null, drops: null, why: 'the file cannot be read' };
  if (path.endsWith('.sh')) {
    const src = blankSh(text);
    const at = src.search(SH_INIT);
    if (at < 0) return { path, init: false, drops: null, why: null };
    const un = src.search(SH_UNSET);
    const drops = un >= 0 && un < at;
    return { path, init: true, drops, why: drops ? null : un < 0 ? 'no `unset $(git rev-parse --local-env-vars)`' : 'the `unset` stands below the first `git init`' };
  }
  const py = path.endsWith('.py');
  const src = bareSource(text, py);
  const init = NAMES_GIT.test(src) && ARG_INIT.test(src) ? true : EXEC_INIT.test(src);
  if (!init) return { path, init: false, drops: null, why: null };
  if (path === SUITE) return { path, init, drops: !!dropsFor.runner, why: dropsFor.runner ? null : `${RUNNER} does not call \`dropCallerGitEnv\`` };
  if (!py) {
    const drops = JS_DROP.test(src.replace(/export function \w+\(/g, ''));
    return { path, init, drops, why: drops ? null : 'no call of `dropCallerGitEnv` or `withoutCallerGitEnv`' };
  }
  const drops = path.startsWith(PY_TESTS) ? !!dropsFor.conftest : src.includes('--local-env-vars');
  return { path, init, drops, why: drops ? null : path.startsWith(PY_TESTS) ? `${CONFTEST} does not drop the variables` : 'no `--local-env-vars` in its code' };
}

/** @param {string | null} text @returns {boolean} */
export const conftestDropsVars = (text) => text != null && bareSource(text, true).includes('--local-env-vars');

/** @param {string | null} text @returns {boolean} */
export const runnerDropsVars = (text) => text != null && /\bdropCallerGitEnv\(/.test(bareSource(text, false));

/**
 * @param {ReturnType<typeof judgeFile>[]} rows
 * @param {{commit: string, at: string}} ctx
 */
export function verdictOf(rows, ctx) {
  const unread = rows.filter((r) => r.init === null);
  const makers = rows.filter((r) => r.init === true);
  const bad = makers.filter((r) => !r.drops);
  /* No file with a `git init` at all is a scan that lost its subject. The repository has more than twenty. */
  const blind = makers.length === 0;
  const status = blind || unread.length ? 'NOT_RUN' : bad.length ? 'FAIL' : 'PASS';
  return {
    schema: 'tepna.verdict/1',
    gate: GATE,
    status,
    scope: 'internal',
    population: { eligible: rows.length, checked: rows.length - unread.length, excluded: unread.length },
    criterion: { name: 'git_init_files_that_keep_the_caller_variables', threshold: 0, unit: 'files', direction: 'lte' },
    result: status === 'NOT_RUN' ? null : { gitInitFiles: makers.length, exposed: bad.map((r) => `${r.path}: ${r.why}`) },
    evidence: [SELF, 'tools/git-env.mjs'],
    reason: blind
      ? 'no file with a git init was found, so the scan read nothing'
      : unread.length
        ? `${unread.length} file(s) cannot be read: ${unread[0].path}`
        : bad.length
          ? `${bad.length} file(s) run git init with the variables of the caller`
          : null,
    producedBy: { tool: SELF, commit: ctx.commit },
    at: ctx.at
  };
}

/** @param {string} root */
function scan(root) {
  const read = (/** @type {string} */ p) => {
    try {
      return readFileSync(join(root, p), 'utf8');
    } catch {
      return null;
    }
  };
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  const files = [...new Set(listed.split('\0'))].filter((p) => /\.(mjs|cjs|js|sh|py)$/.test(p) && existsSync(join(root, p))).sort();
  const dropsFor = { conftest: conftestDropsVars(read(CONFTEST)), runner: runnerDropsVars(read(RUNNER)) };
  return files.map((p) => judgeFile(p, read(p), dropsFor));
}

function selftest() {
  let n = 0;
  let failed = 0;
  const ok = (/** @type {string} */ name, /** @type {boolean} */ c) => {
    n++;
    if (!c) {
      failed++;
      console.error('  ✕ ' + name);
    }
  };
  const G = "const g = (...a) => execFileSync('git', a);\n";
  const j = (/** @type {string} */ p, /** @type {string | null} */ t, cf = false, runner = false) => judgeFile(p, t, { conftest: cf, runner });
  ok('a git init with no helper is exposed', j('tools/a.mjs', G + "g('init', '-q');").drops === false);
  ok('the array form is seen', j('tools/a.mjs', "execFileSync('git', ['init', '-q'])").init === true);
  ok('the form after -C is seen', j('tools/a.mjs', "execFileSync('git', ['-C', d, 'init'])").init === true);
  ok('the command line form is seen', j('tools/a.mjs', "execSync('git init -q')").init === true);
  ok('a call of the helper drops', j('tools/a.mjs', G + "dropCallerGitEnv();\ng('init');").drops === true);
  ok('the copy form drops', j('tools/a.mjs', "execFileSync('git', ['init'], { env: withoutCallerGitEnv() })").drops === true);
  ok('an import alone does not drop', j('tools/a.mjs', "import { dropCallerGitEnv } from './git-env.mjs';\n" + G + "g('init');").drops === false);
  ok('a call in a comment does not drop', j('tools/a.mjs', G + "// dropCallerGitEnv()\ng('init');").drops === false);
  ok('a message with type init is no git init', j('tests/a.mjs', G + "post({ type: 'init' });").init === false);
  ok('the word in a comment is no git init', j('tools/a.mjs', G + "// g('init')").init === false);
  const U = 'unset $(git rev-parse --local-env-vars)\n';
  ok('a shell git init with no unset is exposed', j('tools/a.sh', 'git init -q "$D"\n').drops === false);
  ok('an unset above it drops', j('tools/a.sh', U + 'git init -q\n').drops === true);
  ok('an unset below it does not', j('tools/a.sh', 'git init -q\n' + U).drops === false);
  ok('an unset in a comment does not', j('tools/a.sh', '# ' + U + 'git init -q\n').drops === false);
  ok('a shell git init after -C is seen', j('tools/a.sh', 'git -C "$D" init -q\n').init === true);
  ok('a list by hand does not count', j('tools/a.sh', 'unset GIT_DIR\ngit init -q\n').drops === false);
  const P = 'subprocess.run(["git", "init", "-q"])\n';
  ok('a capture-host test stands on its conftest', j(PY_TESTS + 'test_a.py', P, true).drops === true);
  ok('and is exposed without it', j(PY_TESTS + 'test_a.py', P, false).drops === false);
  ok('another Python file needs its own', j('capture-host/tools/a.py', P, true).drops === false);
  ok('a conftest that names the option drops', conftestDropsVars('x = ["git", "rev-parse", "--local-env-vars"]') === true);
  ok('a conftest that names it in a comment does not', conftestDropsVars('# --local-env-vars\n') === false);
  ok('a workflow test is judged as each shell test is', j('.github/workflows/a.test.sh', 'git init -q\n').drops === false);
  ok('a .js file is read', j('codegen/a.js', G + "g('init');").drops === false);
  const D = "var i = git('init', '-q'); execFileSync('git', a);";
  ok('the suite file stands on its runner', j(SUITE, D, false, true).drops === true);
  ok('and is exposed without it', j(SUITE, D, true, false).drops === false);
  ok('a runner that calls the helper drops', runnerDropsVars('if (cli) {\n  dropCallerGitEnv();\n}') === true);
  ok('a runner with an import and a comment does not', runnerDropsVars("import { dropCallerGitEnv } from 'x';\n// dropCallerGitEnv()\n") === false);
  ok('an unread file is null, not clean', j('tools/a.mjs', null).init === null);

  const ctx = { commit: 'abc123def', at: '2026-12-24T00:00:00Z' };
  const good = j('tools/b.sh', U + 'git init\n');
  const V = (/** @type {any[]} */ rows) => verdictOf(rows, ctx);
  ok('a clean set passes', V([good]).status === 'PASS');
  ok('one exposed file fails and is named', V([good, j('tools/a.sh', 'git init\n')]).status === 'FAIL' && /tools\/a\.sh/.test(String(V([j('tools/a.sh', 'git init\n')]).result?.exposed[0])));
  ok('a scan with no git init did not run', V([j('tools/c.sh', 'true\n')]).status === 'NOT_RUN');
  ok('an unread file did not run', V([good, j('tools/a.mjs', null)]).status === 'NOT_RUN');
  for (const rows of [[good], [j('tools/a.sh', 'git init\n')], [], [good, j('tools/a.mjs', null)]]) ok('the verdict object is valid', Verdict.validate(V(rows)).ok);
  // `tools/selftest-all.mjs` reads the count from this form.
  console.log(failed === 0 ? `all ${n} selftests passed` : `${n - failed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--json', '--selftest'] }, { tool: GATE });
  if (argv.includes('--selftest')) process.exit(selftest());
  const root = judgeRootOrDie(import.meta.url, GATE);
  const commit = execFileSync('git', ['rev-parse', '--short=9', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const v = verdictOf(scan(root), { commit, at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') });
  if (!argv.includes('--json')) {
    console.log(`▸ ${GATE} — ${v.population.checked} file(s) read, ${v.result ? v.result.gitInitFiles : 'no'} with a git init`);
    for (const e of v.result ? v.result.exposed : []) console.log('  ✕ ' + e);
    if (v.status === 'FAIL') console.log('  Repair: tools/git-env.mjs states the one line for each language.');
    console.log(`  ${v.status}: ${v.reason || 'each file drops the git variables of its caller'}`);
  }
  console.log(JSON.stringify(v));
  process.exit(v.status === 'PASS' ? 0 : v.status === 'FAIL' ? 1 : 2);
}

if (isCliEntry(import.meta.url)) main();
