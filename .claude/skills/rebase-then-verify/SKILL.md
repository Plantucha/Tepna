---
name: rebase-then-verify
description: Use when a pull request is BEHIND, DIRTY or has a merge conflict in this repo, or before any rebase — which tool to run, why a generated conflict and a source conflict need opposite treatment, and the one command that confirms your change survived. Use whenever a PR shows BLOCKED or DIRTY and you are about to rebase it.
---

# Rebase, then verify

Rules: `CLAUDE.md` §2c and §2d.

1. **First ask whether the branch needs a rebase at all**:
   `git merge-base --is-ancestor origin/main origin/<branch>` — true means the branch already contains
   main (often Kodiak's base merge) and the only correct action is to wait.
2. `node tools/rebase-safe.mjs` — auto-resolves generated conflicts, rebuilds, and **stops** on a
   source conflict instead of picking a side.
3. If it stops: resolve each source file by hand. For `tests/dex-tests.js`, restore main's copy and
   **re-run your insertion** — never keep one side wholesale. For a regenerated artifact (a fixture
   output, a bundle), take either side and **re-run its builder**, which is what makes the
   choice irrelevant.
4. **Verify your change survived, every time**:
   `git show HEAD:<file> | grep -c <an identifier your change adds>`
5. Push with `--force-with-lease` only, after `git log --format='%an' origin/<branch> -3 | sort -u`.

## Measured

`BLOCKED` names a state, not a cause. On 2026-10-11 it meant "Kodiak already base-merged" once and
"behind main" twice; rebasing on the status word alone was wrong one time in three, and the lease
caught a force-push that would have discarded Kodiak's merge.

`rebase-safe` treats `uploads/` goldens as **source** and stops on them even though
`regen-<node>-goldens.mjs` regenerates them — expect to resolve those by hand, then regen.

Memory: `base-merge-is-queue-mechanics`, `ahead-in-commits-behind-in-content`.

## Moved from CLAUDE.md (2026-11-29, unit token-floor)

CLAUDE.md keeps a short pointer to this section. The text below is verbatim.

### 2c · Rebasing: use `rebase-safe`

`main` moves every review cycle. An author PR carries no bundle (§5), so two PRs that share no source
now conflict only on `provenance/**`, regenerated fixtures and `tests/dex-tests.js`. **Never** `git checkout origin/main -- $(git diff --name-only
--diff-filter=U)` — right for a generated file, silently destructive for a source file, and the two share
one conflict list.

```sh
node tools/rebase-safe.mjs            # fetch → rebase → auto-resolve generated → rebuild → verify
node tools/rebase-safe.mjs --onto <ref>
```

- **Generated** (auto-resolved, rebuilt): the 10 provenance bundles + 2 orchestrators (read from
  `manifest-gate.js MANIFEST_BUNDLES` + `build.mjs ORCHESTRATORS`), the analysis tools
  (`build-analysis.mjs TOOLS`), the `docs/` paths their builders declare (`build-docs.mjs
  --list-owned` plus `tools-index.mjs`'s single output), `provenance/**`. **`docs/MUTATION-INVENTORY.md`
  is the one path a builder writes that stays SOURCE**, because its rebuild stamps today's
  `last-verified` and reads journals git ignores, so no rebuild restores it. Never globbed; an
  unreadable builder list fails closed.
- **Source** (it stops): everything else. **`tests/dex-tests.js` conflicts on nearly every parallel PR** —
  restore `main`'s copy and re-run your insertion, never keep one side wholesale.
- **A conflict on a bundle means your branch staged one.** Restore it to the ref's bytes and drop it
  from the PR; never resolve it (check 10, §5).
- **After ANY rebase verify your change survived:** `git show HEAD:<file> | grep -c <identifier you added>`.

Hook-enforced (`guard-shared-tree.sh` denies `git checkout <ref> -- <source>`; generated paths pass).
