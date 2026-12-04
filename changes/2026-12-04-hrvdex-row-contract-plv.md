---
bump: patch
type: fixed
---

HRVDex fixes two absence defects in its import and row contract (HI-1, Tern batch 173 F1 and F2).

A row stored before the 0 bpm guard came back with `_hr: 0`. The bench then printed a resting HR of 0 bpm in the good band, and the export wrote `hr: 0`. Each stored row now goes through the rate and interval guards of the two ingests. So a 0 bpm rate and a 0 ms mean interval read null.

The JSON import dropped the upstream `hrv.absentReason`. So a zero-span ECGDex envelope and an envelope with no HRV block wrote identical measurements. The row now carries `zero-span` as its value reason, and an unknown upstream term reads `upstream-refused`. The refusal alert gives each reason its own sentence, so a zero-span row no longer reads as a clock seam.
