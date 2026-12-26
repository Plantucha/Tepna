---
bump: patch
type: fixed
---

fix(glucodex): the Libre adapter carries each field of the parser, and a low mean is not ok

The Libre adapter copied two of the eight fields that `parseCSV` gives beside the samples. The
adapter road lost the clock seams, the declared sensor changes and the source unit. The adapter now
copies each field from one list, and the frame branch of `compute` reads each one.

A mean below 70 mg/dL read ok, and so did the GMI and the eA1c that come from it. The band of the
mean now has a low limit. The row "TBR 54–69" and the Time Below card read one rule on the sum of
the two parts. A null in the row "TBR <54" is neutral. The slope of σ(lnRMSSD) is `experimental`.
