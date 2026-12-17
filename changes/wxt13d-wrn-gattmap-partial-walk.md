---
bump: patch
type: fixed
brief: none
---

The CPAP connect records a GATT table only when the table holds the RX and TX characteristics. A partial walk goes to the log and stays out of the map. A moved table with an unread Database Hash keeps a `hash_unread` flag. `expected()` refuses that record, so the `None` hash of a unit that publishes no hash does not match it. The flag stays through a reload of the store. The GATT snapshot on the web monitor shows the flag.
