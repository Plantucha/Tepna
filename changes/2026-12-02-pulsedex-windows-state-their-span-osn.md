---
bump: patch
type: fixed
---

PulseDex: each 5-min window row now states `measuredSec`, the seconds of signal that the window holds. The export epoch rows carry it. A window with 20 beats at 900 ms publishes `measuredSec 18`, and no floor in seconds applies.

A window below the 20-beat gate now appears in `shortWindows` with its beat count. The reason is `short-window`, or `no-beats` for a window that holds no beat. The result and the export `recording` block publish that list.

The `recording` block also publishes two removal counts. `nBlocked` counts the intervals that the device flagged. `nAbsent` counts the non-finite intervals that the input boundary removed. Each count is null when no step measured it. The orchestrator carries the parser count from the frame into the compute input.
