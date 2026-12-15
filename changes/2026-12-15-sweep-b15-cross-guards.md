---
bump: patch
type: fixed
brief: RESIDUE.md
---

Cross-night engines keep four absences out of their numbers (API sweep items 1113 and 1116: F129, F130, F134, F152).

- An ECGDex record with no CVHR block no longer throws out the whole cross-night block.
- The bootstrap generator divides by 2^31, so its top state never indexes past the end. All eight engines carry this fix.
- A MotionDex or GlucoDex stamp that is not a number counts as undated.
