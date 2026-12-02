---
bump: patch
type: changed
brief: none
---

Four capture-host tests stop reading the machine that runs them (Tern batch 30 unit I-C, rows adapter_hci-1, adapter_pin-1, defense_gaps-1, cpap_no_sudo-1). The tests now stub the timer reader, `sysfs_hci`, the USB rung probe and the carrier read. Tests only: no source change. Not covered: two of the three `cpap_no_sudo` tests that the row names already stub `associated` on main, so only the control-directory test needed the seam.
