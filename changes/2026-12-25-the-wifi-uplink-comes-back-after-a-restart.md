---
bump: patch
type: fixed
brief: none
---
The Wi-Fi uplink of `capture-host` comes back after a restart of the daemon. Before, the box stayed off
its network until a person pressed Connect again.

The daemon joins only the network that a person connected on the page. It tries at the start and three
times later, in 21 minutes. It leaves an uplink that is up alone. It waits while a card harvest has the
radio. A press on Disconnect stays in force after a restart.

A network that the box saved before this version needs one press on Connect.

A card harvest that did not take the radio now changes nothing on the uplink.

After a card harvest, the box follows the last press on the page. A press on Disconnect during the harvest
stays in force. A press on Connect during the harvest gives the network that comes back.

Two harvests can overlap. The box then joins its network when the last one ends, not when the first one
ends. An error in a step of the nightly harvest no longer keeps the uplink down.
