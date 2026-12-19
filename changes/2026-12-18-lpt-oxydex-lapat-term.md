---
bump: patch
type: added
brief: LAPAT-OXYDEX-PORT-2026-12-18-BRIEF.md
---

OxyDex shows the published Lapat A2a apnoea estimate. The AHI chip, the night summary, the report line and the guide read `ahiEst.ahiLapatA2a`. Its grade is `emerging`. A refused estimate shows its named reason.

The estimate reads high in the mild bands, and low at 30 per hour or more. The chip and the guide say so. A night with less than 2 h of measured signal says that the formula assumes more.

`ahiEst.odi3uRate` is the input term: all 3 % events per measured hour, with no artifact gate. The exported `odi3` stays the gated count.

`ahiEst.ahiODI4` reads low. It stays in the export for one release, and no OxyDex page shows it now. Its registry entry names the successor.
