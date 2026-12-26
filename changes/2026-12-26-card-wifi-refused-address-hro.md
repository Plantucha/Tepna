---
bump: patch
type: fixed
brief: none
---

Read the exit code of the address step when the capture box joins the CPAP card.

- A refused address now ends the join, releases the radio and names the cause in the log.
- An address that is already on the interface still counts as a join.
