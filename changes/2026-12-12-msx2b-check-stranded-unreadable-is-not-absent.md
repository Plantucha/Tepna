---
bump: patch
type: fixed
brief: RESIDUE.md
---

### `check-stranded` keeps a failed read apart from an absent path

`tools/check-stranded.mjs` asks one question: did a merged pull request carry every path to `main`?
Its `git()` helper returned the caller's default on every failure. A failed diff produced zero paths,
and the tool printed `✓ every touched path is on main` at exit 0. A failed read of main's copy made
every added line absent, and the path read as stranded. Two failed blob reads were two equal nulls,
and the path read as landed.

The tool now reads through helpers that return `{ ok, … }`. A path that is absent at a revision is
still `null`, because `git ls-tree` succeeds with empty output for it. A read that fails makes the row
`unreadable` and names the read. Any `unreadable` row exits 2.

- A failed diff, a failed `fetch` of `origin/main` and an unreadable PR state each refuse at exit 2.
- In branch mode, only the "no pull requests found" text from `gh` means the branch has no PR. A
  `gh` that is absent, or a failed sign-in, now exits 2, not 0.
- The report names every bucket: landed, landed by probe, stranded, diverged and unreadable. The
  buckets sum to the path count. A run that touched no path no longer prints the clean line.
- An absent push-time diagnostic now states its reason.

The live run found one more failure. `tests/dex-tests.js` exceeds the 1 MiB default output buffer of
`execFileSync`, so the read of main's copy failed with ENOBUFS. On pull request 7708, the copy on
`main` reports that file as stranded and exits 1. The fixed tool reads the file and reports it as
landed by probe, at exit 0.

The selftest grows from 30 to 48 legs. The new legs drive `examineRow` with injected readers, so
they test the call site and not only the helpers. Four hand plants each turn the selftest red.
