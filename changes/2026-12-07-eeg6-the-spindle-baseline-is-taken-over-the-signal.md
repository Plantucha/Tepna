---
bump: patch
type: fixed
brief: none
---

`detectSpindles` takes the epoch's median envelope as its baseline. A flat run inside the epoch is a
dead electrode, and the median averaged it in: a 15 s flat prefix of a 30 s epoch collapsed the
baseline and lost a planted burst, and a 20 s prefix drove the median to zero, dropped the epoch with
no count, and made the night answer `no-staged-nrem-epoch` over an epoch the caller staged `light`.

The baseline now reads the samples no counted flat run holds, over the run definition `runCensus`
already owns. Every staged epoch leaves a count behind — `stagedEpochs` partitions into
`eligibleEpochs`, `shortEpochs` and `noBaselineEpochs` — and an epoch with no signal left names
`no-baseline-in-any-staged-epoch`, which is a fact about the baseline and not about the stage the caller gave.
