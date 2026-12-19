---
bump: patch
type: fixed
brief: none
---

The Integrator reads the start of an OxyDex night the same way on its two import paths. A text start no
longer hides the numeric start of the night, so the events of that night keep their place. The Integrator
also counts a stamped event that matches no night. The import warning and the node chip show that count.
