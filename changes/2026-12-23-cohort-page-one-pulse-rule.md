---
bump: patch
type: fixed
brief: none
---

Give the frame page of the cohort studies the HRV rule of PulseDex. The page held a short copy of the rule, so it gave a number for a record that PulseDex refuses. It now gives null and the reason, as the cohort worker does. The reference rMSSD of the QRS equivalence study can move by some tenths of a millisecond, because PulseDex skips premature beats. The study counts the refused windows by reason, and the cohort check prints the reason.
