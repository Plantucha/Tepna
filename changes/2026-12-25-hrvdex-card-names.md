---
bump: patch
type: fixed
---
HRVDex: three cards have names that say what the numbers are. The numbers do not change.

- "Recov Index" is now "rMSSD vs baseline". It is the rMSSD of the day divided by the mean of the 7 days before. Nobody measured a recovery.
- "Recov Debt" is now "Low rMSSD days". It counts the days in 14 with an rMSSD below the usual day-to-day spread.
- "Energy" is now "Energy (Welltory)", because the vendor computes that score.

The first two cards give no verdict colour now. The hero, the chip, the tile, the table and the chart show them in a neutral colour. The colour of the Energy card does not change.

The ids and the export fields keep their names. The CSV file also keeps its former headers, so a file from before this change and a file from after it have the same header.
