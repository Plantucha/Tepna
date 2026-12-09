---
bump: patch
type: fixed
brief: PRE-STATEMENT-STAMPS-2026-12-09-BRIEF.md
---

The stamp tool now reads the organization that signed each RFC 3161 stamp. A text passes only on two different organizations, each matching the pin of its file name. Two stamp files from one company now fail. The tool also parses the whole OpenTimestamps proof and runs every operation from the file digest. Tag bytes inside an argument no longer read as a Bitcoin attestation. A new flag, --bitcoin, checks each claimed block header from two explorers that must agree.
