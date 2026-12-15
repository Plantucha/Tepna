---
bump: patch
type: fixed
brief: RESIDUE.md
---

Four single-app rows from API sweep B16 now publish an absence instead of a borrowed value.

- MotionDex reads its ingest counts from the parsed rows, so a text stream publishes its counts.
- HRVDex applies no circadian factor to a point sample without a stamp, and the adjusted value is absent.
- The timing block reads `host` when nobody measured the independence of the device clock.
- EEGDex computes the slow-wave trend over the nulled stage series, so a refused epoch adds no slow-wave power.
