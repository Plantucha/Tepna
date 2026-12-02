---
bump: patch
type: changed
brief: none
---

A vm-realm harness for the cohort-pool pages, and two mutation-kill groups that run on it. The survivors come from Shrike's `MUT-2026-12-01` pool sweep.

- `hrv-confound-analysis.js` HF7: the healthy age reference takes only patients with AHI below 5.
- `cgm-hrv-coupling-analysis.js` CH1: a patient with no flat night gets no paired delta.

A hand plant of each mutant turns its group red. Tests only: `tests/dex-tests.js`, no source change. The harness runs a page's shipped text with its hook appended inside the IIFE, so the next pool pages can reuse it.
