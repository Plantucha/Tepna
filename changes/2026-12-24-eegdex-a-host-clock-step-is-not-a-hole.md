---
bump: patch
type: fixed
brief: none
---

EEGDex reads a raw headband file correctly when the clock of the recorder steps inside a dropout. A step of one hour in a dropout of 2 s became a hole of one hour. A step back left the later samples too early. The node now asks the packet counter which clock is right. It uses the number of EEG records per packet that the file showed before the dropout.

The node also asks the counter when a row beside the dropout has no recorder time. A loss of 300 records then counted as 44, and it now counts as 300.

The node no longer fills a hole of more than 12 hours. A step of 30 days stopped the read with an error. The node now marks a `clock-seam` there and refuses that epoch. The epochs behind the seam keep the time of their own part, in the hypnogram, on the axes and in the export. The duration runs from the first sample to the last one.

The page and the export now name each clock seam by epoch, cause and size. A host clock that goes back moves no epoch, and the page says so.
