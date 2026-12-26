---
bump: patch
type: fixed
brief: none
---
Stage engine: the two functions that scored a night from an unchecked model file are gone.

- `stage-formula.js` loses `evaluate` and `stages`. No page, tool or test called them. They gave a stage to each epoch when a weight was text or absent.
- A packed night with no epoch now gives the text "the night holds no epoch" and not a `TypeError`.
- `verdict.js` and `capture-host/verdict.py` now state a known limit. The check for a second status reads five names at the top level only. The rule itself did not change.
