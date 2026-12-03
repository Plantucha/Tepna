---
bump: patch
type: fixed
---

`localstamp.fold_candidates_ms` now refuses an aware datetime with a `ValueError` (Tern batch 48 unit K6, findings L2b and L4). An aware stamp ignores `fold`, so both candidates were equal and the stamp read as unambiguous with no count. Each reader treats a `ValueError` as an unusable row. Two new tests compare the full date of a `CivilFrame` stamp on each side of midnight.
