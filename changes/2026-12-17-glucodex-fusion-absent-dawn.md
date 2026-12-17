---
bump: patch
type: fixed
brief: none
---

The GlucoDex glucose and ECG fusion no longer scores an unmeasured dawn rise as 0. The glycemic
variability score drops the absent term and renormalises the other weights. The fusion card prints a
dash there, not "none". The event confidence gives its slope credit only when the ECG export supplied
a slope.
