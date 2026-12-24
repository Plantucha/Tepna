---
bump: patch
type: fixed
brief: none
---

An Unpair of the CPAP now also removes the key that the running daemon holds. Before, it removed the file only, and the therapy detector and the stored-spool pull used the key until a restart. The two loops now open no link while the box has no key. They start again after the next pairing, with no restart. A credentials file whose JSON is not an object now reads as "not paired" and does not stop the start of the daemon.
