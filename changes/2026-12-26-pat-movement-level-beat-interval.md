---
bump: patch
type: fixed
brief: RADIO-DELAY-FLOOR-2026-11-03-BRIEF.md
---

The movement level tool now reads the beat interval of a unit from the beat interval column. Before, it read the pulse delay in that place. The test that a delay is possible at one beat shift uses this value. The selftest now builds one made-up night on disk and reads it through the file reader.
