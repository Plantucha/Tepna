---
bump: patch
type: fixed
brief: RESIDUE.md
---

The common-mode blind trial read the SpO2 spectrum's own refusal as a night
that carried no cycle. Such a night now leaves the arm as an exclusion with
the detector's reason, so it votes in neither arm. Its `--verdict-sample`
answered a validating PASS for a run that read no night, and now answers
UNKNOWN with no commit.

The deep-desat falsifier read an absent event channel as zero desaturations,
and published an exact interval around that zero. The channel must now exist
and the oximeter must have measured a sample. The run emits the tool's own
verdict, reports what the settling exclusion removed, and exits 2 when it
read no night.
