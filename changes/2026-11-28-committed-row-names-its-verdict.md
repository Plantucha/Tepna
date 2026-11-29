<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Make an OxyII COMMITTED ledger row say whether the recording's trailer parsed.

`_pull_once` commits a file that holds every byte the ring declared, even when the Format-A
finalisation trailer never parsed. That choice is deliberate: PARTIAL is the re-pull state, no retry
counter bounds a re-pull, and a session the ring never finalised would otherwise cross the BLE link on
every pass forever. The cost landed on the reader. `current()` is last-row-wins, so a consumer reads
the COMMITTED row, and that row agreed with a finalised one on every field except the hash, while the
PARTIAL row carrying the verdict sat one position back in a file nothing re-reads.

`make_row` now carries `classified`, the classifier's verdict for the bytes the row describes, and the
pull writes it onto the COMMITTED row. A row whose writer ran no classifier reads `null` rather than a
borrowed verdict. The state vocabulary, the commit gate and every existing state sequence stay as they
were; `COMMITTED`'s own definition in `oxy_inventory` now says accepted rather than verified, and
points at the new field.

`acq_evidence_o2ring.assemble_dat` was the consumer that paid. Without an `oxy_transfer.verify()`
result it fell back to the state word, and it read COMMITTED as `VALID` at the depth
`size+finalised` — a depth that names a check nobody ran on a recording whose trailer never parsed.
It now reads `classified` beside the state, and it answers `UNKNOWN` with no depth over that pair. The
bytes are not `INVALID` either, because no checker judged them.
