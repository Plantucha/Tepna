---
bump: patch
type: fixed
---
The CPAP spool decoder reads the ledger with the rule of the writer for a committed round. A torn or foreign ledger line no longer stops the inventory, the archive step and the decoder. A round file name must be a plain base name. A record start or zone that names no day gives no day, and the decoder counts it as a problem. The decoder now reports a field given two times inside a metric or a session, as it does for a record field.
