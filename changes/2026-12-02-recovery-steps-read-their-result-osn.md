---
bump: patch
type: fixed
---

Three capture-host recovery steps now read their own result (Tern batch 32 R3, rows A2, A5 and B1). A power-cycle that bluetoothctl never answered is counted apart from a done cycle and refunded, up to `max_adapter_cycles` times, so a dead bluetoothctl still reaches the give-up rung. The deafness rung honours the `False` from `_restart_radio`, keeps the radio marked deaf, and caps its restarts per day with the same budget as the CPAP rung. `bonding.scan` returns `None` when bluetoothctl hung and was killed before it showed a device. The watchdog reads that as a probe that did not look, and `/api/scan` answers 504.
