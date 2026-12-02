---
bump: patch
type: fixed
---

Three capture-host recovery steps now read their own result (Tern batch 32 R3, rows A2, A5, B1). The watchdog counts a power-cycle that bluetoothctl never answered apart from a done cycle. It refunds that cycle up to `max_adapter_cycles` times, so a dead bluetoothctl still reaches give-up. The deafness rung reads the `False` from `_restart_radio`, keeps the radio marked deaf and caps its restarts per day. `bonding.scan` returns `None` when bluetoothctl hung before it showed a device. The watchdog reads that as an unread probe, and `/api/scan` answers 504.
