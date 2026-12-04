---
bump: patch
type: fixed
brief: none
---

`tests/test_vigil_update.py` now states the daemon's version answer instead of fetching it. The `_run` helper handed `tepna-update.sh` the ambient environment and set no `TEPNA_VERSION_FETCH`. The script then fell through to its `curl` default against the monitor on 127.0.0.1:8760. On vigil that monitor answers, so the live box could decide a test. `_run` defaults the variable to `false`, which is the "daemon not answering" case the deploy-marker fallback exists for. An autouse guard refuses any run of the script whose environment still reaches the network.
