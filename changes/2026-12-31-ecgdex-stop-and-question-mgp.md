---
nodes: [ECGDex]
bump: minor
type: added
date: 2026-12-31
---

**ECGDex has a Stop button, and it asks before it reads very large files.** The other nine apps have both.

- **Stop** ends a load at any time. Each recording that was ready stays on the page, and the page names each
  file that it did not read to the end. An export does not name these files.
- **The question** comes before a drop of more than 1000 MB. It gives the size and a time. A usual night with
  its motion file holds about 300 MB, so it loads with no question.
- When a load ends with no result, the page no longer shows cards of the recording that failed.
- A recording that you replace stays in the list when the new file gives no result.
- A print during a load says that the load was not complete, and the ring does not cover a chart.

No calculated value changes.
