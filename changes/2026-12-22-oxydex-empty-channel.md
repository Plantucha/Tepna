---
bump: patch
type: fixed
brief: none
---

A channel that OxyDex did not measure gives no count, no time and no word.

A night with no pulse has no HR spike count and no count of divergent episodes, where each read 0 in green. A night with no SpO2 has no SBII, no Hypoxic Load and no time below a threshold. Its trace panel draws the pulse and the motion, where it showed an error. A sleep stability score over less than half of its scale gets no word. The T90 and T95 labels name the measured SpO2 time.

The two event-interval metrics of OxyDex do not measure across a hole. A stretch of 10 s or more with no SpO2 reading can hide an event, so OxyDex drops the pair on its two sides. It counts the pair in `ieiAcrossHole` and `biAcrossHole`. The intervals come from the time stamps. One interval alone has no spread and gets no word. The longest run of one SpO2 value also stops at such a hole.

Two exported OxyDex formulas change. The SpO2-HR decoupling share counts the windows where SpO2 and pulse move the same way. The normal pulse rise in a desaturation thus reads 0 % and not 100 %. Each term of the Sympathetic Surge Index stops at 1, so the index runs from 0 to 1 and the band "High" is gone. Files exported before this version hold the old values.

The reference guide states the formulas, units and bands of the code. One colour rule now applies to the fragmentation index.
