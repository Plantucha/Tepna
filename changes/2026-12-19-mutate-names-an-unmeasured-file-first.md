---
bump: patch
type: fixed
brief: MUTATION-DECLARED-EXCLUSION-2026-10-03-BRIEF.md
---

`tools/mutate.mjs` no longer says that a diff has nothing to gate when it could not measure one of the files.

A diff can hold one file with no mutable operator and one file that the run could not measure. The tool answered `NOT_APPLICABLE` with exit 0 and did not name the second file. It now answers `UNKNOWN` with exit 3, and its reason names the file. A diff that has no mutable operator at all still answers `NOT_APPLICABLE`.
