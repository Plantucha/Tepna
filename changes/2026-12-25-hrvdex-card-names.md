---
bump: patch
type: fixed
---
HRVDex: four cards have names that say what the numbers are. The numbers do not change.

- "Recov Index" is now "rMSSD vs baseline". It is the rMSSD of the day divided by the mean of the 7 days before. Nobody measured a recovery.
- "Recov Debt" is now "Low rMSSD days". It counts the days in 14 with an rMSSD below the usual day-to-day spread.
- "Energy" is now "Energy (Welltory)", because the vendor computes that score.
- "Overtrain Risk" and "OTR Index" are now "SNS/PSNS over pNN50". It is a ratio of two vendor scores, made larger when pNN50 is low. One reading shows no training load.

"SNS/PSNS over pNN50" gives no verdict colour in the tile, the table or the chart. Its limits of 5 and 15 had no published source, so the line "Caution (15)" left the chart. The page and the guide no longer name overtraining or overreaching.

The first two cards give no verdict colour now. The hero, the chip, the tile, the table and the chart show them in a neutral colour. The colour of the Energy card does not change.

The ids and the export fields keep their names. The CSV file also keeps its former headers, so a file from before this change and a file from after it have the same header.

Four sentences of advice left the page, because a ratio of rMSSD is no advice on training or rest:

- the note of strong recovery with a green light for training. A high score now gives the balanced note.
- "Rest day indicated" on the low rMSSD alert, and "Good day for higher intensity training" on the high one. Both alerts are neutral now.
- "Recovery priority day" on the low Energy alert. The alert now says that the vendor score is below 30.

The hero of HRVDex gives no advice now and names no autonomic state, because a vendor score alone shows neither. The tiers are "High", "Good", "Moderate" and "Low". The note names the vendor score, its band and the limits of the band. The Stress alert gives its limit and no advice. The limits and the colours do not change.
