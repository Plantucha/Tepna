---
bump: patch
type: fixed
brief: RESIDUE.md
---

The `ADAPTERHCI` row for the pinned radio wrote a duration for a probe that never ran (§∅).

#6533 landed the writer half of this fix while this branch waited for a gate repair. `row` now writes
an empty cell for a `None` duration, and `parse_row` reads that cell back as `None`. The producer in
`capture.py` kept writing a number into it.

## The line main still carries

`_record_adapter_hci` starts its clock before it reads the pinned radio's verdict. The recorder does
not re-probe that radio, because the caller already holds the verdict. The span across two
assignments is a few microseconds, and `int()` floors it to 0 ms.

0 ms is the fastest possible probe, so that cell claims a measurement. The clock now starts inside
the branch that probes. The pinned row carries `probe_ms = None`, beside the two tri-states that
already read empty there.

## Two mutation witnesses

`tests/test_adapter_hci.py` pins the empty duration, its round trip, and the measured 0 of a
sub-millisecond probe. It also declines a six-field line, an eight-field line, a torn duration, and a
duration of one space. That last input separates the newline strip from a strip widened to
whitespace. The widened form empties the column, and an empty column reads as a measured absence.

`tests/test_resource_orchestration.py` pins the fsync high-water mark against a swap of the two
arguments of `max`. `0.0` then `-0.0` compare equal and are not the same number, so a needless
re-record shows in the sign.

## What this branch drops in the rebase

#6533 rewrote `adapter_hci.parse_row` and `writers._FlushHealth.note_fsync` in forms of its own. This
branch held a refactor of each, with the same behaviour. It takes main's form for both, and it drops
its two `adapter_hci.py` equivalence entries with them. Both entries claim a header literal that main
no longer carries, so no run generates those two mutants. `RATCHET` gains nothing, and it loses
nothing.

This PR touches capture-host Python only. No bundle, no ledger and no exported value moved.
