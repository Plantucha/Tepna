---
bump: minor
type: fixed
nodes: [CPAPDex]
brief: none
---
Some nights showed an AHI of 0, or an AHI that was too low, although the machine had scored events. This happened when two sessions started inside one minute. The waveforms of the second session went to the first one, and the scored events of the second session left the night.

- A file now joins the nearest session, not the first one inside 60 s.
- A session with scored events and no therapy file has no hours, so its events stand in no index. The AHI tile and the export now give the count of these events. Without a loaded night of the same date, no night takes these events. The page then gives the count for the drop.
- The messages about the loaded files stay on the page when a night is open. Before, the page hid each of them with the upload card.
