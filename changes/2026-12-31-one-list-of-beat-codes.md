---
bump: patch
type: fixed
brief: none
date: 2026-12-31
---
`tools/oracle-beat-statistics.mjs` takes its list of beat codes from `tools/ecg-physionet-differential.mjs`.
Its own list did not have the ventricular flutter wave, so a stretch of normal beats could go across one.
