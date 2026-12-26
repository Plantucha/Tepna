---
bump: patch
type: fixed
brief: none
---

PpgDex, OxyDex and ECGDex refuse a row of a runs sidecar that has an empty start field. Before, the empty field read as sample 0 and the row became a run from the start of the record. The start is a whole number, 0 or more. The count is a whole number, 1 or more.

PpgDex does not place a recorded seam from before the record. Before, such a seam landed on the first sample and refused the CVHR index and the beat confidence of a good record. The seam state has the new key `unplacedBeforeStart`. A seam at the first sample counts as a placed seam and refuses nothing.

One unreadable host stamp does not stop the host stamp checks of PpgDex. A file with no device counter keeps its gap check, and a ring raw file keeps its low-rate refusal. A row with no stamp takes the median step in the gap check. The record has the new key `hostStampAbsentRows`: the count of such rows, or null when the file has a live counter.

PpgDex gives the body position `unknown` with the reason `no-gravity-vector` for a gravity vector of size 0. Before, it gave `lateral`. A device PPI row with no header and fewer than 7 fields has a null heart rate. Before, its last field read as the rate.

The detector stability of PpgDex pairs one device marker with one foot. Before, two feet took the same marker, so the paired share read 100 % and the curve showed detector noise that was not there. This moves the paired share and the curve on a record with false feet. The foot whose lag is nearest to the median lag of the record keeps the marker. The markers get a sort before the search.

The profile panel of PpgDex calls the expected rMSSD by age an "app estimate". Before, it called it a median.
