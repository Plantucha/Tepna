---
bump: minor
type: added
---

`papers/effort-typing-null.html` leaves the claim-marker baseline, which now holds one paper.

A new tool, `tools/effort-typing-census.mjs`, writes the census the paper's section 2 publishes. It
counts the device-scored apneas under the paper's OWN inclusion rule: at least 8 s long, with at
least 90 s of preceding context inside one H10 accelerometer fragment.

The published trio does not reproduce. The paper states 392 apneas over 22 nights, 370 central and
31 obstructive. Its own rule, applied to this corpus, retains 340 over 28 nights, 316 central and 24
obstructive. The gap is 52 events. Both brackets sit beside it: 344 events fall inside an
accelerometer span at all, and 562 fall on a paired night, so even the ceiling is under the
published count. A section 2 note states this, and eight markers bind what the record supports.

This tool searches for no other filter. A cut that somebody finds by trying cuts until one prints
392 fits that number, and it measures nothing.

The record publishes pooled counts and a night-set digest. It carries no per-night row, and it names
neither corpus input. No validity sidecar ships beside any accelerometer fragment, so the record
reports accelerometer validity as UNKNOWN and calls a span a ceiling on coverage.
