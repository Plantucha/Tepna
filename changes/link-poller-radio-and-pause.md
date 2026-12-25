---
bump: patch
type: fixed
brief: none
---

The link poller now reads the signal strength of each sensor on the radio of that sensor. Before, it
asked the radio of the process, so a sensor on a second radio had no value.

The link log now goes on during a radio recovery and during a pull. The rows of that time hold the live
connection state and a blank signal strength, and they cost no radio call. A new file for a new day or a
new radio waits for the end of the pause.
The connected share of `adapter_ab` now includes the rows of a pause. Before, that share was too high on a
night with recoveries. Do not compare it between a night before the deploy and a night after it.

When a read fails, the log gives the reason one time for each link: the exit code, a time limit, an
absent helper or an absent radio.
