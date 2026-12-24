---
bump: patch
type: fixed
brief: none
---

EEGDex leaves an epoch that one mains tone holds out of the night values: total power, spectral edge, band shares and alpha/theta. The stage refused such an epoch before, and the night values kept it. In a made-up night with 12 of 20 epochs open, the total power read 0.12 and not 849. The band card and the spectrogram now give the number of these epochs. A night that holds only such epochs gives no value and names the cause.

The signal-quality table said that EEGDex runs no mains census. EEGDex measures a mains share for each epoch, and the cell now says so. The cell stays empty, because it asks for a different ratio.
