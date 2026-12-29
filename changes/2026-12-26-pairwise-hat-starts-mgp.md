---
bump: patch
type: fixed
---

**The three-sensor hat with a correlation for each pair no longer refuses a triple that has an answer.** The solver gave up when its first start failed, and it said that no σ triple exists. It now tries 17 more starts. In 30,000 made-up triples with a known answer, the first start failed for 963. Now 836 of them give the right σ, and for 124 the hat refuses because two answers fit.

A refusal now has the code `no-triple-found`. It says that the solver found no triple, and from how many starts.

**The critical correlation no longer stops at a failed start.** The search took such a failure as the limit. In 1,746 made-up cases, 320 limits were too near before, and 4 are now.

The sensor-trio night page prints a limit for each pair. In 400 made-up nights, 428 of 2,400 of these limits moved. The nearest limit, which gives the margin and the sensitivity, moved in none.

No σ that the solver gave before has changed.

**Limits:** two of the 963 give another σ triple that also fits the variances, and one is still refused. The search for the limit can also move to a second answer, so a limit can be too near or too far. It was too far in 29 of the 1,746 cases, and in 23 before.

The self-test of `tools/tch-firmware-reference.mjs` held the old refusals as correct. At a correlation of 0.36 the old solver refused 33 of 40 made-up nights. The new one gives the σ of each of the 40, inside the band. The test now holds that, and it holds the refusal at 0.44, where two answers fit.
