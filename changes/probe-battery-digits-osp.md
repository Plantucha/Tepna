---
bump: patch
type: fixed
brief: none
---

The probe batteries now tell small numbers apart. Before, each number kept six decimals only, so 3e-7 and 4e-7 gave one answer. A mutant that changed such a value then read as equivalent. Below 1 the batteries now keep nine significant digits. No app changes.
