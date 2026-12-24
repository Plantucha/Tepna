---
bump: patch
type: fixed
---

**The four cohort pages name the cause of a failed worker boot.** The pages are `cgm-hrv-coupling`, `hrv-confound`, `nights-icc` and `treatment-response`. Before, a worker whose script failed gave no answer. The page then waited 15 s and showed "worker boot failed" with no cause.

Each worker now has an error handler. The error ends the boot of that worker at once, and the status shows it with its file and line. The status names a worker that answers with an error of its own boot in the same way. If no worker answers, the status says that no worker answered in 15 s. The two pages with two pools name the pool that failed.
