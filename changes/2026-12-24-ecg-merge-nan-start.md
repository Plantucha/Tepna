---
bump: patch
type: fixed
---

The merge of a night's ECG or PPG fragments leaves out a fragment that has no valid start time. A warning gives the number of its samples. Before, a start of NaN passed the test, and the silences on its two sides went out of the record.

The refusal of a hole with no measured length gives no NaN and no negative length when the place of the hole is not valid.
