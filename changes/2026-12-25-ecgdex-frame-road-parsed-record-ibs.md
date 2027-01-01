---
bump: patch
type: fixed
---
ECGDex, on the road that Data Unifier and OverDex use: a chest-strap ECG file now gives the same result there as on the ECGDex page. Before, the holes, the two clocks and the blanked stretches of the file did not reach the analysis.

- **Holes.** Each window after a hole stood too early, by the length of the hole. The export also said nothing about the hole.
- **Blanked stretches and recorded clock steps.** The analysis published a window that it must refuse.
- **A blanked stretch behind a hole, on each road.** The analysis refused an earlier window and published the blanked one. This also occurred on the ECGDex page, for a file with a device counter.
- **Samples that are not a number.** A signal frame can hold them, and they became zeros. The analysis now refuses their windows with the reason `non-finite-samples`.
- **A frame without its parsed record** now says that nobody read its holes, clock steps and blanking.

A file with no hole and no sidecar keeps its windows and heart figures, if its device counter runs at an even rate. The beat times now come from that counter, as on the ECGDex page. If the counter drifts against the mean rate, beat times and figures can move by a small amount.

These fields change for each file on this road:

- `recording.contentId`, `recording.endEpochMs`, `recording.timing`, `recording.hostAxis`, `recording.timingSource` and `recording.deviceEpoch`
- the window and the input hash of each `measurement`
- `signalQuality.channels.ecg.timing` and `signalQuality.channels.ecg.drift`

They now hold what the file says. Before, the export said that the file has no host stamp column.

A file with a hole, a blanked stretch or a recorded clock step can also change `hrv`, `timeseries`, `quality`, `recording.coverage` and `recording.epochsRefused`. The night pictures and the QTc note of ECGDex now have words for `non-finite-samples`.
