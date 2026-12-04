---
bump: patch
type: fixed
---

An EDF+D record sits at its own onset, and a truncated EDF file states where it lost records (EF-1, Tern batch 190 F1).

- `cpapdex-edf.js` reads the C or D letter after `EDF+`. For an `EDF+D` file it keeps the onset of each record's timekeeping TAL as `recordOnsets`. It also returns `partialTail`.
- `ingestEDF` places each `EDF+D` record at its onset and writes NaN over a declared gap. Before, a 637 s gap became four adjacent epochs and a 120 s night. Now an epoch over the gap refuses as `partial-hole` or `signal-absent`, and its band row reads null.
- An onset that does not parse or that overlaps keeps the records end to end. `recordTime.reason` names the cause, and the file still reads.
- A truncated file states `lossPosition`. A payload that ends inside a record reads `end`. A payload of whole records that falls short of the declared count reads `null` with `record-loss-position-unmeasured`. The app status line now names only a measured position.
