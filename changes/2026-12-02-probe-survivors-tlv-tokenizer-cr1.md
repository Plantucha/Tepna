---
bump: patch
type: changed
---

Two capture-host probes now have tests for their surviving mutants, and one TLV loop is a tokenizer.

Tern batch 15 (board #10966) named rows P1, P2 and P6 in `probe_polar_usb.py` and S1, S2, S3, S4, S6 and S7 in `probe_verity_survey.py`. Each row now has a test. P2 uses a Polar vendor ID with a wrong product ID, and the dock's product ID under another vendor.

`_settings_from_start` walked its bytes with a hand-advanced index. Under the mutation gate such a loop times out instead of failing. It now reads one byte iterator, and a truncated tail still keeps every complete value before it.

I planted each of the eleven mutants by hand. Each plant fails exactly one new test, and the source returns to its original text after each plant.
