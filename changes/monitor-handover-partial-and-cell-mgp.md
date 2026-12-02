---
bump: patch
type: fixed
brief: none
---

`capture-host/monitor.html`: the night hand-over keeps what arrived, and the fused cell names the hand-over the click will make. Tern batch 18 unit 1 (board #10989), rows H-1, H-3, H-2 and H-4.

- H-1: `Promise.all` rejected on the first 404, so one absent companion file handed over nothing at all. `Promise.allSettled` hands over the files that arrived.
- H-3: the reason appeared only when nothing loaded. A partial hand-over now names every file that did not arrive. The warning and the loaded message both carry the names.
- H-2: the cell counted the whole calendar folder while the click hands over one recording. It reads `pickRecording` now, and it counts no corner for a folder that holds no recording of its own.
- H-4: the cell says whether the validity sidecars come with the hand-over. A night with no `RUNS` or `SEAMS` companion drew exactly like a night with them.

Seven tests in `capture-host/tests/test_webmon_nights.py`. A plant of main's `monitor.html` reds six of them; the seventh is the control that must pass on both. This page reaches vigil only after the owner deploys it.
