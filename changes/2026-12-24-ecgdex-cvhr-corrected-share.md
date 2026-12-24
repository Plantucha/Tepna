---
bump: minor
type: added
brief: none
---

The ECGDex CVHR index says how much of it rests on corrected beats.

When every second beat is early, ECGDex replaces these intervals with a local median. The medians move up and down, and the detector counts that movement as cycles. A made-up rhythm of 1.5 hours with no cycle gave 7 to 26 events over 60 seeds.

- `apnea.cvhrCorrectedShare` is the part of the counted time that a corrected interval serves, from 0 to 1.
- `apnea.cvhrEventsOnCorrected` is the number of events with more than half of their decision window on corrected intervals.
- The page shows that number beside the index when it is more than 0.
- The index, its events and its hours do not change. No source gives a share at which the index must be absent.

The count has two limits:

- An event outside the count can still come from early beats. With 20 % of the beats early at random, 20 runs gave 51 events, and the count was 0.
- An event in the count can be a true cycle. With a true cycle and every fourth beat early, the count held all 2,159 events.

The check used made-up signals only. With early beats in 30 % of the record, 297 of 301 events had the mark. In a true cycle, 0 of 6,477 had it.
