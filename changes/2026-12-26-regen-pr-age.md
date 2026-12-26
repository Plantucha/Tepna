---
bump: patch
type: fixed
brief: none
---

**The tools say when the committed bundles are older than their source.**

A regeneration PR carries the bundles of the commit that it built. A source PR can merge after that build. Main then holds an old bundle beside a new ledger, and a check reports fixtures as not verified.

The two wait lines of the PR walker now give the commit of the last build and the number of later commits. The body of the regeneration PR states the limit. `verify-fixtures.mjs --check` names each bundle that does not match its ledger, and it prints the build command. No decision of the walker changes (Tern #27782).
