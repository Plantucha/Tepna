---
bump: patch
type: fixed
---

**The sensor trio power page can finish a run in the worker lane again.** The worker did not send four counts that the page adds, so the run stopped with an error. The worker now sends its full answer. An error in the page also ends the run and frees the Run button.

**Two trio pages now use the validity file of a stream.** The power page and the night page dropped each `RUNS.txt` file before they looked for it. A blanked span thus read as signal.

**A resume no longer mixes two sweeps.** A cancelled WebGPU run saves no checkpoint, because a later worker run counted its trials two times. The Run button now continues a stopped run with the same settings for 20 minutes. The checkpoint key now holds the window lengths, the correlations, the device constants and the generator code.

**The minimum number of windows now shows its limit.** The table reads the width of the interval only. The page and the CSV now also tell when the interval stays off the planted sigma. The old columns keep their values.

A cell with no window gives no rate, not 0. The serial lane obeys Cancel and shows no figure of an earlier run. The time estimate reads the work of the present run only.
