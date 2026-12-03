---
bump: patch
type: fixed
---

EEGDex no longer leaves the previous night on screen after a refused or unreadable file (Tern batch 65 A1, A2).

`renderSummary` now clears all eleven slots (the KPI grid and ten cards) before it fills what the new summary has. A failed read drops the frame and the result and disarms the export. Clear all reads the same slot list, `EEGUI.SUMMARY_SLOTS`.
