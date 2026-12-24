---
bump: patch
type: fixed
brief: none
---

The nightly air audit said `OK` when no record of the capture could be read. The length of a capture counts every record, also a record that failed its checksum. Thus a full window of noise passed, with "0 foreign connects". Now the audit fails with the reason, and the line of the foreign connects says "not examined". The verdict object and the audit take the reason from one function. A capture with one readable record gives the same result as before.
