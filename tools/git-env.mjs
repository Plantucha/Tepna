// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/git-env.mjs — a selftest that makes a repository drops the git variables of its caller

       import { dropCallerGitEnv } from './git-env.mjs';     // first line of the selftest
       import { withoutCallerGitEnv } from './git-env.mjs';  // `{ env: withoutCallerGitEnv() }` for one child

   THE DEFECT (board #21989, Tern #22020). A git hook exports `GIT_DIR`, and a session can set it. Then
   `git init` in a scratch folder writes to THAT repository, not to the folder. From a linked worktree it
   sets `core.bare = true` in the shared config, and each checkout of the machine stops. That occurred on
   2026-12-23.

   THE NAMES COME FROM GIT. `git rev-parse --local-env-vars` prints each variable that ties git to one
   repository. The pattern `GIT_*` is wider: it also removes `GIT_AUTHOR_NAME` and `GIT_CONFIG_GLOBAL`, and
   a test sets those with intent.

   A LIST THAT GIT DOES NOT GIVE IS AN ERROR. A guessed list can miss one name, and one name is sufficient
   to write to a real repository. So both functions throw.

   A shell test uses the form of the git manual, above its first `git init`:
       unset $(git rev-parse --local-env-vars)
   A Python test of capture-host needs nothing: `capture-host/tests/conftest.py` does it for each test. */

import { execFileSync } from 'node:child_process';

/** The variables that tie git to one repository, as git names them. @returns {string[]} */
export function localGitVars() {
  const names = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).split(/\s+/).filter(Boolean);
  if (!names.includes('GIT_DIR')) throw new Error('git rev-parse --local-env-vars did not name GIT_DIR, so no variable was dropped');
  return names;
}

/**
 * Removes them from an environment IN PLACE. Later children of this process then do not see them.
 * @param {Record<string, string | undefined>} [env]
 * @returns {[string, string][]} what was there, so that a caller can put it back
 */
export function dropCallerGitEnv(env = process.env) {
  const held = /** @type {[string, string][]} */ ([]);
  for (const k of localGitVars()) {
    const v = env[k];
    if (v === undefined) continue;
    held.push([k, v]);
    delete env[k];
  }
  return held;
}

/**
 * A copy without them, for the `env` option of one child.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, string | undefined>}
 */
export function withoutCallerGitEnv(env = process.env) {
  const copy = { ...env };
  dropCallerGitEnv(copy);
  return copy;
}
