---
bump: patch
type: fixed
brief: none
---

Three reads of an ABSENT pinned radio in the capture-host watchdog (Tern batch 32 rows A1, A3 and H1, board #11142).

`hciconfig <hci> version` exits non-zero for two causes, and `_adapter_responds` read both as False. A radio that left the bus therefore read as the wedge signature, while the sibling `_adapter_is_up` answered None about the same box. The probe now reads stderr, where the kernel says which cause it was. An `hciN` the kernel does not have gives None. A named adapter that ran and failed still gives False.

The L2 rung power-cycles through `select <address>`. That aims at the wedged radio only while BlueZ lists the address. Otherwise bluetoothctl carries on ON THE DEFAULT CONTROLLER, so the rung cycled a healthy radio and spent its budget. An absent pin is exactly that state, and `absent_pin_action` hands the poll to the ladder. So L2 now asks `bonding.bluez_lists` and refuses the rung, and the episode goes to L3, which re-points the pin. The L3 messages stop claiming power-cycles that never ran: they report `cycles`, and the event detail names the refusal.

`bonding` gains one silent resolver behind both readings. `bluez_address` keeps the lenient answer and its warning. `bluez_lists` answers whether `select` would aim. A conftest pin covers the new reader, so no test asks the host's own D-Bus.

The adapter-hci verdict blamed `hciconfig` whenever nothing was determinable. The rows separate the causes with no new column: `absent_polls == polls` means every poll found no `hciN`. The UNKNOWN reason now names those radios. One cause is a host to install a tool on, and the other is a radio to go and plug back in.

Four tests hold the three rows, and a hand plant reds each one against its own test.
