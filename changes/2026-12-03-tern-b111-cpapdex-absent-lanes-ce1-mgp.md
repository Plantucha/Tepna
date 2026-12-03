---
bump: minor
type: fixed
brief: none
---

# CPAPDex names an absent lane, an empty lane and an unstated unit

A flow lane whose cells were all non-finite published `breathCount 0` at `breathRate 0.0`: the guard
tested the lane's LENGTH, so the noise floor averaged every cell, the floor read NaN, and every
crossing comparison read false. One non-finite cell in 1500 did the same, because the floor and the
detrend baseline both carried it. The floor and the baseline now read the finite cells, a non-finite
cell takes part in no crossing, and a lane with no finite cell refuses and names itself. A lane that
holds finite cells keeps its count and carries the covered share beside it.

A leak channel that stated no unit fell through to the L/min arm, so 0.5 L/s published `medianLeak
0.5` and `largeLeakPct 0` where the same data under a stated `L/s` publishes 30 and 100. An unstated
or unrecognised unit now refuses and says which it was.

A leak lane that held no sample took the mask's reason, which blamed the mask for the lane. The lane
now takes its own token at both sites that write one. Five leak tokens and the detector's reason
reach the reader as words.

Measured: `cpapdex-dsp.js` manifestHash bf4ae919ce8a to a4194e76195c; 35 new assertions plus 6 in
the module's own self-test; the five CPAPDex fixtures reproduce their bytes under the new compute
closure 75b5229d8c47.
