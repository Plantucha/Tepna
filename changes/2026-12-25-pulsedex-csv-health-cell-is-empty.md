---
bump: minor
type: fixed
brief: none
---

PulseDex leaves the `Health` cell of the Welltory CSV empty. The cell held the `Clean signal` value, which is about the data. In a file of the vendor that column can hold a health score. The CSV keeps the column, as it does for `Stress(HRV)`.
