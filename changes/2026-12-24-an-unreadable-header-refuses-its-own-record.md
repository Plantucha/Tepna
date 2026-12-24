---
bump: patch
type: fixed
brief: PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md
---

Two study tools read on when one record has a header with an unreadable gain. `tools/oracle-beat-statistics.mjs` and `tools/af-screen-rhythm-study.mjs` now refuse that record by name and give the cause. Before, one such header stopped the read of the whole folder, and the message named no record. The oracle gives `UNKNOWN` and not `PASS` when it refuses a record.
