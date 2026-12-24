---
bump: patch
type: fixed
brief: DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md
---

The scoring tool of study 6 (Vrtet) now has the repairs that it needs before the stamp of its pre-statement.

- The tool takes the rate from the stamps, with the block rule of the node. It refuses a recording whose stated rate does not agree with that rate.
- Each row goes in the slot of its own stamp. The tool refuses a recording where too many rows find a full slot.
- The tool takes no default clock.
- A night with no movement range is not refused: its epochs count as covered with no vote. Each other absent consensus is a refusal.
- The tool refuses a rate of 500 Hz or more by name. At that rate the 1 ms edge rule of the grid has no room.
- Before the read, the tool checks the stamped text with `tools/pre-statement-stamp.mjs` (`--pre <path>`). It refuses the read unless that check passes.
