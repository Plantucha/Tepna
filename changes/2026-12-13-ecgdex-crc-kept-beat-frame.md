---
bump: patch
type: fixed
brief: RESIDUE.md
---

ECGDex cardiorespiratory coupling now reads each R amplitude at the sample of the beat it describes. Before, analyze passed the filtered beat series beside the unfiltered peak index. After the first dropped beat, each EDR amplitude came from another beat. A new kept-beat index travels beside the filtered series, and a new leg pins the published coupling to it. The committed ECGDex fixtures move only their code stamps.
