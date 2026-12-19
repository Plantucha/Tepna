---
bump: patch
type: added
brief: LAPAT-OXYDEX-PORT-2026-12-18-BRIEF.md
---

OxyDex shows the published Lapat A2a apnoea estimate. The AHI chip, the night summary, the report line and the guide read `ahiEst.ahiLapatA2a`. Its grade is `emerging`. A refused estimate shows its named reason.

The estimate reads high in the mild bands, and low at 30 per hour or more. It estimates the 3 %-or-arousal index, so it reads high against a 4 % index. The chip and the guide give these limits. A night with less than 2 h of measured signal says that the formula assumes more.

`ahiEst.odi3uRate` is the input term: all 3 % events per measured hour, with no artifact gate. The exported `odi3` stays the gated count.

`ahiEst.ahiODI4` reads low. It stays in the export for one release, and no OxyDex page shows it now. Its registry entry names the successor.

The cohort worker now reads `ahiODI4` by name. Before, a night with no `ahiODI4` could fall back to `ahiKulkas`. Such a night now reads null.
