---
bump: minor
type: fixed
nodes: [OxyDex]
---

OxyDex shows no VO₂ estimate, zone or readiness score that your profile makes meaningless.

- With a beta blocker, OxyDex shows no VO₂ estimate and no training zones. They come back when you enter a highest heart rate that a test measured. The MAF rate stays absent, because it comes from the age alone.
- With atrial fibrillation or an age below 18, OxyDex also shows no readiness score. Each place says why.
- With atrial fibrillation, OxyDex shows no number that it makes from the beat-to-beat change of the pulse. This includes the pulse spikes and each index that counts them. The dip of the pulse and the estimates of REM and deep sleep are absent too. The ECG of the same night goes before your answer in the profile.
- With a beta blocker, these numbers stay, with a note that the medicine changes them.
- Below 18, OxyDex shows each measured number with no adult class, no adult colour and no AHI estimate.
- A highest heart rate that you enter now goes into the zones and into the first estimate of a night. Before, both used the age formula.
- The page says when it assumes your age. Before, it used age 49 with no word.
- The VO₂ class stands on the first load of a night. Before, it was "Unknown" until you changed the profile.
- With atrial fibrillation or an age below 18, OxyDex shows no MAF rate.
- An ECG with some irregular beats does not cancel your answer "yes" for atrial fibrillation. Only an ECG with no sign of it does.
- The JSON export keeps each raw number. A list in the file, `profileLimit`, names the numbers that the page leaves out. The block for many nights in that file leaves them out. The exports do not name the cause.
