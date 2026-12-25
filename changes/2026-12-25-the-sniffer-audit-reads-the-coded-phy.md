---
bump: patch
type: fixed
brief: none
---
The sniffer audit of `capture-host` reads a connect request on the coded PHY of Bluetooth. That PHY puts
one more byte before the packet header. Before, the audit took that byte as the packet type, so it did
not see the request.
