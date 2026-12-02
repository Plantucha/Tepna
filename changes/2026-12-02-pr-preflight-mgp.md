---
bump: minor
type: added
brief: none
---

`tools/pr-preflight.mjs` runs the three gates a local `npm run check` cannot see, before the push.

The local gate reads the tree, and a PR body is not in the tree. So `npm run check` greens a body that CI then refuses. Kestrel measured the cost on 2026-12-02 (board #11325): 91 PRs merged, and 27 of them took more than two commits.

The tool runs `tools/pr-compliance.mjs` with the body and the PR's own range. It then reads the writing rules over every changeset the range adds or changes. It ends with `tools/commit-shape.mjs` over that range. Every step runs, so one call gives one list. A step that could not look stays inside `eligible` with its reason, and the verdict reads SHORTFALL.

`--pr <n>` reads the body of an open PR from GitHub, for the push that follows a review.

The first run against a real range found a defect in `tools/commit-shape.mjs`, and this change repairs it. Its `--json` arm counted only the commits that delete a changeset. An ordinary pull request range holds none, so the arm built a PASS over zero, which the contract refuses. The tool threw a stack trace in place of a verdict. The population now counts both detectors' commits, and a range where neither classified anything reads NOT_APPLICABLE.
