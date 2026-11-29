---
bump: patch
type: changed
brief: none
---

The trim-output hook now also caps a Bash output by characters. When a stream is longer than 4,000 characters after the line rule, the session sees the first 2,400 and the last 1,600 characters around one counting line. The full output stays in a file, and the counting line names it. Over 3,562 Bash results from 2026-11-28 09:00Z to 2026-11-29 07:30Z, the cap removes 14.4 % of the output characters.
