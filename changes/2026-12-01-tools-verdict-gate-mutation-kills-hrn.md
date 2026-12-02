---
bump: patch
type: changed
brief: none
---

Kill 10 mutation survivors in four `tools/*.mjs` modules. The reports are Shrike's `MUT-verdict-emit`, `MUT-net-bound`, `MUT-argv-guard` and `MUT-write-root`, triaged on the board in #10868. Tests only, so no source line moves and no bundle moves.

`tools/verdict-emit.mjs` carried no leg over its own decisions. One group calls `makeVerdict` in a child, and it passes a valid object only. That group's own subject is a source-text census. So nothing asked the validate throw to fire, and no test ran `aggregateChildren` at all. A mutant that read a green exit-code child as `PASS` left the suite green, where VERDICT-CONTRACT §3d reads `UNKNOWN`. The report counts 70 importing files.

Three narrower gaps close with it. An empty `DEX_NET_CLIENT_TIMEOUT_MS` removed the client cap, so a model call asked for 600 s. The flag-suggestion distance had no leg, so a refusal could name a flag nobody typed. A symlinked checkout read as a checkout mismatch.
