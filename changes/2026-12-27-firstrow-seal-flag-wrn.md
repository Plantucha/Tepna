---
bump: patch
type: fixed
---

**Two capture-host tools do what their name says again.** `probe_firstrow_equivalence.py` had typed line ranges
that no longer fitted the code, so it stopped at its first check. It now finds each unit by name. Three of its
checks named code that has since changed; they now fit the code of today, and its inputs include the last row.

`seal_vectors.py` wrote over the committed test vectors on each call. It now writes with `--write` only, and
`--selftest` rebuilds the vectors in a scratch folder and compares each byte. Both tools refuse an unknown option.
The self-test also reports a stale file in the committed folder, and an absent input is exit code 2.
