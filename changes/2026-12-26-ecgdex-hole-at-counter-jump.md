---
bump: patch
type: fixed
---

**ECGDex keeps a hole that is at the same row as a step back of the device counter.** A strap that starts its counter again can also lose rows at that moment. The parser did not look at a step back, so the hole was lost and each later sample was early by its length. In a made-up record with a hole of 40 s, the samples after it were 40 s early.

Each step back of the counter is now a seam, and the size of the hole comes from the host stamps. The export names the seam as a clock resync. One bad row with a low device stamp is no seam: the next row goes on from the row before it.

The parser now finds the `[ms]` column by its header name. In a file with no such column it read the third column, which can hold the ECG values. It now takes the steps from the nanosecond counter there.

**Limits:** a hole of 1 s or less at a step back stays lost. The host stamps come from the arrival of packets, and a shorter host step can be only that. In one row, the host clock can go forward 200 s while the counter goes back. ECGDex then reads a hole of 200 s, because the file cannot tell the two apart. If two or more rows are low by less than 60 s, the step forward out of them still reads as a gap.
