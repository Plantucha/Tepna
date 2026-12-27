---
bump: minor
type: fixed
---

fix(integrator): a trend has one unit, the largest HRV window wins, and one recording has one vote

- **Trends.** Each stored reading now keeps its own unit. A glucose reading converts between mg/dL and
  mmol/L. A reading in another unit stays out of the trend, and the card counts it. An import refuses a
  date that is not a calendar date, and the page counts those.
- **Import message.** The page says "persisted" only after the browser store has ended the write. If the
  store is not open or refuses the write, the page says that the rows are not saved.
- **HRV consensus.** The consensus uses the window that most sources share, and the note names the sources left
  out. Two sources below the quality floor that agree now read `low-quality`, not `agreement`.
- **Two exports of one recording.** The same node, site and start with another `contentId` gives one vote.
  The longer export votes, and a warning names both files. Two different device names stay two recordings.
- **Number check at the file intake.** A value that is not a number, or is outside its range, reads as absent.
  The record keeps the reason, a warning names the field, and the rest of the file stays in use.
