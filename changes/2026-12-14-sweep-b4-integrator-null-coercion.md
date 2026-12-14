---
bump: patch
type: fixed
brief: RESIDUE.md
---
The Integrator no longer reads a null as a measured 0 in three places.
A detector-stability block with a null slope gives no stability verdict.
A device with no measured clock offset is not a usable clock for the pair offsets.
The all-node intersection reads null when the Integrator never computed it: a dated record with no declared end, or fewer than two dated nodes.
