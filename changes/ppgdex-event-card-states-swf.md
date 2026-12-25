---
bump: patch
type: fixed
brief: none
---

The PpgDex event card has three states. An empty event list read "no events — clean window" in green. It read that also on a record with no beat and no inertial file, where no detector had an input. The card now reads "no event found" when a detector ran, and "not examined" when none did. It names each detector that ran, with its number of epoch pairs, and each one that did not, with the cause.

The text named a perfusion drop, and four chips named impulses, that no detector emits. The card no longer shows them. `movement_onset` has a chip. The record carries the new `eventScan` field for this; the export does not.

Five more surfaces printed an absent value as a word or as a verdict:

- The event table printed `position:null` and `streams:undefined`. An absent meta member now prints nothing, and an absent `conf` is a dash.
- The device beat referee printed "null" for an absent PPI delta. It is a dash in a neutral tile.
- The review view had the title "wrist-PPG review" for each export. The title names the site of the export, and no site when the export states none.
- The validation card gave a green "match" for an absent mean difference. `validatePPI` gives `dMean` null, not 0, when the device mean is absent, and the pill gives no verdict.
- The context banner took its text from the duration only. A record with no beat now reads "No beats — no HRV figure is valid". A record below 5 min reads that its HRV values print with no grade. The banner does not call its one epoch a 5-min epoch. With no beat, the HRV Score tile and the rMSSD tile read "no beats found", not "low confidence".

The result line of a Muse file now names its refused rows and its unparsable rows. The decoder gives each as one count per reason, and the note read numbers only, so the note printed neither. The note prints the sum and the count of each reason.

The event section title has no evidence disc; the chip count and the `conf` column keep theirs. `dMean` in an export changes only for a device mean of 0.
