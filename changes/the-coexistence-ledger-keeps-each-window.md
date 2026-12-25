---
bump: patch
type: fixed
brief: none
---

The tool for the BLE coexistence matrix now writes each window to its file when that window ends. Before, it
wrote the file one time at the end, so a scan that failed lost each window before it. A stop by the operator
now also stops the scan. The tool refuses a file that already holds windows.
