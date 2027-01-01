---
bump: major
type: fixed
brief: none
---

**PulseDex no longer has the `Coherence` estimate.** The value was `min(100, 70 × rMSSD / SDNN)`, and no source gives the factor 70. It read 93 for white noise and 43 for a regular rhythm of 0.1 Hz, so the name said the opposite of the value.

- The estimate leaves the page, the table, the export and the guide. SD1/SD2 already shows the same information.
- The line "The coherence estimate refused" leaves with it.
- An old export that holds the value still loads. The Welltory CSV keeps its `Coherence index` column, and the cells are empty.

This change is for PulseDex only. HRVDex still shows the vendor value of a Welltory file.
