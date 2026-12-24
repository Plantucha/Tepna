---
bump: minor
type: fixed
---
PpgDex no longer reads the next beat as a dicrotic notch. Above about 85 bpm the pulse template holds the upstroke of the next beat, and a pulse with no notch read "notch present" with an augmentation index and a reflection index. The searches now stop at the foot of the next beat. When that foot leaves no room to look, the notch reads "not resolved" with a reason, and the aging index is absent with a reason when the next beat cuts its wave search. On a long record the median-pulse caption and the export give the true count of eligible pulses and the span of the record that the 600 used pulses cover. A per-window refusal names its own cause. Exported notch, augmentation index, reflection index, notch time and aging index can change on records with a fast pulse.
