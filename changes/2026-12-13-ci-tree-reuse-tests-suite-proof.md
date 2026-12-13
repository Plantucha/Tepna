---
bump: patch
type: fixed
brief: RESIDUE.md
---

A push to main no longer reuses a tests run that deferred its six shards (Shrike 513). A draft pull request skips the shards, and its `test` gate still reads green. The reuse check now reads the jobs of each tests twin. It reuses a run only when every shard ran the suite step to success. The shard total comes from the job name, so five shard legs out of six do not count.

The selftest now reads the three calling workflows. It fails when a workflow branches on a pull request in an `if:` and has no proof entry.

The tool also reads the tree of the pushed commit by its SHA, from the repo root. Before, it read the tree of whatever the workspace held. A refusal now names how many green runs it read, and it counts the runs that carried no tree to compare. A thrown value with no message no longer reads as "undefined".
