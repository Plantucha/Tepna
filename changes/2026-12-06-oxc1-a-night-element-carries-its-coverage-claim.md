---
bump: patch
type: fixed
brief: none
---

An OxyDex night element now carries the coverage claim of its own night.

`oxyCoverage` builds a coverage block for a night with a dropout, and the night
object has carried it for months. The export element wrote no `coverage` key.
The app copied the block to `recording.coverage` for a single-night export only.

A two-night export therefore stated the dropout nowhere. The fusion adapter read
null for each night, and the overlap arithmetic fell back to the envelope. A ring
dropout inside such a night counted as recorded time.

The night element now states the claim beside the night it describes. A night
that declares no claim exports no key, so a contiguous export keeps its bytes and
no night publishes a full-coverage number it did not measure.

The single-night `recording.coverage` road is unchanged, because the envelope
block answers a question about the recording.

The shared export allow-list now declares the key too. Every app export leaves
through `dexScrubExport`, and `ALLOW.element` in `export-schema.js` named no
`coverage`, so the scrub deleted the new key on the way out and reported
`scrubDropped: ["nights[].coverage"]`. The envelope twin survived that scrub,
which is why a single-night export kept its claim. The declaration serves
`nights[]`, `recordings[]` and `sessions[]`, so it covers every node that
publishes a per-element coverage block.
