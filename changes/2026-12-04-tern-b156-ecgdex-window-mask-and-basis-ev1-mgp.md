---
bump: patch
type: fixed
brief: none
---

# The ECGDex window engines read one dropout mask, and each reader names what it drew

Four surfaces over one record, all of them about a window that is not one continuous stretch of
signal.

The AF screen scored every 32-beat window, including the windows a lead-off hole ran through. The
range gate drops the absence itself, so the harm is not the value: the beat before the hole and the
beat after it were then treated as consecutive, and the step between two separate stretches of signal
was read as a beat-to-beat change, which is the irregularity the screen hunts for. `afScreen` now
takes the same kept-frame mask that the epoch engine and the CVHR screen already take. The screen refuses a window
over a marked interval, the count travels beside the share as `windowsSpanningGap`, and a
record whose every window straddled a dropout states `insufficient` rather than a clean screen over
no evidence.

The KPI tiles added "(med)" to the rMSSD, SDNN and Mean HR labels whenever the record was long. The DSP,
though, publishes the per-epoch medians only when at least three epochs survive, so a long record
whose epochs nearly all refused printed the whole-record value under a label naming a median of
5-minute epochs. `analyze` now states the basis it used, with the number of epochs that scored, and
the tiles read the basis. A fallback names itself in the sub-line.

The waveform strip tested "not normal" and labelled "not ventricular means atrial", so a beat the
classifier could not assess at all was drawn as an atrial ectopic. The marker now names only what the
classifier named, an unassessed beat carries a question mark, and the card explains it.

The rMSSD trend drew its points from the surviving epochs alone, so the line ran straight across a
refused window. The refusals now enter the series as null points at their own minute, and the chart
helper already lifts the path on an absent value, so the line breaks where the evidence does. The
caption counts the refusals by reason.

Tern batch 156 S1 to S4. The two new render helpers hold the marker and the series in one body each,
so neither road keeps a second copy. 35 new assertions, which include the planted gapped window that
the fixture corpus does not express: every committed ECGDex fixture reads `windowsSpanningGap` 0,
because no scored window in the corpus straddles a dropout.
