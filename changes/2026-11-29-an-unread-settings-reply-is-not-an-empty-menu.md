---
bump: patch
type: fixed
nodes: [suite]
brief: none
---

A PMD settings read that produced nothing now says so. The parser answered an empty pair for a device that declared no menu and for a reply that never arrived. All three reporting arms read that pair, so a stream with no `rates` config captured the whole night with no line anywhere.

`polar_pmd.is_settings_response` answers whether a reply parsed at all. It holds the parser's own header guard, so the two cannot drift. `capture.py` warns once per negotiation when the read produced nothing parseable, whatever the config says.

The guard's two excused mutants are killable through that predicate. Both entries leave the equivalence ledger and the ratchet carries the reason.
