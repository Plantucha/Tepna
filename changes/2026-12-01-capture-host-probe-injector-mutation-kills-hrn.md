---
bump: patch
type: changed
brief: none
---

Kill 48 real mutation survivors in three capture-host modules, from Shrike's `MUT-probe_buzz_fiducial`, `MUT-adversarial_capture` and `MUT-mutation_set` reports (item 39). Tests only — no source change in `probe_buzz_fiducial.py`, `adversarial_capture.py` or `mutation_set.py`.

The fakes were the gap, not the assertions. `_Ring` and `_FakeClient` ignored the GATT characteristic, the write-response mode, every constructor argument and each sleep duration. A probe that writes 0x83 to the wrong handle therefore passed. So did a shim that hands `None` to the real `BleakClient`. The probe's `monotonic` fake also started at `t0 == 0.0`. At that value an `elapsed = monotonic() + t0` miswiring gives the same number as the right one.

Help text, banner wording, `indent=`/`sort_keys=` and the prose clauses of a refusal are left unpinned on purpose.
