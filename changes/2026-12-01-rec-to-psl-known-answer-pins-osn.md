---
bump: patch
type: fixed
---

The `.REC` converter has known-answer tests for its device-clock stamps, its sample spacing and its
GYRO scale. Before, a test compared two runs of the converter, so a flipped sign on the sensor term
cancelled out and stamped every row in 1974. The tests now compute each expected stamp by hand from
the container, and they read back the text that the writer puts in each row.

`stitch_31d` also writes one run-time `tepna.verdict/1` object, `STITCH-VERDICT.json`, beside the per-tool manifests. `checked` is the nights written. `excluded` is the night directories left out (no PASS verdict, or older than the window). A run that writes no night reports `NOT_RUN` with a reason. The `--verdict-sample` object comes from the same builder (VRD-stitch-31d-1).

The same file also pins four more `rec_to_psl` facts. R4 is the trailing-byte trims. R5 is the gap count and the predecessor after a gap. R7 is the report span and delivered rate. R8 is the default output path.

`polar_pmd.tlv_settings` is a new tokenizer for the PMD settings block. `rec_to_psl.parse_header` now calls it, in place of a hand-advanced `while` loop. Output is unchanged (T). The twin loop in `probe_verity_survey.py` belongs to #6553 and stays out of this change.
