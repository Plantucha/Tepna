---
bump: patch
type: fixed
---

A crossnight trend over an undated order now refuses, and a baseline window needs three items (CN-F, Tern batch 81).

- **C1.** An engine reads the points in sort order when one point has no stamp. The envelope sorts an undated item last, so that order is not a measured sequence. The trend label and the half-to-half change described the sort, not the nights. Now `trend.label` reads `insufficient` with `trend.labelReason: 'undated-item'`, and `change` is null. The validator accepts the null change when the reason stands. One guard in `crossnight-envelope.js` covers all eight node engines.
- **C2.** `baseline.window` named a one-item baseline at n 2, where the block has no mean and no SD. The window now starts at n 3.
