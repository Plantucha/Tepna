---
bump: patch
type: fixed
brief: none
---
`capture-host/tools/backfill_arrival.py` reports a night path that is not a directory as `sidecars: null` with a `reason`, and the run exits 2 (Shrike 2584 A1). Before, a wrong path gave `sidecars: 0` and exit 0, the same record as a real night with no sidecar.
