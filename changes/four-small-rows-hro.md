---
bump: patch
type: fixed
brief: none
---

**Four small repairs in `capture-host`.**

- **Adapter pool:** a lower-case adapter address in the stored map now names the same radio. Before, each device in such a map moved to a different radio.
- **O2Ring lifecycle:** the two trackers keep the last 256 transitions in memory. Before, each list grew for the full life of the daemon. The journal files on the disk still hold each transition.
- **Ring advertisement probe:** a label file that is not UTF-8 no longer stops the run. The label from the command line stands.
- **Mutation gate:** a change of a test fixture, such as a JSON file, now clears the stored results. A cache that the tool cannot clear now stops the run. Before, the old answers stayed, and a stamp called them current.
