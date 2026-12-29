---
bump: patch
type: fixed
brief: none
---

- **The evidence of a stored ring file is `PARTIAL` only for a file that is too short.** A file that was longer than the observed session got the same word, although it lost nothing. The record keeps the difference and its sign.
- **A clock offset is a measurement only with a finite number, a time and a reference.** An offset with no time could move the start of a CPAP oximetry file.
- **A count in the evidence record is a whole number of 0 or more.** The record accepted a true value, a negative number and a NaN. Some readers cannot open a JSON file with a NaN.
