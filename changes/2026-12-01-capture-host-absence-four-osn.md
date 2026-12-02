---
bump: patch
type: fixed
---

Four capture-host outputs no longer write a zero for a value nobody measured.

- The night-QC rate row reports `negotiated_starts` as null when the night has no negotiation record,
  as its two sibling fields already did. A present record with zero starts still reads 0.
- A writer that timed no fsync barrier publishes `fsync_max_ms` and `fsync_last_ms` as null. The
  monitor already treats a null as no chip.
- The adapter-HCI journal writes `probe_ms` empty on the two rows that were built without a probe,
  and `parse_row` reads an empty field as null.
- `ring-rate-cause` decompose returns null for the cause, the loss term and the jitter term when the night
  has no delivered step. A new `termsMeasured` flag says which case a row is in.
