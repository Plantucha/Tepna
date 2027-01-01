---
nodes: [ECGDex]
bump: patch
type: changed
date: 2027-01-01
---

**ECGDex gives no color to eight numbers, because no published limit fits them.** No number changes.

- The numbers are the resting heart rate, rMSSD, SDNN, SDANN, the SDNN index, SD1, SD2 and pNN50.
- The resting heart rate and rMSSD had limits from a line of the app. That line has no source.
- Its heart rate rises with age. The median in the CDC report NHSR 41 does not.
- The SDNN limit of 50 ms in the literature is for 24-hour recordings of cardiac patients.
- The published limits of SDANN and the SDNN index are also for 24 hours. The app graded each record from 90 minutes.
- Voss 2015 gives means of healthy persons by age and proposes no limit.
- The guide has no color bands for rMSSD now.
- The guide gives no apnea likelihood for the surges index now. Our own test did not confirm that link.
- The page now says "app estimate" in place of "age norm" and "typical for age".
- The summary CSV copies these rows. So its range and status cells change for the same eight numbers, and each number in the file stays.
