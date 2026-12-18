---
bump: patch
type: fixed
brief: none
---

Six analysis tools stop reporting a decision that they did not make (Shrike 864, 867, 869, 871, 872 and 873).

`tools/beat-correspondence.mjs` reads UNKNOWN when a seam state is not read. It refuses a tied anchor or a tied plane with a verdict and exit 1. Its verdict carries the seam states, the anchor margin, the plane margin and the pair.

`tools/mutation-crawl.mjs` marks a mutant that differs from the baseline only by a timeout as UNDECIDED-TIMEOUT, never KILLABLE.

`tools/extreme-mutate.mjs` builds the ratchet population from the ledger verdicts. It opens a function body after the parenthesis that closes the parameter list, so a default value with braces no longer opens the body early.

`tools/analysis-rerun.mjs` gives SHORTFALL for a requested figure that the run did not write. It refuses a paper-scale mismatch and a generator swap that the rebuilt page does not show. An entry with a different or absent generator version runs again.

`tools/oracle-ecg-firmware-rr.mjs` counts the unanchored beats inside coverage in the firmware share. Its RR pairing uses each self beat once.

`tools/fold-generation.mjs` prints the read night count, the stamped night count and the scope beside `foldGeneration=`, so two night sets give two stamp lines.
