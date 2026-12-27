---
bump: patch
type: fixed
brief: none
---

This change repairs six HRVDex display faults.

- An empty date range now clears the CAMQ chart and the two count lines. The page kept the old ones.
- The morning band covers empty days only between two morning readings. It ignored the rows on the two sides.
- A value that the vendor left blank stays blank in the table, the charts and the alerts. The page printed a 0.
- The high-stress chart counts days. One high reading makes the day high. The chart counted readings.
- A stored refusal reason prints as text. The page wrote it as markup.
- The 7-day mean of ln(rMSSD) has its own axis on the right.
