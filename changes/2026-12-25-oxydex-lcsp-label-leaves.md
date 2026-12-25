---
bump: major
type: changed
brief: none
---

OxyDex: the verdict label of the longest still period leaves (#25275 §1).
The words "Good", "Moderate", "Fragmented" and "Severely fragmented" were a verdict, and no source gives their 20, 45 and 90 minute bands.
The fields `lcsp.lcspLabel` and `lcsp.lcspLabelReason` leave the summary and the node-export.
The field `lcsp.lcspRecordMin` leaves with them, because it only explained the reason.
The still period itself stays: `lcspSec`, `lcspMin` and `lcspStartMin` do not change.

No surface read the label, and the ranked list of the night summary did not use it.
Thus `overallScore` does not change.
