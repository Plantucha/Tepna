---
bump: patch
type: fixed
---
ECGDex: absent accelerometer rows no longer read as rest, and the file span comes from the stamps.

- A minute with a hole has no cadence and no activity zone now. A walk of 20 min before a hole of 60 min read 75 % sedentary.
- The zone shares divide by the covered minutes. The card and the export give the two counts beside the shares.
- The file span uses the same time axis as the beats. A file with 10 min of lead-off and 10 min of absent rows read an uncovered edge of 0 min. It reads 10 min now.
