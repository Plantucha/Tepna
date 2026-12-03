---
bump: patch
type: fixed
---

A frame counts readings for `usable`, and a refused frame reaches no DSP (SO-1, Tern batch 100).

- **F1.** `oxydex-spo2` set `usable` from the row count. 300 rows with a blank SpO₂ cell gave a usable frame. Now the frame needs 10 rows with a finite SpO₂ reading. `welltory-summary` needs one row with a finite HRV metric. Rows with a blank cell stay in `samples`, so the DSP still reports the coverage loss. The reason names the count of rows with a value.
- **F2.** No emitter in `signal-orchestrate.js` read `frame.usable`, so a refused frame from the public API still computed. Each emitter now returns `{ refused: true, reason }` for such a frame and calls no DSP. The ACC emitter refuses when neither frame of the pair is usable. Before, it called `MotionDex.compute({})` on nothing.
