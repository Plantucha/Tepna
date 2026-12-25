#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * commit-shape.mjs — the AGENT-NEUTRAL half of the shared-tree guards.
 *
 * WHY THIS EXISTS. `CLAUDE.md` calls the shared-tree rules "hook-enforced". Measured
 * 2026-08-15, that is true of ONE client: the guards are `PreToolUse` hooks resolved
 * through `$CLAUDE_PROJECT_DIR` in `.claude/settings.json`, `.git/hooks/` holds samples
 * only, and `core.hooksPath` is unset. A second coding agent, a human at a terminal, or
 * the web UI inherits none of them — and a guard on `main` protects nobody in a checkout
 * that has not pulled it (#1324: the shared root was 92 commits behind).
 *
 * A git `pre-commit` hook is NOT the fix and was already declined
 * (CAPTURE-HOST-SUBPROCESS-SURFACE-FOLLOWUPS §5): "a hook must be installed ... so the
 * common state is a hook that exists in-repo and runs for nobody."
 *
 * THE DECOMPOSITION. Prevention cannot be made agent-neutral — it is agent-coupled (in
 * the operator's tool loop) or install-coupled (per clone), and a sandbox protects the
 * machine from the agent, not the tree from a bad `git add`. DETECTION can be, because it
 * reads a property of the resulting COMMIT and CI already applies to whoever opened the PR.
 *
 * WHAT IT DETECTS. The 2026-08-03 corruption (CLAUDE.md §👥.2b): a hand ref-move desynced
 * a checked-out tree, every file a later merge ADDED then read as `deleted`, and a blanket
 * `git add -A` staged 47 phantom deletions — 25 of them pending changesets. Committing it
 * would have removed ~25 changesets, live briefs and 6 tools from `main`.
 *
 * Two features separate that from a legitimate release, and this is MEASURED over the full
 * history rather than argued (see the `commit-shape` group in tests/dex-tests.js):
 *
 *      of 32 commits deleting a changeset —
 *        30 releases  : 0 deletions outside changes/  AND  3/3 ledger files co-modified
 *         2 flagged   : one `Revert`, one `rescue:` snapshot (the latter IS this failure)
 *
 * Zero false positives on releases. A release deletes ONLY changesets and ALWAYS bumps the
 * version; the accident did neither.
 *
 * ⚠️ WHY THE EXEMPTIONS ARE BY SUBJECT AND NOT BY SHAPE. `Revert` and `rescue:` commits are
 * shape-identical to the corruption — that is the point of a rescue snapshot. They are
 * distinguished by declared provenance, which is exactly how §👥.2 says to preserve someone
 * else's work. Widening the SHAPE rule to admit them would re-admit the accident.
 *
 * ⚠️ VALIDATE ANY CHANGE HERE AGAINST tools/release.mjs. The previous outcome guard proposed
 * for this area WOULD HAVE BLOCKED EVERY RELEASE, and that was found only by testing it
 * against the release tool. The releases are the adversarial cases, not the corruption.
 *
 * USAGE
 *   node tools/commit-shape.mjs                 # scan the history of HEAD, exit 1 on any flag there
 *                                               # (a flag on another branch is a NOTE, exit unchanged)
 *   node tools/commit-shape.mjs --range A..B    # scan a range (CI uses the PR's commits)
 *   node tools/commit-shape.mjs --json          # ONE tepna.verdict/1 object (VERDICT-CONTRACT §1) — the API
 *
 * VERDICT (wave 2 adopter): `--json` prints one `tepna.verdict/1` object and nothing else on stdout.
 * PASS = every changeset-deleting commit in range is a release or a declared exemption; FAIL names the
 * flagged shas; NOT_RUN on a shallow clone (history not present — a scan that sees nothing must not
 * report green). The scan's own rows ride in `result` so a reader loses nothing over the old shape.
 * ════════════════════════════════════════════════════════════════════════ */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';

const Verdict = createRequire(import.meta.url)(join(dirname(fileURLToPath(import.meta.url)), '..', 'verdict.js'));

/** Build + validate the verdict object; an invalid one is a producer bug and throws rather than prints. */
export function verdictOf({ status, rows, flagged, reason }) {
  const commit = (() => {
    try {
      return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    } catch {
      return null;
    }
  })();
  const scanned = rows ? rows.length : 0;
  const rootRows = arguments[0].rootRows || [];
  const rootFlagged = arguments[0].rootFlagged || [];
  /* Two detectors read two row sets; the population is both, so a FAIL by the second reads over rows. */
  const examined = examinedCount({ scanned, rootScanned: rootRows.length });
  const v = Verdict.make({
    gate: 'commit-shape',
    status,
    population: { checked: status === 'NOT_RUN' ? 0 : examined, eligible: examined, excluded: status === 'NOT_RUN' ? examined : 0 },
    criterion: { name: 'no-commit-carries-an-undeclared-corruption-shape', threshold: 0, unit: 'flagged commits', direction: 'eq' },
    result:
      status === 'NOT_RUN' || status === 'NOT_APPLICABLE'
        ? null
        : {
            scanned,
            releases: rows.filter((r) => r.verdict === 'release').length,
            exempt: rows.filter((r) => r.verdict === 'exempt').length,
            flagged: (flagged || []).map((f) => ({ sha: f.sha, reason: f.reason })),
            /* THE OTHER BRANCHES, in a field of their own (Tern #26149 §3.4). The counts above are the
               history of HEAD only; a commit here decides nothing and is a note for its branch owner.
               `null` when the scan was a --range, which reads no other branch. */
            otherBranches: arguments[0].otherBranches === undefined ? null : arguments[0].otherBranches,
            /* THE SECOND DETECTOR'S OWN POPULATION, stated rather than implied. A PASS here must be a
               pass over a counted set: `rootScanned: 0` with a green status would be the examined-
               nothing shape the shallow-clone refusal exists to prevent, so main() refuses on it. */
            rootZeroByte: {
              scanned: rootRows.length,
              clean: rootRows.filter((r) => r.verdict === 'clean').length,
              unmeasured: rootRows.filter((r) => r.verdict === 'unmeasured').length,
              notApplicable: rootRows.filter((r) => r.verdict === 'not-applicable').length,
              baseline: rootRows.filter((r) => r.verdict === 'baseline').length,
              exempt: rootRows.filter((r) => r.verdict === 'exempt').length,
              flagged: rootFlagged.map((f) => ({ sha: f.sha, reason: f.reason, files: f.emptyRootAdds }))
            }
          },
    evidence: ['tools/commit-shape.mjs', 'changes/', 'suite.manifest.json', 'CHANGELOG.md', 'RELEASE-MANIFEST.json'],
    reason: reason === undefined ? null : reason,
    producedBy: commit ? { tool: 'tools/commit-shape.mjs', commit } : { tool: 'tools/commit-shape.mjs', commit: null, commitReason: 'git rev-parse unavailable' }
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`commit-shape produced an invalid verdict: ${check.errors.join('; ')}`);
  return v;
}

/* THE POPULATION IS BOTH DETECTORS' COMMITS. `population.checked` used to count only the commits that
   DELETE a changeset, and an ordinary pull request range holds none — so the old `PASS` was a pass over
   zero, which `validate` refuses at the type level. The tool THREW a stack trace instead of printing a
   verdict, on the arm every `--json` caller over a PR range takes (measured 2026-12-02 by
   `tools/pr-preflight.mjs` on its own range). The root-add detector DID examine that range, so its
   commits belong in the same population; each detector keeps its own count inside `result`. A range
   where neither detector classified anything is NOT_APPLICABLE: examined, and the rule does not bind. */
export function examinedCount({ scanned = 0, rootScanned = 0 }) {
  return scanned + rootScanned;
}

export function statusFor({ examined, flagged = 0, rootFlagged = 0 }) {
  if (flagged || rootFlagged) return 'FAIL';
  return examined === 0 ? 'NOT_APPLICABLE' : 'PASS';
}

/** The three files a release always co-modifies. Absent together ⇒ no version was cut. */
export const LEDGER = ['suite.manifest.json', 'CHANGELOG.md', 'RELEASE-MANIFEST.json'];

/**
 * The THREE commits already in history that add a 0-byte root file. Measured 2026-10-06 over the whole
 * population (79 commits add a top-level file; these 3 flag, 76 are clean). They cannot be unmade, so
 * a scan of main's history would red main forever without this list — the ratchet idiom: declared, dated, and it only
 * ever shrinks. A NEW sha is never added here to silence it; the file is deleted and the shape fixed.
 *
 * Each entry says WHAT was added, because the cause differs and the second one was missed for 12 days.
 */
export const KNOWN_ROOT_ZERO_BYTE = {
  // Spaced-path split of `Data Unifier.html`. Both halves landed; #2892 removed only `Data`, so the
  // 0-byte `Unifier.html` sat on origin/main from 2026-09-24 until this PR — invisible to docs-ledger
  // check9, whose root equality admits any runtime `*.html` regardless of size.
  d0e67d0cb67d07eb5ed3da4fdf30484ebbd86ab2: 'Data, Unifier.html — #2854, spaced path',
  /* NOT LISTED, deliberately: 6a2bf810 ("Data — provenance re-cut"). It is a commit on #3359's BRANCH,
     and #3359 landed as a SQUASH, so that sha is NOT an ancestor of main — its `Data` was deleted inside
     the same PR and main's history never carried it. Listing it made this tool's own selftest red in CI
     and green locally, because a fetched branch leaves the object in a working checkout while a fresh
     clone has only main's history. A squash merge breaks ancestry: the merged PR state survives, the sha
     does not. The selftest now asserts REACHABILITY, not resolvability, so that asymmetry fails here. */
  // A DIFFERENT cause: a stray npm/node redirect, not a spaced path. Logged nowhere before this gate.
  '69f5230926bbab4c50a1a70b3d5a92883c83123c': 'node, tepna@0.0.0 — stray redirect'
};

/** Declared-provenance prefixes. See the warning above: these are NOT shape exemptions. */
/* `regen:` is the walker's regeneration PR (GENERATED-OUT-OF-PRS §5.3 stage 3). Kodiak squashes with
   the PR title, so `pr-walker.mjs REGEN_SUBJECT` reaches main as the commit subject. */
export const EXEMPT_PREFIXES = ['Revert ', 'Revert"', 'rescue:', 'regen:'];

/**
 * Pure core. Classifies ONE commit from its subject and name-status file list.
 *
 * @param {{subject: string, files: Array<{status: string, path: string}>}} commit
 * @returns {{verdict: string, reason: string, outsideDeletions: number, ledgerTouched: number}}
 *
 * verdict is one of:
 *   'not-applicable' — deletes no changeset; this guard has nothing to say
 *   'release'        — deletes only changesets AND bumps the version
 *   'exempt'         — flagged by shape, but carries declared provenance
 *   'FLAGGED'        — the corruption shape, undeclared
 */
export function classify(commit) {
  const files = commit?.files ?? [];
  const subject = commit?.subject ?? '';

  /* A RENAME OUT OF changes/ REMOVES A CHANGESET TOO (Tern batch 109 A5). `--name-status` names a
     rename by its NEW path, so `R100 changes/x.md → docs/x.md` read as a docs/ add, and the commit
     left the population as clean. `from` carries the old path for an R or C row. */
  const leavesChanges = (f) =>
    (f.status.startsWith('D') && f.path.startsWith('changes/')) || (f.status.startsWith('R') && String(f.from || '').startsWith('changes/') && !f.path.startsWith('changes/'));
  const deletesChangeset = files.some(leavesChanges);
  if (!deletesChangeset) {
    return { verdict: 'not-applicable', reason: 'deletes no changeset', outsideDeletions: 0, ledgerTouched: 0 };
  }

  const outsideDeletions = files.filter((f) => f.status.startsWith('D') && !f.path.startsWith('changes/')).length;
  /* A TOUCHED LEDGER IS NOT A VERSION BUMP (Tern batch 109 A4). When the I/O layer read the version
     before and after (`versionBumped`), an unmoved version leaves the release short. `versionBumped`
     omitted ⇒ the caller did not read it, and the touched-file rule stays. */
  const touched = new Set(files.map((f) => f.path));
  const ledgerTouched = commit?.versionBumped === false ? 0 : LEDGER.filter((p) => touched.has(p)).length;

  // A release deletes ONLY changesets and ALWAYS bumps the version. Both, not either:
  // the accident satisfied neither, and requiring both is what gives 0 false positives.
  if (outsideDeletions === 0 && ledgerTouched === LEDGER.length) {
    return { verdict: 'release', reason: 'changesets only, version bumped', outsideDeletions, ledgerTouched };
  }

  if (EXEMPT_PREFIXES.some((p) => subject.startsWith(p))) {
    return {
      verdict: 'exempt',
      reason: `declared provenance: ${subject.slice(0, 24)}`,
      outsideDeletions,
      ledgerTouched
    };
  }

  const why = [];
  if (outsideDeletions > 0) why.push(`${outsideDeletions} deletion(s) outside changes/`);
  if (commit?.versionBumped === false) why.push('the ledger moved, but suite.manifest.json#version did not');
  else if (ledgerTouched < LEDGER.length) why.push(`ledger ${ledgerTouched}/${LEDGER.length} — no version bump`);
  return { verdict: 'FLAGGED', reason: why.join('; '), outsideDeletions, ledgerTouched };
}

/**
 * Pure core #2 — the SPACED-PATH TRAP. Classifies ONE commit for a 0-byte file added at the repo ROOT.
 *
 * WHY A SIZE+LOCATION PROPERTY AND NOT A NAME PATTERN. An unquoted shell path with a space splits:
 * `> Data Unifier.html`, or `git add Data Unifier.html`, or a `for f in $(…)` loop over bundle names,
 * each yields a 0-byte root file named `Data` beside a modified `Data Unifier.html`. The residue row
 * 2026-09-22-repo-root-has-no-file-set-gate states the lesson from the first instance: a DENYLIST fails
 * open here, "because a 0-byte file with no extension matches no bad pattern". So this keys on two
 * properties the trap cannot avoid — zero bytes, and no directory separator.
 *
 * WHAT THIS ADDS OVER `docs-ledger` check9, which already pins the root as an equality over named
 * classes and DOES red on a tracked `Data` (measured 2026-10-06: staged or committed, the group goes
 * 87/88). check9 judges the TREE STATE, so it is silent about a commit that adds the file and a later
 * commit in the same PR that removes it — the history keeps the cause, the tree shows nothing. This
 * judges the COMMIT, so the shape is refused where it is introduced rather than where it is noticed.
 *
 * @param {{subject: string, files: Array<{status: string, path: string, size: (number|null)}>}} commit
 * @returns {{verdict: string, reason: string, rootAdds: number, emptyRootAdds: Array<string>}}
 *
 * verdict is one of:
 *   'not-applicable' — the commit adds no top-level file; this guard has nothing to say
 *   'clean'          — it adds top-level files and every one carries bytes
 *   'exempt'         — flagged by shape, but carries declared provenance
 *   'FLAGGED'        — a 0-byte file was added at the repo root, undeclared
 */
export function classifyRootAdd(commit) {
  const files = commit?.files ?? [];
  const subject = commit?.subject ?? '';

  // A top-level path has no separator. `A` covers plain adds; `git show -m` can emit `A\t…` only.
  const rootAdds = files.filter((f) => f.status.startsWith('A') && !f.path.includes('/'));
  if (rootAdds.length === 0) {
    return { verdict: 'not-applicable', reason: 'adds no top-level file', rootAdds: 0, emptyRootAdds: [] };
  }

  /* `size === null` means the I/O layer could not read the blob (a dangling or rewritten object).
     It is NOT treated as zero: a detector that cannot measure must not convict — §∅, absence is not
     a value. Such a commit reads 'unmeasured' below, never 'clean', and the reason names the path. */
  const unreadable = rootAdds.filter((f) => f.size == null).map((f) => f.path);
  const empty = rootAdds.filter((f) => f.size === 0).map((f) => f.path);

  /* AN UNREAD SIZE IS NOT A CLEAN ONE (Tern batch 109 A6). The summary line counts `clean` as "every
     top-level add carries bytes", so a commit with an unread blob reads `unmeasured`, never `clean`. */
  if (empty.length === 0 && unreadable.length) {
    return { verdict: 'unmeasured', reason: `${unreadable.length} top-level add(s) with no size read: ${unreadable.join(', ')}`, rootAdds: rootAdds.length, emptyRootAdds: [] };
  }
  if (empty.length === 0) {
    return {
      verdict: 'clean',
      reason: `${rootAdds.length} top-level add(s), all non-empty${unreadable.length ? `; ${unreadable.length} unreadable: ${unreadable.join(', ')}` : ''}`,
      rootAdds: rootAdds.length,
      emptyRootAdds: []
    };
  }

  if (EXEMPT_PREFIXES.some((p) => subject.startsWith(p))) {
    return {
      verdict: 'exempt',
      reason: `declared provenance: ${subject.slice(0, 24)}`,
      rootAdds: rootAdds.length,
      emptyRootAdds: empty
    };
  }

  return {
    verdict: 'FLAGGED',
    reason: `${empty.length} zero-byte file(s) added at the repo root: ${empty.join(', ')} — an unquoted path with a space splits into one`,
    rootAdds: rootAdds.length,
    emptyRootAdds: empty
  };
}

/* ── everything below is I/O; the core above is pure and is what the suite drives ── */

/** The refs that hold a commit, without `origin/HEAD`. `null` when git cannot say. */
function refsHolding(sha) {
  try {
    return git(['for-each-ref', '--contains', sha, '--format=%(refname:short)'])
      .split('\n')
      .filter(Boolean)
      .filter((r) => r !== 'origin/HEAD');
  } catch {
    return null;
  }
}
function refsText(refs) {
  if (refs == null) return '';
  return refs.length ? `  [in: ${refs.slice(0, 3).join(', ')}${refs.length > 3 ? ` +${refs.length - 3}` : ''}]` : '  [in: no live ref — reflog only]';
}

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** Read one commit into the shape `classify` expects. */
export function readCommit(sha) {
  const subject = git(['log', '-1', '--format=%s', sha]).trim();
  /* `-z` (Tern batch 109 A6): without it git QUOTES a path that holds a special byte, and the quoted
     form went to `cat-file` as the blob name, which failed, so the size read null. */
  const files = parseNameStatusZ(git(['show', '--name-status', '-z', '--format=', '-m', '--first-parent', sha]));
  for (const f of files) {
    const path = f.path;
    /* SIZE only for top-level adds — the only files `classifyRootAdd` can convict, and a blob read per
       file over all history would be the expensive way to learn nothing. `null` on an unreadable blob,
       never 0: a detector that cannot measure must not convict (§∅). */
    if (f.status.startsWith('A') && !path.includes('/')) {
      try {
        f.size = Number(git(['cat-file', '-s', `${sha}:${path}`]).trim());
      } catch {
        f.size = null;
      }
    }
  }
  const commit = { sha, subject, files };
  /* A4: read the version on both sides only for a commit that removes a changeset, the only kind a
     release can be. `undefined` when either side cannot be read: the pure core then keeps its rule. */
  if (files.some((f) => (f.status.startsWith('D') && f.path.startsWith('changes/')) || (f.status.startsWith('R') && String(f.from || '').startsWith('changes/')))) {
    try {
      const v = (rev) => JSON.parse(git(['show', `${rev}:suite.manifest.json`])).version;
      const before = v(`${sha}^`);
      const after = v(sha);
      if (before != null && after != null) commit.versionBumped = before !== after;
    } catch {
      /* unreadable on either side: not measured, so not decided */
    }
  }
  return commit;
}

/** Parse `git show --name-status -z` into [{status, path, from?, size}]. R and C rows carry two paths. */
export function parseNameStatusZ(out) {
  const tok = String(out).split('\0');
  const files = [];
  for (let i = 0; i < tok.length; ) {
    const status = tok[i].trim();
    if (!status) {
      i += 1;
      continue;
    }
    if (/^[RC]/.test(status)) {
      if (i + 2 < tok.length) files.push({ status, from: tok[i + 1], path: tok[i + 2], size: null });
      i += 3;
    } else {
      if (i + 1 < tok.length) files.push({ status, path: tok[i + 1], size: null });
      i += 2;
    }
  }
  return files;
}

/** A `--range` with no value is a scope that did not arrive, and it read as a scan of all history. → a sentence, or null. */
export function bareRangeRefusal(argv) {
  const i = argv.indexOf('--range');
  if (i < 0) return null;
  const v = argv[i + 1];
  return !v || v.startsWith('--') ? '--range carries no range, so the commits to scan are unknown' : null;
}

/* THE FIRST DETECTOR'S EXAMINED-NOTHING REFUSAL (Tern #26149 §3.3), the twin of the root-add one in
   main(). Main's history holds more than 30 releases, so a scan of HEAD with no --range that finds no
   commit deleting a changeset stopped matching; it did not find a clean repo. → a sentence, or null. */
export function headScanRefusal(range, shaCount) {
  if (!range && shaCount === 0) return 'the scan of HEAD found 0 commits deleting a changeset, which cannot be true for this repo';
  return null;
}

/** The scan of the first detector: HEAD, or the --range. Never `--all` (Tern #26149 §3.1). */
export function deleteScanArgs(range) {
  return ['log', '--diff-filter=D', '--format=%H', range || 'HEAD', '--', 'changes/'];
}

/** The commits on other refs that HEAD does not hold. Read only for the note; null with a --range. */
export function otherBranchArgs(range) {
  return range ? null : ['log', '--diff-filter=D', '--format=%H', '--all', '--not', 'HEAD', '--', 'changes/'];
}

/** A3: a --range that holds 0 commits examined nothing, so it refuses. → a sentence, or null. */
export function rangeRefusal(range, commitCount) {
  if (range && commitCount === 0) return `the range ${range} holds 0 commits, so the scan examined nothing`;
  return null;
}

/**
 * Properties, run with `node tools/commit-shape.mjs --selftest`. Pure except for the baseline-resolve
 * leg, which needs git — and that leg exists because during this tool's own construction two of the
 * three baseline SHAs were written from their short forms and were WRONG. A fabricated sha matches no
 * commit, so the entry silently excuses nothing and the gate reds on a commit the list was meant to
 * cover. An unresolvable baseline entry is therefore a hard failure, not a warning.
 */
export function selftest() {
  const fail = [];
  let ran = 0;
  /* COUNTED, not stated — a literal total drifts the moment a leg is added (absence-ledger's idiom). */
  const ok = (cond, what) => {
    ran += 1;
    if (!cond) fail.push(what);
  };
  const A = (path, size) => ({ status: 'A', path, size });
  const M = (path) => ({ status: 'M', path, size: null });

  // 1 · THE PLANT. The real shape: an unquoted `Data Unifier.html` splits, so a 0-byte `Data` is added
  //     at the root beside the modified bundle. This is 6a2bf810 and d0e67d0c in miniature.
  const planted = classifyRootAdd({ subject: 'chore(provenance): re-cut the pin', files: [A('Data', 0), M('Data Unifier.html')] });
  ok(planted.verdict === 'FLAGGED', 'a 0-byte root add is FLAGGED');
  ok(planted.emptyRootAdds.join(',') === 'Data', 'the flagged reason names the file');

  // 2 · CONTROL — a NON-EMPTY file added at the root is ordinary and must stay green. Without this leg
  //     the detector could refuse every root add and still look correct on the plant.
  ok(classifyRootAdd({ subject: 'docs: add a root entry doc', files: [A('ORIENTATION.md', 4096)] }).verdict === 'clean', 'a non-empty root add is clean');

  // 3 · CONTROL — a 0-byte file inside a DIRECTORY is legitimate (an __init__.py-style placeholder) and
  //     must not be touched. The guard is about the ROOT; a subdirectory is none of its business.
  ok(classifyRootAdd({ subject: 'feat: package marker', files: [A('capture-host/pkg/__init__.py', 0)] }).verdict === 'not-applicable', 'a 0-byte file in a subdirectory is not-applicable');

  // 4 · BOTH AT ONCE: the subdirectory placeholder must not mask a root offender in the same commit.
  const mixed = classifyRootAdd({ subject: 'chore: sync', files: [A('capture-host/pkg/__init__.py', 0), A('Data', 0)] });
  ok(mixed.verdict === 'FLAGGED' && mixed.emptyRootAdds.length === 1, 'a subdirectory 0-byte does not mask a root one');

  // 5 · DECLARED PROVENANCE downgrades, exactly as the first detector's does.
  ok(classifyRootAdd({ subject: 'Revert "chore: sync"', files: [A('Data', 0)] }).verdict === 'exempt', 'declared provenance is exempt');
  ok(classifyRootAdd({ subject: 'regen: rebuild the build outputs that main left stale', files: [A('Data', 0)] }).verdict === 'exempt', 'the walker regeneration subject is declared provenance');
  ok(classifyRootAdd({ subject: 'chore: regen: inside', files: [A('Data', 0)] }).verdict === 'FLAGGED', 'regen: exempts only as a prefix');

  // 6 · AN UNREADABLE BLOB IS NOT A CONVICTION (§∅). `size: null` means the size could not be measured;
  //     treating it as 0 would convict on absence.
  const unknown = classifyRootAdd({ subject: 'chore: whatever', files: [A('Mystery', null)] });
  ok(unknown.verdict === 'unmeasured', 'an unreadable size does not convict, and it does not read clean (Tern batch 109 A6)');
  const byB = verdictOf({
    status: 'FAIL',
    rows: [],
    flagged: [],
    rootRows: [{ verdict: 'FLAGGED' }, { verdict: 'clean' }],
    rootFlagged: [{ sha: 'abc1234', reason: 'r', emptyRootAdds: ['Data'] }],
    reason: 'root'
  });
  ok(byB.status === 'FAIL' && byB.population.checked === 2 && byB.population.eligible === 2, 'a FAIL by the root detector alone reads over the rows that detector examined, never {0, 0, 0}');
  ok(/no size read: Mystery/.test(unknown.reason), 'and the unreadable path is named in the reason');

  /* 7 · EVERY BASELINE ENTRY IS AN ANCESTOR OF HEAD — REACHABILITY, not resolvability.
   *     `rev-parse --verify` was the first version of this leg and it was too weak: it passes for a sha
   *     that exists only as a fetched BRANCH object, which is exactly what a squash-merged PR leaves in
   *     a working checkout and never puts in main. That made the tool green here and RED in CI (#3361,
   *     2026-10-06, sha 6a2bf810). `merge-base --is-ancestor` asks the question that actually matters:
   *     is this commit part of the history the scan will walk? A branch-only sha now fails locally the
   *     same way it fails in a fresh clone. */
  for (const sha of Object.keys(KNOWN_ROOT_ZERO_BYTE)) {
    let reachable = false;
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { stdio: 'ignore' });
      reachable = true;
    } catch {
      reachable = false;
    }
    ok(reachable, `baseline sha ${sha.slice(0, 8)} is an ancestor of HEAD (not branch-only)`);
  }

  // 8 · THE BASELINE IS KEYED BY COMMIT, NOT BY PATH — so an old entry can never excuse a new offender.
  //     `Data` appears in two baseline reasons; a path-keyed list would have waved through 6a2bf810's
  //     successor silently.
  ok(
    Object.keys(KNOWN_ROOT_ZERO_BYTE).every((k) => /^[0-9a-f]{40}$/.test(k)),
    'every baseline key is a full 40-char sha, never a path'
  );

  /* 6 · THE FIRST DETECTOR. `classify()` had no leg: the live history scan was its only witness, and a
     shape the history never held could not red it (Shrike MUT commit-shape :171). A release needs BOTH
     halves, so each half alone must still convict. */
  const D = (path) => ({ status: 'D', path, size: null });
  const bump = LEDGER.map((p) => M(p));
  ok(classify({ subject: 'release: v1.2.3', files: [D('changes/a.md'), ...bump] }).verdict === 'release', 'classify · changesets only plus a full version bump is a release');
  ok(
    classify({ subject: 'chore', files: [D('changes/a.md'), D('tools/x.mjs'), ...bump] }).verdict === 'FLAGGED',
    'classify · a deletion OUTSIDE changes/ convicts even with the version bumped (the 2026-08-03 shape)'
  );
  ok(classify({ subject: 'chore', files: [D('changes/a.md')] }).verdict === 'FLAGGED', 'classify · changesets deleted with no version bump convict');
  ok(classify({ subject: 'rescue: WIP snapshot', files: [D('changes/a.md'), D('tools/x.mjs')] }).verdict === 'exempt', 'classify · a declared rescue: is exempt');
  ok(classify({ subject: 'chore', files: [M('tools/x.mjs')] }).verdict === 'not-applicable', 'CONTROL · classify · a commit that deletes no changeset is not-applicable');

  /* THE ARM A PULL REQUEST RANGE ALWAYS TAKES. No commit deletes a changeset, so there is nothing to
     classify: the verdict says the rule does not bind, and it still BUILDS. */
  ok(examinedCount({ scanned: 0, rootScanned: 4 }) === 4, 'the population counts BOTH detectors, so a root-only range is a counted set');
  ok(statusFor({ examined: 4 }) === 'PASS' && statusFor({ examined: 4, flagged: 1 }) === 'FAIL', 'CONTROL · a counted population passes clean and fails flagged');
  ok(statusFor({ examined: 0 }) === 'NOT_APPLICABLE', 'a range neither detector classified is NOT_APPLICABLE, never a PASS over zero');
  ok(statusFor({ examined: 0, rootFlagged: 1 }) === 'FAIL', 'a flagged root add convicts whatever the population');
  {
    const v = verdictOf({ status: 'PASS', rows: [], flagged: [], rootRows: [{ verdict: 'clean' }, { verdict: 'clean' }], rootFlagged: [], reason: null });
    ok(v.population.checked === 2 && v.result.scanned === 0, 'a PR range with 0 changeset deletions and 2 root adds is a PASS over 2, where it threw before');
    const na = verdictOf({ status: 'NOT_APPLICABLE', rows: [], flagged: [], rootRows: [], rootFlagged: [], reason: 'no shape rule binds' });
    ok(na.result === null && na.population.eligible === 0, 'NOT_APPLICABLE carries a null result, as the contract wants');
  }

  /* ── Tern batch 109 CS-2 ── */
  {
    const D = (path) => ({ status: 'D', path, size: null });
    const ledger = LEDGER.map((p) => M(p));
    ok(/no range/.test(bareRangeRefusal(['--range']) || '') && /no range/.test(bareRangeRefusal(['--range', '']) || ''), 'a bare or empty --range refuses, never a scan of all history');
    const bareRun = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--json', '--range'], { encoding: 'utf8' });
    ok(bareRun.status === 2 && JSON.parse(bareRun.stdout || '{}').status === 'NOT_RUN', 'the program itself exits 2 on a bare --range, with a NOT_RUN object');
    ok(/no range/.test(bareRangeRefusal(['--range', '--json']) || ''), 'a flag after --range is not its value');
    ok(bareRangeRefusal(['--range', 'a..b']) === null && bareRangeRefusal(['--json']) === null, 'CONTROL · a named range, and no --range at all, decide');
    // A3 · a range with 0 commits refuses; a range with commits can decide.
    ok(/0 commits/.test(rangeRefusal('a..a', 0) || ''), 'A3 · a --range with 0 commits refuses, never a ✓ over nothing');
    ok(rangeRefusal('a..b', 3) === null && rangeRefusal(null, 0) === null, 'A3 CONTROL · a range with commits, and a whole-history scan, decide');
    // A4 · a deleted ledger is not a bump, and an unmoved version is not one either.
    ok(classify({ subject: 'release: v9', files: [D('changes/x.md'), ...ledger] }).verdict === 'release', 'A4 CONTROL · changesets plus a moved ledger is a release');
    const still = classify({ subject: 'x', versionBumped: false, files: [D('changes/x.md'), ...ledger] });
    ok(still.verdict === 'FLAGGED' && /did not/.test(still.reason), 'A4 · a touched ledger with an unmoved version is FLAGGED and says so');
    ok(classify({ subject: 'release: v9', versionBumped: true, files: [D('changes/x.md'), ...ledger] }).verdict === 'release', 'A4 CONTROL · a moved version is a release');
    // A5 · a rename out of changes/ removes a changeset.
    const ren = { status: 'R100', from: 'changes/x.md', path: 'docs/x.md', size: null };
    ok(classify({ subject: 'x', files: [ren] }).verdict === 'FLAGGED', 'A5 · a changeset renamed out of changes/ joins the population, and is not clean');
    ok(
      classify({ subject: 'x', files: [{ status: 'R100', from: 'changes/x.md', path: 'changes/y.md', size: null }] }).verdict === 'not-applicable',
      'A5 CONTROL · a rename inside changes/ removes no changeset'
    );
    // A6 · -z parsing keeps a special path verbatim, and an unread size is not clean.
    const z = parseNameStatusZ('\nA\0Data Unifier.html\0R087\0changes/a.md\0docs/a.md\0M\0caf\u00e9.md\0');
    ok(
      z.length === 3 && z[0].path === 'Data Unifier.html' && z[1].from === 'changes/a.md' && z[1].path === 'docs/a.md' && z[2].path === 'caf\u00e9.md',
      'A6 · -z output parses to verbatim paths, with both sides of a rename'
    );
    ok(classifyRootAdd({ subject: 'x', files: [A('README.md', null)] }).verdict === 'unmeasured', 'A6 · a top-level add with no size read is UNMEASURED, never clean');
    ok(classifyRootAdd({ subject: 'x', files: [A('README.md', 12)] }).verdict === 'clean', 'A6 CONTROL · a measured non-empty add is clean');
  }
  /* ── Tern #26149 §3 · THE SCOPE IS HEAD, AND ANOTHER BRANCH IS A NOTE ──────────────────────────
     `--all` walked every local branch, so four bad commits on one bird's local branches redded every
     bird's gate. The scope legs are pure; the repository legs run the program in a made-up repository,
     because only a real git history shows which commits a scan reaches. */
  ok(deleteScanArgs(null).includes('HEAD') && !deleteScanArgs(null).includes('--all'), 'S1 · with no --range the first detector scans HEAD, never --all');
  ok(deleteScanArgs('a..b').includes('a..b') && !deleteScanArgs('a..b').includes('HEAD'), 'S1 CONTROL · a --range scans the range');
  ok(otherBranchArgs('a..b') === null && otherBranchArgs(null).join(' ').includes('--all --not HEAD'), 'S2 · the note reads the refs that HEAD does not hold, and a --range reads none');
  ok(
    /0 commits/.test(headScanRefusal(null, 0) || '') && headScanRefusal(null, 3) === null && headScanRefusal('a..b', 0) === null,
    'S3 · a HEAD scan that finds 0 deletions refuses; a found set and a --range do not'
  );
  {
    const ob = verdictOf({
      status: 'PASS',
      rows: [{ verdict: 'release' }],
      flagged: [],
      rootRows: [],
      rootFlagged: [],
      otherBranches: { scanned: 1, flagged: [{ sha: 'abc', reason: 'r', refs: ['side'] }] },
      reason: null
    });
    ok(ob.population.checked === 1 && ob.result.otherBranches.flagged.length === 1, 'S4 · the verdict counts HEAD only, and the other branches ride in their own field');
  }
  {
    const dir = mkdtempSync(join(tmpdir(), 'commit-shape-'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
    const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, env, stdio: 'pipe', encoding: 'utf8' });
    const put = (f, s) => writeFileSync(join(dir, f), s);
    const tool = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a], { cwd: dir, env, encoding: 'utf8' });
    try {
      g('init', '-q', '-b', 'main');
      mkdirSync(join(dir, 'changes'));
      put('README.md', 'made-up repository\n');
      put('changes/a.md', 'a\n');
      put('changes/b.md', 'b\n');
      put('suite.manifest.json', '{"version":"1.0.0"}\n');
      put('CHANGELOG.md', 'v1.0.0\n');
      put('RELEASE-MANIFEST.json', '{"v":1}\n');
      g('add', 'README.md', 'changes/a.md', 'changes/b.md', ...LEDGER);
      g('commit', '-q', '-m', 'start');
      const none = tool();
      ok(none.status === 2 && /0 commits deleting a changeset/.test(none.stderr), 'S3 · the program exits 2 when the HEAD scan finds no commit deleting a changeset');
      g('rm', '-q', 'changes/a.md');
      put('suite.manifest.json', '{"version":"1.1.0"}\n');
      put('CHANGELOG.md', 'v1.1.0\nv1.0.0\n');
      put('RELEASE-MANIFEST.json', '{"v":2}\n');
      g('add', ...LEDGER);
      g('commit', '-q', '-m', 'release: v1.1.0');
      g('switch', '-q', '-c', 'side');
      g('rm', '-q', 'changes/b.md');
      g('commit', '-q', '-m', 'chore: a blanket add');
      g('switch', '-q', 'main');
      const away = tool();
      const awayJ = tool('--json');
      const awayV = JSON.parse(awayJ.stdout || '{}');
      ok(
        away.status === 0 && /NOTE · other branches.*1 flagged/.test(away.stdout) && /\[in: side\]/.test(away.stdout),
        'S5 · a bad commit on another branch gives exit 0 and a note that names its branch'
      );
      ok(
        awayJ.status === 0 && awayV.status === 'PASS' && awayV.result.flagged.length === 0 && awayV.result.otherBranches.flagged.length === 1,
        'S5 · the verdict passes over HEAD and names the commit under otherBranches'
      );
      g('merge', '-q', '--ff-only', 'side');
      const here = tool();
      ok(here.status === 1 && /FLAGGED {37}: 1/.test(here.stdout), 'S5 CONTROL · the same commit on HEAD gives exit 1');
    } catch (e) {
      ok(false, `S5 · the made-up repository could not be built: ${String(e.message || e).split('\n')[0]}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /* The summary line `selftest-all.mjs` parses — `all <N> selftests passed`, with N COUNTED. A new tool
     may not join UNPARSEABLE_RATCHET, and the count is that script's whole added value: a suite
     silently shrinking from 12 assertions to 3 is visible only here, since CI reads PASS either way. */
  const line = fail.length ? `commit-shape selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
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
  const asJson = argv.includes('--json');
  const i = argv.indexOf('--range');
  const range = i >= 0 && argv[i + 1] ? argv[i + 1] : null;
  const bare = bareRangeRefusal(argv);
  if (bare) {
    process.stderr.write(`commit-shape: REFUSING — ${bare}.\n`);
    if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_RUN', rows: [], reason: bare }), null, 1)}\n`);
    process.exit(2);
  }

  /* Only commits that delete a changeset can fail, so ask git for exactly those. HEAD, NOT `--all`
     (Tern #26149): `--all` walked every local branch, so four bad commits on one bird's local branches
     redded the gate of every bird. A commit that can reach main is on the HEAD of its own PR, so main
     loses nothing. The other branches are read below for a note only. */
  const args = deleteScanArgs(range);
  // FAIL CLOSED ON A SHALLOW CLONE. actions/checkout@v4 defaults to depth 1, and on a
  // shallow clone this scan finds nothing and exits 0 — a detector that reports success
  // about history it never had. That is the precise failure this guard exists to catch, so
  // it must refuse rather than pass. CI sets fetch-depth: 0.
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    process.stderr.write('commit-shape: REFUSING — shallow clone, history not present.\n');
    process.stderr.write('  A scan of a shallow clone reports 0 flagged because it sees 0 commits.\n');
    process.stderr.write('  Set `fetch-depth: 0` on actions/checkout, or unshallow locally.\n');
    if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_RUN', rows: [], reason: 'shallow clone — history not present, so the scan examined no commit' }), null, 1)}\n`);
    process.exit(2);
  }

  if (range) {
    let count = null;
    try {
      count = Number(git(['rev-list', '--count', range]).trim());
    } catch (e) {
      count = null;
      process.stderr.write(`commit-shape: REFUSING — cannot count the commits in ${range}: ${String(e.message || e).split('\n')[0]}\n`);
      if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_RUN', rows: [], reason: `cannot count the commits in ${range}` }), null, 1)}\n`);
      process.exit(2);
    }
    const refusal = rangeRefusal(range, count);
    if (refusal) {
      process.stderr.write(`commit-shape: REFUSING — ${refusal}.\n`);
      if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_RUN', rows: [], reason: refusal }), null, 1)}\n`);
      process.exit(2);
    }
  }
  const shas = git(args).split('\n').filter(Boolean);
  const headRefusal = headScanRefusal(range, shas.length);
  if (headRefusal) {
    process.stderr.write(`commit-shape: REFUSING — ${headRefusal}.\n`);
    if (asJson) process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_RUN', rows: [], reason: headRefusal }), null, 1)}\n`);
    process.exit(2);
  }

  // THE SECOND POPULATION: commits that ADD a top-level file. The exclude pathspec below drops every
  // path containing a separator, which is what makes this exact rather than a whole-history blob scan —
  // 79 commits over all of history, so the per-file blob read in readCommit stays cheap. Same
  // --range/--all scoping as the first detector. (A block comment cannot hold that pathspec: it
  // contains the sequence that ends one.)
  const rootArgs = ['log', '--diff-filter=A', '--format=%H'];
  /* HEAD, NOT `--all` — and this differs from the first detector above on purpose. `--all` walks every
     fetched branch, so a working checkout scans commits a fresh clone has never seen: #3361 flagged a
     branch-only sha locally that CI could not even resolve. Scoping to HEAD makes the two agree, and a
     stray on someone else's branch is still caught — by that branch's own CI run, where it belongs. */
  if (range) rootArgs.push(range);
  else rootArgs.push('HEAD');
  rootArgs.push('--', '.', ':(exclude)*/*');
  const rootShas = git(rootArgs).split('\n').filter(Boolean);
  const rootRows = rootShas.map((sha) => {
    const r = { ...classifyRootAdd(readCommit(sha)), sha: sha.slice(0, 8) };
    /* A DECLARED HISTORICAL ENTRY DOWNGRADES, IT NEVER HIDES: the row still prints, with its reason, as
       `baseline`. Keyed by COMMIT, so an old entry can never excuse a NEW 0-byte add. */
    if (r.verdict === 'FLAGGED' && Object.hasOwn(KNOWN_ROOT_ZERO_BYTE, sha)) {
      return { ...r, verdict: 'baseline', reason: `declared historical: ${KNOWN_ROOT_ZERO_BYTE[sha]}` };
    }
    return r;
  });
  const rootFlagged = rootRows.filter((r) => r.verdict === 'FLAGGED');
  /* EXAMINED-NOTHING REFUSAL, the same reasoning as the shallow-clone guard above: this repo's history
     contains 79 such commits, so a scan returning none means the pathspec or the range stopped matching,
     not that the repo became clean. A detector must not report success about a population of zero. */
  if (!range && rootShas.length === 0) {
    process.stderr.write('commit-shape: REFUSING — 0 commits add a top-level file, which cannot be true for this repo.\n');
    process.stderr.write('  The root-add pathspec examined nothing; fix the query rather than trust the green.\n');
    if (asJson)
      process.stdout.write(`${JSON.stringify(verdictOf({ status: 'NOT_RUN', rows: [], rootRows: [], reason: 'root-add scan matched no commit — the population cannot be zero' }), null, 1)}\n`);
    process.exit(2);
  }

  const rows = shas.map((s) => ({ ...classify(readCommit(s)), sha: s.slice(0, 8) }));
  const flagged = rows.filter((r) => r.verdict === 'FLAGGED');
  const releases = rows.filter((r) => r.verdict === 'release');
  /* THE NOTE (Tern #26149 §3.2): a flagged commit on a branch that HEAD does not hold, with the refs
     that hold it. It never moves the exit code; the branch's own run is where it decides. */
  const otherArgs = otherBranchArgs(range);
  let otherBranches = null;
  if (otherArgs) {
    const otherRows = git(otherArgs)
      .split('\n')
      .filter(Boolean)
      .map((s) => ({ ...classify(readCommit(s)), sha: s.slice(0, 8), full: s }));
    const otherFlagged = otherRows.filter((r) => r.verdict === 'FLAGGED').map((r) => ({ sha: r.sha, reason: r.reason, refs: refsHolding(r.full) }));
    otherBranches = { scanned: otherRows.length, flagged: otherFlagged };
  }
  const exempt = rows.filter((r) => r.verdict === 'exempt');

  if (asJson) {
    // the object IS the verdict; the old {scanned, flagged, releases, exempt} fields ride in `result`
    const reasons = [];
    if (flagged.length) reasons.push(`${flagged.length} commit(s) delete a changeset outside a release: ${flagged.map((f) => f.sha).join(', ')}`);
    if (rootFlagged.length) reasons.push(`${rootFlagged.length} commit(s) add a 0-byte file at the repo root: ${rootFlagged.map((f) => `${f.sha} (${f.emptyRootAdds.join(', ')})`).join('; ')}`);
    const status = statusFor({ examined: examinedCount({ scanned: rows.length, rootScanned: rootRows.length }), flagged: flagged.length, rootFlagged: rootFlagged.length });
    if (status === 'NOT_APPLICABLE') reasons.push('neither detector classified a commit in this range, so no shape rule binds');
    const v = verdictOf({
      status,
      rows,
      flagged,
      rootRows,
      rootFlagged,
      otherBranches,
      reason: reasons.length ? reasons.join(' · ') : null
    });
    process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
  } else {
    process.stdout.write(`commit-shape · ${rows.length} commit(s) deleting a changeset\n`);
    process.stdout.write(`  releases (changesets only + version bumped) : ${releases.length}\n`);
    process.stdout.write(`  exempt   (declared Revert / rescue:)        : ${exempt.length}\n`);
    process.stdout.write(`  FLAGGED                                     : ${flagged.length}\n`);
    /* NAME THE CONTAINING REF. The scan was `--all` until Tern #26149, so a flagged commit on ONE
       session's branch redded EVERY session's gate, with the culprit in nobody's diff (measured
       2026-08-26: f754e509 on a doc branch redded two unrelated PRs). The scan is HEAD now, and the
       ref name still routes a flag: on HEAD it is your history, in the note it is the named branch. */
    for (const f of flagged) process.stdout.write(`    ${f.sha}  ${f.reason}${refsText(refsHolding(f.sha))}\n`);
    if (!flagged.length) process.stdout.write('  ✓ no commit carries the blanket-add / ref-move shape\n');
    if (otherBranches) {
      process.stdout.write(`  NOTE · other branches (not in HEAD, exit unchanged): ${otherBranches.scanned} commit(s) deleting a changeset, ${otherBranches.flagged.length} flagged\n`);
      for (const f of otherBranches.flagged) process.stdout.write(`    ${f.sha}  ${f.reason}${refsText(f.refs)}\n`);
    }
    process.stdout.write(`commit-shape · ${rootRows.length} commit(s) adding a top-level file\n`);
    process.stdout.write(`  clean (every top-level add carries bytes)   : ${rootRows.filter((r) => r.verdict === 'clean').length}\n`);
    process.stdout.write(`  unmeasured (a top-level add with no size)   : ${rootRows.filter((r) => r.verdict === 'unmeasured').length}\n`);
    process.stdout.write(`  declared historical baseline               : ${rootRows.filter((r) => r.verdict === 'baseline').length}\n`);
    process.stdout.write(`  FLAGGED (0-byte add at the repo root)      : ${rootFlagged.length}\n`);
    for (const f of rootRows.filter((r) => r.verdict === 'baseline')) process.stdout.write(`    - ${f.sha}  ${f.reason}\n`);
    for (const f of rootFlagged) process.stdout.write(`    ${f.sha}  ${f.reason}\n`);
    if (!rootFlagged.length) process.stdout.write('  ✓ no commit adds a 0-byte file at the repo root\n');
  }
  process.exit(flagged.length || rootFlagged.length ? 1 : 0);
}

if (isCliEntry(import.meta.url)) main();
