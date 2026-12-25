---
bump: patch
type: changed
nodes: []
---

The stamp tool now reads a new pre-statement with the writing rules before it sends a hash. A text with a finding gets no stamp and exit 2. Before, a bird could stamp such a text, and then no edit could repair it.

Check 7 of the PR gate now lets a new text in `pre-statements/` keep its findings in one case. The stamps of two pinned authorities must verify over the bytes that the PR adds. Each stamp must also show a time before 2026-12-26 00:00 UTC. The gate prints the name of each such text and its finding count. A text with one stamp, a changed text and a file in another folder fail as before.
