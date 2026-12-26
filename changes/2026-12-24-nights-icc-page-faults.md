---
bump: patch
type: fixed
---

The cohort page `nights-icc-analysis` gets the repairs that the two sibling pages got, and seven of its own.

The rMSSD figure finds its range with a loop. A run of about 130,000 occasions gave `RangeError` in `Math.min.apply`, and the page permits 100,000 subjects with 3 to 12 occasions each. The error left the run button and the downloads disabled after a full run.

An arm where every value is equal has no ICC. The table and the card print a dash for it. The result object gives `icc1: null` with `iccReason: "no-variance"`, and `minOccReason` carries the same reason. Before, the page printed "NaN" beside ∞, and the result object named the arm `icc-not-positive`.

Each run ends in one place. A run can stop at a failed worker boot, at an error in a lane or at an error in a figure. Each stop now ends the heartbeat and gives the lock back. It also frees the run button and hides the cancel button. A failed boot also removes the dead worker pools, so the next click boots them again.

The start of a run removes the result of the run before it and closes the three downloads. A run that ends with no subject shows no result. Before, the downloads stayed open during a run and read its partial rows. A run with no subject kept the last table under its own status line.

The result object has three new fields: `cancelled`, `total` (the subjects that the seed scan found) and `finished` (the work items with an answer). A reader can now tell a cancelled run from a full one.

The headline card prints ∞ for a target that no count of occasions reaches, as the table does. The note below the table prints the subject count of the measured ICC and of the latent ICC.

A job that comes back with no profile now has a count. The status line names it, and the result object gives it as `noProfileSubjects`. Before, such a job moved no count, so the counts beside N were together less than the total. The page refuses a checkpoint with no list of failed jobs, and the run starts fresh. Before, such a checkpoint resumed with 0 failed jobs. A checkpoint from before this change has no `noProfileSubjects`, so the page refuses it too.
