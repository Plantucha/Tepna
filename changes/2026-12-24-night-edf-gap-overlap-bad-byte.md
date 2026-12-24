---
bump: patch
type: fixed
---
The EDF export of a night (`night_edf.py`) has four repairs (board #23206, ruling #23220).

- A RUNS span that goes over a gap gets one mark on each side of the gap. Each mark lasts as long as its own exported samples. Before the repair, the first part got a mark with the length of the full span. The part after the gap got no mark. The XDF and BIDS exports use the same marks.
- Two runs no longer share a time. A run that starts more than half a sample before the last record ends loses its first records. They count as `out-of-order`. Inside one run a small overlap stays, and the manifest gives the largest one as `overlap_ms`.
- A byte that is not UTF-8 makes its row absent, and the manifest counts these rows as `bad_byte_rows`. Before the repair, the export of the full night stopped with no manifest.
- The tool prints the number of exported files and exits 1 when it exports none, as `night_xdf.py` and `night_bids.py` do.
