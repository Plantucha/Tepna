---
bump: patch
type: fixed
---

A frame counts readings for `usable`, and a refused frame reaches no DSP (SO-1, Tern batch 100).

- **F1.** `oxydex-spo2` set `usable` from the row count. 300 rows with a blank SpO₂ cell gave a usable frame. Now the frame needs 10 rows with a finite SpO₂ reading. `welltory-summary` needs one row with a finite HRV metric. Rows with a blank cell stay in `samples`, so the DSP still reports the coverage loss. The reason names the count of rows with a value.
- **F2.** No emitter in `signal-orchestrate.js` read `frame.usable`, so a refused frame from the public API still computed. Each emitter now returns `{ refused: true, reason }` for such a frame and calls no DSP. The ACC emitter refuses when neither frame of the pair is usable. Before, it called `MotionDex.compute({})` on nothing.
- **Batch 162 F1.** `polar-acc` gave a usable frame to 11 stamped rows. A 0.5 s stub then took the arm slot and anchored the merge. The frame now carries `spanSec`. A stream shorter than one 30 s MotionDex epoch refuses, and the reason names its span.
- **Batch 157 S3.** A merged chest and arm recording named only the device of the primary file. Now `schema.ingest.streams` names the site, device, clock, span and files of each stream. `offsetMs` gives arm t0 minus chest t0.
- **Batch 157 S2.** MotionDex took t0 from the first stream in its list. An arm file that started 60 s after the chest file set t0 on the arm. Now t0 is the earliest first stamp across the streams.
- **Batch 162 F2.** The ECGDex frame branch labelled every frame rate `caller`. An H10 file with blank counters published its assumed 130 Hz as a caller's rate. Now `polar-h10-ecg` carries the parser's `fsSource` onto the frame, and the export keeps it. The rate stays 130.
