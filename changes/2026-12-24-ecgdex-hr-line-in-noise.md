---
bump: minor
type: fixed
brief: none
---

The ECGDex heart-rate line no longer draws a rate in a stretch of noise that no beat supports.

The confidence filter removes the beats in strong noise. The line then repeated the last rate for the whole stretch. The device card compared that rate with the device.

- A second of the line is now absent when two conditions hold for the five seconds that its mean uses. Replaced intervals or removed beats supply more than half of those seconds. At least one beat there has no trust.
- Noise at the start of a recording also gives no rate. A start with no beat for more than 10 s counts as a dropout.
- The result names the cause of each absent second, `dropout` or `untrusted-beats`. The two heart-rate cards print the seconds for each cause.
- The device card does not compare an absent second. Its count and its coverage can thus go down for a recording that you load again.
- The CVHR events, the CVHR index and the interval statistics do not change.

The check used made-up signals only. A real irregular night with wide beats can lose seconds of the line.
