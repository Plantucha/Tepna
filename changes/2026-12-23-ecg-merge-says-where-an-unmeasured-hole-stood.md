---
bump: patch
type: fixed
brief: none
---
The ECG merge of the trio fold writes `unmeasuredGaps`. It gives the place of each hole with no finite length, and the end of the stretch that the hole shifts. Before, one warning gave only the count.
