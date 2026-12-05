---
bump: minor
type: added
brief: FOLD-DIGEST-SCOPING-2026-12-02-BRIEF.md
---

# The trio fold reports how many stamped nights carry today's code digest

The trio fold now reports how many stamped nights carry today's code digest. `tools/trio-batch.mjs` prints the count as `digest cover`. The same count rides the fold's verdict as `result.digestCoverage`, with one evidence string.

A stamp with no readable digest counts as unrecorded. It is never current and never stale.

`node tools/fold-generation.mjs --era` names the stale-digest nights on the console. The committed era artifact does not carry the list. The selftests pin the count on a fixture with one current and one stale stamp. A drift pin holds the reader's digest equal to the digest that `trio-batch.mjs` stamps.
