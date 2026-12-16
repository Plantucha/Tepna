---
bump: patch
type: fixed
brief: none
---

An OxyDex JSONL file that loads some nights now names the lines that did not load. One parse
entry gives the file, the lost count over the lines read, and each reason. The parse banner now
counts parse issues, not files, because one file can add more than one entry (Shrike 2628 F2, F3).
