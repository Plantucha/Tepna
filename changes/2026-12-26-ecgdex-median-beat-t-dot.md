---
bump: patch
type: fixed
---

The median-beat chart of ECGDex marks the T peak only when the beat has a T wave. Before, the chart put the amber dot on a deviation of noise, and the line below the chart said "T not resolved". The P dot had this condition already.

A dot on a sample of exactly 0 stays on the sample. Before, the chart read that sample as absent and moved the dot to the baseline.

No number and no export changes.
