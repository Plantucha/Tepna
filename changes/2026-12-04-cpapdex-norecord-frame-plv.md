---
bump: patch
type: fixed
brief: none
---

CPAPDex exports no content identity for a night whose sessions read no record. Its session count holds only the sessions that read a record. A file that carried no record gets a null partial-file flag.
