---
bump: patch
type: fixed
brief: SOLID-NIGHT-COWEAR-AND-PROBE-2026-10-13-BRIEF.md
---

Declare a probe night when the trace of the heap probe meets the band of the night, 18:00 to 10:00. Before, a line `heap probe: ARMED` declared the night, although the trace had ended before the evening or no trace ran. A trace after 06:00 declared nothing, because the window of the audit ended there.

The audit now writes `probe_spans`, the start and the end of each trace. When the daemon stops during a trace, the next start of the daemon is the end. With no end in the journal, the trace runs to the end of the band. An audit from before this change keeps its old reading until the next audit of that night.
