---
bump: patch
type: changed
brief: none
---

Kill 48 real mutation survivors in three capture-host modules, from Shrike's `MUT-probe_buzz_fiducial`, `MUT-adversarial_capture` and `MUT-mutation_set` reports (item 39). Tests only — no source change in `probe_buzz_fiducial.py`, `adversarial_capture.py` or `mutation_set.py`.

The fakes were the gap, not the assertions: `_Ring` and `_FakeClient` ignored the GATT characteristic, the write-response mode, every constructor argument and each sleep duration, so a probe writing to the wrong characteristic and a shim handing `None` to the real `BleakClient` both passed. The probe's `monotonic` fake also started at `t0 == 0.0`, where an `elapsed = monotonic() + t0` miswiring is arithmetically identical to the right one.

Help text, banner wording, `indent=`/`sort_keys=` and the prose clauses of a refusal are left unpinned on purpose.
