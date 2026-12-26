---
bump: patch
type: fixed
---

fix(capture-host): the swallow report keeps two survivors apart and compares the owner of a call

`mutation_swallow.attribute` joined two survivors with equal lines in two functions, so its count
was too low. It also matched a fake to a call by the name of the method only, so a fake `get` of any
class took a survivor in `d.get(k, 1)`.

The function is now a part of the identity of a survivor. The report states the owner of each fake
and of the call. It counts the matches whose owners are the same, and the matches whose owners are
two different modules of the standard library.
