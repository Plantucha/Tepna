---
bump: patch
type: fixed
---

**HRVDex shows no band share above 100 %.** An HF of 2500 in a total of 3000 with a VLF of 1000 gave an HF share of 125 %. When one of the three shares is above 100 %, all three are now absent. The page gives the reason in an alert.

**A VLF power of 0 is an absent band.** The rule already applied to HF and LF.

**A row with no time stamp no longer counts as a day in 1970.** Such a row ended the 7-day and 14-day windows too early.
