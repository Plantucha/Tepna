---
bump: patch
type: fixed
---

**The AS11 pull reader stops a spool round on each device error and on each frame of the wrong shape.** Before, only `ERROR_DATA_UNAVAILABLE` ended a round. A round with another error status waited for the timeout of the caller. A frame of the wrong shape raised a plain Python error. In both cases the ledger called the stop `transport`. Now each `ERROR_` status and each frame of the wrong shape raise `As11Error`, so the ledger records a protocol stop.

An answer with `"error": null` beside its result is now the result, and an answer with a text id answers its request. A fragment with `spoolId: null` is read like one with no `spoolId`. After a round sees a named fragment, it skips each unnamed one. The default id of `get_items` is now 12, the id of the link builder. It was 17, which is also the id of the event subscription of `stream`.
