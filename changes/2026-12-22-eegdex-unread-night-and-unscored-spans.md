---
bump: patch
type: fixed
brief: none
---

EEGDex says what it did not read. With no stage model, "% Analyzable" is empty with the reason `no-stage-model`, and not 0 %. The rows for sleep onset, wake after sleep onset, awakenings and stage shifts give the number of epochs with no stage inside their own span. The Duration row names the seconds at the end that fill no whole epoch. The slow-wave note now gives the definition that the engine uses: a REM period ends a stretch, and wake does not.
