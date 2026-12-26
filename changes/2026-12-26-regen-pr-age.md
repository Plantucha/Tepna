---
bump: patch
type: fixed
brief: none
---

**The tools say when the committed bundles are older than their source.**

A regeneration PR carries the bundles of the commit that it built. When a source PR merges after that build, main holds old bundles beside new ledgers, and a check of the bundles then reports fixtures as not verified. The two wait lines of the PR walker now give the commit of the last build and the number of later merges, and the body of the regeneration PR states the limit. `verify-fixtures.mjs --check` names each bundle that does not match its ledger and prints the build command. No decision of the walker changes (Tern #27782).
