---
bump: minor
type: added
nodes: [EEGDex]
brief: SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md
---

EEGDex now emits `signalQuality` on its rich node-export and draws the shared signal-quality table. The table carries one column per channel label the file holds, not one per channel the node stages. The staged column measures five facts: the sample coverage, the epoch population, the flatline share, the rail census and the axis rate. Each other label carries `not-applicable` on all ten facts, so the table drops that column and keeps its scope-card census.

The rail census reads the full-scale range an EDF header declares. The raw-frame road declares no range, so the same cell names the absent declaration instead of counting a loud sample as a clip.

`sq-table.js` now escapes the channel label and the unit. EEGDex is the first adopter that reads both out of a file, and the table interpolates both into markup.

The generated EEG registry now resolves an exact registry id. It lowercased every label first, so a render site that passed a real id minted a fabricated `experimental` grade. The eight hand-written registry clones already carry that line.
