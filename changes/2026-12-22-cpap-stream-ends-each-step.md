---
bump: patch
type: fixed
---
End each CPAP live session completely. A data file that fails to close no longer stops the gap report, the evidence record and the end mark of the night. A start that fails after the connect now closes the Bluetooth link.

The list of nights also keeps its cache when two pages ask for it at the same time.
