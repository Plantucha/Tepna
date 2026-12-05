---
bump: patch
type: fixed
---

PulseDex and GlucoDex keep the review card on the printed page (RC-1, residue `2026-12-03-review-card-print-rule-spares-only-a-child-of-body`).

Each print rule hid every child of `body` except the review card. But the card sits under `.app-shell` and `main`, so the rule hid the card's ancestor. A print of a review then carried none of the card.

Each renderer now marks every ancestor of the card up to `body` as a print keeper. The rule hides the elements that are not keepers at each level, and never reaches inside the card. The clear removes every mark, so a later print of the normal view hides nothing. The HRVDex remedy of HV-A1 is the model.
