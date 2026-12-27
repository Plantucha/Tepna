---
bump: patch
type: fixed
---

**The four cohort pages name the cause of a failed worker boot.** The pages are `cgm-hrv-coupling`, `hrv-confound`, `nights-icc` and `treatment-response`. Before, a worker whose script failed gave no answer. The page then waited 15 s and showed "worker boot failed" with no cause.

Each worker now has an error handler. The error ends the boot of that worker at once, and the status shows it with its file and line. The status names a worker that answers with an error of its own boot in the same way. If no worker answers, the status says that no worker answered in 15 s. The two pages with two pools name the pool that failed.

An error of a worker after the boot now ends the open job of that worker at once. The job has the error as its reason. Before, the job waited 120 s and ended as a timeout. The worker stays in the pool.

The treatment-response page now pairs the rMSSD of a night with the ODI of the same night by the night number. Before, the page compared only the count of the nights, so two scores of one night and no score of a different night passed. A patient with a repeated night number or a night number out of 1…N is now skipped with its own reason in the status line.
