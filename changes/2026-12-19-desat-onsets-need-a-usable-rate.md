---
bump: patch
type: fixed
brief: none
---

`desatOnsetsFromSeries` gives no onset when the sample rate is 0, below 0 or not finite. It gave onsets on a 1 Hz grid that nobody measured. No fusion result changes, because the adapter already turns such a rate into null.
