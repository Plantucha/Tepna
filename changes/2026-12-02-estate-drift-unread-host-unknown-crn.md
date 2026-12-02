---
bump: patch
type: fixed
brief: none
---

`tools/estate-drift.mjs` no longer reports an unread vigil host as drift. Before this change, an ssh timeout to vigil was a finding, so the gate gave FAIL over the rig units only. The gate compared nothing on vigil, so that FAIL was not true.

The unread host now goes into `result.unread`. When it is the only problem, the status is UNKNOWN with a reason that names the host, and the exit code is 2. Real drift on a host that was read stays FAIL, and its reason also names any unread host. The `--post` key reads drift findings only, so an ssh timeout no longer posts a change. Three selftest legs pin the new status, population and result (Tern batch 26, F7).
