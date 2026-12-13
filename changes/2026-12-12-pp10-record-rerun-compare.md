---
bump: patch
type: added
brief: PREPRINTS-IMPROVEMENTS-2026-12-05-BRIEF.md
---

`node tools/record-rerun-compare.mjs --run <report.json>` compares a report of
`tools/analysis-rerun.mjs` with the newest committed record of each synthetic analysis page.
It prints one line for each record and one `tepna.verdict/1` object.
