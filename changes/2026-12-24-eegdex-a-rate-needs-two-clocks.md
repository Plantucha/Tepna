---
bump: patch
type: fixed
brief: none
---

EEGDex no longer shows a clock rate that it did not measure. The timing cell of the signal-quality table showed a rate as measured when the file held one real clock only. The cell now gives no rate there, and it names the reason. The cell and the export now state one timing source, and both carry the span of the rate.

A raw headband night that lost a part of its stream now says what it lost. The export counts the gaps, the absent records, the refused rows and the unreadable packets, each with its cause. The status line and the stored view name the same counts.

The table now says that the recorder writes two companion files beside each raw headband file, and that EEGDex reads neither. The status line of the demo no longer changes back to the line of the night before it when a model file arrives late.
