---
bump: patch
type: fixed
---

The mutation gate of `capture-host` reads the diffs of all mutants of a group in one process. Before, it started one `mutmut show` for each mutant, at about 0.3 to 0.5 s each. On a made-up module with 248 mutants the read took 64.4 s before and 0.35 s after. Each text was the same byte for byte. A diff that cannot be read stays a required survivor, and the gate prints how many it lost.
