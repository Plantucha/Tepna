---
bump: minor
type: fixed
brief: COMBINATOR-2026-11-14-BRIEF.md
---

ECGDex finds the R peak that a late detector peak or a small bump hid before. The search now covers the full 100 ms that the detector adds up. A larger peak within 200 ms takes the place of the first one, and it updates the signal level once. On the MIT-BIH arrhythmia records the false peaks fall from 965 to 214, and the lost beats fall from 999 to 875. Beat counts and heart-rate variability can move a little on each night.
