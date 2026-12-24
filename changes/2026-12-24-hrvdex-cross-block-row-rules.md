---
bump: minor
type: fixed
brief: none
---

The HRVDex trend block uses one kind of reading. Before, a change from 5-minute readings to all-night records gave an "improving" SDNN with no change in the person.

- The block trends the kind that has more rows, spot or all-night. On a tie it takes the all-night rows.
- The resting heart rate reads morning and all-night rows only. An afternoon reading no longer enters it.
- A generated row leaves the trend when real rows are present. A block with generated rows only has a mark.
- `rowSelection` gives the kind and the counts. `droppedItems.byReason` gives the reason for each row that left.
