---
bump: patch
type: fixed
apps: [CPAPDex]
brief: none
---

Mark a CPAP session as partial when one of its files is cut short: the pressure file, the flow file or the oximeter file. Before this change CPAPDex read one file only, so a cut flow file beside a whole pressure file showed no mark. The mark now names the file that is cut. The export flag and the count of partial sessions follow the same rule. For a partial session, the export also names the cut file and gives its record counts.
