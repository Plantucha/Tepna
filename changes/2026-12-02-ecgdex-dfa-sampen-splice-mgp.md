---
bump: patch
type: fixed
brief: none
---

ECGDex gives DFA alpha1 and sample entropy the dropout mask. The short record no longer reads a dropout as a heartbeat interval (Tern batch 67, EC-7 and EC-7b).

Both statistics read ADJACENCY. `_rrOnly` removes each dropout interval, so the beats on the two sides of a removed span become neighbours in the array. Both statistics then read that fabricated step as signal.

Each one now takes the per-element splice mask. DFA integrates inside each unbroken stretch, then pools the boxes across the stretches. Sample entropy excludes every template vector that spans a cut. Both parameters are last and optional, so a contiguous record keeps its exact answer.

The second half is the DEFAULT. A record under three epochs adopts no representative window. It used to fall through to the gap-CARRYING interval series on the gap-carrying axis. Each removed span then entered the spectrum and both statistics as one interval value several seconds long. The default is now the gap-free series on its own filtered axis, with the mask beside it.

Measured on the generator over 600 s, seed 20260601, one 60 s dropout against a clean twin. Sample entropy read 0.003 where the clean twin reads 1.008. DFA alpha1 read 1.73 against the clean 1.118. Both now read within 0.04 of the clean twin. The one committed fixture that publishes the two statistics is byte-unchanged, because its plant carries no dropout.

Each refusal carries a named reason. The row also publishes the longest unbroken stretch, which is the figure behind each reason.
