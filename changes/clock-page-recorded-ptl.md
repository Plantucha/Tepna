---
bump: patch
type: fixed
---

fix(analysis): the clock page gives the recorded time without a step of the host clock

On the clock agreement page, the column "recorded" was the difference of two host stamps. A stream of
4 hours with a host step of one hour forward read 5.0 h, and with a step back it read 3.0 h. The page
now takes the length from the device counter. A device column that is drawn is no clock, so the host span
stands for it. The choice of the stream that speaks for a device uses the same length.
