---
bump: minor
type: added
brief: none
---

ECGDex: each `autonomic_surge` event now says if it rests on corrected beats.

The new field is `meta.onCorrectedBeats`. It is `true` when more than half of the decision window of the event is on
corrected intervals, `false` when it is not, and `null` when the detector had no marks. The count in
`apnea.cvhrEventsOnCorrected` is made from the same answers. The confidence of the event does not change.
