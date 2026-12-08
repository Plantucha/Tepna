---
bump: patch
type: fixed
brief: CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF.md
---

`tools/cpap-corpus.mjs` now reads the measured CPAP clock that the capture box writes beside each card night, `Tepna_CPAPCLOCK.json`.
It parses each file with `CpapDsp.parseClockCompanion` and gives the list to `CPAPDex.compute` as `clockCompanions`.
Each night then declares the same clock rung that the app declares, and no `tMs` moves.
Before this change the tool listed the file as an unrecognised name and computed every night on rung none.
A malformed clock file is now a named problem row, and the tool leaves it out.
