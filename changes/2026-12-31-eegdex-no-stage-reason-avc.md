---
bump: patch
type: fixed
date: 2026-12-31
---

EEGDex: a record in which no epoch has a stage gets its own reason for the slow-wave trend.

The export gave `no-sleep-onset` for such a record. Nobody knows there if sleep began. `sleep.swaReason` is now `no-staged-epoch`, the word that the spindles have in the same case. A record of wake keeps `no-sleep-onset`. The page still corrects an export of an earlier build.

Whole Night shows delta share, sigma share and signal with the first figures. The other three lanes turn a ring in their own place until the stages are ready.

The side column has a space between the evidence word and the number.

`computeHash` of EEGDex moves because of the new reason. No number, stage, grade or limit changes.
