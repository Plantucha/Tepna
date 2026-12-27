---
bump: minor
type: changed
nodes: [ecgdex, glucodex, oxydex, cpapdex]
---

**ECGDex holds the phase lock of breath and heart rate against a chance level of the same record.**

- The page moves the breath in time 19 times and takes the PLV of each copy. "Link shown" means that the record is above all 19. Chance alone does this in 1 of 20 nights, and the page says so.
- "Not shown" is not "no link". With a very regular breath, as in paced breathing, a real link can read "not shown".
- New in the export: `crcLink`, `crcLinkReason`, `crcPLVChance`, `crcShareAbove`, `crcShifts` and `crcWindowsMinShift`. Their evidence grade is experimental.
- The values of `crcPLV`, `plvDuringSurges`, `plvBaseline` and `perEpochPLV` change. A band of ± 0.05 Hz around the breath rate comes before the phase now. Corrected beats, holes and the ends of the record have no vote.
- With no measured breath rate the PLV is `null` with a reason. Before, the page used 0.25 Hz.
- `couplingStrength` is `null` with the reason "retired". No source gave its weights.
- GlucoDex no longer reads the coupling strength, also not from old exports. Its autonomic risk uses the slope and the surges, so the number can change. Its export has no `couplingStrength` and no `couplingRisk`.
- OxyDex shows the two PLV values and draws no conclusion on the surges.
- CPAPDex shows "Coupling drop" only on a night with a link. With no chance level it gives the reason of the ECG.
