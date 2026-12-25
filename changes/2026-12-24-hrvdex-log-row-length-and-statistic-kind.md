---
bump: minor
type: fixed
brief: none
---

HRVDex reads the length that a PulseDex row of the measurement log states.

- Before, a night of 480 min that started at 23:00 was an evening spot reading. Its rMSSD got the evening factor, and its heart rate left the resting trend.
- A long record in the log holds the median of its windows. An export holds the value of the whole record. One trend now holds one kind. `rowSelection.statKind` names it, and the other rows leave as `other-statistic-kind`. The rolling windows and the baselines follow the same rule.
- The same log, read again, gives a stored row its length. It adds no second row.
- `rowSelection.unknownSpanRows` counts the rows that state no length.
- A score that the source rule left out has the reason `import-score-excluded`. A row with no time stamp has the reason `no-stamp` in the resting heart rate.
