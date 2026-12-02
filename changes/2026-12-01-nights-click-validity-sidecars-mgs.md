---
bump: patch
type: fixed
---

The Nights page now hands ECGDex, PPGDex and MotionDex the RUNS and SEAMS sidecar of each stream they
read, so an unmeasured minute no longer counts as covered.

The click handed over a node's ingest list alone. The index already lists every sidecar in the night's
`sidecars` field, but only the derived pages (PAT, 3 corner hat) used it. On night 2026-11-22 ECGDex read
coverage 99.9 % while `_ECGRUNS` said 31 minutes were unmeasured (CLAUDE.md §∅). `nightFiles` in
`capture-host/monitor.html` now derives `<base>RUNS` and `<base>SEAMS` (`.txt`) from each ingest file by the
writer's own rule and takes them from `sidecars`. A sidecar of a stream the node was not handed stays out,
and a device chip keeps only its device's. OxyDex gets none, because no writer leaves a `_SPO2RUNS.csv` (0 of the last 30 night folders on vigil).

The index now lists the CPAP clock companion `Tepna_CPAPCLOCK.json` in the CPAPDex cell, from the same
tree the EDFs came from. The `*.edf` glob never reached it, so CPAPDex read the AS11's fast clock as real time.

The index also lists the ring's `_OXYFRAME.txt`, `_RTCLOG.csv` and `.meta.json` (the ring's own name) in `sidecars`. OXYFRAME is
written per device and per session, so its stamp bands it to its own recording. The three stay out of every
ingest list: OxyDex reads an OXYFRAME file as a recording, so a click that carried it would load one night twice.
