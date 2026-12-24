---
bump: patch
type: fixed
brief: none
---

HRVDex marks each generated row as synthetic. The mark stays in the browser store, and the table, the CSV, the JSONL and the node-export show it. The CSV and the JSONL also give the time of each reading.

In the review card, a long event list states how many events it leaves out. An event with no absolute stamp shows a date only when its day is known. The generation stamp keeps its time zone. Clear hides the export bar after a review.
