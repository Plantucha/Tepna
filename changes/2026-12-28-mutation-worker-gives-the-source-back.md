---
bump: patch
type: fixed
brief: none
---

The JS mutation tool puts the source back in each worker tree after the last mutant of a file.

- One run uses the same worker trees for each file. Each tree kept the last mutant of a file.
- The tool then judged the next file over that mutant.
- The clean run of the next file then had a red group in worker 1. A kill by that group alone became INVALID.
- A mutant that stayed in another worker had no sign. It could make a false kill in the next file.
- The restore also occurs when a test step throws. The source of the caller is not written.
- The tool counts the verdicts of each file. It stops with exit 2 when that count differs from the number of mutants.
