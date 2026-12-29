---
bump: patch
type: fixed
brief: none
---

Give each bootstrap interval of the sigma pages a fixed seed. Before this change the page drew from the random source of the browser. One set of files then showed a slightly different 95 % interval after each load. The same input now gives the same interval. The nightly stitch report uses the same rule.
