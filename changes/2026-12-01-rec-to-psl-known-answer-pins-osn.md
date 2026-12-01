---
bump: patch
type: fixed
---

The `.REC` converter has known-answer tests for its device-clock stamps, its sample spacing and its
GYRO scale. Before, a test compared two runs of the converter, so a flipped sign on the sensor term
cancelled out and stamped every row in 1974. The tests now compute each expected stamp by hand from
the container, and they read back the text that the writer puts in each row.
