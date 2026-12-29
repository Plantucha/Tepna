---
bump: patch
type: fixed
apps: [PpgDex]
brief: none
---

The perfusion index of PpgDex rests only on light with an accepted pulse in it.

- A stretch of more than 5 seconds with no accepted pulse stays out of the index. So do 6 seconds of filter edge on each side.
- One lost pulse changes nothing.
- An index needs four accepted pulses in the part that stays. Without them it is absent, and the reason is `too-few-pulses`.
- The index of the record, of each 5-minute window and of the pulse shape leave out the same samples.
- The page names the covered time when it is less than the time that was read.
- The page says why an index is absent.
- The contact verdict of the ring reads the light as before.
- The perfusion line through the night stops at each stretch of 60 seconds or longer that the index leaves out.
- The movement grid now ends at the last analysed sample. Before, a cut start or lost signal made it end too early. The last pulses then had a movement of 0.
- The export names the start of its pulse-shape windows in the new key `perWindowStartSec`. It is the time from `startEpochMs` to minute 0 of the windows, in seconds.

These export fields can move on a record with such a stretch:

- `piP5Pct`, `piP50Pct`, `piP95Pct`, `piEpochs` and `piPercentileReason`
- the `pi` of each epoch
- `perfusionIndexPct`, `perfusionIndexCoveredAc`, `perfusionIndexCoveredDc` and `perfusionIndexReason` of the pulse shape
- the `pi` of each window of the pulse shape

An epoch or a window with a refused index has the new key `piReason`.

On a record with a cut start or lost signal, the longer movement grid can also move other fields. These are the movement fields, the pulse score, `motionRejectedPct`, the body position and the `movement_onset` events.
