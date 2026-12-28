---
bump: patch
type: fixed
brief: none
---

PulseDex: the Mode control computes the record on the screen, and a refused record keeps no spread figure.

- Mode computed the text left in the input box, without its filename and its clock-seam sidecar. A record
  refused for a clock seam came back with an rMSSD. A drop of several files moved the view to the last file.
  Each record now keeps its own text, filename and sidecar, and Mode reads those.
- After a clock seam, SDANN, the SDNN index, the breathing rate, the periodic-breathing index and the Lomb-Scargle
  bands are absent. MxDMn and AMo50 of the whole record are absent on every refusal. The Baevsky SI stays only where one 5-minute window
  gives it, and the result names that window.
- When the same drop holds a good file, the page names a file that did not load. A sidecar dropped alone says so.
- An empty clock-seam sidecar reads `sidecar-empty`, and no longer `no-seam-sidecar`.
- The recording list prints "—" for an absent rMSSD.
