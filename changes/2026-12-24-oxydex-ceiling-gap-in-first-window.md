---
bump: patch
type: fixed
brief: none
---
OxyDex sets no desaturation ceiling after a gap in the first five minutes of a night until 60 samples have a value. Before, the samples before the gap set the ceiling alone, and a dip after the gap could count as an ODI-4 event. A night that starts late keeps its ceiling from its first sample.

OxyDex judges the first index with a full five-minute window by the same rule as the indices after it. Before, that one index kept a ceiling from the signal that returned after a gap.

The trend charts of OxyDex keep an absent night empty when the moving average is on. Before, the chart drew the mean of the neighbouring nights at that point.
