---
bump: patch
type: fixed
---

Skip the heap retry in `trio-batch` when the cgroup fence cannot hold it.
`trio-batch` retries a night that dies of heap exhaustion alone at 4096 MB. The only
measurement at that cap is 4.35 GB peak RSS. The capture box runs the fold
under `MemoryMax=4G`, `MemorySwapMax=0` and `OOMPolicy=stop`, so there the
kernel kills the retry, and the unit stops. The log then said "not a cap
problem", which was false.

The retry now reads the fence first. When the fence minus the coordinator
reserve is below 4.4 GB, it does not start the retry. It logs the night as
`heap-retry-exceeds-fence`, and the night stays failed so that a host without
the fence can fold it. No fence means no limit, as before. Four known answers
in `--selftest` pin the decision (4 GB no, 8 GB yes, no fence yes, the edge).

Measured on vigil 2026-11-30 (board #10458): the ordinary path is safe. The
fold's 4 GiB peak is reclaimable page cache over ~1.5 GiB of anon, with
`oom_kill 0`.
