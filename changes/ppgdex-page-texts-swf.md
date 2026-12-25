---
bump: patch
type: fixed
brief: none
---

The PpgDex page said that event confidence is "SQI × motion gate". It is not. `buildEvents` gives each impulse a fixed prior, or a rule on the surge amplitude, and the SQI goes beside it as `sqi`. The number does not change; the texts do:

- The notes of the Signal Quality section and the Ganglior Events section say what `conf` is.
- The `conf` column of the event table and of the review timeline has a heuristic disc. It had a measured one.
- The Mean SQI tile and the motion note no longer say that the SQI or a motion span changes `conf`.

The summary export now carries `sqi` on each event, as the node-export does. This adds one field to each event of that file.

Four more fixed texts follow the record:

- The top line and the profile note named a wrist for each record. The top line also named a rate of 176 Hz. They name neither now.
- The scope legend named "best-SNR ch" for a ring with one channel. It reads "the analysed channel".
- The scope legend named the motion band for each record. With no inertial file it adds "the gate did not run".
- A failed mount of the depth control was silent. The page writes a console warning.

The file control accepts `.json`, because the page reads its own export. The file dialog hid that ending.
