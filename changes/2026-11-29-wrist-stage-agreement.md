---
bump: minor
type: added
brief: WRIST-STAGER-AGREEMENT-2026-11-29-BRIEF.md
---

Measure whether PpgDex should publish sleep stages, and under which motion treatment. A new
`tools/wrist-stage-agreement.mjs` runs the shipped `ECGDSP.stageSleep` over the already-computed trio
node-exports — it re-runs no DSP, so no bundle and no `manifestHash` moves — under the three motion
treatments pre-stated in `briefs/WRIST-STAGER-AGREEMENT-2026-11-29-BRIEF.md`. Over 127 nights and
9,998 paired epochs, 0 of 10,084 wrist epochs carrying a motion value reach either of the stager's
absolute gates, so handing PpgDex's 0..1 index to the stager verbatim yields an HRV-only hypnogram.
The night-normalised arm meets the frozen ship criterion (pooled κ 0.5589 ≥ 0.40), which discharges
§6's validation leg and withdraws its "additive threshold argument" as not owed.
