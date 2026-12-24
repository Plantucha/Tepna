---
bump: patch
type: fixed
brief: none
---

The last recovery step for a Bluetooth radio now accepts a Zephyr board that carries HCI over a serial port. Before, `tepna-btreset.sh` accepted USB class `e0:01:01` only, so it refused both recording radios of the capture box. The new rule wants the id `2fe3:0004` and the word `HCI` in the product name. All other devices of class `ef` stay refused.

At its start, the daemon now asks the installed script if it accepts the radio in use. It warns when the answer is no, and it gives the reason. The script is a root-owned copy on the box, so it needs a new install.

Nobody has measured if the board attaches again after such a reset. The udev rule for `tepna-btattach@` starts the attach when the board comes back.
