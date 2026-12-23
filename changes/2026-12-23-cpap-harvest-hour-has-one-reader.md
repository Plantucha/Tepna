---
bump: patch
type: fixed
brief: none
---
A wrong `cpap.at_hour` in the capture config now stops the card harvest with a message that names the key. Before, 13.7 ran at 13 and `true` ran at 1 with no message. A null or a word made the task restart again and again. The two hours of the morning report, `qc.digest_hour` and `qc.baseline_hour`, get the same read. A wrong value there turns only its own job off.
