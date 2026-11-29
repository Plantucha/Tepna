<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Stop `capture-host/cpap_live.py` from reading an unreachable poll as an observation of standby.
`journal_rows` took the `fg_state` column alone, so a poll that never reached the machine wrote a
blank state, and that blank satisfied every `fg != "Therapy"` test. Three consumers then acted on an
outage: `last_therapy_end` returned the outage stamp as an observed therapy end, `boot_start_state`
declined a recovery, and `_therapy_onsets_ms` minted a second onset inside one run. `journal_rows`
now drops a row whose `reachable` column is explicitly `false` or `0`, which is the predicate
`cpap_stream_watch.therapy_minutes` already holds. Reduced coverage still reaches the operator
through `cpap_stream_watch.unreachable_reason`.
