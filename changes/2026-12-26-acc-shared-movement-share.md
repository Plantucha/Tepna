---
bump: patch
type: fixed
nodes: []
brief: EXTERNAL-METHODS-SURVEY-2026-08-20-BRIEF.md
---

`tools/acc-shared-movement.mjs` counts movements, and no longer peaks. The old share divided the matched anchors by the chest peaks, so an exact copy of a movement with more than one peak gave less than 1. The new `movementShare` divides the confirmed movements by the measured movements. It replaces `corroborated`.

A movement with too little arm signal is now "not measured" and is not in the share. The hourly rate divides by the time the chest was measured, and a still chest has a rate of 0. The sweep prints the number of nights behind each median share.

The tool now refuses an unknown flag, a flag with no value, a `--sigmas` entry that is not a number, and a night that is not in the corpus. The exit code follows the status.
