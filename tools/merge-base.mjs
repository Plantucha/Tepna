/**
 * tools/merge-base.mjs — Tepna
 * Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
 *
 * The commit a branch is judged against, for a gate that takes `--base <ref>`.
 *
 * A gate that asks "did this branch ADD x?" has to read the old side where the branch left the base. At
 * the TIP of the base, each thing the base removed after that point reads as an addition of the branch.
 * Measured 2026-12-23: #8538 removed two bus conf sites, and `bus-conf-provenance` then failed two
 * branches that touch neither (board #21340).
 *
 * NO MERGE BASE IS `null`, AND NO CALLER MAY READ THE TIP INSTEAD. The gate then says that it could not
 * judge. A fall-back to the tip would bring the false addition back in the one case nobody looks at.
 *
 *   node tools/merge-base.mjs --selftest
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { dropCallerGitEnv } from './git-env.mjs';

/**
 * The commit where `head` of a checkout left `ref`, or `null` when git names none: an unknown ref, two
 * histories with no common commit, or a clone too shallow to hold it.
 *
 * @param {string} root the checkout to ask
 * @param {string} ref the base ref a caller gave
 * @param {string} [head] the commit being judged, when it is not HEAD
 * @returns {string|null} a full commit id, or null
 */
export function mergeBaseOf(root, ref, head = 'HEAD') {
  if (!ref || ref.startsWith('-')) return null;
  /* `head` gets the same test (board #26987 MB-1): `--octopus` in its place made git print the TIP of
     the base with exit 0, the one answer this file forbids. `residue-cite-drift --ref` passes a typed value. */
  if (!head || head.startsWith('-')) return null;
  const r = spawnSync('git', ['merge-base', head, ref], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return String(r.stdout || '').trim() || null;
}

/**
 * FOR SELFTESTS. Builds a made-up repository where `main` moved on after the branch point, and hands it to
 * `fn` with HEAD on the branch. Each argument maps a path to its text. The repository is removed after.
 *
 * @param {{point: Object, main: Object, branch: Object}} history the files each commit writes
 * @param {(dir: string, refs: {tip: string, unrelated: string}) => any} fn `unrelated` shares no commit with HEAD
 * @returns {any} what `fn` returned
 */
export function withMadeUpHistory({ point, main, branch }, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-base-'));
  /* A hook exports GIT_DIR and GIT_INDEX_FILE, and with them these commits would land in the real repository.
     They leave this process for the whole call, because the gate under test runs git too. */
  const held = dropCallerGitEnv();
  const g = (...args) =>
    execFileSync('git', ['-c', 'user.name=selftest', '-c', 'user.email=selftest@invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  const commit = (files, message) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
      g('add', '--', f);
    }
    g('commit', '-q', '-m', message);
  };
  try {
    g('init', '-q', '-b', 'main');
    commit(point, 'point');
    g('branch', 'feat');
    commit(main, 'main moves on');
    const unrelated = g('commit-tree', 'main^{tree}', '-m', 'no parent');
    g('checkout', '-q', 'feat');
    commit(branch, 'branch work');
    return fn(dir, { tip: 'main', unrelated });
  } finally {
    Object.assign(process.env, Object.fromEntries(held));
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * FOR SELFTESTS. One tool and each repository file it loads, as the path-to-text map of a commit. A gate
 * judges the checkout it stands in, so a test of its exit code has to carry the gate into the made-up one.
 *
 * @param {string} name a file name in `tools/`
 * @returns {Object} path to text, for `point`
 */
export function toolWithImports(name) {
  const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = {};
  const carry = (abs) => {
    const key = relative(repo, abs);
    if (key in files || key.startsWith('..') || !existsSync(abs)) return;
    files[key] = readFileSync(abs, 'utf8');
    for (const m of files[key].matchAll(/(?:from|require\(|import\()\s*'(\.{1,2}\/[\w./-]+)'/g)) carry(join(dirname(abs), m[1]));
  };
  carry(join(repo, 'tools', name));
  /* Each gate loads the verdict module through `createRequire`, in a form the scan above does not follow. */
  carry(join(repo, 'verdict.js'));
  return files;
}

/** FOR SELFTESTS. Runs a tool of a made-up repository and gives what a CI step sees: the exit code and the text. */
export function runIn(dir, ...args) {
  const p = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
  return { code: p.status, out: p.stdout || '', err: p.stderr || '' };
}

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (cond, name) => {
    ran += 1;
    if (!cond) fail.push(name);
  };
  withMadeUpHistory({ point: { 'a.txt': '1\n' }, main: { 'a.txt': '2\n' }, branch: { 'd/b.txt': '1\n' } }, (dir, { tip, unrelated }) => {
    const at = (rev) => execFileSync('git', ['rev-parse', rev], { cwd: dir, encoding: 'utf8' }).trim();
    ok(mergeBaseOf(dir, tip) === at('HEAD^'), 'the merge base is the branch point');
    ok(mergeBaseOf(dir, tip) !== at(tip), 'CONTROL: the tip of main is another commit');
    ok(mergeBaseOf(dir, 'HEAD') === at('HEAD'), 'a checkout that stands on the base reads itself');
    ok(mergeBaseOf(dir, unrelated) === null, 'two histories with no common commit give null, never the tip');
    ok(mergeBaseOf(dir, 'no-such-ref') === null && mergeBaseOf(dir, '--all') === null && mergeBaseOf(dir, '') === null, 'an unknown ref, a flag and no ref give null');
    ok(
      mergeBaseOf(dir, tip, '--octopus') === null && mergeBaseOf(dir, tip, '--independent') === null && mergeBaseOf(dir, tip, '--fork-point') === null && mergeBaseOf(dir, tip, '') === null,
      'a flag in the place of the head gives null, never the tip'
    );
    ok(mergeBaseOf(dir, tip, 'HEAD') === at('HEAD^'), 'CONTROL: a named head still reads the branch point');
  });
  const before = process.env.GIT_DIR;
  process.env.GIT_DIR = '/no/such/repository';
  try {
    withMadeUpHistory({ point: { 'a.txt': '1\n' }, main: { 'a.txt': '2\n' }, branch: { 'b.txt': '1\n' } }, (dir, { tip }) => {
      ok(mergeBaseOf(dir, tip) !== null, 'a GIT_DIR that a hook exports does not reach the made-up repository');
      ok(mergeBaseOf(dir, 'HEAD', tip) === mergeBaseOf(dir, tip), 'a stated head is the commit that is judged');
    });
    ok(process.env.GIT_DIR === '/no/such/repository', 'the caller gets its GIT_DIR back');
  } finally {
    if (before === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = before;
  }
  const line = fail.length ? `merge-base selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ok: fail.length === 0, ran, fail, line };
}

if (isCliEntry(import.meta.url)) {
  if (process.argv.slice(2).includes('--selftest')) {
    const r = selftest();
    for (const f of r.fail) process.stderr.write(`✕ ${f}\n`);
    console.log(r.line);
    process.exit(r.ok ? 0 : 1);
  } else {
    console.log('tools/merge-base.mjs — a library. Run with --selftest.');
  }
}
