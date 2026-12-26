#!/usr/bin/env node
/*
 * pr-compliance.mjs — PR body and changeset compliance gate.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Enforces the standing PR rules from the fleet workflow:
 *   1. Body starts with a "Rule 0:" line (the git-grep evidence line).
 *   2. Body carries the "Fleet-Session:" trailer.
 *   3. If computeHash moved in the diff, the body carries the verbatim
 *      corpus re-verification sentence.
 *   4. If code files changed, a changes/ changeset was added.
 *   5. The body passes the writing rules (tools/ste-lint.mjs, strict) — owner, 2026-10-12 — AND the
 *      rules examined at least one line of it.
 *   6. No GitHub closing keyword in the body sits next to a PR number that is still OPEN.
 *   7. Each Markdown file the PR ADDS passes the writing rules (owner, 2026-10-12: the rules bind new
 *      text, and old text stays as it is). An edit to an old file does not bind the old file.
 *   8. A verdict object quoted in the body was produced on this PR's current code: no file the PR
 *      changes moved between the verdict's `producedBy.commit` and the head.
 *
 * WHY 6 EXISTS, measured. `.kodiak.toml` sets `[merge.message] body = "pull_request_body"`, so the
 * PR body BECOMES the squash commit message on main — and GitHub acts on closing keywords in a
 * commit message pushed to the default branch. On 2026-10-12 #3480's body said `fixed #3476` inside
 * backticks; #3480 merged at 16:18:16Z, and the timeline of #3476 records `closed by kodiakhq[bot]`
 * at 16:18:22Z against the squash commit 0fca5c6e, six seconds later. The owner reopened it by hand
 * at 17:11:49Z. Backticks do not protect: the squash message is plain text. The remedy is a wording
 * one — "the #3476 closure" rather than "fixed #3476" — so this check quotes the line it refuses.
 *
 * In CI (pull_request event), the workflow passes:
 *   PR_BODY, PR_BASE_SHA, PR_HEAD_SHA, PR_NUMBER via env, and GH_TOKEN for check 6's lookups.
 * On push/main or workflow_dispatch without a PR, exits 0 (nothing to check).
 *
 * Local use:
 *   PR_BODY="$(cat body.md)" PR_BASE_SHA=main PR_HEAD_SHA=HEAD node tools/pr-compliance.mjs
 */

// THE WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, exempt arm). This gate writes no
// product. Two `writeFileSync` calls sit in `selftest()`, which builds a two-changeset fixture repo
// under `mkdtempSync(tmpdir())` and removes it. Two more sit in `stampsHold()`: they copy one stamped
// text and its stamps from the head into a `mkdtempSync(tmpdir())` directory, for openssl to read,
// and the function removes that directory. Nothing it writes lands under a checkout, so a wrong
// checkout can lose no artifact here. Its reads keep their own reach.

import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findings as steFindings, readGlossary, scan as steScan } from './ste-lint.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { checkText, FIXTURE_DIR as STAMP_FIXTURE_DIR, PINS as STAMP_PINS, resolveOpenssl, systemCaArgs } from './pre-statement-stamp.mjs';
import { dropCallerGitEnv } from './git-env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

const RULE0_RE = /^Rule 0:/m;
/* `\s*` crossed the line end, so an EMPTY trailer passed whenever any text followed it (Rook #19342 N1).
   The name must sit on the trailer's own line. */
const TRAILER_RE = /^Fleet-Session:[ \t]*\S/m;
const CORPUS_SENTENCE = 'computeHash moved — re-verification on the corpus owed before merge (tools/verify-fixtures.mjs on the rig)';
// Code files: sources, not bundles, not docs. Bundles are verified by build.mjs --check.
// .src.html files are sources (they generate the bundles); *.html bundles are not.
const CODE_RE = /\.(mjs|js|py|sh|src\.html)$/;
const BUNDLE_RE = /(^|\/)[A-Z][A-Za-z]*\.html$/;

/* GitHub's nine closing keywords, then optional colon, whitespace, and a reference: a bare `#N`, a
   cross-repo `owner/repo#N`, or a full pull/issues URL. All three forms close on merge. The keyword
   must be followed by WHITESPACE — `fixed` with a backtick or any other character between it and the
   `#` does not trigger GitHub, and does not trigger this check either. */
/* The number of named checks `checkCompliance` can evaluate. The verdict's population is read against
   it, so a new check raises this or the verdict reads a negative `excluded` and refuses to validate. */
export const ELIGIBLE_CHECKS = 10;

const CLOSING_CITATION_RE = /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)|([\w.-]+\/[\w.-]+)?#(\d+))/gi;

/**
 * Every closing-keyword citation in a body, with the line that carries it. PURE: it decides where a
 * phrase sits, never whether the target is open — that needs the network and is resolved by the
 * caller, like `computeHashMoved`.
 *
 * @param {string} body
 * `repo` is the `owner/repo` the citation names, or null for a bare `#N`. GitHub acts on the NAMED
 * repository, so the number alone is not the target (Finch #19286).
 *
 * @returns {Array<{line: number, number: string, repo: string|null, keyword: string, text: string}>}
 */
export function citedClosures(body = '') {
  const out = [];
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    CLOSING_CITATION_RE.lastIndex = 0;
    let m = CLOSING_CITATION_RE.exec(line);
    while (m) {
      out.push({ line: i + 1, number: m[3] || m[5], repo: m[2] || m[4] || null, keyword: m[1], text: line.trim().slice(0, 160) });
      m = CLOSING_CITATION_RE.exec(line);
    }
  }
  return out;
}

/** The key a citation resolves under: the bare number for this repository, `owner/repo#N` for another. */
export function closureKey(c, repo = null) {
  const here = !c.repo || (typeof repo === 'string' && c.repo.toLowerCase() === repo.toLowerCase());
  return here ? c.number : `${c.repo}#${c.number}`;
}

/**
 * Every `tepna.verdict/1` object quoted in a body, in order. A candidate is a balanced `{…}` span that
 * parses as JSON and names the schema; a span that does not parse is skipped, because prose braces
 * are not evidence. Nested objects inside a verdict are consumed with it. PURE.
 *
 * @param {string} body
 * @returns {Array<{gate: string|null, commit: string|null}>}
 */
