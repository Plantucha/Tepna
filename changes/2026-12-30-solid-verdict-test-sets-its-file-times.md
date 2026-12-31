---
bump: patch
type: fixed
brief: none
date: 2026-12-30
---

The test of the solid-night verdict in capture-host sets the times of its two files itself. Before, the verdict file could read as older than the audit file, and the test failed with no fault in the code.
