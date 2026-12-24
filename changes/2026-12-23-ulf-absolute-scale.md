---
bump: patch
type: fixed
brief: RESIDUE.md
---

ECGDex and PulseDex scale the ULF power by the span of the record, not by the sum of the spectrum. A steady cycle of 120 s sat past the last grid point, so its power went into the ULF figure. That error was up to 629 ms² for a true 0. A record with sparse 60 s bins read about half of its true ULF. Such a record now reads closer to it, but many small holes still make the value too low. A record with no finite interval now gives `null` with a reason, not 0.
