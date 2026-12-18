---
bump: patch
type: fixed
brief: none
---
Two pieces of CPAP disk work no longer hold the capture loop. The auto-start seed reads the session journal in a worker thread. The live EDF file writes its crash-safe copy to disk in a worker thread as well. The finished file holds the same bytes as before.
