---
bump: patch
type: fixed
brief: none
---
Five small repairs in `capture-host`.

- `parse_dat.py` stops at the first byte of the trailer. Before, a ring file with a trailer and no end marker got 16 false samples.
- The sidecar of a ring pull writes `null` for a value that no code read. This applies to `approx_samples`, `finalized` and `trailer`. Before, it wrote 0, `false` and an empty text.
- A whole-number setting refuses a fraction and a boolean. Before, the page stored 2 for 2.9 and 1 for `true`.
- The self-test at start names `tepna-sysfiles.sh`, which runs as root. A test compares the list with the names that the deploy scripts grant.
- `night_bids.py` gives a second device of one model its own label. Before, two devices of one model shared one recording label.
