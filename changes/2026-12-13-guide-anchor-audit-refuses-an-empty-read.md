---
bump: patch
type: fixed
brief: RESIDUE.md
---

The guide anchor audit now refuses a guide that it could not read, and it reads every quoting style (Shrike 548). Before, an empty or non-HTML guide printed "0 defect(s)" and exited 0. A single-quoted or unquoted link to a deleted section was not seen at all.

The audit refuses a guide by name in three cases. The guide holds no link and no id, a script never closes, or the section map has no parsable list. A sweep that refuses a guide, or finds no guide, exits 2. The total line counts only the guides it read.

The id scan also no longer reads `data-id` as an id. On main this drops 40 such values from the ECGDex, OxyDex and PpgDex counts, and every link still resolves. The header now says that the served copies under `docs/` sit outside the count.
