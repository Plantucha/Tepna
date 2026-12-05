---
bump: patch
type: fixed
brief: none
---

# An export name reads a plausible epoch, so a recording start of 0 is undated

`exportName` refused an anchor outside the `Date` range, and nothing below it. A `t0Ms` of 0 passed every
test and named the file `1970-01-01_0000`, so a caller that writes 0 for "no recording start" got a
confident date where an absence belongs. An epoch in seconds, a row id and a serial reach the field the
same way, and each one placed a date in 1970.

`dex-export.js` now holds the floating-epoch window that `clock.js` reads for a numeric stamp: 1e11 is
1973-03-03 and 4e12 is 2096-10-02. An anchor outside it places `undated`. The two numbers sit in
`dex-export.js` as literals, because GlucoDex and CPAPDex carry no `clock.js` and a delegating alias
throws at module evaluation there.

One leg of the earlier anchor work changes deliberately: the `Date` range edge 8.64e15 placed the year
275760, and the plausible window refuses it. 12 new assertions pin the window, its two edges, and the
one-millisecond step over each of them.
