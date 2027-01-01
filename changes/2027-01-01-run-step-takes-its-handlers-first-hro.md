---
bump: patch
type: fixed
date: 2027-01-01
---

The gate runner no longer leaves a step behind when a signal arrives right after the step starts. The small program around each step now takes its signal handlers first, and then it starts the step.
