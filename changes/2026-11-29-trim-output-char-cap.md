---
bump: patch
type: changed
brief: none
---

The fixed prompt prefix every session reads on each turn is smaller.

- The trim-output hook now also caps a Bash output by characters. A stream that is still over 4,000 characters after the line rule keeps its first 2,400 and last 1,600 characters. One counting line names the file that holds the full output. Over 3,562 Bash results, the cap removes 14.4 % of the output characters. The window is 2026-11-28 09:00Z to 2026-11-29 07:30Z.
- Six procedural sections of CLAUDE.md move verbatim into the skills that use them. Each leaves a short pointer. CLAUDE.md falls from 44,221 to 33,907 characters.
- CLAUDE.md §6 now states the measured floor: 43k tokens for a fresh session and 78k after a compaction.
