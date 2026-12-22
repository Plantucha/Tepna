---
bump: patch
type: fixed
---

The MotionDex demo is no longer a session. Before, the page kept it with the date 2026-06-10 beside the nights of the user. A series export then counted it in each cross-night mean. The demo is now only on the screen, and Export writes only the held nights.

A file with no readable row is also no longer a session. The status line names the file.
