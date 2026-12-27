---
bump: patch
type: fixed
---
OxyDex: a desaturation rate no longer depends on the sample step or on short absences, and an exported event names its gap.

- **The hours of a rate.** Each ODI, the dip rate, the dip density and the crash rate divided by a count of rows. On a made-up night the true ODI-4 is 10 per hour. A step of 1.25 s gave 12.5, and a step of 0.5 s gave 5. With each third row absent, the rate was 15. Each of them now gives 10.
- **Short absences.** An absence shorter than 10 s cannot hide a desaturation of 10 s by its length alone. It now counts as time that OxyDex looked at. `stats.odiBridgedSec` gives those seconds when there are any.
- **Long absences.** A longer absence stays out of the hours. ODI-4 did that before. ODI-2, the dip density and the crash rate counted it as looked at. On a night with a long absence they now rise. The night score and the order of the ranked list can then change.
- **The step of the file.** A step from 1.1 s to 4 s goes on the 1 s grid. The lower limit was 1.5 s. Of more than one row in a second, OxyDex keeps one real row. `stats.cadenceThinnedMs` and the flag `CADENCE_THINNED` say so.
- **The gap of an event.** `hasGap` and `missingSec` of a `desat_event` were always null. They now hold the seconds with no reading and the seconds with no row. With minute stamps, both stay null unless an empty row shows the gap.
- **The artifact check.** The fall-rate test took two neighbouring rows as one second apart. With some rows gone, a true fall of 1 % per second read as a steeper one. The check then dropped the desaturation. On a made-up night with a random third of the rows gone, it dropped 12 of 40. Now it drops none.
- **A step of 4 s.** The same fault dropped each true fall of 1 % per second in a file with one row each 4 s. The test now divides the fall by the time that it took. A sensor cliff is still an artifact. With minute stamps the test uses the row distance, as before.
- **Limits that stay.** The 10 s rule counts measured seconds only. A short event with many absent rows can still go unseen. When most rows are gone, a sensor cliff inside a hole can still pass as a desaturation.
