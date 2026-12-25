---
bump: major
type: changed
brief: none
---

Five OxyDex cards get a name that says what they compute (#25122, cards 1, 3, 4, 10 and 22). They lose a verdict colour that had no source. Each number and each export field stays.

- `mos` becomes "Oximetry grade". Its label no longer says "Normal" to "Severely Abnormal". It names which limits of ODI-4 and CT<90 the night passed. The export field `mosLabel` thus holds new text, so this change is major.
- `circadianScore` becomes "Pulse, end minus start", with no colour.
- `lcsp` becomes "Longest still period", with no verdict and no colour.
- "Poor Nights (<50)" keeps its name and loses its colour.
- `longestCleanRun` becomes "Longest run above 95 %". The guide no longer says that it measures the quality of the recording.
