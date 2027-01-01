---
bump: minor
type: fixed
date: 2026-12-31
---

EEGDex: the page and the export agree on the gaps, on a search that never ran and on the model confidence.

- The title line and the summary use the gaps that an EDF+D file declares, with their length and count. Before, the page added only the whole epochs with no signal. Other files keep that count.
- `sleep.spindlePopulation.detections` is `null` when the app searched no epoch. A 0 now says that a search ran and found none.
- `sleep.swaPopulation.stretches` is `null` when no epoch has a stage. A night with stages and no NREM sleep keeps its 0.
- "NREM time used" shows 0 min with its reason. Before, it showed a dash.
- Each epoch of `sleep.hypnogram` has a new field `conf`, the confidence of the model. The confidence lane of a loaded export reads it. An older export has no such field, and its lane keeps the reason.
- An older export wrote 0 for a search that never ran and for a night with no stage. The page shows a dash with the reason for such a file.
- A stage with no epoch, or with no spectrum, says so in words.

`computeHash` of EEGDex moves. No threshold, stage or grade changes.
