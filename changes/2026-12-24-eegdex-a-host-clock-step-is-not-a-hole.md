---
bump: patch
type: fixed
brief: none
---

EEGDex reads a raw headband file correctly when the clock of the recorder steps inside a dropout. A step of one hour in a dropout of 2 s became a hole of one hour. A step back left the later samples too early. The node now asks the packet counter which clock is right. It uses the number of EEG records per packet that the file showed before the dropout.

The node no longer fills a hole of more than 12 hours. A step of 30 days stopped the read with an error. The node now marks a `clock-seam` there and refuses that epoch. The seam gives its cause, `hole-over-12h`, and its length.
