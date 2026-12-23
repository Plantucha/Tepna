---
bump: patch
type: fixed
brief: none
---
The ECG merge of the trio fold writes `unmeasuredGaps`: the place of each hole with no finite length, and the end of the stretch that it shifts. Before, one warning gave only the count.
