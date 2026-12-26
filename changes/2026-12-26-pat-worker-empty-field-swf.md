---
bump: patch
type: fixed
brief: none
---

The PAT worker reads an empty field of a sensor file as absent. Before, an empty stamp became the time 0, and an empty accelerometer axis became 0 mg, which looks like a movement. A real 0 stays 0.
