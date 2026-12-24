---
bump: patch
type: fixed
---

A CPAPDex value that cannot exist gets no colour. Each row of the band table now states the range of its value by its definition. An event index has 0 to 360 events in each hour. A share has 0 to 100 % and a night 0 to 24 h; a leak or a breathing rate has no upper end. Outside the range, `bandOf` gives no band. Thus an AHI of -1 and an SpO2 nadir of 101 % no longer read ok.

The page reads that answer as no grade. The hero shows "AHI out of range" and says that the value cannot exist. The summary states no central finding, and its AHI line prints "no band".
