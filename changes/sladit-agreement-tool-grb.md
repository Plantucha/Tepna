---
bump: patch
type: added
nodes: [suite]
brief: none
---

**A new tool compares each GlucoDex card with the R package iglu on one open CGM set.**

- `tools/sladit-agreement.mjs` is the tool of the study "Sladit". A record is one calendar day of one person.
- Each exact card gets its own status. The margin of each card, the floor of 202 readings and the minimum
  of 100 checked days are constants of the tool. No flag changes them.
- iglu runs as a separate R program. No line of iglu is in the repository.
- The selftest uses made-up records only. It has a known-answer test for a cadence of 15 min, for a file
  in mmol/L and for the "Low" and "High" cells, because no real file of the study tests them.
- The tool refuses an output folder inside the repository, a source file that differs from the SHA-256
  list of the publisher, and a file with no unit in its header.
- The tool has a second reader for the study "Sladit 2". It reads Excel tables in one zip at a step of
  15 min, through a separate Python program. The floor of that study is 68 of 96 readings on one day.
- The second reader refuses a zip with a different SHA-256, a table with no unit, and the two tables of
  a period that has two.
- The stamped texts name the tool by the SHA-256 `35f73f0ad53e…`, and the tool on main has `6c08269bbb5b…`:
  the nine `absence-ok:` comments of commit `845d00fa76` are the only difference.
