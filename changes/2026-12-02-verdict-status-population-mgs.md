---
bump: patch
type: fixed
---

Four verdict tools now report the right status and population (Tern batch 31, F3, F5, F6, F7).

`judge-targets` returned NOT_RUN when one adopted row was unread. It dropped a contradiction on an examined row. It now returns FAIL first, then SHORTFALL for a partial read.
`measurement-walk` returned NOT_RUN when one hop was not re-derived beside walked hops. It now returns SHORTFALL with the walked hops in the result.

`memory-supersession` counted a file that declares its successor as checked. It now counts that file as excluded. A directory of declared files reads UNKNOWN, not PASS.
`measurement-emitter-perf-oxydex` now lists the bands that decided a miss. The criterion names runtime only, and RSS, export bytes and the adapter also feed a miss.
