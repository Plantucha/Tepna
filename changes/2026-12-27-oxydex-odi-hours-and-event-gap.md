---
bump: patch
type: fixed
---
OxyDex: a desaturation rate no longer depends on the sample step or on short absences, and an exported event names its gap.

- **The hours of a rate.** ODI-1, ODI-2, ODI-3, ODI-4, the mean-baseline ODI, the dip rate, the dip density and the crash rate divided by a count of rows. On a made-up night with a true ODI-4 of 10 per hour, a step of 1.25 s gave 12.5, a step of 0.5 s gave 5, and a night with each third row absent gave 15. Each of them now gives 10.
- **Short absences.** An absence with fewer than 10 missing seconds cannot hide a desaturation of 10 s, so it counts as time that was looked at. `stats.odiBridgedSec` gives those seconds when there are any. A longer absence stays out of the hours, as before.
- **The step of the file.** A step from 1.1 s to 4 s goes on the 1 s grid. The lower limit was 1.5 s. A file with more than one row in a second keeps one real reading for each second, and says so in `stats.cadenceThinnedMs` and in the flag `CADENCE_THINNED`.
- **The gap of an event.** `hasGap` and `missingSec` of a `desat_event` were always null. They now hold the seconds with no reading and the seconds with no row. When the stamps hold minutes only, "no gap" is not claimed and both stay null.
- **The artifact check.** The fall-rate test took two neighbouring rows as one second apart. When a file has no row for some seconds, a true fall of 1 % per second then read as a steeper one, and the check dropped the desaturation. On a made-up night with a random third of the rows gone, 12 of 40 were dropped. Now none is. The same fault dropped each true fall of 1 % per second in a file with one row each 4 s. The test now divides the fall by the time that it took, so a sensor cliff is still an artifact. With minute stamps it uses the row distance, as before.
- **A limit that stays.** The 10 s rule counts seconds with a reading. A short event with many absent rows can still be lost.