export function extractVerdicts(body = '') {
  const out = [];
  let i = body.indexOf('{');
  while (i !== -1) {
    let depth = 0;
    let inStr = false;
    let end = -1;
    for (let j = i; j < body.length; j += 1) {
      const c = body[j];
      if (inStr) {
        if (c === '\\') j += 1;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    /* An unbalanced `{` in the prose never returns to depth 0. Stopping here hid every later verdict
       (Finch #19285), so the scan goes on from the next brace. */
    if (end === -1) {
      i = body.indexOf('{', i + 1);
      continue;
    }
    let obj = null;
    try {
      obj = JSON.parse(body.slice(i, end + 1));
    } catch {
      obj = null;
    }
    if (obj && obj.schema === 'tepna.verdict/1') {
      const commit = obj.producedBy && typeof obj.producedBy.commit === 'string' ? obj.producedBy.commit : null;
      out.push({ gate: typeof obj.gate === 'string' ? obj.gate : null, commit });
      i = body.indexOf('{', end + 1);
    } else {
      i = body.indexOf('{', i + 1);
    }
  }
  return out;
}

/**
 * The 1-based line of each balanced `{…}` span that names the verdict schema and does NOT parse as
 * JSON. `extractVerdicts` skips such a span, so a quoted verdict with one trailing comma was not judged
 * at all (Rook #19342 F3). A span must carry the `"schema": "tepna.verdict/1"` pair to count, so prose
 * braces stay out. PURE.
 *
 * @param {string} body
 * @returns {number[]}
 */
export function brokenVerdicts(body = '') {
  const out = [];
  let i = body.indexOf('{');
  while (i !== -1) {
    let depth = 0;
    let inStr = false;
    let end = -1;
    for (let j = i; j < body.length; j += 1) {
      const c = body[j];
      if (inStr) {
        if (c === '\\') j += 1;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end !== -1) {
      const span = body.slice(i, end + 1);
      let parsed = true;
      try {
        JSON.parse(span);
      } catch {
        parsed = false;
      }
      if (parsed) {
        i = body.indexOf('{', end + 1);
        continue;
      }
      if (/"schema"\s*:\s*"tepna\.verdict\/1"/.test(span)) {
        out.push(body.slice(0, i).split('\n').length);
        i = body.indexOf('{', end + 1);
        continue;
      }
    }
    i = body.indexOf('{', i + 1);
  }
  return out;
}

/* The functions that ARE the compute projection. Check 3 looked for a function named `computeHash`,
   and the tree holds none: the regex wanted a space or `(` after the name, so it never matched
   `computeHashFromText` or `computeHashFromInline` (Finch #19284). The selftest asserts that each
   file below still defines its function, so a rename reds here and does not blind the check again. */
export const COMPUTE_HASH_FUNCTIONS = [
  { file: 'manifest-gate.js', name: 'computeHashFromText' },
  { file: 'tools/build-core.js', name: 'computeHashFromInline' }
];
const COMPUTE_HASH_DEF_RE = /function\s+computeHash\w*\s*\(|\bcomputeHash\w*\s*[=:]\s*(?:async\s*)?(?:function\b|\()/;

/**
 * The 1-based `[start, end]` line range of every `computeHash*` function in a source text. PURE.
 *
 * @param {string} text
 * @returns {Array<[number, number]>}
 */
export function computeHashRanges(text = '') {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!COMPUTE_HASH_DEF_RE.test(lines[i])) continue;
    let depth = 0;
    let opened = false;
    for (let j = i; j < lines.length; j += 1) {
      for (const ch of lines[j]) {
        if (ch === '{') {
          depth += 1;
          opened = true;
        } else if (ch === '}') depth -= 1;
      }
      if (opened && depth <= 0) {
        out.push([i + 1, j + 1]);
        i = j;
        break;
      }
    }
  }
  return out;
}

/**
 * The checks that could not look, named. Check 7 and check 10 each read `null` when their input could
 * not be read, and the gate then printed PASS over 9 checks (Rook #19342 F1). A check that could not
 * look is not a pass: the caller exits 2. Check 6 keeps its written trade — one network fault must
 * not red every PR — and is not in this list. PURE.
 */
export function unexaminedChecks({ base = null, files = null, newDocs = null, buildOutputs = null }) {
  const out = [];
  if (base && files && newDocs === null) out.push('new-doc-writing-rules: the Markdown files this PR adds could not be read');
  if (files && buildOutputs === null) out.push('no-build-outputs: tools/rebase-safe.mjs --build-outputs gave no list');
  return out;
}

/**
 * PURE CORE — every check that does not need git. `computeHashMoved` is passed IN, because deciding
 * it requires reading the diff; everything else is a property of the body and the file list, so a
 * selftest can plant each violation and its control without a repository.
 *
 * @param {{body: string, files: string[]|null, computeHashMoved: boolean, ste: Array<{line:number,rule:string,detail:string}>|null, steChecked: number|null, prStates: Record<string,string>|null, self: string|null, newDocs: Array<{path:string, findings:Array<{line:number,rule:string,detail:string}>}>|null, freshness: Array<{gate: string|null, commit: string|null, state: string, moved?: string[]}>|null}} ctx
 * @returns {{failures: string[], checked: string[]}}
 */
/* A DEPENDABOT PR THAT TOUCHES ONLY DEPENDENCY MANIFESTS IS OUT OF SCOPE. A bot cannot write a
   `Rule 0:` line, a `Fleet-Session:` trailer or a changeset, so every check above reds it by
   construction. Measured 2026-11-01: #4238, #4239 and #4240 each read `pr-compliance: FAIL` and
   nothing else in the gate's own step. The exemption keys on the author GitHub sets in the event
   (`pull_request.user.login`, never the body) AND on a manifest-only diff, so a person who pushes
   code onto a bot branch loses it. An absent file list is no diff, and no diff earns no exemption. */
export const BOT_AUTHORS = new Set(['dependabot[bot]']);
/* THE REGENERATION PR'S DECLARED PROVENANCE (GENERATED-OUT-OF-PRS §5.3, stages 2 and 3). Every fleet
   PR opens under one shared login, so the author cannot tell the walker from a bird. The head branch
   can: the walker's regeneration pass opens its PR on a branch with this prefix, the way its closure
   PRs use `CLOSE_BRANCH_PREFIX`. A declaration, not a proof, like `commit-shape.mjs`'s `Revert ` and
   `rescue:` exemptions. */
export const REGEN_BRANCH_PREFIX = 'claude/regen-walker-';
/* THE RELEASE PR'S DECLARED PROVENANCE. `tools/release-land.mjs` cuts `claude/release-<semver>-<suffix>`
   and runs `build.mjs --all` and `build-docs.mjs`, because the tag must point at bundles that carry the
   new version. So its diff holds every build output by construction, and check 10 red v2.35.0 (PR 5295,
   78 outputs). A release is one PR at a time, so it cannot cause the conflict that check 10 prevents.
   The exemption keys on the full semver shape, and it is a declaration, like `REGEN_BRANCH_PREFIX`. */
export const RELEASE_BRANCH_RE = /^claude\/release-\d+\.\d+\.\d+-[a-z0-9]+$/;
/* A MERGIFY BATCH PR IS OUT OF SCOPE (GENERATED-OUT-OF-PRS §3.2). Mergify tests a batch on a draft PR
   that it opens itself. Its body carries no `Rule 0:` line and no trailer, and its diff is the union of
   its members, so checks 1, 2 and 10 red every batch by construction and the queue never merges. Each
   member already passed this gate on its own head. The exemption keys on the author GitHub sets AND on
   Mergify's default `queue_branch_prefix`, so neither a person on a `mergify/` branch nor the bot on
   another branch earns it. Unmeasured until the owner installs the app: the author login is Mergify's
   documented app account, not one this repo has seen. */
export const QUEUE_BOT_AUTHORS = new Set(['mergify[bot]']);
export const QUEUE_BRANCH_PREFIX = 'mergify/merge-queue/';
export function queueBatch({ author = null, headRef = null }) {
  return !!author && QUEUE_BOT_AUTHORS.has(author) && typeof headRef === 'string' && headRef.startsWith(QUEUE_BRANCH_PREFIX);
}
export const MANIFEST_RE = /^(package(-lock)?\.json|capture-host\/requirements[^/]*\.txt|capture-host\/pyproject\.toml|\.github\/workflows\/[^/]+\.ya?ml)$/;
export function botManifestOnly({ author = null, files = null }) {
  if (!author || !BOT_AUTHORS.has(author)) return false;
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((f) => MANIFEST_RE.test(f));
}

export function checkCompliance({
  body = '',
  files = null,
  computeHashMoved = false,
  ste = null,
  steChecked = null,
  prStates = null,
  self = null,
  newDocs = null,
  freshness = null,
  buildOutputs = null,
  headRef = null,
  changesetText = null,
  addedFiles = null,
  repo = null
}) {
  const failures = [];
  const checked = [];
  const advisories = [];

  /* 1 · THE Rule 0 EVIDENCE LINE. ⚠️ The REGEX accepts such a line anywhere in the body (`/m`), while
     the fleet convention — invented alongside #3368 and now habit — is that it is the FIRST line. The
     message below says what is ENFORCED rather than what is conventional: a failure message that
     overstates the rule sends the reader hunting for a position problem they do not have. The
     convention is documented in CLAUDE.md §📌; this gate's floor is "the line is present". */
  checked.push('rule0-line');
  if (!RULE0_RE.test(body)) failures.push('body carries no "Rule 0:" evidence line (convention: make it the FIRST line — CLAUDE.md §📌)');

  checked.push('fleet-session-trailer');
  if (!TRAILER_RE.test(body)) failures.push('body is missing the "Fleet-Session:" trailer');

  /* 5 · THE WRITING RULES (owner ruling 2026-10-12, "make it bite"). `ste` is the finding list from
     tools/ste-lint.mjs over the body, computed by the caller so this core stays file-free; `null`
     means the lint was not run, reported as not evaluated rather than passed. The message names the
     first findings by line, so the author fixes the body instead of hunting. */
  if (ste) {
    checked.push('ste-writing-rules');
    if (ste.length) {
      const named = ste
        .slice(0, 5)
        .map((x) => `line ${x.line} ${x.rule}: ${x.detail}`)
        .join('; ');
      failures.push(`body fails the writing rules — ${ste.length} finding(s) from tools/ste-lint.mjs: ${named}${ste.length > 5 ? '; …' : ''}`);
    }
    /* …AND THE POPULATION, because an empty finding list has two causes and this check could not
       tell them apart. The linter reads no table cell, no quote, no heading and no form line
       (tools/ste-lint.mjs §scan), so a body that puts its prose in a table scores 0 findings over 0
       lines and passed here as clean. The case is not hypothetical: #3480's body is 28 non-blank
       lines, 24 of them excluded, and check 6 exists because the `fixed #3476` that closed an open
       PR sat in one of those cells. `steChecked` is the examined count from the same scan, resolved
       by the caller like `ste` itself; `null` means it was not measured, reported as not evaluated.
       The refusal fires ONLY on a body that HAS lines and had none of them read — an empty body is
       check 1's business, and a body of four prose lines is examined, however much else it holds. */
    if (steChecked !== null) {
      checked.push('ste-population');
      if (steChecked === 0 && body.split('\n').some((l) => l.trim())) {
        failures.push(
          'the writing rules examined 0 lines of this body — prose in a table cell, a quote or a code fence is not read (tools/ste-lint.mjs §scan), so 0 findings here means nothing was checked. Move the prose out of the table.'
        );
      }
    }
  }

  /* 7 · EACH NEW MARKDOWN FILE PASSES THE WRITING RULES. The owner ruled on 2026-10-12 that the rules
     bind new text and that old text stays as it is: 15,649 findings sat in the 767 tracked Markdown
     files that day, 74 % of them in records (DONE briefs, audits, CHANGELOG). So the population is the
     files this PR ADDS, read whole. An edit to an old file is not in it. `newDocs` is resolved by the
     caller from the diff; `null` means it was not resolved, reported as not evaluated. */
  if (newDocs) {
    checked.push('new-doc-writing-rules');
    for (const d of newDocs) {
      /* THE POPULATION, as for the body above (Finch #19288): a new file whose prose sits in table
         cells scored 0 findings over 0 lines. `checked` and `nonBlank` come from the caller's scan;
         an entry without them keeps the older rule. */
      /* THE STAMPED TEXT (§stampsHold below): its bytes cannot change, so its findings stay and the
         gate says so by name. The entry carries `stamp` only when the caller verified the stamps. */
      if (d.stamp?.ok) {
        advisories.push(`new file ${d.path} keeps ${d.findings.length} finding(s) of the writing rules: two stamps hold its bytes (${d.stamp.why}), so no edit can repair it`);
        continue;
      }
      if (d.checked === 0 && d.nonBlank > 0) failures.push(newDocUnread(d.path));
      if (!d.findings.length) continue;
      const named = d.findings
        .slice(0, 3)
        .map((x) => `line ${x.line} ${x.rule}: ${x.detail}`)
        .join('; ');
      failures.push(`new file ${d.path} fails the writing rules — ${d.findings.length} finding(s) from tools/ste-lint.mjs: ${named}${d.findings.length > 3 ? '; …' : ''}${noExemption(d)}`);
    }
  }

  /* 6 · A CLOSING KEYWORD NEXT TO AN OPEN PR NUMBER. `prStates` maps each cited number to its state
     and is resolved by the caller, so `null` means the lookup did not run and the check reports
     itself as not evaluated rather than as passed. A number this PR cannot resolve is a FAILURE and
     not a pass: the cheap remedy is to reword the phrase, and a citation of a number that resolves
     to nothing is wrong on its own terms. A resolver that is wholly unavailable degrades to `null`,
     because redding every PR in the repo over one network fault is the worse failure. */
  if (prStates) {
    checked.push('no-closing-keyword-on-an-open-pr');
    for (const c of citedClosures(body)) {
      /* A body closing ITSELF is exempt. Merging closes the PR anyway, and the residue-row rule
         prescribes exactly that phrasing for a row whose whole life is this PR. */
      /* A citation of ANOTHER repository resolves THERE (Finch #19286): GitHub acts on the named
         repository, so this repository's state for the same number says nothing about the target. */
      const key = closureKey(c, repo);
      const here = key === c.number;
      const name = here ? `#${c.number}` : key;
      if (self && here && c.number === String(self)) continue;
      const st = prStates[key];
      if (st === 'OPEN') {
        failures.push(`line ${c.line} would close the still-open ${name} on merge — Kodiak squashes the body into the commit message. Reword as "the ${name} closure": "${c.text}"`);
      } else if (!st || st === 'UNKNOWN') {
        failures.push(`line ${c.line} cites ${name} after the closing keyword "${c.keyword}", and that number does not resolve — reword so no keyword sits next to it: "${c.text}"`);
      }
    }
  }

  /* 8 · A QUOTED VERDICT IS ABOUT THE CODE THAT MERGES. `freshness` holds one entry per verdict object
     in the body, resolved by the caller against git; `null` means git was not consulted, and the
     check reports itself as not evaluated. A body that quotes no verdict passes with nothing to
     judge. The states:
       fresh       — the verdict's commit is in this PR's history and no PR file moved since it.
       stale       — a non-Markdown file this PR changes moved after the run, so the run did not
                     see the code.
       foreign     — the commit is not in this PR's history (a rebase or a squash dropped it).
       unresolved  — the commit is not in the repository at all.
       no-commit   — the object names no commit, so its age cannot be read.
       base        — the commit is on the base branch: evidence about main, not a claim about
                     this PR. It is excluded and passes.
     WHY, measured 2026-10-12: CI re-runs every check on each push, but a local run quoted in the body
     does not. #3506 quoted a local mutation verdict while its author still had commits to push.

     ⚠ THE TWO WAYS OF TAKING MAIN IN ARE NOT SYMMETRIC, measured 2026-10-20 on two branches off one
     base each carrying one non-Markdown file commit (residue
     `2026-10-12-a-quoted-verdict-costs-a-re-measure-on-every-rebase`). A REBASE rewrites the branch,
     so the quoted commit leaves the history UNCONDITIONALLY — `foreign` in a checkout that still
     holds the old object, `unresolved` in CI's clone, which never fetched it, and that second form is
     what #3506 actually read. A MERGE keeps the commit an ancestor, so it stays `fresh` unless a
     non-Markdown file this PR ALSO changes moved in the merged range. The conflict that forces most
     of these rebases is `briefs/RESIDUE.md`, which is Markdown and excluded two lines below — so a
     residue PR can take main in by merge at no re-run cost at all. `tools/rebase-safe.mjs` reports
     the damage when a rebase is the right call anyway. */
  if (freshness) {
    checked.push('quoted-verdict-is-fresh');
    for (const f of freshness) {
      const who = `${f.gate || 'a verdict'} at ${f.commit || '(no commit)'}`;
      if (f.state === 'stale')
        failures.push(`${who} is stale — ${f.moved.length} file(s) this PR changes moved after it ran: ${f.moved.slice(0, 5).join(', ')}. Re-run it on the head and quote the new object.`);
      else if (f.state === 'foreign') failures.push(`${who} is not in this PR's history — a rebase or a squash dropped that commit. Re-run it on the head.`);
      else if (f.state === 'unresolved')
        failures.push(`${who} does not resolve to a commit in this repository — either a mistyped sha, or a commit a rebase or force-push dropped before CI cloned the branch. Re-run it on the head.`);
      else if (f.state === 'no-commit') failures.push(`${who} names no producedBy.commit, so this gate cannot tell which code it examined.`);
      else if (f.state === 'unparsable')
        failures.push(`line ${f.line} quotes a tepna.verdict/1 object that does not parse as JSON, so this gate cannot judge it. Quote the object as the tool printed it.`);
    }
  }

  /* 3 and 4 need the file list. `files === null` means no diff was available, which is NOT the same
     as an empty diff — the two checks below are then not evaluated and say so, rather than passing. */
  if (files) {
    checked.push('corpus-sentence-on-computehash-move');
    if (computeHashMoved && !body.includes(CORPUS_SENTENCE)) failures.push('computeHash moved but body lacks the verbatim corpus re-verification sentence');

    checked.push('changeset-for-code-change');
    const codeChanged = files.some((f) => CODE_RE.test(f) && !BUNDLE_RE.test(f) && !f.startsWith('changes/'));
    /* Tern batch 109 A1: the NAME alone passed a 0-byte file. `changesetText` reads the blob at the
       head (null for a path the head does not carry, such as a deleted changeset). Omitted ⇒ the
       caller read no blob, and the name-only rule stays, so older callers keep their verdict. */
    /* ADDED, not merely in the diff (Finch #19287, Rook #19342 F4): one character in another PR's
       unreleased changeset counted as this PR's changelog line. `addedFiles` is the `--diff-filter=A`
       list, resolved by the caller. Omitted ⇒ the older rule over `files`, for callers without it. */
    const isChangeset = (f) => f.startsWith('changes/') && f.endsWith('.md');
    const named = (addedFiles || files).filter(isChangeset);
    const edited = addedFiles ? files.filter((f) => isChangeset(f) && !addedFiles.includes(f)) : [];
    const changesetAdded = changesetText ? named.some((f) => changesetHasText(changesetText(f))) : named.length > 0;
    if (codeChanged && !changesetAdded)
      failures.push(
        named.length && changesetText
          ? `code files changed, but no changes/ changeset in this diff carries text: ${named.join(', ')}`
          : edited.length
            ? `code files changed, and this diff edits ${edited.join(', ')} but adds no changes/ changeset of its own`
            : 'code files changed but no changes/ changeset was added'
      );
  }
  /* 10 · A BUILD OUTPUT IN THE DIFF — BLOCKING (GENERATED-OUT-OF-PRS §5.3 stage 4; advisory in stage 2).
     `buildOutputs` is the subset of `files` that `rebase-safe.mjs --build-outputs` names: generated
     paths a rebuild on `main` re-earns, without `provenance/**` or a regen fixture. CI builds before
     it judges (stage 1), and the walker's regeneration PR carries these paths after the merge
     (stage 3), so an author PR no longer carries them. `null` means the builder list could not be
     read, reported as not evaluated. The walker's regeneration PR and a release PR are exempt by their declared head branch. */
  if (buildOutputs) {
    checked.push('no-build-outputs');
    const exempt = typeof headRef === 'string' && (headRef.startsWith(REGEN_BRANCH_PREFIX) || RELEASE_BRANCH_RE.test(headRef));
    if (buildOutputs.length && !exempt) {
      failures.push(
        `${buildOutputs.length} build output(s) in the diff: ${buildOutputs.slice(0, 5).join(', ')}${buildOutputs.length > 5 ? ', …' : ''}. The walker's regeneration PR carries them after the merge. Restore main's copy with \`git checkout origin/main -- <path>\` and commit; keep provenance/ and the regen fixtures`
      );
    }
  }
  return { failures, checked, advisories };
}

/* A changeset carries text when something other than white space follows its front matter.
   A null text (the head does not carry the file) carries none. */
export function changesetHasText(text) {
  if (typeof text !== 'string') return false;
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '');
  return /\S/.test(body);
}

/* The local arm evaluates 1 check of ELIGIBLE_CHECKS, so a clean run is UNDERPOWERED, never PASS
   (Tern batch 109 A2): the body checks and the diff checks need a PR context. */
export function localStatus(failures) {
  if (failures.length) return { status: 'FAIL', reason: failures.join('; ') };
  return {
    status: 'UNDERPOWERED',
    reason: `1 of ${ELIGIBLE_CHECKS} checks evaluated: the ${ELIGIBLE_CHECKS - 1} body and diff checks need a PR context`
  };
}

export function selftest() {
  /* A caller can hold `GIT_DIR`, and `git init` below would then write to that repository (`git-env.mjs`). */
  dropCallerGitEnv();
  const fail = [];
  let ran = 0;
  const ok = (c, w) => {
    ran += 1;
    if (!c) fail.push(w);
  };
  const good = 'Rule 0: `doc-search "x"` → a.md\n\nbody\n\nFleet-Session: Magpie';
  const has = (r, frag) => r.failures.some((f) => f.includes(frag));

  // CONTROL — a compliant body with a compliant file list must pass, or the gate blocks everything.
  const clean = checkCompliance({ body: good, files: ['tools/x.mjs', 'changes/2026-10-10-x.md'], ste: [], steChecked: 1, prStates: {}, newDocs: [], freshness: [], buildOutputs: [] });
  ok(clean.failures.length === 0, 'CONTROL: a compliant body and changeset pass');
  ok(clean.advisories.length === 0, 'CONTROL: a diff with no build output carries no advisory');

  /* A1 · A CHANGESET IS ITS TEXT, not its name (Tern batch 109). */
  const csBase = { body: good, files: ['tools/x.mjs', 'changes/2026-10-10-x.md'], ste: [], steChecked: 1, prStates: {}, newDocs: [], freshness: [], buildOutputs: [] };
  const csWith = (text) => checkCompliance({ ...csBase, changesetText: () => text });
  ok(csWith('---\nbump: patch\n---\n\nFix the thing.\n').failures.length === 0, 'A1 CONTROL: a changeset with text passes');
  ok(has(csWith(''), 'carries text: changes/2026-10-10-x.md'), 'A1: a 0-byte changeset fails, and the failure names it');
  ok(has(csWith('---\nbump: patch\ntype: fixed\n---\n  \n'), 'carries text'), 'A1: a changeset with front matter only fails');
  ok(has(csWith(null), 'carries text'), 'A1: a changeset the head does not carry (deleted) does not count');
  ok(changesetHasText('No front matter, but text.') && !changesetHasText(' \n\t'), 'A1: text with no front matter counts, and white space alone does not');

  /* A2 · THE LOCAL ARM IS UNDERPOWERED, never a PASS over 1 check of 10. */
  const ls = localStatus([]);
  ok(ls.status === 'UNDERPOWERED' && /1 of 10/.test(ls.reason), 'A2: a clean local run is UNDERPOWERED and names 1 of 10');
  ok(Verdict.validate(verdictOf({ status: ls.status, failures: [], checked: ['new-doc-writing-rules'], reason: ls.reason })).ok, 'A2: the UNDERPOWERED verdict validates');
  ok(localStatus(['x']).status === 'FAIL', 'A2: a local finding still FAILS');

  /* CHECK 10 · A BUILD OUTPUT IN THE DIFF FAILS THE PR, and the regeneration branch is exempt. */
  const withBundle = { body: good, files: ['oxydex-dsp.js', 'OxyDex.html', 'changes/2026-10-10-x.md'], ste: [], steChecked: 1, prStates: {}, newDocs: [], freshness: [] };
  const blk = checkCompliance({ ...withBundle, buildOutputs: ['OxyDex.html'] });
  ok(blk.failures.length === 1 && blk.failures[0].includes('OxyDex.html'), 'CHECK 10: a build output in the diff fails the PR and is named');
  ok(blk.advisories.length === 0, 'CHECK 10: the finding is a failure, not an advisory');
  ok(checkCompliance({ ...withBundle, buildOutputs: [] }).failures.length === 0, 'CHECK 10 CONTROL: a source-only diff passes');
  ok(checkCompliance({ ...withBundle, buildOutputs: ['OxyDex.html'], headRef: `${REGEN_BRANCH_PREFIX}5254-abcde` }).failures.length === 0, 'CHECK 10: the walker regeneration branch is exempt');
  ok(checkCompliance({ ...withBundle, buildOutputs: ['OxyDex.html'], headRef: 'claude/regen-walker' }).failures.length === 1, 'CHECK 10: a branch that only resembles the prefix is not exempt');
  ok(checkCompliance({ ...withBundle, buildOutputs: ['OxyDex.html'], headRef: 'claude/release-2.35.0-tmu' }).failures.length === 0, 'CHECK 10: a release branch is exempt');
  ok(checkCompliance({ ...withBundle, buildOutputs: ['OxyDex.html'], headRef: 'claude/release-notes-k9r' }).failures.length === 1, 'CHECK 10: a branch named release without a semver is not exempt');
  const unread = checkCompliance({ ...withBundle, buildOutputs: null });
  ok(!unread.checked.includes('no-build-outputs'), 'CHECK 10: an unread builder list reports the check as not evaluated');

  // BOT EXEMPTION — a dependabot manifest-only diff is out of scope; anything else is not.
  ok(botManifestOnly({ author: 'dependabot[bot]', files: ['capture-host/requirements.txt'] }), 'BOT: a dependabot requirements bump is exempt');
  ok(botManifestOnly({ author: 'dependabot[bot]', files: ['.github/workflows/no-network.yml', 'package-lock.json'] }), 'BOT: a dependabot actions + lockfile bump is exempt');
  ok(!botManifestOnly({ author: 'dependabot[bot]', files: ['capture-host/requirements.txt', 'capture-host/capture.py'] }), 'BOT: code on a bot branch loses the exemption');
  ok(!botManifestOnly({ author: 'dependabot[bot]', files: null }), 'BOT: no diff earns no exemption');
  ok(!botManifestOnly({ author: 'dependabot[bot]', files: [] }), 'BOT: an empty diff earns no exemption');
  // QUEUE BATCH — the app's author AND its branch prefix, never one alone.
  ok(queueBatch({ author: 'mergify[bot]', headRef: `${QUEUE_BRANCH_PREFIX}main/abc123` }), 'QUEUE: a Mergify batch PR is exempt');
  ok(!queueBatch({ author: 'Plantucha', headRef: `${QUEUE_BRANCH_PREFIX}main/abc123` }), 'QUEUE: a person on a queue branch is not exempt');
  ok(!queueBatch({ author: 'mergify[bot]', headRef: 'claude/x-k9q' }), 'QUEUE: the bot on another branch is not exempt');
  ok(!queueBatch({ author: 'mergify[bot]', headRef: null }), 'QUEUE: an unread head ref earns no exemption');
  ok(!botManifestOnly({ author: 'Plantucha', files: ['capture-host/requirements.txt'] }), 'BOT: a person bumping a manifest is still checked');
  ok(clean.checked.length === ELIGIBLE_CHECKS, 'CONTROL: every check was evaluated, so the pass is not a skip');
  /* THE POPULATION BOUND. Twice on 2026-10-12 the verdict's `eligible` stayed one below the checks that
     ran (6 of 7, then 7 of 8 after #3510), so `--json` threw on every full PR context: excluded = -1 fails Verdict.validate. */
  {
    let na = null;
    try {
      na = verdictOf({ status: 'NOT_APPLICABLE', failures: [], checked: ['bot-manifest-scope'], reason: 'a bot PR' });
    } catch (e) {
      na = { threw: e.message };
    }
    ok(na && na.status === 'NOT_APPLICABLE' && na.result === null, 'a NOT_APPLICABLE arm is a valid verdict with result null, never a throw');
  }
  ok(verdictOf({ status: 'PASS', failures: [], checked: clean.checked }).population.excluded === 0, 'a full run validates as a verdict — excluded is 0, never negative');

  /* PLANTED VIOLATION 8 — a quoted verdict older than the code. The plant is #3506's shape: a local
     mutation verdict in the body, then a push that moves a file the PR changes. */
  const vObj = (commit) => JSON.stringify({ schema: 'tepna.verdict/1', gate: 'mutate', status: 'FAIL', producedBy: { tool: 't', commit } });
  const quoted = `${good}\n\n\`\`\`json\n${vObj('22e9f71f')}\n\`\`\``;
  const ex = extractVerdicts(quoted);
  ok(ex.length === 1 && ex[0].commit === '22e9f71f' && ex[0].gate === 'mutate', 'the extractor finds a fenced verdict and reads its commit');
  ok(extractVerdicts(`a {not json} b ${vObj('abc1234')} c {"schema":"other/1"}`).length === 1, 'prose braces and other schemas are not verdicts');
  ok(
    extractVerdicts(JSON.stringify({ schema: 'tepna.verdict/1', gate: 'g', result: { note: 'a } in a string' }, producedBy: { commit: 'abc1234' } })).length === 1,
    'a brace inside a string does not end the object'
  );
  ok(extractVerdicts(`${vObj('aaaaaaa')} and ${vObj('bbbbbbb')}`).length === 2, 'two verdicts are both read');
  ok(
    extractVerdicts(JSON.stringify({ schema: 'tepna.verdict/1', gate: 'g', result: { note: 'a " } b' }, producedBy: { commit: 'abc1234' } })).length === 1,
    'an escaped quote inside a string does not end the string, so the brace after it does not end the object'
  );
  ok(extractVerdicts('').length === 0 && extractVerdicts('{ unclosed').length === 0, 'CONTROL: an empty or torn body yields nothing');
  const stale = [{ gate: 'mutate', commit: '22e9f71f', state: 'stale', moved: ['oxydex-dsp.js'] }];
  ok(has(checkCompliance({ body: quoted, files: null, freshness: stale }), 'is stale'), 'a verdict older than a PR file is caught');
  ok(has(checkCompliance({ body: quoted, files: null, freshness: stale }), 'oxydex-dsp.js'), '…and the failure names the file that moved');
  ok(has(checkCompliance({ body: quoted, files: null, freshness: [{ gate: 'g', commit: 'abc1234', state: 'foreign' }] }), 'not in this PR'), 'a verdict on a dropped commit is caught');
  ok(has(checkCompliance({ body: quoted, files: null, freshness: [{ gate: 'g', commit: 'abc1234', state: 'unresolved' }] }), 'does not resolve'), 'a verdict on an unknown commit is caught');
  ok(has(checkCompliance({ body: quoted, files: null, freshness: [{ gate: 'g', commit: null, state: 'no-commit' }] }), 'names no producedBy.commit'), 'a verdict with no commit is caught');
  ok(!checkCompliance({ body: quoted, files: null, freshness: [{ gate: 'g', commit: 'abc1234', state: 'fresh', moved: [] }] }).failures.length, 'CONTROL: a fresh verdict passes');
  ok(
    !checkCompliance({ body: quoted, files: null, freshness: [{ gate: 'g', commit: 'abc1234', state: 'base' }] }).failures.length,
    'CONTROL: a verdict about the base branch is evidence about main and passes'
  );
  ok(!checkCompliance({ body: quoted, files: null }).checked.includes('quoted-verdict-is-fresh'), 'git not consulted ⇒ the check is NOT evaluated, not passed');

  // PLANTED VIOLATION 5 — the body fails the writing rules (owner, 2026-10-12: the linter bites).
  const passive = [{ line: 3, rule: 'passive', detail: '"was measured"' }];
  ok(has(checkCompliance({ body: good, files: null, ste: passive }), 'writing rules'), 'a writing-rules finding is caught');
  ok(has(checkCompliance({ body: good, files: null, ste: passive }), 'line 3 passive'), '…and the failure names the line and the rule');
  ok(!has(checkCompliance({ body: good, files: null, ste: [] }), 'writing rules'), 'CONTROL: no finding, no failure');
  ok(!checkCompliance({ body: good, files: null, ste: null }).checked.includes('ste-writing-rules'), 'lint not run ⇒ the check is reported as NOT evaluated, not as passed');

  /* PLANTED VIOLATION 5b — THE BODY THE RULES NEVER READ. An empty finding list had two causes and
     this check read both as clean. The planted body is #3480's shape: a Rule 0 line, a heading, a
     table carrying the prose, and the trailer. Every one of those lines is skipped by form
     (tools/ste-lint.mjs §scan), so the linter returns no finding from no line. The real #3480 body
     measured `checked: 4, excluded: 24` — four prose lines out of twenty-eight — and this planted
     one takes the limit case, where nothing at all is examined. */
  const tabled = [
    'Rule 0: `doc-search "x"` → a.md',
    '',
    '## 1 · What moved',
    '',
    '| key | why it closes |',
    '|---|---|',
    '| `2026-10-12-a-row` | The tag list is now single-sourced, and the sidecar is box-wide. |',
    '',
    'Fleet-Session: Magpie'
  ].join('\n');
  const tabledChecked = steScan(tabled).checked;
  ok(tabledChecked === 0, 'the planted body really is unread — the linter examines 0 of its lines');
  ok(steFindings(tabled, readGlossary()).length === 0, '…and it therefore reports 0 findings, which is the trap');
  ok(has(checkCompliance({ body: tabled, files: null, ste: [], steChecked: tabledChecked }), 'examined 0 lines'), 'a body the rules never read is caught');
  ok(has(checkCompliance({ body: tabled, files: null, ste: [], steChecked: 0 }), 'table cell'), '…and the failure names where the prose is hiding');
  ok(!has(checkCompliance({ body: good, files: null, ste: [], steChecked: 1 }), 'examined 0 lines'), 'CONTROL: one examined line is enough — the check is about zero, not about coverage');
  ok(!checkCompliance({ body: good, files: null, ste: [], steChecked: null }).checked.includes('ste-population'), 'population not measured ⇒ NOT evaluated, not passed');
  ok(!has(checkCompliance({ body: '', files: null, ste: [], steChecked: 0 }), 'examined 0 lines'), "CONTROL: an EMPTY body is check 1's business, not this one");
  ok(!has(checkCompliance({ body: '\n  \n', files: null, ste: [], steChecked: 0 }), 'examined 0 lines'), 'CONTROL: a whitespace-only body is not a hidden-prose body either');
  /* The real #3480 body is 42 lines and is not pasted here. The shape above reproduces its defect;
     the measured numbers for the merged body live in the changeset and in the residue row
     `2026-10-12-ste-lint-skips-table-cells`. */
  // …and the import is LIVE: the real linter over a planted passive sentence, with the real glossary.
  const live = steFindings(`${good}\n\nThe value was measured by the tool.`, readGlossary());
  ok(
    live.some((x) => x.rule === 'passive'),
    'the real linter reports the planted passive sentence'
  );
  ok(steFindings(good, readGlossary()).length === 0, 'CONTROL: the compliant body has no finding');

  /* PLANTED VIOLATION 6 — a closing keyword next to an OPEN number. The planted body is the real
     one: #3480 said `fixed #3476` in a table cell and the squash closed #3476 six seconds after it
     merged. The backticks are kept in the fixture on purpose, because they did not help. */
  const closer = `${good}\n\n| row | state |\n|---|---|\n| a-row | \`fixed #3476\` |`;
  const openTarget = { 3476: 'OPEN' };
  ok(has(checkCompliance({ body: closer, files: null, prStates: openTarget }), 'still-open #3476'), 'a closing keyword next to an open PR number is caught');
  ok(has(checkCompliance({ body: closer, files: null, prStates: openTarget }), 'line 9'), '…and the failure names the line');
  ok(has(checkCompliance({ body: closer, files: null, prStates: openTarget }), 'the #3476 closure'), '…and it gives the wording that fixes it');
  // CONTROLS. A merged or closed target is harmless; so is the wording this gate asks for.
  ok(!checkCompliance({ body: closer, files: null, prStates: { 3476: 'MERGED' } }).failures.length, 'CONTROL: a MERGED target passes');
  ok(!checkCompliance({ body: closer, files: null, prStates: { 3476: 'CLOSED' } }).failures.length, 'CONTROL: an already-closed target passes');
  ok(!checkCompliance({ body: `${good}\n\nthe #3476 closure landed`, files: null, prStates: openTarget }).failures.length, 'CONTROL: "the #N closure" is the accepted wording');
  ok(!checkCompliance({ body: `${good}\n\nthis fixed the defect`, files: null, prStates: openTarget }).failures.length, 'CONTROL: a keyword with no number is not a citation');
  ok(!checkCompliance({ body: `${good}\n\nsee #3476 for the rest`, files: null, prStates: openTarget }).failures.length, 'CONTROL: a number with no keyword is not a citation');
  ok(!checkCompliance({ body: `${good}\n\nthe fixed-point of #3476`, files: null, prStates: openTarget }).failures.length, 'CONTROL: a hyphenated word is not the keyword');
  // SELF-CITATION is exempt — merging closes the PR anyway, and the residue-row rule prescribes it.
  ok(!checkCompliance({ body: closer, files: null, prStates: openTarget, self: '3476' }).failures.length, 'CONTROL: a body closing ITSELF is exempt');
  ok(has(checkCompliance({ body: closer, files: null, prStates: openTarget, self: '3999' }), 'still-open'), '…and the exemption is for its own number only');
  // AN UNRESOLVED number fails, because the remedy is a reword and the citation is wrong anyway.
  ok(has(checkCompliance({ body: closer, files: null, prStates: { 9999: 'MERGED' } }), 'does not resolve'), 'a cited number that does not resolve is caught');
  ok(has(checkCompliance({ body: closer, files: null, prStates: { 3476: 'UNKNOWN' } }), 'does not resolve'), 'an UNKNOWN state is caught, not read as a pass');
  // NO RESOLVER ⇒ the check is reported as not evaluated. Fail-open on absence is deliberate: see
  // the comment on the check. The verdict's population makes the skip visible.
  ok(!checkCompliance({ body: closer, files: null }).checked.includes('no-closing-keyword-on-an-open-pr'), 'no resolver ⇒ the check is NOT evaluated, not passed');
  ok(!checkCompliance({ body: closer, files: null }).failures.length, '…and it does not fail either');
  // THE THREE REFERENCE FORMS GitHub acts on, all caught by the extractor.
  ok(citedClosures('closes owner/repo#12').length === 1, 'the cross-repo form owner/repo#N is a citation');
  ok(citedClosures('resolved https://github.com/acme/here/pull/12')[0].number === '12', 'the full URL form is a citation');
  ok(citedClosures('Fixes: #12')[0].number === '12', 'a colon after the keyword is still a citation');
  ok(citedClosures('fixed #1 and closes #2').length === 2, 'two citations on one line are both reported');
  ok(citedClosures('').length === 0, 'CONTROL: an empty body cites nothing');

  // PLANTED VIOLATION 1 — no Rule 0 line at all (what #3377 went red on).
  ok(has(checkCompliance({ body: 'no evidence line\n\nFleet-Session: Magpie', files: null }), 'Rule 0'), 'a missing Rule 0 line is caught');
  // …and the message names the convention rather than overstating the enforced rule.
  ok(has(checkCompliance({ body: 'x', files: null }), 'FIRST line'), 'the message points at the convention it cannot enforce');

  // PLANTED VIOLATION 2 — no trailer.
  ok(has(checkCompliance({ body: 'Rule 0: q → a', files: null }), 'Fleet-Session'), 'a missing Fleet-Session trailer is caught');
  ok(has(checkCompliance({ body: 'Rule 0: q → a\n\nFleet-Session:', files: null }), 'Fleet-Session'), 'a trailer with no session name is caught');

  // PLANTED VIOLATION 3 — code moved with no changeset.
  ok(has(checkCompliance({ body: good, files: ['oxydex-dsp.js'] }), 'changeset'), 'code changed with no changeset is caught');
  ok(has(checkCompliance({ body: good, files: ['tools/x.sh'] }), 'changeset'), 'a shell script is code: a .sh-only PR with no changeset is caught');
  ok(has(checkCompliance({ body: good, files: ['tools/x.mjs', 'changes/x.txt'] }), 'changeset'), 'a non-.md file under changes/ is not a changeset');
  ok(!has(checkCompliance({ body: good, files: ['tools/x.mjs', 'changes/x.md'] }), 'changeset'), 'CONTROL: a .md under changes/ is one');
  // CONTROLS for it: a bundle alone is generated, and a changes/-only PR is not a code change.
  ok(!has(checkCompliance({ body: good, files: ['OxyDex.html'] }), 'changeset'), 'CONTROL: a BUNDLE alone needs no changeset — it is generated');
  ok(!has(checkCompliance({ body: good, files: ['briefs/X-BRIEF.md'] }), 'changeset'), 'CONTROL: a doc-only PR needs no changeset');

  // PLANTED VIOLATION 4 — a computeHash move without the verbatim corpus sentence.
  ok(has(checkCompliance({ body: good, files: ['clock.js', 'changes/a.md'], computeHashMoved: true }), 'corpus re-verification'), 'a computeHash move without the corpus sentence is caught');
  ok(
    !has(checkCompliance({ body: `${good}\n\n${CORPUS_SENTENCE}`, files: ['clock.js', 'changes/a.md'], computeHashMoved: true }), 'corpus re-verification'),
    'CONTROL: the verbatim sentence satisfies it'
  );

  // PLANTED VIOLATION 7 — a new Markdown file with a finding.
  const newBad = [{ path: 'briefs/X-2026-10-12-BRIEF.md', findings: [{ line: 4, rule: 'passive', detail: '"was written"' }] }];
  ok(has(checkCompliance({ body: good, files: null, newDocs: newBad }), 'new file briefs/X-2026-10-12-BRIEF.md'), 'a new doc with a finding is caught, by path');
  ok(has(checkCompliance({ body: good, files: null, newDocs: newBad }), 'line 4 passive'), '…and the failure names the line and the rule');
  ok(!checkCompliance({ body: good, files: null, newDocs: [{ path: 'a.md', findings: [] }] }).failures.length, 'CONTROL: a clean new doc passes');

  /* THE STAMPED-TEXT EXEMPTION, over the committed synthetic stamps of the stamp tool. alpha and
     gamma come from synthetic authority A, beta from B. Each case is a made-up head. */
  {
    const openssl = resolveOpenssl();
    ok(Boolean(openssl), 'an openssl program is on this host (the stamped-text cases need one)');
    const caArgs = ['-CAfile', join(STAMP_FIXTURE_DIR, 'synthetic-roots.pem')];
    const A = 'Synthetic Authority A (not a real authority)';
    const B = 'Synthetic Authority B (not a real authority)';
    const pins = { alpha: A, beta: B, gamma: A };
    const fx = (n) => readFileSync(join(STAMP_FIXTURE_DIR, n));
    const headOf = (dir, stamps, text = fx('synthetic.txt')) => {
      const blobs = { [`${dir}/t.md`]: text };
      for (const st of stamps) blobs[`${dir}/t.md.${st}.tsr`] = fx(`synthetic.txt.${st}.tsr`);
      return { read: (p) => blobs[p], list: () => Object.keys(blobs).map((k) => k.slice(dir.length + 1)), openssl, caArgs, pins, limitMs: Date.UTC(2100, 0, 1) };
    };
    const finding = [{ line: 4, rule: 'passive', detail: '"was written"' }];
    const entry = (path, io) => withStamp({ path, findings: finding, checked: 3, nonBlank: 3 }, io);
    const P = 'pre-statements/t.md';
    const two = entry(P, headOf('pre-statements', ['alpha', 'beta']));
    ok(two.stamp?.ok === true, 'two authorities sign the bytes: the stamps hold');
    const exempt = checkCompliance({ body: good, files: null, newDocs: [two] });
    ok(!exempt.failures.length, 'a stamped text with a finding is not a failure');
    ok(exempt.advisories.length === 1 && exempt.advisories[0].includes(P) && exempt.advisories[0].includes('1 finding'), '…and the gate names the text and its finding count');
    ok(!newDocFailures([two]).length, '…and the local run agrees');
    for (const [label, e] of [
      ['one stamp only', entry(P, headOf('pre-statements', ['alpha']))],
      ['two stamps of ONE authority', entry(P, headOf('pre-statements', ['alpha', 'gamma']))],
      ['no stamp', entry(P, headOf('pre-statements', []))],
      ['one byte changed after the stamps', entry(P, headOf('pre-statements', ['alpha', 'beta'], Buffer.concat([fx('synthetic.txt'), Buffer.from('x')])))],
      ['no openssl program', entry(P, { ...headOf('pre-statements', ['alpha', 'beta']), openssl: null })],
      ['a real-authority pin over the synthetic stamps', entry(P, { ...headOf('pre-statements', ['alpha', 'beta']), pins: STAMP_PINS })]
    ]) {
      ok(e.stamp?.ok === false, `${label}: the stamps do not hold`);
      const r = checkCompliance({ body: good, files: null, newDocs: [e] });
      ok(has(r, `new file ${P} fails the writing rules`) && has(r, 'no stamped-text exemption: '), `${label}: the finding is a failure, and it says why no exemption held`);
      ok(newDocFailures([e]).length === 1, `${label}: the local run fails too`);
    }
    const outside = entry('briefs/t.md', headOf('briefs', ['alpha', 'beta']));
    ok(
      outside.stamp === undefined && has(checkCompliance({ body: good, files: null, newDocs: [outside] }), 'new file briefs/t.md'),
      'two good stamps in ANOTHER folder: no stamp is read and the finding fails'
    );
    /* THE LIMIT IN TIME, one test on each side. The times come from the two committed stamps themselves. */
    const good2 = headOf('pre-statements', ['alpha', 'beta']);
    const fxDir = mkdtempSync(join(tmpdir(), 'prc-limit-'));
    for (const n of ['synthetic.txt', 'synthetic.txt.alpha.tsr', 'synthetic.txt.beta.tsr']) writeFileSync(join(fxDir, n), fx(n));
    const times = checkText(join(fxDir, 'synthetic.txt'), { openssl, caArgs, pins }).stamps.map((st) => stampTimeMs(st.time));
    rmSync(fxDir, { recursive: true, force: true });
    ok(times.length === 2 && times.every((t) => Number.isFinite(t)), 'the gate reads the time of both synthetic stamps');
    const latest = Math.max(...times);
    ok(stampsHold(P, { ...good2, limitMs: latest + 1000 }).ok === true, 'BEFORE the limit: both stamps are older by one second, and the exemption holds');
    const late = entry(P, { ...good2, limitMs: latest });
    ok(late.stamp?.ok === false && late.stamp.why.includes('the exemption ends at'), 'AT the limit: the later stamp is not before it, so no exemption');
    ok(has(checkCompliance({ body: good, files: null, newDocs: [late] }), 'the exemption ends at'), '…and the failure of the gate says so');
    /* The committed stamps share one second, so the mixed cases use made-up stamp rows. */
    const LIM = STAMPED_TEXT_LIMIT_MS;
    const before = { service: 'alpha', time: 'Dec 25 18:42:31 2026 GMT' };
    const after = { service: 'beta', time: 'Dec 26 00:00:00 2026 GMT' };
    ok(stampAfterLimit([before, { service: 'beta', time: 'Dec 25 23:59:59 2026 GMT' }], LIM) === null, 'two made-up stamps of 25 December are before the limit');
    ok(
      /the stamp "beta" shows Dec 26 00:00:00 2026 GMT, and the exemption ends at 2026-12-26 00:00:00 UTC/.test(stampAfterLimit([before, after], LIM) || ''),
      'the SECOND stamp at midnight: refused, by name and time'
    );
    ok(/the stamp "beta"/.test(stampAfterLimit([after, before], LIM) || ''), 'the FIRST stamp at midnight: refused');
    ok(/the stamp "gamma"/.test(stampAfterLimit([before, before, { service: 'gamma', time: 'Jan  3 10:00:00 2027 GMT' }], LIM) || ''), 'a THIRD stamp after the limit: refused');
    ok(/cannot read the time of the stamp "beta"/.test(stampAfterLimit([before, { service: 'beta', time: null }], LIM) || ''), 'a stamp with no readable time: refused, never passed');
    ok(stampAfterLimit([], LIM) === null, 'CONTROL: no stamp gives no time reason (the two-authority rule refuses that text first)');
    ok(stampsHold(P, { ...good2, limitMs: undefined }).ok === latest < STAMPED_TEXT_LIMIT_MS, 'with no limit given, the limit of the gate applies');
    ok(STAMPED_TEXT_LIMIT_MS === 1798243200000, 'the limit of the gate is 2026-12-26 00:00:00 UTC');
    ok(stampTimeMs('Dec 25 18:42:31 2026 GMT') === Date.UTC(2026, 11, 25, 18, 42, 31), 'the time line of openssl reads as its UTC instant');
    ok(stampTimeMs('Jan  5 00:00:00.123 2027 GMT') === Date.UTC(2027, 0, 5), '…with a one-digit day and a fraction of a second');
    ok(
      stampTimeMs('Dec 25 23:59:59 2026 GMT') < STAMPED_TEXT_LIMIT_MS && stampTimeMs('Dec 26 00:00:00 2026 GMT') === STAMPED_TEXT_LIMIT_MS,
      'the last second of 25 December is before the limit, and midnight is the limit'
    );
    for (const badTime of ['2026-12-25T18:42:31Z', 'Dec 25 18:42:31 2026', 'Feb 30 10:00:00 2026 GMT', 'Dec 25 24:00:00 2026 GMT', 'Foo 25 10:00:00 2026 GMT', '', null])
      ok(stampTimeMs(badTime) === null, `a time the gate cannot read is null, never a number: ${JSON.stringify(badTime)}`);
    /* A sub-folder. The head gives the text there and both stamps where the check looks for them, so only the path rule can refuse. */
    const flat = headOf('pre-statements', ['alpha', 'beta']);
    const sub = stampsHold('pre-statements/sub/t.md', { ...flat, read: (p) => flat.read(p.replace('/sub/', '/')) });
    ok(sub.ok === false && sub.why.includes('not a text in pre-statements/'), 'a text in a sub-folder of pre-statements/ gets no exemption, by the path rule');
    let calls = 0;
    const cleanEntry = withStamp({ path: P, findings: [], checked: 3, nonBlank: 3 }, { read: () => (calls += 1), list: () => [] });
    ok(cleanEntry.stamp === undefined && calls === 0, 'a clean text in pre-statements/ is not sent to the stamp check');
    const tabled = withStamp({ path: P, findings: [], checked: 0, nonBlank: 2 }, headOf('pre-statements', ['alpha']));
    ok(tabled.stamp?.ok === false && has(checkCompliance({ body: good, files: null, newDocs: [tabled] }), 'examined 0 lines'), 'an unread text with one stamp still fails as unread');
  }
  ok(!checkCompliance({ body: good, files: null, newDocs: [] }).failures.length, 'CONTROL: a PR that adds no doc passes');
  ok(checkCompliance({ body: good, files: null, newDocs: [] }).checked.includes('new-doc-writing-rules'), '…and the check still says it ran');
  ok(!checkCompliance({ body: good, files: null }).checked.includes('new-doc-writing-rules'), 'newDocs not resolved ⇒ NOT evaluated, not passed');
  {
    /* THE LOCAL RUN: a changeset with a 30-word sentence must red `npm run check`, not only CI. */
    const long =
      '---\nbump: patch\n---\n\nThis sentence about the board and the timer and the sandbox and the box goes on and on past the limit that the writing rules set for any description here.\n';
    const files = { 'changes/a.md': long, 'changes/b.md': '---\nbump: patch\n---\n\nThe gate reads the file.\n', 'tools/x.mjs': '' };
    const run = (cmd) => (cmd.startsWith('git rev-parse') ? 'abc' : cmd.includes('...') ? 'changes/a.md\ntools/x.mjs' : cmd.startsWith('git ls-files') ? 'changes/b.md\nchanges/gone.md' : '');
    const read = (p) => {
      if (!(p in files)) throw new Error('ENOENT');
      return files[p];
    };
    const docs = localNewDocs(run, read);
    ok(docs.length === 2, 'local: committed and untracked Markdown files are both read, a deleted one is skipped');
    const fails = newDocFailures(docs);
    ok(fails.length === 1 && fails[0].includes('changes/a.md') && fails[0].includes('long-sentence'), 'local: the long changeset sentence fails, by path and rule');
    ok(
      localNewDocs(() => {
        throw new Error('no origin/main');
      }, read) === null,
      'local: no origin/main ⇒ null, NOT_RUN, never a pass'
    );
  }

  /* NO FILE LIST ⇒ THE DIFF CHECKS ARE NOT EVALUATED, and that is visible in `checked` rather than
     being indistinguishable from passing them. */
  const bodyOnly = checkCompliance({ body: good, files: null });
  ok(bodyOnly.checked.length === 2 && !bodyOnly.checked.includes('changeset-for-code-change'), 'without a diff the file checks are reported as NOT evaluated, not as passed');

  /* THE RANGE IS THE PR'S OWN. A throwaway repository: the branch adds `changes/b.md`, then main
     deletes `changes/a.md` the way a release consumes its changesets. Only `b.md` is the PR's. */
  const repo = mkdtempSync(join(tmpdir(), 'pr-compliance-range-'));
  try {
    const g = (c) => execSync(`git -c user.name=t -c user.email=t@t -c commit.gpgsign=false ${c}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    g('init -q -b main');
    mkdirSync(join(repo, 'changes'));
    writeFileSync(join(repo, 'changes/a.md'), 'a\n');
    g('add changes/a.md');
    g('commit -q -m base');
    g('checkout -q -b pr');
    writeFileSync(join(repo, 'changes/b.md'), 'b\n');
    g('add changes/b.md');
    g('commit -q -m pr');
    g('checkout -q main');
    g('rm -q changes/a.md');
    g('commit -q -m release');
    const added = (range) => g(`diff --diff-filter=A --name-only ${range}`).split('\n').filter(Boolean);
    ok(added(prRange('main', 'pr')).join() === 'changes/b.md', 'a branch cut before a release adds only its own file');
    ok(added('main..pr').includes('changes/a.md'), 'CONTROL: two dots read the deleted changeset as a new file');
  } catch (e) {
    ok(false, `the range fixture ran: ${e.message}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }

  /* ── THE PLANTS OF 2026-12-22 (board #19284 to #19288, #19342). Each leg below passed on main. ── */
  ok(has(checkCompliance({ ...csBase, body: 'Rule 0: `doc-search "x"` → a.md\n\nFleet-Session:\n\nlater text' }), 'Fleet-Session'), 'N1: an empty trailer with later text fails');
  ok(!has(checkCompliance({ ...csBase, body: good }), 'Fleet-Session'), 'N1 CONTROL: a named trailer passes');

  const vq = '{"schema":"tepna.verdict/1","gate":"g","producedBy":{"commit":"abc1234"}}';
  ok(extractVerdicts(`Use the {name} form, or a lone { here.\n\n${vq}`).length === 1, '#19285: an open brace in the prose does not hide the verdict after it');
  ok(extractVerdicts(`${vq}\n\nA lone { here.`).length === 1, '#19285 CONTROL: an open brace after the verdict changes nothing');

  const vBad = '{"schema": "tepna.verdict/1", "gate": "g", "producedBy": {"commit": "abc1234"},}';
  ok(brokenVerdicts(`text\n\n${vBad}`).join() === '3', 'F3: a verdict with a trailing comma is named by its line');
  ok(brokenVerdicts(`${vq}\n\nUse the {name} form, or a lone { here.`).length === 0, 'F3 CONTROL: a verdict that parses and prose braces are not broken verdicts');
  ok(extractVerdicts(`${vBad}\n\n${vq}`).length === 1, 'F3: the verdict after a broken one is still read');
  ok(
    has(checkCompliance({ ...csBase, freshness: [{ gate: null, commit: null, state: 'unparsable', line: 3 }] }), 'line 3 quotes a tepna.verdict/1 object that does not parse'),
    'F3: a broken verdict fails check 8'
  );

  for (const { file, name } of COMPUTE_HASH_FUNCTIONS) {
    const text = readFileSync(join(ROOT, file), 'utf-8');
    ok(new RegExp(`function\\s+${name}\\s*\\(`).test(text), `#19284: ${file} still defines ${name}`);
    ok(
      computeHashRanges(text).some(([a]) => text.split('\n')[a - 1].includes(name)),
      `#19284: check 3 finds the body of ${name} in ${file}`
    );
  }
  ok(
    JSON.stringify(computeHashRanges('const a = 1;\nfunction computeHashFromText(t) {\n  if (t) {\n    return 1;\n  }\n  return 2;\n}\nfunction other() {}\n')) === '[[2,7]]',
    '#19284: the range is the whole function'
  );
  ok(computeHashRanges('function other() {\n  return computeHashFromText(1);\n}\n').length === 0, '#19284 CONTROL: a call is not a definition');

  const cross = citedClosures('This closes Plantucha/Klimbat#12.');
  ok(cross.length === 1 && cross[0].repo === 'Plantucha/Klimbat' && closureKey(cross[0], 'acme/here') === 'Plantucha/Klimbat#12', '#19286: a citation keeps the repository it names');
  ok(closureKey(citedClosures('closes https://github.com/Acme/Here/pull/12')[0], 'acme/here') === '12', '#19286: a URL of this repository resolves under the bare number');
  ok(
    has(
      checkCompliance({ ...csBase, body: `${good}\n\nThis closes Plantucha/Klimbat#12.`, prStates: { 12: 'CLOSED', 'Plantucha/Klimbat#12': 'OPEN' }, repo: 'acme/here' }),
      'still-open Plantucha/Klimbat#12'
    ),
    '#19286: a closed #12 here does not clear an open #12 in the named repository'
  );
  ok(
    has(checkCompliance({ ...csBase, body: `${good}\n\nThis closes Plantucha/Klimbat#12.`, prStates: { 12: 'CLOSED' }, repo: 'acme/here' }), 'cites Plantucha/Klimbat#12'),
    '#19286: a cross-repo citation that was not resolved there fails'
  );
  ok(
    checkCompliance({ ...csBase, body: `${good}\n\nThis closes #12.`, prStates: { 12: 'CLOSED' }, repo: 'acme/here' }).failures.length === 0,
    '#19286 CONTROL: a closed number of this repository passes'
  );

  const editedOld = { ...csBase, files: ['tools/x.mjs', 'changes/old.md'], addedFiles: [] };
  ok(has(checkCompliance(editedOld), 'edits changes/old.md but adds no changes/ changeset of its own'), '#19287: an edit of an old changeset is not a changeset for this change');
  ok(checkCompliance({ ...editedOld, files: ['tools/x.mjs', 'changes/old.md', 'changes/new.md'], addedFiles: ['changes/new.md'] }).failures.length === 0, '#19287 CONTROL: an added changeset passes');

  ok(
    has(checkCompliance({ ...csBase, newDocs: [{ path: 'briefs/T.md', findings: [], checked: 0, nonBlank: 3 }] }), 'examined 0 lines of the new file briefs/T.md'),
    '#19288: a new file with 0 lines examined fails'
  );
  ok(checkCompliance({ ...csBase, newDocs: [{ path: 'briefs/T.md', findings: [], checked: 2, nonBlank: 3 }] }).failures.length === 0, '#19288 CONTROL: a new file with examined lines passes');
  const tableDoc = newDocEntry('briefs/T.md', '| a | b |\n|---|---|\n| The gate was run by the tool. | x |\n', readGlossary());
  ok(tableDoc.checked === 0 && tableDoc.nonBlank === 3, '#19288: the scan of a file in tables reports 0 lines examined of 3');
  ok(newDocFailures([tableDoc]).length === 1, '#19288: the local arm refuses the same file');

  ok(
    unexaminedChecks({ base: 'a', files: ['x'], newDocs: null, buildOutputs: [] })
      .join()
      .startsWith('new-doc-writing-rules'),
    'F1: check 7 with no list is named as unexamined'
  );
  ok(
    unexaminedChecks({ base: 'a', files: ['x'], newDocs: [], buildOutputs: null })
      .join()
      .startsWith('no-build-outputs'),
    'F1: check 10 with no list is named as unexamined'
  );
  ok(unexaminedChecks({ base: 'a', files: ['x'], newDocs: [], buildOutputs: [] }).length === 0, 'F1 CONTROL: two lists that were read name nothing');
  ok(unexaminedChecks({ base: null, files: null, newDocs: null, buildOutputs: null }).length === 0, 'F1 CONTROL: with no diff the diff error is the failure');

  /* F2 · THE NAMES, on a real repository: one name with a non-ASCII byte, one with shell characters. */
  const repoZ = mkdtempSync(join(tmpdir(), 'pr-compliance-names-'));
  try {
    const gz = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: repoZ, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    gz('init', '-q', '-b', 'main');
    mkdirSync(join(repoZ, 'tools'));
    mkdirSync(join(repoZ, 'docs'));
    writeFileSync(join(repoZ, 'tools/base.mjs'), '1\n');
    gz('add', '--', 'tools/base.mjs');
    gz('commit', '-q', '-m', 'base');
    gz('checkout', '-q', '-b', 'pr');
    const odd = ['tools/naïve.mjs', 'docs/cost-$(id)-"5".md'];
    for (const f of odd) writeFileSync(join(repoZ, f), 'x\n');
    gz('add', '--', ...odd);
    gz('commit', '-q', '-m', 'pr');
    const cf = changedFiles('main', 'pr', { cwd: repoZ });
    ok(odd.every((f) => cf.all.includes(f)) && odd.every((f) => cf.added.includes(f)), 'F2: a non-ASCII name and a name with shell characters come back as written');
    ok(has(checkCompliance({ ...csBase, files: cf.all, addedFiles: cf.added }), 'no changes/ changeset was added'), 'F2: tools/naïve.mjs is a code file, so it needs a changeset');
  } catch (e) {
    ok(false, `the names fixture ran: ${e.message}`);
  } finally {
    rmSync(repoZ, { recursive: true, force: true });
  }

  const line = fail.length ? `pr-compliance selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ok: fail.length === 0, ran, fail, line };
}

function verdictOf({ status, failures, checked, reason, advisories = [] }) {
  const v = Verdict.make({
    gate: 'pr-compliance',
    status,
    population: { checked: checked.length, eligible: ELIGIBLE_CHECKS, excluded: ELIGIBLE_CHECKS - checked.length },
    criterion: { name: 'pr-body-and-changeset-satisfy-every-applicable-compliance-check', threshold: 0, unit: 'failed checks', direction: 'eq' },
    /* NOT_RUN examined nothing and NOT_APPLICABLE binds no criterion: verdict.js refuses a result on both (Tern batch 41). */
    result: status === 'NOT_RUN' || status === 'NOT_APPLICABLE' ? null : { checksEvaluated: checked, failures, advisories },
    evidence: ['tools/pr-compliance.mjs', 'CLAUDE.md'],
    reason: reason === undefined ? (status === 'PASS' ? null : failures.join('; ')) : reason,
    producedBy: {
      tool: 'tools/pr-compliance.mjs',
      commit: (() => {
        try {
          return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
        } catch {
          return null;
        }
      })()
    },
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`pr-compliance produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

/** The PR's own change set: from the merge base of `base` and `head` to `head` (three dots). */
export const prRange = (base, head) => `${base}...${head}`;

/** The words for a new file that the writing rules could not read (0 lines examined of a non-empty file). */
export function newDocUnread(path) {
  return `the writing rules examined 0 lines of the new file ${path} — prose in a table cell, a quote or a code fence is not read (tools/ste-lint.mjs §scan), so 0 findings here means nothing was checked. Move the prose out of the table.`;
}

/** One check-7 entry: the findings, and the population the scan examined. */
export function newDocEntry(path, text, glossary) {
  return { path, findings: steFindings(text, glossary), checked: steScan(text).checked, nonBlank: text.split('\n').filter((l) => l.trim()).length };
}

/* THE STAMPED-TEXT EXEMPTION FROM CHECK 7 (Kestrel, board #26322; it waits for the owner's word).
   A text in `pre-statements/` cannot change after its stamps: one changed byte makes each stamp
   false. A finding in such a text has no repair, so the gate could only refuse the record of the
   study for ever. The exemption is narrow. It holds only when the stamp tool verifies the stamps of
   two pinned authorities over the bytes this PR adds. One stamp, two stamps of one authority, a
   changed byte, a file in another folder and a host with no openssl all get no exemption, and the
   failure names the reason. `tools/pre-statement-stamp.mjs stamp` refuses a new text with a
   finding, so this path is for the texts that have their stamps already.

   THE EXEMPTION HAS AN END (Tern, board #26339). Without one, a later author gets two stamps with an
   old checkout, or with a plain request to the two services, and a new text keeps its findings. So
   each stamp must show a time BEFORE the limit below. The authority writes that time and signs it,
   so an author cannot set it. A stamp at the limit or after it gives no exemption. */
export const STAMPED_TEXT_RE = /^pre-statements\/[^/]+\.md$/;
/** 2026-12-26 00:00:00 UTC. The texts that got stamps before the refusal in `stamp` existed are all older. */
export const STAMPED_TEXT_LIMIT_MS = Date.UTC(2026, 11, 26);
const STAMP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * The instant of a stamp, from the line openssl prints (`Dec 25 18:42:31 2026 GMT`, with or without
 * a fraction of a second). Read by regex, never by `Date.parse`. Null when the line has another form
 * or names no real day: a time that the gate cannot read gives no exemption. PURE.
 */
export function stampTimeMs(when) {
  const m = /^([A-Z][a-z]{2}) {1,2}(\d{1,2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d+)? (\d{4}) GMT$/.exec(String(when ?? '').trim());
  if (!m) return null;
  const mon = STAMP_MONTHS.indexOf(m[1]);
  const [day, h, mi, sec, year] = [m[2], m[3], m[4], m[5], m[6]].map(Number);
  if (mon < 0 || h > 23 || mi > 59 || sec > 59) return null;
  const ms = Date.UTC(year, mon, day, h, mi, sec);
  const d = new Date(ms);
  return d.getUTCFullYear() === year && d.getUTCMonth() === mon && d.getUTCDate() === day ? ms : null;
}

/**
 * Why the stamps of a text do not all sit before the limit, or null when they do. It reads EVERY
 * stamp of the text, not only two of them: one late stamp shows that the text was still open to a
 * stamp after the limit. A time that the gate cannot read is a refusal, never a pass. PURE.
 *
 * @param {Array<{service: string, time: string|null}>} stamps
 * @param {number} limitMs
 * @returns {string|null}
 */
export function stampAfterLimit(stamps, limitMs) {
  const limit = `${new Date(limitMs).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
  for (const st of stamps) {
    const at = stampTimeMs(st.time);
    if (at === null) return `the gate cannot read the time of the stamp "${st.service}" (${st.time}), and the exemption ends at ${limit}`;
    if (at >= limitMs) return `the stamp "${st.service}" shows ${st.time}, and the exemption ends at ${limit}`;
  }
  return null;
}

/**
 * Do two stamps hold the bytes of this text? `read(path)` gives the bytes of a file of the head and
 * `list()` the file names in `pre-statements/` there, so the check reads what the PR carries and
 * never the working tree of the runner. The Bitcoin proof is not read: the rule is the two stamps.
 *
 * @returns {{ok: boolean, why: string}}
 */
export function stampsHold(path, { read, list, openssl = resolveOpenssl(), caArgs = systemCaArgs(), pins = STAMP_PINS, limitMs = STAMPED_TEXT_LIMIT_MS }) {
  if (!STAMPED_TEXT_RE.test(path)) return { ok: false, why: 'the file is not a text in pre-statements/' };
  if (!openssl) return { ok: false, why: 'this host has no openssl program, so no stamp was read' };
  const base = path.slice(path.lastIndexOf('/') + 1);
  const tmp = mkdtempSync(join(tmpdir(), 'prc-stamp-'));
  try {
    writeFileSync(join(tmp, base), read(path));
    for (const n of list()) if (!n.includes('/') && n.startsWith(`${base}.`) && n.endsWith('.tsr')) writeFileSync(join(tmp, n), read(`pre-statements/${n}`));
    const row = checkText(join(tmp, base), { openssl, caArgs, pins });
    if (!(row.outcome === 'ok' && row.authorities.length >= 2)) return { ok: false, why: row.why.join('; ') || 'fewer than two authorities signed it' };
    const late = stampAfterLimit(row.stamps, limitMs);
    if (late) return { ok: false, why: late };
    return { ok: true, why: row.authorities.join(' and ') };
  } catch (e) {
    return { ok: false, why: `the stamps could not be read (${e instanceof Error ? e.message : String(e)})` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** A check-7 entry with its stamp reading. Only an entry that would FAIL in `pre-statements/` is read. */
export function withStamp(entry, io) {
  const fails = entry.findings.length > 0 || (entry.checked === 0 && entry.nonBlank > 0);
  return fails && STAMPED_TEXT_RE.test(entry.path) ? { ...entry, stamp: stampsHold(entry.path, io) } : entry;
}

/** The words a failure adds when a text in `pre-statements/` got no exemption. */
function noExemption(d) {
  return d.stamp && !d.stamp.ok ? ` — no stamped-text exemption: ${d.stamp.why}` : '';
}

/* `git` with an ARGUMENT LIST, never a shell line. A path went into a shell string, so a quote in a
   name broke the call and a `$(…)` in a name would run (Rook #19342 F2). */
function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, ...opts });
}

/**
 * The PR's file list and the files it ADDS, read with `-z`. Without `-z` git prints a path that holds
 * a non-ASCII byte in quotes with octal escapes, and no rule here matched that form: `tools/naïve.mjs`
 * was not a code file (Rook #19342 F2).
 *
 * @returns {{all: string[], added: string[]}}
 */
export function changedFiles(base, head, opts = {}) {
  const range = prRange(base, head);
  const z = (out) => out.split('\0').filter(Boolean);
  return { all: z(git(['diff', '--name-only', '-z', range], opts)), added: z(git(['diff', '--diff-filter=A', '--name-only', '-z', range], opts)) };
}

/** The failures check 7 reports for a list of `{path, findings}` — the same words the PR run uses. */
export function newDocFailures(docs) {
  const out = [];
  for (const d of docs) {
    if (d.stamp?.ok) continue;
    if (d.checked === 0 && d.nonBlank > 0) out.push(newDocUnread(d.path));
    if (!d.findings.length) continue;
    const named = d.findings
      .slice(0, 3)
      .map((x) => `line ${x.line} ${x.rule}`)
      .join(', ');
    out.push(`new file ${d.path} fails the writing rules — ${d.findings.length} finding(s) from tools/ste-lint.mjs: ${named}${d.findings.length > 3 ? '; …' : ''}${noExemption(d)}`);
  }
  return out;
}

/** The Markdown files a LOCAL branch adds against origin/main: committed (three dots), staged or
    unstaged, and untracked. Read from the working tree, which is what the next commit carries.
    `null` when origin/main is not there to diff against. */
export function localNewDocs(run = sh, read = (p) => readFileSync(p, 'utf-8'), stampIo = { read: (p) => readFileSync(p), list: () => readdirSync('pre-statements') }) {
  let paths;
  try {
    run('git rev-parse --verify --quiet origin/main');
    paths = [
      ...run(`git diff --diff-filter=A --name-only ${prRange('origin/main', 'HEAD')}`).split('\n'),
      ...run('git diff --diff-filter=A --name-only HEAD').split('\n'),
      ...run('git diff --cached --diff-filter=A --name-only').split('\n'),
      ...run('git ls-files --others --exclude-standard').split('\n')
    ];
  } catch {
    return null;
  }
  const glossary = readGlossary();
  const out = [];
  for (const path of [...new Set(paths.filter((f) => f.endsWith('.md')))]) {
    let text;
    try {
      text = read(path);
    } catch {
      continue; // added on the branch, then deleted in the tree: the next commit does not carry it
    }
    out.push(withStamp(newDocEntry(path, text, glossary), stampIo));
  }
  return out;
}

function sh(cmd) {
  return execSync(cmd, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) {
    const r = selftest();
    process.stdout.write(`${r.line}\n`);
    for (const f of r.fail) process.stdout.write(`  ✕ ${f}\n`);
    return r.ok ? 0 : 1;
  }
  const asJson = argv.includes('--json');
  const body = process.env.PR_BODY || '';
  const base = process.env.PR_BASE_SHA;
  const head = process.env.PR_HEAD_SHA || 'HEAD';

  /* THE PR-ONLY SKIP, unchanged: outside a pull_request event there is no body and no base, so this
     gate has nothing to judge. It is NOT_RUN rather than PASS — the distinction the contract exists
     for, since "compliant" and "not applicable here" are different claims. */
  if (!body && !base) {
    /* NO PR CONTEXT IS A LOCAL RUN (`npm run check`). The body checks have nothing to read, but
       check 7 does: the Markdown files this branch adds, against `origin/main`. Before this, the local
       gate skipped the whole tool, so a changeset with a long sentence passed `npm run check` and
       went red in CI. Measured 2026-10-17: #3607, #3608 and #3611 each failed CI on exactly that. */
    const local = localNewDocs();
    if (local) {
      const failures = newDocFailures(local);
      const { status, reason } = localStatus(failures);
      if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status, failures, checked: ['new-doc-writing-rules'], reason }), null, 1)}\n`);
      else {
        console.log(`pr-compliance (local): ${status} — ${local.length} new Markdown file(s) against origin/main; ${reason}`);
        for (const f of failures) console.log(`  ✕ ${f}`);
      }
      return failures.length ? 1 : 0;
    }
    if (asJson)
      process.stdout.write(
        `${JSON.stringify(verdictOf({ status: 'NOT_RUN', failures: [], checked: [], reason: 'no PR context and no origin/main to diff against — nothing was examined' }), null, 1)}\n`
      );
    else console.log('pr-compliance: no PR context and no origin/main — skip');
    return 0;
  }

  /* THREE DOTS: the diff runs from the merge base, so it holds only what the PR changed. Two dots
     compared base and head as trees, and a branch cut before a release then showed every changeset
     the release deleted as a file the PR added. Measured 2026-10-12 on #3540 after v2.19.0: 90
     deleted changesets read as new, and the check reported 50 findings against text the PR never
     touched. */
  let files = null;
  let added = null;
  let diffError = null;
  if (base) {
    try {
      ({ all: files, added } = changedFiles(base, head));
    } catch {
      diffError = `cannot diff ${prRange(base, head)}`;
    }
  }
  let computeHashMoved = false;
  if (files) {
    // computeHash movers need the corpus sentence. Look for actual changes to the computeHash
    // implementation (function definition or body), not mere mentions in strings/comments/changesets.
    for (const f of files) {
      if (!CODE_RE.test(f) || BUNDLE_RE.test(f)) continue;
      // The gate scripts themselves reference computeHash by design; they never move it.
      if (f === 'tools/pr-compliance.mjs') continue;
      try {
        const diff = git(['diff', prRange(base, head), '-U0', '--', f]);
        // The changed line numbers in the NEW file.
        const hunks = [];
        let newLine = 0;
        for (const line of diff.split('\n')) {
          const hm = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
          if (hm) {
            newLine = parseInt(hm[1], 10);
            continue;
          }
          if (line.startsWith('+') && !line.startsWith('+++')) {
            hunks.push(newLine);
            newLine++;
          } else if (line.startsWith('-') && !line.startsWith('---')) {
            // A deletion does not advance newLine, but it sits AT newLine in the new file.
            hunks.push(newLine);
          } else if (!line.startsWith('\\')) {
            newLine++;
          }
        }
        if (!hunks.length) continue;

        // Every computeHash* function range in the NEW file; a changed line inside one is a move.
        let ranges = [];
        try {
          ranges = computeHashRanges(git(['show', `${head}:${f}`]));
        } catch {
          ranges = []; // the head does not carry the file: the definition-line rule below reads the diff
        }
        if (ranges.some(([a, b]) => hunks.some((ln) => ln >= a && ln <= b))) {
          computeHashMoved = true;
          break;
        }
        // A definition line that was added or deleted (the function may be gone from the head).
        const changedLines = diff.split('\n').filter((l) => (l.startsWith('+') && !l.startsWith('+++')) || (l.startsWith('-') && !l.startsWith('---')));
        if (changedLines.some((l) => COMPUTE_HASH_DEF_RE.test(l))) {
          computeHashMoved = true;
          break;
        }
      } catch {
        /* ignore per-file errors */
      }
    }
  }

  /* CHECK 7's POPULATION: the Markdown files this PR ADDS (`--diff-filter=A`, so a rename or an edit
     of an old file is not in it), each read whole at the head. */
  let newDocs = null;
  if (base && files && added) {
    try {
      const glossary = readGlossary();
      /* The stamps are read from the HEAD, as bytes: a `.tsr` is not text. */
      const stampIo = {
        read: (p) => git(['show', `${head}:${p}`], { encoding: 'buffer' }),
        list: () =>
          git(['ls-tree', '--name-only', '-z', `${head}:pre-statements`])
            .split('\0')
            .filter(Boolean)
      };
      newDocs = added.filter((f) => f.endsWith('.md')).map((path) => withStamp(newDocEntry(path, git(['show', `${head}:${path}`]), glossary), stampIo));
    } catch {
      newDocs = null;
    }
  }

  const ste = body ? steFindings(body, readGlossary()) : null;
  const steChecked = body ? steScan(body).checked : null;

  /* CHECK 6's POPULATION, resolved here because it needs the network. One `gh api` call per distinct
     cited number, and the numbers come from the body, so the usual count is nought to three. The
     issues endpoint answers for a PR as well as an issue, which is what this needs: `open` is the
     only state that matters, and a merged PR reads `closed` there.
       A 404 is the number's own problem and becomes UNKNOWN, which the core refuses. Anything else —
     no `gh`, no token, a rate limit — means the RESOLVER is unavailable, so the whole map goes to
     `null` and the core reports the check as not evaluated. One network fault must not red every PR
     in the repo; the verdict's population shows the skip. */
  const cited = citedClosures(body);
  let prStates = {};
  let resolverNote = null;
  const thisRepo = process.env.GITHUB_REPOSITORY || null;
  const targets = new Map(cited.map((c) => [closureKey(c, thisRepo), c]));
  for (const [n, c] of targets) {
    try {
      const where = n === c.number ? 'repos/{owner}/{repo}' : `repos/${c.repo}`;
      const state = execFileSync('gh', ['api', `${where}/issues/${c.number}`, '--jq', '.state'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      prStates[n] = state.toUpperCase() === 'OPEN' ? 'OPEN' : 'CLOSED';
    } catch (e) {
      const msg = String(e?.stderr || e?.message || '').split('\n')[0];
      if (/404|Not Found/i.test(msg)) {
        prStates[n] = 'UNKNOWN';
      } else {
        prStates = null;
        resolverNote = `check 6 not evaluated — cannot resolve cited PR numbers: ${msg.slice(0, 140)}`;
        break;
      }
    }
  }

  /* CHECK 8's POPULATION. Each quoted verdict's commit is placed against the base and the head, then
     the files that moved after it are read and intersected with the PR's own file list. A merge from
     main moves main's files, not the PR's, so Kodiak's base update does not stale a verdict. A
     Markdown file is not code: a changeset or a brief written after the run does not stale it. Without
     a diff there is no file list and the check is not evaluated. */
  let freshness = null;
  if (files && base) {
    freshness = [];
    const mine = new Set(files);
    for (const line of brokenVerdicts(body)) freshness.push({ gate: null, commit: null, state: 'unparsable', line });
    for (const v of extractVerdicts(body)) {
      if (!v.commit) {
        freshness.push({ ...v, state: 'no-commit' });
        continue;
      }
      if (!/^[0-9a-f]{7,40}$/i.test(v.commit)) {
        freshness.push({ ...v, state: 'unresolved' });
        continue;
      }
      let full = null;
      try {
        full = sh(`git rev-parse --verify -q ${v.commit}^{commit}`);
      } catch {
        full = null;
      }
      if (!full) {
        freshness.push({ ...v, state: 'unresolved' });
        continue;
      }
      const isAnc = (a, b) => {
        try {
          execSync(`git merge-base --is-ancestor ${a} ${b}`, { stdio: 'ignore' });
          return true;
        } catch {
          return false;
        }
      };
      if (isAnc(full, base)) {
        freshness.push({ ...v, state: 'base' });
        continue;
      }
      if (!isAnc(full, head)) {
        freshness.push({ ...v, state: 'foreign' });
        continue;
      }
      const moved = git(['diff', '--name-only', '-z', `${full}..${head}`])
        .split('\0')
        .filter((f) => f && mine.has(f) && !f.endsWith('.md'));
      freshness.push({ ...v, state: moved.length ? 'stale' : 'fresh', moved });
    }
  }

  /* CHECK 10's POPULATION: the PR's files that a rebuild on `main` re-earns, asked of the tool that
     already holds the builder-declared set. A subprocess, not an import, because `rebase-safe.mjs`
     imports this module. The path is relative and the child takes this process's directory, like
     every `git` call here, so it reads the checkout the gate judges. A non-zero exit there (no
     builder list, or a foreign checkout) reports the check as not evaluated. */
  let buildOutputs = null;
  if (files) {
    try {
      buildOutputs = files.length
        ? execFileSync(process.execPath, ['tools/rebase-safe.mjs', '--build-outputs', ...files], {
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore'],
            maxBuffer: 64 * 1024 * 1024
          })
            .split('\n')
            .filter(Boolean)
        : [];
    } catch {
      buildOutputs = null;
    }
  }

  const author = process.env.PR_AUTHOR || null;
  if (botManifestOnly({ author, files })) {
    const reason = `${author} PR touches only dependency manifests (${files.length} file(s)); the body rules do not bind a bot`;
    if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_APPLICABLE', failures: [], checked: ['bot-manifest-scope'], reason }), null, 1)}\n`);
    else console.log(`pr-compliance: NOT_APPLICABLE — ${reason}`);
    return 0;
  }
  if (queueBatch({ author, headRef: process.env.PR_HEAD_REF || null })) {
    const reason = `${author} batch PR on ${process.env.PR_HEAD_REF}; each member PR passed this gate on its own head`;
    if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_APPLICABLE', failures: [], checked: ['queue-batch-scope'], reason }), null, 1)}\n`);
    else console.log(`pr-compliance: NOT_APPLICABLE — ${reason}`);
    return 0;
  }
  const { failures, checked, advisories } = checkCompliance({
    body,
    files,
    computeHashMoved,
    ste,
    steChecked,
    prStates,
    self: process.env.PR_NUMBER || null,
    newDocs,
    freshness,
    buildOutputs,
    headRef: process.env.PR_HEAD_REF || null,
    addedFiles: added,
    repo: thisRepo,
    changesetText: (f) => {
      try {
        return execFileSync('git', ['show', `${head}:${f}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null; // the head does not carry the path: a deleted or renamed-away changeset
      }
    }
  });
  if (diffError) failures.push(diffError);
  /* A CHECK THAT COULD NOT LOOK IS NOT A PASS (Rook #19342 F1). A failure still wins: it is a fact
     about this PR. With no failure and a blind check the gate exits 2, the code for "it could not
     look", and names the check. */
  const blind = unexaminedChecks({ base, files, newDocs, buildOutputs });
  const status = failures.length ? 'FAIL' : blind.length ? 'UNDERPOWERED' : 'PASS';
  const blindReason = `${blind.length} check(s) could not look: ${blind.join('; ')}`;

  if (asJson) {
    process.stdout.write(`${JSON.stringify(verdictOf({ status, failures, checked, advisories, reason: status === 'UNDERPOWERED' ? blindReason : undefined }), null, 1)}\n`);
  } else if (status === 'UNDERPOWERED') {
    if (resolverNote) console.error(`pr-compliance: ${resolverNote}`);
    console.error(`pr-compliance: ⏱ UNEXAMINED — ${blindReason}. The ${checked.length} check(s) that ran found no failure; exit 2 means the gate could not look.`);
  } else if (failures.length) {
    if (resolverNote) console.error(`pr-compliance: ${resolverNote}`);
    console.error('pr-compliance: FAIL');
    for (const f of failures) console.error(`  ✕ ${f}`);
  } else {
    if (resolverNote) console.error(`pr-compliance: ${resolverNote}`);
    console.log(`pr-compliance: ✓ PASS — ${checked.length} check(s) evaluated: ${checked.join(', ')}`);
  }
  if (!asJson) for (const a of advisories) console.log(`  ⚠ advisory: ${a}`);
  return status === 'FAIL' ? 1 : status === 'UNDERPOWERED' ? 2 : 0;
}

/* ENTRY GUARD. Without it this line runs on IMPORT: the whole gate executes against the importer's
   environment and `process.exit` kills the importing process before its `await import()` resolves, so
   every `export` in this file is unreachable from code. Measured 2026-10-20 — importing this module
   printed the gate's own PASS line and exited 0, and the importer's `.then` never ran. It was the one
   tool under `tools/` calling `process.exit(main())` unguarded; `tools/rebase-safe.mjs` now imports
   `extractVerdicts` from here, which is what the guard buys. Direct invocation is unchanged. */
if (isCliEntry(import.meta.url)) process.exit(main());
