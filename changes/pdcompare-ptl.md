---
bump: patch
type: fixed
brief: none
---

PulseDex: the two-signal compare card draws again, and a loaded reference no longer stops the next recording.

- The card called `tierBadge`, which the render module did not publish. The card stayed empty and the page
  said that the reference could not be read. A recording loaded after the reference did not load at all.
- The render module now publishes the name. A test draws the card with only the names the page publishes.
- The card keeps the refusal of the loaded recording. After a clock seam, its SDNN, rMSSD and pNN50 and the
  figures that need them read "—" with the reason. The beat-level agreement stays.
