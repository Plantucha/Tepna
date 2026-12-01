---
bump: patch
type: fixed
brief: none
---

HRVDex measured its reader's drop count on every parse and then threw it away. `commitRows` kept only the surviving rows, so the Ganglior bus export published `rowsDropped: null`, which means "no counter on this path". A 4-row file that lost one row exported as a clean 3-measurement recording.

`commitRows` now sums the count across every import that contributed one. The sum goes to `null` for the rest of the session when a contribution arrives with no counter. A `localStorage` restore is such a contribution, so its total is unknown rather than partial. The app carries the rider across its own filter and the status line names the loss.

This fix came out of a triage of Shrike's thirteen Item 20 app absence reports. A probe refutes the one finding they carry: the app filter removes nothing.
