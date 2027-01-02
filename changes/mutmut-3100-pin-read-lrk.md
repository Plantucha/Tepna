---
bump: patch
type: changed
brief: none
date: 2027-01-02
---
**The mutation gate of capture-host runs mutmut 3.10.0, after a recorded read.**

- The file of the development tools and the CI job pin the same version again.
- Both versions make the same list of mutants: 110197 names over 168 modules, and no name moved.
- Version 3.10.0 reads the name of the active mutant once, when it loads. The second vote of the gate starts a new process, so it still tests the mutant. Tests with real mutants show this.
- The full Python suite passes with the new version and pytest 9.2.0.
- A local run keeps its generated mutants for the next run. It now keeps them per mutmut version. Before, a run after this change took the mutants of the old version.

Each local environment needs the new version too. Until then `devfloors.py` reports `OFF_PIN`.
