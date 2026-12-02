---
bump: patch
type: fixed
brief: none
---

Four tools gave a wrong verdict on one arm each (Tern batch 45 unit V12).

`tools/respcv-lomb-share.mjs` now gives `result: null` when no arm ran. A NOT_RUN examined nothing, so the shell of nulls read as a measured 0 % share. `validate` refused that shell, so the tool exited 2 with no object at all.

`tools/ring-rate-cause.mjs` now counts the nights `--limit` never reached as excluded, each with its own reason. Before, those nights stayed inside `eligible` with nothing against them, so the verdict refused to build on every truncated run.

`tools/stage-lab.mjs` now keeps a cache the feature pass skipped inside `eligible`, counts it as excluded, and names the count in `result`. Before, a silent drop read as full coverage of a set the run never had.

`tools/stitch-31d-run.mjs` now reads its commit from the tool directory, not the caller's. The daemon runs it from the stitched tree, where a bare `rev-parse` names another checkout or throws. A null commit now carries the reason it is null.
