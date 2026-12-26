---
bump: patch
type: fixed
nodes: []
brief: EXTERNAL-METHODS-SURVEY-2026-08-20-BRIEF.md
---

`tools/acc-shared-movement.mjs` counts movements, and no longer peaks. The old share divided the matched anchors by the chest peaks. An exact copy of a movement with more than one peak thus gave less than 1. The new `movementShare` divides the confirmed movements by the measured movements. It replaces `corroborated`.

An arm that shares no movement still matches by chance. The tool now moves the arm in time 28 times and prints the median and the range of that false share beside the share. It does not subtract one from the other. With fewer than 20 moves that gave a value, the false share is `null` with a reason.

A movement with too little arm signal is now "not measured" and is not in the share. The hourly rate divides by the measured time of the chest, and a still chest has a rate of 0. The sweep prints the number of nights behind each median share.

The tool now refuses an unknown flag and a flag with no value. It also refuses a `--sigmas` entry that is not a number, and a night that is not in the corpus. The exit code follows the status.
