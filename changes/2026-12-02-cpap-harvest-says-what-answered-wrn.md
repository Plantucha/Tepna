---
bump: patch
type: fixed
brief: none
---

The CPAP harvest blob now says what answered at the card root (Tern batch 42, H2).

- A 200 page that is not a directory listing is an error. Before, it read as an empty card, and the manual pull reported `ok`.
- `nights_on_card` is null when the walk read no DATALOG listing. 0 now means an empty DATALOG only.
- A night counts only when its walk wrote a file or found one present.
- `nights=set()` pulls no night. Only None pulls every night.
- The manual pull reads the same rule as the nightly loop: `error`, `partial`, `barren`, `ok`. A `barren` pull is not `ok`.
