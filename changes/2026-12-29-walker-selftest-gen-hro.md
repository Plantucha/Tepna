---
bump: patch
type: fixed
brief: none
---

The self-test of `tools/pr-walker.mjs` passes when git cannot answer. Before, it stopped with a `TypeError`, because its stand-in for the set of generated paths had the wrong type.
