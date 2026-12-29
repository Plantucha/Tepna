---
bump: minor
type: changed
brief: none
---

PulseDex shows no rMSSD, pNN50, SD1, SD2, HRA or coherence estimate when early beats stand beside more than half of the beat pairs. The page and the export name the reason `irregular-rhythm`. The limit holds for each 5-minute window too. At or below one half, the page shows the count of the pairs left out. SDNN and the spectrum stay. Tepna chose the limit of one half, and no data tested it.

PulseDex also reads a file with one very long line of commas without a long wait.
The guide prints the same limits as the page for SDNN, SDNN Z, rMSSD, pNN50, the stress index, LF/HF and DFA α1.
The headline rMSSD names the count of 5-minute windows that its median reads, when some windows hold no rMSSD.
