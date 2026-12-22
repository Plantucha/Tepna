---
bump: minor
type: added
brief: VERDICT-CONTRACT-2026-09-21-BRIEF.md
---

A verdict with no pre-stated band can now say so. `verdict.js` and `capture-host/verdict.py` accept `criterion.threshold: null` with a `thresholdReason`. They accept it only under `UNKNOWN`, `NOT_RUN` and `NOT_APPLICABLE`, which judge nothing. Before, each such tool named a number, and a reader could take that number for a met or a failed test. Four tools and the shared undeclared-band builder now state the absence.
