---
bump: patch
type: fixed
brief: PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md
---

`tools/oracle-ppg-device-beats.mjs` now counts the ring files that it refuses.

- A refused file with 300 ring markers or more keeps its share of markers with a foot.
- The verdict does not pass when that share is below 90 %, or when an unknown error gave no share. The reason states the count of these files.
- A verdict below the floor of 10 nights also names these files.
- A file with no start time does not stop a pass. The result counts it as excluded.
- A file with fewer markers, or with no marker, does not change the verdict.
