---
bump: patch
type: changed
brief: MUTATION-SCOPED-GENERATION-2026-09-28-BRIEF.md
---

The capture-host mutation gate generates mutants only for the functions that a change touches. `mutmut` applies a name filter when it runs mutants, and it writes the mutants of the whole module first. `tools/mutmut_scoped.py` drops the other functions before `mutmut` writes the file.

Each mutant keeps its number, its text and its verdict. A test compares a scoped run with a whole run on a small module. The gate reads the generated file back, and it refuses a run that left its scope.
