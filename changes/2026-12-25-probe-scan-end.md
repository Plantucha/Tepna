---
bump: patch
type: fixed
brief: CAPTURE-DEVICE-CONTRACT-2026-12-24-BRIEF.md
---

**The report of the BlueZ probe read a refused stop as the end of a scan.**

- Only a stop that BlueZ accepted now ends a scan. The report counts the refused stops by error name.
- P5 has a third group, "scan not known", for a connect after the start of a scan with no end. Before, such a connect counted as "no scan".
- P4 gives "no answer: the scan has no end in the record" for such a scan. Before, it gave "not asked".

The recorder does not change, so a record from before this repair stays good.
