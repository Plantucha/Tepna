---
bump: patch
type: fixed
---

fix(glucodex): an absent metric gives no score and no verdict, and the refused-day list is the count

With a null CV the stability score read the best CV. A null GMI or a null mean gave a difference and a
bias against the lab A1c. The score, the two lab checks and the data confidence are now null, and a
reason or the tier text names the absent metric. The hero prints a dash and does not throw. The block
of refused days counts its list, states a different stored count, says when a day has no reason, and
prints a key that is no calendar day as it is.

The range tiles and the CV tile print a dash for an absent share. Time Below printed `0%` and Time Above
printed `0.0%`, because two absent parts gave the sum 0.
The Est. HbA1c, LBGI and HBGI tiles and the results table also printed the word `null`; they print a dash.
