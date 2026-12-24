---
bump: patch
type: fixed
---

**The AS11 pull reader stops a spool round on each device error and on each frame of the wrong shape.** Before, only `ERROR_DATA_UNAVAILABLE` ended a round. A round with another error status, or a frame of the wrong shape, waited for the timeout of the caller or raised a plain Python error, and the ledger called the stop `transport`. Now each `ERROR_` status and each frame of the wrong shape raise `As11Error`, so the ledger records a protocol stop.

An answer with `"error": null` beside its result is now the result, and an answer with a text id answers its request. A fragment with `spoolId: null` is read like one with no `spoolId`. After a round sees a named fragment, it skips each unnamed one. The default id of `get_items` is now 12, the id of the link builder, and no longer 17, the id of the event subscription of `stream`.
