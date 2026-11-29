---
bump: patch
type: added
brief: none
---

Report what the mutation pool HOLDS, which a cgroup MemoryPeak cannot say.
`tools/mutate.mjs` names `VmHWM` as the instrument that judges the 8 GB per-consumer rule, and read
it nowhere. Each run now reports its own `VmHWM`, the worst worker `VmHWM` and the pool's summed RSS
at its peak sample, each labelled with what it is wrong about. The reader moved to
`tools/proc-mem-core.mjs`, so `corpus-tier.mjs` and `mutate.mjs` share one copy.
