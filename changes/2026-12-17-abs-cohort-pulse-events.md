---
bump: patch
type: fixed
brief: none
---

The cohort worker no longer writes an empty event list for PulseDex, because it never runs that detector. The Integrator now reads the channel as absent, with no count.
