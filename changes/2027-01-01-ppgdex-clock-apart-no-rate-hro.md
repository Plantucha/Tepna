---
bump: patch
type: fixed
date: 2027-01-01
---

fix(ppgdex): a clock step gives no rate and no longer changes the sample rate

When one of the two clocks steps by more than 1 s during a recording, the app gave the step as a rate. It
also divided the sample rate by it, so the length of the recording was wrong by the size of the step.

On such a file the rate, its estimator and its curve are now absent, with the cause. The sample rate takes
no correction. A long pause can look like a step. The app keeps the rate when the rate on each side of the
pause explains the difference, and the reason then names the pause. A step near an end of the file removes
only the rate between the two ends.
