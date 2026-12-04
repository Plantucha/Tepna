---
bump: patch
type: fixed
---

The EEGDex band note now counts the epochs behind its five medians (EB-1, Tern batch 150 F1).

The note said "over 60 of 60 epochs" when the medians rested on 20 of them. The other 40 epochs held a spectrum but almost no power below 30 Hz, so they gave no share. The note now prints `shareEpochs`. When an epoch with a spectrum gives no share, the note also says how many such epochs there are. The change is in the render only.
