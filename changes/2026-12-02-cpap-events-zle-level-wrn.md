---
bump: patch
type: fixed
brief: none
---

capture-host: the CPAP event snapshot now publishes the last `_ZLE` level as `zle_value`, with None
when no report arrived. A sidecar write error now goes to `events_record_error` and
`events_record_errors`, and `events_subscribe` keeps the subscription result. The EDF dictionary
generator refuses a type whose every file is unreadable, and it writes an unreadable count above zero
into the module (Tern batch 25, unit C2).
