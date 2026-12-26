---
bump: patch
type: fixed
---

fix(tools): the adoption delta keeps a measured verdict, counts an INVALID result, and refuses a torn block before it writes

`tools/mutation-adoption-delta.mjs` had six faults (board #27277, ruling #27285).

- A START line after a verdict removed the verdict. In the before-journal the verdict now stays, as
  `readJournal` of `mutate.mjs` keeps it. In the after-journal the key stays UNJUDGED.
- A mutant that had a verdict and is INVALID in the after-journal was in no count. It has the count
  `invalidAfter` now, in the row and in the block, and the terms sum to the survivors of the before-journal.
- The second `--write` after a torn block deleted the draft text between two start marks. A start mark
  with no end mark, and a second start mark before the first end mark, are now a refusal that names the
  line. The tool writes no row and no block in that case. The drafts file gets its new text through a
  temporary file and a rename.
- An unknown flag, and a flag with no value, exit 2 and name the flag.
- Two paths to one file are a refusal, also through a link. Two journals with the same bytes give a
  warning and no refusal: a verdict line holds a lap duration and no wall time, so a true zero can give
  the same bytes.
- An import of the module no longer stops the process. A test group imports it and calls its functions.
