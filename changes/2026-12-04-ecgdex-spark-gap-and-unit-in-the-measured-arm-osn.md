---
bump: patch
type: fixed
brief: none
---

The ECGDex cross-night spark stops at a recording with no value. An absent value prints no unit (Tern batch 131 F2 to F4, unit EK-1).

The cross-night table drew each spark from the measured recordings only. The line joined the two neighbours of a recording with no value. The spark now reads every recording, and the line stops before a recording with no value and starts again after it. A lone measured recording between two such recordings is one dot. The statistics of the row did not change.

The trend card printed `median null ms` and `median null bpm` for a recording with no median. The recording switcher printed `null bpm · rMSSD null`. Each site now prints a dash, and the unit shows only with a value.

Nine columns of the HRVDex metrics table printed `—ms` or `—%` for a day with no value. Each of these columns now prints a bare dash. A measured zero keeps its unit.
