---
bump: minor
type: fixed
brief: none
---

ECGDex shows the hours under its CVHR index, or the cause when there is no index.

The page printed the index with no coverage. An index over 1.2 hours looked the same as an index over the full record. When the index was refused, the CVHR card printed "index null/h", and no place gave the cause.

- All five places that print the index now give the hours in use and the hours with beats.
- A refused index shows a dash and its cause in plain words.
- `detectCVHR` returns the new field `baseSec`, the seconds with beats before the exclusion. No index changes. The export has no new field, but the code of the DSP moves, so `computeHash` moves.
