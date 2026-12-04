---
bump: patch
type: fixed
brief: none
---

# A refused figure on the PulseDex review card names its absence reason beside the dash

The reloaded review card drew an evidence disc on every metric label and one em dash on every value
it could not print. The disc grades the metric, so it stayed lit over a dash, and one glyph then
stood for three different absences: a whole-record HRV refusal, a figure the export never carried,
and an envelope with no clock behind it. A reader could not tell a refusal from a reading the device
never took.

The dash now carries its reason in its title, and the disc stays where it was. Board #11508 decided
that shape and rejected the alternative, because a disc that disappears on a null value reads as a
bug.

The reason is the export's own and never one the render layer invents. `recording.hrvReason` refuses
exactly the five figures the DSP nulls under `_pdRefuses` — rMSSD, SDNN, pNN50, SD1 and SD2 — so
those five quote the token and the sentence that token means. Mean HR and mean RR publish through
that same refusal, so a null there takes no part of its story and says instead that the export holds
no value and no reason. A null coverage names the absent wall clock, which is the envelope's absence
and not the refusal's. A token this card does not hold reaches the reader verbatim, with no borrowed
sentence.

Render-only, so the export bytes do not move: `computeHash` holds still and no fixture owes
re-verification. 13 new assertions hold the three reason sources apart, and two controls hold a
measured figure to its plain number with no dash span anywhere on the card.
