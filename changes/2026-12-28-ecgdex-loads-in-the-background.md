---
bump: minor
type: changed
brief: none
nodes: [ECGDex]
---

ECGDex now analyzes a large recording in the background. The page stays usable while the ECG analysis runs. The motion, heart rate and RR files still load on the page itself. On a made-up night of 6 hours, the longest pause of the page fell from 3.6 s to 0.13 s.

The first large numbers show before the sleep stages are ready. The ring shows the step that runs. It shows a time only after this page has measured the speed of an earlier recording.

No result changes. When the browser cannot run the analysis in the background, the page does it as before.
