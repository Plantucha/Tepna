---
bump: patch
type: added
brief: CPAP-CLOCK-NO-HOST-2026-12-02-BRIEF.md
---

Score the shipped pooled clock fit against the same 90 nights of measured truth. It gives a 196 s
absolute median error over the 27 nights it can run, its confidence flag does not predict its error,
and its 15 s published support understates that error about thirteen times. It does not beat the 30 s
drift, so nothing here replaces the companion. The same commit repairs unit 1's `methodB` rebuild line.
