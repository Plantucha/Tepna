---
bump: patch
type: fixed
brief: none
---

The CPAP spool pull handles eight unusual inputs.

- A subclass of the device error now stops the driver, as the error itself does.
- An answer with no body is the new stop word `no-body` and no longer raises.
- An empty last round is "no new data", so no file of 0 bytes stands in the store.
- The number of a new round continues from the highest number of the ledger, not from the last one.
- A pass of 0 rounds raises an error before it starts.
- A waveform step with an unusual output states the fault, so the job goes back to idle.
- An error of the disconnect is now a warning in the log. It no longer replaces the result of the pull.
- The two time limits of the card read must be from 0.1 to 86,400 seconds.

A pull that finds no new data now tells its listener that it ended. The listener stayed in the word `SYNCING` before.
