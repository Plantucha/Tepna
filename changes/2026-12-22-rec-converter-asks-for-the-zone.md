---
bump: patch
type: changed
brief: none
---

The offline `.REC` converter (`rec_to_psl.py`) needs `--tz-offset-min` on each run. Before, it wrote UTC into a local-time column when the caller gave no offset. The nightly air audit (`tepna-sniff.sh`) names its files by the local date.
