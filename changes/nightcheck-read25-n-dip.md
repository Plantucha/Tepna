---
bump: patch
type: fixed
---
The night check `nightcheck-coverage-census` now counts devices, not files. Each device of the config must have a stream file that holds bytes. A device with none gives SHORTFALL, and the reason names it. Before, one file of the ring gave PASS for a night with no chest strap file. A device with `optional: true` in the config is not asked for a file.

`nightcheck-radio-anchor-spread` judges each Polar device of the config. A device with no sidecar, or with too few rows, gives SHORTFALL. Before, the check gave PASS over the devices that it could judge.

A stored-session pull that the daemon abandoned early now closes the pull span. `nightcheck-idle-off-mid-pull` judges an alert inside that span.

A RADIOCLOCK sidecar that does not read is an unread input. Checks 1 and 2 report NOT_RUN and the other seven checks run. Before, one bad byte gave exit code 2 and no report for the night.

Checks 1 and 2 leave out a device with `optional: true` that has no sidecar. A backup chest strap that nobody wore no longer gives SHORTFALL each night. A sidecar that exists keeps its device in both checks.
