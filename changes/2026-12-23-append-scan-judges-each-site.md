---
bump: patch
type: changed
---

The test that looks for an append with no torn-row rule now judges each append. The rule must name the same path and must stand before the `open`. The test also reads a keyword mode, a mode in a name, a path method, module scope and the mode `a+b`. All sites on main pass the stricter test.
