---
bump: patch
type: fixed
---

The `.REC` converter has known-answer tests for its device-clock stamps, its sample spacing and its
GYRO scale. Before, a test compared two runs of the converter, so a flipped sign on the sensor term
cancelled out and stamped every row in 1974. The tests now compute each expected stamp by hand from
the container, and they read back the text that the writer puts in each row.

`stitch_31d` also writes one run-time `tepna.verdict/1` object, `STITCH-VERDICT.json`, beside the per-tool manifests. `checked` is the nights written. `excluded` is the night directories left out (no PASS verdict, or older than the window). A run that writes no night reports `NOT_RUN` with a reason. The `--verdict-sample` object comes from the same builder (VRD-stitch-31d-1).

The same file also pins the trailing-byte trims (R4), the gap count and the predecessor after a gap (R5), the report span and delivered rate (R7) and the default output path (R8) of `rec_to_psl`.
