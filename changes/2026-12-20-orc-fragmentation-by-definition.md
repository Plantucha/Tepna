---
bump: minor
type: fixed
brief: PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md
---

**PulseDex and ECGDex now count heart-rate fragmentation as its paper defines it (Costa 2017).** Two equal intervals make a level step. Before, the apps gave that step the direction of the step before it. Now a level step breaks a run and belongs to no segment.

PIP, IALS and PSS rise as a result. PIP rises by about 2 points on a night from a chest strap. It can rise by 13 points on a recording with coarse beat times.

The colour limits at 55 % and 69 % are gone from the PIP tile, because the paper gives no limit. The export field `fragmentationPIPflagPct` is now null, and a note gives the medians of the paper.

PpgDex sample entropy now counts both template lengths over the same beats. A short recording can move by a few hundredths.
