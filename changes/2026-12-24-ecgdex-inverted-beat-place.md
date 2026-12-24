---
bump: patch
type: fixed
---

**ECGDex puts an inverted beat on its main lobe, and a usual beat stays where it was.** Each detector accepts a positive peak only. `refinePeaks` then took the largest `bp` in ±40 ms, so an inverted PVC sat on a side lobe, 50 to 105 ms from its peak. That error moved the intervals on each side of the beat.

`refinePeaks` now makes the median beat of the record from its first-pass places. A beat that matches it with r of 0.6 or more does not move. So a deep S wave never pulls a beat from R to S.

A beat that does not match can take its lag to the median beat. The lag must be over 15 ms, with a match of 0.6 or more there. If no lag applies, a negative lobe over 1.3 times the positive lobe gives the place. The rule chooses no polarity, because the shape cannot give one.

The test used made-up ECG at 130 Hz, with 13 shapes and 5 noise levels from 0 to 250. No level puts more beats over 15 ms off than before. Over 39,402 beats, that count falls from 13,301 to 10,289. An upright bigeminy at no noise keeps its old places, because its median beat is a mix of both shapes.
