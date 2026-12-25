---
bump: patch
type: fixed
brief: none
---

tools: the night fold compares the ring's clock error with its clock readings, not the start delay of a file.

- `ringCrossCheck` in `trio-batch.mjs` compared the fitted lag with the last clock reading. The lag is the start delay between the stored file and the live file. So a ring worn 40 s before the connect read as a clock 40 s off.
- The fold now takes the name stamp of the stored file minus its fitted start. The night file has it as `offsetS`, and `lagS` stays.
- The allowance is now 8 s plus the drift. The two columns of one pair can differ by 8 s.
