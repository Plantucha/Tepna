---
bump: patch
type: fixed
brief: none
---
The link file of `capture-host` starts a new file when a failover changes the radio, as it does at
midnight. The header names the radio one time for each file. Before, the polls after a failover counted
for the old radio until midnight, also in the link baselines.

The signal poll now asks the radio that captures at that time. Before, it asked the radio of the start.
