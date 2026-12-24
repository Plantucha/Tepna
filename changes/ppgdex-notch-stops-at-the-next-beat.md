---
bump: minor
type: fixed
---
PpgDex no longer reads the next beat as a dicrotic notch. Above about 85 bpm the pulse template holds the upstroke of the next beat. A pulse with no notch then read "notch present", with an augmentation index and a reflection index. The searches now stop at the foot of the next beat.

When that foot leaves no room to look, the notch reads "not resolved" with a reason. When the next beat cuts the wave search, the aging index is absent with a reason. A per-window refusal names its own cause.

On a long record, the median-pulse caption and the export give the true count of eligible pulses. They also give the span of the record that the 600 used pulses cover.

The exported notch, augmentation index, reflection index, notch time and aging index can change on a record with a fast pulse.
