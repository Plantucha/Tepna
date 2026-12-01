---
bump: patch
type: changed
brief: none
---

Seven CI gates now have tests for the edges that Shrike's mutation sweep found unpinned. pr-compliance
reds a trailer with no name, a shell-only PR with no changeset, and a non-markdown file under `changes/`.
Its verdict extractor reads an escaped quote correctly. commit-shape tests its first detector directly.
ste-lint pins the 25-word and 20-word limits. residue-ids, tools-index and docs-constants each gain the
leg that their survivor needed. A new test plants one drift of each class into a copy of the tree, and
`build-docs --check` must name each one.
