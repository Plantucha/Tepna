---
bump: minor
type: changed
brief: none
---
ECGDex has a new first screen.

- Five tiles, and the ECG on a true time and millivolt grid. Below it, four lanes share the time axis: R peaks, beat class, signal quality and events.
- Click a beat, or step to the next one, to see its shape, its class and its quality.
- Three panels show the HRV figures, the share of each beat class, and the source of the numbers. The panel says that the classifier misses most PVCs.
- All the earlier cards stay on the page, below "All details".
- Light mode, the 400 px page and the small labels are easier to read.
- The detail cards use the same look as the first screen.
- Signal Quality is now the last section. Its clock card shows the sensor clock rate, the divergence and the Allan deviation above the charts. The menu has a "Sensor Clock" link.
- While a recording is read, the page shows its outline and a ring with the estimated time left.
- No calculation changes.
- Notes are short, and the rest opens on "Details". A headline position is the one with the largest share of the night.
- A beat interval across a dropout shows no number and says why. An absent figure and a refused clock rate say why too.
- The page works at phone width in light and in dark mode.
- A dropout or a refused epoch breaks the line of the RR, coupling and breathing charts. The RR chart no longer draws the length of a dropout as a beat. One epoch far above the rest shows as a marker with its value.
- The cyclic-variation card and the device heart-rate card state the gaps of the ECG line in the visible note. The Mean HR tile says why it has no value.
- The position card gives a tilt angle only when one position was held.
