---
bump: patch
type: fixed
---

fix(tools): the copied-body finder reads the whole repository in seconds, and compares names by scope

`find-copied-bodies` takes the functions from `acorn` and no longer from `biome search`. A run on the whole
repository takes about 4 seconds. Before, it did not end in 15 minutes. A copy now needs the same names from
outside the function, the same short keys and the same method names. A file that does not parse, or an absent
`acorn`, ends the tool with exit code 2 and the reason.

The self-test of `probe-coverage` now holds two lines of its report, and one case with a function name inside a comment.
