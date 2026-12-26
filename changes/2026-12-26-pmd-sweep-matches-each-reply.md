---
bump: patch
type: fixed
brief: none
---

The PMD opcode sweep counts only a reply that names the opcode that it sent. It reads the state after each opcode, and it stops at a change or at a read with no answer. It refuses to start while a measurement runs, and it never stops a recording that it did not start. A lost link keeps the map in the report. The exit code is 1 for a change or an unread state, and 2 when the tool could not look.
