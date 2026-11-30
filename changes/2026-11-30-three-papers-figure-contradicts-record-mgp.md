---
bump: patch
type: fixed
brief: RESIDUE.md
---

Three papers printed a headline number that their own committed record contradicts, and two of the
three differed from it in SIGN. Each printed value now resolves to the record, and each caption keeps the
superseded value beside it as the measurement it was.

`papers/rmssd-equivalence.html`: Figure 1 opens with a dated note that its two optical panels draw
the 2026-07-07 bias of +0.29 ms (+0.71 %), and names the committed 3.31 ms (8.18 %) with its limits
of agreement. The caption stated its limit-width ratio of about 22x as a current fact, and that is
the ratio the figure DRAWS. The committed cells give about 35x, and the caption now says which is
which and binds all four limits.

`papers/qrs-yield.html`: Figure 1 opens with a dated note that its bottom panel draws the 2026-07-07
median rMSSD inflation of +83 %, where the committed re-measurement is a median of -3.92 ms and
-10.29 %, so the measured bias is downward where the panel draws it upward.

`papers/odi4-ahi-bias.html`: Table 3 carried the pre-correction run in every cell while the
correction block below it carried the 2026-09-22 re-cut. Each cell now resolves to the record, and a
footer row keeps the nine pre-correction values. The abstract read 0.134 (R-squared 0.27) against
scored AHI and 0.672 (R-squared 0.756) against the expert desaturation index; both are now the
record's 0.107 (0.25) and 0.536 (0.693), the median difference is -0.81 rather than -0.22, and the
"transfers" sentence states the 0.15 gap instead of restating 0.672. The abstract's +-0.23 slope at
R-squared 0.93 stays, named as the five-night synthetic pilot it is, with the cohort number beside
it. The Table 3 caption read "a factor of forty", which was the pre-correction bias ratio; it now
gives both ratios of the committed cells and says they are arithmetic over them.

No analysis record changed, no producer re-ran and no measurement moved. Every number this diff
writes was already committed under `analysis/published-numbers/`.
