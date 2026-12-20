---
bump: patch
type: fixed
brief: MUTATION-SURVIVOR-LEDGER-2026-09-28-BRIEF.md
---

Two tests hold the night-QC refusals that no test read. A night with no known writer offset, and a window that recorded nothing, publish no session end and no early stop for a device. The survivor ledger now has an answer for all 26 open `summarize` entries. One equivalence entry now says which statement it speaks for.
