---
bump: minor
type: added
brief: RESIDUE.md
---

### ECGDex and PulseDex publish the multiscale entropy complexity index

- Both nodes coarse-grain the RR series at scales 1 to 5. Each scale gets a sample entropy with m = 2 and r = 0.15 × the SD of the analysed stretch. The source is Costa et al. 2002 (Phys Rev Lett, doi:10.1103/PhysRevLett.89.068102).
- `mseCI` is the sum over the five scales, the short-scale area of Costa et al. 2005 (Phys Rev E, doi:10.1103/PhysRevE.71.021906). `mseCurve` holds the five values.
- A coarse-grained mean across a removed member mixes beats that never followed each other. So the figure reads the longest unbroken stretch, cut to its central 6000 intervals.
- Each scale keeps at least 200 points, so a stretch under 1000 intervals gives null and names its length. A flat stretch, or a scale with no match, gives null and a named reason. A PulseDex refusal carries the record's own reason.
- The ECGDex summary export and the PulseDex node-export carry an `mse` block. The ECGDex HRV table shows the index.
- Both registries grade `mseCI` emerging. The citation ledger holds the two new DOIs.
