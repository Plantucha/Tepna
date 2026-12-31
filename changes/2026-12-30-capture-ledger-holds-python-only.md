---
bump: patch
type: fixed
brief: none
date: 2026-12-30
---
The equivalence ledger of capture-host holds Python entries only. It also held 405 entries for JavaScript
files, which no tool read, and two of them were false. A test now refuses such an entry.
