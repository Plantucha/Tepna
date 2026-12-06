---
bump: patch
type: changed
brief: none
---

Seven cross blocks now name the recordings a metric dropped.

Each metric row of a cross-night block publishes `n` over the recordings that
carried a finite value. The recordings the filter dropped reached no reader. Each
row now carries `droppedItems`, which holds the count, the stamps and the dates.
It also carries `undatedKept` and `orderBasis`.

`undatedKept` counts a surviving recording that states no stamp. `orderBasis`
names the axis that ordered the series. An undated recording sorts last, and the
trend then runs over the index, which is a real axis and not a chronological one.

ECGDex, GlucoDex, HRVDex, MotionDex, OxyDex, PpgDex and CPAPDex carry the
annotation. PulseDex carried it already. The addition is in the node block layer,
outside the shared engine region. No published number moves.
