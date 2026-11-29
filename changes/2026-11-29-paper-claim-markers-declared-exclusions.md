---
bump: patch
type: fixed
brief: none
---

Let a reader declare that a page publishes no result a CLAIM marker could bind.

`tools/paper-claim-markers.mjs` computed its `no-published-number` exclusion from a digit test over
the visible body. Two pages carry digits that state no result: section numbers, a version string, a
product name, a licence identifier and an undecoded entity. The gate ruled both pages in, so each
one sat in the grandfathered baseline owing a marker for a number it never published, and no marker
could ever retire either key.

`tools/paper-claim-marker-baseline.json` now carries a `declared` map. Each entry states a reason
from the gate's vocabulary, the page's own words as the evidence, who declared it and when. A
declaration is falsifiable. A page that binds a number reds its own declaration. A malformed entry
excludes nothing and leaves its page in the finding set. A declared key that names no paper reds,
and so does a page that the file both declares and baselines.

The `unmarked` set shrinks from 8 entries to 6, the gate checks 21 papers of 24, and the tool's
selftests rise from 70 to 97.
