---
bump: patch
type: fixed
brief: none
---

The reader of the sniffer captures has four repairs. It now reads the checksum flag of protocol version 3, so a good data packet counts and a bad one does not. A record that holds a header and no radio packet is no longer a witness for a connection. The advertising address counts only at its fixed place, so the same four bytes in a data payload are payload.

The nightly audit now gives, beside the number of foreign connects, the number of records that nothing could classify. An example is "0 (4 of 40 records not classified)". The captures of the dongle have version 2 today, and the layout of version 3 comes from the public Wireshark source.
