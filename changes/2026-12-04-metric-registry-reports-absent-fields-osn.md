---
bump: patch
type: fixed
brief: none
---

# The metric registry reports an absent label, unit or grade, and the legend counts its discs

- A registry entry with no label, no unit or no evidence grade published a default with no report. The engine now prints one report for each such field, and the entry names the fields in `_absent`.
- A badge for a value that is no grade still draws the experimental disc. The disc now reads "Ungraded" and carries the mark `data-ev-ungraded`.
- The evidence legend put its dividers by the place of a key in the request. A request that started with an invalid key started with a divider. The legend now counts the discs that it drew.
- A legend request with no valid grade returns no strip.
